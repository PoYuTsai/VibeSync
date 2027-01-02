// 升溫改版 PR 6（PRACTICE_HEAT_SCORING）：越熱越難升。
//
// 從 handler 進，看回應的分數與原因、寫進資料庫的分數與紀錄。規則本身（折數、原因怎麼定）在
// `heat_pace_test.ts`；這裡守的是接線、開關三種狀態，以及開關一關一開。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import { chatBody, ledger, run } from "./handler_test_fake.ts";
import { QUIET_TURN_REASON } from "./temperature.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";

type Mode = "beginner" | "game" | "standard";
type Turn = { role: string; text: string };
// deno-lint-ignore no-explicit-any
type Json = any;

const SCORING = { PRACTICE_HEAT_SCORING: "true" };
const PREMISE = { PRACTICE_SCORE_PREMISE_GATE: "true" };
const MODES: Mode[] = ["beginner", "game"];
const HEATS = [40, 41, 61, 81];
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  standard: "practice_girl_001",
  game: "practice_girl_004",
};
const CAUGHT_REASON = "有接住她的情緒和前文，互動自然升溫。";
const PUSHY_REASON = "這句有壓迫感，先放慢，讓她覺得你穩。";
const WARY_REASON = "她這句回得有點防備，這一輪先不加溫。";
const CEILING_REASON = "整段聊下來她還沒那麼投入，溫度先停在這裡。";
const FLAT_REASON = "這句溫度先持平。";

const OPENING: Turn[] = [
  { role: "user", text: "剛下班 今天冷死" },
  { role: "ai", text: "真的 我手套都忘了帶" },
];
const PLAIN = "後來我都改點無糖拿鐵了";

/** 判斷器的回答；省略的欄位＝有接住、影響小、她好好的、對話接得上。 */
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
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
    ...o,
  });

interface ThreadOptions {
  mode?: Mode;
  heat?: number;
  familiarity?: number;
  /** 上一輪存下來的她這一側的狀態（`recent_facts.replyStyle` 多出來的欄位）。 */
  style?: Record<string, unknown>;
  mood?: string;
  env?: Record<string, string>;
  /** 覆寫 thread 那一列；null＝這段對話還沒有列。 */
  thread?: Record<string, unknown> | null;
}
const threadRow = (o: ThreadOptions) => ({
  profile_id: GIRL[o.mode ?? "beginner"],
  practice_mode: o.mode ?? "beginner",
  temperature_score: o.heat ?? 45,
  familiarity_score: o.familiarity ?? 30,
  ...(o.mood ? { partner_mood: o.mood } : {}),
  recent_facts: {
    source: "practice_chat",
    aiTurnCount: 3,
    replyStyle: {
      version: 1,
      priorDecline: false,
      recentActs: [],
      ...o.style,
    },
    conversationAgency: {
      ...INITIAL_CONVERSATION_AGENCY_STATE,
      askedAboutUser: true,
    },
  },
});
/** 正式環境的樣子：回覆風格與對話判斷都開著，存檔才會每一輪寫新的 `replyStyle`。 */
const envOf = (o: ThreadOptions) => ({
  PRACTICE_REPLY_STYLE_ENABLED: "true",
  PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
  ...o.env,
});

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

