// 抽卡額度改版第二刀 migration 守門（規格 docs/plans/2026-11-03-draw-quota-scarcity-spec.md §5.1）：
// 20261103160000 以 20260808155210 的 claim 為底逐字沿用，只放寬價格、加每窗加抽上限與
// paid_extra_used。真交易行為由 docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh 驗。
// 跑法：deno test --allow-read supabase/functions/practice-chat/draw_essential_extra_migration_test.ts

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const migration = await Deno.readTextFile(
  new URL(
    "../../migrations/20261103160000_practice_draw_essential_extra.sql",
    import.meta.url,
  ),
);
const previousClaim = await Deno.readTextFile(
  new URL(
    "../../migrations/20260808155210_claim_draw_exclude_sr_ticket.sql",
    import.meta.url,
  ),
);

/** 剝掉 `--` 註解、正規化空白，只看有效 SQL。 */
function effective(sql: string): string {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .replace(/\s+/g, " ");
}

const sql = effective(migration);
const OLD_SIGNATURE =
  "UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER, INTEGER, BOOLEAN";
const NEW_SIGNATURE = `${OLD_SIGNATURE}, INTEGER`;

/** 從 CREATE FUNCTION 到結尾 $$; 的函式本體。 */
function functionBody(source: string, createKeyword: string): string {
  const start = source.indexOf(
    `${createKeyword} public.claim_practice_profile_draw(`,
  );
  assert(start >= 0, `找不到 ${createKeyword}`);
  const end = source.indexOf("$$;", start);
  assert(end > start);
  return source.slice(start, end + 3);
}

Deno.test("CHECK 只放寬成 (0, 5, 20)，而且只認恰好一條舊的 (0, 5)", () => {
  assert(
    sql.includes(
      "pg_get_constraintdef(c.oid) = 'CHECK ((cost_messages = ANY (ARRAY[0, 5])))'",
    ),
  );
  assert(sql.includes("array_length(v_names, 1) <> 1 THEN RAISE EXCEPTION"));
  assert(
    sql.includes(
      "ADD CONSTRAINT practice_profile_draw_events_cost_messages_check CHECK (cost_messages IN (0, 5, 20))",
    ),
  );
});

Deno.test("DROP 舊的 11 參數簽名，新簽名多 p_extra_limit INTEGER DEFAULT NULL", () => {
  assert(
    sql.includes(
      `DROP FUNCTION public.claim_practice_profile_draw( ${OLD_SIGNATURE} );`,
    ),
  );
  assert(
    !sql.includes(
      "CREATE OR REPLACE FUNCTION public.claim_practice_profile_draw",
    ),
  );
  assert(
    sql.includes(
      "p_charge_quota BOOLEAN DEFAULT TRUE, p_extra_limit INTEGER DEFAULT NULL )",
    ),
  );
});

Deno.test("價格只收 5 或 20，上限不得為負", () => {
  assert(
    sql.includes("IF p_extra_cost IS NULL OR p_extra_cost NOT IN (5, 20) THEN"),
  );
  assert(
    sql.includes("IF p_extra_limit IS NOT NULL AND p_extra_limit < 0 THEN"),
  );
});

Deno.test("上限判定在兩次冪等回放之後、額度餘量檢查之前，而且只擋要扣費的這一抽", () => {
  const limitAt = sql.indexOf(
    "RAISE EXCEPTION 'PRACTICE_DRAW_EXTRA_LIMIT_REACHED'",
  );
  assert(limitAt > 0);
  const replays = [...sql.matchAll(/'idempotent_replay', TRUE/g)].map((m) =>
    m.index ?? -1
  );
  assertEquals(replays.length, 3, "鎖前、鎖後、unique_violation 三個回放");
  assert(
    replays[0] < limitAt && replays[1] < limitAt,
    "鎖前、鎖後回放都在上限之前",
  );
  assert(limitAt < sql.indexOf("'PRACTICE_DRAW_QUOTA_EXCEEDED_MONTHLY'"));
  assert(limitAt > sql.indexOf("v_cost := p_extra_cost;"));
  assert(
    sql.includes(
      "IF v_cost > 0 AND p_extra_limit IS NOT NULL AND v_paid_extra_used >= p_extra_limit THEN",
    ),
  );
});

Deno.test("paid_extra_used 出現在 4 個回傳路徑，計數謂詞是本窗 cost > 0", () => {
  assertEquals(
    [...sql.matchAll(/'paid_extra_used', v_paid_extra_used/g)].length,
    4,
  );
  // 鎖前回放、鎖後回放、4b、unique_violation 回放各數一次。
  assertEquals(
    [
      ...sql.matchAll(
        /reset_window_start_at = p_reset_window_start_at AND cost_messages > 0;/g,
      ),
    ].length,
    4,
  );
  assert(sql.includes("v_paid_extra_used := v_paid_extra_used + 1;"));
});

Deno.test("其餘照舊：4 處 free_used 計數仍排除券抽、贈抽懶消耗與鎖順序不變", () => {
  assertEquals(
    [
      ...sql.matchAll(
        /reset_window_start_at = p_reset_window_start_at AND cost_messages = 0 AND bonus_source IS NULL/g,
      ),
    ].length,
    4,
  );
  assert(
    sql.includes(
      "IF v_cost = 0 AND v_bonus_available AND v_free_used >= p_free_allowance THEN",
    ),
  );
  const subscriptionLock = sql.indexOf(
    "FROM public.subscriptions WHERE user_id = p_user_id FOR UPDATE;",
  );
  const bonusLock = sql.indexOf(
    "FROM public.practice_draw_bonuses AS b WHERE b.user_id = p_user_id FOR UPDATE;",
  );
  assert(
    subscriptionLock > 0 && bonusLock > subscriptionLock,
    "鎖順序 subscriptions → bonuses",
  );
});

Deno.test("函式本體跟 20260808155210 相比，只多了這次要的幾段（逐行比對）", () => {
  const before = functionBody(previousClaim, "CREATE OR REPLACE FUNCTION")
    .split("\n");
  const after = functionBody(migration, "CREATE FUNCTION").split("\n");
  // 舊版每一行（除了改掉的三行）都要原樣、依序出現在新版。
  const changed = new Set([
    "CREATE OR REPLACE FUNCTION public.claim_practice_profile_draw(",
    "  p_charge_quota           BOOLEAN DEFAULT TRUE",
    "  -- 額外翻牌成本鎖死為 5（與 ledger CHECK cost_messages IN (0,5) 一致）。",
    "  IF p_extra_cost IS NULL OR p_extra_cost <> 5 THEN",
    "  -- ── 8. 算回傳 free_used（付費抽不佔免費額度）─────────────────────────────",
  ]);
  let cursor = 0;
  for (const line of before) {
    if (changed.has(line)) continue;
    const found = after.indexOf(line, cursor);
    assert(found >= 0, `舊版這一行在新版不見了或順序變了：${line}`);
    cursor = found + 1;
  }
});

Deno.test("權限只給 service_role，最後重載 PostgREST schema", () => {
  assert(
    sql.includes(
      `REVOKE EXECUTE ON FUNCTION public.claim_practice_profile_draw( ${NEW_SIGNATURE} ) FROM PUBLIC, anon, authenticated;`,
    ),
  );
  assert(
    sql.includes(
      `GRANT EXECUTE ON FUNCTION public.claim_practice_profile_draw( ${NEW_SIGNATURE} ) TO service_role;`,
    ),
  );
  assert(sql.trim().endsWith("NOTIFY pgrst, 'reload schema';"));
});
