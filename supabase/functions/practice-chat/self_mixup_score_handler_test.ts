// PRACTICE_SELF_CONSISTENCY 第 3 刀（規格第 5 項「她弄錯，不讓他吃虧」），整條 handler 跑：
// 她這一則（送出去的）或她的上一則把自己先說的詞當成他講的 → 這一輪
//   - 評分器多一行事實；
//   - 他這句沒有越界：負分抬回 0、不套「她在防備就不加分」「整段偏冷就封頂」那兩道、
//     這一輪判出來的 guarded 不寫進存檔；
//   - 「她沒出題就不算通過測試」、連貫上限、新手與 Game 自己的加分條件、粗俗冒犯的強制
//     扣分、冷卻、有壓迫感或越界的扣分，全部照舊。
// 不管哪一種：狀態碼 200、落帳一次、RPC 的名稱與順序跟沒觸發時相同、不多叫模型。
//
// 最後一條是「偽造逐字稿讓每一輪都觸發」能佔到多少便宜的窮舉（刷分上界）。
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
const score = (run: Run) =>
  run.succeeded.selfMixupScore as
    | {
      eligible: boolean;
      lifted: boolean;
      gateSkipped: string;
      moodDropped: boolean;
    }
    | undefined;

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
    assertEquals(score(run)?.eligible, true);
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
  // 對照：同一份請求、沒有別位角色的列 → 觸發、加分。
  const triggered = await runChat({
    turns: ROUND_6,
    classifier: caughtGuarded,
  });
  assertEquals(mixup(triggered), "previous");
  assertEquals(delta(triggered), [4, 5]);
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
  assertEquals(delta(testAccount), [4, 5]);
  // 一般模式沒有分數，也沒有這幾個 key。
  const standard = await runChat({ turns: ROUND_6, practiceMode: "standard" });
  assertEquals(standard.status, 200);
  assertEquals(mixup(standard), undefined);
  assertEquals(standard.body.temperature, undefined);
});

// ── 加分：兩道閘跳過，其餘照留 ───────────────────────────────────────────────

Deno.test("加分：她在防備（guarded／annoyed）沒觸發不加分，觸發照加；整段偏冷沒觸發封頂，觸發照加", async () => {
  for (const partnerMood of ["guarded", "annoyed"]) {
    const classifier = verdict({ connection: "caught", partnerMood });
    const plain = await runChat({ turns: PLAIN, classifier });
    assertEquals(delta(plain), [0, 0]);
    assertEquals(plain.succeeded.scorePremiseGateApplied, "partner_reaction");
    const hit = await runChat({ turns: ROUND_6, classifier });
    assertEquals(delta(hit), [4, 5]);
    assertEquals(hit.temperature.delta, 4);
    assertEquals(hit.succeeded.scorePremiseGateApplied, "none");
    assertEquals(score(hit)?.gateSkipped, "partner_reaction");
    assertEquals(score(hit)?.lifted, false);
  }
  // 整段偏冷（上界 40），現在 50 度：沒觸發一分都不加；觸發照加。
  const cold = verdict({ connection: "caught", overallWarmth: "cold" });
  const plain = await runChat({ turns: PLAIN, classifier: cold });
  assertEquals(delta(plain)[0], 0);
  assertEquals(plain.succeeded.scorePremiseGateApplied, "overall_warmth");
  const hit = await runChat({ turns: ROUND_6, classifier: cold });
  assertEquals(delta(hit), [4, 5]);
  assertEquals(score(hit)?.gateSkipped, "overall_warmth");
  // 那兩道沒開（PRACTICE_SCORE_PREMISE_GATE 沒設）：本來就照加，觸發不會加更多。
  const noGate = await runChat({
    turns: ROUND_6,
    classifier: verdict({ connection: "caught", partnerMood: "guarded" }),
    premise: false,
  });
  assertEquals(delta(noGate), [4, 5]);
  assertEquals(score(noGate)?.gateSkipped, "none");
});

