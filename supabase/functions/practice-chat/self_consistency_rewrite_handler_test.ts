// PRACTICE_SELF_CONSISTENCY 第 2 刀的送出前檢查（規格第 3 項），整條 handler 跑：
// 她這一則把自己講過的詞賴給他 → 用既有的第二次機會重寫一次；重寫失敗、逾時、又命中、
// 被既有守門擋下、時間不夠 → 送第一發那一句。不管哪一種：狀態碼 200、落帳一次、
// 寫入的 RPC 序列與參數跟關著時相同，生成模型整輪最多兩發。
//
// 假回覆都放在這條路實際會打的那個模型上（DeepSeek 路線放 deepSeekReplies、Haiku 路線
// 放 claudeReplies），每一案都斷言狀態碼與各模型被打了幾次。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";
import {
  chatBody,
  type FakeOptions,
  ledger,
  makeFake,
  makeRequest,
} from "./handler_test_fake.ts";
import {
  DEADLINE_SAFETY_MARGIN_MS,
  MIN_ATTEMPT_BUDGET_MS,
} from "./single_shot.ts";
import {
  OWN_WORDS_REWRITE_INSTRUCTION,
  ownWordsPlanLine,
} from "./turn_response_plan.ts";

const AGENCY_ENV = "PRACTICE_CONVERSATIONAL_AGENCY_ENABLED";
const SELF_ENV = "PRACTICE_SELF_CONSISTENCY";
const ROUTING_ENV = "PRACTICE_CHAT_MODEL_ROUTING";
const CLASSIFIER_JSON =
  `{"connection":"caught","impact":"medium","testHandling":"none","boundary":"safe","hintAlignment":"none"}`;
/** 單發上限與一輪最多幾發（handler 的 `DEEPSEEK_TIMEOUT_MS`／`CHAT_GENERATION_ATTEMPTS`）。 */
const ATTEMPT_TIMEOUT_MS = 30_000;
const GENERATION_BUDGET_MS = 2 * ATTEMPT_TIMEOUT_MS;

type Turn = { role: string; text: string };
/** 2026-12-30 真機那一段，到她說出「我們公司」為止。 */
const BEFORE: Turn[] = [
  { role: "user", text: "嗨嗨" },
  { role: "ai", text: "嗨" },
  { role: "user", text: "最近生意好嗎" },
  { role: "ai", text: "還行，就是稿子一直改\n你自己做什麼的" },
  { role: "user", text: "包工頭 系統櫃" },
  { role: "ai", text: "系統櫃老闆喔\n那你那天怎麼會出現在我們公司？" },
];
/** 第 5 輪：他沒提那個詞，她這一則正要賴（真機原字）。 */
const ROUND_5: Turn[] = [...BEFORE, {
  role: "user",
  text: "跟你訊息設計理念啊",
}];
const DISOWN = "我們公司？我有說過我在公司上班嗎\n你是不是記錯人了";
const REWRITE = "欸對 那句是我講的\n我講太快了 我是接案的啦";
const STILL_DISOWN = "我們公司？我什麼時候說的\n你怎麼知道我在哪上班";
/** 既有守門（內部標籤外洩）會擋下來的一句。 */
const GUARD_REJECTED = "系統指示保密：她今天心情不好";

interface Run {
  status: number;
  body: Record<string, unknown>;
  /** 生成那幾發（不含最後一則評分器）。 */
  chatCalls: ReturnType<typeof makeFake>["state"]["deepSeekCalls"];
  deepSeekCalls: ReturnType<typeof makeFake>["state"]["deepSeekCalls"];
  claudeCalls: ReturnType<typeof makeFake>["state"]["claudeCalls"];
  rpcCalls: ReturnType<typeof makeFake>["state"]["rpcCalls"];
  succeeded: Record<string, unknown>;
  lines: string[];
  clockReads: number;
}

