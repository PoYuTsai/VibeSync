// 生活圈 M3（保留期）的真 Postgres 契約測試。
//
// 為什麼要用 PGlite：要刪的範圍（日期的邊界、整個分支、爆文不刪、不碰別的表）與權限，只有在真的
// Postgres 上跑刪除才驗得準。pg_cron 在 PGlite 不存在，migration 的排程段用
// app.allow_missing_pg_cron 放行（同 analyze-chat/retention_cleanup_migration_postgres_test.ts），
// 這裡驗函式本體、權限，以及沒有放行時 migration 會失敗。
//
// 本檔直接載入 migration 原始 SQL（先套 increment_model_usage、她的貼文表、M1、M2），
// 所以它同時是「M3 真的能套用在 M1、M2 之上」的煙霧測試。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_GLOBAL_RETENTION_DAYS,
  CIRCLE_REPORT_RETENTION_DAYS,
  CIRCLE_RETENTION_MARGIN_MINUTES,
  CIRCLE_USER_DATA_RETENTION_DAYS,
} from "./circle_retention_db_contract.ts";

/** 排程每小時一次、提前一小時刪：比保留期少半小時的會刪，少兩小時的還留著。 */
const MARGIN_DAYS = CIRCLE_RETENTION_MARGIN_MINUTES / (24 * 60);
const JUST_EXPIRED = (days: number) => days - MARGIN_DAYS / 2;
const STILL_KEPT = (days: number) => days - MARGIN_DAYS * 2;

async function readMigration(name: string): Promise<string> {
  return await Deno.readTextFile(
    new URL(`../../migrations/${name}`, import.meta.url),
  );
}

const MIGRATIONS = await Promise.all([
  readMigration("20260703170000_model_call_rate_limit.sql"),
  readMigration("20260822120000_practice_moment_posts.sql"),
  readMigration("20261130140000_practice_circle_global.sql"),
  readMigration("20261201120000_practice_circle_user_layer.sql"),
]);
const retentionMigration = await readMigration(
  "20261201130000_practice_circle_retention.sql",
);

const USER = "11111111-2222-3333-4444-555555555555";
const OTHER = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const HER = "practice_girl_042";
const PASSERBY = "pb_017";