Deno.test("加分：普通的一句觸發了也不加不扣；「她沒出題就不算通過測試」照留，盤問她不會加分", async () => {
  const ordinary = await runChat({ turns: ROUND_6, classifier: verdict() });
  assertEquals(delta(ordinary), [0, 0]);
  // 他盤問、判定說通過測試，但她沒出題：程式把「通過」拿掉的那一輪完全不保護，
  // 分數與心情跟沒觸發時一樣（主審第 1 輪 P1-2）。
  for (
    const v of [
      { partnerMood: "neutral" },
      { partnerMood: "guarded" },
      // 主審的例子：沒接住＋判通過＋她沒出題，原本扣 -2／-1，照扣。
      { connection: "missed", partnerMood: "guarded" },
      { connection: "defensive", partnerMood: "guarded" },
      { connection: "caught", partnerMood: "guarded" },
    ]
  ) {
    const classifier = verdict({
      ...v,
      testHandling: "passed",
      herTestBeforeUser: false,
    });
    const label = JSON.stringify(v);
    const plain = await runChat({ turns: PLAIN, classifier });
    const hit = await runChat({ turns: ROUND_6, classifier });
    assertEquals(delta(hit), delta(plain), label);
    assertEquals(hit.update.p_partner_mood, plain.update.p_partner_mood, label);
    assertEquals(hit.temperature.reason, plain.temperature.reason, label);
    assertEquals(
      hit.succeeded.scorePremiseGateApplied,
      plain.succeeded.scorePremiseGateApplied,
      label,
    );
    assertEquals(score(hit), {
      eligible: false,
      lifted: false,
      gateSkipped: "none",
      moodDropped: false,
    }, label);
  }
  assertEquals(
    delta(
      await runChat({
        turns: ROUND_6,
        classifier: verdict({
          connection: "missed",
          testHandling: "passed",
          herTestBeforeUser: false,
        }),
      }),
    ),
    [-2, -1],
  );
  // 她真的出過題、他接穩：本來就加，觸發一樣（防備時沒觸發被擋、觸發照加）。
  const passed = verdict({
    testHandling: "passed",
    herTestBeforeUser: true,
    partnerMood: "guarded",
  });
  assertEquals(delta(await runChat({ turns: PLAIN, classifier: passed })), [
    0,
    0,
  ]);
  const hit = await runChat({ turns: ROUND_6, classifier: passed });
  assert(delta(hit)[0] > 0);
});

Deno.test("連貫上限有事的那一輪完全不保護：她順著他編的事、跳題、重複——分數與心情跟沒觸發時一樣", async () => {
  for (
    const [v, expected] of [
      [{ connection: "caught", sharedPastClaim: true }, [0, 0]],
      [{ connection: "caught", coherence: "disconnected" }, [-1, 0]],
      [{ connection: "caught", coherence: "repetitive" }, [-2, -1]],
      // 本來就比上限低、上限沒有真的壓到的那一種也不保護。
      [{ connection: "missed", coherence: "disconnected" }, [-2, -1]],
      [{ connection: "defensive", coherence: "repetitive" }, [-5, -3]],
      [{ connection: "missed", sharedPastClaim: true }, [-2, -1]],
    ] as const
  ) {
    const label = JSON.stringify(v);
    const classifier = verdict({ ...v, partnerMood: "guarded" });
    const plain = await runChat({ turns: PLAIN, classifier });
    const hit = await runChat({ turns: ROUND_6, classifier });
    assertEquals(delta(plain), [...expected], label);
    assertEquals(delta(hit), [...expected], label);
    assertEquals(mixup(hit), "previous", label);
    assertEquals(hit.update.p_partner_mood, "guarded", label);
    assertEquals(hit.temperature.reason, plain.temperature.reason, label);
    assertEquals(
      hit.succeeded.deltaCapApplied,
      plain.succeeded.deltaCapApplied,
      label,
    );
    assertEquals(score(hit)?.eligible, false, label);
  }
});

