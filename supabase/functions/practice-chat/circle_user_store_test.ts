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
