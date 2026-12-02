// 生活圈讀取 mode 的 mock 測試（零網路、零真 DB）：只顯示抽到的她、有條件領域與停用爆文
// 的過濾、游標分頁、單串、個人頁回覆分頁，以及旗標關時既有路徑不變、生成不碰使用者資料。
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { addDaysToIsoDate } from "./circle_calendar.ts";
import type { CircleStoredComment } from "./circle_db_contract.ts";
import {
  type CircleHandlerDeps,
  type CircleHandlerSupabase,
  handlePracticeCircle,
} from "./circle_feed_handler.ts";
import type {
  CircleGenerationConfig,
  CircleGenerationDeps,
} from "./circle_generate.ts";
import { circleDomain } from "./circle_content_types.ts";
import { CIRCLE_PASSERSBY } from "./circle_roster.ts";
import {
  circleThreadHeat,
  circleThreadWaveSize,
} from "./circle_thread_plan.ts";
import { circleViralPost } from "./circle_viral_posts.ts";
import type { DeepSeekArgs, DeepSeekResult } from "./deepseek.ts";
import { makeFake, makeRequest, run } from "./handler_test_fake.ts";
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
const OTHER_USER = "user-2";

interface FakeOptions {
  circlePosts?: Row[];
  herPosts?: Row[];
  threads?: Row[];
  /** `list_practice_circle_thread_states` 回的列（判斷串是不是已經放棄）。 */
  threadStates?: Row[];
  drawn?: string[];
  /** 模擬 M1 的生成用 RPC：認領、commit、審稿帳本都成功。 */
  generation?: boolean;
  /** M2：USER 按過讚的鍵（list_practice_circle_likes 從這裡挑；別的使用者一個都沒有）。 */
  likedKeys?: string[];
  /** M2：list_practice_circle_likes 回錯誤。 */
  likesReadError?: boolean;
  /** M2：list_practice_circle_likes 卡住（見 LikesStall）。 */
  likesReadStall?: LikesStall;
  /** M2：set_practice_circle_like 回的列（預設照 p_liked 回 changed=true）。 */
  setLikeRow?: Row;
  setLikeError?: boolean;
  /** M2：list_practice_circle_branch 回的列。 */
  branchRows?: Row[];
  /** increment_model_usage 回的錯誤訊息（例如 MODEL_RATE_LIMITED_MINUTE）。 */
  rateLimitError?: string;
  /** 讀取失敗：list_practice_circle_posts、list_practice_circle_threads、list_practice_circle_branch。 */
  circlePostsError?: boolean;
  threadsError?: boolean;
  branchError?: boolean;
}

/**
 * 讀讚卡住：等 `release` 才回。`honorsAbort` 時查詢支援 `.abortSignal()`（同 supabase-js），
 * 取消就立刻回錯誤並記下 `aborted`；不支援時取消沒有用，只能靠呼叫端不等它。
 */
