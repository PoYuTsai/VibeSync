// test/widget/features/onboarding/onboarding_finish_page_test.dart
//
// onboarding 轉換第 12 步第 4 頁：登入後先做什麼、免費額度、目標存去哪、AI 隱私。
// 這一頁取代原本獨立的隱私頁（R1-4／F5-A7 App Review 揭露）：
//   - 頁面上只有「送第三方 AI」那一句，不列廠商名（避免誤解練習室女孩＝DeepSeek）。
//   - 「看完整說明」打開的 sheet 跟設定頁「AI 與你的隱私」同一段文字，含廠商行與
//     登入前事件先存手機、登入後補送那兩句。
//   - 免費額度的數字只吃 AppConstants。
//   - 2026-11-03 改版（Bruce 2026-11-02 實作報告 A5、D2、D3）：資訊列改成「小標＋內容」
//     兩行；v2.1 參考圖（PR #244 確認）再改成左邊小標、右邊句子，不放圖示，副標淡橘粗體。
//   - 2026-11-23 Eric：三條路徑登入後都先去練習室抽卡，說明與主視覺一律講練習室。
//   - 2026-12 v2.1（分鏡 06）：拿掉免費／付費方案那一整句，副標只剩「點圖鑑裡的角色卡，
//     就能開始練習。」；三條路徑的 06 正文與讀屏都不能出現「翻牌」；額度與目標改成完整句；
//     頂列「練習室」，未登入按鈕「前往登入」、已登入照舊「繼續」。
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/core/constants/ai_privacy_disclosure.dart';
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/theme/app_colors.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/onboarding/data/onboarding_service.dart';
import 'package:vibesync/features/onboarding/domain/onboarding_intent.dart';
import 'package:vibesync/features/onboarding/presentation/screens/onboarding_screen.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_finish_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_stage.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_presence.dart';

import '../../../helpers/chat_quiz_test_content.dart';
import '../../../helpers/onboarding_test_harness.dart';

