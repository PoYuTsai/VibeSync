// 回覆卡三項檢查離線驗證工具（check.ts）的測試：資料、送給模型的內容、付費閘門、一張接一張送的流程、紀錄檔與金鑰、接著跑、
// 報表、命令列。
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
  fetchJudge,
  type JudgeReply,
} from "../v3-card-variety-blackbox/run.ts";
import {
  type Answer,
  type CallRecord,
  callsFromJournals,
  cardRequestSha256,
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
  collectRuns,
  createCheckGate,
  createRunRecorder,
  EFFORT,
  estimateRun,
  executeRun,
  hitAny,
  hitStats,
  ITEMS,
  type Label,
  type Line,
  loadAnalysts,
  loadCards,
  loadLabels,
  loadRun,
  MAX_TOKENS,
  median,
  MODEL,
  parseCheck,
  parseOptions,
  passes,
  percentile,
  planResume,
  type ProviderCall,
  renderReport,
  type ReportInput,
  requestHashes,
  resolveRuns,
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

Deno.test("runChecks＋fetchJudge：送到 Anthropic 的請求照上面的形狀；回覆前面有思考也讀得到答案", async () => {
  const key = "sk-ant-test-0123456789";
  const requests: { url: string; headers: Headers; body: unknown }[] = [];
  const fakeFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return Promise.resolve(
      anthropicReply([
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: answerJson({ ...NO, teasingHer: true }) },
      ]),
    );
  }) as typeof fetch;
  const fs = memoryFs();
  const cards = sampleCards(1);
  const recorder = createRunRecorder({
    outDir: tagDir("t-shape"),
    apiKey: key,
    onJournalError: () => {},
    io: fs.io,
  });
  const results = await runChecks({
    cards,
    done: new Set(),
    gate: createCheckGate({ maxCalls: 1, budgetUsd: 1 }),
    requests: recorder.requests,
    responses: recorder.responses,
    send: (body) => fetchJudge(fakeFetch, key, body),
    save: () => Promise.resolve(),
    now: () => 0,
  });
  assertEquals(results[0].status, "OK");
  assertEquals(results[0].answer, { ...NO, teasingHer: true });
  assertEquals(results[0].requestSha256, await cardRequestSha256(cards[0]));
  assertEquals(requests.length, 1);
  assertEquals(requests[0].url, "https://api.anthropic.com/v1/messages");
  assertEquals(requests[0].headers.get("x-api-key"), key);
  assertEquals(requests[0].body, checkRequestBody(cards[0]));
});

// ── 紀錄檔與金鑰 ────────────────────────────────────────────────────────────

/// 記憶體裡的檔案：寫、附加、換名、讀都在這裡，不碰磁碟。
function memoryFs() {
  const files = new Map<string, string>();
  return {
    files,
    io: {
      writeTextFile: (
        url: URL,
        text: string,
        options?: { append?: boolean },
      ) => {
        files.set(
          url.href,
          (options?.append ? files.get(url.href) ?? "" : "") + text,
        );
        return Promise.resolve();
      },
      rename: (from: URL, to: URL) => {
        files.set(to.href, files.get(from.href)!);
        files.delete(from.href);
        return Promise.resolve();
      },
      readTextFile: (url: URL) =>
        files.has(url.href)
          ? Promise.resolve(files.get(url.href)!)
          : Promise.reject(new Deno.errors.NotFound(url.href)),
    },
  };
}

