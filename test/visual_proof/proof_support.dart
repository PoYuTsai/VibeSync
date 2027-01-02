// Shared support for VibeSync scoped visual-proof screenshots.
//
// All design experimentation lives here — lib/ is NOT touched. "Before" renders
// the real shared warm-theme widgets; "After" renders the Calm* proof variants.
// If Eric/Bruce approve the direction from the screenshots, the Calm* knobs get
// folded into the real shared widgets as a follow-up.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Loads a real Traditional-Chinese face so headless renders aren't tofu.
/// Registered as 'AppTC'; harness wraps content in a DefaultTextStyle so the
/// app's family-less AppTypography styles inherit it (instead of test Ahem).
String _firstExistingPath(List<String> candidates) {
  for (final path in candidates) {
    if (File(path).existsSync()) return path;
  }
  throw StateError('No visual proof asset found in: ${candidates.join(', ')}');
}

String? _fontconfigMatch(String family) {
  if (Platform.isWindows) return null;
  try {
    final result = Process.runSync(
      'fc-match',
      ['--format=%{file}', family],
    );
    if (result.exitCode != 0) return null;
    final path = result.stdout.toString().trim();
    return path.isEmpty ? null : path;
  } on ProcessException {
    return null;
  }
}

String? _flutterSdkRoot() {
  final configured = Platform.environment['FLUTTER_ROOT']?.trim();
  if (configured != null &&
      configured.isNotEmpty &&
      Directory(configured).existsSync()) {
    return configured;
  }

  try {
    final result = Process.runSync(
      Platform.isWindows ? 'where.exe' : 'which',
      ['flutter'],
    );
    if (result.exitCode != 0) return null;
    for (final line in result.stdout.toString().split(RegExp(r'\r?\n'))) {
      final executable = line.trim();
      if (executable.isEmpty || !File(executable).existsSync()) continue;
      final resolved = File(executable).resolveSymbolicLinksSync();
      return File(resolved).parent.parent.path;
    }
  } on ProcessException {
    return null;
  }
  return null;
}

Future<void> loadProofFonts() async {
  // FontLoader 吃 .ttc 集合檔會靜默失敗（載入回報成功、glyph 全豆腐，
  // 2026-08-10 踩到），所以單檔 .ttf/.otf 一律排在 fc-match 的 .ttc 前面。
  final fontconfigTc = _fontconfigMatch('Noto Sans CJK TC');
  final tc = File(_firstExistingPath([
    'C:/Windows/Fonts/NotoSansTC-VF.ttf',
    '/mnt/c/Windows/Fonts/NotoSansTC-VF.ttf',
    '/usr/share/fonts/opentype/noto/NotoSansCJKtc-Regular.otf',
    if (fontconfigTc != null && !fontconfigTc.endsWith('.ttc')) fontconfigTc,
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  ])).readAsBytesSync();
  await (FontLoader('AppTC')..addFont(Future.value(ByteData.view(tc.buffer))))
      .load();
  // Material icons aren't auto-resolved headlessly once a global default font
  // is in play — load the real glyph font so icons aren't tofu.
  final flutterRoot = _flutterSdkRoot();
  final separator = Platform.pathSeparator;
  final mi = File(_firstExistingPath([
    if (flutterRoot != null)
      [
        flutterRoot,
        'bin',
        'cache',
        'artifacts',
        'material_fonts',
        'MaterialIcons-Regular.otf',
      ].join(separator),
    'D:/tools/flutter/bin/cache/artifacts/material_fonts/materialicons-regular.otf',
    'D:/tools/flutter/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
    '/home/eric1/flutter/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
  ])).readAsBytesSync();
  await (FontLoader('MaterialIcons')
        ..addFont(Future.value(ByteData.view(mi.buffer))))
      .load();
}

