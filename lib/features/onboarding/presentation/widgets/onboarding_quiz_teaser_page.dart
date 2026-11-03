// lib/features/onboarding/presentation/widgets/onboarding_quiz_teaser_page.dart
//
// onboarding 轉換第 12 步第 2 頁：先讓他親手做判讀（內建聊天測驗題庫，題號見
// kOnboardingQuizQuestionIds），零 AI 費用。
// 2026-11-03 改版（Bruce 2026-11-02 實作報告 A1、A4、S3）：
//   - 標題列帶 Sydney 頭像，像她在出題；情境改成跟對話分析同一套的對話板與泡泡；拿掉
//     外層卡片，少一層框。作答前底部的提示列在 OnboardingScreen。
//   - 從 1 題改成 5 題：進度列「第 N 題，共 5 題 · 取自聊天測驗 1-1」＋5 段進度條；答完按
//     底部「下一題」換題（新題淡入、從頂端開始），第 5 題答完「看結果」：答對幾題＋逐題
//     燈號，最後接回產品那一句。
//   - 短畫面（這一頁不到 [compactBelowHeight] 高）收合：標題列縮成一行、泡泡與選項的上下
//     內距變小。
// 每一題的規則不變：
//   - 點一個就定案，接著只展開「他選的那個」的解析＋整題重點。
//   - 對錯一律用 ChatQuizQuestion.isCorrectChoice 判斷，不看位置（ADR #36：正確
//     答案的位置是打散的）。
//   - 對錯除了顏色一定有文字標籤（同聊天測驗的規矩，色盲讀得出來）。
//   - 題庫讀不到或一題都找不到：只顯示一句說明，OnboardingScreen 的「下一步」照樣能按。
// Controlled widget：第幾題、每題選了哪個存在 OnboardingScreen，本頁只負責畫與回報。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/coach_head_avatar.dart';
import '../../../../shared/widgets/pressable_scale.dart';
import '../../../learning/domain/models/chat_quiz.dart';
import '../../../learning/presentation/widgets/chat_quiz_question_card.dart'
    show kChatQuizCorrectLabel, kChatQuizIncorrectLabel, kChatQuizYourPickLabel;
import '../../data/onboarding_quiz.dart';
import 'onboarding_visuals.dart';

class OnboardingQuizTeaserPage extends ConsumerWidget {
  const OnboardingQuizTeaserPage({
    super.key,
    required this.currentIndex,
    required this.answers,
    required this.onAnswer,
  });

  /// 第幾題（0 起算）；等於題數時顯示結果。
  final int currentIndex;

  /// 題號 → 選了哪個選項。每題作答一次就定案。
  final Map<String, String> answers;

  final void Function(ChatQuizQuestion question, String choiceId) onAnswer;

  /// 標題寫實際的題數（題庫少了題就照少的寫）。
  static String titleFor(int count) => '先考你 $count 題';
  static const subtitle = '每題選一個，答完馬上看解析。';
  static const unavailableText = '題目暫時打不開，按「下一步」繼續就好。';

  /// 答完之後接回產品：教練看每段對話也是先看燈號（說法同 2026-10-18 的燈號頁）。
  static const bridgeLine = '每段對話，教練都先看燈號，再告訴你：該回、先別回，還是收尾。';

  /// 捲動內容的底部留白。下方沒捲到的內容比這個多，才算還有選項沒看到。
  static const double bottomPadding = 24;

  /// 這一頁拿到的高度低於這個就收合（iPhone SE 這類短畫面）。
  static const double compactBelowHeight = 560;

