import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  AiStreamingServiceError,
  callClaudeStreaming,
  type ClaudeStreamingRequest,
  parseAnthropicSse,
  streamingProviderMaxAttempts,
} from "./streaming_fallback.ts";
import { ModelCallBudget } from "./model_call_budget.ts";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

async function collect(stream: AsyncGenerator<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const text of stream) {
    chunks.push(text);
  }
  return chunks;
}

function streamingRequest(
  model = "claude-sonnet-5",
): ClaudeStreamingRequest {
  return {
    model,
    max_tokens: 1536,
    system: "system prompt",
    messages: [{ role: "user", content: "hello" }],
    thinking: model === "claude-sonnet-5" ? { type: "disabled" } : undefined,
  };
}

function successfulStream(text = "ok"): Response {
  return new Response(
    streamFromChunks([
      `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${text}"}}\n\n`,
      'data: {"type":"message_stop"}\n\n',
    ]),
    { status: 200 },
  );
}

Deno.test("parseAnthropicSse extracts text deltas in order", async () => {
  const sse = [
    "event: content_block_delta",
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"type\\":\\"analysis.progress\\""}}',
    "",
    "event: content_block_delta",
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":",\\"ordinal\\":1}\\n"}}',
    "",
    "event: message_stop",
    'data: {"type":"message_stop"}',
    "",
  ].join("\n");

  const chunks = await collect(parseAnthropicSse(streamFromChunks([sse])));

  assertEquals(chunks.join(""), '{"type":"analysis.progress","ordinal":1}\n');
});

Deno.test("parseAnthropicSse ignores non-text events and done sentinel", async () => {
  const sse = [
    "event: message_start",
    'data: {"type":"message_start","message":{"id":"msg_1"}}',
    "",
    "event: content_block_delta",
    'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{}"}}',
    "",
    "event: content_block_delta",
    'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"private reasoning"}}',
    "",
    "event: content_block_delta",
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");

  const chunks = await collect(parseAnthropicSse(streamFromChunks([sse])));

  assertEquals(chunks, ["ok"]);
});

Deno.test("parseAnthropicSse parses events split across stream chunks", async () => {
  const chunks = await collect(parseAnthropicSse(streamFromChunks([
    "event: content_block_delta\n",
    'data: {"type":"content_block_delta","delta":{"type":"text_',
    'delta","text":"hel',
    'lo"}}\n\n',
  ])));

  assertEquals(chunks, ["hello"]);
});

Deno.test("parseAnthropicSse cancels the upstream body when the caller stops early, and only then", async () => {
  const encoder = new TextEncoder();
  const delta = (text: string) =>
    encoder.encode(
      `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${text}"}}\n\n`,
    );
  let cancelled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(delta("x"));
    },
    cancel() {
      cancelled++;
    },
  });
  const early = parseAnthropicSse(endless);
  assertEquals((await early.next()).value, "x");
  await early.return(undefined);
  assertEquals(cancelled, 1);

  let finishedCancelled = 0;
  const finite = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(delta("a"));
      controller.close();
    },
    cancel() {
      finishedCancelled++;
    },
  });
  assertEquals(await collect(parseAnthropicSse(finite)), ["a"]);
  assertEquals(finishedCancelled, 0);
});

Deno.test("callClaudeStreaming: stopping the returned textStream early cancels the provider response", async () => {
  const encoder = new TextEncoder();
  let cancelled = 0;
  const result = await callClaudeStreaming(streamingRequest(), "test-key", {
    timeout: 5_000,
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(encoder.encode(
                'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n',
              ));
            },
            cancel() {
              cancelled++;
            },
          }),
          { status: 200 },
        ),
      ),
  });
  for await (const text of result.textStream) {
    assertEquals(text, "x");
    break;
  }
  assertEquals(cancelled, 1);
});

Deno.test("parseAnthropicSse fails on malformed Claude SSE data", async () => {
  const error = await assertRejects(
    () =>
      collect(parseAnthropicSse(streamFromChunks(["data: {not-json}\n\n"]))),
    AiStreamingServiceError,
  );

  assertEquals(error.code, "STREAM_PARSE_ERROR");
  assert(!error.message.includes("not-json"));
});

