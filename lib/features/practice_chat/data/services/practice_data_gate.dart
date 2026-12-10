import 'dart:async';

import 'package:flutter/foundation.dart' show debugPrint, immutable;
import 'package:hive_ce/hive_ce.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;

/// 練習室的本機資料現在能不能讀寫（#176 主審第 1 輪 P1-1、P1-2）。
enum PracticeDataStatus {
  /// 手機上的練習資料屬於現在登入的人，可以讀寫。
  ready,

  /// 剛開 App、換了帳號或剛登出：正在比對、清理，先不讀也不寫。
  syncing,

  /// 清不掉（或記不下資料主人）：先不讀也不寫，等使用者按［再試一次］或下一次登入狀態變動再試。
  failed,

  /// 沒有人登入，手機上的練習資料已經清空。
  signedOut,
}

/// 關卡現在的狀態。[generation] 每換一次狀態就加一：聊天控制器記下建立時的那一個，之後一變就算過期
/// （換帳號、開始清理、清理失敗都算），不再讀寫手機、不再送出請求。
@immutable
class PracticeDataAccess {
  const PracticeDataAccess({
    required this.status,
    required this.generation,
    this.ownerId,
  });

  final PracticeDataStatus status;

  /// [PracticeDataStatus.ready] 時是資料主人（就是現在登入的人）；沒有啟動關卡的環境（測試）是 null。
  final String? ownerId;

  final int generation;

  bool get isReady => status == PracticeDataStatus.ready;

  @override
  bool operator ==(Object other) =>
      other is PracticeDataAccess &&
      other.status == status &&
      other.ownerId == ownerId &&
      other.generation == generation;

  @override
  int get hashCode => Object.hash(status, ownerId, generation);

  @override
  String toString() => 'PracticeDataAccess($status, $ownerId, #$generation)';
}

/// 練習室資料清不掉：設定頁登出照舊提示「本機資料清理未完成」。
class PracticeDataCleanupException implements Exception {
  const PracticeDataCleanupException();

  @override
  String toString() => 'PracticeDataCleanupException';
}

/// 手機上記著「這份練習資料是哪個帳號的」（#176 主審第 1 輪 P1-2）。
abstract class PracticeDataOwnerStore {
  /// 「不知道是誰的」：要清但還沒清完、settings 壞掉重建，或記著的值讀不懂。關卡一律先清，清成功才記新的主人
  /// （#176 主審第 2 輪第 1 件）。帳號 id 是 UUID，不會是這個值。
  static const unknownOwner = '?';

  /// null＝沒有紀錄（從還沒記帳號的舊版升上來）；空字串＝清乾淨了、還沒有主人；[unknownOwner]＝不知道是誰的；
  /// 其他＝主人的帳號。
  String? read();

  Future<void> write(String owner);
}

/// 記在加密的 settings box。鍵不在 `StorageService.clearPracticeRoomState` 的清理範圍內：清理只清資料，
/// 主人由關卡改寫（清之前先記成「不知道是誰的」，清成功才記新的主人）。settings 壞掉重建時，`StorageService`
/// 把它記成「不知道是誰的」；刪帳號（`clearAll`）先清練習資料、再連 settings 一起清掉，之後就當成沒有紀錄。
class HivePracticeDataOwnerStore implements PracticeDataOwnerStore {
  HivePracticeDataOwnerStore(this._box);

  static const storageKey = 'practice_data_owner_v1';

  final Box<dynamic> Function() _box;

  @override
  String? read() {
    final value = _box().get(storageKey);
    if (value == null) return null;
    // 讀到不是字串的值：當成不知道是誰的，下一次比對就會清掉（Eric 接受：寧可清掉，也不讓人讀到來源不明的資料）。
    return value is String ? value : PracticeDataOwnerStore.unknownOwner;
  }

  @override
  Future<void> write(String owner) => _box().put(storageKey, owner);
}

/// 練習室資料關卡要提供的東西：狀態、狀態變動、重試、等清完，以及現在登入的帳號。
abstract class PracticeDataGateHandle {
  PracticeDataAccess get access;

  Stream<PracticeDataAccess> get changes;

  /// 現在登入的帳號（直接問登入狀態，不等事件）。
  String? currentUserId();

  /// ［再試一次］：再比對、清理一次。
  Future<void> retry();

  /// 等手機上的練習資料跟現在登入的人一致（設定頁登出用）；清不掉丟 [PracticeDataCleanupException]。清理一直不回來
  /// 就一直等，要有上限的人自己設（設定頁登出最多等 5 秒）。
  Future<void> waitUntilSettled();
}

