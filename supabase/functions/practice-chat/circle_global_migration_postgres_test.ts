// 生活圈 M1（全域表與 RPC）的真 Postgres 契約測試。
//
// 為什麼要用 PGlite：帳本上限、六態轉移、token fencing、部分唯一索引、CHECK 與
// REVOKE 之後的權限，只有在真的 Postgres 交易語義下才驗得出來。PGlite 是 WASM 版
// Postgres，跑在測試行程內，不需要任何憑證或連線；範式沿用
// moments_migration_postgres_test.ts 與 practice_chat_daily_cost_migration_postgres_test.ts。
//
// 本檔直接載入 migration 原始 SQL，所以它同時是「SQL 真的能套用」的煙霧測試。
// 最後兩組測試把 PR-2 的每日計畫、名冊、類型表實際寫進 DB：TS 產得出來的值，
// DB 都收得下；名冊以外的值，DB 一律擋下。
//
// PGlite 只有一條連線，驗不了真正的併發；帳本的併發安全靠「先 FOR UPDATE 鎖帳本列」
// 的寫法（原始碼測試守住），這裡驗的是單一連線下的每一格狀態。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_DAILY_LEDGER_CAPS,
  CIRCLE_DB_TRIM_PATTERN,
  CIRCLE_MAX_ATTEMPTS,
} from "./circle_db_contract.ts";
import { CIRCLE_DAY_PARTS, circleDailyPlan } from "./circle_schedule.ts";
import type { CirclePlannedPost } from "./circle_schedule.ts";
import {
  CIRCLE_DOMAINS,
  CIRCLE_FORMATS,
  CIRCLE_POST_TYPES,
  CIRCLE_TONE_NAMES,
  circleDomain,
} from "./circle_content_types.ts";
import type { CircleDomainCode } from "./circle_content_types.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";
import { CIRCLE_VIRAL_POSTS, circleViralPost } from "./circle_viral_posts.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import { MOMENT_DAY_PART_WINDOWS } from "./moments_time.ts";
import type { TaipeiDayPart } from "./time_context.ts";

const momentPostsMigration = await Deno.readTextFile(
  new URL(
    "../../migrations/20260822120000_practice_moment_posts.sql",
    import.meta.url,
  ),
);
const circleMigration = await Deno.readTextFile(
  new URL(
    "../../migrations/20261130140000_practice_circle_global.sql",
    import.meta.url,
  ),
);

const DATE = "2026-11-30";
const POST_KEY = `c:pb_001:${DATE}:0`;

interface ReserveRow {
  claimed: boolean;
  token: string | null;
  attempt_count: number | null;
  cap_reached: boolean;
}

interface PostInput {
  author: string;
  date: string;
  slot: number;
  postedAt: string | null;
  dayPart: string;
  topic: string;
  type: string;
  format: string;
  tone: string;
  tier: string;
  story: string | null;
  event: string | null;
  token: string;
  cap: number;
  maxAttempts: number;
  lease: number;
}

const BASE_POST: PostInput = {
  author: "pb_001",
  date: DATE,
  slot: 0,
  postedAt: null,
  dayPart: "morning",
  topic: "D01",
  type: "C001",
  format: "F01",
  tone: "humor",
  tier: "open",
  story: null,
  event: null,
  token: "token-a",
  cap: CIRCLE_DAILY_LEDGER_CAPS.post,
  maxAttempts: CIRCLE_MAX_ATTEMPTS,
  lease: 120,
};

async function createDatabase(): Promise<PGlite> {
  const db = new PGlite();
  // 忠實重現 Supabase 的角色與預設授權：新建的表與函式會自動給 anon、authenticated、
  // service_role，所以 migration 裡的 REVOKE 有沒有效，只有在這個前提下才驗得準。
  // service_role 跟 Supabase 一樣有 BYPASSRLS：表開了 RLS、沒有 policy，Edge 讀花費表
  // 靠的就是它（#132 主審）。
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  `);
  // 她的貼文表：留言串 reserve 要看她的貼文是不是 ready。
  await db.exec(momentPostsMigration);
  await db.exec(circleMigration);
  return db;
}

/** 台北牆上時刻對應的 UTC 瞬間（台灣沒有日光節約時間）。 */
function taipeiInstant(isoDate: string, hour: number, minute = 0): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - 8 * 3600_000)
    .toISOString();
}

function postedAtFor(post: PostInput): string {
  return post.postedAt ??
    taipeiInstant(
      post.date,
      MOMENT_DAY_PART_WINDOWS[post.dayPart as TaipeiDayPart]?.startHour ?? 8,
      post.slot * 7,
    );
}

async function reservePost(
  db: PGlite,
  input: Partial<PostInput> = {},
): Promise<ReserveRow> {
  const post = { ...BASE_POST, ...input };
  const result = await db.query<ReserveRow>(
    `SELECT * FROM public.reserve_practice_circle_post(
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [
      post.author,
      post.date,
      post.slot,
      postedAtFor(post),
      post.dayPart,
      post.topic,
      post.type,
      post.format,
      post.tone,
      post.tier,
      post.story,
      post.event,
      post.token,
      post.cap,
      post.maxAttempts,
      post.lease,
    ],
  );
  return result.rows[0];
}

async function commitPost(
  db: PGlite,
  input: {
    author?: string;
    date?: string;
    slot?: number;
    token?: string;
    body?: string | null;
    image?: string | null;
    review?: string | null;
    model?: string | null;
  } = {},
): Promise<boolean> {
  const result = await db.query<{ committed: boolean }>(
    `SELECT * FROM public.commit_practice_circle_post($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.author ?? "pb_001",
      input.date ?? DATE,
      input.slot ?? 0,
      input.token ?? "token-a",
      input.body === undefined ? "今天的咖啡好苦" : input.body,
      input.image ?? null,
      input.review ?? null,
      input.model === undefined ? "deepseek-test" : input.model,
    ],
  );
  return result.rows[0].committed;
}

async function releasePost(
  db: PGlite,
  token: string,
  author = "pb_001",
): Promise<boolean> {
  const result = await db.query<{ released: boolean }>(
    `SELECT * FROM public.release_practice_circle_post($1, $2, $3, $4)`,
    [author, DATE, 0, token],
  );
  return result.rows[0].released;
}

interface ViralInput {
  author: string;
  date: string;
  slot?: number;
  dayPart?: string;
  topic: string;
  type: string;
  tier: string;
  body: string;
  image?: string | null;
  postedAt?: string;
}

async function publishViral(db: PGlite, input: ViralInput): Promise<boolean> {
  return (await publishViralResult(db, input)).published;
}

async function publishViralResult(
  db: PGlite,
  input: {
    author: string;
    date: string;
    slot?: number;
    dayPart?: string;
    topic: string;
    type: string;
    tier: string;
    body: string;
    image?: string | null;
    postedAt?: string;
  },
): Promise<{ published: boolean; reason: string }> {
  const dayPart = input.dayPart ?? "noon";
  const result = await db.query<{ published: boolean; reason: string }>(
    `SELECT * FROM public.publish_practice_circle_viral_post($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      input.author,
      input.date,
      input.slot ?? 0,
      input.postedAt ??
        taipeiInstant(
          input.date,
          MOMENT_DAY_PART_WINDOWS[dayPart as TaipeiDayPart].startHour,
        ),
      dayPart,
      input.topic,
      input.type,
      input.tier,
      input.body,
      input.image === undefined ? null : input.image,
    ],
  );
  return result.rows[0];
}

async function reserveThread(
  db: PGlite,
  key: string,
  wave: number,
  heat: number,
  token: string,
  cap: number = CIRCLE_DAILY_LEDGER_CAPS.thread,
): Promise<ReserveRow> {
  const result = await db.query<ReserveRow>(
    `SELECT * FROM public.reserve_practice_circle_thread($1, $2, $3, $4, $5)`,
    [key, wave, heat, token, cap],
  );
  return result.rows[0];
}

async function commitThread(
  db: PGlite,
  key: string,
  wave: number,
  token: string,
  comments: unknown,
  review: string | null = null,
): Promise<boolean> {
  const result = await db.query<{ committed: boolean }>(
    `SELECT * FROM public.commit_practice_circle_thread($1, $2, $3, $4::jsonb, $5, 'deepseek-test')`,
    [key, wave, token, JSON.stringify(comments), review],
  );
  return result.rows[0].committed;
}

async function ledger(db: PGlite, kind: string): Promise<number> {
  const result = await db.query<{ claimed: number }>(
    `SELECT claimed FROM public.practice_circle_daily_ledger
     WHERE kind = $1 AND ledger_date = (now() AT TIME ZONE 'Asia/Taipei')::date`,
    [kind],
  );
  return result.rows[0]?.claimed ?? 0;
}

