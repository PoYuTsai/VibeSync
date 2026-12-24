// 首局引導還沒確認開著時（伺服器開關關著、引導的請求卡住或失敗、剛登入還沒問到），圖鑑與聊天頁跟沒有這個功能時
// 一樣：不等、不擋、不多抽（#266 主審第 1 輪 P1、P2-A、P2-B、P2-C）。以前開過、這次問不到的也一樣，最多等三秒；
// 答案晚一步才到，還沒開聊的那一段照答案改。
//
// 真的圖鑑、聊天頁、控制器與帳號進度，只有伺服器、登入的人與手機上的儲存是假的。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';

import '../../../helpers/fake_practice_guide.dart';
import '../../../helpers/onboarding_test_harness.dart';
import '../../../helpers/practice_onboarding_harness.dart';

const _cindy = PracticeOnboardingHarness.cindy;
const _girlSr = 'practice_girl_004';

const _hold = ValueKey('practice-account-hold');
const _lockLine = ValueKey('practice-first-setup-lock');
const _sydney = ValueKey('practice-guide-sydney');
const _cta = ValueKey('practice-start-chat-cta');
const _drawButton = ValueKey('collection-draw-button');
const _step1 = ValueKey('practice-guide-15a');
const _avatarCue = ValueKey('practice-guide-avatar');
const _temperatureCue = ValueKey('practice-guide-temperature');

/// 還沒確認開著的三種樣子。
final _answers = <String, void Function(FakePracticeGuideServer guide)>{
  '一直沒回': (guide) => guide.hold = (_) => Completer<void>().future,
  '回 503': (guide) => guide.offline = true,
  '回沒有這個功能': (guide) => guide.supported = false,
};

/// 回應遺失的那次翻牌，過期了沒由測試決定（正式是 30 分鐘）。
class _LostDraw extends PracticePendingDraw {
  _LostDraw()
      : super(
          currentProfileId: null,
          requestId: 'lost-response',
          savedAt: DateTime.now(),
        );

  bool expired = false;

  @override
  bool get isExpired => expired;
}

/// 舊版留下、還沒開聊的翻牌草稿；[locked]＝首局引導開著時翻的，鎖成首局。
PracticeDrawDraft _oldDraft({bool locked = false}) => PracticeDrawDraft(
      sessionId: 'old-draft',
      visiblePracticeThreadId: 'old-draft',
      roundIndex: 1,
      profileId: _girlSr,
      personaId: 'slow_worker',
      difficulty: locked ? 'normal' : 'challenge',
      difficultyPreference: locked
          ? PracticeDifficultyPreference.normal
          : PracticeDifficultyPreference.challenge,
      freeAllowance: 1,
      freeUsed: 1,
      freeRemaining: 0,
      extraCostMessages: 5,
      learningMode: locked
          ? PracticeLearningMode.beginner
          : PracticeLearningMode.standard,
      firstSetupLocked: locked ? true : null,
      nextResetAt: DateTime.now().add(const Duration(hours: 6)),
      createdAt: DateTime.now(),
    );

