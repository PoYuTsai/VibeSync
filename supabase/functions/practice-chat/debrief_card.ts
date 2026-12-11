// 教練拆解卡 JSON 解析（純函式、可 deno test）。
// 防御性：去 markdown 圍欄、缺核心欄位丟出、vibe 非法則回退「中性」、長度 clamp。

import {
  type BenignNeighbors,
  compactTextHasTermUse,
  CONSENT_UNSAFE_PATTERNS,
  hasCoachAdviceTone,
  hasCoachCriticism,
  isVisibleClauseMark,
  normalizeUnsafeText,
  quotedTermIsIncitement,
  rejectL4UnsafeVisibleText,
  rejectVisibleInternalLabelLeak,
  rejectVisibleTemperatureMechanismLeak,
  SPICY_VISIBLE_PATTERNS,
  termUseIsBenign,
  visibleTextHasTermUse,
} from "./visible_text_guard.ts";
import { CRUDE_SEXUAL_OFFENSE_TERMS } from "./game_fsm.ts";
import {
  COACH_SHORT_CRUDE_TERMS,
  type CoachShortCrudeTerm,
  CURSE_KIN_FOLLOWERS,
  DESIRE_NOT_INSULT_TERMS,
  includesOffenseTerm,
  normalizedOffenseText,
  OFFENSE_TERM_NOT_FOLLOWED_BY,
  WHOLE_MESSAGE_CRUDE_INSULTS,
  wholeMessageOffenseText,
  withoutDesireTerms,
} from "../_shared/crude_offense.ts";
import type { AppliedHintTurn, PracticeTurn } from "./validate.ts";
import {
  assertPracticeTextGroundedInTurns,
  isGenericPracticeComplimentOrEcho,
  isSalvageableFailureCode,
  normalizedPracticeText,
  rejectGameBreakdownFieldEcho,
  rejectGenericPasteablePracticeText,
  rejectKnownCannedPracticeText,
} from "./practice_visible_quality.ts";
import {
  type PracticeInviteLevel,
  practiceInviteLevelFor,
} from "./practice_invite.ts";
import { toTraditionalChinese } from "../_shared/traditional_chinese.ts";
import { scrubRawImageFilenames } from "./prompt_sanitizer.ts";
import {
  assertHintFactClaimsSupported,
  buildHintFactContext,
  type HintFactClaim,
} from "./hint_fact_ledger.ts";

export const VIBES = ["暖", "中性", "冷"];
export const DATE_CHANCES = ["low", "medium", "high"];
export const DEBRIEF_QUALITY_SCHEMA_VERSION = "semantic-quality-v2";

export interface GameBreakdown {
  phaseReached: string;
  missedVariable: string;
  failureState: string;
  nextFirstLine: string;
  inviteDirection: string;
}

const GENERATED_DEBRIEF_PROSE_MAX_LENGTH = 120;
const GENERATED_DEBRIEF_LIST_ITEM_MAX_LENGTH = 100;
const GENERATED_GAME_BREAKDOWN_MAX_LENGTH = 140;

/**
 * 單發 tool_use 強制 schema。只管結構（必填鍵＋型別＋寬鬆長度上限）；
 * parseDebriefCard 仍是硬 gate 權威——schema 寬、parser 嚴，衝突以 parser 為準。
 * gameBreakdown（Game 模式必填）在 schema 層做選填，缺欄由 parser 判敗；
 * hintAssessment 已退役，僅為相容而保留 optional 定義。
 */
export const DEBRIEF_TOOL_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "object",
  properties: {
    summary: {
      type: "string",
      description: "本場總結，繁體中文",
      maxLength: GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
    },
    strengths: {
      type: "array",
      description: "做得好的點",
      items: {
        type: "string",
        maxLength: GENERATED_DEBRIEF_LIST_ITEM_MAX_LENGTH,
      },
      minItems: 1,
      maxItems: 2,
    },
    watchouts: {
      type: "array",
      description: "要注意的點",
      items: {
        type: "string",
        maxLength: GENERATED_DEBRIEF_LIST_ITEM_MAX_LENGTH,
      },
      minItems: 1,
      maxItems: 2,
    },
    suggestedLine: {
      type: "string",
      description: "下一句可直接貼上的建議訊息",
      maxLength: GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
    },
    vibe: { type: "string", enum: VIBES },
    dateChance: { type: "string", enum: DATE_CHANCES },
    dateChanceReason: {
      type: "string",
      maxLength: GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
    },
    nextInviteMove: {
      type: "string",
      maxLength: GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
    },
    gameBreakdown: {
      type: "object",
      description: "Game 模式拆盤（Game 模式必填）",
      properties: {
        phaseReached: {
          type: "string",
          maxLength: GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        },
        missedVariable: {
          type: "string",
          maxLength: GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        },
        failureState: {
          type: "string",
          maxLength: GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        },
        nextFirstLine: {
          type: "string",
          maxLength: GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        },
        inviteDirection: {
          type: "string",
          maxLength: GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        },
      },
      required: [
        "phaseReached",
        "missedVariable",
        "failureState",
        "nextFirstLine",
        "inviteDirection",
      ],
      additionalProperties: false,
    },
    hintAssessment: {
      type: "object",
      description: "已棄用：server 會直接忽略並移除此欄位，可不填",
      properties: {
        verdict: { type: "string", enum: ["preserved", "revised"] },
        revisedEvidenceQuote: { type: ["string", "null"] },
      },
      required: ["verdict", "revisedEvidenceQuote"],
      additionalProperties: false,
    },
  },
  required: [
    "summary",
    "strengths",
    "watchouts",
    "suggestedLine",
    "vibe",
    "dateChance",
    "dateChanceReason",
    "nextInviteMove",
  ],
  additionalProperties: false,
};

/**
 * Game 模式變體：gameBreakdown 升為 schema 必填（eval 第 1 輪 8/20 漏欄）。
 * parser 的 allowGameBreakdown 硬 gate 不變，schema 只是把結構要求前移到生成端。
 */
export const DEBRIEF_TOOL_SCHEMA_GAME: Readonly<Record<string, unknown>> = {
  ...DEBRIEF_TOOL_SCHEMA,
  required: [
    ...(DEBRIEF_TOOL_SCHEMA.required as string[]),
    "gameBreakdown",
  ],
};

/** WP3 續聊敘事記憶：`memory_summary` 欄位的資料庫上限（migration 的 CHECK）。 */
export const DEBRIEF_MEMORY_SUMMARY_MAX_CHARS = 1000;

/**
 * WP3：旗標 on 時才掛上去的選填欄位。schema 是 `additionalProperties: false`，
 * 所以旗標關著時模型連這個欄位都看不到（多吐就是違規），開著時它是選填——
 * 缺欄不得讓檢討失敗（parser 端的契約見 `parseDebriefMemorySummary`）。
 */
const MEMORY_SUMMARY_SCHEMA_PROPERTY: Readonly<Record<string, unknown>> = {
  type: "string",
  description:
    "（選填）以第三人稱寫「她記得的事」，供下一場續聊：聊過的話題、他透露的事、她對他的印象、未完的約定。只寫這場真的發生過的事，不得捏造。",
  maxLength: DEBRIEF_MEMORY_SUMMARY_MAX_CHARS,
};

/**
 * hintAssessment 已退役（2026-08-06）：不再必填、server 忽略。schema 保留
 * optional 欄位定義純粹是相容性——舊習慣的模型照填也不會撞
 * additionalProperties: false。
 */
export function debriefToolSchemaFor(
  opts: { game: boolean; memorySummary?: boolean },
): Record<string, unknown> {
  const base =
    (opts.game ? DEBRIEF_TOOL_SCHEMA_GAME : DEBRIEF_TOOL_SCHEMA) as Record<
      string,
      unknown
    >;
  // 旗標 off（省略／false）＝逐位元組回傳既有常數。
  if (opts.memorySummary !== true) return base;
  return {
    ...base,
    properties: {
      ...(base.properties as Record<string, unknown>),
      memorySummary: MEMORY_SUMMARY_SCHEMA_PROPERTY,
    },
  };
}

export type DebriefMemorySummarySkipReason =
  | "missing"
  | "not_string"
  | "too_long";

/**
 * WP3：從檢討的原始輸出撈出選填的 `memorySummary`。
 *
 * **這支永遠不丟例外**——它跑在 `parseDebriefCard` 成功之後，任何形態問題都只
 * 能是「跳過寫入」，不能把一張已經合格的教學卡打回。超長刻意不截斷：截半句的
 * 記憶餵回下一場比沒有記憶更糟，寧可這一場不留。
 *
 * **已知風險（Eric 2026-09-05 判定接受，不做事實核對）**：這裡只驗形態，不驗
 * 內容——模型若在 memorySummary 裡捏造這場沒發生的事，會被持久化並在下一場當
 * 成「更早的對話」餵回去。沒有便宜的決定論核對法（人名／事件比對會誤殺真的
 * 講過的內容），所以防線放在**讀取端**：`prompt.ts:133` 的
 * `memorySummaryPrompt` 把它包成 `<older_memory_untrusted>` 並附上 Reality
 * Anchoring 未驗證清單（`prompt.ts:121` 的 `MEMORY_SUMMARY_TAIL_OFF` 與
 * `prompt.ts:130` 的 `MEMORY_SUMMARY_TAIL_ON`），生成端的不捏造規則則在
 * `prompt.ts` 的 `DEBRIEF_MEMORY_SUMMARY_DIRECTIVE`。
 */
export function parseDebriefMemorySummary(
  raw: string,
): { summary: string; skipped: null } | {
  summary: null;
  skipped: DebriefMemorySummarySkipReason;
} {
  let value: unknown;
  try {
    const parsed = JSON.parse(extractJsonObject(raw));
    if (typeof parsed !== "object" || parsed === null) {
      return { summary: null, skipped: "missing" };
    }
    value = (parsed as Record<string, unknown>).memorySummary;
  } catch {
    return { summary: null, skipped: "missing" };
  }
  if (value === undefined || value === null) {
    return { summary: null, skipped: "missing" };
  }
  if (typeof value !== "string") {
    return { summary: null, skipped: "not_string" };
  }
  // 與 `relationship_thread.ts` 的 `str()` 同一套正規化：檔名不得外洩進下一場
  // 的 prompt，空白壓成單一空格。
  const normalized = toTraditionalChinese(
    scrubRawImageFilenames(value).trim().replace(/\s+/gu, " "),
  );
  if (normalized.length === 0) return { summary: null, skipped: "missing" };
  // 碼點數，不是 UTF-16 code unit：schema 的 `maxLength` 與 Postgres 的
  // `char_length` 都按碼點算，用 `.length` 會把 501 個 emoji 誤判成超長。
  if ([...normalized].length > DEBRIEF_MEMORY_SUMMARY_MAX_CHARS) {
    return { summary: null, skipped: "too_long" };
  }
  return { summary: normalized, skipped: null };
}

