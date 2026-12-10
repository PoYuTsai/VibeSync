// DeepSeek 呼叫測試（stub global fetch，不打真網路）。
// 跑法：deno test supabase/functions/practice-chat/deepseek_test.ts

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  callDeepSeek,
  callDeepSeekWithUsage,
  DeepSeekCallError,
  parseDeepSeekUsage,
} from "./deepseek.ts";

async function expectThrowMessage(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error("expected callDeepSeek to throw");
}

Deno.test("HTTP 失敗 → 錯誤訊息只含 status，不含 response body（log 不洩漏）", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response("SECRET_BODY_LEAK provider_key=sk-abc123", { status: 400 }),
    );
  try {
    const msg = await expectThrowMessage(() =>
      callDeepSeek({
        apiKey: "k",
        messages: [],
        maxTokens: 10,
        temperature: 0.5,
        timeoutMs: 1000,
      })
    );
    assertStringIncludes(msg, "400");
    assertEquals(msg.includes("SECRET_BODY_LEAK"), false);
    assertEquals(msg.includes("provider_key"), false);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("finish_reason=length → 拒絕 token 截斷的半成品", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [{
            finish_reason: "length",
            message: { content: '{"summary":"寫到一半' },
          }],
        }),
        { status: 200 },
      ),
    );
  try {
    const msg = await expectThrowMessage(() =>
      callDeepSeek({
        apiKey: "k",
        messages: [],
        maxTokens: 10,
        temperature: 0.5,
        timeoutMs: 1000,
      })
    );
    assertEquals(msg, "deepseek_max_tokens");
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("DeepSeek V4 thinking 預設關閉，只有呼叫端明講才打開", async () => {
  const original = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [{
            finish_reason: "stop",
            message: { content: '{"verdict":"accept"}' },
          }],
        }),
        { status: 200 },
      ),
    );
  };
  try {
    const baseArgs = {
      apiKey: "k",
      messages: [],
      maxTokens: 1200,
      temperature: 0.1,
      jsonMode: true,
      timeoutMs: 1000,
    };
    await callDeepSeek({
      ...baseArgs,
      thinking: { type: "disabled" },
    });
    await callDeepSeek(baseArgs);

    assertEquals(bodies[0].thinking, { type: "disabled" });
    // 2026-08-11：預設從「開」翻成「關」。V4 的 reasoning tokens 算在 completion
    // 裡，本專案三個呼叫端的 max_tokens 都是照「只輸出可見文字」估的，開著就會
    // finish_reason=length——分類器 6/6 輪掛掉（溫度整場不動）、聊天 1/3 回空字串。
    assertEquals(bodies[1].thinking, { type: "disabled" });
    // 2026-10-02：舊名 deepseek-v4-flash 已改道 V4.1，線上送新正式名。
    assertEquals(bodies[1].model, "deepseek-flash");

    await callDeepSeek({ ...baseArgs, thinking: { type: "enabled" } });
    assertEquals(bodies[2].thinking, { type: "enabled" });
  } finally {
    globalThis.fetch = original;
  }
});

// ── token 用量（生活圈的花費保險絲用；2026-11-30）────────────────────────────

function stubDeepSeek(payload: unknown): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
  return () => {
    globalThis.fetch = original;
  };
}

const ARGS = {
  apiKey: "k",
  messages: [],
  maxTokens: 10,
  temperature: 0.5,
  timeoutMs: 1000,
};

Deno.test("callDeepSeekWithUsage：回傳文字與 usage（快取命中、未命中、輸出）", async () => {
  const restore = stubDeepSeek({
    choices: [{ finish_reason: "stop", message: { content: "  你好  " } }],
    usage: {
      prompt_tokens: 1300,
      prompt_cache_hit_tokens: 1024,
      prompt_cache_miss_tokens: 276,
      completion_tokens: 88,
      total_tokens: 1388,
    },
  });
  try {
    assertEquals(await callDeepSeekWithUsage(ARGS), {
      text: "你好",
      usage: {
        promptTokens: 1300,
        promptCacheHitTokens: 1024,
        promptCacheMissTokens: 276,
        completionTokens: 88,
      },
    });
  } finally {
    restore();
  }
});

Deno.test("callDeepSeek：既有呼叫端照舊只拿到去掉頭尾空白的文字", async () => {
  const restore = stubDeepSeek({
    choices: [{ finish_reason: "stop", message: { content: "  好喔 " } }],
    usage: { prompt_tokens: 10, completion_tokens: 2 },
  });
  try {
    assertEquals(await callDeepSeek(ARGS), "好喔");
  } finally {
    restore();
  }
});

