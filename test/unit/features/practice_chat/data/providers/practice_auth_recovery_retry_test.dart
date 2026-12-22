// 讀不到的那一頁，登入狀態恢復之後自動重試一次；已經讀到的不重讀（practiceRetryAfterAuthRecovery，#261 主審
// 第 1 輪 P2）。
//
// 什麼時候算「恢復」（真的 gotrue）在 practice_collection_owner_provider_test.dart；先畫著手機快照的動態在
// practice_circle_feed_test.dart。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_unread_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_moderation_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';

typedef _List = ({
  String mode,
  ProviderListenable<AsyncValue<Object?>> provider
});

final _feed = practiceCircleFeedProvider(kCircleHomeFeedQuery);

final _lists = <String, _List>{
  '動態': (mode: 'practice_circle_feed', provider: _feed),
  '串詳情': (
    mode: 'practice_circle_thread',
    provider: practiceCircleThreadProvider('c:pb_002:2026-11-27:1'),
  ),
  '個人頁': (
    mode: 'practice_circle_profile',
    provider: practiceCircleProfileProvider(
      (authorId: 'pb_002', tab: CircleProfileTab.posts),
    ),
  ),
  '活動': (
    mode: 'practice_circle_activity',
    provider: practiceCircleActivityProvider,
  ),
  '已靜音': (
    mode: 'practice_circle_report',
    provider: practiceCircleMuteListProvider,
  ),
  '舊的動態': (mode: 'practice_moments', provider: practiceMomentsProvider),
};

/// 讀到了（生活圈的幾種是「休息中」，也是讀到了）。
Future<PracticeInvokeResponse> _answered(Map<String, dynamic> body) async =>
    body['mode'] == 'practice_moments'
        ? const PracticeInvokeResponse(status: 200, data: {'posts': []})
        : const PracticeInvokeResponse(
            status: 400,
            data: {'error': 'invalid_mode'},
          );

