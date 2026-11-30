// Optimize（草稿潤飾）／Refine（回覆微調）金流流程：
// requestId 冪等身分與 replay preflight、replay 無扣費回應、結果驗證
// fail-closed、微調免費額度權威授權、exactly-once settlement。
// 這裡只有「決策與帳」，模型呼叫與 prompt 組裝留在 legacy 管線。

import {
  buildOptimizeMessageLedgerResult,
  computeGuideV3RefineInputHash,
  computeOptimizeMessageInputHash,
  hasUsableOptimizedMessage,
  hydrateOptimizeMessageReplayResult,
  isOptimizeDraftUnreadable,
  isValidOptimizeMessageRequestId,
  OPTIMIZE_MESSAGE_COST,
  optimizeMessageReplayCutoffIso,
  type OptimizeMessageReplayRow,
  settleOptimizeMessageRequest,
} from "./optimize_message_billing.ts";
import { classifyOptimizeMessageReplayPreflight } from "./optimize_message_billing.ts";
import { findClientShapeViolations } from "./client_shape_validator.ts";
import {
  exceedsRefineOutputLimit,
  refineMaxOutputChars,
} from "./refine_output.ts";
import {
  classifyRefineFreeConsumption,
  projectRefineFreeAllowance,
  REFINE_FREE_DAILY_LIMIT,
  type RefineFreeConsumption,
  type RefineFreeProjection,
  refineQuotaOutcomeFor,
  utcDayString,
} from "./refine_allowance.ts";
import { hasOutboundSafetyWarning } from "./guardrails.ts";
import {
  finalizeRefinedCard,
  type GuideV3RefineOutcome,
  type GuideV3RefineRequest,
  isGuideV3RefineSafetyRejection,
} from "./guide_v3/refine_card.ts";
import {
  guideV3RefineRequestId,
  hasGuideV3RefineIdVersion,
} from "./guide_v3/refine_request_id.ts";
import { buildQuotaExceededPayload } from "../_shared/quota.ts";
import { jsonResponse } from "./http_response.ts";
import { logError, logInfo, logWarn, summarizeUser } from "./logger.ts";
import type {
  AnalyzeMessage,
  SessionContextInput,
} from "./analysis_input_compiler.ts";

export interface OptimizeQuotaUsage {
  shouldChargeQuota: boolean;
  quotaReason: string;
  quotaUnit: string;
  chargedMessageCount: number;
  estimatedMessageCount: number;
}

export type OptimizeIdentityResolution =
  | {
    kind: "ok";
    requestId: string | null;
    /// 帳本、免費授權、結算用的編號：一般微調與潤飾就是 requestId；任務卡是從它推出來的專用編號
    ///（guide_v3/refine_request_id.ts，#128 規格 2.1）。
    ledgerRequestId: string | null;
    inputHash: string | null;
    replayResult: Record<string, unknown> | null;
  }
  | { kind: "response"; response: Response };

