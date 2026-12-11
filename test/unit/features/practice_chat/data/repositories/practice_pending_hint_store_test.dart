import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';

PracticePendingHint samplePending() => const PracticePendingHint(
      sessionId: 'sess-1',
      aiCount: 3,
      requestId: 'req-abc',
    );

/// 這一版寫的紀錄：記了帳號、帶寫入憑證。
PracticePendingHint ofOwner(String? owner, String requestId, String token) =>
    PracticePendingHint(
      sessionId: 'sess-1',
      aiCount: 3,
      requestId: requestId,
      ownerRecorded: true,
      ownerId: owner,
      writeToken: token,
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

    test('寫入憑證：有才寫 writeToken 鍵，讀回來一樣；舊版沒有讀成 null', () {
      const written = PracticePendingHint(
        sessionId: 'sess-1',
        aiCount: 3,
        requestId: 'req-abc',
        ownerRecorded: true,
        ownerId: 'user-a',
        writeToken: 'tok-1',
      );
      expect(written.toJson(), {
        'sessionId': 'sess-1',
        'aiCount': 3,
        'requestId': 'req-abc',
        'owner': 'user-a',
        'writeToken': 'tok-1',
      });
      expect(
          PracticePendingHint.fromJson(written.toJson())!.writeToken, 'tok-1');
      expect(samplePending().toJson().containsKey('writeToken'), isFalse);
      expect(
        PracticePendingHint.fromJson(samplePending().toJson())!.writeToken,
        isNull,
      );
      for (final odd in <Object?>[42, '', null]) {
        expect(
          PracticePendingHint.fromJson({
            ...samplePending().toJson(),
            'writeToken': odd,
          })!
              .writeToken,
          isNull,
          reason: '$odd',
        );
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
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null)
            ?.requestId,
        'req-abc',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-2', aiCount: 1, ownerId: null)
            ?.requestId,
        'req-b',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: null,
        requestId: 'wrong-id',
        writeToken: null,
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null)
            ?.requestId,
        'req-abc',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: null,
        requestId: 'req-abc',
        writeToken: null,
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null),
        isNull,
      );
      expect(
        store.loadFor(sessionId: 'sess-2', aiCount: 1, ownerId: null),
        isNotNull,
      );
    });

    test('帳號是格子的一部分；帶憑證只清得到自己那一次寫入', () async {
      final store = InMemoryPracticePendingHintStore();
      await store.save(ofOwner('user-a', 'req-a', 'tok-a'));
      await store.save(ofOwner('user-b', 'req-b', 'tok-b'));
      await store.save(ofOwner(null, 'req-n', 'tok-n'));

      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.requestId,
        'req-a',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-b')
            ?.requestId,
        'req-b',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null)
            ?.requestId,
        'req-n',
      );

      // 同一個 id 被之後的寫入換了憑證：舊憑證清不到。
      await store.save(ofOwner('user-a', 'req-a', 'tok-a2'));
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-a',
        writeToken: 'tok-a',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.writeToken,
        'tok-a2',
      );
      // 別的帳號的格子清不到。
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-b',
        requestId: 'req-a',
        writeToken: null,
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a'),
        isNotNull,
      );
      // 自己的憑證清得到；不帶憑證（結果已存好）同一個 id 也清得到。
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-a',
        writeToken: 'tok-a2',
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a'),
        isNull,
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-b',
        requestId: 'req-b',
        writeToken: null,
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-b'),
        isNull,
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null)
            ?.requestId,
        'req-n',
      );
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

    test('save 落地 → loadFor 取回同一份', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(samplePending());

      final back =
          store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null);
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
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null)
            ?.requestId,
        'req-abc',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-2', aiCount: 1, ownerId: null)
            ?.requestId,
        'req-b',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: null,
        requestId: 'req-abc',
        writeToken: null,
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null),
        isNull,
      );
      expect(
        store.loadFor(sessionId: 'sess-2', aiCount: 1, ownerId: null),
        isNotNull,
      );
    });

    test('只有一個寫入點：save 只寫這個帳號的那一格，一次 put', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(ofOwner('user-a', 'req-a', 'tok-a'));

      expect(box.keys.toList(), [
        HivePracticePendingHintStore.storageKeyFor(
          ownerId: 'user-a',
          sessionId: 'sess-1',
          aiCount: 3,
        ),
      ]);
      // 舊版的「最近一筆」不再寫。
      expect(store.load(), isNull);
      expect(
        jsonDecode(box.get(HivePracticePendingHintStore.storageKeyFor(
          ownerId: 'user-a',
          sessionId: 'sess-1',
          aiCount: 3,
        )) as String),
        ofOwner('user-a', 'req-a', 'tok-a').toJson(),
      );
    });

    test('格子按帳號分開：B 寫不到、也清不到 A 的那一格（#173 主審第 2 輪新增 P1）', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(ofOwner('user-a', 'req-a', 'tok-a'));
      await store.save(ofOwner('user-b', 'req-b', 'tok-b'));
      await store.save(ofOwner(null, 'req-n', 'tok-n'));

      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.requestId,
        'req-a',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-b')
            ?.requestId,
        'req-b',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: null)
            ?.requestId,
        'req-n',
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-c'),
        isNull,
      );

      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-b',
        requestId: 'req-b',
        writeToken: 'tok-b',
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-b'),
        isNull,
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.requestId,
        'req-a',
      );
    });

    test('帶憑證只清得到自己那一次寫入；不帶憑證清同一個 id；id 不同不動', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(ofOwner('user-a', 'req-a', 'tok-1'));
      // 之後同一個 id 又寫了一次（別的控制器沿用）。
      await store.save(ofOwner('user-a', 'req-a', 'tok-2'));

      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-a',
        writeToken: 'tok-1',
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.writeToken,
        'tok-2',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-other',
        writeToken: null,
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a'),
        isNotNull,
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-a',
        writeToken: 'tok-2',
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a'),
        isNull,
      );

      await store.save(ofOwner('user-a', 'req-a', 'tok-3'));
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-a',
        writeToken: null,
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a'),
        isNull,
      );
    });

    test('舊版不分帳號的紀錄：讀得到（呼叫端判斷歸屬），原件不寫、不清', () async {
      final store = HivePracticePendingHintStore(() => box);
      final legacyKey = HivePracticePendingHintStore.legacyStorageKeyFor(
        sessionId: 'sess-1',
        aiCount: 3,
      );
      final legacyRaw = jsonEncode(samplePending().toJson());
      await box.put(legacyKey, legacyRaw);

      for (final owner in <String?>['user-a', 'user-b', null]) {
        expect(
          store
              .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: owner)
              ?.requestId,
          'req-abc',
          reason: '$owner',
        );
      }

      // A 沿用：寫的是 A 自己的那一格；之後 A 清自己的、不帶憑證清同一個 id，舊版原件都在。
      await store.save(ofOwner('user-a', 'req-abc', 'tok-a'));
      expect(box.get(legacyKey), legacyRaw);
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-abc',
        writeToken: 'tok-a',
      );
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-abc',
        writeToken: null,
      );
      expect(box.get(legacyKey), legacyRaw);
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-b')
            ?.requestId,
        'req-abc',
      );

      // 這個帳號自己那一格有東西就先用自己的。
      await store.save(ofOwner('user-a', 'req-new', 'tok-n'));
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.requestId,
        'req-new',
      );
    });

    test('沿用過舊版之後清掉自己那一格：改記「舊版處理過了」，不再退回舊版；別的帳號照舊讀得到（#173 主審第 3 輪 P2）',
        () async {
      final store = HivePracticePendingHintStore(() => box);
      final legacyKey = HivePracticePendingHintStore.legacyStorageKeyFor(
        sessionId: 'sess-1',
        aiCount: 3,
      );
      final legacyRaw = jsonEncode(samplePending().toJson());
      await box.put(legacyKey, legacyRaw);
      await box.put(HivePracticePendingHintStore.storageKey, legacyRaw);
      final keyA = HivePracticePendingHintStore.storageKeyFor(
        ownerId: 'user-a',
        sessionId: 'sess-1',
        aiCount: 3,
      );
      PracticePendingHint? loadA() =>
          store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a');
      Future<void> clearA(String requestId, String? token) => store.clearFor(
            sessionId: 'sess-1',
            aiCount: 3,
            ownerId: 'user-a',
            requestId: requestId,
            writeToken: token,
          );

      // A 沿用舊版的 id，拿到結果之後清自己那一格。
      await store.save(ofOwner('user-a', 'req-abc', 'tok-a'));
      await clearA('req-abc', 'tok-a');
      expect(box.get(keyA), isNotNull, reason: '改記成舊版處理過了，不刪');
      expect(loadA(), isNull, reason: '不再退回舊版');
      // 舊版原件不動；別的帳號照舊讀得到（能不能用由呼叫端判斷）。
      expect(box.get(legacyKey), legacyRaw);
      expect(box.get(HivePracticePendingHintStore.storageKey), legacyRaw);
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-b')
            ?.requestId,
        'req-abc',
      );

      // 記號清不掉：不帶憑證清同一個 id、帶別的憑證，都不動。
      await clearA('req-abc', null);
      await clearA('req-abc', 'tok-other');
      expect(box.get(keyA), isNotNull);
      expect(loadA(), isNull);

      // 之後按的新 id 照常寫進去、讀得到；清掉時舊版還在，又記回「處理過了」。
      await store.save(ofOwner('user-a', 'req-m', 'tok-m'));
      expect(loadA()?.requestId, 'req-m');
      await clearA('req-m', 'tok-m');
      expect(loadA(), isNull);

      // 只剩舊版「最近一筆」也一樣。
      await box.delete(legacyKey);
      await store.save(ofOwner('user-a', 'req-n', 'tok-n'));
      await clearA('req-n', 'tok-n');
      expect(box.get(keyA), isNotNull);
      expect(loadA(), isNull);

      // 舊版的紀錄是別的回合的，或已經沒了（例如登出清掉）：清自己那一格就是真的刪。
      await box.put(
        HivePracticePendingHintStore.storageKey,
        jsonEncode(const PracticePendingHint(
          sessionId: 'sess-1',
          aiCount: 4,
          requestId: 'req-other-turn',
        ).toJson()),
      );
      await store.save(ofOwner('user-a', 'req-o', 'tok-o'));
      await clearA('req-o', 'tok-o');
      expect(box.get(keyA), isNull);
    });

    test('舊版「最近一筆」：分場鍵沒有時退回它；指紋不合不給', () async {
      final store = HivePracticePendingHintStore(() => box);
      await box.put(
        HivePracticePendingHintStore.storageKey,
        jsonEncode(samplePending().toJson()),
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.requestId,
        'req-abc',
      );
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 4, ownerId: 'user-a'),
        isNull,
      );
      expect(
        store.loadFor(sessionId: 'sess-2', aiCount: 3, ownerId: 'user-a'),
        isNull,
      );
      // 分場鍵比「最近一筆」優先。
      await box.put(
        HivePracticePendingHintStore.legacyStorageKeyFor(
          sessionId: 'sess-1',
          aiCount: 3,
        ),
        jsonEncode(const PracticePendingHint(
          sessionId: 'sess-1',
          aiCount: 3,
          requestId: 'req-v2',
        ).toJson()),
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.requestId,
        'req-v2',
      );
    });

    test('這一版的格子壞掉或寫的是別的帳號：當作沒有，退回舊版紀錄', () async {
      final store = HivePracticePendingHintStore(() => box);
      final keyA = HivePracticePendingHintStore.storageKeyFor(
        ownerId: 'user-a',
        sessionId: 'sess-1',
        aiCount: 3,
      );
      await box.put(keyA, 'not-json{');
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a'),
        isNull,
      );
      await box.put(keyA, jsonEncode(ofOwner('user-b', 'req-b', 't').toJson()));
      expect(
        store.loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a'),
        isNull,
      );
      // 壞掉的不清（比對不到），之後的 save 直接蓋過去。
      await store.clearFor(
        sessionId: 'sess-1',
        aiCount: 3,
        ownerId: 'user-a',
        requestId: 'req-b',
        writeToken: null,
      );
      expect(box.get(keyA), isNotNull);
      await box.put(
        HivePracticePendingHintStore.legacyStorageKeyFor(
          sessionId: 'sess-1',
          aiCount: 3,
        ),
        jsonEncode(samplePending().toJson()),
      );
      expect(
        store
            .loadFor(sessionId: 'sess-1', aiCount: 3, ownerId: 'user-a')
            ?.requestId,
        'req-abc',
      );
    });

    test('鍵：未登入用 -，跟任何帳號都分得開；場次去頭尾空白', () {
      expect(
        HivePracticePendingHintStore.storageKeyFor(
          ownerId: null,
          sessionId: ' sess-1 ',
          aiCount: 3,
        ),
        'practice_pending_hint:v3:-:c2Vzcy0x:3',
      );
      expect(
        HivePracticePendingHintStore.storageKeyFor(
          ownerId: 'user-a',
          sessionId: 'sess-1',
          aiCount: 3,
        ),
        'practice_pending_hint:v3:dXNlci1h:c2Vzcy0x:3',
      );
      expect(
        HivePracticePendingHintStore.legacyStorageKeyFor(
          sessionId: ' sess-1 ',
          aiCount: 3,
        ),
        'practice_pending_hint:v2:c2Vzcy0x:3',
      );
    });

    test('損毀資料 → load 回 null（不丟例外）', () async {
      await box.put('practice_pending_hint', 'not-json{');
      expect(HivePracticePendingHintStore(() => box).load(), isNull);
    });

    test('clear 清掉所有提示 pending（這一版、舊版分場鍵與「最近一筆」），別的鍵不動', () async {
      final store = HivePracticePendingHintStore(() => box);
      await store.save(ofOwner('user-a', 'req-a', 'tok-a'));
      await store.save(ofOwner(null, 'req-n', 'tok-n'));
      await box.put(
        HivePracticePendingHintStore.legacyStorageKeyFor(
          sessionId: 'sess-1',
          aiCount: 3,
        ),
        jsonEncode(samplePending().toJson()),
      );
      await box.put(
        HivePracticePendingHintStore.storageKey,
        jsonEncode(samplePending().toJson()),
      );
      await box.put('practice_pending_hint_other', 'keep');

      await store.clear();

      expect(store.load(), isNull);
      expect(box.keys.toList(), ['practice_pending_hint_other']);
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