Deno.test("截斷與空回覆照樣計費：錯誤訊息不變，錯誤上帶著用量", async () => {
  const usage = {
    prompt_tokens: 900,
    prompt_cache_miss_tokens: 900,
    completion_tokens: 10,
  };
  for (
    const [choice, message] of [
      [
        { finish_reason: "length", message: { content: "寫到一半" } },
        "deepseek_max_tokens",
      ],
      [
        { finish_reason: "stop", message: { content: "   " } },
        "deepseek_empty_content",
      ],
    ] as const
  ) {
    const restore = stubDeepSeek({ choices: [choice], usage });
    try {
      let caught: unknown = null;
      try {
        await callDeepSeekWithUsage(ARGS);
      } catch (e) {
        caught = e;
      }
      assert(caught instanceof DeepSeekCallError, message);
      assertEquals(caught.message, message);
      assertEquals(caught.usage, {
        promptTokens: 900,
        promptCacheHitTokens: 0,
        promptCacheMissTokens: 900,
        completionTokens: 10,
      });
    } finally {
      restore();
    }
  }
});

Deno.test("parseDeepSeekUsage：欄位缺一個時寧可估高", () => {
  // 只有 prompt_tokens：整個 prompt 當快取未命中（比較貴的那一格）。
  assertEquals(
    parseDeepSeekUsage({ prompt_tokens: 500, completion_tokens: 20 }),
    {
      promptTokens: 500,
      promptCacheHitTokens: 0,
      promptCacheMissTokens: 500,
      completionTokens: 20,
    },
  );
  // 缺未命中：未命中＝prompt − 命中。
  assertEquals(
    parseDeepSeekUsage({
      prompt_tokens: 500,
      prompt_cache_hit_tokens: 384,
      completion_tokens: 20,
    }),
    {
      promptTokens: 500,
      promptCacheHitTokens: 384,
      promptCacheMissTokens: 116,
      completionTokens: 20,
    },
  );
  // 缺命中：命中＝prompt − 未命中（不是當成 0、整段漏算）。
  assertEquals(
    parseDeepSeekUsage({
      prompt_tokens: 500,
      prompt_cache_miss_tokens: 116,
      completion_tokens: 20,
    }),
    {
      promptTokens: 500,
      promptCacheHitTokens: 384,
      promptCacheMissTokens: 116,
      completionTokens: 20,
    },
  );
  // 缺 prompt_tokens、但命中與未命中都在：總數是兩者合計。
  assertEquals(
    parseDeepSeekUsage({
      prompt_cache_hit_tokens: 384,
      prompt_cache_miss_tokens: 116,
      completion_tokens: 20,
    }),
    {
      promptTokens: 500,
      promptCacheHitTokens: 384,
      promptCacheMissTokens: 116,
      completionTokens: 20,
    },
  );
  // 負數、NaN、字串當成讀不到；小數無條件捨去。
  assertEquals(
    parseDeepSeekUsage({
      prompt_tokens: 500.7,
      prompt_cache_hit_tokens: -3,
      prompt_cache_miss_tokens: "116",
      completion_tokens: 20.9,
    }),
    {
      promptTokens: 500,
      promptCacheHitTokens: 0,
      promptCacheMissTokens: 500,
      completionTokens: 20,
    },
  );
});

Deno.test("parseDeepSeekUsage：讀不出可靠的數字就回 null（呼叫端改用保守估值，不記成 0）", () => {
  for (
    const raw of [
      undefined,
      null,
      "usage",
      42,
      {},
      { total_tokens: 9 },
      // 沒有輸出數：輸出是最貴的一格，不能當 0。
      { prompt_tokens: 500, prompt_cache_hit_tokens: 384 },
      { prompt_tokens: 500, completion_tokens: Number.NaN },
      // 只有輸出數，或 prompt 總數算不出來。
      { completion_tokens: 20 },
      { prompt_cache_hit_tokens: 384, completion_tokens: 20 },
      { prompt_cache_miss_tokens: 116, completion_tokens: 20 },
      { prompt_tokens: "500", completion_tokens: 20 },
      // 數字互相矛盾（#134 主審 P2）：照收的話，對不上的那段輸入會漏算。
      {
        prompt_tokens: 500,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 0,
        completion_tokens: 20,
      },
      {
        prompt_tokens: 500,
        prompt_cache_hit_tokens: 100,
        prompt_cache_miss_tokens: 300,
        completion_tokens: 20,
      },
      {
        prompt_tokens: 500,
        prompt_cache_hit_tokens: 600,
        completion_tokens: 20,
      },
      {
        prompt_tokens: 500,
        prompt_cache_miss_tokens: 600,
        completion_tokens: 20,
      },
    ]
  ) {
    assertEquals(parseDeepSeekUsage(raw), null, JSON.stringify(raw));
  }
});