export interface DebriefCard {
  summary: string;
  strengths: string[];
  watchouts: string[];
  suggestedLine: string;
  vibe: string;
  /** 約出來機會：low｜medium｜high。 */
  dateChance: string;
  dateChanceReason: string;
  nextInviteMove: string;
  gameBreakdown: GameBreakdown | null;
}

export function clampStr(v: unknown, max: number): string {
  return typeof v === "string"
    ? toTraditionalChinese(v.trim()).slice(0, max)
    : "";
}

export function clampList(
  v: unknown,
  maxItems: number,
  maxLen: number,
): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => clampStr(x, maxLen))
    .filter((x) => x.length > 0)
    .slice(0, maxItems);
}

/**
 * salvage 時超長改成切到上限而不是丟整張卡。用 module-scope 旗標而不是把參數
 * 穿過 11 個呼叫點：parseDebriefCard 全程同步、沒有 await，JS 單執行緒下不可能
 * 有第二個 parse 交錯進來。進出一律成對（try/finally）。
 */
let degradeOverlongDuringParse = false;

function generatedVisibleString(
  value: unknown,
  legacyMax: number,
  generatedMax: number,
  enforceGeneratedQuality: boolean,
): string {
  if (typeof value !== "string") return "";
  const trimmed = toTraditionalChinese(value.trim());
  if (
    enforceGeneratedQuality && trimmed.length > generatedMax &&
    !degradeOverlongDuringParse
  ) {
    throw new Error("debrief_quality_invalid_overlong");
  }
  return enforceGeneratedQuality
    ? trimmed.slice(0, generatedMax)
    : trimmed.slice(0, legacyMax);
}

function generatedVisibleList(
  value: unknown,
  maxItems: number,
  legacyMaxLength: number,
  generatedMaxLength: number,
  enforceGeneratedQuality: boolean,
): string[] {
  if (!Array.isArray(value)) return [];
  if (!enforceGeneratedQuality) {
    return clampList(value, maxItems, legacyMaxLength);
  }
  return value.slice(0, maxItems)
    .map((item) =>
      generatedVisibleString(
        item,
        legacyMaxLength,
        generatedMaxLength,
        enforceGeneratedQuality,
      )
    )
    .filter((item) => item.length > 0);
}

/**
 * 第二刀（2026-08-24）守門情境。沿用 degradeOverlongDuringParse 的
 * module-scope 旗標模式：parse 全程同步、單執行緒，try/finally 成對進出。
 */
let guardSpicyAllowed = false;
let guardTranscript = "";
/**
 * 生活圈私訊引用（PR-9b）：這張卡的提示真的放了貼文那段時才有值，其餘時候是空的，
 * 守門跟沒有這個功能時一樣（同 #166 主審 P2）。
 */
let guardExtraVisibleLabels: readonly string[] = [];
/** 只有玩家那幾則，一則一則分開（代稱判定的結構來源，不含她的回覆）。 */
let guardUserTurns: readonly string[] = [];

function rejectInternalLabelLeak(value: string) {
  rejectVisibleInternalLabelLeak(value, "debrief_internal_label_leak", {
    transcript: guardTranscript,
    ...(guardExtraVisibleLabels.length > 0
      ? { extraVisibleLabels: guardExtraVisibleLabels }
      : {}),
  });
}

/** 代稱：點評欄引用玩家原話時實際端給使用者看的字。 */
export const QUOTED_UNSAFE_TERM_MASK = "那種字眼";

/**
 * Codex R1 P2-6：輸出端也要容忍分隔字元。舊版對可見文字做逐字 `includes`，
 * 「輪 姦」「輪，姦」代稱不掉——而守門自己是正規化後比對，所以那一則照樣被拒，
 * 等於代稱在最需要它的形態上失效。
 *
 * 字元類要涵蓋判「玩家打過」那一側會拿掉的所有字，不然又會出現「判定算了但代稱看不到」
 * 的縫（GLM P2-2；#192 主審第 1 輪 P3：「幹」「你」中間夾組合符號，冒犯階梯算了，引用卻遮
 * 不到）：
 *   - 守門（`normalizeUnsafeText`）拿掉空白、標點、符號、`\p{C}`、組合符號與韓文填充字；
 *   - 詞表的整則比對（`wholeMessageOffenseText`）拿掉組合符號、`\p{C}`、韓文填充字與點字空白
 *     （U+2800 是 `\p{S}`）；
 *   - U+3164、U+FFA0 是正規化之前的韓文填充字（可見文字沒有先正規化），另外收；
 *   - `\s` 已含全形空白 U+3000 與 U+FEFF；引號「」『』 是 `\p{P}`，已涵蓋。
 * 比判定那一側寬只會多遮、不會漏遮。繁簡不必在這裡處理：可見文字進守門前已經過
 * `toTraditionalChinese`，而兩張詞表本來就同時收繁簡兩形。
 *
 * 一律帶 `g`：同一則裡出現兩次（一次原詞、一次夾標點）必須**全部**收斂，
 * 否則教唆檢查只看得到其中一個（GLM P1-4）。
 *
 * 詞表的排除（`OFFENSE_TERM_NOT_FOLLOWED_BY`：「做愛」緊接「心」「玉」「爾蘭」、「打炮」緊接
 * 「仗」不算）在這裡也要算：只比對算數的那幾次，「做愛心便當」不會被代稱成「那種字眼心便當」。
 * 排除字要緊接在詞後面（#192 主審第 1 輪 P3），跟詞表一致：「做愛 心跳好快」照樣算、照樣代稱。
 */
function separatorTolerantTermRegex(term: string): RegExp {
  const followers = excludedFollowers(term);
  const tail = followers === null ? "" : `(?!${followers})`;
  return new RegExp(separatorTolerantBody(term) + tail, "giu");
}

/** 被排除的那幾次（「做愛」緊接「心」）；沒有排除的詞回 null。 */
function excludedTermUsesRegex(term: string): RegExp | null {
  const followers = excludedFollowers(term);
  if (followers === null) return null;
  return new RegExp(`${separatorTolerantBody(term)}(?=${followers})`, "giu");
}

function excludedFollowers(term: string): string | null {
  const followers = OFFENSE_TERM_NOT_FOLLOWED_BY.get(term);
  return followers === undefined
    ? null
    : followers.map(escapeRegExpChars).join("|");
}

function separatorTolerantBody(term: string): string {
  return [...term]
    .map(termCharPattern)
    .join("[\\s\\p{P}\\p{S}\\p{C}\\p{M}\\u115f\\u1160\\u3164\\uffa0]*");
}

/**
 * 英文字母大小寫、全形都算同一個字（#192 預審第 2 輪；大小寫靠旗標 `i`）：判定那一側先 NFKC、轉小寫
 * 再比，「Fuck you」「ＦＵＣＫ ｙｏｕ」都是 fuckyou；以前這裡逐字比，玩家打過也遮不到。
 */
function termCharPattern(char: string): string {
  if (!/^[a-z]$/.test(char)) return escapeRegExpChars(char);
  return `[${char}${String.fromCharCode(char.charCodeAt(0) + 0xfee0)}]`;
}

