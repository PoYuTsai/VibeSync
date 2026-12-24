import 'dart:async';
import 'dart:convert';
import 'dart:math' show Random;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show AuthState;
import 'package:uuid/uuid.dart';

import '../../../../core/services/funnel_tracker.dart';
import '../../../../core/services/storage_service.dart';
import '../../../../core/services/supabase_service.dart';
import '../../../analysis_history/data/providers/analysis_history_providers.dart';
import '../../../analysis_history/domain/entities/analysis_history_event.dart';
import '../../../analysis_history/domain/repositories/analysis_history_repository.dart';
import '../../../subscription/data/providers/subscription_providers.dart';
import '../../domain/entities/practice_acquaintance_origin.dart';
import '../../domain/entities/practice_chat_quote.dart';
import '../../domain/entities/practice_draw_draft.dart';
import '../../domain/entities/practice_girl_catalog.dart';
import '../../domain/entities/practice_girl_rarity.dart';
import '../../domain/entities/practice_hint.dart';
import '../../domain/entities/practice_learning_mode.dart';
import '../../domain/entities/practice_message.dart';
import '../../domain/entities/practice_moment_post.dart';
import '../../domain/entities/practice_profile.dart';
import '../../domain/entities/practice_session.dart';
import '../../domain/practice_guide_policy.dart';
import '../repositories/practice_draw_draft_store.dart';
import '../repositories/practice_local_data_fence.dart';
import '../repositories/practice_pending_draw_store.dart';
import '../repositories/practice_pending_first_send_store.dart';
import '../repositories/practice_pending_debrief_store.dart';
import '../repositories/practice_pending_hint_store.dart';
import '../repositories/practice_session_repository.dart';
import '../services/practice_chat_api_service.dart';
import '../services/practice_data_gate.dart';
import 'practice_chat_quote_memory.dart';
import 'practice_circle_activity_unread_provider.dart';
import 'practice_guide_providers.dart';

/// 一場練習最多 20 則 AI 回覆（與伺服器 MAX_AI_REPLIES 同步）。
const int kMaxPracticeAiReplies = 20;

/// Phase 5 WP6：她封鎖你之後 server 每一輪都回這個固定字串（`BLOCKED_REPLY_TEXT`）。
const String kPracticeBlockedReplyText = '（已封鎖）';

/// 新手模式同一輪最多 5 次 Hint（與伺服器 MAX_HINTS_PER_ROUND 同步）。
const int kMaxPracticeHintsPerRound = 5;

// 溫度開場 fallback 隨難度走：見 initialPracticeTemperatureScore（practice_profile.dart，
// 鏡像 server DIFFICULTY_TUNING）。
const int kInitialPracticeFamiliarityScore = 0;
const String kInitialPracticeRelationshipStageLabel = '建立熟悉中';

/// Long local threads are summarized before sending prompts to Edge.
const int kPracticePromptRecentTurns = 80;
const int kPracticeMemorySummaryMaxChars = 800;

/// 專案鐵則：loading state 下 await 網路一律 .timeout。
/// server 會先生成，再做獨立語意審核／必要時修復；generation failover 後
/// Hint 最多五次 provider 呼叫。client 取 115s，明確以等待換取成功率。
const Duration kPracticeHintRequestTimeout = Duration(seconds: 115);

/// server chat 主回覆最壞 ≈ 30s × 2 次嘗試＋輪次分類器 30s ≈ 90s，
/// client 取 120s 留裕度：只防 loading 卡死，不搶在 server 完成前放棄。
const Duration kPracticeSendMessageTimeout = Duration(seconds: 120);

/// 抽卡請求 timeout：無模型呼叫（純 DB 抽選＋冪等 claim），45s 已極寬裕。
/// 沒有它，TCP 停滯時抽卡儀式動畫無限轉且無取消鈕（loading 下 await 網路
/// 一律 .timeout 的鐵則，bug-log 2026-07-04）。逾時走 catch-all 分支：
/// requestId 不 rotate、重試沿用供 server replay 去重，不會雙扣。
const Duration kPracticeDrawRequestTimeout = Duration(seconds: 45);

/// 動態 feed 請求 timeout（2026-08-24 複審 P1）。
/// server 端最壞是補生成的 8 秒總死線（`MOMENT_FILL_DEADLINE_MS`）加上網路來回，
/// 14s 已有裕度而不會搶在 server 完成前放棄。
/// 沒有它，TCP 停滯時動態頁會**永遠**停在載入中，而且載入態刻意沒有重試鈕，
/// 使用者完全沒有出路（loading 下 await 網路一律 .timeout 的鐵則，見本檔上方）。
/// 逾時走 AsyncError → 既有的錯誤／重試畫面。
const Duration kPracticeMomentsRequestTimeout = Duration(seconds: 14);

/// 圖鑑讀取的 timeout：純 DB 查詢，沒有模型呼叫，15 秒已經很寬。理由同上（loading 下
/// await 網路一律 .timeout 的鐵則）：第一次載入還沒回來時，重試會等它（#141 主審 P2），
/// 沒有 timeout 的話 TCP 停滯時重試鈕就怎麼按都沒反應（預審 P3）。
const Duration kPracticeCollectionRequestTimeout = Duration(seconds: 15);

/// Hint prefetch 暫時性失敗（網路／timeout／503 retryable）延遲後用**同一
/// requestId** 重試恰一次。server 端失敗會釋放 latch，同 id 重 claim 是設計
/// 上的冪等路徑；若首次其實已 settle，preflight 回 opaqueAck 不重複生成。
const Duration kPracticeHintPrefetchRetryDelay = Duration(seconds: 4);

final RegExp _practiceRawImageFilenamePattern = RegExp(
  r'(?:[A-Za-z]:)?(?:[\\/][^\s\\/]+)*[\\/]?(?:S__\d+\.(?:jpe?g|png|webp|heic)|IMG_\d+\.(?:jpe?g|png|webp|heic)|[^\\/\s]+\.(?:jpe?g|png|webp|heic))',
  caseSensitive: false,
);

const Set<String> _practicePartnerMoodValues = {
  'neutral',
  'curious',
  'amused',
  'comfortable',
  'guarded',
  'annoyed',
};

PracticeLearningMode _modeAllowedForGirl(
  PracticeLearningMode mode,
  PracticeGirlProfile? girl,
) {
  if (mode == PracticeLearningMode.game &&
      girl?.rarity != PracticeGirlRarity.sr) {
    return PracticeLearningMode.beginner;
  }
  return mode;
}

const _sentinel = Object();

enum _HintPrefetchFlightOutcome {
  persistFailed,
  readyAfterAck,
  readyAfterPrefetchFailure,
}

class _HintPrefetchPayload {
  const _HintPrefetchPayload({
    required this.profile,
    required this.turns,
    required this.memorySummary,
    required this.continuationPartnerState,
    required this.roundIndex,
    required this.visiblePracticeThreadId,
    required this.practiceMode,
    required this.quote,
  });

  final PracticeProfileDto profile;
  final List<PracticeTurnDto> turns;
  final String? memorySummary;
  final PracticePartnerState? continuationPartnerState;
  final int roundIndex;
  final String? visiblePracticeThreadId;
  final PracticeLearningMode practiceMode;
  final _HintQuote quote;
}

/// 提示請求帶的引用（PR-9c）：引用列還掛著時帶那則、fresh；回過之後帶回過的那則、不帶
/// fresh；都沒有時不帶。[identity] 是請求身分的一部分（[PracticePendingHint.quoteIdentity]）。
class _HintQuote {
  const _HintQuote({this.ref, this.fresh = false});

  static const none = _HintQuote();

  final String? ref;
  final bool fresh;

  String? get identity => ref == null ? null : (fresh ? '$ref|fresh' : ref);
}

class _HintPrefetchFlight {
  _HintPrefetchFlight({
    required this.pending,
    required this.payload,
    required this.generation,
    required this.shouldPrefetch,
    required this.dependency,
    required this.previousAttempted,
  });

  final PracticePendingHint pending;
  final _HintPrefetchPayload payload;
  final int generation;
  final bool shouldPrefetch;
  final _HintPrefetchFlight? dependency;
  final bool previousAttempted;
  final Completer<_HintPrefetchFlightOutcome> completer =
      Completer<_HintPrefetchFlightOutcome>();

  Future<_HintPrefetchFlightOutcome> get outcome => completer.future;

  /// 正式 Hint 點擊已對本 flight 表態（formal 正在等 [outcome]）。prefetch
  /// 失敗重試的延遲視窗看到這個訊號必須立即放棄重試，把派發權讓給 formal。
  final Completer<void> _formalIntentSignal = Completer<void>();

  bool get formalIntentRequested => _formalIntentSignal.isCompleted;
  Future<void> get formalIntent => _formalIntentSignal.future;

  void markFormalIntent() {
    if (!_formalIntentSignal.isCompleted) {
      _formalIntentSignal.complete();
    }
    // formal 的等待鏈會穿透 dependency latch barrier：上游 flight 可能正卡在
    // 重試延遲，訊號必須一路傳播才能讓 formal 立即接手（鏈有限且無環）。
    dependency?.markFormalIntent();
  }
}

/// 每日翻牌的揭曉狀態。locked＝今天還沒翻牌（不顯示任何對象）；drawing＝抽牌中；
/// revealed＝已有今日對象可開聊；error＝抽牌失敗（locked 情境下用，仍可重抽）。
enum PracticeDrawStatus { locked, drawing, revealed, error }

class PracticeChatState {
  final String sessionId;
  final DateTime createdAt;
  final List<PracticeMessage> messages;
  final bool isSending;
  final bool isPersistingTurn;
  final bool isDebriefing;
  final int aiReplyCount;
  final bool sessionComplete; // 已達 20 則

  /// 練習室對話主體意識 Phase 4.5c：Game 模式她這一輪「先去忙了」
  /// （`checked_out`）或之後只回已讀（`read_only`）；其他情形為 null。
  /// **只用來多顯示一行提示**——不自動結束、不鎖輸入（`canSend` 不看它）。
  /// 她被接回來的那一輪 server 不再給這個欄位，提示就跟著消失。
  final String? partnerStatus;
  final bool ended; // 使用者已結束練習，輸入鎖定
  final PracticeDebrief? debrief;
  final bool hasRetiredDebrief; // 舊版已完成卡：鎖定但不顯示、不重請
  final bool debriefFailed; // 拆解失敗，不回到普通輸入列
  final bool debriefRetryable; // true 顯示再試一次；false 只允許完成
  final String? errorMessage;
  final bool quotaExceeded;

  /// 共用額度是本月還是今日擋下（伺服器說的；分不出來當本月）。只在 [quotaExceeded]
  /// 時有意義：伺服器那句不分方案，畫面照目前方案自己組字（Onboarding 第 3 步補）。
  final bool quotaExceededMonthly;

  /// Free 試玩上限擋下（ADR #62）；跟 [quotaExceeded] 同時設、同時清。
  final PracticeTrialBlock trialBlock;

  /// [upgradeRequired] 是按「續聊同一位」造成的。提示與拆解的 402 也會設
  /// [upgradeRequired]，付費頁入口要分開。
  final bool continueUpgradeRequired;
  final bool upgradeRequired; // Free 續同一位被擋（402）：導向付費牆，與額度用罄分開
  final String? restoreText; // 失敗時把使用者剛打的字還回輸入列
  final PracticeLearningMode learningMode;
  final int? temperatureScore;

  /// server 回的溫度分檔（frozen/cold/neutral/warm/hot）；真相源在 server。
  /// 還原（Hive/draft 不存 band）或尚未收到回合時為 null → UI 用 score
  /// 鏡像 server 邊界查表兜底（practice_temperature_style.dart）。
  final String? temperatureBand;
  final int? familiarityScore;
  final String? relationshipStageLabel;
  final int? lastTemperatureDelta;
  final String? temperatureReason;
  final bool isHintLoading;
  final bool hintFailed; // 生成失敗；面板保留可重試入口，不顯示假內容
  final bool hasRetiredHintForCurrentTurn; // 舊快照只可同 id 替換一次
  final List<PracticeHintReply> hintReplies;

  /// 非空＝本輪沒有可貼句（她已封鎖／要求停止聯絡），這是原因說明。
  final String? hintNoPasteableReason;
  final String? hintCoaching;
  final int hintUsedCount;
  final bool hintLimitReached;

  // ── 每日翻牌：揭曉狀態與免費額度狀態 ──
  /// 翻牌揭曉狀態。locked / drawing 時 [girl] 為 null，畫面不得顯示任何對象。
  final PracticeDrawStatus drawStatus;

  /// 本場對象（catalog-profile）：display-only 身份；尚未翻牌（locked/drawing）時為 null。
  final PracticeGirlProfile? girl;

  /// 翻牌免費額度狀態（server 為單一真實來源；給付費牆／提示文案用）。
  final int? drawFreeAllowance;
  final int? drawFreeUsed;
  final int? drawFreeRemaining;
  final int? drawExtraCost; // 免費用完後每次額外翻牌的成本（一般 quota）
  /// 今天還能扣額度加抽幾次（抽卡額度改版第二刀）；null＝不知道（舊伺服器沒帶、還沒補水）。
  final int? drawExtraRemaining;
  final String? drawNextResetAt; // 下一次免費翻牌重置點（ISO；Asia/Taipei 中午）
  final bool drawUpgradeRequired; // Free 翻牌用完且不可付費額外（402）→ 導升級
  final bool drawQuotaExceeded; // 付費額外翻牌但 quota 不足（429）
  /// 這一次會扣額度但沒帶使用者同意（409，抽卡額度改版 D12）→ 圖鑑跳扣額度確認窗。
  /// 下一次翻牌開始時清掉。
  final bool drawConfirmRequired;

  // ── 本場角色＋難度（開場前可改；送出第一則後鎖定）──
  final PracticeDifficultyPreference difficultyPreference;
  final String personaId;
  final String personaLabel;
  final String difficulty;
  final String difficultyLabel;

  /// 這段對話開局時是不是鎖成首局的「一般＋新手」。跟著對話走，帳號之後解鎖也不改；null＝沒判定過
  /// （舊場，或伺服器沒有首局引導），送出一則之後就算不鎖。跟「還沒翻牌」的 [isLocked] 是兩回事。
  final bool? firstSetupLocked;

  // ── 續玩同一位：roundIndex 第幾輪；threadId 跨輪穩定識別（log 用）──
  final int roundIndex;
  final String? visiblePracticeThreadId;

  /// 同一段對話累積完成幾回合：續聊換場時 [aiReplyCount] 歸零，這個接著算。null＝舊場，不知道。
  final int? threadCompletedTurns;

  /// server 已明說本場對象沒有翻牌紀錄（403 `practice_game_sr_only`）。
  /// 本機圖鑑是 device-scoped，跨帳號／刪帳號重建後會比 server 新，rarity 判定
  /// 會誤開 Game；收到 server 的否決就把這位標回未解鎖，換人時隨新 state 歸零。
  final bool gameServerLocked;

  // ── 生活圈私訊引用（規格 9.2，PR-9c）：只活在記憶體，不進對話紀錄、不改 PracticeMessage ──
  // 換場（新的一場、還原別場、換一位）一律建新的 state，這幾個欄位跟著歸零；付費續聊同一位
  // 只帶上一輪的引用卡（對話框裡還是那些訊息）。同一場離開再回來，由
  // [PracticeChatQuoteMemory] 還原 [sentQuoteRef]、[quoteCards] 與 [quoteRoundStart]。
  // 沒送出的引用列由入口管：一般進來、按了別則 ✈︎、帶引用的那一頁離開都丟
  // （[PracticeChatController.dropUnsentQuote]、[PracticeChatController.leaveCircleQuote]）。

  /// 輸入框上方的引用列：從她的貼文按 ✈︎ 進來、還沒送出的那則貼文。送出成功就變成
  /// [sentQuoteRef] 與一張引用卡；按 ✕ 就丟。
  final PracticeChatQuote? pendingQuote;

  /// 這一場已經回過的那則貼文的鍵：之後每一則聊天、提示與拆解卡都帶它（不帶 fresh）。
  final String? sentQuoteRef;

  /// 引用卡：訊息的位置 → 那則貼文，畫在那則訊息上方。
  final Map<int, PracticeChatQuote> quoteCards;

  /// 從動態私訊進來、上一場已經聊完，免費用戶開了新的一段：資料卡寫「她不記得上次」。
  final bool quoteStartsNewSegment;

  /// 這一段從第幾則訊息開始：付費續聊同一位時，前面是上一段帶過來的訊息與引用卡。
  /// 「這一場已經回過這則」只看這一段的卡，上一段回過的那則，這一段還能再回（續聊不留
  /// 回過的那則，新的一段要重新回）。
  final int quoteRoundStart;

  const PracticeChatState({
    required this.sessionId,
    required this.createdAt,
    required this.girl,
    required this.personaId,
    required this.personaLabel,
    required this.difficulty,
    required this.difficultyLabel,
    this.drawStatus = PracticeDrawStatus.revealed,
    this.drawFreeAllowance,
    this.drawFreeUsed,
    this.drawFreeRemaining,
    this.drawExtraCost,
    this.drawExtraRemaining,
    this.drawNextResetAt,
    this.drawUpgradeRequired = false,
    this.drawQuotaExceeded = false,
    this.drawConfirmRequired = false,
    this.difficultyPreference = PracticeDifficultyPreference.normal,
    this.messages = const [],
    this.isSending = false,
    this.isPersistingTurn = false,
    this.isDebriefing = false,
    this.aiReplyCount = 0,
    this.sessionComplete = false,
    this.partnerStatus,
    this.ended = false,
    this.debrief,
    this.hasRetiredDebrief = false,
    this.debriefFailed = false,
    this.debriefRetryable = true,
    this.errorMessage,
    this.quotaExceeded = false,
    this.quotaExceededMonthly = true,
    this.trialBlock = PracticeTrialBlock.none,
    this.continueUpgradeRequired = false,
    this.upgradeRequired = false,
    this.restoreText,
    this.learningMode = PracticeLearningMode.standard,
    this.temperatureScore,
    this.temperatureBand,
    this.familiarityScore,
    this.relationshipStageLabel,
    this.lastTemperatureDelta,
    this.temperatureReason,
    this.isHintLoading = false,
    this.hintFailed = false,
    this.hasRetiredHintForCurrentTurn = false,
    this.hintReplies = const [],
    this.hintNoPasteableReason,
    this.hintCoaching,
    this.hintUsedCount = 0,
    this.hintLimitReached = false,
    this.firstSetupLocked,
    this.roundIndex = 1,
    this.visiblePracticeThreadId,
    this.threadCompletedTurns,
    this.gameServerLocked = false,
    this.pendingQuote,
    this.sentQuoteRef,
    this.quoteCards = const {},
    this.quoteStartsNewSegment = false,
    this.quoteRoundStart = 0,
  });

  bool get isRevealed => drawStatus == PracticeDrawStatus.revealed;
  bool get isDrawing => drawStatus == PracticeDrawStatus.drawing;
  bool get isLocked => drawStatus != PracticeDrawStatus.revealed;

  int get remainingReplies =>
      (kMaxPracticeAiReplies - aiReplyCount).clamp(0, kMaxPracticeAiReplies);

  /// 必須先翻好牌（revealed）才能送訊息；hint 在途也擋（與 canRequestHint 的
  /// !isSending 成雙向互斥，避免平行請求交錯覆寫）。
  bool get canSend =>
      isRevealed &&
      !isSending &&
      !isPersistingTurn &&
      !isDebriefing &&
      !isHintLoading &&
      !ended &&
      !sessionComplete &&
      !partnerBlocked;

  /// Phase 4.5c 刀 3：她已經先去忙了（含之後只回已讀）。純顯示用。
  bool get partnerCheckedOut =>
      partnerStatus == 'checked_out' || partnerStatus == 'read_only';

  /// Phase 5 WP6：性冒犯累到第三次，她封鎖你＝這場終局（鎖輸入，但能進拆解）。
  /// `partnerStatus` 不進 Hive，訊息會——所以還原後改用她那則固定字串推回來。
  bool get partnerBlocked =>
      partnerStatus == 'blocked' ||
      (messages.isNotEmpty &&
          messages.last.role == 'ai' &&
          messages.last.text.trim() == kPracticeBlockedReplyText);

  bool get isBeginnerMode => learningMode == PracticeLearningMode.beginner;
  bool get isAssistedLearningMode => learningMode.usesAssistedLearning;
  bool get canUseGameMode =>
      girl?.rarity == PracticeGirlRarity.sr && !gameServerLocked;

  /// 已經有對象、第一則還沒送出：這一段的設定還沒有用掉。
  bool get isBeforeFirstMessage =>
      isRevealed &&
      girl != null &&
      messages.isEmpty &&
      !isSending &&
      !isPersistingTurn &&
      !isDebriefing;

  /// 開聊前還能不能改這一段的難度與模式；首局鎖住的那一段不行。各自的權限（Game 只給 SR）另外疊。
  bool get canEditSetup => isBeforeFirstMessage && firstSetupLocked != true;

  bool get canChangeLearningMode => canEditSetup;

  bool get canRequestHint =>
      isAssistedLearningMode &&
      isRevealed &&
      ((!hintLimitReached && hintUsedCount < kMaxPracticeHintsPerRound) ||
          hasRetiredHintForCurrentTurn) &&
      !isHintLoading &&
      !isSending &&
      !isDebriefing &&
      !ended &&
      !sessionComplete &&
      !partnerBlocked &&
      girl != null &&
      aiReplyCount >= 1 &&
      messages.isNotEmpty &&
      messages.last.role == 'ai';

  /// 至少有一則 AI 回覆、尚未拆解，才能結束練習看拆解卡。
  bool get canDebrief =>
      aiReplyCount >= 1 &&
      !isDebriefing &&
      !isSending &&
      !isPersistingTurn &&
      !isHintLoading &&
      debrief == null &&
      !hasRetiredDebrief &&
      (!debriefFailed || debriefRetryable);

  PracticeChatState copyWith({
    List<PracticeMessage>? messages,
    bool? isSending,
    bool? isPersistingTurn,
    bool? isDebriefing,
    int? aiReplyCount,
    bool? sessionComplete,
    Object? partnerStatus = _sentinel,
    bool? ended,
    bool? hasRetiredDebrief,
    bool? debriefFailed,
    bool? debriefRetryable,
    bool? quotaExceeded,
    bool? quotaExceededMonthly,
    PracticeTrialBlock? trialBlock,
    bool? continueUpgradeRequired,
    bool? upgradeRequired,
    PracticeDrawStatus? drawStatus,
    PracticeGirlProfile? girl,
    int? drawFreeAllowance,
    int? drawFreeUsed,
    int? drawFreeRemaining,
    int? drawExtraCost,
    int? drawExtraRemaining,
    String? drawNextResetAt,
    bool? drawUpgradeRequired,
    bool? drawQuotaExceeded,
    bool? drawConfirmRequired,
    PracticeDifficultyPreference? difficultyPreference,
    String? personaId,
    String? personaLabel,
    String? difficulty,
    String? difficultyLabel,
    Object? firstSetupLocked = _sentinel,
    int? roundIndex,
    String? visiblePracticeThreadId,
    int? threadCompletedTurns,
    bool? gameServerLocked,
    PracticeLearningMode? learningMode,
    bool? isHintLoading,
    bool? hintFailed,
    bool? hasRetiredHintForCurrentTurn,
    List<PracticeHintReply>? hintReplies,
    Object? hintNoPasteableReason = _sentinel,
    int? hintUsedCount,
    bool? hintLimitReached,
    Object? debrief = _sentinel,
    Object? errorMessage = _sentinel,
    Object? restoreText = _sentinel,
    Object? temperatureScore = _sentinel,
    Object? temperatureBand = _sentinel,
    Object? familiarityScore = _sentinel,
    Object? relationshipStageLabel = _sentinel,
    Object? lastTemperatureDelta = _sentinel,
    Object? temperatureReason = _sentinel,
    Object? hintCoaching = _sentinel,
    Object? pendingQuote = _sentinel,
    Object? sentQuoteRef = _sentinel,
    Map<int, PracticeChatQuote>? quoteCards,
    bool? quoteStartsNewSegment,
    int? quoteRoundStart,
  }) {
    return PracticeChatState(
      sessionId: sessionId,
      createdAt: createdAt,
      girl: girl ?? this.girl,
      drawStatus: drawStatus ?? this.drawStatus,
      drawFreeAllowance: drawFreeAllowance ?? this.drawFreeAllowance,
      drawFreeUsed: drawFreeUsed ?? this.drawFreeUsed,
      drawFreeRemaining: drawFreeRemaining ?? this.drawFreeRemaining,
      drawExtraCost: drawExtraCost ?? this.drawExtraCost,
      drawExtraRemaining: drawExtraRemaining ?? this.drawExtraRemaining,
      drawNextResetAt: drawNextResetAt ?? this.drawNextResetAt,
      drawUpgradeRequired: drawUpgradeRequired ?? this.drawUpgradeRequired,
      drawQuotaExceeded: drawQuotaExceeded ?? this.drawQuotaExceeded,
      drawConfirmRequired: drawConfirmRequired ?? this.drawConfirmRequired,
      messages: messages ?? this.messages,
      isSending: isSending ?? this.isSending,
      isPersistingTurn: isPersistingTurn ?? this.isPersistingTurn,
      isDebriefing: isDebriefing ?? this.isDebriefing,
      aiReplyCount: aiReplyCount ?? this.aiReplyCount,
      sessionComplete: sessionComplete ?? this.sessionComplete,
      partnerStatus: identical(partnerStatus, _sentinel)
          ? this.partnerStatus
          : partnerStatus as String?,
      ended: ended ?? this.ended,
      hasRetiredDebrief: hasRetiredDebrief ?? this.hasRetiredDebrief,
      debriefFailed: debriefFailed ?? this.debriefFailed,
      debriefRetryable: debriefRetryable ?? this.debriefRetryable,
      quotaExceeded: quotaExceeded ?? this.quotaExceeded,
      quotaExceededMonthly: quotaExceededMonthly ?? this.quotaExceededMonthly,
      trialBlock: trialBlock ?? this.trialBlock,
      continueUpgradeRequired:
          continueUpgradeRequired ?? this.continueUpgradeRequired,
      upgradeRequired: upgradeRequired ?? this.upgradeRequired,
      difficultyPreference: difficultyPreference ?? this.difficultyPreference,
      personaId: personaId ?? this.personaId,
      personaLabel: personaLabel ?? this.personaLabel,
      difficulty: difficulty ?? this.difficulty,
      difficultyLabel: difficultyLabel ?? this.difficultyLabel,
      firstSetupLocked: identical(firstSetupLocked, _sentinel)
          ? this.firstSetupLocked
          : firstSetupLocked as bool?,
      roundIndex: roundIndex ?? this.roundIndex,
      visiblePracticeThreadId:
          visiblePracticeThreadId ?? this.visiblePracticeThreadId,
      threadCompletedTurns: threadCompletedTurns ?? this.threadCompletedTurns,
      gameServerLocked: gameServerLocked ?? this.gameServerLocked,
      learningMode: learningMode ?? this.learningMode,
      temperatureScore: identical(temperatureScore, _sentinel)
          ? this.temperatureScore
          : temperatureScore as int?,
      temperatureBand: identical(temperatureBand, _sentinel)
          ? this.temperatureBand
          : temperatureBand as String?,
      familiarityScore: identical(familiarityScore, _sentinel)
          ? this.familiarityScore
          : familiarityScore as int?,
      relationshipStageLabel: identical(relationshipStageLabel, _sentinel)
          ? this.relationshipStageLabel
          : relationshipStageLabel as String?,
      lastTemperatureDelta: identical(lastTemperatureDelta, _sentinel)
          ? this.lastTemperatureDelta
          : lastTemperatureDelta as int?,
      temperatureReason: identical(temperatureReason, _sentinel)
          ? this.temperatureReason
          : temperatureReason as String?,
      isHintLoading: isHintLoading ?? this.isHintLoading,
      hintFailed: hintFailed ?? this.hintFailed,
      hasRetiredHintForCurrentTurn:
          hasRetiredHintForCurrentTurn ?? this.hasRetiredHintForCurrentTurn,
      hintReplies: hintReplies ?? this.hintReplies,
      hintNoPasteableReason: identical(hintNoPasteableReason, _sentinel)
          ? this.hintNoPasteableReason
          : hintNoPasteableReason as String?,
      hintCoaching: identical(hintCoaching, _sentinel)
          ? this.hintCoaching
          : hintCoaching as String?,
      hintUsedCount: hintUsedCount ?? this.hintUsedCount,
      hintLimitReached: hintLimitReached ?? this.hintLimitReached,
      debrief: identical(debrief, _sentinel)
          ? this.debrief
          : debrief as PracticeDebrief?,
      errorMessage: identical(errorMessage, _sentinel)
          ? this.errorMessage
          : errorMessage as String?,
      restoreText: identical(restoreText, _sentinel)
          ? this.restoreText
          : restoreText as String?,
      pendingQuote: identical(pendingQuote, _sentinel)
          ? this.pendingQuote
          : pendingQuote as PracticeChatQuote?,
      sentQuoteRef: identical(sentQuoteRef, _sentinel)
          ? this.sentQuoteRef
          : sentQuoteRef as String?,
      quoteCards: quoteCards ?? this.quoteCards,
      quoteStartsNewSegment:
          quoteStartsNewSegment ?? this.quoteStartsNewSegment,
      quoteRoundStart: quoteRoundStart ?? this.quoteRoundStart,
    );
  }
}

