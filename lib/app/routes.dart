// lib/app/routes.dart
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import '../core/services/supabase_service.dart';
import '../core/theme/app_motion.dart';
import '../shared/services/screenshot_batch_picker.dart';
import '../features/age_gate/data/age_gate_repository.dart';
import '../features/age_gate/domain/age_gate.dart';
import '../features/age_gate/presentation/screens/age_gate_screen.dart';
import '../features/analysis/presentation/screens/analysis_screen.dart';
import '../features/auth/presentation/screens/login_screen.dart';
import '../features/coach_chat/data/services/coach_chat_api_service.dart'
    show CoachChatAnalysisSnapshot;
import '../features/coach_chat/presentation/screens/global_coach_screen.dart';
import '../features/conversation/presentation/screens/new_conversation_screen.dart';
import 'main_shell.dart';
import '../features/learning/presentation/screens/article_detail_screen.dart';
import '../features/learning/presentation/screens/chat_quiz_map_screen.dart';
import '../features/learning/presentation/screens/chat_quiz_player_screen.dart';
import '../features/learning/presentation/screens/ebook_detail_screen.dart';
import '../features/learning/presentation/screens/ebook_reader_screen.dart';
import '../features/keyboard/presentation/screens/keyboard_setup_screen.dart';
import '../features/opener/presentation/screens/opening_rescue_screen.dart';
import '../features/practice_chat/presentation/circle_navigation.dart';
import '../features/practice_chat/presentation/screens/practice_chat_screen.dart';
import '../features/practice_chat/presentation/screens/practice_collection_screen.dart';
import '../features/practice_chat/presentation/screens/practice_circle_activity_screen.dart';
import '../features/practice_chat/presentation/screens/practice_circle_feed_screen.dart';
import '../features/practice_chat/presentation/screens/practice_circle_muted_screen.dart';
import '../features/practice_chat/presentation/screens/practice_circle_profile_screen.dart';
import '../features/practice_chat/presentation/screens/practice_circle_thread_screen.dart';
import '../features/night_market/presentation/screens/night_market_screen.dart';
import '../features/onboarding/data/onboarding_service.dart';
import '../features/onboarding/presentation/screens/onboarding_screen.dart';
import '../features/subscription/presentation/screens/ai_privacy_screen.dart';
import '../features/report/presentation/screens/partner_stage_preview_screen.dart';
import '../features/subscription/presentation/paywall_entry.dart';
import '../features/subscription/presentation/screens/paywall_screen.dart';
import '../features/conversation/presentation/screens/profile_card_screen.dart';
import '../features/partner/presentation/providers/home_analyze_flow.dart';
import '../features/partner/presentation/screens/add_partner_screen.dart';
import '../features/partner/presentation/screens/partner_detail_screen.dart';
import '../features/partner/presentation/screens/partner_analysis_archive_screen.dart';
import '../features/partner/presentation/screens/partner_merge_picker_screen.dart';
import '../features/partner/presentation/screens/partner_mind_map_screen.dart';
import '../features/subscription/presentation/screens/settings_screen.dart';
import '../features/user_profile/presentation/screens/about_me_screen.dart';

final _routerRefreshListenable =
    _GoRouterRefreshStream(SupabaseService.authStateChanges);