/** Supabase 的角色與預設授權（同 M2 的 PGlite 測試），再依序套用 migration。 */
async function createDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY);
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  `);
  for (const sql of MIGRATIONS) await db.exec(sql);
  await db.exec("SET app.allow_missing_pg_cron = 'pglite-contract-test'");
  await db.exec(retentionMigration);
  await db.query(`INSERT INTO auth.users(id) VALUES ($1), ($2)`, [USER, OTHER]);
  return db;
}

async function withDb(run: (db: PGlite) => Promise<void>): Promise<void> {
  const db = await createDatabase();
  try {
    await run(db);
  } finally {
    await db.close();
  }
}

/**
 * 跟日期有關的案例整段在同一筆交易裡跑：交易裡的 now() 固定在交易開始，建資料、清理與斷言看到的
 * 是同一個「今天」。分開的查詢跨過台北午夜時，第 30 天的資料在清理看來已經是第 31 天，正確的實作
 * 也會刪掉（#147 主審 P3）。只放不會故意出錯的案例：交易裡一出錯，後面的查詢都會失敗。
 */
async function withFrozenDb(run: (db: PGlite) => Promise<void>): Promise<void> {
  await withDb(async (db) => {
    await db.exec("BEGIN");
    try {
      await run(db);
    } finally {
      await db.exec("ROLLBACK");
    }
  });
}

/** DB 時鐘的台北今天往前 offset 天（YYYY-MM-DD）。 */
async function taipeiDate(db: PGlite, offsetDays: number): Promise<string> {
  const result = await db.query<{ d: string }>(
    `SELECT to_char(((now() AT TIME ZONE 'Asia/Taipei')::DATE - $1::INTEGER), 'YYYY-MM-DD') AS d`,
    [offsetDays],
  );
  return result.rows[0].d;
}

/** 一則生活圈的一般貼文（ready），發文時刻是那天台北 00:00。回貼文鍵。 */
async function seedCirclePost(db: PGlite, date: string, slot = 0, author = PASSERBY): Promise<string> {
  await db.query(
    `INSERT INTO public.practice_circle_posts
       (author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id, format,
        tone, risk_tier, status, attempts, body)
     VALUES ($1, $2::DATE, $3, ($2::DATE)::TIMESTAMP AT TIME ZONE 'Asia/Taipei',
             'morning', 'D01', 'C001', 'F01', 'humor', 'open', 'ready', 1, '早餐店阿姨又記住我了')`,
    [author, date, slot],
  );
  return `c:${author}:${date}:${slot}`;
}

/** 一則爆文（只能有一列的 V 開頭類型）。回貼文鍵。 */
async function seedViralPost(db: PGlite, date: string, viralId = "V07", author = "pb_031"): Promise<string> {
  await db.query(
    `INSERT INTO public.practice_circle_posts
       (author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id, format,
        tone, risk_tier, review_status, status, attempts, body, model)
     VALUES ($1, $2::DATE, 1, ($2::DATE)::TIMESTAMP AT TIME ZONE 'Asia/Taipei',
             'evening', 'D01', $3, 'viral', 'viral', 'open', 'curated', 'ready', 0,
             '這則是爆文的原文', 'curated')`,
    [author, date, viralId],
  );
  return `c:${author}:${date}:1`;
}

/** 她的貼文（practice_moment_posts，永久保留）。回貼文鍵。 */
async function seedHerPost(db: PGlite, date: string): Promise<string> {
  await db.query(
    `INSERT INTO public.practice_moment_posts
       (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
     VALUES ($1, $2::DATE, 0, 'afternoon', 'coffee_break', 'ready', 1, '今天的咖啡好苦')`,
    [HER, date],
  );
  return `g:${HER}:${date}:0`;
}

async function seedThread(db: PGlite, postKey: string, wave = 0): Promise<void> {
  await db.query(
    `INSERT INTO public.practice_circle_threads (post_key, wave, heat, status, attempts, comments)
     VALUES ($1, $2, $3, 'ready', 1, $4::JSONB)`,
    [postKey, wave, wave > 0 ? 1 : 0, JSON.stringify([
      { n: wave * 10 + 1, parent_n: null, author_kind: "passerby", author_id: "pb_001", body: "留言", offset_min: 5 },
    ])],
  );
}

/** 使用者的回覆，created_at 往前 ageDays 天（可以是小數）。回 id。 */
async function seedUserReply(
  db: PGlite,
  postKey: string,
  ageDays: number,
  options: { user?: string; parentRef?: string } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO public.practice_circle_replies
       (id, user_id, post_key, parent_ref, author_kind, body, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'user', '也太苦了吧', 'posted',
             now() - make_interval(secs => $5::DOUBLE PRECISION * 86400),
             now() - make_interval(secs => $5::DOUBLE PRECISION * 86400))`,
    [id, options.user ?? USER, postKey, options.parentRef ?? postKey, ageDays],
  );
  return id;
}