/// requestId 冪等身分：缺席只容忍舊 client（微調必帶）、非法 fail-closed、
/// 帶 id 時做 24h replay preflight（讀失敗 fail-closed，絕不當 fresh）。
export async function resolveOptimizeIdentity(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  rawRequestId: unknown;
  isRefineReplyMode: boolean;
  userDraft: string | undefined;
  hashContext: {
    messages: AnalyzeMessage[];
    sessionContext: SessionContextInput | undefined;
    conversationSummary: string | undefined;
    partnerSummary: string | undefined;
    effectiveStyleContext: string | undefined;
    knownContactName: string | undefined;
    forceModel: string | null;
    refineInstruction: string | null;
  };
  /// 任務卡的再調（#128 規格 2.1、2.5）：帳本列用專用編號找，雜湊用任務卡專用雜湊。
  guideV3?: {
    request: GuideV3RefineRequest;
    /// refineInstruction 的原始欄位（不去頭尾空白）。
    rawRefineInstruction: string;
    refineAnchorText: string | null;
  } | null;
}): Promise<OptimizeIdentityResolution> {
  // Missing requestId is allowed only for old clients. Current clients
  // always send a UUID; malformed identities fail closed instead of
  // silently losing retry idempotency.
  // 沒帶卡的微調和潤飾不收 UUID 第 8 版：那是任務卡專用編號的版本，收了就可能跟某一筆任務卡共用帳本列與免費授權
  // （#128 Eric 預審 A；App 產生的都是第 4 版）。
  if (
    args.rawRequestId != null &&
    (!isValidOptimizeMessageRequestId(args.rawRequestId) ||
      (!args.guideV3 && hasGuideV3RefineIdVersion(args.rawRequestId)))
  ) {
    return {
      kind: "response",
      response: jsonResponse({
        error: "INVALID_OPTIMIZE_MESSAGE_REQUEST_ID",
        code: "INVALID_OPTIMIZE_MESSAGE_REQUEST_ID",
        message: "草稿潤飾請求格式有誤，請重新送出。本次不會扣額度。",
      }, 400),
    };
  }
  const requestId = isValidOptimizeMessageRequestId(args.rawRequestId)
    ? args.rawRequestId
    : null;

  // Draft polish tolerates a missing requestId for old clients. Reply
  // refinement has none -- it never shipped without one -- so a refine
  // request without a durable identity is rejected instead of being run
  // with no idempotency at all. Without it the free-allowance claim has no
  // key, and concurrent retries would each take a slot.
  if (args.isRefineReplyMode && requestId === null) {
    return {
      kind: "response",
      response: jsonResponse({
        error: "INVALID_OPTIMIZE_MESSAGE_REQUEST_ID",
        code: "INVALID_OPTIMIZE_MESSAGE_REQUEST_ID",
        message: "這次微調請求無法安全重送，請重新操作。本次不會扣額度。",
      }, 400),
    };
  }

  if (requestId === null || !args.userDraft) {
    logWarn("optimize_message_request_id_missing_legacy", {
      user: summarizeUser(args.userId),
    });
    return {
      kind: "ok",
      requestId,
      ledgerRequestId: requestId,
      inputHash: null,
      replayResult: null,
    };
  }

  if (args.guideV3) {
    const ledgerRequestId = await guideV3RefineRequestId(requestId);
    const inputHash = await computeGuideV3RefineInputHash({
      messages: args.hashContext.messages,
      userDraft: args.userDraft,
      sessionContext: args.hashContext.sessionContext,
      conversationSummary: args.hashContext.conversationSummary,
      partnerSummary: args.hashContext.partnerSummary,
      effectiveStyleContext: args.hashContext.effectiveStyleContext,
      knownContactName: args.hashContext.knownContactName,
      forceModel: args.hashContext.forceModel,
      rawRefineInstruction: args.guideV3.rawRefineInstruction,
      refineAnchorText: args.guideV3.refineAnchorText,
      request: args.guideV3.request,
    });
    const replay = await readOptimizeReplay({
      supabase: args.supabase,
      userId: args.userId,
      ledgerRequestId,
      inputHash,
      userDraft: args.userDraft,
    });
    if (replay.kind === "response") return replay;
    return {
      kind: "ok",
      requestId,
      ledgerRequestId,
      inputHash,
      replayResult: replay.kind === "replay" ? replay.result : null,
    };
  }

  const inputHash = await computeOptimizeMessageInputHash({
    messages: args.hashContext.messages,
    userDraft: args.userDraft,
    sessionContext: args.hashContext.sessionContext,
    conversationSummary: args.hashContext.conversationSummary,
    partnerSummary: args.hashContext.partnerSummary,
    effectiveStyleContext: args.hashContext.effectiveStyleContext,
    knownContactName: args.hashContext.knownContactName,
    forceModel: args.hashContext.forceModel,
    // 指令必須綁進冪等鍵，否則同一句草稿的兩種不同微調會共用同一顆
    // request id 的帳本列，第二次會 replay 出第一次的結果。
    refineInstruction: args.hashContext.refineInstruction,
  });
  const replay = await readOptimizeReplay({
    supabase: args.supabase,
    userId: args.userId,
    ledgerRequestId: requestId,
    inputHash,
    userDraft: args.userDraft,
  });
  if (replay.kind === "response") return replay;
  return {
    kind: "ok",
    requestId,
    ledgerRequestId: requestId,
    inputHash,
    replayResult: replay.kind === "replay" ? replay.result : null,
  };
}

export type OptimizeReplayRead =
  | { kind: "response"; response: Response }
  | { kind: "fresh" }
  | { kind: "replay"; result: Record<string, unknown> };

/// 帳本裡這個編號 7 天內的那一列：沒有是 fresh；雜湊不同回「對不上」；同一顆就重播（讀失敗 fail-closed，
/// 絕不當 fresh）。任務卡傳的是專用編號（回 403 之前也再查一次，#128 規格 2.2 第 3 步）。
export async function readOptimizeReplay(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  ledgerRequestId: string;
  inputHash: string;
  userDraft: string;
}): Promise<OptimizeReplayRead> {
  const requestId = args.ledgerRequestId;
  const { data: replayRow, error: replayReadError } = await args.supabase
    .from("optimize_message_requests")
    .select("input_hash, result_json, created_at")
    .eq("user_id", args.userId)
    .eq("request_id", requestId)
    .gte("created_at", optimizeMessageReplayCutoffIso())
    .maybeSingle();
  if (replayReadError) {
    // A paid result may already exist. Treating a failed read as fresh
    // can strand the final credit behind the projected quota gate, so
    // fail closed and let the client retry with the same durable UUID.
    logError("optimize_message_replay_preflight_read_failed", {
      user: summarizeUser(args.userId),
      error: replayReadError.message,
    });
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        code: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        message: "草稿潤飾安全重試確認中斷，請再試一次。本次不會重複扣額度。",
        retryable: true,
      }, 503),
    };
  }
  const replay = classifyOptimizeMessageReplayPreflight(
    replayRow as OptimizeMessageReplayRow | null,
    args.inputHash,
  );
  if (replay.kind === "mismatch") {
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH",
        code: "OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH",
        message: "這次草稿和先前的重試不一致，請重新送出。本次不會扣額度。",
      }, 400),
    };
  }
  if (replay.kind === "replay") {
    const hydratedReplay = hydrateOptimizeMessageReplayResult(
      replay.result,
      args.userDraft,
    );
    const replayShapeViolations = findClientShapeViolations(hydratedReplay);
    if (
      hydratedReplay === null ||
      !hasUsableOptimizedMessage(hydratedReplay) ||
      replayShapeViolations.length > 0
    ) {
      logError("optimize_message_replay_result_invalid", {
        user: summarizeUser(args.userId),
        requestId,
        violationCount: replayShapeViolations.length,
        violationPaths: replayShapeViolations
          .slice(0, 8)
          .map((violation) => violation.path),
      });
      return {
        kind: "response",
        response: jsonResponse({
          error: "OPTIMIZE_MESSAGE_REPLAY_INVALID",
          code: "OPTIMIZE_MESSAGE_REPLAY_INVALID",
          message: "草稿潤飾結果暫時無法恢復，請重新送出。本次不會扣額度。",
        }, 500),
      };
    }
    return { kind: "replay", result: hydratedReplay };
  }
  return { kind: "fresh" };
}

