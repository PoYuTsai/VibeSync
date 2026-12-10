// practice-chat generation telemetry privacy boundary.
//
// This module deliberately returns a fixed scalar-only shape. Do not add
// transcript, prompt, model response, partner/profile text, or raw errors here.
// promptChars is an aggregate count only; failureClass is a stable bucket.
// failureCodes are machine codes only: each entry is the first token of an
// error message, hard-limited to [a-z0-9_:.-] after lowercasing, so user or
// model text can never leak through this field.

export type PracticeGenerationMode = "hint" | "debrief";
export type TelemetryPracticeMode = "standard" | "beginner" | "game";

export const PRACTICE_GENERATION_FAILURE_CLASSES = [
  "timeout",
  "visible_text_guard",
  "invalid_json",
  "schema_invalid",
  "semantic_rejected",
  "provider_error",
  "unknown",
] as const;

export type PracticeGenerationFailureClass =
  typeof PRACTICE_GENERATION_FAILURE_CLASSES[number];

export interface PracticeGenerationTelemetryInput {
  mode: PracticeGenerationMode;
  practiceMode: TelemetryPracticeMode;
  attempt?: number | null;
  attemptDurationMs?: number | null;
  failureClass?: PracticeGenerationFailureClass | null;
  fallbackUsed?: boolean;
  failoverUsed?: boolean;
  /**
   * 兩發都被 gate 打回後靠 salvage 搶救出來的結果。status 仍記 success（使用者
   * 確實拿到輸出），但必須跟「一次過」分得開：salvage 率長期偏高＝守門誤殺仍
   * 嚴重，該回頭修 gate 而不是靠搶救掩蓋（2026-08-05）。
   */
  salvageUsed?: boolean;
  semanticProviderCalls?: number | null;
  totalDurationMs?: number | null;
  promptChars: number;
}

export interface PracticeGenerationTelemetry {
  mode: PracticeGenerationMode | "unknown";
  practiceMode: TelemetryPracticeMode | "unknown";
  attempt: number | null;
  attemptDurationMs: number | null;
  failureClass: PracticeGenerationFailureClass | null;
  fallbackUsed: boolean;
  failoverUsed: boolean;
  salvageUsed: boolean;
  semanticProviderCalls: number | null;
  totalDurationMs: number | null;
  promptChars: number;
}

export interface PracticeAiLogRow {
  user_id: string;
  model: string;
  request_type: string;
  input_tokens: 0;
  output_tokens: 0;
  latency_ms: number;
  status: "success" | "failed";
  error_code: PracticeGenerationFailureClass | null;
  fallback_used: boolean;
  retry_count: number;
  request_body: PracticeGenerationTelemetry & {
    attemptDurationsMs: number[];
    failureClasses: PracticeGenerationFailureClass[];
    failureCodes: string[];
    /** 管線世代標記；single_shot_v2 起帶，舊 row 沒有此鍵。 */
    pipeline?: string;
  };
  // 失敗列且帶被打回候選時才有值（診斷 gate TP/FP 用，2026-07-23 起）；
  // 其餘一律 null。
  response_body:
    | { rejectedCandidates: PracticeRejectedCandidate[] }
    | null;
  // 失敗列才有值，且只由 sanitizePracticeFailureCode 白名單機器碼與
  // failureClass 分類詞組成——絕不含使用者逐字稿或模型輸出。
  error_message: string | null;
}

export type PracticeRejectedCandidate =
  | { model: string; code: string; raw: string }
  | PracticeRejectedCandidateWithoutRaw;

/**
 * 這一發的 prompt 放了她的生活圈貼文（PR-9b 私訊引用）時，被打回的候選不存原文：
 * 原文可能抄了貼文，存進來貼文就跟著使用者的生成紀錄一起留下（#168 主審第 1 輪
 * P2）。只留模型、代碼與原文長度（runSingleShot 已截過的長度）；`rawOmitted` 寫明
 * 為什麼沒有原文。
 */
export interface PracticeRejectedCandidateWithoutRaw {
  model: string;
  code: string;
  rawLength: number;
  rawOmitted: "quoted_moment";
}

const FAILURE_CLASS_SET = new Set<string>(
  PRACTICE_GENERATION_FAILURE_CLASSES,
);

function normalizeMode(value: unknown): PracticeGenerationMode | "unknown" {
  return value === "hint" || value === "debrief" ? value : "unknown";
}

function normalizePracticeMode(
  value: unknown,
): TelemetryPracticeMode | "unknown" {
  return value === "standard" || value === "beginner" || value === "game"
    ? value
    : "unknown";
}