  /// 進度列的字：答題中是「第 N 題，共 M 題 · 出處」，答完是「M 題都答完了」。
  static String progressLabel({
    required int index,
    required int count,
    required String levelNumber,
  }) =>
      index >= count
          ? '$count 題都答完了'
          : '第 ${index + 1} 題，共 $count 題 · 取自聊天測驗 $levelNumber';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final items = ref.watch(onboardingQuizItemsProvider);
    final list = switch (items) {
      AsyncData(:final value) => value,
      _ => const <OnboardingQuizItem>[],
    };
    final count =
        list.isEmpty ? kOnboardingQuizQuestionIds.length : list.length;
    final summary = list.isNotEmpty && currentIndex >= list.length;
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxHeight < compactBelowHeight;
        // 換題、看結果都換一個捲動區：新內容淡入、從頂端開始。捲動區撐滿整頁：
        // 預設的置中排法會讓比畫面短的內容（例如結果頁）上下置中，上方多一塊空白。
        return AnimatedSwitcher(
          duration: AppMotion.enter,
          switchInCurve: AppMotion.easeOut,
          switchOutCurve: AppMotion.easeOut,
          layoutBuilder: (current, previous) => Stack(
            fit: StackFit.expand,
            children: [...previous, if (current != null) current],
          ),
          child: SingleChildScrollView(
            key: ValueKey('onboarding-quiz-scroll-$currentIndex'),
            padding: const EdgeInsets.fromLTRB(24, 8, 24, bottomPadding),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _QuizHeader(
                  title: titleFor(count),
                  subtitle: subtitle,
                  compact: compact,
                ),
                const SizedBox(height: 16),
                switch (items) {
                  AsyncData() when list.isNotEmpty => Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _QuizProgress(
                          label: progressLabel(
                            index: currentIndex,
                            count: list.length,
                            levelNumber:
                                list[summary ? 0 : currentIndex].levelNumber,
                          ),
                          index: currentIndex,
                          answered: [
                            for (final item in list)
                              answers.containsKey(item.question.id),
                          ],
                        ),
                        const SizedBox(height: 16),
                        if (summary)
                          _QuizSummary(
                            key: const ValueKey('onboarding-quiz-summary'),
                            items: list,
                            answers: answers,
                          )
                        else
                          _QuizCard(
                            key: ValueKey(
                              'onboarding-quiz-q-'
                              '${list[currentIndex].question.id}',
                            ),
                            item: list[currentIndex],
                            selectedChoiceId:
                                answers[list[currentIndex].question.id],
                            compact: compact,
                            onAnswer: (choiceId) => onAnswer(
                              list[currentIndex].question,
                              choiceId,
                            ),
                          ),
                      ],
                    ),
                  AsyncLoading() => _note('題目載入中…'),
                  _ => _note(unavailableText),
                },
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _note(String text) => Text(
        text,
        style: AppTypography.bodyMedium.copyWith(
          color: AppColors.onBackgroundSecondary.withValues(alpha: 0.82),
        ),
      );
}

/// 標題列：Sydney 頭像＋標題與副標，像她在出題。短畫面縮成一行（小頭像＋標題，
/// 不顯示副標）。
class _QuizHeader extends StatelessWidget {
  const _QuizHeader({
    required this.title,
    required this.subtitle,
    required this.compact,
  });

