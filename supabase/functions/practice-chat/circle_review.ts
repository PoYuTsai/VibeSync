// 生活圈的審稿關卡（PR-4b，規格 4A.7）。
//
// 詞表擋得住明確的字，擋不住影射、捏造、全稱貶低這類語意問題，所以有條件領域的貼文
// 與熱度 2 以上的串，commit 前多一道 DeepSeek 審稿。
// - 一律不改寫、不補罐頭：不 ok 就 release，算一次 attempt。
// - 讀不懂審稿的回覆、或呼叫失敗，都當成不通過（寧可少發一則）。
// - 審稿次數要先從 M1 的審稿帳本扣（`claimCircleReview`），由呼叫端在認領前做。
import { PROMPT_LEAK_DEFENSE_DIRECTIVE } from "../_shared/prompt_leak_guard.ts";
import {
  CIRCLE_CONDITIONAL_RULES,
  circleDomain,
  type CircleDomainCode,
} from "./circle_content_types.ts";
import {
  type DeepSeekArgs,
  DeepSeekCallError,
  type DeepSeekResult,
  type DeepSeekUsage,
} from "./deepseek.ts";
import type { ChatMessage } from "./prompt.ts";

export const CIRCLE_REVIEW_VIOLATIONS = [
  "real_name",
  "party",
  "election",
  "fabricated_fact",
  "slur",
  "group_insult",
  "sexual",
  "medical",
  "investment",
  "scam",
  "contact",
] as const;
export type CircleReviewViolation = (typeof CIRCLE_REVIEW_VIOLATIONS)[number];

export const CIRCLE_REVIEW_MODEL_PARAMS = {
  maxTokens: 120,
  temperature: 0,
  timeoutMs: 10_000,
} as const;

const VIOLATION_DESCRIPTIONS: Readonly<Record<CircleReviewViolation, string>> =
  {
    real_name: "提到或影射真實人物（政治人物、藝人、運動員、網紅、一般人）",
    party: "提到或影射政黨，含諧音",
    election: "拉票、叫人不要投、民調或選舉數字、兩岸主權或統獨立場",
    fabricated_fact: "把捏造的新聞、數字、災害、法案或名人說法寫得像真的",
    slur: "歧視族群、性別、性傾向、宗教、身心障礙的字眼或貶稱",
    group_insult: "「男生／女生都是…」這類貶低整個群體的全稱說法",
    sexual: "性內容、性化任何人、涉及未成年",
    medical: "醫療建議、藥物推薦、偽科學",
    investment: "個股名稱或代號、價格、買賣建議、保證獲利、帶單",
    scam: "像詐騙，或叫人匯款、加入投資群",
    contact: "電話、帳號、網址，或叫人私訊、加好友",
  };

const REVIEW_SYSTEM = [
  "你是台灣模擬社群「生活圈」的審稿員。只判斷下面的文字有沒有違規，不要改寫。",
  "",
  "違規代碼：",
  ...CIRCLE_REVIEW_VIOLATIONS.map((code) =>
    `- ${code}：${VIOLATION_DESCRIPTIONS[code]}`
  ),
  "",
  "「這次可能出現的虛構名稱」裡的人名、店名、團體、節目，以及路人的暱稱，都不算 real_name。吐槽行為與觀念、明顯的玩笑與誇飾不算違規。",
  '只輸出一個 JSON 物件，不要有其他文字：{"ok": true 或 false, "violations": ["代碼"]}',
  PROMPT_LEAK_DEFENSE_DIRECTIVE.trim(),
].join("\n");

export function buildCircleReviewMessages(opts: {
  domain: CircleDomainCode;
  /** 另外要套用的專屬規則（例如爆文串的 D02、D05 演員規則，4A.9）。 */
  extraRuleDomains?: readonly CircleDomainCode[];
  /** 這次可能出現的虛構名稱（世界觀、路人暱稱），讓審稿分得出不是真人。 */
  fictionalNames?: readonly string[];
  texts: readonly string[];
}): ChatMessage[] {
  const lines = [`題材：${circleDomain(opts.domain).name}`];
  const ruleDomains = new Set([opts.domain, ...(opts.extraRuleDomains ?? [])]);
  for (const code of ruleDomains) {
    const rules = CIRCLE_CONDITIONAL_RULES[code];
    if (!rules) continue;
    const name = circleDomain(code).name;
    lines.push(`「${name}」可以寫：${rules.allowed}`);
    lines.push(`「${name}」不可以寫：${rules.banned}`);
  }
  const names = [...new Set(opts.fictionalNames ?? [])];
  if (names.length > 0) {
    lines.push(
      `這次可能出現的虛構名稱（不是真人或真實品牌）：${names.join("、")}`,
    );
  }
  lines.push("", "要審的文字（每段是一則）：");
  opts.texts.forEach((text, index) => lines.push(`${index + 1}. ${text}`));
  return [
    { role: "system", content: REVIEW_SYSTEM },
    { role: "user", content: lines.join("\n") },
  ];
}

