// 聊天控制器建立之後，練習室資料關卡換過狀態（換帳號、開始整理、清不掉），或練習室資料清過（世代變了），這個
// 控制器就過期（#174；#176 主審第 1 輪 P1-1）：剛清掉的場次不會被寫回去、讓下一個帳號在「最近練習」看到，也讀不到
// 清理中或上一個帳號的資料（讀回空的）。提示、套用過的提示、拆解卡的待重送紀錄「存不進去」要讓呼叫端看得到（丟
// 例外），才不會在換帳號後送出要扣額的請求。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/analysis_history/domain/entities/analysis_history_event.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_local_data_fence.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_first_send_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';

import '../../../../../helpers/memory_analysis_history_repository.dart';

/// 練習紀錄有變動就送一次（報告頁聽它重讀）。
class _WatchableHistory extends MemoryAnalysisHistoryRepository {
  final changes = StreamController<void>.broadcast();

  @override
  Stream<void> watchChanges() => changes.stream;
}

PracticeDrawDraft _draft(String sessionId) => PracticeDrawDraft(
      sessionId: sessionId,
      visiblePracticeThreadId: sessionId,
      roundIndex: 1,
      profileId: 'practice_girl_005',
      personaId: 'persona',
      difficulty: 'normal',
      difficultyPreference: PracticeDifficultyPreference.normal,
      freeAllowance: 1,
      freeUsed: 1,
      freeRemaining: 0,
      extraCostMessages: 0,
      nextResetAt: DateTime.utc(2999),
      createdAt: DateTime.utc(2026, 12, 9),
    );

PracticeSession _session(String id) => PracticeSession(
      id: id,
      createdAt: DateTime.utc(2026, 12, 9, 10),
      aiReplyCount: 1,
      messages: const [
        PracticeMessage(role: 'user', text: '嗨'),
        PracticeMessage(role: 'ai', text: '嗯？'),
      ],
    );

const _readyA = PracticeDataAccess(
  status: PracticeDataStatus.ready,
  generation: 3,
  ownerId: 'user-a',
);