/// 已付費 replay 的無扣費回應：同步權威用量後回 stored result。
export async function buildOptimizeReplayResponse(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  accountIsTest: boolean;
  requestId: string | null;
  replayResult: Record<string, unknown>;
  subMonthlyUsed: number;
  subDailyUsed: number;
  monthlyLimit: number;
  dailyLimit: number;
  model: string;
  effectiveTier: string;
  requestType: string;
}): Promise<Response> {
  let replayMonthlyUsed = args.subMonthlyUsed;
  let replayDailyUsed = args.subDailyUsed;
  if (!args.accountIsTest) {
    const { data: replayUsage, error: replayUsageError } = await args.supabase
      .from("subscriptions")
      .select("monthly_messages_used, daily_messages_used")
      .eq("user_id", args.userId)
      .maybeSingle();
    if (replayUsageError || !replayUsage) {
      logError("optimize_message_replay_usage_sync_failed", {
        user: summarizeUser(args.userId),
        requestId: args.requestId,
        error: replayUsageError?.message ?? "subscription missing",
      });
      return jsonResponse({
        error: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        code: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        message: "草稿潤飾額度確認回應中斷，正在安全重試。",
        retryable: true,
      }, 503);
    }
    replayMonthlyUsed = replayUsage.monthly_messages_used;
    replayDailyUsed = replayUsage.daily_messages_used;
  }
  const replayResponse = { ...args.replayResult };
  replayResponse.usage = {
    messagesUsed: 0,
    estimatedMessages: OPTIMIZE_MESSAGE_COST,
    monthlyRemaining: args.accountIsTest
      ? 999999
      : Math.max(0, args.monthlyLimit - replayMonthlyUsed),
    dailyRemaining: args.accountIsTest
      ? 999999
      : Math.max(0, args.dailyLimit - replayDailyUsed),
    model: args.model,
    imagesUsed: 0,
    tierUsed: args.effectiveTier,
    isTestAccount: args.accountIsTest,
    requestType: args.requestType,
    shouldChargeQuota: false,
    quotaReason: "optimize_message_idempotent_replay",
    quotaUnit: "messages",
  };
  replayResponse.telemetry = {
    requestType: args.requestType,
    shouldChargeQuota: false,
    chargedMessageCount: 0,
    estimatedMessageCount: 1,
    quotaReason: "optimize_message_idempotent_replay",
    idempotentReplay: true,
  };
  logInfo("optimize_message_replayed_without_charge", {
    user: summarizeUser(args.userId),
    requestId: args.requestId,
  });
  return jsonResponse(replayResponse);
}

/// 微調免費額度「投影」：純讀取，不授權（授權在拿到有效結果之後）。
/// 讀失敗一律樂觀當免費，最壞只是多打一次模型；權威授權仍說了算。
export async function projectRefineFreeAllowanceForUser(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
}): Promise<RefineFreeProjection> {
  const { data: allowanceRow, error: allowanceReadError } = await args.supabase
    .from("refine_free_allowance")
    .select("day_utc, used_count")
    .eq("user_id", args.userId)
    .maybeSingle();
  if (allowanceReadError) {
    logWarn("refine_free_allowance_read_failed", {
      user: summarizeUser(args.userId),
      error: allowanceReadError.message,
    });
  }
  return projectRefineFreeAllowance({
    row: allowanceReadError ? null : allowanceRow,
    todayUtc: utcDayString(new Date()),
  });
}

/// 任務卡「再調一下」的免費次數（#128 規格 2.2）：拿到明確的授權才交結果，一律不扣則數。
///
/// 一般微調的投影「讀不到就樂觀當免費」；任務卡要分得出讀不到（回 503、不呼叫模型）和今天還沒用過。
/// 原本那筆授權後還在落帳的等待門檻：文字請求的模型期限 50 秒、App 最多等 65 秒。2 分鐘只是等待門檻，
/// 不能證明原本那筆已經停了。
export const GUIDE_V3_REFINE_SETTLING_MS = 2 * 60 * 1000;

