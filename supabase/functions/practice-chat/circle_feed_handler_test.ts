// 生活圈讀取 mode 的 mock 測試（零網路、零真 DB）：只顯示抽到的她、有條件領域與停用爆文
// 的過濾、游標分頁、單串、個人頁回覆分頁，以及旗標關時既有路徑不變、生成不碰使用者資料。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import type { CircleStoredComment } from "./circle_db_contract.ts";
import {
  type CircleHandlerDeps,
  type CircleHandlerSupabase,
  handlePracticeCircle,
} from "./circle_feed_handler.ts";
import type { CircleGenerationConfig } from "./circle_generate.ts";
import { run } from "./handler_test_fake.ts";
import { momentPostedAtFor } from "./moments_time.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";

type Row = Record<string, unknown>;

/** 台北 2026-12-10 23:50。 */
const NOW = new Date("2026-12-10T15:50:00Z");
const TODAY = "2026-12-10";
const BASE =
  "https://example.test/storage/v1/object/public/practice-moment-images";
const DRAWN = GIRL_PROFILES[0].profileId;
const UNDRAWN = GIRL_PROFILES[1].profileId;
const USER = "user-1";

interface FakeOptions {
  circlePosts?: Row[];
  herPosts?: Row[];
  threads?: Row[];
  drawn?: string[];
}

function circleRow(opts: {
  author: string;
  date?: string;
  slot?: number;
  hour: number;
  topic: string;
  type?: string;
  image?: string | null;
}): Row {
  const date = opts.date ?? TODAY;
  const slot = opts.slot ?? 0;
  return {
    post_key: `c:${opts.author}:${date}:${slot}`,
    author_id: opts.author,
    post_date: date,
    slot,
    posted_at: new Date(
      `${date}T${String(opts.hour).padStart(2, "0")}:00:00+08:00`,
    ).toISOString(),
    day_part: "evening",
    topic_tag: opts.topic,
    post_type_id: opts.type ?? "C001",
    format: "F02",
    tone: "humor",
    risk_tier: "open",
    story_id: null,
    event_id: null,
    body: `${opts.author} 的貼文`,
    image_id: opts.image ?? null,
  };
}

function herRow(profileId: string, date = TODAY, slot = 0): Row {
  return {
    profile_id: profileId,
    post_date: date,
    slot,
    day_part: "noon",
    theme_id: "coffee",
    body: `${profileId} 的動態`,
    image_id: null,
    image_status: null,
    image_path: null,
    created_at: `${date}T04:00:00Z`,
  };
}

function fakeSupabase(options: FakeOptions) {
  const calls: Array<{ fn: string; params: Row }> = [];
  const drawn = options.drawn ?? [DRAWN];
  const client = {
    from(table: string) {
      return {
        select(_columns: string) {
          const builder = {
            eq(_column: string, _value: unknown) {
              return builder;
            },
            then(resolve: (value: { data: Row[]; error: null }) => unknown) {
              assertEquals(table, "practice_profile_draw_events");
              return Promise.resolve({
                data: drawn.map((id) => ({
                  profile_id: id,
                  created_at: "2026-11-01T00:00:00Z",
                })),
                error: null,
              }).then(resolve);
            },
            maybeSingle() {
              return Promise.resolve({ data: null, error: null });
            },
          };
          return builder;
        },
      };
    },
    rpc(fn: string, params: Row) {
      calls.push({ fn, params });
      let data: unknown = [];
      if (fn === "list_practice_moment_posts") {
        const ids = params.p_profile_ids as string[];
        data = (options.herPosts ?? []).filter((r) =>
          ids.includes(String(r.profile_id)) &&
          String(r.post_date) >= String(params.p_since)
        );
      } else if (fn === "list_practice_circle_posts") {
        let rows = (options.circlePosts ?? []).filter((r) =>
          String(r.post_date) >= String(params.p_since) &&
          String(r.posted_at) <= String(params.p_until) &&
          (params.p_topic === null || r.topic_tag === params.p_topic) &&
          (params.p_author_id === null || r.author_id === params.p_author_id)
        );
        if (params.p_before_posted_at !== null) {
          rows = rows.filter((r) =>
            String(r.posted_at) < String(params.p_before_posted_at) ||
            (r.posted_at === params.p_before_posted_at &&
              String(r.post_key) < String(params.p_before_post_key))
          );
        }
        data = rows.sort((a, b) =>
          String(b.posted_at).localeCompare(String(a.posted_at)) ||
          String(b.post_key).localeCompare(String(a.post_key))
        ).slice(0, Number(params.p_limit));
      } else if (fn === "list_practice_circle_threads") {
        const keys = params.p_post_keys as string[];
        data = (options.threads ?? []).filter((r) =>
          keys.includes(String(r.post_key))
        );
      }
      return Promise.resolve({ data, error: null });
    },
  };
  return { client: client as unknown as CircleHandlerSupabase, calls };
}

