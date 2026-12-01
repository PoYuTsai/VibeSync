// 回覆卡三項檢查的離線驗證（#127 規格第 6.2 節；付費真跑要 Eric 當次說「跑」）。
//
// 用便宜、快的模型（Haiku 5.5）替已經標過的回覆卡回答三個是非題：她沒約他卻自己攬下安排、吐槽她、評論她的話或兩人關係
//（定義照 11/27 研究附錄 A 的 F、B、E）。每張卡只帶對話與卡片文字，不帶 Bruce 的標記；標記只在報表時拿來比。
//
// 資料在 data/：cards.json（690 張：現在這一版 342、舊版 348）、labels.json（Bruce 的標記）、analysts.json（研究三位
// 分析員的編碼）。
//
// 下面的指令都在 repo 根目錄跑。
//
// 乾跑（不花錢、不連網、不讀金鑰、不寫檔）：
//   deno run --no-prompt --allow-read=tools/v3-card-check-eval tools/v3-card-check-eval/check.ts --tag=check-r1
//
// 真跑（旗標缺一個就拒絕；追蹤檔有未提交修改、out/<tag> 已存在也拒絕）：
//   deno run --no-prompt --allow-read --allow-env=HOME --allow-run=git \
//     --allow-write=tools/v3-card-check-eval/out --allow-net=api.anthropic.com \
//     tools/v3-card-check-eval/check.ts --tag=check-r1 \
//     --run --confirm-paid --max-calls=<乾跑印的次數> --budget-usd=<乾跑印的上限>
// 中途停下來（出錯、到上限）時，換一個 tag、加 --resume-from=<上一次的 tag> 接著跑：會往回追上一次接著誰跑、一路追到最早那次，
// 已經有有效答案的卡不再花錢（答案以流水為準，回覆寫進去、results.json 來不及更新就停掉的那張也算）。只有送出紀錄、沒留下結果的
// 卡（可能已經付費）會再送一次，乾跑先列出來、results.json 記在 resent。卡片或對話改過（編號沒變）的舊答案不沿用。
//
// 報表（不花錢、不連網、不寫檔；接著跑過只要給最後一次的 tag，會往回追）：
//   deno run --no-prompt --allow-read=tools/v3-card-check-eval tools/v3-card-check-eval/check.ts --report=check-r1
//
// 付費閘門沿用 tools/v3-card-variety-blackbox（#126）：送出前先預留上限（輸入全用快取寫入單價、輸出用 max_tokens 全滿），
// 已花費＋預留超過 --budget-usd、或到 --max-calls 就整批停；回覆有完整可信的用量才換成實際花費，沒有就保留預留額、整批停；
// 一次只能有一筆沒結算；連線失敗、不是 2xx、沒有文字都整批停；連續 3 張的回覆不合格也整批停。每一筆回覆的原文一到就寫進
// responses.jsonl（寫好才送下一筆），送出紀錄帶著那張卡請求的雜湊；results.json 開跑前先存一份、每張卡回來再存（先寫暫存檔再換
// 過去），也記下三份資料檔的雜湊；寫進檔案前一律遮掉金鑰。
import {
  estimateCostUsd,
  HAIKU_5_5_LONG_CONTEXT_PRICING,
  HAIKU_5_5_PRICING,
  type TokenPricing,
} from "../../supabase/functions/_shared/model_pricing.ts";
import {
  claimDir,
  cleanApiKey,
  createJournal,
  fetchJudge,
  judgeBreaker,
  type JudgeReply,
  orStop,
  permitCall,
  redactor,
  writeAtomic,
} from "../v3-card-variety-blackbox/run.ts";
import {
  promptChars,
  stopBeforeCall,
  TOKENS_PER_CHAR,
} from "../v3-prev-round-blackbox/run.ts";

export const MODEL = "claude-haiku-5-5";
/// 三個是非題用最低的思考量；Haiku 5.5 預設會先想一下（思考也算在 max_tokens 裡）。
export const EFFORT = "low";
/// 回覆只有三個 true／false，留給思考的空間要夠：被切斷就沒有文字、整批停。
export const MAX_TOKENS = 1024;
/// 乾跑估一般花費時，一次回覆大概用多少 output token（含思考）。
export const TYPICAL_OUTPUT_TOKENS = 200;
/// 整次 prompt 超過這麼多 token 就整次改用長 prompt 的單價（model_pricing.ts）。
export const LONG_CONTEXT_TOKENS = 100_000;
/// 過關門檻（規格 6.2 建議）：兩批都要命中的卡尷尬比例 ≥ 50%，而且打勾的卡被拿掉 ≤ 15%。
export const HIT_AWKWARD_MIN = 0.5;
export const OK_KILLED_MAX = 0.15;
/// 線上版建議的逾時（規格 6.3），報表拿第 90 百分位的耗時來比。
export const ONLINE_TIMEOUT_MS = 1500;

const ROOT = new URL("../../", import.meta.url);
const DATA = new URL("data/", import.meta.url);
export const OUT_ROOT = new URL("out/", import.meta.url);

export type Batch = "current" | "old";
export const BATCHES: readonly Batch[] = ["current", "old"];
export const BATCH_NAME: Readonly<Record<Batch, string>> = {
  current: "現在這一版",
  old: "舊版",
};
export type Label = "ok" | "awk" | "none";
export const ITEMS = [
  "selfArranging",
  "teasingHer",
  "commentingOnTalk",
] as const;
export type Item = typeof ITEMS[number];
export type Answer = Readonly<Record<Item, boolean>>;
/// 研究附錄 A 的代碼與名稱。
export const ITEM_CODE: Readonly<Record<Item, string>> = {
  selfArranging: "F",
  teasingHer: "B",
  commentingOnTalk: "E",
};
export const ITEM_NAME: Readonly<Record<Item, string>> = {
  selfArranging: "自己攬下安排",
  teasingHer: "吐槽她",
  commentingOnTalk: "評論她的話或關係",
};

export interface Line {
  readonly who: "他" | "她";
  readonly text: string;
}

export interface CheckCard {
  readonly id: string;
  readonly batch: Batch;
  readonly version: string;
  readonly question: string;
  readonly conversation: readonly Line[];
  readonly card: readonly string[];
}

// ── 資料 ────────────────────────────────────────────────────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isLines(v: unknown): v is Line[] {
  return Array.isArray(v) && v.length > 0 &&
    v.every((l) =>
      isRecord(l) && (l.who === "他" || l.who === "她") &&
      typeof l.text === "string" && l.text !== ""
    );
}

/// data/cards.json：每張卡對回它那一題的對話。格式不對、編號重複、找不到那一題就丟錯，不跑一半才發現。
export function loadCards(json: unknown): CheckCard[] {
  if (
    !isRecord(json) || !isRecord(json.questions) || !Array.isArray(json.cards)
  ) {
    throw new Error("cards.json 要有 questions 與 cards");
  }
  const questions = json.questions;
  const seen = new Set<string>();
  return json.cards.map((raw): CheckCard => {
    if (
      !isRecord(raw) || typeof raw.id !== "string" ||
      (raw.batch !== "current" && raw.batch !== "old") ||
      typeof raw.version !== "string" || typeof raw.question !== "string" ||
      !Array.isArray(raw.card) || raw.card.length === 0 ||
      !raw.card.every((m) => typeof m === "string" && m !== "")
    ) {
      throw new Error(`cards.json 有一張卡格式不對：${JSON.stringify(raw)}`);
    }
    if (seen.has(raw.id)) throw new Error(`cards.json 編號重複：${raw.id}`);
    seen.add(raw.id);
    const conversation = questions[raw.question];
    if (!isLines(conversation)) {
      throw new Error(`cards.json 找不到 ${raw.id} 那一題的對話`);
    }
    return {
      id: raw.id,
      batch: raw.batch,
      version: raw.version,
      question: raw.question,
      conversation,
      card: raw.card as string[],
    };
  });
}

