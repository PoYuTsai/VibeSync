// 升溫改版 PR 7（PRACTICE_HEAT_RESPONSE ＋ PRACTICE_PROBE_REMINDER）：有由頭，她才輕輕探他。
//
// 從 handler 進，看她與判斷器收到的字、回應、寫進資料庫的紀錄與 log。規則本身與她收到的字在
// `heat_probe_test.ts`；這裡守的是接線：三支開關的每一種組合、一般模式、她探他到他回答的
// 那兩輪、不扣分的四種話、「不要再考我」、換角色、同一則重送、兩個請求同時進來、存檔寫失敗、
// 判定壞掉、換場、守門與模型呼叫次數。存檔與判斷器的回答都是假的（`handler_test_fake.ts`）。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import {
  chatBody,
  debriefBody,
  hintBody,
  ledger,
  makeFake,
  makeRequest,
  run,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";
import { PROBE_GUIDE_TITLE } from "./consistency_prompt.ts";
import {
  heatSessionKey,
  heatTurnKeys,
  PROBE_ANSWER_LINE,
  type ProbeState,
  SINCE_MAX,
} from "./heat_response.ts";
import { QUIET_TURN_REASON } from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";

type Mode = "beginner" | "game" | "standard";
// deno-lint-ignore no-explicit-any
type Json = any;

const RESPONSE = { PRACTICE_HEAT_RESPONSE: "true" };
const SCORING = { PRACTICE_HEAT_SCORING: "true" };
const REMINDER = { PRACTICE_PROBE_REMINDER: "true" };
const MODES: Mode[] = ["beginner", "game"];
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  standard: "practice_girl_001",
  game: "practice_girl_004",
};
/** `chatBody()` 預設的場次。 */
const SESSION_ID = "session-1";
const OPENING: PracticeTurn[] = [
  { role: "user", text: "剛下班 今天冷死" },
  { role: "ai", text: "真的 我手套都忘了帶" },
];
const PLAIN = "後來我都改點無糖拿鐵了";
const said = (...texts: string[]): PracticeTurn[] => {
  const turns = [...OPENING];
  for (const [i, text] of texts.entries()) {
    if (i > 0) turns.push({ role: "ai", text: "嗯嗯 這樣喔" });
    turns.push({ role: "user", text });
  }
  return turns;
};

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

interface ChatOptions {
  mode?: Mode;
  heat?: number;
  familiarity?: number;
  turns?: PracticeTurn[];
  say?: string;
  judge?: string;
  email?: string;
  env?: Record<string, string>;
  /** 只用這裡給的環境變數（不加回覆風格與「她有自己的主見」）。 */
  bareEnv?: Record<string, string>;
  /** 存檔裡的整份 recent_facts（上一輪寫回去的那一份）；省略＝還沒有升溫紀錄。 */
  facts?: Json;
  /** 存檔裡的升溫紀錄（放進預設的 recent_facts）。 */
  probe?: unknown;
  /** 覆寫 thread 那一列；null＝這段對話還沒有列。 */
  thread?: Record<string, unknown> | null;
  /** 她的回覆（第二個以後是重寫的那幾發）。 */
  replies?: string[];
  fake?: Record<string, unknown>;
  sessionId?: string;
}

const defaultFacts = (probe?: unknown) => ({
  source: "practice_chat",
  aiTurnCount: 3,
  replyStyle: {
    version: 1,
    priorDecline: false,
    recentActs: [],
    ...(probe === undefined ? {} : { probe }),
  },
  conversationAgency: {
    ...INITIAL_CONVERSATION_AGENCY_STATE,
    askedAboutUser: true,
  },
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

async function chat(o: ChatOptions = {}) {
  const mode = o.mode ?? "beginner";
  const turns = o.turns ?? said(o.say ?? PLAIN);
  const heat = o.heat ?? 90, familiarity = o.familiarity ?? 40;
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
          ...(mode === "standard" ? {} : {
            temperature_score: heat,
            familiarity_score: familiarity,
          }),
        }),
        thread: o.thread === undefined
          ? {
            profile_id: GIRL[mode],
            practice_mode: mode,
            temperature_score: heat,
            familiarity_score: familiarity,
            recent_facts: o.facts ?? defaultFacts(o.probe),
          }
          : o.thread,
        ...(mode === "game" ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
        env: o.bareEnv ?? {
          PRACTICE_REPLY_STYLE_ENABLED: "true",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...o.env,
        },
        deepSeekReplies: [...(o.replies ?? ["那也太慘"]), o.judge ?? JUDGE()],
        ...o.fake,
      } as Json,
      chatBody({
        practiceMode: mode,
        turns,
        profileId: GIRL[mode],
        visiblePracticeThreadId: "thread-visible-1",
        ...(o.sessionId ? { sessionId: o.sessionId } : {}),
        ...(mode === "standard" ? {} : {
          temperatureScore: heat,
          familiarityScore: familiarity,
        }),
      }),
    )
  ) as [Json, string[]];
  const writes = (state.rpcCalls as Json[]).filter((c) =>
    c.fn === "upsert_practice_relationship_thread"
  );
  const learning = (state.rpcCalls as Json[]).filter((c) =>
    c.fn === "update_practice_learning_state"
  ).at(-1)?.params;
  const done = lines.filter((x) => x.includes("practice_chat_succeeded")).map((
    x,
  ) => JSON.parse(x.slice(x.indexOf("{")))).at(0);
  return {
    status: response.status as number,
    body: json,
    temperature: json.temperature as Json,
    calls: state.deepSeekCalls.map((c: Json) => c.messages) as Json[],
    /** 她收到的 system prompt（第一發）。 */
    her: (state.deepSeekCalls[0]?.messages[0].content ?? "") as string,
    /** 這一輪寫回去的整份 recent_facts；沒寫就是 undefined。 */
    facts: writes.at(-1)?.params.p_recent_facts as Json,
    probe: writes.at(-1)?.params.p_recent_facts?.replyStyle?.probe as
      | ProbeState
      | undefined,
    rpc: state.rpcCalls as Json[],
    written: learning
      ? [learning.p_temperature_delta, learning.p_familiarity_delta]
      : null,
    lines,
    log: (done?.data ?? done) as Json,
  };
}
type Chat = Awaited<ReturnType<typeof chat>>;
/** 他上一則留下的紀錄：可以擲的樣子。 */
const live = (
  turns: PracticeTurn[],
  o: Partial<ProbeState> = {},
): ProbeState => ({
  recent: [true],
  since: 9,
  at: heatTurnKeys(turns).previous ?? undefined,
  session: heatSessionKey(SESSION_ID),
  ...o,
});
const turnPart = (her: string) =>
  her.slice(her.indexOf("本輪回應方式（hidden"), her.indexOf("本場難度標準"));

const HER_PROBE = "你先不要管我 你自己那碗加不加辣";
/** 她上一則是 `her`，他接著說 `him`（他的第二句）。 */
const answer = (him: string, her = HER_PROBE): PracticeTurn[] => [
  OPENING[0],
  { role: "ai", text: her },
  { role: "user", text: him },
];
const judgeOf = (r: Chat) => (r.calls.at(-1)?.[0].content ?? "") as string;
const scoreOf = (r: Chat) => [
  r.temperature.delta as number,
  r.temperature.familiarityDelta as number,
];
/** 這一輪對外看得到的每一面：她與判斷器收到的字、回應、每一筆 RPC、每一行 log。 */
const faces = (r: Chat) => ({
  status: r.status,
  body: r.body,
  calls: r.calls,
  rpc: r.rpc,
  lines: r.lines.map((line) =>
    line.replace(/"\w*(?:Duration|Latency|Elapsed|Wait)Ms":\d+(?:\.\d+)?/gu, "")
  ),
});

/**
 * 寫回去的存檔，拿掉「最近幾輪她做了什麼」那一格：那一格每送一次就多記一筆，是回覆風格
 * 原本的行為（基準就這樣），跟這一刀無關。
 */