void main() {
  late PracticeOnboardingHarness h;

  setUpAll(loadOnboardingRealFonts);
  setUp(() => h = PracticeOnboardingHarness(collected: {_cindy}));

  /// 圖鑑的翻牌鈕會一直閃，等不到畫面靜止：固定推進到轉場走完。
  Future<void> passTransition(WidgetTester tester) async {
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  Future<void> launch(WidgetTester tester) async {
    applyDeviceFrame(
      tester,
      (name: '390x844', size: const Size(390, 844), top: 47.0, bottom: 34.0),
    );
    await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
  }

  Future<void> openCollection(WidgetTester tester) async {
    await launch(tester);
    unawaited(h.router.push('/practice-collection'));
    await passTransition(tester);
  }

  Future<void> tapKey(WidgetTester tester, Key key) async {
    await tester.tap(find.byKey(key));
    await passTransition(tester);
  }

  int draws() => h.chat.sent('draw_profile').length;

  /// 資料卡在、兩排選得動，沒有鎖、沒有 Sydney、沒有準備中或重試。
  Future<void> expectFreeCard(WidgetTester tester) async {
    expect(find.byKey(_hold), findsNothing);
    expect(find.byKey(_cta), findsOneWidget);
    expect(find.byKey(_lockLine), findsNothing);
    expect(find.byKey(_sydney), findsNothing);
    await tapKey(tester, const ValueKey('practice-difficulty-easy'));
    await tapKey(tester, const ValueKey('practice-learning-mode-beginner'));
    expect(
      (h.state(tester).difficulty, h.state(tester).learningMode),
      ('easy', PracticeLearningMode.beginner),
    );
  }

  for (final MapEntry(key: name, value: arrange) in _answers.entries) {
    group('引導的請求$name', () {
      testWidgets('點圖鑑的卡：資料卡馬上打開、可以自選、聊得下去', (tester) async {
        arrange(h.guide);
        await openCollection(tester);
        await tapKey(tester, const ValueKey('collection-card-$_cindy'));
        await expectFreeCard(tester);

        await tapKey(tester, _cta);
        await tester.enterText(find.byType(TextField), '妳今天忙嗎');
        await tester.pump();
        await tapKey(tester, const ValueKey('practice-send-button'));
        expect(
          h.chat.sent('chat').single,
          allOf(
            containsPair('difficulty', 'easy'),
            containsPair('practiceMode', 'beginner'),
          ),
        );
        expect(h.state(tester).aiReplyCount, 1);
      });

      testWidgets('按翻牌：同一下就送出', (tester) async {
        arrange(h.guide);
        await openCollection(tester);
        await tester.tap(find.byKey(_drawButton));
        await tester.pump();
        expect(draws(), 1);
        await passTransition(tester);
      });

      testWidgets('接回還沒開聊的舊草稿：資料卡馬上看得到、改得動', (tester) async {
        arrange(h.guide);
        await h.drafts.save(_oldDraft());
        await launch(tester);
        await h.openChat(tester, profileId: null, settle: false);
        await passTransition(tester);
        expect(h.state(tester).sessionId, 'old-draft');
        await expectFreeCard(tester);
      });
    });
  }

  group('以前開過、帳號還沒聊過，這次問不到', () {
    setUp(() => h.guide.rememberedOn(h.guideStore, h.owner));

    testWidgets('回 503：資料卡馬上打開、可以自選、聊得下去，沒有重試那一頁', (tester) async {
      h.guide.offline = true;
      await openCollection(tester);
      await tapKey(tester, const ValueKey('collection-card-$_cindy'));
      await expectFreeCard(tester);

      await tapKey(tester, _cta);
      await tester.enterText(find.byType(TextField), '妳今天忙嗎');
      await tester.pump();
      await tapKey(tester, const ValueKey('practice-send-button'));
      expect(
        h.chat.sent('chat').single,
        allOf(
          containsPair('difficulty', 'easy'),
          containsPair('practiceMode', 'beginner'),
        ),
      );
      expect(h.state(tester).aiReplyCount, 1);
    });

    testWidgets('一直沒回：最多等三秒就打開；答案晚到，同一張卡補成第一局', (tester) async {
      final answer = Completer<void>();
      h.guide.hold = (_) => answer.future;
      await launch(tester);
      await h.openChat(tester, settle: false);
      await passTransition(tester);
      await tester.pump(const Duration(milliseconds: 1700));
      expect(find.byKey(_hold), findsOneWidget);
      expect(find.byKey(_cta), findsNothing);
      await tester.pump(const Duration(milliseconds: 200));
      await expectFreeCard(tester);
      final sessionId = h.state(tester).sessionId;

      answer.complete();
      await passTransition(tester);
      expect(h.state(tester).sessionId, sessionId);
      expect(find.byKey(_lockLine), findsOneWidget);
      expect(find.byKey(_step1), findsOneWidget);
      expect(h.state(tester).difficulty, 'normal');
    });

    testWidgets('接回鎖成首局、還沒開聊的草稿：馬上打開、照樣鎖著，聊得下去', (tester) async {
      h.guide.offline = true;
      await h.drafts.save(_oldDraft(locked: true));
      await launch(tester);
      await h.openChat(tester, profileId: null, settle: false);
      await passTransition(tester);
      expect(h.state(tester).sessionId, 'old-draft');
      expect(find.byKey(_hold), findsNothing);
      expect(find.byKey(_lockLine), findsOneWidget);

      await tapKey(tester, _cta);
      await tester.enterText(find.byType(TextField), '妳今天忙嗎');
      await tester.pump();
      await tapKey(tester, const ValueKey('practice-send-button'));
      expect(
        h.chat.sent('chat').single,
        allOf(
          containsPair('sessionId', 'old-draft'),
          containsPair('practiceMode', 'beginner'),
        ),
      );
      expect(h.state(tester).aiReplyCount, 1);
    });
  });

  group('對話框已經打開、還沒開聊，答案才到', () {
    late Completer<void> answer;

    /// 照沒有引導時的樣子走到對話框。
    Future<void> openChatBox(WidgetTester tester) async {
      answer = Completer<void>();
      h.guide.hold = (_) => answer.future;
      await openCollection(tester);
      await tapKey(tester, const ValueKey('collection-card-$_cindy'));
      await tapKey(tester, _cta);
      expect(find.byKey(_avatarCue), findsNothing);
      expect(h.state(tester).firstSetupLocked, isNull);
    }

    testWidgets('還沒打字：這一段補成首局，現在就指大頭貼；沒看過的資料卡兩步還留著', (tester) async {
      await openChatBox(tester);
      answer.complete();
      await passTransition(tester);
      expect(h.state(tester).firstSetupLocked, isTrue);
      expect(find.byKey(_avatarCue), findsOneWidget);
      expect(h.guide.row(h.owner)!.avatarSeen, isTrue);
      expect(h.guide.row(h.owner)!.setupStep, PracticeGuideSetupStep.setup);
    });

    testWidgets('已經在打字：一樣補成首局，但不跳出來打斷，字都還在', (tester) async {
      await openChatBox(tester);
      await tester.enterText(find.byType(TextField), '妳今天');
      await tester.pump();
      answer.complete();
      await passTransition(tester);
      expect(h.state(tester).firstSetupLocked, isTrue);
      expect(find.byKey(_avatarCue), findsNothing);
      expect(find.text('妳今天'), findsOneWidget);
      expect(h.guide.row(h.owner)!.avatarSeen, isFalse);
    });
  });

  testWidgets('打開資料卡時沒問到、按「開始和她聊」時網路好了：再問一次，照樣指大頭貼', (tester) async {
    h.guide.offline = true;
    await openCollection(tester);
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    await expectFreeCard(tester);

    h.guide.offline = false;
    await tapKey(tester, _cta);
    expect(h.state(tester).firstSetupLocked, isTrue);
    expect(find.byKey(_avatarCue), findsOneWidget);
  });

  testWidgets('App 一直開著，伺服器才打開：還沒聊過的，過一分鐘再點一張卡，就是第一局、有 Sydney', (tester) async {
    var now = DateTime(2026, 12, 23, 9);
    h
      ..guideClock = (() => now)
      ..guide.supported = false;
    await openCollection(tester);
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    await expectFreeCard(tester);
    await tester.pageBack();
    await passTransition(tester);

    h.guide.supported = true;
    now = now.add(const Duration(minutes: 1));
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    expect(find.byKey(_lockLine), findsOneWidget);
    expect(find.byKey(_step1), findsOneWidget);
  });

  testWidgets('別台剛聊成功、這台一分鐘內才問過：先開成第一局，答案到了同一張卡就能選', (tester) async {
    await openCollection(tester);
    h.guide.seed(
      h.owner,
      chatted: true,
      lastDifficulty: PracticeDifficultyPreference.challenge,
    );
    final answer = Completer<void>();
    h.guide.hold = (_) => answer.future;
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    expect(find.byKey(_hold), findsNothing);
    expect(find.byKey(_lockLine), findsOneWidget);
    expect(find.byKey(_step1), findsOneWidget);
    final sessionId = h.state(tester).sessionId;

    answer.complete();
    await passTransition(tester);
    expect(h.state(tester).sessionId, sessionId);
    expect(h.state(tester).difficulty, 'challenge');
    await expectFreeCard(tester);
  });

  testWidgets('先開成第一局，替它問的卻一直問不到：同一張卡改成可以選；網路好了又問到還沒聊過，補回第一局', (tester) async {
    await openCollection(tester);
    final answer = Completer<void>();
    h.guide.hold = (_) => answer.future;
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    expect(find.byKey(_step1), findsOneWidget);
    final sessionId = h.state(tester).sessionId;

    h.guide.offline = true;
    answer.complete();
    await passTransition(tester);
    await expectFreeCard(tester);

    h.guide.offline = false;
    await tapKey(tester, _cta);
    expect(h.state(tester).sessionId, sessionId);
    expect(h.state(tester).firstSetupLocked, isTrue);
    expect(find.byKey(_avatarCue), findsOneWidget);
  });

  testWidgets('先開成第一局、已經進了對話才確定問不到：照樣聊得下去，溫度計照講', (tester) async {
    await openCollection(tester);
    final answer = Completer<void>();
    h.guide.hold = (_) => answer.future;
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    await tapKey(tester, const ValueKey('practice-guide-next'));
    await tapKey(tester, _cta);
    h.guide.offline = true;
    answer.complete();
    await passTransition(tester);
    expect(h.state(tester).firstSetupLocked, isNull);
    expect(tester.takeException(), isNull);

    h.guide.offline = false;
    await tester.enterText(find.byType(TextField), '妳今天忙嗎');
    await tester.pump();
    await tapKey(tester, const ValueKey('practice-send-button'));
    expect(h.state(tester).aiReplyCount, 1);
    expect(
      h.chat.sent('chat').single,
      containsPair('practiceMode', 'beginner'),
    );
    await passTransition(tester);
    expect(find.byKey(_temperatureCue), findsOneWidget);
  });

  testWidgets('第一則送出時引導都問不到、她回了才問到：不算老用戶，溫度計照講', (tester) async {
    h.guide.offline = true;
    await openCollection(tester);
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    await expectFreeCard(tester);
    await tapKey(tester, _cta);
    h.chat.onChat = (body) async {
      final reply = h.chat.chatReply(body);
      h.guide.offline = false;
      return reply;
    };
    await tester.enterText(find.byType(TextField), '妳今天忙嗎');
    await tester.pump();
    await tapKey(tester, const ValueKey('practice-send-button'));
    await passTransition(tester);
    expect(h.state(tester).aiReplyCount, 1);
    expect(h.guide.row(h.owner)!.cohort, PracticeGuideCohort.newcomer);
    expect(find.byKey(_temperatureCue), findsOneWidget);
  });

  testWidgets('上次記得沒有這個功能、這次一直沒回：一樣不等', (tester) async {
    await h.guideStore
        .save(PracticeGuideRecord(ownerId: h.owner, unsupported: true));
    h.guide.hold = (_) => Completer<void>().future;
    await openCollection(tester);
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    await expectFreeCard(tester);
  });

  testWidgets('翻牌重送：按下去時還能重送、引導晚回來時已經過期，還是用原本的編號', (tester) async {
    final lost = _LostDraw();
    await h.pendingDraws.save(lost);
    final answer = Completer<void>();
    h.guide
      ..supported = false
      ..hold = (_) => answer.future;
    await openCollection(tester);

    await tester.tap(find.byKey(_drawButton));
    await tester.pump();
    lost.expired = true;
    answer.complete();
    await passTransition(tester);
    expect(
      h.chat.sent('draw_profile').map((body) => body['requestId']),
      ['lost-response'],
      reason: '換了編號，伺服器就當成第二次翻牌',
    );
  });

  testWidgets('手上有舊草稿，從貼文付費續聊另一段：直接看到那段對話，不會被草稿蓋住', (tester) async {
    h.subscription.become(
      const SubscriptionState(tier: SubscriptionTierHelper.starter),
    );
    await h.drafts.save(_oldDraft());
    await h.sessions.save(PracticeSession(
      id: 'finished',
      createdAt: DateTime.now().subtract(const Duration(days: 1)),
      profileId: _cindy,
      messages: [
        PracticeMessage(role: 'user', text: '下次一起喝咖啡'),
        PracticeMessage(role: 'ai', text: '好啊看你誠意'),
      ],
      aiReplyCount: 1,
      debriefSummary: '整體不錯',
    ));
    h.guide.hold = (_) => Completer<void>().future;
    await launch(tester);
    await h.openChat(
      tester,
      quote: PracticeChatQuote(
        postKey: 'g:$_cindy:2026-12-07:0',
        profileId: _cindy,
        body: '今天試了新的貓眼色',
        postedAt: DateTime.now().subtract(const Duration(hours: 3)),
        owner: h.owner,
      ),
      settle: false,
    );
    await passTransition(tester);
    expect(h.state(tester).roundIndex, 2);
    expect(find.byKey(_hold), findsNothing);
    expect(find.text('好啊看你誠意'), findsOneWidget);
  });

  testWidgets('A 按了翻牌、他的引導一直沒回就換成 B：B 馬上能翻', (tester) async {
    h.guide.hold = (_) => Completer<void>().future;
    await openCollection(tester);
    await tester.tap(find.byKey(_drawButton));
    await tester.pump();

    h.guide.hold = null;
    h.gate.set(PracticeDataStatus.syncing);
    await passTransition(tester);
    h.gate.set(PracticeDataStatus.ready, owner: 'user-b');
    await passTransition(tester);
    final before = draws();
    await tester.tap(find.byKey(_drawButton));
    await tester.pump();
    expect(draws(), before + 1);
    await passTransition(tester);
  });

  testWidgets('伺服器其實開著、只是回得慢：先照以前的樣子開，問到了同一張卡補成第一局', (tester) async {
    final answer = Completer<void>();
    h.guide.hold = (_) => answer.future;
    await openCollection(tester);
    expect(h.guide.requests, ['sync'], reason: '圖鑑一打開就開始問');
    await tapKey(tester, const ValueKey('collection-card-$_cindy'));
    await expectFreeCard(tester);
    final sessionId = h.state(tester).sessionId;

    answer.complete();
    await passTransition(tester);
    final state = h.state(tester);
    expect(state.sessionId, sessionId);
    expect(
      (state.firstSetupLocked, state.difficulty, state.learningMode),
      (true, 'normal', PracticeLearningMode.beginner),
    );
    expect(find.byKey(_lockLine), findsOneWidget);
    expect(find.byKey(const ValueKey('practice-guide-15a')), findsOneWidget);
    expect(h.chat.sent('chat'), isEmpty);
  });
}
