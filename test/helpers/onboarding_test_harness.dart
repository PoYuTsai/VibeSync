// test/helpers/onboarding_test_harness.dart
//
// 4 頁版 onboarding（onboarding 轉換第 12 步）的 widget test 鷹架：
//   - [RecordingFunnelTracker]：記下每一筆漏斗事件，不送網路、不排佇列。
//   - [onboardingStubRouter]：沒有 redirect 的 stub GoRouter，帶出各目的地的
//     query（next、guide），測試看得到真的導到哪。
//   - [pumpOnboardingApp]：登入狀態、題庫、關於我倉庫都可以換。
//   - [applyDeviceFrame]：真機畫框（尺寸＋瀏海與 Home 條的安全區），2026-11-03 改版
//     的驗收要在真機高度下看「不用捲動就看得到」。
//
// 題庫一律注入：真內容用 [loadProductionChatQuizCatalog] 在 setUpAll（真 async）
// 先讀好——大 JSON 經 rootBundle 會走 isolate 解碼，testWidgets 的 fake async
// 等不到。
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/core/services/funnel_tracker.dart';
import 'package:vibesync/features/learning/data/providers/chat_quiz_providers.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_quiz.dart';
import 'package:vibesync/features/onboarding/domain/onboarding_intent.dart';
import 'package:vibesync/features/onboarding/presentation/screens/onboarding_screen.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_handoff_applier.dart';
import 'package:vibesync/features/user_profile/data/providers/user_profile_providers.dart';
import 'package:vibesync/features/user_profile/data/repositories/user_profile_repository.dart';

import '../visual_proof/proof_support.dart';

/// 記下每一筆 track；不送、不排隊。
class RecordingFunnelTracker extends FunnelTracker {
  RecordingFunnelTracker()
      : super(
          invoker: (fn, {required body}) async => 200,
          currentUserId: () => null,
        );

  final events = <({String event, Map<String, Object?> properties})>[];

  @override
  Future<bool> track(
    String event, {
    Map<String, Object?> properties = const {},
  }) async {
    events.add((event: event, properties: Map.of(properties)));
    return true;
  }

  List<String> get names => [for (final e in events) e.event];

  /// 某個事件每一筆的 properties（照發生順序）。
  List<Map<String, Object?>> propsOf(String event) => [
        for (final e in events)
          if (e.event == event) e.properties,
      ];
}

/// 真機畫框：邏輯尺寸＋上下安全區（Bruce 2026-11-02 實作報告 S7：舊的 390×900
/// 沒有安全區，比真機多出約 140pt）。
typedef OnboardingDevice = ({
  String name,
  Size size,
  double top,
  double bottom
});

const OnboardingDevice iPhone14Frame =
    (name: 'iphone14', size: Size(390, 844), top: 47, bottom: 34);
const OnboardingDevice iPhoneSEFrame =
    (name: 'se', size: Size(375, 667), top: 20, bottom: 0);

/// 把測試畫面換成 [device]（連安全區與像素比一起換，MediaQuery 跟著變），可另設
/// 系統字級。測試結束自動還原。
void applyDeviceFrame(
  WidgetTester tester,
  OnboardingDevice device, {
  double textScale = 1,
}) {
  tester.view.devicePixelRatio = 3;
  tester.view.physicalSize = device.size * 3;
  final padding = FakeViewPadding(
    top: device.top * 3,
    bottom: device.bottom * 3,
  );
  tester.view.padding = padding;
  tester.view.viewPadding = padding;
  addTearDown(tester.view.reset);
  if (textScale != 1) {
    tester.platformDispatcher.textScaleFactorTestValue = textScale;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
  }
}

/// 載入真的繁中字型（同 visual proof；CI 會先裝 Noto Sans CJK TC）。測試字型的
/// 每個字都是正方形、行高也跟真字型不同，量「排不排得下」要用真字型。這台機器
/// 找不到字型就回 false，呼叫端跳過這組量測。
Future<bool> loadOnboardingRealFonts() async {
  try {
    await loadProofFonts();
    return true;
  } on StateError {
    return false;
  }
}

/// [finder] 整個落在 onboarding 換頁區（PageView）裡：不用捲動就看得到。
void expectInsidePage(WidgetTester tester, Finder finder, {String? reason}) {
  final page = tester.getRect(find.byType(PageView));
  final rect = tester.getRect(finder);
  expect(rect.top, greaterThanOrEqualTo(page.top - 0.5), reason: reason);
  expect(rect.bottom, lessThanOrEqualTo(page.bottom + 0.5), reason: reason);
}

const mainShellStubText = 'main-shell';
const loginStubText = 'login-screen';
const openerStubText = 'opener-screen';

/// [withHandoffApplier]：首頁替身跟正式的 MainShell 一樣掛 OnboardingHandoffApplier，
/// 落地首頁就套用暫存（推目的地）。預設不掛，暫存留著給測試檢查。
GoRouter onboardingStubRouter({bool withHandoffApplier = false}) => GoRouter(
      initialLocation: '/onboarding',
      routes: [
        GoRoute(
          path: '/onboarding',
          builder: (_, __) => const OnboardingScreen(),
        ),
        GoRoute(
          path: '/',
          builder: (_, __) => Scaffold(
            body: Stack(
              children: [
                if (withHandoffApplier) const OnboardingHandoffApplier(),
                const Text(mainShellStubText),
              ],
            ),
          ),
        ),
        GoRoute(
          path: '/login',
          builder: (_, __) => const Scaffold(body: Text(loginStubText)),
        ),
        GoRoute(
          path: '/partner/new',
          builder: (_, state) => Scaffold(
            body: Text(
              'partner-new-screen next=${state.uri.queryParameters['next']}',
            ),
          ),
        ),
        GoRoute(
          path: '/opener',
          builder: (_, __) => const Scaffold(body: Text(openerStubText)),
        ),
        GoRoute(
          path: '/practice-collection',
          builder: (_, state) => Scaffold(
            body: Text(
              'practice-collection-screen '
              'guide=${state.uri.queryParameters['guide']}',
            ),
          ),
        ),
      ],
    );

