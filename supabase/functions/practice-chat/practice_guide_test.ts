// mode "practice_guide"（首局引導的帳號進度）：開關、身分、輸入檢查、RPC 對應與錯誤回應。
// 資料庫的規則在 practice_guide_migration_postgres_test.ts。
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  chatBody,
  type FakeOptions,
  type FakeState,
  ledger,
  run,
  subscription,
} from "./handler_test_fake.ts";
import {
  isPracticeGuideEnabled,
  PRACTICE_GUIDE_CUE_LEASE_SECONDS,
} from "./practice_guide.ts";

const ON = { PRACTICE_GUIDE_ENABLED: "true" };
const TOKEN = "0f8fad5b-d9cb-469f-a165-70867728950e";

const SNAPSHOT = {
  guideVersion: 1,
  revision: 1,
  cohort: "new",
  setupStep: "setup",
  hasSuccessfulChat: false,
  hasUsedHint: false,
  avatarSeen: false,
  temperatureSeen: false,
  hintSeen: false,
  lastDifficulty: null,
  lastMode: null,
};

const guideBody = (overrides: Record<string, unknown> = {}) => ({
  mode: "practice_guide",
  action: "sync",
  guideVersion: 1,
  ...overrides,
});

const ok = (extra: Record<string, unknown> = {}) => ({
  data: { outcome: "ok", snapshot: SNAPSHOT, ...extra },
});

/** 進度請求不叫模型、不碰額度、不直接寫任何表。 */
function assertNoSideEffects(state: FakeState) {
  assertEquals(state.deepSeekCalls.length, 0);
  assertEquals(state.claudeCalls.length, 0);
  assertEquals(state.inserts, []);
  assertEquals(state.updates, []);
  assertEquals(state.upserts, []);
}

async function runGuide(
  body: Record<string, unknown>,
  rpc: FakeOptions["rpc"] = {},
) {
  const result = await run({ env: ON, rpc }, body);
  assertNoSideEffects(result.state);
  return result;
}

Deno.test("開關只認 true；關著時跟不認得的 mode 逐位元組一樣，不碰資料庫", async () => {
  assertEquals(isPracticeGuideEnabled("true"), true);
  for (const value of [undefined, "", "TRUE", "1", "test", "false"]) {
    assertEquals(isPracticeGuideEnabled(value), false);
    const off = await run(
      { env: { PRACTICE_GUIDE_ENABLED: value } },
      guideBody(),
    );
    assertEquals(
      [off.response.status, off.json],
      [400, { error: "invalid_mode" }],
    );
    assertEquals(off.state.events, []);
    assertNoSideEffects(off.state);
  }
});

Deno.test("沒登入回既有的 401，不呼叫 RPC", async () => {
  for (const options of [{ user: null }, { userError: "expired" }]) {
    const { state, response, json } = await run(
      { env: ON, ...options },
      guideBody(),
    );
    assertEquals([response.status, json], [401, { error: "unauthorized" }]);
    assertEquals(state.rpcCalls, []);
  }
});

Deno.test("sync 回完整快照，user id 只取自登入身分", async () => {
  const { state, response, json } = await runGuide(guideBody(), {
    sync_practice_guide: [ok()],
  });
  assertEquals([response.status, json], [200, SNAPSHOT]);
  assertEquals(state.rpcCalls, [
    { fn: "sync_practice_guide", params: { p_user_id: "user-1" } },
  ]);
});

