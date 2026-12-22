// 練習室首局引導（第 15A 至 18 幕）的截圖：真的頁面、控制器與帳號進度走完整條路，只有伺服器是假的；
// 正式中文字型、Tabler 圖示、照片與 Sydney 原圖。輸出在 build/visual_proof/practice_onboarding/。
//
//   flutter test test/visual_proof/practice_onboarding_proof_test.dart
//
// 聊天室那 14 張（16 之後）的訊息時間是現在時間、認識經過跟著隨機的場次編號挑，每次跑出來不會一模一樣，
// 列在 tools/ci/visual-diff/unstable.txt；15A、15B 每次都一樣。位置、大小、操作的檢查在
// test/widget/features/practice_chat/practice_onboarding_test.dart。
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../helpers/onboarding_test_harness.dart';
import '../helpers/practice_onboarding_harness.dart';
import 'proof_support.dart';

const _small = (name: '320x568', size: Size(320, 568), top: 20.0, bottom: 0.0);
const _regular =
    (name: '390x844', size: Size(390, 844), top: 47.0, bottom: 34.0);
const _large = (name: '430x932', size: Size(430, 932), top: 59.0, bottom: 34.0);

void main() {
  setUpAll(() async {
    await loadProofFonts();
    await loadTablerIconFont();
  });

  for (final (device, textScale) in [
    (_small, 1.0),
    (_regular, 1.0),
    (_regular, 1.4),
    (_large, 1.0),
  ]) {
    testWidgets('五幕：${device.name} 字級 $textScale', (tester) async {
      final proof = _Proof(tester, device, textScale);
      await proof.open();
      await proof.capture('15a', guide: '15a', pose: 'greeting');
      await proof.tap('practice-guide-next');
      await proof.capture('15b', guide: '15b', pose: 'greeting');
      await proof.tap('practice-start-chat-cta');
      await proof.capture('16', guide: 'avatar', pose: 'tip');
      await proof.say('嗨 Cindy，看到你是美甲師，最近有什麼熱門款式嗎？', '最近貓眼很紅\n你怎麼會好奇這個？');
      await proof.capture('17', guide: 'temperature', pose: 'thinking');
      for (final (text, reply) in _smallTalk) {
        await proof.say(text, reply);
      }
      await proof.capture('18', guide: 'hint', pose: 'encouragement');
    });
  }

  testWidgets('另外兩張：大頭貼打開的簡介、用過提示的第 5 回合', (tester) async {
    final proof = _Proof(tester, _regular, 1);
    await proof.open();
    await proof.tap('practice-guide-next');
    await proof.tap('practice-start-chat-cta');
    await proof.tap('practice-profile-avatar');
    expect(find.byKey(const ValueKey('practice-profile-sheet')), findsOne);
    await proof.capture('16-profile');
    Navigator.of(
      tester.element(find.byKey(const ValueKey('practice-profile-sheet'))),
    ).pop();
    await tester.pumpAndSettle();

    await proof.say('嗨 Cindy，看到你是美甲師，最近有什麼熱門款式嗎？', '最近貓眼很紅\n你怎麼會好奇這個？');
    for (final (turn, (text, reply)) in _smallTalk.indexed) {
      await proof.say(text, reply);
      if (turn == 0) await proof.tap('practice-hint-button');
    }
    expect(proof.app.state(tester).aiReplyCount, 5);
    await proof.capture('18-hint-used');
  });

  testWidgets('四張 Sydney 都是專案裡的原圖', (tester) async {
    final bytes = <String>{};
    for (final pose in ['greeting', 'tip', 'thinking', 'encouragement']) {
      final asset = 'assets/images/coach/sydney_$pose.png';
      final bundled = (await rootBundle.load(asset)).buffer.asUint8List();
      expect(bundled, File(asset).readAsBytesSync(), reason: asset);
      bytes.add(String.fromCharCodes(bundled));
    }
    expect(bytes, hasLength(4), reason: '四張不同的圖');
  });
}

/// 第 2 至 5 回合。
const _smallTalk = [
  ('因為我姐最近一直在找', '哈哈那她喜歡什麼風格'),
  ('她喜歡簡單一點的', '簡單耐看最好'),
  ('你自己平常也做嗎', '會啊 上班也要好看'),
  ('那你今天是什麼顏色', '今天是裸粉色'),
];

class _Proof {
  _Proof(this.tester, this.device, this.textScale);

  final WidgetTester tester;
  final OnboardingDevice device;
  final double textScale;
  final app = PracticeOnboardingHarness();
  final _root = GlobalKey();

  Future<void> open() async {
    applyDeviceFrame(tester, device, textScale: textScale);
    await app.pumpApp(
      tester,
      theme: ThemeData(fontFamily: 'AppTC', useMaterial3: true),
      builder: (_, child) => RepaintBoundary(
        key: _root,
        child: DefaultTextStyle.merge(
          style: const TextStyle(fontFamily: 'AppTC'),
          child: child!,
        ),
      ),
    );
    await app.openChat(tester);
  }

  Future<void> tap(String key) async {
    await tester.tap(find.byKey(ValueKey(key)));
    await tester.pumpAndSettle();
  }

  Future<void> say(String text, String reply) async {
    app.chat.reply = reply;
    await tester.enterText(find.byType(TextField), text);
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-send-button')));
    // 她連發幾顆時，後面幾顆會隔一下才跳出來。
    await tester.pumpAndSettle(const Duration(milliseconds: 100));
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
  }

  /// 存一張。[guide]、[pose] 是這一幕的氣泡與 Sydney 的圖；沒給＝這一張不該有 Sydney。
  Future<void> capture(String name, {String? guide, String? pose}) async {
    // 照片與 Sydney 要在真的 async 裡解碼。
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 300)),
    );
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull, reason: name);
    final sydney = find.descendant(
      of: find.byKey(const ValueKey('practice-guide-sydney')),
      matching: find.byType(RawImage),
    );
    if (guide == null) {
      expect(sydney, findsNothing, reason: name);
    } else {
      expect(find.byKey(ValueKey('practice-guide-$guide')), findsOne);
      final image = find.ancestor(of: sydney, matching: find.byType(Image));
      expect(
        (tester.widget<Image>(image).image as AssetImage).assetName,
        'assets/images/coach/sydney_$pose.png',
        reason: name,
      );
      expect(tester.widget<RawImage>(sydney).image, isNotNull,
          reason: '$name：圖真的畫出來了');
    }

    final boundary =
        tester.renderObject<RenderRepaintBoundary>(find.byKey(_root));
    // 測試預設把陰影畫成實心色塊，截圖要看真的陰影。
    debugDisableShadows = false;
    _repaintAll(boundary);
    await tester.pump();
    debugDisableShadows = true;
    final scale = textScale == 1 ? '' : '_x$textScale';
    await tester.runAsync(() async {
      final image = await boundary.toImage(pixelRatio: 2);
      final data = await image.toByteData(format: ui.ImageByteFormat.png);
      (File(outPath('practice_onboarding/$name-${device.name}$scale.png'))
            ..createSync(recursive: true))
          .writeAsBytesSync(data!.buffer.asUint8List());
    });
  }

  static void _repaintAll(RenderObject object) {
    object.markNeedsPaint();
    object.visitChildren(_repaintAll);
  }
}
