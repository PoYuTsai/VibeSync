import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  type AiUsageLogClient,
  buildAiUsageLogRow,
  flushAiUsageInBackground,
  queueAiUsage,
  readAnthropicUsage,
  recordAiUsage,
  withAiUsageFlush,
} from "./ai_usage_log.ts";

const USER = "00000000-0000-4000-8000-000000000001";

function response(usage: unknown, extra: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text", text: "不該被記下來的內容" }],
    usage,
    ...extra,
  };
}

Deno.test("readAnthropicUsage：讀四格 token，缺的當 0", () => {
  assertEquals(
    readAnthropicUsage(response({
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 40,
    })),
    {
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadInputTokens: 300,
      cacheCreationInputTokens: 40,
    },
  );
  assertEquals(readAnthropicUsage(response({ input_tokens: 5 })), {
    inputTokens: 5,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  });
});

Deno.test("readAnthropicUsage：沒有 usage 或形狀不對就回 null", () => {
  for (
    const bad of [
      null,
      undefined,
      "text",
      42,
      {},
      { usage: null },
      { usage: [] },
      { usage: "x" },
      { usage: {} },
      { usage: { input_tokens: "1000", output_tokens: "5" } },
    ]
  ) {
    assertEquals(readAnthropicUsage(bad), null);
  }
});

Deno.test("readAnthropicUsage：負數、NaN、無限大當 0，小數取整", () => {
  assertEquals(
    readAnthropicUsage(response({
      input_tokens: -5,
      output_tokens: Number.NaN,
      cache_read_input_tokens: Number.POSITIVE_INFINITY,
      cache_creation_input_tokens: 7.9,
    })),
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 7,
    },
  );
});

Deno.test("buildAiUsageLogRow：Sonnet 5 照單價估成本，input 含快取 token", () => {
  const row = buildAiUsageLogRow({
    userId: USER,
    requestType: "coach_chat",
    model: "claude-sonnet-5",
    response: response({
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 40,
    }),
    latencyMs: 1234.6,
  });
  // 每百萬 token：輸入 2、輸出 10、快取讀 0.2、快取寫 2.5 美元。
  // 1000*2 + 200*10 + 300*0.2 + 40*2.5 = 4160 → 0.00416 美元。
  assertEquals(row, {
    user_id: USER,
    model: "claude-sonnet-5",
    request_type: "coach_chat",
    input_tokens: 1340,
    output_tokens: 200,
    cost_usd: 0.00416,
    latency_ms: 1235,
    status: "success",
  });
});

Deno.test("buildAiUsageLogRow：只有數字，不帶任何內容欄位", () => {
  const row = buildAiUsageLogRow({
    userId: USER,
    requestType: "coach_chat",
    model: "claude-sonnet-5",
    response: response({ input_tokens: 10, output_tokens: 10 }, {
      id: "msg_x",
      stop_reason: "end_turn",
    }),
    latencyMs: 5,
  })!;
  assertEquals(Object.keys(row).sort(), [
    "cost_usd",
    "input_tokens",
    "latency_ms",
    "model",
    "output_tokens",
    "request_type",
    "status",
    "user_id",
  ]);
  assertEquals(JSON.stringify(row).includes("不該被記下來"), false);
});

Deno.test("buildAiUsageLogRow：不認得的模型不估價，token 照記", () => {
  for (const model of ["claude-unknown-9", "toString", "__proto__", ""]) {
    const row = buildAiUsageLogRow({
      userId: USER,
      requestType: "coach_chat",
      model,
      response: response({ input_tokens: 100, output_tokens: 50 }),
      latencyMs: 1,
    })!;
    assertEquals(row.cost_usd, null);
    assertEquals(row.input_tokens, 100);
    assertEquals(row.output_tokens, 50);
  }
});

Deno.test("buildAiUsageLogRow：沒有 usage 就不寫；負的耗時當 0", () => {
  assertEquals(
    buildAiUsageLogRow({
      userId: USER,
      requestType: "coach_chat",
      model: "claude-sonnet-5",
      response: { content: [] },
      latencyMs: 1,
    }),
    null,
  );
  assertEquals(
    buildAiUsageLogRow({
      userId: USER,
      requestType: "coach_chat",
      model: "claude-sonnet-5",
      response: response({ input_tokens: 1, output_tokens: 1 }),
      latencyMs: -50,
    })!.latency_ms,
    0,
  );
});

