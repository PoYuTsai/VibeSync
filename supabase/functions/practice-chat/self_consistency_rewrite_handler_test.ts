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
import { checkOutRewriteInstruction } from "./conversation_agency.ts";
import {
  CHAT_PROMPT_MAX_CHARS,
  CHAT_PROMPT_RETRY_RESERVE_CHARS,
  chatPromptChars,
} from "./prompt.ts";
import {
  HEAT_RESPONSE_HIDDEN_HEADINGS,
  REPLY_STYLE_HIDDEN_HEADINGS,
} from "./visible_text_guard.ts";
/** 撐大指令用的圖片檔名個數（主審的案例是 541 個；這裡留一點空間給補字）。 */
const PROMPT_INFLATE_TOKENS = 541;
const PAD_TURNS = 117;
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
  /** 請求 body 多帶的欄位（例如 Game 的 profileId）。 */
  body?: Record<string, unknown>;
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
      makeRequest(
        chatBody({ practiceMode, turns: opts.turns ?? ROUND_5, ...opts.body }),
      ),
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
    // 聊天生成那幾發：system 是她的指令（有身份防線那一段）；評分器的不是。
    chatCalls: deepSeekCalls.filter((call) =>
      String(call.messages[0]?.content ?? "").includes("身份防線")
    ),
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

// ── 主審第 1 輪 P1 ───────────────────────────────────────────────────────────

const MODES = ["beginner", "game", "standard"] as const;
/** 三種模式各自要的帳本、抽卡紀錄與請求欄位。 */
function modeSetup(mode: typeof MODES[number]): {
  practiceMode: string;
  extra: Partial<FakeOptions>;
  body: Record<string, unknown>;
} {
  return {
    practiceMode: mode,
    extra: {
      ledger: ledger({ practice_mode: mode }),
      ...(mode === "game"
        ? { drawEvents: [{ profile_id: "practice_girl_004" }] }
        : {}),
    },
    body: mode === "game" ? { profileId: "practice_girl_004" } : {},
  };
}
const QUOTED_TURNS: Turn[] = [
  ...BEFORE,
  { role: "user", text: "妳剛說我們公司欸，妳不是接案的嗎" },
];
const ALL_OWN_WORDS_LINES = (["quoted", "reminder"] as const).flatMap((kind) =>
  (["tease", "direct", "soft"] as const).map((tone) =>
    ownWordsPlanLine(kind, tone)
  )
);
const chatPrompt = (run: Run) => String(run.chatCalls[0].messages[0].content);
const hasOwnWordsLine = (run: Run) =>
  ALL_OWN_WORDS_LINES.some((line) => chatPrompt(run).includes(line));

Deno.test("主審 P1-2：說話習慣關著、對話判斷沒介入時，多的那一行不起標題；她回「你平常的說話習慣就這樣嗎」跟關著一樣 200、照送、落帳相同", async () => {
  const reply = "你平常的說話習慣就這樣嗎";
  for (const mode of MODES) {
    const setup = modeSetup(mode);
    const base = {
      ...setup,
      turns: QUOTED_TURNS,
      env: { PRACTICE_REPLY_STYLE_ENABLED: "off" },
      // 只放一則：基準第一發就收下。要是新版把它擋掉重打，會吃到評分器那一則而失敗。
      replies: [reply],
    };
    const off = await runChat(base);
    const on = await runChat({ ...base, flag: "true" });
    assertEquals(off.status, 200, mode);
    assertEquals(on.status, 200, mode);
    assertEquals(on.body, off.body, mode);
    assertEquals(on.body.reply, reply, mode);
    assertEquals(on.chatCalls.length, 1, mode);
    // 落帳相同：RPC 是同樣那幾支、同樣順序，落帳那一支的參數逐項相同。關係列那一支只差
    // 第 1 刀的「這場問過他了」（她這句是在問他），其餘相同。
    assertEquals(on.rpcCalls.map((c) => c.fn), off.rpcCalls.map((c) => c.fn));
    assertEquals(
      commits(on).map((c) => c.params),
      commits(off).map((c) => c.params),
      mode,
    );
    assertEquals(
      rpcShape(on).replace('"askedAboutUser":true,', ""),
      rpcShape(off),
      mode,
    );
    assertEquals(commits(on).length, 1, mode);
    // 那一行在（這一輪真的有觸發），但整份指令沒有「本輪回應方式」這個標題。
    assert(hasOwnWordsLine(on), mode);
    assert(!chatPrompt(on).includes("本輪回應方式"), mode);
    assert(!chatPrompt(off).includes("本輪回應方式"), mode);
    assertEquals(on.succeeded.ownWordsLine, "quoted", mode);
  }
});

