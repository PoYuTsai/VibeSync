import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_guide_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';

import '../../../../../helpers/fake_practice_chat_server.dart';
import '../../../../../helpers/fake_practice_guide.dart';

const _owner = 'user-a';
const _girlN = 'practice_girl_001';
const _girlR = 'practice_girl_010';
const _girlSr = 'practice_girl_004';

/// 固定抽第 [index] 個，記下抽了幾次。
class _StubRandom implements Random {
  _StubRandom(this.index);

  final int index;
  int draws = 0;

  @override
  int nextInt(int max) {
    draws++;
    return index;
  }

  @override
  bool nextBool() => throw UnimplementedError();

  @override
  double nextDouble() => throw UnimplementedError();
}

class _SaveControlledRepository extends PracticeSessionRepository {
  // Super 的欄位是私有的，不能寫成 super 參數。
  // ignore: use_super_parameters
  _SaveControlledRepository(Box<PracticeSession> box) : super(box);

  Future<void> Function(PracticeSession session)? onSave;

  @override
  Future<void> save(PracticeSession session) async {
    await onSave?.call(session);
    await super.save(session);
  }
}

/// 手機寫不進去的翻牌草稿。
class _FullDraftStore extends InMemoryPracticeDrawDraftStore {
  bool full = false;

  @override
  Future<void> save(PracticeDrawDraft draft) =>
      full ? Future.error(StateError('disk full')) : super.save(draft);
}

/// 引導整個壞掉：每個通知都丟例外。
class _BrokenGuide extends PracticeGuideNotifier {
  _BrokenGuide()
      : super.detached(const PracticeGuideAccountReady(PracticeGuideProgress(
          revision: 1,
          cohort: PracticeGuideCohort.newcomer,
          setupStep: PracticeGuideSetupStep.setup,
          hasSuccessfulChat: false,
          hasUsedHint: false,
          avatarSeen: false,
          temperatureSeen: false,
          hintSeen: false,
        )));

  @override
  void refresh() => throw StateError('refresh');

  @override
  void chatSent() => throw StateError('chatSent');

  @override
  void confirmTurn(PracticeTurnConfirmed turn) => throw StateError('turn');

  @override
  void hintDelivered() => throw StateError('hint');

  @override
  void setupChosen({
    PracticeDifficultyPreference? difficulty,
    PracticeLearningMode? mode,
  }) =>
      throw StateError('choice');
}

