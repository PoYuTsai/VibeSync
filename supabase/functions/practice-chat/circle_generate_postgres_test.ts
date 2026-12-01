// 生活圈全域生成 × 真 Postgres（PGlite）整合測試：套上 M1，讓 `fillCirclePosts`、
// `fillCircleThreads` 實際呼叫 RPC，確認 DB 收得下生成流程寫的東西（參數、發文時刻、
// 留言 JSON、跨波編號、審稿狀態、只發文字），以及租約逾時後的接手、token fencing、
// 第三次嘗試轉 exhausted 都照 M1 的規則走。模型用假的，不連網；死線看假時鐘。
// 只給 --allow-read（CI 的 Postgres 步驟）：不讀環境變數、不寫檔。
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import type {
  CircleDomainCode,
  CircleFormatCode,
} from "./circle_content_types.ts";
import {
  circleCanonicalPlan,
  type CircleGenerationDeps,
  type CircleThreadTarget,
  fillCirclePosts,
  fillCircleThreads,
} from "./circle_generate.ts";
import { circlePostKey } from "./circle_schedule.ts";
import { commitCirclePost, commitCircleThread } from "./circle_store.ts";
import { CIRCLE_HER_POST_TOPIC } from "./circle_thread_plan.ts";
import { circleViralPost } from "./circle_viral_posts.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import type { DeepSeekArgs, DeepSeekResult } from "./deepseek.ts";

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

