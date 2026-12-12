import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import {
  HAIKU_5_5_PRICING,
  SONNET_5_5_PRICING,
} from "../../supabase/functions/_shared/model_pricing.ts";
import {
  maxTokensFor,
  modelRequestParams,
  SONNET_5_5_MODEL,
  SONNET_5_MODEL,
} from "../../supabase/functions/_shared/model_request_params.ts";
import {
  anthropicRequestBody,
  callAnthropic,
  createEvalCaller,
  createPaidGate,
  type ModelReply,
  paidRunLimits,
  promptChars,
  reservationUsdFor,
  suggestedBudgetUsd,
} from "./mod.ts";

const USAGE = {
  inputTokens: 100,
  outputTokens: 20,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

const ok = (raw = "好"): ModelReply => ({
  status: 200,
  usage: USAGE,
  raw,
  stopReason: "end_turn",
  error: null,
});

function memoryJournal() {
  const lines: Record<string, unknown>[] = [];
  return {
    lines,
    append: (entry: Record<string, unknown>) => {
      lines.push(entry);
      return Promise.resolve();
    },
    flush: () => Promise.resolve(),
  };
}

function harness(replies: readonly ModelReply[], maxCalls = 10) {
  const requests = memoryJournal();
  const responses = memoryJournal();
  const gate = createPaidGate({
    maxCalls,
    budgetUsd: 1,
    pricingFor: () => HAIKU_5_5_PRICING,
  });
  let sent = 0;
  const caller = createEvalCaller({
    gate,
    requests,
    responses,
    send: () => Promise.resolve(replies[sent++]),
    now: () => 0,
  });
  const call = (id: string) =>
    caller.call({
      id,
      model: "claude-haiku-5-5",
      body: {},
      chars: 100,
      maxTokens: 50,
    });
  return { requests, responses, gate, call, sentCount: () => sent };
}

Deno.test("共用呼叫：每一筆都留下原文、停止原因與用量，流水先記送出、再記結果", async () => {
  const h = harness([ok("第一張的回覆")]);
  const sent = await h.call("card-1");
  assert(sent);
  await sent.finish({ usable: true });
  assertEquals(h.responses.lines, [{
    seq: 1,
    id: "card-1",
    model: "claude-haiku-5-5",
    status: 200,
    stopReason: "end_turn",
    usage: USAGE,
    ms: 0,
    text: "第一張的回覆",
  }]);
  assertEquals(h.requests.lines.map((l) => l.phase), ["send", "done"]);
  assert(typeof sent.call.actualUsd === "number" && sent.call.actualUsd > 0);
  assertEquals(h.gate.stopped(), false);
});

Deno.test("共用呼叫：被上限切斷的那一筆，原文與 max_tokens 照樣留著", async () => {
  const h = harness([{ ...ok('{"a":tr'), stopReason: "max_tokens" }]);
  const sent = await h.call("card-1");
  assert(sent);
  await sent.finish({ usable: false, invalidCode: "INVALID_CONTENT" });
  assertEquals(h.responses.lines[0].text, '{"a":tr');
  assertEquals(h.responses.lines[0].stopReason, "max_tokens");
  assertEquals(h.requests.lines[1].check, "INVALID_CONTENT");
});

Deno.test("共用呼叫：模型呼叫失敗不會安靜變成空值——記下固定代碼、整批停，後面的不再送", async () => {
  const failed: ModelReply = {
    status: 529,
    usage: null,
    raw: null,
    stopReason: null,
    error: "HTTP_ERROR",
  };
  const h = harness([failed, ok()]);
  const sent = await h.call("card-1");
  assert(sent);
  await sent.finish({ usable: false });
  assertEquals(h.requests.lines[1].phase, "failed");
  assertEquals(h.requests.lines[1].error, "HTTP_ERROR");
  assertEquals(h.gate.stopped(), true);
  assertEquals(await h.call("card-2"), null);
  assertEquals(h.sentCount(), 1);
});

Deno.test("共用呼叫：有回覆但沒有可信的用量，保留預留額、整批停", async () => {
  const h = harness([{ ...ok(), usage: null }, ok()]);
  const sent = await h.call("card-1");
  assert(sent);
  assertEquals(sent.call.actualUsd, null);
  assertEquals(h.gate.stopped(), true);
  assertEquals(await h.call("card-2"), null);
});

Deno.test("共用呼叫：連續 3 筆內容不合格就整批停；中間有一筆合格就重算", async () => {
  const h = harness([ok(), ok(), ok(), ok(), ok(), ok()]);
  for (const usable of [false, false, true, false, false]) {
    const sent = await h.call("x");
    assert(sent);
    await sent.finish({ usable });
    assertEquals(h.gate.stopped(), false);
  }
  const last = await h.call("x");
  assert(last);
  await last.finish({ usable: false });
  assertEquals(h.gate.stopped(), true);
});

Deno.test("共用呼叫：到次數上限就不送；send 丟錯時記 failed、整批停、錯誤照樣往外丟", async () => {
  const capped = harness([ok(), ok()], 1);
  const first = await capped.call("a");
  assert(first);
  await first.finish({ usable: true });
  assertEquals(await capped.call("b"), null);
  assertEquals(capped.sentCount(), 1);

  const requests = memoryJournal();
  const gate = createPaidGate({
    maxCalls: 5,
    budgetUsd: 1,
    pricingFor: () => HAIKU_5_5_PRICING,
  });
  const caller = createEvalCaller({
    gate,
    requests,
    responses: memoryJournal(),
    send: () => Promise.reject(new Error("斷線")),
  });
  await assertRejects(() =>
    caller.call({ id: "a", model: "m", body: {}, chars: 10, maxTokens: 10 })
  );
  assertEquals(gate.stopped(), true);
  assertEquals(requests.lines.at(-1)?.phase, "failed");
});

Deno.test("付費閘門：單價由呼叫端給；預留＝輸入全用快取寫入價＋輸出用滿上限", () => {
  assertAlmostEquals(
    reservationUsdFor(SONNET_5_5_PRICING, 1000, 5500),
    (2000 * 2.5 + 5500 * 10) / 1e6,
    1e-12,
  );
  const seen: number[] = [];
  const gate = createPaidGate({
    maxCalls: 2,
    budgetUsd: 1,
    pricingFor: (input) => {
      seen.push(input);
      return HAIKU_5_5_PRICING;
    },
  });
  const held = gate.reserve(1000, 100);
  assert(held);
  assertEquals(seen, [2000]);
  // 前一筆還沒結算就要送下一筆：整批停。
  assertEquals(gate.reserve(1000, 100), null);
  assertEquals(gate.stopped(), true);
  assertEquals(suggestedBudgetUsd(0, 0), 1);
  assertEquals(suggestedBudgetUsd(1, 0.2), 2);
});

Deno.test("付費閘門：上限是 getter（不是自己的欄位）也照樣生效", () => {
  const limits = new (class {
    get maxCalls() {
      return 1;
    }
    get budgetUsd() {
      return 0.0001;
    }
    get pricingFor() {
      return () => HAIKU_5_5_PRICING;
    }
  })();
  assertEquals(createPaidGate(limits).reserve(1000, 1000), null);
});

Deno.test("真跑的旗標：四個缺一個就拒絕；沒帶 --run 是乾跑", () => {
  const base = { run: true, confirmPaid: true, maxCalls: 3, budgetUsd: 1 };
  assertEquals(paidRunLimits(base), { maxCalls: 3, budgetUsd: 1 });
  assertEquals(
    paidRunLimits({ ...base, run: false, confirmPaid: false }),
    null,
  );
  assertThrows(() => paidRunLimits({ ...base, confirmPaid: false }));
  assertThrows(() => paidRunLimits({ ...base, maxCalls: null }));
  assertThrows(() => paidRunLimits({ ...base, budgetUsd: null }));
  assertThrows(() => paidRunLimits({ ...base, maxCalls: 1.5 }));
  assertThrows(() => paidRunLimits({ ...base, budgetUsd: Number.NaN }));
  assertThrows(() => paidRunLimits({ ...base, run: false }));
});

Deno.test("請求的 thinking、effort、max_tokens 跟正式環境用同一份設定，不手抄", () => {
  for (const model of [SONNET_5_MODEL, SONNET_5_5_MODEL, "claude-haiku-4-5"]) {
    const body = anthropicRequestBody({
      model,
      visibleMaxTokens: 800,
      system: "系統",
      user: "使用者",
    });
    assertEquals(body.max_tokens, maxTokensFor(model, 800));
    const expected = modelRequestParams(model, {});
    assertEquals(body.thinking, expected.thinking);
    assertEquals(body.output_config, expected.output_config);
    assertEquals(promptChars(body), { system: 2, user: 3 });
  }
});

Deno.test("直接呼叫模型：文字不假設在第一個區塊；連線失敗、不是 2xx、沒有文字都回固定代碼不丟錯", async () => {
  const reply = (status: number, json: unknown) =>
    (() =>
      Promise.resolve(
        new Response(JSON.stringify(json), { status }),
      )) as typeof fetch;
  const good = await callAnthropic(
    reply(200, {
      content: [{ type: "thinking" }, { type: "text", text: "答案" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 5, output_tokens: 2 },
    }),
    "k",
    {},
  );
  assertEquals(good.raw, "答案");
  assertEquals(good.error, null);
  assertEquals(good.usage?.inputTokens, 5);
  const empty = await callAnthropic(
    reply(200, { content: [{ type: "thinking" }], stop_reason: "max_tokens" }),
    "k",
    {},
  );
  assertEquals(empty.error, "INVALID_REPLY");
  assertEquals(empty.stopReason, "max_tokens");
  assertEquals(
    (await callAnthropic(reply(500, {}), "k", {})).error,
    "HTTP_ERROR",
  );
  const down = await callAnthropic(
    (() => Promise.reject(new Error("x-api-key: k"))) as typeof fetch,
    "k",
    {},
  );
  assertEquals(down.error, "CONNECTION_FAILED");
});

// ── 新工具一律走共用呼叫程式 ─────────────────────────────────────────────────
// 2026-12-12 之前就自己寫模型網址的檔案（測試檔不掃、不列）。這份清單只能變短：舊工具下次要重跑、改成走 eval-kit 之後把它拿掉。
// 新的評測工具不准加進來——從 tools/eval-kit/mod.ts 拿 callAnthropic／createEvalCaller，
// DeepSeek 用正式環境的 supabase/functions/practice-chat/deepseek.ts。
const LEGACY_DIRECT_CALLERS = new Set([
  "tools/analyze-v2-blackbox/run_blackbox.ts",
  "tools/analyze-v2-blackbox/run_critic.ts",
  "tools/circle-reply-sample/run.ts",
  "tools/coach-about-me-eval/judge.ts",
  "tools/coach-about-me-eval/lib.ts",
  "tools/guide-v3-memory-blackbox/run.ts",
  "tools/guide-v3-safety-blackbox/run.ts",
  "tools/moments-selfie-blackbox/run.ts",
  "tools/new-topic-two-stage-eval/run.ts",
  "tools/opener-blackbox/run.ts",
  "tools/opener-plan-write-eval/lib.ts",
  "tools/opener-prompt-ab/run_blackbox.ts",
  "tools/opener-repair-replay/run.ts",
  "tools/opener-two-stage-eval/naturalness-run.ts",
  "tools/opener-two-stage-eval/run.ts",
  "tools/practice-agency-eval/classifier_recall.ts",
  "tools/practice-agency-eval/classifier_replay.ts",
  "tools/practice-agency-eval/hint_debrief_spotcheck.ts",
  "tools/practice-agency-eval/judge_agency.ts",
  "tools/practice-agency-eval/offense_recall.ts",
  "tools/practice-agency-eval/run_agency.ts",
  "tools/practice-behavior-smoke/run_smoke.ts",
  "tools/practice-debrief-photo-evidence-blackbox/run.ts",
  "tools/practice-difficulty-bakeoff/bakeoff.ts",
  "tools/practice-reply-style-eval/coach_replay.ts",
  "tools/practice-reply-style-eval/coach_smoke.ts",
  "tools/practice-reply-style-eval/judge.ts",
  "tools/practice-reply-style-eval/run_baseline.ts",
  "tools/v3-card-check-eval/check.ts",
  "tools/v3-card-refine-blackbox/rollback_check.ts",
  "tools/v3-card-refine-blackbox/run.ts",
  "tools/v3-card-variety-blackbox/run.ts",
  "tools/v3-prev-round-blackbox/run.ts",
]);

const ENDPOINT = /api\.(anthropic|deepseek)\.com/;

async function* sourceFiles(dir: URL): AsyncGenerator<URL> {
  for await (const entry of Deno.readDir(dir)) {
    if (entry.name === "out" || entry.name === "node_modules") continue;
    const url = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) yield* sourceFiles(url);
    // 測試檔不掃：測試可以斷言假請求的網址，那不是在呼叫模型。
    else if (
      /\.(ts|mjs|js|py)$/.test(entry.name) && !/_test\.ts$/.test(entry.name)
    ) yield url;
  }
}

Deno.test("tools/ 底下新的檔案不准自己寫模型網址：一律走 eval-kit（清單只列 12/12 以前的舊工具）", async () => {
  const toolsRoot = new URL("../", import.meta.url);
  const repoRoot = new URL("../", toolsRoot);
  const found = new Set<string>();
  for await (const url of sourceFiles(toolsRoot)) {
    if (ENDPOINT.test(await Deno.readTextFile(url))) {
      found.add(url.pathname.slice(repoRoot.pathname.length));
    }
  }
  found.delete("tools/eval-kit/anthropic.ts");
  const added = [...found].filter((f) => !LEGACY_DIRECT_CALLERS.has(f)).sort();
  assertEquals(
    added,
    [],
    "這些檔案自己寫了模型網址；改成從 tools/eval-kit/mod.ts 呼叫（說明見 tools/eval-kit/README.md）",
  );
  const stale = [...LEGACY_DIRECT_CALLERS].filter((f) => !found.has(f)).sort();
  assertEquals(stale, [], "這些檔案已經不自己寫模型網址了，把它們從清單拿掉");
});
