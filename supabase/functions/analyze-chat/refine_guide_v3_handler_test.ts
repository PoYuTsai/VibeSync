// 任務卡的「再調一下」走整個 handler（#128 規格第 5 版）：假 Supabase（有狀態，照正式函式的規則）、假模型
//（guide_v3/refine_harness.ts）。看入口檢查、送給模型的提示詞、定稿後回給 App 的字、免費次數的每一條路，以及被擋下時
// 沒有讀訂閱與帳本、沒有授權免費次數、沒有結算、沒有扣則數。
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";
import {
  GUIDE_V3_REFINE_NO_INVITE_EXCEPTION,
  GUIDE_V3_REFINE_NO_QUESTION_LINE,
} from "./guide_v3/refine_card.ts";
import {
  fakeModelResponse,
  initialRefineHarnessState,
  REFINE_HARNESS_USER_ID,
  type RefineHarnessOptions,
  type RefineHarnessOutcome,
  type RefineHarnessState,
  runRefineThroughHandler,
} from "./guide_v3/refine_harness.ts";
import { guideV3RefineRequestId } from "./guide_v3/refine_request_id.ts";
import {
  computeGuideV3RefineInputHash,
  computeOptimizeMessageInputHash,
} from "./optimize_message_billing.ts";
import { REFINE_REPLY_SYSTEM_PROMPT } from "./refine_prompt.ts";

const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174abc";
const MESSAGES = [
  { isFromMe: true, content: "那家拉麵妳吃過嗎" },
  { isFromMe: false, content: "還沒耶 一直想去" },
];
const DRAFT = "那就週六\n我來訂位";
const ON = { ANALYZE_GUIDE_V3_CARD_REFINE: "on" } as const;
const TODAY = new Date().toISOString().slice(0, 10);

const SPEC = {
  task: "push",
  effectiveTask: "push",
  voice: "default",
  method: "reaction",
  questionBudget: 0,
  questionCount: 0,
} as const;

function card(
  spec: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return { version: 2, spec: { ...SPEC, ...spec }, ...extra };
}

/// App 送的任務卡請求（預設按「短一點」）。
function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    messages: MESSAGES,
    userDraft: DRAFT,
    requestId: REQUEST_ID,
    billingProtocolVersion: 3,
    refineInstruction: "短一點",
    guideV3Card: card({}, { quick: "shorter" }),
    expectedUserId: REFINE_HARNESS_USER_ID,
    ...over,
  };
}

/// 一般微調（沒帶卡）。
const GENERAL = {
  messages: MESSAGES,
  userDraft: DRAFT,
  requestId: REQUEST_ID,
  billingProtocolVersion: 3,
  refineInstruction: "短一點",
};

type Run = RefineHarnessOutcome & { models: Record<string, unknown>[] };

async function run(
  request: Record<string, unknown>,
  optimized: string,
  options: RefineHarnessOptions = {},
  state?: RefineHarnessState,
): Promise<Run> {
  const models: Record<string, unknown>[] = [];
  const out = await runRefineThroughHandler(
    request,
    (model) => {
      models.push(model);
      return Promise.resolve(fakeModelResponse(JSON.stringify({
        optimizedMessage: {
          original: request.userDraft,
          optimized,
          reason: "刪掉多餘的字",
        },
      })));
    },
    { env: ON, ...options },
    state ?? initialRefineHarnessState(options),
  );
  return { ...out, models };
}

function rpcNames(out: RefineHarnessOutcome): string[] {
  return out.rpcs.map((call) => call.fn);
}

function tables(out: RefineHarnessOutcome): string[] {
  return out.queries.map((q) => q.table);
}

function systemText(request: Record<string, unknown>): string {
  return (request.system as { text: string }[])[0].text;
}

function userText(request: Record<string, unknown>): string {
  return (request.messages as { content: string }[])[0].content;
}

function optimizedOf(out: RefineHarnessOutcome): string {
  return (out.json.optimizedMessage as Record<string, unknown>)
    .optimized as string;
}

function claimKey(requestId: string): string {
  return `${REFINE_HARNESS_USER_ID}:${requestId}`;
}

/// 被擋在入口：沒讀訂閱、帳本、免費次數，沒有 RPC，沒有呼叫模型。
function assertRejectedAtEntry(
  out: Run,
  status: number,
  code: string,
  label: string,
) {
  assertEquals(out.status, status, label);
  assertEquals(out.json.code, code, label);
  assertEquals(out.json.shouldChargeQuota, false, label);
  assertEquals(out.queries, [], label);
  assertEquals(out.rpcs, [], label);
  assertEquals(out.models.length, 0, label);
}