interface LikesStall {
  release: Promise<void>;
  honorsAbort: boolean;
  aborted: boolean;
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

function herRow(
  profileId: string,
  date = TODAY,
  slot = 0,
  dayPart = "noon",
): Row {
  return {
    profile_id: profileId,
    post_date: date,
    slot,
    day_part: dayPart,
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
  // 另一位使用者抽到全部角色：只讀登入者自己抽到的這個條件，拿掉就會被測試抓到。
  const drawRows: Row[] = [
    ...drawn.map((id) => ({ user_id: USER, profile_id: id })),
    ...GIRL_PROFILES.map((g) => ({
      user_id: OTHER_USER,
      profile_id: g.profileId,
    })),
  ].map((row) => ({ ...row, created_at: "2026-11-01T00:00:00Z" }));
  const client = {
    from(table: string) {
      return {
        select(_columns: string) {
          const filters: Array<[string, unknown]> = [];
          const builder = {
            eq(column: string, value: unknown) {
              filters.push([column, value]);
              return builder;
            },
            then(resolve: (value: { data: Row[]; error: null }) => unknown) {
              assertEquals(table, "practice_profile_draw_events");
              return Promise.resolve({
                data: drawRows.filter((row) =>
                  filters.every(([column, value]) => row[column] === value)
                ),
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
        if (options.circlePostsError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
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
        if (options.threadsError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        const keys = params.p_post_keys as string[];
        data = (options.threads ?? []).filter((r) =>
          keys.includes(String(r.post_key))
        );
      } else if (fn === "list_practice_circle_thread_states") {
        const keys = params.p_post_keys as string[];
        data = (options.threadStates ?? []).filter((r) =>
          keys.includes(String(r.post_key))
        );
      } else if (fn === "list_practice_circle_likes") {
        if (options.likesReadError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        const keys = params.p_target_keys as string[];
        data = params.p_user_id === USER
          ? (options.likedKeys ?? []).filter((k) => keys.includes(k)).map((
            k,
          ) => ({ target_key: k, target_kind: "post" }))
          : [];
        const stall = options.likesReadStall;
        if (stall) {
          type Reply = { data: unknown; error: { message: string } | null };
          let settle!: (value: Reply) => void;
          const pending = new Promise<Reply>((resolve) => {
            settle = resolve;
          });
          const result: Reply = { data, error: null };
          stall.release.then(() => settle(result));
          const query = {
            then: pending.then.bind(pending),
            abortSignal(signal: AbortSignal) {
              if (stall.honorsAbort) {
                signal.addEventListener("abort", () => {
                  stall.aborted = true;
                  settle({ data: null, error: { message: "AbortError" } });
                });
              }
              return query;
            },
          };
          return query;
        }
      } else if (fn === "set_practice_circle_like") {
        if (options.setLikeError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        data = [
          options.setLikeRow ??
            { liked: params.p_liked, changed: true, outcome: null },
        ];
      } else if (fn === "list_practice_circle_branch") {
        if (options.branchError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        const keys = params.p_post_keys as string[];
        data = (options.branchRows ?? []).filter((r) =>
          params.p_user_id === USER && keys.includes(String(r.post_key))
        );
      } else if (fn === "increment_model_usage") {
        if (options.rateLimitError) {
          return Promise.resolve({
            data: null,
            error: { message: options.rateLimitError },
          });
        }
        data = null;
      } else if (options.generation) {
        if (fn.startsWith("reserve_practice_circle_")) {
          data = [{
            claimed: true,
            token: params.p_generation_token,
            attempt_count: 1,
            cap_reached: false,
          }];
        } else if (fn.startsWith("commit_practice_circle_")) {
          data = [{ committed: true }];
        } else if (fn.startsWith("release_practice_circle_")) {
          data = [{ released: true }];
        } else if (fn === "claim_practice_circle_review") {
          data = [{ claimed: true, claimed_count: 1 }];
        } else if (fn === "publish_practice_circle_viral_post") {
          data = [{ published: true, reason: null }];
        } else if (fn === "add_practice_circle_cost") {
          data = 0.001;
        }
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

type CircleTestMode =
  | "practice_circle_feed"
  | "practice_circle_thread"
  | "practice_circle_profile"
  | "practice_circle_like";

async function call(
  mode: CircleTestMode,
  body: Row,
  options: FakeOptions,
  overrides:
    | Partial<CircleHandlerDeps>
    | ((supabase: CircleHandlerSupabase) => Partial<CircleHandlerDeps>) = {},
) {
  const fake = fakeSupabase(options);
  const result = await handlePracticeCircle({
    mode,
    body,
    userId: USER,
    now: NOW,
    deps: deps(
      fake.client,
      typeof overrides === "function" ? overrides(fake.client) : overrides,
    ),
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

Deno.test("話題名：娛樂圈只顯示「娛樂圈」，括號裡的說明留給 prompt（Bruce 選定，PR-5 預審 P3）", async () => {
  const res = await call(
    "practice_circle_feed",
    {},
    {
      ...BASIC,
      circlePosts: [
        circleRow({ author: "pb_006", hour: 9, topic: "D08" }),
        ...(BASIC.circlePosts ?? []),
      ],
    },
    { config: config({ enabledConditionalDomains: ["D08"] }) },
  );
  assertEquals(res.status, 200);
  const item = res.json.items.find((i: { key: string }) =>
    i.key === `c:pb_006:${TODAY}:0`
  );
  assertEquals([item.topicCode, item.topicTag], ["D08", "娛樂圈"]);
  const trend = res.json.trending.find((t: { topic: string }) =>
    t.topic === "D08"
  );
  assertEquals(trend?.label, "娛樂圈");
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

Deno.test("handler：MOMENT_CIRCLE_ENABLED 不是 true 時，生活圈的四個 mode 都走既有路徑（跟不認得的 mode 一樣）", async () => {
  const bodies: Row[] = [
    { mode: "practice_circle_feed" },
    { mode: "practice_circle_thread", postKey: `c:pb_001:${TODAY}:0` },
    { mode: "practice_circle_profile", authorId: "pb_001" },
    {
      mode: "practice_circle_like",
      targetKey: `c:pb_001:${TODAY}:0`,
      targetKind: "post",
      liked: true,
    },
  ];
  for (const flag of [undefined, "", "1", "TRUE"]) {
    const unknown = await run({ env: { MOMENT_CIRCLE_ENABLED: flag } }, {
      mode: "practice_unknown_mode",
    });
    for (const body of bodies) {
      const circle = await run(
        { env: { MOMENT_CIRCLE_ENABLED: flag } },
        body,
      );
      const label = `${String(flag)} ${body.mode}`;
      assertEquals(circle.response.status, unknown.response.status, label);
      assertEquals(circle.json, unknown.json, label);
      assert(
        !circle.state.rpcCalls.some((c) => c.fn.includes("practice_circle")),
        label,
      );
    }
  }
  const on = await run(
    { env: { MOMENT_CIRCLE_ENABLED: "true" }, drawEvents: [] },
    { mode: "practice_circle_feed" },
  );
  assertEquals(on.response.status, 200);
  assertEquals(on.json.features.circle, true);
});

Deno.test('handler：MOMENT_CIRCLE_GEN_ENABLED 只有 "true" 才接上全域生成；其他值只讀不補', async () => {
  for (const flag of [undefined, "", "1", "TRUE", "true"]) {
    const res = await run(
      {
        env: {
          MOMENT_CIRCLE_ENABLED: "true",
          MOMENT_CIRCLE_GEN_ENABLED: flag,
        },
        drawEvents: [],
      },
      { mode: "practice_circle_feed" },
    );
    assertEquals(res.response.status, 200, String(flag));
    const generated = res.state.rpcCalls.some((c) =>
      c.fn === "list_practice_circle_post_states"
    );
    assertEquals(generated, flag === "true", String(flag));
  }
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
        // M2 的使用者資料（按讚、分支）與它的模組（PR-7）：生成永遠讀不到。
        /circle_user_store/,
        /circle_user_db_contract/,
        /practice_circle_likes/,
        /practice_circle_replies/,
        /practice_circle_branch/,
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

// ── 翻頁不跳漏、不重複（預審 P1-1，修訂十六）────────────────────────────────

const OPEN_TOPICS = ["D12", "D13", "D01", "D21"];
const DRAWN_THREE = GIRL_PROFILES.slice(0, 3).map((g) => g.profileId);

/** 7 天、每天 11 則生活圈貼文（作者都在名冊）；超過一次撈的 40 則上限。 */
function weekOfCirclePosts(): Row[] {
  const rows: Row[] = [];
  const authors = CIRCLE_PASSERSBY.slice(0, 40).map((p) => p.id);
  for (let d = 0; d < 7; d++) {
    for (let i = 0; i < 11; i++) {
      rows.push(circleRow({
        author: authors[(d * 11 + i) % authors.length],
        date: addDaysToIsoDate(TODAY, -d),
        slot: i % 2,
        hour: 8 + i,
        topic: OPEN_TOPICS[i % OPEN_TOPICS.length],
      }));
    }
  }
  return rows;
}

/** 抽到的三位、7 天、每天兩則；另外一位沒抽到的也有貼文。 */
function weekOfHerPosts(): Row[] {
  const rows: Row[] = [];
  for (const id of [...DRAWN_THREE, GIRL_PROFILES[3].profileId]) {
    for (let d = 0; d < 7; d++) {
      for (const slot of [0, 1]) {
        rows.push(herRow(id, addDaysToIsoDate(TODAY, -d), slot));
      }
    }
  }
  return rows;
}

async function walkFeed(
  tab: "for_you" | "following",
  options: FakeOptions,
): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 30; page++) {
    const res = await call(
      "practice_circle_feed",
      cursor ? { tab, cursor } : { tab },
      options,
    );
    assertEquals(res.status, 200);
    keys.push(...res.json.items.map((i: { key: string }) => i.key));
    cursor = res.json.nextCursor;
    if (!cursor) return keys;
  }
  throw new Error("翻了 30 頁還沒到底");
}

Deno.test("為你推薦一路翻到底：生活圈貼文與抽到的她的貼文，每則剛好出現一次（撈到 40 則上限也不跳漏）", async () => {
  const options: FakeOptions = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  const keys = await walkFeed("for_you", options);
  const expected = new Set([
    ...options.circlePosts!.map((r) => String(r.post_key)),
    ...options.herPosts!.filter((r) =>
      DRAWN_THREE.includes(String(r.profile_id))
    ).map((r) => `g:${r.profile_id}:${r.post_date}:${r.slot}`),
  ]);
  assertEquals(keys.length, new Set(keys).size, "不能重複");
  assertEquals(new Set(keys), expected);
  assertEquals(expected.size, 77 + 42);
});

Deno.test("追蹤中一路翻到底：抽到的她的貼文每則剛好出現一次，依時間新到舊", async () => {
  const options: FakeOptions = {
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  const keys = await walkFeed("following", options);
  assertEquals(keys.length, 42);
  assertEquals(new Set(keys).size, 42);
  assert(keys.every((k) => DRAWN_THREE.some((id) => k.startsWith(`g:${id}:`))));
});

Deno.test("翻頁只讀她的貼文（不再跑 practice_moments 的補位）；話題篩選完全不讀她的貼文", async () => {
  const options: FakeOptions = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  const since = addDaysToIsoDate(TODAY, -6);
  const momentReads = (calls: Array<{ fn: string; params: Row }>) =>
    calls.filter((c) => c.fn === "list_practice_moment_posts").map((c) =>
      String(c.params.p_since)
    );
  // 第一頁走 practice_moments（它讀 14 天）；翻頁只讀 7 天，不再補位。
  const first = await call("practice_circle_feed", {}, options);
  const firstReads = momentReads(first.calls);
  assertEquals(firstReads.length, 1);
  assert(firstReads[0] < since, "第一頁要走 practice_moments");
  const second = await call("practice_circle_feed", {
    cursor: first.json.nextCursor,
  }, options);
  assertEquals(momentReads(second.calls), [since]);
  assert(
    !second.calls.some((c) =>
      c.fn === "list_practice_moment_slot_states" ||
      c.fn.startsWith("reserve_practice_moment")
    ),
  );
  const topic = await call("practice_circle_feed", { topic: "D12" }, options);
  assert(!topic.calls.some((c) => c.fn.includes("_moment_")));
  assert(
    topic.json.items.every((i: { topicCode: string }) => i.topicCode === "D12"),
  );
});

Deno.test("7 天範圍看台北日：最早那天清晨的她的貼文看得到，第 8 天前的看不到；生活圈貼文也從第 7 天前讀起", async () => {
  const since = addDaysToIsoDate(TODAY, -6);
  const dawn = herRow(DRAWN, since, 0, "dawn");
  // 清晨 5–7 點發的，UTC 還是前一天：用 posted_at 的 UTC 日期比會被誤刪。
  assert(
    momentPostedAtFor({
      profileId: DRAWN,
      isoDate: since,
      slot: 0,
      dayPart: "dawn",
    }).toISOString().slice(0, 10) < since,
  );
  const old = herRow(DRAWN, addDaysToIsoDate(TODAY, -7), 1);
  const res = await call("practice_circle_feed", { tab: "following" }, {
    herPosts: [dawn, old],
  });
  assertEquals(res.json.items.map((i: { key: string }) => i.key), [
    `g:${DRAWN}:${since}:0`,
  ]);
  const forYou = await call("practice_circle_feed", {}, BASIC);
  const read = forYou.calls.find((c) => c.fn === "list_practice_circle_posts")!;
  assertEquals(read.params.p_since, since);
});

Deno.test("讀不到生活圈貼文：回錯誤，不回只有她的貼文的殘缺一頁（Bruce 選定，PR-5 預審 P2）", async () => {
  const fake = fakeSupabase(BASIC);
  const rpc = fake.client.rpc.bind(fake.client);
  (fake.client as unknown as { rpc: unknown }).rpc = (
    fn: string,
    params: Row,
  ) =>
    fn === "list_practice_circle_posts"
      ? Promise.resolve({ data: null, error: { message: "boom" } })
      : rpc(fn, params);
  const result = await handlePracticeCircle({
    mode: "practice_circle_feed",
    body: {},
    userId: USER,
    now: NOW,
    deps: deps(fake.client),
  });
  assertEquals(result.status, 500);
  assertEquals(result.body, { error: "practice_circle_failed" });
});

// ── 過濾（預審 P2-2）──────────────────────────────────────────────────────

const V11 = circleViralPost("V11")!;
const V13 = circleViralPost("V13")!;
const HIDDEN: FakeOptions = {
  circlePosts: [
    circleRow({ author: "pb_001", hour: 9, topic: "D12" }),
    circleRow({ author: "pb_003", hour: 11, topic: "D06" }),
    circleRow({
      author: "pb_080",
      hour: 12,
      topic: "D03",
      type: "V03",
      image: "viral_03",
    }),
    circleRow({
      author: V13.authorId,
      hour: 13,
      topic: V13.topicTag,
      type: "V13",
      image: V13.imageId,
    }),
  ],
  herPosts: [],
};
const HIDDEN_CONFIG = config({ disabledViralIds: ["V03"] });

Deno.test("爆文不受有條件領域影響（D40）：V13 是 D22，有條件領域全關也照樣顯示", async () => {
  assertEquals(V13.topicTag, "D22");
  const res = await call("practice_circle_feed", {}, HIDDEN, {
    config: HIDDEN_CONFIG,
  });
  const keys = res.json.items.map((i: { key: string }) => i.key);
  assert(keys.includes(`c:${V13.authorId}:${TODAY}:0`));
  assert(!keys.includes(`c:pb_003:${TODAY}:0`));
  assert(!keys.includes(`c:pb_080:${TODAY}:0`));
});

Deno.test("單串與個人頁也不顯示看不到的貼文：有條件領域沒開、停用的爆文都是 404／不列", async () => {
  for (const key of [`c:pb_003:${TODAY}:0`, `c:pb_080:${TODAY}:0`]) {
    const res = await call("practice_circle_thread", { postKey: key }, HIDDEN, {
      config: HIDDEN_CONFIG,
    });
    assertEquals(res.status, 404, key);
  }
  for (const author of ["pb_003", "pb_080"]) {
    const res = await call(
      "practice_circle_profile",
      { authorId: author },
      HIDDEN,
      {
        config: HIDDEN_CONFIG,
      },
    );
    assertEquals(res.status, 200);
    assertEquals(res.json.items, [], author);
  }
});

Deno.test("回覆分頁：只列這位在別人串裡的留言；看不到的貼文底下的不列；游標翻頁不重複", async () => {
  const replyIn = (postKey: string, n: number): CircleStoredComment[] => [
    {
      n: 1,
      parent_n: null,
      author_kind: "passerby",
      author_id: "pb_002",
      body: "開頭",
      offset_min: 5,
    },
    {
      n: 2,
      parent_n: 1,
      author_kind: "passerby",
      author_id: "pb_009",
      body: `回覆 ${postKey.slice(2, 8)} ${n}`,
      offset_min: 10 + n,
    },
  ];
  const posts: Row[] = [];
  const threads: Row[] = [];
  for (let i = 0; i < 25; i++) {
    const author = CIRCLE_PASSERSBY[10 + i].id;
    const row = circleRow({
      author,
      date: addDaysToIsoDate(TODAY, -(i % 6)),
      hour: 8 + (i % 10),
      topic: "D12",
    });
    posts.push(row);
    threads.push(
      threadRow(String(row.post_key), 0, replyIn(String(row.post_key), i)),
    );
  }
  // pb_009 自己的貼文串、看不到的貼文串裡的留言都不列。
  const own = circleRow({ author: "pb_009", hour: 9, topic: "D12" });
  const hidden = circleRow({ author: "pb_003", hour: 10, topic: "D06" });
  posts.push(own, hidden);
  threads.push(
    threadRow(String(own.post_key), 0, replyIn(String(own.post_key), 90)),
    threadRow(String(hidden.post_key), 0, replyIn(String(hidden.post_key), 91)),
  );
  const options: FakeOptions = { circlePosts: posts, threads, herPosts: [] };
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 5; page++) {
    const res = await call(
      "practice_circle_profile",
      cursor
        ? { authorId: "pb_009", tab: "replies", cursor }
        : { authorId: "pb_009", tab: "replies" },
      options,
    );
    assertEquals(res.status, 200);
    for (const item of res.json.items) {
      assertEquals(item.comment.author.id, "pb_009");
      seen.push(item.post.key);
    }
    cursor = res.json.nextCursor;
    if (!cursor) break;
  }
  assertEquals(seen.length, 25);
  assertEquals(new Set(seen).size, 25);
  assert(!seen.includes(String(own.post_key)), "自己的串不列");
  assert(!seen.includes(String(hidden.post_key)), "看不到的貼文不列");
});

// ── 串的狀態與鍵（預審 P3）────────────────────────────────────────────────

Deno.test("串的狀態：已經有留言、本來就沒有留言、第一波已經放棄都是 ready；還在等的是 pending", async () => {
  const res = await call("practice_circle_feed", {}, {
    circlePosts: weekOfCirclePosts().slice(0, 30),
    herPosts: [],
    threadStates: weekOfCirclePosts().slice(0, 30).map((r, i) => ({
      post_key: r.post_key,
      wave: 0,
      status: i % 2 === 0 ? "exhausted" : "reserved",
      claimable: false,
    })),
  });
  const statuses = new Map<string, string>(
    res.json.items.map((i: { key: string; thread: { status: string } }) => [
      i.key,
      i.thread.status,
    ]),
  );
  const rows = weekOfCirclePosts().slice(0, 30);
  let exhausted = 0;
  let waiting = 0;
  for (const [i, row] of rows.entries()) {
    const status = statuses.get(String(row.post_key));
    if (status === undefined) continue;
    if (i % 2 === 0) {
      assertEquals(status, "ready", "放棄的不轉圈");
      exhausted++;
    } else if (status === "pending") {
      waiting++;
    }
  }
  assert(exhausted > 0 && waiting > 0);
  // 第一波規劃 0 則的串（熱度 0 有機會）一開始就是 ready。
  const zero =
    res.json.items.filter((i: { thread: { status: string } }) =>
      i.thread.status === "ready"
    ).length;
  assert(zero >= exhausted);
});

Deno.test("鍵的日期不是真的日期（2026-99-99、2026-02-30）回 400，不碰 DB", async () => {
  for (const key of ["c:pb_001:2026-99-99:0", "c:pb_001:2026-02-30:0"]) {
    const res = await call("practice_circle_thread", { postKey: key }, BASIC);
    assertEquals(res.status, 400, key);
    assertEquals(res.calls.length, 0);
  }
});

Deno.test("她的貼文有一筆 day_part 壞掉：跳過那一則，不讓個人頁 500", async () => {
  const res = await call("practice_circle_profile", { authorId: DRAWN }, {
    herPosts: [
      herRow(DRAWN, TODAY, 0, "not_a_day_part"),
      herRow(DRAWN, TODAY, 1),
    ],
  });
  assertEquals(res.status, 200);
  assertEquals(res.json.items.map((i: { key: string }) => i.key), [
    `g:${DRAWN}:${TODAY}:1`,
  ]);
});

// ── 生成：請求內、單串、背景（預審 P1-2、P2-2）───────────────────────────────

const LONG_TEXT =
  "今天下班的路上突然下雨只好躲在騎樓等雨停順便滑手機看大家都在聊什麼結果越看越餓決定回家煮泡麵配蛋人生就是這麼簡單又樸實明天還要早起上班真的好想請假在家睡一整天";

/** 回合格內容的假 DeepSeek；記下每次呼叫。 */
function generationModel() {
  const calls: Array<{ kind: string; args: DeepSeekArgs }> = [];
  const call = (args: DeepSeekArgs): Promise<DeepSeekResult> => {
    const system = args.messages[0].content;
    const user = args.messages[1].content;
    if (system.includes("審稿員")) {
      calls.push({ kind: "review", args });
      return Promise.resolve({
        text: '{"ok": true, "violations": []}',
        usage: null,
      });
    }
    if (user.includes("【留言骨架】")) {
      calls.push({ kind: "thread", args });
      const skeleton = user.slice(user.indexOf("【留言骨架】"));
      const comments = [...skeleton.matchAll(/^(c\d+)｜/gm)].map((m) => ({
        ref: m[1],
        text: "這個我懂，之前也遇過一樣的事",
      }));
      return Promise.resolve({
        text: JSON.stringify({ comments }),
        usage: null,
      });
    }
    calls.push({ kind: "post", args });
    const [, min, max] = /長度：(\d+)–(\d+) 字/.exec(user)!.map(Number);
    return Promise.resolve({
      text: JSON.stringify({
        text: [...LONG_TEXT].slice(0, Math.min(max, min + 6)).join(""),
      }),
      usage: null,
    });
  };
  return { call, calls };
}

function generationDeps(
  supabase: CircleHandlerSupabase,
  model: ReturnType<typeof generationModel>,
  overrides: Partial<CircleGenerationDeps> = {},
): CircleGenerationDeps {
  let tokens = 0;
  return {
    supabase,
    callDeepSeek: model.call,
    apiKey: "test-key",
    config: config({ enabled: true }),
    randomToken: () => `token-${++tokens}`,
    timeBudget: { generationMinMs: 0, reviewMs: 0, perCommentMs: 0 },
    ...overrides,
  };
}

const V11_ROW = circleRow({
  author: V11.authorId,
  hour: 13,
  topic: V11.topicTag,
  type: "V11",
  image: V11.imageId,
});

Deno.test("全域生成開著：feed 請求內補貼文與這一頁的串、單串同步補，三處都真的有呼叫", async () => {
  const model = generationModel();
  const feed = await call("practice_circle_feed", {}, {
    ...BASIC,
    generation: true,
  }, (supabase) => ({ generation: generationDeps(supabase, model) }));
  assertEquals(feed.status, 200);
  assert(feed.calls.some((c) => c.fn === "reserve_practice_circle_post"));
  assert(feed.calls.some((c) => c.fn === "reserve_practice_circle_thread"));
  assert(model.calls.some((c) => c.kind === "post"));
  assert(model.calls.some((c) => c.kind === "thread"));
  // 一次補生成最多 4 則貼文、4 串（不覆寫上限）。
  assert(
    feed.calls.filter((c) => c.fn === "reserve_practice_circle_post").length <=
      4,
  );
  assert(
    feed.calls.filter((c) => c.fn === "reserve_practice_circle_thread")
      .length <= 4,
  );

  const single = await call(
    "practice_circle_thread",
    {
      postKey: `c:pb_001:${TODAY}:0`,
    },
    { ...BASIC, generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, generationModel()),
    }),
  );
  assertEquals(single.status, 200);
  assert(single.calls.some((c) => c.fn === "reserve_practice_circle_thread"));
});

Deno.test("爆文串的演員規則傳得下去：V11 的題材是 D13，審稿照樣套 D02 的規則", async () => {
  assertEquals(V11.topicTag, "D13");
  const model = generationModel();
  const res = await call(
    "practice_circle_thread",
    {
      postKey: String(V11_ROW.post_key),
    },
    { circlePosts: [V11_ROW], herPosts: [], generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, model),
    }),
  );
  assertEquals(res.status, 200);
  const review = model.calls.find((c) => c.kind === "review");
  assert(review, "爆文串要審稿");
  assert(review.args.messages[1].content.includes("不可以寫：歧視字眼與貶稱"));
});

Deno.test("全域生成的旗標關（generation 是 null）：單串、個人頁也只讀不補", async () => {
  const single = await call("practice_circle_thread", {
    postKey: `c:pb_001:${TODAY}:0`,
  }, { ...BASIC, generation: true });
  assert(!single.calls.some((c) => c.fn.startsWith("reserve_practice_circle")));
});

Deno.test("單串超過 7 天：照樣讀得到，但不再替它生成", async () => {
  const oldRow = circleRow({
    author: "pb_001",
    date: addDaysToIsoDate(TODAY, -8),
    hour: 9,
    topic: "D12",
  });
  const res = await call(
    "practice_circle_thread",
    {
      postKey: String(oldRow.post_key),
    },
    { circlePosts: [oldRow], herPosts: [], generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, generationModel()),
    }),
  );
  assertEquals(res.status, 200);
  assert(!res.calls.some((c) => c.fn.startsWith("reserve_practice_circle")));
});

Deno.test("背景補串：沒有注入 waitUntil 時用 EdgeRuntime.waitUntil；爆文的長串放不進請求內的死線，交給背景補完", async () => {
  const tasks: Promise<void>[] = [];
  const g = globalThis as unknown as { EdgeRuntime?: unknown };
  const previous = g.EdgeRuntime;
  g.EdgeRuntime = { waitUntil: (task: Promise<void>) => tasks.push(task) };
  try {
    for (
      const mode of ["practice_circle_feed", "practice_circle_thread"] as const
    ) {
      tasks.length = 0;
      const model = generationModel();
      const res = await call(
        mode,
        mode === "practice_circle_feed"
          ? {}
          : { postKey: String(V11_ROW.post_key) },
        { circlePosts: [V11_ROW], herPosts: [], generation: true },
        (supabase) => ({
          // 用正式的時間預算：爆文第一波 10–16 則要 9 秒以上，請求內給 2 秒放不下。
          generation: generationDeps(supabase, model, {
            timeBudget: undefined,
          }),
          requestDeadlineMs: 2_000,
        }),
      );
      assertEquals(res.status, 200, mode);
      assertEquals(tasks.length, 1, `${mode} 要排背景`);
      await Promise.all(tasks);
      // 只生成一次，而且是背景那次：給模型的逾時超過請求內的 2 秒。
      const threadCalls = model.calls.filter((c) => c.kind === "thread");
      assertEquals(threadCalls.length, 1, `${mode} 背景補了爆文的串`);
      assert(threadCalls[0].args.timeoutMs > 2_000, mode);
    }
  } finally {
    g.EdgeRuntime = previous;
  }
});

// ── 預審突變補強 ──────────────────────────────────────────────────────────

Deno.test("撈到 40 則上限、前面幾乎都看不到時：比撈到的最舊那則還舊的她的貼文先不放，翻頁照樣不跳漏", async () => {
  // 她昨晚的一則貼文；生活圈貼文排在它前後：最新的 40 則只有第 1 則看得到（其餘是
  // 沒開的 D06），而且都比她那則新；第 41 則（看得到）比她新、但沒撈到。少了上限
  // 的處理，第一頁會把她那則放進來、游標停在她那裡，第 41 則就永遠看不到。
  const yesterday = addDaysToIsoDate(TODAY, -1);
  const herAt = momentPostedAtFor({
    profileId: DRAWN,
    isoDate: yesterday,
    slot: 0,
    dayPart: "evening",
  }).getTime();
  const at = (i: number) =>
    i < 40
      ? herAt + (40 - i) * 10 * 60_000 + 5 * 60_000
      : i === 40
      ? herAt + 2 * 60_000
      : herAt - (i - 40) * 10 * 60_000;
  const posts: Row[] = [];
  for (let i = 0; i < 45; i++) {
    const postedAt = new Date(at(i));
    const date = new Date(postedAt.getTime() + 8 * 3_600_000).toISOString()
      .slice(0, 10);
    posts.push({
      ...circleRow({
        author: CIRCLE_PASSERSBY[i].id,
        date,
        hour: 9,
        topic: i === 0 || i >= 40 ? "D12" : "D06",
      }),
      posted_at: postedAt.toISOString(),
    });
  }
  assert(posts.every((r) => Date.parse(String(r.posted_at)) <= NOW.getTime()));
  const options: FakeOptions = {
    circlePosts: posts,
    herPosts: [herRow(DRAWN, yesterday, 0, "evening")],
  };
  const keys = await walkFeed("for_you", options);
  assertEquals(keys.length, new Set(keys).size);
  assertEquals(
    new Set(keys),
    new Set([
      ...posts.filter((r) => r.topic_tag === "D12").map((r) =>
        String(r.post_key)
      ),
      `g:${DRAWN}:${yesterday}:0`,
    ]),
  );
});

Deno.test("任何一邊讀不到就回錯誤：第一頁、翻頁、追蹤中都一樣；話題篩選不讀她的貼文，照樣回（Bruce 選定，PR-5 預審 P2）", async () => {
  const failing = (fn: string, options: FakeOptions) => {
    const fake = fakeSupabase(options);
    const rpc = fake.client.rpc.bind(fake.client);
    (fake.client as unknown as { rpc: unknown }).rpc = (
      name: string,
      params: Row,
    ) =>
      name === fn
        ? Promise.resolve({ data: null, error: { message: "boom" } })
        : rpc(name, params);
    return fake.client;
  };
  const feed = (body: Row, supabase: CircleHandlerSupabase) =>
    handlePracticeCircle({
      mode: "practice_circle_feed",
      body,
      userId: USER,
      now: NOW,
      deps: deps(supabase),
    });
  const options = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  // 第一頁：生活圈貼文讀不到（她的貼文多到一頁放不下也一樣）。
  const circleDown = await feed(
    {},
    failing("list_practice_circle_posts", options),
  );
  assertEquals(circleDown.status, 500);
  assertEquals(circleDown.body, { error: "practice_circle_failed" });
  // 翻頁：她的貼文讀不到（生活圈貼文多到一頁放不下）。
  const first = await call("practice_circle_feed", {}, options);
  assertEquals(first.status, 200);
  assert(first.json.nextCursor, "都讀得到時照常給游標");
  const herDown = await feed(
    { cursor: first.json.nextCursor },
    failing("list_practice_moment_posts", options),
  );
  assertEquals(herDown.status, 500);
  // 追蹤中：她的貼文是唯一的來源，讀不到不能回「沒有動態」。
  const followingDown = await feed(
    { tab: "following", cursor: first.json.nextCursor },
    failing("list_practice_moment_posts", options),
  );
  assertEquals(followingDown.status, 500);
  // 話題篩選：本來就不讀她的貼文，她的貼文讀不到也照樣回。
  const topic = await feed(
    { topic: "D12" },
    failing("list_practice_moment_posts", options),
  );
  assertEquals(topic.status, 200);
});

Deno.test("串的狀態：第一波規劃 0 則的串一開始就是 ready；該有留言、還沒生成的是 pending", async () => {
  const plannedOf = (row: Row) => {
    const target = {
      postKey: String(row.post_key),
      kind: "passerby" as const,
      authorId: String(row.author_id),
      topicTag: row.topic_tag as "D12",
      format: "F02" as const,
      threadRules: [],
    };
    return circleThreadWaveSize(target, circleThreadHeat(target), 0);
  };
  const zero: Row[] = [];
  const some: Row[] = [];
  for (const [i, passerby] of CIRCLE_PASSERSBY.entries()) {
    for (let d = 0; d < 7 && zero.length < 3; d++) {
      const row = circleRow({
        author: passerby.id,
        date: addDaysToIsoDate(TODAY, -d),
        slot: i % 2,
        hour: 8 + (i % 12),
        topic: "D12",
      });
      (plannedOf(row) === 0 ? zero : some).push(row);
    }
  }
  assert(zero.length >= 3 && some.length >= 3, `${zero.length} ${some.length}`);
  const rows = [...zero.slice(0, 3), ...some.slice(0, 3)];
  const res = await call("practice_circle_feed", {}, {
    circlePosts: rows,
    herPosts: [],
  });
  const statuses = new Map<string, string>(
    res.json.items.map((i: { key: string; thread: { status: string } }) => [
      i.key,
      i.thread.status,
    ]),
  );
  assertEquals(statuses.size, 6);
  for (const row of zero.slice(0, 3)) {
    assertEquals(statuses.get(String(row.post_key)), "ready");
  }
  for (const row of some.slice(0, 3)) {
    assertEquals(statuses.get(String(row.post_key)), "pending");
  }
});

Deno.test("個人頁貼文：還沒到時間的她的貼文不列", async () => {
  const res = await call("practice_circle_profile", { authorId: DRAWN }, {
    herPosts: [
      herRow(DRAWN, TODAY, 0),
      herRow(DRAWN, addDaysToIsoDate(TODAY, 1), 0),
    ],
  });
  assertEquals(res.json.items.map((i: { key: string }) => i.key), [
    `g:${DRAWN}:${TODAY}:0`,
  ]);
});

Deno.test("她的貼文串用「人生與心情」（D23）當題材生成", async () => {
  const model = generationModel();
  const res = await call(
    "practice_circle_thread",
    {
      postKey: `g:${DRAWN}:${TODAY}:0`,
    },
    { herPosts: [herRow(DRAWN)], generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, model),
    }),
  );
  assertEquals(res.status, 200);
  const thread = model.calls.find((c) => c.kind === "thread");
  assert(thread, "她的串要生成");
  assert(
    thread.args.messages[1].content.includes(
      `題材：${circleDomain("D23").name}`,
    ),
  );
});

// ── #137 主審第 1 輪 ──────────────────────────────────────────────────────

Deno.test("只讀登入者自己抽到的：別的使用者抽到的她，這位看不到（feed、單串、個人頁）", async () => {
  const options: FakeOptions = { ...BASIC, drawn: [DRAWN] };
  const feed = await call("practice_circle_feed", {}, options);
  assert(
    !feed.json.items.some((i: { key: string }) => i.key.includes(UNDRAWN)),
  );
  const single = await call("practice_circle_thread", {
    postKey: `g:${UNDRAWN}:${TODAY}:0`,
  }, options);
  assertEquals(single.status, 404);
  const profile = await call("practice_circle_profile", {
    authorId: UNDRAWN,
  }, options);
  assertEquals(profile.status, 404);
});

/** 140 則生活圈貼文（7 天內）；pb_009 在最新的 25 則底下各留一則。 */
function repliesFixture(): FakeOptions {
  const posts: Row[] = [];
  const threads: Row[] = [];
  for (let i = 0; i < 140; i++) {
    const postedAt = new Date(NOW.getTime() - (i + 1) * 30 * 60_000);
    const date = new Date(postedAt.getTime() + 8 * 3_600_000).toISOString()
      .slice(0, 10);
    const row: Row = {
      ...circleRow({
        author: CIRCLE_PASSERSBY[10 + (i % 70)].id,
        date,
        hour: 9,
        topic: "D12",
      }),
      posted_at: postedAt.toISOString(),
    };
    posts.push(row);
    if (i < 25) {
      threads.push(threadRow(String(row.post_key), 0, [
        {
          n: 1,
          parent_n: null,
          author_kind: "passerby",
          author_id: "pb_002",
          body: "開頭",
          offset_min: 5,
        },
        {
          n: 2,
          parent_n: 1,
          author_kind: "passerby",
          author_id: "pb_009",
          body: `第 ${i} 則回覆`,
          offset_min: 10,
        },
      ]));
    }
  }
  return { circlePosts: posts, threads, herPosts: [] };
}

/** 讓某支 RPC 的第 n 次呼叫失敗。 */
async function callFailing(
  body: Row,
  options: FakeOptions,
  fn: string,
  nth: number,
) {
  const fake = fakeSupabase(options);
  const rpc = fake.client.rpc.bind(fake.client);
  let seen = 0;
  (fake.client as unknown as { rpc: unknown }).rpc = (
    name: string,
    params: Row,
  ) => {
    if (name === fn && ++seen === nth) {
      fake.calls.push({ fn: name, params });
      return Promise.resolve({ data: null, error: { message: "boom" } });
    }
    return rpc(name, params);
  };
  const result = await handlePracticeCircle({
    mode: "practice_circle_profile",
    body,
    userId: USER,
    now: NOW,
    deps: deps(fake.client),
  });
  // deno-lint-ignore no-explicit-any
  return { ...result, json: result.body as any, calls: fake.calls };
}

Deno.test("回覆分頁讀到一半失敗就回錯誤：她的貼文、某一頁生活圈貼文、某一塊串讀不到都一樣（Bruce 選定，PR-5 預審 P2）", async () => {
  const body = { authorId: "pb_009", tab: "replies" };
  const ok = await call("practice_circle_profile", body, repliesFixture());
  assertEquals(ok.json.items.length, 20);
  assert(ok.json.nextCursor, "全部讀到時要有游標");
  for (
    const [fn, nth] of [
      ["list_practice_moment_posts", 1],
      ["list_practice_circle_posts", 2],
      ["list_practice_circle_threads", 2],
    ] as const
  ) {
    const res = await callFailing(body, repliesFixture(), fn, nth);
    assertEquals(res.status, 500, `${fn} 讀不到時回錯誤`);
    assertEquals(res.json, { error: "practice_circle_failed" }, fn);
    assert(res.calls.filter((c) => c.fn === fn).length >= nth, fn);
  }
});

Deno.test("單串照鍵只讀那一天：作者前面已經有 100 則以上更新的貼文也找得到", async () => {
  const target = circleRow({
    author: "pb_001",
    date: addDaysToIsoDate(TODAY, -60),
    hour: 9,
    topic: "D12",
  });
  const newer: Row[] = [];
  for (let d = -60; d <= 0; d++) {
    for (const slot of [0, 1]) {
      if (d === -60 && slot === 0) continue;
      newer.push(circleRow({
        author: "pb_001",
        date: addDaysToIsoDate(TODAY, d),
        slot,
        hour: 10 + slot,
        topic: "D12",
      }));
    }
  }
  assert(newer.length > 100);
  const res = await call("practice_circle_thread", {
    postKey: String(target.post_key),
  }, { circlePosts: [target, ...newer], herPosts: [] });
  assertEquals(res.status, 200);
  assertEquals(res.json.post.key, target.post_key);
  const read = res.calls.find((c) => c.fn === "list_practice_circle_posts")!;
  assertEquals(read.params.p_since, addDaysToIsoDate(TODAY, -60));
  assertEquals(
    read.params.p_until,
    new Date(
      Date.parse(`${addDaysToIsoDate(TODAY, -59)}T00:00:00+08:00`) - 1,
    ).toISOString(),
    "只讀那一個台北日",
  );
});

Deno.test("單串的早期鍵：生活圈只查那一天、找不到 404；她的超過 14 天直接 404，不讀歷史；還沒到時間的她的貼文 404", async () => {
  const circle = await call("practice_circle_thread", {
    postKey: "c:pb_001:2025-01-01:0",
  }, BASIC);
  assertEquals(circle.status, 404);
  const read = circle.calls.find((c) => c.fn === "list_practice_circle_posts")!;
  assertEquals(read.params.p_since, "2025-01-01");
  assertEquals(read.params.p_until, "2025-01-01T15:59:59.999Z");
  assertEquals(read.params.p_limit, 2);

  const her = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:2025-01-01:0`,
  }, BASIC);
  assertEquals(her.status, 404);
  assert(!her.calls.some((c) => c.fn === "list_practice_moment_posts"));

  const tomorrow = addDaysToIsoDate(TODAY, 1);
  const future = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:${tomorrow}:0`,
  }, { herPosts: [herRow(DRAWN, tomorrow, 0)] });
  assertEquals(future.status, 404);
});

Deno.test("同一個請求共用停止狀態：貼文那一批已經超支，請求內的串與背景都不再打模型", async () => {
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  const res = await call("practice_circle_feed", {}, {
    ...BASIC,
    generation: true,
  }, (supabase) => ({
    generation: generationDeps(supabase, model, {
      // 假 DB 的記帳每筆回 0.001：第一筆就跨過 0.0005 的預算。
      config: config({ enabled: true, costBudgetUsd: 0.0005 }),
    }),
    waitUntil: (task) => tasks.push(task),
  }));
  assertEquals(res.status, 200);
  assert(model.calls.some((c) => c.kind === "post"), "貼文照常生成");
  assertEquals(model.calls.filter((c) => c.kind === "thread").length, 0);
  assertEquals(tasks.length, 0, "已經超支就不排背景");
});

// ── 按讚（PR-7）────────────────────────────────────────────────────────────

const LIKES_ON: Partial<CircleHandlerDeps> = { likesEnabled: true };
const NODE = "0b9f6a2e-4c1d-4e8a-9f3b-5d6c7e8f9a0b";
const M2_CALLS = [
  "list_practice_circle_likes",
  "set_practice_circle_like",
  "list_practice_circle_branch",
  "increment_model_usage",
];

/** 假 handler 的呼叫紀錄（資料庫讀寫、RPC、模型呼叫、事件），比對兩次請求走的路是否一樣。 */
function handlerTrace(state: ReturnType<typeof makeFake>["state"]) {
  const { backgroundTasks: _tasks, ...rest } = state;
  return rest;
}

Deno.test('handler：MOMENT_CIRCLE_LIKES_ENABLED 只有 "true" 才開按讚；其他值 features 沒有 likes，按讚的請求跟還沒有這個 mode 時逐位元組一樣', async () => {
  const likeBody = {
    mode: "practice_circle_like",
    targetKey: `c:pb_001:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  };
  // 基準：不存在的 mode 走的路，就是合併按讚之前 main 對 practice_circle_like 走的路
  // （validateRequest → 400 invalid_mode）（#148 主審 P2）。
  const unknownBody = { ...likeBody, mode: "practice_circle_no_such_mode" };
  for (const flag of [undefined, "", "1", "TRUE", " true", "false"]) {
    const env = { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_LIKES_ENABLED: flag };
    const feed = await run({ env, drawEvents: [] }, { mode: "practice_circle_feed" });
    assertEquals(
      feed.json.features,
      { circle: true, replies: false, dmQuote: false },
      `${String(flag)}：關著時跟 PR-4c 逐位元組一樣，不多出 likes`,
    );
    const liked = makeFake({ env, drawEvents: [] });
    const likedResponse = await liked.handler(makeRequest(likeBody));
    const base = makeFake({ env, drawEvents: [] });
    const baseResponse = await base.handler(makeRequest(unknownBody));
    assertEquals(
      [likedResponse.status, await likedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(flag),
    );
    assertEquals([baseResponse.status, await baseResponse.text()], [400, '{"error":"invalid_mode"}']);
    assertEquals(
      handlerTrace(liked.state),
      handlerTrace(base.state),
      `${String(flag)}：資料庫、RPC 與模型的呼叫也跟基準一樣`,
    );
    assert(!liked.state.rpcCalls.some((c) => M2_CALLS.includes(c.fn)), String(flag));
  }
  // 兩個旗標都開：按讚真的進到 like()（先算限流），不是 400 invalid_mode（預審 P3）。
  const bothOn = makeFake({
    env: { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_LIKES_ENABLED: "true" },
    drawEvents: [],
  });
  const bothOnResponse = await bothOn.handler(makeRequest(likeBody));
  assert(bothOnResponse.status !== 400, `兩個都開時不走原本的驗證（${bothOnResponse.status}）`);
  assert((await bothOnResponse.text()) !== '{"error":"invalid_mode"}');
  assert(bothOn.state.rpcCalls.some((c) => c.fn === "increment_model_usage"), "按讚先算限流");
  // 生活圈關著、按讚開著：生活圈整個不進來，照舊 400，跟基準一樣。
  for (const circle of [undefined, "false"]) {
    const env = { MOMENT_CIRCLE_ENABLED: circle, MOMENT_CIRCLE_LIKES_ENABLED: "true" };
    const liked = makeFake({ env, drawEvents: [] });
    const likedResponse = await liked.handler(makeRequest(likeBody));
    const base = makeFake({ env, drawEvents: [] });
    await base.handler(makeRequest(unknownBody));
    assertEquals(
      [likedResponse.status, await likedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(circle),
    );
    assertEquals(handlerTrace(liked.state), handlerTrace(base.state), String(circle));
  }
  const on = await run({
    env: { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_LIKES_ENABLED: "true" },
    drawEvents: [],
  }, { mode: "practice_circle_feed" });
  assertEquals(on.json.features.likes, true);
});

Deno.test("按讚的旗標關著：likedByMe 一律 false、不讀 M2；按讚 mode 回 404，什麼都不讀不寫", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`],
  };
  const feed = await call("practice_circle_feed", {}, options);
  const item = feed.json.items.find((i: { key: string }) => i.key === POST_KEY);
  assertEquals(item.likedByMe, false);
  assert(!("canLike" in item), "關著時沒有 canLike");
  assert(!("likes" in feed.json.features), "關著時沒有 features.likes");
  assert(item.thread.preview.every((c: { likedByMe: boolean }) => !c.likedByMe));
  assert(!feed.calls.some((c) => M2_CALLS.includes(c.fn)));
  const liked = await call("practice_circle_like", {
    targetKey: POST_KEY,
    targetKind: "post",
    liked: true,
  }, options);
  assertEquals([liked.status, liked.json.error], [
    404,
    "practice_circle_likes_unavailable",
  ]);
  assertEquals(liked.calls, []);
});

Deno.test("旗標開著：feed 標出他按過讚的貼文與預覽留言，讚數加上他自己那一個；只讀他自己的、一次讀完", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`],
  };
  const off = await call("practice_circle_feed", {}, options);
  const on = await call("practice_circle_feed", {}, options, LIKES_ON);
  assertEquals(on.json.features.likes, true);
  assert(
    on.json.items.every((i: { canLike: boolean }) => i.canLike === true),
    "feed 的每一則都在 7 天內，都收按讚",
  );
  const before = off.json.items.find((i: { key: string }) => i.key === POST_KEY);
  const after = on.json.items.find((i: { key: string }) => i.key === POST_KEY);
  assertEquals([after.likedByMe, after.counts.likes], [
    true,
    before.counts.likes + 1,
  ]);
  const commentKey = `${POST_KEY}#w0.1`;
  const previewBefore = before.thread.preview.find((c: { key: string }) =>
    c.key === commentKey
  );
  const previewAfter = after.thread.preview.find((c: { key: string }) =>
    c.key === commentKey
  );
  assertEquals([previewAfter.likedByMe, previewAfter.likes], [
    true,
    previewBefore.likes + 1,
  ]);
  const other = on.json.items.find((i: { key: string }) =>
    i.key === `c:pb_002:${TODAY}:0`
  );
  assertEquals(other.likedByMe, false);
  const reads = on.calls.filter((c) => c.fn === "list_practice_circle_likes");
  assertEquals(reads.length, 1);
  assertEquals(reads[0].params.p_user_id, USER);
  const keys = reads[0].params.p_target_keys as string[];
  assert(keys.includes(POST_KEY) && keys.includes(commentKey));
  assertEquals(new Set(keys).size, keys.length, "鍵不重複");
});

Deno.test("旗標開著但讀不到按讚：照預設值回整頁，不擋", async () => {
  const options: FakeOptions = {
    ...BASIC,
    likedKeys: [POST_KEY],
    likesReadError: true,
  };
  const off = await call("practice_circle_feed", {}, options);
  const on = await call("practice_circle_feed", {}, options, LIKES_ON);
  assertEquals(on.status, 200);
  assertEquals(
    on.json.items.map((i: { key: string; likedByMe: boolean; counts: { likes: number } }) => [i.key, i.likedByMe, i.counts.likes]),
    off.json.items.map((i: { key: string; counts: { likes: number } }) => [i.key, false, i.counts.likes]),
  );
});

Deno.test("likedByMe 的讀取過了期限：照預設值回整頁、不等它；查詢支援取消時真的取消（動態、串詳情、個人頁）", async () => {
  const reads = [
    ["practice_circle_feed", {}],
    ["practice_circle_thread", { postKey: POST_KEY }],
    ["practice_circle_profile", { authorId: "pb_001" }],
    ["practice_circle_profile", { authorId: "pb_003", tab: "replies" }],
  ] as const;
  for (const [mode, body] of reads) {
    for (const honorsAbort of [false, true]) {
      const label = `${mode}／${honorsAbort ? "支援取消" : "不支援取消"}`;
      let release!: () => void;
      const stall: LikesStall = {
        release: new Promise<void>((resolve) => {
          release = resolve;
        }),
        honorsAbort,
        aborted: false,
      };
      // 卡住的讀取 1 秒後才放行：沒有期限的話這一頁會等到那時候。
      const releaseTimer = setTimeout(() => release(), 1_000);
      const base: FakeOptions = {
        ...BASIC,
        threads: [threadRow(POST_KEY, 0, COMMENTS)],
      };
      const started = Date.now();
      const slow = await call(
        mode,
        body,
        { ...base, likedKeys: [POST_KEY], likesReadStall: stall },
        { ...LIKES_ON, likesReadDeadlineMs: 20 },
      );
      const elapsed = Date.now() - started;
      clearTimeout(releaseTimer);
      release();
      assertEquals(slow.status, 200, label);
      assert(elapsed < 800, `${label}：沒有等卡住的讀取（${elapsed}ms）`);
      assertEquals(stall.aborted, honorsAbort, `${label}：期限到了就取消`);
      // 照預設值：跟他一個讚都沒按過時的回應一模一樣。
      const none = await call(mode, body, { ...base, likedKeys: [] }, LIKES_ON);
      assertEquals(slow.json, none.json, label);
    }
  }
});

Deno.test("旗標開著：單串的貼文、留言、串預覽都標出他按過的讚；個人頁兩個分頁也是", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`, `${POST_KEY}#w0.2`],
  };
  const thread = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
    LIKES_ON,
  );
  assertEquals(thread.json.post.likedByMe, true);
  assertEquals(thread.json.features.likes, true);
  assertEquals(
    thread.json.comments.map((c: { n: number; likedByMe: boolean }) => [c.n, c.likedByMe]),
    [[1, true], [2, true]],
  );
  assert(
    thread.json.post.thread.preview.every((c: { likedByMe: boolean }) => c.likedByMe),
  );
  const posts = await call(
    "practice_circle_profile",
    { authorId: "pb_001" },
    options,
    LIKES_ON,
  );
  assertEquals(
    posts.json.items.find((i: { key: string }) => i.key === POST_KEY).likedByMe,
    true,
  );
  const replies = await call(
    "practice_circle_profile",
    { authorId: "pb_002", tab: "replies" },
    options,
    LIKES_ON,
  );
  assertEquals(
    replies.json.items.map((i: { comment: { key: string; likedByMe: boolean } }) => [i.comment.key, i.comment.likedByMe]),
    [[`${POST_KEY}#w0.1`, true]],
  );
});

Deno.test("按讚：看得到、7 天內的貼文照寫，回 {liked, changed}；先計限流（scope 與上限照常數），再讀、再寫", async () => {
  const ok = await call("practice_circle_like", {
    targetKey: POST_KEY,
    targetKind: "post",
    liked: true,
  }, BASIC, LIKES_ON);
  assertEquals([ok.status, ok.json], [200, { liked: true, changed: true, capped: false }]);
  const order = ok.calls.map((c) => c.fn);
  const rate = order.indexOf("increment_model_usage");
  const read = order.indexOf("list_practice_circle_posts");
  const write = order.indexOf("set_practice_circle_like");
  assert(rate >= 0 && rate < read && read < write, order.join(","));
  assertEquals(ok.calls[rate].params, {
    p_user_id: USER,
    p_scope: "practice_circle_like",
    p_minute_limit: 30,
    p_daily_limit: 1000,
  });
  assertEquals(ok.calls[write].params, {
    p_user_id: USER,
    p_target_key: POST_KEY,
    p_target_kind: "post",
    p_liked: true,
  });
  const her = await call("practice_circle_like", {
    targetKey: `g:${DRAWN}:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  }, BASIC, LIKES_ON);
  assertEquals(her.status, 200);
});

Deno.test("按讚：格式不對回 400，什麼都不讀不寫", async () => {
  const bodies: Row[] = [
    {},
    { targetKey: POST_KEY, targetKind: "post" },
    { targetKey: POST_KEY, targetKind: "post", liked: "true" },
    { targetKey: POST_KEY, targetKind: "share", liked: true },
    { targetKey: "c:pb_001:2026-02-30:0", targetKind: "post", liked: true },
    { targetKey: "c:pb_1:2026-12-10:0", targetKind: "post", liked: true },
    { targetKey: `${POST_KEY}#w0.01`, targetKind: "comment", liked: true },
    { targetKey: `${POST_KEY}#w3.1`, targetKind: "comment", liked: true },
    { targetKey: `${POST_KEY}#X#w0.1`, targetKind: "comment", liked: true },
    { targetKey: POST_KEY, targetKind: "comment", liked: true },
    { targetKey: `u:${NODE}`, targetKind: "reply", liked: true },
    { targetKey: `u:${NODE.toUpperCase()}`, targetKind: "reply", liked: false },
    { targetKey: `u:${NODE}`, targetKind: "reply", liked: true, postKey: "nope" },
  ];
  for (const body of bodies) {
    const res = await call("practice_circle_like", body, BASIC, LIKES_ON);
    assertEquals(res.status, 400, JSON.stringify(body));
    assertEquals(res.json.error, "invalid_like_request");
    assertEquals(res.calls, [], JSON.stringify(body));
  }
});

Deno.test("按讚：看不到的不收——超過 7 天、沒抽到的她、沒開的領域、還沒到時間或不存在的留言、別串或不是回覆的節點", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...BASIC,
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_006", date: eighthDay, hour: 9, topic: "D12" }),
    ],
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    branchRows: [
      { id: NODE, post_key: POST_KEY, author_kind: "passerby", action: "reply" },
      {
        id: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
        post_key: POST_KEY,
        author_kind: "passerby",
        action: "like",
      },
    ],
  };
  const hidden: Row[] = [
    { targetKey: `c:pb_006:${eighthDay}:0`, targetKind: "post" },
    { targetKey: `g:${UNDRAWN}:${TODAY}:0`, targetKind: "post" },
    { targetKey: `c:pb_003:${TODAY}:0`, targetKind: "post" },
    { targetKey: `${POST_KEY}#w0.3`, targetKind: "comment" },
    { targetKey: `${POST_KEY}#w0.9`, targetKind: "comment" },
    {
      targetKey: `u:${NODE}`,
      targetKind: "reply",
      postKey: `c:pb_002:${TODAY}:0`,
    },
    {
      targetKey: "u:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
      targetKind: "reply",
      postKey: POST_KEY,
    },
  ];
  for (const body of hidden) {
    const res = await call(
      "practice_circle_like",
      { ...body, liked: true },
      options,
      LIKES_ON,
    );
    assertEquals([res.status, res.json.error], [404, "target_not_found"], JSON.stringify(body));
    assert(
      !res.calls.some((c) => c.fn === "set_practice_circle_like"),
      JSON.stringify(body),
    );
  }
  for (
    const body of [
      { targetKey: `${POST_KEY}#w0.1`, targetKind: "comment" },
      { targetKey: `u:${NODE}`, targetKind: "reply", postKey: POST_KEY },
      { targetKey: `c:pb_005:${TODAY}:0`, targetKind: "post" },
    ]
  ) {
    const res = await call(
      "practice_circle_like",
      { ...body, liked: true },
      options,
      LIKES_ON,
    );
    assertEquals(res.status, 200, JSON.stringify(body));
    const write = res.calls.find((c) => c.fn === "set_practice_circle_like");
    assertEquals(write?.params, {
      p_user_id: USER,
      p_target_key: body.targetKey,
      p_target_kind: body.targetKind,
      p_liked: true,
    }, "寫進 DB 的是這一個對象與它的種類");
  }
});

Deno.test("取消讚不看對象：不讀貼文也不讀串，計完限流就寫；分支節點可以不帶 postKey", async () => {
  for (
    const body of [
      { targetKey: "c:pb_006:2026-10-01:0", targetKind: "post" },
      { targetKey: `g:${UNDRAWN}:${TODAY}:0#w0.1`, targetKind: "comment" },
      { targetKey: `u:${NODE}`, targetKind: "reply" },
    ]
  ) {
    const res = await call(
      "practice_circle_like",
      { ...body, liked: false },
      BASIC,
      LIKES_ON,
    );
    assertEquals([res.status, res.json], [200, { liked: false, changed: true, capped: false }]);
    assertEquals(res.calls.map((c) => c.fn), [
      "increment_model_usage",
      "set_practice_circle_like",
    ]);
    assertEquals(res.calls[1].params.p_target_kind, body.targetKind);
  }
});

Deno.test("按讚：DB 的結果照實轉成回應（找不到 404、每日上限 200 capped、錯誤與看不懂的結果 500）", async () => {
  const body = { targetKey: POST_KEY, targetKind: "post", liked: true };
  const notFound = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: false, changed: false, outcome: "target_not_found" },
  }, LIKES_ON);
  assertEquals([notFound.status, notFound.json.error], [404, "target_not_found"]);
  const cap = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: false, changed: false, outcome: "cap_reached" },
  }, LIKES_ON);
  // 不用 429：App 的 practice-chat 把 MODEL_RATE_LIMITED 以外的 429 都當成訂閱額度用完。
  assertEquals([cap.status, cap.json], [
    200,
    { liked: false, changed: false, capped: true },
  ]);
  const failed = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeError: true,
  }, LIKES_ON);
  assertEquals([failed.status, failed.json.error], [500, "practice_circle_failed"]);
  const odd = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: true, changed: true, outcome: "surprise" },
  }, LIKES_ON);
  assertEquals(odd.status, 500);
  const again = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: true, changed: false, outcome: null },
  }, LIKES_ON);
  assertEquals([again.status, again.json], [200, { liked: true, changed: false, capped: false }]);
});

