// 回覆卡三項檢查離線驗證工具（check.ts）的測試：資料、送給模型的內容、付費閘門、一張接一張送的流程、合併與報表、命令列。
// 全部用假的 fetch 與假的檔案，不連網、不花錢、不讀金鑰。
import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import {
  createJournal,
  fetchJudge,
  type JudgeReply,
  redactor,
} from "../v3-card-variety-blackbox/run.ts";
import {
  type Answer,
  CHECK_EXAMPLES,
  CHECK_SCHEMA,
  CHECK_SYSTEM,
  type CheckCard,
  checkRequestBody,
  checkReservationUsd,
  type CheckResult,
  checkUserPrompt,
  checkVersion,
  cohenKappa,
  createCheckGate,
  EFFORT,
  estimateRun,
  hitAny,
  hitStats,
  ITEMS,
  type Label,
  type Line,
  loadAnalysts,
  loadCards,
  loadLabels,
  MAX_TOKENS,
  mergeResults,
  MODEL,
  parseCheck,
  parseOptions,
  passes,
  percentile,
  type ProviderCall,
  renderReport,
  type ResultsFile,
  runChecks,
  tagDir,
} from "./check.ts";

const DATA = new URL("data/", import.meta.url);
const readData = async (name: string) =>
  JSON.parse(await Deno.readTextFile(new URL(name, DATA)));

const NO: Answer = {
  selfArranging: false,
  teasingHer: false,
  commentingOnTalk: false,
};
const answerJson = (a: Answer) => JSON.stringify(a);

// ── 資料 ────────────────────────────────────────────────────────────────────

Deno.test("資料：690 張（現在這一版 342、舊版 348），標記的比例跟 11/27 研究一樣，分析員各自分類自己那一批", async () => {
  const cards = loadCards(await readData("cards.json"));
  const labels = loadLabels(await readData("labels.json"), cards);
  const analysts = loadAnalysts(await readData("analysts.json"), cards);
  assertEquals(cards.length, 690);
  const ids = (batch: string) =>
    cards.filter((c) => c.batch === batch).map((c) => c.id).sort();
  assertEquals(ids("current").length, 342);
  assertEquals(ids("old").length, 348);
  const count = (batch: string, label: Label) =>
    ids(batch).filter((id) => labels.get(id) === label).length;
  // 研究：現在這一版尷尬 112（32.7%）、打勾 97（28.4%）；舊版尷尬 44.0%、打勾 19.8%。
  assertEquals([count("current", "awk"), count("current", "ok")], [112, 97]);
  assertEquals([count("old", "awk"), count("old", "ok")], [153, 69]);
  assertEquals([...analysts.keys()].sort(), ["coder1", "coder2", "coderOld"]);
  assertEquals([...analysts.get("coder1")!.keys()].sort(), ids("current"));
  assertEquals([...analysts.get("coder2")!.keys()].sort(), ids("current"));
  assertEquals([...analysts.get("coderOld")!.keys()].sort(), ids("old"));
  for (const card of cards) {
    assert(card.conversation.length >= 2, card.id);
    assert(card.card.length >= 1, card.id);
  }
});

Deno.test("資料：兩位分析員之間的一致度跟研究寫的一樣（0.97、0.98、0.76）", async () => {
  const cards = loadCards(await readData("cards.json"));
  const analysts = loadAnalysts(await readData("analysts.json"), cards);
  const one = analysts.get("coder1")!;
  const two = analysts.get("coder2")!;
  const ids = [...one.keys()];
  const kappa = ITEMS.map((item) =>
    cohenKappa(
      ids.map((id) => one.get(id)![item]),
      ids.map((id) => two.get(id)![item]),
    )!.toFixed(2)
  );
  assertEquals(kappa, ["0.97", "0.98", "0.76"]);
});

const QUESTIONS: Record<string, Line[]> = {
  q1: [{ who: "他", text: "週末要幹嘛" }, {
    who: "她",
    text: "想去那家新開的甜點店",
  }],
};

