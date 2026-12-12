// 角色圖鑑集合的真相源守門：server 的翻牌事件，不是裝置本機。
//
// 這組測試釘死 2026-08-13 收掉的那個病：本機那份集合跨帳號、刪帳號清得掉磁碟
// 卻清不掉常駐快取，帳號與圖鑑必然對不上。另外釘住重整的兩個競態：第一次載入還沒
// 回來就重整（#141 主審 P2），以及重整還沒回來就換帳號；還有換帳號後新帳號的還在讀
// （或讀不到）時，畫面與加卡不沿用上一個帳號的那一份（#186 第 7 件）。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';

class _CollectionApi extends PracticeChatApiService {
  _CollectionApi(this.responses);

  /// 每次呼叫依序取一筆；丟 Exception 的項目代表該次失敗。
  final List<Object> responses;
  int calls = 0;

  @override
  Future<Set<String>> fetchPracticeCollection() async {
    final next = responses[calls.clamp(0, responses.length - 1)];
    calls++;
    if (next is Exception) throw next;
    return (next as Set).cast<String>();
  }
}

/// 每次呼叫依序回一個 Future：測試可以讓某一次晚一點回來。
class _GatedCollectionApi extends PracticeChatApiService {
  _GatedCollectionApi(this.responses);

  final List<Future<Set<String>>> responses;
  int calls = 0;

  @override
  Future<Set<String>> fetchPracticeCollection() => responses[calls++];
}