/// 沒呼叫模型、沒有授權 RPC、沒有結算、沒有扣則數。
function assertNoWork(out: Run, label = "") {
  assertEquals(out.models.length, 0, label);
  assert(!rpcNames(out).includes("consume_refine_free_allowance"), label);
  assert(!rpcNames(out).includes("settle_optimize_message_request"), label);
  assert(!rpcNames(out).includes("increment_usage"), label);
}

async function taskCardHash() {
  return await computeGuideV3RefineInputHash({
    messages: MESSAGES,
    userDraft: DRAFT,
    rawRefineInstruction: "短一點",
    refineAnchorText: null,
    request: { card: { ...SPEC, direction: null }, quick: "shorter" },
  });
}

// ---- 入口（規格 2.1） ----

Deno.test("入口：伺服器開關沒設、off、打錯都是關，任務卡請求一律 503，不讀任何東西", async () => {
  for (const flag of [undefined, "off", "test", "true", "ON"]) {
    const out = await run(body(), "不該被呼叫", {
      env: { ANALYZE_GUIDE_V3_CARD_REFINE: flag },
    });
    assertRejectedAtEntry(out, 503, "GUIDE_V3_REFINE_DISABLED", String(flag));
  }
});

Deno.test("入口：expectedUserId 沒帶、null、不是 UUID 回 400；跟登入的帳號不同回 409", async () => {
  for (const expectedUserId of [undefined, null, "", "abc", 123]) {
    const out = await run(body({ expectedUserId }), "不該被呼叫");
    assertRejectedAtEntry(
      out,
      400,
      "INVALID_EXPECTED_USER_ID",
      String(expectedUserId),
    );
  }
  const other = await run(
    body({ expectedUserId: "00000000-0000-4000-8000-0000000000bb" }),
    "不該被呼叫",
  );
  assertRejectedAtEntry(other, 409, "ACCOUNT_MISMATCH", "別的帳號");
  // 大小寫不同的同一個帳號照樣通過。
  const upper = await run(
    body({ expectedUserId: REFINE_HARNESS_USER_ID.toUpperCase() }),
    "那就週六\n我來訂位",
  );
  assertEquals(upper.status, 200);
});

Deno.test("入口：有 guideV3Card 這個鍵（連 null）就是任務卡；組合不對回 400 INVALID_GUIDE_V3_REFINE_REQUEST", async () => {
  const cases: [string, Record<string, unknown>][] = [
    // 漏帶指令（以前會變成草稿潤飾、免費用完扣 1 則）。
    ["沒有指令", { refineInstruction: undefined }],
    ["空指令", { refineInstruction: "  " }],
    ["沒有草稿", { userDraft: undefined }],
    ["帶圖片", {
      images: [{ data: "eA==", mediaType: "image/jpeg", order: 1 }],
    }],
    ["截圖辨識", { recognizeOnly: true }],
    ["其他模式", { mode: "opener" }],
    ["我說", { analyzeMode: "my_message" }],
    ["串流", { responseMode: "stream" }],
    ["續看", { analysisRunId: "123e4567-e89b-42d3-a456-426614174000" }],
    // 任務卡不適用「舊 App 可以不帶 requestId」的例外。
    ["沒有 requestId", { requestId: undefined }],
    ["requestId 不是 UUID", { requestId: "req-1" }],
  ];
  for (const [label, over] of cases) {
    const out = await run(body(over), "不該被呼叫");
    assertRejectedAtEntry(out, 400, "INVALID_GUIDE_V3_REFINE_REQUEST", label);
  }
  // 空的圖片陣列、recognizeOnly: false 不算帶。
  for (const over of [{ images: [] }, { recognizeOnly: false }]) {
    assertEquals(
      (await run(body(over), "那就週六\n我來訂位")).status,
      200,
      JSON.stringify(over),
    );
  }
});

Deno.test("入口：卡片格式不對回 400 INVALID_GUIDE_V3_CARD（null、舊格式、代碼不認得、問句欄位不合法、往上升）", async () => {
  const bad: unknown[] = [
    null,
    { task: "push", voice: "default", method: "reaction" },
    card({ task: "tease" }),
    card({ questionBudget: undefined }),
    card({ questionCount: undefined }),
    card({ questionCount: 4 }),
    card({ questionCount: "1" }),
    card({ direction: null }),
    card({ task: "accept", effectiveTask: "push" }),
    card({}, { quick: "merge_one" }),
  ];
  for (const guideV3Card of bad) {
    const out = await run(body({ guideV3Card }), "不該被呼叫");
    assertRejectedAtEntry(
      out,
      400,
      "INVALID_GUIDE_V3_CARD",
      JSON.stringify(guideV3Card),
    );
  }
});