Deno.test("按讚的限流：超過就 429（不讀不寫）；計數表壞掉照常寫", async () => {
  const body = { targetKey: POST_KEY, targetKind: "post", liked: true };
  for (const [message, reason] of [["MODEL_RATE_LIMITED_MINUTE", "一分鐘"], ["MODEL_RATE_LIMITED_DAILY", "明天"]]) {
    const limited = await call("practice_circle_like", body, {
      ...BASIC,
      rateLimitError: `ERROR: ${message}`,
    }, LIKES_ON);
    assertEquals([limited.status, limited.json.code], [429, "MODEL_RATE_LIMITED"]);
    assert(String(limited.json.message).includes(reason));
    assertEquals(limited.calls.map((c) => c.fn), ["increment_model_usage"]);
  }
  const broken = await call("practice_circle_like", body, {
    ...BASIC,
    rateLimitError: "connection reset",
  }, LIKES_ON);
  assertEquals(broken.status, 200);
  assert(broken.calls.some((c) => c.fn === "set_practice_circle_like"));
});

Deno.test("按讚：剛好跨過 7 天邊界重送，已經按過的回「按過了」不寫；沒按過的照樣 404；讀不到有沒有按過回 500", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const oldKey = `c:pb_006:${eighthDay}:0`;
  const options: FakeOptions = {
    ...BASIC,
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_006", date: eighthDay, hour: 9, topic: "D12" }),
    ],
  };
  const body = { targetKey: oldKey, targetKind: "post", liked: true };
  const retried = await call("practice_circle_like", body, {
    ...options,
    likedKeys: [oldKey],
  }, LIKES_ON);
  assertEquals([retried.status, retried.json], [
    200,
    { liked: true, changed: false, capped: false },
  ]);
  assert(!retried.calls.some((c) => c.fn === "set_practice_circle_like"));
  const fresh = await call("practice_circle_like", body, options, LIKES_ON);
  assertEquals([fresh.status, fresh.json.error], [404, "target_not_found"]);
  const unreadable = await call("practice_circle_like", body, {
    ...options,
    likesReadError: true,
  }, LIKES_ON);
  // 讀不到原本有沒有按：不能說對象不存在（他可能真的按過），照一般的失敗回（#148 主審 P2）。
  assertEquals([unreadable.status, unreadable.json.error], [500, "practice_circle_failed"]);
  assert(!unreadable.calls.some((c) => c.fn === "set_practice_circle_like"), "不寫");
});