void main() {
  ProviderContainer makeContainer({
    required PracticeChatApiService api,
    required Stream<String?> owners,
  }) {
    final container = ProviderContainer(
      overrides: [
        practiceChatApiServiceProvider.overrideWithValue(api),
        practiceCollectionOwnerProvider.overrideWith((ref) => owners),
      ],
    );
    addTearDown(container.dispose);
    return container;
  }

  test('登入中 → 圖鑑就是 server 說的那份', () async {
    final api = _CollectionApi([
      {'practice_girl_004'}
    ]);
    final container = makeContainer(
      api: api,
      owners: Stream<String?>.value('user-a'),
    );

    final collection = await container.read(practiceCollectionProvider.future);

    expect(collection.profileIds, {'practice_girl_004'});
    expect(collection.owner, 'user-a', reason: '收藏帶著讀它時登入的帳號');
    expect(api.calls, 1);
  });

  test('未登入 → 空集合，且絕不打 server', () async {
    final api = _CollectionApi([
      {'practice_girl_004'}
    ]);
    final container = makeContainer(
      api: api,
      owners: Stream<String?>.value(null),
    );

    final collection = await container.read(practiceCollectionProvider.future);
    expect(collection.profileIds, isEmpty);
    expect(collection.owner, isNull);
    expect(api.calls, 0);
  });

  test('換帳號 → 整份重抓，絕不沿用上一個帳號的圖鑑', () async {
    final api = _CollectionApi([
      {'practice_girl_004', 'practice_girl_009'},
      {'practice_girl_030'},
    ]);
    final owners = StreamController<String?>();
    addTearDown(owners.close);
    final container = makeContainer(api: api, owners: owners.stream);

    final sub = container.listen(practiceCollectionProvider, (_, __) {});
    addTearDown(sub.close);

    owners.add('user-a');
    expect(
      (await container.read(practiceCollectionProvider.future)).profileIds,
      {'practice_girl_004', 'practice_girl_009'},
    );

    owners.add('user-b');
    await pumpEventQueue();
    expect(
      (await container.read(practiceCollectionProvider.future)).profileIds,
      {'practice_girl_030'},
    );
    expect(api.calls, 2);
  });

  test('翻牌樂觀 +1；集合還沒載到時不硬造一份只有一張卡的圖鑑', () async {
    final api = _CollectionApi([
      {'practice_girl_004'}
    ]);
    final container = makeContainer(
      api: api,
      owners: Stream<String?>.value('user-a'),
    );
    final notifier = container.read(practiceCollectionProvider.notifier);

    // build 還沒完成（AsyncLoading）→ add 不得偽造集合。
    notifier.add('practice_girl_010');
    expect(container.read(practiceUnlockedProfileIdsProvider), isEmpty);

    await container.read(practiceCollectionProvider.future);
    notifier.add('practice_girl_010');

    expect(container.read(practiceUnlockedProfileIdsProvider),
        {'practice_girl_004', 'practice_girl_010'});
  });

  test('讀取失敗 → error 狀態，絕不謊報空圖鑑；重試成功即補回', () async {
    final api = _CollectionApi([
      Exception('boom'),
      {'practice_girl_004'},
    ]);
    final container = makeContainer(
      api: api,
      owners: Stream<String?>.value('user-a'),
    );
    final sub = container.listen(practiceCollectionProvider, (_, __) {});
    addTearDown(sub.close);

    await expectLater(
      container.read(practiceCollectionProvider.future),
      throwsA(isA<Exception>()),
    );
    // 空集合只是「畫不出格子」的呈現值，狀態本身必須是 error（畫面才會出重試）。
    expect(container.read(practiceCollectionProvider).hasError, true);
    expect(container.read(practiceUnlockedProfileIdsProvider), isEmpty);

    await container.read(practiceCollectionProvider.notifier).refresh();

    expect(container.read(practiceUnlockedProfileIdsProvider),
        {'practice_girl_004'});
  });

  test('第一次載入還沒回來就重整：不另外打一次，等它回來（#141 主審 P2）', () async {
    final first = Completer<Set<String>>();
    final api = _GatedCollectionApi([
      first.future,
      Future.value({'practice_girl_030'}),
    ]);
    final container = makeContainer(
      api: api,
      owners: Stream<String?>.value('user-a'),
    );
    final sub = container.listen(practiceCollectionProvider, (_, __) {});
    addTearDown(sub.close);
    await pumpEventQueue();
    expect(api.calls, 1);

    final refreshing =
        container.read(practiceCollectionProvider.notifier).refresh();
    await pumpEventQueue();
    expect(api.calls, 1, reason: '第一次還在路上：不另外打一次');

    first.complete({'practice_girl_004'});
    await refreshing;
    expect(container.read(practiceCollectionProvider).value?.profileIds,
        {'practice_girl_004'});

    // 回來之後再重整才真的打。
    await container.read(practiceCollectionProvider.notifier).refresh();
    expect(api.calls, 2);
    expect(container.read(practiceCollectionProvider).value?.profileIds,
        {'practice_girl_030'});
  });

  test('第一次載入還沒回來就重整、它失敗：顯示錯誤；之後重試才打第二次', () async {
    final first = Completer<Set<String>>();
    final api = _GatedCollectionApi([
      first.future,
      Future.value({'practice_girl_004'}),
    ]);
    final container = makeContainer(
      api: api,
      owners: Stream<String?>.value('user-a'),
    );
    final sub = container.listen(practiceCollectionProvider, (_, __) {});
    addTearDown(sub.close);
    await pumpEventQueue();

    final refreshing =
        container.read(practiceCollectionProvider.notifier).refresh();
    first.completeError(Exception('boom'));
    await refreshing;
    expect(container.read(practiceCollectionProvider).hasError, isTrue);
    expect(api.calls, 1);

    await container.read(practiceCollectionProvider.notifier).refresh();
    expect(api.calls, 2);
    expect(container.read(practiceCollectionProvider).value?.profileIds,
        {'practice_girl_004'});
  });

  test('重整還沒回來就換帳號：前一個帳號的圖鑑晚回來也蓋不掉新帳號的', () async {
    final lateA = Completer<Set<String>>();
    final api = _GatedCollectionApi([
      Future.value({'practice_girl_004'}),
      lateA.future,
      Future.value({'practice_girl_030'}),
    ]);
    final owners = StreamController<String?>();
    addTearDown(owners.close);
    final container = makeContainer(api: api, owners: owners.stream);
    final sub = container.listen(practiceCollectionProvider, (_, __) {});
    addTearDown(sub.close);

    owners.add('user-a');
    await container.read(practiceCollectionProvider.future);
    final refreshing =
        container.read(practiceCollectionProvider.notifier).refresh();
    await pumpEventQueue();
    expect(api.calls, 2);

    owners.add('user-b');
    await pumpEventQueue();
    expect((await container.read(practiceCollectionProvider.future)).profileIds,
        {'practice_girl_030'});

    lateA.complete({'practice_girl_004', 'practice_girl_009'});
    await refreshing;
    await pumpEventQueue();
    expect(container.read(practiceCollectionProvider).value?.profileIds,
        {'practice_girl_030'});
  });

  testWidgets('讀取卡住：逾時變成錯誤，等著它的重試也跟著結束；再按一次才重打（預審 P3）', (tester) async {
    final stuck = Completer<Set<String>>();
    final api = _GatedCollectionApi([
      stuck.future,
      Future.value({'practice_girl_004'}),
    ]);
    final container = makeContainer(
      api: api,
      owners: Stream<String?>.value('user-a'),
    );
    final sub = container.listen(practiceCollectionProvider, (_, __) {});
    addTearDown(sub.close);
    await tester.pump();
    expect(api.calls, 1);

    var retried = false;
    unawaited(container
        .read(practiceCollectionProvider.notifier)
        .refresh()
        .then((_) => retried = true));
    await tester.pump(const Duration(seconds: 1));
    expect(retried, isFalse, reason: '還在等第一次');

    await tester.pump(kPracticeCollectionRequestTimeout);
    expect(container.read(practiceCollectionProvider).hasError, isTrue);
    expect(retried, isTrue, reason: '第一次逾時，等它的重試也結束了');
    expect(api.calls, 1);

    await container.read(practiceCollectionProvider.notifier).refresh();
    expect(api.calls, 2);
    expect(container.read(practiceCollectionProvider).value?.profileIds,
        {'practice_girl_004'});
  });

  // ── #186 第 7 件：直接換帳號時，B 的收藏還在讀（或讀不到），Riverpod 會留著 A 的那一份當舊值。
  // 收藏帶著主人；主人對不上就當成讀取中（讀不到就只剩錯誤），標題、格子、私訊按鈕與加卡都不用它 ──
  group('#186 第 7 件：收藏帶著主人', () {
    test('換帳號、B 的還在讀：現在的圖鑑是讀取中、沒有 A 的那一份；B 讀到就是 B 的', () async {
      final b = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        b.future,
      ]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await container.read(practiceCollectionProvider.future);
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_004'});

      owners.add('user-b');
      await pumpEventQueue();
      expect(api.calls, 2, reason: 'B 的讀取卡在半路');
      // Riverpod 本身照樣留著 A 的那一份當舊值（這就是要擋的東西）。
      expect(container.read(practiceCollectionProvider).valueOrNull?.owner,
          'user-a');
      final current = container.read(practiceCurrentCollectionProvider);
      expect(current.isLoading, isTrue);
      expect(current.hasValue, isFalse);
      expect(current.hasError, isFalse);
      expect(container.read(practiceUnlockedProfileIdsProvider), isEmpty);

      b.complete({'practice_girl_030', 'practice_girl_009'});
      await pumpEventQueue();
      final loaded = container.read(practiceCurrentCollectionProvider);
      expect(loaded.isLoading, isFalse);
      expect(loaded.value?.owner, 'user-b');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030', 'practice_girl_009'});
    });

    test('換帳號、B 的讀不到：只剩錯誤（可以重試），不帶 A 的那一份', () async {
      final b = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        b.future,
        Future.value({'practice_girl_030'}),
      ]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await container.read(practiceCollectionProvider.future);
      owners.add('user-b');
      await pumpEventQueue();
      b.completeError(Exception('boom'));
      await pumpEventQueue();

      final raw = container.read(practiceCollectionProvider);
      expect(raw.hasError && raw.valueOrNull?.owner == 'user-a', isTrue,
          reason: 'Riverpod 讀不到時也留著 A 的那一份');
      final current = container.read(practiceCurrentCollectionProvider);
      expect(current.hasError, isTrue);
      expect(current.isLoading, isFalse);
      expect(current.hasValue, isFalse);
      expect(container.read(practiceUnlockedProfileIdsProvider), isEmpty);

      await container.read(practiceCollectionProvider.notifier).refresh();
      expect(container.read(practiceCurrentCollectionProvider).value?.owner,
          'user-b');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030'});
    });

    test('同一個帳號重新讀取（登入狀態更新）：讀取中、讀不到都照舊留著上一份（#143 主審 P2）', () async {
      final again = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        again.future,
      ]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await container.read(practiceCollectionProvider.future);
      owners.add('user-a');
      await pumpEventQueue();
      expect(api.calls, 2, reason: '同一個帳號的登入狀態更新也會重新讀取');
      final reloading = container.read(practiceCurrentCollectionProvider);
      expect(reloading.isLoading && reloading.hasValue, isTrue);
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_004'});

      again.completeError(Exception('boom'));
      await pumpEventQueue();
      final stale = container.read(practiceCurrentCollectionProvider);
      expect(stale.hasError && stale.hasValue && !stale.isLoading, isTrue);
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_004'});
    });

    test('換帳號、B 的還在讀時翻到卡：不加在 A 的那一份上；B 讀到時併進 B 的（不會變回鎖住）', () async {
      final b = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        b.future,
      ]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await container.read(practiceCollectionProvider.future);
      owners.add('user-b');
      await pumpEventQueue();

      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_010');
      expect(container.read(practiceCollectionProvider).isLoading, isTrue,
          reason: '沒有把 A 的那一份加一張、改成讀好的樣子');
      expect(container.read(practiceUnlockedProfileIdsProvider), isEmpty);

      // B 的讀取在這一抽之前就出發了，伺服器回的快照裡還沒有這張（#186 第 7 件主審第 1 輪 P2）。
      b.complete({'practice_girl_030'});
      await pumpEventQueue();
      expect(container.read(practiceCurrentCollectionProvider).value?.owner,
          'user-b');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030', 'practice_girl_010'},
          reason: '剛抽到的那張不能因為快照比較早又變回鎖住');

      // 讀到 B 的之後再翻到卡：照常加在 B 的那一份上。
      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_011');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030', 'practice_girl_010', 'practice_girl_011'});
    });

    test('同一個帳號重新讀取中翻到卡：照舊加在上一份上（行為不變）', () async {
      final again = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        again.future,
      ]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await container.read(practiceCollectionProvider.future);
      owners.add('user-a');
      await pumpEventQueue();

      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_010');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_004', 'practice_girl_010'});
      expect(container.read(practiceCurrentCollectionProvider).value?.owner,
          'user-a');

      again.complete({'practice_girl_004', 'practice_girl_010'});
      await pumpEventQueue();
    });

    // ── #186 第 7 件主審第 1 輪 P2：在路上的讀取拍的快照可能早於這一抽，回來時不能把剛抽到的卡蓋回鎖住 ──
    test('同一個帳號重新讀取中翻到卡、讀回來的快照比這一抽早：剛抽到的那張照樣留著', () async {
      final again = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        again.future,
      ]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await container.read(practiceCollectionProvider.future);
      owners.add('user-a');
      await pumpEventQueue();
      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_010');

      again.complete({'practice_girl_004'}); // 伺服器在這一抽之前拍的
      await pumpEventQueue();
      final reloaded = container.read(practiceCurrentCollectionProvider);
      expect(reloaded.isLoading, isFalse);
      expect(reloaded.value?.owner, 'user-a');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_004', 'practice_girl_010'});
    });

    test('重整還在路上時翻到卡、重整回來的快照比這一抽早：剛抽到的那張照樣留著', () async {
      final refreshed = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        refreshed.future,
      ]);
      final container = makeContainer(
        api: api,
        owners: Stream<String?>.value('user-a'),
      );
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);
      await container.read(practiceCollectionProvider.future);

      final refreshing =
          container.read(practiceCollectionProvider.notifier).refresh();
      await pumpEventQueue();
      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_010');
      refreshed.complete({'practice_girl_004'});
      await refreshing;
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_004', 'practice_girl_010'});
    });

    test('抽到之後才出發的讀取：照伺服器那一份，不再併', () async {
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        Future.value({'practice_girl_030'}),
      ]);
      final container = makeContainer(
        api: api,
        owners: Stream<String?>.value('user-a'),
      );
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);
      await container.read(practiceCollectionProvider.future);
      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_010');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_004', 'practice_girl_010'});

      await container.read(practiceCollectionProvider.notifier).refresh();
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030'},
          reason: '這一次讀取在抽到之後才出發，伺服器那邊已經算進去了；照它的');
    });

    test('A 抽到的卡不會併進之後換成的 B 的那一份', () async {
      final b = Completer<Set<String>>();
      final api = _GatedCollectionApi([
        Future.value({'practice_girl_004'}),
        b.future,
      ]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await container.read(practiceCollectionProvider.future);
      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_010');
      owners.add('user-b');
      await pumpEventQueue();

      b.complete({'practice_girl_030'});
      await pumpEventQueue();
      expect(container.read(practiceCurrentCollectionProvider).value?.owner,
          'user-b');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030'});
    });

    test('A 的第一次讀取還在路上就抽到卡、接著換成 B：A 那張不會併進 B 的那一份', () async {
      final a = Completer<Set<String>>();
      final b = Completer<Set<String>>();
      final api = _GatedCollectionApi([a.future, b.future]);
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final container = makeContainer(api: api, owners: owners.stream);
      final sub =
          container.listen(practiceCurrentCollectionProvider, (_, __) {});
      addTearDown(sub.close);

      owners.add('user-a');
      await pumpEventQueue();
      container
          .read(practiceCollectionProvider.notifier)
          .add('practice_girl_010');
      owners.add('user-b');
      await pumpEventQueue();

      b.complete({'practice_girl_030'});
      await pumpEventQueue();
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030'});

      // 收尾：A 的那一次晚回也蓋不掉 B 的。
      a.complete({'practice_girl_004'});
      await pumpEventQueue();
      expect(container.read(practiceCurrentCollectionProvider).value?.owner,
          'user-b');
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_030'});
    });

    // 主審第 1 輪順手：只測過重整晚回；第一次讀取晚回（成功、失敗）也要測。
    for (final aFails in [false, true]) {
      test('A 的第一次讀取卡住、換成 B 並讀到 B 的，A 的才${aFails ? '失敗' : '回來'}：維持 B 的、沒有錯誤',
          () async {
        final a = Completer<Set<String>>();
        final api = _GatedCollectionApi([
          a.future,
          Future.value({'practice_girl_030'}),
        ]);
        final owners = StreamController<String?>();
        addTearDown(owners.close);
        final container = makeContainer(api: api, owners: owners.stream);
        final sub =
            container.listen(practiceCurrentCollectionProvider, (_, __) {});
        addTearDown(sub.close);

        owners.add('user-a');
        await pumpEventQueue();
        owners.add('user-b');
        await pumpEventQueue();
        expect(container.read(practiceUnlockedProfileIdsProvider),
            {'practice_girl_030'});

        if (aFails) {
          a.completeError(Exception('boom'));
        } else {
          a.complete({'practice_girl_004'});
        }
        await pumpEventQueue();
        final current = container.read(practiceCurrentCollectionProvider);
        expect(current.value?.owner, 'user-b');
        expect(current.hasError, isFalse);
        expect(current.isLoading, isFalse);
        expect(container.read(practiceUnlockedProfileIdsProvider),
            {'practice_girl_030'});
      });
    }

    group('practiceCollectionForOwner', () {
      const a = PracticeCollection(
          owner: 'user-a', profileIds: {'practice_girl_004'});
      final error = Exception('boom');

      test('是這個帳號的：原樣（讀取中、讀不到都留著）', () {
        const data = AsyncData(a);
        expect(practiceCollectionForOwner(data, 'user-a'), same(data));
        final reloading =
            const AsyncLoading<PracticeCollection>().copyWithPrevious(data);
        expect(
            practiceCollectionForOwner(reloading, 'user-a'), same(reloading));
        final stale = AsyncError<PracticeCollection>(error, StackTrace.empty)
            .copyWithPrevious(data);
        expect(practiceCollectionForOwner(stale, 'user-a'), same(stale));
      });

      test('別的帳號的、已經讀好（還沒開始重新讀取）：當成讀取中', () {
        final result = practiceCollectionForOwner(const AsyncData(a), 'user-b');
        expect(result, isA<AsyncLoading<PracticeCollection>>());
        expect(result.hasValue, isFalse);
      });

      test('別的帳號的、重新讀取中：讀取中，舊值與舊錯誤都不帶', () {
        final reloading =
            const AsyncLoading<PracticeCollection>().copyWithPrevious(
          AsyncError<PracticeCollection>(error, StackTrace.empty)
              .copyWithPrevious(const AsyncData(a)),
        );
        expect(reloading.hasValue && reloading.hasError, isTrue);
        final result = practiceCollectionForOwner(reloading, 'user-b');
        expect(result.isLoading, isTrue);
        expect(result.hasValue, isFalse);
        expect(result.hasError, isFalse);
      });

      test('別的帳號的、讀不到：只剩錯誤', () {
        final failed = AsyncError<PracticeCollection>(error, StackTrace.empty)
            .copyWithPrevious(const AsyncData(a));
        final result = practiceCollectionForOwner(failed, null);
        expect(result.hasError, isTrue);
        expect(result.error, same(error));
        expect(result.hasValue, isFalse);
        expect(result.isLoading, isFalse);
      });

      test('還沒有任何一份：原樣（讀取中帶著上次的錯誤也照留，畫面才有重試）', () {
        final retrying = const AsyncLoading<PracticeCollection>()
            .copyWithPrevious(
                AsyncError<PracticeCollection>(error, StackTrace.empty));
        expect(practiceCollectionForOwner(retrying, 'user-b'), same(retrying));
      });
    });
  });
}
