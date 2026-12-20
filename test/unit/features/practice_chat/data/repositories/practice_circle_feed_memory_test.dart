// 「她們的動態」各清單記在記憶體裡的第一頁（載入優化 PR-10c）：誰能用、什麼時候當作沒有、最多幾個。
//
// 釘的是「安靜地錯」的形狀：別的帳號的、過期的、手機時鐘往回調的、練習室資料清過的那一份還拿來畫，清單一直
// 加上去不會拿掉，或話題看多了擠掉一定留著的為你推薦與追蹤中。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_memory.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_local_data_fence.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';

void main() {
  final savedAt = DateTime.utc(2026, 12, 19, 8);
  var epoch = 0;
  var access = const PracticeDataAccess(
    status: PracticeDataStatus.ready,
    ownerId: 'user-1',
    generation: 1,
  );

  setUp(() {
    epoch = 0;
    access = const PracticeDataAccess(
      status: PracticeDataStatus.ready,
      ownerId: 'user-1',
      generation: 1,
    );
  });

  PracticeCircleFeedMemoryEntry entry({
    String owner = 'user-1',
    String? cursor,
  }) =>
      PracticeCircleFeedMemoryEntry(
        owner: owner,
        savedAt: savedAt,
        items: const [],
        nextCursor: cursor,
        trending: const [],
        features: const CircleFeatures(circle: true, feedCache: true),
        fence: PracticeLocalDataFence(
          currentEpoch: () => epoch,
          currentAccess: () => access,
        ),
      );

  test('記的是這個帳號的、24 小時內、資料都沒換過：讀得到', () {
    final memory = PracticeCircleFeedMemory<String>()
      ..write('following', entry(cursor: 'c1'));
    expect(
      memory.read('following', owner: 'user-1', now: savedAt)?.nextCursor,
      'c1',
    );
    expect(
      memory.read(
        'following',
        owner: 'user-1',
        now: savedAt.add(kPracticeCircleFeedSnapshotTtl),
      ),
      isNotNull,
      reason: '剛好 24 小時還算',
    );
    expect(memory.read('topic', owner: 'user-1', now: savedAt), isNull);
  });

  test('別的帳號的、過了 24 小時、手機時鐘往回調到記的時間之前：當作沒有，並拿掉', () {
    for (final (reason, owner, now) in [
      ('別的帳號', 'user-2', savedAt),
      (
        '過了 24 小時',
        'user-1',
        savedAt.add(
          kPracticeCircleFeedSnapshotTtl + const Duration(microseconds: 1),
        ),
      ),
      ('時鐘往回調', 'user-1', savedAt.subtract(const Duration(seconds: 1))),
    ]) {
      final memory = PracticeCircleFeedMemory<String>()
        ..write('following', entry());
      expect(memory.read('following', owner: owner, now: now), isNull,
          reason: reason);
      expect(
        memory.read('following', owner: 'user-1', now: savedAt),
        isNull,
        reason: '$reason：已經拿掉',
      );
    }
  });

  test('練習室資料清過、資料關卡換過狀態或沒放行：當作沒有', () {
    for (final (reason, change) in <(String, void Function())>[
      ('練習室資料清過', () => epoch++),
      (
        '資料關卡換過狀態',
        () => access = const PracticeDataAccess(
              status: PracticeDataStatus.ready,
              ownerId: 'user-1',
              generation: 2,
            ),
      ),
      (
        '資料關卡整理中',
        () => access = const PracticeDataAccess(
              status: PracticeDataStatus.syncing,
              generation: 1,
            ),
      ),
    ]) {
      epoch = 0;
      access = const PracticeDataAccess(
        status: PracticeDataStatus.ready,
        ownerId: 'user-1',
        generation: 1,
      );
      final memory = PracticeCircleFeedMemory<String>()
        ..write('following', entry());
      change();
      expect(memory.read('following', owner: 'user-1', now: savedAt), isNull,
          reason: reason);
    }
  });

  test('最多 4 個清單：多的拿掉最久沒讀也沒寫的；同一個清單再寫一次不多占', () {
    final memory = PracticeCircleFeedMemory<String>();
    expect(memory.capacity, 4);
    for (final key in ['a', 'b', 'c', 'd']) {
      memory.write(key, entry(cursor: key));
    }
    // 讀過 a、再寫一次 b：最久沒碰的是 c。
    expect(memory.read('a', owner: 'user-1', now: savedAt), isNotNull);
    memory.write('b', entry(cursor: 'b2'));
    memory.write('e', entry(cursor: 'e'));
    expect(memory.read('c', owner: 'user-1', now: savedAt), isNull);
    for (final (key, cursor) in [
      ('a', 'a'),
      ('b', 'b2'),
      ('d', 'd'),
      ('e', 'e')
    ]) {
      expect(
        memory.read(key, owner: 'user-1', now: savedAt)?.nextCursor,
        cursor,
        reason: key,
      );
    }
  });

  test('一定留著的清單（為你推薦、追蹤中）：話題再多也不擠掉，話題只留最近兩個（PR-10c 預審）', () {
    final memory = PracticeCircleFeedMemory<String>(
      pinned: {'home', 'following'},
    );
    for (final key in ['home', 'following', 'a', 'b', 'c']) {
      memory.write(key, entry(cursor: key));
    }
    // 最久沒碰的是 home，但它一定留著：拿掉的是最久沒用的話題 a。
    expect(memory.read('a', owner: 'user-1', now: savedAt), isNull);
    // 讀過 b：再來一個話題，拿掉的是 c。
    expect(memory.read('b', owner: 'user-1', now: savedAt), isNotNull);
    memory.write('d', entry(cursor: 'd'));
    expect(memory.read('c', owner: 'user-1', now: savedAt), isNull);
    for (final key in ['home', 'following', 'b', 'd']) {
      expect(
        memory.read(key, owner: 'user-1', now: savedAt)?.nextCursor,
        key,
        reason: key,
      );
    }
  });

  test('整份清掉：都讀不到，清過幾次加一', () {
    final memory = PracticeCircleFeedMemory<String>()
      ..write('a', entry())
      ..write('b', entry());
    expect(memory.generation, 0);
    memory.clear();
    expect(memory.generation, 1);
    expect(memory.read('a', owner: 'user-1', now: savedAt), isNull);
    expect(memory.read('b', owner: 'user-1', now: savedAt), isNull);
  });
}