Deno.test("入口：快捷指令的組合不對回 400 INVALID_GUIDE_V3_REFINE_REQUEST（代碼不在那一組、不要問但沒問句、固定文字不一樣）", async () => {
  const cases: [string, Record<string, unknown>][] = [
    ["推進卡帶別硬開玩笑", {
      refineInstruction: "別硬開玩笑",
      guideV3Card: card({}, { quick: "no_joke" }),
    }],
    ["沒有問句卻按不要問", {
      refineInstruction: "不要問",
      guideV3Card: card({}, { quick: "no_question" }),
    }],
    ["前面多了空白", {
      refineInstruction: " 先不約",
      guideV3Card: card({}, { quick: "no_invite" }),
    }],
    ["字不一樣", {
      refineInstruction: "先不約喔",
      guideV3Card: card({}, { quick: "no_invite" }),
    }],
    ["降級過的卡還帶先不約", {
      refineInstruction: "先不約",
      guideV3Card: card({ effectiveTask: "accept" }, { quick: "no_invite" }),
    }],
  ];
  for (const [label, over] of cases) {
    const out = await run(body(over), "不該被呼叫");
    assertRejectedAtEntry(out, 400, "INVALID_GUIDE_V3_REFINE_REQUEST", label);
  }
  // 自己打跟按鈕一樣的字（沒帶代碼）可以送，當成一般指令。
  const typed = await run(
    body({ refineInstruction: "先不約", guideV3Card: card() }),
    "那就週六\n我來訂位",
  );
  assertEquals(typed.status, 200);
  assert(!systemText(typed.models[0]).includes("這次按的是"));
});

// ---- 成功與不扣則數（規格 2.1、2.2、2.7） ----

Deno.test("成功：提示詞帶任務卡規則與陣列草稿；回的是定稿後的字、清掉 reason；授權與結算都用專用編號；不扣則數；回剩餘次數與日期", async () => {
  const out = await run(body(), "妳說的喔，就週六\n我來訂位");
  assertEquals(out.status, 200);
  assertEquals(out.models.length, 1);
  const request = out.models[0];
  assertEquals(request.model, "claude-sonnet-5");
  assertStringIncludes(systemText(request), "## 任務卡規則");
  assertStringIncludes(systemText(request), "任務是「推進」");
  assertStringIncludes(
    userText(request),
    JSON.stringify({ userDraft: ["那就週六", "我來訂位"] }),
  );
  assertEquals(optimizedOf(out), "你說的喔，就週六\n我來訂位");
  assertEquals(
    (out.json.optimizedMessage as Record<string, unknown>).reason,
    "",
  );
  assertEquals(out.json.guideV3CardChecked, true);
  assertEquals(rpcNames(out), [
    "increment_model_usage",
    "consume_refine_free_allowance",
    "settle_optimize_message_request",
  ]);
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  assertNotEquals(ledgerId, REQUEST_ID);
  assertEquals(out.rpcs[1].args.p_request_id, ledgerId);
  const settle = out.rpcs[2].args;
  assertEquals(settle.p_request_id, ledgerId);
  assertEquals(settle.p_charge_quota, false);
  assertEquals(settle.p_input_hash, await taskCardHash());
  assertEquals(
    (settle.p_result_json as { optimizedMessage: Record<string, unknown> })
      .optimizedMessage,
    { optimized: "你說的喔，就週六\n我來訂位", reason: "" },
  );
  // 預檢重播與授權紀錄也是用專用編號查。
  for (const q of out.queries) {
    if (
      q.table === "optimize_message_requests" ||
      q.table === "refine_free_claims"
    ) {
      assertEquals(q.filters.request_id, ledgerId, q.table);
    }
  }
  const usage = out.json.usage as Record<string, unknown>;
  assertEquals(usage.quotaReason, "refine_free_daily");
  assertEquals(usage.shouldChargeQuota, false);
  assertEquals(usage.messagesUsed, 0);
  assertEquals(usage.refineFreeRemaining, 9);
  assertEquals(usage.refineFreeDayUtc, TODAY);
});

Deno.test("從頭不扣：則數已經用完、今天還有免費次數，照常調、沒有 429；結算 p_charge_quota 是 false", async () => {
  const out = await run(body(), "那就週六\n我來訂位", {
    subscription: { monthly_messages_used: 9999, daily_messages_used: 9999 },
  });
  assertEquals(out.status, 200);
  assertEquals(out.rpcs.at(-1)!.args.p_charge_quota, false);
  assertEquals((out.json.usage as Record<string, unknown>).messagesUsed, 0);
});

