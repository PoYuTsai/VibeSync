// lib/features/partner/presentation/widgets/home_hero_card.dart
//
// 首頁 v1.1 主視覺（還沒有對象時）：「這句怎麼回？」、說明兩行、右側 Sydney、
// 卡內底部的「分析聊天」。390 pt 寬時卡片 350 × 260，Sydney 中心約 x 271、頭頂
// y 15、高 211，下緣淡出在按鈕後面。
//
// 窄螢幕或放大字級（Eric 2026-12-21 選「稍微縮小留在卡片裡」）：Sydney 最多縮到
// 80% 留在卡片裡；再擠就改頂欄版——標題、說明與全寬按鈕照排，Sydney 交給頂欄。
// 判斷只看寬度與字級，不看高度，所以鍵盤升降不會切換版面。
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_icons.dart';
import '../../../../core/theme/app_typography.dart';
import 'home_action_button.dart';
import 'home_coach_presence.dart';
import 'home_coach_stage.dart';

const String kHomeHeroTitle = '這句怎麼回？';
const String kHomeHeroDescription = '用截圖或文字\n找出適合你的回覆';

/// 「分析聊天」按鈕（主視覺內或頂欄版全寬），首頁只會有一顆。
const Key kHomeAnalyzeButtonKey = Key('home_analyze_button');

final TextStyle kHomeHeroTitleStyle = AppTypography.headlineMedium.copyWith(
  fontSize: 28,
  fontWeight: FontWeight.w800,
  height: 1.2,
  color: AppColors.onBackgroundPrimary,
);

final TextStyle kHomeHeroDescriptionStyle = AppTypography.bodyMedium.copyWith(
  fontSize: 15,
  height: 1.47,
  color: AppColors.onBackgroundSecondary,
);

/// 主視覺的排版結果（卡高、Sydney 縮放、文字位置），或改用頂欄版。
@immutable
class HomeHeroLayout {
  const HomeHeroLayout({
    required this.compact,
    required this.cardHeight,
    required this.figureScale,
    required this.textTop,
    required this.textWidth,
  });

  /// true＝Sydney 縮到 80% 還放不下：改頂欄版，Sydney 交給頂欄。
  final bool compact;
  final double cardHeight;
  final double figureScale;
  final double textTop;
  final double textWidth;

  static const double baseCardHeight = 260;

  /// 按鈕與卡片左右、底部的距離。
  static const double inset = 16;
  static const double buttonHeight = 56;
  static const double textLeft = 20;
  static const double titleGap = 10;

  /// 文字與 Sydney 之間、文字與按鈕之間最少留的距離。
  static const double minGap = 8;

  double get figureHeight => kHomeCoachHeroFigureHeight * figureScale;

  double get buttonTop => cardHeight - inset - buttonHeight;

  /// Sydney 的中心 x（卡片座標）：右側留 [kHomeCoachHeroRightInset]。
  double figureCenterX(double cardWidth) =>
      cardWidth -
      kHomeCoachHeroRightInset -
      figureHeight * HomeCoachPose.maxFigureAspect / 2;

  /// [baseStyle] 是畫面上實際的預設字型（DefaultTextStyle），量字才準。
  static HomeHeroLayout resolve({
    required double cardWidth,
    required TextScaler textScaler,
    TextStyle? baseStyle,
  }) {
    final title = _measure(kHomeHeroTitle, kHomeHeroTitleStyle, textScaler,
        baseStyle: baseStyle);
    final description = _measure(
        kHomeHeroDescription, kHomeHeroDescriptionStyle, textScaler,
        baseStyle: baseStyle);
    final textWidth = math.max(title.width, description.width);
    final textHeight = title.height + titleGap + description.height;

    final naturalFigureWidth =
        kHomeCoachHeroFigureHeight * HomeCoachPose.maxFigureAspect;
    final figureRoom =
        cardWidth - textLeft - textWidth - minGap - kHomeCoachHeroRightInset;
    final scale = math.min(1.0, figureRoom / naturalFigureWidth);
    if (scale < kHomeCoachHeroMinScale) {
      return HomeHeroLayout(
        compact: true,
        cardHeight: 0,
        figureScale: 0,
        textTop: 0,
        textWidth: textWidth,
      );
    }

    // 文字要放得進 [inset, 按鈕上緣 - minGap]；放不下就把卡片撐高。
    final cardHeight = math.max(
      baseCardHeight,
      inset + textHeight + minGap + buttonHeight + inset,
    );
    final textBandBottom = cardHeight - inset - buttonHeight - minGap;
    final textTop = inset + (textBandBottom - inset - textHeight) / 2;
    return HomeHeroLayout(
      compact: false,
      cardHeight: cardHeight,
      figureScale: scale,
      textTop: textTop,
      textWidth: textWidth,
    );
  }