Deno.test("按讚：讀不到貼文、串或分支時回 500，絕不跳過檢查直接寫", async () => {
  const cases: Array<[Row, FakeOptions]> = [
    [{ targetKey: POST_KEY, targetKind: "post" }, { circlePostsError: true }],
    [{ targetKey: `${POST_KEY}#w0.1`, targetKind: "comment" }, { threadsError: true }],
    [
      { targetKey: `u:${NODE}`, targetKind: "reply", postKey: POST_KEY },
      { branchError: true },
    ],
  ];
  for (const [body, failure] of cases) {
    const res = await call("practice_circle_like", { ...body, liked: true }, {
      ...BASIC,
      threads: [threadRow(POST_KEY, 0, COMMENTS)],
      branchRows: [
        { id: NODE, post_key: POST_KEY, author_kind: "passerby", action: "reply" },
      ],
      ...failure,
    }, LIKES_ON);
    assertEquals([res.status, res.json.error], [500, "practice_circle_failed"], JSON.stringify(body));
    assert(!res.calls.some((c) => c.fn === "set_practice_circle_like"), JSON.stringify(body));
  }
});

Deno.test("按讚：她第 8 天的貼文、不在名冊的作者、還沒到發文時刻的貼文、停用的爆文都不收", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...BASIC,
    herPosts: [...BASIC.herPosts!, herRow(DRAWN, eighthDay)],
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_999", hour: 9, topic: "D12" }),
      {
        ...circleRow({ author: "pb_007", hour: 23, topic: "D12" }),
        posted_at: new Date(`${TODAY}T23:55:00+08:00`).toISOString(),
      },
    ],
  };
  for (
    const key of [
      `g:${DRAWN}:${eighthDay}:0`,
      `c:pb_999:${TODAY}:0`,
      `c:pb_007:${TODAY}:0`,
    ]
  ) {
    const res = await call("practice_circle_like", {
      targetKey: key,
      targetKind: "post",
      liked: true,
    }, options, LIKES_ON);
    assertEquals([res.status, res.json.error], [404, "target_not_found"], key);
  }
  const disabledViral = await call("practice_circle_like", {
    targetKey: `c:pb_005:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  }, options, { ...LIKES_ON, config: config({ disabledViralIds: ["V07"] }) });
  assertEquals(disabledViral.status, 404);
  const herToday = await call("practice_circle_like", {
    targetKey: `g:${DRAWN}:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  }, options, LIKES_ON);
  assertEquals(herToday.status, 200, "她第 1 天的貼文照收");
});