function config(
  overrides: Partial<CircleGenerationConfig> = {},
): CircleGenerationConfig {
  return {
    enabled: false,
    enabledConditionalDomains: [],
    viralLaunchDate: null,
    disabledViralIds: [],
    costBudgetUsd: null,
    ...overrides,
  };
}

function deps(
  supabase: CircleHandlerSupabase,
  overrides: Partial<CircleHandlerDeps> = {},
): CircleHandlerDeps {
  return {
    supabase,
    moments: {
      deps: {
        apiKey: "",
        callDeepSeek: () =>
          Promise.reject(new Error("moments fill disabled in test")),
        fillDeadlineMs: 0,
        storagePublicUrlBase: BASE,
      },
      isTestAccount: false,
    },
    generation: null,
    config: config(),
    storagePublicUrlBase: BASE,
    ...overrides,
  };
}

async function call(
  mode:
    | "practice_circle_feed"
    | "practice_circle_thread"
    | "practice_circle_profile",
  body: Row,
  options: FakeOptions,
  overrides: Partial<CircleHandlerDeps> = {},
) {
  const fake = fakeSupabase(options);
  const result = await handlePracticeCircle({
    mode,
    body,
    userId: USER,
    now: NOW,
    deps: deps(fake.client, overrides),
  });
  // deno-lint-ignore no-explicit-any
  return { ...result, json: result.body as any, calls: fake.calls };
}

const BASIC: FakeOptions = {
  circlePosts: [
    circleRow({ author: "pb_001", hour: 9, topic: "D12" }),
    circleRow({ author: "pb_002", hour: 10, topic: "D13" }),
    circleRow({ author: "pb_003", hour: 11, topic: "D06" }),
    circleRow({
      author: "pb_004",
      hour: 12,
      topic: "D01",
      type: "V03",
      image: "viral_03",
    }),
    circleRow({
      author: "pb_005",
      hour: 13,
      topic: "D01",
      type: "V07",
      image: "viral_07",
    }),
    circleRow({ author: "city_taipei", hour: 14, topic: "D21" }),
  ],
  herPosts: [herRow(DRAWN), herRow(UNDRAWN)],
};

Deno.test("為你推薦：她（只有抽到的）＋路人＋城市帳號；有條件領域沒開與停用的爆文不顯示", async () => {
  const { status, json } = await call("practice_circle_feed", {}, BASIC, {
    config: config({ disabledViralIds: ["V03"] }),
  });
  assertEquals(status, 200);
  const keys = json.items.map((i: { key: string }) => i.key);
  assert(
    keys.some((k: string) => k.startsWith(`g:${DRAWN}:`)),
    "抽到的她要出現",
  );
  assert(!keys.some((k: string) => k.includes(UNDRAWN)), "沒抽到的她不能出現");
  assert(!keys.includes(`c:pb_003:${TODAY}:0`), "D06 沒開就不顯示");
  assert(!keys.includes(`c:pb_004:${TODAY}:0`), "停用的爆文不顯示");
  const viral = json.items.find((i: { key: string }) =>
    i.key === `c:pb_005:${TODAY}:0`
  );
  assertEquals(viral.imageUrl, `${BASE}/stock/v1/viral_07.webp`);
  const her = json.items.find((i: { key: string }) => i.key.startsWith("g:"));
  assertEquals([her.author.kind, her.author.canDm, her.topicTag], [
    "her",
    true,
    null,
  ]);
  const passerby = json.items.find((i: { key: string }) =>
    i.key === `c:pb_001:${TODAY}:0`
  );
  assertEquals([passerby.author.canDm, passerby.topicCode, passerby.topicTag], [
    false,
    "D12",
    "美食",
  ]);
  assertEquals([passerby.likedByMe, passerby.thread.myBranchCount], [false, 0]);
  assertEquals(json.features, { circle: true, replies: false, dmQuote: false });
  assertEquals(json.nextCursor, null);
  assert(json.trending.length > 0);
  assertEquals(json.serverNow, NOW.toISOString());
});

