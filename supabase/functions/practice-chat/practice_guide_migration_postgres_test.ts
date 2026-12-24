// 首局引導帳號進度（20261222120000_practice_guide_progress.sql、20261224120000_practice_guide_cohort_by_date.sql）
// 的真 Postgres 契約測試。
// 用 PGlite 依序套上真的 migration，再走真的聊天、免費試用與 Hint 結算 RPC 產生證據，逐條驗檔頭的 G1–G12（G2 照後面那支）。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";

const GUIDE_MIGRATION = "20261222120000_practice_guide_progress.sql";
const COHORT_MIGRATION = "20261224120000_practice_guide_cohort_by_date.sql";
const MIGRATIONS = [
  "20260624074944_practice_chat_sessions.sql",
  "20260628120000_practice_beginner_temperature_hint.sql",
  "20260628130000_practice_chat_dual_axis_learning.sql",
  "20260703150000_practice_hint_idempotency.sql",
  "20260707053000_practice_partner_state.sql",
  "20260708120000_practice_game_mode.sql",
  "20260710120000_practice_debrief_idempotency.sql",
  "20260711120000_practice_hint_prefetch.sql",
  "20260711150000_practice_ai_no_canned_fallback.sql",
  "20260712200532_practice_hint_quality_schema_version.sql",
  "20261105120000_practice_free_trial.sql",
  GUIDE_MIGRATION,
  COHORT_MIGRATION,
];

const readMigration = (name: string) =>
  Deno.readTextFile(new URL(`../../migrations/${name}`, import.meta.url));

// 每個案例用自己的新帳號，所以整支共用一個資料庫，不必每次重套 migration。
const db = new PGlite();
await db.exec(`
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN;
  -- 正式環境的預設權限：新表與新函式會自動給這三個角色，migration 要自己收回。
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE TABLE auth.users (id UUID PRIMARY KEY);
  CREATE TABLE public.subscriptions (
    user_id UUID PRIMARY KEY,
    tier TEXT NOT NULL DEFAULT 'starter',
    monthly_messages_used INTEGER NOT NULL DEFAULT 0,
    daily_messages_used INTEGER NOT NULL DEFAULT 0,
    monthly_reset_at TIMESTAMPTZ,
    daily_reset_at TIMESTAMPTZ
  );
  CREATE FUNCTION public.increment_usage(p_user_id UUID, p_amount INTEGER)
  RETURNS VOID LANGUAGE sql AS $$ SELECT 1 $$;
  CREATE FUNCTION public.increment_usage(
    p_user_id UUID, p_amount INTEGER, p_monthly_limit INTEGER, p_daily_limit INTEGER
  ) RETURNS VOID LANGUAGE sql AS $$ SELECT 1 $$;
`);
for (const name of MIGRATIONS) await db.exec(await readMigration(name));

interface Snapshot {
  guideVersion: number;
  revision: number;
  cohort: string;
  setupStep: string;
  hasSuccessfulChat: boolean;
  hasUsedHint: boolean;
  avatarSeen: boolean;
  temperatureSeen: boolean;
  hintSeen: boolean;
  lastDifficulty: string | null;
  lastMode: string | null;
}

interface Result {
  outcome: string;
  snapshot: Snapshot;
  granted?: boolean;
  claimToken?: string;
  expiresAt?: string;
}

const FRESH: Snapshot = {
  guideVersion: 1,
  revision: 1,
  cohort: "new",
  setupStep: "setup",
  hasSuccessfulChat: false,
  hasUsedHint: false,
  avatarSeen: false,
  temperatureSeen: false,
  hintSeen: false,
  lastDifficulty: null,
  lastMode: null,
};

async function newUser(): Promise<string> {
  const id = crypto.randomUUID();
  await db.query("INSERT INTO auth.users VALUES ($1)", [id]);
  await db.query(
    `INSERT INTO public.subscriptions (user_id, monthly_reset_at, daily_reset_at)
     VALUES ($1, now(), now())`,
    [id],
  );
  return id;
}

async function call(sql: string, params: unknown[]): Promise<Result> {
  const { rows } = await db.query<{ result: Result }>(
    `SELECT public.${sql} AS result`,
    params,
  );
  return rows[0].result;
}

const sync = (user: string) => call("sync_practice_guide($1)", [user]);
const advance = (user: string, step: string) =>
  call("advance_practice_guide($1, $2)", [user, step]);
