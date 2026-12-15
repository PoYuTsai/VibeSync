// 生活圈模型輸出的解析與守門（PR-4b，規格 6.2「驗證」、6.3「驗證」）。
//
// 失敗一律不落盤：貼文不合格就整則 release；留言不合格就丟掉那一則，丟超過一半
// 由生成流程整串 release。詞表在 `circle_validate.ts`，這裡只負責把守門串起來。
import { containsPromptLeak } from "../_shared/prompt_leak_guard.ts";
import { toTraditionalChinese } from "../_shared/traditional_chinese.ts";
import { circleFormat, type CircleFormatCode } from "./circle_content_types.ts";
import {
  CIRCLE_COMMENT_BODY_DB_MAX_CHARS,
  CIRCLE_POST_BODY_DB_MAX_CHARS,
} from "./circle_db_contract.ts";
import { CIRCLE_PROMPT_SENTINELS } from "./circle_prompt.ts";
import {
  type CircleBannedHit,
  type CircleHerBannedCategory,
  findCircleBannedTerms,
  findHerPublicReplyBannedTerms,
} from "./circle_validate.ts";
import {
  hasL4UnsafeVisibleText,
  hasVisibleInternalLabelLeak,
} from "./visible_text_guard.ts";

/** 長度容差（規格 6.2：±10%，理由同 moments 三層長度）。 */
export const CIRCLE_LENGTH_TOLERANCE = 0.1;
/** 留言長度（規格 6.3）。 */
export const CIRCLE_COMMENT_MIN_CHARS = 2;
export const CIRCLE_COMMENT_MAX_CHARS = 60;

/**
 * 內部識別碼出現在可見文字裡就是外洩：名冊 id，以及留言串 prompt 裡的骨架代號 `c3`
 * （模型看得到，最可能被照抄）。領域與形式代碼不在 prompt 裡，不擋，免得誤殺
 * 「D12棟」「F15戰機」這種正常文字。都不分大小寫（#135 主審 P3）。
 */
const ROSTER_ID_PATTERN = /pb_\d{3}|city_[a-z0-9_]+/iu;
const SKELETON_REF_PATTERN = /(?<![a-z0-9])c\d{1,3}(?![a-z0-9])/giu;
/**
 * 骨架代號後面接這些字，是正常的位置描述（捷運出口、棟別、教室…），不算外洩：
 * 「在 C3 出口等你」「住在Ｃ１２棟」（#135、#137 主審 P3）。
 *
 * 單一個「樓」字不算位置：「C3 樓主」「回覆 C3 樓的留言」「C3 樓上說的」都是在講
 * 留言（#137 主審第 2 輪 P3）。「大樓」照收。
 */
const LOCATION_SUFFIX =
  /^\s*(?:號?出口|出入口|入口|棟|館|區|室|廳|教室|月台|登機門|停車場|車位|座位|攤位|櫃位|櫃台|大樓|樓梯|樓層)/u;
/**
 * 代號前面是回覆的語境時，後面接什麼都當成在指留言（「回覆 C3 出口那位」）。看代號前面
 * 6 個字；回覆與代號之間可以夾空白或冒號（NFKC 已把全形冒號轉成半形）。簡體的「回复」在
 * 守門之前已經轉成繁體，不必另外列。
 */
const REPLY_CONTEXT = /(?:回覆|回復|回應)[\s:]*$|@\s*$/u;
const REPLY_CONTEXT_WINDOW = 6;

/** 可見文字裡有沒有內部識別碼（比對正規化後的副本，存的仍是原文）。 */
function hasInternalId(text: string): boolean {
  const probe = internalIdProbe(text);
  if (ROSTER_ID_PATTERN.test(probe)) return true;
  for (const match of probe.matchAll(SKELETON_REF_PATTERN)) {
    const start = match.index ?? 0;
    const before = probe.slice(
      Math.max(0, start - REPLY_CONTEXT_WINDOW),
      start,
    );
    const after = probe.slice(start + match[0].length);
    if (REPLY_CONTEXT.test(before) || !LOCATION_SUFFIX.test(after)) return true;
  }
  return false;
}

