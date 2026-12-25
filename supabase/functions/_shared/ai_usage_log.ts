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

type QueuedUsage = { client: AiUsageLogClient; row: Record<string, unknown> };

/** 等著寫的用量。同一個 isolate 的請求共用；每一筆自己帶著是誰的。 */
const queue: QueuedUsage[] = [];
const QUEUE_LIMIT = 200;

/**
 * 記下一筆用量，先不寫資料庫。
 *
 * 這一步在請求的時間預算裡（模型剛回來、後面還有期限判斷與扣點），所以只做
 * 「讀幾個數字、放進陣列」；真正的寫入等回應定案後由 flushAiUsageInBackground 做
 * （主審第 1 輪：在這裡就開始寫，接近逾時時會改變鍵盤的回應與扣點）。永不拋出。
 */
export function queueAiUsage(
  client: AiUsageLogClient,
  input: AiUsageLogInput,
): void {
  try {
    const row = buildAiUsageLogRow(input);
    if (!row) return;
    if (queue.length >= QUEUE_LIMIT) queue.shift();
    queue.push({ client, row });
  } catch {
    // 記帳失敗不影響請求。
  }
}

async function writeQueued(items: QueuedUsage[]): Promise<void> {
  for (const { client, row } of items) {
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
 * 把排著的用量在背景寫掉，不等它。有 EdgeRuntime.waitUntil 就交給它（回應送出後
 * 函式不會被立刻收掉）；沒有就讓它自己跑完。永不拋出。
 */
export function flushAiUsageInBackground(): void {
  try {
    if (queue.length === 0) return;
    const task = writeQueued(queue.splice(0, queue.length));
    const runtime = (globalThis as {
      EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void };
    }).EdgeRuntime;
    if (runtime && typeof runtime.waitUntil === "function") {
      runtime.waitUntil(task);
    }
  } catch {
    // 交不出去就讓 task 自己跑；writeQueued 不會 reject。
  }
}

/** 包住函式入口：回應（或例外）定案之後才把這段時間排著的用量寫掉。 */
export function withAiUsageFlush<A extends unknown[], R>(
  handler: (...args: A) => R | Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } finally {
      flushAiUsageInBackground();
    }
  };
}
