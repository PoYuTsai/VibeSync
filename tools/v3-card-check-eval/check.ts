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
// 中途停下來（出錯、到上限）時，換一個 tag、加 --resume-from=<之前的 tag> 接著跑：之前已經有答案的卡不再花錢。
//
// 報表（不花錢、不連網、不寫檔；接著跑過就把幾個 tag 一起給）：
//   deno run --no-prompt --allow-read=tools/v3-card-check-eval tools/v3-card-check-eval/check.ts --report=check-r1
//
// 付費閘門沿用 tools/v3-card-variety-blackbox（#126）：送出前先預留上限（輸入全用快取寫入單價、輸出用 max_tokens 全滿），
// 已花費＋預留超過 --budget-usd、或到 --max-calls 就整批停；回覆有完整可信的用量才換成實際花費，沒有就保留預留額、整批停；
// 一次只能有一筆沒結算；連線失敗、不是 2xx、沒有文字都整批停；連續 3 張的回覆不合格也整批停。每一筆回覆的原文一到就寫進
// responses.jsonl（寫好才送下一筆），results.json 每張卡回來就先存（先寫暫存檔再換過去），寫進檔案前遮掉金鑰。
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
    ms: null,
    httpStatus: null,
    stopReason: null,
    usage: null,
    reservationUsd: null,
    actualUsd: null,
  };
}

