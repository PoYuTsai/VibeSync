// #269 第 1 項：第一則送到伺服器、扣了額度，她的回覆卻沒收到（斷線、逾時、App 被關掉）。離開再回到她那裡、
// 或重開 App 再送，不能再扣一次。
//
// 伺服器照場次編號扣：同一個編號只在第一次入帳時扣一則、免費試玩算一場。所以這裡一律數「扣過幾個編號」。手機存檔
// 用真的 Hive，「重開 App」會把盒子關掉再打開：接得回來的只有真的寫進檔案的。
import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/features/analysis_history/data/providers/analysis_history_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_first_send_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';

import '../../../../../helpers/fake_practice_guide.dart';
import '../../../../../helpers/memory_analysis_history_repository.dart';

const _lily = 'practice_girl_010';
const _mia = 'practice_girl_004';

/// 前文裡有這一句，她就生不出回覆。
const _unanswerable = '接不下去的話';

/// 照正式伺服器記帳（`commit_practice_chat_turn`）：一個場次編號只扣一次，之後只加回合；模式在第一次入帳時定下來，
/// 同一場換一種就回 409。請求本身不對回 400，不扣（`validate.ts`）。
class _Server {
  /// 扣過額度的場次 → 她回過幾則。
  final ledger = <String, int>{};
  final _modes = <String, String>{};

  /// 沒有網路：請求到不了伺服器，什麼都沒發生。
  bool unreachable = false;

  /// 她回了、額度也扣了，回覆沒送到手機。
  bool losesReplies = false;

  /// 設了就先停住，等它完成才把回覆（或拒絕）送到手機。
  Completer<void>? replyOnTheWay;

  /// 免費用戶續聊同一位（第二輪起）會被擋。
  bool freeUser = false;

  /// 額度用完：還沒扣過的場次不給聊，扣過的照常。
  bool quotaUsedUp = false;

  /// 不給這位玩 Game。
  bool refusesGame = false;

  /// 暫時擋下：過一會兒就好，不是這一場不行。
  PracticeInvokeResponse? busy;

  /// 翻牌翻到誰。
  String nextDraw = _lily;

  Future<PracticeInvokeResponse> call(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    if (body['prefetch'] == true) return _ok({'prefetched': true});
    return switch (body['mode']) {
      'chat' => _chat(body),
      'debrief' => _debrief(),
      'draw_profile' => _draw(),
      _ => const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'unexpected_mode'},
        ),
    };
  }

  Future<PracticeInvokeResponse> _chat(Map<String, dynamic> body) async {
    if (unreachable) throw const SocketException('沒有網路');
    final answer = _answer(body);
    final lost = losesReplies && answer.status == 200;
    await replyOnTheWay?.future;
    if (lost) throw TimeoutException('回覆沒送到手機');
    return answer;
  }

  PracticeInvokeResponse _answer(Map<String, dynamic> body) {
    final id = body['sessionId'] as String;
    final mode = body['practiceMode'] as String;
    if (id.length > 64) return _refused(400, 'invalid_sessionId');
    if ('${body['memorySummary']}'.contains(RegExp(r'IMG_\d+'))) {
      return _refused(400, 'invalid_memorySummary');
    }
    if (freeUser && (body['roundIndex'] as int) > 1) {
      return _refused(402, 'practice_upgrade_required');
    }
    if ((_modes[id] ?? mode) != mode) {
      return _refused(409, 'practice_mode_locked');
    }
    if (refusesGame && mode == PracticeLearningMode.game.wireName) {
      return _refused(403, 'practice_game_sr_only');
    }
    final turns = (ledger[id] ?? 0) + 1;
    if (turns > kMaxPracticeAiReplies) {
      return _refused(409, 'practice_session_complete');
    }
    if (busy case final busy?) return busy;
    if (quotaUsedUp && turns == 1) return _refused(429, 'quota_exceeded');
    // 先生成、後扣款：生不出來就沒有扣。
    if ('${body['memorySummary']}'.contains(_unanswerable)) {
      return _refused(500, 'practice_generation_failed');
    }
    ledger[id] = turns;
    _modes[id] = mode;
    return _ok({
      'reply': '嗯？',
      'aiTurnCount': turns,
      'sessionComplete': false,
      'costDeducted': turns == 1 ? 1 : 0,
    });
  }

  Future<PracticeInvokeResponse> _debrief() async => _ok({
        'fallbackUsed': false,
        'generationSource': 'model',
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'card': {
          'summary': '聊得不錯',
          'strengths': ['接得住'],
          'watchouts': ['別太急'],
          'suggestedLine': '下次一起去？',
          'vibe': '暖',
        },
      });

  Future<PracticeInvokeResponse> _draw() async => _ok({
        'profile': {
          'profileId': nextDraw,
          'nameId': 'name',
          'professionId': 'profession',
          'photoId': nextDraw,
          'personaId': 'slow_worker',
        },
        'draw': {
          'costMessages': 0,
          'freeAllowance': 3,
          'freeUsed': 1,
          'freeRemaining': 2,
          'extraCostMessages': 5,
          'nextResetAt': '2099-01-01T04:00:00.000Z',
        },
        'usage': {'monthlyRemaining': 30, 'dailyRemaining': 15},
      });

  static PracticeInvokeResponse _ok(Map<String, dynamic> data) =>
      PracticeInvokeResponse(status: 200, data: data);

  static PracticeInvokeResponse _refused(int status, String error) =>
      PracticeInvokeResponse(status: status, data: {'error': error});
}

