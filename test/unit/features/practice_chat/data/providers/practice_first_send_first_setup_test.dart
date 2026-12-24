// #269 第 1 項 × 首局引導（#266）：第一則的回覆沒收到，再回到那一場時，首局鎖和設定都跟送出時一樣，也不用等帳號
// 進度。伺服器照場次編號扣，所以這裡數「扣過幾個編號」。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_guide_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_first_send_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';

import '../../../../../helpers/fake_practice_chat_server.dart';
import '../../../../../helpers/fake_practice_guide.dart';

const _owner = 'user-a';
const _lily = 'practice_girl_010';
const _mia = 'practice_girl_004';

void main() {
  late Box<PracticeSession> box;
  late PracticeSessionRepository repo;
  late InMemoryPracticeDrawDraftStore drafts;
  late InMemoryPracticePendingFirstSendStore pending;
  late FakePracticeGuideServer account;
  late FakePracticeChatServer server;

  /// 扣過額度的場次 → 第一次入帳的模式，之後換一種就退。
  late Map<String, String> ledger;
  late bool losesReplies;

  setUp(() async {
    Hive.init('./.dart_tool/test_hive_practice_first_send_setup');
    if (!Hive.isAdapterRegistered(22)) {
      Hive.registerAdapter(PracticeMessageAdapter());
    }
    if (!Hive.isAdapterRegistered(23)) {
      Hive.registerAdapter(PracticeSessionAdapter());
    }
    box = await Hive.openBox<PracticeSession>(
        'first_send_setup_${DateTime.now().microsecondsSinceEpoch}');
    repo = PracticeSessionRepository(box);
    drafts = InMemoryPracticeDrawDraftStore();
    pending = InMemoryPracticePendingFirstSendStore();
    account = FakePracticeGuideServer();
    server = FakePracticeChatServer(account, owner: _owner)..drawn = _lily;
    ledger = {};
    losesReplies = false;
    server.onChat = (body) async {
      final id = body['sessionId'] as String;
      final mode = body['practiceMode'] as String;
      if ((ledger[id] ?? mode) != mode) {
        return const PracticeInvokeResponse(
          status: 409,
          data: {'error': 'practice_mode_locked'},
        );
      }
      ledger[id] = mode;
      final reply = server.chatReply(body);
      if (losesReplies) throw TimeoutException('回覆沒送到手機');
      return reply;
    };
  });

  tearDown(() => box.deleteFromDisk());

  /// 這台裝置上的帳號進度；[remembered]＝以前問到過，知道這個功能開著。
  Future<PracticeGuideNotifier> guideOf({bool remembered = false}) async {
    final store = InMemoryPracticeGuideStore();
    if (remembered) account.rememberedOn(store, _owner);
    final guide = PracticeGuideNotifier(
      ownerId: _owner,
      repository: account.deviceOf(_owner),
      store: store,
      isCurrent: () => true,
      now: DateTime.now,
    );
    addTearDown(() {
      if (guide.mounted) guide.dispose();
    });
    await guide.sync();
    return guide;
  }

  PracticeChatController chatWith(PracticeGuideNotifier guide) {
    final chat = PracticeChatController(
      api: PracticeChatApiService(invoker: server.call),
      repository: repo,
      draftStore: drafts,
      pendingFirstSendStore: pending,
      guide: () => guide,
    );
    addTearDown(() {
      if (chat.mounted) chat.dispose();
    });
    return chat;
  }

  /// 送出第一則：伺服器扣了，回覆沒收到。回這一場的編號。
  Future<String> sendAndLoseReply(PracticeChatController chat) async {
    losesReplies = true;
    await chat.sendMessage('嗨');
    losesReplies = false;
    expect(ledger.keys, [chat.currentState.sessionId]);
    expect(chat.currentState.aiReplyCount, 0);
    return chat.currentState.sessionId;
  }

  Future<void> resendWithoutPayingAgain(PracticeChatController chat) async {
    await chat.sendMessage('嗨');
    expect(chat.currentState.errorMessage, isNull);
    expect(chat.currentState.aiReplyCount, greaterThan(0));
    expect(ledger, hasLength(1), reason: '同一場只扣一次');
  }

  void expectFirstSetup(PracticeChatState s) {
    expect(s.firstSetupLocked, isTrue);
    expect(s.difficulty, 'normal');
    expect(s.learningMode, PracticeLearningMode.beginner);
    expect(s.canEditSetup, isFalse);
  }

  group('第一局', () {
    test('再點同一位：還是那一場，照樣鎖著一般＋新手', () async {
      final chat = chatWith(await guideOf())..startSessionWithProfile(_lily);
      final id = await sendAndLoseReply(chat);

      chat.startSessionWithProfile(_mia);
      chat.startSessionWithProfile(_lily);

      expect(chat.currentState.sessionId, id);
      expectFirstSetup(chat.currentState);
      await resendWithoutPayingAgain(chat);
    });

    test('那則伺服器收到了，這個帳號算聊過、可以自選了：那一場的設定還是不變', () async {
      final guide = await guideOf();
      final chat = chatWith(guide)..startSessionWithProfile(_lily);
      final id = await sendAndLoseReply(chat);
      await guide.sync();

      chat.startSessionWithProfile(_mia);
      expect(chat.currentState.firstSetupLocked, isFalse);
      chat.startSessionWithProfile(_lily);

      expect(chat.currentState.sessionId, id);
      expectFirstSetup(chat.currentState);
      await resendWithoutPayingAgain(chat);
    });

    test('點回那一場時正在問進度，之後才知道可以自選了：那一場照樣不變', () async {
      final guide = await guideOf();
      final chat = chatWith(guide)..startSessionWithProfile(_lily);
      final id = await sendAndLoseReply(chat);
      final answer = Completer<void>();
      account.hold = (_) => answer.future;
      final asking = guide.sync();

      chat.startSessionWithProfile(_mia);
      chat.startSessionWithProfile(_lily);
      answer.complete();
      await asking;
      await pumpEventQueue();

      expect(chat.currentState.sessionId, id);
      expectFirstSetup(chat.currentState);
      await resendWithoutPayingAgain(chat);
    });

    test('翻到她、又從圖鑑點她的卡才送：重開 App 再點她，還是那一場、照樣鎖著', () async {
      final chat = chatWith(await guideOf());
      await chat.drawNewPracticeGirl();
      chat.startSessionWithProfile(_lily);
      final id = await sendAndLoseReply(chat);
      chat.dispose();
      account.chatted.clear();

      final reopened = chatWith(await guideOf())
        ..settleOpening()
        ..startSessionWithProfile(_lily);

      expect(reopened.currentState.sessionId, id);
      expectFirstSetup(reopened.currentState);
      await resendWithoutPayingAgain(reopened);
    });
  });

  group('問到帳號進度之前就自己選好設定、送出第一則', () {
    late PracticeGuideNotifier guide;
    late PracticeChatController chat;
    late String id;

    setUp(() async {
      account.offline = true;
      guide = await guideOf();
      chat = chatWith(guide);
      await chat.drawNewPracticeGirl();
      chat.setDifficultyPreference(PracticeDifficultyPreference.challenge);
      await chat.setPracticeLearningMode(PracticeLearningMode.standard);
      chat.startSessionWithProfile(_lily);
      id = await sendAndLoseReply(chat);
      // 之後才問到，而且伺服器還沒看到那一則：這個帳號算沒聊過。
      account.chatted.clear();
      account.offline = false;
      await guide.sync();
      expect(
        guide.account,
        isA<PracticeGuideAccountReady>()
            .having((a) => a.progress.hasSuccessfulChat, '聊過', isFalse),
      );
    });

    void expectAsSent(PracticeChatState s) {
      expect(s.sessionId, id);
      expect(s.firstSetupLocked, isFalse);
      expect(s.difficulty, 'challenge');
      expect(s.learningMode, PracticeLearningMode.standard);
    }

    test('再點她：設定不被首局蓋掉，送得出去', () async {
      chat.startSessionWithProfile(_mia);
      expectFirstSetup(chat.currentState);
      chat
        ..startSessionWithProfile(_lily)
        ..settleOpening();

      expectAsSent(chat.currentState);
      await resendWithoutPayingAgain(chat);
    });

    test('又翻到她：一樣', () async {
      server.drawn = _mia;
      await chat.drawNewPracticeGirl();
      server.drawn = _lily;
      await chat.drawNewPracticeGirl();

      expectAsSent(chat.currentState);
      await resendWithoutPayingAgain(chat);
    });

    test('重開 App 再點她：一樣', () async {
      chat.dispose();
      final reopened = chatWith(guide)
        ..settleOpening()
        ..startSessionWithProfile(_lily)
        ..settleOpening();

      expectAsSent(reopened.currentState);
      await resendWithoutPayingAgain(reopened);
    });
  });

  group('回到那一場不是開新的一段，不用等帳號進度', () {
    bool startsNew(
      PracticeChatController chat, {
      bool fromCircleQuote = false,
      bool isPaid = false,
    }) =>
        chat.entryStartsNewConversation(
          profileId: _lily,
          fromCircleQuote: fromCircleQuote,
          isPaid: isPaid,
        );

    test('知道功能開著、這次連不上：點她照樣開得了那一場', () async {
      final chat = chatWith(await guideOf())..startSessionWithProfile(_lily);
      final id = await sendAndLoseReply(chat);
      chat.dispose();
      account.offline = true;

      final offline = chatWith(await guideOf(remembered: true));
      expect(startsNew(offline), isFalse);
      expect(startsNew(offline, fromCircleQuote: true), isFalse);
      offline.startSessionWithProfile(_lily);

      expect(offline.currentState.sessionId, id);
      expectFirstSetup(offline.currentState);
    });

    test('還在等她的第一則回覆', () async {
      final chat = chatWith(await guideOf())..startSessionWithProfile(_lily);
      expect(startsNew(chat), isTrue);
      final arrives = Completer<void>();
      server.onChat = (body) async {
        await arrives.future;
        return server.chatReply(body);
      };

      final sending = chat.sendMessage('嗨');
      await pumpEventQueue();
      expect(startsNew(chat), isFalse);
      arrives.complete();
      await sending;
    });

    test('續聊她的那一輪沒收到：付費接回去；免費不能續聊，還是開新的', () async {
      account.seedLegacy(_owner);
      final chat = chatWith(await guideOf());
      final last = PracticeSession(
        id: 'last',
        createdAt: DateTime.now(),
        aiReplyCount: 3,
        messages: const [
          PracticeMessage(role: 'user', text: '上次聊到一半'),
          PracticeMessage(role: 'ai', text: '對呀'),
        ],
        profileId: _lily,
        practiceMode: PracticeLearningMode.beginner.wireName,
        debriefSummary: '不錯',
        firstSetupLocked: true,
        threadCompletedTurns: 3,
      );
      await repo.save(last);
      expect(startsNew(chat, isPaid: true), isTrue);
      chat
        ..resumeSession(last)
        ..continueWithSamePartner(isPaid: true);
      final sending = sendAndLoseReply(chat);
      expect(startsNew(chat), isFalse, reason: '等回覆的時候方案到期：還是留在那一輪等');
      final id = await sending;

      expect(startsNew(chat, isPaid: true), isFalse);
      expect(startsNew(chat), isTrue);

      chat.startSessionWithProfile(_mia);
      chat.startSessionWithProfile(_lily, isPaid: true);
      expect(chat.currentState.sessionId, id);
      expect(chat.currentState.firstSetupLocked, isTrue);
      expect(chat.currentState.threadCompletedTurns, 3);
      await resendWithoutPayingAgain(chat);
    });
  });
}