Deno.test("主審 P1-2：這支開關不新增守門標籤——每一個隱藏標題當成她的回覆，各種情境下開著與關著的結果逐一相同", async () => {
  const scenarios: [string, Turn[]][] = [
    ["他引用她的詞", QUOTED_TURNS],
    ["她上一則賴掉", [
      ...ROUND_5,
      { role: "ai", text: DISOWN },
      { role: "user", text: "妳自己講的啊" },
    ]],
    ["平常", ROUND_5],
    ["對話判斷介入", HAIKU_TURNS],
  ];
  const labels = [
    ...REPLY_STYLE_HIDDEN_HEADINGS,
    ...HEAT_RESPONSE_HIDDEN_HEADINGS,
  ];
  let compared = 0;
  for (const mode of MODES) {
    for (const style of ["true", "off"]) {
      for (const heat of [false, true]) {
        for (const [name, turns] of scenarios) {
          for (const label of labels) {
            const probe = `${label}就這樣嗎`;
            const base = {
              ...modeSetup(mode),
              turns,
              env: {
                PRACTICE_REPLY_STYLE_ENABLED: style,
                ...(heat ? { PRACTICE_HEAT_RESPONSE: "true" } : {}),
              },
              replies: [probe, probe],
            };
            const off = await runChat(base);
            const on = await runChat({ ...base, flag: "true" });
            const at = `${mode}/style=${style}/heat=${heat}/${name}/${label}`;
            assertEquals(on.status, off.status, at);
            // 第 3 刀：她上一則賴掉的那一輪，開著時這一輪的分數受保護（這裡評分器吃到
            // 的是第二則 probe、判不出來，關著保守扣 2、開著不加不減）。那是分數的差別，
            // 不是守門的差別：守門看的是她的回覆、狀態碼、打了幾發，這三樣仍然逐一相同。
            const scoreProtected = name === "她上一則賴掉" &&
              mode !== "standard";
            const guardView = (body: Record<string, unknown>) =>
              scoreProtected ? { ...body, temperature: null } : body;
            assertEquals(guardView(on.body), guardView(off.body), at);
            if (scoreProtected && on.status === 200) {
              const heatDelta = (body: Record<string, unknown>) =>
                (body.temperature as { delta: number }).delta;
              assert(heatDelta(on.body) >= heatDelta(off.body), at);
              assertEquals(heatDelta(on.body), 0, at);
            }
            assertEquals(on.chatCalls.length, off.chatCalls.length, at);
            compared++;
          }
        }
      }
    }
  }
  assertEquals(compared, 3 * 2 * 2 * 4 * labels.length);
});

/** 主審的案例：舊角色說「我今晚要去醫院值班」，換了角色，他問「妳說醫院值班很累嗎」。 */
const OTHER_CHARACTER_TURNS: Turn[] = [
  { role: "user", text: "嗨嗨" },
  { role: "ai", text: "嗨 我今晚要去醫院值班" },
  { role: "user", text: "妳說醫院值班很累嗎" },
];
const OTHER_CHARACTER_THREAD = {
  profile_id: "practice_girl_003",
  temperature_score: 40,
  familiarity_score: 10,
  recent_facts: {},
};

