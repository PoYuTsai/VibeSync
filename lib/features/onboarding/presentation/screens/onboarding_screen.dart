// lib/features/onboarding/presentation/screens/onboarding_screen.dart
//
// onboarding 轉換第 12 步（Eric 2026-10-27「全部都做 照夥伴預設」）：由 9 頁
// （6 頁功能介紹＋問卷＋獨立隱私頁＋分流頁）改成 4 頁，先問他現在要做什麼，
// 用最短的路帶他到第一件事——
//   0. OnboardingIntentPage：她回我了／剛配對／還沒有對象；
//   1. OnboardingQuizTeaserPage：內建題庫的 5 題判讀，每題答完看解析，最後看答對
//      幾題（可「直接開始」）；
//   2. OnboardingQuestionnairePage：目標最多 2 個、鏡像卡（可「略過」）；
//   3. OnboardingFinishPage：登入後先做什麼、免費額度、AI 隱私一行＋看完整說明。
// 「繼續」→ 寫暫存 → 登入頁；登入後 MainShell 的 OnboardingHandoffApplier 帶他去
// 第 1 頁選的地方。右上「我有帳號」直接到登入、不寫暫存。
// 換頁只用按鈕（不能滑，2026-11-03 改版 D4 維持）：第 1 頁要選了路徑才往下走。
// 2026-11-03 改版（Bruce 2026-11-02 實作報告 A1、A3、A4）：拿掉第 1 頁的「先逛逛」（不想選
// 的人先選一條，第 2、3 頁都能跳過）；第 2 頁作答前底部不放灰色停用鍵，改一行提示；
// 第 2 頁從 1 題改成 5 題。
// 2026-12 v2.1 改版（Onboarding 八步規格 v2.1，分鏡 01–06 都在這四頁裡）：拿掉頂列的四顆
// 頁數點，改成每頁自己的標題或題數（第 1 頁左上 VibeSync 字標、第 2 頁「第 N 題，共 M 題」、
// 結果「練習結果」、第 3 頁「練習目標」、第 4 頁「練習室」）；第 2 頁的逃生字改「跳過」，
// 結果頁不再給；第 4 頁未登入時按鈕寫「前往登入」，已登入照舊「繼續」。四頁、換頁與漏斗
// 事件都不變。
// 回退：沒有遠端開關（App 沒有遠端設定），要退回 9 頁版就 git revert 再出新版。
// `onboarding_completed` 這個鍵不改名（改了會把已登入的舊用戶拉回 onboarding）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/services/funnel_tracker.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../learning/domain/models/chat_quiz.dart';
import '../../../user_profile/data/providers/user_profile_providers.dart';
import '../../../user_profile/domain/entities/user_profile.dart';
import '../../data/onboarding_quiz.dart';
import '../../data/onboarding_service.dart';
import '../../domain/onboarding_intent.dart';
import '../widgets/onboarding_finish_page.dart';
import '../widgets/onboarding_intent_page.dart';
import '../widgets/onboarding_questionnaire_page.dart';
import '../widgets/onboarding_quiz_teaser_page.dart';

class OnboardingScreen extends ConsumerStatefulWidget {
  const OnboardingScreen({super.key});

  static const pageCount = 4;
  static const intentPage = 0;
  static const quizPage = 1;
  static const questionnairePage = 2;
  static const finishPage = 3;

  static const haveAccountLabel = '我有帳號';

  /// 第 2 頁右上：跳過測驗與目標，直接到第 4 頁（v2.1 從「直接開始」改名）。
  static const skipQuizLabel = '跳過';
  static const skipQuestionnaireLabel = '略過';
  static const nextLabel = '下一步';

  /// 第 4 頁的按鈕：已登入（少見）照舊「繼續」，未登入寫「前往登入」（v2.1）。兩個都走
  /// 同一個 _finish。
  static const finishLabel = '繼續';
  static const loginLabel = '前往登入';

  /// 頂列中間的標題（v2.1 取代四顆頁數點）：第 2 頁答題中是題數，答完是「練習結果」。
  static String quizProgressTitle({required int index, required int count}) =>
      '第 ${index + 1} 題，共 $count 題';
  static const quizResultTitle = '練習結果';
  static const questionnaireTitle = '練習目標';
  static const finishTitle = '練習室';

