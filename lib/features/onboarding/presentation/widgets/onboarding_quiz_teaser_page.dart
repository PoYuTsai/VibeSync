// lib/features/onboarding/presentation/widgets/onboarding_quiz_teaser_page.dart
//
// onboarding 第 2 頁：先讓他親手做判讀（內建聊天測驗題庫，題號見
// kOnboardingQuizQuestionIds），零 AI 費用。
// v2.1 改版（規格 02–04）：
//   - 02 作答：標題列「跟 Sydney 練接話」（Sydney 頭像＋副標）；第幾題寫在頂列
//     （OnboardingScreen），這一頁不再放第二組進度。選項排成「燈色、燈號、理由」三列，
//     整列可點；作答前不畫線索、不洩漏正解。作答前緊接在選項下面一句提示
//     （[choiceHint]，照參考圖放這裡，PR #244 確認；線索對不上、答完不畫線索的題不放）；
//     底部的出處在 OnboardingScreen。
//   - 03 答完：對話板留在原位，她那句值得接的原句畫上淡橘底線；下半部換成一行判斷、短解、
//     適用時的回覆示範，與收起來的「看完整解析」（原選擇、正解、該選項的 feedback、整題
//     takeaway）。線索資料對不上題庫（onboarding_quiz_clues.dart）就退回原題與原解析。
//   - 04 結果：答對幾題＋逐題（題號、正解燈號、對錯圖示加字），下方只放一張複習卡：預設
//     最先答錯的一題，點其他題在原位換卡，不重算分數。
//   - 換題、看結果都換一個捲動區：新內容淡入、從頂端開始，上一題的畫線與展開狀態不帶過去。
//   - 短畫面（這一頁不到 [compactBelowHeight] 高）收合：標題列縮成一行、泡泡內距變小。
// 每一題的規則不變：
//   - 點一個就定案，不能改答。
//   - 對錯一律用 ChatQuizQuestion.isCorrectChoice 判斷，不看位置（ADR #36）或顏色。
//   - 對錯除了顏色一定有文字標籤（同聊天測驗的規矩，色盲讀得出來）。
//   - 題庫讀不到或一題都找不到：只顯示一句說明，OnboardingScreen 的「下一步」照樣能按。
// Controlled widget：第幾題、每題選了哪個存在 OnboardingScreen，本頁只負責畫與回報；
// 展開解析、結果頁點哪一題都只是畫面狀態，不送事件、不改作答。
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/coach_head_avatar.dart';
import '../../../../shared/widgets/pressable_scale.dart';
import '../../../analysis/domain/entities/guide_v3_result.dart'
    show GuideV3Light;
import '../../../analysis/presentation/sections/guide_v3_result_section.dart'
    show guideV3LightColor;
import '../../../learning/domain/models/chat_quiz.dart';
import '../../../learning/presentation/widgets/chat_quiz_question_card.dart'
    show kChatQuizCorrectLabel, kChatQuizIncorrectLabel, kChatQuizYourPickLabel;
