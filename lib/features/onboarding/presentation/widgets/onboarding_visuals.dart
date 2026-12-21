// lib/features/onboarding/presentation/widgets/onboarding_visuals.dart
//
// onboarding 改版（Bruce 2026-11-02 實作報告 A1、A5、D3）共用的畫面元件：
//   - OnboardingTranscriptBoard：淡紫對話板＋共用 ChatBubble，跟對話分析片段同一套
//     （A 案「LINE 熟悉感」）。第 2 頁測驗情境與第 4 頁示範卡共用。
//   - OnboardingDemoVerdict：第 4 頁「她回我了」的示範判讀卡，一定標「示範」。
//   - OnboardingPracticeCollage：舊版練習頁的百位女孩拼貼（第 1 頁選項卡的小圓章、
//     第 4 頁「還沒有對象」的大圖）。
import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/chat_bubble.dart';
import '../../../analysis/domain/entities/guide_v3_result.dart';
import '../../../analysis/presentation/sections/guide_v3_result_section.dart'
    show GuideV3LightChip, guideV3DecisionTitle;
import '../../data/onboarding_demo.dart';

/// 對話板的一行：我（右邊）或她（左邊）。
typedef OnboardingTranscriptLine = ({bool isMe, String text});

/// 把題庫的情境拆成對話板：「你（情境）：…」是我、「她：…」是她，括號裡的情境
/// （取第一個）變成板子上方置中的小字。有任何一行拆不出來就回 null，呼叫端照舊
/// 顯示整段文字。
({String? situation, List<OnboardingTranscriptLine> lines})?
    parseOnboardingScenario(String scenario) {
  final me = RegExp(r'^你(?:（(.+?)）)?：(.+)$');
  final her = RegExp(r'^她：(.+)$');
  String? situation;
  final lines = <OnboardingTranscriptLine>[];
  for (final raw in scenario.split('\n')) {
    final line = raw.trim();
    if (line.isEmpty) continue;
    final mine = me.firstMatch(line);
    if (mine != null) {
      situation ??= mine.group(1)?.trim();
      lines.add((isMe: true, text: mine.group(2)!.trim()));
      continue;
    }
    final hers = her.firstMatch(line);
    if (hers != null) {
      lines.add((isMe: false, text: hers.group(1)!.trim()));
      continue;
    }
    return null;
  }
  if (lines.isEmpty) return null;
  return (situation: situation, lines: lines);
}

/// 一行字裡要畫線的位置（照先後排好）；有原句找不到、是空字串或彼此重疊回 null，
/// 呼叫端這一行就照原樣顯示。
List<({int start, int end})>? onboardingHighlightRanges(
  String text,
  List<String> phrases,
) {
  final ranges = <({int start, int end})>[];
  for (final phrase in phrases) {
    if (phrase.isEmpty) return null;
    final at = text.indexOf(phrase);
    if (at < 0) return null;
    ranges.add((start: at, end: at + phrase.length));
  }
  ranges.sort((a, b) => a.start.compareTo(b.start));
  for (var i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) return null;
  }
  return ranges;
}

/// 淡紫對話板：圓角 22、黑色柔陰影（和對話分析片段同一組值），泡泡最寬 75% 螢幕寬，
/// 每組第一顆泡泡有尾巴。讀屏怎麼念由呼叫端決定。
class OnboardingTranscriptBoard extends StatelessWidget {
  const OnboardingTranscriptBoard({
    super.key,
    required this.lines,
    this.situation,
    this.compact = false,
    this.highlights = const {},
  }) : plainText = null;

  /// 拆不出對話的情境：同一塊板子，照舊顯示整段文字。
  const OnboardingTranscriptBoard.plain(
    String text, {
    super.key,
    this.compact = false,
  })  : plainText = text,
        lines = const [],
        situation = null,
        highlights = const {};

  final List<OnboardingTranscriptLine> lines;

  /// 板子上方置中的小字（例如「Tinder 配對後」）；null＝不顯示。
  final String? situation;

  /// 短畫面：泡泡上下內距 8 改 6。
  final bool compact;

  final String? plainText;

  /// 要畫線的原句：對話第幾行（0 起算）→ 這一行的原句。預設不畫；原句找不到或重疊
  /// 時這一行照原樣顯示。
  final Map<int, List<String>> highlights;

  /// 線索的樣子：淡橘底＋橘色底線（用字的樣式，不用固定座標畫線，換行也跟著走）。
  static final highlightStyle = TextStyle(
    backgroundColor: AppColors.ctaStart.withValues(alpha: 0.22),
    decoration: TextDecoration.underline,
    decorationColor: AppColors.ctaStart,
    decorationThickness: 2,
  );

