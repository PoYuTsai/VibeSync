// 首局引導的帳號進度：什麼時候算知道、離線與沒有這個功能時怎麼開局、這台發生的事怎麼補給伺服器、三個提醒的
// 顯示權，以及換帳號時舊的結果不能寫進新帳號。假伺服器的規則照 migration（`FakePracticeGuideServer`）。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_guide_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';

import '../../../../../helpers/fake_practice_guide.dart';

const _a = 'user-a';

/// 第 [turn] 回合（同一段、同一場）收到回覆。
PracticeTurnConfirmed _turn(int turn, {String session = 's1'}) =>
    PracticeTurnConfirmed(
      sessionId: session,
      threadId: 't1',
      learningMode: PracticeLearningMode.beginner,
      previousAiCount: turn - 1,
      aiCount: turn,
      completedTurnsBefore: turn - 1,
      completedTurns: turn,
    );

void main() {
  late FakePracticeGuideServer server;
  late InMemoryPracticeGuideStore store;
  late DateTime now;
  late bool current;

  setUp(() {
    now = DateTime(2026, 12, 22, 12);
    server = FakePracticeGuideServer(now: () => now);
    store = InMemoryPracticeGuideStore();
    current = true;
  });

  /// 一台裝置打開 App；[on] 是它自己的手機存放處。
  PracticeGuideNotifier open({PracticeGuideStore? on, String owner = _a}) {
    final guide = PracticeGuideNotifier(
      ownerId: owner,
      repository: server.deviceOf(owner),
      store: on ?? store,
      isCurrent: () => current,
      now: () => now,
    );
    addTearDown(guide.dispose);
    return guide;
  }

  group('知不知道帳號狀態', () {
    test('從沒問到過：照沒有這個功能，開新的一段不用等；問到之後才有進度', () async {
      final guide = open();
      expect(guide.state.account, isA<PracticeGuideAccountUnsupported>());
      expect(guide.readyForNewConversation(), isTrue);

      await pumpEventQueue();
      expect(server.requests, ['sync'], reason: '第一次還在路上，不多問');
      expect(guide.state.progress!.cohort, PracticeGuideCohort.newcomer);
      expect(guide.state.progress!.hasSuccessfulChat, isFalse);
      expect(guide.readyForNewConversation(), isTrue);
    });

    test('從沒問到過、第一次又失敗：一樣不等；之後每開新的一段在背景再問，問到了就有進度', () async {
      server.offline = true;
      final guide = open();
      await pumpEventQueue();
      expect(
        await guide.prepareNewConversation(),
        isA<PracticeGuideAccountUnsupported>(),
      );
      await pumpEventQueue();
      expect(server.requests, ['sync', 'sync']);

      server.offline = false;
      expect(guide.readyForNewConversation(), isTrue);
      await pumpEventQueue();
      expect(guide.state.progress!.cohort, PracticeGuideCohort.newcomer);
    });

    test('還沒解鎖：一分鐘內問過就不用等，每開一段還是在背景再問；過了一分鐘先等答案（別台可能剛解鎖）', () async {
      final guide = open();
      await pumpEventQueue();
      expect(guide.readyForNewConversation(), isTrue);
      final confirmed = guide.confirmOpening();
      expect(confirmed, isNotNull);
      await confirmed;
      expect(server.requests, ['sync', 'sync']);
      expect(guide.confirmOpening(), isNull, reason: '剛問到，不用再等');

      now = now.add(const Duration(minutes: 2));
      server.chatted.add(_a);
      expect(guide.readyForNewConversation(), isFalse);
      final account = await guide.prepareNewConversation();
      expect(server.requests, ['sync', 'sync', 'sync']);
      expect(
        (account as PracticeGuideAccountReady).progress.hasSuccessfulChat,
        isTrue,
      );
    });

    test('還沒解鎖、上次的答案過了一分鐘又問不到：不照舊的鎖，照沒有這個功能開；之後問到了照樣是首局', () async {
      final guide = open();
      await pumpEventQueue();
      now = now.add(const Duration(minutes: 2));
      server.offline = true;
      expect(
        await guide.prepareNewConversation(),
        isA<PracticeGuideAccountUnsupported>(),
      );
      expect(guide.readyForNewConversation(), isTrue, reason: '下一段也不用等');
      await pumpEventQueue();

      server.offline = false;
      guide.refresh();
      await pumpEventQueue();
      expect(guide.state.progress!.hasSuccessfulChat, isFalse);
    });

    test('這次開 App 問到過、還沒解鎖：背景那一次沒問到，手上的答案還在', () async {
      final guide = open();
      await pumpEventQueue();
      server.offline = true;
      guide.refresh();
      await pumpEventQueue();
      expect(guide.state.progress!.hasSuccessfulChat, isFalse);
    });

    group('還沒解鎖，照手上的進度開好的那一段', () {
      test('替它問的沒問到、再問一次就問到了：答案照用', () async {
        final guide = open();
        await pumpEventQueue();
        server
          ..requests.clear()
          ..hold = (_) async {
            if (server.requests.length == 1) {
              throw PracticeApiException('blip', status: 503);
            }
          };
        expect(guide.readyForNewConversation(), isTrue);
        await guide.confirmOpening();
        expect(server.requests, ['sync', 'sync']);
        expect(guide.state.progress!.hasSuccessfulChat, isFalse);
      });

      test('兩次都沒問到：不再照舊的鎖，照沒有這個功能；之後問到了照樣是首局', () async {
        final guide = open();
        await pumpEventQueue();
        server
          ..offline = true
          ..requests.clear();
        expect(guide.readyForNewConversation(), isTrue);
        await guide.confirmOpening();
        expect(server.requests, ['sync', 'sync'], reason: '只多問一次');
        expect(
          guide.account,
          isA<PracticeGuideAccountUnsupported>()
              .having((a) => a.unreachable, 'unreachable', isTrue),
        );

        server.offline = false;
        guide.refresh();
        await pumpEventQueue();
        expect(guide.state.progress!.hasSuccessfulChat, isFalse);
      });

      test('剛放棄的答案本來還管用多久：一分鐘內、沒送出過聊天、還是問不到', () async {
        Future<PracticeGuideNotifier> dropped(String owner) async {
          server
            ..offline = false
            ..hold = null;
          final guide = open(on: InMemoryPracticeGuideStore(), owner: owner);
          await pumpEventQueue();
          expect(guide.lockJustDropped, isFalse);
          server.offline = true;
          guide.refresh();
          await guide.confirmOpening();
          expect(guide.account, isA<PracticeGuideAccountUnsupported>());
          expect(guide.lockJustDropped, isTrue);
          return guide;
        }

        final waited = await dropped('a1');
        now = now.add(const Duration(seconds: 59));
        expect(waited.lockJustDropped, isTrue);
        now = now.add(const Duration(seconds: 1));
        expect(waited.lockJustDropped, isFalse);

        final sent = await dropped('a2');
        sent.chatSent();
        expect(sent.lockJustDropped, isFalse);

        final answered = await dropped('a3');
        server.offline = false;
        await answered.sync();
        expect(answered.lockJustDropped, isFalse);
      });

      test('再問的時候這一段已經聊成功：沒問到也知道解鎖了，下一段不用重新等', () async {
        final guide = open();
        await pumpEventQueue();
        final slow = Completer<void>();
        server
          ..offline = true
          ..hold = (_) => slow.future;
        guide.refresh();
        final confirming = guide.confirmOpening()!;
        guide
          ..chatSent()
          ..confirmTurn(_turn(1));
        slow.complete();
        await confirming;
        expect(guide.state.progress!.hasSuccessfulChat, isTrue);
        expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);
        expect(guide.readyForNewConversation(), isTrue);
      });

      test('再問的那一次還沒回來，這一段就聊成功：也知道解鎖了，不放棄', () async {
        final guide = open();
        await pumpEventQueue();
        server.offline = true;
        guide.refresh();
        await pumpEventQueue();
        final slow = Completer<void>();
        server.hold = (_) => slow.future;
        final confirming = guide.confirmOpening()!;
        await pumpEventQueue();
        guide
          ..chatSent()
          ..confirmTurn(_turn(1));
        slow.complete();
        await confirming;
        expect(guide.state.progress!.hasSuccessfulChat, isTrue);
        expect(guide.readyForNewConversation(), isTrue);
      });

      test('翻牌：起手問的那一次在揭曉之前就失敗了，揭曉時再問一次', () async {
        final guide = open();
        await pumpEventQueue();
        server.offline = true;
        guide.refresh();
        await pumpEventQueue();
        server
          ..offline = false
          ..requests.clear()
          ..chatted.add(_a);
        await guide.confirmOpening();
        expect(server.requests, ['sync']);
        expect(guide.state.progress!.hasSuccessfulChat, isTrue);
        expect(guide.confirmOpening(), isNull);
      });

      testWidgets('再問的那一次一直沒回：最多等三秒就不照舊的鎖；答案晚到照樣收', (tester) async {
        final guide = open();
        await tester.pump();
        server.offline = true;
        guide.refresh();
        await tester.pump();
        final late = Completer<void>();
        server
          ..offline = false
          ..hold = (_) => late.future;
        var done = false;
        unawaited(guide.confirmOpening()!.whenComplete(() => done = true));
        await tester.pump(const Duration(milliseconds: 2900));
        expect(done, isFalse);
        expect(guide.account, isA<PracticeGuideAccountReady>());
        await tester.pump(const Duration(milliseconds: 200));
        expect(done, isTrue);
        expect(guide.account, isA<PracticeGuideAccountUnsupported>());

        late.complete();
        await tester.pump();
        expect(guide.state.progress!.hasSuccessfulChat, isFalse);
      });

      testWidgets('等再問的那一次時，別的請求帶回了答案：照那個答案', (tester) async {
        final guide = open();
        await tester.pump();
        server.offline = true;
        guide.refresh();
        await tester.pump();
        server
          ..offline = false
          ..hold = (request) =>
              request == 'sync' ? Completer<void>().future : Future.value();
        var done = false;
        unawaited(guide.confirmOpening()!.whenComplete(() => done = true));
        await guide.claimCue(PracticeGuideCue.avatar, requestId: 'r');
        await tester.pump(const Duration(seconds: 4));
        expect(done, isTrue);
        expect(guide.account, isA<PracticeGuideAccountReady>());
      });

      test('已經解鎖、或伺服器說沒有這個功能：問不到也不動，不多問', () async {
        for (final prepare in [
          () => server.seed(_a, chatted: true),
          () => server.supported = false,
        ]) {
          prepare();
          final guide = open(on: InMemoryPracticeGuideStore());
          await pumpEventQueue();
          final account = guide.account;
          server
            ..offline = true
            ..requests.clear();
          unawaited(guide.sync());
          await guide.confirmOpening();
          await pumpEventQueue();
          expect(server.requests, ['sync']);
          expect(guide.account.runtimeType, account.runtimeType);
          expect(guide.confirmOpening(), isNull);
          server.offline = false;
        }
      });

      test('等的時候換了帳號：不再問、進度不動', () async {
        final guide = open();
        await pumpEventQueue();
        server.offline = true;
        expect(guide.readyForNewConversation(), isTrue);
        final confirmed = guide.confirmOpening();
        current = false;
        server.requests.clear();
        await confirmed;
        expect(server.requests, isEmpty);
        expect(guide.account, isA<PracticeGuideAccountReady>());
      });
    });

    test('還沒解鎖、送出過聊天卻沒收到回覆：馬上另開也重問，伺服器說成功了就能自選', () async {
      final guide = open();
      await pumpEventQueue();
      expect(guide.readyForNewConversation(), isTrue);

      guide.chatSent();
      server.chatted.add(_a);
      expect(guide.readyForNewConversation(), isFalse);
      final account = await guide.prepareNewConversation();
      expect(
        (account as PracticeGuideAccountReady).progress.hasSuccessfulChat,
        isTrue,
      );
      expect(guide.readyForNewConversation(), isTrue);

      // 真的還沒成功：照樣是首局，每次另開都先等答案。
      final other = open(owner: 'user-b');
      await pumpEventQueue();
      other.chatSent();
      final locked = await other.prepareNewConversation();
      expect(
        (locked as PracticeGuideAccountReady).progress.hasSuccessfulChat,
        isFalse,
      );
      expect(other.readyForNewConversation(), isFalse);
    });

    test('問到過、還沒解鎖：重開 App 先等這次的答案；問不到就照沒有這個功能，不鎖也不擋；之後問到了照樣是首局', () async {
      open();
      await pumpEventQueue();

      server.offline = true;
      final reopened = open();
      expect(reopened.state.account, isA<PracticeGuideAccountUnknown>());
      expect(reopened.readyForNewConversation(), isFalse);
      await pumpEventQueue();
      expect(reopened.state.account, isA<PracticeGuideAccountUnsupported>());
      expect(reopened.readyForNewConversation(), isTrue);
      await pumpEventQueue();

      server.offline = false;
      expect(reopened.readyForNewConversation(), isTrue);
      await pumpEventQueue();
      expect(reopened.state.progress!.cohort, PracticeGuideCohort.newcomer);
      expect(reopened.state.progress!.hasSuccessfulChat, isFalse);
    });

    test('等的那一次沒問到（剛回到前景、網路還沒好）：開的同時在背景再問一次，問到了照樣是首局', () async {
      open();
      await pumpEventQueue();
      server.requests.clear();

      var failures = 1;
      server.hold = (_) async {
        if (failures-- > 0) throw PracticeApiException('offline', status: 503);
      };
      final guide = open();
      expect(
        await guide.prepareNewConversation(),
        isA<PracticeGuideAccountUnsupported>(),
      );
      await pumpEventQueue();
      expect(guide.state.progress!.hasSuccessfulChat, isFalse);
      expect(server.requests, ['sync', 'sync']);
    });

    testWidgets('問到過、還沒解鎖、伺服器一直不回：最多等三秒就照沒有這個功能開；答案晚到照樣算數', (tester) async {
      open();
      await tester.pump();

      final late = Completer<void>();
      server.hold = (_) => late.future;
      final guide = open();
      PracticeGuideAccount? account;
      unawaited(
        guide.prepareNewConversation().then((value) => account = value),
      );
      await tester.pump(const Duration(milliseconds: 2900));
      expect(account, isNull);
      expect(guide.state.account, isA<PracticeGuideAccountUnknown>());
      await tester.pump(const Duration(milliseconds: 200));
      expect(account, isA<PracticeGuideAccountUnsupported>());
      expect(guide.state.account, isA<PracticeGuideAccountUnsupported>());

      late.complete();
      await tester.pump();
      expect(guide.state.progress!.hasSuccessfulChat, isFalse);
    });

    test('已經解鎖：五分鐘內問過就直接開、不再問；過了先等答案（上次選的可能在別台換過）', () async {
      server.seed(_a, chatted: true);
      final guide = open();
      await pumpEventQueue();
      now = now.add(const Duration(minutes: 4));
      expect(guide.readyForNewConversation(), isTrue);
      await pumpEventQueue();
      expect(server.requests, ['sync']);

      now = now.add(const Duration(minutes: 1));
      expect(guide.readyForNewConversation(), isFalse);
    });

    test('已經解鎖：連不上也照上次記著的開', () async {
      server.seed(
        _a,
        chatted: true,
        lastDifficulty: PracticeDifficultyPreference.easy,
      );
      open();
      await pumpEventQueue();

      server.offline = true;
      final account = await open().prepareNewConversation();
      final progress = (account as PracticeGuideAccountReady).progress;
      expect(progress.hasSuccessfulChat, isTrue);
      expect(progress.lastDifficulty, PracticeDifficultyPreference.easy);
    });

    testWidgets('已經解鎖、伺服器一直不回：最多等三秒就照上次記著的開', (tester) async {
      server.seed(_a, chatted: true);
      open();
      await tester.pump();

      server.hold = (_) => Completer<void>().future;
      PracticeGuideAccount? account;
      unawaited(
        open().prepareNewConversation().then((value) => account = value),
      );
      await tester.pump(const Duration(milliseconds: 2900));
      expect(account, isNull);
      await tester.pump(const Duration(milliseconds: 200));
      expect(account, isA<PracticeGuideAccountReady>());
    });

    test('版本比手上舊的回應不收', () async {
      final device = _LateSync(server.deviceOf(_a));
      final guide = PracticeGuideNotifier(
        ownerId: _a,
        repository: device,
        store: store,
        isCurrent: () => current,
      );
      addTearDown(guide.dispose);
      await pumpEventQueue();

      // 這一次同步的回應先拿好、卡在路上；期間推進了一步，回來的版本比較新。
      final late = device.late = Completer<void>();
      unawaited(guide.sync());
      await pumpEventQueue();
      guide.advanceSetup(PracticeGuideSetupStep.start);
      await pumpEventQueue();
      expect(guide.state.progress!.revision, 2);

      late.complete();
      await pumpEventQueue();
      expect(guide.state.progress!.revision, 2);
    });
  });

  group('伺服器沒有這個功能', () {
    setUp(() => server.supported = false);

    test('問到就照沒有引導時的樣子，剛問過就不再問', () async {
      final guide = open();
      await pumpEventQueue();
      expect(guide.state.account, isA<PracticeGuideAccountUnsupported>());
      expect(
        await guide.prepareNewConversation(),
        isA<PracticeGuideAccountUnsupported>(),
      );
      guide.refresh();
      guide.confirmTurn(_turn(1));
      guide.setupChosen(mode: PracticeLearningMode.standard);
      await pumpEventQueue();
      expect(server.requests, ['sync']);
      expect(guide.state.turnCue, isNull);
    });

    /// 這個帳號聊成功過的，隔五分鐘再問；還沒的隔一分鐘：第一局只有一次。
    const waits = {
      '聊成功過': kPracticeGuideFreshFor,
      '還沒聊成功過': kPracticeGuideFreshForLocked,
    };
    for (final MapEntry(key: name, value: wait) in waits.entries) {
      Future<PracticeGuideNotifier> opened() async {
        if (wait == kPracticeGuideFreshFor) {
          await store.save(const PracticeGuideRecord(
            ownerId: _a,
            hasSuccessfulChat: true,
          ));
        }
        final guide = open();
        await pumpEventQueue();
        return guide;
      }

      test(
          '$name、過了 ${wait.inMinutes} 分鐘再問卻一直問不到：沒問到也算問過，這段時間內最多一次'
          '（#271 主審第 1 輪 P2-2）', () async {
        final guide = await opened();
        server
          ..offline = true
          ..requests.clear();
        for (var round = 1; round <= 2; round++) {
          now = now.add(wait);
          // 點卡、進對話框、送第一則，再連開四段。
          for (var i = 0; i < 6; i++) {
            expect(guide.readyForNewConversation(), isTrue);
            await pumpEventQueue();
            guide.refresh();
            await pumpEventQueue();
          }
          expect(server.requests, List.filled(round, 'sync'));
        }
        expect(guide.state.account, isA<PracticeGuideAccountUnsupported>());
      });

      test('$name、App 一直開著：${wait.inMinutes} 分鐘內不再問；過了用到就在背景問，伺服器這時打開了就拿得到',
          () async {
        final guide = await opened();
        now = now.add(wait - const Duration(seconds: 1));
        guide.refresh();
        expect(guide.readyForNewConversation(), isTrue);
        await pumpEventQueue();
        expect(server.requests, ['sync']);

        now = now.add(const Duration(seconds: 1));
        guide.refresh();
        await pumpEventQueue();
        expect(server.requests, ['sync', 'sync'], reason: '還是沒有，再等');
        expect(guide.state.account, isA<PracticeGuideAccountUnsupported>());
        guide.refresh();
        await pumpEventQueue();
        expect(server.requests, ['sync', 'sync']);

        server.supported = true;
        now = now.add(wait);
        expect(guide.readyForNewConversation(), isTrue, reason: '一樣不用等');
        await pumpEventQueue();
        expect(guide.state.progress!.cohort, PracticeGuideCohort.newcomer);
      });
    }

    test('開過、解鎖了，後來關掉：也算聊成功過，隔五分鐘才再問', () async {
      server
        ..supported = true
        ..seed(_a, chatted: true);
      open();
      await pumpEventQueue();
      server
        ..supported = false
        ..requests.clear();
      final guide = open();
      await pumpEventQueue();
      now = now.add(const Duration(minutes: 4));
      guide.refresh();
      await pumpEventQueue();
      expect(server.requests, ['sync']);
    });

    test('下次開 App 連不上：一樣不等；回到前景再問', () async {
      open();
      await pumpEventQueue();

      server.offline = true;
      final guide = open();
      expect(guide.state.account, isA<PracticeGuideAccountUnsupported>());
      expect(guide.readyForNewConversation(), isTrue);
      await pumpEventQueue();

      server
        ..offline = false
        ..supported = true;
      guide.refresh();
      await pumpEventQueue();
      expect(guide.state.account, isA<PracticeGuideAccountReady>());
    });

    test('後來開了：問到就用新的', () async {
      open();
      await pumpEventQueue();
      server.supported = true;
      final guide = open();
      await pumpEventQueue();
      expect(guide.state.account, isA<PracticeGuideAccountReady>());
    });

    test('開過又關掉：問到之後記著的進度就不算、不補送，重開 App 也不等、不講解；再開又接得回來', () async {
      server.supported = true;
      final guide = open();
      await pumpEventQueue();
      server.supported = false;
      await guide.sync();
      expect(guide.state.account, isA<PracticeGuideAccountUnsupported>());
      guide.advanceSetup(PracticeGuideSetupStep.start);
      await pumpEventQueue();
      expect(server.requests, ['sync', 'sync']);

      server.offline = true;
      final reopened = open();
      expect(reopened.state.account, isA<PracticeGuideAccountUnsupported>());
      expect(reopened.readyForNewConversation(), isTrue);
      reopened.confirmTurn(_turn(1));
      expect(reopened.state.turnCue, isNull);

      server
        ..offline = false
        ..supported = true;
      await reopened.sync();
      expect(reopened.state.progress!.hasSuccessfulChat, isTrue);
    });
  });

  group('資料卡走到哪一步', () {
    test('先在這台往前走，再告訴伺服器；不倒退', () async {
      final guide = open();
      await pumpEventQueue();
      guide.advanceSetup(PracticeGuideSetupStep.start);
      expect(guide.state.progress!.setupStep, PracticeGuideSetupStep.start);
      await pumpEventQueue();
      expect(server.row(_a)!.setupStep, PracticeGuideSetupStep.start);

      guide
        ..advanceSetup(PracticeGuideSetupStep.done)
        ..advanceSetup(PracticeGuideSetupStep.start);
      await pumpEventQueue();
      expect(guide.state.progress!.setupStep, PracticeGuideSetupStep.done);
      expect(server.row(_a)!.setupStep, PracticeGuideSetupStep.done);
    });

    test('連不上：下次開 App 接著同一步，問到伺服器後補送', () async {
      final guide = open();
      await pumpEventQueue();
      server.offline = true;
      guide.advanceSetup(PracticeGuideSetupStep.start);
      await pumpEventQueue();
      expect(server.row(_a)!.setupStep, PracticeGuideSetupStep.setup);

      server.offline = false;
      final reopened = open();
      await pumpEventQueue();
      expect(reopened.state.progress!.setupStep, PracticeGuideSetupStep.start);
      expect(server.row(_a)!.setupStep, PracticeGuideSetupStep.start);
    });
  });

  group('確認的回覆', () {
    test('首則：用之前的進度決定講解溫度計，同時已經解鎖；同一則只算一次', () async {
      final guide = open();
      await pumpEventQueue();
      final cues = <PracticeGuideTurnCue?>[];
      guide.addListener((state) {
        if (cues.isEmpty || !identical(cues.last, state.turnCue)) {
          cues.add(state.turnCue);
        }
      });

      server.chatted.add(_a);
      guide.confirmTurn(_turn(1));
      expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);
      expect(guide.state.progress!.hasSuccessfulChat, isTrue);

      guide.confirmTurn(_turn(1));
      await pumpEventQueue();
      expect(cues, hasLength(2)); // 一開始的 null 與第 17 幕
      expect(server.row(_a)!.hasSuccessfulChat, isTrue);
      expect(server.row(_a)!.cohort, PracticeGuideCohort.newcomer);
    });

    test('回覆還在路上、同步先知道成功了：照樣是第一次，第 17 幕不漏', () async {
      final guide = open();
      await pumpEventQueue();
      guide.chatSent();
      server.chatted.add(_a);
      await guide.sync();
      expect(guide.state.progress!.hasSuccessfulChat, isTrue);

      guide.confirmTurn(_turn(1));
      expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);
    });

    test('送出前別台就成功過了：不是第一次，不講第 17 幕', () async {
      final guide = open();
      await pumpEventQueue();
      server.chatted.add(_a);
      await guide.sync();
      guide
        ..chatSent()
        ..confirmTurn(_turn(1));
      expect(guide.state.turnCue, isNull);
    });

    test('解鎖不靠伺服器的回應：同步失敗，下一段照樣能自選', () async {
      final guide = open();
      await pumpEventQueue();
      server.offline = true;
      guide.confirmTurn(_turn(1));
      await pumpEventQueue();
      final account =
          await guide.prepareNewConversation() as PracticeGuideAccountReady;
      expect(account.progress.hasSuccessfulChat, isTrue);
    });

    test('這次還沒問到伺服器：用上次記著的判斷首則', () async {
      open();
      await pumpEventQueue();
      server.offline = true;
      final guide = open();
      await pumpEventQueue();
      expect(guide.state.progress, isNull);
      guide.confirmTurn(_turn(1));
      expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);
    });

    group('收到回覆時還不知道帳號進度', () {
      setUp(() => server.offline = true);

      /// 送出第 [turn] 句：伺服器先替這個帳號建好那一列再入帳，她回了。
      void reply(PracticeGuideNotifier guide, int turn) {
        server.ensureRow(_a);
        guide.chatSent();
        server.chatted.add(_a);
        guide.confirmTurn(_turn(turn));
      }

      test('首則：馬上再問一次，問到了補講溫度計；只補一次', () async {
        final guide = open();
        await pumpEventQueue();
        server
          ..offline = false
          ..requests.clear();
        reply(guide, 1);
        expect(server.requests, ['sync']);
        expect(guide.state.turnCue, isNull);
        await pumpEventQueue();
        final cue = guide.state.turnCue!;
        expect(cue.cue, PracticeGuideCue.temperature);
        expect(cue.turn.sessionId, 's1');
        expect(server.row(_a)!.cohort, PracticeGuideCohort.newcomer);

        await guide.sync();
        expect(guide.state.turnCue, same(cue));
      });

      test('伺服器說過沒有這個功能、兩分鐘後才打開：首則一樣馬上問，問到了補講', () async {
        server
          ..offline = false
          ..supported = false;
        final guide = open();
        await pumpEventQueue();
        server
          ..supported = true
          ..requests.clear();
        now = now.add(const Duration(minutes: 2));
        reply(guide, 1);
        await pumpEventQueue();
        expect(server.requests.first, 'sync');
        expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);
      });

      test('那一次也沒問到、之後才問到：照樣補；已經聊到下一句就不補', () async {
        final guide = open();
        await pumpEventQueue();
        reply(guide, 1);
        await pumpEventQueue();
        server.offline = false;
        await guide.sync();
        expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);

        server
          ..offline = true
          ..supported = true;
        final later = open(on: InMemoryPracticeGuideStore(), owner: 'user-b');
        await pumpEventQueue();
        server
          ..ensureRow('user-b')
          ..chatted.add('user-b');
        later
          ..chatSent()
          ..confirmTurn(_turn(1));
        await pumpEventQueue();
        later
          ..chatSent()
          ..confirmTurn(_turn(2));
        server.offline = false;
        await later.sync();
        expect(later.state.turnCue, isNull);
      });

      test('第 5 回合：問到了補提醒提示', () async {
        final guide = open();
        await pumpEventQueue();
        reply(guide, 5);
        server.offline = false;
        await guide.sync();
        expect(guide.state.turnCue!.cue, PracticeGuideCue.hint);
      });

      test('這台之前就聊成功過、舊戶、伺服器沒有這個功能：都不補', () async {
        await store.save(const PracticeGuideRecord(
          ownerId: _a,
          hasSuccessfulChat: true,
        ));
        final again = open();
        await pumpEventQueue();
        server.requests.clear();
        reply(again, 1);
        await pumpEventQueue();
        expect(server.requests, isEmpty, reason: '不是第一次成功，不多問');
        server.offline = false;
        await again.sync();
        expect(again.state.turnCue, isNull);

        server.seedLegacy('old');
        server.offline = true;
        final old = open(on: InMemoryPracticeGuideStore(), owner: 'old');
        await pumpEventQueue();
        old
          ..chatSent()
          ..confirmTurn(_turn(1));
        await pumpEventQueue();
        server.offline = false;
        await old.sync();
        expect(old.state.turnCue, isNull);

        server.offline = true;
        final off = open(on: InMemoryPracticeGuideStore(), owner: 'off');
        await pumpEventQueue();
        off
          ..chatSent()
          ..confirmTurn(_turn(1));
        await pumpEventQueue();
        server
          ..offline = false
          ..supported = false;
        await off.sync();
        server.supported = true;
        await off.sync();
        expect(off.state.turnCue, isNull);
      });

      test('送出時還不知道、她回之前才問到而且已經算成功：照樣是第一次', () async {
        final guide = open();
        await pumpEventQueue();
        server.ensureRow(_a);
        guide.chatSent();
        server
          ..chatted.add(_a)
          ..offline = false;
        await guide.sync();
        expect(guide.state.progress!.hasSuccessfulChat, isTrue);
        guide.confirmTurn(_turn(1));
        expect(guide.state.turnCue!.cue, PracticeGuideCue.temperature);
      });
    });

    test('同一段第 5 回合：沒用過 Hint 才提醒', () async {
      final guide = open();
      await pumpEventQueue();
      guide.confirmTurn(_turn(5));
      expect(guide.state.turnCue!.cue, PracticeGuideCue.hint);

      final used = open(on: InMemoryPracticeGuideStore());
      await pumpEventQueue();
      used
        ..hintDelivered()
        ..confirmTurn(_turn(5));
      expect(used.state.turnCue, isNull);
    });
  });

  group('上次主動選的', () {
    setUp(() => server.seed(_a, chatted: true));

    test('只記換的那一欄，馬上用得到', () async {
      final guide = open();
      await pumpEventQueue();
      guide.setupChosen(difficulty: PracticeDifficultyPreference.easy);
      expect(guide.state.progress!.lastDifficulty,
          PracticeDifficultyPreference.easy);
      expect(guide.state.progress!.lastMode, isNull);
      await pumpEventQueue();
      expect(server.row(_a)!.lastDifficulty, PracticeDifficultyPreference.easy);
      expect(server.row(_a)!.lastMode, isNull);
      expect(server.requests.last, 'preference easy');
    });

    test('兩台各改一欄：衝突後重送，都留下來', () async {
      final phone = open();
      final tablet = open(on: InMemoryPracticeGuideStore());
      await pumpEventQueue();
      phone.setupChosen(difficulty: PracticeDifficultyPreference.random);
      await pumpEventQueue();
      tablet.setupChosen(mode: PracticeLearningMode.standard);
      await pumpEventQueue();
      expect(
          server.row(_a)!.lastDifficulty, PracticeDifficultyPreference.random);
      expect(server.row(_a)!.lastMode, PracticeLearningMode.standard);
      expect(tablet.state.progress, server.row(_a));
    });

    test('連按好幾次：最後一次算數', () async {
      final guide = open();
      await pumpEventQueue();
      guide
        ..setupChosen(difficulty: PracticeDifficultyPreference.easy)
        ..setupChosen(difficulty: PracticeDifficultyPreference.challenge)
        ..setupChosen(difficulty: PracticeDifficultyPreference.random);
      await pumpEventQueue();
      expect(
          server.row(_a)!.lastDifficulty, PracticeDifficultyPreference.random);
      expect(guide.state.progress, server.row(_a));
    });

    test('當下沒送成：別台沒動過這一欄，下次問到時補上', () async {
      final guide = open();
      await pumpEventQueue();
      server.offline = true;
      guide.setupChosen(mode: PracticeLearningMode.standard);
      await pumpEventQueue();

      server.offline = false;
      final reopened = open();
      await pumpEventQueue();
      expect(server.row(_a)!.lastMode, PracticeLearningMode.standard);
      expect(reopened.state.progress, server.row(_a));
    });

    test('當下沒送成、別台後來又改過同一欄：以別台的為準', () async {
      final guide = open();
      final tablet = open(on: InMemoryPracticeGuideStore());
      await pumpEventQueue();
      server.offline = true;
      guide.setupChosen(mode: PracticeLearningMode.standard);
      await pumpEventQueue();

      server.offline = false;
      tablet.setupChosen(mode: PracticeLearningMode.game);
      await pumpEventQueue();
      await guide.sync();
      await pumpEventQueue();
      expect(server.row(_a)!.lastMode, PracticeLearningMode.game);
      expect(guide.state.progress!.lastMode, PracticeLearningMode.game);
    });

    test('前一筆還在路上又改、然後斷線：之後補的是後來那一筆', () async {
      final guide = open();
      await pumpEventQueue();
      final hold = Completer<void>();
      server.hold = (request) =>
          request == 'preference easy' ? hold.future : Future.value();
      guide.setupChosen(difficulty: PracticeDifficultyPreference.easy);
      await pumpEventQueue();
      guide.setupChosen(difficulty: PracticeDifficultyPreference.challenge);
      server.hold = (request) async {
        if (request == 'preference challenge') server.offline = true;
      };
      hold.complete();
      await pumpEventQueue();
      expect(server.row(_a)!.lastDifficulty, PracticeDifficultyPreference.easy);

      server
        ..hold = null
        ..offline = false;
      await guide.sync();
      await pumpEventQueue();
      expect(server.row(_a)!.lastDifficulty,
          PracticeDifficultyPreference.challenge);
    });
  });

  group('三個提醒的顯示權', () {
    test('兩台同時要：只有一台拿得到；顯示後確認，另一台之後看到已看過', () async {
      final phone = open();
      final tablet = open(on: InMemoryPracticeGuideStore());
      await pumpEventQueue();
      final claims = await Future.wait([
        phone.claimCue(PracticeGuideCue.temperature, requestId: 'p'),
        tablet.claimCue(PracticeGuideCue.temperature, requestId: 't'),
      ]);
      expect(claims.where((claim) => claim.token != null), hasLength(1));

      phone.cueShown(PracticeGuideCue.temperature, claims.first.token!);
      await pumpEventQueue();
      await tablet.sync();
      expect(tablet.state.progress!.temperatureSeen, isTrue);
    });

    test('確認沒送成：這台已經記得看過，重開 App 用同一個 token 補', () async {
      final guide = open();
      await pumpEventQueue();
      final claim =
          await guide.claimCue(PracticeGuideCue.avatar, requestId: 'r');
      server.offline = true;
      guide.cueShown(PracticeGuideCue.avatar, claim.token!);
      await pumpEventQueue();
      expect(guide.state.progress!.avatarSeen, isTrue);
      expect(server.row(_a)!.avatarSeen, isFalse);

      server.offline = false;
      open();
      await pumpEventQueue();
      expect(server.row(_a)!.avatarSeen, isTrue);
      expect(
        server.requests.where((request) => request == 'ack avatar'),
        hasLength(2),
      );
      await pumpEventQueue();
      open();
      await pumpEventQueue();
      expect(
        server.requests.where((request) => request == 'ack avatar'),
        hasLength(2),
      );
    });

    test('連不上：可以再要；伺服器說不行：不再要', () async {
      final guide = open();
      await pumpEventQueue();
      server.offline = true;
      expect(
        await guide.claimCue(PracticeGuideCue.hint, requestId: 'r'),
        (token: null, unreachable: true),
      );
      server.offline = false;
      server.hinted.add(_a);
      expect(
        await guide.claimCue(PracticeGuideCue.hint, requestId: 'r'),
        (token: null, unreachable: false),
      );
      expect(guide.state.progress!.hasUsedHint, isTrue);
    });
  });

  test('換過帳號、清過資料之後：還在路上的結果不寫進手機，也不再送', () async {
    server.rememberedOn(store, _a);
    final saved = store.load(_a);
    final hold = Completer<void>();
    server.hold = (_) => hold.future;
    final guide = open();
    current = false;
    hold.complete();
    await pumpEventQueue();
    expect(guide.state.account, isA<PracticeGuideAccountUnknown>());
    expect(store.load(_a), same(saved));

    guide
      ..advanceSetup(PracticeGuideSetupStep.done)
      ..confirmTurn(_turn(1))
      ..hintDelivered()
      ..cueShown(PracticeGuideCue.avatar, 'token')
      ..setupChosen(mode: PracticeLearningMode.game);
    await guide.releaseCue(PracticeGuideCue.avatar, 'token');
    expect(
      await guide.claimCue(PracticeGuideCue.avatar, requestId: 'r'),
      (token: null, unreachable: false),
    );
    expect(
      await guide.prepareNewConversation(),
      isA<PracticeGuideAccountUnknown>(),
    );
    expect(store.load(_a), same(saved));
    expect(server.requests, ['sync']);
  });

  test('換過帳號之後，還在路上的那一次才失敗：進度不動', () async {
    server.rememberedOn(store, _a);
    final hold = Completer<void>();
    server.hold = (_) => hold.future;
    final guide = open();
    current = false;
    server.offline = true;
    hold.complete();
    await pumpEventQueue();
    expect(guide.state.account, isA<PracticeGuideAccountUnknown>());
  });

  test('已經解鎖的人等進度時換了帳號：不拿他的來開局', () async {
    server
      ..seed(_a, chatted: true)
      ..rememberedOn(store, _a);
    final hold = Completer<void>();
    server.hold = (_) => hold.future;
    final account = open().prepareNewConversation();
    current = false;
    hold.complete();
    expect(await account, isA<PracticeGuideAccountUnknown>());
  });

  group('一頁上的提醒', () {
    late PracticeGuideNotifier guide;
    late PracticeGuideCueSession cues;
    late int notified;

    Future<void> openPage() async {
      guide = open();
      await pumpEventQueue();
      notified = 0;
      cues = PracticeGuideCueSession(() => guide)
        ..addListener(() => notified++);
      server.requests.clear();
    }

    test('要到顯示權才出現；真的出現了才算看過；收起來就沒了', () async {
      await openPage();
      cues.offer(PracticeGuideCue.temperature);
      expect(cues.visible, isNull);
      expect(server.requests, isEmpty);

      cues.update(PracticeCueFit.show);
      cues.update(PracticeCueFit.show);
      await pumpEventQueue();
      expect(cues.visible, PracticeGuideCue.temperature);
      expect(notified, 1);
      expect(server.requests, ['claim temperature']);

      cues
        ..reportShown()
        ..reportShown()
        ..dismiss();
      await pumpEventQueue();
      expect(cues.visible, isNull);
      expect(server.requests, ['claim temperature', 'ack temperature']);
      cues.dispose();
    });

    test('別台正在顯示、已經看過：不出現', () async {
      await openPage();
      final other = open(on: InMemoryPracticeGuideStore());
      await other.claimCue(PracticeGuideCue.avatar, requestId: 'other');
      cues
        ..offer(PracticeGuideCue.avatar)
        ..update(PracticeCueFit.show);
      await pumpEventQueue();
      expect(cues.current, isNull);
      expect(notified, 0);
      expect(guide.state.progress!.avatarSeen, isFalse);
      cues.dispose();
    });

    test('等顯示權時被擋住：先不出現，看得到了再出現，中間沒有還回去', () async {
      await openPage();
      cues
        ..offer(PracticeGuideCue.hint)
        ..update(PracticeCueFit.show)
        ..update(PracticeCueFit.wait);
      await pumpEventQueue();
      expect(cues.visible, isNull);
      expect(cues.current, PracticeGuideCue.hint);

      cues.update(PracticeCueFit.show);
      await pumpEventQueue();
      expect(cues.visible, PracticeGuideCue.hint);
      expect(server.requests, ['claim hint', 'claim hint']);
      cues.dispose();
    });

    test('等顯示權時已經不適用：還回去，別台可以用，也不算看過', () async {
      await openPage();
      cues
        ..offer(PracticeGuideCue.hint)
        ..update(PracticeCueFit.show)
        ..update(PracticeCueFit.drop);
      await pumpEventQueue();
      expect(cues.current, isNull);
      expect(server.requests, ['claim hint', 'release hint']);
      expect(server.row(_a)!.hintSeen, isFalse);

      final other = open(on: InMemoryPracticeGuideStore());
      final claim =
          await other.claimCue(PracticeGuideCue.hint, requestId: 'other');
      expect(claim.token, isNotNull);
      cues.dispose();
    });

    test('拿到顯示權、還沒畫出來頁面就收掉：還回去', () async {
      await openPage();
      cues
        ..offer(PracticeGuideCue.avatar)
        ..update(PracticeCueFit.show);
      await pumpEventQueue();
      cues.dispose();
      await pumpEventQueue();
      expect(server.requests, ['claim avatar', 'release avatar']);
    });

    testWidgets('連不上：隔兩秒再要，總共三次；還是不行就放棄，不算看過', (tester) async {
      guide = open();
      await tester.pump();
      cues = PracticeGuideCueSession(() => guide);
      server
        ..requests.clear()
        ..offline = true;
      cues
        ..offer(PracticeGuideCue.temperature)
        ..update(PracticeCueFit.show);
      await tester.pump();
      cues.update(PracticeCueFit.show);
      await tester.pump(const Duration(milliseconds: 1900));
      expect(server.requests, ['claim temperature']);
      for (var second = 0; second < 10; second++) {
        await tester.pump(const Duration(seconds: 1));
      }
      expect(server.requests, List.filled(3, 'claim temperature'));
      expect(cues.current, isNull);
      expect(guide.state.progress!.temperatureSeen, isFalse);
      cues.dispose();
    });

    testWidgets('連不上之後恢復：再要一次就出現', (tester) async {
      guide = open();
      await tester.pump();
      cues = PracticeGuideCueSession(() => guide);
      server.offline = true;
      cues
        ..offer(PracticeGuideCue.temperature)
        ..update(PracticeCueFit.show);
      await tester.pump();
      server.offline = false;
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(cues.visible, PracticeGuideCue.temperature);
      cues.dispose();
    });
  });

  group('practiceGuideProvider', () {
    test('沒有資料主人（沒掛關卡的環境）：照沒有這個功能，不連線', () async {
      final container = ProviderContainer(overrides: server.overrides());
      addTearDown(container.dispose);
      expect(
        container.read(practiceGuideProvider).account,
        isA<PracticeGuideAccountUnsupported>(),
      );
      await pumpEventQueue();
      expect(server.requests, isEmpty);
    });

    test('換帳號就整個重建：上一個帳號晚到的結果不算，新帳號問自己的', () async {
      final gate = FakePracticeDataGate(owner: _a);
      addTearDown(gate.close);
      String? user = _a;
      final container = ProviderContainer(overrides: [
        practiceDataGateProvider.overrideWithValue(gate),
        practiceSessionCredentialsProvider.overrideWithValue(
          () => PracticeSessionCredentials(userId: user!, accessToken: 't'),
        ),
        ...server.overrides(store: store),
      ]);
      addTearDown(container.dispose);
      server.seedLegacy('user-b');

      final hold = Completer<void>();
      server.hold = (_) => hold.future;
      container.listen(practiceGuideProvider, (_, __) {});
      await pumpEventQueue();

      gate.set(PracticeDataStatus.syncing);
      await pumpEventQueue();
      expect(
        container.read(practiceGuideProvider).account,
        isA<PracticeGuideAccountUnknown>(),
      );
      user = 'user-b';
      gate.set(PracticeDataStatus.ready, owner: 'user-b');
      await pumpEventQueue();
      hold.complete();
      await pumpEventQueue();

      expect(
        container.read(practiceGuideProvider).progress!.cohort,
        PracticeGuideCohort.legacy,
      );
      expect(store.load(_a), isNull);
      expect(store.load('user-b'), isNotNull);
    });
  });
}

/// 同步的回應拿好之後，可以卡在路上晚一點才到（[late]）。
class _LateSync implements PracticeGuideRepository {
  _LateSync(this._inner);

  final PracticeGuideRepository _inner;
  Completer<void>? late;

  @override
  Future<PracticeGuideReply> sync() async {
    final reply = await _inner.sync();
    await late?.future;
    return reply;
  }

  @override
  Future<PracticeGuideReply> advance(PracticeGuideSetupStep step) =>
      _inner.advance(step);

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError();
}