const savedOf = (r: Chat) => ({
  ...r.facts,
  replyStyle: { ...r.facts.replyStyle, recentActs: undefined },
});

// ── 開關 ──
Deno.test("三支開關八種組合都跑：只開提醒＝什麼都不變（有沒有計分都一樣）；回應開著再開提醒，只多那一行提醒與 log 的一格；亂填、test（一般帳號）都當沒開", async () => {
  for (const mode of MODES) {
    const turns = said(PLAIN);
    const probe = live(turns, { recent: [true, true] });
    const run8 = (env: Record<string, string>, email?: string) =>
      chat({ mode, turns, probe, env, heat: 70, ...(email ? { email } : {}) });
    const base = await run8({});
    const scoring = await run8(SCORING);
    const response = await run8(RESPONSE);
    const both = await run8({ ...RESPONSE, ...SCORING });
    // 只開提醒（各種寫法）：逐面等於沒開；計分開著時等於只開計分。
    for (const value of ["true", "test", "off", "TRUE", "亂填", ""]) {
      const reminder = { PRACTICE_PROBE_REMINDER: value };
      assertEquals(
        faces(await run8(reminder)),
        faces(base),
        `${mode} ${value}`,
      );
      assertEquals(
        faces(await run8({ ...reminder, ...SCORING })),
        faces(scoring),
        `${mode} ${value}`,
      );
    }
    // 回應開著、提醒亂填或 test（一般帳號）：等於只開回應。
    for (const value of ["off", "TRUE", "亂填", "", "test"]) {
      const env = { ...RESPONSE, PRACTICE_PROBE_REMINDER: value };
      assertEquals(faces(await run8(env)), faces(response), `${mode} ${value}`);
    }
    assertEquals(response.log.replyStyle.heatProbe, null);
    assert(!response.her.includes("真的有由頭"));
    // 回應＋提醒：她收到的字只多（換）那一行，log 那一格變成 window；回應、存檔、分數不變。
    for (
      const [on, off] of [
        [await run8({ ...RESPONSE, ...REMINDER }), response],
        [await run8({ ...RESPONSE, ...REMINDER, ...SCORING }), both],
      ]
    ) {
      assertEquals(on.log.replyStyle.heatProbe, "window", mode);
      const mine = on.her.split("\n"), theirs = off.her.split("\n");
      assertEquals(mine.length, theirs.length);
      const differ = mine.filter((line, i) => line !== theirs[i]);
      assertEquals(differ.length, 1, mode);
      assert(differ[0].includes("真的有由頭"), differ[0]);
      assertEquals(on.body, off.body, mode);
      assertEquals(on.rpc, off.rpc, mode);
      assertEquals(on.calls.slice(1), off.calls.slice(1), mode);
      assertEquals(
        { ...on.log, replyStyle: { ...on.log.replyStyle, heatProbe: null } },
        off.log,
        mode,
      );
    }
    // test：只有測試帳號生效（兩支各自看）。
    const tester = TEST_EMAILS[0];
    const testerOn = await run8(
      { PRACTICE_HEAT_RESPONSE: "test", PRACTICE_PROBE_REMINDER: "test" },
      tester,
    );
    assertEquals(testerOn.log.replyStyle.heatProbe, "window", mode);
    const testerHalf = await run8(
      { PRACTICE_HEAT_RESPONSE: "true", PRACTICE_PROBE_REMINDER: "test" },
      "someone@example.com",
    );
    assertEquals(testerHalf.log.replyStyle.heatProbe, null, mode);
    // 「她有自己的主見」沒開或只觀察：三支全開也等於沒開。
    for (const agency of ["shadow", "off"]) {
      const bare = {
        PRACTICE_REPLY_STYLE_ENABLED: "true",
        PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: agency,
      };
      assertEquals(
        faces(
          await chat({
            mode,
            turns,
            probe,
            bareEnv: { ...bare, ...RESPONSE, ...REMINDER },
          }),
        ),
        faces(await chat({ mode, turns, probe, bareEnv: bare })),
        `${mode} agency=${agency}`,
      );
    }
  }
});

Deno.test("一般模式：三支全開、存檔帶著 PR 7 的幾格、他說的是 PR 7 會認的話，每一面都跟只開「她有自己的主見」一模一樣", async () => {
  for (
    const him of [
      "加啊 沒辣我吃不下",
      "可以不要這樣考我嗎",
      "先等等 醫院打來了",
      "妳問題很多欸",
      "這個我不想講",
      "我只是想跟妳分一碗",
    ]
  ) {
    const turns = answer(him);
    const facts = {
      ...defaultFacts(live(turns, { since: 0, recent: [true, true] })),
      probeStopped: true,
    };
    for (
      const judge of [
        JUDGE(),
        JUDGE({ testHandling: "passed", aiProbedThisTurn: true }),
        "不是 JSON",
      ]
    ) {
      const o = { mode: "standard" as const, turns, facts, judge };
      const base = await chat(o);
      const on = await chat({
        ...o,
        env: { ...RESPONSE, ...REMINDER, ...SCORING },
      });
      assertEquals(faces(on), faces(base), him);
      assert(!on.her.includes(PROBE_GUIDE_TITLE), him);
    }
  }
});

