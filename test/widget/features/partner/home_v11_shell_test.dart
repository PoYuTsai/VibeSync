// 首頁 v1.1 殼層（規格 §3、§4、§6）：真的 MainShell＋真的首頁。
// - 姿勢：初始等機率；從報告／學習切回首頁 0.1999 換、0.2 不換；再按首頁、
//   捲動、換頁回來、開關面板都不抽。
// - Sydney 只有一份：沒有對象在主視覺卡片裡，有對象／放不下／捲上去在頂欄。
// - 320／390／430 寬 × 1／1.5／2 倍字級：不用捲動就看得到 Sydney 與分析聊天，
//   沒有溢位。
// - 0／1／5／20 位對象：最後一列點得到；載入中不閃錯的空名單。
// - 頂欄設定、「我的對象」的＋。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/features/partner/presentation/screens/partner_list_screen.dart';
import 'package:vibesync/features/partner/presentation/widgets/getting_started_checklist.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_presence.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_stage.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_feature_entries.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_hero_card.dart';
import 'package:vibesync/features/partner/presentation/widgets/partner_list_card.dart';
import 'package:vibesync/features/subscription/presentation/widgets/home_quota_strip.dart';

import '../../../helpers/home_shell_harness.dart';
import '../../../helpers/onboarding_test_harness.dart';

const OnboardingDevice _w320 =
    (name: 'w320', size: Size(320, 568), top: 20, bottom: 0);
const OnboardingDevice _w430 =
    (name: 'w430', size: Size(430, 932), top: 59, bottom: 34);

Finder _pose(HomeCoachPose pose) =>
    find.byKey(ValueKey('home-coach-pose-${pose.name}'));

/// MainShell 交給 Sydney 圖層的姿勢（抽選的結果）。
HomeCoachPose? _logicalPose(WidgetTester tester) => HomeCoachStage.maybePoseOf(
      tester.element(find.byType(PartnerListScreen)),
    );

/// 換姿勢要等新圖解碼好才切（不閃空白）；測試裡要給真的時間解碼。
Future<void> _letPoseImagesLoad(WidgetTester tester) async {
  for (var i = 0; i < 3; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 150)),
    );
    await tester.pump();
  }
}

CoachPlacement? _placement(WidgetTester tester) =>
    debugHomeCoachPlacement(tester.element(find.byType(PartnerListScreen)));

/// 首頁內容可以看到的範圍（頂欄下緣到底部導覽上緣）。
Rect _viewport(WidgetTester tester) => tester.getRect(
      find
          .descendant(
            of: find.byType(PartnerListScreen),
            matching: find.byType(Scrollable),
          )
          .first,
    );

Future<void> _tapNav(WidgetTester tester, String label) async {
  await tester.tap(find.text(label).last);
  await tester.pumpAndSettle();
}

/// 頂欄的 Sydney 人物區（64 × 60，設定鈕左側 12）。
Rect _dock(WidgetTester tester) =>
    tester.getRect(find.byType(HomeCoachDockSlot));

/// 人物圖（含透明留白的整張畫布）的中心落在頂欄人物區裡（人物本身置中，
/// 畫布中心可能偏一點點）。
void _expectInDock(WidgetTester tester, Rect figure) {
  final dock = _dock(tester);
  expect(figure.center.dx, inInclusiveRange(dock.left + 16, dock.right - 16));
  expect(figure.center.dy, greaterThan(dock.top));
  expect(figure.center.dy, lessThan(dock.bottom + figure.height / 2));
}

