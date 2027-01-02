// 小失誤補得快的 migration（20261231120000_practice_heat_refill.sql）真 Postgres 契約測試。
// 用 PGlite 套用真實 migration，驗：舊函式套用前後行為不變、新函式「分數和待補都對得上才寫」、
// 待補綁著角色、舊函式一寫待補就失效、可以重複套用、沒有 CHECK 約束、只有 service_role 能呼叫；
// 新版 Edge 打 `update_practice_learning_state_v3`：新的待補由函式照它這一筆實際寫入的溫度變化
// 算（下限 0、上限 100、一輪的加減上限都算在內），呼叫端只帶做法（track／keep／clear）。
// `update_practice_learning_state_v2`（請求自己帶新的待補）留給還沒換版的 Edge，跟 `828407f49`
// 逐字相同；兩支寫同三格、同一組比對條件，可以在同一列上交錯。
// PGlite 只有一條連線，兩個請求真的同時寫的情形在送審時另外用本機 PostgreSQL 多條連線演練。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const BEFORE = [
  "20260624074944_practice_chat_sessions.sql",
  "20260628120000_practice_beginner_temperature_hint.sql",
  "20260628130000_practice_chat_dual_axis_learning.sql",
  "20260629153500_fix_practice_learning_state_update_alias.sql",
  "20260707053000_practice_partner_state.sql",
  "20260708120000_practice_game_mode.sql",
  "20260708130000_practice_game_state_relationship_threads.sql",
  "20260708143000_practice_game_delta_clamp.sql",
];
const TARGET = "20261231120000_practice_heat_refill.sql";
const USER = "11111111-2222-3333-4444-555555555555";
const P4 = "practice_girl_004";
const P6 = "practice_girl_006";

const sql = (name: string) =>
  Deno.readTextFile(new URL(`../../migrations/${name}`, import.meta.url));

async function setup(withTarget = true) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY);
    INSERT INTO auth.users VALUES ('${USER}');
    CREATE TABLE public.usage_calls (user_id UUID, amount INTEGER);
    CREATE FUNCTION public.increment_usage(p_user_id UUID, p_amount INTEGER)
    RETURNS VOID LANGUAGE sql AS $$
      INSERT INTO public.usage_calls VALUES (p_user_id, p_amount);
    $$;
  `);
  for (const name of BEFORE) await db.exec(await sql(name));
  if (withTarget) await db.exec(await sql(TARGET));
  return db;
}

const open = (
  db: PGlite,
  id: string,
  mode: string,
  heat: number,
  fam: number,
) =>
  db.query(
    `SELECT * FROM public.commit_practice_chat_turn($1, $2, FALSE, 20, $3, $4, $5, NULL, NULL)`,
    [USER, id, mode, heat, fam],
  );

/**
 * 等到資料庫的時鐘真的超過這一列待補的戳記（`heat_refill_at`）。PGlite 的時鐘只到毫秒，前一筆
 * v2／v3 寫入和接下來舊函式的寫入常常落在同一毫秒：兩邊的 `now()` 一樣，舊函式寫過之後戳記
 * 仍然對得上，待補讀起來還在（基準的 migration 也一樣）。要驗的是「舊函式在之後寫」的情形，
 * 所以先讓時間前進；下一句的 `now()` 不會早於這裡看到的 `clock_timestamp()`。
 */
async function afterRefillStamp(db: PGlite, id: string) {
  for (let tries = 0; tries < 2000; tries++) {
    const { rows } = await db.query<{ later: boolean }>(
      // 透過 to_jsonb 讀那一格：migration 還沒套（欄位不存在）時讀到的是空的，不會出錯。
      `SELECT COALESCE(
         clock_timestamp() > max((to_jsonb(s) ->> 'heat_refill_at')::timestamptz), TRUE
       ) AS later
       FROM public.practice_chat_sessions s WHERE s.user_id = $1 AND s.session_id = $2`,
      [USER, id],
    );
    if (rows[0].later) return;
  }
  throw new Error("資料庫的時鐘一直沒有超過待補的戳記");
}

/** 舊的計分函式，在這一列最後一筆待補寫入「之後」寫（見 `afterRefillStamp`）。 */
async function oldWrite(
  db: PGlite,
  id: string,
  expected: [number, number],
  delta: [number, number],
) {
  await afterRefillStamp(db, id);
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT updated, temperature_score, familiarity_score
     FROM public.update_practice_learning_state($1, $2, $3, $4, $5, $6, 'neutral', '')`,
    [USER, id, ...expected, ...delta],
  );
  const r = rows[0];
  return [r.updated, r.temperature_score, r.familiarity_score];
}