  /// 第 2 頁答完一題換下一題；最後一題答完看結果。
  static const nextQuestionLabel = '下一題';
  static const seeResultLabel = '看結果';

  /// 第 2 頁作答前的提示，緊接在選項下面（OnboardingQuizTeaserPage 畫；照 v2.1 參考圖，
  /// PR #244 確認）。底部只放出處（OnboardingQuizTeaserPage.sourceLine）；選項掉在畫面
  /// 下方看不到時，出處上面加一行 [quizScrollHint]。作答前一樣不放灰色停用鍵（D1）。
  static const quizHint = OnboardingQuizTeaserPage.choiceHint;
  static const quizScrollHint = '往下看選項';

  /// 第 1 頁的路徑登入後要去哪。未登入時這串原樣存進暫存、登入後才 push。
  ///
  /// 2026-11-23 Eric：不管選哪一條，登入後都先帶去練習室抽卡練習。guide=1：圖鑑落地
  /// 出 Sydney 引導泡泡；免費帳號第一次進來就發首抽（第 1 步，決策 C）。選了什麼
  /// 照樣記進漏斗與暫存的 intent。
  static const practiceGuideRoute = '/practice-collection?guide=1';

  static String? routeForIntent(OnboardingIntent intent) => switch (intent) {
        OnboardingIntent.analyze ||
        OnboardingIntent.opener ||
        OnboardingIntent.practice =>
          practiceGuideRoute,
        // 4 頁版不再送 browse（2026-11-03 拿掉「先逛逛」）；值留給伺服器白名單與舊版 App。
        OnboardingIntent.browse => null,
      };