function anthropicReply(content: unknown[], status = 200): Response {
  return new Response(
    JSON.stringify({
      content,
      usage: {
        input_tokens: 700,
        output_tokens: 60,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
      stop_reason: "end_turn",
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

Deno.test("createRunRecorder：回覆文字、API 錯誤內容、連線例外訊息裡帶著金鑰時，寫進兩份流水與 results.json 的都換成［金鑰］，其他文字照留（Codex 主審第 1 輪 P3）", async () => {
  const key = "sk-ant-test-0123456789";
  const replies = [
    // 1. 回覆文字裡有金鑰（這一段 fetchJudge 會留下來、寫進 responses.jsonl）。
    () =>
      Promise.resolve(
        anthropicReply([{ type: "text", text: `原文保留 ${key} 這裡也留` }]),
      ),
    // 2. 不是 2xx、內容帶金鑰（fetchJudge 只留固定代碼）。
    () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { message: `bad key ${key}` } }), {
          status: 401,
        }),
      ),
    // 3. 連線就失敗、例外訊息帶金鑰。
    () => Promise.reject(new Error(`proxy echoed ${key}`)),
  ];
  for (const [i, reply] of replies.entries()) {
    const fs = memoryFs();
    const recorder = createRunRecorder({
      outDir: tagDir(`t-key-${i}`),
      apiKey: key,
      onJournalError: () => {},
      io: fs.io,
    });
    const cards = sampleCards(1);
    const plan = await planResume({
      tag: `t-key-${i}`,
      resumeFrom: [],
      cards,
      hashes: await requestHashes(cards),
      version: await checkVersion(),
      load: (tag) => loadRun(tag, fs.io),
    });
    await executeRun({
      tag: `t-key-${i}`,
      resumeFrom: [],
      plan,
      cards,
      version: await checkVersion(),
      head: "abc",
      dataNow: DATA_NOW,
      startedAt: "2026-12-01T00:00:00Z",
      gate: createCheckGate({ maxCalls: 1, budgetUsd: 1 }),
      recorder,
      send: (body) => fetchJudge(reply as unknown as typeof fetch, key, body),
      now: () => 0,
    });
    const written = [...fs.files.values()].join("\n");
    assert(fs.files.size >= 3, `第 ${i + 1} 種：${[...fs.files.keys()]}`);
    assert(!written.includes(key), `第 ${i + 1} 種寫出了金鑰`);
    if (i === 0) {
      const responses = fs.files.get(
        new URL("responses.jsonl", tagDir("t-key-0")).href,
      )!;
      assert(responses.includes("原文保留 ［金鑰］ 這裡也留"), responses);
    }
  }
});

Deno.test("createRunRecorder：results.json 寫出去之前也遮掉金鑰（例如混進 head 這種欄位）", async () => {
  const key = "sk-ant-test-0123456789";
  const fs = memoryFs();
  const recorder = createRunRecorder({
    outDir: tagDir("t-save"),
    apiKey: key,
    onJournalError: () => {},
    io: fs.io,
  });
  await recorder.save({
    tool: "v3-card-check-eval",
    model: MODEL,
    version: "v",
    head: `abc ${key}`,
    tag: "t-save",
    resumeFrom: [],
    startedAt: "2026-12-01T00:00:00Z",
    dataSha256: DATA_NOW,
    resent: [],
    cards: [],
  });
  const saved = fs.files.get(new URL("results.json", tagDir("t-save")).href)!;
  assert(!saved.includes(key), saved);
  assert(saved.includes("abc ［金鑰］"), saved);
});

Deno.test("executeRun：一開始就先存一份還沒送的 results.json——第一張就出事停掉，也讀得回這次跑了什麼（那張只有送出紀錄）", async () => {
  const fs = memoryFs();
  const cards = sampleCards(2);
  const version = await checkVersion();
  const hashes = await requestHashes(cards);
  const plan = await planResume({
    tag: "t-first",
    resumeFrom: [],
    cards,
    hashes,
    version,
    load: (tag) => loadRun(tag, fs.io),
  });
  await assertRejects(() =>
    executeRun({
      tag: "t-first",
      resumeFrom: [],
      plan,
      cards,
      version,
      head: "abc",
      dataNow: DATA_NOW,
      startedAt: "2026-12-01T00:00:00Z",
      gate: createCheckGate({ maxCalls: 2, budgetUsd: 1 }),
      recorder: createRunRecorder({
        outDir: tagDir("t-first"),
        apiKey: "sk-ant-test",
        onJournalError: () => {},
        io: fs.io,
      }),
      send: () => Promise.reject(new Error("中途停掉")),
      now: () => 0,
    })
  );
  const run = await loadRun("t-first", fs.io);
  assertEquals(run.file.cards.map((r) => r.status), [
    "NOT_RUN_CAP_OR_STOP",
    "NOT_RUN_CAP_OR_STOP",
  ]);
  assertEquals(run.calls.map((c) => [c.id, c.outcome]), [[
    "c1",
    "CONNECTION_FAILED",
  ]]);
});

// ── 讀回之前跑過的（接著跑） ────────────────────────────────────────────────

const DATA_NOW = {
  cards: "c".repeat(64),
  labels: "l".repeat(64),
  analysts: "a".repeat(64),
};
const cardOf = (body: Record<string, unknown>) =>
  `c${userTextOf(body).match(/回覆卡：\n卡 (\d+)/)![1]}`;
const userTextOf = (body: Record<string, unknown>) =>
  (body.messages as { content: string }[])[0].content;

/// 用 main 走的同一條路（planResume、executeRun、loadRun）在記憶體裡跑一次，回這次送了哪幾張。
async function runTag(
  fs: ReturnType<typeof memoryFs>,
  args: {
    readonly tag: string;
    readonly resumeFrom?: string[];
    readonly cards: CheckCard[];
    readonly maxCalls: number;
    readonly reply?: (card: string) => JudgeReply;
  },
) {
  const resumeFrom = args.resumeFrom ?? [];
  const hashes = await requestHashes(args.cards);
  const version = await checkVersion();
  const plan = await planResume({
    tag: args.tag,
    resumeFrom,
    cards: args.cards,
    hashes,
    version,
    load: (tag) => loadRun(tag, fs.io),
  });
  const sent: string[] = [];
  const results = await executeRun({
    tag: args.tag,
    resumeFrom,
    plan,
    cards: args.cards,
    version,
    head: "abc",
    dataNow: DATA_NOW,
    startedAt: "2026-12-01T00:00:00Z",
    gate: createCheckGate({ maxCalls: args.maxCalls, budgetUsd: 1 }),
    recorder: createRunRecorder({
      outDir: tagDir(args.tag),
      apiKey: "sk-ant-test",
      onJournalError: () => {},
      io: fs.io,
    }),
    send: (body) => {
      const card = cardOf(body);
      sent.push(card);
      return Promise.resolve(args.reply?.(card) ?? okReply());
    },
    now: () => 0,
  });
  return { plan, results, sent };
}

Deno.test("接著跑 A → B → C：C 只給 B，也找得到 A 做完的卡、不再花錢；報表只給 C 也會合起三次（Codex 主審第 1 輪 P2-1）", async () => {
  const fs = memoryFs();
  const cards = sampleCards(3);
  const a = await runTag(fs, { tag: "run-a", cards, maxCalls: 1 });
  assertEquals(a.sent, ["c1"]);
  const b = await runTag(fs, {
    tag: "run-b",
    resumeFrom: ["run-a"],
    cards,
    maxCalls: 1,
  });
  assertEquals(b.sent, ["c2"]);
  assertEquals(b.results.map((r) => r.status), [
    "DONE_EARLIER",
    "OK",
    "NOT_RUN_CAP_OR_STOP",
  ]);
  const c = await runTag(fs, {
    tag: "run-c",
    resumeFrom: ["run-b"],
    cards,
    maxCalls: 5,
  });
  assertEquals(c.sent, ["c3"]);
  assertEquals([...c.plan.done].sort(), ["c1", "c2"]);
  const runs = await resolveRuns(["run-c"], (tag) => loadRun(tag, fs.io));
  assertEquals(runs.map((r) => r.tag), ["run-a", "run-b", "run-c"]);
  const collected = collectRuns(
    runs,
    cards,
    await requestHashes(cards),
    await checkVersion(),
  );
  assertEquals([...collected.answers.keys()].sort(), ["c1", "c2", "c3"]);
  assertEquals(collected.calls.length, 3);
  // 這次的 tag 不能出現在接著跑的來源裡（換一個新的 tag）。
  const hashes = await requestHashes(cards);
  const version = await checkVersion();
  await assertRejects(
    () =>
      planResume({
        tag: "run-a",
        resumeFrom: ["run-c"],
        cards,
        hashes,
        version,
        load: (tag) => loadRun(tag, fs.io),
      }),
    Error,
    "已經在接著跑的來源裡",
  );
});

Deno.test("resolveRuns：先跑的在前；兩條路到同一次只讀一次；繞成一圈、讀不到、results.json 不是這個 tag 的都丟錯", async () => {
  const fs = memoryFs();
  const cards = sampleCards(2);
  await runTag(fs, { tag: "base", cards, maxCalls: 1 });
  await runTag(fs, { tag: "left", resumeFrom: ["base"], cards, maxCalls: 1 });
  await runTag(fs, { tag: "right", resumeFrom: ["base"], cards, maxCalls: 1 });
  const loads: string[] = [];
  const load = (tag: string) => {
    loads.push(tag);
    return loadRun(tag, fs.io);
  };
  const runs = await resolveRuns(["left", "right"], load);
  assertEquals(runs.map((r) => r.tag), ["base", "left", "right"]);
  assertEquals(loads.filter((t) => t === "base").length, 1);
  // 繞成一圈：把 base 的 resumeFrom 改成 left。
  const baseUrl = new URL("results.json", tagDir("base")).href;
  const base = JSON.parse(fs.files.get(baseUrl)!);
  fs.files.set(baseUrl, JSON.stringify({ ...base, resumeFrom: ["left"] }));
  await assertRejects(
    () => resolveRuns(["left"], (tag) => loadRun(tag, fs.io)),
    Error,
    "繞成一圈",
  );
  await assertRejects(() => loadRun("nope", fs.io), Error, "讀不到");
  fs.files.set(baseUrl, JSON.stringify({ ...base, tag: "other" }));
  await assertRejects(
    () => loadRun("base", fs.io),
    Error,
    "不是這支工具這個 tag",
  );
  fs.files.set(baseUrl, JSON.stringify({ ...base, resumeFrom: ["../x"] }));
  await assertRejects(() => loadRun("base", fs.io), Error);
});

Deno.test("中途停在回覆已經寫進流水、results.json 還沒更新：接著跑找得回那一張、不重送；只有送出紀錄的那張照實標出來、會再送、記在 resent（Codex 主審第 1 輪 P2-2）", async () => {
  const fs = memoryFs();
  const cards = sampleCards(3);
  await runTag(fs, { tag: "crash", cards, maxCalls: 3 });
  // 模擬 c2 的回覆寫進去之後就停掉：results.json 退回還沒更新的樣子（c2、c3 都還沒跑）；c3 只留送出紀錄。
  const dir = tagDir("crash");
  const resultsUrl = new URL("results.json", dir).href;
  const file = JSON.parse(fs.files.get(resultsUrl)!);
  fs.files.set(
    resultsUrl,
    JSON.stringify({
      ...file,
      cards: file.cards.map((r: CheckResult) =>
        r.id === "c1"
          ? r
          : { ...r, status: "NOT_RUN_CAP_OR_STOP", answer: null }
      ),
    }),
  );
  const keepUntilC3Send = (
    name: string,
    keep: (e: Record<string, unknown>) => boolean,
  ) => {
    const url = new URL(name, dir).href;
    const lines = fs.files.get(url)!.split("\n").filter((l) => l !== "");
    fs.files.set(
      url,
      lines.filter((l) => keep(JSON.parse(l))).join("\n") + "\n" +
        '{"seq": 3, "id": "c3", "phase": "do', // 寫到一半的行
    );
  };
  keepUntilC3Send(
    "requests.jsonl",
    (e) => !(e.id === "c3" && e.phase !== "send"),
  );
  keepUntilC3Send("responses.jsonl", (e) => e.id !== "c3");
  const run = await loadRun("crash", fs.io);
  assertEquals(run.calls.map((c) => [c.id, c.outcome]), [
    ["c1", "OK"],
    ["c2", "OK"],
    ["c3", "UNKNOWN"],
  ]);
  assertEquals(run.broken, 2);
  const next = await runTag(fs, {
    tag: "after-crash",
    resumeFrom: ["crash"],
    cards,
    maxCalls: 5,
  });
  assertEquals(next.sent, ["c3"]);
  assertEquals(next.plan.collected.unknown, ["c3"]);
  const saved = JSON.parse(
    fs.files.get(new URL("results.json", tagDir("after-crash")).href)!,
  );
  assertEquals(saved.resent, ["c3"]);
  assertEquals(saved.resumeFrom, ["crash"]);
  assertEquals(saved.dataSha256, DATA_NOW);
});

Deno.test("卡片或對話改過（編號沒變）：舊答案不沿用、列成 stale，接著跑會再送；檢查設定不一樣就丟錯（Codex 主審第 1 輪 P2-3）", async () => {
  const fs = memoryFs();
  const cards = sampleCards(2);
  await runTag(fs, { tag: "old-data", cards, maxCalls: 2 });
  const edited = cards.map((c) =>
    c.id === "c2" ? { ...c, card: ["改過的卡"] } : c
  );
  const runs = await resolveRuns(["old-data"], (tag) => loadRun(tag, fs.io));
  const collected = collectRuns(
    runs,
    edited,
    await requestHashes(edited),
    await checkVersion(),
  );
  assertEquals([...collected.answers.keys()], ["c1"]);
  assertEquals(collected.stale, ["c2"]);
  assertThrows(
    () => collectRuns(runs, edited, new Map(), "another-version"),
    Error,
    "檢查設定跟現在不一樣",
  );
  const runsOtherModel = runs.map((r) => ({
    ...r,
    file: { ...r.file, model: "claude-sonnet-5-5" },
  }));
  assertThrows(() =>
    collectRuns(runsOtherModel, edited, new Map(), runs[0].file.version)
  );
});

Deno.test("callsFromJournals：不合格、不是 2xx、沒有文字、連線失敗、只有送出紀錄各自分開；花費照用量算，沒用量的留著預留額", () => {
  const send = (seq: number, id: string) =>
    JSON.stringify({
      seq,
      id,
      phase: "send",
      reservation: 0.0007,
      requestSha256: "h",
    });
  const response = (
    seq: number,
    id: string,
    status: number,
    text: string | null,
    withUsage = true,
  ) =>
    JSON.stringify({
      seq,
      id,
      status,
      stopReason: "end_turn",
      usage: withUsage
        ? {
          inputTokens: 800,
          outputTokens: 40,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        }
        : null,
      ms: 500 + seq,
      text,
    });
  const requests = [
    send(1, "a"),
    send(2, "b"),
    send(3, "c"),
    JSON.stringify({ seq: 3, id: "c", phase: "failed", error: "HTTP_ERROR" }),
    send(4, "d"),
    JSON.stringify({
      seq: 4,
      id: "d",
      phase: "failed",
      error: "INVALID_REPLY",
    }),
    send(5, "e"),
    JSON.stringify({
      seq: 5,
      id: "e",
      phase: "failed",
      error: "CONNECTION_FAILED",
    }),
    send(6, "f"),
  ].join("\n");
  const responses = [
    response(1, "a", 200, answerJson(NO)),
    response(2, "b", 200, "我覺得是"),
    response(3, "c", 529, null, false),
    response(4, "d", 200, null),
  ].join("\n");
  const { calls, broken } = callsFromJournals("t", requests, responses);
  assertEquals(broken, 0);
  assertEquals(calls.map((c) => [c.id, c.outcome]), [
    ["a", "OK"],
    ["b", "INVALID_CONTENT"],
    ["c", "HTTP_ERROR"],
    ["d", "INVALID_REPLY"],
    ["e", "CONNECTION_FAILED"],
    ["f", "UNKNOWN"],
  ]);
  const cost = (800 * 0.1 + 40 * 0.5) / 1_000_000;
  assertEquals(calls.map((c) => c.actualUsd), [
    cost,
    cost,
    null,
    cost,
    null,
    null,
  ]);
  assertEquals(calls.map((c) => c.ms), [501, 502, 503, 504, null, null]);
  assertEquals(calls[0].answer, NO);
  assertEquals(calls[1].answer, null);
  assertEquals(calls.every((c) => c.reservationUsd === 0.0007), true);
});

// ── 報表 ────────────────────────────────────────────────────────────────────

Deno.test("cohenKappa、median、percentile：完全一致是 1；兩邊都只有一種答案沒有意義；張數不一樣丟錯；中位數偶數張取中間兩個平均；第 90 百分位取排序後的那一個", () => {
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
  assertEquals(median([]), null);
  assertEquals(median([100, 1900]), 1000);
  assertEquals(median([5, 1, 3]), 3);
  assertEquals(median([4, 1, 3, 2]), 2.5);
  assertEquals(percentile([], 0.9), null);
  assertEquals(percentile([5, 1, 3, 2, 4, 6, 7, 8, 9, 10], 0.9), 9);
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

const HIT = { ...NO, selfArranging: true };

function okCall(
  id: string,
  answer: Answer,
  extra: Partial<CallRecord> = {},
): CallRecord {
  return {
    tag: "t1",
    seq: 1,
    id,
    requestSha256: "h",
    reservationUsd: 0.0007,
    outcome: "OK",
    answer,
    ms: 800,
    usage: null,
    actualUsd: 0.0001,
    ...extra,
  };
}

/// 報表的輸入：id 開頭 cur 是現在這一版、old 是舊版；結尾 awk 是 Bruce 標尷尬、其他標打勾。answers 裡是 null 的卡沒有答案。
function reportInput(
  answers: Record<string, Answer | null>,
  extraCalls: CallRecord[] = [],
): ReportInput {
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
  const answered = Object.entries(answers).flatMap(([id, a]) =>
    a ? [okCall(id, a)] : []
  );
  return {
    tags: ["t1"],
    version: "v".repeat(64),
    cards,
    collected: {
      answers: new Map(answered.map((c) => [c.id, c])),
      calls: [...answered, ...extraCalls],
      unknown: [],
      stale: [],
      broken: 0,
    },
    labels,
    analysts: new Map(),
    dataNow: DATA_NOW,
    dataAtRun: [{ tag: "t1", data: DATA_NOW }],
  };
}

const PASSING = {
  "cur-1-awk": HIT,
  "cur-2-ok": NO,
  "cur-3-ok": NO,
  "old-1-awk": HIT,
  "old-2-ok": NO,
};

Deno.test("renderReport：兩批都過門檻寫可以另開 PR；有一批沒過就寫不做；只看一批時提醒", () => {
  const input = reportInput(PASSING);
  const good = renderReport({
    ...input,
    analysts: new Map([
      [
        "coder1",
        new Map([["cur-1-awk", HIT], ["cur-2-ok", NO], ["cur-3-ok", NO]]),
      ],
    ]),
  });
  assert(good.includes("兩批都過門檻"), good);
  assert(good.includes("## 現在這一版（共 3 張、有答案 3 張"), good);
  assert(good.includes("coder1 1.00"), good);
  assert(good.includes("有答案 5／5 張"), good);
  assertEquals(good.match(/這一批：過/g)?.length, 2);
  const failing = renderReport(reportInput({ ...PASSING, "old-2-ok": HIT }));
  assert(failing.includes("沒有兩批都過門檻"), failing);
  assert(failing.includes("這一批：沒過"), failing);
  const oneBatch = renderReport(
    reportInput({ "cur-1-awk": HIT, "cur-2-ok": NO }),
  );
  assert(oneBatch.includes("只看了一批"), oneBatch);
});

Deno.test("renderReport：一批還沒答完時那一批只列數字、寫「還沒答完，不判」，不寫過或沒過；結論也不判（Codex 主審第 1 輪 P2-5）", () => {
  // 舊版只答了 old-1-awk（命中、尷尬）——照已答的算會「過」，但還有一張沒答。
  const partial = renderReport(reportInput({ ...PASSING, "old-2-ok": null }));
  assert(partial.includes("還有 1 張沒有答案"), partial);
  assert(
    partial.includes(
      "這一批：還沒答完（還有 1 張沒有答案），上面只是目前的數字，不判。",
    ),
    partial,
  );
  assertEquals(partial.match(/這一批：過/g)?.length, 1);
  assert(!partial.includes("這一批：沒過"), partial);
  assert(!partial.includes("兩批都過門檻"), partial);
  assert(partial.includes("還有 1 張沒有答案：接著跑完再判門檻。"), partial);
});

Deno.test("renderReport：耗時與花費分開列「每張卡第一個有效答案」與「所有呼叫」——不合格、失敗、只有送出紀錄的都算進所有呼叫，沒有可信用量的列預留額；資料檔跟跑的時候不同會寫出來（Codex 主審第 1 輪 P2-4、P2-3）", () => {
  const input = reportInput(
    { "cur-1-awk": HIT, "cur-2-ok": NO },
    [
      okCall("cur-2-ok", NO, {
        outcome: "INVALID_CONTENT",
        answer: null,
        ms: 3000,
        actualUsd: 0.0002,
        seq: 7,
      }),
      okCall("cur-2-ok", NO, {
        outcome: "UNKNOWN",
        answer: null,
        ms: null,
        actualUsd: null,
        reservationUsd: 0.0007,
        seq: 8,
      }),
    ],
  );
  const report = renderReport({
    ...input,
    collected: {
      ...input.collected,
      answers: new Map([
        ["cur-1-awk", okCall("cur-1-awk", HIT, { ms: 100, actualUsd: 0.0001 })],
        ["cur-2-ok", okCall("cur-2-ok", NO, { ms: 1900, actualUsd: 0.0003 })],
      ]),
      calls: [
        okCall("cur-1-awk", HIT, { ms: 100, actualUsd: 0.0001 }),
        okCall("cur-2-ok", NO, { ms: 1900, actualUsd: 0.0003 }),
        ...input.collected.calls.slice(2),
      ],
    },
    dataAtRun: [{ tag: "t1", data: { ...DATA_NOW, labels: "x".repeat(64) } }],
  });
  assert(
    report.includes(
      "**每張卡第一個有效答案**（2 張，估線上每張卡的等待與花費）：耗時中位數 1.00 秒",
    ),
    report,
  );
  assert(report.includes("平均每張 $0.000200"), report);
  assert(
    report.includes(
      "**所有呼叫**（4 次，包含不合格、失敗、重送與沒留下結果的）：有效答案 2、回覆不合格 1、只有送出紀錄、沒留下結果 1",
    ),
    report,
  );
  assert(report.includes("有可信用量的花費合計 $0.0006"), report);
  assert(report.includes("預留額還留著的 1 次合計 $0.0007"), report);
  assert(report.includes("有耗時的 3 次中位數 1.90 秒"), report);
  assert(
    report.includes("**out/t1 跑的時候 labels.json 跟現在不一樣**"),
    report,
  );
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
