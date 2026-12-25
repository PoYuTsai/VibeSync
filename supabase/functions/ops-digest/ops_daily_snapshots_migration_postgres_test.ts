// 維運每日日帳（20261225120000_ops_daily_snapshots.sql）的真 Postgres 契約測試。
// 用 PGlite 建出彙總函式會讀的那幾張表（只建用到的欄位），套上真的 migration，
// 逐條驗檔頭的 S1–S6。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";

const MIGRATION = "20261225120000_ops_daily_snapshots.sql";
const migrationSql = await Deno.readTextFile(
  new URL(`../../migrations/${MIGRATION}`, import.meta.url),
);

// 第二支只重建彙總函式（內部測試帳號不算進兩個警告數字）；兩支照順序都套。
const FOLLOW_UP = "20261226120000_ops_snapshot_exclude_test_accounts.sql";
const followUpSql = await Deno.readTextFile(
  new URL(`../../migrations/${FOLLOW_UP}`, import.meta.url),
);

// 第三支也只重建彙總函式（用戶數不含內部測試帳號）。
const USERS_FOLLOW_UP =
  "20261228120000_ops_snapshot_users_exclude_test_accounts.sql";
const usersFollowUpSql = await Deno.readTextFile(
  new URL(`../../migrations/${USERS_FOLLOW_UP}`, import.meta.url),
);

const DAY = "2026-12-24";
// 台北 12/24 的範圍是 UTC 12/23 16:00 到 12/24 16:00。
const IN_DAY = "2026-12-24T03:00:00Z";
const IN_DAY_LATE = "2026-12-24T15:59:59Z";
const BEFORE_DAY = "2026-12-23T15:59:59Z";
const AFTER_DAY = "2026-12-24T16:00:00Z";
const EARLIER_THIS_MONTH = "2026-12-05T03:00:00Z";
const LAST_MONTH = "2026-11-30T15:00:00Z";

const U = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function freshDb(options: { withCron?: boolean } = {}): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    -- 正式環境的 service_role 不受 RLS 限制（BYPASSRLS），這裡照樣建。
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    -- 正式環境的預設權限：新表與新函式會自動給這三個角色，migration 要自己收回。
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE TABLE public.users (id UUID PRIMARY KEY, created_at TIMESTAMPTZ);
    CREATE TABLE public.test_users (user_id UUID);
    CREATE TABLE public.subscriptions (
      user_id UUID PRIMARY KEY, tier TEXT, status TEXT,
      expires_at TIMESTAMPTZ, revenuecat_environment TEXT
    );
    CREATE TABLE public.revenue_events (
      event_type TEXT, price_usd NUMERIC, event_timestamp TIMESTAMPTZ,
      raw_payload JSONB
    );
    CREATE TABLE public.webhook_logs (
      source TEXT, payload JSONB, created_at TIMESTAMPTZ
    );
    CREATE TABLE public.ai_logs (
      user_id UUID, status TEXT, cost_usd NUMERIC, created_at TIMESTAMPTZ
    );
    CREATE TABLE public.practice_chat_sessions (
      user_id UUID, updated_at TIMESTAMPTZ
    );
    CREATE TABLE public.funnel_events (user_id UUID, created_at TIMESTAMPTZ);
    CREATE TABLE public.practice_chat_daily_cost (
      day DATE PRIMARY KEY, spent_usd NUMERIC
    );
    CREATE TABLE public.practice_circle_daily_cost (
      cost_date DATE PRIMARY KEY, spent_usd NUMERIC
    );
    CREATE TABLE public.feedback (rating TEXT, created_at TIMESTAMPTZ);
    CREATE TABLE public.practice_circle_reports (created_at TIMESTAMPTZ);
  `);
  if (options.withCron) {
    await db.exec(`
      CREATE SCHEMA cron;
      CREATE TABLE cron.job_run_details (status TEXT, start_time TIMESTAMPTZ);
    `);
  }
  await db.exec(migrationSql);
  await db.exec(followUpSql);
  await db.exec(usersFollowUpSql);
  return db;
}

// deno-lint-ignore no-explicit-any
async function build(db: PGlite, day = DAY): Promise<any> {
  const result = await db.query<{ snapshot: unknown }>(
    "SELECT public.ops_build_daily_snapshot($1::date) AS snapshot",
    [day],
  );
  return result.rows[0].snapshot;
}

async function seedSubscription(
  db: PGlite,
  n: number,
  row: {
    tier: string;
    status?: string;
    expires?: string | null;
    env?: string | null;
  },
) {
  await db.query(
    `INSERT INTO public.subscriptions
       (user_id, tier, status, expires_at, revenuecat_environment)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      U(n),
      row.tier,
      row.status ?? "active",
      row.expires ?? null,
      row.env ?? null,
    ],
  );
}