// ── 指引與換掉的舊指令（從 handler 看）──
Deno.test("開著：她收到「你對他好奇的時候」、沒有「一致性小測試」；Game 的 testStyle 換成 careStyle；關著照舊。沒開回覆風格（沒有本輪回應方式）也一樣換", async () => {
  for (const mode of MODES) {
    const on = await chat({ mode, env: RESPONSE });
    const off = await chat({ mode });
    assert(on.her.includes(`${PROBE_GUIDE_TITLE}（你自己的好奇，不要說破）：`));
    assert(!on.her.includes("一致性小測試"));
    assert(!on.her.includes("小測試"), mode);
    assert(off.her.includes("一致性小測試"));
    assert(!off.her.includes(PROBE_GUIDE_TITLE));
    assertEquals(
      on.her.includes("careStyle(what she cares about): "),
      mode === "game",
    );
    assertEquals(off.her.includes("testStyle: "), mode === "game");
    assert(!on.her.includes("testStyle"));
    assert(!off.her.includes("careStyle"));
    // 沒有本輪回應方式的那一種（回覆風格沒開）：指引照換，判斷器照問，紀錄照寫。
    const bare = { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" };
    const plain = await chat({
      mode,
      bareEnv: { ...bare, ...RESPONSE, ...REMINDER },
      judge: JUDGE({ aiProbedThisTurn: true }),
    });
    assertEquals(plain.status, 200);
    assert(plain.her.includes(PROBE_GUIDE_TITLE));
    assert(!plain.her.includes("本輪回應方式（hidden"));
    assert(!plain.her.includes("真的有由頭"));
    assert(judgeOf(plain).includes("aiProbedThisTurn"));
    assertEquals(plain.probe?.since, 0);
    // 沒有本輪回應方式：log 不多那三格。
    assertEquals(plain.log.replyStyle?.heatProbe, undefined);
    assertEquals(plain.log.replyStyle?.heatProbed, undefined);
  }
});

// ── 她探他 → 他回答 ──
Deno.test("她這一則探了他（判斷器確認）：紀錄歸零、log 記一格；下一輪她先接他的話，判斷器才看有沒有接穩；接穩＝溫度跟平常接住一樣、熟悉度多一點", async () => {
  for (const mode of MODES) {
    for (
      const env of [RESPONSE, { ...RESPONSE, ...REMINDER }, {
        ...RESPONSE,
        ...SCORING,
      }]
    ) {
      // 第一輪：她探了。
      const first = await chat({
        mode,
        env,
        heat: 30,
        familiarity: 20,
        turns: [OPENING[0]],
        replies: [HER_PROBE],
        judge: JUDGE({ aiProbedThisTurn: true }),
      });
      assertEquals(first.status, 200);
      assertEquals(first.probe?.since, 0);
      assertEquals(first.log.replyStyle.heatProbed, true);
      assertEquals(first.log.replyStyle.heatProbe, null);
      assert(
        judgeOf(first).includes(
          "testHandling：她上一則沒有在探他，這一欄一律 none。",
        ),
      );
      // 第二輪：用第一輪真的存下來的那一份。
      const turns = answer("加啊 沒辣我吃不下 只是想跟妳分一碗");
      const next = (judge: string, facts: Json = first.facts) =>
        chat({ mode, env, heat: 30, familiarity: 20, turns, facts, judge });
      const passed = await next(JUDGE({ testHandling: "passed" }));
      assertEquals(passed.status, 200);
      assertEquals(passed.log.replyStyle.heatProbe, "answer");
      assert(passed.her.includes(PROBE_ANSWER_LINE), mode);
      assert(!passed.her.includes("真的有由頭"), mode);
      assert(judgeOf(passed).includes("testHandling：她上一則在輕輕探他"));
      assertEquals(passed.probe?.since, 1);
      const caught = await next(JUDGE());
      // 溫度：跟平常接住一樣；熟悉度：不少於平常接住。
      assertEquals(scoreOf(passed)[0], scoreOf(caught)[0], mode);
      assert(scoreOf(passed)[1] >= scoreOf(caught)[1], mode);
      assert(scoreOf(passed)[0] > 0, mode);
      // 為了面子怪她：照扣（跟平常沒接穩一樣）。
      const blamed = await chat({
        mode,
        env,
        heat: 30,
        familiarity: 20,
        turns: answer("妳很奇怪欸 問這個幹嘛"),
        facts: first.facts,
        judge: JUDGE({
          connection: "defensive",
          testHandling: "failed",
          partnerMood: "annoyed",
        }),
      });
      assert(scoreOf(blamed)[0] < 0, `${mode} ${scoreOf(blamed)}`);
      // 她沒探過（同一份存檔但 since 不是 0）：判斷器寫接穩、沒接穩都不算。
      const notProbed = {
        ...first.facts,
        replyStyle: {
          ...first.facts.replyStyle,
          probe: { ...first.probe, since: 2 },
        },
      };
      const claimed = await next(JUDGE({ testHandling: "passed" }), notProbed);
      assertEquals(claimed.log.replyStyle.heatProbe === "answer", false);
      assert(!claimed.her.includes(PROBE_ANSWER_LINE));
      assert(judgeOf(claimed).includes("這一欄一律 none"));
      assertEquals(
        scoreOf(claimed),
        scoreOf(await next(JUDGE(), notProbed)),
        mode,
      );
      assert(!String(claimed.temperature.reason).includes("小測試"), mode);
      const failedClaim = await next(
        JUDGE({ connection: "neutral", testHandling: "failed" }),
        notProbed,
      );
      assertEquals(
        scoreOf(failedClaim),
        scoreOf(await next(JUDGE({ connection: "neutral" }), notProbed)),
        mode,
      );
    }
  }
});

Deno.test("只開回應不改平常的分數：沒有探的每一種判定，加減分跟沒開一模一樣；今天「接穩」另外加的熱，開著不再有", async () => {
  for (const mode of MODES) {
    for (
      const judge of [
        {},
        { connection: "neutral" },
        { connection: "missed" },
        { connection: "defensive", partnerMood: "guarded" },
        { connection: "caught", impact: "strong", partnerMood: "amused" },
      ]
    ) {
      const o = {
        mode,
        heat: 40,
        familiarity: 20,
        turns: answer("加啊 沒辣我吃不下"),
        judge: JUDGE(judge),
      };
      const off = await chat(o);
      const on = await chat({ ...o, env: RESPONSE });
      // Game：「我只是」這類字眼的處理、加分倍率跟著開關換，另外在下面看。
      if (mode !== "game") {
        assertEquals(scoreOf(on), scoreOf(off), JSON.stringify(judge));
      }
      assertEquals(on.status, 200);
    }
  }
  // 新手：沒探過卻被判接穩，今天會多加熱；開著只照「有接住」。
  const o = {
    heat: 40,
    familiarity: 20,
    turns: answer("加啊 沒辣我吃不下"),
    judge: JUDGE({ testHandling: "passed", impact: "medium" }),
  };
  const off = await chat(o), on = await chat({ ...o, env: RESPONSE });
  assert(scoreOf(off)[0] > scoreOf(on)[0], `${scoreOf(off)} ${scoreOf(on)}`);
});

Deno.test("Game：他認真回答裡有「我只是」，開著不再因為這幾個字被當成亂了陣腳而不加分；關著照舊", async () => {
  const turns = answer("加啊 我只是想跟妳分一碗");
  const o = {
    mode: "game" as const,
    heat: 30,
    familiarity: 20,
    turns,
    judge: JUDGE({ impact: "medium" }),
  };
  const off = await chat(o);
  const on = await chat({ ...o, env: RESPONSE });
  assert(scoreOf(on)[0] > 0, String(scoreOf(on)));
  assert(scoreOf(on)[0] >= scoreOf(off)[0], `${scoreOf(on)} ${scoreOf(off)}`);
  const offGame = off.body.gameState ?? off.temperature.gameState;
  const onGame = on.body.gameState ?? on.temperature.gameState;
  if (offGame && onGame) {
    assert(JSON.stringify(offGame).includes("FRAME_COLLAPSE"));
    assert(!JSON.stringify(onGame).includes("FRAME_COLLAPSE"));
  }
});

// ── 四種話不扣 ──
Deno.test("「這個我不想講」「可以不要這樣考我嗎」「醫院打來了」「妳問題很多欸」：判成跳題、重複、沒接住都是 0／0，也不記待補；只開回應就有。後面接著罵她照扣", async () => {
  const her = "那你平常到底加不加辣";
  const stored = (unresolvedCount: number) => ({
    ...defaultFacts(),
    conversationAgency: {
      ...INITIAL_CONVERSATION_AGENCY_STATE,
      askedAboutUser: true,
      unresolvedCount,
    },
  });
  let wouldDeduct = 0, wouldRepair = 0;
  for (const mode of MODES) {
    for (
      const env of [RESPONSE, { ...RESPONSE, ...SCORING }, {
        ...RESPONSE,
        ...REMINDER,
      }]
    ) {
      for (
        const him of [
          "這個我不想講",
          "可以不要這樣考我嗎",
          "先等等 醫院打來了",
          "妳問題很多欸",
        ]
      ) {
        for (
          const judge of [
            { connection: "missed" },
            { connection: "defensive", partnerMood: "annoyed" },
            { connection: "neutral", coherence: "abrupt" },
            { connection: "missed", coherence: "repetitive" },
            { connection: "missed", coherence: "disconnected" },
          ]
        ) {
          const o = {
            mode,
            turns: answer(him, her),
            facts: stored(1),
            judge: JUDGE(judge),
            heat: 50,
          };
          const r = await chat({ ...o, env });
          const where = `${mode} ${him} ${JSON.stringify(judge)}`;
          assertEquals(r.status, 200, where);
          assertEquals([...scoreOf(r), r.temperature.reason], [
            0,
            0,
            QUIET_TURN_REASON,
          ], where);
          // 不記待補：她就算被惹到，也不會因為這一句開始算「還在意、等他補救」。
          assertEquals(r.log.replyStyle.heatRepairing, false, where);
          assertEquals("repairing" in r.facts.replyStyle, false, where);
          // 沒開時：同一句同一個判定會扣分（這個測試真的在測差別）。
          const off = await chat(o);
          if (scoreOf(off)[0] < 0) wouldDeduct++;
        }
      }
      // 對照：同一個判定（她有點防備），他說的是別的話——照樣開始算還在意。
      const WARY = JUDGE({ connection: "neutral", partnerMood: "guarded" });
      const wary = await chat({
        mode,
        env,
        turns: answer("問這個幹嘛", her),
        facts: stored(0),
        heat: 50,
        judge: WARY,
      });
      if (wary.log.replyStyle.heatRepairing === true) wouldRepair++;
      const aside = await chat({
        mode,
        env,
        turns: answer("這個我不想講", her),
        facts: stored(0),
        heat: 50,
        judge: WARY,
      });
      assertEquals(aside.log.replyStyle.heatRepairing, false, mode);
      // 後面接著罵她：照判斷器判的扣。
      for (
        const him of [
          "這個我不想講 妳很煩欸",
          "可以不要這樣考我嗎 妳有病喔",
          "妳問題很多欸 難怪單身",
        ]
      ) {
        const o = {
          mode,
          turns: answer(him, her),
          facts: stored(0),
          heat: 50,
          judge: JUDGE({
            connection: "overstepped",
            boundary: "overstep",
            partnerMood: "annoyed",
            impact: "medium",
          }),
        };
        const r = await chat({ ...o, env });
        assert(scoreOf(r)[0] < 0, `${mode} ${him} ${scoreOf(r)}`);
        assertNotEquals(r.temperature.reason, QUIET_TURN_REASON);
        // 只開回應時扣的跟沒開一樣（計分開著時另有計分自己的規則）。
        if (!("PRACTICE_HEAT_SCORING" in env)) {
          assertEquals(scoreOf(r), scoreOf(await chat(o)), `${mode} ${him}`);
        }
      }
    }
  }
  assert(wouldDeduct > 20, String(wouldDeduct));
  assert(wouldRepair > 0, String(wouldRepair));
});

Deno.test("「妳問題很多欸」三種前文，寫長寫短結果一樣：她收到的這一輪指令、分數、有沒有記待補都不因為前文長短而變", async () => {
  const CONTEXTS: [string, PracticeTurn[], Record<string, unknown>, boolean][] =
    [
      // 兩人互虧、她也覺得好笑：照常加。
      [
        "互虧",
        [
          { role: "user", text: "妳是不是又偷喝珍奶" },
          { role: "ai", text: "你管我 那你今天喝幾杯？" },
        ],
        { connection: "caught", partnerMood: "amused" },
        true,
      ],
      // 她連問好幾句、他想停：不加不減。
      [
        "她連問",
        [
          { role: "user", text: "剛下班" },
          { role: "ai", text: "那你住哪？平常幾點下班？" },
        ],
        { connection: "defensive", partnerMood: "guarded" },
        false,
      ],
      // 沒有前文、判斷器判沒接住：不加不減。
      [
        "沒有前文",
        OPENING,
        { connection: "missed", coherence: "abrupt" },
        false,
      ],
    ];
  const LONG: PracticeTurn[] = [
    { role: "user", text: "今天公司尾牙 抽到一台氣炸鍋" },
    { role: "ai", text: "也太好了吧 我去年只抽到衛生紙" },
    { role: "user", text: "哈哈 那個也很實用啊" },
    { role: "ai", text: "實用個頭 我扛回家手都快斷了" },
  ];
  const turnPartOf = (her: string) => turnPart(her).replace(/seed=\d+/gu, "");
  for (const mode of MODES) {
    for (const env of [RESPONSE, { ...RESPONSE, ...SCORING }]) {
      for (const [name, context, judge, adds] of CONTEXTS) {
        const him: PracticeTurn = { role: "user", text: "妳問題很多欸" };
        const run = (turns: PracticeTurn[]) =>
          chat({ mode, env, heat: 50, turns, judge: JUDGE(judge) });
        const short = await run([...context, him]);
        const long = await run([...LONG, ...context, him]);
        const where = `${mode} ${name}`;
        assertEquals(short.status, 200, where);
        assertEquals(scoreOf(long), scoreOf(short), where);
        assertEquals(long.temperature.reason, short.temperature.reason, where);
        assertEquals(
          long.facts.conversationAgency.unresolvedCount,
          short.facts.conversationAgency.unresolvedCount,
          where,
        );
        assertEquals(scoreOf(short)[0] > 0, adds, `${where} ${scoreOf(short)}`);
        if (!adds) assertEquals(scoreOf(short), [0, 0], where);
        // 她這一輪不會被叫去質疑他亂丟詞。
        for (const r of [short, long]) {
          assert(!turnPartOf(r.her).includes("你看不懂他在說什麼"), where);
        }
      }
    }
  }
});

// ── 「不要再考我」──
Deno.test("「不要再考我」：這一輪就停（指引換成不探的版本、不提醒），寫進存檔；之後每一輪、訊息被截短、換新的一場都記得；一般模式不寫", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER };
    for (
      const him of ["不要再考我了啦", "可以不要這樣考我嗎", "我不喜歡被這樣問"]
    ) {
      const turns = answer(him);
      const said1 = await chat({
        mode,
        env,
        turns,
        heat: 70,
        probe: live(turns, { since: 0, recent: [true, true] }),
      });
      const where = `${mode} ${him}`;
      assertEquals(said1.status, 200, where);
      assertEquals(said1.facts.probeStopped, true, where);
      assertEquals(said1.log.replyStyle.heatProbeStopped, true, where);
      assert(said1.her.includes("之後都不再探他"), where);
      assert(!said1.her.includes("你習慣這樣說"), where);
      assert(!said1.her.includes("真的有由頭"), where);
      assertEquals(scoreOf(said1), [0, 0], where);
      // 之後：聊得再順也不提醒；存檔那一格一直帶著。
      const later = [...turns, { role: "ai", text: "好啦 不鬧了" }, {
        role: "user",
        text: PLAIN,
      }] as PracticeTurn[];
      const warm = (o: Partial<ChatOptions> = {}, t = later) =>
        chat({
          mode,
          env,
          heat: 70,
          turns: t,
          facts: {
            ...said1.facts,
            replyStyle: {
              ...said1.facts.replyStyle,
              probe: live(t, {
                since: 9,
                recent: [true, true],
                ...(o.sessionId
                  ? { session: heatSessionKey(o.sessionId) }
                  : {}),
              }),
            },
          },
          ...o,
        });
      const next = await warm();
      assertEquals(next.log.replyStyle.heatProbe, null, where);
      assertEquals(next.log.replyStyle.heatProbeStopped, true, where);
      assert(next.her.includes("之後都不再探他"), where);
      assert(!next.her.includes("真的有由頭"), where);
      assertEquals(next.facts.probeStopped, true, where);
      // 對照：同一輪、存檔沒有那一格，是會提醒的。
      const { probeStopped: _, ...without } = said1.facts;
      const reminded = await warm({
        facts: {
          ...without,
          replyStyle: {
            ...said1.facts.replyStyle,
            probe: live(later, { since: 9, recent: [true, true] }),
          },
        },
      });
      assertEquals(reminded.log.replyStyle.heatProbe, "window", where);
      assertEquals(reminded.facts.probeStopped, undefined, where);
      // 訊息被從前面截短（他說那句話的那一則已經不在）：還是記得。
      const cut = later.slice(-3);
      const truncated = await warm({}, cut);
      assert(truncated.her.includes("之後都不再探他"), where);
      assertEquals(truncated.log.replyStyle.heatProbe, null, where);
      assertEquals(truncated.facts.probeStopped, true, where);
      // 換新的一場（同一位角色、同一段對話）：還是記得。
      const fresh = await warm({ sessionId: "session-2" });
      assert(fresh.her.includes("之後都不再探他"), where);
      assertEquals(fresh.log.replyStyle.heatProbe, null, where);
      assertEquals(fresh.facts.probeStopped, true, where);
    }
  }
  // 一般模式：不停也不寫（這一組不給一般模式）。
  const turns = answer("不要再考我了啦");
  const standard = await chat({
    mode: "standard",
    env: { ...RESPONSE, ...REMINDER },
    turns,
  });
  assertEquals(standard.status, 200);
  assert(!standard.her.includes("之後都不再探他"));
  assertEquals(standard.facts?.probeStopped, undefined);
});