Deno.test("callClaudeStreaming forwards Sonnet 5 thinking-disabled contract", async () => {
  let capturedInput = "";
  let capturedInit: RequestInit | undefined;

  const result = await callClaudeStreaming(
    {
      model: "claude-sonnet-5",
      max_tokens: 1536,
      system: "system prompt",
      messages: [{ role: "user", content: "hello" }],
      thinking: { type: "disabled" },
    },
    "test-api-key",
    {
      timeout: 5000,
      fetchImpl: (input, init) => {
        capturedInput = input;
        capturedInit = init;
        return Promise.resolve(
          new Response(
            streamFromChunks([
              'data: {"type":"message_start","message":{"usage":{"input_tokens":120,"output_tokens":1,"cache_creation_input_tokens":80,"cache_read_input_tokens":40}}}\n\n',
              'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"first"}}\n\n',
              'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":" second"}}\n\n',
              'data: {"type":"message_delta","usage":{"output_tokens":25}}\n\n',
            ]),
            { status: 200 },
          ),
        );
      },
    },
  );

  const body = JSON.parse(String(capturedInit?.body)) as {
    model: string;
    max_tokens: number;
    stream: boolean;
    thinking?: { type: string };
    system: Array<
      { type: string; text: string; cache_control: { type: string } }
    >;
    messages: Array<{ role: string; content: string }>;
  };
  const headers = capturedInit?.headers as Record<string, string>;

  assertEquals(capturedInput, "https://api.anthropic.com/v1/messages");
  assertEquals(capturedInit?.method, "POST");
  assertEquals(headers["x-api-key"], "test-api-key");
  assertEquals(headers["anthropic-version"], "2023-06-01");
  assertEquals(headers["anthropic-beta"], "prompt-caching-2024-07-31");
  assertEquals(body.stream, true);
  assertEquals(body.system[0].cache_control.type, "ephemeral");
  assertEquals(body.model, "claude-sonnet-5");
  assertEquals(body.thinking, { type: "disabled" });
  assertEquals(body.messages[0].content, "hello");
  assertEquals(result.model, "claude-sonnet-5");
  assertEquals(await collect(result.textStream), ["first", " second"]);
  assertEquals(result.usage, {
    inputTokens: 120,
    outputTokens: 25,
    cacheCreationTokens: 80,
    cacheReadTokens: 40,
  });
});

Deno.test("callClaudeStreaming omits thinking when caller leaves it unset", async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const result = await callClaudeStreaming(
    {
      model: "claude-sonnet-4-6",
      max_tokens: 1536,
      system: "system prompt",
      messages: [{ role: "user", content: "hello" }],
    },
    "test-api-key",
    {
      timeout: 5000,
      fetchImpl: (_input, init) => {
        capturedBodies.push(
          JSON.parse(String(init?.body)) as Record<string, unknown>,
        );
        return Promise.resolve(
          new Response(
            streamFromChunks(['data: {"type":"message_stop"}\n\n']),
            { status: 200 },
          ),
        );
      },
    },
  );

  assertEquals(await collect(result.textStream), []);
  assertEquals(capturedBodies.length, 1);
  assertEquals(capturedBodies[0].thinking, undefined);
});

Deno.test("callClaudeStreaming maps non-ok Anthropic responses", async () => {
  const error = await assertRejects(
    () =>
      callClaudeStreaming(
        {
          model: "claude-sonnet-4-6",
          max_tokens: 1536,
          system: "system",
          messages: [{ role: "user", content: "hello" }],
        },
        "test-api-key",
        {
          timeout: 5000,
          fetchImpl: () =>
            Promise.resolve(
              new Response(
                JSON.stringify({ error: { message: "bad request" } }),
                { status: 400 },
              ),
            ),
        },
      ),
    AiStreamingServiceError,
  );

  assertEquals(error.code, "API_ERROR");
  assertEquals(error.retryable, false);
  assert(!error.message.includes("bad request"));
});