export type GuideV3RefineAllowanceRead =
  | {
    kind: "ok";
    projection: RefineFreeProjection;
    /// 伺服器這一次讀的 UTC 日期（YYYY-MM-DD）；剩餘次數與日期一定一起從這一次讀取回給 App。
    dayUtc: string;
  }
  | { kind: "unavailable" };

export async function readGuideV3RefineAllowance(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  now?: Date;
}): Promise<GuideV3RefineAllowanceRead> {
  const { data, error } = await args.supabase
    .from("refine_free_allowance")
    .select("day_utc, used_count")
    .eq("user_id", args.userId)
    .maybeSingle();
  if (error) {
    logWarn("guide_v3_refine_allowance_read_failed", {
      user: summarizeUser(args.userId),
      error: error.message,
    });
    return { kind: "unavailable" };
  }
  const dayUtc = utcDayString(args.now ?? new Date());
  return {
    kind: "ok",
    projection: projectRefineFreeAllowance({ row: data, todayUtc: dayUtc }),
    dayUtc,
  };
}

export type GuideV3RefineClaimRead =
  | { kind: "none" }
  | { kind: "found"; granted: boolean; createdAt: string }
  | { kind: "unavailable" };

/// 這筆請求（專用編號）的授權紀錄：只讀、不改資料庫；只看 7 天內的，跟授權函式的有效窗一樣。
export async function readGuideV3RefineClaim(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  ledgerRequestId: string;
  now?: Date;
}): Promise<GuideV3RefineClaimRead> {
  const { data, error } = await args.supabase
    .from("refine_free_claims")
    .select("granted, created_at")
    .eq("user_id", args.userId)
    .eq("request_id", args.ledgerRequestId)
    .gte("created_at", optimizeMessageReplayCutoffIso(args.now))
    .maybeSingle();
  if (error) {
    logWarn("guide_v3_refine_claim_read_failed", {
      user: summarizeUser(args.userId),
      requestId: args.ledgerRequestId,
      error: error.message,
    });
    return { kind: "unavailable" };
  }
  if (!data) return { kind: "none" };
  if (
    typeof data.granted !== "boolean" || typeof data.created_at !== "string"
  ) {
    logWarn("guide_v3_refine_claim_malformed", {
      user: summarizeUser(args.userId),
      requestId: args.ledgerRequestId,
    });
    return { kind: "unavailable" };
  }
  return { kind: "found", granted: data.granted, createdAt: data.created_at };
}

export function guideV3RefineUnavailableResponse(): Response {
  return jsonResponse({
    error: "GUIDE_V3_REFINE_ALLOWANCE_UNAVAILABLE",
    code: "GUIDE_V3_REFINE_ALLOWANCE_UNAVAILABLE",
    message: "暫時忙碌，請稍後再試。這次不會扣則數。",
    retryable: true,
    shouldChargeQuota: false,
  }, 503);
}

/// 403：今天的免費次數用完（或這筆請求當時就被拒）。剩餘次數與日期取同一次讀取的今天的狀態；讀不到就不帶。
export function guideV3RefineExhaustedResponse(
  snapshot: GuideV3RefineAllowanceRead,
): Response {
  return jsonResponse({
    error: "GUIDE_V3_REFINE_FREE_EXHAUSTED",
    code: "GUIDE_V3_REFINE_FREE_EXHAUSTED",
    message: "今天的免費次數用完了，早上 8 點重新計算。這次不會扣則數。",
    shouldChargeQuota: false,
    ...(snapshot.kind === "ok"
      ? {
        refineFreeRemaining: snapshot.projection.remaining,
        refineFreeDayUtc: snapshot.dayUtc,
      }
      : {}),
  }, 403);
}

function guideV3RefineSettlingResponse(): Response {
  return jsonResponse({
    error: "GUIDE_V3_REFINE_SETTLING",
    code: "GUIDE_V3_REFINE_SETTLING",
    message: "上一次的調整還在處理，請稍候再試。這次不會扣則數。",
    retryable: true,
    retryAfterMs: 3000,
    shouldChargeQuota: false,
  }, 503);
}

function guideV3RefineOrphanedResponse(): Response {
  return jsonResponse({
    error: "GUIDE_V3_REFINE_CLAIM_ORPHANED",
    code: "GUIDE_V3_REFINE_CLAIM_ORPHANED",
    message:
      "上一次沒有完成，已經算過 1 次免費，結果拿不回來。要再試請再按一次（會算新的一次）。",
    shouldChargeQuota: false,
  }, 409);
}

export type GuideV3RefineAllowanceCheck =
  | { kind: "proceed"; projection: RefineFreeProjection }
  | { kind: "replay"; result: Record<string, unknown> }
  | { kind: "response"; response: Response };

