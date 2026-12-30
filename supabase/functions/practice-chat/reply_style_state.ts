// reply-style-v1：跨回合的 style 狀態（存在 practice_relationship_threads.recent_facts）。
//
// 只存結構化代碼：她自己前幾輪 plan 的 primaryAct、以及「她已明確拒絕過邀約」。
// 不存文字、不存分數。舊 thread 沒有這個 key＝初始狀態；壞資料一律當初始狀態。

import { parseProbeState, type ProbeState } from "./heat_response.ts";
import {
  REPLY_ACTS,
  type ReplyAct,
  type TurnResponsePlan,
} from "./turn_response_plan.ts";

export const REPLY_STYLE_STATE_KEY = "replyStyle";
const RECENT_ACTS_MAX = 3;

export interface ReplyStyleState {
  readonly version: 1;
  readonly priorDecline: boolean;
  readonly recentActs: readonly ReplyAct[];
  /**
   * heat-response-v1（PRACTICE_HEAT_RESPONSE）：最近的升溫與上一輪有沒有多說。
   * `parseReplyStyleState` 不讀這一格（開關關著時讀寫都跟以前逐字相同）；開關開著時由
   * `storedProbeState` 另外讀、`nextReplyStyleState` 的第三個參數寫。
   */
  readonly probe?: ProbeState;
}

export const INITIAL_REPLY_STYLE_STATE: ReplyStyleState = {
  version: 1,
  priorDecline: false,
  recentActs: [],
};

/**
 * 從 thread 的 recent_facts（任意 JSON）讀出狀態。缺 key＝null（舊 thread）；
 * 任何欄位缺、型別錯、act 不在 allowlist＝整份 null（Codex：壞資料不得靜默轉成
 * 有效狀態）。多於 3 筆的 recentActs 只留最後 3 筆（寫入端本來就截 3）。
 */
export function parseReplyStyleState(
  recentFacts: unknown,
): ReplyStyleState | null {
  if (typeof recentFacts !== "object" || recentFacts === null) return null;
  const raw = (recentFacts as Record<string, unknown>)[REPLY_STYLE_STATE_KEY];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (r.version !== 1) return null;
  if (typeof r.priorDecline !== "boolean") return null;
  if (!Array.isArray(r.recentActs)) return null;
  if (
    !r.recentActs.every((a): a is ReplyAct =>
      typeof a === "string" && (REPLY_ACTS as readonly string[]).includes(a)
    )
  ) return null;
  return {
    version: 1,
    priorDecline: r.priorDecline,
    recentActs: r.recentActs.slice(-RECENT_ACTS_MAX),
  };
}

/**
 * heat-response-v1：讀 `recent_facts.replyStyle.probe`。只在開關開著時由 handler 呼叫；
 * 沒有這一格、整份 replyStyle 讀不懂、或這一格是壞值，都當作沒有（不丟例外）。
 */
export function storedProbeState(recentFacts: unknown): ProbeState | null {
  if (parseReplyStyleState(recentFacts) === null) return null;
  const raw = (recentFacts as Record<string, unknown>)[REPLY_STYLE_STATE_KEY];
  return parseProbeState((raw as Record<string, unknown>).probe);
}

/**
 * 這回合的 plan 決定下一個狀態。「明確拒絕過」只認結構化來源：stance 已是 decline，
 * 或邀約輪她用 direct_boundary 回（soft_deflect 是帶開，不算明確拒絕）。
 */
export function nextReplyStyleState(
  prev: ReplyStyleState | null,
  plan: TurnResponsePlan,
  /**
   * heat-response-v1：旗標關時整份不傳，寫回去的 JSON 逐字不變（`prev` 裡就算帶著 `probe`
   * 也不會被寫回去）。
   */
  heat: {
    /** 這一輪判完之後的升溫紀錄。 */
    readonly probe?: ProbeState;
  } = {},
): ReplyStyleState {
  const base = prev ?? INITIAL_REPLY_STYLE_STATE;
  const declinedNow = plan.policyStance === "decline" ||
    (plan.situation === "early_invite" &&
      plan.primaryAct === "direct_boundary");
  return {
    version: 1,
    priorDecline: base.priorDecline || declinedNow,
    recentActs: [...base.recentActs, plan.primaryAct].slice(-RECENT_ACTS_MAX),
    ...(heat.probe ? { probe: heat.probe } : {}),
  };
}