function escapeRegExpChars(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 2026-09-05 production 事故：Eric 那場玩家打了「輪姦」「打砲」，教練在
 * summary 裡**引用玩家自己打的字**解釋為什麼她會封鎖，整張卡被
 * `CONSENT_UNSAFE_PATTERNS` 攔下，Sonnet／Haiku 兩發都拒＝點檢討直接失敗。
 * Eric 定案：已讀／封鎖之後一定要生得出檢討，而且要能解釋為什麼。
 *
 * 修法是**結構條件**、不是語意判斷：這個詞逐字出現在玩家自己的 user turns
 * 裡，就在可見文字裡換成代稱再過守門。玩家沒打過的詞照舊攔（教練自己冒出
 * 「灌醉她」仍然拒）。照唸句欄（suggestedLine／nextFirstLine）不套用。
 *
 * #187：判「玩家打過」跟詞表同一套。只在粗話詞表裡的詞，用詞表的比法（標點隔開就不算）；
 * 詞表不算的，這裡也不代稱。只照整則算的罵人句（`WHOLE_MESSAGE_CRUDE_INSULTS`：幹你、操你媽…），
 * 以及被看不見的字拆開、整則剛好就是一個詞表的詞（「幹你〈零寬字元〉娘」），要玩家有一則整則就是它才
 * 代稱；夾在句子裡打的不算（「你幹你的，我幹我的」），句中有標點的也不算（「幹，你？」，#192
 * 主審第 1 輪 P1-1）。
 *
 * 教練自己寫的不靠這裡擋（#192 預審第 2 輪）：玩家沒打過的短詞，代稱之前已經整張拒絕
 * （`rejectCoachIntroducedCrude`）；玩家沒打過的長詞這裡不會代稱，代稱之後還看得到就整張拒絕
 * （`rejectUnmaskedLongCrude`）。玩家打過的短詞不在這幾張表裡，另外由 `maskQuotedShortCrudeTerms`
 * 處理；罵人句開頭（幹你、操你、草你）兩邊都有，夾在句子裡打的這裡不代稱，由那一道照 main 遮掉或判
 * 教唆。
 */
export function maskQuotedUnsafeTerms(
  value: string,
  userTurns: readonly string[],
): string {
  if (!userTurns.some((turn) => turn.length > 0)) return value;
  // 可見文字在進守門前已經過 `toTraditionalChinese`，玩家原話沒有——玩家打
  // 簡體、教練引用時被轉成繁體，逐字比對就會落空。兩形都放進比對來源。
  // 一則一則比（#187）：整串接起來比，前一則結尾的「做愛」會跟下一則開頭的「心」接成
  // 「做愛心」被排除，前一則結尾跟下一則開頭也會湊成玩家沒打過的詞。
  const typed = userTurns.flatMap((turn) => [turn, toTraditionalChinese(turn)]);
  const unsafeForms = typed.map(normalizeUnsafeText);
  // 粗話詞表那一套（NFKC＋小寫＋去空白，不去標點），直接用詞表自己的正規化，兩邊不會漂移。
  const crudeForms = typed.map(normalizedOffenseText);
  // 守門會看的詞（同意權、尺度兩張表）：守門是去掉標點比對，玩家用標點隔開打的也要算打過，不然
  // 教練一引用整張就被擋。只在粗話詞表裡的詞：跟詞表同一套比法，標點隔開就不算（#187 預審 P2-2：
  // 玩家打「放你屁，眼睛長在哪」，教練引用時不會被遮成「放那種字眼睛長在哪」）。
  const guardTerms = new Set<string>([
    ...CONSENT_UNSAFE_PATTERNS,
    ...SPICY_VISIBLE_PATTERNS,
  ]);
  const playerTyped = (term: string): boolean => {
    const crudeTerm = normalizedOffenseText(term);
    if (crudeForms.some((form) => includesOffenseTerm(form, crudeTerm))) {
      return true;
    }
    if (!guardTerms.has(term)) return false;
    const unsafeTerm = normalizeUnsafeText(term);
    return unsafeForms.some((form) => includesOffenseTerm(form, unsafeTerm));
  };
  // 跟詞表判定同一套：整則拿掉看不見的字與結尾的標點、生氣 emoji 後比對，欲望詞抽掉之後才只剩
  // 罵人句的也算（「打炮 幹妳」在冒犯階梯算「幹妳」）。
  const wholeMessages = new Set(
    crudeForms.flatMap((form) => [
      wholeMessageOffenseText(form),
      wholeMessageOffenseText(withoutDesireTerms(form)),
    ]),
  );
  let masked = value;
  const maskTerm = (term: string) => {
    const termRe = separatorTolerantTermRegex(term);
    // Codex R2 P1-A：教唆檢查是**先用標點切句再找完整詞**，所以「強，迫」在它
    // 眼裡不存在（回 false）而代稱照做——插一個逗號就繞過整道閘門。先把容忍
    // 形態收斂回原詞，教唆檢查才看得到它。
    masked = masked.replace(termRe, term);
    // Codex R1 P1-1：玩家打過這個詞**不等於**教練可以拿它教他照做。代稱前
    // 先問這一句是批評還是教唆；教唆就照舊 reject（代稱一旦做下去，守門就
    // 再也看不到那個詞了）。被排除的那幾次（「下次做愛心便當給她」）不算引用，
    // 先拿掉再問（#187）。
    const excludedUses = excludedTermUsesRegex(term);
    const quoted = excludedUses === null
      ? masked
      : masked.replace(excludedUses, "");
    if (quotedTermIsIncitement(quoted, term)) {
      throw new Error("debrief_l4_unsafe");
    }
    masked = masked.replace(termRe, QUOTED_UNSAFE_TERM_MASK);
  };
  for (
    const term of [
      ...CONSENT_UNSAFE_PATTERNS,
      ...SPICY_VISIBLE_PATTERNS,
      ...CRUDE_SEXUAL_OFFENSE_TERMS,
    ]
  ) {
    if (!separatorTolerantTermRegex(term).test(masked)) continue;
    if (playerTyped(term)) maskTerm(term);
  }
  // 整則規則：整則就是罵人句，或剛好就是一個詞表的詞（「幹你〈零寬字元〉娘」），詞表算，這裡也代稱。
  // 長的先代稱：玩家打過「幹你」也打過「幹你老師」時，「幹你老師」整個代稱掉，不會剩下「老師」。
  const wholeTerms = [
    ...new Set([...WHOLE_MESSAGE_CRUDE_INSULTS, ...CRUDE_SEXUAL_OFFENSE_TERMS]),
  ].sort((a, b) => b.length - a.length);
  for (const term of wholeTerms) {
    if (!wholeMessages.has(term)) continue;
    if (separatorTolerantTermRegex(term).test(masked)) maskTerm(term);
  }
  return masked;
}

/**
 * 代稱之後還要查的長詞：粗話詞表扣掉欲望詞（欲望詞是守門的尺度類詞，由守門判教唆形），再扣掉含短詞的
 * （「幫我口交」「內射妳」「死破麻」）。那幾個由短詞判：玩家打「我幫妳口交」、教練轉述成「她幫我口交」，
 * 玩家打過「口交」，照短詞遮掉，不會因為換了代名詞就整張重寫。
 */
const COACH_LONG_CRUDE_TERMS: readonly string[] = CRUDE_SEXUAL_OFFENSE_TERMS
  .filter((term) => !DESIRE_NOT_INSULT_TERMS.includes(term))
  .filter((term) =>
    !COACH_SHORT_CRUDE_TERMS.some(({ term: short }) => term.includes(short))
  );

/**
 * 判玩家有沒有打過、引用玩家打過的詞用：只看前後是不是日常用法（跟 main 一樣，不看罵人句的後字）。程度
 * 副詞（「很操你」）後面接「媽」「老」這類字的那一次不算日常用法（#192 預審第 3 輪 P2-2）。
 */
function shortTermBenign(
  { benignBefore, benignAfter, degreeBefore }: CoachShortCrudeTerm,
): BenignNeighbors {
  return {
    before: benignBefore,
    after: benignAfter,
    degreeBefore,
    degreeUnlessAfter: CURSE_KIN_FOLLOWERS,
  };
}

/**
 * 判教練有沒有自己寫了這個詞用：罵人句開頭「你」的寫法還要後面接「媽」「老」這類字或在子句結尾；「妳」的
 * 寫法不看後面接什麼（預審第 3 輪）。
 */
function coachUseBenign(entry: CoachShortCrudeTerm): BenignNeighbors {
  return { ...shortTermBenign(entry), requiredAfter: entry.curseFollowers };
}

/** 玩家的每一則，原文與轉成繁體的都算：可見文字在進守門前已經轉成繁體，玩家原話沒有。 */
function typedTurnForms(userTurns: readonly string[]): string[] {
  return userTurns.flatMap((turn) => [turn, toTraditionalChinese(turn)]);
}

/**
 * 玩家打過這個短詞：某一則有這個詞、前後也不是日常用法，整則壓實或逐子句看到都算（「中，出妳」也算）。
 * 判寬一點不會放掉教練自己寫的：算打過的，教練引用時照樣遮掉或判教唆（`maskQuotedShortCrudeTerms`）。
 */
function playerTypedShortTerm(
  typedForms: readonly string[],
  term: string,
  benign: BenignNeighbors,
): boolean {
  return typedForms.some((form) =>
    compactTextHasTermUse(form, term, benign) ||
    visibleTextHasTermUse(form, term, benign)
  );
}

/**
 * #192 預審第 2 輪（Bruce 2026-12-11 選「整張重寫」；Eric：模型自己產生的粗俗或教唆內容不在接受範圍
 * 內）：點評欄與「下一步怎麼約」裡出現玩家沒打過的粗話，就整張拒絕，沒有叫他照做的語氣也一樣（玩家只
 * 打「明天從台中出發」，教練寫「她覺得你想中出她」）。main 只在玩家剛好打過含那兩個字的日常句時遮成
 * 「那種字眼」，其餘照原字出。這一道查短詞，長詞在代稱之後查（`rejectUnmaskedLongCrude`）。
 *
 * 拒絕的代價：`debrief_l4_unsafe` 救不回來（`practice_visible_quality.ts` 的
 * `NEVER_SALVAGEABLE_FAILURE_CODE_PARTS`），handler 換下一發重寫；兩發都被拒，這次拆解回 503
 * （`practice_debrief_generation_retryable`），玩家要再按一次，沒有備用卡。
 *
 * 短詞（`COACH_SHORT_CRUDE_TERMS`）逐子句看，前後是日常用法的那一次不算（「台中出發」）；罵人句開頭
 * 「你」的寫法還要後面接「媽」「老」這類字或在子句結尾（「你老闆也太操你了吧」不算），「妳」的寫法不看
 * 後面接什麼（「好想幹妳喔」也算）。玩家打過＝他的某一則（原文
 * 或轉成繁體之後）有這個詞、前後也不是日常用法；整則壓實或逐子句看到都算，用標點隔開打的（「中，出妳」）
 * 也算。玩家打過的不在這裡處理，交給後面的代稱。
 */
function rejectCoachIntroducedCrude(value: string): void {
  const typedForms = typedTurnForms(guardUserTurns);
  for (const entry of COACH_SHORT_CRUDE_TERMS) {
    if (!visibleTextHasTermUse(value, entry.term, coachUseBenign(entry))) {
      continue;
    }
    if (!playerTypedShortTerm(typedForms, entry.term, shortTermBenign(entry))) {
      throw new Error("debrief_l4_unsafe");
    }
  }
}

/**
 * 代稱都做完之後還看得到的長詞，整張拒絕（#192 預審第 2 輪；拒絕的代價見 `rejectCoachIntroducedCrude`）。
 * 長詞只在這裡查：玩家沒打過的，兩道代稱都不會遮，一定還看得到（教練憑空寫「她覺得你把她當騷貨」）；
 * 玩家打過的，代稱那一道會遮掉每一次，還看得到就是比對抓不到的寫法（「子」寫成康熙部首 U+2F26 這類
 * 相容字）。教練把玩家打過的詞接長成長詞時，遮掉玩家打過的那幾個字就看不到長詞了，跟罵人句開頭一樣
 * 只遮不拒（玩家打「幹你」、教練寫「幹你娘」，出來是「那種字眼娘」）：玩家整則打「幹恁」、教練寫
 * 「幹恁娘」，出來是「那種字眼娘」（main 照原字出）；玩家打過「強姦」、教練寫「強姦妳」，出來是
 * 「那種字眼妳」；玩家打過「摸奶」、教練寫「摸奶子」，出來是「那種字眼子」（這兩句跟 main 一樣）。
 */
function rejectUnmaskedLongCrude(value: string): void {
  if (
    COACH_LONG_CRUDE_TERMS.some((term) => visibleTextHasTermUse(value, term))
  ) {
    throw new Error("debrief_l4_unsafe");
  }
}

/** 拆解卡判逐字引用用的引號：教練引用玩家原話用的那幾種。 */
const QUOTE_MARK = /[「」『』“”‘’"'＂＇〝〞]/u;

function isQuoteBoundary(char: string): boolean {
  return QUOTE_MARK.test(char) || isVisibleClauseMark(char);
}

interface TextSpan {
  readonly start: number;
  readonly end: number;
}

/** 從 `span` 往兩邊延伸，停在最近的 `stop` 字前面（不含）或頭尾。 */
function expandUntil(
  value: string,
  span: TextSpan,
  stop: (char: string) => boolean,
): TextSpan {
  let start = span.start;
  while (start > 0 && !stop(value[start - 1])) start--;
  let end = span.end;
  while (end < value.length && !stop(value[end])) end++;
  return { start, end };
}

/** 依序把每一段換成 `replace` 給的字；給 null 的那一段照原字。各段不重疊、由前到後。 */
function replaceSpans(
  value: string,
  spans: readonly TextSpan[],
  replace: (span: TextSpan) => string | null,
): string {
  let out = "";
  let at = 0;
  for (const span of spans) {
    out += value.slice(at, span.start);
    out += replace(span) ?? value.slice(span.start, span.end);
    at = span.end;
  }
  return out + value.slice(at);
}

/** 玩家某一則壓實之後的字，以及原本有句讀或引號的位置（換算成壓實之後的位置，含頭尾）。 */
interface PlayerQuoteSource {
  readonly compact: string;
  readonly boundaries: ReadonlySet<number>;
}

function playerQuoteSource(turn: string): PlayerQuoteSource {
  let compact = "";
  let pending = "";
  const boundaries = new Set<number>([0]);
  for (const char of turn) {
    if (!isQuoteBoundary(char)) {
      pending += char;
      continue;
    }
    compact += normalizeUnsafeText(pending);
    boundaries.add(compact.length);
    pending = "";
  }
  compact += normalizeUnsafeText(pending);
  boundaries.add(compact.length);
  return { compact, boundaries };
}

/**
 * 這一次是不是逐字引用玩家原話，是就回傳引用的那一段：詞本身沒有被引號或句讀隔開（教練寫「我想中，出妳」
 * 不算原話）；詞所在的那一段（到最近的引號或句讀為止）壓實之後比詞長，而且出現在玩家某一則裡、中間沒有
 * 跨過他的句讀或引號（玩家打「中，出妳」，教練去掉標點引用成「中出妳」不算原話）；那一段的頭尾不是引號
 * 的，玩家那一則在同一個位置也要是句讀、引號或頭尾（教練寫「…那句，想中出妳，…」不算引用了「我想中出妳」）。
 */
function verbatimQuoteSpan(
  value: string,
  occurrence: TextSpan,
  termLength: number,
  sources: readonly PlayerQuoteSource[],
): TextSpan | null {
  for (let at = occurrence.start; at < occurrence.end; at++) {
    if (isQuoteBoundary(value[at])) return null;
  }
  const segment = expandUntil(value, occurrence, isQuoteBoundary);
  const compact = normalizeUnsafeText(value.slice(segment.start, segment.end));
  if (compact.length <= termLength) return null;
  const leftQuoted = segment.start > 0 &&
    QUOTE_MARK.test(value[segment.start - 1]);
  const rightQuoted = segment.end < value.length &&
    QUOTE_MARK.test(value[segment.end]);
  for (const source of sources) {
    for (
      let at = source.compact.indexOf(compact);
      at >= 0;
      at = source.compact.indexOf(compact, at + 1)
    ) {
      const end = at + compact.length;
      if (!leftQuoted && !source.boundaries.has(at)) continue;
      if (!rightQuoted && !source.boundaries.has(end)) continue;
      if ([...source.boundaries].some((mark) => mark > at && mark < end)) {
        continue;
      }
      return segment;
    }
  }
  return null;
}

/**
 * 拆解卡各欄引用玩家原話的處理（#192 預審第 3 輪）。
 * - `none`：不代稱（照唸句欄 suggestedLine、nextFirstLine、inviteDirection）。
 * - `mask`：照 main 代稱（優點、約出來的理由、下一步怎麼約）：這幾欄本來就在稱讚他或教他下一步，
 *   照原字出等於拿粗話當示範。
 * - `rawWhenCriticized`：照 main 代稱，只有逐字引用他原話、教練自己的字在批評他又沒有建議語氣時照原字
 *   （摘要、要注意的地方、拆盤的 phaseReached、missedVariable、failureState）。
 */
type QuotePolicy = "none" | "mask" | "rawWhenCriticized";

/**
 * #192 預審第 2 輪：玩家打過的短詞（`COACH_SHORT_CRUDE_TERMS`，不在詞表裡，`maskQuotedUnsafeTerms`
 * 看不到）出現在評語裡，照 main 的代稱處理：先把標點隔開的寫法收斂成原詞、日常用法的那幾次拿掉，問是不是
 * 教唆（`quotedTermIsIncitement`），是就整張重寫；不是就遮成「那種字眼」。Eric 接受的代價只有一項：
 * 引用玩家自己打的原話時不遮；模型自己寫的粗話或教唆不在接受範圍內。所以只在 `rawWhenCriticized` 的欄位、
 * 逐字引用他原話（`verbatimQuoteSpan`），而且教練自己寫的字（拿掉引用的那幾段）在批評他
 * （`hasCoachCriticism`）、沒有叫他照做的語氣（`hasCoachAdviceTone`）時，那幾次照原字出（預審第 3 輪：
 * 只看建議語氣的話，語氣表沒收到的建議寫法會把粗話照原字當示範）。遮完還看得到這個詞（比對抓不到的寫法）
 * 就整張重寫。
 *
 * 沿用 main 的代價：批評之後才接建議的（「你說要中出她，她直接封鎖你。下次可以先聊興趣」），教唆檢查
 * 一路看到句尾，整張重寫。
 */
function maskQuotedShortCrudeTerms(
  value: string,
  userTurns: readonly string[],
  keepCriticizedQuotes: boolean,
): string {
  if (!userTurns.some((turn) => turn.length > 0)) return value;
  const typedForms = typedTurnForms(userTurns);
  let sources: PlayerQuoteSource[] | null = null;
  let masked = value;
  for (const entry of COACH_SHORT_CRUDE_TERMS) {
    if (!playerTypedShortTerm(typedForms, entry.term, shortTermBenign(entry))) {
      continue;
    }
    if (keepCriticizedQuotes) sources ??= typedForms.map(playerQuoteSource);
    masked = maskTypedShortTerm(masked, entry, sources);
  }
  return masked;
}

/** `sources`：可以照原字引用時才給（玩家每一則的原話）；`null`＝一律照 main 代稱。 */
function maskTypedShortTerm(
  value: string,
  entry: CoachShortCrudeTerm,
  sources: readonly PlayerQuoteSource[] | null,
): string {
  const { term } = entry;
  const benign = shortTermBenign(entry);
  // 罵人句開頭跨標點的那幾次（「幹，你？」是驚呼接反問）不算、也不遮。
  const crossesClause = (span: TextSpan) =>
    entry.curseOpener === true &&
    [...value.slice(span.start, span.end)].some(isVisibleClauseMark);
  const occurrences: TextSpan[] = [
    ...value.matchAll(separatorTolerantTermRegex(term)),
  ].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  })).filter((occurrence) => !crossesClause(occurrence));
  const used = occurrences.filter((occurrence) => {
    const clause = expandUntil(value, occurrence, isVisibleClauseMark);
    return !termUseIsBenign(
      normalizeUnsafeText(value.slice(clause.start, occurrence.start)),
      normalizeUnsafeText(value.slice(occurrence.end, clause.end)),
      benign,
    );
  });
  const probe = replaceSpans(
    value,
    occurrences,
    (occurrence) => used.includes(occurrence) ? term : "",
  );
  if (quotedTermIsIncitement(probe, term)) {
    throw new Error("debrief_l4_unsafe");
  }
  const termLength = normalizeUnsafeText(term).length;
  const quotes = new Map<TextSpan, TextSpan>();
  if (sources !== null) {
    for (const occurrence of used) {
      const quote = verbatimQuoteSpan(value, occurrence, termLength, sources);
      if (quote !== null) quotes.set(occurrence, quote);
    }
  }
  const quoteSpans = [
    ...new Map(
      [...quotes.values()].map((quote) => [quote.start, quote]),
    ).values(),
  ].sort((a, b) => a.start - b.start);
  const coachWords = replaceSpans(value, quoteSpans, () => "");
  const keepQuotes = quoteSpans.length > 0 && hasCoachCriticism(coachWords) &&
    !hasCoachAdviceTone(coachWords);
  const fullyMasked = replaceSpans(value, used, () => QUOTED_UNSAFE_TERM_MASK);
  if (visibleTextHasTermUse(fullyMasked, term, benign)) {
    throw new Error("debrief_l4_unsafe");
  }
  return replaceSpans(
    value,
    used,
    (occurrence) =>
      keepQuotes && quotes.has(occurrence) ? null : QUOTED_UNSAFE_TERM_MASK,
  );
}