/// 從她的貼文按 ✈︎ 進聊天的結果（規格 9.2 第 1 點，PR-9c）。畫面照這個決定先看資料卡、
/// 直接進對話框，還是跳小視窗。
enum PracticeCircleQuoteOpen {
  /// 跟她還有沒聊完、還能聊的一場：接回那場，引用列帶在下一則，直接進對話框。
  resumed,

  /// 跟她還有沒聊完的一場，但已聊滿 20 則或被她封鎖：接回那場，引用停著（輸入框鎖住），
  /// 畫面跳小視窗（開新的一場回這則／先看上一場的拆解）。
  resumedEnded,

  /// 上一場已聊完（看過拆解）、付費用戶：接著上一段（新的一輪，她記得），直接進對話框。
  continued,

  /// 開新的一場：先看資料卡，按「開始和她聊」後引用列帶進對話框。上一場已聊完的免費用戶
  /// 也走這裡（[PracticeChatState.quoteStartsNewSegment]）。
  fresh,

  /// catalog 找不到她，或要開新的一場但帳號進度還不知道：什麼都不動（同
  /// [PracticeChatController.startSessionWithProfile]）。
  unavailable,

  /// 私訊引用已經明說關了（按 ✈︎ 之後、進來之前才收到的）：照一般進來（同
  /// [PracticeChatController.startSessionWithProfile]），那則不帶（#173 主審第 1 輪 P2）。
  ordinary,
}

class PracticeChatController extends StateNotifier<PracticeChatState> {
  PracticeChatController({
    required PracticeChatApiService api,
    required PracticeSessionRepository repository,
    PracticeDrawDraftStore? draftStore,
    PracticePendingHintStore? pendingHintStore,
    PracticePendingDrawStore? pendingDrawStore,
    PracticePendingFirstSendStore? pendingFirstSendStore,
    PracticeAppliedHintStore? appliedHintStore,
    void Function({required int monthlyRemaining, required int dailyRemaining})?
        onUsageSynced,
    void Function(String profileId)? onProfileUnlocked,
    AnalysisHistoryRepository? historyRepository,
    FunnelTracker? funnelTracker,
    PracticeSession? initialSession,
    String? sessionId,
    DateTime? createdAt,
    DateTime? now,
    Duration? hintRequestTimeout,
    Duration? sendMessageTimeout,
    Duration? drawRequestTimeout,
    Duration? hintPrefetchRetryDelay,
    PracticeChatQuoteMemory Function()? quoteMemory,
    String? Function()? currentOwner,
    bool? Function()? circleDmQuote,
    PracticeGuideNotifier Function()? guide,
    bool Function()? isCurrent,
    Random? random,
  }) : this._(
          api: api,
          repository: repository,
          draftStore: draftStore ?? InMemoryPracticeDrawDraftStore(),
          pendingHintStore:
              pendingHintStore ?? InMemoryPracticePendingHintStore(),
          pendingDrawStore:
              pendingDrawStore ?? InMemoryPracticePendingDrawStore(),
          pendingFirstSendStore:
              pendingFirstSendStore ?? InMemoryPracticePendingFirstSendStore(),
          appliedHintStore:
              appliedHintStore ?? InMemoryPracticeAppliedHintStore(),
          onUsageSynced: onUsageSynced,
          onProfileUnlocked: onProfileUnlocked,
          historyRepository: historyRepository,
          funnelTracker: funnelTracker,
          initialSession: initialSession,
          sessionId: sessionId,
          createdAt: createdAt,
          now: now ?? DateTime.now(),
          hintRequestTimeout: hintRequestTimeout ?? kPracticeHintRequestTimeout,
          sendMessageTimeout: sendMessageTimeout ?? kPracticeSendMessageTimeout,
          drawRequestTimeout: drawRequestTimeout ?? kPracticeDrawRequestTimeout,
          hintPrefetchRetryDelay:
              hintPrefetchRetryDelay ?? kPracticeHintPrefetchRetryDelay,
          quoteMemory: quoteMemory ?? _privateQuoteMemory(),
          currentOwner: currentOwner ?? _noOwner,
          circleDmQuote: circleDmQuote ?? _dmQuoteUnknown,
          guide: guide,
          isCurrent: isCurrent ?? _alwaysCurrent,
          random: random,
        );

  static String? _noOwner() => null;

  static bool? _dmQuoteUnknown() => null;

  static bool _alwaysCurrent() => true;

  /// 沒接 provider 時（單元測試）每個 controller 自己一份。
  static PracticeChatQuoteMemory Function() _privateQuoteMemory() {
    final memory = PracticeChatQuoteMemory();
    return () => memory;
  }

  PracticeChatController._({
    required PracticeChatApiService api,
    required PracticeSessionRepository repository,
    required PracticeDrawDraftStore draftStore,
    required PracticePendingHintStore pendingHintStore,
    required PracticePendingDrawStore pendingDrawStore,
    required PracticePendingFirstSendStore pendingFirstSendStore,
    required PracticeAppliedHintStore appliedHintStore,
    required void Function(
            {required int monthlyRemaining, required int dailyRemaining})?
        onUsageSynced,
    required void Function(String profileId)? onProfileUnlocked,
    required AnalysisHistoryRepository? historyRepository,
    FunnelTracker? funnelTracker,
    required PracticeSession? initialSession,
    required String? sessionId,
    required DateTime? createdAt,
    required DateTime now,
    required Duration hintRequestTimeout,
    required Duration sendMessageTimeout,
    required Duration drawRequestTimeout,
    required Duration hintPrefetchRetryDelay,
    required PracticeChatQuoteMemory Function() quoteMemory,
    required String? Function() currentOwner,
    required bool? Function() circleDmQuote,
    required PracticeGuideNotifier Function()? guide,
    required bool Function() isCurrent,
    required Random? random,
  })  : _api = api,
        _repo = repository,
        _draftStore = draftStore,
        _pendingHintStore = pendingHintStore,
        _pendingDrawStore = pendingDrawStore,
        _pendingFirstSendStore = pendingFirstSendStore,
        _appliedHintStore = appliedHintStore,
        _onUsageSynced = onUsageSynced,
        _onProfileUnlocked = onProfileUnlocked,
        _historyRepository = historyRepository,
        _funnelTracker = funnelTracker ?? FunnelTracker(),
        _hintRequestTimeout = hintRequestTimeout,
        _sendMessageTimeout = sendMessageTimeout,
        _drawRequestTimeout = drawRequestTimeout,
        _hintPrefetchRetryDelay = hintPrefetchRetryDelay,
        _quoteMemory = quoteMemory,
        _currentOwner = currentOwner,
        _circleDmQuote = circleDmQuote,
        _guide = guide,
        _isCurrent = isCurrent,
        _random = random,
        super(_initialState(
          initialSession: initialSession,
          draft: _validDraft(draftStore, now),
          sessionId: sessionId,
          createdAt: createdAt ?? now,
        )) {
    _restoreAppliedHintTurnsForCurrentSession();
    _restoreQuoteMemoryForCurrentSession();
  }

  /// 生活圈私訊引用的記憶（App 開著的時候；provider 綁登入者）。
  final PracticeChatQuoteMemory Function() _quoteMemory;

  /// 現在登入的是誰（provider 接 Supabase 的登入者；沒接時是 null）。提示的存檔與引用的
  /// 記憶都綁發起時的這個帳號（#173 主審第 1 輪 P1）。
  final String? Function() _currentOwner;

  String? _ownerSafely() {
    try {
      return practiceOwnerId(_currentOwner());
    } catch (_) {
      return null;
    }
  }

  /// 私訊引用開著沒有（共用的那一份：最新送出的那次動態或串詳情讀取說的；provider 接上，沒接時
  /// 一律不知道）：true 開著、false 明說關了、null 不知道。
  final bool? Function() _circleDmQuote;

  /// 最新收到的讀取明說私訊引用關了（#173 主審第 1 輪 P2）。讀不到當作不知道。
  bool _circleDmQuoteOff() {
    try {
      return _circleDmQuote() == false;
    } catch (_) {
      return false;
    }
  }

  /// 私訊引用明說關了：這一場的引用列、回過的那則與引用卡都拿掉，聊天、提示與拆解都不帶，畫面與
  /// 請求跟旗標沒開過一樣（#173 主審第 1 輪 P2）。記憶不刪，關著的時候不還原。
  void _dropCircleQuotesIfOff() {
    if (!_circleDmQuoteOff()) return;
    final s = state;
    if (s.pendingQuote == null &&
        s.sentQuoteRef == null &&
        s.quoteCards.isEmpty &&
        !s.quoteStartsNewSegment) {
      return;
    }
    state = s.copyWith(
      pendingQuote: null,
      sentQuoteRef: null,
      quoteCards: const <int, PracticeChatQuote>{},
      quoteStartsNewSegment: false,
    );
  }

  /// 共用的開關剛收到「私訊引用關了」（provider 聽著）：還開著的這一場立刻拿掉引用。送出、提示或
  /// 拆解進行中先不動（那一發的引用已經定了），下一發送出前會再看一次。
  void applyCircleDmQuoteOff() {
    if (!mounted ||
        state.isSending ||
        state.isHintLoading ||
        state.isDebriefing) {
      return;
    }
    _dropCircleQuotesIfOff();
  }

  /// 現在這個帳號的首局引導進度（provider 接上）。每次要用才取，不監聽；沒接時照沒有這個功能。
  final PracticeGuideNotifier Function()? _guide;

  /// 登入的還是建立這個控制器時的帳號、練習室資料也沒清過。
  final bool Function() _isCurrent;

  /// 開局抽隨機難度用；測試換成固定的。
  final Random? _random;

  /// 開局要看的帳號狀態。已經不是這個控制器的帳號就是不知道：不能拿下一個帳號的進度來開局。
  PracticeGuideAccount _guideAccount() {
    final guide = _guide;
    if (guide == null) return const PracticeGuideAccountUnsupported();
    return _isCurrent() ? guide().account : const PracticeGuideAccountUnknown();
  }

  /// 告訴引導那邊這裡發生了什麼。它出任何錯都不影響聊天；換了帳號就不說，那是別人的進度。
  void _tellGuide(void Function(PracticeGuideNotifier guide) tell) {
    final guide = _guide;
    if (guide == null) return;
    try {
      if (_isCurrent()) tell(guide());
    } catch (error) {
      debugPrint('Practice guide update failed: ${error.runtimeType}');
    }
  }

  /// 這個帳號的引用記憶；provider 已經收掉（例如登出時）就是 null。
  PracticeChatQuoteMemory? _quoteMemorySafely() {
    try {
      return _quoteMemory();
    } catch (_) {
      return null;
    }
  }

  final PracticeChatApiService _api;
  final PracticeSessionRepository _repo;
  final PracticeDrawDraftStore _draftStore;
  final PracticePendingHintStore _pendingHintStore;
  final PracticePendingDrawStore _pendingDrawStore;
  final PracticePendingFirstSendStore _pendingFirstSendStore;
  final PracticeAppliedHintStore _appliedHintStore;
  final void Function(
      {required int monthlyRemaining,
      required int dailyRemaining})? _onUsageSynced;
  final void Function(String profileId)? _onProfileUnlocked;
  final AnalysisHistoryRepository? _historyRepository;
  final FunnelTracker _funnelTracker;
  final Duration _hintRequestTimeout;
  final Duration _sendMessageTimeout;
  final Duration _drawRequestTimeout;
  final Duration _hintPrefetchRetryDelay;
  final List<PracticeAppliedHintTurnDto> _appliedHintTurns = [];
  PracticeSuccessfulHintSnapshot? _latestSuccessfulHint;
  bool _latestSuccessfulHintIsDurable = false;

  /// 本 controller 對 applied-hint store 的 revision 視角（載入時同步、
  /// 每次成功寫入 +1）。store 拒絕不比現存新的寫入，所以視角過期的
  /// 舊 controller 寫不進去。
  int _appliedHintStoreRevision = 0;

  /// 寫入者身分：save「落值後才拋錯」的復原只認自己的 writerId——內容
  /// 全等不足以證明是自己寫的（另一個 controller 寫入相同內容時不得
  /// 被誤認成自己成功而繞過 fencing）。
  final String _appliedHintWriterId = const Uuid().v4();

  void _restoreAppliedHintTurnsForCurrentSession() {
    _appliedHintTurns.clear();
    _latestSuccessfulHint = null;
    _latestSuccessfulHintIsDurable = false;
    _appliedHintStoreRevision = 0;
    state = state.copyWith(hasRetiredHintForCurrentTurn: false);
    if (!state.isAssistedLearningMode) return;
    PracticeAppliedHintContext? context;
    try {
      context = _appliedHintStore.load(state.sessionId);
    } catch (_) {
      return;
    }
    if (context == null || context.sessionId != state.sessionId) return;
    _appliedHintStoreRevision = context.revision;
    for (final raw in context.turns) {
      final hint = PracticeAppliedHintTurnDto.fromJson(raw);
      if (hint == null || hint.turnIndex >= state.messages.length) continue;
      final message = state.messages[hint.turnIndex];
      if (message.role != 'user' || message.text.trim() != hint.sentText) {
        continue;
      }
      _appliedHintTurns.add(hint);
    }

    final latest = context.latestHint;
    final matchesCurrentTurn = latest != null &&
        latest.aiCount == state.aiReplyCount &&
        state.messages.isNotEmpty &&
        state.messages.last.role == 'ai';
    if (!matchesCurrentTurn) return;
    final durableRequestIds = latest.result.replies
        .map((reply) => reply.hintRequestId?.trim())
        .whereType<String>()
        .where((requestId) => requestId.isNotEmpty)
        .toSet();
    final snapshotRequestId = latest.requestId?.trim();
    if (snapshotRequestId != null && snapshotRequestId.isNotEmpty) {
      durableRequestIds.add(snapshotRequestId);
    }
    if (!latest.isRestorable) {
      // Preserve only the idempotency identity. A click will re-request this
      // exact ledger row so the server can replace an old/unversioned result;
      // none of the stale visible content enters state.
      final storedPending = _loadPendingHintSafely(
        sessionId: state.sessionId,
        aiCount: latest.aiCount,
      );
      final hasReusableRequestId =
          storedPending != null || durableRequestIds.length == 1;
      if (durableRequestIds.length == 1 && storedPending == null) {
        _pendingHintRequest = PracticePendingHint(
          sessionId: state.sessionId,
          aiCount: latest.aiCount,
          requestId: durableRequestIds.single,
          ownerRecorded: true,
          ownerId: _ownerSafely(),
        );
      }
      state = state.copyWith(
        hasRetiredHintForCurrentTurn: hasReusableRequestId,
      );
      return;
    }
    _latestSuccessfulHint = latest;
    _latestSuccessfulHintIsDurable = true;
    final result = latest.result;
    state = state.copyWith(
      isHintLoading: false,
      hintFailed: false,
      hintReplies: result.replies,
      hintNoPasteableReason: result.noPasteableReason,
      hintCoaching: result.coaching,
      hasRetiredHintForCurrentTurn: false,
      hintUsedCount: result.hintUsedCount,
      hintLimitReached: result.hintUsedCount >= kMaxPracticeHintsPerRound,
    );
    if (durableRequestIds.length == 1) {
      // 結果已經存好：這個帳號這一格裡同一個 id 的那一筆，不管是誰寫的都可以清（不帶憑證）。
      _rotateHintRequestId(PracticePendingHint(
        sessionId: state.sessionId,
        aiCount: latest.aiCount,
        requestId: durableRequestIds.single,
        ownerRecorded: true,
        ownerId: _ownerSafely(),
      ));
    }
    // This envelope is a local historical snapshot, not a fresh authoritative
    // usage response. Syncing its remaining counts can roll global quota back
    // after another session has already consumed more (A=19, live B=18).
  }

  List<Map<String, dynamic>> _serializedAppliedHintTurns() =>
      _appliedHintTurns.map((hint) => hint.toJson()).toList(growable: false);

  Future<bool> _saveAppliedHintContext(
    PracticeAppliedHintContext context,
  ) async {
    final attempted = PracticeAppliedHintContext(
      sessionId: context.sessionId,
      turns: context.turns,
      latestHint: context.latestHint,
      revision: _appliedHintStoreRevision + 1,
      writerId: _appliedHintWriterId,
    );
    try {
      await _appliedHintStore.save(attempted);
      _appliedHintStoreRevision = attempted.revision;
      return true;
    } catch (_) {
      // Hive 可能已把值寫進快取才拋錯：store 內容若正是「本 controller 這次
      // 要寫的」（writerId＋內容全等），視同成功；否則活著的 controller 會被
      // 自己的殘留寫入永久擋在 CAS 之外。writerId 必比——只比內容會把別的
      // controller 的相同寫入誤認成自己，繞過 fencing。
      try {
        final stored = _appliedHintStore.load(attempted.sessionId);
        if (stored != null &&
            stored.writerId == _appliedHintWriterId &&
            jsonEncode(stored.toJson()) == jsonEncode(attempted.toJson())) {
          _appliedHintStoreRevision = attempted.revision;
          return true;
        }
      } catch (_) {}
      return false;
    }
  }

  Future<void> _saveAppliedHintTurnsForCurrentSession() async {
    if (!state.isAssistedLearningMode || _appliedHintTurns.isEmpty) return;
    // Staging 是活 controller 的入口：若稍早 clear 後的視角同步剛好碰上
    // 讀取失敗，這裡對「自己清出來的空 tombstone」補一次只往上的同步，
    // 讓恢復後的重試能寫 tombstone+1 而不是反覆用舊視角去撞牆。
    // 必比 writerId——不比的話，舊 controller 可以搭別人的 tombstone
    // 重新取得寫入世代、繞過 fencing（中途只有自己的世代可採納；
    // 別人的世代只在 controller 重建的 init restore 進入）。
    _adoptOwnTombstoneRevision();
    final saved = await _saveAppliedHintContext(PracticeAppliedHintContext(
      sessionId: state.sessionId,
      turns: _serializedAppliedHintTurns(),
      latestHint: _latestSuccessfulHint,
    ));
    if (!saved) {
      // The session must not advance durably without the matching Hint lineage;
      // otherwise a restart would let Debrief judge the copied line as if it
      // were the user's independent move. The send pipeline rolls back safely.
      throw StateError('practice_applied_hint_lineage_not_durable');
    }
  }

  Future<bool> _saveSuccessfulHintForIntent({
    required String sessionId,
    required int aiCount,
    required String requestId,
    required PracticeHintResult result,
    required List<Map<String, dynamic>> appliedTurns,
  }) async {
    if (!result.hasCurrentQualitySchema) return false;
    PracticeAppliedHintContext? existing;
    try {
      existing = _appliedHintStore.load(sessionId);
    } catch (_) {
      // The write below remains the durability boundary even when an old
      // context cannot be read.
    }
    final existingLatest = existing?.latestHint;
    if (existingLatest != null &&
        existingLatest.isRestorable &&
        (existingLatest.aiCount > aiCount ||
            (existingLatest.aiCount == aiCount &&
                existingLatest.result.hintUsedCount > result.hintUsedCount))) {
      // A newer result for this session/turn is already durable. Never let a
      // late response overwrite it with an older envelope.
      return true;
    }
    final preservedTurns =
        existing != null && existing.turns.length > appliedTurns.length
            ? existing.turns
            : appliedTurns;
    return _saveAppliedHintContext(PracticeAppliedHintContext(
      sessionId: sessionId,
      turns: preservedTurns,
      latestHint: PracticeSuccessfulHintSnapshot(
        aiCount: aiCount,
        result: result,
        qualitySchemaVersion: result.qualitySchemaVersion!,
        requestId: requestId,
      ),
    ));
  }

  Future<void> _clearAppliedHintTurnsForSession(String sessionId) async {
    _appliedHintTurns.clear();
    _latestSuccessfulHint = null;
    _latestSuccessfulHintIsDurable = false;
    try {
      // Owner 清除也帶視角 guard：視角落後（store 有更新的世代）代表本
      // controller 已 stale，這時的清除不得毀掉較新內容、更不得自製可採納
      // 的 tombstone 重新入場——只有視角追上現存世代的 controller 能清。
      await _appliedHintStore.clearForSession(
        sessionId,
        ifRevisionAtMost: _appliedHintStoreRevision,
        writerId: _appliedHintWriterId,
      );
    } catch (_) {
      // Best-effort side-channel; session identity filters stale context.
    }
    if (sessionId != state.sessionId) return;
    // 清除會寫入帶自己 writerId 的 tombstone：不論 clear 的 Future 是否正常
    // 返回都要重新同步視角——Hive 可能已把 tombstone 寫進快取才在 flush
    // 拋錯，只在成功路徑同步會讓本 controller 的下一次合法寫入被 CAS 永久
    // 誤拒。視角只准往上、只認自己的 tombstone；讀不到就維持原視角，
    // 下一次 staging 入口還會再補同步。
    _adoptOwnTombstoneRevision();
  }

  /// 只採納「自己清出來的」空 tombstone 世代（writerId 相符、只往上）。
  /// 別人的世代不得在 controller 中途採納——那是 stale writer 重新入場的
  /// 通道；合法的跨 writer 世代同步只發生在 controller 重建的 init restore。
  void _adoptOwnTombstoneRevision() {
    try {
      final stored = _appliedHintStore.load(state.sessionId);
      if (stored != null &&
          stored.turns.isEmpty &&
          stored.latestHint == null &&
          stored.writerId == _appliedHintWriterId &&
          stored.revision > _appliedHintStoreRevision) {
        _appliedHintStoreRevision = stored.revision;
      }
    } catch (_) {}
  }

  /// 圖鑑樂觀 +1：**只有真的翻到牌才呼叫**。還原舊場／從圖鑑點進來都不算
  /// 解鎖——那正是本機圖鑑會混進沒抽過的人的來源，真相在 server 的翻牌事件。
  /// 用 microtask 延後（provider 建構期不得同步改其他 provider 的 state），
  /// callback 例外一律吞掉——圖鑑記錄失敗絕不影響練習主流程。
  void _notifyProfileUnlocked(String? profileId) {
    final callback = _onProfileUnlocked;
    if (callback == null || profileId == null || profileId.isEmpty) return;
    scheduleMicrotask(() {
      try {
        callback(profileId);
      } catch (_) {
        // 圖鑑記錄失敗不阻斷練習。
      }
    });
  }

  /// hint 扣費 idempotency（比照 opener requestId 生命週期）：發起時若為 null
  /// 才鑄新 id；失敗（timeout/5xx/網路）沿用同 id 供重試，成功或 4xx 明確拒絕
  /// 才清空 rotate。記憶體 pending 帶指紋（sessionId＋aiCount），與持久化
  /// store 同語意：沿用前必核對指紋，對話推進（aiCount 變動）後自動作廢——
  /// 否則新回合沿用舊 id，server 會 replay 上一回合的舊 hint（牛頭不對馬嘴）。
  PracticePendingHint? _pendingHintRequest;
  _HintPrefetchFlight? _hintPrefetchFlight;
  bool _hintPrefetchAttemptedSinceFormalDispatch = false;
  bool _hintRequiresConversationAdvance = false;
  Object? _activeSendPipelineToken;

  /// 存檔裡這一場這一回合的在途 id。別的帳號存的當作沒有（連同裡面的引用狀態，#173 主審
  /// 第 1 輪 P1）：同一台手機換人登入，接回的可能是上一個帳號的場次。
  PracticePendingHint? _loadPendingHintSafely({
    required String sessionId,
    required int aiCount,
  }) {
    try {
      final owner = _ownerSafely();
      final stored = _pendingHintStore.loadFor(
        sessionId: sessionId,
        aiCount: aiCount,
        ownerId: owner,
      );
      if (stored == null || !stored.belongsTo(owner)) return null;
      return stored;
    } catch (_) {
      return null;
    }
  }

  Future<bool> _savePendingHintSafely(PracticePendingHint pending) async {
    try {
      await _pendingHintStore.save(pending);
      return true;
    } catch (_) {
      return false;
    }
  }

  /// 正式那一發的寫檔有沒有寫進去（#173 主審第 2 輪根因二）。寫入的 Future 丟錯，但讀回來正是這一次
  /// 寫的（同一個憑證）也算寫進去了：Hive 可能已經把值寫好才在後面丟錯。寫進去的就一定送出。
  Future<bool> _savePendingHintConfirmed(PracticePendingHint pending) async {
    try {
      await _pendingHintStore.save(pending);
      return true;
    } catch (_) {
      try {
        final stored = _pendingHintStore.loadFor(
          sessionId: pending.sessionId,
          aiCount: pending.aiCount,
          ownerId: pending.ownerId,
        );
        return stored != null &&
            pending.writeToken != null &&
            stored.writeToken == pending.writeToken &&
            stored.requestId == pending.requestId;
      } catch (_) {
        return false;
      }
    }
  }