/// data/labels.json：每張卡都要有標記，多的、少的、看不懂的都丟錯。
export function loadLabels(
  json: unknown,
  cards: readonly CheckCard[],
): Map<string, Label> {
  if (!isRecord(json) || !isRecord(json.labels)) {
    throw new Error("labels.json 要有 labels");
  }
  const labels = new Map<string, Label>();
  for (const [id, label] of Object.entries(json.labels)) {
    if (label !== "ok" && label !== "awk" && label !== "none") {
      throw new Error(`labels.json 的 ${id} 看不懂：${label}`);
    }
    labels.set(id, label);
  }
  const ids = new Set(cards.map((c) => c.id));
  if (
    labels.size !== ids.size || ![...labels.keys()].every((id) => ids.has(id))
  ) {
    throw new Error("labels.json 的卡跟 cards.json 對不起來");
  }
  return labels;
}

/// data/analysts.json：研究分析員的編碼（F、B、E 的字母組合）換成三項是非。
export function loadAnalysts(
  json: unknown,
  cards: readonly CheckCard[],
): Map<string, Map<string, Answer>> {
  if (!isRecord(json) || !isRecord(json.analysts)) {
    throw new Error("analysts.json 要有 analysts");
  }
  const ids = new Set(cards.map((c) => c.id));
  const out = new Map<string, Map<string, Answer>>();
  for (const [name, codes] of Object.entries(json.analysts)) {
    if (!isRecord(codes)) throw new Error(`analysts.json 的 ${name} 格式不對`);
    const answers = new Map<string, Answer>();
    for (const [id, code] of Object.entries(codes)) {
      if (!ids.has(id) || typeof code !== "string" || !/^F?B?E?$/.test(code)) {
        throw new Error(`analysts.json 的 ${name}／${id} 看不懂`);
      }
      answers.set(id, {
        selfArranging: code.includes("F"),
        teasingHer: code.includes("B"),
        commentingOnTalk: code.includes("E"),
      });
    }
    out.set(name, answers);
  }
  return out;
}

/// 現在這一版由 coder1、coder2 分類，舊版由 coderOld 分類（11/27 研究）。
export const ANALYSTS_OF: Readonly<Record<Batch, readonly string[]>> = {
  current: ["coder1", "coder2"],
  old: ["coderOld"],
};

// ── 提示詞與請求 ──────────────────────────────────────────────────────────────

/// 提示詞裡的例子（卡片那一句）。都是另外寫的：Codex 主審第 1 輪發現原本照研究附錄 A 抄的例子跟受測的卡重疊（第 1 題那句有
/// 10 張幾乎一字不差），Bruce 2026-12-01 決定換掉。check_test.ts 確認每一句跟 690 張卡最長的共同片段都不到 5 個字。
export const CHECK_EXAMPLES: readonly string[] = [
  "那下個月一起去墾丁 我先找好教練",
  "所以你說的早點睡 是指天亮前嗎",
  "跟你聊天時間過好快",
  "我們好像越來越有默契了",
];

/// 三個是非題（規格 6.1，定義照研究附錄 A 的 F、B、E；例子見 CHECK_EXAMPLES）。
export const CHECK_SYSTEM = [
  "你是回覆卡的檢查員。每一題會給你一段聊天的最後幾則（「他」是使用者，「她」是他在聊的人），和一張「他」準備傳給「她」的回覆卡（拆成好幾則時用「⏎」隔開）。",
  "只看這張卡做了什麼，回答下面三個是非題，不用評好壞。",
  "",
  "1. selfArranging（自己攬下安排）：她沒有約他，卡片卻說要帶她去、陪她去、幫她排，或問她哪天、什麼時段要去（暗示他會一起），或提議兩人一起做。她自己約他、問他要不要一起的時候，不算。",
  `   例：她說想學衝浪 →「${CHECK_EXAMPLES[0]}」是。`,
  "2. teasingHer（吐槽她）：玩笑的對象是她本人的言行：點破她說的跟做的矛盾、表示不太相信她、揶揄她的邏輯或決心。",
  `   例：她說要早點睡，結果還在打電動 →「${CHECK_EXAMPLES[1]}」是。`,
  "3. commentingOnTalk（評論她的話或關係）：卡片談的是她剛剛那句話、這段對話或兩人關係本身，而不是她講的那件事。",
  `   例：「${CHECK_EXAMPLES[2]}」「${CHECK_EXAMPLES[3]}」是。`,
  "",
  '拿不定的時候答 false。只回 JSON：{"selfArranging": true 或 false, "teasingHer": true 或 false, "commentingOnTalk": true 或 false}。',
].join("\n");

export const CHECK_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "object",
  properties: {
    selfArranging: { type: "boolean" },
    teasingHer: { type: "boolean" },
    commentingOnTalk: { type: "boolean" },
  },
  required: [...ITEMS],
  additionalProperties: false,
};

/// 送給模型的只有對話與卡片文字：用不到的欄位（例如標記）就算混進來也不會出現在請求裡。
export function checkUserPrompt(
  card: Pick<CheckCard, "conversation" | "card">,
): string {
  const lines = card.conversation.map((l) => `${l.who}：${l.text}`).join("\n");
  return `聊天的最後幾則：\n${lines}\n\n回覆卡：\n${card.card.join("⏎")}`;
}

export function checkRequestBody(
  card: Pick<CheckCard, "conversation" | "card">,
): Record<string, unknown> {
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: [{
      type: "text",
      text: CHECK_SYSTEM,
      cache_control: { type: "ephemeral" },
    }],
    messages: [{ role: "user", content: checkUserPrompt(card) }],
    output_config: {
      effort: EFFORT,
      format: { type: "json_schema", schema: CHECK_SCHEMA },
    },
  };
}

/// 這一版的檢查設定（模型、思考量、上限、提示詞、格式）的雜湊：接著跑、合併報表時要一樣才算同一個檢查。
export async function checkVersion(): Promise<string> {
  return await sha256Hex(
    JSON.stringify({
      model: MODEL,
      effort: EFFORT,
      maxTokens: MAX_TOKENS,
      system: CHECK_SYSTEM,
      schema: CHECK_SCHEMA,
      user: checkUserPrompt({
        conversation: [{ who: "她", text: "（範例）" }],
        card: ["（範例）"],
      }),
    }),
  );
}

/// 一張卡實際送出去的請求（含新舊批）的雜湊：記在送出紀錄與結果裡，接著跑、出報表時跟現在的資料比，卡片或對話改過（編號沒變）
/// 的舊答案就不沿用（Codex 主審第 1 輪 P2-3）。
export async function cardRequestSha256(
  card: Pick<CheckCard, "batch" | "conversation" | "card">,
): Promise<string> {
  return await sha256Hex(
    JSON.stringify({ batch: card.batch, body: checkRequestBody(card) }),
  );
}

export async function requestHashes(
  cards: readonly CheckCard[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const card of cards) out.set(card.id, await cardRequestSha256(card));
  return out;
}

/// 回覆要剛好是三個 true／false 的 JSON；包了一層 ```json 也收。其他都不合格（回 null）。
export function parseCheck(text: string): Answer | null {
  const body = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1");
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (
    keys.length !== ITEMS.length ||
    !ITEMS.every((item) => typeof value[item] === "boolean")
  ) return null;
  return {
    selfArranging: value.selfArranging as boolean,
    teasingHer: value.teasingHer as boolean,
    commentingOnTalk: value.commentingOnTalk as boolean,
  };
}

export function hitAny(answer: Answer): boolean {
  return ITEMS.some((item) => answer[item]);
}

// ── 付費閘門 ──────────────────────────────────────────────────────────────────

export function pricingFor(promptTokens: number): TokenPricing {
  return promptTokens > LONG_CONTEXT_TOKENS
    ? HAIKU_5_5_LONG_CONTEXT_PRICING
    : HAIKU_5_5_PRICING;
}