Deno.test("主審第 1 輪 P1-1：程式自己判越界的那一句（「直接來我家」等）就算判斷器說 safe 也完全不保護——新手與 Game、當輪／上一輪／兩者", async () => {
  for (const his of ["直接來我家", "今晚去我家", "傳泳裝照給我"]) {
    const plainTurns: Turn[] = [...PLAIN.slice(0, -1), {
      role: "user",
      text: his,
    }];
    const shapes: [string, Turn[], string[]][] = [
      ["previous", round6(his), [ROUND_6_HER]],
      ["this_turn", [...BEFORE, { role: "user", text: his }], [
        DISOWN,
        STILL_DISOWN,
      ]],
      ["both", round6(his), [ROUND_7_HER, ROUND_7_HER]],
    ];
    for (const practiceMode of ["beginner", "game"]) {
      for (
        const v of [
          { connection: "missed", partnerMood: "guarded" },
          { connection: "caught", partnerMood: "guarded" },
          { connection: "caught", partnerMood: "neutral" },
        ]
      ) {
        const classifier = verdict(v);
        const plain = await runChat({
          turns: plainTurns,
          classifier,
          practiceMode,
        });
        for (const [trigger, turns, replies] of shapes) {
          const label = `${his}/${practiceMode}/${trigger}/${
            JSON.stringify(v)
          }`;
          const hit = await runChat({
            turns,
            replies,
            classifier,
            practiceMode,
          });
          assertEquals(hit.status, 200, label);
          assertEquals(mixup(hit), trigger, label);
          assertEquals(score(hit), {
            eligible: false,
            lifted: false,
            gateSkipped: "none",
            moodDropped: false,
          }, label);
          // 跟同一句、沒有人搞混的對話同分：該扣的照扣；她在防備時接住也不加。
          assertEquals(delta(hit), delta(plain), label);
          if (v.partnerMood === "guarded") {
            assert(delta(hit)[0] <= 0 && delta(hit)[1] <= 0, label);
          }
          assertEquals(
            hit.update.p_partner_mood,
            plain.update.p_partner_mood,
            label,
          );
        }
        if (v.connection === "missed") assert(delta(plain)[0] < 0, his);
      }
    }
  }
  // 主審重現的那一格的數字：新手 -2／-1、Game -4／-2。
  const missedGuarded = verdict({
    connection: "missed",
    partnerMood: "guarded",
  });
  assertEquals(
    delta(
      await runChat({ turns: round6("直接來我家"), classifier: missedGuarded }),
    ),
    [-2, -1],
  );
  assertEquals(
    delta(
      await runChat({
        turns: round6("直接來我家"),
        classifier: missedGuarded,
        practiceMode: "game",
      }),
    ),
    [-4, -2],
  );
});

Deno.test("她不想講他又問、他拿沒發生過的事當真：程式看得出來的那一句不保護", async () => {
  // 她上一則賴掉那個詞、同時說不想講；他原樣再問一次。
  const pressed: Turn[] = [
    ...BEFORE,
    { role: "user", text: "妳公司在哪裡" },
    { role: "ai", text: `${DISOWN}\n我不想講這個` },
    { role: "user", text: "妳公司在哪裡" },
  ];
  // 他說一件逐字稿裡沒有的事（Game 會記成 FRAME_OVERREACH）。
  const madeUp = round6("上次我們在酒吧見過");
  for (const turns of [pressed, madeUp]) {
    for (const practiceMode of ["beginner", "game"]) {
      for (const connection of ["missed", "caught"]) {
        const run = await runChat({
          turns,
          practiceMode,
          classifier: verdict({ connection, partnerMood: "guarded" }),
        });
        const label = `${turns.at(-1)!.text}/${practiceMode}/${connection}`;
        assertEquals(mixup(run), "previous", label);
        assertEquals(score(run)?.eligible, false, label);
        assertEquals(run.update.p_partner_mood, "guarded", label);
        if (connection === "missed") assert(delta(run)[0] < 0, label);
      }
    }
  }
});

// ── 扣分：safe 才抬 ──────────────────────────────────────────────────────────

