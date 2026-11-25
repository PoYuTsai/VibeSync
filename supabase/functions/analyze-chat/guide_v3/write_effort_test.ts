// 寫卡提高思考量（開關 ANALYZE_GUIDE_V3_WRITER_EFFORT；Bruce 2026-11-24 修改規格第 2 版第 5 節）在模型呼叫這一層的測試：開了只有
// 寫卡那一次的 effort 與思考餘裕換新的，讀局面與說明照舊；備援換到別的模型時照各自的預設；沒開時寫卡的請求一個欄位都不變。
// fetch 是替身，不連網。從正式入口走的在 phase2_flags_handler_test.ts。
//
// 寫卡的 streaming_fallback.ts 一載入就存下 fetch：轉接器要放第一個 import。
import "../test_fetch_dispatcher.ts";
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  SONNET_5_5_EFFORT,
  SONNET_5_5_MODEL,
  SONNET_5_5_THINKING_HEADROOM_TOKENS,
  SONNET_5_MODEL,
} from "../../_shared/model_request_params.ts";
import { EXPLAIN_SCHEMA } from "./explain.ts";
import {
  createGuideV3ModelCalls,
  GUIDE_V3_EXPLAIN_MAX_TOKENS,
  GUIDE_V3_READ_MAX_TOKENS,
  GUIDE_V3_WRITE_MAX_TOKENS,
  GUIDE_V3_WRITE_RAISED_EFFORT,
  GUIDE_V3_WRITE_RAISED_THINKING_HEADROOM_TOKENS,
} from "./model_calls.ts";
import { fakeWriteResponse } from "./v3_stream_harness.ts";

type Body = Record<string, unknown>;

async function withFetch<T>(
  respond: (body: Body, n: number) => Response,
  run: (bodies: Body[]) => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  const bodies: Body[] = [];
  globalThis.fetch = (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Body;
    bodies.push(body);
    return Promise.resolve(respond(body, bodies.length));
  };
  try {
    return await run(bodies);
  } finally {
    globalThis.fetch = original;
  }
}

const CARD = JSON.stringify({
  card: 1,
  messages: ["夜市吃到走不動也太幸福"],
  hasInventedDetail: false,
});
const jsonOk = (text: string) =>
  Response.json({
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 900, output_tokens: 40 },
  });
const respond = (body: Body) =>
  body.stream === true ? fakeWriteResponse([CARD]) : jsonOk("{}");

function calls(writeEffortRaised?: boolean) {
  return createGuideV3ModelCalls({
    apiKey: "test-key",
    requestType: "analyze",
    tier: "essential",
    explain: true,
    ...(writeEffortRaised === undefined ? {} : { writeEffortRaised }),
  });
}

const writeRequest = () => ({
  runId: "run-effort",
  system: "寫卡系統提示",
  user: "## 卡片規格（照順序寫，一共 1 張）",
  deadlineAtMs: Date.now() + 60_000,
});

async function write(c: ReturnType<typeof calls>) {
  const out = await c.callWrite(writeRequest());
  let text = "";
  for await (const chunk of out.textStream) text += chunk;
  return { model: out.model, text };
}

Deno.test("暫定值：提高後是 medium，思考餘裕比共用的 4000 大", () => {
  assertEquals(SONNET_5_5_EFFORT, "low");
  assertEquals(GUIDE_V3_WRITE_RAISED_EFFORT, "medium");
  assertEquals(GUIDE_V3_WRITE_RAISED_THINKING_HEADROOM_TOKENS, 8000);
  assert(
    GUIDE_V3_WRITE_RAISED_THINKING_HEADROOM_TOKENS >
      SONNET_5_5_THINKING_HEADROOM_TOKENS,
  );
});

