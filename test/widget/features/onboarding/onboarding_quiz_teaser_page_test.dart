// test/widget/features/onboarding/onboarding_quiz_teaser_page_test.dart
//
// onboarding 第 2 頁（v2.1 規格 02–04）：內建聊天測驗題庫的 5 題判讀
// （kOnboardingQuizQuestionIds）。
//   - 02：頂列「第 N 題，共 M 題」＋「跳過」；標題列「跟 Sydney 練接話」；選項排成燈色、
//     燈號、理由三列，讀屏念完整原文；作答前不畫線索、不洩漏正解，底部是提示＋出處。
//   - 03：先看判斷、畫線的原句與短解（第 1 題有回覆示範），按「看完整解析」才展開原選擇、
//     正解、該選項的 feedback 與整題 takeaway；不能改答。線索資料對不上題庫就退回原題與
//     原解析。
//   - 對錯用 isCorrectChoice 判斷，不看位置（ADR #36：正解位置是打散的）。
//   - 每題第一次作答記一筆 onboarding_quiz_answer {correct}，一次 onboarding 最多 5 筆。
//   - 04：答對幾題＋逐題（題號、燈號、對錯），一張複習卡預設最先答錯的一題，點別題在原位
//     換卡、不重算；「下一步」到目標頁。
//   - 上一頁回第 1 頁再進來停在原本那一題或結果，答案還在、不重記。
//   - 題庫讀不到或一題都找不到：一句說明，「下一步」照樣能按。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/core/services/funnel_tracker.dart';
import 'package:vibesync/features/learning/data/providers/chat_quiz_providers.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/learning/presentation/widgets/chat_quiz_question_card.dart'
    show kChatQuizCorrectLabel, kChatQuizIncorrectLabel, kChatQuizYourPickLabel;
import 'package:vibesync/features/onboarding/data/onboarding_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_service.dart';
import 'package:vibesync/features/onboarding/domain/onboarding_intent.dart';
import 'package:vibesync/features/onboarding/presentation/screens/onboarding_screen.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_questionnaire_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_quiz_clues.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_quiz_teaser_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_visuals.dart';
import 'package:vibesync/features/user_profile/data/providers/user_profile_providers.dart';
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

final _transcript = find.byKey(const ValueKey('onboarding-quiz-transcript'));
final _verdict = find.byKey(const ValueKey('onboarding-quiz-verdict'));
final _shortExplanation =
    find.byKey(const ValueKey('onboarding-quiz-short-explanation'));
final _replyDemo = find.byKey(const ValueKey('onboarding-quiz-reply-demo'));
final _toggle =
    find.byKey(const ValueKey('onboarding-quiz-full-explanation-toggle'));
final _fullExplanation =
    find.byKey(const ValueKey('onboarding-quiz-full-explanation'));
final _summary = find.byKey(const ValueKey('onboarding-quiz-summary'));
final _reviewTitle = find.byKey(const ValueKey('onboarding-quiz-review-title'));
final _reviewPhrase =
    find.byKey(const ValueKey('onboarding-quiz-review-phrase'));
final _reviewBody = find.byKey(const ValueKey('onboarding-quiz-review-body'));
final _topTitle = find.byKey(const ValueKey('onboarding-top-title'));
final _source = find.byKey(const ValueKey('onboarding-quiz-source'));

/// 底部真的那顆按鈕（作答前的提示列底下墊的那顆看不見，不算）。
Finder _bottomButton(String label) =>
    find.byKey(ValueKey('onboarding-bottom-$label'));

BrandPrimaryButton _button(WidgetTester tester, String label) =>
    tester.widget(_bottomButton(label));

String _topTitleText(WidgetTester tester) =>
    tester.widget<Text>(_topTitle).data!;

String _textOf(WidgetTester tester, Finder finder) =>
    tester.widget<Text>(finder).data!;

/// [_textOf] 拿掉換行：只比字，不比排版（複習卡的短解一行排不下時會在句號後換行）。
String _plainTextOf(WidgetTester tester, Finder finder) =>
    _textOf(tester, finder).replaceAll('\n', '');

/// 對話板裡每一顆泡泡（照順序）的字與畫線的原句。板子上方的小標不算。
List<({String text, List<String> marks})> _bubbles(WidgetTester tester) {
  final out = <({String text, List<String> marks})>[];
  for (final rich in tester.widgetList<RichText>(
    find.descendant(of: _transcript, matching: find.byType(RichText)),
  )) {
    final marks = <String>[];
    rich.text.visitChildren((span) {
      if (span is TextSpan &&
          span.text != null &&
          span.style == OnboardingTranscriptBoard.highlightStyle) {
        marks.add(span.text!);
      }
      return true;
    });
    out.add((text: rich.text.toPlainText(), marks: marks));
  }
  return out;
}

