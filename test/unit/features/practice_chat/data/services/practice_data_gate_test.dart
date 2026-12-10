// 練習室資料關卡（#176 主審第 1 輪 P1-1、P1-2）：手機上記著「這份練習資料是哪個帳號的」，開 App、每一次登入
// 狀態變動、設定頁登出、按［再試一次］都比對現在登入的人；對不上就先清，清成功才記下新的主人、才放行。
// 清之前先記成「不知道是誰的」，清到一半失敗也不會被當成第一次升級（#176 主審第 2 輪第 1 件）。
// 清理中或清不掉時不放行（練習室不讀不寫），登出不受影響。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';

class _MemoryOwnerStore implements PracticeDataOwnerStore {
  _MemoryOwnerStore([this.value]);

  String? value;
  Object? writeError;

  /// 有設：只有寫這個值的那一次照 [writeError] 失敗（例如記成 B 失敗、記成「不知道是誰的」照樣成功）。
  String? failOnlyWritesOf;
  final writes = <String>[];

  @override
  String? read() => value;

  @override
  Future<void> write(String owner) async {
    writes.add(owner);
    final error = writeError;
    final only = failOnlyWritesOf;
    if (error != null && (only == null || only == owner)) throw error;
    value = owner;
  }
}

/// 一個可以控制的環境：登入的人、登入事件、清理（可以卡住、可以失敗）。
class _Harness {
  /// [syncAuth]：登入事件當場（同步）送到關卡，用來測事件剛好落在某一步之間。
  _Harness({this.user, String? owner, bool syncAuth = false})
      : owner = _MemoryOwnerStore(owner),
        auth = StreamController<AuthState>.broadcast(sync: syncAuth);

  final StreamController<AuthState> auth;
  String? user;
  final _MemoryOwnerStore owner;
  var clears = 0;
  Object? clearError;
  Completer<void>? clearGate;

  /// 每次清理開始時，關卡當下的狀態。
  final accessDuringClear = <PracticeDataAccess>[];

  /// 每次清理開始時，手機上記著的主人。
  final ownerDuringClear = <String?>[];
  final changes = <PracticeDataAccess>[];
  PracticeDataGate? _gate;

  /// 啟動還沒回來時（例如啟動那一次清理被卡住）就是正在啟動的那一個。
  PracticeDataGate get gate => _gate ?? PracticeDataGate.active!;

  Future<void> _clear() async {
    clears++;
    accessDuringClear.add(gate.access);
    ownerDuringClear.add(owner.value);
    final pending = clearGate;
    if (pending != null) await pending.future;
    final error = clearError;
    if (error != null) throw error;
  }

  Future<PracticeDataGate> start() async {
    final started = await PracticeDataGate.start(
      authStateChanges: auth.stream,
      currentUserId: () => user,
      ownerStore: owner,
      clear: _clear,
    );
    _gate = started;
    started.changes.listen(changes.add);
    // 啟動不等比對做完就回來（#176 主審第 2 輪第 4 件）：讓第一次比對跑完（清理被卡住的就停在卡住那裡）。
    await _settle();
    return started;
  }

  void emit(AuthChangeEvent event) => auth.add(AuthState(event, null));

  Future<void> dispose() async {
    await gate.dispose();
    await auth.close();
  }
}