Deno.test("canLike：旗標開著才有；串詳情打開她第 8 天的貼文時是 false，App 不會顯示按不了的讚", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...BASIC,
    herPosts: [...BASIC.herPosts!, herRow(DRAWN, eighthDay)],
  };
  const key = `g:${DRAWN}:${eighthDay}:0`;
  const on = await call("practice_circle_thread", { postKey: key }, options, LIKES_ON);
  assertEquals([on.status, on.json.post.canLike], [200, false]);
  const today = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:${TODAY}:0`,
  }, options, LIKES_ON);
  assertEquals(today.json.post.canLike, true);
  const off = await call("practice_circle_thread", { postKey: key }, options);
  assert(!("canLike" in off.json.post));
});

/**
 * 拿掉註解，只留程式：行首的 `//` 整行不看；行首的 `/*` 開一段區塊註解，同一行收掉時後面的程式
 * 照看，沒收掉就一直不看到 `*` + `/` 那一行為止，收尾那行後面的程式也照看。`*` 開頭的行只有在
 * 區塊註解裡才算註解（不然可能是換行的乘號，預審 P3）。行中間的註解留著：多看不會漏，最多讓
 * 下面的掃描誤判而失敗（安全的方向）。區塊註解一直沒收尾就丟例外。
 */
function withoutLeadingComments(source: string, label: string): string {
  const out: string[] = [];
  let inBlock = false;
  for (const raw of source.split("\n")) {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end < 0) {
        out.push("");
        continue;
      }
      line = line.slice(end + 2);
      inBlock = false;
    }
    for (;;) {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("//")) {
        line = "";
        break;
      }
      if (!trimmed.startsWith("/*")) break;
      const open = line.indexOf("/*");
      const end = line.indexOf("*/", open + 2);
      if (end < 0) {
        inBlock = true;
        line = "";
        break;
      }
      line = line.slice(end + 2);
    }
    out.push(line);
  }
  if (inBlock) throw new Error(`${label}：區塊註解沒有收尾`);
  return out.join("\n");
}

