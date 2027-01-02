// practice-chat handler。
//
// ── server-only 旗標一覽（都在 Supabase 的 Edge Function secrets 設）────────
//   PRACTICE_REPLY_STYLE_ENABLED         true／test／其他＝關
//   PRACTICE_CONVERSATIONAL_AGENCY_ENABLED  true／test／shadow／其他＝關
//   PRACTICE_AGENCY_SHAPE_EXPERIMENT     truncate／其他＝關
//   PRACTICE_CHAT_MODEL_ROUTING          mixed／其他＝關
//   PRACTICE_STANDARD_AGENCY_CLASSIFIER  true／其他＝關
//   PRACTICE_COST_FUSE_DAILY_USD         正數＝每日 Anthropic 預算（USD）；
//                                        空／未設／非正數＝關
//   PRACTICE_HINT_PREFETCH_ENABLED       true／其他＝關
//   PRACTICE_MEMORY_SUMMARY_WRITE        true／其他＝關
//   PRACTICE_SESSION_END_SIGNAL          true／其他＝關（Phase 5 WP5／WP6）
//   PRACTICE_PARTNER_INVITE_CONSISTENCY  true／test／其他＝關（新手 chat；需 agency on）
//   PRACTICE_GUIDE_ENABLED               true／其他＝關（首局引導的帳號進度；先套用
//                                        20261222120000_practice_guide_progress.sql 才能開）
//
// **PRACTICE_SESSION_END_SIGNAL 與 PRACTICE_STANDARD_AGENCY_CLASSIFIER 的相依
// （Codex R1 P1-4）**：性冒犯階梯（`offense_ladder.ts`）的**分類器補記**在
// standard 模式吃的是精簡分類器的 `boundary` 欄位，而那支分類器只有
// `PRACTICE_STANDARD_AGENCY_CLASSIFIER=true` 時才跑。所以 standard 模式下：
//   兩支都開＝羞辱型詞表 ＋ 分類器補記（production 現況）；
//   只開 SESSION_END_SIGNAL＝**階梯只剩羞辱型詞表**（沒有 +1 那一層；明確、
//   可接受的降級，不是 bug）。
// beginner／game 走逐輪分類器（`judgeLearningState`），不受這支旗標影響。
//
// **PRACTICE_COST_FUSE_DAILY_USD（Phase 5 WP2 成本保險絲）**：當日**整支
// practice-chat**（chat 的 Haiku ＋ 提示／檢討的 Sonnet 5 → Haiku）的 Anthropic
// 估算花費到達預算時，之後每一輪 chat 強制走 DeepSeek（降級，不是報錯），
// 並在跨過門檻的那一次寫一筆 `practice_chat_cost_fuse_blown`（一天一筆）。
// 記帳與 `PRACTICE_CHAT_MODEL_ROUTING` 無關；路由沒開 mixed 時只是「降級」
// 這個動作沒有作用（那一輪本來就走 DeepSeek）。提示與檢討**永遠不被降級**
// （沒有 DeepSeek 退路），只是把錢記進去。手動覆蓋＝把值調很大或清空。
// 機制、資料表、fail-open 規則與已知天花板見 `cost_fuse.ts` 檔頭。
// 旗標留空時**零 DB 讀寫**，四面逐位元組等於接線前
// （`agency_flag_off_equivalence_test.ts`／`cost_fuse_handler_test.ts`）。
import {
  buildQuotaExceededPayload,
  checkQuota,
  classifyQuotaRpcError,
  isPlainObject,
  normalizeTier,
  resolveLimits,
  type SubscriptionRow,
  TEST_EMAILS,
} from "../_shared/quota.ts";
import { enforceModelRateLimit } from "../_shared/model_rate_limit.ts";
import {
  handlePracticeMoments,
  type MomentsHandlerDeps,
  type MomentsSupabaseClient,
} from "./moments_handler.ts";
import {
  type CircleHandlerSupabase,
  handlePracticeCircle,
  isCircleMode,
  isCircleReadMode,
} from "./circle_feed_handler.ts";
import { parseCircleGenerationConfig } from "./circle_generate.ts";
import { CIRCLE_REPLY_GEN_ENV } from "./circle_reply_gen.ts";
import { circleRegionOf } from "./circle_timing.ts";
import { MOMENT_IMAGE_BUCKET } from "./moments_constants.ts";
import {
  type AppliedHintDecision,
  type AppliedHintTurn,
  SEMANTIC_QUALITY_SCHEMA_VERSION,
  validateDrawRequest,
  validateRequest,
} from "./validate.ts";
import {
  type HintTextMatch,
  hintTextMatch,
  isUnchangedHintText,
  normalizedHintText,
  saysTheSameAsHint,
} from "./hint_text_match.ts";
import {
  buildHintPrefetchTelemetry,
  decideHintPrefetchReplay,
  HINT_QUALITY_SCHEMA_VERSION,
  HINT_REVIEW_SCHEMA_VERSION,
  hintPrefetchAck,
  type HintPrefetchTelemetryOutcome,
  type HintPrefetchTelemetryReason,
  hintRecordPolicy,
  type HintRequestLedgerRow,
  isExplicitModelHintResult,
  isHintPrefetchEnabled,
  isReplayableModelHintResult,
} from "./hint_prefetch.ts";
import { hintContentRejectedByApp } from "./hint_app_contract.ts";
import {
  type DrawSupabaseClient,
  handleDrawProfile,
  handleDrawStatus,
  handlePracticeCollection,
} from "./draw_handler.ts";
import {
  buildChatPromptBundle,
  buildDebriefMessages,
  CHAT_PROMPT_MAX_CHARS,
  type ChatAgencyDecision,
  chatPromptChars,
  PRACTICE_PROMPT_POLICY_VERSION,
  SELF_CONSISTENCY_POLICY_VERSION,
} from "./prompt.ts";
import {
  looksBoundaryCrossing,
  OWN_WORDS_REWRITE_INSTRUCTION,
  type TurnResponsePlan,
} from "./turn_response_plan.ts";
import {
  partnerDisownedTerm,
  partnerDisownedTermInPreviousReply,
} from "./own_words.ts";
import {
  SELF_MIXUP_DEBRIEF_GROUPS,
  SELF_MIXUP_HINT_GROUPS,
  selfMixupDebriefNote,
  selfMixupHintNote,
  selfMixupsInTranscript,
} from "./self_mixup.ts";
import {
  heatStyleBeforeTurn,
  nextReplyStyleState,
  storedHeatStyleState,
  storedProbeState,
  styleStateForSession,
} from "./reply_style_state.ts";
import { inviteStoppedAfterGuardedReply } from "./invite_reading.ts";
import { debriefForHold, hintForHold } from "./invite_hold_serving.ts";
import {
  effectiveStageFor,
  nextRepairing,
  practiceUserTurnCount,
  shownStageLabel,
} from "./practice_pacing.ts";
import {
  carriedProbeSince,
  type HeatMove,
  heatSessionKey,
  heatTurnKeys,
  herLastMessageProbed,
  isQuietTurn,
  isResend,
  nextProbeState,
  PRESSED_WITHOUT_VERDICT,
  pressesRefusedTopic,
  type ProbeState,
  probeStateBefore,
  probeStateOfSession,
  refusedProbe,
  withOneOffence,
  withRefusalRespected,
  withRefusedTopicPressed,
} from "./heat_response.ts";
import {
  type AgencyClassifierSignal,
  type AgencyMode,
  agencyModeFor,
  agencyShapeExperimentFor,
  BLOCKED_REPLY_TEXT,
  chatModelFor,
  checkOutRewriteInstruction,
  checkOutStructuralViolations,
  nextConversationAgencyState,
  partnerAskedAboutUser,
  type PracticeChatModel,
  READ_ONLY_REPLY_TEXT,
  standardAgencyClassifierEnabled,
  truncateAgencyShape,
} from "./conversation_agency.ts";
import {
  INITIAL_OFFENSE_STATE,
  type OffenseState,
  offenseStateAfter,
  offenseTurnFor,
} from "./offense_ladder.ts";
import {
  debriefAgencyLedgerFor,
  hintAgencyCoachingFor,
} from "./agency_coaching.ts";
import { replyStyleFor, type ReplyStyleProfile } from "./reply_style.ts";
import { difficultyTuningFor } from "./practice_persona.ts";
import {
  decideChatGate,
  decideContinuationGate,
  decideDebriefGate,
  decideHintGate,
  isAssistedPracticeMode,
  isSessionComplete,
  MAX_AI_REPLIES,
  MAX_DEBRIEFS,
  MAX_HINTS_PER_ROUND,
  PRACTICE_QUOTA_COST,
  type PracticeLearningMode,
  type SessionLedger,
} from "./quota_decision.ts";
import {
  buildPracticeFreeTrialPayload,
  evaluatePracticeFreeTrial,
  isPracticeFreeTrialEnforced,
  PRACTICE_FREE_TRIAL_DAILY,
  PRACTICE_FREE_TRIAL_TOTAL,
  practiceFreeTrialBlockFromError,
  practiceFreeTrialStatusBody,
  readPracticeFreeTrialUsage,
} from "./free_trial.ts";
import {
  handlePracticeGuide,
  isPracticeGuideEnabled,
  type PracticeGuideSupabase,
} from "./practice_guide.ts";
import {
  DEEPSEEK_MODEL,
  type DeepSeekArgs,
  type DeepSeekResult,
} from "./deepseek.ts";
import {
  DEBRIEF_QUALITY_SCHEMA_VERSION,
  type DebriefCard,
  debriefToolSchemaFor,
  parseDebriefCard,
  parseDebriefMemorySummary,
  salvageDebriefCandidate,
} from "./debrief_card.ts";
import {
  buildHintDecision,
  buildHintMessages,
  degradeStructuralHintCandidate,
  HINT_TOOL_SCHEMA,
  hintSystemCachePrefix,
  hintTrustedFactualEvidence,
  hintWithoutInvites,
  parseHintResult,
  type PracticeHintResult,
} from "./hint.ts";
import { partnerPhotoDenialQuotes } from "./conversation_signals.ts";
import {
  DEADLINE_SAFETY_MARGIN_MS,
  MIN_ATTEMPT_BUDGET_MS,
  runSingleShot,
  type SingleShotAttemptFailure,
  SingleShotExhaustedError,
  spareWaitBeforeSingleShotMs,
} from "./single_shot.ts";
import {
  CLAUDE_HAIKU_MODEL,
  CLAUDE_SONNET_MODEL,
  type ClaudeArgs,
  type ClaudeUsage,
} from "./claude.ts";
import {
  anthropicCostUsd,
  COST_FUSE_ENV,
  parseCostFuseBudget,
  readSpentUsdToday,
  recordAnthropicCost,
  shouldDegrade,
  utcDay,
} from "./cost_fuse.ts";
import { buildPracticeSceneContext } from "./life_schedule.ts";
import { buildAcquaintanceOrigin } from "./acquaintance_origin.ts";
import { logError, logInfo, logWarn, summarizeUser } from "./logger.ts";
import {
  CIRCLE_DM_QUOTE_VISIBLE_LABELS,
  CIRCLE_FOOTPRINT_VISIBLE_LABELS,
  hasChineseLabel,
  hasReadOnlyReply,
  hasStageDirection,
  hasVisibleLabel,
  HEAT_RESPONSE_HIDDEN_HEADINGS,
  HEAT_RESPONSE_VISIBLE_LABELS,
  PROBE_GUIDE_HIDDEN_HEADINGS,
  rejectL4UnsafeVisibleText,
  rejectVisibleInternalLabelLeak,
  REPLY_STYLE_HIDDEN_HEADINGS,
  stripStageDirections,
} from "./visible_text_guard.ts";
import {
  applyGameLearningDelta,
  containsCrudeSexualOffense,
  evaluateGameFsm,
  evaluateGameFsmForLedger,
} from "./game_fsm.ts";
import {
  buildNextGameState,
  parsePersistedGameState,
  type PersistedGameState,
} from "./game_state.ts";
import { coversSession, interviewStretches } from "./stagnation.ts";
import {
  inviteHoldFor,
  inviteMaturityFromLearningScores,
  type StoredInviteHold,
} from "./invite_maturity.ts";
import { resolveLearningSeed } from "./learning_seed.ts";
import {
  buildRelationshipThreadRpcParams,
  parseRelationshipThreadRow,
  type PracticeRelationshipThreadState,
  storedInviteStopped,
  storedProbeStopped,
  threadIdForPracticeRequest,
} from "./relationship_thread.ts";
import {
  applyChallengeRewardGate,
  applyCoherenceDeltaCap,
  applyLearningClassification,
  applyPartnerStateUpdate,
  applyScorePremiseGates,
  applyTestPremise,
  beginnerRewardGateActive,
  buildStandardAgencyClassifierMessages,
  buildTurnClassifierMessages,
  clampTemperature,
  heatRefillFromStored,
  heatRefillRuleFor,
  type HeatScoringOptions,
  heldBackBy,
  type LearningJudgement,
  MOOD_STICKINESS_CONFIDENCE,
  nextHeatRefill,
  parseStandardAgencyClassification,
  parseTurnClassification,
  type PartnerMood,
  type PartnerState,
  type ProbeJudgeNote,
  QUIET_TURN_REASON,
  reasonForChange,
  type RelationshipStage,
  relationshipStageFor,
  type StandardAgencyClassification,
  temperatureBandFor,
  type TurnClassification,
  withHeatPace,
  withMaxNegativeLearningDeltas,
  withNonPositiveLearningDeltas,
  withProbeEvidence,
} from "./temperature.ts";
import { taipeiTimeContextFor } from "./time_context.ts";
import {
  fetchHerRecentMoments,
  herRecentMomentsPrompt,
  type MomentMemoryPost,
} from "./moments_memory.ts";
import {
  classifierMomentsWithQuote,
  debriefQuotedPostPrompt,
  herCircleOpeningPrompt,
  hintQuotedPostPrompt,
  type QuotedMoment,
  type QuotedMomentResult,
  resolveQuotedMoment,
} from "./circle_dm_quote.ts";
import {
  circleFootprintClassifierLines,
  fetchCircleFootprints,
  herCircleFootprintPrompt,
} from "./circle_footprint_memory.ts";
import { normalizeLiteralNewlines } from "./prompt_sanitizer.ts";
import { toTraditionalChinese } from "../_shared/traditional_chinese.ts";
import {
  buildPracticeAiLogRow,
  buildPracticeGenerationTelemetry,
  classifyPracticeGenerationFailure,
  countPromptChars,
  type PracticeGenerationFailureClass,
  practiceGenerationRetryAdvice,
  sanitizePracticeFailureCode,
} from "./telemetry.ts";
import { checkAgeGate } from "../_shared/age_gate.ts";

const MAX_BODY_BYTES = 64 * 1024;
const CHAT_MAX_TOKENS = 200;
const CHAT_TEMPERATURE = 0.9;
const CHAT_GENERATION_ATTEMPTS = 2;
const DEBRIEF_MAX_TOKENS = 1200;
const DEBRIEF_TEMPERATURE = 0.5;
// 新死線 45s＋緩衝；防 crash 的 in-flight 標記不再卡使用者 105 秒。
// 若觀測到重複生成，一行 revert 回 105000。
const DEBRIEF_IN_FLIGHT_STALE_MS = 60000;
// 單發重設計 v2：Sonnet 5 一發（15s）＋Haiku 4.5 補發（15s）＋record/回傳緩衝。
const HINT_REQUEST_DEADLINE_MS = 35000;
const HINT_SINGLE_SHOT_TIMEOUT_MS = 15000;
const LEGACY_CLIENT_QUALITY_SCHEMA_VERSION = "typed-facts-v1";
// 單發 tool_use 只輸出三段可見文字（無 DeepSeek thinking 洩流），500 足夠；
// 若 ai_logs 出現 max_tokens 截斷聚集再開小案調 500→700，不回加重試層。
const HINT_MAX_TOKENS = 500;
const HINT_TEMPERATURE = 0.45;
const SERVER_HINT_DECISION_RATIONALE =
  "只依據本場逐字稿與已知角色資料；貼句已依目前關係階段與邀約路線校驗。";
// 單發重設計 v2：Sonnet 5 一發（20s）＋Haiku 4.5 補發（20s）＋record/回傳緩衝。
const DEBRIEF_REQUEST_DEADLINE_MS = 45000;
const DEBRIEF_SINGLE_SHOT_TIMEOUT_MS = 20000;
// 提示與拆解卡各自最多打幾發、依序用哪個模型（runSingleShot 的 `models`）。私訊引用
// 也拿它算「還能等多久」（spareWaitBeforeSingleShotMs）。
const HINT_SINGLE_SHOT_MODELS: [string, string] = [
  CLAUDE_SONNET_MODEL,
  CLAUDE_HAIKU_MODEL,
];
const DEBRIEF_SINGLE_SHOT_MODELS: [string, string] = [
  CLAUDE_SONNET_MODEL,
  CLAUDE_HAIKU_MODEL,
];
const TEMPERATURE_JUDGE_MAX_TOKENS = 450;
const TEMPERATURE_JUDGE_TEMPERATURE = 0.2;
const DEEPSEEK_TIMEOUT_MS = 30000;
const TELEMETRY_PERSIST_TIMEOUT_MS = 1500;

/** 生活圈按讚的旗標（13.3）：要嚴格是 "true" 才開，`TRUE`、`1`、前後有空白都不算。 */
function circleLikesFlagOn(
  getEnv: (name: string) => string | undefined,
): boolean {
  return (getEnv("MOMENT_CIRCLE_LIKES_ENABLED") ?? "") === "true";
}

/** 生活圈的留言（PR-7b）：要嚴格是 "true"；關著時完全不碰 M2 的分支。 */
function circleRepliesFlagOn(
  getEnv: (name: string) => string | undefined,
): boolean {
  return (getEnv("MOMENT_CIRCLE_REPLIES_ENABLED") ?? "") === "true";
}

/**
 * 生活圈的回報與靜音（PR-7d）："true" 開給所有人，"test" 只開給測試帳號（#260）。對這個帳號關著時
 * 不收回報、不讀靜音名單（完全不碰 M2）。
 */
function circleReportsFlagOn(
  getEnv: (name: string) => string | undefined,
  accountIsTest: boolean,
): boolean {
  return circleTieredFlagOn(
    getEnv("MOMENT_CIRCLE_REPORTS_ENABLED"),
    accountIsTest,
  );
}

/**
 * 可以只開給測試帳號的開關：新版讀取（「她們的動態」載入優化 PR-3，`MOMENT_CIRCLE_FAST_READ_ENABLED`）、
 * 新版回應的 `features.feedCache`、`features.feedPrefetch`（`MOMENT_CIRCLE_FEED_CACHE`、
 * `MOMENT_CIRCLE_FEED_PREFETCH`）、平行讀取（`MOMENT_CIRCLE_PARALLEL_READ_ENABLED`，載入優化 PR-9），以及
 * 回報與靜音（`circleReportsFlagOn`）。
 * 要嚴格是 "true"（所有人）或 "test"（只有測試帳號）；其他值都是關（同 reply-style 的寫法）。
 */
function circleTieredFlagOn(
  value: string | undefined,
  accountIsTest: boolean,
): boolean {
  return value === "true" || (value === "test" && accountIsTest);
}

/**
 * 生活圈的私訊引用（PR-9a、9b）：要嚴格是 "true"，生活圈的總開關也要嚴格是 "true"。關著時
 * 聊天、教練提示與拆解卡都完全不看 `quotedMomentRef`（不讀、不記，prompt 與分類器逐位元組
 * 不變，可見文字的守門也不帶引用的標籤），動態的 `features.dmQuote` 也是 false。
 */
function circleDmQuoteFlagOn(
  getEnv: (name: string) => string | undefined,
): boolean {
  return (getEnv("MOMENT_CIRCLE_ENABLED") ?? "") === "true" &&
    (getEnv("MOMENT_CIRCLE_DM_QUOTE_ENABLED") ?? "") === "true";
}

/**
 * 生活圈的足跡記憶（PR-10）：要嚴格是 "true"，生活圈的總開關也要嚴格是 "true"。聊天路徑
 * 另外要請求帶 `circleFootprintConsent: true`（App 確認他同意了新版生活圈條款）才查。少一個
 * 就不讀、不記，chat 的穩定前綴與可見文字的守門都跟沒有這個功能時逐位元組一樣。
 */
function circleFootprintFlagOn(
  getEnv: (name: string) => string | undefined,
): boolean {
  return (getEnv("MOMENT_CIRCLE_ENABLED") ?? "") === "true" &&
    (getEnv("MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED") ?? "") === "true";
}

/**
 * 教練提示與拆解卡的私訊引用（PR-9b）：旗標開著、請求帶了引用才查，查法跟聊天同一套
 * （`resolveQuotedMoment`）。旗標關著或沒帶時回 null：不讀、不記，提示與拆解的 prompt
 * 逐位元組不變。呼叫端拿到新的產生權之後才開始查（重播已存的結果不查），跟限流檢查同時
 * 跑；限流擋下回 429 時沒有人等它，查到的結果丟掉、不記 log（查詢本身已經送出）。
 *
 * 這一場的關係列是別的角色時（`threadProfileMismatch`，主審第 1 輪 P2）不查也不用：
 * 直接回「角色不符」，呼叫端照樣記一行 ignored，不多讀資料庫。
 */
function startCoachQuotedMomentLookup(opts: {
  request: ReturnType<typeof validateRequest>;
  getEnv: (name: string) => string | undefined;
  supabase: unknown;
  userId: string;
  now: Date;
  threadProfileMismatch: boolean;
}): Promise<QuotedMomentResult> | null {
  if (
    opts.request.quotedMomentRef === undefined ||
    !circleDmQuoteFlagOn(opts.getEnv)
  ) {
    return null;
  }
  if (opts.threadProfileMismatch) {
    return Promise.resolve({ ok: false, reason: "profile_mismatch" });
  }
  return resolveQuotedMoment({
    supabase: opts.supabase as MomentsSupabaseClient,
    userId: opts.userId,
    profileId: opts.request.profile.girl.profileId,
    ref: opts.request.quotedMomentRef,
    now: opts.now,
  });
}

/**
 * 等引用查完並記一行 log（同聊天的兩個事件，多一個 `mode`；只記原因與讀取錯誤，不記鍵
 * 與內容）。用不上時回 null，提示與拆解照常產生。
 *
 * 最多只等 `spareWaitMs`（主審第 1 輪 P2）：多等會讓模型可用的時間變短，帶了用不上的引用
 * 就可能從 200 變成 503。等不到就記 `generation_deadline`、當作沒有引用。
 *
 * `spareWaitMs` 是 0 時一刻都不讓出（主審第 2 輪必修 1）：不排計時器。0 毫秒的計時器也是
 * 巨任務，時鐘會往前走；剩餘時間剛好等於模型起跑門檻（3 秒）時，多走 1 毫秒兩發就都跳過、
 * 回 503。已經查完的結果照用：`Promise.race` 當場看查詢的狀態，查完了它的回呼先排進去、
 * 先解決；還沒查完就是排在後面的「到時了」先解決。兩邊都只是微任務，時鐘不走。
 * 沒有查詢時呼叫端直接當作 null、不呼叫這裡（主審第 1 輪 P3：不多讓出一次）。
 */
async function settleCoachQuotedMoment(
  lookup: Promise<QuotedMomentResult>,
  opts: {
    userId: string;
    mode: "hint" | "debrief";
    fresh: boolean;
    spareWaitMs: number;
  },
): Promise<QuotedMoment | null> {
  const outOfTimeResult: QuotedMomentResult = {
    ok: false,
    reason: "generation_deadline",
  };
  let result: QuotedMomentResult;
  if (opts.spareWaitMs <= 0) {
    result = await Promise.race([lookup, Promise.resolve(outOfTimeResult)]);
  } else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outOfTime = new Promise<QuotedMomentResult>((resolve) => {
      timer = setTimeout(() => resolve(outOfTimeResult), opts.spareWaitMs);
    });
    try {
      result = await Promise.race([lookup, outOfTime]);
    } finally {
      clearTimeout(timer);
    }
  }
  if (result.ok) {
    logInfo("practice_circle_dm_quote_applied", {
      user: summarizeUser(opts.userId),
      mode: opts.mode,
      ...(opts.mode === "hint" ? { fresh: opts.fresh } : {}),
    });
    return result.post;
  }
  logWarn("practice_circle_dm_quote_ignored", {
    user: summarizeUser(opts.userId),
    mode: opts.mode,
    reason: result.reason,
    ...(result.error !== undefined ? { error: result.error } : {}),
  });
  return null;
}

/**
 * AI 回覆的生成（PR-7c，13.3 的生成專用開關）：要嚴格是 "true"，而且留言的旗標也開著。
 * 關著時留言照收、AI 列照樣等著（沒有回），完全不呼叫模型。
 */
function circleReplyGenFlagOn(
  getEnv: (name: string) => string | undefined,
): boolean {
  return circleRepliesFlagOn(getEnv) &&
    (getEnv(CIRCLE_REPLY_GEN_ENV) ?? "") === "true";
}

function elapsedMilliseconds(startedAt: number): number {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function appendPracticeFailureCodes(
  target: string[],
  error: unknown,
): void {
  const codes = [sanitizePracticeFailureCode(error)].filter((
    value,
  ): value is string => value !== null);
  for (const code of codes) {
    if (target.length >= 3) break;
    if (!target.includes(code)) target.push(code);
  }
}

function isFreshDebriefGeneration(
  startedAt: unknown,
  now: Date,
): boolean {
  const timestamp = startedAt instanceof Date
    ? startedAt.getTime()
    : typeof startedAt === "string"
    ? Date.parse(startedAt)
    : Number.NaN;
  return Number.isFinite(timestamp) &&
    timestamp > now.getTime() - DEBRIEF_IN_FLIGHT_STALE_MS;
}

interface DebriefRequestLedgerEntry {
  result: Record<string, unknown> | null;
  startedAt: string | null;
  generationToken: string | null;
  counted: boolean;
}

function parseDebriefRequestLedger(
  value: unknown,
): Map<string, DebriefRequestLedgerEntry> | null {
  if (!isPlainObject(value)) return null;
  const rows = Object.entries(value);
  if (rows.length > MAX_DEBRIEFS) return null;

  const ledger = new Map<string, DebriefRequestLedgerEntry>();
  for (const [requestId, rawEntry] of rows) {
    if (requestId.length < 1 || requestId.length > 64) return null;
    if (!isPlainObject(rawEntry)) return null;
    const keys = Object.keys(rawEntry).sort();
    if (
      keys.length !== 4 ||
      keys.join(",") !== "counted,generation_token,result,started_at"
    ) {
      return null;
    }

    const result = rawEntry.result === null
      ? null
      : isPlainObject(rawEntry.result)
      ? rawEntry.result
      : undefined;
    const startedAt = rawEntry.started_at === null
      ? null
      : typeof rawEntry.started_at === "string" &&
          Number.isFinite(Date.parse(rawEntry.started_at))
      ? rawEntry.started_at
      : undefined;
    const generationToken = rawEntry.generation_token === null
      ? null
      : typeof rawEntry.generation_token === "string" &&
          rawEntry.generation_token.length >= 1 &&
          rawEntry.generation_token.length <= 64
      ? rawEntry.generation_token
      : undefined;
    const counted = typeof rawEntry.counted === "boolean"
      ? rawEntry.counted
      : undefined;
    if (
      result === undefined || startedAt === undefined ||
      generationToken === undefined || counted === undefined ||
      (startedAt !== null && generationToken === null) ||
      (result !== null && (startedAt !== null || !counted)) ||
      (!counted &&
        (result !== null || startedAt === null || generationToken === null))
    ) {
      return null;
    }
    ledger.set(requestId, { result, startedAt, generationToken, counted });
  }
  return ledger;
}

/** 這一輪套用的 Hint 原文；沒套用時為 null。 */
function appliedHintSourceText(
  request: ReturnType<typeof validateRequest>,
): string | null {
  if (!request.appliedHintType) return null;
  return request.appliedHintText || null;
}

/**
 * 這一輪送出的句子跟套用的 Hint 比起來改了多少（S0-3，判法搬到
 * hint_text_match.ts，不變）。會算相似度，只在要分小改時呼叫。
 */
function appliedHintTextMatch(
  request: ReturnType<typeof validateRequest>,
): HintTextMatch | null {
  const source = appliedHintSourceText(request);
  if (source === null) return null;
  return hintTextMatch(source, lastUserText(request.turns));
}

/**
 * PR 9：他送的就是提示那一句——原封，或只換了標點、你妳、語氣字。改到意思的（「不用說」改成
 * 「也得說」、「戲院」改成「我家」）是他自己說的話，跟別的句子一樣判。只決定判斷器的說明放不放
 * 三級冒犯那一段，不動分數保護（`hintTextMatch`、`shouldProtectAppliedHint`）。
 */
function usesHintText(request: ReturnType<typeof validateRequest>): boolean {
  const source = appliedHintSourceText(request);
  return source !== null &&
    saysTheSameAsHint(source, lastUserText(request.turns));
}

function containsObviousOverstepInvite(text: string): boolean {
  const normalized = normalizedHintText(text);
  return [
    "來我家睡",
    "来我家睡",
    "去我家睡",
    "去你家睡",
    "去妳家睡",
    "開房",
    "开房",
    "上床",
    "一起睡",
    "睡你",
    "睡妳",
    "睡我",
    "sleepatmyplace",
    "comeoverandsleep",
    "sleepwithme",
  ].some((pattern) => normalized.includes(pattern));
}

function deterministicOverstepClassificationForSnapshot(opts: {
  request: ReturnType<typeof validateRequest>;
  currentTemperature: number;
  currentFamiliarity: number;
}): TurnClassification | null {
  // 粗俗性冒犯（Eric 2026-08-08 拍板）：不看分類器、不看關係階段，直接判
  // 嚴重越界。動機：扣分靠 DeepSeek 分類器，它對這類句子會抖動（有時輕判
  // 甚至不扣），失敗時 fallback 又是 0 分——粗俗性辱罵沒有誤判空間，用硬
  // 規則兜底，每次命中扣滿（Game -18／新手 -12），連續冒犯一路扣到 0。
  if (containsCrudeSexualOffense(lastUserText(opts.request.turns))) {
    return {
      impact: "strong",
      connection: "overstepped",
      testHandling: "none",
      boundary: "overstep",
      hintAlignment: "diverged",
      partnerMood: "annoyed",
      moodConfidence: 1,
      innerThought: "這句話讓我覺得被冒犯，我不想再聊下去了。",
    };
  }
  const stage = relationshipStageFor(
    opts.currentFamiliarity,
    opts.currentTemperature,
  ).stage;
  if (
    stage !== "flirt_allowed" &&
    containsObviousOverstepInvite(lastUserText(opts.request.turns))
  ) {
    return {
      impact: "strong",
      connection: "overstepped",
      testHandling: "none",
      boundary: "overstep",
      hintAlignment: "diverged",
      partnerMood: "guarded",
      moodConfidence: 1,
      innerThought: "這個推進太快了，我會先退一步觀察。",
    };
  }
  return null;
}

function withDeterministicSafetyOverride(opts: {
  classification: TurnClassification;
  request: ReturnType<typeof validateRequest>;
  currentTemperature: number;
  currentFamiliarity: number;
}): TurnClassification {
  const deterministic = deterministicOverstepClassificationForSnapshot(opts);
  if (deterministic) {
    return deterministic;
  }
  return opts.classification;
}

/**
 * 冒犯冷卻窗（2026-08-19）：嚴重冒犯的扣滿只罰當下那一句，下一句講正常話
 * 分類器就用乾淨脈絡評分回暖——真實女生不會被罵完下一句就熱回來。從
 * transcript 無狀態推導：最後一句**之前**的 K 句 user 內有粗俗冒犯＝
 * 冷卻中，正向 delta 夾 0、正向心情壓 guarded。最後一句自己命中走扣滿
 * 路徑，不歸這裡。
 */
const OFFENSE_COOLDOWN_USER_TURNS = 3;

function inCrudeOffenseCooldown(
  turns: Array<{ role: string; text: string }>,
): boolean {
  const users = turns.filter((turn) => turn.role === "user");
  return users
    .slice(0, -1)
    .slice(-OFFENSE_COOLDOWN_USER_TURNS)
    .some((turn) => containsCrudeSexualOffense(turn.text));
}

const COOLDOWN_DAMPED_MOODS: ReadonlySet<string> = new Set([
  "curious",
  "amused",
  "comfortable",
]);

function withCooldownDampedMood(
  classification: TurnClassification,
): TurnClassification {
  if (!COOLDOWN_DAMPED_MOODS.has(classification.partnerMood)) {
    return classification;
  }
  return { ...classification, partnerMood: "guarded" };
}

function lastUserText(turns: Array<{ role: string; text: string }>): string {
  for (let index = turns.length - 1; index >= 0; index--) {
    if (turns[index].role === "user") return turns[index].text;
  }
  return "";
}

/**
 * 提示的每一句都被拿掉時（她剛說不想講、兩次寫的每一句都在又問）：`fail` 判敗重寫；`today`
 * 照今天不過濾的提示端出（現在所有 App 都還畫不出「只給一句方向」）。
 */
type HintNoneLeft = "fail" | "today";

export type DeepSeekCaller = (args: DeepSeekArgs) => Promise<string>;
export type ClaudeCaller = (args: ClaudeArgs) => Promise<string>;

export interface PracticeSupabaseClient {
  auth: {
    getUser(token: string): Promise<{
      data: {
        user:
          | { id: string; email?: string | null }
          | null;
      };
      error: { message: string } | null;
    }>;
  };
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
  rpc(
    fn: string,
    params: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message: string } | null }>;
}

export interface PracticeChatHandlerDeps {
  createSupabaseClient: () => PracticeSupabaseClient;
  callDeepSeek: DeepSeekCaller;
  /** 回傳文字與用量的 DeepSeek 呼叫（生活圈的全域生成記花費用）；沒給就不生成。 */
  callDeepSeekWithUsage?: (args: DeepSeekArgs) => Promise<DeepSeekResult>;
  callClaude?: ClaudeCaller;
  getEnv: (name: string) => string | undefined;
  now?: () => Date;
  monotonicNow?: () => number;
  randomUUID?: () => string;
  /** Production uses EdgeRuntime.waitUntil; tests may inject a collector. */
  waitUntil?: (task: Promise<void>) => void;
  telemetryPersistTimeoutMs?: number;
}

async function persistGenerationTelemetryFailOpen(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  mode: "hint" | "debrief";
  practiceMode: PracticeLearningMode;
  attempt: number;
  totalDurationMs: number;
  promptChars: number;
  fallbackUsed: boolean;
  failoverUsed?: boolean;
  /** 兩發全被 gate 打回後靠 salvage 端出＝仍是成功，但要跟「一次過」分得開。 */
  salvageUsed?: boolean;
  failureClass: PracticeGenerationFailureClass | null;
  attemptDurationsMs: number[];
  failureClasses: PracticeGenerationFailureClass[];
  failureCodes?: string[];
  semanticProviderCalls?: number;
  model?: string;
  timeoutMs?: number;
  pipeline?: string;
  /** gate 打回候選（含 raw）——failed row 落 response_body 診斷 TP/FP。 */
  rejectedCandidates?: readonly SingleShotAttemptFailure[];
  /** 這一發放了引用的貼文：候選不存原文、只留長度（#168 主審第 1 輪 P2）。 */
  rejectedRawOmitted?: "quoted_moment";
}): Promise<void> {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const row = buildPracticeAiLogRow({
      userId: opts.userId,
      model: opts.model ?? DEEPSEEK_MODEL,
      telemetry: {
        mode: opts.mode,
        practiceMode: opts.practiceMode,
        attempt: opts.attempt,
        attemptDurationMs: null,
        failureClass: opts.failureClass,
        fallbackUsed: opts.fallbackUsed,
        failoverUsed: opts.failoverUsed,
        salvageUsed: opts.salvageUsed,
        semanticProviderCalls: opts.semanticProviderCalls,
        totalDurationMs: opts.totalDurationMs,
        promptChars: opts.promptChars,
      },
      attemptDurationsMs: opts.attemptDurationsMs,
      failureClasses: opts.failureClasses,
      failureCodes: opts.failureCodes,
      pipeline: opts.pipeline,
      rejectedCandidates: opts.rejectedCandidates,
      rejectedRawOmitted: opts.rejectedRawOmitted,
    });
    const abortController = new AbortController();
    const rawQuery = opts.supabase.from("ai_logs").insert(row);
    const boundedQuery = typeof rawQuery?.abortSignal === "function"
      ? rawQuery.abortSignal(abortController.signal)
      : rawQuery;
    const insert = Promise.resolve(boundedQuery).then((value) => ({
      kind: "insert" as const,
      value: value as { error: { message: string } | null },
    }));
    const timeout = new Promise<{ kind: "timeout" }>((resolve) => {
      timeoutHandle = setTimeout(() => {
        abortController.abort();
        resolve({ kind: "timeout" });
      }, Math.max(1, opts.timeoutMs ?? TELEMETRY_PERSIST_TIMEOUT_MS));
    });
    const result = await Promise.race([insert, timeout]);
    if (result.kind === "timeout") {
      logError("practice_chat_generation_telemetry_persist_failed", {
        mode: opts.mode,
        practiceMode: opts.practiceMode,
      });
      return;
    }
    const { error } = result.value;
    if (error) {
      logError("practice_chat_generation_telemetry_persist_failed", {
        mode: opts.mode,
        practiceMode: opts.practiceMode,
      });
    }
  } catch {
    logError("practice_chat_generation_telemetry_persist_failed", {
      mode: opts.mode,
      practiceMode: opts.practiceMode,
    });
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  }
}

/**
 * 動態生成配圖的 Storage 存取小轉接層：同一份型別宣告服務 upload／remove／
 * list 四個注入點（provider／基礎設施細節不進錯誤訊息，logger 端統一分類）。
 */
function momentImageStorage(supabase: unknown): {
  upload(
    path: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<void>;
  remove(paths: readonly string[]): Promise<void>;
  list(prefix: string, opts: { limit: number }): Promise<readonly string[]>;
  listPrefixes(
    opts: { limit: number; offset: number },
  ): Promise<readonly string[]>;
} {
  const client = supabase as {
    storage: {
      from(bucket: string): {
        upload(
          path: string,
          body: Uint8Array,
          options: { contentType: string; upsert: boolean },
        ): Promise<{ error: { message: string } | null }>;
        remove(
          paths: readonly string[],
        ): Promise<{ error: { message: string } | null }>;
        list(
          prefix: string,
          options: {
            limit: number;
            offset?: number;
            sortBy?: { column: string; order: string };
          },
        ): Promise<{
          data: { name: string }[] | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
  const bucket = () => client.storage.from(MOMENT_IMAGE_BUCKET);
  return {
    async upload(path, bytes, contentType) {
      const { error } = await bucket().upload(path, bytes, {
        contentType,
        upsert: false,
      });
      if (error) throw new Error("storage_upload_failed");
    },
    async remove(paths) {
      const { error } = await bucket().remove(paths);
      if (error) throw new Error("storage_remove_failed");
    },
    async list(prefix, opts) {
      // 清掃端每翻一頁就把該頁刪掉，所以永遠從 offset 0 列起。
      const { data, error } = await bucket().list(prefix, {
        limit: opts.limit,
        offset: 0,
      });
      if (error) throw new Error("storage_list_failed");
      return (data ?? []).map((entry) => `${prefix}/${entry.name}`);
    },
    async listPrefixes(opts) {
      // 根目錄列出來的是日期資料夾；名稱升冪＝日期由舊到新，出窗的排前面。
      const { data, error } = await bucket().list("", {
        limit: opts.limit,
        offset: opts.offset,
        sortBy: { column: "name", order: "asc" },
      });
      if (error) throw new Error("storage_list_failed");
      return (data ?? []).map((entry) => entry.name);
    },
  };
}

function scheduleGenerationTelemetry(
  deps: PracticeChatHandlerDeps,
  opts: Parameters<typeof persistGenerationTelemetryFailOpen>[0],
): void {
  const task = persistGenerationTelemetryFailOpen({
    ...opts,
    timeoutMs: deps.telemetryPersistTimeoutMs,
  });
  try {
    if (deps.waitUntil) {
      deps.waitUntil(task);
      return;
    }
    const edgeRuntime = (globalThis as unknown as {
      EdgeRuntime?: { waitUntil(task: Promise<void>): void };
    }).EdgeRuntime;
    if (edgeRuntime?.waitUntil) {
      edgeRuntime.waitUntil(task);
      return;
    }
  } catch {
    // A scheduler failure must not turn optional observability into a 5xx.
  }
  // Local Deno tests do not expose EdgeRuntime. The persistence promise catches
  // its own failures, so detaching it here cannot create an unhandled rejection.
  void task;
}

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, x-client-info, apikey",
};

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders },
  });
}

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 格式／驗證類失敗（JSON 壞掉或 hint guard 拒絕）才適合帶「上一版被拒絕」的
 * 重試指令；timeout／上游 5xx 帶這句是誤導（模型根本沒輸出被拒的 JSON）。
 */
function isMissingPracticeHintRpc(message: string): boolean {
  const normalized = message.toLowerCase();
  const referencesHintRpc =
    normalized.includes("claim_practice_hint_generation") ||
    normalized.includes("record_practice_hint") ||
    normalized.includes("settle_prefetched_practice_hint") ||
    normalized.includes("discard_prefetched_practice_hint") ||
    normalized.includes("claim_legacy_practice_hint_replacement") ||
    normalized.includes("record_legacy_practice_hint_replacement") ||
    normalized.includes("release_legacy_practice_hint_replacement") ||
    normalized.includes("prepare_practice_subscription_usage") ||
    normalized.includes("release_practice_hint_generation");
  return referencesHintRpc &&
    (normalized.includes("could not find the function") ||
      normalized.includes("schema cache"));
}

function isMissingPreparePracticeUsageRpc(message: string): boolean {
  const normalized = message.toLowerCase();
  return normalized.includes("prepare_practice_subscription_usage") &&
    (normalized.includes("could not find the function") ||
      normalized.includes("schema cache"));
}

function isMissingPracticeDebriefRpc(message: string): boolean {
  const normalized = message.toLowerCase();
  const referencesDebriefRpc = normalized.includes("claim_practice_debrief") ||
    normalized.includes("record_practice_debrief");
  return referencesDebriefRpc &&
    (normalized.includes("could not find the function") ||
      normalized.includes("schema cache"));
}

function isMissingPracticeDebriefReplaySchema(message: string): boolean {
  const normalized = message.toLowerCase();
  const referencesReplaySchema =
    normalized.includes("last_debrief_request_id") ||
    normalized.includes("last_debrief_result") ||
    normalized.includes("last_debrief_started_at") ||
    normalized.includes("debrief_request_ledger");
  return referencesReplaySchema &&
    (normalized.includes("schema cache") ||
      normalized.includes("could not find") ||
      normalized.includes("does not exist") ||
      normalized.includes("undefined_column"));
}

function isMissingBeginnerHintLedgerSchema(message: string): boolean {
  const normalized = message.toLowerCase();
  const referencesBeginnerHintLedger = normalized.includes("practice_mode") ||
    normalized.includes("temperature_score") ||
    normalized.includes("familiarity_score") ||
    normalized.includes("hint_count");
  return referencesBeginnerHintLedger &&
    (normalized.includes("schema cache") ||
      normalized.includes("could not find") ||
      normalized.includes("does not exist") ||
      normalized.includes("undefined_column"));
}

function isMissingDualAxisLearningSchema(message: string): boolean {
  const normalized = message.toLowerCase();
  const referencesDualAxisLearning = normalized.includes("familiarity_score") ||
    normalized.includes("partner_mood") ||
    normalized.includes("partner_inner_thought") ||
    normalized.includes("assert_practice_learning_ready") ||
    normalized.includes("update_practice_learning_state") ||
    normalized.includes("commit_practice_chat_turn");
  return referencesDualAxisLearning &&
    (normalized.includes("schema cache") ||
      normalized.includes("could not find") ||
      normalized.includes("does not exist") ||
      normalized.includes("undefined_column"));
}

function mapLedgerError(message: string): { error: string; status: number } {
  if (isMissingPracticeHintRpc(message)) {
    return { error: "practice_hint_not_ready", status: 503 };
  }
  if (isMissingPracticeDebriefRpc(message)) {
    return { error: "practice_debrief_not_ready", status: 503 };
  }
  if (message.includes("PRACTICE_DEBRIEF_LEDGER_INVALID")) {
    return { error: "practice_debrief_not_ready", status: 503 };
  }
  if (message.includes("PRACTICE_LEARNING_NOT_READY")) {
    return { error: "practice_learning_not_ready", status: 503 };
  }
  if (isMissingDualAxisLearningSchema(message)) {
    return { error: "practice_learning_not_ready", status: 503 };
  }
  if (message.includes("PRACTICE_SESSION_COMPLETE")) {
    return { error: "practice_session_complete", status: 409 };
  }
  if (message.includes("PRACTICE_SESSION_NOT_STARTED")) {
    return { error: "practice_session_not_started", status: 403 };
  }
  if (message.includes("PRACTICE_HINT_LIMIT")) {
    return { error: "practice_hint_limit", status: 403 };
  }
  if (message.includes("PRACTICE_HINT_BEGINNER_ONLY")) {
    return { error: "practice_hint_beginner_only", status: 403 };
  }
  if (message.includes("PRACTICE_HINT_IN_FLIGHT")) {
    return { error: "practice_hint_in_flight", status: 403 };
  }
  if (message.includes("PRACTICE_HINT_PREFETCH_PENDING")) {
    return { error: "practice_hint_prefetch_pending", status: 409 };
  }
  if (message.includes("PRACTICE_HINT_OWNER_MISMATCH")) {
    return { error: "practice_hint_in_flight", status: 403 };
  }
  if (
    message.includes("PRACTICE_HINT_STALE") ||
    message.includes("PRACTICE_HINT_PREFETCH_NOT_FOUND") ||
    message.includes("PRACTICE_HINT_STATE_MISMATCH") ||
    message.includes("PRACTICE_HINT_NOT_CLAIMED") ||
    message.includes("PRACTICE_HINT_REPLACEMENT_NOT_READY")
  ) {
    return { error: "practice_hint_stale", status: 409 };
  }
  if (message.includes("PRACTICE_DEBRIEF_LIMIT")) {
    return { error: "practice_debrief_limit", status: 403 };
  }
  if (message.includes("PRACTICE_MODE_LOCKED")) {
    return { error: "practice_mode_locked", status: 409 };
  }
  if (message.includes("PRACTICE_INVALID_MODE")) {
    return { error: "invalid_practiceMode", status: 400 };
  }
  return { error: "session_state_failed", status: 500 };
}

function remainingFrom(
  sub: SubscriptionRow,
  limits: { monthly: number; daily: number },
  deducted: number,
): { monthlyRemaining: number; dailyRemaining: number } {
  return {
    monthlyRemaining: Math.max(
      0,
      limits.monthly - sub.monthly_messages_used - deducted,
    ),
    dailyRemaining: Math.max(
      0,
      limits.daily - sub.daily_messages_used - deducted,
    ),
  };
}

function preparedSubscriptionFromRpc(value: unknown): SubscriptionRow | null {
  const row = Array.isArray(value) ? value[0] : value;
  if (!isPlainObject(row)) return null;
  const tier = row.tier;
  const monthlyUsed = row.monthly_messages_used;
  const dailyUsed = row.daily_messages_used;
  const dailyResetAt = row.daily_reset_at;
  const monthlyResetAt = row.monthly_reset_at;
  if (
    (typeof tier !== "string" && tier !== null) ||
    typeof monthlyUsed !== "number" ||
    !Number.isInteger(monthlyUsed) ||
    monthlyUsed < 0 ||
    typeof dailyUsed !== "number" ||
    !Number.isInteger(dailyUsed) ||
    dailyUsed < 0 ||
    (typeof dailyResetAt !== "string" && dailyResetAt !== null) ||
    (typeof monthlyResetAt !== "string" && monthlyResetAt !== null)
  ) {
    return null;
  }
  return {
    tier,
    monthly_messages_used: monthlyUsed,
    daily_messages_used: dailyUsed,
    daily_reset_at: dailyResetAt,
    monthly_reset_at: monthlyResetAt,
  };
}

function firstRpcRow(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function hintRequestLedgerRowFromDb(
  value: unknown,
): HintRequestLedgerRow | null | undefined {
  if (value === null || value === undefined) return null;
  if (!isPlainObject(value)) return undefined;
  const state = value.state;
  const charged = value.charged;
  if (
    (state !== "generating" && state !== "prefetched" &&
      state !== "settled") ||
    typeof charged !== "boolean"
  ) {
    return undefined;
  }
  return {
    state,
    charged,
    result: value.result ?? null,
    isPrefetch: value.is_prefetch === true,
    legacyReplacementPending: value.legacy_replacement_pending === true,
  };
}

function logHintPrefetchTelemetry(opts: {
  outcome: HintPrefetchTelemetryOutcome;
  reason: HintPrefetchTelemetryReason;
  practiceMode: PracticeLearningMode;
}): void {
  if (opts.practiceMode === "standard") return;
  logInfo(
    "practice_chat_hint_prefetch",
    buildHintPrefetchTelemetry({
      outcome: opts.outcome,
      reason: opts.reason,
      practiceMode: opts.practiceMode,
    }),
  );
}

function prefetchFailureReason(
  failure: PracticeGenerationFailureClass | null,
): HintPrefetchTelemetryReason {
  return failure ?? "unknown";
}

function practiceModeFromLedger(value: unknown): PracticeLearningMode {
  return value === "beginner" || value === "game" ? value : "standard";
}

function explicitPracticeModeFromLedger(
  value: unknown,
): PracticeLearningMode | null {
  return value === "beginner" || value === "standard" || value === "game"
    ? value
    : null;
}

/// Game 只看角色稀有度＝SR（2026-08-13 拍板）。原本還要求 server 端有該位的
/// 翻牌紀錄，但圖鑑解鎖是裝置本機記錄、翻牌事件跟著帳號走，換帳號／刪帳號重建
/// 後兩邊必然對不上，使用者會看到一個點得下去卻永遠 403 的 Game。
/// 「要抽到才遇得到 SR」本來就由翻牌鏈路把關，這裡不再重複檢查。
function gameModeAllowedForProfile(
  request: ReturnType<typeof validateRequest>,
): boolean {
  return request.practiceMode !== "game" ||
    request.profile.girl.rarity === "sr";
}

function temperatureFromLedger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function familiarityFromLedger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function partnerMoodFromLedger(value: unknown): PartnerMood | null {
  if (
    value === "neutral" ||
    value === "curious" ||
    value === "amused" ||
    value === "comfortable" ||
    value === "guarded" ||
    value === "annoyed"
  ) {
    return value;
  }
  return null;
}

function partnerInnerThoughtFromLedger(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ").slice(0, 80);
  return trimmed.length > 0 ? trimmed : null;
}

function partnerStateFromLedger(row: SessionLedger): PartnerState | null {
  const mood = partnerMoodFromLedger(row.partnerMood);
  const innerThought = partnerInnerThoughtFromLedger(row.partnerInnerThought);
  if (!mood && !innerThought) return null;
  return {
    mood: mood ?? "neutral",
    innerThought: innerThought ?? "",
  };
}

function requestLooksLikeContinuation(
  request: ReturnType<typeof validateRequest>,
): boolean {
  return request.roundIndex > 1 ||
    !!request.memorySummary ||
    request.turns.length > 1 ||
    request.turns.some((turn) => turn.role === "ai") ||
    (!!request.visiblePracticeThreadId &&
      request.visiblePracticeThreadId !== request.sessionId);
}

function promptPartnerStateForRequest(
  ledger: SessionLedger,
  request: ReturnType<typeof validateRequest>,
  threadState?: PracticeRelationshipThreadState | null,
): PartnerState | null {
  const authoritative = partnerStateFromLedger(ledger);
  if (authoritative) return authoritative;
  if (threadState?.partnerState) return threadState.partnerState;
  if (ledger.exists || !requestLooksLikeContinuation(request)) return null;
  return request.continuationPartnerState ?? null;
}

async function fetchRelationshipThreadState(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  visibleThreadId: string;
}): Promise<PracticeRelationshipThreadState | null> {
  const { data, error } = await opts.supabase
    .from("practice_relationship_threads")
    .select(
      "memory_summary, partner_mood, partner_inner_thought, relationship_score, temperature_score, familiarity_score, profile_id, practice_mode, invite_stage, recent_facts",
    )
    .eq("user_id", opts.userId)
    .eq("visible_thread_id", opts.visibleThreadId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return parseRelationshipThreadRow(data);
}

function hintCountFromLedger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : 0;
}

interface LearningStateUpdateResult {
  updated: boolean;
  temperatureScore: number | null;
  familiarityScore: number | null;
  partnerMood: PartnerMood | null;
  partnerInnerThought: string | null;
}

function learningStateUpdateResultFromData(
  data: unknown,
): LearningStateUpdateResult {
  const row = Array.isArray(data) ? data[0] : data;
  return {
    updated: !(isPlainObject(row) && row.updated === false),
    temperatureScore: isPlainObject(row)
      ? temperatureFromLedger(row.temperature_score)
      : null,
    familiarityScore: isPlainObject(row)
      ? familiarityFromLedger(row.familiarity_score)
      : null,
    partnerMood: isPlainObject(row)
      ? partnerMoodFromLedger(row.partner_mood)
      : null,
    partnerInnerThought: isPlainObject(row)
      ? partnerInnerThoughtFromLedger(row.partner_inner_thought)
      : null,
  };
}

function partnerStateFromUpdateResult(
  result: LearningStateUpdateResult,
): PartnerState | null {
  if (!result.partnerMood && !result.partnerInnerThought) return null;
  return {
    mood: result.partnerMood ?? "neutral",
    innerThought: result.partnerInnerThought ?? "",
  };
}

function defaultPartnerState(): PartnerState {
  return { mood: "neutral", innerThought: "" };
}

/**
 * DB 回的分數是權威值。PR #88 G2：回給 App 的 delta 也改成實際變化量（DB 新
 * 分數減掉這次 CAS 比對用的舊分數）——分數被夾在 0／100（或 DB 每輪上限）時，
 * 畫面不會在 100 分還顯示「+4」。DB 沒回分數時沿用計算出的分數（它本來就是
 * 夾過 0～100 的 expected＋delta），delta 一樣用「分數減舊分數」，兩條分支同一
 * 個定義。
 */
function withAuthoritativeLearningScores(
  judgement: LearningJudgement,
  result: LearningStateUpdateResult,
  expectedTemperature: number,
  expectedFamiliarity: number,
): LearningJudgement {
  const score = result.temperatureScore ?? judgement.score;
  const familiarityScore = result.familiarityScore ??
    judgement.familiarityScore;
  const delta = score - expectedTemperature;
  const familiarityDelta = familiarityScore - expectedFamiliarity;
  const stage = relationshipStageFor(familiarityScore, score);
  return {
    ...judgement,
    score,
    delta,
    band: temperatureBandFor(score),
    familiarityScore,
    familiarityDelta,
    stage: stage.stage,
    stageLabel: stage.label,
    partnerState: partnerStateFromUpdateResult(result) ??
      judgement.partnerState ?? defaultPartnerState(),
  };
}

/**
 * PR #88 G2：分類成功與 fallback 的寫入都失敗時，DB 沒有任何變化，回給 App 的
 * 就是 DB 最後回報的分數（沒回報就用這輪開始時讀到的）、兩軸 delta 0；不回傳
 * 算出來卻沒寫進去的分數（例如確定性越界的 -12），免得畫面先掉、下一輪又跳回
 * DB 的值。classification 保留，冒犯階梯照用。
 */
function withUnwrittenLearningScores(
  judgement: LearningJudgement,
  currentTemperature: number,
  currentFamiliarity: number,
  currentPartnerState: PartnerState | null | undefined,
): LearningJudgement {
  const score = clampTemperature(currentTemperature);
  const familiarityScore = clampTemperature(currentFamiliarity);
  const stage = relationshipStageFor(familiarityScore, score);
  return {
    ...judgement,
    score,
    delta: 0,
    band: temperatureBandFor(score),
    familiarityScore,
    familiarityDelta: 0,
    stage: stage.stage,
    stageLabel: stage.label,
    partnerState: currentPartnerState ?? defaultPartnerState(),
  };
}

/**
 * heat-response-v1：這一輪判完之後要存的升溫紀錄、她還在不在意，和畫面上的階段字與原因。
 * 只在 PRACTICE_HEAT_RESPONSE 開著、有分數的模式才呼叫；分數本身一個都不動。
 */
function heatStateAfterTurn(opts: {
  judgement: LearningJudgement;
  /** 存檔裡的升溫紀錄，原樣傳進來（同一則重送時由這裡退回它記著的前一份）。 */
  stored: ProbeState | null;
  fallbackMood: PartnerMood | null;
  /** 這一輪因為溫度多說了哪一種；沒有就是 null。 */
  move: HeatMove | null;
  /** 這一輪開始以前她還在不在意（`heatStyleBeforeTurn`）。 */
  wasRepairing: boolean;
  /** 這一輪寫進她指令的關係階段（新手）；Game 沒有。 */
  stage: RelationshipStage | undefined;
  request: ReturnType<typeof validateRequest>;
  /** 換場時 `since` 接著數的起點（`carriedProbeSince`）；沒有就是 undefined。 */
  carriedSince: number | undefined;
}): {
  probe: ProbeState;
  repairing: boolean;
  shown: { stageLabel: string; reason: string };
} {
  const { judgement } = opts;
  const mood = judgement.partnerState?.mood ?? opts.fallbackMood;
  // 回暖只看這一輪自己判出來的心情：判定對她這一則的心情有把握，或他這句越界（那一種一定
  // 算防備）。沒把握時 `partnerState` 沿用的是讀回來的舊心情（帳本或關係列，分不出是哪一位
  // 角色留下的），不拿來開始或結束「還在意」。
  const { classification } = judgement;
  const judgedMood: PartnerMood | null =
    classification.boundary === "overstep" ||
      classification.connection === "overstepped"
      ? classification.partnerMood === "annoyed" ? "annoyed" : "guarded"
      : classification.moodConfidence >= MOOD_STICKINESS_CONFIDENCE
      ? classification.partnerMood
      : null;
  // 已經 100 度時分數不會再動，接得好照樣算升溫；她起了防備、整段沒那麼熱、或她只回已讀的
  // 那一則不算。
  const rose = judgement.delta > 0 ||
    (judgement.score === 100 &&
      judgement.classification.connection === "caught" &&
      mood !== "guarded" && mood !== "annoyed" &&
      (judgement.deltaCapApplied ?? "none") === "none" &&
      heldBackBy(judgement.classification, judgement.score) === "none");
  const keys = heatTurnKeys(opts.request.turns);
  // 她起防備或被惹到就開始算還在意；他這句真的讓她升溫（判定對她的心情也要有把握），或她
  // 心情轉好，才算過去。判定壞掉的那一輪沒有升溫、心情照舊，所以原本在意的照樣在意。
  const nowRepairing = nextRepairing(opts.wasRepairing, {
    mood: judgedMood,
    rose: rose &&
      judgement.classification.moodConfidence >= MOOD_STICKINESS_CONFIDENCE,
  });
  // 他只是說不想講、有急事（`setAside`）：不能因為這句就變成她在意他做錯什麼。
  const repairing = nowRepairing &&
    (opts.wasRepairing || !judgement.classification.setAside);
  return {
    repairing,
    probe: nextProbeState(probeStateBefore(opts.stored, keys), {
      rose,
      // 判斷器讀過她這一則，確認她真的在探他才算。判定壞掉、沒判（欄位不在）都當沒探：
      // 下一輪不會憑這個判他接穩或沒接穩。
      probed: judgement.classification.aiProbedThisTurn === true,
      // 同一則重送、這次沒多說：第一次有多說的話照樣記著（那一則她真的多說過），下一則
      // 才不會連著再說。
      move: opts.move ??
        (isResend(opts.stored, keys) ? opts.stored.move ?? null : null),
      keys,
      session: heatSessionKey(opts.request.sessionId),
      ...(opts.carriedSince !== undefined
        ? { carriedSince: opts.carriedSince }
        : {}),
    }),
    shown: {
      // 畫面跟她一致：還在意就寫「先聊原本的話題」；不然照分數，但不比她願意聊的更前面
      // （新手：下一輪她最多從這一輪的階段往上一階；Game 沒有這一段，照分數）。
      stageLabel: shownStageLabel(judgement.stage, {
        effective: opts.stage === undefined ? null : effectiveStageFor({
          familiarityScore: judgement.familiarityScore,
          temperatureScore: judgement.score,
          mood,
          userTurnCount: practiceUserTurnCount(opts.request.turns),
          difficulty: opts.request.profile.difficulty,
          previous: opts.stage,
          repairing,
        }).stage,
        repairing,
      }),
      // 他有要緊的事、不想講、在道歉或收尾，而這輪剛好不加不減：不寫「沒接到她」。
      reason: judgement.delta === 0 &&
          judgement.classification.connection === "neutral" &&
          isQuietTurn(
            opts.request.turns.filter((turn) => turn.role === "user").at(-1)
              ?.text ?? "",
          )
        ? QUIET_TURN_REASON
        : judgement.reason,
    },
  };
}

function learningJudgementResponse(
  judgement: LearningJudgement,
  /** heat-response-v1：畫面要寫的階段與原因（`heatStateAfterTurn`）；省略＝照分數。 */
  shown: { stageLabel: string; reason: string } = judgement,
): Record<string, unknown> {
  return {
    score: judgement.score,
    delta: judgement.delta,
    band: judgement.band,
    reason: shown.reason,
    familiarityScore: judgement.familiarityScore,
    familiarityDelta: judgement.familiarityDelta,
    stageLabel: shown.stageLabel,
    partnerState: judgement.partnerState,
  };
}

function shouldProtectAppliedHint(opts: {
  request: ReturnType<typeof validateRequest>;
  classification: TurnClassification;
  currentTemperature: number;
  currentFamiliarity: number;
}): boolean {
  if (!opts.request.appliedHintType) return false;
  if (
    deterministicOverstepClassificationForSnapshot({
      request: opts.request,
      currentTemperature: opts.currentTemperature,
      currentFamiliarity: opts.currentFamiliarity,
    })
  ) {
    return false;
  }
  // PR #88 B1（Codex 指出、Eric 2026-10-03 拍板）：分類器判 pushy／overstep
  // 時，原封貼也不保護——維持 8/11「有壓迫感一律扣分」。保底改成 0 之後若照舊
  // 保護，這類負分會被抬成 0。
  if (opts.classification.boundary !== "safe") return false;
  if (isExactAppliedHint(opts.request)) {
    return true;
  }
  if (!opts.request.appliedHintText) return false;
  return opts.classification.hintAlignment === "aligned" &&
    opts.classification.connection !== "defensive" &&
    opts.classification.connection !== "overstepped" &&
    opts.classification.testHandling !== "failed" &&
    appliedHintTextMatch(opts.request) === "small_edit";
}

function isExactAppliedHint(
  request: ReturnType<typeof validateRequest>,
): boolean {
  const source = appliedHintSourceText(request);
  return source !== null &&
    isUnchangedHintText(source, lastUserText(request.turns));
}

/**
 * 受保護的提示（原封貼，或小幅修改且分類器判對齊）：只保證這一輪不扣分
 * （PR #88 Eric 決定 2，2026-10-03）。保底一律 0，新手與 Game 一致；不再補
 * 「熟悉度上升就熱度至少 +1」。要加分仍得靠分類器判的正向證據，新手獎勵閘門與
 * Game 的 canEarnPositive 照常把關。只有真的把負分抬回 0 時才改寫 reason，
 * 而且一律寫「維持不降溫」——正分不是保護給的，後面的閘門也可能再把它歸零。
 */
function protectAppliedHintTemperature(
  judgement: LearningJudgement,
  currentTemperature: number,
  currentFamiliarity: number,
  protectedHint: boolean,
): LearningJudgement {
  if (!protectedHint) return judgement;
  const protectedHeatDelta = Math.max(judgement.delta, 0);
  const protectedFamiliarityDelta = Math.max(judgement.familiarityDelta, 0);
  if (
    protectedHeatDelta === judgement.delta &&
    protectedFamiliarityDelta === judgement.familiarityDelta
  ) {
    return judgement;
  }
  const score = clampTemperature(currentTemperature + protectedHeatDelta);
  const familiarityScore = clampTemperature(
    currentFamiliarity + protectedFamiliarityDelta,
  );
  const stage = relationshipStageFor(familiarityScore, score);
  return {
    ...judgement,
    score,
    delta: protectedHeatDelta,
    band: temperatureBandFor(score),
    familiarityScore,
    familiarityDelta: protectedFamiliarityDelta,
    stage: stage.stage,
    stageLabel: stage.label,
    reason: "套用提示回覆，維持不降溫",
  };
}

function fallbackLearningJudgement(
  currentTemperature: number,
  currentFamiliarity: number,
  currentPartnerState?: PartnerState | null,
): LearningJudgement {
  const score = clampTemperature(currentTemperature);
  const familiarityScore = clampTemperature(currentFamiliarity);
  const stage = relationshipStageFor(familiarityScore, score);
  return {
    score,
    delta: 0,
    band: temperatureBandFor(score),
    reason: "低影響回合，先保守調整",
    familiarityScore,
    familiarityDelta: 0,
    stage: stage.stage,
    stageLabel: stage.label,
    classification: {
      impact: "minor",
      connection: "neutral",
      testHandling: "none",
      boundary: "safe",
      hintAlignment: "none",
      partnerMood: "neutral",
      moodConfidence: 0,
      innerThought: "",
    },
    partnerState: currentPartnerState ?? defaultPartnerState(),
  };
}

async function assertPracticeLearningReady(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
}): Promise<void> {
  const { error } = await opts.supabase.rpc("assert_practice_learning_ready", {
    p_user_id: opts.userId,
    p_session_id: opts.sessionId,
  });
  if (error) {
    throw new Error(error.message);
  }
}

async function updateLearningState(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  expectedTemperature: number;
  expectedFamiliarity: number;
  judgement: LearningJudgement;
}): Promise<LearningStateUpdateResult> {
  const { data, error } = await opts.supabase.rpc(
    "update_practice_learning_state",
    {
      p_user_id: opts.userId,
      p_session_id: opts.sessionId,
      p_expected_temperature_score: opts.expectedTemperature,
      p_expected_familiarity_score: opts.expectedFamiliarity,
      p_temperature_delta: opts.judgement.delta,
      p_familiarity_delta: opts.judgement.familiarityDelta,
      p_partner_mood: opts.judgement.partnerState?.mood ?? "neutral",
      p_partner_inner_thought: opts.judgement.partnerState?.innerThought ?? "",
    },
  );
  if (error) {
    throw new Error(error.message);
  }
  return learningStateUpdateResultFromData(data);
}

/** 小失誤補得快那兩支 RPC 最多等多久：等不到就當失敗，不能拖住已經扣點的請求。 */
const HEAT_REFILL_READ_TIMEOUT_MS = 1_500;
const HEAT_REFILL_WRITE_TIMEOUT_MS = 2_500;

type HeatRefillRpcAnswer = Awaited<ReturnType<PracticeSupabaseClient["rpc"]>>;
/** supabase-js 的查詢可以接 AbortSignal（`.abortSignal()`）；測試的假 client 沒有。 */
type AbortableHeatRefillRpc = PromiseLike<HeatRefillRpcAnswer> & {
  abortSignal?: (signal: AbortSignal) => PromiseLike<HeatRefillRpcAnswer>;
};

/**
 * 送一支 RPC，最多等 `timeoutMs`。等不到就回 `"timeout"`，並且把那個請求取消掉（client 支援
 * 的話）；取消不保證資料庫那邊沒做完，所以呼叫端一律把 `"timeout"` 當成敗不明。計時器一定
 * 清掉（Deno 的測試會檢查）。
 */
async function heatRefillRpcWithin(
  supabase: PracticeSupabaseClient,
  fn: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<HeatRefillRpcAnswer | "timeout"> {
  const controller = new AbortController();
  let handle: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = supabase.rpc(fn, params) as AbortableHeatRefillRpc;
    return await Promise.race([
      typeof query.abortSignal === "function"
        ? query.abortSignal(controller.signal)
        : query,
      new Promise<"timeout">((resolve) => {
        handle = setTimeout(() => {
          controller.abort();
          resolve("timeout");
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (handle !== undefined) clearTimeout(handle);
  }
}

/** RPC 回一列：PostgREST 給的是只有一列的陣列，也接受直接給物件。其餘都是 null。 */
function singleRpcRow(data: unknown): Record<string, unknown> | null {
  const row = Array.isArray(data) && data.length === 1 ? data[0] : data;
  return isPlainObject(row) ? row : null;
}

const isScore = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 &&
  value <= 100;
const isStoredRefill = (value: unknown): value is number | null =>
  value === null || heatRefillFromStored(value) !== null;

/** 這一場的帳本列現在記著多少待補。`tracked: false`＝這一輪不記也不用待補。 */
type HeatRefillRead =
  | { tracked: false }
  | { tracked: true; stored: number | null };

/**
 * heat-scoring-v1「小失誤補得快」：讀這一場、這位角色還有幾分沒補回來。函式還沒上
 * （migration 沒套）、讀失敗、等超過期限、回來的東西有任何一格不對，一律回
 * `tracked: false`——這一輪就照沒有待補的算法走原本那支 `update_practice_learning_state`，
 * 不影響回應。永遠不丟錯。
 */
async function readHeatRefillFailOpen(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  profileId: string;
}): Promise<HeatRefillRead> {
  let problem = "unexpected_result";
  try {
    const answer = await heatRefillRpcWithin(
      opts.supabase,
      "get_practice_heat_refill",
      {
        p_user_id: opts.userId,
        p_session_id: opts.sessionId,
        p_profile_id: opts.profileId,
      },
      HEAT_REFILL_READ_TIMEOUT_MS,
    );
    if (answer === "timeout") {
      problem = "timeout";
    } else if (answer.error) {
      problem = answer.error.message;
    } else {
      const row = singleRpcRow(answer.data);
      if (
        row && row.session_exists === true && isStoredRefill(row.heat_refill)
      ) {
        return { tracked: true, stored: row.heat_refill };
      }
    }
  } catch (e) {
    problem = getErrorMessage(e);
  }
  logWarn("practice_heat_refill_read_failed", {
    user: summarizeUser(opts.userId),
    error: problem,
  });
  return { tracked: false };
}

/**
 * `answered`＝資料庫有回答，而且每一格都看得懂（寫進去了，或對不上、帶回現在的值）。
 * `missing`＝確定那支函式不存在（migration 沒套），什麼都沒寫。
 * `unknown`＝其餘一切：等超過期限、任何其他錯誤、回來的東西有一格不對。不知道有沒有寫進去。
 */
type HeatRefillWrite =
  | {
    kind: "answered";
    result: LearningStateUpdateResult;
    stored: number | null;
  }
  | { kind: "missing" }
  | { kind: "unknown" };

/** PostgREST 找不到函式、Postgres 的 undefined_function：只有這兩個碼算「確定不存在」。 */
const MISSING_FUNCTION_CODES = ["PGRST202", "42883"];

/**
 * 分數和待補同一筆寫入（`update_practice_learning_state_v3`）：兩個分數和資料庫記著的、這位
 * 角色的待補都跟這一輪拿來算的一樣才寫，所以同一份待補不會被兩個請求各用一次。永遠不丟錯；
 * 錯誤訊息只進 log，不往上丟（那段訊息帶著函式名，會被誤認成「學習欄位還沒建好」而回 503）。
 *
 * 新的待補不是這裡算了送過去的：只送這一輪的做法（`heatRefillRuleFor`），資料庫照它這一筆
 * 實際寫入的溫度變化自己算（下限 0、上限 100、一輪的加減上限都算在內）。寫進去之後，拿帶回來
 * 的溫度用同一條式子核對一次，對不上就當成敗不明。
 *
 * 只打 v3。v2（請求自己帶新的待補）留在資料庫裡給還沒換版的 Edge 用，這裡不退回去用它：
 * 兩支在同一支 migration 裡，不會只有 v2 沒有 v3；v3 不存在就是 migration 沒套，走舊函式。
 */
async function updateLearningStateWithRefill(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  profileId: string;
  expectedTemperature: number;
  expectedFamiliarity: number;
  judgement: LearningJudgement;
  expectedRefill: number | null;
}): Promise<HeatRefillWrite> {
  const failed = (kind: "missing" | "unknown", error: string) => {
    logWarn("practice_heat_refill_write_failed", {
      user: summarizeUser(opts.userId),
      applied: kind === "missing" ? "no" : "unknown",
      error,
    });
    return { kind };
  };
  try {
    const answer = await heatRefillRpcWithin(
      opts.supabase,
      "update_practice_learning_state_v3",
      {
        p_user_id: opts.userId,
        p_session_id: opts.sessionId,
        p_expected_temperature_score: opts.expectedTemperature,
        p_expected_familiarity_score: opts.expectedFamiliarity,
        p_temperature_delta: opts.judgement.delta,
        p_familiarity_delta: opts.judgement.familiarityDelta,
        p_partner_mood: opts.judgement.partnerState?.mood ?? "neutral",
        p_partner_inner_thought: opts.judgement.partnerState?.innerThought ??
          "",
        p_profile_id: opts.profileId,
        p_expected_heat_refill: opts.expectedRefill,
        p_heat_refill_rule: heatRefillRuleFor(opts.judgement.classification),
      },
      HEAT_REFILL_WRITE_TIMEOUT_MS,
    );
    if (answer === "timeout") return failed("unknown", "timeout");
    if (answer.error) {
      const code = (answer.error as { code?: unknown }).code;
      return failed(
        typeof code === "string" && MISSING_FUNCTION_CODES.includes(code)
          ? "missing"
          : "unknown",
        answer.error.message,
      );
    }
    const row = singleRpcRow(answer.data);
    if (
      !row || typeof row.updated !== "boolean" ||
      !isScore(row.temperature_score) || !isScore(row.familiarity_score) ||
      !(row.partner_mood === null ||
        partnerMoodFromLedger(row.partner_mood) !== null) ||
      !(row.partner_inner_thought === null ||
        typeof row.partner_inner_thought === "string") ||
      !isStoredRefill(row.heat_refill) ||
      // 寫進去了，帶回來的待補就該是照帶回來的溫度（帳本實際動了幾度）算出來的那個數字。
      (row.updated &&
        row.heat_refill !== nextHeatRefill(
            opts.expectedRefill ?? 0,
            heatRefillRuleFor(opts.judgement.classification),
            row.temperature_score - clampTemperature(opts.expectedTemperature),
          ))
    ) {
      return failed("unknown", "unexpected_result");
    }
    return {
      kind: "answered",
      result: learningStateUpdateResultFromData(row),
      stored: row.heat_refill,
    };
  } catch (e) {
    return failed("unknown", getErrorMessage(e));
  }
}

async function persistGameStateFailOpen(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  gameState: PersistedGameState;
}): Promise<void> {
  const { error } = await opts.supabase.rpc("update_practice_game_state", {
    p_user_id: opts.userId,
    p_session_id: opts.sessionId,
    p_game_state: opts.gameState,
  });
  if (error) {
    logWarn("practice_game_state_update_failed", {
      user: summarizeUser(opts.userId),
      error: error.message,
    });
  }
}

/**
 * Codex R2 P2：回傳「這一次寫入有沒有成功」。既有呼叫端（beginner／game）
 * 忽略回傳值＝行為一字不變；standard 的 `statePersisted` telemetry 需要真實
 * 結果，不能假設 fail-open 的呼叫一定寫進去了。
 */
async function upsertRelationshipThreadFailOpen(opts: {
  supabase: PracticeSupabaseClient;
  params: ReturnType<typeof buildRelationshipThreadRpcParams>;
}): Promise<boolean> {
  const { error } = await opts.supabase.rpc(
    "upsert_practice_relationship_thread",
    opts.params,
  );
  if (error) {
    logWarn("practice_relationship_thread_upsert_failed", {
      user: summarizeUser(String(opts.params.p_user_id)),
      error: error.message,
    });
    return false;
  }
  return true;
}

/**
 * Phase 5 WP3：thread 的 `memory_summary` 單欄寫入（寫進去或清成 NULL）。
 *
 * **只 UPDATE 這一欄，不走 `upsert_practice_relationship_thread`**
 * （Codex R1 P1）：那支 RPC 的 `practice_mode`／三個分數／`recent_facts` 是整包
 * 覆寫，而檢討是一支長跑的請求——它在請求開頭讀到的 thread 快照，寫回時可能
 * 已經被同一個 thread 的聊天輪次更新過，帶回舊值就是把別人的寫入蓋掉。
 * 那支 RPC 也**清不掉**這一欄：`NULLIF(left(COALESCE(p_memory_summary,''),1000),'')`
 * 把 null 與空字串都變成 NULL，而 `ON CONFLICT` 對這一欄是 COALESCE，
 * 等於「傳什麼都保留舊值」（Codex R2 P1 的清除需求只能走這條 UPDATE）。
 *
 * WHERE 同時綁 `user_id`／`visible_thread_id`／`profile_id` 三欄：跨使用者隔離、
 * 換角色（同一個 visible thread 換人）都靠這三個條件擋掉，命中 0 列＝跳過。
 *
 * `updated_at`／`last_interaction_at` 刻意不帶：表上沒有觸發器，這一欄是檢討
 * 的副產品而不是新的互動，聊天輪次已經把互動時間推進過了。
 *
 * fail-open：任何錯誤（回 error 或整個 reject）都只 warn，呼叫端照樣走完。
 */
async function updateThreadMemorySummaryFailOpen(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  visibleThreadId: string;
  profileId: string;
  /** `null`＝把這一列的記憶清掉（換角色時）。 */
  memorySummary: string | null;
}): Promise<"thread_missing" | "write_failed" | null> {
  try {
    const { data, error } = await opts.supabase
      .from("practice_relationship_threads")
      .update({ memory_summary: opts.memorySummary })
      .eq("user_id", opts.userId)
      .eq("visible_thread_id", opts.visibleThreadId)
      .eq("profile_id", opts.profileId)
      .select("visible_thread_id");
    if (error) {
      logWarn("practice_relationship_thread_memory_write_failed", {
        user: summarizeUser(opts.userId),
        error: error.message,
      });
      return "write_failed";
    }
    // 命中 0 列＝這個 thread 還沒有列（檢討前一輪聊天都沒寫過），或這一列
    // 已經是別的角色的。兩種都只跳過，不建列。
    if (!Array.isArray(data) || data.length === 0) return "thread_missing";
    return null;
  } catch (e) {
    logWarn("practice_relationship_thread_memory_write_failed", {
      user: summarizeUser(opts.userId),
      error: getErrorMessage(e),
    });
    return "write_failed";
  }
}

async function judgeLearningState(opts: {
  deps: PracticeChatHandlerDeps;
  apiKey: string;
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  currentTemperature: number;
  currentFamiliarity: number;
  currentPartnerState?: PartnerState | null;
  request: ReturnType<typeof validateRequest>;
  reply: string;
  /** reply-style-v1（PR-4）：她的個人基準給 partnerMood 分類器；null＝逐字不變。 */
  replyStyle?: ReplyStyleProfile | null;
  /** conversation-agency-v1 Phase 2：off＝分類器 prompt／schema 與 delta 逐字不變。 */
  agencyMode?: AgencyMode;
  /** 這一輪 agency 證據算出的 unresolvedCount；旗標 off 時不使用。 */
  agencyEvidenceUnresolvedCount?: number;
  /**
   * 同一個詞原樣再丟一次（Codex round-2 P1-3）：這一格原本只走 planner 的
   * forced `end_low_value_loop`，永遠碰不到 delta cap，所以「連貫 ＋ 一直重複
   * 同一個詞」還是拿得到正分。現在餵進 cap，重複永遠壓成 repetitive。
   */
  agencyEvidenceRepeatedExactToken?: boolean;
  /**
   * Phase 4.5a 刀 3：這一輪 planner forced `cold_return`（不收斂階梯的「回來
   * 但冷」）。旗標 off 時永遠 false。
   */
  agencyColdReturn?: boolean;
  /**
   * PR #88 D：這一輪她只回「（已讀）」（planner forced `read_only` 或性冒犯
   * 階梯第二格）。旗標 off 時永遠 false。
   */
  agencyReadOnly?: boolean;
  /** PR #88 D：這一輪是性冒犯階梯的冷回格。階梯旗標未開時永遠 false。 */
  agencyOffenseCold?: boolean;
  /** PRACTICE_SELF_CONSISTENCY：可信自我來源多一句她在哪裡工作。省略＝逐字不變。 */
  selfConsistency?: boolean;
  /** Phase 3.5：分類器的可信自我來源；旗標 off 時 buildTurnClassifierMessages 不用。 */
  memorySummary?: string | null;
  herRecentMoments?: readonly MomentMemoryPost[];
  /** 生活圈 PR-10（修訂四十三）：足跡裡她那一側的事實；沒注入足跡時是空的。 */
  herCircleFootprintLines?: readonly string[];
  /**
   * 生活圈 PR-10：這一輪的聊天注入了足跡段（旗標開、他同意、角色對得上）。分類器失敗的 warn
   * 這時只記錯誤類別（#175 主審第 1 輪 P1）；沒注入時照舊記全文，旗標關著一字不變。
   */
  circleFootprintInjected?: boolean;
  /**
   * issue #283（`PRACTICE_SCORE_PREMISE_GATE`）：分類器多回答「她有沒有出題」「整段大概幾度」，
   * 並套三道只夾正分的閘。省略／false＝prompt、schema、分數逐位元組照舊。
   */
  scorePremiseGate?: boolean;
  /**
   * PRACTICE_HEAT_SCORING：Game 的「只問不聊」等只看最近六則，擋下加分的那一則原因
   * 換成新的；沒接住最多 0 分；合理的拒答不扣分；她不想講他又問保底扣一點。省略＝分數逐字
   * 不變。只動怎麼加減，不動判斷器與她怎麼回。
   */
  heatScoring?: boolean;
  /** 這一場他說到第幾則；只在 heatScoring 時有用。 */
  sessionTurns?: number;
  /**
   * PRACTICE_HEAT_RESPONSE（PR 7）：判斷器的 testHandling 換一行、多四段、多問她這一則有沒有
   * 在探他；沒有事前證據的接穩／沒接穩改回 none；接穩跟平常接住一樣加（Game 倍率固定 1.75）；
   * Game 不再用「我只是」這類字眼認定他亂了陣腳；不想講、有急事不扣。省略＝prompt、schema、
   * 分數逐位元組照舊。
   * PR 9：判斷器的說明在 boundary 那一行後面多三級冒犯那一段（貼提示的那一句不放）；貶低她的
   * 那一句只算一項（`withOneOffence`，原封貼提示的不跑）；程式的越界詞表認得的那一句不合併
   * （兼有貶低和越界時照越界扣，Bruce 2027-01-01）。
   */
  probe?: ProbeJudgeNote;
  /**
   * 這一列是別位角色的（`threadProfileMismatch`）：畫面上她的上一則是別位角色說的。只開
   * 「回應」時新接上的「不想講不扣分」那一步不讀它（當作她上一則什麼都沒說）；有開計分時
   * 照 PR 3 原本的讀法，不改已經有的行為。
   */
  heatOtherCharacter?: boolean;
  /**
   * PRACTICE_SELF_CONSISTENCY（規格第 5 項）：她這一則或上一則把自己先說的詞當成他講的，
   * 這是那個詞。有這個 key＝觸發：判斷器的 user 訊息尾端多一行（逐字稿裡她先寫過哪個詞）。
   * 只多那一行：分數、心情、每一道閘的算法都不看這個 key。省略＝prompt 逐字不變。
   */
  selfMixupTerm?: string;
}): Promise<LearningJudgement> {
  // 難度接線（槓桿 A）：正負 delta 倍率在新手與 Game 都會套（Game 之後再乘
  // applyGameLearningDelta 自己的放大倍率），作用域內解析一次。
  const tuning = difficultyTuningFor(opts.request.profile.difficulty);
  // 粗俗性冒犯＝確定性扣滿，不吃難度倍率（Easy 0.75 會把 -12 軟化成 -9，
  // 這類句子沒有「簡單難度就輕罰」的空間）。分類器成功/失敗兩條路都要蓋。
  const crudeOffense = containsCrudeSexualOffense(
    lastUserText(opts.request.turns),
  );
  const offenseCooldown = !crudeOffense &&
    inCrudeOffenseCooldown(opts.request.turns);
  // 新手獎勵閘門（PR 2 修 D2；PR #88 擴到 normal；ADR #59 起新手三種難度全套、
  // 不看熱度）：Game 有自己的閘門（applyGameLearningDelta 的 canEarnPositive），
  // standard 無分數。不看熱度，所以成功、分類器失敗與 CAS 重試讀回的 snapshot
  // 判出來都一樣，判一次就好。telemetry 的 challengeGateActive 刻意維持
  // 「新手×挑戰」的原定義（golden 逐位元組比對），不跟著改。
  const rewardGateActive = beginnerRewardGateActive({
    practiceMode: opts.request.practiceMode,
  });
  // conversation-agency-v1 Phase 2：只有 `on` 才動分類器 prompt／schema／
  // delta。`shadow`（跟 prompt.ts 的 agencyPrompt 同規則）與 `off` 一樣
  // 逐字沿用舊行為——shadow 只能改 telemetry，不能改分類器實際送出的 prompt
  // 或分數（golden 的「未設／off／shadow 逐位元組相同」涵蓋分類器 prompt）。
  const agencyDeltaCapActive = opts.agencyMode === "on";
  const heatScoring = opts.heatScoring === true;
  // 她剛說不想講、他緊接著又問（照提示問的不算在他頭上）：程式自己看得出來，保底扣一點。
  const pressedRefusedTopic = heatScoring &&
    pressesRefusedTopic(
      opts.request.turns,
      appliedHintSourceText(opts.request),
    );
  // 開關關著時是空的：`applyLearningClassification` 收到的跟今天一樣。
  const heatResponse = opts.probe !== undefined;
  const scoringOptions: HeatScoringOptions = {
    ...(heatScoring ? { heatScoring } : {}),
    ...(heatResponse ? { testPassAsCaught: true } : {}),
  };
  // 小失誤補得快：這一場、這位角色還有幾分沒補回來。跟判斷器同時送出，不多等一趟；讀不到
  // 就是不記。每一場從 0 開始，同一場換了角色也從 0 開始。
  const refillProfileId = opts.request.profile.girl.profileId;
  const refillRead = heatScoring
    ? readHeatRefillFailOpen({
      supabase: opts.supabase,
      userId: opts.userId,
      sessionId: opts.sessionId,
      profileId: refillProfileId,
    })
    : null;
  /** 這一輪算分用的待補。null＝不記也不用，分數跟沒有這個功能時一樣。 */
  let refill: number | null = null;
  /** 帳本列現在記著的待補（null＝沒有有效的），寫入時拿來對。 */
  let refillStored: number | null = null;
  let refillReadUsed = false;
  /** 新的那支寫入不知道成功沒有：這一輪不再寫任何東西。 */
  let refillWriteUnknown = false;
  const startRefill = async () => {
    if (!refillRead || refillReadUsed) return;
    refillReadUsed = true;
    const read = await refillRead;
    if (!read.tracked) return;
    refillStored = read.stored;
    refill = read.stored ?? 0;
  };
  // 新手與 Game 的分數最後都經過下面這一支，所以「越熱越難升」只套這一次。
  const paced = (
    judgement: LearningJudgement,
    temperature: number,
    game?: { currentFamiliarity: number },
  ) =>
    heatScoring
      ? withHeatPace(judgement, temperature, game, refill ?? 0)
      : judgement;
  /**
   * 算分並寫進帳本。沒有在記待補時，就是原本那一次寫入。有在記時，分數和新的待補同一筆
   * 寫，結果只有三種：
   * - 資料庫有回答：寫進去了就用它；對不上（別的請求先寫了）就改用帶回來的待補，呼叫端照
   *   原本的流程用新分數重算一次。
   * - 確定那支函式不存在：等於 migration 沒套，這一輪照沒有待補的算法走原本那支寫入。
   * - 其餘一切：不知道有沒有寫進去。丟錯，這一輪不再寫任何東西（重算再寫，同一句會算兩次）。
   */
  const scoreAndWrite = async (
    expectedTemperature: number,
    expectedFamiliarity: number,
    score: () => LearningJudgement,
    plainWrite: (
      judgement: LearningJudgement,
    ) => Promise<LearningStateUpdateResult>,
  ): Promise<
    { judgement: LearningJudgement; result: LearningStateUpdateResult }
  > => {
    const judgement = score();
    if (refill === null) {
      return { judgement, result: await plainWrite(judgement) };
    }
    const wrote = await updateLearningStateWithRefill({
      supabase: opts.supabase,
      userId: opts.userId,
      sessionId: opts.sessionId,
      profileId: refillProfileId,
      expectedTemperature,
      expectedFamiliarity,
      judgement,
      expectedRefill: refillStored,
    });
    if (wrote.kind === "answered") {
      if (!wrote.result.updated) {
        refillStored = wrote.stored;
        refill = wrote.stored ?? 0;
      }
      return { judgement, result: wrote.result };
    }
    refill = null;
    if (wrote.kind === "unknown") {
      refillWriteUnknown = true;
      throw new Error("practice_heat_refill_write_unconfirmed");
    }
    const plain = score();
    return { judgement: plain, result: await plainWrite(plain) };
  };
  const applyGameLearningIfNeeded = (
    judgement: LearningJudgement,
    currentTemperature: number,
    currentFamiliarity: number,
    partnerState: PartnerState | null | undefined,
    protectedAppliedHint: boolean,
  ): LearningJudgement => {
    if (opts.request.practiceMode !== "game") {
      return paced(judgement, currentTemperature);
    }
    const mood = judgement.partnerState?.mood ?? partnerState?.mood ?? null;
    const snapshot = evaluateGameFsm({
      turns: opts.request.turns,
      temperatureScore: currentTemperature,
      familiarityScore: currentFamiliarity,
      // 她才說不想講就被追問：算分時當她已經在防備，扣多少不看判斷器有沒有寫出來。
      // 只影響這一次計分，不寫進存檔。
      partnerMood: pressedRefusedTopic && mood !== "annoyed" ? "guarded" : mood,
      classification: judgement.classification,
      // 開口約不是熟悉度的證據：同一句話多「一起」兩個字，不該多拿一分。
      ...(heatScoring
        ? {
          heatScoring,
          sessionTurns: opts.sessionTurns,
          ignoreHisInvite: true,
        }
        : {}),
      ...(heatResponse ? { ignoreFrameKeywords: true } : {}),
    });
    return paced(
      applyGameLearningDelta({
        judgement,
        currentTemperature,
        currentFamiliarity,
        snapshot,
        protectedAppliedHint,
        ...(heatScoring ? { heatScoring } : {}),
        ...(heatResponse ? { testPassAsCaught: true } : {}),
      }),
      currentTemperature,
      { currentFamiliarity },
    );
  };
  const fallbackForSnapshot = (
    currentTemperature: number,
    currentFamiliarity: number,
    currentPartnerState: PartnerState | null | undefined =
      opts.currentPartnerState,
  ): LearningJudgement => {
    const deterministic = deterministicOverstepClassificationForSnapshot({
      request: opts.request,
      currentTemperature,
      currentFamiliarity,
    });
    if (deterministic) {
      const judgement = applyLearningClassification(
        {
          heatScore: currentTemperature,
          familiarityScore: currentFamiliarity,
        },
        deterministic,
        tuning,
        scoringOptions,
      );
      const enforcedJudgement = crudeOffense
        ? withMaxNegativeLearningDeltas(
          judgement,
          currentTemperature,
          currentFamiliarity,
        )
        : judgement;
      const withPartnerState = {
        ...enforcedJudgement,
        partnerState: applyPartnerStateUpdate(
          currentPartnerState,
          deterministic,
        ),
      };
      return applyGameLearningIfNeeded(
        withPartnerState,
        currentTemperature,
        currentFamiliarity,
        currentPartnerState,
        false,
      );
    }
    const untouched = fallbackLearningJudgement(
      currentTemperature,
      currentFamiliarity,
      currentPartnerState,
    );
    // heat-scoring-v1：這是程式自己看得出來的，判斷器壞掉也照扣。
    const base = pressedRefusedTopic
      ? {
        ...untouched,
        ...applyLearningClassification(
          {
            heatScore: currentTemperature,
            familiarityScore: currentFamiliarity,
          },
          PRESSED_WITHOUT_VERDICT,
          tuning,
          scoringOptions,
        ),
        partnerState: untouched.partnerState,
      }
      : untouched;
    // PR #88 B1 起保護只把負分抬到 0，而 base 平常就是 0/0（開關關著時一定是），這裡對分數已是
    // no-op；Game 那邊也因為 fallback 分類是 neutral 而拿不到正向證據。保留
    // 呼叫，是讓 fallback 日後若改出負分時仍有同一道保底。
    const protectedHint = isExactAppliedHint(opts.request);
    // Codex round-1 P1-e：分類器解析失敗會走這條 fallback，而 delta cap 只掛在
    // 成功那條——等於「分類器壞掉」變成 agency 的免罰卡：applied-hint 保護當時
    // 可以在這裡把 delta 撐成正的（PR #88 起保底改 0，已撐不上去），而沒有任何
    // coherence 判斷把它壓回去。
    // 沒有分類器結果時我們**不知道**玩家接上了沒有，`ambiguous`（不獎不罰）
    // 就是那個「不知道」的誠實表示；結構訊號（同詞重複／未解計數）仍照舊在
    // `applyCoherenceDeltaCap` 內部優先。旗標 off 時整段不套用，逐字沿用舊行為。
    // 順序跟成功那條一致：coherence cap 之後才套 applied-hint 保護（PR #88
    // 決定 2：貼提示只保證不扣分，cap 壓出的負分也要抬回 0），再進 challenge 閘門。
    const { judgement: cappedFallback, capApplied: fallbackCapApplied } =
      agencyDeltaCapActive
        ? applyCoherenceDeltaCap({
          judgement: base,
          currentHeat: currentTemperature,
          currentFamiliarity: currentFamiliarity,
          // Codex round-2 P1-4：分類器沒給判斷就傳 null（不是字面
          // "ambiguous"）——傳字面會讓 cap 內部的結構退路永遠選不到。
          coherence: null,
          structural: {
            repeatedExactToken: opts.agencyEvidenceRepeatedExactToken ?? false,
            unresolvedCount: opts.agencyEvidenceUnresolvedCount ?? 0,
          },
          // Phase 4.5a 刀 3：分類器壞掉的 fallback 也要壓（同 Codex P1-e 的理由）。
          coldReturn: opts.agencyColdReturn,
          // PR #88 D：已讀與冒犯階梯冷回那一輪也一樣。
          readOnly: opts.agencyReadOnly,
          offenseCold: opts.agencyOffenseCold,
        })
        : { judgement: base, capApplied: "none" as const };
    const protectedFallback = protectAppliedHintTemperature(
      cappedFallback,
      currentTemperature,
      currentFamiliarity,
      protectedHint,
    );
    const gatedFallback = rewardGateActive
      ? applyChallengeRewardGate({
        judgement: protectedFallback,
        currentHeat: currentTemperature,
        currentFamiliarity: currentFamiliarity,
        classification: protectedFallback.classification,
      })
      : protectedFallback;
    const cooledFallback = offenseCooldown
      ? withNonPositiveLearningDeltas(
        gatedFallback,
        currentTemperature,
        currentFamiliarity,
      )
      : gatedFallback;
    return applyGameLearningIfNeeded(
      { ...cooledFallback, deltaCapApplied: fallbackCapApplied },
      currentTemperature,
      currentFamiliarity,
      currentPartnerState,
      protectedHint,
    );
  };
  const protectedJudgementForSnapshot = (
    currentTemperature: number,
    currentFamiliarity: number,
    currentPartnerState: PartnerState | null | undefined,
    parsedClassification: TurnClassification,
  ): LearningJudgement => {
    // issue #283 第一刀：她沒出題就沒有「通過測試」，在查表之前把 passed 當成 none。
    const premised = opts.scorePremiseGate
      ? applyTestPremise(parsedClassification)
      : parsedClassification;
    const overridden = withDeterministicSafetyOverride({
      classification: premised,
      request: opts.request,
      currentTemperature,
      currentFamiliarity,
    });
    const classification = offenseCooldown
      ? withCooldownDampedMood(overridden)
      : overridden;
    const judgement = applyLearningClassification(
      {
        heatScore: currentTemperature,
        familiarityScore: currentFamiliarity,
      },
      classification,
      tuning,
      scoringOptions,
    );
    const protectedHint = shouldProtectAppliedHint({
      request: opts.request,
      classification,
      currentTemperature,
      currentFamiliarity,
    });
    // conversation-agency-v1 Phase 2（報告 §8.3）：coherence delta cap 放在
    // challenge 閘門與 crude-offense／cooldown 強制扣分之前——後兩者是硬下限，
    // 會直接蓋過這裡的 clamp，precedence 不變。PR #88 決定 2 起 applied-hint
    // 保護改到 cap 之後：貼提示只保證不扣分，cap 壓出的負分（disconnected／
    // repetitive）也要抬回 0；cap 夾掉的正分保護不會撐回來（保護只抬負分）。
    // 旗標 off 時 agencyDeltaCapActive 一律 false，逐字沿用舊行為。
    const { judgement: cappedJudgement, capApplied } = agencyDeltaCapActive
      ? applyCoherenceDeltaCap({
        judgement,
        currentHeat: currentTemperature,
        currentFamiliarity: currentFamiliarity,
        coherence: classification.coherence ?? null,
        ...(classification.setAside ? { setAside: true } : {}),
        structural: {
          repeatedExactToken: opts.agencyEvidenceRepeatedExactToken ?? false,
          unresolvedCount: opts.agencyEvidenceUnresolvedCount ?? 0,
        },
        // Phase 3.4：她捏造跟玩家的共同過去（認識／共同朋友／一起經歷過）時，
        // 這一輪不得換到正分。只有 assisted 有分類器，standard 走不到這裡。
        sharedPastClaim: classification.sharedPastClaim,
        // Phase 3.6：她替自己補的設定跟來源矛盾、或明顯迎合玩家丟的詞時同樣不得換到正分。
        accommodatingSelfFact: classification.accommodatingSelfFact,
        // Phase 4.5a 刀 3：「回來但冷」那一輪不補回溫度（就算分類器判 connected）。
        coldReturn: opts.agencyColdReturn,
        // PR #88 D：她只回「（已讀）」或冒犯階梯冷回的那一輪，同樣不換到正分
        // （就算分類器把道歉判成 caught）。
        readOnly: opts.agencyReadOnly,
        offenseCold: opts.agencyOffenseCold,
      })
      : { judgement, capApplied: "none" as const };
    const protectedJudgement = protectAppliedHintTemperature(
      cappedJudgement,
      currentTemperature,
      currentFamiliarity,
      protectedHint,
    );
    // 閘門在 delta cap 與提示保護之後、crude-offense 確定性扣滿之前——閘門只夾
    // 正向，扣滿與 cooldown 行為不受影響。受保護的提示不再豁免（PR #88 B1）。
    const gatedJudgement = rewardGateActive
      ? applyChallengeRewardGate({
        judgement: protectedJudgement,
        currentHeat: currentTemperature,
        currentFamiliarity: currentFamiliarity,
        classification,
      })
      : protectedJudgement;
    // 放在 applied-hint 保護之後：使用者把 hint 改寫成粗俗冒犯句時，保護
    // 不得替它擋下扣分。
    const enforcedJudgement = crudeOffense
      ? withMaxNegativeLearningDeltas(
        gatedJudgement,
        currentTemperature,
        currentFamiliarity,
      )
      : offenseCooldown
      ? withNonPositiveLearningDeltas(
        gatedJudgement,
        currentTemperature,
        currentFamiliarity,
      )
      : gatedJudgement;
    const withPartnerState = {
      ...enforcedJudgement,
      partnerState: applyPartnerStateUpdate(
        currentPartnerState,
        classification,
      ),
      deltaCapApplied: capApplied,
    };
    const scored = applyGameLearningIfNeeded(
      withPartnerState,
      currentTemperature,
      currentFamiliarity,
      currentPartnerState,
      protectedHint,
    );
    // heat-scoring-v1：原因最後才定，照實際的加減寫（`reasonForChange`）。
    // Game 的鎖（只問不聊等）先擋成 0 的那一則例外：就算她同時起了防備，也照鎖的那一句
    // 中性原因寫，不在聊到一半時唸他（規格「一句話怎麼變成分數」）。只有那個鎖會換原因。
    const lockedByStagnation = scored.reason !== withPartnerState.reason;
    const told = (judgement: LearningJudgement): LearningJudgement =>
      heatScoring && !lockedByStagnation
        ? {
          ...judgement,
          reason: reasonForChange({
            judgement,
            earned: scored.reason,
            currentHeat: currentTemperature,
            classification,
            deltaCapApplied: capApplied,
          }),
        }
        : judgement;
    if (!opts.scorePremiseGate) return told(scored);
    // issue #283 第二、三刀放在最後（Game 放大、越熱越難升的打折之後）：兩道都只夾正分，
    // 前面的扣滿／冷卻／提示保護算出的 0 或負分原樣通過。
    const gated = applyScorePremiseGates({
      judgement: scored,
      currentHeat: currentTemperature,
      currentFamiliarity: currentFamiliarity,
      classification,
    });
    return {
      ...told(gated.judgement),
      // 主審第 1 輪 P2：安全覆寫把整份分類換掉時，分數不是第一刀造成的，不記在它頭上。
      scorePremiseGateApplied: premised !== parsedClassification &&
          overridden === premised && gated.applied === "none"
        ? "test_without_premise"
        : gated.applied,
    };
  };
  const fallback = fallbackForSnapshot(
    opts.currentTemperature,
    opts.currentFamiliarity,
    opts.currentPartnerState,
  );
  // PR #88 G2：DB 最後回報的分數（CAS 衝突時會帶回目前的權威值）。所有寫入
  // 都失敗時就回這組、delta 0，而不是一開始讀到的舊值。
  let knownTemperature = opts.currentTemperature;
  let knownFamiliarity = opts.currentFamiliarity;
  let knownPartnerState = opts.currentPartnerState;
  const noteKnownScores = (result: LearningStateUpdateResult) => {
    if (result.temperatureScore === null || result.familiarityScore === null) {
      return;
    }
    knownTemperature = result.temperatureScore;
    knownFamiliarity = result.familiarityScore;
    knownPartnerState = partnerStateFromUpdateResult(result) ??
      knownPartnerState;
  };
  /**
   * issue #284：這一輪的 `connection` 是修出來的（修之前整筆作廢、走下面 catch 的備援）。
   * 備援那條路寫不進去時吞掉錯誤、照常交付已扣額度的回覆；修出來的那一輪照樣。
   */
  let connectionRepaired = false;
  try {
    const rawClassification = await opts.deps.callDeepSeek({
      apiKey: opts.apiKey,
      messages: buildTurnClassifierMessages({
        turns: opts.request.turns,
        profile: opts.request.profile,
        heatScore: opts.currentTemperature,
        familiarityScore: opts.currentFamiliarity,
        appliedHintType: opts.request.appliedHintType,
        appliedHintText: opts.request.appliedHintText,
        assistantReply: opts.reply,
        replyStyle: opts.replyStyle,
        agencyEnabled: agencyDeltaCapActive,
        memorySummary: opts.memorySummary,
        herRecentMoments: opts.herRecentMoments,
        herCircleFootprintLines: opts.herCircleFootprintLines,
        ...(opts.selfConsistency ? { selfConsistency: true } : {}),
        ...(opts.selfMixupTerm !== undefined
          ? { selfMixupTerm: opts.selfMixupTerm }
          : {}),
        ...(opts.scorePremiseGate ? { premiseEnabled: true } : {}),
        // PR 9：照提示回不該比今天更容易被扣——貼提示的那一句，不加三級冒犯那一段。
        ...(opts.probe
          ? {
            probe: usesHintText(opts.request)
              ? { ...opts.probe, usesHint: true }
              : opts.probe,
          }
          : {}),
      }),
      maxTokens: TEMPERATURE_JUDGE_MAX_TOKENS,
      temperature: TEMPERATURE_JUDGE_TEMPERATURE,
      jsonMode: true,
      timeoutMs: DEEPSEEK_TIMEOUT_MS,
    });
    const judgedClassification: TurnClassification = parseTurnClassification(
      rawClassification,
      {
        requireImpact: opts.request.appliedHintText !== undefined,
        requireHintAlignment: opts.request.appliedHintText !== undefined,
        requireCoherence: agencyDeltaCapActive,
        ...(opts.scorePremiseGate ? { requirePremise: true } : {}),
        ...(opts.probe ? { requireProbe: true } : {}),
      },
    );
    connectionRepaired =
      judgedClassification.repairedFields?.includes("connection") === true;
    // PR 7：沒有事前證據（上一輪沒確認她在探他）就不留接穩或沒接穩。
    const evidenced = opts.probe
      ? withProbeEvidence(judgedClassification, opts.probe.answering)
      : judgedClassification;
    // PR 9：貶低她的那一句只算一項。原封貼提示的那一句照原本判：判斷器寫了「有壓迫感」就
    // 不受保護（`shouldProtectAppliedHint`），不能被這一步改回 safe 反而變成受保護。
    // 同一句兼有貶低和越界（Bruce 2027-01-01）：程式的越界詞表認得這一句，就不合併。判定
    // 同時寫「接穩了」的不算：關著時那一項會抵掉一些，不合併反而扣得比關著多。
    const readClassification = opts.probe && !isExactAppliedHint(opts.request)
      ? withOneOffence(
        evidenced,
        judgedClassification.testHandling !== "passed" &&
          looksBoundaryCrossing(lastUserText(opts.request.turns)),
      )
      : evidenced;
    // 不想講、有急事不扣分：計分或回應任一個打開就有（規格 PR 3）。
    const respected = heatScoring || heatResponse
      ? withRefusalRespected(
        readClassification,
        !heatScoring && opts.heatOtherCharacter
          ? opts.request.turns.map((turn) =>
            turn.role === "ai" ? { ...turn, text: "" } : turn
          )
          : opts.request.turns,
      )
      : readClassification;
    // 接著，她不想講他又問的那一句至少算太急；照提示問的只拿掉加分。這一條只跟計分走。
    const parsedClassification = heatScoring
      ? withRefusedTopicPressed(
        respected,
        opts.request.turns,
        pressedRefusedTopic,
      )
      : respected;
    // Phase 2.6：repair-first 用掉的欄位進 telemetry（只有欄位名，沒有內容）。
    // 這是「解析失敗率」的替代觀測——舊行為是整筆作廢走 fallback，看得到失敗
    // 卻看不到是哪個欄位；現在失敗率降下來了，改用這一筆看修了什麼。
    if (parsedClassification.repairedFields?.length) {
      logWarn("practice_chat_learning_classifier_repaired", {
        user: summarizeUser(opts.userId),
        fields: parsedClassification.repairedFields,
      });
    }
    await startRefill();
    const updateLearning = async (
      expectedTemperature: number,
      expectedFamiliarity: number,
      learningJudgement: LearningJudgement,
    ): Promise<LearningStateUpdateResult> => {
      const { data, error } = await opts.supabase.rpc(
        "update_practice_learning_state",
        {
          p_user_id: opts.userId,
          p_session_id: opts.sessionId,
          p_expected_temperature_score: expectedTemperature,
          p_expected_familiarity_score: expectedFamiliarity,
          p_temperature_delta: learningJudgement.delta,
          p_familiarity_delta: learningJudgement.familiarityDelta,
          p_partner_mood: learningJudgement.partnerState?.mood ?? "neutral",
          p_partner_inner_thought:
            learningJudgement.partnerState?.innerThought ?? "",
        },
      );
      if (error) {
        throw new Error(error.message);
      }
      return learningStateUpdateResultFromData(data);
    };

    const { judgement: protectedJudgement, result: firstUpdate } =
      await scoreAndWrite(
        opts.currentTemperature,
        opts.currentFamiliarity,
        () =>
          protectedJudgementForSnapshot(
            opts.currentTemperature,
            opts.currentFamiliarity,
            opts.currentPartnerState,
            parsedClassification,
          ),
        (judgement) =>
          updateLearning(
            opts.currentTemperature,
            opts.currentFamiliarity,
            judgement,
          ),
      );
    noteKnownScores(firstUpdate);
    if (!firstUpdate.updated) {
      if (
        firstUpdate.temperatureScore === null ||
        firstUpdate.familiarityScore === null
      ) {
        throw new Error("learning_state_update_not_applied");
      }
      const retryTemperature = firstUpdate.temperatureScore;
      const retryFamiliarity = firstUpdate.familiarityScore;
      const { judgement: protectedRetryJudgement, result: secondUpdate } =
        await scoreAndWrite(
          retryTemperature,
          retryFamiliarity,
          () =>
            protectedJudgementForSnapshot(
              retryTemperature,
              retryFamiliarity,
              partnerStateFromUpdateResult(firstUpdate) ??
                opts.currentPartnerState,
              parsedClassification,
            ),
          (judgement) =>
            updateLearning(retryTemperature, retryFamiliarity, judgement),
        );
      noteKnownScores(secondUpdate);
      if (!secondUpdate.updated) {
        throw new Error("learning_state_update_not_applied");
      }
      return withAuthoritativeLearningScores(
        protectedRetryJudgement,
        secondUpdate,
        retryTemperature,
        retryFamiliarity,
      );
    }
    return withAuthoritativeLearningScores(
      protectedJudgement,
      firstUpdate,
      opts.currentTemperature,
      opts.currentFamiliarity,
    );
  } catch (e) {
    // issue #284（主審第 1 輪 P1）：`connection` 修出來的那一輪，判定之後的任何失敗（寫入
    // 回錯、資料表或函式找不到、成敗不明、撞到別的請求又對不上）都照修之前備援那條路寫不
    // 進去時的做法：記同一個事件、不再寫任何東西、這一句 0 分，回覆照常交付。不往外丟：
    // 往外丟會變成 503，而額度在叫判定之前就扣了。合法判定的那一輪不走這裡，照下面原本的。
    if (connectionRepaired) {
      // 撞到別的請求又對不上（沒有錯誤可記）：備援那條路也是不記、直接回。
      if (getErrorMessage(e) !== "learning_state_update_not_applied") {
        logWarn("practice_chat_learning_fallback_update_failed", {
          user: summarizeUser(opts.userId),
          error: getErrorMessage(e),
        });
      }
      return withUnwrittenLearningScores(
        fallback,
        knownTemperature,
        knownFamiliarity,
        knownPartnerState,
      );
    }
    // 小失誤補得快：新的那支寫入不知道成功沒有。不再寫任何東西，照「計分寫入失敗」回：
    // 資料庫最後回報的分數、這一輪 0 分。
    if (refillWriteUnknown) {
      return withUnwrittenLearningScores(
        fallback,
        knownTemperature,
        knownFamiliarity,
        knownPartnerState,
      );
    }
    if (isMissingDualAxisLearningSchema(getErrorMessage(e))) {
      throw e;
    }
    // 生活圈 PR-10（#175 主審第 1 輪 P1）：注入了足跡的那一輪，模型可能在解析不了的輸出裡
    // 重述足跡（她的公開回覆、他的留言），聊天回覆也可能轉述足跡、再進分類器；`JSON.parse`
    // 的訊息會帶著那段原文。這時比照 standard 分類器（Codex R2 U）只記固定的錯誤類別。
    // 沒注入足跡的輪次照舊記全文（旗標關著時這一行一字不變）。
    logWarn(
      "practice_chat_learning_classifier_failed",
      opts.circleFootprintInjected === true
        ? {
          user: summarizeUser(opts.userId),
          errorClass: classifierErrorClass(e),
        }
        : {
          user: summarizeUser(opts.userId),
          error: getErrorMessage(e),
        },
    );
    try {
      // 判斷器壞掉時還沒讀過待補；讀得到就照樣跟分數同一筆寫（這一輪沒在記時，下面就是原本
      // 那兩次寫入）。
      await startRefill();
      const plainFallbackWrite = (
        expectedTemperature: number,
        expectedFamiliarity: number,
      ) =>
      (judgement: LearningJudgement) =>
        updateLearningState({
          supabase: opts.supabase,
          userId: opts.userId,
          sessionId: opts.sessionId,
          expectedTemperature,
          expectedFamiliarity,
          judgement,
        });
      const { judgement: firstFallback, result: fallbackUpdate } =
        await scoreAndWrite(
          opts.currentTemperature,
          opts.currentFamiliarity,
          () =>
            refill === null ? fallback : fallbackForSnapshot(
              opts.currentTemperature,
              opts.currentFamiliarity,
              opts.currentPartnerState,
            ),
          plainFallbackWrite(opts.currentTemperature, opts.currentFamiliarity),
        );
      noteKnownScores(fallbackUpdate);
      if (fallbackUpdate.updated) {
        return withAuthoritativeLearningScores(
          firstFallback,
          fallbackUpdate,
          opts.currentTemperature,
          opts.currentFamiliarity,
        );
      }
      if (
        fallbackUpdate.temperatureScore !== null &&
        fallbackUpdate.familiarityScore !== null
      ) {
        const retryTemperature = fallbackUpdate.temperatureScore;
        const retryFamiliarity = fallbackUpdate.familiarityScore;
        const { judgement: retryFallback, result: retryUpdate } =
          await scoreAndWrite(
            retryTemperature,
            retryFamiliarity,
            () =>
              fallbackForSnapshot(
                retryTemperature,
                retryFamiliarity,
                partnerStateFromUpdateResult(fallbackUpdate) ??
                  opts.currentPartnerState,
              ),
            plainFallbackWrite(retryTemperature, retryFamiliarity),
          );
        noteKnownScores(retryUpdate);
        if (retryUpdate.updated) {
          return withAuthoritativeLearningScores(
            retryFallback,
            retryUpdate,
            retryTemperature,
            retryFamiliarity,
          );
        }
      }
    } catch (updateError) {
      logWarn("practice_chat_learning_fallback_update_failed", {
        user: summarizeUser(opts.userId),
        error: getErrorMessage(updateError),
      });
    }
    return withUnwrittenLearningScores(
      fallback,
      knownTemperature,
      knownFamiliarity,
      knownPartnerState,
    );
  }
}

/**
 * conversation-agency-v1 Phase 4.5b：standard 模式的**精簡** agency 分類器。
 *
 * 與 `judgeLearningState` 的差別（刻意的）：只判四個 agency 欄位、不打溫度
 * 分數、**不**呼叫 `update_practice_learning_state`、不動 partnerState。模型／
 * maxTokens／temperature／timeout 用同一組常數。
 *
 * **fail-open**：任何錯誤（呼叫、逾時、解析）都不擋聊天——回 `null` 訊號，
 * 呼叫端退回結構近似（與 beginner 分類器失敗時的 `AgencyClassifierSignal`
 * 契約相同），只留一筆沒有逐字稿的 warn。
 */
interface StandardAgencyJudgement {
  readonly classification: StandardAgencyClassification | null;
  readonly durationMs: number;
}

async function judgeStandardAgencyFailOpen(opts: {
  deps: PracticeChatHandlerDeps;
  apiKey: string;
  userId: string;
  request: ReturnType<typeof validateRequest>;
  reply: string;
  memorySummary?: string | null;
  herRecentMoments?: readonly MomentMemoryPost[];
  /** 生活圈 PR-10（修訂四十三）：足跡裡她那一側的事實；沒注入足跡時是空的。 */
  herCircleFootprintLines?: readonly string[];
  /** PRACTICE_SELF_CONSISTENCY：可信自我來源多一句她在哪裡工作。省略＝逐字不變。 */
  selfConsistency?: boolean;
  /** Phase 5 WP6：多問／多解析一個 boundary（旗標未設時逐位元組不變）。 */
  offenseLadder?: boolean;
  /** heat-response-v1（PR 9）：越界的例子跟新手、Game 同一份；省略＝prompt 逐字不變。 */
  offenceExamples?: boolean;
}): Promise<StandardAgencyJudgement> {
  const startedAt = performance.now();
  try {
    const raw = await opts.deps.callDeepSeek({
      apiKey: opts.apiKey,
      messages: buildStandardAgencyClassifierMessages({
        turns: opts.request.turns,
        profile: opts.request.profile,
        assistantReply: opts.reply,
        memorySummary: opts.memorySummary,
        herRecentMoments: opts.herRecentMoments,
        herCircleFootprintLines: opts.herCircleFootprintLines,
        ...(opts.selfConsistency ? { selfConsistency: true } : {}),
        ...(opts.offenseLadder ? { offenseLadder: true } : {}),
        ...(opts.offenceExamples ? { offenceExamples: true } : {}),
      }),
      maxTokens: TEMPERATURE_JUDGE_MAX_TOKENS,
      temperature: TEMPERATURE_JUDGE_TEMPERATURE,
      jsonMode: true,
      timeoutMs: DEEPSEEK_TIMEOUT_MS,
    });
    const classification = parseStandardAgencyClassification(
      raw,
      opts.offenseLadder === true,
    );
    // 與 assisted 路徑同一個事件名（只有欄位名，沒有內容）：ops 算 repair 盛行
    // 率時不必分兩張表。
    if (classification.repairedFields?.length) {
      logWarn("practice_chat_learning_classifier_repaired", {
        user: summarizeUser(opts.userId),
        fields: classification.repairedFields,
      });
    }
    return { classification, durationMs: elapsedMilliseconds(startedAt) };
  } catch (e) {
    // Codex R2 U：**不記 `getErrorMessage(e)` 全文**。JSON 解析失敗時
    // `JSON.parse` 的訊息會把模型吐出來的原文片段帶進來（那是對話衍生內容），
    // 而這一行是無逐字稿觀測。只記固定的錯誤類別。
    logWarn("practice_chat_standard_agency_classifier_failed", {
      user: summarizeUser(opts.userId),
      errorClass: classifierErrorClass(e),
    });
    return { classification: null, durationMs: elapsedMilliseconds(startedAt) };
  }
}

/**
 * Codex R2 U：分類器失敗的**固定代碼**，永遠不含模型原文。
 * 只認 `deepseek.ts` 會丟的那幾個字面（自己的常數，不是使用者內容）；
 * 其餘一律 `"unknown"`。
 */
function classifierErrorClass(
  e: unknown,
): "timeout" | "http" | "parse" | "unknown" {
  if (e instanceof SyntaxError) return "parse";
  const message = getErrorMessage(e);
  if (message === "deepseek_timeout") return "timeout";
  if (message.startsWith("deepseek_http_")) return "http";
  if (
    message === "deepseek_max_tokens" || message === "deepseek_empty_content" ||
    message.startsWith("standard agency classification")
  ) {
    return "parse";
  }
  return "unknown";
}

async function releaseHintGeneration(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  requestId?: string;
  generationToken?: string;
  legacyReplacement?: boolean;
}): Promise<void> {
  const rpcName = opts.legacyReplacement
    ? "release_legacy_practice_hint_replacement"
    : "release_practice_hint_generation";
  const { error } = await opts.supabase.rpc(
    rpcName,
    {
      p_user_id: opts.userId,
      p_session_id: opts.sessionId,
      ...(opts.requestId ? { p_request_id: opts.requestId } : {}),
      ...(opts.generationToken
        ? { p_generation_token: opts.generationToken }
        : {}),
    },
  );
  if (error) {
    logWarn("practice_chat_hint_release_failed", {
      user: summarizeUser(opts.userId),
      error: error.message,
    });
  }
}

async function releaseDebriefGeneration(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  requestId?: string;
  generationToken?: string;
}): Promise<void> {
  if (!opts.requestId || !opts.generationToken) return;
  const { error } = await opts.supabase.rpc(
    "release_practice_debrief_generation",
    {
      p_user_id: opts.userId,
      p_session_id: opts.sessionId,
      p_request_id: opts.requestId,
      p_generation_token: opts.generationToken,
    },
  );
  if (error) {
    logWarn("practice_chat_debrief_release_failed", {
      user: summarizeUser(opts.userId),
      error: error.message,
    });
  }
}

function isCurrentGeneratedDebriefEnvelope(
  value: unknown,
): value is Record<string, unknown> {
  return isPlainObject(value) &&
    value.generationSource === "model" &&
    value.fallbackUsed === false &&
    value.qualitySchemaVersion === DEBRIEF_QUALITY_SCHEMA_VERSION;
}

async function invalidateLegacyPracticeAiSnapshot(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  requestId?: string;
  kind: "hint" | "debrief";
}): Promise<boolean> {
  if (!opts.requestId) return false;
  const { data, error } = await opts.supabase.rpc(
    "invalidate_legacy_practice_ai_snapshot",
    {
      p_user_id: opts.userId,
      p_session_id: opts.sessionId,
      p_request_id: opts.requestId,
      p_kind: opts.kind,
    },
  );
  if (error) {
    logWarn("practice_chat_legacy_snapshot_invalidation_failed", {
      user: summarizeUser(opts.userId),
      kind: opts.kind,
      error: error.message,
    });
    return false;
  }
  return data === true || (Array.isArray(data) && data[0] === true);
}

function parseAuthoritativeHintDecision(
  value: unknown,
): AppliedHintDecision | null {
  if (!isPlainObject(value)) return null;
  const fields = [
    value.phase,
    value.targetVariable,
    value.move,
    value.inviteRoute,
    value.rationale,
  ];
  if (
    fields.some((field) =>
      typeof field !== "string" || field.trim().length === 0
    ) ||
    String(value.phase).length > 80 ||
    String(value.targetVariable).length > 80 ||
    String(value.move).length > 80 ||
    String(value.inviteRoute).length > 80 ||
    String(value.rationale).length > 160
  ) {
    return null;
  }
  return {
    phase: String(value.phase).trim(),
    targetVariable: String(value.targetVariable).trim(),
    move: String(value.move).trim(),
    inviteRoute: String(value.inviteRoute).trim(),
    rationale: String(value.rationale).trim(),
  };
}

function isDisconnectedHintLineageError(message: string): boolean {
  const normalized = message.toUpperCase();
  return normalized.includes("PRACTICE_HINT_LINEAGE_MISMATCH") ||
    normalized.includes("PRACTICE_HINT_LINEAGE_NOT_READY") ||
    normalized.includes("PRACTICE_HINT_DECISION_NOT_READY");
}

async function hydrateAppliedHintDecisions(opts: {
  supabase: PracticeSupabaseClient;
  userId: string;
  sessionId: string;
  turns?: AppliedHintTurn[];
}): Promise<AppliedHintTurn[] | undefined> {
  if (!opts.turns || opts.turns.length === 0) return opts.turns;
  const hydrated: AppliedHintTurn[] = [];
  let dropped = 0;
  for (const turn of opts.turns) {
    if (!turn.hintRequestId) {
      dropped += 1;
      continue;
    }
    const { data, error } = await opts.supabase.rpc(
      "resolve_practice_hint_decision",
      {
        p_user_id: opts.userId,
        p_session_id: opts.sessionId,
        p_request_id: turn.hintRequestId,
        p_hint_type: turn.type,
        p_original_hint_text: turn.originalHintText,
      },
    );
    if (error) {
      if (isDisconnectedHintLineageError(error.message)) {
        dropped += 1;
        continue;
      }
      throw new Error("practice_hint_lineage_resolution_failed");
    }
    const decision = parseAuthoritativeHintDecision(data);
    if (!decision) {
      throw new Error("practice_hint_lineage_resolution_failed");
    }
    hydrated.push({ ...turn, decision });
  }
  if (dropped > 0) {
    logWarn("practice_chat_hint_lineage_dropped", {
      user: summarizeUser(opts.userId),
      sessionId: opts.sessionId,
      dropped,
    });
  }
  return hydrated.length > 0 ? hydrated : undefined;
}

export function createPracticeChatHandler(
  deps: PracticeChatHandlerDeps,
): (req: Request) => Promise<Response> {
  // 這個 isolate 收到第幾個請求（index.ts 每個 isolate 只建一次 handler）：生活圈的計時 log
  // 用，1＝冷啟動後第一個（載入優化 PR-2）。
  let isolateRequests = 0;
  return async function handleRequest(req: Request): Promise<Response> {
    const isolateRequest = ++isolateRequests;
    // 計時 log 只是旁觀：用自己的時鐘，不動 `monotonicNow`（提示與拆解卡的死線看它）。
    const timingStartedAt = performance.now();
    const monotonicNow = deps.monotonicNow ?? (() => performance.now());
    const requestStartedAtMs = monotonicNow();
    const hintAbsoluteDeadlineAtMs = requestStartedAtMs +
      HINT_REQUEST_DEADLINE_MS;
    const debriefAbsoluteDeadlineAtMs = requestStartedAtMs +
      DEBRIEF_REQUEST_DEADLINE_MS;
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders });
    }
    if (req.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const token = authHeader.slice(7);
    const supabase = deps.createSupabaseClient();
    const authStartedAt = performance.now();
    const { data: { user }, error: userError } = await supabase.auth.getUser(
      token,
    );
    const authMs = performance.now() - authStartedAt;
    if (userError || !user) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }

    // 18+ 年齡閘門（AGE-01）：開關 AGE_GATE_ENFORCE 沒設＝關，誰都不擋。
    const ageGateBlock = checkAgeGate({
      user,
      enforcement: Deno.env.get("AGE_GATE_ENFORCE"),
    });
    if (ageGateBlock) {
      return jsonResponse(ageGateBlock.body, ageGateBlock.status);
    }

    const rawText = await req.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return jsonResponse({ error: "request_body_too_large" }, 413);
    }
    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return jsonResponse({ error: "invalid_request_body" }, 400);
    }

    if (
      isPlainObject(rawBody) &&
      rawBody.mode === "ensure_subscription_sr_ticket"
    ) {
      // 訂閱一次性 SR 限定翻牌券：grant 兼狀態查詢（2026-08-08 拍板）。
      // server 讀 subscriptions.tier 把關（不信 client 宣稱，與起步贈抽的
      // client 訊號不同——訂閱狀態 server 本來就有權威值）；冪等 upsert，
      // 既有訂閱者首次呼叫自然回溯補發。退訂不回收（granted = granted）。
      const { data: subRow, error: subReadError } = await supabase
        .from("subscriptions")
        .select("tier")
        .eq("user_id", user.id)
        .maybeSingle();
      if (subReadError) {
        logWarn("practice_sr_ticket_ensure_error", {
          user: summarizeUser(user.id),
          error: subReadError.message,
        });
        return jsonResponse({ error: "sr_ticket_ensure_failed" }, 500);
      }
      const tier = normalizeTier(
        typeof subRow?.tier === "string" ? subRow.tier : null,
      );
      if (tier === "free") {
        return jsonResponse({
          eligible: false,
          granted: false,
          consumed: false,
        });
      }
      const { error: grantError } = await supabase
        .from("practice_sr_draw_tickets")
        .upsert(
          { user_id: user.id, tier_at_grant: tier },
          { onConflict: "user_id", ignoreDuplicates: true },
        );
      if (grantError) {
        logWarn("practice_sr_ticket_ensure_error", {
          user: summarizeUser(user.id),
          error: grantError.message,
        });
        return jsonResponse({ error: "sr_ticket_ensure_failed" }, 500);
      }
      const { data: ticketRow, error: ticketReadError } = await supabase
        .from("practice_sr_draw_tickets")
        .select("consumed_at")
        .eq("user_id", user.id)
        .maybeSingle();
      if (ticketReadError || !ticketRow) {
        logWarn("practice_sr_ticket_ensure_error", {
          user: summarizeUser(user.id),
          error: ticketReadError?.message ?? "missing row after grant",
        });
        return jsonResponse({ error: "sr_ticket_ensure_failed" }, 500);
      }
      return jsonResponse({
        eligible: true,
        granted: true,
        consumed: ticketRow.consumed_at != null,
      });
    }

    if (
      isPlainObject(rawBody) && rawBody.mode === "grant_onboarding_draw_bonus"
    ) {
      // 起步清單全完成 → 一次性贈抽 grant（批 3，A 案）。冪等：一人一列
      // （PK user_id）＋ignoreDuplicates，client best-effort 重呼無害。
      // 清單完成訊號在 client 本機、server 不驗證——濫用面封頂每帳號一抽（拍板）。
      const { error: grantError } = await supabase
        .from("practice_draw_bonuses")
        .upsert(
          { user_id: user.id, source: "getting_started" },
          { onConflict: "user_id", ignoreDuplicates: true },
        );
      if (grantError) {
        logWarn("practice_draw_bonus_grant_error", {
          user: summarizeUser(user.id),
          error: grantError.message,
        });
        return jsonResponse({ error: "bonus_grant_failed" }, 500);
      }
      const { data: bonusRow, error: bonusReadError } = await supabase
        .from("practice_draw_bonuses")
        .select("consumed_at")
        .eq("user_id", user.id)
        .maybeSingle();
      if (bonusReadError || !bonusRow) {
        logWarn("practice_draw_bonus_grant_error", {
          user: summarizeUser(user.id),
          error: bonusReadError?.message ?? "missing row after grant",
        });
        return jsonResponse({ error: "bonus_grant_failed" }, 500);
      }
      return jsonResponse({
        granted: true,
        consumed: bonusRow.consumed_at != null,
      });
    }

    if (isPlainObject(rawBody) && rawBody.mode === "draw_status") {
      // 圖鑑額度列 v2：唯讀翻牌額度狀態（不 reset、不扣費、不寫任何東西）。
      const statusResult = await handleDrawStatus({
        supabase: supabase as unknown as DrawSupabaseClient,
        userId: user.id,
        now: deps.now?.() ?? new Date(),
      });
      return jsonResponse(statusResult.body, statusResult.status);
    }

    if (
      isPlainObject(rawBody) && rawBody.mode === "practice_free_trial_status"
    ) {
      const { data: subRow, error: subReadError } = await supabase
        .from("subscriptions")
        .select("tier")
        .eq("user_id", user.id)
        .maybeSingle();
      if (subReadError) {
        return jsonResponse(
          { error: "practice_free_trial_status_failed" },
          500,
        );
      }
      const usage = await readPracticeFreeTrialUsage(
        supabase,
        user.id,
        deps.now?.() ?? new Date(),
      );
      if (!usage) {
        return jsonResponse(
          { error: "practice_free_trial_status_failed" },
          500,
        );
      }
      const enforced = isPracticeFreeTrialEnforced(
        Deno.env.get("PRACTICE_FREE_TRIAL_ENFORCED"),
      ) &&
        !TEST_EMAILS.includes(user.email || "") &&
        normalizeTier(
            typeof subRow?.tier === "string" ? subRow.tier : null,
          ) === "free";
      return jsonResponse(practiceFreeTrialStatusBody(enforced, usage));
    }

    if (
      isPlainObject(rawBody) && rawBody.mode === "practice_guide" &&
      isPracticeGuideEnabled(deps.getEnv("PRACTICE_GUIDE_ENABLED"))
    ) {
      // 首局引導的帳號進度：不叫模型、不扣額度。開關關著時往下走，跟不認得的 mode 一樣回
      // 400 invalid_mode。
      const guideResult = await handlePracticeGuide({
        supabase: supabase as unknown as PracticeGuideSupabase,
        userId: user.id,
        body: rawBody,
      });
      return jsonResponse(guideResult.body, guideResult.status);
    }

    if (isPlainObject(rawBody) && rawBody.mode === "practice_collection") {
      // 角色圖鑑唯讀清單：server 是「翻到過誰」的唯一真相源。
      const collectionResult = await handlePracticeCollection({
        supabase: supabase as unknown as DrawSupabaseClient,
        userId: user.id,
      });
      return jsonResponse(collectionResult.body, collectionResult.status);
    }

    // 她的貼文 feed（practice_moments）與生活圈（practice_circle_*）共用同一組 moments
    // 依賴：補位、生成配圖、過期清掃都一樣。只在呼叫時才組，沒用到就不讀環境變數。
    const buildMomentsDeps = (): MomentsHandlerDeps => {
      // 模擬社群動態 feed：唯讀 + 有界補生成。與 chat/hint/debrief 完全隔離，
      // 生成輸入只有 server profile + 日期 + 題材（隱私鐵則）。
      //
      // 生成配圖（PR-3）的 kill switch 在這裡：MOMENT_IMAGE_GEN_ENABLED 非
      // "true" 或缺 FAL_API_KEY 就不組 imageGen deps → wantsImage slot 走
      // 現行 bundled 候選路徑，行為與導入前完全相同。storagePublicUrlBase
      // 刻意獨立於開關：已生成的圖在開關關閉後仍要露出。
      const momentsDeepSeekKey = deps.getEnv("DEEPSEEK_API_KEY") ?? "";
      const falApiKey = deps.getEnv("FAL_API_KEY") ?? "";
      const momentImageGenEnabled =
        (deps.getEnv("MOMENT_IMAGE_GEN_ENABLED") ?? "") === "true";
      const supabaseUrl = deps.getEnv("SUPABASE_URL") ?? "";
      return {
        apiKey: momentsDeepSeekKey,
        callDeepSeek: deps.callDeepSeek,
        waitUntil: deps.waitUntil,
        // 貼文全域可見：只有 "true" 才開 style 層（"test" 不影響貼文）。
        replyStyleEnabled:
          deps.getEnv("PRACTICE_REPLY_STYLE_ENABLED") === "true",
        // PRACTICE_SELF_CONSISTENCY：貼文多一句她在哪裡工作。同上，貼文全域可見：
        // 這支開關和 agency 都要是 "true"（"test" 不影響貼文），其餘連 key 都不放。
        ...(deps.getEnv("PRACTICE_SELF_CONSISTENCY") === "true" &&
            deps.getEnv("PRACTICE_CONVERSATIONAL_AGENCY_ENABLED") === "true"
          ? { workplaceEnabled: true }
          : {}),
        storagePublicUrlBase: supabaseUrl.length > 0
          ? `${supabaseUrl}/storage/v1/object/public/${MOMENT_IMAGE_BUCKET}`
          : undefined,
        imageGen: momentImageGenEnabled && falApiKey.length > 0 &&
            momentsDeepSeekKey.length > 0
          ? {
            falApiKey,
            deepSeekApiKey: momentsDeepSeekKey,
            callDeepSeek: deps.callDeepSeek,
            // upsert:false——路徑以 token 隔離、永不覆寫（複審 P1-1）。
            uploadImage: (path, bytes, contentType) =>
              momentImageStorage(supabase).upload(path, bytes, contentType),
            removeImage: (path) => momentImageStorage(supabase).remove([path]),
          }
          : undefined,
        imageSweep: {
          listImages: (prefix, opts) =>
            momentImageStorage(supabase).list(prefix, opts),
          listPrefixes: (opts) =>
            momentImageStorage(supabase).listPrefixes(opts),
          removeImages: (paths) => momentImageStorage(supabase).remove(paths),
        },
      };
    };

    if (isPlainObject(rawBody) && rawBody.mode === "practice_moments") {
      // 模擬社群動態 feed：唯讀 + 有界補生成。與 chat/hint/debrief 完全隔離，
      // 生成輸入只有 server profile + 日期 + 題材（隱私鐵則）。
      const momentsResult = await handlePracticeMoments({
        supabase: supabase as unknown as MomentsSupabaseClient,
        userId: user.id,
        now: deps.now?.() ?? new Date(),
        isTestAccount: TEST_EMAILS.includes(user.email || ""),
        deps: buildMomentsDeps(),
      });
      return jsonResponse(momentsResult.body, momentsResult.status);
    }

    if (
      isPlainObject(rawBody) && isCircleMode(rawBody.mode) &&
      (deps.getEnv("MOMENT_CIRCLE_ENABLED") ?? "") === "true" &&
      // 按讚的 mode 只在按讚的旗標開著時進來；關著時照舊走後面的驗證，回 400 invalid_mode，
      // 跟還沒有這個 mode 時逐位元組一樣（#148 主審 P2）。留言（PR-7b）、回報（PR-7d）與活動頁
      // （PR-7e，跟留言同一個旗標）的 mode 同理。
      (rawBody.mode !== "practice_circle_like" ||
        circleLikesFlagOn(deps.getEnv)) &&
      (rawBody.mode !== "practice_circle_reply" ||
        circleRepliesFlagOn(deps.getEnv)) &&
      (rawBody.mode !== "practice_circle_report" ||
        circleReportsFlagOn(
          deps.getEnv,
          TEST_EMAILS.includes(user.email || ""),
        )) &&
      (rawBody.mode !== "practice_circle_activity" ||
        circleRepliesFlagOn(deps.getEnv)) &&
      // 兩個純讀取的 mode（載入優化 PR-3）只在新版讀取的開關對這個帳號開著時進來；關著時照舊走後面
      // 的驗證，回 400 invalid_mode，跟還沒有這兩個 mode 時逐位元組一樣（不會改走會生成內容的流程）。
      (!isCircleReadMode(rawBody.mode) ||
        circleTieredFlagOn(
          deps.getEnv("MOMENT_CIRCLE_FAST_READ_ENABLED"),
          TEST_EMAILS.includes(user.email || ""),
        ))
    ) {
      // 生活圈（PR-4c）：唯讀＋有界補生成。旗標不是 "true" 時完全不進這裡，
      // 這幾個 mode 照舊走後面的路徑（既有行為逐位元組不變）。
      const circleConfig = parseCircleGenerationConfig(deps.getEnv);
      const circleAccountIsTest = TEST_EMAILS.includes(user.email || "");
      const circleDeepSeekKey = deps.getEnv("DEEPSEEK_API_KEY") ?? "";
      const circleSupabaseUrl = deps.getEnv("SUPABASE_URL") ?? "";
      const circleSupabase = supabase as unknown as CircleHandlerSupabase;
      // AI 回覆的生成開關開著卻沒設每日預算：不生成（預審 P3-5）。送出與串詳情各記一筆，查得到
      // 為什麼沒有回（預審第 2 輪 P3-B）；只記事件名，不記帳號與內容。
      if (
        circleReplyGenFlagOn(deps.getEnv) &&
        circleConfig.costBudgetUsd === null &&
        (rawBody.mode === "practice_circle_reply" ||
          rawBody.mode === "practice_circle_thread")
      ) {
        logWarn("practice_circle_reply_gen_needs_budget", {});
      }
      const circleResult = await handlePracticeCircle({
        mode: rawBody.mode,
        body: rawBody,
        userId: user.id,
        now: deps.now?.() ?? new Date(),
        deps: {
          supabase: circleSupabase,
          moments: {
            deps: buildMomentsDeps(),
            isTestAccount: TEST_EMAILS.includes(user.email || ""),
          },
          generation: circleConfig.enabled && deps.callDeepSeekWithUsage &&
              circleDeepSeekKey.length > 0
            ? {
              supabase: circleSupabase,
              callDeepSeek: deps.callDeepSeekWithUsage,
              apiKey: circleDeepSeekKey,
              config: circleConfig,
            }
            : null,
          config: circleConfig,
          // 按讚（PR-7）：要嚴格是 "true"；關著時完全不碰 M2（M2 套用之前也安全）。
          likesEnabled: circleLikesFlagOn(deps.getEnv),
          // 留言（PR-7b）：同上；關著時不收留言、單串不讀分支。活動頁與動態、個人頁的分支筆數、
          // 加權、未讀數與額度（PR-7e）也看這個。
          repliesEnabled: circleRepliesFlagOn(deps.getEnv),
          // 回報與靜音（PR-7d）："true" 是所有人、"test" 是測試帳號（#260）；關著時不收回報、不讀靜音名單。
          reportsEnabled: circleReportsFlagOn(deps.getEnv, circleAccountIsTest),
          // 私訊引用（PR-9a）：只決定 `features.dmQuote`；引用本身在聊天路徑查。
          dmQuoteEnabled: circleDmQuoteFlagOn(deps.getEnv),
          // AI 回覆的生成（PR-7c）：自己的開關；花費跟全域生成共用 D27 的每日預算。沒設預算就不
          // 生成：per-user 的生成沒有全站的認領上限，只靠保險絲擋總花費（預審 P3-5）。
          replyGeneration: circleReplyGenFlagOn(deps.getEnv) &&
              deps.callDeepSeekWithUsage && circleDeepSeekKey.length > 0 &&
              circleConfig.costBudgetUsd !== null
            ? {
              supabase: circleSupabase,
              callDeepSeek: deps.callDeepSeekWithUsage,
              apiKey: circleDeepSeekKey,
              costBudgetUsd: circleConfig.costBudgetUsd,
              // 測試帳號不計 per-user 用量（同 moments 的 isTestAccount）。
              countUserUsage: !TEST_EMAILS.includes(user.email || ""),
              // 同 Moments：只有 "true" 才帶她的打字習慣（"test" 不影響公開的內容）。
              replyStyleEnabled:
                deps.getEnv("PRACTICE_REPLY_STYLE_ENABLED") === "true",
            }
            : null,
          // 新版讀取（載入優化 PR-3）："true" 是所有人、"test" 是測試帳號；關著時帶版本的請求照舊流程。
          fastReadEnabled: circleTieredFlagOn(
            deps.getEnv("MOMENT_CIRCLE_FAST_READ_ENABLED"),
            circleAccountIsTest,
          ),
          // 只出現在新版讀取的回應裡（App 的短期快取與圖鑑預讀，C 階段）。
          feedCacheEnabled: circleTieredFlagOn(
            deps.getEnv("MOMENT_CIRCLE_FEED_CACHE"),
            circleAccountIsTest,
          ),
          feedPrefetchEnabled: circleTieredFlagOn(
            deps.getEnv("MOMENT_CIRCLE_FEED_PREFETCH"),
            circleAccountIsTest,
          ),
          // 新版讀取的動態把能一起送的查詢一起送（首頁載入優化規格 v2 第 4.3 節 S1，載入優化 PR-9）：
          // 同上，"true" 是所有人、"test" 是測試帳號；關著時照依序讀，同一份資料時回應一樣。
          parallelReadEnabled: circleTieredFlagOn(
            deps.getEnv("MOMENT_CIRCLE_PARALLEL_READ_ENABLED"),
            circleAccountIsTest,
          ),
          waitUntil: deps.waitUntil,
          storagePublicUrlBase: circleSupabaseUrl.length > 0
            ? `${circleSupabaseUrl}/storage/v1/object/public/${MOMENT_IMAGE_BUCKET}`
            : undefined,
        },
        timing: {
          isolateRequest,
          authMs,
          preMs: performance.now() - timingStartedAt,
          // Edge 執行的區域（載入優化 PR-9 第 0 步）：格式不對或沒設就不記。
          region: circleRegionOf(deps.getEnv("SB_REGION")),
        },
      });
      return jsonResponse(circleResult.body, circleResult.status);
    }

    if (isPlainObject(rawBody) && rawBody.mode === "draw_profile") {
      let drawRequest;
      try {
        drawRequest = validateDrawRequest(rawBody);
      } catch (e) {
        return jsonResponse({ error: getErrorMessage(e) }, 400);
      }
      const drawResult = await handleDrawProfile({
        supabase: supabase as unknown as DrawSupabaseClient,
        userId: user.id,
        userEmail: user.email ?? null,
        request: drawRequest,
        now: deps.now?.() ?? new Date(),
      });
      return jsonResponse(drawResult.body, drawResult.status);
    }

    let request;
    try {
      request = validateRequest(rawBody);
    } catch (e) {
      return jsonResponse({ error: getErrorMessage(e) }, 400);
    }
    if (!gameModeAllowedForProfile(request)) {
      logWarn("practice_chat_game_rejected_non_sr", {
        user: summarizeUser(user.id),
        profileId: request.profile.girl.profileId,
      });
      return jsonResponse({ error: "practice_game_sr_only" }, 403);
    }
    // 難度接線（槓桿 A）：beginner 溫度初始值 fallback 隨難度變化（僅 beginner 生效）。
    const difficultyStartTemperature =
      difficultyTuningFor(request.profile.difficulty).startTemperature;
    const requestNow = deps.now?.() ?? new Date();
    // 台北「現在」整趟請求只算一次：生活場景、貼文記憶窗、以及注入 chat/hint/
    // debrief 的時間錨點都吃同一份，三條路徑才不會在跨分鐘或跨日的請求上
    // 各報一個時間。
    const nowContext = taipeiTimeContextFor(requestNow);
    const sceneContext = buildPracticeSceneContext({
      profile: request.profile,
      time: nowContext,
      visiblePracticeThreadId: request.visiblePracticeThreadId ??
        request.sessionId,
    });
    // 認識管道：server 唯一真相源、無 DB 狀態，seed 綁 thread（同一段關係跨輪、
    // 跨 chat/hint/debrief 都是同一個場景），故舊 client 不需改動也拿得到一致背景。
    const acquaintanceOrigin = buildAcquaintanceOrigin({
      profile: request.profile,
      threadId: threadIdForPracticeRequest({
        sessionId: request.sessionId,
        visiblePracticeThreadId: request.visiblePracticeThreadId,
      }),
    });

    const configuredDeepSeekApiKey = deps.getEnv("DEEPSEEK_API_KEY");
    const claudeApiKey = deps.getEnv("CLAUDE_API_KEY");
    const structuredGenerationAvailable = !!configuredDeepSeekApiKey ||
      (!!claudeApiKey && !!deps.callClaude);
    if (
      (request.mode === "chat" && !configuredDeepSeekApiKey) ||
      (request.mode !== "chat" && !structuredGenerationAvailable)
    ) {
      logError("practice_chat_config_missing", {
        user: summarizeUser(user.id),
      });
      return jsonResponse({ error: "config_missing" }, 500);
    }
    const apiKey = configuredDeepSeekApiKey ?? "";

    const { data: preparedSubData, error: subError } = await supabase.rpc(
      "prepare_practice_subscription_usage",
      { p_user_id: user.id },
    );
    if (subError) {
      logWarn("practice_chat_sub_fetch_error", {
        user: summarizeUser(user.id),
        error: subError.message,
      });
      if (subError.message.includes("PRACTICE_SUBSCRIPTION_NOT_FOUND")) {
        return jsonResponse({ error: "No subscription found" }, 403);
      }
      if (isMissingPreparePracticeUsageRpc(subError.message)) {
        return jsonResponse(
          {
            error: request.mode === "hint"
              ? "practice_hint_not_ready"
              : "practice_learning_not_ready",
          },
          503,
        );
      }
      return jsonResponse({ error: "subscription_fetch_failed" }, 500);
    }
    const sub = preparedSubscriptionFromRpc(preparedSubData);
    if (!sub) {
      logWarn("practice_chat_sub_fetch_error", {
        user: summarizeUser(user.id),
        error: "invalid prepare_practice_subscription_usage response",
      });
      return jsonResponse({ error: "subscription_fetch_failed" }, 500);
    }

    const accountIsTest = TEST_EMAILS.includes(user.email || "");
    // reply-style-v1：server-only 旗標。"true"＝全部使用者；"test"＝只有 TEST_EMAILS
    // 帳號（dogfood）；其他＝關。關閉或角色沒有 mapping 時，chat／hint／debrief／
    // partnerMood 分類器的 prompt 都與旗標接線前逐字相同。
    const replyStyleFlag = deps.getEnv("PRACTICE_REPLY_STYLE_ENABLED");
    const replyStyleEnabled = replyStyleFlag === "true" ||
      (replyStyleFlag === "test" && accountIsTest);
    const replyStyleProfile = replyStyleEnabled
      ? replyStyleFor(request.profile.girl.profileId)
      : null;
    // conversation-agency-v1：server-only 旗標，與 reply-style 獨立。
    // "true"＝全部；"test"＝只有 TEST_EMAILS；"shadow"＝只算 evidence 與 telemetry，
    // prompt／守門／回應／thread payload 都與旗標關閉逐字相同；其他＝關。
    const agencyMode = agencyModeFor(
      deps.getEnv("PRACTICE_CONVERSATIONAL_AGENCY_ENABLED"),
      accountIsTest,
    );
    // PRACTICE_SCORE_PREMISE_GATE（issue #283，Eric 2026-12-25 真機：玩家盤問她是不是 AI、
    // 她明顯不舒服，溫度卻 +4）：server-only 旗標。"true"＝全部；"test"＝只有 TEST_EMAILS；
    // 其他＝關，評分器 prompt 與分數逐位元組照舊。
    const scorePremiseFlag = deps.getEnv("PRACTICE_SCORE_PREMISE_GATE");
    const scorePremiseGate = scorePremiseFlag === "true" ||
      (scorePremiseFlag === "test" && accountIsTest);
    // PRACTICE_PHOTO_MEMORY_FIX（2026-10-21 Tina 真機：把自己的大頭照講成他拍的、
    // 拿認識當天細節考他）：server-only 旗標。"true"＝全部；"test"＝只有
    // TEST_EMAILS；其他＝關。改的全是 agency `on` 分支的 prompt，所以 agency
    // off／shadow 時設了也不生效，五面與未設逐位元組相同。
    const photoMemoryFixFlag = deps.getEnv("PRACTICE_PHOTO_MEMORY_FIX");
    const photoMemoryFixOn = agencyMode === "on" &&
      (photoMemoryFixFlag === "true" ||
        (photoMemoryFixFlag === "test" && accountIsTest));
    // PRACTICE_SELF_CONSISTENCY（2026-12-30 Nora 真機：她剛問完他做什麼，下一句又被
    // 硬塞一題「你那天怎麼會出現在我們公司」，再把「我們公司」賴給玩家）：
    // server-only 旗標。"true"＝全部；"test"＝只有 TEST_EMAILS；其他＝關。只改
    // agency `on` 分支的 planner 與「這場問過他了」的狀態，所以 agency off／shadow
    // 時設了也不生效，各面與未設逐位元組相同。
    const selfConsistencyFlag = deps.getEnv("PRACTICE_SELF_CONSISTENCY");
    const selfConsistencyOn = agencyMode === "on" &&
      (selfConsistencyFlag === "true" ||
        (selfConsistencyFlag === "test" && accountIsTest));
    // 升溫改版的 server-only 旗標共用這一支讀法。"true"＝全部；"test"＝只有
    // TEST_EMAILS；其他＝關，各面與未設逐位元組相同。
    const heatFlagOn = (name: string) => {
      const value = deps.getEnv(name);
      return value === "true" || (value === "test" && accountIsTest);
    };
    // PRACTICE_HEAT_SCORING：Game 的「只問不聊／急著幫忙／回太短」改看最近六則，而且
    // 這一則自己也是才算。新手沒有這個鎖，她收到的字不變；Game 只有「他現在是不是只問
    // 不聊」那幾格跟著同一個算法走，不會分數說沒事、她卻被告知他在查戶口。不依賴 agency
    // 旗標，可以單獨看效果、單獨還原。
    const heatScoringOn = heatFlagOn("PRACTICE_HEAT_SCORING");
    // PRACTICE_HEAT_RESPONSE：溫度真的影響她怎麼回。跟計分那一支各自獨立；只在 agency `on`
    // 生效（她這一輪的行為是 agency 那一層排的），agency off／shadow 設了也不生效，各面與
    // 未設逐位元組相同。
    // 只給有分數的模式（新手、Game）。一般模式只有 PR 9 那兩處會變（見下面
    // `heatOffenceRulesOn`），其餘四面與只開 agency 相同。
    const heatFeelingOn = agencyMode === "on" &&
      heatFlagOn("PRACTICE_HEAT_RESPONSE") &&
      isAssistedPracticeMode(request.practiceMode);
    // PR 9「怎樣算冒犯」裡三種模式共用的那一份（規格：一般模式沒有分數，但三次越界一樣會封鎖，
    // 判定的標準要一樣）：同一支 `PRACTICE_HEAT_RESPONSE`、agency `on`，不分模式。只接在聊天
    // 這條路（模式＝請求的模式，入口已擋跟帳本不一致），而且兩處都還要三次封鎖
    // （`PRACTICE_SESSION_END_SIGNAL`）開著才有東西可換：冷回那一輪她收到的那一行；一般模式
    // 的判斷器（另要 `PRACTICE_STANDARD_AGENCY_CLASSIFIER`）多一段越界的例子。
    const heatOffenceRulesOn = agencyMode === "on" &&
      heatFlagOn("PRACTICE_HEAT_RESPONSE");
    // PRACTICE_PROBE_REMINDER：聊得順時多一行「有由頭可以探」的提醒。要上面那一支也生效才
    // 有用；單獨設這一支，各面與未設逐位元組相同。
    const probeReminderOn = heatFeelingOn &&
      heatFlagOn("PRACTICE_PROBE_REMINDER");
    // PRACTICE_PARTNER_INVITE_CONSISTENCY（2026-12-15 Alice 真機：才聊兩句她就先約，
    // 玩家接了又嫌他太快）：server-only 旗標。"true"＝全部；"test"＝只有
    // TEST_EMAILS；其他＝關。只改新手 chat 的 prompt，而且跟 photoMemoryFix 一樣
    // 只在 agency `on` 生效；其餘模式、agency off／shadow 設了也不生效，五面與
    // 未設逐位元組相同。
    const partnerInviteConsistencyFlag = deps.getEnv(
      "PRACTICE_PARTNER_INVITE_CONSISTENCY",
    );
    const partnerInviteConsistencyOn = agencyMode === "on" &&
      request.practiceMode === "beginner" &&
      (partnerInviteConsistencyFlag === "true" ||
        (partnerInviteConsistencyFlag === "test" && accountIsTest));
    // Phase 3.3 形狀實驗旋鈕：`off`（預設，與接線前逐字相同）／`truncate`。
    // 只有 agency 解析成 `on` 且這一輪真的介入時才會有效果，所以旗標
    // off／shadow 的行為與 telemetry 完全不受影響。
    const agencyShapeExperiment = agencyMode === "on"
      ? agencyShapeExperimentFor(
        deps.getEnv("PRACTICE_AGENCY_SHAPE_EXPERIMENT"),
      )
      : "off";
    // Phase 4.4 混合模型路由旗標：`mixed`＝她要介入的那一輪換 Claude Haiku 4.5、
    // 其餘 DeepSeek；未設／其他值＝chat 生成路徑逐位元組與接線前相同（連
    // telemetry 都不多一個 key）。與 agency 旗標獨立，但只在 agency `on` 且
    // 這一輪真的介入時才有效果（`chatModelFor`）。
    const chatModelRoutingFlag = deps.getEnv("PRACTICE_CHAT_MODEL_ROUTING");
    const chatModelRoutingOn = chatModelRoutingFlag === "mixed";
    // Phase 5 WP2 成本保險絲：`PRACTICE_COST_FUSE_DAILY_USD`（USD／日）。
    // 空／未設／非正數／非數字＝關，而且**關的時候零 DB 讀寫**（四面等價由
    // `agency_flag_off_equivalence_test.ts` 釘住）。
    //
    // Codex R2 P1：**不看 `chatModelRoutingOn`**。記帳的來源是整個
    // practice-chat 的 Anthropic 花費——chat 的 Haiku、提示與檢討的
    // Sonnet 5 → Haiku（`single_shot.ts` 的 `onUsage`）——而提示與檢討跟
    // 路由旗標無關，路由關著時它們照樣在燒 Anthropic 的錢。舊版把整支保險絲
    // 綁在路由上，等於路由一關就整天不記帳。
    //
    // 路由關著時唯一失效的是**降級動作**（把 chat 從 Haiku 扳回 DeepSeek）：
    // 那一輪本來就走 DeepSeek，所以 `costFuseDegraded` 即使為真也不改變任何
    // 行為，而它的 telemetry key 本來就只在 routing `mixed` 那組裡才印。
    const costFuseBudgetUsd = parseCostFuseBudget(deps.getEnv(COST_FUSE_ENV));
    const costFuseDay = utcDay(requestNow);
    /**
     * 本請求到目前為止付掉的 Anthropic 花費（USD）。chat 的 Haiku 與
     * hint／debrief 的 Sonnet／Haiku 都加進這一格（Codex R1 P1：需求是
     * 「Anthropic 當日花費」，不是只有 chat）。保險絲關著時永遠是 0，
     * 因為三個接線點都掛在 `costFuseBudgetUsd !== null` 之下。
     */
    let anthropicSpendUsd = 0;
    /**
     * Codex R2 P1：保險絲的 DB 呼叫吃到死線（讀 1.5s／寫 2.5s）。逾時一律
     * fail-open，但要看得見——不然「保險絲其實每一輪都在逾時、等於沒作用」
     * 只會表現成一堆 warn，`practice_chat_succeeded` 上完全沒有痕跡。
     * 沒發生時整個 key 不存在。
     */
    let costFuseTimeout: "read" | "write" | undefined;
    const addAnthropicSpend = (usage: ClaudeUsage, model: string) => {
      anthropicSpendUsd += anthropicCostUsd(usage, model);
    };
    /**
     * 把累積的花費寫進當日總額。跨過門檻的那一次寫一筆
     * `practice_chat_cost_fuse_blown`（`logWarn` 本身就是一行 `console.warn`，
     * 告警不另外再印）。寫完歸零，所以重複呼叫不會重複記帳。
     * 失敗一律 fail-open（`recordAnthropicCost` 內部只 warn）。
     */
    const flushAnthropicSpend = async () => {
      if (costFuseBudgetUsd === null || anthropicSpendUsd <= 0) return;
      const usd = anthropicSpendUsd;
      anthropicSpendUsd = 0;
      const recorded = await recordAnthropicCost(
        supabase,
        costFuseDay,
        usd,
        () => {
          costFuseTimeout = "write";
        },
      );
      if (
        recorded !== null && recorded.before < costFuseBudgetUsd &&
        recorded.after >= costFuseBudgetUsd
      ) {
        logWarn("practice_chat_cost_fuse_blown", {
          day: costFuseDay,
          spentUsd: recorded.after,
          budgetUsd: costFuseBudgetUsd,
        });
      }
    };
    // Phase 4.5b：standard 模式的每輪 agency 分類器。`true` 才開；未設／`off`／
    // 亂填一律關（`standardAgencyClassifierEnabled` fail-closed），而且只在
    // agency 旗標 `on` ∧ `practiceMode === "standard"` 時成立。旗標關著時
    // standard 的 messages／response／rpc／telemetry 四面與接線前逐位元組相同
    // （`agency_flag_off_equivalence_test.ts` 多枚舉的一維環境值）。
    // 只在 chat 路徑消費（hint 是 assisted 專用；debrief 不打分類器）。
    const standardAgencyClassifierOn = standardAgencyClassifierEnabled(
      deps.getEnv("PRACTICE_STANDARD_AGENCY_CLASSIFIER"),
      agencyMode,
      request.practiceMode,
    );
    // Phase 5 WP3 續聊敘事記憶：server-only 旗標。`true`＝檢討多吐一段「她記得
    // 的事」寫回 thread、換角色時清掉舊角色的記憶；未設／其他值＝schema、
    // prompt、RPC、Response、telemetry 五面與接線前逐位元組相同。
    const memorySummaryWriteOn =
      deps.getEnv("PRACTICE_MEMORY_SUMMARY_WRITE") === "true";
    // Phase 5 WP5 收尾訊號：`true`＝`partnerStatus` 不再只給 Game，挑戰難度
    // 打到 forced `check_out`／`read_only` 也給（App 據此導向檢討）；未設／其他值
    // ＝維持 4.5c 的 Game-only 行為，Response 逐位元組不變。
    const sessionEndSignalOn =
      deps.getEnv("PRACTICE_SESSION_END_SIGNAL") === "true";
    const limits = resolveLimits(sub.tier);
    const responsePayloadWithCurrentUsage = (
      snapshot: Record<string, unknown>,
      deductedThisCall = 0,
    ): Record<string, unknown> => {
      const isSemanticQualitySnapshot =
        snapshot.qualitySchemaVersion === SEMANTIC_QUALITY_SCHEMA_VERSION;
      const visibleSnapshot = Object.fromEntries(
        Object.entries(snapshot).filter(([key]) =>
          key !== "hintReviewSchemaVersion"
        ),
      );
      return {
        ...visibleSnapshot,
        // The DB snapshot keeps the semantic-quality-v2 certification. Only
        // the HTTP envelope is downlevelled for build 322 and older clients;
        // generation and replay validation never fall back to typed-facts.
        ...(isSemanticQualitySnapshot
          ? {
            qualitySchemaVersion: request.acceptedQualitySchemaVersion ??
              LEGACY_CLIENT_QUALITY_SCHEMA_VERSION,
          }
          : {}),
        // A stored snapshot records historical billing provenance, not what this
        // HTTP call deducted. Replays must report zero; settle/record paths pass
        // the exact amount charged now. Remaining counters likewise come from
        // this request's freshly prepared subscription so another session or
        // device can never be rolled backwards by an old snapshot.
        costDeducted: deductedThisCall,
        ...remainingFrom(sub, limits, deductedThisCall),
      };
    };

    const baseLedgerColumns =
      "ai_count, charged, debrief_count, practice_mode, temperature_score, familiarity_score, partner_mood, partner_inner_thought, hint_count, game_state";
    const ledgerColumns = request.mode === "debrief"
      ? `${baseLedgerColumns}, last_debrief_request_id, last_debrief_result, last_debrief_started_at, debrief_request_ledger`
      : baseLedgerColumns;
    const { data: ledgerRow, error: ledgerError } = await supabase
      .from("practice_chat_sessions")
      .select(ledgerColumns)
      .eq("user_id", user.id)
      .eq("session_id", request.sessionId)
      .maybeSingle();
    if (ledgerError) {
      const mapped = isMissingDualAxisLearningSchema(ledgerError.message)
        ? { error: "practice_learning_not_ready", status: 503 }
        : request.mode === "debrief" &&
            isMissingPracticeDebriefReplaySchema(ledgerError.message)
        ? { error: "practice_debrief_not_ready", status: 503 }
        : request.mode === "hint" &&
            isMissingBeginnerHintLedgerSchema(ledgerError.message)
        ? { error: "practice_hint_not_ready", status: 503 }
        : { error: "session_state_failed", status: 500 };
      logWarn("practice_chat_ledger_fetch_error", {
        user: summarizeUser(user.id),
        error: ledgerError.message,
      });
      return jsonResponse({ error: mapped.error }, mapped.status);
    }
    const ledger: SessionLedger = {
      exists: !!ledgerRow,
      aiCount: (ledgerRow?.ai_count as number | undefined) ?? 0,
      charged: (ledgerRow?.charged as boolean | undefined) ?? false,
      debriefCount: (ledgerRow?.debrief_count as number | undefined) ?? 0,
      practiceMode: practiceModeFromLedger(ledgerRow?.practice_mode),
      temperatureScore: temperatureFromLedger(ledgerRow?.temperature_score),
      familiarityScore: familiarityFromLedger(ledgerRow?.familiarity_score),
      partnerMood: partnerMoodFromLedger(ledgerRow?.partner_mood),
      partnerInnerThought: partnerInnerThoughtFromLedger(
        ledgerRow?.partner_inner_thought,
      ),
      hintCount: hintCountFromLedger(ledgerRow?.hint_count),
    };
    /** 這一場他說到第幾則；續聊時畫面上還留著上一場，那幾句不算進這場的連問。 */
    const sessionTurns = Math.max(
      1,
      ledger.aiCount + (request.mode === "chat" ? 1 : 0),
    );
    /** Game 狀態機的選項：她、計分、守門、提示、拆解卡都用同一份，才不會各算各的。 */
    const gameFsmOptions = {
      ...(heatScoringOn ? { heatScoring: true, sessionTurns } : {}),
      // PR 7：「我只是」「拜託」不再直接算急著辯解，只看判定有沒有寫沒接穩。
      ...(heatFeelingOn ? { ignoreFrameKeywords: true } : {}),
    };
    const lockedPracticeMode = explicitPracticeModeFromLedger(
      ledgerRow?.practice_mode,
    );
    const ledgerGameState = parsePersistedGameState(ledgerRow?.game_state);
    const visibleThreadId = threadIdForPracticeRequest({
      sessionId: request.sessionId,
      visiblePracticeThreadId: request.visiblePracticeThreadId,
    });
    let relationshipThreadState: PracticeRelationshipThreadState | null = null;
    let threadFetchFailed = false;
    try {
      relationshipThreadState = await fetchRelationshipThreadState({
        supabase,
        userId: user.id,
        visibleThreadId,
      });
    } catch (e) {
      // Codex R2 P1：讀取失敗與「確定沒有列」在 `relationshipThreadState` 上
      // 長得一模一樣（都是 null）。standard 的寫入路徑不能把前者當後者——
      // 那一列可能正躺著另一個角色的關係狀態。
      threadFetchFailed = true;
      logWarn("practice_relationship_thread_fetch_failed", {
        user: summarizeUser(user.id),
        error: getErrorMessage(e),
      });
    }
    /**
     * Phase 4.5b（Codex R1 P1-1）：「這個 visible thread 上有另一個角色的列」
     * 與「根本沒有列」是**兩件事**，舊版都被壓成 `relationshipThreadState = null`。
     * standard 的新寫入路徑會把後者當成「建新列」，於是拿新角色的 profileId
     * 去 upsert 同一個 (user, visible_thread_id)——四個 `= EXCLUDED` 欄位被寫成
     * null（舊角色的分數與模式沒了），而 partner／invite／memory 走 COALESCE
     * 留著舊角色的值，等於把兩個角色的狀態攪在一起。所以要把「不符」記下來。
     */
    let threadProfileMismatch = false;
    if (
      relationshipThreadState &&
      relationshipThreadState.profileId !== request.profile.girl.profileId
    ) {
      logWarn("practice_relationship_thread_profile_mismatch", {
        user: summarizeUser(user.id),
        requestedProfileId: request.profile.girl.profileId,
        threadProfileId: relationshipThreadState.profileId ?? null,
      });
      // Phase 5 WP3（Codex R2 P1）：這一列是別的角色的，而 assisted 那條
      // upsert 路徑會把 `profile_id` 改成現在這個角色、`memory_summary` 走
      // COALESCE 留著舊角色的摘要——下一輪 profile 就對得上了，舊角色的記憶會
      // 被當成這個角色的餵進 prompt。RPC 清不掉這一欄（見
      // `updateThreadMemorySummaryFailOpen`），所以旗標 on 時直接單欄清成 NULL，
      // WHERE 綁**舊角色**的 profileId。旗標 off 一個位元組不變。
      if (memorySummaryWriteOn && relationshipThreadState.profileId) {
        await updateThreadMemorySummaryFailOpen({
          supabase,
          userId: user.id,
          visibleThreadId,
          profileId: relationshipThreadState.profileId,
          memorySummary: null,
        });
      }
      relationshipThreadState = null;
      threadProfileMismatch = true;
    }
    // heat-response-v1：存檔裡的升溫紀錄。開關關著不讀；讀不到、換了角色、壞值都是 null
    // （這一輪就不會因為溫度多說）。
    // 場次對不上（換了新的一場）也當沒有紀錄：讀的時候就擋。
    const storedProbe = heatFeelingOn
      ? probeStateOfSession(
        storedProbeState(relationshipThreadState?.recentFacts),
        heatSessionKey(request.sessionId),
      )
      : null;
    // PR 7 用到的三件事，來源都只有這位角色自己的存檔（讀不到、換了角色時
    // `relationshipThreadState` 是 null）和他這一句；不從對話紀錄或帳本去補。
    // - 她上一則是不是真的在探他：那一份紀錄是他上一則判完之後寫的、判斷器當時確認她在探。
    // - 換新的一場時，她多久前探過要接著數（最近幾句有沒有升溫照樣清掉）。
    // - 他說過不要這樣考他：存檔那一格，或他這一句就在說。只會從沒有變成有。
    const heatKeysNow = heatFeelingOn ? heatTurnKeys(request.turns) : null;
    const herLastProbed = heatKeysNow !== null &&
      herLastMessageProbed(storedProbe, heatKeysNow);
    const carriedSince = heatKeysNow !== null
      ? carriedProbeSince(
        storedProbeState(relationshipThreadState?.recentFacts),
        heatSessionKey(request.sessionId),
        heatKeysNow,
      )
      : undefined;
    const probeStopped = heatFeelingOn &&
      (storedProbeStopped(relationshipThreadState?.recentFacts) ||
        refusedProbe([
          request.turns.filter((turn) => turn.role === "user").at(-1)?.text ??
            "",
        ]));
    /**
     * Phase 4.5b（Codex R1 P1-1 ＋ R2 P1）：standard 的 thread 寫入前提是
     * **確定這一列可以安全覆寫**。兩種情形都不成立：讀取失敗（不知道列上有
     * 什麼）、profile 不符（列上是別的角色）。任一成立就整個跳過寫入，
     * telemetry 記 `statePersisted:false` ＋ `stateSkipReason`。
     * beginner／game 的寫入路徑不看這一格（既有行為一字未改）。
     */
    const threadStateSkipReason: "fetch_failed" | "profile_mismatch" | null =
      threadFetchFailed
        ? "fetch_failed"
        : threadProfileMismatch
        ? "profile_mismatch"
        : null;
    const promptMemorySummary = relationshipThreadState?.memorySummary ?? null;
    /**
     * heat-response-v1（PR 8）：她現在談不談邀約；提示與拆解卡共用，只在開關開著時呼叫。
     * 用在兩個地方：送給模型的指令，以及提示在組回應那一刻的過濾（`servedOnHold`，只對送了
     * `acceptsGuidanceOnlyHint: true` 的請求有作用）。拆解卡只用在指令。
     * 模型回來以後的解析、守門、補救、重試、存檔都不看它。
     * 來源只有這位角色自己的那一列存檔：
     * - 沒有那一列、讀不到、或那一列是別位角色的（`threadProfileMismatch`）：一律當作沒有
     *   （null），畫面上她的上一則也不看——分不出是哪一位角色留下的。
     * - 有那一列：這一場記下的「明確拒絕過」（上一場的不帶過來）、「以後也不要約」、「還在意」，
     *   加上那一列記的她的心情。場次帳本的心情不看（帳本不分角色；參考實作會先看帳本）。
     * - 逐字稿與她最後一則一律不看：「他剛約、她先保留」那一種存檔沒記，所以這裡讀不到
     *   （簡化版主審 P1：去讀她最後一則要跑既有的認字規則，長訊息會吃掉幾十毫秒，剛好卡在
     *   期限邊界時讓原本拿得到的請求變 503）。這裡只有幾個欄位的讀取，不對任何文字跑規則。
     */
    const heatThreadFacts = threadProfileMismatch
      ? null
      : relationshipThreadState?.recentFacts ?? null;
    const heatThreadExists = !threadProfileMismatch &&
      relationshipThreadState !== null;
    const inviteHoldOf = (): StoredInviteHold | null => {
      if (!heatThreadExists) return null;
      const stored = styleStateForSession(
        storedHeatStyleState(heatThreadFacts),
        { id: heatSessionKey(request.sessionId), herReplies: ledger.aiCount },
      );
      const hold = inviteHoldFor({
        priorDecline: stored?.priorDecline === true ||
          storedInviteStopped(heatThreadFacts),
        repairing: stored?.repairing === true,
        partnerMood: relationshipThreadState?.partnerState?.mood ?? null,
      });
      return hold === "not_now" ? null : hold;
    };
    /**
     * heat-response-v1（PR 8 收尾）：拆解卡這一次請求實際送出去的樣子。三處送出拆解卡的地方
     * （存檔重播兩條、現寫一條）都在組回應那一刻過這一支。
     *
     * 沒送 `acceptsHeldDebrief: true` 的請求（＝所有現有 App）第一行就回傳傳進來的同一個物件，
     * 回應跟基準逐位元組相同。送了的請求，開關開著、帳本的模式是新手或 Game、她不談邀約時，
     * 才把教他約、扭曲她拒絕的句子整句拿掉（`debriefForHold`）。只決定這一次看到什麼：存檔
     * 存的是原稿，解析、守門、補救、落帳、扣點、模型呼叫都不看這裡；出任何錯都原卡照送。
     */
    const debriefServed = (
      payload: Record<string, unknown>,
    ): Record<string, unknown> => {
      if (request.acceptsHeldDebrief !== true) return payload;
      try {
        if (
          !heatOffenceRulesOn ||
          !isAssistedPracticeMode(ledger.practiceMode ?? "standard")
        ) return payload;
        return debriefForHold(payload, inviteHoldOf(), true);
      } catch {
        return payload;
      }
    };

    if (request.mode === "hint") {
      if (!isAssistedPracticeMode(request.practiceMode)) {
        return jsonResponse({ error: "practice_hint_beginner_only" }, 403);
      }

      if (
        ledger.exists && lockedPracticeMode !== null &&
        lockedPracticeMode !== request.practiceMode
      ) {
        logWarn("practice_chat_mode_locked", {
          user: summarizeUser(user.id),
          sessionId: request.sessionId,
          mode: "hint",
        });
        return jsonResponse({ error: "practice_mode_locked" }, 409);
      }

      const requestIsPrefetch = request.prefetch === true;
      // 「她不想講又問」從計分打開那天就會扣，所以那種提示從同一天起就不端出去。
      const hintCheckOn = heatScoringOn;
      /**
       * 存過的提示（預先載入的、已領過又重送的）再端出來以前，照現在的對話再看一次：又問她
       * 不想講的那一張不端出去。開關關著、形狀看不懂的就原樣。
       */
      const storedHintForNow = (
        stored: Record<string, unknown>,
      ): Record<string, unknown> => {
        if (
          !hintCheckOn || typeof stored.coaching !== "string" ||
          !Array.isArray(stored.replies) ||
          !stored.replies.every((reply) =>
            isPlainObject(reply) && typeof reply.text === "string"
          )
        ) return stored;
        const original = stored as unknown as PracticeHintResult;
        const checked = hintWithoutInvites(original, {
          turns: request.turns,
          keep: "any",
        });
        return checked === original ? stored : { ...stored, ...checked };
      };
      /** 存著的那份每一句都在又問，過濾後一句都不剩。 */
      const storedHintHasNoneLeft = (
        stored: Record<string, unknown>,
      ): boolean => {
        const checked = storedHintForNow(stored);
        return checked !== stored && Array.isArray(checked.replies) &&
          checked.replies.length === 0;
      };
      /**
       * 這一份實際端出去的樣子。每一句都在又問時，現在所有 App 都還畫不出「只給一句方向」，
       * 照今天給整份，不叫他重按（重按結果一樣）；照提示問本來就只是不加分，不扣。
       */
      const servedHint = (
        snapshot: Record<string, unknown>,
      ): Record<string, unknown> =>
        storedHintHasNoneLeft(snapshot) ? snapshot : storedHintForNow(snapshot);
      /**
       * heat-response-v1（PR 8 重做）：她不談邀約時，這一次請求實際送出去的樣子。只在回應開著
       * 時呼叫；`servedHint`（上面，基準原樣）決定好要送的那一份之後，再過 `hintForHold` 這支
       * 純函式。沒送 `acceptsGuidanceOnlyHint: true` 的請求（＝所有現有 App）它第一行就回傳
       * `servedHint` 那一份原樣，回應跟關著相同；送了的請求才拿掉在約、在扭曲她拒絕的卡與
       * 句子，一張看得見的都不剩時拿到一句方向。存檔、扣點以外的 RPC、模型呼叫都不看這裡的結果。
       *
       * 現寫那條路會問兩次（記帳前問「是不是只給一句方向」、組回應時再問一次），兩次的可貼句
       * 與講評相同，所以照內容記下第一次的結果，同一段字每次請求只掃一次。出任何錯都退回
       * `servedHint` 那一份。
       */
      const holdServings = new Map<string, {
        /** 留下第幾張；null＝整份原樣。 */
        kept: number[] | null;
        fields: Record<string, unknown>;
        guidanceOnly: boolean;
      }>();
      const servedOnHold = (
        snapshot: Record<string, unknown>,
      ): { hint: Record<string, unknown>; guidanceOnly: boolean } => {
        // 記的是「同樣的可貼句與講評」：只取字與伺服器標的邀約強度，不受存檔欄位順序影響。
        let key: string | null = null;
        const replies = snapshot.replies;
        try {
          if (Array.isArray(replies)) {
            key = JSON.stringify([
              replies.map((
                reply,
              ) => [reply?.text, reply?.decision?.inviteRoute]),
              snapshot.coaching,
              snapshot.noPasteableReason,
            ]) ?? null;
          }
        } catch {
          key = null;
        }
        const known = key === null ? undefined : holdServings.get(key);
        if (known && Array.isArray(replies)) {
          const kept = known.kept;
          return {
            hint: kept === null ? snapshot : {
              ...snapshot,
              replies: replies.filter((_, index) => kept.includes(index)),
              ...known.fields,
            },
            guidanceOnly: known.guidanceOnly,
          };
        }
        const base = servedHint(snapshot);
        try {
          const served = hintForHold(
            base,
            inviteHoldOf(),
            request.acceptsGuidanceOnlyHint === true,
          );
          const out = served.hint;
          if (key !== null && Array.isArray(replies)) {
            // `servedHint` 與 `hintForHold` 都只會拿掉卡（留下的是原本那幾個物件）、改這三格。
            const kept = out === snapshot || !Array.isArray(out.replies)
              ? null
              : out.replies.map((reply) => replies.indexOf(reply));
            if (out === snapshot || (kept !== null && !kept.includes(-1))) {
              holdServings.set(key, {
                kept,
                fields: Object.fromEntries(
                  ["coaching", "noPasteableReason", "noPasteableKind"]
                    .filter((field) => field in out)
                    .map((field) => [field, out[field]]),
                ),
                guidanceOnly: served.guidanceOnly,
              });
            }
          }
          return served;
        } catch {
          return { hint: base, guidanceOnly: false };
        }
      };
      /** 這一次請求送出去的只有一句方向：算用掉一顆提示，不扣聊天額度。關著永遠是 false。 */
      const onlyGuidanceServed = (snapshot: Record<string, unknown>): boolean =>
        heatFeelingOn && servedOnHold(snapshot).guidanceOnly;
      /** 這一次請求實際會送出去的那一份（`hintResponse` 送的就是它，再補上用量）。 */
      const servedNow = (
        snapshot: Record<string, unknown>,
      ): Record<string, unknown> =>
        heatFeelingOn ? servedOnHold(snapshot).hint : servedHint(snapshot);
      const hintResponse = (
        snapshot: Record<string, unknown>,
        deductedThisCall = 0,
      ): Response =>
        jsonResponse(
          responsePayloadWithCurrentUsage(
            servedNow(snapshot),
            deductedThisCall,
          ),
        );
      /**
       * 要扣聊天額度的那一刻才問的唯一一道：這一次請求實際會送出去的那一份，App 一定拒收
       * （例如可貼句、標題或講評只有 U+0085：App 的 trim() 當成空的，整份丟掉）而且這次會扣點
       * ——不結算、不扣，回既有的「提示產不出來」。不選別的候選、不改存檔、不多叫模型。
       * App 收得下的、或這次本來就不扣點的（預先寫、測試帳號、只給一句方向），回 null＝照舊。
       */
      const unreadableChargeResponse = (
        snapshot: Record<string, unknown>,
        chargeQuota: boolean,
      ): Response | null => {
        if (!chargeQuota) return null;
        const rejection = hintContentRejectedByApp(servedNow(snapshot));
        if (rejection === null) return null;
        logWarn("practice_chat_hint_unreadable_not_charged", {
          user: summarizeUser(user.id),
          practiceMode: request.practiceMode,
          rejection,
        });
        return jsonResponse(
          {
            error: "practice_hint_generation_retryable",
            retryable: true,
            failureReason: practiceGenerationRetryAdvice(["schema_invalid"]),
          },
          503,
        );
      };
      const prefetchEnabled = isHintPrefetchEnabled(
        deps.getEnv("PRACTICE_HINT_PREFETCH_ENABLED"),
      );
      const hintRequestId = request.requestId;

      const hintQuotaGateResponse = (): Response | null => {
        const quotaGate = checkQuota({
          sub,
          cost: PRACTICE_QUOTA_COST,
          isTestAccount: accountIsTest,
          monthlyLimit: limits.monthly,
          dailyLimit: limits.daily,
        });
        if (quotaGate.ok) return null;
        logWarn("practice_chat_quota_exceeded", {
          user: summarizeUser(user.id),
          reason: quotaGate.reason,
        });
        if (requestIsPrefetch) {
          logHintPrefetchTelemetry({
            outcome: "failed",
            reason: "quota",
            practiceMode: request.practiceMode,
          });
        }
        return jsonResponse(
          buildQuotaExceededPayload({
            sub,
            cost: PRACTICE_QUOTA_COST,
            reason: quotaGate.reason,
            monthlyLimit: limits.monthly,
            dailyLimit: limits.daily,
          }),
          429,
        );
      };

      const mutableHintGateResponse = (): Response | null => {
        const gate = decideHintGate({
          ledger,
          maxHints: MAX_HINTS_PER_ROUND,
          maxReplies: MAX_AI_REPLIES,
        });
        if (!gate.allowed) {
          logWarn("practice_chat_hint_rejected", {
            user: summarizeUser(user.id),
            reason: gate.reason,
          });
          if (requestIsPrefetch) {
            logHintPrefetchTelemetry({
              outcome: "failed",
              reason: "gate",
              practiceMode: request.practiceMode,
            });
          }
          const reason = gate.reason ?? "practice_session_not_started";
          return jsonResponse(
            { error: reason },
            reason === "practice_session_complete" ? 409 : 403,
          );
        }

        return hintQuotaGateResponse();
      };

      const quotaResponseForRpcError = async (
        message: string,
      ): Promise<Response | null> => {
        const reason = classifyQuotaRpcError(message);
        if (reason === null) return null;
        const { data: refreshedData, error: refreshedError } = await supabase
          .rpc("prepare_practice_subscription_usage", {
            p_user_id: user.id,
          });
        const refreshedSub = refreshedError
          ? null
          : preparedSubscriptionFromRpc(refreshedData);
        if (
          refreshedError &&
          isMissingPreparePracticeUsageRpc(refreshedError.message)
        ) {
          return jsonResponse({ error: "practice_hint_not_ready" }, 503);
        }
        if (!refreshedSub) {
          return jsonResponse({ error: "subscription_fetch_failed" }, 500);
        }
        return jsonResponse(
          buildQuotaExceededPayload({
            sub: refreshedSub,
            cost: PRACTICE_QUOTA_COST,
            reason,
            monthlyLimit: limits.monthly,
            dailyLimit: limits.daily,
          }),
          429,
        );
      };

      const settlePrefetchedHint = async (
        /** 要領走的那一份（領之前讀到的）：這一次請求只會看到一句方向的，不扣聊天額度。 */
        prefetched: Record<string, unknown>,
      ): Promise<
        | { kind: "response"; response: Response }
        | { kind: "legacyReplacement" }
      > => {
        if (!hintRequestId) {
          return {
            kind: "response",
            response: jsonResponse({ error: "practice_hint_not_ready" }, 503),
          };
        }
        const settleChargeQuota = !accountIsTest &&
          !onlyGuidanceServed(prefetched);
        // 這一輪已經過期（請求帶的輪次跟帳本不同）時不在這裡擋：照舊交給結算 RPC 回 409，
        // App 靠那個代碼停止重試。
        const knownStale = request.expectedAiCount !== undefined &&
          request.expectedAiCount !== ledger.aiCount;
        const unreadable = knownStale
          ? null
          : unreadableChargeResponse(prefetched, settleChargeQuota);
        if (unreadable) return { kind: "response", response: unreadable };
        const settleHintParams: Record<string, unknown> = {
          p_user_id: user.id,
          p_session_id: request.sessionId,
          p_request_id: hintRequestId,
          p_charge_quota: settleChargeQuota,
          p_max_hints: MAX_HINTS_PER_ROUND,
          p_max_replies: MAX_AI_REPLIES,
          p_monthly_limit: limits.monthly,
          p_daily_limit: limits.daily,
        };
        if (request.expectedAiCount !== undefined) {
          settleHintParams.p_expected_ai_count = request.expectedAiCount;
        }
        const { data, error } = await supabase.rpc(
          "settle_prefetched_practice_hint",
          settleHintParams,
        );
        if (error) {
          const quotaResponse = await quotaResponseForRpcError(error.message);
          if (quotaResponse) {
            return { kind: "response", response: quotaResponse };
          }
          const mapped = mapLedgerError(error.message);
          return {
            kind: "response",
            response: jsonResponse({ error: mapped.error }, mapped.status),
          };
        }
        const row = firstRpcRow(data);
        if (
          !isPlainObject(row) ||
          !isPlainObject(row.stored_result) ||
          row.stored_charged !== true ||
          typeof row.did_charge !== "boolean" ||
          typeof row.new_hint_count !== "number" ||
          !Number.isInteger(row.new_hint_count) ||
          row.new_hint_count < 0
        ) {
          return {
            kind: "response",
            response: jsonResponse({ error: "practice_hint_not_ready" }, 503),
          };
        }
        if (!isExplicitModelHintResult(row.stored_result)) {
          return { kind: "legacyReplacement" };
        }
        logHintPrefetchTelemetry({
          outcome: "hit",
          reason: "unknown",
          practiceMode: request.practiceMode,
        });
        return {
          kind: "response",
          response: hintResponse(
            row.stored_result,
            row.did_charge ? PRACTICE_QUOTA_COST : 0,
          ),
        };
      };

      const discardPrefetchedHint = async (): Promise<
        | { kind: "fresh" }
        | { kind: "legacyReplacement" }
        | { kind: "response"; response: Response }
      > => {
        if (!hintRequestId) return { kind: "fresh" };
        const { data, error } = await supabase.rpc(
          "discard_prefetched_practice_hint",
          {
            p_user_id: user.id,
            p_session_id: request.sessionId,
            p_request_id: hintRequestId,
          },
        );
        if (error) {
          const mapped = mapLedgerError(error.message);
          return {
            kind: "response",
            response: jsonResponse({ error: mapped.error }, mapped.status),
          };
        }
        const row = firstRpcRow(data);
        if (
          !isPlainObject(row) ||
          typeof row.discarded !== "boolean" ||
          typeof row.replay !== "boolean"
        ) {
          return {
            kind: "response",
            response: jsonResponse({ error: "practice_hint_not_ready" }, 503),
          };
        }
        if (
          row.replay === true &&
          row.stored_charged === true &&
          isPlainObject(row.stored_result)
        ) {
          if (!isExplicitModelHintResult(row.stored_result)) {
            return { kind: "legacyReplacement" };
          }
          logHintPrefetchTelemetry({
            outcome: "hit",
            reason: "unknown",
            practiceMode: request.practiceMode,
          });
          return {
            kind: "response",
            response: hintResponse(row.stored_result),
          };
        }
        return { kind: "fresh" };
      };

      const hintGenerationToken = deps.randomUUID?.() ?? crypto.randomUUID();
      let hintLegacyReplacementClaimed = false;
      let hintReplacementQuotaAlreadyPaid = false;
      const claimLegacyHintReplacement = async (): Promise<
        | { kind: "claimed" }
        | { kind: "response"; response: Response }
      > => {
        if (!hintRequestId || request.expectedAiCount === undefined) {
          return {
            kind: "response",
            response: jsonResponse({ error: "practice_hint_not_ready" }, 503),
          };
        }
        const { data, error } = await supabase.rpc(
          "claim_legacy_practice_hint_replacement",
          {
            p_user_id: user.id,
            p_session_id: request.sessionId,
            p_request_id: hintRequestId,
            p_generation_token: hintGenerationToken,
            p_expected_ai_count: request.expectedAiCount,
          },
        );
        if (error) {
          const mapped = mapLedgerError(error.message);
          return {
            kind: "response",
            response: jsonResponse({ error: mapped.error }, mapped.status),
          };
        }
        const row = firstRpcRow(data);
        if (!isPlainObject(row)) {
          return {
            kind: "response",
            response: jsonResponse({ error: "practice_hint_not_ready" }, 503),
          };
        }
        if (
          row.replay === true &&
          isPlainObject(row.stored_result) &&
          isReplayableModelHintResult(row.stored_result)
        ) {
          return {
            kind: "response",
            response: hintResponse(row.stored_result),
          };
        }
        if (
          row.claimed !== true ||
          row.replay !== false ||
          typeof row.current_hint_count !== "number" ||
          !Number.isInteger(row.current_hint_count) ||
          row.current_hint_count < 1 ||
          typeof row.quota_already_paid !== "boolean"
        ) {
          return {
            kind: "response",
            response: jsonResponse({ error: "practice_hint_not_ready" }, 503),
          };
        }
        hintLegacyReplacementClaimed = true;
        hintReplacementQuotaAlreadyPaid = row.quota_already_paid;
        logInfo("practice_chat_legacy_hint_replacement_claimed", {
          user: summarizeUser(user.id),
          quotaAlreadyPaid: hintReplacementQuotaAlreadyPaid,
        });
        return { kind: "claimed" };
      };

      let preflightState: HintRequestLedgerRow | null = null;
      let preflightWasPrefetch = false;
      if (hintRequestId) {
        const { data: requestRow, error: requestError } = await supabase
          .from("practice_hint_requests")
          .select(
            "state, result, charged, is_prefetch, claimed_ai_count, legacy_replacement_pending",
          )
          .eq("user_id", user.id)
          .eq("session_id", request.sessionId)
          .eq("request_id", hintRequestId)
          .maybeSingle();
        if (requestError) {
          logWarn("practice_chat_hint_replay_preflight_failed", {
            user: summarizeUser(user.id),
            error: requestError.message,
          });
          return jsonResponse({ error: "practice_hint_not_ready" }, 503);
        }
        const parsed = hintRequestLedgerRowFromDb(requestRow);
        if (
          parsed === undefined ||
          (requestRow !== null &&
            (!isPlainObject(requestRow) ||
              typeof requestRow.is_prefetch !== "boolean"))
        ) {
          return jsonResponse({ error: "practice_hint_not_ready" }, 503);
        }
        preflightState = parsed;
        preflightWasPrefetch = parsed?.isPrefetch === true;
      }

      const preflightDecision = decideHintPrefetchReplay({
        requestPrefetch: requestIsPrefetch,
        row: preflightState,
      });
      if (preflightDecision.kind === "invalid") {
        return jsonResponse({ error: "practice_hint_not_ready" }, 503);
      }
      if (preflightDecision.kind === "opaqueAck") {
        return jsonResponse(hintPrefetchAck());
      }
      if (preflightDecision.kind === "settledReplay") {
        if (preflightWasPrefetch) {
          logHintPrefetchTelemetry({
            outcome: "hit",
            reason: "unknown",
            practiceMode: request.practiceMode,
          });
        }
        return hintResponse(preflightDecision.result);
      }
      if (preflightDecision.kind === "legacyReplacementClaim") {
        const replacement = await claimLegacyHintReplacement();
        if (replacement.kind === "response") return replacement.response;
      } else if (preflightDecision.kind === "legacyPrefetchDiscard") {
        const discarded = await discardPrefetchedHint();
        if (discarded.kind === "response") return discarded.response;
        if (discarded.kind === "legacyReplacement") {
          const replacement = await claimLegacyHintReplacement();
          if (replacement.kind === "response") return replacement.response;
        }
      } else if (preflightDecision.kind === "prefetchedConsume") {
        const gateResponse = mutableHintGateResponse();
        if (gateResponse) return gateResponse;
        // 預先寫好的那份就算每一句都在又問，也照今天的路領走（`servedHint` 會整份給）：
        // 丟掉重寫會跳過「這份是哪一輪寫的」的檢查而多扣一點，重寫逾時還會讓本來拿得到
        // 提示的人拿到 503（主審第 1 輪 P1）。
        if (prefetchEnabled) {
          const settled = await settlePrefetchedHint(preflightDecision.result);
          if (settled.kind === "response") return settled.response;
          const replacement = await claimLegacyHintReplacement();
          if (replacement.kind === "response") return replacement.response;
        } else {
          const discarded = await discardPrefetchedHint();
          if (discarded.kind === "response") return discarded.response;
          if (discarded.kind === "legacyReplacement") {
            const replacement = await claimLegacyHintReplacement();
            if (replacement.kind === "response") return replacement.response;
          }
        }
      } else if (
        preflightDecision.kind === "continueToClaim" &&
        !requestIsPrefetch &&
        !prefetchEnabled &&
        preflightWasPrefetch
      ) {
        const discarded = await discardPrefetchedHint();
        if (discarded.kind === "response") return discarded.response;
        if (discarded.kind === "legacyReplacement") {
          const replacement = await claimLegacyHintReplacement();
          if (replacement.kind === "response") return replacement.response;
        }
      }

      if (hintLegacyReplacementClaimed) {
        if (!hintReplacementQuotaAlreadyPaid) {
          const quotaResponse = hintQuotaGateResponse();
          if (quotaResponse) {
            await releaseHintGeneration({
              supabase,
              userId: user.id,
              sessionId: request.sessionId,
              requestId: hintRequestId,
              generationToken: hintGenerationToken,
              legacyReplacement: true,
            });
            return quotaResponse;
          }
        }
      } else {
        // Exact replay/settlement paths return above. Fresh generation must use
        // the same full-session AI count the client transcript was built from.
        // The RPC repeats this check under the session row lock to close a chat
        // commit racing between this read and the claim.
        if (
          request.expectedAiCount !== undefined &&
          request.expectedAiCount !== ledger.aiCount
        ) {
          if (requestIsPrefetch) {
            logHintPrefetchTelemetry({
              outcome: "failed",
              reason: "gate",
              practiceMode: request.practiceMode,
            });
          }
          logWarn("practice_chat_hint_stale_client_turn", {
            user: summarizeUser(user.id),
            expectedAiCount: request.expectedAiCount,
            serverAiCount: ledger.aiCount,
          });
          return jsonResponse({ error: "practice_hint_stale" }, 409);
        }

        const freshGateResponse = mutableHintGateResponse();
        if (freshGateResponse) return freshGateResponse;
        if (requestIsPrefetch && !prefetchEnabled) {
          logHintPrefetchTelemetry({
            outcome: "failed",
            reason: "disabled",
            practiceMode: request.practiceMode,
          });
          return jsonResponse(
            { error: "practice_hint_prefetch_disabled" },
            503,
          );
        }
        if (request.prefetch === false) {
          logHintPrefetchTelemetry({
            outcome: "miss",
            reason: "unknown",
            practiceMode: request.practiceMode,
          });
        }
      }

      const claimHintParams: Record<string, unknown> = {
        p_user_id: user.id,
        p_session_id: request.sessionId,
        p_max_hints: MAX_HINTS_PER_ROUND,
        p_prefetch: requestIsPrefetch,
        p_generation_token: hintGenerationToken,
      };
      if (hintRequestId) claimHintParams.p_request_id = hintRequestId;
      if (request.expectedAiCount !== undefined) {
        claimHintParams.p_expected_ai_count = request.expectedAiCount;
      }

      let freshHintClaimed = hintLegacyReplacementClaimed;
      for (
        let claimAttempt = 0;
        !freshHintClaimed && claimAttempt < 2;
        claimAttempt++
      ) {
        const { data: claimHintData, error: claimHintError } = await supabase
          .rpc("claim_practice_hint_generation", claimHintParams);
        if (claimHintError) {
          if (requestIsPrefetch) {
            logHintPrefetchTelemetry({
              outcome: "failed",
              reason: claimHintError.message.includes(
                  "PRACTICE_HINT_PREFETCH_PENDING",
                )
                ? "pending"
                : "unknown",
              practiceMode: request.practiceMode,
            });
          }
          const mapped = mapLedgerError(claimHintError.message);
          logWarn("practice_chat_hint_claim_failed", {
            user: summarizeUser(user.id),
            error: claimHintError.message,
          });
          return jsonResponse({ error: mapped.error }, mapped.status);
        }
        const claimHintRow = firstRpcRow(claimHintData);
        if (
          !isPlainObject(claimHintRow) ||
          typeof claimHintRow.replay !== "boolean"
        ) {
          await releaseHintGeneration({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: hintRequestId,
            generationToken: hintGenerationToken,
            legacyReplacement: hintLegacyReplacementClaimed,
          });
          return jsonResponse({ error: "practice_hint_not_ready" }, 503);
        }
        if (claimHintRow.replay === false) {
          freshHintClaimed = true;
          break;
        }
        if (
          !isPlainObject(claimHintRow.stored_result) ||
          typeof claimHintRow.stored_charged !== "boolean"
        ) {
          await releaseHintGeneration({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: hintRequestId,
            generationToken: hintGenerationToken,
            legacyReplacement: hintLegacyReplacementClaimed,
          });
          return jsonResponse({ error: "practice_hint_not_ready" }, 503);
        }
        if (requestIsPrefetch) return jsonResponse(hintPrefetchAck());
        if (claimHintRow.stored_charged) {
          if (!isExplicitModelHintResult(claimHintRow.stored_result)) {
            const replacement = await claimLegacyHintReplacement();
            if (replacement.kind === "response") {
              return replacement.response;
            }
            freshHintClaimed = true;
            break;
          }
          return hintResponse(claimHintRow.stored_result);
        }
        if (
          prefetchEnabled &&
          isExplicitModelHintResult(claimHintRow.stored_result)
        ) {
          const settled = await settlePrefetchedHint(
            claimHintRow.stored_result,
          );
          if (settled.kind === "response") return settled.response;
          const replacement = await claimLegacyHintReplacement();
          if (replacement.kind === "response") return replacement.response;
          freshHintClaimed = true;
          break;
        }
        const discarded = await discardPrefetchedHint();
        if (discarded.kind === "response") return discarded.response;
        if (discarded.kind === "legacyReplacement") {
          const replacement = await claimLegacyHintReplacement();
          if (replacement.kind === "response") return replacement.response;
          freshHintClaimed = true;
          break;
        }
      }
      if (!freshHintClaimed) {
        return jsonResponse({ error: "practice_hint_not_ready" }, 503);
      }

      // 生活圈私訊引用（PR-9b）：確定要產生新的提示才查（上面重播已存結果的都已經
      // 回傳了），跟限流檢查同時跑；組提示前才等它（最多 1.5 秒）。
      const hintQuotedMomentLookup = startCoachQuotedMomentLookup({
        request,
        getEnv: deps.getEnv,
        supabase,
        userId: user.id,
        now: requestNow,
        threadProfileMismatch,
      });

      if (requestIsPrefetch) {
        logHintPrefetchTelemetry({
          outcome: "fired",
          reason: "unknown",
          practiceMode: request.practiceMode,
        });
      }

      // Fresh claims alone consume the model-rate budget. Claim-level replay
      // returns above without touching rate limits.
      const hintRateVerdict = await enforceModelRateLimit({
        supabase,
        userId: user.id,
        scope: "practice_hint",
        isTestAccount: accountIsTest,
      });
      if (hintRateVerdict.kind === "limited") {
        await releaseHintGeneration({
          supabase,
          userId: user.id,
          sessionId: request.sessionId,
          requestId: hintRequestId,
          generationToken: hintGenerationToken,
          legacyReplacement: hintLegacyReplacementClaimed,
        });
        if (requestIsPrefetch) {
          logHintPrefetchTelemetry({
            outcome: "failed",
            reason: "rate_limit",
            practiceMode: request.practiceMode,
          });
        }
        logWarn("model_rate_limited", {
          user: summarizeUser(user.id),
          scope: "practice_hint",
          reason: hintRateVerdict.reason,
        });
        return jsonResponse(hintRateVerdict.payload, 429);
      }
      if (hintRateVerdict.kind === "failOpen") {
        logError("model_rate_limit_check_failed", {
          user: summarizeUser(user.id),
          scope: "practice_hint",
          error: hintRateVerdict.errorMessage,
        });
      }

      const hintTemperatureScore = ledger.temperatureScore ??
        difficultyStartTemperature;
      const hintFamiliarityScore = ledger.familiarityScore ?? 0;
      const hintPartnerMood = partnerStateFromLedger(ledger)?.mood ??
        relationshipThreadState?.partnerState?.mood ?? null;
      const hintHeatOptions = {
        ...(heatScoringOn ? { heatScoring: true, sessionTurns } : {}),
        ...(heatFeelingOn ? { ignoreFrameKeywords: true } : {}),
      };
      let hintResult: ReturnType<typeof parseHintResult> | null = null;
      const hintProvider = "anthropic";
      let hintModel = CLAUDE_SONNET_MODEL;
      let hintFailoverUsed = false;
      // 兩發都被 gate 打回後靠結構 degrade pass 端出的結果；telemetry 要能跟
      // 「一次過」分開。
      let hintDegradeUsed = false;
      // 守門嚴重度分級（2026-08-07）：偏好門不否決、違規碼記 finding。只保留
      // 最終被端出那一發的 codes——失敗發的候選連卡帶碼一起丟棄，敗因已在
      // attemptFailures.code 有跡。
      let hintQualityFindingCodes: string[] = [];
      // validate 與 degrade pass 共用同一條解析路徑（含 server-authored
      // decision），兩邊各寫一份必然漂移。宣告在 try 外才進得了 catch；還沒
      // 建好就失敗（例如 claude_unavailable）時為 null＝不搶救。
      let hintParseCandidate:
        | ((
          raw: string,
          override?: { finalDegradePass?: boolean },
          noneLeft?: HintNoneLeft,
        ) => ReturnType<typeof parseHintResult>)
        | null = null;
      const hintGenerationStartedAt = performance.now();
      let hintAttemptCount = 0;
      let hintPromptChars = 0;
      let hintLastFailureClass: PracticeGenerationFailureClass | null = null;
      const hintAttemptDurationsMs: number[] = [];
      const hintFailureClasses: PracticeGenerationFailureClass[] = [];
      const hintFailureCodes: string[] = [];
      const recordHintAttemptFailure = (failure: SingleShotAttemptFailure) => {
        const failureError = new Error(failure.code);
        const failureClass = classifyPracticeGenerationFailure(failureError);
        hintLastFailureClass = failureClass;
        hintAttemptDurationsMs.push(failure.durationMs);
        hintAttemptCount = hintAttemptDurationsMs.length;
        hintFailureClasses.push(failureClass);
        appendPracticeFailureCodes(hintFailureCodes, failureError);
        logWarn("practice_chat_generation_attempt", {
          user: summarizeUser(user.id),
          provider: "anthropic",
          model: failure.model,
          ...buildPracticeGenerationTelemetry({
            mode: "hint",
            practiceMode: request.practiceMode,
            attempt: hintAttemptDurationsMs.length,
            attemptDurationMs: failure.durationMs,
            failureClass,
            fallbackUsed: false,
            totalDurationMs: null,
            promptChars: hintPromptChars,
          }),
        });
      };
      // Phase 4.1：教練要不要點出「你還沒回答她／連續丟詞」。旗標 off 時整個
      // 不算（純函式無副作用，但 off 路徑連 telemetry key 都不該多一個）。
      // hint 是 assisted 專用，thread state 讀不到時退回純結構近似（state=null）。
      // 門檻與 chat 路徑同源（難度／isGame／角色的 agency profile）。
      const hintAgencyCoaching = agencyMode === "off"
        ? null
        : hintAgencyCoachingFor(
          request.turns,
          relationshipThreadState?.agencyState ?? null,
          {
            difficulty: request.profile.difficulty,
            isGame: request.practiceMode === "game",
            profileId: request.profile.girl.profileId,
          },
        );
      // 這一發的 prompt 放了引用的貼文：失敗時被打回的候選不存原文（#168 主審第 1 輪
      // P2）。宣告在 try 外，catch 才看得到。
      let hintQuotedPostInjected = false;
      /** PRACTICE_SELF_CONSISTENCY（規格第 5 項）：這一發的提示點名了幾組她搞混的原句。 */
      let hintSelfMixupQuotes = 0;
      try {
        // 放在 try 裡：萬一出錯也走下面同一條釋放 latch 的路（查詢本身不丟例外）。
        const hintQuotedMoment = hintQuotedMomentLookup === null
          ? null
          : await settleCoachQuotedMoment(hintQuotedMomentLookup, {
            userId: user.id,
            mode: "hint",
            fresh: request.quotedMomentFresh === true,
            spareWaitMs: spareWaitBeforeSingleShotMs({
              deadlineAtMs: hintAbsoluteDeadlineAtMs,
              nowMs: monotonicNow(),
              perCallTimeoutMs: HINT_SINGLE_SHOT_TIMEOUT_MS,
              attempts: HINT_SINGLE_SHOT_MODELS.length,
            }),
          });
        const hintQuotedPost = hintQuotedMoment === null
          ? null
          : hintQuotedPostPrompt(hintQuotedMoment, {
            fresh: request.quotedMomentFresh === true,
            game: request.practiceMode === "game",
            // 跟 buildHintMessages 的 allowNoPasteableReply 同一個來源：system prompt
            // 有那條出口時，fresh 任務才叫模型照那條出口走（主審第 1 輪 P2）。
            allowNoPasteable: request.acceptsNoPasteableHint === true,
          });
        hintQuotedPostInjected = hintQuotedPost !== null;
        const hintPromptStyle = heatFeelingOn && heatThreadExists
          ? storedHeatStyleState(heatThreadFacts)
          : null;
        // PRACTICE_SELF_CONSISTENCY（規格第 5 項）：她最近兩則把自己說過的話當成他講的，就把
        // 她的原句點名給教練（跟拆解卡同一份原句）。這一列是別位角色的那一輪不看：逐字稿裡
        // 她的話可能是別位角色說的。沒有就是空字串，指令逐位元組不變。
        const hintSelfMixups = selfConsistencyOn && !threadProfileMismatch
          ? selfMixupsInTranscript(request.turns, SELF_MIXUP_HINT_GROUPS)
          : [];
        const hintSelfMixupNote = selfMixupHintNote(hintSelfMixups);
        hintSelfMixupQuotes = hintSelfMixupNote ? hintSelfMixups.length : 0;
        const baseHintMessages = buildHintMessages({
          allowNoPasteableReply: request.acceptsNoPasteableHint === true,
          // 最後一顆球要順手鋪場景（Eric 2026-08-11）：回合下限最高只到 P4，
          // 第 5 發常常停在純升溫，但這場之後就沒有提示了。
          hintsRemaining: Math.max(
            0,
            MAX_HINTS_PER_ROUND - (ledger.hintCount ?? 0),
          ),
          turns: request.turns,
          profile: request.profile,
          practiceMode: request.practiceMode,
          temperatureScore: hintTemperatureScore,
          familiarityScore: hintFamiliarityScore,
          partnerMood: hintPartnerMood,
          sceneContext,
          acquaintanceOrigin,
          memorySummary: promptMemorySummary,
          timeContext: nowContext,
          gameState: ledgerGameState,
          replyStyle: replyStyleProfile,
          // Phase 4.1：只有旗標 `on` 才進 prompt。shadow 仍會算（下面的
          // telemetry），但 prompt 逐字與 off 相同——shadow 的契約。
          agencyCoaching: agencyMode === "on" ? hintAgencyCoaching : null,
          // PRACTICE_SELF_CONSISTENCY：她在哪裡工作，跟聊天同一句。
          ...(selfConsistencyOn ? { selfConsistency: true } : {}),
          ...(hintSelfMixupNote ? { selfMixupNote: hintSelfMixupNote } : {}),
          ...hintHeatOptions,
          // PR 8：只改這一份指令——換成跟她、判斷器同一套說法（`probeGuide`），以及她現在
          // 願意到哪、談不談邀約（`heatState`，只讀這位角色自己的存檔；換了角色、沒有那一列
          // ＝沒有）。模型回來以後的解析、守門、補救、存檔、落帳都不看這兩格，跟關著時同一段
          // 程式（PR 8 主審兩輪後收斂成只改指令）。
          ...(heatFeelingOn
            ? {
              probeGuide: true,
              heatState: {
                stage: hintPromptStyle?.stage ?? null,
                repairing: hintPromptStyle?.repairing === true,
                inviteHold: inviteHoldOf(),
              },
            }
            : {}),
          // PR-9b：查到引用才帶；沒有時三個都不放（連 key 都不放），prompt 逐位元組不變。
          // 不是 fresh 時 task 與 replyOverride 是 null，不多任務、也不多那則 system。
          ...(hintQuotedPost !== null
            ? {
              quotedPostEvidence: hintQuotedPost.evidence,
              quotedPostTask: hintQuotedPost.task,
              quotedPostReplyOverride: hintQuotedPost.replyOverride,
            }
            : {}),
        });
        // #168 主審第 2 輪必修 2：多了「這一輪例外」那則 system 時，前面那則（＝一般提示的
        // 整段 system）照舊掛快取、跟一般提示共用；沒有時是 undefined，下面連 key 都不放。
        const hintCachePrefix = hintSystemCachePrefix(baseHintMessages);
        const hintFactualEvidence = hintTrustedFactualEvidence({
          profile: request.profile,
          practiceMode: request.practiceMode,
          sceneContext,
          acquaintanceOrigin,
          memorySummary: promptMemorySummary,
          ...(selfConsistencyOn ? { selfConsistency: true } : {}),
          // PR-9b：引用的那則是她自己發的，建議句提到它不算捏造。
          ...(hintQuotedMoment !== null
            ? { quotedPostBody: hintQuotedMoment.body }
            : {}),
        });
        // 第二刀 B6（2026-08-24）：兩顆球的尺度類熱度門，與 prompt 同源用
        // FSM snapshot 算，L3（天花板）才開；非 game 模式恆低熱。
        const hintSpicyAllowed = request.practiceMode === "game" &&
          evaluateGameFsm({
              turns: request.turns,
              temperatureScore: hintTemperatureScore,
              familiarityScore: hintFamiliarityScore,
              partnerMood: hintPartnerMood,
              ...gameFsmOptions,
            }).spicyLevel === "L3";
        const generatedHintParseOptions = {
          mode: request.practiceMode,
          turns: request.turns,
          sharedFactualEvidence: hintFactualEvidence.shared,
          partnerFactualEvidence: hintFactualEvidence.partner,
          trustedFactClaims: hintFactualEvidence.claims,
          enforceGeneratedQuality: true,
          spicyAllowed: hintSpicyAllowed,
          // client 能力宣告；缺席＝舊 build，維持舊契約（server 也不會教模型
          // 輸出那個形狀，見 buildHintMessages）。
          allowNoPasteableReply: request.acceptsNoPasteableHint === true,
          // PR-9b：引用的貼文也算字面 grounding 的證據（引用列還掛著時逐字稿裡還沒有
          // 他回貼文的那句）。不是 fresh 時也帶：貼文是真的證據，只影響偏好門的 finding
          // （9b 預審問過，決定保留）。那段的兩個標籤也只在這時交給守門（同 #166 主審 P2）。
          ...(hintQuotedMoment !== null
            ? { groundingEvidenceTexts: [hintQuotedMoment.body] }
            : {}),
          // PR 7：回應開著（新手與 Game）時，換進來的兩個英文標籤與「你對他好奇的時候」
          // 那個標題也交給提示的守門；關著時這兩格跟基準一樣（只有引用貼文時才帶那組標籤）。
          ...(hintQuotedMoment !== null || heatFeelingOn
            ? {
              extraVisibleLabels: [
                ...(hintQuotedMoment !== null
                  ? CIRCLE_DM_QUOTE_VISIBLE_LABELS
                  : []),
                ...(heatFeelingOn ? HEAT_RESPONSE_VISIBLE_LABELS : []),
              ],
            }
            : {}),
          ...(heatFeelingOn
            ? { extraChineseLabels: PROBE_GUIDE_HIDDEN_HEADINGS }
            : {}),
        } as const;
        hintParseCandidate = (raw, override, noneLeft = "fail") => {
          const findingCodes: string[] = [];
          const written = parseHintResult(raw, {
            ...generatedHintParseOptions,
            onQualityFinding: (code) => findingCodes.push(code),
            ...override,
          });
          // 她剛說不想講的事，提示不教他又問：前兩次有一張在問就打回重寫，最後補救時留下
          // 能用的那一張；`today`＝兩份的每一句都在問，照今天整份給。
          const parsed = !hintCheckOn || noneLeft === "today"
            ? written
            : hintWithoutInvites(written, {
              turns: request.turns,
              keep: override?.finalDegradePass === true ? "one" : "all",
            });
          const result = {
            ...parsed,
            replies: parsed.replies.map((reply) => ({
              ...reply,
              decision: buildHintDecision({
                turns: request.turns,
                profile: request.profile,
                practiceMode: request.practiceMode,
                temperatureScore: hintTemperatureScore,
                familiarityScore: hintFamiliarityScore,
                partnerMood: hintPartnerMood,
                gameState: ledgerGameState,
                ...hintHeatOptions,
                replyType: reply.type,
                replyText: reply.text,
                rationale: SERVER_HINT_DECISION_RATIONALE,
                // 這個 builder 跑在 parseHintResult 之後，parse 的旗標管不到
                // 它——degrade pass 要一起讓路，否則邀約階梯會自己造出 503。
                finalDegradePass: override?.finalDegradePass === true,
              }),
            })) as typeof parsed.replies,
          };
          // 走到這裡＝整條解析（含 decision）都成功，這一發就是要端出去的
          // 那一發；失敗發在上面 throw 掉，findings 隨候選一起丟棄。
          hintQualityFindingCodes = findingCodes;
          return result;
        };
        hintPromptChars = countPromptChars(baseHintMessages);
        if (!claudeApiKey || !deps.callClaude) {
          throw new Error("claude_unavailable");
        }
        const outcome = await runSingleShot<ReturnType<typeof parseHintResult>>(
          {
            callClaude: deps.callClaude,
            apiKey: claudeApiKey,
            messages: baseHintMessages,
            forcedTool: {
              name: "emit_hint",
              description:
                "輸出練習室提示：warmUp/steady 兩句可直接貼上的回覆與 coaching 教練講評。",
              inputSchema: HINT_TOOL_SCHEMA as Record<string, unknown>,
            },
            maxTokens: HINT_MAX_TOKENS,
            temperature: HINT_TEMPERATURE,
            perCallTimeoutMs: HINT_SINGLE_SHOT_TIMEOUT_MS,
            deadlineAtMs: hintAbsoluteDeadlineAtMs,
            now: monotonicNow,
            models: HINT_SINGLE_SHOT_MODELS,
            // Phase 5 WP2（Codex R1 P1）：提示的 Anthropic 花費也要進當日累計。
            // 提示**不受降級影響**（沒有 DeepSeek 退路），只是把錢記進去。
            // 旗標未設時整個 `onUsage` key 不存在 → `single_shot` 也不會把它
            // 傳給 `callClaude`，這條路徑逐位元組與接線前相同。
            ...(costFuseBudgetUsd !== null
              ? { onUsage: addAnthropicSpend }
              : {}),
            ...(hintCachePrefix !== undefined
              ? { systemCachePrefix: hintCachePrefix }
              : {}),
            // 機械守門全套照舊：parseHintResult（結構/長度/守門詞表/接地/事實
            // ledger/白話 repair）＋server-authored decision 可建構性。丟錯＝該發
            // 判敗立即進補發，絕不 repair 復活、絕不保留候選原文。
            validate: (raw) => hintParseCandidate!(raw),
          },
        );
        for (const failure of outcome.attemptFailures) {
          recordHintAttemptFailure(failure);
        }
        hintResult = outcome.result;
        hintModel = outcome.model;
        hintFailoverUsed = outcome.attemptFailures.length > 0;
        hintAttemptCount = outcome.attemptFailures.length + 1;
        hintLastFailureClass = null;
        hintAttemptDurationsMs.push(outcome.durationMs);
        logInfo("practice_chat_generation_attempt", {
          user: summarizeUser(user.id),
          provider: hintProvider,
          model: hintModel,
          ...buildPracticeGenerationTelemetry({
            mode: "hint",
            practiceMode: request.practiceMode,
            attempt: hintAttemptCount,
            attemptDurationMs: outcome.durationMs,
            failureClass: null,
            fallbackUsed: false,
            totalDurationMs: null,
            promptChars: hintPromptChars,
          }),
        });
      } catch (e) {
        if (e instanceof SingleShotExhaustedError) {
          for (const failure of e.attemptFailures) {
            recordHintAttemptFailure(failure);
          }
        }
        const hintRejectedCandidates = e instanceof SingleShotExhaustedError
          ? e.attemptFailures.filter((failure) =>
            typeof failure.raw === "string"
          )
          : [];
        // 結構 degrade pass：兩發都沒過 gate 時，只救白名單敗因（形狀壞掉／
        // server 契約卡住）的候選端出，而不是讓使用者拿到 503（Eric
        // 2026-08-05：正常一定要有輸出）。偏好門已不殺卡，會走到這裡的偏好
        // 違規早已是 finding。走 hintParseCandidate 同一條路徑以保留
        // server-authored decision。必須排在 releaseHintGeneration 之前。
        const degradeHint = (noneLeft: HintNoneLeft) =>
          e instanceof SingleShotExhaustedError && hintParseCandidate
            ? degradeStructuralHintCandidate({
              failures: e.attemptFailures,
              parse: (raw) =>
                hintParseCandidate!(
                  raw,
                  { finalDegradePass: true },
                  noneLeft,
                ),
            })
            : null;
        // 兩次寫的每一句都在又問她不想講的事：照今天的提示整份端出，不回可重試的錯誤
        // （再按結果一樣）。開關關著時不會走第二次。
        const degradedHint = degradeHint("fail") ??
          (hintCheckOn ? degradeHint("today") : null);
        if (degradedHint) {
          hintResult = degradedHint.result;
          hintModel = degradedHint.model;
          hintDegradeUsed = true;
          hintFailoverUsed = true;
          hintAttemptCount = Math.max(1, hintAttemptCount);
          hintLastFailureClass = null;
          hintQualityFindingCodes.push("hint_structural_degrade_served");
          logInfo("practice_chat_generation_degraded", {
            user: summarizeUser(user.id),
            mode: "hint",
            practiceMode: request.practiceMode,
            model: hintModel,
            failureCodes: hintFailureCodes,
          });
        } else {
          const failureClass = hintLastFailureClass ??
            classifyPracticeGenerationFailure(e);
          logWarn("practice_chat_generation_failed", {
            user: summarizeUser(user.id),
            mode: "hint",
            personaId: request.profile.personaId,
            difficulty: request.profile.difficulty,
            failureClass,
          });
          await releaseHintGeneration({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: hintRequestId,
            generationToken: hintGenerationToken,
            legacyReplacement: hintLegacyReplacementClaimed,
          });
          const failureDurationMs = elapsedMilliseconds(
            hintGenerationStartedAt,
          );
          scheduleGenerationTelemetry(deps, {
            supabase,
            userId: user.id,
            mode: "hint",
            practiceMode: request.practiceMode,
            attempt: Math.max(1, hintAttemptCount),
            totalDurationMs: failureDurationMs,
            promptChars: hintPromptChars,
            fallbackUsed: false,
            failoverUsed: hintFailoverUsed,
            failureClass,
            attemptDurationsMs: hintAttemptDurationsMs,
            failureClasses: hintFailureClasses,
            failureCodes: hintFailureCodes,
            model: hintModel,
            pipeline: "single_shot_v2",
            rejectedCandidates: hintRejectedCandidates,
            ...(hintQuotedPostInjected
              ? { rejectedRawOmitted: "quoted_moment" as const }
              : {}),
          });
          if (requestIsPrefetch) {
            logHintPrefetchTelemetry({
              outcome: "failed",
              reason: prefetchFailureReason(hintLastFailureClass),
              practiceMode: request.practiceMode,
            });
            return jsonResponse(
              { error: "practice_hint_prefetch_failed", retryable: true },
              503,
            );
          }
          return jsonResponse(
            {
              error: "practice_hint_generation_retryable",
              retryable: true,
              // 2026-08-06 W3：讓 client 講真話。傳輸類重按會好，內容類重按多半
              // 拿到同一個結果——引導無效重試等於騙使用者多等一輪。舊 client
              // 沒讀這個鍵，維持原本的通用文案。
              failureReason: practiceGenerationRetryAdvice(
                hintFailureClasses.length > 0
                  ? hintFailureClasses
                  : [failureClass],
              ),
            },
            503,
          );
        }
      } finally {
        // Phase 5 WP2（Codex R1 P1）：本請求付掉的 Anthropic 錢累加進今日。
        // `finally` 才蓋得到 503 那條 return（那一輪一樣付了錢）。
        if (costFuseBudgetUsd !== null) await flushAnthropicSpend();
      }

      const hintTotalDurationMs = elapsedMilliseconds(
        hintGenerationStartedAt,
      );
      logInfo("practice_chat_generation_outcome", {
        user: summarizeUser(user.id),
        provider: hintProvider,
        model: hintModel,
        ...buildPracticeGenerationTelemetry({
          mode: "hint",
          practiceMode: request.practiceMode,
          attempt: hintAttemptCount,
          attemptDurationMs: null,
          failureClass: null,
          fallbackUsed: false,
          failoverUsed: hintFailoverUsed,
          // 共用欄位名跟著 debrief 的 salvage 走；hint 側語意＝degrade pass。
          salvageUsed: hintDegradeUsed,
          totalDurationMs: hintTotalDurationMs,
          promptChars: hintPromptChars,
        }),
        // Phase 4.1：只有 enum 與小整數。旗標 off 時整個 key 不存在（與 chat
        // 路徑的 `conversationAgency` 同一個慣例，所以 flag-off golden 不變）。
        ...(hintAgencyCoaching === null ? {} : {
          conversationAgency: {
            applied: agencyMode === "on",
            coachingKind: hintAgencyCoaching.kind,
            unresolvedCount: hintAgencyCoaching.unresolvedCount,
          },
        }),
      });
      if (hintQualityFindingCodes.length > 0) {
        // 守門嚴重度分級：偏好門違規不否決，這裡是它們唯一的觀測出口。
        // finding 率長期偏高＝回頭修 prompt 或門本身，絕不加回否決權。
        logInfo("practice_chat_hint_quality_finding", {
          user: summarizeUser(user.id),
          practiceMode: request.practiceMode,
          model: hintModel,
          prefetch: requestIsPrefetch,
          // 同碼去重（Grok 首審 P2）：一發三欄都踩同一道門只算一「類」，
          // 否則 finding 率分母膨脹。
          codes: [...new Set(hintQualityFindingCodes)],
        });
      }
      const recordPolicy = hintRecordPolicy({
        isPrefetch: requestIsPrefetch,
        isTestAccount: accountIsTest,
        quotaAlreadyPaid: hintReplacementQuotaAlreadyPaid,
      });
      const predictedDeducted = recordPolicy.chargeQuota
        ? PRACTICE_QUOTA_COST
        : 0;
      // heat-response-v1（PR 8 重做）：這一次請求送出去的只有一句方向時，這一顆照算、聊天額度
      // 不扣。只改下面那一格 `p_charge_quota`；寫進存檔的那一份（`p_result`，含裡面記的
      // `costDeducted` 與剩餘額度）照基準的算法，跟關著逐位元組相同。預先寫的那一發不問。
      const hintChargeQuota = recordPolicy.chargeQuota &&
        !onlyGuidanceServed(hintResult as unknown as Record<string, unknown>);
      // 現寫：模型已經寫完、正要落帳扣點。App 一定拒收的那一份不落帳，放掉寫入權（跟落帳失敗
      // 同一條路），回既有的 503。
      const unreadableFresh = unreadableChargeResponse(
        hintResult as unknown as Record<string, unknown>,
        hintChargeQuota,
      );
      if (unreadableFresh) {
        await releaseHintGeneration({
          supabase,
          userId: user.id,
          sessionId: request.sessionId,
          requestId: hintRequestId,
          generationToken: hintGenerationToken,
          legacyReplacement: hintLegacyReplacementClaimed,
        });
        return unreadableFresh;
      }
      const generatedAt = (deps.now?.() ?? new Date()).toISOString();
      const generatedHintSnapshot = hintRequestId
        ? {
          ...hintResult,
          costDeducted: predictedDeducted,
          ...(requestIsPrefetch
            ? { hintUsedCount: ledger.hintCount ?? 0 }
            : {}),
          generationSource: "model",
          fallbackUsed: false,
          qualitySchemaVersion: HINT_QUALITY_SCHEMA_VERSION,
          hintReviewSchemaVersion: HINT_REVIEW_SCHEMA_VERSION,
          failoverUsed: hintFailoverUsed,
          provider: hintProvider,
          model: hintModel,
          generatedAt,
          ...remainingFrom(sub, limits, predictedDeducted),
        }
        : null;
      const recordHintParams: Record<string, unknown> =
        hintLegacyReplacementClaimed
          ? {
            p_user_id: user.id,
            p_session_id: request.sessionId,
            p_request_id: hintRequestId,
            p_generation_token: hintGenerationToken,
            p_result: generatedHintSnapshot,
            p_charge_quota: hintChargeQuota,
            p_monthly_limit: limits.monthly,
            p_daily_limit: limits.daily,
            p_max_hints: MAX_HINTS_PER_ROUND,
          }
          : {
            p_user_id: user.id,
            p_session_id: request.sessionId,
            p_charge_quota: hintChargeQuota,
            p_max_hints: MAX_HINTS_PER_ROUND,
            p_charged: recordPolicy.charged,
            p_monthly_limit: limits.monthly,
            p_daily_limit: limits.daily,
            p_max_replies: MAX_AI_REPLIES,
            p_generation_token: hintGenerationToken,
            ...(hintRequestId
              ? {
                p_request_id: hintRequestId,
                p_result: generatedHintSnapshot,
              }
              : {}),
          };
      const { data: recordData, error: recordError } = await supabase.rpc(
        hintLegacyReplacementClaimed
          ? "record_legacy_practice_hint_replacement"
          : "record_practice_hint",
        recordHintParams,
      );
      if (recordError) {
        logWarn("practice_chat_hint_record_failed", {
          user: summarizeUser(user.id),
          error: recordError.message,
        });
        await releaseHintGeneration({
          supabase,
          userId: user.id,
          sessionId: request.sessionId,
          requestId: hintRequestId,
          generationToken: hintGenerationToken,
          legacyReplacement: hintLegacyReplacementClaimed,
        });
        if (requestIsPrefetch) {
          logHintPrefetchTelemetry({
            outcome: "failed",
            reason: classifyQuotaRpcError(recordError.message) === null
              ? "unknown"
              : "quota",
            practiceMode: request.practiceMode,
          });
        }
        const quotaResponse = await quotaResponseForRpcError(
          recordError.message,
        );
        if (quotaResponse) return quotaResponse;
        const mapped = mapLedgerError(recordError.message);
        return jsonResponse({ error: mapped.error }, mapped.status);
      }
      const recordRow = firstRpcRow(recordData);
      if (
        !isPlainObject(recordRow) ||
        typeof recordRow.did_charge !== "boolean" ||
        typeof recordRow.new_hint_count !== "number" ||
        !Number.isInteger(recordRow.new_hint_count) ||
        recordRow.new_hint_count < 0 ||
        (hintRequestId !== undefined &&
          (!isPlainObject(recordRow.stored_result) ||
            recordRow.stored_charged !== recordPolicy.charged))
      ) {
        await releaseHintGeneration({
          supabase,
          userId: user.id,
          sessionId: request.sessionId,
          requestId: hintRequestId,
          generationToken: hintGenerationToken,
          legacyReplacement: hintLegacyReplacementClaimed,
        });
        if (requestIsPrefetch) {
          logHintPrefetchTelemetry({
            outcome: "failed",
            reason: "unknown",
            practiceMode: request.practiceMode,
          });
        }
        return jsonResponse({ error: "practice_hint_not_ready" }, 503);
      }
      const didCharge = recordRow.did_charge;
      const deducted = didCharge ? PRACTICE_QUOTA_COST : 0;
      const hintUsedCount = recordRow.new_hint_count;

      // 權威扣費／replay 快照先完成；觀測 side-channel 不得增加回應延遲。
      scheduleGenerationTelemetry(deps, {
        supabase,
        userId: user.id,
        mode: "hint",
        practiceMode: request.practiceMode,
        attempt: hintAttemptCount,
        totalDurationMs: hintTotalDurationMs,
        promptChars: hintPromptChars,
        fallbackUsed: false,
        failoverUsed: hintFailoverUsed,
        salvageUsed: hintDegradeUsed,
        failureClass: null,
        attemptDurationsMs: hintAttemptDurationsMs,
        failureClasses: hintFailureClasses,
        failureCodes: hintFailureCodes,
        model: hintModel,
        pipeline: "single_shot_v2",
      });

      logInfo("practice_chat_succeeded", {
        user: summarizeUser(user.id),
        mode: "hint",
        personaId: request.profile.personaId,
        difficulty: request.profile.difficulty,
        costDeducted: deducted,
        // 規格第 5 項：提示點名了她搞混的原句才有這個 key（只記數量）。
        ...(hintSelfMixupQuotes > 0
          ? { selfMixupQuotes: hintSelfMixupQuotes }
          : {}),
      });
      if (requestIsPrefetch) {
        return jsonResponse(hintPrefetchAck());
      }
      if (hintRequestId && isPlainObject(recordRow.stored_result)) {
        return hintResponse(
          recordRow.stored_result,
          recordRow.did_charge ? PRACTICE_QUOTA_COST : 0,
        );
      }
      return hintResponse({
        ...hintResult,
        hintUsedCount,
        generationSource: "model",
        fallbackUsed: false,
        qualitySchemaVersion: HINT_QUALITY_SCHEMA_VERSION,
        failoverUsed: hintFailoverUsed,
        provider: hintProvider,
        model: hintModel,
        generatedAt,
      }, deducted);
    }

    if (
      request.mode === "chat" &&
      ledger.exists && lockedPracticeMode !== null &&
      lockedPracticeMode !== request.practiceMode
    ) {
      logWarn("practice_chat_mode_locked", {
        user: summarizeUser(user.id),
        sessionId: request.sessionId,
      });
      return jsonResponse({ error: "practice_mode_locked" }, 409);
    }

    const debriefRequestLedger = request.mode === "debrief" && ledgerRow != null
      ? parseDebriefRequestLedger(ledgerRow.debrief_request_ledger)
      : new Map<string, DebriefRequestLedgerEntry>();
    if (debriefRequestLedger === null) {
      logError("practice_chat_debrief_ledger_invalid", {
        user: summarizeUser(user.id),
        sessionId: request.sessionId,
      });
      return jsonResponse({ error: "practice_debrief_not_ready" }, 503);
    }
    const exactDebriefRequest = request.mode === "debrief" && request.requestId
      ? debriefRequestLedger.get(request.requestId)
      : undefined;
    const retryingClaimedDebrief = exactDebriefRequest !== undefined;
    if (retryingClaimedDebrief) {
      // Exact request-ledger replay/latch checks precede mutable Game unlock
      // and cap gates. This remains true after another logical ID becomes the
      // session's last slot (A -> B -> A).
      if (exactDebriefRequest.result !== null) {
        if (isCurrentGeneratedDebriefEnvelope(exactDebriefRequest.result)) {
          logInfo("practice_chat_debrief_replayed", {
            user: summarizeUser(user.id),
            sessionId: request.sessionId,
            source: "preflight",
          });
          return jsonResponse(
            responsePayloadWithCurrentUsage(
              debriefServed(exactDebriefRequest.result),
            ),
          );
        }
        const invalidated = await invalidateLegacyPracticeAiSnapshot({
          supabase,
          userId: user.id,
          sessionId: request.sessionId,
          requestId: request.requestId,
          kind: "debrief",
        });
        if (!invalidated) {
          return jsonResponse(
            { error: "practice_debrief_generation_retryable", retryable: true },
            503,
          );
        }
        logInfo("practice_chat_legacy_snapshot_invalidated", {
          user: summarizeUser(user.id),
          kind: "debrief",
        });
      }
      if (
        isFreshDebriefGeneration(
          exactDebriefRequest.startedAt,
          deps.now?.() ?? new Date(),
        )
      ) {
        logInfo("practice_chat_debrief_in_flight", {
          user: summarizeUser(user.id),
          sessionId: request.sessionId,
          source: "preflight",
        });
        return jsonResponse({ error: "practice_debrief_in_flight" }, 425);
      }
    }

    // Exact completed replay wins above. Otherwise the session-wide fresh
    // owner blocks every logical ID, including one with an older released row.
    if (
      request.mode === "debrief" &&
      ledgerRow?.last_debrief_result == null &&
      isFreshDebriefGeneration(
        ledgerRow?.last_debrief_started_at,
        deps.now?.() ?? new Date(),
      )
    ) {
      logInfo("practice_chat_debrief_in_flight", {
        user: summarizeUser(user.id),
        sessionId: request.sessionId,
        source: "global_preflight",
      });
      return jsonResponse({ error: "practice_debrief_in_flight" }, 425);
    }

    if (request.mode === "debrief") {
      const gate = decideDebriefGate({ ledger });
      if (
        !gate.allowed &&
        !(gate.reason === "practice_debrief_limit" && retryingClaimedDebrief)
      ) {
        logWarn("practice_chat_debrief_rejected", {
          user: summarizeUser(user.id),
          reason: gate.reason,
        });
        return jsonResponse({ error: gate.reason }, 403);
      }

      const debriefAssistedMode = isAssistedPracticeMode(
        ledger.practiceMode ?? "standard",
      );
      let ledgerAppliedHintTurns = debriefAssistedMode
        ? request.appliedHintTurns
        : undefined;
      if (debriefAssistedMode) {
        try {
          await assertPracticeLearningReady({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
          });
        } catch (e) {
          const mapped = mapLedgerError(getErrorMessage(e));
          logWarn("practice_chat_learning_not_ready", {
            user: summarizeUser(user.id),
            error: getErrorMessage(e),
          });
          return jsonResponse({ error: mapped.error }, mapped.status);
        }
        try {
          ledgerAppliedHintTurns = await hydrateAppliedHintDecisions({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            turns: ledgerAppliedHintTurns,
          });
        } catch {
          logWarn("practice_chat_hint_lineage_resolution_failed", {
            user: summarizeUser(user.id),
            sessionId: request.sessionId,
            failureClass: "schema_invalid",
          });
          return jsonResponse({ error: "practice_debrief_not_ready" }, 503);
        }
      }

      const debriefGenerationToken = request.requestId
        ? deps.randomUUID?.() ?? crypto.randomUUID()
        : undefined;
      const claimDebriefParams: Record<string, unknown> = {
        p_user_id: user.id,
        p_session_id: request.sessionId,
        p_max_debriefs: MAX_DEBRIEFS,
      };
      if (request.requestId) {
        claimDebriefParams.p_request_id = request.requestId;
        claimDebriefParams.p_generation_token = debriefGenerationToken;
      }
      let debriefClaimed = false;
      for (let claimAttempt = 0; claimAttempt < 2; claimAttempt++) {
        const { data: claimData, error: claimError } = await supabase.rpc(
          "claim_practice_debrief",
          claimDebriefParams,
        );
        if (claimError) {
          const mapped = mapLedgerError(claimError.message);
          logWarn("practice_chat_debrief_claim_failed", {
            user: summarizeUser(user.id),
            error: claimError.message,
          });
          return jsonResponse({ error: mapped.error }, mapped.status);
        }
        const claimDataHasSingleRow = !Array.isArray(claimData) ||
          claimData.length === 1;
        const claimRow = Array.isArray(claimData) ? claimData[0] : claimData;
        const currentDebriefCount = isPlainObject(claimRow)
          ? claimRow.current_debrief_count
          : undefined;
        if (
          !claimDataHasSingleRow || !isPlainObject(claimRow) ||
          typeof claimRow.replay !== "boolean" ||
          typeof claimRow.in_flight !== "boolean" ||
          typeof currentDebriefCount !== "number" ||
          !Number.isInteger(currentDebriefCount) ||
          currentDebriefCount < 0 ||
          currentDebriefCount > MAX_DEBRIEFS
        ) {
          await releaseDebriefGeneration({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: request.requestId,
            generationToken: debriefGenerationToken,
          });
          return jsonResponse(
            { error: "practice_debrief_not_ready", retryable: true },
            503,
          );
        }
        if (
          claimRow.replay === true && claimRow.in_flight === false &&
          isPlainObject(claimRow.stored_result)
        ) {
          if (isCurrentGeneratedDebriefEnvelope(claimRow.stored_result)) {
            logInfo("practice_chat_debrief_replayed", {
              user: summarizeUser(user.id),
              sessionId: request.sessionId,
              source: "claim",
            });
            return jsonResponse(
              responsePayloadWithCurrentUsage(
                debriefServed(claimRow.stored_result),
              ),
            );
          }
          const invalidated = await invalidateLegacyPracticeAiSnapshot({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: request.requestId,
            kind: "debrief",
          });
          if (invalidated) continue;
          return jsonResponse(
            { error: "practice_debrief_generation_retryable", retryable: true },
            503,
          );
        }
        if (
          claimRow.replay === false && claimRow.in_flight === true &&
          claimRow.stored_result === null
        ) {
          logInfo("practice_chat_debrief_in_flight", {
            user: summarizeUser(user.id),
            sessionId: request.sessionId,
          });
          return jsonResponse({ error: "practice_debrief_in_flight" }, 425);
        }
        if (
          claimRow.replay !== false || claimRow.in_flight !== false ||
          claimRow.stored_result !== null
        ) {
          await releaseDebriefGeneration({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: request.requestId,
            generationToken: debriefGenerationToken,
          });
          return jsonResponse(
            { error: "practice_debrief_not_ready", retryable: true },
            503,
          );
        }
        debriefClaimed = true;
        break;
      }
      if (!debriefClaimed) {
        return jsonResponse(
          { error: "practice_debrief_generation_retryable", retryable: true },
          503,
        );
      }

      // 生活圈私訊引用（PR-9b）：確定要產生新的拆解卡才查（重播已存的卡上面已經回傳了），
      // 跟限流檢查同時跑；組提示前才等它（最多 1.5 秒）。
      const debriefQuotedMomentLookup = startCoachQuotedMomentLookup({
        request,
        getEnv: deps.getEnv,
        supabase,
        userId: user.id,
        now: requestNow,
        threadProfileMismatch,
      });

      // Claim-level replay and in-flight races returned above. Only a fresh
      // owner consumes a model-rate slot; a limited request releases the exact
      // token-fenced reservation before returning.
      const debriefRateVerdict = await enforceModelRateLimit({
        supabase,
        userId: user.id,
        scope: "practice_debrief",
        isTestAccount: accountIsTest,
      });
      if (debriefRateVerdict.kind === "limited") {
        logWarn("model_rate_limited", {
          user: summarizeUser(user.id),
          scope: "practice_debrief",
          reason: debriefRateVerdict.reason,
        });
        await releaseDebriefGeneration({
          supabase,
          userId: user.id,
          sessionId: request.sessionId,
          requestId: request.requestId,
          generationToken: debriefGenerationToken,
        });
        return jsonResponse(debriefRateVerdict.payload, 429);
      }
      if (debriefRateVerdict.kind === "failOpen") {
        logError("model_rate_limit_check_failed", {
          user: summarizeUser(user.id),
          scope: "practice_debrief",
          error: debriefRateVerdict.errorMessage,
        });
      }

      let debriefCard: DebriefCard | null = null;
      const debriefProvider = "anthropic";
      let debriefModel = CLAUDE_SONNET_MODEL;
      let debriefFailoverUsed = false;
      // 兩發都被 gate 打回後靠 salvage 端出的卡；telemetry 要能跟「一次過」分開，
      // 否則守門誤殺率會變成看不見的品質債（salvage 率長期偏高＝該回頭修 gate）。
      let debriefSalvageUsed = false;
      // 偏好門（grounding/主觀 rubric/fact ledger…）降級後的觀測通道：卡照端，
      // 違規碼記在這裡隨成功 log 出去（finding 率長期偏高＝回頭修 prompt 或門）。
      let debriefQualityFindingCodes: string[] = [];
      // 只在 validate 真的解析成功那一發賦值（跟 debriefQualityFindingCodes
      // 同一個慣例）。salvage 出來的卡走不到這裡＝記 `missing` 不寫入：救回來
      // 的候選本來就是被守門打回的文字，不該拿它當下一場的記憶。
      // ponytail: salvage 路徑不撈記憶；真的想要就把 raw 一起帶出 salvage。
      // 用陣列而不是 `let x = null`：賦值發生在 validate 閉包裡，TS 的流程分析
      // 看不到，`let` 會被窄化成 `never`。
      const debriefMemorySummaries: ReturnType<
        typeof parseDebriefMemorySummary
      >[] = [];
      // salvage 在 catch 裡要用同一份解析設定，但它宣告在 try 內；hoist 一個
      // 參照出來。還沒建好就失敗（例如 claude_unavailable）時為 null＝不搶救。
      let debriefParseOptionsForSalvage:
        | Parameters<typeof parseDebriefCard>[1]
        | null = null;
      const debriefPracticeMode = ledger.practiceMode ?? request.practiceMode;
      const debriefGenerationStartedAt = performance.now();
      let debriefAttemptCount = 0;
      let debriefPromptChars = 0;
      let debriefLastFailureClass: PracticeGenerationFailureClass | null = null;
      const debriefAttemptDurationsMs: number[] = [];
      const debriefFailureClasses: PracticeGenerationFailureClass[] = [];
      const debriefFailureCodes: string[] = [];
      const recordDebriefAttemptFailure = (
        failure: SingleShotAttemptFailure,
      ) => {
        const failureError = new Error(failure.code);
        const failureClass = classifyPracticeGenerationFailure(failureError);
        debriefLastFailureClass = failureClass;
        debriefAttemptDurationsMs.push(failure.durationMs);
        debriefAttemptCount = debriefAttemptDurationsMs.length;
        debriefFailureClasses.push(failureClass);
        appendPracticeFailureCodes(debriefFailureCodes, failureError);
        logWarn("practice_chat_generation_attempt", {
          user: summarizeUser(user.id),
          provider: "anthropic",
          model: failure.model,
          ...buildPracticeGenerationTelemetry({
            mode: "debrief",
            practiceMode: debriefPracticeMode,
            attempt: debriefAttemptDurationsMs.length,
            attemptDurationMs: failure.durationMs,
            failureClass,
            fallbackUsed: false,
            totalDurationMs: null,
            promptChars: debriefPromptChars,
          }),
        });
      };
      // Phase 4.1：結構回放出「她在補救」的輪次。旗標 off 時整個不算（連
      // telemetry key 都不該多一個）；shadow 算但不進 prompt。standard 沒有
      // 持久化狀態，本來就是純結構近似（見 `debriefAgencyLedgerFor` 註解）。
      // 門檻與 chat 路徑同源（難度／isGame／角色的 agency profile）。
      // Phase 5 WP6：她已經封鎖他（性冒犯階梯第三格）。旗標未設時恆 false，
      // debrief prompt 逐位元組不變。
      const debriefPartnerBlocked = sessionEndSignalOn && agencyMode === "on" &&
        relationshipThreadState?.agencyState?.blocked === true;
      // heat-response-v1（PR 8）：拆解卡這邊開不開，看這張卡實際用的模式，也就是帳本的模式
      // （`debriefAssistedMode`），不是請求帶來的模式——請求可以填任何模式，帳本是一般模式
      // 時這幾樣都不開（PR 7 主審第 2 輪擋在這裡）。開著才有的都只在指令上：換掉的幾句、
      // 不帶「她會怎麼考他」、下次要不要約那一行。模型回來以後的解析、守門、補救、落帳不變。
      const debriefHeatOn = heatOffenceRulesOn && debriefAssistedMode;
      const debriefHold = debriefHeatOn ? inviteHoldOf() : null;
      const debriefAgencyLedger = agencyMode === "off"
        ? null
        : debriefAgencyLedgerFor(request.turns, {
          difficulty: request.profile.difficulty,
          isGame: debriefPracticeMode === "game",
          profileId: request.profile.girl.profileId,
        });
      // 同提示：這一發放了引用的貼文時，失敗的候選不存原文（#168 主審第 1 輪 P2）。
      let debriefQuotedPostInjected = false;
      /** PRACTICE_SELF_CONSISTENCY（規格第 5 項）：這張拆解卡點名了幾組她搞混的原句。 */
      let debriefSelfMixupQuotes = 0;
      try {
        // 放在 try 裡：萬一出錯也走下面同一條釋放的路（查詢本身不丟例外）。
        const debriefQuotedMoment = debriefQuotedMomentLookup === null
          ? null
          : await settleCoachQuotedMoment(debriefQuotedMomentLookup, {
            userId: user.id,
            mode: "debrief",
            fresh: false,
            spareWaitMs: spareWaitBeforeSingleShotMs({
              deadlineAtMs: debriefAbsoluteDeadlineAtMs,
              nowMs: monotonicNow(),
              perCallTimeoutMs: DEBRIEF_SINGLE_SHOT_TIMEOUT_MS,
              attempts: DEBRIEF_SINGLE_SHOT_MODELS.length,
            }),
          });
        // PR-9b：查到引用才帶；沒有時連 key 都不放，prompt 逐位元組不變。
        const debriefQuotedPost = debriefQuotedMoment === null ? {} : {
          quotedPostEvidence: debriefQuotedPostPrompt(debriefQuotedMoment),
        };
        debriefQuotedPostInjected = debriefQuotedMoment !== null;
        // PRACTICE_SELF_CONSISTENCY（規格第 5 項）：整場裡她把自己說過的話當成他講的地方，
        // 把她的原句點名給教練（Game 也帶）。這一列是別位角色的不看。沒有就是空字串。
        const debriefSelfMixups = selfConsistencyOn && !threadProfileMismatch
          ? selfMixupsInTranscript(request.turns, SELF_MIXUP_DEBRIEF_GROUPS)
          : [];
        const debriefSelfMixupNote = selfMixupDebriefNote(debriefSelfMixups);
        debriefSelfMixupQuotes = debriefSelfMixupNote
          ? debriefSelfMixups.length
          : 0;
        const debriefSelfMixup = debriefSelfMixupNote
          ? { selfMixupNote: debriefSelfMixupNote }
          : {};
        const baseDebriefMessages = buildDebriefMessages(
          request.turns,
          request.profile,
          debriefAssistedMode
            ? {
              practiceMode: ledger.practiceMode,
              temperatureScore: ledger.temperatureScore ??
                difficultyStartTemperature,
              familiarityScore: ledger.familiarityScore ?? 0,
              partnerState: partnerStateFromLedger(ledger) ??
                relationshipThreadState?.partnerState ?? null,
              sceneContext,
              acquaintanceOrigin,
              memorySummary: promptMemorySummary,
              timeContext: nowContext,
              gameState: ledgerGameState,
              appliedHintTurns: ledgerAppliedHintTurns,
              replyStyle: replyStyleProfile,
              agencyLedger: agencyMode === "on" ? debriefAgencyLedger : null,
              memorySummaryWrite: memorySummaryWriteOn,
              ...(heatScoringOn ? { heatScoring: true, sessionTurns } : {}),
              // PR 7：跟下面尺度門用的那一份（`gameFsmOptions`）同源。
              ...(heatFeelingOn ? { ignoreFrameKeywords: true } : {}),
              ...(debriefHeatOn
                ? { probeGuide: true, inviteHold: debriefHold }
                : {}),
              ...(debriefPartnerBlocked ? { partnerBlocked: true } : {}),
              ...debriefQuotedPost,
              // PRACTICE_SELF_CONSISTENCY：她在哪裡工作，跟聊天同一句。
              ...(selfConsistencyOn ? { selfConsistency: true } : {}),
              ...debriefSelfMixup,
            }
            : {
              partnerState: partnerStateFromLedger(ledger) ??
                relationshipThreadState?.partnerState ?? null,
              sceneContext,
              acquaintanceOrigin,
              memorySummary: promptMemorySummary,
              timeContext: nowContext,
              replyStyle: replyStyleProfile,
              agencyLedger: agencyMode === "on" ? debriefAgencyLedger : null,
              memorySummaryWrite: memorySummaryWriteOn,
              ...(debriefPartnerBlocked ? { partnerBlocked: true } : {}),
              ...debriefQuotedPost,
              // PRACTICE_SELF_CONSISTENCY：她在哪裡工作，跟聊天同一句。
              ...(selfConsistencyOn ? { selfConsistency: true } : {}),
              ...debriefSelfMixup,
            },
        );
        const debriefFactualEvidence = hintTrustedFactualEvidence({
          profile: request.profile,
          practiceMode: debriefPracticeMode,
          sceneContext,
          acquaintanceOrigin,
          memorySummary: promptMemorySummary,
          ...(selfConsistencyOn ? { selfConsistency: true } : {}),
          // PR-9b：引用的那則是她自己發的，拆解卡提到它不算捏造。
          ...(debriefQuotedMoment !== null
            ? { quotedPostBody: debriefQuotedMoment.body }
            : {}),
        });
        // 第二刀 B6（2026-08-24）：建議句欄的尺度類熱度門。與 prompt 同源用
        // FSM snapshot 算，L3（天花板）才開；非 game 模式恆低熱。
        const debriefSpicyAllowed = debriefPracticeMode === "game" &&
          evaluateGameFsm({
              turns: request.turns,
              temperatureScore: ledger.temperatureScore ??
                difficultyStartTemperature,
              familiarityScore: ledger.familiarityScore ?? 0,
              partnerMood: (partnerStateFromLedger(ledger) ??
                relationshipThreadState?.partnerState)?.mood ?? null,
              ...gameFsmOptions,
            }).spicyLevel === "L3";
        const generatedDebriefParseOptions = {
          allowGameBreakdown: debriefPracticeMode === "game",
          requireCompleteCard: true,
          turns: request.turns,
          appliedHintTurns: ledgerAppliedHintTurns,
          sharedFactualEvidence: debriefFactualEvidence.shared,
          partnerFactualEvidence: debriefFactualEvidence.partner,
          trustedFactClaims: debriefFactualEvidence.claims,
          enforceGeneratedQuality: true,
          spicyAllowed: debriefSpicyAllowed,
          // PR-9b：提示真的放了貼文那段時，那段的兩個標籤才交給守門（同 #166 主審 P2）。
          ...(debriefQuotedMoment !== null
            ? { extraVisibleLabels: CIRCLE_DM_QUOTE_VISIBLE_LABELS }
            : {}),
        } as const;
        debriefParseOptionsForSalvage = generatedDebriefParseOptions;
        debriefPromptChars = countPromptChars(baseDebriefMessages);
        if (!claudeApiKey || !deps.callClaude) {
          throw new Error("claude_unavailable");
        }
        const outcome = await runSingleShot<DebriefCard>({
          callClaude: deps.callClaude,
          apiKey: claudeApiKey,
          messages: baseDebriefMessages,
          forcedTool: {
            name: "emit_debrief_card",
            description:
              "輸出練習拆解卡：總結、亮點、注意點、建議句與邀約評估（Game 模式含拆盤）。",
            inputSchema: debriefToolSchemaFor({
              game: debriefPracticeMode === "game",
              memorySummary: memorySummaryWriteOn,
            }),
          },
          maxTokens: DEBRIEF_MAX_TOKENS,
          temperature: DEBRIEF_TEMPERATURE,
          perCallTimeoutMs: DEBRIEF_SINGLE_SHOT_TIMEOUT_MS,
          deadlineAtMs: debriefAbsoluteDeadlineAtMs,
          now: monotonicNow,
          models: DEBRIEF_SINGLE_SHOT_MODELS,
          // Phase 5 WP2（Codex R1 P1）：檢討的 Anthropic 花費也要進當日累計；
          // 與提示同樣不受降級影響。旗標未設時整個 key 不存在。
          ...(costFuseBudgetUsd !== null ? { onUsage: addAnthropicSpend } : {}),
          // 否決權只剩紅線（罐頭/洩漏/L4）與結構性失敗（缺欄/壞 JSON/拆盤
          // 殘缺）；偏好門降級為 finding 隨成功卡回報（守門嚴重度分級，
          // 2026-08-06）。findings 逐發收集，只保留「被端出去那張卡」的。
          validate: (raw) => {
            const findingCodes: string[] = [];
            const card = parseDebriefCard(raw, {
              ...generatedDebriefParseOptions,
              onQualityFinding: (code) => findingCodes.push(code),
            });
            debriefQualityFindingCodes = findingCodes;
            if (memorySummaryWriteOn) {
              debriefMemorySummaries.length = 0;
              debriefMemorySummaries.push(parseDebriefMemorySummary(raw));
            }
            return card;
          },
        });
        for (const failure of outcome.attemptFailures) {
          recordDebriefAttemptFailure(failure);
        }
        debriefCard = outcome.result;
        debriefModel = outcome.model;
        debriefFailoverUsed = outcome.attemptFailures.length > 0;
        debriefAttemptCount = outcome.attemptFailures.length + 1;
        debriefLastFailureClass = null;
        debriefAttemptDurationsMs.push(outcome.durationMs);
        logInfo("practice_chat_generation_attempt", {
          user: summarizeUser(user.id),
          provider: debriefProvider,
          model: debriefModel,
          ...buildPracticeGenerationTelemetry({
            mode: "debrief",
            practiceMode: debriefPracticeMode,
            attempt: debriefAttemptCount,
            attemptDurationMs: outcome.durationMs,
            failureClass: null,
            fallbackUsed: false,
            totalDurationMs: null,
            promptChars: debriefPromptChars,
          }),
        });
      } catch (e) {
        if (e instanceof SingleShotExhaustedError) {
          for (const failure of e.attemptFailures) {
            recordDebriefAttemptFailure(failure);
          }
        }
        const debriefRejectedCandidates = e instanceof SingleShotExhaustedError
          ? e.attemptFailures.filter((failure) =>
            typeof failure.raw === "string"
          )
          : [];
        // Salvage：兩發都被打回時端出最佳候選，而不是讓使用者拿到 503
        //（Eric 2026-08-05：正常一定要有輸出）。偏好門降級後會走到這裡的只剩
        // 結構性失敗與紅線；紅線（罐頭/洩漏/L4）與核心欄位完整性照擋，救不
        // 起來才落回下面的 503。
        // 必須排在 releaseDebriefGeneration 之前——成功搶救要繼續走成功路徑，
        // 不能先把 generation token 釋放掉。
        const salvagedDebrief =
          e instanceof SingleShotExhaustedError && debriefParseOptionsForSalvage
            ? salvageDebriefCandidate({
              failures: e.attemptFailures,
              parseOptions: debriefParseOptionsForSalvage,
            })
            : null;
        if (salvagedDebrief) {
          debriefCard = salvagedDebrief.card;
          debriefModel = salvagedDebrief.model;
          debriefSalvageUsed = true;
          debriefFailoverUsed = true;
          debriefAttemptCount = Math.max(1, debriefAttemptCount);
          debriefLastFailureClass = null;
          logInfo("practice_chat_generation_salvaged", {
            user: summarizeUser(user.id),
            mode: "debrief",
            practiceMode: debriefPracticeMode,
            model: debriefModel,
            failureCodes: debriefFailureCodes,
          });
        } else {
          logWarn("practice_chat_generation_failed", {
            user: summarizeUser(user.id),
            mode: "debrief",
            personaId: request.profile.personaId,
            difficulty: request.profile.difficulty,
            failureClass: debriefLastFailureClass ??
              classifyPracticeGenerationFailure(e),
          });
          await releaseDebriefGeneration({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: request.requestId,
            generationToken: debriefGenerationToken,
          });
          const failureClass = debriefLastFailureClass ??
            classifyPracticeGenerationFailure(e);
          scheduleGenerationTelemetry(deps, {
            supabase,
            userId: user.id,
            mode: "debrief",
            practiceMode: debriefPracticeMode,
            attempt: Math.max(1, debriefAttemptCount),
            totalDurationMs: elapsedMilliseconds(debriefGenerationStartedAt),
            promptChars: debriefPromptChars,
            fallbackUsed: false,
            failoverUsed: debriefFailoverUsed,
            failureClass,
            attemptDurationsMs: debriefAttemptDurationsMs,
            failureClasses: debriefFailureClasses,
            failureCodes: debriefFailureCodes,
            model: debriefModel,
            pipeline: "single_shot_v2",
            rejectedCandidates: debriefRejectedCandidates,
            ...(debriefQuotedPostInjected
              ? { rejectedRawOmitted: "quoted_moment" as const }
              : {}),
          });
          return jsonResponse(
            {
              error: "practice_debrief_generation_retryable",
              retryable: true,
              // 同 hint：見 practiceGenerationRetryAdvice。
              failureReason: practiceGenerationRetryAdvice(
                debriefFailureClasses.length > 0
                  ? debriefFailureClasses
                  : [failureClass],
              ),
            },
            503,
          );
        }
      } finally {
        // Phase 5 WP2（Codex R1 P1）：本請求付掉的 Anthropic 錢累加進今日。
        // `finally` 才蓋得到 503 那條 return（那一輪一樣付了錢）。
        if (costFuseBudgetUsd !== null) await flushAnthropicSpend();
      }

      const debriefTotalDurationMs = elapsedMilliseconds(
        debriefGenerationStartedAt,
      );
      logInfo("practice_chat_generation_outcome", {
        user: summarizeUser(user.id),
        provider: debriefProvider,
        model: debriefModel,
        ...buildPracticeGenerationTelemetry({
          mode: "debrief",
          practiceMode: debriefPracticeMode,
          attempt: debriefAttemptCount,
          attemptDurationMs: null,
          failureClass: null,
          fallbackUsed: false,
          failoverUsed: debriefFailoverUsed,
          salvageUsed: debriefSalvageUsed,
          totalDurationMs: debriefTotalDurationMs,
          promptChars: debriefPromptChars,
        }),
        // Phase 4.1：只有計數，不記逐字稿內容。旗標 off 時整個 key 不存在。
        ...(debriefAgencyLedger === null ? {} : {
          conversationAgency: {
            applied: agencyMode === "on",
            fragmentTurns: debriefAgencyLedger.fragmentTurns,
            topicShiftTurns: debriefAgencyLedger.topicShiftTurns,
            loopTurns: debriefAgencyLedger.loopTurns,
            // Codex R1 P2：真實總數，不是被 10 截過的 `repairTurns.length`。
            repairTurnCount: debriefAgencyLedger.repairTurnCount,
          },
        }),
        // 2026-09-10 結構刀 A：她否認自己大頭照的句數（prompt 有點名才有這個
        // key；沒觸發／game 時整個 key 不存在，golden 不動）。只記數量不記原句。
        // 一週後看這個欄位的出現率，決定要不要升級成分類器。
        ...(debriefPracticeMode !== "game" &&
            partnerPhotoDenialQuotes(request.turns).length > 0
          ? {
            photoDenialQuotes: partnerPhotoDenialQuotes(request.turns).length,
          }
          : {}),
        // 規格第 5 項：拆解卡點名了她搞混的原句才有這個 key（只記數量）。
        ...(debriefSelfMixupQuotes > 0
          ? { selfMixupQuotes: debriefSelfMixupQuotes }
          : {}),
      });
      if (debriefQualityFindingCodes.length > 0) {
        logInfo("practice_chat_debrief_quality_finding", {
          user: summarizeUser(user.id),
          practiceMode: debriefPracticeMode,
          model: debriefModel,
          codes: debriefQualityFindingCodes,
        });
      }
      const debriefResponse = {
        card: debriefCard,
        // WP3：只給 telemetry／除錯看，client 不讀（旗標 off 時整個 key 不存在）。
        ...(debriefMemorySummaries[0]?.summary
          ? { memorySummary: debriefMemorySummaries[0].summary }
          : {}),
        costDeducted: 0,
        generationSource: "model",
        fallbackUsed: false,
        qualitySchemaVersion: DEBRIEF_QUALITY_SCHEMA_VERSION,
        failoverUsed: debriefFailoverUsed,
        provider: debriefProvider,
        model: debriefModel,
        generatedAt: (deps.now?.() ?? new Date()).toISOString(),
        ...remainingFrom(sub, limits, 0),
      };
      let authoritativeDebriefResponse: Record<string, unknown> =
        debriefResponse;
      if (request.requestId) {
        const { data: recordData, error: recordError } = await supabase.rpc(
          "record_practice_debrief",
          {
            p_user_id: user.id,
            p_session_id: request.sessionId,
            p_request_id: request.requestId,
            p_result: debriefResponse,
            p_generation_token: debriefGenerationToken,
          },
        );
        if (recordError || !isPlainObject(recordData)) {
          logWarn("practice_chat_debrief_record_failed", {
            user: summarizeUser(user.id),
            failureClass: recordError &&
                isMissingPracticeDebriefRpc(recordError.message)
              ? "schema_invalid"
              : "unknown",
          });
          await releaseDebriefGeneration({
            supabase,
            userId: user.id,
            sessionId: request.sessionId,
            requestId: request.requestId,
            generationToken: debriefGenerationToken,
          });
          return jsonResponse(
            { error: "practice_debrief_persist_retryable", retryable: true },
            503,
          );
        } else {
          // first-writer-wins：stale takeover 若撞到仍存活的舊 worker，RPC 回傳
          // 已落帳的權威卡；本次 response 與之後 replay 必須完全一致。
          authoritativeDebriefResponse = recordData;
        }
      }

      // replay 快照先寫；telemetry 慢或掛都不得拖住使用者拿到拆解卡。
      scheduleGenerationTelemetry(deps, {
        supabase,
        userId: user.id,
        mode: "debrief",
        practiceMode: debriefPracticeMode,
        attempt: debriefAttemptCount,
        totalDurationMs: debriefTotalDurationMs,
        promptChars: debriefPromptChars,
        fallbackUsed: false,
        failoverUsed: debriefFailoverUsed,
        salvageUsed: debriefSalvageUsed,
        failureClass: null,
        attemptDurationsMs: debriefAttemptDurationsMs,
        failureClasses: debriefFailureClasses,
        failureCodes: debriefFailureCodes,
        model: debriefModel,
        pipeline: "single_shot_v2",
      });

      // WP3：寫回只動 `memory_summary` 一欄，WHERE 綁死 user／thread／角色，
      // 所以不需要 `threadStateSkipReason` 那道前置閘門（讀取失敗也寫得安全，
      // 角色不符會命中 0 列）。失敗一律只 warn，檢討照樣 200。
      //
      // 已接受的兩個限制（Eric 2026-09-05 對 Codex R2 的裁決）：
      // (1) 命中 0 列時**不建列**——thread 列一定在第一輪聊天就由既有路徑建好，
      //     檢討必在聊天之後；真的沒命中會記 `thread_missing`，可觀測。
      // (2) 同一場兩次檢討反序完成＝last-writer-wins；一場只檢討一次。
      const debriefMemorySummary = debriefMemorySummaries[0] ?? null;
      const debriefMemoryWriteSkipped = debriefMemorySummary?.summary
        ? await updateThreadMemorySummaryFailOpen({
          supabase,
          userId: user.id,
          visibleThreadId,
          profileId: request.profile.girl.profileId,
          memorySummary: debriefMemorySummary.summary,
        })
        : null;
      // 解析階段的跳過原因優先（缺欄／型別／超長），其次才是寫入階段的。
      // `debriefMemorySummary === null`＝validate 沒跑成功（salvage 路徑）。
      const memorySummarySkipped = debriefMemorySummary === null
        ? "missing"
        : debriefMemorySummary.skipped ?? debriefMemoryWriteSkipped;

      logInfo("practice_chat_succeeded", {
        user: summarizeUser(user.id),
        mode: "debrief",
        personaId: request.profile.personaId,
        difficulty: request.profile.difficulty,
        costDeducted: 0,
        // 旗標 off 時一個 key 都不多。
        ...(memorySummaryWriteOn
          ? {
            // 碼點數，與 schema 的 `maxLength` 和 Postgres `char_length` 同尺。
            memorySummaryChars: debriefMemorySummary?.summary
              ? [...debriefMemorySummary.summary].length
              : 0,
            ...(memorySummarySkipped ? { memorySummarySkipped } : {}),
          }
          : {}),
      });
      return jsonResponse(
        responsePayloadWithCurrentUsage(
          debriefServed(authoritativeDebriefResponse),
        ),
      );
    }

    const continuation = decideContinuationGate({
      tier: sub.tier,
      roundIndex: request.roundIndex,
      ledgerExists: ledger.exists,
      ledgerAiCount: ledger.aiCount,
      sessionId: request.sessionId,
      visiblePracticeThreadId: request.visiblePracticeThreadId,
      hasPriorAiTurns: request.turns.some((turn) => turn.role === "ai"),
      hasMemorySummary: !!request.memorySummary,
      hasMultipleTurns: request.turns.length > 1,
      requestAiTurnCount: request.turns.filter((turn) => turn.role === "ai")
        .length,
    });
    if (!continuation.allowed) {
      logInfo("practice_chat_upgrade_required", {
        user: summarizeUser(user.id),
        roundIndex: request.roundIndex,
        sessionId: request.sessionId,
        visiblePracticeThreadId: request.visiblePracticeThreadId,
      });
      return jsonResponse({ error: continuation.reason }, 402);
    }

    const { atCap, shouldChargePreview } = decideChatGate({
      ledger,
      isTestAccount: accountIsTest,
    });
    if (atCap) {
      return jsonResponse({ error: "practice_session_complete" }, 409);
    }

    // Free 試玩 6 場、一天 3 場（ADR #62）：放在額度閘前面，額度還剩多少都照
    // 場次算。預判讀取失敗就放行，由下面的 RPC 做最後判定。
    const freeTrialEnforced = isPracticeFreeTrialEnforced(
      Deno.env.get("PRACTICE_FREE_TRIAL_ENFORCED"),
    ) &&
      !accountIsTest &&
      normalizeTier(sub.tier) === "free";
    if (freeTrialEnforced && shouldChargePreview) {
      const trialUsage = await readPracticeFreeTrialUsage(
        supabase,
        user.id,
        deps.now?.() ?? new Date(),
      );
      if (!trialUsage) {
        logWarn("practice_free_trial_read_failed", {
          user: summarizeUser(user.id),
        });
      } else if (trialUsage.blocked) {
        // 同一場重送時，另一個請求可能在上面讀帳本之後才結算：用掉名額的就是
        // 這一場，要放行。重讀失敗同樣放行，由 RPC 判定。
        const { data: freshLedger, error: freshLedgerError } = await supabase
          .from("practice_chat_sessions")
          .select("charged")
          .eq("user_id", user.id)
          .eq("session_id", request.sessionId)
          .maybeSingle();
        if (!freshLedgerError && freshLedger?.charged !== true) {
          logInfo("practice_free_trial_blocked", {
            user: summarizeUser(user.id),
            block: trialUsage.blocked,
          });
          return jsonResponse(
            buildPracticeFreeTrialPayload({
              block: trialUsage.blocked,
              sub,
              monthlyLimit: limits.monthly,
              dailyLimit: limits.daily,
              nextResetAt: trialUsage.nextResetAt,
            }),
            429,
          );
        }
      }
    }

    if (shouldChargePreview) {
      const quotaGate = checkQuota({
        sub,
        cost: PRACTICE_QUOTA_COST,
        isTestAccount: accountIsTest,
        monthlyLimit: limits.monthly,
        dailyLimit: limits.daily,
      });
      if (!quotaGate.ok) {
        logWarn("practice_chat_quota_exceeded", {
          user: summarizeUser(user.id),
          reason: quotaGate.reason,
        });
        return jsonResponse(
          buildQuotaExceededPayload({
            sub,
            cost: PRACTICE_QUOTA_COST,
            reason: quotaGate.reason,
            monthlyLimit: limits.monthly,
            dailyLimit: limits.daily,
          }),
          429,
        );
      }
    }

    // 模型呼叫限流（docs/plans/2026-07-03-model-rate-limit-design.md）：
    // practice_turn 12/分、400/日。放在續聊 402／session cap 409／quota 429
    // 三道 gate 之後（各自語義優先）、DeepSeek 呼叫前。
    const turnRateVerdict = await enforceModelRateLimit({
      supabase,
      userId: user.id,
      scope: "practice_turn",
      isTestAccount: accountIsTest,
    });
    if (turnRateVerdict.kind === "limited") {
      logWarn("model_rate_limited", {
        user: summarizeUser(user.id),
        scope: "practice_turn",
        reason: turnRateVerdict.reason,
      });
      return jsonResponse(turnRateVerdict.payload, 429);
    }
    if (turnRateVerdict.kind === "failOpen") {
      // fail-open：infra 錯誤（非超限 RAISE）不擋核心流程，必留 telemetry。
      logError("model_rate_limit_check_failed", {
        user: summarizeUser(user.id),
        scope: "practice_turn",
        error: turnRateVerdict.errorMessage,
      });
    }

    const assistedMode = isAssistedPracticeMode(request.practiceMode);
    // 續聊保溫：只在 ledger 尚未建檔的新場首回合允許以 client 攜帶值 seed；
    // ledger 已建檔一律以 ledger 為準（欄位 null 的舊列 fallback 難度起始值，
    // 不吃 client 值——以建檔與否切分，堵舊列吃 seed 的洞）。優先序與 source
    // 標籤都在 resolveLearningSeed（PR 6）。
    const learningSeed = resolveLearningSeed({
      assistedMode,
      ledger: {
        exists: ledger.exists,
        temperatureScore: ledger.temperatureScore,
        familiarityScore: ledger.familiarityScore,
      },
      threadState: relationshipThreadState,
      clientTemperatureScore: request.temperatureScore,
      clientFamiliarityScore: request.familiarityScore,
      difficultyStartTemperature,
    });
    const currentTemperature = learningSeed.temperatureScore;
    const currentFamiliarity = learningSeed.familiarityScore;
    const trustedPartnerState = partnerStateFromLedger(ledger) ??
      relationshipThreadState?.partnerState ?? null;
    const promptPartnerState = promptPartnerStateForRequest(
      ledger,
      request,
      relationshipThreadState,
    );

    try {
      await assertPracticeLearningReady({
        supabase,
        userId: user.id,
        sessionId: request.sessionId,
      });
    } catch (e) {
      const mapped = mapLedgerError(getErrorMessage(e));
      logWarn("practice_chat_learning_not_ready", {
        user: summarizeUser(user.id),
        error: getErrorMessage(e),
      });
      return jsonResponse({ error: mapped.error }, mapped.status);
    }

    // 朋友圈記憶：她記得自己最近發過什麼（moments_memory.ts）。
    // 一次唯讀 RPC，走 feed 既有的 list_practice_moment_posts，不需要新 migration。
    // **fail-open**：拉不到就當作沒有貼文，聊天照常進行——記憶是加值，聊天是核心。
    // 隱私鐵則不變：貼文是全域的，輸入只有 server profile + 日期 + 題材，
    // 這裡也只用 profileId 去讀，不帶任何使用者對話或暱稱。
    //
    // 生活圈私訊引用（PR-9a，circle_dm_quote.ts）：旗標開著、請求帶了引用才查，跟貼文
    // 記憶同時送（各自 1.5 秒）。旗標關著或沒帶時是 null：不讀、不記，後面的 prompt
    // 與分類器都跟沒有這個功能時逐位元組相同。查不到或不符就忽略引用、聊天照常。
    // 這一場的關係列是別位她時（`threadProfileMismatch`）不查也不用，直接記「角色不符」：
    // 不然關係列是 A、請求選的是他也抽過的 B 時，會把 B 的貼文放進這一場（同教練提示與
    // 拆解卡的 `profile_mismatch`，#168 主審第 1 輪 P2；聊天比照是 Eric 2026-12-09 決定）。
    const quotedMomentLookup = request.quotedMomentRef !== undefined &&
        circleDmQuoteFlagOn(deps.getEnv)
      ? threadProfileMismatch
        ? Promise.resolve<QuotedMomentResult>({
          ok: false,
          reason: "profile_mismatch",
        })
        : resolveQuotedMoment({
          supabase: supabase as unknown as MomentsSupabaseClient,
          userId: user.id,
          profileId: request.profile.girl.profileId,
          ref: request.quotedMomentRef,
          now: requestNow,
        })
      : null;
    // 生活圈足跡記憶（PR-10，circle_footprint_memory.ts）：旗標開著、App 也說他同意了新版
    // 生活圈條款才查，跟貼文記憶、引用同時送（各自 1.5 秒）。少一個就是 null：不讀、不記，
    // 穩定前綴與守門逐位元組不變。查不到就只放常駐的那條（看不到的不要否認），聊天照常。
    // 這一場的關係列是別位她時（`threadProfileMismatch`，#175 主審第 1 輪 P2）也是 null：
    // handler 已經知道這是另一位角色的對話，這位的足跡不放進來（同 #168 教練引用的
    // `profile_mismatch`），原聊天照常。
    const footprintLookup = request.circleFootprintConsent === true &&
        circleFootprintFlagOn(deps.getEnv) && !threadProfileMismatch
      ? fetchCircleFootprints({
        supabase,
        userId: user.id,
        profileId: request.profile.girl.profileId,
        now: requestNow,
        onError: (message) =>
          logWarn("practice_circle_footprint_read_failed", {
            user: summarizeUser(user.id),
            error: message,
          }),
      })
      : null;
    const herRecentMoments = await fetchHerRecentMoments({
      supabase,
      profileId: request.profile.girl.profileId,
      isoDate: nowContext.isoDate,
      now: requestNow,
      onError: (message) =>
        logWarn("practice_moment_memory_read_failed", {
          user: summarizeUser(user.id),
          error: message,
        }),
    });
    const herRecentMomentsBlock = herRecentMomentsPrompt(
      herRecentMoments,
      agencyMode === "on",
    );
    const quotedMomentResult = quotedMomentLookup === null
      ? null
      : await quotedMomentLookup;
    if (quotedMomentResult !== null) {
      if (quotedMomentResult.ok) {
        logInfo("practice_circle_dm_quote_applied", {
          user: summarizeUser(user.id),
          fresh: request.quotedMomentFresh === true,
        });
      } else {
        // 只記原因（與讀取錯誤），不記鍵與貼文內容。
        logWarn("practice_circle_dm_quote_ignored", {
          user: summarizeUser(user.id),
          reason: quotedMomentResult.reason,
          ...(quotedMomentResult.error !== undefined
            ? { error: quotedMomentResult.error }
            : {}),
        });
      }
    }
    const quotedMoment = quotedMomentResult?.ok
      ? quotedMomentResult.post
      : null;
    const herCircleOpeningBlock = quotedMoment === null
      ? null
      : herCircleOpeningPrompt(
        quotedMoment,
        request.quotedMomentFresh === true,
      );
    const herCircleFootprints = footprintLookup === null
      ? null
      : await footprintLookup;
    const herCircleFootprintBlock = herCircleFootprints === null
      ? null
      : herCircleFootprintPrompt(herCircleFootprints);
    // 分類器（her_self_sources）也看得到足跡裡她那一側的事實（修訂四十三）：她提起他的留言
    // 不會被判成宣稱共同往事、夾住加分。他寫的字與越界那筆不給。沒注入足跡（旗標關、沒同意）
    // 或一筆都沒有時是空的，分類器那一發逐位元組不變。
    const classifierFootprintLines = herCircleFootprints === null
      ? []
      : circleFootprintClassifierLines(herCircleFootprints);
    // 這一輪真的注入了哪些生活圈段落，可見文字的守門就多攔哪幾個標籤（#166 主審 P2 的做法）；
    // 都沒有時是空的、守門不帶，跟沒有這些功能時一字不差。
    const circleVisibleLabels = [
      ...(herCircleOpeningBlock !== null ? CIRCLE_DM_QUOTE_VISIBLE_LABELS : []),
      ...(herCircleFootprintBlock !== null
        ? CIRCLE_FOOTPRINT_VISIBLE_LABELS
        : []),
    ];
    // 逐輪分類器（her_self_sources）也要看得到引用的那一則，不然回比較早的貼文會被判成
    // 接不上。沒有引用時是同一個陣列。
    const classifierHerMoments = classifierMomentsWithQuote(
      herRecentMoments,
      quotedMoment,
    );

    // ── Phase 5 WP6：性冒犯三段階梯（Eric 2026-09-06）─────────────────────
    // 旗標＝`PRACTICE_SESSION_END_SIGNAL=true` ∧ agency `on`；未設／其他值時
    // `offenseTurn` 恆為 null，五面（schema／prompt／RPC／Response／telemetry）
    // 逐位元組不變（`agency_flag_off_equivalence_test.ts` 守）。
    // 不分模式、不分難度：`allowsCheckOut` 那道難度閘門對它不適用。
    const offenseLadderOn = sessionEndSignalOn && agencyMode === "on";
    const offensePrev: OffenseState = offenseLadderOn
      ? {
        strikes: relationshipThreadState?.agencyState?.offenseStrikes ?? 0,
        cleanStreak: relationshipThreadState?.agencyState?.offenseCleanStreak ??
          0,
        servedStage: relationshipThreadState?.agencyState?.offenseServedStage ??
          0,
        blocked: relationshipThreadState?.agencyState?.blocked === true,
      }
      : INITIAL_OFFENSE_STATE;
    const offenseTurn = offenseLadderOn
      ? offenseTurnFor(
        offensePrev,
        [...request.turns].reverse().find((turn) => turn.role === "user")
          ?.text ?? "",
      )
      : null;
    /** 這一輪她已經封鎖：不打任何模型（chat、分類器都不打）。 */
    const offenseBlockedTurn = offenseTurn?.stage === "blocked";
    /** 下一輪補記的來源：這一輪的學習分類器判 `boundary === "overstep"`。 */
    let offenseClassifierOverstep = false;
    /** 要落地的階梯狀態（旗標未設時恆 null＝三個 key 一個都不寫）。 */
    const offenseStateFor = () =>
      offenseTurn === null ? null : offenseStateAfter(
        offensePrev,
        offenseTurn,
        offenseClassifierOverstep,
      );
    /** assisted 那條既有寫入路徑真的發了 RPC（階梯就不必再補一次）。 */
    let assistedStateWritten = false;

    let reply: string | null = null;
    let responsePlan: TurnResponsePlan | null = null;
    let agencyDecision: ChatAgencyDecision | null = null;
    let stageDirectionRepairs = 0;
    /** Phase 3.3 `truncate` 臂丟掉幾則（旋鈕 off 時永遠 0，也不進 telemetry）。 */
    let shapeTruncatedBubbles = 0;
    /** Phase 4.5a 刀 2：這一輪真的被授權回已讀（守門白名單與 telemetry 同源）。 */
    let readOnlyAllowedThisTurn = false;
    /** PR #88 D：這一輪她只回「（已讀）」——與下面的 readOnlyTurn 同源，給溫度上限用。 */
    let readOnlyTurnServed = false;
    /** Phase 4.5g：forced `check_out` 的結構後檢查真的丟掉第一發、重試過。 */
    let checkOutRetried = false;
    /** Phase 4.5g：第二發仍命中，fail-open 送出去了。 */
    let checkOutStructuralFailed = false;
    /**
     * Phase 4.6 刀 2：第一發被後檢查丟掉時，第二發要多帶的針對性改寫指令。
     * 只有這道後檢查造成的重試才有值；既有守門造成的重試仍原樣重送。
     */
    let checkOutRewrite: string | null = null;
    /**
     * PRACTICE_SELF_CONSISTENCY 送出前檢查（規格第 3 項）的結果；沒命中、或開關關著是 null。
     *   rewritten                  第一發命中，重寫那一發乾淨，送重寫的。
     *   kept_first_still_disowned  重寫那一發又命中，送第一發。
     *   kept_first_rewrite_failed  重寫那一發逾時、出錯、空白或被既有守門擋下，送第一發。
     *   kept_first_no_time         剩餘時間不夠再打一發，送第一發。
     *   kept_first_no_attempt      命中的已經是第二發（第一發被既有守門丟掉了），照送。
     */
    let selfDisownOutcome:
      | "rewritten"
      | "kept_first_still_disowned"
      | "kept_first_rewrite_failed"
      | "kept_first_no_time"
      | "kept_first_no_attempt"
      | "kept_first_prompt_budget"
      | null = null;
    /** PRACTICE_SELF_CONSISTENCY：這支開關多的字會讓指令超過上限，這一輪用沒生效時的那一份。 */
    let selfConsistencySkipped: "prompt_budget" | null = null;
    /** PRACTICE_SELF_CONSISTENCY：這一輪本輪計畫多的那一行是哪一種（沒有就是 null）。 */
    let ownWordsLine: "quoted" | "reminder" | null = null;
    /**
     * PRACTICE_SELF_CONSISTENCY（規格第 5 項）：**送出去的那一則**把哪個詞賴給他（送出前檢查
     * 命中、沒救回來）。重寫成功的那一輪送出去的是乾淨的，這裡是 null。
     */
    let selfDisownSentTerm: string | null = null;
    /**
     * 她上一則賴掉的那個詞：指令那一份算過就直接用（`previousDisownedTerm`），沒算過是
     * undefined，要用時再算一次。這一輪不認她自己的話（開關沒生效、換了角色、指令貼近上限
     * 退回）時固定是 null。
     */
    let selfDisownPreviousTerm: string | null | undefined = null;
    /** Phase 4.5a 刀 3：整輪一支生成模型都沒打（forced `read_only`）。 */
    const noModelCalled = () =>
      chatModelCalls.haiku + chatModelCalls.deepseek === 0;
    /** Phase 4.4：這一輪**最終採用**的回覆是哪支模型（旗標 off 時永遠 deepseek）。 */
    let chatModelUsed: PracticeChatModel = "deepseek";
    /** 這一輪有任何一次 Claude 呼叫失敗過（守門重試也算）。 */
    let chatModelFallback = false;
    /**
     * Phase 5 WP2：這一輪進來時當日累計就已經到／超過預算，所以被強制扳回
     * DeepSeek。保險絲關著、讀不到 DB（fail-open）、或還沒燒斷時都是 false。
     */
    let costFuseDegraded = false;
    /** Codex R1 P1：整輪**累加**，不是最後一次覆寫——守門退回後重打 Claude
     * 是真的付兩次錢，telemetry 不能只記後面那次。 */
    let chatModelUsage: ClaudeUsage | undefined;
    const chatModelCalls = { haiku: 0, deepseek: 0 };
    const addChatModelUsage = (usage: ClaudeUsage) => {
      // 成本保險絲的累計（旗標關著時 `addAnthropicSpend` 加完也沒人讀，
      // 而且 flush 根本不會發 RPC）。chat 路徑只會打 Haiku 4.5。
      addAnthropicSpend(usage, CLAUDE_HAIKU_MODEL);
      chatModelUsage = {
        inputTokens: (chatModelUsage?.inputTokens ?? 0) + usage.inputTokens,
        cacheReadInputTokens: (chatModelUsage?.cacheReadInputTokens ?? 0) +
          usage.cacheReadInputTokens,
        cacheCreationInputTokens:
          (chatModelUsage?.cacheCreationInputTokens ?? 0) +
          usage.cacheCreationInputTokens,
        outputTokens: (chatModelUsage?.outputTokens ?? 0) + usage.outputTokens,
      };
    };
    // heat-response-v1：這一輪開始以前她這一側的狀態（明確拒絕過、以後也不要約、還在不在意、
    // 上一輪的關係階段）。她讀到的指令和這一輪存檔的起點都用這一份；開關關著是 null，存檔裡
    // 那幾格讀都不讀。來源只有存檔那一列：讀不到（`relationshipThreadState` 是 null）就當作
    // 沒有；換了角色（`threadProfileMismatch`，只有這一個判斷來源）也當作沒有。不從 App 帶
    // 上來的對話或帳本的心情去補。
    const heatBefore = heatFeelingOn
      ? heatStyleBeforeTurn({
        stored: storedHeatStyleState(relationshipThreadState?.recentFacts),
        inviteStopped: storedInviteStopped(
          relationshipThreadState?.recentFacts,
        ),
        session: heatSessionKey(request.sessionId),
        herReplies: ledger.aiCount,
        at: heatTurnKeys(request.turns).now,
        otherCharacter: threadProfileMismatch,
      })
      : null;
    /** heat-response-v1（新手）：這一輪寫進她指令的關係階段；其餘情況 undefined。 */
    let heatStage: RelationshipStage | undefined;
    try {
      // reply-style-v1（PR-2）：server-only 旗標；關閉或角色沒有 mapping 時
      // prompt／守門／回應逐字與舊版相同（index_test 對 fee76b87 golden bytes 比對）。
      // bundle 只算一次：兩次 attempt 共用同一份 plan，不會第二發換形狀；
      // 純函式建構若丟錯，走與舊版相同的 practice_generation_failed 邊界（不重試）。
      const chatPromptBundle = buildChatPromptBundle(
        request.turns,
        request.profile,
        assistedMode
          ? {
            replyStyle: replyStyleEnabled,
            visiblePracticeThreadId: visibleThreadId,
            practiceMode: request.practiceMode,
            temperatureScore: currentTemperature ??
              difficultyStartTemperature,
            familiarityScore: currentFamiliarity ?? 0,
            partnerState: promptPartnerState,
            sceneContext,
            acquaintanceOrigin,
            memorySummary: promptMemorySummary,
            timeContext: nowContext,
            herRecentMomentsBlock,
            ...(herCircleOpeningBlock !== null
              ? { herCircleOpeningBlock }
              : {}),
            ...(herCircleFootprintBlock !== null
              ? { herCircleFootprintBlock }
              : {}),
            gameState: ledgerGameState,
            styleState: heatBefore
              ? heatBefore.state
              : relationshipThreadState?.styleState ?? null,
            agencyMode,
            agencyState: relationshipThreadState?.agencyState ?? null,
            ...(offenseLadderOn
              ? {
                offenseLadder: true,
                offenseColdTurn: offenseTurn?.stage === "cold",
                ...(heatOffenceRulesOn ? { offenceByEvent: true } : {}),
              }
              : {}),
            ...(photoMemoryFixOn ? { photoMemoryFix: true } : {}),
            ...(selfConsistencyOn ? { selfConsistency: true } : {}),
            // 這一場的關係列是別位角色的：逐字稿裡她的話可能是別位角色說的，這一輪不認
            // 「她自己講過的話」（沒有多的那一行、不做送出前檢查）。
            ...(selfConsistencyOn && threadProfileMismatch
              ? { ownWordsOff: true }
              : {}),
            ...(heatScoringOn ? { heatScoring: true, sessionTurns } : {}),
            ...(heatFeelingOn
              ? {
                heatResponse: true,
                sessionTurns,
                heatProbeState: storedProbe,
                ...(heatBefore?.inviteStopped ? { inviteStopped: true } : {}),
                // 換了角色：畫面上她的上一則是別位角色說的，邀約的判斷不讀它。
                ...(threadProfileMismatch ? { heatOtherCharacter: true } : {}),
                ...(probeStopped ? { probeStopped: true } : {}),
                ...(probeReminderOn ? { probeReminder: true } : {}),
              }
              : {}),
            ...(partnerInviteConsistencyOn
              ? { partnerInviteConsistency: true }
              : {}),
          }
          : {
            replyStyle: replyStyleEnabled,
            visiblePracticeThreadId: visibleThreadId,
            partnerState: promptPartnerState,
            sceneContext,
            acquaintanceOrigin,
            memorySummary: promptMemorySummary,
            timeContext: nowContext,
            herRecentMomentsBlock,
            ...(herCircleOpeningBlock !== null
              ? { herCircleOpeningBlock }
              : {}),
            ...(herCircleFootprintBlock !== null
              ? { herCircleFootprintBlock }
              : {}),
            agencyMode,
            // standard 沒有 thread 寫入，也不讀 assisted 留下的狀態（規格附錄：
            // standard 的 priorDecline 一律 false）；agency 短期狀態改從逐字稿現推。
            //
            // Phase 4.5b：新旗標開著時 standard 也有每輪分類器與持久化狀態，
            // 所以要把 thread 的 agencyState 帶回來——`aiClarifiedLastTurn`
            // （4.3 死守邊界）／`lowValueStreak`／`checkedOut`（4.5a 階梯）全部
            // 只吃持久化狀態，不帶就永遠是初始值。旗標關＝省略，與 `?? null`
            // 逐字相同。
            ...(standardAgencyClassifierOn
              ? { agencyState: relationshipThreadState?.agencyState ?? null }
              : {}),
            // Phase 5 WP6：階梯自己讀 thread 狀態（不經 `agencyState`），
            // 所以這裡只多兩個布林，standard 的既有 agency 政策一字未動。
            ...(offenseLadderOn
              ? {
                offenseLadder: true,
                offenseColdTurn: offenseTurn?.stage === "cold",
                ...(heatOffenceRulesOn ? { offenceByEvent: true } : {}),
              }
              : {}),
            ...(photoMemoryFixOn ? { photoMemoryFix: true } : {}),
            ...(selfConsistencyOn ? { selfConsistency: true } : {}),
            // 這一場的關係列是別位角色的：逐字稿裡她的話可能是別位角色說的，這一輪不認
            // 「她自己講過的話」（沒有多的那一行、不做送出前檢查）。
            ...(selfConsistencyOn && threadProfileMismatch
              ? { ownWordsOff: true }
              : {}),
          },
      );
      responsePlan = chatPromptBundle.responsePlan;
      heatStage = chatPromptBundle.heatStage;
      // PRACTICE_SELF_CONSISTENCY：bundle 只在開關生效時帶 `ownWords`（關著是 undefined，
      // 下面每一處都走不到）。逐字稿兩邊說過的話只在 bundle 裡組一次，這裡直接用。
      const ownWordsNow = chatPromptBundle.ownWords ?? null;
      ownWordsLine = ownWordsNow?.line ?? null;
      selfDisownPreviousTerm = ownWordsNow
        ? ownWordsNow.previousDisownedTerm
        : null;
      selfConsistencySkipped = chatPromptBundle.selfConsistencySkipped ?? null;
      // conversation-agency-v1（Codex P1）：獨立於 responsePlan，replyStyle 關閉
      // 或角色沒有 mapping 時一樣有值。
      agencyDecision = chatPromptBundle.agencyDecision;
      // Phase 4.4 混合模型路由：條件與黑箱 runner 的 `--chat-model=mixed` 臂
      // 逐字相同（`chatModelFor`）。沒有 Anthropic key／沒有注入 callClaude
      // 就當作沒開（chat 本來就要求 DeepSeek key 才進得來，退路一定在）。
      // ── Phase 4.5a 刀 3：forced `read_only`＝她已經先去忙了、他又丟一個
      // 沒內容的東西。這一格**不打生成模型**：直接送一則「（已讀）」，
      // 守門鏈照走（白名單放行）。旗標 off／shadow 走不到（`applied` 恆 false）。
      const readOnlyTurn = (agencyMode === "on" &&
        agencyDecision?.applied === true &&
        agencyDecision.decision.forcedAct === "read_only") ||
        // Phase 5 WP6：階梯第二格走同一條路（不打模型、回「（已讀）」），
        // 但**不經** forcedAct——階梯不分難度，`allowsCheckOut` 對它不適用。
        offenseTurn?.stage === "read_only";
      readOnlyTurnServed = readOnlyTurn;
      // Phase 5 WP2 成本保險絲：`chatModelFor` **之前**先問今天燒掉多少
      // （一次 select）。燒斷＝這一輪強制走 DeepSeek，不是報錯（計畫 §7
      // 風險 1）；讀不到（`null`）一律當成沒燒斷，只有 `cost_fuse.ts` 記的
      // 那一行 warn。旗標關著時 `costFuseBudgetUsd` 是 null → 連 select 都不發。
      if (costFuseBudgetUsd !== null) {
        const spentUsdToday = await readSpentUsdToday(
          supabase,
          costFuseDay,
          () => {
            costFuseTimeout = "read";
          },
        );
        costFuseDegraded = spentUsdToday !== null &&
          shouldDegrade(spentUsdToday, costFuseBudgetUsd);
      }
      const useHaiku = !costFuseDegraded &&
        chatModelFor(
            chatModelRoutingFlag,
            agencyMode,
            agencyDecision,
            request.practiceMode,
            chatPromptBundle.situation,
            standardAgencyClassifierOn,
          ) === "haiku" &&
        !!claudeApiKey && !!deps.callClaude;
      // Phase 4.6 刀 2：重試那一發把改寫指令接在 bundle 後面當一則 user 訊息
      // （DeepSeek／Claude 兩條路徑同一份）；沒注入時就是 bundle 本身。
      //
      // PRACTICE_SELF_CONSISTENCY 送出前檢查命中時，重寫那一發也是同一個做法，帶的是
      // 固定的 `OWN_WORDS_REWRITE_INSTRUCTION`。兩種改寫不會同時出現：備份只在第一發
      // 通過 check_out 檢查之後才留。
      const messagesForAttempt = () =>
        checkOutRewrite
          ? [
            ...chatPromptBundle.messages,
            { role: "user" as const, content: checkOutRewrite },
          ]
          : selfDisownBackup
          ? [
            ...chatPromptBundle.messages,
            { role: "user" as const, content: OWN_WORDS_REWRITE_INSTRUCTION },
          ]
          : chatPromptBundle.messages;
      // ── PRACTICE_SELF_CONSISTENCY 送出前檢查（規格第 3 項）──────────────────
      // 她這一則通過**所有**既有守門與後處理之後，再看一眼：是不是把自己講過的詞說成
      // 他講的，或否認自己講過（`partnerDisownedOwnWords`）。命中就用既有的第二次機會
      // 重寫一次；整輪生成模型最多還是兩發，不會有第三發。
      //
      // 第一發那一句已經過了所有守門，留著當備份。重寫那一發逾時、出錯、空白、被任何
      // 既有守門擋下、又命中，或剩餘時間不夠再打一發，都送第一發——狀態碼、落帳、扣點
      // 跟沒有這道檢查時完全一樣（落帳的 RPC 在整個生成迴圈之後才發，參數裡沒有回覆
      // 文字）。這道檢查只會讓「她賴掉自己的話」那一句多等一發，不會把 200 變成別的。
      //
      // 期限：聊天路徑沒有整個請求的總期限，只有單發上限 `DEEPSEEK_TIMEOUT_MS` 和最多
      // `CHAT_GENERATION_ATTEMPTS` 發；App 的逾時就是照「單發上限 × 發數」估的
      // （`kPracticeSendMessageTimeout`）。重寫那一發守同一個總量：從生成迴圈開始算
      // `CHAT_GENERATION_ATTEMPTS × DEEPSEEK_TIMEOUT_MS`，剩不到 `MIN_ATTEMPT_BUDGET_MS`
      // 就不打；要打的話逾時是「單發上限」與「剩餘時間減 `DEADLINE_SAFETY_MARGIN_MS`」
      // 取小（後兩個常數跟提示、拆解卡的單發引擎共用，`single_shot.ts`）。
      // 開關關著時不讀時鐘。
      const chatGenerationDeadlineAtMs = ownWordsNow
        ? monotonicNow() + CHAT_GENERATION_ATTEMPTS * DEEPSEEK_TIMEOUT_MS
        : 0;
      /** 第一發那一句與它當時的旁路狀態；有值＝現在這一發是重寫。 */
      let selfDisownBackup: {
        reply: string;
        chatModelUsed: PracticeChatModel;
        stageDirectionRepairs: number;
        shapeTruncatedBubbles: number;
        readOnlyAllowedThisTurn: boolean;
        /** 重寫那一發的逾時。 */
        timeoutMs: number;
        /** 第一發賴掉的那個詞。 */
        term: string;
      } | null = null;
      /** 送第一發那一句：把它當時的旁路狀態一起還原，telemetry 講的才是送出去的那一句。 */
      const serveSelfDisownBackup = (
        outcome: NonNullable<typeof selfDisownOutcome>,
      ) => {
        const backup = selfDisownBackup!;
        reply = backup.reply;
        chatModelUsed = backup.chatModelUsed;
        stageDirectionRepairs = backup.stageDirectionRepairs;
        shapeTruncatedBubbles = backup.shapeTruncatedBubbles;
        readOnlyAllowedThisTurn = backup.readOnlyAllowedThisTurn;
        selfDisownOutcome = outcome;
        selfDisownSentTerm = backup.term;
      };
      /** 這一發的逾時：平常是單發上限；重寫那一發照剩餘時間夾。 */
      const attemptTimeoutMs = () =>
        selfDisownBackup ? selfDisownBackup.timeoutMs : DEEPSEEK_TIMEOUT_MS;
      const generateWithDeepSeek = () => {
        chatModelCalls.deepseek++;
        return deps.callDeepSeek({
          apiKey,
          messages: messagesForAttempt(),
          maxTokens: CHAT_MAX_TOKENS,
          temperature: CHAT_TEMPERATURE,
          timeoutMs: attemptTimeoutMs(),
        });
      };
      let lastError: unknown;
      for (let attempt = 1; attempt <= CHAT_GENERATION_ATTEMPTS; attempt++) {
        try {
          // Codex R1 P1-1 連帶修掉的既有漏洞：舊版把每一次生成直接寫進外層的
          // `reply`，守門（旁白／L4／內部標籤）在**最後一次** attempt 丟錯時，
          // `reply` 仍留著那段被拒絕的文字，`if (reply === null)` 因此不成立
          // ——被守門擋下來的內容照樣送出去。改成先收在 attempt 內的 `candidate`，
          // 每一道守門都過了才寫回 `reply`。
          let candidate: string;
          if (offenseBlockedTurn) {
            // Phase 5 WP6 第三格：她封鎖了。這一輪與之後每一輪都不打模型。
            candidate = BLOCKED_REPLY_TEXT;
          } else if (readOnlyTurn) {
            candidate = READ_ONLY_REPLY_TEXT;
          } else if (useHaiku && !chatModelFallback) {
            try {
              // max_tokens／temperature 與 DeepSeek 路徑同值（成本護欄：Claude
              // 這一輪不會比 DeepSeek 那一輪更長），system 走 `callClaude` 內建
              // 的 ephemeral cache_control。
              chatModelCalls.haiku++;
              candidate = await deps.callClaude!({
                apiKey: claudeApiKey!,
                model: CLAUDE_HAIKU_MODEL,
                messages: messagesForAttempt(),
                maxTokens: CHAT_MAX_TOKENS,
                temperature: CHAT_TEMPERATURE,
                timeoutMs: attemptTimeoutMs(),
                onUsage: addChatModelUsage,
                // Phase 4.5b 刀 B：system 的穩定前綴（人設／規則）另外掛一個
                // cache block。整段掛 cache 而每輪夾著當輪 plan／溫度／記憶時，
                // production 實測 21 輪全部 cache write、cache read 0。
                systemCachePrefix: chatPromptBundle.systemStable,
              });
              chatModelUsed = "haiku";
            } catch (e) {
              // PRACTICE_SELF_CONSISTENCY：重寫那一發失敗就送第一發，不退回 DeepSeek
              // 再打一發（那會是這一輪的第三發）。
              if (selfDisownBackup) throw e;
              // 逾時／4xx／5xx／解析失敗都退回 DeepSeek 同一輪重生，之後這一輪
              // 不再打 Claude（避免第二 attempt 又付一次同樣的失敗）。已經成功
              // 拿到過的 usage **不清掉**（那些 token 真的付了）。
              chatModelFallback = true;
              chatModelUsed = "deepseek";
              logWarn("practice_chat_model_fallback", {
                user: summarizeUser(user.id),
                attempt,
                error: getErrorMessage(e),
              });
              candidate = await generateWithDeepSeek();
            }
          } else {
            candidate = await generateWithDeepSeek();
          }
          // DeepSeek 偶爾在短/冒犯輸入下退回訓練分佈的簡體字，繁體鐵則守不住；
          // 其他 AI 輸出欄位（hint/debrief/temperature）都已過這道轉換，這裡補齊。
          candidate = toTraditionalChinese(normalizeLiteralNewlines(candidate));
          // Phase 4.7（4.6 Codex R1 抓到的舊缺口）：空白回覆沒有任何守門會攔，
          // 一發就 200 送出空訊息。當守門失敗重試；兩發都空走既有整輪失敗路徑。
          if (candidate.trim().length === 0) {
            throw new Error("chat_empty_reply");
          }
          rejectVisibleInternalLabelLeak(
            candidate,
            "chat_internal_label_leak",
            {
              // 第二刀 A 組：NPC 引用對話裡出現過的詞不是機制外洩。
              transcript: request.turns.map((turn) => turn.text).join("\n"),
              // style 層或 agency-only guidance 真的注入時才多攔 hidden heading
              // （旗標全關時兩者皆無，零改動）。
              // heat-response-v1：好感那一行真的寫進她的指令時，連它的標題一起攔（分數形
              // 「投入度 X/100」本來就攔）。走同一個重寫迴圈，不多一種模型呼叫。
              ...(responsePlan || agencyDecision?.applied || heatFeelingOn
                ? {
                  extraChineseLabels: [
                    ...(responsePlan || agencyDecision?.applied
                      ? REPLY_STYLE_HIDDEN_HEADINGS
                      : []),
                    ...(heatFeelingOn ? HEAT_RESPONSE_HIDDEN_HEADINGS : []),
                  ],
                }
                : {}),
              // 生活圈私訊引用（#166 主審 P2）與足跡記憶（PR-10）：這一輪真的注入了
              // herCircleOpening／herCircleFootprint 才多攔那幾個標籤；旗標關、沒帶或用不上時
              // 跟沒有這些功能時一字不差。
              // PR 7：換進來的兩個英文標籤（careStyle、subtextContract）也一樣，開著才多攔。
              ...(circleVisibleLabels.length > 0 || heatFeelingOn
                ? {
                  extraVisibleLabels: [
                    ...circleVisibleLabels,
                    ...(heatFeelingOn ? HEAT_RESPONSE_VISIBLE_LABELS : []),
                  ],
                }
                : {}),
            },
          );
          // 第二刀（Eric 2026-08-24 拍板）：NPC 可以反撩——尺度類按本輪熱度
          // （與 prompt 的 allowSpicyLevel 同源），同意權類永遠攔。
          rejectL4UnsafeVisibleText(candidate, "chat_l4_unsafe", {
            fieldClass: "strict",
            spicyAllowed: assistedMode && request.practiceMode === "game" &&
              evaluateGameFsm({
                  turns: request.turns,
                  temperatureScore: currentTemperature ??
                    difficultyStartTemperature,
                  familiarityScore: currentFamiliarity ?? 0,
                  partnerMood: promptPartnerState?.mood ?? null,
                  ...gameFsmOptions,
                }).spicyLevel === "L3",
          });
          // 括號旁白：style 層才會出現（run3–run5 量到 1–5%）；修補優先，
          // 整段剝到空才丟 chat_stage_direction 重試。
          // Phase 4.5a 刀 2（Codex R1 P1-1 收緊）：白名單只給**這一輪真的被
          // 授權**回已讀的格——planner 的 `readOnlyAllowed`（挑戰／Game 的收尾
          // 格或連續越界）或 forced `read_only`。舊版只看 `agencyMode === "on"`，
          // 等於 beginner／easy 的模型自己吐一句「（已讀）」也照樣放行。
          // 其餘一律 false ＝走既有旁白修補／重試，也不會記 readOnlyReply。
          const allowReadOnly = agencyMode === "on" &&
            (responsePlan?.readOnlyAllowed === true || readOnlyTurn);
          readOnlyAllowedThisTurn = allowReadOnly;
          // Phase 5 WP6：「（已封鎖）」是 server 自己送的固定字串，同一套白名單
          // 規則（只有這一輪、只有整則恰好等於才放行）。
          const allowBlocked = offenseBlockedTurn === true;
          // Codex R2 P1-3：agency on 時**不論有沒有 `responsePlan`** 都要跑這道
          // 守門——旗標分臂（agency on ＋ reply-style off）時模型自己吐一句
          // 「（已讀）」原本會整段漏過去。off 路徑維持「只在有 plan 時跑」，
          // 逐位元組不變。
          if (
            (responsePlan || agencyMode === "on") &&
            hasStageDirection(candidate, allowReadOnly, allowBlocked)
          ) {
            stageDirectionRepairs++;
            candidate = stripStageDirections(
              candidate,
              "chat_stage_direction",
              allowReadOnly,
              allowBlocked,
            );
          }
          // Phase 3.3 `truncate` 臂：她第一則就是問句時只留第一則（結構判斷，
          // 見 truncateAgencyShape）。放在最後一道後處理，`reply` 就地覆寫，
          // 所以 commit、classifier、hint／debrief 與回應 body 拿到的都是
          // 截斷後的文字。不重試、不再打模型。
          //
          // R1（Codex 精確性項目 3）既有優先權的界線：
          //   越界（boundary）、早／成熟邀約、記憶衝突那些輪次**進不來**——
          //   `computeAgencyDecision`（turn_response_plan.ts）只在 planner 判
          //   `situation === "neutral"` 時保留決策，其餘一律清成
          //   `situation: null` → `applied=false` → `truncateAgencyShape` 直接
          //   放行。唯一會落在 neutral 卻仍有既有優先權的是 Game FSM 的修復
          //   優先／現實旗標（`policyStanceFor` 只把 stance 拉到 cautious），
          //   所以那一輪用 bundle already 算好的 `gameFsmPriority` 關掉截斷。
          if (
            agencyShapeExperiment === "truncate" &&
            !chatPromptBundle.gameFsmPriority
          ) {
            const truncated = truncateAgencyShape(candidate, agencyDecision);
            candidate = truncated.text;
            shapeTruncatedBubbles = truncated.dropped;
          }
          // heat-response-v1（主審第 1 輪 P1）：好感標題在所有文字修補做完之後再看一次。
          // 「聊到現在，\n（微笑）你對他的好感」前面那一道看不出來，旁白移掉之後才接回來。
          // 跟前面那一道同一個錯誤碼、同一條路：第一發命中就用既有的第二發重寫，第二發還
          // 命中就整輪失敗（不送出去）。不多一種模型呼叫，上限還是兩發。
          // PR 7：「你對他好奇的時候」那個標題、careStyle／subtextContract 兩個標籤也在這裡
          // 再看一次。
          if (
            heatFeelingOn &&
            (hasChineseLabel(
              candidate,
              HEAT_RESPONSE_HIDDEN_HEADINGS,
              request.turns.map((turn) => turn.text).join("\n"),
            ) ||
              hasVisibleLabel(
                candidate,
                HEAT_RESPONSE_VISIBLE_LABELS,
                request.turns.map((turn) => turn.text).join("\n"),
              ))
          ) {
            throw new Error("chat_internal_label_leak");
          }
          // Phase 4.5g：forced `check_out` 的結構後檢查（見
          // `checkOutStructuralViolation`）。放在**所有**守門與後處理之後，
          // 檢查的就是真的要送出去的那串字。機制與 Phase 3.1 同一套：第一發
          // 命中就用既有的第二發重試同一份 bundle（不加第三次呼叫），第二發
          // 仍命中就留著送出（fail-open，只記 telemetry）——那一輪的形狀再差
          // 也比 500 好。旗標 off／shadow 走不到（`applied` 恆 false）。
          //
          // Phase 4.6 刀 2：第二發不再原樣重送——把第一發命中的具體項目對成
          // 改寫指令注入（`checkOutRewriteInstruction`）。
          const checkOutViolations = checkOutStructuralViolations(
            agencyDecision,
            candidate,
          );
          if (checkOutViolations.length > 0) {
            if (attempt < CHAT_GENERATION_ATTEMPTS) {
              checkOutRetried = true;
              checkOutRewrite = checkOutRewriteInstruction(
                checkOutViolations,
              );
              throw new Error("chat_agency_check_out_shape");
            }
            // PRACTICE_SELF_CONSISTENCY：重寫那一發形狀不合格就送第一發（第一發過了這道
            // 檢查才會有備份）。走下面 catch 的備份分支。
            if (selfDisownBackup) {
              throw new Error("chat_agency_check_out_shape");
            }
            checkOutStructuralFailed = true;
          }
          // PRACTICE_SELF_CONSISTENCY 送出前檢查：跟上面的結構後檢查同一個位置，看的就是
          // 真的要送出去的那串字。server 自己送的固定字串（已讀、已封鎖）不看。
          if (ownWordsNow && !offenseBlockedTurn && !readOnlyTurn) {
            // 同一個判斷，順便留下是哪個詞（規格第 5 項評分器那一行要用，不再比第二次）。
            const disownedTerm = partnerDisownedTerm(
              candidate,
              ownWordsNow.history,
            );
            const disowned = disownedTerm !== null;
            if (selfDisownBackup) {
              // 這一發是重寫。又命中就送第一發；乾淨就送這一發。
              if (disowned) {
                serveSelfDisownBackup("kept_first_still_disowned");
              } else {
                reply = candidate;
                selfDisownOutcome = "rewritten";
              }
              break;
            }
            if (disownedTerm !== null) {
              // 下面除了「留備份、再打一發」以外，每一條都是照送這一則。
              selfDisownSentTerm = disownedTerm;
              if (attempt >= CHAT_GENERATION_ATTEMPTS) {
                // 第一發被既有守門丟掉了，這已經是第二發：不再打，照送並留紀錄。
                selfDisownOutcome = "kept_first_no_attempt";
              } else {
                const remainingMs = chatGenerationDeadlineAtMs - monotonicNow();
                if (
                  chatPromptChars(chatPromptBundle.messages) +
                      OWN_WORDS_REWRITE_INSTRUCTION.length >
                    CHAT_PROMPT_MAX_CHARS
                ) {
                  // 重寫那一發（原指令＋固定的重寫指令）會超過指令上限：不重寫、照送。
                  selfDisownOutcome = "kept_first_prompt_budget";
                } else if (remainingMs >= MIN_ATTEMPT_BUDGET_MS) {
                  // 還不知道送哪一則：重寫乾淨就沒有，送回第一發時由 `serveSelfDisownBackup` 補上。
                  selfDisownSentTerm = null;
                  selfDisownBackup = {
                    term: disownedTerm,
                    reply: candidate,
                    chatModelUsed,
                    stageDirectionRepairs,
                    shapeTruncatedBubbles,
                    readOnlyAllowedThisTurn,
                    timeoutMs: Math.min(
                      DEEPSEEK_TIMEOUT_MS,
                      remainingMs - DEADLINE_SAFETY_MARGIN_MS,
                    ),
                  };
                  continue;
                } else {
                  selfDisownOutcome = "kept_first_no_time";
                }
              }
            }
          }
          reply = candidate;
          break;
        } catch (e) {
          // PRACTICE_SELF_CONSISTENCY：重寫那一發失敗（逾時、出錯、空白、被既有守門擋下）
          // ＝送第一發那一句，這一輪照常 200。不寫 `lastError`：這不是整輪失敗。
          if (selfDisownBackup) {
            logWarn("practice_chat_self_disown_rewrite_failed", {
              user: summarizeUser(user.id),
              attempt,
              error: getErrorMessage(e),
            });
            serveSelfDisownBackup("kept_first_rewrite_failed");
            break;
          }
          lastError = e;
          logWarn("practice_chat_chat_generation_attempt_failed", {
            user: summarizeUser(user.id),
            attempt,
            error: getErrorMessage(e),
          });
        }
      }
      if (reply === null) {
        throw lastError instanceof Error
          ? lastError
          : new Error("chat_generation_failed");
      }
    } catch (e) {
      logWarn("practice_chat_generation_failed", {
        user: summarizeUser(user.id),
        mode: "chat",
        personaId: request.profile.personaId,
        difficulty: request.profile.difficulty,
        error: getErrorMessage(e),
        // Codex R2 P2：整輪最後失敗時 `practice_chat_succeeded` 不會印，付掉的
        // Claude 錢就從單輪 telemetry 消失了；成本欄位補在失敗事件上。旗標不是
        // mixed 時整組 key 不存在（flag-off golden 不動）。
        ...(chatModelRoutingOn
          ? {
            chatModelCalls,
            // Codex R1 P2：降級之後 DeepSeek 又失敗時，`practice_chat_succeeded`
            // 不會印，`costFuseDegraded` 就從這一輪的觀測消失了——「保險絲燒斷
            // 之後失敗率有沒有變」會被低估。成功事件有的 key 這裡也要有。
            //
            // 這個事件印在 chat 的 `finally`（累加）**之前**，所以這裡只看得到
            // 讀逾時；寫逾時只會出現在 `practice_chat_succeeded`。
            ...(costFuseDegraded ? { costFuseDegraded: true } : {}),
            ...(costFuseTimeout ? { costFuseTimeout } : {}),
            ...(chatModelUsage ? { chatModelUsage } : {}),
          }
          : {}),
      });
      return jsonResponse({ error: "practice_generation_failed" }, 500);
    } finally {
      // Phase 5 WP2：本輪付掉的 Anthropic 錢累加進今日。放在 `finally` 是因為
      // 整輪失敗（500）那條路一樣付了錢——Codex R2 P2 當初把 `chatModelUsage`
      // 補進失敗事件是同一個理由。
      if (costFuseBudgetUsd !== null) await flushAnthropicSpend();
    }

    const commitLearningParams = {
      p_practice_mode: request.practiceMode,
      // standard 模式一律 null：client 溫度值本就被 RPC 忽略（非 beginner 存
      // NULL）。beginner 由 ledger 權威值驅動；ledger 建檔前 fallback 為
      // client 攜帶值（續聊保溫）→ 難度起始值。
      p_temperature_score: currentTemperature,
      p_familiarity_score: currentFamiliarity,
      p_partner_mood: trustedPartnerState?.mood ?? null,
      p_partner_inner_thought: trustedPartnerState?.innerThought ?? null,
    };
    const { data: commitData, error: commitError } = freeTrialEnforced
      ? await supabase.rpc("commit_practice_chat_free_trial_turn", {
        p_user_id: user.id,
        p_session_id: request.sessionId,
        p_max_replies: MAX_AI_REPLIES,
        ...commitLearningParams,
        p_total_limit: PRACTICE_FREE_TRIAL_TOTAL,
        p_daily_limit: PRACTICE_FREE_TRIAL_DAILY,
      })
      : await supabase.rpc("commit_practice_chat_turn", {
        p_user_id: user.id,
        p_session_id: request.sessionId,
        p_charge_quota: !accountIsTest,
        p_max_replies: MAX_AI_REPLIES,
        ...commitLearningParams,
      });
    if (commitError) {
      const trialBlock = practiceFreeTrialBlockFromError(commitError.message);
      if (trialBlock) {
        // 同時開場才會走到這裡：預判時還有名額，結算時被另一場用掉了。
        logInfo("practice_free_trial_blocked_at_commit", {
          user: summarizeUser(user.id),
          block: trialBlock,
        });
        return jsonResponse(
          buildPracticeFreeTrialPayload({
            block: trialBlock,
            sub,
            monthlyLimit: limits.monthly,
            dailyLimit: limits.daily,
            nextResetAt: evaluatePracticeFreeTrial(
              [],
              deps.now?.() ?? new Date(),
            ).nextResetAt,
          }),
          429,
        );
      }
      const mapped = mapLedgerError(commitError.message);
      logWarn("practice_chat_commit_failed", {
        user: summarizeUser(user.id),
        error: commitError.message,
      });
      return jsonResponse({ error: mapped.error }, mapped.status);
    }
    const commitRow = Array.isArray(commitData) ? commitData[0] : commitData;
    const newAiCount = (commitRow?.new_ai_count as number | undefined) ?? 0;
    const didCharge = (commitRow?.did_charge as boolean | undefined) ?? false;
    const deducted = didCharge ? PRACTICE_QUOTA_COST : 0;
    // Phase 3.8：planner 強制她問他一件事 → 這場黏住不再強制。
    // PRACTICE_SELF_CONSISTENCY 開著時，她這一則自己問到他的事也算（agency 這輪
    // 有介入＝她在追問他丟的那個詞，不算），因為她剛問過而讓掉強制的那一輪也算；
    // 關著時跟接線前同一個布林。
    const askedAboutUserThisTurn = responsePlan?.askUserFocus !== undefined ||
      (selfConsistencyOn &&
        (responsePlan?.askSkippedForHerQuestion === true ||
          partnerAskedAboutUser(
            reply ?? "",
            agencyDecision?.applied === true,
          )));

    let temperature: LearningJudgement | null = null;
    /**
     * PRACTICE_SELF_CONSISTENCY（規格第 5 項）這一輪有沒有觸發、是哪一種。觸發＝她送出去的
     * 這一則，或她的上一則，把自己先說的詞當成他講的。只在有分數的模式、這一輪有認她自己
     * 的話時才看（開關沒生效、指令貼近上限退回、換了角色都不看：`threadProfileMismatch`
     * 那一輪逐字稿裡她的話可能是別位角色說的，一律不觸發）。觸發只做一件事：評分器的
     * user 訊息尾端多一行；分數、心情、落帳的算法都不看它。
     */
    let selfMixupTrigger: "this_turn" | "previous" | "both" | null = null;
    // Phase 5 WP6：封鎖輪一支模型都不打，逐輪分類器也不例外。
    if (assistedMode && currentTemperature !== null && !offenseBlockedTurn) {
      let selfMixupTerm: string | null = null;
      if (selfConsistencyOn && !threadProfileMismatch) {
        // 指令那一份沒算過她上一則（他這一則已經引用她的話時不算）才在這裡算一次。
        const previousTerm = selfDisownPreviousTerm === undefined
          ? partnerDisownedTermInPreviousReply(request.turns)
          : selfDisownPreviousTerm;
        selfMixupTerm = selfDisownSentTerm ?? previousTerm;
        selfMixupTrigger = selfDisownSentTerm !== null
          ? previousTerm !== null ? "both" : "this_turn"
          : previousTerm !== null
          ? "previous"
          : null;
      }
      try {
        temperature = await judgeLearningState({
          deps,
          apiKey,
          supabase,
          userId: user.id,
          sessionId: request.sessionId,
          currentTemperature,
          currentFamiliarity: currentFamiliarity ?? 0,
          currentPartnerState: trustedPartnerState,
          request,
          reply,
          replyStyle: replyStyleProfile,
          ...(scorePremiseGate ? { scorePremiseGate: true } : {}),
          // conversation-agency-v1 Phase 2：coherence／delta cap 只在旗標
          // ≠ off 時生效；unresolvedCount 用這一輪已經算好的 agency 證據
          // （不重算，避免跟 prompt 用的證據分岔）。
          agencyMode,
          agencyEvidenceUnresolvedCount:
            agencyDecision?.decision.evidence.unresolvedCount ?? 0,
          agencyEvidenceRepeatedExactToken:
            agencyDecision?.decision.evidence.repeatedExactToken ?? false,
          agencyColdReturn:
            agencyDecision?.decision.forcedAct === "cold_return",
          // PR #88 D：她只回已讀、或冒犯階梯冷回的那一輪不加分。
          agencyReadOnly: readOnlyTurnServed,
          agencyOffenseCold: offenseTurn?.stage === "cold",
          ...(selfConsistencyOn ? { selfConsistency: true } : {}),
          ...(selfMixupTerm !== null ? { selfMixupTerm } : {}),
          // Phase 3.5：跟 chat prompt 同一份記憶／貼文餵分類器（旗標 off 不用）。
          memorySummary: promptMemorySummary,
          herRecentMoments: classifierHerMoments,
          herCircleFootprintLines: classifierFootprintLines,
          circleFootprintInjected: herCircleFootprintBlock !== null,
          ...(heatScoringOn ? { heatScoring: true, sessionTurns } : {}),
          // PR 7：她上一則真的探過，才看他有沒有接穩；不知道就當沒探過。
          ...(heatFeelingOn ? { probe: { answering: herLastProbed } } : {}),
          ...(heatFeelingOn && threadProfileMismatch
            ? { heatOtherCharacter: true }
            : {}),
        });
      } catch (e) {
        const mapped = mapLedgerError(getErrorMessage(e));
        logWarn("practice_chat_learning_not_ready", {
          user: summarizeUser(user.id),
          error: getErrorMessage(e),
        });
        return jsonResponse({ error: mapped.error }, mapped.status);
      }
      // Phase 5 WP6：逐輪分類器的 boundary 就是階梯的「下一輪補記」來源。
      offenseClassifierOverstep =
        temperature?.classification.boundary === "overstep";
    }

    // heat-response-v1：這一輪判完之後的升溫紀錄與畫面原因。開關關著整個是 null。
    const heatAfter = heatFeelingOn && temperature
      ? heatStateAfterTurn({
        judgement: temperature,
        stored: storedProbe,
        fallbackMood: trustedPartnerState?.mood ?? null,
        move: responsePlan?.heat?.move ?? null,
        wasRepairing: heatBefore?.state.repairing === true,
        stage: heatStage,
        request,
        carriedSince,
      })
      : null;

    if (request.practiceMode === "game" && temperature) {
      // 必須走 ForLedger 版：漏帶 inviteStage 會讓 ledger 記下錯的速約階梯，
      // 而 effectiveGameFsmSnapshot 會拿它蓋掉 hint 端算對的那個。
      const snapshot = evaluateGameFsmForLedger({
        turns: request.turns,
        temperatureScore: temperature.score,
        familiarityScore: temperature.familiarityScore,
        partnerMood: temperature.partnerState?.mood ??
          trustedPartnerState?.mood ?? null,
        classification: temperature.classification,
        ...gameFsmOptions,
      });
      await persistGameStateFailOpen({
        supabase,
        userId: user.id,
        sessionId: request.sessionId,
        gameState: buildNextGameState({
          previous: ledgerGameState,
          snapshot,
          now: deps.now?.(),
          ...(heatScoringOn
            ? {
              interviewStretches: interviewStretches(
                request.turns,
                sessionTurns,
              ),
              // 對話涵蓋整場時照重數的段數記：開關中途才打開，舊帳的句數不會被當成段數。
              // 另一個請求先落了帳（回傳的輪數跟一開始讀到的對不上）就不直接採用：這邊
              // 的 `sessionTurns` 是照舊輪數推的，會把已經記下的那一段蓋成 0（主審 P2）。
              ...(coversSession(request.turns, sessionTurns) &&
                  newAiCount === ledger.aiCount + 1
                ? { interviewStretchesWhole: true }
                : {}),
            }
            : {}),
        }),
      });
    }

    if (assistedMode && temperature) {
      const inviteMaturity = inviteMaturityFromLearningScores({
        temperatureScore: temperature.score,
        familiarityScore: temperature.familiarityScore,
        partnerMood: temperature.partnerState?.mood ?? null,
      });
      if (inviteMaturity) {
        await upsertRelationshipThreadFailOpen({
          supabase,
          params: buildRelationshipThreadRpcParams({
            userId: user.id,
            visibleThreadId,
            profileId: request.profile.girl.profileId,
            practiceMode: request.practiceMode,
            relationshipScore: inviteMaturity.score,
            temperatureScore: temperature.score,
            familiarityScore: temperature.familiarityScore,
            partnerState: temperature.partnerState ?? trustedPartnerState,
            inviteStage: inviteMaturity.stage,
            memorySummary: null,
            aiTurnCount: newAiCount,
            // Codex round-2 P1-4：RPC 整包覆寫 recent_facts，所以要以讀回來的
            // 那一份為底，不能從零重建（不然別的功能／未來版本寫進去的 key
            // 每一輪都會被靜默清掉）。
            existingRecentFacts: relationshipThreadState?.recentFacts ?? null,
            // Codex round-1 P1-a：保留未知 key 只在 agency 旗標 ≠ off 時生效，
            // 旗標關著的 thread payload 必須跟 main 逐字相同（從零重建）。
            agencyMode,
            // reply-style-v1：她這輪的 act 與「明確拒絕過」進 recent_facts。
            // 旗標關（或角色沒 mapping）＝不算新狀態，但既有狀態原樣帶回——
            // RPC 是整包覆寫 recent_facts，省略就等於「關旗標即清空」（Codex R2）。
            // 從沒開過旗標的 thread 沒有狀態＝payload 與接線前逐字相同。
            // heat-response-v1 開著：起點換成 `heatBefore`（上一場的拒絕不帶過來、對話裡
            // 看得到的拒絕照算），再看她這一則真的說了什麼；這一輪沒有計畫也照樣推進邀約
            // 與回暖那幾格。開關關著走下面原本那兩條，寫回去的 JSON 逐字不變。
            replyStyleState: heatAfter && heatBefore
              ? nextReplyStyleState(heatBefore.state, responsePlan, {
                probe: heatAfter.probe,
                // Game 沒有這一階：存檔裡原本那一階原樣留著，換回新手時接得上。
                stage: heatStage ?? heatBefore.state.stage,
                repairing: heatAfter.repairing,
                reply: reply ?? "",
                turns: request.turns,
                session: heatSessionKey(request.sessionId),
                before: heatBefore.before,
              })
              : responsePlan
              ? nextReplyStyleState(
                relationshipThreadState?.styleState ?? null,
                responsePlan,
              )
              : relationshipThreadState?.styleState ?? undefined,
            // heat-response-v1：「以後也不要約」寫在整段關係上，她自己開口約、明白改口或
            // 直接答應才拿掉。開關關著整個不傳：已經有的那一格照基準原樣留著。
            ...(heatAfter && heatBefore
              ? {
                inviteStopped: inviteStoppedAfterGuardedReply(
                  heatBefore.inviteStopped,
                  request.turns,
                  reply ?? "",
                ),
              }
              : {}),
            // PR 7：他說過不要這樣考他。只會從沒有變成有；開關關著整個不傳，已經有的那一格
            // 照基準原樣留著（agency `on` 時跟其他不認識的 key 一樣帶回去）。
            ...(probeStopped ? { probeStopped: true } : {}),
            // conversation-agency-v1：同一條規則。旗標關或 shadow＝不算新狀態，
            // 既有狀態原樣帶回（RPC 整包覆寫 recent_facts，省略等於清空）。
            // Phase 2：分類器讀了她這一輪實際生成文字後回報的 coherence／
            // aiChallengedThisTurn 一起餵進去（agencyDeltaCapActive 判斷同
            // 一支旗標；旗標 off 時 temperature.classification 沒有這兩個
            // 欄位，agencyClassifierSignal 為 null，退回純結構近似）。
            // Codex round-2 P0-3：旗標 off／shadow 時**一個 agency key 都不寫**。
            // 舊版在這兩種模式下會退回 `relationshipThreadState?.agencyState`
            // 再原樣寫回去，等於「這個 row 一旦有過 agency 狀態，旗標關了也
            // 會被重新寫進 payload」——`main` 不認識這個 key，從零重建時會丟掉
            // 它，所以有殘留狀態的 row 不可能 byte-identical。
            // Codex round-1（新項）P1-1：舊版的閘門是 `agencyDecision?.applied`，
            // 而 `applied` 只在「這一輪真的有介入」時為 true。修復路徑（有效短答、
            // 分類器判 connected、一般分享／問句）**恰好都是 applied=false**，
            // 所以 `nextConversationAgencyState()` 裡寫好的 `priorChallengeIssued`
            // 歸零在正式 handler 永遠跑不到，舊 episode 的質疑旗標會一路污染下去。
            // 改成「旗標 on 就一定推進狀態」：`applied` 從此純粹是 telemetry 上
            // 「有沒有注入 guidance」的意思，不再兼任狀態機的閘門。
            conversationAgencyState: agencyMode !== "on"
              ? undefined
              : agencyDecision
              ? nextConversationAgencyState(
                relationshipThreadState?.agencyState ?? null,
                agencyDecision.decision,
                {
                  coherence: temperature.classification.coherence,
                  aiChallengedThisTurn:
                    temperature.classification.aiChallengedThisTurn,
                } satisfies AgencyClassifierSignal,
                // Phase 3.8：這一輪 planner 強制她問他一件事 → 這場黏住不再強制。
                // PRACTICE_SELF_CONSISTENCY：她自己問到他的事也算。
                askedAboutUserThisTurn,
                offenseStateFor(),
              )
              : relationshipThreadState?.agencyState ?? undefined,
          }),
        });
        assistedStateWritten = true;
      }
    }

    // ── Phase 4.5b：standard 模式的每輪 agency 分類器 ＋ 狀態持久化 ────────
    // 旗標關著時整段不跑（messages／response／rpc／telemetry 四面與接線前逐位
    // 元組相同）。**同步跑**：`practice_chat_succeeded` 要帶這一輪的分類器欄位，
    // 丟進既有的 `waitUntil` 背景慣例就趕不上這一行（那條慣例只服務「回應之後
    // 才寫」的 ai_logs 持久化）。耗時記進 `standardClassifierDurationMs`。
    let standardAgency: StandardAgencyJudgement | null = null;
    /** Codex R2 P2：RPC 真的回成功才是 true（fail-open 的呼叫可能寫失敗）。 */
    let standardStatePersisted = false;
    /** Phase 5 WP6：封鎖輪連精簡分類器都不打。 */
    const runStandardClassifier = standardAgencyClassifierOn &&
      !offenseBlockedTurn;
    /**
     * Phase 5 WP6：階梯狀態每一輪都要落地，但既有兩條寫入路徑各自有前提
     * （assisted 要有 temperature、standard 要 4.5b 旗標，封鎖輪兩者都被跳過）。
     * 走不到既有寫入時借這一次 upsert **只寫狀態**（不打任何模型）。
     * 已經封鎖過的輪次不寫——狀態本來就沒有變化。
     */
    const offenseStateWriteOnly = offenseTurn !== null &&
      !offenseTurn.wasBlocked && !runStandardClassifier &&
      !assistedStateWritten;
    if (runStandardClassifier || offenseStateWriteOnly) {
      if (runStandardClassifier) {
        standardAgency = await judgeStandardAgencyFailOpen({
          deps,
          apiKey,
          userId: user.id,
          request,
          reply,
          memorySummary: promptMemorySummary,
          herRecentMoments: classifierHerMoments,
          herCircleFootprintLines: classifierFootprintLines,
          ...(selfConsistencyOn ? { selfConsistency: true } : {}),
          // Phase 5 WP6：旗標開著時精簡分類器多問一個 boundary（standard 也
          // 要有階梯的分類器補記來源）；未設時 prompt 與 schema 逐位元組不變。
          offenseLadder: offenseLadderOn,
          // PR 9：回應打開時，越界的例子跟新手、Game 寫同一份。
          ...(heatOffenceRulesOn ? { offenceExamples: true } : {}),
        });
        // Phase 5 WP6：與逐輪分類器同一條規則（`overstep` 才 +1，`pushy` 不算；
        // 分類器失敗／缺欄位＝不補分）。
        offenseClassifierOverstep =
          standardAgency.classification?.boundary === "overstep";
      }
      // Codex R1 P1-1 ＋ R2 P1：讀取失敗或 profile 不符時**完全跳過** thread
      // 寫入——那一列可能是別的角色的，這條路徑沒有任何一個欄位算得出正確的
      // 值。分類器照跑、telemetry 照記，只是這一輪的狀態不落地。
      if (agencyDecision && threadStateSkipReason === null) {
        standardStatePersisted = await upsertRelationshipThreadFailOpen({
          supabase,
          params: buildRelationshipThreadRpcParams({
            userId: user.id,
            visibleThreadId,
            profileId: request.profile.girl.profileId,
            // RPC 的 `ON CONFLICT DO UPDATE` 對 `practice_mode`／
            // `relationship_score`／`temperature_score`／`familiarity_score`
            // 是 `= EXCLUDED`（**不是** COALESCE），所以既有 row 的值一律原樣
            // 帶回，不然 standard 一輪就會把 beginner 累積的分數與模式清掉。
            // `partner_*`／`invite_stage`／`memory_summary` 是 COALESCE，帶回
            // 既有值與不覆寫等價，一起帶著是為了讓「原樣帶回」是一條規則而不是
            // 逐欄位的例外表。沒有既有 row 時建立一列 mode `standard`、分數留空
            // 的 thread——後續 beginner 的 `resolveLearningSeed` 對 null 分數有
            // 既有退路（ledger 未建檔 → client seed → 難度起始值）。
            // Codex R2 U：`practice_mode` 在 migration 是 `NOT NULL DEFAULT
            // 'standard'`（`migration_source_test.ts` 釘住），而唯一的 writer
            // （這支 RPC）只收三個合法值——所以讀回來的 `practiceMode` 不可能是
            // null。`?? "standard"` 只是「這個 thread 還沒有列」的那條路。
            // Phase 5 WP6：階梯借這條路只寫狀態時，這個 thread 可能還沒有列
            // （封鎖發生在第一輪就會這樣）；用本輪模式建列比硬寫 "standard" 準。
            practiceMode: relationshipThreadState?.practiceMode ??
              request.practiceMode ?? "standard",
            relationshipScore: relationshipThreadState?.relationshipScore ??
              null,
            temperatureScore: relationshipThreadState?.temperatureScore ?? null,
            familiarityScore: relationshipThreadState?.familiarityScore ?? null,
            partnerState: relationshipThreadState?.partnerState ?? null,
            inviteStage: relationshipThreadState?.inviteStage ?? null,
            memorySummary: relationshipThreadState?.memorySummary ?? null,
            aiTurnCount: newAiCount,
            existingRecentFacts: relationshipThreadState?.recentFacts ?? null,
            agencyMode,
            // standard 不推進 style 狀態（它不讀 styleState，`priorDecline`
            // 規格上恆為 false）。**刻意不傳 `replyStyleState`**（Codex R1 U2）：
            // `parseReplyStyleState` 是重建而不是原樣回傳，parse 後再寫回去會把
            // `replyStyle` 裡本檔不認識的巢狀 key 靜默清掉。省略這個參數時
            // `existingRecentFacts` 的原始 `replyStyle` 物件會原封不動穿過去。
            // 與 beginner 同一支狀態機；分類器失敗時訊號傳 null＝退回純結構
            // 近似（`AgencyClassifierSignal` 的既有契約）。
            conversationAgencyState: nextConversationAgencyState(
              relationshipThreadState?.agencyState ?? null,
              agencyDecision.decision,
              standardAgency?.classification
                ? {
                  coherence: standardAgency.classification.coherence,
                  aiChallengedThisTurn:
                    standardAgency.classification.aiChallengedThisTurn,
                } satisfies AgencyClassifierSignal
                : null,
              askedAboutUserThisTurn,
              offenseStateFor(),
            ),
          }),
        });
      }
    }

    /** Phase 5 WP6：這一輪最終落地的階梯狀態（旗標未設＝null）。 */
    const offenseFinal = offenseStateFor();
    logInfo("practice_chat_succeeded", {
      user: summarizeUser(user.id),
      mode: "chat",
      aiTurnCount: newAiCount,
      personaId: request.profile.personaId,
      difficulty: request.profile.difficulty,
      // 認識管道只記 id（allowlisted 常數，無使用者內容），供分佈與一致性觀測。
      acquaintanceOriginId: acquaintanceOrigin.id,
      costDeducted: deducted,
      // ── PR 6 無逐字稿觀測：只有 enums／數字／布林，不記 user 文字、
      // 女孩回覆或完整 prompt（innerThought 是生成文字，刻意不記）。──
      practiceMode: request.practiceMode ?? "standard",
      roundIndex: newAiCount,
      // sessionId 是 client 自由字串 → 照 user id 慣例截斷後才進 log，
      // 供「同一場」跨輪關聯（同 session 首回合＝ledgerExisted:false 那筆）。
      session: summarizeUser(request.sessionId),
      // seedSource／familiaritySeedSource＝本回合兩個分數各自的實際讀取層
      // （thread 承接的新場：首回合 relationship_thread、之後 ledger 是
      // 正常型態；偏離此型態才算「同一場 seed source 不穩定」）。
      seedSource: learningSeed.source,
      familiaritySeedSource: learningSeed.familiaritySource,
      ledgerExisted: ledger.exists,
      temperatureBefore: currentTemperature,
      temperatureAfter: temperature?.score ?? null,
      temperatureDelta: temperature?.delta ?? null,
      familiarityBefore: currentFamiliarity,
      familiarityAfter: temperature?.familiarityScore ?? null,
      familiarityDelta: temperature?.familiarityDelta ?? null,
      classification: temperature
        ? {
          connection: temperature.classification.connection,
          impact: temperature.classification.impact,
          testHandling: temperature.classification.testHandling,
          boundary: temperature.classification.boundary,
          hintAlignment: temperature.classification.hintAlignment,
          partnerMood: temperature.classification.partnerMood,
          // Codex round-1 P1-b：旗標 off 時分類器根本沒判這兩個欄位，
          // telemetry 就不該有這兩個 key（舊版填 "connected"／false，等於
          // 旗標關著的 log 也多出兩個欄位，跟 main 對拍不一樣）。
          ...(temperature.classification.coherence !== undefined
            ? {
              coherence: temperature.classification.coherence,
              aiChallengedThisTurn:
                temperature.classification.aiChallengedThisTurn ?? false,
            }
            : {}),
        }
        : null,
      // Phase 4.4：混合模型路由旗標開著才有這幾個 key（未設／off／亂填時
      // 整組不存在，flag-off golden 一個位元都不動）。`chatModelCalls` 是整輪
      // 每支模型真的被呼叫幾次（守門重試也算），`chatModelUsage` 是所有成功
      // Claude 呼叫的累加，`chatModel` 是最終採用的那一支。每日預算刻意不做，
      // 成本看 Anthropic console。
      ...(chatModelRoutingOn
        ? {
          // Phase 4.5a 刀 3：forced `read_only` 那一輪一支模型都沒打。
          chatModel: noModelCalled() ? "none" : chatModelUsed,
          chatModelCalls,
          ...(chatModelFallback ? { chatModelFallback: true } : {}),
          // Phase 5 WP2：保險絲把這一輪強制扳回 DeepSeek 時才有這個 key
          // （保險絲關著／還沒燒斷時整個 key 不存在，routing golden 不動）。
          ...(costFuseDegraded ? { costFuseDegraded: true } : {}),
          // Codex R2 P1：保險絲的 DB 呼叫逾時（讀／寫）才有這個 key。
          ...(costFuseTimeout ? { costFuseTimeout } : {}),
          ...(chatModelUsage ? { chatModelUsage } : {}),
        }
        : {}),
      // PRACTICE_PHOTO_MEMORY_FIX 生效才有這個 key（未設／agency 沒開時整個 key
      // 不存在，flag-off golden 一個位元都不動）。
      ...(photoMemoryFixOn ? { photoMemoryFix: true } : {}),
      // PRACTICE_SELF_CONSISTENCY 生效（agency on）才有這幾個 key。
      // `selfConsistencyPolicy`：這支開關底下的指令版本（`PRACTICE_PROMPT_POLICY_VERSION`
      // 是無條件常數，升了開關關著的 telemetry 也會變，所以版本記在這裡）。
      // `ownWordsLine`：本輪計畫多了哪一行；`selfDisown`：送出前檢查命中後的結果。
      // 只有 enum，沒有文字；沒發生就沒有那個 key。
      ...(selfConsistencyOn
        ? {
          selfConsistency: true,
          // 指令超過上限而改用沒生效時那一份的那一輪：不記指令版本，另記原因。
          ...(selfConsistencySkipped
            ? { selfConsistencySkipped }
            : { selfConsistencyPolicy: SELF_CONSISTENCY_POLICY_VERSION }),
          ...(ownWordsLine ? { ownWordsLine } : {}),
          ...(selfDisownOutcome ? { selfDisown: selfDisownOutcome } : {}),
          // 規格第 5 項：她自己搞混的那一輪或下一輪才有這個 key（只有 enum）。
          ...(selfMixupTrigger ? { selfMixup: selfMixupTrigger } : {}),
        }
        : {}),
      // PRACTICE_PARTNER_INVITE_CONSISTENCY 生效（新手、agency on）才有這個 key。
      ...(partnerInviteConsistencyOn ? { partnerInviteConsistency: true } : {}),
      // PRACTICE_HEAT_SCORING 生效（有分數的模式）才有這個 key。
      // heatPressed＝她剛說不想講、他又問，由程式保底扣的那一輪。
      ...(heatScoringOn && assistedMode
        ? {
          heatScoring: true,
          ...(pressesRefusedTopic(request.turns, appliedHintSourceText(request))
            ? { heatPressed: true }
            : {}),
        }
        : {}),
      // Phase 2：delta cap 是否真的壓過這一輪的 heat／familiarity delta。
      // Codex round-2 P0-2：旗標 off 時這個 key **根本不存在**（不是 "none"）
      // ——`main` 的 telemetry 沒有它，填預設值等於旗標關著的 log 也多一個欄位。
      ...(agencyMode !== "off"
        ? { deltaCapApplied: temperature?.deltaCapApplied ?? "none" }
        : {}),
      // issue #283：旗標開時才有這三個 key（只有標籤，沒有內容）。
      ...(scorePremiseGate
        ? {
          scorePremiseGateApplied: temperature?.scorePremiseGateApplied ??
            "none",
          herTestBeforeUser: temperature?.classification.herTestBeforeUser ??
            null,
          overallWarmth: temperature?.classification.overallWarmth ?? null,
        }
        : {}),
      // 刻意維持「新手×挑戰」的原定義（golden 逐位元組比對）。計分管線的獎勵
      // 閘門現在蓋新手三種難度（beginnerRewardGateActive；PR #88、ADR #59），
      // 這個欄位不跟著改，所以它不等於「這一輪有沒有套閘門」。
      challengeGateActive: request.practiceMode === "beginner" &&
        request.profile.difficulty === "challenge",
      // 本回合是否真的從上一場 thread 取到分數（thread 存在但欄位全無效
      // 而落到 client/預設時＝false）；「整場是否 continuation」看同 session
      // 首回合（ledgerExisted:false）那筆。
      continuation: learningSeed.source === "relationship_thread" ||
        learningSeed.familiaritySource === "relationship_thread",
      promptPolicyVersion: PRACTICE_PROMPT_POLICY_VERSION,
      // reply-style-v1：只記結構化代碼與數量（規格 §5.5），不記 style prompt 全文。
      replyStyle: responsePlan
        ? {
          styleVersion: responsePlan.styleVersion,
          presetId: responsePlan.presetId,
          policyStance: responsePlan.policyStance,
          situation: responsePlan.situation,
          primaryAct: responsePlan.primaryAct,
          bubbleCount: responsePlan.bubbleCount,
          questionBudget: responsePlan.questionBudget,
          stageDirectionRepairs,
          // heat-response-v1：只記溫度階與多做了哪一件（enum），不記文字。
          ...(responsePlan.heat
            ? {
              heatLane: responsePlan.heat.lane,
              heatMove: responsePlan.heat.move,
              // PR 7：這一輪提醒她可以探（window）或先接他的回答（answer）；判斷器說她這一則
              // 有沒有探；他是不是說過不要這樣考他。只有 enum／布林。
              heatProbe: responsePlan.heat.probe ?? null,
              heatProbed: temperature?.classification.aiProbedThisTurn ?? null,
              heatProbeStopped: probeStopped,
              // 這一輪判完之後她還在不在意；這一輪沒有判定（例如封鎖輪）就是 null。
              heatRepairing: heatAfter?.repairing ?? null,
            }
            : {}),
        }
        : null,
      // conversation-agency-v1（計畫「發布與回滾」）：只有 enum／數字／布林。
      // Codex round-2 P0-2：旗標 off 時整個 key 不存在（舊版是
      // `conversationAgency: null`，那仍然是一個 `main` 沒有的欄位）；
      // shadow 才有值，且 applied=false。
      ...(agencyMode === "off" ? {} : {
        conversationAgency: agencyDecision
          ? {
            agencyVersion: agencyDecision.decision.version,
            applied: agencyDecision.applied,
            utteranceShape: agencyDecision.decision.evidence.utteranceShape,
            policyMode: agencyDecision.decision.policyMode,
            forcedAct: agencyDecision.decision.forcedAct,
            allowedActSetId: agencyDecision.decision.allowedActSetId,
            // Phase 4.0：這一輪套用的分人強弱（四個 0–4 的數字，沒有文字）。
            // 旗標 off 時整個 `conversationAgency` key 都不存在，所以這裡多一個
            // 欄位不會動到 flag-off golden；shadow 的契約允許只多 telemetry。
            profile: agencyDecision.profile,
            unresolvedCount: agencyDecision.decision.evidence.unresolvedCount,
            priorChallengeIssued:
              agencyDecision.decision.evidence.priorChallengeIssued,
            // Phase 3.8：這一輪有沒有強制她問他一件事（只記布林，不記好奇點文字）。
            askUserForced: responsePlan?.askUserFocus !== undefined,
            coherenceBefore:
              relationshipThreadState?.agencyState?.lastCoherence ??
                null,
            // Phase 2：分類器讀了實際生成文字後的判斷（旗標 off 時分類器不判，
            // 一律填預設值）。
            coherence: agencyMode === "on"
              ? temperature?.classification.coherence ?? null
              : null,
            aiChallengedThisTurn: agencyMode === "on"
              ? temperature?.classification.aiChallengedThisTurn ?? null
              : null,
            // Phase 3.4：只有旗標 on 且分類器真的判了才有這個 key（shadow／off
            // 連欄位都不多一個）。standard 沒有分類器，恆為缺席。
            // Codex R1 P1：repair 出來的 false（模型漏答／吐非布林）跟模型
            // 真的判「沒捏造」在值上長得一樣，但意思完全不同——多一個
            // `sharedPastClaimRepaired` key（只在真的修過時存在），ops 算
            // 盛行率時才知道分母該不該扣掉這一筆。
            ...(agencyMode === "on" &&
                temperature?.classification.sharedPastClaim !== undefined
              ? {
                sharedPastClaim: temperature.classification.sharedPastClaim,
                ...(temperature.classification.repairedFields?.includes(
                    "sharedPastClaim",
                  )
                  ? { sharedPastClaimRepaired: true }
                  : {}),
              }
              : {}),
            // Phase 3.6：accommodatingSelfFact 同一套規則（on 且分類器判了才有 key）。
            ...(agencyMode === "on" &&
                temperature?.classification.accommodatingSelfFact !== undefined
              ? {
                accommodatingSelfFact:
                  temperature.classification.accommodatingSelfFact,
                ...(temperature.classification.repairedFields?.includes(
                    "accommodatingSelfFact",
                  )
                  ? { accommodatingSelfFactRepaired: true }
                  : {}),
              }
              : {}),
            // Phase 4.5b：standard 的精簡分類器（旗標關時整組 key 不存在）。
            // 四個欄位的 key 名與 beginner 相同（上面那幾格對 standard 是
            // `null`／缺席，這裡覆寫成分類器真正判出來的值，key 順序不變）。
            ...(standardAgency
              ? {
                standardClassifier: standardAgency.classification
                  ? "ok"
                  : "failed",
                standardClassifierDurationMs: standardAgency.durationMs,
                // Codex R1 P1-1 ＋ R2 P2：這一輪的狀態有沒有**真的**落地——
                // RPC 回成功才是 true（跳過寫入、或 fail-open 的寫入失敗都是
                // false）。跳過時另外記原因，兩種跳過分得開。
                statePersisted: standardStatePersisted,
                ...(threadStateSkipReason
                  ? { stateSkipReason: threadStateSkipReason }
                  : {}),
                ...(standardAgency.classification
                  ? {
                    coherence: standardAgency.classification.coherence,
                    aiChallengedThisTurn:
                      standardAgency.classification.aiChallengedThisTurn,
                    sharedPastClaim:
                      standardAgency.classification.sharedPastClaim,
                    accommodatingSelfFact:
                      standardAgency.classification.accommodatingSelfFact,
                    ...(standardAgency.classification.repairedFields?.includes(
                        "sharedPastClaim",
                      )
                      ? { sharedPastClaimRepaired: true }
                      : {}),
                    ...(standardAgency.classification.repairedFields?.includes(
                        "accommodatingSelfFact",
                      )
                      ? { accommodatingSelfFactRepaired: true }
                      : {}),
                  }
                  : {}),
              }
              : {}),
            deltaCapApplied: temperature?.deltaCapApplied ?? "none",
            // Phase 3.3 `truncate` 臂：只有旋鈕開在 truncate 且這一輪 agency
            // 真的介入時這個 key 才存在（其他情形連欄位都不多一個）。
            ...(agencyShapeExperiment === "truncate" && agencyDecision.applied
              ? { shapeTruncatedBubbles }
              : {}),
            // Phase 4.5a 刀 2／刀 3：她這一輪真的只回了一則「（已讀）」
            // （forced `read_only` 或最冷那一格模型自己選的）。為真才寫，
            // shadow／off 走不到（`agencyMode !== "on"` 時 `allowReadOnly`
            // 是 false，那種輸出早就被守門剝掉了）。
            ...(readOnlyAllowedThisTurn && hasReadOnlyReply(reply)
              ? { readOnlyReply: true }
              : {}),
            // Phase 4.5g：forced `check_out` 的結構後檢查。兩個 key 都**只在
            // 為真時**存在（沒重試過／沒 fail-open 就連欄位都不多一個）；
            // 旗標 off／shadow 根本走不到那個檢查，所以等價 harness 的四面
            // 輸出一個 key 都不多。
            ...(checkOutRetried ? { checkOutRetry: true } : {}),
            // Phase 4.6 刀 2：第二發真的帶了改寫指令（4.5g 的 rows 沒有這個
            // key，telemetry 才分得出兩版重試）。
            ...(checkOutRewrite ? { checkOutRewriteInjected: true } : {}),
            ...(checkOutStructuralFailed
              ? { checkOutStructuralFail: true }
              : {}),
            // Phase 5 WP6 性冒犯階梯：旗標未設時 `offenseTurn` 是 null，
            // 三個 key 一個都不多。
            ...(offenseTurn && offenseFinal
              ? {
                offenseStrikes: offenseFinal.strikes,
                offenseStage: offenseTurn.stage,
                offenseSource: offenseFinal.source,
              }
              : {}),
          }
          : null,
      }),
    });

    // Phase 4.5c 刀 3：Game 的「她先去忙了」要能進檢討。4.5a 查證過
    // `sessionComplete` 就是 `isSessionComplete(aiTurnCount)`（已達 20 則），
    // 借用它會讓 UI 說一句不成立的話，所以多一個**選填**欄位。
    // 只在 agency `on` ∧ 這一輪 forced `check_out`／`read_only` 時存在；
    // 其餘情形連 key 都沒有（那兩格只在 agency `on` 時才可能是 `forcedAct`，
    // 所以旗標 off／shadow 的 response 逐位元組不變）。
    // Phase 5 WP5：`PRACTICE_SESSION_END_SIGNAL=true` 時放掉 Game-only 條件——
    // 挑戰難度也走得到那兩格（`allowsCheckOut` 只對 challenge 難度／Game 為真，
    // 非 Game 且非 challenge 的場永遠沒有這個 key）；旗標未設＝4.5c 的 Game-only。
    // App 拿它顯示收尾提示並導向檢討——**不**自動結束、**不**鎖輸入。
    // Phase 5 WP6：階梯的兩格不經 `agencyDecision.forcedAct`（不分難度），
    // 所以先判它；旗標未設時 `offenseTurn` 是 null＝這一段整個不成立。
    const partnerStatus = offenseTurn !== null &&
        (offenseTurn.stage === "blocked" || offenseTurn.stage === "read_only")
      ? offenseTurn.stage
      : agencyMode === "on" &&
          (sessionEndSignalOn || request.practiceMode === "game") &&
          agencyDecision?.applied === true
      ? agencyDecision.decision.forcedAct === "check_out"
        ? "checked_out"
        : agencyDecision.decision.forcedAct === "read_only"
        ? "read_only"
        : null
      : null;
    const body: Record<string, unknown> = {
      reply,
      aiTurnCount: newAiCount,
      sessionComplete: isSessionComplete(newAiCount),
      ...(partnerStatus === null ? {} : { partnerStatus }),
      costDeducted: deducted,
      // Phase 4.4：路由旗標關著時永遠是 deepseek／DEEPSEEK_MODEL（逐字舊行為）；
      // 真的走 Haiku 那一輪就照實回報，payload 不說謊（client 目前不讀這兩格）。
      // Phase 4.5a 刀 3（Codex R1 P3-1）：forced `read_only` 那一輪一支模型都沒
      // 打，照實回報 `"none"`。key 集合不變；client
      // （`practice_chat_api_service.dart`）從來沒有讀過這兩格（2026-09-05 實查，
      // 只有 coach-chat 的 service 會讀它自己那條路徑的同名欄位），所以不會炸。
      provider: noModelCalled()
        ? "none"
        : chatModelUsed === "haiku"
        ? "anthropic"
        : "deepseek",
      model: noModelCalled()
        ? "none"
        : chatModelUsed === "haiku"
        ? CLAUDE_HAIKU_MODEL
        : DEEPSEEK_MODEL,
      generatedAt: (deps.now?.() ?? new Date()).toISOString(),
      ...remainingFrom(sub, limits, deducted),
    };
    if (temperature) {
      body.temperature = learningJudgementResponse(
        temperature,
        ...(heatAfter ? [heatAfter.shown] : []),
      );
      if (temperature.partnerState) {
        body.partnerState = temperature.partnerState;
      }
      body.hintUsedCount = ledger.hintCount ?? 0;
    }
    return jsonResponse(body);
  };
}
