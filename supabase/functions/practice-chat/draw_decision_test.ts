// practice-chat 每日翻牌決策測試（純函式）。
// 跑法：deno test supabase/functions/practice-chat/draw_decision_test.ts

import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  drawAllowanceForTier,
  drawExtraPolicyForTier,
  paidExtraDrawAllowedForTier,
  PRACTICE_DRAW_EXTRA_POLICY,
  PRACTICE_DRAW_RPC_EXTRA_COST_FALLBACK,
  taipeiNoonResetWindow,
} from "./draw_decision.ts";

// ── 免費額度 ───────────────────────────────────────────────────────────

Deno.test("免費額度：free=0（只有一次性首抽）/ starter=1 / essential=2", () => {
  assertEquals(drawAllowanceForTier("free"), 0);
  assertEquals(drawAllowanceForTier("starter"), 1);
  assertEquals(drawAllowanceForTier("essential"), 2);
});

Deno.test("免費額度：未知/缺 tier → normalizeTier→free（fail-closed=0）", () => {
  assertEquals(drawAllowanceForTier("pro"), 0);
  assertEquals(drawAllowanceForTier(null), 0);
  assertEquals(drawAllowanceForTier(undefined), 0);
});

Deno.test("付費額外：只有 essential 可；free、starter 不可，未知→free 不可", () => {
  assertEquals(paidExtraDrawAllowedForTier("free"), false);
  assertEquals(paidExtraDrawAllowedForTier("starter"), false);
  assertEquals(paidExtraDrawAllowedForTier("essential"), true);
  assertEquals(paidExtraDrawAllowedForTier("garbage"), false);
});

Deno.test("加抽規則（第二刀）：只有 essential 每窗 1 次、每次 20 則；其他 null", () => {
  assertEquals(drawExtraPolicyForTier("essential"), {
    costMessages: 20,
    perWindow: 1,
  });
  assertEquals(drawExtraPolicyForTier("starter"), null);
  assertEquals(drawExtraPolicyForTier("free"), null);
  assertEquals(drawExtraPolicyForTier("garbage"), null);
  assertEquals(drawExtraPolicyForTier(null), null);
  assertEquals(PRACTICE_DRAW_EXTRA_POLICY.essential.costMessages, 20);
});

Deno.test("不能加抽的方案呼叫 RPC 也傳合法價格 20（ledger CHECK 0／5／20）", () => {
  assertEquals(PRACTICE_DRAW_RPC_EXTRA_COST_FALLBACK, 20);
});

// ── Asia/Taipei 中午 12:00 重置視窗 ────────────────────────────────────
// 中午 12:00 Taipei = 04:00 UTC，故 windowStart ISO 應為 ...T04:00:00.000Z。

Deno.test("Taipei 正好 12:00 → 用今日中午", () => {
  // 2026-06-26T04:00Z = Taipei 2026-06-26 12:00。
  const w = taipeiNoonResetWindow(new Date("2026-06-26T04:00:00.000Z"));
  assertEquals(w.resetWindowStartAt, "2026-06-26T04:00:00.000Z");
  assertEquals(w.nextResetAt, "2026-06-27T04:00:00.000Z");
});

Deno.test("Taipei 11:59（未過中午）→ 用昨日中午", () => {
  // 2026-06-26T03:59Z = Taipei 2026-06-26 11:59。
  const w = taipeiNoonResetWindow(new Date("2026-06-26T03:59:00.000Z"));
  assertEquals(w.resetWindowStartAt, "2026-06-25T04:00:00.000Z");
  assertEquals(w.nextResetAt, "2026-06-26T04:00:00.000Z");
});

Deno.test("Taipei 下午（過中午）→ 用今日中午", () => {
  // 2026-06-26T10:00Z = Taipei 2026-06-26 18:00。
  const w = taipeiNoonResetWindow(new Date("2026-06-26T10:00:00.000Z"));
  assertEquals(w.resetWindowStartAt, "2026-06-26T04:00:00.000Z");
});

Deno.test("Taipei 凌晨（跨日、未過中午）→ 用前一日中午", () => {
  // 2026-06-25T17:00Z = Taipei 2026-06-26 01:00（凌晨，未過中午）。
  const w = taipeiNoonResetWindow(new Date("2026-06-25T17:00:00.000Z"));
  assertEquals(w.resetWindowStartAt, "2026-06-25T04:00:00.000Z");
  assertEquals(w.nextResetAt, "2026-06-26T04:00:00.000Z");
});

Deno.test("nextResetAt 永遠 = windowStart + 24h", () => {
  const w = taipeiNoonResetWindow(new Date("2026-12-31T20:00:00.000Z"));
  const start = new Date(w.resetWindowStartAt).getTime();
  const next = new Date(w.nextResetAt).getTime();
  assertEquals(next - start, 24 * 60 * 60 * 1000);
});