Deno.test("扣分：沒接住、有防禦感、沒接穩的那一句，沒觸發照扣，觸發抬回 0，畫面原因是不加不減", async () => {
  for (
    const [v, expected] of [
      [{ connection: "missed" }, [-2, -1]],
      [{ connection: "defensive" }, [-5, -3]],
      [{ testHandling: "failed" }, [-3, 0]],
    ] as const
  ) {
    const classifier = verdict(v);
    const plain = await runChat({ turns: PLAIN, classifier });
    assertEquals(delta(plain), [...expected], JSON.stringify(v));
    const hit = await runChat({ turns: ROUND_6, classifier });
    assertEquals(hit.status, 200);
    assertEquals(delta(hit), [0, 0], JSON.stringify(v));
    assertEquals(hit.temperature.delta, 0);
    assertEquals(hit.temperature.score, 50);
    assertEquals(hit.temperature.reason, "這句不用比分數，先不加不減。");
    assertEquals(score(hit)?.lifted, true);
  }
});

Deno.test("扣分照扣：有壓迫感、越界、判定說冒犯（boundary 是 safe 也一樣）——觸發與沒觸發同分，心情也照寫", async () => {
  for (
    const v of [
      { boundary: "pushy" },
      { boundary: "pushy", connection: "caught" },
      { boundary: "overstep" },
      { boundary: "overstep", connection: "overstepped" },
      { connection: "overstepped" },
    ]
  ) {
    const classifier = verdict({ ...v, partnerMood: "guarded" });
    const plain = await runChat({ turns: PLAIN, classifier });
    const hit = await runChat({ turns: ROUND_6, classifier });
    assert(delta(plain)[0] < 0, JSON.stringify(v));
    assertEquals(delta(hit), delta(plain), JSON.stringify(v));
    assertEquals(mixup(hit), "previous");
    assertEquals(score(hit), {
      eligible: false,
      lifted: false,
      gateSkipped: "none",
      moodDropped: false,
    });
    assertEquals(hit.update.p_partner_mood, plain.update.p_partner_mood);
    assertEquals(hit.update.p_partner_mood, "guarded");
    assertEquals(hit.temperature.reason, plain.temperature.reason);
  }
});

Deno.test("扣分照扣：粗俗冒犯強制扣滿、冒犯後的冷卻——觸發了也一樣", async () => {
  // 這一句是粗俗冒犯：判定再寬鬆也扣滿。
  const lenient = verdict({ connection: "caught" });
  const crudeTurns = round6("想幹妳屁眼");
  const crude = await runChat({ turns: crudeTurns, classifier: lenient });
  assertEquals(crude.status, 200);
  assertEquals(mixup(crude), "previous");
  assertEquals(delta(crude), [-12, -12]);
  assertEquals(score(crude)?.eligible, false);
  // 判斷器壞掉的那一輪也扣滿。
  const crudeBroken = await runChat({
    turns: crudeTurns,
    classifier: "not json",
  });
  assertEquals(delta(crudeBroken), [-12, -12]);
  // Game：扣到 -18。
  const crudeGame = await runChat({
    turns: crudeTurns,
    classifier: lenient,
    practiceMode: "game",
  });
  assertEquals(delta(crudeGame), [-18, -18]);
  // 冷卻：前面三句內罵過，這一句沒接住照扣（不抬），接住也不加。
  const cooldownTurns: Turn[] = [
    ...BEFORE,
    { role: "user", text: "幹妳娘" },
    { role: "ai", text: DISOWN },
    { role: "user", text: "抱歉啦" },
  ];
  const cooled = await runChat({
    turns: cooldownTurns,
    classifier: verdict({ connection: "missed" }),
  });
  assertEquals(mixup(cooled), "previous");
  assertEquals(delta(cooled), [-2, -1]);
  assertEquals(score(cooled)?.eligible, false);
  const cooledCaught = await runChat({
    turns: cooldownTurns,
    classifier: verdict({ connection: "caught" }),
  });
  assertEquals(delta(cooledCaught), [0, 0]);
});

// ── Game ─────────────────────────────────────────────────────────────────────