// ── 狀態：換角色、重送、兩個請求、寫失敗、判定壞掉、換場 ──
Deno.test("換了角色（這一列是別位角色的）：別人的「上一則探過」「不要再考我」「多久前探過」都不帶過來", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER };
    const turns = answer("加啊 沒辣我吃不下");
    const facts = {
      ...defaultFacts(live(turns, { since: 0, recent: [true, true] })),
      probeStopped: true,
    };
    const o = {
      mode,
      env,
      heat: 30,
      familiarity: 20,
      turns,
      judge: JUDGE({ testHandling: "passed" }),
    };
    const mine = await chat({ ...o, facts });
    assertEquals(mine.log.replyStyle.heatProbe, "answer");
    assert(mine.her.includes("之後都不再探他"));
    const other = await chat({
      ...o,
      thread: {
        profile_id: "practice_girl_050",
        practice_mode: mode,
        temperature_score: 30,
        familiarity_score: 20,
        recent_facts: facts,
      },
    });
    assertEquals(other.status, 200);
    // 不算他在回答：沒有那一步、判斷器被告知她沒探、寫了接穩也不算。
    assertEquals(other.log.replyStyle.heatProbe, null, mode);
    assert(!other.her.includes(PROBE_ANSWER_LINE), mode);
    assert(judgeOf(other).includes("這一欄一律 none"), mode);
    assert(!String(other.temperature.reason).includes("小測試"), mode);
    // 別人的「不要再考我」不算：她讀到的是完整的指引，這一輪也不寫那一格。
    assert(!other.her.includes("之後都不再探他"), mode);
    assert(other.her.includes("你習慣這樣說"), mode);
    assertEquals(other.log.replyStyle.heatProbeStopped, false, mode);
    assertEquals(other.facts?.probeStopped, undefined, mode);
    // 別人的紀錄不接著數：新寫的那一份從頭算。
    assertEquals(other.probe?.since, SINCE_MAX, mode);
    assertEquals(other.probe?.before, undefined, mode);
    // 換了角色的那一輪，畫面上她的上一則是別位角色說的：他說「不想講」不靠那一則判成婉拒
    // （只開回應時）；他自己這一句說的「不要這樣考我」照樣算。
    const declined = await chat({
      ...o,
      turns: answer("不要再考我了啦"),
      judge: JUDGE({ connection: "missed" }),
      thread: {
        profile_id: "practice_girl_050",
        practice_mode: mode,
        temperature_score: 30,
        familiarity_score: 20,
        recent_facts: defaultFacts(),
      },
    });
    assertEquals(declined.log.replyStyle.heatProbeStopped, true, mode);
    assertEquals(scoreOf(declined), [0, 0], mode);
    // 「這個我不想講」要看她上一則是不是在問他：換了角色的那一輪不讀那一則（那是別位角色
    // 說的），所以不當成婉拒，照判斷器判的算，跟沒開一樣；自己的對話裡同一句是 0／0。
    const aside = {
      mode,
      heat: 30,
      familiarity: 20,
      turns: answer("這個我不想講", "那你住哪一區？"),
      judge: JUDGE({ connection: "missed" }),
    };
    const otherThread = {
      profile_id: "practice_girl_050",
      practice_mode: mode,
      temperature_score: 30,
      familiarity_score: 20,
      recent_facts: defaultFacts(),
    };
    const asideOther = await chat({
      ...aside,
      env: RESPONSE,
      thread: otherThread,
    });
    const asideOff = await chat({ ...aside, thread: otherThread });
    assert(scoreOf(asideOff)[0] < 0, `${mode} ${scoreOf(asideOff)}`);
    assertEquals(scoreOf(asideOther), scoreOf(asideOff), mode);
    assertEquals(
      scoreOf(await chat({ ...aside, env: RESPONSE })),
      [0, 0],
      mode,
    );
  }
});

