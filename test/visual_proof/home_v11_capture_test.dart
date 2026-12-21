// 首頁 v1.1 視覺截圖（規格 §8）：空名單、捲動後頂欄、已有對象、分析面板、任務
// 面板、四個姿勢（主視覺與頂欄縮小版各一組）。輸出在
// build/visual_proof/home_v11_*.png。
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/partner/presentation/widgets/getting_started_checklist.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_presence.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_hero_card.dart';

import '../helpers/home_shell_harness.dart';
import '../helpers/onboarding_test_harness.dart';
import 'proof_support.dart';

const _font = TextStyle(fontFamily: 'AppTC');

Future<void> _settleImages(WidgetTester tester) async {
  await tester.pump(const Duration(milliseconds: 400));
  await tester.runAsync(() => Future<void>.delayed(
        const Duration(milliseconds: 300),
      ));
  await tester.pump(const Duration(milliseconds: 400));
  await tester.runAsync(() => Future<void>.delayed(
        const Duration(milliseconds: 100),
      ));
  await tester.pump();
}

Future<void> _capture(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(key));
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 2.0);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    (File(outPath(name))..createSync(recursive: true))
        .writeAsBytesSync(data!.buffer.asUint8List());
  });
}

/// Tabler 圖示是套件字型，headless 不會自己載，不載就是豆腐方塊。
Future<void> _loadTablerFont() async {
  final pkgs =
      (jsonDecode(File('.dart_tool/package_config.json').readAsStringSync())
          as Map<String, dynamic>)['packages'] as List;
  final root = pkgs.cast<Map<String, dynamic>>().firstWhere(
        (p) => p['name'] == 'flutter_tabler_icons',
      )['rootUri'] as String;
  final ttf = File.fromUri(
    Uri.parse(
      root.endsWith('/') ? root : '$root/',
    ).resolve('assets/fonts/tabler-icons.ttf'),
  );
  await (FontLoader('packages/flutter_tabler_icons/tabler-icons')
        ..addFont(
          Future.value(
            ByteData.view(Uint8List.fromList(ttf.readAsBytesSync()).buffer),
          ),
        ))
      .load();
}

void main() {
  setUpAll(() async {
    await loadProofFonts();
    await _loadTablerFont();
  });

  for (final pose in HomeCoachPose.values) {
    testWidgets('空名單主視覺：${pose.name}', (tester) async {
      final key = GlobalKey();
      await pumpHomeShell(
        tester,
        random: ScriptedRandom(ints: [pose.index]),
        textStyle: _font,
        captureKey: key,
      );
      await _settleImages(tester);
      expect(
        find.byKey(ValueKey('home-coach-pose-${pose.name}')),
        findsWidgets,
      );
      await _capture(tester, key, 'home_v11_empty_${pose.name}.png');
    });
  }

  testWidgets('短螢幕捲到底：Sydney 交給頂欄', (tester) async {
    final key = GlobalKey();
    await pumpHomeShell(
      tester,
      frame: iPhoneSEFrame,
      textStyle: _font,
      captureKey: key,
    );
    await _settleImages(tester);
    await tester.drag(find.byType(Scrollable).first, const Offset(0, -400));
    await _settleImages(tester);
    await _capture(tester, key, 'home_v11_scrolled_topbar.png');
  });

  testWidgets('已有對象', (tester) async {
    final key = GlobalKey();
    await pumpHomeShell(
      tester,
      partners: [
        homeTestPartner('p1', '小晴'),
        homeTestPartner('p2', 'Abby'),
        homeTestPartner('p3', 'Candy'),
      ],
      textStyle: _font,
      captureKey: key,
    );
    await _settleImages(tester);
    await _capture(tester, key, 'home_v11_partners.png');
  });

  // 規格 §8「在縮小版逐一檢查四個姿勢的臉與手勢」：有對象時人物在頂欄。
  for (final pose in HomeCoachPose.values) {
    testWidgets('頂欄縮小版：${pose.name}', (tester) async {
      final key = GlobalKey();
      await pumpHomeShell(
        tester,
        partners: [homeTestPartner('p1', '小晴')],
        random: ScriptedRandom(ints: [pose.index]),
        textStyle: _font,
        captureKey: key,
      );
      await _settleImages(tester);
      expect(
        find.byKey(ValueKey('home-coach-pose-${pose.name}')),
        findsWidgets,
      );
      await _capture(tester, key, 'home_v11_dock_${pose.name}.png');
    });
  }

  testWidgets('分析面板：沒有對象（新對象表單）', (tester) async {
    final key = GlobalKey();
    await pumpHomeShell(tester, textStyle: _font, captureKey: key);
    await _settleImages(tester);
    await tester.tap(find.byKey(kHomeAnalyzeButtonKey));
    await _settleImages(tester);
    await tester.enterText(find.byType(TextField), '小晴');
    await _settleImages(tester);
    await _capture(tester, key, 'home_v11_analyze_sheet.png');
  });

  testWidgets('分析面板：已有對象（先選人）', (tester) async {
    final key = GlobalKey();
    await pumpHomeShell(
      tester,
      partners: [
        homeTestPartner('p1', '小晴'),
        homeTestPartner('p2', 'Abby'),
      ],
      textStyle: _font,
      captureKey: key,
    );
    await _settleImages(tester);
    await tester.tap(find.byKey(kHomeAnalyzeButtonKey));
    await _settleImages(tester);
    await _capture(tester, key, 'home_v11_analyze_chooser.png');
  });

  testWidgets('任務面板（iOS：含鍵盤一項）', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    try {
      final key = GlobalKey();
      await pumpHomeShell(tester, textStyle: _font, captureKey: key);
      await _settleImages(tester);
      await tester.tap(find.byKey(GettingStartedChecklist.cardKey));
      await _settleImages(tester);
      await _capture(tester, key, 'home_v11_task_sheet.png');
    } finally {
      debugDefaultTargetPlatformOverride = null;
    }
  });
}