List<String> _allMarks(WidgetTester tester) => [
      for (final bubble in _bubbles(tester)) ...bubble.marks,
    ];

/// 只有一題、正解放在第 [correctIndex] 個的小題庫（題號跟正式的第 1 題一樣，但版本與
/// 內容都不同：線索資料對不上，畫面退回原題與原解析）。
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

/// 正式第 1 題換掉版本號：題庫改版後線索資料就不用。
ChatQuizCatalog _bumpedRevisionCatalog() {
  final original = _q(0);
  return ChatQuizCatalog(
    groups: [
      buildTestChatQuizGroup(
        levels: [
          buildTestChatQuizLevel(
            questions: [
              ChatQuizSignalReadQuestion(
                id: original.id,
                revision: original.revision + 1,
                scenario: original.scenario,
                question: original.question,
                choices: original.choices,
                takeaway: original.takeaway,
                source: original.source,
              ),
            ],
          ),
        ],
      ),
    ],
  );
}

Future<OnboardingHarness> _pumpQuizPage(
  WidgetTester tester, {
  ChatQuizCatalog? catalog,
  Object? catalogError,
  OnboardingDevice? device,
}) async {
  final app = await pumpOnboardingApp(
    tester,
    catalog: catalog ?? _production,
    catalogError: catalogError,
    device: device,
  );
  await chooseIntent(tester, OnboardingIntent.analyze);
  return app;
}

Future<void> _next(WidgetTester tester) =>
    tapLabel(tester, OnboardingScreen.nextQuestionLabel);

