// Anthropic streaming wrapper for analyze-chat.
//
// This mirrors fallback.ts request headers and prompt caching, but asks Claude
// for SSE streaming output and exposes only text deltas to the caller.

import {
  type ModelCallBudget,
  type ProviderAttemptFailure,
  type ProviderUsage,
  readProviderUsage,
  readRefusalCategory,
} from "./model_call_budget.ts";
import {
  nextFallbackModel as nextModelInChain,
  providerMaxAttempts,
} from "./model_fallback_chain.ts";
import {
  maxTokensFor,
  modelRequestParams,
  type Sonnet55Effort,
} from "../_shared/model_request_params.ts";

type ClaudeMessageContent =
  | string
  | Array<{
    type: string;
    text?: string;
    source?: { type: string; media_type: string; data: string };
  }>;

export interface ClaudeStreamingRequest {
  model: string;
  max_tokens: number;
  system: string;
  messages: Array<{ role: string; content: ClaudeMessageContent }>;
  thinking?: { type: "disabled" };
  /// 只對 Sonnet 5.5 有作用：這一次呼叫的 effort；沒給照共用設定（low）。備援換到別的模型時不沿用。
  effort?: Sonnet55Effort;
  /// 只對 Sonnet 5.5 有作用：思考吃掉的 max_tokens 餘裕；沒給照共用設定（4000）。備援換到別的模型時不沿用。
  thinkingHeadroomTokens?: number;
}

export interface ClaudeStreamingOptions {
  budget?: ModelCallBudget;
  purpose?: string;
  allowModelFallback?: boolean;
  absoluteDeadlineAtMs?: number;
  timeout: number;
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
}

export interface StreamingClaudeResult {
  model: string;
  textStream: AsyncGenerator<string>;
  usage: ClaudeStreamTokenUsage;
}

export interface ClaudeStreamTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

export interface AiStreamingServiceErrorMetadata {
  status?: number;
  timeoutMs?: number;
  /// 拒答的安全過濾類別（stop_details.category）；只給 ai_logs，不給 App。
  refusalCategory?: string;
}

export class AiStreamingServiceError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable: boolean = false,
    public readonly metadata: AiStreamingServiceErrorMetadata = {},
  ) {
    super(message);
    this.name = "AiStreamingServiceError";
  }
}

const DEFAULT_OPTIONS: ClaudeStreamingOptions = {
  timeout: 30000,
  fetchImpl: fetch,
};

/// 這個主模型最多打幾次 provider（備援鏈長度，含自己）；ai_logs 記這個值。
/// 鏈由主模型決定，跟 fallback.ts 共用 model_fallback_chain.ts（ADR #55）。
export function streamingProviderMaxAttempts(model: string): number {
  return providerMaxAttempts(model);
}

const PRE_STREAM_FALLBACK_CODES = new Set([
  "NETWORK_ERROR",
  "RATE_LIMITED",
  "SERVER_ERROR",
  "EMPTY_STREAM",
]);
// 只有 client 一個字都還沒收到時才允許的串流中降級：內容已 emit 後降級會重複計費敘事
const PRE_CONTENT_STREAM_FALLBACK_CODES = new Set([
  "STREAM_OVERLOADED",
]);