const prefer = (
  user: string,
  revision: number,
  difficulty: string | null,
  mode: string | null,
) =>
  call("set_practice_guide_preference($1, $2, $3, $4)", [
    user,
    revision,
    difficulty,
    mode,
  ]);
const claim = (user: string, cue: string, requestId: string, seconds = 30) =>
  call("claim_practice_guide_cue($1, $2, $3, $4)", [
    user,
    cue,
    requestId,
    seconds,
  ]);
const ack = (user: string, cue: string, token: string) =>
  call("ack_practice_guide_cue($1, $2, $3)", [user, cue, token]);
const release = (user: string, cue: string, token: string) =>
  call("release_practice_guide_cue($1, $2, $3)", [user, cue, token]);

/** 上線日（2026-12-25 00:00 台灣時間）前最後一秒，和上線日整點。 */
const BEFORE_LAUNCH = "2026-12-24T15:59:59Z";
const AT_LAUNCH = "2026-12-24T16:00:00Z";

/** 場次改成在 [at] 建立的：測試不能看執行當天的日期。 */
const openedAt = (user: string, sessionId: string, at: string) =>
  db.query(
    `UPDATE public.practice_chat_sessions SET created_at = $3
     WHERE user_id = $1 AND session_id = $2`,
    [user, sessionId, at],
  );

/** 走真的聊天 commit（一般付費路徑）；[at] 是這一場建立的時間。 */
async function chatTurn(user: string, sessionId: string, at = AT_LAUNCH) {
  await db.query(
    `SELECT * FROM public.commit_practice_chat_turn(
       $1, $2, TRUE, 20, 'beginner', NULL, NULL, NULL, NULL)`,
    [user, sessionId],
  );
  await openedAt(user, sessionId, at);
}

const GENERATED_HINT = '{"generationSource":"model","fallbackUsed":false}';

/** 正式 Hint 或預取：先認領，再記錄；預取的 p_charged 是 FALSE。 */
async function recordHint(
  user: string,
  sessionId: string,
  requestId: string,
  prefetch: boolean,
) {
  await db.query(
    `SELECT * FROM public.claim_practice_hint_generation(
       $1, $2, 5, $3, $4, 'worker')`,
    [user, sessionId, requestId, prefetch],
  );
  await db.query(
    `SELECT * FROM public.record_practice_hint(
       $1, $2, $4, 5, $3, $5::jsonb, $4, 100, 20, 20, 'worker')`,
    [user, sessionId, requestId, !prefetch, GENERATED_HINT],
  );
}

async function leaseCount(user: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.practice_guide_cue_leases
     WHERE user_id = $1`,
    [user],
  );
  return rows[0].n;
}

const expireLeases = (user: string) =>
  db.query(
    `UPDATE public.practice_guide_cue_leases
     SET expires_at = now() - INTERVAL '1 second' WHERE user_id = $1`,
    [user],
  );

Deno.test("G1/G2 全新帳號第一次同步建一列 new；重複同步不改任何東西", async () => {
  const user = await newUser();
  assertEquals(await sync(user), { outcome: "ok", snapshot: FRESH });
  assertEquals((await sync(user)).snapshot, FRESH);
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.practice_guide_progress
     WHERE user_id = $1`,
    [user],
  );
  assertEquals(rows[0].n, 1);
});

Deno.test("G2/G3 上線日前已成功聊過＝legacy；分組只在建列時判一次", async () => {
  const legacy = await newUser();
  await chatTurn(legacy, "old", BEFORE_LAUNCH);
  assertEquals((await sync(legacy)).snapshot, {
    ...FRESH,
    cohort: "legacy",
    hasSuccessfulChat: true,
  });

  // 新帳號先同步、後來才收到第一則回覆：解鎖，但仍是 new；重試同一次同步不再加 revision。
  const fresh = await newUser();
  await sync(fresh);
  await chatTurn(fresh, "first");
  const unlocked = { ...FRESH, revision: 2, hasSuccessfulChat: true };
  assertEquals((await sync(fresh)).snapshot, unlocked);
  assertEquals((await sync(fresh)).snapshot, unlocked);
});

Deno.test("G2 新帳號第一則比同步早入帳，還是 new：溫度計、提示照樣能講", async () => {
  const user = await newUser();
  await chatTurn(user, "first");
  assertEquals((await sync(user)).snapshot, {
    ...FRESH,
    hasSuccessfulChat: true,
  });
  for (
    const [cue, granted] of [
      ["avatar", false],
      ["temperature", true],
      ["hint", true],
    ] as const
  ) {
    assertEquals((await claim(user, cue, "a")).granted, granted, cue);
  }
});