Deno.test("每個動作只呼叫自己的 RPC，參數照 migration 的名字", async () => {
  const cases: Array<[Record<string, unknown>, string, unknown]> = [
    [{ action: "advance", step: "start" }, "advance_practice_guide", {
      p_step: "start",
    }],
    [{ action: "advance", step: "done" }, "advance_practice_guide", {
      p_step: "done",
    }],
    [
      { action: "preference", expectedRevision: 4, difficulty: "random" },
      "set_practice_guide_preference",
      { p_expected_revision: 4, p_difficulty: "random", p_mode: null },
    ],
    [
      { action: "preference", expectedRevision: 5, practiceMode: "standard" },
      "set_practice_guide_preference",
      { p_expected_revision: 5, p_difficulty: null, p_mode: "standard" },
    ],
    [
      { action: "ack", cue: "hint", claimToken: TOKEN },
      "ack_practice_guide_cue",
      {
        p_cue: "hint",
        p_claim_token: TOKEN,
      },
    ],
    [
      { action: "release", cue: "avatar", claimToken: TOKEN },
      "release_practice_guide_cue",
      { p_cue: "avatar", p_claim_token: TOKEN },
    ],
  ];
  const migration = await Deno.readTextFile(
    new URL(
      "../../migrations/20261222120000_practice_guide_progress.sql",
      import.meta.url,
    ),
  );
  for (const [body, fn, params] of cases) {
    const { state, response, json } = await runGuide(guideBody(body), {
      [fn]: [ok()],
    });
    assertEquals([response.status, json], [200, SNAPSHOT], fn);
    const expected = { p_user_id: "user-1", ...(params as object) };
    assertEquals(state.rpcCalls, [{ fn, params: expected }]);
    // PostgREST 依參數名找函式：名字對不上就是 404。
    const signature = migration.match(
      new RegExp(`FUNCTION public\\.${fn}\\(([^)]*)\\)\\s*RETURNS`),
    )?.[1];
    assertEquals(
      [...(signature ?? "").matchAll(/(p_\w+)\s+[A-Z]/g)].map((m) => m[1]),
      Object.keys(expected),
      fn,
    );
  }
});

Deno.test("claim：拿到時附 token 與到期時刻，沒拿到只回 granted=false", async () => {
  const body = guideBody({
    action: "claim",
    cue: "temperature",
    requestId: "r-1",
  });
  const granted = await runGuide(body, {
    claim_practice_guide_cue: [
      ok({
        granted: true,
        claimToken: TOKEN,
        expiresAt: "2026-12-22T04:00:30Z",
      }),
    ],
  });
  assertEquals([granted.response.status, granted.json], [200, {
    ...SNAPSHOT,
    granted: true,
    claimToken: TOKEN,
    expiresAt: "2026-12-22T04:00:30Z",
  }]);
  assertEquals(granted.state.rpcCalls, [{
    fn: "claim_practice_guide_cue",
    params: {
      p_user_id: "user-1",
      p_cue: "temperature",
      p_request_id: "r-1",
      p_lease_seconds: PRACTICE_GUIDE_CUE_LEASE_SECONDS,
    },
  }]);

  const denied = await runGuide(body, {
    claim_practice_guide_cue: [ok({ granted: false })],
  });
  assertEquals([denied.response.status, denied.json], [200, {
    ...SNAPSHOT,
    granted: false,
  }]);
});

Deno.test("偏好：版本衝突與還沒解鎖都回 409 和最新快照", async () => {
  const body = guideBody({
    action: "preference",
    expectedRevision: 1,
    difficulty: "easy",
  });
  for (
    const [outcome, error] of [
      ["conflict", "practice_guide_revision_conflict"],
      ["locked", "practice_guide_preference_locked"],
    ]
  ) {
    const { response, json } = await runGuide(body, {
      set_practice_guide_preference: [{
        data: { outcome, snapshot: { ...SNAPSHOT, revision: 9 } },
      }],
    });
    assertEquals([response.status, json], [
      409,
      { error, ...SNAPSHOT, revision: 9 },
    ]);
  }
});

