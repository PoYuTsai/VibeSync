// 生活圈 M2（per-user 表與 RPC）的真 Postgres 契約測試。
//
// 為什麼要用 PGlite：每日額度在寫入時擋、AI 回覆只有真的認領到才計用量、超限 RAISE
// 讓整筆 rollback、token fencing、刪帳號連帶刪除、anon 碰不到——這些只有在真的
// Postgres 交易語義與權限下才驗得出來。PGlite 是 WASM 版 Postgres，跑在測試行程內，
// 範式沿用 circle_global_migration_postgres_test.ts。
//
// 本檔直接載入 migration 原始 SQL（先套 increment_model_usage、她的貼文表與 M1），
// 所以它同時是「M2 真的能套用在 M1 之上」的煙霧測試。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_AI_REPLY_MAX_ATTEMPTS,
  CIRCLE_LIKE_DAILY_CAP,
  CIRCLE_LIKES_LIST_MAX_KEYS,
  CIRCLE_THREAD_DAILY_AI_REPLY_CAP,
  CIRCLE_MUTED_AUTHORS_MAX,
  CIRCLE_REPLY_RATE_SCOPE,
  CIRCLE_REPORT_DAILY_CAP,
  CIRCLE_USER_REPLY_DAILY_HARD_CAP,
  CIRCLE_USER_REPLY_MAX_CHARS,
} from "./circle_user_db_contract.ts";

async function readMigration(name: string): Promise<string> {
  return await Deno.readTextFile(
    new URL(`../../migrations/${name}`, import.meta.url),
  );
}

const rateLimitMigration = await readMigration(
  "20260703170000_model_call_rate_limit.sql",
);
const momentPostsMigration = await readMigration(
  "20260822120000_practice_moment_posts.sql",
);
const circleGlobalMigration = await readMigration(
  "20261130140000_practice_circle_global.sql",
);
const userLayerMigration = await readMigration(
  "20261201120000_practice_circle_user_layer.sql",
);

const USER = "11111111-2222-3333-4444-555555555555";
const OTHER = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const HER = "practice_girl_042";
const OTHER_HER = "practice_girl_007";
const PASSERBY = "pb_017";

const TABLES = [
  "practice_circle_replies",
  "practice_circle_likes",
  "practice_circle_user_state",
  "practice_circle_reports",
] as const;

async function createDatabase(): Promise<PGlite> {
  const db = new PGlite();
  // 忠實重現 Supabase 的角色與預設授權：新建的表與函式會自動給 anon、authenticated、
  // service_role，所以 migration 裡的 REVOKE 有沒有效，只有在這個前提下才驗得準。
  // service_role 跟 Supabase 一樣有 BYPASSRLS。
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
  await db.exec(rateLimitMigration);
  await db.exec(momentPostsMigration);
  await db.exec(circleGlobalMigration);
  await db.exec(userLayerMigration);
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

/** DB 時鐘的台北今天（YYYY-MM-DD）與相對天數。 */
async function taipeiDate(db: PGlite, offsetDays = 0): Promise<string> {
  const result = await db.query<{ d: string }>(
    `SELECT to_char(((now() AT TIME ZONE 'Asia/Taipei')::DATE + $1::INTEGER), 'YYYY-MM-DD') AS d`,
    [offsetDays],
  );
  return result.rows[0].d;
}

function herKey(date: string, slot = 0, profile = HER): string {
  return `g:${profile}:${date}:${slot}`;
}

function circleKey(date: string, slot = 0, author = PASSERBY): string {
  return `c:${author}:${date}:${slot}`;
}

async function seedHerPost(
  db: PGlite,
  date: string,
  options: { slot?: number; profile?: string; status?: string } = {},
): Promise<string> {
  const slot = options.slot ?? 0;
  const profile = options.profile ?? HER;
  const status = options.status ?? "ready";
  await db.query(
    `INSERT INTO public.practice_moment_posts
       (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
     VALUES ($1, $2::DATE, $3, 'afternoon', 'coffee_break', $4, 1,
             CASE WHEN $4 = 'ready' THEN '今天的咖啡好苦' ELSE NULL END)`,
    [profile, date, slot, status],
  );
  return herKey(date, slot, profile);
}

/** 生活圈貼文；posted_at 預設是那個台北日的 00:00（一定已經過了，也一定在同一天）。 */
async function seedCirclePost(
  db: PGlite,
  date: string,
  options: { slot?: number; author?: string; status?: string; postedAtHour?: number } = {},
): Promise<string> {
  const slot = options.slot ?? 0;
  const author = options.author ?? PASSERBY;
  const status = options.status ?? "ready";
  const hour = options.postedAtHour ?? 0;
  await db.query(
    `INSERT INTO public.practice_circle_posts
       (author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id, format,
        tone, risk_tier, status, attempts, body)
     VALUES ($1, $2::DATE, $3,
             (($2::DATE)::TIMESTAMP + make_interval(hours => $5)) AT TIME ZONE 'Asia/Taipei',
             'morning', 'D01', 'C001', 'F01', 'humor', 'open', $4, 1,
             CASE WHEN $4 = 'ready' THEN '早餐店阿姨又記住我了' ELSE NULL END)`,
    [author, date, slot, status, hour],
  );
  return circleKey(date, slot, author);
}

async function seedThread(
  db: PGlite,
  postKey: string,
  numbers: number[],
  options: { wave?: number; status?: string } = {},
): Promise<void> {
  const comments = numbers.map((n) => ({
    n,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_001",
    body: `留言${n}`,
    offset_min: n * 5,
  }));
  await db.query(
    `INSERT INTO public.practice_circle_threads
       (post_key, wave, heat, status, attempts, comments)
     VALUES ($1, $2, 0, $3, 1, $4::JSONB)`,
    [postKey, options.wave ?? 0, options.status ?? "ready", JSON.stringify(comments)],
  );
}

interface InsertResult {
  inserted: boolean;
  outcome: string | null;
  ai_reply_id: string | null;
  replies_today: number;
}

interface InsertOptions {
  user?: string;
  replyId?: string;
  postKey: string;
  parentRef?: string;
  body?: string;
  quota?: number;
  boundary?: boolean;
  hostile?: boolean;
  aiAction?: "reply" | "like" | "ignore";
  aiKind?: string | null;
  aiId?: string | null;
  /** AI 回覆相對現在幾分鐘後顯示；預設 -1（馬上看得到）。 */
  visibleInMinutes?: number | null;
  depth?: number | null;
}

async function insertReply(db: PGlite, options: InsertOptions): Promise<InsertResult> {
  const action = options.aiAction ?? "reply";
  const ignore = action === "ignore";
  const visible = options.visibleInMinutes === undefined ? -1 : options.visibleInMinutes;
  const result = await db.query<InsertResult>(
    `SELECT * FROM public.insert_practice_circle_user_reply(
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
       CASE WHEN $12::INTEGER IS NULL THEN NULL
            ELSE now() + make_interval(mins => $12::INTEGER) END,
       $13)`,
    [
      options.user ?? USER,
      options.replyId ?? crypto.randomUUID(),
      options.postKey,
      options.parentRef ?? options.postKey,
      options.body ?? "也太苦了吧",
      // 預設用硬上限，避免一條測試寫好幾則時意外撞到額度；額度另有專門的測試。
      options.quota ?? CIRCLE_USER_REPLY_DAILY_HARD_CAP,
      options.boundary ?? false,
      options.hostile ?? false,
      action,
      options.aiKind !== undefined ? options.aiKind : (ignore ? null : "her"),
      options.aiId !== undefined ? options.aiId : (ignore ? null : HER),
      ignore && options.visibleInMinutes === undefined ? null : visible,
      options.depth !== undefined ? options.depth : (ignore ? null : 0),
    ],
  );
  return result.rows[0];
}

interface ReserveResult {
  claimed: boolean;
  outcome: string | null;
  attempt_count: number | null;
  post_key: string | null;
  parent_ref: string | null;
  author_kind: string | null;
  author_id: string | null;
  depth: number | null;
}

async function reserve(
  db: PGlite,
  aiId: string,
  token: string,
  options: {
    user?: string;
    minute?: number;
    daily?: number;
    countUsage?: boolean;
    lease?: number;
  } = {},
): Promise<ReserveResult> {
  const result = await db.query<ReserveResult>(
    `SELECT * FROM public.reserve_practice_circle_ai_reply($1, $2, $3, $4, $5, $6, $7)`,
    [
      options.user ?? USER,
      aiId,
      token,
      options.minute ?? 6,
      options.daily ?? 60,
      options.countUsage ?? true,
      options.lease ?? 120,
    ],
  );
  return result.rows[0];
}

async function commit(
  db: PGlite,
  aiId: string,
  token: string,
  action: string,
  body: string | null,
  options: { user?: string; boundary?: boolean } = {},
): Promise<boolean> {
  const result = await db.query<{ committed: boolean }>(
    `SELECT * FROM public.commit_practice_circle_ai_reply($1, $2, $3, $4, $5, $6, 'deepseek-chat')`,
    [options.user ?? USER, aiId, token, action, body, options.boundary ?? false],
  );
  return result.rows[0].committed;
}

async function release(db: PGlite, aiId: string, token: string, user = USER): Promise<boolean> {
  const result = await db.query<{ released: boolean }>(
    `SELECT * FROM public.release_practice_circle_ai_reply($1, $2, $3)`,
    [user, aiId, token],
  );
  return result.rows[0].released;
}

interface ReplyRow {
  id: string;
  author_kind: string;
  status: string;
  action: string | null;
  body: string | null;
  attempts: number;
  generation_token: string | null;
  boundary: boolean;
}

async function replyRow(db: PGlite, id: string): Promise<ReplyRow> {
  const result = await db.query<ReplyRow>(
    `SELECT id, author_kind, status, action, body, attempts, generation_token, boundary
     FROM public.practice_circle_replies WHERE id = $1`,
    [id],
  );
  assertEquals(result.rows.length, 1, `找不到列 ${id}`);
  return result.rows[0];
}

async function countRows(db: PGlite, table: string, user = USER): Promise<number> {
  const result = await db.query<{ n: number }>(
    `SELECT count(*)::INTEGER AS n FROM public.${table} WHERE user_id = $1`,
    [user],
  );
  return result.rows[0].n;
}

async function usageRow(
  db: PGlite,
  user = USER,
): Promise<{ minute_count: number; day_count: number } | null> {
  const result = await db.query<{ minute_count: number; day_count: number }>(
    `SELECT minute_count, day_count FROM public.model_call_rate_limits
     WHERE user_id = $1 AND scope = $2`,
    [user, CIRCLE_REPLY_RATE_SCOPE],
  );
  return result.rows[0] ?? null;
}

/** 一則她會回的使用者回覆，回 AI 列的 id。 */
async function pendingAiReply(db: PGlite, postKey: string, user = USER): Promise<string> {
  const inserted = await insertReply(db, { postKey, user });
  assert(inserted.inserted && inserted.ai_reply_id, "要建出一筆 pending 的 AI 列");
  return inserted.ai_reply_id;
}

/** 一則已經看得到的 AI 回覆（reply），回它的 id。 */
async function visibleAiReply(db: PGlite, postKey: string, user = USER): Promise<string> {
  const aiId = await pendingAiReply(db, postKey, user);
  const token = crypto.randomUUID();
  assert((await reserve(db, aiId, token, { user })).claimed);
  assert(await commit(db, aiId, token, "reply", "對啊苦到想哭", { user }));
  return aiId;
}

async function setTodayRowsToYesterday(db: PGlite, table: string, user = USER): Promise<void> {
  await db.query(
    `UPDATE public.${table}
     SET created_at = (((now() AT TIME ZONE 'Asia/Taipei')::DATE)::TIMESTAMP
                       AT TIME ZONE 'Asia/Taipei') - INTERVAL '1 minute'
     WHERE user_id = $1`,
    [user],
  );
}

// ---------------------------------------------------------------------------
// 送出回覆（U1–U4、U8）
// ---------------------------------------------------------------------------

Deno.test("回她的貼文：寫一筆 posted 的使用者列，同一筆交易建一筆 pending 的 AI 列", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const replyId = crypto.randomUUID();
    const result = await insertReply(db, { postKey: key, replyId, visibleInMinutes: 30, depth: 0 });
    assertEquals(result.inserted, true);
    assertEquals(result.outcome, null);
    assertEquals(result.replies_today, 1);
    assert(result.ai_reply_id);

    const user = await replyRow(db, replyId);
    assertEquals([user.author_kind, user.status, user.action, user.body], [
      "user",
      "posted",
      null,
      "也太苦了吧",
    ]);
    const ai = await db.query<{ parent_ref: string; author_kind: string; author_id: string; status: string; action: string; body: string | null; depth: number }>(
      `SELECT parent_ref, author_kind, author_id, status, action, body, depth
       FROM public.practice_circle_replies WHERE id = $1`,
      [result.ai_reply_id],
    );
    assertEquals(ai.rows[0], {
      parent_ref: `u:${replyId}`,
      author_kind: "her",
      author_id: HER,
      status: "pending",
      action: "reply",
      body: null,
      depth: 0,
    });
  });
});