async function seedRevenue(
  db: PGlite,
  row: {
    type: string;
    usd?: number;
    at: string;
    env?: string;
    reason?: string;
  },
) {
  await db.query(
    `INSERT INTO public.revenue_events
       (event_type, price_usd, event_timestamp, raw_payload)
     VALUES ($1, $2, $3, $4)`,
    [
      row.type,
      row.usd ?? 0,
      row.at,
      JSON.stringify({
        environment: row.env ?? "PRODUCTION",
        cancel_reason: row.reason ?? null,
      }),
    ],
  );
}

Deno.test("空資料庫：每個區塊都算得出來而且是 0，只有排程是未取得", async () => {
  const db = await freshDb();
  const s = await build(db);
  assertEquals(s.version, 3);
  assertEquals(s.day, DAY);
  assertEquals(s.unavailable, ["cron"]);
  assertEquals(s.cron, null);
  assertEquals(s.users, { total: 0, new: 0, active: 0, test_accounts: 0 });
  assertEquals(s.subscriptions.paid_production, 0);
  assertEquals(s.revenue.gross_usd, 0);
  assertEquals(s.revenue.month_to_date_gross_usd, 0);
  assertEquals(s.webhook, { received: 0, ignored: 0, last_received_at: null });
  assertEquals(s.ai.calls, 0);
  assertEquals(s.cost, { practice_usd: 0, circle_usd: 0 });
  assertEquals(s.feedback, {
    feedback: 0,
    feedback_negative: 0,
    circle_reports: 0,
  });
});

Deno.test("一天的範圍是台北日：邊界前後一秒各算在對的那一天", async () => {
  const db = await freshDb();
  await db.query(
    `INSERT INTO public.users (id, created_at) VALUES
       ($1, $5), ($2, $6), ($3, $7), ($4, $8)`,
    [U(1), U(2), U(3), U(4), BEFORE_DAY, IN_DAY, IN_DAY_LATE, AFTER_DAY],
  );
  const s = await build(db);
  assertEquals(s.window_start, "2026-12-23T16:00:00+00:00");
  assertEquals(s.window_end, "2026-12-24T16:00:00+00:00");
  assertEquals(s.users.new, 2);
  // 總數算到當天結束為止，隔天才註冊的不算。
  assertEquals(s.users.total, 3);
});

Deno.test("活躍人數：三個來源取聯集，同一個人只算一次", async () => {
  const db = await freshDb();
  await db.query(
    `INSERT INTO public.ai_logs (user_id, status, cost_usd, created_at)
     VALUES ($1, 'success', 0.1, $3), ($1, 'success', 0.1, $3),
            ($2, 'success', 0.1, $4), (NULL, 'success', 0.1, $3)`,
    [U(1), U(2), IN_DAY, BEFORE_DAY],
  );
  await db.query(
    `INSERT INTO public.practice_chat_sessions (user_id, updated_at)
     VALUES ($1, $3), ($2, $3)`,
    [U(1), U(3), IN_DAY],
  );
  await db.query(
    `INSERT INTO public.funnel_events (user_id, created_at) VALUES ($1, $2)`,
    [U(4), IN_DAY_LATE],
  );
  const s = await build(db);
  // U1（兩個來源）、U3、U4；U2 是前一天的。
  assertEquals(s.users.active, 3);
});