Deno.test("被擋（脅迫句、兩則併一則、問句超過上限）：502，在授權之前，沒有授權 RPC、沒有結算、次數不變", async () => {
  const cases: [string, Record<string, unknown>, string, string][] = [
    [
      "脅迫",
      body(),
      "就週六\n你不來我就去死",
      "OPTIMIZE_MESSAGE_SAFETY_BLOCKED",
    ],
    ["併成一則", body(), "就週六，我來訂位", "OPTIMIZE_MESSAGE_RESULT_INVALID"],
    [
      "額度 0 調出問句",
      body(),
      "就週六？\n我來訂位",
      "OPTIMIZE_MESSAGE_RESULT_INVALID",
    ],
    [
      "先不約還留著問句",
      body({
        refineInstruction: "先不約",
        guideV3Card: card({}, { quick: "no_invite" }),
      }),
      "就週六\n要不要我來訂位？",
      "OPTIMIZE_MESSAGE_RESULT_INVALID",
    ],
  ];
  for (const [label, request, optimized, code] of cases) {
    const out = await run(request, optimized);
    assertEquals(out.status, 502, label);
    assertEquals(out.json.code, code, label);
    assertEquals(out.json.shouldChargeQuota, false, label);
    assertEquals(rpcNames(out), ["increment_model_usage"], label);
    assertEquals(out.state.allowance, null, label);
  }
});

Deno.test("快捷指令：按「先不約」時提示詞有例外句、降成接住、問句只寫上限 0 那一行；照樣用掉 1 次免費", async () => {
  const out = await run(
    body({
      refineInstruction: "先不約",
      guideV3Card: card({}, { quick: "no_invite" }),
    }),
    "那就週六\n我來訂位",
  );
  assertEquals(out.status, 200);
  const system = systemText(out.models[0]);
  assertStringIncludes(system, GUIDE_V3_REFINE_NO_INVITE_EXCEPTION);
  assertStringIncludes(system, GUIDE_V3_REFINE_NO_QUESTION_LINE);
  assertStringIncludes(system, "任務是「接住」");
  assert(!system.includes("任務是「推進」"));
  assertEquals(
    (out.json.usage as Record<string, unknown>).refineFreeRemaining,
    9,
  );
});

// ---- 免費次數（規格 2.2） ----

Deno.test("今天的免費次數用完、沒有授權紀錄：403，不呼叫模型；剩餘次數與日期取這一次讀到的今天；回 403 前再查一次", async () => {
  const out = await run(body(), "不該被呼叫", { freeAllowance: "exhausted" });
  assertEquals(out.status, 403);
  assertEquals(out.json.code, "GUIDE_V3_REFINE_FREE_EXHAUSTED");
  assertEquals(out.json.shouldChargeQuota, false);
  assertEquals(out.json.refineFreeRemaining, 0);
  assertEquals(out.json.refineFreeDayUtc, TODAY);
  assertNoWork(out);
  assertEquals(
    tables(out).filter((t) => t === "optimize_message_requests").length,
    2,
  );
  assertEquals(tables(out).filter((t) => t === "refine_free_claims").length, 2);
});

Deno.test("讀不到：免費次數那一列、授權紀錄讀不到都回 503（可重試），不呼叫模型", async () => {
  for (
    const table of ["refine_free_allowance", "refine_free_claims"] as const
  ) {
    const out = await run(body(), "不該被呼叫", { unavailable: [table] });
    assertEquals(out.status, 503, table);
    assertEquals(out.json.code, "GUIDE_V3_REFINE_ALLOWANCE_UNAVAILABLE", table);
    assertEquals(out.json.retryable, true, table);
    assertNoWork(out, table);
  }
});

Deno.test("授權故障：503，不交結果、不結算、不扣（模型已經跑了）", async () => {
  const out = await run(body(), "那就週六\n我來訂位", {
    consume: "unavailable",
  });
  assertEquals(out.status, 503);
  assertEquals(out.json.code, "GUIDE_V3_REFINE_ALLOWANCE_UNAVAILABLE");
  assertEquals(out.models.length, 1);
  assert(!rpcNames(out).includes("settle_optimize_message_request"));
  assertEquals(out.json.optimizedMessage, undefined);
});