Deno.test("決策閘說 like：建一筆 ready 的 AI 按讚、沒有內文；說 ignore：不建 AI 列", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const liked = await insertReply(db, { postKey: key, aiAction: "like" });
    assert(liked.inserted && liked.ai_reply_id);
    const like = await replyRow(db, liked.ai_reply_id);
    assertEquals([like.status, like.action, like.body], ["ready", "like", null]);

    const ignored = await insertReply(db, { postKey: key, aiAction: "ignore" });
    assertEquals([ignored.inserted, ignored.ai_reply_id], [true, null]);
    assertEquals(await countRows(db, "practice_circle_replies"), 3, "兩則使用者回覆＋一筆 AI 按讚");

    await assertRejects(
      () => insertReply(db, { postKey: key, aiAction: "ignore", aiKind: "her", aiId: HER }),
      Error,
      "ignore takes no AI fields",
    );
  });
});

Deno.test("同一個回覆 id 重送是冪等的：不再寫、不再扣額度，回原本那筆的 AI 列（U2）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const replyId = crypto.randomUUID();
    const first = await insertReply(db, { postKey: key, replyId });
    const again = await insertReply(db, { postKey: key, replyId, quota: 1 });
    assertEquals(again.inserted, false);
    assertEquals(again.outcome, "duplicate");
    assertEquals(again.ai_reply_id, first.ai_reply_id);
    assertEquals(again.replies_today, 1);
    assertEquals(await countRows(db, "practice_circle_replies"), 2);

    // 隔很久才重送（原本的顯示時刻已經早於容許的 5 分鐘）：照樣回原本那筆，不會先被時間擋掉
    // （#146 主審 P3）。新的回覆用同樣的時刻照樣 RAISE（見「AI 列的顯示時刻與深度有界」）。
    const late = await insertReply(db, { postKey: key, replyId, visibleInMinutes: -60 });
    assertEquals([late.inserted, late.outcome, late.ai_reply_id], [false, "duplicate", first.ai_reply_id]);
    assertEquals(await countRows(db, "practice_circle_replies"), 2);

    await assertRejects(
      () => insertReply(db, { postKey: key, replyId, user: OTHER }),
      Error,
      "belongs to another row",
    );
  });
});

Deno.test("每日額度算送出的留言：滿了回 quota_exceeded、不留列；昨天的與別人的不算（U1）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    // 昨天（台北日）送了 3 則：不算今天的額度。
    for (let i = 0; i < 3; i++) await insertReply(db, { postKey: key });
    await setTodayRowsToYesterday(db, "practice_circle_replies");
    // 別人今天送了 2 則：不算我的。
    await insertReply(db, { postKey: key, user: OTHER });
    await insertReply(db, { postKey: key, user: OTHER });

    assertEquals((await insertReply(db, { postKey: key, quota: 2 })).replies_today, 1);
    assertEquals((await insertReply(db, { postKey: key, quota: 2 })).replies_today, 2);
    const blocked = await insertReply(db, { postKey: key, quota: 2 });
    assertEquals([blocked.inserted, blocked.outcome, blocked.replies_today], [
      false,
      "quota_exceeded",
      2,
    ]);
    assertEquals(
      (await db.query<{ n: number }>(
        `SELECT count(*)::INTEGER AS n FROM public.practice_circle_replies
         WHERE user_id = $1 AND author_kind = 'user'`,
        [USER],
      )).rows[0].n,
      5,
      "昨天 3 則＋今天 2 則，被擋的那則沒有寫",
    );
  });
});

Deno.test("每日額度超過硬上限或不是正數：直接 RAISE（不讓 Edge 傳錯數字繞過）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    for (const quota of [CIRCLE_USER_REPLY_DAILY_HARD_CAP + 1, 0, -1]) {
      await assertRejects(
        () => insertReply(db, { postKey: key, quota }),
        Error,
        "invalid p_daily_quota",
      );
    }
    assert((await insertReply(db, { postKey: key, quota: CIRCLE_USER_REPLY_DAILY_HARD_CAP })).inserted);
  });
});

Deno.test("使用者回覆的內文：1–140 字、頭尾不能有空白（跟 JS 的 trim 同一個字元集）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    assert((await insertReply(db, { postKey: key, body: "好".repeat(CIRCLE_USER_REPLY_MAX_CHARS) })).inserted);
    for (const body of ["好".repeat(CIRCLE_USER_REPLY_MAX_CHARS + 1), " 好苦", "好苦\n", "好苦　", " 好苦", ""]) {
      await assertRejects(() => insertReply(db, { postKey: key, body }), Error, "invalid p_body");
    }
  });
});

Deno.test("回覆的貼文要 ready（生活圈貼文還要到了發文時刻），不然回 post_not_found、不留列", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const missing = herKey(today, 1);
    const reservedKey = await seedHerPost(db, today, { slot: 1, profile: OTHER_HER, status: "reserved" });
    const circleReady = await seedCirclePost(db, today);
    const tomorrow = await taipeiDate(db, 1);
    const circleFuture = await seedCirclePost(db, tomorrow, { slot: 1, postedAtHour: 8 });

    for (const postKey of [missing, reservedKey, circleFuture]) {
      const result = await insertReply(db, {
        postKey,
        aiKind: "passerby",
        aiId: "pb_001",
      });
      assertEquals([result.inserted, result.outcome], [false, "post_not_found"], postKey);
    }
    assertEquals(await countRows(db, "practice_circle_replies"), 0);

    const ok = await insertReply(db, { postKey: circleReady, aiKind: "passerby", aiId: PASSERBY });
    assertEquals(ok.inserted, true, "發文時刻已經到的生活圈貼文可以回");
  });
});

Deno.test("回全域留言：那一波要 ready、編號要在裡面；別的貼文的留言鍵直接 RAISE（U3）", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    await seedThread(db, key, [1, 2]);
    const other = await seedHerPost(db, today, { slot: 1 });
    await seedThread(db, other, [1], { status: "reserved" });

    assert((await insertReply(db, { postKey: key, parentRef: `${key}#w0.2` })).inserted);
    for (const parentRef of [`${key}#w0.3`, `${key}#w1.1`]) {
      const result = await insertReply(db, { postKey: key, parentRef });
      assertEquals(result.outcome, "parent_not_found", parentRef);
    }
    assertEquals(
      (await insertReply(db, { postKey: other, parentRef: `${other}#w0.1` })).outcome,
      "parent_not_found",
      "那一波還沒 ready",
    );
    await assertRejects(
      () => insertReply(db, { postKey: key, parentRef: `${other}#w0.1` }),
      Error,
      "invalid p_parent_ref",
    );
  });
});

