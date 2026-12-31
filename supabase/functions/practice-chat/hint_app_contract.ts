// 提示：App 收不收得下這一份回應。
//
// App 的解析（`practice_chat_api_service.dart` 的 `_parseHintResult`／`_parseHintReply`、
// `practice_hint.dart` 的 `PracticeHintDecision`）只要有一格不合就整份丟掉（`malformed_hint`
// 等），使用者什麼都看不到。伺服器在決定扣點之前用這裡的同一套條件先看一次：App 一定拒收的，
// 而且這次會扣聊天額度的，不落帳、不扣點（`handler.ts` 的 `unreadableChargeResponse`：現寫落帳前、
// 領走預先寫好的結算前）。選哪一發、預先寫存什麼都不看這裡。
//
// 這裡是 App 那一段解析的逐條對照，只讀傳進來的物件、不改它、不丟例外。兩邊有沒有走樣由
// `test/fixtures/practice_hint_app_contract.json` 守：這裡印出樣本與預期
// （`hint_app_contract_test.ts`），Flutter 測試拿同一份樣本跑 App 真正的解析程式
// （`practice_hint_app_contract_test.dart`）。App 的解析改了條件，這裡要跟著改。

/**
 * App（Dart `String.trim()`）當成空白的碼點＝JS `String.prototype.trim()` 的 25 個再加
 * U+0085。兩邊的集合都是實測的（Dart 3.13 掃 U+0000–U+10FFFF；Deno 同樣掃一次），測試守著
 * 這一份等於兩個集合的聯集。伺服器原本的 `trim()` 不認 U+0085，所以模型只回 U+0085 的那一格
 * 伺服器當成有字、App 當成空的。
 */
export const APP_BLANK_CODE_POINTS: readonly number[] = [
  0x0009,
  0x000A,
  0x000B,
  0x000C,
  0x000D,
  0x0020,
  0x0085,
  0x00A0,
  0x1680,
  0x2000,
  0x2001,
  0x2002,
  0x2003,
  0x2004,
  0x2005,
  0x2006,
  0x2007,
  0x2008,
  0x2009,
  0x200A,
  0x2028,
  0x2029,
  0x202F,
  0x205F,
  0x3000,
  0xFEFF,
];
const BLANK_CLASS = `[${
  APP_BLANK_CODE_POINTS.map((point) =>
    `\\u${point.toString(16).padStart(4, "0")}`
  ).join("")
}]`;
const LEADING_BLANK_RE = new RegExp(`^${BLANK_CLASS}+`, "u");
const TRAILING_BLANK_RE = new RegExp(`${BLANK_CLASS}+$`, "u");

/** Dart `String.trim()` 清完的樣子。 */
export function appTrim(value: string): string {
  return value.replace(LEADING_BLANK_RE, "").replace(TRAILING_BLANK_RE, "");
}

/** App 讀起來是不是空的（Dart `value.trim().isEmpty`）。 */
export function isBlankForApp(value: string): boolean {
  return appTrim(value) === "";
}

/** App 拒收時丟的那個代碼（`PracticeGenerationFailedException.message`）。 */
export type AppHintRejection =
  | "practice_hint_fallback_rejected"
  | "practice_hint_quality_schema_mismatch"
  | "malformed_hint"
  | "malformed_hint_decision";

/** App 認的提示版本（`kPracticeHintQualitySchemaVersion`）；跟 `hint_prefetch.ts` 的同一個字。 */
export const APP_HINT_QUALITY_SCHEMA_VERSION = "semantic-quality-v2";

type Json = Record<string, unknown>;

/** Dart 的 `is Map`：JSON 物件（陣列與 null 不是）。 */
const isMap = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** App 的 `_asNullableString`：不是字串或清完是空的＝null。 */
function nullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = appTrim(value);
  return trimmed === "" ? null : trimmed;
}

const hasText = (value: unknown): boolean =>
  typeof value === "string" && !isBlankForApp(value);

const DECISION_FIELDS = [
  "phase",
  "targetVariable",
  "move",
  "rationale",
  "inviteRoute",
] as const;

/** `_parseHintReply`（`requireCompleteDecision: true`）。 */
function replyRejection(reply: unknown): AppHintRejection | null {
  if (!isMap(reply)) return "malformed_hint";
  if (
    (reply.type !== "warm_up" && reply.type !== "steady") ||
    !hasText(reply.label) || !hasText(reply.text)
  ) return "malformed_hint";
  // `PracticeHintDecision.fromJson` 回 null（不是物件、五格全空）或 `isComplete` 不成立。
  const decision = reply.decision;
  if (
    !isMap(decision) || !DECISION_FIELDS.every((key) => hasText(decision[key]))
  ) return "malformed_hint_decision";
  return null;
}

/**
 * 內容那一半（`_parseHintResult` 從 `replies` 開始）：可貼句的張數、講評、每一張卡。
 * 回 null＝App 收得下；否則是 App 會丟的代碼。檢查順序跟 App 一樣。
 */
export function hintContentRejectedByApp(
  payload: unknown,
): AppHintRejection | null {
  try {
    if (!isMap(payload)) return "malformed_hint";
    const replies = payload.replies;
    const hasReason = nullableString(payload.noPasteableReason) !== null;
    // 有說明＝本輪沒有可貼句，可貼句必須是空的；沒有說明時一張或兩張。
    const repliesAreValid = Array.isArray(replies) &&
      (hasReason
        ? replies.length === 0
        : replies.length === 1 || replies.length === 2);
    if (!repliesAreValid || !hasText(payload.coaching)) return "malformed_hint";
    for (const reply of replies as unknown[]) {
      const rejection = replyRejection(reply);
      if (rejection !== null) return rejection;
    }
    return null;
  } catch {
    // 讀不懂的東西 App 也讀不懂。
    return "malformed_hint";
  }
}

/**
 * 整份回應（`_parseHintResult` 從頭）：先看是不是模型寫的、版本對不對，再看內容。
 * 回 null＝App 收得下。
 */
export function hintRejectedByApp(payload: unknown): AppHintRejection | null {
  try {
    if (!isMap(payload)) return "practice_hint_fallback_rejected";
    const source = payload.generationSource;
    const fromModel = payload.fallbackUsed === false &&
      typeof source === "string" && appTrim(source).toLowerCase() === "model";
    if (!fromModel) return "practice_hint_fallback_rejected";
    if (
      nullableString(payload.qualitySchemaVersion) !==
        APP_HINT_QUALITY_SCHEMA_VERSION
    ) return "practice_hint_quality_schema_mismatch";
  } catch {
    return "practice_hint_fallback_rejected";
  }
  return hintContentRejectedByApp(payload);
}
