// Free 試玩 RPC 的真 Postgres 契約測試（ADR #62）。用 PGlite 套用真實 migration。
// 驗上限、換日、付費場不算、原 RPC 行為不變，以及不授權給一般用戶。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const MIGRATIONS = [
  "20260624074944_practice_chat_sessions.sql",
  "20260628120000_practice_beginner_temperature_hint.sql",
  "20260628130000_practice_chat_dual_axis_learning.sql",
  "20260707053000_practice_partner_state.sql",
  "20260708120000_practice_game_mode.sql",
  "20261105120000_practice_free_trial.sql",
];

const USER = "11111111-2222-3333-4444-555555555555";

async function setup() {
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
  for (const name of MIGRATIONS) {
    await db.exec(
      await Deno.readTextFile(
        new URL(`../../migrations/${name}`, import.meta.url),
      ),
    );
  }
  return db;
}

function trialTurn(db: PGlite, sessionId: string) {
  return db.query<{ new_ai_count: number; did_charge: boolean }>(
    `SELECT * FROM public.commit_practice_chat_free_trial_turn(
       $1, $2, 20, 'standard', NULL, NULL, NULL, NULL, 6, 3)`,
    [USER, sessionId],
  );
}

async function ageSessions(db: PGlite) {
  await db.exec(`
    UPDATE public.practice_chat_sessions
    SET free_trial_counted_at = free_trial_counted_at - INTERVAL '2 days'
    WHERE free_trial_counted_at IS NOT NULL`);
}

async function usageCount(db: PGlite) {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM public.usage_calls",
  );
  return rows[0].n;
}

Deno.test("一天第 4 場被擋，隔天可再開，第 7 場被擋", async () => {
  const db = await setup();
  for (const id of ["a", "b", "c"]) {
    assertEquals((await trialTurn(db, id)).rows[0].did_charge, true);
  }
  await assertRejects(
    () => trialTurn(db, "d"),
    Error,
    "PRACTICE_FREE_TRIAL_DAILY_USED",
  );
  assertEquals(await usageCount(db), 3);

  await ageSessions(db);
  for (const id of ["d", "e", "f"]) await trialTurn(db, id);
  await ageSessions(db);
  await assertRejects(
    () => trialTurn(db, "g"),
    Error,
    "PRACTICE_FREE_TRIAL_TOTAL_USED",
  );
  assertEquals(await usageCount(db), 6);
  await db.close();
});

Deno.test("同一場繼續聊不多算，上限已滿也能接回", async () => {
  const db = await setup();
  for (const id of ["a", "b", "c"]) await trialTurn(db, id);
  const second = await trialTurn(db, "a");
  assertEquals(second.rows[0], { new_ai_count: 2, did_charge: false });
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.practice_chat_sessions
     WHERE free_trial_counted_at IS NOT NULL`,
  );
  assertEquals(rows[0].n, 3);
  assertEquals(await usageCount(db), 3);
  await db.close();
});

Deno.test("被擋時不留下場次資料", async () => {
  const db = await setup();
  for (const id of ["a", "b", "c"]) await trialTurn(db, id);
  await assertRejects(() => trialTurn(db, "d"));
  const { rows } = await db.query(
    "SELECT 1 FROM public.practice_chat_sessions WHERE session_id = 'd'",
  );
  assertEquals(rows.length, 0);
  await db.close();
});

Deno.test("付費時開的場不算進 Free，原 RPC 不押時間戳", async () => {
  const db = await setup();
  for (const id of ["p1", "p2", "p3", "p4", "p5", "p6", "p7"]) {
    await db.query(
      `SELECT * FROM public.commit_practice_chat_turn(
         $1, $2, TRUE, 20, 'standard', NULL, NULL, NULL, NULL)`,
      [USER, id],
    );
  }
  assertEquals((await trialTurn(db, "free-1")).rows[0].did_charge, true);
  await db.close();
});

Deno.test("一般用戶不能直接呼叫試玩 RPC", async () => {
  const db = await setup();
  const { rows } = await db.query<
    { anon: boolean; authed: boolean; svc: boolean }
  >(
    `SELECT
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authed,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc
     FROM pg_proc p WHERE p.proname = 'commit_practice_chat_free_trial_turn'`,
  );
  assertEquals(rows[0], { anon: false, authed: false, svc: true });
  await db.close();
});