Deno.test("回分支節點：只能回自己這一串、已經看得到的 AI 回覆；自己的回覆與別人的分支都不行（U3）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const visible = await visibleAiReply(db, key);
    assert((await insertReply(db, { postKey: key, parentRef: `u:${visible}`, depth: 1 })).inserted);

    const mine = crypto.randomUUID();
    await insertReply(db, { postKey: key, replyId: mine });
    const hidden = (await insertReply(db, { postKey: key, visibleInMinutes: 60 })).ai_reply_id!;
    const hiddenToken = crypto.randomUUID();
    assert((await reserve(db, hidden, hiddenToken)).claimed);
    assert(await commit(db, hidden, hiddenToken, "reply", "晚點再說"));
    const liked = (await insertReply(db, { postKey: key, aiAction: "like" })).ai_reply_id!;
    const others = await visibleAiReply(db, key, OTHER);

    for (const [parent, label] of [
      [mine, "自己的回覆"],
      [hidden, "還沒到顯示時刻的 AI 回覆"],
      [liked, "AI 的按讚"],
      [others, "別人分支裡的 AI 回覆"],
    ] as const) {
      const result = await insertReply(db, { postKey: key, parentRef: `u:${parent}` });
      assertEquals(result.outcome, "parent_not_found", label);
    }
  });
});

Deno.test("她的 AI 回覆只在她自己貼文的分支（U4）：別人的貼文或別位她都 RAISE", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const circle = await seedCirclePost(db, today);
    const hers = await seedHerPost(db, today);
    await assertRejects(
      () => insertReply(db, { postKey: circle, aiKind: "her", aiId: HER }),
      Error,
      "her reply outside her own post",
    );
    await assertRejects(
      () => insertReply(db, { postKey: hers, aiKind: "her", aiId: OTHER_HER }),
      Error,
      "her reply outside her own post",
    );
    // 直接寫表也擋得住（CHECK）。
    await assertRejects(
      () =>
        db.query(
          `INSERT INTO public.practice_circle_replies
             (id, user_id, post_key, parent_ref, author_kind, author_id, status, action,
              depth, visible_at)
           VALUES ($1, $2, $3, $4, 'her', $5, 'pending', 'reply', 0, now())`,
          [crypto.randomUUID(), USER, circle, `u:${crypto.randomUUID()}`, HER],
        ),
      Error,
      "practice_circle_replies_ai_author",
    );
  });
});

Deno.test("AI 列的顯示時刻與深度有界：最多晚 15 小時、早 5 分鐘，深度 0–255", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    assert((await insertReply(db, { postKey: key, visibleInMinutes: 14 * 60 })).inserted);
    for (const visibleInMinutes of [15 * 60 + 1, -6]) {
      for (const aiAction of ["reply", "like"] as const) {
        await assertRejects(
          () => insertReply(db, { postKey: key, visibleInMinutes, aiAction }),
          Error,
          "invalid p_ai_visible_at",
        );
      }
    }
    assertEquals(await countRows(db, "practice_circle_replies"), 2, "擋下來的都沒有留列");
    await assertRejects(() => insertReply(db, { postKey: key, depth: 256 }), Error, "invalid p_ai_depth");
    await assertRejects(() => insertReply(db, { postKey: key, depth: -1 }), Error, "invalid p_ai_depth");
  });
});

// ---------------------------------------------------------------------------
// AI 回覆的認領、commit、release（U5–U7）
// ---------------------------------------------------------------------------

Deno.test("認領到才計用量：attempts 加一、拿到 token，practice_circle_reply 的分鐘與每日計數各加一（U5）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assertEquals(await usageRow(db), null, "還沒認領，不計用量");

    const claim = await reserve(db, aiId, "tok-1");
    assertEquals([claim.claimed, claim.outcome, claim.attempt_count], [true, null, 1]);
    const row = await replyRow(db, aiId);
    assertEquals([row.attempts, row.generation_token, row.status], [1, "tok-1", "pending"]);
    assertEquals(await usageRow(db), { minute_count: 1, day_count: 1 });
  });
});

Deno.test("認領到時一併回生成要用的欄位：貼文、回覆對象、作者、深度（#146 主審 P3，懶補不用再讀表）", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const hers = await seedHerPost(db, today);
    const herReplyId = crypto.randomUUID();
    const herAi = (await insertReply(db, { postKey: hers, replyId: herReplyId, depth: 3 })).ai_reply_id!;
    const herClaim = await reserve(db, herAi, "tok-her");
    assertEquals(
      [herClaim.claimed, herClaim.post_key, herClaim.parent_ref, herClaim.author_kind, herClaim.author_id, herClaim.depth],
      [true, hers, `u:${herReplyId}`, "her", HER, 3],
    );

    const circle = await seedCirclePost(db, today);
    await seedThread(db, circle, [1]);
    const comment = `${circle}#w0.1`;
    const passerbyReplyId = crypto.randomUUID();
    const passerbyAi = (await insertReply(db, {
      postKey: circle,
      parentRef: comment,
      replyId: passerbyReplyId,
      aiKind: "passerby",
      aiId: "pb_001",
      depth: 1,
    })).ai_reply_id!;
    const passerbyClaim = await reserve(db, passerbyAi, "tok-pb");
    assertEquals(
      [passerbyClaim.post_key, passerbyClaim.parent_ref, passerbyClaim.author_kind, passerbyClaim.author_id, passerbyClaim.depth],
      [circle, `u:${passerbyReplyId}`, "passerby", "pb_001", 1],
    );

    // 第一次失敗 release 之後重新認領（新的 token），一樣拿得到。
    assert(await release(db, passerbyAi, "tok-pb"));
    const retry = await reserve(db, passerbyAi, "tok-pb-2");
    assertEquals([retry.claimed, retry.attempt_count, retry.author_id, retry.depth], [true, 2, "pb_001", 1]);
  });
});

Deno.test("不認領的分支都不動用量：租約有效、已經 ready、別人的列、不存在的列", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "tok-1")).claimed);

    const liked = (await insertReply(db, { postKey: key, aiAction: "like" })).ai_reply_id!;
    const misses = [
      [await reserve(db, aiId, "tok-2"), "leased"],
      [await reserve(db, liked, "tok-3"), "ready"],
      [await reserve(db, aiId, "tok-4", { user: OTHER }), "not_found"],
      [await reserve(db, crypto.randomUUID(), "tok-5"), "not_found"],
    ] as const;
    for (const [miss, outcome] of misses) {
      assertEquals(miss.outcome, outcome);
      // 沒認領到就不給生成要用的欄位（#146 主審 P3：只有認領到的 worker 拿得到）。
      assertEquals(
        [miss.post_key, miss.parent_ref, miss.author_kind, miss.author_id, miss.depth],
        [null, null, null, null, null],
        outcome,
      );
    }

    assertEquals(await usageRow(db), { minute_count: 1, day_count: 1 }, "只有第一次真的認領計了用量");
    assertEquals((await replyRow(db, aiId)).generation_token, "tok-1", "租約中的 token 沒被換掉");
  });
});

Deno.test("超過 per-user 限流：RAISE、整筆 rollback，attempts 不加、token 不寫、用量不變（U5）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const first = await pendingAiReply(db, key);
    const second = await pendingAiReply(db, key);
    assert((await reserve(db, first, "tok-1", { minute: 1 })).claimed);

    await assertRejects(
      () => reserve(db, second, "tok-2", { minute: 1 }),
      Error,
      "MODEL_RATE_LIMITED_MINUTE",
    );
    const row = await replyRow(db, second);
    assertEquals([row.attempts, row.generation_token, row.status], [0, null, "pending"]);
    assertEquals(await usageRow(db), { minute_count: 1, day_count: 1 });

    for (const [minute, daily] of [[7, 60], [6, 61], [0, 60], [6, 0]]) {
      await assertRejects(
        () => reserve(db, second, "tok-3", { minute, daily }),
        Error,
        minute === 7 || minute === 0 ? "invalid p_minute_limit" : "invalid p_daily_limit",
      );
    }
  });
});

Deno.test("commit：reply 寫成 ready 有內文、like 寫成 ready 沒內文、ignore 寫成 skipped；舊 token 回 FALSE（U7）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const replied = await pendingAiReply(db, key);
    assert((await reserve(db, replied, "tok-r")).claimed);
    assertEquals(await commit(db, replied, "wrong", "reply", "哈哈"), false, "token 不對不能寫");
    assert(await commit(db, replied, "tok-r", "reply", "對啊苦到想哭"));
    let row = await replyRow(db, replied);
    assertEquals([row.status, row.action, row.body, row.generation_token], ["ready", "reply", "對啊苦到想哭", null]);
    assertEquals(await commit(db, replied, "tok-r", "reply", "再寫一次"), false, "已經 ready 不能再寫");

    const liked = await pendingAiReply(db, key);
    assert((await reserve(db, liked, "tok-l")).claimed);
    assert(await commit(db, liked, "tok-l", "like", null));
    row = await replyRow(db, liked);
    assertEquals([row.status, row.action, row.body], ["ready", "like", null]);

    const ignored = await pendingAiReply(db, key);
    assert((await reserve(db, ignored, "tok-i")).claimed);
    assert(await commit(db, ignored, "tok-i", "ignore", null));
    row = await replyRow(db, ignored);
    assertEquals([row.status, row.action, row.body], ["skipped", "ignore", null]);
  });
});