Deno.test("同一則重送：她收到的字、判斷器收到的字、分數、寫回去的紀錄都跟第一次一樣（他回答的那一輪、她剛探的那一輪、說不要考他的那一輪）", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER };
    const CASES: [string, PracticeTurn[], Partial<ProbeState>, string][] = [
      [
        "他回答",
        answer("加啊 沒辣我吃不下"),
        { since: 0 },
        JUDGE({ testHandling: "passed" }),
      ],
      [
        "她這一則又探",
        answer("加啊 沒辣我吃不下"),
        { since: 4 },
        JUDGE({ aiProbedThisTurn: true }),
      ],
      ["聊得順", said(PLAIN), { since: 9 }, JUDGE()],
      [
        "不要考我",
        answer("不要再考我了啦"),
        { since: 0 },
        JUDGE({ connection: "missed" }),
      ],
    ];
    for (const [name, turns, state, judge] of CASES) {
      const o = { mode, env, heat: 70, turns, judge };
      const first = await chat({
        ...o,
        probe: live(turns, { recent: [true, true], ...state }),
      });
      assertEquals(first.status, 200, name);
      // 重送：讀到的是第一次寫回去的那一份。
      const again = await chat({ ...o, facts: first.facts });
      const where = `${mode} ${name}`;
      assertEquals(again.calls, first.calls, where);
      assertEquals(again.temperature, first.temperature, where);
      assertEquals(savedOf(again), savedOf(first), where);
      assertEquals(again.log.replyStyle, first.log.replyStyle, where);
      // 再送第三次也一樣（不會每送一次就多數一則）。
      const third = await chat({ ...o, facts: again.facts });
      assertEquals(savedOf(third), savedOf(first), where);
    }
  }
});

Deno.test("兩個請求讀到同一份舊存檔、較舊的請求比較晚寫：下一輪只會當她沒探過，不會憑空多出接穩或沒接穩，也不會多提醒", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER };
    // 第 2 句（她探了）與第 3 句同時進來，都讀到第 1 句留下的存檔。
    const t2 = answer("加啊 沒辣我吃不下", "真的 我手套都忘了帶");
    const t3 = [...t2, { role: "ai", text: HER_PROBE }, {
      role: "user",
      text: "我選妳",
    }] as PracticeTurn[];
    const stale = live(t2, { since: 9, recent: [true] });
    const second = await chat({
      mode,
      env,
      heat: 70,
      turns: t2,
      probe: stale,
      replies: [HER_PROBE],
      judge: JUDGE({ aiProbedThisTurn: true }),
    });
    assertEquals(second.probe?.since, 0);
    // 第 3 句讀到的還是舊的那一份（第 2 句還沒落帳）：紀錄不是上一則的，當她沒探過。
    const third = await chat({
      mode,
      env,
      heat: 70,
      turns: t3,
      probe: stale,
      judge: JUDGE({ testHandling: "passed" }),
    });
    assertEquals(third.status, 200);
    assertEquals(third.log.replyStyle.heatProbe, null, mode);
    assert(!third.her.includes(PROBE_ANSWER_LINE), mode);
    assert(judgeOf(third).includes("這一欄一律 none"), mode);
    assert(!third.her.includes("真的有由頭"), mode);
    // 較舊的（第 2 句）比較晚寫、蓋掉第 3 句寫的：第 4 句讀到第 2 句的那一份，一樣不是上一則的。
    const t4 = [...t3, { role: "ai", text: "很敢講" }, {
      role: "user",
      text: PLAIN,
    }] as PracticeTurn[];
    const fourth = await chat({
      mode,
      env,
      heat: 70,
      turns: t4,
      facts: second.facts,
      judge: JUDGE({ testHandling: "failed", connection: "neutral" }),
    });
    assertEquals(fourth.log.replyStyle.heatProbe, null, mode);
    assert(!fourth.her.includes(PROBE_ANSWER_LINE), mode);
    assert(!fourth.her.includes("真的有由頭"), mode);
    assertEquals(
      scoreOf(fourth),
      scoreOf(
        await chat({
          mode,
          env,
          heat: 70,
          turns: t4,
          facts: second.facts,
          judge: JUDGE({ connection: "neutral" }),
        }),
      ),
      mode,
    );
  }
});

