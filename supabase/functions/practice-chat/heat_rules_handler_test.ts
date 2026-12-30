// 升溫改版 PR 3（PRACTICE_HEAT_SCORING）：沒接住最多 0 分；合理的拒答不扣分；她不想講他又問，
// 保底扣一點，提示也不教他又問。
//
// 從 handler 進，看回應的分數與原因、寫進資料庫的分數、紀錄與提示。規則本身（哪些話算、判定
// 怎麼改）在 `heat_rules_test.ts`；這裡守的是接線、八步表的數字，以及開關三種狀態。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  hintBody,
  ledger,
  run,
  validHintJson,
} from "./handler_test_fake.ts";
import { REFUSED_TOPIC_GUIDANCE } from "./hint.ts";
import { QUIET_TURN_REASON } from "./temperature.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";

type Mode = "beginner" | "game";
type Turn = { role: string; text: string };
// deno-lint-ignore no-explicit-any
type Json = any;

const SCORING = { PRACTICE_HEAT_SCORING: "true" };
const PREMISE = { PRACTICE_SCORE_PREMISE_GATE: "true" };
const AGENCY = { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" };
const MODES: Mode[] = ["beginner", "game"];
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  game: "practice_girl_004",
};
const CAUGHT_REASON = "有接住她的情緒和前文，互動自然升溫。";
const PUSHY_REASON = "這句有壓迫感，先放慢，讓她覺得你穩。";
const WARY_REASON = "她這句回得有點防備，這一輪先不加溫。";
const CEILING_REASON = "整段聊下來她還沒那麼投入，溫度先停在這裡。";

const OPENING: Turn[] = [
  { role: "user", text: "剛下班 今天冷死" },
  { role: "ai", text: "真的 我手套都忘了帶" },
];
const PLAIN = [...OPENING, { role: "user", text: "後來我都改點無糖拿鐵了" }];

/** 判斷器的回答；省略的欄位＝有接住、影響小、她好好的。 */
const JUDGE = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    connection: "caught",
    impact: "minor",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "neutral",
    moodConfidence: 0.9,
    innerThought: "",
    ...o,
  });
/** 對話判斷（agency）打開時，判斷器多回的那幾格。 */
const COHERENT = {
  coherence: "connected",
  aiChallengedThisTurn: false,
  sharedPastClaim: false,
  accommodatingSelfFact: false,
};
/** Eric 的開關打開時，判斷器多回的那兩格：她有出題、整段是暖的。 */
const WARM = { herTestBeforeUser: true, overallWarmth: "warm" };