Deno.test("loadCards：格式不對、編號重複、找不到那一題的對話都丟錯", () => {
  const card = {
    id: "a",
    batch: "current",
    version: "v",
    question: "q1",
    card: ["哪一家"],
  };
  assertEquals(
    loadCards({ questions: QUESTIONS, cards: [card] })[0].conversation,
    QUESTIONS.q1,
  );
  assertThrows(() => loadCards({ cards: [card] }));
  assertThrows(() => loadCards({ questions: QUESTIONS, cards: [card, card] }));
  assertThrows(() =>
    loadCards({ questions: QUESTIONS, cards: [{ ...card, question: "q2" }] })
  );
  assertThrows(() =>
    loadCards({ questions: QUESTIONS, cards: [{ ...card, batch: "new" }] })
  );
  assertThrows(() =>
    loadCards({ questions: QUESTIONS, cards: [{ ...card, card: [] }] })
  );
  assertThrows(() =>
    loadCards({
      questions: { q1: [{ who: "路人", text: "嗨" }] },
      cards: [card],
    })
  );
});

Deno.test("loadLabels、loadAnalysts：跟卡對不起來、看不懂的值都丟錯", () => {
  const cards = loadCards({
    questions: QUESTIONS,
    cards: [
      { id: "a", batch: "current", version: "v", question: "q1", card: ["x"] },
      { id: "b", batch: "old", version: "v", question: "q1", card: ["y"] },
    ],
  });
  assertEquals(
    [...loadLabels({ labels: { a: "ok", b: "awk" } }, cards)],
    [["a", "ok"], ["b", "awk"]],
  );
  assertThrows(() => loadLabels({ labels: { a: "ok" } }, cards));
  assertThrows(() => loadLabels({ labels: { a: "ok", b: "meh" } }, cards));
  assertThrows(() =>
    loadLabels({ labels: { a: "ok", b: "awk", c: "none" } }, cards)
  );
  const analysts = loadAnalysts(
    { analysts: { coder1: { a: "FE", b: "" } } },
    cards,
  );
  assertEquals(analysts.get("coder1")!.get("a"), {
    selfArranging: true,
    teasingHer: false,
    commentingOnTalk: true,
  });
  assertEquals(analysts.get("coder1")!.get("b"), NO);
  assertThrows(() => loadAnalysts({ analysts: { coder1: { c: "F" } } }, cards));
  assertThrows(() => loadAnalysts({ analysts: { coder1: { a: "G" } } }, cards));
});

// ── 送給模型的內容 ──────────────────────────────────────────────────────────

Deno.test("送給模型的只有對話與卡片文字：就算標記混進卡片物件，也不會出現在請求裡", async () => {
  const cards = loadCards(await readData("cards.json"));
  const labels = loadLabels(await readData("labels.json"), cards);
  for (const card of cards) {
    const tainted = {
      ...card,
      label: "LABEL_SENTINEL_" + labels.get(card.id),
      id: "ID_SENTINEL",
      version: "VERSION_SENTINEL",
    };
    const body = JSON.stringify(checkRequestBody(tainted));
    assert(!body.includes("SENTINEL"), card.id);
    const user = checkUserPrompt(card);
    for (const line of card.conversation) {
      assert(user.includes(`${line.who}：${line.text}`), card.id);
    }
    assert(user.endsWith(`回覆卡：\n${card.card.join("⏎")}`), card.id);
  }
});

Deno.test("請求：Haiku 5.5、思考量 low、回固定格式的 JSON、系統提示詞可以快取；沒有取樣參數", () => {
  const body = checkRequestBody({
    conversation: QUESTIONS.q1,
    card: ["哪一家", "我也想去"],
  });
  assertEquals(body.model, "claude-haiku-5-5");
  assertEquals(MODEL, "claude-haiku-5-5");
  assertEquals(body.max_tokens, MAX_TOKENS);
  assertEquals(body.output_config, {
    effort: EFFORT,
    format: { type: "json_schema", schema: CHECK_SCHEMA },
  });
  assertEquals(body.system, [{
    type: "text",
    text: CHECK_SYSTEM,
    cache_control: { type: "ephemeral" },
  }]);
  assertEquals(body.messages, [{
    role: "user",
    content:
      "聊天的最後幾則：\n他：週末要幹嘛\n她：想去那家新開的甜點店\n\n回覆卡：\n哪一家⏎我也想去",
  }]);
  for (const key of ["temperature", "top_p", "top_k", "thinking"]) {
    assert(!(key in body), key);
  }
  assertEquals(CHECK_SCHEMA.required, [...ITEMS]);
  for (const item of ITEMS) assert(CHECK_SYSTEM.includes(item), item);
});

