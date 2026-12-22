// test/widget/features/partner/getting_started_checklist_test.dart
//
// 首頁 v1.1「起步任務」（規格 §5B、§6）：
// - 首頁只有一列進度（例如「1 / 3」），整列點開任務面板。
// - iOS App 三項；Android 與網頁版兩項（鍵盤項只在 iOS App）。
// - 面板：已完成打勾寫「已完成」；「完成一次分析或練習」給「分析聊天」與附拼貼的
//   「去練習室」；點任何去處都先收面板、再開目的頁，只導覽一次。「分析聊天」跟首頁
//   按鈕同一套：沒有對象到新增對象頁，已有對象開「跟誰聊天？」選人。
// - 全完成用領獎卡取代進度；領獎失敗給重試；領過／已消耗就收起。
// - 每項首次完成打一發 checklist_item_done（per-item once-flag），訊號全讀既有
//   provider。

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/core/services/funnel_tracker.dart';
import 'package:vibesync/features/analysis_history/domain/entities/analysis_history_event.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';
import 'package:vibesync/features/onboarding/data/onboarding_service.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/features/partner/presentation/widgets/getting_started_checklist.dart';
import 'package:vibesync/features/report/data/providers/report_providers.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';
import 'package:vibesync/features/user_profile/data/providers/user_profile_providers.dart';
import 'package:vibesync/features/user_profile/domain/entities/user_profile.dart';
import 'package:vibesync/shared/widgets/onboarding_practice_collage.dart';

import '../../../helpers/onboarding_test_harness.dart';

class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(SubscriptionState seed) {
    state = seed;
  }
}

class _SeededProfileController extends UserProfileController {
  _SeededProfileController(this._profile);
  final UserProfile? _profile;

  @override
  Future<UserProfile?> build() async => _profile;
}

UserProfile _filledProfile() => UserProfile.create(
      interactionStyle: InteractionStyle.humorous,
      updatedAt: DateTime(2026, 7, 1),
    );

AnalysisHistoryEvent _analyzeEvent() => AnalysisHistoryEvent.analyze(
      id: 'e1',
      createdAt: DateTime(2026, 7, 1),
      conversationId: 'c1',
      subjectName: 'Vivi',
      enthusiasmScore: 66,
      gameStageLabel: 'premise',
    );

GoRouter _stubRouter() {
  Widget stub(String text) => Scaffold(body: Text(text));
  return GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, __) => Scaffold(
          body: ListView(
            padding: const EdgeInsets.all(20),
            children: const [GettingStartedChecklist()],
          ),
        ),
      ),
      GoRoute(
        path: '/profile/about-me',
        builder: (_, __) => stub('about-me-screen'),
      ),
      GoRoute(
        path: '/practice-collection',
        builder: (_, __) => stub('practice-screen'),
      ),
      GoRoute(
        path: '/settings/keyboard',
        builder: (_, __) => stub('keyboard-screen'),
      ),
      GoRoute(
        path: '/partner/new',
        builder: (_, state) => stub(
          'partner-new-screen next=${state.uri.queryParameters['next']}',
        ),
      ),
      GoRoute(
        path: '/partner/:partnerId',
        builder: (_, state) =>
            stub('partner-${state.pathParameters['partnerId']}'),
      ),
    ],
  );
}

Future<GoRouter> _pump(
  WidgetTester tester, {
  UserProfile? profile,
  List<AnalysisHistoryEvent> historyEvents = const [],
  List<Partner> partners = const [],
  FunnelTracker? tracker,
  List<Override> extra = const [],
}) async {
  final router = _stubRouter();
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        userProfileControllerProvider.overrideWith(
          () => _SeededProfileController(profile),
        ),
        analysisHistoryEventsProvider.overrideWithValue(historyEvents),
        partnerListProvider.overrideWithValue(partners),
        partnerListPendingProvider.overrideWithValue(false),
        authConversationScopeProvider.overrideWith((_) => Stream.value('u1')),
        funnelTrackerProvider.overrideWithValue(
          tracker ?? RecordingFunnelTracker(),
        ),
        ...extra,
      ],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
  return router;
}

Future<void> _openPanel(WidgetTester tester) async {
  await tester.tap(find.byKey(GettingStartedChecklist.cardKey));
  await tester.pumpAndSettle();
}

