// 生活圈 M2 RPC 包裝（circle_user_store.ts）的自測：函式名、參數名、讀的回傳欄位都要跟 M2
// migration 原文一致（名字一漂移，PostgREST 就找不到函式），以及回傳的整理、分批與限流的判讀。
// 零網路、零真 DB。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import type { CircleRpcResult, CircleSupabaseClient } from "./circle_store.ts";
import {
  CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  CIRCLE_LIKES_LIST_MAX_KEYS,
  CIRCLE_REPLY_RATE_LIMITS,
  CIRCLE_REPLY_RATE_SCOPE,
} from "./circle_user_db_contract.ts";
import {
  CIRCLE_LIKE_RATE_LIMITS,
  CIRCLE_LIKE_RATE_SCOPE,
  CIRCLE_REPORT_RATE_LIMITS,
  CIRCLE_REPORT_RATE_SCOPE,
  commitCircleAiReply,
  countCircleLikeToggle,
  countCircleReportAction,
  circleExactTimestamp,
  getCircleMuteState,
  getCircleUserState,
  insertCircleReport,
  insertCircleUserReply,
  listCircleActivity,
  listCircleBranch,
  listCircleInteractions,
  listCircleLikedKeys,
  listCirclePendingAiReplies,
  listVisibleAiReplyIds,
  markCircleActivitySeen,
  releaseCircleAiReply,
  reserveCircleAiReply,
  setCircleLike,
  setCircleMute,
} from "./circle_user_store.ts";

const userLayer = await Deno.readTextFile(
  new URL(
    "../../migrations/20261201120000_practice_circle_user_layer.sql",
    import.meta.url,
  ),
);
const rateLimit = await Deno.readTextFile(
  new URL(
    "../../migrations/20260703170000_model_call_rate_limit.sql",
    import.meta.url,
  ),
);

interface SqlFunction {
  params: string[];
  returns: string[];
}

function sqlFunctions(sql: string): Map<string, SqlFunction> {
  const result = new Map<string, SqlFunction>();
  const pattern =
    /CREATE OR REPLACE FUNCTION public\.(\w+)\(([\s\S]*?)\)\s*RETURNS\s+(TABLE\s*\(([\s\S]*?)\)|\w+)/g;
  // 簽名裡的 `--` 註解先拿掉（reserve 的 RETURNS TABLE 中間有一行註解）。
  const columnsOf = (text: string) =>
    text.replace(/--[^\n]*/g, "").split(",").map((col) =>
      col.trim().split(/\s+/)[0]
    ).filter((name) => name.length > 0);
  for (const match of sql.matchAll(pattern)) {
    const params = columnsOf(match[2]);
    const returns = match[4] ? columnsOf(match[4]) : [];
    result.set(match[1], { params, returns });
  }
  return result;
}

const SQL = new Map([...sqlFunctions(userLayer), ...sqlFunctions(rateLimit)]);

class Recorder implements CircleSupabaseClient {
  calls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  constructor(
    private reply: (fn: string, params: Record<string, unknown>) => CircleRpcResult,
  ) {}
  rpc(fn: string, params: Record<string, unknown>) {
    this.calls.push({ fn, params });
    return Promise.resolve(this.reply(fn, params));
  }
}

/** 每一次呼叫的函式名與參數名都要在 migration 找得到、而且一個不漏。 */
function assertMatchesMigration(recorder: Recorder): void {
  assert(recorder.calls.length > 0, "要有呼叫");
  for (const call of recorder.calls) {
    const fn = SQL.get(call.fn);
    assert(fn, `migration 裡沒有 ${call.fn}`);
    assertEquals(Object.keys(call.params).sort(), [...fn.params].sort(), call.fn);
  }
}

Deno.test("setCircleLike：參數照 M2 的名字；讀的欄位都在 RETURNS TABLE；outcome 照實轉", async () => {
  const returns = SQL.get("set_practice_circle_like")!.returns;
  for (const column of ["liked", "changed", "outcome"]) {
    assert(returns.includes(column), column);
  }
  const ok = new Recorder(() => ({
    data: [{ liked: true, changed: true, outcome: null }],
    error: null,
  }));
  assertEquals(
    await setCircleLike(ok, {
      userId: "u",
      targetKey: "c:pb_001:2026-12-10:0",
      targetKind: "post",
      liked: true,
    }),
    { kind: "ok", liked: true, changed: true },
  );
  assertMatchesMigration(ok);
  assertEquals(ok.calls[0].params, {
    p_user_id: "u",
    p_target_key: "c:pb_001:2026-12-10:0",
    p_target_kind: "post",
    p_liked: true,
  });

  const cases: Array<[CircleRpcResult, string]> = [
    [{ data: [{ liked: false, changed: false, outcome: "target_not_found" }], error: null }, "target_not_found"],
    [{ data: [{ liked: false, changed: false, outcome: "cap_reached" }], error: null }, "cap_reached"],
    [{ data: [{ liked: true, changed: true, outcome: "something_new" }], error: null }, "error"],
    [{ data: [{ liked: "yes", changed: true, outcome: null }], error: null }, "error"],
    [{ data: [], error: null }, "error"],
    [{ data: null, error: { message: "boom" } }, "error"],
  ];
  for (const [reply, kind] of cases) {
    const result = await setCircleLike(new Recorder(() => reply), {
      userId: "u",
      targetKey: "c:pb_001:2026-12-10:0",
      targetKind: "post",
      liked: true,
    });
    assertEquals(result.kind, kind, JSON.stringify(reply));
  }
  // 丟例外也收成 error，不往外丟。
  const throwing: CircleSupabaseClient = {
    rpc() {
      return Promise.reject(new Error("network"));
    },
  };
  assertEquals(
    (await setCircleLike(throwing, {
      userId: "u",
      targetKey: "c:pb_001:2026-12-10:0",
      targetKind: "post",
      liked: false,
    })).kind,
    "error",
  );
});

Deno.test("listCircleLikedKeys：鍵去重、每 500 個一批；空的不呼叫；任何一批讀不到回 null", async () => {
  assert(SQL.get("list_practice_circle_likes")!.returns.includes("target_key"));
  const keys = Array.from(
    { length: CIRCLE_LIKES_LIST_MAX_KEYS + 3 },
    (_, i) => `c:pb_${String(i % 1000).padStart(3, "0")}:2026-12-10:${i % 2}`,
  );
  const liked = new Set([keys[0], keys[CIRCLE_LIKES_LIST_MAX_KEYS + 1]]);
  const recorder = new Recorder((_fn, params) => ({
    data: (params.p_target_keys as string[]).filter((k) => liked.has(k))
      .map((k) => ({ target_key: k, target_kind: "post" })),
    error: null,
  }));
  const result = await listCircleLikedKeys(recorder, "u", [...keys, keys[0]]);
  assertEquals(result, liked);
  assertMatchesMigration(recorder);
  assertEquals(
    recorder.calls.map((c) => (c.params.p_target_keys as string[]).length),
    [CIRCLE_LIKES_LIST_MAX_KEYS, 3],
  );

  const empty = new Recorder(() => ({ data: [], error: null }));
  assertEquals(await listCircleLikedKeys(empty, "u", []), new Set());
  assertEquals(empty.calls.length, 0);

  let call = 0;
  const secondFails = new Recorder(() =>
    ++call === 2
      ? { data: null, error: { message: "boom" } }
      : { data: [], error: null }
  );
  assertEquals(await listCircleLikedKeys(secondFails, "u", keys), null);
});