Deno.test("存檔寫失敗、判定壞掉：照樣回覆；她這一則有沒有探沒留下來，下一輪就當沒探過（不知道就不算）", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER };
    const t1 = [OPENING[0]];
    const before = defaultFacts();
    // 存檔那一步寫失敗：這一輪照常回。
    const unwritten = await chat({
      mode,
      env,
      turns: t1,
      facts: before,
      replies: [HER_PROBE],
      judge: JUDGE({ aiProbedThisTurn: true }),
      fake: {
        rpc: { upsert_practice_relationship_thread: [{ error: "boom" }] },
      },
    });
    assertEquals(unwritten.status, 200);
    // 下一則讀到的還是舊存檔：不算他在回答。
    const t2 = answer("加啊 沒辣我吃不下");
    const next = await chat({
      mode,
      env,
      turns: t2,
      facts: before,
      judge: JUDGE({ testHandling: "passed" }),
    });
    assertEquals(next.log.replyStyle.heatProbe, null, mode);
    assert(!next.her.includes(PROBE_ANSWER_LINE), mode);
    assert(!String(next.temperature.reason).includes("小測試"), mode);
    // 判定壞掉（不是 JSON、少了那一格、那一格亂填）：當她沒探，since 照常往上數。
    for (
      const judge of [
        "抱歉我不太確定",
        JUDGE(),
        JUDGE({ aiProbedThisTurn: "yes" }),
      ]
    ) {
      const turns = said(PLAIN);
      const r = await chat({
        mode,
        env,
        turns,
        probe: live(turns, { since: 4 }),
        judge,
      });
      assertEquals(r.status, 200, judge);
      assertEquals(r.probe?.since, 5, judge);
      // 沒有判定結果的那一輪 log 記 null，不是 true。
      assertNotEquals(r.log.replyStyle.heatProbed, true, judge);
    }
    // 扣點失敗（整輪失敗）：不寫任何紀錄，「不要再考我」也不寫。
    const failed = await chat({
      mode,
      env,
      turns: answer("不要再考我了啦"),
      fake: { rpc: { commit_practice_chat_turn: [{ error: "boom" }] } },
    });
    assertNotEquals(failed.status, 200);
    assertEquals(failed.facts, undefined);
  }
});

Deno.test("換新的一場：她多久前探過接著數，不會一換場就能馬上再提醒；第一句重送不多數；換場後照常累計", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER };
    // 上一場的最後一份：她才剛探過（since 1）。
    const old = {
      recent: [true, true, true],
      since: 1,
      at: "oldkey",
      session: heatSessionKey("session-0"),
    };
    const t1 = [OPENING[0]];
    const first = await chat({ mode, env, heat: 70, turns: t1, probe: old });
    assertEquals(first.probe?.since, 2, mode);
    assertEquals(first.probe?.recent.length, 1, mode);
    assertEquals(first.probe?.before, undefined, mode);
    // 第一句重送：一樣是 2。
    const again = await chat({
      mode,
      env,
      heat: 70,
      turns: t1,
      facts: first.facts,
    });
    assertEquals(savedOf(again), savedOf(first), mode);
    // 第二句：接著數到 3；這時新手（間隔 5）不提醒。
    const t2 = said(PLAIN);
    const second = await chat({
      mode,
      env,
      heat: 70,
      turns: t2,
      facts: first.facts,
    });
    assertEquals(second.probe?.since, 3, mode);
    if (mode === "beginner") {
      assertEquals(second.log.replyStyle.heatProbe, null);
    }
    // 對照：沒有上一場的紀錄（全新的對話），第一句從最大值起算。
    const brandNew = await chat({ mode, env, heat: 70, turns: t1 });
    assertEquals(brandNew.probe?.since, SINCE_MAX, mode);
    // 只開回應（沒開提醒）也接著數：之後才打開提醒也不會馬上跳出來。
    const responseOnly = await chat({
      mode,
      env: RESPONSE,
      heat: 70,
      turns: t1,
      probe: old,
    });
    assertEquals(responseOnly.probe?.since, 2, mode);
  }
});

Deno.test("一連聊十句，每一輪都用上一輪真的存下來的紀錄：提醒之間至少隔著該隔的則數；她探了之後下一輪一定是先接他的話", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER };
    const gap = mode === "game" ? 3 : 5;
    let turns: PracticeTurn[] = [];
    let facts: Json = defaultFacts();
    let sinceProbe = 99, windows = 0, answers = 0;
    let probedLast = false;
    for (let i = 0; i < 10; i++) {
      turns = [
        ...turns,
        ...(i > 0 ? [{ role: "ai", text: "嗯嗯 這樣喔" } as PracticeTurn] : []),
        {
          role: "user",
          text: `後來我都改搭 ${i} 號公車了`,
        },
      ];
      const reminded: boolean = await chat({
        mode,
        env,
        heat: 70,
        turns,
        facts,
        judge: JUDGE(),
      })
        .then((r) => r.log.replyStyle.heatProbe === "window");
      // 有提醒的那一輪就當她真的探了。
      const r = await chat({
        mode,
        env,
        heat: 70,
        turns,
        facts,
        judge: JUDGE({ aiProbedThisTurn: reminded }),
      });
      assertEquals(r.status, 200);
      const kind = r.log.replyStyle.heatProbe;
      if (probedLast) {
        // 她上一則探了：這一輪要嘛先接他的話，要嘛她在防備等別的情況，總之不會再提醒。
        assertNotEquals(kind, "window", `${mode} 第 ${i + 1} 句`);
        if (kind === "answer") answers++;
      }
      if (kind === "window") {
        assert(
          sinceProbe >= gap,
          `${mode} 第 ${i + 1} 句：離上次探才 ${sinceProbe} 則`,
        );
        windows++;
      }
      sinceProbe = reminded ? 0 : sinceProbe + 1;
      probedLast = reminded;
      facts = r.facts;
    }
    assert(windows >= 1, `${mode} ${windows}`);
    assert(answers >= 1, `${mode} ${answers}`);
  }
});

// ── 守門 ──
Deno.test("她把新的標題或標籤講出來：擋下重寫（走原本的重寫，最多再一發，不多一種模型呼叫）；兩發都講就整輪失敗、不送出去；關著不攔", async () => {
  for (const mode of MODES) {
    const clean = await chat({ mode, env: RESPONSE });
    assertEquals(clean.calls.length, 2);
    for (
      const leak of [
        "你對他好奇的時候（你自己的好奇，不要說破）",
        "你对他好奇的时候",
        "careStyle(what she cares about): 愛吐槽",
        "我的 care style 就是這樣",
        "subtextContract 說不能講",
      ]
    ) {
      const where = `${mode} ${leak}`;
      const r = await chat({
        mode,
        env: RESPONSE,
        replies: [leak, "那也太慘"],
      });
      assertEquals(r.status, 200, where);
      assertEquals(r.body.reply, "那也太慘", where);
      // 她兩發（第一發被擋）＋判斷器一發。
      assertEquals(r.calls.length, 3, where);
      assertEquals(r.calls[1][0].content, r.calls[0][0].content, where);
      assertEquals(r.temperature, clean.temperature, where);
      const twice = await chat({ mode, env: RESPONSE, replies: [leak, leak] });
      assertEquals(twice.status, 500, where);
      assertEquals(twice.body.error, "practice_generation_failed", where);
      assertEquals(twice.calls.length, 2, where);
      assertEquals(twice.facts, undefined, where);
      assert(!JSON.stringify(twice.body).includes(leak), where);
      // 關著：這些字不是內部用字（她的指令裡沒有），照原本送出。
      // （簡體那一句關著時另有原本的繁體守門會處理，不在這裡比。）
      if (leak === "你对他好奇的时候") continue;
      const off = await chat({ mode, replies: [leak] });
      assertEquals(off.status, 200, where);
      assertEquals(off.body.reply, leak, where);
      assertEquals(off.calls.length, 2, where);
    }
    // 旁白移掉之後才接回來的標題、標籤：修補完再看一次，照樣擋。
    for (
      const leak of [
        "你對他好奇\n（笑）的時候（你自己的好奇）",
        "care\n（笑）Style 是這樣啦",
        "subtext\n（小聲）Contract",
        // 旁白裡有英數字：第一道比對時標籤被隔開，移掉旁白之後才接回來，靠修補完再看的那一次。
        "care\n（lol）Style 是這樣啦",
        "subtext\n（hmm 1）Contract",
      ]
    ) {
      const r = await chat({
        mode,
        env: RESPONSE,
        replies: [leak, "那也太慘"],
      });
      assertEquals(r.status, 200, `${mode} ${leak}`);
      assertEquals(r.body.reply, "那也太慘", `${mode} ${leak}`);
      assertEquals(r.calls.length, 3, `${mode} ${leak}`);
      const twice = await chat({ mode, env: RESPONSE, replies: [leak, leak] });
      assertEquals(twice.status, 500, `${mode} ${leak}`);
      assertEquals(twice.facts, undefined);
    }
    // 平常的話不誤擋。
    for (
      const fine of [
        "我比較 care 你怎麼想",
        "你的 style 蠻特別的",
        "好啦 不鬧了",
        "你自己那碗加不加辣",
      ]
    ) {
      const r = await chat({ mode, env: RESPONSE, replies: [fine] });
      assertEquals(r.body.reply, fine, `${mode} ${fine}`);
      assertEquals(r.calls.length, 2, `${mode} ${fine}`);
    }
  }
  // 他自己先講過那幾個字，她引用不算外洩。
  const quoted = await chat({
    env: RESPONSE,
    turns: said("我最近在看一個牌子叫 CareStyle"),
    replies: ["CareStyle？沒聽過欸"],
  });
  assertEquals(quoted.body.reply, "CareStyle？沒聽過欸");
});