/**
 * 一支檔案裡所有的 import 與 export-from 引用的本地模組（./、../ 開頭）。遇到認不得的寫法就丟
 * 例外，讓測試失敗（#148 主審 P3：原本只認雙引號的 `from "./…ts"`，動態 import、只有副作用的
 * import、單引號都看不到）。`import.meta` 不算 import。
 */
function localImportsOf(source: string, label: string): string[] {
  const code = withoutLeadingComments(source, label);
  const spec = String.raw`(["'])([^"'\n]+)\1`;
  const importForms = [
    new RegExp(String.raw`import\s+(?:type\s+)?[\w$*{},\s]+?\s+from\s+` + spec, "y"),
    new RegExp(String.raw`import\s+` + spec, "y"),
    new RegExp(String.raw`import\s*\(\s*` + spec + String.raw`\s*\)`, "y"),
  ];
  const exportFrom = new RegExp(
    String.raw`export\s+(?:type\s+)?[\w$*{},\s]+?\s+from\s+` + spec,
    "y",
  );
  const specs: string[] = [];
  const covered: Array<[number, number]> = [];
  for (const match of code.matchAll(/\bimport\b/g)) {
    const at = match.index!;
    if (/^import\s*\.\s*meta\b/.test(code.slice(at))) continue;
    let hit: RegExpExecArray | null = null;
    for (const form of importForms) {
      form.lastIndex = at;
      hit = form.exec(code);
      if (hit) break;
    }
    if (!hit) {
      throw new Error(`${label}：認不得的 import 寫法：${code.slice(at, at + 60)}`);
    }
    specs.push(hit[hit.length - 1]);
    covered.push([at, at + hit[0].length]);
  }
  for (const match of code.matchAll(/\bexport\b/g)) {
    exportFrom.lastIndex = match.index!;
    const hit = exportFrom.exec(code);
    if (hit) {
      specs.push(hit[2]);
      covered.push([match.index!, match.index! + hit[0].length]);
    }
  }
  for (const match of code.matchAll(/\bfrom\s*["']/g)) {
    const at = match.index!;
    if (!covered.some(([start, end]) => at >= start && at < end)) {
      throw new Error(
        `${label}：認不得的 from 寫法：${code.slice(Math.max(0, at - 40), at + 40)}`,
      );
    }
  }
  return specs.filter((s) => s.startsWith("./") || s.startsWith("../"));
}

Deno.test("隱私牆的 import 掃描：單雙引號、副作用、動態、type、多行、re-export 都認得；認不得的寫法讓測試失敗", () => {
  const source = [
    `import { a } from "./a.ts";`,
    `import b from './b.ts';`,
    `import "./c.ts";`,
    `import type { D } from "./d.ts";`,
    `export * from './e.ts';`,
    `export { f } from "./f.ts";`,
    `const g = await import('./g.ts');`,
    `import { h } from "https://deno.land/std@0.168.0/h.ts";`,
    `const url = import.meta.url;`,
    `// import "./commented.ts";`,
    `import {`,
    `  i,`,
    `  j,`,
    `} from "../ij.ts";`,
    `/* 同一行收掉的區塊註解 */ import "./k.ts";`,
    `/**`,
    ` * 多行的區塊註解 import "./not-code.ts"`,
    ` */ import "./l.ts";`,
    `const n = 2`,
    `  * (await import("./m.ts")).k;`,
    `import`,
    `  * as ns from "./o.ts";`,
  ].join("\n");
  assertEquals(
    localImportsOf(source, "t").sort(),
    [
      "../ij.ts",
      "./a.ts",
      "./b.ts",
      "./c.ts",
      "./d.ts",
      "./e.ts",
      "./f.ts",
      "./g.ts",
      "./k.ts",
      "./l.ts",
      "./m.ts",
      "./o.ts",
    ],
  );
  // export 的名字是字串（ES2022）這種認不得的 from 寫法，由 from 的檢查擋下。
  assertThrows(
    () => localImportsOf(`export { x as "y" } from "./a.ts";`, "t"),
    Error,
    "認不得的 from 寫法",
  );
  assertThrows(() => localImportsOf(`/* 沒收尾\nimport "./a.ts";`, "t"), Error, "區塊註解沒有收尾");
  for (
    const bad of [
      "const m = await import(name);",
      "const m = await import(`./${x}.ts`);",
    ]
  ) {
    assertThrows(() => localImportsOf(bad, "t"), Error, "認不得的 import 寫法");
  }
});

Deno.test("隱私原始碼守門：生成用的檔案與它們 import 的每一支，都碰不到 M2 的任何表、函式與模組", async () => {
  const m2 = await Deno.readTextFile(
    new URL(
      "../../migrations/20261201120000_practice_circle_user_layer.sql",
      import.meta.url,
    ),
  );
  const forbidden = new Set<string>([
    ...[...m2.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((m) => m[1]),
    ...[...m2.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)/g)].map((m) => m[1]),
    "circle_user_store",
    "circle_user_db_contract",
  ]);
  assert(forbidden.size >= 20, "M2 的表與函式都要列進來");
  const seen = new Set<string>();
  const queue = [
    "circle_generate.ts",
    "circle_prompt.ts",
    "circle_review.ts",
    "circle_thread_plan.ts",
    "circle_draft.ts",
  ].map((file) => new URL(`./${file}`, import.meta.url).href);
  while (queue.length > 0) {
    const href = queue.shift()!;
    if (seen.has(href)) continue;
    seen.add(href);
    const source = await Deno.readTextFile(new URL(href));
    for (const name of forbidden) {
      assert(!source.includes(name), `${href.split("/functions/")[1]} 碰到 ${name}`);
    }
    for (const spec of localImportsOf(source, href.split("/functions/")[1])) {
      queue.push(new URL(spec, href).href);
    }
  }
  assert(seen.size > 5, `要真的走過 import 鏈（走了 ${seen.size} 支）`);
});