class OnboardingHarness {
  OnboardingHarness({required this.funnel, required this.router});

  final RecordingFunnelTracker funnel;
  final GoRouter router;

  String get location =>
      router.routerDelegate.currentConfiguration.uri.toString();
}

/// [signedInUid] 是 null＝還沒登入（onboarding 走在登入前的一般情況）。給了
/// [device] 就用真機畫框（[size] 不用），[textScale] 只跟著 [device] 生效。
/// [realFonts] 要先在 setUpAll 跑過 [loadOnboardingRealFonts]。
Future<OnboardingHarness> pumpOnboardingApp(
  WidgetTester tester, {
  ChatQuizCatalog? catalog,
  Object? catalogError,
  String? signedInUid,
  UserProfileRepository? profileRepository,
  Size size = const Size(390, 900),
  OnboardingDevice? device,
  double textScale = 1,
  bool realFonts = false,
  bool withHandoffApplier = false,
}) async {
  assert(catalog != null || catalogError != null, '題庫或錯誤要給一個');
  if (device != null) {
    applyDeviceFrame(tester, device, textScale: textScale);
  } else {
    await tester.binding.setSurfaceSize(size);
    addTearDown(() => tester.binding.setSurfaceSize(null));
  }

  final funnel = RecordingFunnelTracker();
  final router = onboardingStubRouter(withHandoffApplier: withHandoffApplier);
  addTearDown(router.dispose);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        funnelTrackerProvider.overrideWithValue(funnel),
        authUserProfileScopeProvider
            .overrideWith((ref) => Stream<String?>.value(signedInUid)),
        if (catalogError != null)
          chatQuizCatalogProvider
              .overrideWith((ref) async => throw catalogError)
        else
          chatQuizCatalogProvider.overrideWith((ref) async => catalog!),
        if (profileRepository != null)
          userProfileRepositoryProvider.overrideWithValue(profileRepository),
      ],
      child: realFonts
          ? MaterialApp.router(
              routerConfig: router,
              theme: ThemeData(fontFamily: 'AppTC'),
              builder: (context, child) => DefaultTextStyle.merge(
                style: const TextStyle(fontFamily: 'AppTC'),
                child: child!,
              ),
            )
          : MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
  return OnboardingHarness(funnel: funnel, router: router);
}

Future<void> chooseIntent(WidgetTester tester, OnboardingIntent intent) async {
  await tester.tap(find.byKey(ValueKey('onboarding-intent-${intent.wire}')));
  await tester.pumpAndSettle();
}

/// 用讀屏點（VoiceOver 點兩下）：送 [SemanticsAction.tap] 給 [finder] 所在的語意節點，
/// 不是點座標。呼叫前要先 `tester.ensureSemantics()`。節點沒有點擊動作就直接失敗。
Future<void> semanticsTap(WidgetTester tester, Finder finder) async {
  final node = tester.getSemantics(finder);
  expect(
    node.getSemanticsData().hasAction(SemanticsAction.tap),
    isTrue,
    reason: '讀屏要點得到',
  );
  node.owner!.performAction(node.id, SemanticsAction.tap);
  await tester.pumpAndSettle();
}

/// 點頂列或底部的按鈕（用字找；同一頁不會有兩顆同字的按鈕）。
Future<void> tapLabel(WidgetTester tester, String label) async {
  await tester.tap(find.text(label));
  await tester.pumpAndSettle();
}

/// 選路徑 → 第 2 頁「直接開始」→ 第 4 頁。
Future<void> goToFinishPage(
  WidgetTester tester,
  OnboardingIntent intent,
) async {
  await chooseIntent(tester, intent);
  await tapLabel(tester, OnboardingScreen.skipQuizLabel);
}

/// 第 2 頁點一個選項（先捲到看得到，短畫面選項可能在下方）。
Future<void> tapQuizChoice(WidgetTester tester, String choiceId) async {
  final choice = find.byKey(ValueKey('onboarding-quiz-choice-$choiceId'));
  await tester.ensureVisible(choice);
  await tester.pumpAndSettle();
  await tester.tap(choice);
  await tester.pumpAndSettle();
}

/// 第 2 頁照順序把 [kOnboardingQuizQuestionIds] 都答完，停在結果頁。[wrongAt] 裡的
/// 題（0 起算）故意選錯，其他選正解。
Future<void> answerOnboardingQuiz(
  WidgetTester tester,
  ChatQuizCatalog catalog, {
  Set<int> wrongAt = const {},
}) async {
  for (final (index, id) in kOnboardingQuizQuestionIds.indexed) {
    final question = catalog.findQuestion(id)!;
    final choice = wrongAt.contains(index)
        ? question.choices.firstWhere((c) => !question.isCorrectChoice(c.id))
        : question.correctChoice;
    await tapQuizChoice(tester, choice.id);
    await tapLabel(
      tester,
      index == kOnboardingQuizQuestionIds.length - 1
          ? OnboardingScreen.seeResultLabel
          : OnboardingScreen.nextQuestionLabel,
    );
  }
}