Deno.test("有條件領域開了才顯示；追蹤中只有她的貼文；話題篩選不含她的貼文", async () => {
  const enabled = await call("practice_circle_feed", {}, BASIC, {
    config: config({ enabledConditionalDomains: ["D06"] }),
  });
  assert(
    enabled.json.items.some((i: { key: string }) =>
      i.key === `c:pb_003:${TODAY}:0`
    ),
  );
  const following = await call(
    "practice_circle_feed",
    { tab: "following" },
    BASIC,
  );
  assert(following.json.items.length > 0);
  assert(
    following.json.items.every((i: { key: string }) =>
      i.key.startsWith(`g:${DRAWN}:`)
    ),
  );
  assert(!following.calls.some((c) => c.fn === "list_practice_circle_posts"));
  const topic = await call("practice_circle_feed", { topic: "D12" }, BASIC);
  assertEquals(topic.json.items.map((i: { key: string }) => i.key), [
    `c:pb_001:${TODAY}:0`,
  ]);
});

Deno.test("游標分頁：第二頁只有比第一頁候選更舊的，不重複", async () => {
  const many: Row[] = [];
  for (let i = 0; i < 60; i++) {
    const day = String(4 + Math.floor(i / 12)).padStart(2, "0");
    many.push(circleRow({
      author: `pb_${String(10 + (i % 60)).padStart(3, "0")}`,
      date: `2026-12-${day}`,
      slot: i % 2,
      hour: 8 + (i % 12),
      topic: ["D12", "D13", "D01", "D21"][i % 4],
    }));
  }
  const first = await call("practice_circle_feed", {}, {
    circlePosts: many,
    herPosts: [],
  });
  assert(first.json.nextCursor);
  const firstKeys = new Set(
    first.json.items.map((i: { key: string }) => i.key),
  );
  const second = await call("practice_circle_feed", {
    cursor: first.json.nextCursor,
  }, {
    circlePosts: many,
    herPosts: [],
  });
  assert(second.json.items.length > 0);
  for (const item of second.json.items) {
    assert(!firstKeys.has(item.key), item.key);
  }
  const oldestFirst = Math.min(
    ...first.json.items.map((i: { postedAt: string }) =>
      Date.parse(i.postedAt)
    ),
  );
  for (const item of second.json.items) {
    assert(Date.parse(item.postedAt) <= oldestFirst);
  }
});

function threadRow(
  postKey: string,
  wave: number,
  comments: CircleStoredComment[],
  heat = 1,
): Row {
  return {
    post_key: postKey,
    wave,
    heat,
    comments,
    updated_at: "2026-12-10T05:00:00Z",
  };
}

const POST_KEY = `c:pb_001:${TODAY}:0`;
const COMMENTS: CircleStoredComment[] = [
  {
    n: 1,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_002",
    body: "一",
    offset_min: 10,
  },
  {
    n: 2,
    parent_n: 1,
    author_kind: "passerby",
    author_id: "pb_003",
    body: "二",
    offset_min: 20,
  },
  {
    n: 3,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_004",
    body: "還沒到時間",
    offset_min: 5000,
  },
];