/// 一張接一張送。送之前過閘門（等前一筆的回覆落盤、預留、記進流水），回來先結算、把原文寫進 responses.jsonl，再整份存 results。
/// 連線失敗、不是 2xx、沒有文字都整批停；連續 3 張回覆不合格（模型沒照格式）也整批停，不再白花錢。
export async function runChecks(deps: RunDeps): Promise<CheckResult[]> {
  const results = deps.cards.map((card) =>
    notRun(
      card,
      deps.done.has(card.id) ? "DONE_EARLIER" : "NOT_RUN_CAP_OR_STOP",
    )
  );
  const invalidStreak = judgeBreaker();
  for (const [i, card] of deps.cards.entries()) {
    if (deps.done.has(card.id) || deps.gate.stopped()) continue;
    const body = checkRequestBody(card);
    const chars = promptChars(body);
    const total = chars.system + chars.user;
    const held = await permitCall(deps.gate, {
      requests: deps.requests,
      responses: deps.responses,
    }, {
      chars: total,
      maxTokens: MAX_TOKENS,
      entry: { id: card.id },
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

/// results.json 的內容：檢查設定的雜湊、commit 與每張卡的結果。
export interface ResultsFile {
  readonly tool: "v3-card-check-eval";
  readonly model: string;
  readonly version: string;
  readonly head: string;
  readonly tag: string;
  readonly resumeFrom: readonly string[];
  readonly startedAt: string;
  readonly cards: readonly CheckResult[];
}

function isResultsFile(v: unknown): v is ResultsFile {
  return isRecord(v) && v.tool === "v3-card-check-eval" &&
    typeof v.model === "string" && typeof v.version === "string" &&
    Array.isArray(v.cards);
}

/// 幾個 tag 的結果合成一份：同一張卡以第一個有答案的為準。檢查設定不一樣（模型、提示詞、格式改過）就丟錯，不混在一起算。
export function mergeResults(
  files: readonly ResultsFile[],
  version: string,
): Map<string, CheckResult> {
  const merged = new Map<string, CheckResult>();
  for (const file of files) {
    if (file.version !== version || file.model !== MODEL) {
      throw new Error(
        `out/${file.tag} 用的檢查設定跟現在不一樣（模型或提示詞改過），不能混在一起算`,
      );
    }
    for (const result of file.cards) {
      if (result.status === "OK" && result.answer && !merged.has(result.id)) {
        merged.set(result.id, result);
      }
    }
  }
  return merged;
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

function statsRow(name: string, s: HitStats, agreement: string): string {
  return `| ${name} | ${s.hits}（${pct(s.hits, s.cards)}） | ${
    pct(s.hitAwkward, s.hits)
  } | ${pct(s.hitOk, s.hits)} | ${s.okHit}／${s.okCards}（${
    pct(s.okHit, s.okCards)
  }） | ${agreement} |`;
}

/// 報表：每一批的命中、命中的卡裡尷尬與打勾的比例、打勾的卡被拿掉的比例、跟研究分析員的一致度，以及耗時與花費。全部的卡都有答案
/// 才判門檻；有沒答到的卡時照樣列數字，但不下結論。
export function renderReport(input: {
  readonly tags: readonly string[];
  readonly version: string;
  readonly cards: readonly CheckCard[];
  readonly results: ReadonlyMap<string, CheckResult>;
  readonly labels: ReadonlyMap<string, Label>;
  readonly analysts: ReadonlyMap<string, ReadonlyMap<string, Answer>>;
}): string {
  const { cards, results, labels, analysts } = input;
  const lines: string[] = [];
  const answered = cards.filter((c) => results.has(c.id));
  const missing = cards.length - answered.length;
  lines.push(`# 回覆卡三項檢查：離線驗證報表`);
  lines.push("");
  lines.push(
    `- 結果：${
      input.tags.map((t) => `out/${t}`).join("、")
    }；模型 \`${MODEL}\`（思考量 ${EFFORT}），檢查設定 \`${
      input.version.slice(0, 12)
    }\`。`,
  );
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
    const pool = answered.filter((c) => c.batch === batch);
    if (pool.length === 0) continue;
    const ids = pool.map((c) => c.id);
    const answer = (id: string) => results.get(id)!.answer!;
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
    lines.push("");
    lines.push(
      `## ${BATCH_NAME[batch]}（${pool.length} 張；尷尬 ${
        pct(ids.filter((id) => labels.get(id) === "awk").length, ids.length)
      }、打勾 ${
        pct(ids.filter((id) => labels.get(id) === "ok").length, ids.length)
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
    const ok = passes(any);
    verdicts.push(ok);
    lines.push("");
    lines.push(
      `這一批：${ok ? "過" : "沒過"}（命中的卡裡尷尬 ${
        pct(any.hitAwkward, any.hits)
      }，打勾的卡被拿掉 ${pct(any.okHit, any.okCards)}）。`,
    );
  }
  const answeredResults = answered.map((c) => results.get(c.id)!);
  const ms = answeredResults.flatMap((r) => r.ms === null ? [] : [r.ms]);
  const usd = answeredResults.flatMap((r) =>
    r.actualUsd === null ? [] : [r.actualUsd]
  );
  const p50 = percentile(ms, 0.5);
  const p90 = percentile(ms, 0.9);
  lines.push("");
  lines.push("## 耗時與花費（給線上版估等待時間與錢）");
  lines.push("");
  lines.push(
    `- 每張卡從送出到拿到整個回覆：中位數 ${
      p50 === null ? "—" : `${(p50 / 1000).toFixed(2)} 秒`
    }、第 90 百分位 ${
      p90 === null ? "—" : `${(p90 / 1000).toFixed(2)} 秒`
    }（線上版建議的逾時是 ${
      ONLINE_TIMEOUT_MS / 1000
    } 秒；這裡是一張接一張送，沒有平行）。`,
  );
  lines.push(
    `- 花費：平均每張 $${
      usd.length === 0
        ? "—"
        : (usd.reduce((x, y) => x + y, 0) / usd.length).toFixed(6)
    }，${usd.length} 張合計 $${usd.reduce((x, y) => x + y, 0).toFixed(4)}。`,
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

async function readJson(url: URL): Promise<unknown> {
  return JSON.parse(await Deno.readTextFile(url));
}

async function readResults(tag: string): Promise<ResultsFile> {
  let json: unknown;
  try {
    json = await readJson(new URL("results.json", tagDir(tag)));
  } catch {
    throw new Error(
      `讀不到 out/${tag}/results.json（tag 打錯，或那次還沒開始跑）`,
    );
  }
  if (!isResultsFile(json)) {
    throw new Error(`out/${tag}/results.json 不是這支工具的結果`);
  }
  return json;
}

async function git(args: string[]): Promise<string> {
  const out = await new Deno.Command("git", { args, cwd: ROOT }).output();
  if (!out.success) throw new Error(`git ${args.join(" ")} 失敗`);
  return new TextDecoder().decode(out.stdout).trim();
}

function money(usd: number): string {
  return `$${usd.toFixed(4)}`;
}

async function main(args: readonly string[]): Promise<void> {
  const options = parseOptions(args);
  const all = loadCards(await readJson(new URL("cards.json", DATA)));
  const cards = options.only
    ? all.filter((c) => c.batch === options.only)
    : all;
  const version = await checkVersion();
  const print = console.log.bind(console);

  if (options.report) {
    const files = await Promise.all(options.report.map(readResults));
    print(renderReport({
      tags: options.report,
      version,
      cards,
      results: mergeResults(files, version),
      labels: loadLabels(await readJson(new URL("labels.json", DATA)), all),
      analysts: loadAnalysts(
        await readJson(new URL("analysts.json", DATA)),
        all,
      ),
    }));
    return;
  }

  const earlier = await Promise.all(options.resumeFrom.map(readResults));
  const done = new Set(mergeResults(earlier, version).keys());
  const todo = cards.filter((c) => !done.has(c.id));
  const estimate = estimateRun(todo);
  const tag = options.tag!;

  if (!options.run) {
    const count = (batch: Batch) =>
      todo.filter((c) => c.batch === batch).length;
    print(
      `乾跑：要送 ${todo.length} 張卡（現在這一版 ${count("current")}、舊版 ${
        count("old")
      }${
        done.size > 0 ? `；之前已經有答案的 ${done.size} 張不送` : ""
      }），每張一次 ${MODEL}（思考量 ${EFFORT}）。沒有花錢、沒有連網。`,
    );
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
  const redact = redactor(apiKey);
  const journalFailed = () => {
    gate.stop();
    print("紀錄檔寫不進去，整批停下來。");
  };
  const journal = (name: string) =>
    createJournal(new URL(name, outDir), journalFailed, Deno, redact);
  const requests = journal("requests.jsonl");
  const responses = journal("responses.jsonl");
  const startedAt = new Date().toISOString();
  const save = (results: readonly CheckResult[]) => {
    const file: ResultsFile = {
      tool: "v3-card-check-eval",
      model: MODEL,
      version,
      head,
      tag,
      resumeFrom: options.resumeFrom,
      startedAt,
      cards: results,
    };
    return writeAtomic(
      new URL("results.json", outDir),
      redact(JSON.stringify(file, null, 1)),
    );
  };
  const nativeFetch = globalThis.fetch;
  const results = await runChecks({
    cards,
    done,
    gate,
    requests,
    responses,
    send: (body) => fetchJudge(nativeFetch, apiKey, body),
    save,
    now: () => performance.now(),
  });
  await save(results);
  await requests.flush();
  await responses.flush();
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
    `結果在 out/${tag}/results.json；報表：--report=${
      [...options.resumeFrom, tag].join(",")
    }`,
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