Deno.test("listVisibleAiReplyIds：只收這一串、AI 的 reply 節點（不收使用者自己的、AI 的按讚、別串的），id 一律小寫", async () => {
  const returns = SQL.get("list_practice_circle_branch")!.returns;
  for (const column of ["id", "post_key", "author_kind", "action"]) {
    assert(returns.includes(column), column);
  }
  const post = "c:pb_001:2026-12-10:0";
  const recorder = new Recorder(() => ({
    data: [
      { id: "AAAAAAAA-0000-4000-8000-000000000001", post_key: post, author_kind: "passerby", action: "reply" },
      { id: "aaaaaaaa-0000-4000-8000-000000000002", post_key: post, author_kind: "user", action: null },
      { id: "aaaaaaaa-0000-4000-8000-000000000003", post_key: post, author_kind: "her", action: "like" },
      { id: "aaaaaaaa-0000-4000-8000-000000000004", post_key: "c:pb_002:2026-12-10:0", author_kind: "passerby", action: "reply" },
    ],
    error: null,
  }));
  assertEquals(
    await listVisibleAiReplyIds(recorder, "u", post),
    new Set(["aaaaaaaa-0000-4000-8000-000000000001"]),
  );
  assertMatchesMigration(recorder);
  assertEquals(recorder.calls[0].params, { p_user_id: "u", p_post_keys: [post] });
  assertEquals(
    await listVisibleAiReplyIds(
      new Recorder(() => ({ data: null, error: { message: "boom" } })),
      "u",
      post,
    ),
    null,
  );
});

Deno.test("listCircleLikedKeys 與 listVisibleAiReplyIds：回應的形狀不對就回 null，不當成「沒有讚」或「沒有節點」", async () => {
  // #148 主審 P3：{data: null, error: null} 或缺欄位的列，原本會被整理成空集合。
  const key = "c:pb_001:2026-12-10:0";
  for (
    const data of [null, undefined, "oops", { target_key: key }, [{ target_kind: "post" }], [{ target_key: 1 }], [null]]
  ) {
    assertEquals(
      await listCircleLikedKeys(new Recorder(() => ({ data, error: null })), "u", [key]),
      null,
      JSON.stringify(data) ?? "undefined",
    );
  }
  for (
    const data of [
      null,
      "oops",
      { id: "a", post_key: key, author_kind: "her" },
      [{ post_key: key, author_kind: "her", action: "reply" }],
      [{ id: "a", author_kind: "her", action: "reply" }],
      [{ id: "a", post_key: key, action: "reply" }],
      [null],
    ]
  ) {
    assertEquals(
      await listVisibleAiReplyIds(new Recorder(() => ({ data, error: null })), "u", key),
      null,
      JSON.stringify(data),
    );
  }
  // 空陣列才是真的沒有。
  assertEquals(
    await listCircleLikedKeys(new Recorder(() => ({ data: [], error: null })), "u", [key]),
    new Set(),
  );
  assertEquals(
    await listVisibleAiReplyIds(new Recorder(() => ({ data: [], error: null })), "u", key),
    new Set(),
  );
});

Deno.test("listCircleLikedKeys：給了 signal 就接到查詢上（supabase-js 會中斷請求）；已經取消就不再送", async () => {
  const controller = new AbortController();
  const seen: AbortSignal[] = [];
  let sent = 0;
  const client = {
    rpc() {
      sent += 1;
      const result = Promise.resolve({ data: [], error: null });
      return Object.assign(result, {
        abortSignal(signal: AbortSignal) {
          seen.push(signal);
          return result;
        },
      });
    },
  } as unknown as CircleSupabaseClient;
  assertEquals(
    await listCircleLikedKeys(client, "u", ["k"], { signal: controller.signal }),
    new Set(),
  );
  assertEquals(seen, [controller.signal]);
  assertEquals(await listCircleLikedKeys(client, "u", ["k"]), new Set(), "沒給 signal 照常");
  assertEquals(seen.length, 1, "沒給 signal 就不接");
  controller.abort();
  assertEquals(
    await listCircleLikedKeys(client, "u", ["k"], { signal: controller.signal }),
    null,
  );
  assertEquals(sent, 2, "取消之後不再送");
});

Deno.test("countCircleLikeToggle：用 increment_model_usage 的 scope 與上限；超限分得出分鐘與每天；計數表壞掉放行", async () => {
  assert(CIRCLE_LIKE_RATE_SCOPE.length <= 32, "scope 最長 32 字（increment_model_usage 的 CHECK）");
  const allowed = new Recorder(() => ({ data: null, error: null }));
  assertEquals(await countCircleLikeToggle(allowed, "u"), { kind: "allowed" });
  assertMatchesMigration(allowed);
  assertEquals(allowed.calls[0].params, {
    p_user_id: "u",
    p_scope: CIRCLE_LIKE_RATE_SCOPE,
    p_minute_limit: CIRCLE_LIKE_RATE_LIMITS.perMinute,
    p_daily_limit: CIRCLE_LIKE_RATE_LIMITS.perDay,
  });
  for (const [message, reason] of [["MODEL_RATE_LIMITED_MINUTE", "minute"], ["MODEL_RATE_LIMITED_DAILY", "daily"]] as const) {
    const result = await countCircleLikeToggle(
      new Recorder(() => ({ data: null, error: { message: `ERROR: ${message}` } })),
      "u",
    );
    assertEquals(result.kind, "limited");
    if (result.kind === "limited") {
      assertEquals(result.reason, reason);
      assertEquals(result.payload.code, "MODEL_RATE_LIMITED");
    }
  }
  assertEquals(
    (await countCircleLikeToggle(
      new Recorder(() => ({ data: null, error: { message: "connection reset" } })),
      "u",
    )).kind,
    "failOpen",
  );
});

// ── 分支與送出回覆（PR-7b）──────────────────────────────────────────────────

const POST = "c:pb_001:2026-12-10:0";
const REPLY_ID = "0000000a-0000-4000-a000-000000000001";

function branchRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: REPLY_ID,
    post_key: POST,
    parent_ref: POST,
    author_kind: "user",
    author_id: null,
    body: "好吃嗎",
    action: null,
    depth: null,
    boundary: false,
    created_at: "2026-12-10T05:00:00+00:00",
    visible_at: null,
    ...over,
  };
}

Deno.test("listCircleBranch：參數照 M2 的名字、讀的欄位都在 RETURNS TABLE；鍵去重、每 100 個一批；整理成型別", async () => {
  const returns = SQL.get("list_practice_circle_branch")!.returns;
  for (
    const column of [
      "id",
      "post_key",
      "parent_ref",
      "author_kind",
      "author_id",
      "body",
      "action",
      "depth",
      "created_at",
      "visible_at",
    ]
  ) {
    assert(returns.includes(column), column);
  }
  const ai = branchRow({
    id: "0000000A-0000-4000-A000-000000000002",
    parent_ref: `u:${REPLY_ID}`,
    author_kind: "passerby",
    author_id: "pb_001",
    body: "超好吃",
    action: "reply",
    depth: 0,
    visible_at: "2026-12-10T05:12:00+00:00",
  });
  const recorder = new Recorder((_fn, params) => ({
    data: (params.p_post_keys as string[]).includes(POST)
      ? [branchRow(), ai]
      : [],
    error: null,
  }));
  const keys = [
    POST,
    POST,
    ...Array.from(
      { length: 120 },
      (_, i) => `c:pb_${String(i + 2).padStart(3, "0")}:2026-12-10:${i % 2}`,
    ),
  ];
  const rows = await listCircleBranch(recorder, "u", keys);
  assertMatchesMigration(recorder);
  const unique = [...new Set(keys)];
  assertEquals(unique.length, 121);
  assertEquals(
    recorder.calls.map((c) => c.params.p_post_keys),
    [unique.slice(0, 100), unique.slice(100)],
  );
  assert(recorder.calls.every((c) => c.params.p_user_id === "u"));
  assertEquals(rows, [
    {
      id: REPLY_ID,
      postKey: POST,
      parentRef: POST,
      authorKind: "user",
      authorId: null,
      body: "好吃嗎",
      action: null,
      depth: null,
      createdAt: "2026-12-10T05:00:00.000Z",
      visibleAt: null,
    },
    {
      // id 一律小寫（跟 `u:{uuid}` 的鍵比對）；時間一律轉成 ISO。
      id: "0000000a-0000-4000-a000-000000000002",
      postKey: POST,
      parentRef: `u:${REPLY_ID}`,
      authorKind: "passerby",
      authorId: "pb_001",
      body: "超好吃",
      action: "reply",
      depth: 0,
      createdAt: "2026-12-10T05:00:00.000Z",
      visibleAt: "2026-12-10T05:12:00.000Z",
    },
  ]);
  // 沒有鍵不呼叫。
  const idle = new Recorder(() => ({ data: [], error: null }));
  assertEquals(await listCircleBranch(idle, "u", []), []);
  assertEquals(idle.calls.length, 0);
});

