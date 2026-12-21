// lib/features/onboarding/presentation/widgets/onboarding_intent_page.dart
//
// onboarding 第 1 頁（分鏡 01）「今天想從哪裡開始？」三選一。2026-11-23 Eric：三條登入後
// 都先去練習室抽卡；答案仍記進漏斗（onboarding_intent）與暫存。
// 2026-12 v2.1 改版：主標兩行靠左、Sydney 招手圖在右邊；「還沒有對象，想先練」是唯一一張
// 主卡（約 120 高、圓角 24、右邊 3×3 拼貼），另兩條改成有圖示、分隔線與箭頭的列；頁尾一句
// 「先用範例練習，也可以跳過測驗。」。放不下大圖（字級放大或畫面太矮）沿用緊湊版：小頭像
// ＋一句自我介紹。左上 VibeSync 字標與右上「我有帳號」在 OnboardingScreen 的頂列。
// Controlled widget：選了哪一個存在 OnboardingScreen，本頁只負責畫與回報。
import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/pressable_scale.dart';
import '../../../partner/presentation/widgets/home_coach_presence.dart';
import '../../domain/onboarding_intent.dart';
import 'onboarding_stage.dart';
import 'onboarding_visuals.dart';

class OnboardingIntentPage extends StatelessWidget {
  const OnboardingIntentPage({
    super.key,
    required this.selected,
    required this.onSelect,
  });

  /// 上次選的路徑（按上一頁回來時標出來）；還沒選是 null。
  final OnboardingIntent? selected;
  final ValueChanged<OnboardingIntent> onSelect;

  static const title = '今天想從哪裡開始？';

  /// 有大圖時主標固定斷成兩行，左欄窄也不會斷在詞的中間。讀屏念 [title]。
  static const titleLines = '今天想從\n哪裡開始？';

  /// Sydney 自我介紹；品類詞照 docs/positioning.md 用「戀愛教練」。
  static const introLine = '我是 Sydney，你的 AI 戀愛教練。';

  /// 頁尾一句：三條都會先到範例測驗，也都能跳過。
  static const footerLine = '先用範例練習，也可以跳過測驗。';

  /// 三條路徑的字：標題講他現在卡住的那一步，小字講結果、不講功能。[icon] 是 null
  /// 的那張用百位女孩拼貼。[featured] 的那張是主卡，其他兩條是列。副標排不進一行時
  /// 在 [subtitleBreakAfter] 後面換行（沒有就照系統折行），不讓第二行只剩一個字。
  static const options = <({
    OnboardingIntent intent,
    String title,
    String subtitle,
    String? subtitleBreakAfter,
    IconData? icon,
    bool featured,
  })>[
    // 2026-11-23 Eric：「還沒有對象，想先練」放最上面、比另外兩條大（[featured]）；
    // 三條路徑登入後都先去練習室抽卡（OnboardingScreen.routeForIntent）。
    (
      intent: OnboardingIntent.practice,
      title: '還沒有對象，想先練',
      subtitle: '從百位 AI 夥伴中抽一位',
      subtitleBreakAfter: '夥伴中',
      icon: null,
      featured: true,
    ),
    (
      intent: OnboardingIntent.analyze,
      title: '她回我了，不知道怎麼接',
      subtitle: '找出她哪句話值得接',
      subtitleBreakAfter: null,
      icon: Icons.chat_bubble_outline,
      featured: false,
    ),
    (
      intent: OnboardingIntent.opener,
      title: '剛配對，不知道怎麼開口',
      subtitle: '從對話裡找個好聊的話題',
      subtitleBreakAfter: null,
      icon: Icons.waving_hand_outlined,
      featured: false,
    ),
  ];

  /// 大圖以外的內容大約多高（主卡、兩條列與分隔線、頁尾、留白）。主標與自我介紹在
  /// 大圖旁邊，不另外佔高度。
  static const double contentReserve = 370;

  /// Sydney 上限（v2.1 參考圖約 260）。
  static const double heroMax = 260;

