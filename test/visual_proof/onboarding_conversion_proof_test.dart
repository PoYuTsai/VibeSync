// Visual proof for onboarding（4 頁版；2026-11-03 改版，Bruce 2026-11-02 實作報告 S7）。
// 第 1 頁 Sydney 招手＋三選一／第 2 頁 5 題（第 1 題作答前與答完、6 句的第 3 題、
// 第 5 題答完、結果）／第 3 頁目標＋鏡像卡／
// 第 4 頁三條路徑各自的主視覺＋免費額度＋AI 隱私一行／「看完整說明」sheet。
// 用真機畫框：iPhone 14（390×844，上 47、下 34 安全區）與 iPhone SE（375×667，上 20），
// 另拍系統字級 1.3 倍一組；舊的 390×900 沒有安全區，比真機多出約 140pt。
// Renders the REAL OnboardingScreen and walks the real buttons, asserting the
// target text before every capture so a wrong page can never be eyeballed as
// the right one. 輸出在 build/visual_proof/onboarding/。
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/core/constants/ai_privacy_disclosure.dart';
import 'package:vibesync/features/learning/data/providers/chat_quiz_providers.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_quiz.dart';
import 'package:vibesync/features/onboarding/presentation/screens/onboarding_screen.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_finish_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_intent_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_questionnaire_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_quiz_teaser_page.dart';
import 'package:vibesync/features/user_profile/data/providers/user_profile_providers.dart';

import '../helpers/chat_quiz_test_content.dart';
import '../helpers/onboarding_test_harness.dart';
import 'proof_support.dart';

const _emojiFamily = 'ProofEmoji';

/// 題目裡的 🟢🟡🔴、😭 在無頭環境沒有字型會變豆腐；有 Windows 的 Segoe UI Emoji
/// 或 Linux 的 Noto Color Emoji 就載進來當後備字型（只影響截圖，真機用系統 emoji）。
Future<void> _loadFonts() async {
  await loadProofFonts();
  for (final path in [
    '/mnt/c/Windows/Fonts/seguiemj.ttf',
    '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf',
  ]) {
    final emoji = File(path);
    if (!emoji.existsSync()) continue;
    final bytes = emoji.readAsBytesSync();
    await (FontLoader(_emojiFamily)
          ..addFont(Future.value(ByteData.view(bytes.buffer))))
        .load();
    return;
  }
}

late ChatQuizCatalog _catalog;

ChatQuizQuestion _q(int index) =>
    _catalog.findQuestion(kOnboardingQuizQuestionIds[index])!;

/// 找一句話：06 資訊列的句子排不進一行時會在逗號後換行，換行不算。
Finder _sentence(String text) => find.byWidgetPredicate(
      (widget) => widget is Text && widget.data?.replaceAll('\n', '') == text,
      description: 'text "$text"（換行不算）',
    );