Deno.test("寫卡呼叫沒開（沒給或 false）：Sonnet 5.5、adaptive thinking、effort low、max_tokens 是 2500 加共用的思考餘裕；兩種寫法的請求一字不差", async () => {
  await withFetch(respond, async (bodies) => {
    const unset = await write(calls());
    await write(calls(false));
    assertEquals(unset.model, SONNET_5_5_MODEL);
    assert(unset.text.includes("夜市吃到走不動"));
    assertEquals(bodies.length, 2);
    assertEquals(JSON.stringify(bodies[1]), JSON.stringify(bodies[0]));
    const body = bodies[0];
    assertEquals(body.model, SONNET_5_5_MODEL);
    assertEquals(body.stream, true);
    assertEquals(body.thinking, { type: "adaptive", display: "omitted" });
    assertEquals(body.output_config, { effort: "low" });
    assertEquals(
      body.max_tokens,
      GUIDE_V3_WRITE_MAX_TOKENS + SONNET_5_5_THINKING_HEADROOM_TOKENS,
    );
    assertEquals(body.max_tokens, 6500);
  });
});

Deno.test("寫卡呼叫開了：只有 effort（medium）與 max_tokens（2500 加 8000）變，模型、thinking、system、messages 都跟沒開一樣", async () => {
  await withFetch(respond, async (bodies) => {
    await write(calls(false));
    const raised = await write(calls(true));
    assertEquals(raised.model, SONNET_5_5_MODEL);
    const [off, on] = bodies;
    assertEquals(on.output_config, { effort: "medium" });
    assertEquals(on.max_tokens, 10500);
    assertEquals(
      on.max_tokens,
      GUIDE_V3_WRITE_MAX_TOKENS +
        GUIDE_V3_WRITE_RAISED_THINKING_HEADROOM_TOKENS,
    );
    assertEquals(on.thinking, off.thinking);
    // 其他欄位一個都不變。
    const rest = ({ output_config: _o, max_tokens: _m, ...others }: Body) =>
      JSON.stringify(others);
    assertEquals(rest(on), rest(off));
    assertEquals(Object.keys(on).sort(), Object.keys(off).sort());
  });
});

Deno.test("開了之後讀局面與說明的請求照舊：effort low、各自原本的 max_tokens", async () => {
  await withFetch(respond, async (bodies) => {
    for (const raised of [false, true]) {
      const c = calls(raised);
      await c.callRead({ ...writeRequest(), system: "讀局面", schema: {} });
      await c.callExplain!({
        ...writeRequest(),
        system: "說明",
        schema: EXPLAIN_SCHEMA,
      });
    }
    const [readOff, explainOff, readOn, explainOn] = bodies;
    assertEquals(JSON.stringify(readOn), JSON.stringify(readOff));
    assertEquals(JSON.stringify(explainOn), JSON.stringify(explainOff));
    for (const body of [readOn, explainOn]) {
      assertEquals(
        (body.output_config as { effort?: string }).effort,
        "low",
      );
    }
    assertEquals(
      readOn.max_tokens,
      GUIDE_V3_READ_MAX_TOKENS + SONNET_5_5_THINKING_HEADROOM_TOKENS,
    );
    assertEquals(
      explainOn.max_tokens,
      GUIDE_V3_EXPLAIN_MAX_TOKENS + SONNET_5_5_THINKING_HEADROOM_TOKENS,
    );
  });
});

Deno.test("開了、主模型一直過載：備援換到 Sonnet 5、4.6 時照各自的預設（不帶 effort、max_tokens 回到 2500）", async () => {
  await withFetch(
    (_body, n) =>
      n < 3
        ? Response.json({ error: { type: "overloaded_error" } }, {
          status: 529,
        })
        : fakeWriteResponse([CARD]),
    async (bodies) => {
      const out = await write(calls(true));
      assertEquals(out.model, "claude-sonnet-4-6");
      assertEquals(
        bodies.map((b) => [
          b.model,
          b.max_tokens,
          b.thinking,
          b.output_config,
        ]),
        [
          [
            SONNET_5_5_MODEL,
            10500,
            { type: "adaptive", display: "omitted" },
            { effort: "medium" },
          ],
          [SONNET_5_MODEL, 2500, { type: "disabled" }, undefined],
          ["claude-sonnet-4-6", 2500, undefined, undefined],
        ],
      );
    },
  );
});
