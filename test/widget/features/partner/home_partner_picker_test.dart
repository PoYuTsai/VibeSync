// test/widget/features/partner/home_partner_picker_test.dart
//
// 首頁「分析聊天」暫時的走法（PR #248 拆分，Eric 2026-12-22）：只換頁、不建資料。
// - 沒有對象：直接到新增對象頁（?next=screenshot，跟 main 的「建立對象卡，開始
//   分析」同一條路），不開面板。
// - 已有對象：開「跟誰聊天？」——「新的對象」在最上面，名單照首頁順序，每列有
//   情境摘要（沒設定的用分析預設值）。點名字到她的對象頁、「新的對象」到新增對象
//   頁，都只推一頁；×、點外面、下滑、系統返回都留在首頁。
// - 名單還在等登入狀態：按了先不動。
// - 窄螢幕＋2 倍字級、20 位對象：面板捲得到最後一位，沒有溢位。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/features/conversation/domain/entities/session_context.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_hero_card.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_partner_picker.dart';

import '../../../helpers/home_shell_harness.dart';
import '../../../helpers/onboarding_test_harness.dart';

const OnboardingDevice _w320 =
    (name: 'w320', size: Size(320, 568), top: 20, bottom: 0);

final _sheetTitle = find.text('跟誰聊天？');

Finder _row(String partnerId) =>
    find.byKey(HomePartnerPickerSheet.partnerKey(partnerId));

int _depth(GoRouter router) =>
    router.routerDelegate.currentConfiguration.matches.length;

List<Partner> _threePartners() => [
      homeTestPartner('p1', '小晴'),
      Partner(
        id: 'p2',
        name: 'Abby',
        createdAt: DateTime(2026, 12, 1),
        updatedAt: DateTime(2026, 12, 1),
        ownerUserId: 'u-home',
        defaultMeetingContext: MeetingContext.inPerson,
        defaultAcquaintanceDuration: AcquaintanceDuration.monthPlus,
        defaultGoal: UserGoal.justChat,
      ),
      homeTestPartner('p3', 'Candy'),
    ];

Future<GoRouter> _openWithPartners(
  WidgetTester tester, {
  List<Partner>? partners,
  OnboardingDevice frame = iPhone14Frame,
  double textScale = 1,
}) async {
  final router = await pumpHomeShell(
    tester,
    partners: partners ?? _threePartners(),
    frame: frame,
    textScale: textScale,
  );
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(kHomeAnalyzeButtonKey));
  await tester.pumpAndSettle();
  expect(_sheetTitle, findsOneWidget);
  return router;
}

