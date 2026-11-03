// test/widget/features/onboarding/onboarding_quiz_teaser_page_test.dart
//
// onboarding 第 2 頁：內建聊天測驗題庫的 5 題判讀（kOnboardingQuizQuestionIds；
// 2026-11-03 改版從 1 題改成 5 題，Bruce 2026-11-02 實作報告 A4、S3）。
//   - 每題顯示情境泡泡、題目、選項；作答前不洩漏對錯，底部是一行提示、沒有按鈕。
//   - 點一個就定案：只展開選的那個選項的 feedback，加上整題 takeaway。
//   - 對錯用 isCorrectChoice 判斷，不看位置（ADR #36：正解位置是打散的）。
//   - 每題第一次作答記一筆 onboarding_quiz_answer {correct}，一次 onboarding 最多 5 筆。
//   - 答完按「下一題」，第 5 題「看結果」：答對幾題＋逐題燈號，再「下一步」到目標頁。
//   - 上一頁回第 1 頁再進來停在原本那一題或結果，答案還在、不重記。
//   - 題庫讀不到或一題都找不到：一句說明，「下一步」照樣能按。
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/learning/presentation/widgets/chat_quiz_question_card.dart'
    show kChatQuizCorrectLabel, kChatQuizIncorrectLabel, kChatQuizYourPickLabel;
import 'package:vibesync/features/onboarding/data/onboarding_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_service.dart';
import 'package:vibesync/features/onboarding/domain/onboarding_intent.dart';
import 'package:vibesync/features/onboarding/presentation/screens/onboarding_screen.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_questionnaire_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_quiz_teaser_page.dart';
import 'package:vibesync/shared/widgets/brand/brand_kit.dart';

import '../../../helpers/chat_quiz_test_content.dart';
import '../../../helpers/onboarding_test_harness.dart';

late ChatQuizCatalog _production;

ChatQuizQuestion _q(int index) =>
    _production.findQuestion(kOnboardingQuizQuestionIds[index])!;

ChatQuizChoice _wrongOf(ChatQuizQuestion question) =>
    question.choices.firstWhere((c) => !question.isCorrectChoice(c.id));

Finder _choice(String choiceId) =>
    find.byKey(ValueKey('onboarding-quiz-choice-$choiceId'));

/// 底部真的那顆按鈕（作答前的提示列底下墊的那顆看不見，不算）。
Finder _bottomButton(String label) =>
    find.byKey(ValueKey('onboarding-bottom-$label'));

BrandPrimaryButton _button(WidgetTester tester, String label) =>
    tester.widget(_bottomButton(label));

String _progress(int index) => OnboardingQuizTeaserPage.progressLabel(
      index: index,
      count: kOnboardingQuizQuestionIds.length,
      levelNumber: '1-1',
    );

/// 只有一題、正解放在第 [correctIndex] 個的小題庫（題號跟正式的第 1 題一樣）。
ChatQuizCatalog _fixtureCatalog({
  int correctIndex = 2,
  String? scenario = '她：今天上班快累死',
}) =>
    ChatQuizCatalog(
      groups: [
        buildTestChatQuizGroup(
          levels: [
            buildTestChatQuizLevel(
              questions: [
                buildTestChatQuizQuestion(
                  id: kOnboardingQuizQuestionIds.first,
                  correctIndex: correctIndex,
                  scenario: scenario,
                ),
              ],
            ),
          ],
        ),
      ],
    );

Future<OnboardingHarness> _pumpQuizPage(
  WidgetTester tester, {
  ChatQuizCatalog? catalog,
  Object? catalogError,
}) async {
  final app = await pumpOnboardingApp(
    tester,
    catalog: catalog ?? _production,
    catalogError: catalogError,
  );
  await chooseIntent(tester, OnboardingIntent.analyze);
  return app;
}