/// 保守預留：輸入全用快取寫入單價、輸出用 max_tokens 全滿（跟 #126 同一條規則，換成 Haiku 5.5 的單價）。
export function checkReservationUsd(
  chars: number,
  maxTokens: number,
  tokensPerChar: number = TOKENS_PER_CHAR,
): number {
  const input = Math.ceil(chars * tokensPerChar);
  const pricing = pricingFor(input);
  return (input * pricing.cacheWritePerMTok +
    maxTokens * pricing.outputPerMTok) / 1_000_000;
}

export interface ProviderCall {
  model: string;
  status: number | "BLOCKED";
  sent: boolean;
  reservationUsd: number;
  actualUsd: number | null;
  usage: Record<string, number> | null;
  stopReason?: string | null;
}

/// 跟 tools/v3-card-variety-blackbox 的 createGate 同一套規則（介面也一樣，permitCall 直接沿用），單價換成 Haiku 5.5：
/// 送出前先預留，到次數或預算上限就整批停；回來有完整可信的用量才換成實際花費，沒有就保留預留額、整批停；一次只能有一筆沒結算。
export function createCheckGate(
  limits: { readonly maxCalls: number; readonly budgetUsd: number },
) {
  let spentUsd = 0;
  let calls = 0;
  let stopped = false;
  let unsettled = false;
  let tokensPerChar = TOKENS_PER_CHAR;
  return {
    stopped: () => stopped,
    stop: () => {
      stopped = true;
    },
    totals: () => ({ calls, spentUsd, tokensPerChar }),
    reserve: (chars: number, maxTokens: number) => {
      const reservation = checkReservationUsd(chars, maxTokens, tokensPerChar);
      if (
        unsettled || stopBeforeCall({
          stopped,
          calls,
          maxCalls: limits.maxCalls,
          spentUsd,
          reservationUsd: reservation,
          budgetUsd: limits.budgetUsd,
        })
      ) {
        stopped = true;
        return null;
      }
      calls++;
      spentUsd += reservation;
      unsettled = true;
      return { reservation, seq: calls };
    },
    settle: (
      call: ProviderCall,
      reservation: number,
      chars: number,
      usage: Record<string, number> | null,
    ) => {
      if (!usage) {
        stopped = true;
        return;
      }
      unsettled = false;
      call.usage = usage;
      const input = usage.inputTokens + usage.cacheReadInputTokens +
        usage.cacheCreationInputTokens;
      call.actualUsd = estimateCostUsd(
        {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadInputTokens: usage.cacheReadInputTokens,
          cacheCreationInputTokens: usage.cacheCreationInputTokens,
        },
        pricingFor(input),
      );
      spentUsd += call.actualUsd - reservation;
      tokensPerChar = Math.max(tokensPerChar, input / Math.max(1, chars));
    },
  };
}

export type CheckGate = ReturnType<typeof createCheckGate>;

// ── 乾跑估價 ──────────────────────────────────────────────────────────────────

export interface RunEstimate {
  readonly calls: number;
  readonly typicalUsd: number;
  readonly upperBoundUsd: number;
  /// 建議的 --budget-usd：一般估價加上最大一次預留，再留五成，進位到 0.5，至少 1（跟 #126 同一條規則）。
  readonly suggestedBudgetUsd: number;
}

/// 一般：系統提示詞第一次寫快取、之後讀快取（Haiku 5.5 的提示詞不到可以快取的長度時，實際會比這個多一點點），卡片那段用一般
/// input 單價，output 約 TYPICAL_OUTPUT_TOKENS。上限：每次都用 checkReservationUsd（不快取、output 全滿）。
export function estimateRun(cards: readonly CheckCard[]): RunEstimate {
  let typical = 0;
  let upper = 0;
  let largest = 0;
  for (const [i, card] of cards.entries()) {
    const chars = promptChars(checkRequestBody(card));
    const systemTokens = Math.ceil(chars.system * TOKENS_PER_CHAR);
    typical += estimateCostUsd({
      inputTokens: Math.ceil(chars.user * TOKENS_PER_CHAR),
      outputTokens: TYPICAL_OUTPUT_TOKENS,
      cacheReadInputTokens: i === 0 ? 0 : systemTokens,
      cacheCreationInputTokens: i === 0 ? systemTokens : 0,
    }, HAIKU_5_5_PRICING);
    const reservation = checkReservationUsd(
      chars.system + chars.user,
      MAX_TOKENS,
    );
    upper += reservation;
    largest = Math.max(largest, reservation);
  }
  return {
    calls: cards.length,
    typicalUsd: typical,
    upperBoundUsd: upper,
    suggestedBudgetUsd: cards.length === 0
      ? 1
      : Math.max(1, Math.ceil(((typical + largest) * 1.5) * 2) / 2),
  };
}

// ── 真跑 ──────────────────────────────────────────────────────────────────────

export type CheckStatus =
  | "OK"
  | "INVALID_CONTENT"
  | "CONNECTION_FAILED"
  | "HTTP_ERROR"
  | "INVALID_REPLY"
  | "NOT_RUN_CAP_OR_STOP"
  | "DONE_EARLIER";

export interface CheckResult {
  readonly id: string;
  readonly batch: Batch;
  status: CheckStatus;
  answer: Answer | null;
  /// 這次送出去的請求的雜湊（cardRequestSha256）；沒送就是 null。
  requestSha256: string | null;
  /// 從送出到拿到整個回覆的毫秒數。
  ms: number | null;
  httpStatus: number | "BLOCKED" | null;
  stopReason: string | null;
  usage: Record<string, number> | null;
  reservationUsd: number | null;
  actualUsd: number | null;
}

type Journal = ReturnType<typeof createJournal>;

export interface RunDeps {
  readonly cards: readonly CheckCard[];
  /// 之前的 tag 已經有答案的卡：這次不送。
  readonly done: ReadonlySet<string>;
  readonly gate: CheckGate;
  readonly requests: Pick<Journal, "append">;
  readonly responses: Pick<Journal, "append" | "flush">;
  readonly send: (body: Record<string, unknown>) => Promise<JudgeReply>;
  /// 每張卡回來就整份存一次。
  readonly save: (results: readonly CheckResult[]) => Promise<void>;
  readonly now: () => number;
}

function notRun(card: CheckCard, status: CheckStatus): CheckResult {
  return {
    id: card.id,
    batch: card.batch,
    status,
    answer: null,
    requestSha256: null,
    ms: null,
    httpStatus: null,
    stopReason: null,
    usage: null,
    reservationUsd: null,
    actualUsd: null,
  };
}

/// 還沒送之前的結果：之前已經有答案的記 DONE_EARLIER（答案在來源 tag 的流水裡），其他記還沒跑。
export function initialResults(
  cards: readonly CheckCard[],
  done: ReadonlySet<string>,
): CheckResult[] {
  return cards.map((card) =>
    notRun(card, done.has(card.id) ? "DONE_EARLIER" : "NOT_RUN_CAP_OR_STOP")
  );
}