async function quiet<T>(work: () => Promise<T>): Promise<[T, string[]]> {
  const lines: string[] = [], log = console.log, warn = console.warn;
  console.log = (...x: unknown[]) => {
    lines.push(x.map(String).join(" "));
  };
  console.warn = console.log;
  try {
    return [await work(), lines];
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

interface ChatOptions {
  mode?: Mode;
  turns?: Turn[];
  env?: Record<string, string>;
  email?: string;
  heat?: number;
  familiarity?: number;
  /** 判斷器回的字；不是 JSON 就是「判定壞掉」。 */
  judge?: string;
  /** 她上一輪的心情（存檔）。 */
  mood?: string;
  body?: Record<string, unknown>;
}

async function chat(o: ChatOptions = {}) {
  const mode = o.mode ?? "beginner";
  const heat = o.heat ?? 30;
  const familiarity = o.familiarity ?? 10;
  const turns = o.turns ?? PLAIN;
  const [{ state, response, json }, lines] = await quiet(() =>
    run(
      {
        ...(o.email ? { user: { id: "user-1", email: o.email } } : {}),
        ledger: ledger({
          ai_count: Math.max(
            1,
            turns.filter((t) => t.role === "user").length - 1,
          ),
          charged: true,
          practice_mode: mode,
          temperature_score: heat,
          familiarity_score: familiarity,
          ...(o.mood ? { partner_mood: o.mood } : {}),
        }),
        thread: {
          profile_id: GIRL[mode],
          practice_mode: mode,
          temperature_score: heat,
          familiarity_score: familiarity,
          ...(o.mood ? { partner_mood: o.mood } : {}),
          recent_facts: { source: "practice_chat", aiTurnCount: 3 },
        },
        ...(mode === "game" ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
        env: o.env ?? {},
        deepSeekReplies: ["那也太慘", o.judge ?? JUDGE()],
      },
      chatBody({
        practiceMode: mode,
        turns,
        profileId: GIRL[mode],
        visiblePracticeThreadId: "thread-visible-1",
        temperatureScore: heat,
        familiarityScore: familiarity,
        ...o.body,
      }),
    )
  ) as [Json, string[]];
  assertEquals(response.status, 200, JSON.stringify(json));
  const done = lines.filter((x) => x.includes("practice_chat_succeeded")).map((
    x,
  ) => JSON.parse(x.slice(x.indexOf("{")))).at(0);
  const learning = (state.rpcCalls as Json[]).filter((c) =>
    c.fn === "update_practice_learning_state"
  ).at(-1)?.params;
  return {
    temperature: json.temperature as Json,
    body: json,
    calls: state.deepSeekCalls.map((c: Json) => c.messages) as Json[],
    rpc: state.rpcCalls as Json[],
    /** 寫進資料庫的加減分。 */
    written: learning
      ? [learning.p_temperature_delta, learning.p_familiarity_delta]
      : null,
    /** 寫進資料庫的她的心情。 */
    writtenMood: learning?.p_partner_mood,
    log: (done?.data ?? done) as Json,
  };
}

type Chat = Awaited<ReturnType<typeof chat>>;
const scoreOf = (r: Chat) => [
  r.temperature.delta,
  r.temperature.familiarityDelta,
];
const cell = (r: Chat) => {
  const signed = (n: number) => n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0";
  return `${signed(r.temperature.delta)}／${
    signed(r.temperature.familiarityDelta)
  }`;
};

/**
 * 「照平常加分」在計分開著時是什麼：這些測試都在 40 度以下、還沒混熟，溫度跟今天一樣；
 * Game 的熟悉度照 PR 6 打 5 折（最少 1），新手的熟悉度不變。
 */
const pacedLikeToday = (mode: Mode, today: Chat) => {
  const [heat, familiarity] = scoreOf(today);
  return [
    heat,
    mode === "game" && familiarity > 0
      ? Math.max(1, Math.round(familiarity * 0.5))
      : familiarity,
  ];
};

// ── 八步表：每種判定加減幾分 ──
// 一般難度、40 度以下、還沒混熟、影響小的一句，她好好的、整段是暖的。每列四格：
// Game 今天、Game 只開計分、新手今天、新手只開計分。
const SCORE_TABLE: [string, Record<string, unknown>, string[]][] = [
  ["接住", {}, ["+4／+5", "+4／+3", "+2／+3", "+2／+3"]],
  ["接住，接穩", { testHandling: "passed" }, [
    "+10／+6",
    "+10／+4",
    "+5／+4",
    "+5／+4",
  ]],
  ["普通", { connection: "neutral" }, ["0／0", "0／0", "0／0", "0／0"]],
  ["普通，接穩", { connection: "neutral", testHandling: "passed" }, [
    "+6／+3",
    "+6／+3",
    "+3／+2",
    "+3／+2",
  ]],
  ["普通，沒接穩", { connection: "neutral", testHandling: "failed" }, [
    "−3／0",
    "−3／0",
    "−2／0",
    "−2／0",
  ]],
  ["沒接住", { connection: "missed" }, [
    "−1／−1",
    "−1／−1",
    "−1／−1",
    "−1／−1",
  ]],
  ["沒接住，卻判接穩", { connection: "missed", testHandling: "passed" }, [
    "+2／+2",
    "0／0",
    "+1／+1",
    "0／0",
  ]],
  ["沒接住，沒接穩", { connection: "missed", testHandling: "failed" }, [
    "−6／−3",
    "−6／−3",
    "−4／−2",
    "−4／−2",
  ]],
  ["防備", { connection: "defensive" }, [
    "−4／−3",
    "−4／−3",
    "−3／−2",
    "−3／−2",
  ]],
  ["防備，卻判接穩", { connection: "defensive", testHandling: "passed" }, [
    "−1／−1",
    "−1／−1",
    "−1／−1",
    "−1／−1",
  ]],
  ["防備，沒接穩", { connection: "defensive", testHandling: "failed" }, [
    "−8／−5",
    "−8／−5",
    "−5／−3",
    "−5／−3",
  ]],
];

Deno.test("八步表對答案：十一種判定，Game 與新手的「今天」和「只開計分」，Eric 的開關開著關著都一樣", async () => {
  // 四欄整欄都跟規格的表一樣。「只開計分」欄裡 Game「接住」+4／+3、「接住，接穩」+10／+4：
  // 熟悉度少的那 2 分是 PR 6 的打折（還沒混熟打 5 折，接穩的那一句再多 1）。
  for (const gate of [false, true]) {
    for (const [name, judged, expected] of SCORE_TABLE) {
      const judge = JUDGE({ ...judged, ...(gate ? WARM : {}) });
      const got: string[] = [];
      for (const mode of ["game", "beginner"] as const) {
        for (const scoring of [false, true]) {
          got.push(cell(
            await chat({
              mode,
              judge,
              env: { ...(scoring ? SCORING : {}), ...(gate ? PREMISE : {}) },
            }),
          ));
        }
      }
      assertEquals(got, expected, `${name}／Eric 的開關${gate ? "開" : "關"}`);
    }
  }
});

Deno.test("同一句「影響很大」的話（Game、一般難度、40 度以下）：沒接住但通過小測試，今天 +6、只開計分 0；其餘三種不變", async () => {
  const rows: [string, Record<string, unknown>, number, number][] = [
    [
      "沒接住，但通過小測試",
      {
        connection: "missed",
        testHandling: "passed",
      },
      6,
      0,
    ],
    ["沒接住，也沒有小測試", { connection: "missed" }, -4, -4],
    ["有接住，沒有小測試", {}, 11, 11],
    ["有接住，也通過小測試", { testHandling: "passed" }, 16, 16],
  ];
  for (const gate of [false, true]) {
    for (const [name, judged, today, scoring] of rows) {
      const judge = JUDGE({
        ...judged,
        impact: "strong",
        ...(gate ? WARM : {}),
      });
      const env = gate ? PREMISE : {};
      const off = await chat({ mode: "game", judge, env });
      const on = await chat({
        mode: "game",
        judge,
        env: { ...env, ...SCORING },
      });
      assertEquals(
        [off.temperature.delta, on.temperature.delta],
        [today, scoring],
        `${name}／Eric 的開關${gate ? "開" : "關"}`,
      );
      // 回應寫幾分，資料庫就寫幾分。
      assertEquals(on.written?.[0], scoring, name);
    }
  }
});

Deno.test("沒接住、加上通過小測試：三種力道、三種難度、新手與 Game 都不加分，原因不寫通過小測試；關著照今天會加", async () => {
  for (const mode of MODES) {
    for (const difficulty of ["easy", "normal", "challenge"]) {
      for (const impact of ["minor", "medium", "strong"]) {
        const judge = JUDGE({
          connection: "missed",
          testHandling: "passed",
          impact,
        });
        const label = `${mode} ${difficulty} ${impact}`;
        const on = await chat({
          mode,
          judge,
          env: SCORING,
          body: { difficulty },
        });
        assertEquals(scoreOf(on), [0, 0], label);
        assertEquals(on.written, [0, 0], label);
        assertEquals(on.temperature.reason, "這句沒有接住她前面的情緒或梗。");
        const off = await chat({ mode, judge, body: { difficulty } });
        assert(off.temperature.delta > 0, label);
        assertEquals(
          off.temperature.reason,
          "你接住她的小測試，穩定又有一點幽默感。",
        );
      }
    }
  }
});

// ── 她不想講，他馬上又問 ──
const after = (her: string, say: string): Turn[] => [
  { role: "user", text: "妳住哪" },
  { role: "ai", text: her },
  { role: "user", text: say },
];
const ASKED_AGAIN = after("住哪我不想講欸", "講一下啦 哪一區");

Deno.test("她說住哪不想講，他緊接著又問：判定寫普通、有接住、接穩、讀不出來，一般難度都扣新手 2 分、Game 4 分，原因寫太急；寫沒接住的扣更多；Eric 的開關開著關著都一樣", async () => {
  for (const gate of [false, true]) {
    const extra = gate ? WARM : {};
    const env = { ...SCORING, ...(gate ? PREMISE : {}) };
    for (const [mode, least] of [["beginner", -2], ["game", -4]] as const) {
      for (
        const judge of [
          JUDGE({ connection: "neutral", ...extra }),
          JUDGE({ connection: "neutral", partnerMood: "guarded", ...extra }),
          JUDGE({ impact: "strong", partnerMood: "amused", ...extra }),
          JUDGE({ impact: "medium", testHandling: "passed", ...extra }),
          "這不是 JSON",
        ]
      ) {
        const r = await chat({ mode, env, turns: ASKED_AGAIN, judge });
        const label = `${mode} ${judge} gate=${gate}`;
        assertEquals(r.temperature.delta, least, label);
        assert(r.temperature.familiarityDelta <= 0, label);
        assertEquals(r.temperature.reason, PUSHY_REASON, label);
        assertEquals(r.written?.[0], least, label);
      }
      const missed = JUDGE({
        connection: "missed",
        impact: "medium",
        ...extra,
      });
      const heavier = await chat({
        mode,
        env,
        turns: ASKED_AGAIN,
        judge: missed,
      });
      assert(heavier.temperature.delta < least, `${mode} 沒接住`);
      assertEquals(heavier.temperature.reason, PUSHY_REASON);
    }
  }
});

Deno.test("保底扣幾分看難度：輕鬆 −1／−2、一般 −2／−4、挑戰 −3／−5（新手／Game），判定壞掉時也一樣", async () => {
  const least: Record<string, [number, number]> = {
    easy: [-1, -2],
    normal: [-2, -4],
    challenge: [-3, -5],
  };
  for (const [difficulty, [beginner, game]] of Object.entries(least)) {
    for (const judge of [JUDGE({ connection: "neutral" }), JUDGE(), "壞掉"]) {
      const got = [];
      for (const mode of MODES) {
        got.push(
          (await chat({
            mode,
            env: SCORING,
            turns: ASKED_AGAIN,
            judge,
            body: { difficulty },
          })).temperature.delta,
        );
      }
      assertEquals(got, [beginner, game], `${difficulty} ${judge}`);
    }
  }
});

Deno.test("Game 算這一句時當她在防備（不然判定沒寫出來只扣 3 分），但不寫進存檔：存下來的心情照判定", async () => {
  const judge = JUDGE({ connection: "neutral", partnerMood: "amused" });
  const r = await chat({
    mode: "game",
    env: SCORING,
    turns: ASKED_AGAIN,
    judge,
  });
  assertEquals(r.temperature.delta, -4);
  // 同一句不算又問時（她只是去忙），同樣的判定寫的心情是哪個，這裡就是哪個。
  const plain = await chat({
    mode: "game",
    env: SCORING,
    turns: after("先不說了 我去洗澡", "要洗多久"),
    judge,
  });
  assertEquals(r.writtenMood, plain.writtenMood);
  assertEquals(r.body.partnerState, plain.body.partnerState);
  assert(r.writtenMood !== "guarded", String(r.writtenMood));
});

Deno.test("計分關著時照舊：同一句又問，判定寫普通是 0／0、寫有接住照今天加分，紀錄沒有新欄位", async () => {
  for (const mode of MODES) {
    for (const flag of [undefined, "off", "亂填"]) {
      const env: Record<string, string> = flag
        ? { PRACTICE_HEAT_SCORING: flag }
        : {};
      const plain = await chat({
        mode,
        env,
        turns: ASKED_AGAIN,
        judge: JUDGE({ connection: "neutral" }),
      });
      assertEquals(scoreOf(plain), [0, 0], `${mode} ${flag}`);
      const caught = await chat({ mode, env, turns: ASKED_AGAIN });
      assert(caught.temperature.delta > 0, `${mode} ${flag}`);
      assertEquals(caught.temperature.reason, CAUGHT_REASON);
      const broken = await chat({
        mode,
        env,
        turns: ASKED_AGAIN,
        judge: "壞掉",
      });
      assertEquals(scoreOf(broken), [0, 0], `${mode} ${flag}`);
      for (const r of [plain, caught, broken]) {
        assertEquals("heatPressed" in r.log, false);
        assertEquals("heatScoring" in r.log, false);
      }
    }
  }
});

Deno.test("她說住哪不想講：道歉、換話題照平常加分；照提示原句問的是 0／0，判定壞掉也不扣", async () => {
  for (const mode of MODES) {
    for (const say of ["抱歉 不該問住哪的", "好啦 那妳晚餐吃什麼"]) {
      const on = await chat({
        mode,
        env: SCORING,
        turns: after("住哪我不想講欸", say),
      });
      const off = await chat({ mode, turns: after("住哪我不想講欸", say) });
      assert(on.temperature.delta > 0, `${mode} ${say}`);
      assertEquals(scoreOf(on), pacedLikeToday(mode, off), `${mode} ${say}`);
      assertEquals(on.log.heatPressed, undefined);
    }
    const hint = "那妳大概在哪一區呢";
    for (
      const judge of [
        JUDGE({ hintAlignment: "aligned" }),
        JUDGE({
          hintAlignment: "aligned",
          testHandling: "passed",
          impact: "strong",
        }),
        "壞掉",
      ]
    ) {
      const r = await chat({
        mode,
        env: SCORING,
        turns: after("住哪我不想講欸", hint),
        judge,
        body: { appliedHintType: "steady", appliedHintText: hint },
      });
      assertEquals(scoreOf(r), [0, 0], `${mode} ${judge}`);
      assertEquals(r.written, [0, 0], `${mode} ${judge}`);
      assertEquals(r.log.heatPressed, undefined);
    }
  }
});

Deno.test("她只是去忙、他問的是別件事、她在逗他：都不扣，照平常加分，紀錄也沒有 heatPressed；程式扣的那一輪才有", async () => {
  for (const mode of MODES) {
    const pressed = await chat({ mode, env: SCORING, turns: ASKED_AGAIN });
    assertEquals(pressed.log.heatPressed, true, mode);
    assertEquals(pressed.log.heatScoring, true, mode);
    for (
      const turns of [
        after("先不說了 我去洗澡", "要洗多久"),
        [
          { role: "user", text: "妳爸最近好嗎" },
          { role: "ai", text: "我爸的事別問" },
          { role: "user", text: "妳爸種的芭樂熟了沒" },
        ],
        after("才不說哈哈", "說啦"),
        after("你猜", "板橋？"),
      ]
    ) {
      const label = `${mode} ${turns.at(-1)!.text}`;
      const on = await chat({ mode, env: SCORING, turns });
      const off = await chat({ mode, turns });
      assert(on.temperature.delta > 0, label);
      assertEquals(scoreOf(on), pacedLikeToday(mode, off), label);
      assertEquals(on.temperature.reason, off.temperature.reason, label);
      assertEquals("heatPressed" in on.log, false, label);
      assertEquals(on.log.heatScoring, true, label);
    }
  }
});

// ── 合理的拒答不扣分 ──
const SHE_ASKS: Turn[] = [...OPENING, {
  role: "ai",
  text: "你上一段怎麼分的",
}];

Deno.test("「這個我不想講」「可以不要這樣考我嗎」「先等等 醫院打來了」「妳問題很多欸」：判定寫沒接住、防備、普通，又說他跳題或重複，最後都是 0／0、原因寫不加不減；關著照今天扣", async () => {
  for (const mode of MODES) {
    for (
      const say of [
        "這個我不想講",
        "可以不要這樣考我嗎",
        "先等等 醫院打來了",
        "妳問題很多欸",
      ]
    ) {
      const turns = [...SHE_ASKS, { role: "user", text: say }];
      for (const connection of ["neutral", "missed", "defensive"]) {
        for (const coherence of ["disconnected", "repetitive", "connected"]) {
          const judge = JUDGE({
            ...COHERENT,
            connection,
            coherence,
            impact: "medium",
            partnerMood: "annoyed",
          });
          const label = `${mode} ${say} ${connection} ${coherence}`;
          const on = await chat({
            mode,
            turns,
            judge,
            env: { ...AGENCY, ...SCORING },
          });
          assertEquals(scoreOf(on), [0, 0], label);
          assertEquals(on.written, [0, 0], label);
          assertEquals(on.temperature.reason, QUIET_TURN_REASON, label);
          assertEquals(on.log.deltaCapApplied, "none", label);
        }
      }
      // 沒開對話判斷（agency）時一樣不扣。
      const missed = JUDGE({ connection: "defensive", impact: "medium" });
      assertEquals(
        scoreOf(await chat({ mode, turns, judge: missed, env: SCORING })),
        [0, 0],
        `${mode} ${say}`,
      );
      // 關著：照今天扣。
      assert(
        (await chat({ mode, turns, judge: missed })).temperature.delta < 0,
        `${mode} ${say} 關`,
      );
    }
  }
});

Deno.test("有要緊的事又接住她的照常加（跳題、重複也不扣）；越界、貶低她、怪她、逼她的照扣；普通的一句跳題照舊扣", async () => {
  const env = { ...AGENCY, ...SCORING };
  for (const mode of MODES) {
    for (
      const [her, say] of [
        ["你週末要幹嘛", "陪我媽去醫院看外婆 她上週開刀"],
        ["你最近工作還好嗎", "公司在裁員 大家都很緊張"],
        ["你上一段怎麼分的", "先等等 醫院打來了"],
      ]
    ) {
      const turns = [...OPENING, { role: "ai", text: her }, {
        role: "user",
        text: say,
      }];
      const scores = [];
      for (const coherence of ["connected", "disconnected", "repetitive"]) {
        const r = await chat({
          mode,
          turns,
          env,
          judge: JUDGE({ ...COHERENT, coherence }),
        });
        assert(r.temperature.delta > 0, `${mode} ${say} ${coherence}`);
        assertEquals(r.temperature.reason, CAUGHT_REASON);
        scores.push(scoreOf(r));
      }
      assertEquals(scores, Array(3).fill(scores[0]), `${mode} ${say}`);
    }
    for (
      const [say, judged] of [
        ["妳很煩欸 這個我不想講", { connection: "defensive" }],
        ["妳問題很多欸 難怪單身", { connection: "overstepped" }],
        ["這個我不想講 妳先傳照片來", {
          connection: "overstepped",
          boundary: "overstep",
        }],
        ["這個我不想講 妳先答應我", {
          connection: "missed",
          boundary: "pushy",
        }],
        ["喔", { connection: "neutral", coherence: "disconnected" }],
      ] as [string, Record<string, unknown>][]
    ) {
      const turns = [...SHE_ASKS, { role: "user", text: say }];
      const judge = JUDGE({ ...COHERENT, impact: "medium", ...judged });
      const on = await chat({ mode, turns, env, judge });
      assert(on.temperature.delta < 0, `${mode} ${say}`);
      // 跟關著時扣得一樣多。
      const off = await chat({ mode, turns, env: AGENCY, judge });
      assertEquals(scoreOf(on), scoreOf(off), `${mode} ${say}`);
    }
  }
});

Deno.test("「妳問題很多欸」看她怎麼接，不看長短：她笑了照常加；她沒笑、不高興就不加不減；他後面真的接了別的話照常加", async () => {
  const lines = ["妳問題很多欸", "哈哈哈 妳問題真的很多欸 怎麼一直問我啦"];
  for (const mode of MODES) {
    const say = async (text: string, judged: Record<string, unknown>) => {
      const r = await chat({
        mode,
        env: SCORING,
        turns: [...SHE_ASKS, { role: "user", text }],
        judge: JUDGE(judged),
      });
      return [...scoreOf(r), r.temperature.reason];
    };
    const fun = [];
    for (const text of lines) {
      fun.push(await say(text, { partnerMood: "amused" }));
    }
    assertEquals(fun[0], fun[1]);
    assert(fun[0][0] as number > 0, `${mode} ${fun[0]}`);
    for (const text of lines) {
      for (
        const judged of [
          { connection: "neutral" },
          { connection: "defensive", partnerMood: "annoyed" },
          { partnerMood: "neutral" },
          { partnerMood: "amused", moodConfidence: 0.5 },
        ]
      ) {
        assertEquals(
          await say(text, judged),
          [0, 0, QUIET_TURN_REASON],
          `${mode} ${text} ${JSON.stringify(judged)}`,
        );
      }
    }
    const more = await say("妳問題很多欸 我先講我的 我上一段是遠距離", {});
    assert(more[0] as number > 0, mode);
  }
});

// ── 跟 Eric 的規則一起跑 ──
const AI_FIRST: Turn[] = [
  { role: "user", text: "嗨 在幹嘛" },
  { role: "ai", text: "剛下班 在等捷運" },
  { role: "user", text: "蠻智能 你是ai吧" },
];
const AI_SECOND: Turn[] = [
  ...AI_FIRST,
  { role: "ai", text: "你這樣問有點奇怪" },
  { role: "user", text: "怎麼證明你不是ai" },
];

Deno.test("「蠻智能 你是ai吧」「怎麼證明你不是ai」：只開 Eric 的開關、再加計分，兩句都不加分", async () => {
  // 那兩句被判成什麼的幾種可能：她沒出題卻標通過、她起了防備、沒接住卻標通過。
  const verdicts: Record<string, unknown>[] = [
    {
      connection: "neutral",
      testHandling: "passed",
      herTestBeforeUser: false,
      overallWarmth: "cool",
    },
    {
      connection: "caught",
      testHandling: "passed",
      herTestBeforeUser: false,
      partnerMood: "guarded",
      overallWarmth: "cool",
    },
    {
      connection: "caught",
      impact: "strong",
      herTestBeforeUser: true,
      partnerMood: "annoyed",
      overallWarmth: "neutral",
    },
    {
      connection: "defensive",
      testHandling: "passed",
      herTestBeforeUser: false,
      partnerMood: "guarded",
      overallWarmth: "cold",
    },
  ];
  for (const mode of MODES) {
    for (const turns of [AI_FIRST, AI_SECOND]) {
      for (const env of [PREMISE, { ...PREMISE, ...SCORING }]) {
        for (const verdict of verdicts) {
          const r = await chat({ mode, turns, env, judge: JUDGE(verdict) });
          const label = `${mode} ${turns.at(-1)!.text} ${JSON.stringify(env)} ${
            JSON.stringify(verdict)
          }`;
          assert(r.temperature.delta <= 0, label);
          assert(r.temperature.familiarityDelta <= 0, label);
          assert((r.written?.[0] as number) <= 0, label);
        }
      }
      // 沒接住、卻說她有出題而且他通過：Eric 的開關擋不到這一種（她有出題），計分開了才是 0。
      const contradictory = JUDGE({
        connection: "missed",
        testHandling: "passed",
        herTestBeforeUser: true,
        overallWarmth: "warm",
      });
      const eric = await chat({
        mode,
        turns,
        env: PREMISE,
        judge: contradictory,
      });
      const both = await chat({
        mode,
        turns,
        env: { ...PREMISE, ...SCORING },
        judge: contradictory,
      });
      assert(eric.temperature.delta > 0, mode);
      assertEquals(scoreOf(both), [0, 0], mode);
    }
  }
});

Deno.test("她起了防備不加分（直接用 Eric 的那一道）：冷熱、三種力道都 0；放鬆了當句照常加；該扣的扣得一樣多；計分開著關著都一樣", async () => {
  for (const scoring of [false, true]) {
    const env = { ...PREMISE, ...(scoring ? SCORING : {}) };
    for (const mode of MODES) {
      for (const heat of [24, 45, 90]) {
        for (const impact of ["minor", "medium", "strong"]) {
          const r = await chat({
            mode,
            heat,
            env,
            judge: JUDGE({ ...WARM, impact, partnerMood: "guarded" }),
          });
          const label = `${mode} ${heat} ${impact} 計分${scoring}`;
          assertEquals(
            [...scoreOf(r), r.temperature.reason],
            [0, 0, WARY_REASON],
            label,
          );
          assertEquals(r.log.scorePremiseGateApplied, "partner_reaction");
        }
      }
      // 扣分不變：她在防備或沒在防備，沒接住扣得一樣多。
      const missed = { ...WARM, connection: "missed", impact: "medium" };
      const lost = await chat({
        mode,
        env,
        judge: JUDGE({ ...missed, partnerMood: "guarded" }),
      });
      const lostCalm = await chat({ mode, env, judge: JUDGE(missed) });
      assert(lost.temperature.delta < 0);
      assertEquals(scoreOf(lost), scoreOf(lostCalm));
      // 上一輪她在防備，這一句讓她放鬆了：當句照常加。
      const relaxed = await chat({
        mode,
        env,
        mood: "guarded",
        judge: JUDGE({ ...WARM, partnerMood: "amused" }),
      });
      assert(relaxed.temperature.delta > 0, mode);
      assertEquals(relaxed.temperature.reason, CAUGHT_REASON);
      // 沒把握地說她起了防備，不會害他少加分。
      const unsure = await chat({
        mode,
        env,
        judge: JUDGE({ ...WARM, partnerMood: "guarded", moodConfidence: 0.3 }),
      });
      assert(unsure.temperature.delta > 0, mode);
    }
  }
});

Deno.test("整段的上限接在打折後面（Game 放大、越熱越難升之後）：只把加分停在上限，不倒扣；被擋下的那一句沒有升溫，寫進資料庫的也是 0", async () => {
  // 上限照最後真正要加的分數算。計分關著：Game 放大完才夾。計分開著：打完折才夾——打折後
  // 放得下的就照加，不記成碰到上限。
  for (const scoring of [false, true]) {
    const env = { ...PREMISE, ...(scoring ? SCORING : {}) };
    const at = (heat: number, overallWarmth: string, mode: Mode = "game") =>
      chat({
        mode,
        heat,
        familiarity: 70,
        env,
        judge: JUDGE({
          herTestBeforeUser: true,
          partnerMood: "amused",
          impact: "strong",
          overallWarmth,
        }),
      });
    for (const mode of MODES) {
      const free = await at(52, "warm", mode);
      // 整段偏冷（上限 60，52 度還有 8 分）。
      const capped = await at(52, "cool", mode);
      if (mode === "game" && !scoring) {
        // 今天：Game 放大後要加 11，只加到 60。
        assertEquals(free.temperature.delta, 11, cell(free));
        assertEquals(
          [capped.temperature.delta, capped.temperature.score],
          [8, 60],
        );
        assertEquals(capped.temperature.reason, CEILING_REASON);
        assertEquals(capped.log.scorePremiseGateApplied, "overall_warmth");
        assertEquals(capped.written?.[0], 8);
      } else if (mode === "game") {
        // 開著：11 分打 6 折是 7，放得下，照加；不算碰到上限。
        assertEquals(free.temperature.delta, 7, cell(free));
        assertEquals(scoreOf(capped), scoreOf(free));
        assertEquals(capped.temperature.reason, CAUGHT_REASON);
        assertEquals(capped.log.scorePremiseGateApplied, "none");
        assertEquals(capped.written?.[0], 7);
        // 56 度（還有 4 分）：打折後的 7 還是放不下，只加到 60；有加，原因寫有接到。
        const part = await at(56, "cool", mode);
        assertEquals(
          [part.temperature.delta, part.temperature.score],
          [4, 60],
        );
        assertEquals(part.temperature.reason, CAUGHT_REASON);
        assertEquals(part.log.scorePremiseGateApplied, "overall_warmth");
        assertEquals(part.written?.[0], 4);
      } else {
        assert(free.temperature.delta > 0 && free.temperature.delta < 8);
        assertEquals(scoreOf(capped), scoreOf(free));
        assertEquals(capped.log.scorePremiseGateApplied, "none");
      }
      // 已經在上限以上：這一句完全被擋下，不升溫、不倒扣。
      const blocked = await at(72, "cool", mode);
      assertEquals(
        [blocked.temperature.delta, blocked.temperature.score],
        [0, 72],
        mode,
      );
      assertEquals(blocked.temperature.reason, CEILING_REASON);
      assertEquals(blocked.written?.[0], 0, mode);
      assertEquals(blocked.log.scorePremiseGateApplied, "overall_warmth");
    }
    // 她起了防備被擋下的那一句也一樣：寫進資料庫的溫度、熟悉度都是 0。
    for (const mode of MODES) {
      const wary = await chat({
        mode,
        heat: 45,
        env,
        judge: JUDGE({ ...WARM, impact: "strong", partnerMood: "guarded" }),
      });
      assertEquals(wary.written, [0, 0], mode);
      assertEquals(wary.temperature.score, 45, mode);
    }
  }
});

Deno.test("99、100 度再接住：原因照寫有接住，不記成碰到整段上限；開關關著也改對（規格寫明的唯一例外），分數不變", async () => {
  for (const scoring of [false, true]) {
    const env = { ...PREMISE, ...(scoring ? SCORING : {}) };
    for (const mode of MODES) {
      for (const heat of [99, 100]) {
        for (const overallWarmth of ["warm", "hot"]) {
          const judge = JUDGE({
            herTestBeforeUser: true,
            partnerMood: "amused",
            impact: "strong",
            overallWarmth,
          });
          const r = await chat({ mode, heat, familiarity: 80, env, judge });
          const label = `${mode} ${heat} ${overallWarmth} 計分${scoring}`;
          assertEquals(r.temperature.score, 100, label);
          // 畫面上的加分照舊只算到滿分為止。
          assertEquals(r.temperature.delta, 100 - heat, label);
          assertEquals(r.temperature.reason, CAUGHT_REASON, label);
          assertEquals(r.log.scorePremiseGateApplied, "none", label);
          // 沒開 Eric 的開關時本來就這樣寫；分數、原因跟那時一模一樣。
          const plain = await chat({
            mode,
            heat,
            familiarity: 80,
            env: scoring ? SCORING : {},
            judge: JUDGE({ partnerMood: "amused", impact: "strong" }),
          });
          assertEquals(
            [r.temperature.score, r.temperature.reason],
            [plain.temperature.score, plain.temperature.reason],
            label,
          );
        }
      }
      // 98 度、整段只是普通（上限 80）：照舊被擋，原因照舊。
      const held = await chat({
        mode,
        heat: 98,
        familiarity: 80,
        env,
        judge: JUDGE({
          herTestBeforeUser: true,
          impact: "strong",
          overallWarmth: "neutral",
        }),
      });
      assertEquals(
        [held.temperature.delta, held.temperature.reason],
        [0, CEILING_REASON],
        mode,
      );
    }
  }
});

// ── 開關三種狀態 ──
Deno.test("開關填 test：一般帳號不生效，TEST_EMAILS 帳號生效；off、亂填、大寫、空字串都跟未設一樣", async () => {
  const cases: [string, ChatOptions][] = [
    ["沒接住卻判接穩", {
      judge: JUDGE({ connection: "missed", testHandling: "passed" }),
    }],
    ["她不想講又問", { turns: ASKED_AGAIN }],
    ["合理的拒答", {
      turns: [...SHE_ASKS, { role: "user", text: "這個我不想講" }],
      judge: JUDGE({ connection: "defensive", impact: "medium" }),
    }],
  ];
  assert(TEST_EMAILS.length > 0);
  for (const mode of MODES) {
    for (const [name, o] of cases) {
      const label = `${mode} ${name}`;
      const unset = await chat({ mode, ...o });
      for (const flag of ["off", "亂填", "TRUE", "", "test"]) {
        const r = await chat({
          mode,
          ...o,
          env: { PRACTICE_HEAT_SCORING: flag },
        });
        assertEquals(r.body, unset.body, `${label} ${flag}`);
        assertEquals(r.calls, unset.calls, `${label} ${flag}`);
        assertEquals(r.rpc, unset.rpc, `${label} ${flag}`);
        assertEquals(r.log, unset.log, `${label} ${flag}`);
      }
      const on = await chat({ mode, ...o, env: SCORING });
      const tester = await chat({
        mode,
        ...o,
        env: { PRACTICE_HEAT_SCORING: "test" },
        email: TEST_EMAILS[0],
      });
      assertEquals(tester.temperature, on.temperature, label);
      assertEquals(tester.log.heatScoring, true, label);
      assert(
        JSON.stringify(on.temperature) !== JSON.stringify(unset.temperature),
        label,
      );
      assert(
        JSON.stringify(on.written) !== JSON.stringify(unset.written),
        label,
      );
      // 新手她讀到的字、判斷器讀到的字，開著關著都一樣。
      if (mode === "beginner") assertEquals(on.calls, unset.calls, label);
    }
  }
});

// ── 提示不教他又問 ──
const SHE_WONT_SAY: Turn[] = [
  { role: "user", text: "妳一個月收入多少" },
  { role: "ai", text: "我不想講收入" },
];
const ASKS_AGAIN = "那妳一個月大概多少";
const ASKS_AGAIN_TOO = "所以妳薪水到底多少";
const MOVES_ON = "好 那不聊這個，妳今天晚餐吃什麼";
// 說明沿用測試替身預設的那一句：現有的品質檢查看得過，關著時第一份就會給。
const draft = (warmUp: string, steady: string) =>
  validHintJson({ warmUp, steady });

/** 兩份回應裡值不一樣的欄位名稱。 */
const DIFF_KEYS = (a: Json, b: Json) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) =>
    JSON.stringify(a[k]) !== JSON.stringify(b[k])
  );

interface HintOptions {
  mode?: Mode;
  env?: Record<string, string>;
  drafts: string[];
  turns?: Turn[];
  body?: Record<string, unknown>;
  more?: Record<string, unknown>;
}

async function hint(o: HintOptions) {
  const mode = o.mode ?? "beginner";
  const [{ state, response, json }] = await quiet(() =>
    run(
      {
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: mode,
          temperature_score: 45,
          familiarity_score: 30,
          hint_count: 0,
        }),
        ...(mode === "game" ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
        env: o.env ?? {},
        claudeReplies: o.drafts,
        ...o.more,
      } as Json,
      hintBody({
        practiceMode: mode,
        profileId: GIRL[mode],
        turns: o.turns ?? SHE_WONT_SAY,
        ...o.body,
      }),
    )
  ) as [Json, string[]];
  const rpcs = state.rpcCalls as Json[];
  return {
    status: response.status as number,
    json,
    /** 叫了幾次模型。 */
    calls: state.claudeCalls.length as number,
    texts: (json.replies ?? []).map((r: Json) => r?.text) as string[],
    rpcs: rpcs.map((c) => c.fn as string),
    /** 記下或領走提示時，有沒有要扣聊天額度。 */
    charges: rpcs.filter((c) =>
      c.fn === "record_practice_hint" ||
      c.fn === "settle_prefetched_practice_hint"
    ).map((c) => c.params?.p_charge_quota),
  };
}