/// 練習室的本機資料（場次、翻牌草稿、套用過的提示，以及翻牌、提示、拆解卡的待重送紀錄）跟帳號對齊的關卡
/// （#176 主審第 1 輪 P1-1、P1-2；取代 #174 只聽登出事件的清理）。
///
/// 手機上記一個鍵：「這份練習資料是誰的」（[PracticeDataOwnerStore]）。開 App、每一次登入狀態變動、設定頁登出、
/// 使用者按［再試一次］都走同一道比對 [_reconcile]：
///
/// | 記著的主人 | 現在登入的人 | 做什麼 |
/// | --- | --- | --- |
/// | 跟現在登入的人一樣 | 有 | 照讀（剛登出過就先清，見下面） |
/// | 別人，或「不知道是誰的」 | 有 | 先清，清成功才記成現在的人 |
/// | 誰都不是（清乾淨了） | 有 | 直接記成現在的人 |
/// | 沒有紀錄（舊版升上來） | 有 | 歸給現在的人，不清（Bruce 選定） |
/// | 有人、「不知道是誰的」或沒有紀錄 | 沒有 | 清掉，記成「誰都不是」 |
///
/// - 每次清之前先把主人記成「不知道是誰的」（[PracticeDataOwnerStore.unknownOwner]，記憶體也記一份），清成功
///   才改寫成「誰都不是」或新主人：清到一半失敗、App 被收掉，下一次比對讀到的都是「不知道是誰的」，一定再清一次。
///   「沒有紀錄」因此只代表真的從舊版升上來（#176 主審第 2 輪第 1 件）。
/// - 比對、清理期間狀態是 [PracticeDataStatus.syncing]；清不掉是 [PracticeDataStatus.failed]。這兩種狀態下練習室
///   不讀不寫（聊天控制器鎖住、畫面顯示整理中或［再試一次］）；登出不受影響。
/// - 登入狀態一變（換人、登出），在任何 await 之前就把狀態改成整理中、[PracticeDataAccess.generation] 加一：
///   上一個帳號的控制器馬上過期，不再讀寫、不再送請求。
/// - 收到 signedOut 就記下「剛登出過」：之後就算同一個人很快登回來，也先清一次（任何一條路登出都清，#174 的決定）；
///   已經清乾淨就不再清（設定頁登出與 signedOut 事件只清一次，#176 主審第 1 輪）。
/// - 同一時間只跑一個比對；跑的時候又有變動，跑完再比一次，看的永遠是當下登入的人。
class PracticeDataGate implements PracticeDataGateHandle {
  PracticeDataGate._({
    required String? Function() currentUserId,
    required PracticeDataOwnerStore ownerStore,
    required Future<void> Function() clear,
  })  : _currentUserId = currentUserId,
        _ownerStore = ownerStore,
        _clear = clear;

  final String? Function() _currentUserId;
  final PracticeDataOwnerStore _ownerStore;
  final Future<void> Function() _clear;
  StreamSubscription<AuthState>? _subscription;
  final StreamController<PracticeDataAccess> _changes =
      StreamController<PracticeDataAccess>.broadcast();

  PracticeDataAccess _access = const PracticeDataAccess(
    status: PracticeDataStatus.syncing,
    generation: 0,
  );

  /// 收到 signedOut 之後還沒清乾淨。
  bool _signOutPending = false;

  /// 開始清了、還沒清完（記憶體這一份）：連「不知道是誰的」都記不到手機上時，這次執行期間照樣當成不知道是誰的。
  bool _clearIncomplete = false;

  /// 正在跑的比對；跑的時候又有人要求，就在 [_rerun] 記一筆，跑完再比一次。
  Future<bool>? _running;
  bool _rerun = false;
  bool _disposed = false;

  static PracticeDataGate? _active;

  /// App 啟動時建好的關卡；沒有啟動（測試、headless）是 null。
  static PracticeDataGate? get active => _active;

  /// 沒有啟動關卡的環境（測試、headless）用：永遠可以讀寫、沒有資料主人、不清任何東西。正式 App 在 `main.dart`
  /// 一定先啟動關卡才 runApp，走不到這裡。
  static const PracticeDataGateHandle unmanaged = _UnmanagedPracticeDataGate();

  @override
  PracticeDataAccess get access => _access;

  @override
  Stream<PracticeDataAccess> get changes => _changes.stream;

  @override
  String? currentUserId() => _normalizedUserId(_currentUserId());

  /// App 啟動時呼叫一次（再呼叫會換掉前一個）：掛上登入狀態的監聽、開始第一次比對就回來，不等比對做完（#176 主審
  /// 第 2 輪第 4 件：清理卡住也不能讓 App 開不起來）。比對做完之前狀態是整理中，練習室顯示「正在整理」；主人對得上、
  /// 不用清也不用記的時候（平常開 App），回來之前就已經放行。
  static Future<PracticeDataGate> start({
    required Stream<AuthState> authStateChanges,
    required String? Function() currentUserId,
    required PracticeDataOwnerStore ownerStore,
    required Future<void> Function() clear,
  }) async {
    await _active?.dispose();
    final gate = PracticeDataGate._(
      currentUserId: currentUserId,
      ownerStore: ownerStore,
      clear: clear,
    );
    gate._subscription = authStateChanges.listen(
      gate._onAuthState,
      // 登入狀態的串流出錯：記下來就好，不當成登出、不清資料；訂閱留著，之後的事件照樣處理。
      onError: (Object error, StackTrace stackTrace) {
        debugPrint('Practice data gate: auth error: $error');
      },
    );
    _active = gate;
    unawaited(gate._sync());
    return gate;
  }

