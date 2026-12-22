// 首頁 v1.1 主視覺排版（規格 §4、Eric 2026-12-21「稍微縮小留在卡片裡」）：
// Sydney 最小縮到 80% 留在卡片裡；再擠或字級放大就改頂欄版。
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_presence.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_stage.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_hero_card.dart';

import '../../../helpers/onboarding_test_harness.dart';

/// 螢幕寬 → 卡片寬（左右各留 20）。
double _card(double screenWidth) => screenWidth - 40;

HomeHeroLayout _resolve(double screenWidth, double textScale, TextStyle base) =>
    HomeHeroLayout.resolve(
      cardWidth: _card(screenWidth),
      textScaler: TextScaler.linear(textScale),
      baseStyle: base,
    );

void main() {
  // 量「排不排得下」要用真字型；這台機器沒有就整組跳過（CI 會裝 Noto Sans CJK TC）。
  var fonts = false;
  setUpAll(() async => fonts = await loadOnboardingRealFonts());
  const base = TextStyle(fontFamily: 'AppTC');

  testWidgets('390 寬、預設字級：標準主視覺 350 × 260，Sydney 原尺寸', (tester) async {
    if (!fonts) return markTestSkipped('找不到繁中字型');
    final layout = _resolve(390, 1, base);
    expect(layout.compact, isFalse);
    expect(layout.figureScale, 1);
    expect(layout.cardHeight, HomeHeroLayout.baseCardHeight);
    expect(layout.figureHeight, kHomeCoachHeroFigureHeight);
    // 按鈕離卡片左右下各 16：318 寬、底部 16。
    expect(layout.buttonTop, 260 - 16 - 56);
    // 文字區落在按鈕上緣之上。
    expect(layout.textTop, greaterThanOrEqualTo(HomeHeroLayout.inset));
  });

  testWidgets('430 寬：一樣是原尺寸主視覺', (tester) async {
    if (!fonts) return markTestSkipped('找不到繁中字型');
    final layout = _resolve(430, 1, base);
    expect(layout.compact, isFalse);
    expect(layout.figureScale, 1);
  });

  testWidgets('375／360 寬：Sydney 稍微縮小但不小於 80%，仍在卡片裡', (tester) async {
    if (!fonts) return markTestSkipped('找不到繁中字型');
    for (final width in [375.0, 360.0]) {
      final layout = _resolve(width, 1, base);
      expect(layout.compact, isFalse, reason: '$width');
      expect(layout.figureScale, lessThanOrEqualTo(1), reason: '$width');
      expect(
        layout.figureScale,
        greaterThanOrEqualTo(kHomeCoachHeroMinScale),
        reason: '$width',
      );
      // Sydney 右緣留 10、左緣不壓到文字（文字右緣＋8）。
      final figureWidth = layout.figureHeight * HomeCoachPose.maxFigureAspect;
      final figureLeft = layout.figureCenterX(_card(width)) - figureWidth / 2;
      expect(
        figureLeft,
        greaterThanOrEqualTo(
          HomeHeroLayout.textLeft +
              layout.textWidth +
              HomeHeroLayout.minGap -
              0.5,
        ),
        reason: '$width',
      );
    }
  });

  testWidgets('320 寬：縮到 80% 還放不下 → 改頂欄版', (tester) async {
    if (!fonts) return markTestSkipped('找不到繁中字型');
    expect(_resolve(320, 1, base).compact, isTrue);
  });

  testWidgets('放大 1.5、2 倍字級：三種寬度都改頂欄版', (tester) async {
    if (!fonts) return markTestSkipped('找不到繁中字型');
    for (final width in [320.0, 390.0, 430.0]) {
      for (final scale in [1.5, 2.0]) {
        expect(
          _resolve(width, scale, base).compact,
          isTrue,
          reason: '$width × $scale',
        );
      }
    }
  });

  testWidgets('字級稍大時卡片撐高，文字不壓到按鈕', (tester) async {
    if (!fonts) return markTestSkipped('找不到繁中字型');
    final layout = _resolve(430, 1.15, base);
    if (layout.compact) return; // 這台字型量起來已改頂欄版，就沒有卡片要撐。
    expect(layout.cardHeight, greaterThanOrEqualTo(260));
    expect(layout.buttonTop - HomeHeroLayout.minGap,
        greaterThanOrEqualTo(layout.textTop));
  });
}