Deno.test("主審 P1-1（換角色的當輪）：關係列是別位角色時，不認逐字稿裡她的話——沒有多的那一行、她賴也不重寫", async () => {
  for (const mode of MODES) {
    const setup = modeSetup(mode);
    const mismatch = {
      ...setup,
      flag: "true",
      turns: OTHER_CHARACTER_TURNS,
      extra: { ...setup.extra, thread: OTHER_CHARACTER_THREAD },
    };
    // 對照：同一段對話、沒有別位角色的列（這位角色自己的話）→ 會觸發。
    const own = await runChat({
      ...setup,
      flag: "true",
      turns: OTHER_CHARACTER_TURNS,
      replies: ["還好啦"],
    });
    assert(hasOwnWordsLine(own), mode);
    const run = await runChat({ ...mismatch, replies: ["還好啦"] });
    assertEquals(run.status, 200, mode);
    assert(
      run.lines.some((l) =>
        l.includes("practice_relationship_thread_profile_mismatch")
      ),
      mode,
    );
    assert(!hasOwnWordsLine(run), mode);
    assertEquals("ownWordsLine" in run.succeeded, false, mode);
    // 指令＝同一輪把觸發的那一行拿掉之後的那一份（開著、但沒有觸發時的樣子）。
    const line = ALL_OWN_WORDS_LINES.find((l) => chatPrompt(own).includes(l))!;
    assertEquals(
      chatPrompt(run),
      chatPrompt(own).replace(`\n- ${line}`, "").replace(`\n\n${line}`, ""),
      mode,
    );
    // 她把那句話賴給他：別位角色的話不算她的，不重寫。
    const disown = "你說的「我今晚要去醫院值班」是什麼\n我有說過嗎";
    const disowned = await runChat({ ...mismatch, replies: [disown] });
    assertEquals(disowned.status, 200, mode);
    assertEquals(disowned.body.reply, disown, mode);
    assertEquals(disowned.chatCalls.length, 1, mode);
    assertEquals("selfDisown" in disowned.succeeded, false, mode);
    // 對照：是她自己的話時，同一句會被重寫。
    const ownDisowned = await runChat({
      ...setup,
      flag: "true",
      turns: OTHER_CHARACTER_TURNS,
      replies: [disown, "喔對 是我講的"],
    });
    assertEquals(ownDisowned.succeeded.selfDisown, "rewritten", mode);
  }
});

/** 用圖片檔名把指令撐大（每個 `a.jpg` 進指令時會換成比較長的佔位字）。 */
function inflatedTurns(jpgTokens: number, pad: number, last: Turn[]): Turn[] {
  const turns: Turn[] = [];
  let left = jpgTokens;
  while (left > 0) {
    const n = Math.min(83, left);
    turns.push({
      role: turns.length % 2 === 0 ? "user" : "ai",
      text: "a.jpg ".repeat(n).trim(),
    });
    left -= n;
  }
  // 補字固定分在 117 則裡（每則至少 1 個字）：則數不變，總長才會跟著 pad 一個字一個字走。
  let rest = pad - PAD_TURNS;
  if (rest < 0) throw new Error("pad 太小");
  for (let i = 0; i < PAD_TURNS; i++) {
    const n = Math.min(499, rest);
    turns.push({
      role: turns.length % 2 === 0 ? "user" : "ai",
      text: "啊".repeat(1 + n),
    });
    rest -= n;
  }
  if (rest > 0) throw new Error("pad 太大");
  if (turns.length % 2 === 1) throw new Error("最後三則要從他開始");
  return [...turns, ...last];
}
const NIGHT_MARKET: Turn[] = [
  { role: "user", text: "今天好累" },
  { role: "ai", text: "下班要去逛夜市" },
  { role: "user", text: "妳說下班要去逛夜市 那要不要一起" },
];