Deno.test("listCircleBranch：任何一批讀不到、回應不是陣列、有一列形狀不對就回 null（不回少了列的分支）", async () => {
  const bad: Array<Record<string, unknown>> = [
    { id: "not-a-uuid" },
    { id: 42 },
    { post_key: null },
    { parent_ref: undefined },
    { author_kind: "admin" },
    { author_id: 5 },
    { body: 5 },
    { action: "shout" },
    { depth: 1.5 },
    { depth: "1" },
    { created_at: "壞掉" },
    { created_at: null },
    { visible_at: "壞掉" },
  ];
  for (const over of bad) {
    const recorder = new Recorder(() => ({
      data: [branchRow(), branchRow(over)],
      error: null,
    }));
    assertEquals(
      await listCircleBranch(recorder, "u", [POST]),
      null,
      JSON.stringify(over),
    );
  }
  for (
    const reply of [
      { data: null, error: { message: "boom" } },
      { data: { id: REPLY_ID }, error: null },
      { data: null, error: null },
      { data: [null], error: null },
    ] as CircleRpcResult[]
  ) {
    assertEquals(
      await listCircleBranch(new Recorder(() => reply), "u", [POST]),
      null,
      JSON.stringify(reply),
    );
  }
  // 第二批失敗也是 null。
  let n = 0;
  const secondFails = new Recorder(() =>
    n++ === 0
      ? { data: [branchRow()], error: null }
      : { data: null, error: { message: "boom" } }
  );
  const many = Array.from(
    { length: 101 },
    (_, i) => `c:pb_${String(i + 2).padStart(3, "0")}:2026-12-10:0`,
  );
  assertEquals(
    await listCircleBranch(secondFails, "u", [POST, ...many]),
    null,
  );
});

Deno.test("insertCircleUserReply：13 個參數照 M2 的名字；ignore 時 AI 欄位全是 null；reply／like 照決策閘帶", async () => {
  const returns = SQL.get("insert_practice_circle_user_reply")!.returns;
  for (const column of ["inserted", "outcome", "ai_reply_id", "replies_today"]) {
    assert(returns.includes(column), column);
  }
  const recorder = new Recorder(() => ({
    data: [{
      inserted: true,
      outcome: null,
      ai_reply_id: "0000000a-0000-4000-a000-000000000009",
      replies_today: 3,
    }],
    error: null,
  }));
  const base = {
    userId: "u",
    replyId: REPLY_ID,
    postKey: POST,
    parentRef: `${POST}#w1.2`,
    body: "好吃嗎",
    dailyQuota: 5,
    boundary: false,
    publicHostile: true,
  };
  // AI 那一列的 id 只給 Edge 排背景生成用（不回給 App）。
  assertEquals(await insertCircleUserReply(recorder, { ...base, ai: null }), {
    kind: "posted",
    aiCapped: false,
    repliesToday: 3,
    aiReplyId: "0000000a-0000-4000-a000-000000000009",
  });
  assertEquals(
    await insertCircleUserReply(recorder, {
      ...base,
      boundary: true,
      publicHostile: false,
      ai: {
        action: "reply",
        authorKind: "passerby",
        authorId: "pb_001",
        visibleAt: "2026-12-10T05:12:00.000Z",
        depth: 2,
      },
    }),
    {
      kind: "posted",
      aiCapped: false,
      repliesToday: 3,
      aiReplyId: "0000000a-0000-4000-a000-000000000009",
    },
  );
  assertMatchesMigration(recorder);
  assertEquals(recorder.calls[0].params, {
    p_user_id: "u",
    p_reply_id: REPLY_ID,
    p_post_key: POST,
    p_parent_ref: `${POST}#w1.2`,
    p_body: "好吃嗎",
    p_daily_quota: 5,
    p_boundary: false,
    p_public_hostile: true,
    p_ai_action: "ignore",
    p_ai_author_kind: null,
    p_ai_author_id: null,
    p_ai_visible_at: null,
    p_ai_depth: null,
  });
  assertEquals(recorder.calls[1].params, {
    p_user_id: "u",
    p_reply_id: REPLY_ID,
    p_post_key: POST,
    p_parent_ref: `${POST}#w1.2`,
    p_body: "好吃嗎",
    p_daily_quota: 5,
    p_boundary: true,
    p_public_hostile: false,
    p_ai_action: "reply",
    p_ai_author_kind: "passerby",
    p_ai_author_id: "pb_001",
    p_ai_visible_at: "2026-12-10T05:12:00.000Z",
    p_ai_depth: 2,
  });
});

Deno.test("insertCircleUserReply：M2 的結果照實轉；不認得的結果、形狀不對、讀不到都是 error（不往外丟）", async () => {
  const send = (reply: CircleRpcResult) =>
    insertCircleUserReply(new Recorder(() => reply), {
      userId: "u",
      replyId: REPLY_ID,
      postKey: POST,
      parentRef: POST,
      body: "好吃嗎",
      dailyQuota: 5,
      boundary: false,
      publicHostile: false,
      ai: null,
    });
  const row = (
    inserted: unknown,
    outcome: unknown,
    repliesToday: unknown,
    aiReplyId: unknown = null,
  ) => ({
    data: [{
      inserted,
      outcome,
      ai_reply_id: aiReplyId,
      replies_today: repliesToday,
    }],
    error: null,
  });
  assertEquals(await send(row(true, "ai_capped", 4)), {
    kind: "posted",
    aiCapped: true,
    repliesToday: 4,
    aiReplyId: null,
  });
  // id 一律小寫；形狀不對的 id 當成沒有（回覆已經寫進去了，那一則交給懶補，不回錯誤）。
  assertEquals(
    await send(row(true, null, 2, "0000000A-0000-4000-A000-00000000000B")),
    {
      kind: "posted",
      aiCapped: false,
      repliesToday: 2,
      aiReplyId: "0000000a-0000-4000-a000-00000000000b",
    },
  );
  for (const bad of ["not-a-uuid", 7, ""]) {
    assertEquals(await send(row(true, null, 2, bad)), {
      kind: "posted",
      aiCapped: false,
      repliesToday: 2,
      aiReplyId: null,
    });
  }
  assertEquals(await send(row(false, "duplicate", 2)), {
    kind: "duplicate",
    repliesToday: 2,
  });
  assertEquals(await send(row(false, "quota_exceeded", 5)), {
    kind: "quota_exceeded",
    repliesToday: 5,
  });
  assertEquals(await send(row(false, "post_not_found", 1)), {
    kind: "post_not_found",
  });
  assertEquals(await send(row(false, "parent_not_found", 1)), {
    kind: "parent_not_found",
  });
  for (
    const reply of [
      row(true, "duplicate", 1),
      row(false, null, 1),
      row(false, "something_new", 1),
      row(true, "something_new", 1),
      row("yes", null, 1),
      row(true, null, -1),
      row(true, null, 1.5),
      row(true, null, "1"),
      { data: [], error: null },
      { data: null, error: { message: "boom" } },
    ] as CircleRpcResult[]
  ) {
    assertEquals((await send(reply)).kind, "error", JSON.stringify(reply));
  }
  const throwing: CircleSupabaseClient = {
    rpc() {
      throw new Error("network down");
    },
  };
  assertEquals(
    (await insertCircleUserReply(throwing, {
      userId: "u",
      replyId: REPLY_ID,
      postKey: POST,
      parentRef: POST,
      body: "好吃嗎",
      dailyQuota: 5,
      boundary: false,
      publicHostile: false,
      ai: null,
    })).kind,
    "error",
  );
});