  /// 清掉 [pending] 那一次寫入：帶著它的憑證，只清得到自己寫的那一筆（之後別人又寫了同一個 id 的
  /// 不動）；沒有憑證的只給「結果已經存好」的情形用。
  Future<void> _clearPendingHintSafely(PracticePendingHint pending) async {
    try {
      await _pendingHintStore.clearFor(
        sessionId: pending.sessionId,
        aiCount: pending.aiCount,
        ownerId: pending.ownerId,
        requestId: pending.requestId,
        writeToken: pending.writeToken,
      );
    } catch (_) {
      // A stale row is harmless because every read validates its fingerprint.
    }
  }

  /// [quoteIdentity] 是這一發的引用狀態（[_HintQuote.identity]）；[formal] 是正式按提示
  /// （存檔後就不再是「只用在預先產生」）。
  PracticePendingHint _candidatePendingHint({
    required String sessionId,
    required int aiCount,
    required String? quoteIdentity,
    required bool formal,
  }) {
    bool matches(PracticePendingHint pending) =>
        pending.sessionId == sessionId && pending.aiCount == aiCount;
    bool alreadyDurable(PracticePendingHint pending) {
      final latest = _latestSuccessfulHint;
      return _latestSuccessfulHintIsDurable &&
          latest?.aiCount == aiCount &&
          (latest!.requestId == pending.requestId ||
              latest.result.replies.any(
                (reply) => reply.hintRequestId == pending.requestId,
              ));
    }

    // 引用狀態是請求身分的一部分（9b 留給 9c 的縫）：server 對同一個 requestId 一律重播
    // 存好的結果、不比對引用。只用在預先產生的 id 引用狀態對不上就換新的（預先產生的那一發
    // 沒被用就不扣）；正式送出過的 id 可能已經扣了，一律沿用，重播的那份對不上引用也接受。
    // 帳號也是請求身分的一部分（#173 主審第 1 輪 P1）：記憶體裡留著的可能是換人之前的。
    final owner = _ownerSafely();
    bool reusable(PracticePendingHint pending) =>
        matches(pending) &&
        pending.belongsTo(owner) &&
        !alreadyDurable(pending) &&
        (!pending.prefetchOnly || pending.quoteIdentity == quoteIdentity);

    final memoryPending = _pendingHintRequest;
    final storedPending = _loadPendingHintSafely(
      sessionId: sessionId,
      aiCount: aiCount,
    );
    final reused = memoryPending != null && reusable(memoryPending)
        ? memoryPending
        : storedPending != null && reusable(storedPending)
            ? storedPending
            : null;
    // 每一個候選都是一次新的寫入，帶新的憑證（#173 主審第 2 輪根因二）。
    final writeToken = const Uuid().v4();
    if (reused == null) {
      return PracticePendingHint(
        sessionId: sessionId,
        aiCount: aiCount,
        requestId: const Uuid().v4(),
        prefetchOnly: !formal,
        quoteIdentity: quoteIdentity,
        ownerRecorded: true,
        ownerId: owner,
        writeToken: writeToken,
      );
    }
    return PracticePendingHint(
      sessionId: sessionId,
      aiCount: aiCount,
      requestId: reused.requestId,
      prefetchOnly: reused.prefetchOnly && !formal,
      quoteIdentity: reused.quoteIdentity,
      ownerRecorded: true,
      ownerId: owner,
      writeToken: writeToken,
    );
  }

  /// 成功或 4xx 明確拒絕 → rotate：清記憶體＋清持久化 store。5xx/timeout
  /// **不**走這裡（兩者都保留，重試與重建後沿用）。dispose 也不清——在途 id
  /// 必須活過 autoDispose 重建，server 才能 replay 不雙扣。
  /// 只在完成的 [completedId] 仍是當前 pending id 時才清：過期舊回應完成時
  /// pending 可能已被較新的 hint 覆寫，不得把新 id 連帶清掉（會失去 replay 保護）。
  void _rotateHintRequestId(PracticePendingHint completed) {
    if (_pendingHintRequest?.sessionId == completed.sessionId &&
        _pendingHintRequest?.aiCount == completed.aiCount &&
        _pendingHintRequest?.requestId == completed.requestId) {
      _pendingHintRequest = null;
    }
    // Store 以帳號＋session＋turn 分槽。晚到 A 回應只會 identity-clear A，絕不
    // 清掉 B；同一槽也以 requestId＋寫入憑證 compare-and-delete：舊完成清不到
    // 新 id，也清不到別的控制器之後對同一個 id 的寫入（#173 主審第 2 輪根因二）。
    unawaited(_clearPendingHintSafely(completed));
  }

  /// 換場只清 controller RAM。舊場的 durable pending 必須保留，因為 server
  /// 可能已 claim；A → B → process kill → A 仍要用同一 id replay。
  void _clearPendingHintRequestId() {
    _pendingHintRequest = null;
    _hintPrefetchFlight = null;
    _hintPrefetchAttemptedSinceFormalDispatch = false;
    _hintRequiresConversationAdvance = false;
    // A lifecycle change may start a send in the new session while an old
    // provider/persistence Future is still unwinding. Identity-checked finally
    // blocks below keep that old operation from releasing the new owner.
    _activeSendPipelineToken = null;
    // Session switches clear only controller RAM. The encrypted per-session
    // context must survive A -> B -> A; explicit mode reset / Debrief success
    // are the two lifecycle points that remove the stored context.
    _appliedHintTurns.clear();
    _latestSuccessfulHint = null;
    _latestSuccessfulHintIsDurable = false;
  }

  /// 翻牌成功或 4xx 明確拒絕 → rotate。網路／5xx 不走這裡（保留供重試
  /// replay）。只在 store 現值仍是完成中的 id 才清：晚到的舊回應不得誤刪
  /// 較新 pending 的 replay 保護（同 hint 的防護）。
  void _rotateDrawRequestId(String completedId) {
    final stored = _pendingDrawStore.load();
    if (stored != null && stored.requestId == completedId) {
      unawaited(_pendingDrawStore.clear());
    }
  }

  /// hint 世代序號：送出新訊息／續玩／換一位／還原場次都 +1。在途 hint 回應
  /// 到達時序號不符＝過期（針對的 transcript 已翻頁）→ 丟棄不填 state。
  int _hintGeneration = 0;

  _HintPrefetchFlight? _prepareHintPrefetchFlight() {
    if (!state.canRequestHint) return null;
    // 私訊引用已經明說關了（例如送出等回覆的時候收到的）：預先產生的提示也不帶（#173 主審第 1 輪 P2）。
    _dropCircleQuotesIfOff();

    final previousFlight =
        _hintPrefetchFlight?.pending.sessionId == state.sessionId
            ? _hintPrefetchFlight
            : null;
    final previousAttempted = _hintPrefetchAttemptedSinceFormalDispatch;
    final quote = _hintQuoteFor(state);
    final pending = _candidatePendingHint(
      sessionId: state.sessionId,
      aiCount: state.aiReplyCount,
      quoteIdentity: quote.identity,
      formal: false,
    );
    final shouldPrefetch = !previousAttempted;
    final flight = _HintPrefetchFlight(
      pending: pending,
      payload: _HintPrefetchPayload(
        profile: _profileDto(),
        turns: _turnDtosForPrompt(state.messages),
        memorySummary: _memorySummaryForPrompt(state.messages),
        continuationPartnerState: _lastPartnerStateForPrompt(state.messages),
        roundIndex: state.roundIndex,
        visiblePracticeThreadId: state.visiblePracticeThreadId,
        practiceMode: state.learningMode,
        quote: quote,
      ),
      generation: _hintGeneration,
      shouldPrefetch: shouldPrefetch,
      dependency: previousFlight,
      previousAttempted: previousAttempted,
    );
    _hintPrefetchFlight = flight;
    if (shouldPrefetch) {
      _hintPrefetchAttemptedSinceFormalDispatch = true;
    }
    return flight;
  }

  void _launchHintPrefetchAfterPersist(_HintPrefetchFlight flight) {
    unawaited(_runHintPrefetchAfterPersist(flight));
  }

  Future<void> _runHintPrefetchAfterPersist(
    _HintPrefetchFlight flight,
  ) async {
    if (!flight.shouldPrefetch) {
      try {
        await flight.dependency?.outcome;
      } catch (_) {
        // A dependency is only a session-wide latch barrier. Its HTTP failure
        // still permits the formal request after the barrier completes.
      }
    }

    bool stillCurrent() =>
        mounted &&
        identical(_hintPrefetchFlight, flight) &&
        state.sessionId == flight.pending.sessionId &&
        state.aiReplyCount == flight.pending.aiCount &&
        _hintGeneration == flight.generation;
    if (!stillCurrent()) {
      _finishHintPrefetchFlight(
        flight,
        _HintPrefetchFlightOutcome.readyAfterPrefetchFailure,
      );
      return;
    }

    // The candidate request id becomes controller/store truth only after the
    // matching session turn is durable. Persist failure therefore needs no
    // asynchronous pending-store rollback and cannot overwrite a newer flight.
    _pendingHintRequest = flight.pending;
    await _savePendingHintSafely(flight.pending);
    if (!stillCurrent()) {
      _finishHintPrefetchFlight(
        flight,
        _HintPrefetchFlightOutcome.readyAfterPrefetchFailure,
      );
      return;
    }

    if (!flight.shouldPrefetch) {
      _finishHintPrefetchFlight(
        flight,
        _HintPrefetchFlightOutcome.readyAfterPrefetchFailure,
      );
      return;
    }

    var outcome = _HintPrefetchFlightOutcome.readyAfterAck;
    var attempts = 0;
    while (true) {
      attempts++;
      try {
        final payload = flight.payload;
        await _api
            .prefetchHint(
              sessionId: flight.pending.sessionId,
              requestId: flight.pending.requestId,
              profile: payload.profile,
              turns: payload.turns,
              expectedAiCount: flight.pending.aiCount,
              memorySummary: payload.memorySummary,
              continuationPartnerState: payload.continuationPartnerState,
              roundIndex: payload.roundIndex,
              visiblePracticeThreadId: payload.visiblePracticeThreadId,
              practiceMode: payload.practiceMode,
              quotedMomentRef: payload.quote.ref,
              quotedMomentFresh: payload.quote.fresh,
            )
            .timeout(_hintRequestTimeout);
        outcome = _HintPrefetchFlightOutcome.readyAfterAck;
        break;
      } catch (error) {
        outcome = _HintPrefetchFlightOutcome.readyAfterPrefetchFailure;
        // 暫時性失敗延遲後用同一 requestId 重試**恰一次**。server 失敗已
        // 釋放 latch，同 id 重 claim 冪等；重試絕不與首發並發（本 loop 全
        // 程序列）。正式點擊已表態或 flight 已翻頁 → 不重試。
        final wantRetry = attempts == 1 &&
            _isRetryableHintPrefetchFailure(error) &&
            !flight.formalIntentRequested &&
            stillCurrent();
        if (!wantRetry) break;
        final delayElapsed = await _waitHintPrefetchRetryDelay(flight);
        if (!delayElapsed || flight.formalIntentRequested || !stillCurrent()) {
          break;
        }
      }
    }
    _finishHintPrefetchFlight(flight, outcome);
  }

  /// 在途的重試延遲 timer／waiter。controller dispose 必須立即收掉
  /// （鐵則：零孤兒 timer，widget 測試 teardown 不得有 pending timer）。
  final Set<Timer> _hintPrefetchRetryTimers = {};
  final Set<Completer<bool>> _hintPrefetchRetryWaiters = {};

  @override
  void dispose() {
    for (final timer in _hintPrefetchRetryTimers) {
      timer.cancel();
    }
    _hintPrefetchRetryTimers.clear();
    for (final waiter in _hintPrefetchRetryWaiters.toList()) {
      if (!waiter.isCompleted) waiter.complete(false);
    }
    _hintPrefetchRetryWaiters.clear();
    super.dispose();
  }

  /// 重試延遲可被正式點擊訊號或 dispose 提前中止；timer 必定 cancel，
  /// 絕不留孤兒 timer。回傳 true＝延遲期滿可續行重試；false＝放棄重試。
  Future<bool> _waitHintPrefetchRetryDelay(_HintPrefetchFlight flight) async {
    final waiter = Completer<bool>();
    final timer = Timer(_hintPrefetchRetryDelay, () {
      if (!waiter.isCompleted) waiter.complete(true);
    });
    _hintPrefetchRetryTimers.add(timer);
    _hintPrefetchRetryWaiters.add(waiter);
    unawaited(flight.formalIntent.then((_) {
      if (!waiter.isCompleted) waiter.complete(false);
    }));
    final elapsed = await waiter.future;
    timer.cancel();
    _hintPrefetchRetryTimers.remove(timer);
    _hintPrefetchRetryWaiters.remove(waiter);
    return elapsed;
  }

  /// Prefetch 失敗分類。可重試＝暫時性：timeout、傳輸層網路例外、server 標
  /// retryable 的 503 body（映射為下列兩個訊息）。終止＝明確拒絕：429／402／
  /// 403／409（含 prefetch disabled、stale）等 typed 例外——重試只會再吃一次
  /// 相同拒絕，且部分（quota）有計費語意。
  static bool _isRetryableHintPrefetchFailure(Object error) {
    if (error is TimeoutException) return true;
    if (error is PracticeGenerationFailedException) {
      return error.message == 'practice_hint_prefetch_failed' ||
          error.message == 'practice_hint_generation_retryable';
    }
    if (error is PracticeApiException ||
        error is PracticeQuotaExceededException ||
        error is PracticeHintLimitException ||
        error is PracticeUpgradeRequiredException ||
        error is PracticeSessionCompleteException ||
        error is PracticeModeLockedException ||
        error is PracticeDrawUpgradeRequiredException ||
        error is ArgumentError) {
      return false;
    }
    // 其餘未型別化例外（SocketException／ClientException…）視為傳輸層
    // 網路錯誤 → 可重試。
    return true;
  }

  void _finishHintPrefetchFlight(
    _HintPrefetchFlight flight,
    _HintPrefetchFlightOutcome outcome,
  ) {
    if (identical(_hintPrefetchFlight, flight)) {
      _hintPrefetchFlight = null;
    }
    if (!flight.completer.isCompleted) {
      flight.completer.complete(outcome);
    }
  }

  void _markHintPrefetchPersistFailed(
    _HintPrefetchFlight flight,
  ) {
    if (identical(_hintPrefetchFlight, flight)) {
      _hintPrefetchAttemptedSinceFormalDispatch = flight.previousAttempted;
      final dependency = flight.dependency;
      _hintPrefetchFlight =
          dependency != null && !dependency.completer.isCompleted
              ? dependency
              : null;
    }
    if (!flight.completer.isCompleted) {
      flight.completer.complete(_HintPrefetchFlightOutcome.persistFailed);
    }
  }

  bool _hintIntentStillValid({
    required String sessionId,
    required int aiCount,
    required int generation,
  }) =>
      mounted &&
      state.sessionId == sessionId &&
      state.aiReplyCount == aiCount &&
      _hintGeneration == generation &&
      state.copyWith(isHintLoading: false).canRequestHint;

  void _releaseHintLoadingForIntent({
    required String sessionId,
    required int generation,
  }) {
    if (mounted &&
        state.sessionId == sessionId &&
        _hintGeneration == generation &&
        state.isHintLoading) {
      state = state.copyWith(isHintLoading: false);
    }
  }

  /// debrief 世代序號：換場／續玩／換一位時遞增。晚到的舊場結果（成功或
  /// 失敗）不得改寫目前場次、持久化到錯的 session，或確認錯的 requestId。
  int _debriefGeneration = 0;

  /// 過期 hint 回應統一丟棄點：已扣額度認列不回滾（server 事實），只是 UI 不
  /// 顯示誤導內容。過期 intent 絕不能碰目前場次的 loading：新場可能已有另一
  /// 個 formal Hint 在途。
  bool _dropStaleHint(int generation) {
    if (!mounted) return true;
    if (generation == _hintGeneration) return false;
    return true;
  }

  bool _isStaleDebrief(int generation, String sessionId) =>
      !mounted ||
      generation != _debriefGeneration ||
      state.sessionId != sessionId;

  /// 測試用：對外讀取目前狀態。
  @visibleForTesting
  PracticeChatState get currentState => state;

  /// 取回未過期的 draft；無／過期回 null。過期＝now 已到或超過 draft 的 nextResetAt
  /// （該草稿屬上一個重置視窗）。
  static PracticeDrawDraft? _validDraft(
    PracticeDrawDraftStore store,
    DateTime now,
  ) {
    final d = store.load();
    if (d == null) return null;
    if (!now.isBefore(d.nextResetAt)) return null; // now >= nextResetAt → 過期
    return d;
  }

  /// 跟 [profileId] 送出過第一則、還沒收到她回覆的場次，最近送出的在前面（#269 第 1 項）。手機上已經有紀錄的那一場
  /// 收到過回覆，不算。
  ///
  /// 翻牌草稿記著的那一場也不算，照原本的開新的一場（會多扣）：回覆存好、草稿還沒清掉 App 就被關掉的話，重開會用那個
  /// 編號接回空白的一場，沿用它聊完的對話就會被蓋掉（#272）。
  Iterable<PracticePendingFirstSend> _unansweredFirstSendsTo(
    String profileId,
  ) =>
      _pendingFirstSendStore.load().where((pending) =>
          pending.profileId == profileId &&
          pending.sessionId != _draftStore.load()?.sessionId &&
          _repo.getById(pending.sessionId) == null);

  /// 同 [_unansweredFirstSendsTo]，只看新開的那一場，不看續聊的。
  PracticePendingFirstSend? _unansweredFreshSendTo(String profileId) =>
      _unansweredFirstSendsTo(profileId)
          .where((pending) => !pending.isContinuation)
          .firstOrNull;

  /// 她的第一則正在等回覆，這一場還沒存進手機。再點進來要留在這一場等，重開會丟掉正要回來的那則（同
  /// [resumeSession] 點到同一場）。
  bool _awaitingFirstReplyFrom(String profileId) =>
      state.isSending &&
      _unansweredFirstSendsTo(profileId)
          .any((pending) => pending.sessionId == state.sessionId);

  /// 跟 [girl] 開新的一場要用的編號與設定。上次跟她開的那一場，第一則還沒收到回覆，就沿用那一場的：伺服器照編號扣
  /// 額度，再送不會多扣（#269 第 1 項）；設定在送出時就定案了，不看帳號進度。沒有才用新的編號，設定照
  /// [_openingSetup]，null＝帳號進度還不知道。
  ({String sessionId, PracticeConversationSetup? setup}) _openingWith(
    PracticeGirlProfile girl,
    PracticeChatState prior,
  ) {
    final unanswered = _unansweredFreshSendTo(girl.profileId);
    return unanswered == null
        ? (
            sessionId: const Uuid().v4(),
            setup: _openingSetup(girl, prior, _guideAccount()),
          )
        : (sessionId: unanswered.sessionId, setup: unanswered.setup);
  }

  /// 續聊同一位的第一則還沒收到回覆：那一輪接著的上一輪。null＝沒有這種情況，或上一輪已經不在手機上、接不回來。
  PracticeSession? _roundBeforeUnansweredContinuation(String profileId) {
    final threadId =
        _unansweredFirstSendsTo(profileId).firstOrNull?.visiblePracticeThreadId;
    return _repo
        .recentSessions()
        .where((session) =>
            PracticeSessionRepository.threadKeyOf(session) == threadId)
        .firstOrNull;
  }

  /// 回到沒收到回覆的那一輪續聊：接回上一輪再續聊一次，編號沿用那一場的。接不回來回 false。付費才能續聊，免費不要
  /// 呼叫；方案剛到期、手機還不知道的，伺服器會擋下，之後就不再沿用。
  bool _resumeUnansweredContinuation(String profileId) {
    final lastRound = _roundBeforeUnansweredContinuation(profileId);
    if (lastRound == null) return false;
    resumeSession(lastRound);
    continueWithSamePartner(isPaid: true);
    return true;
  }

  /// 進場初始 state：
  ///   1. 有未拆解 session → 還原該場（revealed）。
  ///   2. 否則有有效 draft → 還原同一位（revealed），不重抽。
  ///   3. 否則 → locked（不顯示任何對象，等使用者翻牌）。
  static PracticeChatState _initialState({
    required PracticeSession? initialSession,
    required PracticeDrawDraft? draft,
    required String? sessionId,
    required DateTime createdAt,
  }) {
    if (initialSession != null) return _stateFromSession(initialSession);
    if (draft != null) {
      final fromDraft = _stateFromDraft(draft);
      if (fromDraft != null) return fromDraft;
    }
    return _lockedState(sessionId: sessionId, createdAt: createdAt);
  }

  static PracticeChatState _lockedState({
    required String? sessionId,
    required DateTime createdAt,
  }) {
    final id = sessionId ?? const Uuid().v4();
    return PracticeChatState(
      sessionId: id,
      createdAt: createdAt,
      girl: null,
      personaId: '',
      personaLabel: '',
      difficulty: 'normal',
      difficultyLabel: practiceDifficultyLabel('normal'),
      drawStatus: PracticeDrawStatus.locked,
      visiblePracticeThreadId: id,
    );
  }

  /// 從 draft 還原「翻好但還沒開聊」的 revealed 狀態；profileId 無法解析回 null。
  static PracticeChatState? _stateFromDraft(PracticeDrawDraft draft) {
    final girl = girlProfileById(draft.profileId);
    if (girl == null) return null;
    final learningMode = _modeAllowedForGirl(draft.learningMode, girl);
    return PracticeChatState(
      sessionId: draft.sessionId,
      createdAt: draft.createdAt,
      girl: girl,
      personaId: draft.personaId,
      personaLabel: practicePersonaLabel(draft.personaId),
      difficulty: draft.difficulty,
      difficultyLabel: practiceDifficultyLabel(draft.difficulty),
      difficultyPreference: draft.difficultyPreference,
      drawStatus: PracticeDrawStatus.revealed,
      roundIndex: draft.roundIndex,
      visiblePracticeThreadId: draft.visiblePracticeThreadId,
      drawFreeAllowance: draft.freeAllowance,
      drawFreeUsed: draft.freeUsed,
      drawFreeRemaining: draft.freeRemaining,
      drawExtraCost: draft.extraCostMessages,
      drawExtraRemaining: draft.extraRemaining,
      drawNextResetAt: draft.nextResetAt.toIso8601String(),
      firstSetupLocked: draft.firstSetupLocked,
      threadCompletedTurns: 0,
      learningMode: learningMode,
      temperatureScore: learningMode.usesAssistedLearning
          ? draft.temperatureScore ??
              initialPracticeTemperatureScore(draft.difficulty)
          : null,
      familiarityScore: learningMode.usesAssistedLearning
          ? draft.familiarityScore ?? kInitialPracticeFamiliarityScore
          : null,
      relationshipStageLabel: learningMode.usesAssistedLearning
          ? draft.relationshipStageLabel ??
              kInitialPracticeRelationshipStageLabel
          : null,
      hintUsedCount: 0,
    );
  }

  static PracticeChatState _stateFromSession(PracticeSession session) {
    final gameBreakdown = PracticeGameBreakdown(
      phaseReached: session.debriefGamePhaseReached,
      missedVariable: session.debriefGameMissedVariable,
      failureState: session.debriefGameFailureState,
      nextFirstLine: session.debriefGameNextFirstLine,
      inviteDirection: session.debriefGameInviteDirection,
    );
    final debrief = session.hasRestorableDebrief
        ? PracticeDebrief(
            summary: session.debriefSummary ?? '',
            strengths: session.debriefStrengths,
            watchouts: session.debriefWatchouts,
            suggestedLine: session.debriefSuggestedLine ?? '',
            vibe: session.debriefVibe ?? '中性',
            dateChance: session.debriefDateChance,
            dateChanceReason: session.debriefDateChanceReason,
            nextInviteMove: session.debriefNextInviteMove,
            // Legacy builds could persist only part of the five-field Game
            // contract. Never resurrect those rows as a partial success card.
            gameBreakdown: gameBreakdown.isComplete ? gameBreakdown : null,
            qualitySchemaVersion: session.debriefQualitySchemaVersion,
          )
        : null;
    final hasRetiredDebrief =
        session.hasDebrief && !session.hasRestorableDebrief;
    // 對象身份：依 profileId 從 catalog 解析；舊場（無 profileId）兜底預設位。
    final girl =
        girlProfileById(session.profileId) ?? fallbackPracticeProfile().girl;
    final personaId = session.personaId ?? girl.personaId;
    final difficulty = session.difficulty ?? 'normal';
    final roundIndex = session.roundIndex ?? 1;
    final learningMode = _modeAllowedForGirl(
      PracticeLearningMode.fromWire(session.practiceMode),
      girl,
    );
    return PracticeChatState(
      sessionId: session.id,
      createdAt: session.createdAt,
      messages: session.messages,
      aiReplyCount: session.aiReplyCount,
      drawStatus: PracticeDrawStatus.revealed, // 既有場一定已有對象
      sessionComplete:
          session.hasDebrief || session.aiReplyCount >= kMaxPracticeAiReplies,
      ended: session.hasDebrief,
      debrief: debrief,
      hasRetiredDebrief: hasRetiredDebrief,
      debriefFailed: false,
      debriefRetryable: true,
      girl: girl,
      personaId: personaId,
      personaLabel: session.personaLabel ?? practicePersonaLabel(personaId),
      difficulty: difficulty,
      difficultyLabel:
          session.difficultyLabel ?? practiceDifficultyLabel(difficulty),
      difficultyPreference: PracticeDifficultyPreference.values
              .asNameMap()[session.difficultyPreferenceName] ??
          PracticeDifficultyPreference.normal,
      firstSetupLocked: session.firstSetupLocked,
      roundIndex: roundIndex,
      visiblePracticeThreadId: session.visiblePracticeThreadId ?? session.id,
      // 舊場沒記：第一輪就是這一場的回覆數；續聊過的算不出來，留著不知道。
      threadCompletedTurns: session.threadCompletedTurns ??
          (roundIndex == 1 ? session.aiReplyCount : null),
      learningMode: learningMode,
      temperatureScore: learningMode.usesAssistedLearning
          ? session.temperatureScore ??
              initialPracticeTemperatureScore(difficulty)
          : null,
      familiarityScore: learningMode.usesAssistedLearning
          ? session.familiarityScore ?? kInitialPracticeFamiliarityScore
          : null,
      relationshipStageLabel: learningMode.usesAssistedLearning
          ? session.relationshipStageLabel ??
              kInitialPracticeRelationshipStageLabel
          : null,
      hintUsedCount:
          learningMode.usesAssistedLearning ? session.hintUsedCount ?? 0 : 0,
    );
  }

