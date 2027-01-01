// 練習室首局引導的聊天頁（第 15A 至 18 幕）：真的頁面、控制器、帳號進度與場次邏輯，只有伺服器、登入的人
// 與手機上的儲存是假的。
//
// 標題的 QA 編號對應規格第 7 節的驗收清單。帳號、開局、回合與顯示權的規則另有單元測試：
// `practice_guide_policy_test.dart`、`practice_guide_providers_test.dart`、`practice_chat_first_setup_test.dart`；
// 整頁截圖在 `test/visual_proof/practice_onboarding_proof_test.dart`。
import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart'
    show kPracticeBlockedReplyText;
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_acquaintance_origin.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_catalog.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_guide_overlay.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';

import '../../../helpers/onboarding_test_harness.dart';
import '../../../helpers/practice_onboarding_harness.dart';

const _cindy = PracticeOnboardingHarness.cindy;
const _girlN = 'practice_girl_001';
const _girlSr = 'practice_girl_004';

const _next = ValueKey('practice-guide-next');
const _dismiss = ValueKey('practice-guide-dismiss');
const _sydney = ValueKey('practice-guide-sydney');
const _cta = ValueKey('practice-start-chat-cta');
const _lockLine = ValueKey('practice-first-setup-lock');
const _avatar = ValueKey('practice-profile-avatar');
const _profileSheet = ValueKey('practice-profile-sheet');
const _meter = ValueKey('practice-temperature-meter');
const _hintButton = ValueKey('practice-hint-button');
const _hold = ValueKey('practice-account-hold');

const _regular =
    (name: '390x844', size: Size(390, 844), top: 47.0, bottom: 34.0);

/// 要量版面的四種畫面，和各自鍵盤的高度。
const _screens = <(OnboardingDevice, double keyboard)>[
  ((name: '320x568', size: Size(320, 568), top: 20, bottom: 0), 253),
  ((name: '375x667', size: Size(375, 667), top: 20, bottom: 0), 260),
  (_regular, 336),
  ((name: '430x932', size: Size(430, 932), top: 59, bottom: 34), 346),
];

const _failure = PracticeInvokeResponse(status: 503, data: {'error': 'busy'});

/// [name]：15a、15b、avatar、temperature、hint。
Finder _bubble(String name) => find.byKey(ValueKey('practice-guide-$name'));

Finder _within(String bubble, String text) =>
    find.descendant(of: _bubble(bubble), matching: find.text(text));

/// 畫面上有哪幾個教學氣泡。
List<String> _bubbles() => [
      for (final name in ['15a', '15b', 'avatar', 'temperature', 'hint'])
        if (_bubble(name).evaluate().isNotEmpty) name,
    ];

/// Sydney 現在用哪一張圖；不在畫面上是 null。
String? _pose(WidgetTester tester) {
  final image = find.descendant(
    of: find.byKey(_sydney),
    matching: find.byType(Image),
  );
  if (image.evaluate().isEmpty) return null;
  final asset = tester.widget<Image>(image).image as AssetImage;
  return asset.assetName.split('/').last;
}

