import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  chatBody,
  ledger,
  NOW,
  run,
  subscription,
} from "./handler_test_fake.ts";
import {
  evaluatePracticeFreeTrial,
  isPracticeFreeTrialEnforced,
  practiceFreeTrialBlockFromError,
} from "./free_trial.ts";

const TODAY = "2026-06-28T01:00:00.000Z";
const YESTERDAY = "2026-06-27T23:59:59.000Z";
const FLAG = "PRACTICE_FREE_TRIAL_ENFORCED";

async function withFlag<T>(value: string | null, body: () => Promise<T>) {
  const previous = Deno.env.get(FLAG);
  if (value === null) Deno.env.delete(FLAG);
  else Deno.env.set(FLAG, value);
  try {
    return await body();
  } finally {
    if (previous === undefined) Deno.env.delete(FLAG);
    else Deno.env.set(FLAG, previous);
  }
}

const usedNames = (state: { rpcCalls: { fn: string }[] }) =>
  state.rpcCalls.map((call) => call.fn);

Deno.test("開關只認 true", () => {
  assertEquals(isPracticeFreeTrialEnforced("true"), true);
  for (const value of [undefined, "", "TRUE", "1", "false"]) {
    assertEquals(isPracticeFreeTrialEnforced(value), false);
  }
});

Deno.test("場次計算：一天 3 場、總共 6 場、總數先判", () => {
  const empty = evaluatePracticeFreeTrial([], NOW);
  assertEquals(
    [empty.remaining, empty.remainingToday, empty.blocked],
    [6, 3, null],
  );
  assertEquals(empty.nextResetAt, "2026-06-29T00:00:00.000Z");

  const third = evaluatePracticeFreeTrial([TODAY, TODAY, TODAY], NOW);
  assertEquals(
    [third.remaining, third.remainingToday, third.blocked],
    [3, 0, "daily"],
  );

  const yesterday = evaluatePracticeFreeTrial(
    [YESTERDAY, YESTERDAY, YESTERDAY],
    NOW,
  );
  assertEquals(
    [yesterday.usedToday, yesterday.remainingToday, yesterday.blocked],
    [0, 3, null],
  );

  const five = evaluatePracticeFreeTrial(
    [YESTERDAY, YESTERDAY, YESTERDAY, YESTERDAY, TODAY],
    NOW,
  );
  assertEquals([five.remaining, five.remainingToday], [1, 1]);

  const done = evaluatePracticeFreeTrial(
    Array.from({ length: 6 }, () => TODAY),
    NOW,
  );
  assertEquals([done.remaining, done.blocked], [0, "total"]);
});

Deno.test("RPC 錯誤字串對應到擋下類型", () => {
  assertEquals(
    practiceFreeTrialBlockFromError("PRACTICE_FREE_TRIAL_TOTAL_USED"),
    "total",
  );
  assertEquals(
    practiceFreeTrialBlockFromError("x PRACTICE_FREE_TRIAL_DAILY_USED y"),
    "daily",
  );
  assertEquals(practiceFreeTrialBlockFromError("other"), null);
});

Deno.test("開關關閉：Free 走原本的扣費 RPC，不讀場次", async () => {
  const { response, state } = await withFlag(null, () =>
    run({
      sub: subscription({ tier: "free" }),
      ledger: null,
      freeTrialCountedAt: [TODAY, TODAY, TODAY, TODAY, TODAY, TODAY],
    }, chatBody()));
  assertEquals(response.status, 200);
  assert(usedNames(state).includes("commit_practice_chat_turn"));
  assert(!usedNames(state).includes("commit_practice_chat_free_trial_turn"));
});

Deno.test("開關打開：Free 新場走試玩 RPC 並帶上限", async () => {
  const { response, state } = await withFlag(
    "true",
    () =>
      run({ sub: subscription({ tier: "free" }), ledger: null }, chatBody()),
  );
  assertEquals(response.status, 200);
  const call = state.rpcCalls.find((item) =>
    item.fn === "commit_practice_chat_free_trial_turn"
  );
  assert(call);
  assertEquals(call.params.p_total_limit, 6);
  assertEquals(call.params.p_daily_limit, 3);
  assert(!usedNames(state).includes("commit_practice_chat_turn"));
});

Deno.test("開關打開：付費方案不受影響", async () => {
  const { response, state } = await withFlag("true", () =>
    run({
      sub: subscription({ tier: "starter" }),
      ledger: null,
      freeTrialCountedAt: [TODAY, TODAY, TODAY, TODAY, TODAY, TODAY],
    }, chatBody()));
  assertEquals(response.status, 200);
  assert(usedNames(state).includes("commit_practice_chat_turn"));
  assert(!usedNames(state).includes("commit_practice_chat_free_trial_turn"));
});