Deno.test("commit 的內文：reply 要 1–80 字而且 trim 過；like、ignore 不能帶內文", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "tok")).claimed);
    for (const body of ["好".repeat(81), " 哈", "哈 ", null]) {
      await assertRejects(() => commit(db, aiId, "tok", "reply", body), Error, "invalid p_body");
    }
    await assertRejects(() => commit(db, aiId, "tok", "like", "哈"), Error, "take no body");
    await assertRejects(() => commit(db, aiId, "tok", "ignore", "哈"), Error, "take no body");
    assert(await commit(db, aiId, "tok", "reply", "好".repeat(80)));
  });
});

Deno.test("越界：決策閘在寫入時標、或模型在 commit 時判，都記在使用者自己的那則回覆", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const gated = crypto.randomUUID();
    await insertReply(db, { postKey: key, replyId: gated, boundary: true, aiAction: "ignore" });
    assertEquals((await replyRow(db, gated)).boundary, true);

    const replyId = crypto.randomUUID();
    const aiId = (await insertReply(db, { postKey: key, replyId })).ai_reply_id!;
    assertEquals((await replyRow(db, replyId)).boundary, false);
    assert((await reserve(db, aiId, "tok")).claimed);
    assert(await commit(db, aiId, "tok", "ignore", null, { boundary: true }));
    assertEquals((await replyRow(db, replyId)).boundary, true);
    assertEquals((await replyRow(db, aiId)).boundary, false, "AI 列本身不記越界");
  });
});

Deno.test("release：第一次失敗回 pending、不退 attempts 不退用量；第二次失敗就 exhausted，之後不再認領（U6）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "tok-1")).claimed);
    assertEquals(await release(db, aiId, "wrong"), false);
    assert(await release(db, aiId, "tok-1"));
    let row = await replyRow(db, aiId);
    assertEquals([row.status, row.attempts, row.generation_token, row.body], ["pending", 1, null, null]);

    assert((await reserve(db, aiId, "tok-2")).claimed);
    assert(await release(db, aiId, "tok-2"));
    row = await replyRow(db, aiId);
    assertEquals([row.status, row.attempts], ["exhausted", CIRCLE_AI_REPLY_MAX_ATTEMPTS]);
    assertEquals((await reserve(db, aiId, "tok-3")).outcome, "exhausted");
    assertEquals(await usageRow(db), { minute_count: 2, day_count: 2 }, "兩次真的認領，用量不退");
  });
});

Deno.test("租約過期可以接手：新 token、attempts 加一，舊 worker 的 commit 與 release 都回 FALSE（U7）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "old")).claimed);
    assertEquals((await reserve(db, aiId, "new")).outcome, "leased", "租約有效時不能接手");
    await db.query(
      `UPDATE public.practice_circle_replies SET reserved_at = now() - INTERVAL '10 minutes' WHERE id = $1`,
      [aiId],
    );
    const takeover = await reserve(db, aiId, "new");
    assertEquals([takeover.claimed, takeover.attempt_count], [true, 2]);
    assertEquals(await commit(db, aiId, "old", "reply", "舊的"), false);
    assertEquals(await release(db, aiId, "old"), false);
    assert(await commit(db, aiId, "new", "reply", "新的"));
  });
});

Deno.test("最後一次的租約過期（worker 中途死掉）：再認領時轉成 exhausted，不再計用量（U6）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "tok-1")).claimed);
    assert(await release(db, aiId, "tok-1"));
    assert((await reserve(db, aiId, "tok-2")).claimed);
    await db.query(
      `UPDATE public.practice_circle_replies SET reserved_at = now() - INTERVAL '10 minutes' WHERE id = $1`,
      [aiId],
    );
    const result = await reserve(db, aiId, "tok-3");
    assertEquals([result.claimed, result.outcome], [false, "exhausted"]);
    const row = await replyRow(db, aiId);
    assertEquals([row.status, row.generation_token], ["exhausted", null]);
    assertEquals(await usageRow(db), { minute_count: 2, day_count: 2 });
    assertEquals(await commit(db, aiId, "tok-2", "reply", "太晚了"), false, "死掉的 worker 回來也寫不進去");
  });
});

// ---------------------------------------------------------------------------
// 讀取（U9）
// ---------------------------------------------------------------------------

interface BranchRow {
  id: string;
  author_kind: string;
  action: string | null;
  body: string | null;
}

async function branch(db: PGlite, keys: string[], user = USER): Promise<BranchRow[]> {
  const result = await db.query<BranchRow>(
    `SELECT id, author_kind, action, body FROM public.list_practice_circle_branch($1, $2::TEXT[])`,
    [user, keys],
  );
  return result.rows;
}

Deno.test("分支：自己的回覆全部，AI 只回 ready 而且到了顯示時刻的；別人的分支看不到", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    const otherKey = await seedHerPost(db, today, { slot: 1 });
    const visible = await visibleAiReply(db, key);
    const pending = await pendingAiReply(db, key);
    const later = (await insertReply(db, { postKey: key, visibleInMinutes: 60 })).ai_reply_id!;
    assert((await reserve(db, later, "tok-l")).claimed);
    assert(await commit(db, later, "tok-l", "reply", "晚點"));
    const skipped = await pendingAiReply(db, key);
    assert((await reserve(db, skipped, "tok-s")).claimed);
    assert(await commit(db, skipped, "tok-s", "ignore", null));
    const liked = (await insertReply(db, { postKey: key, aiAction: "like" })).ai_reply_id!;
    await visibleAiReply(db, key, OTHER);
    await insertReply(db, { postKey: otherKey });

    const rows = await branch(db, [key]);
    const ids = new Set(rows.map((row) => row.id));
    assert(ids.has(visible) && ids.has(liked), "看得到的 reply 與 like");
    for (const hidden of [pending, later, skipped]) assert(!ids.has(hidden), `不回 ${hidden}`);
    assertEquals(rows.filter((row) => row.author_kind === "user").length, 5, "我在這一串的 5 則回覆");
    assertEquals(rows.filter((row) => row.author_kind !== "user").length, 2);
    assertEquals((await branch(db, [key], OTHER)).length, 2, "別人只看到自己的那一則與回覆");
  });
});

Deno.test("分支與懶補清單的串鍵：最多 100 串、格式要對、一維、不能有 NULL", async () => {
  await withDb(async (db) => {
    const key = herKey(await taipeiDate(db));
    const tooMany = Array.from({ length: 101 }, (_, i) => herKey("2026-12-01", i % 2, `practice_girl_${String(i).padStart(3, "0")}`));
    for (const keys of [tooMany, ["bogus"], [key, null]]) {
      await assertRejects(
        () => db.query(`SELECT * FROM public.list_practice_circle_branch($1, $2::TEXT[])`, [USER, keys]),
        Error,
        "invalid p_post_keys",
      );
      await assertRejects(
        () => db.query(`SELECT * FROM public.list_practice_circle_pending_ai_replies($1, $2::TEXT[])`, [USER, keys]),
        Error,
        "invalid p_post_keys",
      );
    }
    await assertRejects(
      () => db.query(`SELECT * FROM public.list_practice_circle_branch($1, ARRAY[ARRAY[$2]]::TEXT[])`, [USER, key]),
      Error,
      "invalid p_post_keys",
    );
    assertEquals((await branch(db, [key])).length, 0);
  });
});

Deno.test("懶補清單：只列 pending 的 AI 回覆，租約中的標成不能認領，過期後又能認領", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    await visibleAiReply(db, key);
    const list = async () =>
      (await db.query<{ id: string; claimable: boolean; attempt_count: number }>(
        `SELECT id, claimable, attempt_count FROM public.list_practice_circle_pending_ai_replies($1, $2::TEXT[])`,
        [USER, [key]],
      )).rows;

    assertEquals(await list(), [{ id: aiId, claimable: true, attempt_count: 0 }]);
    assert((await reserve(db, aiId, "tok")).claimed);
    assertEquals(await list(), [{ id: aiId, claimable: false, attempt_count: 1 }]);
    await db.query(
      `UPDATE public.practice_circle_replies SET reserved_at = now() - INTERVAL '10 minutes' WHERE id = $1`,
      [aiId],
    );
    assertEquals(await list(), [{ id: aiId, claimable: true, attempt_count: 1 }]);
  });
});

Deno.test("活動頁：只有看得到的 AI 回覆與按讚，新的在前，(visible_at, id) 游標翻頁不重複", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const ids: string[] = [];
    for (const minutes of [-4, -3, -2]) {
      const aiId = (await insertReply(db, { postKey: key, visibleInMinutes: minutes, aiAction: "like" })).ai_reply_id!;
      ids.push(aiId);
    }
    await pendingAiReply(db, key);
    await insertReply(db, { postKey: key, visibleInMinutes: 30, aiAction: "like" });

    const page = async (beforeAt: string | null, beforeId: string | null, limit: number) =>
      (await db.query<{ id: string; visible_at: Date }>(
        `SELECT id, visible_at FROM public.list_practice_circle_activity($1, $2, $3, $4)`,
        [USER, beforeAt, beforeId, limit],
      )).rows;

    const first = await page(null, null, 2);
    assertEquals(first.map((row) => row.id), [ids[2], ids[1]]);
    const last = first[first.length - 1];
    const second = await page(last.visible_at.toISOString(), last.id, 2);
    assertEquals(second.map((row) => row.id), [ids[0]]);

    await assertRejects(() => page(last.visible_at.toISOString(), null, 2), Error, "cursor needs both parts");
    await assertRejects(() => page(null, null, 51), Error, "invalid p_limit");
  });
});