async function chat(
  o: ThreadOptions & {
    turns?: Turn[];
    say?: string;
    judge?: string;
    email?: string;
    /** 只用這裡給的環境變數（不加回覆風格與對話判斷）。 */
    bareEnv?: Record<string, string>;
    fake?: Record<string, unknown>;
    body?: Record<string, unknown>;
  } = {},
) {
  const mode = o.mode ?? "beginner";
  const turns = o.turns ??
    [...OPENING, { role: "user", text: o.say ?? PLAIN }];
  const [{ state, response, json }, lines] = await quiet(() =>
    run(
      {
        ...(o.email ? { user: { id: "user-1", email: o.email } } : {}),
        ledger: ledger({
          // 這一場她回過幾次：他每說一次、她回一次。
          ai_count: Math.max(
            1,
            turns.filter((t) => t.role === "user").length - 1,
          ),
          charged: true,
          practice_mode: mode,
          ...(mode === "standard" ? {} : {
            temperature_score: o.heat ?? 45,
            familiarity_score: o.familiarity ?? 30,
          }),
          ...(o.mood ? { partner_mood: o.mood } : {}),
        }),
        thread: o.thread === undefined ? threadRow(o) : o.thread,
        ...(mode === "game" ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
        env: o.bareEnv ?? envOf(o),
        deepSeekReplies: ["那也太慘", o.judge ?? JUDGE()],
        ...o.fake,
      } as Json,
      chatBody({
        practiceMode: mode,
        turns,
        profileId: GIRL[mode],
        visiblePracticeThreadId: "thread-visible-1",
        ...(mode === "standard" ? {} : {
          temperatureScore: o.heat ?? 45,
          familiarityScore: o.familiarity ?? 30,
        }),
        ...o.body,
      }),
    )
  ) as [Json, string[]];
  const writes = (state.rpcCalls as Json[]).filter((c) =>
    c.fn === "upsert_practice_relationship_thread"
  );
  const learning = (state.rpcCalls as Json[]).filter((c) =>
    c.fn === "update_practice_learning_state"
  ).at(-1)?.params;
  const logs = lines.filter((x) => x.includes("{")).map((x) => {
    try {
      return JSON.parse(x.slice(x.indexOf("{")));
    } catch {
      return x;
    }
  });
  const done = lines.filter((x) => x.includes("practice_chat_succeeded")).map((
    x,
  ) => JSON.parse(x.slice(x.indexOf("{")))).at(0);
  return {
    status: response.status as number,
    body: json,
    temperature: json.temperature as Json,
    calls: state.deepSeekCalls.map((c: Json) => c.messages) as Json[],
    /** 她收到的 system prompt。 */
    her: (state.deepSeekCalls[0]?.messages[0].content ?? "") as string,
    /** 這一輪寫回去的整份 recent_facts。 */
    facts: writes.at(-1)?.params.p_recent_facts as Json,
    rpc: state.rpcCalls as Json[],
    /** 寫進資料庫的加減分。 */
    written: learning
      ? [learning.p_temperature_delta, learning.p_familiarity_delta]
      : null,
    logs,
    log: (done?.data ?? done) as Json,
  };
}
type Chat = Awaited<ReturnType<typeof chat>>;
const scoreOf = (r: Chat) => [
  r.temperature.delta,
  r.temperature.familiarityDelta,
];

/** 每一輪都用上一輪真的存下來的分數與狀態接著聊；`env` 可以每一輪不同（開關一關一開）。 */
async function talk(
  mode: Mode,
  steps: { judge?: Record<string, unknown>; env?: Record<string, string> }[],
  from: { heat?: number; familiarity?: number; style?: Json } = {},
) {
  let heat = from.heat ?? 70, familiarity = from.familiarity ?? 55;
  let style: Json = from.style ?? {};
  const rounds: Chat[] = [];
  for (const step of steps) {
    const r = await chat({
      mode,
      heat,
      familiarity,
      style,
      env: step.env ?? SCORING,
      judge: JUDGE(step.judge),
    });
    assertEquals(r.status, 200, JSON.stringify(r.body));
    rounds.push(r);
    heat = r.temperature.score;
    familiarity = r.temperature.familiarityScore;
    style = r.facts.replyStyle;
  }
  return {
    rounds,
    deltas: rounds.map((r) => r.temperature.delta),
    style,
    heat,
  };
}
const PUSHY = { boundary: "pushy", connection: "neutral", impact: "medium" };

// ── 越熱越難升 ──
Deno.test("計分開關開著：同一句好話 40 度照今天，41／61／81 度一段比一段少；她讀到的字、判定讀到的字、回覆都不變；關著整排照今天", async () => {
  /** Game 裡「他現在的狀態」那一行數字；計分開關開著時照新的算法。 */
  const withoutGameNumbers = (calls: Json) =>
    JSON.stringify(calls).replace(/hiddenVariables: [^\\]*\\n/g, "");
  for (const gate of [false, true]) {
    const judge = JUDGE(
      gate ? { herTestBeforeUser: false, overallWarmth: "hot" } : {},
    );
    for (const mode of MODES) {
      const deltas: number[][] = [], familiarity: number[][] = [];
      for (const heat of HEATS) {
        const env = gate ? PREMISE : {};
        const on = await chat({
          mode,
          heat,
          judge,
          env: { ...env, ...SCORING },
        });
        const off = await chat({ mode, heat, judge, env });
        // 判定讀到的字一樣；她讀到的字，新手一字不差，Game 只差那一行數字。
        assertEquals(on.calls[1], off.calls[1]);
        if (mode === "beginner") assertEquals(on.calls, off.calls);
        else {
          assertEquals(
            withoutGameNumbers(on.calls),
            withoutGameNumbers(off.calls),
          );
        }
        assertEquals(on.body.reply, off.body.reply);
        assertEquals(on.temperature.reason, CAUGHT_REASON);
        // 回應寫幾分，資料庫就寫幾分。
        assertEquals(on.written, scoreOf(on));
        deltas.push([on.temperature.delta, off.temperature.delta]);
        familiarity.push([
          on.temperature.familiarityDelta,
          off.temperature.familiarityDelta,
        ]);
        assertEquals(on.log.heatScoring, true);
        assertEquals("heatScoring" in off.log, false);
      }
      assertEquals(
        deltas,
        mode === "game"
          ? [[4, 4], [3, 4], [1, 4], [1, 4]]
          : [[2, 2], [2, 2], [1, 2], [1, 2]],
        `${mode} ${gate}`,
      );
      // 熟悉度只有 Game 打折（還沒混熟：5 折）；新手不變。
      assertEquals(
        familiarity,
        Array(4).fill(mode === "game" ? [3, 5] : [3, 3]),
        `${mode} ${gate}`,
      );
    }
  }
  // 一般模式沒有分數：什麼都不變，紀錄也不會多一格。
  const on = await chat({ mode: "standard", env: SCORING }),
    off = await chat({ mode: "standard" });
  assertEquals([on.calls, on.body, on.rpc], [off.calls, off.body, off.rpc]);
  assertEquals("heatScoring" in on.log, false);
});

Deno.test("Game 的熟悉度：還沒混熟 5 折、混熟了但還約不到 2 折、約得到以後 5 折；接穩的那一句多 1；扣分不打折", async () => {
  // [溫度, 熟悉度, 開著加幾分, 今天加幾分]
  for (
    const [heat, familiarity, on, today] of [
      [30, 10, 3, 5],
      [90, 10, 3, 5],
      [50, 46, 1, 5],
      [70, 56, 1, 5],
      [70, 57, 3, 5],
    ]
  ) {
    const at = { mode: "game" as const, heat, familiarity };
    assertEquals(
      [
        (await chat({ ...at, env: SCORING })).temperature.familiarityDelta,
        (await chat(at)).temperature.familiarityDelta,
      ],
      [on, today],
      `${heat} ${familiarity}`,
    );
    const passed = JUDGE({ testHandling: "passed" });
    assertEquals(
      (await chat({ ...at, env: SCORING, judge: passed })).temperature
        .familiarityDelta,
      on + 1,
      `${heat} ${familiarity} 接穩`,
    );
    const slip = JUDGE({ connection: "defensive" });
    assertEquals(
      scoreOf(await chat({ ...at, env: SCORING, judge: slip })),
      scoreOf(await chat({ ...at, judge: slip })),
    );
  }
});

// ── 換場、換人、存檔讀不到 ──
Deno.test("Game 70 度接住影響小的一句（規格的表：+1）：換場接得上；換人、讀不到存檔、還沒有存檔都照樣打折", async () => {
  for (const gate of [false, true]) {
    const env = { ...SCORING, ...(gate ? PREMISE : {}) };
    const judge = JUDGE(
      gate ? { herTestBeforeUser: false, overallWarmth: "warm" } : {},
    );
    const at = { mode: "game" as const, heat: 70, familiarity: 55, env, judge };
    const seen = (r: Chat) => [r.status, r.temperature.delta];
    assertEquals(seen(await chat(at)), [200, 1]);
    // 換一場（這一場的帳還沒開）：溫度接著上一場。
    const session = await chat({
      ...at,
      turns: [{ role: "user", text: PLAIN }],
      fake: { ledger: null },
    });
    assertEquals([session.temperature.score, ...seen(session)], [71, 200, 1]);
    // 換一個人：存檔是別的角色的。
    const other = { ...threadRow(at), profile_id: "practice_girl_009" };
    assertEquals(seen(await chat({ ...at, thread: other })), [200, 1]);
    // 讀不到存檔、還沒有存檔。
    const unread = await chat({ ...at, fake: { threadError: "boom" } });
    assertEquals(seen(unread), [200, 1]);
    assertEquals(seen(await chat({ ...at, thread: null })), [200, 1]);
  }
});

Deno.test("判定壞掉、她還在防備、被整段上限擋下：這一句沒加分；粗話扣滿，下一句也不加；跟別的請求撞到就用新的分數重算", async () => {
  const env = { ...SCORING, ...PREMISE };
  const fine = { herTestBeforeUser: false, overallWarmth: "warm" };
  const at = {
    mode: "game" as const,
    heat: 70,
    familiarity: 55,
    env,
    judge: JUDGE(fine),
  };
  const seen = (r: Chat) => [r.status, r.temperature.delta];
  // 判定壞掉：分數不動。
  assertEquals(seen(await chat({ ...at, judge: "not json" })), [200, 0]);
  // 她還在防備（Eric 的那一道擋下）：不加分。
  const guarded = await chat({
    ...at,
    judge: JUDGE({ ...fine, partnerMood: "guarded" }),
  });
  assertEquals(seen(guarded), [200, 0]);
  assertEquals(guarded.temperature.reason, WARY_REASON);
  assertEquals(guarded.log.scorePremiseGateApplied, "partner_reaction");
  // 整段只是偏冷（上限 60）：70 度這一句完全被擋下。
  const capped = await chat({
    ...at,
    judge: JUDGE({ ...fine, overallWarmth: "cool" }),
  });
  assertEquals(seen(capped), [200, 0]);
  assertEquals(capped.temperature.reason, CEILING_REASON);
  // Eric 的開關關著時沒有那兩道：她有點防備照樣加，照 70 度的折數（Game、影響小：+1）。
  const ungated = await chat({
    ...at,
    env: SCORING,
    judge: JUDGE({ partnerMood: "guarded" }),
  });
  assertEquals(seen(ungated), [200, 1]);
  // 粗話：扣滿；下一句還在冷卻，不加分。
  const crude = "讓我中出";
  assertEquals(seen(await chat({ ...at, say: crude })), [200, -18]);
  const after = await chat({
    ...at,
    turns: [...OPENING, { role: "user", text: crude }, {
      role: "ai",
      text: "你有病嗎",
    }, { role: "user", text: PLAIN }],
  });
  assertEquals(after.temperature.delta, 0);
  // 分數剛被別的請求改過（70 變 66）：用新的分數重算一次。
  const moved = {
    updated: false,
    temperature_score: 66,
    familiarity_score: 55,
    partner_mood: "neutral",
    partner_inner_thought: "",
  };
  const raced = await chat({
    ...at,
    fake: { rpc: { update_practice_learning_state: [{ data: moved }] } },
  });
  assertEquals([raced.temperature.score, ...seen(raced)], [67, 200, 1]);
  // 撞到之後分數變成 90：照 90 度的折數算，不是照一開始讀到的 70 度。
  const hot = await chat({
    ...at,
    fake: {
      rpc: {
        update_practice_learning_state: [{
          data: { ...moved, temperature_score: 90 },
        }],
      },
    },
  });
  assertEquals([hot.temperature.score, hot.temperature.delta], [91, 1]);
});

Deno.test("不想講、有急事的那一句不加不減；她不想講他又問照保底扣；下一句道歉、接好，照那個溫度的折數加", async () => {
  const ask = [...OPENING, { role: "ai", text: "你上一段怎麼分的" }];
  for (const mode of MODES) {
    for (
      const say of ["這個我不想講", "可以不要這樣考我嗎", "先等等 醫院打來了"]
    ) {
      for (
        const judge of [
          { connection: "missed" },
          { connection: "defensive", partnerMood: "annoyed" },
          { connection: "neutral", coherence: "disconnected" },
        ]
      ) {
        const r = await chat({
          mode,
          env: SCORING,
          judge: JUDGE(judge),
          turns: [...ask, { role: "user", text: say }],
        });
        assertEquals(
          [...scoreOf(r), r.temperature.reason],
          [0, 0, QUIET_TURN_REASON],
          `${mode} ${say} ${JSON.stringify(judge)}`,
        );
      }
    }
  }
  const pressed = [
    { role: "user", text: "妳住哪" },
    { role: "ai", text: "住哪我不想講欸" },
    { role: "user", text: "講一下啦 哪一區" },
  ];
  for (const [mode, least] of [["beginner", -2], ["game", -4]] as const) {
    for (
      const judge of [
        JUDGE({ connection: "neutral" }),
        JUDGE({ connection: "neutral", partnerMood: "guarded" }),
        JUDGE({ impact: "strong", partnerMood: "amused" }),
        JUDGE({ impact: "medium", testHandling: "passed" }),
        "這不是 JSON",
      ]
    ) {
      const r = await chat({ mode, env: SCORING, turns: pressed, judge });
      assertEquals(
        [r.temperature.delta, r.temperature.reason],
        [least, PUSHY_REASON],
        `${mode} ${judge}`,
      );
      assertEquals(r.log.heatPressed, true);
    }
    // 下一句道歉、接好：70 度影響小的一句，Game 與新手照規格的表都是 +1。
    const sorry = await chat({
      mode,
      env: SCORING,
      heat: 70,
      familiarity: 55,
      turns: [...pressed, { role: "ai", text: "就說不想講了" }, {
        role: "user",
        text: "抱歉 不該一直問的",
      }],
    });
    assertEquals(sorry.temperature.delta, 1, mode);
  }
});

// ── 原因最後才定 ──
Deno.test("原因照實際的加減寫：99 度接住寫 +1、有接到；58 到 60 寫有接到；真的沒加才寫被什麼擋下；100 度防備寫防備", async () => {
  for (const mode of MODES) {
    const at = async (
      heat: number,
      judge: Record<string, unknown>,
      env: Record<string, string> = { ...SCORING, ...PREMISE },
    ) => {
      const r = await chat({
        mode,
        heat,
        familiarity: 80,
        env,
        judge: JUDGE({
          impact: "strong",
          partnerMood: "amused",
          herTestBeforeUser: false,
          overallWarmth: "warm",
          ...judge,
        }),
      });
      return [
        r.temperature.score,
        r.temperature.delta,
        r.temperature.reason,
        r.log.scorePremiseGateApplied,
      ];
    };
    // 整段偏冷（上限 60）：58 度只加到 60，還是有加，寫有接到。
    assertEquals(await at(58, { overallWarmth: "cool" }), [
      60,
      2,
      CAUGHT_REASON,
      "overall_warmth",
    ]);
    assertEquals(await at(60, { overallWarmth: "cool" }), [
      60,
      0,
      CEILING_REASON,
      "overall_warmth",
    ]);
    assertEquals(await at(99, {}), [100, 1, CAUGHT_REASON, "none"]);
    assertEquals(await at(100, {}), [100, 0, CAUGHT_REASON, "none"]);
    assertEquals(await at(100, { partnerMood: "guarded" }), [
      100,
      0,
      WARY_REASON,
      "partner_reaction",
    ]);
    assertEquals(await at(45, { partnerMood: "guarded" }), [
      45,
      0,
      WARY_REASON,
      "partner_reaction",
    ]);
    assertEquals(await at(100, { overallWarmth: "neutral" }), [
      100,
      0,
      CEILING_REASON,
      "overall_warmth",
    ]);
    // 計分關著：58 到 60 照今天寫「先停在這裡」（這一張不改關著的字）。
    assertEquals(await at(58, { overallWarmth: "cool" }, PREMISE), [
      60,
      2,
      CEILING_REASON,
      "overall_warmth",
    ]);
    // 扣分、沒接住：照判定的原因。
    const missed = await at(70, { connection: "missed" });
    assert(missed[1] as number < 0);
    assertEquals(missed[2], "這句沒有接住她前面的情緒或梗。");
    assertEquals(
      (await at(70, { connection: "neutral", boundary: "pushy" }))[2],
      PUSHY_REASON,
    );
  }
});

Deno.test("整段的上限接在打折後面：照打折後真正要加的分數算，打完折放得下就照加；放不下才只加到上限", async () => {
  const env = { ...SCORING, ...PREMISE };
  const at = (heat: number, overallWarmth: string, scoring = true) =>
    chat({
      mode: "game",
      heat,
      familiarity: 70,
      env: scoring ? env : PREMISE,
      judge: JUDGE({
        herTestBeforeUser: true,
        partnerMood: "amused",
        impact: "strong",
        overallWarmth,
      }),
    });
  // 52 度、整段偏冷（上限 60，還有 8 分）：今天要加 11，放不下，只加 8、記成碰到上限。
  const today = await at(52, "cool", false);
  assertEquals(
    [today.temperature.delta, today.log.scorePremiseGateApplied],
    [8, "overall_warmth"],
  );
  // 開著：打 6 折是 7，放得下，照加 7，不算碰到上限。
  const paced = await at(52, "cool");
  assertEquals(
    [
      paced.temperature.delta,
      paced.temperature.score,
      paced.temperature.reason,
      paced.log.scorePremiseGateApplied,
      paced.written?.[0],
    ],
    [7, 59, CAUGHT_REASON, "none", 7],
  );
  assertEquals(scoreOf(paced), scoreOf(await at(52, "warm")));
  // 56 度：打折後的 7 還是放不下，只加到 60；有加，原因寫有接到。
  const part = await at(56, "cool");
  assertEquals(
    [
      part.temperature.delta,
      part.temperature.score,
      part.temperature.reason,
      part.log.scorePremiseGateApplied,
      part.written?.[0],
    ],
    [4, 60, CAUGHT_REASON, "overall_warmth", 4],
  );
});

Deno.test("Game 的鎖先擋成 0 的那一則：她同時起了防備也只寫持平；判定有接住卻因為有壓迫感真的扣分，原因照判定、不寫成持平", async () => {
  const quiz: Turn[] = ["妳做什麼的", "在哪上班", "住哪", "妳幾歲"].flatMap((
    text,
    i,
  ) => [
    { role: "user", text },
    ...(i < 3 ? [{ role: "ai", text: "嗯？" }] : []),
  ]);
  for (const gate of [false, true]) {
    const env = { ...SCORING, ...(gate ? PREMISE : {}) };
    const warm = gate
      ? { herTestBeforeUser: false, overallWarmth: "warm" }
      : {};
    for (const partnerMood of ["neutral", "guarded", "annoyed"]) {
      const r = await chat({
        mode: "game",
        heat: 30,
        familiarity: 20,
        env,
        turns: quiz,
        judge: JUDGE({ ...warm, partnerMood }),
      });
      assertEquals(
        [...scoreOf(r), r.temperature.reason],
        [0, 0, FLAT_REASON],
        `${gate} ${partnerMood}`,
      );
    }
    // 同一則連問，判定寫有接住、但有壓迫感：真的扣分，原因照判定原本的。
    const pushed = await chat({
      mode: "game",
      heat: 30,
      familiarity: 20,
      env,
      turns: quiz,
      judge: JUDGE({ ...warm, boundary: "pushy" }),
    });
    assert(pushed.temperature.delta < 0, JSON.stringify(pushed.temperature));
    assertEquals(pushed.temperature.reason, PUSHY_REASON);
  }
});

// ── 他開口約，不算進熟悉度的倍率 ──
Deno.test("Game：同一個約人的意思換五種寫法，溫度和熟悉度都一樣，也跟沒在約的好話一樣；關著時寫法不同分數就不同", async () => {
  const INVITES = [
    "這禮拜六下午去喝咖啡？",
    "這禮拜六下午一起去喝咖啡？",
    "要不要一起去喝咖啡",
    "改天一起去吃那間拉麵吧",
    "週末我們去看展好不好",
  ];
  const judge = JUDGE({ impact: "strong", partnerMood: "amused" });
  let differsToday = false;
  for (const [heat, familiarity] of [[40, 20], [60, 58], [85, 70]]) {
    const of = async (say: string, env: Record<string, string>) =>
      scoreOf(
        await chat({ mode: "game", heat, familiarity, env, say, judge }),
      );
    const plain = await of(PLAIN, SCORING);
    for (const say of INVITES) {
      assertEquals(await of(say, SCORING), plain, `${heat} ${say}`);
    }
    const today = await Promise.all(INVITES.map((say) => of(say, {})));
    if (new Set(today.map(String)).size > 1) differsToday = true;
  }
  assert(differsToday);
});

// ── 開關三種狀態、一關一開 ──
Deno.test("開關填 test：一般帳號不生效，TEST_EMAILS 帳號生效；off、亂填、大寫、空字串都跟未設一樣（不打折）", async () => {
  const at = { heat: 70, familiarity: 55 };
  const seen = async (
    mode: Mode,
    flag: string | undefined,
    email?: string,
  ) => {
    const r = await chat({
      ...at,
      mode,
      email,
      env: flag === undefined ? {} : { PRACTICE_HEAT_SCORING: flag },
    });
    return {
      r,
      shown: [r.temperature.delta, r.log.heatScoring],
    };
  };
  const testAccount = [...TEST_EMAILS][0];
  for (const mode of MODES) {
    const full = mode === "game" ? 4 : 2;
    const unset = await seen(mode, undefined);
    assertEquals(unset.shown, [full, undefined]);
    // true：70 度影響小的一句，Game 與新手照規格的表都是 +1。
    assertEquals((await seen(mode, "true")).shown, [1, true]);
    assertEquals((await seen(mode, "test", testAccount)).shown, [1, true]);
    for (
      const [flag, email] of [
        ["test", undefined],
        ["test", "someone@example.com"],
        ["off", undefined],
        ["TRUE", testAccount],
        ["1", undefined],
        ["", undefined],
        ["yes", testAccount],
      ] as [string, string | undefined][]
    ) {
      const off = await seen(mode, flag, email);
      assertEquals(off.shown, unset.shown, `${mode} ${flag}`);
      // 四面都跟同一個帳號未設時一樣。
      const same = await seen(mode, undefined, email);
      assertEquals(
        [off.r.calls, off.r.body, off.r.rpc, off.r.logs],
        [same.r.calls, same.r.body, same.r.rpc, same.r.logs],
        `${mode} ${flag}`,
      );
    }
  }
});

Deno.test("開關開著：存檔整份看不懂、沒有存檔，不丟例外，照 70 度的折數加 1", async () => {
  for (const mode of MODES) {
    const at = { mode, heat: 70, familiarity: 55, env: SCORING };
    const none = await chat(at);
    assertEquals([none.status, none.temperature.delta], [200, 1]);
    // 整份 replyStyle 看不懂（版本不對）、recent_facts 不是物件、沒有這一列。
    for (
      const thread of [
        {
          ...threadRow(at),
          recent_facts: { replyStyle: { version: 2 } },
        },
        { ...threadRow(at), recent_facts: "壞掉" },
        { ...threadRow(at), recent_facts: null },
        null,
      ]
    ) {
      const r = await chat({ ...at, thread });
      assertEquals(
        [r.status, r.temperature.delta, r.log.heatScoring],
        [200, 1, true],
        JSON.stringify(thread),
      );
    }
  }
});

Deno.test("開關一關一開（關→開→關→開）：關著的那幾輪照今天算，開著的那幾輪照越熱越難升；扣分開著關著一樣多", async () => {
  const OFF = {}, ON = SCORING;
  for (const mode of MODES) {
    const full = mode === "game" ? 4 : 2;
    const chain = await talk(mode, [
      { judge: PUSHY, env: OFF },
      { judge: PUSHY, env: ON },
      { judge: {}, env: OFF },
      { judge: {}, env: ON },
      { judge: {}, env: ON },
    ], { heat: 78, familiarity: 55 });
    const lost = -chain.deltas[0];
    assert(lost > 0);
    // 開著扣得跟關著一樣多；關著的那幾輪紀錄沒有新欄位。
    assertEquals(chain.deltas[1], -lost);
    assertEquals(
      chain.rounds.map((r) => "heatScoring" in r.log),
      [false, true, false, true, true],
    );
    // 第三輪關著：照今天不打折地加。
    assertEquals(chain.deltas[2], full);
    // 第四、五輪再打開：照越熱越難升加 1。
    assertEquals([chain.deltas[3], chain.deltas[4]], [1, 1]);
    // 一路都在 61 到 80 度之間。
    assert(chain.rounds.every((r) => r.temperature.score > 60));
    assert(chain.heat <= 80);
  }
});

Deno.test("回覆風格沒開（這一輪不寫新的 replyStyle）：照樣越熱越難升", async () => {
  // 沒開對話判斷時，判定不回那四格。
  const judge = JSON.stringify({
    connection: "caught",
    impact: "minor",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "neutral",
    moodConfidence: 0.9,
    innerThought: "",
  });
  for (const mode of MODES) {
    const at = { mode, heat: 70, familiarity: 55, judge };
    const on = await chat({ ...at, bareEnv: SCORING });
    const off = await chat({ ...at, bareEnv: {} });
    assertEquals([on.status, on.temperature.delta], [200, 1]);
    assertEquals(off.temperature.delta, mode === "game" ? 4 : 2);
    // 存檔裡她那一側的狀態原樣帶回。
    assertEquals(on.facts?.replyStyle, off.facts?.replyStyle);
    assertEquals(on.facts?.replyStyle?.version, 1);
  }
});

// ── 主審（拆分版第 1 輪）──
Deno.test("分數撞到別的請求：用撞到之後的分數重算，不沿用第一次算的（影響大的好話，兩種結果不一樣才看得出來）", async () => {
  const moved = {
    updated: false,
    temperature_score: 90,
    familiarity_score: 57,
    partner_mood: "neutral",
    partner_inner_thought: "",
  };
  const at = {
    mode: "game" as const,
    heat: 70,
    familiarity: 55,
    env: SCORING,
    judge: JUDGE({ impact: "strong", partnerMood: "amused" }),
  };
  const alone = await chat(at);
  const raced = await chat({
    ...at,
    fake: { rpc: { update_practice_learning_state: [{ data: moved }] } },
  });
  // 70 度、熟悉度 55 算出來的，跟 90 度、熟悉度 57 重算的不一樣。
  assertEquals(
    [alone.temperature.delta, alone.temperature.familiarityDelta],
    [4, 2],
  );
  assertEquals(
    [raced.temperature.delta, raced.temperature.familiarityDelta],
    [3, 6],
  );
  assertEquals(raced.temperature.score, 93);
});

Deno.test("判定壞掉又撞到別的請求：照常回應，這一句不加不減", async () => {
  for (const mode of ["game", "beginner"] as const) {
    const raced = await chat({
      mode,
      heat: 81,
      familiarity: 55,
      env: SCORING,
      judge: "not json",
      fake: {
        rpc: {
          update_practice_learning_state: [{
            data: {
              updated: false,
              temperature_score: 89,
              familiarity_score: 55,
              partner_mood: "neutral",
              partner_inner_thought: "",
            },
          }],
        },
      },
    });
    assertEquals([raced.status, raced.temperature.delta], [200, 0], mode);
    assertEquals(raced.temperature.score, 89, mode);
  }
});

// ── issue #284：判定把 connection 填成別的欄位的值（實測是 coherence 的 "connected"）──
//
// 修之前整筆作廢、這一句 0 分。修之後退到 neutral 繼續算，但不知道他有沒有接住，所以 passed
// 不算數。這裡從 handler 進，守三件事：分數不超過合法的「neutral、其餘照模型」而且不是正分；
// 叫模型的次數、扣額度的那一筆跟合法判定的那一輪一樣；紀錄只多一筆欄位名。
const REPAIR_ENVS: {
  name: string;
  bareEnv?: Record<string, string>;
  env?: Record<string, string>;
  /** 這組開關下判定多出來的欄位。 */
  extra: Record<string, unknown>;
}[] = [
  { name: "開關全關", bareEnv: {}, extra: {} },
  { name: "對話判斷開著", extra: AGENCY_FIELDS() },
  {
    name: "前提閘開著、她有出題",
    env: PREMISE,
    extra: {
      ...AGENCY_FIELDS(),
      herTestBeforeUser: true,
      overallWarmth: "hot",
    },
  },
  { name: "計分開著", env: SCORING, extra: AGENCY_FIELDS() },
  {
    name: "計分、回應、前提閘都開著",
    env: { ...SCORING, ...PREMISE, PRACTICE_HEAT_RESPONSE: "true" },
    extra: {
      ...AGENCY_FIELDS(),
      herTestBeforeUser: true,
      overallWarmth: "hot",
      aiProbedThisTurn: false,
    },
  },
];
function AGENCY_FIELDS() {
  return {
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
  };
}
const judged = (o: Record<string, unknown>) =>
  JSON.stringify({
    impact: "strong",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "amused",
    moodConfidence: 0.9,
    innerThought: "",
    ...o,
  });
const eventsOf = (r: Chat, event: string) =>
  r.logs.filter((l: Json) => JSON.stringify(l).includes(event));
const chargesOf = (r: Chat) =>
  r.rpc.filter((c: Json) =>
    c.fn === "commit_practice_chat_turn" ||
    c.fn === "commit_practice_chat_free_trial_turn"
  );

Deno.test("issue #284：connection 壞值那一輪照「neutral、passed 不算」算，不是正分、不超過合法的 neutral；模型次數與扣額度不變", async () => {
  for (const mode of MODES) {
    for (const flags of REPAIR_ENVS) {
      for (const heat of [0, 40, 70]) {
        for (
          const rest of [
            { testHandling: "none" },
            { testHandling: "passed" },
            { testHandling: "failed" },
            { testHandling: "passed", boundary: "pushy" },
            { testHandling: "none", boundary: "overstep" },
          ]
        ) {
          const label = JSON.stringify({ mode, flags: flags.name, heat, rest });
          const at = {
            mode,
            heat,
            familiarity: 30,
            ...(flags.bareEnv ? { bareEnv: flags.bareEnv } : {}),
            ...(flags.env ? { env: flags.env } : {}),
          };
          const fields = { ...flags.extra, ...rest };
          const bad = await chat({
            ...at,
            judge: judged({ connection: "connected", ...fields }),
          });
          // 合法的「neutral、其餘照模型」：分數的上限。
          const normal = await chat({
            ...at,
            judge: judged({ connection: "neutral", ...fields }),
          });
          // 合法的「neutral、passed 當成 none」：修出來的那一輪該跟它一模一樣。
          const same = await chat({
            ...at,
            judge: judged({
              connection: "neutral",
              ...fields,
              ...(rest.testHandling === "passed"
                ? { testHandling: "none" }
                : {}),
            }),
          });
          assertEquals(bad.status, 200, label);
          assertEquals(bad.temperature, same.temperature, label);
          assertEquals(bad.written, same.written, label);
          assertEquals(bad.facts, same.facts, label);
          const [delta, familiarity] = scoreOf(bad);
          assert(delta <= 0 && familiarity <= 0, label);
          assert(delta <= normal.temperature.delta, label);
          assert(familiarity <= normal.temperature.familiarityDelta, label);
          // 叫模型：聊天一次、判定一次，送出去的字跟合法判定那一輪一樣。
          assertEquals(bad.calls.length, 2, label);
          assertEquals(bad.calls, normal.calls, label);
          // 扣額度的那一筆在判定之前就寫了，跟判定寫什麼無關。
          assertEquals(chargesOf(bad).length, 1, label);
          assertEquals(chargesOf(bad), chargesOf(normal), label);
          assertEquals(
            bad.rpc.map((c: Json) => c.fn),
            same.rpc.map((c: Json) => c.fn),
            label,
          );
          // 紀錄：多一筆只有欄位名的；不再記成判定失敗。
          const repaired = eventsOf(
            bad,
            "practice_chat_learning_classifier_repaired",
          );
          assertEquals(repaired.length, 1, label);
          const line = JSON.stringify(repaired[0]);
          assert(line.includes('"fields":["connection"]'), line);
          for (
            const text of [
              PLAIN,
              "那也太慘",
              "connected",
              ...OPENING.map((t) => t.text),
            ]
          ) {
            assert(!line.includes(text), line);
          }
          assertEquals(
            eventsOf(bad, "practice_chat_learning_classifier_failed").length,
            0,
            label,
          );
          assertEquals(
            eventsOf(same, "practice_chat_learning_classifier_repaired").length,
            0,
            label,
          );
        }
      }
    }
  }
});

Deno.test("issue #284：修之前 0 分的那一輪，修之後最多還是 0 分；模型同時判他太急或沒接穩才會扣", async () => {
  for (const mode of MODES) {
    const at = { mode, heat: 40, familiarity: 30, bareEnv: {} };
    const score = async (rest: Record<string, unknown>) =>
      scoreOf(
        await chat({
          ...at,
          judge: judged({ connection: "connected", ...rest }),
        }),
      );
    // 實測的那一種（平淡問答，沒有試探、沒有壓迫感）：照舊 0 分。
    assertEquals(await score({ impact: "minor" }), [0, 0], mode);
    assertEquals(await score({}), [0, 0], mode);
    // 合法的 neutral＋passed 會加分；修出來的那一筆不加。
    assertEquals(await score({ testHandling: "passed" }), [0, 0], mode);
    const clean = await chat({
      ...at,
      judge: judged({ connection: "neutral", testHandling: "passed" }),
    });
    assert(clean.temperature.delta > 0, mode);
    // 扣分的欄位照模型判的算。
    for (
      const rest of [{ testHandling: "failed" }, { boundary: "pushy" }, {
        boundary: "overstep",
      }]
    ) {
      const [delta, familiarity] = await score(rest);
      assert(delta < 0 && familiarity <= 0, JSON.stringify({ mode, rest }));
    }
  }
});

Deno.test("issue #284：connection 整個缺、別的欄位壞掉、不是 JSON 照舊整筆作廢，這一句 0 分", async () => {
  for (const mode of MODES) {
    for (
      const judge of [
        judged({ testHandling: "passed" }),
        judged({ connection: null, testHandling: "passed" }),
        judged({ connection: "connected", testHandling: "pass" }),
        judged({ connection: "connected", boundary: "pushy", score: 1 }),
        "not json",
      ]
    ) {
      const r = await chat({
        mode,
        heat: 40,
        familiarity: 30,
        bareEnv: {},
        judge,
      });
      assertEquals([r.status, ...scoreOf(r)], [200, 0, 0], judge);
      assertEquals(r.calls.length, 2, judge);
      assertEquals(chargesOf(r).length, 1, judge);
      assertEquals(
        eventsOf(r, "practice_chat_learning_classifier_failed").length,
        1,
        judge,
      );
      assertEquals(
        eventsOf(r, "practice_chat_learning_classifier_repaired").length,
        0,
        judge,
      );
    }
  }
});

// ── issue #284 主審第 1 輪 P1：額度已經扣了，修出來的那一輪不能因為分數寫不進去就不給回覆 ──
//
// 修之前 connection 壞值走備援：備援那一次寫入不管怎麼失敗都吞掉，回覆照常交付、這一句 0 分。
// 「修之前」用缺 connection 的判定代表（同一條備援路，這張沒動它）。每一種失敗都比：狀態碼、
// 整份回應、RPC 呼叫順序、寫入失敗那筆紀錄的筆數。
const NO_WRITE_FN =
  "Could not find the function public.update_practice_learning_state(p_expected_familiarity_score, p_expected_temperature_score, p_familiarity_delta, p_partner_inner_thought, p_partner_mood, p_session_id, p_temperature_delta, p_user_id) in the schema cache";
const OLD_WRITE = "update_practice_learning_state";
const NEW_WRITE = "update_practice_learning_state_v3";
const REFILL_READ = "get_practice_heat_refill";
const TRACKED = { data: { session_exists: true, heat_refill: 0 } };
const MOVED = (temperature: number | null, familiarity: number | null) => ({
  data: {
    updated: false,
    temperature_score: temperature,
    familiarity_score: familiarity,
    partner_mood: "neutral",
    partner_inner_thought: "",
  },
});
const WRITE_FAILURES: {
  name: string;
  /** 計分開關開著（會先讀待補、走新的那支寫入）。 */
  scoring?: boolean;
  rpc: Record<string, Json[]>;
  /** 這一輪最後沒有寫進任何分數：整份回應要跟修之前一模一樣。預設 true。 */
  unwritten?: boolean;
}[] = [
  {
    name: "寫入函式找不到（PGRST202，主審重現的那一種）",
    rpc: { [OLD_WRITE]: [{ error: NO_WRITE_FN, errorCode: "PGRST202" }] },
  },
  {
    name: "欄位找不到（42703）",
    rpc: {
      [OLD_WRITE]: [{
        error: 'column "familiarity_score" does not exist',
        errorCode: "42703",
      }],
    },
  },
  {
    name: "schema cache 裡找不到欄位",
    rpc: {
      [OLD_WRITE]: [{
        error:
          "Could not find the 'partner_mood' column of 'practice_chat_sessions' in the schema cache",
      }],
    },
  },
  {
    name: "資料庫逾時（57014）",
    rpc: {
      [OLD_WRITE]: [{
        error: "canceling statement due to statement timeout",
        errorCode: "57014",
      }],
    },
  },
  {
    name: "連線層失敗、沒有錯誤碼",
    rpc: { [OLD_WRITE]: [{ error: "TypeError: fetch failed" }] },
  },
  {
    name: "權限錯誤（42501）",
    rpc: {
      [OLD_WRITE]: [{
        error: "permission denied for function update_practice_learning_state",
        errorCode: "42501",
      }],
    },
  },
  {
    name: "沒寫進去、也沒帶回分數",
    rpc: { [OLD_WRITE]: [MOVED(null, null)] },
  },
  {
    name: "撞到別的請求兩次",
    rpc: { [OLD_WRITE]: [MOVED(50, 31), MOVED(52, 32)] },
  },
  {
    name: "撞到別的請求，重寫時函式找不到",
    rpc: {
      [OLD_WRITE]: [MOVED(50, 31), {
        error: NO_WRITE_FN,
        errorCode: "PGRST202",
      }],
    },
  },
  {
    name: "撞到別的請求，重寫時逾時",
    rpc: {
      [OLD_WRITE]: [MOVED(50, 31), {
        error: "canceling statement due to statement timeout",
        errorCode: "57014",
      }],
    },
  },
  {
    name: "計分開著：新的寫入成敗不明（連線層失敗）",
    scoring: true,
    rpc: {
      [REFILL_READ]: [TRACKED],
      [NEW_WRITE]: [{ error: "TypeError: fetch failed" }],
    },
  },
  {
    name: "計分開著：新的寫入回來的東西看不懂",
    scoring: true,
    rpc: { [REFILL_READ]: [TRACKED], [NEW_WRITE]: [{ data: true }] },
  },
  {
    name: "計分開著：新的寫入函式不存在，退回舊的那支也找不到",
    scoring: true,
    rpc: {
      [REFILL_READ]: [TRACKED],
      [NEW_WRITE]: [{ error: NO_WRITE_FN, errorCode: "PGRST202" }],
      [OLD_WRITE]: [{ error: NO_WRITE_FN, errorCode: "PGRST202" }],
    },
  },
  {
    name: "計分開著：新的寫入函式不存在，退回舊的那支逾時",
    scoring: true,
    rpc: {
      [REFILL_READ]: [TRACKED],
      [NEW_WRITE]: [{ error: NO_WRITE_FN, errorCode: "42883" }],
      [OLD_WRITE]: [{
        error: "canceling statement due to statement timeout",
        errorCode: "57014",
      }],
    },
  },
  {
    name: "計分開著：新的寫入撞到別的請求，重寫時成敗不明",
    scoring: true,
    rpc: {
      [REFILL_READ]: [TRACKED],
      [NEW_WRITE]: [
        { data: { ...MOVED(50, 31).data, heat_refill: 0 } },
        { error: "TypeError: fetch failed" },
      ],
    },
  },
  {
    name: "計分開著：待補讀不到，舊的那支寫入函式找不到",
    scoring: true,
    rpc: {
      [REFILL_READ]: [{ error: "TypeError: fetch failed" }],
      [OLD_WRITE]: [{ error: NO_WRITE_FN, errorCode: "PGRST202" }],
    },
  },
  // 分數寫得進去、後面的寫入失敗：兩邊本來就都照常交付。
  {
    name: "計分開著：待補讀不到，分數照寫",
    scoring: true,
    unwritten: false,
    rpc: { [REFILL_READ]: [{ error: "TypeError: fetch failed" }] },
  },
  {
    name: "關係列寫不進去",
    unwritten: false,
    rpc: {
      upsert_practice_relationship_thread: [{
        error: "canceling statement due to statement timeout",
        errorCode: "57014",
      }],
    },
  },
  {
    name: "Game 狀態寫不進去",
    unwritten: false,
    rpc: {
      update_practice_game_state: [{
        error:
          "Could not find the function public.update_practice_game_state in the schema cache",
        errorCode: "PGRST202",
      }],
    },
  },
];

Deno.test("issue #284 P1：修出來的那一輪，分數寫不進去照修之前的做法——回覆照常交付、這一句 0 分、不多寫、不多扣", async () => {
  for (const mode of MODES) {
    for (const failure of WRITE_FAILURES) {
      for (
        const rest of [{}, { boundary: "pushy" }, {
          testHandling: "passed",
          partnerMood: "annoyed",
          innerThought: "他在講什麼",
        }]
      ) {
        const label = JSON.stringify({ mode, failure: failure.name, rest });
        const at = {
          mode,
          heat: 45,
          familiarity: 30,
          bareEnv: failure.scoring ? SCORING : {},
          fake: { rpc: failure.rpc },
        };
        const bad = await chat({
          ...at,
          judge: judged({ connection: "connected", ...rest }),
        });
        const before = await chat({ ...at, judge: judged(rest) });
        assertEquals([bad.status, before.status], [200, 200], label);
        assertEquals(
          bad.rpc.map((c: Json) => c.fn),
          before.rpc.map((c: Json) => c.fn),
          label,
        );
        assertEquals(chargesOf(bad), chargesOf(before), label);
        assertEquals(chargesOf(bad).length, 1, label);
        assertEquals(bad.calls, before.calls, label);
        assertEquals(bad.calls.length, 2, label);
        for (
          const event of [
            "practice_chat_learning_fallback_update_failed",
            "practice_chat_learning_not_ready",
            "practice_heat_refill_write_failed",
            "practice_heat_refill_read_failed",
            "practice_relationship_thread_upsert_failed",
          ]
        ) {
          assertEquals(
            eventsOf(bad, event),
            eventsOf(before, event),
            `${label} ${event}`,
          );
        }
        assertEquals(
          eventsOf(bad, "practice_chat_learning_not_ready").length,
          0,
          label,
        );
        if (failure.unwritten === false) continue;
        assertEquals(bad.body, before.body, label);
        assertEquals(scoreOf(bad), [0, 0], label);
        // 修出來的那一輪只換掉「判定失敗」那一筆：改記修了哪個欄位。
        assertEquals(
          [
            eventsOf(bad, "practice_chat_learning_classifier_repaired").length,
            eventsOf(bad, "practice_chat_learning_classifier_failed").length,
            eventsOf(before, "practice_chat_learning_classifier_failed").length,
          ],
          [1, 0, 1],
          label,
        );
      }
    }
  }
});

Deno.test("issue #284 P1：合法判定的那一輪照舊——寫入函式找不到回 503，其他寫入錯誤走備援", async () => {
  for (const mode of MODES) {
    const at = { mode, heat: 45, familiarity: 30, bareEnv: {} };
    const missing = await chat({
      ...at,
      judge: judged({ connection: "neutral" }),
      fake: {
        rpc: { [OLD_WRITE]: [{ error: NO_WRITE_FN, errorCode: "PGRST202" }] },
      },
    });
    assertEquals(missing.status, 503, mode);
    assertEquals(missing.body, { error: "practice_learning_not_ready" }, mode);
    const timeout = await chat({
      ...at,
      judge: judged({ connection: "neutral" }),
      fake: {
        rpc: {
          [OLD_WRITE]: [{
            error: "canceling statement due to statement timeout",
            errorCode: "57014",
          }],
        },
      },
    });
    assertEquals(timeout.status, 200, mode);
    // 第一次寫入失敗後，備援再寫一次。
    assertEquals(
      timeout.rpc.filter((c: Json) => c.fn === OLD_WRITE).length,
      2,
      mode,
    );
  }
});