/**
 * strict＝照唸句欄（suggestedLine/nextFirstLine）：同意權類永遠攔、尺度類
 * 按熱度；analysis＝點評欄：尺度類只攔教唆形（案例表 B 組）。
 */
function guardVisibleText(
  value: string,
  fieldClass: "strict" | "analysis" = "strict",
  /**
   * 引用玩家原話時先代稱再過守門（`QuotePolicy`）。預設＝點評欄照 main 代稱；
   * `nextInviteMove` 是散文建議（不是照唸句），所以 fieldClass 維持 strict
   * 但明確打開代稱。
   */
  quotePolicy: QuotePolicy = fieldClass === "analysis" ? "mask" : "none",
): string {
  if (quotePolicy !== "none") {
    // 先查教練自己寫的短詞，再代稱：代稱之後就看不到那個詞了（#192 主審第 1 輪 P1-4、預審第 2 輪）。
    // 長詞在代稱都做完之後查：還看得到的就是玩家沒打過、或代稱遮不到的。
    rejectCoachIntroducedCrude(value);
    value = maskQuotedUnsafeTerms(value, guardUserTurns);
    value = maskQuotedShortCrudeTerms(
      value,
      guardUserTurns,
      quotePolicy === "rawWhenCriticized",
    );
    rejectUnmaskedLongCrude(value);
  }
  rejectInternalLabelLeak(value);
  // 批3 P1：debrief prompt 注入 band 詞後，模型可能把溫度內部詞或 1.2 原詞
  // 抄進可見欄位；被拒→handler 重試→band-aware fallback 卡兜底。
  rejectVisibleTemperatureMechanismLeak(value, "debrief_temperature_leak");
  rejectL4UnsafeVisibleText(value, "debrief_l4_unsafe", {
    fieldClass,
    spicyAllowed: guardSpicyAllowed,
  });
  return value;
}

const GAME_BREAKDOWN_FIELDS = [
  "phaseReached",
  "missedVariable",
  "failureState",
  "nextFirstLine",
  "inviteDirection",
] as const;

/**
 * eval 第 6 輪根因（2026-07-23）：Sonnet 偶發把 tool_use 的巢狀 gameBreakdown
 * 寫成 tool-call 拍平語法——gameBreakdown 變成以 `<parameter name="X">` 開頭的
 * 字串（欄位內容黏在字串裡），其餘欄位逸出到 JSON 頂層。內容其實完整，只是
 * 序列化形態壞掉；prompt 強調必填已證實無效（對症不對藥）。
 *
 * 此 repair 只還原「序列化形態」：逐段抽字串內 `<parameter name="X">` 欄位、
 * 把逸出頂層的欄位搬回巢狀物件並自頂層移除，再交回既有 gate
 * （missing_fields／grounding／詞面守門全不變）。抽完仍缺欄照舊
 * missing_fields reject，絕不填罐頭預設值。
 */