// ── AI 回覆的生成（PR-7c）──────────────────────────────────────────────────

const AI_ID = "0000000a-0000-4000-a000-0000000000a1";
const TOKEN = "11111111-2222-4333-8444-555555555555";

function claimedRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    claimed: true,
    outcome: null,
    attempt_count: 1,
    post_key: POST,
    parent_ref: `u:${REPLY_ID}`,
    author_kind: "passerby",
    author_id: "pb_001",
    depth: 2,
    ...over,
  };
}

Deno.test("reserveCircleAiReply：7 個參數照 M2 的名字（含有預設值的租約秒數）；限流用回覆的 scope 上限；讀的欄位都在 RETURNS TABLE", async () => {
  const returns = SQL.get("reserve_practice_circle_ai_reply")!.returns;
  for (
    const column of [
      "claimed",
      "outcome",
      "attempt_count",
      "post_key",
      "parent_ref",
      "author_kind",
      "author_id",
      "depth",
    ]
  ) {
    assert(returns.includes(column), column);
  }
  const recorder = new Recorder(() => ({
    data: [claimedRow({ parent_ref: `u:${REPLY_ID.toUpperCase()}` })],
    error: null,
  }));
  assertEquals(
    await reserveCircleAiReply(recorder, {
      userId: "u",
      aiReplyId: AI_ID,
      token: TOKEN,
      countUserUsage: true,
    }),
    {
      kind: "claimed",
      attemptCount: 1,
      postKey: POST,
      // 節點鍵一律小寫（跟 circleBranchNodeRef 比對）。
      parentRef: `u:${REPLY_ID}`,
      authorKind: "passerby",
      authorId: "pb_001",
      depth: 2,
    },
  );
  // 測試帳號不計 per-user 用量。
  await reserveCircleAiReply(recorder, {
    userId: "u",
    aiReplyId: AI_ID,
    token: TOKEN,
    countUserUsage: false,
  });
  assertMatchesMigration(recorder);
  assertEquals(recorder.calls[0].params, {
    p_user_id: "u",
    p_ai_reply_id: AI_ID,
    p_generation_token: TOKEN,
    p_minute_limit: CIRCLE_REPLY_RATE_LIMITS.perMinute,
    p_daily_limit: CIRCLE_REPLY_RATE_LIMITS.perDay,
    p_count_user_usage: true,
    p_lease_seconds: CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  });
  assertEquals(recorder.calls[1].params.p_count_user_usage, false);
  // M2 的上限是每分鐘 6、每天 60，租約 1–3600 秒：常數超出就會整筆 RAISE。
  assert(CIRCLE_REPLY_RATE_LIMITS.perMinute <= 6);
  assert(CIRCLE_REPLY_RATE_LIMITS.perDay <= 60);
  assert(
    CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS > 0 &&
      CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS <= 3600,
  );
});

Deno.test("reserveCircleAiReply：沒認領到照實回 outcome；超限分得出分鐘與每天；形狀不對、讀不到、丟例外都是 error", async () => {
  const reserve = (client: CircleSupabaseClient) =>
    reserveCircleAiReply(client, {
      userId: "u",
      aiReplyId: AI_ID,
      token: TOKEN,
      countUserUsage: true,
    });
  for (const outcome of ["not_found", "leased", "exhausted", "ready", "skipped"]) {
    assertEquals(
      await reserve(new Recorder(() => ({
        data: [{
          claimed: false,
          outcome,
          attempt_count: outcome === "not_found" ? null : 1,
          post_key: null,
          parent_ref: null,
          author_kind: null,
          author_id: null,
          depth: null,
        }],
        error: null,
      }))),
      { kind: "unclaimed", outcome },
    );
  }
  for (
    const [message, reason] of [
      ["MODEL_RATE_LIMITED_MINUTE", "minute"],
      ["MODEL_RATE_LIMITED_DAILY", "daily"],
    ] as const
  ) {
    assertEquals(
      await reserve(
        new Recorder(() => ({ data: null, error: { message: `ERROR: ${message}` } })),
      ),
      { kind: "rate_limited", reason },
    );
  }
  const bad: Array<Record<string, unknown>> = [
    { claimed: "yes" },
    { claimed: null },
    { claimed: false, outcome: null },
    { claimed: false, outcome: "" },
    { attempt_count: 0 },
    { attempt_count: 3 },
    { attempt_count: 1.5 },
    { attempt_count: "1" },
    { attempt_count: null },
    { post_key: null },
    { parent_ref: POST },
    { parent_ref: "u:not-a-uuid" },
    { parent_ref: null },
    { author_kind: "user" },
    { author_kind: "admin" },
    { author_id: "" },
    { author_id: null },
    { depth: -1 },
    { depth: 256 },
    { depth: 1.5 },
    { depth: null },
  ];
  for (const over of bad) {
    assertEquals(
      (await reserve(new Recorder(() => ({ data: [claimedRow(over)], error: null })))).kind,
      "error",
      JSON.stringify(over),
    );
  }
  for (
    const reply of [
      { data: [], error: null },
      { data: null, error: null },
      { data: null, error: { message: "generation token reused" } },
    ] as CircleRpcResult[]
  ) {
    assertEquals((await reserve(new Recorder(() => reply))).kind, "error", JSON.stringify(reply));
  }
  const throwing: CircleSupabaseClient = {
    rpc() {
      throw new Error("network down");
    },
  };
  assertEquals((await reserve(throwing)).kind, "error");
});

Deno.test("commitCircleAiReply：7 個參數照 M2 的名字；只有 reply 帶內文；committed 照實轉成 done／rejected；其他都是 error", async () => {
  assert(SQL.get("commit_practice_circle_ai_reply")!.returns.includes("committed"));
  const recorder = new Recorder(() => ({ data: [{ committed: true }], error: null }));
  const base = {
    userId: "u",
    aiReplyId: AI_ID,
    token: TOKEN,
    boundary: false,
    model: "deepseek-flash",
  };
  assertEquals(
    await commitCircleAiReply(recorder, { ...base, action: "reply", body: "真的假的" }),
    { kind: "done" },
  );
  // like／ignore 不帶內文（M2 帶了會 RAISE），即使呼叫端誤給。
  await commitCircleAiReply(recorder, { ...base, action: "like", body: "多的" });
  await commitCircleAiReply(recorder, {
    ...base,
    action: "ignore",
    body: null,
    boundary: true,
  });
  assertMatchesMigration(recorder);
  assertEquals(recorder.calls[0].params, {
    p_user_id: "u",
    p_ai_reply_id: AI_ID,
    p_generation_token: TOKEN,
    p_action: "reply",
    p_body: "真的假的",
    p_boundary: false,
    p_model: "deepseek-flash",
  });
  assertEquals(recorder.calls[1].params.p_body, null);
  assertEquals(recorder.calls[1].params.p_action, "like");
  assertEquals(recorder.calls[2].params.p_body, null);
  assertEquals(recorder.calls[2].params.p_boundary, true);
  const commit = (reply: CircleRpcResult) =>
    commitCircleAiReply(new Recorder(() => reply), {
      ...base,
      action: "reply",
      body: "真的假的",
    });
  assertEquals(await commit({ data: [{ committed: false }], error: null }), {
    kind: "rejected",
  });
  for (
    const reply of [
      { data: [{ committed: "true" }], error: null },
      { data: [{}], error: null },
      { data: [], error: null },
      { data: null, error: { message: "invalid p_body" } },
    ] as CircleRpcResult[]
  ) {
    assertEquals((await commit(reply)).kind, "error", JSON.stringify(reply));
  }
  const throwing: CircleSupabaseClient = {
    rpc() {
      throw new Error("network down");
    },
  };
  assertEquals(
    (await commitCircleAiReply(throwing, { ...base, action: "like", body: null })).kind,
    "error",
  );
});