  /// 左欄文字與右邊大圖之間的空隙。
  static const double heroGap = 8;

  static final _titleStyle = AppTypography.headlineLarge.copyWith(
    color: Colors.white,
    fontWeight: FontWeight.w800,
    height: 1.3,
  );

  static final _introStyle = AppTypography.bodyMedium.copyWith(
    color: AppColors.onBackgroundSecondary,
    height: 1.5,
  );

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final hero = _heroHeight(context, constraints);
        final staged = hero > 0;
        final featured = options.firstWhere((option) => option.featured);
        final rows = [
          for (final option in options)
            if (!option.featured) option,
        ];
        final divider = Divider(
          height: 1,
          thickness: 1,
          color: Colors.white.withValues(alpha: 0.08),
        );
        return SingleChildScrollView(
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (staged)
                    _StagedHeader(hero: hero)
                  else ...[
                    const SizedBox(height: 8),
                    const _SydneyIntro(),
                    const SizedBox(height: 16),
                    Text(
                      title,
                      key: const ValueKey('onboarding-intent-title'),
                      style: AppTypography.headlineMedium.copyWith(
                        color: Colors.white,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ],
                  const SizedBox(height: 16),
                  _FeaturedOption(
                    key: ValueKey('onboarding-intent-${featured.intent.wire}'),
                    title: featured.title,
                    subtitle: featured.subtitle,
                    subtitleBreakAfter: featured.subtitleBreakAfter,
                    selected: selected == featured.intent,
                    onTap: () => onSelect(featured.intent),
                  ),
                  const SizedBox(height: 8),
                  for (final (index, option) in rows.indexed) ...[
                    if (index > 0)
                      Padding(
                        padding: const EdgeInsets.only(
                          left: _OptionRow.textInset,
                        ),
                        child: divider,
                      ),
                    _OptionRow(
                      key: ValueKey('onboarding-intent-${option.intent.wire}'),
                      title: option.title,
                      subtitle: option.subtitle,
                      icon: option.icon ?? Icons.chevron_right_rounded,
                      selected: selected == option.intent,
                      onTap: () => onSelect(option.intent),
                    ),
                  ],
                  divider,
                  const SizedBox(height: 16),
                  Text(
                    footerLine,
                    key: const ValueKey('onboarding-intent-footer'),
                    textAlign: TextAlign.center,
                    style: AppTypography.bodyMedium.copyWith(
                      color: AppColors.onBackgroundSecondary
                          .withValues(alpha: 0.82),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  /// 大圖多高；0＝用緊湊版。先照這一頁拿到的高度算（[OnboardingStage]），再看寬度：
  /// 左欄至少要排得下主標最長的一行與自我介紹逗號後那半句，排不下就把大圖縮小，縮到
  /// 比下限還小就改用緊湊版。
  double _heroHeight(BuildContext context, BoxConstraints constraints) {
    var hero = OnboardingStage.heroHeightOf(
      context,
      viewportHeight: constraints.maxHeight,
      contentReserve: contentReserve,
      max: heroMax,
    );
    if (hero <= 0 || !constraints.maxWidth.isFinite) return hero;
    final base = DefaultTextStyle.of(context).style;
    final scaler = MediaQuery.textScalerOf(context);
    final comma = introLine.indexOf('，');
    final textWidth = [
      for (final line in titleLines.split('\n'))
        _lineWidth(line, base.merge(_titleStyle), scaler),
      _lineWidth(
          introLine.substring(0, comma + 1), base.merge(_introStyle), scaler),
      _lineWidth(
          introLine.substring(comma + 1), base.merge(_introStyle), scaler),
    ].reduce((a, b) => a > b ? a : b);
    final room = constraints.maxWidth - 48 - heroGap - textWidth;
    final widest = room / HomeCoachPose.greeting.aspectRatio;
    if (widest < hero) hero = widest;
    return hero < OnboardingStage.minHero ? 0 : hero;
  }

  static double _lineWidth(String text, TextStyle style, TextScaler scaler) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: style),
      textDirection: TextDirection.ltr,
      textScaler: scaler,
      maxLines: 1,
    )..layout();
    final width = painter.width;
    painter.dispose();
    return width;
  }
}

/// 有大圖時的上半部：左欄主標兩行＋自我介紹，右邊 Sydney 招手（原圖比例）。
class _StagedHeader extends StatelessWidget {
  const _StagedHeader({required this.hero});

  final double hero;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                OnboardingIntentPage.titleLines,
                key: const ValueKey('onboarding-intent-title'),
                semanticsLabel: OnboardingIntentPage.title,
                style: OnboardingIntentPage._titleStyle,
              ),
              const SizedBox(height: 16),
              LayoutBuilder(
                builder: (context, constraints) => Text(
                  breakAtCommaWhenOverflowing(
                    OnboardingIntentPage.introLine,
                    // 量畫面上實際生效的樣式（含繼承的字型）。
                    style: DefaultTextStyle.of(context)
                        .style
                        .merge(OnboardingIntentPage._introStyle),
                    maxWidth: constraints.maxWidth,
                    textScaler: MediaQuery.textScalerOf(context),
                  ),
                  semanticsLabel: OnboardingIntentPage.introLine,
                  style: OnboardingIntentPage._introStyle,
                ),
              ),
            ],
          ),
        ),
        const SizedBox(width: OnboardingIntentPage.heroGap),
        SizedBox(
          width: hero * HomeCoachPose.greeting.aspectRatio,
          child: OnboardingSydneyHero(
            pose: HomeCoachPose.greeting,
            height: hero,
          ),
        ),
      ],
    );
  }
}