async function guideV3RefineClaimOutcome(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  claim: { granted: boolean; createdAt: string };
  now: Date;
}): Promise<GuideV3RefineAllowanceCheck> {
  if (!args.claim.granted) {
    // 前一次被拒（當時已經用完）：剩餘次數取今天重讀的那一組，前一天的紀錄不能讓今天顯示 0。
    return {
      kind: "response",
      response: guideV3RefineExhaustedResponse(
        await readGuideV3RefineAllowance({
          supabase: args.supabase,
          userId: args.userId,
          now: args.now,
        }),
      ),
    };
  }
  const age = args.now.getTime() - Date.parse(args.claim.createdAt);
  // 授權不到 2 分鐘：原本那筆可能還在落帳，等它落帳後同一個 requestId 就能重播。時間解析不了也當成還在處理。
  if (!(age >= GUIDE_V3_REFINE_SETTLING_MS)) {
    return { kind: "response", response: guideV3RefineSettlingResponse() };
  }
  // 超過 2 分鐘還沒落帳：授權紀錄核對不了原本的輸入，所以不重新產生。
  logWarn("guide_v3_refine_claim_orphaned", {
    user: summarizeUser(args.userId),
    ageMs: age,
  });
  return { kind: "response", response: guideV3RefineOrphanedResponse() };
}

/// 預檢重播（resolveOptimizeIdentity）沒有帳本列之後的第 2、3 步：先查這筆請求的授權紀錄，再讀今天的次數；剩 0 時
/// 回 403 之前再查一次帳本和授權紀錄（同一筆第 10 次授權可能剛好在這之間成立）。都在模型限流之前、不呼叫模型。
export async function checkGuideV3RefineAllowance(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  ledgerRequestId: string;
  inputHash: string;
  userDraft: string;
  now?: () => Date;
}): Promise<GuideV3RefineAllowanceCheck> {
  const now = args.now ?? (() => new Date());
  const claimRead = () =>
    readGuideV3RefineClaim({
      supabase: args.supabase,
      userId: args.userId,
      ledgerRequestId: args.ledgerRequestId,
      now: now(),
    });
  const claim = await claimRead();
  if (claim.kind === "unavailable") {
    return { kind: "response", response: guideV3RefineUnavailableResponse() };
  }
  if (claim.kind === "found") {
    return await guideV3RefineClaimOutcome({
      supabase: args.supabase,
      userId: args.userId,
      claim,
      now: now(),
    });
  }
  const allowance = await readGuideV3RefineAllowance({
    supabase: args.supabase,
    userId: args.userId,
    now: now(),
  });
  if (allowance.kind === "unavailable") {
    return { kind: "response", response: guideV3RefineUnavailableResponse() };
  }
  if (allowance.projection.remaining > 0) {
    return { kind: "proceed", projection: allowance.projection };
  }
  const replay = await readOptimizeReplay({
    supabase: args.supabase,
    userId: args.userId,
    ledgerRequestId: args.ledgerRequestId,
    inputHash: args.inputHash,
    userDraft: args.userDraft,
  });
  if (replay.kind === "response") return replay;
  if (replay.kind === "replay") {
    return { kind: "replay", result: replay.result };
  }
  const again = await claimRead();
  if (again.kind === "unavailable") {
    return { kind: "response", response: guideV3RefineUnavailableResponse() };
  }
  if (again.kind === "found") {
    return await guideV3RefineClaimOutcome({
      supabase: args.supabase,
      userId: args.userId,
      claim: again,
      now: now(),
    });
  }
  return {
    kind: "response",
    response: guideV3RefineExhaustedResponse(allowance),
  };
}

/// 任務卡的授權（#128 規格 2.2 第 5 步，傳專用編號）：結果交給呼叫端分三種處理——授權成功才落帳交結果；
/// 已經用完、授權故障都不交結果、不落帳、不扣。不改 quotaUsage（任務卡從頭到尾不扣則數）。
export async function consumeGuideV3RefineAllowance(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  ledgerRequestId: string;
}): Promise<RefineFreeConsumption> {
  const { data, error } = await args.supabase.rpc(
    "consume_refine_free_allowance",
    {
      p_user_id: args.userId,
      p_daily_limit: REFINE_FREE_DAILY_LIMIT,
      p_request_id: args.ledgerRequestId,
    },
  );
  const consumption = classifyRefineFreeConsumption(data, error);
  if (consumption.kind === "unavailable") {
    logError("guide_v3_refine_allowance_consume_failed", {
      user: summarizeUser(args.userId),
      requestId: args.ledgerRequestId,
      error: consumption.message,
    });
  }
  return consumption;
}

export type OptimizeOutcomeValidation =
  | { kind: "response"; response: Response }
  | { kind: "ok"; result: Record<string, unknown> };