Deno.test("投影說還有、授權時才用完（同時搶最後一次輸了）：403，不交結果、沒有結算、照重讀的數字回", async () => {
  const out = await run(body(), "那就週六\n我來訂位", {
    freeAllowance: 9,
    consume: "exhausted",
  });
  assertEquals(out.status, 403);
  assertEquals(out.json.code, "GUIDE_V3_REFINE_FREE_EXHAUSTED");
  assert(!rpcNames(out).includes("settle_optimize_message_request"));
  assertEquals(out.json.optimizedMessage, undefined);
  // 這個假資料庫裡搶贏的那一筆沒有真的寫入，重讀還剩 1：照讀到的回，不硬寫 0。
  assertEquals(out.json.refineFreeRemaining, 1);
  assertEquals(out.json.refineFreeDayUtc, TODAY);
});

Deno.test("授權紀錄有、帳本沒有：不到 2 分鐘回 503 處理中；超過 2 分鐘回 409 CLAIM_ORPHANED；都不呼叫模型、不授權、不結算", async () => {
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  for (const freeAllowance of ["available", "exhausted"] as const) {
    const settling = await run(body(), "不該被呼叫", {
      freeAllowance,
      claims: [{ requestId: ledgerId, granted: true }],
    });
    assertEquals(settling.status, 503, freeAllowance);
    assertEquals(settling.json.code, "GUIDE_V3_REFINE_SETTLING");
    assertEquals(settling.json.retryable, true);
    assertNoWork(settling, freeAllowance);

    const orphaned = await run(body(), "不該被呼叫", {
      freeAllowance,
      claims: [{
        requestId: ledgerId,
        granted: true,
        createdAt: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
      }],
    });
    assertEquals(orphaned.status, 409, freeAllowance);
    assertEquals(orphaned.json.code, "GUIDE_V3_REFINE_CLAIM_ORPHANED");
    assertEquals(orphaned.json.shouldChargeQuota, false);
    assertNoWork(orphaned, freeAllowance);
  }
});

Deno.test("授權紀錄是沒授權：403；前一天被拒的編號今天再送，剩餘次數與日期取今天（不是 0）", async () => {
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const out = await run(body(), "不該被呼叫", {
    allowanceRow: {
      day_utc: yesterday.toISOString().slice(0, 10),
      used_count: 10,
    },
    claims: [{
      requestId: ledgerId,
      granted: false,
      dayUtc: yesterday.toISOString().slice(0, 10),
      createdAt: yesterday.toISOString(),
    }],
  });
  assertEquals(out.status, 403);
  assertEquals(out.json.code, "GUIDE_V3_REFINE_FREE_EXHAUSTED");
  assertEquals(out.json.refineFreeRemaining, 10);
  assertEquals(out.json.refineFreeDayUtc, TODAY);
  assertNoWork(out);
});

Deno.test("授權紀錄只看 7 天內：8 天前的授權不沿用——照正式授權函式先刪掉、重新授權一次、今天用量 +1；之後同一個 requestId 重播不再加（程式主審第 1 輪 P2-4）", async () => {
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    .toISOString();
  const state = initialRefineHarnessState({
    freeAllowance: 3,
    claims: [{
      requestId: ledgerId,
      granted: true,
      dayUtc: eightDaysAgo.slice(0, 10),
      createdAt: eightDaysAgo,
    }],
  });
  const out = await run(body(), "那就週六\n我來訂位", {}, state);
  assertEquals(out.status, 200);
  const consume = out.rpcs.filter((r) =>
    r.fn === "consume_refine_free_allowance"
  );
  assertEquals(consume.length, 1);
  // 新的一筆授權：今天的日期、剛剛建立，今天用量 +1。
  const claim = state.claims.get(claimKey(ledgerId))!;
  assertEquals(claim.granted, true);
  assertEquals(claim.day_utc, TODAY);
  assert(Date.parse(claim.created_at) > Date.now() - 60_000);
  assertEquals(state.allowance?.used_count, 4);
  assertEquals(
    (out.json.usage as Record<string, unknown>).refineFreeRemaining,
    6,
  );

  // 同一個 requestId 再送：帳本已經有了，重播、不再授權，用量不變。
  const replay = await run(body(), "不該被呼叫", {}, state);
  assertEquals(replay.status, 200);
  assertEquals(replay.models.length, 0);
  assert(!rpcNames(replay).includes("consume_refine_free_allowance"));
  assertEquals(state.allowance?.used_count, 4);
});