  static Size _measure(
    String text,
    TextStyle style,
    TextScaler textScaler, {
    TextStyle? baseStyle,
  }) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: baseStyle?.merge(style) ?? style),
      textDirection: TextDirection.ltr,
      textScaler: textScaler,
    )..layout();
    final size = painter.size;
    painter.dispose();
    // 量出來的寬度留 1 pt 餘裕，避免次像素差讓實際排版換行。
    return Size(size.width.ceilToDouble() + 1, size.height.ceilToDouble());
  }
}

/// 主視覺卡片：標題、說明、Sydney（主視覺位置）、卡內「分析聊天」。
class HomeHeroCard extends StatelessWidget {
  const HomeHeroCard({
    super.key,
    required this.layout,
    required this.cardWidth,
    required this.pose,
    required this.onAnalyze,
    this.dockRequested,
  });

  final HomeHeroLayout layout;
  final double cardWidth;
  final HomeCoachPose pose;
  final VoidCallback onAnalyze;

  /// 頁面捲到 Sydney 頭頂快進頂欄時為 true，由 Sydney 圖層接手交接。
  final ValueListenable<bool>? dockRequested;

  @override
  Widget build(BuildContext context) {
    return Container(
      height: layout.cardHeight,
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topRight,
          end: Alignment.bottomLeft,
          colors: [
            AppColors.brandSurface2.withValues(alpha: 0.96),
            AppColors.brandSurface.withValues(alpha: 0.92),
          ],
        ),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.22),
            blurRadius: 24,
            offset: const Offset(0, 14),
          ),
        ],
      ),
      child: Stack(
        children: [
          Positioned(
            left: HomeHeroLayout.textLeft,
            top: layout.textTop,
            width: layout.textWidth,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Semantics(
                  header: true,
                  child: Text(
                    kHomeHeroTitle,
                    softWrap: false,
                    style: kHomeHeroTitleStyle,
                  ),
                ),
                const SizedBox(height: HomeHeroLayout.titleGap),
                Text(
                  kHomeHeroDescription,
                  softWrap: false,
                  style: kHomeHeroDescriptionStyle,
                ),
              ],
            ),
          ),
          // Sydney 在按鈕底下：下緣淡出在按鈕後面。
          Positioned.fill(
            child: HomeCoachHeroSlot(
              pose: pose,
              figureHeight: layout.figureHeight,
              centerX: layout.figureCenterX(cardWidth),
              dockRequested: dockRequested,
            ),
          ),
          Positioned(
            left: HomeHeroLayout.inset,
            right: HomeHeroLayout.inset,
            bottom: HomeHeroLayout.inset,
            child: HomeAnalyzeButton(onPressed: onAnalyze),
          ),
        ],
      ),
    );
  }
}

/// 頂欄版的標題與說明（Sydney 在頂欄）。
class HomeCompactHeading extends StatelessWidget {
  const HomeCompactHeading({super.key});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(
          header: true,
          child: Text(kHomeHeroTitle, style: kHomeHeroTitleStyle),
        ),
        const SizedBox(height: 8),
        Text(
          kHomeHeroDescription.replaceAll('\n', ''),
          style: kHomeHeroDescriptionStyle,
        ),
      ],
    );
  }
}

/// 「分析聊天」：56 pt、18 字，主視覺內寬 318、頂欄版全寬。
class HomeAnalyzeButton extends StatelessWidget {
  const HomeAnalyzeButton({super.key, required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return HomeActionButton(
      key: kHomeAnalyzeButtonKey,
      label: '分析聊天',
      icon: TablerIcons.message_star,
      height: HomeHeroLayout.buttonHeight,
      fontSize: 18,
      onPressed: onPressed,
    );
  }
}