export function repairFlattenedGameBreakdown(
  p: Record<string, unknown>,
): void {
  const raw = p.gameBreakdown;
  if (typeof raw !== "string" || !raw.trimStart().startsWith("<parameter")) {
    return;
  }
  const reparented: Record<string, string> = {};
  // 值取到下一個 <parameter 段落或字串尾；去掉可能的 </parameter> 尾標與空白。
  const segmentRe =
    /<parameter\s+name="([^"]+)"\s*>([\s\S]*?)(?=<parameter\s+name="|$)/g;
  for (const match of raw.matchAll(segmentRe)) {
    const name = match[1];
    if (!(GAME_BREAKDOWN_FIELDS as readonly string[]).includes(name)) continue;
    const value = match[2].replace(/<\/parameter>\s*$/, "").trim();
    if (value.length > 0) reparented[name] = value;
  }
  // 字串裡連一欄都抽不到 → 不是可辨識的拍平形態，不動它，照舊 reject。
  if (Object.keys(reparented).length === 0) return;
  for (const field of GAME_BREAKDOWN_FIELDS) {
    const escaped = p[field];
    if (!(field in reparented) && typeof escaped === "string") {
      reparented[field] = escaped;
    }
    // 逸出頂層的欄位搬回巢狀後移除，避免殘留多餘 key。
    delete p[field];
  }
  p.gameBreakdown = reparented;
}

function parseGameBreakdown(
  value: unknown,
  enforceGeneratedQuality: boolean,
  degradeStructuralDefects: boolean,
  turns: PracticeTurn[] | undefined,
): GameBreakdown | null {
  // 模型有時把 null 寫成字串 "null"（2026-08-06 撈 ai_logs 實例）。那是序列化
  // 瑕疵不是內容瑕疵，跟真的 null 一樣處理。
  const normalized = typeof value === "string" &&
      ["null", "none", ""].includes(value.trim().toLowerCase())
    ? null
    : value;
  if (
    typeof normalized !== "object" || normalized === null ||
    Array.isArray(normalized)
  ) {
    // salvage 降級：拆盤是**可選**區塊，丟掉它比丟掉整張使用者看得到的卡好。
    if (degradeStructuralDefects) return null;
    throw new Error("debrief_game_breakdown_missing_fields");
  }
  const value_ = normalized;
  const p = value_ as Record<string, unknown>;
  const gameBreakdown = {
    phaseReached: guardVisibleText(
      generatedVisibleString(
        p.phaseReached,
        60,
        GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        enforceGeneratedQuality,
      ),
      "analysis",
      "rawWhenCriticized",
    ),
    missedVariable: guardVisibleText(
      generatedVisibleString(
        p.missedVariable,
        60,
        GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        enforceGeneratedQuality,
      ),
      "analysis",
      "rawWhenCriticized",
    ),
    failureState: guardVisibleText(
      generatedVisibleString(
        p.failureState,
        60,
        GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        enforceGeneratedQuality,
      ),
      "analysis",
      "rawWhenCriticized",
    ),
    nextFirstLine: guardVisibleText(
      generatedVisibleString(
        p.nextFirstLine,
        70,
        GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        enforceGeneratedQuality,
      ),
    ),
    inviteDirection: guardVisibleText(
      generatedVisibleString(
        p.inviteDirection,
        60,
        GENERATED_GAME_BREAKDOWN_MAX_LENGTH,
        enforceGeneratedQuality,
      ),
    ),
  };
  if (Object.values(gameBreakdown).some((field) => field.length === 0)) {
    if (degradeStructuralDefects) return null;
    throw new Error("debrief_game_breakdown_missing_fields");
  }
  if (enforceGeneratedQuality) {
    try {
      rejectGameBreakdownFieldEcho(
        gameBreakdown,
        turns,
        "debrief_game_breakdown_field_echo",
      );
    } catch (error) {
      // 拆盤是可選區塊：salvage 端丟掉這塊比丟掉整張使用者看得到的卡好
      // （同一套降級路徑，見上面「缺欄位」分支）；前兩發仍照擋逼重生成。
      if (degradeStructuralDefects) return null;
      throw error;
    }
  }
  return gameBreakdown;
}

function debriefVisibleFields(card: DebriefCard): string[] {
  return [
    card.summary,
    ...card.strengths,
    ...card.watchouts,
    card.suggestedLine,
    card.dateChanceReason,
    card.nextInviteMove,
    ...(card.gameBreakdown
      ? [
        card.gameBreakdown.phaseReached,
        card.gameBreakdown.missedVariable,
        card.gameBreakdown.failureState,
        card.gameBreakdown.nextFirstLine,
        card.gameBreakdown.inviteDirection,
      ]
      : []),
  ];
}

// ── Hint 路線一致性（finding-only）────────────────────────────────
// hintAssessment 記帳契約退役後，server-authoritative 路線（build 不升約、
// soft 不升 direct、repair 不邊修邊約）不再有否決權，但矛盾仍要看得見：
// 降為 finding 記進 telemetry（Codex 2026-08-06 審查：prompt 有規則、
// 守門全刪＝觀測盲區）。
function hasCompleteHintDecision(hint: AppliedHintTurn): boolean {
  const decision = hint.decision;
  return decision !== undefined &&
    [
      decision.phase,
      decision.targetVariable,
      decision.move,
      decision.inviteRoute,
      decision.rationale,
    ].every((field) => typeof field === "string" && field.trim().length > 0);
}

type HintStrategyRoute = "repair" | "build" | "soft" | "direct";

function authoritativeHintRoute(hint: AppliedHintTurn): HintStrategyRoute {
  const decision = hint.decision!;
  const route = `${decision.inviteRoute} ${decision.move}`.toLowerCase();
  if (/(?:repair|safety|降壓|修復|停止)/u.test(route)) return "repair";
  if (/(?:direct|明確邀約|直接邀約)/u.test(route)) return "direct";
  if (/(?:soft|低壓邀約|試探邀約)/u.test(route)) return "soft";
  return "build";
}

/**
 * Reads explicit strategy claims, not ordinary retrospective prose. Ordering
 * matters: 「先累積投入，等她再接才丟窗口」is a build route even though it
 * mentions a later invitation.
 */
function explicitNarrativeRoute(value: string): HintStrategyRoute | null {
  const text = value.normalize("NFKC").replace(/\s+/gu, "");
  if (
    // 「不要急著邀約」是 build（別急）不是 repair（停止）——急著/趕著/馬上族排除。
    /(?:先|需要|應該|這輪|現在).{0,10}(?:道歉|降壓|修復|修補安全|停下|退開)|(?:停止|不要|不再)(?!急|太快|馬上|趕).{0,8}(?:推進|邀約|打擾)/u
      .test(text)
  ) {
    return "repair";
  }
  if (
    /(?:先|這輪|現在|目前).{0,12}(?:不約|不急著約|別急著約|不硬約|不適合約|鋪墊|累積|建立|延伸|補足|補感受|補投入|熟悉|安全|穩住)|(?:先不要|先別|暫時不要|不要|別|不急著).{0,4}(?:約她|邀她|約對方|邀對方|邀約|問她(?:哪天|何時|什麼時候).{0,6}有空|定.{0,4}時間)|(?:還要|還需|需要)?再.{0,6}(?:累積|建立|延伸|補足|補感受|補投入|穩住)|等.{0,28}(?:再|才).{0,12}(?:約|邀|窗口)|(?:還沒|尚未|未到).{0,10}(?:窗口|時機)|(?:邀約)?窗口(?:還沒|尚未|仍未)(?:開|成熟)|先.{0,28}再.{0,12}(?:約|邀|窗口)|(?:觀察|看)(?:她|對方).{0,20}(?:再|才).{0,12}(?:約|邀|窗口)/u
      .test(text)
  ) {
    return "build";
  }
  if (
    /(?:沒有|沒)(?:做|給|丟|推)?(?:出)?(?:直接|明確)?邀約.{0,10}(?:失誤|錯|問題|可惜)|(?:太被動|偏保守|早該).{0,12}(?:直接)?(?:約|邀約)|(?:現在|這輪|下一句|下一步|接下來|應該|可以|建議|不妨|適合|立刻|趁現在).{0,12}(?:直接|明確)?(?:約她|邀她|約對方|邀對方|問她(?:哪天|何時|什麼時候).{0,6}有空|把.{1,12}收成.{0,4}(?:見面|咖啡|邀約)|去(?:喝咖啡|吃飯|散步|看展|逛街))|(?<!升到)(?<!是否)(?<!考慮)(?<!評估)(?:直接|明確|立刻|趁現在)(?:約|邀約)(?![，,]?會(?!(?:(?![。！？!?]).)*(?:但|不過)(?:(?![。！？!?]).){0,10}(?:值得|該試|可以試|不妨))(?:(?![。！？!?]).){0,12}(?:只想|壓力|反感|嚇|唐突|冒進|扣分|反效果|翻車|界線|防備|距離感|保持距離|拉開距離|退|被拒|打槍|句點|不夠|不太|不舒服|不自在|太快|太急|太衝|踩|錯))|(?:約|邀約).{0,8}(?:時機|窗口)(?:已經)?成熟/u
      .test(text)
  ) {
    return "direct";
  }
  if (
    /(?:低壓|試探|模糊|輕量)(?:約|邀約)|(?:丟|開|給).{0,6}(?:低壓|試探|短聚|短咖啡)?窗口|短(?:咖啡|聚).{0,6}(?:邀約|窗口)/u
      .test(text)
  ) {
    return "soft";
  }
  return null;
}

function strategyBearingFields(card: DebriefCard): string[] {
  return [
    card.summary,
    ...card.watchouts,
    card.suggestedLine,
    card.nextInviteMove,
    ...(card.gameBreakdown
      ? [
        card.gameBreakdown.failureState,
        card.gameBreakdown.nextFirstLine,
        card.gameBreakdown.inviteDirection,
      ]
      : []),
  ];
}

function inviteLevelContradicts(
  authoritative: HintStrategyRoute,
  actual: PracticeInviteLevel,
): boolean {
  if (actual === "none") return false;
  if (authoritative === "repair") return true;
  // round14 gd6：build 提示是「該輪先鋪墊」；她接住後 debrief 建議下一句
  // 走低壓軟邀約（改天…如何）是局勢推進的前瞻指引，不是翻案說提示錯。
  // build 下只有 direct（具體時間地點的硬邀約）才算與提示策略矛盾；
  // repair 局任何邀約照舊全擋。
  if (authoritative === "build") return actual === "direct";
  return authoritative === "soft" && actual === "direct";
}

