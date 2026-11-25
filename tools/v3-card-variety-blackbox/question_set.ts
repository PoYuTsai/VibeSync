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

/// 每一輪比的是哪幾個開關（規格第 2 節）；第 2 輪變差要拆開測時只疊其中幾個。
export const ROUND_ADDS: Readonly<Record<number, readonly string[]>> = {
  1: ["ask_budget"],
  2: ["no_auto_seed", "writer_tidy", "writer_scoped"],
  3: ["writer_effort"],
};
/// 判定門檻要的樣本（規格第 2 節）：每一版 100 張以上、同一題 2 次。
export const MIN_CARDS = 100;
export const MIN_REPEATS = 2;
/// 對照一定要有現在線上已經開著的去尷尬。
const LIVE_PART = "awkward_fix";

/// 這一輪的對照與新版：--arms 先寫現在的、再寫新的。新版要剛好是對照再疊這一輪的開關；寫反、疊錯、少一臂都丟錯——寫反的話尷尬率差
/// 會變號（主審第 1 輪 P1）。
export function roundRoles(
  round: number,
  arms: readonly string[],
): { readonly base: string; readonly next: string } {
  if (arms.length !== 2) {
    throw new Error(`第 ${round} 輪要剛好兩臂：--arms=<現在的>,<新的>`);
  }
  const [base, next] = arms;
  const [inBase, inNext] = [base, next].map((arm) => new Set(arm.split("+")));
  if (!inBase.has(LIVE_PART) && !inNext.has(LIVE_PART)) {
    throw new Error(`對照要有現在線上開著的 ${LIVE_PART}`);
  }
  const gone = [...inBase].filter((part) => !inNext.has(part));
  if (gone.length > 0) {
    throw new Error(
      `新的那一臂少了 ${gone.join("、")}：--arms 先寫現在的、再寫新的`,
    );
  }
  if (!inBase.has(LIVE_PART)) {
    throw new Error(`對照要有現在線上開著的 ${LIVE_PART}`);
  }
  const added = [...inNext].filter((part) => !inBase.has(part));
  const allowed = ROUND_ADDS[round] ?? [];
  if (added.length === 0 || added.some((part) => !allowed.includes(part))) {
    throw new Error(
      `第 ${round} 輪只比 ${allowed.join("、")}，這次多疊的是 ${
        added.join("、") || "（沒有）"
      }`,
    );
  }
  return { base, next };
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
