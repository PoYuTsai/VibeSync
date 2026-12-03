// 生活圈 M2 RPC 包裝（circle_user_store.ts）的自測：函式名、參數名、讀的回傳欄位都要跟 M2
// migration 原文一致（名字一漂移，PostgREST 就找不到函式），以及回傳的整理、分批與限流的判讀。
// 零網路、零真 DB。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import type { CircleRpcResult, CircleSupabaseClient } from "./circle_store.ts";
import { CIRCLE_LIKES_LIST_MAX_KEYS } from "./circle_user_db_contract.ts";
import {
  CIRCLE_LIKE_RATE_LIMITS,
  CIRCLE_LIKE_RATE_SCOPE,
  countCircleLikeToggle,
  insertCircleUserReply,
  listCircleBranch,
  listCircleLikedKeys,
  listVisibleAiReplyIds,
  setCircleLike,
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
  for (const match of sql.matchAll(pattern)) {
    const params = match[2].split(",").map((line) => line.trim().split(/\s+/)[0])
      .filter((name) => name.length > 0);
    const returns = match[4]
      ? match[4].split(",").map((col) => col.trim().split(/\s+/)[0])
      : [];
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
  for (const column of ["inserted", "outcome", "replies_today"]) {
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
  assertEquals(await insertCircleUserReply(recorder, { ...base, ai: null }), {
    kind: "posted",
    aiCapped: false,
    repliesToday: 3,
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
    { kind: "posted", aiCapped: false, repliesToday: 3 },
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
  const row = (inserted: unknown, outcome: unknown, repliesToday: unknown) => ({
    data: [{
      inserted,
      outcome,
      ai_reply_id: null,
      replies_today: repliesToday,
    }],
    error: null,
  });
  assertEquals(await send(row(true, "ai_capped", 4)), {
    kind: "posted",
    aiCapped: true,
    repliesToday: 4,
  });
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