  @override
  Future<void> retry() => _sync();

  @override
  Future<void> waitUntilSettled() async {
    if (!await _sync()) throw const PracticeDataCleanupException();
  }

  Future<void> dispose() async {
    _disposed = true;
    if (identical(_active, this)) _active = null;
    await _subscription?.cancel();
    await _changes.close();
  }

  void _onAuthState(AuthState state) {
    if (_disposed) return;
    final signedOut = state.event == AuthChangeEvent.signedOut;
    if (signedOut) _signOutPending = true;
    final userId = currentUserId();
    final stillSameOwner = !signedOut &&
        _access.isReady &&
        userId != null &&
        _access.ownerId == userId;
    // 同一個帳號換 token、更新資料：什麼都不用做。
    if (stillSameOwner) return;
    // 換人或登出：在任何 await 之前就先鎖住，上一個帳號的控制器馬上過期。
    _setAccess(PracticeDataStatus.syncing);
    unawaited(_sync());
  }

  /// 比對到跟當下登入的人一致才回來：true＝可以讀寫或沒人登入且已清空；false＝清不掉。
  Future<bool> _sync() {
    _rerun = true;
    return _running ??= _loop();
  }

  Future<bool> _loop() async {
    try {
      var settled = false;
      while (_rerun && !_disposed) {
        _rerun = false;
        settled = await _reconcile();
      }
      return settled;
    } finally {
      // 跟最後一次檢查 [_rerun] 在同一段同步程式裡放手：之後再要求的人一定會開新的一輪。
      _running = null;
    }
  }

  Future<bool> _reconcile() async {
    try {
      // 上一次清到一半（可能連「不知道是誰的」都沒記到手機上）：當成不知道是誰的，一定先清。
      var owner = _clearIncomplete
          ? PracticeDataOwnerStore.unknownOwner
          : _ownerStore.read();
      if (_signOutPending) {
        // 剛登出過：先清乾淨（已經清乾淨就不再清）。
        if (owner != '') {
          await _clearAndRecord('');
          owner = '';
        }
        _signOutPending = false;
      }
      final userId = currentUserId();
      if (userId == null) {
        if (owner != '') await _clearAndRecord('');
        _setAccess(PracticeDataStatus.signedOut);
        return true;
      }
      if (owner != userId) {
        if (owner == null || owner == '') {
          // 清乾淨的，或從還沒記帳號的舊版升上來（歸給現在登入的人，Bruce 選定）：直接記成現在的人。
          _setAccess(PracticeDataStatus.syncing);
          await _ownerStore.write(userId);
        } else {
          await _clearAndRecord(userId);
        }
      }
      // 等待期間又換人了：交給下一輪比對，不在這裡宣布可以讀寫。
      if (currentUserId() != userId) {
        _rerun = true;
        return false;
      }
      _setAccess(PracticeDataStatus.ready, ownerId: userId);
      return true;
    } catch (error) {
      debugPrint('Practice data gate: sync failed: $error');
      _setAccess(PracticeDataStatus.failed);
      return false;
    }
  }

  /// 先把主人記成「不知道是誰的」（記憶體與手機各一份）再清，清成功才記下新的主人；清理一開始就讓還在路上的舊
  /// 控制器過期。清到一半失敗或 App 被收掉，下一次比對讀到的是「不知道是誰的」，一定再清一次，不會被當成第一次
  /// 升級直接歸給登入的人（#176 主審第 2 輪第 1 件）。
  Future<void> _clearAndRecord(String owner) async {
    _setAccess(PracticeDataStatus.syncing);
    _clearIncomplete = true;
    await _ownerStore.write(PracticeDataOwnerStore.unknownOwner);
    await _clear();
    await _ownerStore.write(owner);
    _clearIncomplete = false;
  }

  void _setAccess(PracticeDataStatus status, {String? ownerId}) {
    if (_disposed) return;
    if (_access.status == status && _access.ownerId == ownerId) return;
    _access = PracticeDataAccess(
      status: status,
      ownerId: ownerId,
      generation: _access.generation + 1,
    );
    _changes.add(_access);
  }

  static String? _normalizedUserId(String? raw) =>
      raw == null || raw.trim().isEmpty ? null : raw;
}

class _UnmanagedPracticeDataGate implements PracticeDataGateHandle {
  const _UnmanagedPracticeDataGate();

  static const _ready = PracticeDataAccess(
    status: PracticeDataStatus.ready,
    generation: 0,
  );

  @override
  PracticeDataAccess get access => _ready;

  @override
  Stream<PracticeDataAccess> get changes => const Stream.empty();

  @override
  String? currentUserId() => null;

  @override
  Future<void> retry() async {}

  @override
  Future<void> waitUntilSettled() async {}
}