PracticeChatQuote _postOf(String profileId) => PracticeChatQuote(
      postKey: 'g:$profileId:2026-12-20:0',
      profileId: profileId,
      body: '今天的夕陽好美',
      postedAt: DateTime.now(),
      owner: null,
    );

/// 聊完、看過拆解的第一輪：付費可以續聊同一位。
PracticeSession _finishedRound(String id, {String profileId = _lily}) =>
    PracticeSession(
      id: id,
      createdAt: DateTime.now(),
      aiReplyCount: 1,
      messages: const [
        PracticeMessage(role: 'user', text: '上次聊到一半'),
        PracticeMessage(role: 'ai', text: '對呀'),
      ],
      profileId: profileId,
      visiblePracticeThreadId: id,
      roundIndex: 1,
      debriefSummary: '不錯',
    );

void main() {
  late Directory phone;
  late Box<PracticeSession> sessions;
  late Box<dynamic> settings;
  late _Server server;
  late ProviderContainer app;

  /// 登入的帳號；null＝沒掛資料關卡（跟原本的測試一樣）。
  String? owner;
  bool web = false;

  PracticeChatController chat() =>
      app.read(practiceChatControllerProvider.notifier);
  PracticeChatState state() => app.read(practiceChatControllerProvider);
  Iterable<String> texts() => state().messages.map((m) => m.text);

  /// 用手機上這份存檔開一個 App；網頁版再叫一次就是另一個分頁。
  ProviderContainer start() {
    final started = ProviderContainer(
      overrides: [
        practiceControllerApiFactoryProvider.overrideWithValue(
          (_, __) => PracticeChatApiService(invoker: server.call),
        ),
        analysisHistoryRepositoryProvider
            .overrideWithValue(MemoryAnalysisHistoryRepository()),
        practiceIsWebProvider.overrideWithValue(web),
        if (owner case final owner?) ...[
          practiceDataGateProvider
              .overrideWithValue(FakePracticeDataGate(owner: owner)),
          practiceSessionCredentialsProvider.overrideWithValue(
            () => PracticeSessionCredentials(
              userId: owner,
              accessToken: 'token',
            ),
          ),
          ...(FakePracticeGuideServer()..supported = false).overrides(),
        ],
      ],
    );
    // 圖鑑頁一直看著聊天的控制器：離開聊天、再點一張卡，都還是同一個。
    started.listen(practiceChatControllerProvider, (_, __) {});
    return started;
  }

  Future<void> openApp() async {
    sessions = await Hive.openBox<PracticeSession>('practice_sessions');
    settings = await Hive.openBox<dynamic>(AppConstants.settingsBox);
    app = start();
  }

  Future<void> closeApp() async {
    app.dispose();
    await sessions.close();
    await settings.close();
  }

  Future<void> relaunch() async {
    await closeApp();
    await openApp();
  }

  setUp(() async {
    phone = await Directory.systemTemp.createTemp('practice_first_send');
    Hive.init(phone.path);
    if (!Hive.isAdapterRegistered(22)) {
      Hive.registerAdapter(PracticeMessageAdapter());
    }
    if (!Hive.isAdapterRegistered(23)) {
      Hive.registerAdapter(PracticeSessionAdapter());
    }
    server = _Server();
    owner = null;
    web = false;
    await openApp();
  });

  tearDown(() async {
    await closeApp();
    await phone.delete(recursive: true);
  });

  /// 送出第一則：伺服器扣了，回覆沒收到。
  Future<void> sendAndLoseReply() async {
    server.losesReplies = true;
    await chat().sendMessage('嗨');
    server.losesReplies = false;
    expect(server.ledger, hasLength(1), reason: '這一則伺服器已經扣了');
    expect(state().aiReplyCount, 0);
  }

  /// 沒有網路：伺服器沒收到，手機一樣記下了這一場。
  Future<void> sendOffline() async {
    server.unreachable = true;
    await chat().sendMessage('嗨');
    server.unreachable = false;
  }

  /// 再送一次：收得到回覆，而且沒有扣第二次。
  Future<void> resendWithoutPayingAgain() async {
    await chat().sendMessage('嗨');
    expect(state().errorMessage, isNull);
    expect(state().messages.last.role, 'ai');
    expect(server.ledger, hasLength(1), reason: '同一場只能扣一次');
  }

  group('第一則的回覆沒收到，再送只扣一次', () {
    test('回圖鑑再點同一位', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();

      chat().startSessionWithProfile(_lily);

      await resendWithoutPayingAgain();
      expect(texts(), ['嗨', '嗯？']);
    });

    test('重開 App 再點同一位', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();

      await relaunch();
      chat().startSessionWithProfile(_lily);

      await resendWithoutPayingAgain();
    });

    test('翻到她、從圖鑑點她的卡才送：重開 App 接回翻好的牌，再點她的卡', () async {
      await chat().drawNewPracticeGirl();
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();

      await relaunch();
      expect(state().girl?.profileId, _lily, reason: '翻好的那張牌還在');
      chat().startSessionWithProfile(_lily);

      await resendWithoutPayingAgain();
    });

    test('翻到她就送，之後又翻了別位：點回她', () async {
      await chat().drawNewPracticeGirl();
      await sendAndLoseReply();

      server.nextDraw = _mia;
      await chat().drawNewPracticeGirl();
      expect(state().girl?.profileId, _mia);
      chat().startSessionWithProfile(_lily);

      await resendWithoutPayingAgain();
    });

    test('沒等她回就去找別位、跟別位聊過，再點回來', () async {
      chat().startSessionWithProfile(_lily);
      final replyOnTheWay = server.replyOnTheWay = Completer<void>();
      final sending = chat().sendMessage('嗨');
      await pumpEventQueue();
      chat().startSessionWithProfile(_mia);
      server.replyOnTheWay = null;
      replyOnTheWay.complete();
      await sending;
      expect(state().messages, isEmpty, reason: '她的回覆到了，人已經不在那一場');
      await chat().sendMessage('嗨');
      expect(server.ledger, hasLength(2), reason: '兩位各扣一次');

      chat().startSessionWithProfile(_lily);
      await chat().sendMessage('嗨');

      expect(state().girl?.profileId, _lily);
      expect(texts(), ['嗨', '嗯？']);
      expect(server.ledger, hasLength(2), reason: '她那一場不能再扣');
    });

    test('沒等她回就去看別位、她回之前又點回來：晚到的那則不顯示，再送不多扣', () async {
      chat().startSessionWithProfile(_lily);
      final replyOnTheWay = server.replyOnTheWay = Completer<void>();
      final sending = chat().sendMessage('嗨');
      await pumpEventQueue();
      chat().startSessionWithProfile(_mia);
      chat().startSessionWithProfile(_lily);
      server.replyOnTheWay = null;
      replyOnTheWay.complete();
      await sending;
      expect(state().messages, isEmpty);

      await resendWithoutPayingAgain();
      expect(texts(), ['嗨', '嗯？']);
    });

    test('正在等別位回覆的時候點回她：到她那一場，不會停在別位那裡', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      chat().startSessionWithProfile(_mia);
      final replyOnTheWay = server.replyOnTheWay = Completer<void>();
      final sending = chat().sendMessage('嗨');
      await pumpEventQueue();

      chat().startSessionWithProfile(_lily);
      server.replyOnTheWay = null;
      replyOnTheWay.complete();
      await sending;
      expect(server.ledger, hasLength(2), reason: '兩位各扣一次');
      await chat().sendMessage('嗨');

      expect(state().girl?.profileId, _lily);
      expect(texts(), ['嗨', '嗯？']);
      expect(server.ledger, hasLength(2), reason: '她那一場不能再扣');
    });

    test('最後一則額度剛好扣在這一場：額度用完了，再點回來也送得出去', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      server.quotaUsedUp = true;

      chat().startSessionWithProfile(_lily);

      await resendWithoutPayingAgain();
    });

    for (final (how, status, answer) in [
      ('伺服器說送得太頻繁', 429, {'code': 'MODEL_RATE_LIMITED'}),
      ('在伺服器前面就被限流（認不得的 429，App 會當成額度用完）', 429, const {}),
      ('她剛好生不出回覆', 500, {'error': 'practice_generation_failed'}),
    ]) {
      test('再送時$how：還是那一場，過一會兒回來送不多扣', () async {
        chat().startSessionWithProfile(_lily);
        await sendAndLoseReply();
        server.busy = PracticeInvokeResponse(status: status, data: answer);
        await chat().sendMessage('嗨');
        expect(state().restoreText, '嗨');
        server.busy = null;

        chat().startSessionWithProfile(_mia);
        chat().startSessionWithProfile(_lily);

        await resendWithoutPayingAgain();
      });
    }

    test('等回覆的時候離開又點回來：留在同一場，回覆照樣出現', () async {
      chat().startSessionWithProfile(_lily);
      final replyOnTheWay = server.replyOnTheWay = Completer<void>();
      final sending = chat().sendMessage('嗨');
      await pumpEventQueue();

      chat().startSessionWithProfile(_lily);
      expect(texts(), ['嗨'], reason: '剛送出的那則還在畫面上');
      expect(state().isSending, isTrue);
      replyOnTheWay.complete();
      await sending;

      expect(texts(), ['嗨', '嗯？']);
      expect(server.ledger.values, [1]);
    });

    test('免費用戶看完拆解按「重新開始」的那一場', () async {
      await PracticeSessionRepository(sessions).save(_finishedRound('last'));
      chat().startFreshSessionWithProfile(_lily);
      await sendAndLoseReply();

      await relaunch();
      chat().startSessionWithProfile(_lily);

      await resendWithoutPayingAgain();
    });

    test('從她的貼文按 ✈︎ 進來的那一場：再從貼文進來', () async {
      PracticeCircleQuoteOpen openFromPost() => chat().openFromCircleQuote(
            profileId: _lily,
            quote: _postOf(_lily),
            isPaid: true,
          );
      expect(openFromPost(), PracticeCircleQuoteOpen.fresh);
      await sendAndLoseReply();

      expect(openFromPost(), PracticeCircleQuoteOpen.fresh);
      expect(state().pendingQuote?.profileId, _lily, reason: '這次的貼文照樣帶著');

      await resendWithoutPayingAgain();
    });

    test('付費用戶從圖鑑重新認識她、回覆沒收到：從她的貼文進來也是回那一場，不另外接上一段', () async {
      await PracticeSessionRepository(sessions).save(_finishedRound('last'));
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();

      chat().openFromCircleQuote(
        profileId: _lily,
        quote: _postOf(_lily),
        isPaid: true,
      );

      await resendWithoutPayingAgain();
    });

    test('等回覆的時候改從她的貼文進來：留在同一場，貼文帶在下一則', () async {
      chat().startSessionWithProfile(_lily);
      final replyOnTheWay = server.replyOnTheWay = Completer<void>();
      final sending = chat().sendMessage('嗨');
      await pumpEventQueue();

      final opened = chat().openFromCircleQuote(
        profileId: _lily,
        quote: _postOf(_lily),
        isPaid: false,
      );
      expect(opened, PracticeCircleQuoteOpen.resumed);
      replyOnTheWay.complete();
      await sending;

      expect(texts(), ['嗨', '嗯？']);
      expect(state().pendingQuote?.profileId, _lily);
      expect(server.ledger.values, [1]);
    });
  });

  group('付費續聊的第一則沒收到，再送只扣一次', () {
    /// 看完拆解按「續聊同一位」，新的一輪第一則沒收到回覆。
    Future<void> continueAndLoseReply() async {
      final last = _finishedRound('last');
      await PracticeSessionRepository(sessions).save(last);
      chat().resumeSession(last);
      chat().continueWithSamePartner(isPaid: true);
      await sendAndLoseReply();
    }

    void expectBackInSecondRound() {
      expect(state().roundIndex, 2);
      expect(state().visiblePracticeThreadId, 'last');
      expect(texts(), ['上次聊到一半', '對呀'], reason: '她記得前面的對話');
    }

    test('重開 App 再點她的卡：回到同一輪', () async {
      await continueAndLoseReply();

      await relaunch();
      chat().startSessionWithProfile(_lily, isPaid: true);

      expectBackInSecondRound();
      await resendWithoutPayingAgain();
      expect(texts(), ['上次聊到一半', '對呀', '嗨', '嗯？']);
    });

    test('再送時沒有網路：還是那一輪，連上了再送不多扣', () async {
      await continueAndLoseReply();
      await sendOffline();

      chat().startSessionWithProfile(_lily, isPaid: true);

      expectBackInSecondRound();
      await resendWithoutPayingAgain();
    });

    test('從她的貼文按 ✈︎ 進來：接著上一段，還是同一輪', () async {
      await continueAndLoseReply();

      final opened = chat().openFromCircleQuote(
        profileId: _lily,
        quote: _postOf(_lily),
        isPaid: true,
      );

      expect(opened, PracticeCircleQuoteOpen.continued);
      expectBackInSecondRound();
      await resendWithoutPayingAgain();
    });

    test('續聊的是較舊的那一段、中間還有別段：從她的貼文進來也回到那一輪', () async {
      await continueAndLoseReply();
      await PracticeSessionRepository(sessions).save(_finishedRound('newer'));

      final opened = chat().openFromCircleQuote(
        profileId: _lily,
        quote: _postOf(_lily),
        isPaid: true,
      );

      expect(opened, PracticeCircleQuoteOpen.continued);
      expectBackInSecondRound();
      expect(state().pendingQuote?.profileId, _lily);
      await resendWithoutPayingAgain();
    });

    test('私訊引用關著時從她的貼文進來（照一般進來）：也回到那一輪', () async {
      await continueAndLoseReply();
      final quoteOff = PracticeChatController(
        api: PracticeChatApiService(invoker: server.call),
        repository: PracticeSessionRepository(sessions),
        pendingFirstSendStore:
            HivePracticePendingFirstSendStore(() => settings, ownerId: null),
        circleDmQuote: () => false,
      );
      addTearDown(quoteOff.dispose);

      final opened = quoteOff.openFromCircleQuote(
        profileId: _lily,
        quote: _postOf(_lily),
        isPaid: true,
      );

      expect(opened, PracticeCircleQuoteOpen.ordinary);
      expect(quoteOff.currentState.sessionId, state().sessionId);
    });

    test('上一輪已經從「最近練習」刪掉：開新的一場，不會卡住，也不跟那一輪混在一起', () async {
      await continueAndLoseReply();
      final lostRound = state().sessionId;
      await chat().deleteVisibleThread('last');

      chat().startSessionWithProfile(_lily, isPaid: true);
      await chat().sendMessage('嗨');

      expect(state().roundIndex, 1);
      expect(texts(), ['嗨', '嗯？']);
      expect(state().sessionId, isNot(lostRound));
    });

    test('同一天也翻到過她、那張牌還沒聊：重開 App 接回那張牌，不跟那一輪混在一起', () async {
      await chat().drawNewPracticeGirl();
      final drawn = state().sessionId;
      await continueAndLoseReply();

      await relaunch();

      expect(state().sessionId, drawn);
      expect(state().visiblePracticeThreadId, drawn);
      expect(state().roundIndex, 1);
    });

    test('改續聊她的另一段：用新的編號，不跟那一輪混在一起', () async {
      await continueAndLoseReply();
      final lostRound = state().sessionId;
      final other = _finishedRound('other');
      await PracticeSessionRepository(sessions).save(other);

      chat().resumeSession(other);
      chat().continueWithSamePartner(isPaid: true);

      expect(state().visiblePracticeThreadId, 'other');
      expect(state().sessionId, isNot(lostRound));
    });

    test('方案到期變免費：點她的卡、從她的貼文進來，都照舊開新的一場', () async {
      await continueAndLoseReply();
      server.freeUser = true;

      final opened = chat().openFromCircleQuote(
        profileId: _lily,
        quote: _postOf(_lily),
        isPaid: false,
      );
      expect(opened, PracticeCircleQuoteOpen.fresh);
      expect(state().roundIndex, 1);
      expect(state().messages, isEmpty);

      chat().startSessionWithProfile(_lily);
      await chat().sendMessage('嗨');
      expect(state().roundIndex, 1);
      expect(texts(), ['嗨', '嗯？']);
    });

    test('方案剛到期、手機還不知道：伺服器不給續聊，下一次點她就開新的一場', () async {
      await continueAndLoseReply();
      server.freeUser = true;
      chat().startSessionWithProfile(_lily, isPaid: true);
      await chat().sendMessage('嗨');
      expect(state().upgradeRequired, isTrue);

      chat().startSessionWithProfile(_lily, isPaid: true);
      await chat().sendMessage('嗨');

      expect(state().roundIndex, 1);
      expect(texts(), ['嗨', '嗯？']);
    });
  });

  group('回到那一場時，設定跟當時一樣', () {
    test('難度與模式都在，伺服器不會因為模式不同擋下', () async {
      chat().startSessionWithProfile(_lily);
      chat().setDifficultyPreference(PracticeDifficultyPreference.challenge);
      await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
      await sendAndLoseReply();

      await relaunch();
      chat().startSessionWithProfile(_lily);

      expect(state().difficulty, 'challenge');
      expect(
        state().difficultyPreference,
        PracticeDifficultyPreference.challenge,
      );
      expect(state().learningMode, PracticeLearningMode.beginner);
      expect(state().temperatureScore, isNotNull);
      await resendWithoutPayingAgain();
    });

    test('翻牌草稿記的是翻到時的設定：重開 App 再點她，照送出那一則時的', () async {
      await chat().drawNewPracticeGirl();
      // 翻好先去聊完另一場新手模式的，再點她的卡：設定沿用新手，草稿還是翻到時的標準。
      final other = PracticeSession(
        id: 'other',
        createdAt: DateTime.now(),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '在嗎'),
          PracticeMessage(role: 'ai', text: '在'),
        ],
        profileId: _mia,
        practiceMode: PracticeLearningMode.beginner.wireName,
      );
      await PracticeSessionRepository(sessions).save(other);
      chat().resumeSession(other);
      await chat().closeCurrentSession();
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();

      await relaunch();
      expect(state().learningMode, PracticeLearningMode.standard);
      chat().startSessionWithProfile(_lily);

      expect(state().learningMode, PracticeLearningMode.beginner);
      expect(state().temperatureScore, isNotNull);
      await resendWithoutPayingAgain();
    });

    test('換模式被伺服器擋下：再點回來是原本的模式，送得出去', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
      await chat().sendMessage('嗨');
      expect(state().errorMessage, contains('切回原本的模式'));

      chat().startSessionWithProfile(_mia);
      chat().startSessionWithProfile(_lily);

      expect(state().learningMode, PracticeLearningMode.standard);
      await resendWithoutPayingAgain();
    });

    group('換了模式再送，兩次都沒收到回覆', () {
      test('入帳的是後一種：再點回來就是它，送得出去', () async {
        chat().startSessionWithProfile(_lily);
        await sendOffline();
        await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
        await sendAndLoseReply();

        await relaunch();
        chat().startSessionWithProfile(_lily);

        expect(state().learningMode, PracticeLearningMode.beginner);
        await resendWithoutPayingAgain();
      });

      test('入帳的是前一種：伺服器說不對之後，再點回來換成前一種，不會一直卡住', () async {
        chat().startSessionWithProfile(_lily);
        await sendAndLoseReply();
        await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
        await sendOffline();

        await relaunch();
        chat().startSessionWithProfile(_lily);
        expect(state().learningMode, PracticeLearningMode.beginner);
        await chat().sendMessage('嗨');
        expect(state().errorMessage, contains('切回原本的模式'));
        chat().startSessionWithProfile(_mia);
        chat().startSessionWithProfile(_lily);

        expect(state().learningMode, PracticeLearningMode.standard);
        await resendWithoutPayingAgain();
      });
    });
  });

  group('重開 App 接回翻好的牌：照草稿，不拿那些紀錄換掉', () {
    for (final (how, forget) in [
      (
        '舊版送的，本來就沒記',
        () => settings.delete(HivePracticePendingFirstSendStore.storageKey),
      ),
      (
        '被之後的 20 場擠掉了',
        () async {
          for (var i = 0; i < PracticePendingFirstSendStore.maxSessions; i++) {
            chat().startSessionWithProfile('practice_girl_0${11 + i}');
            await sendOffline();
          }
        },
      ),
    ]) {
      test('翻到她就送、沒收到，那一筆$how；又點她、沒有網路送過一次：接回來再送不多扣', () async {
        await chat().drawNewPracticeGirl();
        chat().setDifficultyPreference(PracticeDifficultyPreference.challenge);
        await sendAndLoseReply();
        await forget();
        expect(
          '${settings.get(HivePracticePendingFirstSendStore.storageKey)}',
          isNot(contains(_lily)),
        );
        chat().startSessionWithProfile(_lily);
        await sendOffline();

        await relaunch();

        expect(state().difficulty, 'challenge', reason: '接回的是翻好的那張牌');
        await resendWithoutPayingAgain();
      });
    }

    // 不接回來的話，要再用一次免費翻牌才有得聊（#270 主審第 2 輪 P1-5）。
    test('翻到她就送、對話存好了，草稿還沒清掉 App 就被關掉：看完拆解再重開，那張牌還在', () async {
      await chat().drawNewPracticeGirl();
      final notCleared = Map<dynamic, dynamic>.of(settings.toMap());
      await chat().sendMessage('嗨');
      await settings.putAll(notCleared);
      await relaunch();
      await chat().endPractice();

      await relaunch();

      expect(state().girl?.profileId, _lily);
      expect(state().isRevealed, isTrue);
    });
  });

  // 沿用草稿那個編號的話，聊完的那場之後會被重開接回來的空白對話蓋掉；多扣一則是原本就有的（#272）。
  group('翻牌草稿還記著的那一場：不沿用，跟原本一樣是新的一場', () {
    for (final (how, comeBack) in <(String, Future<void> Function())>[
      ('從圖鑑點她', () async => chat().startSessionWithProfile(_lily)),
      (
        '重開 App 再點她',
        () async {
          await relaunch();
          chat().startSessionWithProfile(_lily);
        },
      ),
      (
        '從她的貼文按 ✈︎ 進來',
        () async => chat().openFromCircleQuote(
              profileId: _lily,
              quote: _postOf(_lily),
              isPaid: true,
            ),
      ),
    ]) {
      test('$how再送：聊完、草稿還沒清掉 App 就被關掉，重開再送一句，聊完的那場還在', () async {
        await chat().drawNewPracticeGirl();
        final drawn = state().sessionId;
        await sendAndLoseReply();
        await comeBack();
        final finished = state().sessionId;
        expect(finished, isNot(drawn));

        final notCleared = Map<dynamic, dynamic>.of(settings.toMap());
        await chat().sendMessage('嗨');
        expect(server.ledger, hasLength(2));
        await settings.putAll(notCleared);
        await relaunch();
        expect(state().sessionId, finished, reason: '還沒聊完的那一場接得回來');
        await chat().endPractice();
        await relaunch();
        expect(state().sessionId, drawn, reason: '接回翻好的那張牌');
        await chat().sendMessage('另一句');

        final kept = PracticeSessionRepository(sessions).getById(finished)!;
        expect(kept.messages.map((m) => m.text), ['嗨', '嗯？']);
        expect(kept.hasDebrief, isTrue);
      });
    }

    test('還在等她回、又點她：也是新的一場，晚到的那則不混進來', () async {
      await chat().drawNewPracticeGirl();
      final drawn = state().sessionId;
      server.replyOnTheWay = Completer<void>();
      final waiting = chat().sendMessage('嗨');
      await pumpEventQueue();
      chat().startSessionWithProfile(_lily);
      expect(state().sessionId, isNot(drawn));
      server.replyOnTheWay!.complete();
      await waiting;
      server.replyOnTheWay = null;
      expect(state().messages, isEmpty);
    });

    test('之後又翻到同一位：也是新的一場', () async {
      await chat().drawNewPracticeGirl();
      final drawn = state().sessionId;
      await sendAndLoseReply();
      await chat().drawNewPracticeGirl();
      expect(state().sessionId, isNot(drawn));
    });

    test('留在原頁、或重開 App 接回來直接再送：同一個編號，不多扣', () async {
      await chat().drawNewPracticeGirl();
      await sendAndLoseReply();
      await relaunch();
      await resendWithoutPayingAgain();
    });
  });

  group('伺服器每次都會拒的：點她就開新的一場，不會卡住', () {
    for (final (why, firstLine) in [
      ('第一句的照片編號進了前文摘要', '照片編號 IMG_1234'),
      ('第一句讓她每次都生不出回覆', _unanswerable),
    ]) {
      for (final lostOnce in [false, true]) {
        test('續聊第三輪，$why${lostOnce ? '（前一次沒有網路）' : ''}', () async {
          final last = _finishedRound('last').copyWith(
            roundIndex: 2,
            messages: [
              for (var i = 0; i < 40; i++) ...[
                PracticeMessage(role: 'user', text: i == 0 ? firstLine : '在嗎'),
                const PracticeMessage(role: 'ai', text: '好看'),
              ],
            ],
          );
          await PracticeSessionRepository(sessions).save(last);
          chat().resumeSession(last);
          chat().continueWithSamePartner(isPaid: true);
          if (lostOnce) await sendOffline();
          await chat().sendMessage('嗨');
          expect(state().roundIndex, 3);
          expect(state().restoreText, '嗨');
          expect(server.ledger, isEmpty);

          chat().startSessionWithProfile(_lily, isPaid: true);
          await chat().sendMessage('嗨');

          expect(state().roundIndex, 1);
          expect(texts(), ['嗨', '嗯？']);
        });
      }
    }

    test('壞掉的紀錄（編號太長）：當作沒有', () async {
      const key = HivePracticePendingFirstSendStore.storageKey;
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      final broken = '${settings.get(key)}'
          .replaceAll(state().sessionId, ''.padLeft(65, 'x'));
      await settings.put(key, broken);

      chat().startSessionWithProfile(_lily);
      await chat().sendMessage('嗨');

      expect(texts(), ['嗨', '嗯？']);
    });
  });

  test('上一個帳號的紀錄還留在手機上（退回舊版登出、換人登入，再升級）：讀不到，設定也不沿用', () async {
    owner = 'user-a';
    await relaunch();
    chat().startSessionWithProfile(_lily);
    chat().setDifficultyPreference(PracticeDifficultyPreference.challenge);
    await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
    await sendAndLoseReply();
    final theirs = state().sessionId;
    await relaunch();
    chat().startSessionWithProfile(_lily);
    expect(state().sessionId, theirs, reason: '自己的還在');

    owner = 'user-b';
    await relaunch();
    chat().startSessionWithProfile(_lily);

    expect(state().sessionId, isNot(theirs));
    expect(state().difficulty, 'normal');
    expect(state().learningMode, PracticeLearningMode.standard);
  });

  for (final (how, leave) in [
    ('離開練習室', () => app.invalidate(practiceChatControllerProvider)),
    ('點了別位', () => chat().startSessionWithProfile(_mia)),
  ]) {
    test('$how之後才收到的拒絕：不清掉回來用同一個編號再送的那一筆', () async {
      chat().startSessionWithProfile(_lily);
      server.quotaUsedUp = true;
      final refusal = server.replyOnTheWay = Completer<void>();
      final refused = chat().sendMessage('嗨');
      await pumpEventQueue();
      leave();
      // 升級之後回來再送：這次扣了，回覆沒收到。
      server
        ..quotaUsedUp = false
        ..replyOnTheWay = null;
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      refusal.complete();
      await refused;

      chat().startSessionWithProfile(_mia);
      chat().startSessionWithProfile(_lily);

      await resendWithoutPayingAgain();
    });
  }

  group('網頁版：存檔是每個分頁共用的，不沿用編號', () {
    setUp(() {
      web = true;
      return relaunch();
    });

    /// 另一個分頁也送一句，兩段對話都要在。
    Future<void> expectBothTabsKept(PracticeChatController otherTab) async {
      await chat().sendMessage('第一個分頁');
      await otherTab.sendMessage('第二個分頁');

      expect(
        PracticeSessionRepository(sessions)
            .recentSessions()
            .map((session) => session.messages.first.text),
        unorderedEquals(['第一個分頁', '第二個分頁']),
      );
    }

    PracticeChatController openOtherTab() {
      final otherTab = start();
      addTearDown(otherTab.dispose);
      return otherTab.read(practiceChatControllerProvider.notifier);
    }

    test('兩個分頁都點她，這邊沒收到回覆、再點她：兩段對話都留著', () async {
      chat().startSessionWithProfile(_lily);
      final otherTab = openOtherTab();
      await sendAndLoseReply();
      chat().startSessionWithProfile(_lily);
      otherTab.startSessionWithProfile(_lily);

      await expectBothTabsKept(otherTab);
    });

    test('兩個分頁都接回同一張翻好的牌，這邊沒收到回覆、再點她：兩段對話都留著', () async {
      await chat().drawNewPracticeGirl();
      final otherTab = openOtherTab();
      await sendAndLoseReply();
      chat().startSessionWithProfile(_lily);

      await expectBothTabsKept(otherTab);
    });

    test('兩個分頁都接回同一張翻好的牌，這邊沒收到回覆、又翻到別位才點回她：兩段對話都留著', () async {
      await chat().drawNewPracticeGirl();
      final otherTab = openOtherTab();
      await sendAndLoseReply();
      server.nextDraw = _mia;
      await chat().drawNewPracticeGirl();
      chat().startSessionWithProfile(_lily);

      await expectBothTabsKept(otherTab);
    });

    test('兩個分頁都接回同一張翻好的牌，這邊還在等回覆就再點她：兩段對話都留著', () async {
      await chat().drawNewPracticeGirl();
      final otherTab = openOtherTab();
      final replyOnTheWay = server.replyOnTheWay = Completer<void>();
      final sending = chat().sendMessage('嗨');
      await pumpEventQueue();
      chat().startSessionWithProfile(_lily);
      server.replyOnTheWay = null;
      replyOnTheWay.complete();
      await sending;

      await expectBothTabsKept(otherTab);
    });
  });

  group('不該沿用的照舊', () {
    test('收到回覆、聊完之後再點她：新的一場，照常扣', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      chat().startSessionWithProfile(_lily);
      await resendWithoutPayingAgain();
      await chat().closeCurrentSession();

      chat().startSessionWithProfile(_lily);
      await chat().sendMessage('又是我');

      expect(texts(), ['又是我', '嗯？']);
      expect(server.ledger, hasLength(2));
    });

    group('回覆存好了，還沒清掉那一筆 App 就被關掉', () {
      late String answered;

      /// 清掉之後把送出那時的設定盒放回去，等於沒來得及清。
      Future<void> replyArrivesButAppDies() async {
        chat().startSessionWithProfile(_lily);
        await sendAndLoseReply();
        final notCleared = Map<dynamic, dynamic>.of(settings.toMap());
        await chat().sendMessage('嗨');
        answered = state().sessionId;
        await settings.putAll(notCleared);
        await relaunch();
        expect(state().sessionId, answered, reason: '還沒聊完的那一場接得回來');
      }

      test('聊完再點她：新的一場', () async {
        await replyArrivesButAppDies();
        await chat().closeCurrentSession();

        chat().startSessionWithProfile(_lily);

        expect(state().sessionId, isNot(answered));
      });

      test('再聊一則就補清：那一段之後被擠掉，也不會又回到舊的編號', () async {
        await replyArrivesButAppDies();

        await chat().sendMessage('在忙嗎');

        expect(texts(), ['嗨', '嗯？', '在忙嗎', '嗯？']);
        expect(
          settings.values.where((value) => '$value'.contains(answered)),
          isEmpty,
        );
      });
    });

    test('別位的不拿來用', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();

      chat().startSessionWithProfile(_mia);
      await chat().sendMessage('嗨');

      expect(server.ledger, hasLength(2));
    });

    test('還有沒聊完的一場：點她的卡照舊接回那一場', () async {
      await PracticeSessionRepository(sessions).save(PracticeSession(
        id: 'open',
        createdAt: DateTime.now(),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '在嗎'),
          PracticeMessage(role: 'ai', text: '在'),
        ],
        profileId: _lily,
      ));
      chat().startFreshSessionWithProfile(_lily);
      await sendAndLoseReply();

      chat().startSessionWithProfile(_lily);

      expect(state().sessionId, 'open');
    });

    test('伺服器說那一場已經滿了：下一次點她就開新的一場，不會卡住', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      server.ledger[state().sessionId] = kMaxPracticeAiReplies;
      await chat().sendMessage('嗨');
      expect(state().sessionComplete, isTrue);

      chat().startSessionWithProfile(_lily);
      await chat().sendMessage('嗨');

      expect(texts(), ['嗨', '嗯？']);
    });

    test('額度用完被擋下、沒扣過：不記這一場，下次點她照舊用現在的設定開新的', () async {
      chat().startSessionWithProfile(_lily);
      server.quotaUsedUp = true;
      await chat().sendMessage('嗨');
      expect(state().quotaExceeded, isTrue);
      final refused = state().sessionId;
      server.quotaUsedUp = false;

      chat().startSessionWithProfile(_mia);
      await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
      chat().startSessionWithProfile(_lily);

      expect(state().sessionId, isNot(refused));
      expect(state().learningMode, PracticeLearningMode.beginner);
    });

    for (final lostOnce in [false, true]) {
      test(
          '伺服器不給玩 Game、退回標準${lostOnce ? '（前一次沒有網路）' : ''}：'
          '下次點她不會又帶回 Game', () async {
        chat().startSessionWithProfile(_mia);
        await chat().setPracticeLearningMode(PracticeLearningMode.game);
        server.refusesGame = true;
        if (lostOnce) {
          server.unreachable = true;
          await chat().sendMessage('嗨');
          server.unreachable = false;
        }
        await chat().sendMessage('嗨');
        expect(state().learningMode, PracticeLearningMode.standard);

        chat().startSessionWithProfile(_mia);

        expect(state().learningMode, PracticeLearningMode.standard);
      });
    }

    test('回到那一場、收到回覆之後留在「最近練習」，不會被中間聊過的五段擠掉', () async {
      chat().startSessionWithProfile(_lily);
      await sendAndLoseReply();
      final id = state().sessionId;
      for (var i = 0; i < PracticeSessionRepository.maxThreads; i++) {
        await PracticeSessionRepository(sessions)
            .save(_finishedRound('other-$i', profileId: _mia));
      }

      chat().startSessionWithProfile(_lily);
      await resendWithoutPayingAgain();

      expect(
        PracticeSessionRepository(sessions).recentSessions().first.id,
        id,
      );
    });

    test('聊到一半的某一則沒收到：這一場本來就存著，不另外記', () async {
      chat().startSessionWithProfile(_lily);
      await chat().sendMessage('嗨');
      server.losesReplies = true;
      await chat().sendMessage('在忙嗎');

      expect(state().restoreText, '在忙嗎');
      expect(
        settings.values.where((value) => '$value'.contains(state().sessionId)),
        isEmpty,
      );
    });

    test('手機寫不進去：第一則照樣送出、收得到回覆', () async {
      chat().startSessionWithProfile(_lily);
      await settings.close();

      await chat().sendMessage('嗨');

      expect(texts(), ['嗨', '嗯？']);
    });
  });
}