void main() {
  late Box<PracticeSession> box;
  late _SaveControlledRepository repo;
  late InMemoryPracticeDrawDraftStore drafts;
  late FakePracticeGuideServer account;
  late FakePracticeChatServer server;

  setUp(() async {
    Hive.init('./.dart_tool/test_hive_practice_first_setup');
    if (!Hive.isAdapterRegistered(22)) {
      Hive.registerAdapter(PracticeMessageAdapter());
    }
    if (!Hive.isAdapterRegistered(23)) {
      Hive.registerAdapter(PracticeSessionAdapter());
    }
    box = await Hive.openBox<PracticeSession>(
        'first_setup_${DateTime.now().microsecondsSinceEpoch}');
    repo = _SaveControlledRepository(box);
    drafts = InMemoryPracticeDrawDraftStore();
    account = FakePracticeGuideServer();
    server = FakePracticeChatServer(account, owner: _owner);
  });

  tearDown(() => box.deleteFromDisk());

  /// 等背景的同步、補送和預取跑完。
  Future<void> settle() async {
    for (var i = 0; i < 20; i++) {
      await Future<void>.delayed(Duration.zero);
    }
  }

  /// 一台裝置上的帳號進度；[ready] 時已經跟伺服器同步過。[remembered]＝這台以前問到過，知道這個功能開著。
  Future<PracticeGuideNotifier> guideOf({
    bool ready = true,
    bool remembered = false,
    bool Function()? isCurrent,
    DateTime Function()? now,
  }) async {
    final store = InMemoryPracticeGuideStore();
    if (remembered) account.rememberedOn(store, _owner);
    final guide = PracticeGuideNotifier(
      ownerId: _owner,
      repository: account.deviceOf(_owner),
      store: store,
      isCurrent: isCurrent ?? () => true,
      now: now ?? DateTime.now,
    );
    addTearDown(() {
      if (guide.mounted) guide.dispose();
    });
    if (ready) await guide.sync();
    return guide;
  }

  PracticeChatController chatWith(
    PracticeGuideNotifier? guide, {
    bool Function()? isCurrent,
    Random? random,
    PracticeSession? session,
    PracticePendingDrawStore? pendingDraws,
  }) {
    final chat = PracticeChatController(
      api: PracticeChatApiService(invoker: server.call),
      repository: repo,
      draftStore: drafts,
      pendingDrawStore: pendingDraws,
      guide: guide == null ? null : () => guide,
      isCurrent: isCurrent,
      random: random,
      initialSession: session,
      sessionId: session == null ? 'sess-1' : null,
    );
    addTearDown(() {
      if (chat.mounted) chat.dispose();
    });
    return chat;
  }

  PracticeSession sessionOf({
    String id = 'thread-a',
    String profileId = _girlN,
    int aiReplyCount = 1,
    int roundIndex = 1,
    String? threadId,
    PracticeLearningMode mode = PracticeLearningMode.beginner,
    String difficulty = 'normal',
    String? preference = 'normal',
    bool? locked = true,
    int? turns,
    String? debrief,
    String lastReply = '嗯？',
  }) =>
      PracticeSession(
        id: id,
        createdAt: DateTime(2026, 12, 20, 9),
        aiReplyCount: aiReplyCount,
        messages: [
          const PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: lastReply),
        ],
        personaId: 'slow_worker',
        personaLabel: '慢熱上班族',
        difficulty: difficulty,
        difficultyLabel: practiceDifficultyLabel(difficulty),
        visiblePracticeThreadId: threadId ?? id,
        roundIndex: roundIndex,
        profileId: profileId,
        practiceMode: mode.wireName,
        temperatureScore: mode.usesAssistedLearning ? 40 : null,
        debriefSummary: debrief,
        firstSetupLocked: locked,
        threadCompletedTurns: turns,
        difficultyPreferenceName: preference,
      );

  final quote = PracticeChatQuote(
    postKey: '$_girlN:post-1',
    profileId: _girlN,
    body: '今天喝到很好喝的咖啡',
    postedAt: DateTime.utc(2026, 12, 20),
  );

  void expectFirstSetup(PracticeChatState s, {required String profileId}) {
    expect(s.girl!.profileId, profileId);
    expect(s.firstSetupLocked, isTrue);
    expect(s.difficultyPreference, PracticeDifficultyPreference.normal);
    expect(s.difficulty, 'normal');
    expect(s.learningMode, PracticeLearningMode.beginner);
    expect(s.temperatureScore, 28);
    expect(s.familiarityScore, 0);
    expect(s.relationshipStageLabel, '建立熟悉中');
    expect(s.threadCompletedTurns, 0);
    expect(s.canEditSetup, isFalse);
    expect(s.canChangeLearningMode, isFalse);
  }

  group('帳號還沒成功聊過：每個開新局的入口都鎖成一般＋新手', () {
    final entries =
        <String, Future<void> Function(PracticeChatController, String)>{
      '圖鑑點卡': (chat, id) async => chat.startSessionWithProfile(id),
      '重新開始': (chat, id) async => chat.startFreshSessionWithProfile(id),
      '從她的貼文進來': (chat, id) async {
        final opened = chat.openFromCircleQuote(
          profileId: id,
          quote: quote,
          isPaid: false,
        );
        expect(opened, PracticeCircleQuoteOpen.fresh);
      },
      '從她的貼文開新的一場': (chat, id) async => chat.startFreshFromCircleQuote(
            PracticeChatQuote(
              postKey: '$id:post-1',
              profileId: id,
              body: '今天喝到很好喝的咖啡',
              postedAt: DateTime.utc(2026, 12, 20),
            ),
          ),
      '翻牌': (chat, id) async {
        server.drawn = id;
        await chat.drawNewPracticeGirl();
      },
      'SR 券翻牌': (chat, id) async {
        server.drawn = id;
        await chat.drawNewPracticeGirl(srTicket: true);
      },
    };
    for (final MapEntry(key: name, value: open) in entries.entries) {
      for (final id in [_girlN, _girlR, _girlSr]) {
        test('$name（$id）', () async {
          final chat = chatWith(await guideOf());

          await open(chat, id);

          expectFirstSetup(chat.currentState, profileId: id);
        });
      }
    }

    test('手上原本是挑戰＋標準也不帶進來；畫面以外直接呼叫也改不動', () async {
      final guide = await guideOf();
      final chat = chatWith(null)
        ..startSessionWithProfile(_girlSr)
        ..setDifficultyPreference(PracticeDifficultyPreference.challenge);
      await chat.setPracticeLearningMode(PracticeLearningMode.standard);
      expect(chat.currentState.difficulty, 'challenge');
      expect(chat.currentState.learningMode, PracticeLearningMode.standard);
      final session = sessionOf(
        locked: null,
        difficulty: 'challenge',
        preference: 'challenge',
        mode: PracticeLearningMode.standard,
        debrief: '看過拆解',
      );
      final locked = chatWith(guide, session: session)
        ..startSessionWithProfile(_girlSr);
      final before = locked.currentState;
      expectFirstSetup(before, profileId: _girlSr);

      for (final preference in PracticeDifficultyPreference.values) {
        locked.setDifficultyPreference(preference);
      }
      for (final mode in PracticeLearningMode.values) {
        await locked.setPracticeLearningMode(mode);
      }
      await settle();

      expect(locked.currentState, same(before));
      expect(account.requests, ['sync']);
    });

    test('第一則請求帶 chat、beginner、normal，不帶任何首局或引導的欄位', () async {
      final chat = chatWith(await guideOf())..startSessionWithProfile(_girlN);

      await chat.sendMessage('嗨');

      final body = server.bodies.first;
      expect(body['mode'], 'chat');
      expect(body['practiceMode'], 'beginner');
      expect(body['difficulty'], 'normal');
      expect(body['temperatureScore'], 28);
      expect(body['familiarityScore'], 0);
      expect(
        body.keys.where((key) =>
            key.toLowerCase().contains('setup') ||
            key.toLowerCase().contains('guide') ||
            key.toLowerCase().contains('completed')),
        isEmpty,
      );
    });

    test('收到第一則回覆之後，這一段還是鎖著；下一段才能自選', () async {
      final chat = chatWith(await guideOf())..startSessionWithProfile(_girlN);
      await chat.sendMessage('嗨');
      expect(chat.currentState.aiReplyCount, 1);
      expect(chat.currentState.firstSetupLocked, isTrue);

      chat.startFreshSessionWithProfile(_girlN);

      final next = chat.currentState;
      expect(next.firstSetupLocked, isFalse);
      expect(next.difficulty, 'normal');
      expect(next.learningMode, PracticeLearningMode.beginner);
      expect(next.canEditSetup, isTrue);
      expect(next.canChangeLearningMode, isTrue);
      expect(next.threadCompletedTurns, 0);
    });

    test('沒有收到成功的回覆就離開：下一段還是首局', () async {
      final chat = chatWith(await guideOf())..startSessionWithProfile(_girlN);
      server.onChat = (_) async =>
          const PracticeInvokeResponse(status: 502, data: {'error': 'boom'});
      await chat.sendMessage('嗨');
      expect(chat.currentState.messages, isEmpty);
      expectFirstSetup(chat.currentState, profileId: _girlN);

      chat.startSessionWithProfile(_girlR);

      expectFirstSetup(chat.currentState, profileId: _girlR);
    });
  });

  group('知道功能開著、這次還在問帳號進度', () {
    late Completer<void> answer;

    setUp(() {
      answer = Completer<void>();
      account.hold = (_) => answer.future;
    });

    test('開新的一段：狀態完全不動，也不送任何請求', () async {
      final chat = chatWith(await guideOf(ready: false, remembered: true));
      final before = chat.currentState;

      chat
        ..startSessionWithProfile(_girlN)
        ..startFreshSessionWithProfile(_girlN)
        ..startFreshFromCircleQuote(quote);
      final opened = chat.openFromCircleQuote(
        profileId: _girlN,
        quote: quote,
        isPaid: false,
      );

      expect(opened, PracticeCircleQuoteOpen.unavailable);
      expect(chat.currentState, same(before));
      expect(server.bodies, isEmpty);
    });

    test('接回原本那一段不用知道帳號進度', () async {
      await repo.save(sessionOf(turns: 1));
      final chat = chatWith(await guideOf(ready: false, remembered: true))
        ..startSessionWithProfile(_girlN);

      expect(chat.currentState.sessionId, 'thread-a');
      expect(chat.currentState.firstSetupLocked, isTrue);
      expect(chat.currentState.threadCompletedTurns, 1);
    });

    test('翻牌不等它：照樣翻、照樣揭曉；帳號確定沒聊過之後補成首局並存進草稿', () async {
      final guide = await guideOf(ready: false, remembered: true);
      final chat = chatWith(guide);
      await chat.drawNewPracticeGirl();
      final sessionId = chat.currentState.sessionId;
      expect(chat.currentState.isRevealed, isTrue);
      expect(chat.currentState.firstSetupLocked, isNull);
      expect(chat.currentState.learningMode, PracticeLearningMode.standard);
      chat.settleOpening();
      expect(chat.currentState.firstSetupLocked, isNull, reason: '還是不知道');

      answer.complete();
      await settle();
      chat.settleOpening();
      await settle();

      expect(chat.currentState.sessionId, sessionId);
      expectFirstSetup(chat.currentState, profileId: _girlN);
      final draft = drafts.load()!;
      expect(draft.firstSetupLocked, isTrue);
      expect(draft.learningMode, PracticeLearningMode.beginner);
      expect(draft.difficulty, 'normal');
    });
  });

  // 這台一分鐘內才問過「還沒聊過」，別台就聊成功了：不等，先照手上的開，替這一段問的答案到了再定一次。
  group('別台剛解鎖，這台手上還是「還沒聊過」', () {
    late PracticeGuideNotifier guide;
    late PracticeChatController chat;
    late Completer<void> answer;

    setUp(() async {
      guide = await guideOf();
      chat = chatWith(guide);
      // 照 provider 的接法：帳號進度一變就看一次。
      guide.addListener((_) => chat.settleOpening());
      answer = Completer<void>();
      account.hold = (_) => answer.future;
    });

    /// 照聊天頁的順序點 [id] 那張卡。
    void openCard(String id) {
      expect(guide.readyForNewConversation(), isTrue);
      chat.startSessionWithProfile(id);
    }

    void otherDeviceSucceeds() => account.seed(
          _owner,
          chatted: true,
          lastDifficulty: PracticeDifficultyPreference.challenge,
          lastMode: PracticeLearningMode.standard,
        );

    void expectLastChosen(PracticeChatState s) {
      expect(s.firstSetupLocked, isFalse);
      expect(s.canEditSetup, isTrue);
      expect(s.canChangeLearningMode, isTrue);
      expect(s.difficultyPreference, PracticeDifficultyPreference.challenge);
      expect(s.difficulty, 'challenge');
      expect(s.learningMode, PracticeLearningMode.standard);
      expect(s.temperatureScore, isNull);
      expect(s.threadCompletedTurns, 0);
    }

    final entries = <String, Future<void> Function()>{
      '點卡': () async => openCard(_girlN),
      '翻牌': () => chat.drawNewPracticeGirl(),
    };
    for (final MapEntry(key: name, value: open) in entries.entries) {
      test('$name：先鎖著；答案到了，同一段改成可以選，照別台上次選的', () async {
        otherDeviceSucceeds();
        await open();
        expectFirstSetup(chat.currentState, profileId: _girlN);
        final sessionId = chat.currentState.sessionId;

        answer.complete();
        await settle();
        expect(chat.currentState.sessionId, sessionId);
        expectLastChosen(chat.currentState);

        // 定好了：之後的進度更新不再動它。
        chat.setDifficultyPreference(PracticeDifficultyPreference.easy);
        await guide.sync();
        expect(chat.currentState.difficulty, 'easy');
      });
    }

    test('翻到的牌存在手機上的那一份也跟著改', () async {
      otherDeviceSucceeds();
      await chat.drawNewPracticeGirl();
      expect(drafts.load()!.firstSetupLocked, isTrue);

      answer.complete();
      await settle();
      expect(drafts.load()!.firstSetupLocked, isFalse);
      expect(drafts.load()!.difficulty, 'challenge');
      expect(drafts.load()!.learningMode, PracticeLearningMode.standard);
    });

    test('答案說還沒聊過：照樣鎖著；這一段開好之後別台才聊成功的，也還是鎖著，下一段才能選', () async {
      openCard(_girlN);
      answer.complete();
      await settle();
      expectFirstSetup(chat.currentState, profileId: _girlN);

      otherDeviceSucceeds();
      await guide.sync();
      expect(guide.state.progress!.hasSuccessfulChat, isTrue);
      expectFirstSetup(chat.currentState, profileId: _girlN);

      openCard(_girlR);
      expectLastChosen(chat.currentState);
    });

    for (final MapEntry(key: name, value: open) in entries.entries) {
      test('$name：替這一段問的一直沒問到：不照舊的鎖，同一段可以選；之後問到已經解鎖也不改它', () async {
        otherDeviceSucceeds();
        await open();
        expectFirstSetup(chat.currentState, profileId: _girlN);
        final sessionId = chat.currentState.sessionId;
        account.offline = true;
        answer.complete();
        await settle();
        expect(chat.currentState.sessionId, sessionId);
        expect(chat.currentState.firstSetupLocked, isNull);
        expect(chat.currentState.canEditSetup, isTrue);
        chat.setDifficultyPreference(PracticeDifficultyPreference.easy);

        account
          ..offline = false
          ..hold = null;
        await guide.sync();
        expect(guide.state.progress!.hasSuccessfulChat, isTrue);
        expect(chat.currentState.difficulty, 'easy');
        expect(chat.currentState.firstSetupLocked, isNull);
      });

      test('$name：一直沒問到、之後才問到真的還沒聊過：同一段補回首局', () async {
        await open();
        account.offline = true;
        answer.complete();
        await settle();
        expect(chat.currentState.firstSetupLocked, isNull);

        account.offline = false;
        await guide.sync();
        expectFirstSetup(chat.currentState, profileId: _girlN);
      });
    }

    group('翻牌的回覆沒收到，接著點開別張卡、問不到而解開、改了設定，重開 App（#273 主審第 1 輪 P1）', () {
      final changes = <String, Future<void> Function()>{
        '改難度': () async => chat
            .setDifficultyPreference(PracticeDifficultyPreference.challenge),
        '改模式': () =>
            chat.setPracticeLearningMode(PracticeLearningMode.standard),
      };
      late InMemoryPracticePendingDrawStore pending;

      setUp(() async {
        pending = InMemoryPracticePendingDrawStore();
        chat = chatWith(guide, pendingDraws: pending);
        await chat.refreshDrawQuotaStatus();
        account.hold = null;
      });

      Future<void> openWhileUnreachable() async {
        account.offline = true;
        openCard(_girlR);
        await settle();
        expect(chat.currentState.firstSetupLocked, isNull);
        expect(chat.currentState.canEditSetup, isTrue);
      }

      /// 解開之後緊接著點的下一張，也是問不到才可以改的。
      Future<void> openAnotherWhileUnreachable() async {
        await openWhileUnreachable();
        await guide.prepareNewConversation();
        chat.startSessionWithProfile(_girlSr);
        await settle();
        expect(chat.currentState.girl!.profileId, _girlSr);
        expect(chat.currentState.canEditSetup, isTrue);
      }

      final opens = {
        '那一張': openWhileUnreachable,
        '再點的下一張': openAnotherWhileUnreachable,
      };
      for (final MapEntry(key: name, value: change) in changes.entries) {
        for (final MapEntry(key: card, value: open) in opens.entries) {
          test('$name、$card：重翻還是用原本的編號，伺服器回放，不多用一次免費翻牌', () async {
            server.onDraw = (_) => throw TimeoutException('回覆沒送到手機');
            await chat.drawNewPracticeGirl();
            await open();
            await change();
            expect(drafts.load(), isNull);

            chat.dispose();
            server.onDraw = null;
            chat = chatWith(guide, pendingDraws: pending);
            expect(chat.currentState.girl, isNull);
            await chat.drawNewPracticeGirl();
            final draws = server.sent('draw_profile');
            expect(draws, hasLength(2));
            expect(draws.last, draws.first);
          });

          test('$name、$card：之前翻好、還沒聊的那張牌還在', () async {
            await chat.drawNewPracticeGirl();
            final drawn = drafts.load()!;
            expect(drawn.profileId, _girlN);
            await open();
            await change();
            expect(drafts.load()!.sessionId, drawn.sessionId);
            expect(drafts.load()!.profileId, _girlN);
          });
        }

        test('$name：翻到的就是這一段，照樣存', () async {
          server.onDraw = (_) async {
            account.offline = true;
            return server.drawReply();
          };
          await chat.drawNewPracticeGirl();
          await settle();
          expect(chat.currentState.firstSetupLocked, isNull);
          await change();
          await settle();
          final saved = drafts.load()!;
          expect(saved.sessionId, chat.currentState.sessionId);
          expect(saved.learningMode, chat.currentState.learningMode);
          expect(saved.difficulty, chat.currentState.difficulty);
          expect(
            (saved.learningMode, saved.difficulty),
            isNot((PracticeLearningMode.beginner, 'normal')),
          );
        });
      }
    });

    test('翻牌：起手問的那一次在揭曉之前就失敗了，揭曉時再問，不沿用舊的鎖', () async {
      otherDeviceSucceeds();
      account
        ..hold = null
        ..offline = true;
      server.onDraw = (_) async {
        await settle();
        account
          ..offline = false
          ..hold = (_) => answer.future;
        return server.drawReply();
      };
      await chat.drawNewPracticeGirl();
      expectFirstSetup(chat.currentState, profileId: _girlN);
      expect(drafts.load()!.firstSetupLocked, isTrue);

      answer.complete();
      await settle();
      expectLastChosen(chat.currentState);
      expect(drafts.load()!.firstSetupLocked, isFalse);
    });

    test('問不到之前就送出第一則、回覆沒收到：不再問，設定也不改，伺服器可能已經照原本的模式收下', () async {
      openCard(_girlN);
      server.onChat = (_) => throw TimeoutException('回覆沒送到手機');
      await chat.sendMessage('嗨');
      account.offline = true;
      final asked = account.requests.length;
      // 第一次沒問到之後功能剛好關掉：再問就會收到「沒有這個功能」，鎖會被解開（#273 主審第 1 輪）。
      answer.completeError(PracticeApiException('blip', status: 503));
      account
        ..offline = false
        ..supported = false
        ..hold = null;
      await settle();
      expect(account.requests, hasLength(asked));
      expectFirstSetup(chat.currentState, profileId: _girlN);
    });

    test('沒有人轉告進度變了也一樣：開的時候自己等那一次的答案', () async {
      final alone = chatWith(guide);
      otherDeviceSucceeds();
      expect(guide.readyForNewConversation(), isTrue);
      alone.startSessionWithProfile(_girlN);
      expectFirstSetup(alone.currentState, profileId: _girlN);

      answer.complete();
      await settle();
      expectLastChosen(alone.currentState);
    });

    test('答案到之前又點了另一張卡：改的是現在這一段', () async {
      otherDeviceSucceeds();
      openCard(_girlN);
      openCard(_girlR);
      final sessionId = chat.currentState.sessionId;
      answer.complete();
      await settle();
      expect(chat.currentState.sessionId, sessionId);
      expect(chat.currentState.girl!.profileId, _girlR);
      expectLastChosen(chat.currentState);
    });

    test('答案到之前就送出第一則：設定不再改，她回了照樣是同一局', () async {
      otherDeviceSucceeds();
      openCard(_girlN);
      server.onChat = (body) async {
        answer.complete();
        await settle();
        return server.chatReply(body);
      };
      await chat.sendMessage('嗨');
      expect(chat.currentState.aiReplyCount, 1);
      expect(chat.currentState.firstSetupLocked, isTrue);
      expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
      expect(server.sent('chat').single['practiceMode'], 'beginner');
    });

    test('答案到之前就送出、回覆沒收到：之後答案才到也不改，伺服器可能已經照原本的模式收下', () async {
      otherDeviceSucceeds();
      openCard(_girlN);
      server.onChat = (_) => throw TimeoutException('回覆沒送到手機');
      await chat.sendMessage('嗨');
      expect(chat.currentState.messages, isEmpty);
      expect(chat.currentState.restoreText, '嗨');

      answer.complete();
      await settle();
      expect(guide.state.progress!.hasSuccessfulChat, isTrue);
      expectFirstSetup(chat.currentState, profileId: _girlN);
    });

    test('重開 App 接回鎖著的草稿：那一段是之前開的，別台聊成功了也不改', () async {
      account.hold = null;
      await chat.drawNewPracticeGirl();
      final sessionId = chat.currentState.sessionId;
      otherDeviceSucceeds();
      account.hold = (_) => answer.future;

      final later = await guideOf(ready: false, remembered: true);
      final restored = chatWith(later);
      later.addListener((_) => restored.settleOpening());
      answer.complete();
      await settle();
      expect(later.state.progress!.hasSuccessfulChat, isTrue);
      expect(restored.currentState.sessionId, sessionId);
      expectFirstSetup(restored.currentState, profileId: _girlN);
    });
  });

  group('鎖成首局的第一則送出去了、回覆沒收到', () {
    // 伺服器照第一則的模式記下這一場，同一場換模式就退（#271 主審第 1 輪 P2-1）。
    late Map<Object?, Object?> modes;
    late PracticeGuideNotifier guide;
    late PracticeChatController chat;

    setUp(() async {
      modes = {};
      server.onChat = (body) async {
        final id = body['sessionId'];
        final mode = body['practiceMode'];
        if (!modes.containsKey(id)) {
          modes[id] = mode;
          throw TimeoutException('回覆沒回來');
        }
        return modes[id] == mode
            ? server.chatReply(body)
            : const PracticeInvokeResponse(
                status: 409,
                data: {'error': 'practice_mode_locked'},
              );
      };
      guide = await guideOf();
      chat = chatWith(guide);
      guide.addListener((_) => chat.settleOpening());
      await chat.drawNewPracticeGirl();
      await chat.sendMessage('嗨');
      expect(chat.currentState.restoreText, '嗨');
      expectFirstSetup(chat.currentState, profileId: _girlN);
      account.offline = true;
    });

    /// 改不動設定；原本那句再送，還是同一場、照原本的模式，收得下。
    Future<void> expectResendAccepted(PracticeChatController chat) async {
      expectFirstSetup(chat.currentState, profileId: _girlN);
      await chat.setPracticeLearningMode(PracticeLearningMode.standard);
      expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
      await chat.sendMessage('嗨');
      expect(chat.currentState.aiReplyCount, 1);
      expect(modes, hasLength(1), reason: '還是同一場，不會多算一場');
    }

    test('重開 App、進度問不到：照樣鎖著，重送收得下', () async {
      final later = await guideOf(ready: false, remembered: true);
      final reopened = chatWith(later);
      later.addListener((_) => reopened.settleOpening());
      await settle();
      expect(later.account, isA<PracticeGuideAccountUnsupported>());
      expect(reopened.currentState.sessionId, chat.currentState.sessionId);
      await expectResendAccepted(reopened);
    });

    test('沒有重開、要開新的一段前問不到：手上這一段照樣鎖著，重送收得下', () async {
      await guide.prepareNewConversation();
      expect(guide.account, isA<PracticeGuideAccountUnsupported>());
      await expectResendAccepted(chat);
    });
  });

  group('還沒確認伺服器開著這個功能', () {
    late PracticeGuideNotifier guide;
    late PracticeChatController chat;

    setUp(() async {
      account.offline = true;
      guide = await guideOf();
      chat = chatWith(guide)
        ..startSessionWithProfile(_girlSr)
        ..setDifficultyPreference(PracticeDifficultyPreference.challenge);
    });

    /// 開局時自己選的都還在，沒有被改成首局。
    void expectAsChosen(PracticeChatState s) {
      expect(s.firstSetupLocked, isNot(isTrue));
      expect(s.difficulty, 'challenge');
      expect(s.learningMode, PracticeLearningMode.standard);
    }

    /// 伺服器這時才答得出來，照 provider 的接法通知控制器。
    Future<void> answer() async {
      account.offline = false;
      await guide.sync();
      chat.settleOpening();
    }

    test('開新的一段：跟沒有這個功能時一樣可以改；問到帳號還沒聊過，同一段補成首局', () async {
      final sessionId = chat.currentState.sessionId;
      expect(chat.currentState.firstSetupLocked, isNull);
      expect(chat.currentState.difficulty, 'challenge');

      await answer();

      expect(chat.currentState.sessionId, sessionId);
      expectFirstSetup(chat.currentState, profileId: _girlSr);
    });

    test('翻牌途中才問到、翻牌又失敗：翻牌前那一段也補成首局', () async {
      server.onDraw = (_) async {
        await answer();
        return const PracticeInvokeResponse(status: 500, data: {});
      };

      await chat.drawNewPracticeGirl();

      expect(chat.currentState.errorMessage, '翻牌失敗了，再試一次。');
      expectFirstSetup(chat.currentState, profileId: _girlSr);
    });

    test('第一則送出途中才問到：她回了就照原本選的聊下去', () async {
      server.onChat = (body) async {
        await answer();
        return server.chatReply(body);
      };

      await chat.sendMessage('嗨');

      expect(chat.currentState.aiReplyCount, 1);
      expectAsChosen(chat.currentState);
    });

    test('第一則伺服器收到了、回覆卻沒回來，途中才問到：設定不再改，原樣重送收得下', () async {
      // 伺服器照第一則的模式記下這一場，之後同一場換模式就退。
      final modes = <Object?, Object?>{};
      server.onChat = (body) async {
        final id = body['sessionId'];
        final mode = body['practiceMode'];
        if (modes.containsKey(id)) {
          return modes[id] == mode
              ? server.chatReply(body)
              : const PracticeInvokeResponse(
                  status: 409,
                  data: {'error': 'practice_mode_locked'},
                );
        }
        await answer();
        modes[id] = mode;
        throw TimeoutException('回覆沒回來');
      };

      await chat.sendMessage('嗨');
      expect(chat.currentState.restoreText, '嗨');
      expectAsChosen(chat.currentState);

      await chat.sendMessage('嗨');
      expect(chat.currentState.aiReplyCount, 1);
      expect(modes, hasLength(1), reason: '還是同一場，不會多算一場');
    });

    test('第一則沒送成、之後才問到：設定也不再改，照樣可以自己選', () async {
      server.onChat =
          (_) async => const PracticeInvokeResponse(status: 502, data: {});
      await chat.sendMessage('嗨');

      await answer();

      expectAsChosen(chat.currentState);
      expect(chat.currentState.canEditSetup, isTrue);
    });

    test('第一則送出時跟著再問一次，她回之前伺服器就記下這個帳號：那一段照選的聊，溫度計與提示照樣講解', () async {
      await chat.setPracticeLearningMode(PracticeLearningMode.beginner);
      account
        ..offline = false
        ..requests.clear();
      server.onChat = (body) async {
        await settle();
        return server.chatReply(body);
      };
      final cues = <PracticeGuideCue>[];
      guide.addListener((state) {
        final cue = state.turnCue?.cue;
        if (cue != null && (cues.isEmpty || cues.last != cue)) cues.add(cue);
      });

      await chat.sendMessage('嗨');
      expect(account.requests, contains('sync'));
      expect(account.row(_owner)!.cohort, PracticeGuideCohort.newcomer);
      expect(chat.currentState.firstSetupLocked, isFalse);
      expect(chat.currentState.difficulty, 'challenge');
      for (var turn = 2; turn <= 5; turn++) {
        await chat.sendMessage('第 $turn 句');
        await settle();
      }
      expect(cues, [PracticeGuideCue.temperature, PracticeGuideCue.hint]);
    });

    test('第一則送出去、回覆還沒回來就關掉 App：重開接回同一段，問到了也不改', () async {
      await chat.drawNewPracticeGirl();
      final sessionId = chat.currentState.sessionId;
      server.onChat = (_) => Completer<PracticeInvokeResponse>().future;
      unawaited(chat.sendMessage('嗨'));
      await settle();

      account.offline = false;
      final reopened = chatWith(await guideOf())..settleOpening();

      expect(reopened.currentState.sessionId, sessionId);
      expectAsChosen(reopened.currentState);
      expect(reopened.currentState.canEditSetup, isTrue);
    });

    test('草稿寫不進手機：第一則照樣送出去', () async {
      final store = drafts = _FullDraftStore();
      final drawn = chatWith(guide);
      await drawn.drawNewPracticeGirl();
      store.full = true;

      await drawn.sendMessage('嗨');

      expect(drawn.currentState.aiReplyCount, 1);
      expect(drawn.currentState.errorMessage, isNull);
    });

    test('手機上存著另一張還沒開聊的牌、點開的是別張卡：補成首局時不蓋掉那張牌', () async {
      await chat.drawNewPracticeGirl();
      final drawn = drafts.load();
      chat.startSessionWithProfile(_girlR);

      await answer();

      expectFirstSetup(chat.currentState, profileId: _girlR);
      expect(drafts.load(), same(drawn));
    });

    test('存著的就是這一段（用 SR 券翻的，每日額度還沒讀到）：補成首局也存回去，重開還是鎖著', () async {
      await chat.drawNewPracticeGirl(srTicket: true);
      final drawn = drafts.load()!;
      expect(drawn.firstSetupLocked, isNull);
      expect(chat.currentState.drawNextResetAt, isNull);

      await answer();

      expect(drafts.load()!.firstSetupLocked, isTrue);
      expect(drafts.load()!.learningMode, PracticeLearningMode.beginner);
      expect(drafts.load()!.nextResetAt, drawn.nextResetAt);
    });

    test('翻牌的同時在背景問一次；剛問到伺服器沒有這個功能就不再問，聊天也不問', () async {
      account
        ..offline = false
        ..supported = false
        ..requests.clear();
      await chat.drawNewPracticeGirl();
      expect(account.requests, ['sync']);
      expect(chat.currentState.firstSetupLocked, isNull);

      await chat.drawNewPracticeGirl();
      await chat.sendMessage('嗨');
      await settle();
      expect(account.requests, ['sync']);
    });
  });

  test('App 一直開著，伺服器才打開：還沒聊過的，過一分鐘下一次開卡片就問到，還沒開聊的那一段補成首局', () async {
    var now = DateTime(2026, 12, 23, 9);
    account.supported = false;
    final guide = await guideOf(now: () => now);
    final chat = chatWith(guide);
    guide.addListener((_) => chat.settleOpening());
    expect(guide.readyForNewConversation(), isTrue);
    chat.startSessionWithProfile(_girlN);
    await settle();
    expect(chat.currentState.firstSetupLocked, isNull);
    expect(account.requests, ['sync']);

    account.supported = true;
    now = now.add(const Duration(minutes: 1));
    expect(guide.readyForNewConversation(), isTrue);
    chat.startSessionWithProfile(_girlR);
    expect(chat.currentState.firstSetupLocked, isNull, reason: '不等答案');
    await settle();
    expectFirstSetup(chat.currentState, profileId: _girlR);
  });

  group('舊版留下的翻牌草稿（沒判定過）', () {
    PracticeDrawDraft oldDraft() => PracticeDrawDraft(
          sessionId: 'draft-1',
          visiblePracticeThreadId: 'draft-1',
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
          temperatureScore: 20,
          familiarityScore: 0,
          relationshipStageLabel: '建立熟悉中',
          nextResetAt: DateTime.utc(2099),
          createdAt: DateTime(2026, 12, 22),
        );

    test('帳號還沒成功過：補成首局，還是同一段', () async {
      await drafts.save(oldDraft());
      final chat = chatWith(await guideOf());
      expect(chat.currentState.firstSetupLocked, isNull);

      chat.settleOpening();

      expect(chat.currentState.sessionId, 'draft-1');
      expectFirstSetup(chat.currentState, profileId: _girlSr);
    });

    test('帳號已經成功過，或伺服器沒有這個功能：照原樣', () async {
      for (final supported in [true, false]) {
        account
          ..supported = supported
          ..seedLegacy(_owner);
        await drafts.save(oldDraft());
        final chat = chatWith(await guideOf());
        final before = chat.currentState;

        chat.settleOpening();

        expect(chat.currentState, same(before));
        expect(chat.currentState.canEditSetup, isTrue);
      }
    });

    test('已經判定過的草稿照存的還原，不再看帳號', () async {
      final guide = await guideOf();
      final drawn = chatWith(guide);
      await drawn.drawNewPracticeGirl();
      expect(drafts.load()!.firstSetupLocked, isTrue);
      account.chatted.add(_owner); // 別台先成功聊過
      await guide.sync();

      final restored = chatWith(guide)..settleOpening();

      expectFirstSetup(restored.currentState, profileId: _girlN);
      expect(restored.currentState.sessionId, drawn.currentState.sessionId);
    });
  });

  group('伺服器後來把功能關掉', () {
    test('鎖著、還沒開聊的草稿：問到了才解開、可以改；功能再開又補成首局，還是同一段', () async {
      final drawn = chatWith(await guideOf());
      await drawn.drawNewPracticeGirl();
      final sessionId = drawn.currentState.sessionId;
      expect(drafts.load()!.firstSetupLocked, isTrue);

      account
        ..supported = false
        ..offline = true;
      final guide = await guideOf(remembered: true);
      final chat = chatWith(guide)..settleOpening();
      expectFirstSetup(chat.currentState, profileId: _girlN);
      final locked = chat.currentState;

      account.offline = false;
      await guide.sync();
      chat.settleOpening();
      final s = chat.currentState;
      expect(s.sessionId, sessionId);
      expect(s.firstSetupLocked, isNull);
      expect(s.canEditSetup, isTrue);
      expect(
        (s.difficulty, s.learningMode, s.temperatureScore),
        (locked.difficulty, locked.learningMode, locked.temperatureScore),
        reason: '只解開，選好的照留',
      );
      await settle();
      expect(drafts.load()!.firstSetupLocked, isNull, reason: '重開也是解開的');

      chat.setDifficultyPreference(PracticeDifficultyPreference.challenge);
      expect(chat.currentState.difficulty, 'challenge');
      await settle();

      account.supported = true;
      final again = chatWith(await guideOf())..settleOpening();
      expectFirstSetup(again.currentState, profileId: _girlN);
      expect(again.currentState.sessionId, sessionId);
    });

    test('重開 App 一直問不到：開新的一段不用等、不鎖，選的照樣送出去', () async {
      account.offline = true;
      final guide = await guideOf(remembered: true);
      expect(guide.readyForNewConversation(), isTrue);
      final chat = chatWith(guide)
        ..startSessionWithProfile(_girlN)
        ..setDifficultyPreference(PracticeDifficultyPreference.easy);
      await chat.setPracticeLearningMode(PracticeLearningMode.beginner);
      expect(chat.currentState.canEditSetup, isTrue);

      await chat.sendMessage('嗨');
      expect(chat.currentState.aiReplyCount, 1);
      expect(server.sent('chat').single['difficulty'], 'easy');
      expect(server.sent('chat').single['practiceMode'], 'beginner');
    });

    test('只是這次問不到、其實還開著：問到了，還沒開聊的那一段照樣補成首局', () async {
      account.offline = true;
      final guide = await guideOf(remembered: true);
      final chat = chatWith(guide)
        ..startSessionWithProfile(_girlN)
        ..setDifficultyPreference(PracticeDifficultyPreference.easy);
      account.offline = false;
      await guide.sync();
      chat.settleOpening();
      expectFirstSetup(chat.currentState, profileId: _girlN);
    });

    test('第一則送出途中才知道關掉了、又沒送成：鎖著的解開', () async {
      final guide = await guideOf();
      final chat = chatWith(guide)..startSessionWithProfile(_girlN);
      expectFirstSetup(chat.currentState, profileId: _girlN);
      server.onChat = (_) async {
        account.supported = false;
        await guide.sync();
        chat.settleOpening();
        return const PracticeInvokeResponse(status: 502, data: {});
      };

      await chat.sendMessage('嗨');

      expect(chat.currentState.restoreText, '嗨');
      expect(chat.currentState.canEditSetup, isTrue);
      expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
    });

    test('已經開聊的第一局：照樣聊下去，設定不動', () async {
      final chat = chatWith(await guideOf());
      await chat.drawNewPracticeGirl();
      await chat.sendMessage('嗨');
      final before = chat.currentState;
      expect(before.firstSetupLocked, isTrue);

      account.supported = false;
      final off = await guideOf();
      final restored = chatWith(off, session: repo.recentSessions().single)
        ..settleOpening();
      expect(restored.currentState.sessionId, before.sessionId);
      expect(restored.currentState.firstSetupLocked, isTrue);
      expect(restored.currentState.learningMode, before.learningMode);
      expect(restored.currentState.difficulty, before.difficulty);
    });
  });

  group('解鎖之後開新的一段', () {
    test('照上次主動選的難度與模式', () async {
      account.seed(
        _owner,
        chatted: true,
        lastDifficulty: PracticeDifficultyPreference.challenge,
        lastMode: PracticeLearningMode.standard,
      );
      final chat = chatWith(await guideOf())..startSessionWithProfile(_girlN);

      final s = chat.currentState;
      expect(s.firstSetupLocked, isFalse);
      expect(s.difficultyPreference, PracticeDifficultyPreference.challenge);
      expect(s.difficulty, 'challenge');
      expect(s.learningMode, PracticeLearningMode.standard);
      expect(s.temperatureScore, isNull);
    });

    test('舊戶沒主動選過：沿用手上這一段的難度與模式', () async {
      account.seedLegacy(_owner);
      final chat = chatWith(
        await guideOf(),
        session: sessionOf(
          locked: null,
          difficulty: 'easy',
          preference: null,
          mode: PracticeLearningMode.standard,
          debrief: '看過拆解',
        ),
      )..startFreshSessionWithProfile(_girlN);

      expect(chat.currentState.firstSetupLocked, isFalse);
      expect(chat.currentState.difficulty, 'easy');
      expect(chat.currentState.learningMode, PracticeLearningMode.standard);
    });

    test('Game 遇到不是 SR 的她：這一段用新手，記著的 Game 不動；下一位 SR 照樣 Game', () async {
      account.seed(
        _owner,
        chatted: true,
        lastMode: PracticeLearningMode.game,
      );
      final chat = chatWith(await guideOf())..startSessionWithProfile(_girlR);
      expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
      expect(chat.currentState.canChangeLearningMode, isTrue);

      chat.startSessionWithProfile(_girlSr);

      expect(chat.currentState.learningMode, PracticeLearningMode.game);
      expect(account.row(_owner)!.lastMode, PracticeLearningMode.game);
    });

    test('隨機：開局抽一次，送出、續聊、還原都用同一個結果；下一段才再抽', () async {
      account.seed(
        _owner,
        chatted: true,
        lastDifficulty: PracticeDifficultyPreference.random,
      );
      final random = _StubRandom(2);
      final guide = await guideOf();
      final chat = chatWith(guide, random: random)
        ..startSessionWithProfile(_girlN);
      final resolved = chat.currentState.difficulty;
      expect(random.draws, 1);
      expect(resolved, isNot('random'));
      expect(chat.currentState.difficultyPreference,
          PracticeDifficultyPreference.random);

      await chat.sendMessage('嗨');
      expect(server.bodies.first['difficulty'], resolved);
      chat.continueWithSamePartner(isPaid: true);
      expect(chat.currentState.difficulty, resolved);
      final restored = chatWith(
        guide,
        random: random,
        session: repo.recentSessions().first,
      );
      expect(restored.currentState.difficulty, resolved);
      expect(restored.currentState.difficultyPreference,
          PracticeDifficultyPreference.random);
      expect(random.draws, 1);

      restored.startFreshSessionWithProfile(_girlN);
      expect(random.draws, 2);
    });
  });

  test('伺服器沒有這個功能：難度與模式照手上沿用、都能改，引導那邊什麼都不送', () async {
    account.supported = false;
    final chat = chatWith(
      await guideOf(),
      session: sessionOf(
        locked: null,
        difficulty: 'challenge',
        preference: null,
        mode: PracticeLearningMode.standard,
        debrief: '看過拆解',
      ),
    )..startSessionWithProfile(_girlR);
    expect(chat.currentState.firstSetupLocked, isNull);
    expect(chat.currentState.difficulty, 'challenge');
    expect(chat.currentState.learningMode, PracticeLearningMode.standard);

    chat.setDifficultyPreference(PracticeDifficultyPreference.easy);
    await chat.setPracticeLearningMode(PracticeLearningMode.beginner);
    await chat.sendMessage('嗨');
    await chat.requestHint();
    await settle();

    expect(chat.currentState.difficulty, 'easy');
    expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
    expect(chat.currentState.hintReplies, isNotEmpty);
    expect(account.requests, ['sync']);
  });

  group('記住主動的選擇', () {
    late PracticeGuideNotifier guide;
    late PracticeChatController chat;

    setUp(() async {
      account.seed(_owner, chatted: true);
      guide = await guideOf();
      chat = chatWith(guide)..startSessionWithProfile(_girlSr);
    });

    test('換了才記，只記換的那一欄；點目前這個不記', () async {
      chat.setDifficultyPreference(PracticeDifficultyPreference.normal);
      await chat.setPracticeLearningMode(PracticeLearningMode.beginner);
      await settle();
      expect(account.requests, ['sync']);

      chat.setDifficultyPreference(PracticeDifficultyPreference.easy);
      await settle();
      expect(account.row(_owner)!.lastDifficulty,
          PracticeDifficultyPreference.easy);
      expect(account.row(_owner)!.lastMode, isNull);

      await chat.setPracticeLearningMode(PracticeLearningMode.game);
      await settle();
      expect(account.requests, ['sync', 'preference easy', 'preference game']);
      expect(account.row(_owner)!.lastMode, PracticeLearningMode.game);
    });

    test('不能切的不記：沒有 Game 的她、開聊之後', () async {
      chat.startSessionWithProfile(_girlN);
      await chat.setPracticeLearningMode(PracticeLearningMode.game);
      expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
      await chat.sendMessage('嗨');
      chat.setDifficultyPreference(PracticeDifficultyPreference.easy);
      await chat.setPracticeLearningMode(PracticeLearningMode.standard);
      await settle();

      expect(chat.currentState.difficulty, 'normal');
      expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
      expect(account.requests, ['sync']);
    });

    test('切模式等手機寫檔時換了一段：不套到新的一段，也不記', () async {
      final switching =
          chat.setPracticeLearningMode(PracticeLearningMode.standard);
      chat.startFreshSessionWithProfile(_girlSr);
      await switching;
      await settle();

      expect(chat.currentState.learningMode, PracticeLearningMode.beginner);
      expect(account.requests, ['sync']);
    });

    test('切模式等手機寫檔時換了帳號：不改也不記', () async {
      var current = true;
      final other = chatWith(guide, isCurrent: () => current)
        ..startSessionWithProfile(_girlSr);
      final switching =
          other.setPracticeLearningMode(PracticeLearningMode.standard);
      current = false;
      await switching;
      await settle();

      expect(other.currentState.learningMode, PracticeLearningMode.beginner);
      expect(account.requests, ['sync']);
    });
  });

  group('同一段對話的回合', () {
    test('第一則回覆 → 第 17 幕；第 2～4 回合沒有；第 5 回合 → 第 18 幕；第 6 回合不補', () async {
      final guide = await guideOf();
      final chat = chatWith(guide)..startSessionWithProfile(_girlN);
      final cues = <String>[];
      guide.addListener((state) {
        final cue = state.turnCue;
        if (cue == null) return;
        final entry = '${cue.cue.name}@${cue.turn.completedTurns}';
        if (cues.isEmpty || cues.last != entry) cues.add(entry);
      }, fireImmediately: false);

      for (var turn = 1; turn <= 6; turn++) {
        await chat.sendMessage('第 $turn 句');
        await settle();
        expect(chat.currentState.threadCompletedTurns, turn);
      }

      expect(cues, ['temperature@1', 'hint@5']);
      expect(guide.state.turnCue!.turn.sessionId, chat.currentState.sessionId);
      expect(guide.state.progress!.hasSuccessfulChat, isTrue);
      expect(account.requests.where((r) => r.startsWith('claim')), isEmpty,
          reason: '控制器只發事件，要不要顯示是畫面的事');
    });

    test('續聊同一位（換場次、每場從 0 數）接著累積：3 + 2 = 第 5 回合，鎖與模式跟著', () async {
      final guide = await guideOf();
      final chat = chatWith(guide)..startSessionWithProfile(_girlN);
      final thread = chat.currentState.visiblePracticeThreadId;
      for (var turn = 1; turn <= 3; turn++) {
        await chat.sendMessage('第 $turn 句');
      }

      chat.continueWithSamePartner(isPaid: true);

      final continued = chat.currentState;
      expect(continued.sessionId, isNot(thread));
      expect(continued.aiReplyCount, 0);
      expect(continued.threadCompletedTurns, 3);
      expect(continued.firstSetupLocked, isTrue);
      expect(continued.learningMode, PracticeLearningMode.beginner);
      expect(continued.canEditSetup, isFalse);

      await chat.sendMessage('第 4 句');
      expect(chat.currentState.aiReplyCount, 1);
      expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature,
          reason: '新場次的第 1 則不是這段對話的第 1 回合');
      await chat.sendMessage('第 5 句');

      final cue = guide.state.turnCue!;
      expect(cue.cue, PracticeGuideCue.hint);
      expect(cue.turn.threadId, thread);
      expect(cue.turn.sessionId, chat.currentState.sessionId);
      expect(cue.turn.completedTurns, 5);
    });

    test('兩段對話各自累積：A 3 回合、B 2 回合不算 5；回到 A 的第 5 回合才有', () async {
      final guide = await guideOf();
      final chat = chatWith(guide)..startSessionWithProfile(_girlN);
      final a = chat.currentState.sessionId;
      for (var i = 0; i < 3; i++) {
        await chat.sendMessage('A');
      }
      chat.startSessionWithProfile(_girlR);
      for (var i = 0; i < 2; i++) {
        await chat.sendMessage('B');
      }
      expect(chat.currentState.threadCompletedTurns, 2);
      expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);

      chat.startSessionWithProfile(_girlN);
      expect(chat.currentState.sessionId, a);
      expect(chat.currentState.threadCompletedTurns, 3);
      expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature,
          reason: '還原只還原數字，不是事件');
      await chat.sendMessage('A');
      await chat.sendMessage('A');

      expect(guide.state.turnCue!.cue, PracticeGuideCue.hint);
      expect(guide.state.turnCue!.turn.sessionId, a);
    });

    test('存檔記下鎖、累積回合與難度偏好，重開 App 接得回來', () async {
      account.seed(
        _owner,
        chatted: true,
        lastDifficulty: PracticeDifficultyPreference.random,
      );
      final guide = await guideOf();
      final chat = chatWith(guide, random: _StubRandom(0))
        ..startSessionWithProfile(_girlN);
      await chat.sendMessage('嗨');
      await chat.sendMessage('在忙嗎');

      final saved = repo.recentSessions().single;
      expect(saved.firstSetupLocked, isFalse);
      expect(saved.threadCompletedTurns, 2);
      expect(saved.difficultyPreferenceName, 'random');
      final reopened = chatWith(guide, session: saved).currentState;
      expect(reopened.firstSetupLocked, isFalse);
      expect(reopened.threadCompletedTurns, 2);
      expect(
          reopened.difficultyPreference, PracticeDifficultyPreference.random);
      expect(reopened.difficulty, chat.currentState.difficulty);
    });

    test('舊版存的場次：第一輪用回覆數補，續過的不知道前面幾回合就不提醒', () async {
      account.seed(_owner, chatted: true);
      final guide = await guideOf();
      server
        ..seedTurns('first', 4)
        ..seedTurns('continued', 4);

      final first = chatWith(
        guide,
        session: sessionOf(id: 'first', aiReplyCount: 4, locked: null),
      );
      expect(first.currentState.threadCompletedTurns, 4);
      final continued = chatWith(
        guide,
        session: sessionOf(
          id: 'continued',
          threadId: 'older',
          roundIndex: 2,
          aiReplyCount: 4,
          locked: null,
        ),
      );
      expect(continued.currentState.threadCompletedTurns, isNull);
      await continued.sendMessage('嗨');
      expect(continued.currentState.aiReplyCount, 5);
      expect(guide.state.turnCue, isNull);

      await first.sendMessage('嗨');
      expect(guide.state.turnCue!.cue, PracticeGuideCue.hint);
    });

    test('伺服器的序號跳號：回合補齊，但不提醒', () async {
      account.seed(_owner, chatted: true);
      final guide = await guideOf();
      final chat = chatWith(
        guide,
        session: sessionOf(aiReplyCount: 3, turns: 3),
      );
      server.onChat = (body) async => server.chatReply(body, aiTurns: 5);

      await chat.sendMessage('嗨');

      expect(chat.currentState.threadCompletedTurns, 5);
      expect(guide.state.turnCue, isNull);
    });
  });

  group('acceptance.json 的回合案例（真的控制器）', () {
    final cases = (jsonDecode(File(
      'test/fixtures/practice_guide_acceptance.json',
    ).readAsStringSync())['turnCases'] as List)
        .cast<Map<String, dynamic>>();

    for (final c in cases) {
      test('${c['id']} ${c['title']}', () async {
        final input = c['input'] as Map<String, dynamic>;
        final expected = c['expected'] as Map<String, dynamic>;
        final event = input['event'] as String;
        final before = input['before'] as int;
        final aiCount = input['priorAiCount'] as int;
        account.seed(
          _owner,
          chatted: input['accountHadSuccess'] as bool,
          usedHint: input['hasUsedHint'] as bool,
          temperatureSeen: input['temperatureSeen'] as bool,
          hintSeen: input['hintSeen'] as bool,
        );
        var current = true;
        final guide = await guideOf(isCurrent: () => current);
        final mode = PracticeLearningMode.values
            .firstWhere((mode) => mode.wireName == input['mode']);
        final chat = chatWith(
          guide,
          isCurrent: () => current,
          session: before == 0
              ? null
              : sessionOf(
                  profileId:
                      mode == PracticeLearningMode.game ? _girlSr : _girlN,
                  aiReplyCount: aiCount,
                  turns: before,
                  mode: mode,
                  locked: input['firstSetupLocked'] as bool,
                ),
        );
        if (before == 0) chat.startSessionWithProfile(_girlN);
        server.seedTurns(chat.currentState.sessionId, aiCount);
        final hadSuccess = guide.state.progress!.hasSuccessfulChat;
        expect(chat.currentState.learningMode, mode);

        final gate = Completer<void>();
        switch (event) {
          case 'confirmed':
            server.onChat = (body) async {
              if (input['ownerStillCurrent'] == false) current = false;
              return server.chatReply(body,
                  aiTurns: input['replyAiCount'] as int);
            };
          case 'persistFailed':
            repo.onSave = (_) async => throw StateError('disk full');
          case 'sendFailed':
            server.onChat = (_) async => const PracticeInvokeResponse(
                status: 502, data: {'error': 'boom'});
          case 'pending':
            server.onChat = (body) async {
              await gate.future;
              return server.chatReply(body);
            };
        }
        final sending = event == 'restore' ? null : chat.sendMessage('接下來這一句');
        if (event != 'pending') await sending;
        await settle();

        // 有沒有事件、是哪一幕：能不能真的顯示（按鈕、前景、已開始打字）由畫面決定。
        final fromPage = !(input['buttonEnabled'] as bool) ||
            (input['userEditedNext'] as bool);
        final assistedCue = mode == PracticeLearningMode.beginner && fromPage;
        final cue = guide.state.turnCue?.cue.name;
        if (assistedCue) {
          expect(cue, 'hint', reason: '事件有發，畫面那一關會擋下來');
        } else {
          expect(cue, expected['candidate']);
        }
        if (input['ownerStillCurrent'] == true) {
          expect(chat.currentState.threadCompletedTurns,
              expected['threadCompletedTurns']);
        }
        expect(
            chat.currentState.firstSetupLocked, expected['firstSetupLocked']);
        if (event != 'persistFailed') {
          expect(
            !hadSuccess && guide.state.progress!.hasSuccessfulChat,
            expected['unlockNextNewChatNow'],
          );
        }
        if (!gate.isCompleted) gate.complete();
        if (event == 'pending') await sending;
      });
    }
  });

  group('沒有成功的回合不算', () {
    late PracticeGuideNotifier guide;
    late PracticeChatController chat;

    setUp(() async {
      guide = await guideOf();
      chat = chatWith(guide)..startSessionWithProfile(_girlN);
    });

    final failures = <String, PracticeInvokeResponse>{
      '額度不足': const PracticeInvokeResponse(
          status: 429, data: {'message': '額度已用完', 'used': 1, 'limit': 1}),
      '模型限流': const PracticeInvokeResponse(
          status: 429, data: {'code': 'MODEL_RATE_LIMITED'}),
      '場次已滿': const PracticeInvokeResponse(status: 409, data: {}),
      '伺服器錯誤': const PracticeInvokeResponse(status: 500, data: {}),
      '空的回覆': const PracticeInvokeResponse(
          status: 200, data: {'reply': ' ', 'aiTurnCount': 1}),
    };
    for (final MapEntry(key: name, value: response) in failures.entries) {
      test(name, () async {
        server.onChat = (_) async => response;

        await chat.sendMessage('嗨');
        await settle();

        expect(chat.currentState.threadCompletedTurns, 0);
        expect(chat.currentState.firstSetupLocked, isTrue);
        expect(guide.state.turnCue, isNull);
        expect(guide.state.progress!.hasSuccessfulChat, isFalse);
      });
    }

    test('手機存不下來：這一則退回、不發事件；重送成功才有第 17 幕', () async {
      var failing = true;
      repo.onSave = (_) async {
        if (failing) throw StateError('disk full');
      };
      server.onChat = (body) async => server.chatReply(body, aiTurns: 1);
      await chat.sendMessage('嗨');
      expect(chat.currentState.messages, isEmpty);
      expect(chat.currentState.threadCompletedTurns, 0);
      expect(chat.currentState.restoreText, '嗨');
      expect(guide.state.turnCue, isNull);

      failing = false;
      await chat.sendMessage('嗨');

      expect(chat.currentState.threadCompletedTurns, 1);
      expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);
    });

    test('等回覆的時候換了一段：舊的回覆不算、不發事件，也不動新的一段', () async {
      final gate = Completer<void>();
      server.onChat = (body) async {
        await gate.future;
        return server.chatReply(body);
      };
      final sending = chat.sendMessage('嗨');
      chat.startFreshSessionWithProfile(_girlN);
      final fresh = chat.currentState;
      gate.complete();
      await sending;
      await settle();

      expect(chat.currentState, same(fresh));
      expect(guide.state.turnCue, isNull);
    });
  });

  group('用過 Hint', () {
    late PracticeGuideNotifier guide;
    late PracticeChatController chat;

    setUp(() async {
      guide = await guideOf();
      chat = chatWith(guide)..startSessionWithProfile(_girlN);
      await chat.sendMessage('嗨');
      await settle();
    });

    test('預先產生的不算；玩家按下、成功拿到才算', () async {
      expect(server.sent('hint').single['prefetch'], isTrue);
      expect(guide.state.progress!.hasUsedHint, isFalse);

      await chat.requestHint();

      expect(chat.currentState.hintReplies, isNotEmpty);
      expect(guide.state.progress!.hasUsedHint, isTrue);
    });

    test('按了但失敗不算', () async {
      server.onHint = (_) async =>
          const PracticeInvokeResponse(status: 500, data: {'error': 'boom'});

      await chat.requestHint();

      expect(chat.currentState.hintFailed, isTrue);
      expect(guide.state.progress!.hasUsedHint, isFalse);
    });

    test('成功但人已經換到別段：伺服器已經算過，這個帳號還是用過了', () async {
      final gate = Completer<void>();
      server.onHint = (_) async {
        await gate.future;
        return server.hintReply();
      };
      final asking = chat.requestHint();
      await settle();
      chat.startFreshSessionWithProfile(_girlN);
      gate.complete();
      await asking;

      expect(chat.currentState.hintReplies, isEmpty);
      expect(guide.state.progress!.hasUsedHint, isTrue);
    });
  });

  test('引導壞掉：翻牌、開局、選設定、聊天、預取與 Hint 都照常', () async {
    final chat = chatWith(_BrokenGuide());
    server.drawn = _girlR;
    await chat.drawNewPracticeGirl();
    expectFirstSetup(chat.currentState, profileId: _girlR);
    chat.startSessionWithProfile(_girlN);
    expectFirstSetup(chat.currentState, profileId: _girlN);

    await chat.sendMessage('嗨');
    await settle();
    expect(chat.currentState.messages, hasLength(2));
    expect(chat.currentState.isPersistingTurn, isFalse);
    expect(chat.currentState.errorMessage, isNull);
    expect(server.sent('hint'), hasLength(1), reason: '預取照樣送');

    await chat.requestHint();
    expect(chat.currentState.hintReplies, isNotEmpty);
    expect(chat.currentState.errorMessage, isNull);
  });

  group('entryStartsNewConversation 跟真的開局一致', () {
    test('沒聊過、已拆解：開新的；還開著：接回', () async {
      final chat = chatWith(await guideOf());
      bool startsNew(String id) => chat.entryStartsNewConversation(
            profileId: id,
            fromCircleQuote: false,
            isPaid: true,
          );
      await repo.save(sessionOf(turns: 1));
      await repo.save(sessionOf(
        id: 'done',
        profileId: _girlR,
        turns: 1,
        debrief: '看過拆解',
      ));

      expect(startsNew(_girlN), isFalse);
      expect(startsNew(_girlR), isTrue);
      expect(startsNew(_girlSr), isTrue);
      chat.startSessionWithProfile(_girlN);
      expect(chat.currentState.sessionId, 'thread-a');
      chat.startSessionWithProfile(_girlR);
      expect(chat.currentState.sessionId, isNot('done'));
    });

    test('從她的貼文進來：付費接著看過拆解的那一段，免費或被她封鎖的開新的', () async {
      final chat = chatWith(await guideOf());
      bool startsNew({required bool isPaid}) => chat.entryStartsNewConversation(
            profileId: _girlN,
            fromCircleQuote: true,
            isPaid: isPaid,
          );
      await repo.save(sessionOf(turns: 2, debrief: '看過拆解'));
      expect(startsNew(isPaid: true), isFalse);
      expect(startsNew(isPaid: false), isTrue);
      expect(
        chat.openFromCircleQuote(profileId: _girlN, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.continued,
      );
      expect(chat.currentState.firstSetupLocked, isTrue);
      expect(chat.currentState.threadCompletedTurns, 2);

      await repo.save(sessionOf(
        turns: 2,
        debrief: '看過拆解',
        lastReply: kPracticeBlockedReplyText,
      ));
      expect(startsNew(isPaid: true), isTrue);
    });
  });

  group('換帳號', () {
    test('回覆在換帳號之後才到：不記進任何一邊的進度', () async {
      var current = true;
      final mine = await guideOf(isCurrent: () => current);
      final theirs = FakePracticeGuideServer();
      final other = PracticeGuideNotifier(
        ownerId: 'user-b',
        repository: theirs.deviceOf('user-b'),
        store: InMemoryPracticeGuideStore(),
        isCurrent: () => true,
      );
      addTearDown(other.dispose);
      await other.sync();
      final chat = PracticeChatController(
        api: PracticeChatApiService(invoker: server.call),
        repository: repo,
        draftStore: drafts,
        guide: () => current ? mine : other,
        isCurrent: () => current,
      )..startSessionWithProfile(_girlN);
      addTearDown(chat.dispose);
      server.onChat = (body) async {
        current = false;
        return server.chatReply(body);
      };

      await chat.sendMessage('嗨');
      await settle();

      expect(mine.state.turnCue, isNull);
      expect(other.state.turnCue, isNull);
      expect(other.state.progress!.hasSuccessfulChat, isFalse);
      expect(theirs.requests, ['sync']);
    });

    test('provider：帳號進度到了就補上首局；換帳號後看新帳號的，舊的選擇不會帶過去', () async {
      final gate = FakePracticeDataGate(owner: _owner);
      addTearDown(gate.close);
      final container = ProviderContainer(overrides: [
        practiceSessionRepositoryProvider.overrideWithValue(repo),
        practiceControllerApiFactoryProvider.overrideWithValue(
            (_, __) => PracticeChatApiService(invoker: server.call)),
        practiceDrawDraftStoreProvider.overrideWithValue(drafts),
        practiceDataGateProvider.overrideWithValue(gate),
        practiceSessionCredentialsProvider.overrideWithValue(
          () => PracticeSessionCredentials(
            userId: gate.currentUserId()!,
            accessToken: 'token',
          ),
        ),
        ...account.overrides(),
      ]);
      addTearDown(container.dispose);
      final blocked = Completer<void>();
      account.hold = (_) => blocked.future;
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      PracticeChatController chat() =>
          container.read(practiceChatControllerProvider.notifier);

      // 還沒同步好就翻到牌：先揭曉，進度到了才補。
      await chat().drawNewPracticeGirl();
      expect(chat().currentState.firstSetupLocked, isNull);
      blocked.complete();
      account.hold = null;
      await settle();
      expectFirstSetup(chat().currentState, profileId: _girlN);

      // 換成早就解鎖、選過挑戰的 B。
      account.seed(
        'user-b',
        chatted: true,
        lastDifficulty: PracticeDifficultyPreference.challenge,
      );
      await drafts.clear();
      gate.set(PracticeDataStatus.syncing);
      await settle();
      expect(container.read(practiceGuideProvider).account,
          isA<PracticeGuideAccountUnknown>());
      gate.set(PracticeDataStatus.ready, owner: 'user-b');
      await settle();
      chat().startSessionWithProfile(_girlN);
      expect(chat().currentState.firstSetupLocked, isFalse);
      expect(chat().currentState.difficulty, 'challenge');
      expect(account.row(_owner)!.lastDifficulty, isNull);
    });
  });
}
