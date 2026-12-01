// 退回驗證工具（rollback_check.ts）本身：判斷規則對不對、注入的是「已用完」的前提、不是空轉。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { createAnalyzeChatHandler } from "../../supabase/functions/analyze-chat/index.ts";
import {
  exhaustedSupabase,
  type HandlerFactory,
  ocrFailures,
  ocrRequestBody,
  type RollbackRpc,
  runOnce,
  taskCardFailures,
  taskCardRequestBody,
} from "./rollback_check.ts";

Deno.test("判斷：任務卡要 400 INVALID_GUIDE_V3_CARD，模型、授權、結算、加扣則數都是 0", () => {
  const ok = {
    status: 400,
    code: "INVALID_GUIDE_V3_CARD",
    modelCalls: 0,
    rpcs: [],
  };
  assertEquals(taskCardFailures(ok), []);
  assertEquals(taskCardFailures({ ...ok, status: 200, code: null }).length, 1);
  assertEquals(taskCardFailures({ ...ok, modelCalls: 1 }).length, 1);
  for (
    const fn of [
      "consume_refine_free_allowance",
      "settle_optimize_message_request",
      "increment_usage",
    ]
  ) {
    assertEquals(
      taskCardFailures({ ...ok, rpcs: [{ fn, args: {} }] }).length,
      1,
      fn,
    );
  }
  // 限流之類的 RPC 不算。
  assertEquals(
    taskCardFailures({
      ...ok,
      rpcs: [{ fn: "increment_model_usage", args: {} }],
    }),
    [],
  );
});

Deno.test("判斷：截圖辨識一定要是額度守門擋下（429、對應的 error、剩餘 0），不呼叫模型、不進 OCR 計次；400、401、500 不算（程式主審第 1 輪 P2-3）", () => {
  const monthly = {
    status: 429,
    code: null,
    modelCalls: 0,
    rpcs: [],
    body: {
      error: "Monthly limit exceeded",
      monthlyRemaining: 0,
      dailyRemaining: 5,
    },
  };
  const daily = {
    ...monthly,
    body: {
      error: "Daily limit exceeded",
      monthlyRemaining: 20,
      dailyRemaining: 0,
    },
  };
  assertEquals(ocrFailures(monthly, "monthly"), []);
  assertEquals(ocrFailures(daily, "daily"), []);
  // 別的錯誤、沒有被擋，都不算過。
  for (const status of [200, 400, 401, 500]) {
    const failures = ocrFailures(
      { status, code: null, modelCalls: 0, rpcs: [], body: {} },
      "monthly",
    );
    assert(failures.length > 0, `status ${status}`);
  }
  // 429 但不是額度守門（例如模型限流）、剩餘不是 0：不算。
  assert(
    ocrFailures({ ...monthly, body: { error: "Rate limited" } }, "monthly")
      .length > 0,
  );
  assert(ocrFailures(daily, "monthly").length > 0);
  assert(
    ocrFailures(
      { ...monthly, body: { ...monthly.body, monthlyRemaining: 3 } },
      "monthly",
    ).length > 0,
  );
  // 呼叫了模型、進了 OCR 計次：不算。
  assertEquals(ocrFailures({ ...monthly, modelCalls: 1 }, "monthly").length, 1);
  assertEquals(
    ocrFailures(
      { ...monthly, rpcs: [{ fn: "increment_ocr_usage", args: {} }] },
      "monthly",
    ).length,
    1,
  );
});

Deno.test("注入的前提：免費次數已用完、授權一律拒絕、則數也已用完", async () => {
  const rpcs: RollbackRpc[] = [];
  const supabase = exhaustedSupabase(rpcs);
  const allowance = await supabase.from("refine_free_allowance").select()
    .eq("user_id", "x").maybeSingle();
  assertEquals(allowance.data.used_count, 10);
  const sub = await supabase.from("subscriptions").select().maybeSingle();
  assert(sub.data.monthly_messages_used >= 100000);
  // 截圖辨識分開驗：只有本月用完、只有今天用完。
  const monthlyOnly = await exhaustedSupabase([], "monthly").from(
    "subscriptions",
  ).select().maybeSingle();
  assert(monthlyOnly.data.monthly_messages_used >= 100000);
  assertEquals(monthlyOnly.data.daily_messages_used, 0);
  const dailyOnly = await exhaustedSupabase([], "daily").from("subscriptions")
    .select().maybeSingle();
  assertEquals(dailyOnly.data.monthly_messages_used, 0);
  assert(dailyOnly.data.daily_messages_used >= 100000);
  const consume = await supabase.rpc("consume_refine_free_allowance", {});
  assertEquals(consume.data.granted, false);
});

Deno.test("跑一次：不呼叫外面的服務；照實記下模型呼叫與 RPC（壞的舊版會被抓到）", async () => {
  // 壞的舊版：把任務卡當一般微調，打模型、授權、結算。
  const bad: HandlerFactory = ({ createSupabaseClient }) => async () => {
    const supabase = createSupabaseClient();
    await fetch("https://api.anthropic.com/v1/messages", { method: "POST" });
    await supabase.rpc("consume_refine_free_allowance", {});
    await supabase.rpc("settle_optimize_message_request", {});
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const run = await runOnce(bad, taskCardRequestBody());
  assertEquals(run.modelCalls, 1);
  assertEquals(taskCardFailures(run).length, 4);
});

Deno.test("對照：這一版的伺服器（開關沒設）回 503，不是 400，工具會報出來；截圖辨識在本月、今天則數用完時都被額度守門擋下", async () => {
  const saved = Deno.env.get("ANALYZE_GUIDE_V3_CARD_REFINE");
  Deno.env.delete("ANALYZE_GUIDE_V3_CARD_REFINE");
  try {
    const card = await runOnce(
      createAnalyzeChatHandler as unknown as HandlerFactory,
      taskCardRequestBody(),
    );
    assertEquals(card.status, 503);
    assertEquals(card.code, "GUIDE_V3_REFINE_DISABLED");
    assertEquals(card.modelCalls, 0);
    assertEquals(taskCardFailures(card).length, 1);
    for (const quota of ["monthly", "daily"] as const) {
      const ocr = await runOnce(
        createAnalyzeChatHandler as unknown as HandlerFactory,
        ocrRequestBody(),
        quota,
      );
      assertEquals(ocrFailures(ocr, quota), [], quota);
    }
  } finally {
    if (saved !== undefined) {
      Deno.env.set("ANALYZE_GUIDE_V3_CARD_REFINE", saved);
    }
  }
});