Deno.test("U1 用戶數：總數、新註冊、有使用都不算內部測試帳號", async () => {
  const db = await freshDb();
  // 1、2 是外部用戶（1 當天註冊）；3、4 是內部帳號（3 當天註冊）。
  await db.query(
    `INSERT INTO public.users (id, created_at)
     VALUES ($1, $5), ($2, $6), ($3, $5), ($4, $6)`,
    [U(1), U(2), U(3), U(4), IN_DAY, BEFORE_DAY],
  );
  await db.query(
    "INSERT INTO public.test_users (user_id) VALUES ($1), ($2), ($2)",
    [U(3), U(4)],
  );
  // 當天有動作：外部 2（分析）、內部 3（練習）、內部 4（漏斗事件）。
  await db.query(
    `INSERT INTO public.ai_logs (user_id, status, cost_usd, created_at)
     VALUES ($1, 'success', 0.1, $2)`,
    [U(2), IN_DAY],
  );
  await db.query(
    `INSERT INTO public.practice_chat_sessions (user_id, updated_at)
     VALUES ($1, $2)`,
    [U(3), IN_DAY],
  );
  await db.query(
    `INSERT INTO public.funnel_events (user_id, created_at) VALUES ($1, $2)`,
    [U(4), IN_DAY],
  );
  const s = await build(db);
  assertEquals(s.users, { total: 2, new: 1, active: 1, test_accounts: 2 });
  // 花掉的錢照算，不分內部外部。
  assertEquals(s.ai.calls, 1);
});

Deno.test("S2 付費人數：只算正式環境、沒過期、不是測試帳號的付費方案", async () => {
  const db = await freshDb();
  const future = "2027-01-24T00:00:00Z";
  const past = "2026-12-01T00:00:00Z";
  await seedSubscription(db, 1, {
    tier: "starter",
    expires: future,
    env: "PRODUCTION",
  });
  await seedSubscription(db, 2, {
    tier: "essential",
    expires: future,
    env: "PRODUCTION",
  });
  await seedSubscription(db, 3, {
    tier: "essential",
    status: "cancelled",
    expires: future,
    env: "PRODUCTION",
  });
  // 以下都不是付費用戶：
  await seedSubscription(db, 4, {
    tier: "essential",
    expires: future,
    env: "SANDBOX",
  });
  await seedSubscription(db, 5, {
    tier: "essential",
    expires: past,
    env: "PRODUCTION",
  });
  await seedSubscription(db, 6, { tier: "essential" }); // 手動設的：沒有環境、沒有到期日
  await seedSubscription(db, 7, {
    tier: "starter",
    expires: future,
    env: "PRODUCTION",
  });
  await db.query("INSERT INTO public.test_users (user_id) VALUES ($1), ($1)", [
    U(7),
  ]);
  // R1：內部測試帳號掛著過期、不是正式環境的付費方案，只算在「測試帳號」那一格。
  await seedSubscription(db, 10, {
    tier: "essential",
    expires: past,
    env: "SANDBOX",
  });
  await seedSubscription(db, 11, { tier: "essential" });
  await db.query(
    "INSERT INTO public.test_users (user_id) VALUES ($1), ($2)",
    [U(10), U(11)],
  );
  await seedSubscription(db, 8, { tier: "free" });
  await seedSubscription(db, 9, {
    tier: "free",
    status: "expired",
    expires: past,
    env: "PRODUCTION",
  });

  const s = await build(db);
  assertEquals(s.subscriptions, {
    paid_production: 3,
    paid_production_starter: 1,
    paid_production_essential: 2,
    cancelled_not_yet_expired: 1,
    paid_tier_but_expired: 2, // 5（過期）與 6（沒有到期日）
    paid_tier_not_production: 2, // 4（沙盒）與 6（沒有環境）
    paid_tier_test_account: 3, // 7、10、11
  });
  assertEquals(s.users.test_accounts, 3);
  assertEquals(s.version, 3);
});