async function write(
  db: PGlite,
  id: string,
  expected: [number, number],
  delta: [number, number],
  expectedRefill: number | null,
  profile: string | null = P4,
  rule: string | null = "track",
) {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT updated, temperature_score, familiarity_score, heat_refill
     FROM public.update_practice_learning_state_v3(
       $1, $2, $3, $4, $5, $6, 'neutral', '', $9, $7, $8)`,
    [USER, id, ...expected, ...delta, expectedRefill, rule, profile],
  );
  const r = rows[0];
  return [r.updated, r.temperature_score, r.familiarity_score, r.heat_refill];
}

/**
 * 還沒換版的 Edge（`828407f49`）打的那一支：`update_practice_learning_state_v2`，請求自己帶
 * 新的待補。這支 migration 裡它跟 `828407f49` 逐字相同。
 */
async function writeV2(
  db: PGlite,
  id: string,
  expected: [number, number],
  delta: [number, number],
  expectedRefill: number | null,
  newRefill: number | null,
  profile: string | null = P4,
) {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT updated, temperature_score, familiarity_score, heat_refill
     FROM public.update_practice_learning_state_v2(
       $1, $2, $3, $4, $5, $6, 'neutral', '', $9, $7, $8)`,
    [USER, id, ...expected, ...delta, expectedRefill, newRefill, profile],
  );
  const r = rows[0];
  return [r.updated, r.temperature_score, r.familiarity_score, r.heat_refill];
}

