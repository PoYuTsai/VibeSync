import '../../../analysis_history/domain/entities/analysis_history_event.dart';
import '../../../analysis_history/domain/repositories/analysis_history_repository.dart';
import '../../domain/entities/practice_draw_draft.dart';
import 'practice_draw_draft_store.dart';
import 'practice_pending_debrief_store.dart';
import 'practice_pending_draw_store.dart';
import 'practice_pending_hint_store.dart';

/// 練習室本機資料的「世代」（`StorageService.practiceDataEpoch`）：登出、刪帳號清練習室的本機資料時，一開始、在任何
/// await 之前就往前（#174；#176 主審第 1 輪跟其他功能的世代分開）。
///
/// 聊天控制器建立時記下當時的世代。之後世代變了，代表這個帳號的本機資料已經清掉，這個控制器還在路上的工作
/// （例如拆解卡、提示、對話晚回來）就不能再寫手機：不擋的話，剛清掉的場次又被寫回去，下一個帳號在「最近練習」
/// 看得到上一個帳號的對話。讀取照舊。
class PracticeLocalDataFence {
  PracticeLocalDataFence(this._currentEpoch) : _epoch = _currentEpoch();

  final int Function() _currentEpoch;
  final int _epoch;

  /// 建立之後本機資料清過了。
  bool get isStale => _currentEpoch() != _epoch;
}

/// 本機資料清過之後才要寫，就丟這個：呼叫端原本就把「寫不進去」當失敗處理（提示不送出、套用的提示不算數）。
class PracticeLocalDataClearedException implements Exception {
  const PracticeLocalDataClearedException();

  @override
  String toString() => 'PracticeLocalDataClearedException';
}

/// 翻牌草稿：清過之後的寫入、清除一律略過（草稿本來就是可有可無的保險）。
class FencedPracticeDrawDraftStore implements PracticeDrawDraftStore {
  FencedPracticeDrawDraftStore(this._inner, this._fence);

  final PracticeDrawDraftStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticeDrawDraft? load() => _inner.load();

  @override
  Future<void> save(PracticeDrawDraft draft) async {
    if (_fence.isStale) return;
    await _inner.save(draft);
  }

  @override
  Future<void> clear() async {
    if (_fence.isStale) return;
    await _inner.clear();
  }
}

/// 提示的待重送紀錄：清過之後要寫就丟例外。控制器把「存不進去」當成不送出（先存再送），所以舊控制器不會在
/// 登出後送出要扣額的提示；清除一律略過。
class FencedPracticePendingHintStore implements PracticePendingHintStore {
  FencedPracticePendingHintStore(this._inner, this._fence);

  final PracticePendingHintStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticePendingHint? load() => _inner.load();

  @override
  PracticePendingHint? loadFor({
    required String sessionId,
    required int aiCount,
  }) =>
      _inner.loadFor(sessionId: sessionId, aiCount: aiCount);

  @override
  Future<void> save(PracticePendingHint pending) async {
    if (_fence.isStale) throw const PracticeLocalDataClearedException();
    await _inner.save(pending);
  }

  @override
  Future<void> clear() async {
    if (_fence.isStale) return;
    await _inner.clear();
  }

  @override
  Future<void> clearFor({
    required String sessionId,
    required int aiCount,
    required String requestId,
  }) async {
    if (_fence.isStale) return;
    await _inner.clearFor(
      sessionId: sessionId,
      aiCount: aiCount,
      requestId: requestId,
    );
  }
}

/// 翻牌的待重送紀錄：清過之後的寫入、清除一律略過（寫不進去本來就只是失去重送的保險）。
class FencedPracticePendingDrawStore implements PracticePendingDrawStore {
  FencedPracticePendingDrawStore(this._inner, this._fence);

  final PracticePendingDrawStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticePendingDraw? load() => _inner.load();

  @override
  Future<void> save(PracticePendingDraw pending) async {
    if (_fence.isStale) return;
    await _inner.save(pending);
  }

  @override
  Future<void> clear() async {
    if (_fence.isStale) return;
    await _inner.clear();
  }
}

/// 套用過的提示：清過之後要寫就丟例外（控制器把它當成這次沒存成），清除一律略過。
class FencedPracticeAppliedHintStore implements PracticeAppliedHintStore {
  FencedPracticeAppliedHintStore(this._inner, this._fence);

  final PracticeAppliedHintStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticeAppliedHintContext? load(String sessionId) => _inner.load(sessionId);

  @override
  Future<void> save(PracticeAppliedHintContext context) async {
    if (_fence.isStale) throw const PracticeLocalDataClearedException();
    await _inner.save(context);
  }

  @override
  Future<void> clearForSession(
    String sessionId, {
    int? ifRevisionAtMost,
    String? writerId,
  }) async {
    if (_fence.isStale) return;
    await _inner.clearForSession(
      sessionId,
      ifRevisionAtMost: ifRevisionAtMost,
      writerId: writerId,
    );
  }
}

/// 練習歷史事件（報告頁的練習紀錄）：清過之後的寫入略過（#174 預審 P3-3），讀取、清除照舊交給原本的 repository。
/// 舊控制器的拆解卡在登出、刪帳號清完之後才回來時，場次已經不落地，這一場的練習紀錄也不補寫：刪帳號剛把練習紀錄
/// 整個清掉，不能再留下這一筆。
class FencedAnalysisHistoryRepository implements AnalysisHistoryRepository {
  FencedAnalysisHistoryRepository(this._inner, this._fence);

  final AnalysisHistoryRepository _inner;
  final PracticeLocalDataFence _fence;

  @override
  List<AnalysisHistoryEvent> listRecent({int? limit}) =>
      _inner.listRecent(limit: limit);

  @override
  List<AnalysisHistoryEvent> listByKind(
    AnalysisHistoryKind kind, {
    int? limit,
  }) =>
      _inner.listByKind(kind, limit: limit);

  @override
  List<AnalysisHistoryEvent> listByConversation(
    String conversationId, {
    int? limit,
  }) =>
      _inner.listByConversation(conversationId, limit: limit);

  @override
  Future<void> append(AnalysisHistoryEvent event) async {
    if (_fence.isStale) return;
    await _inner.append(event);
  }

  @override
  Future<void> clearAll() => _inner.clearAll();

  @override
  Stream<void> watchChanges() => _inner.watchChanges();
}