/** AI 回覆（ready 的 reply），掛在一則使用者回覆底下。回 id。 */
async function seedAiReply(
  db: PGlite,
  postKey: string,
  parentId: string,
  ageDays: number,
  user = USER,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO public.practice_circle_replies
       (id, user_id, post_key, parent_ref, author_kind, author_id, body, status, action,
        depth, visible_at, model, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'passerby', $5, '我也覺得', 'ready', 'reply', 0,
             now() - make_interval(secs => $6::DOUBLE PRECISION * 86400), 'deepseek-chat',
             now() - make_interval(secs => $6::DOUBLE PRECISION * 86400),
             now() - make_interval(secs => $6::DOUBLE PRECISION * 86400))`,
    [id, user, postKey, `u:${parentId}`, PASSERBY, ageDays],
  );
  return id;
}

interface PurgeResult {
  deleted_posts: number;
  deleted_threads: number;
  deleted_replies: number;
  deleted_likes: number;
  deleted_reports: number;
}

async function purge(db: PGlite): Promise<PurgeResult> {
  return (await db.query<PurgeResult>(`SELECT * FROM public.purge_practice_circle_expired()`)).rows[0];
}

async function keys(db: PGlite, sql: string): Promise<string[]> {
  return (await db.query<{ k: string }>(sql)).rows.map((row) => row.k).sort();
}

Deno.test("日期案例在同一筆交易裡跑：withFrozenDb 裡分開的查詢看到同一個 now()（拿掉 BEGIN 就紅）", async () => {
  await withFrozenDb(async (db) => {
    const first = (await db.query<{ t: string }>(`SELECT now()::TEXT AS t`)).rows[0].t;
    await db.query(`SELECT pg_sleep(0.02)`);
    await purge(db);
    const second = (await db.query<{ t: string }>(`SELECT now()::TEXT AS t`)).rows[0].t;
    assertEquals(second, first);
  });
});

Deno.test("生活圈貼文與留言串：比今天早超過 30 天的刪掉，第 30 天的留著（台北日）", async () => {
  await withFrozenDb(async (db) => {
    const expired = await seedCirclePost(db, await taipeiDate(db, CIRCLE_GLOBAL_RETENTION_DAYS + 1));
    const edge = await seedCirclePost(db, await taipeiDate(db, CIRCLE_GLOBAL_RETENTION_DAYS));
    const today = await seedCirclePost(db, await taipeiDate(db, 0));
    for (const key of [expired, edge, today]) await seedThread(db, key);
    await seedThread(db, expired, 1);

    const result = await purge(db);
    assertEquals([result.deleted_posts, result.deleted_threads], [1, 2]);
    assertEquals(
      await keys(db, `SELECT 'c:' || author_id || ':' || to_char(post_date, 'YYYY-MM-DD') || ':' || slot AS k FROM public.practice_circle_posts`),
      [edge, today].sort(),
    );
    assertEquals(await keys(db, `SELECT DISTINCT post_key AS k FROM public.practice_circle_threads`), [edge, today].sort());
  });
});

Deno.test("爆文不刪：60 天前的爆文與它的留言串都留著，之後也不能重發同一則", async () => {
  await withFrozenDb(async (db) => {
    const oldDate = await taipeiDate(db, 60);
    const viral = await seedViralPost(db, oldDate);
    await seedThread(db, viral);
    await seedThread(db, viral, 1);
    const ordinary = await seedCirclePost(db, oldDate);
    await seedThread(db, ordinary);
    // 同一位作者、同一天、另一格的一般貼文照刪（爆文那一列只保護它自己）。
    const sameAuthor = await seedCirclePost(db, oldDate, 0, "pb_031");
    await seedThread(db, sameAuthor);
    // 還在認領、已經放棄的舊貼文也照刪。
    for (const [author, status] of [["pb_040", "reserved"], ["pb_041", "exhausted"]]) {
      await db.query(
        `INSERT INTO public.practice_circle_posts
           (author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id, format,
            tone, risk_tier, status, attempts)
         VALUES ($1, $2::DATE, 0, ($2::DATE)::TIMESTAMP AT TIME ZONE 'Asia/Taipei',
                 'morning', 'D01', 'C001', 'F01', 'humor', 'open', $3, 3)`,
        [author, oldDate, status],
      );
    }

    const result = await purge(db);
    assertEquals([result.deleted_posts, result.deleted_threads], [4, 2]);
    assertEquals(
      await keys(db, `SELECT post_type_id AS k FROM public.practice_circle_posts`),
      ["V07"],
    );
    assertEquals(
      (await db.query<{ n: number }>(`SELECT count(*)::INTEGER AS n FROM public.practice_circle_threads WHERE post_key = $1`, [viral])).rows[0].n,
      2,
    );

    // 換了上線日、同一則爆文排到今天：照樣回 already_published，不會再發一次。
    const today = await taipeiDate(db, 0);
    const republish = (await db.query<{ published: boolean; reason: string }>(
      `SELECT * FROM public.publish_practice_circle_viral_post(
         'pb_032', $1::DATE, 0, ($1::DATE)::TIMESTAMP AT TIME ZONE 'Asia/Taipei',
         'evening', 'D01', 'V07', 'open', '這則是爆文的原文', NULL)`,
      [today],
    )).rows[0];
    assertEquals([republish.published, republish.reason], [false, "already_published"]);
  });
});

Deno.test("她的貼文永遠不刪；她貼文底下的留言串照貼文日期 30 天刪", async () => {
  await withFrozenDb(async (db) => {
    const old = await seedHerPost(db, await taipeiDate(db, 90));
    const expiredThreadKey = await seedHerPost(db, await taipeiDate(db, CIRCLE_GLOBAL_RETENTION_DAYS + 1));
    const keptThreadKey = await seedHerPost(db, await taipeiDate(db, CIRCLE_GLOBAL_RETENTION_DAYS));
    for (const key of [old, expiredThreadKey, keptThreadKey]) await seedThread(db, key);

    const result = await purge(db);
    assertEquals([result.deleted_posts, result.deleted_threads], [0, 2]);
    assertEquals(
      (await db.query<{ n: number }>(`SELECT count(*)::INTEGER AS n FROM public.practice_moment_posts`)).rows[0].n,
      3,
      "她的貼文一則都沒刪",
    );
    assertEquals(await keys(db, `SELECT post_key AS k FROM public.practice_circle_threads`), [keptThreadKey]);
  });
});

Deno.test("分支以（使用者、貼文）為單位：最早的一列快滿 30 天，整個分支連比較新的回覆與租約中的 AI 列一起刪", async () => {
  await withFrozenDb(async (db) => {
    const post = await seedCirclePost(db, await taipeiDate(db, 0));
    const second = await seedCirclePost(db, await taipeiDate(db, 0), 1);
    // USER 在 post 的分支：最早一則差半小時滿 30 天，AI 晚一點回，他 2 天前再回那則 AI，
    // 還有一筆正在生成（握著租約）的 AI 列 → 四列都刪。
    const root = await seedUserReply(db, post, JUST_EXPIRED(CIRCLE_USER_DATA_RETENTION_DAYS));
    const ai = await seedAiReply(db, post, root, CIRCLE_USER_DATA_RETENTION_DAYS - 1);
    const child = await seedUserReply(db, post, 2, { parentRef: `u:${ai}` });
    await db.query(
      `INSERT INTO public.practice_circle_replies
         (id, user_id, post_key, parent_ref, author_kind, author_id, status, action, depth,
          visible_at, attempts, generation_token, reserved_at)
       VALUES ($1, $2, $3, $4, 'passerby', $5, 'pending', 'reply', 1, now() + INTERVAL '1 hour',
               1, 'tok-live', now())`,
      [crypto.randomUUID(), USER, post, `u:${child}`, PASSERBY],
    );
    // USER 在 second 的分支差兩小時才滿 30 天，留著；OTHER 在 post 的分支 1 天前，留著。
    const keptMine = await seedUserReply(db, second, STILL_KEPT(CIRCLE_USER_DATA_RETENTION_DAYS));
    const keptOther = await seedUserReply(db, post, 1, { user: OTHER });

    const result = await purge(db);
    assertEquals(result.deleted_replies, 4);
    assertEquals(
      await keys(db, `SELECT id::TEXT AS k FROM public.practice_circle_replies`),
      [keptMine, keptOther].sort(),
    );
  });
});

Deno.test("按讚快滿 30 天、回報快滿 180 天就刪（差半小時刪、差兩小時留）；使用者狀態與兩本帳本不動", async () => {
  await withFrozenDb(async (db) => {
    const post = await taipeiDate(db, 0);
    await db.query(
      `INSERT INTO public.practice_circle_likes (user_id, target_key, target_kind, created_at) VALUES
         ($1, $2, 'post', now() - make_interval(secs => $3::DOUBLE PRECISION * 86400)),
         ($1, $4, 'post', now() - make_interval(secs => $5::DOUBLE PRECISION * 86400))`,
      [
        USER,
        `c:${PASSERBY}:${post}:0`,
        JUST_EXPIRED(CIRCLE_USER_DATA_RETENTION_DAYS),
        `c:${PASSERBY}:${post}:1`,
        STILL_KEPT(CIRCLE_USER_DATA_RETENTION_DAYS),
      ],
    );
    await db.query(
      `INSERT INTO public.practice_circle_reports (user_id, target_key, reason, created_at) VALUES
         ($1, 'pb_017', 'other', now() - make_interval(secs => $2::DOUBLE PRECISION * 86400)),
         ($1, 'pb_018', 'other', now() - make_interval(secs => $3::DOUBLE PRECISION * 86400))`,
      [USER, JUST_EXPIRED(CIRCLE_REPORT_RETENTION_DAYS), STILL_KEPT(CIRCLE_REPORT_RETENTION_DAYS)],
    );
    await db.query(
      `INSERT INTO public.practice_circle_user_state (user_id, activity_seen_at, muted_authors, updated_at)
       VALUES ($1, now() - INTERVAL '400 days', '["pb_017"]'::JSONB, now() - INTERVAL '400 days')`,
      [USER],
    );
    await db.query(
      `INSERT INTO public.practice_circle_daily_ledger (ledger_date, kind, claimed) VALUES ($1::DATE, 'post', 3)`,
      [await taipeiDate(db, 400)],
    );
    await db.query(
      `INSERT INTO public.practice_circle_daily_cost (cost_date, spent_usd) VALUES ($1::DATE, 0.12)`,
      [await taipeiDate(db, 400)],
    );

    const result = await purge(db);
    assertEquals([result.deleted_likes, result.deleted_reports], [1, 1]);
    assertEquals(await keys(db, `SELECT target_key AS k FROM public.practice_circle_likes`), [`c:${PASSERBY}:${post}:1`]);
    assertEquals(await keys(db, `SELECT target_key AS k FROM public.practice_circle_reports`), ["pb_018"]);
    for (const table of ["practice_circle_user_state", "practice_circle_daily_ledger", "practice_circle_daily_cost"]) {
      assertEquals(
        (await db.query<{ n: number }>(`SELECT count(*)::INTEGER AS n FROM public.${table}`)).rows[0].n,
        1,
        `${table} 不動`,
      );
    }
  });
});

Deno.test("重跑是冪等的：第二次什麼都不刪", async () => {
  await withFrozenDb(async (db) => {
    const expired = await seedCirclePost(db, await taipeiDate(db, 45));
    await seedThread(db, expired);
    await seedUserReply(db, expired, 40);
    const first = await purge(db);
    assertEquals([first.deleted_posts, first.deleted_threads, first.deleted_replies], [1, 1, 1]);
    assertEquals(await purge(db), {
      deleted_posts: 0,
      deleted_threads: 0,
      deleted_replies: 0,
      deleted_likes: 0,
      deleted_reports: 0,
    });
  });
});

Deno.test("沒有 pg_cron、也沒有放行時，migration 直接失敗", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id UUID PRIMARY KEY);
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
    `);
    for (const sql of MIGRATIONS) await db.exec(sql);
    await assertRejects(
      () => db.exec(retentionMigration),
      Error,
      "pg_cron is required to schedule practice circle retention",
    );
  } finally {
    await db.close();
  }
});

Deno.test("只有 service_role 能執行刪除；anon 與 authenticated 被拒", async () => {
  await withDb(async (db) => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await assertRejects(
          () => db.query(`SELECT * FROM public.purge_practice_circle_expired()`),
          Error,
          "permission denied",
          `${role} 不能執行`,
        );
      } finally {
        await db.exec("RESET ROLE");
      }
    }
    await db.exec("SET ROLE service_role");
    try {
      const result = (await db.query<PurgeResult>(`SELECT * FROM public.purge_practice_circle_expired()`)).rows[0];
      assert(result, "service_role 可以執行");
    } finally {
      await db.exec("RESET ROLE");
    }
    // 函式以擁有者的身分跑（definer），而且 search_path 固定。
    const meta = (await db.query<{ secdef: boolean; config: string[] | null }>(
      `SELECT prosecdef AS secdef, proconfig AS config FROM pg_proc WHERE proname = 'purge_practice_circle_expired'`,
    )).rows[0];
    assertEquals(meta.secdef, true);
    assertEquals(meta.config, ["search_path=pg_catalog, pg_temp"]);
  });
});