Future<void> _pumpFinishPage(
  WidgetTester tester, {
  required OnboardingIntent? intent,
  bool hasGoals = false,
  Size size = const Size(390, 900),
}) async {
  await tester.binding.setSurfaceSize(size);
  addTearDown(() => tester.binding.setSurfaceSize(null));
  await tester.pumpWidget(
    MaterialApp(
      home: Builder(
        builder: (context) => Scaffold(
          body: OnboardingFinishPage(
            intent: intent,
            hasGoals: hasGoals,
            onOpenPrivacy: () => showOnboardingPrivacySheet(context),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

late ChatQuizCatalog _catalog;

/// 找一句話：06 資訊列的句子排不進一行時會在逗號後換行，換行不算。
Finder _sentence(String text) => find.byWidgetPredicate(
      (widget) => widget is Text && widget.data?.replaceAll('\n', '') == text,
      description: 'text "$text"（換行不算）',
    );

/// 讀屏樹裡每個節點的 label／value／hint／tooltip（呼叫前要先 ensureSemantics）。
List<String> _semanticsStrings(WidgetTester tester) {
  final root = tester
      .binding.renderViews.first.owner!.semanticsOwner!.rootSemanticsNode!;
  final out = <String>[];
  void visit(SemanticsNode node) {
    final data = node.getSemanticsData();
    out
      ..add(data.label)
      ..add(data.value)
      ..add(data.hint)
      ..add(data.tooltip);
    node.visitChildren((child) {
      visit(child);
      return true;
    });
  }

  visit(root);
  return [
    for (final text in out)
      if (text.isNotEmpty) text
  ];
}

void main() {
  setUpAll(() async {
    _catalog = await loadProductionChatQuizCatalog();
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await OnboardingService.reset();
  });

  group('三條路徑登入後都先去練習室：說法一樣', () {
    for (final intent in [
      OnboardingIntent.analyze,
      OnboardingIntent.opener,
      OnboardingIntent.practice,
    ]) {
      testWidgets(intent.wire, (tester) async {
        await _pumpFinishPage(tester, intent: intent);
        expect(find.text('登入後，先抽一位練習夥伴'), findsOneWidget);
        // v2.1：唯一的副標；免費／付費方案那一整句拿掉了。
        expect(find.text('點圖鑑裡的角色卡，就能開始練習。'), findsOneWidget);
        expect(find.textContaining('翻牌'), findsNothing);
        expect(find.textContaining('付費方案'), findsNothing);
      });
    }

    testWidgets('沒有路徑（不該發生）就用通用說法', (tester) async {
      await _pumpFinishPage(tester, intent: null);
      expect(find.text('登入後就能開始'), findsOneWidget);
    });

    test('標題壓在 12 字內（375 寬也排得進一行）', () {
      for (final intent in [...OnboardingIntent.values, null]) {
        final title = OnboardingFinishPage.nextStepCopy(intent).title;
        expect(title.runes.length, lessThanOrEqualTo(12), reason: title);
      }
    });
  });

  testWidgets('免費額度一列：左邊小標、右邊一句，不放圖示；數字來自 AppConstants', (tester) async {
    await _pumpFinishPage(tester, intent: OnboardingIntent.analyze);

    expect(find.text('免費額度'), findsOneWidget);
    final line = _sentence(
      '每月 ${AppConstants.freeMonthlyLimit} 則，'
      '每天最多 ${AppConstants.freeDailyLimit} 則。',
    );
    expect(line, findsOneWidget);
    // 目前的數字（跟伺服器 _shared/quota.ts 同步）。
    expect(_sentence('每月 30 則，每天最多 15 則。'), findsOneWidget);
    // 同一列：小標在左、句子在右，頂端對齊。
    final label = tester.getRect(find.text('免費額度'));
    final sentence = tester.getRect(line);
    expect(sentence.left, greaterThan(label.right));
    expect(sentence.top, moreOrLessEquals(label.top, epsilon: 0.5));
    expect(find.byIcon(Icons.card_giftcard_outlined), findsNothing);
  });

  testWidgets('副標淡橘粗體（v2.1 參考圖）', (tester) async {
    await _pumpFinishPage(tester, intent: OnboardingIntent.practice);

    final detail = tester.widget<Text>(
      find.text(OnboardingFinishPage.practiceCopy.detail),
    );
    expect(detail.style!.fontWeight, FontWeight.w700);
    expect(
      detail.style!.color,
      Color.lerp(AppColors.ctaStart, Colors.white, 0.7),
    );
  });

  testWidgets('兩列的句子對齊；右欄排不下時在逗號後換行，讀屏念整句', (tester) async {
    final semantics = tester.ensureSemantics();
    await _pumpFinishPage(
      tester,
      intent: OnboardingIntent.analyze,
      hasGoals: true,
      size: const Size(320, 900),
    );

    final quota = tester.getRect(_sentence(OnboardingFinishPage.freeQuotaLine));
    final goals = tester.getRect(_sentence(OnboardingFinishPage.goalsLine));
    expect(goals.left, moreOrLessEquals(quota.left, epsilon: 0.5));
    final shown =
        tester.widget<Text>(_sentence(OnboardingFinishPage.goalsLine)).data!;
    expect(shown, '教練 1:1 會參考，\n可在「關於我」修改。');
    expect(
      find.semantics.byLabel(OnboardingFinishPage.goalsLine),
      findsOneWidget,
    );
    semantics.dispose();
  });

  testWidgets('讀屏樹也沒有「翻牌」與方案說明，副標只念一次', (tester) async {
    final semantics = tester.ensureSemantics();
    for (final intent in [
      OnboardingIntent.analyze,
      OnboardingIntent.opener,
      OnboardingIntent.practice,
    ]) {
      await _pumpFinishPage(tester, intent: intent, hasGoals: true);
      final strings = _semanticsStrings(tester);
      expect(
        strings.where((text) => text.contains('翻牌')),
        isEmpty,
        reason: intent.wire,
      );
      expect(
        strings.where((text) => text.contains('付費方案')),
        isEmpty,
        reason: intent.wire,
      );
      expect(
        strings.where((text) => text.contains('點圖鑑裡的角色卡')),
        hasLength(1),
        reason: intent.wire,
      );
    }
    semantics.dispose();
  });

  group('上方主視覺：三條路徑都放百位女孩拼貼', () {
    for (final intent in [
      OnboardingIntent.analyze,
      OnboardingIntent.opener,
      OnboardingIntent.practice,
    ]) {
      testWidgets(intent.wire, (tester) async {
        await _pumpFinishPage(tester, intent: intent);

        expect(
          find.byKey(const ValueKey('onboarding-finish-practice-collage')),
          findsOneWidget,
        );
        expect(find.byType(OnboardingSydneyHero), findsNothing);
        expect(
          find.byKey(const ValueKey('onboarding-finish-demo')),
          findsNothing,
        );
      });
    }

    testWidgets('沒有路徑（不該發生）：Sydney 比讚', (tester) async {
      await _pumpFinishPage(tester, intent: null);

      expect(
        find.byWidgetPredicate(
          (widget) =>
              widget is OnboardingSydneyHero &&
              widget.pose == HomeCoachPose.encouragement,
        ),
        findsOneWidget,
      );
    });

    testWidgets('系統字級放大：不放大圖，標題靠左', (tester) async {
      tester.platformDispatcher.textScaleFactorTestValue = 1.3;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await _pumpFinishPage(tester, intent: OnboardingIntent.analyze);

      expect(
        find.byKey(const ValueKey('onboarding-finish-practice-collage')),
        findsNothing,
      );
      expect(find.byType(OnboardingSydneyHero), findsNothing);
      expect(
        tester.widget<Text>(find.text('登入後，先抽一位練習夥伴')).textAlign,
        TextAlign.start,
      );
      expect(tester.takeException(), isNull);
    });
  });

  testWidgets('有選目標才出現目標那一行，而且只說教練 1:1 會參考', (tester) async {
    await _pumpFinishPage(tester, intent: OnboardingIntent.analyze);
    // 沒選目標：不留空列（小標、內容都沒有）。
    expect(find.text(OnboardingFinishPage.goalsLabel), findsNothing);
    expect(_sentence(OnboardingFinishPage.goalsLine), findsNothing);
    expect(find.byIcon(Icons.flag_outlined), findsNothing);

    await _pumpFinishPage(
      tester,
      intent: OnboardingIntent.analyze,
      hasGoals: true,
    );
    expect(find.text('你的目標'), findsOneWidget);
    expect(_sentence('教練 1:1 會參考，可在「關於我」修改。'), findsOneWidget);
    expect(find.byIcon(Icons.flag_outlined), findsNothing);
    expect(OnboardingFinishPage.goalsLine, contains('教練 1:1'));
    expect(OnboardingFinishPage.goalsLine, isNot(contains('建議')));
  });

  group('在整條流程裡（OnboardingScreen 的頂列與按鈕）', () {
    for (final intent in [
      OnboardingIntent.analyze,
      OnboardingIntent.opener,
      OnboardingIntent.practice,
    ]) {
      testWidgets('${intent.wire}：頂列「練習室」，正文與讀屏沒有「翻牌」，未登入按「前往登入」',
          (tester) async {
        await pumpOnboardingApp(tester, catalog: _catalog);
        final semantics = tester.ensureSemantics();
        await goToFinishPage(tester, intent);

        expect(find.text(OnboardingScreen.finishTitle), findsOneWidget);
        expect(find.byTooltip('上一頁'), findsOneWidget);
        expect(find.text('點圖鑑裡的角色卡，就能開始練習。'), findsOneWidget);
        expect(find.textContaining('翻牌'), findsNothing);
        expect(
          _semanticsStrings(tester).where((text) => text.contains('翻牌')),
          isEmpty,
        );
        expect(
          find.byKey(const ValueKey('onboarding-bottom-前往登入')),
          findsOneWidget,
        );
        expect(find.text(OnboardingScreen.finishLabel), findsNothing);
        semantics.dispose();
      });
    }

    testWidgets('已登入：按鈕照舊「繼續」，不加登入步驟', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog, signedInUid: 'uid');
      await goToFinishPage(tester, OnboardingIntent.practice);

      expect(
          find.byKey(const ValueKey('onboarding-bottom-繼續')), findsOneWidget);
      expect(find.text(OnboardingScreen.loginLabel), findsNothing);
    });
  });

  group('AI 隱私一行（取代原本獨立的隱私頁）', () {
    testWidgets('頁面上是 onboardingLine＋看完整說明，不列廠商名', (tester) async {
      await _pumpFinishPage(tester, intent: OnboardingIntent.practice);

      expect(
        find.text(
          '${AiPrivacyDisclosure.onboardingLine}。'
          '${OnboardingFinishPage.privacyLinkLabel}',
        ),
        findsOneWidget,
      );
      expect(find.textContaining('第三方 AI'), findsOneWidget);
      expect(find.textContaining('Anthropic'), findsNothing);
      expect(find.textContaining('DeepSeek'), findsNothing);
    });

    testWidgets('看完整說明：sheet 跟設定頁同一段（含廠商行與登入前事件），知道了關掉', (tester) async {
      await _pumpFinishPage(tester, intent: OnboardingIntent.analyze);

      await tester.tap(find.byKey(const ValueKey('onboarding-privacy-link')));
      await tester.pumpAndSettle();

      expect(find.text(AiPrivacyDisclosure.title), findsOneWidget);
      final sheetText = tester.widget<Text>(
        find.byKey(const ValueKey('onboarding-privacy-sheet-text')),
      );
      expect(sheetText.data, AiPrivacyDisclosure.description);
      expect(sheetText.data, contains('Anthropic Claude'));
      expect(sheetText.data, contains('DeepSeek'));
      expect(sheetText.data, contains('還沒登入時的使用事件'));
      expect(sheetText.data, contains('登入後才補送'));
      expect(sheetText.data, contains('每個 AI 功能首次使用前，都會先徵求你的同意'));

      await tester.tap(find.text('知道了'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('onboarding-privacy-sheet-text')),
        findsNothing,
      );
    });

    testWidgets('讀屏：隱私一行點得到，點了打開完整說明（主審 r1 P2）', (tester) async {
      await _pumpFinishPage(tester, intent: OnboardingIntent.analyze);
      final semantics = tester.ensureSemantics();

      await semanticsTap(
        tester,
        find.byKey(const ValueKey('onboarding-privacy-link')),
      );

      expect(
        find.byKey(const ValueKey('onboarding-privacy-sheet-text')),
        findsOneWidget,
      );
      semantics.dispose();
    });

    testWidgets('隱私一行整行都能點（點擊範圍至少 44 高）', (tester) async {
      await _pumpFinishPage(tester, intent: OnboardingIntent.opener);

      final size =
          tester.getSize(find.byKey(const ValueKey('onboarding-privacy-link')));
      expect(size.height, greaterThanOrEqualTo(44));
      expect(size.width, greaterThan(200));
    });

    testWidgets('在整條流程裡也打得開（OnboardingScreen 接好了）', (tester) async {
      await pumpOnboardingApp(tester, catalog: _catalog);
      await goToFinishPage(tester, OnboardingIntent.opener);

      await tester.tap(find.byKey(const ValueKey('onboarding-privacy-link')));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('onboarding-privacy-sheet-text')),
        findsOneWidget,
      );
    });
  });

  testWidgets('小螢幕（375×667）不 overflow', (tester) async {
    await _pumpFinishPage(
      tester,
      intent: OnboardingIntent.practice,
      hasGoals: true,
      size: const Size(375, 667),
    );
    expect(tester.takeException(), isNull);
  });
}
