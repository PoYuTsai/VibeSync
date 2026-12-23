import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/app/routes.dart'
    show buildPracticeChatScreen, buildPracticeCollectionScreen;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_guide_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_game_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_chat_screen.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/shared/widgets/ai_data_sharing_consent.dart';

import 'fake_practice_chat_server.dart';
import 'fake_practice_guide.dart';

/// 練習室首局引導的畫面測試：真的聊天頁、控制器、帳號進度與場次邏輯，只有伺服器、登入的人和手機上的
/// 儲存是假的。
class PracticeOnboardingHarness {
  /// [guide]：帶另一台手機用過的那個伺服器進來，就是同一個帳號換了手機。[collected]：給了就用真的圖鑑頁與正式
  /// 路由（從圖鑑點卡進練習室），圖鑑裡有這幾位；沒給時圖鑑只是一個替身。[gameIntroSeen]：這台手機看過 Game
  /// 說明了沒。
  PracticeOnboardingHarness({
    this.owner = 'user-a',
    FakePracticeGuideServer? guide,
    this.collected,
    this.gameIntroSeen = true,
  }) : guide = guide ?? FakePracticeGuideServer();

  static const cindy = 'practice_girl_037';

  final String owner;
  final FakePracticeGuideServer guide;
  final Set<String>? collected;
  final bool gameIntroSeen;
  late final chat = FakePracticeChatServer(guide, owner: owner)
    ..latency = const Duration(milliseconds: 300);
  late final gate = FakePracticeDataGate(owner: owner);
  final sessions = PracticeSessionRepository(_MemorySessionBox());
  final drafts = InMemoryPracticeDrawDraftStore();
  final guideStore = InMemoryPracticeGuideStore();
  final pendingDraws = InMemoryPracticePendingDrawStore();
  final subscription = SeededSubscription();

  /// 已經同意把練習對話交給 AI。
  bool consented = true;

  /// 給了，帳號進度就照這個時鐘算問過多久（畫面測試推不動真的時間）；要在 [pumpApp] 之前放。
  DateTime Function()? guideClock;