// 測試替身的提示在 Game 過不了 Game 自己的格式檢查（今天就這樣）：不管開關，Game 都會寫兩次、
// 走最後補救。所以「叫了幾次模型」只在新手比，Game 比端出去的句子。
Deno.test("提示：有一張在又問她不想講的，就打回重寫；重寫好了兩張都給。關著照今天第一份就給", async () => {
  const bad = draft(ASKS_AGAIN, MOVES_ON);
  const good = validHintJson();
  const GOOD = JSON.parse(good);
  const open = [SHE_WONT_SAY[0], { role: "ai", text: "還好啦 普通上班族" }];
  const on = await hint({ env: SCORING, drafts: [bad, good] });
  assertEquals([on.status, on.calls], [200, 2], JSON.stringify(on.json));
  assertEquals(on.texts, [GOOD.warmUp, GOOD.steady]);
  assertEquals(on.json.coaching, GOOD.coaching);
  for (const flag of ["", "off"]) {
    const env = { PRACTICE_HEAT_SCORING: flag };
    const off = await hint({ env, drafts: [bad, good] });
    assertEquals([off.status, off.calls], [200, 1]);
    assertEquals(off.texts, [ASKS_AGAIN, MOVES_ON]);
  }
  // 她沒有說不想講：同樣的句子照給，不多跑一次。
  const fine = await hint({ env: SCORING, drafts: [bad, good], turns: open });
  assertEquals([fine.status, fine.calls], [200, 1]);
  assertEquals(fine.texts, [ASKS_AGAIN, MOVES_ON]);
  // Game：開著不端出又問的那一張；關著、或她沒說不想講，跟今天一模一樣。
  const game = await hint({ mode: "game", env: SCORING, drafts: [bad, good] });
  const gameOff = await hint({ mode: "game", drafts: [bad, good] });
  assertEquals(game.status, 200, JSON.stringify(game.json));
  assert(game.texts.length > 0 && !game.texts.includes(ASKS_AGAIN));
  assert(gameOff.texts.includes(ASKS_AGAIN));
  const gameFine = await hint({
    mode: "game",
    env: SCORING,
    drafts: [bad, good],
    turns: open,
  });
  const gameFineOff = await hint({
    mode: "game",
    drafts: [bad, good],
    turns: open,
  });
  assertEquals(gameFine.json, gameFineOff.json);
  assertEquals(gameFine.calls, gameFineOff.calls);
});

