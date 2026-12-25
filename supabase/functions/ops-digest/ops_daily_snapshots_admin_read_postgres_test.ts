// 日帳開放管理員只讀（20261227120000_ops_daily_snapshots_admin_read.sql）的真
// Postgres 契約測試。用 PGlite 照順序套三支真的 migration，逐條驗檔頭 A1–A4。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import { assertEquals, assertRejects } from "jsr:@std/assert@1";

const MIGRATIONS = [
  "20261225120000_ops_daily_snapshots.sql",
  "20261226120000_ops_snapshot_exclude_test_accounts.sql",
  "20261227120000_ops_daily_snapshots_admin_read.sql",
  "20261228120000_ops_snapshot_users_exclude_test_accounts.sql",
];

async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    -- 正式環境的 is_admin_user 讀 JWT 的 email 對 admin_users 白名單；這裡用一個
    -- 連線設定代替，只測 policy 有沒有照它的回傳值放行。
    CREATE FUNCTION public.is_admin_user() RETURNS BOOLEAN
      LANGUAGE sql STABLE
      AS $$ SELECT current_setting('test.is_admin', true) = 'yes' $$;
  `);
  for (const name of MIGRATIONS) {
    await db.exec(
      await Deno.readTextFile(
        new URL(`../../migrations/${name}`, import.meta.url),
      ),
    );
  }
  await db.exec(`
    INSERT INTO public.ops_daily_snapshots (day, payload)
    VALUES ('2026-12-24', '{"day":"2026-12-24"}'),
           ('2026-12-23', '{"day":"2026-12-23"}');
  `);
  return db;
}

async function asRole<T>(
  db: PGlite,
  role: string,
  isAdmin: boolean,
  run: () => Promise<T>,
): Promise<T> {
  await db.exec(
    `SELECT set_config('test.is_admin', '${isAdmin ? "yes" : "no"}', false)`,
  );
  await db.exec(`SET ROLE ${role}`);
  try {
    return await run();
  } finally {
    await db.exec("RESET ROLE");
  }
}

const countRows = async (db: PGlite) =>
  (await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM public.ops_daily_snapshots",
  )).rows[0].n;

Deno.test("A2 管理員讀得到每一列；一般登入用戶讀到 0 列", async () => {
  const db = await freshDb();
  assertEquals(await asRole(db, "authenticated", true, () => countRows(db)), 2);
  assertEquals(
    await asRole(db, "authenticated", false, () => countRows(db)),
    0,
  );
});

Deno.test("A1 管理員也只能讀：不能新增、改、刪", async () => {
  const db = await freshDb();
  for (
    const sql of [
      "INSERT INTO public.ops_daily_snapshots (day, payload) VALUES ('2026-12-22', '{}')",
      "UPDATE public.ops_daily_snapshots SET payload = '{}'",
      "DELETE FROM public.ops_daily_snapshots",
    ]
  ) {
    await assertRejects(
      () => asRole(db, "authenticated", true, () => db.query(sql)),
      Error,
      "permission denied",
    );
  }
  assertEquals(await asRole(db, "service_role", false, () => countRows(db)), 2);
});

Deno.test("A3 沒登入的 anon 連表都碰不到，就算 is_admin_user 回 true", async () => {
  const db = await freshDb();
  await assertRejects(
    () => asRole(db, "anon", true, () => countRows(db)),
    Error,
    "permission denied",
  );
});

Deno.test("A4 彙總函式的執行權不變：管理員也不能執行", async () => {
  const db = await freshDb();
  await assertRejects(
    () =>
      asRole(
        db,
        "authenticated",
        true,
        () =>
          db.query(
            "SELECT public.ops_build_daily_snapshot('2026-12-24'::date)",
          ),
      ),
    Error,
    "permission denied",
  );
});

Deno.test("policy 只有一條、只管 SELECT、只給 authenticated；重套一次也一樣", async () => {
  const db = await freshDb();
  await db.exec(
    await Deno.readTextFile(
      new URL(`../../migrations/${MIGRATIONS[2]}`, import.meta.url),
    ),
  );
  const policies = await db.query<
    { policyname: string; cmd: string; roles: string }
  >(`
    SELECT policyname, cmd, roles::text AS roles FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'ops_daily_snapshots'
  `);
  assertEquals(policies.rows, [{
    policyname: "Admins can read ops_daily_snapshots",
    cmd: "SELECT",
    roles: "{authenticated}",
  }]);
});