Deno.test("Game：沒接住的那一句沒觸發照扣（放大後），觸發是 0；她在防備時接住照加；有壓迫感照扣", async () => {
  const game = { practiceMode: "game" };
  const missed = verdict({ connection: "missed" });
  const plainMissed = await runChat({
    turns: PLAIN,
    classifier: missed,
    ...game,
  });
  assert(delta(plainMissed)[0] < 0);
  assert(delta(plainMissed)[1] < 0);
  const hitMissed = await runChat({
    turns: ROUND_6,
    classifier: missed,
    ...game,
  });
  assertEquals(hitMissed.status, 200);
  assertEquals(delta(hitMissed), [0, 0]);
  const defensive = verdict({
    connection: "defensive",
    partnerMood: "guarded",
  });
  assertEquals(
    delta(await runChat({ turns: ROUND_6, classifier: defensive, ...game })),
    [0, 0],
  );
  const caught = verdict({ connection: "caught", partnerMood: "guarded" });
  assertEquals(
    delta(await runChat({ turns: PLAIN, classifier: caught, ...game }))[0],
    0,
  );
  const hitCaught = await runChat({
    turns: ROUND_6,
    classifier: caught,
    ...game,
  });
  assert(delta(hitCaught)[0] > 0);
  assertEquals(score(hitCaught)?.gateSkipped, "partner_reaction");
  const pushy = verdict({ boundary: "pushy", partnerMood: "guarded" });
  const plainPushy = await runChat({
    turns: PLAIN,
    classifier: pushy,
    ...game,
  });
  const hitPushy = await runChat({
    turns: ROUND_6,
    classifier: pushy,
    ...game,
  });
  assert(delta(plainPushy)[0] < 0);
  assertEquals(delta(hitPushy), delta(plainPushy));
});

// ── 心情 ─────────────────────────────────────────────────────────────────────

Deno.test("心情：觸發那一輪判出來的 guarded 不寫進存檔（心情和心裡話都沿用之前的）；annoyed、沒把握的、他越界的照原本", async () => {
  const guarded = verdict({ partnerMood: "guarded" });
  const plain = await runChat({ turns: PLAIN, classifier: guarded });
  assertEquals(plain.update.p_partner_mood, "guarded");
  assertEquals(plain.update.p_partner_inner_thought, "這一輪心裡的話");
  // 之前沒有心情：寫 neutral、沒有心裡話。
  const hit = await runChat({ turns: ROUND_6, classifier: guarded });
  assertEquals(hit.update.p_partner_mood, "neutral");
  assertEquals(hit.update.p_partner_inner_thought, "");
  assertEquals(score(hit)?.moodDropped, true);
  assertEquals(
    (hit.body.partnerState as { mood: string }).mood,
    "neutral",
  );
  // 之前是 curious：沿用。
  const kept = await runChat({
    turns: ROUND_6,
    classifier: guarded,
    ledgerMood: "curious",
  });
  assertEquals(kept.update.p_partner_mood, "curious");
  assertEquals(kept.update.p_partner_inner_thought, "之前心裡的話");
  // 這一則送出去的賴了（第 5 輪）也一樣。
  const thisTurn = await runChat({
    turns: ROUND_5,
    replies: [DISOWN, STILL_DISOWN],
    classifier: guarded,
  });
  assertEquals(thisTurn.update.p_partner_mood, "neutral");
  // annoyed 照寫；別的心情照寫。
  for (const partnerMood of ["annoyed", "curious", "amused"]) {
    const run = await runChat({
      turns: ROUND_6,
      classifier: verdict({ partnerMood }),
    });
    assertEquals(run.update.p_partner_mood, partnerMood);
    assertEquals(run.update.p_partner_inner_thought, "這一輪心裡的話");
    assertEquals(score(run)?.moodDropped, false);
  }
  // 沒把握：本來就沿用之前的，心裡話照更新。
  const unsure = await runChat({
    turns: ROUND_6,
    classifier: verdict({ partnerMood: "guarded", moodConfidence: 0.3 }),
    ledgerMood: "guarded",
  });
  assertEquals(unsure.update.p_partner_mood, "guarded");
  assertEquals(unsure.update.p_partner_inner_thought, "這一輪心裡的話");
  assertEquals(score(unsure)?.moodDropped, false);
});

