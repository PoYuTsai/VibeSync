// test/widget/features/onboarding/onboarding_flow_test.dart
//
// onboarding 轉換第 12 步：9 頁改 4 頁（選路徑 → 一題判讀 → 目標 → 登入後做什麼）。
// 這支測整條流程：頁數、換頁、三條路徑的目的地、未登入時寫暫存、每頁的逃生出口
// （我有帳號／跳過／略過）、系統返回鍵與漏斗事件。2026-11-03 改版拿掉第 1 頁的
// 「先逛逛」（Bruce 2026-11-02 實作報告 A3）。
// 用無 redirect 的 stub GoRouter 驗證真實導流落點＋SharedPreferences 寫入。
// 2026-12 v2.1：頂列拿掉四顆頁數點，改成每頁的標題或題數（第 1 頁左上字標）；第 2 頁
// 的逃生字改「跳過」；第 4 頁未登入按鈕寫「前往登入」、已登入照舊「繼續」；第 1 頁主標
// 兩行靠左、Sydney 在右、主卡＋兩條列＋頁尾一句。
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_service.dart';
import 'package:vibesync/features/onboarding/domain/onboarding_intent.dart';
import 'package:vibesync/features/onboarding/presentation/screens/onboarding_screen.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_finish_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_intent_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_questionnaire_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_quiz_clues.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_quiz_teaser_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_stage.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_presence.dart';
import 'package:vibesync/shared/widgets/brand/brand_kit.dart';

import '../../../helpers/chat_quiz_test_content.dart';
import '../../../helpers/onboarding_test_harness.dart';

const _uid = 'test-uid';

late ChatQuizCatalog _catalog;

/// 找一句話：06 資訊列的句子排不進一行時會在逗號後換行，換行不算。
Finder _sentence(String text) => find.byWidgetPredicate(
      (widget) => widget is Text && widget.data?.replaceAll('\n', '') == text,
      description: 'text "$text"（換行不算）',
    );

ChatQuizQuestion get _question =>
    _catalog.findQuestion(kOnboardingQuizQuestionIds.first)!;

const _quizTitle = OnboardingQuizTeaserPage.title;

/// 第 1 頁的主標（有大圖時斷成兩行、緊湊版一行，都掛同一個 key）。
final _intentTitle = find.byKey(const ValueKey('onboarding-intent-title'));

Future<Map<String, Object?>> _storedHandoff() async {
  final prefs = await SharedPreferences.getInstance();
  final raw = prefs.getString(OnboardingService.pendingHandoffKey);
  expect(raw, isNotNull, reason: '應該寫了交接暫存');
  return (jsonDecode(raw!) as Map).cast<String, Object?>();
}