Deno.test("主審 P1-3（handler）：圖片檔名把指令撐到門檻（上限減保留區）邊緣時，開著的指令不超過門檻，否則整份退回；整份退回時 telemetry 記原因、不重寫", async () => {
  const setup = modeSetup("game");
  const run = (flag: string | undefined, turns: Turn[], replies: string[]) =>
    runChat({ ...setup, flag, turns, replies });
  const sent = (r: Run) => chatPromptChars(r.chatCalls[0].messages);
  const tokens = PROMPT_INFLATE_TOKENS;
  // 先量：沒有補字時關著多長，再把關著的長度補到指定的位置。
  const offBase = await run(
    undefined,
    inflatedTurns(tokens, PAD_TURNS, NIGHT_MARKET),
    [
      "好啊",
    ],
  );
  assertEquals(offBase.status, 200);
  // 把關的門檻是上限減保留區；下面的 offset 是關著的長度離門檻多遠。
  const limit = CHAT_PROMPT_MAX_CHARS - CHAT_PROMPT_RETRY_RESERVE_CHARS;
  const room = PAD_TURNS + limit - sent(offBase);
  assert(room > 1000 && room < 58_000, `要重調 tokens：room=${room}`);
  let sawLine = 0, sawNoLine = 0, sawSkipped = 0;
  let skippedOffset = 0;
  // 關著的長度從「門檻 − 200」一路掃到「門檻 ＋ 3」：開著的每一格都守住那條性質。
  const offsets = [
    ...Array.from({ length: 41 }, (_, i) => -200 + i * 5),
    ...[-3, -2, -1, 1, 2, 3],
  ];
  for (const offset of offsets) {
    const turns = inflatedTurns(tokens, room + offset, NIGHT_MARKET);
    const off = await run(undefined, turns, ["好啊"]);
    const on = await run("true", turns, ["好啊"]);
    assertEquals(off.status, 200, String(offset));
    assertEquals(on.status, 200, String(offset));
    assertEquals(sent(off), limit + offset, String(offset));
    assert(
      sent(on) <= Math.max(CHAT_PROMPT_MAX_CHARS, sent(off)),
      `offset=${offset} on=${sent(on)} off=${sent(off)}`,
    );
    if (on.succeeded.selfConsistencySkipped === "prompt_budget") {
      sawSkipped++;
      skippedOffset = offset;
      assert(sent(on) > limit, String(offset));
      // 整份就是關著的那一份；不記指令版本、沒有多的那一行。
      assertEquals(on.chatCalls[0].messages, off.chatCalls[0].messages);
      assertEquals("selfConsistencyPolicy" in on.succeeded, false);
      assertEquals("ownWordsLine" in on.succeeded, false);
    } else {
      assert(sent(on) <= limit, String(offset));
      assertEquals(on.succeeded.selfConsistencyPolicy, "2026-12-31.own-words");
      if (on.succeeded.ownWordsLine === "quoted") sawLine++;
      else sawNoLine++;
    }
  }
  // 三段都走到了：那一行在、只拿掉那一行、整份退回。
  assert(
    sawLine > 0 && sawNoLine > 0 && sawSkipped > 0,
    [sawLine, sawNoLine, sawSkipped].join("/"),
  );

  // 整份退回的那一輪：她賴掉自己的話也不重寫（兩個判斷都不跑）。
  const disown = "你說的「下班要去逛夜市」是什麼\n我有說過嗎";
  const skipped = await run(
    "true",
    inflatedTurns(tokens, room + skippedOffset, NIGHT_MARKET),
    [disown],
  );
  assertEquals(skipped.succeeded.selfConsistencySkipped, "prompt_budget");
  assertEquals(skipped.body.reply, disown);
  assertEquals(skipped.chatCalls.length, 1);
  assertEquals("selfDisown" in skipped.succeeded, false);
});