// ── #175 主審第 2 輪 P1：HTTP 200 但回應不是 JSON ─────────────────────────────

Deno.test("HTTP 200 但回應不是 JSON → 固定代碼 deepseek_invalid_json（型別仍是 SyntaxError），不摘錄回應原文", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response("她說公館巷子裡那間 {不是 JSON", { status: 200 }),
    );
  try {
    const error = await assertRejects(
      () =>
        callDeepSeekWithUsage({
          apiKey: "k",
          messages: [],
          maxTokens: 10,
          temperature: 0.5,
          timeoutMs: 1000,
        }),
      SyntaxError,
    );
    // 原生訊息是「Unexpected token '她', "她說公館巷子裡那間 {..." is not valid JSON」。
    assertEquals(error.message, "deepseek_invalid_json");
    assertEquals(error.message.includes("公館"), false);
    // 沒有可讀的 usage，所以不是帶用量的 DeepSeekCallError。
    assertEquals(error instanceof DeepSeekCallError, false);
  } finally {
    globalThis.fetch = original;
  }
});

// ── #175 主審第 3 輪第 1 件：HTTP 200 但內容是空的（規格修訂四十九）─────────────────

Deno.test("HTTP 200 但內容是空的（沒有內容、空字串、只有空白）→ 固定代碼 deepseek_empty_body（型別仍是 SyntaxError），跟不是 JSON 的分開", async () => {
  const original = globalThis.fetch;
  try {
    for (const body of [null, "", " \n\t "]) {
      globalThis.fetch = () =>
        Promise.resolve(new Response(body, { status: 200 }));
      const error = await assertRejects(
        () =>
          callDeepSeekWithUsage({
            apiKey: "k",
            messages: [],
            maxTokens: 10,
            temperature: 0.5,
            timeoutMs: 1000,
          }),
        SyntaxError,
      );
      assertEquals(error.message, "deepseek_empty_body", JSON.stringify(body));
      // 沒有可讀的 usage，所以不是帶用量的 DeepSeekCallError。
      assertEquals(
        error instanceof DeepSeekCallError,
        false,
        JSON.stringify(body),
      );
    }
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("只有不換行空白（U+00A0）也算空的、丟 deepseek_empty_body；不換行空白包住的合法 JSON 照舊是 deepseek_invalid_json，不會先 trim 再解析（#183 主審第 1 輪 P3）", async () => {
  const original = globalThis.fetch;
  const validBody = JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content: "ok" } }],
  });
  const call = () =>
    callDeepSeekWithUsage({
      apiKey: "k",
      messages: [],
      maxTokens: 10,
      temperature: 0.5,
      timeoutMs: 1000,
    });
  try {
    // 對照：同一份 JSON 沒包不換行空白時正常回 "ok"，下面第二例失敗只因為不換行空白。
    globalThis.fetch = () =>
      Promise.resolve(new Response(validBody, { status: 200 }));
    assertEquals((await call()).text, "ok");
    const cases: Array<[string, string]> = [
      // 「空的」照 trim() 的空白定義：縮成 JSON 的四種空白，這一例就會變成 deepseek_invalid_json。
      ["\u00a0", "deepseek_empty_body"],
      // 解析用原字串：先 trim() 再解析，這一例就會被當成合法 JSON 收下。
      [`\u00a0${validBody}\u00a0`, "deepseek_invalid_json"],
    ];
    for (const [body, expected] of cases) {
      globalThis.fetch = () =>
        Promise.resolve(new Response(body, { status: 200 }));
      const error = await assertRejects(call, SyntaxError);
      assertEquals(error.message, expected, JSON.stringify(body));
      // 沒有可讀的 usage，所以不是帶用量的 DeepSeekCallError。
      assertEquals(
        error instanceof DeepSeekCallError,
        false,
        JSON.stringify(body),
      );
    }
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("讀回應內容時逾時照舊是 deepseek_timeout，不會被改成 deepseek_invalid_json", async () => {
  const original = globalThis.fetch;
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
    const msg = await expectThrowMessage(() =>
      callDeepSeek({
        apiKey: "k",
        messages: [],
        maxTokens: 10,
        temperature: 0.5,
        timeoutMs: 10,
      })
    );
    assertEquals(msg, "deepseek_timeout");
  } finally {
    globalThis.fetch = original;
  }
});
