// lib/features/onboarding/data/onboarding_quiz.dart
//
// onboarding 轉換第 12 步：第 2 頁「先考你幾題」用的題目，從內建聊天測驗題庫
// 拿（chatQuizCatalogProvider 讀 bundled JSON，不連網、零 AI 費用）。
// 2026-11-03 改版（Bruce 2026-11-02 實作報告 A4、D6）：從 1 題改成 5 題。
// 不記作答進度：還沒登入，測驗進度本來就只存在登入帳號底下。
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../learning/data/providers/chat_quiz_providers.dart';
import '../../learning/domain/models/chat_quiz.dart';

/// 第 2 頁依序出的題號：全是免費關 1-1 的讀燈題、情境都是「你：／她：」對話格式，
/// 燈號依序是綠、黃、紅、綠、黃（前三題就看過三種燈）。之後換題、縮成 3 題都只改
/// 這一處；換的題要在免費關、是讀燈題（`onboarding_quiz_question_test.dart` 會擋）。
const kOnboardingQuizQuestionIds = <String>[
  'q-1-1-01',
  'q-1-1-02',
  'q-1-1-05',
  'q-1-1-08',
  'q-1-1-11',
];

/// 第 2 頁的一題，連同它所在的關號（畫面上寫「取自聊天測驗 1-1」）。
class OnboardingQuizItem {
  const OnboardingQuizItem({
    required this.question,
    required this.levelNumber,
  });

  final ChatQuizQuestion question;
  final String levelNumber;
}

/// 照 [kOnboardingQuizQuestionIds] 的順序從內建題庫找題；題庫裡沒有的題跳過，
/// 一題都沒有回空清單。題庫讀不到是 AsyncError。沒有題或讀不到，第 2 頁都改顯示
/// 一句說明，「下一步」照樣能按。
final onboardingQuizItemsProvider =
    FutureProvider<List<OnboardingQuizItem>>((ref) async {
  final catalog = await ref.watch(chatQuizCatalogProvider.future);
  final items = <OnboardingQuizItem>[];
  for (final id in kOnboardingQuizQuestionIds) {
    for (final level in catalog.allLevels) {
      final question = level.findQuestion(id);
      if (question != null) {
        items.add(
          OnboardingQuizItem(question: question, levelNumber: level.number),
        );
        break;
      }
    }
  }
  return items;
});