/// 系統字級放大（大於 1.15 倍）時句子會折行：改在第 [atComma] 個逗號後主動換行，
/// 免得斷在詞的中間（例如「再／出手」）或第二行只剩一個字。沒放大、或逗號不夠就
/// 原樣回傳。讀屏要念原句，呼叫端自己帶。
@visibleForTesting
String breakAtCommaWhenEnlarged(
  String text, {
  required double textScale,
  int atComma = 1,
}) {
  if (textScale <= OnboardingStage.maxTextScaleForHero) return text;
  var index = -1;
  for (var i = 0; i < atComma; i++) {
    index = text.indexOf('，', index + 1);
    if (index < 0) return text;
  }
  return '${text.substring(0, index + 1)}\n${text.substring(index + 1)}';
}

/// 一行排不下時改在第一個逗號後換行（例如 iPhone SE 上放大卡的副標），免得第二行
/// 只剩最後一個字。排得下、沒有逗號、或逗號前後任一段自己就排不進一行（硬換行反而
/// 多一行）都原樣回傳。[style] 要傳畫面上實際生效的樣式（含繼承的字型、字距），
/// 量的結果才會跟畫面一致（PR #123 Codex 主審 P3）。
@visibleForTesting
String breakAtCommaWhenOverflowing(
  String text, {
  required TextStyle style,
  required double maxWidth,
  TextScaler textScaler = TextScaler.noScaling,
}) =>
    breakAfterWhenOverflowing(
      text,
      '，',
      style: style,
      maxWidth: maxWidth,
      textScaler: textScaler,
    );

/// [breakAtCommaWhenOverflowing] 的一般版：在第一個 [marker] 後面換行（例如沒有逗號的
/// 副標「從百位 AI 夥伴中抽一位」在「夥伴中」後面斷）。規則一樣：排得下、找不到
/// [marker]、或前後任一段自己就排不進一行都原樣回傳。
@visibleForTesting
String breakAfterWhenOverflowing(
  String text,
  String marker, {
  required TextStyle style,
  required double maxWidth,
  TextScaler textScaler = TextScaler.noScaling,
}) {
  if (!maxWidth.isFinite) return text;
  final at = text.indexOf(marker);
  if (at < 0) return text;
  final end = at + marker.length;
  bool fitsOneLine(String line) {
    final painter = TextPainter(
      text: TextSpan(text: line, style: style),
      textDirection: TextDirection.ltr,
      textScaler: textScaler,
      maxLines: 1,
    )..layout(maxWidth: maxWidth);
    final fits = !painter.didExceedMaxLines;
    painter.dispose();
    return fits;
  }

  if (fitsOneLine(text)) return text;
  final head = text.substring(0, end);
  final tail = text.substring(end);
  if (!fitsOneLine(head) || !fitsOneLine(tail)) return text;
  return '$head\n$tail';
}

