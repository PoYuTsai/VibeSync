// PRACTICE_SELF_CONSISTENCY 第 3 刀，整條 handler 跑：哪幾輪算「她搞混自己說過的話」（觸發）。
// 觸發只多文字：評分器的 user 訊息尾端多一行、telemetry 多 `selfMixup`。分數、心情、落帳
// 都不看有沒有觸發——那一半由 `self_mixup_trigger_baseline_test.ts` 對照基準樹逐位元組比。
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";
import {
  chatBody,
  type FakeOptions,
  ledger,
  makeFake,
  makeRequest,
} from "./handler_test_fake.ts";
import { selfMixupClassifierFact } from "./self_mixup.ts";

const AGENCY_ENV = "PRACTICE_CONVERSATIONAL_AGENCY_ENABLED";
const SELF_ENV = "PRACTICE_SELF_CONSISTENCY";
const PREMISE_ENV = "PRACTICE_SCORE_PREMISE_GATE";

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
const DISOWN = "我們公司？我有說過我在公司上班嗎\n你是不是記錯人了";
const STILL_DISOWN = "我們公司？我什麼時候說的\n你怎麼知道我在哪上班";
const REWRITE = "欸對 那句是我講的\n我講太快了 我是接案的啦";
const ROUND_6_HER = "有問題的是你吧";
const ROUND_7_HER = "你怎麼會說「我們公司」？你到底是在哪認識我的";
/** 第 5 輪：他送出，她這一則正要賴。 */
const ROUND_5: Turn[] = [...BEFORE, {
  role: "user",
  text: "跟你訊息設計理念啊",
}];
const round6 = (hisText = "妳自己講的啊"): Turn[] => [
  ...ROUND_5,
  { role: "ai", text: DISOWN },
  { role: "user", text: hisText },
];
/** 第 6 輪：她的上一則（第 5 輪）賴了。 */
const ROUND_6 = round6();
/** 第 7 輪：她的上一則（第 6 輪）沒賴，這一則又賴。 */
const ROUND_7: Turn[] = [
  ...ROUND_6,
  { role: "ai", text: ROUND_6_HER },
  { role: "user", text: "蛤" },
];
/** 第 8 輪：她的上一則（第 7 輪）賴了。 */
const ROUND_8: Turn[] = [
  ...ROUND_7,
  { role: "ai", text: ROUND_7_HER },
  { role: "user", text: "我沒說啊" },
];
/** 沒有人搞混的對照：同樣長度的平常聊天。 */
const PLAIN: Turn[] = [
  ...BEFORE.slice(0, 4),
  { role: "user", text: "包工頭 系統櫃" },
  { role: "ai", text: "系統櫃老闆喔\n那你應該很恨設計師一直改尺寸吧" },
  { role: "user", text: "跟你訊息設計理念啊" },
  { role: "ai", text: "哈哈 你想聽哪一種" },
  { role: "user", text: "妳自己講的啊" },
];

interface Verdict {
  connection?: string;
  impact?: string;
  testHandling?: string;
  boundary?: string;
  partnerMood?: string;
  moodConfidence?: number;
  coherence?: string;
  sharedPastClaim?: boolean;
  herTestBeforeUser?: boolean;
  overallWarmth?: string;
}
const verdict = (v: Verdict = {}): Verdict => v;
/**
 * 評分器的假回覆。判斷器的格式是嚴格的（多一個欄位就整筆作廢），所以照這一輪實際開著
 * 的開關決定帶哪些欄位：agency on 才有連貫那幾格、PRACTICE_SCORE_PREMISE_GATE 開著才有
 * 「她有沒有出題」「整段溫度」、升溫回應開著才有「她這一則有沒有探他」。
 */
function verdictJson(
  v: Verdict,
  on: { agency: boolean; premise: boolean; probe: boolean },
): string {
  const {
    coherence,
    sharedPastClaim,
    herTestBeforeUser,
    overallWarmth,
    ...core
  } = v;
  return JSON.stringify({
    connection: "neutral",
    impact: "medium",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "neutral",
    moodConfidence: 0.9,
    innerThought: "這一輪心裡的話",
    ...core,
    ...(on.agency
      ? {
        coherence: coherence ?? "connected",
        aiChallengedThisTurn: false,
        sharedPastClaim: sharedPastClaim ?? false,
        accommodatingSelfFact: false,
      }
      : {}),
    ...(on.agency && on.probe ? { aiProbedThisTurn: false } : {}),
    ...(on.premise
      ? {
        herTestBeforeUser: herTestBeforeUser ?? false,
        overallWarmth: overallWarmth ?? "neutral",
      }
      : {}),
  });
}