void main() {
  late StreamController<String?> owners;
  late List<Map<String, dynamic>> calls;
  late Future<PracticeInvokeResponse> Function(Map<String, dynamic>) respond;
  late ProviderContainer container;

  /// 登入 user-1，還沒打開任何清單。
  Future<void> start(WidgetTester tester) async {
    owners = StreamController<String?>();
    calls = [];
    respond = (_) async => throw StateError('offline');
    container = ProviderContainer(overrides: [
      practiceCollectionOwnerProvider.overrideWith((ref) => owners.stream),
      practiceChatApiServiceProvider.overrideWithValue(
        PracticeChatApiService(
          invoker: (_, {required body}) async {
            // 第一頁太慢或失敗時另外純讀的那一次（#262）：一律讀不到，也不算在內。
            if (body['mode'] == 'practice_circle_feed_read') {
              throw StateError('offline');
            }
            calls.add(body);
            return respond(body);
          },
        ),
      ),
      practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
        InMemoryPracticeCircleFeedSnapshotStore(),
      ),
    ]);
    owners.add('user-1');
    container.listen(practiceCollectionOwnerProvider, (_, __) {});
    await tester.pump();
    // 留言、回報與靜音都開著，活動與「已靜音」才會送請求。
    final activity =
        container.read(practiceCircleActivityUnreadProvider.notifier);
    activity.observe(
      owner: 'user-1',
      unread: null,
      replies: true,
      reports: true,
      ticket: activity.beginRead(),
    );
  }

  /// 最後收掉清單，讓還卡著的讀取等到逾時，不留計時器。
  void check(String name, Future<void> Function(WidgetTester tester) body) =>
      testWidgets(name, (tester) async {
        await start(tester);
        await body(tester);
        container.dispose();
        unawaited(owners.close());
        await tester.pump(kPracticeCircleFeedRequestTimeout);
      });

  /// 讓送出去的都有結果。第一頁讀不到時不一定馬上變成錯誤（#262 會停 1 秒、另外純讀一次），推進 2 秒就都走完。
  Future<void> settle(WidgetTester tester) =>
      tester.pump(const Duration(seconds: 2));

  Future<void> recover(WidgetTester tester) async {
    container.read(practiceAuthRecoveriesProvider.notifier).state++;
    await settle(tester);
  }

  bool failed(ProviderListenable<AsyncValue<Object?>> provider) {
    final state = container.read(provider);
    return state.hasError && !state.isLoading;
  }

  for (final MapEntry(key: name, value: list) in _lists.entries) {
    check('$name：讀不到的重試一次；又讀不到就停在錯誤，等下一次恢復', (tester) async {
      container.listen(list.provider, (_, __) {});
      await settle(tester);
      expect(failed(list.provider), isTrue);
      expect(calls, hasLength(1));

      await recover(tester);
      expect(calls.map((body) => body['mode']), [list.mode, list.mode]);
      expect(failed(list.provider), isTrue);

      respond = _answered;
      await recover(tester);
      expect(calls, hasLength(3));
      expect(container.read(list.provider).hasError, isFalse);
    });

    check('$name：已經讀到的不重讀', (tester) async {
      respond = _answered;
      container.listen(list.provider, (_, __) {});
      await settle(tester);
      expect(container.read(list.provider).hasValue, isTrue);

      await recover(tester);
      expect(calls, hasLength(1));
    });
  }

  check('一口氣恢復兩次（中間又斷過）：第一次的重試還在路上，不同時送兩次', (tester) async {
    container.listen(_feed, (_, __) {});
    await settle(tester);
    respond = (_) => Completer<PracticeInvokeResponse>().future;

    final recoveries = container.read(practiceAuthRecoveriesProvider.notifier);
    recoveries.state++;
    recoveries.state++;
    await settle(tester);
    expect(calls, hasLength(2));
  });

  group('恢復的當下還有一次讀取在路上：等它回來再看', () {
    late List<Completer<PracticeInvokeResponse>> answers;

    void answerLater() {
      answers = [];
      respond = (_) {
        answers.add(Completer());
        return answers.last.future;
      };
    }

    Future<ProviderSubscription<Object?>> openThenRecover(
        WidgetTester tester) async {
      answerLater();
      final screen = container.listen<Object?>(_feed, (_, __) {});
      await settle(tester);
      await recover(tester);
      expect(calls, hasLength(1), reason: '還沒回來，不另外送');
      return screen;
    }

    check('讀到了：不重試', (tester) async {
      await openThenRecover(tester);
      answers.single.complete(await _answered({}));
      await settle(tester);
      expect(calls, hasLength(1));
      expect(container.read(_feed).hasValue, isTrue);
    });

    check('讀不到：重試一次', (tester) async {
      await openThenRecover(tester);
      answers.single.completeError(StateError('dead connection'));
      await settle(tester);
      expect(calls, hasLength(2));

      answers.last.completeError(StateError('offline'));
      await settle(tester);
      expect(calls, hasLength(2), reason: '一次恢復最多重試一次');
      expect(failed(_feed), isTrue);
    });

    check('使用者剛按了重試：不同時送兩次', (tester) async {
      answerLater();
      container.listen(_feed, (_, __) {});
      await settle(tester);
      answers.single.completeError(StateError('offline'));
      await settle(tester);
      unawaited(container.read(_feed.notifier).refresh());
      await settle(tester);
      expect(calls, hasLength(2));

      await recover(tester);
      expect(calls, hasLength(2));
      answers.last.complete(await _answered({}));
      await settle(tester);
      expect(calls, hasLength(2));
    });

    check('等的期間離開畫面：不再送', (tester) async {
      final screen = await openThenRecover(tester);
      screen.close();
      await settle(tester);
      answers.single.completeError(StateError('dead connection'));
      await settle(tester);
      expect(calls, hasLength(1));
    });

    check('等的期間換了帳號：不替上一個帳號重試，新帳號只送自己的那一次', (tester) async {
      await openThenRecover(tester);
      owners.add('user-2');
      await settle(tester);
      expect(calls, hasLength(2));

      answers.first.completeError(StateError('dead connection'));
      await settle(tester);
      expect(calls, hasLength(2));

      // 新帳號的也讀不到：那次恢復是上一個帳號的，不替新帳號多送。
      answers.last.completeError(StateError('offline'));
      await settle(tester);
      expect(failed(_feed), isTrue);
      expect(calls, hasLength(2));
    });
  });
}