void main() {
  group('Sydney 姿勢（固定亂數）', () {
    testWidgets('初始姿勢照亂數；再按首頁、捲動、換頁回來、開關面板都不抽', (tester) async {
      final random = ScriptedRandom(ints: [2]);
      final router = await pumpHomeShell(tester, random: random);
      await tester.pumpAndSettle();

      expect(_pose(HomeCoachPose.tip), findsWidgets);
      expect(random.draws, 1);

      await _tapNav(tester, '首頁');
      await tester.drag(find.byType(Scrollable).first, const Offset(0, -200));
      await tester.pumpAndSettle();
      await tester.drag(find.byType(Scrollable).first, const Offset(0, 200));
      await tester.pumpAndSettle();
      // 沒有對象：分析聊天直接換到新增對象頁，再回首頁。
      await tester.tap(find.byKey(kHomeAnalyzeButtonKey));
      await tester.pumpAndSettle();
      expect(find.text('partner-new-screen next=screenshot'), findsOneWidget);
      router.pop();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(GettingStartedChecklist.cardKey));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('關閉'));
      await tester.pumpAndSettle();

      expect(random.draws, 1, reason: '這些操作都不抽');
      expect(_pose(HomeCoachPose.tip), findsWidgets);
      expect(tester.takeException(), isNull);
    });

    testWidgets('從報告切回首頁：0.1999 換成另一個姿勢', (tester) async {
      final random = ScriptedRandom(ints: [0, 0], doubles: [0.1999]);
      await pumpHomeShell(tester, random: random);
      await tester.pumpAndSettle();
      expect(_pose(HomeCoachPose.greeting), findsWidgets);

      await _tapNav(tester, '報告');
      expect(random.draws, 1, reason: '離開首頁不抽');
      await _tapNav(tester, '首頁');

      expect(random.draws, 3);
      expect(_logicalPose(tester), HomeCoachPose.thinking);
      await _letPoseImagesLoad(tester);
      expect(_pose(HomeCoachPose.thinking), findsWidgets);
      expect(_pose(HomeCoachPose.greeting), findsNothing);
    });

    testWidgets('從學習切回首頁：0.2 保持原姿勢', (tester) async {
      final random = ScriptedRandom(ints: [1], doubles: [0.2]);
      await pumpHomeShell(tester, random: random);
      await tester.pumpAndSettle();

      await _tapNav(tester, '學習');
      await _tapNav(tester, '首頁');

      expect(random.draws, 2);
      expect(_logicalPose(tester), HomeCoachPose.thinking);
      expect(_pose(HomeCoachPose.thinking), findsWidgets);
    });

    testWidgets('報告與學習之間切換不抽；回首頁只抽一次', (tester) async {
      final random = ScriptedRandom(ints: [3], doubles: [0.5]);
      await pumpHomeShell(tester, random: random);
      await tester.pumpAndSettle();

      await _tapNav(tester, '報告');
      await _tapNav(tester, '學習');
      await _tapNav(tester, '報告');
      expect(random.draws, 1);
      await _tapNav(tester, '首頁');
      expect(random.draws, 2);
      expect(_logicalPose(tester), HomeCoachPose.encouragement);
      expect(_pose(HomeCoachPose.encouragement), findsWidgets);
    });
  });

  group('Sydney 的位置', () {
    testWidgets('沒有對象（390 寬）：在主視覺卡片裡', (tester) async {
      await pumpHomeShell(tester);
      await tester.pumpAndSettle();

      expect(_placement(tester), CoachPlacement.hero);
      final card = tester.getRect(find.byKey(PartnerListScreen.heroKey));
      final figure = tester.getRect(_pose(HomeCoachPose.greeting).first);
      expect(card.contains(figure.center), isTrue);
      // Sydney 在卡片右側、不壓到標題。
      final title = tester.getRect(find.text(kHomeHeroTitle));
      expect(figure.center.dx, greaterThan(title.right));
    });

    testWidgets('已有對象：在頂欄、設定鈕左側', (tester) async {
      await pumpHomeShell(tester, partners: [homeTestPartner('p1', '小晴')]);
      await tester.pumpAndSettle();

      expect(_placement(tester), CoachPlacement.dock);
      expect(find.byKey(PartnerListScreen.heroKey), findsNothing);
      final dock = _dock(tester);
      final settings = tester.getRect(find.byTooltip('設定'));
      expect(dock.size, const Size(64, 60));
      expect(dock.top, closeTo(iPhone14Frame.top, 0.5));
      expect(settings.left - dock.right, closeTo(12, 0.5));
      _expectInDock(
        tester,
        tester.getRect(_pose(HomeCoachPose.greeting).first),
      );
    });

    testWidgets('短螢幕捲上去交給頂欄，捲回來回到主視覺', (tester) async {
      await pumpHomeShell(tester, frame: iPhoneSEFrame);
      await tester.pumpAndSettle();
      expect(_placement(tester), CoachPlacement.hero);

      await tester.drag(find.byType(Scrollable).first, const Offset(0, -400));
      await tester.pumpAndSettle();
      expect(_placement(tester), CoachPlacement.dock);

      await tester.drag(find.byType(Scrollable).first, const Offset(0, 600));
      await tester.pumpAndSettle();
      expect(_placement(tester), CoachPlacement.hero);
      expect(tester.takeException(), isNull);
    });

    testWidgets('切到其他分頁：頂欄不留 Sydney 也不擋設定', (tester) async {
      await pumpHomeShell(tester, partners: [homeTestPartner('p1', '小晴')]);
      await tester.pumpAndSettle();
      await _tapNav(tester, '報告');

      await tester.tap(find.byTooltip('設定'));
      await tester.pumpAndSettle();
      expect(find.text('settings-screen'), findsOneWidget);
    });
  });

  group('不用捲動就看得到 Sydney 與分析聊天（真字型）', () {
    var fonts = false;
    setUpAll(() async => fonts = await loadOnboardingRealFonts());

    for (final device in [_w320, iPhone14Frame, _w430]) {
      for (final scale in [1.0, 1.5, 2.0]) {
        testWidgets('${device.name} × $scale', (tester) async {
          if (!fonts) return markTestSkipped('找不到繁中字型');
          await pumpHomeShell(
            tester,
            frame: device,
            textScale: scale,
            textStyle: const TextStyle(fontFamily: 'AppTC'),
          );
          await tester.pumpAndSettle();
          expect(tester.takeException(), isNull, reason: '不能溢位');

          final viewport = _viewport(tester);
          final button = tester.getRect(find.byKey(kHomeAnalyzeButtonKey));
          expect(button.top, greaterThanOrEqualTo(viewport.top - 0.5));
          expect(button.bottom, lessThanOrEqualTo(viewport.bottom + 0.5));

          final placement = _placement(tester);
          final figure = tester.getRect(_pose(HomeCoachPose.greeting).first);
          if (placement == CoachPlacement.hero) {
            final card = tester.getRect(find.byKey(PartnerListScreen.heroKey));
            expect(card.bottom, lessThanOrEqualTo(viewport.bottom + 0.5));
            expect(card.contains(figure.center), isTrue);
          } else {
            expect(placement, CoachPlacement.dock);
            _expectInDock(tester, figure);
          }
          // 窄螢幕／放大字級一定改頂欄版；標準寬度預設字級是主視覺。
          if (scale > 1 || device == _w320) {
            expect(placement, CoachPlacement.dock);
          } else {
            expect(placement, CoachPlacement.hero);
          }
        });
      }
    }
  });

  group('對象數量', () {
    for (final count in [0, 1, 5, 20]) {
      testWidgets('$count 位：標題計數、最後一列點得到', (tester) async {
        final partners = [
          for (var i = 1; i <= count; i++) homeTestPartner('p$i', '對象 $i'),
        ];
        await pumpHomeShell(tester, partners: partners);
        await tester.pumpAndSettle();

        expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
        expect(find.byType(HomeFeatureEntries), findsOneWidget);
        if (count == 0) {
          expect(find.byKey(PartnerListScreen.partnersHeaderKey), findsNothing);
          expect(_placement(tester), CoachPlacement.hero);
          return;
        }
        expect(_placement(tester), CoachPlacement.dock);
        expect(
          find.descendant(
            of: find.byKey(PartnerListScreen.partnersHeaderKey),
            matching: find.text('$count'),
          ),
          findsOneWidget,
        );

        final last = find.widgetWithText(PartnerListCard, '對象 $count');
        await tester.scrollUntilVisible(
          last,
          200,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.pumpAndSettle();
        final rect = tester.getRect(last);
        expect(rect.bottom, lessThanOrEqualTo(_viewport(tester).bottom + 0.5));
        expect(_placement(tester), CoachPlacement.dock);

        await tester.tap(find.text('對象 $count'));
        await tester.pumpAndSettle();
        expect(find.text('partner-p$count'), findsOneWidget);
      });
    }

    testWidgets('額度小條在整頁最下面（起步任務之後）', (tester) async {
      await pumpHomeShell(tester, partners: [homeTestPartner('p1', '小晴')]);
      await tester.pumpAndSettle();
      await tester.drag(find.byType(Scrollable).first, const Offset(0, -2000));
      await tester.pumpAndSettle();

      final checklist = tester.getRect(
        find.byKey(GettingStartedChecklist.cardKey),
      );
      final quota = tester.getRect(find.byType(HomeQuotaStrip));
      final lastCard = tester.getRect(find.byType(PartnerListCard).last);
      expect(quota.top, greaterThan(checklist.bottom));
      expect(checklist.top, greaterThan(lastCard.bottom));
    });
  });

  testWidgets('名單載入中：Sydney 與入口照常，不閃空名單、任務與額度', (tester) async {
    await pumpHomeShell(tester, pending: true);
    await tester.pumpAndSettle();

    expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
    expect(find.byType(HomeFeatureEntries), findsOneWidget);
    expect(_placement(tester), isNotNull);
    expect(find.byKey(PartnerListScreen.partnersHeaderKey), findsNothing);
    expect(find.byKey(GettingStartedChecklist.cardKey), findsNothing);
    expect(find.byType(HomeQuotaStrip), findsNothing);
  });

  group('頂欄與我的對象', () {
    testWidgets('頂欄高 60，設定鈕 44 × 44 → 設定頁', (tester) async {
      await pumpHomeShell(tester);
      await tester.pumpAndSettle();

      final settings = find.byTooltip('設定');
      expect(tester.getSize(settings), const Size(44, 44));
      expect(
        tester.getRect(settings).center.dy,
        closeTo(iPhone14Frame.top + 30, 0.5),
      );
      await tester.tap(settings);
      await tester.pumpAndSettle();
      expect(find.text('settings-screen'), findsOneWidget);
    });

    testWidgets('＋：朗讀「新增對象」、44 × 44、到新增對象頁', (tester) async {
      final semantics = tester.ensureSemantics();
      final GoRouter router = await pumpHomeShell(
        tester,
        partners: [homeTestPartner('p1', '小晴')],
      );
      await tester.pumpAndSettle();

      final add = find.byKey(PartnerListScreen.addPartnerKey);
      expect(tester.getSize(add).width, greaterThanOrEqualTo(44));
      expect(tester.getSize(add).height, greaterThanOrEqualTo(44));
      expect(
        tester.getSemantics(add),
        isSemantics(label: '新增對象', isButton: true),
      );
      await tester.tap(add);
      await tester.pumpAndSettle();
      expect(find.text('partner-new-screen next=null'), findsOneWidget);
      expect(router.routerDelegate.currentConfiguration.matches.length, 2);
      semantics.dispose();
    });
  });
}