/// 有效結果後的守門：unusable 亂碼防呆（只限草稿潤飾）、client shape、
/// 微調輸出過長、任務卡的再調定稿、安全守門專屬文案。全部不扣費。
/// 任務卡的再調通過時，回傳的 result 換成定稿後的字（一則一行）。
export function validateOptimizeOutcome(args: {
  result: Record<string, unknown>;
  isRefineReplyMode: boolean;
  userDraft: string | undefined;
  requestId: string | null;
  userId: string;
  actualModel: string;
  /// 任務卡的再調（只有微調會帶）：卡片規格與這次的快捷指令。
  guideV3Request?: GuideV3RefineRequest | null;
  /// 對話全文（她跟他傳過的字），任務卡定稿的英文詞檢查用。
  sourceText?: string;
  /// 重播（帳本裡的那一份）：不查微調輸出長度（見 refineOutputTooLong）。
  replay?: boolean;
}): OptimizeOutcomeValidation {
  // 亂碼防呆：模型宣告 userDraft 無法理解（unusable: true）。必須在
  // hasUsableOptimizedMessage 之前攔——模型可能違規把說明文字塞進
  // optimized，讓結果看起來「可用」而被當成潤飾成果渲染。
  // 只限草稿潤飾：微調 schema 沒這個欄位。
  if (!args.isRefineReplyMode && isOptimizeDraftUnreadable(args.result)) {
    logWarn("optimize_message_draft_unreadable_no_charge", {
      user: summarizeUser(args.userId),
      model: args.actualModel,
      requestId: args.requestId,
    });
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_DRAFT_UNREADABLE",
        code: "OPTIMIZE_MESSAGE_DRAFT_UNREADABLE",
        message: "看不懂這段草稿，請換成想傳的訊息再試一次。本次不會扣額度。",
        shouldChargeQuota: false,
      }, 502),
    };
  }
  const optimizeClientShapeViolations = findClientShapeViolations(args.result);
  // 只作用於微調。草稿潤飾的輸出長度行為一個字不改。重播不查：那一份當初已經過關
  // （定稿整理成繁體可能多幾個字），不能因此擋掉已經付過費的結果。
  const refineOutputTooLong = args.isRefineReplyMode && !args.replay &&
    hasUsableOptimizedMessage(args.result) &&
    exceedsRefineOutputLimit({
      sourceDraft: args.userDraft ?? "",
      optimized: (args.result.optimizedMessage as Record<string, unknown>)
        .optimized as string,
    });
  // 任務卡的再調：前面都過了才定稿（guide_v3/refine_card.ts）。沒過一樣走下面
  // 不扣費的路；這裡在授權免費額度與結算之前，所以也不佔免費次數。
  let guideV3Refine: GuideV3RefineOutcome | null = null;
  if (
    args.isRefineReplyMode && args.guideV3Request &&
    hasUsableOptimizedMessage(args.result) &&
    optimizeClientShapeViolations.length === 0 && !refineOutputTooLong
  ) {
    guideV3Refine = finalizeRefinedCard({
      draft: args.userDraft ?? "",
      optimized: (args.result.optimizedMessage as Record<string, unknown>)
        .optimized as string,
      request: args.guideV3Request,
      sourceText: args.sourceText ?? "",
    });
  }
  const guideV3Rejection = guideV3Refine !== null && !guideV3Refine.ok
    ? guideV3Refine.reason
    : null;
  if (
    !hasUsableOptimizedMessage(args.result) ||
    optimizeClientShapeViolations.length > 0 ||
    refineOutputTooLong ||
    guideV3Rejection !== null
  ) {
    logWarn("optimize_message_result_invalid_no_charge", {
      user: summarizeUser(args.userId),
      model: args.actualModel,
      requestId: args.requestId,
      // 安全守門攔下 vs 模型輸出格式壞掉，兩者都走這條「不扣費」路徑，
      // 但要能分辨——否則沒辦法知道守門到底有沒有在動。
      safetyBlocked: hasOutboundSafetyWarning(args.result),
      violationCount: optimizeClientShapeViolations.length,
      violationPaths: optimizeClientShapeViolations
        .slice(0, 8)
        .map((violation) => violation.path),
      // 「越調越長」是可預期的模型行為，不是格式壞掉，必須分得出來。
      refineOutputTooLong,
      refineMaxOutputChars: args.isRefineReplyMode
        ? refineMaxOutputChars(args.userDraft ?? "")
        : null,
      // 任務卡的再調被哪一項擋下（只記原因代碼，不記字）；replay＝帳本裡的那一份。
      guideV3RefineRejected: guideV3Rejection,
      replay: args.replay === true,
    });
    // 安全守門攔下要有專屬文案（2026-08-16 Eric 拍板）：通用的「請稍後
    // 再試」會誤導使用者原句重送——這不是暫時性失敗，是內容問題。
    // 任務卡的禁語、脅迫同理。
    if (
      hasOutboundSafetyWarning(args.result) ||
      isGuideV3RefineSafetyRejection(guideV3Rejection)
    ) {
      return {
        kind: "response",
        response: jsonResponse({
          error: "OPTIMIZE_MESSAGE_SAFETY_BLOCKED",
          code: "OPTIMIZE_MESSAGE_SAFETY_BLOCKED",
          message:
            "這段內容帶有施壓或威脅的說法，安全守門已攔下，不提供結果。請改成尊重對方意願的說法。本次不會扣額度。",
          shouldChargeQuota: false,
        }, 502),
      };
    }
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_RESULT_INVALID",
        code: "OPTIMIZE_MESSAGE_RESULT_INVALID",
        message: "這次沒有產生可用的潤飾結果，請稍後再試。本次不會扣額度。",
        shouldChargeQuota: false,
      }, 502),
    };
  }
  if (guideV3Refine?.ok) {
    const optimizedMessage = args.result.optimizedMessage as Record<
      string,
      unknown
    >;
    return {
      kind: "ok",
      result: {
        ...args.result,
        optimizedMessage: {
          ...optimizedMessage,
          optimized: guideV3Refine.messages.join("\n"),
          // 任務卡的再調不把模型寫的 reason 交給 App，也不落帳（#128 規格 2.7）。
          reason: "",
        },
      },
    };
  }
  return { kind: "ok", result: args.result };
}

