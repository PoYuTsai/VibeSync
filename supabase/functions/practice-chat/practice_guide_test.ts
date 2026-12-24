// mode "practice_guide"（首局引導的帳號進度）：開關、身分、輸入檢查、RPC 對應與錯誤回應。
// 資料庫的規則在 practice_guide_migration_postgres_test.ts。
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  chatBody,
  debriefBody,
  type FakeOptions,
  type FakeState,
  hintBody,
  ledger,
  makeFake,
  makeRequest,
  run,
  subscription,
} from "./handler_test_fake.ts";
import {
  isPracticeGuideEnabled,
  PRACTICE_GUIDE_CUE_LEASE_SECONDS,
  practiceGuideEnsureWaitMs,
  startPracticeGuideProgress,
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

const COMMIT = "rpc:commit_practice_chat_turn";
const ENSURE = "rpc:sync_practice_guide";

function chatOptions(overrides: FakeOptions = {}): FakeOptions {
  return {
    sub: subscription(),
    ledger: ledger(),
    deepSeekReplies: ["嗨"],
    ...overrides,
  };
}

Deno.test("一場的第一則：入帳之前先建好帳號進度那一列；回應跟開關關著時一樣", async () => {
  // 新的一場在帳本裡還沒有列，和只建了列、還沒有回覆的，都算第一則。
  for (const row of [null, ledger()]) {
    const off = await run(chatOptions({ ledger: row }), chatBody());
    const on = await run(chatOptions({ ledger: row, env: ON }), chatBody());
    assertEquals(on.response.status, 200);
    assertEquals([on.response.status, on.json], [
      off.response.status,
      off.json,
    ]);
    assert(!off.state.events.includes(ENSURE));
    assertEquals(
      on.state.events.filter((event) => event !== ENSURE),
      off.state.events,
    );
    assertEquals(
      on.state.rpcCalls.filter(({ fn }) => fn === "sync_practice_guide"),
      [{ fn: "sync_practice_guide", params: { p_user_id: "user-1" } }],
    );
    assert(
      on.state.events.indexOf(ENSURE) < on.state.events.indexOf(COMMIT),
    );
  }
});

Deno.test("第一則：等那一列真的建好才入帳", async () => {
  let committedEarly: boolean | undefined;
  const { handler, state } = makeFake(chatOptions({
    env: ON,
    rpc: {
      sync_practice_guide: [{
        ...ok(),
        waitFor: async () => {
          // 讓模型那邊先跑完：沒有等的話，這時已經入帳了。
          await new Promise((resolve) => setTimeout(resolve, 100));
          assert(state.events.includes("deepseek"));
          committedEarly = state.events.includes(COMMIT);
        },
      }],
    },
  }));
  const response = await handler(makeRequest(chatBody()));
  await response.body?.cancel();
  assertEquals(response.status, 200);
  assertEquals(committedEarly, false);
  assert(state.events.includes(COMMIT));
});

Deno.test("免費試用的第一則也先建好，才走免費入帳", async () => {
  // 這個開關 handler 直接讀 Deno.env，不走注入的 getEnv。
  const flag = "PRACTICE_FREE_TRIAL_ENFORCED";
  const previous = Deno.env.get(flag);
  Deno.env.set(flag, "true");
  try {
    const { state, response } = await run(
      chatOptions({
        env: ON,
        sub: subscription({ tier: "free" }),
        ledger: null,
      }),
      chatBody(),
    );
    assertEquals(response.status, 200);
    const commit = state.events.indexOf(
      "rpc:commit_practice_chat_free_trial_turn",
    );
    const ensure = state.events.indexOf(ENSURE);
    assert(ensure >= 0 && ensure < commit);
    assert(!state.events.includes(COMMIT));
  } finally {
    if (previous === undefined) Deno.env.delete(flag);
    else Deno.env.set(flag, previous);
  }
});

Deno.test("同一場的後面幾則、提示、拆解：不多問，呼叫順序與回應一樣", async () => {
  const cases: Array<[Record<string, unknown>, FakeOptions]> = [
    [chatBody(), { ledger: ledger({ ai_count: 1, charged: true }) }],
    [hintBody(), {
      ledger: ledger({ ai_count: 0, practice_mode: "beginner" }),
    }],
    [debriefBody(), { ledger: ledger({ ai_count: 0 }) }],
  ];
  for (const [body, extra] of cases) {
    const off = await run(chatOptions(extra), body);
    const on = await run(chatOptions({ ...extra, env: ON }), body);
    assertEquals([on.response.status, on.json], [
      off.response.status,
      off.json,
    ]);
    assertEquals(on.state.events, off.state.events);
    assert(!on.state.events.includes(ENSURE));
  }
});

Deno.test("建不成、一直沒回：聊天照常入帳、回應一樣，只記一行不含完整 id 的 log", async () => {
  const userId = "11111111-2222-4333-8444-555555555555";
  const options = (extra: FakeOptions = {}) =>
    chatOptions({ user: { id: userId }, ...extra });
  const off = await run(options(), chatBody());
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => lines.push(line);
  try {
    for (
      const result of [
        { error: `PGRST202 ${userId}` },
        { neverResolves: true },
      ]
    ) {
      const startedAt = performance.now();
      const on = await run(
        options({ env: ON, rpc: { sync_practice_guide: [result] } }),
        chatBody(),
      );
      // 模型馬上回：一直沒回的那次只多等 0.3 秒，不是 1.5 秒。
      assert(performance.now() - startedAt < 1000);
      assertEquals([on.response.status, on.json], [200, off.json]);
      assert(on.state.events.includes(COMMIT));
    }
  } finally {
    console.warn = original;
  }
  const failures = lines.filter((line) =>
    line.includes("practice_guide_ensure_failed")
  );
  assertEquals(failures.length, 2);
  assert(failures[1].includes("timeout"));
  assert(!failures.join("\n").includes(userId));
});

Deno.test("一直建不好時多等多久：回覆好了之後 0.3 秒，開始建超過 1.5 秒就不等", () => {
  assertEquals(
    [0, 400, 1200, 1300, 1500, 5000].map(practiceGuideEnsureWaitMs),
    [300, 300, 300, 200, 0, 0],
  );
});

Deno.test("早就建好的不多等，也不記 log；RPC 直接丟例外不往外丟", async () => {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => lines.push(line);
  const start = (rpc: () => Promise<{ data: null; error: null }>) =>
    startPracticeGuideProgress({ supabase: { rpc }, userId: "user-1" });
  try {
    const ready = start(() => Promise.resolve({ data: null, error: null }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    let done = false;
    ready().then(() => done = true);
    // 只讓已經排好的工作跑完，計時器還沒到。
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert(done);
    assertEquals(lines, []);

    await start(() => {
      throw new Error("boom");
    })();
    assertEquals(lines.length, 1);
  } finally {
    console.warn = original;
  }
});