Deno.test(
  "callClaudeStreaming falls back before exposing a stream on network and 429 failures",
  async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;

    const result = await callClaudeStreaming(
      { ...streamingRequest(), thinking: undefined },
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: (_input, init) => {
          requestBodies.push(
            JSON.parse(String(init?.body)) as Record<string, unknown>,
          );
          attempt += 1;
          if (attempt === 1) {
            return Promise.reject(new TypeError("socket unavailable"));
          }
          if (attempt === 2) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    type: "rate_limit_error",
                    message: "provider-only detail",
                  },
                }),
                { status: 429 },
              ),
            );
          }
          return Promise.resolve(successfulStream("haiku"));
        },
      },
    );

    assertEquals(
      requestBodies.map((body) => body.model),
      [
        "claude-sonnet-5",
        "claude-sonnet-4-6",
        "claude-haiku-4-5-20251001",
      ],
    );
    assertEquals(requestBodies[0].thinking, { type: "disabled" });
    assertEquals(requestBodies[1].thinking, undefined);
    assertEquals(requestBodies[2].thinking, undefined);
    assertEquals(result.model, "claude-haiku-4-5-20251001");
    assertEquals(await collect(result.textStream), ["haiku"]);
    assertEquals(result.usage, {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    });
  },
);

Deno.test(
  "callClaudeStreaming falls back on 5xx and HTTP 200 without a body",
  async () => {
    const models: unknown[] = [];
    let attempt = 0;

    const result = await callClaudeStreaming(
      streamingRequest(),
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: (_input, init) => {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          models.push(body.model);
          attempt += 1;
          if (attempt === 1) {
            return Promise.resolve(
              new Response("provider internal detail", { status: 503 }),
            );
          }
          if (attempt === 2) {
            return Promise.resolve(new Response(null, { status: 200 }));
          }
          return Promise.resolve(successfulStream("recovered"));
        },
      },
    );

    assertEquals(models, [
      "claude-sonnet-5",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001",
    ]);
    assertEquals(result.model, "claude-haiku-4-5-20251001");
    assertEquals(await collect(result.textStream), ["recovered"]);
  },
);

Deno.test(
  "callClaudeStreaming sends Sonnet 5.5 configuration C, then Sonnet 5 with its own params and base max_tokens",
  async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const result = await callClaudeStreaming(
      // 呼叫端的 disabled 對 5.5 會 400，helper 必須改送 adaptive。
      {
        ...streamingRequest("claude-sonnet-5-5"),
        thinking: { type: "disabled" },
      },
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: (_input, init) => {
          bodies.push(JSON.parse(String(init?.body)));
          // ADR #55：5.5 的鏈只到 4.6，最後一跳在這裡成功。
          return Promise.resolve(
            bodies.length < 3
              ? new Response("overloaded", { status: 529 })
              : successfulStream("fallback"),
          );
        },
      },
    );

    const contract = (b: Record<string, unknown>) => ({
      model: b.model,
      max_tokens: b.max_tokens,
      thinking: b.thinking,
      output_config: b.output_config,
      temperature: b.temperature,
    });
    assertEquals(bodies.map(contract), [
      {
        model: "claude-sonnet-5-5",
        max_tokens: 5536,
        thinking: { type: "adaptive", display: "omitted" },
        output_config: { effort: "low" },
        temperature: undefined,
      },
      {
        model: "claude-sonnet-5",
        max_tokens: 1536,
        thinking: { type: "disabled" },
        output_config: undefined,
        temperature: undefined,
      },
      {
        model: "claude-sonnet-4-6",
        max_tokens: 1536,
        thinking: undefined,
        output_config: undefined,
        temperature: undefined,
      },
    ]);
    assertEquals(result.model, "claude-sonnet-4-6");
  },
);