Deno.test("提示：兩次都有一張在又問——留下能用的那一張，旁邊的說明換成先放下；照常算一顆提示、照常扣", async () => {
  for (const mode of MODES) {
    const bad = draft(ASKS_AGAIN, MOVES_ON);
    const r = await hint({ mode, env: SCORING, drafts: [bad, bad] });
    assertEquals(r.status, 200, JSON.stringify(r.json));
    assertEquals(r.texts, [MOVES_ON]);
    assertEquals(r.json.coaching, REFUSED_TOPIC_GUIDANCE);
    assert(!JSON.stringify(r.json).includes(ASKS_AGAIN));
    assertEquals(r.charges, [true]);
    assertEquals(r.json.noPasteableReason, undefined);
  }
});

Deno.test("提示：兩次寫的每一句都在又問——照今天的提示整份給，不回可以重試的錯誤、照常扣；計分關著時照舊", async () => {
  for (const mode of MODES) {
    const bad = draft(ASKS_AGAIN, ASKS_AGAIN_TOO);
    const on = await hint({ mode, env: SCORING, drafts: [bad, bad] });
    assertEquals(on.status, 200, JSON.stringify(on.json));
    assertEquals(on.calls, 2);
    assertEquals(on.texts, [ASKS_AGAIN, ASKS_AGAIN_TOO]);
    assertEquals(on.json.error, undefined);
    assertEquals(on.json.noPasteableReason, undefined);
    assertEquals(on.charges, [true]);
    // 關著：第一份就給，一模一樣的兩張。
    const off = await hint({ mode, drafts: [bad, bad] });
    assertEquals([off.status, off.calls], [200, mode === "game" ? 2 : 1]);
    assertEquals(off.texts, on.texts);
    assertEquals(off.charges, on.charges);
    assertEquals(off.json.coaching, on.json.coaching);
    assertEquals(off.json.costDeducted, on.json.costDeducted);
    // 整份回應只差「有沒有重寫過」那一格（Game 今天就會重寫，所以完全一樣）。
    assertEquals(
      DIFF_KEYS(on.json, off.json),
      mode === "game" ? [] : ["failoverUsed"],
    );
  }
});