async function createDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
  `);
  await db.exec(momentPostsMigration);
  await db.exec(circleMigration);
  return db;
}

/** PostgREST 把 DATE 回成 `YYYY-MM-DD`、時間回成字串；PGlite 回 Date，這裡轉成一樣的形狀。 */
function postgrestShape(row: Record<string, unknown>): Record<string, unknown> {
  const shaped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    shaped[key] = value instanceof Date
      ? key.endsWith("_date")
        ? value.toISOString().slice(0, 10)
        : value.toISOString()
      : value;
  }
  return shaped;
}

function pgArrayLiteral(values: unknown[]): string {
  return `{${
    values.map((v) =>
      `"${String(v).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
    )
      .join(",")
  }}`;
}

/** 把生成流程的 rpc／from 轉成 PGlite 查詢（具名參數，跟 PostgREST 一樣按名字對）。 */
function pgliteClient(db: PGlite): CircleGenerationDeps["supabase"] {
  return {
    async rpc(fn: string, params: Record<string, unknown>) {
      const keys = Object.keys(params);
      const args = keys.map((key, i) => {
        const cast = key === "p_comments"
          ? "::jsonb"
          : key === "p_post_keys"
          ? "::text[]"
          : "";
        return `${key} => $${i + 1}${cast}`;
      }).join(", ");
      const values = keys.map((key) => {
        const value = params[key];
        if (key === "p_comments") return JSON.stringify(value);
        if (Array.isArray(value)) return pgArrayLiteral(value);
        return value;
      });
      try {
        const result = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.${fn}(${args})`,
          values,
        );
        return { data: result.rows.map(postgrestShape), error: null };
      } catch (e) {
        return {
          data: null,
          error: { message: e instanceof Error ? e.message : String(e) },
        };
      }
    },
    from(table: string) {
      return {
        select(columns: string) {
          let column = "";
          let value: unknown;
          const builder = {
            eq(name: string, v: unknown) {
              column = name;
              value = v;
              return builder;
            },
            async maybeSingle() {
              const result = await db.query<Record<string, unknown>>(
                `SELECT ${columns} FROM public.${table} WHERE ${column} = $1`,
                [value],
              );
              return { data: result.rows[0] ?? null, error: null };
            },
          };
          return builder;
        },
      };
    },
  };
}

const USAGE = {
  promptTokens: 1_200,
  promptCacheHitTokens: 200,
  promptCacheMissTokens: 1_000,
  completionTokens: 150,
};

const SAMPLE =
  "今天下班的路上突然下雨只好躲在騎樓等雨停順便滑手機看大家都在聊什麼結果越看越餓決定回家煮泡麵配蛋人生就是這麼簡單又樸實明天還要早起上班真的好想請假在家睡一整天";

function fakeDeepSeek() {
  let calls = 0;
  const hooks: {
    /** 生成呼叫回應之前先跑（模擬同一時間別的 worker 在做事）。 */
    beforeGenerationReply?: () => Promise<void>;
  } = {};
  const call = async (args: DeepSeekArgs): Promise<DeepSeekResult> => {
    calls++;
    const system = args.messages[0].content;
    const user = args.messages[1].content;
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則路人")) {
      await hooks.beforeGenerationReply?.();
      const [, min, max] = /長度：(\d+)–(\d+) 字/.exec(user)!.map(Number);
      const text = [...SAMPLE].slice(0, Math.min(max, min + 6)).join("");
      return { text: JSON.stringify({ text: `  ${text}  ` }), usage: USAGE };
    }
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則貼文底下")) {
      await hooks.beforeGenerationReply?.();
      const skeleton = user.slice(user.indexOf("【留言骨架】"));
      const comments = [...skeleton.matchAll(/^(c\d+)｜/gm)].map((m) => ({
        ref: m[1],
        text: "這個我懂，之前也遇過一樣的事",
      }));
      return { text: JSON.stringify({ comments }), usage: USAGE };
    }
    return { text: '{"ok": true, "violations": []}', usage: USAGE };
  };
  return { call, count: () => calls, hooks };
}

/** 台北 2026-12-10 23:50。假時鐘也從這一刻開始。 */
const NOW = new Date("2026-12-10T15:50:00Z");
const TODAY = "2026-12-10";
/** 假時鐘走不到的死線。 */
const FAR = NOW.getTime() + 60_000;
const ZERO_BUDGET = { generationMinMs: 0, reviewMs: 0, perCommentMs: 0 };

const CONFIG: CircleGenerationDeps["config"] = {
  enabled: true,
  enabledConditionalDomains: ["D02", "D05", "D06", "D08", "D18", "D22"],
  viralLaunchDate: "2026-12-09",
  disabledViralIds: [],
  costBudgetUsd: 3,
};

function deps(
  db: PGlite,
  model: ReturnType<typeof fakeDeepSeek>,
  clock: { t: number } = { t: NOW.getTime() },
): CircleGenerationDeps {
  return {
    supabase: pgliteClient(db),
    callDeepSeek: model.call,
    apiKey: "test-key",
    config: CONFIG,
    now: () => clock.t,
  };
}

/**
 * 包一層：記下每次 RPC，指定的 RPC 一被呼叫，假時鐘就往前跳（模擬慢的 DB：認領完
 * 就過了死線，那一列就握著 token、不 release）。
 */
function recordingClient(db: PGlite, clock: { t: number }) {
  const inner = pgliteClient(db);
  const calls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const state: { stallOn: string | null } = { stallOn: null };
  const client: CircleGenerationDeps["supabase"] = {
    async rpc(fn: string, params: Record<string, unknown>) {
      calls.push({ fn, params });
      if (fn === state.stallOn) clock.t += 150;
      return await inner.rpc(fn, params);
    },
    from: (table: string) => inner.from(table),
  };
  return { client, calls, state };
}

function postKeyOf(params: Record<string, unknown>): string {
  return `c:${params.p_author_id}:${params.p_post_date}:${params.p_slot}`;
}

Deno.test("PGlite：貼文、爆文、留言串都寫得進真的 M1；第二波接得上；花費記進帳本", async () => {
  const db = await createDatabase();
  try {
    const model = fakeDeepSeek();
    const d = deps(db, model);

    const posts = await fillCirclePosts({
      deps: d,
      now: NOW,
      deadlineAt: FAR,
      maxPosts: 12,
    });
    const regular = posts.outcomes.filter((o) =>
      !o.outcome.startsWith("viral")
    );
    assertEquals(regular.length, 12);
    assert(
      regular.every((o) => o.outcome === "committed"),
      JSON.stringify(regular),
    );
    assert(posts.outcomes.some((o) => o.outcome === "viral_published"));

    const ready = await db.query<{
      post_key: string;
      author_id: string;
      post_type_id: string;
      topic_tag: string;
      format: string;
      risk_tier: string;
      review_status: string | null;
      image_id: string | null;
      body: string;
      posted_at: Date;
    }>(
      `SELECT 'c:' || author_id || ':' || post_date::text || ':' || slot AS post_key,
              author_id, post_type_id, topic_tag, format, risk_tier,
              review_status, image_id, body, posted_at
         FROM public.practice_circle_posts WHERE status = 'ready'`,
    );
    const generated = ready.rows.filter((r) => !r.post_type_id.startsWith("V"));
    assertEquals(generated.length, 12);
    for (const row of generated) {
      assertEquals(row.image_id, null, "路人貼文在 S3 之前只發文字");
      assertEquals(row.body, row.body.trim());
      assertEquals(
        row.review_status,
        row.risk_tier === "conditional" ? "passed" : null,
      );
    }
    const virals = ready.rows.filter((r) => r.post_type_id.startsWith("V"));
    assert(virals.length >= 1);
    for (const row of virals) {
      assertEquals(row.image_id, circleViralPost(row.post_type_id)!.imageId);
    }

    // 第二次跑：已經 ready 的不再認領，爆文不重發。
    const again = await fillCirclePosts({
      deps: d,
      now: NOW,
      deadlineAt: FAR,
      maxPosts: 12,
    });
    assert(
      !again.outcomes.some((o) => o.outcome.startsWith("viral_published")),
    );
    const total = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.practice_circle_posts WHERE status = 'ready'`,
    );
    assertEquals(total.rows[0].n, ready.rows.length + 12);

    // 留言串：拿剛寫進去的貼文當目標（含爆文）。
    const targets: CircleThreadTarget[] = ready.rows.map((row) => {
      const viral = row.post_type_id.startsWith("V")
        ? circleViralPost(row.post_type_id)!
        : null;
      return {
        postKey: row.post_key,
        kind: viral
          ? "viral"
          : row.author_id.startsWith("city_")
          ? "city"
          : "passerby",
        authorId: row.author_id,
        topicTag: row.topic_tag as CircleDomainCode,
        format: viral ? "viral" : row.format as CircleFormatCode,
        threadRules: viral?.threadRules ?? [],
        postedAt: row.posted_at,
        body: row.body,
      };
    });
    const first = await fillCircleThreads({
      deps: d,
      targets,
      now: NOW,
      deadlineAt: FAR,
      maxThreads: targets.length,
    });
    assert(first.outcomes.length > 0);
    assert(
      first.outcomes.every((o) => o.outcome === "committed"),
      JSON.stringify(first.outcomes),
    );
    const threads = await db.query<
      { post_key: string; heat: number; review_status: string | null }
    >(
      `SELECT post_key, heat, review_status FROM public.practice_circle_threads
        WHERE status = 'ready' AND wave = 0`,
    );
    assertEquals(threads.rows.length, first.outcomes.length);
    for (const row of threads.rows) {
      if (row.heat >= 2) assertEquals(row.review_status, "passed");
    }

    // 隔天：有第二波的串接著長，DB 驗跨波編號與回覆對象。
    const nextDay = new Date(NOW.getTime() + 24 * 3_600_000);
    const second = await fillCircleThreads({
      deps: d,
      targets,
      now: nextDay,
      deadlineAt: FAR,
      maxThreads: targets.length,
    });
    assert(
      second.outcomes.some((o) => o.key.endsWith("#1")),
      JSON.stringify(second.outcomes),
    );
    assert(
      second.outcomes.every((o) => o.outcome === "committed"),
      JSON.stringify(second.outcomes),
    );

    // 第三天：爆文的第三波（只有爆文有）也寫得進去。
    const third = await fillCircleThreads({
      deps: d,
      targets,
      now: new Date(NOW.getTime() + 48 * 3_600_000),
      deadlineAt: FAR,
      maxThreads: targets.length,
    });
    const thirdWaves = third.outcomes.filter((o) => o.key.endsWith("#2"));
    assert(thirdWaves.length >= 1, JSON.stringify(third.outcomes));
    assert(
      thirdWaves.every((o) => o.outcome === "committed"),
      JSON.stringify(third.outcomes),
    );
    const viralKeys = new Set(
      targets.filter((t) => t.kind === "viral").map((t) => t.postKey),
    );
    for (const o of thirdWaves) assert(viralKeys.has(o.key.split("#")[0]));

    // 記帳的台北日看呼叫開始的時刻（注入的時鐘停在 NOW），不看真實時間。
    const cost = await db.query<{ day: string; spent: string }>(
      `SELECT cost_date::text AS day, spent_usd::text AS spent
         FROM public.practice_circle_daily_cost`,
    );
    assertEquals(cost.rows.map((r) => r.day), [TODAY]);
    assert(Number(cost.rows[0].spent) > 0);
    assertEquals(model.count() > 0, true);
  } finally {
    await db.close();
  }
});

Deno.test("PGlite：她的貼文串寫得進 M1，她本人的留言是 her、只回別人", async () => {
  const db = await createDatabase();
  try {
    const girl = GIRL_PROFILES[0];
    // 這個鍵的熱度是 1、第一波有她本人的回覆（換鍵前先確認，見下面的斷言）。
    const date = "2026-12-02";
    await db.query(
      `INSERT INTO public.practice_moment_posts
         (profile_id, post_date, slot, day_part, theme_id, status, attempts, body)
       VALUES ($1, $2, 1, 'evening', 'coffee', 'ready', 1, '今天下班看到很美的晚霞')`,
      [girl.profileId, date],
    );
    const model = fakeDeepSeek();
    const d = deps(db, model);
    const target: CircleThreadTarget = {
      postKey: `g:${girl.profileId}:${date}:1`,
      kind: "her",
      authorId: girl.profileId,
      topicTag: CIRCLE_HER_POST_TOPIC,
      format: "her",
      threadRules: [],
      postedAt: new Date(`${date}T11:30:00Z`),
      body: "今天下班看到很美的晚霞",
    };
    const report = await fillCircleThreads({
      deps: d,
      targets: [target],
      now: NOW,
      deadlineAt: FAR,
    });
    assertEquals(report.outcomes, [{
      key: `${target.postKey}#0`,
      outcome: "committed",
    }]);
    const rows = await db.query<{
      comments: Array<
        { author_kind: string; author_id: string; parent_n: number | null }
      >;
    }>(
      `SELECT comments FROM public.practice_circle_threads WHERE post_key = $1 AND status = 'ready'`,
      [target.postKey],
    );
    assertEquals(rows.rows.length, 1);
    const own = rows.rows[0].comments.filter((c) => c.author_kind === "her");
    assert(own.length >= 1, "這個鍵應該有她本人的回覆");
    for (const c of own) {
      assertEquals(c.author_id, girl.profileId);
      assert(c.parent_n !== null);
    }
  } finally {
    await db.close();
  }
});

Deno.test("PGlite：租約逾時後接手（貼文）——租約有效時 DB 不讓接手；過期後換新 token、attempts 2；舊 token 的 commit／release 回 FALSE", async () => {
  const db = await createDatabase();
  try {
    const clock = { t: NOW.getTime() };
    const model = fakeDeepSeek();
    const rec = recordingClient(db, clock);
    const d: CircleGenerationDeps = {
      ...deps(db, model, clock),
      supabase: rec.client,
      timeBudget: ZERO_BUDGET,
    };

    // 第一輪：認領到第一則就過了死線 → 不打模型、不 release，那一列握著舊 token。
    rec.state.stallOn = "reserve_practice_circle_post";
    const first = await fillCirclePosts({
      deps: d,
      now: NOW,
      deadlineAt: clock.t + 100,
    });
    const reserves = rec.calls.filter((c) =>
      c.fn === "reserve_practice_circle_post"
    );
    assertEquals(reserves.length, 1);
    const held = reserves[0].params;
    const key = postKeyOf(held);
    const oldToken = String(held.p_generation_token);
    assertEquals(
      first.outcomes.find((o) => o.key === key)?.outcome,
      "deadline",
    );
    assertEquals(model.count(), 0);
    const where = "author_id = $1 AND post_date = $2 AND slot = $3";
    const keyValues = [held.p_author_id, held.p_post_date, held.p_slot];
    const rowOf = async () =>
      (await db.query<
        {
          status: string;
          attempts: number;
          generation_token: string | null;
          body: string | null;
        }
      >(
        `SELECT status, attempts, generation_token, body
           FROM public.practice_circle_posts WHERE ${where}`,
        keyValues,
      )).rows[0];
    assertEquals(await rowOf(), {
      status: "reserved",
      attempts: 1,
      generation_token: oldToken,
      body: null,
    });

    // 租約有效：拿另一個 token 直接 reserve，DB 不讓接手；生成流程也不去認領它。
    const intruder = await rec.client.rpc("reserve_practice_circle_post", {
      ...held,
      p_generation_token: "intruder-token",
    });
    assertEquals(
      (intruder.data as Array<Record<string, unknown>>)[0].claimed,
      false,
    );
    rec.state.stallOn = null;
    rec.calls.length = 0;
    await fillCirclePosts({ deps: d, now: NOW, deadlineAt: FAR });
    assert(
      !rec.calls.some((c) =>
        c.fn === "reserve_practice_circle_post" && postKeyOf(c.params) === key
      ),
      "租約有效時不能接手",
    );
    assertEquals(await rowOf(), {
      status: "reserved",
      attempts: 1,
      generation_token: oldToken,
      body: null,
    });

    // 租約過期。第三輪接手；新的 worker 生成到一半，舊的 worker 才回來想
    // commit／release，DB 都回 FALSE、不覆寫。
    await db.query(
      `UPDATE public.practice_circle_posts
          SET reserved_at = now() - interval '10 minutes' WHERE ${where}`,
      keyValues,
    );
    const post = circleCanonicalPlan(String(held.p_post_date), [], CONFIG)
      .find((p) => circlePostKey(p) === key)!;
    const stale: unknown[] = [];
    let staleWorkerRan = false;
    model.hooks.beforeGenerationReply = async () => {
      if (staleWorkerRan) return;
      staleWorkerRan = true;
      stale.push(
        await commitCirclePost(rec.client, post, {
          token: oldToken,
          body: "舊的 worker 晚到的稿子",
          reviewStatus: null,
          model: "deepseek-flash",
        }),
      );
      const released = await rec.client.rpc("release_practice_circle_post", {
        p_author_id: held.p_author_id,
        p_post_date: held.p_post_date,
        p_slot: held.p_slot,
        p_generation_token: oldToken,
        p_max_attempts: 3,
      });
      stale.push(released.data);
      stale.push(await rowOf());
    };
    rec.calls.length = 0;
    const third = await fillCirclePosts({ deps: d, now: NOW, deadlineAt: FAR });
    const retake = rec.calls.find((c) =>
      c.fn === "reserve_practice_circle_post" && postKeyOf(c.params) === key
    )!;
    const newToken = String(retake.params.p_generation_token);
    assert(newToken !== oldToken, "接手要換新 token");
    assertEquals(stale, [
      { committed: false, error: null },
      [{ released: false }],
      {
        status: "reserved",
        attempts: 2,
        generation_token: newToken,
        body: null,
      },
    ]);
    assertEquals(
      third.outcomes.find((o) => o.key === key)?.outcome,
      "committed",
    );
    const row = await rowOf();
    assertEquals([row.status, row.attempts, row.generation_token], [
      "ready",
      2,
      null,
    ]);
    assert(row.body !== "舊的 worker 晚到的稿子", "舊 worker 的稿子沒有寫進去");
  } finally {
    await db.close();
  }
});

Deno.test("PGlite：租約逾時後接手（留言串）——租約有效時 DB 不讓接手；過期後換新 token、attempts 2；舊 token 的 commit／release 回 FALSE", async () => {
  const db = await createDatabase();
  try {
    const clock = { t: NOW.getTime() };
    const model = fakeDeepSeek();
    const rec = recordingClient(db, clock);
    const d: CircleGenerationDeps = {
      ...deps(db, model, clock),
      supabase: rec.client,
      timeBudget: ZERO_BUDGET,
    };
    // 先有一則 ready 的爆文（串只長在 ready 的貼文底下）。
    await fillCirclePosts({ deps: d, now: NOW, deadlineAt: FAR });
    const viralRow = (await db.query<
      {
        author_id: string;
        post_type_id: string;
        post_key: string;
        posted_at: Date;
      }
    >(
      `SELECT author_id, post_type_id, posted_at,
              'c:' || author_id || ':' || post_date::text || ':' || slot AS post_key
         FROM public.practice_circle_posts
        WHERE status = 'ready' AND post_type_id LIKE 'V%'
        ORDER BY posted_at LIMIT 1`,
    )).rows[0];
    const viral = circleViralPost(viralRow.post_type_id)!;
    const target: CircleThreadTarget = {
      postKey: viralRow.post_key,
      kind: "viral",
      authorId: viralRow.author_id,
      topicTag: viral.topicTag,
      format: "viral",
      threadRules: viral.threadRules,
      postedAt: viralRow.posted_at,
      body: viral.text,
    };
    const waveKey = `${target.postKey}#0`;
    const rowOf = async () =>
      (await db.query<
        { status: string; attempts: number; generation_token: string | null }
      >(
        `SELECT status, attempts, generation_token
           FROM public.practice_circle_threads WHERE post_key = $1 AND wave = 0`,
        [target.postKey],
      )).rows[0];

    // 第一輪：認領之後就過了死線 → 不打模型、不 release。
    rec.calls.length = 0;
    const callsBefore = model.count();
    rec.state.stallOn = "reserve_practice_circle_thread";
    const first = await fillCircleThreads({
      deps: d,
      targets: [target],
      now: NOW,
      deadlineAt: clock.t + 100,
    });
    assertEquals(first.outcomes, [{ key: waveKey, outcome: "deadline" }]);
    assertEquals(model.count(), callsBefore);
    const held = rec.calls.find((c) =>
      c.fn === "reserve_practice_circle_thread"
    )!.params;
    const oldToken = String(held.p_generation_token);
    assertEquals(await rowOf(), {
      status: "reserved",
      attempts: 1,
      generation_token: oldToken,
    });

    // 租約有效：直接 reserve 被拒；生成流程也不去認領。
    const intruder = await rec.client.rpc("reserve_practice_circle_thread", {
      ...held,
      p_generation_token: "intruder-token",
    });
    assertEquals(
      (intruder.data as Array<Record<string, unknown>>)[0].claimed,
      false,
    );
    rec.state.stallOn = null;
    rec.calls.length = 0;
    const second = await fillCircleThreads({
      deps: d,
      targets: [target],
      now: NOW,
      deadlineAt: FAR,
    });
    assertEquals(second.outcomes, []);
    assert(!rec.calls.some((c) => c.fn === "reserve_practice_circle_thread"));
    assertEquals(await rowOf(), {
      status: "reserved",
      attempts: 1,
      generation_token: oldToken,
    });

    // 租約過期：接手；舊 worker 晚到的 commit／release 都回 FALSE。
    await db.query(
      `UPDATE public.practice_circle_threads
          SET reserved_at = now() - interval '10 minutes'
        WHERE post_key = $1 AND wave = 0`,
      [target.postKey],
    );
    const stale: unknown[] = [];
    let staleWorkerRan = false;
    model.hooks.beforeGenerationReply = async () => {
      if (staleWorkerRan) return;
      staleWorkerRan = true;
      stale.push(
        await commitCircleThread(rec.client, {
          postKey: target.postKey,
          wave: 0,
          token: oldToken,
          comments: [{
            n: 1,
            parent_n: null,
            author_kind: "passerby",
            author_id: target.authorId === "pb_002" ? "pb_003" : "pb_002",
            body: "舊的 worker 晚到的留言",
            offset_min: 30,
          }],
          reviewStatus: "passed",
          model: "deepseek-flash",
        }),
      );
      const released = await rec.client.rpc("release_practice_circle_thread", {
        p_post_key: target.postKey,
        p_wave: 0,
        p_generation_token: oldToken,
        p_max_attempts: 3,
      });
      stale.push(released.data);
      stale.push(await rowOf());
    };
    rec.calls.length = 0;
    const third = await fillCircleThreads({
      deps: d,
      targets: [target],
      now: NOW,
      deadlineAt: FAR,
    });
    const newToken = String(
      rec.calls.find((c) => c.fn === "reserve_practice_circle_thread")!.params
        .p_generation_token,
    );
    assert(newToken !== oldToken, "接手要換新 token");
    assertEquals(stale, [
      { committed: false, error: null },
      [{ released: false }],
      { status: "reserved", attempts: 2, generation_token: newToken },
    ]);
    assertEquals(third.outcomes, [{ key: waveKey, outcome: "committed" }]);
    assertEquals(await rowOf(), {
      status: "ready",
      attempts: 2,
      generation_token: null,
    });
  } finally {
    await db.close();
  }
});

Deno.test("PGlite：同一則三次都碰到死線——前兩次不 release、等租約過期；第三次 release，DB 轉成 exhausted，之後不再認領", async () => {
  const db = await createDatabase();
  try {
    const clock = { t: NOW.getTime() };
    const model = fakeDeepSeek();
    const rec = recordingClient(db, clock);
    const d: CircleGenerationDeps = {
      ...deps(db, model, clock),
      supabase: rec.client,
      timeBudget: ZERO_BUDGET,
    };
    rec.state.stallOn = "reserve_practice_circle_post";
    let key = "";
    let keyValues: unknown[] = [];
    const where = "author_id = $1 AND post_date = $2 AND slot = $3";
    for (let attempt = 1; attempt <= 3; attempt++) {
      rec.calls.length = 0;
      const report = await fillCirclePosts({
        deps: d,
        now: NOW,
        deadlineAt: clock.t + 100,
      });
      const reserve = rec.calls.find((c) =>
        c.fn === "reserve_practice_circle_post"
      )!.params;
      key ||= postKeyOf(reserve);
      keyValues = [reserve.p_author_id, reserve.p_post_date, reserve.p_slot];
      assertEquals(postKeyOf(reserve), key, "每一輪都接手同一則");
      assertEquals(
        report.outcomes.find((o) => o.key === key)?.outcome,
        "deadline",
      );
      const released = rec.calls.filter((c) =>
        c.fn === "release_practice_circle_post"
      );
      const row = (await db.query<{ status: string; attempts: number }>(
        `SELECT status, attempts FROM public.practice_circle_posts WHERE ${where}`,
        keyValues,
      )).rows[0];
      if (attempt < 3) {
        assertEquals(released.length, 0, `第 ${attempt} 次不 release`);
        assertEquals(row, { status: "reserved", attempts: attempt });
        await db.query(
          `UPDATE public.practice_circle_posts
              SET reserved_at = now() - interval '10 minutes' WHERE ${where}`,
          keyValues,
        );
      } else {
        assertEquals(
          released.map((c) => c.params.p_generation_token),
          [reserve.p_generation_token],
        );
        assertEquals(row, { status: "exhausted", attempts: 3 });
      }
    }
    assertEquals(model.count(), 0);
    // 轉成 exhausted 之後，生成流程不再碰這一則。
    rec.state.stallOn = null;
    rec.calls.length = 0;
    await fillCirclePosts({ deps: d, now: NOW, deadlineAt: FAR });
    assert(
      !rec.calls.some((c) =>
        c.fn.startsWith("reserve_practice_circle_post") &&
        postKeyOf(c.params) === key
      ),
    );
  } finally {
    await db.close();
  }
});