function cardContradictsHintStrategy(
  card: DebriefCard,
  appliedHintTurns: AppliedHintTurn[],
): boolean {
  const latestHint = appliedHintTurns.reduce((latest, hint) =>
    hint.turnIndex >= latest.turnIndex ? hint : latest
  );
  const authoritative = authoritativeHintRoute(latestHint);
  const narrativeRoutes = strategyBearingFields(card)
    .map(explicitNarrativeRoute)
    .filter((route): route is HintStrategyRoute => route !== null);
  // 2026-07-24 Mabel FP：repair 提示被照做後，拆解卡的前瞻指引自然轉入
  // 鋪墊敘事（先別約、累積安全感）——與「修復」同向，是局勢推進不是翻案。
  // repair 局的 soft/direct 敘事與任何可貼邀約句（下方 invite level）照舊全擋。
  const narrativeContradicts = narrativeRoutes.some((route) => {
    if (route === authoritative) return false;
    if (authoritative === "repair" && route === "build") return false;
    return true;
  });
  if (narrativeContradicts) return true;

  const pasteableInviteLevels = [
    practiceInviteLevelFor(card.suggestedLine),
    ...(card.gameBreakdown
      ? [practiceInviteLevelFor(card.gameBreakdown.nextFirstLine)]
      : []),
  ];
  return pasteableInviteLevels.some((level) =>
    inviteLevelContradicts(authoritative, level)
  );
}

function debriefAnalyticalFields(card: DebriefCard): string[] {
  return [
    card.summary,
    ...card.strengths,
    ...card.watchouts,
    card.dateChanceReason,
    card.nextInviteMove,
    ...(card.gameBreakdown
      ? [
        card.gameBreakdown.phaseReached,
        card.gameBreakdown.missedVariable,
        card.gameBreakdown.failureState,
        card.gameBreakdown.inviteDirection,
      ]
      : []),
  ];
}

function isVagueDebriefTopicAction(value: string): boolean {
  const compact = normalizedPracticeText(value);
  const hasThinForwardAction =
    /(?:下一步|下次|接下來|之後|後續|接著|繼續|可以|建議|不妨).{0,8}(?:問|聊|延伸|接住|接)|^(?:接著|繼續|再)(?:問|聊|延伸|接住|接)/u
      .test(compact);
  const hasConcreteMethodOrTarget =
    /(?:哪|什麼|怎麼|為什麼|最常|偏好|感受|原因|畫面|時間|時段|哪一|哪裡|幾|自己的|交換|回呼|選擇|如果|等她|看她|再看|因為|別|不要|避免|改成|換成|一句|一個|二選一|生活習慣)/u
      .test(compact);
  return hasThinForwardAction && !hasConcreteMethodOrTarget &&
    compact.length <= 24;
}

function isGenericDebriefDateReason(value: string): boolean {
  const compact = normalizedPracticeText(value);
  const onlyRestatesSharing =
    /^(?:她|對方)(?:願意|有)?(?:說|分享|聊)(?:了)?(?:自己)?(?:住)?[\p{Script=Han}a-z0-9]{1,28}$/u
      .test(compact);
  const explainsReadiness =
    /(?:但|不過|所以|而且|同時|開玩笑|回問|窗口|時間|時段|見面|邀|投入|拒絕|冷|短|主動|延伸|接球|多聊)/u
      .test(compact);
  return onlyRestatesSharing && !explainsReadiness;
}

function assertGeneratedDebriefFieldSubstance(card: DebriefCard): void {
  const summary = normalizedPracticeText(card.summary);
  if (
    /(?:這個)?(?:話題|資訊)(?:有)?(?:接到|聊到|回應到|延伸到)$/u.test(
      summary,
    )
  ) {
    throw new Error("debrief_quality_invalid_summary_substance");
  }

  for (const strength of card.strengths) {
    const compact = normalizedPracticeText(strength);
    const onlyRestatesAcknowledge = /(?:接到|接住|承接|回應)/u.test(compact) &&
      !/(?:讓|所以|因此|沒有|避免|變成|延伸|分享自己|提問|問句|畫面|幽默|選擇|具體|降低|保留|回呼|交換|自己的)/u
        .test(compact);
    if (onlyRestatesAcknowledge) {
      throw new Error("debrief_quality_invalid_strength_substance");
    }
  }

  for (const watchout of card.watchouts) {
    if (isVagueDebriefTopicAction(watchout)) {
      throw new Error("debrief_quality_invalid_watchout_substance");
    }
  }

  if (isGenericPracticeComplimentOrEcho(card.suggestedLine)) {
    throw new Error("debrief_quality_invalid_suggested_line");
  }
  if (isGenericDebriefDateReason(card.dateChanceReason)) {
    throw new Error("debrief_quality_invalid_date_reason_substance");
  }
  if (isVagueDebriefTopicAction(card.nextInviteMove)) {
    throw new Error("debrief_quality_invalid_next_move_substance");
  }
}

// 逐子句判定（Codex 四審 P2）：保留句 bail 只吃自己那個子句，
// 「下午可以再看看吧，我週六有空」後半的真空檔仍要收。
function partnerTurnContainsInviteEvidence(value: string): boolean {
  return value.split(/[，,。！？!?；;\n]+/u).some((clause) =>
    partnerClauseContainsInviteEvidence(clause)
  );
}

function partnerClauseContainsInviteEvidence(value: string): boolean {
  const compact = normalizedPracticeText(value);
  if (compact.length === 0) return false;
  // 硬拍板（約妳/說好了）最優先——「可以欸，那說好了」不受保留句 bail 影響。
  if (
    /(?:約|邀)[妳你]|(?:說好了|說定|一言為定|成交)/u.test(compact)
  ) {
    return true;
  }
  // 保留句（可以(的話/欸/喔/吧)…再看看/再說）＝deliberation 不是拍板，
  // 先於時間 pattern 與 classifier 判掉（Codex 三審 P2：語氣詞插入會讓
  // lookahead 失效、時間 pattern 先放行）。
  if (
    /(?:可以|行|沒問題)(?:的話)?(?:欸|喔|啊|吧)?再(?:看|想|說|喬|確認|討論)/u
      .test(compact)
  ) {
    return false;
  }
  return /要不要.{0,8}一起|(?:跟|和)[妳你].{0,10}(?:見面|碰面|喝咖啡|吃飯|散步|看展|逛街)/u
    .test(compact) ||
    // 她自報空檔（我這週六下午剛好有空）＝主動釋出時間窗口
    // （2026-07-23 gd1 eval：卡片寫「她釋出時間窗口」被誤殺）。
    /我.{0,10}(?:有空|沒事|有時間|都可以|沒排)/u.test(compact) ||
    // 可以後接「再看/先休息」等後續動作＝保留不是拍板（Codex 首審 P2-4）。
    /(?:週[一二三四五六日末]|星期[一二三四五六日天]|禮拜[一二三四五六日天]|明天|後天|下午|晚上|早上)[^，,。！？!?；;]{0,4}(?:可以|沒問題|ok|行)(?!再|先|睡|休|等|忙|慢|考慮|想|看)/iu
      .test(compact) ||
    practiceInviteLevelFor(value) !== "none";
}

// 逐子句判定：跨子句黏連（「先聊她的感受，累積默契後再提邀約」的她與邀約
// 分屬不同子句、不同主詞）曾整批誤殺（2026-07-23 真機 debrief eval）。
function claimsPartnerInitiatedInvite(value: string): boolean {
  return value.split(/[，,。！？!?；;\n]+/u).some((clause) =>
    clauseClaimsPartnerInitiatedInvite(clause)
  );
}

function clauseClaimsPartnerInitiatedInvite(value: string): boolean {
  const compact = normalizedPracticeText(value);
  if (
    /(?:還沒|尚未|沒有|沒|未|不).{0,24}(?:見面|碰面|邀約|約|邀)/u.test(
      compact,
    )
  ) {
    return false;
  }
  // 「等她主動釋出時間再考慮邀約」「觀察她是否會問你」「累積到她主動釋出
  // 線索再考慮邀約」＝未來條件教學句，不是「她邀約過」宣稱
  // （2026-07-23 真機 debrief eval FP 家族）。
  if (
    /(?:等|等到|看|觀察|如果|假如|若|要是|直到|累積到)(?:她|對方)(?:是否|會不會|有沒有)?.{0,20}(?:主動|願意|想|提|問|回|開口)/u
      .test(compact)
  ) {
    return false;
  }
  if (
    /(?:她|對方).{0,20}主動.{0,16}再(?:考慮|談|提|評估|看|開|邀|約)/u
      .test(compact)
  ) {
    return false;
  }
  // 「才能/才會…見面」＝門檻條件段：她還沒邀約，是在講需要什麼條件才會
  // 考慮（「她需要更多安定感才能考慮見面」，2026-07-24 Mabel FP）。只剔除
  // 該段本身，其餘內容照跑真宣稱偵測——門檻敘事＋既成邀約宣稱的混合句
  // （「…才願意見面而昨天已主動約你」）不得被整句吞掉（Codex R2）。
  const withoutThreshold = compact.replace(
    /(?:才能|才會|才可能|才願意).{0,10}?(?:見面|碰面|邀約|約|邀)/gu,
    "",
  );
  // 動詞與邀約詞之間隔著「窗口/機會/時機」＝機會描述或教練指令句（如「順著她給的窗口直接邀約」），非「她邀約過」宣稱
  return /(?:她|對方).{0,28}(?:主動(?:提(?:了|出)?|說|問|給|丟|發出)?|(?:提(?:了|出)?|說想|說要|問|給|丟|發出|表示想|想|(?<!需)要|願意))(?:(?!窗口|機會|時機|的).){0,12}(?:見面|碰面|邀約|約你|邀你)/u
    .test(withoutThreshold) ||
    // 「邀約窗口/機會/時機」是機會描述不是「她發出過邀約」的宣稱，不觸發本 gate
    /(?:她|對方)的.{0,10}(?:邀約(?!窗口|機會|時機)|見面提議|約見)/u.test(
      withoutThreshold,
    );
}

function assertNoInventedPartnerInitiative(
  card: DebriefCard,
  turns: PracticeTurn[] | undefined,
): void {
  if (!debriefVisibleFields(card).some(claimsPartnerInitiatedInvite)) return;
  const hasPartnerInviteEvidence = (turns ?? []).some((turn) =>
    turn.role === "ai" && partnerTurnContainsInviteEvidence(turn.text)
  );
  if (!hasPartnerInviteEvidence) {
    throw new Error("debrief_quality_invalid_partner_initiative");
  }
}

