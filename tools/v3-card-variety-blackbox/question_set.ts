// 盲選題庫（規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 2 節「題庫怎麼補」）：讀 question_set.json、檢查、照輪次挑題。不連網。
import type { VarietyCase } from "./run.ts";

export const QUESTION_SET_URL = new URL(
  "./question_set.json",
  import.meta.url,
);
/// 題庫寫好就凍結；要換題另開版本，不改這一份。
export const QUESTION_SET_SHA256 =
  "c1626afbdce17bdbf589bd61a2896129a1a33c189d48db5818c853618142f6af";

/// App 送給分析的背景（分析前設定）。題庫用 App 沒設對象卡時的預設；正式的請求一定帶，不帶量到的不是正式的樣子。
export interface SessionBackground {
  readonly meetingContext: string;
  readonly duration: string;
  readonly goal: string;
}

export interface Question {
  readonly id: string;
  /// base＝之前盲選過的 12 題；long＝長對話（兩邊各講過兩輪以上）；praise＝她傳自拍或討稱讚。
  readonly kind: "base" | "long" | "praise";
  /// 用在哪幾輪盲選。
  readonly rounds: readonly number[];
  readonly messages: readonly {
    readonly isFromMe: boolean;
    readonly content: string;
  }[];
}

export interface QuestionSet {
  readonly background: SessionBackground;
  readonly questions: readonly Question[];
}

export const ROUNDS: readonly number[] = [1, 2, 3];
const KINDS: readonly string[] = ["base", "long", "praise"];

export function parseQuestionSet(raw: unknown): QuestionSet {
  const doc = raw as QuestionSet | null;
  if (!doc || !Array.isArray(doc.questions)) throw new Error("題庫格式不對");
  const questions: readonly Question[] = doc.questions;
  if (questions.length === 0) throw new Error("題庫沒有題目");
  const b = doc.background as Partial<SessionBackground> | undefined;
  for (const value of [b?.meetingContext, b?.duration, b?.goal]) {
    if (typeof value !== "string" || value === "") {
      throw new Error("題庫的背景三欄都要有");
    }
  }
  for (const q of questions) {
    if (!/^[a-z0-9_]+$/.test(q.id)) {
      throw new Error(`id 只能用英數與底線：${q.id}`);
    }
    if (!KINDS.includes(q.kind)) throw new Error(`${q.id} 的 kind 不認得`);
    if (
      !Array.isArray(q.rounds) || q.rounds.length === 0 ||
      q.rounds.some((r) => !ROUNDS.includes(r))
    ) throw new Error(`${q.id} 的輪次只能是 1、2、3`);
    if (!Array.isArray(q.messages) || q.messages.length === 0) {
      throw new Error(`${q.id} 沒有訊息`);
    }
    if (q.messages.some((m) => m.content.trim() === "")) {
      throw new Error(`${q.id} 有空的訊息`);
    }
    if (q.messages.at(-1)!.isFromMe) {
      throw new Error(`${q.id} 最後一則要是她`);
    }
  }
  const ids = questions.map((q) => q.id);
  if (new Set(ids).size !== ids.length) throw new Error("題庫的 id 重複");
  return doc;
}

/// 判定門檻要的樣本（規格第 2 節）：每一版 100 張以上、每一題 2 次。
export const MIN_CARDS = 100;
export const MIN_REPEATS = 2;

/// 每一輪比哪兩臂：現在的、新的。第 2、3 輪的對照是前一輪定下來的版本，等結果出來才寫在這裡（改這裡要走審查），不讓跑的人臨時填：填反
/// 會讓好壞顛倒，兩臂一起帶錯開關就不是相對線上版的結果（主審第 1、2 輪 P1）。
export const ROUND_ARMS: Readonly<
  Record<number, { readonly base: string; readonly next: string } | null>
> = {
  1: { base: "awkward_fix", next: "awkward_fix+ask_budget" },
  // 第 1 輪定下來的版本：Bruce 2026-11-26 裁決問句額度上（#125 issuecomment-7178373150），同日 Eric「照他裁決的 處理」、正式開
  // ANALYZE_GUIDE_V3_ASK_BUDGET=on。新的再疊刀 4 與字 1–9（規格第 2 節：先合著測，變差才拆開；刀 4 要跟寫卡除雷一起才有作用）。
  2: {
    base: "awkward_fix+ask_budget",
    next: "awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped",
  },
  // 第 2 輪定下來的版本：盲選明顯變好（尷尬率 46.7%→29.4%），2026-11-26 Eric「開 三個開關、貼解盲」、正式開 NO_AUTO_SEED、
  // WRITER_TIDY、WRITER_SCOPED。新的再疊寫卡思考量（規格第 5 節：第一張卡慢不超過 7 秒才進盲選；要明顯變好才上）。
  3: {
    base: "awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped",
    next:
      "awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+writer_effort",
  },
};

/// 這一輪的對照與新版；--arms 要一字不差、先現在的再新的。
export function roundRoles(
  round: number,
  arms: readonly string[],
): { readonly base: string; readonly next: string } {
  const roles = ROUND_ARMS[round];
  if (!roles) {
    throw new Error(
      `第 ${round} 輪的兩臂還沒定：等前一輪的結果，寫進 question_set.ts 的 ROUND_ARMS`,
    );
  }
  const want = `${roles.base},${roles.next}`;
  if (arms.join(",") !== want) {
    throw new Error(`第 ${round} 輪要 --arms=${want}（先現在的、再新的）`);
  }
  return roles;
}

/// 這一輪的題目，照檔案的順序。
export function questionCases(set: QuestionSet, round: number): VarietyCase[] {
  if (!ROUNDS.includes(round)) throw new Error(`沒有第 ${round} 輪`);
  return set.questions.filter((q) => q.rounds.includes(round)).map((q) => ({
    id: q.id,
    source: "targeted",
    messages: q.messages,
    background: set.background,
  }));
}