Deno.test("releaseCircleAiReply：3 個參數照 M2 的名字；released 照實轉成 done／rejected；其他都是 error", async () => {
  assert(SQL.get("release_practice_circle_ai_reply")!.returns.includes("released"));
  const recorder = new Recorder(() => ({ data: [{ released: true }], error: null }));
  const opts = { userId: "u", aiReplyId: AI_ID, token: TOKEN };
  assertEquals(await releaseCircleAiReply(recorder, opts), { kind: "done" });
  assertMatchesMigration(recorder);
  assertEquals(recorder.calls[0].params, {
    p_user_id: "u",
    p_ai_reply_id: AI_ID,
    p_generation_token: TOKEN,
  });
  assertEquals(
    await releaseCircleAiReply(
      new Recorder(() => ({ data: [{ released: false }], error: null })),
      opts,
    ),
    { kind: "rejected" },
  );
  for (
    const reply of [
      { data: [{ released: 1 }], error: null },
      { data: [], error: null },
      { data: null, error: { message: "boom" } },
    ] as CircleRpcResult[]
  ) {
    assertEquals(
      (await releaseCircleAiReply(new Recorder(() => reply), opts)).kind,
      "error",
      JSON.stringify(reply),
    );
  }
  const throwing: CircleSupabaseClient = {
    rpc() {
      throw new Error("network down");
    },
  };
  assertEquals((await releaseCircleAiReply(throwing, opts)).kind, "error");
});

function pendingRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: AI_ID,
    post_key: POST,
    attempt_count: 0,
    claimable: true,
    visible_at: "2026-12-10T05:12:00+00:00",
    ...over,
  };
}

Deno.test("listCirclePendingAiReplies：參數照 M2 的名字（含租約秒數）、讀的欄位都在 RETURNS TABLE；鍵去重、每 100 個一批；整理成型別", async () => {
  const returns = SQL.get("list_practice_circle_pending_ai_replies")!.returns;
  for (const column of ["id", "post_key", "attempt_count", "claimable", "visible_at"]) {
    assert(returns.includes(column), column);
  }
  const recorder = new Recorder((_fn, params) => ({
    data: (params.p_post_keys as string[]).includes(POST)
      ? [
        pendingRow({ id: AI_ID.toUpperCase() }),
        pendingRow({
          id: "0000000a-0000-4000-a000-0000000000a2",
          attempt_count: 1,
          claimable: false,
          visible_at: "2026-12-10T06:00:00Z",
        }),
      ]
      : [],
    error: null,
  }));
  const keys = [
    POST,
    POST,
    ...Array.from(
      { length: 120 },
      (_, i) => `c:pb_${String(i + 2).padStart(3, "0")}:2026-12-10:${i % 2}`,
    ),
  ];
  const rows = await listCirclePendingAiReplies(recorder, "u", keys);
  assertMatchesMigration(recorder);
  const unique = [...new Set(keys)];
  assertEquals(
    recorder.calls.map((c) => c.params.p_post_keys),
    [unique.slice(0, 100), unique.slice(100)],
  );
  assert(
    recorder.calls.every((c) =>
      c.params.p_user_id === "u" &&
      c.params.p_lease_seconds === CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS
    ),
  );
  assertEquals(rows, [
    {
      id: AI_ID,
      postKey: POST,
      attemptCount: 0,
      claimable: true,
      visibleAt: "2026-12-10T05:12:00.000Z",
    },
    {
      id: "0000000a-0000-4000-a000-0000000000a2",
      postKey: POST,
      attemptCount: 1,
      claimable: false,
      visibleAt: "2026-12-10T06:00:00.000Z",
    },
  ]);
  // 沒有鍵不呼叫。
  const idle = new Recorder(() => ({ data: [], error: null }));
  assertEquals(await listCirclePendingAiReplies(idle, "u", []), []);
  assertEquals(idle.calls.length, 0);
});

Deno.test("listCirclePendingAiReplies：任何一批讀不到、回應不是陣列、有一列形狀不對就回 null（這次不懶補）", async () => {
  const bad: Array<Record<string, unknown>> = [
    { id: "not-a-uuid" },
    { id: null },
    { post_key: 5 },
    { attempt_count: -1 },
    { attempt_count: 1.5 },
    { attempt_count: "0" },
    { claimable: "true" },
    { claimable: null },
    { visible_at: "壞掉" },
    { visible_at: null },
  ];
  for (const over of bad) {
    assertEquals(
      await listCirclePendingAiReplies(
        new Recorder(() => ({ data: [pendingRow(), pendingRow(over)], error: null })),
        "u",
        [POST],
      ),
      null,
      JSON.stringify(over),
    );
  }
  for (
    const reply of [
      { data: null, error: { message: "boom" } },
      { data: { id: AI_ID }, error: null },
      { data: null, error: null },
      { data: [null], error: null },
    ] as CircleRpcResult[]
  ) {
    assertEquals(
      await listCirclePendingAiReplies(new Recorder(() => reply), "u", [POST]),
      null,
      JSON.stringify(reply),
    );
  }
  let n = 0;
  const secondFails = new Recorder(() =>
    n++ === 0
      ? { data: [pendingRow()], error: null }
      : { data: null, error: { message: "boom" } }
  );
  const many = Array.from(
    { length: 101 },
    (_, i) => `c:pb_${String(i + 2).padStart(3, "0")}:2026-12-10:0`,
  );
  assertEquals(await listCirclePendingAiReplies(secondFails, "u", [POST, ...many]), null);
  const throwing: CircleSupabaseClient = {
    rpc() {
      throw new Error("network down");
    },
  };
  assertEquals(await listCirclePendingAiReplies(throwing, "u", [POST]), null);
});

// ── 靜音與回報（PR-7d）──────────────────────────────────────────────────────

function stateRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    activity_seen_at: null,
    intro_seen_at: null,
    muted_authors: [],
    muted_topics: [],
    unread_activity: 0,
    replies_today: 0,
    ...over,
  };
}

const THROWING: CircleSupabaseClient = {
  rpc() {
    throw new Error("network down");
  },
};

Deno.test("getCircleMuteState：參數照 M2 的名字、讀的欄位都在 RETURNS TABLE；整理成兩個集合；沒有靜音是空集合", async () => {
  const returns = SQL.get("get_practice_circle_user_state")!.returns;
  for (const column of ["muted_authors", "muted_topics"]) {
    assert(returns.includes(column), column);
  }
  const ok = new Recorder(() => ({
    data: [stateRow({ muted_authors: ["pb_002", "city_food"], muted_topics: ["D12"] })],
    error: null,
  }));
  assertEquals(await getCircleMuteState(ok, "u"), {
    authors: new Set(["pb_002", "city_food"]),
    topics: new Set(["D12"]),
  });
  assertMatchesMigration(ok);
  assertEquals(ok.calls[0].params, { p_user_id: "u" });
  assertEquals(
    await getCircleMuteState(new Recorder(() => ({ data: [stateRow()], error: null })), "u"),
    { authors: new Set<string>(), topics: new Set<string>() },
  );
});