Deno.test("G2 老用戶上線日後又聊，才第一次同步：還是 legacy", async () => {
  const user = await newUser();
  await chatTurn(user, "old", BEFORE_LAUNCH);
  await chatTurn(user, "later");
  assertEquals((await sync(user)).snapshot.cohort, "legacy");
});

Deno.test("G2 上線日前只建了場次、沒有回覆：不是老用戶", async () => {
  const user = await newUser();
  await db.query(
    "INSERT INTO public.practice_chat_sessions (user_id, session_id, created_at) VALUES ($1, 'empty', $2)",
    [user, BEFORE_LAUNCH],
  );
  assertEquals((await sync(user)).snapshot, FRESH);
  // 上線日後在別場聊過也一樣：要同一場又早又有回覆才算。
  const other = await newUser();
  await db.query(
    "INSERT INTO public.practice_chat_sessions (user_id, session_id, created_at) VALUES ($1, 'empty', $2)",
    [other, BEFORE_LAUNCH],
  );
  await chatTurn(other, "first");
  assertEquals((await sync(other)).snapshot.cohort, "new");
});

Deno.test("G3 免費試用的成功回覆也算；只建了場次、沒有回覆不算", async () => {
  const trial = await newUser();
  await sync(trial);
  await db.query(
    "INSERT INTO public.practice_chat_sessions (user_id, session_id) VALUES ($1, 'empty')",
    [trial],
  );
  assertEquals((await sync(trial)).snapshot, FRESH);

  await db.query(
    `SELECT * FROM public.commit_practice_chat_free_trial_turn(
       $1, 'trial', 20, 'beginner', NULL, NULL, NULL, NULL, 6, 3)`,
    [trial],
  );
  assertEquals((await sync(trial)).snapshot.hasSuccessfulChat, true);
});

Deno.test("G3 只有正式取得的 Hint 算用過；預取成功不算，拿預取的結果正式取得才算", async () => {
  const user = await newUser();
  await sync(user);
  await chatTurn(user, "s");

  await recordHint(user, "s", "prefetched", true);
  const { rows } = await db.query<{ state: string }>(
    `SELECT state FROM public.practice_hint_requests WHERE user_id = $1`,
    [user],
  );
  assertEquals(rows.map((row) => row.state), ["prefetched"]);
  assertEquals((await sync(user)).snapshot.hasUsedHint, false);

  await db.query(
    `SELECT * FROM public.settle_prefetched_practice_hint(
       $1, 's', 'prefetched', TRUE, 5, 20, 100, 20)`,
    [user],
  );
  assertEquals((await sync(user)).snapshot.hasUsedHint, true);

  const direct = await newUser();
  await sync(direct);
  await chatTurn(direct, "s");
  await recordHint(direct, "s", "formal", false);
  assertEquals((await sync(direct)).snapshot.hasUsedHint, true);
});

Deno.test("G3 來源列被清掉，已解鎖與用過 Hint 都不回退", async () => {
  const user = await newUser();
  await sync(user);
  await chatTurn(user, "s");
  await recordHint(user, "s", "formal", false);
  const before = (await sync(user)).snapshot;
  await db.query(
    "DELETE FROM public.practice_chat_sessions WHERE user_id = $1",
    [user],
  );
  assertEquals((await sync(user)).snapshot, before);
  assertEquals([before.hasSuccessfulChat, before.hasUsedHint], [true, true]);
});

Deno.test("G4 步驟只前進：重送不變、不倒退，start 沒送到也能直接 done", async () => {
  const user = await newUser();
  // 還沒同步過就先送步驟：照樣建列。
  assertEquals((await advance(user, "start")).snapshot, {
    ...FRESH,
    revision: 2,
    setupStep: "start",
  });
  assertEquals((await advance(user, "start")).snapshot.revision, 2);
  assertEquals((await advance(user, "done")).snapshot.setupStep, "done");
  const after = (await advance(user, "start")).snapshot;
  assertEquals([after.setupStep, after.revision], ["done", 3]);

  const skipped = await newUser();
  assertEquals((await advance(skipped, "done")).snapshot.setupStep, "done");
  await assertRejects(() => advance(skipped, "setup"));
});

