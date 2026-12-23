import '../../../analysis_history/domain/entities/analysis_history_event.dart';
import '../../../analysis_history/domain/repositories/analysis_history_repository.dart';
import '../../domain/entities/practice_draw_draft.dart';
import '../services/practice_data_gate.dart';
import 'practice_draw_draft_store.dart';
import 'practice_pending_debrief_store.dart';
import 'practice_pending_draw_store.dart';
import 'practice_pending_first_send_store.dart';
import 'practice_pending_hint_store.dart';

/// 一個聊天控制器能不能再碰手機上的練習資料（#174；#176 主審第 1 輪 P1-1）。
///
/// 控制器建立時記下兩樣東西：練習室資料關卡（[PracticeDataGateHandle]）當時的狀態，以及練習室本機資料的世代
/// （`StorageService.practiceDataEpoch`，清練習室資料時在任何 await 之前就往前）。之後只要
///
/// - 關卡不在「可以讀寫」，或關卡的狀態換過（換帳號、開始清理、清不掉都算），或
/// - 練習室的資料清過（登出、刪帳號），
///
/// 這個控制器就過期了：讀回空的、寫入略過（或丟 [PracticeLocalDataClearedException]），不再拿上一個帳號
/// 或清理中的資料。建立的時候關卡就不在「可以讀寫」（鎖住的控制器），一開始就是過期的。
class PracticeLocalDataFence {
  PracticeLocalDataFence({
    required int Function() currentEpoch,
    required PracticeDataAccess Function() currentAccess,
  })  : _currentEpoch = currentEpoch,
        _epoch = currentEpoch(),
        _currentAccess = currentAccess,
        _access = currentAccess();

  final int Function() _currentEpoch;
  final int _epoch;
  final PracticeDataAccess Function() _currentAccess;
  final PracticeDataAccess _access;

  /// 建立時關卡的狀態（[PracticeDataAccess.ownerId] 是這個控制器的資料主人）。
  PracticeDataAccess get createdUnder => _access;

  /// 不能再讀寫手機（建立時就鎖住，或之後關卡換過狀態、資料清過）。
  bool get isStale {
    if (!_access.isReady) return true;
    final access = _currentAccess();
    return !access.isReady ||
        access.generation != _access.generation ||
        _currentEpoch() != _epoch;
  }
}

/// 本機資料清過之後才要寫，就丟這個：呼叫端原本就把「寫不進去」當失敗處理（提示不送出、套用的提示不算數）。
class PracticeLocalDataClearedException implements Exception {
  const PracticeLocalDataClearedException();

  @override
  String toString() => 'PracticeLocalDataClearedException';
}

/// 翻牌草稿：過期之後讀回空的，寫入、清除一律略過（草稿本來就是可有可無的保險）。
class FencedPracticeDrawDraftStore implements PracticeDrawDraftStore {
  FencedPracticeDrawDraftStore(this._inner, this._fence);

  final PracticeDrawDraftStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticeDrawDraft? load() => _fence.isStale ? null : _inner.load();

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

/// 提示的待重送紀錄：過期之後讀回空的，要寫就丟例外。控制器把「存不進去」當成不送出（先存再送），所以舊控制器
/// 不會在登出後送出要扣額的提示；清除一律略過。
class FencedPracticePendingHintStore implements PracticePendingHintStore {
  FencedPracticePendingHintStore(this._inner, this._fence);

  final PracticePendingHintStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticePendingHint? load() => _fence.isStale ? null : _inner.load();

  @override
  PracticePendingHint? loadFor({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
  }) =>
      _fence.isStale
          ? null
          : _inner.loadFor(
              sessionId: sessionId,
              aiCount: aiCount,
              ownerId: ownerId,
            );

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
    required String? ownerId,
    required String requestId,
    required String? writeToken,
  }) async {
    if (_fence.isStale) return;
    await _inner.clearFor(
      sessionId: sessionId,
      aiCount: aiCount,
      ownerId: ownerId,
      requestId: requestId,
      writeToken: writeToken,
    );
  }
}

/// 翻牌的待重送紀錄：過期之後讀回空的，寫入、清除一律略過（寫不進去本來就只是失去重送的保險）。
class FencedPracticePendingDrawStore implements PracticePendingDrawStore {
  FencedPracticePendingDrawStore(this._inner, this._fence);

  final PracticePendingDrawStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticePendingDraw? load() => _fence.isStale ? null : _inner.load();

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

/// 還沒收到回覆的第一則：過期之後讀回空的，寫入、清除一律略過（寫不進去本來就只是少了再送不多扣的保險）。
class FencedPracticePendingFirstSendStore
    implements PracticePendingFirstSendStore {
  FencedPracticePendingFirstSendStore(this._inner, this._fence);

  final PracticePendingFirstSendStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  List<PracticePendingFirstSend> load() =>
      _fence.isStale ? const [] : _inner.load();

  @override
  Future<void> save(PracticePendingFirstSend pending) async {
    if (_fence.isStale) return;
    await _inner.save(pending);
  }

  @override
  Future<void> clearFor(String sessionId) async {
    if (_fence.isStale) return;
    await _inner.clearFor(sessionId);
  }
}

/// 套用過的提示：過期之後讀回空的，要寫就丟例外（控制器把它當成這次沒存成），清除一律略過。
class FencedPracticeAppliedHintStore implements PracticeAppliedHintStore {
  FencedPracticeAppliedHintStore(this._inner, this._fence);

  final PracticeAppliedHintStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticeAppliedHintContext? load(String sessionId) =>
      _fence.isStale ? null : _inner.load(sessionId);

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

/// 拆解卡的待重送紀錄（這個控制器自己那一份 API 用，#176 主審第 1 輪 P1-4）：過期之後讀回空的，要寫就丟例外
/// （API 先存再送，存不進去就不送），清除一律略過。
class FencedPracticePendingDebriefStore implements PracticePendingDebriefStore {
  FencedPracticePendingDebriefStore(this._inner, this._fence);

  final PracticePendingDebriefStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticePendingDebrief? load() => _fence.isStale ? null : _inner.load();

  @override
  PracticePendingDebrief? loadFor({
    required String sessionId,
    required String payloadDigest,
  }) =>
      _fence.isStale
          ? null
          : _inner.loadFor(sessionId: sessionId, payloadDigest: payloadDigest);

  @override
  Future<void> save(PracticePendingDebrief pending) async {
    if (_fence.isStale) throw const PracticeLocalDataClearedException();
    await _inner.save(pending);
  }

  @override
  Future<void> clear() async {
    if (_fence.isStale) return;
    await _inner.clear();
  }

  @override
  Future<void> clearFor(PracticePendingDebrief pending) async {
    if (_fence.isStale) return;
    await _inner.clearFor(pending);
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