Deno.test("getCircleMuteState：給了 signal 就接到查詢上（期限到了會真的取消）；沒給照常", async () => {
  const controller = new AbortController();
  const seen: AbortSignal[] = [];
  const client = {
    rpc() {
      const result = Promise.resolve({ data: [stateRow()], error: null });
      return Object.assign(result, {
        abortSignal(signal: AbortSignal) {
          seen.push(signal);
          return result;
        },
      });
    },
  } as unknown as CircleSupabaseClient;
  const empty = { authors: new Set<string>(), topics: new Set<string>() };
  assertEquals(
    await getCircleMuteState(client, "u", { signal: controller.signal }),
    empty,
  );
  assertEquals(seen, [controller.signal]);
  assertEquals(await getCircleMuteState(client, "u"), empty, "沒給 signal 照常");
  assertEquals(seen.length, 1, "沒給 signal 就不接");
});

Deno.test("getCircleMuteState：讀不到、回應不是剛好一列、靜音的欄位不是字串陣列、丟例外都回 null（不當成「沒有靜音」）", async () => {
  for (
    const reply of [
      { data: null, error: { message: "boom" } },
      { data: null, error: null },
      { data: true, error: null },
      { data: stateRow(), error: null },
      { data: [], error: null },
      { data: [stateRow(), stateRow()], error: null },
      { data: [null], error: null },
      { data: ["row"], error: null },
      { data: [stateRow({ muted_authors: null })], error: null },
      { data: [stateRow({ muted_topics: null })], error: null },
      { data: [stateRow({ muted_authors: "pb_002" })], error: null },
      { data: [stateRow({ muted_authors: ["pb_002", 7] })], error: null },
      { data: [stateRow({ muted_topics: [{ code: "D12" }] })], error: null },
    ] as CircleRpcResult[]
  ) {
    assertEquals(
      await getCircleMuteState(new Recorder(() => reply), "u"),
      null,
      JSON.stringify(reply),
    );
  }
  assertEquals(await getCircleMuteState(THROWING, "u"), null);
});

Deno.test("setCircleMute：4 個參數照 M2 的名字；讀的欄位都在 RETURNS TABLE；outcome 照實轉，形狀不對都是 error", async () => {
  const returns = SQL.get("set_practice_circle_mute")!.returns;
  for (const column of ["muted", "changed", "outcome"]) {
    assert(returns.includes(column), column);
  }
  const ok = new Recorder(() => ({
    data: [{ muted: true, changed: true, outcome: null }],
    error: null,
  }));
  const request = { userId: "u", kind: "author" as const, value: "pb_002", muted: true };
  assertEquals(await setCircleMute(ok, request), {
    kind: "ok",
    muted: true,
    changed: true,
  });
  assertMatchesMigration(ok);
  assertEquals(ok.calls[0].params, {
    p_user_id: "u",
    p_kind: "author",
    p_value: "pb_002",
    p_muted: true,
  });
  const topic = new Recorder(() => ({
    data: [{ muted: false, changed: false, outcome: null }],
    error: null,
  }));
  assertEquals(
    await setCircleMute(topic, { userId: "u", kind: "topic", value: "D12", muted: false }),
    { kind: "ok", muted: false, changed: false },
  );
  assertEquals(topic.calls[0].params, {
    p_user_id: "u",
    p_kind: "topic",
    p_value: "D12",
    p_muted: false,
  });
  const cases: Array<[CircleRpcResult, string]> = [
    [{ data: [{ muted: false, changed: false, outcome: "cap_reached" }], error: null }, "cap_reached"],
    [{ data: [{ muted: true, changed: true, outcome: "something_new" }], error: null }, "error"],
    [{ data: [{ muted: "yes", changed: true, outcome: null }], error: null }, "error"],
    [{ data: [{ muted: true, changed: null, outcome: null }], error: null }, "error"],
    [{ data: [], error: null }, "error"],
    [{ data: null, error: { message: "boom" } }, "error"],
  ];
  for (const [reply, kind] of cases) {
    assertEquals(
      (await setCircleMute(new Recorder(() => reply), request)).kind,
      kind,
      JSON.stringify(reply),
    );
  }
  assertEquals((await setCircleMute(THROWING, request)).kind, "error");
});

Deno.test("insertCircleReport：3 個參數照 M2 的名字；讀的欄位都在 RETURNS TABLE；四種結果照實轉，形狀不對都是 error", async () => {
  const returns = SQL.get("insert_practice_circle_report")!.returns;
  for (const column of ["reported", "outcome"]) {
    assert(returns.includes(column), column);
  }
  const request = {
    userId: "u",
    targetKey: "c:pb_001:2026-12-10:0#w0.1",
    reason: "offensive" as const,
  };
  const ok = new Recorder(() => ({
    data: [{ reported: true, outcome: null }],
    error: null,
  }));
  assertEquals(await insertCircleReport(ok, request), { kind: "reported" });
  assertMatchesMigration(ok);
  assertEquals(ok.calls[0].params, {
    p_user_id: "u",
    p_target_key: "c:pb_001:2026-12-10:0#w0.1",
    p_reason: "offensive",
  });
  const cases: Array<[CircleRpcResult, string]> = [
    [{ data: [{ reported: false, outcome: "duplicate" }], error: null }, "duplicate"],
    [{ data: [{ reported: false, outcome: "target_not_found" }], error: null }, "target_not_found"],
    [{ data: [{ reported: false, outcome: "cap_reached" }], error: null }, "cap_reached"],
    [{ data: [{ reported: true, outcome: "duplicate" }], error: null }, "error"],
    [{ data: [{ reported: false, outcome: null }], error: null }, "error"],
    [{ data: [{ reported: false, outcome: "something_new" }], error: null }, "error"],
    [{ data: [{ reported: "yes", outcome: null }], error: null }, "error"],
    [{ data: [], error: null }, "error"],
    [{ data: null, error: null }, "error"],
    [{ data: null, error: { message: "boom" } }, "error"],
  ];
  for (const [reply, kind] of cases) {
    assertEquals(
      (await insertCircleReport(new Recorder(() => reply), request)).kind,
      kind,
      JSON.stringify(reply),
    );
  }
  assertEquals((await insertCircleReport(THROWING, request)).kind, "error");
});

Deno.test("countCircleReportAction：用 increment_model_usage、自己的 scope 與上限（不跟按讚、留言共用）；超限分得出分鐘與每天；計數表壞掉放行", async () => {
  assert(CIRCLE_REPORT_RATE_SCOPE.length <= 32, "scope 最長 32 字（increment_model_usage 的 CHECK）");
  assertEquals(
    new Set([CIRCLE_REPORT_RATE_SCOPE, CIRCLE_LIKE_RATE_SCOPE, CIRCLE_REPLY_RATE_SCOPE]).size,
    3,
    "各自計數",
  );
  const allowed = new Recorder(() => ({ data: null, error: null }));
  assertEquals(await countCircleReportAction(allowed, "u"), { kind: "allowed" });
  assertMatchesMigration(allowed);
  assertEquals(allowed.calls[0].params, {
    p_user_id: "u",
    p_scope: CIRCLE_REPORT_RATE_SCOPE,
    p_minute_limit: CIRCLE_REPORT_RATE_LIMITS.perMinute,
    p_daily_limit: CIRCLE_REPORT_RATE_LIMITS.perDay,
  });
  for (const [message, reason] of [["MODEL_RATE_LIMITED_MINUTE", "minute"], ["MODEL_RATE_LIMITED_DAILY", "daily"]] as const) {
    const result = await countCircleReportAction(
      new Recorder(() => ({ data: null, error: { message: `ERROR: ${message}` } })),
      "u",
    );
    assertEquals(result.kind, "limited");
    if (result.kind === "limited") {
      assertEquals(result.reason, reason);
      assertEquals(result.payload.code, "MODEL_RATE_LIMITED");
    }
  }
  assertEquals(
    (await countCircleReportAction(
      new Recorder(() => ({ data: null, error: { message: "connection reset" } })),
      "u",
    )).kind,
    "failOpen",
  );
});