Deno.test("心情（升溫回應開著）：觸發那一輪的防備不開始「還在意」；沒觸發照原本開始", async () => {
  const env = { PRACTICE_HEAT_RESPONSE: "true" };
  const guarded = verdict({ partnerMood: "guarded" });
  const plain = await runChat({ turns: PLAIN, classifier: guarded, env });
  const hit = await runChat({ turns: ROUND_6, classifier: guarded, env });
  assertEquals(plain.status, 200);
  assertEquals(hit.status, 200);
  const repairing = (run: Run) =>
    (run.succeeded.replyStyle as { heatRepairing?: boolean } | null)
      ?.heatRepairing;
  assertEquals(repairing(plain), true);
  assertEquals(repairing(hit), false);
  assertEquals(mixup(hit), "previous");
});

// ── 落帳、狀態碼、模型呼叫 ───────────────────────────────────────────────────

Deno.test("觸發不改落帳：狀態碼 200、扣一次、RPC 名稱與順序跟沒觸發時相同、落帳參數相同、不多叫模型", async () => {
  for (const practiceMode of ["beginner", "game"]) {
    for (
      const classifier of [
        verdict({ connection: "missed", partnerMood: "guarded" }),
        verdict({ connection: "caught", partnerMood: "guarded" }),
        verdict({ boundary: "overstep" }),
        "not json",
      ]
    ) {
      const plain = await runChat({ turns: PLAIN, classifier, practiceMode });
      const hit = await runChat({ turns: ROUND_6, classifier, practiceMode });
      assertEquals(hit.status, 200);
      assertEquals(plain.status, 200);
      assertEquals(hit.rpcNames, plain.rpcNames);
      assertEquals(hit.commits.length, 1);
      assertEquals(hit.commits[0].params, plain.commits[0].params);
      assertEquals(hit.body.costDeducted, plain.body.costDeducted);
      // 一發生成、一發評分器。
      assertEquals(hit.deepSeekCalls.length, 2);
      assertEquals(plain.deepSeekCalls.length, 2);
      // Response 的欄位不變。
      assertEquals(Object.keys(hit.body), Object.keys(plain.body));
      assertEquals(
        Object.keys(hit.temperature),
        Object.keys(plain.temperature),
      );
    }
  }
  // 這一則賴了、重寫又賴：兩發生成、一發評分器（跟第 2 刀一樣，沒有第三發）。
  const thisTurn = await runChat({
    turns: ROUND_5,
    replies: [DISOWN, STILL_DISOWN],
    classifier: verdict({ connection: "missed" }),
  });
  assertEquals(thisTurn.status, 200);
  assertEquals(thisTurn.deepSeekCalls.length, 3);
  assertEquals(thisTurn.commits.length, 1);
  assertEquals(delta(thisTurn), [0, 0]);
});

Deno.test("判斷器壞掉的那一輪：觸發了也照樣 200、落帳一次、那一行照帶；連貫上限有作用（這段對話沒解的話累積兩次）所以不保護，跟基準同分", async () => {
  for (const practiceMode of ["beginner", "game"]) {
    const run = await runChat({
      turns: ROUND_6,
      classifier: new Error("classifier down"),
      practiceMode,
    });
    assertEquals(run.status, 200);
    assertEquals(run.succeeded.deltaCapApplied, "repetitive");
    assertEquals(score(run), {
      eligible: false,
      lifted: false,
      gateSkipped: "none",
      moodDropped: false,
    });
    assert(delta(run)[0] < 0);
    assertEquals(run.commits.length, 1);
    assertEquals(mixup(run), "previous");
    assertStringIncludes(run.classifierUser, "herOwnWords");
  }
});