  /// 按「完成」收尾：把當前場持久化標記為 closed，之後不再被接回。
  /// 拆解卡可能永遠產不出來（守門紅線／斷網），出口不能綁在拆解成功上。
  /// 已拆解場本來就不會被接回，不用重寫（回 true）。回 false＝寫入失敗，
  /// 呼叫端不得離開畫面，否則下次進練習室又被接回（R1 主審 P1）。
  Future<bool> closeCurrentSession() async {
    final existing = _repo.getById(state.sessionId);
    if (existing == null || !existing.isOpen) return true;
    try {
      await _repo.save(existing.copyWith(closed: true));
      return true;
    } catch (e) {
      debugPrint('closeCurrentSession save failed: $e');
      return false;
    }
  }

  /// 從「最近練習」續聊（#176 主審第 1 輪 P1-3）：畫面只給場次 id，這個控制器從自己的資料重新讀；讀不到（清掉了、
  /// 換了帳號、資料還沒整理好）或那一場已經收尾就不接，回 false。畫面手上那份場次物件可能是上一個帳號的，
  /// 不能直接交進來，交進來下一次存檔就把它寫回手機。
  bool resumeSessionById(String sessionId) {
    final session = _repo.getById(sessionId);
    if (session == null || !session.isOpen) return false;
    resumeSession(session);
    return true;
  }

  /// 「最近練習」刪掉一段對話：走這個控制器的資料（#176 主審第 1 輪 P1-3），控制器過期了就不刪。
  Future<void> deleteVisibleThread(String threadKey) =>
      _repo.deleteVisibleThread(threadKey);

  /// 直接交場次物件進來只給控制器自己（圖鑑點進來接回同一位）與測試用；畫面一律只交場次 id（[resumeSessionFromHistory]）。
  @visibleForTesting
  void resumeSession(PracticeSession session) {
    if (session.id == state.sessionId) return;
    _hintGeneration++; // 換場：在途 hint 全部作廢
    _debriefGeneration++; // 換場：在途 debrief 成功／失敗全部作廢
    _clearPendingHintRequestId(); // 換場只清 RAM；舊場 durable id 留供 replay
    state = _stateFromSession(session);
    _restoreAppliedHintTurnsForCurrentSession();
    _restoreQuoteMemoryForCurrentSession();
  }

  /// 聊天頁右上「最近練習」選了一場：這是一般入口（規格 9.2），還沒送出的引用就丟再接回。
  /// 點的是現在這場也一樣要丟：[resumeSession] 同一場不重建狀態（#173 主審第 1 輪 P2）。
  /// 畫面只給場次 id，接不接照 [resumeSessionById]（#176 主審第 1 輪 P1-3）。
  bool resumeSessionFromHistory(String sessionId) {
    dropUnsentQuote();
    return resumeSessionById(sessionId);
  }

  /// 圖鑑點已抽卡進對話：有未完成場次續玩、沒有就以該角色免費開新局。
  /// 不走 draw、不扣翻牌額度、不寫翻牌 draft／pending（都只由翻牌鏈路寫）。
  /// [isPaid]：付費的人續聊她的第一則還沒收到回覆，就回到那一輪；免費不能續聊，照舊開新的一場。
  void startSessionWithProfile(String profileId, {bool isPaid = false}) {
    dropUnsentQuote();
    _startSessionWithProfile(profileId, resumeOpen: true, isPaid: isPaid);
  }

  /// Free 按「重新開始」：一定開新的一場，不接回同一位沒收尾的舊場
  /// （拆解成功但本機沒存到時，舊場看起來還開著）。
  void startFreshSessionWithProfile(String profileId) {
    // 私訊引用已經明說關了：沒送出的引用不帶到新的一場（#173 主審第 1 輪 P2）。
    _dropCircleQuotesIfOff();
    final carried = state.pendingQuote;
    if (_startSessionWithProfile(profileId, resumeOpen: false)) {
      _carryPendingQuote(carried);
    }
  }

  // ── 生活圈私訊引用（規格 9.2，PR-9c）─────────────────────────────────────

  /// 從她的貼文按 ✈︎ 進聊天（9.2 第 1 點）。[quote] 是 [PracticeChatQuote.fromCirclePost]
  /// 擋過的她的貼文；跟 [profileId] 對不上就當作沒帶，照舊開。
  ///
  /// - 跟她還有沒聊完的一場：接回那場，引用掛在輸入框上方（[resumed]）；已聊滿或被她封鎖
  ///   時引用先停著（輸入框鎖住、不顯示），畫面跳小視窗（[resumedEnded]）。
  /// - 上一場已聊完（看過拆解）、付費：接著上一段，新的一輪、她記得（[continued]）。上一場是被她
  ///   封鎖收尾的不接（#173 主審第 1 輪 P2）：接著那一段，最後一句還是「已封鎖」，畫面會鎖住。
  /// - 其他（沒跟她聊過、免費用戶上一段已聊完、上一場被她封鎖）：開新的一場（[fresh]），
  ///   資料卡寫她不記得上次。免費用戶的舊行為不變：
  ///   伺服器擋免費用戶接續（`decideContinuationGate`），要改得另開一張伺服器的 PR，等 Eric 決定。
  ///
  /// [entryOwner] 是帶引用進來的那一頁：那一頁離開時（[leaveCircleQuote]）丟掉還沒送出的引用。
  PracticeCircleQuoteOpen openFromCircleQuote({
    required String profileId,
    required PracticeChatQuote quote,
    required bool isPaid,
    Object? entryOwner,
  }) {
    if (girlProfileById(profileId) == null) {
      return PracticeCircleQuoteOpen.unavailable;
    }
    if (_circleDmQuoteOff()) {
      // 最新收到的讀取明說私訊引用關了：跟沒帶那則一樣，照一般進來（#173 主審第 1 輪 P2）。
      startSessionWithProfile(profileId, isPaid: isPaid);
      return PracticeCircleQuoteOpen.ordinary;
    }
    // 換了入口：上一個入口沒送出的引用不留（接回同一場時 [resumeSession] 不重建狀態，
    // 不清的話會掛著上一則、或把這則當成回過的擋掉）。
    dropUnsentQuote();
    _quoteEntryOwner = entryOwner;
    final usableQuote = quote.profileId == profileId ? quote : null;
    if (_awaitingFirstReplyFrom(profileId)) {
      _attachPendingQuote(usableQuote);
      return PracticeCircleQuoteOpen.resumed;
    }
    final (:open, :latest) = _sessionsWith(profileId);
    if (open != null) {
      resumeSession(open);
      // 已聊滿或被封鎖時輸入框鎖住、引用列不顯示，引用先停在這場：看完拆解後續聊同一位或
      // 重新開始，引用列跟著帶過去（他本來就是要回這則）。被她封鎖的那場沒有續聊同一位。
      _attachPendingQuote(usableQuote);
      if (state.sessionComplete || state.partnerBlocked || state.ended) {
        return PracticeCircleQuoteOpen.resumedEnded;
      }
      return PracticeCircleQuoteOpen.resumed;
    }
    // 上一場被她封鎖就不接（#173 主審第 1 輪 P2）。這道先擋要留著：continueWithSamePartner 遇到
    // 封鎖什麼都不做，但這裡已經 resumeSession 了，少了它會停在被封鎖、看過拆解的那一場，
    // 還回 continued、掛著看不到的引用。
    //
    // 第一則送出過、還沒收到回覆的那一場優先（#269 第 1 項）：是續聊就回那一輪；是新的一場就走下面的 fresh 回去，
    // 不另外接上一段。
    if (isPaid && _resumeUnansweredContinuation(profileId)) {
      _attachPendingQuote(usableQuote);
      return PracticeCircleQuoteOpen.continued;
    }
    if (isPaid &&
        latest != null &&
        _canContinueFrom(latest) &&
        _unansweredFreshSendTo(profileId) == null) {
      resumeSession(latest);
      continueWithSamePartner(isPaid: true);
      _attachPendingQuote(usableQuote);
      return PracticeCircleQuoteOpen.continued;
    }
    if (!_startSessionWithProfile(profileId, resumeOpen: false)) {
      return PracticeCircleQuoteOpen.unavailable;
    }
    state = state.copyWith(
      pendingQuote: usableQuote,
      quoteStartsNewSegment: latest != null,
    );
    return PracticeCircleQuoteOpen.fresh;
  }

  /// 跟她還開著的那一場（可能不是最新的），和最近聊過的一場。沒送出過任何一則的空場都不算：不能續玩，
  /// 資料卡也不寫「她不記得上次」。已拆解或已按「完成」收尾的不算還開著（比照 [_latestOpenPracticeSession]），
  /// 否則 Free 會卡在拆解態的付費續聊 gate。
  ({PracticeSession? open, PracticeSession? latest}) _sessionsWith(
    String profileId,
  ) {
    PracticeSession? latest;
    for (final session in _repo.recentSessions()) {
      // recentSessions 新到舊。
      if (session.profileId != profileId || session.messages.isEmpty) continue;
      latest ??= session;
      if (session.isOpen) return (open: session, latest: latest);
    }
    return (open: null, latest: latest);
  }

  /// 付費用戶從她的貼文進來能不能接著這一場：看過拆解、而且不是被她封鎖收尾的。
  static bool _canContinueFrom(PracticeSession session) =>
      session.hasDebrief && !_sessionEndedBlocked(session);

  /// 這樣進聊天會不會開一段新的對話；接回或續聊原本那一段是 false。開新的一段之前要先備好帳號進度
  /// （[PracticeGuideNotifier.prepareNewConversation]），接回的不用等。判斷跟 [startSessionWithProfile]
  /// 與 [openFromCircleQuote] 同一份。
  bool entryStartsNewConversation({
    required String profileId,
    required bool fromCircleQuote,
    required bool isPaid,
  }) {
    final (:open, :latest) = _sessionsWith(profileId);
    if (open != null ||
        _awaitingFirstReplyFrom(profileId) ||
        _unansweredFreshSendTo(profileId) != null ||
        (isPaid && _roundBeforeUnansweredContinuation(profileId) != null)) {
      return false;
    }
    return !(fromCircleQuote &&
        !_circleDmQuoteOff() &&
        isPaid &&
        latest != null &&
        _canContinueFrom(latest));
  }

  /// 這一場最後是她的「已封鎖」（跟 [PracticeChatState.partnerBlocked] 從訊息推回來的一樣）。
  static bool _sessionEndedBlocked(PracticeSession session) {
    final messages = session.messages;
    return messages.isNotEmpty &&
        messages.last.role == 'ai' &&
        messages.last.text.trim() == kPracticeBlockedReplyText;
  }

  /// 小視窗的「開新的一場回這則」：接回的那場已聊滿或被封鎖時，開新的一場、她不記得上次。
  void startFreshFromCircleQuote(PracticeChatQuote quote) {
    if (!_startSessionWithProfile(quote.profileId, resumeOpen: false)) return;
    state = state.copyWith(pendingQuote: quote, quoteStartsNewSegment: true);
  }

  /// 引用列的 ✕：沒送就丟。送出或提示產生中不動（那一發的引用狀態已經定了）。
  void cancelPendingQuote() {
    if (state.pendingQuote == null || state.isSending || state.isHintLoading) {
      return;
    }
    state = state.copyWith(pendingQuote: null);
  }

  /// 帶引用進來的那一頁（[openFromCircleQuote] 的 entryOwner）；一般進來時是 null。
  Object? _quoteEntryOwner;

  /// 換過幾次入口（一般進來、從她的貼文按 ✈︎、帶引用的那一頁離開）。送出失敗還原時，入口換過
  /// 就不把送出前的引用列放回去：那是上一個入口的（9.2「沒送就丟」）。
  int _quoteEntryGeneration = 0;

  /// 一般進來（不是從她的貼文按 ✈︎）：還沒送出的引用就丟，資料卡也照舊（9.2「沒送就丟」、
  /// 「一般進來的照舊」）。聊天的 controller 不一定會在離開聊天時收掉（例如圖鑑頁一直看著它），
  /// 接回同一場時 [resumeSession] 也不重建狀態，所以要在入口自己清。
  void dropUnsentQuote() {
    _quoteEntryOwner = null;
    _quoteEntryGeneration++;
    // 私訊引用已經明說關了：回過的那則與引用卡也一起拿掉（#173 主審第 1 輪 P2）。
    _dropCircleQuotesIfOff();
    if (state.pendingQuote == null && !state.quoteStartsNewSegment) return;
    state = state.copyWith(pendingQuote: null, quoteStartsNewSegment: false);
  }

  /// 帶引用進來的那一頁離開了：還沒送出的引用就丟。之後別的入口已經接手（[entryOwner]
  /// 對不上）就不動。送出中離開也算換了入口：送出失敗時不再把引用列放回去。
  void leaveCircleQuote(Object entryOwner) {
    if (!mounted || !identical(_quoteEntryOwner, entryOwner)) return;
    _quoteEntryOwner = null;
    _quoteEntryGeneration++;
    if (state.pendingQuote == null && !state.quoteStartsNewSegment) return;
    state = state.copyWith(pendingQuote: null, quoteStartsNewSegment: false);
  }

  /// 正式按提示的那一頁（[requestHint] 的 `page`）：那一頁離開時（[leaveChatPage]）認得出來。
  Object? _hintRequestPage;

  /// 按提示的那一頁離開過幾次（[leaveChatPage]）。
  int _hintPageLeaves = 0;

  /// 聊天頁離開了（#173 主審第 3 輪 P1）。圖鑑一直看著這個控制器，離開聊天它也不會收掉，所以要自己
  /// 記：這一頁按的、還在路上的提示，帶著引用的那一發回來不再顯示、不存成可還原的，在途 id 留著（記憶體
  /// 與手機都留），回到同一場同一輪再按沿用這個 id，伺服器重播、不另扣。已經顯示過的提示照舊。沒帶引用
  /// 的照 main：控制器收掉時晚到的那一份也是存成可還原、接回時出現。
  void leaveChatPage(Object page) {
    if (!identical(_hintRequestPage, page)) return;
    _hintRequestPage = null;
    _hintPageLeaves++;
  }

  /// 同一場同一則不重複出卡（9.2 第 6 點）：這一場已經回過這則就不再掛引用列。
  void _attachPendingQuote(PracticeChatQuote? quote) {
    if (quote == null || quote.profileId != state.girl?.profileId) return;
    if (state.sentQuoteRef == quote.postKey) return;
    // 付費續聊帶過來的上一段的卡不算：新的一段要重新回。
    final roundStart = state.quoteRoundStart;
    final repliedInThisSegment = state.quoteCards.entries.any((card) =>
        card.key >= roundStart && card.value.postKey == quote.postKey);
    if (repliedInThisSegment) {
      // 這一段回過這則、卡還在：不重複出卡，但這次點的是它，之後每一則改帶這則（不帶 fresh）。
      // 依序回過 A、B 再點 A，送出去的是 A（#173 主審第 1 輪 P2）。
      state = state.copyWith(sentQuoteRef: quote.postKey);
      try {
        _quoteMemorySafely()?.record(
          state.sessionId,
          sentRef: quote.postKey,
          cards: state.quoteCards,
          roundStart: roundStart,
        );
      } catch (_) {
        // 記不住只少了離開再回來的那一段。
      }
      return;
    }
    state = state.copyWith(pendingQuote: quote);
  }

  /// 引用列還沒送出就重新開始或續聊同一位：同一位她就帶到新的一場（他本來就是要回這則）。
  void _carryPendingQuote(PracticeChatQuote? quote) {
    if (quote == null || quote.profileId != state.girl?.profileId) return;
    state = state.copyWith(pendingQuote: quote);
  }

  /// 同一場離開再回來：還原回過的那則與引用卡。只還原還對得上的位置（那一則還在、是他自己
  /// 的訊息、是這位她）；一張都對不上就整份不用。
  void _restoreQuoteMemoryForCurrentSession() {
    // 私訊引用已經明說關了：不還原（#173 主審第 1 輪 P2）。
    if (_circleDmQuoteOff()) return;
    final PracticeChatQuoteMemoryEntry? entry;
    try {
      entry = _quoteMemory().entryFor(state.sessionId);
    } catch (_) {
      return;
    }
    if (entry == null) return;
    final messages = state.messages;
    final girlId = state.girl?.profileId;
    final cards = <int, PracticeChatQuote>{
      for (final card in entry.cards.entries)
        if (card.key >= 0 &&
            card.key < messages.length &&
            messages[card.key].role == 'user' &&
            card.value.profileId == girlId)
          card.key: card.value,
    };
    if (cards.isEmpty) return;
    state = state.copyWith(
      sentQuoteRef: entry.sentRef,
      quoteCards: cards,
      quoteRoundStart: entry.roundStart <= messages.length
          ? entry.roundStart
          : messages.length,
    );
  }

  /// 提示請求帶的引用：引用列還掛著時是回貼文的那則（fresh），回過之後是回過的那則。
  static _HintQuote _hintQuoteFor(PracticeChatState s) {
    final pending = s.pendingQuote;
    if (pending != null && pending.profileId == s.girl?.profileId) {
      return _HintQuote(ref: pending.postKey, fresh: true);
    }
    final sent = s.sentQuoteRef;
    return sent == null ? _HintQuote.none : _HintQuote(ref: sent);
  }

  /// 回 false＝沒有開成，state 沒動。
  bool _startSessionWithProfile(
    String profileId, {
    required bool resumeOpen,
    bool isPaid = false,
  }) {
    if (resumeOpen && _awaitingFirstReplyFrom(profileId)) return true;
    final open = resumeOpen ? _sessionsWith(profileId).open : null;
    if (open != null) {
      resumeSession(open);
      return true;
    }
    final girl = girlProfileById(profileId);
    if (girl == null) return false; // catalog 解析不到
    if (resumeOpen && isPaid && _resumeUnansweredContinuation(profileId)) {
      return true;
    }
    final prior = state;
    final (:sessionId, :setup) = _openingWith(girl, prior);
    if (setup == null) return false; // 帳號進度還不知道（畫面停在準備中）
    _hintGeneration++; // 換場：在途 hint 全部作廢
    _debriefGeneration++; // 換場：在途 debrief 成功／失敗全部作廢
    _clearPendingHintRequestId(); // 換場只清 RAM；舊場 durable id 留供 replay
    // 非翻牌：額度快照沿用 prior（server 才是真實來源，這裡不造新值）。
    state = _newConversation(
      sessionId: sessionId,
      girl: girl,
      setup: setup,
      quota: prior,
    );
    _settleWhenAnswered();
    return true;
  }

  /// 開新的一段要用的設定：帳號還沒成功聊過就鎖成首局的一般＋新手；解鎖後照上次主動選的；沒有首局引導、
  /// 或舊戶沒主動選過時沿用 [prior]。null＝帳號進度還不知道。
  PracticeConversationSetup? _openingSetup(
    PracticeGirlProfile girl,
    PracticeChatState prior,
    PracticeGuideAccount account,
  ) =>
      decidePracticeOpening(
        intent: PracticeOpenIntent.fresh,
        account: account,
        current: _setupOf(prior),
        gameAllowed: girl.rarity == PracticeGirlRarity.sr,
        resolveDifficulty: _resolveDifficulty,
      );

  static PracticeConversationSetup _setupOf(PracticeChatState s) =>
      PracticeConversationSetup(
        firstSetupLocked: s.firstSetupLocked,
        difficultyPreference: s.difficultyPreference,
        // 難度沿用目前已解析值（未解析時回偏好預設）。
        difficulty: s.difficulty.isNotEmpty
            ? s.difficulty
            : practiceDifficultyId(s.difficultyPreference),
        learningMode: s.learningMode,
        completedTurns: s.threadCompletedTurns,
      );

  /// 開局時把難度偏好變成這一段實際的難度；`random` 在這裡抽，之後不重抽。
  String _resolveDifficulty(PracticeDifficultyPreference preference) =>
      fallbackPracticeProfile()
          .withDifficulty(preference, random: _random)
          .difficulty;

  /// 全新的一段。難度、模式與溫度計起點在第一個狀態就到位，不先用預設值再改。
  static PracticeChatState _newConversation({
    required String sessionId,
    required PracticeGirlProfile girl,
    required PracticeConversationSetup setup,
    required PracticeChatState quota,
  }) {
    return _withSetup(
      PracticeChatState(
        sessionId: sessionId,
        createdAt: DateTime.now(),
        girl: girl,
        personaId: girl.personaId,
        personaLabel: practicePersonaLabel(girl.personaId),
        difficulty: setup.difficulty,
        difficultyLabel: practiceDifficultyLabel(setup.difficulty),
        drawStatus: PracticeDrawStatus.revealed,
        roundIndex: 1,
        visiblePracticeThreadId: sessionId,
        drawFreeAllowance: quota.drawFreeAllowance,
        drawFreeUsed: quota.drawFreeUsed,
        drawFreeRemaining: quota.drawFreeRemaining,
        drawExtraCost: quota.drawExtraCost,
        drawExtraRemaining: quota.drawExtraRemaining,
        drawNextResetAt: quota.drawNextResetAt,
      ),
      setup,
    );
  }

  /// 把開局設定套到還沒開聊的一段，溫度計回到這個設定的起點。
  static PracticeChatState _withSetup(
    PracticeChatState s,
    PracticeConversationSetup setup,
  ) {
    final assisted = setup.learningMode.usesAssistedLearning;
    return s.copyWith(
      firstSetupLocked: setup.firstSetupLocked,
      threadCompletedTurns: setup.completedTurns,
      difficultyPreference: setup.difficultyPreference,
      difficulty: setup.difficulty,
      difficultyLabel: practiceDifficultyLabel(setup.difficulty),
      learningMode: setup.learningMode,
      temperatureScore:
          assisted ? initialPracticeTemperatureScore(setup.difficulty) : null,
      temperatureBand: null, // 尚無 server band，UI 走 score 鏡像
      familiarityScore: assisted ? kInitialPracticeFamiliarityScore : null,
      relationshipStageLabel:
          assisted ? kInitialPracticeRelationshipStageLabel : null,
      lastTemperatureDelta: null,
      temperatureReason: null,
    );
  }

  /// 照手上的進度開好、替它問的答案還沒回來的那一段（場次）。答案到了（或沒問到）、送出過第一則，就不再等。
  String? _awaitingAnswer;

  /// 剛開好的這一段，帳號進度如果正在問，答案到了再定一次。沿用送出過第一則的那一場不用：設定在送出時就定案了。
  void _settleWhenAnswered() {
    if (_unansweredFreshSendTo(state.girl!.profileId)?.sessionId ==
        state.sessionId) {
      return;
    }
    _tellGuide((guide) {
      final asking = guide.asking;
      if (asking == null) return;
      _awaitingAnswer = state.sessionId;
      unawaited(asking.whenComplete(() {
        settleOpening();
        _awaitingAnswer = null;
      }));
    });
  }

  /// 帳號進度晚一步才知道時（開局不等它，或接回舊版留下的草稿）：還沒開聊、也沒判定過的這一段，帳號確定還沒成功過
  /// 就補成首局；鎖著的，伺服器把首局引導關掉、或替它問的答案說別台已經解鎖（[_awaitingAnswer]），就解開。
  /// 其他判定過的、有訊息的都不動。
  void settleOpening() {
    if (!mounted || !state.isBeforeFirstMessage) return;
    final current = _setupOf(state);
    final setup = decidePracticeOpening(
      intent: _awaitingAnswer == state.sessionId
          ? PracticeOpenIntent.answered
          : PracticeOpenIntent.restore,
      account: _guideAccount(),
      current: current,
      gameAllowed: state.canUseGameMode,
      resolveDifficulty: _resolveDifficulty,
    );
    if (setup == null || identical(setup, current)) return;
    state = _withSetup(state, setup);
    unawaited(_updateOwnDraft());
  }

  /// 存著的翻牌草稿就是這一段才更新：點開的是別張卡時，那張還沒聊的牌不能被蓋掉。寫不進去也不擋開局與送出。
  Future<void> _updateOwnDraft() async {
    try {
      final draft = _draftStore.load();
      if (draft == null || draft.sessionId != state.sessionId) return;
      await _saveDraftFromState(draft.nextResetAt.toIso8601String());
    } catch (error) {
      debugPrint('Practice draft update failed: ${error.runtimeType}');
    }
  }

  /// 每日翻牌：呼叫 server 抽一位新對象並原子扣費。換一位（已 revealed 再抽）會帶上
  /// 目前這位以排除自己。成功 → 進 revealed、開全新一場（roundIndex 1）、存 draft。
  /// 任何失敗都**不**污染目前 profile／transcript（保留原狀態），只設對應旗標／訊息。
  /// [srTicket]＝SR 限定翻牌券抽（訂閱一次性權益）：保底 SR、不佔每日免費
  /// 額度、不扣一般 quota；額度欄位不從 response 更新（券路徑回的是佔位值）。
  /// 額度欄位的世代計數。兩處遞增：(1) 每次 draw「嘗試」起手——client 端
  /// timeout／失敗時 server 可能已入帳，抽前拍的 status 快照一律作廢，不得
  /// 倒寫（Codex 雙審 blocking 2）；(2) 每次補水自己起手——並行補水只有最後
  /// 一發落地，舊發不互蓋。
  int _drawQuotaEpoch = 0;

  /// 翻牌 402（Free 沒有免費翻牌、不能加抽）時留在 state 的那句話；解除過期的鎖時
  /// 只收這一句，別的錯誤訊息不動。
  static const _drawUpgradeRequiredMessage = '升級後每天可以翻更多陪練女孩。';

  /// 翻牌 429（加抽額度不夠）或圖鑑預判額度不夠（[lockDrawQuotaExceeded]）上鎖時留在
  /// state 的那句話；解除過期的鎖時只收這一句，鎖住之後又出的別的錯誤訊息不動。
  String? _drawQuotaLockMessage;

  /// 進行中的額度補水（[refreshDrawQuotaStatus]），沒有就是 null。圖鑑按翻牌前先等它
  /// 回來再判斷：方案剛換時補水還在路上，手上的還是換方案前的數字（2026-10-30
  /// dogfood：剛買 Essential 馬上按翻牌，又被送回付費頁）。
  Future<void>? get drawQuotaRefreshInFlight => _drawQuotaRefreshInFlight;
  Future<void>? _drawQuotaRefreshInFlight;

  /// 方案換了、這一窗的額度還沒跟伺服器確認（[refreshDrawQuotaForNewTier] 標上；補水成功
  /// 落地或一般翻牌回應落地才清）。還沒確認時手上的是換方案前的數字：圖鑑不拿它決定
  /// 免費翻、付費頁或扣額度（Codex 主審第 1 輪 P1：降級時舊的「還剩 2 次」會跳過扣額度
  /// 確認框，伺服器照新方案直接扣）。
  bool get drawQuotaUnconfirmed => _drawQuotaUnconfirmed;
  bool _drawQuotaUnconfirmed = false;

  /// 上一次一般翻牌（不是券抽）沒拿到結果（網路斷、逾時、5xx、App 被關掉），而且同一個
  /// 目前對象、還在有效期：再翻會沿用那次的 requestId，伺服器處理過就回放原本那筆、
  /// 不再扣。圖鑑看到這個就不做付費前預判，直接重送（Codex 主審第 1 輪 P2：已扣費但
  /// 回應遺失，重開後額度不夠付新的一次，預判會把回放擋在門外）。
  bool get hasResumableDrawRequest {
    final stored = _pendingDrawStore.load();
    return stored != null &&
        !stored.srTicket &&
        stored.currentProfileId == state.girl?.profileId &&
        !stored.isExpired;
  }