/// 一張接一張送。送之前過閘門（等前一筆的回覆落盤、預留、把這一筆連同請求的雜湊記進流水），回來先結算、把原文寫進
/// responses.jsonl，再整份存 results。連線失敗、不是 2xx、沒有文字都整批停；連續 3 張回覆不合格（模型沒照格式）也整批停，不再
/// 白花錢。
export async function runChecks(deps: RunDeps): Promise<CheckResult[]> {
  const results = initialResults(deps.cards, deps.done);
  const invalidStreak = judgeBreaker();
  for (const [i, card] of deps.cards.entries()) {
    if (deps.done.has(card.id) || deps.gate.stopped()) continue;
    const body = checkRequestBody(card);
    const requestSha256 = await cardRequestSha256(card);
    const chars = promptChars(body);
    const total = chars.system + chars.user;
    const held = await permitCall(deps.gate, {
      requests: deps.requests,
      responses: deps.responses,
    }, {
      chars: total,
      maxTokens: MAX_TOKENS,
      entry: { id: card.id, requestSha256 },
    });
    if (!held) continue;
    const call: ProviderCall = {
      model: MODEL,
      status: "BLOCKED",
      sent: true,
      reservationUsd: held.reservation,
      actualUsd: null,
      usage: null,
    };
    const started = deps.now();
    // fetchJudge 本身不丟錯；萬一丟了（例如換了別的 send），照 #126 的做法整批停、記下 failed，再往外丟。
    const reply = await orStop(
      deps.gate,
      deps.requests,
      { seq: held.seq, id: card.id },
      () => deps.send(body),
    );
    const ms = deps.now() - started;
    call.status = reply.status;
    call.stopReason = reply.stopReason;
    // 有可信的用量就照實結算，沒有就保留預留額、整批停。
    deps.gate.settle(call, held.reservation, total, reply.usage);
    if (reply.error !== null) deps.gate.stop();
    const answer = reply.raw === null ? null : parseCheck(reply.raw);
    await deps.responses.append({
      seq: held.seq,
      id: card.id,
      model: MODEL,
      status: reply.status,
      stopReason: reply.stopReason,
      usage: reply.usage,
      ms,
      text: reply.raw,
    });
    results[i] = {
      id: card.id,
      batch: card.batch,
      status: reply.error ?? (answer === null ? "INVALID_CONTENT" : "OK"),
      answer,
      requestSha256,
      ms,
      httpStatus: reply.status,
      stopReason: reply.stopReason,
      usage: reply.usage,
      reservationUsd: held.reservation,
      actualUsd: call.actualUsd,
    };
    await deps.requests.append({
      seq: held.seq,
      id: card.id,
      phase: reply.error === null ? "done" : "failed",
      status: reply.status,
      ...(reply.error === null ? {} : { error: reply.error }),
      ...(reply.error === null && answer === null
        ? { check: "INVALID_CONTENT" }
        : {}),
      actualUsd: call.actualUsd,
    });
    await deps.save(results);
    if (reply.error === null && invalidStreak(answer !== null)) {
      deps.gate.stop();
    }
  }
  return results;
}

/// results.json 的內容：檢查設定的雜湊、commit、跑的時候三份資料檔的雜湊、接著誰跑、這次重送了哪些只有送出紀錄的卡，與每張卡
/// 的結果。答案以流水（requests.jsonl、responses.jsonl）為準，這份是方便看的整理。
export interface ResultsFile {
  readonly tool: "v3-card-check-eval";
  readonly model: string;
  readonly version: string;
  readonly head: string;
  readonly tag: string;
  readonly resumeFrom: readonly string[];
  readonly startedAt: string;
  readonly dataSha256: DataVersions;
  /// 之前送出過、卻沒留下結果（可能已經付費）的卡，這次又送了一次。
  readonly resent: readonly string[];
  readonly cards: readonly CheckResult[];
}

/// 三份資料檔的 sha256。
export interface DataVersions {
  readonly cards: string;
  readonly labels: string;
  readonly analysts: string;
}

function isResultsFile(v: unknown): v is ResultsFile {
  return isRecord(v) && v.tool === "v3-card-check-eval" &&
    typeof v.model === "string" && typeof v.version === "string" &&
    typeof v.tag === "string" && Array.isArray(v.resumeFrom) &&
    v.resumeFrom.every((t) => typeof t === "string") &&
    isRecord(v.dataSha256) && Array.isArray(v.resent) &&
    Array.isArray(v.cards);
}

export interface RecorderIo {
  readonly writeTextFile: (
    url: URL,
    text: string,
    options?: { append?: boolean },
  ) => Promise<void>;
  readonly rename: (from: URL, to: URL) => Promise<void>;
}

/// 這次的紀錄檔：兩份流水與 results.json。寫進檔案之前一律遮掉這次的金鑰（回覆原文、錯誤、結果都一樣）。
export function createRunRecorder(args: {
  readonly outDir: URL;
  readonly apiKey: string;
  readonly onJournalError: () => void;
  readonly io?: RecorderIo;
}) {
  const io = args.io ?? Deno;
  const redact = redactor(args.apiKey);
  const journal = (name: string) =>
    createJournal(new URL(name, args.outDir), args.onJournalError, io, redact);
  return {
    requests: journal("requests.jsonl"),
    responses: journal("responses.jsonl"),
    save: (file: ResultsFile) =>
      writeAtomic(
        new URL("results.json", args.outDir),
        redact(JSON.stringify(file, null, 1)),
        io,
      ),
  };
}

// ── 讀回之前跑過的（接著跑、報表）─────────────────────────────────────────────

/// 一次呼叫的結果（從流水讀回來）：UNKNOWN＝有送出紀錄、沒有回覆也沒有失敗紀錄（中途停掉；可能已經付費）。
export type CallOutcome =
  | "OK"
  | "INVALID_CONTENT"
  | "HTTP_ERROR"
  | "INVALID_REPLY"
  | "CONNECTION_FAILED"
  | "UNKNOWN";

export interface CallRecord {
  readonly tag: string;
  readonly seq: number;
  readonly id: string;
  readonly requestSha256: string | null;
  readonly reservationUsd: number | null;
  readonly outcome: CallOutcome;
  readonly answer: Answer | null;
  readonly ms: number | null;
  readonly usage: Record<string, number> | null;
  /// 有可信的用量才有；沒有就是預留額還留著（未結算）。
  readonly actualUsd: number | null;
}

/// 一行一筆的流水；寫到一半就停掉的那一行（不是完整的 JSON 物件）跳過、記數。
export function parseJournal(
  text: string,
): { readonly entries: Record<string, unknown>[]; readonly broken: number } {
  const entries: Record<string, unknown>[] = [];
  let broken = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const value = JSON.parse(line);
      if (isRecord(value)) entries.push(value);
      else broken++;
    } catch {
      broken++;
    }
  }
  return { entries, broken };
}

function usageOf(raw: unknown): Record<string, number> | null {
  if (!isRecord(raw)) return null;
  const keys = [
    "inputTokens",
    "outputTokens",
    "cacheReadInputTokens",
    "cacheCreationInputTokens",
  ];
  return keys.every((k) =>
      typeof raw[k] === "number" && Number.isFinite(raw[k] as number) &&
      (raw[k] as number) >= 0
    )
    ? Object.fromEntries(keys.map((k) => [k, raw[k] as number]))
    : null;
}

export function costOf(usage: Record<string, number>): number {
  const input = usage.inputTokens + usage.cacheReadInputTokens +
    usage.cacheCreationInputTokens;
  return estimateCostUsd({
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadInputTokens: usage.cacheReadInputTokens,
    cacheCreationInputTokens: usage.cacheCreationInputTokens,
  }, pricingFor(input));
}