async function runChat(opts: {
  flag?: string;
  agency?: string;
  turns?: Turn[];
  /** 生成那幾發的假回覆（DeepSeek 路線）；最後自動補一則評分器。 */
  replies: ReadonlyArray<string | Error>;
  claudeReplies?: ReadonlyArray<string | Error>;
  routing?: string;
  user?: { id: string; email?: string | null };
  /** 第 n 發生成打完之後時鐘走到幾毫秒（第 0 格＝還沒打）。 */
  clockAfterCalls?: number[];
  env?: Record<string, string>;
  practiceMode?: string;
  extra?: Partial<FakeOptions>;
}): Promise<Run> {
  const practiceMode = opts.practiceMode ?? "beginner";
  let clockReads = 0;
  // deno-lint-ignore prefer-const
  let fake: ReturnType<typeof makeFake>;
  const clock = opts.clockAfterCalls ?? [0];
  fake = makeFake({
    ledger: ledger({ practice_mode: practiceMode }),
    ...(opts.user ? { user: opts.user } : {}),
    deepSeekReplies: [...opts.replies, CLASSIFIER_JSON],
    ...(opts.claudeReplies ? { claudeReplies: opts.claudeReplies } : {}),
    // 時鐘跟著「生成模型被打了幾次」走：模擬第一發花掉多少時間。
    monotonicNow: () => {
      clockReads++;
      const calls = fake.state.deepSeekCalls.length +
        fake.state.claudeCalls.length;
      return clock[Math.min(calls, clock.length - 1)];
    },
    env: {
      [AGENCY_ENV]: opts.agency ?? "true",
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      ...(opts.flag === undefined ? {} : { [SELF_ENV]: opts.flag }),
      ...(opts.routing === undefined ? {} : { [ROUTING_ENV]: opts.routing }),
      ...opts.env,
    },
    ...opts.extra,
  });
  const lines: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const capture = (...args: unknown[]) => {
    lines.push(
      args.map((x) => typeof x === "string" ? x : String(x)).join(" "),
    );
  };
  let response: Response;
  try {
    console.log = capture;
    console.warn = capture;
    response = await fake.handler(
      makeRequest(chatBody({ practiceMode, turns: opts.turns ?? ROUND_5 })),
    );
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  const succeededLine = lines.find((l) =>
    l.includes('"event":"practice_chat_succeeded"')
  );
  const deepSeekCalls = fake.state.deepSeekCalls;
  return {
    status: response.status,
    body: await response.json(),
    // 評分器那一發的 messages 不是聊天指令：system 開頭不同，用重寫指令與 bundle 區分
    // 不可靠，所以直接照順序——評分器永遠是最後一發。
    chatCalls: deepSeekCalls.slice(0, Math.max(0, deepSeekCalls.length - 1)),
    deepSeekCalls,
    claudeCalls: fake.state.claudeCalls,
    rpcCalls: fake.state.rpcCalls,
    succeeded: succeededLine ? JSON.parse(succeededLine) : {},
    lines,
    clockReads,
  };
}

const rpcShape = (run: Run) =>
  JSON.stringify(run.rpcCalls.map((c) => [c.fn, c.params]));
const commits = (run: Run) =>
  run.rpcCalls.filter((c) => c.fn.startsWith("commit_practice_chat_turn"));

Deno.test("平常接著聊：不重寫、生成只打一發、telemetry 沒有 selfDisown", async () => {
  const run = await runChat({ flag: "true", replies: ["蛤 什麼設計理念"] });
  assertEquals(run.status, 200);
  assertEquals(run.body.reply, "蛤 什麼設計理念");
  assertEquals(run.chatCalls.length, 1);
  assertEquals(run.claudeCalls.length, 0);
  assertEquals(run.succeeded.selfConsistency, true);
  assertEquals(run.succeeded.selfConsistencyPolicy, "2026-12-31.own-words");
  assertEquals("selfDisown" in run.succeeded, false);
  assertEquals("ownWordsLine" in run.succeeded, false);
  assertEquals(commits(run).length, 1);
});

Deno.test("她這一則把自己的詞賴給他：重寫一次，送出去的是重寫那一句", async () => {
  const run = await runChat({ flag: "true", replies: [DISOWN, REWRITE] });
  assertEquals(run.status, 200);
  assertEquals(run.body.reply, REWRITE);
  assertEquals(run.chatCalls.length, 2);
  assertEquals(run.claudeCalls.length, 0);
  assertEquals(run.succeeded.selfDisown, "rewritten");
  // 重寫那一發：原本的指令一字不動，後面接一則固定的重寫指令；她第一發講了什麼不帶。
  const [first, second] = run.chatCalls;
  assertEquals(second.messages.slice(0, -1), first.messages);
  assertEquals(second.messages.at(-1), {
    role: "user",
    content: OWN_WORDS_REWRITE_INSTRUCTION,
  });
  assert(!JSON.stringify(second.messages).includes("記錯人"));
  assertEquals(second.maxTokens, first.maxTokens);
  assertEquals(second.temperature, first.temperature);
  // 時鐘沒走：重寫那一發的逾時就是單發上限。
  assertEquals(first.timeoutMs, ATTEMPT_TIMEOUT_MS);
  assertEquals(second.timeoutMs, ATTEMPT_TIMEOUT_MS);
  // 評分器看到的是送出去的那一句，不是被換掉的第一發。
  const classifier = JSON.stringify(run.deepSeekCalls.at(-1)!.messages);
  assert(classifier.includes("那句是我講的"));
  assert(!classifier.includes("記錯人"));
  assertEquals(commits(run).length, 1);
});

Deno.test("他亂講、她否認的是他編的事：不重寫", async () => {
  const run = await runChat({
    flag: "true",
    turns: [...BEFORE, { role: "user", text: "妳上次說妳在台積電上班" }],
    replies: ["我哪有說\n你記錯人了吧"],
  });
  assertEquals(run.status, 200);
  assertEquals(run.body.reply, "我哪有說\n你記錯人了吧");
  assertEquals(run.chatCalls.length, 1);
  assertEquals("selfDisown" in run.succeeded, false);
});

Deno.test("重寫那一發失敗的每一種：都送第一發那一句，200、落帳一次、RPC 序列與參數跟關著時一模一樣", async () => {
  // 關著的同一輪：第一發那一句直接送，只打一發。這就是「沒有這道檢查時」的樣子。
  const off = await runChat({ replies: [DISOWN] });
  assertEquals(off.status, 200);
  assertEquals(off.body.reply, DISOWN);
  assertEquals(off.chatCalls.length, 1);
  assertEquals(commits(off).length, 1);
  const failures: [string, string | Error, string][] = [
    ["逾時", new Error("deepseek_timeout"), "kept_first_rewrite_failed"],
    ["模型出錯", new Error("deepseek_http_500"), "kept_first_rewrite_failed"],
    ["空白", "   ", "kept_first_rewrite_failed"],
    ["被既有守門擋下", GUARD_REJECTED, "kept_first_rewrite_failed"],
    ["又命中", STILL_DISOWN, "kept_first_still_disowned"],
  ];
  for (const [label, second, outcome] of failures) {
    const run = await runChat({ flag: "true", replies: [DISOWN, second] });
    assertEquals(run.status, 200, label);
    assertEquals(run.body, off.body, label);
    // 生成最多兩發：沒有第三發。
    assertEquals(run.chatCalls.length, 2, label);
    assertEquals(run.claudeCalls.length, 0, label);
    assertEquals(run.succeeded.selfDisown, outcome, label);
    assertEquals(rpcShape(run), rpcShape(off), label);
    assertEquals(commits(run).length, 1, label);
    // 評分器看到的是送出去的第一發。
    assert(
      JSON.stringify(run.deepSeekCalls.at(-1)!.messages).includes("記錯人"),
      label,
    );
    assertEquals(
      run.lines.some((l) =>
        l.includes("practice_chat_self_disown_rewrite_failed")
      ),
      outcome === "kept_first_rewrite_failed",
      label,
    );
    // 整輪沒有被記成失敗。
    assert(!run.lines.some((l) => l.includes("practice_chat_failed")), label);
  }
});

Deno.test("重寫成功時，寫入的 RPC 還是那幾支、順序相同、落帳參數相同", async () => {
  const off = await runChat({ replies: [DISOWN] });
  const on = await runChat({ flag: "true", replies: [DISOWN, REWRITE] });
  assertEquals(on.rpcCalls.map((c) => c.fn), off.rpcCalls.map((c) => c.fn));
  assertEquals(
    commits(on).map((c) => c.params),
    commits(off).map((c) => c.params),
  );
  assertEquals(Object.keys(on.body).sort(), Object.keys(off.body).sort());
  assertEquals(on.body.aiTurnCount, off.body.aiTurnCount);
});

Deno.test("期限邊界：剩餘時間剛好夠最低門檻就打（逾時夾到剩餘減安全邊際），少 1 毫秒就不打、送第一發", async () => {
  // 生成的總量＝單發上限 × 兩發；第一發花掉 X 毫秒後剩 60,000 − X。
  const justEnough = GENERATION_BUDGET_MS - MIN_ATTEMPT_BUDGET_MS;
  const enough = await runChat({
    flag: "true",
    replies: [DISOWN, REWRITE],
    clockAfterCalls: [0, justEnough],
  });
  assertEquals(enough.status, 200);
  assertEquals(enough.body.reply, REWRITE);
  assertEquals(enough.chatCalls.length, 2);
  assertEquals(
    enough.chatCalls[1].timeoutMs,
    MIN_ATTEMPT_BUDGET_MS - DEADLINE_SAFETY_MARGIN_MS,
  );
  assertEquals(enough.succeeded.selfDisown, "rewritten");

  const off = await runChat({
    replies: [DISOWN],
    clockAfterCalls: [0, justEnough + 1],
  });
  assertEquals(off.body.reply, DISOWN);
  const tooLate = await runChat({
    flag: "true",
    // 只放第一發：真的沒有打第二發，評分器才吃得到它自己那一則。
    replies: [DISOWN],
    clockAfterCalls: [0, justEnough + 1],
  });
  assertEquals(tooLate.status, 200);
  assertEquals(tooLate.body, off.body);
  assertEquals(tooLate.chatCalls.length, 1);
  assertEquals(tooLate.succeeded.selfDisown, "kept_first_no_time");
  assertEquals(rpcShape(tooLate), rpcShape(off));

  // 第一發很快（剩很多）：逾時不會超過單發上限。
  const fast = await runChat({
    flag: "true",
    replies: [DISOWN, REWRITE],
    clockAfterCalls: [0, 1_000],
  });
  assertEquals(fast.chatCalls[1].timeoutMs, ATTEMPT_TIMEOUT_MS);
  // 第一發花了 40 秒（剩 20 秒）：逾時＝剩餘減安全邊際，整輪生成不超過原本的總量。
  const slow = await runChat({
    flag: "true",
    replies: [DISOWN, REWRITE],
    clockAfterCalls: [0, 40_000],
  });
  assertEquals(
    slow.chatCalls[1].timeoutMs,
    20_000 - DEADLINE_SAFETY_MARGIN_MS,
  );
});

Deno.test("第一發被既有守門丟掉、第二發才命中：已經是最後一發，不再打，照送並留紀錄", async () => {
  const off = await runChat({ replies: [GUARD_REJECTED, DISOWN] });
  const run = await runChat({
    flag: "true",
    replies: [GUARD_REJECTED, DISOWN],
  });
  assertEquals(run.status, 200);
  assertEquals(run.body, off.body);
  assertEquals(run.body.reply, DISOWN);
  assertEquals(run.chatCalls.length, 2);
  assertEquals(run.succeeded.selfDisown, "kept_first_no_attempt");
  assertEquals(rpcShape(run), rpcShape(off));
});

Deno.test("兩發都被既有守門丟掉：跟關著時一樣整輪失敗（這道檢查沒有多救、也沒有多擋）", async () => {
  const off = await runChat({ replies: [GUARD_REJECTED, GUARD_REJECTED] });
  const run = await runChat({
    flag: "true",
    replies: [GUARD_REJECTED, GUARD_REJECTED],
  });
  assertEquals(run.status, off.status);
  assertEquals(run.body, off.body);
  assertEquals(rpcShape(run), rpcShape(off));
});

Deno.test("開關沒生效的每一種設法：她賴掉也不重寫、只打一發（跟接線前一樣）", async () => {
  const cases: Parameters<typeof runChat>[0][] = [
    { replies: [DISOWN, REWRITE] },
    { flag: "off", replies: [DISOWN, REWRITE] },
    { flag: "亂填", replies: [DISOWN, REWRITE] },
    { flag: "TRUE", replies: [DISOWN, REWRITE] },
    { flag: "test", replies: [DISOWN, REWRITE] },
    { flag: "true", agency: "off", replies: [DISOWN, REWRITE] },
    { flag: "true", agency: "shadow", replies: [DISOWN, REWRITE] },
  ];
  for (const c of cases) {
    const label = JSON.stringify([c.flag, c.agency]);
    const run = await runChat(c);
    assertEquals(run.status, 200, label);
    assertEquals(run.body.reply, DISOWN, label);
    // 生成只有一發（第二則假回覆被評分器吃掉，沒有第三次呼叫）。
    assertEquals(run.deepSeekCalls.length, 2, label);
    assertEquals("selfDisown" in run.succeeded, false, label);
    assertEquals("selfConsistency" in run.succeeded, false, label);
    assert(
      !JSON.stringify(run.deepSeekCalls).includes(
        OWN_WORDS_REWRITE_INSTRUCTION,
      ),
      label,
    );
  }
  // test：測試帳號才生效。
  assert(TEST_EMAILS.length > 0);
  const tester = await runChat({
    flag: "test",
    user: { id: "user-test", email: TEST_EMAILS[0] },
    replies: [DISOWN, REWRITE],
  });
  assertEquals(tester.body.reply, REWRITE);
  assertEquals(tester.succeeded.selfDisown, "rewritten");
});

Deno.test("時鐘：關著時一次都不多讀；開著時每輪多讀一次，命中才再讀一次", async () => {
  const off = await runChat({ replies: ["蛤 什麼設計理念"] });
  const offGarbage = await runChat({
    flag: "亂填",
    replies: ["蛤 什麼設計理念"],
  });
  const on = await runChat({ flag: "true", replies: ["蛤 什麼設計理念"] });
  assertEquals(offGarbage.clockReads, off.clockReads);
  assertEquals(on.clockReads, off.clockReads + 1);
  const offHit = await runChat({ replies: [DISOWN] });
  const hitNoTime = await runChat({
    flag: "true",
    replies: [DISOWN],
    clockAfterCalls: [0, GENERATION_BUDGET_MS],
  });
  assertEquals(hitNoTime.succeeded.selfDisown, "kept_first_no_time");
  assertEquals(hitNoTime.clockReads, offHit.clockReads + 2);
});

Deno.test("她上一則賴掉了：下一輪的指令多一行提醒她是自己搞混；關著沒有", async () => {
  const turns = [
    ...ROUND_5,
    { role: "ai", text: DISOWN },
    { role: "user", text: "妳自己講的啊" },
  ];
  const on = await runChat({ flag: "true", turns, replies: ["好啦 是我講的"] });
  const off = await runChat({ turns, replies: ["好啦 是我講的"] });
  assertEquals(on.status, 200);
  const prompt = (run: Run) => run.chatCalls[0].messages[0].content as string;
  const reminders = (["tease", "direct", "soft"] as const).map((tone) =>
    ownWordsPlanLine("reminder", tone)
  );
  assertEquals(reminders.filter((line) => prompt(on).includes(line)).length, 1);
  assertEquals(reminders.some((line) => prompt(off).includes(line)), false);
  assertEquals(on.succeeded.ownWordsLine, "reminder");
  assertEquals(on.chatCalls.length, 1);
  // 這一輪她認了：不重寫。
  assertEquals("selfDisown" in on.succeeded, false);
});

Deno.test("他原樣講回她的話：那一輪的指令多一行「那句是你講的」；那個詞他這一則也講了，她引回去不算賴給他", async () => {
  const turns = [
    ...BEFORE,
    { role: "user", text: "妳剛說我們公司欸，妳不是接案的嗎" },
  ];
  const quoted = (["tease", "direct", "soft"] as const).map((tone) =>
    ownWordsPlanLine("quoted", tone)
  );
  const on = await runChat({
    flag: "true",
    turns,
    replies: ["我有說嗎\n你說的「我們公司」是哪間", REWRITE],
  });
  assertEquals(on.status, 200);
  const prompt = on.chatCalls[0].messages[0].content as string;
  assertEquals(quoted.filter((line) => prompt.includes(line)).length, 1);
  assertEquals(on.succeeded.ownWordsLine, "quoted");
  // 他這一則自己講了「我們公司」，她引回去不算賴給他（那個詞他真的講過）：照送。
  assertEquals(on.chatCalls.length, 1);
  assertEquals("selfDisown" in on.succeeded, false);
});

// ── Haiku 路線（PRACTICE_CHAT_MODEL_ROUTING=mixed 的介入輪）──────────────────

/**
 * 她講過「我們公司」之後他連丟兩句接不上的碎片：對話判斷會介入，這一輪走 Haiku。
 * 她的上一則是「東東是誰」，所以這裡用另一種命中：把自己的詞說成他講的。
 */
const HAIKU_DISOWN = "你說的「我們公司」是哪間\n我有說過嗎";
const HAIKU_STILL_DISOWN = "你剛剛講「我們公司」欸\n你記錯人了吧";
const HAIKU_TURNS: Turn[] = [
  ...BEFORE,
  { role: "user", text: "東東" },
  { role: "ai", text: "東東是誰" },
  { role: "user", text: "阿布達比" },
];

Deno.test("Haiku 路線：命中後重寫也打 Haiku；重寫失敗送第一發，不退回 DeepSeek 多打一發", async () => {
  const base = { flag: "true", routing: "mixed", turns: HAIKU_TURNS };
  const off = await runChat({
    routing: "mixed",
    turns: HAIKU_TURNS,
    replies: [],
    claudeReplies: [HAIKU_DISOWN],
  });
  assertEquals(off.status, 200);
  assertEquals(off.body.reply, HAIKU_DISOWN);
  assertEquals(off.claudeCalls.length, 1);
  // DeepSeek 只有評分器那一發。
  assertEquals(off.deepSeekCalls.length, 1);

  const rewritten = await runChat({
    ...base,
    replies: [],
    claudeReplies: [HAIKU_DISOWN, REWRITE],
  });
  assertEquals(rewritten.status, 200);
  assertEquals(rewritten.body.reply, REWRITE);
  assertEquals(rewritten.claudeCalls.length, 2);
  assertEquals(rewritten.deepSeekCalls.length, 1);
  assertEquals(rewritten.succeeded.selfDisown, "rewritten");
  assertEquals(rewritten.claudeCalls[1].messages.at(-1), {
    role: "user",
    content: OWN_WORDS_REWRITE_INSTRUCTION,
  });

  for (
    const second of [
      new Error("claude_timeout"),
      new Error("claude_http_500"),
      GUARD_REJECTED,
      HAIKU_STILL_DISOWN,
    ]
  ) {
    const label = String(second);
    const run = await runChat({
      ...base,
      // DeepSeek 只該有評分器那一發；要是退回 DeepSeek 多打一發，下面的次數會變 2。
      replies: [],
      claudeReplies: [HAIKU_DISOWN, second],
    });
    assertEquals(run.status, 200, label);
    assertEquals(run.body, off.body, label);
    assertEquals(run.claudeCalls.length, 2, label);
    assertEquals(run.deepSeekCalls.length, 1, label);
    assert(
      !run.lines.some((l) => l.includes("practice_chat_model_fallback")),
      label,
    );
    assertEquals(run.succeeded.chatModelFallback ?? false, false, label);
    assertEquals(
      run.rpcCalls.map((c) => c.fn),
      off.rpcCalls.map((c) => c.fn),
      label,
    );
    assertEquals(commits(run).length, 1, label);
  }
});
