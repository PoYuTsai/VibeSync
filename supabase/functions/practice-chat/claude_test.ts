import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { callClaude, claudeSystemBlocks } from "./claude.ts";

Deno.test("callClaude maps practice messages to the Messages API", async () => {
  const originalFetch = globalThis.fetch;
  const capturedBodies: Record<string, unknown>[] = [];
  globalThis.fetch = (_input, init) => {
    const body = (init as { body?: BodyInit } | undefined)?.body;
    capturedBodies.push(JSON.parse(String(body)));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          content: [{ type: "text", text: '  {"ok":true}  ' }],
        }),
        { status: 200 },
      ),
    );
  };
  try {
    const result = await callClaude({
      apiKey: "test-key",
      model: "claude-test",
      messages: [
        { role: "system", content: "system contract" },
        { role: "user", content: "user evidence" },
      ],
      maxTokens: 100,
      temperature: 0.2,
      timeoutMs: 1_000,
    });
    const captured = capturedBodies[0];
    assertEquals(result, '{"ok":true}');
    // Prompt caching：system 必須是 content-block 陣列，text 與傳入 system
    // byte-for-byte 相同，且掛 ephemeral cache_control。
    assertEquals(captured.system, [
      {
        type: "text",
        text: "system contract",
        cache_control: { type: "ephemeral" },
      },
    ]);
    assertEquals(captured.messages, [
      { role: "user", content: "user evidence" },
    ]);
    assertEquals(captured.model, "claude-test");
    assertEquals(captured.temperature, 0.2);
    assertEquals(captured.thinking, undefined);
    assertEquals(captured.output_config, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude joins multiple system messages byte-for-byte into one cached block", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;
  globalThis.fetch = (_input, init) => {
    const body = (init as { body?: BodyInit } | undefined)?.body;
    capturedBody = JSON.parse(String(body));
    return Promise.resolve(
      new Response(
        JSON.stringify({ content: [{ type: "text", text: "ok" }] }),
        { status: 200 },
      ),
    );
  };
  try {
    await callClaude({
      apiKey: "test-key",
      model: "claude-test",
      messages: [
        { role: "system", content: "contract A" },
        { role: "system", content: "contract B" },
        { role: "user", content: "hello" },
      ],
      maxTokens: 100,
      temperature: 0.2,
      timeoutMs: 1_000,
    });
    assertEquals(capturedBody?.system, [
      {
        type: "text",
        text: "contract A\n\ncontract B",
        cache_control: { type: "ephemeral" },
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude keeps an empty system as-is instead of an empty cached block", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;
  globalThis.fetch = (_input, init) => {
    const body = (init as { body?: BodyInit } | undefined)?.body;
    capturedBody = JSON.parse(String(body));
    return Promise.resolve(
      new Response(
        JSON.stringify({ content: [{ type: "text", text: "ok" }] }),
        { status: 200 },
      ),
    );
  };
  try {
    await callClaude({
      apiKey: "test-key",
      model: "claude-test",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 100,
      temperature: 0.2,
      timeoutMs: 1_000,
    });
    // Anthropic 拒絕空 text block；沒有 system 內容時維持原本的空字串行為。
    assertEquals(capturedBody?.system, "");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude forwards an optional structured output schema", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;
  globalThis.fetch = (_input, init) => {
    const body = (init as { body?: BodyInit } | undefined)?.body;
    capturedBody = JSON.parse(String(body));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          content: [{ type: "text", text: '{"verdict":"accept"}' }],
        }),
        { status: 200 },
      ),
    );
  };
  const outputJsonSchema = {
    type: "object",
    properties: { verdict: { type: "string" } },
    required: ["verdict"],
    additionalProperties: false,
  } as const;
  try {
    const result = await callClaude({
      apiKey: "test-key",
      model: "claude-sonnet-5",
      messages: [{ role: "user", content: "return a verdict" }],
      maxTokens: 100,
      temperature: 0.2,
      timeoutMs: 1_000,
      outputJsonSchema,
    });

    assertEquals(result, '{"verdict":"accept"}');
    assertEquals(capturedBody?.output_config, {
      format: {
        type: "json_schema",
        schema: outputJsonSchema,
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude with forcedTool sends tools and forced tool_choice", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;
  globalThis.fetch = (_input, init) => {
    const body = (init as { body?: BodyInit } | undefined)?.body;
    capturedBody = JSON.parse(String(body));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          stop_reason: "tool_use",
          content: [{
            type: "tool_use",
            name: "emit_hint",
            input: { replies: ["a", "b"], coaching: "c" },
          }],
        }),
        { status: 200 },
      ),
    );
  };
  const inputSchema = {
    type: "object",
    properties: { replies: { type: "array" }, coaching: { type: "string" } },
    required: ["replies", "coaching"],
  } as const;
  try {
    const result = await callClaude({
      apiKey: "test-key",
      model: "claude-sonnet-5",
      messages: [{ role: "user", content: "hint please" }],
      maxTokens: 500,
      temperature: 0.2,
      timeoutMs: 1_000,
      forcedTool: {
        name: "emit_hint",
        description: "Emit the practice hint payload.",
        inputSchema,
      },
    });

    // 下游 parser 沿用「收字串」契約：tool_use input 序列化回傳。
    assertEquals(
      JSON.parse(result),
      { replies: ["a", "b"], coaching: "c" },
    );
    assertEquals(capturedBody?.tools, [
      {
        name: "emit_hint",
        description: "Emit the practice hint payload.",
        input_schema: inputSchema,
      },
    ]);
    assertEquals(capturedBody?.tool_choice, {
      type: "tool",
      name: "emit_hint",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude with forcedTool rejects a response without a tool_use block", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          content: [{ type: "text", text: "plain text instead of tool" }],
        }),
        { status: 200 },
      ),
    );
  try {
    await assertRejects(
      () =>
        callClaude({
          apiKey: "test-key",
          model: "claude-sonnet-5",
          messages: [{ role: "user", content: "hint please" }],
          maxTokens: 500,
          temperature: 0.2,
          timeoutMs: 1_000,
          forcedTool: {
            name: "emit_hint",
            inputSchema: { type: "object" },
          },
        }),
      Error,
      "claude_no_tool_use",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude without forcedTool sends no tools and keeps the text path", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;
  globalThis.fetch = (_input, init) => {
    const body = (init as { body?: BodyInit } | undefined)?.body;
    capturedBody = JSON.parse(String(body));
    return Promise.resolve(
      new Response(
        JSON.stringify({ content: [{ type: "text", text: "plain" }] }),
        { status: 200 },
      ),
    );
  };
  try {
    const result = await callClaude({
      apiKey: "test-key",
      model: "claude-test",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 100,
      temperature: 0.2,
      timeoutMs: 1_000,
    });
    assertEquals(result, "plain");
    assertEquals(capturedBody?.tools, undefined);
    assertEquals(capturedBody?.tool_choice, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude sends a Sonnet 5 compatible request", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;
  globalThis.fetch = (_input, init) => {
    const body = (init as { body?: BodyInit } | undefined)?.body;
    capturedBody = JSON.parse(String(body));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          content: [
            { type: "thinking", thinking: "private reasoning" },
            { type: "text", text: '{"ok":true}' },
          ],
        }),
        { status: 200 },
      ),
    );
  };
  try {
    const result = await callClaude({
      apiKey: "test-key",
      model: "claude-sonnet-5",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 100,
      temperature: 0.45,
      timeoutMs: 1_000,
    });

    assertEquals(result, '{"ok":true}');
    assertEquals(capturedBody?.thinking, { type: "disabled" });
    assertEquals(capturedBody?.temperature, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude never leaks a provider response body", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response("SECRET_BODY_LEAK provider_key=sk-test", { status: 500 }),
    );
  try {
    const error = await assertRejects(
      () =>
        callClaude({
          apiKey: "test-key",
          model: "claude-test",
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 100,
          temperature: 0.2,
          timeoutMs: 1_000,
        }),
      Error,
    );
    assertStringIncludes(error.message, "claude_http_500");
    assertEquals(error.message.includes("SECRET_BODY_LEAK"), false);
    assertEquals(error.message.includes("provider_key"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude rejects max-token truncation before exposing partial text", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          stop_reason: "max_tokens",
          content: [{ type: "text", text: '{"summary":"寫到一半' }],
        }),
        { status: 200 },
      ),
    );
  try {
    await assertRejects(
      () =>
        callClaude({
          apiKey: "test-key",
          model: "claude-test",
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 10,
          temperature: 0.2,
          timeoutMs: 1_000,
        }),
      Error,
      "claude_max_tokens",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude rejects refusal before exposing partial text", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          stop_reason: "refusal",
          content: [{ type: "text", text: '{"partial":"unsafe"}' }],
        }),
        { status: 200 },
      ),
    );
  try {
    const error = await assertRejects(
      () =>
        callClaude({
          apiKey: "test-key",
          model: "claude-sonnet-5",
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 100,
          temperature: 0.2,
          timeoutMs: 1_000,
        }),
      Error,
    );
    assertEquals(error.message, "claude_refusal");
    assertEquals(error.message.includes("unsafe"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Codex R2 P2：`onUsage` 的契約是「**只要 Anthropic 回了 usage 就呼叫一次**」。
// `max_tokens`／`refusal`／content 空這些 HTTP 200 但丟錯的情況，token 費用已經
// 發生，callback 不響會讓 fallback 那一輪的成本從 telemetry 消失（R1 訂成
// 「只在成功時響」是錯的，R2 撤回）。沒有 usage 欄位才不呼叫。
Deno.test("callClaude：200＋usage 但 content 為空時丟 claude_empty_content，onUsage 仍恰好一次（錢已經付了）", async () => {
  const originalFetch = globalThis.fetch;
  let usageCalls = 0;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          content: [],
          usage: { input_tokens: 120, output_tokens: 15 },
        }),
        { status: 200 },
      ),
    );
  try {
    let message = "";
    try {
      await callClaude({
        apiKey: "k",
        model: "claude-haiku-4-5-20251001",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 10,
        temperature: 0.5,
        timeoutMs: 1000,
        onUsage: () => {
          usageCalls++;
        },
      });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    assertEquals(message, "claude_empty_content");
    assertEquals(usageCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude：成功取到內容時 onUsage 恰好一次，四格用量照 provider 回傳", async () => {
  const originalFetch = globalThis.fetch;
  const seen: unknown[] = [];
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          content: [{ type: "text", text: "喔 好啊" }],
          usage: {
            input_tokens: 120,
            cache_read_input_tokens: 80,
            cache_creation_input_tokens: 5,
            output_tokens: 15,
          },
        }),
        { status: 200 },
      ),
    );
  try {
    const text = await callClaude({
      apiKey: "k",
      model: "claude-haiku-4-5-20251001",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 10,
      temperature: 0.5,
      timeoutMs: 1000,
      onUsage: (usage) => seen.push(usage),
    });
    assertEquals(text, "喔 好啊");
    assertEquals(seen, [{
      inputTokens: 120,
      cacheReadInputTokens: 80,
      cacheCreationInputTokens: 5,
      outputTokens: 15,
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude：stop_reason=max_tokens＋非零 usage 時先記帳再丟錯", async () => {
  const originalFetch = globalThis.fetch;
  const seen: unknown[] = [];
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          stop_reason: "max_tokens",
          content: [],
          usage: {
            input_tokens: 120,
            cache_read_input_tokens: 80,
            output_tokens: 200,
          },
        }),
        { status: 200 },
      ),
    );
  try {
    let message = "";
    try {
      await callClaude({
        apiKey: "k",
        model: "claude-haiku-4-5-20251001",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 200,
        temperature: 0.9,
        timeoutMs: 1000,
        onUsage: (usage) => seen.push(usage),
      });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    assertEquals(message, "claude_max_tokens");
    assertEquals(seen, [{
      inputTokens: 120,
      cacheReadInputTokens: 80,
      cacheCreationInputTokens: 0,
      outputTokens: 200,
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude：回應沒有 usage 欄位時 onUsage 零次（沒有帳可記）", async () => {
  const originalFetch = globalThis.fetch;
  let usageCalls = 0;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({ content: [{ type: "text", text: "好啊" }] }),
        { status: 200 },
      ),
    );
  try {
    const text = await callClaude({
      apiKey: "k",
      model: "claude-haiku-4-5-20251001",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 10,
      temperature: 0.5,
      timeoutMs: 1000,
      onUsage: () => {
        usageCalls++;
      },
    });
    assertEquals(text, "好啊");
    assertEquals(usageCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── Phase 4.5b 刀 B：system cache block 拆法 ───────────────────────────────

Deno.test("Phase 4.5b：claudeSystemBlocks 不帶前綴時逐位元組沿用單一 block 的舊行為", () => {
  assertEquals(claudeSystemBlocks(""), "");
  assertEquals(claudeSystemBlocks("", "abc"), "");
  const single = [{
    type: "text",
    text: "人設\n\n當輪",
    cache_control: { type: "ephemeral" },
  }];
  assertEquals(claudeSystemBlocks("人設\n\n當輪"), single);
  // 不是字首、整段相等、比 system 長——三種不吻合都退回舊行為（絕不重組字串）。
  assertEquals(claudeSystemBlocks("人設\n\n當輪", "當輪"), single);
  assertEquals(claudeSystemBlocks("人設\n\n當輪", "人設\n\n當輪"), single);
  assertEquals(claudeSystemBlocks("人設\n\n當輪", "人設\n\n當輪X"), single);
  assertEquals(claudeSystemBlocks("人設\n\n當輪", ""), single);
});

Deno.test("Phase 4.5b：帶前綴時拆成兩個 block——前綴掛 cache、尾巴不掛，拼起來逐位元組等於原字串", () => {
  const system = "人設與規則\n\n本輪回應方式：只問清楚";
  const prefix = "人設與規則";
  const blocks = claudeSystemBlocks(system, prefix) as Array<
    Record<string, unknown>
  >;
  assertEquals(blocks.length, 2);
  assertEquals(blocks[0], {
    type: "text",
    text: prefix,
    cache_control: { type: "ephemeral" },
  });
  assertEquals(blocks[1], { type: "text", text: "\n\n本輪回應方式：只問清楚" });
  assertEquals(`${blocks[0].text}${blocks[1].text}`, system);
});

Deno.test("Phase 4.5b：callClaude 帶 systemCachePrefix 時送出兩個 system block；不帶時 request body 與舊版逐位元組相同", async () => {
  const originalFetch = globalThis.fetch;
  const bodies: string[] = [];
  globalThis.fetch = (_input, init) => {
    bodies.push(String((init as { body?: BodyInit } | undefined)?.body));
    return Promise.resolve(
      new Response(
        JSON.stringify({ content: [{ type: "text", text: "嗯" }] }),
        { status: 200 },
      ),
    );
  };
  const args = {
    apiKey: "k",
    model: "claude-haiku-4-5-20251001",
    messages: [
      { role: "system" as const, content: "人設與規則\n\n本輪：只問清楚" },
      { role: "user" as const, content: "阿布達比" },
    ],
    maxTokens: 200,
    temperature: 0.9,
    timeoutMs: 1000,
  };
  try {
    await callClaude(args);
    await callClaude({ ...args, systemCachePrefix: "人設與規則" });
    // hint／debrief 不傳這一格，所以「不傳」那條必須逐位元組是舊行為。
    await callClaude({ ...args, systemCachePrefix: undefined });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assertEquals(bodies[0], bodies[2]);
  assertEquals(
    (JSON.parse(bodies[0]) as { system: unknown[] }).system.length,
    1,
  );
  const split = (JSON.parse(bodies[1]) as {
    system: Array<{ text: string; cache_control?: unknown }>;
  }).system;
  assertEquals(split.length, 2);
  assertEquals(split[0].text, "人設與規則");
  assertEquals(split[1].cache_control, undefined);
  assertEquals(split[0].text + split[1].text, args.messages[0].content);
});

// ── #175 主審第 2 輪 P1：HTTP 200 但回應不是 JSON ─────────────────────────────

Deno.test("callClaude：HTTP 200 但回應不是 JSON 時丟固定代碼 claude_invalid_json（型別仍是 SyntaxError），不摘錄回應原文、不記帳", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response("她說公館巷子裡那間 {不是 JSON", { status: 200 }),
    );
  let usageCalls = 0;
  try {
    const error = await assertRejects(
      () =>
        callClaude({
          apiKey: "test-key",
          model: "claude-test",
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 100,
          temperature: 0.2,
          timeoutMs: 1_000,
          onUsage: () => {
            usageCalls++;
          },
        }),
      SyntaxError,
    );
    // 原生訊息是「Unexpected token '她', "她說公館巷子裡那間 {..." is not valid JSON」。
    assertEquals(error.message, "claude_invalid_json");
    assertEquals(error.message.includes("公館"), false);
    assertEquals(usageCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── #175 主審第 3 輪第 1 件：HTTP 200 但內容是空的（規格修訂四十九）─────────────────

Deno.test("callClaude：HTTP 200 但內容是空的（沒有內容、空字串、只有空白）時丟 claude_empty_body（型別仍是 SyntaxError），跟不是 JSON 的分開、不記帳", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const body of [null, "", " \n\t "]) {
      globalThis.fetch = () =>
        Promise.resolve(new Response(body, { status: 200 }));
      let usageCalls = 0;
      const error = await assertRejects(
        () =>
          callClaude({
            apiKey: "test-key",
            model: "claude-test",
            messages: [{ role: "user", content: "hello" }],
            maxTokens: 100,
            temperature: 0.2,
            timeoutMs: 1_000,
            onUsage: () => {
              usageCalls++;
            },
          }),
        SyntaxError,
      );
      // 原生訊息是「Unexpected end of JSON input」；修訂四十六把它跟不是 JSON 的一起換成
      // claude_invalid_json，教練提示與拆解卡就把空的內容當成內容類。
      assertEquals(error.message, "claude_empty_body", JSON.stringify(body));
      assertEquals(usageCalls, 0, JSON.stringify(body));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude：只有不換行空白（U+00A0）也算空的、丟 claude_empty_body；不換行空白包住的合法 JSON 照舊是 claude_invalid_json，不會先 trim 再解析（#183 主審第 1 輪 P3）", async () => {
  const originalFetch = globalThis.fetch;
  const validBody = JSON.stringify({ content: [{ type: "text", text: "ok" }] });
  const call = () =>
    callClaude({
      apiKey: "test-key",
      model: "claude-test",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 100,
      temperature: 0.2,
      timeoutMs: 1_000,
    });
  try {
    // 對照：同一份 JSON 沒包不換行空白時正常回 "ok"，下面第二例失敗只因為不換行空白。
    globalThis.fetch = () =>
      Promise.resolve(new Response(validBody, { status: 200 }));
    assertEquals(await call(), "ok");
    const cases: Array<[string, string]> = [
      // 「空的」照 trim() 的空白定義：縮成 JSON 的四種空白，這一例就會變成 claude_invalid_json。
      ["\u00a0", "claude_empty_body"],
      // 解析用原字串：先 trim() 再解析，這一例就會被當成合法 JSON 收下。
      [`\u00a0${validBody}\u00a0`, "claude_invalid_json"],
    ];
    for (const [body, expected] of cases) {
      globalThis.fetch = () =>
        Promise.resolve(new Response(body, { status: 200 }));
      const error = await assertRejects(call, SyntaxError);
      assertEquals(error.message, expected, JSON.stringify(body));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("callClaude：讀回應內容時逾時照舊是 claude_timeout，不會被改成 claude_invalid_json", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (_input, init) => {
    // 標頭已經回來（200），內容讀到一半時逾時：跟真的 fetch 一樣，abort 讓內容串流以
    // AbortError 結束。
    const signal = (init as { signal?: AbortSignal } | undefined)?.signal;
    const body = new ReadableStream({
      start(controller) {
        signal?.addEventListener(
          "abort",
          () => controller.error(signal.reason),
        );
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };
  try {
    const error = await assertRejects(
      () =>
        callClaude({
          apiKey: "test-key",
          model: "claude-test",
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 100,
          temperature: 0.2,
          timeoutMs: 10,
        }),
      Error,
    );
    assertEquals(error.message, "claude_timeout");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