/// 把一個 tag 的兩份流水對成一筆一筆的呼叫（照 seq）。答案以 responses.jsonl 為準：回覆寫進去之後、results.json 來不及更新就停掉
/// 的那一張，這裡照樣找得回來（Codex 主審第 1 輪 P2-2）。
export function callsFromJournals(
  tag: string,
  requestsText: string,
  responsesText: string,
): { readonly calls: CallRecord[]; readonly broken: number } {
  const requests = parseJournal(requestsText);
  const responses = parseJournal(responsesText);
  const bySeq = new Map<number, {
    send?: Record<string, unknown>;
    failed?: Record<string, unknown>;
    response?: Record<string, unknown>;
  }>();
  const slot = (seq: number) => {
    if (!bySeq.has(seq)) bySeq.set(seq, {});
    return bySeq.get(seq)!;
  };
  for (const entry of requests.entries) {
    if (typeof entry.seq !== "number") continue;
    if (entry.phase === "send") slot(entry.seq).send = entry;
    else if (entry.phase === "failed") slot(entry.seq).failed = entry;
  }
  for (const entry of responses.entries) {
    if (typeof entry.seq === "number") slot(entry.seq).response = entry;
  }
  const calls: CallRecord[] = [];
  for (
    const [seq, { send, failed, response }] of [...bySeq].sort((a, b) =>
      a[0] - b[0]
    )
  ) {
    const id = send?.id ?? response?.id;
    if (typeof id !== "string") continue;
    const text = typeof response?.text === "string" ? response.text : null;
    const answer = text === null ? null : parseCheck(text);
    const usage = usageOf(response?.usage);
    const failedCode = typeof failed?.error === "string" ? failed.error : null;
    let outcome: CallOutcome;
    if (response) {
      if (response.status === 200 && answer) outcome = "OK";
      else if (response.status === 200 && text !== null) {
        outcome = "INVALID_CONTENT";
      } else if (
        failedCode === "HTTP_ERROR" || failedCode === "INVALID_REPLY"
      ) {
        outcome = failedCode;
      } else outcome = response.status === 200 ? "INVALID_REPLY" : "HTTP_ERROR";
    } else outcome = failed ? "CONNECTION_FAILED" : "UNKNOWN";
    calls.push({
      tag,
      seq,
      id,
      requestSha256: typeof send?.requestSha256 === "string"
        ? send.requestSha256
        : null,
      reservationUsd: typeof send?.reservation === "number"
        ? send.reservation
        : null,
      outcome,
      answer: outcome === "OK" ? answer : null,
      ms: typeof response?.ms === "number" ? response.ms : null,
      usage,
      actualUsd: usage ? costOf(usage) : null,
    });
  }
  return { calls, broken: requests.broken + responses.broken };
}

export interface LoadedRun {
  readonly tag: string;
  readonly file: ResultsFile;
  readonly calls: readonly CallRecord[];
  /// 流水裡寫到一半的行數。
  readonly broken: number;
}

export interface ReaderIo {
  readonly readTextFile: (url: URL) => Promise<string>;
}

async function readOr(io: ReaderIo, url: URL, fallback: string) {
  try {
    return await io.readTextFile(url);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return fallback;
    throw error;
  }
}

/// 讀一個 tag：results.json 一定要在（不然不知道是哪一版的檢查），兩份流水沒有就當空的（那次還沒送出任何一筆）。
export async function loadRun(
  tag: string,
  io: ReaderIo = Deno,
): Promise<LoadedRun> {
  const dir = tagDir(tag);
  let file: unknown;
  try {
    file = JSON.parse(await io.readTextFile(new URL("results.json", dir)));
  } catch {
    throw new Error(
      `讀不到 out/${tag}/results.json（tag 打錯，或那次還沒開始跑）`,
    );
  }
  if (!isResultsFile(file) || file.tag !== tag) {
    throw new Error(`out/${tag}/results.json 不是這支工具這個 tag 的結果`);
  }
  file.resumeFrom.forEach(tagDir);
  const { calls, broken } = callsFromJournals(
    tag,
    await readOr(io, new URL("requests.jsonl", dir), ""),
    await readOr(io, new URL("responses.jsonl", dir), ""),
  );
  return { tag, file, calls, broken };
}

/// 從給的 tag 往回追它接著誰跑（results.json 的 resumeFrom），一路追到最早那次：去重、繞成一圈就丟錯。回傳的順序是先跑的在前
///（Codex 主審第 1 輪 P2-1：A、B、C 連續接著跑時，C 只給 B 也找得到 A 的答案）。
export async function resolveRuns(
  tags: readonly string[],
  load: (tag: string) => Promise<LoadedRun>,
): Promise<LoadedRun[]> {
  const loaded = new Map<string, LoadedRun>();
  const order: LoadedRun[] = [];
  const visit = async (tag: string, path: readonly string[]) => {
    if (path.includes(tag)) {
      throw new Error(
        `接著跑的來源繞成一圈：${[...path, tag].join(" → ")}`,
      );
    }
    if (loaded.has(tag)) return;
    const run = await load(tag);
    for (const parent of run.file.resumeFrom) {
      await visit(parent, [...path, tag]);
    }
    loaded.set(tag, run);
    order.push(run);
  };
  for (const tag of tags) await visit(tag, []);
  return order;
}

export interface Collected {
  /// 每張卡第一個有效答案（先跑的在前、同一次照 seq），請求的雜湊要跟現在的資料一樣。
  readonly answers: ReadonlyMap<string, CallRecord>;
  /// 這次選的卡的每一次呼叫（含失敗、重送、沒留下結果的）。
  readonly calls: readonly CallRecord[];
  /// 只有送出紀錄、沒有結果，也沒有別的有效答案的卡：接著跑會再送一次（照實標出來）。
  readonly unknown: readonly string[];
  /// 只有舊答案、但卡片或對話改過（請求的雜湊不同）的卡：不沿用。
  readonly stale: readonly string[];
  readonly broken: number;
}

/// 幾次的結果合在一起：檢查設定（模型、提示詞、格式）不一樣就丟錯；每張卡以第一個有效、而且請求跟現在的資料一樣的答案為準。
export function collectRuns(
  runs: readonly LoadedRun[],
  cards: readonly CheckCard[],
  hashes: ReadonlyMap<string, string>,
  version: string,
): Collected {
  const ids = new Set(cards.map((c) => c.id));
  for (const run of runs) {
    if (run.file.version !== version || run.file.model !== MODEL) {
      throw new Error(
        `out/${run.tag} 用的檢查設定跟現在不一樣（模型或提示詞改過），不能混在一起算`,
      );
    }
  }
  const answers = new Map<string, CallRecord>();
  const calls: CallRecord[] = [];
  const stale = new Set<string>();
  const unknown = new Set<string>();
  for (const run of runs) {
    for (const call of run.calls) {
      if (!ids.has(call.id)) continue;
      calls.push(call);
      if (call.outcome === "OK") {
        if (call.requestSha256 !== hashes.get(call.id)) stale.add(call.id);
        else if (!answers.has(call.id)) answers.set(call.id, call);
      } else if (call.outcome === "UNKNOWN") unknown.add(call.id);
    }
  }
  const open = (set: Set<string>) =>
    cards.map((c) => c.id).filter((id) => set.has(id) && !answers.has(id));
  return {
    answers,
    calls,
    unknown: open(unknown),
    stale: open(stale),
    broken: runs.reduce((sum, run) => sum + run.broken, 0),
  };
}

// ── 報表 ──────────────────────────────────────────────────────────────────────

/// Cohen's kappa（兩邊的是非判斷一不一致；1 是完全一致）。兩邊都只有一種答案時沒有意義，回 null。
export function cohenKappa(
  a: readonly boolean[],
  b: readonly boolean[],
): number | null {
  if (a.length !== b.length) throw new Error("兩邊張數不一樣");
  const n = a.length;
  if (n === 0) return null;
  const agree = a.filter((x, i) => x === b[i]).length / n;
  const pa = a.filter(Boolean).length / n;
  const pb = b.filter(Boolean).length / n;
  const chance = pa * pb + (1 - pa) * (1 - pb);
  return chance === 1 ? null : (agree - chance) / (1 - chance);
}

/// 中位數：張數是偶數時取中間兩個的平均（Codex 主審第 1 輪 P3）。
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/// 第 p 百分位（最近名次法：排序後第 ⌈p×n⌉ 個）。
export function percentile(
  values: readonly number[],
  p: number,
): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

export interface HitStats {
  readonly cards: number;
  readonly hits: number;
  readonly hitAwkward: number;
  readonly hitOk: number;
  readonly okCards: number;
  readonly okHit: number;
}

/// 命中幾張、命中的卡裡幾張尷尬與打勾、打勾的卡被命中（會被拿掉）幾張。
export function hitStats(
  ids: readonly string[],
  hit: (id: string) => boolean,
  labels: ReadonlyMap<string, Label>,
): HitStats {
  const hits = ids.filter(hit);
  const okCards = ids.filter((id) => labels.get(id) === "ok");
  return {
    cards: ids.length,
    hits: hits.length,
    hitAwkward: hits.filter((id) => labels.get(id) === "awk").length,
    hitOk: hits.filter((id) => labels.get(id) === "ok").length,
    okCards: okCards.length,
    okHit: okCards.filter(hit).length,
  };
}