Deno.test("單串：只回到時間的留言；鍵格式錯 400、找不到 404、沒抽到的她 404", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
  };
  const ok = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
  );
  assertEquals(ok.status, 200);
  assertEquals(ok.json.comments.map((c: { n: number }) => c.n), [1, 2]);
  assertEquals(ok.json.post.counts.replies, 2);
  assertEquals(ok.json.post.thread.status, "ready");
  assertEquals(
    (await call("practice_circle_thread", { postKey: "nope" }, options)).status,
    400,
  );
  assertEquals(
    (await call(
      "practice_circle_thread",
      { postKey: `c:pb_099:${TODAY}:1` },
      options,
    )).status,
    404,
  );
  assertEquals(
    (await call("practice_circle_thread", {
      postKey: `g:${UNDRAWN}:${TODAY}:0`,
    }, options)).status,
    404,
  );
  const her = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:${TODAY}:0`,
  }, options);
  assertEquals(her.status, 200);
  assertEquals(her.json.post.author.kind, "her");
});

Deno.test("個人頁：路人的貼文分頁與回覆分頁（只含他的留言，不含沒抽到的她的串）", async () => {
  const herKey = `g:${DRAWN}:${TODAY}:0`;
  const undrawnKey = `g:${UNDRAWN}:${TODAY}:0`;
  const options: FakeOptions = {
    ...BASIC,
    threads: [
      threadRow(POST_KEY, 0, COMMENTS),
      threadRow(herKey, 0, [
        {
          n: 1,
          parent_n: null,
          author_kind: "passerby",
          author_id: "pb_003",
          body: "她的串",
          offset_min: 15,
        },
      ]),
      threadRow(undrawnKey, 0, [
        {
          n: 1,
          parent_n: null,
          author_kind: "passerby",
          author_id: "pb_003",
          body: "沒抽到的她的串",
          offset_min: 15,
        },
      ]),
    ],
  };
  const posts = await call(
    "practice_circle_profile",
    { authorId: "pb_001" },
    options,
  );
  assertEquals(posts.status, 200);
  assertEquals(posts.json.profile.author.displayName.length > 0, true);
  assert(posts.json.profile.followers > 0);
  assertEquals(posts.json.items.map((i: { key: string }) => i.key), [POST_KEY]);
  const replies = await call("practice_circle_profile", {
    authorId: "pb_003",
    tab: "replies",
  }, options);
  assertEquals(replies.status, 200);
  const bodies = replies.json.items.map((i: { comment: { body: string } }) =>
    i.comment.body
  ).sort();
  assertEquals(bodies, ["二", "她的串"]);
  assert(
    replies.json.items.every((i: { post: { key: string } }) =>
      i.post.key !== undrawnKey
    ),
  );
});

Deno.test("個人頁：沒抽到的她、不認得的帳號 404；抽到的她回她自己的貼文", async () => {
  assertEquals(
    (await call("practice_circle_profile", { authorId: UNDRAWN }, BASIC))
      .status,
    404,
  );
  assertEquals(
    (await call("practice_circle_profile", { authorId: "pb_999" }, BASIC))
      .status,
    404,
  );
  const her = await call("practice_circle_profile", { authorId: DRAWN }, BASIC);
  assertEquals(her.status, 200);
  assertEquals(her.json.profile.author.canDm, true);
  assert(
    her.json.items.every((i: { key: string }) =>
      i.key.startsWith(`g:${DRAWN}:`)
    ),
  );
});

Deno.test("全域生成的旗標關：只讀不補，不碰任何生成用的 RPC", async () => {
  const { calls } = await call("practice_circle_feed", {}, BASIC);
  for (
    const fn of [
      "list_practice_circle_post_states",
      "reserve_practice_circle_post",
      "reserve_practice_circle_thread",
      "claim_practice_circle_review",
    ]
  ) {
    assert(!calls.some((c) => c.fn === fn), fn);
  }
});

Deno.test("handler：MOMENT_CIRCLE_ENABLED 不是 true 時，生活圈的 mode 走既有路徑（跟不認得的 mode 一樣）", async () => {
  for (const flag of [undefined, "", "1", "TRUE"]) {
    const circle = await run(
      { env: { MOMENT_CIRCLE_ENABLED: flag } },
      { mode: "practice_circle_feed" },
    );
    const unknown = await run({ env: { MOMENT_CIRCLE_ENABLED: flag } }, {
      mode: "practice_unknown_mode",
    });
    assertEquals(circle.response.status, unknown.response.status, String(flag));
    assertEquals(circle.json, unknown.json, String(flag));
    assert(
      !circle.state.rpcCalls.some((c) =>
        c.fn.startsWith("list_practice_circle")
      ),
    );
  }
  const on = await run(
    { env: { MOMENT_CIRCLE_ENABLED: "true" }, drawEvents: [] },
    { mode: "practice_circle_feed" },
  );
  assertEquals(on.response.status, 200);
  assertEquals(on.json.features.circle, true);
});

Deno.test("隱私原始碼守門：生成用的檔案不碰任何使用者資料", async () => {
  for (
    const file of [
      "circle_generate.ts",
      "circle_prompt.ts",
      "circle_review.ts",
      "circle_thread_plan.ts",
      "circle_draft.ts",
    ]
  ) {
    const source = await Deno.readTextFile(
      new URL(`./${file}`, import.meta.url),
    );
    for (
      const pattern of [
        /userId/,
        /user_id/,
        /\buser\./,
        /practice_relationship_threads/,
        /messages_/,
      ]
    ) {
      assert(!pattern.test(source), `${file} 出現 ${pattern}`);
    }
  }
  const handler = await Deno.readTextFile(
    new URL("./circle_feed_handler.ts", import.meta.url),
  );
  for (
    const call of handler.matchAll(
      /fill(?:CirclePosts|CircleThreads)\(\{[\s\S]*?\}\)/g,
    )
  ) {
    assert(!/userId/.test(call[0]), "生成呼叫不能帶 userId");
  }
});

// 讓 momentPostedAtFor 的匯入有用處：她的貼文時間跟 moments 一致。
Deno.test("她的貼文時刻跟 practice_moments 算法一致", async () => {
  const { json } = await call(
    "practice_circle_feed",
    { tab: "following" },
    BASIC,
  );
  const item = json.items[0];
  const expected = momentPostedAtFor({
    profileId: DRAWN,
    isoDate: TODAY,
    slot: 0,
    dayPart: "noon",
  });
  assertEquals(item.postedAt, expected.toISOString());
});