import '../../data/onboarding_quiz.dart';
import 'onboarding_intent_page.dart' show breakAfterWhenOverflowing;
import 'onboarding_quiz_clues.dart';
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

  static const title = '跟 Sydney 練接話';
  static const subtitle = '先看她怎麼回，再決定怎麼接。';
  static const unavailableText = '題目暫時打不開，按「下一步」繼續就好。';
  static const loadingText = '題目載入中…';

  /// 作答前緊接在選項下面的提示。
  static const choiceHint = '選完，Sydney 會把線索畫給你看。';

  /// 最後一個選項到 [choiceHint] 的間距。
  static const double choiceHintGap = 24;

  /// 作答前底部的出處（寫實際的關號；「跳過」連目標一起略過，先講清楚）。
  static String sourceLine(String levelNumber) =>
      '取自聊天測驗 $levelNumber · 跳過會一併略過目標';

  // 03 答完。
  static const fullExplanationLabel = '看完整解析';
  static const replyDemoLabel = '回覆示範';
  static const yourPickLabel = '你的選擇';
  static const correctAnswerLabel = '正解';
  static const takeawayLabel = '重點';
  static const clueSemanticsPrefix = '線索：';

  // 04 結果。
  static String scoreLabel({required int correct, required int count}) =>
      '你答對了 $correct / $count 題';
  static String reviewTitle(int number) => '再看第 $number 題';
  static const allCorrectReviewTitle = '做得好，回顧一個線索';

  /// 捲動內容的底部留白。下方沒捲到的內容比這個多，才算還有選項沒看到。
  static const double bottomPadding = 24;

  /// 這一頁拿到的高度低於這個就收合（iPhone SE 這類短畫面）。
  static const double compactBelowHeight = 560;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final items = ref.watch(onboardingQuizItemsProvider);
    final list = switch (items) {
      AsyncData(:final value) => value,
      _ => const <OnboardingQuizItem>[],
    };
    final summary = list.isNotEmpty && currentIndex >= list.length;
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxHeight < compactBelowHeight;
        final Widget body = switch (items) {
          AsyncData() when list.isNotEmpty && summary => _QuizSummary(
              key: const ValueKey('onboarding-quiz-summary'),
              items: list,
              answers: answers,
              compact: compact,
            ),
          AsyncData() when list.isNotEmpty => _QuizCard(
              key: ValueKey(
                'onboarding-quiz-q-${list[currentIndex].question.id}',
              ),
              item: list[currentIndex],
              selectedChoiceId: answers[list[currentIndex].question.id],
              compact: compact,
              onAnswer: (choiceId) => onAnswer(
                list[currentIndex].question,
                choiceId,
              ),
            ),
          AsyncLoading() => _note(loadingText),
          _ => _note(unavailableText),
        };
        // 換題、看結果都換一個捲動區：新內容淡入、從頂端開始。捲動區撐滿整頁：
        // 預設的置中排法會讓比畫面短的內容（例如結果頁）上下置中，上方多一塊空白。
        return AnimatedSwitcher(
          duration: AppMotion.enter,
          switchInCurve: AppMotion.easeOut,
          switchOutCurve: AppMotion.easeOut,
          // 淡出中的上一題不收點擊；外層用跟子元件同一個 key，換成舊的時元件不重建。
          layoutBuilder: (current, previous) => Stack(
            fit: StackFit.expand,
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
          child: SingleChildScrollView(
            key: ValueKey('onboarding-quiz-scroll-$currentIndex'),
            padding: const EdgeInsets.fromLTRB(24, 8, 24, bottomPadding),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // 結果頁的頭是 Sydney＋分數，不再放出題的標題列。
                if (!summary) ...[
                  _QuizHeader(compact: compact),
                  const SizedBox(height: 16),
                ],
                body,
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

/// 標題列：Sydney 頭像＋「跟 Sydney 練接話」與副標，像她在帶你練。短畫面縮成一行
/// （小頭像＋標題，不顯示副標）。
class _QuizHeader extends StatelessWidget {
  const _QuizHeader({required this.compact});

  final bool compact;

  @override
  Widget build(BuildContext context) {
    final titleText = Semantics(
      header: true,
      child: Text(
        OnboardingQuizTeaserPage.title,
        key: const ValueKey('onboarding-quiz-title'),
        style: AppTypography.headlineMedium.copyWith(
          color: Colors.white,
          fontWeight: FontWeight.w800,
        ),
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
        const SizedBox(width: 16),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              titleText,
              const SizedBox(height: 4),
              Text(
                OnboardingQuizTeaserPage.subtitle,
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

/// 一題：對話板＋（作答前）問題與三個選項；作答後照線索資料換成判斷與短解，線索
/// 對不上就退回原本的選項標記與解析。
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
    final clue = resolveOnboardingQuizClue(question);
    final picked = selectedChoiceId == null
        ? null
        : question.findChoice(selectedChoiceId!);
    final revealed = picked != null;
    final Widget lower;
    if (picked != null && clue != null) {
      lower = _ClueResult(
        key: const ValueKey('onboarding-quiz-clue-result'),
        question: question,
        clue: clue,
        picked: picked,
      );
    } else {
      lower = Column(
        key: ValueKey('onboarding-quiz-choices-$revealed'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            question.question,
            style: AppTypography.titleLarge.copyWith(
              color: AppColors.onBackgroundPrimary,
              fontWeight: FontWeight.w800,
              height: 1.35,
            ),
          ),
          const SizedBox(height: 12),
          // 選項之間才留間距。最後一個選項下面只接作答前的提示：OnboardingScreen 把
          // 底部留白加上提示的高度（OnboardingQuizChoiceHintExtent）當門檻，下方沒捲到
          // 的只剩這兩段，選項就都看得到了，不必叫他往下看。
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
          if (picked == null)
            _ChoiceHint(
              key: const ValueKey('onboarding-quiz-choice-hint'),
              // 線索對不上的題答完不畫線索：不寫「Sydney 會把線索畫給你看」（Eric 審 #244 的 P3）。
              visible: clue != null,
            ),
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
    return Column(
      key: const ValueKey('onboarding-quiz-card'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (scenario != null) ...[
          _ScenarioBoard(
            scenario: scenario,
            caption: clue?.boardCaption,
            // 作答前不畫線索：線索會洩漏正解。
            highlights: revealed && clue != null ? clue.highlights : const {},
            quotedPhrases: revealed ? clue?.quotedPhrases : null,
            compact: compact,
          ),
          const SizedBox(height: 16),
        ],
        // 作答後下半部淡入換成判斷；淡出中的選項不收點擊。
        AnimatedSwitcher(
          duration: AppMotion.enter,
          switchInCurve: AppMotion.easeOut,
          switchOutCurve: AppMotion.easeOut,
          layoutBuilder: (current, previous) => Stack(
            alignment: Alignment.topLeft,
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
          child: lower,
        ),
      ],
    );
  }
}

/// [_ChoiceHint] 排好或高度變了就往上發一次：提示連上方間距的總高（這題不放提示就是 0）。
/// OnboardingScreen 判斷「還有選項沒看到」時把它扣掉：選項都看得到、只有這句在畫面外，不叫
/// 人往下看。
class OnboardingQuizChoiceHintExtent extends Notification {
  const OnboardingQuizChoiceHintExtent(this.extent);

  final double extent;
}

/// 作答前緊接在選項下面的一句提示（[OnboardingQuizTeaserPage.choiceHint]）。[visible] 是
/// false 就不放這句、只回報高度 0：OnboardingScreen 的門檻不沿用上一題的提示高度。
class _ChoiceHint extends StatefulWidget {
  const _ChoiceHint({super.key, required this.visible});

  final bool visible;

  @override
  State<_ChoiceHint> createState() => _ChoiceHintState();
}

class _ChoiceHintState extends State<_ChoiceHint> {
  void _report(double extent) {
    if (mounted) OnboardingQuizChoiceHintExtent(extent).dispatch(context);
  }

  @override
  Widget build(BuildContext context) {
    return _ReportHeight(
      onHeight: _report,
      child: !widget.visible
          ? const SizedBox.shrink()
          : Padding(
              padding: const EdgeInsets.only(
                top: OnboardingQuizTeaserPage.choiceHintGap,
              ),
              child: Text(
                OnboardingQuizTeaserPage.choiceHint,
                textAlign: TextAlign.center,
                style: AppTypography.bodyMedium.copyWith(
                  color:
                      AppColors.onBackgroundSecondary.withValues(alpha: 0.82),
                ),
              ),
            ),
    );
  }
}

/// 子元件排好後，高度跟上次回報的不同就在這一幀結束時回報（字級、寬度改了也會再報）。
class _ReportHeight extends SingleChildRenderObjectWidget {
  const _ReportHeight({required this.onHeight, required super.child});

  final ValueChanged<double> onHeight;

  @override
  _RenderReportHeight createRenderObject(BuildContext context) =>
      _RenderReportHeight(onHeight);

  @override
  void updateRenderObject(
    BuildContext context,
    _RenderReportHeight renderObject,
  ) {
    renderObject.onHeight = onHeight;
  }
}

class _RenderReportHeight extends RenderProxyBox {
  _RenderReportHeight(this.onHeight);

  ValueChanged<double> onHeight;
  double? _reported;

  @override
  void performLayout() {
    super.performLayout();
    final height = size.height;
    if (height == _reported) return;
    _reported = height;
    SchedulerBinding.instance.addPostFrameCallback((_) {
      if (attached) onHeight(height);
    });
  }
}

/// 情境改成對話板（A 案「LINE 熟悉感」）：「你（情境）：…」是右邊我的泡泡、「她：…」
/// 是左邊她的泡泡；有一行拆不出來就整段照舊顯示文字。讀屏整塊念完整的情境原文，答完
/// 再補一句畫線的原句。
class _ScenarioBoard extends StatelessWidget {
  const _ScenarioBoard({
    required this.scenario,
    required this.caption,
    required this.highlights,
    required this.quotedPhrases,
    required this.compact,
  });

  final String scenario;

  /// 線索資料給的小標（第 1 題「配對後的對話示範」）；null＝照題目原本的情境。
  final String? caption;
  final Map<int, List<String>> highlights;
  final String? quotedPhrases;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final parsed = parseOnboardingScenario(scenario);
    final phrases = quotedPhrases;
    return Semantics(
      label: phrases == null || highlights.isEmpty
          ? scenario
          : '$scenario\n${OnboardingQuizTeaserPage.clueSemanticsPrefix}'
              '$phrases',
      excludeSemantics: true,
      child: KeyedSubtree(
        key: const ValueKey('onboarding-quiz-transcript'),
        child: parsed == null
            ? OnboardingTranscriptBoard.plain(scenario, compact: compact)
            : OnboardingTranscriptBoard(
                lines: parsed.lines,
                situation: caption ?? parsed.situation,
                compact: compact,
                highlights: highlights,
              ),
      ),
    );
  }
}

/// 一個選項：燈色圓點、燈號（粗）、理由，整列可點。選項文字拆不出燈號就照舊顯示整句。
/// 作答前沒有「選中」狀態（點下去就定案）、不標正解。作答後（只在線索退回原解析時看得
/// 到）不能再點，正解標「正確」、選錯的標「不是這個 · 你的選擇」，沒選的錯誤選項不加
/// 標記。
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

  /// 短畫面：上下內距 16 改 12（整列仍至少 44 高）。
  final bool compact;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(22);
    final marked = revealed && (isCorrect || isPicked);
    final split = splitOnboardingChoice(choice.text);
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
    final dim = revealed && !marked;
    final textColor = dim
        ? AppColors.onBackgroundSecondary.withValues(alpha: 0.7)
        : AppColors.onBackgroundPrimary;
    final textStyle = AppTypography.bodyMedium.copyWith(
      color: textColor,
      height: 1.4,
      fontWeight: isPicked ? FontWeight.w700 : FontWeight.w500,
    );

    final Widget leading;
    if (marked) {
      leading = Icon(
        isCorrect ? Icons.check_circle_outline : Icons.highlight_off,
        size: 18,
        color: isCorrect ? AppColors.success : AppColors.error,
      );
    } else if (split != null) {
      leading = _LightDot(
        light: split.light,
        dim: dim,
      );
    } else {
      leading = Icon(
        Icons.radio_button_unchecked,
        size: 18,
        color: AppColors.onBackgroundSecondary
            .withValues(alpha: revealed ? 0.4 : 0.7),
      );
    }

    // 裡面的 InkWell 被 excludeSemantics 排掉了，讀屏的點擊要接在這一層；作答後跟手點
    // 一樣不能再點（主審 r1 P2）。讀屏念題庫的完整原文。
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
              constraints: const BoxConstraints(minHeight: 44),
              padding: EdgeInsets.symmetric(
                horizontal: 16,
                vertical: compact ? 12 : 16,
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
                      SizedBox(
                        width: 18,
                        height: 21,
                        child: Center(child: leading),
                      ),
                      const SizedBox(width: 12),
                      if (split != null) ...[
                        Text(
                          split.light.label,
                          style: textStyle.copyWith(
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(width: 16),
                        Expanded(child: Text(split.reason, style: textStyle)),
                      ] else
                        Expanded(child: Text(choice.text, style: textStyle)),
                    ],
                  ),
                  if (marked) ...[
                    const SizedBox(height: 4),
                    Padding(
                      padding: const EdgeInsets.only(left: 30),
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
}

/// 燈色小圓點（跟對話分析的燈號同色）。顏色之外一定配燈號文字。
class _LightDot extends StatelessWidget {
  const _LightDot({required this.light, this.dim = false});

  final GuideV3Light light;
  final bool dim;

  @override
  Widget build(BuildContext context) {
    final color = guideV3LightColor(light);
    return Container(
      width: 10,
      height: 10,
      decoration: BoxDecoration(
        color: dim ? color.withValues(alpha: 0.4) : color,
        shape: BoxShape.circle,
      ),
    );
  }
}

/// 03：答完的下半部。一行判斷（照實際作答產生）、短解、適用時的回覆示範，再來是收起來
/// 的「看完整解析」。不能改答。
class _ClueResult extends StatelessWidget {
  const _ClueResult({
    super.key,
    required this.question,
    required this.clue,
    required this.picked,
  });

  final ChatQuizQuestion question;
  final OnboardingResolvedClue clue;
  final ChatQuizChoice picked;

  @override
  Widget build(BuildContext context) {
    final solved = question.isCorrectChoice(picked.id);
    final pickedLight = clue.lights[picked.id] ?? clue.correctLight;
    final verdict = onboardingQuizVerdict(
      picked: solved ? clue.correctLight : pickedLight,
      correct: clue.correctLight,
    );
    final accent = solved ? AppColors.success : AppColors.warning;
    final demo = clue.replyDemo;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // 讀屏：答完馬上念出判斷。
        Semantics(
          liveRegion: true,
          label: verdict,
          excludeSemantics: true,
          child: Row(
            key: const ValueKey('onboarding-quiz-verdict'),
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Icon(
                  solved ? Icons.check : Icons.lightbulb_outline,
                  size: 24,
                  color: accent,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  verdict,
                  style: AppTypography.titleLarge.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w800,
                    height: 1.35,
                  ),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 8),
        Text(
          clue.shortExplanation,
          key: const ValueKey('onboarding-quiz-short-explanation'),
          style: AppTypography.bodyLarge.copyWith(
            color: AppColors.onBackgroundSecondary,
          ),
        ),
        if (demo != null) ...[
          const SizedBox(height: 16),
          Divider(
            height: 1,
            thickness: 1,
            color: Colors.white.withValues(alpha: 0.10),
          ),
          const SizedBox(height: 16),
          Column(
            key: const ValueKey('onboarding-quiz-reply-demo'),
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: 12,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    OnboardingQuizTeaserPage.replyDemoLabel,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.coachAccentBright,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  Text(
                    demo.condition,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              _ReplyDemoText(text: demo.text),
            ],
          ),
        ],
        const SizedBox(height: 16),
        _FullExplanation(
          picked: picked,
          correct: question.correctChoice,
          solved: solved,
          takeaway: question.takeaway,
        ),
      ],
    );
  }
}

/// 回覆示範那一句：排不進一行時在最後一個空白（兩句之間）換行，不斷在詞的中間
/// （「妳那時／候」）。讀屏念原句。
class _ReplyDemoText extends StatelessWidget {
  const _ReplyDemoText({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    final style = AppTypography.titleLarge.copyWith(
      color: Colors.white,
      fontWeight: FontWeight.w800,
      height: 1.4,
    );
    return LayoutBuilder(
      builder: (context, constraints) {
        final cut = text.trimRight().lastIndexOf(' ');
        final shown = cut <= 0
            ? text
            : breakAfterWhenOverflowing(
                text,
                text.substring(0, cut + 1),
                style: style,
                maxWidth: constraints.maxWidth,
                textScaler: MediaQuery.textScalerOf(context),
              );
        return Text(
          shown,
          key: const ValueKey('onboarding-quiz-reply-demo-text'),
          style: style,
          semanticsLabel: text,
        );
      },
    );
  }
}

/// 「看完整解析」：預設收起，點了展開原選擇、正解、該選項的 feedback 與整題 takeaway。
/// 展開狀態只活在這一題（換題就重來）。
class _FullExplanation extends StatefulWidget {
  const _FullExplanation({
    required this.picked,
    required this.correct,
    required this.solved,
    required this.takeaway,
  });

  final ChatQuizChoice picked;
  final ChatQuizChoice correct;
  final bool solved;
  final String takeaway;

  @override
  State<_FullExplanation> createState() => _FullExplanationState();
}

class _FullExplanationState extends State<_FullExplanation> {
  bool _open = false;
  final _detailsKey = GlobalKey();

  void _toggle() => setState(() => _open = !_open);

  /// 展開完把解析捲進畫面（底部固定著主按鈕，展開在下方容易沒看到）。已經看得到就不動。
  void _revealDetails() {
    final details = _detailsKey.currentContext;
    if (!_open || details == null) return;
    Scrollable.ensureVisible(
      details,
      duration: AppMotion.state,
      curve: AppMotion.easeOut,
      alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
    );
  }

  @override
  Widget build(BuildContext context) {
    final accent = widget.solved ? AppColors.success : AppColors.warning;
    final toggle = Semantics(
      button: true,
      expanded: _open,
      label: OnboardingQuizTeaserPage.fullExplanationLabel,
      onTap: _toggle,
      excludeSemantics: true,
      child: InkWell(
        key: const ValueKey('onboarding-quiz-full-explanation-toggle'),
        onTap: _toggle,
        borderRadius: BorderRadius.circular(18),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 44),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                OnboardingQuizTeaserPage.fullExplanationLabel,
                style: AppTypography.titleMedium.copyWith(
                  color: AppColors.onBackgroundSecondary,
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(width: 4),
              AnimatedRotation(
                turns: _open ? 0.5 : 0,
                duration: AppMotion.state,
                curve: AppMotion.easeOut,
                child: const Icon(
                  Icons.keyboard_arrow_down,
                  size: 24,
                  color: AppColors.onBackgroundSecondary,
                ),
              ),
            ],
          ),
        ),
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Align(alignment: Alignment.centerLeft, child: toggle),
        AnimatedSize(
          duration: AppMotion.state,
          curve: AppMotion.easeOut,
          alignment: Alignment.topCenter,
          onEnd: _revealDetails,
          child: !_open
              ? const SizedBox(width: double.infinity)
              : Padding(
                  key: _detailsKey,
                  padding: const EdgeInsets.only(top: 8),
                  child: Container(
                    key: const ValueKey('onboarding-quiz-full-explanation'),
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.06),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: Colors.white.withValues(alpha: 0.08),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _LabeledLine(
                          label: OnboardingQuizTeaserPage.yourPickLabel,
                          tag: widget.solved
                              ? kChatQuizCorrectLabel
                              : kChatQuizIncorrectLabel,
                          tagColor: widget.solved
                              ? AppColors.success
                              : AppColors.error,
                          text: widget.picked.text,
                        ),
                        if (!widget.solved) ...[
                          const SizedBox(height: 12),
                          _LabeledLine(
                            label: OnboardingQuizTeaserPage.correctAnswerLabel,
                            text: widget.correct.text,
                          ),
                        ],
                        const SizedBox(height: 12),
                        Text(
                          widget.picked.feedback,
                          style: AppTypography.bodyMedium.copyWith(
                            color: AppColors.onBackgroundPrimary,
                            height: 1.5,
                          ),
                        ),
                        const SizedBox(height: 12),
                        Text(
                          OnboardingQuizTeaserPage.takeawayLabel,
                          style: AppTypography.caption.copyWith(
                            color: accent,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          widget.takeaway,
                          style: AppTypography.bodyMedium.copyWith(
                            color: AppColors.onBackgroundPrimary,
                            fontWeight: FontWeight.w700,
                            height: 1.5,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
        ),
      ],
    );
  }
}

/// 完整解析裡的一行：小標（加一個對錯標籤）＋選項原文。
class _LabeledLine extends StatelessWidget {
  const _LabeledLine({
    required this.label,
    required this.text,
    this.tag,
    this.tagColor,
  });

  final String label;
  final String text;
  final String? tag;
  final Color? tagColor;

  @override
  Widget build(BuildContext context) {
    final tag = this.tag;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 8,
          children: [
            Text(
              label,
              style: AppTypography.caption.copyWith(
                color: AppColors.onBackgroundSecondary,
                fontWeight: FontWeight.w700,
              ),
            ),
            if (tag != null)
              Text(
                tag,
                style: AppTypography.caption.copyWith(
                  color: tagColor,
                  fontWeight: FontWeight.w800,
                ),
              ),
          ],
        ),
        const SizedBox(height: 4),
        Text(
          text,
          style: AppTypography.bodyMedium.copyWith(
            color: AppColors.onBackgroundPrimary,
            height: 1.4,
          ),
        ),
      ],
    );
  }
}

/// 線索對不上時退回的原解析：他選的那個選項的 feedback，加上整題的 takeaway。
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
            OnboardingQuizTeaserPage.takeawayLabel,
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

/// 04：全部答完的結果。Sydney＋答對幾題（大數字），逐題的題號、正解燈號與對錯（顏色之外
/// 一定有字），不分級；下方只放一張複習卡。複習卡預設最先答錯的一題，全對就回顧第一題
/// 找得到的線索；點其他題在原位換卡，用同一份作答資料、不重算分數。
class _QuizSummary extends StatefulWidget {
  const _QuizSummary({
    super.key,
    required this.items,
    required this.answers,
    required this.compact,
  });

  final List<OnboardingQuizItem> items;
  final Map<String, String> answers;
  final bool compact;

  /// 正解選項的開頭（例如「🟢 綠燈」）：題庫統一用「——」接說明，沒有就用整句。拆得出
  /// 燈號時畫面改用圓點＋燈號，拆不出來才用這個完整文字。
  static String lightLabel(ChatQuizQuestion question) {
    final text = question.correctChoice.text;
    final cut = text.indexOf('——');
    return cut > 0 ? text.substring(0, cut).trim() : text;
  }

  @override
  State<_QuizSummary> createState() => _QuizSummaryState();
}

class _QuizSummaryState extends State<_QuizSummary> {
  /// 他點了哪一題（0 起算）；null＝照預設。
  int? _tapped;

  bool _solved(OnboardingQuizItem item) {
    final picked = widget.answers[item.question.id];
    return picked != null && item.question.isCorrectChoice(picked);
  }

  @override
  Widget build(BuildContext context) {
    final items = widget.items;
    final correct = items.where(_solved).length;
    final clues = [
      for (final item in items) resolveOnboardingQuizClue(item.question),
    ];
    final firstMiss = items.indexWhere((item) => !_solved(item));
    final allSolved = firstMiss < 0;
    final firstClue = clues.indexWhere((clue) => clue != null);
    final focus =
        _tapped ?? (allSolved ? (firstClue < 0 ? 0 : firstClue) : firstMiss);
    final clue = clues[focus];
    final title = _tapped == null && allSolved
        ? OnboardingQuizTeaserPage.allCorrectReviewTitle
        : OnboardingQuizTeaserPage.reviewTitle(focus + 1);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          label: OnboardingQuizTeaserPage.scoreLabel(
            correct: correct,
            count: items.length,
          ),
          excludeSemantics: true,
          child: Row(
            children: [
              CoachHeadAvatar(size: widget.compact ? 40 : 56),
              const SizedBox(width: 16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '你答對了',
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundSecondary,
                      ),
                    ),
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
            ],
          ),
        ),
        SizedBox(height: widget.compact ? 8 : 16),
        for (final (i, item) in items.indexed) ...[
          if (i > 0)
            Divider(
              height: 1,
              thickness: 1,
              color: Colors.white.withValues(alpha: 0.08),
            ),
          _SummaryRow(
            key: ValueKey('onboarding-quiz-summary-${item.question.id}'),
            number: i + 1,
            question: item.question,
            answered: widget.answers.containsKey(item.question.id),
            solved: _solved(item),
            focused: i == focus,
            onTap: () => setState(() => _tapped = i),
          ),
        ],
        SizedBox(height: widget.compact ? 12 : 16),
        _ReviewCard(
          key: const ValueKey('onboarding-quiz-review'),
          title: title,
          phrases: clue?.quotedPhrases,
          // 原句找不到就用這題原本的重點，不捏造線索。
          body: clue?.shortExplanation ?? items[focus].question.takeaway,
        ),
      ],
    );
  }
}

/// 結果的一列：第幾題、正解是什麼燈、答對或答錯（圖示加字）。整列可點，下方複習卡換成
/// 這一題。
class _SummaryRow extends StatelessWidget {
  const _SummaryRow({
    super.key,
    required this.number,
    required this.question,
    required this.answered,
    required this.solved,
    required this.focused,
    required this.onTap,
  });

  final int number;
  final ChatQuizQuestion question;
  final bool answered;
  final bool solved;

  /// 下方複習卡正在看這一題。
  final bool focused;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final split = splitOnboardingChoice(question.correctChoice.text);
    final light = split?.light.label ?? _QuizSummary.lightLabel(question);
    final color = !answered
        ? AppColors.onBackgroundSecondary.withValues(alpha: 0.7)
        : solved
            ? AppColors.success
            : AppColors.error;
    final verdict = !answered ? '沒作答' : (solved ? '答對' : '答錯');
    final radius = BorderRadius.circular(18);
    return Semantics(
      button: true,
      selected: focused,
      label: '第 $number 題，$light，$verdict',
      onTap: onTap,
      excludeSemantics: true,
      child: Material(
        color: Colors.transparent,
        borderRadius: radius,
        child: InkWell(
          borderRadius: radius,
          onTap: onTap,
          child: AnimatedContainer(
            duration: AppMotion.state,
            curve: AppMotion.easeOut,
            constraints: const BoxConstraints(minHeight: 48),
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 12),
            decoration: BoxDecoration(
              color: focused
                  ? Colors.white.withValues(alpha: 0.06)
                  : Colors.transparent,
              borderRadius: radius,
            ),
            child: Row(
              children: [
                SizedBox(
                  width: 72,
                  child: Text(
                    '第 $number 題',
                    style: AppTypography.bodyMedium.copyWith(
                      color: AppColors.onBackgroundPrimary,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
                if (split != null) ...[
                  _LightDot(light: split.light),
                  const SizedBox(width: 8),
                ],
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
                          ? Icons.check
                          : Icons.close,
                  size: 20,
                  color: color,
                ),
                const SizedBox(width: 8),
                Text(
                  verdict,
                  style: AppTypography.bodyMedium.copyWith(
                    color: solved ? AppColors.onBackgroundSecondary : color,
                    fontWeight: FontWeight.w700,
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

/// 結果頁唯一的複習卡：「再看第 N 題」（全對時「做得好，回顧一個線索」）、畫線的原句、
/// 短解。換題時讀屏念新的內容。短解一行排不下時照 v2.1 參考圖在句號後換行（一句一行）；
/// 哪一句自己排不進一行就照常排滿才換。讀屏念整段原句。
class _ReviewCard extends StatelessWidget {
  const _ReviewCard({
    super.key,
    required this.title,
    required this.phrases,
    required this.body,
  });

  final String title;
  final String? phrases;
  final String body;

  @override
  Widget build(BuildContext context) {
    final phrases = this.phrases;
    return Semantics(
      container: true,
      liveRegion: true,
      child: AnimatedSize(
        duration: AppMotion.state,
        curve: AppMotion.easeOut,
        alignment: Alignment.topCenter,
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: AppColors.coachAccent.withValues(alpha: 0.14),
            borderRadius: BorderRadius.circular(22),
            border: Border.all(
              color: AppColors.coachAccent.withValues(alpha: 0.32),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                key: const ValueKey('onboarding-quiz-review-title'),
                style: AppTypography.titleMedium.copyWith(
                  color: AppColors.coachAccentBright,
                  fontWeight: FontWeight.w800,
                ),
              ),
              if (phrases != null) ...[
                const SizedBox(height: 8),
                Text(
                  phrases,
                  key: const ValueKey('onboarding-quiz-review-phrase'),
                  style: AppTypography.titleLarge.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w800,
                    height: 1.35,
                  ),
                ),
              ],
              const SizedBox(height: 8),
              LayoutBuilder(
                builder: (context, constraints) {
                  final style = AppTypography.bodyMedium.copyWith(
                    color: AppColors.onBackgroundSecondary,
                    height: 1.5,
                  );
                  return Text(
                    breakAfterWhenOverflowing(
                      body,
                      '。',
                      style: DefaultTextStyle.of(context).style.merge(style),
                      maxWidth: constraints.maxWidth,
                      textScaler: MediaQuery.textScalerOf(context),
                    ),
                    key: const ValueKey('onboarding-quiz-review-body'),
                    semanticsLabel: body,
                    style: style,
                  );
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}