Deno.test(
  "callClaudeStreaming: a Sonnet 5.5 refusal fails closed without falling back (ADR #28)",
  async () => {
    const models: unknown[] = [];
    const error = await assertRejects(
      () =>
        callClaudeStreaming(streamingRequest("claude-sonnet-5-5"), "k", {
          timeout: 5000,
          fetchImpl: (_input, init) => {
            models.push(JSON.parse(String(init?.body)).model);
            return Promise.resolve(
              new Response(
                streamFromChunks([
                  'data: {"type":"message_delta","delta":{"stop_reason":"refusal"},"usage":{"output_tokens":3}}\n\n',
                ]),
                { status: 200 },
              ),
            );
          },
        }),
      AiStreamingServiceError,
    );
    assertEquals(error.code, "STREAM_MODEL_REFUSAL");
    assertEquals(models, ["claude-sonnet-5-5"]);
  },
);

Deno.test(
  "callClaudeStreaming applies a caller effort and thinking headroom to the Sonnet 5.5 primary only; fallback models keep their own params",
  async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const result = await callClaudeStreaming(
      {
        ...streamingRequest("claude-sonnet-5-5"),
        effort: "medium",
        thinkingHeadroomTokens: 8000,
      },
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: (_input, init) => {
          bodies.push(JSON.parse(String(init?.body)));
          return Promise.resolve(
            bodies.length < 3
              ? new Response("overloaded", { status: 529 })
              : successfulStream("fallback"),
          );
        },
      },
    );
    assertEquals(
      bodies.map((b) => ({
        model: b.model,
        max_tokens: b.max_tokens,
        thinking: b.thinking,
        output_config: b.output_config,
      })),
      [
        {
          model: "claude-sonnet-5-5",
          max_tokens: 9536,
          thinking: { type: "adaptive", display: "omitted" },
          output_config: { effort: "medium" },
        },
        {
          model: "claude-sonnet-5",
          max_tokens: 1536,
          thinking: { type: "disabled" },
          output_config: undefined,
        },
        {
          model: "claude-sonnet-4-6",
          max_tokens: 1536,
          thinking: undefined,
          output_config: undefined,
        },
      ],
    );
    assertEquals(result.model, "claude-sonnet-4-6");
  },
);

Deno.test(
  "callClaudeStreaming ignores a caller effort and headroom when the primary is not Sonnet 5.5",
  async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const result = await callClaudeStreaming(
      {
        ...streamingRequest("claude-sonnet-5"),
        effort: "medium",
        thinkingHeadroomTokens: 8000,
      },
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: (_input, init) => {
          bodies.push(JSON.parse(String(init?.body)));
          return Promise.resolve(successfulStream());
        },
      },
    );
    assertEquals(await collect(result.textStream), ["ok"]);
    assertEquals(bodies.length, 1);
    assertEquals(bodies[0].max_tokens, 1536);
    assertEquals(bodies[0].thinking, { type: "disabled" });
    assertEquals(bodies[0].output_config, undefined);
  },
);

Deno.test("callClaudeStreaming keeps the fallback chain inside one total timeout", async () => {
  const models: unknown[] = [];

  const error = await assertRejects(
    () =>
      callClaudeStreaming(
        streamingRequest(),
        "test-api-key",
        {
          timeout: 5,
          fetchImpl: async (_input, init) => {
            const body = JSON.parse(String(init?.body)) as Record<
              string,
              unknown
            >;
            models.push(body.model);
            return await new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => {
                reject(new DOMException("aborted", "AbortError"));
              }, { once: true });
            });
          },
        },
      ),
    AiStreamingServiceError,
  );

  assertEquals(models, ["claude-sonnet-5"]);
  assertEquals(error.code, "TIMEOUT");
  assertEquals(error.metadata.timeoutMs, 5);
});