Deno.test("主審 P1-3（重寫那一發）：開著的指令剛好在門檻（上限減保留區）就照常重寫，重寫那一發不超過上限；多 1 個字整份退回、不重寫", async () => {
  const setup = modeSetup("game");
  const tokens = PROMPT_INFLATE_TOKENS;
  // 他沒引用（沒有多的那一行），她這一則賴掉 → 只看重寫那一發的長度。
  const last: Turn[] = [
    { role: "user", text: "今天好累" },
    { role: "ai", text: "下班要去逛夜市" },
    { role: "user", text: "蛤" },
  ];
  const disown = "你說的「下班要去逛夜市」是什麼\n我有說過嗎";
  const run = (turns: Turn[], replies: string[]) =>
    runChat({ ...setup, flag: "true", turns, replies });
  const sent = (r: Run, i = 0) => chatPromptChars(r.chatCalls[i].messages);
  const limit = CHAT_PROMPT_MAX_CHARS - CHAT_PROMPT_RETRY_RESERVE_CHARS;
  const base = await run(inflatedTurns(tokens, PAD_TURNS, last), ["好啊"]);
  const room = PAD_TURNS + limit - sent(base);
  assert(room > 1000 && room < 58_000, `要重調 tokens：room=${room}`);
  const exact = await run(inflatedTurns(tokens, room, last), [disown, REWRITE]);
  assertEquals(exact.status, 200);
  assertEquals(exact.chatCalls.length, 2);
  assertEquals(sent(exact, 0), limit);
  assertEquals(sent(exact, 1), limit + OWN_WORDS_REWRITE_INSTRUCTION.length);
  assert(sent(exact, 1) <= CHAT_PROMPT_MAX_CHARS);
  assertEquals(exact.succeeded.selfDisown, "rewritten");
  assertEquals(exact.body.reply, REWRITE);

  const over = await run(inflatedTurns(tokens, room + 1, last), [disown]);
  assertEquals(over.status, 200);
  assertEquals(over.chatCalls.length, 1);
  assertEquals(over.succeeded.selfConsistencySkipped, "prompt_budget");
  assertEquals("selfDisown" in over.succeeded, false);
  assertEquals(over.body.reply, disown);
  assertEquals(commits(over).length, 1);
});

Deno.test("主審第 2 輪 P1：生成迴圈會接在原指令後面的每一則指令都不超過保留區（收尾改寫三種原因的每一種組合、認帳重寫），而且迴圈裡只有這兩種", async () => {
  // 收尾不合格的改寫指令是動態的：原因最多三種，全中時最長（上界）。
  const violations = ["multi_bubble", "too_long", "question"] as const;
  let longest = 0;
  for (let mask = 1; mask < 1 << violations.length; mask++) {
    const picked = violations.filter((_, i) => mask & (1 << i));
    const text = checkOutRewriteInstruction(picked);
    longest = Math.max(longest, text.length);
    assert(text.length <= CHAT_PROMPT_RETRY_RESERVE_CHARS, text);
  }
  assertEquals(longest, checkOutRewriteInstruction(violations).length);
  assert(
    OWN_WORDS_REWRITE_INSTRUCTION.length <= CHAT_PROMPT_RETRY_RESERVE_CHARS,
  );
  // 保留區留了倍數以上的餘裕。
  assert(longest * 2 <= CHAT_PROMPT_RETRY_RESERVE_CHARS, String(longest));
  // 列舉：聊天生成迴圈送給模型的 messages 只有一個來源（`messagesForAttempt`，DeepSeek
  // 與 Haiku 各呼叫一次），它在原指令後面只會接這兩種。新增第三種時這裡會紅，要先確認
  // 它的長度上界在保留區內。
  const source = await Deno.readTextFile(
    new URL("./handler.ts", import.meta.url),
  );
  assertEquals(source.split("...chatPromptBundle.messages,").length - 1, 2);
  assertEquals(source.split("messages: messagesForAttempt(),").length - 1, 2);
  assertEquals(source.split("messages: chatPromptBundle.messages").length, 1);
  assert(
    source.includes('{ role: "user" as const, content: checkOutRewrite }'),
  );
  assert(
    source.includes(
      '{ role: "user" as const, content: OWN_WORDS_REWRITE_INSTRUCTION }',
    ),
  );
});

/** 存檔說她這一輪要收尾（她說先去忙）：第一發含問句就會接收尾改寫指令再打第二發。 */
const CHECK_OUT_THREAD_004 = {
  profile_id: "practice_girl_004",
  temperature_score: 40,
  familiarity_score: 10,
  recent_facts: {
    conversationAgency: {
      version: 1,
      lastCoherence: "repetitive",
      unresolvedCount: 0,
      priorChallengeIssued: true,
      lastAgencyAct: "end_low_value_loop",
      lowValueStreak: 3,
      checkedOut: false,
    },
  },
};

