// lib/shared/widgets/onboarding_practice_collage.dart
//
// 百位女孩拼貼。新手引導第 1 頁選項卡的圓章與第 4 頁大圖、首頁 v1.1「AI 實戰練習
// 室」捷徑（48pt）與起步任務面板的「去練習室」按鈕（28pt）共用同一個元件：照片固定、
// 順序固定，不隨機也不換成單一女孩。
import 'package:flutter/material.dart';

import '../../core/theme/app_colors.dart';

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
    // 按實際顯示尺寸解碼（一格幾 pt × 螢幕倍率）；原圖直接解碼十幾張會白吃
    // 記憶體。
    final devicePixelRatio = MediaQuery.maybeDevicePixelRatioOf(context) ?? 3;
    final tilePx = (size / grid * devicePixelRatio).ceil();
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