// ── PR-7e：完整的使用者狀態、活動頁、標已讀、互動清單 ─────────────────────────────

Deno.test("getCircleUserState：讀的欄位都在 RETURNS TABLE；靜音、已讀時刻、未讀數與今天的則數都整理好", async () => {
  const returns = SQL.get("get_practice_circle_user_state")!.returns;
  for (
    const column of [
      "activity_seen_at",
      "muted_authors",
      "muted_topics",
      "unread_activity",
      "replies_today",
    ]
  ) {
    assert(returns.includes(column), column);
  }
  const ok = new Recorder(() => ({
    data: [stateRow({
      activity_seen_at: "2026-12-10T05:00:00.123456+00:00",
      muted_authors: ["pb_002"],
      muted_topics: ["D12"],
      unread_activity: 3,
      replies_today: 4,
    })],
    error: null,
  }));
  assertEquals(await getCircleUserState(ok, "u"), {
    mute: { authors: new Set(["pb_002"]), topics: new Set(["D12"]) },
    // 已讀時刻留著微秒（同 M2 比未讀的精度，預審 P2）。
    activitySeenAt: "2026-12-10T05:00:00.123456Z",
    unreadActivity: 3,
    repliesToday: 4,
  });
  assertMatchesMigration(ok);
  assertEquals(ok.calls[0].params, { p_user_id: "u" });
  // 沒有列時 M2 回預設值：沒標過已讀是 null，數字是 0。
  assertEquals(
    await getCircleUserState(new Recorder(() => ({ data: [stateRow()], error: null })), "u"),
    {
      mute: { authors: new Set<string>(), topics: new Set<string>() },
      activitySeenAt: null,
      unreadActivity: 0,
      repliesToday: 0,
    },
  );
});

Deno.test("getCircleUserState：另外三欄形狀不對只把那一欄當成不知道（null），靜音照讀；靜音的形狀不對整次是 null", async () => {
  for (
    const [over, expected] of [
      [{ activity_seen_at: "not-a-time" }, { activitySeenAt: null }],
      [{ activity_seen_at: 1765342800 }, { activitySeenAt: null }],
      [{ unread_activity: -1 }, { unreadActivity: null }],
      [{ unread_activity: 1.5 }, { unreadActivity: null }],
      [{ unread_activity: "3" }, { unreadActivity: null }],
      [{ unread_activity: null }, { unreadActivity: null }],
      [{ replies_today: -2 }, { repliesToday: null }],
      [{ replies_today: "4" }, { repliesToday: null }],
      [{ replies_today: undefined }, { repliesToday: null }],
    ] as Array<[Record<string, unknown>, Record<string, unknown>]>
  ) {
    const state = await getCircleUserState(
      new Recorder(() => ({ data: [stateRow({ muted_authors: ["pb_002"], ...over })], error: null })),
      "u",
    );
    assert(state, JSON.stringify(over));
    assertEquals(state.mute.authors, new Set(["pb_002"]), JSON.stringify(over));
    assertEquals(
      {
        activitySeenAt: null,
        unreadActivity: 0,
        repliesToday: 0,
        ...expected,
      },
      {
        activitySeenAt: state.activitySeenAt,
        unreadActivity: state.unreadActivity,
        repliesToday: state.repliesToday,
      },
      JSON.stringify(over),
    );
  }
  for (
    const reply of [
      { data: null, error: { message: "boom" } },
      { data: [], error: null },
      { data: [stateRow(), stateRow()], error: null },
      { data: [stateRow({ muted_authors: null })], error: null },
      { data: [stateRow({ muted_topics: ["D12", 7] })], error: null },
    ] as CircleRpcResult[]
  ) {
    assertEquals(await getCircleUserState(new Recorder(() => reply), "u"), null, JSON.stringify(reply));
  }
  assertEquals(await getCircleUserState(THROWING, "u"), null);
});

Deno.test("listCircleBranch：給了 signal 就接到每一批的查詢上；已經取消就不再送下一批", async () => {
  const controller = new AbortController();
  const seen: AbortSignal[] = [];
  let calls = 0;
  const client = {
    rpc() {
      calls++;
      const result = Promise.resolve({ data: [], error: null });
      return Object.assign(result, {
        abortSignal(signal: AbortSignal) {
          seen.push(signal);
          return result;
        },
      });
    },
  } as unknown as CircleSupabaseClient;
  assertEquals(await listCircleBranch(client, "u", [POST], { signal: controller.signal }), []);
  assertEquals(seen, [controller.signal]);
  controller.abort();
  assertEquals(await listCircleBranch(client, "u", [POST], { signal: controller.signal }), null);
  assertEquals(calls, 1, "已經取消就不送");
  assertEquals(await listCircleBranch(client, "u", [POST]), [], "沒給 signal 照常");
  assertEquals(seen.length, 1, "沒給 signal 就不接");
});

const AI_ROW_ID = "0000000a-0000-4000-a000-000000000002";

function activityRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: AI_ROW_ID,
    post_key: POST,
    parent_ref: `u:${REPLY_ID}`,
    author_kind: "passerby",
    author_id: "pb_001",
    action: "reply",
    body: "超好吃",
    visible_at: "2026-12-10T05:12:00+00:00",
    ...over,
  };
}

Deno.test("circleExactTimestamp（預審 P2）：留著微秒、轉成 UTC、固定 6 位小數；同一種寫法可以直接比大小；讀不懂回 null", () => {
  const cases: Array<[unknown, string | null]> = [
    ["2026-12-10T15:30:54.123456+00:00", "2026-12-10T15:30:54.123456Z"],
    // JS 的 Date 只到毫秒（多的直接捨去）；這裡照原字串補回後 3 位。
    ["2026-12-10T15:30:54.123999Z", "2026-12-10T15:30:54.123999Z"],
    ["2026-12-10T23:30:54.1+08:00", "2026-12-10T15:30:54.100000Z"],
    ["2026-12-10T15:30:54+00:00", "2026-12-10T15:30:54.000000Z"],
    ["2026-12-10 15:30:54.123456+00", "2026-12-10T15:30:54.123456Z"],
    ["2026-12-10T15:30:54.1234567+00:00", "2026-12-10T15:30:54.123456Z"],
    ["2026-12-10T15:30:54.123Z", "2026-12-10T15:30:54.123000Z"],
    ["not a date", null],
    ["", null],
    [42, null],
    [null, null],
  ];
  for (const [input, expected] of cases) {
    assertEquals(circleExactTimestamp(input), expected, String(input));
  }
  // 同一毫秒裡的先後照微秒排（M2 也是）。
  const earlier = circleExactTimestamp("2026-12-10T15:30:54.123100+00:00")!;
  const later = circleExactTimestamp("2026-12-10T23:30:54.123456+08:00")!;
  assert(later > earlier);
});