async function read(db: PGlite, id: string, profile: string | null = P4) {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT session_exists, heat_refill FROM public.get_practice_heat_refill($1, $2, $3)`,
    [USER, id, profile],
  );
  assertEquals(rows.length, 1);
  return [rows[0].session_exists, rows[0].heat_refill];
}

Deno.test("舊的計分函式套用前後回傳相同，函式內容沒有被重新定義；套用前新函式不存在", async () => {
  const script: Array<[[number, number], [number, number]]> = [
    [[70, 55], [-4, -1]],
    [[70, 55], [3, 1]],
    [[66, 54], [4, 2]],
    [[70, 56], [40, -40]],
  ];
  const seen = [];
  const bodies = [];
  for (const withTarget of [false, true]) {
    const db = await setup(withTarget);
    await open(db, "s", "game", 70, 55);
    const out = [];
    for (const [expected, delta] of script) {
      out.push(await oldWrite(db, "s", expected, delta));
    }
    seen.push(out);
    bodies.push(
      (await db.query(
        `SELECT proname, pg_get_function_identity_arguments(oid) AS args, md5(prosrc) AS body
         FROM pg_proc
         WHERE proname IN ('update_practice_learning_state', 'commit_practice_chat_turn')
         ORDER BY 1, 2`,
      )).rows,
    );
    if (!withTarget) {
      await assertRejects(() => read(db, "s"), Error, "does not exist");
    }
    await db.close();
  }
  assertEquals(seen[0], seen[1]);
  assertEquals(seen[1][0], [true, 66, 54]);
  assertEquals(bodies[0], bodies[1]);
});

Deno.test("可以重複套用；欄位只多三個、都可以是空的、沒有加任何約束；舊的寫法照樣能新增一列", async () => {
  const db = await setup();
  await db.exec(await sql(TARGET));
  await db.exec(await sql(TARGET));
  const { rows } = await db.query(
    `SELECT column_name, is_nullable, column_default FROM information_schema.columns
     WHERE table_name = 'practice_chat_sessions' AND column_name LIKE 'heat_refill%'
     ORDER BY 1`,
  );
  assertEquals(rows, [
    { column_name: "heat_refill", is_nullable: "YES", column_default: null },
    { column_name: "heat_refill_at", is_nullable: "YES", column_default: null },
    {
      column_name: "heat_refill_profile_id",
      is_nullable: "YES",
      column_default: null,
    },
  ]);
  // 套用前後，這張表的約束一條都沒多（加約束要掃整張表）。
  const constraints = async (d: PGlite) =>
    (await d.query(
      `SELECT conname FROM pg_constraint
       WHERE conrelid = 'public.practice_chat_sessions'::regclass ORDER BY 1`,
    )).rows;
  const before = await setup(false);
  assertEquals(await constraints(db), await constraints(before));
  await before.close();
  await open(db, "fresh", "beginner", 40, 10);
  assertEquals(await read(db, "fresh"), [true, null]);
  await db.close();
});

Deno.test("欄位裡的數字不在 0 到 8（沒有約束擋）：讀的時候當沒有，寫入比對時也當沒有", async () => {
  const db = await setup();
  await open(db, "s", "game", 70, 55);
  await write(db, "s", [70, 55], [-4, -1], null);
  for (const bad of [9, -1, 100]) {
    await db.exec(
      `UPDATE public.practice_chat_sessions SET heat_refill = ${bad} WHERE session_id = 's'`,
    );
    assertEquals(await read(db, "s"), [true, null], String(bad));
    // 以為還有 4 分的寫不進去，帶回來的也是「沒有」。
    assertEquals(await write(db, "s", [66, 54], [4, 2], 4), [
      false,
      66,
      54,
      null,
    ]);
  }
  assertEquals(await write(db, "s", [66, 54], [1, 1], null), [
    true,
    67,
    55,
    0,
  ]);
  await db.close();
});

Deno.test("待補綁著角色：同一場換了角色讀不到、比對時當沒有；換過去那一筆寫入之後，換回來也沒有", async () => {
  const db = await setup();
  await open(db, "s", "game", 94, 80);
  assertEquals(await write(db, "s", [94, 80], [-9, -1], null), [
    true,
    85,
    79,
    8,
  ]);
  assertEquals(await read(db, "s"), [true, 8]);
  // 006 讀同一場：沒有。
  assertEquals(await read(db, "s", P6), [true, null]);
  // 006 以為有 8 分：寫不進去，帶回來的是「沒有」。
  assertEquals(await write(db, "s", [85, 79], [8, 1], 8, P6), [
    false,
    85,
    79,
    null,
  ]);
  // 004 的還在。
  assertEquals(await read(db, "s"), [true, 8]);
  // 006 照「沒有」寫：寫得進去，這一列變成 006 的。
  assertEquals(await write(db, "s", [85, 79], [2, 1], null, P6), [
    true,
    87,
    80,
    0,
  ]);
  assertEquals(await read(db, "s", P6), [true, 0]);
  // 換回 004：沒有；以為還有 8 分的寫不進去。
  assertEquals(await read(db, "s"), [true, null]);
  assertEquals(await write(db, "s", [87, 80], [8, 1], 8), [
    false,
    87,
    80,
    null,
  ]);
  // 006 扣了分留下 3，004 也拿不到。
  await write(db, "s", [87, 80], [-3, 0], 0, P6);
  assertEquals(await read(db, "s", P6), [true, 3]);
  assertEquals(await read(db, "s"), [true, null]);
  // 角色沒給、空字串、太長：拒絕。
  for (const bad of [null, "", "x".repeat(81)]) {
    await assertRejects(() => read(db, "s", bad), Error, "invalid p_");
    await assertRejects(
      () => write(db, "s", [84, 80], [1, 1], null, bad),
      Error,
      "invalid p_",
    );
  }
  // 舊版寫的列（角色那一格是空的、戳記卻對得上）：誰讀都沒有。
  await db.exec(
    `UPDATE public.practice_chat_sessions SET heat_refill_profile_id = NULL WHERE session_id = 's'`,
  );
  assertEquals(await read(db, "s", P6), [true, null]);
  assertEquals(await read(db, "s"), [true, null]);
  await db.close();
});

Deno.test("分數和待補都對得上才寫；對不上不寫、帶回現在的值；同一筆再送一次不會再加", async () => {
  const db = await setup();
  await open(db, "s", "game", 70, 55);
  assertEquals(await read(db, "s"), [true, null]);
  assertEquals(await read(db, "nope"), [false, null]);
  await open(db, "std", "standard", 0, 0);
  assertEquals(await read(db, "std"), [false, null]);

  // 規格的例子：70 度太急 −4、記 4；接好一句 +4、歸 0；再來 +1。
  assertEquals(await write(db, "s", [70, 55], [-4, -1], null), [
    true,
    66,
    54,
    4,
  ]);
  assertEquals(await read(db, "s"), [true, 4]);
  // 預期的待補不對（以為沒有、以為 8）或分數不對：不寫。
  for (
    const [expected, refill] of [
      [[66, 54], null],
      [[66, 54], 8],
      [[70, 55], 4],
      [[66, 55], 4],
    ] as Array<[[number, number], number | null]>
  ) {
    assertEquals(await write(db, "s", expected, [4, 2], refill), [
      false,
      66,
      54,
      4,
    ]);
  }
  assertEquals(await write(db, "s", [66, 54], [4, 2], 4), [true, 70, 56, 0]);
  // 重送：帳本已經是 70／0，對不上。
  assertEquals(await write(db, "s", [66, 54], [4, 2], 4), [
    false,
    70,
    56,
    0,
  ]);
  assertEquals(await write(db, "s", [70, 56], [1, 1], 0), [true, 71, 57, 0]);
  // 沒有這一場：不寫，分數是空的。
  assertEquals(await write(db, "nope", [70, 56], [1, 1], null), [
    false,
    null,
    null,
    null,
  ]);
  await db.close();
});

Deno.test("舊函式改過分數（含 0 分）之後待補失效：預期「沒有」才寫得進去", async () => {
  const db = await setup();
  await open(db, "s", "game", 70, 55);
  await write(db, "s", [70, 55], [-4, -1], null);
  // PGlite 同一條連線裡每一句各自是一筆交易；`oldWrite` 會先等時鐘超過待補的戳記。
  assertEquals(await oldWrite(db, "s", [66, 54], [2, 1]), [true, 68, 55]);
  assertEquals(await read(db, "s"), [true, null]);
  assertEquals(await write(db, "s", [68, 55], [4, 2], 4), [
    false,
    68,
    55,
    null,
  ]);
  assertEquals(await write(db, "s", [68, 55], [-3, 0], null), [
    true,
    65,
    55,
    3,
  ]);
  assertEquals(await oldWrite(db, "s", [65, 55], [0, 0]), [true, 65, 55]);
  assertEquals(await read(db, "s"), [true, null]);
  await db.close();
});

Deno.test("一輪的加減上限跟舊函式一樣（新手 ±12、Game ±18）、分數夾在 0 到 100；不合法的待補被拒絕、不改到分數", async () => {
  const db = await setup();
  await open(db, "b", "beginner", 50, 20);
  await open(db, "g", "game", 50, 20);
  assertEquals(await write(db, "b", [50, 20], [18, -30], null), [
    true,
    62,
    8,
    0,
  ]);
  assertEquals(await write(db, "g", [50, 20], [30, -30], null), [
    true,
    68,
    2,
    0,
  ]);
  assertEquals(await write(db, "g", [68, 2], [-18, -18], 0), [
    true,
    50,
    0,
    8,
  ]);
  for (const expected of [9, -1]) {
    await assertRejects(
      () => write(db, "g", [50, 0], [1, 1], expected),
      Error,
      "invalid p_expected_heat_refill",
    );
  }
  for (const rule of [null, "", "TRACK", "track ", "drop", "4"]) {
    await assertRejects(
      () => write(db, "g", [50, 0], [1, 1], 8, P4, rule),
      Error,
      "invalid p_heat_refill_rule",
    );
  }
  assertEquals(await read(db, "g"), [true, 8]);
  await db.close();
});

// ── 照實際少掉的度數記（Bruce 2027-01-01 回覆第二節「待補怎麼記」）──
Deno.test("track：待補照這一筆實際寫入的溫度變化算。2 度被扣 4 分只掉 2 度記 2；0 度沒掉分不留待補；超過一輪上限、貼著 100 度也照實際的", async () => {
  const db = await setup();
  // 2 度被扣 4 分：只掉 2 度，記 2（不是 4）。
  await open(db, "low", "game", 2, 30);
  assertEquals(await write(db, "low", [2, 30], [-4, -1], null), [
    true,
    0,
    29,
    2,
  ]);
  assertEquals(await read(db, "low"), [true, 2]);
  // 已經 0 度再被扣：一度都沒掉，待補原樣是 2。
  assertEquals(await write(db, "low", [0, 29], [-4, -1], 2), [true, 0, 28, 2]);
  // 升 1 度抵 1 度；升 5 度把剩下的 1 度抵完，不會變成負的。
  assertEquals(await write(db, "low", [0, 28], [1, 1], 2), [true, 1, 29, 1]);
  assertEquals(await write(db, "low", [1, 29], [5, 1], 1), [true, 6, 30, 0]);

  // 0 度、從來沒有待補：被扣 4 分、沒掉分 → 待補是 0（有效的 0，不是 4）。
  await open(db, "zero", "beginner", 0, 10);
  assertEquals(await write(db, "zero", [0, 10], [-4, -1], null), [
    true,
    0,
    9,
    0,
  ]);
  assertEquals(await read(db, "zero"), [true, 0]);
  assertEquals(await write(db, "zero", [0, 9], [-12, -1], 0), [true, 0, 8, 0]);

  // 每一個起點溫度 × 幾種扣分：記下來的就是帳本實際掉的度數（最多 8）。
  await open(db, "grid", "game", 50, 50);
  for (const start of [0, 1, 2, 3, 5, 8, 9, 50]) {
    for (const delta of [-1, -4, -8, -9, -18, -30]) {
      await db.exec(
        `UPDATE public.practice_chat_sessions
         SET temperature_score = ${start}, familiarity_score = 50,
             heat_refill = NULL, heat_refill_at = NULL
         WHERE session_id = 'grid'`,
      );
      const after = Math.max(0, start + Math.max(-18, delta));
      assertEquals(
        await write(db, "grid", [start, 50], [delta, 0], null),
        [true, after, 50, Math.min(8, start - after)],
        `${start} ${delta}`,
      );
    }
  }

  // 一輪的加減上限也算在內：新手送 −30 只掉 12 度；待補最多 8。原本有 3 也是加上實際掉的。
  await open(db, "cap", "beginner", 50, 20);
  assertEquals(await write(db, "cap", [50, 20], [-5, 0], null), [
    true,
    45,
    20,
    5,
  ]);
  assertEquals(await write(db, "cap", [45, 20], [-2, 0], 5), [true, 43, 20, 7]);
  assertEquals(await write(db, "cap", [43, 20], [-30, 0], 7), [
    true,
    31,
    20,
    8,
  ]);

  // 貼著 100 度：加 5 分只升 2 度，待補只抵 2。
  await open(db, "top", "game", 98, 80);
  await db.exec(
    `UPDATE public.practice_chat_sessions
     SET heat_refill = 6, heat_refill_at = temperature_updated_at,
         heat_refill_profile_id = '${P4}'
     WHERE session_id = 'top'`,
  );
  assertEquals(await read(db, "top"), [true, 6]);
  assertEquals(await write(db, "top", [98, 80], [5, 1], 6), [true, 100, 81, 4]);
  await db.close();
});

Deno.test("keep：待補原樣（沒有就是 0），分數照寫；clear：歸 0。兩種都不看溫度動了幾度", async () => {
  const db = await setup();
  await open(db, "s", "game", 70, 55);
  await write(db, "s", [70, 55], [-4, -1], null);
  assertEquals(await read(db, "s"), [true, 4]);
  // 不計分的那一句接住了：分數照加，待補不用也不減。
  assertEquals(await write(db, "s", [66, 54], [1, 1], 4, P4, "keep"), [
    true,
    67,
    55,
    4,
  ]);
  // 不計分、0 分：還是 4。
  assertEquals(await write(db, "s", [67, 55], [0, 0], 4, P4, "keep"), [
    true,
    67,
    55,
    4,
  ]);
  // 大的失誤：扣 9 度，一度都不記，之前的也清掉。
  assertEquals(await write(db, "s", [67, 55], [-9, -2], 4, P4, "clear"), [
    true,
    58,
    53,
    0,
  ]);
  // 沒有待補時 keep：寫成有效的 0。
  await open(db, "t", "beginner", 40, 10);
  assertEquals(await write(db, "t", [40, 10], [2, 1], null, P4, "keep"), [
    true,
    42,
    11,
    0,
  ]);
  assertEquals(await read(db, "t"), [true, 0]);
  // 對不上時不管哪一種做法都不寫、帶回現值。
  for (const rule of ["track", "keep", "clear"]) {
    assertEquals(await write(db, "s", [67, 55], [-4, 0], 4, P4, rule), [
      false,
      58,
      53,
      0,
    ]);
  }
  await db.close();
});

// ── 新舊版 Edge 混著跑（主審第 1 輪 P1）：v2 原樣留著 ──
Deno.test("v2 照舊（`828407f49` 的測試原樣搬來）：請求帶的數字照寫、對不上不寫、重送不再加、上限與不合法參數", async () => {
  const db = await setup();
  await open(db, "s", "game", 70, 55);
  // 規格的例子：70 度太急 −4、記 4；接好一句 +4、歸 0；再來 +1。
  assertEquals(await writeV2(db, "s", [70, 55], [-4, -1], null, 4), [
    true,
    66,
    54,
    4,
  ]);
  assertEquals(await read(db, "s"), [true, 4]);
  for (
    const [expected, refill] of [
      [[66, 54], null],
      [[66, 54], 8],
      [[70, 55], 4],
      [[66, 55], 4],
    ] as Array<[[number, number], number | null]>
  ) {
    assertEquals(await writeV2(db, "s", expected, [4, 2], refill, 0), [
      false,
      66,
      54,
      4,
    ]);
  }
  assertEquals(await writeV2(db, "s", [66, 54], [4, 2], 4, 0), [
    true,
    70,
    56,
    0,
  ]);
  assertEquals(await writeV2(db, "s", [66, 54], [4, 2], 4, 0), [
    false,
    70,
    56,
    0,
  ]);
  assertEquals(await writeV2(db, "s", [70, 56], [1, 1], 0, 0), [
    true,
    71,
    57,
    0,
  ]);
  // v2 不看溫度動了幾度：0 分也可以寫 4（舊版照判定扣幾分記）。
  assertEquals(await writeV2(db, "s", [71, 57], [0, 0], 0, 4), [
    true,
    71,
    57,
    4,
  ]);
  await open(db, "g", "game", 50, 20);
  assertEquals(await writeV2(db, "g", [50, 20], [30, -30], null, 0), [
    true,
    68,
    2,
    0,
  ]);
  for (
    const [expected, next] of [[null, 9], [null, -1], [9, 0], [-1, 0], [
      null,
      null,
    ]] as Array<[number | null, number | null]>
  ) {
    await assertRejects(
      () => writeV2(db, "g", [68, 2], [1, 1], expected, next),
      Error,
      "invalid p_",
    );
  }
  // 舊函式一寫，v2 記的待補也失效。
  await writeV2(db, "g", [68, 2], [-4, 0], 0, 4);
  assertEquals(await oldWrite(db, "g", [64, 2], [0, 0]), [true, 64, 2]);
  assertEquals(await read(db, "g"), [true, null]);
  // 兩支各自只有一個版本，最後一個參數的型別不同。
  const { rows } = await db.query<{ name: string; args: string }>(
    `SELECT proname AS name, pg_get_function_identity_arguments(oid) AS args
     FROM pg_proc WHERE proname LIKE 'update_practice_learning_state_v%' ORDER BY proname`,
  );
  assertEquals(rows.map((r) => r.name), [
    "update_practice_learning_state_v2",
    "update_practice_learning_state_v3",
  ]);
  assert(rows[0].args.endsWith("p_new_heat_refill integer"), rows[0].args);
  assert(rows[1].args.endsWith("p_heat_refill_rule text"), rows[1].args);
  await db.close();
});

Deno.test("主審的混版劇本：新版（v3）扣 4 度留待補 4 → 舊版（v2）下一輪 0 分 → 新版再接好一句升回 70、待補歸 0", async () => {
  const db = await setup();
  await open(db, "s", "game", 70, 55);
  assertEquals(await write(db, "s", [70, 55], [-4, -1], null), [
    true,
    66,
    54,
    4,
  ]);
  // 舊版 Edge：讀到 4、這一輪 0 分、照它的算法新的待補還是 4，打 v2。
  assertEquals(await read(db, "s"), [true, 4]);
  assertEquals(await writeV2(db, "s", [66, 54], [0, 0], 4, 4), [
    true,
    66,
    54,
    4,
  ]);
  // 新版：待補還讀得到，接好一句補回來。
  assertEquals(await read(db, "s"), [true, 4]);
  assertEquals(await write(db, "s", [66, 54], [4, 2], 4), [true, 70, 56, 0]);
  await db.close();
});

Deno.test("v2 與 v3 在同一列上交錯：待補不會復活、不超過 8、不會寫壞；舊版那幾輪照判定扣幾分記（舊版原本的行為）", async () => {
  const db = await setup();
  // 一、舊版扣 4（記 4）→ 新版加 4：歸 0；之後兩支都讀到 0，誰也補不到第二次。
  await open(db, "a", "game", 70, 55);
  await writeV2(db, "a", [70, 55], [-4, -1], null, 4);
  assertEquals(await write(db, "a", [66, 54], [4, 2], 4), [true, 70, 56, 0]);
  assertEquals(await writeV2(db, "a", [66, 54], [4, 2], 4, 0), [
    false,
    70,
    56,
    0,
  ]);
  assertEquals(await write(db, "a", [66, 54], [4, 2], 4), [false, 70, 56, 0]);
  // 二、新版在 2 度掉 2 度記 2 → 舊版加 1 分（它算 2−1＝1）→ 新版再加 5：歸 0、不變負。
  await open(db, "b", "game", 2, 30);
  assertEquals(await write(db, "b", [2, 30], [-4, 0], null), [true, 0, 30, 2]);
  assertEquals(await writeV2(db, "b", [0, 30], [1, 0], 2, 1), [
    true,
    1,
    30,
    1,
  ]);
  assertEquals(await write(db, "b", [1, 30], [5, 0], 1), [true, 6, 30, 0]);
  // 三、舊版在 0 度被扣 4 分：溫度沒掉、它照樣記 4（舊版的行為，混版期間還會有）→ 新版接著
  //     加 3 度抵 3、剩 1；最多就是舊版自己會記的那個數，不會更多。
  await open(db, "c", "game", 0, 30);
  assertEquals(await writeV2(db, "c", [0, 30], [-4, 0], null, 4), [
    true,
    0,
    30,
    4,
  ]);
  assertEquals(await write(db, "c", [0, 30], [3, 0], 4), [true, 3, 30, 1]);
  // 四、兩邊輪流扣：新版記到 8，舊版再帶 8、新版再扣，都停在 8。
  await open(db, "d", "game", 70, 55);
  await write(db, "d", [70, 55], [-5, 0], null);
  await writeV2(db, "d", [65, 55], [-2, 0], 5, 7);
  assertEquals(await write(db, "d", [63, 55], [-9, 0], 7), [true, 54, 55, 8]);
  assertEquals(await writeV2(db, "d", [54, 55], [-4, 0], 8, 8), [
    true,
    50,
    55,
    8,
  ]);
  // 五、新版清掉（大失誤）之後，舊版帶著舊的預期值（8）寫不進去；照現值（0）寫、0 分，還是 0。
  assertEquals(await write(db, "d", [50, 55], [-9, 0], 8, P4, "clear"), [
    true,
    41,
    55,
    0,
  ]);
  assertEquals(await writeV2(db, "d", [41, 55], [0, 0], 8, 8), [
    false,
    41,
    55,
    0,
  ]);
  assertEquals(await writeV2(db, "d", [41, 55], [0, 0], 0, 0), [
    true,
    41,
    55,
    0,
  ]);
  // 六、新版 keep（不計分那一句）之後舊版照讀照寫。
  await open(db, "e", "game", 70, 55);
  await write(db, "e", [70, 55], [-4, -1], null);
  assertEquals(await write(db, "e", [66, 54], [1, 1], 4, P4, "keep"), [
    true,
    67,
    55,
    4,
  ]);
  assertEquals(await writeV2(db, "e", [67, 55], [1, 0], 4, 3), [
    true,
    68,
    55,
    3,
  ]);
  // 七、換角色：舊版用 006 寫過之後，004 在新版讀不到、以為還有的寫不進去。
  assertEquals(await writeV2(db, "e", [68, 55], [1, 0], null, 0, P6), [
    true,
    69,
    55,
    0,
  ]);
  assertEquals(await read(db, "e"), [true, null]);
  assertEquals(await write(db, "e", [69, 55], [3, 0], 3), [
    false,
    69,
    55,
    null,
  ]);
  // 八、舊的計分函式（更舊的 Edge，或讀失敗的那一輪）寫過之後，兩支都當沒有。
  await open(db, "f", "game", 70, 55);
  await write(db, "f", [70, 55], [-4, -1], null);
  await oldWrite(db, "f", [66, 54], [0, 0]);
  assertEquals(await read(db, "f"), [true, null]);
  assertEquals(await writeV2(db, "f", [66, 54], [4, 2], 4, 0), [
    false,
    66,
    54,
    null,
  ]);
  assertEquals(await write(db, "f", [66, 54], [4, 2], 4), [
    false,
    66,
    54,
    null,
  ]);
  await db.close();
});

Deno.test("三支新函式只有 service_role 能呼叫，都是 SECURITY DEFINER、search_path 固定；v2 的函式本體跟 828407f49 那一版一樣", async () => {
  const db = await setup();
  const { rows } = await db.query(
    `SELECT p.proname,
            p.prosecdef,
            array_to_string(p.proconfig, ',') AS config,
            has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
            has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
     FROM pg_proc p
     WHERE p.proname IN ('get_practice_heat_refill', 'update_practice_learning_state_v2',
                         'update_practice_learning_state_v3')
     ORDER BY 1`,
  );
  const expected = {
    prosecdef: true,
    config: "search_path=public",
    anon: false,
    authenticated: false,
    service_role: true,
  };
  assertEquals(rows, [
    { proname: "get_practice_heat_refill", ...expected },
    { proname: "update_practice_learning_state_v2", ...expected },
    { proname: "update_practice_learning_state_v3", ...expected },
  ]);
  // `git show 828407f49:supabase/migrations/20261231120000_practice_heat_refill.sql` 裡 v2
  // 兩個 $$ 之間那一段的 md5。這個數字變了＝有人動到 v2 的本體，還沒換版的 Edge 會受影響。
  const body = await db.query<{ md5: string }>(
    `SELECT md5(prosrc) AS md5 FROM pg_proc WHERE proname = 'update_practice_learning_state_v2'`,
  );
  assertEquals(body.rows, [{ md5: "b398810755b19735b91490ad4c6ffea0" }]);
  await db.close();
});
