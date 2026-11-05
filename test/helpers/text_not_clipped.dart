import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

/// [button] 裡的文字拿到的版面高度，要放得下完整一行。
/// 固定高度的按鈕內距太大時，Text 會被擠矮，字的下半就被切掉。
void expectButtonTextNotClipped(WidgetTester tester, Finder button) {
  final text = find.descendant(of: button, matching: find.byType(RichText));
  final paragraph = tester.renderObject<RenderParagraph>(text.first);
  final needed = paragraph.getMaxIntrinsicHeight(double.infinity);
  expect(
    paragraph.size.height,
    greaterThanOrEqualTo(needed),
    reason: '版面高 ${paragraph.size.height}，一行需要 $needed',
  );
}