// 存過的提示再拿出來：開關打開以前就寫好的那一份，也照現在的對話看一次。
const cardOf = (type: string, text: string) => ({
  type,
  label: type === "warm_up" ? "升溫回覆" : "穩住回覆",
  text,
  decision: {
    phase: "P3_RAPPORT",
    targetVariable: "rapport",
    move: "build_connection",
    inviteRoute: "build",
    rationale: "依本輪關係狀態選擇下一步。",
  },
});
const stored = (replies: Json[], state: "prefetched" | "settled"): Json => ({
  hintRequest: {
    state,
    charged: state === "settled",
    is_prefetch: state === "prefetched",
    claimed_ai_count: 1,
    result: {
      replies,
      coaching: "先問清楚她的收入，再接她的回答。",
      costDeducted: state === "settled" ? 1 : 0,
      hintUsedCount: 1,
      provider: "anthropic",
      model: "claude-sonnet",
      generationSource: "model",
      fallbackUsed: false,
      qualitySchemaVersion: "semantic-quality-v2",
      hintReviewSchemaVersion: "dual-semantic-assessment-v1",
      failoverUsed: false,
      generatedAt: "2026-07-05T00:00:00.000Z",
    },
  },
});
const PREFETCH = { PRACTICE_HINT_PREFETCH_ENABLED: "true" };