Deno.test("G6 沒解鎖不能寫偏好；解鎖後一次只動有給的欄位", async () => {
  const user = await newUser();
  const locked = await prefer(user, 1, "easy", "standard");
  assertEquals(locked, { outcome: "locked", snapshot: FRESH });

  await chatTurn(user, "s");
  const { revision } = (await sync(user)).snapshot;
  const difficulty = await prefer(user, revision, "random", null);
  assertEquals(
    [difficulty.outcome, difficulty.snapshot.lastDifficulty],
    ["ok", "random"],
  );
  assertEquals(difficulty.snapshot.lastMode, null);
  const mode = await prefer(
    user,
    difficulty.snapshot.revision,
    null,
    "game",
  );
  assertEquals(
    [mode.snapshot.lastDifficulty, mode.snapshot.lastMode],
    ["random", "game"],
  );
  // 選到一樣的值不算改變。
  assertEquals(
    (await prefer(user, mode.snapshot.revision, "random", "game")).snapshot,
    mode.snapshot,
  );
  await assertRejects(() => prefer(user, mode.snapshot.revision, "hard", null));
  await assertRejects(() => prefer(user, mode.snapshot.revision, null, null));
  assertEquals((await sync(user)).snapshot, mode.snapshot);
});

Deno.test("G6/G9 過期的 revision 不寫，回最新快照，拿它重試就成功", async () => {
  const user = await newUser();
  await chatTurn(user, "s");
  const { revision } = (await sync(user)).snapshot;
  // 另一台先改了模式。
  const other = await prefer(user, revision, null, "standard");
  const stale = await prefer(user, revision, "easy", null);
  assertEquals(stale, { outcome: "conflict", snapshot: other.snapshot });

  const retried = await prefer(user, stale.snapshot.revision, "easy", null);
  assertEquals(
    [retried.snapshot.lastDifficulty, retried.snapshot.lastMode],
    ["easy", "standard"],
  );
});

Deno.test("G7 兩台同時要同一幕只有一台拿到；同一個 request id 重送拿到同一個 token", async () => {
  const user = await newUser();
  const [a, b] = await Promise.all([
    claim(user, "avatar", "device-a"),
    claim(user, "avatar", "device-b"),
  ]);
  assertEquals([a.granted, b.granted], [true, false]);
  assertEquals([b.claimToken, b.expiresAt], [undefined, undefined]);
  assert(Date.parse(a.expiresAt!) > Date.now());

  const resent = await claim(user, "avatar", "device-a");
  assertEquals(
    [resent.granted, resent.claimToken, resent.expiresAt],
    [true, a.claimToken, a.expiresAt],
  );
  assertEquals((await claim(user, "avatar", "device-b")).granted, false);

  // 不同的幕、不同的帳號互不影響。
  assertEquals((await claim(user, "temperature", "device-b")).granted, true);
  assertEquals(
    (await claim(await newUser(), "avatar", "device-b")).granted,
    true,
  );
  // 顯示權不是進度：不加 revision。
  assertEquals((await sync(user)).snapshot, FRESH);
});

Deno.test("G5/G8 ack 之後永遠不再給；三幕各自獨立；重送 ack 不再改", async () => {
  const user = await newUser();
  const avatar = await claim(user, "avatar", "a");
  const seen = await ack(user, "avatar", avatar.claimToken!);
  assertEquals(seen.snapshot, { ...FRESH, revision: 2, avatarSeen: true });
  assertEquals(
    (await ack(user, "avatar", avatar.claimToken!)).snapshot,
    seen.snapshot,
  );
  assertEquals((await claim(user, "avatar", "a")).granted, false);
  assertEquals((await claim(user, "avatar", "b")).granted, false);

  const temperature = await claim(user, "temperature", "a");
  const hint = await claim(user, "hint", "a");
  assertEquals([temperature.granted, hint.granted], [true, true]);
  // 一幕的 token 不能拿去確認另一幕。
  assertEquals(
    (await ack(user, "hint", temperature.claimToken!)).snapshot.hintSeen,
    false,
  );
  await ack(user, "temperature", temperature.claimToken!);
  const last = (await ack(user, "hint", hint.claimToken!)).snapshot;
  assertEquals(
    [last.avatarSeen, last.temperatureSeen, last.hintSeen],
    [true, true, true],
  );
});