/// Tabler 圖示是套件字型，headless 不會自己載，不載就是豆腐方塊。
Future<void> loadTablerIconFont() async {
  final packages =
      (jsonDecode(File('.dart_tool/package_config.json').readAsStringSync())
          as Map<String, dynamic>)['packages'] as List;
  final root = packages.cast<Map<String, dynamic>>().firstWhere(
        (package) => package['name'] == 'flutter_tabler_icons',
      )['rootUri'] as String;
  final ttf = File.fromUri(
    Uri.parse(root.endsWith('/') ? root : '$root/')
        .resolve('assets/fonts/tabler-icons.ttf'),
  );
  await (FontLoader('packages/flutter_tabler_icons/tabler-icons')
        ..addFont(Future.value(ByteData.sublistView(ttf.readAsBytesSync()))))
      .load();
}

/// 截圖測試的固定「現在」（issue #202）：畫面上的「幾分鐘前」「昨天 HH:mm」跟著它算，不跟著
/// 真的幾點跑，同一份程式拍出來的截圖才會每次都一樣。
///
/// 用**本地時間**建：相對時間標籤看的是本地的日曆日與時分，這樣換時區跑，標籤也一樣。
/// 假資料的時間一律從它往回推，不要再呼叫 `DateTime.now()`。
final DateTime kProofNow = DateTime(2026, 8, 24, 21, 40);

/// 跟 [testWidgets] 一樣，但整支測試（pumpWidget 與之後每一次重畫）都在固定時鐘 [kProofNow]
/// 底下跑。畫面用 `clock.now()` 取現在；沒包這一層的話，拿到的是測試開始時的真實時間。
void testWidgetsAtProofNow(String description, WidgetTesterCallback body) {
  testWidgets(
    description,
    (tester) => withClock(Clock.fixed(kProofNow), () => body(tester)),
  );
}

/// iPhone 13/14-class logical canvas.
const Size kPhone = Size(390, 844);

Future<void> pumpAndCapture(
  WidgetTester tester, {
  required Widget child,
  required String outPath,
  Size size = kPhone,
  Duration settle = const Duration(milliseconds: 1500),
  Duration rasterDecodeWait = Duration.zero,

  /// 拍照前的最後一手（例如把畫面捲到第二頁）。回傳後才截圖。
  Future<void> Function(WidgetTester tester)? beforeCapture,
}) async {
  await tester.binding.setSurfaceSize(size);
  final rootKey = GlobalKey();
  await tester.pumpWidget(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(fontFamily: 'AppTC', useMaterial3: true),
      home: DefaultTextStyle.merge(
        style: const TextStyle(fontFamily: 'AppTC'),
        child: RepaintBoundary(key: rootKey, child: child),
      ),
    ),
  );
  await tester.pump(settle); // advance any repeating animation to a still frame
  if (rasterDecodeWait > Duration.zero) {
    await tester.runAsync(() => Future<void>.delayed(rasterDecodeWait));
    await tester.pump();
  }
  if (beforeCapture != null) {
    await beforeCapture(tester);
    await tester.pump();
  }
  final boundary = tester.renderObject<RenderRepaintBoundary>(
    find.byKey(rootKey),
  );
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 3.0);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    (File(outPath)..createSync(recursive: true))
        .writeAsBytesSync(data!.buffer.asUint8List());
  });
  await tester.binding.setSurfaceSize(null);
}

String outPath(String name) =>
    '${Directory.current.path}/build/visual_proof/$name';

// ---------------------------------------------------------------------------
// ProofTheme: the only thing that differs between before & after.
// ---------------------------------------------------------------------------

typedef CardBuilder = Widget Function({
  required Widget child,
  EdgeInsetsGeometry padding,
});

class ProofTheme {
  const ProofTheme({
    required this.label,
    required this.background,
    required this.card,
    required this.cardLow,
    required this.cta,
    required this.onBgPrimary,
    required this.onBgSecondary,
    required this.onCardPrimary,
    required this.onCardSecondary,
    required this.onCardHint,
    required this.accent,
    required this.appBarTitleColor,
  });

  final String label;
  final Widget Function(Widget child) background;
  final CardBuilder card; // primary tier — foreground
  final CardBuilder cardLow; // secondary tier — recedes one step
  final Widget Function(String text) cta;
  final Color onBgPrimary;
  final Color onBgSecondary;
  final Color onCardPrimary;
  final Color onCardSecondary;
  final Color onCardHint;
  final Color accent;
  final Color appBarTitleColor;
}