Deno.test(
  "callClaudeStreaming does not fallback on a non-retryable HTTP response",
  async () => {
    let calls = 0;
    const error = await assertRejects(
      () =>
        callClaudeStreaming(
          streamingRequest(),
          "test-api-key",
          {
            timeout: 5000,
            fetchImpl: () => {
              calls += 1;
              return Promise.resolve(
                new Response(
                  JSON.stringify({
                    error: { message: "sensitive provider explanation" },
                  }),
                  { status: 400 },
                ),
              );
            },
          },
        ),
      AiStreamingServiceError,
    );

    assertEquals(calls, 1);
    assertEquals(error.code, "API_ERROR");
    assertEquals(error.retryable, false);
    assert(!error.message.includes("sensitive provider explanation"));
  },
);

Deno.test(
  "callClaudeStreaming does not treat non-200 success statuses as fallbackable empty streams",
  async () => {
    let calls = 0;
    const error = await assertRejects(
      () =>
        callClaudeStreaming(
          streamingRequest(),
          "test-api-key",
          {
            timeout: 5000,
            fetchImpl: () => {
              calls += 1;
              return Promise.resolve(new Response(null, { status: 204 }));
            },
          },
        ),
      AiStreamingServiceError,
    );

    assertEquals(calls, 1);
    assertEquals(error.code, "API_ERROR");
    assertEquals(error.retryable, false);
  },
);

Deno.test(
  "callClaudeStreaming never switches models after returning a readable stream",
  async () => {
    let calls = 0;
    const result = await callClaudeStreaming(
      streamingRequest(),
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: () => {
          calls += 1;
          return Promise.resolve(
            new Response(
              streamFromChunks([
                'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
                'data: {"type":"error","error":{"type":"overloaded_error","message":"sensitive overload detail"}}\n\n',
              ]),
              { status: 200 },
            ),
          );
        },
      },
    );

    const seen: string[] = [];
    const error = await assertRejects(
      async () => {
        for await (const text of result.textStream) seen.push(text);
      },
      AiStreamingServiceError,
    );

    assertEquals(seen, ["partial"]);
    assertEquals(calls, 1);
    assertEquals(result.model, "claude-sonnet-5");
    assertEquals(error.code, "STREAM_OVERLOADED");
    assertEquals(error.retryable, true);
    assert(!error.message.includes("sensitive overload detail"));
  },
);

Deno.test(
  "callClaudeStreaming sanitizes in-stream transport failures without fallback",
  async () => {
    const encoder = new TextEncoder();
    let emitted = false;
    let calls = 0;
    const result = await callClaudeStreaming(
      streamingRequest(),
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: () => {
          calls += 1;
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  if (!emitted) {
                    emitted = true;
                    controller.enqueue(encoder.encode(
                      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
                    ));
                    return;
                  }
                  controller.error(new Error("sensitive connection detail"));
                },
              }),
              { status: 200 },
            ),
          );
        },
      },
    );

    const seen: string[] = [];
    const error = await assertRejects(
      async () => {
        for await (const text of result.textStream) seen.push(text);
      },
      AiStreamingServiceError,
    );

    assertEquals(seen, ["partial"]);
    assertEquals(calls, 1);
    assertEquals(error.code, "STREAM_CONNECTION_ERROR");
    assertEquals(error.retryable, true);
    assert(!error.message.includes("sensitive connection detail"));
  },
);