/// Pure auth + onboarding gate decision used by the live router redirect.
///
/// Kept side-effect free and synchronous so the full redirect matrix is unit
/// testable without Supabase or SharedPreferences, and so the unauthenticated
/// auth gate stays synchronous (unchanged) rather than awaiting storage on
/// every navigation. The live redirect feeds [isOnboardingCompleted] from the
/// in-memory [OnboardingService.isCompletedSync] cache primed at startup.
String? resolveAppRedirect({
  required bool isLoggedIn,
  required bool isOnboardingCompleted,
  required bool isPasswordRecovery,
  required bool isAdultConfirmed,
  required String matchedLocation,
}) {
  final isLoginRoute = matchedLocation == '/login';
  final isOnboardingRoute = matchedLocation == '/onboarding';
  final isAgeGateRoute = matchedLocation == '/age-gate';

  // Unauthenticated: onboarding comes BEFORE login（2026-08-18 拍板：價值主張
  // 放在要帳號之前）。未完成 onboarding 先看 onboarding；完成後只剩 /login。
  // 問卷目標與分流目的地由 OnboardingService 暫存、登入後 MainShell 套用。
  if (!isLoggedIn) {
    if (!isOnboardingCompleted) {
      return isOnboardingRoute ? null : '/onboarding';
    }
    return isLoginRoute ? null : '/login';
  }

  // Authenticated below.

  // Password recovery keeps the user on /login to set a new password.
  if (isLoginRoute && isPasswordRecovery) {
    return null;
  }

  // Onboarding not finished -> force first-run onboarding (except when on it).
  if (!isOnboardingCompleted) {
    return isOnboardingRoute ? null : '/onboarding';
  }

  // 18+ 年齡確認（AGE-01）：帳號還沒確認成年（沒有紀錄、或記成未成年）就只能待在
  // 年齡確認頁；設定頁開著，讓人能登出、刪除帳號，「AI 與你的隱私」說明也看得到。
  // 鍵盤設定等其他設定子頁不開。
  if (!isAdultConfirmed) {
    const openWhileUnconfirmed = {
      '/age-gate',
      '/settings',
      '/settings/ai-privacy'
    };
    return openWhileUnconfirmed.contains(matchedLocation) ? null : '/age-gate';
  }

  // Onboarding finished -> never show /login, /onboarding or /age-gate again.
  if (isLoginRoute || isOnboardingRoute || isAgeGateRoute) {
    return '/';
  }

  return null;
}

/// 正式路由每次導頁的判斷：從登入狀態、onboarding 旗標、session 裡帳號的年齡紀錄
/// 取值交給 [resolveAppRedirect]。抽成函式，測試才接得上真的資料來源。
@visibleForTesting
String? liveAppRedirect(String matchedLocation) => resolveAppRedirect(
      isLoggedIn: SupabaseService.isAuthenticated,
      isOnboardingCompleted: OnboardingService.isCompletedSync,
      isPasswordRecovery: SupabaseService.isPasswordRecoveryInProgress,
      isAdultConfirmed:
          AgeGateService.isAdultConfirmed(SupabaseService.currentUser),
      matchedLocation: matchedLocation,
    );

/// `/age-gate` 的畫面：帳號已經記成未成年就直接是鎖住的畫面。
@visibleForTesting
AgeGateScreen buildAgeGateScreen() => AgeGateScreen(
      blocked: AgeGateService.resultFor(SupabaseService.currentUser) ==
          AgeGateResult.minor,
    );

/// `/practice-collection` 的畫面：`guide=1`（onboarding 交接帶進來）才出 Sydney 引導
/// 泡泡。抽成函式，測試才驗得到正式路由真的把參數接上。
@visibleForTesting
PracticeCollectionScreen buildPracticeCollectionScreen(Uri uri) =>
    PracticeCollectionScreen(
      showOnboardingGuide: uri.queryParameters['guide'] == '1',
    );

/// 練習聊天：圖鑑點卡帶 `profileId`。從她的貼文按 ✈︎ 進來的多帶 `quote`（貼文鍵）與 extra
/// （那則貼文，只在記憶體），兩邊對得上才帶引用（生活圈規格 9.2，PR-9c）。抽成函式，測試才
/// 驗得到正式路由真的把參數接上。
@visibleForTesting
PracticeChatScreen buildPracticeChatScreen(Uri uri, Object? extra) {
  final profileId = uri.queryParameters['profileId'];
  return PracticeChatScreen(
    startProfileId: profileId,
    quote: practiceChatQuoteFromRoute(
      profileId: profileId,
      quoteKey: uri.queryParameters['quote'],
      extra: extra,
    ),
  );
}

/// 生活圈的串詳情與個人頁（唯讀，生活圈規格 14.1）：鍵與帳號 id 都走查詢參數（貼文鍵含
/// `:` 與 `#`），由 `circle_navigation.dart` 統一 encode。抽成函式，測試才驗得到正式路由
/// 真的把參數接上。
///
/// 從活動頁點進來的另外帶 `focus`（要捲到的那一則；格式由畫面檢查，不對就不捲）與
/// `from=activity`（那一串看不到時換成活動頁的字），PR-8c。
@visibleForTesting
PracticeCircleThreadScreen buildPracticeCircleThreadScreen(Uri uri) =>
    PracticeCircleThreadScreen(
      postKey: uri.queryParameters['key'] ?? '',
      focusKey: uri.queryParameters['focus'],
      fromActivity: uri.queryParameters['from'] == 'activity',
    );