void main() {
  setUpAll(() async {
    _production = await loadProductionChatQuizCatalog();
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await OnboardingService.reset();
  });

  group('02 作答前', () {
    testWidgets('頂列題數＋跳過、標題列、第 1 題小標、三列燈號；不畫線、不洩漏正解，底部提示＋出處', (tester) async {
      await _pumpQuizPage(tester);
      final semantics = tester.ensureSemantics();

      expect(_topTitleText(tester), '第 1 題，共 5 題');
      expect(find.text(OnboardingScreen.skipQuizLabel), findsOneWidget);
      expect(find.text(OnboardingQuizTeaserPage.title), findsOneWidget);
      expect(find.text(OnboardingQuizTeaserPage.subtitle), findsOneWidget);
      // 只留頂列一組題數：舊的進度列、進度條都拿掉。
      expect(
          find.byKey(const ValueKey('onboarding-quiz-progress')), findsNothing);
      expect(find.textContaining('共 5 題 ·'), findsNothing);
      // 第 1 題的對話板小標換成「配對後的對話示範」，泡泡照原題。
      expect(find.text('配對後的對話示範'), findsOneWidget);
      expect(find.text('Tinder 配對後'), findsNothing);
      expect(
        [for (final bubble in _bubbles(tester)) bubble.text],
        [
          '配對後的對話示範',
          '我看你自介寫喜歡潛水，最近一次去哪',
          '綠島！！上個月剛去 超推，那天還遇到海龜你知道多難得嗎😭 你自己有在潛嗎',
        ],
      );
      // 讀屏整塊念完整的情境原文，作答前不念線索。
      expect(find.bySemanticsLabel(_q(0).scenario!), findsOneWidget);
      expect(_allMarks(tester), isEmpty);
      expect(find.text(_q(0).question), findsOneWidget);
      // 三列：燈號＋理由；讀屏念題庫完整原文、點得到。
      for (final (choice, light, reason) in [
        (_q(0).choices[0], '綠燈', '她給了你沒問的，還反問你'),
        (_q(0).choices[1], '黃燈', '她有回答，但這只是基本的禮貌'),
        (_q(0).choices[2], '紅燈', '她整段都在講自己，沒在聊你'),
      ]) {
        expect(
          find.descendant(of: _choice(choice.id), matching: find.text(light)),
          findsOneWidget,
          reason: choice.id,
        );
        expect(
          find.descendant(of: _choice(choice.id), matching: find.text(reason)),
          findsOneWidget,
          reason: choice.id,
        );
        final data = tester.getSemantics(_choice(choice.id)).getSemanticsData();
        expect(data.label, choice.text, reason: choice.id);
        expect(data.hasAction(SemanticsAction.tap), isTrue, reason: choice.id);
        expect(find.text(choice.feedback), findsNothing, reason: choice.id);
      }
      expect(find.text(_q(0).takeaway), findsNothing);
      expect(find.text(kChatQuizCorrectLabel), findsNothing);
      expect(_verdict, findsNothing);
      expect(_shortExplanation, findsNothing);
      // 底部：提示＋出處，沒有灰色停用鍵。
      expect(find.text(OnboardingScreen.quizHint), findsOneWidget);
      expect(_textOf(tester, _source), '取自聊天測驗 1-1 · 跳過會一併略過目標');
      expect(_bottomButton(OnboardingScreen.nextLabel), findsNothing);
      expect(_bottomButton(OnboardingScreen.nextQuestionLabel), findsNothing);
      semantics.dispose();
    });

    testWidgets('其餘題目不套第 1 題的小標', (tester) async {
      await _pumpQuizPage(tester);
      await tapQuizChoice(tester, _q(0).correctChoice.id);
      await _next(tester);

      expect(_topTitleText(tester), '第 2 題，共 5 題');
      expect(find.text('配對後的對話示範'), findsNothing);
      expect(
        [for (final bubble in _bubbles(tester)) bubble.text],
        ['週末都在幹嘛', '就逛街吧哈哈'],
      );
    });

    testWidgets('題目還在載入：不當成答完，頂列不寫題數、「跳過」照樣在、底部沒有出處', (tester) async {
      final pending = Completer<ChatQuizCatalog>();
      final router = onboardingStubRouter();
      addTearDown(router.dispose);
      await tester.binding.setSurfaceSize(const Size(390, 900));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            funnelTrackerProvider.overrideWithValue(RecordingFunnelTracker()),
            authUserProfileScopeProvider
                .overrideWith((ref) => Stream<String?>.value(null)),
            chatQuizCatalogProvider.overrideWith((ref) => pending.future),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();
      await chooseIntent(tester, OnboardingIntent.practice);

      expect(find.text(OnboardingQuizTeaserPage.loadingText), findsOneWidget);
      expect(_summary, findsNothing);
      expect(_topTitle, findsNothing);
      expect(find.text(OnboardingScreen.skipQuizLabel), findsOneWidget);
      expect(find.text(OnboardingScreen.quizResultTitle), findsNothing);
      expect(_source, findsNothing);
      expect(_bottomButton(OnboardingScreen.nextLabel), findsNothing);
      pending.complete(_production);
      await tester.pumpAndSettle();
      expect(_topTitleText(tester), '第 1 題，共 5 題');
    });
  });

  group('03 答完看線索', () {
    testWidgets('第 1 題答對：先看判斷、畫線的兩句、短解與回覆示範；完整解析收著，點了才展開', (tester) async {
      final app = await _pumpQuizPage(tester);
      final semantics = tester.ensureSemantics();
      final correct = _q(0).correctChoice;

      await tapQuizChoice(tester, correct.id);

      expect(find.text('答對了，這是綠燈'), findsOneWidget);
      expect(
        tester.getSemantics(_verdict),
        isSemantics(label: '答對了，這是綠燈', isLiveRegion: true),
      );
      // 對話板留在原位，她那一行畫兩段線。
      final bubbles = _bubbles(tester);
      expect(bubbles[1].marks, isEmpty);
      expect(bubbles[2].marks, ['還遇到海龜', '你自己有在潛嗎']);
      expect(
        find.bySemanticsLabel(
          '${_q(0).scenario!}\n線索：「還遇到海龜」「你自己有在潛嗎」',
        ),
        findsOneWidget,
      );
      expect(
        _textOf(tester, _shortExplanation),
        '你只問她去哪，她還聊到海龜，又問你有沒有在潛水。先回答她，再接海龜。',
      );
      expect(
        find.descendant(
          of: _replyDemo,
          matching: find.text(OnboardingQuizTeaserPage.replyDemoLabel),
        ),
        findsOneWidget,
      );
      expect(find.text('假如你還沒潛過'), findsOneWidget);
      // 排不進一行就在兩句之間換行，讀屏念原句。
      final demo = tester.widget<Text>(
        find.byKey(const ValueKey('onboarding-quiz-reply-demo-text')),
      );
      expect(demo.data, '還沒欸，聽到海龜有點心動了 😂 \n妳那時候離牠多近啊？');
      expect(demo.semanticsLabel, '還沒欸，聽到海龜有點心動了 😂 妳那時候離牠多近啊？');
      // 下半部換掉：題目與選項不見，不能改答。
      expect(find.text(_q(0).question), findsNothing);
      for (final choice in _q(0).choices) {
        expect(_choice(choice.id), findsNothing, reason: choice.id);
      }
      // 完整解析收著。
      expect(_toggle, findsOneWidget);
      expect(
        tester.getSemantics(_toggle),
        isSemantics(
          label: OnboardingQuizTeaserPage.fullExplanationLabel,
          isButton: true,
          hasExpandedState: true,
          isExpanded: false,
          hasTapAction: true,
        ),
      );
      expect(find.text(correct.feedback), findsNothing);
      expect(find.text(_q(0).takeaway), findsNothing);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), [
        {'correct': true},
      ]);
      expect(find.text(OnboardingScreen.quizHint), findsNothing);
      expect(
        _button(tester, OnboardingScreen.nextQuestionLabel).onPressed,
        isNotNull,
      );

      await tester.ensureVisible(_toggle);
      await tester.tap(_toggle);
      await tester.pumpAndSettle();

      expect(
        tester.getSemantics(_toggle),
        isSemantics(hasExpandedState: true, isExpanded: true),
      );
      for (final text in [
        OnboardingQuizTeaserPage.yourPickLabel,
        kChatQuizCorrectLabel,
        correct.text,
        correct.feedback,
        OnboardingQuizTeaserPage.takeawayLabel,
        _q(0).takeaway,
      ]) {
        expect(
          find.descendant(of: _fullExplanation, matching: find.text(text)),
          findsOneWidget,
          reason: text,
        );
      }
      // 答對時「你的選擇」就是正解，不再重複一行「正解」。
      expect(
        find.descendant(
          of: _fullExplanation,
          matching: find.text(OnboardingQuizTeaserPage.correctAnswerLabel),
        ),
        findsNothing,
      );
      for (final other in _q(0).choices.where((c) => c.id != correct.id)) {
        expect(find.text(other.feedback), findsNothing, reason: other.id);
      }
      // 開合解析不再送作答事件。
      await tester.tap(_toggle);
      await tester.pumpAndSettle();
      expect(_fullExplanation, findsNothing);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(1));
      semantics.dispose();
    });

    testWidgets('第 1 題答錯：判斷照實際作答寫「你選了黃燈，這題是綠燈。」，展開看得到原選擇、正解與兩段說明',
        (tester) async {
      final app = await _pumpQuizPage(tester);
      final picked = _q(0).findChoice('q-1-1-01-b')!;
      final correct = _q(0).correctChoice;

      await tapQuizChoice(tester, picked.id);

      expect(find.text('你選了黃燈，這題是綠燈。'), findsOneWidget);
      expect(_bubbles(tester)[2].marks, ['還遇到海龜', '你自己有在潛嗎']);
      expect(_replyDemo, findsOneWidget);
      expect(find.text(picked.feedback), findsNothing);

      await tester.ensureVisible(_toggle);
      await tester.tap(_toggle);
      await tester.pumpAndSettle();

      for (final text in [
        OnboardingQuizTeaserPage.yourPickLabel,
        kChatQuizIncorrectLabel,
        picked.text,
        OnboardingQuizTeaserPage.correctAnswerLabel,
        correct.text,
        picked.feedback,
        _q(0).takeaway,
      ]) {
        expect(
          find.descendant(of: _fullExplanation, matching: find.text(text)),
          findsOneWidget,
          reason: text,
        );
      }
      expect(find.text(correct.feedback), findsNothing);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), [
        {'correct': false},
      ]);
    });

    testWidgets('其餘四題：照核對表畫線（行次、說話者、原句）、短解；沒有合適示範的題不放示範區', (tester) async {
      await _pumpQuizPage(tester);
      await tapQuizChoice(tester, _q(0).correctChoice.id);

      final expected =
          <int, ({String verdict, Map<int, List<String>> marks, String short})>{
        1: (
          verdict: '答對了，這是黃燈',
          marks: {
            1: ['就逛街吧哈哈']
          },
          short: '她有回答，但還沒多說細節。單看「哈哈」還猜不出她的興趣。',
        ),
        2: (
          verdict: '答對了，這是紅燈',
          marks: {
            1: ['喔'],
            3: ['哈哈'],
            5: ['（已讀，沒有回）'],
          },
          short: '她回得很短，最後也沒有接邀約。先停在這裡。',
        ),
        3: (
          verdict: '答對了，這是綠燈',
          marks: {
            1: ['你那隻貓是自己養的還是撿的']
          },
          short: '她主動從限動找話題，還問了你一個問題。先聊貓就好。',
        ),
        4: (
          verdict: '答對了，這是黃燈',
          marks: {
            1: ['對啊哈哈哈']
          },
          short: '她接了玩笑，還沒多說。可以先分享自己的習慣，不必連問。',
        ),
      };
      for (final MapEntry(key: index, value: want) in expected.entries) {
        await _next(tester);
        final reason = '第 ${index + 1} 題';
        // 換題：上一題的畫線、判斷、展開都不帶過來，從頂端開始。
        expect(_allMarks(tester), isEmpty, reason: reason);
        expect(_verdict, findsNothing, reason: reason);
        expect(
          tester
              .state<ScrollableState>(
                find.descendant(
                  of: find.byType(OnboardingQuizTeaserPage),
                  matching: find.byType(Scrollable),
                ),
              )
              .position
              .pixels,
          0,
          reason: reason,
        );

        await tapQuizChoice(tester, _q(index).correctChoice.id);

        expect(find.text(want.verdict), findsOneWidget, reason: reason);
        final bubbles = _bubbles(tester);
        for (final (line, bubble) in bubbles.indexed) {
          expect(bubble.marks, want.marks[line] ?? isEmpty,
              reason: '$reason 第 ${line + 1} 行');
        }
        expect(_textOf(tester, _shortExplanation), want.short, reason: reason);
        expect(_replyDemo, findsNothing, reason: reason);
        expect(_toggle, findsOneWidget, reason: reason);
      }
    });

    testWidgets('換題清掉上一題的展開狀態', (tester) async {
      await _pumpQuizPage(tester);
      await tapQuizChoice(tester, _q(0).correctChoice.id);
      await tester.ensureVisible(_toggle);
      await tester.tap(_toggle);
      await tester.pumpAndSettle();
      expect(_fullExplanation, findsOneWidget);

      await _next(tester);
      await tapQuizChoice(tester, _q(1).correctChoice.id);

      expect(_fullExplanation, findsNothing);
      expect(find.text(_q(1).takeaway), findsNothing);
    });

    testWidgets('讀屏：作答前選項點得到、點了跟手點一樣定案；作答後選項不在、判斷會念出來（主審 r1 P2）',
        (tester) async {
      final app = await _pumpQuizPage(tester);
      final semantics = tester.ensureSemantics();

      await semanticsTap(tester, _choice(_q(0).correctChoice.id));

      expect(find.text('答對了，這是綠燈'), findsOneWidget);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), [
        {'correct': true},
      ]);
      for (final choice in _q(0).choices) {
        expect(_choice(choice.id), findsNothing, reason: choice.id);
      }
      await semanticsTap(tester, _toggle);
      expect(_fullExplanation, findsOneWidget);
      semantics.dispose();
    });

    testWidgets('作答一次就定案：再點原本選項的位置不改答案、不再記事件', (tester) async {
      final app = await _pumpQuizPage(tester);
      final correct = _q(0).correctChoice;
      final wrong = _wrongOf(_q(0));
      await tester.ensureVisible(_choice(wrong.id));
      await tester.pumpAndSettle();
      final wrongAt = tester.getCenter(_choice(wrong.id));

      await tapQuizChoice(tester, correct.id);
      await tester.tapAt(wrongAt);
      await tester.pumpAndSettle();

      expect(find.text('答對了，這是綠燈'), findsOneWidget);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(1));
    });
  });

  group('03 線索對不上：退回原題與原解析', () {
    testWidgets('題庫改版（版本號變了）：不畫線、不放短解與示範，小標回到原情境，顯示原本的選項標記與解析', (tester) async {
      final app = await _pumpQuizPage(
        tester,
        catalog: _bumpedRevisionCatalog(),
      );
      final question = _bumpedRevisionCatalog()
          .findQuestion(kOnboardingQuizQuestionIds.first)!;
      final wrong = _wrongOf(question);
      expect(resolveOnboardingQuizClue(question), isNull);
      expect(find.text('Tinder 配對後'), findsOneWidget);
      expect(find.text('配對後的對話示範'), findsNothing);

      await tapQuizChoice(tester, wrong.id);

      expect(_allMarks(tester), isEmpty);
      expect(_verdict, findsNothing);
      expect(_shortExplanation, findsNothing);
      expect(_replyDemo, findsNothing);
      expect(_toggle, findsNothing);
      expect(find.text('這一題再看一次'), findsOneWidget);
      expect(find.text(wrong.feedback), findsOneWidget);
      expect(find.text(question.takeaway), findsOneWidget);
      // 正解與選錯的都有文字標籤，不只靠顏色。
      expect(find.text(kChatQuizCorrectLabel), findsOneWidget);
      expect(find.text(kChatQuizIncorrectLabel), findsOneWidget);
      expect(find.text(kChatQuizYourPickLabel), findsOneWidget);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), [
        {'correct': false},
      ]);
    });

    testWidgets('線索對不上的題：作答前選項下面不寫「Sydney 會把線索畫給你看」，選項照樣都在', (tester) async {
      await _pumpQuizPage(tester, catalog: _bumpedRevisionCatalog());
      final question = _bumpedRevisionCatalog()
          .findQuestion(kOnboardingQuizQuestionIds.first)!;
      expect(resolveOnboardingQuizClue(question), isNull);

      expect(find.text(OnboardingQuizTeaserPage.choiceHint), findsNothing);
      for (final choice in question.choices) {
        expect(
          find.byKey(ValueKey('onboarding-quiz-choice-${choice.id}')),
          findsOneWidget,
        );
      }
    });

    testWidgets('對錯不看位置：正解放在第 3 個也判得對，第 1 個是錯的', (tester) async {
      final catalog = _fixtureCatalog(correctIndex: 2);
      final question = catalog.findQuestion(kOnboardingQuizQuestionIds.first)!;
      final app = await _pumpQuizPage(tester, catalog: catalog);
      // 選項拆不出燈號：照舊顯示整句。
      expect(find.text(question.choices.first.text), findsOneWidget);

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

    testWidgets('情境拆不出對話（格式不同）：同一塊板子照舊顯示整段字', (tester) async {
      await _pumpQuizPage(
        tester,
        catalog: _fixtureCatalog(scenario: '朋友介紹認識，第一次私訊'),
      );

      expect(find.text('朋友介紹認識，第一次私訊'), findsOneWidget);
      expect(_transcript, findsOneWidget);
    });
  });

  group('換題', () {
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

      expect(_topTitleText(tester), '第 2 題，共 5 題');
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
      expect(_topTitleText(tester), '第 2 題，共 5 題');

      stale();
      await tester.pumpAndSettle();
      expect(_topTitleText(tester), '第 2 題，共 5 題');
      expect(find.text(OnboardingScreen.quizHint), findsOneWidget);
    });

    testWidgets('題庫只找得到 1 題：題數照實際寫，答完直接「看結果」', (tester) async {
      final catalog = _fixtureCatalog(correctIndex: 0);
      final question = catalog.findQuestion(kOnboardingQuizQuestionIds.first)!;
      await _pumpQuizPage(tester, catalog: catalog);

      expect(_topTitleText(tester), '第 1 題，共 1 題');
      await tapQuizChoice(tester, question.correctChoice.id);
      await tapLabel(tester, OnboardingScreen.seeResultLabel);
      expect(_summary, findsOneWidget);
      expect(find.text('/ 1 題'), findsOneWidget);
    });
  });

  group('04 練習結果', () {
    testWidgets('答錯第 2 題：分數與逐題對錯、複習卡預設第 2 題；點別題原位換卡、不重算；「下一步」到目標頁',
        (tester) async {
      final app = await _pumpQuizPage(tester);
      final semantics = tester.ensureSemantics();

      await answerOnboardingQuiz(tester, _production, wrongAt: {1});

      expect(_summary, findsOneWidget);
      expect(_topTitleText(tester), OnboardingScreen.quizResultTitle);
      // 測驗做完了，右上不再給「跳過」。
      expect(find.text(OnboardingScreen.skipQuizLabel), findsNothing);
      expect(find.text(OnboardingQuizTeaserPage.title), findsNothing);
      expect(
          _textOf(tester, find.byKey(const ValueKey('onboarding-quiz-score'))),
          '4');
      expect(find.text('/ 5 題'), findsOneWidget);
      expect(find.bySemanticsLabel('你答對了 4 / 5 題'), findsOneWidget);
      for (final (index, light) in ['綠燈', '黃燈', '紅燈', '綠燈', '黃燈'].indexed) {
        final row = find.byKey(
          ValueKey(
            'onboarding-quiz-summary-${kOnboardingQuizQuestionIds[index]}',
          ),
        );
        final verdict = index == 1 ? '答錯' : '答對';
        final reason = '第 ${index + 1} 題';
        for (final text in ['第 ${index + 1} 題', light, verdict]) {
          expect(
            find.descendant(of: row, matching: find.text(text)),
            findsOneWidget,
            reason: '$reason $text',
          );
        }
        expect(
          find.descendant(
            of: row,
            matching: find.byIcon(index == 1 ? Icons.close : Icons.check),
          ),
          findsOneWidget,
          reason: reason,
        );
        expect(
          tester.getSemantics(row),
          isSemantics(
            label: '第 ${index + 1} 題，$light，$verdict',
            isButton: true,
            isSelected: index == 1,
            hasTapAction: true,
          ),
          reason: reason,
        );
      }
      // 只有一張複習卡，預設最先答錯的第 2 題。
      expect(
          find.byKey(const ValueKey('onboarding-quiz-review')), findsOneWidget);
      expect(_textOf(tester, _reviewTitle), '再看第 2 題');
      expect(_textOf(tester, _reviewPhrase), '「就逛街吧哈哈」');
      // 一行排不下：照 v2.1 參考圖在句號後換行，讀屏念整句。
      expect(
        _textOf(tester, _reviewBody),
        '她有回答，但還沒多說細節。\n單看「哈哈」還猜不出她的興趣。',
      );
      // 複習卡是一整個讀屏區塊（標題、原句、短解合成一段）：裡面是沒被切開的整句。
      expect(
        find.semantics.byLabel(
          RegExp(RegExp.escape('她有回答，但還沒多說細節。單看「哈哈」還猜不出她的興趣。')),
        ),
        findsOneWidget,
      );

      final third = find.byKey(
        ValueKey('onboarding-quiz-summary-${kOnboardingQuizQuestionIds[2]}'),
      );
      await tester.ensureVisible(third);
      await tester.tap(third);
      await tester.pumpAndSettle();

      expect(_textOf(tester, _reviewTitle), '再看第 3 題');
      expect(_textOf(tester, _reviewPhrase), '「喔」「哈哈」「（已讀，沒有回）」');
      expect(
        _plainTextOf(tester, _reviewBody),
        '她回得很短，最後也沒有接邀約。先停在這裡。',
      );
      expect(tester.getSemantics(third), isSemantics(isSelected: true));
      // 同一份作答：分數不變、不再送作答事件。
      expect(
          _textOf(tester, find.byKey(const ValueKey('onboarding-quiz-score'))),
          '4');
      expect(app.funnel.propsOf('onboarding_quiz_answer'), [
        {'correct': true},
        {'correct': false},
        {'correct': true},
        {'correct': true},
        {'correct': true},
      ]);

      await tapLabel(tester, OnboardingScreen.nextLabel);
      expect(find.text(OnboardingQuestionnairePage.title), findsOneWidget);
      semantics.dispose();
    });

    testWidgets('複習卡短解：畫面夠寬、整段排得下就不換行', (tester) async {
      await pumpOnboardingApp(
        tester,
        catalog: _production,
        size: const Size(900, 900),
      );
      await chooseIntent(tester, OnboardingIntent.analyze);

      await answerOnboardingQuiz(tester, _production, wrongAt: {1});

      expect(_textOf(tester, _reviewTitle), '再看第 2 題');
      expect(
        _textOf(tester, _reviewBody),
        '她有回答，但還沒多說細節。單看「哈哈」還猜不出她的興趣。',
      );
    });

    testWidgets('全對：複習卡改成「做得好，回顧一個線索」，用第一題的原句與短解', (tester) async {
      await _pumpQuizPage(tester);

      await answerOnboardingQuiz(tester, _production);

      expect(
          _textOf(tester, find.byKey(const ValueKey('onboarding-quiz-score'))),
          '5');
      expect(_textOf(tester, _reviewTitle), '做得好，回顧一個線索');
      expect(_textOf(tester, _reviewPhrase), '「還遇到海龜」「你自己有在潛嗎」');
      // 第一句自己就排不進一行：照常排滿才換，不在句號後硬換行。
      expect(
        _textOf(tester, _reviewBody),
        '你只問她去哪，她還聊到海龜，又問你有沒有在潛水。先回答她，再接海龜。',
      );
      expect(find.textContaining('再看第'), findsNothing);
    });

    testWidgets('答錯的題找不到原句（線索對不上）：卡片用這題原本的重點，不捏造原句', (tester) async {
      final catalog = _fixtureCatalog(correctIndex: 0);
      final question = catalog.findQuestion(kOnboardingQuizQuestionIds.first)!;
      await _pumpQuizPage(tester, catalog: catalog);

      await tapQuizChoice(tester, _wrongOf(question).id);
      await tapLabel(tester, OnboardingScreen.seeResultLabel);

      expect(_textOf(tester, _reviewTitle), '再看第 1 題');
      expect(_reviewPhrase, findsNothing);
      expect(_textOf(tester, _reviewBody), question.takeaway);
    });

    testWidgets('結果頁比畫面短也貼頂：從捲動區頂端開始', (tester) async {
      await _pumpQuizPage(tester);

      await answerOnboardingQuiz(tester, _production);

      final scroll = find.byKey(
        ValueKey('onboarding-quiz-scroll-${kOnboardingQuizQuestionIds.length}'),
      );
      expect(
        tester.getTopLeft(_summary).dy,
        tester.getTopLeft(scroll).dy + 8,
      );
    });
  });

  group('返回與逃生出口', () {
    testWidgets('上一頁回第 1 頁再進來：停在原本那一題，答案還在、不重記', (tester) async {
      final app = await _pumpQuizPage(tester);
      await tapQuizChoice(tester, _q(0).correctChoice.id);
      await _next(tester);
      await tapQuizChoice(tester, _wrongOf(_q(1)).id);

      await tester.tap(find.byTooltip('上一頁'));
      await tester.pumpAndSettle();
      await chooseIntent(tester, OnboardingIntent.analyze);

      expect(_topTitleText(tester), '第 2 題，共 5 題');
      expect(find.text('你選了綠燈，這題是黃燈。'), findsOneWidget);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(2));
    });

    testWidgets('看完結果回上一頁再進來：還是結果頁，不重記', (tester) async {
      final app = await _pumpQuizPage(tester);
      await answerOnboardingQuiz(tester, _production);

      await tester.tap(find.byTooltip('上一頁'));
      await tester.pumpAndSettle();
      await chooseIntent(tester, OnboardingIntent.analyze);

      expect(_summary, findsOneWidget);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(5));
    });

    testWidgets('答完一題、看線索時按「跳過」：直接到第 4 頁，只記答過的題', (tester) async {
      final app = await _pumpQuizPage(tester);
      await tapQuizChoice(tester, _q(0).correctChoice.id);
      expect(find.text(OnboardingScreen.skipQuizLabel), findsOneWidget);

      await tapLabel(tester, OnboardingScreen.skipQuizLabel);

      expect(find.text(OnboardingScreen.loginLabel), findsOneWidget);
      expect(find.text(OnboardingQuestionnairePage.title), findsNothing);
      expect(app.funnel.propsOf('onboarding_quiz_answer'), hasLength(1));
    });

    testWidgets('題庫讀不到：一句說明，「下一步」照樣能按', (tester) async {
      await _pumpQuizPage(
        tester,
        catalogError: StateError('題庫壞了'),
      );

      expect(
          find.text(OnboardingQuizTeaserPage.unavailableText), findsOneWidget);
      expect(find.byKey(const ValueKey('onboarding-quiz-card')), findsNothing);
      expect(_button(tester, OnboardingScreen.nextLabel).onPressed, isNotNull);
      await tapLabel(tester, OnboardingScreen.nextLabel);
      expect(find.text(OnboardingQuestionnairePage.title), findsOneWidget);
    });

    testWidgets('題庫裡一題都找不到：一樣顯示說明、不擋路', (tester) async {
      await _pumpQuizPage(tester, catalog: buildTestChatQuizCatalog());

      expect(
          find.text(OnboardingQuizTeaserPage.unavailableText), findsOneWidget);
      expect(_button(tester, OnboardingScreen.nextLabel).onPressed, isNotNull);
    });
  });

  testWidgets('短畫面（這一頁不到 560 高）：標題列縮成一行，不顯示副標', (tester) async {
    await _pumpQuizPage(tester, device: iPhoneSEFrame);

    expect(find.text(OnboardingQuizTeaserPage.title), findsOneWidget);
    expect(find.text(OnboardingQuizTeaserPage.subtitle), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