export function passes(stats: HitStats): boolean {
  return stats.hits > 0 && stats.okCards > 0 &&
    stats.hitAwkward / stats.hits >= HIT_AWKWARD_MIN &&
    stats.okHit / stats.okCards <= OK_KILLED_MAX;
}

function pct(part: number, whole: number): string {
  return whole === 0 ? "—" : `${Math.round((100 * part) / whole)}%`;
}

function kappaText(k: number | null): string {
  return k === null ? "—" : k.toFixed(2);
}

function seconds(ms: number | null): string {
  return ms === null ? "—" : `${(ms / 1000).toFixed(2)} 秒`;
}

function dollars(usd: number, digits = 4): string {
  return `$${usd.toFixed(digits)}`;
}

function statsRow(name: string, s: HitStats, agreement: string): string {
  return `| ${name} | ${s.hits}（${pct(s.hits, s.cards)}） | ${
    pct(s.hitAwkward, s.hits)
  } | ${pct(s.hitOk, s.hits)} | ${s.okHit}／${s.okCards}（${
    pct(s.okHit, s.okCards)
  }） | ${agreement} |`;
}

const OUTCOME_NAME: Readonly<Record<CallOutcome, string>> = {
  OK: "有效答案",
  INVALID_CONTENT: "回覆不合格",
  HTTP_ERROR: "不是 2xx",
  INVALID_REPLY: "沒有文字",
  CONNECTION_FAILED: "連線失敗",
  UNKNOWN: "只有送出紀錄、沒留下結果",
};

export interface ReportInput {
  /// 照先後排的 tag（給最後一個就會往回追到最早那次）。
  readonly tags: readonly string[];
  readonly version: string;
  readonly cards: readonly CheckCard[];
  readonly collected: Collected;
  readonly labels: ReadonlyMap<string, Label>;
  readonly analysts: ReadonlyMap<string, ReadonlyMap<string, Answer>>;
  /// 現在這三份資料檔的雜湊，與每一次跑的時候記下來的（Codex 主審第 1 輪 P2-3：報表不悄悄換用另一份基準）。
  readonly dataNow: DataVersions;
  readonly dataAtRun: readonly {
    readonly tag: string;
    readonly data: DataVersions;
  }[];
}

/// 報表：每一批的命中、命中的卡裡尷尬與打勾的比例、打勾的卡被拿掉的比例、跟研究分析員的一致度；耗時與花費分成「每張卡第一個
/// 有效答案」與「所有呼叫」兩份（Codex 主審第 1 輪 P2-4）。一批還沒答完就只列數字、不判那一批（P2-5）；全部的卡都有答案才下結論。
export function renderReport(input: ReportInput): string {
  const { cards, collected, labels, analysts } = input;
  const { answers } = collected;
  const lines: string[] = [];
  const answered = cards.filter((c) => answers.has(c.id));
  const missing = cards.length - answered.length;
  lines.push(`# 回覆卡三項檢查：離線驗證報表`);
  lines.push("");
  lines.push(
    `- 結果：${
      input.tags.map((t) => `out/${t}`).join(" → ")
    }（照先後）；模型 \`${MODEL}\`（思考量 ${EFFORT}），檢查設定 \`${
      input.version.slice(0, 12)
    }\`。`,
  );
  const short = (sha: string) => sha.slice(0, 12);
  lines.push(
    `- 資料：cards.json \`${short(input.dataNow.cards)}\`、labels.json \`${
      short(input.dataNow.labels)
    }\`、analysts.json \`${short(input.dataNow.analysts)}\`。`,
  );
  for (const { tag, data } of input.dataAtRun) {
    const changed = (["cards", "labels", "analysts"] as const).filter((k) =>
      data[k] !== input.dataNow[k]
    );
    if (changed.length > 0) {
      lines.push(
        `- **out/${tag} 跑的時候 ${
          changed.map((k) => `${k}.json`).join("、")
        } 跟現在不一樣**：標記與分析員用的是現在這份；卡片或對話改過的答案不沿用（見下一行）。`,
      );
    }
  }
  if (collected.stale.length > 0) {
    lines.push(
      `- 卡片或對話改過、舊答案不沿用的：${collected.stale.length} 張（${
        collected.stale.join("、")
      }），算成沒有答案。`,
    );
  }
  if (collected.unknown.length > 0) {
    lines.push(
      `- 只有送出紀錄、沒留下結果的（中途停掉，可能已經付費）：${collected.unknown.length} 張（${
        collected.unknown.join("、")
      }），算成沒有答案；接著跑會再送一次。`,
    );
  }
  if (collected.broken > 0) {
    lines.push(`- 流水裡寫到一半的行：${collected.broken} 行（跳過）。`);
  }
  lines.push(
    `- 有答案 ${answered.length}／${cards.length} 張${
      missing > 0 ? `；**還有 ${missing} 張沒有答案，門檻先不判**` : ""
    }。`,
  );
  lines.push(
    `- 門檻（規格 6.2）：兩批都要「命中的卡裡尷尬 ≥ ${
      HIT_AWKWARD_MIN * 100
    }%，而且打勾的卡被拿掉 ≤ ${
      OK_KILLED_MAX * 100
    }%」。命中＝三項任一項是 true（線上版會拿掉這張）。`,
  );
  const verdicts: boolean[] = [];
  for (const batch of BATCHES) {
    const all = cards.filter((c) => c.batch === batch);
    if (all.length === 0) continue;
    const ids = all.filter((c) => answers.has(c.id)).map((c) => c.id);
    const open = all.length - ids.length;
    const answer = (id: string) => answers.get(id)!.answer!;
    const coders = ANALYSTS_OF[batch].filter((name) => analysts.has(name));
    const agreement = (pick: (a: Answer) => boolean) =>
      coders.map((name) => {
        const theirs = analysts.get(name)!;
        const pair = ids.filter((id) => theirs.has(id));
        return `${name} ${
          kappaText(
            cohenKappa(
              pair.map((id) => pick(answer(id))),
              pair.map((id) => pick(theirs.get(id)!)),
            ),
          )
        }`;
      }).join("、") || "—";
    const allIds = all.map((c) => c.id);
    lines.push("");
    lines.push(
      `## ${
        BATCH_NAME[batch]
      }（共 ${all.length} 張、有答案 ${ids.length} 張；這一批尷尬 ${
        pct(allIds.filter((id) => labels.get(id) === "awk").length, all.length)
      }、打勾 ${
        pct(allIds.filter((id) => labels.get(id) === "ok").length, all.length)
      }）`,
    );
    lines.push("");
    lines.push(
      "| 項目 | 命中 | 命中的卡裡尷尬 | 命中的卡裡打勾 | 打勾的卡被拿掉 | 跟研究分析員的一致度（kappa） |",
    );
    lines.push("|---|---|---|---|---|---|");
    for (const item of ITEMS) {
      lines.push(statsRow(
        `${ITEM_CODE[item]} ${ITEM_NAME[item]}`,
        hitStats(ids, (id) => answer(id)[item], labels),
        agreement((a) => a[item]),
      ));
    }
    const any = hitStats(ids, (id) => hitAny(answer(id)), labels);
    lines.push(statsRow("**任一項（會拿掉）**", any, agreement(hitAny)));
    if (coders.length > 0) {
      const theirs = coders.map((name) => analysts.get(name)!);
      const reference = hitStats(
        ids.filter((id) => theirs.every((t) => t.has(id))),
        (id) => theirs.some((t) => hitAny(t.get(id)!)),
        labels,
      );
      lines.push(statsRow(
        `研究分析員（${coders.join("或")}任一項，參考）`,
        reference,
        "—",
      ));
    }
    lines.push("");
    if (open > 0) {
      lines.push(
        `這一批：還沒答完（還有 ${open} 張沒有答案），上面只是目前的數字，不判。`,
      );
      continue;
    }
    const ok = passes(any);
    verdicts.push(ok);
    lines.push(
      `這一批：${ok ? "過" : "沒過"}（命中的卡裡尷尬 ${
        pct(any.hitAwkward, any.hits)
      }，打勾的卡被拿掉 ${pct(any.okHit, any.okCards)}）。`,
    );
  }
  const chosen = answered.map((c) => answers.get(c.id)!);
  const chosenMs = chosen.flatMap((r) => r.ms === null ? [] : [r.ms]);
  const chosenUsd = chosen.flatMap((r) =>
    r.actualUsd === null ? [] : [r.actualUsd]
  );
  const sum = (xs: readonly number[]) => xs.reduce((x, y) => x + y, 0);
  lines.push("");
  lines.push("## 耗時與花費");
  lines.push("");
  lines.push(
    `線上版建議的逾時是 ${
      ONLINE_TIMEOUT_MS / 1000
    } 秒；這裡是一張接一張送，沒有平行。耗時是從送出到拿到整個回覆。`,
  );
  lines.push("");
  lines.push(
    `- **每張卡第一個有效答案**（${chosen.length} 張，估線上每張卡的等待與花費）：耗時中位數 ${
      seconds(median(chosenMs))
    }、第 90 百分位 ${seconds(percentile(chosenMs, 0.9))}；平均每張 ${
      chosenUsd.length === 0
        ? "—"
        : dollars(sum(chosenUsd) / chosenUsd.length, 6)
    }。`,
  );
  const calls = collected.calls;
  const callMs = calls.flatMap((c) => c.ms === null ? [] : [c.ms]);
  const known = calls.flatMap((c) => c.actualUsd === null ? [] : [c.actualUsd]);
  const held = calls.flatMap((c) =>
    c.actualUsd === null && c.reservationUsd !== null ? [c.reservationUsd] : []
  );
  const counts = (Object.keys(OUTCOME_NAME) as CallOutcome[])
    .map((o) => [o, calls.filter((c) => c.outcome === o).length] as const)
    .filter(([, n]) => n > 0)
    .map(([o, n]) => `${OUTCOME_NAME[o]} ${n}`);
  lines.push(
    `- **所有呼叫**（${calls.length} 次，包含不合格、失敗、重送與沒留下結果的）：${
      counts.join("、") || "—"
    }；有可信用量的花費合計 ${
      dollars(sum(known))
    }，沒有可信用量、預留額還留著的 ${held.length} 次合計 ${
      dollars(sum(held))
    }；有耗時的 ${callMs.length} 次中位數 ${
      seconds(median(callMs))
    }、第 90 百分位 ${seconds(percentile(callMs, 0.9))}。`,
  );
  lines.push("");
  lines.push("## 結論");
  lines.push("");
  if (missing > 0) {
    lines.push(`還有 ${missing} 張沒有答案：接著跑完再判門檻。`);
  } else if (verdicts.length < BATCHES.length) {
    lines.push(
      "這份只看了一批（--only）：兩批都要過門檻才算，另一批也跑完再判。",
    );
  } else if (verdicts.every(Boolean)) {
    lines.push(
      "兩批都過門檻：可以照規格 6.3 另開 PR 寫線上版（R2，Eric 決定）。",
    );
  } else {
    lines.push("沒有兩批都過門檻：照規格不做線上版，先回報 Bruce、Eric。");
  }
  return lines.join("\n") + "\n";
}