  @override
  Widget build(BuildContext context) {
    final maxBubble = MediaQuery.sizeOf(context).width * 0.75;
    final situation = this.situation;
    final plainText = this.plainText;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.transcriptBoard,
        borderRadius: BorderRadius.circular(22),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.12),
            blurRadius: 18,
            offset: const Offset(0, 10),
          ),
        ],
      ),
      child: plainText != null
          ? Text(
              plainText,
              style: AppTypography.bodyMedium.copyWith(
                color: AppColors.glassTextPrimary,
                height: 1.5,
              ),
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (situation != null) ...[
                  Text(
                    situation,
                    textAlign: TextAlign.center,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.glassTextSecondary,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 8),
                ],
                for (final (i, line) in lines.indexed) ...[
                  if (i > 0) const SizedBox(height: 8),
                  Align(
                    alignment: line.isMe
                        ? Alignment.centerRight
                        : Alignment.centerLeft,
                    child: ChatBubble(
                      isMe: line.isMe,
                      tail: i == 0 || lines[i - 1].isMe != line.isMe,
                      maxWidth: maxBubble,
                      padding: EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: compact ? 6 : 8,
                      ),
                      child: _lineText(line.text, highlights[i]),
                    ),
                  ),
                ],
              ],
            ),
    );
  }

  Widget _lineText(String text, List<String>? phrases) {
    final style = AppTypography.bodyMedium.copyWith(
      color: AppColors.glassTextPrimary,
      height: 1.4,
    );
    final ranges = phrases == null || phrases.isEmpty
        ? null
        : onboardingHighlightRanges(text, phrases);
    if (ranges == null) return Text(text, style: style);
    final spans = <TextSpan>[];
    var at = 0;
    for (final range in ranges) {
      if (range.start > at) {
        spans.add(TextSpan(text: text.substring(at, range.start)));
      }
      spans.add(
        TextSpan(
          text: text.substring(range.start, range.end),
          style: highlightStyle,
        ),
      );
      at = range.end;
    }
    if (at < text.length) spans.add(TextSpan(text: text.substring(at)));
    return Text.rich(TextSpan(style: style, children: spans));
  }
}

/// 第 4 頁「她回我了」的示範判讀卡：「示範」標籤＋對話板＋燈號＋局面判讀。燈號晶片與
/// 標題用對話分析畫面的元件與字，跟真的結果長得一樣。
class OnboardingDemoVerdict extends StatelessWidget {
  const OnboardingDemoVerdict({super.key});

  /// 排版用的大約高度（三句都是一行時）；這一頁放不下就改放 Sydney。
  static const double estimatedHeight = 270;

  static const demoLabel = '示範';

  @override
  Widget build(BuildContext context) {
    return Column(
      key: const ValueKey('onboarding-finish-demo'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        // 明示是預錄的櫥窗，不是他的資料。
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(999),
            border: Border.all(
              color: AppColors.ctaStart.withValues(alpha: 0.6),
            ),
          ),
          child: Text(
            demoLabel,
            style: AppTypography.caption.copyWith(color: AppColors.ctaStart),
          ),
        ),
        const SizedBox(height: 8),
        Semantics(
          label: OnboardingDemo.transcriptLabel,
          excludeSemantics: true,
          child: const OnboardingTranscriptBoard(lines: OnboardingDemo.lines),
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            const GuideV3LightChip(light: OnboardingDemo.light),
            const SizedBox(width: 8),
            Text(
              guideV3DecisionTitle(GuideV3Decision.send),
              style: AppTypography.caption.copyWith(
                color: AppColors.onBackgroundSecondary,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        Text(
          OnboardingDemo.judgment,
          style: AppTypography.bodyMedium.copyWith(
            color: AppColors.onBackgroundPrimary,
            height: 1.5,
          ),
        ),
      ],
    );
  }
}

/// 百位女孩拼貼（舊版練習頁 _PracticeGirlsCollageHero 的配方，夥伴稿 2026-08-18）：
/// 圓形裁切的 [grid]×[grid] 女孩照、brandInk 壓暗、中間橘色手把。
class OnboardingPracticeCollage extends StatelessWidget {
  const OnboardingPracticeCollage({
    super.key,
    required this.size,
    this.grid = 4,
    this.dim = 0.70,
    this.iconSize,
    this.semanticLabel,
  });

  final double size;

  /// 每邊幾張。
  final int grid;

  /// 壓暗的程度：照片退成質感底，讓橘色手把當主角。
  final double dim;

  /// 手把圖示大小；null＝拼貼直徑的 38%。
  final double? iconSize;

  /// null＝不進讀屏（第 1 頁選項卡的圓章，讀屏只念卡片的字）。
  final String? semanticLabel;

  static const pageSemanticLabel = '百位練習室女孩的頭像拼貼';

  /// 練習室女孩照的張數（assets/images/practice_girls）。
  static const _poolSize = 100;

  /// 從整批照片等距取 [grid]×[grid] 張，橫跨各種風格；固定不隨機，每次看都一樣，
  /// 也方便截圖比對。
  static List<String> assetsFor(int grid) {
    final count = grid * grid;
    final step = _poolSize ~/ count;
    return [
      for (var i = 0; i < count; i++)
        'assets/images/practice_girls/'
            'practice_girl_${'${i * step + 1}'.padLeft(3, '0')}.jpg',
    ];
  }

  @override
  Widget build(BuildContext context) {
    final assets = assetsFor(grid);
    // 3x 機種一格要幾 px；原圖直接解碼十幾張會白吃記憶體。
    final tilePx = (size / grid * 3).ceil();
    final collage = SizedBox(
      width: size,
      height: size,
      child: ClipOval(
        child: Stack(
          fit: StackFit.expand,
          children: [
            Column(
              children: [
                for (var row = 0; row < grid; row++)
                  Expanded(
                    child: Row(
                      children: [
                        for (var col = 0; col < grid; col++)
                          Expanded(
                            child: Image.asset(
                              assets[row * grid + col],
                              fit: BoxFit.cover,
                              cacheWidth: tilePx,
                              excludeFromSemantics: true,
                            ),
                          ),
                      ],
                    ),
                  ),
              ],
            ),
            ColoredBox(color: AppColors.brandInk.withValues(alpha: dim)),
            Center(
              child: Icon(
                Icons.sports_esports_outlined,
                size: iconSize ?? size * 0.38,
                color: AppColors.ctaStart,
              ),
            ),
          ],
        ),
      ),
    );
    final label = semanticLabel;
    if (label == null) return ExcludeSemantics(child: collage);
    return Semantics(image: true, label: label, child: collage);
  }
}