void main() {
  testWidgets('沒有對象：直接到新增對象頁（建好卡接著選截圖），不開面板', (tester) async {
    final router = await pumpHomeShell(tester);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(kHomeAnalyzeButtonKey));
    await tester.pumpAndSettle();

    expect(_sheetTitle, findsNothing);
    expect(find.text('partner-new-screen next=screenshot'), findsOneWidget);
    expect(_depth(router), 2, reason: '只推一頁');
  });

  testWidgets('已有對象：先開面板、不換頁；新的對象在最上面，名單照首頁順序', (tester) async {
    final router = await _openWithPartners(tester);

    expect(_depth(router), 1, reason: '開的是面板，不是新頁');
    expect(find.text('選一位，到她的對象頁開始分析。'), findsOneWidget);
    final newTop =
        tester.getTopLeft(find.byKey(HomePartnerPickerSheet.newPartnerKey)).dy;
    final tops = [
      for (final id in ['p1', 'p2', 'p3']) tester.getTopLeft(_row(id)).dy
    ];
    expect(newTop, lessThan(tops[0]));
    expect(tops[0], lessThan(tops[1]));
    expect(tops[1], lessThan(tops[2]));
  });

  testWidgets('每列的情境摘要：設定過照卡上，沒設定的用分析預設值', (tester) async {
    await _openWithPartners(tester);

    String summaryOf(String id) => tester
        .widgetList<Text>(
            find.descendant(of: _row(id), matching: find.byType(Text)))
        .map((t) => t.data)
        .whereType<String>()
        .firstWhere((s) => s.contains('・'));

    expect(summaryOf('p1'), '交友軟體・剛認識・邀約見面');
    expect(summaryOf('p2'), '現實認識・一個月以上・自然聊天');
    expect(summaryOf('p3'), '交友軟體・剛認識・邀約見面');
  });

  testWidgets('點名字：收面板、到她的對象頁，只推一頁', (tester) async {
    final router = await _openWithPartners(tester);

    await tester.tap(_row('p2'));
    await tester.pumpAndSettle();

    expect(_sheetTitle, findsNothing);
    expect(find.text('partner-p2'), findsOneWidget);
    expect(_depth(router), 2, reason: '只推一頁');
  });

  testWidgets('新的對象：到新增對象頁（建好卡接著選截圖），只推一頁', (tester) async {
    final router = await _openWithPartners(tester);

    await tester.tap(find.byKey(HomePartnerPickerSheet.newPartnerKey));
    await tester.pumpAndSettle();

    expect(_sheetTitle, findsNothing);
    expect(find.text('partner-new-screen next=screenshot'), findsOneWidget);
    expect(_depth(router), 2, reason: '只推一頁');
  });

  group('不選就關：留在首頁、不換頁', () {
    final closes = <String, Future<void> Function(WidgetTester)>{
      '×': (tester) => tester.tap(find.byKey(HomePartnerPickerSheet.closeKey)),
      '點外面': (tester) => tester.tapAt(const Offset(20, 80)),
      '向下滑': (tester) => tester.drag(_sheetTitle, const Offset(0, 600)),
      '系統返回': (tester) => tester.binding.handlePopRoute(),
    };
    for (final entry in closes.entries) {
      testWidgets(entry.key, (tester) async {
        final router = await _openWithPartners(tester);

        await entry.value(tester);
        await tester.pumpAndSettle();

        expect(_sheetTitle, findsNothing);
        expect(_depth(router), 1);
        expect(find.textContaining('partner-'), findsNothing);
      });
    }
  });

  testWidgets('名單還在等登入狀態：按了先不動', (tester) async {
    final router = await pumpHomeShell(tester, pending: true);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(kHomeAnalyzeButtonKey));
    await tester.pumpAndSettle();

    expect(_sheetTitle, findsNothing);
    expect(find.textContaining('partner-'), findsNothing);
    expect(_depth(router), 1);
  });

  testWidgets('朗讀：每列是按鈕，名字與摘要一起念', (tester) async {
    final semantics = tester.ensureSemantics();
    await _openWithPartners(tester);

    expect(
      tester.getSemantics(find.byKey(HomePartnerPickerSheet.newPartnerKey)),
      isSemantics(isButton: true, label: '新的對象\n建立對象卡，開始分析'),
    );
    expect(
      tester.getSemantics(_row('p2')),
      isSemantics(isButton: true, label: 'Abby\n現實認識・一個月以上・自然聊天'),
    );
    semantics.dispose();
  });

  testWidgets('窄螢幕＋2 倍字級、20 位對象：捲得到最後一位，沒有溢位', (tester) async {
    final partners = [
      for (var i = 1; i <= 20; i++) homeTestPartner('p$i', '對象$i'),
    ];
    final router = await _openWithPartners(
      tester,
      partners: partners,
      frame: _w320,
      textScale: 2,
    );

    await tester.ensureVisible(_row('p20'));
    await tester.pumpAndSettle();
    await tester.tap(_row('p20'));
    await tester.pumpAndSettle();

    expect(find.text('partner-p20'), findsOneWidget);
    expect(_depth(router), 2);
    expect(tester.takeException(), isNull);
  });
}