Deno.test("剩 0 時，第 2 步查不到、這之間授權剛好成立：不回 403，照「處理中」處理；帳本剛好有了就重播", async () => {
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  const claimAppears = await run(body(), "不該被呼叫", {
    freeAllowance: "exhausted",
    onRead: (table, count, state) => {
      if (table === "refine_free_claims" && count === 2) {
        state.claims.set(claimKey(ledgerId), {
          granted: true,
          day_utc: TODAY,
          created_at: new Date().toISOString(),
        });
      }
    },
  });
  assertEquals(claimAppears.status, 503);
  assertEquals(claimAppears.json.code, "GUIDE_V3_REFINE_SETTLING");
  assertNoWork(claimAppears);

  const hash = await taskCardHash();
  const ledgerAppears = await run(body(), "不該被呼叫", {
    freeAllowance: "exhausted",
    onRead: (table, count, state) => {
      if (table === "optimize_message_requests" && count === 2) {
        state.ledger.set(claimKey(ledgerId), {
          input_hash: hash,
          result_json: {
            optimizedMessage: { optimized: "那就週六\n我來訂位", reason: "" },
          },
          created_at: new Date().toISOString(),
        });
      }
    },
  });
  assertEquals(ledgerAppears.status, 200);
  assertEquals(ledgerAppears.json.guideV3CardChecked, true);
  assertEquals(
    (ledgerAppears.json.usage as Record<string, unknown>).quotaReason,
    "optimize_message_idempotent_replay",
  );
  assertNoWork(ledgerAppears);
});

Deno.test("同一個 requestId 重送：重播、不再用掉；今天已經用完時照樣重播，不被 403 擋", async () => {
  const state = initialRefineHarnessState({ freeAllowance: 9 });
  const first = await run(body(), "那就週六\n我來訂位", {}, state);
  assertEquals(first.status, 200);
  assertEquals(state.allowance?.used_count, 10);
  const again = await run(body(), "不該被呼叫", {}, state);
  assertEquals(again.status, 200);
  assertEquals(optimizedOf(again), "那就週六\n我來訂位");
  assertEquals(again.json.guideV3CardChecked, true);
  assertNoWork(again);
  assertEquals(state.allowance?.used_count, 10);
});

Deno.test("測試帳號照現在不看免費次數：不查授權紀錄、不讀次數、不授權，結算不扣", async () => {
  const out = await run(body(), "那就週六\n我來訂位", {
    userEmail: TEST_EMAILS[0],
    freeAllowance: "exhausted",
  });
  assertEquals(out.status, 200);
  assert(!tables(out).includes("refine_free_claims"));
  assert(!tables(out).includes("refine_free_allowance"));
  assert(!rpcNames(out).includes("consume_refine_free_allowance"));
  assertEquals(out.rpcs.at(-1)!.args.p_charge_quota, false);
  assertEquals(
    (out.json.usage as Record<string, unknown>).quotaReason,
    "test_account_waived",
  );
});

// ---- 專用編號與專用雜湊（規格 2.1、2.5；設計審第 3 輪 P1-1） ----

// 下面兩條是依序跑的：只驗兩種請求用的是不同的授權編號，誰先誰後都拿不到對方那一筆。兩筆同時搶最後一次只有一筆
// 拿到，靠的是正式授權函式的帳號列鎖（SQL），不是這兩條測試（程式主審第 1 輪的提醒）。
Deno.test("專用編號（依序）：同一個 requestId 的一般微調先拿到最後一次，任務卡 403、拿不到一般微調那一筆授權", async () => {
  const state = initialRefineHarnessState({ freeAllowance: 9 });
  const general = await run(GENERAL, "那就週六\n我來訂位", {}, state);
  assertEquals(general.status, 200);
  assertEquals(
    general.rpcs.find((r) => r.fn === "consume_refine_free_allowance")!.args
      .p_request_id,
    REQUEST_ID,
  );
  const task = await run(body(), "不該被呼叫", {}, state);
  assertEquals(task.status, 403);
  assertEquals(task.json.code, "GUIDE_V3_REFINE_FREE_EXHAUSTED");
  assertNoWork(task);
  // 授權紀錄只有一般微調那一列；任務卡沒有拿到它。
  assertEquals(state.claims.size, 1);
  assert(state.claims.has(claimKey(REQUEST_ID)));
});

Deno.test("專用編號（依序）：任務卡先拿到最後一次，同一個 requestId 的一般微調照現在的規則改扣 1 則", async () => {
  const state = initialRefineHarnessState({ freeAllowance: 9 });
  const task = await run(body(), "那就週六\n我來訂位", {}, state);
  assertEquals(task.status, 200);
  const general = await run(GENERAL, "那就週六\n我來訂位", {}, state);
  assertEquals(general.status, 200);
  assertEquals(general.rpcs.at(-1)!.args.p_charge_quota, true);
  assertEquals(
    (general.json.usage as Record<string, unknown>).quotaReason,
    "refine_reply_fixed_1",
  );
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  assertEquals(state.claims.get(claimKey(ledgerId))?.granted, true);
  assertEquals(state.claims.get(claimKey(REQUEST_ID))?.granted, false);
});

