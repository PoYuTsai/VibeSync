import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:hive_ce/hive_ce.dart';

import '../../domain/entities/practice_circle_feed.dart';

// 「她們的動態」首頁存在手機上的那一份（載入優化規格 v2 第 4.1 節的 PR-10a）。
//
// 首頁＝「為你推薦」、不篩話題的第一頁。正式開啟或自動補查讀到了，而且 server 開著 `features.feedCache`
// （`MOMENT_CIRCLE_FEED_CACHE`，Bruce 選定沿用這個開關）時，存最多 20 則，24 小時內有效（Eric 2026-12-17，
// #224）。這一張只存不畫；打開動態時先畫它，是下一張（PR-10b）。
//
// - 存在既有加密的 settings box（同翻牌草稿），鍵算練習室的紀錄（Bruce 選定）：登出、換帳號（練習室資料關卡
//   呼叫 `StorageService.clearPracticeRoomState`）、清除練習室資料與刪帳號（`clearAll`）都會一起清掉。
// - 只存 App 認得、畫得出來的欄位（[CirclePost.toJson]）：不存權杖、未讀數、私訊、你的分支與草稿；圖片只存
//   網址，圖照舊交給圖片快取。
// - 一台手機只留一份，記著是哪個帳號存的。讀的時候帳號不同、過期、手機時鐘往回調到存的時間之前、格式不對，
//   都當作沒有，並刪掉。

/// 快照多久內有效（規格 v2 第 4.1 節；Eric 2026-12-17 選定 24 小時，#224）。
const Duration kPracticeCircleFeedSnapshotTtl = Duration(hours: 24);

/// 最多存幾則：首頁的一頁（server 的 `CIRCLE_FEED_PAGE_SIZE`）。
const int kPracticeCircleFeedSnapshotMaxItems = 20;

/// 存檔格式的版本：之後改格式就換號，舊的一份讀到時當作沒有。
const int kPracticeCircleFeedSnapshotVersion = 1;

/// 要靜音時，送出之前最多等清除多久（[PracticeCircleFeedSnapshotStore.invalidateWhile]）。手機儲存平常幾毫秒就做完；
/// 卡住時照樣送出靜音，清除留著待確認。
const Duration kPracticeCircleFeedSnapshotInvalidateWait = Duration(seconds: 2);

/// 手機上存快照的鍵（settings box）。
const String kPracticeCircleFeedSnapshotKey = 'practice_circle_feed_snapshot';

/// 「快照待清除」的標記（#233 主審第 1 輪）：要清的時候先記下，快照刪掉並確認之後才拿掉。標記在的時候快照一律不用、
/// 不寫：刪除失敗、清到一半 App 被收掉，下次開 App 照樣不用那一份，並且再清一次。
const String kPracticeCircleFeedSnapshotPendingClearKey =
    'practice_circle_feed_snapshot_pending_clear';

/// 手機上的首頁快照。
@immutable
class PracticeCircleFeedSnapshot {
  /// 超過 [kPracticeCircleFeedSnapshotMaxItems] 則只留前面的，游標也不留：截掉的那幾則接不上游標，寧可
  /// 當作到底，也不跳過。
  factory PracticeCircleFeedSnapshot({
    required String owner,
    required DateTime savedAt,
    required List<CirclePost> items,
    String? nextCursor,
    List<CircleTrendingTopic> trending = const <CircleTrendingTopic>[],
    required CircleFeatures features,
  }) {
    final truncated = items.length > kPracticeCircleFeedSnapshotMaxItems;
    return PracticeCircleFeedSnapshot._(
      owner: owner,
      savedAt: savedAt.toUtc(),
      items: List.unmodifiable(items.take(kPracticeCircleFeedSnapshotMaxItems)),
      nextCursor: truncated ? null : nextCursor,
      trending: List.unmodifiable(trending),
      features: features,
    );
  }

  const PracticeCircleFeedSnapshot._({
    required this.owner,
    required this.savedAt,
    required this.items,
    required this.nextCursor,
    required this.trending,
    required this.features,
  });

  /// 哪個帳號存的。
  final String owner;

  /// 什麼時候存的（UTC）。
  final DateTime savedAt;
  final List<CirclePost> items;
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;