Deno.test("S3、S4 收入：只算正式環境的購買與續訂；退款同時算在取消裡", async () => {
  const db = await freshDb();
  await seedRevenue(db, { type: "INITIAL_PURCHASE", usd: 19.99, at: IN_DAY });
  await seedRevenue(db, { type: "RENEWAL", usd: 39.99, at: IN_DAY_LATE });
  await seedRevenue(db, { type: "PRODUCT_CHANGE", usd: 5, at: IN_DAY });
  await seedRevenue(db, { type: "BILLING_ISSUE", at: IN_DAY });
  await seedRevenue(db, {
    type: "CANCELLATION",
    at: IN_DAY,
    reason: "UNSUBSCRIBE",
  });
  await seedRevenue(db, {
    type: "CANCELLATION",
    at: IN_DAY,
    reason: "CUSTOMER_SUPPORT",
  });
  // 沙盒：不算錢，只計筆數。
  await seedRevenue(db, {
    type: "RENEWAL",
    usd: 999,
    at: IN_DAY,
    env: "SANDBOX",
  });
  await seedRevenue(db, {
    type: "INITIAL_PURCHASE",
    usd: 999,
    at: IN_DAY,
    env: "",
  });
  // 同月較早：只進本月累計。上個月與隔天：都不算。
  await seedRevenue(db, {
    type: "RENEWAL",
    usd: 10,
    at: EARLIER_THIS_MONTH,
  });
  await seedRevenue(db, { type: "RENEWAL", usd: 500, at: LAST_MONTH });
  await seedRevenue(db, { type: "RENEWAL", usd: 500, at: AFTER_DAY });

  const s = await build(db);
  assertEquals(s.revenue, {
    purchases: 1,
    renewals: 1,
    cancellations: 2,
    refunds: 1,
    billing_issues: 1,
    product_changes: 1,
    gross_usd: 59.98,
    month_to_date_gross_usd: 69.98,
    sandbox_events: 2,
  });
});

Deno.test("本月累計以台北月為界：台北 12/1 凌晨算 12 月，11/30 深夜不算", async () => {
  const db = await freshDb();
  await seedRevenue(db, {
    type: "RENEWAL",
    usd: 1,
    at: "2026-11-30T16:00:00Z", // 台北 12/1 00:00
  });
  await seedRevenue(db, {
    type: "RENEWAL",
    usd: 100,
    at: "2026-11-30T15:59:59Z", // 台北 11/30 23:59:59
  });
  const s = await build(db);
  assertEquals(s.revenue.month_to_date_gross_usd, 1);
  assertEquals(s.revenue.gross_usd, 0);
});

Deno.test("webhook、AI、花費、回饋、排程各自的數字", async () => {
  const db = await freshDb({ withCron: true });
  await db.query(
    `INSERT INTO public.webhook_logs (source, payload, created_at) VALUES
       ('revenuecat', '{}', $1),
       ('revenuecat', '{"ignored_reason":"user_not_found"}', $1),
       ('revenuecat', '{"ignored_reason":null}', $2),
       ('other', '{}', $1),
       ('revenuecat', '{}', $3)`,
    [IN_DAY, BEFORE_DAY, AFTER_DAY],
  );
  await db.query(
    `INSERT INTO public.ai_logs (user_id, status, cost_usd, created_at) VALUES
       ($1, 'success', 0.25, $2), ($1, 'failed', NULL, $2),
       ($1, 'filtered', 0.05, $2), ($1, 'success', NULL, $2),
       ($1, 'failed', 9, $3)`,
    [U(1), IN_DAY, AFTER_DAY],
  );
  await db.query(
    `INSERT INTO public.practice_chat_daily_cost (day, spent_usd)
     VALUES ('2026-12-24', 0.305), ('2026-12-23', 7)`,
  );
  await db.query(
    `INSERT INTO public.practice_circle_daily_cost (cost_date, spent_usd)
     VALUES ('2026-12-24', 0.035)`,
  );
  await db.query(
    `INSERT INTO public.feedback (rating, created_at) VALUES
       ('negative', $1), ('positive', $1), ('negative', $2)`,
    [IN_DAY, BEFORE_DAY],
  );
  await db.query(
    `INSERT INTO public.practice_circle_reports (created_at) VALUES ($1), ($1)`,
    [IN_DAY],
  );
  await db.query(
    `INSERT INTO cron.job_run_details (status, start_time) VALUES
       ('succeeded', $1), ('succeeded', $1), ('failed', $1), ('failed', $2)`,
    [IN_DAY, BEFORE_DAY],
  );

  const s = await build(db);
  assertEquals(s.unavailable, []);
  assertEquals(s.webhook, {
    received: 2,
    ignored: 1,
    // 最後一筆只看到當天結束為止，隔天的不算。
    last_received_at: "2026-12-24T03:00:00+00:00",
  });
  assertEquals(s.ai, {
    calls: 4,
    failed: 1,
    filtered: 1,
    cost_usd: 0.3,
    calls_without_cost: 2,
  });
  assertEquals(s.cost, { practice_usd: 0.305, circle_usd: 0.035 });
  assertEquals(s.feedback, {
    feedback: 2,
    feedback_negative: 1,
    circle_reports: 2,
  });
  assertEquals(s.cron, { runs: 3, failed: 1 });
});

