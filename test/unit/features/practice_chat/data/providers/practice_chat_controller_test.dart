import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/services/storage_service.dart';
import 'package:vibesync/features/analysis_history/data/providers/analysis_history_providers.dart';
import 'package:vibesync/features/analysis_history/domain/entities/analysis_history_event.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_guide_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_quote_memory.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_unread_provider.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_rarity.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_temperature.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';

import '../../../../../helpers/fake_practice_guide.dart';
import '../../../../../helpers/memory_analysis_history_repository.dart';

/// 方案由測試切換；底層建構時的背景同步（syncWithRevenueCat／refresh）不會把它刷回
/// 免費（同 opener 測試的 sticky idiom）。
class _SwitchableSubscriptionNotifier extends SubscriptionNotifier {
  _SwitchableSubscriptionNotifier(this._current) {
    state = _current;
  }

  SubscriptionState _current;

  void switchTo(SubscriptionState next) => state = _current = next;

  @override
  Future<void> syncWithRevenueCat() async => state = _current;

  @override
  Future<void> refresh() async => state = _current;
}

/// 清除後的合約：保留世代的空 tombstone（見 store 的 clearForSession 文件）。
/// 「已清除」＝null 或空 context。
bool clearedAppliedHintContext(PracticeAppliedHintContext? context) =>
    context == null || (context.turns.isEmpty && context.latestHint == null);

class _FakeApi extends PracticeChatApiService {
  Future<PracticeChatReply> Function(
    List<PracticeTurnDto> turns, {
    PracticeProfileDto? profile,
  })? sendHandler;
  Future<PracticeHintResult> Function(
    List<PracticeTurnDto> turns, {
    PracticeProfileDto? profile,
  })? hintHandler;
  Future<void> Function(
    List<PracticeTurnDto> turns, {
    PracticeProfileDto? profile,
  })? prefetchHandler;
  Future<PracticeDebrief> Function(
    List<PracticeTurnDto> turns, {
    PracticeProfileDto? profile,
  })? debriefHandler;
  Future<PracticeDrawResult> Function({String? currentProfileId})? drawHandler;

  // 續玩 metadata 捕捉。
  int? lastRoundIndex;
  String? lastVisibleThreadId;
  PracticeLearningMode? lastPracticeMode;
  int? lastTemperatureScore;
  int? lastFamiliarityScore;
  String? lastMemorySummary;
  String? lastHintMemorySummary;
  String? lastDebriefMemorySummary;
  PracticePartnerState? lastContinuationPartnerState;
  PracticePartnerState? lastHintContinuationPartnerState;
  PracticePartnerState? lastDebriefContinuationPartnerState;
  PracticeHintReplyType? lastAppliedHintType;
  String? lastAppliedHintText;
  List<PracticeAppliedHintTurnDto>? lastDebriefAppliedHintTurns;
  int? lastDebriefRoundIndex;
  String? lastDebriefThreadId;
  int? lastHintRoundIndex;
  String? lastHintThreadId;
  String? lastHintRequestId;
  String? lastHintSessionId;
  int? lastHintExpectedAiCount;
  List<PracticeTurnDto>? lastFormalHintTurns;
  PracticeLearningMode? lastHintPracticeMode;
  int hintCallCount = 0;
  int prefetchHintCallCount = 0;
  String? lastPrefetchHintRequestId;
  String? lastPrefetchHintSessionId;
  int? lastPrefetchHintExpectedAiCount;
  List<PracticeTurnDto>? lastPrefetchHintTurns;
  PracticeLearningMode? lastPrefetchHintPracticeMode;
  final List<String> prefetchHintRequestIds = [];
  final List<String> formalHintRequestIds = [];
  final List<String> hintRequestOrder = [];
  Future<void> Function(String sessionId, String requestId)?
      confirmDebriefHandler;

  // 生活圈私訊引用（PR-9c）捕捉：每一發記一筆 `ref|fresh`（沒帶記 `-`）。
  final List<String> chatQuoteLog = [];
  final List<String> formalHintQuoteLog = [];
  final List<String> prefetchHintQuoteLog = [];
  final List<String?> debriefQuoteLog = [];

  // 翻牌捕捉。
  int drawCallCount = 0;
  String? lastDrawRequestId;
  String? lastDrawCurrentProfileId;
  String? lastDrawVisibleThreadId;
  bool? lastDrawSrTicket;
  bool lastDrawConfirmPaidExtra = false;
  int? lastDrawConfirmPaidExtraCost;
  final List<String> drawRequestIds = [];

  @override
  Future<PracticeChatReply> sendMessage({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    PracticeLearningMode practiceMode = PracticeLearningMode.standard,
    int? temperatureScore,
    int? familiarityScore,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    PracticeHintReplyType? appliedHintType,
    String? appliedHintText,
    String? quotedMomentRef,
    bool quotedMomentFresh = false,
  }) {
    chatQuoteLog.add(_quoteLogEntry(quotedMomentRef, quotedMomentFresh));
    lastRoundIndex = roundIndex;
    lastVisibleThreadId = visiblePracticeThreadId;
    lastPracticeMode = practiceMode;
    lastTemperatureScore = temperatureScore;
    lastFamiliarityScore = familiarityScore;
    lastMemorySummary = memorySummary;
    lastContinuationPartnerState = continuationPartnerState;
    lastAppliedHintType = appliedHintType;
    lastAppliedHintText = appliedHintText;
    return sendHandler!(turns, profile: profile);
  }

  @override
  Future<PracticeHintResult> requestHint({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    String? requestId,
    int? expectedAiCount,
    PracticeLearningMode practiceMode = PracticeLearningMode.beginner,
    String? quotedMomentRef,
    bool quotedMomentFresh = false,
  }) {
    formalHintQuoteLog.add(_quoteLogEntry(quotedMomentRef, quotedMomentFresh));
    hintCallCount++;
    lastHintRoundIndex = roundIndex;
    lastHintThreadId = visiblePracticeThreadId;
    lastHintMemorySummary = memorySummary;
    lastHintContinuationPartnerState = continuationPartnerState;
    lastHintRequestId = requestId;
    lastHintSessionId = sessionId;
    lastHintExpectedAiCount = expectedAiCount;
    lastFormalHintTurns = List<PracticeTurnDto>.of(turns);
    lastHintPracticeMode = practiceMode;
    if (requestId != null) formalHintRequestIds.add(requestId);
    hintRequestOrder.add('formal:$requestId');
    return hintHandler!(turns, profile: profile);
  }

  @override
  Future<void> prefetchHint({
    required String sessionId,
    required String requestId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    int? expectedAiCount,
    PracticeLearningMode practiceMode = PracticeLearningMode.beginner,
    String? quotedMomentRef,
    bool quotedMomentFresh = false,
  }) {
    prefetchHintQuoteLog.add(
      _quoteLogEntry(quotedMomentRef, quotedMomentFresh),
    );
    prefetchHintCallCount++;
    lastPrefetchHintRequestId = requestId;
    lastPrefetchHintSessionId = sessionId;
    lastPrefetchHintExpectedAiCount = expectedAiCount;
    lastPrefetchHintTurns = List<PracticeTurnDto>.of(turns);
    lastPrefetchHintPracticeMode = practiceMode;
    prefetchHintRequestIds.add(requestId);
    hintRequestOrder.add('prefetch:$requestId');
    return prefetchHandler?.call(turns, profile: profile) ?? Future.value();
  }

  @override
  Future<PracticeDebrief> requestDebrief({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    PracticeLearningMode practiceMode = PracticeLearningMode.standard,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    List<PracticeAppliedHintTurnDto> appliedHintTurns = const [],
    String? quotedMomentRef,
  }) {
    debriefQuoteLog.add(quotedMomentRef);
    lastDebriefRoundIndex = roundIndex;
    lastDebriefThreadId = visiblePracticeThreadId;
    lastDebriefMemorySummary = memorySummary;
    lastDebriefContinuationPartnerState = continuationPartnerState;
    lastDebriefAppliedHintTurns = appliedHintTurns;
    return debriefHandler!(turns, profile: profile);
  }

  @override
  Future<void> confirmDebriefPersisted({
    required String sessionId,
    required String requestId,
  }) async {
    await confirmDebriefHandler?.call(sessionId, requestId);
  }

  @override
  Future<PracticeDrawResult> drawProfile({
    required String requestId,
    String? currentProfileId,
    String? visiblePracticeThreadId,
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) {
    drawCallCount++;
    lastDrawRequestId = requestId;
    lastDrawCurrentProfileId = currentProfileId;
    lastDrawVisibleThreadId = visiblePracticeThreadId;
    lastDrawSrTicket = srTicket;
    lastDrawConfirmPaidExtra = confirmPaidExtra;
    lastDrawConfirmPaidExtraCost = confirmPaidExtraCost;
    drawRequestIds.add(requestId);
    return drawHandler!(currentProfileId: currentProfileId);
  }

  // 唯讀額度補水（額度列 v2）。
  Future<PracticeDrawQuotaStatus> Function()? statusHandler;
  int statusCallCount = 0;

  @override
  Future<PracticeDrawQuotaStatus> fetchDrawQuotaStatus() {
    statusCallCount++;
    return statusHandler!();
  }
}

String _quoteLogEntry(String? ref, bool fresh) =>
    ref == null ? '-' : (fresh ? '$ref|fresh' : ref);

class _ControlledPracticeSessionRepository extends PracticeSessionRepository {
  // Super's positional field is library-private, so it cannot be a super-formal here.
  // ignore: use_super_parameters
  _ControlledPracticeSessionRepository(Box<PracticeSession> box) : super(box);

  Future<void> Function(PracticeSession session)? saveHandler;
  int saveCallCount = 0;

  @override
  Future<void> save(PracticeSession session) async {
    saveCallCount++;
    final handler = saveHandler;
    if (handler != null) {
      await handler(session);
      return;
    }
    await super.save(session);
  }
}

class _FailOncePracticeAppliedHintStore
    extends InMemoryPracticeAppliedHintStore {
  bool failNextSave = true;

  @override
  Future<void> save(PracticeAppliedHintContext context) async {
    if (failNextSave) {
      failNextSave = false;
      throw StateError('simulated encrypted context save failure');
    }
    await super.save(context);
  }
}

class _FailOnceClearPracticeAppliedHintStore
    extends InMemoryPracticeAppliedHintStore {
  bool failNextClear = false;

  @override
  Future<void> clearForSession(
    String sessionId, {
    int? ifRevisionAtMost,
    String? writerId,
  }) async {
    if (failNextClear) {
      failNextClear = false;
      throw StateError('simulated provisional-lineage cleanup failure');
    }
    await super.clearForSession(
      sessionId,
      ifRevisionAtMost: ifRevisionAtMost,
      writerId: writerId,
    );
  }
}

/// 可以卡住「下一次 save」的 applied-hint store：重現 staging await 期間
/// 同 session 新 controller 已寫入較新 context 的交錯。
class _BlockingPracticeAppliedHintStore
    extends InMemoryPracticeAppliedHintStore {
  Completer<void>? gate; // 設好後，下一次 save 會停在 gate 前
  final saveStarted = Completer<void>();
  final List<PracticeAppliedHintContext> saveOrder = [];

  @override
  Future<void> save(PracticeAppliedHintContext context) async {
    final pending = gate;
    if (pending != null) {
      gate = null;
      saveStarted.complete();
      await pending.future;
    }
    saveOrder.add(context);
    await super.save(context);
  }
}

/// 第一次 save 卡在 gate 前；卡住的這段時間，[failNextUngatedSave] 讓下一次 save 丟錯
/// （#173 主審第 2 輪第 1 項：顯示了、存檔時換場，別場的提示存檔失敗）。
class _GateThenFailAppliedHintStore extends _BlockingPracticeAppliedHintStore {
  bool failNextUngatedSave = false;

  @override
  Future<void> save(PracticeAppliedHintContext context) async {
    if (gate == null && failNextUngatedSave) {
      failNextUngatedSave = false;
      throw StateError('simulated applied-hint save failure');
    }
    await super.save(context);
  }
}

/// 對應 Hive 的真實時序：`box.put` 同步更新快取（寫入立即可見），await 的是
/// 之後的 flush——所以「先 commit、再阻塞回傳」。與 [_BlockingPracticeAppliedHintStore]
/// （commit 前阻塞）互補，兩種交錯都要蓋到。
class _CommitThenBlockAppliedHintStore
    extends InMemoryPracticeAppliedHintStore {
  Completer<void>? gate; // 設好後，下一次 save 先落盤、再停在 gate 前
  final saveCommitted = Completer<void>();

  @override
  Future<void> save(PracticeAppliedHintContext context) async {
    final pending = gate;
    if (pending != null) {
      gate = null;
      await super.save(context); // 已可見
      saveCommitted.complete();
      await pending.future; // Future 尚未返回
      return;
    }
    await super.save(context);
  }
}

class _FailNextLoadAppliedHintStore extends InMemoryPracticeAppliedHintStore {
  bool failNextLoad = false;

  @override
  PracticeAppliedHintContext? load(String sessionId) {
    if (failNextLoad) {
      failNextLoad = false;
      throw StateError('simulated transient read failure');
    }
    return super.load(sessionId);
  }
}

/// Hive 公開 load 吞錯回 null 的鏡像：一次性回 null 而不拋錯。
class _NullNextLoadAppliedHintStore extends InMemoryPracticeAppliedHintStore {
  bool nullNextLoad = false;

  @override
  PracticeAppliedHintContext? load(String sessionId) {
    if (nullNextLoad) {
      nullNextLoad = false;
      return null;
    }
    return super.load(sessionId);
  }
}

class _FailOncePracticePendingHintStore
    extends InMemoryPracticePendingHintStore {
  bool failNextSave = false;
  PracticePendingHint? attempted;

  @override
  Future<void> save(PracticePendingHint pending) async {
    attempted = pending;
    if (failNextSave) {
      failNextSave = false;
      throw StateError('simulated pending-id save failure');
    }
    await super.save(pending);
  }
}

/// 可以卡住「下一次 save」的提示存檔：重現正式那一發寫檔的這段時間換了入口。
class _GatedPracticePendingHintStore extends InMemoryPracticePendingHintStore {
  Completer<void>? gate;

  /// 卡住的那一次放行之後寫檔失敗（沒寫進去）。
  bool failAfterGate = false;

  @override
  Future<void> save(PracticePendingHint pending) async {
    final pendingGate = gate;
    if (pendingGate != null) {
      gate = null;
      await pendingGate.future;
      if (failAfterGate) {
        failAfterGate = false;
        throw StateError('simulated pending-id save failure');
      }
    }
    await super.save(pending);
  }
}

/// 寫檔的 Future 在值寫進去之後才丟錯（Hive 可能已經寫好才在後面丟錯）。[afterSave] 在寫進去之後、
/// 丟錯之前執行：模擬這段時間別人又寫了一筆，或這一格被清掉（#173 主審第 2 輪根因二）。
class _ThrowAfterSavePendingHintStore extends InMemoryPracticePendingHintStore {
  bool throwAfterNextSave = false;
  Future<void> Function(PracticePendingHint saved)? afterSave;

  @override
  Future<void> save(PracticePendingHint pending) async {
    await super.save(pending);
    if (!throwAfterNextSave) return;
    throwAfterNextSave = false;
    final hook = afterSave;
    afterSave = null;
    if (hook != null) await hook(pending);
    throw StateError('simulated failure after the value landed');
  }
}

/// 真的控制器 API 送出去的一個請求（#176 主審第 1 輪 P1-4）。
class _SentRequest {
  _SentRequest(this.functionName, this.body, this.accessToken);

  final String functionName;
  final Map<String, dynamic> body;
  final String accessToken;
}

/// 假的練習室資料關卡（#176 主審第 1 輪）：測試直接切換狀態，每切一次世代加一並通知（跟真的關卡一樣）。
/// [user] 是「現在登入的人」，可以先換掉、不切狀態，模擬「登入已經換了、事件還沒到」。
class _FakeDataGate implements PracticeDataGateHandle {
  _FakeDataGate({String owner = 'user-a'})
      : _access = PracticeDataAccess(
          status: PracticeDataStatus.ready,
          ownerId: owner,
          generation: 1,
        ),
        user = owner;

  PracticeDataAccess _access;
  final _changes = StreamController<PracticeDataAccess>.broadcast();
  String? user;
  int retries = 0;

  @override
  PracticeDataAccess get access => _access;

  @override
  Stream<PracticeDataAccess> get changes => _changes.stream;

  @override
  String? currentUserId() => user;

  @override
  Future<void> retry() async => retries++;

  @override
  Future<void> waitUntilSettled() async {}

  void set(PracticeDataStatus status, {String? owner}) {
    _access = PracticeDataAccess(
      status: status,
      ownerId: owner,
      generation: _access.generation + 1,
    );
    _changes.add(_access);
  }

  Future<void> close() => _changes.close();
}

/// 圖鑑：記下控制器要它加哪幾張卡（#176 主審第 1 輪 P2）。
class _RecordingCollection extends PracticeCollectionNotifier {
  final added = <String>[];

  /// 測試裡沒有登入的帳號：收藏的主人也記成 null，加卡才會加上去（#186 第 7 件）。
  @override
  Future<PracticeCollection> build() async =>
      const PracticeCollection(owner: null, profileIds: <String>{});

  @override
  void add(String profileId) {
    added.add(profileId);
    super.add(profileId);
  }
}

/// 訂閱：記下控制器要它同步的額度（#176 主審第 1 輪 P2）。
class _RecordingSubscriptionNotifier extends _SwitchableSubscriptionNotifier {
  _RecordingSubscriptionNotifier() : super(const SubscriptionState());

  final usageSyncs = <List<int>>[];

  @override
  void syncUsageFromServer({
    required int monthlyRemaining,
    required int dailyRemaining,
    bool isTestAccount = false,
  }) {
    usageSyncs.add([monthlyRemaining, dailyRemaining]);
  }
}

/// 提示的待重送紀錄：第一次存的時候先卡住，好在「存完、送出之前」換帳號（#176 主審第 1 輪 P1-4）。
class _GatedPendingHintStore extends InMemoryPracticePendingHintStore {
  final saveStarted = Completer<void>();
  final release = Completer<void>();

  @override
  Future<void> save(PracticePendingHint pending) async {
    if (!saveStarted.isCompleted) {
      saveStarted.complete();
      await release.future;
    }
    await super.save(pending);
  }
}

/// 拆解卡的待重送紀錄：存的時候先卡住（同上）。
class _GatedPendingDebriefStore extends InMemoryPracticePendingDebriefStore {
  final saveStarted = Completer<void>();
  final release = Completer<void>();

  @override
  Future<void> save(PracticePendingDebrief pending) async {
    if (!saveStarted.isCompleted) {
      saveStarted.complete();
      await release.future;
    }
    await super.save(pending);
  }
}

void main() {
  late Box<PracticeSession> box;
  late PracticeSessionRepository repo;
  late InMemoryPracticeDrawDraftStore draftStore;
  late _FakeApi api;
  late List<List<int>> synced;
  late MemoryAnalysisHistoryRepository history;

  test('Hint waits 115 seconds while Debrief keeps its 90-second fence', () {
    expect(kPracticeHintRequestTimeout, const Duration(seconds: 115));
    expect(kPracticeDebriefRequestTimeout, const Duration(seconds: 90));
  });

  setUp(() async {
    Hive.init('./.dart_tool/test_hive_practice_ctrl');
    if (!Hive.isAdapterRegistered(22)) {
      Hive.registerAdapter(PracticeMessageAdapter());
    }
    if (!Hive.isAdapterRegistered(23)) {
      Hive.registerAdapter(PracticeSessionAdapter());
    }
    final ts = DateTime.now().microsecondsSinceEpoch;
    box = await Hive.openBox<PracticeSession>('practice_ctrl_$ts');
    repo = PracticeSessionRepository(box);
    draftStore = InMemoryPracticeDrawDraftStore();
    api = _FakeApi();
    synced = [];
    history = MemoryAnalysisHistoryRepository();
    // 預設翻牌回一位固定對象（far-future reset → 草稿不過期）。
    api.drawHandler = ({currentProfileId}) async => drawResult();
  });

  tearDown(() async {
    await box.deleteFromDisk();
  });

  PracticeChatController makeController({
    PracticeSessionRepository? repository,
    PracticePendingHintStore? pendingHintStore,
    PracticePendingDrawStore? pendingDrawStore,
    PracticeAppliedHintStore? appliedHintStore,
    Duration? hintRequestTimeout,
    Duration? sendMessageTimeout,
    Duration? drawRequestTimeout,
    Duration? hintPrefetchRetryDelay,
    PracticeChatQuoteMemory? quoteMemory,
    PracticeChatQuoteMemory Function()? quoteMemorySource,
    String? Function()? currentOwner,
    bool? Function()? circleDmQuote,
  }) {
    final c = PracticeChatController(
      api: api,
      repository: repository ?? repo,
      draftStore: draftStore,
      pendingHintStore: pendingHintStore,
      pendingDrawStore: pendingDrawStore,
      appliedHintStore: appliedHintStore,
      quoteMemory:
          quoteMemorySource ?? (quoteMemory == null ? null : () => quoteMemory),
      currentOwner: currentOwner,
      circleDmQuote: circleDmQuote,
      onUsageSynced: ({required monthlyRemaining, required dailyRemaining}) {
        synced.add([monthlyRemaining, dailyRemaining]);
      },
      historyRepository: history,
      sessionId: 'sess-1',
      createdAt: DateTime(2026, 6, 26, 13, 0),
      hintRequestTimeout: hintRequestTimeout,
      sendMessageTimeout: sendMessageTimeout,
      drawRequestTimeout: drawRequestTimeout,
      hintPrefetchRetryDelay: hintPrefetchRetryDelay,
    );
    addTearDown(() {
      if (c.mounted) c.dispose();
    });
    return c;
  }

  PracticeChatController makeControllerFrom(
    PracticeSession session, {
    PracticeSessionRepository? repository,
    PracticePendingHintStore? pendingHintStore,
    PracticeAppliedHintStore? appliedHintStore,
    PracticeChatQuoteMemory? quoteMemory,
    String? Function()? currentOwner,
    bool? Function()? circleDmQuote,
  }) {
    final c = PracticeChatController(
      api: api,
      repository: repository ?? repo,
      draftStore: draftStore,
      pendingHintStore: pendingHintStore,
      appliedHintStore: appliedHintStore,
      quoteMemory: quoteMemory == null ? null : () => quoteMemory,
      currentOwner: currentOwner,
      circleDmQuote: circleDmQuote,
      onUsageSynced: ({required monthlyRemaining, required dailyRemaining}) {
        synced.add([monthlyRemaining, dailyRemaining]);
      },
      historyRepository: history,
      initialSession: session,
    );
    addTearDown(() {
      if (c.mounted) c.dispose();
    });
    return c;
  }

  /// 進到 revealed（翻好一張牌）的 controller，給「需要先有對象才能聊天」的測試用。
  Future<PracticeChatController> makeRevealed({
    PracticeSessionRepository? repository,
    PracticePendingHintStore? pendingHintStore,
    PracticePendingDrawStore? pendingDrawStore,
    PracticeAppliedHintStore? appliedHintStore,
    Duration? hintRequestTimeout,
    Duration? sendMessageTimeout,
    Duration? hintPrefetchRetryDelay,
  }) async {
    final c = makeController(
      repository: repository,
      pendingHintStore: pendingHintStore,
      pendingDrawStore: pendingDrawStore,
      appliedHintStore: appliedHintStore,
      hintRequestTimeout: hintRequestTimeout,
      sendMessageTimeout: sendMessageTimeout,
      hintPrefetchRetryDelay: hintPrefetchRetryDelay,
    );
    await c.drawNewPracticeGirl();
    expect(c.currentState.drawStatus, PracticeDrawStatus.revealed);
    return c;
  }

  PracticeChatReply reply({
    String text = '嗯？',
    int aiTurnCount = 1,
    bool complete = false,
    int cost = 1,
    int? monthly = 29,
    int? daily = 14,
    PracticeTemperature? temperature,
    PracticePartnerState? partnerState,
    int? hintUsedCount,
    String? partnerStatus,
  }) =>
      PracticeChatReply(
        reply: text,
        aiTurnCount: aiTurnCount,
        sessionComplete: complete,
        partnerStatus: partnerStatus,
        costDeducted: cost,
        monthlyRemaining: monthly,
        dailyRemaining: daily,
        temperature: temperature,
        partnerState: partnerState,
        hintUsedCount: hintUsedCount,
      );

  PracticeHintResult hintResult({
    int cost = 1,
    int hintUsedCount = 1,
    int? monthly = 28,
    int? daily = 13,
    String? requestId,
  }) =>
      PracticeHintResult(
        replies: [
          PracticeHintReply(
            type: PracticeHintReplyType.warmUp,
            label: '加分回覆',
            text: '我也想聽你多講一點，這件事聽起來很有趣。',
            hintRequestId: requestId,
            decision: const PracticeHintDecision(
              phase: '建立互動',
              targetVariable: '投入感',
              move: '承接她的內容並邀請她多說一點',
              rationale: '讓她有容易接的具體方向，而不是抽象追問',
              inviteRoute: 'hold',
            ),
          ),
          PracticeHintReply(
            type: PracticeHintReplyType.steady,
            label: '不扣分回覆',
            text: '聽起來你今天過得很充實，最累的是哪一段？',
            hintRequestId: requestId,
            decision: const PracticeHintDecision(
              phase: '建立互動',
              targetVariable: '情緒交換',
              move: '點出她的狀態後問一個可回答的細節',
              rationale: '具體承接最新訊息，同時維持低壓節奏',
              inviteRoute: 'soft_invite',
            ),
          ),
        ],
        coaching: '先接住情緒，再丟一個好回答的小問題。',
        costDeducted: cost,
        hintUsedCount: hintUsedCount,
        monthlyRemaining: monthly,
        dailyRemaining: daily,
        qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
      );

  // 第一輪已完成並拆解的場次（多個 group 共用）。
  PracticeSession round1Done() => PracticeSession(
        id: 'round1',
        createdAt: DateTime(2026, 6, 24, 9),
        aiReplyCount: 3,
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
        roundIndex: 1,
        visiblePracticeThreadId: 'round1',
        profileId: 'practice_girl_005',
        debriefSummary: '不錯',
        debriefStrengths: const ['開場好'],
        debriefSuggestedLine: '約她',
        debriefVibe: '暖',
        debriefQualitySchemaVersion: kPracticeDebriefQualitySchemaVersion,
      );

  PracticeDrawDraft draftFor(
    String profileId, {
    DateTime? nextResetAt,
    String difficulty = 'normal',
    PracticeLearningMode learningMode = PracticeLearningMode.standard,
    int? temperatureScore,
    int? familiarityScore,
    String? relationshipStageLabel,
  }) {
    final g = girlProfileById(profileId)!;
    return PracticeDrawDraft(
      sessionId: 'draft-sess',
      visiblePracticeThreadId: 'draft-sess',
      roundIndex: 1,
      profileId: g.profileId,
      personaId: g.personaId,
      difficulty: difficulty,
      difficultyPreference: PracticeDifficultyPreference.normal,
      freeAllowance: 1,
      freeUsed: 1,
      freeRemaining: 0,
      extraCostMessages: 5,
      learningMode: learningMode,
      temperatureScore: temperatureScore,
      familiarityScore: familiarityScore,
      relationshipStageLabel: relationshipStageLabel,
      nextResetAt: nextResetAt ?? DateTime.utc(2999, 1, 1, 4),
      createdAt: DateTime(2026, 6, 26, 13),
    );
  }

  // ── 進場狀態：locked / draft / session ──────────────────────────────────
  group('進場狀態', () {
    test('沒 session 也沒 draft → locked、girl null、不顯示對象', () {
      final c = makeController();
      final s = c.currentState;
      expect(s.drawStatus, PracticeDrawStatus.locked);
      expect(s.girl, isNull);
      expect(s.messages, isEmpty);
      expect(s.canSend, false);
    });

    test('有效 draft → revealed、還原同一位、不打 API', () {
      draftStore.save(draftFor('practice_girl_005'));
      final c = makeController();
      final s = c.currentState;

      expect(s.drawStatus, PracticeDrawStatus.revealed);
      expect(s.girl, isNotNull);
      expect(s.girl!.profileId, 'practice_girl_005');
      expect(s.messages, isEmpty);
      expect(api.drawCallCount, 0); // 還原 draft 不重抽
    });

    test('有效 beginner draft → 還原 learning state', () {
      draftStore.save(draftFor(
        'practice_girl_005',
        learningMode: PracticeLearningMode.beginner,
        temperatureScore: 42,
        familiarityScore: 44,
        relationshipStageLabel: '可以聊個人',
      ));
      final c = makeController();
      final s = c.currentState;

      expect(s.learningMode, PracticeLearningMode.beginner);
      expect(s.temperatureScore, 42);
      expect(s.familiarityScore, 44);
      expect(s.relationshipStageLabel, '可以聊個人');
    });

    test('beginner draft 未帶 temperatureScore → fallback 隨難度（easy 35）', () {
      draftStore.save(draftFor(
        'practice_girl_005',
        difficulty: 'easy',
        learningMode: PracticeLearningMode.beginner,
      ));
      final c = makeController();
      expect(c.currentState.temperatureScore, 35);
    });

    test('beginner session 未帶 temperatureScore → fallback 隨難度（challenge 20）',
        () {
      final c = makeControllerFrom(PracticeSession(
        id: 'open-2',
        createdAt: DateTime(2026, 6, 26, 12),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
        profileId: 'practice_girl_009',
        difficulty: 'challenge',
        practiceMode: 'beginner',
      ));
      expect(c.currentState.temperatureScore, 20);
    });

    test('過期 draft（已過 nextResetAt）→ 忽略 → locked', () {
      draftStore.save(
        draftFor('practice_girl_005', nextResetAt: DateTime.utc(2000, 1, 1, 4)),
      );
      final c = makeController();
      expect(c.currentState.drawStatus, PracticeDrawStatus.locked);
      expect(c.currentState.girl, isNull);
    });

    test('有未拆解 session → revealed、照 session profile 還原（優先於 draft）', () {
      draftStore.save(draftFor('practice_girl_005'));
      final c = makeControllerFrom(PracticeSession(
        id: 'open-1',
        createdAt: DateTime(2026, 6, 26, 12),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
        profileId: 'practice_girl_009',
      ));
      final s = c.currentState;
      expect(s.drawStatus, PracticeDrawStatus.revealed);
      expect(s.girl!.profileId, 'practice_girl_009'); // session 勝過 draft
    });
  });

  // ── drawNewPracticeGirl ────────────────────────────────────────────────
  group('drawNewPracticeGirl', () {
    test('成功 → revealed、girl=server 回的對象、roundIndex 1、threadId=新 sessionId',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_010');
      final c = makeController();

      await c.drawNewPracticeGirl();
      final s = c.currentState;

      expect(s.drawStatus, PracticeDrawStatus.revealed);
      expect(s.girl!.profileId, 'practice_girl_010');
      expect(s.personaId, s.girl!.personaId);
      expect(s.roundIndex, 1);
      expect(s.visiblePracticeThreadId, s.sessionId);
      expect(s.messages, isEmpty);
      expect(api.lastDrawRequestId, isNotNull);
    });

    test('成功 → 存 draft（同一位、含 nextResetAt），但不寫進 recent sessions', () async {
      api.drawHandler = ({currentProfileId}) async => drawResult(
          profileId: 'practice_girl_010',
          nextResetAt: '2999-01-01T04:00:00.000Z');
      final c = makeController();

      await c.drawNewPracticeGirl();

      final draft = draftStore.load();
      expect(draft, isNotNull);
      expect(draft!.profileId, 'practice_girl_010');
      expect(draft.nextResetAt, DateTime.utc(2999, 1, 1, 4));
      expect(draft.sessionId, c.currentState.sessionId);
      expect(repo.recentSessions(), isEmpty); // 不造假歷史
    });

    test('翻牌帶 requestId：網路失敗重試沿用同 id、成功才 rotate', () async {
      final c = await makeRevealed();

      // 網路失敗：id 保留供重試（server 可能已入帳、回應丟失）
      api.drawHandler =
          ({currentProfileId}) async => throw Exception('network');
      await c.drawNewPracticeGirl();
      final firstId = api.lastDrawRequestId;
      expect(firstId, isNotNull);

      // 重試成功：沿用同一 id（server 靠它 replay 不雙扣）
      api.drawHandler = ({currentProfileId}) async => drawResult();
      await c.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, firstId);

      // 成功後 rotate：下一抽是新意圖 → 新 id
      await c.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, isNot(firstId));
    });

    test('翻牌 4xx 明確拒絕 → rotate 新 id（不沿用）', () async {
      final c = await makeRevealed();

      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawUpgradeRequiredException(extraCostMessages: 5);
      await c.drawNewPracticeGirl();
      final firstId = api.lastDrawRequestId;
      expect(firstId, isNotNull);

      api.drawHandler = ({currentProfileId}) async => drawResult();
      await c.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, isNot(firstId));
    });

    test('翻牌失敗 → controller 重建（同持久化 store）→ 指紋吻合沿用同 id', () async {
      final pendingStore = InMemoryPracticePendingDrawStore();

      // 首抽（locked、girl=null）失敗：pending 指紋＝currentProfileId null
      api.drawHandler =
          ({currentProfileId}) async => throw Exception('network');
      final c = makeController(pendingDrawStore: pendingStore);
      await c.drawNewPracticeGirl();
      final firstId = api.lastDrawRequestId;
      expect(firstId, isNotNull);

      // 重建（autoDispose 後）：同 store、同 locked 狀態 → 重試沿用同 id
      api.drawHandler = ({currentProfileId}) async => drawResult();
      final c2 = makeController(pendingDrawStore: pendingStore);
      await c2.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, firstId);
    });

    test('pending 指紋不符（換了對象）→ 鑄新 id 不沿用', () async {
      final pendingStore = InMemoryPracticePendingDrawStore();
      await pendingStore.save(
        PracticePendingDraw(
          currentProfileId: 'practice_girl_999',
          requestId: 'stale-id',
          savedAt: DateTime.now(),
        ),
      );

      await makeRevealed(pendingDrawStore: pendingStore);
      expect(api.lastDrawRequestId, isNot('stale-id'));
    });

    test('pending 超過 TTL（陳年首抽 id）→ 作廢鑄新 id（Codex client R1 P2）', () async {
      final pendingStore = InMemoryPracticePendingDrawStore();
      // locked 首抽指紋＝null：沒有 TTL 的話，幾天後的新首抽會誤沿用、
      // server replay 回舊 profile。
      await pendingStore.save(
        PracticePendingDraw(
          currentProfileId: null,
          requestId: 'ancient-id',
          savedAt: DateTime.now().subtract(const Duration(hours: 26)),
        ),
      );

      final c = makeController(pendingDrawStore: pendingStore);
      await c.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, isNot('ancient-id'));
    });

    test('pending 在 TTL 內（剛失敗的重試）→ 沿用同 id', () async {
      final pendingStore = InMemoryPracticePendingDrawStore();
      await pendingStore.save(
        PracticePendingDraw(
          currentProfileId: null,
          requestId: 'recent-id',
          savedAt: DateTime.now().subtract(const Duration(minutes: 2)),
        ),
      );

      final c = makeController(pendingDrawStore: pendingStore);
      await c.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, 'recent-id');
    });

    test('hasResumableDrawRequest：上一次翻牌網路失敗才算，成功或 4xx 之後不算', () async {
      final pendingStore = InMemoryPracticePendingDrawStore();
      final c = makeController(pendingDrawStore: pendingStore);
      expect(c.hasResumableDrawRequest, isFalse);

      api.drawHandler =
          ({currentProfileId}) async => throw Exception('network');
      await c.drawNewPracticeGirl();
      expect(c.hasResumableDrawRequest, isTrue);

      // 4xx 明確拒絕（409 先確認）→ rotate，不再算可重送。
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawConfirmRequiredException(extraCostMessages: 5);
      await c.drawNewPracticeGirl();
      expect(c.hasResumableDrawRequest, isFalse);

      api.drawHandler =
          ({currentProfileId}) async => throw Exception('network');
      await c.drawNewPracticeGirl();
      expect(c.hasResumableDrawRequest, isTrue);
      api.drawHandler = ({currentProfileId}) async => drawResult();
      await c.drawNewPracticeGirl();
      expect(c.hasResumableDrawRequest, isFalse);
    });

    test('hasResumableDrawRequest：過期、券抽、目前對象不同都不算', () async {
      final pendingStore = InMemoryPracticePendingDrawStore();
      await pendingStore.save(
        PracticePendingDraw(
          currentProfileId: null,
          requestId: 'stale-id',
          savedAt: DateTime.now().subtract(const Duration(minutes: 31)),
        ),
      );
      expect(
        makeController(pendingDrawStore: pendingStore).hasResumableDrawRequest,
        isFalse,
      );

      await pendingStore.save(
        PracticePendingDraw(
          currentProfileId: null,
          requestId: 'sr-id',
          savedAt: DateTime.now(),
          srTicket: true,
        ),
      );
      expect(
        makeController(pendingDrawStore: pendingStore).hasResumableDrawRequest,
        isFalse,
      );

      // 還沒翻牌（目前對象 null）時，換一位留下的在途 id 不算。
      await pendingStore.save(
        PracticePendingDraw(
          currentProfileId: 'practice_girl_999',
          requestId: 'other-id',
          savedAt: DateTime.now(),
        ),
      );
      expect(
        makeController(pendingDrawStore: pendingStore).hasResumableDrawRequest,
        isFalse,
      );
    });

    test('換一位（已 revealed 再抽）→ 帶 currentProfileId 排除目前這位', () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_010');
      final c = await makeRevealed();
      final firstId = c.currentState.girl!.profileId;

      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_011');
      await c.drawNewPracticeGirl();

      expect(api.lastDrawCurrentProfileId, firstId);
      expect(c.currentState.girl!.profileId, 'practice_girl_011');
    });

    test('402 → drawUpgradeRequired、保留原狀態（仍 locked、girl null）、不存 draft',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawUpgradeRequiredException(
            freeAllowance: 1,
            extraCostMessages: 5,
            nextResetAt: '2026-06-27T04:00:00.000Z',
          );
      final c = makeController();

      await c.drawNewPracticeGirl();
      final s = c.currentState;

      expect(s.drawUpgradeRequired, true);
      expect(s.drawStatus, PracticeDrawStatus.locked); // 保留原狀態
      expect(s.girl, isNull); // 不污染
      expect(s.drawExtraCost, 5);
      expect(draftStore.load(), isNull); // 不存 draft
    });

    test('confirmPaidExtra 照呼叫端傳給 API：預設不帶，按了扣額度確認才帶（D12）', () async {
      api.drawHandler = ({currentProfileId}) async => drawResult();
      final c = makeController();

      await c.drawNewPracticeGirl();
      expect(api.lastDrawConfirmPaidExtra, false);

      await c.drawNewPracticeGirl(confirmPaidExtra: true);
      expect(api.lastDrawConfirmPaidExtra, true);

      await c.drawNewPracticeGirl(
        confirmPaidExtra: true,
        confirmPaidExtraCost: 20,
      );
      expect(api.lastDrawConfirmPaidExtraCost, 20);
    });

    test('409 先確認 → drawConfirmRequired、寫回額度與加抽價、保留原狀態、不出錯誤訊息、rotate id',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_010');
      final c = await makeRevealed();
      final before = c.currentState.girl!.profileId;

      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawConfirmRequiredException(
            freeAllowance: 2,
            extraCostMessages: 5,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.drawNewPracticeGirl();
      final s = c.currentState;
      final firstId = api.lastDrawRequestId;

      expect(s.drawConfirmRequired, true);
      expect(s.drawStatus, PracticeDrawStatus.revealed); // 伺服器沒換人
      expect(s.girl!.profileId, before);
      expect(s.errorMessage, isNull);
      expect(s.drawUpgradeRequired, false);
      expect(s.drawFreeAllowance, 2);
      expect(s.drawFreeRemaining, 0);
      expect(s.drawExtraCost, 5);
      expect(s.drawNextResetAt, '2999-01-01T04:00:00.000Z');

      // 409 是明確拒絕：確認後重送是新的一次（新 id），旗標在翻牌開始就清掉。
      api.drawHandler = ({currentProfileId}) async => drawResult();
      await c.drawNewPracticeGirl(confirmPaidExtra: true);
      expect(api.lastDrawRequestId, isNot(firstId));
      expect(c.currentState.drawConfirmRequired, false);
    });

    test('先確認之後重送遇到網路失敗 → 還原時不把先確認的旗標帶回來', () async {
      final c = await makeRevealed();
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawConfirmRequiredException(extraCostMessages: 5);
      await c.drawNewPracticeGirl();
      expect(c.currentState.drawConfirmRequired, true);

      api.drawHandler =
          ({currentProfileId}) async => throw Exception('network');
      await c.drawNewPracticeGirl(confirmPaidExtra: true);
      expect(c.currentState.drawConfirmRequired, false,
          reason: '網路失敗不能再跳一次扣額度確認窗');
      expect(c.currentState.errorMessage, isNotNull);
    });

    test('第二刀：翻牌成功寫入今天還能加抽幾次；舊伺服器沒帶就沿用之前的值', () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(extraCost: 20, extraRemaining: 1);
      final c = makeController();
      await c.drawNewPracticeGirl();
      expect(c.currentState.drawExtraRemaining, 1);

      api.drawHandler = ({currentProfileId}) async =>
          drawResult(cost: 20, extraCost: 20, extraRemaining: 0);
      await c.drawNewPracticeGirl(confirmPaidExtra: true);
      expect(c.currentState.drawExtraRemaining, 0);

      // 舊伺服器沒帶：不蓋掉。
      api.drawHandler = ({currentProfileId}) async => drawResult(extraCost: 20);
      await c.drawNewPracticeGirl();
      expect(c.currentState.drawExtraRemaining, 0);
    });

    test('429 今天的翻牌都用完了 → 上鎖、伺服器那句、剩 0 次、加抽 0 次、更新重置點、rotate id', () async {
      final c = await makeRevealed();
      final before = c.currentState.girl!.profileId;
      api.drawHandler =
          ({currentProfileId}) async => throw PracticeDrawUsedUpException(
                '今天的翻牌用完了，每天中午 12 點恢復。',
                nextResetAt: '2999-01-02T04:00:00.000Z',
              );
      await c.drawNewPracticeGirl(confirmPaidExtra: true);
      final s = c.currentState;
      final firstId = api.lastDrawRequestId;

      expect(s.drawQuotaExceeded, true);
      expect(s.errorMessage, '今天的翻牌用完了，每天中午 12 點恢復。');
      expect(s.drawUpgradeRequired, false, reason: '不開付費頁');
      expect(s.drawFreeRemaining, 0);
      expect(s.drawExtraRemaining, 0);
      expect(s.drawNextResetAt, '2999-01-02T04:00:00.000Z');
      expect(s.girl!.profileId, before, reason: '伺服器沒換人');

      api.drawHandler = ({currentProfileId}) async => drawResult();
      await c.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, isNot(firstId), reason: '明確拒絕：新的一次');
    });

    test('409 先確認也寫回今天還能加抽幾次', () async {
      final c = await makeRevealed();
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawConfirmRequiredException(
            extraCostMessages: 20,
            extraRemaining: 1,
          );
      await c.drawNewPracticeGirl();
      expect(c.currentState.drawExtraCost, 20);
      expect(c.currentState.drawExtraRemaining, 1);
    });

    test('429 → drawQuotaExceeded、保留原狀態、不污染', () async {
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeQuotaExceededException('本月額度已用完',
              monthlyRemaining: 0, dailyRemaining: 0);
      final c = makeController();

      await c.drawNewPracticeGirl();
      final s = c.currentState;

      expect(s.drawQuotaExceeded, true);
      expect(s.drawUpgradeRequired, false);
      expect(s.drawStatus, PracticeDrawStatus.locked);
      expect(s.girl, isNull);
    });

    test('換一位失敗（402）→ 不污染目前已揭曉的對象', () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_010');
      final c = await makeRevealed();
      final before = c.currentState.girl!.profileId;

      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawUpgradeRequiredException(extraCostMessages: 5);
      await c.drawNewPracticeGirl();
      final s = c.currentState;

      expect(s.drawUpgradeRequired, true);
      expect(s.drawStatus, PracticeDrawStatus.revealed); // 仍揭曉
      expect(s.girl!.profileId, before); // 不漂移
    });

    test('一般失敗 → drawStatus error、有錯誤訊息、locked 時不揭曉對象', () async {
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeGenerationFailedException('boom');
      final c = makeController();

      await c.drawNewPracticeGirl();
      final s = c.currentState;

      expect(s.drawStatus, PracticeDrawStatus.error);
      expect(s.errorMessage, isNotNull);
      expect(s.girl, isNull);
    });

    test('網路停滯 → timeout 走一般失敗分支、requestId 不 rotate 供重試 replay', () async {
      // 永不完成的 future 模擬 TCP 停滯；timeout 保證 UI 不會永久轉圈。
      api.drawHandler =
          ({currentProfileId}) => Completer<PracticeDrawResult>().future;
      final c = makeController(
        drawRequestTimeout: const Duration(milliseconds: 50),
      );

      await c.drawNewPracticeGirl();
      final s = c.currentState;
      expect(s.drawStatus, PracticeDrawStatus.error);
      expect(s.errorMessage, isNotNull);
      final timedOutRequestId = api.lastDrawRequestId;

      // 重試成功：沿用同一 requestId（server replay 去重，不雙扣）。
      api.drawHandler = ({currentProfileId}) async => drawResult();
      await c.drawNewPracticeGirl();
      expect(api.lastDrawRequestId, timedOutRequestId);
      expect(c.currentState.drawStatus, PracticeDrawStatus.revealed);
    });

    test('付費額外翻牌（cost>0）→ 同步訂閱剩餘額度', () async {
      api.drawHandler = ({currentProfileId}) async => drawResult(
            profileId: 'practice_girl_010',
            cost: 5,
            monthlyUsed: 10,
            monthlyLimit: 30,
            dailyUsed: 4,
            dailyLimit: 30,
          );
      final c = makeController();

      await c.drawNewPracticeGirl();
      expect(synced, [
        [20, 26]
      ]); // monthlyRemaining=30-10, dailyRemaining=30-4
    });

    test('免費翻牌（cost=0）→ 不同步額度', () async {
      api.drawHandler = ({currentProfileId}) async => drawResult(cost: 0);
      final c = makeController();
      await c.drawNewPracticeGirl();
      expect(synced, isEmpty);
    });
  });

  // ── 換一位入口都走 draw；續玩/切難度都不走 draw ───────────────────────────
  group('refreshDrawQuotaStatus（額度列 v2 唯讀補水）', () {
    test('成功、舊伺服器沒帶加抽價 → 只更新四個額度欄位，不動 drawStatus/extraCost', () async {
      api.statusHandler = () async => (
            freeAllowance: 5,
            freeUsed: 2,
            freeRemaining: 3,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final c = makeController();
      final priorStatus = c.currentState.drawStatus;
      final priorExtraCost = c.currentState.drawExtraCost;

      await c.refreshDrawQuotaStatus();
      final s = c.currentState;
      expect(s.drawFreeAllowance, 5);
      expect(s.drawFreeUsed, 2);
      expect(s.drawFreeRemaining, 3);
      expect(s.drawNextResetAt, '2999-01-01T04:00:00.000Z');
      expect(s.drawStatus, priorStatus);
      expect(s.drawExtraCost, priorExtraCost);
    });

    test('伺服器有帶加抽價（D13）→ 一起寫進 drawExtraCost（App 重開也知道是確認窗還是付費頁）', () async {
      api.statusHandler = () async => (
            freeAllowance: 2,
            freeUsed: 2,
            freeRemaining: 0,
            extraCostMessages: 5,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final c = makeController();
      expect(c.currentState.drawExtraCost, isNull);

      await c.refreshDrawQuotaStatus();
      expect(c.currentState.drawExtraCost, 5);

      api.statusHandler = () async => (
            freeAllowance: 1,
            freeUsed: 1,
            freeRemaining: 0,
            extraCostMessages: 0,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();
      expect(c.currentState.drawExtraCost, 0, reason: '不能加抽的方案是 0，要蓋掉舊的 5');
    });

    test('第二刀：額度查詢有帶今天還能加抽幾次就寫進狀態，沒帶（舊伺服器）不蓋掉', () async {
      api.statusHandler = () async => (
            freeAllowance: 2,
            freeUsed: 2,
            freeRemaining: 0,
            extraCostMessages: 20,
            extraRemaining: 1,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final c = makeController();
      await c.refreshDrawQuotaStatus();
      expect(c.currentState.drawExtraRemaining, 1);

      api.statusHandler = () async => (
            freeAllowance: 2,
            freeUsed: 2,
            freeRemaining: 0,
            extraCostMessages: 20,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();
      expect(c.currentState.drawExtraRemaining, 1);
    });

    // Codex 主審第 1 輪 P2：首抽發放比第一次翻牌慢，402 先回把人鎖住；首抽發下來後
    // 補水看到還有免費翻牌，就要解除這個鎖（server 照樣裁決，不會多給）。
    test('402 鎖住後 server 說還有免費翻牌 → 解除鎖與 402 那句話', () async {
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawUpgradeRequiredException(
            freeAllowance: 0,
            extraCostMessages: 0,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final c = makeController();
      await c.drawNewPracticeGirl();
      expect(c.currentState.drawUpgradeRequired, true);
      expect(c.currentState.errorMessage, '升級後每天可以翻更多陪練女孩。');

      api.statusHandler = () async => (
            freeAllowance: 1,
            freeUsed: 0,
            freeRemaining: 1,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();
      final s = c.currentState;

      expect(s.drawUpgradeRequired, false);
      expect(s.errorMessage, isNull);
      expect(s.drawFreeRemaining, 1);
      expect(s.drawStatus, PracticeDrawStatus.locked);
    });

    test('402 鎖住後 server 說還是沒有免費翻牌 → 鎖照舊（照樣走付費頁）', () async {
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawUpgradeRequiredException(
            freeAllowance: 0,
            extraCostMessages: 0,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final c = makeController();
      await c.drawNewPracticeGirl();

      api.statusHandler = () async => (
            freeAllowance: 0,
            freeUsed: 0,
            freeRemaining: 0,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();

      expect(c.currentState.drawUpgradeRequired, true);
      expect(c.currentState.errorMessage, '升級後每天可以翻更多陪練女孩。');
    });

    // 2026-10-30 dogfood：加抽額度不夠被 429 鎖住，升級 Essential 後這一窗還有免費翻牌，
    // 鎖跟那句「用完了」要一起解除（server 照樣裁決，不會多給）。
    test('429 加抽額度不夠鎖住後 server 說還有免費翻牌 → 解除鎖與那句話', () async {
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeQuotaExceededException('今天的翻牌用完了，每天中午 12 點恢復；也可以升級。');
      final c = makeController();
      await c.drawNewPracticeGirl();
      expect(c.currentState.drawQuotaExceeded, true);

      api.statusHandler = () async => (
            freeAllowance: 5,
            freeUsed: 3,
            freeRemaining: 2,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();
      final s = c.currentState;

      expect(s.drawQuotaExceeded, false);
      expect(s.errorMessage, isNull);
      expect(s.drawFreeRemaining, 2);
    });

    test('圖鑑預判上的鎖（lockDrawQuotaExceeded）：server 說沒有次數就照舊，有次數才解除', () async {
      const usedUp = '今天的翻牌用完了，每天中午 12 點恢復。';
      final c = makeController();
      c.lockDrawQuotaExceeded(message: usedUp);

      api.statusHandler = () async => (
            freeAllowance: 3,
            freeUsed: 3,
            freeRemaining: 0,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();
      expect(c.currentState.drawQuotaExceeded, true);
      expect(c.currentState.errorMessage, usedUp);

      api.statusHandler = () async => (
            freeAllowance: 5,
            freeUsed: 3,
            freeRemaining: 2,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();
      expect(c.currentState.drawQuotaExceeded, false);
      expect(c.currentState.errorMessage, isNull);
    });

    test('鎖住之後又出了別的錯 → 只解翻牌的鎖，別的錯與提示不動', () async {
      final c = makeController();
      c.lockDrawQuotaExceeded(message: '今天的翻牌用完了，每天中午 12 點恢復。');
      c.continueWithSamePartner(isPaid: false); // 續同一位要升級：換成另一句話
      final other = c.currentState.errorMessage;
      expect(c.currentState.drawQuotaExceeded, true);
      expect(other, isNot('今天的翻牌用完了，每天中午 12 點恢復。'));

      api.statusHandler = () async => (
            freeAllowance: 5,
            freeUsed: 3,
            freeRemaining: 2,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();

      expect(c.currentState.drawQuotaExceeded, false);
      expect(c.currentState.errorMessage, other);
      expect(c.currentState.upgradeRequired, true, reason: '續聊要升級不是翻牌的鎖');
    });

    test('drawQuotaRefreshInFlight：補水在路上有值，回來就清掉', () async {
      final gate = Completer<PracticeDrawQuotaStatus>();
      api.statusHandler = () => gate.future;
      final c = makeController();
      expect(c.drawQuotaRefreshInFlight, isNull);

      final refresh = c.refreshDrawQuotaStatus();
      expect(c.drawQuotaRefreshInFlight, isNotNull);

      gate.complete((
        freeAllowance: 5,
        freeUsed: 1,
        freeRemaining: 4,
        extraCostMessages: null,
        extraRemaining: null,
        nextResetAt: '2999-01-01T04:00:00.000Z',
      ));
      await refresh;
      await Future<void>.delayed(Duration.zero);
      expect(c.drawQuotaRefreshInFlight, isNull);
      expect(c.currentState.drawFreeRemaining, 4);
    });

    test('refreshDrawQuotaForNewTier：標成還沒確認；補水失敗留著，成功才清', () async {
      api.statusHandler = () async => throw Exception('boom');
      final c = makeController();
      await c.refreshDrawQuotaForNewTier();
      expect(c.drawQuotaUnconfirmed, true);

      api.statusHandler = () async => (
            freeAllowance: 3,
            freeUsed: 3,
            freeRemaining: 0,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      await c.refreshDrawQuotaStatus();
      expect(c.drawQuotaUnconfirmed, false);
      expect(c.currentState.drawFreeRemaining, 0);
    });

    test('換方案那發補水被新的一發作廢 → 還是沒確認，新的那發落地才清', () async {
      final first = Completer<PracticeDrawQuotaStatus>();
      final second = Completer<PracticeDrawQuotaStatus>();
      var call = 0;
      api.statusHandler = () => (call++ == 0 ? first : second).future;
      final c = makeController();

      final a = c.refreshDrawQuotaForNewTier();
      final b = c.refreshDrawQuotaForNewTier(); // 方案又換了
      first.complete((
        freeAllowance: 5,
        freeUsed: 3,
        freeRemaining: 2,
        extraCostMessages: null,
        extraRemaining: null,
        nextResetAt: '2999-01-01T04:00:00.000Z',
      ));
      await a;
      expect(c.drawQuotaUnconfirmed, true, reason: '作廢那發不算確認');
      expect(c.drawQuotaRefreshInFlight, isNotNull);
      expect(c.currentState.drawFreeRemaining, isNull);

      second.complete((
        freeAllowance: 3,
        freeUsed: 3,
        freeRemaining: 0,
        extraCostMessages: null,
        extraRemaining: null,
        nextResetAt: '2999-01-01T04:00:00.000Z',
      ));
      await b;
      await Future<void>.delayed(Duration.zero);
      expect(c.drawQuotaUnconfirmed, false);
      expect(c.drawQuotaRefreshInFlight, isNull);
      expect(c.currentState.drawFreeRemaining, 0);
    });

    test('方案沒確認時一般翻牌回應落地 → 算確認了，不另外補抓', () async {
      api.statusHandler = () async => throw Exception('boom');
      final c = makeController();
      await c.refreshDrawQuotaForNewTier();
      expect(c.drawQuotaUnconfirmed, true);
      final calls = api.statusCallCount;

      await c.drawNewPracticeGirl(); // 預設 drawResult 帶伺服器這一窗的額度
      await Future<void>.delayed(Duration.zero);
      expect(c.drawQuotaUnconfirmed, false);
      expect(api.statusCallCount, calls);
    });

    test('翻牌途中方案換了 → 那次回應不算確認，抽完補抓新方案的數字', () async {
      final drawGate = Completer<PracticeDrawResult>();
      api.drawHandler = ({currentProfileId}) => drawGate.future;
      api.statusHandler = () async => (
            freeAllowance: 3,
            freeUsed: 4,
            freeRemaining: 0,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final c = makeController();

      final draw = c.drawNewPracticeGirl();
      // 翻牌在路上時降成 Starter：正在翻牌，補水先不送。
      await c.refreshDrawQuotaForNewTier();
      expect(c.drawQuotaUnconfirmed, true);
      expect(api.statusCallCount, 0);

      // 伺服器照換方案前的 Essential 算：這一窗 5 次、翻了 4 次、還剩 1 次。
      drawGate.complete(
        drawResult(freeAllowance: 5, freeUsed: 4, freeRemaining: 1),
      );
      await draw;
      await Future<void>.delayed(Duration.zero);
      await c.drawQuotaRefreshInFlight;
      await Future<void>.delayed(Duration.zero);

      expect(api.statusCallCount, 1, reason: '抽完補抓');
      expect(c.drawQuotaUnconfirmed, false);
      expect(c.currentState.drawFreeAllowance, 3);
      expect(c.currentState.drawFreeRemaining, 0, reason: '不留換方案前的「還剩 1 次」');
    });

    // Codex 主審第 1 輪 P2：買完方案、補水還在路上就先用 SR 券。券抽起手作廢那發補水，
    // 券抽又不帶額度；抽完要補抓，不然換方案前的「剩 0 次」會一直把一般翻牌送回付費頁。
    test('方案換了、補水還在路上就用 SR 券 → 抽完自動補抓，換成新方案的數字', () async {
      final first = Completer<PracticeDrawQuotaStatus>();
      var call = 0;
      api.statusHandler = () {
        if (call++ == 0) return first.future;
        return Future.value((
          freeAllowance: 5,
          freeUsed: 1,
          freeRemaining: 4,
          extraCostMessages: null,
          extraRemaining: null,
          nextResetAt: '2999-01-01T04:00:00.000Z',
        ));
      };
      final c = makeController();

      unawaited(c.refreshDrawQuotaForNewTier());
      await c.drawNewPracticeGirl(srTicket: true);
      // 被券抽作廢的那發這時才回來（還是換方案前的數字）：不能落地。
      first.complete((
        freeAllowance: 1,
        freeUsed: 1,
        freeRemaining: 0,
        extraCostMessages: null,
        extraRemaining: null,
        nextResetAt: '2999-01-01T04:00:00.000Z',
      ));
      await Future<void>.delayed(Duration.zero);
      await c.drawQuotaRefreshInFlight;
      await Future<void>.delayed(Duration.zero);

      expect(api.statusCallCount, 2, reason: '券抽完補抓一次');
      expect(c.drawQuotaUnconfirmed, false);
      expect(c.currentState.drawFreeRemaining, 4);
    });

    test('失敗 → fail-quiet，既有已知值原封不動', () async {
      api.statusHandler = () async => throw Exception('boom');
      final c = await makeRevealed(); // draw 回應已種額度
      final before = c.currentState;

      await c.refreshDrawQuotaStatus();
      expect(c.currentState.drawFreeAllowance, before.drawFreeAllowance);
      expect(c.currentState.drawFreeRemaining, before.drawFreeRemaining);
      expect(c.currentState.drawNextResetAt, before.drawNextResetAt);
    });

    test('補水在途 draw「嘗試」失敗（client timeout/網路）→ 舊快照仍作廢不倒寫', () async {
      // server 可能已入帳而 client 端失敗：抽前拍的 status 快照已不可信。
      final gate = Completer<PracticeDrawQuotaStatus>();
      api.statusHandler = () => gate.future;
      final c = await makeRevealed(); // draw 回應已種：allowance 1 / remaining 0
      final before = c.currentState;

      final refresh = c.refreshDrawQuotaStatus();
      api.drawHandler =
          ({currentProfileId}) async => throw Exception('network');
      await c.drawNewPracticeGirl(); // 失敗回滾，但 epoch 已在起手遞增

      gate.complete((
        freeAllowance: 9,
        freeUsed: 0,
        freeRemaining: 9,
        extraCostMessages: null,
        extraRemaining: null,
        nextResetAt: '2999-01-01T04:00:00.000Z',
      ));
      await refresh;

      expect(c.currentState.drawFreeAllowance, before.drawFreeAllowance);
      expect(c.currentState.drawFreeRemaining, before.drawFreeRemaining);
    });

    test('並行兩發補水 → 只有最後一發落地，舊發不互蓋', () async {
      final slow = Completer<PracticeDrawQuotaStatus>();
      var call = 0;
      api.statusHandler = () {
        call++;
        if (call == 1) return slow.future; // 第一發慢
        return Future.value((
          freeAllowance: 3,
          freeUsed: 1,
          freeRemaining: 2,
          extraCostMessages: null,
          extraRemaining: null,
          nextResetAt: '2999-01-01T04:00:00.000Z',
        ));
      };
      final c = makeController();

      final first = c.refreshDrawQuotaStatus();
      await c.refreshDrawQuotaStatus(); // 第二發先完成落地

      slow.complete((
        freeAllowance: 9,
        freeUsed: 9,
        freeRemaining: 0,
        extraCostMessages: null,
        extraRemaining: null,
        nextResetAt: '2999-01-01T04:00:00.000Z',
      ));
      await first;

      expect(c.currentState.drawFreeRemaining, 2); // 第二發的值
      expect(c.currentState.drawFreeAllowance, 3);
    });

    test('補水在途完成一次 draw → 舊快照不倒寫（draw 回應為最新真相）', () async {
      final gate = Completer<PracticeDrawQuotaStatus>();
      api.statusHandler = () => gate.future;
      final c = makeController();

      final refresh = c.refreshDrawQuotaStatus();
      await c.drawNewPracticeGirl(); // 預設 drawResult：allowance 1／remaining 0

      gate.complete((
        freeAllowance: 9,
        freeUsed: 0,
        freeRemaining: 9,
        extraCostMessages: null,
        extraRemaining: null,
        nextResetAt: '2999-01-01T04:00:00.000Z',
      ));
      await refresh;

      expect(c.currentState.drawFreeAllowance, 1);
      expect(c.currentState.drawFreeRemaining, 0);
    });
  });

  group('入口路由', () {
    test('局後換一位（drawNewPracticeGirl）→ 走 draw', () async {
      final c = makeControllerFrom(round1Done());
      expect(api.drawCallCount, 0);
      await c.drawNewPracticeGirl();
      expect(api.drawCallCount, 1);
    });

    test('揭曉後換一位（drawNewPracticeGirl）→ 走 draw', () async {
      final c = await makeRevealed();
      final before = api.drawCallCount;
      await c.drawNewPracticeGirl();
      expect(api.drawCallCount, before + 1);
    });

    test('Free 按續聊：記下是續聊被擋，clearError 一起清掉', () {
      final c = makeControllerFrom(round1Done());

      c.continueWithSamePartner(isPaid: false);

      expect(c.currentState.upgradeRequired, isTrue);
      expect(c.currentState.continueUpgradeRequired, isTrue);

      c.clearError();

      expect(c.currentState.upgradeRequired, isFalse);
      expect(c.currentState.continueUpgradeRequired, isFalse);
    });

    test('continueWithSamePartner → 不走 draw、保留 profile/thread', () {
      final c = makeControllerFrom(round1Done());
      final beforeGirl = c.currentState.girl!.profileId;

      c.continueWithSamePartner(isPaid: true);

      expect(api.drawCallCount, 0);
      expect(c.currentState.girl!.profileId, beforeGirl);
      expect(c.currentState.visiblePracticeThreadId, 'round1');
      expect(c.currentState.roundIndex, 2);
    });

    test('setDifficultyPreference → 不走 draw、不換對象', () async {
      final c = await makeRevealed();
      final beforeGirl = c.currentState.girl!.profileId;
      final before = api.drawCallCount;

      c.setDifficultyPreference(PracticeDifficultyPreference.challenge);

      expect(api.drawCallCount, before); // 不抽
      expect(c.currentState.girl!.profileId, beforeGirl); // 不換對象
      expect(c.currentState.difficulty, 'challenge');
    });

    test('切難度（draft 未送出）→ 同步更新 draft 的難度', () async {
      final c = await makeRevealed();
      expect(draftStore.load()!.difficulty, 'normal');

      c.setDifficultyPreference(PracticeDifficultyPreference.challenge);

      expect(draftStore.load()!.difficulty, 'challenge');
      expect(draftStore.load()!.profileId, c.currentState.girl!.profileId);
    });
  });

  // ── 切難度重設開場狀態 ───────────────────────────────────────────────────
  group('切難度重設開場狀態', () {
    test('beginner：normal→challenge 28→20、challenge→easy 20→35，整組重設', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      expect(c.currentState.temperatureScore, 28);

      c.setDifficultyPreference(PracticeDifficultyPreference.challenge);
      var s = c.currentState;
      expect(s.temperatureScore, 20);
      expect(s.temperatureBand, isNull);
      expect(s.familiarityScore, 0);
      expect(s.relationshipStageLabel, '建立熟悉中');
      expect(s.lastTemperatureDelta, isNull);
      expect(s.temperatureReason, isNull);

      c.setDifficultyPreference(PracticeDifficultyPreference.easy);
      s = c.currentState;
      expect(s.temperatureScore, 35);
    });

    test('game：切難度同樣隨難度更新起始分數', () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_004');
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.game);
      expect(c.currentState.temperatureScore, 28);

      c.setDifficultyPreference(PracticeDifficultyPreference.challenge);

      expect(c.currentState.temperatureScore, 20);
      expect(c.currentState.familiarityScore, 0);
    });

    test('standard：切難度後 temperatureScore 仍為 null', () async {
      final c = await makeRevealed();
      expect(c.currentState.learningMode, PracticeLearningMode.standard);

      c.setDifficultyPreference(PracticeDifficultyPreference.challenge);

      expect(c.currentState.temperatureScore, isNull);
      expect(c.currentState.familiarityScore, isNull);
      expect(c.currentState.relationshipStageLabel, isNull);
    });

    test('random 偏好：分數等於本次實際解析出的難度起始值', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);

      c.setDifficultyPreference(PracticeDifficultyPreference.random);

      final s = c.currentState;
      expect(s.temperatureScore, initialPracticeTemperatureScore(s.difficulty));
    });

    test('draft：切難度後 temperatureScore 與難度一起寫入 draft', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);

      c.setDifficultyPreference(PracticeDifficultyPreference.challenge);

      final draft = draftStore.load()!;
      expect(draft.difficulty, 'challenge');
      expect(draft.temperatureScore, 20);
    });

    test('第一則 API request 的 seed 等於畫面選中難度的起始值', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      c.setDifficultyPreference(PracticeDifficultyPreference.challenge);
      api.sendHandler = (_, {profile}) async => reply(cost: 0);

      await c.sendMessage('hello');

      expect(api.lastTemperatureScore, 20);
      expect(api.lastFamiliarityScore, 0);
    });

    test('污染 draft（殘留舊難度分數）還原後切難度 → 整組清成新難度開場值，draft 同步', () {
      draftStore.save(draftFor(
        'practice_girl_005',
        difficulty: 'challenge',
        learningMode: PracticeLearningMode.beginner,
        temperatureScore: 42,
        familiarityScore: 44,
        relationshipStageLabel: '可以聊個人',
      ));
      final c = makeController();
      expect(c.currentState.temperatureScore, 42); // 還原殘值（污染前提成立）

      c.setDifficultyPreference(PracticeDifficultyPreference.easy);

      final s = c.currentState;
      expect(s.difficulty, 'easy');
      expect(s.temperatureScore, 35);
      expect(s.temperatureBand, isNull);
      expect(s.familiarityScore, 0);
      expect(s.relationshipStageLabel, '建立熟悉中');
      expect(s.lastTemperatureDelta, isNull);
      expect(s.temperatureReason, isNull);
      final draft = draftStore.load()!;
      expect(draft.difficulty, 'easy');
      expect(draft.temperatureScore, 35);
      expect(draft.familiarityScore, 0);
      expect(draft.relationshipStageLabel, '建立熟悉中');
    });

    test('已有 messages 時切難度 no-op：難度與分數皆不變', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 38,
              delta: 10,
              band: 'cold',
              reason: '有具體延伸話題',
              familiarityScore: 10,
              familiarityDelta: 10,
              stageLabel: '建立熟悉中',
            ),
          );
      await c.sendMessage('hello');
      expect(c.currentState.temperatureScore, 38);

      c.setDifficultyPreference(PracticeDifficultyPreference.easy);

      expect(c.currentState.difficulty, 'normal');
      expect(c.currentState.temperatureScore, 38);
    });
  });

  // ── Phase 4.5c 刀 3：她先去忙了的提示 ───────────────────────────────────
  group('partnerStatus', () {
    test('checked_out／read_only → 顯示提示，但不自動結束也不鎖輸入', () async {
      final c = await makeRevealed();
      for (final status in ['checked_out', 'read_only']) {
        api.sendHandler =
            (_, {profile}) async => reply(cost: 0, partnerStatus: status);
        await c.sendMessage('東東');
        final s = c.currentState;
        expect(s.partnerStatus, status);
        expect(s.partnerCheckedOut, isTrue, reason: status);
        // 產品決定：只提示。結束與輸入鎖定都不動。
        expect(s.sessionComplete, isFalse, reason: status);
        expect(s.ended, isFalse, reason: status);
        expect(s.canSend, isTrue, reason: status);
      }
    });

    test('她被接回來的那一輪 server 不給欄位 → 提示消失（不黏住）', () async {
      final c = await makeRevealed();
      api.sendHandler =
          (_, {profile}) async => reply(cost: 0, partnerStatus: 'checked_out');
      await c.sendMessage('東東');
      expect(c.currentState.partnerCheckedOut, isTrue);

      api.sendHandler = (_, {profile}) async => reply(cost: 0);
      await c.sendMessage('我昨天去看了那部電影，還蠻好看的');
      expect(c.currentState.partnerStatus, isNull);
      expect(c.currentState.partnerCheckedOut, isFalse);
    });

    // ── Phase 5 WP6：她封鎖你（性冒犯累到第三次）───────────────────────────
    test('blocked → partnerBlocked、鎖輸入，但仍能進拆解', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async =>
          reply(cost: 0, text: '（已封鎖）', partnerStatus: 'blocked');
      await c.sendMessage('性冒犯');
      final s = c.currentState;

      expect(s.partnerStatus, 'blocked');
      expect(s.partnerBlocked, isTrue);
      expect(s.canSend, isFalse);
      expect(s.canRequestHint, isFalse);
      // 終局要能走到教練拆解。
      expect(s.canDebrief, isTrue);
    });

    test('只靠訊息也推得出封鎖（partnerStatus 不進 Hive）', () {
      final s = PracticeChatState(
        sessionId: 'blocked-sess',
        createdAt: DateTime(2026, 9, 6),
        drawStatus: PracticeDrawStatus.revealed,
        girl: null,
        personaId: 'slow_worker',
        personaLabel: '慢熱上班族',
        difficulty: 'normal',
        difficultyLabel: '一般',
        aiReplyCount: 3,
        messages: const [
          PracticeMessage(role: 'user', text: '性冒犯'),
          PracticeMessage(role: 'ai', text: '（已封鎖）'),
        ],
      );

      expect(s.partnerStatus, isNull);
      expect(s.partnerBlocked, isTrue);
      expect(s.canSend, isFalse);
    });
  });

  // ── sendMessage gating ─────────────────────────────────────────────────
  group('sendMessage 需要先翻牌', () {
    test('locked 時送訊息 → 擋下、提示先翻牌、不打 API、無泡泡', () async {
      var sendCalled = false;
      api.sendHandler = (_, {profile}) async {
        sendCalled = true;
        return reply();
      };
      final c = makeController();

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(sendCalled, false);
      expect(s.messages, isEmpty);
      expect(s.errorMessage, isNotNull);
    });

    test('翻牌後第一則送出成功 → 清掉 draft、寫入 session', () async {
      final c = await makeRevealed();
      expect(draftStore.load(), isNotNull);

      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('嗨');

      expect(draftStore.load(), isNull); // 第一則成功後清 draft
      expect(repo.getById(c.currentState.sessionId), isNotNull);
      expect(c.currentState.messages.map((m) => m.role), ['user', 'ai']);
    });
  });

  // ── 送訊息（已 revealed）行為 ─────────────────────────────────────────────
  group('送訊息', () {
    test('成功：user+ai 泡泡、計數、扣點同步、持久化', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply();

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.messages.map((m) => m.role).toList(), ['user', 'ai']);
      expect(s.aiReplyCount, 1);
      expect(s.isSending, false);
      expect(synced, [
        [29, 14]
      ]);
      expect(repo.getById(s.sessionId), isNotNull);
    });

    test('AI message stores server partnerState for later debrief context',
        () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply(
            text: '嗯？聽起來你今天很忙。',
            partnerState: const PracticePartnerState(
              mood: 'curious',
              innerThought: '他有回到我的情緒，我想多問一點。',
            ),
          );

      await c.sendMessage('今天真的有點累');
      final last = c.currentState.messages.last;

      expect(last.role, 'ai');
      expect(last.mood, 'curious');
      expect(last.innerThought, '他有回到我的情緒，我想多問一點。');
      final saved = repo.getById(c.currentState.sessionId)!;
      expect(saved.messages.last.mood, 'curious');
      expect(saved.messages.last.innerThought, '他有回到我的情緒，我想多問一點。');
    });

    test('翻牌後送訊息帶上 server 給的 girl 身份', () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_010');
      final c = await makeRevealed();
      final girl = c.currentState.girl!;

      PracticeProfileDto? sent;
      api.sendHandler = (turns, {profile}) async {
        sent = profile;
        return reply();
      };
      await c.sendMessage('嗨');

      expect(sent!.profileId, girl.profileId);
      expect(sent!.nameId, girl.nameId);
      expect(sent!.personaId, girl.personaId);
      expect(repo.getById(c.currentState.sessionId)!.profileId, girl.profileId);
    });

    test('生成失敗：回滾泡泡、設錯誤與還原文字、不持久化、不同步', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async =>
          throw PracticeGenerationFailedException('boom');

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.messages, isEmpty);
      expect(s.errorMessage, isNotNull);
      expect(s.restoreText, '嗨');
      expect(repo.getById(s.sessionId), isNull);
      expect(synced, isEmpty);
    });

    test('額度用罄：quotaExceeded + 回滾', () async {
      final c = await makeRevealed();
      api.sendHandler =
          (_, {profile}) async => throw PracticeQuotaExceededException(
                '本月額度已用完',
                monthlyRemaining: 0,
                dailyRemaining: 0,
              );

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.quotaExceeded, true);
      expect(s.quotaExceededMonthly, true);
      expect(s.errorMessage, '本月額度已用完');
      expect(s.messages, isEmpty);
    });

    // Onboarding 第 3 步補：記下伺服器說的是今日還是本月，畫面照目前方案組字。
    test('額度用罄（今日）：記下是今日擋下', () async {
      final c = await makeRevealed();
      api.sendHandler =
          (_, {profile}) async => throw PracticeQuotaExceededException(
                '今日額度已用完，每天早上 8 點恢復；也可以升級取得更多額度。',
                monthlyRemaining: 20,
                dailyRemaining: 0,
                isMonthly: false,
              );

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.quotaExceeded, true);
      expect(s.quotaExceededMonthly, false);
      expect(s.restoreText, '嗨');
    });

    test('模型限流 429：不標 quotaExceeded、顯示稍等文案＋回滾還原', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => throw PracticeApiException(
            '操作太頻繁，請稍等一分鐘再試。',
            status: 429,
          );

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.quotaExceeded, false);
      expect(s.errorMessage, contains('太頻繁'));
      expect(s.messages, isEmpty);
      expect(s.restoreText, '嗨');
    });

    test('Free 續玩需升級：upgradeRequired + 回滾 + 還原文字', () async {
      final c = await makeRevealed();
      api.sendHandler =
          (_, {profile}) async => throw PracticeUpgradeRequiredException();

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.upgradeRequired, true);
      expect(s.quotaExceeded, false);
      expect(s.messages, isEmpty);
      expect(s.restoreText, '嗨');
    });

    test('滿上限：sessionComplete 後鎖定輸入、再送被忽略', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async =>
          reply(text: '最後一句', aiTurnCount: 20, complete: true, cost: 0);

      await c.sendMessage('嗨');
      expect(c.currentState.sessionComplete, true);
      expect(c.currentState.canSend, false);

      await c.sendMessage('再一句');
      expect(c.currentState.messages.length, 2);
    });

    test('mode locked（409 practice_mode_locked）：提示切回原模式、絕不標 sessionComplete',
        () async {
      final c = await makeRevealed();
      api.sendHandler =
          (_, {profile}) async => throw PracticeModeLockedException();

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.sessionComplete, false); // 誤標會引導「續聊同一位」多扣一則
      expect(
        s.errorMessage,
        '這位陪練女孩這一輪已用另一種模式進行中，請切回原本的模式繼續',
      );
      expect(s.messages, isEmpty); // 回滾樂觀泡泡
      expect(s.restoreText, '嗨');
      expect(s.canSend, true); // 不鎖輸入
    });

    test('server 否決 Game（403 practice_game_sr_only）：標回未解鎖、退回標準模式、不說生成失敗',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_004');
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.game);
      expect(c.currentState.canUseGameMode, true);

      api.sendHandler =
          (_, {profile}) async => throw PracticeGameNotUnlockedException();

      await c.sendMessage('嗨');
      final s = c.currentState;

      expect(s.canUseGameMode, false); // 分頁翻回「SR解鎖」，不再送必敗的請求
      expect(s.learningMode, PracticeLearningMode.standard);
      expect(s.errorMessage, 'Game 只能跟 SR 角色玩，已切回標準模式。');
      expect(s.messages, isEmpty);
      expect(s.restoreText, '嗨');
      expect(s.sessionComplete, false);
      expect(s.quotaExceeded, false);
    });

    test('clearError 會一併清掉 upgradeRequired / draw 旗標', () async {
      final c = await makeRevealed();
      api.sendHandler =
          (_, {profile}) async => throw PracticeUpgradeRequiredException();
      await c.sendMessage('嗨');
      expect(c.currentState.upgradeRequired, true);

      c.clearError();
      expect(c.currentState.upgradeRequired, false);
      expect(c.currentState.drawUpgradeRequired, false);
      expect(c.currentState.drawQuotaExceeded, false);
      expect(c.currentState.errorMessage, isNull);
    });
  });

  // ── 結束練習 / 拆解 ──────────────────────────────────────────────────────
  group('結束練習', () {
    Future<PracticeChatController> makeDebriefable() async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('嗨');
      return c;
    }

    test('產拆解卡、鎖定、持久化拆解欄位', () async {
      final c = await makeDebriefable();
      var confirmedAfterPersist = false;

      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '整體不錯',
            strengths: ['開場自然'],
            watchouts: [],
            suggestedLine: '下次直接約她',
            vibe: '暖',
            dateChance: 'medium',
            dateChanceReason: '她有回應，但還需要鋪墊。',
            nextInviteMove: '先丟一個模糊邀約。',
            idempotencyRequestId: 'debrief-durable-1',
          );
      api.confirmDebriefHandler = (sessionId, requestId) async {
        final persisted = repo.getById(sessionId);
        confirmedAfterPersist = persisted?.debriefSummary == '整體不錯' &&
            requestId == 'debrief-durable-1';
      };
      await c.endPractice();
      final s = c.currentState;

      expect(s.debrief, isNotNull);
      expect(s.sessionComplete, true);
      final saved = repo.getById(s.sessionId)!;
      expect(saved.debriefSummary, '整體不錯');
      expect(saved.debriefDateChance, 'medium');
      expect(saved.debriefDateChanceReason, '她有回應，但還需要鋪墊。');
      expect(saved.debriefNextInviteMove, '先丟一個模糊邀約。');
      expect(saved.debriefQualitySchemaVersion,
          kPracticeDebriefQualitySchemaVersion);
      expect(saved.hasRestorableDebrief, true);
      expect(confirmedAfterPersist, true);
    });

    test('outdated Debrief response is not rendered, persisted, or confirmed',
        () async {
      final c = await makeDebriefable();
      var confirmCount = 0;
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '舊版拆解',
            strengths: ['舊版優點'],
            watchouts: [],
            suggestedLine: '舊版下一句',
            vibe: '中性',
            qualitySchemaVersion: 'string-heuristics-v0',
            idempotencyRequestId: 'outdated-debrief-id',
          );
      api.confirmDebriefHandler = (_, __) async => confirmCount++;

      await c.endPractice();

      expect(c.currentState.debrief, isNull);
      expect(c.currentState.debriefFailed, true);
      expect(c.currentState.debriefRetryable, true);
      expect(repo.getById(c.currentState.sessionId)?.debriefSummary, isNull);
      expect(confirmCount, 0);
    });

    test('切到另一場後，舊場晚到的拆解成功不得污染 state、repo 或 confirm', () async {
      final c = await makeDebriefable();
      final originalSessionId = c.currentState.sessionId;
      final pending = Completer<PracticeDebrief>();
      var confirmCount = 0;
      api.debriefHandler = (_, {profile}) => pending.future;
      api.confirmDebriefHandler = (_, __) async => confirmCount++;

      final inFlight = c.endPractice();
      final otherSession = PracticeSession(
        id: 'debrief-other-session',
        createdAt: DateTime(2026, 6, 26, 14),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '另一場'),
          PracticeMessage(role: 'ai', text: '另一場回覆'),
        ],
        profileId: 'practice_girl_005',
      );
      await repo.save(otherSession);
      c.resumeSession(otherSession);

      pending.complete(const PracticeDebrief(
        summary: '舊場晚到卡片',
        strengths: ['不該出現在新場'],
        watchouts: [],
        suggestedLine: '舊場下一句',
        vibe: '中性',
        idempotencyRequestId: 'old-debrief-request',
      ));
      await inFlight;

      expect(c.currentState.sessionId, otherSession.id);
      expect(c.currentState.debrief, isNull);
      expect(c.currentState.errorMessage, isNull);
      expect(repo.getById(otherSession.id)!.debriefSummary, isNull);
      expect(repo.getById(originalSessionId)!.debriefSummary, isNull);
      expect(confirmCount, 0);
    });

    test('切到另一場後，舊場晚到的拆解錯誤不得覆蓋新場狀態', () async {
      final c = await makeDebriefable();
      final pending = Completer<PracticeDebrief>();
      api.debriefHandler = (_, {profile}) => pending.future;

      final inFlight = c.endPractice();
      final otherSession = PracticeSession(
        id: 'debrief-error-other-session',
        createdAt: DateTime(2026, 6, 26, 15),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '新場'),
          PracticeMessage(role: 'ai', text: '新場回覆'),
        ],
        profileId: 'practice_girl_006',
      );
      await repo.save(otherSession);
      c.resumeSession(otherSession);

      pending.completeError(TimeoutException('old debrief timeout'));
      await inFlight;

      expect(c.currentState.sessionId, otherSession.id);
      expect(c.currentState.debriefFailed, false);
      expect(c.currentState.ended, false);
      expect(c.currentState.errorMessage, isNull);
    });

    test('舊 controller dispose 後晚到的拆解不得覆寫重建 controller 的同場新內容', () async {
      final c1 = await makeDebriefable();
      final sessionId = c1.currentState.sessionId;
      final pending = Completer<PracticeDebrief>();
      var confirmCount = 0;
      api.debriefHandler = (_, {profile}) => pending.future;
      api.confirmDebriefHandler = (_, __) async => confirmCount++;

      final oldInFlight = c1.endPractice();
      c1.dispose();

      final c2 = makeControllerFrom(repo.getById(sessionId)!);
      api.sendHandler = (_, {profile}) async => reply(
            text: '新 controller 回覆',
            aiTurnCount: 2,
            cost: 0,
          );
      await c2.sendMessage('重建後的新訊息');
      expect(repo.getById(sessionId)!.messages, hasLength(4));

      pending.complete(const PracticeDebrief(
        summary: 'dispose 前的舊拆解',
        strengths: ['不該落盤'],
        watchouts: [],
        suggestedLine: '舊下一句',
        vibe: '中性',
        idempotencyRequestId: 'disposed-debrief-request',
      ));
      await oldInFlight;

      expect(c2.currentState.messages, hasLength(4));
      expect(c2.currentState.debrief, isNull);
      expect(repo.getById(sessionId)!.messages, hasLength(4));
      expect(repo.getById(sessionId)!.debriefSummary, isNull);
      expect(confirmCount, 0);
    });

    test('locked 時 endPractice 為 no-op', () async {
      final c = makeController();
      await c.endPractice();
      expect(c.currentState.debrief, isNull);
      expect(c.currentState.isDebriefing, false);
    });

    test('拆解失敗：標示失敗並鎖住輸入', () async {
      final c = await makeDebriefable();

      api.debriefHandler = (_, {profile}) async =>
          throw PracticeGenerationFailedException('boom');
      await c.endPractice();
      final s = c.currentState;

      expect(s.debrief, isNull);
      expect(s.debriefFailed, true);
      expect(s.ended, true);
      expect(s.canSend, false);
      expect(s.canDebrief, true);
    });

    test('拆解 429 模型限流：顯示 server 文案並保留重試', () async {
      final c = await makeDebriefable();
      api.debriefHandler = (_, {profile}) async => throw PracticeApiException(
            '請求太頻繁，請稍後再試。',
            status: 429,
          );

      await c.endPractice();
      final s = c.currentState;

      expect(s.isDebriefing, false);
      expect(s.debriefFailed, true);
      expect(s.debriefRetryable, true);
      expect(s.quotaExceeded, false);
      expect(s.errorMessage, '請求太頻繁，請稍後再試。');
      expect(s.canDebrief, true);
    });

    test('拆解 425 尚在生成：保留重試並提示稍等', () async {
      final c = await makeDebriefable();
      api.debriefHandler = (_, {profile}) async => throw PracticeApiException(
            'practice_debrief_in_flight',
            status: 425,
          );

      await c.endPractice();
      final s = c.currentState;

      expect(s.isDebriefing, false);
      expect(s.debriefFailed, true);
      expect(s.debriefRetryable, true);
      expect(s.errorMessage, '拆解還在完成中，請稍等幾秒再試。');
      expect(s.canDebrief, true);
    });

    test('拆解達單場上限：提示已用完且不再提供重試', () async {
      final c = await makeDebriefable();
      api.debriefHandler = (_, {profile}) async =>
          throw PracticeApiException('practice_debrief_limit', status: 403);

      await c.endPractice();
      final s = c.currentState;

      expect(s.isDebriefing, false);
      expect(s.ended, true);
      expect(s.debriefFailed, true);
      expect(s.debriefRetryable, false);
      expect(s.errorMessage, '這場練習的拆解次數已用完。');
      expect(s.canDebrief, false);
    });

    test('拆解撞到今日額度：記下是今日擋下（畫面照方案組字）', () async {
      final c = await makeDebriefable();
      api.debriefHandler = (_, {profile}) async =>
          throw PracticeQuotaExceededException('今日額度已用完', isMonthly: false);

      await c.endPractice();
      final s = c.currentState;

      expect(s.quotaExceeded, true);
      expect(s.quotaExceededMonthly, false);
      expect(s.debriefFailed, true);
    });

    test('拆解 quota / upgrade / mode locked 走明確旗標與文案', () async {
      final cases = <({
        Object exception,
        bool quotaExceeded,
        bool upgradeRequired,
        String message,
      })>[
        (
          exception: PracticeQuotaExceededException('額度已用完'),
          quotaExceeded: true,
          upgradeRequired: false,
          message: '額度已用完',
        ),
        (
          exception: PracticeUpgradeRequiredException(),
          quotaExceeded: false,
          upgradeRequired: true,
          message: '這個拆解會消耗訊息額度，升級後就能繼續使用。',
        ),
        (
          exception: PracticeModeLockedException(),
          quotaExceeded: false,
          upgradeRequired: false,
          message: '這位陪練女孩這一輪已用另一種模式進行中，請切回原本的模式繼續',
        ),
      ];

      for (final testCase in cases) {
        final c = await makeDebriefable();
        api.debriefHandler = (_, {profile}) async => throw testCase.exception;

        await c.endPractice();
        final s = c.currentState;

        expect(s.debriefFailed, true);
        expect(s.debriefRetryable, true);
        expect(s.quotaExceeded, testCase.quotaExceeded);
        expect(s.upgradeRequired, testCase.upgradeRequired);
        expect(s.errorMessage, testCase.message);
      }
    });

    test('拆解服務未就緒或設定缺失：顯示稍後再試文案', () async {
      final cases = [
        'practice_learning_not_ready',
        'config_missing',
      ];

      for (final code in cases) {
        final c = await makeDebriefable();
        api.debriefHandler = (_, {profile}) async =>
            throw PracticeGenerationFailedException(code);

        await c.endPractice();
        final s = c.currentState;

        expect(s.debriefFailed, true);
        expect(s.debriefRetryable, true);
        expect(s.errorMessage, '拆解服務暫時無法使用，請稍後再試。');
      }
    });

    test('拆解網路錯誤：提示網路不穩並保留重試', () async {
      final c = await makeDebriefable();
      api.debriefHandler =
          (_, {profile}) async => throw TimeoutException('timeout');

      await c.endPractice();
      final s = c.currentState;

      expect(s.debriefFailed, true);
      expect(s.debriefRetryable, true);
      expect(s.errorMessage, '網路不穩，拆解卡生成失敗，可以再按一次。');
    });
  });

  // ── 還原既有 session 續聊 ────────────────────────────────────────────────
  group('續聊既有 session', () {
    test('沿用 sessionId、舊訊息與 ai 計數，可直接送（已 revealed）', () async {
      final c = makeControllerFrom(PracticeSession(
        id: 'resume-1',
        createdAt: DateTime(2026, 6, 24, 9, 30),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
        profileId: 'practice_girl_005',
      ));
      expect(c.currentState.drawStatus, PracticeDrawStatus.revealed);
      expect(c.currentState.sessionId, 'resume-1');

      late List<PracticeTurnDto> sentTurns;
      api.sendHandler = (turns, {profile}) async {
        sentTurns = turns;
        return reply(text: '好啊', aiTurnCount: 2, cost: 0);
      };
      await c.sendMessage('那你今天忙嗎');

      expect(sentTurns.map((t) => t.text).toList(), ['嗨', '嗯？', '那你今天忙嗎']);
      expect(c.currentState.aiReplyCount, 2);
      expect(repo.getById('resume-1')!.messages.length, 4);
    });

    for (final mode in <(String, String)>[
      ('beginner', 'practice_girl_005'),
      ('game', 'practice_girl_004'),
    ]) {
      test('${mode.$1} completed session restores only current Debrief version',
          () {
        PracticeSession completed(String id, {String? qualityVersion}) =>
            PracticeSession(
              id: id,
              createdAt: DateTime(2026, 7, 12, 13),
              aiReplyCount: 1,
              messages: const [
                PracticeMessage(role: 'user', text: '早安'),
                PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
              ],
              profileId: mode.$2,
              practiceMode: mode.$1,
              temperatureScore: 30,
              debriefSummary: '具體拆解 ${mode.$1}',
              debriefSuggestedLine: '先接住她今天的安排',
              debriefGamePhaseReached: mode.$1 == 'game' ? '已進到交換安排' : null,
              debriefGameMissedVariable: mode.$1 == 'game' ? '還缺她的投入感' : null,
              debriefGameFailureState: mode.$1 == 'game' ? '目前只停在泛問安排' : null,
              debriefGameNextFirstLine:
                  mode.$1 == 'game' ? '妳今天最期待哪個安排？' : null,
              debriefGameInviteDirection:
                  mode.$1 == 'game' ? '先交換安排，再看邀約窗口' : null,
              debriefQualitySchemaVersion: qualityVersion,
            );

        final legacy = makeControllerFrom(completed('legacy-${mode.$1}'));
        expect(legacy.currentState.sessionComplete, true);
        expect(legacy.currentState.ended, true);
        expect(legacy.currentState.debrief, isNull);
        expect(legacy.currentState.hasRetiredDebrief, true);
        expect(legacy.currentState.canDebrief, false);

        final current = makeControllerFrom(completed(
          'current-${mode.$1}',
          qualityVersion: kPracticeDebriefQualitySchemaVersion,
        ));
        expect(current.currentState.sessionComplete, true);
        expect(current.currentState.ended, true);
        expect(current.currentState.hasRetiredDebrief, false);
        expect(current.currentState.debrief?.suggestedLine, '先接住她今天的安排');
        if (mode.$1 == 'game') {
          expect(current.currentState.debrief?.gameBreakdown?.nextFirstLine,
              '妳今天最期待哪個安排？');
        }
      });
    }

    test('current Game session drops a legacy partial breakdown', () {
      final current = makeControllerFrom(PracticeSession(
        id: 'current-game-partial',
        createdAt: DateTime(2026, 7, 20, 13),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '早安'),
          PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
        ],
        profileId: 'practice_girl_004',
        practiceMode: 'game',
        temperatureScore: 30,
        debriefSummary: '具體拆解 game',
        debriefSuggestedLine: '先接住她今天的安排',
        debriefGameNextFirstLine: '妳今天最期待哪個安排？',
        debriefQualitySchemaVersion: kPracticeDebriefQualitySchemaVersion,
      ));

      expect(current.currentState.debrief, isNotNull);
      expect(current.currentState.debrief?.gameBreakdown, isNull);
    });

    test('provider 進房自動載入最近未拆解場次，略過已拆解紀錄', () async {
      await repo.save(PracticeSession(
        id: 'reviewed-newer',
        createdAt: DateTime(2026, 6, 24, 16),
        aiReplyCount: 1,
        messages: const [PracticeMessage(role: 'user', text: '已拆解')],
        debriefSummary: '已完成',
      ));
      await repo.save(PracticeSession(
        id: 'open-latest',
        createdAt: DateTime(2026, 6, 24, 15, 58),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
      ));

      final container = ProviderContainer(
        overrides: [
          practiceSessionRepositoryProvider.overrideWithValue(repo),
          practiceChatApiServiceProvider.overrideWithValue(api),
          practiceControllerApiFactoryProvider
              .overrideWithValue((_, __) => api),
          practiceDrawDraftStoreProvider.overrideWithValue(draftStore),
          practicePendingHintStoreProvider
              .overrideWithValue(InMemoryPracticePendingHintStore()),
          analysisHistoryRepositoryProvider.overrideWithValue(history),
        ],
      );
      addTearDown(container.dispose);

      final state = container.read(practiceChatControllerProvider);
      expect(state.sessionId, 'open-latest');
      expect(state.drawStatus, PracticeDrawStatus.revealed);
    });

    test('進房沒有任何 open session 也沒 draft → locked（不自動造對象）', () {
      final container = ProviderContainer(
        overrides: [
          practiceSessionRepositoryProvider.overrideWithValue(repo),
          practiceChatApiServiceProvider.overrideWithValue(api),
          practiceControllerApiFactoryProvider
              .overrideWithValue((_, __) => api),
          practiceDrawDraftStoreProvider.overrideWithValue(draftStore),
          practicePendingHintStoreProvider
              .overrideWithValue(InMemoryPracticePendingHintStore()),
          analysisHistoryRepositoryProvider.overrideWithValue(history),
        ],
      );
      addTearDown(container.dispose);

      final state = container.read(practiceChatControllerProvider);
      expect(state.drawStatus, PracticeDrawStatus.locked);
      expect(state.girl, isNull);
    });
  });

  // ── #174／#176 主審第 1 輪 P1-1、P1-2、P2：練習室資料關卡一變（換帳號、開始整理、清不掉、登出），聊天控制器就重建；
  // 關卡沒放行時建出來的控制器讀不到手機上的練習資料；舊控制器晚回來的工作不寫回手機、不交給圖鑑與額度 ──
  group('#176 資料關卡 → 聊天控制器重建、整理中讀不到、舊控制器不寫手機', () {
    late _FakeDataGate gate;
    late int epoch;
    late _RecordingCollection collection;
    late _RecordingSubscriptionNotifier subscription;

    setUp(() {
      gate = _FakeDataGate();
      epoch = 0;
      collection = _RecordingCollection();
      subscription = _RecordingSubscriptionNotifier();
    });

    tearDown(() async {
      await gate.close();
    });

    ProviderContainer makeContainer({List<Override> extra = const []}) {
      final container = ProviderContainer(
        overrides: [
          practiceSessionRepositoryProvider.overrideWithValue(repo),
          practiceChatApiServiceProvider.overrideWithValue(api),
          practiceControllerApiFactoryProvider
              .overrideWithValue((_, __) => api),
          practiceDrawDraftStoreProvider.overrideWithValue(draftStore),
          practicePendingHintStoreProvider
              .overrideWithValue(InMemoryPracticePendingHintStore()),
          practicePendingDrawStoreProvider
              .overrideWithValue(InMemoryPracticePendingDrawStore()),
          practiceAppliedHintStoreProvider
              .overrideWithValue(InMemoryPracticeAppliedHintStore()),
          analysisHistoryRepositoryProvider.overrideWithValue(history),
          practiceDataGateProvider.overrideWithValue(gate),
          practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
          practiceCollectionProvider.overrideWith(() => collection),
          // 圖鑑的主人明確給 null，跟假圖鑑記的主人一樣：不靠 Supabase 沒初始化剛好讀成 null（#186 第 7 件預審 P3-2）。
          practiceCollectionOwnerProvider
              .overrideWith((ref) => Stream.value(null)),
          subscriptionProvider.overrideWith((ref) => subscription),
          ...extra,
        ],
      );
      addTearDown(container.dispose);
      return container;
    }

    Future<void> settle() async {
      for (var i = 0; i < 5; i++) {
        await Future<void>.delayed(Duration.zero);
      }
    }

    PracticeSession openSession(String id) => PracticeSession(
          id: id,
          createdAt: DateTime(2026, 12, 9, 10),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: '嗯？'),
          ],
        );

    List<Override> guideOf(
      FakePracticeGuideServer server, {
      bool Function()? expired,
    }) {
      gate.user = 'user-a';
      gate.set(PracticeDataStatus.ready, owner: 'user-a');
      return [
        ...server.overrides(),
        practiceSessionCredentialsProvider.overrideWithValue(
          () => PracticeSessionCredentials(
            userId: 'user-a',
            accessToken: 't',
            isExpired: expired?.call() ?? false,
          ),
        ),
      ];
    }

    test('首局引導：App 一打開就問過進度，進練習室再問一次', () async {
      final server = FakePracticeGuideServer();
      final container = makeContainer(extra: guideOf(server));
      container.listen(practiceGuideProvider, (_, __) {});
      await settle();
      expect(server.requests, ['sync']);

      container.listen(practiceChatControllerProvider, (_, __) {});
      await settle();
      expect(server.requests, ['sync', 'sync']);
    });

    test('首局引導：進練習室時還沒問過，只問一次', () async {
      final server = FakePracticeGuideServer();
      final container = makeContainer(extra: guideOf(server));
      container.listen(practiceChatControllerProvider, (_, __) {});
      await settle();
      expect(server.requests, ['sync']);
    });

    test('首局引導：登入權杖過期、還在換新時進練習室，不問；換好了補問一次', () async {
      final server = FakePracticeGuideServer();
      var expired = false;
      final container = makeContainer(
        extra: guideOf(server, expired: () => expired),
      );
      container.listen(practiceGuideProvider, (_, __) {});
      await settle();
      expect(server.requests, ['sync']);

      expired = true;
      container.listen(practiceChatControllerProvider, (_, __) {});
      await settle();
      expect(server.requests, ['sync']);
      expect(container.read(practiceGuideProvider).progress, isNotNull,
          reason: '手上的答案照用');

      expired = false;
      final guide = container.read(practiceGuideProvider.notifier);
      guide.askIfUnanswered();
      await settle();
      expect(server.requests, ['sync', 'sync']);
      guide.askIfUnanswered();
      await settle();
      expect(server.requests, ['sync', 'sync'], reason: '補過就不多問');
    });

    test('首局引導：權杖過期時第一次進練習室（進度這時才建立），也不問', () async {
      final server = FakePracticeGuideServer();
      var expired = true;
      final container = makeContainer(
        extra: guideOf(server, expired: () => expired),
      );
      container.listen(practiceChatControllerProvider, (_, __) {});
      await settle();
      expect(server.requests, isEmpty);

      expired = false;
      container.read(practiceGuideProvider.notifier).askIfUnanswered();
      await settle();
      expect(server.requests, ['sync']);
    });

    // #277 主審第 2 輪列的：單獨的補送沒送出去，原本要等下一次同步或下一個動作才重送。
    test('首局引導：權杖過期時走到下一步，補送沒送出去；換好了，登入事件補問時一起補送', () async {
      final server = FakePracticeGuideServer();
      var expired = false;
      final container = makeContainer(
        extra: guideOf(server, expired: () => expired),
      );
      container.listen(practiceGuideProvider, (_, __) {});
      await settle();
      final guide = container.read(practiceGuideProvider.notifier);

      expired = true;
      guide.advanceSetup(PracticeGuideSetupStep.start);
      await settle();
      expect(server.requests, ['sync'], reason: '補送沒送出去');

      expired = false;
      guide.askIfUnanswered();
      await settle();
      expect(server.requests, ['sync', 'sync', 'advance start']);
      expect(server.row('user-a')!.setupStep, PracticeGuideSetupStep.start);

      guide.askIfUnanswered();
      await settle();
      expect(
        server.requests,
        ['sync', 'sync', 'advance start'],
        reason: '補送出去了就不多問',
      );
    });

    test('首局引導：補送有送出去、連不上才失敗的，登入事件不多問，照舊等下一次同步', () async {
      final server = FakePracticeGuideServer();
      final container = makeContainer(extra: guideOf(server));
      container.listen(practiceGuideProvider, (_, __) {});
      await settle();
      final guide = container.read(practiceGuideProvider.notifier);

      server.offline = true;
      guide.advanceSetup(PracticeGuideSetupStep.start);
      await settle();
      expect(server.requests, ['sync', 'advance start']);

      server.offline = false;
      guide.askIfUnanswered();
      await settle();
      expect(server.requests, ['sync', 'advance start']);
    });

    test(
        '換成 B、清理還沒開始就讀（主審點名的順序）：關卡一離開放行控制器就換新，讀不到手機上 A 的場次與翻牌草稿、也接不回 A 的那一場；清完放行給 B 才重讀',
        () async {
      await repo.save(openSession('account-a-open'));
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final before = container.read(practiceChatControllerProvider.notifier);
      expect(container.read(practiceChatControllerProvider).sessionId,
          'account-a-open');

      // B 登入：關卡在任何清理之前就離開放行。手機上還是 A 的場次，還有 A 的翻牌草稿。
      draftStore.save(draftFor('practice_girl_005'));
      gate.user = 'user-b';
      gate.set(PracticeDataStatus.syncing);
      await settle();

      final during = container.read(practiceChatControllerProvider.notifier);
      expect(identical(before, during), isFalse);
      expect(before.mounted, isFalse, reason: '上一個帳號的控制器要丟掉');
      expect(box.containsKey('account-a-open'), isTrue,
          reason: '這時候 A 的場次還在手機上（還沒清）');
      final duringState = container.read(practiceChatControllerProvider);
      expect(duringState.sessionId, isNot('account-a-open'));
      expect(duringState.messages, isEmpty);
      expect(duringState.girl, isNull, reason: 'A 的翻牌草稿也不能讀');
      expect(duringState.drawStatus, PracticeDrawStatus.locked);
      expect(during.resumeSessionById('account-a-open'), isFalse,
          reason: '整理中不能從「最近練習」接回 A 的那一場');

      // 清完、放行給 B。
      await box.clear();
      await draftStore.clear();
      epoch++;
      gate.set(PracticeDataStatus.ready, owner: 'user-b');
      await settle();

      final after = container.read(practiceChatControllerProvider.notifier);
      expect(identical(during, after), isFalse);
      expect(during.mounted, isFalse);
      final state = container.read(practiceChatControllerProvider);
      expect(state.messages, isEmpty);
      expect(state.drawStatus, PracticeDrawStatus.locked);
      expect(after.resumeSessionById('account-a-open'), isFalse);
    });

    test('從「最近練習」續聊只收場次 id：還開著的那一場接上；已經收尾的、找不到的不接（主審第 1 輪 P1-3）', () async {
      await repo.save(PracticeSession(
        id: 'open-old',
        createdAt: DateTime(2026, 12, 9, 8),
        aiReplyCount: 1,
        messages: const [PracticeMessage(role: 'user', text: '舊的那一場')],
      ));
      await repo.save(PracticeSession(
        id: 'closed-1',
        closed: true,
        createdAt: DateTime(2026, 12, 9, 9),
        aiReplyCount: 1,
        messages: const [PracticeMessage(role: 'user', text: '收尾了')],
      ));
      await repo.save(PracticeSession(
        id: 'open-new',
        createdAt: DateTime(2026, 12, 9, 10),
        aiReplyCount: 1,
        messages: const [PracticeMessage(role: 'user', text: '新的那一場')],
      ));
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      expect(
          container.read(practiceChatControllerProvider).sessionId, 'open-new');

      expect(controller.resumeSessionById('closed-1'), isFalse,
          reason: '已經收尾的不接回來聊');
      expect(controller.resumeSessionById('missing'), isFalse);
      expect(
          container.read(practiceChatControllerProvider).sessionId, 'open-new');

      expect(controller.resumeSessionById('open-old'), isTrue);
      final state = container.read(practiceChatControllerProvider);
      expect(state.sessionId, 'open-old');
      expect(state.messages.single.text, '舊的那一場');
    });

    test('清不掉（failed）：控制器讀不到手機上的練習資料；按［再試一次］放行之後才接回', () async {
      await repo.save(openSession('account-a-open'));
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);

      gate.set(PracticeDataStatus.failed);
      await settle();
      final failed = container.read(practiceChatControllerProvider);
      expect(failed.sessionId, isNot('account-a-open'));
      expect(failed.drawStatus, PracticeDrawStatus.locked);
      expect(
        container
            .read(practiceChatControllerProvider.notifier)
            .resumeSessionById('account-a-open'),
        isFalse,
      );

      gate.set(PracticeDataStatus.ready, owner: 'user-a');
      await settle();
      expect(container.read(practiceChatControllerProvider).sessionId,
          'account-a-open');
    });

    test('「最近練習」：關卡沒放行（整理中、清不掉、沒有人登入）就是空的，放行才讀手機', () async {
      await repo.save(openSession('account-a-open'));
      final container = makeContainer();
      final sub = container.listen(recentPracticeSessionsProvider, (_, __) {});
      addTearDown(sub.close);
      expect(sub.read().map((s) => s.id), ['account-a-open']);

      for (final status in [
        PracticeDataStatus.syncing,
        PracticeDataStatus.failed,
        PracticeDataStatus.signedOut,
      ]) {
        gate.set(status);
        await settle();
        expect(sub.read(), isEmpty, reason: '$status');
      }

      gate.set(PracticeDataStatus.ready, owner: 'user-a');
      await settle();
      expect(sub.read().map((s) => s.id), ['account-a-open']);
    });

    test('舊控制器的對話在換帳號（開始整理）之後才回來：不把上一個帳號的場次寫回手機', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      await controller.drawNewPracticeGirl();
      expect(controller.currentState.drawStatus, PracticeDrawStatus.revealed);

      final pendingReply = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => pendingReply.future;
      final sending = controller.sendMessage('嗨');
      await settle();

      // 等回覆的時候換成 B：關卡離開放行（世代往前），接著清手機。
      gate.user = 'user-b';
      gate.set(PracticeDataStatus.syncing);
      await box.clear();
      pendingReply.complete(reply());
      await sending;
      await settle();

      expect(box.isEmpty, isTrue, reason: '剛清掉的場次被寫回去，下一個帳號在「最近練習」會看到');
    });

    test('只清了練習室資料（練習室世代往前、關卡沒變）也算過期：晚回來的對話不寫手機', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      await controller.drawNewPracticeGirl();

      final pendingReply = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => pendingReply.future;
      final sending = controller.sendMessage('嗨');
      await settle();

      epoch++;
      await box.clear();
      pendingReply.complete(reply());
      await sending;
      await settle();

      expect(box.isEmpty, isTrue);
    });

    test('登出時對話還在路上（整條路）：關卡一離開放行控制器就換新，舊的那則晚回來不寫手機、不弄髒新的控制器', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      await controller.drawNewPracticeGirl();

      final pendingReply = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => pendingReply.future;
      final sending = controller.sendMessage('嗨');
      await settle();

      gate.user = null;
      gate.set(PracticeDataStatus.syncing);
      await settle();
      expect(controller.mounted, isFalse, reason: '舊的控制器要丟掉');
      await box.clear();
      await draftStore.clear();
      epoch++;
      gate.set(PracticeDataStatus.signedOut);
      await settle();

      pendingReply.complete(reply());
      await sending;
      await settle();

      expect(box.isEmpty, isTrue);
      final fresh = container.read(practiceChatControllerProvider);
      expect(fresh.messages, isEmpty);
      expect(fresh.drawStatus, PracticeDrawStatus.locked);
    });

    test('沒有換帳號：同一個控制器照常存場次（不影響正常使用）', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      await controller.drawNewPracticeGirl();
      api.sendHandler = (_, {profile}) async => reply();

      await controller.sendMessage('嗨');
      await settle();

      expect(box.values.map((s) => s.id), [controller.currentState.sessionId]);
    });

    test('同一個帳號：翻牌的結果照常加進圖鑑、同步額度', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      api.drawHandler = ({currentProfileId}) async => drawResult(cost: 5);

      await container
          .read(practiceChatControllerProvider.notifier)
          .drawNewPracticeGirl();
      await settle();

      expect(collection.added, ['practice_girl_010']);
      expect(subscription.usageSyncs, hasLength(1));
    });

    test('翻牌結果晚回來時登入已經換成 B（事件還沒到）：不加進 B 的圖鑑、不拿 A 的額度蓋 B 的', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      final pendingDraw = Completer<PracticeDrawResult>();
      api.drawHandler = ({currentProfileId}) => pendingDraw.future;
      final drawing = controller.drawNewPracticeGirl();
      await settle();
      expect(api.drawCallCount, 1);

      gate.user = 'user-b';
      pendingDraw.complete(drawResult(cost: 5));
      await drawing;
      await settle();

      expect(controller.mounted, isTrue, reason: '關卡還沒變，這個控制器還在');
      expect(collection.added, isEmpty);
      expect(subscription.usageSyncs, isEmpty);
    });

    test('練習室資料清過（世代往前、控制器還在）之後翻牌結果才回來：不寫草稿、不加進圖鑑、不同步額度', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      final pendingDraw = Completer<PracticeDrawResult>();
      api.drawHandler = ({currentProfileId}) => pendingDraw.future;
      final drawing = controller.drawNewPracticeGirl();
      await settle();
      expect(api.drawCallCount, 1);

      epoch++;
      pendingDraw.complete(drawResult(cost: 5));
      await drawing;
      await settle();

      expect(controller.mounted, isTrue, reason: '關卡沒變，這個控制器還在');
      expect(draftStore.load(), isNull, reason: '翻牌草稿不能寫進清過的手機');
      expect(collection.added, isEmpty);
      expect(subscription.usageSyncs, isEmpty);
    });

    test('翻牌還在路上關卡就離開放行：控制器馬上丟掉，晚回來的結果不寫草稿、不加進圖鑑、不同步額度', () async {
      final container = makeContainer();
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      final pendingDraw = Completer<PracticeDrawResult>();
      api.drawHandler = ({currentProfileId}) => pendingDraw.future;
      final drawing = controller.drawNewPracticeGirl();
      await settle();
      expect(api.drawCallCount, 1);

      gate.user = 'user-b';
      gate.set(PracticeDataStatus.syncing);
      await settle();
      expect(controller.mounted, isFalse, reason: '關卡一離開放行，上一個帳號的控制器就丟掉');

      pendingDraw.complete(drawResult(cost: 5));
      await drawing;
      await settle();

      expect(draftStore.load(), isNull);
      expect(collection.added, isEmpty);
      expect(subscription.usageSyncs, isEmpty);
    });
  });

  // ── #176 主審第 1 輪 P1-4：每一個請求送出前同步核對帳號。這裡用真的控制器 API（真的 PracticeChatApiService
  // ＋PracticeRequestGuard），只換掉「送出」與「登入狀態」，看請求到底有沒有送出去、帶誰的權杖 ──
  group('#176 送出前核對帳號：換帳號之後才要送的請求不送', () {
    const accountA =
        PracticeSessionCredentials(userId: 'user-a', accessToken: 'token-a');
    const accountB =
        PracticeSessionCredentials(userId: 'user-b', accessToken: 'token-b');
    late _FakeDataGate gate;
    late List<_SentRequest> sent;
    late PracticeSessionCredentials? credentials;
    late _GatedPendingHintStore pendingHints;
    late _GatedPendingDebriefStore pendingDebriefs;
    late int epoch;

    setUp(() {
      gate = _FakeDataGate();
      sent = [];
      credentials = accountA;
      pendingHints = _GatedPendingHintStore();
      pendingDebriefs = _GatedPendingDebriefStore();
      epoch = 0;
    });

    tearDown(() async {
      await gate.close();
    });

    // 假的伺服器一律回 500：請求失敗沒關係，這裡只看有沒有送出去、帶誰的權杖。
    Future<PracticeInvokeResponse> send(
      String functionName, {
      required Map<String, dynamic> body,
      required String accessToken,
    }) async {
      sent.add(_SentRequest(functionName, body, accessToken));
      return const PracticeInvokeResponse(status: 500, data: {'error': 'x'});
    }

    ProviderContainer makeContainer() {
      final container = ProviderContainer(
        overrides: [
          practiceSessionRepositoryProvider.overrideWithValue(repo),
          practiceChatApiServiceProvider.overrideWithValue(api),
          practiceAuthorizedInvokerProvider.overrideWithValue(send),
          practiceSessionCredentialsProvider
              .overrideWithValue(() => credentials),
          practiceDataGateProvider.overrideWithValue(gate),
          practiceDrawDraftStoreProvider.overrideWithValue(draftStore),
          practicePendingHintStoreProvider.overrideWithValue(pendingHints),
          practicePendingDrawStoreProvider
              .overrideWithValue(InMemoryPracticePendingDrawStore()),
          practiceAppliedHintStoreProvider
              .overrideWithValue(InMemoryPracticeAppliedHintStore()),
          practicePendingDebriefStoreProvider
              .overrideWithValue(pendingDebriefs),
          practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
          analysisHistoryRepositoryProvider.overrideWithValue(history),
        ],
      );
      addTearDown(container.dispose);
      return container;
    }

    Iterable<_SentRequest> sentWithMode(String mode) =>
        sent.where((request) => request.body['mode'] == mode);

    Iterable<_SentRequest> formalHints() => sentWithMode('hint')
        .where((request) => request.body['prefetch'] == false);

    PracticeChatController controllerOf(ProviderContainer container) {
      final sub = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(sub.close);
      return container.read(practiceChatControllerProvider.notifier);
    }

    /// A 還沒收尾的新手場（一則 AI 回覆）：可以要提示、可以結束拿拆解卡。
    Future<void> saveAssistedOpenSession(String id) => repo.save(
          PracticeSession(
            id: id,
            createdAt: DateTime(2026, 12, 9, 12),
            aiReplyCount: 1,
            messages: const [
              PracticeMessage(role: 'user', text: '嗨'),
              PracticeMessage(role: 'ai', text: '嗯？'),
            ],
            profileId: 'practice_girl_005',
            practiceMode: 'beginner',
            temperatureScore: 30,
            familiarityScore: 0,
            relationshipStageLabel: '建立熟悉中',
            hintUsedCount: 0,
          ),
        );

    test('同一個帳號：翻牌照常送出，帶 A 的權杖', () async {
      final controller = controllerOf(makeContainer());
      await controller.drawNewPracticeGirl();
      expect(
          sentWithMode('draw_profile').map((s) => s.accessToken), ['token-a']);
    });

    // 控制器一建立就用 A 的權杖問一次首局引導進度，那是換帳號之前的事；下面三個只看翻牌有沒有送。
    test('登入已經換成 B（事件還沒到、關卡還沒變）：A 的控制器翻牌不送', () async {
      final controller = controllerOf(makeContainer());
      credentials = accountB;
      await controller.drawNewPracticeGirl();
      expect(sentWithMode('draw_profile'), isEmpty);
      expect(controller.currentState.drawStatus, PracticeDrawStatus.error);
    });

    test('登入狀態不見了（沒有人登入）：翻牌不送', () async {
      final controller = controllerOf(makeContainer());
      credentials = null;
      await controller.drawNewPracticeGirl();
      expect(sentWithMode('draw_profile'), isEmpty);
    });

    test('關卡已經離開放行、舊控制器還沒換新：就算登入的還是 A，舊控制器的請求也不送', () async {
      final controller = controllerOf(makeContainer());
      gate.set(PracticeDataStatus.syncing);
      await controller.drawNewPracticeGirl();
      expect(sentWithMode('draw_profile'), isEmpty);
    });

    test('對話：A 照常送出帶 A 的權杖；換成 B 之後 A 的那一場送不出去', () async {
      await saveAssistedOpenSession('account-a-open');
      final controller = controllerOf(makeContainer());
      expect(controller.currentState.sessionId, 'account-a-open');

      await controller.sendMessage('在嗎');
      expect(sentWithMode('chat').map((s) => s.accessToken), ['token-a']);

      credentials = accountB;
      await controller.sendMessage('還在嗎');
      expect(sentWithMode('chat'), hasLength(1), reason: '換成 B 之後不送');
    });

    test('正式提示：待重送紀錄存完之後、送出之前換成 B（主審點名的路）→ 不送', () async {
      await saveAssistedOpenSession('account-a-hint');
      final controller = controllerOf(makeContainer());

      final hinting = controller.requestHint();
      await pendingHints.saveStarted.future;
      credentials = accountB;
      pendingHints.release.complete();
      await hinting;

      expect(formalHints(), isEmpty);
    });

    test('正式提示：同一個帳號存完紀錄照常送出，帶 A 的權杖', () async {
      await saveAssistedOpenSession('account-a-hint');
      final controller = controllerOf(makeContainer());

      final hinting = controller.requestHint();
      await pendingHints.saveStarted.future;
      pendingHints.release.complete();
      await hinting;

      expect(formalHints().map((s) => s.accessToken), ['token-a']);
    });

    test('拆解卡：待重送紀錄存完之後、送出之前換成 B（主審點名的路）→ 不送', () async {
      await saveAssistedOpenSession('account-a-debrief');
      final controller = controllerOf(makeContainer());

      final ending = controller.endPractice();
      await pendingDebriefs.saveStarted.future;
      credentials = accountB;
      pendingDebriefs.release.complete();
      await ending;

      expect(sentWithMode('debrief'), isEmpty);
    });

    test('練習室資料清過（世代往前、控制器還在）之後才結束：拆解卡的待重送紀錄寫不進手機，也不送', () async {
      await saveAssistedOpenSession('account-a-debrief');
      final controller = controllerOf(makeContainer());
      epoch++;
      pendingDebriefs.release.complete();

      await controller.endPractice();

      // 待重送紀錄跟其他存檔一樣經過這個控制器的關：過期了寫不進去，上一個帳號的紀錄不會留在手機上。
      expect(pendingDebriefs.saveStarted.isCompleted, isFalse);
      expect(pendingDebriefs.load(), isNull);
      expect(sentWithMode('debrief'), isEmpty);
    });

    test('拆解卡：同一個帳號存完紀錄照常送出，帶 A 的權杖', () async {
      await saveAssistedOpenSession('account-a-debrief');
      final controller = controllerOf(makeContainer());

      final ending = controller.endPractice();
      await pendingDebriefs.saveStarted.future;
      pendingDebriefs.release.complete();
      await ending;

      expect(sentWithMode('debrief').map((s) => s.accessToken), ['token-a']);
    });
  });

  // ── #174 預審 P3-4／#176 主審第 1 輪：真的串起來。Hive、資料關卡（PracticeDataGate＋真的資料主人紀錄＋
  // StorageService.clearPracticeRoomState）、世代與各個 store 的 provider 都用真的，只換掉 API（控制器 API 工廠換成
  // 假的）與練習紀錄（記憶體版）。登出或換帳號之後先停在「手機清了、關卡還沒放行」，再讓舊控制器的工作晚回來：
  // 每一種寫手機的地方都不能把上一個帳號的資料寫回去。
  group('#176 真的串起來：資料關卡清手機、舊控制器晚回來不寫、清到一半重開也會清', () {
    late Box<PracticeSession> sessions;
    late Box<dynamic> settings;
    late Box<dynamic> feedSnapshots;
    late StreamController<AuthState> auth;
    late Completer<void> clearDone;
    late Future<void> Function() holdClear;
    late String? user;
    late int clears;
    late PracticeDataGate gate;

    /// 這一組用真的 Hive（寫檔案）。送出請求前要先把待重送紀錄寫進檔案、清理要等檔案清完，
    /// 這些檔案 IO 什麼時候完成不看 event loop 轉幾圈：CI 機器慢的時候，固定轉 5 圈常常還沒寫完
    /// （#176 CI：提示還沒送出就檢查，送出次數是 0）。要等「已經發生」的事就等到它成立，最多 5 秒；
    /// 逾時不在這裡報錯，交給後面的 expect 報出來。
    Future<void> waitFor(bool Function() condition) async {
      final deadline = DateTime.now().add(const Duration(seconds: 5));
      while (!condition() && DateTime.now().isBefore(deadline)) {
        await Future<void>.delayed(const Duration(milliseconds: 1));
      }
    }

    Future<PracticeDataGate> startGate() => PracticeDataGate.start(
          authStateChanges: auth.stream,
          currentUserId: () => user,
          ownerStore:
              HivePracticeDataOwnerStore(() => StorageService.settingsBox),
          // 真的清；清完之前先擋著，好檢查「手機清了、關卡還沒放行」那一段。
          clear: () async {
            clears++;
            await StorageService.clearPracticeRoomState();
            await holdClear();
          },
        );

    setUp(() async {
      sessions = await Hive.openBox<PracticeSession>('practice_sessions');
      settings = await Hive.openBox(AppConstants.settingsBox);
      // 「她們的動態」首頁快照自己的盒子：清練習室資料時一起清（快照那一列）。
      feedSnapshots =
          await Hive.openBox(AppConstants.practiceCircleFeedSnapshotBox);
      auth = StreamController<AuthState>.broadcast();
      clearDone = Completer<void>();
      holdClear = () => clearDone.future;
      user = 'user-a';
      clears = 0;
      // 新裝的手機沒有資料主人紀錄：歸給現在登入的 A，不清。啟動不等比對做完（記主人要寫 Hive），等它放行。
      gate = await startGate();
      await waitFor(() => gate.access.isReady);
      expect(gate.access.isReady, isTrue);
      expect(gate.access.ownerId, 'user-a');
      expect(clears, 0);
    });

    tearDown(() async {
      if (!clearDone.isCompleted) clearDone.complete();
      holdClear = () async {};
      await gate.waitUntilSettled().catchError((Object _) {});
      await gate.dispose();
      await auth.close();
      await sessions.deleteFromDisk();
      await settings.deleteFromDisk();
      await feedSnapshots.deleteFromDisk();
    });

    ProviderContainer makeContainer() {
      final container = ProviderContainer(
        overrides: [
          practiceChatApiServiceProvider.overrideWithValue(api),
          practiceControllerApiFactoryProvider
              .overrideWithValue((_, __) => api),
          analysisHistoryRepositoryProvider.overrideWithValue(history),
        ],
      );
      addTearDown(container.dispose);
      return container;
    }

    Future<void> settle() async {
      for (var i = 0; i < 5; i++) {
        await Future<void>.delayed(Duration.zero);
      }
    }

    /// 練習室存在 settings box 的紀錄（草稿、翻牌與提示的待重送紀錄、套用過的提示）。資料主人紀錄不算：
    /// 它記的是「手機上這份練習資料是誰的」，清理不會刪它。
    List<String> practiceKeys() => settings.keys
        .whereType<String>()
        .where((key) =>
            key.startsWith('practice_') &&
            key != HivePracticeDataOwnerStore.storageKey)
        .toList();

    String? recordedOwner() =>
        HivePracticeDataOwnerStore(() => StorageService.settingsBox).read();

    PracticeSession openSession(String id) => PracticeSession(
          id: id,
          createdAt: DateTime(2026, 12, 8, 21),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: '嗯？'),
          ],
        );

    /// 登出（設定頁、分析頁「重新登入」、登入過期都一樣）：關卡馬上離開放行；手機清好了，清理還沒結束。
    Future<void> signOutAndHoldClear() async {
      user = null;
      auth.add(AuthState(AuthChangeEvent.signedOut, null));
      // Hive 的 clear() 要等檔案清完，才把記憶體裡的資料拿掉。
      await waitFor(() => sessions.isEmpty && practiceKeys().isEmpty);
      expect(sessions.isEmpty, isTrue);
      expect(practiceKeys(), isEmpty);
      expect(gate.access.isReady, isFalse, reason: '清理還沒結束，關卡不放行');
    }

    test('接線：provider 拿到的是 App 啟動的那個關卡；控制器看練習室資料的世代，清練習室就往前、任務卡用的世代不動',
        () async {
      final container = makeContainer();
      expect(identical(container.read(practiceDataGateProvider), gate), isTrue);
      final readEpoch = container.read(practiceLocalDataEpochProvider);
      final before = readEpoch();
      final localBefore = StorageService.localDataEpoch;

      await StorageService.clearPracticeRoomState();

      expect(readEpoch(), before + 1);
      expect(StorageService.localDataEpoch, localBefore);
    });

    test('對話還在路上就登出：關卡一離開放行舊控制器就丟掉、「最近練習」馬上變空；舊的那則晚回來不把場次、提示的待重送紀錄寫回去',
        () async {
      await PracticeSessionRepository(sessions).save(PracticeSession(
        id: 'account-a-old',
        createdAt: DateTime(2026, 12, 8, 21),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
        closed: true,
      ));
      final container = makeContainer();
      final chat = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(chat.close);
      final recent =
          container.listen(recentPracticeSessionsProvider, (_, __) {});
      addTearDown(recent.close);
      expect(recent.read().map((s) => s.id), ['account-a-old']);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      await controller.drawNewPracticeGirl();
      // 新手模式：每回一則就先把提示抓好，會寫提示的待重送紀錄。
      await controller.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply();
      await controller.sendMessage('嗨');
      // 回完一則，背景會先把提示抓好：等它真的送出去（待重送紀錄已經寫進檔案）再往下。
      await waitFor(() => api.prefetchHintCallCount == 1);
      expect(api.prefetchHintCallCount, 1);

      final pendingReply = Completer<PracticeChatReply>();
      var sent = false;
      api.sendHandler = (_, {profile}) {
        sent = true;
        return pendingReply.future;
      };
      final sending = controller.sendMessage('在幹嘛');
      await waitFor(() => sent && practiceKeys().isNotEmpty);
      expect(sent, isTrue, reason: '登出時這則要還在路上');
      expect(sessions.length, 2);
      expect(practiceKeys(), isNotEmpty);

      await signOutAndHoldClear();
      await settle();
      expect(controller.mounted, isFalse, reason: '關卡一離開放行（還在清），上一個帳號的控制器就丟掉');
      expect(recent.read(), isEmpty, reason: '整理中「最近練習」就是空的');

      pendingReply.complete(reply(aiTurnCount: 2));
      await sending;
      await settle();
      expect(sessions.isEmpty, isTrue, reason: '剛清掉的場次被寫回去，下一個帳號在「最近練習」會看到');
      expect(practiceKeys(), isEmpty, reason: '提示的待重送紀錄不能留在清過的手機上');

      clearDone.complete();
      await waitFor(() => gate.access.status == PracticeDataStatus.signedOut);
      expect(gate.access.status, PracticeDataStatus.signedOut);
      expect(recordedOwner(), '', reason: '清乾淨了，誰都不是');
      final fresh = container.read(practiceChatControllerProvider);
      expect(fresh.messages, isEmpty);
      expect(fresh.drawStatus, PracticeDrawStatus.locked);
      expect(recent.read(), isEmpty);
      expect(clears, 1);
    });

    test('翻牌還在路上就登出：晚回來的結果不留翻牌草稿與待重送紀錄', () async {
      final container = makeContainer();
      final chat = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(chat.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      final pendingDraw = Completer<PracticeDrawResult>();
      api.drawHandler = ({currentProfileId}) => pendingDraw.future;
      final drawing = controller.drawNewPracticeGirl();
      await waitFor(() => api.drawCallCount == 1 && practiceKeys().isNotEmpty);
      expect(api.drawCallCount, 1, reason: '登出時翻牌要還在路上');
      expect(practiceKeys(), isNotEmpty);

      await signOutAndHoldClear();

      pendingDraw.complete(drawResult(freeAllowance: 3, freeRemaining: 2));
      await drawing;
      await settle();
      expect(practiceKeys(), isEmpty, reason: '翻牌草稿不能留在清過的手機上');
      expect(controller.mounted, isFalse);
    });

    test('提示還在路上就登出：晚回來的提示不寫成「套用過的提示」', () async {
      final container = makeContainer();
      final chat = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(chat.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      await controller.drawNewPracticeGirl();
      await controller.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply();
      await controller.sendMessage('嗨');
      await waitFor(() => api.prefetchHintCallCount == 1);
      expect(api.prefetchHintCallCount, 1);

      final pendingHint = Completer<PracticeHintResult>();
      api.hintHandler = (_, {profile}) => pendingHint.future;
      final hinting = controller.requestHint();
      await waitFor(() => api.hintCallCount == 1);
      expect(api.hintCallCount, 1, reason: '登出時提示要還在路上');

      await signOutAndHoldClear();

      pendingHint.complete(hintResult(requestId: api.lastHintRequestId));
      await hinting;
      await settle();
      expect(practiceKeys(), isEmpty, reason: '上一個帳號的提示不能留在清過的手機上');
    });

    test('拆解卡還在路上就登出：晚回來的拆解卡不寫場次，也不留練習紀錄', () async {
      final container = makeContainer();
      final chat = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(chat.close);
      final controller =
          container.read(practiceChatControllerProvider.notifier);
      await controller.drawNewPracticeGirl();
      await controller.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            temperature: const PracticeTemperature(
              score: 38,
              delta: 8,
              band: 'cold',
              reason: '有具體延伸話題',
              familiarityScore: 12,
              familiarityDelta: 12,
              stageLabel: '破冰',
            ),
          );
      await controller.sendMessage('嗨');
      await waitFor(() => api.prefetchHintCallCount == 1);
      expect(api.prefetchHintCallCount, 1);

      final pendingDebrief = Completer<PracticeDebrief>();
      var requested = false;
      api.debriefHandler = (_, {profile}) {
        requested = true;
        return pendingDebrief.future;
      };
      final ending = controller.endPractice();
      await waitFor(() => requested);
      expect(requested, isTrue, reason: '登出時拆解卡要還在路上');

      await signOutAndHoldClear();

      pendingDebrief.complete(const PracticeDebrief(
        summary: '整體不錯',
        strengths: ['開場自然'],
        watchouts: [],
        suggestedLine: '下次直接約她',
        vibe: '暖',
      ));
      await ending;
      await settle();
      expect(sessions.isEmpty, isTrue);
      expect(history.events, isEmpty,
          reason: '清過之後不補寫練習紀錄（刪帳號剛把練習紀錄清掉，不能再留下這一筆）');
    });

    test('沒登出就換成 B（登入過期後用別的帳號登入）：先清才放行給 B；清的途中讀不到 A 的場次', () async {
      await PracticeSessionRepository(sessions)
          .save(openSession('account-a-open'));
      final container = makeContainer();
      final chat = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(chat.close);
      final recent =
          container.listen(recentPracticeSessionsProvider, (_, __) {});
      addTearDown(recent.close);
      expect(chat.read().sessionId, 'account-a-open');

      user = 'user-b';
      auth.add(AuthState(AuthChangeEvent.signedIn, null));
      await settle();
      expect(gate.access.isReady, isFalse);
      expect(chat.read().sessionId, isNot('account-a-open'));
      expect(chat.read().messages, isEmpty);
      expect(recent.read(), isEmpty);
      expect(recordedOwner(), PracticeDataOwnerStore.unknownOwner,
          reason: '清之前先記成不知道是誰的；清完之前不會記成 B');

      clearDone.complete();
      await waitFor(() => gate.access.isReady);
      expect(gate.access.ownerId, 'user-b');
      expect(recordedOwner(), 'user-b');
      expect(sessions.isEmpty, isTrue);
      expect(chat.read().sessionId, isNot('account-a-open'));
      expect(recent.read(), isEmpty);
      expect(clears, 1);
    });

    test('清到一半 App 被收掉、重開時登入的是 B（主審點名的順序）：資料主人記成「不知道是誰的」，重開先清才放行給 B',
        () async {
      await PracticeSessionRepository(sessions)
          .save(openSession('account-a-open'));
      // 這一次的清理永遠停在半路（App 被收掉）：清完之後的事都不會發生。
      holdClear = () => Completer<void>().future;
      user = 'user-b';
      auth.add(AuthState(AuthChangeEvent.signedIn, null));
      await waitFor(() => clears == 1);
      expect(recordedOwner(), PracticeDataOwnerStore.unknownOwner,
          reason: '清之前先記成不知道是誰的；清完之前不會記成 B');
      await gate.dispose();
      // 清到一半：當作 A 的場次還留在手機上。
      await PracticeSessionRepository(sessions)
          .save(openSession('account-a-open'));

      // 重開 App：登入的是 B。
      holdClear = () async {};
      gate = await startGate();
      await waitFor(() => gate.access.isReady);
      expect(clears, 2, reason: '資料主人不知道是誰的：先清');
      expect(gate.access.isReady, isTrue);
      expect(gate.access.ownerId, 'user-b');
      expect(recordedOwner(), 'user-b');
      expect(sessions.isEmpty, isTrue);

      final container = makeContainer();
      final chat = container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(chat.close);
      final recent =
          container.listen(recentPracticeSessionsProvider, (_, __) {});
      addTearDown(recent.close);
      expect(chat.read().sessionId, isNot('account-a-open'));
      expect(recent.read(), isEmpty);
    });
  });

  // ── 方案換了就重抓翻牌額度（2026-10-30 dogfood：剛買 Essential 又被送回付費頁）──
  group('方案換了 → provider 重抓這一窗的翻牌額度', () {
    late _SwitchableSubscriptionNotifier subscription;

    Future<void> settle() async {
      for (var i = 0; i < 5; i++) {
        await Future<void>.delayed(Duration.zero);
      }
    }

    ProviderContainer makeContainer() {
      subscription = _SwitchableSubscriptionNotifier(const SubscriptionState());
      final container = ProviderContainer(
        overrides: [
          practiceSessionRepositoryProvider.overrideWithValue(repo),
          practiceChatApiServiceProvider.overrideWithValue(api),
          practiceControllerApiFactoryProvider
              .overrideWithValue((_, __) => api),
          practiceDrawDraftStoreProvider.overrideWithValue(draftStore),
          practicePendingHintStoreProvider
              .overrideWithValue(InMemoryPracticePendingHintStore()),
          analysisHistoryRepositoryProvider.overrideWithValue(history),
          subscriptionProvider.overrideWith((ref) => subscription),
        ],
      );
      addTearDown(container.dispose);
      return container;
    }

    test('免費翻完被 402 鎖住，買了 Essential → 自動重抓、解除鎖', () async {
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawUpgradeRequiredException(
            freeAllowance: 1,
            extraCostMessages: 0,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      api.statusHandler = () async => (
            freeAllowance: 5,
            freeUsed: 1,
            freeRemaining: 4,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final container = makeContainer();
      final keepAlive =
          container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(keepAlive.close);
      await container
          .read(practiceChatControllerProvider.notifier)
          .drawNewPracticeGirl();
      await settle();
      expect(
        container.read(practiceChatControllerProvider).drawUpgradeRequired,
        true,
      );
      final before = api.statusCallCount;

      subscription.switchTo(const SubscriptionState(
        tier: SubscriptionTierHelper.essential,
        monthlyLimit: 800,
        dailyLimit: 120,
      ));
      await settle();

      expect(api.statusCallCount, before + 1);
      final s = container.read(practiceChatControllerProvider);
      expect(s.drawUpgradeRequired, false);
      expect(s.errorMessage, isNull);
      expect(s.drawFreeRemaining, 4);
      expect(
        container
            .read(practiceChatControllerProvider.notifier)
            .drawQuotaUnconfirmed,
        false,
      );
    });

    test('方案沒換（只有用量數字變）→ 不重抓', () async {
      api.statusHandler = () async => (
            freeAllowance: 0,
            freeUsed: 0,
            freeRemaining: 0,
            extraCostMessages: null,
            extraRemaining: null,
            nextResetAt: '2999-01-01T04:00:00.000Z',
          );
      final container = makeContainer();
      final keepAlive =
          container.listen(practiceChatControllerProvider, (_, __) {});
      addTearDown(keepAlive.close);
      await settle();
      final before = api.statusCallCount;

      subscription.switchTo(const SubscriptionState(dailyMessagesUsed: 3));
      await settle();

      expect(api.statusCallCount, before);
    });
  });

  // ── 續玩 metadata 流穿 ───────────────────────────────────────────────────
  group('續玩 metadata 流穿', () {
    PracticeChatController resumeR2() => makeControllerFrom(PracticeSession(
          id: 'sess-r2',
          createdAt: DateTime(2026, 6, 24, 9, 30),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: '嗯？'),
          ],
          roundIndex: 2,
          visiblePracticeThreadId: 'thread-x',
          profileId: 'practice_girl_005',
        ));

    test('既存 roundIndex/threadId 續聊：照原值還原', () {
      final c = resumeR2();
      expect(c.currentState.roundIndex, 2);
      expect(c.currentState.visiblePracticeThreadId, 'thread-x');
    });

    test('sendMessage 帶上 state 的 roundIndex 與 visiblePracticeThreadId',
        () async {
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 48,
              delta: 4,
              band: 'cold',
              reason: 'steady',
            ),
            hintUsedCount: 0,
          );
      final c = resumeR2();
      await c.sendMessage('在嗎');
      expect(api.lastRoundIndex, 2);
      expect(api.lastVisibleThreadId, 'thread-x');
    });

    test('endPractice 帶上 state 的 roundIndex 與 visiblePracticeThreadId',
        () async {
      api.sendHandler = (_, {profile}) async => reply(cost: 0);
      final c = resumeR2();
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: 'x',
            strengths: [],
            watchouts: [],
            suggestedLine: 'y',
            vibe: '中性',
          );
      await c.endPractice();
      expect(api.lastDebriefRoundIndex, 2);
      expect(api.lastDebriefThreadId, 'thread-x');
    });
  });

  // ── 續玩同一位（continueWithSamePartner）─────────────────────────────────
  group('續玩同一位', () {
    test('付費續玩：新 sessionId、roundIndex+1、threadId 不變、訊息保留、aiReplyCount 歸 0', () {
      final c = makeControllerFrom(round1Done());
      final oldSessionId = c.currentState.sessionId;

      c.continueWithSamePartner(isPaid: true);
      final s = c.currentState;

      expect(s.sessionId, isNot(oldSessionId));
      expect(s.roundIndex, 2);
      expect(s.visiblePracticeThreadId, 'round1');
      expect(s.messages.map((m) => m.text).toList(), ['嗨', '嗯？']);
      expect(s.aiReplyCount, 0);
      expect(s.drawStatus, PracticeDrawStatus.revealed);
      expect(s.canRequestHint, false);
    });

    test('付費續玩：清掉 debrief/ended/sessionComplete，可再聊', () {
      final c = makeControllerFrom(round1Done());
      expect(c.currentState.canSend, false);

      c.continueWithSamePartner(isPaid: true);
      final s = c.currentState;

      expect(s.debrief, isNull);
      expect(s.ended, false);
      expect(s.sessionComplete, false);
      expect(s.canSend, true);
    });

    test('Free 續玩：只設 upgradeRequired，不動 session/messages/round，不走 draw', () {
      final c = makeControllerFrom(round1Done());
      final before = c.currentState;

      c.continueWithSamePartner(isPaid: false);
      final s = c.currentState;

      expect(s.upgradeRequired, true);
      expect(s.quotaExceeded, false);
      expect(s.sessionId, before.sessionId);
      expect(s.roundIndex, before.roundIndex);
      expect(s.messages, before.messages);
      expect(api.drawCallCount, 0);
    });

    // 被她封鎖收尾、也看過拆解的那一場：接著聊會帶著她那則「已封鎖」，新的一段一開始就鎖住
    // 輸入、aiReplyCount 歸 0 也進不了拆解。拆解卡不給這顆按鈕，controller 也不接。
    PracticeSession blockedDone() => PracticeSession(
          id: 'blocked1',
          createdAt: DateTime(2026, 6, 24, 9),
          aiReplyCount: 3,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: kPracticeBlockedReplyText),
          ],
          roundIndex: 1,
          visiblePracticeThreadId: 'blocked1',
          profileId: 'practice_girl_005',
          debriefSummary: '她封鎖你了',
          debriefStrengths: const ['開場好'],
          debriefSuggestedLine: '下次慢一點',
          debriefVibe: '冷',
          debriefQualitySchemaVersion: kPracticeDebriefQualitySchemaVersion,
        );

    test('被她封鎖的那一場：付費續玩什麼都不做，不開新的一段、拆解卡留著', () {
      final c = makeControllerFrom(blockedDone());
      final before = c.currentState;
      expect(before.partnerBlocked, isTrue);
      expect(before.debrief, isNotNull);

      c.continueWithSamePartner(isPaid: true);
      final s = c.currentState;

      expect(s.sessionId, before.sessionId);
      expect(s.roundIndex, 1);
      expect(s.aiReplyCount, 3);
      expect(s.messages, before.messages);
      expect(s.debrief, isNotNull);
      expect(s.upgradeRequired, isFalse);
      expect(api.drawCallCount, 0);
    });

    test('被她封鎖的那一場：Free 也不出升級提示（升級了也接不下去）', () {
      final c = makeControllerFrom(blockedDone());
      final before = c.currentState;

      c.continueWithSamePartner(isPaid: false);
      final s = c.currentState;

      expect(s.upgradeRequired, isFalse);
      expect(s.continueUpgradeRequired, isFalse);
      expect(s.errorMessage, isNull);
      expect(s.sessionId, before.sessionId);
      expect(s.debrief, isNotNull);
    });

    test('roundIndex 第 3 輪後仍可付費續玩到第 4 輪', () {
      final c = makeControllerFrom(PracticeSession(
        id: 'round3',
        createdAt: DateTime(2026, 6, 24, 9),
        aiReplyCount: 5,
        messages: const [PracticeMessage(role: 'user', text: '嗨')],
        roundIndex: 3,
        visiblePracticeThreadId: 'thread-orig',
        profileId: 'practice_girl_005',
        debriefSummary: '結束',
      ));
      final before = c.currentState;

      c.continueWithSamePartner(isPaid: true);
      expect(c.currentState.sessionId, isNot(before.sessionId));
      expect(c.currentState.roundIndex, 4);
      expect(c.currentState.visiblePracticeThreadId, 'thread-orig');
      expect(c.currentState.messages, before.messages);
      expect(c.currentState.canSend, true);
    });

    test('續玩後送訊息：送出完整累積 thread、API 收到 roundIndex+1 與原 threadId', () async {
      final r1 = round1Done();
      await repo.save(r1);
      final c = makeControllerFrom(r1);
      c.continueWithSamePartner(isPaid: true);
      final newSessionId = c.currentState.sessionId;

      late List<PracticeTurnDto> sentTurns;
      api.sendHandler = (turns, {profile}) async {
        sentTurns = turns;
        return reply();
      };
      await c.sendMessage('我們再聊聊');

      expect(sentTurns.map((t) => t.text).toList(), ['嗨', '嗯？', '我們再聊聊']);
      expect(api.lastRoundIndex, 2);
      expect(api.lastVisibleThreadId, 'round1');
      expect(repo.getById(newSessionId), isNotNull);
      expect(repo.getById('round1'), isNotNull);
    });

    test('paid continuation forwards last partner state seed on first send',
        () async {
      final c = makeControllerFrom(PracticeSession(
        id: 'seed-round1',
        createdAt: DateTime(2026, 6, 24, 9),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: 'hi'),
          PracticeMessage(
            role: 'ai',
            text: 'hello',
            mood: 'guarded',
            innerThought: '他剛剛有點急，我想先看他穩不穩。',
          ),
        ],
        roundIndex: 1,
        visiblePracticeThreadId: 'seed-round1',
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 44,
        familiarityScore: 30,
        debriefSummary: 'done',
      ));
      c.continueWithSamePartner(isPaid: true);
      expect(c.currentState.canRequestHint, false);

      api.sendHandler = (_, {profile}) async => reply(cost: 0);
      await c.sendMessage('那我慢一點問');

      expect(api.lastContinuationPartnerState?.mood, 'guarded');
      expect(c.currentState.canRequestHint, true);
      expect(
        api.lastContinuationPartnerState?.innerThought,
        '他剛剛有點急，我想先看他穩不穩。',
      );
    });

    test('長 thread 送訊息：local 保留全歷史，API 只收近期 turns 與 memorySummary', () async {
      final longMessages = <PracticeMessage>[];
      for (var i = 0; i < 70; i++) {
        longMessages.add(PracticeMessage(
          role: 'user',
          text: i == 0 ? '舊使用者訊息 $i S__42795075.jpg' : '舊使用者訊息 $i',
        ));
        longMessages.add(PracticeMessage(role: 'ai', text: '舊 AI 回覆 $i'));
      }
      final c = makeControllerFrom(PracticeSession(
        id: 'long-thread',
        createdAt: DateTime(2026, 6, 24, 9),
        aiReplyCount: 20,
        messages: longMessages,
        roundIndex: 5,
        visiblePracticeThreadId: 'thread-long',
        profileId: 'practice_girl_005',
        debriefSummary: '前一段結束',
      ));
      c.continueWithSamePartner(isPaid: true);

      late List<PracticeTurnDto> sentTurns;
      api.sendHandler = (turns, {profile}) async {
        sentTurns = turns;
        return reply();
      };
      await c.sendMessage('新的第六輪訊息');

      expect(c.currentState.messages.length, 142);
      expect(sentTurns.length, lessThan(c.currentState.messages.length));
      expect(sentTurns.last.text, '新的第六輪訊息');
      expect(sentTurns.any((turn) => turn.text == '舊使用者訊息 0'), false);
      expect(api.lastMemorySummary, contains('舊使用者訊息 0'));
      expect(api.lastMemorySummary, contains('舊 AI 回覆 0'));
      expect(api.lastMemorySummary, contains('舊使用者訊息 30'));
      expect(api.lastMemorySummary, contains('[image concept omitted]'));
      expect(api.lastMemorySummary, isNot(contains('S__42795075.jpg')));
      expect(api.lastRoundIndex, 6);
      expect(api.lastVisibleThreadId, 'thread-long');
    });

    test('長 thread hint/debrief：API 收到近期 turns 與 memorySummary', () async {
      final longMessages = <PracticeMessage>[];
      for (var i = 0; i < 70; i++) {
        longMessages.add(PracticeMessage(role: 'user', text: '舊使用者訊息 $i'));
        longMessages.add(PracticeMessage(role: 'ai', text: '舊 AI 回覆 $i'));
      }
      final c = makeControllerFrom(PracticeSession(
        id: 'long-beginner-thread',
        createdAt: DateTime(2026, 6, 24, 9),
        aiReplyCount: 19,
        messages: longMessages,
        roundIndex: 4,
        visiblePracticeThreadId: 'thread-long-beginner',
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 58,
        familiarityScore: 45,
        relationshipStageLabel: '可以聊個人',
      ));

      late List<PracticeTurnDto> hintTurns;
      api.hintHandler = (turns, {profile}) async {
        hintTurns = turns;
        return hintResult();
      };
      await c.requestHint();

      expect(hintTurns.length, lessThan(c.currentState.messages.length));
      expect(api.lastHintMemorySummary, contains('舊使用者訊息 0'));
      expect(api.lastHintMemorySummary, contains('舊使用者訊息 29'));

      late List<PracticeTurnDto> debriefTurns;
      api.debriefHandler = (turns, {profile}) async {
        debriefTurns = turns;
        return const PracticeDebrief(
          summary: '長 thread 拆解',
          strengths: ['有延續前文'],
          watchouts: [],
          suggestedLine: '接著她剛剛的咖啡話題問一句。',
          vibe: '自然',
        );
      };
      await c.endPractice();

      expect(debriefTurns.length, lessThan(c.currentState.messages.length));
      expect(api.lastDebriefMemorySummary, contains('舊使用者訊息 0'));
      expect(api.lastDebriefMemorySummary, contains('舊使用者訊息 29'));
    });

    // ── 續聊保溫：續同一位沿用上一輪溫度三元組 ──────────────────────────
    PracticeSession beginnerRound1Done() => PracticeSession(
          id: 'beginner-round1',
          createdAt: DateTime(2026, 6, 24, 9),
          aiReplyCount: 3,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: '嗯？'),
          ],
          roundIndex: 1,
          visiblePracticeThreadId: 'beginner-round1',
          profileId: 'practice_girl_005',
          practiceMode: 'beginner',
          temperatureScore: 42,
          familiarityScore: 10,
          relationshipStageLabel: '建立熟悉中',
          hintUsedCount: 2,
          debriefSummary: '不錯',
          debriefStrengths: const ['開場好'],
          debriefSuggestedLine: '約她',
          debriefVibe: '暖',
        );

    test('beginner 續玩：溫度三元組沿用上一輪，roundIndex+1、計數歸零', () {
      final c = makeControllerFrom(beginnerRound1Done());
      expect(c.currentState.temperatureScore, 42);

      c.continueWithSamePartner(isPaid: true);
      final s = c.currentState;

      expect(s.temperatureScore, 42);
      expect(s.familiarityScore, 10);
      expect(s.relationshipStageLabel, '建立熟悉中');
      expect(s.lastTemperatureDelta, isNull);
      expect(s.temperatureReason, isNull);
      expect(s.roundIndex, 2);
      expect(s.aiReplyCount, 0);
      expect(s.hintUsedCount, 0);
    });

    test('beginner 續玩後首則訊息：API 收到沿用的 temperatureScore 42', () async {
      final c = makeControllerFrom(beginnerRound1Done());
      c.continueWithSamePartner(isPaid: true);

      api.sendHandler = (_, {profile}) async => reply(cost: 0);
      await c.sendMessage('我們再聊聊');

      expect(api.lastPracticeMode, PracticeLearningMode.beginner);
      expect(api.lastTemperatureScore, 42);
      expect(api.lastFamiliarityScore, 10);
    });

    test('standard 續玩：溫度三元組仍為 null', () {
      final c = makeControllerFrom(round1Done());

      c.continueWithSamePartner(isPaid: true);
      final s = c.currentState;

      expect(s.temperatureScore, isNull);
      expect(s.familiarityScore, isNull);
      expect(s.relationshipStageLabel, isNull);
    });

    test('startSessionWithProfile（拆解後同一位）：溫度重設為難度初始值（排除範圍鎖定）', () {
      final c = makeControllerFrom(beginnerRound1Done());

      // 已拆解場不可 resume → 開全新 thread，溫度必須回難度初始值。
      c.startSessionWithProfile('practice_girl_005');
      final s = c.currentState;

      expect(s.roundIndex, 1);
      expect(s.temperatureScore, initialPracticeTemperatureScore(s.difficulty));
      expect(s.familiarityScore, kInitialPracticeFamiliarityScore);
      expect(
        s.relationshipStageLabel,
        kInitialPracticeRelationshipStageLabel,
      );
    });
  });

  // ── 溫度 band 管線：server 真相源 → state → 溫度計 ───────────────────────
  group('溫度 band 管線', () {
    test('beginner 送訊息：state.temperatureBand 吃 server 回的 band', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      expect(c.currentState.temperatureBand, isNull); // 初始無 server band

      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 55,
              delta: 6,
              band: 'neutral',
              reason: '話題有來有回',
            ),
          );
      await c.sendMessage('hello');

      expect(c.currentState.temperatureBand, 'neutral');
    });

    test('server 未回 temperature → temperatureBand 保留前值', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 55,
              delta: 6,
              band: 'neutral',
              reason: '話題有來有回',
            ),
          );
      await c.sendMessage('hello');

      api.sendHandler = (_, {profile}) async => reply(cost: 0);
      await c.sendMessage('again');

      expect(c.currentState.temperatureBand, 'neutral');
    });

    test('standard mode：temperatureBand 恆 null', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply(cost: 0);
      await c.sendMessage('hello');
      expect(c.currentState.temperatureBand, isNull);
    });

    test('beginner 續玩同一位：temperatureBand 沿用上一輪（續聊保溫）', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 72,
              delta: 9,
              band: 'warm',
              reason: '她主動延伸話題',
            ),
          );
      await c.sendMessage('hello');
      expect(c.currentState.temperatureBand, 'warm');

      c.continueWithSamePartner(isPaid: true);

      expect(c.currentState.roundIndex, 2);
      expect(c.currentState.temperatureBand, 'warm');
    });

    test('session 還原：temperatureBand null（Hive 不存 band，UI 用 score 鏡像兜底）', () {
      final c = makeControllerFrom(PracticeSession(
        id: 'restore-band',
        createdAt: DateTime(2026, 6, 26, 12),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 58,
      ));
      expect(c.currentState.temperatureScore, 58);
      expect(c.currentState.temperatureBand, isNull);
    });
  });

  // ── catalog-profile 身份接線 ─────────────────────────────────────────────
  group('catalog-profile 身份接線', () {
    test('續玩同一位：girl 不漂移', () {
      final c = makeControllerFrom(round1Done());
      final before = c.currentState.girl!.profileId;
      c.continueWithSamePartner(isPaid: true);
      expect(c.currentState.girl!.profileId, before);
    });

    test('帶 profileId 的場次 restore：girl 解析回該位', () {
      final c = makeControllerFrom(PracticeSession(
        id: 'with-id',
        createdAt: DateTime(2026, 6, 24, 9),
        aiReplyCount: 2,
        messages: const [PracticeMessage(role: 'user', text: '嗨')],
        profileId: 'practice_girl_005',
      ));
      expect(c.currentState.girl!.profileId, 'practice_girl_005');
    });

    test('舊場（無 profileId）restore：girl 兜底為預設位 practice_girl_001', () {
      final c = makeControllerFrom(PracticeSession(
        id: 'old',
        createdAt: DateTime(2026, 6, 24, 9),
        aiReplyCount: 1,
        messages: const [PracticeMessage(role: 'user', text: '嗨')],
      ));
      expect(c.currentState.girl!.profileId, 'practice_girl_001');
    });

    test('photoAssetPath 跟著 profileId：續玩不漂移、換一位（draw）才換', () async {
      final c = makeControllerFrom(round1Done());
      final asset0 = c.currentState.girl!.photoAssetPath;
      expect(asset0, endsWith('${c.currentState.girl!.profileId}.jpg'));

      c.continueWithSamePartner(isPaid: true);
      expect(c.currentState.girl!.photoAssetPath, asset0);

      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_010');
      await c.drawNewPracticeGirl();
      expect(c.currentState.girl!.photoAssetPath, isNot(asset0));
    });
  });

  group('beginner learning mode', () {
    test('standard mode sends no temperature metadata', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply(cost: 0);

      await c.sendMessage('hello');

      expect(c.currentState.learningMode, PracticeLearningMode.standard);
      expect(api.lastPracticeMode, PracticeLearningMode.standard);
      expect(api.lastTemperatureScore, isNull);
      expect(c.currentState.temperatureScore, isNull);
      expect(repo.getById(c.currentState.sessionId)!.practiceMode, 'standard');
    });

    test(
        'beginner mode sends current learning state and persists public returned state',
        () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      expect(c.currentState.temperatureScore, 28); // normal 難度起始溫度
      expect(c.currentState.familiarityScore, 0);
      expect(c.currentState.relationshipStageLabel, '建立熟悉中');

      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 38,
              delta: 8,
              band: 'cold',
              reason: '有具體延伸話題',
              familiarityScore: 10,
              familiarityDelta: 10,
              stageLabel: '建立熟悉中',
            ),
            hintUsedCount: 1,
          );

      await c.sendMessage('hello');

      final s = c.currentState;
      expect(api.lastPracticeMode, PracticeLearningMode.beginner);
      expect(api.lastTemperatureScore, 28); // normal 難度起始溫度
      expect(api.lastFamiliarityScore, 0);
      expect(s.temperatureScore, 38);
      expect(s.lastTemperatureDelta, 8);
      expect(s.temperatureReason, '有具體延伸話題');
      expect(s.familiarityScore, 10);
      expect(s.relationshipStageLabel, '建立熟悉中');
      expect(s.hintUsedCount, 1);

      final saved = repo.getById(s.sessionId)!;
      expect(saved.practiceMode, 'beginner');
      expect(saved.temperatureScore, 38);
      expect(saved.familiarityScore, 10);
      expect(saved.relationshipStageLabel, '建立熟悉中');
      expect(saved.hintUsedCount, 1);
    });

    test('送出下一句時先清掉上一輪的升溫標籤，等她回了才顯示新的 delta', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 32,
              delta: 4,
              band: 'cold',
              reason: '有接住她的情緒和前文，互動自然升溫。',
              familiarityScore: 5,
              familiarityDelta: 5,
              stageLabel: '建立熟悉中',
            ),
          );
      await c.sendMessage('第一句');
      expect(c.currentState.lastTemperatureDelta, 4);

      final pending = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => pending.future;
      final sending = c.sendMessage('第二句');

      // PR #88 G1：她還沒回，上一輪的「+4 這輪有升溫」不能掛在畫面上；
      // 分數本身維持上一輪的值。
      expect(c.currentState.isSending, isTrue);
      expect(c.currentState.lastTemperatureDelta, isNull);
      expect(c.currentState.temperatureReason, isNull);
      expect(c.currentState.temperatureScore, 32);

      pending.complete(reply(
        cost: 0,
        temperature: const PracticeTemperature(
          score: 32,
          delta: 0,
          band: 'cold',
          reason: '低壓接住對話，讓互動穩定前進。',
          familiarityScore: 5,
          familiarityDelta: 0,
          stageLabel: '建立熟悉中',
        ),
      ));
      await sending;
      expect(c.currentState.isSending, isFalse);
      expect(c.currentState.lastTemperatureDelta, 0);
      expect(c.currentState.temperatureReason, '低壓接住對話，讓互動穩定前進。');
    });

    test('送出失敗還原時，上一輪的升溫標籤不會跳回來', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 32,
              delta: 4,
              band: 'cold',
              reason: '有接住她的情緒和前文，互動自然升溫。',
              familiarityScore: 5,
              familiarityDelta: 5,
              stageLabel: '建立熟悉中',
            ),
          );
      await c.sendMessage('第一句');
      expect(c.currentState.lastTemperatureDelta, 4);

      // PR #88 G1（Codex 主審第 1 輪 P2）：失敗處理用 priorState 還原，
      // 舊的「+4」與原因不能跟著回來；分數維持上一輪的值。
      api.sendHandler = (_, {profile}) async => throw Exception('network');
      await c.sendMessage('第二句');
      expect(c.currentState.isSending, isFalse);
      expect(c.currentState.errorMessage, isNotNull);
      expect(c.currentState.lastTemperatureDelta, isNull);
      expect(c.currentState.temperatureReason, isNull);
      expect(c.currentState.temperatureScore, 32);
    });

    test('SR game mode sends and persists beginner-like learning state',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_004');
      final c = await makeRevealed();
      expect(c.currentState.girl?.rarity, PracticeGirlRarity.sr);

      await c.setPracticeLearningMode(PracticeLearningMode.game);
      expect(c.currentState.learningMode, PracticeLearningMode.game);
      expect(c.currentState.temperatureScore, 28);
      expect(c.currentState.familiarityScore, 0);

      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 38,
              delta: 8,
              band: 'cold',
              reason: 'game moved',
              familiarityScore: 10,
              familiarityDelta: 10,
              stageLabel: '建立熟悉中',
            ),
            hintUsedCount: 1,
          );

      await c.sendMessage('hello');

      final s = c.currentState;
      expect(api.lastPracticeMode, PracticeLearningMode.game);
      expect(api.lastTemperatureScore, 28);
      expect(api.lastFamiliarityScore, 0);
      expect(s.temperatureScore, 38);
      expect(s.familiarityScore, 10);
      expect(s.hintUsedCount, 1);

      final saved = repo.getById(s.sessionId)!;
      expect(saved.practiceMode, 'game');
      expect(saved.temperatureScore, 38);
      expect(saved.familiarityScore, 10);
      expect(saved.hintUsedCount, 1);
    });

    test('non-SR cards cannot switch to game mode locally before chat starts',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_001');
      final c = await makeRevealed();
      expect(c.currentState.girl?.rarity, isNot(PracticeGirlRarity.sr));

      await c.setPracticeLearningMode(PracticeLearningMode.game);

      expect(c.currentState.learningMode, PracticeLearningMode.standard);
      expect(c.currentState.temperatureScore, isNull);
      expect(c.currentState.familiarityScore, isNull);
    });

    test('R cards cannot switch to game mode locally before chat starts',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_010');
      final c = await makeRevealed();
      expect(c.currentState.girl?.rarity, PracticeGirlRarity.r);

      await c.setPracticeLearningMode(PracticeLearningMode.game);

      expect(c.currentState.learningMode, PracticeLearningMode.standard);
      expect(c.currentState.temperatureScore, isNull);
      expect(c.currentState.familiarityScore, isNull);
    });

    test('pre-message beginner mode is saved in draft and restored', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);

      final draft = draftStore.load()!;
      expect(draft.learningMode, PracticeLearningMode.beginner);
      expect(draft.temperatureScore, initialPracticeTemperatureScore('normal'));
      expect(draft.familiarityScore, kInitialPracticeFamiliarityScore);
      expect(
        draft.relationshipStageLabel,
        kInitialPracticeRelationshipStageLabel,
      );

      final restored = makeController();
      expect(restored.currentState.learningMode, PracticeLearningMode.beginner);
      expect(
        restored.currentState.temperatureScore,
        initialPracticeTemperatureScore('normal'),
      );
      expect(
        restored.currentState.familiarityScore,
        kInitialPracticeFamiliarityScore,
      );
      expect(
        restored.currentState.relationshipStageLabel,
        kInitialPracticeRelationshipStageLabel,
      );
    });

    test('sendMessage forwards applied hint metadata only in beginner mode',
        () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(cost: 0);

      await c.sendMessage(
        '我也想聽你多講一點。',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: 'original hint reply',
      );

      expect(api.lastPracticeMode, PracticeLearningMode.beginner);
      expect(api.lastAppliedHintType, PracticeHintReplyType.warmUp);
      expect(api.lastAppliedHintText, 'original hint reply');
    });

    test('endPractice forwards copied Hint turns into debrief', () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_004');
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.game);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 34,
              delta: 4,
              band: 'cold',
              reason: '照提示穩住',
              familiarityScore: 12,
              familiarityDelta: 12,
            ),
          );

      const hintText = '我對妳剛說的那個點有點好奇，哪個部分最吸引妳？';
      await c.sendMessage(
        hintText,
        appliedHintType: PracticeHintReplyType.steady,
        appliedHintText: hintText,
        appliedHintRequestId: 'hint-ledger-game-1',
        appliedHintDecision: const PracticeHintDecision(
          phase: '建立互動',
          targetVariable: '投入感',
          move: '先接住她的內容再分享自己的版本',
          rationale: '形成交換感，不讓對話變成訪問',
          inviteRoute: 'hold',
        ),
      );
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '整體不錯',
            strengths: ['有照提示接住'],
            watchouts: [],
            suggestedLine: '補一句自己的感受',
            vibe: '中性',
          );

      await c.endPractice();

      final applied = api.lastDebriefAppliedHintTurns;
      expect(applied, isNotNull);
      expect(applied, hasLength(1));
      expect(applied!.single.turnIndex, 0);
      expect(applied.single.type, PracticeHintReplyType.steady);
      expect(applied.single.originalHintText, hintText);
      expect(applied.single.sentText, hintText);
      expect(applied.single.exact, true);
      expect(applied.single.hintRequestId, 'hint-ledger-game-1');
      expect(applied.single.decision?.targetVariable, '投入感');
    });

    test('applied Hint decision survives controller/App rebuild into Debrief',
        () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_004');
      final first = await makeRevealed(appliedHintStore: appliedStore);
      await first.setPracticeLearningMode(PracticeLearningMode.game);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 40,
              delta: 6,
              band: 'neutral',
              reason: '有形成交換感',
              familiarityScore: 10,
              familiarityDelta: 10,
            ),
          );

      const hintText = '妳這個點很有意思，我自己的版本剛好相反。';
      await first.sendMessage(
        hintText,
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: hintText,
        appliedHintRequestId: 'hint-ledger-restart-1',
        appliedHintDecision: const PracticeHintDecision(
          phase: '價值交換',
          targetVariable: 'Value + Emotion',
          move: '自我揭露後把球交回去',
          rationale: '讓她能回應你的觀點，而不是只答問題',
          inviteRoute: 'soft_invite',
        ),
      );

      final saved = repo.getById(first.currentState.sessionId)!;
      expect(appliedStore.load(saved.id)?.sessionId, saved.id);
      expect(
        appliedStore.load(saved.id)?.turns.single['hintRequestId'],
        'hint-ledger-restart-1',
      );
      first.dispose();

      final rebuilt = makeControllerFrom(
        saved,
        appliedHintStore: appliedStore,
      );
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '承接同一招拆解',
            strengths: ['自我揭露有形成交換感'],
            watchouts: [],
            suggestedLine: '延續她接住的觀點。',
            vibe: '暖',
          );

      await rebuilt.endPractice();

      final restored = api.lastDebriefAppliedHintTurns!.single;
      expect(restored.hintRequestId, 'hint-ledger-restart-1');
      expect(restored.decision?.phase, '價值交換');
      expect(restored.decision?.move, '自我揭露後把球交回去');
      expect(clearedAppliedHintContext(appliedStore.load(saved.id)), isTrue);
    });

    test(
        'applied Hint lineage save failure blocks session advance; restart Debrief sees no orphaned move',
        () async {
      final prior = PracticeSession(
        id: 'applied-hint-save-gate',
        createdAt: DateTime(2026, 7, 11, 21),
        messages: const [
          PracticeMessage(role: 'user', text: '原本的訊息'),
          PracticeMessage(role: 'ai', text: '原本的回覆'),
        ],
        aiReplyCount: 1,
        profileId: 'practice_girl_004',
        practiceMode: 'game',
        temperatureScore: 35,
        familiarityScore: 8,
      );
      await repo.save(prior);
      final appliedStore = _FailOncePracticeAppliedHintStore();
      final first = makeControllerFrom(
        prior,
        appliedHintStore: appliedStore,
      );
      var sendCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          aiTurnCount: 2,
          cost: 0,
          temperature: const PracticeTemperature(
            score: 40,
            delta: 5,
            band: 'neutral',
            reason: '用了提示',
            familiarityScore: 12,
            familiarityDelta: 4,
          ),
        );
      };

      const copied = '妳剛說的那個點我有記住，我的版本剛好相反。';
      await first.sendMessage(
        copied,
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: copied,
        appliedHintRequestId: 'hint-lineage-write-failed',
        appliedHintDecision: const PracticeHintDecision(
          phase: '價值交換',
          targetVariable: '投入感',
          move: '自我揭露後把球交回去',
          rationale: '建立交換感',
          inviteRoute: 'hold',
        ),
      );

      expect(sendCalls, 0);
      expect(first.currentState.messages, prior.messages);
      expect(first.currentState.aiReplyCount, prior.aiReplyCount);
      expect(first.currentState.restoreText, copied);
      expect(repo.getById(prior.id)?.messages, prior.messages);
      expect(clearedAppliedHintContext(appliedStore.load(prior.id)), isTrue);

      first.dispose();
      final rebuilt = makeControllerFrom(
        repo.getById(prior.id)!,
        appliedHintStore: appliedStore,
      );
      late List<PracticeTurnDto> debriefTurns;
      api.debriefHandler = (turns, {profile}) async {
        debriefTurns = turns;
        return const PracticeDebrief(
          summary: '只拆解已落地內容',
          strengths: ['脈絡一致'],
          watchouts: [],
          suggestedLine: '延續原本脈絡',
          vibe: '中性',
        );
      };

      await rebuilt.endPractice();

      expect(debriefTurns.map((turn) => turn.text), isNot(contains(copied)));
      expect(api.lastDebriefAppliedHintTurns, isEmpty);
    });

    test(
        'failed staged Hint send cannot attach phantom lineage to a later different message after restart',
        () async {
      final prior = PracticeSession(
        id: 'applied-hint-phantom-filter',
        createdAt: DateTime(2026, 7, 11, 21, 30),
        messages: const [
          PracticeMessage(role: 'user', text: '原本的訊息'),
          PracticeMessage(role: 'ai', text: '原本的回覆'),
        ],
        aiReplyCount: 1,
        profileId: 'practice_girl_004',
        practiceMode: 'game',
        temperatureScore: 35,
        familiarityScore: 8,
      );
      await repo.save(prior);
      final appliedStore = _FailOnceClearPracticeAppliedHintStore();
      final first = makeControllerFrom(
        prior,
        appliedHintStore: appliedStore,
      );
      var sendCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        if (sendCalls == 1) {
          appliedStore.failNextClear = true;
          throw PracticeGenerationFailedException('simulated network loss');
        }
        return reply(
          aiTurnCount: 2,
          cost: 0,
          temperature: const PracticeTemperature(
            score: 37,
            delta: 2,
            band: 'cold',
            reason: '改用自己的話',
            familiarityScore: 10,
            familiarityDelta: 2,
          ),
        );
      };

      const failedCopiedLine = '妳剛說的那個點我有記住，我的版本剛好相反。';
      await first.sendMessage(
        failedCopiedLine,
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: failedCopiedLine,
        appliedHintRequestId: 'hint-phantom-1',
      );
      expect(first.currentState.messages, prior.messages);
      expect(
        appliedStore.load(prior.id)?.turns.single['sentText'],
        failedCopiedLine,
      );

      const independentLine = '我後來想到另一個角度，妳會怎麼看？';
      await first.sendMessage(independentLine);
      expect(sendCalls, 2);
      final saved = repo.getById(prior.id)!;
      expect(saved.messages.any((message) => message.text == independentLine),
          true);
      first.dispose();

      final rebuilt = makeControllerFrom(
        saved,
        appliedHintStore: appliedStore,
      );
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '只拆解已落地訊息',
            strengths: ['脈絡一致'],
            watchouts: [],
            suggestedLine: '延續自己的角度',
            vibe: '中性',
          );

      await rebuilt.endPractice();

      expect(api.lastDebriefAppliedHintTurns, isEmpty);
    });

    test('long continued thread rebases applied Hint index to prompt window',
        () async {
      final oldMessages = <PracticeMessage>[];
      for (var i = 0; i < 90; i++) {
        oldMessages.add(PracticeMessage(role: 'user', text: 'old user $i'));
        oldMessages.add(PracticeMessage(role: 'ai', text: 'old ai $i'));
      }
      final c = makeControllerFrom(PracticeSession(
        id: 'long-applied-hint-round-1',
        createdAt: DateTime(2026, 7, 11, 20),
        messages: oldMessages,
        aiReplyCount: 20,
        debriefSummary: '上一輪完成',
        profileId: 'practice_girl_004',
        practiceMode: 'game',
        temperatureScore: 55,
        familiarityScore: 30,
      ));
      c.continueWithSamePartner(isPaid: true);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 58,
              delta: 3,
              band: 'warm',
              reason: '有承接',
              familiarityScore: 34,
              familiarityDelta: 4,
            ),
          );
      const sent = '妳這個觀點有意思，我的版本剛好相反。';
      await c.sendMessage(
        sent,
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: sent,
        appliedHintRequestId: 'hint-ledger-long-1',
      );
      late List<PracticeTurnDto> debriefTurns;
      api.debriefHandler = (turns, {profile}) async {
        debriefTurns = turns;
        return const PracticeDebrief(
          summary: '長對話也承接同一招',
          strengths: ['有形成交換感'],
          watchouts: [],
          suggestedLine: '延續她接住的觀點。',
          vibe: '暖',
        );
      };

      await c.endPractice();

      final applied = api.lastDebriefAppliedHintTurns!.single;
      expect(debriefTurns, hasLength(kPracticePromptRecentTurns));
      expect(applied.turnIndex, debriefTurns.length - 2);
      expect(debriefTurns[applied.turnIndex].role, 'user');
      expect(debriefTurns[applied.turnIndex].text, sent);
      expect(applied.hintRequestId, 'hint-ledger-long-1');
    });

    test('standard mode ignores applied hint metadata', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply(cost: 0);

      await c.sendMessage(
        '我也想聽你多講一點。',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: 'original hint reply',
      );

      expect(api.lastPracticeMode, PracticeLearningMode.standard);
      expect(api.lastAppliedHintType, isNull);
      expect(api.lastAppliedHintText, isNull);
    });

    test('restores beginner state from saved session', () {
      final c = makeControllerFrom(PracticeSession(
        id: 'beginner-resume',
        createdAt: DateTime(2026, 6, 28, 14),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: 'hi'),
          PracticeMessage(role: 'ai', text: 'hello'),
        ],
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 44,
        familiarityScore: 46,
        relationshipStageLabel: '可以聊個人',
        hintUsedCount: 2,
      ));

      expect(c.currentState.learningMode, PracticeLearningMode.beginner);
      expect(c.currentState.temperatureScore, 44);
      expect(c.currentState.familiarityScore, 46);
      expect(c.currentState.relationshipStageLabel, '可以聊個人');
      expect(c.currentState.hintUsedCount, 2);
    });

    for (final mode in <(String, String)>[
      ('beginner', 'practice_girl_005'),
      ('game', 'practice_girl_004'),
    ]) {
      test(
          '${mode.$1} active turn does not restore an unversioned successful Hint snapshot',
          () async {
        final appliedStore = InMemoryPracticeAppliedHintStore();
        final requestId = 'legacy-${mode.$1}-hint';
        final session = PracticeSession(
          id: 'legacy-${mode.$1}-session',
          createdAt: DateTime(2026, 7, 12, 12),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '早安'),
            PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
          ],
          profileId: mode.$2,
          practiceMode: mode.$1,
          temperatureScore: 30,
          hintUsedCount: 5,
        );
        final legacyResult = hintResult(
          hintUsedCount: 5,
          requestId: requestId,
        ).toJson()
          ..remove('qualitySchemaVersion');
        final legacyContext = PracticeAppliedHintContext.fromJson({
          'sessionId': session.id,
          'turns': const [],
          'latestHint': {
            'aiCount': 1,
            'requestId': requestId,
            'result': legacyResult,
          },
        });
        await appliedStore.save(legacyContext!);

        final c = makeControllerFrom(
          session,
          appliedHintStore: appliedStore,
        );

        expect(c.currentState.hintReplies, isEmpty);
        expect(c.currentState.hintUsedCount, 5);
        expect(c.currentState.hasRetiredHintForCurrentTurn, true);
        expect(c.currentState.canRequestHint, true);

        api.hintHandler = (_, {profile}) async => hintResult(
              hintUsedCount: 5,
              requestId: api.lastHintRequestId,
            );
        await c.requestHint();

        expect(api.lastHintRequestId, requestId);
        expect(api.lastHintPracticeMode?.wireName, mode.$1);
        expect(c.currentState.hintReplies, hasLength(2));
        expect(c.currentState.hintUsedCount, 5);
        expect(c.currentState.hasRetiredHintForCurrentTurn, false);
        expect(c.currentState.canRequestHint, false);
        final replacement = appliedStore.load(session.id)?.latestHint;
        expect(replacement?.qualitySchemaVersion,
            kPracticeHintQualitySchemaVersion);
        expect(replacement?.isRestorable, true);

        final savedSession = repo.getById(session.id)!;
        c.dispose();
        final restored = makeControllerFrom(
          savedSession,
          appliedHintStore: appliedStore,
        );
        expect(restored.currentState.hintReplies, hasLength(2));
        expect(restored.currentState.hintUsedCount, 5);
        expect(restored.currentState.canRequestHint, false);
      });
    }

    test('登入中：不能還原的舊提示照樣沿用原本的 id 重新要一次（伺服器補新版、不另扣）', () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      const requestId = 'legacy-owner-hint';
      final session = PracticeSession(
        id: 'legacy-owner-session',
        createdAt: DateTime(2026, 7, 12, 12, 30),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '早安'),
          PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
        ],
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 30,
        hintUsedCount: 5,
      );
      final legacyResult = hintResult(
        hintUsedCount: 5,
        requestId: requestId,
      ).toJson()
        ..remove('qualitySchemaVersion');
      await appliedStore.save(PracticeAppliedHintContext.fromJson({
        'sessionId': session.id,
        'turns': const [],
        'latestHint': {
          'aiCount': 1,
          'requestId': requestId,
          'result': legacyResult,
        },
      })!);

      final c = makeControllerFrom(
        session,
        appliedHintStore: appliedStore,
        currentOwner: () => 'user-a',
      );
      expect(c.currentState.hasRetiredHintForCurrentTurn, true);
      api.hintHandler = (_, {profile}) async => hintResult(
            hintUsedCount: 5,
            requestId: api.lastHintRequestId,
          );

      await c.requestHint();

      expect(api.formalHintRequestIds, [requestId]);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('登入中：接回時看到存好的提示，清掉的是這個帳號那一格裡同一個 id 的在途紀錄', () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      final pendingStore = InMemoryPracticePendingHintStore();
      const sessionId = 'durable-owner-session';
      const requestId = 'durable-owner-hint';
      final session = PracticeSession(
        id: sessionId,
        createdAt: DateTime(2026, 7, 12, 12, 45),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '早安'),
          PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
        ],
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 30,
        hintUsedCount: 1,
      );
      await appliedStore.save(PracticeAppliedHintContext(
        sessionId: sessionId,
        turns: const [],
        latestHint: PracticeSuccessfulHintSnapshot(
          aiCount: 1,
          requestId: requestId,
          qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
          result: hintResult(hintUsedCount: 1, requestId: requestId),
        ),
      ));
      // 結果存好之後、清在途紀錄之前就被關掉：這個帳號那一格還留著同一個 id。
      await pendingStore.save(const PracticePendingHint(
        sessionId: sessionId,
        aiCount: 1,
        requestId: requestId,
        ownerRecorded: true,
        ownerId: 'user-a',
        writeToken: 'tok-a',
      ));

      final c = makeControllerFrom(
        session,
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
        currentOwner: () => 'user-a',
      );
      expect(c.currentState.hintReplies, hasLength(2));
      await pumpEventQueue();

      expect(
        pendingStore.loadFor(
          sessionId: sessionId,
          aiCount: 1,
          ownerId: 'user-a',
        ),
        isNull,
      );
    });

    test('5/5 retired Hint keeps its original request id across quota retry',
        () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      final pendingStore = InMemoryPracticePendingHintStore();
      const sessionId = 'legacy-quota-retry-session';
      const requestId = 'legacy-quota-retry-hint';
      final session = PracticeSession(
        id: sessionId,
        createdAt: DateTime(2026, 7, 12, 12, 15),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '早安'),
          PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
        ],
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 30,
        hintUsedCount: 5,
      );
      final legacyResult = hintResult(
        hintUsedCount: 5,
        requestId: requestId,
      ).toJson()
        ..remove('qualitySchemaVersion');
      await appliedStore.save(PracticeAppliedHintContext.fromJson({
        'sessionId': sessionId,
        'turns': const [],
        'latestHint': {
          'aiCount': 1,
          'requestId': requestId,
          'result': legacyResult,
        },
      })!);

      final c = makeControllerFrom(
        session,
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
      );
      var attempts = 0;
      api.hintHandler = (_, {profile}) async {
        attempts++;
        if (attempts == 1) {
          throw PracticeQuotaExceededException('本月額度已用完');
        }
        return hintResult(
          hintUsedCount: 5,
          requestId: api.lastHintRequestId,
        );
      };

      await c.requestHint();

      expect(api.formalHintRequestIds, [requestId]);
      expect(
        pendingStore
            .loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)
            ?.requestId,
        requestId,
      );
      expect(c.currentState.hasRetiredHintForCurrentTurn, true);
      expect(c.currentState.canRequestHint, true);

      await c.requestHint();

      expect(api.formalHintRequestIds, [requestId, requestId]);
      expect(c.currentState.hintReplies, hasLength(2));
      expect(c.currentState.hintUsedCount, 5);
      expect(c.currentState.hasRetiredHintForCurrentTurn, false);
      expect(c.currentState.canRequestHint, false);
      expect(
          pendingStore.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null),
          isNull);
    });

    for (final snapshotCase in <(String, String, String)>[
      ('missing request id', 'beginner', 'practice_girl_005'),
      ('ambiguous request ids', 'game', 'practice_girl_004'),
    ]) {
      test(
          '5/5 old Hint with ${snapshotCase.$1} stays hidden and cannot mint a replacement id',
          () async {
        final appliedStore = InMemoryPracticeAppliedHintStore();
        final session = PracticeSession(
          id: 'legacy-no-replay-${snapshotCase.$2}',
          createdAt: DateTime(2026, 7, 12, 12),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '早安'),
            PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
          ],
          profileId: snapshotCase.$3,
          practiceMode: snapshotCase.$2,
          temperatureScore: 30,
          hintUsedCount: 5,
        );
        final legacyResult = hintResult(
          hintUsedCount: 5,
          requestId:
              snapshotCase.$1 == 'ambiguous request ids' ? 'legacy-id-a' : null,
        ).toJson()
          ..remove('qualitySchemaVersion');
        if (snapshotCase.$1 == 'ambiguous request ids') {
          final replies = legacyResult['replies']! as List<dynamic>;
          (replies.last as Map<String, dynamic>)['hintRequestId'] =
              'legacy-id-b';
        }
        await appliedStore.save(PracticeAppliedHintContext.fromJson({
          'sessionId': session.id,
          'turns': const [],
          'latestHint': {
            'aiCount': 1,
            'result': legacyResult,
          },
        })!);

        final c = makeControllerFrom(
          session,
          appliedHintStore: appliedStore,
        );

        expect(c.currentState.hintReplies, isEmpty);
        expect(c.currentState.hasRetiredHintForCurrentTurn, false);
        expect(c.currentState.canRequestHint, false);
        await c.requestHint();
        expect(api.hintCallCount, 0);
      });
    }

    test(
        "another account's stored pending id does not unlock a 5/5 old Hint replacement",
        () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      final pendingStore = InMemoryPracticePendingHintStore();
      final session = PracticeSession(
        id: 'legacy-foreign-pending',
        createdAt: DateTime(2026, 7, 12, 12),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '早安'),
          PracticeMessage(role: 'ai', text: '早安，你今天有什麼安排？'),
        ],
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 30,
        hintUsedCount: 5,
      );
      final legacyResult = hintResult(hintUsedCount: 5).toJson()
        ..remove('qualitySchemaVersion');
      await appliedStore.save(PracticeAppliedHintContext.fromJson({
        'sessionId': session.id,
        'turns': const [],
        'latestHint': {
          'aiCount': 1,
          'result': legacyResult,
        },
      })!);
      // 同一台手機上一個帳號留下的（#173 主審第 1 輪 P1）。
      await pendingStore.save(PracticePendingHint(
        sessionId: session.id,
        aiCount: 1,
        requestId: 'user-a-in-flight',
        ownerRecorded: true,
        ownerId: 'user-a',
      ));

      final c = makeControllerFrom(
        session,
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
        currentOwner: () => 'user-b',
      );

      expect(c.currentState.hasRetiredHintForCurrentTurn, false);
      expect(c.currentState.canRequestHint, false);
      await c.requestHint();
      expect(api.hintCallCount, 0);
    });

    test('newer pending Hint id wins over an old unversioned snapshot id',
        () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      final pendingStore = InMemoryPracticePendingHintStore();
      const sessionId = 'legacy-snapshot-newer-pending';
      const oldRequestId = 'old-success-id';
      const pendingRequestId = 'newer-in-flight-id';
      final legacyResult = hintResult(requestId: oldRequestId).toJson()
        ..remove('qualitySchemaVersion');
      await appliedStore.save(PracticeAppliedHintContext.fromJson({
        'sessionId': sessionId,
        'turns': const [],
        'latestHint': {
          'aiCount': 1,
          'requestId': oldRequestId,
          'result': legacyResult,
        },
      })!);
      await pendingStore.save(const PracticePendingHint(
        sessionId: sessionId,
        aiCount: 1,
        requestId: pendingRequestId,
      ));
      final c = makeControllerFrom(
        PracticeSession(
          id: sessionId,
          createdAt: DateTime(2026, 7, 12, 12, 30),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '早安'),
            PracticeMessage(role: 'ai', text: '早安'),
          ],
          profileId: 'practice_girl_005',
          practiceMode: 'beginner',
          hintUsedCount: 1,
        ),
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
      );
      api.hintHandler = (_, {profile}) async => hintResult(
            hintUsedCount: 2,
            requestId: api.lastHintRequestId,
          );

      await c.requestHint();

      expect(api.lastHintRequestId, pendingRequestId);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('requestHint is beginner-only and uses existing AI turn', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 34,
              delta: 4,
              band: 'cold',
              reason: '延伸得不錯',
            ),
            hintUsedCount: 0,
          );

      await c.requestHint();
      expect(api.hintCallCount, 0);

      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.requestHint();

      final s = c.currentState;
      expect(api.hintCallCount, 1);
      expect(api.lastHintRoundIndex, s.roundIndex);
      expect(api.lastHintThreadId, s.visiblePracticeThreadId);
      expect(s.hintReplies, hasLength(2));
      expect(s.hintCoaching, contains('接住情緒'));
      expect(s.hintUsedCount, 1);
      expect(s.isHintLoading, false);
      expect(synced, [
        [28, 13]
      ]);
      expect(repo.getById(s.sessionId)!.hintUsedCount, 1);
    });

    // 2026-08-08 Eric 實測：live 路徑漏設 hintNoPasteableReason，UI 只剩
    // 「已產生 0 則提示」被誤讀成產生失敗；同時三條清除路徑漏清，stale
    // reason 會誤標下一輪。
    test(
        'no-pasteable live hint maps reason into state and next send clears it',
        () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 12,
              delta: -18,
              band: 'frozen',
              reason: '嚴重越界',
            ),
            hintUsedCount: 0,
          );
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => PracticeHintResult(
            replies: const [],
            noPasteableReason: '她已經明確要求停止聯絡，這輪沒有適合送出的句子。',
            coaching: '尊重她的拒絕，這局該學的是辨識收手時刻。',
            costDeducted: 1,
            hintUsedCount: 1,
            monthlyRemaining: 28,
            dailyRemaining: 13,
            qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
          );

      await c.requestHint();

      expect(c.currentState.hintReplies, isEmpty);
      expect(c.currentState.hintFailed, false);
      expect(c.currentState.hintNoPasteableReason, contains('停止聯絡'));
      expect(c.currentState.hintCoaching, contains('收手'));

      await c.sendMessage('對不起，我不會再打擾了');

      expect(c.currentState.hintNoPasteableReason, isNull);
    });

    // ── 練習室升溫 PR 8（App 端）：「只給一句方向」──
    test('只給方向的 live 提示：畫面狀態標成只有方向，她回下一則就清掉', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler =
          (_, {profile}) async => reply(cost: 0, hintUsedCount: 0);
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => PracticeHintResult(
            replies: const [],
            noPasteableReason: '她說過先不要見面。接著她剛才的話聊就好。',
            noPasteableKind: kPracticeHintGuidanceOnly,
            coaching: '先接住她剛說的，普通聊天就好。',
            costDeducted: 0,
            hintUsedCount: 1,
            monthlyRemaining: 28,
            dailyRemaining: 13,
            qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
          );

      await c.requestHint();

      expect(c.currentState.hintFailed, false);
      expect(c.currentState.hintReplies, isEmpty);
      expect(c.currentState.hintIsGuidanceOnly, isTrue);
      expect(c.currentState.hintNoPasteableReason, '她說過先不要見面。接著她剛才的話聊就好。');
      expect(c.currentState.hintCoaching, '先接住她剛說的，普通聊天就好。');
      expect(c.currentState.hintUsedCount, 1);

      await c.sendMessage('那妳今天過得怎麼樣');

      expect(c.currentState.hintNoPasteableReason, isNull);
      expect(c.currentState.hintIsGuidanceOnly, isFalse);
    });

    test('沒有 noPasteableKind 的空提示：不標成只有方向（今天的行為）', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler =
          (_, {profile}) async => reply(cost: 0, hintUsedCount: 0);
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => PracticeHintResult(
            replies: const [],
            noPasteableReason: '她已經明確要求停止聯絡，這輪沒有適合送出的句子。',
            coaching: '尊重她的拒絕，這局該學的是辨識收手時刻。',
            costDeducted: 1,
            hintUsedCount: 1,
            monthlyRemaining: 28,
            dailyRemaining: 13,
            qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
          );

      await c.requestHint();

      expect(c.currentState.hintNoPasteableReason, contains('停止聯絡'));
      expect(c.currentState.hintIsGuidanceOnly, isFalse);

      // 一般提示也不會被標到。
      await c.sendMessage('好，我知道了');
      api.hintHandler = (_, {profile}) async => hintResult(hintUsedCount: 2);
      await c.requestHint();
      expect(c.currentState.hintReplies, hasLength(2));
      expect(c.currentState.hintIsGuidanceOnly, isFalse);
    });

    test('只給方向之後同一輪再拿到停止聯絡的空提示：回到原本的保護畫面', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler =
          (_, {profile}) async => reply(cost: 0, hintUsedCount: 0);
      await c.sendMessage('hello');
      PracticeHintResult empty({required String reason, String? kind}) =>
          PracticeHintResult(
            replies: const [],
            noPasteableReason: reason,
            noPasteableKind: kind,
            coaching: '教練說明。',
            costDeducted: kind == null ? 1 : 0,
            hintUsedCount: kind == null ? 2 : 1,
            monthlyRemaining: 28,
            dailyRemaining: 13,
            qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
          );
      api.hintHandler = (_, {profile}) async => empty(
            reason: '她想先聊聊。接著她剛才的話聊就好。',
            kind: kPracticeHintGuidanceOnly,
          );
      await c.requestHint();
      expect(c.currentState.hintIsGuidanceOnly, isTrue);

      api.hintHandler =
          (_, {profile}) async => empty(reason: '她已經明確要求停止聯絡，這輪沒有適合送出的句子。');
      await c.requestHint();

      expect(c.currentState.hintNoPasteableReason, contains('停止聯絡'));
      expect(c.currentState.hintIsGuidanceOnly, isFalse);
    });

    test('copyWith：換掉說明卻沒講種類，就不是只有方向', () async {
      final fresh = (await makeRevealed()).currentState;
      expect(fresh.hintIsGuidanceOnly, isFalse);
      final guided = fresh.copyWith(
        hintNoPasteableReason: '她想先聊聊。接著她剛才的話聊就好。',
        hintIsGuidanceOnly: true,
      );
      expect(guided.hintIsGuidanceOnly, isTrue);
      // 沒動說明：沿用。
      expect(guided.copyWith(hintUsedCount: 2).hintIsGuidanceOnly, isTrue);
      // 換成別的說明、或清掉：回到 false。
      expect(
        guided.copyWith(hintNoPasteableReason: '她已經封鎖你。').hintIsGuidanceOnly,
        isFalse,
      );
      expect(
        guided.copyWith(hintNoPasteableReason: null).hintIsGuidanceOnly,
        isFalse,
      );
      // 明講就照講的。
      expect(
        guided
            .copyWith(
              hintNoPasteableReason: '她說過先不要見面。接著她剛才的話聊就好。',
              hintIsGuidanceOnly: true,
            )
            .hintIsGuidanceOnly,
        isTrue,
      );
    });

    test('重開 App：存好的「只給方向」讀回來還是只有方向；舊存檔照今天', () async {
      for (final guidance in [true, false]) {
        final appliedStore = InMemoryPracticeAppliedHintStore();
        final sessionId = 'restore-guidance-$guidance';
        final session = PracticeSession(
          id: sessionId,
          createdAt: DateTime(2026, 12, 31, 9),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '這週末要不要一起去看展'),
            PracticeMessage(role: 'ai', text: '我這陣子想先聊聊就好'),
          ],
          profileId: 'practice_girl_005',
          practiceMode: 'beginner',
          temperatureScore: 30,
          hintUsedCount: 1,
        );
        // 走真的存檔格式：先轉成 JSON 再讀回來（舊存檔＝沒有 noPasteableKind 這一格）。
        final stored = PracticeHintResult(
          replies: const [],
          noPasteableReason:
              guidance ? '她想先聊聊。接著她剛才的話聊就好。' : '她已經明確要求停止聯絡，這輪沒有適合送出的句子。',
          noPasteableKind: guidance ? kPracticeHintGuidanceOnly : null,
          coaching: '教練說明。',
          costDeducted: guidance ? 0 : 1,
          hintUsedCount: 1,
          qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
        ).toJson();
        expect(stored.containsKey('noPasteableKind'), guidance);
        await appliedStore.save(PracticeAppliedHintContext(
          sessionId: sessionId,
          turns: const [],
          latestHint: PracticeSuccessfulHintSnapshot(
            aiCount: 1,
            requestId: 'restore-guidance-hint',
            qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
            result: PracticeHintResult.fromJson(stored)!,
          ),
        ));

        final c = makeControllerFrom(session, appliedHintStore: appliedStore);
        await pumpEventQueue();

        expect(c.currentState.hintReplies, isEmpty);
        expect(c.currentState.hintNoPasteableReason, isNotNull);
        expect(c.currentState.hintIsGuidanceOnly, guidance);
      }
    });

    test('outdated live Hint response is not rendered or persisted', () async {
      final pendingStore = InMemoryPracticePendingHintStore();
      final appliedStore = InMemoryPracticeAppliedHintStore();
      final c = await makeRevealed(
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
      );
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async {
        final current = hintResult(requestId: api.lastHintRequestId);
        return PracticeHintResult(
          replies: current.replies,
          coaching: current.coaching,
          costDeducted: current.costDeducted,
          hintUsedCount: current.hintUsedCount,
          monthlyRemaining: current.monthlyRemaining,
          dailyRemaining: current.dailyRemaining,
          qualitySchemaVersion: 'string-heuristics-v0',
        );
      };

      await c.requestHint();

      expect(c.currentState.hintReplies, isEmpty);
      expect(c.currentState.hintCoaching, isNull);
      expect(c.currentState.hintFailed, true);
      expect(appliedStore.load(c.currentState.sessionId)?.latestHint, isNull);
      expect(pendingStore.load()?.requestId, api.lastHintRequestId);
    });

    test('requestHint is available in game mode and forwards game mode',
        () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_004');
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.game);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 34,
              delta: 4,
              band: 'cold',
              reason: 'game moved',
              familiarityScore: 4,
              familiarityDelta: 4,
              stageLabel: '建立熟悉中',
            ),
            hintUsedCount: 0,
          );

      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.requestHint();

      expect(api.hintCallCount, 1);
      expect(api.lastHintPracticeMode, PracticeLearningMode.game);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('cost=0 replay/replacement still syncs authoritative remaining usage',
        () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => hintResult(
            cost: 0,
            monthly: 17,
            daily: 6,
            requestId: api.lastHintRequestId,
          );

      await c.requestHint();

      expect(synced, [
        [17, 6]
      ]);
    });

    test('pending-id save failure aborts billable dispatch and retry reuses id',
        () async {
      final pendingStore = _FailOncePracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: pendingStore);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      await pumpEventQueue();
      pendingStore.failNextSave = true;
      api.hintHandler =
          (_, {profile}) async => hintResult(requestId: api.lastHintRequestId);

      await c.requestHint();

      final retainedId = pendingStore.attempted?.requestId;
      expect(retainedId, isNotNull);
      expect(api.hintCallCount, 0);
      expect(c.currentState.hintFailed, true);
      expect(c.currentState.errorMessage, '提示準備失敗，請再試一次。');

      await c.requestHint();

      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, retainedId);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test(
        'successful envelope save failure keeps request id; restart replays then restores full Hint',
        () async {
      final pendingStore = InMemoryPracticePendingHintStore();
      final appliedStore = _FailOncePracticeAppliedHintStore();
      final c = await makeRevealed(
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
      );
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler =
          (_, {profile}) async => hintResult(requestId: api.lastHintRequestId);

      await c.requestHint();

      final firstId = api.lastHintRequestId;
      final sessionId = c.currentState.sessionId;
      expect(firstId, isNotNull);
      expect(c.currentState.hintReplies, hasLength(2));
      expect(clearedAppliedHintContext(appliedStore.load(sessionId)), isTrue);
      expect(pendingStore.load()?.requestId, firstId);

      final firstSavedSession = repo.getById(sessionId)!;
      c.dispose();
      final replayed = makeControllerFrom(
        firstSavedSession,
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
      );
      await replayed.requestHint();

      expect(api.lastHintRequestId, firstId);
      expect(pendingStore.load(), isNull);
      final stored = appliedStore.load(sessionId);
      expect(stored?.latestHint?.aiCount, 1);
      expect(stored?.latestHint?.result.hintUsedCount, 1);
      expect(stored?.latestHint?.result.monthlyRemaining, 28);
      expect(
        stored?.latestHint?.result.replies.first.hintRequestId,
        firstId,
      );
      expect(
        stored?.latestHint?.result.replies.first.decision?.isComplete,
        true,
      );

      final replayedSavedSession = repo.getById(sessionId)!;
      replayed.dispose();
      // Simulate a process dying after the envelope save but before the
      // matching pending-id delete finishes.
      await pendingStore.save(PracticePendingHint(
        sessionId: sessionId,
        aiCount: 1,
        requestId: firstId!,
      ));
      synced.clear();
      final restored = makeControllerFrom(
        replayedSavedSession,
        pendingHintStore: pendingStore,
        appliedHintStore: appliedStore,
      );

      expect(restored.currentState.hintReplies, hasLength(2));
      expect(restored.currentState.hintCoaching, contains('接住情緒'));
      expect(restored.currentState.hintUsedCount, 1);
      expect(
        restored.currentState.hintReplies.first.hintRequestId,
        firstId,
      );
      expect(
        restored.currentState.hintReplies.last.decision?.inviteRoute,
        'soft_invite',
      );
      await pumpEventQueue();
      expect(synced, isEmpty);

      api.hintHandler = (_, {profile}) async =>
          hintResult(hintUsedCount: 2, requestId: api.lastHintRequestId);
      await restored.requestHint();
      expect(api.lastHintRequestId, isNot(firstId));
      expect(restored.currentState.hintUsedCount, 2);
    });

    test('A -> B -> A restores latest Hint and applied lineage by session',
        () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      final c = await makeRevealed(appliedHintStore: appliedStore);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      var sendCount = 0;
      api.sendHandler = (_, {profile}) async {
        sendCount++;
        return reply(
          cost: 0,
          aiTurnCount: sendCount,
          hintUsedCount: sendCount == 1 ? 0 : 1,
          temperature: const PracticeTemperature(
            score: 34,
            delta: 1,
            band: 'cold',
            reason: '有承接',
          ),
        );
      };
      api.hintHandler = (_, {profile}) async => hintResult(
            hintUsedCount: sendCount,
            requestId: api.lastHintRequestId,
          );

      await c.sendMessage('A 開場');
      await c.requestHint();
      final appliedReply = c.currentState.hintReplies.first;
      final firstHintId = appliedReply.hintRequestId;
      await c.sendMessage(
        appliedReply.text,
        appliedHintType: appliedReply.type,
        appliedHintText: appliedReply.text,
        appliedHintRequestId: appliedReply.hintRequestId,
        appliedHintDecision: appliedReply.decision,
      );
      await c.requestHint();

      final sessionA = repo.getById(c.currentState.sessionId)!;
      final latestAId = c.currentState.hintReplies.first.hintRequestId;
      expect(appliedStore.load(sessionA.id)?.turns, hasLength(1));
      expect(appliedStore.load(sessionA.id)?.latestHint?.aiCount, 2);

      final sessionB = PracticeSession(
        id: 'session-b-context',
        createdAt: DateTime(2026, 7, 11, 22),
        messages: const [
          PracticeMessage(role: 'user', text: 'B 開場'),
          PracticeMessage(role: 'ai', text: 'B 回覆'),
        ],
        aiReplyCount: 1,
        profileId: sessionA.profileId,
        practiceMode: 'beginner',
        temperatureScore: 30,
        hintUsedCount: 0,
      );
      c.resumeSession(sessionB);
      expect(c.currentState.sessionId, sessionB.id);
      expect(c.currentState.hintReplies, isEmpty);
      expect(appliedStore.load(sessionA.id), isNotNull);

      c.resumeSession(sessionA);
      expect(c.currentState.sessionId, sessionA.id);
      expect(c.currentState.hintReplies, hasLength(2));
      expect(c.currentState.hintReplies.first.hintRequestId, latestAId);
      expect(c.currentState.hintUsedCount, 2);

      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '同一條策略拆解',
            strengths: ['有使用 Hint'],
            watchouts: [],
            suggestedLine: '延續同一條線',
            vibe: '暖',
          );
      await c.endPractice();

      expect(api.lastDebriefAppliedHintTurns, hasLength(1));
      expect(
        api.lastDebriefAppliedHintTurns?.single.hintRequestId,
        firstHintId,
      );
      expect(
        api.lastDebriefAppliedHintTurns?.single.decision?.isComplete,
        true,
      );
      expect(clearedAppliedHintContext(appliedStore.load(sessionA.id)), isTrue);
    });

    test(
        'restoring A historical Hint snapshot cannot raise usage after live B consumed more',
        () async {
      final appliedStore = InMemoryPracticeAppliedHintStore();
      final sessionA = PracticeSession(
        id: 'usage-order-session-a',
        createdAt: DateTime(2026, 7, 11, 23),
        messages: const [
          PracticeMessage(role: 'user', text: 'A user'),
          PracticeMessage(role: 'ai', text: 'A AI'),
        ],
        aiReplyCount: 1,
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 30,
      );
      await appliedStore.save(PracticeAppliedHintContext(
        sessionId: sessionA.id,
        turns: const [],
        latestHint: PracticeSuccessfulHintSnapshot(
          aiCount: 1,
          requestId: 'historical-a-hint',
          qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
          result: hintResult(
            monthly: 19,
            daily: 9,
            requestId: 'historical-a-hint',
          ),
        ),
      ));
      final sessionB = PracticeSession(
        id: 'usage-order-session-b',
        createdAt: DateTime(2026, 7, 11, 23, 1),
        messages: const [
          PracticeMessage(role: 'user', text: 'B user'),
          PracticeMessage(role: 'ai', text: 'B AI'),
        ],
        aiReplyCount: 1,
        profileId: 'practice_girl_005',
        practiceMode: 'beginner',
        temperatureScore: 30,
      );
      final c = makeControllerFrom(
        sessionB,
        appliedHintStore: appliedStore,
      );
      api.hintHandler = (_, {profile}) async => hintResult(
            monthly: 18,
            daily: 8,
            requestId: api.lastHintRequestId,
          );

      await c.requestHint();
      expect(synced, [
        [18, 8]
      ]);

      c.resumeSession(sessionA);
      await pumpEventQueue();

      expect(c.currentState.hintReplies, hasLength(2));
      expect(synced, [
        [18, 8]
      ]);
    });

    test('requestHint marks limit reached without clearing chat', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler =
          (_, {profile}) async => throw PracticeHintLimitException();

      await c.requestHint();

      expect(c.currentState.hintLimitReached, true);
      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.messages.map((m) => m.role), ['user', 'ai']);
      expect(c.currentState.errorMessage, isNotNull);
    });

    test('requestHint stops locally after the fifth hint in a round', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => hintResult(
            cost: 1,
            hintUsedCount: 5,
          );

      await c.requestHint();

      expect(c.currentState.hintUsedCount, 5);
      expect(c.currentState.canRequestHint, false);

      await c.requestHint();

      expect(api.hintCallCount, 1);
      expect(c.currentState.errorMessage, isNull);
    });

    test('requestHint explains when user must wait for the AI reply', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async => throw PracticeApiException(
            'invalid_hint_last_turn_must_be_ai',
            status: 400,
          );

      await c.requestHint();

      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.errorMessage, '要等對方回覆後，才能請 Hint。');
      expect(c.currentState.messages.map((m) => m.role), ['user', 'ai']);
    });

    test('requestHint 撞到今日額度：標 quotaExceeded 並記下是今日擋下', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async =>
          throw PracticeQuotaExceededException('今日額度已用完', isMonthly: false);

      await c.requestHint();

      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.quotaExceeded, true);
      expect(c.currentState.quotaExceededMonthly, false);
    });

    test('requestHint explains backend readiness failure', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler = (_, {profile}) async =>
          throw PracticeGenerationFailedException('practice_hint_not_ready');

      await c.requestHint();

      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.hintFailed, true);
      expect(c.currentState.errorMessage, '提示服務正在更新中，請稍後再試。');
      expect(c.currentState.messages.map((m) => m.role), ['user', 'ai']);
    });

    // ── 2026-08-06 W3 Task 3.3：503 文案要能區分「值得重試」與「重試無效」──
    // 舊文案一律講「再試一次」，但兩種失敗的正確反應相反。server 帶
    // failureReason（transport/content）；舊 server 不帶＝回退通用句。
    test('requestHint：server 判定 content 時不再引導無效重試', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler =
          (_, {profile}) async => throw PracticeGenerationFailedException(
                'practice_hint_generation_retryable',
                failureReason: 'content',
              );

      await c.requestHint();

      expect(c.currentState.hintFailed, true);
      expect(
        c.currentState.errorMessage,
        '這一輪的提示產不出來，再按一次多半也一樣。先用自己的話回一句，或直接看教練拆解。',
      );
      // 誠實終止＝不端保底提示。假的教練建議比說產不出來更糟。
      expect(c.currentState.hintReplies, isEmpty);
    });

    test('requestHint：transport 與舊 server（沒帶 failureReason）維持引導重試', () async {
      for (final failureReason in [null, 'transport']) {
        final c = await makeRevealed();
        await c.setPracticeLearningMode(PracticeLearningMode.beginner);
        api.sendHandler = (_, {profile}) async => reply(
              cost: 0,
              temperature: const PracticeTemperature(
                score: 30,
                delta: 0,
                band: 'cold',
                reason: '維持',
              ),
            );
        await c.sendMessage('hello');
        api.hintHandler =
            (_, {profile}) async => throw PracticeGenerationFailedException(
                  'practice_hint_generation_retryable',
                  failureReason: failureReason,
                );

        await c.requestHint();

        expect(
          c.currentState.errorMessage,
          '提示暫時產生失敗，等一下再試。',
          reason: 'failureReason=$failureReason',
        );
      }
    });

    test('requestHint 帶 requestId：5xx 失敗重試沿用同 id、成功才 rotate', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      // 第一次 5xx 失敗：id 保留供重試
      api.hintHandler = (_, {profile}) async =>
          throw PracticeGenerationFailedException('boom');
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);
      expect(c.currentState.hintFailed, true);
      expect(c.currentState.hintReplies, isEmpty);

      // 重試成功：沿用同一 id（server 靠它去重雙扣）
      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.lastHintRequestId, firstId);
      expect(c.currentState.hintFailed, false);
      expect(c.currentState.hintReplies, hasLength(2));

      // 成功後 rotate：下一次 hint 是新意圖 → 新 id
      await c.requestHint();
      expect(api.lastHintRequestId, isNotNull);
      expect(api.lastHintRequestId, isNot(firstId));
    });

    test('requestHint 模型限流 429：不標 quota、id 保留重試沿用', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      // 限流 429：沒打模型、沒扣費、沒占 latch → id 保留供等待後重試
      api.hintHandler = (_, {profile}) async => throw PracticeApiException(
            '操作太頻繁，請稍等一分鐘再試。',
            status: 429,
          );
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);
      expect(c.currentState.quotaExceeded, false);
      expect(c.currentState.hintFailed, true);
      expect(c.currentState.errorMessage, contains('太頻繁'));

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.lastHintRequestId, firstId);
      expect(c.currentState.hintFailed, false);
    });

    test('requestHint 4xx 明確拒絕 → rotate 新 id（不沿用）', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      api.hintHandler = (_, {profile}) async => throw PracticeApiException(
            'invalid_hint_last_turn_must_be_ai',
            status: 400,
          );
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.lastHintRequestId, isNot(firstId));
    });

    test('requestHint 403 in-flight：不 rotate requestId、轉可重試錯誤', () async {
      // server 回 403 practice_hint_in_flight＝原請求還在跑（latch 占用中），
      // 不是明確拒絕：rotate 會把 id 從記憶體＋store 清掉，等原請求以舊 id
      // 入帳後，新 id 重試＝replay miss＝重新生成＝重複扣費。
      final pendingStore = InMemoryPracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: pendingStore);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      api.hintHandler = (_, {profile}) async => throw PracticeApiException(
            'practice_hint_in_flight',
            status: 403,
          );
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);

      // 不 rotate：持久化 store 仍握著同一個 id（replay 保護活著）
      expect(pendingStore.load()!.requestId, firstId);
      // 可重試錯誤 state：loading 收掉、不標 quota、文案提示稍候再試
      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.quotaExceeded, false);
      expect(c.currentState.errorMessage, '提示正在產生中，等一下再試。');
      expect(c.currentState.canRequestHint, true);
    });

    test('requestHint 403 in-flight 後重試：沿用同 id（server replay 不重扣）', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      api.hintHandler = (_, {profile}) async => throw PracticeApiException(
            'practice_hint_in_flight',
            status: 403,
          );
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);

      // 原請求可能已在舊 id 名下寫入已扣費快照：重試沿用同 id 才吃得到 replay
      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.lastHintRequestId, firstId);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('requestHint 其他 403（practice_session_not_started）仍照舊 rotate',
        () async {
      // in-flight 特例只認 code 字串：其他 403 明確拒絕維持 rotate，
      // 確認沒把整個 4xx 分支改壞。
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      api.hintHandler = (_, {profile}) async => throw PracticeApiException(
            'practice_session_not_started',
            status: 403,
          );
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.lastHintRequestId, isNot(firstId));
    });

    test('requestHint 掛住超過 client timeout → 可重試錯誤、不 rotate requestId',
        () async {
      final c = await makeRevealed(
        hintRequestTimeout: const Duration(milliseconds: 40),
      );
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      // API 掛住比 timeout 久：client 必須主動放棄，不能讓 loading 卡死等 server。
      api.hintHandler = (_, {profile}) => Future<PracticeHintResult>.delayed(
            const Duration(milliseconds: 300),
            hintResult,
          );
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);
      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.hintReplies, isEmpty);
      expect(c.currentState.errorMessage, isNotNull);

      // timeout 不 rotate：重試沿用同 id（server 若已完成會 replay 不重扣）。
      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.lastHintRequestId, firstId);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('sendMessage 掛住超過 client timeout → 回滾樂觀訊息並給可重試錯誤', () async {
      final c = await makeRevealed(
        sendMessageTimeout: const Duration(milliseconds: 40),
      );
      api.sendHandler = (_, {profile}) => Future<PracticeChatReply>.delayed(
            const Duration(milliseconds: 300),
            () => reply(),
          );

      await c.sendMessage('嗨');

      expect(c.currentState.isSending, false);
      expect(c.currentState.messages, isEmpty);
      expect(c.currentState.errorMessage, isNotNull);
      // timeout 時 server 可能已完成扣費：文案不得宣稱「這次不扣額度」。
      expect(c.currentState.errorMessage, isNot(contains('不扣額度')));
      expect(c.currentState.restoreText, '嗨');
    });

    test('hint timeout 失敗 → controller 重建（同持久化 store）→ 重試沿用同 requestId',
        () async {
      // controller 是 autoDispose：離開練習室後記憶體 id 消失，靠 store 沿用。
      final pendingStore = InMemoryPracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: pendingStore);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      // timeout 失敗：id 保留（記憶體＋store）
      api.hintHandler =
          (_, {profile}) async => throw TimeoutException('timeout');
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);
      expect(pendingStore.load()!.requestId, firstId);

      // 模擬 autoDispose 重建：從 repo 還原同一場、共用同一個持久化 store
      final rebuilt = makeControllerFrom(
        repo.getById(c.currentState.sessionId)!,
        pendingHintStore: pendingStore,
      );
      api.hintHandler = (_, {profile}) async => hintResult();
      await rebuilt.requestHint();

      // 沿用同 id → server 才能 replay 已扣費的結果，不重扣
      expect(api.lastHintRequestId, firstId);
      // 成功 → rotate：store 也清掉
      expect(pendingStore.load(), isNull);
    });

    test('重建後已是不同 turn（aiCount 變了）→ 不沿用舊 requestId', () async {
      final pendingStore = InMemoryPracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: pendingStore);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      api.hintHandler =
          (_, {profile}) async => throw TimeoutException('timeout');
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);

      // 重建後又聊了一輪（aiReplyCount 1→2）＝store 指紋不吻合，舊 id 作廢
      final rebuilt = makeControllerFrom(
        repo.getById(c.currentState.sessionId)!,
        pendingHintStore: pendingStore,
      );
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            aiTurnCount: 2,
            temperature: const PracticeTemperature(
              score: 32,
              delta: 2,
              band: 'cold',
              reason: '延伸',
            ),
          );
      await rebuilt.sendMessage('再聊一句');

      api.hintHandler = (_, {profile}) async => hintResult();
      await rebuilt.requestHint();

      expect(api.lastHintRequestId, isNotNull);
      expect(api.lastHintRequestId, isNot(firstId));
    });

    test('staging 期間失去所有權的還原寫入，不得蓋掉同 session 重建 controller 的較新 context',
        () async {
      // 交錯：舊 controller 的 staging save 卡在 await → dispose（失去所有權）
      // → 同 session 新 controller 已成功送出一輪套用提示（store 有較新 context）
      // → 舊 controller 的 save 恢復、接著跑 restoreDurableAppliedHintsAfterFailedSend。
      // 合約：較新的 context 必須存活；舊 controller 的還原不得倒退／清空它。
      final store = _BlockingPracticeAppliedHintStore();
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );

      final a = await makeRevealed(appliedHintStore: store);
      await a.setPracticeLearningMode(PracticeLearningMode.beginner);
      await a.sendMessage('hello');
      final sessionId = a.currentState.sessionId;

      // 舊 controller 的第二輪：套用提示送出 → staging save 卡在 gate。
      final gate = Completer<void>();
      store.gate = gate;
      final staleSend = a.sendMessage(
        '我也想聽你多講一點',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '我也想聽你多講一點',
      );
      await store.saveStarted.future;
      a.dispose(); // 畫面重建：舊 controller 失去所有權

      // 新 controller 同場重建，成功送出一輪套用提示 → store 寫入較新 context。
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            aiTurnCount: 2,
            temperature: const PracticeTemperature(
              score: 32,
              delta: 2,
              band: 'cold',
              reason: '延伸',
            ),
          );
      final rebuilt = makeControllerFrom(
        repo.getById(sessionId)!,
        appliedHintStore: store,
      );
      await rebuilt.sendMessage(
        '聽起來你今天過得很充實',
        appliedHintType: PracticeHintReplyType.steady,
        appliedHintText: '聽起來你今天過得很充實',
      );
      final newer = store.load(sessionId);
      expect(newer, isNotNull, reason: '前置：新 controller 的 context 已落盤');
      expect(
        newer!.turns.map((t) => t['sentText']),
        contains('聽起來你今天過得很充實'),
      );

      // 放行舊 controller 卡住的 staging save → 它會發現所有權已失去並執行還原。
      gate.complete();
      await staleSend;

      final surviving = store.load(sessionId);
      expect(
        surviving?.turns.map((t) => t['sentText']),
        contains('聽起來你今天過得很充實'),
        reason: '舊 controller 失去所有權後的還原寫入，蓋掉了新 controller 的較新 context',
      );
    });

    test(
        'staging 已落盤但 Future 未返回（Hive 真實時序）：舊 controller 的還原不得動到新 controller 的較新 context',
        () async {
      // Codex round-1 review 指出前一個測試在 commit 前阻塞，沒蓋到 Hive
      // 「寫入已可見、await 的是 flush」的時序；此測試補上，且 prior context
      // 非空（走還原 save 分支，不是 guarded clear 分支）。
      final store = _CommitThenBlockAppliedHintStore();
      var sendCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          cost: 0,
          temperature: const PracticeTemperature(
            score: 30,
            delta: 0,
            band: 'cold',
            reason: '維持',
          ),
        );
      };

      final a = await makeRevealed(appliedHintStore: store);
      await a.setPracticeLearningMode(PracticeLearningMode.beginner);
      // 第一輪套用提示成功送出 → durable context 非空（prior lineage）。
      await a.sendMessage(
        '第一句照抄',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '第一句照抄',
      );
      final sessionId = a.currentState.sessionId;
      expect(store.load(sessionId)?.turns, isNotEmpty);

      // 第二輪：staging save 先落盤、Future 卡住 → dispose（失去所有權）。
      final gate = Completer<void>();
      store.gate = gate;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          cost: 0,
          aiTurnCount: 2,
          temperature: const PracticeTemperature(
            score: 31,
            delta: 1,
            band: 'cold',
            reason: '延伸',
          ),
        );
      };
      final staleSend = a.sendMessage(
        '第二句照抄',
        appliedHintType: PracticeHintReplyType.steady,
        appliedHintText: '第二句照抄',
      );
      await store.saveCommitted.future;
      a.dispose();

      // 新 controller 同場重建：載入已可見的較新 revision，再成功寫入一輪。
      final rebuilt = makeControllerFrom(
        repo.getById(sessionId)!,
        appliedHintStore: store,
      );
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          cost: 0,
          aiTurnCount: 3,
          temperature: const PracticeTemperature(
            score: 33,
            delta: 2,
            band: 'cold',
            reason: '延伸',
          ),
        );
      };
      await rebuilt.sendMessage(
        '新 controller 的一句',
        appliedHintType: PracticeHintReplyType.steady,
        appliedHintText: '新 controller 的一句',
      );
      final newer = store.load(sessionId);
      expect(
        newer!.turns.map((t) => t['sentText']),
        contains('新 controller 的一句'),
      );
      final newerRevision = newer.revision;

      // 放行舊 controller：它會發現失去所有權並嘗試還原非空 prior lineage。
      gate.complete();
      await staleSend;

      final surviving = store.load(sessionId);
      expect(
        surviving?.turns.map((t) => t['sentText']),
        contains('新 controller 的一句'),
        reason: '舊 controller 的還原寫入蓋掉了新 controller 的較新 context',
      );
      expect(surviving?.revision, greaterThanOrEqualTo(newerRevision));
      // 失去所有權的舊 controller 不得對外發出計費請求：
      // A 第一輪＋新 controller 一輪＝2 次；A 卡住的第二輪不得達到 API。
      expect(sendCalls, 2);
    });

    test('另一個 controller 寫入「完全相同的內容」時，被拒的 controller 不得把它誤認成自己的成功', () async {
      // Codex round-2 P2-2：save 落值後拋錯的復原若只比內容，B 會把 A 的
      // 相同寫入認作自己完成，重新取得 writer 權限（繞過 fencing）。
      // 修法：復原必比 writerId。
      final store = InMemoryPracticeAppliedHintStore();
      var sendCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          cost: 0,
          temperature: const PracticeTemperature(
            score: 30,
            delta: 0,
            band: 'cold',
            reason: '維持',
          ),
        );
      };

      final a = await makeRevealed(appliedHintStore: store);
      await a.setPracticeLearningMode(PracticeLearningMode.beginner);
      await a.sendMessage('hello');
      final sessionId = a.currentState.sessionId;

      // B 在 A 套用提示之前重建（視角＝A 寫入前），共用同一 store。
      final b = makeControllerFrom(
        repo.getById(sessionId)!,
        appliedHintStore: store,
      );

      // A 先成功寫入。
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          cost: 0,
          aiTurnCount: 2,
          temperature: const PracticeTemperature(
            score: 31,
            delta: 1,
            band: 'cold',
            reason: '延伸',
          ),
        );
      };
      await a.sendMessage(
        '同一句照抄',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '同一句照抄',
      );
      final afterA = store.load(sessionId);
      expect(afterA?.turns, isNotEmpty);
      final callsAfterA = sendCalls;

      // B 對同一回合 staging「完全相同的內容」→ CAS 拒絕；不得誤認成自己
      // 成功而放行計費呼叫，必須走 lineage-not-durable 回滾。
      final priorMessages = b.currentState.messages;
      await b.sendMessage(
        '同一句照抄',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '同一句照抄',
      );
      expect(sendCalls, callsAfterA, reason: 'B 的送出不得達到 API');
      expect(b.currentState.messages, priorMessages);
      expect(b.currentState.restoreText, '同一句照抄');
      // A 的寫入原樣存活。
      expect(
        store.load(sessionId)?.turns.map((t) => t['sentText']),
        contains('同一句照抄'),
      );
      expect(store.load(sessionId)?.revision, afterA?.revision);
    });

    test('clear 後的視角同步碰上讀取失敗 → 之後的套用提示送出仍要成功（不得永久卡死）', () async {
      // Codex round-3：clear 已落 tombstone、緊接的 resync 讀取失敗時，
      // 視角若被歸零，之後每次寫入都會用舊 revision 撞牆。修法＝視角只准
      // 往上＋staging 入口對 tombstone 補同步。
      final store = _FailNextLoadAppliedHintStore();
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );

      final c = await makeRevealed(appliedHintStore: store);
      // 模式切換觸發 clear（空 store → tombstone rev1）；緊接的視角同步
      // 讀取失敗一次。
      store.failNextLoad = true;
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      expect(store.load(c.currentState.sessionId)?.revision, 1);

      // 恢復後：套用提示送出必須成功（staging 入口會補同步視角）。
      await c.sendMessage(
        '照抄提示',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '照抄提示',
      );
      expect(c.currentState.aiReplyCount, 1);
      expect(c.currentState.errorMessage, isNull);
      final saved = store.load(c.currentState.sessionId);
      expect(saved?.turns.map((t) => t['sentText']), contains('照抄提示'));
      expect(saved?.revision, greaterThan(1));
    });

    test('別人的 tombstone 不得被中途採納：舊視角 controller 的套用提示送出必須被擋下', () async {
      // Codex round-4 P2：staging 入口若不比 writerId 就採納 tombstone，
      // 舊 controller 可搭別人的世代重新入場。
      final store = InMemoryPracticeAppliedHintStore();
      var sendCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          cost: 0,
          temperature: const PracticeTemperature(
            score: 30,
            delta: 0,
            band: 'cold',
            reason: '維持',
          ),
        );
      };

      final a = await makeRevealed(appliedHintStore: store);
      await a.setPracticeLearningMode(PracticeLearningMode.beginner);
      await a.sendMessage('hello');
      final sessionId = a.currentState.sessionId;
      // B 在此刻重建：init restore 只看得到 A 模式切換清出的世代（rev1）。
      final b = makeControllerFrom(
        repo.getById(sessionId)!,
        appliedHintStore: store,
      );

      // A 推進世代：套用提示成功送出（staged rev2），再結束拆解（clear →
      // tombstone rev3、A 的 writerId）。
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return reply(
          cost: 0,
          aiTurnCount: 2,
          temperature: const PracticeTemperature(
            score: 31,
            delta: 1,
            band: 'cold',
            reason: '延伸',
          ),
        );
      };
      await a.sendMessage(
        'A 的照抄',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: 'A 的照抄',
      );
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '整體不錯',
            strengths: ['開場自然'],
            watchouts: [],
            suggestedLine: '下次直接約她',
            vibe: '暖',
            dateChance: 'medium',
            dateChanceReason: '她有回應。',
            nextInviteMove: '先丟一個模糊邀約。',
            qualitySchemaVersion: kPracticeDebriefQualitySchemaVersion,
          );
      await a.endPractice();
      final tombstone = store.load(sessionId);
      expect(clearedAppliedHintContext(tombstone), isTrue);
      final tombstoneRevision = tombstone!.revision;
      final callsBeforeB = sendCalls;

      // B（舊視角）套用提示送出：不得採納 A 的 tombstone、不得達到 API、
      // 不得動到 tombstone。
      final priorMessages = b.currentState.messages;
      await b.sendMessage(
        'B 的照抄',
        appliedHintType: PracticeHintReplyType.steady,
        appliedHintText: 'B 的照抄',
      );
      expect(sendCalls, callsBeforeB, reason: 'B 的送出不得達到 API');
      expect(b.currentState.messages, priorMessages);
      expect(b.currentState.restoreText, 'B 的照抄');
      final after = store.load(sessionId);
      expect(clearedAppliedHintContext(after), isTrue);
      expect(after?.revision, tombstoneRevision);
    });

    test('staging 已落盤但 API 失敗 → 同一個 controller 重試必須能再到 API（回滾不得把自己鎖死）',
        () async {
      // Build & Distribute 抓到的回歸：回滾路徑的守衛清除若不帶 writerId，
      // 無主 tombstone 讓同 controller 的重試採納不了、staging 永遠撞 CAS。
      final store = InMemoryPracticeAppliedHintStore();
      var sendCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        if (sendCalls == 1) throw PracticeGenerationFailedException('boom');
        return reply(
          cost: 0,
          temperature: const PracticeTemperature(
            score: 30,
            delta: 0,
            band: 'cold',
            reason: '維持',
          ),
        );
      };
      final c = await makeRevealed(appliedHintStore: store);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);

      // 第一次：staging 落盤成功、API 失敗 → 回滾。
      await c.sendMessage(
        '照抄提示',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '照抄提示',
      );
      expect(sendCalls, 1);
      expect(c.currentState.restoreText, '照抄提示');

      // 重試：必須能重新 staging 並到達 API。
      await c.sendMessage(
        '照抄提示',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '照抄提示',
      );
      expect(sendCalls, 2, reason: '回滾後的重試被 CAS 鎖死，到不了 API');
      expect(c.currentState.errorMessage, isNull);
      expect(c.currentState.aiReplyCount, 1);
      expect(
        store.load(c.currentState.sessionId)?.turns.map((t) => t['sentText']),
        contains('照抄提示'),
      );
    });

    test('stale controller 走 owner 清除（endPractice）不得毀掉新 controller 的較新血統',
        () async {
      // Codex round-5 P2：owner clear 若無視角 guard，stale controller 可先
      // 無條件清掉較新內容、再自製自己 writerId 的 tombstone 重新入場。
      final store = InMemoryPracticeAppliedHintStore();
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      final a = await makeRevealed(appliedHintStore: store);
      await a.setPracticeLearningMode(PracticeLearningMode.beginner);
      await a.sendMessage('hello');
      final sessionId = a.currentState.sessionId;

      // B 重建並寫入較新血統（staged rev 較高）。
      final b = makeControllerFrom(
        repo.getById(sessionId)!,
        appliedHintStore: store,
      );
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            aiTurnCount: 2,
            temperature: const PracticeTemperature(
              score: 31,
              delta: 1,
              band: 'cold',
              reason: '延伸',
            ),
          );
      await b.sendMessage(
        'B 的照抄',
        appliedHintType: PracticeHintReplyType.steady,
        appliedHintText: 'B 的照抄',
      );
      final newer = store.load(sessionId);
      expect(newer?.turns.map((t) => t['sentText']), contains('B 的照抄'));
      final newerRevision = newer!.revision;

      // stale A 走 endPractice（owner 清除路徑）→ 視角落後，清除必須 no-op。
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '整體不錯',
            strengths: ['開場自然'],
            watchouts: [],
            suggestedLine: '下次直接約她',
            vibe: '暖',
            dateChance: 'medium',
            dateChanceReason: '她有回應。',
            nextInviteMove: '先丟一個模糊邀約。',
            qualitySchemaVersion: kPracticeDebriefQualitySchemaVersion,
          );
      await a.endPractice();

      final surviving = store.load(sessionId);
      expect(
        surviving?.turns.map((t) => t['sentText']),
        contains('B 的照抄'),
        reason: 'stale controller 的 owner 清除毀掉了較新血統',
      );
      expect(surviving?.revision, newerRevision);
    });

    test('視角非零時 staging 入口讀到 null → 視角不得歸零（mutation-sensitive）', () async {
      // Codex round-5 P3-A：前一個 null 測試視角本來就是 0，錯誤的「歸零」
      // 也測不出來。此測試視角 7、store 非空——歸零會讓 CAS 直接失敗。
      final store = _NullNextLoadAppliedHintStore();
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      final a = await makeRevealed(appliedHintStore: store);
      await a.setPracticeLearningMode(PracticeLearningMode.beginner);
      await a.sendMessage('hello');
      final sessionId = a.currentState.sessionId;
      a.dispose();

      // store 直接推進到 revision 7（非空、不可還原的殘turns）。
      await store.save(PracticeAppliedHintContext(
        sessionId: sessionId,
        turns: const [
          {
            'turnIndex': 9,
            'type': 'steady',
            'originalHintText': '殘',
            'sentText': '殘',
            'exact': true
          },
        ],
        revision: 7,
      ));

      // 重建 controller：init restore 同步視角 7。
      final rebuilt = makeControllerFrom(
        repo.getById(sessionId)!,
        appliedHintStore: store,
      );
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            aiTurnCount: 2,
            temperature: const PracticeTemperature(
              score: 31,
              delta: 1,
              band: 'cold',
              reason: '延伸',
            ),
          );
      store.nullNextLoad = true; // staging 入口的採納讀取收到 null
      await rebuilt.sendMessage(
        '照抄提示',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '照抄提示',
      );
      expect(rebuilt.currentState.errorMessage, isNull);
      final saved = store.load(sessionId);
      expect(saved?.revision, 8, reason: '視角若被歸零，這裡會是 CAS 失敗而非 rev8');
      expect(saved?.turns.map((t) => t['sentText']), contains('照抄提示'));
    });

    test('clear 後的視角同步收到 null（吞錯鏡像）→ 視角不得歸零，之後送出仍成功', () async {
      // Codex round-4 P3-A：production 的 Hive load 是吞錯回 null，
      // 前一個測試用 throw 沒鎖住 null 分支。
      final store = _NullNextLoadAppliedHintStore();
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );

      final c = await makeRevealed(appliedHintStore: store);
      store.nullNextLoad = true; // 模式切換 clear 後的 resync 收到 null
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      expect(store.load(c.currentState.sessionId)?.revision, 1);

      await c.sendMessage(
        '照抄提示',
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '照抄提示',
      );
      expect(c.currentState.aiReplyCount, 1);
      expect(c.currentState.errorMessage, isNull);
      final saved = store.load(c.currentState.sessionId);
      expect(saved?.turns.map((t) => t['sentText']), contains('照抄提示'));
      expect(saved?.revision, greaterThan(1));
    });

    test('同 controller：hint timeout 後對話推進（sendMessage 成功）→ 新回合 hint 鑄新 id',
        () async {
      // 記憶體 pending id 也必須綁回合指紋：對話推進後沿用舊 id，
      // server 會 replay 上一回合的舊 hint＝牛頭不對馬嘴。
      final pendingStore = InMemoryPracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: pendingStore);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      // timeout：id 保留（同回合重試沿用）
      api.hintHandler =
          (_, {profile}) async => throw TimeoutException('timeout');
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);

      // 同一個 controller 繼續聊：對話推進（aiReplyCount 1→2）＝舊 id 過期
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            aiTurnCount: 2,
            temperature: const PracticeTemperature(
              score: 32,
              delta: 2,
              band: 'cold',
              reason: '延伸',
            ),
          );
      await c.sendMessage('再聊一句');

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();

      expect(api.lastHintRequestId, isNotNull);
      expect(api.lastHintRequestId, isNot(firstId));
    });

    test('同 controller：hint timeout 後 sendMessage 失敗回滾 → 回合未推進，重試沿用同 id',
        () async {
      // sendMessage 失敗＝回合沒推進：舊 id 的 replay 保護不得被誤清，
      // 否則 server 已扣費的結果吃不到 replay 會重複扣費。
      final pendingStore = InMemoryPracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: pendingStore);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');

      api.hintHandler =
          (_, {profile}) async => throw TimeoutException('timeout');
      await c.requestHint();
      final firstId = api.lastHintRequestId;
      expect(firstId, isNotNull);

      // sendMessage 失敗回滾：aiReplyCount 不變
      api.sendHandler = (_, {profile}) async => throw Exception('network');
      await c.sendMessage('這句送不出去');
      expect(c.currentState.errorMessage, isNotNull);

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();

      expect(api.lastHintRequestId, firstId);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('requestHint mode locked（409）：同文案、isHintLoading 復位、不標 sessionComplete',
        () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      api.hintHandler =
          (_, {profile}) async => throw PracticeModeLockedException();

      await c.requestHint();

      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.sessionComplete, false);
      expect(
        c.currentState.errorMessage,
        '這位陪練女孩這一輪已用另一種模式進行中，請切回原本的模式繼續',
      );
      expect(c.currentState.messages.map((m) => m.role), ['user', 'ai']);
    });

    // ── 過期 hint 丟棄（generation 序號）──────────────────────────────────
    /// 進到「beginner、已有 ai 回覆、hint 在途（completer 未完成）」的共用起手式。
    Future<
        (
          PracticeChatController,
          Completer<PracticeHintResult>,
          Future<void>
        )> pendingHint() async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      await pumpEventQueue();

      final completer = Completer<PracticeHintResult>();
      api.hintHandler = (_, {profile}) => completer.future;
      final hintFuture = c.requestHint();
      expect(c.currentState.isHintLoading, true);
      // 等正式那一發真的送出去（先寫進手機才送）。
      await pumpEventQueue();
      expect(api.hintCallCount, 1);
      return (c, completer, hintFuture);
    }

    test('按提示、寫檔的時候續玩同一位 → 寫進去了照樣送出（扣這一次），結果不顯示、轉圈不留在新的一輪', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      await pumpEventQueue();
      api.hintHandler = (_, {profile}) async => hintResult();

      final hintFuture = c.requestHint();
      c.continueWithSamePartner(isPaid: true);
      await hintFuture;

      // 寫進手機的正式提示一定送出（#173 主審第 2 輪根因二；Bruce 2026-12-09 選定），不再撤回。
      expect(api.hintCallCount, 1);
      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.hintReplies, isEmpty);
      expect(c.currentState.hintUsedCount, 0);
      // 換過場的晚到結果不同步額度。
      expect(synced, isEmpty);
    });

    test('按提示、寫檔沒寫進去，這段時間續玩同一位：不送出，新的一輪也不顯示「提示準備失敗」', () async {
      final store = _GatedPracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: store);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      await pumpEventQueue();
      api.hintHandler = (_, {profile}) async => hintResult();
      final writeGate = Completer<void>();
      store
        ..gate = writeGate
        ..failAfterGate = true;

      final hintFuture = c.requestHint();
      await pumpEventQueue();
      c.continueWithSamePartner(isPaid: true);
      writeGate.complete();
      await hintFuture;

      expect(api.hintCallCount, 0);
      expect(c.currentState.hintFailed, isFalse);
      expect(c.currentState.errorMessage, isNull);
      expect(c.currentState.isHintLoading, isFalse);
    });

    test('按提示、寫檔的時候續玩同一位：舊的那一發寫進去照樣送出，但不算新一輪的正式送出（預先產生不會多跑一次）', () async {
      final store = _GatedPracticePendingHintStore();
      final c = await makeRevealed(pendingHintStore: store);
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      var aiTurn = 0;
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            aiTurnCount: ++aiTurn,
            hintUsedCount: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c.sendMessage('hello');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 1);

      final writeGate = Completer<void>();
      store.gate = writeGate;
      final late = Completer<PracticeHintResult>();
      api.hintHandler = (_, {profile}) => late.future;
      final hintFuture = c.requestHint();
      await pumpEventQueue();
      expect(api.hintCallCount, 0);

      // 寫檔卡住的這段時間開新一輪：新一輪的第一則回覆照常預先產生一次。
      c.continueWithSamePartner(isPaid: true);
      aiTurn = 0;
      await c.sendMessage('新一輪 hello');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 2);

      writeGate.complete();
      await pumpEventQueue();
      expect(api.hintCallCount, 1);
      late.complete(hintResult());
      await hintFuture;
      expect(c.currentState.hintReplies, isEmpty);

      // 新一輪還沒有正式送出過：第二則回覆不再預先產生（舊的那一發不重開這個額度）。
      await c.sendMessage('新一輪第二句');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 2);
    });

    test('續玩同一位期間在途 hint 回來 → 丟棄內容且不覆寫目前 usage', () async {
      final (c, completer, hintFuture) = await pendingHint();

      c.continueWithSamePartner(isPaid: true);
      completer.complete(hintResult());
      await hintFuture;

      final s = c.currentState;
      expect(s.hintReplies, isEmpty); // 過期內容不填回 UI
      expect(s.hintCoaching, isNull);
      expect(s.hintUsedCount, 0); // 新一輪計數不被舊回應污染
      expect(s.isHintLoading, false);
      expect(repo.getById(s.sessionId), isNull); // 不把舊 hint 持久化進新場
      // 這是舊場晚到值；目前場可能已消耗更多，不能用它回升全域額度。
      expect(synced, isEmpty);
    });

    test('換一位（draw）期間在途 hint 回來 → 丟棄、不污染新對象 state', () async {
      final (c, completer, hintFuture) = await pendingHint();

      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_011');
      await c.drawNewPracticeGirl();

      completer.complete(hintResult());
      await hintFuture;

      expect(c.currentState.girl!.profileId, 'practice_girl_011');
      expect(c.currentState.hintReplies, isEmpty);
      expect(c.currentState.hintUsedCount, 0);
      expect(c.currentState.isHintLoading, false);
    });

    test('續玩後在途 hint 失敗回來 → 過期錯誤不打擾新狀態（無 errorMessage/旗標）', () async {
      final (c, completer, hintFuture) = await pendingHint();

      c.continueWithSamePartner(isPaid: true);
      completer.completeError(PracticeQuotaExceededException('本月額度已用完'));
      await hintFuture;

      expect(c.currentState.errorMessage, isNull);
      expect(c.currentState.quotaExceeded, false);
      expect(c.currentState.isHintLoading, false);
    });

    test('過期舊 hint 完成 → 不得清掉較新 hint 的 pending requestId（replay 保護）', () async {
      // 舊 hint A 在途 → 續玩換場 → 新 hint B 在途（已存新 pending id）→
      // A 這時才回來：rotate 只認自己的 id，B 的 id 必須活下來供重試沿用。
      final (c, completerA, hintFutureA) = await pendingHint();

      c.continueWithSamePartner(isPaid: true);
      await c.sendMessage('新一輪 hello');
      await pumpEventQueue();

      final completerB = Completer<PracticeHintResult>();
      api.hintHandler = (_, {profile}) => completerB.future;
      final hintFutureB = c.requestHint();
      await pumpEventQueue();
      final bId = api.lastHintRequestId;
      expect(bId, isNotNull);

      // 過期的 A 成功回來：不得動到 B 的 pending id
      completerA.complete(hintResult());
      await hintFutureA;

      // B 之後 5xx 失敗 → 重試必須沿用 B 的同一個 id（若被 A 清掉會鑄新 id）
      completerB.completeError(PracticeGenerationFailedException('提示產生失敗'));
      await hintFutureB;
      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.lastHintRequestId, bId);
    });

    test('舊 controller dispose 後晚到的完成 → 不得清掉新 controller 的 pending id',
        () async {
      // autoDispose 情境：舊 controller 的在途 hint A 晚到時，共用 store 裡
      // 已是新 controller 的 id B——store 只有現值＝A 才可清。
      final pendingStore = InMemoryPracticePendingHintStore();
      final c1 = await makeRevealed(pendingHintStore: pendingStore);
      await c1.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );
      await c1.sendMessage('hello');

      final completerA = Completer<PracticeHintResult>();
      api.hintHandler = (_, {profile}) => completerA.future;
      final hintFutureA = c1.requestHint();
      final aId = api.lastHintRequestId;
      final sessionId = c1.currentState.sessionId;
      c1.dispose();

      // 模擬重建：新 controller 共用 store，聊到下一個 turn 後發起 hint B
      // （timeout 失敗 → B 的 id 保留在 store 供重試）
      final c2 = makeControllerFrom(
        repo.getById(sessionId)!,
        pendingHintStore: pendingStore,
      );
      api.sendHandler = (_, {profile}) async => reply(
            cost: 0,
            aiTurnCount: 2, // 下一個 turn：讓 B 的指紋與 A（aiCount=1）不同
            temperature: const PracticeTemperature(
              score: 32,
              delta: 2,
              band: 'cold',
              reason: '升溫',
            ),
          );
      await c2.sendMessage('again');
      api.hintHandler =
          (_, {profile}) async => throw TimeoutException('timeout');
      await c2.requestHint();
      final bId = api.lastHintRequestId;
      expect(bId, isNot(aId));
      expect(pendingStore.load()!.requestId, bId);

      // A 晚到成功：只能清自己的；B 的 replay 保護必須活著
      completerA.complete(hintResult());
      await hintFutureA;
      expect(pendingStore.load()!.requestId, bId);
    });

    test('hint 在途時 canSend=false（雙向互斥）、sendMessage no-op，完成後恢復', () async {
      final (c, completer, hintFuture) = await pendingHint();
      expect(c.currentState.canSend, false);

      // 在途時搶送：不打 API、不長泡泡
      var sendCalled = false;
      api.sendHandler = (_, {profile}) async {
        sendCalled = true;
        return reply();
      };
      await c.sendMessage('搶著送');
      expect(sendCalled, false);
      expect(c.currentState.messages, hasLength(2));

      completer.complete(hintResult());
      await hintFuture;
      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.canSend, true);
    });

    test('requestHint maps backend gate codes to clear copy', () async {
      final cases = [
        ('practice_hint_in_flight', '提示正在產生中，等一下再試。'),
        ('practice_hint_beginner_only', '這場不是新手模式，下一場切到新手模式再用 Hint。'),
        ('practice_mode_locked', '這場不是新手模式，下一場切到新手模式再用 Hint。'),
      ];

      for (final (code, expectedMessage) in cases) {
        final c = await makeRevealed();
        await c.setPracticeLearningMode(PracticeLearningMode.beginner);
        api.sendHandler = (_, {profile}) async => reply(
              cost: 0,
              temperature: const PracticeTemperature(
                score: 30,
                delta: 0,
                band: 'cold',
                reason: '維持',
              ),
            );
        await c.sendMessage('hello');
        api.hintHandler = (_, {profile}) async =>
            throw PracticeApiException(code, status: 403);

        await c.requestHint();

        expect(c.currentState.isHintLoading, false);
        expect(c.currentState.errorMessage, expectedMessage);
        expect(c.currentState.messages.map((m) => m.role), ['user', 'ai']);
      }
    });
  });

  group('Hint prefetch controller flight', () {
    PracticeChatReply assistedReply({
      int aiTurnCount = 1,
      bool complete = false,
      int? hintUsedCount = 0,
      String text = 'AI reply',
    }) =>
        reply(
          text: text,
          aiTurnCount: aiTurnCount,
          complete: complete,
          cost: 0,
          hintUsedCount: hintUsedCount,
          temperature: const PracticeTemperature(
            score: 34,
            delta: 4,
            band: 'cold',
            reason: '有延續',
            familiarityScore: 4,
            familiarityDelta: 4,
            stageLabel: '建立熟悉中',
          ),
        );

    Future<PracticeChatController> makeAssisted(
      PracticeLearningMode mode, {
      PracticeSessionRepository? repository,
      PracticePendingHintStore? pendingHintStore,
      Duration? hintPrefetchRetryDelay,
    }) async {
      if (mode == PracticeLearningMode.game) {
        api.drawHandler = ({currentProfileId}) async =>
            drawResult(profileId: 'practice_girl_004');
      }
      final c = await makeRevealed(
        repository: repository,
        pendingHintStore: pendingHintStore,
        hintPrefetchRetryDelay: hintPrefetchRetryDelay,
      );
      await c.setPracticeLearningMode(mode);
      return c;
    }

    PracticeSession assistedSession({
      required String id,
      int aiReplyCount = 1,
      int hintUsedCount = 0,
      bool ended = false,
      String practiceMode = 'beginner',
      String profileId = 'practice_girl_005',
    }) =>
        PracticeSession(
          id: id,
          createdAt: DateTime(2026, 7, 11, 12),
          aiReplyCount: aiReplyCount,
          messages: const [
            PracticeMessage(role: 'user', text: 'durable user'),
            PracticeMessage(role: 'ai', text: 'durable AI'),
          ],
          profileId: profileId,
          practiceMode: practiceMode,
          temperatureScore: 30,
          familiarityScore: 0,
          relationshipStageLabel: '建立熟悉中',
          hintUsedCount: hintUsedCount,
          debriefSummary: ended ? 'done' : null,
        );

    test('beginner AI reply fires one opaque prefetch with no formal call',
        () async {
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();

      await c.sendMessage('hello');
      await pumpEventQueue();

      expect(api.prefetchHintCallCount, 1);
      expect(api.hintCallCount, 0);
      expect(api.lastPrefetchHintPracticeMode, PracticeLearningMode.beginner);
      expect(api.lastPrefetchHintSessionId, c.currentState.sessionId);
      expect(api.lastPrefetchHintExpectedAiCount, 1);
      expect(api.lastPrefetchHintTurns!.last.text, 'AI reply');
    });

    test('Game AI reply uses the same prefetch path', () async {
      final c = await makeAssisted(PracticeLearningMode.game);
      api.sendHandler = (_, {profile}) async => assistedReply();

      await c.sendMessage('hello');
      await pumpEventQueue();

      expect(api.prefetchHintCallCount, 1);
      expect(api.hintCallCount, 0);
      expect(api.lastPrefetchHintPracticeMode, PracticeLearningMode.game);
    });

    test('standard, Hint cap, and session-complete states do not prefetch',
        () async {
      final standard = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply(cost: 0);
      await standard.sendMessage('standard');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 0);

      final capped = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async =>
          assistedReply(hintUsedCount: kMaxPracticeHintsPerRound);
      await capped.sendMessage('cap');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 0);

      final complete = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply(complete: true);
      await complete.sendMessage('complete');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 0);

      final ended = makeControllerFrom(assistedSession(
        id: 'ended-prefetch',
        ended: true,
      ));
      expect(ended.currentState.ended, true);
      expect(api.prefetchHintCallCount, 0);
    });

    test('pending prefetch is invisible to UI and does not block chat',
        () async {
      final started = Completer<void>();
      final gate = Completer<void>();
      api.prefetchHandler = (turns, {profile}) {
        if (!started.isCompleted) started.complete();
        return gate.future;
      };
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();

      await c.sendMessage('hello');
      await started.future;

      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.hintReplies, isEmpty);
      expect(c.currentState.hintCoaching, isNull);
      expect(c.currentState.hintUsedCount, 0);
      expect(c.currentState.canSend, true);
      expect(synced, isEmpty);
      expect(api.hintCallCount, 0);

      gate.complete();
      await pumpEventQueue();
    });

    test('prefetch quota/error is fully silent after chat success', () async {
      api.prefetchHandler = (turns, {profile}) async =>
          throw PracticeQuotaExceededException('prefetch quota');
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();

      await c.sendMessage('hello');
      await pumpEventQueue();

      expect(api.prefetchHintCallCount, 1);
      expect(c.currentState.errorMessage, isNull);
      expect(c.currentState.quotaExceeded, false);
      expect(c.currentState.messages.map((m) => m.role), ['user', 'ai']);
      expect(c.currentState.canSend, true);
    });

    test('unconsumed round prefetches once; formal dispatch reopens next turn',
        () async {
      var aiCount = 0;
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async =>
          assistedReply(aiTurnCount: ++aiCount, text: 'AI $aiCount');

      await c.sendMessage('one');
      await pumpEventQueue();
      await c.sendMessage('two');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 1);

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.hintCallCount, 1);

      await c.sendMessage('three');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 2);
    });

    test('formal waits for prefetch ack and dispatches with the same requestId',
        () async {
      final started = Completer<void>();
      final gate = Completer<void>();
      api.prefetchHandler = (turns, {profile}) {
        if (!started.isCompleted) started.complete();
        return gate.future;
      };
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.sendMessage('hello');
      await started.future;
      final prefetchId = api.lastPrefetchHintRequestId;
      final formalFuture = c.requestHint();
      await pumpEventQueue();
      expect(api.hintCallCount, 0);
      expect(c.currentState.isHintLoading, true);

      gate.complete();
      await formalFuture;

      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, prefetchId);
      expect(api.lastHintExpectedAiCount, 1);
      expect(api.hintRequestOrder, [
        'prefetch:$prefetchId',
        'formal:$prefetchId',
      ]);
    });

    test('formal also waits for failed prefetch then uses the same requestId',
        () async {
      final started = Completer<void>();
      final gate = Completer<void>();
      api.prefetchHandler = (turns, {profile}) {
        if (!started.isCompleted) started.complete();
        return gate.future;
      };
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.sendMessage('hello');
      await started.future;
      final prefetchId = api.lastPrefetchHintRequestId;
      final formalFuture = c.requestHint();
      await pumpEventQueue();
      expect(api.hintCallCount, 0);

      gate.completeError(PracticeGenerationFailedException('prefetch failed'));
      await formalFuture;

      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, prefetchId);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test(
        'retryable prefetch failure retries exactly once with the same '
        'requestId', () async {
      api.prefetchHandler = (turns, {profile}) async =>
          throw TimeoutException('transient prefetch timeout');
      final c = await makeAssisted(
        PracticeLearningMode.beginner,
        hintPrefetchRetryDelay: Duration.zero,
      );
      api.sendHandler = (_, {profile}) async => assistedReply();

      await c.sendMessage('hello');
      await pumpEventQueue();

      // 恰好重試一次（共兩次呼叫），沿用同一 requestId，且對 UI 完全靜默。
      expect(api.prefetchHintCallCount, 2);
      expect(api.prefetchHintRequestIds.toSet(), hasLength(1));
      expect(api.hintCallCount, 0);
      expect(c.currentState.errorMessage, isNull);
      expect(c.currentState.isHintLoading, false);

      // 兩次都失敗後，formal 仍以同一 id 派發（replay 保護不變）。
      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, api.prefetchHintRequestIds.first);
    });

    test('terminal prefetch failures never retry', () async {
      final terminalErrors = <Object>[
        PracticeApiException('請求太頻繁，請稍後再試。', status: 429),
        PracticeHintLimitException(),
        PracticeApiException('practice_hint_stale', status: 409),
        PracticeGenerationFailedException('practice_hint_prefetch_disabled'),
      ];
      var expectedCalls = 0;
      for (final error in terminalErrors) {
        api.prefetchHandler = (turns, {profile}) async => throw error;
        final c = await makeAssisted(
          PracticeLearningMode.beginner,
          hintPrefetchRetryDelay: Duration.zero,
        );
        api.sendHandler = (_, {profile}) async => assistedReply();

        await c.sendMessage('hello');
        await pumpEventQueue();

        expectedCalls++;
        expect(
          api.prefetchHintCallCount,
          expectedCalls,
          reason: '$error 屬終止類，不得重試',
        );
        expect(c.currentState.errorMessage, isNull);
      }
    });

    test('same requestId never runs two concurrent prefetch calls', () async {
      var active = 0;
      var maxActive = 0;
      api.prefetchHandler = (turns, {profile}) {
        active++;
        if (active > maxActive) maxActive = active;
        final shouldFail = api.prefetchHintCallCount == 1;
        return Future<void>.delayed(Duration.zero).then((_) {
          if (shouldFail) throw TimeoutException('transient');
        }).whenComplete(() => active--);
      };
      final c = await makeAssisted(
        PracticeLearningMode.beginner,
        hintPrefetchRetryDelay: Duration.zero,
      );
      api.sendHandler = (_, {profile}) async => assistedReply();

      await c.sendMessage('hello');
      await pumpEventQueue();

      expect(api.prefetchHintCallCount, 2);
      expect(maxActive, 1);
      expect(api.prefetchHintRequestIds.toSet(), hasLength(1));
    });

    test('formal dispatch during retry delay cancels the pending retry',
        () async {
      final started = Completer<void>();
      final gate = Completer<void>();
      api.prefetchHandler = (turns, {profile}) {
        if (!started.isCompleted) started.complete();
        return gate.future;
      };
      final c = await makeAssisted(
        PracticeLearningMode.beginner,
        hintPrefetchRetryDelay: const Duration(minutes: 1),
      );
      api.sendHandler = (_, {profile}) async => assistedReply();
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.sendMessage('hello');
      await started.future;
      final prefetchId = api.lastPrefetchHintRequestId;

      gate.completeError(TimeoutException('transient prefetch timeout'));
      await pumpEventQueue(); // 進入重試延遲視窗（timer 1 分鐘）。

      await c.requestHint();

      // 正式點擊必須立即中止重試：不多打 prefetch，formal 沿用同 id。
      expect(api.prefetchHintCallCount, 1);
      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, prefetchId);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('latest-turn formal waits for old session latch then uses a new id',
        () async {
      final started = Completer<void>();
      final oldGate = Completer<void>();
      api.prefetchHandler = (turns, {profile}) {
        if (!started.isCompleted) started.complete();
        return oldGate.future;
      };
      var aiCount = 0;
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async =>
          assistedReply(aiTurnCount: ++aiCount, text: 'AI $aiCount');
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.sendMessage('one');
      await started.future;
      final oldId = api.lastPrefetchHintRequestId;
      await c.sendMessage('two');
      final formalFuture = c.requestHint();
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 1);
      expect(api.hintCallCount, 0);

      oldGate.complete();
      await formalFuture;

      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, isNot(oldId));
      expect(api.lastFormalHintTurns!.last.text, 'AI 2');
    });

    test(
        'different-session resume while awaiting prefetch cancels formal intent',
        () async {
      final started = Completer<void>();
      final gate = Completer<void>();
      api.prefetchHandler = (turns, {profile}) {
        if (!started.isCompleted) started.complete();
        return gate.future;
      };
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.sendMessage('hello');
      await started.future;
      final formalFuture = c.requestHint();
      c.resumeSession(assistedSession(id: 'session-b'));
      gate.complete();
      await formalFuture;

      expect(api.hintCallCount, 0);
      expect(c.currentState.sessionId, 'session-b');
      expect(c.currentState.isHintLoading, false);
    });

    test('same-session resume is a no-op and preserves flight plus requestId',
        () async {
      final started = Completer<void>();
      final gate = Completer<void>();
      api.prefetchHandler = (turns, {profile}) {
        if (!started.isCompleted) started.complete();
        return gate.future;
      };
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();
      api.hintHandler = (_, {profile}) async => hintResult();

      await c.sendMessage('hello');
      await started.future;
      final sameSession = repo.getById(c.currentState.sessionId)!;
      final prefetchId = api.lastPrefetchHintRequestId;
      final formalFuture = c.requestHint();
      c.resumeSession(sameSession);
      expect(c.currentState.isHintLoading, true);

      gate.complete();
      await formalFuture;

      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, prefetchId);
      expect(c.currentState.sessionId, sameSession.id);
    });

    test(
        'rebuild without a Future keeps stored id through in-flight then replay',
        () async {
      final pendingStore = InMemoryPracticePendingHintStore();
      const requestId = 'durable-prefetch-request';
      await pendingStore.save(const PracticePendingHint(
        sessionId: 'rebuilt-prefetch',
        aiCount: 1,
        requestId: requestId,
      ));
      final c = makeControllerFrom(
        assistedSession(id: 'rebuilt-prefetch'),
        pendingHintStore: pendingStore,
      );
      api.hintHandler = (_, {profile}) async => throw PracticeApiException(
            'practice_hint_in_flight',
            status: 403,
          );

      await c.requestHint();
      expect(api.lastHintRequestId, requestId);
      expect(pendingStore.load()!.requestId, requestId);

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.formalHintRequestIds, [requestId, requestId]);
      expect(pendingStore.load(), isNull);
    });

    test(
        'lost chat response plus stale prefetch blocks Hint until chat advances',
        () async {
      final pendingStore = InMemoryPracticePendingHintStore();
      final c = await makeAssisted(
        PracticeLearningMode.beginner,
        pendingHintStore: pendingStore,
      );
      api.sendHandler = (_, {profile}) async => assistedReply();

      await c.sendMessage('first turn');
      await pumpEventQueue();
      final staleId = api.lastPrefetchHintRequestId!;
      expect(pendingStore.load()!.requestId, staleId);

      // The server may have committed this chat even though the client timed
      // out and rolled back to the prior local transcript.
      api.sendHandler =
          (_, {profile}) async => throw TimeoutException('chat response lost');
      await c.sendMessage('lost turn');
      expect(c.currentState.aiReplyCount, 1);

      api.hintHandler = (_, {profile}) async =>
          throw PracticeApiException('practice_hint_stale', status: 409);
      await c.requestHint();

      expect(api.hintCallCount, 1);
      expect(api.lastHintRequestId, staleId);
      expect(pendingStore.load()!.requestId, staleId);
      expect(
        c.currentState.errorMessage,
        '對話進度已往前，請先送出一則訊息同步，再取提示。',
      );

      // Repeated Hint taps must not mint a new id against the stale transcript.
      await c.requestHint();
      expect(api.hintCallCount, 1);
      expect(pendingStore.load()!.requestId, staleId);

      // Switching away clears only the process-local fence. The per-session
      // durable id remains, so returning to this stale local transcript cannot
      // mint a second potentially billable intent.
      final staleLocalSession = repo.getById(c.currentState.sessionId)!;
      c.resumeSession(assistedSession(id: 'stale-switch-session-b'));
      c.resumeSession(staleLocalSession);
      await c.requestHint();
      expect(api.hintCallCount, 2);
      expect(api.lastHintRequestId, staleId);
      expect(api.lastHintExpectedAiCount, 1);
      expect(
        c.currentState.errorMessage,
        '對話進度已往前，請先送出一則訊息同步，再取提示。',
      );

      // A successful chat returns the authoritative count, advances the local
      // fingerprint, and permits a fresh prefetch/formal pair.
      api.sendHandler = (_, {profile}) async =>
          assistedReply(aiTurnCount: 3, text: 'recovered AI');
      await c.sendMessage('lost turn');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 2);
      final recoveredId = api.lastPrefetchHintRequestId!;
      expect(recoveredId, isNot(staleId));

      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();
      expect(api.hintCallCount, 3);
      expect(api.lastHintRequestId, recoveredId);
      expect(api.lastHintExpectedAiCount, 3);
    });

    test(
        'same-session second send cannot outrun prior turn persistence rollback',
        () async {
      final controlled = _ControlledPracticeSessionRepository(box);
      final saveStarted = Completer<void>();
      final saveGate = Completer<void>();
      controlled.saveHandler = (session) {
        if (!saveStarted.isCompleted) saveStarted.complete();
        return saveGate.future;
      };
      final prior = assistedSession(id: 'send-pipeline-race');
      final c = makeControllerFrom(prior, repository: controlled);
      var sendCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return assistedReply(
          aiTurnCount: 2,
          text: 'AI response $sendCalls',
        );
      };

      final firstSend = c.sendMessage('A');
      await saveStarted.future;
      expect(c.currentState.isSending, false);

      // isSending is intentionally false so Hint can wait on the persistence
      // placeholder, but a second chat send must remain single-owner.
      await c.sendMessage('B');
      expect(sendCalls, 1);
      expect(c.currentState.messages.last.text, 'AI response 1');

      saveGate.completeError(StateError('A persistence failed'));
      await firstSend;
      expect(c.currentState.messages, prior.messages);
      expect(c.currentState.aiReplyCount, prior.aiReplyCount);

      // The failed owner's finally releases only its own token, so retry works.
      controlled.saveHandler = null;
      await c.sendMessage('B retry');
      expect(sendCalls, 2);
      expect(c.currentState.messages.last.text, 'AI response 2');
    });

    test('pending turn persistence gates send and debrief until rollback',
        () async {
      final controlled = _ControlledPracticeSessionRepository(box);
      final saveStarted = Completer<void>();
      final saveGate = Completer<void>();
      controlled.saveHandler = (session) {
        if (!saveStarted.isCompleted) saveStarted.complete();
        return saveGate.future;
      };
      final prior = assistedSession(id: 'turn-durability-gate');
      final c = makeControllerFrom(prior, repository: controlled);
      var sendCalls = 0;
      var debriefCalls = 0;
      api.sendHandler = (_, {profile}) async {
        sendCalls++;
        return assistedReply(aiTurnCount: 2, text: 'AI durable pending');
      };
      api.debriefHandler = (_, {profile}) async {
        debriefCalls++;
        return const PracticeDebrief(
          summary: 'must not run',
          strengths: [],
          watchouts: [],
          suggestedLine: 'must not run',
          vibe: '中性',
        );
      };

      final send = c.sendMessage('A');
      await saveStarted.future;

      expect(c.currentState.isSending, false);
      expect(c.currentState.isPersistingTurn, true);
      expect(c.currentState.canSend, false);
      expect(c.currentState.canDebrief, false);
      expect(c.currentState.canRequestHint, true);

      await c.sendMessage('B');
      await c.endPractice();
      expect(sendCalls, 1);
      expect(debriefCalls, 0);

      saveGate.completeError(StateError('turn persistence failed'));
      await send;
      expect(c.currentState.isPersistingTurn, false);
      expect(c.currentState.messages, prior.messages);
      expect(c.currentState.aiReplyCount, prior.aiReplyCount);
      expect(debriefCalls, 0);
    });

    test(
        'draw cannot overlap turn persistence or resurrect its gate on failure',
        () async {
      final controlled = _ControlledPracticeSessionRepository(box);
      final saveStarted = Completer<void>();
      final saveGate = Completer<void>();
      controlled.saveHandler = (session) {
        if (!saveStarted.isCompleted) saveStarted.complete();
        return saveGate.future;
      };
      final c = makeControllerFrom(
        assistedSession(id: 'draw-persist-race'),
        repository: controlled,
      );
      api.sendHandler = (_, {profile}) async =>
          assistedReply(aiTurnCount: 2, text: 'AI durable pending');
      final drawGate = Completer<PracticeDrawResult>();
      api.drawHandler = ({currentProfileId}) => drawGate.future;

      final send = c.sendMessage('A');
      await saveStarted.future;
      expect(c.currentState.isPersistingTurn, true);

      await c.drawNewPracticeGirl();
      expect(api.drawCallCount, 0);
      expect(c.currentState.isPersistingTurn, true);

      saveGate.complete();
      await send;
      expect(c.currentState.isPersistingTurn, false);

      final draw = c.drawNewPracticeGirl();
      await pumpEventQueue();
      expect(api.drawCallCount, 1);
      expect(c.currentState.isDrawing, true);

      drawGate.completeError(StateError('delayed draw failure'));
      await draw;
      expect(c.currentState.isPersistingTurn, false);
      expect(c.currentState.isRevealed, true);
      expect(c.currentState.canSend, true);
      expect(c.currentState.canDebrief, true);
    });

    test(
        'second-turn persist failure aborts awaiting formal and fully rolls back',
        () async {
      final controlled = _ControlledPracticeSessionRepository(box);
      final saveStarted = Completer<void>();
      final saveGate = Completer<void>();
      controlled.saveHandler = (session) {
        if (!saveStarted.isCompleted) saveStarted.complete();
        return saveGate.future;
      };
      final prior = assistedSession(id: 'persist-failure');
      final c = makeControllerFrom(
        prior,
        repository: controlled,
      );
      api.sendHandler = (_, {profile}) async =>
          assistedReply(aiTurnCount: 2, text: 'phantom AI');
      api.hintHandler = (_, {profile}) async => hintResult();

      final sendFuture = c.sendMessage('second turn');
      await saveStarted.future;
      final formalFuture = c.requestHint();
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 0);
      expect(api.hintCallCount, 0);

      saveGate.completeError(StateError('local persistence failed'));
      await sendFuture;
      await formalFuture;

      expect(api.prefetchHintCallCount, 0);
      expect(api.hintCallCount, 0);
      expect(c.currentState.aiReplyCount, prior.aiReplyCount);
      expect(c.currentState.messages, prior.messages);
      expect(c.currentState.isHintLoading, false);

      controlled.saveHandler = null;
      await c.sendMessage('durable retry');
      await pumpEventQueue();
      expect(api.prefetchHintCallCount, 1);
    });

    test(
        'old persist failure cannot overwrite resumed session or its formal loading',
        () async {
      final controlled = _ControlledPracticeSessionRepository(box);
      final saveStarted = Completer<void>();
      final saveGate = Completer<void>();
      controlled.saveHandler = (session) {
        if (!saveStarted.isCompleted) saveStarted.complete();
        return saveGate.future;
      };
      final c = makeControllerFrom(
        assistedSession(id: 'session-a'),
        repository: controlled,
      );
      api.sendHandler = (_, {profile}) async =>
          assistedReply(aiTurnCount: 2, text: 'A pending AI');
      final sendFuture = c.sendMessage('A second turn');
      await saveStarted.future;

      c.resumeSession(assistedSession(id: 'session-b'));
      final bFormalGate = Completer<PracticeHintResult>();
      api.hintHandler = (_, {profile}) => bFormalGate.future;
      final bFormalFuture = c.requestHint();
      await pumpEventQueue();
      expect(api.hintCallCount, 1);
      expect(c.currentState.isHintLoading, true);

      saveGate.completeError(StateError('A persistence failed'));
      await sendFuture;
      expect(c.currentState.sessionId, 'session-b');
      expect(c.currentState.isHintLoading, true);
      expect(api.prefetchHintCallCount, 0);

      bFormalGate.complete(hintResult());
      await bFormalFuture;
      expect(c.currentState.sessionId, 'session-b');
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('late formal A completion cannot clear newer formal B loading',
        () async {
      final c = await makeAssisted(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => assistedReply();
      await c.sendMessage('A');
      await pumpEventQueue();

      final aGate = Completer<PracticeHintResult>();
      final bGate = Completer<PracticeHintResult>();
      var formalIndex = 0;
      api.hintHandler = (_, {profile}) {
        formalIndex++;
        return formalIndex == 1 ? aGate.future : bGate.future;
      };
      final aFuture = c.requestHint();
      await pumpEventQueue();
      expect(c.currentState.isHintLoading, true);

      c.resumeSession(assistedSession(id: 'newer-b'));
      final bFuture = c.requestHint();
      await pumpEventQueue();
      expect(api.hintCallCount, 2);
      expect(c.currentState.isHintLoading, true);

      aGate.complete(hintResult());
      await aFuture;
      expect(c.currentState.sessionId, 'newer-b');
      expect(c.currentState.isHintLoading, true);

      bGate.complete(hintResult());
      await bFuture;
      expect(c.currentState.isHintLoading, false);
      expect(c.currentState.hintReplies, hasLength(2));
    });

    test('late A Hint response cannot raise usage after current B synced lower',
        () async {
      final c = makeControllerFrom(assistedSession(id: 'usage-late-a'));
      final aGate = Completer<PracticeHintResult>();
      var formalIndex = 0;
      api.hintHandler = (_, {profile}) {
        formalIndex++;
        if (formalIndex == 1) return aGate.future;
        return Future.value(hintResult(
          monthly: 18,
          daily: 8,
          requestId: api.lastHintRequestId,
        ));
      };

      final aFuture = c.requestHint();
      await pumpEventQueue();
      c.resumeSession(assistedSession(id: 'usage-current-b'));
      await c.requestHint();
      expect(synced, [
        [18, 8]
      ]);

      aGate.complete(hintResult(
        monthly: 19,
        daily: 9,
        requestId: api.formalHintRequestIds.first,
      ));
      await aFuture;

      expect(c.currentState.sessionId, 'usage-current-b');
      expect(synced, [
        [18, 8]
      ]);
    });

    test(
        'A Hint in-flight survives switch to B and restart back into A with the same id',
        () async {
      final pendingStore = InMemoryPracticePendingHintStore();
      final sessionA = assistedSession(id: 'pending-hint-session-a');
      final first = makeControllerFrom(
        sessionA,
        pendingHintStore: pendingStore,
      );
      final aGate = Completer<PracticeHintResult>();
      api.hintHandler = (_, {profile}) => aGate.future;

      final oldAFuture = first.requestHint();
      await pumpEventQueue();
      final aRequestId = api.lastHintRequestId;
      expect(aRequestId, isNotNull);
      expect(
        pendingStore
            .loadFor(
                sessionId: sessionA.id,
                aiCount: sessionA.aiReplyCount,
                ownerId: null)
            ?.requestId,
        aRequestId,
      );

      first.resumeSession(assistedSession(id: 'pending-hint-session-b'));
      expect(
        pendingStore
            .loadFor(
                sessionId: sessionA.id,
                aiCount: sessionA.aiReplyCount,
                ownerId: null)
            ?.requestId,
        aRequestId,
      );
      first.dispose();

      api.hintHandler = (_, {profile}) async => hintResult();
      final rebuiltA = makeControllerFrom(
        sessionA,
        pendingHintStore: pendingStore,
      );
      await rebuiltA.requestHint();

      expect(api.lastHintRequestId, aRequestId);

      aGate.complete(hintResult());
      await oldAFuture;
    });

    test('Hint in-flight gates Debrief until Hint settles', () async {
      final c = makeControllerFrom(assistedSession(id: 'hint-debrief-gate'));
      final hintGate = Completer<PracticeHintResult>();
      var debriefCalls = 0;
      api.hintHandler = (_, {profile}) => hintGate.future;
      api.debriefHandler = (_, {profile}) async {
        debriefCalls++;
        return const PracticeDebrief(
          summary: 'must wait',
          strengths: [],
          watchouts: [],
          suggestedLine: 'must wait',
          vibe: '中性',
        );
      };

      final hintFuture = c.requestHint();
      await pumpEventQueue();
      expect(c.currentState.isHintLoading, true);
      expect(c.currentState.canDebrief, false);

      await c.endPractice();
      expect(debriefCalls, 0);

      hintGate.complete(hintResult());
      await hintFuture;
      expect(c.currentState.canDebrief, true);
    });
  });

  // ── 圖鑑解鎖記錄（onProfileUnlocked side-channel）────────────────────────
  group('圖鑑解鎖記錄 onProfileUnlocked', () {
    PracticeChatController makeCollector(
      List<String> sink, {
      PracticeSession? initialSession,
      void Function(String)? onProfileUnlocked,
    }) {
      final c = PracticeChatController(
        api: api,
        repository: repo,
        draftStore: draftStore,
        onProfileUnlocked: onProfileUnlocked ?? sink.add,
        initialSession: initialSession,
        sessionId: initialSession == null ? 'sess-1' : null,
        createdAt: initialSession == null ? DateTime(2026, 6, 26, 13, 0) : null,
      );
      addTearDown(c.dispose);
      return c;
    }

    PracticeSession openSession(String profileId) => PracticeSession(
          id: 'open-1',
          createdAt: DateTime(2026, 6, 26, 12),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: '嗯？'),
          ],
          profileId: profileId,
        );

    test('locked 進場（無 session／draft）→ 不觸發', () async {
      final unlocked = <String>[];
      makeCollector(unlocked);
      await pumpEventQueue();
      expect(unlocked, isEmpty);
    });

    test('翻牌成功 → 記錄抽到的 profileId', () async {
      final unlocked = <String>[];
      final c = makeCollector(unlocked);
      await c.drawNewPracticeGirl();
      await pumpEventQueue();
      expect(unlocked, ['practice_girl_010']);
    });

    test('翻牌失敗 → 不記錄', () async {
      api.drawHandler = ({currentProfileId}) async => throw Exception('boom');
      final unlocked = <String>[];
      final c = makeCollector(unlocked);
      await c.drawNewPracticeGirl();
      await pumpEventQueue();
      expect(unlocked, isEmpty);
    });

    // 只有真的翻到牌才算解鎖。還原本機舊場／草稿都不是——那正是本機圖鑑
    // 混進沒抽過的人的來源（server 的翻牌事件才是真相源）。
    test('initialSession 還原 → 不記錄（還原舊場不是翻牌）', () async {
      final unlocked = <String>[];
      makeCollector(unlocked, initialSession: openSession('practice_girl_009'));
      await pumpEventQueue();
      expect(unlocked, isEmpty);
    });

    test('有效 draft 還原 → 不記錄', () async {
      await draftStore.save(draftFor('practice_girl_005'));
      final unlocked = <String>[];
      makeCollector(unlocked);
      await pumpEventQueue();
      expect(unlocked, isEmpty);
    });

    test('resumeSession → 不記錄', () async {
      final unlocked = <String>[];
      final c = makeCollector(unlocked);
      await pumpEventQueue();
      expect(unlocked, isEmpty);

      c.resumeSession(openSession('practice_girl_009'));
      await pumpEventQueue();
      expect(unlocked, isEmpty);
    });

    test('startSessionWithProfile（圖鑑點進來）→ 不記錄', () async {
      final unlocked = <String>[];
      final c = makeCollector(unlocked);
      await pumpEventQueue();

      c.startSessionWithProfile('practice_girl_005');
      await pumpEventQueue();
      expect(unlocked, isEmpty);
    });

    test('callback 丟例外 → 翻牌主流程不受影響', () async {
      final c = makeCollector(
        <String>[],
        onProfileUnlocked: (_) => throw StateError('collection boom'),
      );
      await c.drawNewPracticeGirl();
      await pumpEventQueue();
      expect(c.currentState.drawStatus, PracticeDrawStatus.revealed);
      expect(c.currentState.girl!.profileId, 'practice_girl_010');
    });
  });

  // ── 圖鑑點已抽卡進對話：startSessionWithProfile ──────────────────────────
  group('startSessionWithProfile', () {
    PracticeSession openSessionFor(String profileId) => PracticeSession(
          id: 'open-9',
          createdAt: DateTime(2026, 6, 26, 12),
          aiReplyCount: 1,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: '嗯？'),
          ],
          profileId: profileId,
        );

    test('重新開始：有沒收尾的舊場也一定開新的一場', () async {
      await repo.save(openSessionFor('practice_girl_009'));
      final c = makeController();

      c.startFreshSessionWithProfile('practice_girl_009');

      final s = c.currentState;
      expect(s.sessionId, isNot('open-9'));
      expect(s.girl!.profileId, 'practice_girl_009');
      expect(s.messages, isEmpty);
    });

    test('無既有場次 → 以該角色免費開新局（revealed、空 transcript、第 1 輪）', () {
      final c = makeController();
      expect(c.currentState.drawStatus, PracticeDrawStatus.locked);

      c.startSessionWithProfile('practice_girl_005');

      final s = c.currentState;
      expect(s.girl!.profileId, 'practice_girl_005');
      expect(s.drawStatus, PracticeDrawStatus.revealed);
      expect(s.messages, isEmpty);
      expect(s.roundIndex, 1);
      expect(s.visiblePracticeThreadId, s.sessionId);
    });

    test('有既有場次 → 續玩該場（sessionId 相同、transcript 保留）', () async {
      await repo.save(openSessionFor('practice_girl_009'));
      final c = makeController();

      c.startSessionWithProfile('practice_girl_009');

      final s = c.currentState;
      expect(s.sessionId, 'open-9');
      expect(s.girl!.profileId, 'practice_girl_009');
      expect(s.messages.map((m) => m.text), ['嗨', '嗯？']);
      expect(s.drawStatus, PracticeDrawStatus.revealed);
    });

    test('只剩已完成（debrief）場 → 不 resume，免費開新局（Codex R1 P2）', () async {
      await repo.save(PracticeSession(
        id: 'done-9',
        createdAt: DateTime(2026, 6, 26, 14),
        aiReplyCount: 2,
        debriefSummary: '拆解完了',
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: '嗯？'),
        ],
        profileId: 'practice_girl_009',
      ));
      final c = makeController();

      c.startSessionWithProfile('practice_girl_009');

      final s = c.currentState;
      expect(s.sessionId, isNot('done-9')); // 已拆解場不可續玩（比照 _canResume）
      expect(s.girl!.profileId, 'practice_girl_009');
      expect(s.messages, isEmpty);
      expect(s.roundIndex, 1);
    });

    // ── 按「完成」收尾：closed 場不可續玩（拆解失敗也能真正離開這局）──────
    test('已 closed 場 → 不 resume，免費開新局', () async {
      await repo
          .save(openSessionFor('practice_girl_009').copyWith(closed: true));
      final c = makeController();

      c.startSessionWithProfile('practice_girl_009');

      final s = c.currentState;
      expect(s.sessionId, isNot('open-9'));
      expect(s.girl!.profileId, 'practice_girl_009');
      expect(s.messages, isEmpty);
      expect(s.roundIndex, 1);
    });

    test('closeCurrentSession：把當前場持久化標記為 closed，回 true', () async {
      final session = openSessionFor('practice_girl_009');
      await repo.save(session);
      final c = makeControllerFrom(session);
      expect(c.currentState.sessionId, 'open-9');

      expect(await c.closeCurrentSession(), true);

      expect(repo.getById('open-9')!.closed, true);
    });

    test('closeCurrentSession：場次從未持久化 → no-op 回 true 不 crash', () async {
      final c = makeController(); // locked 狀態，repo 無此場
      expect(await c.closeCurrentSession(), true);
      expect(repo.getById(c.currentState.sessionId), isNull);
    });

    test('closeCurrentSession：save 失敗 → 回 false，場仍是 open', () async {
      final session = openSessionFor('practice_girl_009');
      await repo.save(session);
      final controlled = _ControlledPracticeSessionRepository(box);
      controlled.saveHandler =
          (_) async => throw HiveError('simulated close save failure');
      final c = makeControllerFrom(session, repository: controlled);

      expect(await c.closeCurrentSession(), false);

      expect(controlled.getById('open-9')!.closed, false);
    });

    test('close 後 in-flight 訊息完成觸發 _persist → closed 不被覆寫回 open', () async {
      final session = openSessionFor('practice_girl_009');
      await repo.save(session);
      final c = makeControllerFrom(session);
      final gate = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => gate.future;

      final sending = c.sendMessage('還在飛的最後一句');
      expect(await c.closeCurrentSession(), true);
      expect(repo.getById('open-9')!.closed, true);

      gate.complete(reply(text: '嗯', aiTurnCount: 2));
      await sending;

      // _persist 以 state 重建整列；若沒保留既有 closed，這裡會退回 false。
      expect(repo.getById('open-9')!.closed, true);
    });

    test('較新已完成場＋較舊未完成場 → 續玩較舊未完成場', () async {
      await repo.save(openSessionFor('practice_girl_009'));
      await repo.save(PracticeSession(
        id: 'done-9-newer',
        createdAt: DateTime(2026, 6, 27, 9),
        aiReplyCount: 2,
        debriefSummary: '拆解完了',
        messages: const [PracticeMessage(role: 'user', text: '第二場')],
        profileId: 'practice_girl_009',
      ));
      final c = makeController();

      c.startSessionWithProfile('practice_girl_009');

      final s = c.currentState;
      expect(s.sessionId, 'open-9');
      expect(s.messages.map((m) => m.text), ['嗨', '嗯？']);
    });

    test('開新局不打 draw API、不寫翻牌 draft／pending draw', () {
      final pendingStore = InMemoryPracticePendingDrawStore();
      final c = makeController(pendingDrawStore: pendingStore);

      c.startSessionWithProfile('practice_girl_005');

      expect(c.currentState.girl!.profileId, 'practice_girl_005');
      expect(api.drawCallCount, 0); // 不打 drawProfile
      expect(draftStore.load(), isNull); // 不寫翻牌 draft
      expect(pendingStore.load(), isNull); // 不碰 pending draw store
    });

    test('catalog 解析不到 profileId → 不碰 state', () {
      final c = makeController();
      final before = c.currentState;

      c.startSessionWithProfile('no_such_profile');

      expect(identical(c.currentState, before), isTrue);
    });

    test('prior 帶錯誤旗標 → 開新局重設 errorMessage 與 draw 旗標', () async {
      // 先讓翻牌吃 402，製造 errorMessage 非 null＋drawUpgradeRequired 的 prior。
      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeDrawUpgradeRequiredException(extraCostMessages: 5);
      final c = makeController();
      await c.drawNewPracticeGirl();
      expect(c.currentState.errorMessage, isNotNull);
      expect(c.currentState.drawUpgradeRequired, true);

      c.startSessionWithProfile('practice_girl_005');

      final s = c.currentState;
      expect(s.girl!.profileId, 'practice_girl_005');
      expect(s.errorMessage, isNull);
      expect(s.drawUpgradeRequired, false);
      expect(s.drawQuotaExceeded, false);
    });
  });

  group('案2：practice 溫度歷史事件', () {
    test('beginner 模式收到溫度 → endPractice 收操落一筆 practice 事件', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            temperature: const PracticeTemperature(
              score: 38,
              delta: 8,
              band: 'cold',
              reason: '有具體延伸話題',
              familiarityScore: 12,
              familiarityDelta: 12,
              stageLabel: '破冰',
            ),
          );
      await c.sendMessage('嗨');
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '整體不錯',
            strengths: ['開場自然'],
            watchouts: [],
            suggestedLine: '下次直接約她',
            vibe: '暖',
          );
      await c.endPractice();

      expect(history.events.length, 1);
      final event = history.events.single;
      expect(event.kind, AnalysisHistoryKind.practice);
      expect(event.profileId, isNotNull);
      expect(event.roundIndex, 1);
      expect(event.temperatureScore, 38);
      expect(event.familiarityScore, 12);
      expect(event.relationshipStageLabel, '破冰');
    });

    test('新手模式局中多次送訊息＋求 hint 絕不寫事件，收操恰記一筆終溫', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(
            temperature: const PracticeTemperature(
              score: 38,
              delta: 8,
              band: 'cold',
              reason: '有具體延伸話題',
              familiarityScore: 12,
              familiarityDelta: 12,
              stageLabel: '破冰',
            ),
          );
      await c.sendMessage('嗨');
      api.sendHandler = (_, {profile}) async => reply(
            temperature: const PracticeTemperature(
              score: 45,
              delta: 7,
              band: 'warm',
              reason: '互動加溫',
              familiarityScore: 20,
              familiarityDelta: 8,
              stageLabel: '建立熟悉中',
            ),
          );
      await c.sendMessage('妳今天過得如何');
      api.hintHandler = (_, {profile}) async => hintResult();
      await c.requestHint();

      expect(history.events, isEmpty); // 局中（送訊息/hint 的 _persist）絕不寫

      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '整體不錯',
            strengths: ['開場自然'],
            watchouts: [],
            suggestedLine: '下次直接約她',
            vibe: '暖',
          );
      await c.endPractice();

      expect(history.events.length, 1); // 每局收操恰一筆
      expect(history.events.single.temperatureScore, 45); // 記終溫
    });

    test('standard 模式（temperatureScore null）→ 絕不寫事件', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('嗨');

      expect(history.events, isEmpty);
    });

    test('endPractice（debrief 後 _persist）也只在有溫度時寫', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply();
      api.debriefHandler = (_, {profile}) async => const PracticeDebrief(
            summary: '整體不錯',
            strengths: ['開場自然'],
            watchouts: [],
            suggestedLine: '下次直接約她',
            vibe: '暖',
          );
      await c.sendMessage('嗨');
      await c.endPractice();

      expect(history.events, isEmpty); // standard 全程無溫度
    });
  });

  group('SR 限定翻牌券抽', () {
    test('srTicket: true → api 收到旗標，成功揭曉新卡', () async {
      final c = makeController();
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_016');

      await c.drawNewPracticeGirl(srTicket: true);

      expect(api.lastDrawSrTicket, true);
      expect(c.currentState.girl?.profileId, 'practice_girl_016');
      expect(c.currentState.isRevealed, true);
    });

    test('預設一般抽 → srTicket false', () async {
      final c = makeController();
      api.drawHandler = ({currentProfileId}) async => drawResult();

      await c.drawNewPracticeGirl();

      expect(api.lastDrawSrTicket, false);
    });

    test('券抽成功不覆寫每日翻牌額度欄位（response 佔位值不得污染 UI）', () async {
      final c = makeController();
      // 先一般抽建立每日額度基準（allowance 3 / used 1 / remaining 2 / 加抽 5）。
      api.drawHandler = ({currentProfileId}) async => drawResult(
            freeAllowance: 3,
            freeUsed: 1,
            freeRemaining: 2,
            extraCost: 5,
          );
      await c.drawNewPracticeGirl();

      // 券抽 response 帶佔位值（allowance 3 / used 0 / remaining 0 / 加抽 0）。
      api.drawHandler = ({currentProfileId}) async => drawResult(
            profileId: 'practice_girl_016',
            freeAllowance: 3,
            freeUsed: 0,
            freeRemaining: 0,
            extraCost: 0,
          );
      await c.drawNewPracticeGirl(srTicket: true);

      expect(c.currentState.girl?.profileId, 'practice_girl_016');
      expect(c.currentState.drawFreeAllowance, 3);
      expect(c.currentState.drawFreeUsed, 1);
      expect(c.currentState.drawFreeRemaining, 2);
      expect(c.currentState.drawExtraCost, 5);
    });

    test('券已用（PracticeSrTicketUnavailableException）→ 保留原對象＋提示', () async {
      final c = makeController();
      api.drawHandler = ({currentProfileId}) async => drawResult();
      await c.drawNewPracticeGirl();
      final priorGirl = c.currentState.girl?.profileId;

      api.drawHandler = ({currentProfileId}) async =>
          throw PracticeSrTicketUnavailableException();
      await c.drawNewPracticeGirl(srTicket: true);

      expect(c.currentState.girl?.profileId, priorGirl);
      expect(c.currentState.errorMessage, contains('用過'));
      expect(c.currentState.isRevealed, true);
    });

    test('券抽網路失敗 → 重試沿用同 requestId（server replay 不雙耗券）', () async {
      final store = InMemoryPracticePendingDrawStore();
      final c = makeController(pendingDrawStore: store);
      api.drawHandler = ({currentProfileId}) async => throw Exception('網路');
      await c.drawNewPracticeGirl(srTicket: true);
      final firstId = api.lastDrawRequestId;

      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_016');
      await c.drawNewPracticeGirl(srTicket: true);

      expect(api.lastDrawRequestId, firstId);
      expect(c.currentState.girl?.profileId, 'practice_girl_016');
    });

    test('一般抽失敗留下的 pending id 不得被券抽沿用（意圖不同）', () async {
      final store = InMemoryPracticePendingDrawStore();
      final c = makeController(pendingDrawStore: store);
      api.drawHandler = ({currentProfileId}) async => throw Exception('網路');
      await c.drawNewPracticeGirl();
      final normalId = api.lastDrawRequestId;

      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_016');
      await c.drawNewPracticeGirl(srTicket: true);

      expect(api.lastDrawRequestId, isNot(normalId));
    });
  });

  group('案2 B：practice 事件保存本輪條件、同場冪等', () {
    PracticeTemperature temp(int score) => PracticeTemperature(
          score: score,
          delta: 5,
          band: 'cold',
          reason: 'r',
          familiarityScore: 10,
          familiarityDelta: 5,
          stageLabel: '破冰',
        );
    const debrief = PracticeDebrief(
      summary: '整體不錯',
      strengths: ['開場自然'],
      watchouts: [],
      suggestedLine: '下次直接約她',
      vibe: '暖',
      idempotencyRequestId: 'debrief-req-history',
    );

    test(
        'beginner 收操 → 事件帶解析後難度、模式、AI 回覆數、session id；id 固定 practice:<sessionId>',
        () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      // aiReplyCount 以 server 回的 aiTurnCount 為準（不是本機累加）。
      api.sendHandler =
          (_, {profile}) async => reply(aiTurnCount: 1, temperature: temp(38));
      await c.sendMessage('嗨');
      api.sendHandler =
          (_, {profile}) async => reply(aiTurnCount: 2, temperature: temp(41));
      await c.sendMessage('妳今天過得如何');
      api.debriefHandler = (_, {profile}) async => debrief;
      await c.endPractice();

      final sessionId = c.currentState.sessionId;
      final event = history.events.single;
      expect(event.id, 'practice:$sessionId');
      expect(event.practiceSessionId, sessionId);
      expect(event.practiceMode, 'beginner');
      expect(event.practiceDifficulty, c.currentState.difficulty);
      expect(
        ['easy', 'normal', 'challenge'],
        contains(event.practiceDifficulty),
      ); // 存解析後的值，不是 random 偏好
      expect(event.aiReplyCount, 2);
      expect(event.roundIndex, 1);
    });

    test('game 收操 → mode 為 game，不被當成 beginner', () async {
      api.drawHandler = ({currentProfileId}) async =>
          drawResult(profileId: 'practice_girl_004');
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.game);
      api.sendHandler = (_, {profile}) async => reply(temperature: temp(40));
      await c.sendMessage('嗨');
      api.debriefHandler = (_, {profile}) async => debrief;
      await c.endPractice();

      expect(history.events.single.practiceMode, 'game');
    });

    test('續同一位第二輪 → 新 id、roundIndex 2、AI 回覆數只計第二輪', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(temperature: temp(38));
      await c.sendMessage('嗨');
      await c.sendMessage('第二句');
      api.debriefHandler = (_, {profile}) async => debrief;
      await c.endPractice();
      final firstId = history.events.single.id;

      c.continueWithSamePartner(isPaid: true);
      api.sendHandler = (_, {profile}) async => reply(temperature: temp(50));
      await c.sendMessage('再聊');
      await c.endPractice();

      expect(history.events.length, 2);
      final second = history.events.last;
      expect(second.id, isNot(firstId));
      expect(second.roundIndex, 2);
      expect(second.aiReplyCount, 1);
      expect(second.temperatureScore, 50);
    });

    test('同一場 append 重做兩次 → repository 只有一筆（id 覆寫）', () async {
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(temperature: temp(38));
      await c.sendMessage('嗨');
      api.debriefHandler = (_, {profile}) async => debrief;
      await c.endPractice();
      final event = history.events.single;

      // 模擬同場再寫一次（例如日後的補寫路徑）：走同一個 id。
      await history.append(event);

      expect(history.events.length, 1);
      expect(history.events.single.id, 'practice:${c.currentState.sessionId}');
    });

    test('history append 丟錯 → 拆解卡保留、transport 確認照常、不重扣額度', () async {
      history = _ThrowingHistoryRepository();
      final confirmed = <(String, String)>[];
      api.confirmDebriefHandler = (sessionId, requestId) async {
        confirmed.add((sessionId, requestId));
      };
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(temperature: temp(38));
      await c.sendMessage('嗨');
      final syncedBefore = synced.length;
      api.debriefHandler = (_, {profile}) async => debrief;
      await c.endPractice();

      expect(c.currentState.debrief, isNotNull);
      expect(c.currentState.sessionComplete, isTrue);
      expect(c.currentState.debriefFailed, isFalse);
      expect(synced.length, syncedBefore);
      expect(repo.getById(c.currentState.sessionId)?.debriefSummary, '整體不錯');
      expect(confirmed, [
        (c.currentState.sessionId, 'debrief-req-history'),
      ]);
    });

    test('transport 確認丟錯 → non-null requestId 已送確認，事件仍不漏記', () async {
      String? confirmedRequestId;
      api.confirmDebriefHandler = (sessionId, requestId) async {
        confirmedRequestId = requestId;
        throw StateError('confirm down');
      };
      final c = await makeRevealed();
      await c.setPracticeLearningMode(PracticeLearningMode.beginner);
      api.sendHandler = (_, {profile}) async => reply(temperature: temp(38));
      await c.sendMessage('嗨');
      api.debriefHandler = (_, {profile}) async => debrief;
      await c.endPractice();

      expect(confirmedRequestId, 'debrief-req-history');
      expect(history.events.length, 1);
      expect(history.events.single.temperatureScore, 38);
    });

    test('standard 收操 → 不因補欄位而產生假的溫度事件', () async {
      final c = await makeRevealed();
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('嗨');
      api.debriefHandler = (_, {profile}) async => debrief;
      await c.endPractice();

      expect(history.events, isEmpty);
    });
  });

  // ── 生活圈私訊引用（規格 9.2，PR-9c）────────────────────────────────────
  group('生活圈私訊引用（PR-9c）', () {
    const girlId = 'practice_girl_010';

    PracticeChatQuote quoteOf(
      String profileId, {
      int slot = 0,
      String body = '今天的夕陽好美',
    }) =>
        PracticeChatQuote(
          postKey: 'g:$profileId:2026-12-07:$slot',
          profileId: profileId,
          body: body,
          postedAt: DateTime.utc(2026, 12, 7, 10),
        );

    final quote = quoteOf(girlId);
    final ref = quote.postKey;

    PracticeSession sessionWith({
      required String id,
      int aiReplyCount = 1,
      List<PracticeMessage> messages = const [
        PracticeMessage(role: 'user', text: '嗨'),
        PracticeMessage(role: 'ai', text: '嗯？'),
      ],
      String? debriefSummary,
      bool closed = false,
      String? practiceMode,
    }) =>
        PracticeSession(
          id: id,
          createdAt: DateTime(2026, 12, 7, 12),
          aiReplyCount: aiReplyCount,
          messages: messages,
          profileId: girlId,
          practiceMode: practiceMode,
          debriefSummary: debriefSummary,
          closed: closed,
        );

    PracticeDebrief debrief() => const PracticeDebrief(
          summary: '整體不錯',
          strengths: ['開場自然'],
          watchouts: [],
          suggestedLine: '下次直接約她',
          vibe: '暖',
        );

    test('沒跟她聊過：開新的一場，引用列等按「開始和她聊」後帶進對話框', () {
      final c = makeController();

      final opened =
          c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);

      expect(opened, PracticeCircleQuoteOpen.fresh);
      final s = c.currentState;
      expect(s.girl!.profileId, girlId);
      expect(s.drawStatus, PracticeDrawStatus.revealed);
      expect(s.messages, isEmpty);
      expect(s.pendingQuote, quote);
      expect(s.quoteStartsNewSegment, isFalse);
      expect(s.sentQuoteRef, isNull);
      expect(s.quoteCards, isEmpty);
    });

    test('跟她還有沒聊完的一場：接回那場，引用列掛在下一則', () async {
      await repo.save(sessionWith(id: 'open-10'));
      final c = makeController();

      final opened =
          c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);

      expect(opened, PracticeCircleQuoteOpen.resumed);
      final s = c.currentState;
      expect(s.sessionId, 'open-10');
      expect(s.messages.map((m) => m.text), ['嗨', '嗯？']);
      expect(s.pendingQuote, quote);
      expect(s.quoteStartsNewSegment, isFalse);
    });

    test('接回的那場已聊滿或被封鎖：跳小視窗；引用先停著，開新的一場時帶過去', () async {
      await repo.save(sessionWith(
        id: 'full-10',
        aiReplyCount: kMaxPracticeAiReplies,
      ));
      final full = makeController();

      expect(
        full.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: false),
        PracticeCircleQuoteOpen.resumedEnded,
      );
      expect(full.currentState.sessionId, 'full-10');
      expect(full.currentState.canSend, isFalse);
      expect(full.currentState.pendingQuote, quote);

      full.startFreshFromCircleQuote(quote);
      final s = full.currentState;
      expect(s.sessionId, isNot('full-10'));
      expect(s.girl!.profileId, girlId);
      expect(s.messages, isEmpty);
      expect(s.canSend, isTrue);
      expect(s.pendingQuote, quote);
      expect(s.quoteStartsNewSegment, isTrue);

      await box.clear();
      await repo.save(sessionWith(
        id: 'blocked-10',
        messages: const [
          PracticeMessage(role: 'user', text: '……'),
          PracticeMessage(role: 'ai', text: kPracticeBlockedReplyText),
        ],
      ));
      final blocked = makeController();
      expect(
        blocked.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.resumedEnded,
      );
      expect(blocked.currentState.sessionId, 'blocked-10');
    });

    test('上一場已聊完：付費接著上一段（她記得），免費開新的一段（資料卡寫她不記得）', () async {
      await repo.save(sessionWith(id: 'done-10', debriefSummary: '拆解完了'));

      final paid = makeController();
      expect(
        paid.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.continued,
      );
      final p = paid.currentState;
      expect(p.sessionId, isNot('done-10'));
      expect(p.roundIndex, 2);
      expect(p.visiblePracticeThreadId, 'done-10');
      expect(p.messages.map((m) => m.text), ['嗨', '嗯？']);
      expect(p.canSend, isTrue);
      expect(p.pendingQuote, quote);
      expect(p.quoteStartsNewSegment, isFalse);

      final free = makeController();
      expect(
        free.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: false),
        PracticeCircleQuoteOpen.fresh,
      );
      final f = free.currentState;
      expect(f.sessionId, isNot('done-10'));
      expect(f.roundIndex, 1);
      expect(f.messages, isEmpty);
      expect(f.pendingQuote, quote);
      expect(f.quoteStartsNewSegment, isTrue);
    });

    test('上一場被她封鎖、也看過拆解：付費也開新的一場（她不記得），不接著那一段', () async {
      await repo.save(sessionWith(
        id: 'blocked-10',
        debriefSummary: '拆解完了',
        messages: const [
          PracticeMessage(role: 'user', text: '嗨'),
          PracticeMessage(role: 'ai', text: kPracticeBlockedReplyText),
        ],
      ));
      final paid = makeController();

      expect(
        paid.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.fresh,
      );
      final s = paid.currentState;
      expect(s.sessionId, isNot('blocked-10'));
      expect(s.roundIndex, 1);
      expect(s.messages, isEmpty);
      expect(s.partnerBlocked, isFalse);
      expect(s.pendingQuote, quote);
      expect(s.quoteStartsNewSegment, isTrue);
    });

    test('上一場最後一句是他自己打的「（已封鎖）」：不算她封鎖，付費照樣接著上一段', () async {
      await repo.save(sessionWith(
        id: 'typed-10',
        debriefSummary: '拆解完了',
        messages: const [
          PracticeMessage(role: 'ai', text: '嗯？'),
          PracticeMessage(role: 'user', text: kPracticeBlockedReplyText),
        ],
      ));

      expect(
        makeController()
            .openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.continued,
      );
    });

    test('空場不算上一場；按「完成」收掉的場開新的一段', () async {
      await repo.save(sessionWith(id: 'empty-10', messages: const []));
      final c = makeController();
      expect(
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.fresh,
      );
      expect(c.currentState.sessionId, isNot('empty-10'));
      expect(c.currentState.quoteStartsNewSegment, isFalse);

      await box.clear();
      await repo.save(sessionWith(id: 'closed-10', closed: true));
      final closed = makeController();
      expect(
        closed.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.fresh,
      );
      expect(closed.currentState.sessionId, isNot('closed-10'));
      expect(closed.currentState.messages, isEmpty);
      expect(closed.currentState.quoteStartsNewSegment, isTrue);
    });

    test('別人的貼文不帶引用；catalog 找不到她就什麼都不動', () {
      final c = makeController();
      expect(
        c.openFromCircleQuote(
          profileId: girlId,
          quote: quoteOf('practice_girl_011'),
          isPaid: false,
        ),
        PracticeCircleQuoteOpen.fresh,
      );
      expect(c.currentState.girl!.profileId, girlId);
      expect(c.currentState.pendingQuote, isNull);

      final before = c.currentState;
      expect(
        c.openFromCircleQuote(
          profileId: 'practice_girl_999',
          quote: quoteOf('practice_girl_999'),
          isPaid: false,
        ),
        PracticeCircleQuoteOpen.unavailable,
      );
      expect(identical(c.currentState, before), isTrue);
    });

    test('回貼文的那則帶 fresh、引用卡畫在那則上方；之後每一則只帶引用', () async {
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      api.sendHandler = (_, {profile}) async => reply();

      await c.sendMessage('看到你的夕陽了');

      var s = c.currentState;
      expect(s.pendingQuote, isNull);
      expect(s.sentQuoteRef, ref);
      expect(s.quoteCards, {0: quote});

      api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 2);
      await c.sendMessage('你常去那邊嗎');

      s = c.currentState;
      expect(api.chatQuoteLog, ['$ref|fresh', ref]);
      expect(s.quoteCards, {0: quote});
      expect(s.messages[0].text, '看到你的夕陽了');
    });

    test('送出失敗：引用列回來、卡拿掉；重送照樣帶 fresh', () async {
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      final inFlight = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => inFlight.future;

      final sending = c.sendMessage('看到你的夕陽了');
      await pumpEventQueue();
      // 送出中：引用已經移到那則上方，✕ 不動任何東西。
      expect(c.currentState.pendingQuote, isNull);
      expect(c.currentState.quoteCards, {0: quote});
      c.cancelPendingQuote();
      inFlight.completeError(TimeoutException('timeout'));
      await sending;

      var s = c.currentState;
      expect(s.messages, isEmpty);
      expect(s.pendingQuote, quote);
      expect(s.sentQuoteRef, isNull);
      expect(s.quoteCards, isEmpty);

      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('看到你的夕陽了');

      s = c.currentState;
      expect(api.chatQuoteLog, ['$ref|fresh', '$ref|fresh']);
      expect(s.quoteCards, {0: quote});
      expect(s.sentQuoteRef, ref);
    });

    test('這一輪沒存好：引用列回來，也不記進記憶', () async {
      final memory = PracticeChatQuoteMemory();
      final controlled = _ControlledPracticeSessionRepository(box);
      controlled.saveHandler = (_) async => throw StateError('disk full');
      final c = makeController(repository: controlled, quoteMemory: memory);
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      api.sendHandler = (_, {profile}) async => reply();

      await c.sendMessage('看到你的夕陽了');

      final s = c.currentState;
      expect(s.messages, isEmpty);
      expect(s.pendingQuote, quote);
      expect(s.sentQuoteRef, isNull);
      expect(s.quoteCards, isEmpty);
      expect(memory.entryFor(s.sessionId), isNull);
    });

    test('✕ 取消：沒送就丟，聊天與拆解卡都不帶引用', () async {
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);

      c.cancelPendingQuote();

      expect(c.currentState.pendingQuote, isNull);
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('嗨');
      api.debriefHandler = (_, {profile}) async => debrief();
      await c.endPractice();

      expect(api.chatQuoteLog, ['-']);
      expect(api.debriefQuoteLog, [null]);
      expect(c.currentState.quoteCards, isEmpty);
    });

    test('拆解卡只在回貼文的那則送出後才帶引用（不帶 fresh）', () async {
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('看到你的夕陽了');
      api.debriefHandler = (_, {profile}) async => debrief();

      await c.endPractice();

      expect(api.debriefQuoteLog, [ref]);
    });

    test('離開再回來同一場：回過的那則與引用卡還在；App 重開（沒有記憶）就不帶', () async {
      final memory = PracticeChatQuoteMemory();
      final first = makeController(quoteMemory: memory);
      first.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      api.sendHandler = (_, {profile}) async => reply();
      await first.sendMessage('看到你的夕陽了');
      final sessionId = first.currentState.sessionId;
      first.dispose();
      final saved = repo.getById(sessionId)!;

      final back = makeControllerFrom(saved, quoteMemory: memory);
      expect(back.currentState.sentQuoteRef, ref);
      expect(back.currentState.quoteCards, {0: quote});
      expect(back.currentState.pendingQuote, isNull);
      api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 2);
      await back.sendMessage('你常去那邊嗎');
      expect(api.chatQuoteLog, ['$ref|fresh', ref]);

      // 同一場同一則不重複出卡；另一則照樣掛引用列。
      expect(
        back.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: false),
        PracticeCircleQuoteOpen.resumed,
      );
      expect(back.currentState.pendingQuote, isNull);
      final other = quoteOf(girlId, slot: 1, body: '下雨了');
      back.openFromCircleQuote(profileId: girlId, quote: other, isPaid: false);
      expect(back.currentState.pendingQuote, other);

      final relaunched = makeControllerFrom(repo.getById(sessionId)!);
      expect(relaunched.currentState.sentQuoteRef, isNull);
      expect(relaunched.currentState.quoteCards, isEmpty);
    });

    test('記憶對不上這一場（位置不是他的訊息、不是這位她）就不還原', () async {
      final memory = PracticeChatQuoteMemory();
      final session = sessionWith(id: 'open-10');
      await repo.save(session);
      memory.record(
        'open-10',
        sentRef: ref,
        cards: {1: quote, 5: quote, 0: quoteOf('practice_girl_011')},
      );

      final c = makeControllerFrom(session, quoteMemory: memory);

      expect(c.currentState.sentQuoteRef, isNull);
      expect(c.currentState.quoteCards, isEmpty);

      memory.record(
        'open-10',
        sentRef: ref,
        cards: {0: quote, 5: quote},
        roundStart: 9,
      );
      final partial = makeControllerFrom(session, quoteMemory: memory);
      expect(partial.currentState.sentQuoteRef, ref);
      expect(partial.currentState.quoteCards, {0: quote});
      // 這一段的起點超過現有的訊息：收在最後一則之後。
      expect(partial.currentState.quoteRoundStart, 2);
    });

    test('還沒送的引用：重新開始與付費續聊都帶過去；續聊留舊卡、不留回過的那則', () async {
      final memory = PracticeChatQuoteMemory();
      final c = makeController(quoteMemory: memory);
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true);
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('看到你的夕陽了');
      final other = quoteOf(girlId, slot: 1, body: '下雨了');
      expect(
        c.openFromCircleQuote(profileId: girlId, quote: other, isPaid: true),
        PracticeCircleQuoteOpen.resumed,
      );

      c.continueWithSamePartner(isPaid: true);

      var s = c.currentState;
      expect(s.roundIndex, 2);
      expect(s.pendingQuote, other);
      expect(s.sentQuoteRef, isNull);
      expect(s.quoteCards, {0: quote});
      expect(memory.entryFor(s.sessionId)?.cards, {0: quote});
      expect(memory.entryFor(s.sessionId)?.sentRef, isNull);

      c.startFreshSessionWithProfile(girlId);

      s = c.currentState;
      expect(s.messages, isEmpty);
      expect(s.pendingQuote, other);
      expect(s.quoteCards, isEmpty);
      expect(s.sentQuoteRef, isNull);

      // 免費按續聊只跳付費牆，引用列不動。
      c.continueWithSamePartner(isPaid: false);
      expect(c.currentState.pendingQuote, other);
    });

    test('一般進來接回同一場：從貼文帶的、還沒送出的引用丟掉，送出不帶引用', () async {
      await repo.save(sessionWith(id: 'open-10'));
      final c = makeController();
      expect(
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false),
        PracticeCircleQuoteOpen.resumed,
      );
      expect(c.currentState.pendingQuote, quote);

      // 圖鑑一直看著 controller：離開聊天也不收掉，接回同一場時不重建狀態。
      c.startSessionWithProfile(girlId);

      expect(c.currentState.sessionId, 'open-10');
      expect(c.currentState.pendingQuote, isNull);
      api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 2);
      await c.sendMessage('又是我');
      expect(api.chatQuoteLog, ['-']);
      expect(c.currentState.quoteCards, isEmpty);
      expect(c.currentState.sentQuoteRef, isNull);
    });

    test('聊天頁右上「最近練習」點回同一場：也是一般入口，引用丟掉；送出中點的，送出失敗也不放回', () async {
      await repo.save(sessionWith(id: 'open-10'));
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);

      expect(c.resumeSessionFromHistory('open-10'), isTrue);
      expect(c.currentState.sessionId, 'open-10');
      expect(c.currentState.pendingQuote, isNull);

      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      final inFlight = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => inFlight.future;
      final sending = c.sendMessage('看到你的夕陽了');
      await pumpEventQueue();
      expect(c.resumeSessionFromHistory('open-10'), isTrue);
      inFlight.completeError(TimeoutException('timeout'));
      await sending;

      expect(c.currentState.sessionId, 'open-10');
      expect(c.currentState.pendingQuote, isNull);
      expect(c.currentState.restoreText, '看到你的夕陽了');
    });

    test('又按別則 ✈︎ 接回同一場：上一則沒送出的不留；這一場回過的那則不掛', () async {
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('看到你的夕陽了');
      final other = quoteOf(girlId, slot: 1, body: '下雨了');
      c.openFromCircleQuote(profileId: girlId, quote: other, isPaid: false);
      expect(c.currentState.pendingQuote, other);

      expect(
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false),
        PracticeCircleQuoteOpen.resumed,
      );

      expect(c.currentState.pendingQuote, isNull);
    });

    test('帶引用進來的那一頁離開：還沒送出的引用丟掉；別的入口接手後，舊的那頁離開不動', () async {
      await repo.save(sessionWith(id: 'open-10'));
      final c = makeController();
      final firstPage = Object();
      final secondPage = Object();
      final other = quoteOf(girlId, slot: 1, body: '下雨了');
      c.openFromCircleQuote(
        profileId: girlId,
        quote: quote,
        isPaid: false,
        entryOwner: firstPage,
      );
      c.openFromCircleQuote(
        profileId: girlId,
        quote: other,
        isPaid: false,
        entryOwner: secondPage,
      );

      c.leaveCircleQuote(firstPage);
      expect(c.currentState.pendingQuote, other);

      c.leaveCircleQuote(secondPage);
      expect(c.currentState.pendingQuote, isNull);
      expect(c.currentState.sessionId, 'open-10');

      // controller 已經收掉（沒人看著時離開聊天就收）：那一頁晚一步才離開也不丟例外。
      final lastPage = Object();
      c.openFromCircleQuote(
        profileId: girlId,
        quote: quote,
        isPaid: false,
        entryOwner: lastPage,
      );
      c.dispose();
      c.leaveCircleQuote(lastPage);
    });

    test('免費開了新的一段、沒送就離開或一般進來：資料卡的「她不記得上次」也跟著收掉', () async {
      await repo.save(sessionWith(id: 'done-10', debriefSummary: '拆解完了'));
      final c = makeController();
      final page = Object();
      expect(
        c.openFromCircleQuote(
          profileId: girlId,
          quote: quote,
          isPaid: false,
          entryOwner: page,
        ),
        PracticeCircleQuoteOpen.fresh,
      );
      expect(c.currentState.quoteStartsNewSegment, isTrue);

      c.leaveCircleQuote(page);

      expect(c.currentState.pendingQuote, isNull);
      expect(c.currentState.quoteStartsNewSegment, isFalse);

      expect(
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false),
        PracticeCircleQuoteOpen.fresh,
      );
      expect(c.currentState.quoteStartsNewSegment, isTrue);
      c.dropUnsentQuote();
      expect(c.currentState.pendingQuote, isNull);
      expect(c.currentState.quoteStartsNewSegment, isFalse);
    });

    test('送出中離開那一頁、送出失敗：引用列與「她不記得上次」都不回來，字回到輸入框', () async {
      await repo.save(sessionWith(id: 'done-10', debriefSummary: '拆解完了'));
      final c = makeController();
      final page = Object();
      c.openFromCircleQuote(
        profileId: girlId,
        quote: quote,
        isPaid: false,
        entryOwner: page,
      );
      final inFlight = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => inFlight.future;
      final sending = c.sendMessage('看到你的夕陽了');
      await pumpEventQueue();

      expect(c.currentState.quoteStartsNewSegment, isTrue);
      c.leaveCircleQuote(page);
      inFlight.completeError(TimeoutException('timeout'));
      await sending;

      final s = c.currentState;
      expect(s.messages, isEmpty);
      expect(s.pendingQuote, isNull);
      expect(s.quoteStartsNewSegment, isFalse);
      expect(s.quoteCards, isEmpty);
      expect(s.restoreText, '看到你的夕陽了');
    });

    test('送出中又按別則 ✈︎、送出失敗：引用列是新的那則，不放回送出前的', () async {
      await repo.save(sessionWith(id: 'open-10'));
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      final inFlight = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => inFlight.future;
      final sending = c.sendMessage('看到你的夕陽了');
      await pumpEventQueue();

      final other = quoteOf(girlId, slot: 1, body: '下雨了');
      c.openFromCircleQuote(profileId: girlId, quote: other, isPaid: false);
      expect(c.currentState.pendingQuote, other);
      inFlight.completeError(TimeoutException('timeout'));
      await sending;

      final s = c.currentState;
      expect(s.messages.map((m) => m.text), ['嗨', '嗯？']);
      expect(s.pendingQuote, other);
      expect(s.quoteCards, isEmpty);
      expect(s.sentQuoteRef, isNull);
    });

    test('同一場依序回過 A、B，再點 A 的 ✈︎：不重複出卡，之後送出去的是 A', () async {
      final memory = PracticeChatQuoteMemory();
      final c = makeController(quoteMemory: memory);
      final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('看到你的夕陽了');
      expect(
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false),
        PracticeCircleQuoteOpen.resumed,
      );
      api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 2);
      await c.sendMessage('下雨天你都做什麼');
      expect(c.currentState.sentQuoteRef, quoteB.postKey);

      expect(
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false),
        PracticeCircleQuoteOpen.resumed,
      );
      final s = c.currentState;
      expect(s.pendingQuote, isNull);
      expect(s.sentQuoteRef, ref);
      expect(s.quoteCards.values.map((q) => q.postKey), [ref, quoteB.postKey]);
      expect(memory.entryFor(s.sessionId)?.sentRef, ref);

      api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 3);
      await c.sendMessage('還是夕陽比較好看');
      expect(api.chatQuoteLog, ['$ref|fresh', '${quoteB.postKey}|fresh', ref]);
      expect(memory.entryFor(s.sessionId)?.sentRef, ref);
    });

    test('付費續聊的新一段：上一段回過的那則還能再回（帶 fresh），上一段的卡留著', () async {
      final c = makeController();
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true);
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('看到你的夕陽了');
      api.debriefHandler = (_, {profile}) async => debrief();
      await c.endPractice();

      expect(
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.continued,
      );
      var s = c.currentState;
      expect(s.roundIndex, 2);
      expect(s.quoteRoundStart, 2);
      expect(s.quoteCards, {0: quote});
      expect(s.pendingQuote, quote);

      await c.sendMessage('又看到你去河堤了');

      s = c.currentState;
      expect(api.chatQuoteLog, ['$ref|fresh', '$ref|fresh']);
      expect(s.quoteCards, {0: quote, 2: quote});
      expect(s.sentQuoteRef, ref);
      // 這一段回過了：同一則不再掛。
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true);
      expect(c.currentState.pendingQuote, isNull);
    });

    test('續聊的新一段離開再回來：上一段的卡還在，但不算這一段回過的', () async {
      final memory = PracticeChatQuoteMemory();
      final c = makeController(quoteMemory: memory);
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true);
      api.sendHandler = (_, {profile}) async => reply();
      await c.sendMessage('看到你的夕陽了');
      api.debriefHandler = (_, {profile}) async => debrief();
      await c.endPractice();
      c.continueWithSamePartner(isPaid: true);
      await c.sendMessage('最近好嗎');
      // 這一段還沒回任何貼文就離開，回來也要知道這一段從哪裡開始。
      expect(memory.entryFor(c.currentState.sessionId)?.roundStart, 2);
      final other = quoteOf(girlId, slot: 1, body: '下雨了');
      c.openFromCircleQuote(profileId: girlId, quote: other, isPaid: true);
      api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 2);
      await c.sendMessage('下雨天適合待在家');
      final round2 = c.currentState.sessionId;
      expect(memory.entryFor(round2)?.roundStart, 2);
      c.dispose();

      final back =
          makeControllerFrom(repo.getById(round2)!, quoteMemory: memory);

      expect(back.currentState.quoteCards, {0: quote, 4: other});
      expect(back.currentState.quoteRoundStart, 2);
      expect(back.currentState.sentQuoteRef, other.postKey);
      // 這一段回過的那則不再掛；上一段回過的那則還能再回。
      back.openFromCircleQuote(profileId: girlId, quote: other, isPaid: true);
      expect(back.currentState.pendingQuote, isNull);
      expect(
        back.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true),
        PracticeCircleQuoteOpen.resumed,
      );
      expect(back.currentState.pendingQuote, quote);
    });

    group('教練提示', () {
      Future<PracticeChatController> beginnerWithReply({
        PracticePendingHintStore? pendingHintStore,
        PracticeAppliedHintStore? appliedHintStore,
        PracticeChatQuote? quoteBeforeFirstSend,
        String? Function()? currentOwner,
      }) async {
        final c = makeController(
          pendingHintStore: pendingHintStore,
          appliedHintStore: appliedHintStore,
          currentOwner: currentOwner,
        );
        if (quoteBeforeFirstSend != null) {
          c.openFromCircleQuote(
            profileId: girlId,
            quote: quoteBeforeFirstSend,
            isPaid: false,
          );
        } else {
          c.startSessionWithProfile(girlId);
        }
        await c.setPracticeLearningMode(PracticeLearningMode.beginner);
        api.sendHandler = (_, {profile}) async => reply(
              cost: 0,
              hintUsedCount: 0,
              temperature: const PracticeTemperature(
                score: 30,
                delta: 0,
                band: 'cold',
                reason: '維持',
              ),
            );
        await c.sendMessage('hello');
        await pumpEventQueue();
        return c;
      }

      test('回過貼文之後：預先產生與正式提示都帶引用、不帶 fresh，沿用同一個 id', () async {
        final c = await beginnerWithReply(quoteBeforeFirstSend: quote);
        expect(api.chatQuoteLog, ['$ref|fresh']);
        expect(api.prefetchHintQuoteLog, [ref]);
        final prefetchId = api.lastPrefetchHintRequestId;
        api.hintHandler = (_, {profile}) async => hintResult();

        await c.requestHint();

        expect(api.formalHintQuoteLog, [ref]);
        expect(api.formalHintRequestIds, [prefetchId]);
      });

      test('引用列還掛著時按提示：帶 fresh，不用預先產生時（沒有引用）的 id', () async {
        final c = await beginnerWithReply();
        expect(api.prefetchHintQuoteLog, ['-']);
        final prefetchId = api.lastPrefetchHintRequestId!;
        expect(
          c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false),
          PracticeCircleQuoteOpen.resumed,
        );
        api.hintHandler = (_, {profile}) async => hintResult();

        await c.requestHint();

        expect(api.formalHintQuoteLog, ['$ref|fresh']);
        expect(api.formalHintRequestIds.single, isNot(prefetchId));
      });

      test('正式送出過的 id 不換：引用狀態變了照樣沿用（可能已經扣了）', () async {
        final c = await beginnerWithReply();
        final prefetchId = api.lastPrefetchHintRequestId!;
        api.hintHandler = (_, {profile}) async => throw PracticeApiException(
              '操作太頻繁，請稍等一分鐘再試。',
              status: 429,
            );
        await c.requestHint();
        expect(api.formalHintRequestIds, [prefetchId]);

        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        api.hintHandler = (_, {profile}) async => hintResult();
        await c.requestHint();

        expect(api.formalHintRequestIds, [prefetchId, prefetchId]);
        expect(api.formalHintQuoteLog, ['-', '$ref|fresh']);
      });

      test('只用在預先產生的 id 存檔後重開：引用狀態對不上就換新的', () async {
        final store = InMemoryPracticePendingHintStore();
        final c = await beginnerWithReply(pendingHintStore: store);
        final sessionId = c.currentState.sessionId;
        final stored =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
        expect(stored.prefetchOnly, isTrue);
        expect(stored.quoteIdentity, isNull);
        c.dispose();

        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
        );
        back.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: false);
        api.hintHandler = (_, {profile}) async => hintResult();
        await back.requestHint();

        expect(api.formalHintRequestIds.single, isNot(stored.requestId));
        expect(api.formalHintQuoteLog, ['$ref|fresh']);
      });

      test('提示產生中按 ✕ 不動；產生完才能取消', () async {
        final c = await beginnerWithReply();
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;

        final hinting = c.requestHint();
        await pumpEventQueue();
        expect(c.currentState.isHintLoading, isTrue);
        c.cancelPendingQuote();
        expect(c.currentState.pendingQuote, quote);

        inFlight.complete(hintResult());
        await hinting;
        c.cancelPendingQuote();
        expect(c.currentState.pendingQuote, isNull);
      });

      test('按提示後、送出前改從別則貼文接回同一場：這一發不送；再按才照新的那則送', () async {
        final prefetchGate = Completer<void>();
        api.prefetchHandler = (_, {profile}) => prefetchGate.future;
        final c = await beginnerWithReply();
        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        api.hintHandler = (_, {profile}) async => hintResult();

        final hinting = c.requestHint();
        await pumpEventQueue();
        expect(c.currentState.isHintLoading, isTrue);
        expect(api.hintCallCount, 0); // 還在等預先產生的那一發
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        prefetchGate.complete();
        await hinting;

        var s = c.currentState;
        expect(api.hintCallCount, 0);
        expect(s.isHintLoading, isFalse);
        expect(s.hintReplies, isEmpty);
        expect(s.errorMessage, isNull);
        expect(s.pendingQuote, quoteB);

        await c.requestHint();
        s = c.currentState;
        expect(api.formalHintQuoteLog, ['${quoteB.postKey}|fresh']);
        expect(s.hintReplies, isNotEmpty);
      });

      test('按提示後又從同一則貼文進來：引用沒變，照常送出', () async {
        final prefetchGate = Completer<void>();
        api.prefetchHandler = (_, {profile}) => prefetchGate.future;
        final c = await beginnerWithReply();
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        api.hintHandler = (_, {profile}) async => hintResult();

        final hinting = c.requestHint();
        await pumpEventQueue();
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        prefetchGate.complete();
        await hinting;

        expect(api.formalHintQuoteLog, ['$ref|fresh']);
        expect(c.currentState.hintReplies, isNotEmpty);
      });

      test('正式那一發寫檔失敗、改從別則貼文重試：不沿用預先產生的 id', () async {
        final store = _FailOncePracticePendingHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final prefetched =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
        expect(prefetched.prefetchOnly, isTrue);
        expect(prefetched.quoteIdentity, ref);
        store.failNextSave = true;
        api.hintHandler = (_, {profile}) async => hintResult();

        await c.requestHint();
        expect(api.hintCallCount, 0);
        expect(c.currentState.errorMessage, '提示準備失敗，請再試一次。');
        final kept =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
        expect(kept.requestId, prefetched.requestId);
        expect(kept.prefetchOnly, isTrue);

        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        await c.requestHint();

        expect(api.formalHintRequestIds.single, isNot(prefetched.requestId));
        expect(api.formalHintQuoteLog, ['${quoteB.postKey}|fresh']);
      });

      test(
          '正式那一發寫檔時改從別則貼文接回：寫進去了照樣送出、扣這一次，結果不顯示、不存成可還原；'
          '再按沿用同一個 id', () async {
        final store = _GatedPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final prefetched =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
        expect(prefetched.prefetchOnly, isTrue);
        final gate = Completer<void>();
        store.gate = gate;
        api.hintHandler = (_, {profile}) async => hintResult();

        final hinting = c.requestHint();
        await pumpEventQueue();
        expect(store.gate, isNull); // 正式那一發正在寫
        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        gate.complete();
        await hinting;

        // 寫進去了就一定送出（#173 主審第 2 輪根因二）：帶的是按下去那一刻的引用與 id。
        expect(api.formalHintRequestIds, [prefetched.requestId]);
        expect(api.formalHintQuoteLog, [ref]);
        final s = c.currentState;
        expect(s.isHintLoading, isFalse);
        expect(s.errorMessage, isNull);
        expect(s.hintReplies, isEmpty);
        expect(s.pendingQuote, quoteB);
        // 扣額重播要的 id 留在手機，畫面能顯示的那份不存（#173 主審第 2 輪第 1 項）。
        final kept =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
        expect(kept.requestId, prefetched.requestId);
        expect(kept.prefetchOnly, isFalse);
        expect(applied.load(sessionId)?.latestHint, isNull);

        await c.requestHint();
        expect(
          api.formalHintRequestIds,
          [prefetched.requestId, prefetched.requestId],
        );
        expect(api.formalHintQuoteLog, [ref, '${quoteB.postKey}|fresh']);
        expect(c.currentState.hintReplies, isNotEmpty);
      });

      for (final owner in <String?>[null, 'user-a']) {
        test(
            '寫檔的 Future 丟錯、其實已經寫進去（讀回來是這一次的憑證）：照樣送出'
            '${owner == null ? '' : '（登入中：讀回的是這個帳號那一格）'}', () async {
          final store = _ThrowAfterSavePendingHintStore();
          final c = await beginnerWithReply(
            pendingHintStore: store,
            currentOwner: owner == null ? null : () => owner,
          );
          final sessionId = c.currentState.sessionId;
          store.throwAfterNextSave = true;
          final inFlight = Completer<PracticeHintResult>();
          api.hintHandler = (_, {profile}) => inFlight.future;

          final hinting = c.requestHint();
          await pumpEventQueue();
          expect(api.hintCallCount, 1);
          final written =
              store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: owner)!;
          expect(written.requestId, api.formalHintRequestIds.single);
          expect(written.prefetchOnly, isFalse);
          expect(written.writeToken, isNotNull);

          inFlight.complete(hintResult());
          await hinting;
          expect(c.currentState.errorMessage, isNull);
          expect(c.currentState.hintReplies, isNotEmpty);
        });
      }

      for (final (name, afterSave) in <(
        String,
        Future<void> Function(
            InMemoryPracticePendingHintStore, PracticePendingHint)
      )>[
        (
          '別人又寫了同一個 id（憑證不同）',
          (store, saved) => store.save(PracticePendingHint(
                sessionId: saved.sessionId,
                aiCount: saved.aiCount,
                requestId: saved.requestId,
                ownerRecorded: true,
                writeToken: 'someone-else',
              )),
        ),
        (
          '同一個憑證寫的卻是別的 id',
          (store, saved) => store.save(PracticePendingHint(
                sessionId: saved.sessionId,
                aiCount: saved.aiCount,
                requestId: 'another-id',
                ownerRecorded: true,
                writeToken: saved.writeToken,
              )),
        ),
        (
          '這一格又被清掉',
          (store, saved) => store.clear(),
        ),
      ]) {
        test('寫檔的 Future 丟錯、讀回來不是這一次寫的（$name）：不送出', () async {
          final store = _ThrowAfterSavePendingHintStore();
          final c = await beginnerWithReply(pendingHintStore: store);
          store
            ..throwAfterNextSave = true
            ..afterSave = (saved) => afterSave(store, saved);
          api.hintHandler = (_, {profile}) async => hintResult();

          await c.requestHint();

          expect(api.hintCallCount, 0);
          expect(c.currentState.isHintLoading, isFalse);
          expect(c.currentState.hintFailed, isTrue);
          expect(c.currentState.errorMessage, '提示準備失敗，請再試一次。');
        });
      }

      for (final lateOutcome in ['成功', '被明確拒絕']) {
        test(
            '兩個控制器共用存檔：舊的那一發晚到$lateOutcome，清不到新控制器重寫的同一個 id；'
            '第二發逾時後重建、換貼文再按照樣沿用（#173 主審第 2 輪根因二）', () async {
          final store = InMemoryPracticePendingHintStore();
          final c1 = await beginnerWithReply(
            pendingHintStore: store,
            quoteBeforeFirstSend: quote,
          );
          final sessionId = c1.currentState.sessionId;
          final late = Completer<PracticeHintResult>();
          api.hintHandler = (_, {profile}) => late.future;
          final c1Hint = c1.requestHint();
          await pumpEventQueue();
          expect(api.hintCallCount, 1);
          final id = api.formalHintRequestIds.single;
          final c1Write =
              store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
          expect(c1Write.requestId, id);
          c1.dispose();

          // 接回同一回合：新控制器沿用存檔裡正式送出過的 id，用自己的憑證重寫一次；第二發逾時。
          final c2 = makeControllerFrom(
            repo.getById(sessionId)!,
            pendingHintStore: store,
          );
          api.hintHandler =
              (_, {profile}) async => throw TimeoutException('timeout');
          await c2.requestHint();
          expect(api.formalHintRequestIds, [id, id]);
          final c2Write =
              store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
          expect(c2Write.requestId, id);
          expect(c2Write.prefetchOnly, isFalse);
          expect(c2Write.writeToken, isNot(c1Write.writeToken));

          // 舊控制器那一發這時才回來：只清得到自己那一次寫入。
          if (lateOutcome == '成功') {
            late.complete(hintResult(requestId: id));
          } else {
            late.completeError(PracticeHintLimitException());
          }
          await c1Hint;
          await pumpEventQueue();
          expect(
            store
                .loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)
                ?.writeToken,
            c2Write.writeToken,
          );
          c2.dispose();

          // 重建、換一則貼文再按：照樣沿用同一個 id（正式送出過、可能已經扣了），伺服器重播，不多扣。
          final c3 = makeControllerFrom(
            repo.getById(sessionId)!,
            pendingHintStore: store,
          );
          final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
          c3.openFromCircleQuote(
              profileId: girlId, quote: quoteB, isPaid: false);
          api.hintHandler = (_, {profile}) async => hintResult(requestId: id);
          await c3.requestHint();
          expect(api.formalHintRequestIds, [id, id, id]);
          expect(api.formalHintQuoteLog.last, '${quoteB.postKey}|fresh');
        });
      }

      test('沒寫進去的那一筆不算這個控制器的在途 id：記憶體與手機都沒有時，重按換新的 id', () async {
        final store = _FailOncePracticePendingHintStore();
        final c = await beginnerWithReply(pendingHintStore: store);
        final sessionId = c.currentState.sessionId;
        c.dispose();
        // 接回同一回合時記憶體與手機都沒有這一回合的 id。
        await store.clear();
        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
        );
        store.failNextSave = true;
        api.hintHandler = (_, {profile}) async => hintResult();

        await back.requestHint();
        final failed = store.attempted!;
        expect(api.hintCallCount, 0);
        expect(back.currentState.errorMessage, '提示準備失敗，請再試一次。');
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null),
          isNull,
        );

        // 沒寫進去的那一個 id 從來沒送出：換新的也不會多扣。
        await back.requestHint();
        expect(api.formalHintRequestIds.single, isNot(failed.requestId));
        expect(back.currentState.hintReplies, isNotEmpty);
      });

      test(
          '提示送出後才改從別則貼文接回：晚到的結果不顯示、不存成可還原，轉圈放掉；'
          '再按沿用同一個 id（伺服器重播那一份，不另扣）', () async {
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final syncedBefore = List.of(synced);
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;

        final hinting = c.requestHint();
        await pumpEventQueue();
        expect(api.hintCallCount, 1);
        final id = api.formalHintRequestIds.single;
        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        inFlight.complete(hintResult(requestId: id));
        await hinting;

        final s = c.currentState;
        expect(s.hintReplies, isEmpty);
        expect(s.isHintLoading, isFalse);
        expect(s.pendingQuote, quoteB);
        expect(applied.load(sessionId)?.latestHint, isNull);
        expect(synced, syncedBefore);

        api.hintHandler = (_, {profile}) async => hintResult(requestId: id);
        await c.requestHint();
        expect(api.formalHintQuoteLog, [ref, '${quoteB.postKey}|fresh']);
        expect(api.formalHintRequestIds, [id, id]);
        expect(c.currentState.hintReplies, isNotEmpty);
      });

      test(
          '換貼文後晚到、沒顯示過的提示：切到別場再從那則貼文接回，也不會冒出來；'
          '再按沿用同一個 id（#173 主審第 2 輪第 1 項）', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint();
        await pumpEventQueue();
        final id = api.formalHintRequestIds.single;
        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        inFlight.complete(hintResult(requestId: id));
        await hinting;

        // 手機上留著正式送出過的 id（重播用），沒有可還原的提示。
        final kept =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
        expect(kept.requestId, id);
        expect(kept.prefetchOnly, isFalse);
        expect(applied.load(sessionId)?.latestHint, isNull);

        // 切到別場，再從貼文 B 接回原本那場（同一個控制器）。
        c.resumeSession(sessionWith(id: 'other-10', closed: true));
        expect(
          c.openFromCircleQuote(
              profileId: girlId, quote: quoteB, isPaid: false),
          PracticeCircleQuoteOpen.resumed,
        );
        expect(c.currentState.sessionId, sessionId);
        expect(c.currentState.hintReplies, isEmpty);

        // 重建控制器接回也一樣。
        c.dispose();
        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          appliedHintStore: applied,
        );
        expect(back.currentState.hintReplies, isEmpty);
        expect(back.currentState.hasRetiredHintForCurrentTurn, isFalse);

        api.hintHandler = (_, {profile}) async => hintResult(requestId: id);
        await back.requestHint();
        expect(api.formalHintRequestIds, [id, id]);
        expect(back.currentState.hintReplies, isNotEmpty);
      });

      test(
          '帶引用的提示還沒回來就離開畫面：晚到的結果不存成可還原，接回時不冒出來；'
          '再按沿用同一個 id', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint();
        await pumpEventQueue();
        final id = api.formalHintRequestIds.single;
        c.dispose();
        inFlight.complete(hintResult(requestId: id));
        await hinting;

        expect(applied.load(sessionId)?.latestHint, isNull);
        expect(
          store
              .loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)
              ?.requestId,
          id,
        );

        // 從同一則貼文接回也不還原（存的時候不知道之後從哪裡進來）。
        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          appliedHintStore: applied,
        );
        back.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: false);
        expect(back.currentState.sessionId, sessionId);
        expect(back.currentState.hintReplies, isEmpty);

        api.hintHandler = (_, {profile}) async => hintResult(requestId: id);
        await back.requestHint();
        expect(api.formalHintRequestIds, [id, id]);
        expect(back.currentState.hintReplies, isNotEmpty);
      });

      test('沒帶引用的提示還沒回來就離開畫面：照 main，晚到的結果存成可還原，接回時出現', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
        );
        final sessionId = c.currentState.sessionId;
        final syncedBefore = List.of(synced);
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint();
        await pumpEventQueue();
        final id = api.formalHintRequestIds.single;
        c.dispose();
        inFlight.complete(hintResult(requestId: id));
        await hinting;

        expect(applied.load(sessionId)?.latestHint?.requestId, id);
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null),
          isNull,
        );
        expect(synced, syncedBefore);

        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          appliedHintStore: applied,
        );
        expect(back.currentState.hintReplies, isNotEmpty);
        expect(back.currentState.hintReplies.first.hintRequestId, id);
      });

      // 聊天頁離開了、控制器還活著（圖鑑一直看著它）：正式的路徑見 practice_chat_quote_screen_test 的
      // 「圖鑑一直看著 controller」（#173 主審第 3 輪 P1）。
      test(
          '帶引用、按提示的那一頁離開了（控制器還活著）：晚到的結果不顯示、不存成可還原，在途 id 留著；'
          '從貼文 B 接回也不冒出來，再按沿用同一個 id（#173 主審第 3 輪 P1）', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final syncedBefore = List.of(synced);
        final page = Object();
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint(page: page);
        await pumpEventQueue();
        final id = api.formalHintRequestIds.single;
        c.leaveChatPage(page);
        inFlight.complete(hintResult(requestId: id));
        await hinting;

        expect(c.mounted, isTrue);
        expect(c.currentState.isHintLoading, isFalse);
        expect(c.currentState.hintReplies, isEmpty);
        expect(applied.load(sessionId)?.latestHint, isNull);
        expect(
          store
              .loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)
              ?.requestId,
          id,
        );
        expect(synced, syncedBefore);

        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        expect(
          c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false),
          PracticeCircleQuoteOpen.resumed,
        );
        expect(c.currentState.sessionId, sessionId);
        expect(c.currentState.hintReplies, isEmpty);

        api.hintHandler = (_, {profile}) async => hintResult(requestId: id);
        await c.requestHint();
        expect(api.formalHintRequestIds, [id, id]);
        expect(c.currentState.hintReplies, isNotEmpty);
      });

      test('離開的不是按提示的那一頁（例如上面又開的一頁先關了）：照常顯示、存成可還原', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint(page: Object());
        await pumpEventQueue();
        final id = api.formalHintRequestIds.single;
        c.leaveChatPage(Object());
        inFlight.complete(hintResult(requestId: id));
        await hinting;

        expect(c.currentState.hintReplies, isNotEmpty);
        expect(applied.load(sessionId)?.latestHint?.requestId, id);
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null),
          isNull,
        );
      });

      test('沒帶引用、按提示的那一頁離開了：照 main，晚到的結果照常填進來、存成可還原', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
        );
        final sessionId = c.currentState.sessionId;
        final page = Object();
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint(page: page);
        await pumpEventQueue();
        final id = api.formalHintRequestIds.single;
        c.leaveChatPage(page);
        inFlight.complete(hintResult(requestId: id));
        await hinting;

        expect(c.currentState.hintReplies, isNotEmpty);
        expect(applied.load(sessionId)?.latestHint?.requestId, id);
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null),
          isNull,
        );
      });

      test(
          '已經顯示過的提示照舊：同一輪再按、還沒回來就離開，先前那份仍可還原；'
          '再按沿用第二發的 id（#173 主審第 3 輪 P1）', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = InMemoryPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final page = Object();
        api.hintHandler = (_, {profile}) async => hintResult();
        await c.requestHint(page: page);
        final first = api.formalHintRequestIds.single;
        expect(c.currentState.hintReplies, isNotEmpty);
        expect(applied.load(sessionId)?.latestHint?.requestId, first);

        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint(page: page);
        await pumpEventQueue();
        final second = api.formalHintRequestIds.last;
        expect(second, isNot(first));
        c.leaveChatPage(page);
        inFlight.complete(hintResult(hintUsedCount: 2, requestId: second));
        await hinting;

        expect(c.currentState.hintReplies, isEmpty);
        expect(applied.load(sessionId)?.latestHint?.requestId, first);
        expect(
          store
              .loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)
              ?.requestId,
          second,
        );

        // 重建控制器接回：先前顯示過的那份還原出來；再按沿用第二發的 id。
        c.dispose();
        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          appliedHintStore: applied,
        );
        expect(back.currentState.hintUsedCount, 1);
        expect(back.currentState.hintReplies, isNotEmpty);
        api.hintHandler = (_, {profile}) async =>
            hintResult(hintUsedCount: 2, requestId: second);
        await back.requestHint();
        expect(api.formalHintRequestIds, [first, second, second]);
        expect(back.currentState.hintUsedCount, 2);
      });

      test('要顯示的提示先填進畫面、存好才放掉轉圈：存檔的這段時間不能送出、拆解或再按', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = _BlockingPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final gate = Completer<void>();
        applied.gate = gate;
        api.hintHandler = (_, {profile}) async => hintResult();

        final hinting = c.requestHint();
        await applied.saveStarted.future;
        var s = c.currentState;
        expect(s.hintReplies, isNotEmpty);
        expect(s.isHintLoading, isTrue);
        expect(s.canSend, isFalse);
        expect(s.canDebrief, isFalse);
        expect(s.canRequestHint, isFalse);
        expect(applied.load(sessionId)?.latestHint, isNull);
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null),
          isNotNull,
        );

        gate.complete();
        await hinting;
        s = c.currentState;
        expect(s.isHintLoading, isFalse);
        expect(s.canSend, isTrue);
        expect(
          applied.load(sessionId)?.latestHint?.requestId,
          api.formalHintRequestIds.single,
        );
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null),
          isNull,
        );
        expect(repo.getById(sessionId)!.hintUsedCount, 1);
      });

      test('顯示了、存檔的這段時間切到別場：那份算顯示過，照樣存成可還原；不寫進別場、不同步額度', () async {
        final store = InMemoryPracticePendingHintStore();
        final applied = _BlockingPracticeAppliedHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final syncedBefore = List.of(synced);
        final gate = Completer<void>();
        applied.gate = gate;
        api.hintHandler = (_, {profile}) async => hintResult();

        final hinting = c.requestHint();
        await applied.saveStarted.future;
        expect(c.currentState.hintReplies, isNotEmpty);
        c.resumeSession(sessionWith(id: 'other-10', closed: true));
        gate.complete();
        await hinting;

        expect(c.currentState.sessionId, 'other-10');
        expect(c.currentState.hintReplies, isEmpty);
        expect(c.currentState.isHintLoading, isFalse);
        expect(repo.getById('other-10'), isNull);
        expect(repo.getById(sessionId)!.hintUsedCount, 0);
        expect(synced, syncedBefore);
        expect(
          applied.load(sessionId)?.latestHint?.requestId,
          api.formalHintRequestIds.single,
        );

        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        expect(c.currentState.sessionId, sessionId);
        expect(c.currentState.hintReplies, isNotEmpty);
      });

      test('顯示了、存成可還原卻失敗：這份不算存好，再按沿用同一個 id', () async {
        final applied = _FailOncePracticeAppliedHintStore()
          ..failNextSave = false;
        final c = await beginnerWithReply(
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        applied.failNextSave = true;
        api.hintHandler = (_, {profile}) async => hintResult();

        await c.requestHint();
        final id = api.formalHintRequestIds.single;
        expect(c.currentState.hintReplies, isNotEmpty);
        expect(c.currentState.isHintLoading, isFalse);
        expect(applied.load(sessionId)?.latestHint, isNull);

        await c.requestHint();
        expect(api.formalHintRequestIds, [id, id]);
        expect(applied.load(sessionId)?.latestHint?.requestId, id);
      });

      test('存檔的這段時間切到別場、別場的提示存成可還原卻失敗：別場那份不算存好，再按沿用別場的 id', () async {
        final applied = _GateThenFailAppliedHintStore();
        final c = await beginnerWithReply(appliedHintStore: applied);
        final gate = Completer<void>();
        applied.gate = gate;
        api.hintHandler = (_, {profile}) async => hintResult();
        final first = c.requestHint();
        await applied.saveStarted.future;

        c.resumeSession(sessionWith(id: 'other-10', practiceMode: 'beginner'));
        applied.failNextUngatedSave = true;
        await c.requestHint();
        final otherId = api.formalHintRequestIds.last;
        expect(c.currentState.sessionId, 'other-10');
        expect(c.currentState.hintReplies, isNotEmpty);
        expect(applied.load('other-10')?.latestHint, isNull);

        // 原本那場的那份這時才存好：不能讓別場畫面上那份（沒存好）被當成存好了。
        gate.complete();
        await first;

        await c.requestHint();
        expect(api.formalHintRequestIds.last, otherId);
        expect(applied.load('other-10')?.latestHint?.requestId, otherId);
      });

      test('顯示了、存檔的這段時間換了帳號：不寫回這一場、不同步額度', () async {
        final applied = _BlockingPracticeAppliedHintStore();
        var owner = 'user-a';
        final c = await beginnerWithReply(
          appliedHintStore: applied,
          quoteBeforeFirstSend: quote,
          currentOwner: () => owner,
        );
        final sessionId = c.currentState.sessionId;
        final syncedBefore = List.of(synced);
        final gate = Completer<void>();
        applied.gate = gate;
        api.hintHandler = (_, {profile}) async => hintResult();

        final hinting = c.requestHint();
        await applied.saveStarted.future;
        expect(c.currentState.hintReplies, isNotEmpty);
        owner = 'user-b';
        gate.complete();
        await hinting;

        expect(c.currentState.isHintLoading, isFalse);
        expect(repo.getById(sessionId)!.hintUsedCount, 0);
        expect(synced, syncedBefore);
      });

      test('提示送出後才改從別則貼文接回、而且失敗：錯誤也不顯示在新的那則', () async {
        final c = await beginnerWithReply(quoteBeforeFirstSend: quote);
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;

        final hinting = c.requestHint();
        await pumpEventQueue();
        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        inFlight.completeError(TimeoutException('timeout'));
        await hinting;

        final s = c.currentState;
        expect(s.isHintLoading, isFalse);
        expect(s.hintFailed, isFalse);
        expect(s.errorMessage, isNull);
      });

      test('正式那一發寫檔失敗、這段時間又換了別則：不顯示「提示準備失敗」，也不沿用 id', () async {
        final store = _GatedPracticePendingHintStore();
        final c = await beginnerWithReply(
          pendingHintStore: store,
          quoteBeforeFirstSend: quote,
        );
        final sessionId = c.currentState.sessionId;
        final prefetched =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: null)!;
        final gate = Completer<void>();
        store
          ..gate = gate
          ..failAfterGate = true;
        api.hintHandler = (_, {profile}) async => hintResult();

        final hinting = c.requestHint();
        await pumpEventQueue();
        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        gate.complete();
        await hinting;

        expect(api.hintCallCount, 0);
        expect(c.currentState.isHintLoading, isFalse);
        expect(c.currentState.hintFailed, isFalse);
        expect(c.currentState.errorMessage, isNull);

        await c.requestHint();
        expect(api.formalHintRequestIds.single, isNot(prefetched.requestId));
      });

      test('提示送出後才換了別則、伺服器說對話進度已往前：不顯示，但下一次按提示照樣擋住', () async {
        final c = await beginnerWithReply(quoteBeforeFirstSend: quote);
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;

        final hinting = c.requestHint();
        await pumpEventQueue();
        final quoteB = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: quoteB, isPaid: false);
        inFlight.completeError(
          PracticeApiException('practice_hint_stale', status: 409),
        );
        await hinting;

        expect(c.currentState.isHintLoading, isFalse);
        expect(c.currentState.errorMessage, isNull);

        await c.requestHint();
        expect(api.hintCallCount, 1);
        expect(
          c.currentState.errorMessage,
          '對話進度已往前，請先送出一則訊息同步，再取提示。',
        );
      });

      test('提示送出後換了帳號：晚到的結果不顯示，轉圈放掉', () async {
        var owner = 'user-a';
        final c = await beginnerWithReply(
          quoteBeforeFirstSend: quote,
          currentOwner: () => owner,
        );
        final inFlight = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => inFlight.future;
        final hinting = c.requestHint();
        await pumpEventQueue();
        expect(api.hintCallCount, 1);

        owner = 'user-b';
        inFlight.complete(hintResult());
        await hinting;

        expect(c.currentState.hintReplies, isEmpty);
        expect(c.currentState.isHintLoading, isFalse);
      });

      test('換帳號：上一個帳號存的在途 id（含引用）不沿用；同一個帳號照樣沿用', () async {
        final store = InMemoryPracticePendingHintStore();
        var owner = 'user-a';
        final c = await beginnerWithReply(
          pendingHintStore: store,
          quoteBeforeFirstSend: quote,
          currentOwner: () => owner,
        );
        final sessionId = c.currentState.sessionId;
        // A 正式按提示被 429 擋：正式送出過的 id 留在存檔，可能已經扣了。
        api.hintHandler = (_, {profile}) async => throw PracticeApiException(
              '操作太頻繁，請稍等一分鐘再試。',
              status: 429,
            );
        await c.requestHint();
        final stored =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: 'user-a')!;
        expect(stored.prefetchOnly, isFalse);
        expect(stored.quoteIdentity, ref);
        expect(stored.ownerRecorded, isTrue);
        expect(stored.ownerId, 'user-a');
        c.dispose();

        // A 自己接回同一場：照樣沿用，伺服器才重播得到已經扣的那一發。
        final again = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => owner,
        );
        await again.requestHint();
        expect(api.formalHintRequestIds, [stored.requestId, stored.requestId]);
        again.dispose();
        final aSlotBeforeB =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: 'user-a');

        // B 在同一台手機登入、接回同一場：A 的 id 與引用狀態都當作沒有。
        owner = 'user-b';
        final b = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => owner,
        );
        api.hintHandler = (_, {profile}) async => hintResult();
        await b.requestHint();

        expect(api.formalHintRequestIds, hasLength(3));
        expect(api.formalHintRequestIds.last, isNot(stored.requestId));
        expect(api.formalHintQuoteLog.last, '-');
        // B 寫的、B 成功之後清的都是 B 自己那一格；A 那一格原封不動（#173 主審第 2 輪新增 P1）。
        expect(aSlotBeforeB, isNotNull);
        expect(
          store
              .loadFor(sessionId: sessionId, aiCount: 1, ownerId: 'user-a')
              ?.writeToken,
          aSlotBeforeB!.writeToken,
        );
        b.dispose();

        // 換回 A 再按：找得到 A 原本的 id，伺服器重播得到已經扣的那一發，不會多扣一次。
        owner = 'user-a';
        final backToA = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => owner,
        );
        await backToA.requestHint();
        expect(api.formalHintRequestIds, hasLength(4));
        expect(api.formalHintRequestIds.last, stored.requestId);
      });

      test('B 正式送出被明確拒絕：清的是 B 自己那一格，A 已扣額的 id 留著', () async {
        final store = InMemoryPracticePendingHintStore();
        var owner = 'user-a';
        final c = await beginnerWithReply(
          pendingHintStore: store,
          currentOwner: () => owner,
        );
        final sessionId = c.currentState.sessionId;
        api.hintHandler =
            (_, {profile}) async => throw TimeoutException('lost');
        await c.requestHint();
        final aId = api.formalHintRequestIds.single;
        c.dispose();

        owner = 'user-b';
        final b = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => owner,
        );
        api.hintHandler =
            (_, {profile}) async => throw PracticeHintLimitException();
        await b.requestHint();
        expect(api.formalHintRequestIds.last, isNot(aId));
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: 'user-b'),
          isNull,
        );
        expect(
          store
              .loadFor(sessionId: sessionId, aiCount: 1, ownerId: 'user-a')
              ?.requestId,
          aId,
        );
        b.dispose();

        owner = 'user-a';
        final backToA = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => owner,
        );
        api.hintHandler = (_, {profile}) async => hintResult();
        await backToA.requestHint();
        expect(api.formalHintRequestIds.last, aId);
      });

      test('聊天頁還開著時換帳號：記憶體裡上一個帳號的在途 id 也不沿用', () async {
        var owner = 'user-a';
        final c = await beginnerWithReply(
          quoteBeforeFirstSend: quote,
          currentOwner: () => owner,
        );
        api.hintHandler = (_, {profile}) async => throw PracticeApiException(
              '操作太頻繁，請稍等一分鐘再試。',
              status: 429,
            );
        await c.requestHint();
        final aId = api.formalHintRequestIds.single;

        owner = 'user-b';
        api.hintHandler = (_, {profile}) async => hintResult();
        await c.requestHint();

        expect(api.formalHintRequestIds, hasLength(2));
        expect(api.formalHintRequestIds.last, isNot(aId));
      });

      test('舊版存的在途 id（不分帳號、沒記登入者）照舊沿用；寫的是這個帳號自己那一格，舊版原件留著', () async {
        final box = await Hive.openBox(
            'pending_hint_ctrl_${DateTime.now().microsecondsSinceEpoch}');
        addTearDown(box.deleteFromDisk);
        final store = HivePracticePendingHintStore(() => box);
        final c = await beginnerWithReply(
          pendingHintStore: store,
          currentOwner: () => 'user-a',
        );
        final sessionId = c.currentState.sessionId;
        c.dispose();
        // 更新前的 App 只寫過不分帳號的分場鍵：這一版的格子還沒有東西。
        await box.delete(HivePracticePendingHintStore.storageKeyFor(
          ownerId: 'user-a',
          sessionId: sessionId,
          aiCount: 1,
        ));
        final legacyKey = HivePracticePendingHintStore.legacyStorageKeyFor(
          sessionId: sessionId,
          aiCount: 1,
        );
        final legacyRaw = jsonEncode(PracticePendingHint(
          sessionId: sessionId,
          aiCount: 1,
          requestId: 'legacy-req',
        ).toJson());
        await box.put(legacyKey, legacyRaw);

        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => 'user-a',
        );
        api.hintHandler = (_, {profile}) async => throw PracticeApiException(
              '操作太頻繁，請稍等一分鐘再試。',
              status: 429,
            );
        await back.requestHint();

        expect(api.formalHintRequestIds, ['legacy-req']);
        final stored =
            store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: 'user-a')!;
        expect(stored.requestId, 'legacy-req');
        expect(stored.ownerRecorded, isTrue);
        expect(stored.ownerId, 'user-a');
        // 舊版原件不改寫：還不知道是誰的（#173 主審第 2 輪新增 P1）。
        expect(box.get(legacyKey), legacyRaw);

        // 成功之後清的也是自己那一格，舊版原件照樣留著；結果已經存好，同一回合再按換新的 id。
        api.hintHandler = (_, {profile}) async =>
            hintResult(requestId: api.lastHintRequestId);
        await back.requestHint();
        expect(api.formalHintRequestIds, ['legacy-req', 'legacy-req']);
        await pumpEventQueue();
        expect(box.get(legacyKey), legacyRaw);
        // 這一格沒刪，改記「舊版處理過了」：之後不再退回舊版（#173 主審第 3 輪 P2）。
        expect(
          store.loadFor(sessionId: sessionId, aiCount: 1, ownerId: 'user-a'),
          isNull,
        );
        await back.requestHint();
        expect(api.formalHintRequestIds.last, isNot('legacy-req'));
      });

      test('從舊版升級：沿用過的舊 id 不再拿回來；同一回合第三次按、App 重開再按都是新的 id（#173 主審第 3 輪 P2）',
          () async {
        final box = await Hive.openBox(
            'pending_hint_ctrl_${DateTime.now().microsecondsSinceEpoch}');
        addTearDown(box.deleteFromDisk);
        final store = HivePracticePendingHintStore(() => box);
        final c = await beginnerWithReply(
          pendingHintStore: store,
          currentOwner: () => 'user-a',
        );
        final sessionId = c.currentState.sessionId;
        c.dispose();
        await box.delete(HivePracticePendingHintStore.storageKeyFor(
          ownerId: 'user-a',
          sessionId: sessionId,
          aiCount: 1,
        ));
        // 更新前的 App 寫的：分場鍵與「最近一筆」都有這一場這一回合的 id。
        final legacyKey = HivePracticePendingHintStore.legacyStorageKeyFor(
          sessionId: sessionId,
          aiCount: 1,
        );
        final legacyRaw = jsonEncode(PracticePendingHint(
          sessionId: sessionId,
          aiCount: 1,
          requestId: 'legacy-req',
        ).toJson());
        await box.put(legacyKey, legacyRaw);
        await box.put(HivePracticePendingHintStore.storageKey, legacyRaw);

        final back = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => 'user-a',
        );
        api.hintHandler = (_, {profile}) async =>
            hintResult(requestId: api.lastHintRequestId);
        // 第一次沿用舊 id（伺服器可能已經扣了，重播）。
        await back.requestHint();
        expect(api.formalHintRequestIds, ['legacy-req']);
        await pumpEventQueue();
        // 第二次換新的 id。
        await back.requestHint();
        final second = api.formalHintRequestIds.last;
        expect(second, isNot('legacy-req'));
        await pumpEventQueue();
        // 第二份也成功之後再按第三次：不會又選回舊 id、重播第一份。
        await back.requestHint();
        expect(api.formalHintRequestIds, hasLength(3));
        expect(api.formalHintRequestIds.last, isNot('legacy-req'));
        expect(api.formalHintRequestIds.last, isNot(second));
        await pumpEventQueue();
        back.dispose();

        // App 重開（新的控制器）再按：一樣不退回舊 id；這一發逾時，重試沿用它自己的 id。
        final reopened = makeControllerFrom(
          repo.getById(sessionId)!,
          pendingHintStore: store,
          currentOwner: () => 'user-a',
        );
        api.hintHandler =
            (_, {profile}) async => throw TimeoutException('timeout');
        await reopened.requestHint();
        final afterReopen = api.formalHintRequestIds.last;
        expect(api.formalHintRequestIds, hasLength(4));
        expect(afterReopen, isNot('legacy-req'));
        api.hintHandler = (_, {profile}) async =>
            hintResult(requestId: api.lastHintRequestId);
        await reopened.requestHint();
        expect(api.formalHintRequestIds, hasLength(5));
        expect(api.formalHintRequestIds.last, afterReopen);
        // 舊版原件一直沒動。
        expect(box.get(legacyKey), legacyRaw);
        expect(box.get(HivePracticePendingHintStore.storageKey), legacyRaw);
      });
    });

    test('記憶綁登入者：換帳號就換一份', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final container = ProviderContainer(overrides: [
        practiceCollectionOwnerProvider.overrideWith((ref) => owner.stream),
      ]);
      addTearDown(container.dispose);
      container.listen(practiceChatQuoteMemoryProvider, (_, __) {});
      owner.add('user-a');
      await pumpEventQueue();
      final a = container.read(practiceChatQuoteMemoryProvider);
      a.record('s-1', sentRef: ref, cards: {0: quote});
      expect(identical(container.read(practiceChatQuoteMemoryProvider), a),
          isTrue);

      owner.add('user-b');
      await pumpEventQueue();

      final b = container.read(practiceChatQuoteMemoryProvider);
      expect(identical(a, b), isFalse);
      expect(b.entryFor('s-1'), isNull);
    });

    test('送出等回覆時換了帳號：回過哪則記進送出當下那個帳號的記憶', () async {
      final memoryA = PracticeChatQuoteMemory();
      final memoryB = PracticeChatQuoteMemory();
      var current = memoryA;
      final c = makeController(quoteMemorySource: () => current);
      c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
      final replying = Completer<PracticeChatReply>();
      api.sendHandler = (_, {profile}) => replying.future;

      final sending = c.sendMessage('看到你的夕陽了');
      await pumpEventQueue();
      // 換帳號：provider 給新帳號一份新的記憶。
      current = memoryB;
      replying.complete(reply());
      await sending;

      final sessionId = c.currentState.sessionId;
      expect(memoryA.entryFor(sessionId)?.sentRef, ref);
      expect(memoryB.entryFor(sessionId), isNull);
    });

    // #173 主審第 1 輪 P2：最新收到的讀取明說私訊引用關了，畫面與請求要跟旗標沒開過一樣。每一則都
    // 先在旗標開著時建立真實的舊引用（回過貼文、引用卡在那則上方），再讓開關變成關了。
    group('私訊引用關了（#173 主審第 1 輪 P2）', () {
      PracticeChatReply assistedReply({int aiTurnCount = 1}) => reply(
            aiTurnCount: aiTurnCount,
            cost: 0,
            hintUsedCount: 0,
            temperature: const PracticeTemperature(
              score: 30,
              delta: 0,
              band: 'cold',
              reason: '維持',
            ),
          );

      /// 旗標開著時回過貼文：這一場回過的那則是 [ref]、引用卡在第一則上方。
      Future<PracticeChatController> replied(
        bool? Function() circleDmQuote, {
        PracticeChatQuoteMemory? memory,
        bool isPaid = false,
        PracticeLearningMode mode = PracticeLearningMode.standard,
      }) async {
        final c = makeController(
          circleDmQuote: circleDmQuote,
          quoteMemory: memory,
        );
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: isPaid);
        await c.setPracticeLearningMode(mode);
        api.sendHandler = (_, {profile}) async => mode.usesAssistedLearning
            ? assistedReply()
            : reply();
        await c.sendMessage('看到你的夕陽了');
        await pumpEventQueue();
        expect(api.chatQuoteLog, ['$ref|fresh']);
        expect(c.currentState.sentQuoteRef, ref);
        expect(c.currentState.quoteCards, {0: quote});
        return c;
      }

      test('一般進來接回同一場：回過的那則與引用卡拿掉，之後聊天與拆解都不帶', () async {
        bool? dmQuote = true;
        final c = await replied(() => dmQuote);
        final sessionId = c.currentState.sessionId;

        dmQuote = false;
        c.startSessionWithProfile(girlId);

        final s = c.currentState;
        expect(s.sessionId, sessionId);
        expect(s.sentQuoteRef, isNull);
        expect(s.quoteCards, isEmpty);
        expect(s.pendingQuote, isNull);
        api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 2);
        await c.sendMessage('又是我');
        api.debriefHandler = (_, {profile}) async => debrief();
        await c.endPractice();
        expect(api.chatQuoteLog, ['$ref|fresh', '-']);
        expect(api.debriefQuoteLog, [null]);
      });

      test('沒換入口、下一則送出：回過的那則與引用卡拿掉，請求不帶', () async {
        bool? dmQuote = true;
        final c = await replied(() => dmQuote);

        dmQuote = false;
        api.sendHandler = (_, {profile}) async => reply(aiTurnCount: 2);
        await c.sendMessage('你常去那邊嗎');

        expect(api.chatQuoteLog, ['$ref|fresh', '-']);
        expect(c.currentState.sentQuoteRef, isNull);
        expect(c.currentState.quoteCards, isEmpty);
      });

      test('引用列還掛著、還沒送出就收到關了：送出不帶，也不出卡', () async {
        bool? dmQuote = true;
        final c = makeController(circleDmQuote: () => dmQuote);
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);

        dmQuote = false;
        api.sendHandler = (_, {profile}) async => reply();
        await c.sendMessage('嗨');

        expect(api.chatQuoteLog, ['-']);
        expect(c.currentState.pendingQuote, isNull);
        expect(c.currentState.quoteCards, isEmpty);
      });

      test('沒換入口、按提示：正式那一發不帶，畫面也拿掉引用', () async {
        bool? dmQuote = true;
        final c = await replied(
          () => dmQuote,
          mode: PracticeLearningMode.beginner,
        );
        expect(api.prefetchHintQuoteLog, [ref]);

        dmQuote = false;
        api.hintHandler = (_, {profile}) async => hintResult();
        await c.requestHint();

        expect(api.formalHintQuoteLog, ['-']);
        expect(c.currentState.sentQuoteRef, isNull);
        expect(c.currentState.quoteCards, isEmpty);
      });

      test('沒換入口、按拆解：拆解卡不帶', () async {
        bool? dmQuote = true;
        final c = await replied(() => dmQuote);

        dmQuote = false;
        api.debriefHandler = (_, {profile}) async => debrief();
        await c.endPractice();

        expect(api.debriefQuoteLog, [null]);
      });

      test('送出等回覆時收到關了：這一則照送出當下帶，回來後預先產生的提示不帶、畫面拿掉引用', () async {
        bool? dmQuote = true;
        final c = makeController(circleDmQuote: () => dmQuote);
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        await c.setPracticeLearningMode(PracticeLearningMode.beginner);
        final replying = Completer<PracticeChatReply>();
        api.sendHandler = (_, {profile}) => replying.future;

        final sending = c.sendMessage('看到你的夕陽了');
        await pumpEventQueue();
        dmQuote = false;
        // provider 聽到關了會叫這個；送出中先不動（那一發的引用已經定了）。
        c.applyCircleDmQuoteOff();
        expect(c.currentState.quoteCards, {0: quote});
        replying.complete(assistedReply());
        await sending;
        await pumpEventQueue();

        expect(api.chatQuoteLog, ['$ref|fresh']);
        expect(api.prefetchHintQuoteLog, ['-']);
        expect(c.currentState.sentQuoteRef, isNull);
        expect(c.currentState.quoteCards, isEmpty);
      });

      test('送出等回覆時收到關了（標準模式，沒有預先產生）：收完這一發就拿掉引用', () async {
        bool? dmQuote = true;
        final c = makeController(circleDmQuote: () => dmQuote);
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        await c.setPracticeLearningMode(PracticeLearningMode.standard);
        final replying = Completer<PracticeChatReply>();
        api.sendHandler = (_, {profile}) => replying.future;

        final sending = c.sendMessage('看到你的夕陽了');
        await pumpEventQueue();
        dmQuote = false;
        replying.complete(reply());
        await sending;

        expect(api.chatQuoteLog, ['$ref|fresh']);
        expect(api.prefetchHintQuoteLog, isEmpty);
        expect(c.currentState.sentQuoteRef, isNull);
        expect(c.currentState.quoteCards, isEmpty);
      });

      test('送出等回覆時收到關了、送出失敗：引用列不放回來，字回到輸入框，重送不帶', () async {
        bool? dmQuote = true;
        final c = makeController(circleDmQuote: () => dmQuote);
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        final replying = Completer<PracticeChatReply>();
        api.sendHandler = (_, {profile}) => replying.future;

        final sending = c.sendMessage('看到你的夕陽了');
        await pumpEventQueue();
        dmQuote = false;
        replying.completeError(TimeoutException('timeout'));
        await sending;

        final s = c.currentState;
        expect(s.messages, isEmpty);
        expect(s.pendingQuote, isNull);
        expect(s.quoteCards, isEmpty);
        expect(s.restoreText, '看到你的夕陽了');
        api.sendHandler = (_, {profile}) async => reply();
        await c.sendMessage('看到你的夕陽了');
        expect(api.chatQuoteLog, ['$ref|fresh', '-']);
      });

      test('提示或拆解進行中收到關了：先不動，那一發照開始時的引用', () async {
        bool? dmQuote = true;
        final c = await replied(
          () => dmQuote,
          mode: PracticeLearningMode.beginner,
        );
        final hint = Completer<PracticeHintResult>();
        api.hintHandler = (_, {profile}) => hint.future;
        final hinting = c.requestHint();
        await pumpEventQueue();
        expect(c.currentState.isHintLoading, isTrue);

        dmQuote = false;
        c.applyCircleDmQuoteOff();
        expect(c.currentState.sentQuoteRef, ref);
        expect(c.currentState.quoteCards, {0: quote});
        hint.complete(hintResult());
        await hinting;
        expect(api.formalHintQuoteLog, [ref]);

        dmQuote = true;
        final debriefing = Completer<PracticeDebrief>();
        api.debriefHandler = (_, {profile}) => debriefing.future;
        final ending = c.endPractice();
        await pumpEventQueue();
        expect(c.currentState.isDebriefing, isTrue);
        dmQuote = false;
        c.applyCircleDmQuoteOff();
        expect(c.currentState.quoteCards, {0: quote});
        debriefing.complete(debrief());
        await ending;
        expect(api.debriefQuoteLog, [ref]);
      });

      test('沒在送出時收到關了（provider 叫的）：立刻拿掉引用列、回過的那則與卡；開著或不知道不動', () async {
        bool? dmQuote = true;
        final c = await replied(() => dmQuote);
        final other = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: other, isPaid: false);

        c.applyCircleDmQuoteOff();
        expect(c.currentState.pendingQuote, other);
        dmQuote = null;
        c.applyCircleDmQuoteOff();
        expect(c.currentState.pendingQuote, other);
        expect(c.currentState.quoteCards, {0: quote});

        dmQuote = false;
        c.applyCircleDmQuoteOff();

        final s = c.currentState;
        expect(s.pendingQuote, isNull);
        expect(s.sentQuoteRef, isNull);
        expect(s.quoteCards, isEmpty);
      });

      test('免費開了新的一段（資料卡寫她不記得上次）、還沒送出就收到關了：那一句也收掉', () async {
        await repo.save(sessionWith(id: 'done-10', debriefSummary: '拆解完了'));
        bool? dmQuote = true;
        final c = makeController(circleDmQuote: () => dmQuote);
        expect(
          c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false),
          PracticeCircleQuoteOpen.fresh,
        );
        expect(c.currentState.quoteStartsNewSegment, isTrue);

        dmQuote = false;
        c.applyCircleDmQuoteOff();

        expect(c.currentState.pendingQuote, isNull);
        expect(c.currentState.quoteStartsNewSegment, isFalse);
      });

      test('送出等回覆時離開（controller 收掉了）、又收到關了：回來時不出錯', () async {
        bool? dmQuote = true;
        final c = makeController(circleDmQuote: () => dmQuote);
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);
        final replying = Completer<PracticeChatReply>();
        api.sendHandler = (_, {profile}) => replying.future;

        final sending = c.sendMessage('看到你的夕陽了');
        await pumpEventQueue();
        dmQuote = false;
        c.dispose();
        replying.complete(reply());

        await expectLater(sending, completes);
      });

      test('離開再回來同一場：關著不還原回過的那則與卡（記憶留著）；不知道時照常還原', () async {
        final memory = PracticeChatQuoteMemory();
        final first = await replied(() => true, memory: memory);
        final sessionId = first.currentState.sessionId;
        first.dispose();
        final saved = repo.getById(sessionId)!;

        final off = makeControllerFrom(
          saved,
          quoteMemory: memory,
          circleDmQuote: () => false,
        );
        expect(off.currentState.sentQuoteRef, isNull);
        expect(off.currentState.quoteCards, isEmpty);
        expect(memory.entryFor(sessionId)?.sentRef, ref);

        final unknown = makeControllerFrom(
          saved,
          quoteMemory: memory,
          circleDmQuote: () => null,
        );
        expect(unknown.currentState.sentQuoteRef, ref);
        expect(unknown.currentState.quoteCards, {0: quote});
      });

      test('付費續聊：關了就不帶沒送出的引用與上一輪的卡', () async {
        bool? dmQuote = true;
        final c = await replied(() => dmQuote, isPaid: true);
        final other = quoteOf(girlId, slot: 1, body: '下雨了');
        c.openFromCircleQuote(profileId: girlId, quote: other, isPaid: true);
        expect(c.currentState.pendingQuote, other);

        dmQuote = false;
        c.continueWithSamePartner(isPaid: true);

        final s = c.currentState;
        expect(s.roundIndex, 2);
        expect(s.pendingQuote, isNull);
        expect(s.sentQuoteRef, isNull);
        expect(s.quoteCards, isEmpty);
      });

      test('Free 按「重新開始」：關了就不帶沒送出的引用', () {
        bool? dmQuote = true;
        final c = makeController(circleDmQuote: () => dmQuote);
        c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false);

        dmQuote = false;
        c.startFreshSessionWithProfile(girlId);

        expect(c.currentState.girl!.profileId, girlId);
        expect(c.currentState.pendingQuote, isNull);
      });

      test('按 ✈︎ 之後、進來之前收到關了：照一般進來，那則不帶', () async {
        final none = makeController(circleDmQuote: () => false);
        expect(
          none.openFromCircleQuote(
              profileId: girlId, quote: quote, isPaid: false),
          PracticeCircleQuoteOpen.ordinary,
        );
        expect(none.currentState.girl!.profileId, girlId);
        expect(none.currentState.messages, isEmpty);
        expect(none.currentState.pendingQuote, isNull);
        expect(none.currentState.quoteStartsNewSegment, isFalse);

        await repo.save(sessionWith(id: 'open-10'));
        final open = makeController(circleDmQuote: () => false);
        expect(
          open.openFromCircleQuote(
              profileId: girlId, quote: quote, isPaid: false),
          PracticeCircleQuoteOpen.ordinary,
        );
        expect(open.currentState.sessionId, 'open-10');
        expect(open.currentState.pendingQuote, isNull);

        // 付費、上一場看過拆解：一般進來是開新的一場，不接著上一段。
        await box.clear();
        await repo.save(sessionWith(id: 'done-10', debriefSummary: '拆解完了'));
        final paid = makeController(circleDmQuote: () => false);
        expect(
          paid.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: true),
          PracticeCircleQuoteOpen.ordinary,
        );
        expect(paid.currentState.sessionId, isNot('done-10'));
        expect(paid.currentState.roundIndex, 1);
        expect(paid.currentState.pendingQuote, isNull);
      });

      test('讀不到開關（例如 provider 已經收掉）：當作不知道，照常帶', () async {
        final c = makeController(
          circleDmQuote: () => throw StateError('disposed'),
        );
        expect(
          c.openFromCircleQuote(profileId: girlId, quote: quote, isPaid: false),
          PracticeCircleQuoteOpen.fresh,
        );
        api.sendHandler = (_, {profile}) async => reply();
        await c.sendMessage('看到你的夕陽了');

        expect(api.chatQuoteLog, ['$ref|fresh']);
        expect(c.currentState.quoteCards, {0: quote});
      });

      test('provider 接上共用的開關：動態或串詳情的讀取說關了，還開著的這一場立刻拿掉引用', () async {
        final container = ProviderContainer(
          overrides: [
            practiceSessionRepositoryProvider.overrideWithValue(repo),
            practiceChatApiServiceProvider.overrideWithValue(api),
            practiceControllerApiFactoryProvider
                .overrideWithValue((_, __) => api),
            practiceDrawDraftStoreProvider.overrideWithValue(draftStore),
            practicePendingHintStoreProvider
                .overrideWithValue(InMemoryPracticePendingHintStore()),
            analysisHistoryRepositoryProvider.overrideWithValue(history),
            practiceCollectionOwnerProvider
                .overrideWith((ref) => Stream.value('user-1')),
          ],
        );
        addTearDown(container.dispose);
        await container.read(practiceCollectionOwnerProvider.future);
        container.listen(practiceChatControllerProvider, (_, __) {});
        final controller =
            container.read(practiceChatControllerProvider.notifier);
        final activity =
            container.read(practiceCircleActivityUnreadProvider.notifier);
        void observe(bool dmQuote) => activity.observe(
              owner: 'user-1',
              unread: null,
              replies: null,
              dmQuote: dmQuote,
              ticket: activity.beginRead(),
            );

        observe(true);
        controller.openFromCircleQuote(
            profileId: girlId, quote: quote, isPaid: false);
        api.sendHandler = (_, {profile}) async => reply();
        await controller.sendMessage('看到你的夕陽了');
        expect(container.read(practiceChatControllerProvider).quoteCards,
            {0: quote});

        observe(false);

        final s = container.read(practiceChatControllerProvider);
        expect(s.sentQuoteRef, isNull);
        expect(s.quoteCards, isEmpty);
        // 之後帶著貼文進來（例如按 ✈︎ 時還開著）：照一般進來。
        expect(
          controller.openFromCircleQuote(
              profileId: girlId, quote: quote, isPaid: false),
          PracticeCircleQuoteOpen.ordinary,
        );
      });
    });
  });
}

/// 測試用翻牌回應：從 catalog 取真實對象身份，draw/usage 用參數覆寫。
PracticeDrawResult drawResult({
  String profileId = 'practice_girl_010',
  int cost = 0,
  int freeAllowance = 1,
  int freeUsed = 1,
  int freeRemaining = 0,
  int extraCost = 5,
  int? extraRemaining,
  String nextResetAt = '2999-01-01T04:00:00.000Z',
  int monthlyUsed = 0,
  int monthlyLimit = 30,
  int dailyUsed = 0,
  int dailyLimit = 30,
}) {
  final g = girlProfileById(profileId)!;
  return PracticeDrawResult(
    profile: PracticeDrawnProfile(
      profileId: g.profileId,
      nameId: g.nameId,
      professionId: g.professionId,
      photoId: g.photoId,
      personaId: g.personaId,
    ),
    draw: PracticeDrawReceipt(
      costMessages: cost,
      freeAllowance: freeAllowance,
      freeUsed: freeUsed,
      freeRemaining: freeRemaining,
      extraCostMessages: extraCost,
      extraRemaining: extraRemaining,
      nextResetAt: nextResetAt,
    ),
    usage: PracticeDrawUsage(
      monthlyUsed: monthlyUsed,
      monthlyLimit: monthlyLimit,
      dailyUsed: dailyUsed,
      dailyLimit: dailyLimit,
    ),
  );
}

class _ThrowingHistoryRepository extends MemoryAnalysisHistoryRepository {
  @override
  Future<void> append(AnalysisHistoryEvent event) async {
    throw StateError('hive down');
  }
}