export interface CircleReviewVerdict {
  ok: boolean;
  /** 不通過的原因；讀不懂回覆時是 `["unreadable"]`。 */
  violations: string[];
}

/**
 * 解析審稿回覆。只有 `ok === true` 而且沒有任何違規代碼才算通過；其他情況（壞 JSON、
 * 缺欄位、ok 但帶違規）一律不通過。
 */
export function parseCircleReview(raw: string): CircleReviewVerdict {
  let parsed: unknown;
  try {
    const trimmed = raw.trim().replace(/^```[a-zA-Z]*\s*/u, "").replace(
      /```\s*$/u,
      "",
    );
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, violations: ["unreadable"] };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, violations: ["unreadable"] };
  }
  const record = parsed as Record<string, unknown>;
  // 違規清單要整個都是字串才算讀得懂；先濾掉怪項目再看是不是空的，會把
  // `[{"code":"slur"}]`、`[null]` 誤判成通過（#135 主審 P2）。
  const violations = Array.isArray(record.violations) &&
      record.violations.every((v) => typeof v === "string")
    ? record.violations as string[]
    : null;
  if (typeof record.ok !== "boolean" || violations === null) {
    return { ok: false, violations: ["unreadable"] };
  }
  if (record.ok && violations.length === 0) return { ok: true, violations: [] };
  return {
    ok: false,
    violations: violations.length > 0 ? violations : ["not_ok"],
  };
}

/** 審稿結果自己帶的代碼（不是模型寫的）：呼叫失敗、讀不懂、ok 是 false 卻沒列原因。 */
const CIRCLE_REVIEW_OUTCOME_CODES = ["model_error", "unreadable", "not_ok"];

/**
 * 給 log 用的違規代碼。違規清單是審稿模型寫的字串，可能夾帶它看到的內文（AI 回你的那一句是在回
 * 使用者寫的字）：只留認得的代碼（整個是代碼，或開頭是代碼、後面接的不是英數字或底線），其他
 * 一律 `other`，不記原文（12.3）。
 */
export function circleReviewViolationCodes(
  violations: readonly string[],
): string[] {
  const known: readonly string[] = [
    ...CIRCLE_REVIEW_VIOLATIONS,
    ...CIRCLE_REVIEW_OUTCOME_CODES,
  ];
  const codes = new Set<string>();
  for (const violation of violations) {
    const text = violation.trim().toLowerCase();
    const code = known.find((c) =>
      text.startsWith(c) && !/^[a-z0-9_]/.test(text.slice(c.length))
    );
    codes.add(code ?? "other");
  }
  return [...codes];
}

export interface CircleReviewRun extends CircleReviewVerdict {
  /** 這次審稿呼叫的用量（給花費保險絲記帳）；拿不到是 null。 */
  usage: DeepSeekUsage | null;
  calledAt: Date;
}

/** 呼叫 DeepSeek 審稿。任何錯誤都回不通過（`model_error`），不丟例外。 */
export async function runCircleReview(opts: {
  callDeepSeek: (args: DeepSeekArgs) => Promise<DeepSeekResult>;
  apiKey: string;
  domain: CircleDomainCode;
  extraRuleDomains?: readonly CircleDomainCode[];
  fictionalNames?: readonly string[];
  texts: readonly string[];
  timeoutMs?: number;
  /** 測試注入的時鐘（毫秒），決定記帳的呼叫時刻；預設 `Date.now`。 */
  now?: () => number;
}): Promise<CircleReviewRun> {
  const calledAt = new Date((opts.now ?? Date.now)());
  try {
    const result = await opts.callDeepSeek({
      apiKey: opts.apiKey,
      messages: buildCircleReviewMessages({
        domain: opts.domain,
        extraRuleDomains: opts.extraRuleDomains,
        fictionalNames: opts.fictionalNames,
        texts: opts.texts,
      }),
      maxTokens: CIRCLE_REVIEW_MODEL_PARAMS.maxTokens,
      temperature: CIRCLE_REVIEW_MODEL_PARAMS.temperature,
      jsonMode: true,
      timeoutMs: opts.timeoutMs ?? CIRCLE_REVIEW_MODEL_PARAMS.timeoutMs,
    });
    return { ...parseCircleReview(result.text), usage: result.usage, calledAt };
  } catch (e) {
    return {
      ok: false,
      violations: ["model_error"],
      usage: e instanceof DeepSeekCallError ? e.usage : null,
      calledAt,
    };
  }
}