  /// 方案換了幾次（[refreshDrawQuotaForNewTier] 遞增）。翻牌途中方案換了，那次回應可能是
  /// 伺服器照換方案前的方案算的，不能拿來當確認。
  int _drawQuotaTierGeneration = 0;

  /// 方案換了（provider 聽 tier 呼叫）：手上的額度標成還沒確認，跟伺服器重抓。
  Future<void> refreshDrawQuotaForNewTier() {
    _drawQuotaTierGeneration++;
    _drawQuotaUnconfirmed = true;
    return refreshDrawQuotaStatus();
  }

  /// 圖鑑額度列 v2：唯讀補水本窗翻牌額度（app 重啟後跨 session 也準確）。
  /// fail-quiet：任何失敗保持現狀，額度列顯示已知值或不顯示（寧缺勿誤）。
  /// 伺服器有帶加抽價（抽卡額度改版 D13）就一起更新 drawExtraCost：App 重開、從進行中
  /// 的練習還原時才知道免費用完是扣額度確認窗還是付費頁。舊伺服器沒帶就不動。
  Future<void> refreshDrawQuotaStatus() {
    final refresh = _refreshDrawQuotaStatus();
    _drawQuotaRefreshInFlight = refresh;
    unawaited(refresh.whenComplete(() {
      if (identical(_drawQuotaRefreshInFlight, refresh)) {
        _drawQuotaRefreshInFlight = null;
      }
    }));
    return refresh;
  }

  Future<void> _refreshDrawQuotaStatus() async {
    if (state.isDrawing) return;
    final epoch = ++_drawQuotaEpoch;
    try {
      final status = await _api.fetchDrawQuotaStatus();
      if (!mounted || state.isDrawing || epoch != _drawQuotaEpoch) return;
      _drawQuotaUnconfirmed = false;
      final next = state.copyWith(
        drawFreeAllowance: status.freeAllowance,
        drawFreeUsed: status.freeUsed,
        drawFreeRemaining: status.freeRemaining,
        drawExtraCost: status.extraCostMessages,
        drawExtraRemaining: status.extraRemaining,
        drawNextResetAt: status.nextResetAt,
      );
      // server 說這一窗還有免費翻牌（首抽剛發下來、剛買或升級方案），先前 402「要升級」
      // 與 429「加抽額度不夠」留下的鎖就過期了：解除，下一次翻牌照常送出、由 server
      // 裁決，不會多給、也繞不過付費（Codex 主審第 1 輪 P2：首抽發放比第一次翻牌慢時，
      // 人會被鎖在付費頁；2026-10-30 dogfood：剛買 Essential 一樣被換方案前的鎖擋住）。
      if (status.freeRemaining <= 0 ||
          !(next.drawUpgradeRequired || next.drawQuotaExceeded)) {
        state = next;
        return;
      }
      final staleMessage = (next.drawUpgradeRequired &&
              next.errorMessage == _drawUpgradeRequiredMessage) ||
          (next.drawQuotaExceeded &&
              next.errorMessage != null &&
              next.errorMessage == _drawQuotaLockMessage);
      _drawQuotaLockMessage = null;
      state = next.copyWith(
        drawUpgradeRequired: false,
        drawQuotaExceeded: false,
        errorMessage: staleMessage ? null : next.errorMessage,
      );
    } catch (_) {
      // fail-quiet：唯讀補水失敗不打擾使用者，也不覆蓋既有已知值。
    }
  }

