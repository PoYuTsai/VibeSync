// 把一次模型呼叫的用量與估算成本記進 ai_logs。給原本沒記成本的函式用
// （coach-chat、coach-follow-up）。
//
// 只記數字：誰、哪個模型、幾個 token、估多少美元、花多久。不記 prompt、不記
// 回覆內容（request_body／response_body 留空）——問教練的內容是用戶最私密的資料，
// 成本帳不需要它。
//
// 記帳絕不影響功能：算不出來、寫不進去都只留一行 log，不丟例外、不拖慢回應
// （由呼叫端丟到背景做）。

import {
  estimateCostUsd,
  HAIKU_4_5_PRICING,
  SONNET_5_5_PRICING,
  SONNET_5_PRICING,
  type TokenPricing,
  type TokenUsage,
} from "./model_pricing.ts";

/** 只認得這幾個模型的單價；不認得的不估價（cost_usd 留空），不拿別的型號充數。 */
const PRICING_BY_MODEL: Record<string, TokenPricing> = {
  "claude-sonnet-5": SONNET_5_PRICING,
  "claude-sonnet-5-5": SONNET_5_5_PRICING,
  "claude-haiku-4-5-20251001": HAIKU_4_5_PRICING,
};

function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

/** 從 Anthropic Messages API 的回應取出四格 token 數；沒有 usage 回 null。 */
export function readAnthropicUsage(response: unknown): TokenUsage | null {
  if (typeof response !== "object" || response === null) return null;
  const usage = (response as Record<string, unknown>).usage;
  if (typeof usage !== "object" || usage === null || Array.isArray(usage)) {
    return null;
  }
  const u = usage as Record<string, unknown>;
  if (
    typeof u.input_tokens !== "number" && typeof u.output_tokens !== "number"
  ) {
    return null;
  }
  return {
    inputTokens: tokenCount(u.input_tokens),
    outputTokens: tokenCount(u.output_tokens),
    cacheReadInputTokens: tokenCount(u.cache_read_input_tokens),
    cacheCreationInputTokens: tokenCount(u.cache_creation_input_tokens),
  };
}

export interface AiUsageLogInput {
  userId: string;
  /** ai_logs.request_type，例如 coach_chat。 */
  requestType: string;
  model: string;
  /** Anthropic 的原始回應（只讀它的 usage）。 */
  response: unknown;
  latencyMs: number;
}

/** 要寫進 ai_logs 的那一列；沒有 usage 就回 null（不寫一列全是 0 的）。 */
export function buildAiUsageLogRow(
  input: AiUsageLogInput,
): Record<string, unknown> | null {
  const usage = readAnthropicUsage(input.response);
  if (!usage) return null;
  const pricing = Object.hasOwn(PRICING_BY_MODEL, input.model)
    ? PRICING_BY_MODEL[input.model]
    : null;
  // ai_logs.input_tokens 只有一格：把快取讀寫的 token 也算進去，數字才對得上成本。
  const inputTokens = usage.inputTokens + usage.cacheReadInputTokens +
    usage.cacheCreationInputTokens;
  return {
    user_id: input.userId,
    model: input.model,
    request_type: input.requestType,
    input_tokens: inputTokens,
    output_tokens: usage.outputTokens,
    cost_usd: pricing
      ? Math.round(estimateCostUsd(usage, pricing) * 1_000_000) / 1_000_000
      : null,
    latency_ms: Math.max(0, Math.round(input.latencyMs)),
    status: "success",
  };
}

export interface AiUsageLogClient {
  from(table: string): {
    insert(
      row: Record<string, unknown>,
    ): PromiseLike<{ error: { code?: string } | null }>;
  };
}

/** 寫一列用量。永不拋出；回傳有沒有寫進去。 */
export async function recordAiUsage(
  client: AiUsageLogClient,
  input: AiUsageLogInput,
): Promise<boolean> {
  try {
    const row = buildAiUsageLogRow(input);
    if (!row) return false;
    const { error } = await client.from("ai_logs").insert(row);
    if (error) {
      console.warn("[ai-usage-log] insert_failed", error.code ?? "unknown");
      return false;
    }
    return true;
  } catch {
    console.warn("[ai-usage-log] insert_threw");
    return false;
  }
}

/** 一個請求自己的用量佇列。 */
export interface AiUsageQueue {
  /** 記下一筆，先不寫資料庫。永不拋出。 */
  add(input: AiUsageLogInput): void;
  /** 把排著的在背景寫掉，不等它。永不拋出。 */
  flushInBackground(): void;
}

async function writeRows(
  client: AiUsageLogClient,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (const row of rows) {
    try {
      const { error } = await client.from("ai_logs").insert(row);
      if (error) {
        console.warn("[ai-usage-log] insert_failed", error.code ?? "unknown");
      }
    } catch {
      console.warn("[ai-usage-log] insert_threw");
    }
  }
}

/**
 * 每個請求開一個自己的佇列。
 *
 * add 在請求的時間預算裡（模型剛回來、後面還有期限判斷與扣點），所以只做「讀幾個
 * 數字、放進陣列」。真正的寫入由這個請求自己在結果定案後呼叫 flushInBackground。
 * 佇列不跨請求共用：別的請求結束不會在這個請求還在跑的時候幫它寫
 * （主審兩輪擋的都是「寫入的同步時間落在某個請求的期限判斷之前」）。
 * 有 EdgeRuntime.waitUntil 就交給它，回應送出後函式不會被立刻收掉。
 */
export function createAiUsageQueue(client: AiUsageLogClient): AiUsageQueue {
  let rows: Record<string, unknown>[] = [];
  return {
    add(input) {
      try {
        const row = buildAiUsageLogRow(input);
        if (row && rows.length < 50) rows.push(row);
      } catch {
        // 記帳失敗不影響請求。
      }
    },
    flushInBackground() {
      try {
        if (rows.length === 0) return;
        const pending = rows;
        rows = [];
        const task = writeRows(client, pending);
        const runtime = (globalThis as {
          EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void };
        }).EdgeRuntime;
        if (runtime && typeof runtime.waitUntil === "function") {
          runtime.waitUntil(task);
        }
      } catch {
        // 交不出去就讓 task 自己跑；writeRows 不會 reject。
      }
    },
  };
}