int _depth(GoRouter router) =>
    router.routerDelegate.currentConfiguration.matches.length;

Finder _inPanel(Finder matching) => find.descendant(
      of: find.byKey(GettingStartedChecklist.panelKey),
      matching: matching,
    );

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    // 靜態 ValueNotifier 會跨測試殘留，逐測歸零。
    OnboardingService.keyboardCompletedListenable.value = false;
  });

  tearDown(() => GettingStartedChecklist.debugIsWebOverride = null);

  final iosVariant = TargetPlatformVariant.only(TargetPlatform.iOS);
  final androidVariant = TargetPlatformVariant.only(TargetPlatform.android);

  group('首頁進度列', () {
    testWidgets('iOS App：一列「起步任務 0 / 3」，至少 60 高', (tester) async {
      await _pump(tester);

      final row = find.byKey(GettingStartedChecklist.cardKey);
      expect(row, findsOneWidget);
      expect(find.text('起步任務'), findsOneWidget);
      expect(find.text('0 / 3'), findsOneWidget);
      expect(tester.getSize(row).height, greaterThanOrEqualTo(60));
      // 細項只在面板裡。
      expect(find.text('查看鍵盤設定'), findsNothing);
      expect(find.text('開啟跟進提醒'), findsNothing);
    }, variant: iosVariant);

    testWidgets('Android：兩項', (tester) async {
      await _pump(tester);
      expect(find.text('0 / 2'), findsOneWidget);
    }, variant: androidVariant);

    testWidgets('網頁版（iPhone Safari 開的也算）：兩項', (tester) async {
      GettingStartedChecklist.debugIsWebOverride = true;
      await _pump(tester);
      expect(find.text('0 / 2'), findsOneWidget);
    }, variant: iosVariant);

    testWidgets('部分完成：進度跟著算', (tester) async {
      await _pump(tester, profile: _filledProfile());
      expect(find.text('1 / 3'), findsOneWidget);
    }, variant: iosVariant);
  });

  group('任務面板', () {
    testWidgets('iOS App：三項、已完成 0 / 3、兩個入口與獎勵說明', (tester) async {
      await _pump(tester);
      await _openPanel(tester);

      expect(_inPanel(find.text('起步任務')), findsOneWidget);
      expect(_inPanel(find.text('已完成 0 / 3')), findsOneWidget);
      expect(_inPanel(find.text('關於我')), findsOneWidget);
      expect(_inPanel(find.text('完成一次分析或練習')), findsOneWidget);
      expect(_inPanel(find.text('查看鍵盤設定')), findsOneWidget);
      expect(_inPanel(find.text('全部完成，多抽 1 次')), findsOneWidget);

      for (final key in [
        const Key('checklist_action_analyze'),
        const Key('checklist_action_practice'),
      ]) {
        final size = tester.getSize(find.byKey(key));
        expect(size.height, greaterThanOrEqualTo(48));
      }
      // 「去練習室」帶跟首頁捷徑同一組九張照片（小尺寸）。
      final collage = tester.widget<OnboardingPracticeCollage>(
        find.descendant(
          of: find.byKey(const Key('checklist_action_practice')),
          matching: find.byType(OnboardingPracticeCollage),
        ),
      );
      expect(collage.size, 28);
      expect(collage.grid, 3);
      expect(collage.iconSize, 13);
    }, variant: iosVariant);

    testWidgets('Android：面板沒有鍵盤項', (tester) async {
      await _pump(tester);
      await _openPanel(tester);

      expect(_inPanel(find.text('已完成 0 / 2')), findsOneWidget);
      expect(_inPanel(find.text('查看鍵盤設定')), findsNothing);
    }, variant: androidVariant);

    testWidgets('已完成的打勾並寫「已完成」，兩個入口收起', (tester) async {
      await _pump(
        tester,
        profile: _filledProfile(),
        historyEvents: [_analyzeEvent()],
      );
      await _openPanel(tester);

      expect(find.byKey(const Key('checklist_done_profile')), findsOneWidget);
      expect(
        find.byKey(const Key('checklist_done_first_action')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('checklist_done_keyboard')), findsNothing);
      expect(_inPanel(find.text('已完成')), findsNWidgets(2));
      expect(_inPanel(find.text('已完成 2 / 3')), findsOneWidget);
      expect(find.byKey(const Key('checklist_action_analyze')), findsNothing);
    }, variant: iosVariant);

    testWidgets('付費帳號的獎勵說明是多翻 1 次', (tester) async {
      await _pump(
        tester,
        extra: [
          subscriptionProvider.overrideWith(
            (ref) => _SeededSubscriptionNotifier(
              const SubscriptionState(tier: SubscriptionTierHelper.essential),
            ),
          ),
        ],
      );
      await _openPanel(tester);
      expect(_inPanel(find.text('全部完成，多翻 1 次')), findsOneWidget);
    }, variant: iosVariant);

    testWidgets('鍵盤引導走完寫旗標：面板與進度即時更新（stale bug 回歸鎖）', (tester) async {
      await _pump(tester);
      await _openPanel(tester);
      expect(find.byKey(const Key('checklist_done_keyboard')), findsNothing);

      // 模擬設定流程走完寫旗標（本 widget 不重掛）——必須即時反映。
      await OnboardingService.markKeyboardCompleted();
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('checklist_done_keyboard')), findsOneWidget);
      expect(_inPanel(find.text('已完成 1 / 3')), findsOneWidget);
    }, variant: iosVariant);
  });

  group('面板的去處：先收面板，再開目的頁一次', () {
    final cases = [
      (tap: find.text('關於我'), screen: 'about-me-screen'),
      (
        tap: find.byKey(const Key('checklist_action_practice')),
        screen: 'practice-screen'
      ),
      (tap: find.text('查看鍵盤設定'), screen: 'keyboard-screen'),
    ];
    for (final c in cases) {
      testWidgets(c.screen, (tester) async {
        final router = await _pump(tester);
        await _openPanel(tester);
        await tester.tap(c.tap);
        await tester.pumpAndSettle();

        expect(find.byKey(GettingStartedChecklist.panelKey), findsNothing);
        expect(find.text(c.screen), findsOneWidget);
        expect(_depth(router), 2, reason: '只推一頁');
      }, variant: iosVariant);
    }

    testWidgets('分析聊天（沒有對象）：任務面板收起後到新增對象頁', (tester) async {
      final router = await _pump(tester);
      await _openPanel(tester);
      await tester.tap(find.byKey(const Key('checklist_action_analyze')));
      await tester.pumpAndSettle();

      expect(find.byKey(GettingStartedChecklist.panelKey), findsNothing);
      expect(find.text('跟誰聊天？'), findsNothing);
      expect(find.text('partner-new-screen next=screenshot'), findsOneWidget);
      expect(_depth(router), 2, reason: '只推一頁');
    }, variant: iosVariant);

    testWidgets('分析聊天（已有對象）：任務面板收起後開「跟誰聊天？」，選人才換頁', (tester) async {
      final router = await _pump(
        tester,
        partners: [
          Partner(
            id: 'p1',
            name: '小晴',
            createdAt: DateTime(2026, 12, 1),
            updatedAt: DateTime(2026, 12, 1),
            ownerUserId: 'u1',
          ),
        ],
      );
      await _openPanel(tester);
      await tester.tap(find.byKey(const Key('checklist_action_analyze')));
      await tester.pumpAndSettle();

      expect(find.byKey(GettingStartedChecklist.panelKey), findsNothing);
      expect(find.text('跟誰聊天？'), findsOneWidget);
      expect(_depth(router), 1, reason: '開的是面板，不是新頁');

      await tester.tap(find.text('小晴'));
      await tester.pumpAndSettle();
      expect(find.text('跟誰聊天？'), findsNothing);
      expect(find.text('partner-p1'), findsOneWidget);
      expect(_depth(router), 2, reason: '只推一頁');
    }, variant: iosVariant);

    testWidgets('只開練習室不算完成', (tester) async {
      final router = await _pump(tester);
      await _openPanel(tester);
      await tester.tap(find.byKey(const Key('checklist_action_practice')));
      await tester.pumpAndSettle();
      router.pop();
      await tester.pumpAndSettle();

      expect(find.text('0 / 3'), findsOneWidget);
    }, variant: iosVariant);
  });

  group('全完成：領獎卡取代進度', () {
    testWidgets('贈抽未消耗 → 領獎卡（free 文案）', (tester) async {
      OnboardingService.keyboardCompletedListenable.value = true;
      await _pump(
        tester,
        profile: _filledProfile(),
        historyEvents: [_analyzeEvent()],
        extra: [
          onboardingDrawBonusConsumedProvider
              .overrideWith((ref) async => false),
        ],
      );

      expect(find.byKey(GettingStartedChecklist.cardKey), findsNothing);
      expect(find.byKey(OnboardingDrawRewardCard.cardKey), findsOneWidget);
      expect(find.text('起步完成！送你一次免費抽卡'), findsOneWidget);
      expect(find.text('去抽卡'), findsOneWidget);
    }, variant: iosVariant);

    testWidgets('付費 tier 領獎卡文案：獎勵＝疊在每日額度後的 +1', (tester) async {
      OnboardingService.keyboardCompletedListenable.value = true;
      await _pump(
        tester,
        profile: _filledProfile(),
        historyEvents: [_analyzeEvent()],
        extra: [
          onboardingDrawBonusConsumedProvider
              .overrideWith((ref) async => false),
          subscriptionProvider.overrideWith(
            (ref) => _SeededSubscriptionNotifier(
              const SubscriptionState(tier: SubscriptionTierHelper.essential),
            ),
          ),
        ],
      );

      expect(find.text('起步完成！加送你 1 次翻牌機會'), findsOneWidget);
      expect(find.textContaining('每日免費次數用完後'), findsOneWidget);
    }, variant: iosVariant);

    testWidgets('領獎狀態載入失敗 → 重試；重試成功變回去抽卡', (tester) async {
      OnboardingService.keyboardCompletedListenable.value = true;
      var calls = 0;
      await _pump(
        tester,
        profile: _filledProfile(),
        historyEvents: [_analyzeEvent()],
        extra: [
          onboardingDrawBonusConsumedProvider.overrideWith((ref) async {
            calls++;
            if (calls == 1) throw StateError('network');
            return false;
          }),
        ],
      );

      expect(find.text('獎勵狀態載入失敗，點一下重試。'), findsOneWidget);
      await tester.tap(find.text('重試'));
      await tester.pumpAndSettle();

      expect(calls, 2);
      expect(find.text('去抽卡'), findsOneWidget);
    }, variant: iosVariant);

    testWidgets('贈抽已消耗 → 整卡收起', (tester) async {
      OnboardingService.keyboardCompletedListenable.value = true;
      await _pump(
        tester,
        profile: _filledProfile(),
        historyEvents: [_analyzeEvent()],
        extra: [
          onboardingDrawBonusConsumedProvider.overrideWith((ref) async => true),
        ],
      );

      expect(find.byKey(GettingStartedChecklist.cardKey), findsNothing);
      expect(find.byKey(OnboardingDrawRewardCard.cardKey), findsNothing);
    }, variant: iosVariant);

    testWidgets('領過（點過去抽卡回首頁）→ 整卡收起', (tester) async {
      OnboardingService.keyboardCompletedListenable.value = true;
      await _pump(
        tester,
        profile: _filledProfile(),
        historyEvents: [_analyzeEvent()],
        extra: [
          onboardingDrawBonusConsumedProvider
              .overrideWith((ref) async => false),
          onboardingDrawRewardDismissedProvider
              .overrideWith((ref) async => true),
        ],
      );

      expect(find.byKey(GettingStartedChecklist.cardKey), findsNothing);
      expect(find.byKey(OnboardingDrawRewardCard.cardKey), findsNothing);
    }, variant: iosVariant);

    testWidgets('Android 兩項完成就換領獎卡，不被鍵盤項卡住', (tester) async {
      await _pump(
        tester,
        profile: _filledProfile(),
        historyEvents: [_analyzeEvent()],
        extra: [
          onboardingDrawBonusConsumedProvider
              .overrideWith((ref) async => false),
        ],
      );

      expect(find.byKey(GettingStartedChecklist.cardKey), findsNothing);
      expect(find.byKey(OnboardingDrawRewardCard.cardKey), findsOneWidget);
    }, variant: androidVariant);
  });

  testWidgets('完成的項目各打一發 checklist_item_done', (tester) async {
    final tracker = RecordingFunnelTracker();
    await _pump(
      tester,
      profile: _filledProfile(),
      tracker: tracker,
    );

    expect(tracker.names, contains('checklist_item_done'));
  }, variant: iosVariant);
}