  /// [confirmPaidExtra] 只在使用者於扣額度確認窗按下確認時帶 true（抽卡額度改版
  /// D12）；其他翻牌（免費翻、只問「可能重複」的確認）一律不帶，伺服器就不會扣。
  /// [confirmPaidExtraCost] 是確認窗上寫的價格：伺服器只在它等於現價時才扣，價格變了
  /// 會回 409 請 App 重問（第二刀預審 P2-2）。
  Future<void> drawNewPracticeGirl({
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) async {
    // A failed draw restores its captured prior state. Never let it capture a
    // transient turn-persistence flag whose owner may finish while draw is in
    // flight, otherwise the failure rollback can resurrect a permanent lock.
    if (state.isDrawing ||
        state.isPersistingTurn ||
        _activeSendPipelineToken != null) {
      return;
    }
    // 翻到的新角色是不是第一局要看帳號進度：翻的同時在背景更新，翻牌不等它。
    _tellGuide((guide) => guide.refresh());
    // 「要先確認」的旗標只屬於上一次翻牌：失敗還原 prior 時不能把它帶回來（不然網路
    // 失敗也會再跳一次扣額度確認窗）。
    final prior = state.copyWith(drawConfirmRequired: false);
    final tierGeneration = _drawQuotaTierGeneration;
    // 起手就作廢在途 status 補水：即使本次 draw 在 client 端 timeout／失敗，
    // server 可能已入帳，抽前拍的快照已不可信（Codex 雙審 blocking 2）。
    _drawQuotaEpoch++;
    state = state.copyWith(
      drawStatus: PracticeDrawStatus.drawing,
      errorMessage: null,
      drawUpgradeRequired: false,
      drawQuotaExceeded: false,
      drawConfirmRequired: false,
      upgradeRequired: false,
      continueUpgradeRequired: false,
      quotaExceeded: false,
      trialBlock: PracticeTrialBlock.none,
    );

    // 翻牌扣費 idempotency（比照 hint pending 模式）：指紋（翻牌當下的
    // 目前對象）吻合就沿用在途 id——server 已入帳但回應丟失時，重試靠同
    // id 讓 server replay 同一位、不重扣。成功或 4xx 明確拒絕才 rotate。
    final priorProfileId = prior.girl?.profileId;
    final storedDraw = _pendingDrawStore.load();
    // TTL：null 指紋（locked 首抽）跨長時間會誤配陳年 id，超齡一律作廢。
    // 券抽與一般抽指紋不混用（srTicket 必須吻合）。
    final drawRequestId = storedDraw != null &&
            storedDraw.currentProfileId == priorProfileId &&
            storedDraw.srTicket == srTicket &&
            !storedDraw.isExpired
        ? storedDraw.requestId
        : const Uuid().v4();
    unawaited(_pendingDrawStore.save(PracticePendingDraw(
      currentProfileId: priorProfileId,
      requestId: drawRequestId,
      savedAt: DateTime.now(),
      srTicket: srTicket,
    )));

    try {
      final result = await _api
          .drawProfile(
            requestId: drawRequestId,
            currentProfileId: priorProfileId, // 換一位排除自己
            visiblePracticeThreadId: prior.visiblePracticeThreadId,
            srTicket: srTicket,
            confirmPaidExtra: confirmPaidExtra,
            confirmPaidExtraCost: confirmPaidExtraCost,
          )
          .timeout(_drawRequestTimeout);
      // 抽卡中離開頁面（autoDispose）後才回來的結果/timeout：不得碰已
      // dispose 的 notifier。requestId 不 rotate，下次進場沿用 replay 去重。
      if (!mounted) return;
      _rotateDrawRequestId(drawRequestId); // 成功 → rotate
      final girl = girlProfileById(result.profile.profileId) ??
          fallbackPracticeProfile().girl;
      _hintGeneration++; // 換一位成功：在途 hint 對舊對象已無意義
      _debriefGeneration++; // 換一位成功：舊場 debrief 不得落到新對象
      _clearPendingHintRequestId(); // 換場只清 RAM；舊場 durable id 留供 replay
      // 帳號進度還沒到也要揭曉：先照沒有首局引導的樣子開，知道了再補（[settleOpening]）。
      final (:sessionId, :setup) = _openingWith(girl, prior);
      final drawn = _newConversation(
        sessionId: sessionId,
        girl: girl,
        setup: setup ??
            _openingSetup(
                girl, prior, const PracticeGuideAccountUnsupported())!,
        quota: prior,
      );
      // 券抽不動每日翻牌額度：response 額度欄是佔位值（Edge 註記），
      // 一律沿用 prior，避免污染每日翻牌 UI。舊伺服器沒帶剩幾次也沿用之前的值。
      state = srTicket
          ? drawn
          : drawn.copyWith(
              drawFreeAllowance: result.draw.freeAllowance,
              drawFreeUsed: result.draw.freeUsed,
              drawFreeRemaining: result.draw.freeRemaining,
              drawExtraCost: result.draw.extraCostMessages,
              drawExtraRemaining: result.draw.extraRemaining,
              drawNextResetAt: result.draw.nextResetAt,
            );
      _settleWhenAnswered();
      // 一般翻牌的回應就是伺服器這一窗的額度：算確認了。券抽不帶額度、翻牌途中方案又換了
      // （回應可能照換方案前的方案算），都照舊沒確認，交給 finally 補抓。
      if (!srTicket && tierGeneration == _drawQuotaTierGeneration) {
        _drawQuotaUnconfirmed = false;
      }
      await _saveDraftFromState(result.draw.nextResetAt);
      _notifyProfileUnlocked(girl.profileId); // 圖鑑：抽到即解鎖
      // 付費額外翻牌會扣一般 quota → 同步訂閱剩餘額度。
      if (result.draw.costMessages > 0) {
        _onUsageSynced?.call(
          monthlyRemaining: result.usage.monthlyRemaining,
          dailyRemaining: result.usage.dailyRemaining,
        );
      }
    } on PracticeSrTicketUnavailableException {
      if (!mounted) return;
      _rotateDrawRequestId(drawRequestId); // 4xx 明確拒絕 → rotate
      // 券已用/不存在：保留原狀態，UI 端刷新券狀態後收起金券入口。
      state = prior.copyWith(
        errorMessage: '這張 SR 限定翻牌已經用過了。',
      );
    } on PracticeDrawUpgradeRequiredException catch (e) {
      if (!mounted) return;
      _rotateDrawRequestId(drawRequestId); // 4xx 明確拒絕 → rotate
      // Free 免費翻牌用完且不可付費額外：導升級。保留原狀態（不揭曉/不漂移）。
      state = prior.copyWith(
        drawUpgradeRequired: true,
        drawFreeAllowance: e.freeAllowance,
        drawExtraCost: e.extraCostMessages,
        drawNextResetAt: e.nextResetAt,
        errorMessage: _drawUpgradeRequiredMessage,
      );
    } on PracticeDrawConfirmRequiredException catch (e) {
      if (!mounted) return;
      _rotateDrawRequestId(drawRequestId); // 4xx 明確拒絕 → rotate
      // 這一次會扣額度、但沒帶使用者同意（D12）：伺服器沒扣。保留原狀態、寫回伺服器的
      // 額度與加抽價，標 drawConfirmRequired 讓圖鑑跳扣額度確認窗；不出錯誤訊息。
      state = prior.copyWith(
        drawConfirmRequired: true,
        drawFreeAllowance: e.freeAllowance,
        drawFreeRemaining: 0,
        drawExtraCost: e.extraCostMessages,
        drawExtraRemaining: e.extraRemaining,
        drawNextResetAt: e.nextResetAt,
      );
    } on PracticeDrawUsedUpException catch (e) {
      if (!mounted) return;
      _rotateDrawRequestId(drawRequestId); // 4xx 明確拒絕 → rotate
      // 今天的翻牌都用完了（D11，Essential 加抽也用完或圖鑑集滿）：伺服器沒扣。上鎖、出
      // 伺服器那句（每天中午 12 點恢復），不開付費頁（D10）。換窗後補水看到還有免費翻牌，
      // 鎖會跟 429 一樣解除。
      _drawQuotaLockMessage = e.message;
      state = prior.copyWith(
        drawQuotaExceeded: true,
        errorMessage: e.message,
        drawFreeRemaining: 0,
        drawExtraRemaining: 0,
        drawNextResetAt: e.nextResetAt,
      );
    } on PracticeQuotaExceededException catch (e) {
      if (!mounted) return;
      _rotateDrawRequestId(drawRequestId); // 4xx 明確拒絕 → rotate
      _drawQuotaLockMessage = e.message;
      state = prior.copyWith(
        drawQuotaExceeded: true,
        errorMessage: e.message,
      );
    } catch (_) {
      if (!mounted) return;
      // 網路／5xx：id 保留（不 rotate），重試沿用供 server replay 去重。
      // 一般失敗：revealed 時保留目前對象（只報錯）；locked 時標 error 讓 UI 可重抽。
      state = prior.copyWith(
        drawStatus: prior.isRevealed
            ? PracticeDrawStatus.revealed
            : PracticeDrawStatus.error,
        errorMessage: '翻牌失敗了，再試一次。',
      );
    } finally {
      // 這次翻牌起手作廢了在途的補水：方案換了還沒確認（券抽不帶額度、翻牌途中方案又換
      // 了、翻牌被擋或失敗）就補抓一次，不然換方案前的數字會一直留著（Codex 主審第 1 輪
      // P2：買完先用 SR 券，一般翻牌仍被舊的「剩 0 次」送回付費頁）。
      if (mounted && _drawQuotaUnconfirmed) {
        unawaited(refreshDrawQuotaStatus());
      }
      // 翻牌途中帳號進度才到、翻牌又失敗：還原的是翻牌前那一段，現在補。
      settleOpening();
    }
  }

  /// 換一位開新陪練（== 翻一張新牌）。
  ///
  /// [message] 由呼叫端照方案給（quota_copy.dart 的 practiceDrawUsedUpMessage）：
  /// 翻牌是台北中午 12 點恢復，Essential 不能再升級；controller 拿不到方案，所以
  /// 不給預設字（Onboarding 第 2 步拿掉了舊的「明天再來」）。
  void lockDrawQuotaExceeded({
    required String message,
  }) {
    _drawQuotaLockMessage = message;
    state = state.copyWith(
      drawQuotaExceeded: true,
      drawUpgradeRequired: false,
      errorMessage: message,
    );
  }

  /// 續玩「同一位」：開新 billing session，roundIndex+1，
  /// threadId 不變、訊息／角色／難度保留。不走 draw、不換對象、不消耗翻牌次數。
  /// beginner 溫度三元組沿用上一輪（續同一位保溫；delta／reason 歸零重來）。
  ///
  /// [isPaid]：Free 續同一位需升級，只觸發付費牆、不動 transcript／不扣費。
  ///
  /// 她封鎖你的那一場不能續聊（付費與 Free 都一樣，什麼都不做）：接著聊會帶著她那則「已封鎖」，
  /// 新的一段一開始就鎖住輸入、也進不了拆解。拆解卡已經不給這顆按鈕，這裡再擋一次。
  void continueWithSamePartner({required bool isPaid}) {
    if (state.partnerBlocked) return;
    if (!isPaid) {
      state = state.copyWith(
        upgradeRequired: true,
        continueUpgradeRequired: true,
        debriefFailed: false,
        debriefRetryable: true,
        errorMessage: '想和同一位繼續練習，升級後就能解鎖。',
      );
      return;
    }
    // 私訊引用已經明說關了：上一輪的引用卡與沒送出的引用都不帶（#173 主審第 1 輪 P2）。
    _dropCircleQuotesIfOff();
    final carriedQuote = state.pendingQuote;
    // 對話框裡還是上一輪的訊息（位置不變），上一輪的引用卡跟著過去；回過的那則不跟。
    final carriedCards = state.quoteCards;
    _hintGeneration++; // 開新一輪：在途 hint 全部作廢
    _debriefGeneration++; // 開新一輪：舊輪 debrief 不得落到新 session
    _clearPendingHintRequestId(); // 換場只清 RAM；舊場 durable id 留供 replay
    // 這一輪的第一則送出過、還沒收到回覆：沿用那一場的編號，不會多扣（#269 第 1 項）。
    final unanswered = _unansweredFirstSendsTo(state.girl?.profileId ?? '')
        .where((pending) =>
            pending.visiblePracticeThreadId == state.visiblePracticeThreadId)
        .firstOrNull;
    state = PracticeChatState(
      sessionId: unanswered?.sessionId ?? const Uuid().v4(),
      createdAt: DateTime.now(),
      girl: state.girl, // 續同一位：身份不漂移
      personaId: state.personaId,
      personaLabel: state.personaLabel,
      difficulty: state.difficulty,
      difficultyLabel: state.difficultyLabel,
      difficultyPreference: state.difficultyPreference,
      drawStatus: PracticeDrawStatus.revealed,
      messages: state.messages,
      aiReplyCount: 0,
      firstSetupLocked: state.firstSetupLocked,
      roundIndex: state.roundIndex + 1,
      visiblePracticeThreadId: state.visiblePracticeThreadId,
      threadCompletedTurns: state.threadCompletedTurns,
      learningMode: state.learningMode,
      temperatureScore: state.isAssistedLearningMode
          ? (state.temperatureScore ??
              initialPracticeTemperatureScore(state.difficulty))
          : null,
      // 續同一位保溫：band 隨溫度三元組一起沿用（無值時 UI 用 score 鏡像兜底）。
      temperatureBand:
          state.isAssistedLearningMode ? state.temperatureBand : null,
      familiarityScore: state.isAssistedLearningMode
          ? (state.familiarityScore ?? kInitialPracticeFamiliarityScore)
          : null,
      relationshipStageLabel: state.isAssistedLearningMode
          ? (state.relationshipStageLabel ??
              kInitialPracticeRelationshipStageLabel)
          : null,
      hintUsedCount: 0,
      quoteCards: carriedCards,
      quoteRoundStart: state.messages.length,
    );
    if (carriedCards.isNotEmpty) {
      try {
        _quoteMemory().record(
          state.sessionId,
          sentRef: null,
          cards: carriedCards,
          roundStart: state.quoteRoundStart,
        );
      } catch (_) {
        // 記不住只少了離開再回來時的舊卡。
      }
    }
    _carryPendingQuote(carriedQuote);
  }

  /// 由目前 state 組出 PracticeProfile（調難度的衍生用）。
  Future<void> setPracticeLearningMode(PracticeLearningMode mode) async {
    final sessionId = state.sessionId;
    bool canSwitch() =>
        state.canChangeLearningMode &&
        state.learningMode != mode &&
        (mode != PracticeLearningMode.game || state.canUseGameMode);
    if (!canSwitch()) return;
    await _clearAppliedHintTurnsForSession(sessionId);
    // 等待期間換了帳號、換了場、送出第一則或鎖成首局：不改。
    if (!mounted ||
        !_isCurrent() ||
        state.sessionId != sessionId ||
        !canSwitch()) {
      return;
    }
    final assisted = mode.usesAssistedLearning;
    state = state.copyWith(
      learningMode: mode,
      temperatureScore:
          assisted ? initialPracticeTemperatureScore(state.difficulty) : null,
      temperatureBand: null, // 重設為初始溫度：尚無 server band，UI 走 score 鏡像
      familiarityScore: assisted ? kInitialPracticeFamiliarityScore : null,
      relationshipStageLabel:
          assisted ? kInitialPracticeRelationshipStageLabel : null,
      lastTemperatureDelta: null,
      temperatureReason: null,
      isHintLoading: false,
      hintFailed: false,
      hasRetiredHintForCurrentTurn: false,
      hintReplies: const [],
      hintNoPasteableReason: null,
      hintCoaching: null,
      hintUsedCount: 0,
      hintLimitReached: false,
      errorMessage: null,
    );
    _tellGuide((guide) => guide.setupChosen(mode: mode));
    final nextReset = state.drawNextResetAt;
    if (nextReset != null) {
      await _saveDraftFromState(nextReset);
    }
  }

  PracticeProfile _stateProfile() => PracticeProfile(
        girl: state.girl!,
        personaId: state.personaId,
        personaLabel: state.personaLabel,
        difficulty: state.difficulty,
        difficultyLabel: state.difficultyLabel,
      );

  /// 送出一則使用者訊息並取得 AI 回覆。樂觀顯示使用者泡泡；任何失敗都回滾。
  /// 還沒翻牌（非 revealed）一律擋下並提示先翻開今日對象。
  Future<void> sendMessage(
    String text, {
    PracticeHintReplyType? appliedHintType,
    String? appliedHintText,
    String? appliedHintRequestId,
    PracticeHintDecision? appliedHintDecision,
  }) async {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return;
    if (!state.isRevealed || state.girl == null) {
      state = state.copyWith(errorMessage: '先翻開今日的陪練女孩，再開始聊天。');
      return;
    }
    if (!state.canSend || _activeSendPipelineToken != null) return;

    // 還沒判定過就要送出：從這一則起設定不再改。伺服器可能收到了、只是回覆沒回來，之後才補成首局會換掉模式，
    // 同一場重送就被退，重開一場又多扣一次。草稿也記著，重開 App 一樣。
    if (state.firstSetupLocked == null) {
      state = state.copyWith(firstSetupLocked: false);
      unawaited(_updateOwnDraft());
      // 跟著再問一次：伺服器在她回之前記下這個帳號，才不會把這一則當成以前就聊過（舊戶不講解）。
      _tellGuide((guide) => guide.refresh());
    }
    _awaitingAnswer = null; // 鎖著的也一樣：從這一則起設定不再改。
    // 私訊引用已經明說關了：這一則與之後都不帶，畫面上的引用也拿掉（#173 主審第 1 輪 P2）。
    _dropCircleQuotesIfOff();
    // PR #88 G1（Codex 主審第 1 輪 P2）：送出失敗時 8 個錯誤處理都用 priorState
    // 還原；先在這裡拿掉上一輪的「+N」與原因，失敗後才不會又跳回舊的升溫標示。
    final priorState = state.copyWith(
      lastTemperatureDelta: null,
      temperatureReason: null,
    );
    final priorMessages = priorState.messages;
    final generationBeforeSend = _hintGeneration;
    final quoteEntryBeforeSend = _quoteEntryGeneration;
    final appliedHintTurnsBeforeSend =
        List<PracticeAppliedHintTurnDto>.of(_appliedHintTurns);
    final latestSuccessfulHintBeforeSend = _latestSuccessfulHint;
    final latestSuccessfulHintWasDurable = _latestSuccessfulHintIsDurable;
    void restoreAppliedHintTurns() {
      _appliedHintTurns
        ..clear()
        ..addAll(appliedHintTurnsBeforeSend);
      _latestSuccessfulHint = latestSuccessfulHintBeforeSend;
      _latestSuccessfulHintIsDurable = latestSuccessfulHintWasDurable;
    }

    var appliedHintStagingAttempted = false;
    Future<void> restoreDurableAppliedHintsAfterFailedSend() async {
      if (!appliedHintStagingAttempted) return;
      try {
        // 還原走 revision 守衛：同 session 較新 controller 已寫入更新的
        // context 時（staging await 期間畫面重建），這裡必須 no-op。
        if (appliedHintTurnsBeforeSend.isEmpty &&
            latestSuccessfulHintBeforeSend == null) {
          // 帶自己的 writerId：staging 已落盤、API 失敗的「活 owner 回滾」
          // 也走這裡，tombstone 若無主（writerId null），同一 controller 的
          // 重試會採納不了、視角卡在舊值、staging 永遠撞 CAS——重試就到不了
          // API。stale 情境的安全性不變：視角落後時 ifRevisionAtMost 擋住
          // 清除，根本輪不到 tombstone。
          await _appliedHintStore.clearForSession(
            priorState.sessionId,
            ifRevisionAtMost: _appliedHintStoreRevision,
            writerId: _appliedHintWriterId,
          );
          return;
        }
        await _saveAppliedHintContext(PracticeAppliedHintContext(
          sessionId: priorState.sessionId,
          turns: appliedHintTurnsBeforeSend
              .map((hint) => hint.toJson())
              .toList(growable: false),
          latestHint: latestSuccessfulHintBeforeSend,
        ));
      } catch (_) {
        // A stale provisional turn is ignored on restore unless its exact
        // turn index and sent text both exist in the durable transcript.
      }
    }

    bool ownsPriorSendState() =>
        mounted &&
        state.sessionId == priorState.sessionId &&
        _hintGeneration == generationBeforeSend;

    // 送出失敗時還原送出前的樣子；送出中換過入口（那一頁離開、一般進來、按了別則 ✈︎），
    // 引用列照現在的，不放回送出前的那則（9.2「沒送就丟」）。
    PracticeChatState restoredPriorState() =>
        _quoteEntryGeneration == quoteEntryBeforeSend
            ? priorState
            : priorState.copyWith(
                pendingQuote: state.pendingQuote,
                quoteStartsNewSegment: state.quoteStartsNewSegment,
              );

    final learningMode = priorState.learningMode;
    final assisted = learningMode.usesAssistedLearning;
    final intentProfile = _profileDto();
    final temperatureScore = assisted
        ? state.temperatureScore ??
            initialPracticeTemperatureScore(state.difficulty)
        : null;
    final familiarityScore = assisted
        ? state.familiarityScore ?? kInitialPracticeFamiliarityScore
        : null;
    final optimistic = [
      ...priorMessages,
      PracticeMessage(role: 'user', text: trimmed, sentAt: DateTime.now()),
    ];
    // 生活圈私訊引用（9.2 第 2 點）：引用列還掛著，這一則就是回貼文的那則（帶 fresh），
    // 引用卡畫在這則上方；回過之後每一則都帶同一個引用、不帶 fresh。送出失敗時下面每個
    // 錯誤處理都還原 priorState，引用列跟著回來、卡跟著拿掉。
    final pendingQuote = priorState.pendingQuote;
    final quoteForSend = pendingQuote != null &&
            pendingQuote.profileId == priorState.girl?.profileId
        ? pendingQuote
        : null;
    final quotedRef = quoteForSend?.postKey ?? priorState.sentQuoteRef;
    final quoteCardsAfterSend = quoteForSend == null
        ? priorState.quoteCards
        : Map<int, PracticeChatQuote>.unmodifiable({
            ...priorState.quoteCards,
            optimistic.length - 1: quoteForSend,
          });
    // 回過哪則要記進送出當下這個帳號的那一份記憶（#173 主審第 1 輪 P1）：等回覆的期間換了
    // 帳號，provider 會給新帳號一份新的，回來才去拿就會記進新帳號那份。
    final quoteMemoryForSend =
        quoteForSend == null ? null : _quoteMemorySafely();
    state = state.copyWith(
      messages: optimistic,
      pendingQuote: quoteForSend == null ? priorState.pendingQuote : null,
      sentQuoteRef: quotedRef,
      quoteCards: quoteCardsAfterSend,
      isSending: true,
      errorMessage: null,
      quotaExceeded: false,
      trialBlock: PracticeTrialBlock.none,
      upgradeRequired: false,
      continueUpgradeRequired: false,
      debriefFailed: false,
      debriefRetryable: true,
      restoreText: null,
      hintFailed: false,
      hintReplies: const [],
      hintNoPasteableReason: null,
      hintCoaching: null,
      hintLimitReached: false,
      // PR #88 G1：她還沒回之前先拿掉上一輪的「+N 這輪有升溫」，免得等待中
      // 看起來像這一句已經加分。分數本身保留上一輪的值。
      lastTemperatureDelta: null,
      temperatureReason: null,
    );
    // Keep the whole provider -> local persistence pipeline single-owner even
    // after the AI reply makes isSending false so Hint can await its placeholder.
    // Without this token, a second same-session send can start while the first
    // turn is persisting, then be erased by the older persistence rollback.
    final sendPipelineToken = Object();
    _activeSendPipelineToken = sendPipelineToken;
    final isFirstSend = priorState.aiReplyCount == 0;
    PracticePendingFirstSend? earlierFirstSend;
    // 伺服器擋下這一次：那一筆改成 [kept]，null＝不記了，下次點她就開新的一場。這一場還在畫面上才算
    // （[ownsPriorSendState]）：離開之後可能已經用同一個編號又送了一次，現在記著的是那一次。
    void settleRefusedFirstSend(PracticePendingFirstSend? kept) =>
        unawaited(kept == null
            ? _pendingFirstSendStore.clearFor(priorState.sessionId)
            : _pendingFirstSendStore.save(kept));

    try {
      final normalizedAppliedHintText = appliedHintText?.trim();
      if (assisted &&
          appliedHintType != null &&
          normalizedAppliedHintText != null &&
          normalizedAppliedHintText.isNotEmpty) {
        _appliedHintTurns.add(PracticeAppliedHintTurnDto(
          turnIndex: optimistic.length - 1,
          type: appliedHintType,
          originalHintText: normalizedAppliedHintText,
          sentText: trimmed,
          exact: normalizedAppliedHintText == trimmed,
          hintRequestId: appliedHintRequestId,
          decision: appliedHintDecision,
        ));
        if (_appliedHintTurns.length > kMaxPracticeHintsPerRound) {
          _appliedHintTurns.removeRange(
            0,
            _appliedHintTurns.length - kMaxPracticeHintsPerRound,
          );
        }
        // This is the only new durability boundary introduced by Hint
        // accountability, and it is deliberately before billable chat HTTP.
        appliedHintStagingAttempted = true;
        await _saveAppliedHintTurnsForCurrentSession();
        if (!ownsPriorSendState()) {
          await restoreDurableAppliedHintsAfterFailedSend();
          return;
        }
      }
      _tellGuide((guide) => guide.chatSent());
      if (isFirstSend) {
        // 伺服器扣了、回覆卻沒收到時，手機上只有這一筆知道是哪一場（#269 第 1 項）。跟翻牌一樣不等寫完。
        earlierFirstSend = _pendingFirstSendStore
            .load()
            .where((pending) => pending.sessionId == priorState.sessionId)
            .firstOrNull;
        unawaited(_pendingFirstSendStore.save(PracticePendingFirstSend(
          sessionId: priorState.sessionId,
          visiblePracticeThreadId:
              priorState.visiblePracticeThreadId ?? priorState.sessionId,
          profileId: priorState.girl!.profileId,
          difficulty: priorState.difficulty,
          difficultyPreference: priorState.difficultyPreference,
          learningModes: {
            learningMode,
            ...?earlierFirstSend?.learningModes,
          }.toList(growable: false),
          firstSetupLocked: priorState.firstSetupLocked!,
        )));
      }
      final reply = await _api
          .sendMessage(
            sessionId: priorState.sessionId,
            profile: intentProfile,
            turns: _turnDtosForPrompt(optimistic),
            memorySummary: _memorySummaryForPrompt(optimistic),
            continuationPartnerState: _lastPartnerStateForPrompt(priorMessages),
            roundIndex: priorState.roundIndex,
            visiblePracticeThreadId: priorState.visiblePracticeThreadId,
            practiceMode: learningMode,
            temperatureScore: temperatureScore,
            familiarityScore: familiarityScore,
            appliedHintType: assisted ? appliedHintType : null,
            appliedHintText: assisted ? appliedHintText : null,
            quotedMomentRef: quotedRef,
            quotedMomentFresh: quoteForSend != null,
          )
          .timeout(_sendMessageTimeout);
      if (!ownsPriorSendState()) return;
      _hintGeneration++; // 成功送出新訊息：舊 transcript 的在途 hint 已過期
      _latestSuccessfulHint = null;
      _latestSuccessfulHintIsDurable = false;
      final completedTurnGeneration = _hintGeneration;
      final withAi = [
        ...optimistic,
        PracticeMessage(
          role: 'ai',
          text: reply.reply,
          mood: reply.partnerState?.mood,
          innerThought: reply.partnerState?.innerThought,
          sentAt: DateTime.now(),
        ),
      ];
      final temperature = reply.temperature;
      final returnedFamiliarityScore =
          temperature?.familiarityScore ?? familiarityScore;
      final completedTurns = practiceTurnsAfterReply(
        completedTurns: priorState.threadCompletedTurns,
        previousAiCount: priorState.aiReplyCount,
        aiCount: reply.aiTurnCount,
      );
      state = state.copyWith(
        messages: withAi,
        isSending: false,
        isPersistingTurn: true,
        aiReplyCount: reply.aiTurnCount,
        threadCompletedTurns: completedTurns,
        sessionComplete: reply.sessionComplete,
        // Phase 4.5c 刀 3：每一輪照 server 覆寫（null＝她被接回來了，提示消失）。
        partnerStatus: reply.partnerStatus,
        temperatureScore:
            assisted ? temperature?.score ?? temperatureScore : null,
        // band 真相源在 server：本回合沒回 temperature 就保留前值（與 score 同步）。
        temperatureBand:
            assisted ? temperature?.band ?? state.temperatureBand : null,
        familiarityScore: assisted ? returnedFamiliarityScore : null,
        relationshipStageLabel: assisted
            ? temperature?.stageLabel ?? state.relationshipStageLabel
            : null,
        lastTemperatureDelta: assisted ? temperature?.delta : null,
        temperatureReason: assisted ? temperature?.reason : null,
        hasRetiredHintForCurrentTurn: false,
        hintUsedCount:
            assisted ? reply.hintUsedCount ?? state.hintUsedCount : 0,
      );
      // Establish the typed barrier synchronously before the first persistence
      // await. A Hint tap in this window must wait for durable session state and
      // must never retarget its billing intent to another session/turn.
      final hintPrefetchFlight = _prepareHintPrefetchFlight();
      try {
        await _persist();
      } catch (_) {
        final ownsFailedTurn = mounted &&
            state.sessionId == priorState.sessionId &&
            _hintGeneration == completedTurnGeneration &&
            state.aiReplyCount == reply.aiTurnCount;
        if (ownsFailedTurn) {
          _hintGeneration = generationBeforeSend;
          restoreAppliedHintTurns();
          await restoreDurableAppliedHintsAfterFailedSend();
        }
        if (hintPrefetchFlight != null) {
          _markHintPrefetchPersistFailed(hintPrefetchFlight);
        }
        rethrow;
      }
      if (quoteForSend != null) {
        // 這一輪已經存好才記：離開聊天再回來同一場，之後每一則照樣帶這個引用。
        try {
          quoteMemoryForSend?.record(
            priorState.sessionId,
            sentRef: quoteForSend.postKey,
            cards: quoteCardsAfterSend,
            roundStart: priorState.quoteRoundStart,
          );
        } catch (_) {
          // 記不住只少了離開再回來的那一段，不影響這一輪。
        }
      }
      final ownsDurableTurn = mounted &&
          state.sessionId == priorState.sessionId &&
          _hintGeneration == completedTurnGeneration &&
          state.aiReplyCount == reply.aiTurnCount &&
          identical(_activeSendPipelineToken, sendPipelineToken);
      if (ownsDurableTurn) {
        state = state.copyWith(isPersistingTurn: false);
        // The authoritative turn is durable now. Release the chat/debrief gate
        // before non-critical draft and usage side channels; identity-checked
        // finally prevents this owner from clearing a newer send token.
        _activeSendPipelineToken = null;
      }
      _hintRequiresConversationAdvance = false;
      if (hintPrefetchFlight != null) {
        _launchHintPrefetchAfterPersist(hintPrefetchFlight);
      }
      if (ownsDurableTurn) {
        // 這一回合存好了、還是畫面上這一段：只在這裡通知一次。還原舊場只還原數字，不會走到這裡。
        final turn = PracticeTurnConfirmed(
          sessionId: priorState.sessionId,
          threadId: practiceThreadIdFor(
            sessionId: priorState.sessionId,
            visiblePracticeThreadId: priorState.visiblePracticeThreadId,
          ),
          learningMode: learningMode,
          previousAiCount: priorState.aiReplyCount,
          aiCount: reply.aiTurnCount,
          completedTurnsBefore: priorState.threadCompletedTurns,
          completedTurns: completedTurns,
        );
        _tellGuide((guide) => guide.confirmTurn(turn));
      }
      // 第一則成功 → 草稿交棒給正式 session（之後靠 recentSessions 還原）。
      unawaited(_pendingFirstSendStore.clearFor(priorState.sessionId));
      try {
        await _draftStore.clear();
      } catch (_) {
        // Session 已持久化；草稿清理失敗不得回滾已成功的 AI turn。
      }
      if (reply.costDeducted > 0 &&
          reply.monthlyRemaining != null &&
          reply.dailyRemaining != null) {
        try {
          _onUsageSynced?.call(
            monthlyRemaining: reply.monthlyRemaining!,
            dailyRemaining: reply.dailyRemaining!,
          );
        } catch (_) {
          // Usage UI sync is a side-channel after the durable session write.
        }
      }
    } on PracticeQuotaExceededException catch (e) {
      if (!ownsPriorSendState()) return;
      // 沒有扣：放回送出前的那一筆，本來沒有就不用記。
      settleRefusedFirstSend(earlierFirstSend);
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        quotaExceeded: true,
        quotaExceededMonthly: e.isMonthly,
        trialBlock: e.trialBlock,
        errorMessage: e.message,
        restoreText: trimmed,
      );
    } on PracticeSessionCompleteException {
      if (!ownsPriorSendState()) return;
      settleRefusedFirstSend(null); // 這個編號不能再聊
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        sessionComplete: true,
        errorMessage: '這場練習已達上限，看看教練拆解吧。',
        restoreText: trimmed,
      );
    } on PracticeModeLockedException {
      // 同一輪已用另一種模式進行中：只提示切回，絕不標 sessionComplete
      // （誤標會引導「續聊同一位」開新 billing session 多扣一則）、不鎖輸入。
      if (!ownsPriorSendState()) return;
      settleRefusedFirstSend(earlierFirstSend?.withoutMode(learningMode));
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        errorMessage: _practiceModeLockedMessage,
        restoreText: trimmed,
      );
    } on PracticeUpgradeRequiredException {
      if (!ownsPriorSendState()) return;
      settleRefusedFirstSend(null); // 不讓這一輪續聊（例如方案到期）
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        upgradeRequired: true,
        continueUpgradeRequired: false,
        errorMessage: '想和同一位繼續練習，升級後就能解鎖。',
        restoreText: trimmed,
      );
    } on PracticeGameNotUnlockedException {
      // server 否決本場對象的 Game：把 Game 標回未解鎖（分頁變「SR解鎖」）
      // 並退回標準模式，讓這則訊息可以直接重送。舊版 App 的 catalog 落後於
      // server（rarity 判定不同）時唯一的落地點，不得混進 generic 生成失敗。
      if (!ownsPriorSendState()) return;
      settleRefusedFirstSend(earlierFirstSend?.withoutMode(learningMode));
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        gameServerLocked: true,
        learningMode: PracticeLearningMode.standard,
        errorMessage: 'Game 只能跟 SR 角色玩，已切回標準模式。',
        restoreText: trimmed,
      );
    } on PracticeApiException catch (e) {
      // 429＝server per-user 模型限流：顯示 server 稍等文案、不標 quota。
      if (!ownsPriorSendState()) return;
      // 400＝請求本身不對，沒有扣，同一場再送也一樣（例如續聊帶的前文過不了檢查）。
      if (e.status == 400) settleRefusedFirstSend(null);
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        errorMessage: e.status == 429 ? e.message : '生成失敗了，再試一次（這次不扣額度）。',
        restoreText: trimmed,
      );
    } on TimeoutException {
      // client 逾時：server 可能已完成並扣費，文案不得宣稱「這次不扣額度」。
      if (!ownsPriorSendState()) return;
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        errorMessage: '回覆等太久了，請確認網路後再試一次。',
        restoreText: trimmed,
      );
    } catch (error) {
      if (!ownsPriorSendState()) return;
      // 續聊每次都帶同一段前文，伺服器生不出回覆，再送多半還是這樣。新的一場只有這一句，換一句就好，照記。
      if (error is PracticeGenerationFailedException &&
          priorState.roundIndex > 1) {
        settleRefusedFirstSend(null);
      }
      restoreAppliedHintTurns();
      await restoreDurableAppliedHintsAfterFailedSend();
      state = restoredPriorState().copyWith(
        isSending: false,
        errorMessage: '生成失敗了，再試一次（這次不扣額度）。',
        restoreText: trimmed,
      );
    } finally {
      if (identical(_activeSendPipelineToken, sendPipelineToken)) {
        _activeSendPipelineToken = null;
      }
      // 送出中收到私訊引用關了（那時先不動；送出失敗還會把引用列放回來）：這一發收完了，現在
      // 拿掉（#173 主審第 1 輪 P2）。
      applyCircleDmQuoteOff();
      // 送出途中才知道伺服器把首局引導關掉、送出又失敗：還鎖著的現在解開。
      settleOpening();
    }
  }

  /// 結束練習，請伺服器產一張教練拆解卡（同場不另扣額度）。
  /// [page] 是按提示的那一頁（聊天頁傳自己）：那一頁離開了，見 [leaveChatPage]。
  Future<void> requestHint({Object? page}) async {
    if (!state.canRequestHint) return;
    if (_hintRequiresConversationAdvance) {
      state = state.copyWith(
        isHintLoading: false,
        errorMessage: _hintStaleConversationMessage,
      );
      return;
    }
    // 私訊引用已經明說關了：這一發不帶（#173 主審第 1 輪 P2）。
    _dropCircleQuotesIfOff();
    final intentState = state;
    final replacingRetiredHint = intentState.hasRetiredHintForCurrentTurn;
    final intentSessionId = intentState.sessionId;
    final intentAiCount = intentState.aiReplyCount;
    final generation = _hintGeneration;
    final intentProfile = _profileDto();
    final intentTurns = _turnDtosForPrompt(intentState.messages);
    final intentMemorySummary = _memorySummaryForPrompt(intentState.messages);
    final intentPartnerState = _lastPartnerStateForPrompt(intentState.messages);
    final intentAppliedHintTurns = _serializedAppliedHintTurns();
    final intentQuote = _hintQuoteFor(intentState);
    final intentOwner = _ownerSafely();
    _hintRequestPage = page;
    final intentPageLeaves = _hintPageLeaves;
    // 按提示之後從別則貼文接回同一場、帶引用的那一頁離開，或換了帳號：同一場同一輪也一樣，
    // 這一發已經不是現在畫面上要的（#173 主審第 1 輪 P1）。只換入口、引用沒變（例如又從同一則
    // 貼文進來）照常：結果跟畫面上掛的是同一則。帶著引用、按提示的那一頁已經離開的也一樣，
    // 就算之後沒有別的入口接手（#173 主審第 3 輪 P1，[leaveChatPage]）。
    bool intentQuoteAndOwnerCurrent() =>
        _hintQuoteFor(state).identity == intentQuote.identity &&
        _ownerSafely() == intentOwner &&
        (intentQuote.identity == null || _hintPageLeaves == intentPageLeaves);
    final flight = _hintPrefetchFlight?.pending.sessionId == intentSessionId
        ? _hintPrefetchFlight
        : null;
    // 正式點擊表態：flight（含其 dependency 鏈）若正處於 prefetch 失敗重試
    // 的延遲視窗，必須立即放棄重試，讓下面的 await flight.outcome 儘快返回。
    flight?.markFormalIntent();
    state = state.copyWith(
      isHintLoading: true,
      hintFailed: false,
      hintReplies: const [],
      hintNoPasteableReason: null,
      hintCoaching: null,
      hintLimitReached: false,
      errorMessage: null,
      quotaExceeded: false,
      trialBlock: PracticeTrialBlock.none,
      upgradeRequired: false,
      continueUpgradeRequired: false,
    );

    _HintPrefetchFlightOutcome? flightOutcome;
    if (flight != null) {
      try {
        flightOutcome = await flight.outcome;
      } catch (_) {
        flightOutcome = _HintPrefetchFlightOutcome.readyAfterPrefetchFailure;
      }
    }

    bool intentStillValid() =>
        _hintIntentStillValid(
          sessionId: intentSessionId,
          aiCount: intentAiCount,
          generation: generation,
        ) &&
        intentQuoteAndOwnerCurrent();
    if (flightOutcome == _HintPrefetchFlightOutcome.persistFailed ||
        !intentStillValid()) {
      _releaseHintLoadingForIntent(
        sessionId: intentSessionId,
        generation: generation,
      );
      return;
    }

    final pending = _candidatePendingHint(
      sessionId: intentSessionId,
      aiCount: intentAiCount,
      quoteIdentity: intentQuote.identity,
      formal: true,
    );
    final requestId = pending.requestId;
    // The exact replay id must be durable before any billable HTTP dispatch.
    // A process kill after dispatch can then always retry the same ledger row.
    //
    // 寫進手機了就一定送出（#173 主審第 2 輪根因二；Bruce 2026-12-09 選定）：寫檔的這幾十毫秒內換了
    // 場、入口、引用或帳號也照樣送出、扣這一次，結果只存不顯示（下面的 resultNotShown）。不再撤回：
    // 寫進去的這一筆之後一律沿用（正式送出過的 id），撤回反而會跟別的控制器對同一個 id 的寫入打架。
    // 登出換帳號的由 #176 的關卡擋在送出之前。
    final pendingPersisted = await _savePendingHintConfirmed(pending);
    if (!pendingPersisted) {
      // 沒寫進去：不送出，記憶體也沒動（手機裡還是按提示之前的那一筆）。
      if (_dropStaleHint(generation)) return;
      if (!intentQuoteAndOwnerCurrent()) {
        _releaseHintLoadingForIntent(
          sessionId: intentSessionId,
          generation: generation,
        );
        return;
      }
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: true,
        errorMessage: '提示準備失敗，請再試一次。',
      );
      return;
    }

    // 送出之後的結果只填進同一場、同一輪、同一則引用、同一個帳號的畫面。換了的：扣了的照樣
    // 認列、存檔與 id 照舊處理，只是不顯示、放掉轉圈（#173 主審第 1 輪 P1）。
    bool resultNotShown() {
      if (_dropStaleHint(generation)) return true;
      if (intentQuoteAndOwnerCurrent()) return false;
      _releaseHintLoadingForIntent(
        sessionId: intentSessionId,
        generation: generation,
      );
      return true;
    }

    if (!_dropStaleHint(generation)) {
      // 寫進去之後，這一筆才是這個控制器的在途 id（換了場的不收：記憶體已經是新的那一場）。
      _pendingHintRequest = pending;
      // Dispatch is the consumption boundary for the controller-only cost gate.
      // The DB still decides whether this exact request settles or generates.
      _hintPrefetchAttemptedSinceFormalDispatch = false;
      if (identical(_hintPrefetchFlight, flight)) {
        _hintPrefetchFlight = null;
      }
    }

    try {
      final result = await _api
          .requestHint(
            sessionId: intentSessionId,
            requestId: requestId,
            profile: intentProfile,
            turns: intentTurns,
            expectedAiCount: intentAiCount,
            memorySummary: intentMemorySummary,
            continuationPartnerState: intentPartnerState,
            roundIndex: intentState.roundIndex,
            visiblePracticeThreadId: intentState.visiblePracticeThreadId,
            practiceMode: intentState.learningMode,
            quotedMomentRef: intentQuote.ref,
            quotedMomentFresh: intentQuote.fresh,
          )
          .timeout(_hintRequestTimeout);
      if (!result.hasCurrentQualitySchema) {
        throw PracticeGenerationFailedException(
          'practice_hint_quality_schema_mismatch',
        );
      }
      // 玩家要的提示成功拿到了：這個帳號算用過 Hint（預取走 [_runHintPrefetchAfterPersist]，不算）。
      _tellGuide((guide) => guide.hintDelivered());
      // 扣額重播要的資料，跟畫面能不能顯示分開（#173 主審第 2 輪第 1 項）：存成可還原的提示，
      // 只限畫面上出現過的那一份。
      final stale = _dropStaleHint(generation);
      final contextChanged = !stale && !intentQuoteAndOwnerCurrent();
      if (contextChanged || (stale && intentQuote.identity != null)) {
        // 從沒顯示過、而且可能跟現在畫面上的引用對不上：不存成可還原的提示，也不清在途 id（記憶體
        // 與手機都留著）。回到同一場同一輪再按，沿用這個 id，伺服器重播存好的那一份、不另扣。
        if (contextChanged) {
          _releaseHintLoadingForIntent(
            sessionId: intentSessionId,
            generation: generation,
          );
        }
        return;
      }
      if (stale) {
        // 沒帶引用的過期結果照舊（跟 main 一樣）：存成這一場這一輪的提示、清掉在途 id，不顯示，
        // 也不覆寫目前場次已同步的全域 usage；只有 current live response 能更新 remaining。
        final staleEnvelopePersisted = await _saveSuccessfulHintForIntent(
          sessionId: intentSessionId,
          aiCount: intentAiCount,
          requestId: requestId,
          result: result,
          appliedTurns: intentAppliedHintTurns,
        );
        if (staleEnvelopePersisted) _rotateHintRequestId(pending);
        return;
      }
      // 要顯示的：先填進畫面（跟上面的判斷之間沒有 await），再存成可還原的。存檔的這段時間轉圈
      // 不放：送出、拆解與再按提示都等存好（都看 isHintLoading）。
      final snapshot = PracticeSuccessfulHintSnapshot(
        aiCount: intentAiCount,
        result: result,
        qualitySchemaVersion: result.qualitySchemaVersion!,
        requestId: requestId,
      );
      _latestSuccessfulHint = snapshot;
      _latestSuccessfulHintIsDurable = false;
      state = state.copyWith(
        hintFailed: false,
        hasRetiredHintForCurrentTurn: false,
        hintReplies: result.replies,
        // 「本輪沒有可貼句」是合法結果不是失敗；live 路徑先前漏設這欄，
        // UI 只看得到「已產生 0 則提示」，被誤讀成產生失敗（2026-08-08）。
        hintNoPasteableReason: result.noPasteableReason,
        hintCoaching: result.coaching,
        hintUsedCount: result.hintUsedCount,
        hintLimitReached: result.hintUsedCount >= kMaxPracticeHintsPerRound,
      );
      final envelopePersisted = await _saveSuccessfulHintForIntent(
        sessionId: intentSessionId,
        aiCount: intentAiCount,
        requestId: requestId,
        result: result,
        appliedTurns: intentAppliedHintTurns,
      );
      if (envelopePersisted) {
        // The complete generated envelope is now durable. Only this boundary
        // may retire the request id; on save failure retry must replay it.
        _rotateHintRequestId(pending);
        if (identical(_latestSuccessfulHint, snapshot)) {
          _latestSuccessfulHintIsDurable = true;
        }
      }
      _releaseHintLoadingForIntent(
        sessionId: intentSessionId,
        generation: generation,
      );
      // 存檔的這段時間換了場、開了新的一輪或換了帳號：畫面上那份算顯示過（照樣存成可還原），但不寫進
      // 現在的場次、不同步額度（換帳號的另有 #176 的關卡擋）。
      if (_dropStaleHint(generation) || _ownerSafely() != intentOwner) return;
      await _persist();
      if (result.monthlyRemaining != null && result.dailyRemaining != null) {
        _onUsageSynced?.call(
          monthlyRemaining: result.monthlyRemaining!,
          dailyRemaining: result.dailyRemaining!,
        );
      }
    } on PracticeHintLimitException {
      _rotateHintRequestId(pending); // 4xx 明確拒絕 → rotate
      if (resultNotShown()) return;
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: false,
        hasRetiredHintForCurrentTurn: false,
        hintLimitReached: true,
        errorMessage: '這段練習的提示已用完，先試著用自己的話回覆看看。',
      );
    } on PracticeQuotaExceededException catch (e) {
      // A retired snapshot replacement may be supplementally charged against
      // its original ledger row. Quota/upgrade rejection releases that claim,
      // so retry must keep the exact same id even at the local 5/5 ceiling.
      if (!replacingRetiredHint) {
        _rotateHintRequestId(pending);
      }
      if (resultNotShown()) return;
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: false,
        hasRetiredHintForCurrentTurn: replacingRetiredHint,
        quotaExceeded: true,
        quotaExceededMonthly: e.isMonthly,
        errorMessage: e.message,
      );
    } on PracticeUpgradeRequiredException {
      if (!replacingRetiredHint) {
        _rotateHintRequestId(pending);
      }
      if (resultNotShown()) return;
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: false,
        hasRetiredHintForCurrentTurn: replacingRetiredHint,
        upgradeRequired: true,
        continueUpgradeRequired: false,
        errorMessage: '這個提示會消耗訊息額度，升級後就能繼續使用。',
      );
    } on PracticeModeLockedException {
      _rotateHintRequestId(pending); // 4xx 明確拒絕 → rotate
      if (resultNotShown()) return;
      // 同 sendMessage 的 409 分流：提示切回原模式，不標 sessionComplete。
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: false,
        hasRetiredHintForCurrentTurn: false,
        errorMessage: _practiceModeLockedMessage,
      );
    } on PracticeApiException catch (e) {
      if (e.message == 'practice_hint_stale') {
        if (_dropStaleHint(generation)) return;
        // Keep the exact stale id as a persistent fence. Minting a fresh id
        // against the locally stale transcript could generate and charge a
        // Hint for the wrong server turn. A successful chat response advances
        // aiReplyCount, naturally replaces the fingerprint, and clears this
        // process-local block.
        _hintRequiresConversationAdvance = true;
        if (resultNotShown()) return;
        state = state.copyWith(
          isHintLoading: false,
          hintFailed: false,
          errorMessage: _hintStaleConversationMessage,
        );
        return;
      }
      // 429＝server per-user 模型限流：沒打模型、沒扣費、沒占 latch，
      // id 保留供等待後重試（沿用同 id 可吃 server replay 去重）。
      if (e.status == 429) {
        if (resultNotShown()) return;
        state = state.copyWith(
          isHintLoading: false,
          hintFailed: true,
          errorMessage: e.message,
        );
        return;
      }
      // 403 practice_hint_in_flight＝原請求還在 server 跑（latch 占用中），
      // 不是明確拒絕：rotate 會把 id 從記憶體＋store 清掉，等原請求以舊 id
      // 寫入已扣費快照後，新 id 重試＝replay miss＝重新生成＝重複扣費。
      // 比照 429：id 保留，稍候重試沿用同 id 吃 server replay 去重。
      if (e.message == 'practice_hint_in_flight') {
        if (resultNotShown()) return;
        state = state.copyWith(
          isHintLoading: false,
          hintFailed: true,
          errorMessage: _hintApiErrorMessage(e.message),
        );
        return;
      }
      _rotateHintRequestId(pending); // 4xx 明確拒絕 → rotate
      if (resultNotShown()) return;
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: false,
        hasRetiredHintForCurrentTurn: false,
        errorMessage: _hintApiErrorMessage(e.message),
      );
    } on PracticeGenerationFailedException catch (e) {
      // 5xx／格式壞掉：id 保留，重試沿用（server 可靠 ledger 去重）。
      if (resultNotShown()) return;
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: true,
        errorMessage: _hintGenerationErrorMessage(
          e.message,
          failureReason: e.failureReason,
        ),
      );
    } on TimeoutException {
      // client 逾時：不 rotate requestId，重試沿用同 id——server 若已完成
      // 會 replay 同一份結果，不會重複扣額度。
      if (resultNotShown()) return;
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: true,
        errorMessage: '提示等太久沒回應，請再試一次（不會重複扣額度）。',
      );
    } catch (_) {
      // 網路失敗：id 保留，重試沿用。
      if (resultNotShown()) return;
      state = state.copyWith(
        isHintLoading: false,
        hintFailed: true,
        errorMessage: '提示暫時產生失敗，等一下再試。',
      );
    }
  }

  Future<void> endPractice() async {
    if (!state.canDebrief || _activeSendPipelineToken != null) return;
    // 私訊引用已經明說關了：拆解卡不帶（#173 主審第 1 輪 P2）。
    _dropCircleQuotesIfOff();
    final requestState = state;
    final requestSessionId = requestState.sessionId;
    final requestProfile = _profileDto();
    final requestTurns = _turnDtosForPrompt(requestState.messages);
    final requestMemorySummary = _memorySummaryForPrompt(requestState.messages);
    final requestPartnerState = _lastPartnerStateForPrompt(
      requestState.messages,
    );
    final requestAppliedHints = requestState.isAssistedLearningMode
        ? _appliedHintTurnsForPrompt(requestState.messages)
        : const <PracticeAppliedHintTurnDto>[];
    final generation = ++_debriefGeneration;
    state = state.copyWith(
      isDebriefing: true,
      ended: true,
      debriefFailed: false,
      debriefRetryable: true,
      errorMessage: null,
      quotaExceeded: false,
      trialBlock: PracticeTrialBlock.none,
      upgradeRequired: false,
      continueUpgradeRequired: false,
    );
    try {
      final debrief = await _api.requestDebrief(
        sessionId: requestSessionId,
        profile: requestProfile,
        turns: requestTurns,
        practiceMode: requestState.learningMode,
        memorySummary: requestMemorySummary,
        continuationPartnerState: requestPartnerState,
        roundIndex: requestState.roundIndex,
        visiblePracticeThreadId: requestState.visiblePracticeThreadId,
        appliedHintTurns: requestAppliedHints,
        // 只帶真的送出過的那則：引用列按 ✕ 取消、沒送出時不帶，不然教練會以為他回過那則貼文。
        quotedMomentRef: requestState.sentQuoteRef,
      );
      if (_isStaleDebrief(generation, requestSessionId)) return;
      if (!debrief.hasCurrentQualitySchema) {
        throw PracticeGenerationFailedException(
          'practice_debrief_quality_schema_mismatch',
        );
      }
      state = state.copyWith(
        isDebriefing: false,
        sessionComplete: true,
        debrief: debrief,
        hasRetiredDebrief: false,
      );
      final completedState = state;
      await _persist();
      // 歷史事件緊接在 session 落盤之後、transport 確認之前：confirm 若丟錯
      // 會進 catch，原本排在最後的寫入就會被跳過。append 自己 catch，不影響
      // 後續確認與清理，也不改 replay key 必須等落盤才退休的規則。
      final girl = completedState.girl;
      if (girl != null) {
        await _recordPracticeHistoryEvent(completedState, girl.profileId);
      }
      final debriefRequestId = debrief.idempotencyRequestId;
      if (debriefRequestId != null) {
        // Retire the transport replay key only after the card is durable. If
        // the app dies before this point, restart retry still replays the same
        // server result instead of consuming another debrief slot.
        await _api.confirmDebriefPersisted(
          sessionId: requestSessionId,
          requestId: debriefRequestId,
        );
      }
      await _clearAppliedHintTurnsForSession(requestSessionId);
      // Tier 2 批 1.5：首局練習完成漏斗事件（once-flag 去重，best-effort，
      // 不分模式——標準模式收操也算完成第一局）。
      unawaited(_funnelTracker.trackOnce('first_practice_completed'));
    } on PracticeQuotaExceededException catch (e) {
      if (_isStaleDebrief(generation, requestSessionId)) return;
      state = state.copyWith(
        isDebriefing: false,
        ended: true,
        debriefFailed: true,
        debriefRetryable: true,
        quotaExceeded: true,
        quotaExceededMonthly: e.isMonthly,
        errorMessage: e.message,
      );
    } on PracticeUpgradeRequiredException {
      if (_isStaleDebrief(generation, requestSessionId)) return;
      state = state.copyWith(
        isDebriefing: false,
        ended: true,
        debriefFailed: true,
        debriefRetryable: true,
        upgradeRequired: true,
        continueUpgradeRequired: false,
        errorMessage: '這個拆解會消耗訊息額度，升級後就能繼續使用。',
      );
    } on PracticeModeLockedException {
      if (_isStaleDebrief(generation, requestSessionId)) return;
      state = state.copyWith(
        isDebriefing: false,
        ended: true,
        debriefFailed: true,
        debriefRetryable: true,
        errorMessage: _practiceModeLockedMessage,
      );
    } on PracticeApiException catch (e) {
      if (_isStaleDebrief(generation, requestSessionId)) return;
      final debriefLimitReached = e.message == 'practice_debrief_limit';
      state = state.copyWith(
        isDebriefing: false,
        ended: true,
        sessionComplete: debriefLimitReached ? true : state.sessionComplete,
        debriefFailed: true,
        debriefRetryable: !debriefLimitReached,
        errorMessage: debriefLimitReached
            ? '這場練習的拆解次數已用完。'
            : e.status == 429
                ? e.message
                : _debriefApiErrorMessage(e.message),
      );
    } on PracticeGenerationFailedException catch (e) {
      if (_isStaleDebrief(generation, requestSessionId)) return;
      state = state.copyWith(
        isDebriefing: false,
        ended: true,
        debriefFailed: true,
        debriefRetryable: true,
        errorMessage: _debriefGenerationErrorMessage(
          e.message,
          failureReason: e.failureReason,
        ),
      );
    } catch (_) {
      if (_isStaleDebrief(generation, requestSessionId)) return;
      state = state.copyWith(
        isDebriefing: false,
        ended: true,
        debriefFailed: true,
        debriefRetryable: true,
        errorMessage: '網路不穩，拆解卡生成失敗，可以再按一次。',
      );
    }
  }

  /// 升級成付費後，試玩上限的錯誤已經不是事實，連同它帶的額度狀態一起清。
  void clearFreeTrialBlock() {
    if (state.trialBlock == PracticeTrialBlock.none) return;
    clearError();
  }

  void clearError() {
    state = state.copyWith(
      errorMessage: null,
      quotaExceeded: false,
      trialBlock: PracticeTrialBlock.none,
      upgradeRequired: false,
      continueUpgradeRequired: false,
      drawUpgradeRequired: false,
      drawQuotaExceeded: false,
    );
  }

  /// 開場前調整難度偏好：只換難度、保留目前這位對象（兩個控制各自獨立）。
  /// 送出第一則後鎖定（messages 非空即 no-op）；尚未翻牌（girl null）、首局鎖住時亦 no-op。
  /// 若目前是「翻好但未送出」的 draft 狀態，同步把難度寫回 draft。
  void setDifficultyPreference(PracticeDifficultyPreference preference) {
    if (!state.canEditSetup) return;
    final switched = preference != state.difficultyPreference;
    final resolved =
        _stateProfile().withDifficulty(preference, random: _random);
    // 換難度＝換開場條件：assisted（beginner／game）整組重設初始狀態，
    // 比照 setPracticeLearningMode 的形狀，避免 draft 還原殘留舊難度的
    // 分數欄位讓第一輪 seed 被污染；standard 維持全 null。
    final assisted = state.isAssistedLearningMode;
    state = state.copyWith(
      difficultyPreference: preference,
      difficulty: resolved.difficulty,
      difficultyLabel: resolved.difficultyLabel,
      temperatureScore: assisted
          ? initialPracticeTemperatureScore(resolved.difficulty)
          : null,
      temperatureBand: null, // UI 回落分數鏡像
      familiarityScore: assisted ? kInitialPracticeFamiliarityScore : null,
      relationshipStageLabel:
          assisted ? kInitialPracticeRelationshipStageLabel : null,
      lastTemperatureDelta: null,
      temperatureReason: null,
    );
    if (switched) {
      _tellGuide((guide) => guide.setupChosen(difficulty: preference));
    }
    final nextReset = state.drawNextResetAt;
    if (nextReset != null) {
      _saveDraftFromState(nextReset); // 草稿難度＋開場分數同步（pre-message）
    }
  }

  /// 本場送往 Edge 的對象 metadata：只送 allowlisted id（含 catalog-profile 身份）。
  List<PracticeTurnDto> _turnDtosForPrompt(List<PracticeMessage> messages) {
    final start = messages.length > kPracticePromptRecentTurns
        ? messages.length - kPracticePromptRecentTurns
        : 0;
    return messages
        .skip(start)
        .map((m) => PracticeTurnDto(role: m.role, text: m.text))
        .toList();
  }

  /// Applied-Hint indexes are stored against the full local transcript, while
  /// the Edge request only carries the recent prompt window. Rebase them to
  /// that window so server validation can bind each record to the exact sent
  /// user turn; hints outside the window are intentionally omitted.
  List<PracticeAppliedHintTurnDto> _appliedHintTurnsForPrompt(
    List<PracticeMessage> messages,
  ) {
    final start = messages.length > kPracticePromptRecentTurns
        ? messages.length - kPracticePromptRecentTurns
        : 0;
    return _appliedHintTurns
        .where((hint) =>
            hint.turnIndex >= start && hint.turnIndex < messages.length)
        .map((hint) => PracticeAppliedHintTurnDto(
              turnIndex: hint.turnIndex - start,
              type: hint.type,
              originalHintText: hint.originalHintText,
              sentText: hint.sentText,
              exact: hint.exact,
              hintRequestId: hint.hintRequestId,
              decision: hint.decision,
            ))
        .toList(growable: false);
  }

  PracticePartnerState? _lastPartnerStateForPrompt(
    List<PracticeMessage> messages,
  ) {
    for (final message in messages.reversed) {
      if (message.role != 'ai') continue;
      final mood = message.mood?.trim();
      if (mood == null || !_practicePartnerMoodValues.contains(mood)) {
        return null;
      }
      final innerThought = (message.innerThought ?? '')
          .replaceAll(
              _practiceRawImageFilenamePattern, '[image concept omitted]')
          .trim()
          .replaceAll(RegExp(r'\s+'), ' ');
      return PracticePartnerState(
        mood: mood,
        innerThought: _clipMemoryText(innerThought, 80),
      );
    }
    return null;
  }

  String? _memorySummaryForPrompt(List<PracticeMessage> messages) {
    final olderCount = messages.length - kPracticePromptRecentTurns;
    if (olderCount <= 0) return null;
    final olderMessages = messages.take(olderCount).toList(growable: false);
    final buffer = StringBuffer('更早對話摘要（自動節錄 $olderCount 則）：');
    for (final message in _memorySummarySample(olderMessages)) {
      final text = _compactMemoryText(message.text);
      if (text.isEmpty) continue;
      final speaker = message.role == 'user' ? '你' : '她';
      buffer.write('$speaker：${_clipMemoryText(text, 48)}；');
      if (buffer.length >= kPracticeMemorySummaryMaxChars) break;
    }
    final summary = _clipMemoryText(
      buffer.toString(),
      kPracticeMemorySummaryMaxChars,
    );
    return summary.trim().isEmpty ? null : summary;
  }

  Iterable<PracticeMessage> _memorySummarySample(
    List<PracticeMessage> olderMessages,
  ) {
    if (olderMessages.length <= 24) return olderMessages;
    return [
      ...olderMessages.take(8),
      ...olderMessages.skip(olderMessages.length - 16),
    ];
  }

  String _compactMemoryText(String text) => text
      .replaceAll(_practiceRawImageFilenamePattern, '[image concept omitted]')
      .trim()
      .replaceAll(RegExp(r'\s+'), ' ');

  String _clipMemoryText(String text, int maxChars) {
    if (text.length <= maxChars) return text;
    if (maxChars <= 3) return text.substring(0, maxChars);
    return '${text.substring(0, maxChars - 3)}...';
  }

  PracticeProfileDto _profileDto() {
    final girl = state.girl!;
    return PracticeProfileDto(
      personaId: state.personaId,
      difficulty: state.difficulty,
      profileId: girl.profileId,
      nameId: girl.nameId,
      professionId: girl.professionId,
      photoId: girl.photoId,
    );
  }

  /// 把目前「翻好但未送出第一則」的狀態寫成 draft（不寫進 recent sessions）。
  Future<void> _saveDraftFromState(String nextResetAtIso) async {
    final s = state;
    final girl = s.girl;
    if (girl == null) return;
    final nextReset = DateTime.tryParse(nextResetAtIso);
    if (nextReset == null) return;
    await _draftStore.save(PracticeDrawDraft(
      sessionId: s.sessionId,
      visiblePracticeThreadId: s.visiblePracticeThreadId ?? s.sessionId,
      roundIndex: s.roundIndex,
      profileId: girl.profileId,
      personaId: s.personaId,
      difficulty: s.difficulty,
      difficultyPreference: s.difficultyPreference,
      freeAllowance: s.drawFreeAllowance ?? 0,
      freeUsed: s.drawFreeUsed ?? 0,
      freeRemaining: s.drawFreeRemaining ?? 0,
      extraCostMessages: s.drawExtraCost ?? 0,
      extraRemaining: s.drawExtraRemaining,
      learningMode: s.learningMode,
      temperatureScore: s.isAssistedLearningMode ? s.temperatureScore : null,
      familiarityScore: s.isAssistedLearningMode ? s.familiarityScore : null,
      relationshipStageLabel:
          s.isAssistedLearningMode ? s.relationshipStageLabel : null,
      firstSetupLocked: s.firstSetupLocked,
      nextResetAt: nextReset,
      createdAt: s.createdAt,
    ));
  }

  Future<void> _persist() async {
    final s = state;
    final girl = s.girl;
    if (girl == null) return; // 防呆：未翻牌不持久化
    await _repo.save(PracticeSession(
      id: s.sessionId,
      createdAt: s.createdAt,
      messages: s.messages,
      aiReplyCount: s.aiReplyCount,
      debriefSummary: s.debrief?.summary,
      debriefStrengths: s.debrief?.strengths ?? const [],
      debriefWatchouts: s.debrief?.watchouts ?? const [],
      debriefSuggestedLine: s.debrief?.suggestedLine,
      debriefVibe: s.debrief?.vibe,
      debriefDateChance: s.debrief?.dateChance,
      debriefDateChanceReason: s.debrief?.dateChanceReason,
      debriefNextInviteMove: s.debrief?.nextInviteMove,
      debriefGamePhaseReached: s.debrief?.gameBreakdown?.phaseReached,
      debriefGameMissedVariable: s.debrief?.gameBreakdown?.missedVariable,
      debriefGameFailureState: s.debrief?.gameBreakdown?.failureState,
      debriefGameNextFirstLine: s.debrief?.gameBreakdown?.nextFirstLine,
      debriefGameInviteDirection: s.debrief?.gameBreakdown?.inviteDirection,
      debriefQualitySchemaVersion: s.debrief?.qualitySchemaVersion,
      personaId: s.personaId,
      personaLabel: s.personaLabel,
      difficulty: s.difficulty,
      difficultyLabel: s.difficultyLabel,
      visiblePracticeThreadId: s.visiblePracticeThreadId,
      roundIndex: s.roundIndex,
      profileId: girl.profileId,
      practiceMode: s.learningMode.wireName,
      temperatureScore: s.isAssistedLearningMode ? s.temperatureScore : null,
      familiarityScore: s.isAssistedLearningMode ? s.familiarityScore : null,
      relationshipStageLabel:
          s.isAssistedLearningMode ? s.relationshipStageLabel : null,
      hintUsedCount: s.isAssistedLearningMode ? s.hintUsedCount : null,
      // _persist 以 state 重建整列，state 不帶 closed；不保留既有值的話，
      // close 後才完成的 in-flight 訊息會把這局又翻回 open（R1 主審殘餘風險）。
      closed: _repo.getById(s.sessionId)?.closed ?? false,
      firstSetupLocked: s.firstSetupLocked,
      threadCompletedTurns: s.threadCompletedTurns,
      difficultyPreferenceName: s.difficultyPreference.name,
    ));
  }

  /// 案2：練習溫度歷史事件（best-effort：失敗只 debugPrint 絕不 rethrow，
  /// 收操流程完全不受影響）。只掛 endPractice 的 debrief 成功路徑——
  /// 每局收操記一筆終溫；局中 _persist（送訊息/hint）絕不寫，避免同局多筆。
  /// 只在輔助模式且 temperatureScore 有值時寫——
  /// 標準模式三元組全 null，是畫不出來的空點（設計拍板）。
  ///
  /// id 固定為 `practice:<sessionId>`：repository 以 id 覆寫，同一場再寫一次
  /// 也不會多一筆；續同一位是新 sessionId，所以會是新的一點。另存本輪已解析
  /// 難度、模式、AI 回覆數與 session id（當下快照，日後換難度不回寫舊紀錄）。
  Future<void> _recordPracticeHistoryEvent(
    PracticeChatState s,
    String profileId,
  ) async {
    final history = _historyRepository;
    if (history == null) return;
    final temperature = s.isAssistedLearningMode ? s.temperatureScore : null;
    if (temperature == null) return;
    try {
      await history.append(AnalysisHistoryEvent.practice(
        id: AnalysisHistoryEvent.practiceEventId(s.sessionId),
        createdAt: DateTime.now(),
        profileId: profileId,
        roundIndex: s.roundIndex,
        temperatureScore: temperature,
        familiarityScore: s.isAssistedLearningMode ? s.familiarityScore : null,
        relationshipStageLabel:
            s.isAssistedLearningMode ? s.relationshipStageLabel : null,
        practiceDifficulty: _resolvedDifficultyForHistory(s.difficulty),
        aiReplyCount: s.aiReplyCount,
        practiceMode: s.learningMode.wireName,
        practiceSessionId: s.sessionId,
      ));
    } catch (e) {
      debugPrint('AnalysisHistory practice append failed: $e');
    }
  }

  /// 只存三個合法解析值；其他（理論上不會出現的 random／未知）存 null，
  /// 讓讀取端顯示「未記錄」而不是被 label fallback 當成一般難度。
  static String? _resolvedDifficultyForHistory(String difficulty) {
    return switch (difficulty) {
      'easy' || 'normal' || 'challenge' => difficulty,
      _ => null,
    };
  }
}