@visibleForTesting
PracticeCircleProfileScreen buildPracticeCircleProfileScreen(Uri uri) =>
    PracticeCircleProfileScreen(authorId: uri.queryParameters['id'] ?? '');

/// 跟進提醒本地通知的 deep-link：導到對象詳情頁並聚焦 coach 跟進區。
/// 用 [PartnerDetailScreen] 的常數組字串，避免 query 參數與路由分歧。
String followUpDeepLink(String partnerId) =>
    '/partner/$partnerId?${PartnerDetailScreen.focusQueryParam}='
    '${PartnerDetailScreen.coachFollowUpFocusValue}';

final router = GoRouter(
  initialLocation: '/login',
  refreshListenable: _routerRefreshListenable,
  redirect: (context, state) => liveAppRedirect(state.matchedLocation),
  routes: [
    GoRoute(
      path: '/login',
      builder: (context, state) => const LoginScreen(),
    ),
    GoRoute(
      path: '/onboarding',
      builder: (context, state) => const OnboardingScreen(),
    ),
    GoRoute(
      path: '/age-gate',
      builder: (context, state) => buildAgeGateScreen(),
    ),
    GoRoute(
      path: '/',
      builder: (context, state) => MainShell(
        initialTabIndex:
            MainShell.tabIndexFromRoute(state.uri.queryParameters['tab']),
        routeTab: state.uri.queryParameters['tab'],
      ),
    ),
    GoRoute(
      path: '/new',
      builder: (context, state) => NewConversationScreen(
        partnerId: state.uri.queryParameters['partnerId'],
        // 首頁「分析聊天 → 手動輸入」帶來的草稿（首頁 v1.1）。
        homeDraft: state.extra is HomeAnalyzeDraft
            ? state.extra as HomeAnalyzeDraft
            : null,
      ),
    ),
    GoRoute(
      path: '/conversation/:id',
      builder: (context, state) => AnalysisScreen(
        conversationId: state.pathParameters['id']!,
        // 首頁「分析聊天 → 選聊天截圖」先選好的那批（首頁 v1.1）。
        initialScreenshots: state.extra is ScreenshotBatch
            ? state.extra as ScreenshotBatch
            : null,
      ),
    ),
    // literal '/partner/new' MUST come before '/partner/:partnerId' so
    // 'new' isn't matched as a partnerId by the parametric route.
    addPartnerRoute,
    GoRoute(
      path: '/partner/:partnerId',
      builder: (context, state) => PartnerDetailScreen(
        partnerId: state.pathParameters['partnerId']!,
        focusCoachFollowUp:
            state.uri.queryParameters[PartnerDetailScreen.focusQueryParam] ==
                PartnerDetailScreen.coachFollowUpFocusValue,
      ),
    ),
    GoRoute(
      path: '/partner/:partnerId/merge',
      builder: (context, state) => PartnerMergePickerScreen(
        fromPartnerId: state.pathParameters['partnerId']!,
        // Optional ?target= for the same-name dedupe banner CTA preselect.
        // Validated owner-scoped against partnerListProvider candidates inside
        // the screen — unknown / self / out-of-scope ids fall back to PR-B
        // row-tap flow (Codex spec patch §6 / §7.5).
        initialTargetId: state.uri.queryParameters['target'],
      ),
    ),
    GoRoute(
      path: '/partner/:partnerId/mindmap',
      builder: (context, state) => PartnerMindMapScreen(
        partnerId: state.pathParameters['partnerId']!,
      ),
    ),
    GoRoute(
      path: '/partner/:partnerId/analysis-archive',
      builder: (context, state) => PartnerAnalysisArchiveScreen(
        partnerId: state.pathParameters['partnerId']!,
      ),
    ),
    GoRoute(
      path: '/settings',
      builder: (context, state) => const SettingsScreen(),
    ),
    // 六狀態資產預覽：開發／測試入口（零 AI 呼叫），不出現在正式導航。
    if (kDebugMode)
      GoRoute(
        path: '/dev/partner-stage-preview',
        builder: (context, state) => const PartnerStagePreviewScreen(),
      ),
    GoRoute(
      path: '/settings/keyboard',
      builder: (context, state) => KeyboardSetupScreen(
        firstRun: state.uri.queryParameters['firstRun'] == '1',
      ),
    ),
    // F5-A7：設定頁常駐「AI 與你的隱私」靜態揭露（onboarding 最後一頁只有一行＋看完整
    // 說明、整段 onboarding 也可略過，這裡是隨時查得到的入口）。
    GoRoute(
      path: '/settings/ai-privacy',
      builder: (context, state) => const AiPrivacyScreen(),
    ),
    // 報價是「一個 surface 浮上來」不是「導航去別處」：小幅上滑＋淡入的
    // modal 語意，退場比進場快。
    GoRoute(
      path: '/paywall',
      pageBuilder: (context, state) => CustomTransitionPage<void>(
        key: state.pageKey,
        fullscreenDialog: true,
        transitionDuration: AppMotion.modalIn,
        reverseTransitionDuration: AppMotion.modalOut,
        // 入口（鎖住的卡、額度用完）由 extra 帶來，標題跟著換（Eric 2026-10-18）。
        child: PaywallScreen(entry: PaywallEntry.fromRouteExtra(state.extra)),
        transitionsBuilder: (context, animation, secondaryAnimation, child) {
          final curved = CurvedAnimation(
            parent: animation,
            curve: AppMotion.easeOut,
            reverseCurve: Curves.easeIn.flipped, // 退場等效 easeOut
          );
          return SlideTransition(
            position: Tween<Offset>(
              begin: const Offset(0, 0.08),
              end: Offset.zero,
            ).animate(curved),
            child: FadeTransition(opacity: curved, child: child),
          );
        },
      ),
    ),
    // 問教練 Sydney 聊天視窗：首頁直達（不帶參數，可選「問誰」）；
    // 對象頁／作戰板 CTA 帶 ?partnerId= 鎖定對象；分析頁 CTA 帶
    // ?conversationId=（extra 為分析快照，冷啟 deep-link 拿不到時為 null）。
    GoRoute(
      path: '/coach',
      builder: (context, state) => GlobalCoachScreen(
        lockedPartnerId: state.uri.queryParameters['partnerId'],
        lockedConversationId: state.uri.queryParameters['conversationId'],
        analysisSnapshot: state.extra is CoachChatAnalysisSnapshot
            ? state.extra as CoachChatAnalysisSnapshot
            : null,
      ),
    ),
    GoRoute(
      path: '/opener',
      // `?mode=new_topic` 只決定初始 tab（unknown 值 fallback opener）；
      // 頁內切換不改 route。partnerId 與 mode 可同時存在。
      builder: (context, state) => OpeningRescueScreen(
        partnerId: state.uri.queryParameters['partnerId'],
        initialMode: OpeningRescueScreen.modeFromQuery(
          state.uri.queryParameters['mode'],
        ),
      ),
    ),
    GoRoute(
      path: '/practice-chat',
      builder: (context, state) => buildPracticeChatScreen(
        state.uri,
        state.extra,
      ),
    ),
    GoRoute(
      path: '/practice-collection',
      // guide=1 只由 onboarding 帶進來（2026-11-23 起三條路徑都是；登入後由暫存
      // 交接 push）：落地出 Sydney 引導泡泡。其他入口不帶參數，行為不變。
      builder: (context, state) => buildPracticeCollectionScreen(state.uri),
    ),
    // 「她們的動態」：server 有生活圈就走生活圈 feed（唯讀），沒有（舊 server、旗標關）
    // 就退回舊的動態畫面（生活圈規格 14.1、14.5）。
    GoRoute(
      path: '/practice-moments',
      builder: (context, state) => const PracticeCircleFeedScreen(),
    ),
    // 生活圈的串詳情與個人頁（唯讀，規格 14.1）。
    GoRoute(
      path: '/practice-moments/thread',
      builder: (context, state) => buildPracticeCircleThreadScreen(state.uri),
    ),
    GoRoute(
      path: '/practice-moments/profile',
      builder: (context, state) => buildPracticeCircleProfileScreen(state.uri),
    ),
    // 生活圈的活動頁（PR-8c）：誰回了你、誰按了你的讚；點一筆進那一串。
    GoRoute(
      path: '/practice-moments/activity',
      builder: (context, state) => const PracticeCircleActivityScreen(),
    ),
    // 生活圈的「已靜音」頁（PR-8d）：靜音的帳號與話題，一個個取消。
    GoRoute(
      path: '/practice-moments/muted',
      builder: (context, state) => const PracticeCircleMutedScreen(),
    ),
    GoRoute(
      path: '/practice-night-market',
      builder: (context, state) => const NightMarketScreen(),
    ),
    // literal '/profile/about-me' MUST come before '/profile/:id' so
    // 'about-me' isn't matched as a conversationId by the parametric route.
    GoRoute(
      path: '/profile/about-me',
      builder: (context, state) => AboutMeScreen(
        source: state.uri.queryParameters['source'],
      ),
    ),
    GoRoute(
      path: '/profile/:id',
      builder: (context, state) => ProfileCardScreen(
        conversationId: state.pathParameters['id']!,
      ),
    ),
    GoRoute(
      path: '/article/:id',
      builder: (context, state) => ArticleDetailScreen(
        articleId: state.pathParameters['id']!,
      ),
    ),
    // 互動電子書。既有 numeric article id 與 Coach 深連完全不受影響：
    // 電子書走獨立路徑與獨立 id space，沒有塞進 articles。
    GoRoute(
      path: '/learning/books/:bookId',
      builder: (context, state) => EbookDetailScreen(
        bookId: state.pathParameters['bookId']!,
      ),
    ),
    GoRoute(
      // chapterId 只決定初始章節；unknown id 由閱讀器 fallback，不 404。
      path: '/learning/books/:bookId/chapters/:chapterId',
      builder: (context, state) => EbookReaderScreen(
        bookId: state.pathParameters['bookId']!,
        chapterId: state.pathParameters['chapterId'],
        // 交叉指涉的定位點；不存在的 entry id 由條目庫忽略，不 404。
        entryId: state.uri.queryParameters['entry'],
      ),
    ),
    ...chatQuizRoutes,
  ],
);

