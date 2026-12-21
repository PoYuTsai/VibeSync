// 圖鑑 14 提示層的極端版面（Eric 審 #244 的 P3）：直接擺出提示層，不經過整個圖鑑頁，
// 才能把畫面縮到真的手機不會有的寬度。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_collection_guides.dart';

void main() {
  /// 一張 [card] 大小的假卡片放在左上角，上面蓋 14 的提示層；整個畫面是 [screen]。
  Future<void> pumpCardGuide(
    WidgetTester tester, {
    required Size screen,
    required Size card,
  }) async {
    await tester.binding.setSurfaceSize(screen);
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final targetKey = GlobalKey();
    final viewportKey = GlobalKey();
    final controller = ScrollController();
    addTearDown(controller.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Stack(
            children: [
              SingleChildScrollView(
                key: viewportKey,
                controller: controller,
                child: Align(
                  alignment: Alignment.topLeft,
                  child: SizedBox.fromSize(key: targetKey, size: card),
                ),
              ),
              Positioned.fill(
                child: CollectionCardGuideOverlay(
                  displayName: 'Alice',
                  targetKey: targetKey,
                  viewportKey: viewportKey,
                  scrollController: controller,
                  onDismiss: () {},
                ),
              ),
            ],
          ),
        ),
      ),
    );
    // 第一幀結束時量到卡片，下一幀才排對話框。
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
  }

  testWidgets('畫面極窄（左右各留 16 之後剩 32 寬）：對話框照樣排得出來，不丟例外', (tester) async {
    await pumpCardGuide(
      tester,
      screen: const Size(64, 640),
      card: const Size(24, 40),
    );

    expect(tester.takeException(), isNull);
    expect(find.byKey(CollectionCardGuideOverlay.bubbleKey), findsOneWidget);
  });
}