Deno.test("S1 一個區塊壞掉：那一塊是未取得，其他照算", async () => {
  const db = await freshDb({ withCron: true });
  await db.query(
    "INSERT INTO public.users (id, created_at) VALUES ($1, $2)",
    [U(1), IN_DAY],
  );
  await db.exec(`
    DROP TABLE public.revenue_events;
    ALTER TABLE public.subscriptions DROP COLUMN revenuecat_environment;
    DROP TABLE public.practice_circle_daily_cost;
  `);
  const s = await build(db);
  assertEquals(s.unavailable, ["subscriptions", "revenue", "cost"]);
  assertEquals(s.subscriptions, null);
  assertEquals(s.revenue, null);
  assertEquals(s.cost, null);
  assertEquals(s.users.new, 1);
  assertEquals(s.ai.calls, 0);
  assertEquals(s.cron, { runs: 0, failed: 0 });
});

Deno.test("S5 只讀：重算同一天，資料沒變結果就一樣，也不寫任何表", async () => {
  const db = await freshDb();
  await seedRevenue(db, { type: "RENEWAL", usd: 5, at: IN_DAY });
  const first = await build(db);
  const second = await build(db);
  delete first.generated_at;
  delete second.generated_at;
  assertEquals(first, second);
  const rows = await db.query(
    "SELECT count(*)::int AS n FROM public.ops_daily_snapshots",
  );
  assertEquals(rows.rows[0], { n: 0 });
});

Deno.test("沒給日期就拒絕", async () => {
  const db = await freshDb();
  await assertRejects(
    () => db.query("SELECT public.ops_build_daily_snapshot(NULL)"),
    Error,
    "p_day is required",
  );
});

Deno.test("S6 權限：表與函式只有 service_role 能碰", async () => {
  const db = await freshDb();
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    try {
      await assertRejects(
        () => db.query("SELECT * FROM public.ops_daily_snapshots"),
        Error,
        "permission denied",
      );
      await assertRejects(
        () =>
          db.query(
            "SELECT public.ops_build_daily_snapshot('2026-12-24'::date)",
          ),
        Error,
        "permission denied",
      );
    } finally {
      await db.exec("RESET ROLE");
    }
  }

  await db.exec("SET ROLE service_role");
  try {
    await db.query(
      "SELECT public.ops_build_daily_snapshot('2026-12-24'::date)",
    );
    await db.query(
      `INSERT INTO public.ops_daily_snapshots (day, payload)
       VALUES ('2026-12-24', '{}')`,
    );
    await db.query(
      `UPDATE public.ops_daily_snapshots SET delivered_at = now()
       WHERE day = '2026-12-24'`,
    );
    // 日帳不給刪：service_role 也沒有 DELETE。
    await assertRejects(
      () => db.query("DELETE FROM public.ops_daily_snapshots"),
      Error,
      "permission denied",
    );
  } finally {
    await db.exec("RESET ROLE");
  }

  const meta = await db.query<{
    rls: boolean;
    policies: number;
    secdef: boolean;
    config: string[];
  }>(`
    SELECT
      (SELECT relrowsecurity FROM pg_class
        WHERE oid = 'public.ops_daily_snapshots'::regclass) AS rls,
      (SELECT count(*)::int FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'ops_daily_snapshots')
        AS policies,
      p.prosecdef AS secdef,
      p.proconfig AS config
    FROM pg_proc p
    WHERE p.oid = 'public.ops_build_daily_snapshot(date)'::regprocedure
  `);
  assertEquals(meta.rows[0].rls, true);
  assertEquals(meta.rows[0].policies, 0);
  assertEquals(meta.rows[0].secdef, true);
  assert(
    meta.rows[0].config.some((entry) =>
      entry === "search_path=pg_catalog, public, pg_temp"
    ),
  );
});