  @override
  ConsumerState<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends ConsumerState<OnboardingScreen> {
  final _pageController = PageController();
  int _currentPage = OnboardingScreen.intentPage;

  OnboardingIntent? _intent;

  // 第 2 頁：目前第幾題（等於題數＝看結果）、每題選了哪個（題號 → 選項）。每題作答
  // 一次就定案；上一頁、「直接開始」再回來都停在原本那一題或結果，答案還在。
  int _quizIndex = 0;
  final Map<String, String> _quizAnswers = {};

  // 問卷選擇存在這裡，本頁不寫 Hive，按「繼續」才一次種（或暫存）。
  // 2026-08-04 拍板：問卷只留練習目標。
  List<PracticeGoal> _goals = const [];

  // 已經按了離開（繼續／我有帳號）：轉場期間再按不重複送。
  bool _leaving = false;

  // 第 2 頁下方還有沒捲到的內容：作答前的提示改成「往下看選項」。
  bool _quizMoreBelow = false;

  /// 第 2 頁捲動區下方還沒捲到的高度，和選項下面那句提示（含間距）的高度。
  double _quizExtentAfter = 0;
  double _quizChoiceHintExtent = 0;

  FunnelTracker get _funnel => ref.read(funnelTrackerProvider);

  @override
  void initState() {
    super.initState();
    // 第 0 頁不是換頁換來的，漏斗第一格在這裡補（GLM 審查 F5：否則第一頁就
    // 跳出的流失測不見）。
    unawaited(
      _funnel.track(
        'onboarding_page_view',
        properties: {'page_index': OnboardingScreen.intentPage},
      ),
    );
  }

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  /// 換頁：每換一頁記一筆 page_view（含按上一頁回去）。相鄰頁滑過去，跳頁
  /// （「直接開始」「略過」）直接切，免得滑過中間那頁又多記一筆。
  void _goToPage(int page) {
    if (page == _currentPage || !_pageController.hasClients) return;
    final adjacent = (page - _currentPage).abs() == 1;
    setState(() => _currentPage = page);
    AppHaptics.tap();
    unawaited(
      _funnel.track('onboarding_page_view', properties: {'page_index': page}),
    );
    if (adjacent) {
      _pageController.animateToPage(
        page,
        duration: const Duration(milliseconds: 300),
        curve: Curves.easeInOut,
      );
    } else {
      _pageController.jumpToPage(page);
    }
  }

  void _goBack() {
    if (_currentPage > OnboardingScreen.intentPage) {
      _goToPage(_currentPage - 1);
    }
  }

  void _selectIntent(OnboardingIntent intent) {
    // 換頁動畫期間連點第二下不重記、不重複換頁。
    if (_leaving || _currentPage != OnboardingScreen.intentPage) return;
    unawaited(
      _funnel.track('onboarding_intent', properties: {'intent': intent.wire}),
    );
    setState(() => _intent = intent);
    _goToPage(OnboardingScreen.quizPage);
  }

  void _answerQuiz(ChatQuizQuestion question, String choiceId) {
    if (_quizAnswers.containsKey(question.id)) return;
    final correct = question.isCorrectChoice(choiceId);
    setState(() => _quizAnswers[question.id] = choiceId);
    // 每題第一次作答各記一筆（一次 onboarding 最多 5 筆），不帶題號：伺服器白名單只收
    // correct，不用改 Edge（D8）。
    unawaited(
      _funnel.track('onboarding_quiz_answer', properties: {'correct': correct}),
    );
  }

  /// 答了幾題、答對幾題（只算目前題庫找得到的題）。
  ({int answered, int correct}) _quizTally() {
    final items = switch (ref.read(onboardingQuizItemsProvider)) {
      AsyncData(:final value) => value,
      _ => const <OnboardingQuizItem>[],
    };
    var answered = 0;
    var correct = 0;
    for (final item in items) {
      final picked = _quizAnswers[item.question.id];
      if (picked == null) continue;
      answered++;
      if (item.question.isCorrectChoice(picked)) correct++;
    }
    return (answered: answered, correct: correct);
  }

  /// 第 2 頁題目：讀到了才有清單；載入中、讀不到是 null（不當成答完）。
  List<OnboardingQuizItem>? _watchQuizList() =>
      switch (ref.watch(onboardingQuizItemsProvider)) {
        AsyncData(:final value) => value,
        _ => null,
      };

  /// 第 2 頁已經在看結果（04）：題目讀到了、而且每題都走過了。
  bool _quizShowingResult(List<OnboardingQuizItem>? list) =>
      list != null && list.isNotEmpty && _quizIndex >= list.length;

  /// 頂列中間這一頁的標題；第 1 頁放字標、不放標題。
  String? _topTitle() {
    switch (_currentPage) {
      case OnboardingScreen.quizPage:
        final list = _watchQuizList();
        if (list == null || list.isEmpty) return null;
        if (_quizShowingResult(list)) return OnboardingScreen.quizResultTitle;
        return OnboardingScreen.quizProgressTitle(
          index: _quizIndex,
          count: list.length,
        );
      case OnboardingScreen.questionnairePage:
        return OnboardingScreen.questionnaireTitle;
      case OnboardingScreen.finishPage:
        return OnboardingScreen.finishTitle;
      default:
        return null;
    }
  }

  /// 已經登入（少見：這支手機沒看過 onboarding）。還在讀或讀失敗都當未登入，按鈕寫
  /// 「前往登入」；按下去 _finish 會再讀一次，照實際狀態走。
  bool get _signedIn => switch (ref.watch(authUserProfileScopeProvider)) {
        AsyncData(:final value) => value != null,
        _ => false,
      };

  /// 「我有帳號」：直接到登入、不寫暫存。一定要先記成看過 onboarding：未登入
  /// 又沒看過 onboarding 的人會被 resolveAppRedirect 拉回 /onboarding，順序
  /// 反過來會卡在迴圈。
  Future<void> _haveAccount() async {
    if (_leaving) return;
    _leaving = true;
    await _markCompletedAndGo('/login');
  }

  Future<void> _markCompletedAndGo(String location) async {
    try {
      await OnboardingService.markCompleted();
    } catch (e) {
      // 記號寫不進手機也照走：記憶體裡的快取已經翻成完成，這次不會被拉回來。
      debugPrint('[OnboardingScreen] markCompleted failed (ignored): $e');
    }
    if (mounted) context.go(location);
  }

  /// 第 4 頁「繼續」：未登入時把路徑、目標、測驗答了幾題答對幾題寫進暫存再去登入頁；
  /// 已登入（少見：這支手機沒看過 onboarding）就直接種 profile、寫暫存回首頁，由首頁
  /// 的交接帶去目的地（還沒驗齡就等驗完）。
  Future<void> _finish() async {
    if (_leaving) return;
    _leaving = true;
    final intent = _intent;
    final route =
        intent == null ? null : OnboardingScreen.routeForIntent(intent);
    unawaited(
      _funnel.track(
        'onboarding_questionnaire_submit',
        properties: {'goals_count': _goals.length},
      ),
    );
    final String? uid;
    try {
      uid = await ref.read(authUserProfileScopeProvider.future);
    } catch (e) {
      debugPrint('[OnboardingScreen] auth scope failed: $e');
      _leaving = false;
      return;
    }
    if (!mounted) return;
    if (uid == null) {
      if (intent != null && route != null) {
        final tally = _quizTally();
        try {
          await OnboardingService.stashPendingHandoff(
            intent: intent,
            route: route,
            goalNames: [for (final goal in _goals) goal.name],
            quizAnswered: tally.answered,
            quizCorrectCount: tally.correct,
          );
        } catch (e) {
          // 暫存寫不進去就只少了登入後的導頁與目標，照樣去登入頁。
          debugPrint('[OnboardingScreen] stash failed (ignored): $e');
        }
      }
      // 回到 '/'，redirect 會落到 /login。
      await _markCompletedAndGo('/');
      return;
    }
    await _seedProfileFromGoals();
    // 已登入也交給首頁的交接（OnboardingHandoffApplier）推目的地，不在這裡直接 push：
    // 帳號還沒確認成年時 '/' 會先被導到 /age-gate，確認後回首頁才推（PR #123 Codex
    // 主審 P2：以前直接 push 的目的地會被驗齡頁吃掉）。目標上面已經種過，暫存不再帶。
    var handedOff = false;
    if (intent != null && route != null) {
      final tally = _quizTally();
      try {
        await OnboardingService.stashPendingHandoff(
          intent: intent,
          route: route,
          goalNames: const [],
          quizAnswered: tally.answered,
          quizCorrectCount: tally.correct,
        );
        handedOff = true;
      } catch (e) {
        debugPrint('[OnboardingScreen] stash failed, push directly: $e');
      }
    }
    try {
      await OnboardingService.markCompleted();
    } catch (e) {
      debugPrint('[OnboardingScreen] markCompleted failed (ignored): $e');
    }
    if (!mounted) return;
    // 先 go('/') 再 push：返回鍵退回首頁，不卡死（2026-07-06 案 3）。暫存寫不進去
    // 才退回舊做法，在這裡直接 push。
    context.go('/');
    if (route != null && !handedOff) context.push(route);
  }

  /// 已登入時直接種目標：只在 profile 全空時種、失敗靜默、絕不擋導頁。目標全
  /// 略過就不建任何資料（2026-08-03「關於我」重新定位）。
  Future<void> _seedProfileFromGoals() async {
    if (_goals.isEmpty) return;
    try {
      final existing = await ref.read(userProfileControllerProvider.future);
      if (existing != null && !existing.isEmpty) return;
      await ref.read(userProfileControllerProvider.notifier).save(
            UserProfile.create(
              practiceGoals: List.of(_goals),
              updatedAt: DateTime.now(),
            ),
          );
    } catch (_) {
      // best-effort：種子失敗不影響 onboarding 完成與導頁。
    }
  }

  /// 第 2 頁的底部：這題還沒答＝提示列（onPressed 是 null）；答了＝「下一題」，最後
  /// 一題答了＝「看結果」；結果頁＝「下一步」。題目打不開（讀不到題庫或一題都找
  /// 不到）時「下一步」直接可按，不擋路。
  ({String label, VoidCallback? onPressed}) _quizBottom() {
    void toGoals() => _goToPage(OnboardingScreen.questionnairePage);
    final items = ref.watch(onboardingQuizItemsProvider);
    final list = switch (items) {
      AsyncData(:final value) => value,
      _ => null,
    };
    if (items.hasError || (list != null && list.isEmpty)) {
      return (label: OnboardingScreen.nextLabel, onPressed: toGoals);
    }
    if (list == null) {
      return (label: OnboardingScreen.nextLabel, onPressed: null);
    }
    if (_quizIndex >= list.length) {
      return (label: OnboardingScreen.nextLabel, onPressed: toGoals);
    }
    if (!_quizAnswers.containsKey(list[_quizIndex].question.id)) {
      return (label: OnboardingScreen.nextLabel, onPressed: null);
    }
    final last = _quizIndex == list.length - 1;
    // 這顆按鈕只負責「從這一題往下走一步」：按下時要還停在第 2 頁的這一題、而且這題
    // 答過了才換題。換題動畫期間淡出的舊按鈕被連點到，也不會多跳一題、跳過沒答的題
    // （主審 r1 P2）。
    final from = _quizIndex;
    final answeredId = list[from].question.id;
    return (
      label: last
          ? OnboardingScreen.seeResultLabel
          : OnboardingScreen.nextQuestionLabel,
      onPressed: () {
        if (_currentPage != OnboardingScreen.quizPage ||
            _quizIndex != from ||
            !_quizAnswers.containsKey(answeredId)) {
          return;
        }
        AppHaptics.tap();
        setState(() {
          _quizIndex = from + 1;
          // 新的一題從頂端開始，等新的捲動區回報再決定提示字。
          _quizMoreBelow = false;
        });
      },
    );
  }

  /// 第 2 頁作答前提示下面的出處：寫這一題實際的關號；還在載入、已經看結果就不寫。
  String? _quizSourceLine() {
    if (_currentPage != OnboardingScreen.quizPage) return null;
    final list = _watchQuizList();
    if (list == null || _quizIndex >= list.length) return null;
    return OnboardingQuizTeaserPage.sourceLine(list[_quizIndex].levelNumber);
  }

  /// 第 2 頁捲動時記下方還有沒有選項沒看到（只看這一頁自己的直向捲動，不看外層
  /// PageView）。底部留白和選項下面那句提示不算：下方只剩這兩段時，選項其實都看得到。
  bool _onQuizScrollMetrics(ScrollMetrics metrics, int depth) {
    if (depth != 0 || metrics.axis != Axis.vertical) return false;
    _quizExtentAfter = metrics.extentAfter;
    _syncQuizMoreBelow();
    return false;
  }

  bool _onQuizChoiceHintExtent(OnboardingQuizChoiceHintExtent notification) {
    _quizChoiceHintExtent = notification.extent;
    _syncQuizMoreBelow();
    return true;
  }

  void _syncQuizMoreBelow() {
    final moreBelow = _quizExtentAfter >
        OnboardingQuizTeaserPage.bottomPadding + _quizChoiceHintExtent;
    if (moreBelow != _quizMoreBelow && mounted) {
      setState(() => _quizMoreBelow = moreBelow);
    }
  }

  ({String label, VoidCallback? onPressed})? _bottomAction() =>
      switch (_currentPage) {
        OnboardingScreen.quizPage => _quizBottom(),
        OnboardingScreen.questionnairePage => (
            label: OnboardingScreen.nextLabel,
            onPressed: () => _goToPage(OnboardingScreen.finishPage),
          ),
        OnboardingScreen.finishPage => (
            label: _signedIn
                ? OnboardingScreen.finishLabel
                : OnboardingScreen.loginLabel,
            onPressed: _finish,
          ),
        _ => null,
      };

  ({String label, VoidCallback onPressed})? _topAction() =>
      switch (_currentPage) {
        OnboardingScreen.intentPage => (
            label: OnboardingScreen.haveAccountLabel,
            onPressed: _haveAccount,
          ),
        // 「跳過」：跳過測驗與目標，直接到最後一頁（下一步與隱私一行照樣看得到）。已答的
        // 題照樣算進暫存。看結果（04）時測驗已經做完，不再給。
        OnboardingScreen.quizPage when !_quizShowingResult(_watchQuizList()) =>
          (
            label: OnboardingScreen.skipQuizLabel,
            onPressed: () => _goToPage(OnboardingScreen.finishPage),
          ),
        // 「略過」目標：不帶目標到最後一頁。
        OnboardingScreen.questionnairePage => (
            label: OnboardingScreen.skipQuestionnaireLabel,
            onPressed: () {
              setState(() => _goals = const []);
              _goToPage(OnboardingScreen.finishPage);
            },
          ),
        _ => null,
      };

  @override
  Widget build(BuildContext context) {
    final bottom = _bottomAction();
    final top = _topAction();
    return BrandPageBackground(
      child: PopScope(
        // 系統返回（Android 返回鍵、iOS 邊緣滑）在第 2–4 頁回上一頁，不離開 onboarding。
        canPop: _currentPage == OnboardingScreen.intentPage,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _goBack();
        },
        child: Scaffold(
          backgroundColor: Colors.transparent,
          body: SafeArea(
            child: Column(
              children: [
                _OnboardingTopBar(
                  showWordmark: _currentPage == OnboardingScreen.intentPage,
                  title: _topTitle(),
                  onBack: _currentPage > OnboardingScreen.intentPage
                      ? _goBack
                      : null,
                  actionLabel: top?.label,
                  onAction:
                      top == null ? null : AppHaptics.onPress(top.onPressed),
                ),
                Expanded(
                  child: PageView(
                    controller: _pageController,
                    physics: const NeverScrollableScrollPhysics(),
                    children: [
                      OnboardingIntentPage(
                        selected: _intent,
                        onSelect: _selectIntent,
                      ),
                      NotificationListener<ScrollMetricsNotification>(
                        onNotification: (n) =>
                            _onQuizScrollMetrics(n.metrics, n.depth),
                        child: NotificationListener<ScrollUpdateNotification>(
                          onNotification: (n) =>
                              _onQuizScrollMetrics(n.metrics, n.depth),
                          child: NotificationListener<
                              OnboardingQuizChoiceHintExtent>(
                            onNotification: _onQuizChoiceHintExtent,
                            child: OnboardingQuizTeaserPage(
                              currentIndex: _quizIndex,
                              answers: _quizAnswers,
                              onAnswer: _answerQuiz,
                            ),
                          ),
                        ),
                      ),
                      OnboardingQuestionnairePage(
                        selectedGoals: _goals,
                        onGoalsChanged: (goals) =>
                            setState(() => _goals = goals),
                      ),
                      OnboardingFinishPage(
                        intent: _intent,
                        hasGoals: _goals.isNotEmpty,
                        onOpenPrivacy: () =>
                            unawaited(showOnboardingPrivacySheet(context)),
                      ),
                    ],
                  ),
                ),
                if (bottom != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(24, 8, 24, 24),
                    // 作答前不放灰色停用鍵（D1）：一行提示，答完橘鍵淡入。淡出中的舊
                    // 按鈕不收點擊（主審 r1 P2：換題後連點會點到還沒消失的「下一題」）；
                    // 外層用跟子元件同一個 key，換成舊的時元件不重建。
                    child: AnimatedSwitcher(
                      duration: AppMotion.enter,
                      switchInCurve: AppMotion.easeOut,
                      switchOutCurve: AppMotion.easeOut,
                      layoutBuilder: (current, previous) => Stack(
                        alignment: Alignment.center,
                        children: [
                          for (final child in previous)
                            IgnorePointer(key: child.key, child: child),
                          if (current != null)
                            IgnorePointer(
                              key: current.key,
                              ignoring: false,
                              child: current,
                            ),
                        ],
                      ),
                      child: bottom.onPressed == null
                          ? _BottomHint(
                              key: const ValueKey('onboarding-bottom-hint'),
                              label: _quizMoreBelow
                                  ? OnboardingScreen.quizScrollHint
                                  : null,
                              caption: _quizSourceLine(),
                            )
                          : BrandPrimaryButton(
                              key: ValueKey(
                                'onboarding-bottom-${bottom.label}',
                              ),
                              label: bottom.label,
                              onPressed: bottom.onPressed,
                              verticalPadding: 16,
                            ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 第 2 頁作答前的底部：一行出處，選項掉在畫面下方時上面加「往下看選項」。底下墊一顆
/// 看不見、不能點、讀屏也念不到的同款按鈕，讓這一列跟按鈕一樣高：換成按鈕時版面不跳，
/// 字級放大也一起長高，不會被固定高度裁掉。
class _BottomHint extends StatelessWidget {
  const _BottomHint({super.key, this.label, this.caption});

  /// 出處上面那一行；null＝不顯示，但照樣留位置：捲到看得到選項、這行收起時出處不跳。
  final String? label;

  /// 提示下面的小字出處；null＝不顯示。
  final String? caption;

  @override
  Widget build(BuildContext context) {
    return Stack(
      alignment: Alignment.center,
      children: [
        const Visibility(
          visible: false,
          maintainSize: true,
          maintainAnimation: true,
          maintainState: true,
          child: BrandPrimaryButton(
            label: OnboardingScreen.nextLabel,
            onPressed: null,
            verticalPadding: 16,
          ),
        ),
        Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Visibility(
              visible: label != null,
              maintainSize: true,
              maintainAnimation: true,
              maintainState: true,
              // 收起時墊一個空白：同字級同行高，畫面和讀屏都沒有這行。
              child: Text(
                label ?? ' ',
                textAlign: TextAlign.center,
                style: AppTypography.bodyMedium.copyWith(
                  color:
                      AppColors.onBackgroundSecondary.withValues(alpha: 0.82),
                ),
              ),
            ),
            if (caption != null) ...[
              const SizedBox(height: 4),
              Text(
                caption!,
                key: const ValueKey('onboarding-quiz-source'),
                textAlign: TextAlign.center,
                style: AppTypography.caption.copyWith(
                  color: AppColors.onBackgroundSecondary.withValues(alpha: 0.6),
                ),
              ),
            ],
          ],
        ),
      ],
    );
  }
}

/// 頂列：左邊上一頁（第 2–4 頁；第 1 頁換成 VibeSync 字標）、中間這一頁的標題或題數、
/// 右邊逃生出口（我有帳號／跳過／略過）。v2.1 拿掉四顆頁數點：四頁不講成四個步驟。
class _OnboardingTopBar extends StatelessWidget {
  const _OnboardingTopBar({
    required this.showWordmark,
    required this.title,
    required this.onBack,
    required this.actionLabel,
    required this.onAction,
  });

  final bool showWordmark;
  final String? title;
  final VoidCallback? onBack;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final title = this.title;
    final actionLabel = this.actionLabel;
    return SizedBox(
      height: 56,
      child: Stack(
        alignment: Alignment.center,
        children: [
          if (title != null)
            Padding(
              // 左右讓出上一頁與逃生字的寬度，標題不壓到按鈕。
              padding: const EdgeInsets.symmetric(horizontal: 88),
              child: Semantics(
                header: true,
                child: Text(
                  title,
                  key: const ValueKey('onboarding-top-title'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: AppTypography.titleMedium.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ),
          if (showWordmark)
            const Align(
              alignment: Alignment.centerLeft,
              child: Padding(
                padding: EdgeInsets.only(left: 24),
                child: _Wordmark(),
              ),
            )
          else if (onBack != null)
            Align(
              alignment: Alignment.centerLeft,
              child: Padding(
                padding: const EdgeInsets.only(left: 4),
                child: IconButton(
                  onPressed: onBack,
                  tooltip: '上一頁',
                  color: Colors.white,
                  icon: const BackButtonIcon(),
                ),
              ),
            ),
          if (actionLabel != null)
            Align(
              alignment: Alignment.centerRight,
              child: Padding(
                padding: const EdgeInsets.only(right: 8),
                child: TextButton(
                  onPressed: onAction,
                  child: Text(
                    actionLabel,
                    style: AppTypography.bodyMedium.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 第 1 頁左上的 VibeSync 字標：跟首頁 MainShell 頂列同一個樣式（字＋橘點）。
class _Wordmark extends StatelessWidget {
  const _Wordmark();

  @override
  Widget build(BuildContext context) {
    return Row(
      key: const ValueKey('onboarding-wordmark'),
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          'VibeSync',
          style: AppTypography.headlineMedium.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w800,
          ),
        ),
        const SizedBox(width: 6),
        Container(
          width: 7,
          height: 7,
          margin: const EdgeInsets.only(top: 12),
          decoration: const BoxDecoration(
            color: AppColors.ctaStart,
            shape: BoxShape.circle,
          ),
        ),
      ],
    );
  }
}