Deno.test(
  "callClaudeStreaming falls back when overloaded_error arrives before any text",
  async () => {
    const models: unknown[] = [];
    let attempt = 0;

    const result = await callClaudeStreaming(
      streamingRequest(),
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: (_input, init) => {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          models.push(body.model);
          attempt += 1;
          if (attempt === 1) {
            return Promise.resolve(
              new Response(
                streamFromChunks([
                  'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
                ]),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(successfulStream("recovered"));
        },
      },
    );

    assertEquals(models, ["claude-sonnet-5", "claude-sonnet-4-6"]);
    assertEquals(result.model, "claude-sonnet-4-6");
    assertEquals(await collect(result.textStream), ["recovered"]);
  },
);

Deno.test(
  "callClaudeStreaming surfaces overloaded_error after text without fallback",
  async () => {
    let calls = 0;
    const result = await callClaudeStreaming(
      streamingRequest(),
      "test-api-key",
      {
        timeout: 5000,
        fetchImpl: () => {
          calls += 1;
          return Promise.resolve(
            new Response(
              streamFromChunks([
                'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
                'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
              ]),
              { status: 200 },
            ),
          );
        },
      },
    );

    const seen: string[] = [];
    const error = await assertRejects(
      async () => {
        for await (const text of result.textStream) seen.push(text);
      },
      AiStreamingServiceError,
    );

    assertEquals(seen, ["partial"]);
    assertEquals(calls, 1);
    assertEquals(error.code, "STREAM_OVERLOADED");
    assertEquals(error.retryable, true);
  },
);

Deno.test(
  "callClaudeStreaming does not fall back on pre-content provider errors other than overload",
  async () => {
    let calls = 0;
    const error = await assertRejects(
      () =>
        callClaudeStreaming(
          streamingRequest(),
          "test-api-key",
          {
            timeout: 5000,
            fetchImpl: () => {
              calls += 1;
              return Promise.resolve(
                new Response(
                  streamFromChunks([
                    'data: {"type":"error","error":{"type":"api_error","message":"private provider detail"}}\n\n',
                  ]),
                  { status: 200 },
                ),
              );
            },
          },
        ),
      AiStreamingServiceError,
    );

    assertEquals(calls, 1);
    assertEquals(error.code, "STREAM_PROVIDER_ERROR");
    assert(!error.message.includes("private provider detail"));
  },
);

Deno.test(
  "callClaudeStreaming exhausts the chain when every model is overloaded pre-content",
  async () => {
    const models: unknown[] = [];

    const error = await assertRejects(
      () =>
        callClaudeStreaming(
          streamingRequest(),
          "test-api-key",
          {
            timeout: 5000,
            fetchImpl: (_input, init) => {
              const body = JSON.parse(String(init?.body)) as Record<
                string,
                unknown
              >;
              models.push(body.model);
              return Promise.resolve(
                new Response(
                  streamFromChunks([
                    'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
                  ]),
                  { status: 200 },
                ),
              );
            },
          },
        ),
      AiStreamingServiceError,
    );

    assertEquals(models, [
      "claude-sonnet-5",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001",
    ]);
    assertEquals(error.code, "STREAM_OVERLOADED");
    assertEquals(error.retryable, true);
  },
);

Deno.test("parseAnthropicSse maps provider SSE errors without leaking detail", async () => {
  const error = await assertRejects(
    () =>
      collect(parseAnthropicSse(streamFromChunks([
        'data: {"type":"error","error":{"type":"api_error","message":"private provider detail"}}\n\n',
      ]))),
    AiStreamingServiceError,
  );

  assertEquals(error.code, "STREAM_PROVIDER_ERROR");
  assert(!error.message.includes("private provider detail"));
});

for (
  const [stopReason, expectedCode, retryable] of [
    ["max_tokens", "STREAM_MAX_TOKENS", true],
    [
      "model_context_window_exceeded",
      "STREAM_CONTEXT_WINDOW_EXCEEDED",
      false,
    ],
    ["refusal", "STREAM_MODEL_REFUSAL", false],
  ] as const
) {
  Deno.test(
    `parseAnthropicSse rejects terminal stop reason ${stopReason}`,
    async () => {
      const usage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
      };
      const error = await assertRejects(
        () =>
          collect(parseAnthropicSse(
            streamFromChunks([
              `data: {"type":"message_delta","delta":{"stop_reason":"${stopReason}"},"usage":{"output_tokens":99}}\n\n`,
            ]),
            usage,
          )),
        AiStreamingServiceError,
      );

      assertEquals(error.code, expectedCode);
      assertEquals(error.retryable, retryable);
      assertEquals(usage.outputTokens, 99);
    },
  );
}

Deno.test("streamingProviderMaxAttempts is the fallback chain length for the primary model", () => {
  // ADR #55：5.5 只走 5.5 → 5 → 4.6，含主模型 3 次，等於每請求的呼叫上限。
  assertEquals(streamingProviderMaxAttempts("claude-sonnet-5-5"), 3);
  assertEquals(streamingProviderMaxAttempts("claude-sonnet-5"), 3);
  assertEquals(streamingProviderMaxAttempts("claude-sonnet-4-6"), 2);
  assertEquals(streamingProviderMaxAttempts("claude-haiku-4-5-20251001"), 1);
});

function overloadedStream(): Response {
  return new Response(
    streamFromChunks([
      'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
    ]),
    { status: 200 },
  );
}

function refusalStream(stopDetails: unknown): Response {
  return new Response(
    streamFromChunks([
      `data: ${
        JSON.stringify({
          type: "message_delta",
          delta: {
            stop_reason: "refusal",
            stop_sequence: null,
            stop_details: stopDetails,
          },
          usage: { output_tokens: 3 },
        })
      }\n\n`,
    ]),
    { status: 200 },
  );
}

Deno.test("callClaudeStreaming with a Sonnet 5.5 primary stops after Sonnet 4.6 and never reaches Haiku", async () => {
  const models: unknown[] = [];
  const error = await assertRejects(
    () =>
      callClaudeStreaming(
        streamingRequest("claude-sonnet-5-5"),
        "test-api-key",
        {
          timeout: 5000,
          fetchImpl: (_input, init) => {
            models.push(JSON.parse(String(init?.body)).model);
            return Promise.resolve(overloadedStream());
          },
        },
      ),
    AiStreamingServiceError,
  );

  assertEquals(models, [
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-sonnet-4-6",
  ]);
  assertEquals(error.code, "STREAM_OVERLOADED");
});

Deno.test("parseAnthropicSse reads the refusal category from message_delta.delta.stop_details, never the explanation", async () => {
  const cases: Array<[stopDetails: unknown, expected: string | undefined]> = [
    [
      { type: "refusal", category: "general_harms", explanation: "free text" },
      "general_harms",
    ],
    [{ type: "refusal", category: null, explanation: null }, undefined],
    [null, undefined],
    [{ type: "refusal", category: "free text with spaces" }, undefined],
  ];
  for (const [stopDetails, expected] of cases) {
    const response = refusalStream(stopDetails);
    const error = await assertRejects(
      () => collect(parseAnthropicSse(response.body!)),
      AiStreamingServiceError,
    );
    assertEquals(error.code, "STREAM_MODEL_REFUSAL");
    assertEquals(error.retryable, false);
    assertEquals(
      error.metadata.refusalCategory,
      expected,
      JSON.stringify(stopDetails),
    );
    assertEquals(JSON.stringify(error.metadata).includes("free text"), false);
  }
});

Deno.test("a streaming refusal is reported to the call budget with its failure code and category", async () => {
  const records: Array<Record<string, unknown>> = [];
  const budget = new ModelCallBudget(
    Date.now() + 60_000,
    { stage: "test" },
    (record) => records.push(record),
  );
  let calls = 0;

  const error = await assertRejects(
    () =>
      callClaudeStreaming(
        streamingRequest("claude-sonnet-5-5"),
        "test-api-key",
        {
          timeout: 5000,
          budget,
          fetchImpl: () =>
            Promise.resolve(
              ++calls === 1
                ? new Response("overloaded", { status: 529 })
                : refusalStream({ type: "refusal", category: "cyber" }),
            ),
        },
      ),
    AiStreamingServiceError,
  );

  assertEquals(error.code, "STREAM_MODEL_REFUSAL");
  assertEquals(error.metadata.refusalCategory, "cyber");
  assertEquals(
    records.map(({ model, status, failureCode, refusalCategory }) => ({
      model,
      status,
      failureCode,
      refusalCategory,
    })),
    [
      {
        model: "claude-sonnet-5-5",
        status: "failed",
        failureCode: "SERVER_ERROR",
        refusalCategory: undefined,
      },
      {
        model: "claude-sonnet-5",
        status: "failed",
        failureCode: "STREAM_MODEL_REFUSAL",
        refusalCategory: "cyber",
      },
    ],
  );
});