const _hintGenericErrorMessage = '提示暫時產生失敗，等一下再試。';
const _hintStaleConversationMessage = '對話進度已往前，請先送出一則訊息同步，再取提示。';
const _debriefGenericErrorMessage = '拆解卡生成失敗，可以再按一次。';
const _debriefServiceUnavailableMessage = '拆解服務暫時無法使用，請稍後再試。';

// 2026-08-06 W3 Task 3.3：server 判定「重按也一樣」時不再引導無效重試。
// 這裡刻意不端任何保底提示／保底拆解——假的教練建議比誠實說產不出來更糟。
const _hintContentFailureMessage = '這一輪的提示產不出來，再按一次多半也一樣。先用自己的話回一句，或直接看教練拆解。';
const _debriefContentFailureMessage = '這一局的拆解卡這次產不出來，再按一次多半也一樣。';

/// 409 practice_mode_locked 共用文案（chat / hint 兩路徑同文案）。
const _practiceModeLockedMessage = '這位陪練女孩這一輪已用另一種模式進行中，請切回原本的模式繼續';

String _hintApiErrorMessage(String code) {
  switch (code) {
    case 'practice_hint_in_flight':
      return '提示正在產生中，等一下再試。';
    case 'invalid_hint_no_ai_turns':
    case 'invalid_hint_last_turn_must_be_ai':
    case 'practice_session_not_started':
      return '要等對方回覆後，才能請 Hint。';
    case 'practice_hint_beginner_only':
    case 'practice_mode_locked':
      return '這場不是新手模式，下一場切到新手模式再用 Hint。';
    case 'practice_hint_not_ready':
      return '提示服務正在更新中，請稍後再試。';
    default:
      return _hintGenericErrorMessage;
  }
}

String _hintGenerationErrorMessage(String code, {String? failureReason}) {
  switch (code) {
    case 'practice_hint_not_ready':
      return '提示服務正在更新中，請稍後再試。';
    default:
      return failureReason == 'content'
          ? _hintContentFailureMessage
          : _hintGenericErrorMessage;
  }
}

String _debriefApiErrorMessage(String code) {
  switch (code) {
    case 'practice_debrief_in_flight':
      return '拆解還在完成中，請稍等幾秒再試。';
    case 'practice_session_not_started':
      return _debriefGenericErrorMessage;
    default:
      return _debriefGenericErrorMessage;
  }
}

String _debriefGenerationErrorMessage(String code, {String? failureReason}) {
  switch (code) {
    case 'practice_learning_not_ready':
    case 'config_missing':
      return _debriefServiceUnavailableMessage;
    default:
      return failureReason == 'content'
          ? _debriefContentFailureMessage
          : _debriefGenericErrorMessage;
  }
}

// ── providers ────────────────────────────────────────────────────────

/// Free 試玩場次（ADR #62）。只有 Free 才查，失敗當作不顯示：場次資訊寧缺勿誤，
/// 真正的擋下由伺服器決定。
final practiceFreeTrialStatusProvider =
    FutureProvider.autoDispose<PracticeFreeTrialStatus?>((ref) async {
  final isFreeUser = ref.watch(
    subscriptionProvider.select((subscription) => subscription.isFreeUser),
  );
  if (!isFreeUser) return null;
  try {
    return await ref
        .read(practiceChatApiServiceProvider)
        .fetchFreeTrialStatus();
  } catch (_) {
    return null;
  }
});

final practiceChatApiServiceProvider = Provider<PracticeChatApiService>((ref) {
  return PracticeChatApiService(
    pendingDebriefStore: ref.read(practicePendingDebriefStoreProvider),
  );
});

final practiceSessionRepositoryProvider =
    Provider<PracticeSessionRepository>((ref) {
  return PracticeSessionRepository(StorageService.practiceSessionsBox);
});

/// SR 限定翻牌券狀態（server 為真相源，2026-08-08 拍板）。free 不打 API（直接
/// eligible false，省冷啟動請求）；premium 走 ensure（冪等 grant 兼查詢，既有
/// 訂閱者首次自然回溯補發）。watch 訂閱狀態：購買成功 isPremium 翻轉即自動
/// 重查（paywall 不必另打）。券抽完成後由 UI ref.invalidate 刷新。
/// 讀取失敗＝AsyncError → UI 收起金券入口（fail-quiet，券是 bonus 非主流程）。
final srTicketStatusProvider =
    AsyncNotifierProvider<SrTicketStatusNotifier, SrTicketStatus>(
  SrTicketStatusNotifier.new,
);

class SrTicketStatusNotifier extends AsyncNotifier<SrTicketStatus> {
  @override
  Future<SrTicketStatus> build() async {
    final isPremium =
        ref.watch(subscriptionProvider.select((s) => s.isPremium));
    if (!isPremium) {
      return (eligible: false, granted: false, consumed: false);
    }
    return ref
        .read(practiceChatApiServiceProvider)
        .ensureSubscriptionSrTicket();
  }
}

/// 翻牌草稿本地存取（JSON 存進加密 settings box，不新增 Hive typeId）。
final practiceDrawDraftStoreProvider = Provider<PracticeDrawDraftStore>((ref) {
  return HivePracticeDrawDraftStore(StorageService.settingsBox);
});

/// 在途 hint requestId 本地存取（JSON 存進加密 settings box）。controller 是
/// autoDispose，靠它讓失敗未 rotate 的 requestId 活過重建，server 才能 replay
/// 已扣費的結果不雙扣。
final practicePendingHintStoreProvider =
    Provider<PracticePendingHintStore>((ref) {
  // box getter 延遲取用：box 沒開的環境（headless／widget 測試）只退化成
  // 不持久化，不在 provider 建構期丟例外。
  return HivePracticePendingHintStore(() => StorageService.settingsBox);
});

/// 在途 debrief requestId 本地存取；只保存 payload SHA-256 digest，不保存逐字稿。
/// 讓 response 遺失後的 retry 即使跨 App 重啟也能吃 server replay，不重複計次。
final practicePendingDebriefStoreProvider =
    Provider<PracticePendingDebriefStore>((ref) {
  return HivePracticePendingDebriefStore(() => StorageService.settingsBox);
});

/// Hint 套用後的結構化判局脈絡。與 pending debrief 相同，寫入既有加密
/// settings box，但使用獨立 JSON key，避免新增 Hive adapter migration。
final practiceAppliedHintStoreProvider =
    Provider<PracticeAppliedHintStore>((ref) {
  return HivePracticeAppliedHintStore(() => StorageService.settingsBox);
});

/// 在途翻牌 requestId 本地存取（JSON 存進加密 settings box）。讓翻牌失敗
/// 未 rotate 的 requestId 活過 autoDispose 重建，server 才能 replay 已入帳
/// 的抽卡結果不雙扣。
final practicePendingDrawStoreProvider =
    Provider<PracticePendingDrawStore>((ref) {
  return HivePracticePendingDrawStore(() => StorageService.settingsBox);
});

/// 是不是網頁版；測試改不了 [kIsWeb]，從這裡換。
final practiceIsWebProvider = Provider<bool>((ref) => kIsWeb);

/// 還沒收到回覆的第一則（#269 第 1 項）：讓回覆遺失的那一場活過離開聊天與重開 App，再送不會多扣。一個資料主人一份
/// （[PracticeDataAccess.ownerId]）。網頁版不記，見 [NoopPracticePendingFirstSendStore]。
final practicePendingFirstSendStoreProvider =
    Provider.family<PracticePendingFirstSendStore, String?>(
  (ref, ownerId) => ref.watch(practiceIsWebProvider)
      ? const NoopPracticePendingFirstSendStore()
      : HivePracticePendingFirstSendStore(
          () => StorageService.settingsBox,
          ownerId: ownerId,
        ),
);

/// 練習室本機資料的世代（[StorageService.practiceDataEpoch]，#174；#176 主審第 1 輪改成練習室專用）：聊天控制器
/// 建立時記下來，之後練習室的本機資料清過（登出、換帳號、刪帳號），這個控制器還在路上的工作就不再讀寫手機
/// （[PracticeLocalDataFence]）。只清練習室不會動到其他功能的世代（例如任務卡「再調一下」）。
final practiceLocalDataEpochProvider = Provider<int Function()>((ref) {
  return () => StorageService.practiceDataEpoch;
});