  /// 給 [owner] 用、在 [now] 還有效：同一個帳號，存了不超過 [kPracticeCircleFeedSnapshotTtl]（剛好 24 小時還算）。
  /// 手機時鐘往回調到存的時間之前，也當作過期（同 `PracticeCircleAvailabilityMemo`）。
  bool usableBy(String owner, {required DateTime now}) {
    if (owner != this.owner) return false;
    final age = now.toUtc().difference(savedAt);
    return !age.isNegative && age <= kPracticeCircleFeedSnapshotTtl;
  }
}

/// 快照 → 手機上存的字串。
String encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot snapshot) =>
    jsonEncode({
      'v': kPracticeCircleFeedSnapshotVersion,
      'owner': snapshot.owner,
      'savedAt': snapshot.savedAt.millisecondsSinceEpoch,
      'items': [for (final post in snapshot.items) post.toJson()],
      'nextCursor': snapshot.nextCursor,
      'trending': [for (final topic in snapshot.trending) topic.toJson()],
      'features': snapshot.features.toJson(),
    });

/// 手機上存的字串 → 快照；格式不對、版本不同、沒有一則讀得出來、開關不是開的，都回 null。不看帳號與時間
/// （[PracticeCircleFeedSnapshot.usableBy] 看）。每一則照 server 回應的規則讀（[CircleFeedPage.fromJson]：
/// 壞掉的一則只丟那一則，同一個鍵只留第一則）。
PracticeCircleFeedSnapshot? decodePracticeCircleFeedSnapshot(Object? raw) {
  if (raw is! String) return null;
  try {
    final decoded = jsonDecode(raw);
    if (decoded is! Map) return null;
    if (decoded['v'] != kPracticeCircleFeedSnapshotVersion) return null;
    final owner = decoded['owner'];
    final savedAtMs = decoded['savedAt'];
    if (owner is! String || owner.trim().isEmpty || savedAtMs is! int) {
      return null;
    }
    final page = CircleFeedPage.fromJson({
      'items': decoded['items'],
      'nextCursor': decoded['nextCursor'],
      'trending': decoded['trending'],
      'features': decoded['features'],
    });
    if (page == null || page.items.isEmpty || !page.features.feedCache) {
      return null;
    }
    return PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: DateTime.fromMillisecondsSinceEpoch(savedAtMs, isUtc: true),
      items: page.items,
      nextCursor: page.nextCursor,
      trending: page.trending,
      features: page.features,
    );
  } catch (_) {
    // 損毀：當作沒有。
    return null;
  }
}

/// 首頁快照的存取。一台手機只有一份，另外有一個「待清除」的標記。
///
/// 刪除可能失敗、還沒寫完也可能被別的存取插隊：舊的一份不能因此留著被用，也不能留在下一個帳號的手機上
/// （#233 主審第 1 輪兩項 P1）。所以：
///
/// - 存、刪一律排成一列，一次做一個（[_enqueue]）。要不要寫在排進去的同一段同步程式裡決定；之後才要求的清除一定
///   排在它後面，清除做完時，清除之前決定要寫的那一份不會還在。
/// - 清除（[clear]）：先記「待清除」標記，刪快照，確認不在了，再拿掉標記、確認不在（[_settle]）。確認之前 [read]
///   一律回 null、[write] 不做；之後每一次讀、寫、清都會再試一次。標記存在手機上：刪除失敗、清到一半 App 被收掉，
///   下次開 App 讀到標記照樣不用那一份，並且再清一次。
/// - 手機上什麼都沒有時，清除不寫檔：開關關著的時候，首頁每次讀取都會要求清除。
/// - 靜音（[invalidateWhile]）與帳號清理（[hold]）期間不准寫；期間送出的首頁讀取，回來也不寫。
abstract class PracticeCircleFeedSnapshotStore {
  int _generation = 0;
  int _holds = 0;
  int _requested = 0;
  int _confirmed = 0;
  Future<void> _tail = Future<void>.value();

  /// 快照的世代：每次要求清除、擋住寫入、放開都加一。首頁讀取送出前記下來，回來時變了就不寫：等的期間靜音了誰、
  /// server 說開關關了、或清過練習室資料，路上那一份不能再寫回去。登出、換帳號另外由練習室資料的世代與資料關卡擋
  /// （`PracticeLocalDataFence`）。
  int get generation => _generation;

  /// 有清除還沒確認清掉（上一次開 App 留下的標記，讀到或寫到時才算進來）。
  bool get clearPending => _confirmed < _requested;

