// 2026-11-05 真機截圖：「使用 Apple 繼續」字的下半被切掉。
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/core/theme/app_theme.dart';
import 'package:vibesync/features/auth/presentation/widgets/apple_sign_in_button.dart';

void main() {
  for (final scale in [1.0, 1.3]) {
    testWidgets('文字完整不被切，按鈕維持 50 高（字級 $scale）', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(
              textScaler: TextScaler.linear(scale),
            ),
            child: child!,
          ),
          home: Scaffold(
            body: AppleSignInButton(onPressed: () {}),
          ),
        ),
      );

      final paragraph =
          tester.renderObject<RenderParagraph>(find.text('使用 Apple 繼續'));
      final needed = paragraph.getMaxIntrinsicHeight(double.infinity);
      expect(
        paragraph.size.height,
        greaterThanOrEqualTo(needed),
        reason: '版面高 ${paragraph.size.height}，一行需要 $needed',
      );
      expect(tester.getSize(find.byType(ElevatedButton)).height, 50);
    });
  }

  testWidgets('按下會呼叫登入，登入中不能按', (tester) async {
    var taps = 0;
    Widget app(VoidCallback? onPressed) => MaterialApp(
          theme: AppTheme.darkTheme,
          home: Scaffold(body: AppleSignInButton(onPressed: onPressed)),
        );

    await tester.pumpWidget(app(() => taps++));
    await tester.tap(find.byType(ElevatedButton));
    expect(taps, 1);

    await tester.pumpWidget(app(null));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(ElevatedButton), warnIfMissed: false);
    expect(taps, 1);
  });
}
