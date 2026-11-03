// test/unit/features/onboarding/onboarding_quiz_question_test.dart
//
// onboarding 第 2 頁用的題目（kOnboardingQuizQuestionIds；2026-11-03 改版從 1 題改成
// 5 題，Bruce 2026-11-02 實作報告 D6）。題庫 #111 改寫過，這支釘住：每一題真的在內建
// 題庫裡、是讀燈題、在免費關 1-1、有情境、恰好一個正解、每個選項都有解析、不重複。
// 要換題、縮題只改那個清單；換到付費關或別的題型，這裡會擋下來。
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/learning/data/providers/chat_quiz_providers.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/learning/domain/models/ebook.dart';
import 'package:vibesync/features/onboarding/data/onboarding_quiz.dart';

import '../../../helpers/chat_quiz_test_content.dart';

void main() {
  late ChatQuizCatalog catalog;

  setUpAll(() async {
    catalog = await loadProductionChatQuizCatalog();
  });

  test('題號照順序釘住：免費關 1-1 的 01、02、05、08、11', () {
    expect(kOnboardingQuizQuestionIds, [
      'q-1-1-01',
      'q-1-1-02',
      'q-1-1-05',
      'q-1-1-08',
      'q-1-1-11',
    ]);
    expect(kOnboardingQuizQuestionIds.toSet(), hasLength(5), reason: '不重複');
  });

  for (final id in kOnboardingQuizQuestionIds) {
    test('$id 在內建題庫：讀燈題、免費關 1-1、有情境、恰好一個正解、每個選項都有解析', () {
      final question = catalog.findQuestion(id);
      expect(question, isNotNull, reason: '題庫裡要有 $id');
      expect(question!.type, ChatQuizQuestionType.signalRead);
      expect(question.scenario, isNotNull);
      expect(question.question, isNotEmpty);
      expect(question.takeaway, isNotEmpty);
      expect(
        question.choices.where((choice) => choice.isCorrect),
        hasLength(1),
      );
      for (final choice in question.choices) {
        expect(choice.feedback, isNotEmpty, reason: choice.id);
      }

      final level = catalog.allLevels
          .firstWhere((level) => level.findQuestion(question.id) != null);
      expect(level.id, 'quiz-level-1-1');
      expect(level.access, EbookAccess.free, reason: 'onboarding 不能露出付費關的題目');
    });
  }

  test('正解的燈號依序是綠、黃、紅、綠、黃（前三題就看過三種燈）', () {
    expect(
      [
        for (final id in kOnboardingQuizQuestionIds)
          catalog.findQuestion(id)!.correctChoice.text.split('——').first,
      ],
      ['🟢 綠燈', '🟡 黃燈', '🔴 紅燈', '🟢 綠燈', '🟡 黃燈'],
    );
  });

  test('onboardingQuizItemsProvider：照清單順序回 5 題並帶關號', () async {
    final container = ProviderContainer(
      overrides: [
        chatQuizCatalogProvider.overrideWith((ref) async => catalog),
      ],
    );
    addTearDown(container.dispose);

    final items = await container.read(onboardingQuizItemsProvider.future);
    expect(
      [for (final item in items) item.question.id],
      kOnboardingQuizQuestionIds,
    );
    expect({for (final item in items) item.levelNumber}, {'1-1'});
  });

  test('onboardingQuizItemsProvider：題庫裡沒有的題跳過，全沒有回空清單', () async {
    final partial = ChatQuizCatalog(
      groups: [
        buildTestChatQuizGroup(
          levels: [
            buildTestChatQuizLevel(
              questions: [
                buildTestChatQuizQuestion(id: 'q-1-1-05'),
                buildTestChatQuizQuestion(id: 'q-1-1-01'),
              ],
            ),
          ],
        ),
      ],
    );
    for (final (catalog, expected) in [
      (partial, ['q-1-1-01', 'q-1-1-05']),
      (buildTestChatQuizCatalog(), <String>[]),
    ]) {
      final container = ProviderContainer(
        overrides: [
          chatQuizCatalogProvider.overrideWith((ref) async => catalog),
        ],
      );
      addTearDown(container.dispose);
      final items = await container.read(onboardingQuizItemsProvider.future);
      expect([for (final item in items) item.question.id], expected);
    }
  });
}
