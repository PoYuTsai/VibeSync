// DeepSeek 呼叫（OpenAI 相容 /chat/completions）。
// 全域律：外部 API 必 try-catch、錯誤訊息不得 minified。

import type { ChatMessage } from "./prompt.ts";

// 2026-10-02：DeepSeek 已退役 `deepseek-v4-flash` 背後的模型，9/10 起舊名改道到
// V4.1-Flash，新正式名是 `deepseek-flash`（官方 pricing／news260910）。舊名改道
// 期限官方沒說，所以改用新名。V4.1 一樣預設開 thinking，下面照舊明確關掉。
export const DEEPSEEK_MODEL = "deepseek-flash";
export const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";

export interface DeepSeekArgs {
  apiKey: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  jsonMode?: boolean;
  /** V4 defaults to thinking enabled; latency-sensitive binary checks opt out. */
  thinking?: { type: "enabled" | "disabled" };
  timeoutMs: number;
  endpoint?: string;
  model?: string;
}

/**
 * 一次呼叫的 token 用量，讀自回應的 `usage`：
 * `prompt_tokens`、`prompt_cache_hit_tokens`、`prompt_cache_miss_tokens`、
 * `completion_tokens`。`prompt_tokens` 是命中與未命中的合計。2026-11 經網路搜尋
 * 對過官方 Chat Completions 文件與 KV cache 指南的內容（開發環境連不到 DeepSeek
 * 文件網站）。
 * `completion_tokens` 含 reasoning tokens；本專案預設關 thinking。
 * 生活圈的花費保險絲用它估價（`circle_cost.ts`）。
 */
export interface DeepSeekUsage {
  promptTokens: number;
  promptCacheHitTokens: number;
  promptCacheMissTokens: number;
  completionTokens: number;
}

export interface DeepSeekResult {
  text: string;
  /** 回應沒有可讀的 `usage` 時是 null（呼叫端自己決定怎麼估）。 */
  usage: DeepSeekUsage | null;
}

/**
 * 拿到 HTTP 200、但內容不能用的失敗（`deepseek_max_tokens`、`deepseek_empty_content`）。
 * 這兩種 DeepSeek 照樣計費，所以錯誤上帶著用量，讓保險絲不會漏算。
 * 訊息字串跟以前完全一樣，既有呼叫端照舊用 `message` 判斷。
 */
export class DeepSeekCallError extends Error {
  readonly usage: DeepSeekUsage | null;

  constructor(message: string, usage: DeepSeekUsage | null) {
    super(message);
    this.name = "DeepSeekCallError";
    this.usage = usage;
  }
}

function nonNegativeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

/**
 * 從回應的 `usage` 讀出用量。讀不出可靠的數字就回 null，讓呼叫端改用保守估值
 * （生活圈保險絲見 `circle_cost.ts` 的 `CIRCLE_COST_MISSING_USAGE_USD`），不要記成 0：
 * - `usage` 不是物件、讀不到 `completion_tokens`，或算不出 prompt 總數
 *   （沒有 `prompt_tokens`，命中與未命中也沒有兩個都在）→ null。
 * - 數字互相矛盾（命中加未命中不等於 `prompt_tokens`、單項超過總數）→ null。
 * - 命中或未命中缺一個時，用 prompt 總數減掉另一個；兩個都缺時，整個 prompt
 *   都算未命中（比較貴的那一格），寧可估高。
 * 負數、NaN、字串一律當成讀不到；小數無條件捨去。
 */