function fakeClient(
  behavior: (
    row: Record<string, unknown>,
  ) => { error: { code?: string } | null },
) {
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const client: AiUsageLogClient = {
    from: (table) => ({
      insert: (row) => {
        inserts.push({ table, row });
        return Promise.resolve(behavior(row));
      },
    }),
  };
  return { client, inserts };
}

const GOOD_INPUT = {
  userId: USER,
  requestType: "coach_follow_up",
  model: "claude-sonnet-5",
  response: response({ input_tokens: 500, output_tokens: 100 }),
  latencyMs: 800,
};

Deno.test("recordAiUsage：寫一列進 ai_logs", async () => {
  const { client, inserts } = fakeClient(() => ({ error: null }));
  assertEquals(await recordAiUsage(client, GOOD_INPUT), true);
  assertEquals(inserts.length, 1);
  assertEquals(inserts[0].table, "ai_logs");
  assertEquals(inserts[0].row.request_type, "coach_follow_up");
  assertEquals(inserts[0].row.cost_usd, 0.002);
});

Deno.test("recordAiUsage：沒有 usage 不寫；寫入失敗或丟例外都只回 false", async () => {
  const none = fakeClient(() => ({ error: null }));
  assertEquals(
    await recordAiUsage(none.client, { ...GOOD_INPUT, response: {} }),
    false,
  );
  assertEquals(none.inserts.length, 0);

  const failing = fakeClient(() => ({ error: { code: "23503" } }));
  assertEquals(await recordAiUsage(failing.client, GOOD_INPUT), false);

  const throwing: AiUsageLogClient = {
    from: () => {
      throw new Error("boom");
    },
  };
  assertEquals(await recordAiUsage(throwing, GOOD_INPUT), false);

  const rejecting: AiUsageLogClient = {
    from: () => ({ insert: () => Promise.reject(new Error("network")) }),
  };
  assertEquals(await recordAiUsage(rejecting, GOOD_INPUT), false);
});

Deno.test("queueAiUsage：只排隊、不碰資料庫；flush 之後才寫，交給 EdgeRuntime.waitUntil", async () => {
  const g = globalThis as { EdgeRuntime?: unknown };
  const before = g.EdgeRuntime;
  const handed: Promise<unknown>[] = [];
  try {
    g.EdgeRuntime = { waitUntil: (p: Promise<unknown>) => handed.push(p) };
    const ok = fakeClient(() => ({ error: null }));
    queueAiUsage(ok.client, GOOD_INPUT);
    queueAiUsage(ok.client, { ...GOOD_INPUT, response: {} }); // 沒 usage 不排
    await new Promise((resolve) => setTimeout(resolve, 0));
    assertEquals(ok.inserts.length, 0);
    assertEquals(handed.length, 0);

    flushAiUsageInBackground();
    assertEquals(handed.length, 1);
    await handed[0];
    assertEquals(ok.inserts.length, 1);
    // 沒東西可寫就什麼都不做。
    flushAiUsageInBackground();
    assertEquals(handed.length, 1);

    // waitUntil 壞掉、寫入失敗或丟例外，都不往外丟，後面的照寫。
    g.EdgeRuntime = {
      waitUntil: () => {
        throw new Error("runtime gone");
      },
    };
    let calls = 0;
    const flaky = fakeClient(() => {
      calls++;
      if (calls === 1) throw new Error("db gone");
      return calls === 2 ? { error: { code: "23503" } } : { error: null };
    });
    queueAiUsage(flaky.client, GOOD_INPUT);
    queueAiUsage(flaky.client, GOOD_INPUT);
    queueAiUsage(flaky.client, GOOD_INPUT);
    flushAiUsageInBackground();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assertEquals(calls, 3);
  } finally {
    if (before === undefined) delete g.EdgeRuntime;
    else g.EdgeRuntime = before;
  }
});

Deno.test("withAiUsageFlush：回應或例外定案之後才寫；回傳值與例外原樣", async () => {
  const db = fakeClient(() => ({ error: null }));
  const seenDuring: number[] = [];
  const wrapped = withAiUsageFlush(async (value: string) => {
    queueAiUsage(db.client, GOOD_INPUT);
    await new Promise((resolve) => setTimeout(resolve, 0));
    seenDuring.push(db.inserts.length);
    if (value === "boom") throw new Error("boom");
    return value;
  });
  assertEquals(await wrapped("ok"), "ok");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(db.inserts.length, 1);
  let message = "";
  try {
    await wrapped("boom");
  } catch (error) {
    message = (error as Error).message;
  }
  assertEquals(message, "boom");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(db.inserts.length, 2);
  assertEquals(seenDuring, [0, 1]);
});