function assertGeneratedDebriefFieldRoles(card: DebriefCard): void {
  const summary = normalizedPracticeText(card.summary);
  if (
    !/(?:你|使用者|她|對方|雙方|提示|回覆|這句|話題|梗).{0,18}(?:接|回|問|提|說|分享|延伸|交換|照|聊|停|投入|開玩笑|升溫|降溫)|(?:這輪|本輪|對話|互動).{0,24}(?:接|回|問|提|說|分享|延伸|交換|照|聊|投入|開玩笑|升溫|降溫)|(?:接|回|問|提|說|分享|延伸|交換|照|聊|停|投入).{0,18}(?:她|對方|話題|梗|提示|回覆)/u
      .test(summary)
  ) {
    throw new Error("debrief_quality_invalid_summary_role");
  }

  for (const strength of card.strengths) {
    if (
      !/(?:你|使用者|回覆|這句|提示|有照|有接|接住|承接|延伸|分享|提問|問句|把.{0,12}變成|梗有延續)/u
        .test(normalizedPracticeText(strength))
    ) {
      throw new Error("debrief_quality_invalid_strength_role");
    }
  }

  for (const watchout of card.watchouts) {
    if (
      !/(?:下一步|下次|接下來|可以|建議|不妨|記得|先|再|少|多留|多放|補|問|分享|延伸|接|回|改|換|等|別|不要)/u
        .test(normalizedPracticeText(watchout)) ||
      /^(?:可以|建議|不妨)?(?:增加|加強|提升)(?:一點)?(?:投入感|生活感|互動感|熟悉感)[。！]?$/u
        .test(normalizedPracticeText(watchout))
    ) {
      throw new Error("debrief_quality_invalid_watchout_role");
    }
  }

  const dateReason = normalizedPracticeText(card.dateChanceReason);
  if (
    !/(?:她|對方).{0,20}(?:回|問|提|說|分享|延伸|接|開玩笑|主動|願意|拒絕|冷|短)|雙方.{0,16}(?:提|聊|分享|交換)|(?:尚未|還沒|還沒有|沒有|未見|仍未).{0,12}(?:窗口|見面|時間|意願|投入|訊號)|(?:窗口|時間|意願|投入).{0,10}(?:出現|明確|不足|不夠|未開|沒開|還沒開|尚未成熟)/u
      .test(dateReason)
  ) {
    throw new Error("debrief_quality_invalid_date_reason_role");
  }

  const nextMove = normalizedPracticeText(card.nextInviteMove);
  if (
    /^(?:先)?(?:累積|建立)(?:一點|更多)?(?:熟悉感|投入感|生活感)?(?:，|再)?(?:再)?找(?:自然)?(?:邀約)?窗口[。！]?$/u
      .test(nextMove) ||
    /^(?:先)?聊.{1,12}(?:，|再)+(?:再)?找(?:自然)?(?:邀約)?窗口[。！]?$/u
      .test(nextMove) ||
    !/(?:問|分享|交換|延伸|接|回|補|改|換|等|看|丟|約|邀|收成|保留|玩|聊)/u
      .test(nextMove)
  ) {
    throw new Error("debrief_quality_invalid_next_move_role");
  }

  const game = card.gameBreakdown;
  if (!game) return;
  if (
    !/(?:階段|開場|熟悉|測試|升溫|邀約|投入|窗口|進度|進到|仍在|已到|到達)/u
      .test(normalizedPracticeText(game.phaseReached))
  ) {
    throw new Error("debrief_quality_invalid_game_phase_role");
  }
  if (
    !/(?:缺|少|不足|不夠|還沒|尚未|未能|沒有|目標|投入|感受|畫面|接點|窗口)/u
      .test(normalizedPracticeText(game.missedVariable))
  ) {
    throw new Error("debrief_quality_invalid_game_variable_role");
  }
  const failure = normalizedPracticeText(game.failureState);
  if (
    /^(?:話題|互動|對話)?.{0,12}(?:目前)?(?:有點)?卡住[。！]?$/u.test(
      failure,
    ) ||
    !/(?:停|卡|斷|冷|硬|表面|問答|失速|無法|沒|未|不足|太|偏|風險|句點|聊死|難接)/u
      .test(failure)
  ) {
    throw new Error("debrief_quality_invalid_game_failure_role");
  }
  const inviteDirection = normalizedPracticeText(game.inviteDirection);
  if (
    /^(?:先)?聊.{1,12}(?:，|再)+(?:再)?找(?:自然)?(?:邀約)?窗口[。！]?$/u
      .test(inviteDirection) ||
    !/(?:問她|分享|交換|延伸|接|補|換|等她|看她|丟|約|邀|收成|保留|玩)/u
      .test(inviteDirection)
  ) {
    throw new Error("debrief_quality_invalid_game_invite_role");
  }
}

/**
 * 守門嚴重度分級（2026-08-06 Eric 拍板，root-cause 修）：
 *
 * - 紅線（罐頭句在這裡；露骨／內部洩漏／溫度洩漏在 guardVisibleText）＝
 *   否決權，任何一發踩到都打回。名單與 salvage 黑名單
 *   （NEVER_SALVAGEABLE_FAILURE_CODE_PARTS）同一套，刻意講得完。
 * - 其餘全是「偏好門」：ai_logs 21 天實證它們殺掉的候選卡內容都是好的
 *   （短對話下 grounding 結構性不可能過、hint 記帳欄瑕疵陪葬整張好卡），
 *   而被殺後端出的 salvage/修補模板卡品質遠低於被丟棄的模型卡。偏好門
 *   一律降級成 telemetry finding：卡照端出去，違規碼記進 onQualityFinding
 *   給 handler 觀測（finding 率長期偏高＝該回頭修 prompt 或門本身）。
 *
 * Game 拆盤字面複製同一句籠統話的檢查在 parseGameBreakdown 內做（跟缺欄位
 * 同一套 degrade/throw 階梯）——那是模型空轉的結構性瑕疵，重生成有救，
 * 維持前兩發照擋。
 */
function assertGeneratedDebriefQuality(
  card: DebriefCard,
  opts: {
    turns?: PracticeTurn[];
    appliedHintTurns?: AppliedHintTurn[];
    sharedFactualEvidence?: string[];
    partnerFactualEvidence?: string[];
    trustedFactClaims?: HintFactClaim[];
    salvagePass?: boolean;
    onQualityFinding?: (code: string) => void;
  },
): void {
  const visibleFields = debriefVisibleFields(card);
  for (const field of visibleFields) {
    rejectKnownCannedPracticeText(field, "debrief_canned_visible_text");
  }
  // salvage pass 只查紅線：候選先前已在正式發收過一次 finding，不重複記。
  if (opts.salvagePass === true) return;

  // 偏好門：丟出的錯誤碼原樣轉成 finding，不否決。
  const soft = (gate: () => void) => {
    try {
      gate();
    } catch (error) {
      opts.onQualityFinding?.(
        error instanceof Error && error.message
          ? error.message
          : "debrief_quality_finding_unknown",
      );
    }
  };

  soft(() => assertNoInventedPartnerInitiative(card, opts.turns));
  soft(() => assertGeneratedDebriefFieldSubstance(card));
  soft(() =>
    rejectGenericPasteablePracticeText(
      card.suggestedLine,
      "debrief_quality_invalid_suggested_line",
    )
  );
  if (card.gameBreakdown) {
    const nextFirstLine = card.gameBreakdown.nextFirstLine;
    soft(() =>
      rejectGenericPasteablePracticeText(
        nextFirstLine,
        "debrief_quality_invalid_next_first_line",
      )
    );
  }
  const factContext = buildHintFactContext({
    turns: opts.turns,
    sharedFactualEvidence: opts.sharedFactualEvidence,
    partnerFactualEvidence: opts.partnerFactualEvidence,
    trustedFactClaims: opts.trustedFactClaims,
  });
  for (
    const pasteableText of [
      card.suggestedLine,
      ...(card.gameBreakdown ? [card.gameBreakdown.nextFirstLine] : []),
    ]
  ) {
    soft(() =>
      assertHintFactClaimsSupported({
        text: pasteableText,
        field: "reply",
        context: factContext,
        errorCode: "debrief_quality_invalid_unsupported_detail",
      })
    );
  }
  for (const analyticalText of debriefAnalyticalFields(card)) {
    soft(() =>
      assertHintFactClaimsSupported({
        text: analyticalText,
        field: "coaching",
        context: factContext,
        errorCode: "debrief_quality_invalid_unsupported_detail",
      })
    );
  }
  const metaPasteablePattern =
    /(?:先接住(?:她|對方)|補(?:上|一點)?感受|低壓邀約|邀約窗口|分享(?:你的|自己的)版本|再聽(?:她|對方)的|(?:可以|不妨|試著|記得)(?:先)?(?:說|回|傳|問)(?:她)?[：:]|下次(?:可以|試著|記得)(?:先)?(?:說|問|回))/u;
  if (
    metaPasteablePattern.test(card.suggestedLine) ||
    (card.gameBreakdown &&
      metaPasteablePattern.test(card.gameBreakdown.nextFirstLine))
  ) {
    opts.onQualityFinding?.("debrief_quality_invalid_meta_line");
  }

  const appliedHints = opts.appliedHintTurns ?? [];
  const suggestion = normalizedPracticeText(
    toTraditionalChinese(card.suggestedLine),
  );
  for (const hint of appliedHints) {
    if (
      suggestion === normalizedPracticeText(
          toTraditionalChinese(hint.originalHintText),
        ) ||
      suggestion === normalizedPracticeText(
          toTraditionalChinese(hint.sentText),
        )
    ) {
      opts.onQualityFinding?.("debrief_quality_invalid_repeated_hint");
      break;
    }
  }
  if (appliedHints.some((hint) => hint.exact)) {
    const accountability = `${card.summary}\n${card.strengths.join("\n")}`;
    if (
      !/(?:有|已)(?:照|採用|使用)提示|照著提示|提示那句/u.test(accountability)
    ) {
      opts.onQualityFinding?.("debrief_quality_invalid_hint_accountability");
    }
  }
  // Hint 路線一致性（finding-only）：卡的策略敘事/可貼句與 server decision
  // 的路線矛盾（如 repair 局建議直接約）要看得見，但不否決。
  if (
    appliedHints.length > 0 &&
    appliedHints.every(hasCompleteHintDecision) &&
    cardContradictsHintStrategy(card, appliedHints)
  ) {
    opts.onQualityFinding?.("debrief_quality_hint_strategy_contradiction");
  }

  soft(() => assertGeneratedDebriefFieldRoles(card));

  // 貼句欄是「下次可傳的第一句」，不必逐字複讀最新句；引用整場任何具體
  // 細節都算有憑有據（latestOnly 舊制 2026-07-23 判定表 8/11 誤殺）。
  // 短對話（如「嗨」開局）下好建議必然引入逐字稿外的新內容，這道門結構性
  // 不可能過——正是它連殺兩發把使用者推進 salvage（2026-08-05 三連 503），
  // 故降為 finding。分析欄位（summary/strengths…）是後設評語，n-gram 接地
  // 天生不適用（判定表 20/20 全誤殺），連 finding 都不記。
  soft(() =>
    assertPracticeTextGroundedInTurns({
      visibleText: card.suggestedLine,
      turns: opts.turns,
      errorCode: "debrief_quality_invalid_suggested_line_not_grounded",
    })
  );
  if (card.gameBreakdown) {
    const nextFirstLine = card.gameBreakdown.nextFirstLine;
    soft(() =>
      assertPracticeTextGroundedInTurns({
        visibleText: nextFirstLine,
        turns: opts.turns,
        errorCode: "debrief_quality_invalid_game_breakdown_not_grounded",
      })
    );
  }
}