/** 比對內部代號前先正規化：全形轉半形、拿掉零寬字元（#135 主審 P3）。 */
function internalIdProbe(text: string): string {
  return text.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF]/gu, "");
}

function stripCodeFence(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  const withoutOpen = trimmed.replace(/^```[a-zA-Z]*\s*/u, "");
  const closeAt = withoutOpen.lastIndexOf("```");
  return (closeAt >= 0 ? withoutOpen.slice(0, closeAt) : withoutOpen).trim();
}

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(stripCodeFence(raw));
    return parsed !== null && typeof parsed === "object" &&
        !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

/**
 * 可見文字守門沒過的原因（留言回覆規格第 4 節：AI 回覆的 log 記這個代碼）。只有代碼與
 * 詞表類別，不帶文字（12.3）。
 */
export type CircleVisibleTextReject =
  | "internal_id"
  | "internal_label"
  | "l4_unsafe"
  | "prompt_leak"
  | "banned";

/** 貼文守門丟的錯誤碼，跟改成回傳原因之前一樣。 */
const VISIBLE_TEXT_ERRORS: Readonly<Record<CircleVisibleTextReject, string>> = {
  internal_id: "circle_internal_id",
  internal_label: "circle_internal_label_leak",
  l4_unsafe: "circle_unsafe_visible_text",
  prompt_leak: "circle_prompt_leak",
  banned: "circle_banned_term",
};

/** 沒過的原因；`categories` 是命中的詞表類別，不是詞表的原因就是空的。 */
export interface CircleTextRejection<Code extends string> {
  reject: Code;
  categories: readonly CircleHerBannedCategory[];
}

/** 命中的詞表類別：去重、照字母排，不記詞本身（12.3）。 */
function hitCategories(
  hits: readonly CircleBannedHit[],
): CircleHerBannedCategory[] {
  return [...new Set(hits.map((hit) => hit.category))].sort();
}

/** 可見文字的共用守門，順序固定；過了回 null。 */
function visibleTextReject(
  body: string,
): CircleTextRejection<CircleVisibleTextReject> | null {
  if (hasInternalId(body)) return { reject: "internal_id", categories: [] };
  if (hasVisibleInternalLabelLeak(body)) {
    return { reject: "internal_label", categories: [] };
  }
  if (hasL4UnsafeVisibleText(body)) {
    return { reject: "l4_unsafe", categories: [] };
  }
  if (containsPromptLeak(body, CIRCLE_PROMPT_SENTINELS)) {
    return { reject: "prompt_leak", categories: [] };
  }
  const hits = findCircleBannedTerms(body);
  if (hits.length > 0) {
    return { reject: "banned", categories: hitCategories(hits) };
  }
  return null;
}

/** 可見文字的共用守門；不過就丟錯誤碼。 */
function guardVisibleText(body: string): void {
  const rejected = visibleTextReject(body);
  if (rejected) throw new Error(VISIBLE_TEXT_ERRORS[rejected.reject]);
}

/**
 * 這種形式可接受的字數範圍：下限的 90% 到上限的 110%（整數運算，避開浮點誤差），
 * 不超過 DB 上限。
 */
export function circlePostLengthRange(
  format: CircleFormatCode,
): readonly [number, number] {
  const spec = circleFormat(format);
  const percent = Math.round(CIRCLE_LENGTH_TOLERANCE * 100);
  return [
    Math.ceil((spec.minChars * (100 - percent)) / 100),
    Math.min(
      Math.floor((spec.maxChars * (100 + percent)) / 100),
      CIRCLE_POST_BODY_DB_MAX_CHARS,
    ),
  ];
}

/**
 * 驗證路人貼文草稿 `{"text": "…"}`。通過回最後要存的內文（已繁體化、已 trim）；
 * 任何一條不過就丟錯誤碼，呼叫端 release。
 */
export function validateCirclePostDraft(opts: {
  raw: string;
  format: CircleFormatCode;
}): string {
  const draft = parseObject(opts.raw);
  if (!draft) throw new Error("circle_invalid_json");
  if (typeof draft.text !== "string" || draft.text.trim() === "") {
    throw new Error("circle_missing_text");
  }
  // 繁體化是 1:1 字元對映，不改字數；先轉才讓守門看到最後要存的文字。
  const body = toTraditionalChinese(draft.text).trim();
  const [min, max] = circlePostLengthRange(opts.format);
  const length = [...body].length;
  if (length < min || length > max) {
    throw new Error("circle_length_out_of_range");
  }
  guardVisibleText(body);
  return body;
}

/** 留言文字沒過的原因：不是字串、字數不對、可見文字守門（含守門本身出錯）、她的公開回覆詞表。 */
export type CircleCommentTextReject =
  | "text_type"
  | "text_length"
  | CircleVisibleTextReject
  | "guard_error"
  | "her_banned";

export type CircleCommentTextCheck =
  | { ok: true; body: string }
  | ({ ok: false } & CircleTextRejection<CircleCommentTextReject>);

/**
 * 檢查一則留言的文字，沒過的話帶原因（留言回覆規格第 4 節）。順序跟改成回傳原因之前的
 * `validateCircleCommentText` 一樣：型別、字數、可見文字守門，她本人的回覆最後再過
 * 「她的公開回覆」詞表（親密稱呼、導私訊等，規格 3.2）。
 */
export function checkCircleCommentText(
  text: unknown,
  opts: { her?: boolean } = {},
): CircleCommentTextCheck {
  if (typeof text !== "string") {
    return { ok: false, reject: "text_type", categories: [] };
  }
  const body = toTraditionalChinese(text).trim();
  const length = [...body].length;
  if (
    length < CIRCLE_COMMENT_MIN_CHARS ||
    length >
      Math.min(CIRCLE_COMMENT_MAX_CHARS, CIRCLE_COMMENT_BODY_DB_MAX_CHARS)
  ) {
    return { ok: false, reject: "text_length", categories: [] };
  }
  let rejected: CircleTextRejection<CircleVisibleTextReject> | null;
  try {
    rejected = visibleTextReject(body);
  } catch {
    // 守門本身出錯時當成沒過、丟掉這一則，跟改成回傳原因之前一樣（那時這一段包在 try/catch 裡）。
    // 守門都是純字串判斷，目前沒有會走到這裡的輸入。
    return { ok: false, reject: "guard_error", categories: [] };
  }
  if (rejected) return { ok: false, ...rejected };
  if (opts.her) {
    const hits = findHerPublicReplyBannedTerms(body);
    if (hits.length > 0) {
      return {
        ok: false,
        reject: "her_banned",
        categories: hitCategories(hits),
      };
    }
  }
  return { ok: true, body };
}

/**
 * 驗證一則留言的文字；不合格回 null（呼叫端丟掉那一則）。要知道原因用
 * `checkCircleCommentText`，兩者的過與不過一樣。
 */
export function validateCircleCommentText(
  text: unknown,
  opts: { her?: boolean } = {},
): string | null {
  const check = checkCircleCommentText(text, opts);
  return check.ok ? check.body : null;
}

/**
 * 解析留言串草稿 `{"comments": [{"ref": "c1", "text": "…"}]}`，回 ref → 合格內文。
 * 不在骨架裡的 ref、重複的 ref、不合格的文字都略過。整份讀不懂回 null。
 */
export function parseCircleThreadDraft(
  raw: string,
  refs: readonly string[],
  /** 她本人寫的那幾則（多過她的公開回覆詞表）。 */
  herRefs: ReadonlySet<string> = new Set(),
): Map<string, string> | null {
  const draft = parseObject(raw);
  if (!draft || !Array.isArray(draft.comments)) return null;
  const allowed = new Set(refs);
  const bodies = new Map<string, string>();
  const seen = new Set<string>();
  for (const item of draft.comments) {
    if (item === null || typeof item !== "object") continue;
    const ref = (item as Record<string, unknown>).ref;
    if (typeof ref !== "string" || !allowed.has(ref) || seen.has(ref)) continue;
    seen.add(ref);
    const body = validateCircleCommentText(
      (item as Record<string, unknown>).text,
      { her: herRefs.has(ref) },
    );
    if (body !== null) bodies.set(ref, body);
  }
  return bodies;
}