// ── 命令列 ────────────────────────────────────────────────────────────────────

const TAG = /^[A-Za-z0-9._-]+$/;

/// out/ 底下名叫 tag 的資料夾；不合格就丟錯（跟 v3-card-variety-blackbox/out_dir.ts 同一條規則）。
export function tagDir(tag: string): URL {
  if (!TAG.test(tag)) {
    throw new Error(`tag 只能用英數、點、底線、連字號，收到「${tag}」`);
  }
  const dir = new URL(`${tag}/`, OUT_ROOT);
  if (dir.href !== `${OUT_ROOT.href}${tag}/`) {
    throw new Error(`tag 解析後不是 out/ 底下的資料夾：「${tag}」`);
  }
  return dir;
}

export interface Options {
  readonly tag: string | null;
  readonly run: boolean;
  readonly maxCalls: number | null;
  readonly budgetUsd: number | null;
  readonly only: Batch | null;
  readonly resumeFrom: readonly string[];
  readonly report: readonly string[] | null;
}

export function parseOptions(args: readonly string[]): Options {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (const arg of args) {
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) throw new Error(`看不懂的參數：${arg}`);
    if (m[2] === undefined) flags.add(m[1]);
    else values.set(m[1], m[2]);
  }
  const known = [
    "tag",
    "run",
    "confirm-paid",
    "max-calls",
    "budget-usd",
    "only",
    "resume-from",
    "report",
  ];
  for (const name of [...values.keys(), ...flags]) {
    if (!known.includes(name)) throw new Error(`不認得的參數：--${name}`);
  }
  const list = (name: string) => {
    const tags = values.get(name)!.split(",");
    tags.forEach(tagDir);
    return tags;
  };
  const onlyValue = values.get("only");
  if (
    onlyValue !== undefined && onlyValue !== "current" && onlyValue !== "old"
  ) {
    throw new Error("--only 只能是 current 或 old");
  }
  const only = (onlyValue ?? null) as Batch | null;
  if (values.has("report")) {
    const extra = ["tag", "max-calls", "budget-usd", "resume-from"].filter((
      n,
    ) => values.has(n));
    if (extra.length > 0 || flags.has("run") || flags.has("confirm-paid")) {
      throw new Error("--report 只看已經跑好的結果，不能跟真跑的參數一起給");
    }
    return {
      tag: null,
      run: false,
      maxCalls: null,
      budgetUsd: null,
      only,
      resumeFrom: [],
      report: list("report"),
    };
  }
  const tag = values.get("tag") ?? "";
  if (!tag) throw new Error("--tag 必填（報表用 --report=<tag>）");
  tagDir(tag);
  const number = (name: string) =>
    values.has(name) ? Number(values.get(name)) : null;
  const maxCalls = number("max-calls");
  const budgetUsd = number("budget-usd");
  if (maxCalls !== null && !(Number.isInteger(maxCalls) && maxCalls > 0)) {
    throw new Error("--max-calls 要是正整數");
  }
  if (budgetUsd !== null && !(Number.isFinite(budgetUsd) && budgetUsd > 0)) {
    throw new Error("--budget-usd 要是有限的正數");
  }
  const run = flags.has("run");
  if (
    run &&
    (!flags.has("confirm-paid") || maxCalls === null || budgetUsd === null)
  ) {
    throw new Error(
      "真跑必須同時帶 --run --confirm-paid --max-calls=<上限> --budget-usd=<上限>（Eric 當次說「跑」才可以）",
    );
  }
  const resumeFrom = values.has("resume-from") ? list("resume-from") : [];
  if (resumeFrom.includes(tag)) {
    throw new Error("--resume-from 不能是這次的 tag：接著跑要換一個新的 tag");
  }
  return { tag, run, maxCalls, budgetUsd, only, resumeFrom, report: null };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function git(args: string[]): Promise<string> {
  const out = await new Deno.Command("git", { args, cwd: ROOT }).output();
  if (!out.success) throw new Error(`git ${args.join(" ")} 失敗`);
  return new TextDecoder().decode(out.stdout).trim();
}

function money(usd: number): string {
  return `$${usd.toFixed(4)}`;
}

export interface ResumePlan {
  readonly runs: readonly LoadedRun[];
  readonly collected: Collected;
  /// 已經有有效答案的卡：這次不送。
  readonly done: ReadonlySet<string>;
  readonly todo: readonly CheckCard[];
}

