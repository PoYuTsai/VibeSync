// 還沒收到回覆的第一則存在手機上的規則（#269 第 1 項）。整條流程（離開再點她、重開 App 只扣一次）在
// data/providers/practice_first_send_reuse_test.dart。
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_first_send_store.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';

PracticePendingFirstSend _pending(
  String sessionId, {
  String difficulty = 'normal',
}) =>
    PracticePendingFirstSend(
      sessionId: sessionId,
      visiblePracticeThreadId: 'thread-$sessionId',
      profileId: 'practice_girl_004',
      difficulty: difficulty,
      difficultyPreference: PracticeDifficultyPreference.random,
      learningModes: const [
        PracticeLearningMode.game,
        PracticeLearningMode.standard,
      ],
      firstSetupLocked: true,
    );

Iterable<String> _ids(PracticePendingFirstSendStore store) =>
    store.load().map((pending) => pending.sessionId);

void main() {
  group('PracticePendingFirstSend JSON', () {
    test('toJson / fromJson 來回保值，不存訊息內容', () {
      final json = _pending('s1', difficulty: 'challenge').toJson();
      final back = PracticePendingFirstSend.fromJson(json)!;

      expect(back.sessionId, 's1');
      expect(back.visiblePracticeThreadId, 'thread-s1');
      expect(back.profileId, 'practice_girl_004');
      expect(back.difficulty, 'challenge');
      expect(back.difficultyPreference, PracticeDifficultyPreference.random);
      expect(back.learningModes, [
        PracticeLearningMode.game,
        PracticeLearningMode.standard,
      ]);
      expect(back.firstSetupLocked, isTrue);
      expect(json.keys, hasLength(7));
    });

    test('續聊同一位的那一輪：場次編號跟整段對話的編號不同', () {
      expect(_pending('s1').isContinuation, isTrue);
      expect(
        PracticePendingFirstSend.fromJson({
          ..._pending('s1').toJson(),
          'visiblePracticeThreadId': 's1',
        })!
            .isContinuation,
        isFalse,
      );
    });

    test('欄位缺漏或型別不對 → null（當不存在）', () {
      final json = _pending('s1').toJson();
      for (final key in json.keys) {
        expect(
          PracticePendingFirstSend.fromJson({...json}..remove(key)),
          isNull,
          reason: '少了 $key',
        );
        expect(
          PracticePendingFirstSend.fromJson({...json, key: const []}),
          isNull,
          reason: '$key 型別不對',
        );
      }
      expect(PracticePendingFirstSend.fromJson('s1'), isNull);
    });

    test('編號伺服器不收（空的、太長）→ null：拿去用每次都會被拒', () {
      for (final (key, longest) in [
        ('sessionId', 64),
        ('visiblePracticeThreadId', 128),
      ]) {
        PracticePendingFirstSend? withIdOf(int length) =>
            PracticePendingFirstSend.fromJson({
              ..._pending('s1').toJson(),
              key: ''.padLeft(length, 'x'),
            });

        expect(withIdOf(0), isNull, reason: key);
        expect(withIdOf(longest), isNotNull, reason: key);
        expect(withIdOf(longest + 1), isNull, reason: key);
      }
    });

    test('不認得的難度偏好、模式 → 用預設的，編號照樣留著', () {
      final back = PracticePendingFirstSend.fromJson({
        ..._pending('s1').toJson(),
        'difficultyPreference': 'nightmare',
        'learningModes': ['someday'],
      })!;

      expect(back.sessionId, 's1');
      expect(back.difficultyPreference, PracticeDifficultyPreference.normal);
      expect(back.learningModes, [PracticeLearningMode.standard]);
    });
  });

  test('拿掉伺服器不認的模式：剩下前一種試過的，其他不變；沒有別種了 → null', () {
    final tried = _pending('s1');

    final rest = tried.withoutMode(PracticeLearningMode.game)!;

    expect(rest.toJson(), {
      ...tried.toJson(),
      'learningModes': [PracticeLearningMode.standard.wireName],
    });
    expect(rest.withoutMode(PracticeLearningMode.standard), isNull);
  });

  late Box<dynamic> box;

  setUp(() async {
    Hive.init('./.dart_tool/test_hive_pending_first_send');
    final ts = DateTime.now().microsecondsSinceEpoch;
    box = await Hive.openBox<dynamic>('pending_first_send_$ts');
  });

  tearDown(() => box.deleteFromDisk());

  final stores = <String, PracticePendingFirstSendStore Function()>{
    'InMemoryPracticePendingFirstSendStore':
        InMemoryPracticePendingFirstSendStore.new,
    'HivePracticePendingFirstSendStore': () =>
        HivePracticePendingFirstSendStore(() => box, ownerId: 'user-a'),
  };
  for (final MapEntry(key: name, value: create) in stores.entries) {
    group(name, () {
      test('最近送出的在前面；同一場再送就更新、換到最前面', () async {
        final store = create();
        expect(store.load(), isEmpty);

        await store.save(_pending('a'));
        await store.save(_pending('b'));
        expect(_ids(store), ['b', 'a']);

        await store.save(_pending('a', difficulty: 'easy'));
        expect(_ids(store), ['a', 'b']);
        expect(store.load().first.difficulty, 'easy');
      });

      test('只清掉那一場；沒有的不動別場', () async {
        final store = create();
        await store.save(_pending('a'));
        await store.save(_pending('b'));

        await store.clearFor('沒有這一場');
        expect(_ids(store), ['b', 'a']);
        await store.clearFor('b');
        expect(_ids(store), ['a']);
        await store.clearFor('a');
        expect(store.load(), isEmpty);
      });

      test('超過上限丟最舊的', () async {
        final store = create();
        const max = PracticePendingFirstSendStore.maxSessions;
        for (var i = 0; i <= max; i++) {
          await store.save(_pending('$i'));
        }

        expect(_ids(store), hasLength(max));
        expect(_ids(store).first, '$max');
        expect(_ids(store), isNot(contains('0')));
      });
    });
  }

  test('HivePracticePendingFirstSendStore：只看得到自己帳號的，別人的下次寫入就丟掉', () async {
    HivePracticePendingFirstSendStore storeOf(String? ownerId) =>
        HivePracticePendingFirstSendStore(() => box, ownerId: ownerId);
    await storeOf('user-a').save(_pending('a'));

    expect(_ids(storeOf('user-a')), ['a']);
    expect(_ids(storeOf('user-b')), isEmpty);
    expect(_ids(storeOf(null)), isEmpty);
    await storeOf('user-b').save(_pending('b'));
    expect(_ids(storeOf('user-b')), ['b']);
    expect(_ids(storeOf('user-a')), isEmpty);
  });

  group('HivePracticePendingFirstSendStore 讀寫不了的時候', () {
    const key = HivePracticePendingFirstSendStore.storageKey;

    test('整份讀不懂 → 當作沒有，再存就好了', () async {
      final store = HivePracticePendingFirstSendStore(() => box, ownerId: null);
      for (final broken in ['不是 JSON', '{"sessionId":"a"}', 42]) {
        await box.put(key, broken);
        expect(store.load(), isEmpty, reason: '$broken');
      }

      await store.save(_pending('a'));
      expect(_ids(store), ['a']);
    });

    test('只有一筆讀不懂：其他場照樣讀得到', () async {
      await box.put(
        key,
        jsonEncode([
          {'sessionId': '壞掉的'},
          _pending('a').toJson(),
        ]),
      );

      expect(
        _ids(HivePracticePendingFirstSendStore(() => box, ownerId: null)),
        ['a'],
      );
    });

    test('清到沒有就把鍵拿掉；沒有要清的不寫檔', () async {
      final store = HivePracticePendingFirstSendStore(() => box, ownerId: null);
      await store.save(_pending('a'));
      final writes = <BoxEvent>[];
      final watching = box.watch(key: key).listen(writes.add);
      addTearDown(watching.cancel);

      await store.clearFor('b');
      await pumpEventQueue();
      expect(writes, isEmpty);

      await store.clearFor('a');
      expect(box.containsKey(key), isFalse);
    });

    test('box 還沒開（丟例外）：讀回空的，存、清都不往外丟', () async {
      final store = HivePracticePendingFirstSendStore(
        () => throw HiveError('Box not found.'),
        ownerId: null,
      );

      expect(store.load(), isEmpty);
      await store.save(_pending('a'));
      await store.clearFor('a');
    });
  });
}