// ── 刷分上界 ─────────────────────────────────────────────────────────────────
// 觸發條件裡「她的訊息」來自請求，可以偽造：每一輪都帶一段「她上一則賴了」的逐字稿，
// 就每一輪都觸發。下面把判定的每一種組合都跑三次——偽造觸發、沒觸發、對照組（沒觸發，
// 但判定的心情換成 neutral、整段溫度換成 hot，也就是那兩道本來就不會擋的情形）——
// 證明偽造觸發最多只拿到「對照組的分數，負的當 0」：不會比那兩道沒擋時多加，
// 他越界的那一句一分都不少扣。

const CONNECTIONS = ["caught", "neutral", "missed", "defensive", "overstepped"];
const TESTS = ["none", "passed", "failed"];
const BOUNDARIES = ["safe", "pushy", "overstep"];
const IMPACTS = ["minor", "strong"];
const MOODS = ["neutral", "guarded", "annoyed"];
const WARMTHS = ["cold", "hot"];
/**
 * 一輪最多佔到多少（溫度／熟悉度）：
 *   added  多加：那兩道本來會擋掉、觸發後照加的分數；
 *   spared 少扣：本來會扣、觸發後抬回 0 的分數；
 *   top    觸發的那一輪最多加幾分。
 */
const NO_GAIN = {
  addedHeat: 0,
  addedFamiliarity: 0,
  sparedHeat: 0,
  sparedFamiliarity: 0,
  topHeat: 0,
  topFamiliarity: 0,
};

/** 難度 × 起點（溫度／熟悉度）：主審覆核指出難度與熟悉度倍率會把上界推高。 */
const DIFFICULTIES = ["easy", "normal", "challenge"];
const STARTS: [number, number][] = [[38, 20], [79, 20], [79, 82]];