Deno.test("今天 3 場用完：呼叫模型前就回 429，額度還有也一樣", async () => {
  const { response, json, state } = await withFlag("true", () =>
    run({
      sub: subscription({
        tier: "free",
        monthly_messages_used: 0,
        daily_messages_used: 0,
      }),
      ledger: null,
      freeTrialCountedAt: [TODAY, TODAY, TODAY],
    }, chatBody()));
  assertEquals(response.status, 429);
  assertEquals(json.code, "PRACTICE_FREE_TRIAL_DAILY_USED");
  assertEquals(json.nextResetAt, "2026-06-29T00:00:00.000Z");
  assertEquals(state.deepSeekCalls.length, 0);
  assert(!usedNames(state).some((name) => name.startsWith("commit_")));
  // 場次只數這個帳號、已經算進試玩的場（替身記下的查詢條件，#179）。
  assertEquals(
    state.selects.filter((s) => s.columns === "free_trial_counted_at"),
    [{
      table: "practice_chat_sessions",
      columns: "free_trial_counted_at",
      filters: [
        ["user_id", "user-1"],
        ["free_trial_counted_at", { not: "is", value: null }],
      ],
    }],
  );
});

Deno.test("6 場用完：回總數用完", async () => {
  const { response, json, state } = await withFlag("true", () =>
    run({
      sub: subscription({ tier: "free" }),
      ledger: null,
      freeTrialCountedAt: Array.from({ length: 6 }, () => YESTERDAY),
    }, chatBody()));
  assertEquals(response.status, 429);
  assertEquals(json.code, "PRACTICE_FREE_TRIAL_TOTAL_USED");
  assertEquals(state.deepSeekCalls.length, 0);
});

Deno.test("場次用完時，接回已開始的那一場不擋", async () => {
  const { response } = await withFlag("true", () =>
    run({
      sub: subscription({ tier: "free" }),
      ledger: ledger({ ai_count: 2, charged: true }),
      freeTrialCountedAt: Array.from({ length: 6 }, () => TODAY),
    }, chatBody()));
  assertEquals(response.status, 200);
});

Deno.test("預判讀取失敗時放行，交給 RPC 判定", async () => {
  const { response, state } = await withFlag("true", () =>
    run({
      sub: subscription({ tier: "free" }),
      ledger: null,
      freeTrialReadError: "boom",
    }, chatBody()));
  assertEquals(response.status, 200);
  assert(usedNames(state).includes("commit_practice_chat_free_trial_turn"));
});

Deno.test("同時開場被 RPC 擋下：回 429 而不是 500", async () => {
  const { response, json } = await withFlag("true", () =>
    run({
      sub: subscription({ tier: "free" }),
      ledger: null,
      rpc: {
        commit_practice_chat_free_trial_turn: [{
          error: "PRACTICE_FREE_TRIAL_DAILY_USED",
        }],
      },
    }, chatBody()));
  assertEquals(response.status, 429);
  assertEquals(json.code, "PRACTICE_FREE_TRIAL_DAILY_USED");
});

Deno.test("查場次狀態：Free 回實際用量，開關關閉時 enforced 為 false", async () => {
  const body = { mode: "practice_free_trial_status" };
  const options = {
    sub: subscription({ tier: "free" }),
    freeTrialCountedAt: [TODAY],
  };
  const on = await withFlag("true", () => run(options, body));
  assertEquals(on.response.status, 200);
  assertEquals(
    [
      on.json.enforced,
      on.json.used,
      on.json.remaining,
      on.json.remainingToday,
    ],
    [true, 1, 5, 2],
  );
  const off = await withFlag(null, () => run(options, body));
  assertEquals(off.json.enforced, false);
  const paid = await withFlag(
    "true",
    () => run({ ...options, sub: subscription({ tier: "essential" }) }, body),
  );
  assertEquals(paid.json.enforced, false);
});

Deno.test("同一場重送：另一個請求先結算了，不能被擋成試玩用完", async () => {
  const charged = ledger({ ai_count: 1, charged: true });
  const { response } = await withFlag("true", () =>
    run({
      sub: subscription({ tier: "free" }),
      ledger: charged,
      ledgerSequence: [null, charged],
      freeTrialCountedAt: [TODAY, TODAY, TODAY],
    }, chatBody()));
  assertEquals(response.status, 200);
});

Deno.test("重讀後這一場仍未結算：維持擋下", async () => {
  const { response, json } = await withFlag("true", () =>
    run({
      sub: subscription({ tier: "free" }),
      ledger: null,
      ledgerSequence: [null, null],
      freeTrialCountedAt: [TODAY, TODAY, TODAY],
    }, chatBody()));
  assertEquals(response.status, 429);
  assertEquals(json.code, "PRACTICE_FREE_TRIAL_DAILY_USED");
});