Deno.test("listCircleActivity：4 個參數照 M2 的名字；讀的欄位都在 RETURNS TABLE；游標兩段一起帶；整理成型別", async () => {
  const returns = SQL.get("list_practice_circle_activity")!.returns;
  for (
    const column of [
      "id",
      "post_key",
      "parent_ref",
      "author_kind",
      "author_id",
      "action",
      "body",
      "visible_at",
    ]
  ) {
    assert(returns.includes(column), column);
  }
  const recorder = new Recorder(() => ({
    data: [
      activityRow({ id: AI_ROW_ID.toUpperCase(), parent_ref: `u:${REPLY_ID.toUpperCase()}` }),
      activityRow({
        id: "0000000a-0000-4000-a000-000000000003",
        author_kind: "her",
        author_id: "practice_girl_001",
        action: "like",
        body: null,
        visible_at: "2026-12-10T04:00:00.654321+00:00",
      }),
    ],
    error: null,
  }));
  const rows = await listCircleActivity(recorder, "u", { before: null, limit: 20 });
  assertMatchesMigration(recorder);
  assertEquals(recorder.calls[0].params, {
    p_user_id: "u",
    p_before_visible_at: null,
    p_before_id: null,
    p_limit: 20,
  });
  assertEquals(rows, [
    {
      // id 與 parent_ref 一律小寫；時間一律轉成 UTC、留著微秒（預審 P2：標已讀與游標要跟 M2 一樣精確）。
      id: AI_ROW_ID,
      postKey: POST,
      parentRef: `u:${REPLY_ID}`,
      authorKind: "passerby",
      authorId: "pb_001",
      action: "reply",
      body: "超好吃",
      visibleAt: "2026-12-10T05:12:00.000000Z",
    },
    {
      id: "0000000a-0000-4000-a000-000000000003",
      postKey: POST,
      parentRef: `u:${REPLY_ID}`,
      authorKind: "her",
      authorId: "practice_girl_001",
      action: "like",
      body: null,
      visibleAt: "2026-12-10T04:00:00.654321Z",
    },
  ]);
  await listCircleActivity(recorder, "u", {
    before: { visibleAt: "2026-12-10T04:00:00.654321Z", id: AI_ROW_ID },
    limit: 20,
  });
  // 游標的時刻原樣帶給 M2，不截成毫秒。
  assertEquals(recorder.calls[1].params.p_before_visible_at, "2026-12-10T04:00:00.654321Z");
  assertEquals(recorder.calls[1].params.p_before_id, AI_ROW_ID);
  // 按讚的列就算帶著內文也不往外交（AI 按讚沒有內文）。
  const liked = await listCircleActivity(
    new Recorder(() => ({ data: [activityRow({ action: "like", body: "x" })], error: null })),
    "u",
    { before: null, limit: 20 },
  );
  assertEquals(liked?.[0].body, null);
});

Deno.test("listCircleActivity：讀不到、回應不是陣列、有一列形狀不對都回 null（不回少了列的一頁）", async () => {
  const bad: Array<Record<string, unknown>> = [
    { id: "not-a-uuid" },
    { id: 42 },
    { post_key: null },
    { parent_ref: "c:pb_001:2026-12-10:0" },
    { parent_ref: "u:not-a-uuid" },
    { author_kind: "user" },
    { author_kind: "ghost" },
    { author_id: null },
    { author_id: "" },
    { action: "ignore" },
    { action: null },
    { action: "reply", body: null },
    { action: "reply", body: "" },
    { visible_at: null },
    { visible_at: "soon" },
  ];
  for (const over of bad) {
    assertEquals(
      await listCircleActivity(
        new Recorder(() => ({ data: [activityRow(), activityRow(over)], error: null })),
        "u",
        { before: null, limit: 20 },
      ),
      null,
      JSON.stringify(over),
    );
  }
  for (
    const reply of [
      { data: null, error: { message: "boom" } },
      { data: null, error: null },
      { data: activityRow(), error: null },
      { data: [null], error: null },
    ] as CircleRpcResult[]
  ) {
    assertEquals(
      await listCircleActivity(new Recorder(() => reply), "u", { before: null, limit: 20 }),
      null,
      JSON.stringify(reply),
    );
  }
  assertEquals(await listCircleActivity(THROWING, "u", { before: null, limit: 20 }), null);
});

Deno.test("markCircleActivitySeen：3 個參數照 M2 的名字、說明卡一律不標；updated 是 true 才算寫進去", async () => {
  assert(SQL.get("mark_practice_circle_seen")!.returns.includes("updated"));
  const ok = new Recorder(() => ({ data: [{ updated: true }], error: null }));
  assertEquals(await markCircleActivitySeen(ok, "u", "2026-12-10T05:12:00.000Z"), true);
  assertMatchesMigration(ok);
  assertEquals(ok.calls[0].params, {
    p_user_id: "u",
    p_activity_seen_at: "2026-12-10T05:12:00.000Z",
    p_intro_seen: false,
  });
  for (
    const reply of [
      { data: null, error: { message: "boom" } },
      { data: [], error: null },
      { data: [{ updated: false }], error: null },
      { data: [{ updated: "true" }], error: null },
      { data: null, error: null },
    ] as CircleRpcResult[]
  ) {
    assertEquals(
      await markCircleActivitySeen(new Recorder(() => reply), "u", "2026-12-10T05:12:00.000Z"),
      false,
      JSON.stringify(reply),
    );
  }
  assertEquals(await markCircleActivitySeen(THROWING, "u", "2026-12-10T05:12:00.000Z"), false);
});

Deno.test("listCircleInteractions：2 個參數照 M2 的名字；讀的欄位都在 RETURNS TABLE；整理成型別；signal 接到查詢上", async () => {
  const returns = SQL.get("list_practice_circle_interactions")!.returns;
  for (const column of ["kind", "post_key", "occurred_at"]) {
    assert(returns.includes(column), column);
  }
  const recorder = new Recorder(() => ({
    data: [
      { kind: "reply", post_key: POST, occurred_at: "2026-12-10T05:00:00+00:00" },
      { kind: "like", post_key: "g:practice_girl_001:2026-12-09:0", occurred_at: "2026-12-09T05:00:00+00:00" },
    ],
    error: null,
  }));
  assertEquals(await listCircleInteractions(recorder, "u", "2026-11-26T05:00:00.000Z"), [
    { kind: "reply", postKey: POST, occurredAt: "2026-12-10T05:00:00.000Z" },
    { kind: "like", postKey: "g:practice_girl_001:2026-12-09:0", occurredAt: "2026-12-09T05:00:00.000Z" },
  ]);
  assertMatchesMigration(recorder);
  assertEquals(recorder.calls[0].params, { p_user_id: "u", p_since: "2026-11-26T05:00:00.000Z" });

  const controller = new AbortController();
  const seen: AbortSignal[] = [];
  const client = {
    rpc() {
      const result = Promise.resolve({ data: [], error: null });
      return Object.assign(result, {
        abortSignal(signal: AbortSignal) {
          seen.push(signal);
          return result;
        },
      });
    },
  } as unknown as CircleSupabaseClient;
  assertEquals(
    await listCircleInteractions(client, "u", "2026-11-26T05:00:00.000Z", { signal: controller.signal }),
    [],
  );
  assertEquals(seen, [controller.signal]);
});

Deno.test("listCircleInteractions：讀不到、回應不是陣列、有一列形狀不對都回 null（這次不加權）", async () => {
  const good = { kind: "reply", post_key: POST, occurred_at: "2026-12-10T05:00:00+00:00" };
  for (
    const over of [
      { kind: "share" },
      { kind: null },
      { post_key: null },
      { post_key: 7 },
      { occurred_at: null },
      { occurred_at: "yesterday" },
    ] as Array<Record<string, unknown>>
  ) {
    assertEquals(
      await listCircleInteractions(
        new Recorder(() => ({ data: [good, { ...good, ...over }], error: null })),
        "u",
        "2026-11-26T05:00:00.000Z",
      ),
      null,
      JSON.stringify(over),
    );
  }
  for (
    const reply of [
      { data: null, error: { message: "boom" } },
      { data: null, error: null },
      { data: good, error: null },
      { data: ["row"], error: null },
    ] as CircleRpcResult[]
  ) {
    assertEquals(
      await listCircleInteractions(new Recorder(() => reply), "u", "2026-11-26T05:00:00.000Z"),
      null,
      JSON.stringify(reply),
    );
  }
  assertEquals(await listCircleInteractions(THROWING, "u", "2026-11-26T05:00:00.000Z"), null);
});