export function parseDeepSeekUsage(raw: unknown): DeepSeekUsage | null {
  if (raw === null || typeof raw !== "object") return null;
  const usage = raw as Record<string, unknown>;
  const completion = nonNegativeCount(usage.completion_tokens);
  if (completion === null) return null;
  const hit = nonNegativeCount(usage.prompt_cache_hit_tokens);
  const miss = nonNegativeCount(usage.prompt_cache_miss_tokens);
  const prompt = nonNegativeCount(usage.prompt_tokens);
  const result = (hitTokens: number, missTokens: number): DeepSeekUsage => ({
    promptTokens: hitTokens + missTokens,
    promptCacheHitTokens: hitTokens,
    promptCacheMissTokens: missTokens,
    completionTokens: completion,
  });
  if (prompt === null) {
    return hit !== null && miss !== null ? result(hit, miss) : null;
  }
  // 數字互相矛盾（命中加未命中不等於總數、單項超過總數）時不猜，回 null 走保守估值；
  // 照收的話，估價只看命中與未命中，對不上的那段輸入會漏算（#134 主審 P2）。
  if (hit !== null && miss !== null) {
    return hit + miss === prompt ? result(hit, miss) : null;
  }
  if (hit !== null) return hit <= prompt ? result(hit, prompt - hit) : null;
  if (miss !== null) return miss <= prompt ? result(prompt - miss, miss) : null;
  return result(0, prompt);
}

/**
 * 呼叫 DeepSeek，回傳 assistant 訊息純文字與 token 用量。
 * 任何 HTTP / 逾時 / 空回覆都丟出帶可讀訊息的 Error，由 handler 轉 5xx（未扣額度）。
 */
export async function callDeepSeekWithUsage(
  args: DeepSeekArgs,
): Promise<DeepSeekResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), args.timeoutMs);
  try {
    const body: Record<string, unknown> = {
      model: args.model ?? DEEPSEEK_MODEL,
      messages: args.messages,
      max_tokens: args.maxTokens,
      temperature: args.temperature,
      stream: false,
    };
    if (args.jsonMode) {
      body.response_format = { type: "json_object" };
    }
    // 呼叫端沒明講就一律關 thinking（2026-08-11，用真 DeepSeek 跑離線黑箱抓到）。
    // V4 預設開 thinking，而 reasoning tokens 是算在 completion 裡的；本專案每個
    // 呼叫端的 max_tokens 都是照「只輸出可見文字」估的（分類器 450／聊天 200）。
    // 實測 reasoning 就吃掉 380-415：分類器 6/6 輪 finish_reason=length →
    // 丟 deepseek_max_tokens → 溫度／熟悉度整場不動；聊天 1/3 回空字串燒掉重試。
    // 關掉之後分類器 completion 62 tokens、finish_reason=stop，又快又便宜。
    // 真的需要 thinking 的呼叫端自己傳 { type: "enabled" }。
    body.thinking = args.thinking ?? { type: "disabled" };

    const res = await fetch(args.endpoint ?? DEEPSEEK_ENDPOINT, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${args.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      // 只保留 status：response body 可能含 provider 端細節，不寫進錯誤訊息
      // （handler 會 log 此訊息）。body 讀掉避免連線懸置。
      await res.text().catch(() => "");
      throw new Error(`deepseek_http_${res.status}`);
    }

    // HTTP 200 但內容不是 JSON：同 claude.ts，原生 SyntaxError 的訊息會摘錄回應原文，改丟固定代碼、
    // 型別仍是 SyntaxError（#175 主審第 2 輪 P1）。
    const json = await res.json().catch((error: unknown) => {
      throw error instanceof SyntaxError
        ? new SyntaxError("deepseek_invalid_json")
        : error;
    });
    const usage = parseDeepSeekUsage(json?.usage);
    const choice = json?.choices?.[0];
    if (choice?.finish_reason === "length") {
      throw new DeepSeekCallError("deepseek_max_tokens", usage);
    }
    const content = choice?.message?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new DeepSeekCallError("deepseek_empty_content", usage);
    }
    return { text: content.trim(), usage };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error("deepseek_timeout");
    }
    throw e instanceof Error ? e : new Error(String(e));
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * 呼叫 DeepSeek，回傳 assistant 訊息純文字（既有呼叫端用這支，行為不變）。
 * 任何 HTTP / 逾時 / 空回覆都丟出帶可讀訊息的 Error，由 handler 轉 5xx（未扣額度）。
 */
export async function callDeepSeek(args: DeepSeekArgs): Promise<string> {
  return (await callDeepSeekWithUsage(args)).text;
}