  final String title;
  final String subtitle;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final titleText = Text(
      title,
      style: AppTypography.headlineMedium.copyWith(
        color: Colors.white,
        fontWeight: FontWeight.w800,
      ),
    );
    if (compact) {
      return Row(
        children: [
          const CoachHeadAvatar(size: 32),
          const SizedBox(width: 12),
          Expanded(child: titleText),
        ],
      );
    }
    return Row(
      children: [
        const CoachHeadAvatar(size: 48),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              titleText,
              const SizedBox(height: 4),
              Text(
                subtitle,
                style: AppTypography.bodyMedium.copyWith(
                  color: AppColors.onBackgroundSecondary,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

/// 進度列：一行字＋每題一段的進度條（答過的橘色、目前這題白色、還沒到的淡色）。
class _QuizProgress extends StatelessWidget {
  const _QuizProgress({
    required this.label,
    required this.index,
    required this.answered,
  });

  final String label;
  final int index;

  /// 每一題答了沒有（照題目順序）。
  final List<bool> answered;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: label,
      excludeSemantics: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary,
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 8),
          Row(
            key: const ValueKey('onboarding-quiz-progress'),
            children: [
              for (final (i, done) in answered.indexed) ...[
                if (i > 0) const SizedBox(width: 4),
                Expanded(
                  child: AnimatedContainer(
                    duration: AppMotion.state,
                    curve: AppMotion.easeOut,
                    height: 4,
                    decoration: BoxDecoration(
                      color: done
                          ? AppColors.ctaStart
                          : i == index
                              ? Colors.white.withValues(alpha: 0.42)
                              : Colors.white.withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(999),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

/// 全部答完的結果（D7）：答對幾題（大數字）＋逐題的燈號與對錯（顏色之外一定有字），
/// 不分級；最後接回產品的那一句。
class _QuizSummary extends StatelessWidget {
  const _QuizSummary({
    super.key,
    required this.items,
    required this.answers,
  });

  final List<OnboardingQuizItem> items;
  final Map<String, String> answers;

  /// 正解選項的開頭（例如「🟢 綠燈」）：題庫統一用「——」接說明，沒有就用整句。
  static String lightLabel(ChatQuizQuestion question) {
    final text = question.correctChoice.text;
    final cut = text.indexOf('——');
    return cut > 0 ? text.substring(0, cut).trim() : text;
  }

  @override
  Widget build(BuildContext context) {
    bool solved(OnboardingQuizItem item) {
      final picked = answers[item.question.id];
      return picked != null && item.question.isCorrectChoice(picked);
    }

    final correct = items.where(solved).length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.06),
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: Colors.white.withValues(alpha: 0.08)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Semantics(
                label: '你答對了 $correct / ${items.length} 題',
                excludeSemantics: true,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '你答對了',
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundSecondary,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.baseline,
                      textBaseline: TextBaseline.alphabetic,
                      children: [
                        // DESIGN.md §3：display 留給 hero 數字。
                        Text(
                          '$correct',
                          key: const ValueKey('onboarding-quiz-score'),
                          style: AppTypography.display.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                            height: 1.1,
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          '/ ${items.length} 題',
                          style: AppTypography.titleLarge.copyWith(
                            color: AppColors.onBackgroundSecondary,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 16),
              for (final (i, item) in items.indexed) ...[
                if (i > 0)
                  Divider(
                    height: 16,
                    thickness: 1,
                    color: Colors.white.withValues(alpha: 0.06),
                  ),
                _SummaryRow(
                  key: ValueKey('onboarding-quiz-summary-${item.question.id}'),
                  number: i + 1,
                  light: lightLabel(item.question),
                  answered: answers.containsKey(item.question.id),
                  solved: solved(item),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 16),
        Text(
          OnboardingQuizTeaserPage.bridgeLine,
          style: AppTypography.bodyMedium.copyWith(
            color: AppColors.onBackgroundSecondary,
          ),
        ),
      ],
    );
  }
}

/// 結果的一列：第幾題、正解是什麼燈、答對或答錯（圖示加字）。
class _SummaryRow extends StatelessWidget {
  const _SummaryRow({
    super.key,
    required this.number,
    required this.light,
    required this.answered,
    required this.solved,
  });

  final int number;
  final String light;
  final bool answered;
  final bool solved;

  @override
  Widget build(BuildContext context) {
    final color = !answered
        ? AppColors.onBackgroundSecondary.withValues(alpha: 0.7)
        : solved
            ? AppColors.success
            : AppColors.error;
    final verdict = !answered ? '沒作答' : (solved ? '答對' : '答錯');
    return Semantics(
      label: '第 $number 題，$light，$verdict',
      excludeSemantics: true,
      child: Row(
        children: [
          SizedBox(
            width: 56,
            child: Text(
              '第 $number 題',
              style: AppTypography.bodySmall.copyWith(
                color: AppColors.onBackgroundSecondary,
              ),
            ),
          ),
          Expanded(
            child: Text(
              light,
              style: AppTypography.bodyMedium.copyWith(
                color: AppColors.onBackgroundPrimary,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          Icon(
            !answered
                ? Icons.remove_circle_outline
                : solved
                    ? Icons.check_circle_outline
                    : Icons.highlight_off,
            size: 16,
            color: color,
          ),
          const SizedBox(width: 4),
          Text(
            verdict,
            style: AppTypography.bodySmall.copyWith(
              color: color,
              fontWeight: FontWeight.w800,
            ),
          ),
        ],
      ),
    );
  }
}

class _QuizCard extends StatelessWidget {
  const _QuizCard({
    super.key,
    required this.item,
    required this.selectedChoiceId,
    required this.compact,
    required this.onAnswer,
  });

  final OnboardingQuizItem item;
  final String? selectedChoiceId;

  /// 短畫面：泡泡與選項的上下內距變小。
  final bool compact;
  final ValueChanged<String> onAnswer;

  @override
  Widget build(BuildContext context) {
    final question = item.question;
    final scenario = question.scenario;
    final picked = selectedChoiceId == null
        ? null
        : question.findChoice(selectedChoiceId!);
    final revealed = picked != null;
    return Column(
      key: const ValueKey('onboarding-quiz-card'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (scenario != null) ...[
          _ScenarioBoard(scenario: scenario, compact: compact),
          const SizedBox(height: 16),
        ],
        Text(
          question.question,
          style: AppTypography.titleSmall.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w800,
            height: 1.35,
          ),
        ),
        const SizedBox(height: 12),
        // 選項之間才留間距，最後一個選項下面不留：捲動區下方只剩底部留白時，選項就
        // 都看得到了（OnboardingScreen 靠這個決定提示要不要叫他往下看）。
        for (final (index, choice) in question.choices.indexed) ...[
          if (index > 0) const SizedBox(height: 8),
          _TeaserChoice(
            key: ValueKey('onboarding-quiz-choice-${choice.id}'),
            choice: choice,
            isCorrect: question.isCorrectChoice(choice.id),
            isPicked: choice.id == picked?.id,
            revealed: revealed,
            compact: compact,
            onTap: () => onAnswer(choice.id),
          ),
        ],
        if (picked != null) ...[
          const SizedBox(height: 12),
          _Explanation(
            key: const ValueKey('onboarding-quiz-explanation'),
            solved: question.isCorrectChoice(picked.id),
            feedback: picked.feedback,
            takeaway: question.takeaway,
          ),
        ],
      ],
    );
  }
}

/// 情境改成對話板（A 案「LINE 熟悉感」）：「你（情境）：…」是右邊我的泡泡、「她：…」
/// 是左邊她的泡泡；有一行拆不出來就整段照舊顯示文字。讀屏整塊念完整的情境原文。
class _ScenarioBoard extends StatelessWidget {
  const _ScenarioBoard({required this.scenario, required this.compact});

  final String scenario;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final parsed = parseOnboardingScenario(scenario);
    return Semantics(
      label: scenario,
      excludeSemantics: true,
      child: KeyedSubtree(
        key: const ValueKey('onboarding-quiz-transcript'),
        child: parsed == null
            ? OnboardingTranscriptBoard.plain(scenario, compact: compact)
            : OnboardingTranscriptBoard(
                lines: parsed.lines,
                situation: parsed.situation,
                compact: compact,
              ),
      ),
    );
  }
}

/// 一個選項。作答前可點；作答後不能再點，正解標「正確」、選錯的標「不是這個 ·
/// 你的選擇」，沒選的錯誤選項不加標記。
class _TeaserChoice extends StatelessWidget {
  const _TeaserChoice({
    super.key,
    required this.choice,
    required this.isCorrect,
    required this.isPicked,
    required this.revealed,
    required this.compact,
    required this.onTap,
  });

  final ChatQuizChoice choice;
  final bool isCorrect;
  final bool isPicked;
  final bool revealed;

  /// 短畫面：上下內距 12 改 8。
  final bool compact;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(18);
    final marked = revealed && (isCorrect || isPicked);
    final Color borderColor;
    if (!revealed) {
      borderColor = Colors.white.withValues(alpha: 0.12);
    } else if (isCorrect) {
      borderColor = AppColors.success.withValues(alpha: 0.70);
    } else if (isPicked) {
      borderColor = AppColors.error.withValues(alpha: 0.60);
    } else {
      borderColor = Colors.white.withValues(alpha: 0.08);
    }
    // 作答前沒有「選中」狀態（點下去就定案）；作答後選的那個照對錯上底色。
    final Color fillColor;
    if (revealed && isPicked) {
      fillColor = isCorrect
          ? AppColors.success.withValues(alpha: 0.12)
          : AppColors.error.withValues(alpha: 0.10);
    } else {
      fillColor = Colors.white.withValues(alpha: 0.04);
    }
    final verdict = isCorrect ? kChatQuizCorrectLabel : kChatQuizIncorrectLabel;
    final semanticsLabel = marked
        ? '${choice.text}。$verdict。${isPicked ? '你選了這個。' : ''}'
        : choice.text;

    // 裡面的 InkWell 被 excludeSemantics 排掉了，讀屏的點擊要接在這一層；作答後跟手點
    // 一樣不能再點（主審 r1 P2）。
    return Semantics(
      button: !revealed,
      selected: isPicked,
      inMutuallyExclusiveGroup: true,
      label: semanticsLabel,
      onTap: revealed ? null : onTap,
      excludeSemantics: true,
      child: PressableScale(
        enabled: !revealed,
        child: Material(
          color: Colors.transparent,
          borderRadius: radius,
          child: InkWell(
            borderRadius: radius,
            onTap: revealed ? null : onTap,
            child: AnimatedContainer(
              duration: AppMotion.state,
              curve: AppMotion.easeOut,
              width: double.infinity,
              padding: EdgeInsets.symmetric(
                horizontal: 16,
                vertical: compact ? 8 : 12,
              ),
              decoration: BoxDecoration(
                color: fillColor,
                borderRadius: radius,
                border: Border.all(color: borderColor),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 2, right: 8),
                        child: Icon(
                          _icon(marked),
                          size: 18,
                          color: _iconColor(marked),
                        ),
                      ),
                      Expanded(
                        child: Text(
                          choice.text,
                          style: AppTypography.bodyMedium.copyWith(
                            color: revealed && !marked
                                ? AppColors.onBackgroundSecondary
                                    .withValues(alpha: 0.7)
                                : AppColors.onBackgroundPrimary,
                            height: 1.4,
                            fontWeight:
                                isPicked ? FontWeight.w700 : FontWeight.w500,
                          ),
                        ),
                      ),
                    ],
                  ),
                  if (marked) ...[
                    const SizedBox(height: 4),
                    Padding(
                      padding: const EdgeInsets.only(left: 26),
                      child: Wrap(
                        spacing: 8,
                        children: [
                          Text(
                            verdict,
                            style: AppTypography.caption.copyWith(
                              color: isCorrect
                                  ? AppColors.success
                                  : AppColors.error,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          if (isPicked)
                            Text(
                              kChatQuizYourPickLabel,
                              style: AppTypography.caption.copyWith(
                                color: AppColors.onBackgroundSecondary
                                    .withValues(alpha: 0.75),
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  IconData _icon(bool marked) {
    if (!marked) return Icons.radio_button_unchecked;
    return isCorrect ? Icons.check_circle_outline : Icons.highlight_off;
  }

  Color _iconColor(bool marked) {
    const neutral = AppColors.onBackgroundSecondary;
    if (!revealed) return neutral.withValues(alpha: 0.7);
    if (!marked) return neutral.withValues(alpha: 0.4);
    return isCorrect ? AppColors.success : AppColors.error;
  }
}

/// 作答後的解析：他選的那個選項的 feedback，加上整題的 takeaway。
class _Explanation extends StatelessWidget {
  const _Explanation({
    super.key,
    required this.solved,
    required this.feedback,
    required this.takeaway,
  });

  final bool solved;
  final String feedback;
  final String takeaway;

  @override
  Widget build(BuildContext context) {
    final accent = solved ? AppColors.success : AppColors.warning;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: accent.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: accent.withValues(alpha: 0.45)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                solved ? Icons.check_circle_outline : Icons.lightbulb_outline,
                size: 16,
                color: accent,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  solved ? '答對了' : '這一題再看一次',
                  style: AppTypography.titleSmall.copyWith(
                    color: accent,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            feedback,
            style: AppTypography.bodyMedium.copyWith(
              color: AppColors.onBackgroundPrimary,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 12),
          Text(
            '重點',
            style: AppTypography.caption.copyWith(
              color: accent,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            takeaway,
            style: AppTypography.bodyMedium.copyWith(
              color: AppColors.onBackgroundPrimary,
              fontWeight: FontWeight.w700,
              height: 1.5,
            ),
          ),
        ],
      ),
    );
  }
}