function normalizeOptionalCount(value: unknown, minimum = 0): number | null {
  if (
    typeof value !== "number" || !Number.isFinite(value) || value < minimum
  ) {
    return null;
  }
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

function normalizeFailureClass(
  value: unknown,
): PracticeGenerationFailureClass | null {
  if (value == null) return null;
  return typeof value === "string" && FAILURE_CLASS_SET.has(value)
    ? value as PracticeGenerationFailureClass
    : "unknown";
}

/**
 * Build the only allowed generation telemetry payload.
 *
 * Every property is picked explicitly instead of spreading input. This is a
 * runtime privacy guard as well as a TypeScript contract: accidental extra
 * properties such as transcript/response/raw error are discarded.
 */
export function buildPracticeGenerationTelemetry(
  input: PracticeGenerationTelemetryInput,
): PracticeGenerationTelemetry {
  const raw = input as unknown as Record<string, unknown>;
  return {
    mode: normalizeMode(raw.mode),
    practiceMode: normalizePracticeMode(raw.practiceMode),
    attempt: normalizeOptionalCount(raw.attempt, 1),
    attemptDurationMs: normalizeOptionalCount(raw.attemptDurationMs),
    failureClass: normalizeFailureClass(raw.failureClass),
    fallbackUsed: raw.fallbackUsed === true,
    failoverUsed: raw.failoverUsed === true,
    salvageUsed: raw.salvageUsed === true,
    semanticProviderCalls: normalizeOptionalCount(raw.semanticProviderCalls),
    totalDurationMs: normalizeOptionalCount(raw.totalDurationMs),
    promptChars: normalizeOptionalCount(raw.promptChars) ?? 0,
  };
}

/** Count prompt size without retaining or returning any prompt content. */
export function countPromptChars(
  messages: ReadonlyArray<{ readonly content: string }>,
): number {
  let total = 0;
  for (const message of messages) {
    total = Math.min(
      total + message.content.length,
      Number.MAX_SAFE_INTEGER,
    );
  }
  return total;
}

function normalizeCountList(values: readonly unknown[]): number[] {
  return values
    .map((value) => normalizeOptionalCount(value))
    .filter((value): value is number => value !== null)
    .slice(0, 3);
}

function normalizeFailureList(
  values: readonly unknown[],
): PracticeGenerationFailureClass[] {
  return values
    .map(normalizeFailureClass)
    .filter((value): value is PracticeGenerationFailureClass => value !== null)
    .slice(0, 3);
}

const FAILURE_CODE_MAX_LENGTH = 120;

// 已知的機器碼前綴：claude.ts / deepseek.ts / hint.ts / debrief_card.ts /
// practice_persona.ts / validate.ts 的實際 throw 前綴，加上
// classifyPracticeGenerationFailure 的分類詞彙（schema_/timeout/provider_/
// visible_）與 hint_fact_ledger.ts 的 unsupported_detail 家族，供未來
// 直接以子碼（不掛 hint_/debrief_ 字首）拋出時仍收得到。charset 白名單只防
// 夾帶用戶/模型文字，前綴白名單才是「這是設計過的機器碼」的正面判準——
// 呼叫點以外新冒出的自訂碼一律落 null 丟棄，不落盤。
const KNOWN_PRACTICE_FAILURE_CODE_PREFIXES = [
  "claude_",
  "deepseek_",
  "hint_",
  "debrief_",
  "invalid_",
  "practice_",
  "unsupported_",
  "schema_",
  "timeout_",
  "provider_",
  "visible_",
  "semantic_",
] as const;

function hasKnownPracticeFailureCodePrefix(token: string): boolean {
  if (token === "timeout") return true;
  return KNOWN_PRACTICE_FAILURE_CODE_PREFIXES.some((prefix) =>
    token.startsWith(prefix)
  );
}

/**
 * Reduce a raw generation error to a queryable machine code without ever
 * echoing user or model text: keep only the first whitespace-delimited token
 * of the message, truncated, and drop it entirely unless the token passes the
 * [a-z0-9_:.-] whitelist after lowercasing AND starts with a known machine-code
 * prefix. The charset whitelist alone only blocked stray user/model text that
 * happened to look like one token; the prefix whitelist is the actual
 * allowlist of designed codes.
 */
export function sanitizePracticeFailureCode(error: unknown): string | null {
  const message = error instanceof Error
    ? error.message
    : typeof error === "string"
    ? error
    : "";
  const token = (message.trim().split(/\s+/u)[0] ?? "")
    .slice(0, FAILURE_CODE_MAX_LENGTH)
    .toLowerCase();
  if (!token || !/^[a-z0-9_:.-]+$/.test(token)) return null;
  if (!hasKnownPracticeFailureCodePrefix(token)) return null;
  return token;
}

function normalizeFailureCodeList(values: readonly unknown[]): string[] {
  return values
    .map(sanitizePracticeFailureCode)
    .filter((value): value is string => value !== null)
    .slice(0, 3);
}

const ERROR_MESSAGE_MAX_LENGTH = 300;

/**
 * Failed rows only: build ai_logs.error_message from the already-sanitized
 * machine codes (charset + known-prefix whitelist), falling back to the
 * coarse failure class so the column is never empty on a failed row. No raw
 * error text ever flows through here, so transcripts/model output cannot leak.
 */
function buildPracticeErrorMessage(
  failureCodes: readonly string[],
  fallbackClass: PracticeGenerationFailureClass,
): string {
  const joined = failureCodes.join("; ");
  return (joined || fallbackClass).slice(0, ERROR_MESSAGE_MAX_LENGTH);
}

/**
 * Build one durable ai_logs outcome row. DeepSeek usage is not exposed by the
 * current caller, so token fields stay explicit zero rather than fake estimates.
 */
export function buildPracticeAiLogRow(input: {
  userId: string;
  model: string;
  telemetry: PracticeGenerationTelemetryInput;
  attemptDurationsMs: readonly unknown[];
  failureClasses: readonly unknown[];
  failureCodes?: readonly unknown[];
  /** 管線世代標記（如 "single_shot_v2"），供 ai_logs 新舊對比查詢。 */
  pipeline?: string;
  /**
   * 被 gate 打回的候選（真機 gh6 觀測缺口，2026-07-23）：failed row 落進
   * response_body 供 TP/FP 判定；transport 失敗沒有 raw 不落。error_message
   * 消毒鏈不經過這裡，不受影響。
   */
  rejectedCandidates?: readonly {
    model?: unknown;
    code?: unknown;
    raw?: unknown;
  }[];
  /**
   * 這一發的 prompt 放了引用的貼文時傳 "quoted_moment"：候選照樣記，但不存原文，
   * 只留長度（見 PracticeRejectedCandidateWithoutRaw）。沒傳時跟原本一樣。
   */
  rejectedRawOmitted?: "quoted_moment";
}): PracticeAiLogRow {
  const telemetry = buildPracticeGenerationTelemetry(input.telemetry);
  const attempt = telemetry.attempt ?? 1;
  const failed = telemetry.fallbackUsed || telemetry.failureClass !== null;
  const failureCodes = normalizeFailureCodeList(input.failureCodes ?? []);
  const errorCode = failed ? telemetry.failureClass ?? "unknown" : null;
  return {
    user_id: input.userId,
    model: input.model,
    request_type: `practice_${telemetry.mode}_${telemetry.practiceMode}`,
    input_tokens: 0,
    output_tokens: 0,
    latency_ms: telemetry.totalDurationMs ?? 0,
    status: failed ? "failed" : "success",
    error_code: errorCode,
    fallback_used: telemetry.fallbackUsed,
    retry_count: Math.max(0, attempt - 1),
    request_body: {
      ...telemetry,
      attemptDurationsMs: normalizeCountList(input.attemptDurationsMs),
      failureClasses: normalizeFailureList(input.failureClasses),
      failureCodes,
      ...(typeof input.pipeline === "string" && input.pipeline.length > 0
        ? { pipeline: input.pipeline.slice(0, 40) }
        : {}),
    },
    response_body: failed
      ? normalizeRejectedCandidates(
        input.rejectedCandidates ?? [],
        input.rejectedRawOmitted,
      )
      : null,
    error_message: errorCode === null
      ? null
      : buildPracticeErrorMessage(failureCodes, errorCode),
  };
}

const REJECTED_CANDIDATE_MAX_COUNT = 4;
const REJECTED_CANDIDATE_RAW_MAX_LENGTH = 2000;

/**
 * 只留帶 raw 的 gate 打回（transport 失敗沒有候選原文），截斷防巨列。
 * `rawOmitted` 有值時挑法、上限都一樣，只是原文換成長度（#168 主審第 1 輪 P2）。
 */
function normalizeRejectedCandidates(
  values: readonly { model?: unknown; code?: unknown; raw?: unknown }[],
  rawOmitted?: "quoted_moment",
): { rejectedCandidates: PracticeRejectedCandidate[] } | null {
  const candidates: PracticeRejectedCandidate[] = [];
  for (const value of values) {
    if (typeof value?.raw !== "string" || value.raw.length === 0) continue;
    const model = typeof value.model === "string"
      ? value.model.slice(0, 60)
      : "";
    const code = typeof value.code === "string" ? value.code.slice(0, 160) : "";
    candidates.push(
      rawOmitted === "quoted_moment"
        ? { model, code, rawLength: value.raw.length, rawOmitted }
        : {
          model,
          code,
          raw: value.raw.slice(0, REJECTED_CANDIDATE_RAW_MAX_LENGTH),
        },
    );
    if (candidates.length >= REJECTED_CANDIDATE_MAX_COUNT) break;
  }
  return candidates.length > 0 ? { rejectedCandidates: candidates } : null;
}

/** Convert raw generation errors into queryable classes without echoing text. */
export function classifyPracticeGenerationFailure(
  error: unknown,
): PracticeGenerationFailureClass {
  const message = error instanceof Error
    ? error.message.toLowerCase()
    : typeof error === "string"
    ? error.toLowerCase()
    : "";

  if (
    message.includes("timeout") || message.includes("timed out") ||
    message.includes("aborterror") || message.includes("deadline_exceeded")
  ) {
    return "timeout";
  }

  if (
    message.includes("_l4_unsafe") ||
    message.includes("_internal_label_leak") ||
    message.includes("_temperature_leak") ||
    message.includes("_canned_visible_text") ||
    message.includes("bossy_pasteable_reply")
  ) {
    return "visible_text_guard";
  }

  // 供應商回了 HTTP 200、內容卻是空的（provider_json_body.ts）：這次什麼都沒送，算傳輸類，503 叫他
  // 等一下再試（#175 主審第 3 輪第 1 件，規格修訂四十九）。丟出來的是 SyntaxError，還沒攤平時要排在
  // 下面的型別判斷之前，才不會算 invalid_json；攤平成一般 Error 之後本來就會落到最後的 provider_error。
  // 完整相等，跟下面兩個供應商代碼一樣：合成的 `hint_invalid_claude_empty_body` 這類代碼照各自的規則分。
  if (message === "claude_empty_body" || message === "deepseek_empty_body") {
    return "provider_error";
  }

  if (
    error instanceof SyntaxError || message.includes("unexpected token") ||
    message.includes("invalid json") || message.includes("json_parse") ||
    message.includes("unterminated string") ||
    message.includes("semantic_adjudication_invalid_json") ||
    // 供應商回了不是 JSON 的內容（#175 主審第 2 輪 P1 改成固定代碼）；單發管線攤平成訊息字串
    // 之後也要照舊分成 invalid_json，不落到下面的 provider_error。完整相等：合成的
    // `hint_invalid_claude_invalid_json` 這類代碼不算（#175 主審第 3 輪第 1 件）。
    message === "claude_invalid_json" ||
    message === "deepseek_invalid_json"
  ) {
    return "invalid_json";
  }

  if (
    message.includes("semantic_fact_verification_rejected") ||
    message.includes("semantic_hint_active_reply_question") ||
    message.includes("semantic_adjudication_rejected") ||
    message.includes("semantic_adjudication_fact_rejection")
  ) {
    return "semantic_rejected";
  }

  if (
    /^(?:hint|debrief)_(?:missing|invalid|not_object|extra_keys|game_breakdown_missing)/
      .test(message) ||
    message.includes("_must_be_string") ||
    message.includes("quality_invalid") ||
    message.includes("debrief_hint_") ||
    message.includes("schema_invalid") ||
    message.includes("semantic_adjudication_")
  ) {
    return "schema_invalid";
  }

  if (
    message.includes("deepseek_") || message.includes("claude_") ||
    message.includes("network") ||
    message.includes("fetch failed") || message.includes("connection") ||
    message.includes("socket") || message.includes("econn")
  ) {
    return "provider_error";
  }

  return "unknown";
}

/**
 * 503 要不要引導使用者「再按一次」。
 *
 * 2026-08-06 W3：舊文案一律講「可以再按一次」，但兩種失敗的正確反應相反——
 * 傳輸類（沒送到／模型沒回）重按確實會好；內容類（模型有輸出但被守門擋掉且
 * salvage 也救不起來）重按多半得到同一個結果，引導重試等於騙使用者多等一輪。
 *
 * 這是**分類**不是保底卡：我們寧可誠實說這次產不出來，也不端假的教練建議。
 */
export type PracticeGenerationRetryAdvice = "transport" | "content";

function isContentFailureClass(
  failureClass: PracticeGenerationFailureClass | null | undefined,
): boolean {
  switch (failureClass) {
    case "visible_text_guard":
    case "invalid_json":
    case "schema_invalid":
    case "semantic_rejected":
      return true;
    default:
      // timeout／provider_error／unknown／null 一律算傳輸類。
      return false;
  }
}

/**
 * 取**所有**發數的分類，而不是最後一發。
 *
 * 只看最後一發會出現這種錯：第一發 provider timeout、第二發模型有輸出但被守門
 * 擋掉，結果告訴使用者「重試無效」——但其實連線就是不穩，重試真的會好。誤判要
 * 錯在「不勸退」那一邊：只有每一發都是內容類，才敢說重按沒用。
 */
export function practiceGenerationRetryAdvice(
  failureClasses: readonly (PracticeGenerationFailureClass | null)[],
): PracticeGenerationRetryAdvice {
  if (failureClasses.length === 0) return "transport";
  return failureClasses.every(isContentFailureClass) ? "content" : "transport";
}
