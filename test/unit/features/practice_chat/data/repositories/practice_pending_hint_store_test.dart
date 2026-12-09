import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';

PracticePendingHint samplePending() => const PracticePendingHint(
      sessionId: 'sess-1',
      aiCount: 3,
      requestId: 'req-abc',
    );

void main() {
  group('PracticePendingHint JSON', () {
    test('toJson / fromJson 來回保值', () {
      final back = PracticePendingHint.fromJson(samplePending().toJson());

      expect(back, isNotNull);
      expect(back!.sessionId, 'sess-1');
      expect(back.aiCount, 3);
      expect(back.requestId, 'req-abc');
    });

    test('prefetchOnly and quote identity round-trip; old rows read as formal',
        () {
      const prefetched = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        prefetchOnly: true,
        quoteIdentity: 'g:practice_girl_007:2026-12-07:1|fresh',
      );
      expect(prefetched.toJson(), {
        'sessionId': 'sess-1',
        'aiCount': 3,
        'requestId': 'req-abc',
        'prefetchOnly': true,
        'quote': 'g:practice_girl_007:2026-12-07:1|fresh',
      });
      final back = PracticePendingHint.fromJson(prefetched.toJson())!;
      expect(back.prefetchOnly, true);
      expect(back.quoteIdentity, 'g:practice_girl_007:2026-12-07:1|fresh');

      // 沒有引用、正式送出過：JSON 跟加這兩個欄位之前一樣。
      expect(samplePending().toJson(), {
        'sessionId': 'sess-1',
        'aiCount': 3,
        'requestId': 'req-abc',
      });
      final legacy = PracticePendingHint.fromJson(samplePending().toJson())!;
      expect(legacy.prefetchOnly, false);
      expect(legacy.quoteIdentity, isNull);

      // 壞掉的值不讀成「只用在預先產生」：寧可沿用 id，不冒多扣的險。
      final odd = PracticePendingHint.fromJson({
        ...samplePending().toJson(),
        'prefetchOnly': 'true',
        'quote': '',
      })!;
      expect(odd.prefetchOnly, false);
      expect(odd.quoteIdentity, isNull);
    });

    test('登入者：記了才寫 owner 鍵（未登入寫 null），讀回來分得出舊版', () {
      const a = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        ownerRecorded: true,
        ownerId: 'user-a',
      );
      expect(a.toJson(), {
        'sessionId': 'sess-1',
        'aiCount': 3,
        'requestId': 'req-abc',
        'owner': 'user-a',
      });
      final back = PracticePendingHint.fromJson(a.toJson())!;
      expect(back.ownerRecorded, isTrue);
      expect(back.ownerId, 'user-a');

      const signedOut = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        ownerRecorded: true,
      );
      expect(signedOut.toJson(), containsPair('owner', null));
      final signedOutBack = PracticePendingHint.fromJson(signedOut.toJson())!;
      expect(signedOutBack.ownerRecorded, isTrue);
      expect(signedOutBack.ownerId, isNull);

      // 9c 之前的版本寫的沒有 owner 鍵。
      final legacy = PracticePendingHint.fromJson(samplePending().toJson())!;
      expect(legacy.ownerRecorded, isFalse);
      expect(legacy.ownerId, isNull);

      // 型別不對或只有空白：當成未登入，不會變成別人的。
      for (final odd in <Object?>[42, '', '   ']) {
        final read = PracticePendingHint.fromJson({
          ...samplePending().toJson(),
          'owner': odd,
        })!;
        expect(read.ownerRecorded, isTrue, reason: '$odd');
        expect(read.ownerId, isNull, reason: '$odd');
      }
    });

    test('belongsTo：記了登入者只給同一個人；舊版只有正式、沒引用的才沿用', () {
      const ofA = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        ownerRecorded: true,
        ownerId: 'user-a',
      );
      expect(ofA.belongsTo('user-a'), isTrue);
      expect(ofA.belongsTo('user-b'), isFalse);
      expect(ofA.belongsTo(null), isFalse);

      const ofNobody = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        ownerRecorded: true,
      );
      expect(ofNobody.belongsTo(null), isTrue);
      expect(ofNobody.belongsTo('user-a'), isFalse);

      // 舊版：伺服器的提示紀錄按帳號分開，誰拿到都只重播得到自己的。
      expect(samplePending().belongsTo('user-a'), isTrue);
      expect(samplePending().belongsTo(null), isTrue);
      // 沒記登入者卻有引用欄位的（正式版不會寫出這種）不給任何人用。
      const prefetchedLegacy = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        prefetchOnly: true,
      );
      expect(prefetchedLegacy.belongsTo('user-a'), isFalse);
      const quotedLegacy = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        quoteIdentity: 'g:practice_girl_007:2026-12-07:1',
      );
      expect(quotedLegacy.belongsTo('user-a'), isFalse);
      expect(quotedLegacy.belongsTo(null), isFalse);
    });

    test('欄位缺漏或型別不對 → null（當不存在）', () {
      expect(PracticePendingHint.fromJson({}), isNull);
      expect(
        PracticePendingHint.fromJson(
          samplePending().toJson()..remove('requestId'),
        ),
        isNull,
      );
      expect(
        PracticePendingHint.fromJson(
          samplePending().toJson()..['aiCount'] = 'three',
        ),
        isNull,
      );
      expect(
        PracticePendingHint.fromJson(
          samplePending().toJson()..['sessionId'] = '',
        ),
        isNull,
      );
    });
  });

  group('InMemoryPracticePendingHintStore', () {
    test('save → load → clear', () async {
      final store = InMemoryPracticePendingHintStore();
      expect(store.load(), isNull);

      await store.save(samplePending());
      expect(store.load()!.requestId, 'req-abc');

      await store.clear();
      expect(store.load(), isNull);
    });

    test('keeps independent session/turn slots and clears by identity',
        () async {
      final store = InMemoryPracticePendingHintStore();
      await store.save(samplePending());
      await store.save(const PracticePendingHint(
        sessionId: 'sess-2',
        aiCount: 1,
        requestId: 'req-b',
      ));

      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3)?.requestId,
        'req-abc',
      );
      expect(
        store.loadFor(sessionId: 'sess-2', aiCount: 1)?.requestId,
        'req-b',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'wrong-id',
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3)?.requestId,
        'req-abc',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
      );
      expect(store.loadFor(sessionId: 'sess-1', aiCount: 3), isNull);
      expect(store.loadFor(sessionId: 'sess-2', aiCount: 1), isNotNull);
    });
  });

  group('HivePracticePendingHintStore', () {
    late Box box;

    setUp(() async {
      Hive.init('./.dart_tool/test_hive_pending_hint');
      final ts = DateTime.now().microsecondsSinceEpoch;
      box = await Hive.openBox('pending_hint_$ts');
    });

    tearDown(() async {
      await box.deleteFromDisk();
    });

    test('save 落地 → load 取回同一份', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(samplePending());

      final back = store.load();
      expect(back, isNotNull);
      expect(back!.sessionId, 'sess-1');
      expect(back.aiCount, 3);
      expect(back.requestId, 'req-abc');
    });

    test('A and B persist independently across session switches', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(samplePending());
      await store.save(const PracticePendingHint(
        sessionId: 'sess-2',
        aiCount: 1,
        requestId: 'req-b',
      ));

      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3)?.requestId,
        'req-abc',
      );
      expect(
        store.loadFor(sessionId: 'sess-2', aiCount: 1)?.requestId,
        'req-b',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
      );
      expect(store.loadFor(sessionId: 'sess-1', aiCount: 3), isNull);
      expect(store.loadFor(sessionId: 'sess-2', aiCount: 1), isNotNull);
    });

    test('損毀資料 → load 回 null（不丟例外）', () async {
      await box.put('practice_pending_hint', 'not-json{');
      expect(HivePracticePendingHintStore(() => box).load(), isNull);
    });

    test('clear 後 load 回 null', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(samplePending());
      await store.clear();
      expect(store.load(), isNull);
    });

    test('box getter 丟例外時 load/clear fail-open，但 save 回報 durability failure',
        () async {
      final store = HivePracticePendingHintStore(
        () => throw HiveError('Box not found'),
      );
      expect(store.load(), isNull);
      await expectLater(
        store.save(samplePending()),
        throwsA(isA<HiveError>()),
      );
      await store.clear();
    });
  });
}
