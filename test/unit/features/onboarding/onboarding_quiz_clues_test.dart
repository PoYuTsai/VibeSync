// test/unit/features/onboarding/onboarding_quiz_clues_test.dart
//
// onboarding v2.1 第 2 頁的線索資料（onboarding_quiz_clues.dart）：
//   - 跟真的題庫核對：五題都要對得上（題號、版本、正解、燈號、行次、說話者、唯一原句）。
//     題庫改了這裡會擋下來，提醒一併核對線索表。
//   - 任何一項對不上就回 null，畫面退回原題與原解析：版本變了、正解換了、原句不唯一、
//     說話者不對、行次超出、對話拆不開、選項拆不出燈號。
//   - 選項「——」拆燈號與理由、判斷那一句的寫法、同一行畫線位置的計算。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_result.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_quiz.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_quiz_clues.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_visuals.dart';

import '../../../helpers/chat_quiz_test_content.dart';

/// 換掉正式題目的某幾個欄位（其餘照原樣）。
ChatQuizQuestion _variant(
  ChatQuizQuestion original, {
  int? revision,
  String? scenario,
  List<ChatQuizChoice>? choices,
}) =>
    ChatQuizSignalReadQuestion(
      id: original.id,
      revision: revision ?? original.revision,
      scenario: scenario ?? original.scenario,
      question: original.question,
      choices: choices ?? original.choices,
      takeaway: original.takeaway,
      source: original.source,
    );

ChatQuizChoice _choice(
  ChatQuizChoice original, {
  String? text,
  bool? isCorrect,
}) =>
    ChatQuizChoice(
      id: original.id,
      text: text ?? original.text,
      isCorrect: isCorrect ?? original.isCorrect,
      feedback: original.feedback,
    );

