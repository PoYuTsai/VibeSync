// 小失誤補得快的 migration（20261231120000_practice_heat_refill.sql）真 Postgres 契約測試。
// 用 PGlite 套用真實 migration，驗：舊函式套用前後行為不變、新函式「分數和待補都對得上才寫」、
// 待補綁著角色、舊函式一寫待補就失效、可以重複套用、沒有 CHECK 約束、只有 service_role 能呼叫。
// PGlite 只有一條連線，兩個請求真的同時寫的情形在送審時另外用本機 PostgreSQL 多條連線演練。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import {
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

async function oldWrite(
  db: PGlite,
  id: string,
  expected: [number, number],
  delta: [number, number],
) {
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
  await write(db, "s", [70, 55], [-4, -1], null, 4);
  for (const bad of [9, -1, 100]) {
    await db.exec(
      `UPDATE public.practice_chat_sessions SET heat_refill = ${bad} WHERE session_id = 's'`,
    );
    assertEquals(await read(db, "s"), [true, null], String(bad));
    // 以為還有 4 分的寫不進去，帶回來的也是「沒有」。
    assertEquals(await write(db, "s", [66, 54], [4, 2], 4, 0), [
      false,
      66,
      54,
      null,
    ]);
  }
  assertEquals(await write(db, "s", [66, 54], [1, 1], null, 0), [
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
  assertEquals(await write(db, "s", [94, 80], [-9, -1], null, 8), [
    true,
    85,
    79,
    8,
  ]);
  assertEquals(await read(db, "s"), [true, 8]);
  // 006 讀同一場：沒有。
  assertEquals(await read(db, "s", P6), [true, null]);
  // 006 以為有 8 分：寫不進去，帶回來的是「沒有」。
  assertEquals(await write(db, "s", [85, 79], [8, 1], 8, 0, P6), [
    false,
    85,
    79,
    null,
  ]);
  // 004 的還在。
  assertEquals(await read(db, "s"), [true, 8]);
  // 006 照「沒有」寫：寫得進去，這一列變成 006 的。
  assertEquals(await write(db, "s", [85, 79], [2, 1], null, 0, P6), [
    true,
    87,
    80,
    0,
  ]);
  assertEquals(await read(db, "s", P6), [true, 0]);
  // 換回 004：沒有；以為還有 8 分的寫不進去。
  assertEquals(await read(db, "s"), [true, null]);
  assertEquals(await write(db, "s", [87, 80], [8, 1], 8, 0), [
    false,
    87,
    80,
    null,
  ]);
  // 006 扣了分留下 3，004 也拿不到。
  await write(db, "s", [87, 80], [-3, 0], 0, 3, P6);
  assertEquals(await read(db, "s", P6), [true, 3]);
  assertEquals(await read(db, "s"), [true, null]);
  // 角色沒給、空字串、太長：拒絕。
  for (const bad of [null, "", "x".repeat(81)]) {
    await assertRejects(() => read(db, "s", bad), Error, "invalid p_");
    await assertRejects(
      () => write(db, "s", [84, 80], [1, 1], null, 0, bad),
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
  assertEquals(await write(db, "s", [70, 55], [-4, -1], null, 4), [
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
    assertEquals(await write(db, "s", expected, [4, 2], refill, 0), [
      false,
      66,
      54,
      4,
    ]);
  }
  assertEquals(await write(db, "s", [66, 54], [4, 2], 4, 0), [true, 70, 56, 0]);
  // 重送：帳本已經是 70／0，對不上。
  assertEquals(await write(db, "s", [66, 54], [4, 2], 4, 0), [
    false,
    70,
    56,
    0,
  ]);
  assertEquals(await write(db, "s", [70, 56], [1, 1], 0, 0), [true, 71, 57, 0]);
  // 沒有這一場：不寫，分數是空的。
  assertEquals(await write(db, "nope", [70, 56], [1, 1], null, 0), [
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
  await write(db, "s", [70, 55], [-4, -1], null, 4);
  // PGlite 同一條連線裡每一句各自是一筆交易，now() 會前進。
  assertEquals(await oldWrite(db, "s", [66, 54], [2, 1]), [true, 68, 55]);
  assertEquals(await read(db, "s"), [true, null]);
  assertEquals(await write(db, "s", [68, 55], [4, 2], 4, 0), [
    false,
    68,
    55,
    null,
  ]);
  assertEquals(await write(db, "s", [68, 55], [-3, 0], null, 3), [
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
  assertEquals(await write(db, "b", [50, 20], [18, -30], null, 0), [
    true,
    62,
    8,
    0,
  ]);
  assertEquals(await write(db, "g", [50, 20], [30, -30], null, 0), [
    true,
    68,
    2,
    0,
  ]);
  assertEquals(await write(db, "g", [68, 2], [-18, -18], 0, 8), [
    true,
    50,
    0,
    8,
  ]);
  for (
    const [expected, next] of [[null, 9], [null, -1], [9, 0], [-1, 0], [
      null,
      null,
    ]] as Array<[number | null, number | null]>
  ) {
    await assertRejects(
      () => write(db, "g", [50, 0], [1, 1], expected, next),
      Error,
      "invalid p_",
    );
  }
  assertEquals(await read(db, "g"), [true, 8]);
  await db.close();
});

Deno.test("兩支新函式只有 service_role 能呼叫，都是 SECURITY DEFINER、search_path 固定", async () => {
  const db = await setup();
  const { rows } = await db.query(
    `SELECT p.proname,
            p.prosecdef,
            array_to_string(p.proconfig, ',') AS config,
            has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
            has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
     FROM pg_proc p
     WHERE p.proname IN ('get_practice_heat_refill', 'update_practice_learning_state_v2')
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
  ]);
  await db.close();
});