function buildCachedSystemPrompt(systemPrompt: string) {
  return [
    {
      type: "text",
      text: systemPrompt,
      cache_control: { type: "ephemeral" },
    },
  ];
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function preStreamFetchError(
  error: unknown,
  signal: AbortSignal,
  timeoutMs: number,
): AiStreamingServiceError {
  if (signal.aborted || isAbortError(error)) {
    return new AiStreamingServiceError(
      "Claude streaming request timed out.",
      "TIMEOUT",
      true,
      { timeoutMs },
    );
  }
  return new AiStreamingServiceError(
    "AI streaming service could not be reached.",
    "NETWORK_ERROR",
    true,
  );
}

function httpResponseError(response: Response): AiStreamingServiceError {
  if (response.status === 429) {
    return new AiStreamingServiceError(
      "AI rate limited the request. Please try again shortly.",
      "RATE_LIMITED",
      true,
      { status: response.status },
    );
  }
  if (response.status >= 500) {
    return new AiStreamingServiceError(
      "AI service is temporarily unavailable.",
      "SERVER_ERROR",
      true,
      { status: response.status },
    );
  }
  return new AiStreamingServiceError(
    "AI streaming request was rejected.",
    "API_ERROR",
    false,
    { status: response.status },
  );
}

function nextFallbackModel(
  originalModel: string,
  currentModel: string,
  error: AiStreamingServiceError,
  eligibleCodes: ReadonlySet<string> = PRE_STREAM_FALLBACK_CODES,
): string | undefined {
  if (!eligibleCodes.has(error.code)) return undefined;
  return nextModelInChain(originalModel, currentModel);
}

/// 交給 ModelCallBudget 記進這次呼叫的 ai_logs 列。
function attemptFailureOf(
  error: AiStreamingServiceError,
): ProviderAttemptFailure {
  return {
    failureCode: error.code,
    refusalCategory: error.metadata.refusalCategory,
  };
}

async function* prependFirstChunk(
  first: IteratorResult<string>,
  rest: AsyncGenerator<string>,
): AsyncGenerator<string> {
  try {
    if (first.done) return;
    yield first.value;
    yield* rest;
  } finally {
    // 呼叫端在第一段就停時，yield* 還沒接手：把停止傳給後面（取消上游、清計時器）。
    // 後面已經結束時這一步什麼都不做。
    await rest.return(undefined);
  }
}

function streamProviderFailure(errorType: unknown): AiStreamingServiceError {
  if (errorType === "overloaded_error") {
    return new AiStreamingServiceError(
      "AI streaming service is temporarily overloaded.",
      "STREAM_OVERLOADED",
      true,
    );
  }
  return new AiStreamingServiceError(
    "AI streaming service reported an error.",
    "STREAM_PROVIDER_ERROR",
    false,
  );
}

function terminalStopFailure(
  stopReason: unknown,
  stopDetails: unknown,
): AiStreamingServiceError | undefined {
  switch (stopReason) {
    case "max_tokens":
      return new AiStreamingServiceError(
        "AI streaming output reached its token limit.",
        "STREAM_MAX_TOKENS",
        true,
      );
    case "model_context_window_exceeded":
      return new AiStreamingServiceError(
        "AI streaming request exceeded the model context window.",
        "STREAM_CONTEXT_WINDOW_EXCEEDED",
        false,
      );
    case "refusal": {
      const refusalCategory = readRefusalCategory(stopDetails);
      return new AiStreamingServiceError(
        "AI declined to generate this response.",
        "STREAM_MODEL_REFUSAL",
        false,
        refusalCategory === undefined ? {} : { refusalCategory },
      );
    }
    default:
      return undefined;
  }
}

function extractStreamEvent(dataLines: string[]): {
  done: boolean;
  text?: string;
  usage?: Partial<ClaudeStreamTokenUsage>;
  failure?: AiStreamingServiceError;
} {
  const data = dataLines.join("\n").trim();
  if (!data || data === "[DONE]") {
    return { done: data === "[DONE]" };
  }

  let parsed: {
    type?: string;
    delta?: {
      type?: string;
      text?: string;
      stop_reason?: unknown;
      stop_details?: unknown;
    };
    error?: { type?: unknown; message?: unknown };
    message?: {
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_creation_input_tokens?: number;
        cache_read_input_tokens?: number;
      };
    };
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new AiStreamingServiceError(
      "AI streaming response could not be parsed.",
      "STREAM_PARSE_ERROR",
      false,
    );
  }

  if (
    parsed.type === "content_block_delta" &&
    parsed.delta?.type === "text_delta" &&
    typeof parsed.delta.text === "string"
  ) {
    return { done: false, text: parsed.delta.text };
  }

  if (parsed.type === "error") {
    return {
      done: false,
      failure: streamProviderFailure(parsed.error?.type),
    };
  }

  const rawUsage = parsed.type === "message_start"
    ? parsed.message?.usage
    : parsed.type === "message_delta"
    ? parsed.usage
    : undefined;
  let usage: Partial<ClaudeStreamTokenUsage> | undefined;
  if (rawUsage) {
    usage = {};
    if (Number.isFinite(rawUsage.input_tokens)) {
      usage.inputTokens = Math.max(0, rawUsage.input_tokens ?? 0);
    }
    if (Number.isFinite(rawUsage.output_tokens)) {
      usage.outputTokens = Math.max(0, rawUsage.output_tokens ?? 0);
    }
    if (Number.isFinite(rawUsage.cache_creation_input_tokens)) {
      usage.cacheCreationTokens = Math.max(
        0,
        rawUsage.cache_creation_input_tokens ?? 0,
      );
    }
    if (Number.isFinite(rawUsage.cache_read_input_tokens)) {
      usage.cacheReadTokens = Math.max(
        0,
        rawUsage.cache_read_input_tokens ?? 0,
      );
    }
  }

  // 拒答的 stop_details 跟 stop_reason 一起在 message_delta 的 delta 裡。
  const failure = parsed.type === "message_delta"
    ? terminalStopFailure(parsed.delta?.stop_reason, parsed.delta?.stop_details)
    : undefined;
  if (usage || failure) return { done: false, usage, failure };

  return { done: false };
}

