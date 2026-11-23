// lib/features/onboarding/presentation/widgets/onboarding_intent_page.dart
//
// onboarding 第 1 頁「你現在卡在哪一步？」三選一。2026-11-23 Eric：三條登入後都先去
// 練習室抽卡；答案仍記進漏斗（onboarding_intent）與暫存。
// 2026-11-03 改版（Bruce 2026-11-02 實作報告 A1–A3）：上方 Sydney 招手大圖、自我介紹
// 與標題置中、三張卡左邊加圓章、副標改講結果；拿掉「先逛逛」，不想選的人先選一條，
// 第 2、3 頁都能跳過。右上「我有帳號」在 OnboardingScreen 的頂列，不在本頁。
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

  static const title = '你現在卡在哪一步？';

  /// Sydney 自我介紹：配合招手的圖加「嗨，」；品類詞照 docs/positioning.md 用
  /// 「戀愛教練」。
  static const introLine = '嗨，我是 Sydney，你的 AI 戀愛教練';

  /// 三條路徑的字：標題講他現在卡住的那一步，小字講結果、不講功能。[icon] 是 null
  /// 的那張用百位女孩拼貼當圓章。
  static const options = <({
    OnboardingIntent intent,
    String title,
    String subtitle,
    IconData? icon,
    bool featured,
  })>[
    // 2026-11-23 Eric：「還沒有對象，想先練」放最上面、等比放大一點（[featured]）；
    // 三條路徑登入後都先去練習室抽卡（OnboardingScreen.routeForIntent）。
    (
      intent: OnboardingIntent.practice,
      title: '還沒有對象，想先練',
      // 沿用舊版練習頁的「百位風格各異的女孩」；「抽一位」對上登入後的翻牌。
      subtitle: '百位風格各異的女孩，抽一位陪你練',
      icon: null,
      featured: true,
    ),
    (
      intent: OnboardingIntent.analyze,
      title: '她回我了，不知道怎麼接',
      // 「再出手」涵蓋該回、先別回、收尾，不承諾每次都給回覆卡。
      subtitle: '丟對話截圖，看她亮什麼燈再出手',
      icon: Icons.chat_bubble_outline,
      featured: false,
    ),
    (
      intent: OnboardingIntent.opener,
      title: '剛配對，不知道怎麼開口',
      subtitle: '丟她的自介截圖，第一句就不冷場',
      icon: Icons.waving_hand_outlined,
      featured: false,
    ),
  ];

  /// 大圖以外的內容大約多高（自我介紹、標題、三張卡、留白）。放大的那張多約
  /// 20pt（圓章 +12、上下留白 +8），從 390 調成 410。
  static const double contentReserve = 410;

  /// 拿掉「先逛逛」後多出空間，Sydney 上限放到 260（舊版 240）。
  static const double heroMax = 260;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final hero = OnboardingStage.heroHeightOf(
          context,
          viewportHeight: constraints.maxHeight,
          contentReserve: contentReserve,
          max: heroMax,
        );
        final staged = hero > 0;
        return SingleChildScrollView(
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (staged) ...[
                    OnboardingSydneyHero(
                      pose: HomeCoachPose.greeting,
                      height: hero,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      introLine,
                      textAlign: TextAlign.center,
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundSecondary,
                      ),
                    ),
                  ] else ...[
                    const SizedBox(height: 8),
                    const _SydneyIntro(),
                  ],
                  const SizedBox(height: 16),
                  Text(
                    title,
                    textAlign: staged ? TextAlign.center : TextAlign.start,
                    style: AppTypography.headlineMedium.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 24),
                  for (final (index, option) in options.indexed) ...[
                    if (index > 0) const SizedBox(height: 12),
                    _IntentOption(
                      key: ValueKey('onboarding-intent-${option.intent.wire}'),
                      title: option.title,
                      subtitle: option.subtitle,
                      icon: option.icon,
                      featured: option.featured,
                      selected: selected == option.intent,
                      onTap: () => onSelect(option.intent),
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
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
}) {
  if (!maxWidth.isFinite) return text;
  final comma = text.indexOf('，');
  if (comma < 0) return text;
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
  final head = text.substring(0, comma + 1);
  final tail = text.substring(comma + 1);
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
              atComma: 2,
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

/// 一條路徑：整張可點，左邊 48pt 圓章。選過的那張用橘框標出來（按上一頁回來時
/// 看得到）。圓章不進讀屏，讀屏只念標題與副標的原句。[featured] 的那張明顯比另外
/// 兩張大（Eric 2026-11-23 指定的示意圖：圓章 48→60、標題 15→19pt、留白 16→18／20）；
/// 副標排不進一行（iPhone SE）時在逗號後換行，不讓第二行只剩一個字。系統字級放大時
/// 只留大圓章，標題與留白跟另外兩張一樣。
class _IntentOption extends StatelessWidget {
  const _IntentOption({
    super.key,
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.selected,
    required this.onTap,
    this.featured = false,
  });

  static const double badgeSize = 48;
  static const double featuredBadgeSize = 60;

  final String title;
  final String subtitle;

  /// null＝用百位女孩拼貼當圓章。
  final IconData? icon;
  final bool selected;
  final VoidCallback onTap;

  /// 放大的主打卡（目前是「還沒有對象，想先練」）。
  final bool featured;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(featured ? 24 : 22);
    final badge = featured ? featuredBadgeSize : badgeSize;
    final badgeIconSize = featured ? 26.0 : 22.0;
    final textScale = MediaQuery.textScalerOf(context).scale(1);
    // 系統字級放大時字本身已經大了：放大卡只留大圓章，標題與上下留白跟另外兩張一樣，
    // iPhone SE 1.3 倍三張卡才都放得進一頁（PR #123 Codex 主審 P3 補的量測抓到）。
    final roomyFeatured = featured && !OnboardingStage.textEnlarged(context);
    final icon = this.icon;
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
              padding: roomyFeatured
                  ? const EdgeInsets.fromLTRB(18, 20, 12, 20)
                  : const EdgeInsets.fromLTRB(16, 16, 12, 16),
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
                  if (icon == null)
                    OnboardingPracticeCollage(
                      key: const ValueKey('onboarding-intent-practice-collage'),
                      size: badge,
                      grid: 3,
                      dim: 0.55,
                      iconSize: badgeIconSize,
                    )
                  else
                    Container(
                      width: badge,
                      height: badge,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: AppColors.ctaStart.withValues(alpha: 0.14),
                      ),
                      child: Icon(
                        icon,
                        size: badgeIconSize,
                        color: AppColors.ctaStart,
                      ),
                    ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          breakAtCommaWhenEnlarged(title, textScale: textScale),
                          style: (roomyFeatured
                                  ? AppTypography.titleLarge
                                  : AppTypography.titleMedium)
                              .copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 4),
                        LayoutBuilder(
                          builder: (context, constraints) {
                            final style = AppTypography.bodySmall.copyWith(
                              color: AppColors.onBackgroundSecondary
                                  .withValues(alpha: 0.82),
                            );
                            final enlarged = breakAtCommaWhenEnlarged(
                              subtitle,
                              textScale: textScale,
                            );
                            return Text(
                              enlarged != subtitle
                                  ? enlarged
                                  : breakAtCommaWhenOverflowing(
                                      subtitle,
                                      // 量畫面上實際生效的樣式（含繼承的字型）。
                                      style: DefaultTextStyle.of(context)
                                          .style
                                          .merge(style),
                                      maxWidth: constraints.maxWidth,
                                      textScaler:
                                          MediaQuery.textScalerOf(context),
                                    ),
                              style: style,
                            );
                          },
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