/// 讓串流事件與它排出的工作跑完。
Future<void> _settle() async {
  for (var i = 0; i < 5; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

void main() {
  group('開 App 時的比對', () {
    test('沒有人登入、舊版沒有紀錄：清一次，記成「誰都不是」', () async {
      final h = _Harness();
      addTearDown(h.dispose);
      await h.start();
      expect(h.clears, 1);
      expect(h.owner.value, '');
      expect(h.gate.access.status, PracticeDataStatus.signedOut);
      expect(h.gate.access.ownerId, isNull);
    });

    test('沒有人登入、已經清乾淨：不再清', () async {
      final h = _Harness(owner: '');
      addTearDown(h.dispose);
      await h.start();
      expect(h.clears, 0);
      expect(h.gate.access.status, PracticeDataStatus.signedOut);
    });

    test('A 登入、舊版沒有紀錄：歸給 A，不清（Bruce 選定）', () async {
      final h = _Harness(user: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      expect(h.clears, 0);
      expect(h.owner.value, 'user-a');
      expect(h.gate.access.isReady, isTrue);
      expect(h.gate.access.ownerId, 'user-a');
    });

    test('A 登入、記著 A：照讀', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      expect(h.clears, 0);
      expect(h.owner.writes, isEmpty);
      expect(h.gate.access.ownerId, 'user-a');
    });

    test('A 登入、清乾淨的（登出後換 A 登入）：直接記成 A，不清', () async {
      final h = _Harness(user: 'user-a', owner: '');
      addTearDown(h.dispose);
      await h.start();
      expect(h.clears, 0);
      expect(h.owner.value, 'user-a');
      expect(h.gate.access.ownerId, 'user-a');
    });

    test('A 直接換成 B、清到一半被收掉，以 B 重開（主審 P1-2）：清理期間不放行、主人記成「不知道是誰的」，清完才記 B',
        () async {
      final h = _Harness(user: 'user-b', owner: 'user-a');
      addTearDown(h.dispose);
      h.clearGate = Completer<void>();
      // 清理卡著，啟動照樣回來（#176 主審第 2 輪第 4 件）。
      await h.start();
      expect(h.clears, 1);
      expect(h.accessDuringClear.single.isReady, isFalse);
      expect(h.gate.access.isReady, isFalse, reason: 'B 第一次讀的時候還沒清完');
      expect(h.ownerDuringClear.single, PracticeDataOwnerStore.unknownOwner,
          reason: '清之前先記成不知道是誰的：這時被收掉，重開一定再清');
      expect(h.owner.value, PracticeDataOwnerStore.unknownOwner,
          reason: '清成功之前不會記成 B');

      h.clearGate!.complete();
      await _settle();
      expect(h.owner.value, 'user-b');
      expect(h.gate.access.isReady, isTrue);
      expect(h.gate.access.ownerId, 'user-b');
    });

    test(
        '清理一直卡住：PracticeDataGate.start 照樣回來，狀態是整理中，不擋 App 啟動（#176 主審第 2 輪第 4 件）',
        () async {
      final h = _Harness(user: 'user-b', owner: 'user-a');
      addTearDown(h.dispose);
      h.clearGate = Completer<void>(); // 永遠不放
      final gate = await PracticeDataGate.start(
        authStateChanges: h.auth.stream,
        currentUserId: () => h.user,
        ownerStore: h.owner,
        clear: h._clear,
      ).timeout(const Duration(seconds: 2));
      await _settle();
      expect(h.clears, 1);
      expect(gate.access.status, PracticeDataStatus.syncing);
      expect(gate.access.isReady, isFalse);
    });

    test('平常開 App（主人對得上）：PracticeDataGate.start 回來的時候已經放行，不會先閃「正在整理」',
        () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      final gate = await PracticeDataGate.start(
        authStateChanges: h.auth.stream,
        currentUserId: () => h.user,
        ownerStore: h.owner,
        clear: h._clear,
      );
      expect(gate.access.isReady, isTrue);
      expect(gate.access.ownerId, 'user-a');
      expect(h.clears, 0);
    });

    test('記著「不知道是誰的」（上次清到一半、settings 重建，或值讀不懂）：先清再記，不直接歸給登入的人', () async {
      final h = _Harness(
        user: 'user-a',
        owner: PracticeDataOwnerStore.unknownOwner,
      );
      addTearDown(h.dispose);
      await h.start();
      expect(h.clears, 1);
      expect(h.owner.value, 'user-a');
      expect(h.gate.access.ownerId, 'user-a');
    });
  });

  group('登入狀態變動', () {
    test('A 換成 B：事件一到就在清理之前鎖住（世代加一），清完才放行 B', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      final before = h.gate.access;

      h.clearGate = Completer<void>();
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.clears, 1);
      expect(h.accessDuringClear.single.status, PracticeDataStatus.syncing);
      expect(h.accessDuringClear.single.generation,
          greaterThan(before.generation));
      expect(h.gate.access.isReady, isFalse);
      expect(h.owner.value, PracticeDataOwnerStore.unknownOwner);

      h.clearGate!.complete();
      await _settle();
      expect(h.owner.value, 'user-b');
      expect(h.gate.access.ownerId, 'user-b');
      expect(h.gate.access.isReady, isTrue);
      expect(h.changes.map((a) => a.status), [
        PracticeDataStatus.syncing,
        PracticeDataStatus.ready,
      ]);
    });

    test('上一輪比對剛跑完、還沒收尾時換成 B：事件一到也當場鎖住，不等下一輪比對', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a', syncAuth: true);
      addTearDown(h.dispose);
      await h.start();
      expect(h.gate.access.isReady, isTrue);

      // 再試一次：主人對得上、不用等，這一輪當場比完，但要到下一個 microtask 才收尾。
      final retried = h.gate.retry();
      h.clearGate = Completer<void>();
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      // A 的控制器在事件送到的當下就要過期，不能等收尾之後的下一輪比對才鎖。
      expect(h.gate.access.status, PracticeDataStatus.syncing);
      expect(h.gate.access.ownerId, isNull);

      await _settle();
      expect(h.clears, 1);
      expect(h.owner.value, PracticeDataOwnerStore.unknownOwner);
      h.clearGate!.complete();
      await retried;
      expect(h.owner.value, 'user-b');
      expect(h.gate.access.ownerId, 'user-b');
      expect(h.gate.access.isReady, isTrue);
    });

    test('同一個帳號換 token、更新資料、重複登入事件：不清、世代不變', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      final before = h.gate.access;
      for (final event in [
        AuthChangeEvent.tokenRefreshed,
        AuthChangeEvent.userUpdated,
        AuthChangeEvent.signedIn,
        AuthChangeEvent.initialSession,
        AuthChangeEvent.mfaChallengeVerified,
      ]) {
        h.emit(event);
      }
      await _settle();
      expect(h.clears, 0);
      expect(h.gate.access, before);
      expect(h.changes, isEmpty);
    });

    test('登出：清一次、記成「誰都不是」', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.user = null;
      h.emit(AuthChangeEvent.signedOut);
      await _settle();
      expect(h.clears, 1);
      expect(h.owner.value, '');
      expect(h.gate.access.status, PracticeDataStatus.signedOut);
    });

    test('設定頁登出（登出事件先到，再等清完）：同一次登出只清一次', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.user = null;
      h.emit(AuthChangeEvent.signedOut);
      await Future<void>.delayed(Duration.zero);
      await h.gate.waitUntilSettled();
      await _settle();
      expect(h.clears, 1);
      expect(h.gate.access.status, PracticeDataStatus.signedOut);
    });

    test('設定頁登出（先等清完，登出事件後到）：同一次登出只清一次', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.user = null;
      await h.gate.waitUntilSettled();
      expect(h.clears, 1);
      h.emit(AuthChangeEvent.signedOut);
      await _settle();
      expect(h.clears, 1);
      expect(h.owner.value, '');
      expect(h.gate.access.status, PracticeDataStatus.signedOut);
    });

    test('登出後馬上登回同一個人：還是清一次（任何一條路登出都清，#174 的決定）', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.user = null;
      h.emit(AuthChangeEvent.signedOut);
      h.user = 'user-a';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.clears, 1);
      expect(h.owner.value, 'user-a');
      expect(h.gate.access.ownerId, 'user-a');
      expect(h.gate.access.isReady, isTrue);
    });

    test('比對途中又換人：跑完再比一次，放行的是最後登入的人', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.clearGate = Completer<void>();
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      h.user = 'user-c';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.gate.access.isReady, isFalse);

      h.clearGate!.complete();
      await _settle();
      expect(h.clears, 2, reason: 'B 的那一次清完記成 B，又發現是 C，再清一次');
      expect(h.owner.value, 'user-c');
      expect(h.gate.access.ownerId, 'user-c');
    });

    test('清理期間換人但沒有事件（事件還在路上）：也不會把 B 的資料放行給 C', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.clearGate = Completer<void>();
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      h.user = 'user-c';
      h.clearGate!.complete();
      await _settle();
      expect(h.owner.value, 'user-c');
      expect(h.gate.access.ownerId, 'user-c');
    });

    test('登入狀態的串流出錯：不當成登出，不清、狀態不變', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      final before = h.gate.access;
      h.auth.addError(Exception('network'));
      await _settle();
      expect(h.clears, 0);
      expect(h.gate.access, before);
    });
  });

  group('清不掉', () {
    test('A 換成 B 清不掉：停在「清不掉」、主人記成「不知道是誰的」；按再試一次清好了才放行 B', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.clearError = Exception('disk');
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.gate.access.status, PracticeDataStatus.failed);
      expect(h.gate.access.isReady, isFalse);
      expect(h.owner.value, PracticeDataOwnerStore.unknownOwner);

      h.clearError = null;
      await h.gate.retry();
      expect(h.clears, 2);
      expect(h.owner.value, 'user-b');
      expect(h.gate.access.ownerId, 'user-b');
    });

    test('登出時清不掉：等清完的人拿到例外；再試一次照樣先清', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.clearError = Exception('disk');
      h.user = null;
      await expectLater(
        h.gate.waitUntilSettled(),
        throwsA(isA<PracticeDataCleanupException>()),
      );
      expect(h.gate.access.status, PracticeDataStatus.failed);
      expect(h.owner.value, PracticeDataOwnerStore.unknownOwner);
      h.emit(AuthChangeEvent.signedOut);
      await _settle();
      expect(h.gate.access.status, PracticeDataStatus.failed);

      h.clearError = null;
      await h.gate.waitUntilSettled();
      expect(h.owner.value, '');
      expect(h.gate.access.status, PracticeDataStatus.signedOut);
    });

    test('清完了但主人記不下來：停在「清不掉」、主人停在「不知道是誰的」；再試一次會再清再記', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.owner.writeError = Exception('disk');
      h.owner.failOnlyWritesOf = 'user-b';
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.clears, 1);
      expect(h.gate.access.status, PracticeDataStatus.failed);
      expect(h.owner.value, PracticeDataOwnerStore.unknownOwner);

      h.owner.writeError = null;
      await h.gate.retry();
      expect(h.clears, 2);
      expect(h.owner.value, 'user-b');
      expect(h.gate.access.ownerId, 'user-b');
    });

    test('清不掉之後收到登入狀態變動（例如換 token）：也再試一次', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.clearError = Exception('disk');
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.gate.access.status, PracticeDataStatus.failed);

      h.clearError = null;
      h.emit(AuthChangeEvent.tokenRefreshed);
      await _settle();
      expect(h.gate.access.ownerId, 'user-b');
      expect(h.gate.access.isReady, isTrue);
    });
  });

  group('清之前先記「不知道是誰的」（#176 主審第 2 輪第 1 件）', () {
    test('舊版沒有紀錄、沒有人登入時清不掉，之後 B 登入：先清再記 B，不當成第一次升級直接歸給 B', () async {
      final h = _Harness();
      addTearDown(h.dispose);
      h.clearError = Exception('disk');
      await h.start();
      expect(h.clears, 1);
      expect(h.gate.access.status, PracticeDataStatus.failed);
      expect(h.owner.value, PracticeDataOwnerStore.unknownOwner,
          reason: '要清但還沒清完，記在手機上');

      h.clearError = null;
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.clears, 2, reason: 'B 讀到之前先清掉舊版留下的資料');
      expect(h.owner.value, 'user-b');
      expect(h.gate.access.ownerId, 'user-b');
      expect(h.gate.access.isReady, isTrue);
    });

    test('同上但 App 重開時 B 已經登入：讀到「不知道是誰的」，先清再記 B', () async {
      final first = _Harness();
      first.clearError = Exception('disk');
      await first.start();
      expect(first.owner.value, PracticeDataOwnerStore.unknownOwner);
      await first.dispose();

      final second = _Harness(user: 'user-b', owner: first.owner.value);
      addTearDown(second.dispose);
      await second.start();
      expect(second.clears, 1);
      expect(second.owner.value, 'user-b');
      expect(second.gate.access.ownerId, 'user-b');
    });

    test('連「不知道是誰的」都記不下來（舊版沒有紀錄、沒有人登入）：這次執行期間 B 登入照樣先清；清好之後不再清', () async {
      final h = _Harness();
      addTearDown(h.dispose);
      h.owner.writeError = Exception('disk');
      await h.start();
      expect(h.clears, 0, reason: '記不下來就不開始清');
      expect(h.owner.value, isNull);
      expect(h.gate.access.status, PracticeDataStatus.failed);

      h.owner.writeError = null;
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.clears, 1, reason: '記憶體記著要清');
      expect(h.owner.value, 'user-b');
      expect(h.gate.access.ownerId, 'user-b');

      await h.gate.retry();
      expect(h.clears, 1, reason: '清好、記成 B 之後就不再當成不知道是誰的');
      expect(h.gate.access.ownerId, 'user-b');
    });

    test('每次清的順序：先記「不知道是誰的」，再清，清完才記新的主人', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.ownerDuringClear, [PracticeDataOwnerStore.unknownOwner]);
      expect(h.owner.writes, [PracticeDataOwnerStore.unknownOwner, 'user-b']);
      expect(h.gate.access.ownerId, 'user-b');
    });
  });

  group('生命週期', () {
    test('啟動後是 active；dispose 之後不再處理事件、active 清掉', () async {
      final h = _Harness(user: 'user-a', owner: 'user-a');
      await h.start();
      expect(PracticeDataGate.active, same(h.gate));
      final before = h.gate.access;
      await h.gate.dispose();
      expect(PracticeDataGate.active, isNull);
      h.user = 'user-b';
      h.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(h.clears, 0);
      expect(h.gate.access, before);
      await h.auth.close();
    });

    test('再啟動一次換掉前一個：舊的不再處理事件', () async {
      final first = _Harness(user: 'user-a', owner: 'user-a');
      await first.start();
      final second = _Harness(user: 'user-a', owner: 'user-a');
      addTearDown(second.dispose);
      await second.start();
      expect(PracticeDataGate.active, same(second.gate));
      first.user = 'user-b';
      first.emit(AuthChangeEvent.signedIn);
      await _settle();
      expect(first.clears, 0);
      await first.auth.close();
    });

    test('沒有掛上關卡的環境：一直放行、沒有資料主人、不清任何東西', () async {
      const gate = PracticeDataGate.unmanaged;
      expect(gate.access.isReady, isTrue);
      expect(gate.access.ownerId, isNull);
      expect(gate.access.generation, 0);
      expect(gate.currentUserId(), isNull);
      await gate.retry();
      await gate.waitUntilSettled();
      expect(await gate.changes.isEmpty, isTrue);
    });

    test('空白的帳號 id 當成沒有人登入', () async {
      final h = _Harness(user: '  ', owner: 'user-a');
      addTearDown(h.dispose);
      await h.start();
      expect(h.gate.currentUserId(), isNull);
      expect(h.clears, 1);
      expect(h.owner.value, '');
      expect(h.gate.access.status, PracticeDataStatus.signedOut);
    });
  });

  group('HivePracticeDataOwnerStore', () {
    late Box<dynamic> box;

    setUp(() async {
      Hive.init('./.dart_tool/test_hive_practice_owner');
      box = await Hive.openBox<dynamic>(
        'practice_owner_${DateTime.now().microsecondsSinceEpoch}',
      );
    });

    tearDown(() async {
      await box.deleteFromDisk();
    });

    test('沒有紀錄是 null；空字串、帳號照讀；不是字串當成讀不懂的主人；寫入存字串', () async {
      final store = HivePracticeDataOwnerStore(() => box);
      expect(store.read(), isNull);
      await store.write('');
      expect(store.read(), '');
      await store.write('user-a');
      expect(box.get(HivePracticeDataOwnerStore.storageKey), 'user-a');
      expect(store.read(), 'user-a');
      await box.put(HivePracticeDataOwnerStore.storageKey, 42);
      expect(store.read(), PracticeDataOwnerStore.unknownOwner);
    });
  });
}
