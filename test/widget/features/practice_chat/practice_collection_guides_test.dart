// 圖鑑 14 提示層的極端版面（Eric 審 #244 的 P3）：直接擺出提示層，不經過整個圖鑑頁，
// 才能把畫面縮到真的手機不會有的大小。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_collection_guides.dart';

/// 提示層收到的通知，和點擊落到哪裡。
class _CardGuideProbe {
  int dismissed = 0;
  int backgroundTaps = 0;
  final exposed = <bool>[];
}

void main() {
  /// 一張 [card] 大小的假卡片放在左上角（底下其他地方點了算 [_CardGuideProbe.backgroundTaps]），
  /// 上面蓋 14 的提示層；整個畫面是 [screen]。
  Future<_CardGuideProbe> pumpCardGuide(
    WidgetTester tester, {
    required Size screen,
    required Size card,
  }) async {
    await tester.binding.setSurfaceSize(screen);
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final probe = _CardGuideProbe();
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
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => probe.backgroundTaps++,
                  child: SizedBox(
                    height: 2000,
                    child: Align(
                      alignment: Alignment.topLeft,
                      child: SizedBox.fromSize(key: targetKey, size: card),
                    ),
                  ),
                ),
              ),
              Positioned.fill(
                child: CollectionCardGuideOverlay(
                  displayName: 'Alice',
                  targetKey: targetKey,
                  viewportKey: viewportKey,
                  scrollController: controller,
                  onDismiss: () => probe.dismissed++,
                  onTargetChanged: probe.exposed.add,
                ),
              ),
            ],
          ),
        ),
      ),
    );
    // 第一幀結束時量卡片，下一幀才排對話框。
    await tester.pumpAndSettle();
    return probe;
  }

  final bubble = find.byKey(CollectionCardGuideOverlay.bubbleKey);

  String bubbleText(WidgetTester tester) => tester
      .widget<RichText>(
        find.descendant(of: bubble, matching: find.byType(RichText)),
      )
      .text
      .toPlainText();

  testWidgets('畫面極窄（左右各留 16 之後剩 32 寬）：算得出排不下、不丟例外，整層先收起', (tester) async {
    final probe = await pumpCardGuide(
      tester,
      screen: const Size(64, 640),
      card: const Size(24, 40),
    );

    expect(tester.takeException(), isNull);
    expect(bubble, findsNothing);
    expect(probe.exposed, isEmpty);
  });

  testWidgets('對話框旁邊、上下都排不進（只能蓋到卡片）：整層先收起、不擋點擊；畫面變高排得下才出現，不蓋卡', (tester) async {
    const cardRect = Rect.fromLTWH(0, 0, 100, 200);
    final probe = await pumpCardGuide(
      tester,
      screen: const Size(160, 300),
      card: cardRect.size,
    );

    expect(tester.takeException(), isNull);
    expect(bubble, findsNothing);
    expect(probe.exposed, isEmpty, reason: '沒有指著卡片：框、箭頭和讀屏範圍都不出現');
    // 不壓暗、不攔：點卡片外面落到底下，不算收起提示。
    await tester.tapAt(const Offset(130, 250));
    expect(probe.backgroundTaps, 1);
    expect(probe.dismissed, 0);

    // 畫面變高：卡片下方排得下，提示出現、不蓋卡。
    await tester.binding.setSurfaceSize(const Size(160, 600));
    await tester.pumpAndSettle();
    expect(bubble, findsOneWidget);
    expect(probe.exposed, [true]);
    expect(tester.getRect(bubble).overlaps(cardRect), isFalse);
    // 提示在的時候，點卡片外面的空白處只收起提示、不落到底下（對照上面）。
    await tester.tapAt(const Offset(150, 560));
    expect(probe.dismissed, 1);
    expect(probe.backgroundTaps, 1);
  });

  testWidgets('有名字的那句旁邊排不下、上下也放不下：換通用句放卡片旁邊，不收起', (tester) async {
    const cardRect = Rect.fromLTWH(0, 0, 100, 200);
    final probe = await pumpCardGuide(
      tester,
      screen: const Size(298, 300),
      card: cardRect.size,
    );

    expect(bubble, findsOneWidget);
    expect(probe.exposed, [true]);
    expect(
      bubbleText(tester),
      '${CollectionCardGuideOverlay.fallbackLead}\n'
      '${CollectionCardGuideOverlay.action}',
    );
    final rect = tester.getRect(bubble);
    expect(rect.left, greaterThanOrEqualTo(cardRect.right), reason: '放在卡片右邊');
    expect(rect.overlaps(cardRect), isFalse);
  });
}