  /// [owner] 在 [now] 能用的那一份；沒有就回 null。有清除還沒確認、或正在擋寫入（靜音、帳號清理）時一律回 null。
  /// 手機上那一份不能給 [owner] 用（別的帳號的、過期、時鐘往回調、格式不對）時順手刪掉讀到的那一份：不屬於這個
  /// 帳號、也不會再用。這不算清除，不擋路上的讀取存新的一份；刪不掉就算了，下次讀照樣不給。
  PracticeCircleFeedSnapshot? read({
    required String owner,
    required DateTime now,
  }) {
    if (_holds > 0) return null;
    final Object? raw;
    final bool marked;
    try {
      raw = readRaw(kPracticeCircleFeedSnapshotKey);
      marked = readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null;
    } catch (error) {
      debugPrint('Practice circle feed snapshot: read failed: $error');
      return null;
    }
    if (marked || clearPending) {
      _retry();
      return null;
    }
    if (raw == null) return null;
    final Object rejected = raw;
    final snapshot = decodePracticeCircleFeedSnapshot(rejected);
    if (snapshot != null && snapshot.usableBy(owner, now: now)) {
      return snapshot;
    }
    unawaited(practiceCircleFeedSnapshotQuietly(
      () => _enqueue(() => _discard(rejected)),
    ));
    return null;
  }

  /// 存這一份（蓋掉手機上原本的）。正在擋寫入時不存。有清除還沒確認時不存，再試一次清除。排隊的期間要求了清除也
  /// 不存（那個清除排在後面）。手機上有上一次開 App 留下的標記：先清完，這次不存，下一次讀到再存。
  Future<void> write(PracticeCircleFeedSnapshot snapshot) {
    if (_holds > 0) return Future<void>.value();
    if (clearPending) {
      _retry();
      return Future<void>.value();
    }
    final decidedAt = _generation;
    final encoded = encodePracticeCircleFeedSnapshot(snapshot);
    return _enqueue(() async {
      if (_generation != decidedAt || clearPending) return;
      if (readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null) {
        _requested++;
        await _settle();
        return;
      }
      await putRaw(kPracticeCircleFeedSnapshotKey, encoded);
    });
  }

  /// 整份清掉並確認：server 說開關關了、生活圈不可用、要靜音、帳號清理。一開始、在任何 await 之前就把 [generation]
  /// 加一、記下要清。確認不了（刪除失敗、儲存打不開）時丟錯，清除留著待確認。
  Future<void> clear() {
    _generation++;
    _requested++;
    return _enqueue(_settle);
  }

  /// 擋住寫入（帳號清理用，`StorageService.clearPracticeRoomState`）：呼叫回傳的函式放開。擋住與放開時 [generation]
  /// 都加一：擋住之前、擋住期間送出的首頁讀取，回來都不寫。可以疊；放開要每一個都放開。
  void Function() hold() {
    _holds++;
    _generation++;
    var released = false;
    return () {
      if (released) return;
      released = true;
      _generation++;
      _holds--;
    };
  }

  /// 要靜音（[action] 送出靜音）：送出之前先清掉並確認（持久化的失效），送的期間不准寫，送完之後這段期間送出的
  /// 首頁讀取也不寫（[hold]）。清不掉、或 [wait] 內沒做完，照樣送出（靜音不等手機儲存），清除留著待確認：之後讀
  /// 不到，送完再試一次，之後每次讀寫也會再試；標記寫得進手機的話，重開 App 也一樣。
  Future<T> invalidateWhile<T>(
    Future<T> Function() action, {
    Duration wait = kPracticeCircleFeedSnapshotInvalidateWait,
  }) async {
    final release = hold();
    try {
      await practiceCircleFeedSnapshotQuietly(() => clear().timeout(wait));
      return await action();
    } finally {
      release();
      if (clearPending) _retry();
    }
  }

  /// 手機上存的那一個值（沒有是 null）。[key] 是 [kPracticeCircleFeedSnapshotKey] 或
  /// [kPracticeCircleFeedSnapshotPendingClearKey]。
  @protected
  Object? readRaw(String key);

  @protected
  Future<void> putRaw(String key, Object value);

  @protected
  Future<void> deleteRaw(String key);

