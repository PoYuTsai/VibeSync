// 評測直接呼叫 Anthropic（評審、是非題這類不經過正式環境 handler 的呼叫）。
// 請求的 thinking／effort／max_tokens 一律用正式環境的 `_shared/model_request_params.ts` 組，不在工具裡手抄：
// 手抄過的三個坑（模型沒跟著換、沒關 thinking 吃光 max_tokens、拿 content[0] 當文字）見 Dev Brain
// 〈prompt 評測跑在非生產模型上會讓整串優化結論作廢〉。
import {
  maxTokensFor,
  modelRequestParams,
  type Sonnet55Effort,
} from "../../supabase/functions/_shared/model_request_params.ts";
import type { Usage } from "./paid_gate.ts";

/// 模型回的 token 數：有限的非負數。
export function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/// 模型回的用量。輸入、輸出一定要有，快取兩欄沒用到時可能沒給或是 null（當 0）；有一欄不是有限的非負數就整個不算，呼叫端照沒有用量
/// 處理：保留預留額、整批停。當成零會少算錢，硬轉會變成 NaN、跟預算比大小永遠是 false，閘門都會失效。
export function usageFrom(raw: unknown): Usage | null {
  const u = raw as Record<string, unknown> | null | undefined;
  if (!u || !isTokenCount(u.input_tokens) || !isTokenCount(u.output_tokens)) {
    return null;
  }
  const [cacheRead, cacheCreation] = [
    u.cache_read_input_tokens ?? 0,
    u.cache_creation_input_tokens ?? 0,
  ];
  if (!isTokenCount(cacheRead) || !isTokenCount(cacheCreation)) return null;
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheCreation,
  };
}

export function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/// 回覆裡所有 text 區塊接起來；不假設 content[0] 是文字（有 thinking 區塊時不是）。
export function textOf(json: unknown): string {
  const content = (json as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((b) =>
    b?.type === "text" && typeof b.text === "string" ? [b.text] : []
  ).join("");
}

/// 模型請求的提示詞字數（system 區塊＋使用者那一則）。
export function promptChars(body: Record<string, unknown>): {
  system: number;
  user: number;
} {
  const system = (body.system as { text?: string }[] | undefined ?? [])
    .map((b) => b.text ?? "").join("");
  const user = (body.messages as { content?: unknown }[] | undefined ?? [])
    .map((m) => typeof m.content === "string" ? m.content : "").join("");
  return { system: system.length, user: user.length };
}

/// 組一個 Anthropic messages 請求。visibleMaxTokens 是看得到的輸出預算；會先思考的模型由正式環境的 maxTokensFor 加餘裕。
/// thinking、effort、temperature 交給正式環境的 modelRequestParams 決定，這裡不看模型名。
export function anthropicRequestBody(args: {
  readonly model: string;
  readonly visibleMaxTokens: number;
  readonly system: string;
  readonly user: string;
  readonly outputConfig?: Record<string, unknown>;
  readonly effort?: Sonnet55Effort;
  readonly temperature?: number;
  readonly thinkingHeadroomTokens?: number;
}): Record<string, unknown> {
  return {
    model: args.model,
    max_tokens: maxTokensFor(
      args.model,
      args.visibleMaxTokens,
      args.thinkingHeadroomTokens,
    ),
    system: [{ type: "text", text: args.system }],
    messages: [{ role: "user", content: args.user }],
    ...modelRequestParams(args.model, {
      outputConfig: args.outputConfig,
      effort: args.effort,
      temperature: args.temperature,
    }),
  };
}

export interface ModelReply {
  /// HTTP 狀態；連線就失敗的停在 BLOCKED。
  readonly status: number | "BLOCKED";
  /// 回覆裡可以用的用量；呼叫失敗但有用量時照樣帶回來結算。
  readonly usage: Usage | null;
  /// 模型寫的原文；沒拿到是 null。
  readonly raw: string | null;
  /// 模型回的停止原因（max_tokens 就是被上限切斷、內容多半不完整）；沒回是 null。
  readonly stopReason: string | null;
  /// 沒拿到可以用的回覆的原因；拿到了就是 null。只有固定的代碼：原始的錯誤訊息不往外帶，標頭驗證失敗的訊息會把整個金鑰寫出來。
  readonly error:
    | "CONNECTION_FAILED"
    | "HTTP_ERROR"
    | "INVALID_REPLY"
    | null;
}

/// 一次呼叫最多等這麼久（含讀完內容）。
export const CALL_TIMEOUT_MS = 120_000;

/// 打一次 Anthropic（不串流）。連線失敗、逾時、不是 2xx、回覆不是 JSON、沒有文字，都回固定的錯誤代碼、不丟錯：丟出去會中止整批，
/// 前面已經花錢拿到的結果也跟著沒有紀錄。有可信的用量就一起帶回來結算，不管成不成功。
export async function callAnthropic(
  fetchImpl: typeof fetch,
  apiKey: string,
  body: Record<string, unknown>,
  timeoutMs: number = CALL_TIMEOUT_MS,
): Promise<ModelReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let status: number | "BLOCKED" = "BLOCKED";
  let ok: boolean;
  let text: string;
  try {
    const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    status = response.status;
    ok = response.ok;
    text = await response.text();
  } catch {
    return {
      status,
      usage: null,
      raw: null,
      stopReason: null,
      error: "CONNECTION_FAILED",
    };
  } finally {
    clearTimeout(timer);
  }
  const reply = jsonOrNull(text) as
    | { usage?: unknown; stop_reason?: unknown }
    | null;
  const usage = usageFrom(reply?.usage);
  const stopReason = typeof reply?.stop_reason === "string"
    ? reply.stop_reason
    : null;
  const raw = textOf(reply);
  if (!ok) return { status, usage, raw: null, stopReason, error: "HTTP_ERROR" };
  return raw === ""
    ? { status, usage, raw: null, stopReason, error: "INVALID_REPLY" }
    : { status, usage, raw, stopReason, error: null };
}