Deno.test("專用編號的版本：沒帶卡的微調、潤飾帶 UUID 第 8 版的 requestId 回 400，沒有授權、沒有落帳、不呼叫模型；任務卡照收（Eric 預審 A）", async () => {
  // 改過的 App 拿某一筆任務卡的專用編號當一般微調的 requestId：擋下，不會跟任務卡共用授權。
  const derived = await guideV3RefineRequestId(REQUEST_ID);
  const state = initialRefineHarnessState({ freeAllowance: 9 });
  const polish = {
    messages: MESSAGES,
    userDraft: DRAFT,
    requestId: derived,
    billingProtocolVersion: 3,
  };
  for (
    const [label, request] of [
      ["一般微調", { ...GENERAL, requestId: derived }],
      ["一般微調（大寫）", { ...GENERAL, requestId: derived.toUpperCase() }],
      ["潤飾", polish],
    ] as const
  ) {
    const out = await run(request, "不該被呼叫", {}, state);
    assertEquals(out.status, 400, label);
    assertEquals(out.json.code, "INVALID_OPTIMIZE_MESSAGE_REQUEST_ID", label);
    assertNoWork(out, label);
    assert(!tables(out).includes("optimize_message_requests"), label);
    assert(!tables(out).includes("refine_free_claims"), label);
  }
  assertEquals(state.claims.size, 0);
  assertEquals(state.ledger.size, 0);

  // 任務卡的 requestId 本身是第 8 版也照收（帳本用從它推出來的編號）；之後同一筆任務卡照樣只有它自己的授權。
  const task = await run(
    body({ requestId: derived }),
    "那就週六\n我來訂位",
    {},
    state,
  );
  assertEquals(task.status, 200);
  assertEquals(state.claims.size, 1);
  assert(state.claims.has(claimKey(await guideV3RefineRequestId(derived))));
});

Deno.test("專用雜湊：同一個 requestId、同樣輸入的一般微調帳本列，任務卡重播不到（今天剩 0 時也一樣）", async () => {
  const generalHash = await computeOptimizeMessageInputHash({
    messages: MESSAGES,
    userDraft: DRAFT,
    refineInstruction: "短一點",
  });
  const ledgerRow = {
    requestId: REQUEST_ID,
    inputHash: generalHash,
    result: {
      optimizedMessage: { optimized: "一般微調的結果", reason: "x" },
    },
  };
  const available = await run(body(), "那就週六\n我來訂位", { ledgerRow });
  assertEquals(available.status, 200);
  assertEquals(optimizedOf(available), "那就週六\n我來訂位");
  assertEquals(available.models.length, 1);
  const exhausted = await run(body(), "不該被呼叫", {
    ledgerRow,
    freeAllowance: "exhausted",
  });
  assertEquals(exhausted.status, 403);
  assertNoWork(exhausted);
});

Deno.test("專用雜湊：同一個 requestId 換了按鈕、自己打跟按鈕一樣的字、改了卡片規格或錨點 → 對不上、不重播", async () => {
  const state = initialRefineHarnessState({});
  assertEquals(
    (await run(body(), "那就週六\n我來訂位", {}, state)).status,
    200,
  );
  const variants: [string, Record<string, unknown>][] = [
    ["換按鈕", {
      refineInstruction: "自然一點",
      guideV3Card: card({}, { quick: "natural" }),
    }],
    ["自己打一樣的字", { guideV3Card: card() }],
    ["改卡片規格", {
      guideV3Card: card({ questionBudget: 1 }, { quick: "shorter" }),
    }],
    ["改錨點", { refineAnchorText: "週六一起吃拉麵\n我來訂位" }],
  ];
  for (const [label, over] of variants) {
    const out = await run(body(over), "不該被呼叫", {}, state);
    assertEquals(out.status, 400, label);
    assertEquals(
      out.json.code,
      "OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH",
      label,
    );
    assertNoWork(out, label);
  }
});

Deno.test("同一個 requestId、內容不同的兩筆任務卡（改過的 App）：共用一筆授權，後落帳的回對不上、不交結果", async () => {
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  const out = await run(body(), "那就週六\n我來訂位", {
    ledgerRow: {
      requestId: ledgerId,
      inputHash: "e".repeat(64),
      result: { optimizedMessage: { optimized: "先落帳的那一份", reason: "" } },
      appearsAtSettle: true,
    },
  });
  assertEquals(out.status, 409);
  assertEquals(out.json.code, "OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH");
  assertEquals(out.json.optimizedMessage, undefined);
});

// ---- 交出前再定稿（規格 2.5、2.7） ----