  late final GoRouter router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (_, __) => const Scaffold(body: Text('home-stub')),
      ),
      GoRoute(
        path: '/chat',
        builder: (_, state) {
          final (profileId, quote) =
              state.extra! as (String?, PracticeChatQuote?);
          return PracticeChatScreen(startProfileId: profileId, quote: quote);
        },
      ),
      if (collected != null) ...[
        GoRoute(
          path: '/practice-collection',
          builder: (_, state) => buildPracticeCollectionScreen(state.uri),
        ),
        GoRoute(
          path: '/practice-chat',
          builder: (_, state) =>
              buildPracticeChatScreen(state.uri, state.extra),
        ),
      ],
      for (final stub in ['/practice-collection', '/paywall'])
        GoRoute(
          path: stub,
          builder: (_, __) => Scaffold(body: Text('stub:$stub')),
        ),
    ],
  );

  List<Override> get overrides => [
        practiceDataGateProvider.overrideWithValue(gate),
        practiceSessionCredentialsProvider.overrideWithValue(
          () => PracticeSessionCredentials(
            userId: gate.currentUserId()!,
            accessToken: 'test-token',
          ),
        ),
        practiceControllerApiFactoryProvider.overrideWithValue(
          (_, __) => PracticeChatApiService(invoker: chat.call),
        ),
        practiceSessionRepositoryProvider.overrideWithValue(sessions),
        practiceDrawDraftStoreProvider.overrideWithValue(drafts),
        practicePendingHintStoreProvider
            .overrideWithValue(InMemoryPracticePendingHintStore()),
        practiceAppliedHintStoreProvider
            .overrideWithValue(InMemoryPracticeAppliedHintStore()),
        practicePendingDebriefStoreProvider
            .overrideWithValue(InMemoryPracticePendingDebriefStore()),
        practicePendingDrawStoreProvider.overrideWithValue(pendingDraws),
        practiceGameIntroStoreProvider.overrideWithValue(
            InMemoryPracticeGameIntroStore(seen: gameIntroSeen)),
        practiceFreeTrialStatusProvider.overrideWith((ref) async => null),
        subscriptionProvider.overrideWith((ref) => subscription),
        if (collected case final profileIds?) ...[
          practiceChatApiServiceProvider
              .overrideWithValue(PracticeChatApiService(invoker: chat.call)),
          practiceCollectionOwnerProvider.overrideWith((ref) async* {
            yield gate.currentUserId();
            yield* gate.changes.map((access) => access.ownerId);
          }),
          practiceCollectionProvider
              .overrideWith(() => _SeededCollection(profileIds)),
          subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
        ],
        ...guide.overrides(store: guideStore),
        if (guideClock case final now?)
          practiceGuideProvider.overrideWith(
            (ref) => PracticeGuideNotifier(
              ownerId: owner,
              repository: guide.deviceOf(owner),
              store: guideStore,
              isCurrent: () => true,
              now: now,
            ),
          ),
      ];

  /// 掛上 App（停在首頁替身）。[builder] 給截圖換字型、加邊界。
  Future<void> pumpApp(
    WidgetTester tester, {
    ThemeData? theme,
    TransitionBuilder? builder,
  }) async {
    SharedPreferences.setMockInitialValues({
      if (consented) AiDataSharingConsent.practiceConsentKey: true,
    });
    addTearDown(gate.close);
    addTearDown(router.dispose);
    await tester.pumpWidget(
      ProviderScope(
        overrides: overrides,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: theme,
          builder: builder,
          routerConfig: router,
        ),
      ),
    );
  }

  /// 從圖鑑點 [profileId] 那張卡進聊天頁；null＝從入口進來（接回沒聊完的）。[quote]＝從她的貼文按 ✈︎ 進來。
  Future<void> openChat(
    WidgetTester tester, {
    String? profileId = cindy,
    PracticeChatQuote? quote,
    bool settle = true,
  }) async {
    unawaited(router.push('/chat', extra: (profileId, quote)));
    if (settle) await tester.pumpAndSettle();
  }

  PracticeChatController controller(WidgetTester tester) =>
      _container(tester).read(practiceChatControllerProvider.notifier);

  PracticeChatState state(WidgetTester tester) =>
      _container(tester).read(practiceChatControllerProvider);

  ProviderContainer _container(WidgetTester tester) =>
      ProviderScope.containerOf(
        tester.element(find.byType(PracticeChatScreen)),
      );
}

/// 固定的圖鑑：收了哪幾位由測試給，換了帳號也一樣。
class _SeededCollection extends PracticeCollectionNotifier {
  _SeededCollection(this._profileIds);

  final Set<String> _profileIds;

  @override
  Future<PracticeCollection> build() async => PracticeCollection(
        owner: await ref.watch(practiceCollectionOwnerProvider.future),
        profileIds: _profileIds,
      );
}

/// 方案與剩餘額度由測試直接放；預設是免費方案、一則都還沒用。
class SeededSubscription extends SubscriptionNotifier {
  void become(SubscriptionState next) => state = next;
}

/// 記憶體裡的場次盒子：場次怎麼排、怎麼修剪照正式的 [PracticeSessionRepository]。
class _MemorySessionBox extends Fake implements Box<PracticeSession> {
  final _sessions = <dynamic, PracticeSession>{};

  @override
  Iterable<PracticeSession> get values => _sessions.values;

  @override
  PracticeSession? get(dynamic key, {PracticeSession? defaultValue}) =>
      _sessions[key] ?? defaultValue;

  @override
  Future<void> put(dynamic key, PracticeSession value) async =>
      _sessions[key] = value;

  @override
  Future<void> delete(dynamic key) async => _sessions.remove(key);

  @override
  Future<void> deleteAll(Iterable<dynamic> keys) async =>
      keys.toList().forEach(_sessions.remove);
}
