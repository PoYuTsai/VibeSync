import { classifyQuotaRpcError } from "../_shared/quota.ts";
import type { GuideV3RefineRequest } from "./guide_v3/refine_card.ts";

export const OPTIMIZE_MESSAGE_COST = 1;
export const OPTIMIZE_MESSAGE_REPLAY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function optimizeMessageReplayCutoffIso(
  now = new Date(),
): string {
  return new Date(
    now.getTime() - OPTIMIZE_MESSAGE_REPLAY_WINDOW_MS,
  ).toISOString();
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function isValidOptimizeMessageRequestId(
  value: unknown,
): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/**
 * Bind an idempotency key to every normalized input that can affect the
 * optimize-message answer. The client never supplies this hash; the Edge
 * function computes it after request validation.
 */
export async function computeOptimizeMessageInputHash(input: {
  messages: unknown;
  userDraft: string;
  sessionContext?: unknown;
  conversationSummary?: string | null;
  partnerSummary?: string | null;
  effectiveStyleContext?: string | null;
  knownContactName?: string | null;
  forceModel?: string | null;
  refineInstruction?: string | null;
}): Promise<string> {
  const refineInstruction = input.refineInstruction?.trim() ?? "";
  const canonical = JSON.stringify([
    input.messages,
    input.userDraft,
    input.sessionContext ?? null,
    input.conversationSummary ?? null,
    input.partnerSummary ?? null,
    input.effectiveStyleContext ?? null,
    input.knownContactName ?? null,
    input.forceModel ?? null,
    // 只有非空才 append。寫成 `input.refineInstruction ?? null` 會讓陣列永遠
    // 是 9 元素，舊請求的 hash 立刻全變，7 天窗內的 pending 全毀。
    ...(refineInstruction ? [refineInstruction] : []),
    // 任務卡的卡片規格刻意不進來（主審第 2 輪）：還沒升版的 Edge 不認 guideV3Card，
    // 新舊 Edge 對同一次請求必須算出同一個 hash，兩個方向的重試才都能 replay、不重扣。
    // 不同規格不會共用 requestId，靠的是 App 的 fingerprint；重播的結果交出前還會照
    // 這次的規格再定稿一次（optimize_refine_flow.ts checkGuideV3RefineDelivery）。
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/// 任務卡專用雜湊的版本字串（#128 規格 2.5）。改了任何欄位或順序就要換版本：上線中的重試會對不上帳本列。
export const GUIDE_V3_REFINE_HASH_VERSION = "guide_v3_card_refine:2";

/**
 * 任務卡「再調一下」自己的重播雜湊（#128 規格 2.5，Bruce 2026-11-29「改」）。一般微調、潤飾的
 * computeOptimizeMessageInputHash 一行不改；任務卡改用這一個，所以一般微調或潤飾留下的帳本列，任務卡請求一定
 * 重播不到（另外帳本列也是用任務卡專用編號找，guide_v3/refine_request_id.ts）。舊伺服器解析不了 version 2，
 * 不會替任務卡請求算雜湊，所以不必跟舊伺服器算出同一顆。
 *
 * 內容：版本字串；一般雜湊用到的全部欄位；refineInstruction 的原始欄位（不去頭尾空白，跟快捷指令的比對一致）；
 * 錨點；正規化後的完整卡片規格；quick。同一個 requestId 換了按鈕、自己打了跟按鈕一樣的字、改了卡片規格或錨點，
 * 都算不同輸入（「對不上」、不重播）。
 */
export async function computeGuideV3RefineInputHash(input: {
  messages: unknown;
  userDraft: string;
  sessionContext?: unknown;
  conversationSummary?: string | null;
  partnerSummary?: string | null;
  effectiveStyleContext?: string | null;
  knownContactName?: string | null;
  forceModel?: string | null;
  rawRefineInstruction: string;
  refineAnchorText?: string | null;
  request: GuideV3RefineRequest;
}): Promise<string> {
  const { card, quick } = input.request;
  const canonical = JSON.stringify([
    GUIDE_V3_REFINE_HASH_VERSION,
    input.messages,
    input.userDraft,
    input.sessionContext ?? null,
    input.conversationSummary ?? null,
    input.partnerSummary ?? null,
    input.effectiveStyleContext ?? null,
    input.knownContactName ?? null,
    input.forceModel ?? null,
    input.rawRefineInstruction,
    input.refineAnchorText ?? null,
    // 固定順序的陣列，不靠物件鍵的順序。
    [
      card.task,
      card.effectiveTask,
      card.voice,
      card.method,
      card.direction,
      card.questionBudget,
      card.questionCount,
    ],
    quick,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export type OptimizeMessageReplayRow = {
  input_hash: string;
  result_json: Record<string, unknown>;
  created_at?: string;
};

export type OptimizeMessageReplayPreflight =
  | { kind: "fresh" }
  | { kind: "mismatch" }
  | { kind: "replay"; result: Record<string, unknown> };

export function classifyOptimizeMessageReplayPreflight(
  row: OptimizeMessageReplayRow | null,
  inputHash: string,
): OptimizeMessageReplayPreflight {
  if (!row) return { kind: "fresh" };
  if (row.input_hash !== inputHash) return { kind: "mismatch" };
  return { kind: "replay", result: row.result_json };
}

export function hasUsableOptimizedMessage(
  result: Record<string, unknown>,
): boolean {
  const optimizedMessage = result.optimizedMessage;
  if (
    !optimizedMessage || typeof optimizedMessage !== "object" ||
    Array.isArray(optimizedMessage)
  ) {
    return false;
  }
  return typeof (optimizedMessage as Record<string, unknown>).optimized ===
      "string" &&
    ((optimizedMessage as Record<string, unknown>).optimized as string).trim()
        .length > 0;
}

/**
 * 模型明確宣告 userDraft 無法理解（亂碼防呆條款設 unusable: true）。
 *
 * 呼叫端據此走與安全守門同一條「不寫 ledger、不扣費」路徑，但回專屬
 * 錯誤碼讓 client 顯示「看不懂這段草稿」而不是通用的「結果無效請稍後再試」。
 * 必須在 hasUsableOptimizedMessage 之前判斷：模型可能違規把說明文字塞進
 * optimized（2026-08-16 Eric 實測），那會讓結果看起來「可用」。
 */
export function isOptimizeDraftUnreadable(
  result: Record<string, unknown>,
): boolean {
  const optimizedMessage = result.optimizedMessage;
  if (
    !optimizedMessage || typeof optimizedMessage !== "object" ||
    Array.isArray(optimizedMessage)
  ) {
    return false;
  }
  return (optimizedMessage as Record<string, unknown>).unusable === true;
}

/**
 * Persist only the generated fields needed for a lost-response replay. The
 * raw original-draft, conversation, context, usage, and telemetry fields never
 * enter this record. The generated text may still reflect those inputs.
 */
export function buildOptimizeMessageLedgerResult(
  result: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!hasUsableOptimizedMessage(result)) return null;
  const optimizedMessage = result.optimizedMessage as Record<string, unknown>;
  return {
    optimizedMessage: {
      optimized: (optimizedMessage.optimized as string).trim(),
      reason: typeof optimizedMessage.reason === "string"
        ? optimizedMessage.reason
        : "",
    },
  };
}

/** Rebuild the client response from a minimal ledger snapshot plus this
 * request's hash-bound draft. The draft is never read from persistent data. */
export function hydrateOptimizeMessageReplayResult(
  ledgerResult: Record<string, unknown>,
  originalDraft: string,
): Record<string, unknown> | null {
  const minimal = buildOptimizeMessageLedgerResult(ledgerResult);
  if (!minimal) return null;
  const optimizedMessage = minimal.optimizedMessage as Record<string, unknown>;
  return {
    optimizedMessage: {
      original: originalDraft,
      optimized: optimizedMessage.optimized,
      reason: optimizedMessage.reason,
    },
  };
}

export type OptimizeMessageSettlement =
  | {
    kind: "settled";
    charged: boolean;
    result: Record<string, unknown>;
    monthlyUsed: number;
    dailyUsed: number;
  }
  | {
    kind: "quota_exceeded";
    reason: "monthly_limit_exceeded" | "daily_limit_exceeded";
  }
  | { kind: "mismatch" }
  | { kind: "retryable"; message: string }
  | { kind: "failed"; message: string };

export type OptimizeMessageRpc = (
  fn: string,
  params: Record<string, unknown>,
) => PromiseLike<{
  data: unknown;
  error: { message?: string; code?: string } | null;
}>;

function isAmbiguousRpcTransportFailure(error: {
  message?: string;
  code?: string;
}): boolean {
  const code = error.code?.trim() ?? "";
  const message = error.message?.toLowerCase() ?? "";
  return code === "" || code.startsWith("08") || code.startsWith("PGRST0") ||
    /(fetch|network|connection|socket|timeout|timed out|reset)/.test(message);
}

/**
 * Atomically stores the first successful result and, for non-test accounts,
 * increments quota by exactly one. A replay returns the stored result and
 * never increments usage again.
 */
export async function settleOptimizeMessageRequest(input: {
  rpc: OptimizeMessageRpc;
  userId: string;
  requestId: string;
  inputHash: string;
  result: Record<string, unknown>;
  monthlyLimit: number;
  dailyLimit: number;
  chargeQuota: boolean;
}): Promise<OptimizeMessageSettlement> {
  if (
    !isValidOptimizeMessageRequestId(input.requestId) ||
    !SHA256_PATTERN.test(input.inputHash)
  ) {
    return { kind: "failed", message: "invalid optimize request identity" };
  }

  let rpcResponse: Awaited<ReturnType<OptimizeMessageRpc>>;
  try {
    rpcResponse = await input.rpc(
      "settle_optimize_message_request",
      {
        p_user_id: input.userId,
        p_request_id: input.requestId,
        p_input_hash: input.inputHash,
        p_result_json: input.result,
        p_monthly_limit: input.monthlyLimit,
        p_daily_limit: input.dailyLimit,
        p_charge_quota: input.chargeQuota,
      },
    );
  } catch (error) {
    return {
      kind: "retryable",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  const { data, error } = rpcResponse;

  if (error) {
    const quotaReason = classifyQuotaRpcError(error.message);
    if (quotaReason) {
      return { kind: "quota_exceeded", reason: quotaReason };
    }
    if (error.message?.includes("OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH")) {
      return { kind: "mismatch" };
    }
    if (isAmbiguousRpcTransportFailure(error)) {
      return {
        kind: "retryable",
        message: error.message || "optimize settlement transport failed",
      };
    }
    return {
      kind: "failed",
      message: error.message ||
        "settle_optimize_message_request failed without message",
    };
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return {
      kind: "retryable",
      message: "invalid optimize settlement response",
    };
  }
  const record = data as Record<string, unknown>;
  const result = record.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return {
      kind: "retryable",
      message: "missing optimize settlement result",
    };
  }
  if (!hasUsableOptimizedMessage(result as Record<string, unknown>)) {
    return {
      kind: "retryable",
      message: "invalid optimize settlement result",
    };
  }
  if (typeof record.charged !== "boolean") {
    return {
      kind: "retryable",
      message: "missing optimize settlement charge state",
    };
  }
  if (
    typeof record.monthlyUsed !== "number" ||
    !Number.isInteger(record.monthlyUsed) || record.monthlyUsed < 0 ||
    typeof record.dailyUsed !== "number" ||
    !Number.isInteger(record.dailyUsed) || record.dailyUsed < 0
  ) {
    return {
      kind: "retryable",
      message: "missing optimize settlement usage counters",
    };
  }

  return {
    kind: "settled",
    charged: record.charged === true,
    result: result as Record<string, unknown>,
    monthlyUsed: record.monthlyUsed,
    dailyUsed: record.dailyUsed,
  };
}