  /// 排在目前最後一個存取之後；前一個失敗不影響下一個。
  Future<void> _enqueue(Future<void> Function() op) {
    final done = _tail.then((_) => op());
    _tail = done.then<void>((_) {}, onError: (Object _) {});
    return done;
  }

  /// 還沒確認清掉：再排一次（失敗只記一行）。上一次開 App 留下的標記，到這裡才算進要清的。
  void _retry() {
    if (!clearPending) _requested++;
    unawaited(practiceCircleFeedSnapshotQuietly(() => _enqueue(_settle)));
  }

  /// 清掉並確認：先記標記，刪快照、確認不在，再拿掉標記、確認不在。排在列裡跑：排在前面的存取都做完了（成功或被
  /// 儲存還原），這時讀到的就是手機上真的有的。
  Future<void> _settle() async {
    final target = _requested;
    final marked = readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null;
    if (target <= _confirmed && !marked) return;
    if (readRaw(kPracticeCircleFeedSnapshotKey) != null) {
      if (!marked) {
        await putRaw(kPracticeCircleFeedSnapshotPendingClearKey, true);
      }
      await deleteRaw(kPracticeCircleFeedSnapshotKey);
      if (readRaw(kPracticeCircleFeedSnapshotKey) != null) {
        throw StateError('practice circle feed snapshot still stored');
      }
    }
    if (readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null) {
      await deleteRaw(kPracticeCircleFeedSnapshotPendingClearKey);
      if (readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null) {
        throw StateError(
            'practice circle feed snapshot pending clear still stored');
      }
    }
    if (target > _confirmed) _confirmed = target;
  }

  /// 刪掉 [read] 不要的那一份；手機上已經換成別的（排在前面的新的一份寫好了）就不動。
  Future<void> _discard(Object raw) async {
    if (readRaw(kPracticeCircleFeedSnapshotKey) == raw) {
      await deleteRaw(kPracticeCircleFeedSnapshotKey);
    }
  }
}

/// 存、刪失敗只記一行，不往外丟：快照只是加速，存不進去、刪不掉都不能影響畫面、首頁讀取與靜音的結果。
Future<void> practiceCircleFeedSnapshotQuietly(
  Future<void> Function() action,
) async {
  try {
    await action();
  } catch (error) {
    debugPrint('Practice circle feed snapshot: $error');
  }
}

/// 測試／沒有手機儲存的情境用的記憶體版本：存的也是同一個字串，讀的規則一樣。
class InMemoryPracticeCircleFeedSnapshotStore
    extends PracticeCircleFeedSnapshotStore {
  InMemoryPracticeCircleFeedSnapshotStore([this.encoded, this.pendingClear]);

  /// 手機上那一份的字串；測試可以直接看或塞壞掉的值。
  Object? encoded;

  /// 「待清除」的標記。
  Object? pendingClear;

  @override
  Object? readRaw(String key) =>
      key == kPracticeCircleFeedSnapshotKey ? encoded : pendingClear;

  @override
  Future<void> putRaw(String key, Object value) async {
    if (key == kPracticeCircleFeedSnapshotKey) {
      encoded = value;
    } else {
      pendingClear = value;
    }
  }

  @override
  Future<void> deleteRaw(String key) async {
    if (key == kPracticeCircleFeedSnapshotKey) {
      encoded = null;
    } else {
      pendingClear = null;
    }
  }
}

/// 正式版本：以 JSON 字串存進既有加密的 settings box（同翻牌草稿）。整個 App 共用一份
/// （`StorageService.practiceCircleFeedSnapshots`），帳號清理（`StorageService.clearPracticeRoomState`）與首頁讀取、
/// 靜音排同一列。
class HivePracticeCircleFeedSnapshotStore
    extends PracticeCircleFeedSnapshotStore {
  HivePracticeCircleFeedSnapshotStore(this._box);

  /// 用的時候才拿 box（同 `HivePracticePendingDrawStore`）：沒開 settings box 的環境（測試）只是讀寫失敗。
  final Box Function() _box;

  static const String storageKey = kPracticeCircleFeedSnapshotKey;
  static const String pendingClearKey =
      kPracticeCircleFeedSnapshotPendingClearKey;

  @override
  Object? readRaw(String key) => _box().get(key);

  @override
  Future<void> putRaw(String key, Object value) async => _box().put(key, value);

  @override
  Future<void> deleteRaw(String key) async => _box().delete(key);
}