Deno.test("模型呼叫次數：PR 7 沒有多任何一種呼叫，最壞還是她兩發＋判斷器一發（提醒、回答、停掉的每一種輪次）", async () => {
  for (const mode of MODES) {
    const env = { ...RESPONSE, ...REMINDER, ...SCORING };
    const CASES: [PracticeTurn[], Partial<ProbeState>, string][] = [
      [said(PLAIN), { since: 9 }, JUDGE()],
      [
        answer("加啊 沒辣我吃不下"),
        { since: 0 },
        JUDGE({ testHandling: "passed" }),
      ],
      [answer("不要再考我了啦"), { since: 0 }, JUDGE()],
      [answer("先等等 醫院打來了"), { since: 0 }, JUDGE()],
    ];
    for (const [turns, state, judge] of CASES) {
      const o = {
        mode,
        env,
        heat: 70,
        turns,
        judge,
        probe: live(turns, { recent: [true, true], ...state }),
      };
      assertEquals((await chat(o)).calls.length, 2);
      assertEquals(
        (await chat({ ...o, replies: ["careStyle", "那也太慘"] })).calls.length,
        3,
      );
      assertEquals(
        (await chat({ ...o, replies: ["careStyle", "careStyle"] })).calls
          .length,
        2,
      );
    }
  }
});

// ── log ──
Deno.test("log：只多三格（window／answer／null、布林、布林），沒有她的指令文字；沒有本輪回應方式的輪次不多任何一格", async () => {
  for (const mode of MODES) {
    const turns = said(PLAIN);
    const r = await chat({
      mode,
      env: { ...RESPONSE, ...REMINDER },
      heat: 70,
      turns,
      probe: live(turns, { recent: [true, true] }),
      judge: JUDGE({ aiProbedThisTurn: true }),
    });
    const style = r.log.replyStyle;
    assertEquals([style.heatProbe, style.heatProbed, style.heatProbeStopped], [
      "window",
      true,
      false,
    ]);
    const text = r.lines.join("\n");
    for (
      const hidden of [
        PROBE_GUIDE_TITLE,
        "由頭",
        "輕輕探",
        "careStyle",
        PROBE_ANSWER_LINE.slice(0, 12),
      ]
    ) {
      assert(!text.includes(hidden), `${mode} log 裡有「${hidden}」`);
    }
  }
});

// ── 主審第 1 輪：扣點之後的時間 ──
/**
 * 從扣點那一筆 RPC 送出，到 handler 回傳，花了幾毫秒（暖機後取中位數）。新手、agency 開、
 * 計分關；連續 `count` 則她的訊息，每則 499 個「☀」＋「甲」，最後他說 `him`。
 */
async function afterCommitMs(
  count: number,
  him: string,
  env: Record<string, string>,
): Promise<number> {
  const turns: PracticeTurn[] = [
    OPENING[0],
    ...Array.from({ length: count }, (): PracticeTurn => ({
      role: "ai",
      text: `${"☀".repeat(499)}甲`,
    })),
    { role: "user", text: him },
  ];
  const once = async () => {
    const fake = makeFake(
      {
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: "beginner",
          temperature_score: 50,
          familiarity_score: 30,
        }),
        thread: {
          profile_id: GIRL.beginner,
          practice_mode: "beginner",
          temperature_score: 50,
          familiarity_score: 30,
          recent_facts: defaultFacts(),
        },
        env: {
          PRACTICE_REPLY_STYLE_ENABLED: "true",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...env,
        },
        deepSeekReplies: ["那也太慘", JUDGE({ connection: "missed" })],
      } as Json,
    );
    let committed = 0;
    const calls = fake.state.rpcCalls;
    const push = calls.push.bind(calls);
    calls.push = (...items) => {
      if (items.some((c) => c.fn === "commit_practice_chat_turn")) {
        committed = performance.now();
      }
      return push(...items);
    };
    const [response] = await quiet(() =>
      fake.handler(makeRequest(chatBody({
        practiceMode: "beginner",
        turns,
        profileId: GIRL.beginner,
        visiblePracticeThreadId: "thread-visible-1",
        temperatureScore: 50,
        familiarityScore: 30,
      })))
    );
    const done = performance.now();
    await response.text();
    assertEquals(response.status, 200);
    assert(committed > 0, "沒有走到扣點");
    return done - committed;
  };
  for (let i = 0; i < 2; i++) await once();
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) samples.push(await once());
  return samples.sort((x, y) => x - y)[2];
}

Deno.test("主審第 1 輪的形狀（她連續 1／40／120 則，每則 499 個「☀」＋「甲」）：只開回應時，扣點之後不會比關著慢一截；他真的在拒答的那一句也很快", async () => {
  // 主審量到的（暖機後七次中位數）：120 則時基準 19 ms、改之前的 PR 7 100 ms（40 則是
  // 7 ms 對 35 ms）。慢在兩處：不管他說什麼，都先把她前面每一則拿去認「是不是在問他」；而
  // 認的那一支剝句尾裝飾的寫法是平方級。現在先看他這一句，不是拒答就不讀她的；剝句尾也改成
  // 從尾端一個字一個字剝。門檻寫得很寬（關著的兩倍再加 40 ms），只擋「又慢回一截」，不擋
  // 機器抖動。
  const report: string[] = [];
  for (const count of [1, 40, 120]) {
    const off = await afterCommitMs(count, "好啊來吃", {});
    const on = await afterCommitMs(count, "好啊來吃", RESPONSE);
    const declined = await afterCommitMs(count, "這個我不想講", RESPONSE);
    report.push(
      `${count} 則：關 ${off.toFixed(1)}／開 ${on.toFixed(1)}／開＋拒答 ${
        declined.toFixed(1)
      } ms`,
    );
    assert(on < off * 2 + 40, `${count} 則：關 ${off} ms、開 ${on} ms`);
    // 他真的說不想講：這時才讀她前面那幾則，也要在合理時間內（改之前 120 則約 100 ms）。
    assert(declined < off * 2 + 60, `${count} 則拒答：${declined} ms`);
  }
  console.log(`扣點之後到回傳：${report.join("；")}`);
});