interface Run {
  status: number;
  body: Record<string, unknown>;
  temperature: Record<string, unknown>;
  /** `update_practice_learning_state` 的參數（最後一次）。 */
  update: Record<string, unknown>;
  rpcNames: string[];
  commits: { fn: string; params: Record<string, unknown> }[];
  deepSeekCalls: ReturnType<typeof makeFake>["state"]["deepSeekCalls"];
  /** 評分器那一發的 user 訊息。 */
  classifierUser: string;
  succeeded: Record<string, unknown>;
}

async function runChat(opts: {
  turns: Turn[];
  /** 生成那幾發的假回覆。 */
  replies?: ReadonlyArray<string | Error>;
  /** 評分器的判定（預設是普通的一句）；字串或 Error＝判斷器壞掉。 */
  classifier?: Verdict | string | Error;
  flag?: string;
  agency?: string;
  premise?: boolean;
  practiceMode?: string;
  temperature?: number;
  familiarity?: number;
  ledgerMood?: string;
  env?: Record<string, string>;
  extra?: Partial<FakeOptions>;
  body?: Record<string, unknown>;
  user?: { id: string; email?: string | null };
}): Promise<Run> {
  const practiceMode = opts.practiceMode ?? "beginner";
  const game = practiceMode === "game";
  const classifier = opts.classifier ?? verdict();
  const classifierReply =
    typeof classifier === "string" || classifier instanceof Error
      ? classifier
      : verdictJson(classifier, {
        agency: (opts.agency ?? "true") === "true",
        premise: opts.premise !== false,
        probe: opts.env?.PRACTICE_HEAT_RESPONSE === "true",
      });
  const fake = makeFake({
    ledger: ledger({
      practice_mode: practiceMode,
      ...(practiceMode === "standard" ? {} : {
        temperature_score: opts.temperature ?? 50,
        familiarity_score: opts.familiarity ?? 20,
      }),
      ...(opts.ledgerMood
        ? {
          partner_mood: opts.ledgerMood,
          partner_inner_thought: "之前心裡的話",
        }
        : {}),
    }),
    ...(game ? { drawEvents: [{ profile_id: "practice_girl_004" }] } : {}),
    ...(opts.user ? { user: opts.user } : {}),
    deepSeekReplies: [
      ...(opts.replies ?? ["嗯嗯"]),
      classifierReply,
    ],
    monotonicNowValues: [0],
    env: {
      [AGENCY_ENV]: opts.agency ?? "true",
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      ...(opts.flag === "unset" ? {} : { [SELF_ENV]: opts.flag ?? "true" }),
      ...(opts.premise === false ? {} : { [PREMISE_ENV]: "true" }),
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
      makeRequest(chatBody({
        practiceMode,
        turns: opts.turns,
        ...(game ? { profileId: "practice_girl_004" } : {}),
        ...opts.body,
      })),
    );
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  const body = await response.json();
  const succeededLine = lines.find((l) =>
    l.includes('"event":"practice_chat_succeeded"')
  );
  const updates = fake.state.rpcCalls.filter((c) =>
    c.fn === "update_practice_learning_state"
  );
  const classifierCall = fake.state.deepSeekCalls.find((call) =>
    String(call.messages[0]?.content ?? "").includes("互動結果分類器")
  );
  return {
    status: response.status,
    body,
    temperature: (body.temperature ?? {}) as Record<string, unknown>,
    update: updates.length ? updates[updates.length - 1].params : {},
    rpcNames: fake.state.rpcCalls.map((c) => c.fn),
    commits: fake.state.rpcCalls.filter((c) =>
      c.fn.startsWith("commit_practice_chat")
    ),
    deepSeekCalls: fake.state.deepSeekCalls,
    classifierUser: String(classifierCall?.messages[1]?.content ?? ""),
    succeeded: succeededLine ? JSON.parse(succeededLine) : {},
  };
}

const delta = (run: Run) =>
  [run.update.p_temperature_delta, run.update.p_familiarity_delta] as [
    number,
    number,
  ];
const mixup = (run: Run) => run.succeeded.selfMixup as string | undefined;
// ── 觸發條件：真機第 5、6、7 輪 ──────────────────────────────────────────────

Deno.test("觸發：真機第 5 輪（這一則賴了、重寫沒救回來）、第 6 輪（上一則賴了）、第 7 輪（這一則又賴）、第 8 輪（上一則）", async () => {
  const r5 = await runChat({ turns: ROUND_5, replies: [DISOWN, STILL_DISOWN] });
  assertEquals(r5.status, 200);
  assertEquals(r5.body.reply, DISOWN);
  assertEquals(mixup(r5), "this_turn");
  const r6 = await runChat({ turns: ROUND_6, replies: [ROUND_6_HER] });
  assertEquals(r6.body.reply, ROUND_6_HER);
  assertEquals(mixup(r6), "previous");
  const r7 = await runChat({
    turns: ROUND_7,
    replies: [ROUND_7_HER, ROUND_7_HER],
  });
  assertEquals(r7.body.reply, ROUND_7_HER);
  assertEquals(mixup(r7), "this_turn");
  const r8 = await runChat({ turns: ROUND_8, replies: ["好啦"] });
  assertEquals(mixup(r8), "previous");
  // 上一則賴了、這一則（重寫失敗）又賴：兩個都算。
  const both = await runChat({
    turns: ROUND_6,
    replies: [ROUND_7_HER, ROUND_7_HER],
  });
  assertEquals(mixup(both), "both");
  for (const run of [r5, r6, r7, r8, both]) {
    // 評分器多一行事實：哪個詞是她先說的。接在最後面。
    assert(run.classifierUser.endsWith(selfMixupClassifierFact("我們公司")));
    // 沒有任何跟分數保護有關的 telemetry。
    assertEquals(run.succeeded.selfMixupScore, undefined);
    assertEquals(run.status, 200);
    assertEquals(run.commits.length, 1);
  }
});

Deno.test("不觸發：平常聊天、重寫成功的那一輪、他亂編她否認、第 9 輪之後", async () => {
  const plain = await runChat({ turns: PLAIN });
  const rewritten = await runChat({
    turns: ROUND_5,
    replies: [DISOWN, REWRITE],
  });
  assertEquals(rewritten.body.reply, REWRITE);
  assertEquals(rewritten.succeeded.selfDisown, "rewritten");
  const madeUp = await runChat({
    turns: [
      { role: "user", text: "嗨" },
      { role: "ai", text: "嗨" },
      { role: "user", text: "妳上次說妳在台積電上班" },
    ],
    replies: ["我沒說過吧，你記錯人了"],
  });
  const later = await runChat({
    turns: [
      ...ROUND_8,
      { role: "ai", text: "好啦" },
      { role: "user", text: "那聊別的" },
    ],
  });
  for (const run of [plain, rewritten, madeUp, later]) {
    assertEquals(run.status, 200);
    assertEquals(mixup(run), undefined);
    assertEquals(run.succeeded.selfMixupScore, undefined);
    assert(!run.classifierUser.includes("herOwnWords"));
  }
});

Deno.test("不觸發：這一列是別位角色的（換過角色）、開關沒生效的每一種、一般模式沒有分數", async () => {
  const caughtGuarded = verdict({
    connection: "caught",
    partnerMood: "guarded",
  });
  // 對照：同一份請求、沒有別位角色的列 → 觸發；分數與心情照原本的算法（她在防備不加分）。
  const triggered = await runChat({
    turns: ROUND_6,
    classifier: caughtGuarded,
  });
  assertEquals(mixup(triggered), "previous");
  assertEquals(delta(triggered), [0, 0]);
  assertEquals(triggered.update.p_partner_mood, "guarded");
  const mismatch = await runChat({
    turns: ROUND_6,
    classifier: caughtGuarded,
    extra: {
      thread: {
        profile_id: "practice_girl_077",
        temperature_score: 50,
        familiarity_score: 20,
      },
    },
  });
  assertEquals(mismatch.status, 200);
  assertEquals(mixup(mismatch), undefined);
  assert(!mismatch.classifierUser.includes("herOwnWords"));
  assertEquals(delta(mismatch), [0, 0]);
  assertEquals(mismatch.update.p_partner_mood, "guarded");
  // 送出去的那一則賴了也一樣（那一輪本來就不做送出前檢查）。
  const mismatchThisTurn = await runChat({
    turns: ROUND_5,
    replies: [DISOWN],
    classifier: verdict({ connection: "missed" }),
    extra: { thread: { profile_id: "practice_girl_077" } },
  });
  assertEquals(mixup(mismatchThisTurn), undefined);
  assertEquals(delta(mismatchThisTurn), [-2, -1]);

  for (
    const off of [
      { flag: "unset" },
      { flag: "off" },
      { flag: "TRUE" },
      { flag: "test" },
      { flag: "true", agency: "shadow" },
      { flag: "true", agency: "off" },
    ]
  ) {
    const label = JSON.stringify(off);
    const run = await runChat({
      turns: ROUND_6,
      classifier: caughtGuarded,
      ...off,
    });
    // 同樣的設定、沒有人搞混的對話：分數與心情一樣（那兩道照套）。
    const plain = await runChat({
      turns: PLAIN,
      classifier: caughtGuarded,
      ...off,
    });
    assertEquals(run.status, 200, label);
    assertEquals(mixup(run), undefined, label);
    assert(!run.classifierUser.includes("herOwnWords"), label);
    assertEquals(delta(run), [0, 0], label);
    assertEquals(delta(run), delta(plain), label);
    assertEquals(run.succeeded.scorePremiseGateApplied, "partner_reaction");
    assertEquals(run.update.p_partner_mood, "guarded", label);
  }
  // `test` 加測試帳號＝生效。
  const testAccount = await runChat({
    turns: ROUND_6,
    classifier: caughtGuarded,
    flag: "test",
    user: { id: "test-user", email: [...TEST_EMAILS][0] },
  });
  assertEquals(mixup(testAccount), "previous");
  assertStringIncludes(testAccount.classifierUser, "herOwnWords");
  assertEquals(delta(testAccount), [0, 0]);
  // 一般模式沒有分數，也沒有這幾個 key。
  const standard = await runChat({ turns: ROUND_6, practiceMode: "standard" });
  assertEquals(standard.status, 200);
  assertEquals(mixup(standard), undefined);
  assertEquals(standard.body.temperature, undefined);
});

Deno.test("觸發不動分數與心情：同一句話、同一個判定，有沒有人搞混都同分、同心情、同原因；RPC 名稱順序與落帳參數相同、不多叫模型", async () => {
  for (const practiceMode of ["beginner", "game"]) {
    for (
      const classifier of [
        verdict({ connection: "missed", partnerMood: "guarded" }),
        verdict({ connection: "defensive", partnerMood: "guarded" }),
        verdict({ connection: "caught", partnerMood: "guarded" }),
        verdict({ connection: "caught", overallWarmth: "cold" }),
        verdict({ connection: "caught", impact: "strong" }),
        verdict({ boundary: "overstep" }),
      ]
    ) {
      const label = `${practiceMode}/${JSON.stringify(classifier)}`;
      const plain = await runChat({ turns: PLAIN, classifier, practiceMode });
      const hit = await runChat({ turns: ROUND_6, classifier, practiceMode });
      assertEquals(mixup(hit), "previous", label);
      assertEquals(mixup(plain), undefined, label);
      assertEquals(delta(hit), delta(plain), label);
      assertEquals(
        hit.update.p_partner_mood,
        plain.update.p_partner_mood,
        label,
      );
      assertEquals(
        hit.update.p_partner_inner_thought,
        plain.update.p_partner_inner_thought,
        label,
      );
      assertEquals(hit.temperature.reason, plain.temperature.reason, label);
      assertEquals(
        hit.succeeded.scorePremiseGateApplied,
        plain.succeeded.scorePremiseGateApplied,
        label,
      );
      assertEquals(hit.rpcNames, plain.rpcNames, label);
      assertEquals(hit.commits.length, 1, label);
      assertEquals(hit.commits[0].params, plain.commits[0].params, label);
      assertEquals(hit.deepSeekCalls.length, 2, label);
      assertEquals(Object.keys(hit.body), Object.keys(plain.body), label);
    }
  }
  // 沒接住的那一句照扣，她在防備照寫進存檔。
  const missed = await runChat({
    turns: ROUND_6,
    classifier: verdict({ connection: "missed", partnerMood: "guarded" }),
  });
  assertEquals(delta(missed), [-2, -1]);
  assertEquals(missed.update.p_partner_mood, "guarded");
  assert(missed.temperature.reason !== "這句不用比分數，先不加不減。");
});