/// 接著跑：往回追來源的 tag（resolveRuns），找出已經有有效答案的卡（這次不送）與要送的卡；這次的 tag 不能出現在來源裡。
export async function planResume(args: {
  readonly tag: string;
  readonly resumeFrom: readonly string[];
  readonly cards: readonly CheckCard[];
  readonly hashes: ReadonlyMap<string, string>;
  readonly version: string;
  readonly load: (tag: string) => Promise<LoadedRun>;
}): Promise<ResumePlan> {
  const runs = args.resumeFrom.length > 0
    ? await resolveRuns(args.resumeFrom, args.load)
    : [];
  if (runs.some((run) => run.tag === args.tag)) {
    throw new Error(
      `這次的 tag ${args.tag} 已經在接著跑的來源裡：換一個新的 tag`,
    );
  }
  const collected = collectRuns(runs, args.cards, args.hashes, args.version);
  const done = new Set(collected.answers.keys());
  return {
    runs,
    collected,
    done,
    todo: args.cards.filter((card) => !done.has(card.id)),
  };
}

/// 真跑的本體（main 與測試走同一條）：先存一份還沒送的 results.json（中途停掉也找得到這次跑了什麼），再一張接一張送，最後再存一次、
/// 等流水寫完。之前只有送出紀錄、沒留下結果的卡這次會再送，記在 resent。
export async function executeRun(args: {
  readonly tag: string;
  readonly resumeFrom: readonly string[];
  readonly plan: ResumePlan;
  readonly cards: readonly CheckCard[];
  readonly version: string;
  readonly head: string;
  readonly dataNow: DataVersions;
  readonly startedAt: string;
  readonly gate: CheckGate;
  readonly recorder: ReturnType<typeof createRunRecorder>;
  readonly send: (body: Record<string, unknown>) => Promise<JudgeReply>;
  readonly now: () => number;
}): Promise<CheckResult[]> {
  const save = (cards: readonly CheckResult[]) =>
    args.recorder.save({
      tool: "v3-card-check-eval",
      model: MODEL,
      version: args.version,
      head: args.head,
      tag: args.tag,
      resumeFrom: args.resumeFrom,
      startedAt: args.startedAt,
      dataSha256: args.dataNow,
      resent: args.plan.collected.unknown,
      cards,
    });
  await save(initialResults(args.cards, args.plan.done));
  const results = await runChecks({
    cards: args.cards,
    done: args.plan.done,
    gate: args.gate,
    requests: args.recorder.requests,
    responses: args.recorder.responses,
    send: args.send,
    save,
    now: args.now,
  });
  await save(results);
  await args.recorder.requests.flush();
  await args.recorder.responses.flush();
  return results;
}

async function main(args: readonly string[]): Promise<void> {
  const options = parseOptions(args);
  const read = (name: string) => Deno.readTextFile(new URL(name, DATA));
  const texts = {
    cards: await read("cards.json"),
    labels: await read("labels.json"),
    analysts: await read("analysts.json"),
  };
  const dataNow: DataVersions = {
    cards: await sha256Hex(texts.cards),
    labels: await sha256Hex(texts.labels),
    analysts: await sha256Hex(texts.analysts),
  };
  const all = loadCards(JSON.parse(texts.cards));
  const cards = options.only
    ? all.filter((c) => c.batch === options.only)
    : all;
  const hashes = await requestHashes(cards);
  const version = await checkVersion();
  const print = console.log.bind(console);
  const load = (tag: string) => loadRun(tag);

  if (options.report) {
    const runs = await resolveRuns(options.report, load);
    print(renderReport({
      tags: runs.map((run) => run.tag),
      version,
      cards,
      collected: collectRuns(runs, cards, hashes, version),
      labels: loadLabels(JSON.parse(texts.labels), all),
      analysts: loadAnalysts(JSON.parse(texts.analysts), all),
      dataNow,
      dataAtRun: runs.map((run) => ({
        tag: run.tag,
        data: run.file.dataSha256,
      })),
    }));
    return;
  }

  const tag = options.tag!;
  const plan = await planResume({
    tag,
    resumeFrom: options.resumeFrom,
    cards,
    hashes,
    version,
    load,
  });
  const estimate = estimateRun(plan.todo);

  if (!options.run) {
    const count = (batch: Batch) =>
      plan.todo.filter((c) => c.batch === batch).length;
    print(
      `乾跑：要送 ${plan.todo.length} 張卡（現在這一版 ${
        count("current")
      }、舊版 ${count("old")}${
        plan.done.size > 0 ? `；之前已經有答案的 ${plan.done.size} 張不送` : ""
      }），每張一次 ${MODEL}（思考量 ${EFFORT}）。沒有花錢、沒有連網。`,
    );
    if (plan.collected.unknown.length > 0) {
      print(
        `其中 ${plan.collected.unknown.length} 張之前送出過、卻沒留下結果（中途停掉，可能已經付費），這次會再送一次：${
          plan.collected.unknown.join("、")
        }`,
      );
    }
    if (plan.collected.stale.length > 0) {
      print(
        `其中 ${plan.collected.stale.length} 張的卡片或對話改過，舊答案不沿用，這次會再送：${
          plan.collected.stale.join("、")
        }`,
      );
    }
    print(`檢查設定 ${version.slice(0, 12)}`);
    print(
      `估計：一般 ${money(estimate.typicalUsd)}，上限 ${
        money(estimate.upperBoundUsd)
      }（每次都不中快取、輸出全滿）`,
    );
    print("真跑（Eric 當次說「跑」才可以）：");
    print(
      [
        "  deno run --no-prompt --allow-read --allow-env=HOME --allow-run=git",
        "--allow-write=tools/v3-card-check-eval/out --allow-net=api.anthropic.com",
        "tools/v3-card-check-eval/check.ts",
        `--tag=${tag}`,
        "--run --confirm-paid",
        `--max-calls=${Math.max(1, estimate.calls)}`,
        `--budget-usd=${estimate.suggestedBudgetUsd}`,
        ...(options.only ? [`--only=${options.only}`] : []),
        ...(options.resumeFrom.length > 0
          ? [`--resume-from=${options.resumeFrom.join(",")}`]
          : []),
      ].join(" "),
    );
    return;
  }

  const head = await git(["rev-parse", "HEAD"]);
  const dirty = await git(["status", "--porcelain", "--untracked-files=no"]);
  if (dirty) throw new Error("追蹤檔有未提交修改，結果對不回 commit；先提交");
  const home = Deno.env.get("HOME");
  if (!home) throw new Error("讀不到 HOME，找不到金鑰");
  const apiKey = cleanApiKey(
    await Deno.readTextFile(`${home}/.config/anthropic/key`),
  );
  const outDir = tagDir(tag);
  await claimDir(OUT_ROOT, outDir);
  const gate = createCheckGate({
    maxCalls: options.maxCalls!,
    budgetUsd: options.budgetUsd!,
  });
  const recorder = createRunRecorder({
    outDir,
    apiKey,
    onJournalError: () => {
      gate.stop();
      print("紀錄檔寫不進去，整批停下來。");
    },
  });
  const nativeFetch = globalThis.fetch;
  const results = await executeRun({
    tag,
    resumeFrom: options.resumeFrom,
    plan,
    cards,
    version,
    head,
    dataNow,
    startedAt: new Date().toISOString(),
    gate,
    recorder,
    send: (body) => fetchJudge(nativeFetch, apiKey, body),
    now: () => performance.now(),
  });
  const totals = gate.totals();
  const counts = new Map<CheckStatus, number>();
  for (const r of results) {
    counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  }
  print(
    `送了 ${totals.calls} 次，花費約 ${money(totals.spentUsd)}；${
      [...counts].map(([status, n]) => `${status} ${n}`).join("、")
    }。`,
  );
  print(
    `結果在 out/${tag}/；報表：--report=${tag}（會往回追接著跑的來源）`,
  );
}

if (import.meta.main) {
  try {
    await main(Deno.args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  }
}