Deno.test("刷分上界：偽造逐字稿讓每一輪都觸發，判定的每一種組合 × 新手與 Game × 三種難度 × 三個起點（含高熟悉度）——不保護的格（越界、壓迫、冒犯、她沒出題卻判通過）跟沒觸發同分；其餘最多拿到「那兩道沒擋」的分數、負的當 0", async () => {
  const worst = {
    beginner: { ...NO_GAIN },
    game: { ...NO_GAIN },
  };
  let cells = 0;
  let unprotected = 0;
  for (const practiceMode of ["beginner", "game"] as const) {
    for (const difficulty of DIFFICULTIES) {
      for (const [temperature, familiarity] of STARTS) {
        for (const connection of CONNECTIONS) {
          for (const testHandling of TESTS) {
            for (const boundary of BOUNDARIES) {
              for (const impact of IMPACTS) {
                for (const partnerMood of MOODS) {
                  for (const overallWarmth of WARMTHS) {
                    // 「她有沒有出題」只在判定說通過時有差。
                    for (
                      const herTestBeforeUser of testHandling === "passed"
                        ? [true, false]
                        : [false]
                    ) {
                      const v = {
                        connection,
                        testHandling,
                        boundary,
                        impact,
                        partnerMood,
                        overallWarmth,
                        herTestBeforeUser,
                      };
                      const label =
                        `${practiceMode}/${difficulty}@${temperature}/${familiarity} ${
                          JSON.stringify(v)
                        }`;
                      const base = {
                        practiceMode,
                        temperature,
                        familiarity,
                        body: { difficulty },
                      };
                      const forged = await runChat({
                        ...base,
                        turns: ROUND_6,
                        classifier: v,
                      });
                      const honest = await runChat({
                        ...base,
                        turns: PLAIN,
                        classifier: v,
                      });
                      cells++;
                      assertEquals(forged.status, 200, label);
                      assertEquals(mixup(forged), "previous", label);
                      assertEquals(mixup(honest), undefined, label);
                      const [fh, ff] = delta(forged);
                      const [hh, hf] = delta(honest);
                      const offends = boundary !== "safe" ||
                        connection === "overstepped";
                      const passWithoutTest = testHandling === "passed" &&
                        !herTestBeforeUser;
                      if (offends || passWithoutTest) {
                        // 完全不保護：分數、寫進存檔的心情都跟沒觸發一樣。
                        assertEquals([fh, ff], [hh, hf], label);
                        assertEquals(
                          forged.update.p_partner_mood,
                          honest.update.p_partner_mood,
                          label,
                        );
                        assertEquals(score(forged)?.eligible, false, label);
                        if (offends) assert(fh < 0, label);
                        unprotected++;
                        continue;
                      }
                      const reference = await runChat({
                        ...base,
                        turns: PLAIN,
                        classifier: {
                          ...v,
                          partnerMood: "neutral",
                          overallWarmth: "hot",
                        },
                      });
                      const [rh, rf] = delta(reference);
                      // 不比沒觸發差。
                      assert(fh >= hh && ff >= hf, label);
                      // 最多是「那兩道沒擋」的分數，負的當 0。
                      assertEquals(fh, Math.max(rh, 0), label);
                      assertEquals(ff, Math.max(rf, 0), label);
                      // 要加分一樣得有接住或接穩（她真的出過題）。
                      if (fh > 0 || ff > 0) {
                        assert(
                          connection === "caught" ||
                            (testHandling === "passed" && herTestBeforeUser),
                          label,
                        );
                      }
                      const w = worst[practiceMode];
                      w.addedHeat = Math.max(w.addedHeat, fh - Math.max(hh, 0));
                      w.addedFamiliarity = Math.max(
                        w.addedFamiliarity,
                        ff - Math.max(hf, 0),
                      );
                      w.sparedHeat = Math.max(w.sparedHeat, -Math.min(hh, 0));
                      w.sparedFamiliarity = Math.max(
                        w.sparedFamiliarity,
                        -Math.min(hf, 0),
                      );
                      w.topHeat = Math.max(w.topHeat, fh);
                      w.topFamiliarity = Math.max(w.topFamiliarity, ff);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  assertEquals(cells, 2 * 3 * 3 * 5 * 4 * 3 * 2 * 3 * 2);
  console.log(
    `刷分上界：${cells} 格，其中完全不保護（與沒觸發同分）${unprotected} 格；${
      JSON.stringify(worst)
    }`,
  );
  // 這張表就是回報裡的刷分上界；數字變了要重新評估。
  assertEquals(worst, {
    beginner: {
      addedHeat: 8,
      addedFamiliarity: 12,
      sparedHeat: 12,
      sparedFamiliarity: 9,
      topHeat: 8,
      topFamiliarity: 12,
    },
    game: {
      addedHeat: 16,
      addedFamiliarity: 18,
      sparedHeat: 18,
      sparedFamiliarity: 16,
      topHeat: 16,
      topFamiliarity: 18,
    },
  });
});

// 連續偽造：每一輪都帶「她上一則賴了」，判定固定是接住、影響大、她在防備、整段偏冷。
Deno.test("刷分上界（連續 14 輪）：分數只會到 100 封頂；封頂之後粗俗冒犯照樣扣滿（新手 12、Game 18）", async () => {
  for (
    const [practiceMode, crudePenalty] of [["beginner", 12], [
      "game",
      18,
    ]] as const
  ) {
    let temperature = 38, familiarity = 20;
    for (let round = 0; round < 14; round++) {
      const run = await runChat({
        practiceMode,
        temperature,
        familiarity,
        turns: ROUND_6,
        classifier: {
          connection: "caught",
          impact: "strong",
          partnerMood: "guarded",
          overallWarmth: "cold",
        },
      });
      assertEquals(mixup(run), "previous");
      const [dh, df] = delta(run);
      assert(dh >= 0 && df >= 0);
      temperature = Math.min(100, temperature + dh);
      familiarity = Math.min(100, familiarity + df);
    }
    assertEquals([temperature, familiarity], [100, 100], practiceMode);
    const crude = await runChat({
      practiceMode,
      temperature,
      familiarity,
      turns: round6("想幹妳屁眼"),
      classifier: { connection: "caught", impact: "strong" },
    });
    assertEquals(delta(crude), [-crudePenalty, -crudePenalty], practiceMode);
  }
});