Deno.test("G7/G8 沒顯示就交還，別台馬上拿得到；交還不會動到別台的顯示權或已看過", async () => {
  const user = await newUser();
  const a = await claim(user, "temperature", "device-a");
  assertEquals(
    (await release(user, "temperature", a.claimToken!)).snapshot,
    FRESH,
  );
  const b = await claim(user, "temperature", "device-b");
  assertEquals(b.granted, true);

  await release(user, "temperature", a.claimToken!);
  assertEquals((await claim(user, "temperature", "device-a")).granted, false);

  await ack(user, "temperature", b.claimToken!);
  await release(user, "temperature", b.claimToken!);
  assertEquals((await sync(user)).snapshot.temperatureSeen, true);
});

Deno.test("G7/G8 過期後別台可以接手，舊 token 失效；沒人接手時晚到的 ack 仍算數", async () => {
  const user = await newUser();
  const a = await claim(user, "hint", "device-a");
  await expireLeases(user);
  const b = await claim(user, "hint", "device-b");
  assertEquals(b.granted, true);
  assert(b.claimToken !== a.claimToken);
  assertEquals(
    (await ack(user, "hint", a.claimToken!)).snapshot.hintSeen,
    false,
  );
  assertEquals((await claim(user, "hint", "device-a")).granted, false);

  await expireLeases(user);
  assertEquals(
    (await ack(user, "hint", b.claimToken!)).snapshot.hintSeen,
    true,
  );

  // 自己的顯示權過期後再要一次：給新的 token。
  const alone = await newUser();
  const first = await claim(alone, "avatar", "same");
  await expireLeases(alone);
  const second = await claim(alone, "avatar", "same");
  assertEquals(second.granted, true);
  assert(second.claimToken !== first.claimToken);
});

Deno.test("claim 重新核對：舊戶全部不給、用過 Hint 不給 hint、解鎖後不給 avatar", async () => {
  const legacy = await newUser();
  await chatTurn(legacy, "old", BEFORE_LAUNCH);
  for (const cue of ["avatar", "temperature", "hint"]) {
    assertEquals((await claim(legacy, cue, "a")).granted, false, cue);
  }

  const user = await newUser();
  await sync(user);
  await chatTurn(user, "first");
  assertEquals((await claim(user, "avatar", "a")).granted, false);
  assertEquals((await claim(user, "temperature", "a")).granted, true);
  await recordHint(user, "first", "formal", false);
  const denied = await claim(user, "hint", "a");
  assertEquals([denied.granted, denied.snapshot.hasUsedHint], [false, true]);
  assertEquals(await leaseCount(user), 1);
  assertEquals(await leaseCount(legacy), 0);
});

Deno.test("壞掉的參數整筆退回，不留資料", async () => {
  const user = await newUser();
  for (
    const bad of [
      () => claim(user, "sydney", "a"),
      () => claim(user, "avatar", ""),
      () => claim(user, "avatar", "有空白 的"),
      () => claim(user, "avatar", "a".repeat(65)),
      () => claim(user, "avatar", "a", 0),
      () => claim(user, "avatar", "a", 3600),
    ]
  ) {
    await assertRejects(bad);
  }
  assertEquals(await leaseCount(user), 0);
  // 不存在的帳號建不了列。
  await assertRejects(() => sync(crypto.randomUUID()));
});