Deno.test("checkVersion：同一份設定每次都一樣（64 個十六進位字）", async () => {
  const one = await checkVersion();
  assertEquals(one, await checkVersion());
  assert(/^[0-9a-f]{64}$/.test(one));
});

Deno.test("parseCheck：剛好三個 true／false 才收（包一層 ```json 也收）；少一項、多一項、不是 boolean、不是 JSON 都不收", () => {
  const yes = {
    selfArranging: true,
    teasingHer: false,
    commentingOnTalk: true,
  };
  assertEquals(parseCheck(JSON.stringify(yes)), yes);
  assertEquals(parseCheck(` \n${JSON.stringify(yes)}\n`), yes);
  assertEquals(parseCheck("```json\n" + JSON.stringify(yes) + "\n```"), yes);
  assertEquals(parseCheck("```\n" + JSON.stringify(yes) + "\n```"), yes);
  for (
    const bad of [
      "",
      "true",
      "[true, false, true]",
      '{"selfArranging": true, "teasingHer": false}',
      '{"selfArranging": true, "teasingHer": false, "commentingOnTalk": "no"}',
      '{"selfArranging": true, "teasingHer": false, "commentingOnTalk": false, "note": "x"}',
      '我覺得 {"selfArranging": true, "teasingHer": false, "commentingOnTalk": false}',
      "null",
    ]
  ) {
    assertEquals(parseCheck(bad), null, bad);
  }
  assert(hitAny({ ...NO, teasingHer: true }));
  assert(!hitAny(NO));
});

// ── 付費閘門 ────────────────────────────────────────────────────────────────

const call = (reservation: number): ProviderCall => ({
  model: MODEL,
  status: 200,
  sent: true,
  reservationUsd: reservation,
  actualUsd: null,
  usage: null,
});

const usage = (input: number, output: number) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});

Deno.test("閘門：預留用 Haiku 5.5 的快取寫入單價、輸出全滿；結算照實際用量；沒有用量就保留預留額、整批停", () => {
  // 1000 字 × 2 token／字 × $0.125／M ＋ 1024 × $0.5／M。
  assertEquals(
    checkReservationUsd(1000, 1024),
    (2000 * 0.125 + 1024 * 0.5) / 1_000_000,
  );
  // 超過 10 萬 token 整次改用長 prompt 的單價。
  assertEquals(
    checkReservationUsd(60_000, 1024),
    (120_000 * 0.625 + 1024 * 2.5) / 1_000_000,
  );
  const gate = createCheckGate({ maxCalls: 5, budgetUsd: 1 });
  const held = gate.reserve(1000, 1024)!;
  assertEquals(held.seq, 1);
  assertEquals(gate.totals().spentUsd, held.reservation);
  // 上一筆還沒結算就不准送下一筆。
  const again = createCheckGate({ maxCalls: 5, budgetUsd: 1 });
  again.reserve(1000, 1024);
  assertEquals(again.reserve(1000, 1024), null);
  assert(again.stopped());
  const settled = call(held.reservation);
  gate.settle(settled, held.reservation, 1000, usage(900, 30));
  assertEquals(settled.actualUsd, (900 * 0.1 + 30 * 0.5) / 1_000_000);
  assertAlmostEquals(gate.totals().spentUsd, settled.actualUsd!, 1e-15);
  assert(!gate.stopped());
  const second = gate.reserve(1000, 1024)!;
  const lost = call(second.reservation);
  gate.settle(lost, second.reservation, 1000, null);
  assert(gate.stopped());
  assertEquals(lost.actualUsd, null);
  assertAlmostEquals(
    gate.totals().spentUsd,
    settled.actualUsd! + second.reservation,
    1e-15,
  );
  assertEquals(gate.reserve(10, 10), null);
});