Deno.test("足跡：他在她貼文底下的回覆（附她看得到的回應）與他按的讚；別位她的貼文、還看不到的回應都不算", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const hers = await seedHerPost(db, today);
    const otherHers = await seedHerPost(db, today, { profile: OTHER_HER });
    await visibleAiReply(db, hers);
    const hiddenReply = (await insertReply(db, { postKey: hers, visibleInMinutes: 60 })).ai_reply_id!;
    assert((await reserve(db, hiddenReply, "tok")).claimed);
    assert(await commit(db, hiddenReply, "tok", "reply", "晚點回你"));
    await insertReply(db, { postKey: otherHers, aiKind: "her", aiId: OTHER_HER });
    await db.query(`SELECT * FROM public.set_practice_circle_like($1, $2, 'post', TRUE)`, [USER, hers]);
    await db.query(`SELECT * FROM public.set_practice_circle_like($1, $2, 'post', TRUE)`, [USER, otherHers]);

    const rows = (await db.query<{ kind: string; post_key: string; her_action: string | null; her_body: string | null }>(
      `SELECT kind, post_key, her_action, her_body
       FROM public.list_practice_circle_footprint($1, $2, now() - INTERVAL '7 days')`,
      [USER, HER],
    )).rows;
    assertEquals(rows.length, 3, "兩則回覆＋一個讚，別位她的都不算");
    assert(rows.every((row) => row.post_key === hers));
    const replies = rows.filter((row) => row.kind === "reply");
    assertEquals(
      replies.map((row) => [row.her_action, row.her_body]).sort(),
      [["reply", "對啊苦到想哭"], [null, null]].sort(),
      "還沒到顯示時刻的回應當成沒有",
    );
    assertEquals(rows.filter((row) => row.kind === "like").length, 1);

    for (const since of ["now() - INTERVAL '9 days'", "now() + INTERVAL '1 hour'"]) {
      await assertRejects(
        () => db.query(`SELECT * FROM public.list_practice_circle_footprint($1, $2, ${since})`, [USER, HER]),
        Error,
        "invalid p_since",
      );
    }
    await assertRejects(
      () => db.query(`SELECT * FROM public.list_practice_circle_footprint($1, 'pb_017', now())`, [USER]),
      Error,
      "invalid p_profile_id",
    );
  });
});

// ---------------------------------------------------------------------------
// 使用者狀態（D14、D24）
// ---------------------------------------------------------------------------

interface StateRow {
  activity_seen_at: Date | null;
  intro_seen_at: Date | null;
  muted_authors: string[];
  muted_topics: string[];
  unread_activity: number;
  replies_today: number;
}

async function state(db: PGlite, user = USER): Promise<StateRow> {
  return (await db.query<StateRow>(`SELECT * FROM public.get_practice_circle_user_state($1)`, [user])).rows[0];
}

Deno.test("狀態：沒有列時回預設值；已讀時刻只往後推、說明卡只記第一次；未讀數只算比已讀新、看得到的", async () => {
  await withDb(async (db) => {
    assertEquals(await state(db), {
      activity_seen_at: null,
      intro_seen_at: null,
      muted_authors: [],
      muted_topics: [],
      unread_activity: 0,
      replies_today: 0,
    });
    const key = await seedHerPost(db, await taipeiDate(db));
    for (const minutes of [-4, -2]) {
      await insertReply(db, { postKey: key, visibleInMinutes: minutes, aiAction: "like" });
    }
    await insertReply(db, { postKey: key, visibleInMinutes: 30, aiAction: "like" });
    assertEquals((await state(db)).unread_activity, 2);

    await db.query(
      `SELECT * FROM public.mark_practice_circle_seen($1, now() - INTERVAL '3 minutes', TRUE)`,
      [USER],
    );
    const seen = await state(db);
    assertEquals(seen.unread_activity, 1, "只剩 -2 分鐘那一則比已讀新");
    assert(seen.intro_seen_at);

    await db.query(
      `SELECT * FROM public.mark_practice_circle_seen($1, now() - INTERVAL '1 day', TRUE)`,
      [USER],
    );
    const again = await state(db);
    assertEquals(again.activity_seen_at?.getTime(), seen.activity_seen_at?.getTime(), "已讀時刻不倒退");
    assertEquals(again.intro_seen_at?.getTime(), seen.intro_seen_at?.getTime(), "說明卡只記第一次");
    await assertRejects(
      () => db.query(`SELECT * FROM public.mark_practice_circle_seen($1, now() + INTERVAL '1 hour', FALSE)`, [USER]),
      Error,
      "invalid p_activity_seen_at",
    );
  });
});

Deno.test("靜音：帳號與話題都冪等，取消時保留其他的順序；帳號最多 200 個；格式不對就 RAISE", async () => {
  await withDb(async (db) => {
    const mute = async (kind: string, value: string, muted: boolean) =>
      (await db.query<{ muted: boolean; changed: boolean; outcome: string | null }>(
        `SELECT * FROM public.set_practice_circle_mute($1, $2, $3, $4)`,
        [USER, kind, value, muted],
      )).rows[0];

    assertEquals(await mute("author", PASSERBY, true), { muted: true, changed: true, outcome: null });
    assertEquals(await mute("author", PASSERBY, true), { muted: true, changed: false, outcome: null });
    await mute("author", "city_taipei_mrt", true);
    await mute("author", "pb_018", true);
    await mute("topic", "D02", true);
    assertEquals(await mute("author", "city_taipei_mrt", false), { muted: false, changed: true, outcome: null });
    assertEquals((await state(db)).muted_authors, [PASSERBY, "pb_018"]);
    assertEquals((await state(db)).muted_topics, ["D02"]);

    await db.query(
      `UPDATE public.practice_circle_user_state
       SET muted_authors = (SELECT jsonb_agg('pb_' || lpad(i::TEXT, 3, '0')) FROM generate_series(100, 299) AS i)
       WHERE user_id = $1`,
      [USER],
    );
    assertEquals((await state(db)).muted_authors.length, CIRCLE_MUTED_AUTHORS_MAX);
    assertEquals(await mute("author", "pb_999", true), { muted: false, changed: false, outcome: "cap_reached" });
    assertEquals((await mute("author", "pb_100", false)).changed, true);
    assertEquals((await mute("author", "pb_999", true)).changed, true);

    for (const [kind, value] of [["topic", "D25"], ["topic", "D00"], ["author", "pb_17"], ["author", "bogus"], ["bogus", "D02"]]) {
      await assertRejects(() => mute(kind, value, true), Error, "invalid p_");
    }
  });
});

// ---------------------------------------------------------------------------
// 按讚與回報（U10）
// ---------------------------------------------------------------------------

async function like(
  db: PGlite,
  key: string,
  kind: string,
  liked: boolean,
  user = USER,
): Promise<{ liked: boolean; changed: boolean; outcome: string | null }> {
  return (await db.query<{ liked: boolean; changed: boolean; outcome: string | null }>(
    `SELECT * FROM public.set_practice_circle_like($1, $2, $3, $4)`,
    [user, key, kind, liked],
  )).rows[0];
}

Deno.test("按讚冪等；對象要存在（貼文、留言、自己看得到的 AI 回覆），取消讚不看對象", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    await seedThread(db, key, [1]);
    assertEquals(await like(db, key, "post", true), { liked: true, changed: true, outcome: null });
    assertEquals(await like(db, key, "post", true), { liked: true, changed: false, outcome: null });
    assertEquals(await like(db, key, "post", false), { liked: false, changed: true, outcome: null });
    assertEquals(await like(db, key, "post", false), { liked: false, changed: false, outcome: null });

    assertEquals((await like(db, `${key}#w0.1`, "comment", true)).changed, true);
    assertEquals((await like(db, `${key}#w0.2`, "comment", true)).outcome, "target_not_found");

    const visible = await visibleAiReply(db, key);
    assertEquals((await like(db, `u:${visible}`, "reply", true)).changed, true);
    const mine = crypto.randomUUID();
    await insertReply(db, { postKey: key, replyId: mine });
    const pending = await pendingAiReply(db, key);
    const others = await visibleAiReply(db, key, OTHER);
    for (const target of [mine, pending, others]) {
      assertEquals((await like(db, `u:${target}`, "reply", true)).outcome, "target_not_found");
    }
    const gone = herKey(today, 1);
    assertEquals((await like(db, gone, "post", true)).outcome, "target_not_found");
    assertEquals(await like(db, gone, "post", false), { liked: false, changed: false, outcome: null });

    await assertRejects(() => like(db, `${key}#w0.1`, "post", true), Error, "invalid p_target_key");
    await assertRejects(() => like(db, key, "comment", true), Error, "invalid p_target_key");
  });
});

Deno.test("按讚每個台北日最多 500 個：滿了回 cap_reached、不留列；昨天的不算", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    await db.query(
      `INSERT INTO public.practice_circle_likes (user_id, target_key, target_kind)
       SELECT $1, 'c:pb_' || lpad((i / 2)::TEXT, 3, '0') || ':2026-11-01:' || (i % 2), 'post'
       FROM generate_series(0, $2::INTEGER - 1) AS i`,
      [USER, CIRCLE_LIKE_DAILY_CAP],
    );
    assertEquals(await like(db, key, "post", true), { liked: false, changed: false, outcome: "cap_reached" });
    assertEquals(await countRows(db, "practice_circle_likes"), CIRCLE_LIKE_DAILY_CAP);
    await setTodayRowsToYesterday(db, "practice_circle_likes");
    assertEquals((await like(db, key, "post", true)).changed, true);
  });
});

