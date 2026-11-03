// practice-chat 每日翻牌決策（純函式、零副作用、可 deno test）。
//
// 安全模型：tier→免費額度/是否可付費額外/限額 全部算在 Edge（_shared/quota.ts 為
// tier 正規化單一真實來源），再把結果傳給 claim_practice_profile_draw RPC。RPC 不重
// 算 tier 邏輯，避免 DB 與 Edge 兩處數字漂移（RPC 僅做原子扣費/idempotent）。
//
// 規則（2026-11-03 抽卡額度改版，見 docs/plans/2026-11-03-draw-quota-scarcity-spec.md）：
//   每日免費翻牌：Free 0（只有一次性首抽）/ Starter 1 / Essential 2。
//   免費用完：Free、Starter 不開放額外（導升級）；Essential 每個翻牌窗最多額外 1 次、
//   每次扣 20 則一般 quota（第二刀），而且請求要帶使用者同意（confirmPaidExtra，見
//   draw_handler.ts）。圖鑑集滿不開放付費加抽（draw_handler.ts）。
//   重置點：Asia/Taipei 中午 12:00（UTC+8 無 DST → 對應 04:00 UTC）。

import { normalizeTier } from "../_shared/quota.ts";

/** 扣額度加抽（只有 Essential，抽卡額度改版第二刀）；null＝不開放。costMessages 要在
 * ledger CHECK cost_messages IN (0, 5, 20) 裡；perWindow＝每個翻牌窗最多幾次。 */
export const PRACTICE_DRAW_EXTRA_POLICY = {
  free: null,
  starter: null,
  essential: { costMessages: 20, perWindow: 1 },
} as const;

export type PracticeDrawExtraPolicy = {
  costMessages: number;
  perWindow: number;
};

/** 該 tier 的加抽規則；未知/缺 tier 一律 normalizeTier→free（不開放）。 */
export function drawExtraPolicyForTier(
  tier: string | null | undefined,
): PracticeDrawExtraPolicy | null {
  return PRACTICE_DRAW_EXTRA_POLICY[normalizeTier(tier)];
}

/** 不能加抽的方案呼叫 claim RPC 時也要傳合法價格：RPC 只驗值（5 或 20），
 * p_allow_paid_extra=false 時不會扣。 */
export const PRACTICE_DRAW_RPC_EXTRA_COST_FALLBACK = 20;

/** 每日免費翻牌額度（依 tier）。free=0：免費用戶的抽卡只剩一次性首抽。 */
export const PRACTICE_DRAW_FREE_ALLOWANCE = {
  free: 0,
  starter: 1,
  essential: 2,
} as const;

/** 該 tier 每日免費翻牌次數。未知/缺 tier 一律 normalizeTier→free（fail-closed 到 0）。 */
export function drawAllowanceForTier(tier: string | null | undefined): number {
  return PRACTICE_DRAW_FREE_ALLOWANCE[normalizeTier(tier)];
}

/** 免費用完後是否可付費額外翻牌（有加抽規則）。只有 essential 可；free、starter 導升級。 */
export function paidExtraDrawAllowedForTier(
  tier: string | null | undefined,
): boolean {
  return drawExtraPolicyForTier(tier) !== null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000; // UTC+8，台灣無 DST。

/**
 * 以 Asia/Taipei 中午 12:00 為每日重置點，回傳本視窗起點與下一次重置點（皆 ISO UTC）。
 *
 *   現在 Taipei 時間 >= 今日 12:00 → windowStart = 今日 12:00（Taipei）
 *   現在 Taipei 時間 <  今日 12:00 → windowStart = 昨日 12:00（Taipei）
 *   nextResetAt = windowStart + 24h
 *
 * 中午 12:00 Taipei = 04:00 UTC，故回傳的 ISO 會是 ...T04:00:00.000Z。
 */
export function taipeiNoonResetWindow(
  now: Date,
): { resetWindowStartAt: string; nextResetAt: string } {
  // 位移成 Taipei 牆鐘，再以 UTC 欄位讀出 Taipei 的 年/月/日/時。
  const taipei = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const y = taipei.getUTCFullYear();
  const m = taipei.getUTCMonth();
  const d = taipei.getUTCDate();
  const hour = taipei.getUTCHours();

  // 今日 12:00 Taipei 對應的 UTC 瞬間 = Date.UTC(y,m,d,12) - 8h。
  let windowStartMs = Date.UTC(y, m, d, 12, 0, 0, 0) - TAIPEI_OFFSET_MS;
  if (hour < 12) {
    windowStartMs -= DAY_MS; // 未過中午 → 視窗從昨日中午起。
  }
  const nextResetMs = windowStartMs + DAY_MS;

  return {
    resetWindowStartAt: new Date(windowStartMs).toISOString(),
    nextResetAt: new Date(nextResetMs).toISOString(),
  };
}