Deno.test("閘門：到次數上限、或已花費＋預留超過預算就整批停", () => {
  const capped = createCheckGate({ maxCalls: 1, budgetUsd: 1 });
  const one = capped.reserve(100, 100)!;
  capped.settle(call(one.reservation), one.reservation, 100, usage(100, 10));
  assertEquals(capped.reserve(100, 100), null);
  assert(capped.stopped());
  const broke = createCheckGate({ maxCalls: 10, budgetUsd: 0.0001 });
  assertEquals(broke.reserve(1000, 1024), null);
  assert(broke.stopped());
});

Deno.test("estimateRun：一般估價比上限小；建議預算至少 1、進位到 0.5；沒有卡也不會壞", async () => {
  const cards = loadCards(await readData("cards.json"));
  const all = estimateRun(cards);
  assertEquals(all.calls, 690);
  assert(all.typicalUsd > 0 && all.typicalUsd < all.upperBoundUsd);
  assert(all.suggestedBudgetUsd >= 1);
  assertEquals(
    all.suggestedBudgetUsd * 2,
    Math.round(all.suggestedBudgetUsd * 2),
  );
  assertEquals(estimateRun([]).calls, 0);
  assertEquals(estimateRun([]).suggestedBudgetUsd, 1);
});

// ── 一張接一張送 ────────────────────────────────────────────────────────────

function sampleCards(n: number): CheckCard[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `c${i + 1}`,
    batch: i % 2 === 0 ? "current" : "old",
    version: "v",
    question: "q1",
    conversation: QUESTIONS.q1,
    card: [`卡 ${i + 1}`],
  }));
}

const okReply = (answer: Answer = NO): JudgeReply => ({
  status: 200,
  usage: usage(800, 40),
  raw: answerJson(answer),
  stopReason: "end_turn",
  error: null,
});

/// 假的流水與存檔：照順序記下每一件事。
function harness(
  replies: readonly JudgeReply[],
  options: { maxCalls?: number; done?: string[]; cards?: number } = {},
) {
  const events: string[] = [];
  const saved: CheckResult[][] = [];
  const sent: Record<string, unknown>[] = [];
  let tick = 0;
  const gate = createCheckGate({
    maxCalls: options.maxCalls ?? 100,
    budgetUsd: 10,
  });
  const deps = {
    cards: sampleCards(options.cards ?? replies.length),
    done: new Set(options.done ?? []),
    gate,
    requests: {
      append: (entry: Record<string, unknown>) => {
        events.push(`request:${entry.id}:${entry.phase}`);
        return Promise.resolve();
      },
    },
    responses: {
      append: (entry: Record<string, unknown>) => {
        events.push(`response:${entry.id}`);
        return Promise.resolve();
      },
      flush: () => {
        events.push("flush");
        return Promise.resolve();
      },
    },
    send: (body: Record<string, unknown>) => {
      const reply = replies[sent.length];
      sent.push(body);
      events.push(`send:${sent.length}`);
      return Promise.resolve(reply);
    },
    save: (results: readonly CheckResult[]) => {
      events.push("save");
      saved.push(structuredClone([...results]));
      return Promise.resolve();
    },
    now: () => (tick += 250),
  };
  return { deps, events, saved, sent, gate };
}

Deno.test("runChecks：全部順利——每張送一次；上一張的原文落盤才送下一張；每張回來就整份存；花費照實際用量", async () => {
  const yes = { ...NO, selfArranging: true };
  const h = harness([okReply(), okReply(yes)]);
  const results = await runChecks(h.deps);
  assertEquals(results.map((r) => [r.id, r.status, r.answer]), [
    ["c1", "OK", NO],
    ["c2", "OK", yes],
  ]);
  assertEquals(h.events, [
    "flush",
    "request:c1:send",
    "send:1",
    "response:c1",
    "request:c1:done",
    "save",
    "flush",
    "request:c2:send",
    "send:2",
    "response:c2",
    "request:c2:done",
    "save",
  ]);
  assertEquals(h.saved.length, 2);
  assertEquals(h.saved[0][1].status, "NOT_RUN_CAP_OR_STOP");
  assertEquals(results[0].ms, 250);
  assertEquals(results[0].actualUsd, (800 * 0.1 + 40 * 0.5) / 1_000_000);
  assertEquals(h.gate.totals().calls, 2);
  assertEquals(h.sent[1], checkRequestBody(h.deps.cards[1]));
});