Deno.test("回報：固定原因、同一個對象同一個原因只記一次；分支節點要是自己看得到的 AI 回覆；帳號可以回報", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const report = async (target: string, reason: string, user = USER) =>
      (await db.query<{ reported: boolean; outcome: string | null }>(
        `SELECT * FROM public.insert_practice_circle_report($1, $2, $3)`,
        [user, target, reason],
      )).rows[0];

    assertEquals(await report(key, "offensive"), { reported: true, outcome: null });
    assertEquals(await report(key, "offensive"), { reported: false, outcome: "duplicate" });
    assertEquals((await report(key, "misinformation")).reported, true);
    assertEquals((await report(`${key}#w0.3`, "other")).reported, true, "留言只驗格式（可能已經不在 feed）");
    assertEquals((await report(PASSERBY, "avatar_real_person")).reported, true);

    const visible = await visibleAiReply(db, key);
    assertEquals((await report(`u:${visible}`, "sexual_or_harassment")).reported, true);
    const others = await visibleAiReply(db, key, OTHER);
    assertEquals((await report(`u:${others}`, "offensive")).outcome, "target_not_found");

    await assertRejects(() => report(key, "spam"), Error, "invalid p_reason");
    await assertRejects(() => report("bogus", "other"), Error, "invalid p_target_key");
  });
});

Deno.test("回報每個台北日最多 50 則：滿了回 cap_reached；昨天的不算", async () => {
  await withDb(async (db) => {
    await db.query(
      `INSERT INTO public.practice_circle_reports (user_id, target_key, reason)
       SELECT $1, 'pb_' || lpad(i::TEXT, 3, '0'), 'other'
       FROM generate_series(1, $2::INTEGER) AS i`,
      [USER, CIRCLE_REPORT_DAILY_CAP],
    );
    const report = async () =>
      (await db.query<{ reported: boolean; outcome: string | null }>(
        `SELECT * FROM public.insert_practice_circle_report($1, 'city_taipei_mrt', 'other')`,
        [USER],
      )).rows[0];
    assertEquals(await report(), { reported: false, outcome: "cap_reached" });
    await setTodayRowsToYesterday(db, "practice_circle_reports");
    assertEquals(await report(), { reported: true, outcome: null });
  });
});

// ---------------------------------------------------------------------------
// 權限與刪帳號（U11、U12）
// ---------------------------------------------------------------------------

Deno.test("anon 與 authenticated 讀不到任何一張表、也呼叫不了 RPC；service_role 呼叫得到 RPC，但碰不到內部工具", async () => {
  await withDb(async (db) => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        for (const table of TABLES) {
          await assertRejects(() => db.query(`SELECT * FROM public.${table}`), Error, "permission denied");
        }
        await assertRejects(
          () => db.query(`SELECT * FROM public.get_practice_circle_user_state($1)`, [USER]),
          Error,
          "permission denied",
        );
      } finally {
        await db.exec("RESET ROLE");
      }
    }

    await db.exec("SET ROLE service_role");
    try {
      const result = await db.query<{ unread_activity: number }>(
        `SELECT unread_activity FROM public.get_practice_circle_user_state($1)`,
        [USER],
      );
      assertEquals(result.rows[0].unread_activity, 0);
      await assertRejects(
        () => db.query(`SELECT public.practice_circle_post_ready('g:practice_girl_042:2026-12-01:0')`),
        Error,
        "permission denied",
      );
      await assertRejects(
        () => db.query(`SELECT public.practice_circle_lock_user($1)`, [USER]),
        Error,
        "permission denied",
      );
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});

Deno.test("service_role 經 definer RPC 就能完成整條流程（寫回覆、認領、commit、讀分支）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    await db.exec("SET ROLE service_role");
    try {
      const aiId = await pendingAiReply(db, key);
      assert((await reserve(db, aiId, "tok")).claimed);
      assert(await commit(db, aiId, "tok", "reply", "好喔"));
      assertEquals((await branch(db, [key])).length, 2);
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});

Deno.test("刪帳號連帶刪除：四張表裡這位使用者的列全部不見，別人的照舊（D9）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    for (const user of [USER, OTHER]) {
      await visibleAiReply(db, key, user);
      await like(db, key, "post", true, user);
      await db.query(`SELECT * FROM public.set_practice_circle_mute($1, 'author', $2, TRUE)`, [user, PASSERBY]);
      await db.query(`SELECT * FROM public.insert_practice_circle_report($1, $2, 'other')`, [user, key]);
    }
    for (const table of TABLES) assert((await countRows(db, table)) > 0, `${table} 先有資料`);

    await db.query(`DELETE FROM auth.users WHERE id = $1`, [USER]);
    for (const table of TABLES) {
      assertEquals(await countRows(db, table), 0, `${table} 跟著刪掉`);
      assert((await countRows(db, table, OTHER)) > 0, `${table} 別人的列還在`);
    }
  });
});

// ---------------------------------------------------------------------------
// 預審修正（P2-1、P2-2 與 P3）
// ---------------------------------------------------------------------------

Deno.test("同一串一天 AI 最多回 6 次（U13）：滿了照樣存回覆、不建 AI 列（ai_capped）；按讚、別串、昨天的不算", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    const otherKey = await seedHerPost(db, today, { slot: 1 });
    // 決策閘直接給的按讚不算走模型的回覆。
    for (let i = 0; i < 3; i++) await insertReply(db, { postKey: key, aiAction: "like" });
    for (let i = 0; i < CIRCLE_THREAD_DAILY_AI_REPLY_CAP; i++) {
      const result = await insertReply(db, { postKey: key });
      assert(result.ai_reply_id, `第 ${i + 1} 則照常建 AI 列`);
    }
    const capped = await insertReply(db, { postKey: key });
    assertEquals([capped.inserted, capped.outcome, capped.ai_reply_id], [true, "ai_capped", null]);
    assert((await insertReply(db, { postKey: key, aiAction: "like" })).ai_reply_id, "按讚照常");
    assert((await insertReply(db, { postKey: otherKey })).ai_reply_id, "別串照常");

    // 走完模型的（commit 成 ignore、用完次數）也算；挪到昨天就不算了。
    const rows = (await db.query<{ id: string }>(
      `SELECT id FROM public.practice_circle_replies
       WHERE user_id = $1 AND post_key = $2 AND status = 'pending'`,
      [USER, key],
    )).rows;
    assert((await reserve(db, rows[0].id, "tok")).claimed);
    assert(await commit(db, rows[0].id, "tok", "ignore", null));
    assertEquals((await insertReply(db, { postKey: key })).outcome, "ai_capped");
    await db.query(
      `UPDATE public.practice_circle_replies
       SET created_at = (((now() AT TIME ZONE 'Asia/Taipei')::DATE)::TIMESTAMP
                         AT TIME ZONE 'Asia/Taipei') - INTERVAL '1 minute'
       WHERE user_id = $1 AND post_key = $2 AND author_kind <> 'user'`,
      [USER, key],
    );
    assert((await insertReply(db, { postKey: key })).ai_reply_id, "昨天的不算今天");
  });
});

Deno.test("測試帳號（p_count_user_usage = FALSE）認領照常，但不計 per-user 用量", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "tok", { countUsage: false, minute: 1 })).claimed);
    assertEquals(await usageRow(db), null);
    await assertRejects(
      () =>
        db.query(`SELECT * FROM public.reserve_practice_circle_ai_reply($1, $2, 'x', 6, 60, NULL)`, [
          USER,
          aiId,
        ]),
      Error,
      "p_count_user_usage is required",
    );
  });
});

Deno.test("接手一定要用新的 token：拿舊 token 接手直接 RAISE", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "same")).claimed);
    await db.query(
      `UPDATE public.practice_circle_replies SET reserved_at = now() - INTERVAL '10 minutes' WHERE id = $1`,
      [aiId],
    );
    await assertRejects(() => reserve(db, aiId, "same"), Error, "generation token reused");
    assertEquals((await replyRow(db, aiId)).attempts, 1, "沒有認領成功");
  });
});

Deno.test("晚到的 commit 從 commit 那一刻才看得到：未讀數算得到它、排在活動頁最上面", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = (await insertReply(db, { postKey: key, visibleInMinutes: -4 })).ai_reply_id!;
    await db.query(`SELECT * FROM public.mark_practice_circle_seen($1, now() - INTERVAL '1 minute', FALSE)`, [USER]);
    assertEquals((await state(db)).unread_activity, 0);

    assert((await reserve(db, aiId, "tok")).claimed);
    assert(await commit(db, aiId, "tok", "reply", "晚了一點"));
    const visible = (await db.query<{ late: boolean }>(
      `SELECT visible_at >= now() - INTERVAL '5 seconds' AS late FROM public.practice_circle_replies WHERE id = $1`,
      [aiId],
    )).rows[0];
    assert(visible.late, "visible_at 推到 commit 的時刻");
    assertEquals((await state(db)).unread_activity, 1);
    const top = (await db.query<{ id: string }>(
      `SELECT id FROM public.list_practice_circle_activity($1, NULL, NULL, 1)`,
      [USER],
    )).rows[0];
    assertEquals(top.id, aiId);
  });
});

Deno.test("commit 的顯示時刻用實際寫入的時刻，不是交易開始的時刻（#146 主審 P2：等鎖時標的已讀不會越過它）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = (await insertReply(db, { postKey: key, visibleInMinutes: -4 })).ai_reply_id!;
    assert((await reserve(db, aiId, "tok")).claimed);
    await db.transaction(async (tx) => {
      // 同一筆交易裡 now() 停在交易開始；先等一下，模擬 commit 等鎖或做事的時間。
      await tx.query(`SELECT pg_sleep(0.05)`);
      const result = await tx.query<{ committed: boolean }>(
        `SELECT * FROM public.commit_practice_circle_ai_reply($1, $2, 'tok', 'reply', '晚了一點', FALSE, 'deepseek-chat')`,
        [USER, aiId],
      );
      assert(result.rows[0].committed);
      const visible = (await tx.query<{ after_start: boolean }>(
        `SELECT visible_at > now() AS after_start FROM public.practice_circle_replies WHERE id = $1`,
        [aiId],
      )).rows[0];
      assert(visible.after_start, "visible_at 晚於交易開始的時刻");
    });
  });
});