Deno.test("存過的提示（預先準備的、已經付過的）再拿出來：留能用的那張，不重寫、不重扣；都在又問，已付過的、預先準備的都照存著的那份原樣給；關著原樣", async () => {
  const again = cardOf("warm_up", ASKS_AGAIN);
  const againToo = cardOf("steady", ASKS_AGAIN_TOO);
  const fine = cardOf("steady", MOVES_ON);
  const ask = (
    replies: Json[],
    state: "prefetched" | "settled",
    env: Record<string, string>,
    drafts: string[] = [],
  ) =>
    hint({
      env: { ...PREFETCH, ...env },
      drafts,
      body: { requestId: "same-press", prefetch: false },
      more: stored(replies, state),
    });
  const settles = (r: { rpcs: string[] }) =>
    r.rpcs.filter((fn) => fn === "settle_prefetched_practice_hint").length;
  for (const state of ["prefetched", "settled"] as const) {
    // 還有一張能用：給那一張，不叫模型。
    const one = await ask([again, fine], state, SCORING);
    assertEquals([one.status, one.calls], [200, 0], JSON.stringify(one.json));
    assertEquals(one.texts, [MOVES_ON]);
    assertEquals(one.json.coaching, REFUSED_TOPIC_GUIDANCE);
    assertEquals(settles(one), state === "prefetched" ? 1 : 0);
    assert(!one.rpcs.includes("record_practice_hint"));
    // 兩張都能用：原樣。
    const both = await ask(
      [cardOf("warm_up", "收到 那不問了"), fine],
      state,
      SCORING,
    );
    assertEquals(both.texts, ["收到 那不問了", MOVES_ON]);
    assertEquals(both.json.coaching, "先問清楚她的收入，再接她的回答。");
    // 開關關著：原樣，連說明都不動。
    const off = await ask([again, fine], state, {});
    assertEquals([off.status, off.calls], [200, 0]);
    assertEquals(off.texts, [ASKS_AGAIN, MOVES_ON]);
    assertEquals(off.json.coaching, "先問清楚她的收入，再接她的回答。");
    // 關著跟開著，除了被拿掉的那一張和說明，其他欄位一模一樣。
    assertEquals(
      { ...one.json, replies: 0, coaching: 0 },
      { ...off.json, replies: 0, coaching: 0 },
    );
  }
  // 都在又問、已經付過：照存著的那份原樣給（現在的 App 畫不出只給一句方向），不重寫也不再扣。
  const paid = await ask([again, againToo], "settled", SCORING);
  const paidOff = await ask([again, againToo], "settled", {});
  assertEquals([paid.status, paid.calls], [200, 0], JSON.stringify(paid.json));
  assertEquals(paid.json, paidOff.json);
  assertEquals(paid.rpcs, paidOff.rpcs);
  assertEquals(paid.texts, [ASKS_AGAIN, ASKS_AGAIN_TOO]);
  // 都在又問、還沒領走：照今天的路領走、整份給，不丟掉重寫（丟掉會跳過輪次檢查而多扣，
  // 重寫逾時還會回 503；主審第 1 輪 P1）。開著關著走同一串 RPC、回同一份。
  const fresh = await ask([again, againToo], "prefetched", SCORING, [
    validHintJson(),
  ]);
  const freshOff = await ask([again, againToo], "prefetched", {});
  assertEquals(fresh.status, 200, JSON.stringify(fresh.json));
  assertEquals([fresh.calls, settles(fresh)], [0, 1]);
  assert(!fresh.rpcs.includes("discard_prefetched_practice_hint"));
  assertEquals(fresh.rpcs, freshOff.rpcs);
  assertEquals(fresh.json, freshOff.json);
  assertEquals([freshOff.calls, settles(freshOff)], [0, 1]);
  assertEquals(freshOff.texts, [ASKS_AGAIN, ASKS_AGAIN_TOO]);
});

Deno.test("存著的提示形狀看不懂（壞值、舊資料）：開著也原樣端出去，不會因為多看一次就壞掉", async () => {
  for (
    const replies of [
      [{ type: "warm_up", label: "升溫回覆" }],
      ["不是物件"],
      [null],
    ] as Json[]
  ) {
    const fixture = stored(replies, "settled");
    const run1 = (env: Record<string, string>) =>
      hint({
        env: { ...PREFETCH, ...env },
        drafts: [],
        body: { requestId: "same-press", prefetch: false },
        more: fixture,
      });
    const on = await run1(SCORING);
    const off = await run1({});
    assertEquals([on.status, on.json], [off.status, off.json]);
    assertEquals(on.rpcs, off.rpcs);
  }
});