void main() {
  late PracticeOnboardingHarness h;
  var fonts = false;

  setUpAll(() async => fonts = await loadOnboardingRealFonts());
  setUp(() => h = PracticeOnboardingHarness());

  /// 掛上 App 並點 [profileId] 那張卡。
  Future<void> open(
    WidgetTester tester, {
    OnboardingDevice device = _regular,
    double textScale = 1,
    String profileId = _cindy,
  }) async {
    applyDeviceFrame(tester, device, textScale: textScale);
    await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
    await h.openChat(tester, profileId: profileId);
  }

  Future<void> tapKey(WidgetTester tester, Key key) async {
    await tester.tap(find.byKey(key));
    await tester.pumpAndSettle();
  }

  /// 走完資料卡的兩步，進到輸入畫面。
  Future<void> enterChat(WidgetTester tester) async {
    await tapKey(tester, _next);
    await tapKey(tester, _cta);
  }

  Future<void> send(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-send-button')));
  }

  /// 送一句並等她回完。
  Future<void> say(WidgetTester tester, [String text = '妳今天忙嗎']) async {
    await send(tester, text);
    await tester.pumpAndSettle();
  }

  Future<void> sayTimes(WidgetTester tester, int turns) async {
    for (var i = 0; i < turns; i++) {
      await say(tester, '第 ${i + 1} 句');
    }
  }

  /// 退回首頁替身，再點 [profileId] 那張卡。
  Future<void> reopen(
    WidgetTester tester, {
    String? profileId = _cindy,
  }) async {
    h.router.pop();
    await tester.pumpAndSettle();
    await h.openChat(tester, profileId: profileId);
  }

  void setKeyboard(
    WidgetTester tester,
    double height, {
    OnboardingDevice device = _regular,
  }) {
    tester.view.viewInsets = FakeViewPadding(bottom: height * 3);
    tester.view.padding = FakeViewPadding(
      top: device.top * 3,
      bottom: height > 0 ? 0 : device.bottom * 3,
    );
  }

  bool hintUsable(WidgetTester tester) =>
      tester.widget<TextButton>(find.byKey(_hintButton)).onPressed != null;

  /// 切出去再回到前景。
  Future<void> leaveAndReturn(WidgetTester tester) async {
    for (final state in const [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
      AppLifecycleState.hidden,
      AppLifecycleState.inactive,
      AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pumpAndSettle();
  }

  // ── 資料卡：15A、15B ────────────────────────────────────────────────

  group('第一局的難度與模式固定', () {
    for (final (rarity, profileId) in const [
      ('N', _girlN),
      ('R', _cindy),
      ('SR', _girlSr),
    ]) {
      testWidgets('QA01 $rarity 卡：兩排每一顆都改不動，直接叫控制器也一樣', (tester) async {
        await open(tester, profileId: profileId);
        final options = [
          for (final preference in PracticeDifficultyPreference.values)
            'practice-difficulty-${preference.name}',
          for (final mode in PracticeLearningMode.values)
            'practice-learning-mode-${mode.name}',
        ];
        double brightness(String option) => tester
            .widget<Text>(find
                .descendant(
                  of: find.byKey(ValueKey(option)),
                  matching: find.byType(Text),
                )
                .first)
            .style!
            .color!
            .a;
        expect(
          options.where((option) => brightness(option) > 0.5),
          ['practice-difficulty-normal', 'practice-learning-mode-beginner'],
          reason: '只有選中的兩格亮著，其他淡掉',
        );

        Future<void> tryEverything(String at) async {
          for (final option in options) {
            await tester.tap(find.byKey(ValueKey(option)), warnIfMissed: false);
            await tester.pump(const Duration(milliseconds: 300));
          }
          final controller = h.controller(tester);
          controller
              .setDifficultyPreference(PracticeDifficultyPreference.challenge);
          await controller
              .setPracticeLearningMode(PracticeLearningMode.standard);
          await controller.setPracticeLearningMode(PracticeLearningMode.game);
          await tester.pumpAndSettle();
          final state = h.state(tester);
          expect(
            (state.difficultyPreference, state.difficulty, state.learningMode),
            (
              PracticeDifficultyPreference.normal,
              'normal',
              PracticeLearningMode.beginner,
            ),
            reason: at,
          );
          expect(find.byKey(_lockLine), findsOneWidget, reason: at);
          // Game 的說明也不從這裡開。
          expect(
            find.byKey(const ValueKey('practice-game-intro-sheet')),
            findsNothing,
            reason: at,
          );
          expect(
            find.byKey(const ValueKey('practice-game-intro-info')),
            findsNothing,
            reason: at,
          );
        }

        await tryEverything('第一步');
        await tapKey(tester, _next);
        await tryEverything('第二步');
        await tapKey(tester, _cta);
        await reopen(tester, profileId: profileId);
        expect(_bubbles(), isEmpty);
        await tryEverything('兩步都走完、還沒收到回覆');
        expect(h.guide.requests.join(' '), isNot(contains('preference')));
      });
    }

    testWidgets('QA02 第一步：開聊鈕按不到；「下一步」只換到第二步，連點也不開聊', (tester) async {
      await open(tester);
      expect(_bubbles(), ['15a']);
      final cta = tester.getRect(find.byKey(_cta));
      for (final spot in [cta.center, cta.centerLeft, cta.centerRight]) {
        await tester.tapAt(Offset(
          spot.dx.clamp(cta.left + 6, cta.right - 6),
          spot.dy,
        ));
        await tester.pumpAndSettle();
      }
      expect(_bubbles(), ['15a']);

      final next = tester.getCenter(find.byKey(_next));
      await tester.tapAt(next);
      await tester.tapAt(next);
      await tester.pumpAndSettle();
      expect(_bubbles(), ['15b']);
      expect(find.byType(TextField), findsNothing);
      expect(h.guide.row('user-a')!.setupStep, PracticeGuideSetupStep.start);
      expect(h.chat.bodies, isEmpty);
    });

    for (final (where, at) in const [('左邊', 0.06), ('中間', 0.5), ('圖示', 0.62)]) {
      testWidgets('QA02 第二步：按原按鈕的$where，連點兩下只進一次輸入畫面', (tester) async {
        await open(tester);
        await tapKey(tester, _next);
        final haptics = <Object?>[];
        final messenger = tester.binding.defaultBinaryMessenger;
        messenger.setMockMethodCallHandler(SystemChannels.platform,
            (call) async {
          if (call.method == 'HapticFeedback.vibrate') {
            haptics.add(call.arguments);
          }
          return null;
        });
        addTearDown(
          () =>
              messenger.setMockMethodCallHandler(SystemChannels.platform, null),
        );
        final cta = tester.getRect(find.byKey(_cta));
        final spot = Offset(cta.left + cta.width * at, cta.center.dy);
        await tester.tapAt(spot);
        await tester.tapAt(spot);
        await tester.pumpAndSettle();
        expect(
          haptics.where((type) => type == 'HapticFeedbackType.heavyImpact'),
          hasLength(2),
          reason: '進聊天的強震是連兩發，只震一次',
        );
        expect(find.byType(TextField), findsOneWidget);
        expect(find.byKey(_cta), findsNothing);
        expect(
          h.guide.requests.where((request) => request == 'advance done'),
          hasLength(1),
        );
        expect(h.guide.row('user-a')!.setupStep, PracticeGuideSetupStep.done);
        expect(h.chat.bodies, isEmpty, reason: '第一句由玩家自己打');
      });
    }

    testWidgets('QA02 從她的貼文進來：不同意資料使用就留在第二步、不算走完；同意才進輸入畫面', (tester) async {
      h.consented = false;
      applyDeviceFrame(tester, _regular);
      await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
      await h.openChat(
        tester,
        quote: PracticeChatQuote(
          postKey: 'g:$_cindy:2026-12-07:0',
          profileId: _cindy,
          body: '今天試了新的貓眼色',
          postedAt: DateTime.now().subtract(const Duration(hours: 3)),
          owner: 'user-a',
        ),
      );
      expect(_bubbles(), ['15a'], reason: '從動態另開也是第一局');
      await tapKey(tester, _next);

      await tester.tap(find.byKey(_cta));
      await tester.tap(find.byKey(_cta), warnIfMissed: false);
      await tester.pumpAndSettle();
      expect(find.text('資料使用說明'), findsOneWidget, reason: '連點只問一次');
      await tester.tap(find.text('暫不同意'));
      await tester.pumpAndSettle();
      expect(_bubbles(), ['15b']);
      expect(h.guide.row('user-a')!.setupStep, PracticeGuideSetupStep.start);

      await tapKey(tester, _cta);
      await tester.ensureVisible(find.byType(CheckboxListTile));
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('同意並繼續'));
      await tester.tap(find.text('同意並繼續'));
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsOneWidget);
      expect(h.guide.row('user-a')!.setupStep, PracticeGuideSetupStep.done);
      expect(h.chat.bodies, isEmpty);
    });

    testWidgets('QA03 第一步、第二步、輸入框離開再回來：接著同一步；還沒收到回覆，換角色、換手機都一樣固定',
        (tester) async {
      await open(tester);
      await reopen(tester);
      expect(_bubbles(), ['15a']);

      await tapKey(tester, _next);
      await reopen(tester);
      expect(_bubbles(), ['15b']);
      await reopen(tester, profileId: _girlN);
      expect(_bubbles(), ['15b'], reason: '換一位也接著第二步');
      expect(h.state(tester).firstSetupLocked, isTrue);

      // 換一台手機、同一個帳號：伺服器記得走到第二步。
      final phone = h;
      await tester.pumpWidget(const SizedBox());
      h = PracticeOnboardingHarness(guide: phone.guide);
      await open(tester);
      expect(_bubbles(), ['15b']);

      await tapKey(tester, _cta);
      expect(_bubbles(), ['avatar']);
      for (final profileId in [_cindy, _girlSr]) {
        await reopen(tester, profileId: profileId);
        expect(_bubbles(), isEmpty, reason: '兩步與大頭貼都看過了');
        expect(find.byKey(_sydney), findsNothing);
        expect(find.byKey(_lockLine), findsOneWidget);
        expect(h.state(tester).firstSetupLocked, isTrue);
        await tapKey(tester, _cta);
        expect(find.byType(TextField), findsOneWidget);
        expect(_bubbles(), isEmpty);
      }
      expect(h.chat.bodies, isEmpty);
    });
  });

  group('資料卡上的 Sydney 與氣泡', () {
    /// 從 Sydney 到整頁之間有沒有任何淡入淡出、縮放在動。
    void expectSydneyStill(WidgetTester tester, String reason) {
      for (final fade in tester.widgetList<FadeTransition>(
        find.ancestor(
          of: find.byKey(_sydney),
          matching: find.byType(FadeTransition),
        ),
      )) {
        expect(fade.opacity.value, 1, reason: reason);
      }
      expect(
        find.ancestor(
          of: find.byKey(_sydney),
          matching: find.byType(AnimatedOpacity),
        ),
        findsNothing,
        reason: reason,
      );
    }

    for (final (device, _) in _screens) {
      for (final scale in [1.0, 1.4]) {
        testWidgets(
            'QA08 QA09 QA11 ${device.name} 字級 $scale：換到第二步時 Sydney 一格都沒動；文字、按鈕都看得到、按得到',
            (tester) async {
          if (!fonts) {
            markTestSkipped('這台機器沒有繁中字型');
            return;
          }
          await open(tester, device: device, textScale: scale);
          final sydney = find.byKey(_sydney);
          final element = tester.element(sydney);
          final still = tester.getRect(sydney);
          expect(_pose(tester), 'sydney_greeting.png');
          for (final line in [
            '一般難度',
            '台灣女生真實體感',
            '新手模式',
            '她回覆後，可以看接話提示。',
            '1 / 2',
          ]) {
            expect(_within('15a', line), findsOneWidget, reason: line);
          }

          final page = Offset.zero & device.size;
          void expectOnPage(Finder finder, String what) {
            final rect = tester.getRect(finder);
            expect(rect.left, greaterThanOrEqualTo(16 - 0.5), reason: what);
            expect(rect.right, lessThanOrEqualTo(page.right - 15.5),
                reason: what);
            expect(rect.top, greaterThanOrEqualTo(device.top), reason: what);
            expect(rect.bottom, lessThanOrEqualTo(page.bottom - device.bottom),
                reason: what);
          }

          expectOnPage(_bubble('15a'), '第一步的氣泡');
          // 氣泡不蓋住兩排設定和鎖頭那一行。
          expect(
            tester.getRect(_bubble('15a')).top,
            greaterThanOrEqualTo(tester.getRect(find.byKey(_lockLine)).bottom),
          );
          expect(tester.getSize(find.byKey(_next)).height,
              greaterThanOrEqualTo(44));
          expect(find.byKey(_next).hitTestable(), findsOneWidget);

          // 逐格看：第二步的氣泡進場前、中、後，人物的位置、大小、元件都是同一個。
          await tester.tap(find.byKey(_next));
          for (var frame = 0; frame < 40; frame++) {
            await tester.pump(const Duration(milliseconds: 16));
            expect(tester.getRect(sydney), still, reason: '第 $frame 格');
            expect(tester.element(sydney), same(element), reason: '第 $frame 格');
            expect(_pose(tester), 'sydney_greeting.png');
            expectSydneyStill(tester, '第 $frame 格');
          }
          await tester.pumpAndSettle();
          expect(tester.getRect(sydney), still);
          expect(_bubbles(), ['15b']);

          for (final line in ['換你開場囉！', '2 / 2']) {
            expect(_within('15b', line), findsOneWidget, reason: line);
          }
          final spoken = _within('15b', '點「開始和她聊」，\n跟 Cindy 打個招呼吧！');
          if (scale == 1) {
            expect(spoken, findsOneWidget);
          } else {
            expect(
              spoken.evaluate().length +
                  _within('15b', '點「開始和她聊」，\n跟她打個招呼吧！').evaluate().length,
              1,
            );
          }
          expectOnPage(_bubble('15b'), '第二步的氣泡');
          expectOnPage(find.byKey(_cta), '開聊鈕');
          expect(
            tester
                .getRect(_bubble('15b'))
                .overlaps(tester.getRect(find.byKey(_cta))),
            isFalse,
          );
          final cta = tester.getRect(find.byKey(_cta));
          for (final dx in [cta.left + 24, cta.center.dx, cta.right - 24]) {
            expect(
              tester.hitTestOnBinding(Offset(dx, cta.center.dy)).path.any(
                  (entry) =>
                      entry.target == tester.renderObject(find.byKey(_cta))),
              isTrue,
              reason: '開聊鈕整條都按得到',
            );
          }
          expect(tester.takeException(), isNull);
        });
      }
    }

    testWidgets('名字太長：整句排不下時改說「跟她打個招呼吧！」', (tester) async {
      if (!fonts) {
        markTestSkipped('這台機器沒有繁中字型');
        return;
      }
      final longest = practiceGirlProfiles
          .reduce(
              (a, b) => a.displayName.length >= b.displayName.length ? a : b)
          .profileId;
      final name = girlProfileById(longest)!.displayName;
      for (final (scale, named) in [(1.0, true), (1.4, false)]) {
        await tester.pumpWidget(const SizedBox());
        h = PracticeOnboardingHarness();
        await open(tester, textScale: scale, profileId: longest);
        await tapKey(tester, _next);
        expect(
          _within('15b', '點「開始和她聊」，\n${named ? '跟 $name 打個招呼吧！' : '跟她打個招呼吧！'}'),
          findsOneWidget,
          reason: '$name 字級 $scale',
        );
        await tapKey(tester, _cta);
        expect(_bubbles(), ['avatar']);
        expect(tester.takeException(), isNull);
      }
    });

    testWidgets('QA09 讀屏：第幾步 → 兩項已鎖定的設定 → 說明 → 下一顆能按的按鈕；按不到的不念',
        (tester) async {
      final semantics = tester.ensureSemantics();
      await open(tester);

      List<String> spoken() => [
            for (final node
                in tester.semantics.simulatedAccessibilityTraversal())
              node.getSemanticsData().label,
          ];
      List<String> guided() {
        final all = spoken();
        return all
            .sublist(all.indexWhere((label) => label.contains('步，共 2 步')));
      }

      expect(guided(), [
        '第 1 步，共 2 步',
        '難度：一般，已選取，已鎖定',
        '模式：新手，已選取，已鎖定',
        '第一局固定，第二局起可調整',
        '一般難度，台灣女生真實體感。新手模式，她回覆後，可以看接話提示。',
        '下一步',
      ]);
      expect(find.semantics.byLabel('開始和她聊'), findsNothing);

      tester.semantics.tap(find.semantics.byLabel('下一步'));
      await tester.pumpAndSettle();
      expect(guided(), [
        '第 2 步，共 2 步',
        '難度：一般，已選取，已鎖定',
        '模式：新手，已選取，已鎖定',
        '第一局固定，第二局起可調整',
        '換你開場囉！點「開始和她聊」，跟 Cindy 打個招呼吧！',
        '首次 AI 回覆成功才扣 1 則',
        '開始和她聊',
      ]);
      expect(
        tester.takeAnnouncements().map((said) => said.message),
        ['第 2 步，共 2 步。換你開場囉！點「開始和她聊」，跟 Cindy 打個招呼吧！'],
      );

      tester.semantics.tap(find.semantics.byLabel('開始和她聊'));
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsOneWidget);
      semantics.dispose();
    });

    testWidgets('QA09 減少動態效果：氣泡直接出現，兩步照樣走得完', (tester) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(disableAnimations: true);
      addTearDown(
          tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
      await open(tester);

      double shownness(String name) => tester
          .widgetList<FadeTransition>(find.ancestor(
            of: _bubble(name),
            matching: find.byType(FadeTransition),
          ))
          .fold(1, (product, fade) => product * fade.opacity.value);

      await tester.tap(find.byKey(_next));
      await tester.pump();
      expect(shownness('15b'), 1);
      await tapKey(tester, _cta);
      expect(_bubbles(), ['avatar']);
      expect(h.guide.row('user-a')!.avatarSeen, isTrue);
    });

    for (final (width, height) in const [
      (568.0, 320.0),
      (844.0, 390.0),
      (956.0, 440.0),
    ]) {
      final name = '${width.round()}×${height.round()}';
      testWidgets('橫放 $name：放不下就不出現，設定照樣固定、開聊鈕按得到；轉回直向接著同一步', (tester) async {
        Future<void> turn(Size size) async {
          tester.view.physicalSize = size * 3;
          await tester.pumpAndSettle();
          // 橫放的資料卡原本就擠不下（main 也一樣），這裡只看按不按得到。
          tester.takeException();
        }

        final upright = Size(height, width);
        final sideways = Size(width, height);
        await open(tester, device: (
          name: name,
          size: upright,
          top: 0,
          bottom: 0,
        ));
        expect(_bubbles(), ['15a']);
        await turn(sideways);
        expect(_bubbles(), isEmpty);
        expect(find.byKey(_sydney), findsNothing);
        expect(find.byKey(_lockLine), findsOneWidget);
        expect(h.state(tester).firstSetupLocked, isTrue);

        await turn(upright);
        expect(_bubbles(), ['15a']);
        await tapKey(tester, _next);
        await turn(sideways);
        expect(_bubbles(), isEmpty);
        await turn(upright);
        expect(_bubbles(), ['15b']);

        await turn(sideways);
        await tapKey(tester, _cta);
        expect(find.byType(TextField).hitTestable(), findsOneWidget);
        expect(_bubbles(), ['avatar']);
        expect(find.byKey(_dismiss).hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }

    testWidgets('返回：回首頁，不送訊息；沒有倒數，放著也不會自己往下走', (tester) async {
      await open(tester);
      await tester.pump(const Duration(minutes: 2));
      expect(_bubbles(), ['15a']);
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(find.text('home-stub'), findsOneWidget);
      expect(h.chat.bodies, isEmpty);
    });
  });

  // ── 聊天室：16、17、18 ───────────────────────────────────────────────

  group('第 16 幕：大頭貼', () {
    testWidgets('QA14 第一次進聊天室就圈出大頭貼；自動聚焦、鍵盤升起、移動游標都不收起', (tester) async {
      await open(tester);
      final asked =
          h.guide.requests.where((request) => request == 'sync').length;
      await enterChat(tester);
      expect(_bubbles(), ['avatar']);
      expect(_pose(tester), 'sydney_tip.png');
      expect(
        h.guide.requests.where((request) => request == 'sync'),
        hasLength(asked),
        reason: '已經知道帳號進度，打開對話框不用再問',
      );
      final input = tester.widget<TextField>(find.byType(TextField));
      expect(input.focusNode!.hasFocus, isTrue, reason: '照原本自動聚焦');

      setKeyboard(tester, 336);
      await tester.pumpAndSettle();
      expect(_bubbles(), ['avatar']);
      tester.testTextInput.updateEditingValue(
        const TextEditingValue(selection: TextSelection.collapsed(offset: 0)),
      );
      await tester.pumpAndSettle();
      expect(_bubbles(), ['avatar']);
      expect(input.focusNode!.hasFocus, isTrue, reason: '氣泡不搶輸入焦點');
      expect(h.guide.row('user-a')!.avatarSeen, isTrue);
    });

    testWidgets('別台正在指大頭貼：這台不出現，之後畫面再更新也不再要', (tester) async {
      await open(tester);
      await h.guide
          .deviceOf('user-a')
          .claim(PracticeGuideCue.avatar, requestId: 'other-phone');
      await enterChat(tester);
      expect(_bubbles(), isEmpty);

      h.controller(tester).clearError();
      await tester.pumpAndSettle();
      expect(
        h.guide.requests.where((request) => request == 'claim avatar'),
        hasLength(2),
        reason: '別台一次、這台一次',
      );
    });

    final edits = <String, Future<void> Function(WidgetTester tester)>{
      '注音開始組字': (tester) async => tester.testTextInput.updateEditingValue(
            const TextEditingValue(
              text: 'ㄋ',
              selection: TextSelection.collapsed(offset: 1),
              composing: TextRange(start: 0, end: 1),
            ),
          ),
      '直接打字': (tester) async => tester.testTextInput.updateEditingValue(
            const TextEditingValue(
              text: '嗨',
              selection: TextSelection.collapsed(offset: 1),
            ),
          ),
      '貼上': (tester) async {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          (call) async =>
              call.method == 'Clipboard.getData' ? {'text': '貼上的開場白'} : null,
        );
        addTearDown(() => tester.binding.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, null));
        await tester
            .state<EditableTextState>(find.byType(EditableText))
            .pasteText(SelectionChangedCause.toolbar);
      },
    };
    const written = {'注音開始組字': 'ㄋ', '直接打字': '嗨', '貼上': '貼上的開場白'};
    for (final MapEntry(key: what, value: edit) in edits.entries) {
      testWidgets('QA14 $what：馬上收起，打的字一個都沒少', (tester) async {
        await open(tester);
        await enterChat(tester);
        final input = tester.element(find.byType(EditableText));
        await edit(tester);
        await tester.pump();
        expect(_bubbles(), isEmpty);
        expect(find.byKey(_sydney), findsNothing);
        await tester.pumpAndSettle();
        final field = tester.widget<TextField>(find.byType(TextField));
        expect(field.controller!.text, written[what]);
        expect(field.focusNode!.hasFocus, isTrue);
        expect(tester.element(find.byType(EditableText)), same(input),
            reason: '輸入框沒有重建');
      });
    }

    testWidgets('QA14 按 ×：收起，畫面上不留 Sydney；輸入框照樣能用', (tester) async {
      await open(tester);
      await enterChat(tester);
      expect(tester.getSize(find.byKey(_dismiss)), const Size.square(44));
      await tapKey(tester, _dismiss);
      expect(_bubbles(), isEmpty);
      expect(find.byKey(_sydney), findsNothing);
      await say(tester);
      expect(h.chat.sent('chat'), hasLength(1));
    });

    for (final (where, spot) in [
      (
        '大頭貼下緣',
        (Rect avatar, Rect bar) => avatar.bottomCenter - const Offset(0, 3)
      ),
      (
        '角色列的名字',
        (Rect avatar, Rect bar) => Offset(avatar.right + 40, avatar.center.dy)
      ),
    ]) {
      testWidgets('QA14 QA15 點$where：同一下就打開簡介，氣泡收起；簡介跟聊天室是同一個認識經過',
          (tester) async {
        await open(tester);
        await enterChat(tester);
        final intro = find.byKey(const ValueKey('practice-chat-origin-intro'));
        final profile = girlProfileById(_cindy)!;
        final fact = practiceAcquaintanceOriginFor(
          profileId: profile.profileId,
          professionId: profile.professionId,
          threadId: h.state(tester).visiblePracticeThreadId ??
              h.state(tester).sessionId,
        ).sharedFact;
        expect(find.descendant(of: intro, matching: find.text(fact)),
            findsOneWidget);

        final avatar = tester.getRect(find.byKey(_avatar));
        await tester.tapAt(spot(avatar, avatar));
        await tester.pump();
        expect(_bubbles(), isEmpty);
        await tester.pumpAndSettle();
        expect(find.byKey(_profileSheet), findsOneWidget);
        expect(
          find.descendant(
            of: find.byKey(_profileSheet),
            matching: find.text(fact),
          ),
          findsOneWidget,
        );
      });
    }

    testWidgets('QA15 放大照片、返回、向下滑關閉簡介：對話、草稿和捲動位置都沒變', (tester) async {
      await open(tester);
      await enterChat(tester);
      h.chat.reply = '我覺得貓眼好看\n不過要看手型\n你怎麼會問這個';
      for (var i = 0; i < 4; i++) {
        await say(tester);
        await tester.pump(const Duration(seconds: 3));
        await tester.pumpAndSettle();
      }
      await tester.enterText(find.byType(TextField), '打到一半');
      await tester.pumpAndSettle();
      final list = find
          .descendant(
            of: find.byKey(const ValueKey('practice-chat-workspace')),
            matching: find.byType(Scrollable),
          )
          .first;
      ScrollPosition position() => tester.state<ScrollableState>(list).position;
      position().jumpTo(position().maxScrollExtent / 2);
      await tester.pumpAndSettle();
      final before = (
        position().pixels,
        h.state(tester).messages.length,
        h.state(tester).sessionId,
      );

      await tapKey(tester, _avatar);
      await tapKey(tester, const ValueKey('practice-profile-sheet-photo'));
      await tapKey(tester, const ValueKey('practice-girl-full-photo-viewer'));
      expect(find.byKey(_profileSheet), findsOneWidget);
      await tester.fling(find.byKey(_profileSheet), const Offset(0, 500), 2500);
      await tester.pumpAndSettle();
      expect(find.byKey(_profileSheet), findsNothing);
      expect(
        (
          position().pixels,
          h.state(tester).messages.length,
          h.state(tester).sessionId,
        ),
        before,
      );
      expect(find.text('打到一半'), findsOneWidget);
    });

    testWidgets('簡介開著的時候還沒要到顯示權：關掉簡介才出現', (tester) async {
      final answer = Completer<void>();
      h.guide.hold = (request) =>
          request == 'claim avatar' ? answer.future : Future<void>.value();
      await open(tester);
      await enterChat(tester);
      expect(_bubbles(), isEmpty, reason: '還沒要到顯示權');
      List<Element> parts() => [
            for (final part in [
              find.byKey(_avatar),
              find.byKey(const ValueKey('practice-chat-workspace')),
              find.byType(EditableText),
            ])
              tester.element(part),
          ];
      final before = parts();
      await tapKey(tester, _avatar);
      answer.complete();
      await tester.pumpAndSettle();
      expect(_bubbles(), isEmpty, reason: '被簡介蓋住，先等');
      expect(h.guide.row('user-a')!.avatarSeen, isFalse);
      Navigator.of(tester.element(find.byKey(_profileSheet))).pop();
      await tester.pumpAndSettle();
      expect(_bubbles(), ['avatar']);
      expect(h.guide.row('user-a')!.avatarSeen, isTrue);
      expect(parts(), before, reason: '對象列、對話、輸入框都沒有重建');
      await tapKey(tester, _dismiss);
      expect(_bubbles(), isEmpty);
      expect(parts(), before, reason: '收起時也一樣');
    });
  });

  group('第 17 幕：溫度計', () {
    testWidgets('QA16 等回覆時不出現；回覆與溫度計都更新了才出現一次，剛才那句、她的回覆、溫度計同時看得到',
        (tester) async {
      await open(tester);
      await enterChat(tester);
      await send(tester, '妳平常會烤餅乾喔？');
      await tester.pump(const Duration(milliseconds: 200));
      expect(h.state(tester).isSending, isTrue);
      expect(_bubbles(), isEmpty);
      await tester.pumpAndSettle();

      expect(_bubbles(), ['temperature']);
      expect(_pose(tester), 'sydney_thinking.png');
      if (fonts) {
        expect(_within('temperature', '新手模式的溫度計'), findsOneWidget);
        expect(
          _within('temperature', '你怎麼回，會影響聊天溫度。\n她回覆後，就能看到變化。'),
          findsOneWidget,
        );
      }
      for (final seen in [
        find.text('妳平常會烤餅乾喔？'),
        find.text('嗯？'),
        find.byKey(_meter),
      ]) {
        expect(seen.hitTestable(), findsOneWidget);
      }
      expect(h.guide.row('user-a')!.temperatureSeen, isTrue);

      await say(tester);
      expect(_bubbles(), isEmpty);
      expect(find.byKey(_sydney), findsNothing);
      // 換一位的第一則回覆也不再講。
      await reopen(tester, profileId: _girlN);
      await tapKey(tester, _cta);
      await say(tester);
      expect(_bubbles(), isEmpty);
    });

    for (final (delta, label) in const [
      (2, '+2'),
      (0, '±0'),
      (-2, '-2'),
      (null, null),
    ]) {
      testWidgets('QA17 變化 ${label ?? '缺值'}：照樣講解，數字是這一輪真的結果、不補寫',
          (tester) async {
        h.chat.delta = delta;
        await open(tester);
        await enterChat(tester);
        await say(tester);
        expect(_bubbles(), ['temperature']);
        expect(_pose(tester), 'sydney_thinking.png');
        final meter = find.byKey(_meter);
        Finder onMeter(Pattern text) => find.descendant(
              of: meter,
              matching: find.textContaining(text),
            );
        expect(onMeter(delta == null ? '升溫 28' : '升溫 30'), findsOneWidget);
        final shown = find
            .descendant(of: meter, matching: find.byType(Text))
            .evaluate()
            .map((text) => (text.widget as Text).data ?? '')
            .where((text) => RegExp(r'^[+\-−±]\d').hasMatch(text))
            .toList();
        expect(shown.map((text) => text.replaceAll('−', '-')),
            label == null ? isEmpty : [label]);
      });
    }

    testWidgets('QA16 失敗、連不上都不出現；重送成功才出現一次', (tester) async {
      await open(tester);
      await enterChat(tester);
      h.chat.onChat = (_) async => _failure;
      await say(tester, '第一句');
      expect(_bubbles(), isEmpty);
      expect(find.widgetWithText(TextField, '第一句'), findsOneWidget,
          reason: '沒送成的字還在');
      h.chat.onChat = (_) async => throw TimeoutException('slow');
      await say(tester, '第一句');
      expect(_bubbles(), isEmpty);
      expect(h.guide.row('user-a')!.temperatureSeen, isFalse);
      h.chat.onChat = null;
      await say(tester, '第一句');
      expect(_bubbles(), ['temperature']);
    });

    testWidgets('第一回合連不上引導伺服器：聊天照常，連上後的下一回合補講一次', (tester) async {
      await open(tester);
      await enterChat(tester);
      h.guide.offline = true;
      await sayTimes(tester, 2);
      expect(h.state(tester).aiReplyCount, 2);
      expect(_bubbles(), isEmpty);

      h.guide.offline = false;
      await say(tester);
      expect(_bubbles(), ['temperature']);
      expect(h.guide.row('user-a')!.temperatureSeen, isTrue);
      await say(tester);
      expect(_bubbles(), isEmpty);
    });

    testWidgets('第一段一直連不上：下一段新手對話的第一則補講', (tester) async {
      await open(tester);
      await enterChat(tester);
      h.guide.offline = true;
      await sayTimes(tester, 2);
      expect(_bubbles(), isEmpty);

      h.guide.offline = false;
      await reopen(tester, profileId: _girlN);
      await tapKey(tester, _cta);
      expect(_bubbles(), isEmpty, reason: '要等她回覆才講');
      await say(tester);
      expect(_bubbles(), ['temperature']);
    });

    testWidgets('錯過之後離開再接回同一段：接回不講，她下一則回覆才補', (tester) async {
      await open(tester);
      await enterChat(tester);
      h.guide.offline = true;
      await say(tester);
      h.guide.offline = false;
      await reopen(tester);
      expect(h.state(tester).messages, hasLength(2));
      expect(_bubbles(), isEmpty);
      await say(tester);
      expect(_bubbles(), ['temperature']);
    });

    testWidgets('看到了、但沒能告訴伺服器：這台之後都不再出現', (tester) async {
      await open(tester);
      await enterChat(tester);
      h.guide.hold = (request) async {
        if (request.startsWith('ack')) throw TimeoutException(request);
      };
      await say(tester);
      expect(_bubbles(), ['temperature']);
      expect(h.guide.row('user-a')!.temperatureSeen, isFalse);
      await say(tester);
      expect(_bubbles(), isEmpty);
      await reopen(tester, profileId: _girlN);
      await tapKey(tester, _cta);
      await say(tester);
      expect(_bubbles(), isEmpty);
      // 下次同步（這裡是回到前景）補記到帳號，換手機也不再講。
      h.guide.hold = null;
      await leaveAndReturn(tester);
      expect(h.guide.row('user-a')!.temperatureSeen, isTrue);
    });

    testWidgets('回覆一來就先打字、沒看到講解：下一回合再講', (tester) async {
      await open(tester);
      await enterChat(tester);
      h.chat.reply = '剛下班\n超累\n你呢';
      await send(tester, '嗨');
      await tester.pump(const Duration(milliseconds: 1000));
      await tester.enterText(find.byType(TextField), '我也是');
      await tester.pumpAndSettle();
      expect(_bubbles(), isEmpty);
      expect(h.guide.row('user-a')!.temperatureSeen, isFalse);

      h.chat.reply = '嗯？';
      await say(tester, '我也是');
      expect(_bubbles(), ['temperature']);
    });

    testWidgets('她連發幾顆：全部跳出來之後才講', (tester) async {
      h.chat.reply = '剛下班\n超累\n你呢';
      await open(tester);
      await enterChat(tester);
      await send(tester, '嗨');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump(const Duration(milliseconds: 600));
      expect(find.text('剛下班'), findsOneWidget);
      expect(_bubbles(), isEmpty);
      await tester.pump(const Duration(seconds: 2));
      await tester.pumpAndSettle();
      expect(find.text('你呢'), findsOneWidget);
      expect(_bubbles(), ['temperature']);
    });

    testWidgets('回覆還沒回來就離開：回來只還原對話，不補講', (tester) async {
      await open(tester);
      await enterChat(tester);
      await say(tester);
      expect(_bubbles(), ['temperature']);
      await reopen(tester);
      expect(h.state(tester).messages, hasLength(2));
      expect(_bubbles(), isEmpty);
      expect(find.byKey(_sydney), findsNothing);
    });
  });

  group('第 18 幕：提示', () {
    testWidgets('QA18 第 1 至 4 回合不提醒、提示照常能按；第 5 回合失敗不出現，重送成功才出現一次；看、關、打字都不花額度',
        (tester) async {
      await open(tester);
      await enterChat(tester);
      for (var turn = 1; turn <= 4; turn++) {
        await say(tester);
        expect(_bubbles(), turn == 1 ? ['temperature'] : isEmpty,
            reason: '第 $turn 回合');
        expect(hintUsable(tester), isTrue, reason: '第 $turn 回合');
      }
      h.chat.onChat = (_) async => _failure;
      await say(tester, '第五句');
      expect(_bubbles(), isEmpty);
      h.chat.onChat = null;
      await say(tester, '第五句');
      expect(_bubbles(), ['hint']);
      expect(_pose(tester), 'sydney_encouragement.png');
      if (fonts) {
        expect(_within('hint', '試試 Hint 吧！'), findsOneWidget);
        expect(
          _within('hint', '不知道怎麼接時，\n點「提示」看回覆建議。'),
          findsOneWidget,
        );
      }
      expect(find.text('提示 最多扣 1 則'), findsOneWidget, reason: '費用照原本寫');
      // 自動預先產生的不算用過（QA19）：前面每一回合都有預取，照樣提醒。
      expect(
        h.chat.sent('hint').where((body) => body['prefetch'] == true),
        isNotEmpty,
      );

      await tapKey(tester, _dismiss);
      expect(_bubbles(), isEmpty);
      await tester.enterText(find.byType(TextField), '自己想一句');
      await tester.pumpAndSettle();
      expect(h.chat.hintRequests, isEmpty);
      expect(hintUsable(tester), isTrue);
      final row = h.guide.row('user-a')!;
      expect((row.hintSeen, row.hasUsedHint), (true, false));

      for (var turn = 6; turn <= 10; turn++) {
        await say(tester);
        expect(_bubbles(), isEmpty, reason: '看過了，第 $turn 回合不再出現');
      }
      expect(h.chat.hintRequests, isEmpty);
    });

    testWidgets('第 5 回合連不上引導伺服器：第 6 回合補', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 4);
      h.guide.offline = true;
      await say(tester);
      expect(_bubbles(), isEmpty);
      h.guide.offline = false;
      await say(tester);
      expect(_bubbles(), ['hint']);
      expect(h.guide.row('user-a')!.hintSeen, isTrue);
    });

    testWidgets('按原本的提示鈕：同一下收起氣泡並只要一次提示', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 5);
      expect(_bubbles(), ['hint']);
      final button = tester.getRect(find.byKey(_hintButton));
      await tester.tapAt(button.topCenter + const Offset(0, 3));
      await tester.pump();
      expect(_bubbles(), isEmpty);
      await tester.pumpAndSettle();
      expect(h.chat.hintRequests, hasLength(1));
      expect(h.state(tester).hintReplies, isNotEmpty);
    });

    testWidgets('QA13 第 2 回合用過提示：第 5 回合沒有氣泡也沒有 Sydney，提示照常能按', (tester) async {
      await open(tester);
      await enterChat(tester);
      await say(tester);
      await say(tester);
      await tapKey(tester, _hintButton);
      expect(h.chat.hintRequests, hasLength(1));
      await sayTimes(tester, 3);
      expect(h.state(tester).aiReplyCount, 5);
      expect(_bubbles(), isEmpty);
      expect(find.byKey(_sydney), findsNothing);
      expect(hintUsable(tester), isTrue);
      expect(h.guide.requests, isNot(contains('claim hint')));
    });

    testWidgets('QA19 看過提醒但沒按提示：換一位聊到第 5 回合也不再出現', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 5);
      expect(_bubbles(), ['hint']);
      await reopen(tester, profileId: _girlN);
      await tapKey(tester, _cta);
      await sayTimes(tester, 5);
      expect(h.state(tester).aiReplyCount, 5);
      expect(_bubbles(), isEmpty);
    });

    testWidgets('她第 5 則還在跳的時候就按了提示：跳完了也先等提示的結果，成功就不提醒，失敗才提醒', (tester) async {
      for (final fails in [false, true]) {
        await tester.pumpWidget(const SizedBox());
        h = PracticeOnboardingHarness();
        await open(tester);
        await enterChat(tester);
        await sayTimes(tester, 4);
        h.chat.reply = '第一顆\n第二顆\n第三顆';
        h.chat.onHint = (_) async {
          await Future<void>.delayed(const Duration(seconds: 4));
          return fails ? _failure : h.chat.hintReply();
        };
        await send(tester, '第五句');
        await tester.pump(const Duration(milliseconds: 400));
        await tester.pump(const Duration(milliseconds: 100));
        expect(h.state(tester).aiReplyCount, 5);
        await tester.tap(find.byKey(_hintButton));
        for (var second = 0; second < 3; second++) {
          await tester.pump(const Duration(seconds: 1));
        }
        expect(find.text('第三顆'), findsOneWidget);
        expect(h.state(tester).isHintLoading, isTrue);
        expect(_bubbles(), isEmpty, reason: '結果還沒回來');
        expect(h.guide.requests, isNot(contains('claim hint')));
        await tester.pump(const Duration(seconds: 2));
        await tester.pumpAndSettle();
        expect(h.chat.hintRequests, hasLength(1));
        expect(_bubbles(), fails ? ['hint'] : isEmpty,
            reason: fails ? '提示失敗' : '提示成功');
      }
    });

    testWidgets('QA20 甲 3 回合、乙 2 回合都不出現；回到甲聊滿 5 才出現；重新打開不重播', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 3);
      await reopen(tester, profileId: _girlN);
      await tapKey(tester, _cta);
      await sayTimes(tester, 2);
      expect(_bubbles(), isEmpty);
      await reopen(tester);
      expect(h.state(tester).aiReplyCount, 3);
      await say(tester);
      expect(_bubbles(), isEmpty);
      await say(tester);
      expect(_bubbles(), ['hint']);
      await reopen(tester);
      expect(h.state(tester).aiReplyCount, 5);
      expect(_bubbles(), isEmpty);
    });

    for (final (what, mode, profileId) in const [
      ('標準模式', PracticeLearningMode.standard, _cindy),
      ('Game', PracticeLearningMode.game, _girlSr),
    ]) {
      testWidgets('QA21 $what聊到第 5 回合：不提醒', (tester) async {
        h.guide.seed(
          'user-a',
          chatted: true,
          setupStep: PracticeGuideSetupStep.done,
        );
        await open(tester, profileId: profileId);
        await tapKey(tester, ValueKey('practice-learning-mode-${mode.name}'));
        await tapKey(tester, _cta);
        await sayTimes(tester, 5);
        expect(h.state(tester).learningMode, mode);
        expect(h.state(tester).aiReplyCount, 5);
        expect(_bubbles(), isEmpty);
        expect(find.byKey(_sydney), findsNothing);
        expect(h.guide.requests, isNot(contains('claim hint')));
      });
    }

    testWidgets('QA21 今天的額度剛好用完：不指著按了也沒用的提示', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 4);
      h.subscription.become(const SubscriptionState(
        tier: 'free',
        monthlyLimit: 30,
        monthlyMessagesUsed: 15,
        dailyLimit: 15,
        dailyMessagesUsed: 15,
      ));
      await say(tester);
      expect(h.state(tester).aiReplyCount, 5);
      expect(_bubbles(), isEmpty);
      expect(h.guide.row('user-a')!.hintSeen, isFalse);
    });

    testWidgets('QA21 第 5 則就是封鎖：不提醒', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 4);
      h.chat.reply = kPracticeBlockedReplyText;
      await say(tester);
      expect(h.state(tester).partnerBlocked, isTrue);
      expect(_bubbles(), isEmpty);
      expect(h.guide.row('user-a')!.hintSeen, isFalse);
    });

    testWidgets('QA21 第 5 則回來時簡介正開著：不蓋在簡介上，關掉才出現；先打字就不出現', (tester) async {
      for (final typesFirst in [false, true]) {
        await tester.pumpWidget(const SizedBox());
        h = PracticeOnboardingHarness();
        await open(tester);
        await enterChat(tester);
        await sayTimes(tester, 4);
        await send(tester, '第五句');
        await tester.pump(const Duration(milliseconds: 50));
        await tester.tap(find.byKey(_avatar));
        await tester.pumpAndSettle();
        expect(h.state(tester).aiReplyCount, 5);
        expect(find.byKey(_profileSheet), findsOneWidget);
        expect(_bubbles(), isEmpty);
        if (typesFirst) {
          tester
              .widget<TextField>(
                  find.byType(TextField, skipOffstage: false).first)
              .controller!
              .text = '先打字';
          await tester.pump();
        }
        Navigator.of(tester.element(find.byKey(_profileSheet))).pop();
        await tester.pumpAndSettle();
        expect(_bubbles(), typesFirst ? isEmpty : ['hint']);
        expect(h.guide.row('user-a')!.hintSeen, !typesFirst);
      }
    });

    testWidgets('QA21 第 5 則回來時付費頁正開著：不蓋在上面，也不算看過；關掉才出現', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 4);
      await send(tester, '第五句');
      await tester.pump(const Duration(milliseconds: 50));
      unawaited(h.router.push('/paywall'));
      await tester.pumpAndSettle();
      expect(find.text('stub:/paywall'), findsOneWidget);
      expect(h.chat.sent('chat'), hasLength(5));
      expect(_bubbles(), isEmpty);
      expect(h.guide.requests, isNot(contains('claim hint')));
      h.router.pop();
      await tester.pumpAndSettle();
      expect(h.state(tester).aiReplyCount, 5);
      expect(_bubbles(), ['hint']);
      expect(h.guide.row('user-a')!.hintSeen, isTrue);
    });

    testWidgets('QA21 按結束練習：提醒收起，不留在拆解畫面上', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 5);
      expect(_bubbles(), ['hint']);
      await tester.tap(find.text('結束練習'));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));
      expect(_bubbles(), isEmpty);
      expect(find.byKey(_sydney), findsNothing);
      await tester.pumpAndSettle();
      expect(_bubbles(), isEmpty);
    });

    testWidgets('QA21 提醒顯示中從「最近練習」換到也聊了 5 回合的另一場：收起，不跟過去', (tester) async {
      await h.sessions.save(PracticeSession(
        id: 'earlier',
        createdAt: DateTime.now().subtract(const Duration(hours: 5)),
        profileId: _girlN,
        practiceMode: PracticeLearningMode.beginner.wireName,
        messages: [
          for (var i = 0; i < 5; i++) ...[
            PracticeMessage(role: 'user', text: '之前那場的第 $i 句'),
            PracticeMessage(role: 'ai', text: '之前那場回的第 $i 句'),
          ],
        ],
        aiReplyCount: 5,
        threadCompletedTurns: 5,
      ));
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 5);
      expect(_bubbles(), ['hint']);
      await tester.tap(find.byIcon(Icons.history));
      await tester.pumpAndSettle();
      await tester.tap(find.text('之前那場的第 0 句').last);
      await tester.pumpAndSettle();
      expect(h.state(tester).sessionId, 'earlier');
      expect(hintUsable(tester), isTrue);
      expect(_bubbles(), isEmpty);
      expect(find.byKey(_sydney), findsNothing);
    });

    testWidgets('別台正在顯示同一個提醒：這台不出現', (tester) async {
      await open(tester);
      await enterChat(tester);
      await sayTimes(tester, 4);
      await h.guide
          .deviceOf('user-a')
          .claim(PracticeGuideCue.hint, requestId: 'other-phone');
      await say(tester);
      expect(h.guide.requests, contains('claim hint'));
      expect(_bubbles(), isEmpty);
    });
  });

  group('三個提醒排在畫面裡', () {
    /// 氣泡、人物都在這一頁看得到的地方，沒有蓋住 [target] 與她最後一則回覆。
    void expectClear(
      WidgetTester tester,
      String name, {
      required Finder target,
      required OnboardingDevice device,
      required double keyboard,
      Finder? lastReply,
    }) {
      final what = '$name ${device.name} 鍵盤 $keyboard';
      final visible = Rect.fromLTRB(
        0,
        device.top,
        device.size.width,
        device.size.height - keyboard,
      );
      final bubble = tester.getRect(_bubble(name));
      final pointed = tester.getRect(target);
      expect(bubble.left, greaterThanOrEqualTo(16 - 0.5), reason: what);
      expect(bubble.right, lessThanOrEqualTo(visible.right - 15.5),
          reason: what);
      expect(bubble.top, greaterThanOrEqualTo(visible.top), reason: what);
      expect(bubble.bottom, lessThanOrEqualTo(visible.bottom), reason: what);
      expect(bubble.overlaps(pointed), isFalse, reason: '$what：氣泡蓋住被指的東西');
      expect(target.hitTestable(), findsOneWidget, reason: '$what：被指的東西看得到');
      expect(tester.getSize(find.byKey(_dismiss)), const Size.square(44));
      expect(find.byKey(_dismiss).hitTestable(), findsOneWidget, reason: what);
      if (lastReply != null) {
        expect(lastReply.hitTestable(), findsOneWidget,
            reason: '$what：她最後一則看得到');
        expect(bubble.overlaps(tester.getRect(lastReply)), isFalse,
            reason: '$what：氣泡蓋住她最後一則');
      }
      if (find.byKey(_sydney).evaluate().isNotEmpty) {
        final figure = tester.getRect(find.byKey(_sydney));
        expect(figure.bottom, lessThanOrEqualTo(visible.bottom), reason: what);
        expect(figure.top, greaterThanOrEqualTo(visible.top), reason: what);
      }
    }

    for (final (device, keyboard) in _screens) {
      for (final scale in [1.0, 1.4]) {
        testWidgets(
            'QA09 QA12 ${device.name} 字級 $scale：三個提醒都看得到，不蓋住被指的東西和她最後一則',
            (tester) async {
          if (!fonts) {
            markTestSkipped('這台機器沒有繁中字型');
            return;
          }
          await open(tester, device: device, textScale: scale);
          await enterChat(tester);
          expect(_bubbles(), ['avatar']);
          expectClear(tester, 'avatar',
              target: find.byKey(_avatar), device: device, keyboard: 0);
          if (find.byKey(_sydney).evaluate().isNotEmpty) {
            // 食指尖對準大頭貼的中心。
            final figure = tester.getRect(find.byKey(_sydney));
            expect(
              figure.left + figure.width * 194 / 1023,
              closeTo(tester.getCenter(find.byKey(_avatar)).dx, 0.5),
            );
          }

          h.chat.reply = '哈哈 烤餅乾反而能放空啊';
          await say(tester, '妳下班還有力氣烤餅乾喔？');
          expect(_bubbles(), ['temperature']);
          final reply = find.text('哈哈 烤餅乾反而能放空啊').last;
          expectClear(tester, 'temperature',
              target: find.byKey(_meter),
              device: device,
              keyboard: 0,
              lastReply: reply);

          h.chat.reply = '今天是裸粉色';
          await sayTimes(tester, 4);
          expect(_bubbles(), ['hint']);
          expectClear(tester, 'hint',
              target: find.byKey(_hintButton),
              device: device,
              keyboard: 0,
              lastReply: find.text('今天是裸粉色').last);
          // 尖角指著真的那顆按鈕。
          final block = find.byType(PracticeGuideCueBlock);
          expect(
            tester.getRect(block).left +
                tester.widget<PracticeGuideCueBlock>(block).targetX!,
            closeTo(tester.getCenter(find.byKey(_hintButton)).dx, 1),
          );
          expect(tester.takeException(), isNull);
        });
      }

      // 小手機開著鍵盤時，聊天頁原本就放不下整個底部列（main 也一樣），只看放得下的兩種。
      if (device.size.height < 800) continue;
      testWidgets(
          'QA21 ${device.name} 開關鍵盤：第 16 幕照樣看得到；第 17、18 幕放不下就先收起、橘框留著，收起鍵盤又回來',
          (tester) async {
        if (!fonts) {
          markTestSkipped('這台機器沒有繁中字型');
          return;
        }
        Future<void> toggleKeyboard({required bool open}) async {
          if (open) await tester.tap(find.byType(TextField));
          setKeyboard(tester, open ? keyboard : 0, device: device);
          await tester.pumpAndSettle();
        }

        /// 輸入框和被講解的東西都在鍵盤上面、按得到，焦點還在輸入框。
        void expectUsable(Finder target) {
          for (final finder in [find.byType(TextField), target]) {
            expect(finder.hitTestable(), findsOneWidget);
            expect(tester.getRect(finder).bottom,
                lessThanOrEqualTo(device.size.height - keyboard));
          }
          final input = tester.widget<TextField>(find.byType(TextField));
          expect(input.focusNode!.hasFocus, isTrue);
          expect(tester.takeException(), isNull);
        }

        bool ringed(Finder target) => tester
            .widgetList<PracticeGuideRing>(find.ancestor(
              of: target,
              matching: find.byType(PracticeGuideRing),
            ))
            .single
            .visible;

        await open(tester, device: device);
        await enterChat(tester);
        await toggleKeyboard(open: true);
        expectClear(tester, 'avatar',
            target: find.byKey(_avatar), device: device, keyboard: keyboard);
        expectUsable(find.byKey(_avatar));
        await toggleKeyboard(open: false);

        for (final (name, turns, target) in const [
          ('temperature', 1, _meter),
          ('hint', 4, _hintButton),
        ]) {
          await sayTimes(tester, turns);
          expect(_bubbles(), [name]);
          await toggleKeyboard(open: true);
          expect(_bubbles(), isEmpty);
          expect(find.byKey(_sydney), findsNothing);
          expect(ringed(find.byKey(target)), isTrue);
          expectUsable(find.byKey(target));
          await toggleKeyboard(open: false);
          expect(_bubbles(), [name]);
          await tapKey(tester, _dismiss);
          expect(ringed(find.byKey(target)), isFalse);
        }
      });
    }

    for (final (what, guided) in const [
      ('伺服器沒有開這個功能', false),
      ('提醒收起之後', true),
    ]) {
      testWidgets('小手機開著鍵盤、$what：放不下時被擠出去的是最下面，對象列照常、沒有被溫度計蓋住', (tester) async {
        final (device, keyboard) = _screens[1];
        h.guide.supported = guided;
        await open(tester, device: device);
        if (guided) {
          await enterChat(tester);
        } else {
          await tapKey(
              tester, const ValueKey('practice-learning-mode-beginner'));
          await tapKey(tester, _cta);
        }
        await say(tester);
        if (guided) await tapKey(tester, _dismiss);
        expect(_bubbles(), isEmpty);
        await tester.tap(find.byType(TextField));
        setKeyboard(tester, keyboard, device: device);
        await tester.pumpAndSettle();
        // 這個高度本來就放不下整個底部列（沒有引導以前也一樣），會有溢位的錯誤。
        tester.takeException();
        final profile = girlProfileById(_cindy)!;
        final header = tester
            .getRect(find.text('${profile.age} · ${profile.city} · 一般'))
            .expandToInclude(tester.getRect(find.byKey(_avatar)));
        expect(header.top, greaterThanOrEqualTo(device.top));
        expect(
          tester.getRect(find.byKey(_meter)).top,
          greaterThanOrEqualTo(header.bottom),
        );
      });
    }

    testWidgets('最小的手機、大字、開著鍵盤：第 16 幕縮成對象列裡的一句，沒有被溫度計蓋住；收起鍵盤又是整塊',
        (tester) async {
      if (!fonts) {
        markTestSkipped('這台機器沒有繁中字型');
        return;
      }
      final (device, keyboard) = _screens.first;
      await open(tester, device: device, textScale: 1.4);
      await enterChat(tester);
      expect(_pose(tester), 'sydney_tip.png');
      setKeyboard(tester, keyboard, device: device);
      await tester.pumpAndSettle();
      // 這個高度本來就放不下整個底部列（沒有引導以前也一樣），會有溢位的錯誤。
      tester.takeException();
      expect(_bubbles(), ['avatar']);
      expect(find.byKey(_sydney), findsNothing);
      for (final part in [find.byKey(_avatar), find.byKey(_dismiss)]) {
        expect(part.hitTestable(), findsOneWidget);
      }
      final meter = tester.getRect(find.byKey(_meter));
      for (final part in [find.byKey(_avatar), _bubble('avatar')]) {
        expect(tester.getRect(part).bottom, lessThanOrEqualTo(meter.top));
      }
      setKeyboard(tester, 0, device: device);
      await tester.pumpAndSettle();
      expect(_pose(tester), 'sydney_tip.png');
      expect(tester.takeException(), isNull);
    });

    testWidgets('鍵盤一格一格升降：第 16 幕在整塊與一句之間各只換一次，一次最多一個', (tester) async {
      if (!fonts) {
        markTestSkipped('這台機器沒有繁中字型');
        return;
      }
      await open(tester, textScale: 1.4);
      await enterChat(tester);
      tester.takeAnnouncements();

      /// 每一格有沒有 Sydney（整塊才有）；連續一樣的只記一次。
      Future<List<bool>> move(Iterable<int> keyboard) async {
        final seen = <bool>[];
        for (final height in keyboard) {
          setKeyboard(tester, height.toDouble());
          // 停在任何高度都會定下來，不會一直換。
          for (final settle in [false, true]) {
            settle ? await tester.pumpAndSettle() : await tester.pump();
            expect(_bubble('avatar').evaluate().length, lessThanOrEqualTo(1));
            final block = _pose(tester) != null;
            if (_bubbles().isEmpty) continue;
            if (seen.isEmpty || seen.last != block) seen.add(block);
          }
          expect(_bubbles(), ['avatar'], reason: '鍵盤 $height');
        }
        return seen;
      }

      final up = [for (var height = 0; height <= 336; height += 4) height];
      expect(await move(up), [true, false]);
      expect(await move(up.reversed), [false, true]);
      expect(tester.takeAnnouncements(), isEmpty, reason: '同一個提醒不重念');
      expect(tester.takeException(), isNull);
    });

    testWidgets('鍵盤開著、放不下提醒：先不出現也不算看過；收起鍵盤才出現，先打字就不出現', (tester) async {
      for (final types in [false, true]) {
        await tester.pumpWidget(const SizedBox());
        h = PracticeOnboardingHarness();
        await open(tester);
        await enterChat(tester);
        await sayTimes(tester, 4);
        h.chat.reply = '第一顆\n第二顆\n第三顆';
        await send(tester, '第五句');
        await tester.pump(const Duration(milliseconds: 400));
        await tester.pump(const Duration(milliseconds: 100));
        expect(h.state(tester).aiReplyCount, 5);
        await tester.tap(find.byType(TextField));
        setKeyboard(tester, 336);
        await tester.pump(const Duration(seconds: 3));
        await tester.pumpAndSettle();
        expect(_bubbles(), isEmpty);
        expect(h.guide.requests, isNot(contains('claim hint')));
        if (types) {
          await tester.enterText(find.byType(TextField), '我');
          await tester.pumpAndSettle();
        }
        setKeyboard(tester, 0);
        await tester.pumpAndSettle();
        expect(_bubbles(), types ? isEmpty : ['hint']);
        expect(h.guide.row('user-a')!.hintSeen, !types);
      }
    });

    testWidgets('讀屏：提醒出現時念一次完整的話，不搶走輸入框的焦點', (tester) async {
      final semantics = tester.ensureSemantics();
      await open(tester);
      await enterChat(tester);
      tester.takeAnnouncements();
      await tester.pumpWidget(const SizedBox());
      h = PracticeOnboardingHarness();
      await open(tester);
      await enterChat(tester);
      expect(
        tester.takeAnnouncements().map((said) => said.message),
        [
          '第 2 步，共 2 步。換你開場囉！點「開始和她聊」，跟 Cindy 打個招呼吧！',
          '點 Cindy 的大頭貼。看看她的簡介和興趣，找個話題開場吧！',
        ],
      );
      expect(
        tester.widget<TextField>(find.byType(TextField)).focusNode!.hasFocus,
        isTrue,
      );
      // 不用手點也收得起來。
      tester.semantics.tap(find.semantics.byPredicate(
        (node) => node.getSemanticsData().tooltip == '關閉說明',
      ));
      await tester.pumpAndSettle();
      expect(_bubbles(), isEmpty);

      await say(tester);
      await tester.tap(find.byType(TextField));
      for (final keyboard in [336.0, 0.0]) {
        setKeyboard(tester, keyboard);
        await tester.pumpAndSettle();
      }
      expect(_bubbles(), ['temperature'], reason: '鍵盤收起又出現的同一個提醒，不再念一次');
      await sayTimes(tester, 4);
      expect(
        tester.takeAnnouncements().map((said) => said.message),
        [
          '新手模式的溫度計。你怎麼回，會影響聊天溫度。她回覆後，就能看到變化。',
          '試試 Hint 吧！不知道怎麼接時，點「提示」看回覆建議。',
        ],
      );
      semantics.dispose();
    });
  });

  // ── 整條路 ──────────────────────────────────────────────────────────

  testWidgets('QA10 全新帳號從點 Cindy 到第 5 回合，再開新的一局：五幕依序、四張圖；第一局一直固定，之後照上次選的',
      (tester) async {
    await open(tester);
    final poses = <String?>[_pose(tester)];
    final first = h.state(tester);
    expect(
      (first.firstSetupLocked, first.difficulty, first.learningMode),
      (true, 'normal', PracticeLearningMode.beginner),
    );
    expect(_bubbles(), ['15a']);
    await tapKey(tester, _next);
    expect(_bubbles(), ['15b']);
    poses.add(_pose(tester));
    await tapKey(tester, _cta);
    expect(_bubbles(), ['avatar']);
    poses.add(_pose(tester));

    // 不看簡介，直接用注音打第一句。
    tester.testTextInput.updateEditingValue(const TextEditingValue(
      text: 'ㄏ',
      selection: TextSelection.collapsed(offset: 1),
      composing: TextRange(start: 0, end: 1),
    ));
    await tester.pump();
    expect(_bubbles(), isEmpty);
    await say(tester, '嗨 Cindy');
    expect(h.chat.sent('chat').single, containsPair('mode', 'chat'));
    expect(
        h.chat.sent('chat').single, containsPair('practiceMode', 'beginner'));
    expect(h.chat.sent('chat').single, containsPair('difficulty', 'normal'));
    expect(_bubbles(), ['temperature']);
    poses.add(_pose(tester));

    await sayTimes(tester, 4);
    expect(_bubbles(), ['hint']);
    poses.add(_pose(tester));
    expect(poses, [
      'sydney_greeting.png',
      'sydney_greeting.png',
      'sydney_tip.png',
      'sydney_thinking.png',
      'sydney_encouragement.png',
    ]);
    expect(poses.toSet(), hasLength(4));
    await tapKey(tester, _dismiss);
    expect(find.byKey(_sydney), findsNothing);
    expect(h.chat.sent('chat'), hasLength(5));

    // 另開一位：可以選，預設還是一般＋新手；改成輕鬆＋標準。
    await reopen(tester, profileId: _girlN);
    expect(_bubbles(), isEmpty);
    expect(find.byKey(_lockLine), findsNothing);
    final second = h.state(tester);
    expect(
      (second.firstSetupLocked, second.difficulty, second.learningMode),
      (false, 'normal', PracticeLearningMode.beginner),
    );
    await tapKey(tester, const ValueKey('practice-difficulty-easy'));
    await tapKey(tester, const ValueKey('practice-learning-mode-standard'));

    // 回到第一局：還是原本的設定、接著原本的對話。
    await reopen(tester);
    final back = h.state(tester);
    expect(
      (back.firstSetupLocked, back.difficulty, back.learningMode),
      (true, 'normal', PracticeLearningMode.beginner),
    );
    expect(back.sessionId, first.sessionId);
    expect(back.messages, hasLength(10));

    // 再另開一位 SR：預選上次的輕鬆＋標準。
    await reopen(tester, profileId: _girlSr);
    final third = h.state(tester);
    expect(
      (third.firstSetupLocked, third.difficultyPreference, third.learningMode),
      (
        false,
        PracticeDifficultyPreference.easy,
        PracticeLearningMode.standard,
      ),
    );
    await tapKey(tester, _cta);
    expect(_bubbles(), isEmpty);
    await say(tester);
    expect(h.chat.sent('chat').last, containsPair('practiceMode', 'standard'));
    expect(h.chat.sent('chat').last, containsPair('difficulty', 'easy'));
    expect(tester.takeException(), isNull);
  });

  testWidgets('從真的圖鑑點 Cindy 的卡（正式路由）：第一局固定、從第一步開始；離開再點同一張接著同一步',
      (tester) async {
    h = PracticeOnboardingHarness(collected: {_cindy, _girlN});
    applyDeviceFrame(tester, _regular);
    await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));

    /// 圖鑑的翻牌鈕會一直閃，等不到畫面靜止：固定推進到轉場走完。
    Future<void> passTransition() async {
      for (var i = 0; i < 12; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
    }

    Future<void> openCard(String profileId) async {
      final card = find.byKey(ValueKey('collection-card-$profileId'));
      await tester.ensureVisible(card);
      await tester.pump();
      await tester.tap(card);
      await passTransition();
    }

    Future<void> back() async {
      await tester.pageBack();
      await passTransition();
    }

    unawaited(h.router.push('/practice-collection'));
    await passTransition();
    await openCard(_cindy);
    expect(_bubbles(), ['15a']);
    final first = h.state(tester);
    expect(first.girl!.profileId, _cindy);
    expect(
      (first.firstSetupLocked, first.difficulty, first.learningMode),
      (true, 'normal', PracticeLearningMode.beginner),
    );
    await tapKey(tester, _next);
    await back();
    expect(find.text('角色圖鑑').hitTestable(), findsOneWidget);

    await openCard(_cindy);
    expect(_bubbles(), ['15b']);
    await tapKey(tester, _cta);
    await say(tester, '嗨 Cindy');
    expect(_bubbles(), ['temperature']);
    final chatted = h.state(tester).sessionId;
    await back();

    await openCard(_girlN);
    expect(_bubbles(), isEmpty);
    expect(find.byKey(_lockLine), findsNothing, reason: '聊成功過，第二局可以選');
    await back();
    await openCard(_cindy);
    expect(h.state(tester).sessionId, chatted, reason: '接回第一局');
    expect(h.state(tester).firstSetupLocked, isTrue);
    expect(tester.takeException(), isNull);
  });

  // ── 帳號狀態 ─────────────────────────────────────────────────────────

  // 還沒確認伺服器開著這個功能之前（卡住、失敗、回沒有）一律不等：`practice_guide_unconfirmed_test.dart`。
  group('知道功能開著、這次還沒讀到帳號進度', () {
    setUp(() => h.guide.rememberedOn(h.guideStore, 'user-a'));

    /// 舊版留下的草稿：翻好牌、選了 Game，還沒開聊，也沒記是不是第一局。
    PracticeDrawDraft oldGameDraft() => PracticeDrawDraft(
          sessionId: 'old-draft',
          visiblePracticeThreadId: 'old-draft',
          roundIndex: 1,
          profileId: _girlSr,
          personaId: 'slow_worker',
          difficulty: 'challenge',
          difficultyPreference: PracticeDifficultyPreference.challenge,
          freeAllowance: 1,
          freeUsed: 1,
          freeRemaining: 0,
          extraCostMessages: 5,
          learningMode: PracticeLearningMode.game,
          nextResetAt: DateTime.now().add(const Duration(hours: 6)),
          createdAt: DateTime.now(),
        );

    testWidgets('讀的時候先顯示準備中，不露出可以選的設定；讀到才開局', (tester) async {
      final answer = Completer<void>();
      h.guide.hold = (_) => answer.future;
      applyDeviceFrame(tester, _regular);
      await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
      await h.openChat(tester, settle: false);
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.byKey(_hold), findsOneWidget);
      expect(find.text('正在準備這一局…'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('practice-difficulty-normal')),
        findsNothing,
      );
      answer.complete();
      await tester.pumpAndSettle();
      expect(find.byKey(_hold), findsNothing);
      expect(_bubbles(), ['15a']);
    });

    testWidgets('等的時候返回：之後讀到了也不會自己開局', (tester) async {
      final answer = Completer<void>();
      h.guide.hold = (_) => answer.future;
      applyDeviceFrame(tester, _regular);
      await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
      await h.openChat(tester, settle: false);
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.byKey(_hold), findsOneWidget);
      await tester.pageBack();
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      answer.complete();
      await tester.pumpAndSettle();
      expect(find.text('home-stub'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('等的時候換了帳號：上一個帳號點的那位不會替新帳號開局', (tester) async {
      final answer = Completer<void>();
      h.guide.hold = (_) => answer.future;
      applyDeviceFrame(tester, _regular);
      await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
      await h.openChat(tester, settle: false);
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.byKey(_hold), findsOneWidget);

      // 新帳號手上有一份還沒開聊的舊草稿，自己的進度也還沒讀到。
      h.gate.set(PracticeDataStatus.syncing);
      await tester.pump();
      await h.drafts.save(oldGameDraft());
      final answerB = Completer<void>();
      h.guide.hold = (_) => answerB.future;
      h.gate.set(PracticeDataStatus.ready, owner: 'user-b');
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      answer.complete();
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.byKey(_hold), findsNothing);
      expect(h.state(tester).sessionId, 'old-draft');
      expect(_bubbles(), isEmpty);

      answerB.complete();
      await tester.pumpAndSettle();
      expect(h.state(tester).sessionId, 'old-draft');
      expect(h.state(tester).girl!.profileId, _girlSr);
      expect(_bubbles(), ['15a']);
    });

    for (final chatted in [false, true]) {
      testWidgets(
          '接回舊版留下、還沒開聊的草稿：不等，資料卡先照原樣；讀到之後'
          '${chatted ? '，聊過的帳號不動' : '，沒聊過的同一段補成第一局'}', (tester) async {
        if (chatted) h.guide.seed('user-a', chatted: true);
        await h.drafts.save(oldGameDraft());
        final answer = Completer<void>();
        h.guide.hold = (_) => answer.future;
        applyDeviceFrame(tester, _regular);
        await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
        await h.openChat(tester, profileId: null);
        expect(find.byKey(_hold), findsNothing);
        expect(find.byKey(_cta), findsOneWidget);
        expect(_bubbles(), isEmpty);

        answer.complete();
        await tester.pumpAndSettle();
        final state = h.state(tester);
        expect(state.sessionId, 'old-draft', reason: '還是同一段');
        expect(
          (state.difficulty, state.learningMode, state.firstSetupLocked),
          chatted
              ? ('challenge', PracticeLearningMode.game, null)
              : ('normal', PracticeLearningMode.beginner, true),
        );
        expect(_bubbles(), chatted ? isEmpty : ['15a']);
        expect(h.chat.bodies, isEmpty);
      });
    }

    for (final chatted in [false, true]) {
      testWidgets(
          '手上是舊的 Game 草稿、另外開一段：等的時候 Game 說明不搶在前面；'
          '${chatted ? '聊過的照上次選的 Game 開好才跳' : '開出來是第一局就不跳'}', (tester) async {
        h = PracticeOnboardingHarness(gameIntroSeen: false);
        if (chatted) {
          h.guide.seed(
            'user-a',
            chatted: true,
            lastMode: PracticeLearningMode.game,
          );
        }
        h.guide.rememberedOn(h.guideStore, 'user-a');
        await h.drafts.save(oldGameDraft());
        final answer = Completer<void>();
        h.guide.hold = (_) => answer.future;
        applyDeviceFrame(tester, _regular);
        await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
        await h.openChat(tester, profileId: _girlSr, settle: false);
        for (var i = 0; i < 4; i++) {
          await tester.pump(const Duration(milliseconds: 400));
        }
        const intro = ValueKey('practice-game-intro-sheet');
        expect(find.byKey(_hold), findsOneWidget);
        expect(find.byKey(intro), findsNothing);

        answer.complete();
        await tester.pumpAndSettle();
        expect(find.byKey(_hold), findsNothing);
        expect(h.state(tester).sessionId, isNot('old-draft'));
        expect(find.byKey(intro), chatted ? findsOneWidget : findsNothing);
        expect(_bubbles(), chatted ? isEmpty : ['15a']);
      });
    }
  });

  testWidgets('伺服器沒有開這個功能：跟沒有引導時一樣，兩排都能選、沒有 Sydney', (tester) async {
    h.guide.supported = false;
    await open(tester);
    expect(_bubbles(), isEmpty);
    expect(find.byKey(_sydney), findsNothing);
    expect(find.byKey(_lockLine), findsNothing);
    await tapKey(tester, const ValueKey('practice-difficulty-easy'));
    await tapKey(tester, const ValueKey('practice-learning-mode-beginner'));
    expect(
      (h.state(tester).difficulty, h.state(tester).learningMode),
      ('easy', PracticeLearningMode.beginner),
    );
    await tapKey(tester, _cta);
    await sayTimes(tester, 5);
    expect(_bubbles(), isEmpty);
    expect(h.guide.requests, ['sync'], reason: '問到沒有這個功能之後就不再問');
    expect(h.chat.sent('chat').first, containsPair('difficulty', 'easy'));
  });

  testWidgets('伺服器開過又關掉：回到前景，還沒開聊的那一段就解開、沒有 Sydney，跟沒有這個功能時一樣', (tester) async {
    await open(tester);
    expect(_bubbles(), ['15a']);
    final sessionId = h.state(tester).sessionId;

    h.guide.supported = false;
    await leaveAndReturn(tester);
    expect(_bubbles(), isEmpty);
    expect(find.byKey(_sydney), findsNothing);
    expect(find.byKey(_lockLine), findsNothing);
    expect(h.state(tester).sessionId, sessionId);
    expect(
      (h.state(tester).difficulty, h.state(tester).learningMode),
      ('normal', PracticeLearningMode.beginner),
    );
    await tapKey(tester, const ValueKey('practice-difficulty-easy'));
    await tapKey(tester, const ValueKey('practice-learning-mode-standard'));
    await tapKey(tester, _cta);
    await sayTimes(tester, 5);
    expect(_bubbles(), isEmpty);
    expect(
      h.chat.sent('chat').first,
      allOf(
        containsPair('difficulty', 'easy'),
        containsPair('practiceMode', 'standard'),
      ),
    );
  });

  testWidgets('QA07 以前就聊過的帳號：不引導、可以自選，也不跳三個提醒', (tester) async {
    h.guide.seedLegacy('user-a');
    await open(tester);
    expect(_bubbles(), isEmpty);
    expect(find.byKey(_lockLine), findsNothing);
    await tapKey(tester, const ValueKey('practice-learning-mode-beginner'));
    await tapKey(tester, _cta);
    await sayTimes(tester, 5);
    expect(_bubbles(), isEmpty);
    expect(h.guide.requests.join(' '), isNot(contains('claim')));
  });

  testWidgets('QA07 提醒顯示中換了帳號：上一個帳號的收掉，看過的紀錄不會記到新帳號', (tester) async {
    await open(tester);
    await enterChat(tester);
    expect(_bubbles(), ['avatar']);
    h.gate.set(PracticeDataStatus.syncing);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(_bubbles(), isEmpty);
    expect(find.byKey(_sydney), findsNothing);

    await h.drafts.clear();
    h.gate.set(PracticeDataStatus.ready, owner: 'user-b');
    await tester.pumpAndSettle();
    await reopen(tester);
    expect(_bubbles(), ['15a'], reason: '新帳號從第一步開始');
    expect(h.guide.row('user-a')!.avatarSeen, isTrue);
    expect(h.guide.row('user-b')!.avatarSeen, isFalse);
    expect(h.guide.row('user-b')!.setupStep, PracticeGuideSetupStep.setup);
  });

  testWidgets('QA07 提醒顯示中換到另一個正聊到一半的帳號：一格都不會閃在他的對話上', (tester) async {
    await open(tester);
    await enterChat(tester);
    await say(tester);
    expect(_bubbles(), ['temperature']);
    h.gate.set(PracticeDataStatus.syncing);
    await tester.pump();

    await h.sessions.delete(h.sessions.recentSessions().single.id);
    await h.sessions.save(PracticeSession(
      id: 'other-account',
      createdAt: DateTime.now(),
      profileId: _girlN,
      practiceMode: PracticeLearningMode.beginner.wireName,
      messages: [
        PracticeMessage(role: 'user', text: '另一個帳號問的'),
        PracticeMessage(role: 'ai', text: '回另一個帳號的'),
      ],
      aiReplyCount: 1,
    ));
    h.gate.set(PracticeDataStatus.ready, owner: 'user-b');
    await tester.pump();
    expect(find.text('回另一個帳號的'), findsOneWidget);
    expect(_bubbles(), isEmpty);
    expect(find.byKey(_sydney), findsNothing);
    await tester.pumpAndSettle();
    expect(_bubbles(), isEmpty);
  });

  testWidgets('回到前景：別台剛聊成功過，還開著的第一局照樣固定，另開才可以選', (tester) async {
    await open(tester);
    expect(_bubbles(), ['15a']);
    h.guide.chatted.add('user-a');
    await leaveAndReturn(tester);
    expect(_bubbles(), isEmpty, reason: '已解鎖就不再補播');
    expect(find.byKey(_lockLine), findsOneWidget);
    expect(find.byKey(_cta).hitTestable(), findsOneWidget);
    await reopen(tester, profileId: _girlN);
    expect(find.byKey(_lockLine), findsNothing);
  });

  test('提醒的位置只跟著畫面大小走：同一塊照片區，兩步算出來的 Sydney 一模一樣', () {
    for (final size in const [
      Size(320, 150),
      Size(375, 230),
      Size(390, 420),
      Size(430, 500),
    ]) {
      final layout = PracticeSetupGuideLayout.of(size);
      expect(layout.sydney, PracticeSetupGuideLayout.of(size).sydney);
      expect(layout.sydney.top, greaterThanOrEqualTo(0));
      expect(layout.bubbleRight, lessThanOrEqualTo(size.width - 16));
      expect(
        math.max(layout.sydney.bottom, layout.floor),
        lessThanOrEqualTo(size.height),
      );
    }
  });
}