void main() {
  late ChatQuizCatalog catalog;

  setUpAll(() async {
    catalog = await loadProductionChatQuizCatalog();
  });

  ChatQuizQuestion q(String id) => catalog.findQuestion(id)!;

  test('線索表只收 onboarding 的五題，題號跟 kOnboardingQuizQuestionIds 一致', () {
    expect(kOnboardingQuizClues.keys.toList(), kOnboardingQuizQuestionIds);
    for (final MapEntry(key: id, value: clue) in kOnboardingQuizClues.entries) {
      expect(clue.questionId, id);
      expect(clue.marks, isNotEmpty, reason: id);
      expect(clue.shortExplanation, isNotEmpty, reason: id);
    }
  });

  group('跟真的題庫核對（題庫改了這裡會擋下來）', () {
    final expected = <String,
        ({GuideV3Light light, Map<int, List<String>> marks, String phrases})>{
      'q-1-1-01': (
        light: GuideV3Light.green,
        marks: {
          1: ['還遇到海龜', '你自己有在潛嗎'],
        },
        phrases: '「還遇到海龜」「你自己有在潛嗎」',
      ),
      'q-1-1-02': (
        light: GuideV3Light.yellow,
        marks: {
          1: ['就逛街吧哈哈'],
        },
        phrases: '「就逛街吧哈哈」',
      ),
      'q-1-1-05': (
        light: GuideV3Light.red,
        marks: {
          1: ['喔'],
          3: ['哈哈'],
          5: ['（已讀，沒有回）'],
        },
        phrases: '「喔」「哈哈」「（已讀，沒有回）」',
      ),
      'q-1-1-08': (
        light: GuideV3Light.green,
        marks: {
          1: ['你那隻貓是自己養的還是撿的'],
        },
        phrases: '「你那隻貓是自己養的還是撿的」',
      ),
      'q-1-1-11': (
        light: GuideV3Light.yellow,
        marks: {
          1: ['對啊哈哈哈'],
        },
        phrases: '「對啊哈哈哈」',
      ),
    };
    for (final MapEntry(key: id, value: want) in expected.entries) {
      test('$id：對得上，畫線落在核對表的行次與說話者', () {
        final question = q(id);
        final resolved = resolveOnboardingQuizClue(question);
        expect(resolved, isNotNull, reason: '$id 要對得上線索表');
        expect(resolved!.correctLight, want.light);
        expect(resolved.highlights, want.marks);
        expect(resolved.quotedPhrases, want.phrases);
        // 畫線的都是她說的話。
        for (final line in resolved.highlights.keys) {
          expect(resolved.lines[line].isMe, isFalse,
              reason: '$id 第 ${line + 1} 行');
        }
        // 每個選項都認得出燈號，三個各不相同；正解的燈號跟線索表一致。
        expect(resolved.lights.keys.toSet(), {
          for (final choice in question.choices) choice.id,
        });
        expect(resolved.lights.values.toSet(), hasLength(3));
        expect(resolved.lights[question.correctChoice.id], want.light);
      });
    }

    test('只有第 1 題有回覆示範與對話板小標', () {
      for (final id in kOnboardingQuizQuestionIds) {
        final resolved = resolveOnboardingQuizClue(q(id))!;
        if (id == 'q-1-1-01') {
          expect(resolved.boardCaption, '配對後的對話示範');
          expect(resolved.replyDemo, (
            condition: '假如你還沒潛過',
            text: '還沒欸，聽到海龜有點心動了 😂 妳那時候離牠多近啊？',
          ));
        } else {
          expect(resolved.boardCaption, isNull, reason: id);
          expect(resolved.replyDemo, isNull, reason: id);
        }
      }
    });
  });

  group('對不上就回 null（退回原題與原解析）', () {
    test('版本變了', () {
      final original = q('q-1-1-01');
      expect(
        resolveOnboardingQuizClue(
          _variant(original, revision: original.revision + 1),
        ),
        isNull,
      );
    });

    test('正解換成別的選項', () {
      final original = q('q-1-1-02');
      final swapped = [
        for (final choice in original.choices)
          _choice(choice, isCorrect: choice.id == 'q-1-1-02-a'),
      ];
      expect(
        resolveOnboardingQuizClue(_variant(original, choices: swapped)),
        isNull,
      );
    });

    test('正解的燈號跟線索表不同', () {
      final original = q('q-1-1-01');
      final relabeled = [
        for (final choice in original.choices)
          switch (choice.id) {
            'q-1-1-01-a' => _choice(choice, text: '🟡 黃燈——她給了你沒問的，還反問你'),
            'q-1-1-01-b' => _choice(choice, text: '🟢 綠燈——她有回答，但這只是基本的禮貌'),
            _ => choice,
          },
      ];
      expect(
        resolveOnboardingQuizClue(_variant(original, choices: relabeled)),
        isNull,
      );
    });

    test('選項拆不出燈號（沒有「——」）', () {
      final original = q('q-1-1-08');
      final plain = [
        for (final choice in original.choices)
          choice.id == 'q-1-1-08-c'
              ? _choice(choice, text: '紅燈，她在打預防針')
              : choice,
      ];
      expect(
        resolveOnboardingQuizClue(_variant(original, choices: plain)),
        isNull,
      );
    });

    test('原句在對話裡出現不只一次', () {
      final original = q('q-1-1-02');
      expect(
        resolveOnboardingQuizClue(
          _variant(original, scenario: '你：就逛街吧哈哈\n她：就逛街吧哈哈'),
        ),
        isNull,
      );
    });

    test('原句不在指定的那一行', () {
      final original = q('q-1-1-02');
      expect(
        resolveOnboardingQuizClue(
          _variant(original, scenario: '你：週末都在幹嘛\n她：都在家\n她：就逛街吧哈哈'),
        ),
        isNull,
      );
    });

    test('說話者不對（那一行變成我說的）', () {
      final original = q('q-1-1-11');
      expect(
        resolveOnboardingQuizClue(
          _variant(original, scenario: '她：所以你是那種會把行程表排到分鐘的人\n你：對啊哈哈哈'),
        ),
        isNull,
      );
    });

    test('行次超出（對話變短）', () {
      final original = q('q-1-1-05');
      expect(
        resolveOnboardingQuizClue(
          _variant(original, scenario: '你：那家店我上次去排超久\n她：喔'),
        ),
        isNull,
      );
    });

    test('對話拆不開', () {
      final original = q('q-1-1-08');
      expect(
        resolveOnboardingQuizClue(
          _variant(original, scenario: '朋友介紹認識，第一次私訊'),
        ),
        isNull,
      );
    });

    test('線索表沒有的題', () {
      expect(
        resolveOnboardingQuizClue(buildTestChatQuizQuestion(id: 'q-9-9-99')),
        isNull,
      );
    });
  });

  group('選項拆燈號與理由', () {
    test('「🟢 綠燈——理由」拆成燈號＋理由', () {
      expect(
        splitOnboardingChoice('🟢 綠燈——她給了你沒問的，還反問你'),
        (light: GuideV3Light.green, reason: '她給了你沒問的，還反問你'),
      );
      expect(
        splitOnboardingChoice('🔴 紅燈——越回越短，最後不回了'),
        (light: GuideV3Light.red, reason: '越回越短，最後不回了'),
      );
    });

    test('拆不出來回 null：沒有「——」、認不出燈、兩種燈、理由是空的', () {
      for (final text in [
        '選項 1',
        '🟢 綠燈，她給了你沒問的',
        '她給了你沒問的——還反問你',
        '綠燈黃燈——都有可能',
        '🟢 綠燈——',
        '——綠燈',
      ]) {
        expect(splitOnboardingChoice(text), isNull, reason: text);
      }
    });
  });

  test('判斷那一句照實際作答寫', () {
    expect(
      onboardingQuizVerdict(
        picked: GuideV3Light.green,
        correct: GuideV3Light.green,
      ),
      '答對了，這是綠燈',
    );
    expect(
      onboardingQuizVerdict(
        picked: GuideV3Light.yellow,
        correct: GuideV3Light.green,
      ),
      '你選了黃燈，這題是綠燈。',
    );
  });

  group('畫線位置', () {
    test('照先後排好；找不到、空字串、重疊回 null', () {
      expect(
        onboardingHighlightRanges('那天還遇到海龜你知道多難得嗎😭 你自己有在潛嗎', [
          '你自己有在潛嗎',
          '還遇到海龜',
        ]),
        [(start: 2, end: 7), (start: 17, end: 24)],
      );
      expect(onboardingHighlightRanges('就逛街吧哈哈', ['看電影']), isNull);
      expect(onboardingHighlightRanges('就逛街吧哈哈', ['']), isNull);
      expect(onboardingHighlightRanges('就逛街吧哈哈', ['逛街吧', '吧哈']), isNull);
    });
  });
}
