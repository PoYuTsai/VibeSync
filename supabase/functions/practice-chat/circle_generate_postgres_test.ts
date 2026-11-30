// 生活圈全域生成 × 真 Postgres（PGlite）整合測試：套上 M1，讓 `fillCirclePosts`、
// `fillCircleThreads` 實際呼叫 RPC，確認 DB 收得下生成流程寫的東西（參數、發文時刻、
// 留言 JSON、跨波編號、審稿狀態、只發文字）。模型用假的，不連網。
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
  type CircleGenerationDeps,
  type CircleThreadTarget,
  fillCirclePosts,
  fillCircleThreads,
} from "./circle_generate.ts";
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
  const call = (args: DeepSeekArgs): Promise<DeepSeekResult> => {
    calls++;
    const system = args.messages[0].content;
    const user = args.messages[1].content;
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則路人")) {
      const [, min, max] = /長度：(\d+)–(\d+) 字/.exec(user)!.map(Number);
      const text = [...SAMPLE].slice(0, Math.min(max, min + 6)).join("");
      return Promise.resolve({
        text: JSON.stringify({ text: `  ${text}  ` }),
        usage: USAGE,
      });
    }
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則貼文底下")) {
      const skeleton = user.slice(user.indexOf("【留言骨架】"));
      const comments = [...skeleton.matchAll(/^(c\d+)｜/gm)].map((m) => ({
        ref: m[1],
        text: "這個我懂，之前也遇過一樣的事",
      }));
      return Promise.resolve({
        text: JSON.stringify({ comments }),
        usage: USAGE,
      });
    }
    return Promise.resolve({
      text: '{"ok": true, "violations": []}',
      usage: USAGE,
    });
  };
  return { call, count: () => calls };
}

/** 台北 2026-12-10 23:50。 */
const NOW = new Date("2026-12-10T15:50:00Z");
const TODAY = "2026-12-10";

function deps(
  db: PGlite,
  model: ReturnType<typeof fakeDeepSeek>,
): CircleGenerationDeps {
  return {
    supabase: pgliteClient(db),
    callDeepSeek: model.call,
    apiKey: "test-key",
    config: {
      enabled: true,
      enabledConditionalDomains: ["D02", "D05", "D06", "D08", "D18", "D22"],
      viralLaunchDate: "2026-12-09",
      disabledViralIds: [],
      costBudgetUsd: 3,
    },
  };
}

Deno.test("PGlite：貼文、爆文、留言串都寫得進真的 M1；第二波接得上；花費記進帳本", async () => {
  const db = await createDatabase();
  try {
    const model = fakeDeepSeek();
    const d = deps(db, model);

    const posts = await fillCirclePosts({
      deps: d,
      now: NOW,
      deadlineAt: Date.now() + 60_000,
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
      deadlineAt: Date.now() + 60_000,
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
      deadlineAt: Date.now() + 60_000,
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
      deadlineAt: Date.now() + 60_000,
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
      deadlineAt: Date.now() + 60_000,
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

    const cost = await db.query<{ spent: string }>(
      `SELECT coalesce(sum(spent_usd), 0)::text AS spent FROM public.practice_circle_daily_cost`,
    );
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
      deadlineAt: Date.now() + 60_000,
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