export async function* parseAnthropicSse(
  readable: ReadableStream<Uint8Array>,
  usage: ClaudeStreamTokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
  },
  onUsage?: (usage: ProviderUsage) => void,
): AsyncGenerator<string> {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];

  async function* dispatch(): AsyncGenerator<string> {
    if (dataLines.length === 0) {
      return;
    }
    const event = extractStreamEvent(dataLines);
    dataLines = [];
    if (event.done) {
      return;
    }
    if (event.usage) {
      Object.assign(usage, event.usage);
      onUsage?.(event.usage);
    }
    if (event.failure) throw event.failure;
    if (event.text !== undefined) {
      yield event.text;
    }
  }

  function normalizeLine(line: string): string {
    return line.endsWith("\r") ? line.slice(0, -1) : line;
  }

  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });

      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = normalizeLine(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);

        if (line === "") {
          for await (const text of dispatch()) {
            yield text;
          }
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }

        newlineIndex = buffer.indexOf("\n");
      }

      if (done) {
        break;
      }
    }

    if (buffer.length > 0) {
      const line = normalizeLine(buffer);
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    for await (const text of dispatch()) {
      yield text;
    }
    finished = true;
  } finally {
    // 呼叫端提早停（v3 寫卡：App 斷線或扣費失敗）或中途出錯：取消上游串流，
    // 不讓模型繼續寫到上限。正常讀完不動。
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function* cleanupOnStreamEnd(
  source: AsyncGenerator<string>,
  cleanup: (success: boolean, failure?: AiStreamingServiceError) => void,
  timeoutMs: number,
): AsyncGenerator<string> {
  let success = false;
  let failure: AiStreamingServiceError | undefined;
  try {
    for await (const text of source) {
      yield text;
    }
    success = true;
  } catch (error) {
    if (error instanceof AiStreamingServiceError) {
      failure = error;
    } else if (isAbortError(error)) {
      failure = new AiStreamingServiceError(
        "Claude streaming request timed out.",
        "TIMEOUT",
        true,
        { timeoutMs },
      );
    } else {
      failure = new AiStreamingServiceError(
        "AI streaming connection was interrupted.",
        "STREAM_CONNECTION_ERROR",
        true,
      );
    }
    throw failure;
  } finally {
    cleanup(success, failure);
  }
}

export async function callClaudeStreaming(
  request: ClaudeStreamingRequest,
  apiKey: string,
  options: Partial<ClaudeStreamingOptions> = {},
): Promise<StreamingClaudeResult> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const originalModel = request.model;
  let currentModel: string | undefined = originalModel;
  const deadline = Math.min(
    Date.now() + opts.timeout,
    opts.absoluteDeadlineAtMs ?? Infinity,
    opts.budget?.deadlineAtMs ?? Infinity,
  );

  while (currentModel) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new AiStreamingServiceError(
        "Claude streaming request timed out.",
        "TIMEOUT",
        true,
        { timeoutMs: opts.timeout },
      );
    }
    const providerAttempt = opts.budget?.begin(
      currentModel,
      opts.purpose ?? "primary",
      currentModel === originalModel ? "primary" : "fallback",
    );
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), remainingMs);
    // A thinking choice made for the primary model is not portable across the
    // fallback chain; every model gets its own default (Sonnet 5 disabled,
    // 5.5 adaptive＋effort low with max_tokens headroom, 4.6／Haiku native) so
    // hidden thinking never eats the endpoint's fixed visible-output budget.
    // The same holds for a caller-chosen effort and its thinking headroom:
    // they apply to the primary model only (and only Sonnet 5.5 reads them).
    const isPrimary = currentModel === originalModel;
    const modelParams = modelRequestParams(currentModel, {
      thinking: isPrimary ? request.thinking : undefined,
      ...(isPrimary && request.effort !== undefined
        ? { effort: request.effort }
        : {}),
    });

    let response: Response;
    try {
      response = await opts.fetchImpl("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "prompt-caching-2024-07-31",
        },
        body: JSON.stringify({
          model: currentModel,
          max_tokens: isPrimary && request.thinkingHeadroomTokens !== undefined
            ? maxTokensFor(
              currentModel,
              request.max_tokens,
              request.thinkingHeadroomTokens,
            )
            : maxTokensFor(currentModel, request.max_tokens),
          system: buildCachedSystemPrompt(request.system),
          messages: request.messages,
          stream: true,
          ...modelParams,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeoutId);
      const mapped = preStreamFetchError(
        error,
        controller.signal,
        opts.timeout,
      );
      providerAttempt?.finish("failed", attemptFailureOf(mapped));
      const nextModel: string | undefined = opts.allowModelFallback === false
        ? undefined
        : nextFallbackModel(originalModel, currentModel, mapped);
      if (nextModel) {
        currentModel = nextModel;
        continue;
      }
      throw mapped;
    }

    let preStreamError: AiStreamingServiceError | undefined;
    if (controller.signal.aborted || Date.now() >= deadline) {
      preStreamError = preStreamFetchError(
        new DOMException("aborted", "AbortError"),
        controller.signal,
        opts.timeout,
      );
    } else if (!response.ok) {
      preStreamError = httpResponseError(response);
    } else if (response.status !== 200) {
      preStreamError = httpResponseError(response);
    } else if (!response.body) {
      preStreamError = new AiStreamingServiceError(
        "Claude streaming response did not include a body.",
        "EMPTY_STREAM",
        true,
      );
    }

    if (preStreamError) {
      if (providerAttempt && !response.ok) {
        providerAttempt.observe(
          readProviderUsage(await response.json().catch(() => null)),
        );
      } else if (response.body) {
        await response.body.cancel().catch(() => undefined);
      }
      clearTimeout(timeoutId);
      providerAttempt?.finish("failed", attemptFailureOf(preStreamError));
      const nextModel: string | undefined = opts.allowModelFallback === false
        ? undefined
        : nextFallbackModel(originalModel, currentModel, preStreamError);
      if (nextModel) {
        currentModel = nextModel;
        continue;
      }
      throw preStreamError;
    }

    const usage: ClaudeStreamTokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    };
    const textStream = cleanupOnStreamEnd(
      parseAnthropicSse(response.body!, usage, providerAttempt?.observe),
      (success, failure) => {
        clearTimeout(timeoutId);
        providerAttempt?.finish(
          success ? "success" : "failed",
          failure && attemptFailureOf(failure),
        );
      },
      opts.timeout,
    );

    // peek 第一個 text chunk：在任何內容外流前，過載仍可安全換模型重跑
    let firstChunk: IteratorResult<string>;
    try {
      firstChunk = await textStream.next();
    } catch (error) {
      if (error instanceof AiStreamingServiceError) {
        const nextModel: string | undefined = opts.allowModelFallback === false
          ? undefined
          : nextFallbackModel(
            originalModel,
            currentModel,
            error,
            PRE_CONTENT_STREAM_FALLBACK_CODES,
          );
        if (nextModel) {
          await response.body!.cancel().catch(() => undefined);
          currentModel = nextModel;
          continue;
        }
      }
      throw error;
    }

    return {
      model: currentModel,
      textStream: prependFirstChunk(firstChunk, textStream),
      usage,
    };
  }

  throw new AiStreamingServiceError(
    "AI streaming service is temporarily unavailable.",
    "ALL_MODELS_FAILED",
    true,
  );
}