Deno.test("版本不對、欄位不對、多了欄位都回 400，不呼叫 RPC", async () => {
  const claim = { action: "claim", cue: "hint", requestId: "r" };
  const ack = { action: "ack", cue: "hint", claimToken: TOKEN };
  const preference = {
    action: "preference",
    expectedRevision: 1,
    difficulty: "easy",
  };
  const invalid = "invalid_practice_guide_request";
  const version = "unsupported_practice_guide_version";
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ guideVersion: 2 }, version],
    [{ guideVersion: "1" }, version],
    [{ guideVersion: undefined }, version],
    [{ action: "reset" }, invalid],
    [{ action: "toString" }, invalid],
    [{ action: undefined }, invalid],
    // 別人的 id、自己宣告成功、對話內容、任意欄位都不收。
    [{ userId: "user-2" }, invalid],
    [{ p_user_id: "user-2" }, invalid],
    [{ hasSuccessfulChat: true }, invalid],
    [{ hasUsedHint: true }, invalid],
    [{ turns: [{ role: "user", text: "hi" }] }, invalid],
    [{ step: "done" }, invalid],
    [{ action: "advance" }, invalid],
    [{ action: "advance", step: "setup" }, invalid],
    [{ action: "advance", step: "start", cue: "hint" }, invalid],
    [{ ...preference, difficulty: undefined }, invalid],
    [{ ...preference, difficulty: "hard" }, invalid],
    [{ ...preference, difficulty: null }, invalid],
    [{ ...preference, practiceMode: "Beginner" }, invalid],
    [{ ...preference, expectedRevision: 0 }, invalid],
    [{ ...preference, expectedRevision: 1.5 }, invalid],
    [{ ...preference, expectedRevision: "1" }, invalid],
    [{ ...claim, cue: "sydney" }, invalid],
    [{ ...claim, requestId: "" }, invalid],
    [{ ...claim, requestId: "a b" }, invalid],
    [{ ...claim, requestId: "a".repeat(65) }, invalid],
    [{ ...claim, leaseSeconds: 9999 }, invalid],
    [{ ...ack, claimToken: "not-a-token" }, invalid],
    [{ ...ack, claimToken: undefined }, invalid],
  ];
  for (const [body, error] of cases) {
    const { state, response, json } = await runGuide(guideBody(body));
    assertEquals(
      [response.status, json],
      [400, { error }],
      JSON.stringify(body),
    );
    assertEquals(state.rpcCalls, []);
  }
});

Deno.test("讀不到就回 503 可重試，不拿空白快照假裝成功，log 不留 token 與完整 id", async () => {
  const userId = "11111111-2222-4333-8444-555555555555";
  const bad: Array<{ data?: unknown; error?: string }> = [
    { error: `PGRST202 ${userId}` },
    { data: null },
    { data: true },
    { data: [] },
    { data: { outcome: "ok" } },
    { data: { outcome: "ok", snapshot: {} } },
    { data: { outcome: "ok", snapshot: { ...SNAPSHOT, hasUsedHint: null } } },
    { data: { outcome: "ok", snapshot: { ...SNAPSHOT, cohort: "other" } } },
    { data: { outcome: "conflict", snapshot: SNAPSHOT } },
    { data: { outcome: "later", snapshot: SNAPSHOT } },
    // claim 專屬：沒有 granted，或說拿到了卻沒有 token。
    ok(),
    ok({ granted: true }),
  ];
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => lines.push(line);
  try {
    for (const result of bad) {
      const { response, json, state } = await run(
        {
          env: ON,
          user: { id: userId },
          rpc: { claim_practice_guide_cue: [result] },
        },
        guideBody({
          action: "claim",
          cue: "hint",
          requestId: "secret-request",
        }),
      );
      assertEquals([response.status, json], [
        503,
        { error: "practice_guide_unavailable", retryable: true },
      ], JSON.stringify(result));
      assertNoSideEffects(state);
    }
  } finally {
    console.warn = original;
  }
  assertEquals(lines.length, bad.length);
  const logged = lines.join("\n");
  assert(logged.includes("practice_guide_failed"));
  for (const secret of [userId, "secret-request", TOKEN, "user@example.com"]) {
    assert(!logged.includes(secret), secret);
  }
});

Deno.test("開關開著不影響舊請求：一般聊天的呼叫順序與回應一樣", async () => {
  const options = {
    sub: subscription(),
    ledger: ledger(),
    deepSeekReplies: ["嗨"],
  };
  const [before, after] = [
    await run(options, chatBody()),
    await run({ ...options, env: ON }, chatBody()),
  ];
  assertEquals(after.response.status, before.response.status);
  assertEquals(after.json, before.json);
  assertEquals(after.state.events, before.state.events);
  assert(!after.state.events.some((event) => event.includes("practice_guide")));
});
