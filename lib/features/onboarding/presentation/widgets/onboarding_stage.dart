// lib/features/onboarding/presentation/widgets/onboarding_stage.dart
//
// onboarding 改版（Bruce 2026-11-02 實作報告 S1、A1）：首尾頁（第 1、4 頁）上方的
// 大圖舞台，補回舊版 9 頁「每頁一個主視覺」的好看之處。
//   - 大圖高度＝這一頁拿到的高度扣掉其他內容的保留高度，夾在 [OnboardingStage.minHero]
//     到每頁的上限之間；低於下限，或系統字級大於 1.15 倍，就回 0，頁面改用 48pt
//     頭像列（改版前的樣子）。
//   - Sydney 直接用首頁 HomeCoachPresence 的姿勢量測：四個姿勢同高、同中心、底邊
//     對齊，換頁時不會忽大忽小。它的淡出遮罩已登記在 DESIGN.md §7。
import 'package:flutter/material.dart';

import '../../../partner/presentation/widgets/home_coach_presence.dart';

class OnboardingStage {
  const OnboardingStage._();

  /// 大圖最矮多高；再矮就不放大圖。
  static const double minHero = 120;

  /// 系統字級超過這個倍數就不放大圖：字一放大，內容本身就要更多高度。
  static const double maxTextScaleForHero = 1.15;

  static bool textEnlarged(BuildContext context) =>
      MediaQuery.textScalerOf(context).scale(1) > maxTextScaleForHero;

  /// 這一頁的大圖要多高；回 0＝不放大圖。[viewportHeight] 是這一頁拿到的高度，
  /// [contentReserve] 是大圖以外的內容大約要多高（每頁各自給，用 proof 截圖校準），
  /// [max] 是這一頁的上限。
  static double heroHeight({
    required double viewportHeight,
    required double contentReserve,
    required double max,
    required double textScale,
  }) {
    if (textScale > maxTextScaleForHero) return 0;
    final room = viewportHeight - contentReserve;
    if (room < minHero) return 0;
    return room > max ? max : room;
  }

  /// [heroHeight] 的便利版：字級從 [context] 讀。
  static double heroHeightOf(
    BuildContext context, {
    required double viewportHeight,
    required double contentReserve,
    required double max,
  }) =>
      heroHeight(
        viewportHeight: viewportHeight,
        contentReserve: contentReserve,
        max: max,
        textScale: MediaQuery.textScalerOf(context).scale(1),
      );
}

/// 頁面上方的 Sydney 大圖：第 1 頁招手（greeting）、第 4 頁比讚（encouragement）。
class OnboardingSydneyHero extends StatelessWidget {
  const OnboardingSydneyHero({
    super.key,
    required this.pose,
    required this.height,
  });

  final HomeCoachPose pose;
  final double height;

  @override
  Widget build(BuildContext context) {
    return HomeCoachPresence(pose: pose, height: height);
  }
}