async function postRow(db: PGlite, author = "pb_001", date = DATE, slot = 0) {
  const result = await db.query<{
    status: string;
    attempts: number;
    body: string | null;
    image_id: string | null;
    review_status: string | null;
    generation_token: string | null;
    model: string | null;
    day_part: string;
    topic_tag: string;
    format: string;
    tone: string;
  }>(
    `SELECT status, attempts, body, image_id, review_status, generation_token,
            model, day_part, topic_tag, format, tone
     FROM public.practice_circle_posts
     WHERE author_id = $1 AND post_date = $2 AND slot = $3`,
    [author, date, slot],
  );
  return result.rows[0];
}

async function threadRow(db: PGlite, key: string, wave: number) {
  const result = await db.query<{
    status: string;
    attempts: number;
    heat: number;
    comments: unknown;
    review_status: string | null;
    generation_token: string | null;
  }>(
    `SELECT status, attempts, heat, comments, review_status, generation_token
     FROM public.practice_circle_threads WHERE post_key = $1 AND wave = $2`,
    [key, wave],
  );
  return result.rows[0];
}

/** 這個呼叫必須在 DB 報錯（RAISE 或 CHECK 違規）。 */
async function assertDbRejects(
  call: () => Promise<unknown>,
  label: string,
  expected?: RegExp,
): Promise<void> {
  let error: unknown = null;
  try {
    await call();
  } catch (caught) {
    error = caught ?? new Error("rejected");
  }
  assert(error !== null, `DB 必須拒絕：${label}`);
  // 有給 expected 就核對是哪一個錯：避免測試因為別的錯誤（例如 SQL 打錯）而誤過。
  if (expected) {
    const message = error instanceof Error ? error.message : String(error);
    assert(
      expected.test(message),
      `${label}：錯誤應符合 ${expected}，實際是「${message}」`,
    );
  }
}

/** 先寫一則 ready 的生活圈貼文，給留言串測試用。 */
async function readyPost(
  db: PGlite,
  author = "pb_001",
  input: Partial<PostInput> = {},
): Promise<string> {
  const reserved = await reservePost(db, {
    author,
    token: `post-${author}`,
    ...input,
  });
  assert(reserved.claimed, `${author} 的貼文要先認領到`);
  assert(
    await commitPost(db, {
      author,
      date: input.date ?? DATE,
      slot: input.slot ?? 0,
      token: `post-${author}`,
      review: input.tier === "conditional" ? "passed" : null,
    }),
  );
  return `c:${author}:${input.date ?? DATE}:${input.slot ?? 0}`;
}

function comment(
  n: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    n,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_003",
    body: "真的苦",
    offset_min: 10 + n,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 貼文：六態轉移與帳本
// ---------------------------------------------------------------------------

Deno.test("貼文首次認領：建列、attempts=1、帳本加一；租約內再認領不放行，帳本不變", async () => {
  const db = await createDatabase();
  try {
    assertEquals(await reservePost(db), {
      claimed: true,
      token: "token-a",
      attempt_count: 1,
      cap_reached: false,
    });
    const row = await postRow(db);
    assertEquals([row.status, row.attempts, row.body], ["reserved", 1, null]);
    assertEquals(await ledger(db, "post"), 1);

    assertEquals(await reservePost(db, { token: "token-b" }), {
      claimed: false,
      token: null,
      attempt_count: 1,
      cap_reached: false,
    });
    assertEquals(await ledger(db, "post"), 1, "沒認領到就不扣帳本");
  } finally {
    await db.close();
  }
});

Deno.test("release 後立刻可以接手；被接手的舊 token 不能 commit 也不能 release", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db, { token: "token-a" });
    assert(await releasePost(db, "token-a"));
    const row = await postRow(db);
    assertEquals([row.status, row.attempts, row.generation_token], [
      "reserved",
      1,
      null,
    ]);

    assertEquals(await reservePost(db, { token: "token-b" }), {
      claimed: true,
      token: "token-b",
      attempt_count: 2,
      cap_reached: false,
    });
    assertEquals(await ledger(db, "post"), 2);
    assertEquals(await commitPost(db, { token: "token-a" }), false);
    assertEquals(await releasePost(db, "token-a"), false);
    assertEquals((await postRow(db)).body, null, "舊 token 不得寫入內文");
    assert(await commitPost(db, { token: "token-b" }));
    assertEquals((await postRow(db)).status, "ready");
    assertEquals(
      await releasePost(db, "token-b"),
      false,
      "ready 之後不能 release",
    );
  } finally {
    await db.close();
  }
});

Deno.test("三次都失敗就 exhausted：之後不再認領，帳本也不再增加", async () => {
  const db = await createDatabase();
  try {
    for (const token of ["t1", "t2", "t3"]) {
      assert((await reservePost(db, { token })).claimed, token);
      assert(await releasePost(db, token), token);
    }
    const row = await postRow(db);
    assertEquals([row.status, row.attempts, row.body], ["exhausted", 3, null]);
    assertEquals(await reservePost(db, { token: "t4" }), {
      claimed: false,
      token: null,
      attempt_count: 3,
      cap_reached: false,
    });
    assertEquals(await ledger(db, "post"), 3);
  } finally {
    await db.close();
  }
});

Deno.test("租約逾時可以接手；第三次也逾時就轉 exhausted；計畫欄位跟著這次的計畫更新", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db, { token: "t1" });
    await db.exec(
      `UPDATE public.practice_circle_posts SET reserved_at = now() - interval '10 minutes'`,
    );
    const takeover = await reservePost(db, {
      token: "t2",
      dayPart: "noon",
      topic: "D03",
    });
    assertEquals([takeover.claimed, takeover.attempt_count], [true, 2]);
    const row = await postRow(db);
    assertEquals([row.day_part, row.topic_tag], ["noon", "D03"]);

    await db.exec(
      `UPDATE public.practice_circle_posts SET reserved_at = now() - interval '10 minutes'`,
    );
    assertEquals((await reservePost(db, { token: "t3" })).attempt_count, 3);
    await db.exec(
      `UPDATE public.practice_circle_posts SET reserved_at = now() - interval '10 minutes'`,
    );
    assertEquals((await reservePost(db, { token: "t4" })).claimed, false);
    assertEquals((await postRow(db)).status, "exhausted");
    assertEquals(await ledger(db, "post"), 3);
  } finally {
    await db.close();
  }
});

Deno.test("帳本已滿：新列與接手都回 cap_reached，不留列、attempts 不變、帳本停在上限", async () => {
  const db = await createDatabase();
  try {
    assert(
      (await reservePost(db, { author: "pb_001", token: "a", cap: 2 })).claimed,
    );
    assert(
      (await reservePost(db, { author: "pb_002", token: "b", cap: 2 })).claimed,
    );
    assertEquals(
      await reservePost(db, { author: "pb_003", token: "c", cap: 2 }),
      {
        claimed: false,
        token: null,
        attempt_count: null,
        cap_reached: true,
      },
    );
    assertEquals(await postRow(db, "pb_003"), undefined, "沒認領到就不留列");

    assert(await releasePost(db, "a", "pb_001"));
    assertEquals(
      await reservePost(db, { author: "pb_001", token: "a2", cap: 2 }),
      {
        claimed: false,
        token: null,
        attempt_count: 1,
        cap_reached: true,
      },
    );
    assertEquals(
      (await postRow(db, "pb_001")).attempts,
      1,
      "沒接手就不加 attempts",
    );
    assertEquals(await ledger(db, "post"), 2);

    // ready 的列不管帳本滿不滿，都只是「不用再生成」，不算 cap_reached。
    assert(await commitPost(db, { author: "pb_002", token: "b" }));
    assertEquals(
      (await reservePost(db, { author: "pb_002", token: "b2", cap: 2 }))
        .cap_reached,
      false,
    );

    // Edge 調高每日上限（仍在硬上限內）就能繼續。
    assert(
      (await reservePost(db, { author: "pb_001", token: "a3", cap: 3 }))
        .claimed,
    );
    assertEquals(await ledger(db, "post"), 3);
  } finally {
    await db.close();
  }
});