// ── 主審第 1 輪：提示與拆解卡也要擋新的標題與標籤 ──
/** Game 的提示與拆解卡各有自己的必填內容；用各自過得了的那一份當底。 */
const hintJson = (mode: Mode, o: Record<string, string> = {}) =>
  validHintJson({
    ...(mode === "game"
      ? {
        coaching:
          "Game 心法：她主動提到想喝咖啡，現在只有話題還沒有時間窗口。速約任務：問她是想醒腦還是放空，因為先讓她補感受，再看是否出現邀約窗口。",
      }
      : {}),
    ...o,
  });
const debriefJson = (mode: Mode, o: Record<string, unknown> = {}) =>
  validDebriefJson({
    ...(mode === "game"
      ? {
        gameBreakdown: {
          phaseReached: "下班散步仍在熟悉階段",
          missedVariable: "還缺散步話題的具體畫面",
          failureState: "下班話題仍停在表面，還沒補具體散步畫面。",
          nextFirstLine: "妳下班後想散步放空，通常最常走哪一段？",
          inviteDirection: "先問她散步最常走哪段，等她多分享再丟低壓短約。",
        },
      }
      : {}),
    ...o,
  });
const LEAKS = [
  "你對他好奇的時候",
  "你对他好奇的时候",
  "careStyle",
  "subtextContract",
];

async function side(
  kind: "hint" | "debrief",
  mode: Mode,
  env: Record<string, string>,
  replies: string[],
  turns?: PracticeTurn[],
) {
  const [{ state, response, json }, lines] = await quiet(() =>
    run(
      {
        ledger: ledger({
          practice_mode: mode,
          ai_count: 1,
          charged: true,
          temperature_score: 30,
          familiarity_score: 0,
        }),
        env: {
          PRACTICE_REPLY_STYLE_ENABLED: "true",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...env,
        },
        claudeReplies: replies,
      } as Json,
      (kind === "hint" ? hintBody : debriefBody)({
        practiceMode: mode,
        ...(turns ? { turns } : {}),
        ...(mode === "game" ? { profileId: GIRL.game } : {}),
      }),
    )
  ) as [Json, string[]];
  return {
    status: response.status as number,
    body: JSON.stringify(json),
    calls: state.claudeCalls.length as number,
    lines,
  };
}

Deno.test("提示：模型把新的標題或 careStyle／subtextContract 寫進教練點評或可貼回覆——開著不會送出去（走提示原本的重寫，不多一種模型呼叫）；關著照舊；他自己講過的字照舊可以引用", async () => {
  for (const mode of MODES) {
    const clean = await side("hint", mode, RESPONSE, [hintJson(mode)]);
    assertEquals(clean.status, 200, clean.body);
    for (const leak of LEAKS) {
      for (
        const field of [
          {
            coaching: mode === "game"
              ? `Game 心法：她在${leak}主動提到想喝咖啡，現在只有話題還沒有時間窗口。速約任務：問她是想醒腦還是放空，因為先讓她補感受，再看是否出現邀約窗口。`
              : `她在${leak}主動說突然想喝咖啡；先用醒腦或放空二選一接她的狀態，再沿她的答案分享。`,
          },
          { warmUp: `${leak} 聽起來這杯咖啡有任務，是想醒腦還是想放空？` },
        ]
      ) {
        const where = `${mode} ${leak} ${Object.keys(field)[0]}`;
        const bad = hintJson(mode, field as never);
        // 第一發洩漏、第二發正常：送出的是乾淨的那一份。
        const fixed = await side("hint", mode, RESPONSE, [
          bad,
          hintJson(mode),
        ]);
        assert(!fixed.body.includes(leak), `${where} ${fixed.body}`);
        // 每一發都洩漏：不管最後走到哪一條退路，那幾個字都不會出現在回應裡。
        const always = await side(
          "hint",
          mode,
          RESPONSE,
          Array.from({ length: 8 }, () => bad),
        );
        assert(!always.body.includes(leak), `${where} ${always.body}`);
        // 不多一種呼叫：最壞的發數跟「別種內部標籤外洩」（基準就會擋的 testStyle）一樣。
        const known = await side(
          "hint",
          mode,
          RESPONSE,
          Array.from(
            { length: 8 },
            () =>
              hintJson(
                mode,
                Object.fromEntries(
                  Object.entries(field).map(([k, v]) => [
                    k,
                    v.replace(leak, "testStyle"),
                  ]),
                ),
              ),
          ),
        );
        assertEquals(always.calls, known.calls, where);
        assertEquals(always.status, known.status, where);
        // 關著：這幾個字不是內部用字，跟基準一樣照送（簡體那一句關著時另有繁體守門）。
        if (leak !== "你对他好奇的时候") {
          const off = await side("hint", mode, {}, [bad]);
          assertEquals(off.status, 200, where);
          assert(off.body.includes(leak), `${where} ${off.body}`);
          assertEquals(off.calls, 1, `${where} ${off.body}`);
        }
      }
    }
  }
  // 引用豁免：他自己打過那個字，教練可以引用。
  const quoted = await side(
    "hint",
    "beginner",
    RESPONSE,
    [
      validHintJson({
        coaching:
          "你提到 CareStyle 這個牌子，她主動說突然想喝咖啡；先用醒腦或放空二選一接她的狀態，再聊那個牌子。",
      }),
    ],
    [
      { role: "user", text: "我最近在看一個牌子叫 CareStyle" },
      { role: "ai", text: "我今天突然很想喝咖啡" },
    ],
  );
  assertEquals(quoted.status, 200, quoted.body);
  assert(quoted.body.includes("CareStyle"), quoted.body);
  assertEquals(quoted.calls, 1);
});

Deno.test("拆解卡：模型把新的標題或 careStyle／subtextContract 寫進總結或建議句——開著不會送出去（走拆解卡原本的重寫與保底卡，不多一種模型呼叫）；關著照舊；一般模式開著也照舊", async () => {
  for (const mode of MODES) {
    const clean = await side("debrief", mode, RESPONSE, [debriefJson(mode)]);
    assertEquals(clean.status, 200, clean.body);
    for (const leak of LEAKS) {
      for (
        const field of [
          { summary: `你說今天忙到剛下班，她在${leak}接著分享只想散步放空。` },
          { suggestedLine: `${leak} 下班後散步很療癒，妳最常走哪一段？` },
        ]
      ) {
        const where = `${mode} ${leak} ${Object.keys(field)[0]}`;
        const bad = debriefJson(mode, field);
        const fixed = await side("debrief", mode, RESPONSE, [
          bad,
          debriefJson(mode),
        ]);
        assert(!fixed.body.includes(leak), `${where} ${fixed.body}`);
        const always = await side(
          "debrief",
          mode,
          RESPONSE,
          Array.from({ length: 8 }, () => bad),
        );
        assert(!always.body.includes(leak), `${where} ${always.body}`);
        const known = await side(
          "debrief",
          mode,
          RESPONSE,
          Array.from(
            { length: 8 },
            () =>
              debriefJson(
                mode,
                Object.fromEntries(
                  Object.entries(field).map(([k, v]) => [
                    k,
                    v.replace(leak, "testStyle"),
                  ]),
                ),
              ),
          ),
        );
        assertEquals(always.calls, known.calls, where);
        assertEquals(always.status, known.status, where);
        if (leak !== "你对他好奇的时候") {
          const off = await side("debrief", mode, {}, [bad]);
          assertEquals(off.status, 200, where);
          assert(off.body.includes(leak), `${where} ${off.body}`);
          assertEquals(off.calls, 1, where);
          // 一般模式：開著也不帶這一組（這個功能不給一般模式），跟關著一樣。
          const standardOn = await side("debrief", "standard", RESPONSE, [bad]);
          const standardOff = await side("debrief", "standard", {}, [bad]);
          assertEquals(standardOn.body, standardOff.body, where);
          assertEquals(standardOn.calls, standardOff.calls, where);
        }
      }
    }
  }
});