Deno.test("已讀時刻最多記到現在；只標說明卡（不帶已讀時刻）不會把活動頁記成全部已讀（#146 主審 P2）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    await insertReply(db, { postKey: key, visibleInMinutes: -2, aiAction: "like" });

    await db.query(`SELECT * FROM public.mark_practice_circle_seen($1, NULL, TRUE)`, [USER]);
    const introOnly = await state(db);
    assertEquals(introOnly.activity_seen_at, null, "沒帶已讀時刻就不記");
    assert(introOnly.intro_seen_at);
    assertEquals(introOnly.unread_activity, 1);

    // App 的時鐘快了 3 分鐘：容許，但只記到現在，之後 3 分鐘內才出現的回應照樣算未讀。
    await db.query(
      `SELECT * FROM public.mark_practice_circle_seen($1, now() + INTERVAL '3 minutes', FALSE)`,
      [USER],
    );
    const clamped = (await db.query<{ not_future: boolean }>(
      `SELECT activity_seen_at <= now() AS not_future FROM public.practice_circle_user_state WHERE user_id = $1`,
      [USER],
    )).rows[0];
    assert(clamped.not_future, "已讀時刻沒有記到未來");
    assertEquals((await state(db)).unread_activity, 0);

    await db.query(`SELECT * FROM public.mark_practice_circle_seen($1, NULL, FALSE)`, [USER]);
    assert((await state(db)).activity_seen_at, "不帶已讀時刻時保留原本的");
  });
});

Deno.test("靜音的帳號不算未讀、也不列在活動頁；狀態附今天已經送了幾則", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const hers = await seedHerPost(db, today);
    const circle = await seedCirclePost(db, today);
    await insertReply(db, { postKey: hers, aiAction: "like" });
    await insertReply(db, { postKey: circle, aiAction: "like", aiKind: "passerby", aiId: PASSERBY });
    assertEquals((await state(db)).unread_activity, 2);
    assertEquals((await state(db)).replies_today, 2);

    await db.query(`SELECT * FROM public.set_practice_circle_mute($1, 'author', $2, TRUE)`, [USER, PASSERBY]);
    assertEquals((await state(db)).unread_activity, 1);
    const activity = (await db.query<{ author_id: string }>(
      `SELECT author_id FROM public.list_practice_circle_activity($1, NULL, NULL, 50)`,
      [USER],
    )).rows;
    assertEquals(activity.map((row) => row.author_id), [HER]);
  });
});

Deno.test("likedByMe：從給的鍵裡挑出按過讚的；空陣列回空、格式不對或超過 500 個就 RAISE", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    await seedThread(db, key, [1, 2]);
    const node = await visibleAiReply(db, key);
    await like(db, key, "post", true);
    await like(db, `${key}#w0.2`, "comment", true);
    await like(db, `u:${node}`, "reply", true);
    await like(db, key, "post", true, OTHER);

    const liked = async (keys: string[], user = USER) =>
      (await db.query<{ target_key: string }>(
        `SELECT target_key FROM public.list_practice_circle_likes($1, $2::TEXT[])`,
        [user, keys],
      )).rows.map((row) => row.target_key);
    assertEquals(
      (await liked([key, `${key}#w0.1`, `${key}#w0.2`, `u:${node}`, herKey(today, 1)])).sort(),
      [key, `${key}#w0.2`, `u:${node}`].sort(),
    );
    assertEquals(await liked([`u:${node}`], OTHER), [], "別人按的讚不混進來");
    assertEquals(await liked([]), []);
    const tooMany = Array.from(
      { length: CIRCLE_LIKES_LIST_MAX_KEYS + 1 },
      (_, i) => `c:pb_${String(i % 1000).padStart(3, "0")}:2026-11-01:${i % 2}`,
    );
    for (const keys of [tooMany, ["bogus"], [`${key}#w0.01`], [key, null]]) {
      await assertRejects(() => liked(keys as string[]), Error, "invalid p_target_keys");
    }
  });
});

Deno.test("互動話題加權：最近按讚與回覆過的貼文，留言與分支節點的讚換成它所在的貼文；窗口最長 15 天", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    const second = await seedHerPost(db, today, { slot: 1 });
    await seedThread(db, second, [1]);
    const node = await visibleAiReply(db, key);
    await like(db, `${second}#w0.1`, "comment", true);
    await like(db, `u:${node}`, "reply", true);
    await visibleAiReply(db, second, OTHER);

    const rows = (await db.query<{ kind: string; post_key: string }>(
      `SELECT kind, post_key FROM public.list_practice_circle_interactions($1, now() - INTERVAL '14 days')`,
      [USER],
    )).rows;
    assertEquals(
      rows.map((row) => `${row.kind}:${row.post_key}`).sort(),
      [`reply:${key}`, `like:${second}`, `like:${key}`].sort(),
    );
    for (const since of ["now() - INTERVAL '16 days'", "now() + INTERVAL '1 hour'"]) {
      await assertRejects(
        () => db.query(`SELECT * FROM public.list_practice_circle_interactions($1, ${since})`, [USER]),
        Error,
        "invalid p_since",
      );
    }
  });
});

Deno.test("互動話題的三種讚混在一起：換了查詢計畫（Hash Join、Merge Join、索引）也不報錯（#146 主審 P2）", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    await seedThread(db, key, [1]);
    const node = await visibleAiReply(db, key);
    await like(db, key, "post", true);
    await like(db, `${key}#w0.1`, "comment", true);
    await like(db, `u:${node}`, "reply", true);
    const expected = [`like:${key}`, `like:${key}`, `like:${key}`, `reply:${key}`];

    // plpgsql 會快取查詢計畫；每次都重新規劃，下面的 planner 設定才會生效。
    await db.exec(`SET plan_cache_mode = force_custom_plan`);
    const plans = [
      [],
      ["enable_nestloop = off"],
      ["enable_nestloop = off", "enable_hashjoin = off"],
      ["enable_hashjoin = off", "enable_mergejoin = off"],
      ["enable_seqscan = off"],
      ["enable_nestloop = off", "enable_seqscan = off"],
    ];
    for (const settings of plans) {
      await db.exec(`RESET enable_nestloop; RESET enable_hashjoin; RESET enable_mergejoin; RESET enable_seqscan;`);
      for (const setting of settings) await db.exec(`SET ${setting}`);
      const rows = (await db.query<{ kind: string; post_key: string }>(
        `SELECT kind, post_key FROM public.list_practice_circle_interactions($1, now() - INTERVAL '14 days')`,
        [USER],
      )).rows;
      assertEquals(
        rows.map((row) => `${row.kind}:${row.post_key}`).sort(),
        expected,
        settings.join(", ") || "預設",
      );
    }
  });
});

Deno.test("留言鍵只收正規形：編號補 0、多一段、#w0.0 都擋（回覆對象、按讚、回報都一樣）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    await seedThread(db, key, [1, 3]);
    for (const parentRef of [`${key}#w0.03`, `${key}#X#w0.1`, `${key}##w0.1`, `${key}#w0.0`]) {
      await assertRejects(() => insertReply(db, { postKey: key, parentRef }), Error, "invalid p_parent_ref");
    }
    await assertRejects(() => like(db, `${key}#w0.01`, "comment", true), Error, "invalid p_target_key");
    await assertRejects(
      () => db.query(`SELECT * FROM public.insert_practice_circle_report($1, $2, 'other')`, [USER, `${key}#w0.03`]),
      Error,
      "invalid p_target_key",
    );
    assert((await insertReply(db, { postKey: key, parentRef: `${key}#w0.3` })).inserted);
  });
});

Deno.test("AI 列一定有作者 id：直接寫表也擋（她的 CHECK 不會因為 NULL 被繞過）", async () => {
  await withDb(async (db) => {
    const circle = await seedCirclePost(db, await taipeiDate(db));
    await assertRejects(
      () =>
        db.query(
          `INSERT INTO public.practice_circle_replies
             (id, user_id, post_key, parent_ref, author_kind, author_id, status, action,
              depth, visible_at)
           VALUES ($1, $2, $3, $4, 'her', NULL, 'pending', 'reply', 0, now())`,
          [crypto.randomUUID(), USER, circle, `u:${crypto.randomUUID()}`],
        ),
      Error,
      "practice_circle_replies_ai_shape",
    );
  });
});

Deno.test("空陣列回空結果（同 M1）；分支節點不能拿別串的", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    const otherKey = await seedHerPost(db, today, { slot: 1 });
    assertEquals((await branch(db, [])).length, 0);
    assertEquals(
      (await db.query(`SELECT * FROM public.list_practice_circle_pending_ai_replies($1, '{}'::TEXT[])`, [USER])).rows.length,
      0,
    );
    const node = await visibleAiReply(db, otherKey);
    assertEquals(
      (await insertReply(db, { postKey: key, parentRef: `u:${node}` })).outcome,
      "parent_not_found",
      "同一位使用者、別串的 AI 回覆",
    );
  });
});