Deno.test("runChecks：不是 2xx、沒有用量——保留預留額、整批停，後面的卡都不送", async () => {
  const h = harness([
    okReply(),
    {
      status: 529,
      usage: null,
      raw: null,
      stopReason: null,
      error: "HTTP_ERROR",
    },
    okReply(),
  ]);
  const results = await runChecks(h.deps);
  assertEquals(results.map((r) => r.status), [
    "OK",
    "HTTP_ERROR",
    "NOT_RUN_CAP_OR_STOP",
  ]);
  assertEquals(h.sent.length, 2);
  assert(h.gate.stopped());
  assertEquals(results[1].actualUsd, null);
  assertAlmostEquals(
    h.gate.totals().spentUsd,
    results[0].actualUsd! + results[1].reservationUsd!,
    1e-15,
  );
});

Deno.test("runChecks：有用量但沒有文字（被上限切斷、被拒答）也整批停", async () => {
  const h = harness([
    {
      status: 200,
      usage: usage(800, 1024),
      raw: null,
      stopReason: "max_tokens",
      error: "INVALID_REPLY",
    },
    okReply(),
  ]);
  const results = await runChecks(h.deps);
  assertEquals(results.map((r) => r.status), [
    "INVALID_REPLY",
    "NOT_RUN_CAP_OR_STOP",
  ]);
  assertEquals(results[0].stopReason, "max_tokens");
  assertEquals(h.sent.length, 1);
});

Deno.test("runChecks：回覆不合格的那張照樣記下原文與花費；連續 3 張不合格就整批停，中間有一張合格就重新算", async () => {
  const bad = (): JudgeReply => ({ ...okReply(), raw: "我覺得是 true" });
  const h = harness([bad(), bad(), okReply(), bad(), bad(), bad(), okReply()]);
  const results = await runChecks(h.deps);
  assertEquals(results.map((r) => r.status), [
    "INVALID_CONTENT",
    "INVALID_CONTENT",
    "OK",
    "INVALID_CONTENT",
    "INVALID_CONTENT",
    "INVALID_CONTENT",
    "NOT_RUN_CAP_OR_STOP",
  ]);
  assertEquals(h.sent.length, 6);
  assert(results[0].actualUsd !== null);
});

Deno.test("runChecks：送出去之後丟錯（拿不到回覆）——整批停、記下 failed，錯誤照樣往外丟", async () => {
  const h = harness([okReply(), okReply()]);
  const deps = {
    ...h.deps,
    send: () => Promise.reject(new Error("socket hang up")),
  };
  await assertRejects(() => runChecks(deps), Error, "socket hang up");
  assert(h.gate.stopped());
  assertEquals(h.events, [
    "flush",
    "request:c1:send",
    "request:c1:failed",
  ]);
});

Deno.test("runChecks：之前已經有答案的卡不送（接著跑）；到次數上限就停", async () => {
  const resumed = harness([okReply(), okReply()], {
    cards: 4,
    done: ["c1", "c3"],
  });
  const results = await runChecks(resumed.deps);
  assertEquals(results.map((r) => [r.id, r.status]), [
    ["c1", "DONE_EARLIER"],
    ["c2", "OK"],
    ["c3", "DONE_EARLIER"],
    ["c4", "OK"],
  ]);
  assertEquals(resumed.sent.length, 2);
  const capped = harness([okReply(), okReply(), okReply()], { maxCalls: 2 });
  assertEquals((await runChecks(capped.deps)).map((r) => r.status), [
    "OK",
    "OK",
    "NOT_RUN_CAP_OR_STOP",
  ]);
  assertEquals(capped.sent.length, 2);
});