/// 新增對象。帶 `?next=screenshot`（[AddPartnerScreen.screenshotFlowLocation]）
/// 建好直接打開空片段選截圖（onboarding 轉換第 10 步）；沒帶照舊只到對象頁。
///
/// 抽成獨立常數是為了讓 `add_partner_screen_test.dart` 驗得到參數真的傳進畫面：
/// 整個 [router] 的初始化會碰 SupabaseService，測試起不來（同 [chatQuizRoutes]）。
final addPartnerRoute = GoRoute(
  path: '/partner/new',
  builder: (context, state) => AddPartnerScreen(
    nextStep: state.uri.queryParameters[AddPartnerScreen.nextQueryParam],
  ),
);

/// 聊天測驗的路由。獨立路徑與獨立 id space，與電子書、文章都不相干。
///
/// 抽成獨立常數是為了讓 `chat_quiz_routes_test.dart` 驗得到：整個 [router]
/// 的初始化會碰 SupabaseService，unit test 起不來。
final chatQuizRoutes = <RouteBase>[
  GoRoute(
    path: '/learning/quiz',
    builder: (context, state) => const ChatQuizMapScreen(),
  ),
  GoRoute(
    // 不存在的 levelId 由答題器顯示「找不到這一關」，不 404。
    path: '/learning/quiz/levels/:levelId',
    builder: (context, state) => ChatQuizPlayerScreen(
      levelId: state.pathParameters['levelId']!,
    ),
  ),
];

class _GoRouterRefreshStream extends ChangeNotifier {
  _GoRouterRefreshStream(Stream<dynamic> stream) {
    _subscription = stream.asBroadcastStream().listen((_) {
      notifyListeners();
    });
  }

  late final StreamSubscription<dynamic> _subscription;

  @override
  void dispose() {
    _subscription.cancel();
    super.dispose();
  }
}
