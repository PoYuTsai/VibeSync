// 生活圈 M1 RPC 包裝的自測：函式名、參數名、讀的回傳欄位都要跟 migration 原文一致
// （名字一漂移，PostgREST 就找不到函式），以及回傳的整理與翻頁。零網路、零真 DB。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { CIRCLE_LIST_POSTS_MAX_LIMIT } from "./circle_db_contract.ts";
import type { CirclePlannedPost } from "./circle_schedule.ts";
import {
  type CircleRpcResult,
  type CircleSupabaseClient,
  claimCircleReview,
  commitCirclePost,
  commitCircleThread,
  listCirclePostStates,
  listCircleThreads,
  listCircleThreadStates,
  listRecentCirclePosts,
  publishCircleViralPost,
  releaseCirclePost,
  releaseCircleThread,
  reserveCirclePost,
  reserveCircleThread,
} from "./circle_store.ts";

const migration = await Deno.readTextFile(
  new URL(
    "../../migrations/20261130140000_practice_circle_global.sql",
    import.meta.url,
  ),
);

interface SqlFunction {
  params: Map<string, boolean>; // 名字 → 有沒有 DEFAULT
  returns: string[];
}

function sqlFunctions(): Map<string, SqlFunction> {
  const result = new Map<string, SqlFunction>();
  const pattern =
    /CREATE OR REPLACE FUNCTION public\.(\w+)\(([\s\S]*?)\)\s*RETURNS\s+(TABLE\s*\(([\s\S]*?)\)|\w+)/g;
  for (const match of migration.matchAll(pattern)) {
    const params = new Map<string, boolean>();
    for (const line of match[2].split(",")) {
      const name = line.trim().split(/\s+/)[0];
      if (name) params.set(name, /DEFAULT/i.test(line));
    }
    const returns = match[4]
      ? match[4].split(",").map((col) => col.trim().split(/\s+/)[0])
      : [];
    result.set(match[1], { params, returns });
  }
  return result;
}

const SQL = sqlFunctions();

class Recorder implements CircleSupabaseClient {
  calls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  constructor(private reply: (fn: string) => CircleRpcResult) {}
  rpc(fn: string, params: Record<string, unknown>) {
    this.calls.push({ fn, params });
    return Promise.resolve(this.reply(fn));
  }
}

const POST: CirclePlannedPost = {
  kind: "passerby",
  authorId: "pb_001",
  postDate: "2026-12-10",
  slot: 0,
  dayPart: "evening",
  topicTag: "D13",
  postTypeId: "C130",
  format: "F01",
  tone: "humor",
  riskTier: "open",
  storyId: null,
  storyEpisode: null,
  eventId: null,
  viralId: null,
};

/** 各包裝實際讀的回傳欄位。 */
const READS: Record<string, string[]> = {
  list_practice_circle_post_states: [
    "author_id",
    "post_date",
    "slot",
    "status",
    "claimable",
  ],
  list_practice_circle_posts: [
    "author_id",
    "post_type_id",
    "post_date",
    "posted_at",
    "post_key",
  ],
  reserve_practice_circle_post: [
    "claimed",
    "token",
    "attempt_count",
    "cap_reached",
  ],
  commit_practice_circle_post: ["committed"],
  release_practice_circle_post: [],
  publish_practice_circle_viral_post: ["published", "reason"],
  claim_practice_circle_review: ["claimed"],
  list_practice_circle_thread_states: [
    "post_key",
    "wave",
    "status",
    "claimable",
  ],
  list_practice_circle_threads: ["post_key", "wave", "heat", "comments"],
  reserve_practice_circle_thread: [
    "claimed",
    "token",
    "attempt_count",
    "cap_reached",
  ],
  commit_practice_circle_thread: ["committed"],
  release_practice_circle_thread: [],
};

Deno.test("每支包裝呼叫的函式名、參數名、讀的回傳欄位都在 M1 migration 裡", async () => {
  const recorder = new Recorder(() => ({ data: [], error: null }));
  await listCirclePostStates(recorder, "2026-12-09", "2026-12-10");
  await listRecentCirclePosts(recorder, {
    since: "2026-12-02",
    until: new Date(),
  });
  await reserveCirclePost(recorder, POST, new Date(), "t");
  await commitCirclePost(recorder, POST, {
    token: "t",
    body: "x",
    reviewStatus: null,
    model: "m",
  });
  await releaseCirclePost(recorder, POST, "t");
  await publishCircleViralPost(recorder, POST, {
    postedAt: new Date(),
    body: "x",
    imageId: "viral_01",
  });
  await claimCircleReview(recorder);
  await listCircleThreadStates(recorder, ["k"]);
  await listCircleThreads(recorder, ["k"]);
  await reserveCircleThread(recorder, {
    postKey: "k",
    wave: 0,
    heat: 1,
    token: "t",
  });
  await commitCircleThread(recorder, {
    postKey: "k",
    wave: 0,
    token: "t",
    comments: [],
    reviewStatus: null,
    model: "m",
  });
  await releaseCircleThread(recorder, { postKey: "k", wave: 0, token: "t" });

  assertEquals(
    new Set(recorder.calls.map((c) => c.fn)),
    new Set(Object.keys(READS)),
  );
  for (const { fn, params } of recorder.calls) {
    const sql = SQL.get(fn);
    assert(sql, `migration 沒有 ${fn}`);
    for (const name of Object.keys(params)) {
      assert(sql.params.has(name), `${fn} 沒有參數 ${name}`);
    }
    for (const [name, hasDefault] of sql.params) {
      assert(hasDefault || name in params, `${fn} 少傳必要參數 ${name}`);
    }
    for (const column of READS[fn]) {
      assert(sql.returns.includes(column), `${fn} 沒有回傳欄位 ${column}`);
    }
  }
});

