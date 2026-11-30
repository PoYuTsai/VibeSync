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

Deno.test("判斷：截圖辨識要被擋、不呼叫模型", () => {
  assertEquals(
    ocrFailures({ status: 429, code: null, modelCalls: 0, rpcs: [] }),
    [],
  );
  assertEquals(
    ocrFailures({ status: 200, code: null, modelCalls: 0, rpcs: [] }).length,
    1,
  );
  assertEquals(
    ocrFailures({
      status: 400,
      code: "RECOGNITION_FAILED",
      modelCalls: 1,
      rpcs: [],
    })
      .length,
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

Deno.test("對照：這一版的伺服器（開關沒設）回 503，不是 400，工具會報出來；截圖辨識在則數用完時照樣擋下", async () => {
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
    const ocr = await runOnce(
      createAnalyzeChatHandler as unknown as HandlerFactory,
      ocrRequestBody(),
    );
    assertEquals(ocrFailures(ocr), []);
  } finally {
    if (saved !== undefined) {
      Deno.env.set("ANALYZE_GUIDE_V3_CARD_REFINE", saved);
    }
  }
});