Deno.test("路人與城市帳號也能回：生活圈貼文的分支建出路人或城市帳號的 AI 列", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const circle = await seedCirclePost(db, today, { author: "city_taipei_mrt" });
    const byCity = await insertReply(db, { postKey: circle, aiKind: "city", aiId: "city_taipei_mrt" });
    const byPasserby = await insertReply(db, { postKey: circle, aiKind: "passerby", aiId: PASSERBY });
    const rows = (await db.query<{ author_kind: string; author_id: string }>(
      `SELECT author_kind, author_id FROM public.practice_circle_replies WHERE id = ANY($1::UUID[]) ORDER BY author_kind`,
      [[byCity.ai_reply_id, byPasserby.ai_reply_id]],
    )).rows;
    assertEquals(rows, [
      { author_kind: "city", author_id: "city_taipei_mrt" },
      { author_kind: "passerby", author_id: PASSERBY },
    ]);
    await assertRejects(
      () => insertReply(db, { postKey: circle, aiKind: "city", aiId: "pb_017" }),
      Error,
      "invalid p_ai_author_id",
    );
  });
});

Deno.test("次數用完、租約過期的列在懶補清單上標成不能認領（只會在 reserve 時轉 exhausted）", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const aiId = await pendingAiReply(db, key);
    assert((await reserve(db, aiId, "tok-1")).claimed);
    assert(await release(db, aiId, "tok-1"));
    assert((await reserve(db, aiId, "tok-2")).claimed);
    await db.query(
      `UPDATE public.practice_circle_replies SET reserved_at = now() - INTERVAL '10 minutes' WHERE id = $1`,
      [aiId],
    );
    const rows = (await db.query<{ claimable: boolean; attempt_count: number }>(
      `SELECT claimable, attempt_count FROM public.list_practice_circle_pending_ai_replies($1, $2::TEXT[])`,
      [USER, [key]],
    )).rows;
    assertEquals(rows, [{ claimable: false, attempt_count: CIRCLE_AI_REPLY_MAX_ATTEMPTS }]);
  });
});

Deno.test("足跡：越界的排最前面（比較舊也不會被 30 筆擠掉），每則回覆附他回的對象與對象是誰", async () => {
  await withDb(async (db) => {
    const today = await taipeiDate(db);
    const key = await seedHerPost(db, today);
    // 她的貼文串：1 樓路人、2 樓她自己。
    await db.query(
      `INSERT INTO public.practice_circle_threads (post_key, wave, heat, status, attempts, comments)
       VALUES ($1, 0, 0, 'ready', 1, $2::JSONB)`,
      [key, JSON.stringify([
        { n: 1, parent_n: null, author_kind: "passerby", author_id: "pb_001", body: "留言1", offset_min: 5 },
        { n: 2, parent_n: 1, author_kind: "her", author_id: HER, body: "謝謝", offset_min: 10 },
      ])],
    );
    const boundary = crypto.randomUUID();
    await insertReply(db, { postKey: key, replyId: boundary, boundary: true, aiAction: "ignore" });
    await db.query(
      `UPDATE public.practice_circle_replies SET created_at = now() - INTERVAL '2 days' WHERE id = $1`,
      [boundary],
    );
    await insertReply(db, { postKey: key, parentRef: `${key}#w0.1`, aiAction: "ignore" });
    await insertReply(db, { postKey: key, parentRef: `${key}#w0.2`, aiAction: "ignore" });
    const herNode = await visibleAiReply(db, key);
    const passerbyNode = (await insertReply(db, { postKey: key, aiKind: "passerby", aiId: PASSERBY })).ai_reply_id!;
    assert((await reserve(db, passerbyNode, "tok-pb")).claimed);
    assert(await commit(db, passerbyNode, "tok-pb", "reply", "我也覺得"));
    await insertReply(db, { postKey: key, parentRef: `u:${herNode}`, aiAction: "ignore" });
    await insertReply(db, { postKey: key, parentRef: `u:${passerbyNode}`, aiAction: "ignore" });
    // 30 個讚都比上面那些回覆舊、比越界那則新：沒有越界優先，越界那則會被擠掉。
    await db.query(
      `INSERT INTO public.practice_circle_likes (user_id, target_key, target_kind, created_at)
       SELECT $1, 'g:practice_girl_042:' || to_char(((now() AT TIME ZONE 'Asia/Taipei')::DATE - (i / 2)), 'YYYY-MM-DD') || ':' || (i % 2),
              'post', now() - make_interval(hours => i)
       FROM generate_series(1, 30) AS i`,
      [USER],
    );
    const rows = (await db.query<{
      kind: string;
      parent_ref: string | null;
      parent_author_kind: string | null;
      boundary: boolean;
    }>(
      `SELECT kind, parent_ref, parent_author_kind, boundary
       FROM public.list_practice_circle_footprint($1, $2, now() - INTERVAL '7 days')`,
      [USER, HER],
    )).rows;
    assertEquals(rows.length, 30);
    assertEquals(
      [rows[0].kind, rows[0].boundary, rows[0].parent_ref, rows[0].parent_author_kind],
      ["reply", true, key, "her"],
    );
    const addressed = Object.fromEntries(
      rows.filter((row) => row.kind === "reply").map((row) => [row.parent_ref, row.parent_author_kind]),
    );
    assertEquals(addressed[`${key}#w0.1`], "passerby", "回路人的留言");
    assertEquals(addressed[`${key}#w0.2`], "her", "回她在串裡的留言");
    assertEquals(addressed[`u:${herNode}`], "her", "回她給他的回覆");
    assertEquals(addressed[`u:${passerbyNode}`], "passerby", "回路人給他的回覆");
    assert(rows.filter((row) => row.kind === "like").every((row) => row.parent_author_kind === null));
  });
});

Deno.test("懶補清單依預定的顯示時刻排（最早該出現的先補），附 visible_at", async () => {
  await withDb(async (db) => {
    const key = await seedHerPost(db, await taipeiDate(db));
    const later = (await insertReply(db, { postKey: key, visibleInMinutes: 90 })).ai_reply_id!;
    const sooner = (await insertReply(db, { postKey: key, visibleInMinutes: 5 })).ai_reply_id!;
    const overdue = (await insertReply(db, { postKey: key, visibleInMinutes: -3 })).ai_reply_id!;
    const rows = (await db.query<{ id: string; visible_at: Date }>(
      `SELECT id, visible_at FROM public.list_practice_circle_pending_ai_replies($1, $2::TEXT[])`,
      [USER, [key]],
    )).rows;
    assertEquals(rows.map((row) => row.id), [overdue, sooner, later]);
    assert(rows[0].visible_at < rows[1].visible_at && rows[1].visible_at < rows[2].visible_at);
  });
});

Deno.test("台北日的起點是台北的 00:00（不是 UTC 的）", async () => {
  await withDb(async (db) => {
    const row = (await db.query<{ local_time: string; local_date: string; utc_hour: number; today: string }>(
      `SELECT ((public.practice_circle_taipei_day_start() AT TIME ZONE 'Asia/Taipei')::TIME)::TEXT AS local_time,
              to_char((public.practice_circle_taipei_day_start() AT TIME ZONE 'Asia/Taipei')::DATE, 'YYYY-MM-DD') AS local_date,
              EXTRACT(HOUR FROM public.practice_circle_taipei_day_start() AT TIME ZONE 'UTC')::INTEGER AS utc_hour,
              to_char((now() AT TIME ZONE 'Asia/Taipei')::DATE, 'YYYY-MM-DD') AS today`,
    )).rows[0];
    assertEquals(row.local_time, "00:00:00");
    assertEquals(row.local_date, row.today);
    assertEquals(row.utc_hour, 16, "台北 00:00 是前一天 UTC 16:00");
  });
});

Deno.test("anon 與 authenticated 一支 RPC 都呼叫不了（15 支逐一試）", async () => {
  const calls: Record<string, string> = {
    insert_practice_circle_user_reply:
      "NULL::UUID, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::INTEGER, NULL::BOOLEAN, NULL::BOOLEAN, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::INTEGER",
    reserve_practice_circle_ai_reply:
      "NULL::UUID, NULL::UUID, NULL::TEXT, NULL::INTEGER, NULL::INTEGER, NULL::BOOLEAN, NULL::INTEGER",
    commit_practice_circle_ai_reply:
      "NULL::UUID, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::BOOLEAN, NULL::TEXT",
    release_practice_circle_ai_reply: "NULL::UUID, NULL::UUID, NULL::TEXT",
    list_practice_circle_branch: "NULL::UUID, NULL::TEXT[]",
    list_practice_circle_pending_ai_replies: "NULL::UUID, NULL::TEXT[], NULL::INTEGER",
    list_practice_circle_footprint: "NULL::UUID, NULL::TEXT, NULL::TIMESTAMPTZ",
    list_practice_circle_activity: "NULL::UUID, NULL::TIMESTAMPTZ, NULL::UUID, NULL::INTEGER",
    list_practice_circle_likes: "NULL::UUID, NULL::TEXT[]",
    list_practice_circle_interactions: "NULL::UUID, NULL::TIMESTAMPTZ",
    get_practice_circle_user_state: "NULL::UUID",
    mark_practice_circle_seen: "NULL::UUID, NULL::TIMESTAMPTZ, NULL::BOOLEAN",
    set_practice_circle_mute: "NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::BOOLEAN",
    set_practice_circle_like: "NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::BOOLEAN",
    insert_practice_circle_report: "NULL::UUID, NULL::TEXT, NULL::TEXT",
  };
  await withDb(async (db) => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        for (const [name, args] of Object.entries(calls)) {
          await assertRejects(
            () => db.query(`SELECT * FROM public.${name}(${args})`),
            Error,
            "permission denied",
            `${role} 不能呼叫 ${name}`,
          );
        }
      } finally {
        await db.exec("RESET ROLE");
      }
    }
  });
});