void main() {
  setUpAll(() async {
    _catalog = await loadProductionChatQuizCatalog();
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await OnboardingService.reset();
  });

  group('頁面結構', () {
    testWidgets('第 1 頁：左上字標、主標兩行、Sydney 招手在右、三條路徑、頁尾一句、右上我有帳號；沒有頁數點、上一頁與底部按鈕',
        (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);

      expect(find.byKey(const ValueKey('onboarding-wordmark')), findsOneWidget);
      expect(find.text('VibeSync'), findsOneWidget);
      expect(find.text('今天想從\n哪裡開始？'), findsOneWidget);
      expect(
        tester.widget<Text>(_intentTitle).semanticsLabel,
        OnboardingIntentPage.title,
      );
      expect(
        find.byWidgetPredicate(
          (widget) =>
              widget is Text &&
              widget.semanticsLabel == '我是 Sydney，你的 AI 戀愛教練。',
        ),
        findsOneWidget,
      );
      expect(
        tester
            .widget<OnboardingSydneyHero>(find.byType(OnboardingSydneyHero))
            .pose,
        HomeCoachPose.greeting,
      );
      // Sydney 在主標右邊。
      expect(
        tester.getRect(find.byType(OnboardingSydneyHero)).left,
        greaterThan(tester.getRect(_intentTitle).right),
      );
      for (final option in OnboardingIntentPage.options) {
        expect(find.text(option.title), findsOneWidget);
        expect(find.text(option.subtitle), findsOneWidget);
      }
      expect(
        [for (final option in OnboardingIntentPage.options) option.subtitle],
        ['從百位 AI 夥伴中抽一位', '找出她哪句話值得接', '從對話裡找個好聊的話題'],
      );
      expect(
        find.byKey(const ValueKey('onboarding-intent-practice-collage')),
        findsOneWidget,
      );
      expect(find.text('先用範例練習，也可以跳過測驗。'), findsOneWidget);
      expect(find.text('先逛逛'), findsNothing);
      expect(find.text(OnboardingScreen.haveAccountLabel), findsOneWidget);
      expect(find.byTooltip('上一頁'), findsNothing);
      expect(find.text(OnboardingScreen.nextLabel), findsNothing);
      expect(find.text(OnboardingScreen.finishLabel), findsNothing);
      expect(find.text(OnboardingScreen.loginLabel), findsNothing);
      expect(find.byKey(const ValueKey('onboarding-page-dots')), findsNothing);
      expect(find.byKey(const ValueKey('onboarding-top-title')), findsNothing);
    });

    testWidgets('第 1 頁：「還沒有對象，想先練」排第一、卡片放大一點（2026-11-23 Eric）', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);

      expect(
        [for (final option in OnboardingIntentPage.options) option.intent],
        [
          OnboardingIntent.practice,
          OnboardingIntent.analyze,
          OnboardingIntent.opener,
        ],
      );
      final practice = tester
          .getRect(find.byKey(const ValueKey('onboarding-intent-practice')));
      final analyze = tester
          .getRect(find.byKey(const ValueKey('onboarding-intent-analyze')));
      final opener = tester
          .getRect(find.byKey(const ValueKey('onboarding-intent-opener')));
      expect(practice.bottom, lessThanOrEqualTo(analyze.top));
      expect(analyze.bottom, lessThanOrEqualTo(opener.top));
      expect(practice.height, greaterThan(analyze.height));
      // 主卡約 120 高。
      expect(practice.height, greaterThanOrEqualTo(120 - 0.01));
      expect(
        tester
            .getSize(
              find.byKey(const ValueKey('onboarding-intent-practice-collage')),
            )
            .width,
        60,
      );
    });

    testWidgets('功能介紹 6 頁與獨立隱私頁都拿掉了', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);

      for (final oldTitle in [
        '不知道怎麼回她？',
        '即時看懂她的訊號',
        '該回的時候給你 3–5 張回覆',
        '還沒有對象？先練',
        '越用越會聊',
        '不只教你回這句',
        'AI 與你的隱私',
        '你現在有正在聊的對象嗎？',
      ]) {
        expect(find.text(oldTitle), findsNothing, reason: oldTitle);
      }
    });

    testWidgets('選路徑才往下走：換頁只能按，不能滑', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);

      await tester.fling(find.byType(PageView), const Offset(-400, 0), 1000);
      await tester.pumpAndSettle();
      expect(_intentTitle, findsOneWidget);

      await chooseIntent(tester, OnboardingIntent.analyze);
      expect(find.text(_quizTitle), findsOneWidget);
      expect(find.byTooltip('上一頁'), findsOneWidget);
      expect(find.text(OnboardingScreen.skipQuizLabel), findsOneWidget);
    });

    testWidgets('上一頁回到第 1 頁，剛選的路徑標成已選', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      final semantics = tester.ensureSemantics();

      await chooseIntent(tester, OnboardingIntent.opener);
      await tester.tap(find.byTooltip('上一頁'));
      await tester.pumpAndSettle();

      expect(_intentTitle, findsOneWidget);
      expect(
        tester.getSemantics(
          find.byKey(const ValueKey('onboarding-intent-opener')),
        ),
        isSemantics(isSelected: true),
      );
      expect(
        tester.getSemantics(
          find.byKey(const ValueKey('onboarding-intent-analyze')),
        ),
        isSemantics(isSelected: false),
      );
      semantics.dispose();
    });

    testWidgets('讀屏：三條路徑都點得到，點了跟手點一樣換到第 2 頁（主審 r1 P2）', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      final semantics = tester.ensureSemantics();

      for (final option in OnboardingIntentPage.options) {
        await semanticsTap(
          tester,
          find.byKey(ValueKey('onboarding-intent-${option.intent.wire}')),
        );
        expect(
          find.text(_quizTitle),
          findsOneWidget,
          reason: option.intent.wire,
        );
        await tester.tap(find.byTooltip('上一頁'));
        await tester.pumpAndSettle();
      }
      semantics.dispose();
    });

    testWidgets('系統返回鍵：第 2 頁回第 1 頁，不離開 onboarding', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await chooseIntent(tester, OnboardingIntent.practice);

      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();

      expect(_intentTitle, findsOneWidget);
    });

    testWidgets('第 2 頁答完 5 題看結果、第 3 頁按「下一步」換頁；第 4 頁未登入按鈕是「前往登入」、右上沒有逃生字',
        (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await chooseIntent(tester, OnboardingIntent.analyze);
      await answerOnboardingQuiz(tester, _catalog);
      await tapLabel(tester, OnboardingScreen.nextLabel);
      expect(find.text(OnboardingQuestionnairePage.title), findsOneWidget);
      expect(
        find.text(OnboardingScreen.skipQuestionnaireLabel),
        findsOneWidget,
      );

      await tapLabel(tester, OnboardingScreen.nextLabel);
      expect(find.text(OnboardingScreen.loginLabel), findsOneWidget);
      expect(find.text(OnboardingScreen.finishLabel), findsNothing);
      expect(find.text(OnboardingScreen.nextLabel), findsNothing);
      expect(find.text(OnboardingScreen.skipQuestionnaireLabel), findsNothing);
      expect(find.text(OnboardingScreen.skipQuizLabel), findsNothing);
      expect(find.text(OnboardingScreen.haveAccountLabel), findsNothing);
    });

    testWidgets('第 2 頁作答前：提示緊接在選項下面、底部只放出處，沒有灰色停用鍵；答完換成橘色「下一題」',
        (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await chooseIntent(tester, OnboardingIntent.analyze);

      final bottom = find.byKey(const ValueKey('onboarding-bottom-hint'));
      expect(bottom, findsOneWidget);
      expect(
        find.descendant(
          of: bottom,
          matching: find.byKey(const ValueKey('onboarding-quiz-source')),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
            of: bottom, matching: find.text(OnboardingScreen.quizHint)),
        findsNothing,
      );
      expect(find.text(OnboardingScreen.quizScrollHint), findsNothing);
      // 提示在捲動區裡、最後一個選項正下方。
      final lastChoice = tester.getRect(find.byKey(
        ValueKey('onboarding-quiz-choice-${_question.choices.last.id}'),
      ));
      final hint = find.text(OnboardingScreen.quizHint);
      expect(hint, findsOneWidget);
      expect(
        find.descendant(
            of: find.byType(OnboardingQuizTeaserPage), matching: hint),
        findsOneWidget,
      );
      expect(
        tester.getRect(hint).top - lastChoice.bottom,
        moreOrLessEquals(OnboardingQuizTeaserPage.choiceHintGap, epsilon: 0.5),
      );
      expect(find.byKey(const ValueKey('onboarding-bottom-下一步')), findsNothing);
      expect(find.byKey(const ValueKey('onboarding-bottom-下一題')), findsNothing);

      await tapQuizChoice(tester, _question.correctChoice.id);

      expect(
          find.byKey(const ValueKey('onboarding-bottom-hint')), findsNothing);
      expect(find.text(OnboardingScreen.quizHint), findsNothing);
      final next = tester.widget<BrandPrimaryButton>(
        find.byKey(const ValueKey('onboarding-bottom-下一題')),
      );
      expect(next.onPressed, isNotNull);
    });

    testWidgets('選項掉在畫面下方：底部出處上面加「往下看選項」；捲到看得到選項就收起、出處不跳', (tester) async {
      await pumpOnboardingApp(
        tester,
        catalog: _catalog,
        size: const Size(375, 560),
      );
      await chooseIntent(tester, OnboardingIntent.analyze);

      final bottom = find.byKey(const ValueKey('onboarding-bottom-hint'));
      final source = find.byKey(const ValueKey('onboarding-quiz-source'));
      expect(
        find.descendant(
          of: bottom,
          matching: find.text(OnboardingScreen.quizScrollHint),
        ),
        findsOneWidget,
      );
      final sourceBefore = tester.getRect(source);

      await tester.drag(
        find.byType(OnboardingQuizTeaserPage),
        const Offset(0, -600),
      );
      await tester.pumpAndSettle();

      expect(find.text(OnboardingScreen.quizScrollHint), findsNothing);
      expect(tester.getRect(source), sourceBefore);
      // 捲到底：選項下面的提示露出來。
      expect(
          find.text(OnboardingScreen.quizHint).hitTestable(), findsOneWidget);
    });

    testWidgets('選項都看得到、只有下面那句提示還在畫面外：不叫人往下看；切到最後一個選項才叫', (tester) async {
      const width = 375.0;
      const tall = 1400.0;
      await pumpOnboardingApp(
        tester,
        catalog: _catalog,
        size: const Size(width, tall),
      );
      await chooseIntent(tester, OnboardingIntent.analyze);
      // 頂列和底部的高度固定：給頁面多高，畫面就要再加上這一段。
      final first = tester.getRect(find.byType(PageView));
      final chrome = tall - first.height;
      Future<void> setPageHeight(double height) async {
        await tester.binding.setSurfaceSize(Size(width, height + chrome));
        await tester.pumpAndSettle();
      }

      // 排成短畫面的收合版（量的時候和切的時候同一種排法），量最後一個選項和提示。
      await setPageHeight(OnboardingQuizTeaserPage.compactBelowHeight - 1);
      final lastChoice = find.byKey(
        ValueKey('onboarding-quiz-choice-${_question.choices.last.id}'),
      );
      final hint = find.text(OnboardingScreen.quizHint);
      final last = tester.getRect(lastChoice).bottom;
      // 畫面下緣停在最後一個選項和提示中間：選項整個露出、提示整句在畫面外。
      final cut = last + (tester.getRect(hint).top - last) / 2;
      expect(
        cut - first.top,
        lessThan(OnboardingQuizTeaserPage.compactBelowHeight),
      );

      await setPageHeight(cut - first.top);
      final viewport = tester.getRect(find.byType(PageView));
      expect(viewport.bottom, moreOrLessEquals(cut, epsilon: 0.5));
      expect(
        tester.getRect(lastChoice).bottom,
        moreOrLessEquals(last, epsilon: 0.5),
      );
      expect(tester.getRect(hint).top, greaterThan(viewport.bottom));
      expect(find.text(OnboardingScreen.quizScrollHint), findsNothing);

      // 再短一點，最後一個選項下緣被切掉：才叫人往下看。
      await setPageHeight(last - first.top - 8);
      expect(find.text(OnboardingScreen.quizScrollHint), findsOneWidget);
    });

    testWidgets('上一題有提示、這一題線索對不上（不放提示）：最後一個選項被切掉就叫人往下看，不沿用上一題的提示高度',
        (tester) async {
      const width = 375.0;
      const tall = 1400.0;
      // 正式第 1 題（有線索）接一題版本號對不上的第 2 題（線索對不上）。
      final noClue = buildTestChatQuizQuestion(
        id: kOnboardingQuizQuestionIds[1],
        revision: 0,
      );
      expect(resolveOnboardingQuizClue(noClue), isNull);
      await pumpOnboardingApp(
        tester,
        catalog: ChatQuizCatalog(
          groups: [
            buildTestChatQuizGroup(
              levels: [
                buildTestChatQuizLevel(questions: [_question, noClue]),
              ],
            ),
          ],
        ),
        size: const Size(width, tall),
      );
      await chooseIntent(tester, OnboardingIntent.analyze);
      expect(find.text(OnboardingScreen.quizHint), findsOneWidget);
      await tapQuizChoice(tester, _question.correctChoice.id);
      await tapLabel(tester, OnboardingScreen.nextQuestionLabel);

      // 第 2 題：選項下面不寫「Sydney 會把線索畫給你看」。
      final lastChoice = find.byKey(
        ValueKey('onboarding-quiz-choice-${noClue.choices.last.id}'),
      );
      expect(lastChoice, findsOneWidget);
      expect(find.text(OnboardingScreen.quizHint), findsNothing);
      expect(find.text(OnboardingScreen.quizScrollHint), findsNothing);

      final first = tester.getRect(find.byType(PageView));
      final chrome = tall - first.height;
      Future<void> setPageHeight(double height) async {
        await tester.binding.setSurfaceSize(Size(width, height + chrome));
        await tester.pumpAndSettle();
      }

      // 排成短畫面的收合版量最後一個選項，再切到它下緣被切掉 8：底下沒有提示，
      // 選項確實沒露完，要叫人往下看。
      await setPageHeight(OnboardingQuizTeaserPage.compactBelowHeight - 1);
      final last = tester.getRect(lastChoice).bottom;
      expect(
        last - first.top - 8,
        lessThan(OnboardingQuizTeaserPage.compactBelowHeight),
      );
      await setPageHeight(last - first.top - 8);
      expect(
        tester.getRect(lastChoice).bottom,
        greaterThan(tester.getRect(find.byType(PageView)).bottom),
      );
      expect(find.text(OnboardingScreen.quizScrollHint), findsOneWidget);
    });
  });

  group('三條路徑的目的地（已登入：直接種、交給首頁交接；2026-11-23 起都先去練習室）', () {
    const landing = 'practice-collection-screen guide=1';
    for (final intent in [
      OnboardingIntent.analyze,
      OnboardingIntent.opener,
      OnboardingIntent.practice,
    ]) {
      testWidgets('${intent.wire} → $landing，返回回到首頁', (tester) async {
        final app = await pumpOnboardingApp(
          tester,
          catalog: _catalog,
          signedInUid: _uid,
          withHandoffApplier: true,
        );
        await goToFinishPage(tester, intent);
        await tapLabel(tester, OnboardingScreen.finishLabel);

        expect(find.text(landing), findsOneWidget);
        final prefs = await SharedPreferences.getInstance();
        expect(prefs.getBool('onboarding_completed'), isTrue);
        // 首頁的交接推完就清掉暫存。
        expect(prefs.containsKey(OnboardingService.pendingHandoffKey), isFalse);

        // 先 go('/') 再 push：返回落在首頁，不是 onboarding。
        app.router.pop();
        await tester.pumpAndSettle();
        expect(find.text(mainShellStubText), findsOneWidget);
      });
    }

    // PR #123 Codex 主審 P2：已登入但還沒驗齡時，'/' 會先導去 /age-gate；直接 push 的
    // 目的地會被吃掉，所以改成寫暫存、交給首頁的交接，驗完齡回首頁才推。
    testWidgets('已登入：不直接 push，寫暫存（目標已種過不再帶）回首頁，交給首頁交接', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog, signedInUid: _uid);
      await goToFinishPage(tester, OnboardingIntent.opener);
      await tapLabel(tester, OnboardingScreen.finishLabel);

      expect(find.text(mainShellStubText), findsOneWidget);
      expect(find.textContaining('practice-collection-screen'), findsNothing);
      final stored = await _storedHandoff();
      expect(stored['intent'], 'opener');
      expect(stored['route'], '/practice-collection?guide=1');
      expect(stored['goals'], isEmpty);
    });

    test('路徑對應表：三條都先去練習室抽卡（2026-11-23 Eric），browse 沒有目的地', () {
      for (final intent in [
        OnboardingIntent.analyze,
        OnboardingIntent.opener,
        OnboardingIntent.practice,
      ]) {
        expect(
          OnboardingScreen.routeForIntent(intent),
          '/practice-collection?guide=1',
          reason: intent.wire,
        );
      }
      expect(OnboardingScreen.routeForIntent(OnboardingIntent.browse), isNull);
    });
  });

  group('未登入完成 onboarding（onboarding 先於登入）', () {
    testWidgets('繼續 → 寫新格式暫存（路徑、目的地、目標、答了幾題答對幾題、時間）→ 回到 /，不直接 push',
        (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await chooseIntent(tester, OnboardingIntent.analyze);
      await answerOnboardingQuiz(tester, _catalog, wrongAt: {2});
      await tapLabel(tester, OnboardingScreen.nextLabel);
      await tester
          .tap(find.byKey(const ValueKey('onboarding-goal-softInvite')));
      await tester.pumpAndSettle();
      await tapLabel(tester, OnboardingScreen.nextLabel);
      final before = DateTime.now().toUtc();
      await tapLabel(tester, OnboardingScreen.loginLabel);

      // 未登入：只回到 '/'（真實 App 會被 redirect 轉去 /login），不 push 目的地。
      expect(find.text(mainShellStubText), findsOneWidget);
      expect(find.textContaining('practice-collection-screen'), findsNothing);
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getBool('onboarding_completed'), isTrue);

      final stored = await _storedHandoff();
      expect(stored['version'], OnboardingService.pendingHandoffVersion);
      expect(stored['intent'], 'analyze');
      expect(stored['route'], '/practice-collection?guide=1');
      expect(stored['goals'], ['softInvite']);
      expect(stored['quizAnswered'], 5);
      expect(stored['quizCorrectCount'], 4);
      // 1 題版的欄位不再寫。
      expect(stored.containsKey('quizCorrect'), isFalse);
      final stashedAt = DateTime.parse(stored['stashedAt']! as String);
      expect(stashedAt.isUtc, isTrue);
      expect(
        stashedAt.difference(before).inMinutes.abs(),
        lessThan(1),
      );
      // 舊鍵不再寫。
      expect(prefs.containsKey('onboarding_pending_route'), isFalse);
      expect(prefs.containsKey('onboarding_pending_goals'), isFalse);
    });

    testWidgets('答到一半按「跳過」：暫存記答過的題（答了 2 題、答對 1 題）', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await chooseIntent(tester, OnboardingIntent.practice);
      await tapQuizChoice(tester, _question.correctChoice.id);
      await tapLabel(tester, OnboardingScreen.nextQuestionLabel);
      final second = _catalog.findQuestion(kOnboardingQuizQuestionIds[1])!;
      await tapQuizChoice(
        tester,
        second.choices.firstWhere((c) => !second.isCorrectChoice(c.id)).id,
      );
      await tapLabel(tester, OnboardingScreen.skipQuizLabel);
      await tapLabel(tester, OnboardingScreen.loginLabel);

      final stored = await _storedHandoff();
      expect(stored['intent'], 'practice');
      expect(stored['route'], '/practice-collection?guide=1');
      expect(stored['goals'], isEmpty);
      expect(stored['quizAnswered'], 2);
      expect(stored['quizCorrectCount'], 1);
    });

    testWidgets('一進第 2 頁就「跳過」：暫存是答了 0 題、答對 0 題', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await goToFinishPage(tester, OnboardingIntent.opener);
      await tapLabel(tester, OnboardingScreen.loginLabel);

      final stored = await _storedHandoff();
      expect(stored['intent'], 'opener');
      expect(stored['route'], '/practice-collection?guide=1');
      expect(stored['quizAnswered'], 0);
      expect(stored['quizCorrectCount'], 0);
    });
  });

  group('逃生出口', () {
    testWidgets('「我有帳號」：記成看過 onboarding、直接到 /login、不寫暫存、不記略過', (tester) async {
      final app = await pumpOnboardingApp(tester, catalog: _catalog);

      await tapLabel(tester, OnboardingScreen.haveAccountLabel);

      expect(find.text(loginStubText), findsOneWidget);
      expect(OnboardingService.isCompletedSync, isTrue);
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getBool('onboarding_completed'), isTrue);
      expect(prefs.containsKey(OnboardingService.pendingHandoffKey), isFalse);
      expect(app.funnel.names, isNot(contains('onboarding_skip')));
      expect(app.funnel.names, isNot(contains('onboarding_intent')));
    });

    testWidgets('「跳過」：跳過測驗與目標，直接到第 4 頁', (tester) async {
      final app = await pumpOnboardingApp(tester, catalog: _catalog);
      await goToFinishPage(tester, OnboardingIntent.analyze);

      expect(find.text(OnboardingScreen.loginLabel), findsOneWidget);
      expect(_sentence(OnboardingFinishPage.goalsLine), findsNothing);
      expect(app.funnel.names, isNot(contains('onboarding_quiz_answer')));
      // 跳頁不滑過第 3 頁：page_view 只記 0、1、3。
      expect(app.funnel.propsOf('onboarding_page_view'), [
        {'page_index': 0},
        {'page_index': 1},
        {'page_index': 3},
      ]);
      expect(app.funnel.names, isNot(contains('onboarding_skip')));
    });

    testWidgets('第 3 頁「略過」：清掉已選的目標，到第 4 頁沒有目標那一行', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await chooseIntent(tester, OnboardingIntent.analyze);
      await answerOnboardingQuiz(tester, _catalog);
      await tapLabel(tester, OnboardingScreen.nextLabel);
      await tester
          .tap(find.byKey(const ValueKey('onboarding-goal-softInvite')));
      await tester.pumpAndSettle();

      await tapLabel(tester, OnboardingScreen.skipQuestionnaireLabel);
      expect(find.text(OnboardingScreen.loginLabel), findsOneWidget);
      expect(_sentence(OnboardingFinishPage.goalsLine), findsNothing);

      await tapLabel(tester, OnboardingScreen.loginLabel);
      final stored = await _storedHandoff();
      expect(stored['goals'], isEmpty);
    });
  });

  group('漏斗事件', () {
    testWidgets('page_view 0–3：每換一頁一筆，按上一頁也記；路徑每選一次記一筆', (tester) async {
      final app = await pumpOnboardingApp(tester, catalog: _catalog);

      await chooseIntent(tester, OnboardingIntent.analyze);
      await tester.tap(find.byTooltip('上一頁'));
      await tester.pumpAndSettle();
      await chooseIntent(tester, OnboardingIntent.practice);
      await answerOnboardingQuiz(tester, _catalog);
      await tapLabel(tester, OnboardingScreen.nextLabel);
      await tapLabel(tester, OnboardingScreen.nextLabel);

      // 換題、看結果都在第 2 頁裡面，不記 page_view。
      expect(
        [
          for (final props in app.funnel.propsOf('onboarding_page_view'))
            props['page_index'],
        ],
        [0, 1, 0, 1, 2, 3],
      );
      expect(app.funnel.propsOf('onboarding_intent'), [
        {'intent': 'analyze'},
        {'intent': 'practice'},
      ]);
      // 每題第一次作答一筆，一次 onboarding 最多 5 筆。
      expect(app.funnel.propsOf('onboarding_quiz_answer'), [
        for (var i = 0; i < kOnboardingQuizQuestionIds.length; i++)
          {'correct': true},
      ]);
    });

    testWidgets('繼續時送 questionnaire_submit（目標數），不再送分流答案', (tester) async {
      final app = await pumpOnboardingApp(tester, catalog: _catalog);
      await chooseIntent(tester, OnboardingIntent.opener);
      await answerOnboardingQuiz(tester, _catalog, wrongAt: {0, 4});
      await tapLabel(tester, OnboardingScreen.nextLabel);
      await tester
          .tap(find.byKey(const ValueKey('onboarding-goal-softInvite')));
      await tester.pump();
      await tester
          .tap(find.byKey(const ValueKey('onboarding-goal-humorousReply')));
      await tester.pumpAndSettle();
      await tapLabel(tester, OnboardingScreen.nextLabel);
      await tapLabel(tester, OnboardingScreen.loginLabel);

      expect(app.funnel.propsOf('onboarding_questionnaire_submit'), [
        {'goals_count': 2},
      ]);
      expect(app.funnel.names, isNot(contains('onboarding_branch_answer')));
    });

    // 行為鎖：PageView 換頁動畫期間本來就不收點擊（Scrollable 動畫中忽略指標），
    // _selectIntent 只在第 1 頁收是第二道防線；兩者任一在，結果都要是這樣。
    testWidgets('換頁動畫期間連點第二條路徑：不多記一筆、不多跳一頁', (tester) async {
      final app = await pumpOnboardingApp(tester, catalog: _catalog);

      await tester.tap(find.byKey(const ValueKey('onboarding-intent-analyze')));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.tap(
        find.byKey(const ValueKey('onboarding-intent-practice')),
        warnIfMissed: false,
      );
      await tester.pumpAndSettle();

      expect(find.text(_quizTitle), findsOneWidget);
      expect(app.funnel.propsOf('onboarding_intent'), [
        {'intent': 'analyze'},
      ]);
    });
  });

  group('真機畫框：不用捲動就看得到（2026-11-03 改版驗收）', () {
    // 量「排不排得下」要用真字型；這台機器沒有就整組跳過（CI 會裝 Noto Sans CJK TC）。
    var fonts = false;
    setUpAll(() async => fonts = await loadOnboardingRealFonts());

    Future<OnboardingHarness?> pumpOnDevice(
      WidgetTester tester,
      OnboardingDevice device, {
      double textScale = 1,
    }) async {
      if (!fonts) {
        markTestSkipped('找不到繁中字型，跳過真機畫框量測');
        return null;
      }
      return pumpOnboardingApp(
        tester,
        catalog: _catalog,
        device: device,
        textScale: textScale,
        realFonts: true,
      );
    }

    Future<void> pickGoal(WidgetTester tester, String name) async {
      final goal = find.byKey(ValueKey('onboarding-goal-$name'));
      await tester.ensureVisible(goal);
      await tester.pumpAndSettle();
      await tester.tap(goal);
      await tester.pumpAndSettle();
    }

    for (final device in [iPhone14Frame, iPhoneSEFrame]) {
      testWidgets('${device.name} 第 1 頁：三張卡都在、Sydney 還在', (tester) async {
        if (await pumpOnDevice(tester, device) == null) return;

        for (final option in OnboardingIntentPage.options) {
          expectInsidePage(
            tester,
            find.byKey(ValueKey('onboarding-intent-${option.intent.wire}')),
            reason: option.intent.wire,
          );
        }
        expect(find.byType(OnboardingSydneyHero), findsOneWidget);
        expectInsidePage(tester, find.byType(OnboardingSydneyHero));
        expectInsidePage(
          tester,
          find.byKey(const ValueKey('onboarding-intent-footer')),
        );
        // 主標兩行在左欄、Sydney 在右邊，兩者不重疊。
        expect(find.text('今天想從\n哪裡開始？'), findsOneWidget);
        expect(
          tester.getRect(find.byType(OnboardingSydneyHero)).left,
          greaterThan(tester.getRect(_intentTitle).right),
        );
        // 自我介紹在逗號後換行，不斷在詞的中間。
        expect(find.text('我是 Sydney，\n你的 AI 戀愛教練。'), findsOneWidget);
        // 每條的標題與副標都排得進一行（真字型量）。
        for (final option in OnboardingIntentPage.options) {
          for (final text in [option.title, option.subtitle]) {
            final height = tester.getSize(find.text(text)).height;
            final style = tester.widget<Text>(find.text(text)).style!;
            expect(
              height,
              lessThan(style.fontSize! * 2),
              reason: '$text 不該換行',
            );
          }
        }
        expect(tester.takeException(), isNull);
      });

      testWidgets('${device.name} 第 2 頁每一題作答前：選項看得到的程度與底部提示', (tester) async {
        if (await pumpOnDevice(tester, device) == null) return;
        await chooseIntent(tester, OnboardingIntent.analyze);
        final page = tester.getRect(find.byType(PageView));

        for (final (index, id) in kOnboardingQuizQuestionIds.indexed) {
          final question = _catalog.findQuestion(id)!;
          final rects = [
            for (final choice in question.choices)
              tester.getRect(
                find.byKey(ValueKey('onboarding-quiz-choice-${choice.id}')),
              ),
          ];
          final reason = '第 ${index + 1} 題';
          if (device == iPhone14Frame) {
            if (index == 2) {
              // 6 句對話的紅燈題：第三個選項至少露出上緣。
              expect(rects.last.top, lessThan(page.bottom), reason: reason);
            } else {
              for (final rect in rects) {
                expect(rect.bottom, lessThanOrEqualTo(page.bottom + 0.5),
                    reason: reason);
              }
            }
          } else {
            // SE：第一個選項完整露出。
            expect(rects.first.bottom, lessThanOrEqualTo(page.bottom + 0.5),
                reason: reason);
          }
          // 還有選項看不到時，底部出處上面加「往下看選項」；都看得到就不加。
          final hidden = rects.any((rect) => rect.bottom > page.bottom + 0.5);
          expect(
            find.text(OnboardingScreen.quizScrollHint),
            hidden ? findsOneWidget : findsNothing,
            reason: reason,
          );
          // 提示緊接在最後一個選項下面。
          expect(
            tester.getRect(find.text(OnboardingScreen.quizHint)).top -
                rects.last.bottom,
            moreOrLessEquals(
              OnboardingQuizTeaserPage.choiceHintGap,
              epsilon: 0.5,
            ),
            reason: reason,
          );

          await tapQuizChoice(tester, question.correctChoice.id);
          await tapLabel(
            tester,
            index == kOnboardingQuizQuestionIds.length - 1
                ? OnboardingScreen.seeResultLabel
                : OnboardingScreen.nextQuestionLabel,
          );
        }
        expect(
          find.byKey(const ValueKey('onboarding-quiz-summary')),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull);
      });

      testWidgets('${device.name} 第 3 頁選 1 個目標：鏡像卡完整看得到', (tester) async {
        if (await pumpOnDevice(tester, device) == null) return;
        await chooseIntent(tester, OnboardingIntent.analyze);
        await answerOnboardingQuiz(tester, _catalog);
        await tapLabel(tester, OnboardingScreen.nextLabel);
        await pickGoal(tester, 'softInvite');

        expectInsidePage(
          tester,
          find.byKey(const ValueKey('onboarding-mirror-card')),
        );
        expect(tester.takeException(), isNull);
      });

      for (final intent in [
        OnboardingIntent.analyze,
        OnboardingIntent.opener,
        OnboardingIntent.practice,
      ]) {
        testWidgets(
            '${device.name} 第 4 頁 ${intent.wire}（選了 2 個目標）：隱私一行與「前往登入」都看得到',
            (tester) async {
          if (await pumpOnDevice(tester, device) == null) return;
          await chooseIntent(tester, intent);
          await answerOnboardingQuiz(tester, _catalog);
          await tapLabel(tester, OnboardingScreen.nextLabel);
          await pickGoal(tester, 'softInvite');
          await pickGoal(tester, 'humorousReply');
          await tapLabel(tester, OnboardingScreen.nextLabel);

          expect(_sentence(OnboardingFinishPage.goalsLine), findsOneWidget);
          expectInsidePage(
            tester,
            find.byKey(const ValueKey('onboarding-privacy-link')),
          );
          final screen =
              tester.view.physicalSize / tester.view.devicePixelRatio;
          expect(
            tester
                .getRect(find.byKey(const ValueKey('onboarding-bottom-前往登入')))
                .bottom,
            lessThanOrEqualTo(screen.height - device.bottom),
          );
          expect(tester.takeException(), isNull);
        });
      }

      testWidgets('${device.name} 系統字級 1.3 倍：不放大圖、在逗號處換行、每頁不 overflow',
          (tester) async {
        if (await pumpOnDevice(tester, device, textScale: 1.3) == null) {
          return;
        }

        expect(find.byType(OnboardingSydneyHero), findsNothing);
        expect(find.text('還沒有對象，\n想先練'), findsOneWidget);
        expect(find.text('她回我了，\n不知道怎麼接'), findsOneWidget);
        expect(find.text('剛配對，\n不知道怎麼開口'), findsOneWidget);
        expect(find.text('我是 Sydney，\n你的 AI 戀愛教練。'), findsOneWidget);
        // 緊湊版主標一行就放得下，不硬斷成兩行。
        expect(find.text(OnboardingIntentPage.title), findsOneWidget);
        // 三張卡（含最後一張）都完整落在換頁區裡，不用捲動（PR #123 Codex 主審 P3）。
        for (final option in OnboardingIntentPage.options) {
          expectInsidePage(
            tester,
            find.byKey(ValueKey('onboarding-intent-${option.intent.wire}')),
            reason: option.intent.wire,
          );
        }

        await chooseIntent(tester, OnboardingIntent.analyze);
        await answerOnboardingQuiz(tester, _catalog);
        await tapLabel(tester, OnboardingScreen.nextLabel);
        await pickGoal(tester, 'softInvite');
        await tapLabel(tester, OnboardingScreen.nextLabel);
        expect(find.text(OnboardingScreen.loginLabel), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  });

  testWidgets('小螢幕（375×667）每一頁都不 overflow', (tester) async {
    await pumpOnboardingApp(
      tester,
      catalog: _catalog,
      size: const Size(375, 667),
    );
    await chooseIntent(tester, OnboardingIntent.analyze);
    await answerOnboardingQuiz(tester, _catalog);
    await tapLabel(tester, OnboardingScreen.nextLabel);
    await tester.tap(find.byKey(const ValueKey('onboarding-goal-softInvite')));
    await tester.pump();
    await tester
        .tap(find.byKey(const ValueKey('onboarding-goal-humorousReply')));
    await tester.pumpAndSettle();
    // 兩個目標的鏡像卡都撐開了，還是排得下（排不下會捲動）。
    expect(
        find.byKey(const ValueKey('onboarding-mirror-card')), findsOneWidget);
    await tapLabel(tester, OnboardingScreen.nextLabel);

    expect(find.text(OnboardingScreen.loginLabel), findsOneWidget);
    expect(_sentence(OnboardingFinishPage.goalsLine), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
