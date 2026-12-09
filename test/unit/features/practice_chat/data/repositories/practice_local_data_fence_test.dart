// 聊天控制器建立之後，任何一條路登出清過本機資料（世代變了），這個控制器還在路上的工作就不再寫手機（#174）：
// 剛清掉的場次不會被寫回去、讓下一個帳號在「最近練習」看到。讀取照舊；提示與套用過的提示「存不進去」要讓控制器
// 看得到（丟例外），控制器才不會在登出後送出要扣額的提示。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/analysis_history/domain/entities/analysis_history_event.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_local_data_fence.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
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

void main() {
  var epoch = 0;
  late PracticeLocalDataFence fence;

  setUp(() {
    epoch = 0;
    fence = PracticeLocalDataFence(() => epoch);
  });

  test('建立時記下世代：世代沒變就不算清過，變了（往前一次就算）就算清過', () {
    expect(fence.isStale, isFalse);
    epoch++;
    expect(fence.isStale, isTrue);
    // 建立在清理之後的新控制器：照常寫。
    expect(PracticeLocalDataFence(() => epoch).isStale, isFalse);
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

    test('清過之前照常寫、刪；清過之後寫入、刪除都略過，讀取照舊', () async {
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

      // 新帳號（新的控制器）寫的，舊控制器刪不掉。
      await inner.save(_session('b-1'));
      await repo.delete('b-1');
      await repo.deleteVisibleThread('b-1');
      expect(inner.getById('b-1'), isNotNull);
      expect(repo.getById('b-1')?.id, 'b-1');
      expect(repo.recentSessions().map((s) => s.id), ['b-1']);
    });
  });

  test('翻牌草稿：清過之後寫入、清除都略過，讀取照舊', () async {
    final inner = InMemoryPracticeDrawDraftStore();
    final store = FencedPracticeDrawDraftStore(inner, fence);
    await store.save(_draft('a'));
    expect(inner.load()?.sessionId, 'a');

    epoch++;
    await store.save(_draft('stale'));
    expect(inner.load()?.sessionId, 'a');
    await store.clear();
    expect(store.load()?.sessionId, 'a');
  });

  test('提示的待重送紀錄：清過之後要寫就丟例外（控制器據此不送出），清除略過，讀取照舊', () async {
    final inner = InMemoryPracticePendingHintStore();
    final store = FencedPracticePendingHintStore(inner, fence);
    const a = PracticePendingHint(sessionId: 's', aiCount: 1, requestId: 'a');
    await store.save(a);
    expect(inner.loadFor(sessionId: 's', aiCount: 1)?.requestId, 'a');

    epoch++;
    await expectLater(
      store.save(
        const PracticePendingHint(sessionId: 's', aiCount: 2, requestId: 'b'),
      ),
      throwsA(isA<PracticeLocalDataClearedException>()),
    );
    expect(inner.loadFor(sessionId: 's', aiCount: 2), isNull);

    await store.clearFor(sessionId: 's', aiCount: 1, requestId: 'a');
    await store.clear();
    expect(store.loadFor(sessionId: 's', aiCount: 1)?.requestId, 'a');
    expect(store.load()?.requestId, 'a');
  });

  test('翻牌的待重送紀錄：清過之後寫入、清除都略過，讀取照舊', () async {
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
    expect(store.load()?.requestId, 'a');
  });

  test('套用過的提示：清過之後要寫就丟例外，清除略過，讀取照舊', () async {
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
    expect(store.load('s')?.revision, 1);
    expect(store.load('s')?.turns, [
      {'text': 'a'},
    ]);
  });

  test('練習歷史事件：清過之後寫入略過，讀取、聽變動、清除照舊', () async {
    var epoch = 0;
    final inner = _WatchableHistory();
    addTearDown(inner.changes.close);
    final history = FencedAnalysisHistoryRepository(
      inner,
      PracticeLocalDataFence(() => epoch),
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