Deno.test("認領：claimed 拿回 DB 的 token 與第幾次嘗試；沒認領分得出帳本滿了；錯誤與例外都回傳不丟", async () => {
  const reply = (data: unknown): CircleRpcResult => ({ data, error: null });
  assertEquals(
    await reserveCirclePost(
      new Recorder(() =>
        reply([{ claimed: true, token: "db-token", attempt_count: 3 }])
      ),
      POST,
      new Date(),
      "t",
    ),
    { kind: "claimed", token: "db-token", attemptCount: 3 },
  );
  // 沒帶 attempt_count（M1 一定會帶）當成第一次：死線時不 release，留給租約逾時。
  assertEquals(
    await reserveCirclePost(
      new Recorder(() => reply([{ claimed: true, token: "db-token" }])),
      POST,
      new Date(),
      "t",
    ),
    { kind: "claimed", token: "db-token", attemptCount: 1 },
  );
  assertEquals(
    await reserveCirclePost(
      new Recorder(() => reply([{ claimed: false, cap_reached: true }])),
      POST,
      new Date(),
      "t",
    ),
    { kind: "unclaimed", capReached: true },
  );
  assertEquals(
    await reserveCirclePost(
      new Recorder(() => ({ data: null, error: { message: "bad heat" } })),
      POST,
      new Date(),
      "t",
    ),
    { kind: "error", message: "bad heat" },
  );
  const throwing: CircleSupabaseClient = {
    rpc: () => {
      throw new Error("network down");
    },
  };
  assertEquals(
    await reserveCircleThread(throwing, {
      postKey: "k",
      wave: 0,
      heat: 0,
      token: "t",
    }),
    {
      kind: "error",
      message: "network down",
    },
  );
  assertEquals(
    await claimCircleReview(new Recorder(() => reply([{ claimed: false }]))),
    {
      kind: "cap_reached",
    },
  );
});

Deno.test("路人貼文的 commit 一律不帶圖（S3 之前只發文字）", async () => {
  const recorder = new Recorder(() => ({
    data: [{ committed: true }],
    error: null,
  }));
  await commitCirclePost(recorder, POST, {
    token: "t",
    body: "x",
    reviewStatus: "passed",
    model: "m",
  });
  assertEquals(recorder.calls[0].params.p_image_id, null);
  assertEquals(recorder.calls[0].params.p_review_status, "passed");
});

Deno.test("已發貼文：一頁 100 則用 keyset 游標翻頁；任何一頁讀不到或翻太多頁就回 null", async () => {
  const rows = (page: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      post_key: `c:pb_${String(i).padStart(3, "0")}:2026-12-0${page + 1}:0`,
      author_id: "pb_001",
      post_type_id: `T${page}`,
      post_date: `2026-12-0${page + 1}`,
      posted_at: `2026-12-0${page + 1}T0${page}:00:00Z`,
    }));
  const pages = [
    rows(0, CIRCLE_LIST_POSTS_MAX_LIMIT),
    rows(1, CIRCLE_LIST_POSTS_MAX_LIMIT),
    rows(2, 37),
  ];
  let index = 0;
  const recorder = new Recorder(() => ({ data: pages[index++], error: null }));
  const posts = await listRecentCirclePosts(recorder, {
    since: "2026-12-01",
    until: new Date(),
  });
  assertEquals(posts?.length, 237);
  assertEquals(recorder.calls.length, 3);
  assertEquals(recorder.calls[0].params.p_before_posted_at, null);
  assertEquals(
    recorder.calls[1].params.p_before_post_key,
    pages[0][99].post_key,
  );
  assertEquals(
    recorder.calls[2].params.p_before_posted_at,
    pages[1][99].posted_at,
  );

  let calls = 0;
  const failing = new Recorder(() =>
    calls++ === 0
      ? { data: pages[0], error: null }
      : { data: null, error: { message: "boom" } }
  );
  assertEquals(
    await listRecentCirclePosts(failing, {
      since: "2026-12-01",
      until: new Date(),
    }),
    null,
  );
  const endless = new Recorder(() => ({ data: pages[0], error: null }));
  assertEquals(
    await listRecentCirclePosts(endless, {
      since: "2026-12-01",
      until: new Date(),
      maxPages: 3,
    }),
    null,
  );
});

Deno.test("留言串：各波依貼文分組、波次由小到大；超過 100 個鍵直接回 null", async () => {
  const recorder = new Recorder(() => ({
    data: [
      { post_key: "a", wave: 1, heat: 2, comments: [{ n: 3 }] },
      { post_key: "a", wave: 0, heat: 2, comments: [{ n: 1 }] },
      { post_key: "b", wave: 0, heat: 0, comments: [] },
      { post_key: "c", wave: "0", heat: 0, comments: [] },
    ],
    error: null,
  }));
  const threads = await listCircleThreads(recorder, ["a", "b", "c"]);
  assertEquals(threads?.get("a")?.map((w) => w.wave), [0, 1]);
  assertEquals(threads?.get("b")?.length, 1);
  assertEquals(threads?.has("c"), false);
  const many = Array.from({ length: 101 }, (_, i) => `k${i}`);
  assertEquals(await listCircleThreads(recorder, many), null);
  assertEquals(await listCircleThreadStates(recorder, many), null);
});