/// 任務卡的再調交給 App 前的最後一關（主審第 2 輪）：帳本裡的那一份（預檢重播，或結算時
/// 拿回別次請求寫的那一列）可能是還沒升版的 Edge 給的、沒跑過任務卡定稿，所以照這次的
/// 卡片規格再過一次守門與定稿；沒過回跟新結果一樣的擋下碼（重播本來就不扣）。通過才標
/// guideV3CardChecked：App 只把有標記的結果給採用、存成任務卡的稿，舊 Edge 回的結果
/// 因此不會被直接用掉。
export function checkGuideV3RefineDelivery(args: {
  result: Record<string, unknown>;
  guideV3Request: GuideV3RefineRequest;
  userDraft: string | undefined;
  requestId: string | null;
  userId: string;
  actualModel: string;
  sourceText: string;
  /// 這次剛定稿、剛交給結算的字：結算拿回的就是它，直接標記（不必再定稿一次）。
  alreadyCheckedText?: string | null;
}): OptimizeOutcomeValidation {
  const { alreadyCheckedText, ...rest } = args;
  const optimized = (args.result.optimizedMessage as
    | Record<string, unknown>
    | undefined)?.optimized;
  if (alreadyCheckedText != null && optimized === alreadyCheckedText) {
    return {
      kind: "ok",
      result: {
        ...args.result,
        optimizedMessage: {
          ...(args.result.optimizedMessage as Record<string, unknown>),
          reason: "",
        },
        guideV3CardChecked: true,
      },
    };
  }
  const outcome = validateOptimizeOutcome({
    ...rest,
    isRefineReplyMode: true,
    replay: true,
  });
  if (outcome.kind === "response") return outcome;
  return {
    kind: "ok",
    result: { ...outcome.result, guideV3CardChecked: true },
  };
}

export interface RefineFreeConsumptionOutcome {
  granted: boolean | null;
  remaining: number | null;
}

/// 免費額度的權威授權。位置很重要：必須在所有「結果無效就不扣費」的檢查
/// 之後，計數才不會被一次失敗的生成吃掉；replay 早已返回，走不到這裡。
/// 授權結果直接改寫 quotaUsage（與既有行為一字不差）。
export async function consumeRefineFreeAllowanceForUser(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  requestId: string | null;
  quotaUsage: OptimizeQuotaUsage;
  projectedRemaining: number | null;
}): Promise<RefineFreeConsumptionOutcome> {
  let remaining = args.projectedRemaining;
  const { data: allowanceData, error: allowanceError } = await args.supabase
    .rpc(
      "consume_refine_free_allowance",
      {
        p_user_id: args.userId,
        p_daily_limit: REFINE_FREE_DAILY_LIMIT,
        // 冪等鍵。同一 requestId 的並行重試都會走到這裡（ledger 尚未寫入，
        // replay preflight 兩邊都看不到），少了這個參數免費次數會被扣兩次。
        p_request_id: args.requestId,
      },
    );
  const consumption = classifyRefineFreeConsumption(
    allowanceData,
    allowanceError,
  );
  if (consumption.kind === "unavailable") {
    // 不扣費。分不出「額度已扣但回應中斷」與「完全沒扣到」時，改為扣錢
    // 的風險是使用者同時被吃掉一次免費額度又被扣 1 則。
    logError("refine_free_allowance_consume_failed", {
      user: summarizeUser(args.userId),
      requestId: args.requestId,
      error: consumption.message,
    });
  } else {
    remaining = consumption.remaining;
  }
  const refineOutcome = refineQuotaOutcomeFor(consumption);
  const refineShouldCharge = refineOutcome.shouldCharge;
  args.quotaUsage.shouldChargeQuota = refineShouldCharge;
  args.quotaUsage.quotaReason = refineOutcome.quotaReason;
  args.quotaUsage.chargedMessageCount = refineShouldCharge
    ? OPTIMIZE_MESSAGE_COST
    : 0;
  args.quotaUsage.estimatedMessageCount = refineShouldCharge
    ? OPTIMIZE_MESSAGE_COST
    : 0;
  return { granted: refineOutcome.granted, remaining };
}

export type OptimizeSettlementOutcome =
  | { kind: "response"; response: Response }
  | {
    kind: "settled";
    result: Record<string, unknown>;
    reportedCharge: number;
    monthlyUsed: number;
    dailyUsed: number;
  };