void main() {
  var epoch = 0;
  var access = _readyA;
  late PracticeLocalDataFence fence;

  PracticeLocalDataFence newFence() => PracticeLocalDataFence(
        currentEpoch: () => epoch,
        currentAccess: () => access,
      );

  setUp(() {
    epoch = 0;
    access = _readyA;
    fence = newFence();
  });

  test('建立時記下世代：世代沒變就不算清過，變了（往前一次就算）就算清過', () {
    expect(fence.isStale, isFalse);
    expect(fence.createdUnder, _readyA);
    epoch++;
    expect(fence.isStale, isTrue);
    // 建立在清理之後的新控制器：照常讀寫。
    expect(newFence().isStale, isFalse);
  });

  test('關卡換過狀態就過期：開始整理、清不掉、換人、沒有人登入，回到放行也一樣', () {
    for (final status in [
      PracticeDataStatus.syncing,
      PracticeDataStatus.failed,
      PracticeDataStatus.signedOut,
    ]) {
      access = PracticeDataAccess(status: status, generation: 4);
      expect(fence.isStale, isTrue, reason: '$status');
    }
    // 整理好了、又放行同一個人：世代換過，舊控制器還是過期（期間可能清過、換過人）。
    access = const PracticeDataAccess(
      status: PracticeDataStatus.ready,
      generation: 5,
      ownerId: 'user-a',
    );
    expect(fence.isStale, isTrue);
    // 新的控制器建立在放行之後：照常。
    expect(newFence().isStale, isFalse);
  });

  test('建立時關卡就沒放行（整理中、清不掉）：一開始就過期，之後放行了也不會變回可以讀寫', () {
    access = const PracticeDataAccess(
      status: PracticeDataStatus.syncing,
      generation: 4,
    );
    final locked = newFence();
    expect(locked.isStale, isTrue);
    access = const PracticeDataAccess(
      status: PracticeDataStatus.failed,
      generation: 4,
    );
    expect(newFence().isStale, isTrue);
    access = const PracticeDataAccess(
      status: PracticeDataStatus.ready,
      generation: 4,
      ownerId: 'user-b',
    );
    expect(locked.isStale, isTrue);
  });

  group('場次', () {
    late Box<PracticeSession> box;
    late PracticeSessionRepository inner;
    late FencedPracticeSessionRepository repo;

    setUp(() async {
      Hive.init('./.dart_tool/test_hive_practice_fence');
      if (!Hive.isAdapterRegistered(22)) {
        Hive.registerAdapter(PracticeMessageAdapter());
      }
      if (!Hive.isAdapterRegistered(23)) {
        Hive.registerAdapter(PracticeSessionAdapter());
      }
      final ts = DateTime.now().microsecondsSinceEpoch;
      box = await Hive.openBox<PracticeSession>('practice_fence_$ts');
      inner = PracticeSessionRepository(box);
      repo = FencedPracticeSessionRepository(inner, () => fence.isStale);
    });

    tearDown(() async {
      await box.deleteFromDisk();
    });

    test('清過之前照常讀寫、刪；清過之後讀回空的，寫入、刪除都略過', () async {
      await repo.save(_session('a-1'));
      await repo.save(_session('a-2'));
      expect(inner.getById('a-1'), isNotNull);
      await repo.delete('a-2');
      expect(inner.getById('a-2'), isNull);
      await repo.save(_session('a-3'));
      await repo.deleteVisibleThread('a-3');
      expect(inner.getById('a-3'), isNull);
      expect(inner.getById('a-1'), isNotNull);

      epoch++; // 登出清理開始
      await box.clear();

      // 舊控制器的對話晚回來：不寫回去。
      await repo.save(_session('a-1'));
      expect(box.isEmpty, isTrue);
      expect(repo.recentSessions(), isEmpty);

      // 新帳號（新的控制器）寫的，舊控制器讀不到、也刪不掉。
      await inner.save(_session('b-1'));
      await repo.delete('b-1');
      await repo.deleteVisibleThread('b-1');
      expect(inner.getById('b-1'), isNotNull);
      expect(repo.getById('b-1'), isNull);
      expect(repo.recentSessions(), isEmpty);
    });

    test('換帳號清理還沒開始（關卡剛切到整理中）：手機上還留著的場次也讀不到', () async {
      await inner.save(_session('a-1'));
      expect(repo.getById('a-1')?.id, 'a-1');
      expect(repo.recentSessions().map((s) => s.id), ['a-1']);

      access = const PracticeDataAccess(
        status: PracticeDataStatus.syncing,
        generation: 4,
      );
      expect(inner.getById('a-1'), isNotNull, reason: '還沒清');
      expect(repo.getById('a-1'), isNull);
      expect(repo.recentSessions(), isEmpty);
    });
  });

  test('翻牌草稿：清過之後讀回空的，寫入、清除都略過', () async {
    final inner = InMemoryPracticeDrawDraftStore();
    final store = FencedPracticeDrawDraftStore(inner, fence);
    await store.save(_draft('a'));
    expect(inner.load()?.sessionId, 'a');
    expect(store.load()?.sessionId, 'a');

    epoch++;
    await store.save(_draft('stale'));
    expect(inner.load()?.sessionId, 'a');
    await store.clear();
    expect(inner.load()?.sessionId, 'a');
    expect(store.load(), isNull);
  });

  test('提示的待重送紀錄：清過之後要寫就丟例外（控制器據此不送出），清除略過，讀回空的', () async {
    final inner = InMemoryPracticePendingHintStore();
    final store = FencedPracticePendingHintStore(inner, fence);
    const a = PracticePendingHint(
      sessionId: 's',
      aiCount: 1,
      requestId: 'a',
      ownerRecorded: true,
      ownerId: 'user-a',
      writeToken: 'tok-a',
    );
    await store.save(a);
    expect(
      inner.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-a')?.requestId,
      'a',
    );
    // 帳號、場次、回合原樣交給裡面那一層。
    expect(
      store.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-a')?.requestId,
      'a',
    );
    expect(
        store.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-b'), isNull);

    epoch++;
    await expectLater(
      store.save(
        const PracticePendingHint(sessionId: 's', aiCount: 2, requestId: 'b'),
      ),
      throwsA(isA<PracticeLocalDataClearedException>()),
    );
    expect(inner.loadFor(sessionId: 's', aiCount: 2, ownerId: null), isNull);

    await store.clearFor(
      sessionId: 's',
      aiCount: 1,
      ownerId: 'user-a',
      requestId: 'a',
      writeToken: 'tok-a',
    );
    await store.clear();
    expect(
      inner.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-a')?.requestId,
      'a',
    );
    expect(inner.load()?.requestId, 'a');
    expect(
        store.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-a'), isNull);
    expect(store.load(), isNull);
  });

  test('提示的待重送紀錄：沒過期時清除帶著帳號與憑證交給裡面那一層', () async {
    final inner = InMemoryPracticePendingHintStore();
    final store = FencedPracticePendingHintStore(inner, fence);
    const a = PracticePendingHint(
      sessionId: 's',
      aiCount: 1,
      requestId: 'a',
      ownerRecorded: true,
      ownerId: 'user-a',
      writeToken: 'tok-a',
    );
    await store.save(a);
    await store.clearFor(
      sessionId: 's',
      aiCount: 1,
      ownerId: 'user-a',
      requestId: 'a',
      writeToken: 'tok-other',
    );
    expect(inner.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-a'),
        isNotNull);
    await store.clearFor(
      sessionId: 's',
      aiCount: 1,
      ownerId: 'user-b',
      requestId: 'a',
      writeToken: null,
    );
    expect(inner.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-a'),
        isNotNull);
    await store.clearFor(
      sessionId: 's',
      aiCount: 1,
      ownerId: 'user-a',
      requestId: 'a',
      writeToken: 'tok-a',
    );
    expect(
        inner.loadFor(sessionId: 's', aiCount: 1, ownerId: 'user-a'), isNull);
  });

  test('翻牌的待重送紀錄：清過之後讀回空的，寫入、清除都略過', () async {
    final inner = InMemoryPracticePendingDrawStore();
    final store = FencedPracticePendingDrawStore(inner, fence);
    final a = PracticePendingDraw(
      currentProfileId: null,
      requestId: 'a',
      savedAt: DateTime.now(),
    );
    await store.save(a);
    expect(inner.load()?.requestId, 'a');

    epoch++;
    await store.save(PracticePendingDraw(
      currentProfileId: null,
      requestId: 'b',
      savedAt: DateTime.now(),
    ));
    expect(inner.load()?.requestId, 'a');
    await store.clear();
    expect(inner.load()?.requestId, 'a');
    expect(store.load(), isNull);
  });

  test('還沒收到回覆的第一則：清過之後讀回空的，寫入、清除都略過', () async {
    PracticePendingFirstSend pending(String sessionId) =>
        PracticePendingFirstSend(
          sessionId: sessionId,
          visiblePracticeThreadId: sessionId,
          profileId: 'practice_girl_005',
          difficulty: 'normal',
          difficultyPreference: PracticeDifficultyPreference.normal,
          learningModes: const [PracticeLearningMode.standard],
          firstSetupLocked: false,
        );
    final inner = InMemoryPracticePendingFirstSendStore();
    Iterable<String> kept() => inner.load().map((p) => p.sessionId);
    final store = FencedPracticePendingFirstSendStore(inner, fence);
    await store.save(pending('a'));
    await store.save(pending('b'));
    await store.clearFor('a');
    expect(store.load(), hasLength(1));
    expect(kept(), ['b']);

    epoch++;
    await store.save(pending('c'));
    await store.clearFor('b');
    expect(kept(), ['b']);
    expect(store.load(), isEmpty);
  });

  test('套用過的提示：清過之後要寫就丟例外，清除略過，讀回空的', () async {
    final inner = InMemoryPracticeAppliedHintStore();
    final store = FencedPracticeAppliedHintStore(inner, fence);
    await store.save(const PracticeAppliedHintContext(
      sessionId: 's',
      turns: [
        {'text': 'a'},
      ],
      revision: 1,
      writerId: 'w',
    ));
    expect(inner.load('s')?.revision, 1);

    epoch++;
    await expectLater(
      store.save(const PracticeAppliedHintContext(
        sessionId: 's',
        turns: [
          {'text': 'b'},
        ],
        revision: 2,
        writerId: 'w',
      )),
      throwsA(isA<PracticeLocalDataClearedException>()),
    );
    await store.clearForSession('s', writerId: 'w');
    expect(inner.load('s')?.revision, 1);
    expect(inner.load('s')?.turns, [
      {'text': 'a'},
    ]);
    expect(store.load('s'), isNull);
  });

  test('拆解卡的待重送紀錄：清過之後要寫就丟例外（API 據此不送出），清除略過，讀回空的', () async {
    final inner = InMemoryPracticePendingDebriefStore();
    final store = FencedPracticePendingDebriefStore(inner, fence);
    final digest = 'a' * 64;
    final a = PracticePendingDebrief(
      sessionId: 's',
      payloadDigest: digest,
      requestId: 'a',
    );
    await store.save(a);
    expect(
        inner.loadFor(sessionId: 's', payloadDigest: digest)?.requestId, 'a');
    expect(
        store.loadFor(sessionId: 's', payloadDigest: digest)?.requestId, 'a');
    expect(store.load()?.requestId, 'a');

    access = const PracticeDataAccess(
      status: PracticeDataStatus.ready,
      generation: 4,
      ownerId: 'user-b',
    );
    await expectLater(
      store.save(PracticePendingDebrief(
        sessionId: 's2',
        payloadDigest: digest,
        requestId: 'b',
      )),
      throwsA(isA<PracticeLocalDataClearedException>()),
    );
    expect(inner.loadFor(sessionId: 's2', payloadDigest: digest), isNull);
    await store.clearFor(a);
    await store.clear();
    expect(
        inner.loadFor(sessionId: 's', payloadDigest: digest)?.requestId, 'a');
    expect(store.loadFor(sessionId: 's', payloadDigest: digest), isNull);
    expect(store.load(), isNull);
  });

  test('練習歷史事件：清過之後寫入略過，讀取、聽變動、清除照舊', () async {
    var epoch = 0;
    final inner = _WatchableHistory();
    addTearDown(inner.changes.close);
    final history = FencedAnalysisHistoryRepository(
      inner,
      PracticeLocalDataFence(
        currentEpoch: () => epoch,
        currentAccess: () => _readyA,
      ),
    );
    AnalysisHistoryEvent event(String sessionId) =>
        AnalysisHistoryEvent.practice(
          id: AnalysisHistoryEvent.practiceEventId(sessionId),
          createdAt: DateTime.utc(2026, 12, 9, 10),
          profileId: 'practice_girl_005',
          temperatureScore: 60,
          practiceSessionId: sessionId,
        );

    await history.append(event('a-1'));
    await history.append(AnalysisHistoryEvent.analyze(
      id: 'analyze-1',
      createdAt: DateTime.utc(2026, 12, 9, 9),
      conversationId: 'conversation-1',
    ));
    expect(inner.events.map((e) => e.id), [
      AnalysisHistoryEvent.practiceEventId('a-1'),
      'analyze-1',
    ]);

    epoch++;
    await history.append(event('a-2'));
    expect(
        inner.events
            .where((e) => e.kind == AnalysisHistoryKind.practice)
            .map((e) => e.practiceSessionId),
        ['a-1'],
        reason: '清過之後不補寫練習紀錄（刪帳號剛把練習紀錄清掉，不能再留下這一筆）');
    expect(history.listRecent().map((e) => e.id), [
      AnalysisHistoryEvent.practiceEventId('a-1'),
      'analyze-1',
    ]);
    expect(
      history
          .listByKind(AnalysisHistoryKind.practice)
          .map((e) => e.practiceSessionId),
      ['a-1'],
    );
    expect(history.listByConversation('conversation-1').map((e) => e.id),
        ['analyze-1']);

    var changes = 0;
    final watching = history.watchChanges().listen((_) => changes++);
    addTearDown(watching.cancel);
    inner.changes.add(null);
    await Future<void>.delayed(Duration.zero);
    expect(changes, 1);

    await history.clearAll();
    expect(inner.events, isEmpty);
  });
}