void main() {
  setUpAll(() async {
    await _loadFonts();
    // 題庫從磁碟讀（不經 rootBundle：大 JSON 走 isolate 解碼，fake async 等不到）。
    _catalog = await loadProductionChatQuizCatalog();
  });

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  Future<_Proof> pumpProof(
    WidgetTester tester,
    OnboardingDevice device, {
    double textScale = 1,
  }) async {
    applyDeviceFrame(tester, device, textScale: textScale);
    final rootKey = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          chatQuizCatalogProvider.overrideWith((ref) async => _catalog),
          // 還沒登入（onboarding 的一般情況）：第 4 頁按鈕寫「前往登入」。
          authUserProfileScopeProvider
              .overrideWith((ref) => Stream<String?>.value(null)),
        ],
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: ThemeData(
            fontFamily: 'AppTC',
            fontFamilyFallback: const [_emojiFamily],
            useMaterial3: true,
          ),
          // RepaintBoundary 包住整個 Navigator：「看完整說明」的 sheet 是疊在上面的
          // route，包在 home 裡會拍不到。
          builder: (context, child) => RepaintBoundary(
            key: rootKey,
            child: DefaultTextStyle.merge(
              style: const TextStyle(
                fontFamily: 'AppTC',
                fontFamilyFallback: [_emojiFamily],
              ),
              child: child!,
            ),
          ),
          home: const OnboardingScreen(),
        ),
      ),
    );
    final scale = textScale == 1 ? '' : '_x$textScale';
    final proof = _Proof(tester, rootKey, '${device.name}$scale');
    await proof.settle();
    return proof;
  }

  Future<void> tapVisible(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pumpAndSettle();
    await tester.tap(finder);
  }

  for (final device in [iPhone14Frame, iPhoneSEFrame]) {
    testWidgets('${device.name}：她回我了（答對、選目標、登入後先去練習室、看完整說明）', (tester) async {
      final proof = await pumpProof(tester, device);

      expect(find.text(OnboardingIntentPage.titleLines), findsOneWidget);
      expect(find.text('先逛逛'), findsNothing);
      await proof.capture('p1');

      await tester.tap(find.byKey(const ValueKey('onboarding-intent-analyze')));
      await proof.settle();
      expect(find.text(OnboardingQuizTeaserPage.title), findsOneWidget);
      expect(find.text('第 1 題，共 5 題'), findsOneWidget);
      expect(find.text(_q(0).question), findsOneWidget);
      expect(find.text('配對後的對話示範'), findsOneWidget);
      expect(
          find.byKey(const ValueKey('onboarding-bottom-hint')), findsOneWidget);
      await proof.capture('p2-q1');

      // 第 2 題故意答錯，結果是 4 / 5。
      for (var index = 0; index < kOnboardingQuizQuestionIds.length; index++) {
        final question = _q(index);
        if (index == 2) {
          expect(find.text('那家店我上次去排超久'), findsOneWidget);
          await proof.capture('p2-q3');
        }
        final choice = index == 1
            ? question.choices
                .firstWhere((c) => !question.isCorrectChoice(c.id))
            : question.correctChoice;
        await tapVisible(
          tester,
          find.byKey(ValueKey('onboarding-quiz-choice-${choice.id}')),
        );
        await proof.settle();
        if (index == 0) {
          expect(find.text('答對了，這是綠燈'), findsOneWidget);
          await proof.capture('p2-q1-answered');
          final toggle = find.byKey(
            const ValueKey('onboarding-quiz-full-explanation-toggle'),
          );
          await tapVisible(tester, toggle);
          await proof.settle();
          expect(find.text(question.takeaway), findsOneWidget);
          await proof.capture('p2-q1-expanded');
        }
        if (index == 1) {
          expect(find.text('你選了綠燈，這題是黃燈。'), findsOneWidget);
          await proof.capture('p2-q2-wrong');
        }
        if (index == 2) {
          expect(find.text('答對了，這是紅燈'), findsOneWidget);
          await proof.capture('p2-q3-answered');
        }
        if (index == kOnboardingQuizQuestionIds.length - 1) {
          expect(find.text(OnboardingScreen.seeResultLabel), findsOneWidget);
          await proof.capture('p2-q5-answered');
          await tester.tap(find.text(OnboardingScreen.seeResultLabel));
        } else {
          await tester.tap(find.text(OnboardingScreen.nextQuestionLabel));
        }
        await proof.settle();
      }
      expect(
        tester
            .widget<Text>(find.byKey(const ValueKey('onboarding-quiz-score')))
            .data,
        '4',
      );
      expect(find.text('再看第 2 題'), findsOneWidget);
      expect(find.text(OnboardingScreen.quizResultTitle), findsOneWidget);
      await proof.capture('p2-result');

      await tester.tap(find.text(OnboardingScreen.nextLabel));
      await proof.settle();
      expect(find.text(OnboardingQuestionnairePage.title), findsOneWidget);
      await tapVisible(
        tester,
        find.byKey(const ValueKey('onboarding-goal-softInvite')),
      );
      await proof.settle();
      expect(
        find.byKey(const ValueKey('onboarding-mirror-card')),
        findsOneWidget,
      );
      await proof.capture('p3-goal1');

      await tester.tap(find.text(OnboardingScreen.nextLabel));
      await proof.settle();
      // 2026-11-23 Eric：三條路徑登入後都先去練習室抽卡。
      expect(find.text('登入後，先抽一位練習夥伴'), findsOneWidget);
      expect(_sentence(OnboardingFinishPage.freeQuotaLine), findsOneWidget);
      expect(_sentence(OnboardingFinishPage.goalsLine), findsOneWidget);
      expect(
        find.text(
          '${AiPrivacyDisclosure.onboardingLine}。'
          '${OnboardingFinishPage.privacyLinkLabel}',
        ),
        findsOneWidget,
      );
      expect(find.text(OnboardingScreen.loginLabel), findsOneWidget);
      await proof.capture('p4-analyze');

      if (device == iPhone14Frame) {
        await tester.tap(find.byKey(const ValueKey('onboarding-privacy-link')));
        await proof.settle();
        expect(find.text(AiPrivacyDisclosure.description), findsOneWidget);
        await proof.capture('p4-privacy-sheet');
      }
    });

    testWidgets('${device.name}：還沒有對象、剛配對（直接開始）', (tester) async {
      final proof = await pumpProof(tester, device);

      await tester
          .tap(find.byKey(const ValueKey('onboarding-intent-practice')));
      await proof.settle();
      await tester.tap(find.text(OnboardingScreen.skipQuizLabel));
      await proof.settle();
      expect(find.text('登入後，先抽一位練習夥伴'), findsOneWidget);
      expect(_sentence(OnboardingFinishPage.goalsLine), findsNothing);
      await proof.capture('p4-practice');

      for (var i = 0; i < 3; i++) {
        await tester.tap(find.byTooltip('上一頁'));
        await proof.settle();
      }
      await tester.tap(find.byKey(const ValueKey('onboarding-intent-opener')));
      await proof.settle();
      await tester.tap(find.text(OnboardingScreen.skipQuizLabel));
      await proof.settle();
      expect(find.text('登入後，先抽一位練習夥伴'), findsOneWidget);
      await proof.capture('p4-opener');
    });
  }

  testWidgets('iphone14 系統字級 1.3 倍', (tester) async {
    final proof = await pumpProof(tester, iPhone14Frame, textScale: 1.3);

    expect(find.text('她回我了，\n不知道怎麼接'), findsOneWidget);
    await proof.capture('p1');

    await tester.tap(find.byKey(const ValueKey('onboarding-intent-analyze')));
    await proof.settle();
    expect(find.text(OnboardingQuizTeaserPage.title), findsOneWidget);
    await proof.capture('p2-q1');

    await tester.tap(find.text(OnboardingScreen.skipQuizLabel));
    await proof.settle();
    expect(find.text('登入後，先抽一位練習夥伴'), findsOneWidget);
    await proof.capture('p4-analyze');
  });
}

class _Proof {
  _Proof(this.tester, this.rootKey, this.prefix);

  final WidgetTester tester;
  final GlobalKey rootKey;
  final String prefix;

  Future<void> settle() async {
    await tester.pumpAndSettle();
    // 讓 Sydney 與女孩照在真 async 裡完成 decode，否則截圖是空框。
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 600)),
    );
    await tester.pump();
  }

  Future<void> capture(String name) async {
    await settle();
    expect(tester.takeException(), isNull, reason: '$prefix-$name');
    final boundary = tester.renderObject<RenderRepaintBoundary>(
      find.byKey(rootKey),
    );
    await tester.runAsync(() async {
      final image = await boundary.toImage(pixelRatio: 2.0);
      final data = await image.toByteData(format: ui.ImageByteFormat.png);
      (File(outPath('onboarding/$prefix-$name.png'))
            ..createSync(recursive: true))
          .writeAsBytesSync(data!.buffer.asUint8List());
    });
  }
}