void main() {
  setUpAll(() async {
    _production = await loadProductionChatQuizCatalog();
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await OnboardingService.reset();
  });

  testWidgets('第 1 題：標題寫 5 題、進度列含出處、情境泡泡；作答前沒有解析、底部是提示', (tester) async {
    await _pumpQuizPage(tester);
    final semantics = tester.ensureSemantics();

    expect(find.text('先考你 5 題'), findsOneWidget);
    expect(find.text(OnboardingQuizTeaserPage.subtitle), findsOneWidget);
    expect(find.text('第 1 題，共 5 題 · 取自聊天測驗 1-1'), findsOneWidget);
    // 情境逐句拆成泡泡：括號裡的情境是板子上方的小字。
    expect(find.text('Tinder 配對後'), findsOneWidget);
    expect(find.text('我看你自介寫喜歡潛水，最近一次去哪'), findsOneWidget);
    expect(
      find.text('綠島！！上個月剛去 超推，那天還遇到海龜你知道多難得嗎😭 你自己有在潛嗎'),
      findsOneWidget,
    );
    // 讀屏整塊念完整的情境原文。
    expect(find.bySemanticsLabel(_q(0).scenario!), findsOneWidget);
    expect(find.text(_q(0).question), findsOneWidget);
    for (final choice in _q(0).choices) {
      expect(find.text(choice.text), findsOneWidget);
      expect(find.text(choice.feedback), findsNothing);
    }
    expect(find.text(_q(0).takeaway), findsNothing);
    expect(find.text(kChatQuizCorrectLabel), findsNothing);
    expect(find.text(OnboardingQuizTeaserPage.bridgeLine), findsNothing);
    expect(find.text(OnboardingScreen.quizHint), findsOneWidget);
    expect(_bottomButton(OnboardingScreen.nextLabel), findsNothing);
    expect(_bottomButton(OnboardingScreen.nextQuestionLabel), findsNothing);
    semantics.dispose();
  });

  testWidgets('答對：只展開選的那個的解析＋重點，標「正確 · 你的選擇」，記 correct=true，底部換成「下一題」',
      (tester) async {
    final app = await _pumpQuizPage(tester);
    final correct = _q(0).correctChoice;

    await tapQuizChoice(tester, correct.id);

    expect(find.text('答對了'), findsOneWidget);
    expect(find.text(correct.feedback), findsOneWidget);
    expect(find.text(_q(0).takeaway), findsOneWidget);
    for (final other in _q(0).choices.where((c) => c.id != correct.id)) {
      expect(find.text(other.feedback), findsNothing, reason: other.id);
    }
    expect(find.text(kChatQuizCorrectLabel), findsOneWidget);
    expect(find.text(kChatQuizYourPickLabel), findsOneWidget);
    expect(find.text(kChatQuizIncorrectLabel), findsNothing);
    // 接回產品那一句留到結果頁。
    expect(find.text(OnboardingQuizTeaserPage.bridgeLine), findsNothing);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), [
      {'correct': true},
    ]);
    expect(find.text(OnboardingScreen.quizHint), findsNothing);
    expect(
      _button(tester, OnboardingScreen.nextQuestionLabel).onPressed,
      isNotNull,
    );
  });

  testWidgets('答錯：顯示選的那個的 feedback、整題重點；正解標「正確」，記 correct=false',
      (tester) async {
    final app = await _pumpQuizPage(tester);
    final wrong = _wrongOf(_q(0));

    await tapQuizChoice(tester, wrong.id);

    expect(find.text('這一題再看一次'), findsOneWidget);
    expect(find.text(wrong.feedback), findsOneWidget);
    expect(find.text(_q(0).correctChoice.feedback), findsNothing);
    expect(find.text(_q(0).takeaway), findsOneWidget);
    // 正解與選錯的都有文字標籤，不只靠顏色。
    expect(find.text(kChatQuizCorrectLabel), findsOneWidget);
    expect(find.text(kChatQuizIncorrectLabel), findsOneWidget);
    expect(find.text(kChatQuizYourPickLabel), findsOneWidget);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), [
      {'correct': false},
    ]);
  });

  testWidgets('讀屏：作答前選項點得到、點了跟手點一樣定案；作答後就點不到（主審 r1 P2）', (tester) async {
    final app = await _pumpQuizPage(tester);
    final semantics = tester.ensureSemantics();

    await semanticsTap(tester, _choice(_q(0).correctChoice.id));

    expect(find.text('答對了'), findsOneWidget);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), [
      {'correct': true},
    ]);
    for (final choice in _q(0).choices) {
      expect(
        tester
            .getSemantics(_choice(choice.id))
            .getSemanticsData()
            .hasAction(SemanticsAction.tap),
        isFalse,
        reason: choice.id,
      );
    }
    semantics.dispose();
  });

  testWidgets('對錯不看位置：正解放在第 3 個也判得對，第 1 個是錯的', (tester) async {
    final catalog = _fixtureCatalog(correctIndex: 2);
    final question = catalog.findQuestion(kOnboardingQuizQuestionIds.first)!;
    final app = await _pumpQuizPage(tester, catalog: catalog);

    await tapQuizChoice(tester, question.choices.first.id);
    expect(find.text('這一題再看一次'), findsOneWidget);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), [
      {'correct': false},
    ]);
  });

  testWidgets('對錯不看位置：選第 3 個（正解）判答對', (tester) async {
    final catalog = _fixtureCatalog(correctIndex: 2);
    final question = catalog.findQuestion(kOnboardingQuizQuestionIds.first)!;
    final app = await _pumpQuizPage(tester, catalog: catalog);

    await tapQuizChoice(tester, question.choices.last.id);
    expect(find.text('答對了'), findsOneWidget);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), [
      {'correct': true},
    ]);
  });

  testWidgets('題庫只找得到 1 題：標題照實際題數寫，答完直接「看結果」', (tester) async {
    final catalog = _fixtureCatalog(correctIndex: 0);
    final question = catalog.findQuestion(kOnboardingQuizQuestionIds.first)!;
    await _pumpQuizPage(tester, catalog: catalog);

    expect(find.text('先考你 1 題'), findsOneWidget);
    await tapQuizChoice(tester, question.correctChoice.id);
    await tapLabel(tester, OnboardingScreen.seeResultLabel);
    expect(
      find.byKey(const ValueKey('onboarding-quiz-summary')),
      findsOneWidget,
    );
    expect(find.text('/ 1 題'), findsOneWidget);
  });

  testWidgets('作答一次就定案：再點別的選項不改答案、不再記事件', (tester) async {
    final app = await _pumpQuizPage(tester);
    final correct = _q(0).correctChoice;
    final wrong = _wrongOf(_q(0));

    await tapQuizChoice(tester, correct.id);
    await tester.tap(_choice(wrong.id), warnIfMissed: false);
    await tester.pumpAndSettle();

    expect(find.text('答對了'), findsOneWidget);
    expect(find.text(wrong.feedback), findsNothing);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(1));
  });

  testWidgets('換題動畫還沒結束就連點舊「下一題」的位置：不多跳一題（主審 r1 P2）', (tester) async {
    final app = await _pumpQuizPage(tester);
    await tapQuizChoice(tester, _q(0).correctChoice.id);
    final next = _bottomButton(OnboardingScreen.nextQuestionLabel);
    final rect = tester.getRect(next);

    await tester.tap(next);
    // 舊按鈕還在淡出（AppMotion.enter 200ms）：點提示文字以外、舊按鈕還蓋著的地方。
    await tester.pump(const Duration(milliseconds: 50));
    await tester.tapAt(Offset(rect.left + 16, rect.center.dy));
    await tester.pumpAndSettle();

    expect(find.text(_progress(1)), findsOneWidget);
    expect(find.text(OnboardingScreen.quizHint), findsOneWidget);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(1));
  });

  testWidgets('舊「下一題」的動作被再叫一次也不換題：只從按下時那一題往下走一步', (tester) async {
    await _pumpQuizPage(tester);
    await tapQuizChoice(tester, _q(0).correctChoice.id);
    final stale =
        _button(tester, OnboardingScreen.nextQuestionLabel).onPressed!;

    stale();
    await tester.pumpAndSettle();
    expect(find.text(_progress(1)), findsOneWidget);

    stale();
    await tester.pumpAndSettle();
    expect(find.text(_progress(1)), findsOneWidget);
    expect(find.text(OnboardingScreen.quizHint), findsOneWidget);
  });

  testWidgets('「下一題」換到第 2 題：進度列與題目跟著換，從頂端開始，底部回到提示', (tester) async {
    await _pumpQuizPage(tester);
    await tapQuizChoice(tester, _q(0).correctChoice.id);

    await tapLabel(tester, OnboardingScreen.nextQuestionLabel);

    expect(find.text(_progress(1)), findsOneWidget);
    expect(find.text('就逛街吧哈哈'), findsOneWidget);
    expect(find.text('Tinder 配對後'), findsNothing);
    expect(find.text('答對了'), findsNothing);
    expect(find.text(OnboardingScreen.quizHint), findsOneWidget);
    final scrollable = tester.state<ScrollableState>(
      find.descendant(
        of: find.byType(OnboardingQuizTeaserPage),
        matching: find.byType(Scrollable),
      ),
    );
    expect(scrollable.position.pixels, 0);
  });

  testWidgets('5 題答完「看結果」：答對幾題＋逐題燈號與對錯，接回產品那一句；「下一步」到目標頁', (tester) async {
    final app = await _pumpQuizPage(tester);

    await answerOnboardingQuiz(tester, _production, wrongAt: {1});

    expect(
      find.byKey(const ValueKey('onboarding-quiz-summary')),
      findsOneWidget,
    );
    expect(find.text('5 題都答完了'), findsOneWidget);
    expect(
      tester
          .widget<Text>(find.byKey(const ValueKey('onboarding-quiz-score')))
          .data,
      '4',
    );
    expect(find.text('/ 5 題'), findsOneWidget);
    for (final (index, light) in [
      (0, '🟢 綠燈'),
      (1, '🟡 黃燈'),
      (2, '🔴 紅燈'),
      (3, '🟢 綠燈'),
      (4, '🟡 黃燈'),
    ]) {
      final row = find.byKey(
        ValueKey(
          'onboarding-quiz-summary-${kOnboardingQuizQuestionIds[index]}',
        ),
      );
      expect(
        find.descendant(of: row, matching: find.text(light)),
        findsOneWidget,
        reason: '第 ${index + 1} 題',
      );
      expect(
        find.descendant(
          of: row,
          matching: find.text(index == 1 ? '答錯' : '答對'),
        ),
        findsOneWidget,
        reason: '第 ${index + 1} 題',
      );
    }
    expect(find.text(OnboardingQuizTeaserPage.bridgeLine), findsOneWidget);
    // 每題第一次作答各一筆，一共 5 筆。
    expect(app.funnel.propsOf('onboarding_quiz_answer'), [
      {'correct': true},
      {'correct': false},
      {'correct': true},
      {'correct': true},
      {'correct': true},
    ]);

    await tapLabel(tester, OnboardingScreen.nextLabel);
    expect(find.text(OnboardingQuestionnairePage.title), findsOneWidget);
  });

  testWidgets('結果頁比畫面短也貼頂：標題列跟答題時在同一個位置', (tester) async {
    await _pumpQuizPage(tester);
    final atQuestion = tester.getTopLeft(find.text('先考你 5 題'));

    await answerOnboardingQuiz(tester, _production);

    expect(tester.getTopLeft(find.text('先考你 5 題')), atQuestion);
  });

  testWidgets('上一頁回第 1 頁再進來：停在原本那一題，答案還在、不重記', (tester) async {
    final app = await _pumpQuizPage(tester);
    await tapQuizChoice(tester, _q(0).correctChoice.id);
    await tapLabel(tester, OnboardingScreen.nextQuestionLabel);
    await tapQuizChoice(tester, _wrongOf(_q(1)).id);

    await tester.tap(find.byTooltip('上一頁'));
    await tester.pumpAndSettle();
    await chooseIntent(tester, OnboardingIntent.analyze);

    expect(find.text(_progress(1)), findsOneWidget);
    expect(find.text('這一題再看一次'), findsOneWidget);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(2));
  });

  testWidgets('看完結果回上一頁再進來：還是結果頁，不重記', (tester) async {
    final app = await _pumpQuizPage(tester);
    await answerOnboardingQuiz(tester, _production);

    await tester.tap(find.byTooltip('上一頁'));
    await tester.pumpAndSettle();
    await chooseIntent(tester, OnboardingIntent.analyze);

    expect(
      find.byKey(const ValueKey('onboarding-quiz-summary')),
      findsOneWidget,
    );
    expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(5));
  });

  testWidgets('答到一半按「直接開始」：到第 4 頁，只記答過的題', (tester) async {
    final app = await _pumpQuizPage(tester);
    await tapQuizChoice(tester, _q(0).correctChoice.id);
    await tapLabel(tester, OnboardingScreen.nextQuestionLabel);

    await tapLabel(tester, OnboardingScreen.skipQuizLabel);

    expect(find.text(OnboardingScreen.finishLabel), findsOneWidget);
    expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(1));
  });

  testWidgets('題庫讀不到：一句說明，「下一步」照樣能按', (tester) async {
    await _pumpQuizPage(
      tester,
      catalogError: StateError('題庫壞了'),
    );

    expect(find.text(OnboardingQuizTeaserPage.unavailableText), findsOneWidget);
    expect(find.byKey(const ValueKey('onboarding-quiz-card')), findsNothing);
    expect(_button(tester, OnboardingScreen.nextLabel).onPressed, isNotNull);
    await tapLabel(tester, OnboardingScreen.nextLabel);
    expect(find.text(OnboardingQuestionnairePage.title), findsOneWidget);
  });

  testWidgets('題庫裡一題都找不到：一樣顯示說明、不擋路', (tester) async {
    await _pumpQuizPage(tester, catalog: buildTestChatQuizCatalog());

    expect(find.text(OnboardingQuizTeaserPage.unavailableText), findsOneWidget);
    expect(_button(tester, OnboardingScreen.nextLabel).onPressed, isNotNull);
  });

  testWidgets('情境拆不出對話（格式不同）：同一塊板子照舊顯示整段字', (tester) async {
    await _pumpQuizPage(
      tester,
      catalog: _fixtureCatalog(scenario: '朋友介紹認識，第一次私訊'),
    );

    expect(find.text('朋友介紹認識，第一次私訊'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('onboarding-quiz-transcript')),
      findsOneWidget,
    );
  });

  testWidgets('短畫面（這一頁不到 560 高）：標題列縮成一行，不顯示副標', (tester) async {
    await pumpOnboardingApp(
      tester,
      catalog: _production,
      device: iPhoneSEFrame,
    );
    await chooseIntent(tester, OnboardingIntent.analyze);

    expect(find.text('先考你 5 題'), findsOneWidget);
    expect(find.text(OnboardingQuizTeaserPage.subtitle), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