/// 放不下大圖時（字級放大或畫面太矮）的自我介紹：Sydney 小頭像＋一句話，第一印象
/// 用品牌教練（2026-08-01 轉化診斷）。
class _SydneyIntro extends StatelessWidget {
  const _SydneyIntro();

  @override
  Widget build(BuildContext context) {
    final textScale = MediaQuery.textScalerOf(context).scale(1);
    return Row(
      children: [
        const _SydneyAvatar(),
        const SizedBox(width: 12),
        Expanded(
          child: Text(
            breakAtCommaWhenEnlarged(
              OnboardingIntentPage.introLine,
              textScale: textScale,
            ),
            semanticsLabel: OnboardingIntentPage.introLine,
            style: AppTypography.bodyMedium.copyWith(
              color: AppColors.onBackgroundSecondary,
            ),
          ),
        ),
      ],
    );
  }
}

/// 從招手圖裁出頭部的圓形頭像。原圖 1023×1537、背景透明：以 7.1 倍縮小
/// （頭部約 340px 寬放進 48pt），水平置中、垂直對準約 26% 高的臉。
class _SydneyAvatar extends StatelessWidget {
  const _SydneyAvatar();

  static const double _size = 48;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      image: true,
      label: 'VibeSync Coach Sydney，欣欣',
      child: Container(
        key: const ValueKey('onboarding-sydney-avatar'),
        width: _size,
        height: _size,
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: Colors.white.withValues(alpha: 0.10),
          border: Border.all(color: Colors.white.withValues(alpha: 0.16)),
        ),
        child: Image.asset(
          'assets/images/coach/sydney_greeting.png',
          scale: 7.1,
          fit: BoxFit.none,
          alignment: const Alignment(0, -0.62),
          filterQuality: FilterQuality.medium,
          excludeFromSemantics: true,
        ),
      ),
    );
  }
}

/// 主卡（分鏡 01 的第一張）：約 120 高、圓角 24，左邊主標＋副標，右邊 3×3 拼貼與箭頭。
/// 整張可點；選過的那張用橘框標出來（按上一頁回來時看得到）。拼貼不進讀屏，讀屏只念
/// 標題與副標的原句。系統字級放大時不撐最小高度，標題在逗號後換行。
class _FeaturedOption extends StatelessWidget {
  const _FeaturedOption({
    super.key,
    required this.title,
    required this.subtitle,
    required this.subtitleBreakAfter,
    required this.selected,
    required this.onTap,
  });

  static const double minHeight = 120;
  static const double collageSize = 60;