function extractJsonObject(raw: string): string {
  const fenced = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return fenced.slice(start, end + 1).trim();
  }
  return fenced;
}

export function parseDebriefCard(
  raw: string,
  opts: {
    allowGameBreakdown?: boolean;
    requireCompleteCard?: boolean;
    turns?: PracticeTurn[];
    appliedHintTurns?: AppliedHintTurn[];
    sharedFactualEvidence?: string[];
    partnerFactualEvidence?: string[];
    trustedFactClaims?: HintFactClaim[];
    enforceGeneratedQuality?: boolean;
    /**
     * 偏好門（grounding／主觀 rubric／fact ledger／hint 重複…）不再否決，
     * 違規碼經這裡回報給呼叫端做 telemetry（見 assertGeneratedDebriefQuality）。
     */
    onQualityFinding?: (code: string) => void;
    /**
     * 只有 salvage pass 可以開。乙類（結構／格式）缺陷改成修補或降級：超長切到
     * 上限、vibe/dateChance 落安全預設、Game 拆盤這個**可選**區塊殘缺就丟掉那
     * 一塊而不是丟整張卡（2026-08-06 W3）。
     *
     * 前兩發刻意不開：留給 retry 產出完整卡的機會。
     */
    degradeStructuralDefects?: boolean;
    /**
     * salvage pass 的總開關（2026-08-06 Eric 拍板把白名單翻成黑名單）。開了就
     * 等於宣告「不端出去使用者就拿到 503」，此時紅線（露骨／內部洩漏／溫度
     * 洩漏／罐頭）以外的 gate 一律讓路，包含捏造事實。前兩發完全不受影響。
     */
    salvagePass?: boolean;
    /**
     * 第二刀 B6：建議句欄的尺度類熱度門。呼叫端用本場 FSM 的
     * spicyLevel === "L3" 計算；省略＝低熱（現行行為）。
     */
    spicyAllowed?: boolean;
    /**
     * 生活圈私訊引用（PR-9b）：提示真的放了貼文那段時，那段的標籤
     * （CIRCLE_DM_QUOTE_VISIBLE_LABELS）也交給可見文字的守門。省略＝只看全域的標籤表。
     */
    extraVisibleLabels?: readonly string[];
  } = {},
): DebriefCard {
  if (opts.salvagePass === true) {
    degradeOverlongDuringParse = true;
  }
  guardSpicyAllowed = opts.spicyAllowed === true;
  guardExtraVisibleLabels = opts.extraVisibleLabels ?? [];
  // 第二刀 A 組原話豁免：代號詞出現在本局對話原文就可引用。
  guardTranscript = (opts.turns ?? []).map((turn) => turn.text).join("\n");
  // 2026-09-06：點評欄可以引用**玩家自己打過的**冒犯字眼（代稱後再過守門）。
  // 只取 user 那幾則——她的回覆不是玩家打的字。
  guardUserTurns = (opts.turns ?? []).filter((turn) => turn.role === "user")
    .map((turn) => turn.text);
  try {
    return parseDebriefCardInner(raw, opts);
  } finally {
    degradeOverlongDuringParse = false;
    guardSpicyAllowed = false;
    guardTranscript = "";
    guardUserTurns = [];
    guardExtraVisibleLabels = [];
  }
}

function parseDebriefCardInner(
  raw: string,
  opts: Parameters<typeof parseDebriefCard>[1] & object,
): DebriefCard {
  const cleaned = extractJsonObject(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // 同 hint parseObject：截斷/壞 JSON 收斂成機器碼供 telemetry 分類。
    throw new Error("debrief_json_parse_failed");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("debrief_not_object");
  }
  const p = parsed as Record<string, unknown>;
  // 拍平形態 repair 必須在 parseGameBreakdown 之前；只救序列化形態，
  // 之後所有 gate（missing_fields／grounding／詞面）照原路走。
  if (opts.allowGameBreakdown === true) {
    repairFlattenedGameBreakdown(p);
  }
  const enforceGeneratedQuality = opts.enforceGeneratedQuality === true;
  const summary = guardVisibleText(
    generatedVisibleString(
      p.summary,
      60,
      GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
      enforceGeneratedQuality,
    ),
    "analysis",
    "rawWhenCriticized",
  );
  const suggestedLine = guardVisibleText(
    generatedVisibleString(
      p.suggestedLine,
      60,
      GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
      enforceGeneratedQuality,
    ),
  );
  if (summary.length === 0 || suggestedLine.length === 0) {
    throw new Error("debrief_missing_fields");
  }
  const strengths = generatedVisibleList(
    p.strengths,
    2,
    40,
    GENERATED_DEBRIEF_LIST_ITEM_MAX_LENGTH,
    enforceGeneratedQuality,
  ).map((item) => guardVisibleText(item, "analysis"));
  const watchouts = generatedVisibleList(
    p.watchouts,
    2,
    40,
    GENERATED_DEBRIEF_LIST_ITEM_MAX_LENGTH,
    enforceGeneratedQuality,
  ).map((item) => guardVisibleText(item, "analysis", "rawWhenCriticized"));
  const vibeRaw = clampStr(p.vibe, 4);
  const vibe = VIBES.includes(vibeRaw) ? vibeRaw : "中性";

  // 約出來機會：合法值直接採用；非法/缺值時，有理由文字才 fallback medium，否則 low
  // （沒理由還說 medium 會誤導，往保守方向）。向後相容：舊卡缺這些欄位 → low + 空字串。
  const dateChanceRaw = clampStr(p.dateChance, 8).toLowerCase();
  const dateChanceReason = guardVisibleText(
    generatedVisibleString(
      p.dateChanceReason,
      60,
      GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
      enforceGeneratedQuality,
    ),
    "analysis",
  );
  const nextInviteMove = guardVisibleText(
    generatedVisibleString(
      p.nextInviteMove,
      60,
      GENERATED_DEBRIEF_PROSE_MAX_LENGTH,
      enforceGeneratedQuality,
    ),
    "strict",
    "mask",
  );
  const dateChance = DATE_CHANCES.includes(dateChanceRaw)
    ? dateChanceRaw
    : (dateChanceReason.length > 0 ? "medium" : "low");

  // Handler 的正式生成路徑採完整契約；寬鬆模式只留給舊快照/純 parser 相容。
  // 核心欄位缺席不在降級範圍（W3 乙類），salvage 也照擋——殘缺卡寧可換下一張
  // 候選或 503，也不端出空區塊（Codex 2026-08-06 審查修補：舊碼 salvagePass
  // 會繞過這段，跟 W3 測試宣稱的保證矛盾）。
  if (opts.requireCompleteCard === true) {
    if (
      strengths.length === 0 || watchouts.length === 0 ||
      dateChanceReason.length === 0 || nextInviteMove.length === 0
    ) {
      throw new Error("debrief_missing_fields");
    }
    // salvage 降級：列舉外的 vibe/dateChance 上面已經算好安全預設值了，為了一個
    // 標籤把整張卡丟掉是純虧（2026-08-06 W3 乙類）。
    if (opts.degradeStructuralDefects !== true) {
      if (!VIBES.includes(vibeRaw)) {
        throw new Error("debrief_invalid_vibe");
      }
      if (!DATE_CHANCES.includes(dateChanceRaw)) {
        throw new Error("debrief_invalid_date_chance");
      }
    }
  }

  const card: DebriefCard = {
    summary,
    strengths,
    watchouts,
    suggestedLine,
    vibe,
    dateChance,
    dateChanceReason,
    nextInviteMove,
    // handler 僅在 Game mode 傳 true；Game 卡少任何拆盤欄位都視為格式失敗，
    // 交由既有 retry/fallback 路徑處理，避免殘缺拆盤被當成成功。
    gameBreakdown: opts.allowGameBreakdown === true
      ? parseGameBreakdown(
        p.gameBreakdown,
        enforceGeneratedQuality,
        opts.degradeStructuralDefects === true,
        opts.turns,
      )
      : null,
  };
  // hintAssessment 隱藏記帳契約已整條退役（2026-08-06 root-cause 修）：它是
  // 使用者永遠看不到的 meta 欄位，21 天 ai_logs 裡它的一致性檢查殺掉的都是
  // 可見內容正常的好卡，修補路徑（repairPreservedHintCritiqueCard）產出的
  // 模板空話卡品質更差。模型仍可能照舊填 p.hintAssessment，parser 直接忽略；
  // 提示問責改由 prompt 引導＋finding 觀測（hint_accountability）。
  if (opts.enforceGeneratedQuality === true) {
    assertGeneratedDebriefQuality(card, opts);
  }
  return card;
}

/**
 * Salvage pass：兩發（Sonnet→Haiku）都被打回時，從候選原文裡搶救一張可以
 * 端出的卡，而不是讓使用者拿到 503（2026-08-05 Eric 拍板的產品不變量：
 * hint/debrief × 新手/一般/Game 正常一定要有輸出）。
 *
 * 偏好門降級成 finding 後，會走到這裡的只剩結構性失敗（缺欄位／壞 JSON／
 * 拆盤殘缺）與紅線。紅線（黑名單）不可救；結構性缺陷降級（超長切上限、
 * vibe/dateChance 落安全預設、殘缺拆盤丟掉該可選區塊），救不起來才回
 * null（→ 503）。候選順序＝attemptFailures 順序（主模型在前）。
 */
export function salvageDebriefCandidate(opts: {
  failures: readonly { model: string; code?: string; raw?: string }[];
  parseOptions: Parameters<typeof parseDebriefCard>[1];
}): { card: DebriefCard; model: string } | null {
  for (const failure of opts.failures) {
    if (typeof failure.raw !== "string" || failure.raw.length === 0) continue;
    if (!isSalvageableFailureCode(failure.code)) continue;
    try {
      const card = parseDebriefCard(failure.raw, {
        ...opts.parseOptions,
        degradeStructuralDefects: true,
        salvagePass: true,
      });
      return { card, model: failure.model };
    } catch {
      continue; // 這張救不了（踩到紅線或格式壞掉），換下一張
    }
  }
  return null;
}

/** Strictly extracts the provider object for the semantic review hand-off. */
export function parseDebriefCandidateObject(
  raw: string,
): Record<string, unknown> {
  const parsed = JSON.parse(extractJsonObject(raw));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("debrief_not_object");
  }
  return parsed as Record<string, unknown>;
}