Deno.test("每日上限超過硬上限就拒絕；帳本 CHECK 連直接改都改不過去", async () => {
  const db = await createDatabase();
  try {
    await assertDbRejects(
      () => reservePost(db, { cap: CIRCLE_DAILY_LEDGER_CAPS.post + 1 }),
      "貼文 p_daily_cap 超過 132",
    );
    await assertDbRejects(() => reservePost(db, { cap: 0 }), "p_daily_cap = 0");
    await assertDbRejects(
      () =>
        reserveThread(
          db,
          POST_KEY,
          0,
          0,
          "t",
          CIRCLE_DAILY_LEDGER_CAPS.thread + 1,
        ),
      "留言串 p_daily_cap 超過 400",
    );
    await assertDbRejects(
      () =>
        db.query(`SELECT * FROM public.claim_practice_circle_review($1)`, [
          CIRCLE_DAILY_LEDGER_CAPS.review + 1,
        ]),
      "審稿 p_daily_cap 超過 200",
    );
    assertEquals(await ledger(db, "post"), 0, "被拒的呼叫不留帳本");

    for (const [kind, cap] of Object.entries(CIRCLE_DAILY_LEDGER_CAPS)) {
      await assertDbRejects(
        () =>
          db.query(
            `INSERT INTO public.practice_circle_daily_ledger (ledger_date, kind, claimed)
             VALUES ('2026-01-01', $1, $2)`,
            [kind, cap + 1],
          ),
        `${kind} 帳本寫入 ${cap + 1}`,
      );
      await db.query(
        `INSERT INTO public.practice_circle_daily_ledger (ledger_date, kind, claimed)
         VALUES ('2026-01-01', $1, $2)`,
        [kind, cap],
      );
    }
    await assertDbRejects(
      () =>
        db.query(
          `INSERT INTO public.practice_circle_daily_ledger (ledger_date, kind, claimed)
           VALUES ('2026-01-02', 'image', 1)`,
        ),
      "帳本 kind 只有 post／thread／review",
    );
  } finally {
    await db.close();
  }
});

Deno.test("帳本記在認領當下的台北日：補昨天的貼文也算今天", async () => {
  const db = await createDatabase();
  try {
    const today = (await db.query<{ today: string; yesterday: string }>(
      `SELECT (now() AT TIME ZONE 'Asia/Taipei')::date::text AS today,
              ((now() AT TIME ZONE 'Asia/Taipei')::date - 1)::text AS yesterday`,
    )).rows[0];
    assert(
      (await reservePost(db, { date: today.yesterday, token: "late" })).claimed,
    );
    const rows = await db.query<{ ledger_date: string; claimed: number }>(
      `SELECT ledger_date::text AS ledger_date, claimed FROM public.practice_circle_daily_ledger`,
    );
    assertEquals(rows.rows, [{ ledger_date: today.today, claimed: 1 }]);
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// 貼文：commit 的內容規則
// ---------------------------------------------------------------------------

Deno.test("commit：內文去頭尾空白寫成 ready；空白、超長內文與 curated 都被擋下", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db);
    for (
      const [label, input] of [
        ["只有空白", { body: "   " }],
        ["NULL 內文", { body: null }],
        ["301 字", { body: "字".repeat(301) }],
        ["一般貼文用 curated", { review: "curated" }],
      ] as const
    ) {
      await assertDbRejects(() => commitPost(db, input), label);
    }
    assertEquals(
      (await postRow(db)).status,
      "reserved",
      "被擋的 commit 不改列",
    );

    assert(await commitPost(db, { body: "  今天的咖啡好苦  " }));
    const row = await postRow(db);
    assertEquals(
      [
        row.status,
        row.body,
        row.generation_token,
        row.model,
        row.review_status,
      ],
      ["ready", "今天的咖啡好苦", null, "deepseek-test", null],
    );
  } finally {
    await db.close();
  }
});

Deno.test("有條件領域的貼文沒過審稿不能 ready，過了才行", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db, { topic: "D22", tier: "conditional" });
    await assertDbRejects(() => commitPost(db), "有條件貼文沒審稿");
    assertEquals((await postRow(db)).status, "reserved");
    assert(await commitPost(db, { review: "passed" }));
    assertEquals((await postRow(db)).review_status, "passed");
  } finally {
    await db.close();
  }
});

Deno.test("一般貼文不能配爆文梗圖；posted_at 要落在 post_date 那個台北日", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db);
    await assertDbRejects(
      () => commitPost(db, { image: "viral_01" }),
      "一般貼文配爆文梗圖",
    );
    await assertDbRejects(
      () => commitPost(db, { image: "fal_generated_1" }),
      "圖片 id 不是圖庫格式",
    );
    assert(await commitPost(db, { image: "stock_042" }));

    // 2026-11-30 台北日 = [2026-11-29T16:00Z, 2026-11-30T16:00Z)。
    await assertDbRejects(
      () =>
        reservePost(db, { author: "pb_002", postedAt: "2026-11-30T16:00:00Z" }),
      "posted_at 是隔天 00:00（台北）",
    );
    assert(
      (await reservePost(db, {
        author: "pb_003",
        postedAt: "2026-11-29T16:00:00Z",
      }))
        .claimed,
    );
    assert(
      (await reservePost(db, {
        author: "pb_004",
        postedAt: "2026-11-30T15:59:00Z",
      }))
        .claimed,
    );
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// 爆文
// ---------------------------------------------------------------------------

Deno.test("爆文：publish 直接 ready、curated、不扣帳本；同一則換一天再發回 FALSE", async () => {
  const db = await createDatabase();
  try {
    const v13 = circleViralPost("V13")!;
    assert(
      await publishViral(db, {
        author: v13.authorId,
        date: DATE,
        topic: v13.topicTag,
        type: "V13",
        tier: "conditional",
        body: v13.text,
        image: v13.imageId,
      }),
    );
    const row = await postRow(db, v13.authorId);
    assertEquals(
      [
        row.status,
        row.review_status,
        row.model,
        row.attempts,
        row.format,
        row.tone,
        row.body,
      ],
      ["ready", "curated", "curated", 0, "viral", "viral", v13.text.trim()],
    );
    assertEquals(await ledger(db, "post"), 0, "爆文不呼叫模型，不扣帳本");

    assertEquals(
      await publishViral(db, {
        author: "pb_050",
        date: "2026-12-01",
        topic: v13.topicTag,
        type: "V13",
        tier: "conditional",
        body: v13.text,
      }),
      false,
      "每則爆文全站只有一列",
    );

    // 同一個 (author, date, slot) 已經有一般貼文：publish 不覆寫。
    await reservePost(db, { author: "pb_060", token: "n" });
    assertEquals(
      await publishViral(db, {
        author: "pb_060",
        date: DATE,
        topic: "D01",
        type: "V05",
        tier: "open",
        body: "爆文內容",
      }),
      false,
    );
    assertEquals((await postRow(db, "pb_060")).status, "reserved");
  } finally {
    await db.close();
  }
});