  final String title;
  final String subtitle;
  final String? subtitleBreakAfter;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(24);
    final textScale = MediaQuery.textScalerOf(context).scale(1);
    final enlarged = OnboardingStage.textEnlarged(context);
    // 裡面的 InkWell 被 excludeSemantics 排掉了，讀屏的點擊要接在這一層（主審 r1 P2）。
    return Semantics(
      button: true,
      selected: selected,
      label: '$title。$subtitle',
      onTap: onTap,
      excludeSemantics: true,
      child: PressableScale(
        child: Material(
          color: Colors.transparent,
          borderRadius: radius,
          child: InkWell(
            borderRadius: radius,
            onTap: onTap,
            child: AnimatedContainer(
              duration: AppMotion.state,
              curve: AppMotion.easeOut,
              width: double.infinity,
              constraints: BoxConstraints(minHeight: enlarged ? 0 : minHeight),
              alignment: Alignment.centerLeft,
              padding: const EdgeInsets.fromLTRB(20, 16, 12, 16),
              decoration: BoxDecoration(
                color: selected
                    ? AppColors.ctaStart.withValues(alpha: 0.14)
                    : Colors.white.withValues(alpha: 0.06),
                borderRadius: radius,
                border: Border.all(
                  color: selected
                      ? AppColors.ctaStart.withValues(alpha: 0.75)
                      : Colors.white.withValues(alpha: 0.12),
                ),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          breakAtCommaWhenEnlarged(title, textScale: textScale),
                          style: AppTypography.titleLarge.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 4),
                        LayoutBuilder(
                          builder: (context, constraints) {
                            final style = AppTypography.bodyMedium.copyWith(
                              color: AppColors.onBackgroundSecondary,
                            );
                            final marker = subtitleBreakAfter;
                            return Text(
                              marker == null
                                  ? subtitle
                                  : breakAfterWhenOverflowing(
                                      subtitle,
                                      marker,
                                      // 量畫面上實際生效的樣式（含繼承的字型）。
                                      style: DefaultTextStyle.of(context)
                                          .style
                                          .merge(style),
                                      maxWidth: constraints.maxWidth,
                                      textScaler:
                                          MediaQuery.textScalerOf(context),
                                    ),
                              semanticsLabel: subtitle,
                              style: style,
                            );
                          },
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  const OnboardingPracticeCollage(
                    key: ValueKey('onboarding-intent-practice-collage'),
                    size: collageSize,
                    grid: 3,
                    dim: 0.55,
                    iconSize: 26,
                  ),
                  const SizedBox(width: 8),
                  Icon(
                    Icons.chevron_right_rounded,
                    size: 24,
                    color: Colors.white.withValues(alpha: 0.5),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 另外兩條路徑：不套卡片，左邊圖示、中間主標＋副標、右邊箭頭，整列可點（遠大於 44
/// 高）。選過的那條用橘框標出來。系統字級放大時標題在逗號後換行。
class _OptionRow extends StatelessWidget {
  const _OptionRow({
    super.key,
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.selected,
    required this.onTap,
  });

  /// 圖示欄寬＋空隙：兩列之間的分隔線從文字起點畫起。
  static const double textInset = iconSlot + 12 + 8;
  static const double iconSlot = 40;

  final String title;
  final String subtitle;
  final IconData icon;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(18);
    final textScale = MediaQuery.textScalerOf(context).scale(1);
    return Semantics(
      button: true,
      selected: selected,
      label: '$title。$subtitle',
      onTap: onTap,
      excludeSemantics: true,
      child: PressableScale(
        child: Material(
          color: Colors.transparent,
          borderRadius: radius,
          child: InkWell(
            borderRadius: radius,
            onTap: onTap,
            child: AnimatedContainer(
              duration: AppMotion.state,
              curve: AppMotion.easeOut,
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(8, 16, 12, 16),
              decoration: BoxDecoration(
                color: selected
                    ? AppColors.ctaStart.withValues(alpha: 0.14)
                    : Colors.transparent,
                borderRadius: radius,
                border: Border.all(
                  color: selected
                      ? AppColors.ctaStart.withValues(alpha: 0.75)
                      : Colors.transparent,
                ),
              ),
              child: Row(
                children: [
                  SizedBox(
                    width: iconSlot,
                    child: Icon(icon, size: 24, color: AppColors.ctaStart),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          breakAtCommaWhenEnlarged(title, textScale: textScale),
                          style: AppTypography.titleMedium.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          subtitle,
                          style: AppTypography.bodyMedium.copyWith(
                            color: AppColors.onBackgroundSecondary
                                .withValues(alpha: 0.82),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Icon(
                    Icons.chevron_right_rounded,
                    size: 24,
                    color: Colors.white.withValues(alpha: 0.5),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