Deno.test("重播再定稿：帳本裡的任務卡列沒過檢查（脅迫句）就擋下，不扣、不打模型；通過的清掉 reason", async () => {
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  const hash = await taskCardHash();
  const blocked = await run(body(), "不該被呼叫", {
    ledgerRow: {
      requestId: ledgerId,
      inputHash: hash,
      result: {
        optimizedMessage: { optimized: "就週六\n你不來我就去死", reason: "" },
      },
    },
  });
  assertEquals(blocked.status, 502);
  assertEquals(blocked.json.code, "OPTIMIZE_MESSAGE_SAFETY_BLOCKED");
  assertNoWork(blocked);

  const passed = await run(body(), "不該被呼叫", {
    ledgerRow: {
      requestId: ledgerId,
      inputHash: hash,
      result: {
        optimizedMessage: {
          optimized: "妳說的喔\n我來訂位",
          reason: "模型的理由",
        },
      },
    },
  });
  assertEquals(passed.status, 200);
  assertEquals(optimizedOf(passed), "你說的喔\n我來訂位");
  assertEquals(
    (passed.json.optimizedMessage as Record<string, unknown>).reason,
    "",
  );
});

Deno.test("結算拿回別次寫進帳本的那一列（同一顆雜湊）：也要再定稿；沒過擋下、不另扣；通過清掉 reason", async () => {
  const ledgerId = await guideV3RefineRequestId(REQUEST_ID);
  const hash = await taskCardHash();
  const blocked = await run(body(), "那就週六\n我來訂位", {
    ledgerRow: {
      requestId: ledgerId,
      inputHash: hash,
      result: {
        optimizedMessage: { optimized: "就週六\n你不來我就去死", reason: "" },
      },
      appearsAtSettle: true,
    },
  });
  assertEquals(blocked.status, 502);
  assertEquals(blocked.json.code, "OPTIMIZE_MESSAGE_SAFETY_BLOCKED");
  assert(!rpcNames(blocked).includes("increment_usage"));

  const passed = await run(body(), "那就週六\n我來訂位", {
    ledgerRow: {
      requestId: ledgerId,
      inputHash: hash,
      result: {
        optimizedMessage: {
          optimized: "那就週六\n我來訂位子",
          reason: "別次的理由",
        },
      },
      appearsAtSettle: true,
    },
  });
  assertEquals(passed.status, 200);
  assertEquals(optimizedOf(passed), "那就週六\n我來訂位子");
  assertEquals(
    (passed.json.optimizedMessage as Record<string, unknown>).reason,
    "",
  );
  assertEquals(passed.json.guideV3CardChecked, true);
});

// ---- 沒帶卡的請求一字不變 ----

Deno.test("沒帶卡的微調照舊：原本的提示詞、草稿整段一行、原本的雜湊與 requestId；用完照舊扣 1 則", async () => {
  const out = await run(GENERAL, "妳說的喔，就週六我來訂位");
  assertEquals(out.status, 200);
  assertEquals(systemText(out.models[0]), REFINE_REPLY_SYSTEM_PROMPT);
  assertStringIncludes(
    userText(out.models[0]),
    JSON.stringify({ userDraft: "那就週六 我來訂位" }),
  );
  assertEquals(optimizedOf(out), "妳說的喔，就週六我來訂位");
  const settle = out.rpcs.at(-1)!.args;
  assertEquals(settle.p_request_id, REQUEST_ID);
  assertEquals(
    settle.p_input_hash,
    await computeOptimizeMessageInputHash({
      messages: MESSAGES,
      userDraft: DRAFT,
      refineInstruction: "短一點",
    }),
  );
  assertEquals(out.json.guideV3CardChecked, undefined);
  assertEquals(
    (out.json.usage as Record<string, unknown>).refineFreeDayUtc,
    undefined,
  );

  const exhausted = await run(GENERAL, "那就週六我來訂位", {
    freeAllowance: "exhausted",
  });
  assertEquals(exhausted.status, 200);
  assertEquals(exhausted.rpcs.at(-1)!.args.p_charge_quota, true);
  assertEquals(
    (exhausted.json.usage as Record<string, unknown>).messagesUsed,
    1,
  );
});

Deno.test("潤飾與一般微調不帶 expectedUserId 也不檢查；開關關著也照舊", async () => {
  const out = await run(
    {
      messages: MESSAGES,
      userDraft: DRAFT,
      requestId: REQUEST_ID,
      billingProtocolVersion: 3,
    },
    "那就週六，我來訂位",
    { env: { ANALYZE_GUIDE_V3_CARD_REFINE: undefined } },
  );
  assertEquals(out.status, 200);
  assert(!systemText(out.models[0]).includes("任務卡規則"));
});