Deno.test("主審第 2 輪 P1（性質）：同一份請求、同一串模型回答，開著的每一發送給聊天模型的長度 ≤ max(上限, 關著同一發的長度)；多打的那一發 ≤ max(上限, 關著最長那一發)——關著的原始指令從 上限−保留區−100 掃到 上限＋3", async () => {
  const setup = modeSetup("game");
  const tokens = PROMPT_INFLATE_TOKENS;
  const disown = "你說的「下班要去逛夜市」是什麼\n我有說過嗎";
  const scenarios: {
    name: string;
    tail: Turn[];
    replies: (string | Error)[];
    claudeReplies?: (string | Error)[];
    env?: Record<string, string>;
    thread?: Record<string, unknown>;
    routing?: string;
    /** 門檻以下那一格要看到的事（確認這個情境真的走到它要走的路）。 */
    expect: { offCalls: number; onCalls: number; line?: string };
  }[] = [
    {
      // 主審例一：照片修正關、她上一則賴掉（觸發提醒那一行）、這一輪要收尾，第一發含問句。
      name: "主審例一：提醒那一行＋收尾改寫",
      tail: [
        { role: "user", text: "今天好累" },
        { role: "ai", text: "下班要去逛夜市" },
        { role: "user", text: "蛤" },
        { role: "ai", text: "下班要去逛夜市？我有說過嗎\n你記錯人了吧" },
        { role: "user", text: "阿布達比" },
      ],
      replies: ["你在忙嗎", "先忙了"],
      thread: CHECK_OUT_THREAD_004,
      expect: { offCalls: 2, onCalls: 2, line: "reminder" },
    },
    {
      // 主審例二：照片修正開、沒有多的那一行、這一輪要收尾，第一發含問句。
      name: "主審例二：照片修正開＋收尾改寫",
      tail: [
        { role: "user", text: "東東" },
        { role: "ai", text: "東東是誰" },
        { role: "user", text: "阿布達比" },
      ],
      replies: ["你在忙嗎", "先忙了"],
      env: { PRACTICE_PHOTO_MEMORY_FIX: "true" },
      thread: CHECK_OUT_THREAD_004,
      expect: { offCalls: 2, onCalls: 2 },
    },
    {
      name: "平常輪",
      tail: [
        { role: "user", text: "今天好累" },
        { role: "ai", text: "辛苦了" },
        { role: "user", text: "我剛下班 想吃宵夜" },
      ],
      replies: ["好啊"],
      expect: { offCalls: 1, onCalls: 1 },
    },
    {
      name: "他引用她的話",
      tail: NIGHT_MARKET,
      replies: ["好啊"],
      expect: { offCalls: 1, onCalls: 1, line: "quoted" },
    },
    {
      name: "她賴掉要重寫",
      tail: [
        { role: "user", text: "今天好累" },
        { role: "ai", text: "下班要去逛夜市" },
        { role: "user", text: "蛤" },
      ],
      replies: [disown, REWRITE],
      expect: { offCalls: 1, onCalls: 2 },
    },
    {
      name: "既有守門擋下第一發",
      tail: NIGHT_MARKET,
      replies: [GUARD_REJECTED, "好啊"],
      expect: { offCalls: 2, onCalls: 2, line: "quoted" },
    },
    {
      // 對話判斷介入的那一輪走 Haiku；Haiku 失敗，同一發退回 DeepSeek。
      name: "Haiku 降級",
      tail: [
        { role: "user", text: "今天好累" },
        { role: "ai", text: "下班要去逛夜市" },
        { role: "user", text: "東東" },
        { role: "ai", text: "東東是誰" },
        { role: "user", text: "阿布達比" },
      ],
      replies: ["好啊"],
      claudeReplies: [new Error("claude_http_500")],
      routing: "mixed",
      expect: { offCalls: 2, onCalls: 2 },
    },
  ];
  const limit = CHAT_PROMPT_MAX_CHARS - CHAT_PROMPT_RETRY_RESERVE_CHARS;
  /** 這一輪每一次送給聊天模型的長度：Haiku 的在前、DeepSeek 的在後（同一輪的先後）。 */
  const lengths = (r: Run) => [
    ...r.claudeCalls.map((call) => chatPromptChars(call.messages)),
    ...r.chatCalls.map((call) => chatPromptChars(call.messages)),
  ];
  let cells = 0, appended = 0, skippedCells = 0;
  for (const scenario of scenarios) {
    const run = (flag: string | undefined, pad: number) =>
      runChat({
        ...setup,
        flag,
        turns: inflatedTurns(tokens, pad, scenario.tail),
        replies: scenario.replies,
        ...(scenario.claudeReplies
          ? { claudeReplies: scenario.claudeReplies }
          : {}),
        ...(scenario.routing ? { routing: scenario.routing } : {}),
        env: scenario.env,
        extra: {
          ...setup.extra,
          ...(scenario.thread ? { thread: scenario.thread } : {}),
        },
      });
    // 關著的原始指令（第一發）長度是 pad 的一次函數：先量一格，之後直接指定長度。
    const probePad = 40_000;
    const offProbe = await run(undefined, probePad);
    const onProbe = await run("true", probePad);
    assertEquals(offProbe.status, 200, scenario.name);
    assertEquals(
      lengths(offProbe).length,
      scenario.expect.offCalls,
      scenario.name,
    );
    assertEquals(
      lengths(onProbe).length,
      scenario.expect.onCalls,
      scenario.name,
    );
    assertEquals(
      onProbe.succeeded.ownWordsLine,
      scenario.expect.line,
      scenario.name,
    );
    const padFor = (offLength: number) =>
      probePad + offLength - lengths(offProbe)[0];
    // 開著比關著多幾個字（那一行在的時候）：開著跨過門檻的那一格落在哪裡由它決定。
    const delta = lengths(onProbe)[0] - lengths(offProbe)[0];
    const crossing = limit - delta;
    const targets = new Set<number>();
    // 取樣：每 25 個字一格。
    for (
      let at = limit - 100;
      at <= CHAT_PROMPT_MAX_CHARS + 3;
      at += 25
    ) targets.add(at);
    // 逐格：開著跨過門檻的前後（含拿掉那一行之後再跨一次的那一段，那一行最長 65 字）、
    // 關著剛好在門檻的前後、關著剛好在上限的前後。
    for (let at = crossing - 5; at <= crossing + 75; at++) targets.add(at);
    for (let at = limit - 5; at <= limit + 5; at++) targets.add(at);
    // 關著的第二發（原指令加收尾改寫指令）剛好在上限的前後——主審第 2 輪的兩例就在這裡。
    const offAppend = Math.max(...lengths(offProbe)) - lengths(offProbe)[0];
    if (offAppend > 0) {
      for (
        let at = CHAT_PROMPT_MAX_CHARS - offAppend - 5;
        at <= CHAT_PROMPT_MAX_CHARS - offAppend + 5;
        at++
      ) targets.add(at);
    }
    for (
      let at = CHAT_PROMPT_MAX_CHARS - 5;
      at <= CHAT_PROMPT_MAX_CHARS + 3;
      at++
    ) targets.add(at);
    for (const target of [...targets].sort((x, y) => x - y)) {
      const off = await run(undefined, padFor(target));
      const on = await run("true", padFor(target));
      const at = `${scenario.name} / 關著 ${target}`;
      assertEquals(off.status, 200, at);
      assertEquals(on.status, 200, at);
      const offLengths = lengths(off);
      const onLengths = lengths(on);
      assertEquals(offLengths[0], target, at);
      const offLongest = Math.max(...offLengths);
      for (const [i, length] of onLengths.entries()) {
        const bound = Math.max(
          CHAT_PROMPT_MAX_CHARS,
          i < offLengths.length ? offLengths[i] : offLongest,
        );
        assert(length <= bound, `${at} / 第 ${i + 1} 發 ${length} > ${bound}`);
      }
      if (onLengths.length > 1) appended++;
      if (on.succeeded.selfConsistencySkipped === "prompt_budget") {
        skippedCells++;
        // 整份退回：每一發都跟關著的一模一樣長，發數也一樣。
        assertEquals(onLengths, offLengths, at);
      }
      cells++;
    }
  }
  assert(appended > 0 && skippedCells > 0);
  console.log(
    `指令長度性質：${scenarios.length} 個情境、${cells} 格（每格開與關各跑一次）；有第二發的 ${appended} 格、整份退回的 ${skippedCells} 格`,
  );
});