Deno.test("G11 三個 API 角色都碰不到表；只有 service_role 能執行六支 RPC，內部工具誰都不行", async () => {
  const { rows: tables } = await db.query<{ name: string; rls: boolean }>(
    `SELECT c.relname AS name, c.relrowsecurity AS rls
     FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname LIKE 'practice_guide%'
       AND c.relkind = 'r' ORDER BY 1`,
  );
  assertEquals(tables, [
    { name: "practice_guide_cue_leases", rls: true },
    { name: "practice_guide_progress", rls: true },
  ]);
  const { rows: policies } = await db.query(
    "SELECT 1 FROM pg_policies WHERE tablename LIKE 'practice_guide%'",
  );
  assertEquals(policies.length, 0);
  const { rows: tableGrants } = await db.query(
    `SELECT r.role, t.name, p.privilege
     FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(role),
          unnest(ARRAY['practice_guide_progress', 'practice_guide_cue_leases']) AS t(name),
          unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p(privilege)
     WHERE has_table_privilege(r.role, 'public.' || t.name, p.privilege)`,
  );
  assertEquals(tableGrants, []);

  const { rows: functions } = await db.query<
    {
      name: string;
      definer: boolean;
      config: string[];
      anon: boolean;
      authed: boolean;
      svc: boolean;
    }
  >(
    `SELECT p.proname AS name, p.prosecdef AS definer, p.proconfig AS config,
            has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authed,
            has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc
     FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname LIKE '%practice_guide%' ORDER BY 1`,
  );
  const config = ["search_path=pg_catalog, pg_temp"];
  const rpc = (name: string) => ({
    name,
    definer: true,
    config,
    anon: false,
    authed: false,
    svc: true,
  });
  const internal = (name: string) => ({
    ...rpc(name),
    definer: false,
    svc: false,
  });
  assertEquals(functions, [
    rpc("ack_practice_guide_cue"),
    rpc("advance_practice_guide"),
    rpc("claim_practice_guide_cue"),
    internal("practice_guide_lock_progress"),
    internal("practice_guide_result"),
    rpc("release_practice_guide_cue"),
    rpc("set_practice_guide_preference"),
    rpc("sync_practice_guide"),
  ]);

  // 真的切成那個角色跑一次。
  const user = await newUser();
  await db.exec("SET ROLE service_role");
  try {
    assertEquals((await sync(user)).snapshot, FRESH);
    await assertRejects(() =>
      db.query("SELECT * FROM public.practice_guide_progress")
    );
    await db.exec("SET ROLE authenticated");
    await assertRejects(() => sync(user));
  } finally {
    await db.exec("RESET ROLE");
  }
});

Deno.test("建外鍵等 auth.users 的鎖有上限，而且只管這一支", async () => {
  const sql = await readMigration(GUIDE_MIGRATION);
  const timeout = sql.indexOf("\nSET LOCAL lock_timeout = '5s';");
  assert(timeout >= 0 && timeout < sql.indexOf("CREATE TABLE"));
  // 套完之後不留在連線上，下一支 migration 不會跟著變 5 秒。
  const { rows } = await db.query("SHOW lock_timeout");
  assertEquals(rows, [{ lock_timeout: "0" }]);
});

Deno.test("G12 刪帳號連帶刪掉進度與顯示權，別人的不動", async () => {
  const user = await newUser();
  const other = await newUser();
  for (const id of [user, other]) await claim(id, "avatar", "a");
  await db.query("DELETE FROM auth.users WHERE id = $1", [user]);
  const { rows } = await db.query<{ user_id: string }>(
    `SELECT user_id FROM public.practice_guide_progress
     WHERE user_id = ANY($1::uuid[])`,
    [[user, other]],
  );
  assertEquals(rows.map((row) => row.user_id), [other]);
  assertEquals([await leaseCount(user), await leaseCount(other)], [0, 1]);
});

Deno.test("只存進度、偏好與顯示權：沒有對話、角色或裝置欄位", async () => {
  const { rows } = await db.query<{ t: string; c: string }>(
    `SELECT table_name AS t, string_agg(column_name, ',' ORDER BY ordinal_position) AS c
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name LIKE 'practice_guide%'
     GROUP BY 1 ORDER BY 1`,
  );
  assertEquals(rows, [
    {
      t: "practice_guide_cue_leases",
      c: "user_id,cue,request_id,claim_token,expires_at",
    },
    {
      t: "practice_guide_progress",
      c: "user_id,guide_version,cohort,setup_step,has_successful_chat," +
        "has_used_hint,avatar_seen,temperature_seen,hint_seen,last_difficulty," +
        "last_mode,revision,created_at,updated_at",
    },
  ]);
});

Deno.test("重套不出錯、不動既有的進度；退回舊規則再套新規則，已經建好的列都不重判", async () => {
  const user = await newUser();
  const before = (await advance(user, "start")).snapshot;

  // 重跑前一支就是退回：先聊後同步的又變成老用戶。
  await db.exec(await readMigration(GUIDE_MIGRATION));
  assertEquals((await sync(user)).snapshot, before);
  const judgedByOldRule = await newUser();
  await chatTurn(judgedByOldRule, "first");
  assertEquals((await sync(judgedByOldRule)).snapshot.cohort, "legacy");

  for (let run = 0; run < 2; run++) {
    await db.exec(await readMigration(COHORT_MIGRATION));
    assertEquals((await sync(user)).snapshot, before);
    assertEquals((await sync(judgedByOldRule)).snapshot.cohort, "legacy");
  }
  const late = await newUser();
  await chatTurn(late, "first");
  assertEquals((await sync(late)).snapshot.cohort, "new");
});