/// 練習室資料關卡（#176 主審第 1 輪 P1-1、P1-2）：記著「手機上這份練習資料是哪個帳號的」，跟現在登入的人對不上
/// 就先清、清成功才放行，見 [PracticeDataGate]。App 啟動時由 `main.dart` 掛上；沒有掛上的環境（測試）當作一直
/// 放行、沒有資料主人（[PracticeDataGate.unmanaged]）。
final practiceDataGateProvider = Provider<PracticeDataGateHandle>((ref) {
  return PracticeDataGate.active ?? PracticeDataGate.unmanaged;
});

/// 資料關卡現在的狀態（放行、整理中、清不掉、沒有人登入）。聊天控制器、「最近練習」與練習室畫面都聽它：
/// 狀態一變就整個重建，上一個帳號的東西不留在記憶體與畫面上。
final practiceDataAccessProvider =
    StateNotifierProvider<PracticeDataAccessNotifier, PracticeDataAccess>(
        (ref) {
  return PracticeDataAccessNotifier(ref.watch(practiceDataGateProvider));
});

class PracticeDataAccessNotifier extends StateNotifier<PracticeDataAccess> {
  PracticeDataAccessNotifier(PracticeDataGateHandle gate) : super(gate.access) {
    _subscription = gate.changes.listen((access) {
      if (mounted) state = access;
    });
  }

  late final StreamSubscription<PracticeDataAccess> _subscription;

  @override
  void dispose() {
    unawaited(_subscription.cancel());
    super.dispose();
  }
}

/// 送出那一刻的登入狀態：帳號與權杖取自同一份 session（#176 主審第 1 輪 P1-4）。測試換成假的。
final practiceSessionCredentialsProvider =
    Provider<PracticeSessionCredentials? Function()>((ref) {
  return currentPracticeSessionCredentials;
});

/// 帶著指定權杖送出 practice-chat（#176 主審第 1 輪 P1-4）。測試換成假的。
final practiceAuthorizedInvokerProvider =
    Provider<PracticeAuthorizedInvoker>((ref) {
  return defaultPracticeAuthorizedInvoker;
});

/// 做出一個聊天控制器自己的 API：[guard] 是這個控制器送出前要過的關，[pendingDebriefStore] 是它看得到的
/// 拆解卡待重送紀錄。
typedef PracticeControllerApiFactory = PracticeChatApiService Function(
  PracticeRequestGuard guard,
  PracticePendingDebriefStore pendingDebriefStore,
);

/// 每個聊天控制器自己的 API（#176 主審第 1 輪 P1-4）：每一個請求送出前都過 [PracticeRequestGuard]，控制器
/// 過期或登入的不是資料主人就不送；送的話帶資料主人那一份登入狀態的權杖。共用的 [practiceChatApiServiceProvider]
/// 留給圖鑑、生活圈這些不帶練習對話的請求。測試用假的 API 時把這裡整個換掉。
final practiceControllerApiFactoryProvider =
    Provider<PracticeControllerApiFactory>((ref) {
  final send = ref.watch(practiceAuthorizedInvokerProvider);
  return (guard, pendingDebriefStore) => PracticeChatApiService(
        invoker: guard.bind(send),
        pendingDebriefStore: pendingDebriefStore,
      );
});

/// 登入者 id 的正規化：null、空字串、只有空白都當成未登入（null）。生活圈拿登入者比對
/// 「這份內容是誰的」，空白的 id 不能變成一個永遠對不上的帳號（#138 主審第 2 輪 P3）。
String? practiceOwnerId(String? raw) =>
    raw == null || raw.trim().isEmpty ? null : raw;

/// 記得 build 那一次載入回來了沒（#141 主審 P2）。
///
/// Riverpod 不會因為手動設定 state 就放棄 build 的 Future：第一次載入還在路上時另外重整，
/// 重整先回來、build 後回來，build 的結果（舊的、失敗或逾時）會蓋掉比較新的重整結果。
/// 所以 build 還沒回來時，重整不另外打一次，等它回來就好（[pending]）。
class PracticeBuildTracker {
  int _token = 0;
  int? _pending;

  /// 包住 build 的載入。被新的 build 取代時（例如換帳號），舊的那次回來不會清掉新的
  /// 那次的標記。
  Future<T> track<T>(Future<T> load) async {
    final token = ++_token;
    _pending = token;
    try {
      return await load;
    } finally {
      if (_pending == token) _pending = null;
    }
  }

  /// build 的載入還沒回來。
  bool get pending => _pending != null;
}

/// 重整時 build 還沒回來：等 [future] 結束就好，成功失敗都交給 build 寫進 state（下拉
/// 重整的轉圈只要等到它結束）。
Future<void> practiceAwaitPendingBuild<T>(Future<T> future) async {
  try {
    await future;
  } catch (_) {
    // build 失敗時 state 已經是 AsyncError，畫面顯示重試；這裡不再丟。
  }
}

/// 圖鑑歸屬帳號：登入者換人／登出時整份重抓（比照 conversation／chat_quiz）。
/// 空白的 id 在這裡就當成 null（[practiceOwnerId]）。
final practiceCollectionOwnerProvider = StreamProvider<String?>(
  (ref) => practiceOwnerChanges(
    currentUserId: () => SupabaseService.currentUser?.id,
    authStateChanges: () => SupabaseService.authStateChanges,
  ),
);

/// [practiceCollectionOwnerProvider] 的內容：先給現在登入的帳號，之後跟著登入狀態的事件走。
///
/// 登入狀態的串流出錯：記下來就好，帳號維持原樣（同練習室資料關卡 `PracticeDataGate.start`）。權杖更新連不上時，
/// gotrue 送進串流的是錯誤，人還登入著；真的登出、登入被撤銷，另外會有 signedOut 事件。錯誤往下傳的話，練習室每一頁
/// 都會跟著變成讀取失敗：動態載好的內容被換成「連不上」，按重試也不會送出請求，要等權杖更新成功才恢復。
@visibleForTesting
Stream<String?> practiceOwnerChanges({
  required String? Function() currentUserId,
  required Stream<AuthState> Function() authStateChanges,
}) async* {
  yield practiceOwnerId(currentUserId());
  yield* authStateChanges().handleError((Object error) {
    debugPrint('Practice owner: auth error: $error');
  }).map((authState) => practiceOwnerId(authState.session?.user.id));
}

/// 現在登入的帳號（[practiceCollectionOwnerProvider] 的值，[practiceOwnerId] 正規化過）；還沒有值、讀不到都
/// 當作沒有人登入。
String? practiceSignedInOwner(WidgetRef ref) {
  try {
    return practiceOwnerId(
      ref.read(practiceCollectionOwnerProvider).valueOrNull,
    );
  } catch (_) {
    return null;
  }
}

/// 生活圈的動作（按讚、回報、靜音、私訊）開始時，畫面上那份資料是 [owner] 讀的：現在登入的還是他才往下做
/// （#243）。換了帳號、登出、讀不到登入者都不做；同一個帳號重新登入不擋（資料與帳號都是他）。
bool practiceStillSignedInAs(WidgetRef ref, String? owner) =>
    owner != null && practiceSignedInOwner(ref) == owner;

/// 一份圖鑑收藏，連同它是哪個帳號讀的（#186 第 7 件）。
///
/// Riverpod 重新讀取（換帳號、同一個帳號的登入狀態更新）或讀取失敗時，會把上一份留著當「舊值」。換了帳號的
/// 話，那一份是上一個帳號的：不能拿來顯示，也不能在上面加卡。要用之前先比對 [owner]
/// （[practiceCollectionForOwner]、[practiceCurrentCollectionProvider]）。
@immutable
class PracticeCollection {
  const PracticeCollection({required this.owner, required this.profileIds});

  /// 未登入：空的一份，不屬於任何帳號。
  static const signedOut =
      PracticeCollection(owner: null, profileIds: <String>{});

  /// 讀這一份時登入的帳號（[practiceOwnerId] 正規化過）；null＝未登入。
  final String? owner;

  /// 已解鎖的 profileId。
  final Set<String> profileIds;
}

/// 已解鎖 profileId 集合（角色圖鑑）。**唯一真相源是 server 的翻牌事件**：
/// client 不留任何本機副本。原本存在裝置本機（append-only、跨帳號、還被
/// 「還原舊場」偷偷 seed），刪帳號清得掉磁碟卻清不掉這份常駐快取，帳號與
/// 圖鑑必然對不上（2026-08-13 ADR #40 的已知未解，本次收掉）。
///
/// 每一份都帶著讀它時登入的帳號（[PracticeCollection.owner]）：畫面與加卡只用現在登入的帳號那一份
/// （[practiceCurrentCollectionProvider]，#186 第 7 件）。
class PracticeCollectionNotifier extends AsyncNotifier<PracticeCollection> {
  /// 每次 build 或重整就加一：重整回來時世代對不上就丟掉。等的期間換了帳號（重建會加
  /// 世代），前一個帳號的圖鑑不能蓋掉新帳號的（私訊按鈕靠它決定要不要出現）。
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  /// 抽到了、伺服器那邊已經記下的解鎖：profileId → 確認那一刻最新一次讀取的世代（#186 第 7 件主審第 1 輪 P2）。
  ///
  /// 那次讀取拍的快照可能早於這一抽，回來時把它併進去，剛抽到的卡才不會又變回鎖住：換了帳號、新帳號的還在讀時
  /// 翻到卡，[add] 沒有一份可以加，只能靠這裡；同一個帳號重新讀取中翻到卡也一樣，不然晚回的舊快照會蓋掉它。之後才
  /// 開始的讀取，伺服器那邊已經有這張了，不再併。換了帳號一定會重新讀取、世代往上加，上一個帳號的解鎖不會併進新帳號
  /// 的那一份。只記 profileId（最多整個圖鑑那麼多），不用清。
  final Map<String, int> _confirmedUnlocks = {};

  @override
  Future<PracticeCollection> build() {
    final generation = ++_generation;
    return _builds.track(_load(generation));
  }

  Future<PracticeCollection> _load(int generation) async {
    final owner = practiceOwnerId(
      await ref.watch(practiceCollectionOwnerProvider.future),
    );
    // 未登入不抓、也不沿用上一個帳號的集合。
    if (owner == null) return PracticeCollection.signedOut;
    final profileIds = await ref
        .read(practiceChatApiServiceProvider)
        .fetchPracticeCollection()
        .timeout(kPracticeCollectionRequestTimeout);
    return PracticeCollection(
      owner: owner,
      profileIds: _withUnlocksConfirmedSince(generation, profileIds),
    );
  }

  /// 把 [generation] 這次讀取開始之後才確認的解鎖併進它讀到的快照（見 [_confirmedUnlocks]）。
  Set<String> _withUnlocksConfirmedSince(int generation, Set<String> fetched) {
    final confirmedLater = [
      for (final unlock in _confirmedUnlocks.entries)
        if (unlock.value >= generation) unlock.key,
    ];
    return confirmedLater.isEmpty ? fetched : {...fetched, ...confirmedLater};
  }

  /// 翻牌成功即時 +1（樂觀）。尚未載到集合時不硬造一份只有一張卡的圖鑑，
  /// 交給下次 [refresh]／重建向 server 對帳。換了帳號、新帳號的還在讀（或讀不到）時，留著的是上一個帳號的
  /// 那一份，也當成還沒載到，不在上面加（#186 第 7 件）。不管加不加得上去，都先記下來，還在路上的讀取回來時
  /// 併進去（[_confirmedUnlocks]）。
  void add(String profileId) {
    if (profileId.isEmpty) return;
    _confirmedUnlocks[profileId] = _generation;
    final current = practiceCollectionForOwner(
      state,
      practiceOwnerId(ref.read(practiceCollectionOwnerProvider).valueOrNull),
    ).valueOrNull;
    if (current == null || current.profileIds.contains(profileId)) return;
    state = AsyncData(
      PracticeCollection(
        owner: current.owner,
        profileIds: {...current.profileIds, profileId},
      ),
    );
  }

  /// 重新向 server 對帳（連不上時的重試）。build 還沒回來就等它（#141 主審 P2）；回來時
  /// 世代對不上（換了帳號、或又重整了一次）就丟掉。
  Future<void> refresh() async {
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final generation = ++_generation;
    // ref 一律在等網路之前讀：等的期間換了帳號，Riverpod 不准再用 ref。
    final api = ref.read(practiceChatApiServiceProvider);
    final next = await AsyncValue.guard(() async {
      final owner = practiceOwnerId(
        await ref.read(practiceCollectionOwnerProvider.future),
      );
      if (owner == null) return PracticeCollection.signedOut;
      final profileIds = await api
          .fetchPracticeCollection()
          .timeout(kPracticeCollectionRequestTimeout);
      return PracticeCollection(
        owner: owner,
        profileIds: _withUnlocksConfirmedSince(generation, profileIds),
      );
    });
    if (generation != _generation) return;
    state = next;
  }
}

final practiceCollectionProvider =
    AsyncNotifierProvider<PracticeCollectionNotifier, PracticeCollection>(
  PracticeCollectionNotifier.new,
);

/// 只留 [owner] 的那一份圖鑑（#186 第 7 件；同生活圈的 `circleFeedStateFor`）。
///
/// 留著的上一份是 [owner] 的（同一個帳號的登入狀態更新後重新讀取）就照舊用：重新讀取中照常顯示，讀不到時
/// 先顯示上次的收藏（#143 主審 P2）。是別的帳號的（換了帳號）就丟掉：讀取中當成還沒有任何一份，讀不到就只
/// 剩錯誤，標題、格子、私訊按鈕與加卡都不會拿到上一個帳號的收藏。
AsyncValue<PracticeCollection> practiceCollectionForOwner(
  AsyncValue<PracticeCollection> collection,
  String? owner,
) {
  final value = collection.valueOrNull;
  if (value == null || value.owner == owner) return collection;
  if (collection.hasError && !collection.isLoading) {
    return collection.unwrapPrevious();
  }
  return const AsyncLoading<PracticeCollection>();
}

/// 現在登入的帳號的圖鑑（#186 第 7 件）：[practiceCollectionProvider] 經過 [practiceCollectionForOwner]。
/// 畫面上的標題、格子、狀態列、私訊按鈕，以及翻牌時拍下的收藏都看這一個；重試與等讀完才直接用
/// [practiceCollectionProvider]。
final practiceCurrentCollectionProvider =
    Provider<AsyncValue<PracticeCollection>>((ref) {
  final owner = practiceOwnerId(
    ref.watch(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
    ),
  );
  return practiceCollectionForOwner(
    ref.watch(practiceCollectionProvider),
    owner,
  );
});

/// 模擬社群動態 feed。與 [PracticeCollectionNotifier] 同一套帳號歸屬語義：
/// 綁 [practiceCollectionOwnerProvider]，換帳號／登出時整份重抓、未登入回空。
///
/// **v1 不做離線快取（D7）**：不碰 Hive、不留本機副本，每次進畫面打 API。
/// 少一組「帳號歸屬與刪帳號清除」的正確性負擔（高風險區），也與
/// [practiceCollectionProvider] 一致（2026-08-13 ADR #40 刻意收掉本機副本）。
class PracticeMomentsNotifier
    extends AutoDisposeAsyncNotifier<List<PracticeMomentPost>> {
  /// 每次重新載入就加一：下拉重整回來時世代對不上就丟掉（生活圈 #138 主審第 1 輪
  /// P1，同一個形狀）。等的期間換了帳號，前一個帳號的貼文不能蓋掉新帳號的。
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  @override
  Future<List<PracticeMomentPost>> build() {
    _generation++;
    return _builds.track(_load(read: false));
  }

  /// 下拉重整／錯誤重試。失敗時 state 轉 AsyncError，畫面顯示重試
  /// （絕不吞成空 feed 假裝她們今天沒發文）。
  ///
  /// 從錯誤重試時不帶前一個值：換帳號後載入失敗的 AsyncError 裡留著前一個帳號的
  /// 貼文，帶過去會在重試中把它們顯示出來。
  ///
  /// 第一次載入還沒回來時不另外打一次，等它回來就好：不然它晚回來會蓋掉重整的結果
  /// （#141 主審 P2，同一個形狀）。
  Future<void> refresh() async {
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final generation = ++_generation;
    state = state.hasError
        ? const AsyncLoading<List<PracticeMomentPost>>()
        : const AsyncLoading<List<PracticeMomentPost>>().copyWithPrevious(
            state,
          );
    final next = await AsyncValue.guard(() => _load(read: true));
    if (generation != _generation) return;
    state = next;
  }

  /// build 與 refresh 的唯一取資料路徑，兩邊都必然吃到 timeout——
  /// 拆成兩份實作的話，補了一邊漏另一邊正是複審 P1 的形狀。
  /// [read] 區分 watch／read：build 要 watch owner 才能在換帳號時重建。
  ///
  /// watch 用 `selectAsync`，只在登入者換人（含登出）時重建：token 更新會再送同一個
  /// id，不必整頁重抓；畫面也因此可以把「重建中」當成換了帳號，不顯示前一個帳號的貼文。
  Future<List<PracticeMomentPost>> _load({required bool read}) async {
    final owner = read
        ? await ref.read(practiceCollectionOwnerProvider.future)
        : await ref.watch(
            practiceCollectionOwnerProvider.selectAsync((id) => id),
          );
    // 未登入不抓、也不沿用上一個帳號的 feed。
    if (owner == null || owner.trim().isEmpty) {
      return const <PracticeMomentPost>[];
    }
    return ref
        .read(practiceChatApiServiceProvider)
        .fetchPracticeMoments()
        .timeout(kPracticeMomentsRequestTimeout);
  }
}

/// **autoDispose（2026-08-24 複審 P2）**：D7 說好「每次進畫面打 API」，
/// 常駐 provider 會讓離頁再回來仍吃舊資料，只有手動下拉才更新——那不是
/// 「不做快取」，是換了個地方做快取。autoDispose 讓最後一個監聽者離開時
/// 丟棄狀態，下次進頁重新 build＝重新打一次 API。
final practiceMomentsProvider = AsyncNotifierProvider.autoDispose<
    PracticeMomentsNotifier, List<PracticeMomentPost>>(
  PracticeMomentsNotifier.new,
);

/// 目前已知的解鎖集合；還沒有任何一份（第一次讀取中、讀不到）時是空集合，換了帳號也不沿用上一個帳號的
/// （#186 第 7 件）。畫格子用它，「載入中還是連不上」由畫面直接看 [practiceCurrentCollectionProvider] 的
/// AsyncValue。
final practiceUnlockedProfileIdsProvider = Provider<Set<String>>((ref) {
  return ref.watch(practiceCurrentCollectionProvider).valueOrNull?.profileIds ??
      const <String>{};
});

/// 已解鎖數（只數 catalog 內成員，避免髒資料把 N 撐超過 catalog 長度）。
final unlockedPracticeGirlCountProvider = Provider<int>((ref) {
  final unlocked = ref.watch(practiceUnlockedProfileIdsProvider);
  return practiceGirlProfiles
      .where((p) => unlocked.contains(p.profileId))
      .length;
});

/// 生活圈私訊引用的記憶（只在記憶體、最多 [PracticeChatQuoteMemory.maxSessions] 場）：
/// 同一場離開聊天再回來，之後每一則照樣帶引用、引用卡也還在。換帳號或登出就整份丟掉，
/// 下一個帳號不會沿用上一個帳號回過哪則貼文。App 重開就沒了（9.2 第 2 點只要求同一次
/// 使用期間）。
final practiceChatQuoteMemoryProvider =
    Provider<PracticeChatQuoteMemory>((ref) {
  ref.watch(
    practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
  );
  return PracticeChatQuoteMemory();
});

/// autoDispose：離開畫面即重置，下次進來是全新一場練習。
final practiceChatControllerProvider = StateNotifierProvider.autoDispose<
    PracticeChatController, PracticeChatState>((ref) {
  // 資料關卡一變（換帳號、開始整理、整理好、清不掉、登出）就整個重建（#174；#176 主審第 1 輪 P1-1）：上一個帳號的
  // 場次與畫面狀態不留在記憶體裡。關卡沒放行時建出來的控制器讀不到手機上的練習資料、也不送任何請求；練習室
  // 畫面那時顯示整理中或重試，不讓人操作它。狀態以關卡當下的為準（通知晚一步才到）。
  ref.watch(practiceDataAccessProvider);
  final gate = ref.read(practiceDataGateProvider);
  final access = gate.access;
  final repository = ref.read(practiceSessionRepositoryProvider);
  // 案2：歷史事件 repository 是 best-effort side-channel——拿不到（如 Hive box
  // 未開）絕不擋 controller 建構，練習主流程完全不受影響。
  AnalysisHistoryRepository? historyRepository;
  try {
    historyRepository = ref.read(analysisHistoryRepositoryProvider);
  } catch (e) {
    debugPrint('AnalysisHistory repository unavailable: $e');
  }
  // 這個控制器建立時的資料關卡狀態與練習室資料世代（#174；#176 主審第 1 輪 P1-1）：之後換了帳號、開始整理、
  // 清過練習室資料，它就過期——讀回空的、不再寫手機，還在路上的工作（拆解卡、提示、對話晚回來）不會把剛清掉的
  // 場次寫回去讓下一個帳號看到。
  final localDataFence = PracticeLocalDataFence(
    currentEpoch: ref.read(practiceLocalDataEpochProvider),
    currentAccess: () => gate.access,
  );
  final fencedRepository = FencedPracticeSessionRepository(
    repository,
    () => localDataFence.isStale,
  );
  // 送出前的關（#176 主審第 1 輪 P1-4）：控制器過期、或登入的已經不是建立時的資料主人，就不送；送的話帶資料主人
  // 那一份登入狀態的權杖，上一個帳號的對話不會用下一個帳號的登入送出去。
  final requestGuard = PracticeRequestGuard(
    ownerId: access.ownerId,
    isStale: () => localDataFence.isStale,
    credentials: ref.read(practiceSessionCredentialsProvider),
  );
  // 翻牌、扣額的結果晚回來時已經換了帳號（或清過資料）：不交給圖鑑與額度（#176 主審第 1 輪 P2）。沒有資料主人
  // （沒掛關卡的測試環境）時只看過期了沒。
  bool stillOwner() {
    if (localDataFence.isStale) return false;
    final owner = access.ownerId;
    return owner == null || gate.currentUserId() == owner;
  }

  final controller = PracticeChatController(
    api: ref.read(practiceControllerApiFactoryProvider)(
      requestGuard,
      FencedPracticePendingDebriefStore(
        ref.read(practicePendingDebriefStoreProvider),
        localDataFence,
      ),
    ),
    repository: fencedRepository,
    draftStore: FencedPracticeDrawDraftStore(
      ref.read(practiceDrawDraftStoreProvider),
      localDataFence,
    ),
    pendingHintStore: FencedPracticePendingHintStore(
      ref.read(practicePendingHintStoreProvider),
      localDataFence,
    ),
    pendingDrawStore: FencedPracticePendingDrawStore(
      ref.read(practicePendingDrawStoreProvider),
      localDataFence,
    ),
    pendingFirstSendStore: FencedPracticePendingFirstSendStore(
      ref.read(practicePendingFirstSendStoreProvider(access.ownerId)),
      localDataFence,
    ),
    appliedHintStore: FencedPracticeAppliedHintStore(
      ref.read(practiceAppliedHintStoreProvider),
      localDataFence,
    ),
    initialSession:
        _latestOpenPracticeSession(fencedRepository.recentSessions()),
    onUsageSynced: ({required monthlyRemaining, required dailyRemaining}) {
      if (!stillOwner()) return;
      ref.read(subscriptionProvider.notifier).syncUsageFromServer(
            monthlyRemaining: monthlyRemaining,
            dailyRemaining: dailyRemaining,
          );
    },
    onProfileUnlocked: (profileId) {
      if (!stillOwner()) return;
      ref.read(practiceCollectionProvider.notifier).add(profileId);
    },
    historyRepository: historyRepository == null
        ? null
        : FencedAnalysisHistoryRepository(historyRepository, localDataFence),
    funnelTracker: ref.read(funnelTrackerProvider),
    quoteMemory: () => ref.read(practiceChatQuoteMemoryProvider),
    // 提示存檔與引用記憶綁的帳號：同步讀登入者（StreamProvider 第一個值還沒到時也對）。
    currentOwner: () => SupabaseService.currentUser?.id,
    // 私訊引用開著沒有：動態與串詳情的讀取記下的那一份（#173 主審第 1 輪 P2）。
    circleDmQuote: () => ref.read(practiceCircleActivityUnreadProvider).dmQuote,
    // 首局引導只讀、不 watch：進度更新不能重建進行中的對話。
    guide: () => ref.read(practiceGuideProvider.notifier),
    isCurrent: stillOwner,
  );
  // 帳號進度到了：手上那段如果還沒開聊、也沒判定過，這時候才定得下來。
  ref.listen<PracticeGuideAccount>(
    practiceGuideProvider.select((guide) => guide.account),
    (_, __) => controller.settleOpening(),
    fireImmediately: true,
  );
  // 收到「私訊引用關了」（動態翻頁或重整、串詳情）：還開著的這一場立刻拿掉引用（#173 主審第 1 輪 P2）。
  ref.listen<bool>(
    practiceCircleActivityUnreadProvider.select(
      (activity) => activity.dmQuote == false,
    ),
    (_, off) {
      if (off) controller.applyCircleDmQuoteOff();
    },
  );
  // 方案一換（剛買、升級、到期降級），這一窗的翻牌額度就跟伺服器重抓：圖鑑按翻牌前的
  // 判斷用的是手上的數字，不重抓的話，剛買 Essential 的人會被換方案前的「剩 0 次」送回
  // 付費頁（2026-10-30 dogfood）。重抓之前手上的數字標成還沒確認；重抓只更新數字、
  // 解除過期的鎖，翻不翻得到照樣由 server 裁決。
  ref.listen<String>(
    subscriptionProvider.select((s) => s.tier),
    (previous, next) {
      if (previous != next) unawaited(controller.refreshDrawQuotaForNewTier());
    },
  );
  return controller;
});

/// 最近 5 場練習（read-only 歷史）。資料關卡沒放行（換帳號、整理中、清不掉、沒有人登入）就是空的，關卡一變就
/// 重讀（#174；#176 主審第 1 輪 P1-1）。
final recentPracticeSessionsProvider =
    Provider.autoDispose<List<PracticeSession>>((ref) {
  ref.watch(practiceDataAccessProvider);
  if (!ref.read(practiceDataGateProvider).access.isReady) return const [];
  return ref.read(practiceSessionRepositoryProvider).recentSessions();
});

PracticeSession? _latestOpenPracticeSession(List<PracticeSession> sessions) {
  for (final session in sessions) {
    if (session.isOpen && session.messages.isNotEmpty) {
      return session;
    }
  }
  return null;
}