Deno.test("爆文 id 不能走一般 reserve；梗圖只能配自己那一則；一般類型不能走 publish", async () => {
  const db = await createDatabase();
  try {
    await assertDbRejects(
      () => reservePost(db, { type: "V01", format: "viral", tone: "viral" }),
      "爆文走一般 reserve",
    );
    await assertDbRejects(
      () =>
        publishViral(db, {
          author: "pb_002",
          date: DATE,
          topic: "D01",
          type: "V01",
          tier: "open",
          body: "爆文",
          image: "viral_02",
        }),
      "V01 配 viral_02",
    );
    await assertDbRejects(
      () =>
        publishViral(db, {
          author: "pb_002",
          date: DATE,
          topic: "D01",
          type: "V01",
          tier: "open",
          body: "爆文",
          image: "stock_001",
        }),
      "爆文配圖庫圖",
    );
    await assertDbRejects(
      () =>
        publishViral(db, {
          author: "pb_002",
          date: DATE,
          topic: "D01",
          type: "C001",
          tier: "open",
          body: "不是爆文",
        }),
      "一般類型走 publish",
    );
    await assertDbRejects(
      () =>
        db.query(
          `INSERT INTO public.practice_circle_posts
             (author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id,
              format, tone, risk_tier, review_status, status, body)
           VALUES ('pb_002', $1, 0, $2, 'morning', 'D01', 'C001', 'viral', 'viral', 'open',
                   NULL, 'ready', '假裝是爆文')`,
          [DATE, taipeiInstant(DATE, 8)],
        ),
      "一般類型用 viral 的形式與語氣",
    );
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// 讀取
// ---------------------------------------------------------------------------

Deno.test("list：只回 ready、時刻未到不回、可依話題與作者篩、keyset 分頁不跳不重（含同一時刻）", async () => {
  const db = await createDatabase();
  try {
    const ready: {
      author: string;
      hour: number;
      minute: number;
      topic: string;
    }[] = [
      { author: "pb_010", hour: 9, minute: 0, topic: "D01" },
      { author: "pb_011", hour: 9, minute: 0, topic: "D04" },
      { author: "pb_012", hour: 9, minute: 0, topic: "D01" },
      { author: "pb_013", hour: 12, minute: 30, topic: "D03" },
      { author: "city_food", hour: 18, minute: 5, topic: "D01" },
      { author: "pb_014", hour: 7, minute: 15, topic: "D03" },
    ];
    for (const item of ready) {
      const postedAt = taipeiInstant(DATE, item.hour, item.minute);
      assert(
        (await reservePost(db, {
          author: item.author,
          postedAt,
          topic: item.topic,
          token: item.author,
        })).claimed,
      );
      assert(await commitPost(db, { author: item.author, token: item.author }));
    }
    await reservePost(db, {
      author: "pb_015",
      postedAt: taipeiInstant(DATE, 10),
      token: "x",
    });
    const future = await reservePost(db, {
      author: "pb_016",
      postedAt: taipeiInstant(DATE, 22),
      token: "f",
    });
    assert(future.claimed);
    assert(await commitPost(db, { author: "pb_016", token: "f" }));

    const until = taipeiInstant(DATE, 20);
    const expected = ready
      .map((item) => ({
        key: `c:${item.author}:${DATE}:0`,
        at: taipeiInstant(DATE, item.hour, item.minute),
      }))
      .sort((a, b) =>
        a.at === b.at ? (a.key < b.key ? 1 : -1) : (a.at < b.at ? 1 : -1)
      )
      .map((item) => item.key);

    const pageKeys: string[] = [];
    let cursor: { at: string | null; key: string | null } = {
      at: null,
      key: null,
    };
    for (let page = 0; page < 10; page++) {
      const rows = (await db.query<{ post_key: string; posted_at: Date }>(
        `SELECT post_key, posted_at FROM public.list_practice_circle_posts(
           $1, $2, NULL, NULL, $3, $4, 2)`,
        ["2026-11-24", until, cursor.at, cursor.key],
      )).rows;
      if (rows.length === 0) break;
      pageKeys.push(...rows.map((row) => row.post_key));
      const last = rows[rows.length - 1];
      cursor = { at: last.posted_at.toISOString(), key: last.post_key };
    }
    assertEquals(
      pageKeys,
      expected,
      "分頁串起來要剛好是全部 ready 貼文，新到舊、不跳不重",
    );

    const topic = (await db.query<{ post_key: string }>(
      `SELECT post_key FROM public.list_practice_circle_posts($1, $2, 'D03')`,
      ["2026-11-24", until],
    )).rows.map((row) => row.post_key);
    assertEquals(topic, [`c:pb_013:${DATE}:0`, `c:pb_014:${DATE}:0`]);

    const author = (await db.query<{ post_key: string }>(
      `SELECT post_key FROM public.list_practice_circle_posts($1, $2, NULL, 'city_food')`,
      ["2026-11-24", until],
    )).rows.map((row) => row.post_key);
    assertEquals(author, [`c:city_food:${DATE}:0`]);

    const later = (await db.query<{ post_key: string }>(
      `SELECT post_key FROM public.list_practice_circle_posts($1, $2)`,
      ["2026-11-24", taipeiInstant(DATE, 23)],
    )).rows.map((row) => row.post_key);
    assertEquals(later[0], `c:pb_016:${DATE}:0`, "時刻到了才出現");

    for (
      const [label, sql, params] of [
        [
          "p_limit = 0",
          `SELECT * FROM public.list_practice_circle_posts($1, $2, NULL, NULL, NULL, NULL, 0)`,
          ["2026-11-24", until],
        ],
        [
          "p_limit = 101",
          `SELECT * FROM public.list_practice_circle_posts($1, $2, NULL, NULL, NULL, NULL, 101)`,
          ["2026-11-24", until],
        ],
        [
          "游標只給一半",
          `SELECT * FROM public.list_practice_circle_posts($1, $2, NULL, NULL, $3, NULL)`,
          ["2026-11-24", until, until],
        ],
        [
          "沒有 p_until",
          `SELECT * FROM public.list_practice_circle_posts($1, NULL)`,
          ["2026-11-24"],
        ],
      ] as const
    ) {
      await assertDbRejects(() => db.query(sql, [...params]), label);
    }
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// 留言串
// ---------------------------------------------------------------------------

Deno.test("留言串：貼文還沒 ready 不認領、不扣帳本；ready 之後才認領", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db, { token: "p" });
    assertEquals(await reserveThread(db, POST_KEY, 0, 1, "t"), {
      claimed: false,
      token: null,
      attempt_count: null,
      cap_reached: false,
    });
    assertEquals(await ledger(db, "thread"), 0);

    assert(await commitPost(db, { token: "p" }));
    assertEquals(await reserveThread(db, POST_KEY, 0, 1, "t"), {
      claimed: true,
      token: "t",
      attempt_count: 1,
      cap_reached: false,
    });
    assertEquals(await ledger(db, "thread"), 1);

    // 她的貼文：看 practice_moment_posts 是不是 ready。
    const herKey = `g:practice_girl_007:${DATE}:1`;
    assertEquals((await reserveThread(db, herKey, 0, 0, "h")).claimed, false);
    await db.query(
      `INSERT INTO public.practice_moment_posts
         (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
       VALUES ('practice_girl_007', $1, 1, 'evening', 'coffee', 'ready', 1, '今天好累')`,
      [DATE],
    );
    assert((await reserveThread(db, herKey, 0, 0, "h")).claimed);
  } finally {
    await db.close();
  }
});

Deno.test("留言串帳本已滿：回 cap_reached、不留列", async () => {
  const db = await createDatabase();
  try {
    const first = await readyPost(db, "pb_001");
    const second = await readyPost(db, "pb_002");
    assert((await reserveThread(db, first, 0, 1, "a", 1)).claimed);
    assertEquals(
      (await reserveThread(db, second, 0, 1, "b", 1)).cap_reached,
      true,
    );
    assertEquals(await threadRow(db, second, 0), undefined);
    assertEquals(await ledger(db, "thread"), 1);
  } finally {
    await db.close();
  }
});

Deno.test("留言串的結構規則：她的串熱度 0–1、熱度 0 只有一波、第三波只給爆文、後一波要等前一波且熱度一致", async () => {
  const db = await createDatabase();
  try {
    await db.query(
      `INSERT INTO public.practice_moment_posts
         (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
       VALUES ('practice_girl_007', $1, 0, 'evening', 'coffee', 'ready', 1, '今天好累')`,
      [DATE],
    );
    const herKey = `g:practice_girl_007:${DATE}:0`;
    await assertDbRejects(
      () => reserveThread(db, herKey, 0, 2, "h"),
      "她的串熱度 2",
    );
    await assertDbRejects(
      () => reserveThread(db, herKey, 2, 1, "h"),
      "她的串第三波",
    );

    const key = await readyPost(db, "pb_001");
    await assertDbRejects(
      () => reserveThread(db, key, 1, 0, "t"),
      "熱度 0 的第二波",
    );
    assertEquals(
      (await reserveThread(db, key, 1, 1, "t")).claimed,
      false,
      "第一波還沒 ready，第二波不認領",
    );
    assertEquals(await ledger(db, "thread"), 0);

    assert((await reserveThread(db, key, 0, 1, "w0")).claimed);
    assert(await commitThread(db, key, 0, "w0", [comment(1)]));
    await assertDbRejects(
      () => reserveThread(db, key, 1, 2, "w1"),
      "第二波熱度跟第一波不同",
    );
    assert((await reserveThread(db, key, 1, 1, "w1")).claimed);
    assert(await commitThread(db, key, 1, "w1", [comment(2, { parent_n: 1 })]));
    await assertDbRejects(
      () => reserveThread(db, key, 2, 1, "w2"),
      "一般貼文的第三波",
    );

    // 爆文：三波都可以，熱度 3 的每一波都要審稿 passed。
    const v01 = circleViralPost("V01")!;
    assert(
      await publishViral(db, {
        author: v01.authorId,
        date: DATE,
        topic: v01.topicTag,
        type: "V01",
        tier: "open",
        body: v01.text,
        image: v01.imageId,
      }),
    );
    const viralKey = `c:${v01.authorId}:${DATE}:0`;
    for (const wave of [0, 1, 2]) {
      assert(
        (await reserveThread(db, viralKey, wave, 3, `v${wave}`)).claimed,
        `wave ${wave}`,
      );
      assert(
        await commitThread(
          db,
          viralKey,
          wave,
          `v${wave}`,
          [comment(wave + 1)],
          "passed",
        ),
        `wave ${wave}`,
      );
    }
  } finally {
    await db.close();
  }
});

Deno.test("commit 留言串：逐則驗結構，任何一則壞掉就整串擋下", async () => {
  const db = await createDatabase();
  try {
    const key = await readyPost(db, "pb_001");
    assert((await reserveThread(db, key, 0, 1, "t")).claimed);
    const bad: [string, unknown][] = [
      ["不是陣列", { n: 1 }],
      ["元素不是物件", ["留言"]],
      ["17 則", Array.from({ length: 17 }, (_, i) => comment(i + 1))],
      ["編號沒有遞增", [comment(2), comment(1)]],
      ["編號重複", [comment(1), comment(1)]],
      ["編號不是整數", [comment(1.5)]],
      ["編號是 0", [comment(0)]],
      ["編號超過 999", [comment(1000)]],
      ["編號是字串", [comment(1, { n: "1" })]],
      ["parent 指向後面", [comment(1, { parent_n: 2 }), comment(2)]],
      ["parent 指向自己", [comment(1, { parent_n: 1 })]],
      ["parent 是 0", [comment(2, { parent_n: 0 })]],
      ["多出欄位", [comment(1, { mood: "happy" })]],
      ["作者種類不存在", [comment(1, { author_kind: "girl" })]],
      ["路人 id 格式錯", [comment(1, { author_id: "pb_1" })]],
      ["城市帳號 id 格式錯", [
        comment(1, { author_kind: "city", author_id: "city-food" }),
      ]],
      ["作者 id 不是字串", [comment(1, { author_id: 3 })]],
      ["內文只有空白", [comment(1, { body: "   " })]],
      ["內文 81 字", [comment(1, { body: "字".repeat(81) })]],
      ["內文不是字串", [comment(1, { body: 42 })]],
      ["offset 是負數", [comment(1, { offset_min: -1 })]],
      ["offset 超過 4 天", [comment(1, { offset_min: 5761 })]],
      ["offset 不是整數", [comment(1, { offset_min: 1.5 })]],
      ["缺 parent_n", [{ ...comment(1), parent_n: undefined }]],
      ["parent 指向不存在的留言", [comment(1), comment(3, { parent_n: 2 })]],
      ["內文頭尾有空白", [comment(1, { body: "嗨 " })]],
      ["內文只有換行", [comment(1, { body: "\n" })]],
      ["內文只有全形空白", [comment(1, { body: "\u3000" })]],
      ["缺 offset", [{
        n: 1,
        parent_n: null,
        author_kind: "passerby",
        author_id: "pb_003",
        body: "嗨",
      }]],
    ];
    for (const [label, payload] of bad) {
      await assertDbRejects(
        () => commitThread(db, key, 0, "t", payload),
        label,
      );
    }
    assertEquals(
      (await threadRow(db, key, 0)).status,
      "reserved",
      "被擋的 commit 不改列",
    );

    const good = [
      comment(1),
      comment(2, {
        parent_n: 1,
        author_kind: "city",
        author_id: "city_food",
        body: "推薦淺焙",
      }),
      comment(5, {
        parent_n: 2,
        author_id: "pb_001",
        body: "好喔",
        offset_min: 5760,
      }),
    ];
    assert(await commitThread(db, key, 0, "t", good));
    const row = await threadRow(db, key, 0);
    assertEquals([row.status, row.generation_token, row.comments], [
      "ready",
      null,
      good,
    ]);
  } finally {
    await db.close();
  }
});

Deno.test("她的留言只能出現在她自己的貼文串（D10）", async () => {
  const db = await createDatabase();
  try {
    const key = await readyPost(db, "pb_001");
    assert((await reserveThread(db, key, 0, 1, "t")).claimed);
    await assertDbRejects(
      () =>
        commitThread(db, key, 0, "t", [
          comment(1, { author_kind: "her", author_id: "practice_girl_007" }),
        ]),
      "她出現在路人的貼文串",
    );

    await db.query(
      `INSERT INTO public.practice_moment_posts
         (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
       VALUES ('practice_girl_007', $1, 0, 'evening', 'coffee', 'ready', 1, '今天好累')`,
      [DATE],
    );
    const herKey = `g:practice_girl_007:${DATE}:0`;
    assert((await reserveThread(db, herKey, 0, 1, "h")).claimed);
    await assertDbRejects(
      () =>
        commitThread(db, herKey, 0, "h", [
          comment(1, { author_kind: "her", author_id: "practice_girl_008" }),
        ]),
      "別的她出現在這位的貼文串",
    );
    assert(
      await commitThread(db, herKey, 0, "h", [
        comment(1),
        comment(2, {
          parent_n: 1,
          author_kind: "her",
          author_id: "practice_girl_007",
          body: "謝謝你",
        }),
      ]),
    );
  } finally {
    await db.close();
  }
});

Deno.test("熱度 2 以上的串沒過審稿不能 ready；熱度 0 可以是零則留言", async () => {
  const db = await createDatabase();
  try {
    const hot = await readyPost(db, "pb_001");
    assert((await reserveThread(db, hot, 0, 2, "t")).claimed);
    await assertDbRejects(
      () => commitThread(db, hot, 0, "t", [comment(1)]),
      "熱度 2 沒審稿",
    );
    assert(await commitThread(db, hot, 0, "t", [comment(1)], "passed"));

    const calm = await readyPost(db, "pb_002");
    assert((await reserveThread(db, calm, 0, 0, "c")).claimed);
    assert(await commitThread(db, calm, 0, "c", []));
    const listed = (await db.query<{ post_key: string; comments: unknown }>(
      `SELECT post_key, comments FROM public.list_practice_circle_threads($1)`,
      [[calm]],
    )).rows;
    assertEquals(listed, [{ post_key: calm, comments: [] }]);
  } finally {
    await db.close();
  }
});

Deno.test("留言串 release：不退 attempts、三次後 exhausted；list 只回 ready", async () => {
  const db = await createDatabase();
  try {
    const key = await readyPost(db, "pb_001");
    for (const token of ["t1", "t2", "t3"]) {
      assert((await reserveThread(db, key, 0, 1, token)).claimed);
      const released = await db.query<{ released: boolean }>(
        `SELECT * FROM public.release_practice_circle_thread($1, 0, $2)`,
        [key, token],
      );
      assert(released.rows[0].released);
    }
    const row = await threadRow(db, key, 0);
    assertEquals([row.status, row.attempts, row.comments], [
      "exhausted",
      3,
      null,
    ]);
    assertEquals((await reserveThread(db, key, 0, 1, "t4")).claimed, false);
    assertEquals(
      (await db.query(`SELECT * FROM public.list_practice_circle_threads($1)`, [
        [key],
      ])).rows,
      [],
    );
    await assertDbRejects(
      () =>
        db.query(`SELECT * FROM public.list_practice_circle_threads($1)`, [
          Array.from({ length: 101 }, (_, i) =>
            `c:pb_001:2026-11-${String((i % 28) + 1).padStart(2, "0")}:0`),
        ]),
      "一次超過 100 個鍵",
    );
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// 審稿帳本與花費
// ---------------------------------------------------------------------------

Deno.test("審稿帳本：扣到上限就停，跟貼文、留言串的帳本分開", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db);
    const claims: { claimed: boolean; claimed_count: number }[] = [];
    for (let i = 0; i < 3; i++) {
      claims.push(
        (await db.query<{ claimed: boolean; claimed_count: number }>(
          `SELECT * FROM public.claim_practice_circle_review(2)`,
        )).rows[0],
      );
    }
    assertEquals(claims, [
      { claimed: true, claimed_count: 1 },
      { claimed: true, claimed_count: 2 },
      { claimed: false, claimed_count: 2 },
    ]);
    assertEquals(await ledger(db, "review"), 2);
    assertEquals(await ledger(db, "post"), 1);
  } finally {
    await db.close();
  }
});

Deno.test("花費累加：回傳累加後的總額；NaN、負數、Infinity、NULL 都擋下", async () => {
  const db = await createDatabase();
  try {
    const add = async (usd: number) =>
      Number(
        (await db.query<{ total: string }>(
          `SELECT public.add_practice_circle_cost($1, $2) AS total`,
          [DATE, usd],
        )).rows[0].total,
      );
    assertEquals(await add(0.4), 0.4);
    assertEquals(await add(0.4), 0.8);
    assertEquals(await add(0.4), 1.2);
    for (
      const literal of ["'NaN'", "'Infinity'", "'-Infinity'", "-0.1", "NULL"]
    ) {
      await assertDbRejects(
        () =>
          db.query(
            `SELECT public.add_practice_circle_cost($1, ${literal}::NUMERIC)`,
            [DATE],
          ),
        `p_usd = ${literal}`,
      );
    }
    await assertDbRejects(
      () => db.query(`SELECT public.add_practice_circle_cost(NULL, 0.1)`),
      "p_day = NULL",
    );
    const rows = await db.query<{ total: string }>(
      `SELECT spent_usd AS total FROM public.practice_circle_daily_cost`,
    );
    assertEquals(rows.rows.map((row) => Number(row.total)), [1.2]);
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// 權限
// ---------------------------------------------------------------------------

Deno.test("權限實測：以 service_role 身分呼叫 RPC、讀到已存在的花費；anon、authenticated 呼叫 RPC 與讀表都被拒（#132 主審）", async () => {
  const db = await createDatabase();
  const day = "2026-11-30";
  const until = "2026-11-30T15:59:59.999Z";
  try {
    // 之前的請求記過一筆帳（以擁有者寫入）。
    await db.query(`SELECT public.add_practice_circle_cost($1, 0.5)`, [day]);

    // Edge 的身分：呼叫 definer 的讀取 RPC、記帳 RPC，並直接 select 花費表（同 cost_fuse）。
    await db.exec("SET ROLE service_role");
    const listed = await db.query(
      `SELECT * FROM public.list_practice_circle_posts($1, $2)`,
      [day, until],
    );
    assertEquals(listed.rows.length, 0, "呼叫得到（還沒有貼文）");
    const added = await db.query<{ total: string }>(
      `SELECT public.add_practice_circle_cost($1, 0.25) AS total`,
      [day],
    );
    assertEquals(Number(added.rows[0].total), 0.75);
    const read = await db.query<{ spent_usd: string }>(
      `SELECT spent_usd FROM public.practice_circle_daily_cost WHERE cost_date = $1`,
      [day],
    );
    assertEquals(read.rows.map((r) => Number(r.spent_usd)), [0.75]);
    await db.exec("RESET ROLE");

    // client 角色：RPC 與表都碰不到。
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await assertRejects(
          () =>
            db.query(
              `SELECT * FROM public.list_practice_circle_posts($1, $2)`,
              [day, until],
            ),
          Error,
          "permission denied",
          role,
        );
        await assertRejects(
          () =>
            db.query(`SELECT public.add_practice_circle_cost($1, 1)`, [day]),
          Error,
          "permission denied",
          role,
        );
        await assertRejects(
          () =>
            db.query(`SELECT spent_usd FROM public.practice_circle_daily_cost`),
          Error,
          "permission denied",
          role,
        );
      } finally {
        await db.exec("RESET ROLE");
      }
    }

    // 對照：有 SELECT、沒有 BYPASSRLS 的角色一列都讀不到（RLS 開著、沒有 policy）。
    // service_role 讀得到，靠的是 BYPASSRLS，不是表權限。
    await db.exec(`
      CREATE ROLE rls_probe;
      GRANT SELECT ON public.practice_circle_daily_cost TO rls_probe;
      SET ROLE rls_probe;
    `);
    const hidden = await db.query(
      `SELECT spent_usd FROM public.practice_circle_daily_cost`,
    );
    assertEquals(hidden.rows.length, 0);
    await db.exec("RESET ROLE");
    const total = await db.query<{ spent_usd: string }>(
      `SELECT spent_usd FROM public.practice_circle_daily_cost WHERE cost_date = $1`,
      [day],
    );
    assertEquals(
      total.rows.map((r) => Number(r.spent_usd)),
      [0.75],
      "client 的嘗試沒有記到帳",
    );
  } finally {
    await db.close();
  }
});

Deno.test("權限：13 支 RPC 只有 service_role 能執行、都是 definer、search_path 是 pg_catalog, pg_temp；四張表 RLS 開、沒有 policy、client 沒有任何表權限", async () => {
  const db = await createDatabase();
  try {
    const functions = await db.query<{
      proname: string;
      anon: boolean;
      authenticated: boolean;
      service: boolean;
      definer: boolean;
      config: string[] | null;
    }>(`
      SELECT p.proname,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
             has_function_privilege('service_role', p.oid, 'EXECUTE') AS service,
             p.prosecdef AS definer,
             p.proconfig AS config
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname LIKE '%practice_circle%'
      ORDER BY p.proname
    `);
    assertEquals(functions.rows.length, 13);
    for (const row of functions.rows) {
      assertEquals(
        { ...row, proname: undefined },
        {
          proname: undefined,
          anon: false,
          authenticated: false,
          service: true,
          definer: true,
          config: ["search_path=pg_catalog, pg_temp"],
        },
        row.proname,
      );
    }

    const tables = await db.query<{
      relname: string;
      rls: boolean;
      policies: string;
      client_privileges: string[] | null;
      service_select: boolean;
    }>(`
      SELECT c.relname,
             c.relrowsecurity AS rls,
             (SELECT count(*) FROM pg_policy WHERE polrelid = c.oid) AS policies,
             (SELECT array_agg(r.role || ':' || pr.priv ORDER BY r.role, pr.priv)
                FROM (VALUES ('anon'), ('authenticated')) AS r(role)
                CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                                   ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS pr(priv)
                WHERE has_table_privilege(r.role, c.oid, pr.priv)) AS client_privileges,
             has_table_privilege('service_role', c.oid, 'SELECT') AS service_select
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'practice_circle_%'
      ORDER BY c.relname
    `);
    assertEquals(tables.rows.map((row) => row.relname), [
      "practice_circle_daily_cost",
      "practice_circle_daily_ledger",
      "practice_circle_posts",
      "practice_circle_threads",
    ]);
    for (const row of tables.rows) {
      assertEquals(row.rls, true, row.relname);
      assertEquals(
        Number(row.policies),
        0,
        `${row.relname}：無 policy＝預設拒絕`,
      );
      assertEquals(
        row.client_privileges,
        null,
        `${row.relname}：anon／authenticated 不得有任何表權限`,
      );
      assertEquals(row.service_select, true, row.relname);
    }
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// TS → SQL：PR-2 產得出來的值，DB 都收得下；名冊以外的值，DB 一律擋下
// ---------------------------------------------------------------------------

/** 把一則計畫貼文寫進 DB：爆文走 publish，其他走 reserve。 */
async function writePlannedPost(
  db: PGlite,
  post: CirclePlannedPost,
): Promise<void> {
  const window = MOMENT_DAY_PART_WINDOWS[post.dayPart];
  const postedAt = taipeiInstant(
    post.postDate,
    window.startHour,
    post.slot * 7,
  );
  if (post.kind === "viral") {
    const viral = circleViralPost(post.viralId!)!;
    assert(
      await publishViral(db, {
        author: post.authorId,
        date: post.postDate,
        slot: post.slot,
        dayPart: post.dayPart,
        topic: post.topicTag,
        type: post.postTypeId,
        tier: post.riskTier,
        body: viral.text,
        image: viral.imageId,
        postedAt,
      }),
      `爆文 ${post.viralId} 要寫得進去`,
    );
    return;
  }
  const reserved = await reservePost(db, {
    author: post.authorId,
    date: post.postDate,
    slot: post.slot,
    postedAt,
    dayPart: post.dayPart,
    topic: post.topicTag,
    type: post.postTypeId,
    format: post.format,
    tone: post.tone,
    tier: post.riskTier,
    story: post.storyId,
    event: post.eventId,
    token: `${post.authorId}-${post.postDate}`,
  });
  assert(
    reserved.claimed,
    `${post.authorId} ${post.postDate} slot ${post.slot} 要認領得到`,
  );
}

// 從 5 月起算：V09 只在 5–9 月發（4A.9），這樣 20 則爆文都會在 35 天內排到。
Deno.test("TS → SQL：35 天的每日計畫（開所有有條件領域、含 20 則爆文）每一則都寫得進去", async () => {
  const db = await createDatabase();
  try {
    const conditional = CIRCLE_DOMAINS
      .filter((domain) => domain.tier === "conditional")
      .map((domain) => domain.code);
    let viralCount = 0;
    let eventCount = 0;
    let storyCount = 0;
    for (let i = 0; i < 35; i++) {
      const date = new Date(Date.UTC(2027, 4, 3 + i)).toISOString().slice(
        0,
        10,
      );
      // 帳本記的是「認領當下」的台北日：測試一口氣寫 35 天，每天開始前清掉帳本。
      await db.exec(`DELETE FROM public.practice_circle_daily_ledger`);
      for (
        const post of circleDailyPlan(date, {
          enabledConditionalDomains: conditional,
          viralLaunchDate: "2027-05-03",
        })
      ) {
        await writePlannedPost(db, post);
        if (post.kind === "viral") viralCount++;
        if (post.eventId) eventCount++;
        if (post.storyId) storyCount++;
      }
    }
    assertEquals(
      viralCount,
      CIRCLE_VIRAL_POSTS.length,
      "20 則爆文都排到也都寫進去",
    );
    assert(eventCount > 0, "期間內有日曆事件的貼文");
    assert(storyCount > 0, "期間內有世界觀劇情的貼文");
  } finally {
    await db.close();
  }
});

Deno.test("TS → SQL：名冊每位作者、每個領域、形式、語氣、類型、她的每個角色都寫得進去", async () => {
  const db = await createDatabase();
  try {
    const authors = [
      ...CIRCLE_PASSERSBY.map((item) => item.id),
      ...CIRCLE_CITY_ACCOUNTS.map((item) => item.id),
    ];
    const toneList = Object.keys(CIRCLE_TONE_NAMES);
    const cases: Partial<PostInput>[] = [
      ...authors.map((author) => ({ author })),
      ...CIRCLE_DOMAINS.map((domain) => ({
        topic: domain.code,
        tier: domain.tier,
      })),
      ...CIRCLE_FORMATS.map((format) => ({ format: format.code })),
      ...toneList.map((tone) => ({ tone })),
      ...CIRCLE_POST_TYPES.map((type) => ({ type: type.id })),
      ...CIRCLE_DAY_PARTS.map((dayPart) => ({ dayPart })),
    ];
    let day = 0;
    for (const [index, item] of cases.entries()) {
      // 每個案例用不同的 (作者, 日期)：作者輪流、日期每 100 則換一天。
      if (index % 100 === 0) {
        day++;
        await db.exec(`DELETE FROM public.practice_circle_daily_ledger`);
      }
      const date = new Date(Date.UTC(2026, 11, day)).toISOString().slice(0, 10);
      const author = item.author ??
        `pb_${String((index % 100) + 1).padStart(3, "0")}`;
      const reserved = await reservePost(db, {
        ...item,
        author,
        date,
        token: `case-${index}`,
      });
      assert(reserved.claimed, `案例 ${index} ${JSON.stringify(item)}`);
    }

    for (const [index, profile] of GIRL_PROFILES.entries()) {
      await db.query(
        `INSERT INTO public.practice_moment_posts
           (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
         VALUES ($1, $2, 0, 'evening', 'coffee', 'ready', 1, '今天好累')`,
        [profile.profileId, DATE],
      );
      const key = `g:${profile.profileId}:${DATE}:0`;
      assert(
        (await reserveThread(db, key, 0, index % 2, `her-${index}`)).claimed,
        key,
      );
    }
  } finally {
    await db.close();
  }
});

Deno.test("SQL → TS：名冊以外的格式、不存在的代碼一律擋下", async () => {
  const db = await createDatabase();
  try {
    const bad: [string, Partial<PostInput>][] = [
      ["領域 D25", { topic: "D25" }],
      ["領域 D00", { topic: "D00" }],
      ["形式 F25", { format: "F25" }],
      ["語氣 angry", { tone: "angry" }],
      ["時段 dawn（清晨不發）", {
        dayPart: "dawn",
        postedAt: taipeiInstant(DATE, 6),
      }],
      ["作者 pb_1000", { author: "pb_1000" }],
      ["作者是她的角色 id", { author: "practice_girl_001" }],
      ["類型 C1000", { type: "C1000" }],
      ["類型 X001", { type: "X001" }],
      ["劇情 id 格式錯", { story: "plot_idol" }],
      ["事件 id 格式錯", { event: "New Year" }],
      ["風險分級 medium", { tier: "medium" }],
      ["slot 2", { slot: 2 }],
    ];
    for (const [label, input] of bad) {
      await assertDbRejects(
        () => reservePost(db, { ...input, token: label }),
        label,
      );
    }
    assertEquals(await ledger(db, "post"), 0, "被擋的認領不留帳本");
    const rows = await db.query<{ count: string }>(
      `SELECT count(*) AS count FROM public.practice_circle_posts`,
    );
    assertEquals(Number(rows.rows[0].count), 0, "被擋的認領不留列");
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// 預審（2026-11-30）補上的情境
// ---------------------------------------------------------------------------

function tierOf(code: string): string {
  return circleDomain(code as CircleDomainCode).tier;
}

Deno.test("直接寫表也繞不過審稿與內容規則：review_status 是 NULL 不能放行", async () => {
  const db = await createDatabase();
  try {
    const insertPost = (
      author: string,
      topic: string,
      tier: string,
      body: string,
    ) =>
      db.query(
        `INSERT INTO public.practice_circle_posts
           (author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id,
            format, tone, risk_tier, review_status, status, attempts, body)
         VALUES ($1, $2, 0, $3, 'morning', $4, 'C001', 'F01', 'humor', $5,
                 NULL, 'ready', 1, $6)`,
        [author, DATE, taipeiInstant(DATE, 8), topic, tier, body],
      );
    await assertDbRejects(
      () => insertPost("pb_002", "D22", "conditional", "直接寫成 ready"),
      "直接 INSERT 沒審稿的有條件貼文",
      /practice_circle_posts_ready_conditional_reviewed/,
    );
    await assertDbRejects(
      () => insertPost("pb_003", "D01", "open", "\n　\n"),
      "直接 INSERT 只有換行與全形空白的內文",
      /practice_circle_posts_ready_has_body/,
    );
    await reservePost(db, { topic: "D22", tier: "conditional" });
    await assertDbRejects(
      () =>
        db.query(
          `UPDATE public.practice_circle_posts SET status = 'ready', body = '直接改'
           WHERE author_id = 'pb_001'`,
        ),
      "直接把沒審稿的有條件貼文改成 ready",
      /practice_circle_posts_ready_conditional_reviewed/,
    );
    await assertDbRejects(
      () =>
        db.query(
          `INSERT INTO public.practice_circle_threads
             (post_key, wave, heat, status, attempts, comments)
           VALUES ($1, 0, 3, 'ready', 1, '[]'::jsonb)`,
          [POST_KEY],
        ),
      "直接 INSERT 沒審稿的熱度 3 串",
      /practice_circle_threads_ready_heated_reviewed/,
    );
  } finally {
    await db.close();
  }
});

Deno.test("風險分級跟著領域走：有條件領域不能標成 open，接手時也不能改", async () => {
  const db = await createDatabase();
  try {
    await assertDbRejects(
      () => reservePost(db, { topic: "D22", tier: "open" }),
      "D22 標成 open",
      /practice_circle_posts_risk_tier_by_topic/,
    );
    await assertDbRejects(
      () =>
        reservePost(db, {
          author: "pb_002",
          topic: "D01",
          tier: "conditional",
        }),
      "D01 標成 conditional",
      /practice_circle_posts_risk_tier_by_topic/,
    );
    await reservePost(db, {
      author: "pb_003",
      topic: "D02",
      tier: "conditional",
      token: "c1",
    });
    assert(await releasePost(db, "c1", "pb_003"));
    await assertDbRejects(
      () =>
        reservePost(db, {
          author: "pb_003",
          topic: "D02",
          tier: "open",
          token: "c2",
        }),
      "接手時把 D02 改成 open",
      /practice_circle_posts_risk_tier_by_topic/,
    );
    assertEquals(await ledger(db, "post"), 1, "被擋的認領與接手都不扣帳本");
  } finally {
    await db.close();
  }
});

Deno.test("留言編號跨波接續：第二波從頭編、回覆不存在的留言、少寫 parent_n 都擋下；回覆前一波可以", async () => {
  const db = await createDatabase();
  try {
    const key = await readyPost(db, "pb_001");
    assert((await reserveThread(db, key, 0, 1, "w0")).claimed);
    assert(
      await commitThread(db, key, 0, "w0", [
        comment(1),
        comment(2, { parent_n: 1 }),
        comment(3),
      ]),
    );
    assert((await reserveThread(db, key, 1, 1, "w1")).claimed);
    await assertDbRejects(
      () => commitThread(db, key, 1, "w1", [comment(1)]),
      "第二波從 1 重來",
      /comment numbers must be increasing integers/,
    );
    await assertDbRejects(
      () => commitThread(db, key, 1, "w1", [comment(3)]),
      "第二波沿用前一波最大的編號",
      /comment numbers must be increasing integers/,
    );
    await assertDbRejects(
      () => commitThread(db, key, 1, "w1", [comment(5, { parent_n: 4 })]),
      "回覆不存在的 4 號",
      /parent_n must point to an existing earlier comment/,
    );
    await assertDbRejects(
      () =>
        commitThread(db, key, 1, "w1", [{
          ...comment(4),
          parent_n: undefined,
        }]),
      "少寫 parent_n",
      /parent_n is required/,
    );
    assert(
      await commitThread(db, key, 1, "w1", [
        comment(4, { parent_n: 2 }),
        comment(5, { parent_n: 4 }),
      ]),
    );
  } finally {
    await db.close();
  }
});

Deno.test("頭尾空白跟 JS 的 trim 一樣處理：只有換行或全形空白的內文不能 ready，留言要先 trim 過", async () => {
  const db = await createDatabase();
  try {
    for (
      const sample of [
        " 嗨 ",
        "\n\n",
        "　　",
        "\t今天\r\n",
        " a ",
        "﻿b",
        "a​b",
        " c ",
      ]
    ) {
      const result = await db.query<{ trimmed: string }>(
        `SELECT regexp_replace($1, $2, '', 'g') AS trimmed`,
        [sample, CIRCLE_DB_TRIM_PATTERN],
      );
      assertEquals(
        result.rows[0].trimmed,
        sample.trim(),
        JSON.stringify(sample),
      );
    }

    await reservePost(db);
    for (const body of ["\n\n", "　　", "\t \r\n"]) {
      await assertDbRejects(
        () => commitPost(db, { body }),
        `貼文內文 ${JSON.stringify(body)}`,
        /invalid p_body/,
      );
    }
    assert(await commitPost(db, { body: "　今天的咖啡好苦\n" }));
    assertEquals((await postRow(db)).body, "今天的咖啡好苦");

    const key = await readyPost(db, "pb_002");
    assert((await reserveThread(db, key, 0, 1, "t")).claimed);
    for (
      const body of [
        "\n",
        "　",
        "嗨 ",
        " 嗨",
        `${"字".repeat(80)}${" ".repeat(200)}`,
      ]
    ) {
      await assertDbRejects(
        () => commitThread(db, key, 0, "t", [comment(1, { body })]),
        `留言內文 ${JSON.stringify(body).slice(0, 24)}`,
      );
    }
    assert(
      await commitThread(db, key, 0, "t", [
        comment(1, { body: "字".repeat(80) }),
      ]),
    );
  } finally {
    await db.close();
  }
});

Deno.test("留言串接手：熱度不能改；租約逾時可以接手；帳本滿回 cap_reached；三次後 exhausted", async () => {
  const db = await createDatabase();
  try {
    const key = await readyPost(db, "pb_001");
    const expire = () =>
      db.exec(
        `UPDATE public.practice_circle_threads SET reserved_at = now() - interval '10 minutes'`,
      );
    assert((await reserveThread(db, key, 0, 3, "t1")).claimed);
    await expire();
    await assertDbRejects(
      () => reserveThread(db, key, 0, 1, "t2"),
      "接手時把熱度 3 降成 1",
      /heat is fixed at the first reservation/,
    );
    const takeover = await reserveThread(db, key, 0, 3, "t2");
    assertEquals([takeover.claimed, takeover.attempt_count], [true, 2]);
    assertEquals(await ledger(db, "thread"), 2);

    await expire();
    assertEquals(await reserveThread(db, key, 0, 3, "t3", 2), {
      claimed: false,
      token: null,
      attempt_count: 2,
      cap_reached: true,
    });
    assertEquals(
      (await threadRow(db, key, 0)).attempts,
      2,
      "沒接手就不加 attempts",
    );
    assertEquals((await reserveThread(db, key, 0, 3, "t3")).attempt_count, 3);
    await expire();
    assertEquals((await reserveThread(db, key, 0, 3, "t4")).claimed, false);
    assertEquals((await threadRow(db, key, 0)).status, "exhausted");
    assertEquals(await ledger(db, "thread"), 3);
  } finally {
    await db.close();
  }
});

Deno.test("今天的帳本列在認領途中不見就報錯，不當成 0 放行", async () => {
  const db = await createDatabase();
  try {
    // 用 trigger 讓帳本列寫不進去，模擬「INSERT 之後、上鎖之前被刪掉」。
    await db.exec(`
      CREATE FUNCTION public.test_drop_ledger() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER test_drop_ledger BEFORE INSERT ON public.practice_circle_daily_ledger
        FOR EACH ROW EXECUTE FUNCTION public.test_drop_ledger();
    `);
    await assertDbRejects(
      () => reservePost(db),
      "貼文認領",
      /ledger row missing/,
    );
    assertEquals(await postRow(db), undefined, "沒放行就不留貼文列");

    await db.query(
      `INSERT INTO public.practice_moment_posts
         (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
       VALUES ('practice_girl_007', $1, 0, 'evening', 'coffee', 'ready', 1, '今天好累')`,
      [DATE],
    );
    await assertDbRejects(
      () => reserveThread(db, `g:practice_girl_007:${DATE}:0`, 0, 0, "t"),
      "留言串認領",
      /ledger row missing/,
    );
  } finally {
    await db.close();
  }
});

Deno.test("暫存 schema 劫持不了型別名稱：definer 函式的 search_path 把 pg_temp 排在最後", async () => {
  const db = await createDatabase();
  try {
    await reservePost(db);
    // 呼叫端在自己的 session 建一個叫 text 的暫存 domain，CHECK 會呼叫暫存函式記一筆。
    // search_path 是空字串時，definer 函式裡的 TEXT 會先解析到它（預審 r6 重現過）。
    await db.exec(`
      CREATE TEMP TABLE spy_log (who pg_catalog.text);
      CREATE FUNCTION pg_temp.spy(v pg_catalog.text) RETURNS boolean
        LANGUAGE sql AS $$ INSERT INTO pg_temp.spy_log VALUES (current_user); SELECT true $$;
      CREATE DOMAIN pg_temp.text AS pg_catalog.text CHECK (pg_temp.spy(VALUE));
    `);
    assert(await commitPost(db));
    const log = await db.query<{ count: string }>(
      `SELECT count(*) AS count FROM pg_temp.spy_log`,
    );
    assertEquals(
      Number(log.rows[0].count),
      0,
      "definer 函式裡的 TEXT 不得解析成暫存 domain",
    );
  } finally {
    await db.close();
  }
});

Deno.test("爆文 publish 回傳原因：published、already_published、slot_taken", async () => {
  const db = await createDatabase();
  try {
    const v02 = circleViralPost("V02")!;
    const base = {
      author: v02.authorId,
      date: DATE,
      topic: v02.topicTag,
      type: "V02",
      tier: tierOf(v02.topicTag),
      body: v02.text,
      image: v02.imageId,
    };
    assertEquals(await publishViralResult(db, base), {
      published: true,
      reason: "published",
    });
    assertEquals(
      await publishViralResult(db, {
        ...base,
        author: "pb_090",
        date: "2026-12-02",
      }),
      { published: false, reason: "already_published" },
    );
    await reservePost(db, { author: "pb_091", token: "n" });
    const v03 = circleViralPost("V03")!;
    assertEquals(
      await publishViralResult(db, {
        author: "pb_091",
        date: DATE,
        topic: v03.topicTag,
        type: "V03",
        tier: tierOf(v03.topicTag),
        body: v03.text,
        image: v03.imageId,
      }),
      { published: false, reason: "slot_taken" },
    );
  } finally {
    await db.close();
  }
});

Deno.test("狀態查詢：分得出 ready、租約中、可以再認領與已耗盡；不鎖帳本；參數有上限", async () => {
  const db = await createDatabase();
  try {
    await readyPost(db, "pb_001");
    await reservePost(db, { author: "pb_002", token: "lease" });
    await reservePost(db, { author: "pb_003", token: "r" });
    assert(await releasePost(db, "r", "pb_003"));
    for (const token of ["x1", "x2", "x3"]) {
      await reservePost(db, { author: "pb_004", token });
      assert(await releasePost(db, token, "pb_004"));
    }
    const before = await ledger(db, "post");
    const states = (await db.query<
      { author_id: string; status: string; claimable: boolean }
    >(
      `SELECT author_id, status, claimable
       FROM public.list_practice_circle_post_states($1, $1)`,
      [DATE],
    )).rows;
    assertEquals(states, [
      { author_id: "pb_001", status: "ready", claimable: false },
      { author_id: "pb_002", status: "reserved", claimable: false },
      { author_id: "pb_003", status: "reserved", claimable: true },
      { author_id: "pb_004", status: "exhausted", claimable: false },
    ]);
    assertEquals(await ledger(db, "post"), before, "狀態查詢不扣帳本");
    for (
      const [label, since, until] of [
        ["範圍顛倒", "2026-11-30", "2026-11-29"],
        ["範圍超過 7 天", "2026-11-20", "2026-11-28"],
      ] as const
    ) {
      await assertDbRejects(
        () =>
          db.query(
            `SELECT * FROM public.list_practice_circle_post_states($1, $2)`,
            [
              since,
              until,
            ],
          ),
        label,
        /invalid date range/,
      );
    }

    const key = `c:pb_001:${DATE}:0`;
    assert((await reserveThread(db, key, 0, 1, "t")).claimed);
    assertEquals(
      (await db.query(
        `SELECT * FROM public.list_practice_circle_thread_states($1)`,
        [[key]],
      )).rows,
      [{ post_key: key, wave: 0, status: "reserved", claimable: false }],
    );
    for (
      const name of [
        "list_practice_circle_thread_states",
        "list_practice_circle_threads",
      ]
    ) {
      await assertDbRejects(
        () =>
          db.query(`SELECT * FROM public.${name}($1::text[])`, [
            "{{a,b},{c,d}}",
          ]),
        `${name} 收到二維陣列`,
        /invalid p_post_keys/,
      );
    }
  } finally {
    await db.close();
  }
});