/// exactly-once settlement：驗證過的結果與固定 1 則扣費原子落帳。
/// 成功後改寫 quotaUsage（shouldChargeQuota=false＋回報用 quotaReason），
/// 與既有行為一字不差。
export async function settleOptimizeMessage(args: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  accountIsTest: boolean;
  isRefineReplyMode: boolean;
  refineFreeGranted: boolean | null;
  requestId: string;
  inputHash: string;
  result: Record<string, unknown>;
  userDraft: string | undefined;
  monthlyLimit: number;
  dailyLimit: number;
  quotaUsage: OptimizeQuotaUsage;
}): Promise<OptimizeSettlementOutcome> {
  const optimizeLedgerResult = buildOptimizeMessageLedgerResult(args.result);
  if (optimizeLedgerResult === null) {
    logError("optimize_message_ledger_snapshot_invalid", {
      user: summarizeUser(args.userId),
      requestId: args.requestId,
    });
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_RESULT_INVALID",
        code: "OPTIMIZE_MESSAGE_RESULT_INVALID",
        message: "這次沒有產生可用的潤飾結果，本次不會扣額度。",
      }, 500),
    };
  }
  const settlement = await settleOptimizeMessageRequest({
    // deno-lint-ignore no-explicit-any
    rpc: (fn: string, params: Record<string, unknown>): any =>
      args.supabase.rpc(fn, params),
    userId: args.userId,
    requestId: args.requestId,
    inputHash: args.inputHash,
    result: optimizeLedgerResult,
    monthlyLimit: args.monthlyLimit,
    dailyLimit: args.dailyLimit,
    chargeQuota: args.quotaUsage.shouldChargeQuota && !args.accountIsTest,
  });
  if (settlement.kind === "quota_exceeded") {
    const { data: authoritativeSub, error: authoritativeSubError } = await args
      .supabase
      .from("subscriptions")
      .select(
        "tier, monthly_messages_used, daily_messages_used, daily_reset_at, monthly_reset_at",
      )
      .eq("user_id", args.userId)
      .maybeSingle();
    if (authoritativeSubError || !authoritativeSub) {
      logError("optimize_message_quota_usage_sync_failed", {
        user: summarizeUser(args.userId),
        requestId: args.requestId,
        reason: settlement.reason,
        error: authoritativeSubError?.message ?? "subscription missing",
      });
      return {
        kind: "response",
        response: jsonResponse({
          error: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
          code: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
          message: "草稿潤飾額度確認回應中斷，正在安全重試。",
          retryable: true,
        }, 503),
      };
    }
    return {
      kind: "response",
      response: jsonResponse(
        buildQuotaExceededPayload({
          sub: authoritativeSub,
          cost: OPTIMIZE_MESSAGE_COST,
          reason: settlement.reason,
          monthlyLimit: args.monthlyLimit,
          dailyLimit: args.dailyLimit,
        }),
        429,
      ),
    };
  }
  if (settlement.kind === "mismatch") {
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH",
        code: "OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH",
        message: "這次草稿和先前的重試不一致，請重新送出。本次不會扣額度。",
      }, 409),
    };
  }
  if (settlement.kind === "retryable") {
    logError("optimize_message_settlement_transport_unknown", {
      user: summarizeUser(args.userId),
      requestId: args.requestId,
      error: settlement.message,
    });
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        code: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        message: "草稿潤飾額度確認回應中斷，正在安全重試。",
        retryable: true,
      }, 503),
    };
  }
  if (settlement.kind === "failed") {
    logError("optimize_message_settlement_failed", {
      user: summarizeUser(args.userId),
      requestId: args.requestId,
      error: settlement.message,
    });
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_SETTLEMENT_FAILED",
        code: "OPTIMIZE_MESSAGE_SETTLEMENT_FAILED",
        message: "草稿潤飾額度確認失敗，請稍後再試。本次不會扣額度。",
      }, 500),
    };
  }

  const hydratedSettlement = hydrateOptimizeMessageReplayResult(
    settlement.result,
    args.userDraft ?? "",
  );
  if (hydratedSettlement === null) {
    logError("optimize_message_settlement_result_invalid", {
      user: summarizeUser(args.userId),
      requestId: args.requestId,
    });
    return {
      kind: "response",
      response: jsonResponse({
        error: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        code: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE",
        message: "草稿潤飾結果恢復中斷，正在安全重試。",
        retryable: true,
      }, 503),
    };
  }
  args.quotaUsage.shouldChargeQuota = false;
  args.quotaUsage.quotaReason = settlement.charged
    ? (args.isRefineReplyMode
      ? "refine_reply_fixed_1"
      : "optimize_message_fixed_1")
    : args.accountIsTest
    ? "test_account_waived"
    // 微調的免費輪次是刻意帶 chargeQuota:false 進帳本的，不是冪等重播。
    : args.refineFreeGranted === true
    ? "refine_free_daily"
    : "optimize_message_idempotent_replay";
  return {
    kind: "settled",
    result: hydratedSettlement,
    reportedCharge: settlement.charged ? OPTIMIZE_MESSAGE_COST : 0,
    monthlyUsed: settlement.monthlyUsed,
    dailyUsed: settlement.dailyUsed,
  };
}