Deno.test("runChecks＋fetchJudge：送到 Anthropic 的請求照上面的形狀；回覆前面有思考也讀得到答案；回顯的金鑰寫進檔案前會遮掉", async () => {
  const key = "sk-ant-test-0123456789";
  const requests: { url: string; headers: Headers; body: unknown }[] = [];
  const fakeFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return Promise.resolve(
      new Response(
        JSON.stringify({
          content: [
            { type: "thinking", thinking: "", signature: "sig" },
            {
              type: "text",
              text: JSON.stringify({
                selfArranging: false,
                teasingHer: true,
                commentingOnTalk: false,
              }),
            },
          ],
          usage: {
            input_tokens: 700,
            output_tokens: 60,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
          stop_reason: "end_turn",
          echo: key,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  }) as typeof fetch;
  const written: string[] = [];
  const io = {
    writeTextFile: (_url: URL, text: string) => {
      written.push(text);
      return Promise.resolve();
    },
  };
  const redact = redactor(key);
  const url = new URL("file:///tmp/never-written.jsonl");
  const cards = sampleCards(1);
  const results = await runChecks({
    cards,
    done: new Set(),
    gate: createCheckGate({ maxCalls: 1, budgetUsd: 1 }),
    requests: createJournal(url, () => {}, io, redact),
    responses: createJournal(url, () => {}, io, redact),
    send: (body) => fetchJudge(fakeFetch, key, body),
    save: () => Promise.resolve(),
    now: () => 0,
  });
  assertEquals(results[0].status, "OK");
  assertEquals(results[0].answer, { ...NO, teasingHer: true });
  assertEquals(requests.length, 1);
  assertEquals(requests[0].url, "https://api.anthropic.com/v1/messages");
  assertEquals(requests[0].headers.get("x-api-key"), key);
  assertEquals(requests[0].body, checkRequestBody(cards[0]));
  // 回覆原文裡沒有金鑰（fetchJudge 只留文字），寫進檔案的每一行也都遮過。
  assert(written.length > 0);
  for (const line of written) assert(!line.includes(key), line);
  assertEquals(redact(`x ${key} y`), "x ［金鑰］ y");
});

// ── 合併與報表 ──────────────────────────────────────────────────────────────

function result(
  id: string,
  batch: "current" | "old",
  answer: Answer | null,
  extra: Partial<CheckResult> = {},
): CheckResult {
  return {
    id,
    batch,
    status: answer ? "OK" : "NOT_RUN_CAP_OR_STOP",
    answer,
    ms: answer ? 800 : null,
    httpStatus: answer ? 200 : null,
    stopReason: answer ? "end_turn" : null,
    usage: null,
    reservationUsd: null,
    actualUsd: answer ? 0.0001 : null,
    ...extra,
  };
}

function file(
  tag: string,
  version: string,
  cards: CheckResult[],
): ResultsFile {
  return {
    tool: "v3-card-check-eval",
    model: MODEL,
    version,
    head: "abc",
    tag,
    resumeFrom: [],
    startedAt: "2026-12-01T00:00:00Z",
    cards,
  };
}

Deno.test("mergeResults：同一張卡以第一個有答案的為準，沒答案的不算；檢查設定或模型不一樣就丟錯", () => {
  const yes = { ...NO, teasingHer: true };
  const merged = mergeResults([
    file("a", "v1", [result("c1", "current", null), result("c2", "old", NO)]),
    file("b", "v1", [result("c1", "current", yes), result("c2", "old", yes)]),
  ], "v1");
  assertEquals([...merged.keys()].sort(), ["c1", "c2"]);
  assertEquals(merged.get("c1")!.answer, yes);
  assertEquals(merged.get("c2")!.answer, NO);
  assertThrows(() => mergeResults([file("a", "v0", [])], "v1"));
  assertThrows(() =>
    mergeResults([{ ...file("a", "v1", []), model: "claude-sonnet-5-5" }], "v1")
  );
});

Deno.test("cohenKappa、percentile：完全一致是 1；兩邊都只有一種答案沒有意義；張數不一樣丟錯；第 90 百分位取排序後的那一個", () => {
  assertEquals(cohenKappa([true, false, true], [true, false, true]), 1);
  assertEquals(cohenKappa([true, true], [true, true]), null);
  assertEquals(cohenKappa([], []), null);
  // 一致 2／4，跟碰運氣一樣 → 0。
  assertEquals(
    cohenKappa([true, true, false, false], [true, false, false, true]),
    0,
  );
  // 一致 3／4；一邊一半 true、一邊四分之三，碰運氣一致 0.5 → (0.75 − 0.5)／0.5 ＝ 0.5。
  assertEquals(
    cohenKappa([true, true, false, false], [true, true, false, true]),
    0.5,
  );
  assertThrows(() => cohenKappa([true], []));
  assertEquals(percentile([], 0.9), null);
  assertEquals(percentile([5, 1, 3, 2, 4, 6, 7, 8, 9, 10], 0.9), 9);
  assertEquals(percentile([5, 1, 3], 0.5), 3);
});

Deno.test("hitStats、passes：門檻是「命中的卡裡尷尬 ≥ 50%，而且打勾的卡被拿掉 ≤ 15%」，邊界算過", () => {
  const labels = new Map<string, Label>();
  const ids: string[] = [];
  const add = (id: string, label: Label) => {
    labels.set(id, label);
    ids.push(id);
  };
  // 命中 4 張：2 尷尬、1 打勾、1 沒標；打勾的卡 7 張，被命中 1 張（14%）。
  add("h1", "awk");
  add("h2", "awk");
  add("h3", "ok");
  add("h4", "none");
  for (let i = 0; i < 6; i++) add(`ok${i}`, "ok");
  const hit = (id: string) => id.startsWith("h");
  const stats = hitStats(ids, hit, labels);
  assertEquals(stats, {
    cards: 10,
    hits: 4,
    hitAwkward: 2,
    hitOk: 1,
    okCards: 7,
    okHit: 1,
  });
  assert(passes(stats));
  assert(!passes({ ...stats, hitAwkward: 1 }));
  assert(!passes({ ...stats, okHit: 2 }));
  assert(!passes({ ...stats, hits: 0, hitAwkward: 0, hitOk: 0 }));
});

function reportInput(answers: Record<string, Answer | null>) {
  const cards = loadCards({
    questions: QUESTIONS,
    cards: Object.keys(answers).map((id) => ({
      id,
      batch: id.startsWith("cur") ? "current" : "old",
      version: "v",
      question: "q1",
      card: [id],
    })),
  });
  const labels = new Map<string, Label>(
    cards.map((c) => [c.id, c.id.endsWith("awk") ? "awk" : "ok"]),
  );
  const results = new Map<string, CheckResult>();
  for (const [id, answer] of Object.entries(answers)) {
    if (answer) {
      results.set(
        id,
        result(id, id.startsWith("cur") ? "current" : "old", answer),
      );
    }
  }
  return { tags: ["t1"], version: "v".repeat(64), cards, results, labels };
}

const HIT = { ...NO, selfArranging: true };

Deno.test("renderReport：兩批都過門檻寫可以另開 PR；有一批沒過就寫不做；有沒答到的卡不下結論", () => {
  const passing = {
    "cur-1-awk": HIT,
    "cur-2-ok": NO,
    "cur-3-ok": NO,
    "old-1-awk": HIT,
    "old-2-ok": NO,
  };
  const analysts = new Map([
    [
      "coder1",
      new Map([["cur-1-awk", HIT], ["cur-2-ok", NO], ["cur-3-ok", NO]]),
    ],
  ]);
  const good = renderReport({ ...reportInput(passing), analysts });
  assert(good.includes("兩批都過門檻"), good);
  assert(good.includes("## 現在這一版（3 張"), good);
  assert(good.includes("coder1 1.00"), good);
  assert(good.includes("有答案 5／5 張"), good);
  const failing = renderReport({
    ...reportInput({ ...passing, "old-2-ok": HIT }),
    analysts: new Map(),
  });
  assert(failing.includes("沒有兩批都過門檻"), failing);
  const partial = renderReport({
    ...reportInput({ ...passing, "old-2-ok": null }),
    analysts: new Map(),
  });
  assert(partial.includes("還有 1 張沒有答案"), partial);
  assert(!partial.includes("兩批都過門檻"), partial);
  const oneBatch = renderReport({
    ...reportInput({ "cur-1-awk": HIT, "cur-2-ok": NO }),
    analysts: new Map(),
  });
  assert(oneBatch.includes("只看了一批"), oneBatch);
});

Deno.test("提示詞的例子：都在提示詞裡，跟 690 張受測卡最長的共同片段都不到 5 個字（Codex 主審第 1 輪觀察，Bruce 決定換掉原本跟受測卡重疊的例子）", async () => {
  const cards = loadCards(await readData("cards.json"));
  const texts = cards.map((c) => c.card.join("").replace(/\s+/g, ""));
  const longestCommon = (a: string, b: string) => {
    let best = 0;
    let prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      const cur = new Array(b.length + 1).fill(0);
      for (let j = 1; j <= b.length; j++) {
        if (a[i - 1] === b[j - 1]) {
          cur[j] = prev[j - 1] + 1;
          best = Math.max(best, cur[j]);
        }
      }
      prev = cur;
    }
    return best;
  };
  assertEquals(CHECK_EXAMPLES.length, 4);
  for (const example of CHECK_EXAMPLES) {
    assert(CHECK_SYSTEM.includes(`「${example}」`), example);
    const compact = example.replace(/\s+/g, "");
    const worst = Math.max(...texts.map((t) => longestCommon(compact, t)));
    assert(worst < 5, `${example}：最長共同片段 ${worst} 個字`);
  }
  // 原本的第 1 題例子就會被這條擋下來（10 張受測卡幾乎一字不差）。
  assert(
    Math.max(...texts.map((t) => longestCommon("週末我帶你去時間我來排", t))) >=
      5,
  );
});

// ── 命令列 ──────────────────────────────────────────────────────────────────

Deno.test("parseOptions：乾跑只要 --tag；真跑缺旗標、報表混真跑參數、--only 打錯、tag 不合格、--resume-from 跟這次的 tag 一樣都丟錯", () => {
  assertEquals(parseOptions(["--tag=check-r1"]), {
    tag: "check-r1",
    run: false,
    maxCalls: null,
    budgetUsd: null,
    only: null,
    resumeFrom: [],
    report: null,
  });
  assertEquals(
    parseOptions([
      "--tag=check-r1b",
      "--run",
      "--confirm-paid",
      "--max-calls=690",
      "--budget-usd=1",
      "--only=old",
      "--resume-from=check-r1",
    ]),
    {
      tag: "check-r1b",
      run: true,
      maxCalls: 690,
      budgetUsd: 1,
      only: "old",
      resumeFrom: ["check-r1"],
      report: null,
    },
  );
  assertEquals(parseOptions(["--report=a,b", "--only=current"]).report, [
    "a",
    "b",
  ]);
  for (
    const bad of [
      [],
      ["--tag=x", "--run"],
      ["--tag=x", "--run", "--confirm-paid", "--max-calls=10"],
      ["--tag=x", "--run", "--max-calls=10", "--budget-usd=1"],
      ["--tag=x", "--max-calls=0"],
      ["--tag=x", "--budget-usd=-1"],
      ["--tag=x", "--only=new"],
      ["--tag=../x"],
      ["--tag=.."],
      ["--tag=x", "--resume-from=x"],
      ["--tag=x", "--resume-from=../y"],
      ["--report=a", "--run"],
      ["--report=a", "--tag=b"],
      ["--report=../a"],
      ["--tag=x", "--verbose"],
      ["tag=x"],
    ]
  ) {
    assertThrows(() => parseOptions(bad), Error, undefined, bad.join(" "));
  }
  assertNotEquals(tagDir("check-r1").href, tagDir("check-r2").href);
});
