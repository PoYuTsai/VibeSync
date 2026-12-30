// 升溫改版 PR 4（PRACTICE_HEAT_RESPONSE）：溫度真的影響她怎麼回。
//
// 從 handler 進，看她收到的字、回應、寫進資料庫的紀錄與 log。規則本身在
// `heat_response_test.ts`、接進指令在 `heat_response_plan_test.ts`；這裡守的是接線：開關
// 三種狀態與三支開關各自獨立、守門、存檔的讀寫、同一則重送、兩個請求同時進來、落帳失敗，
// 以及開關一關一開。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import { chatBody, ledger, run } from "./handler_test_fake.ts";
import {
  BIG_NEWS_LINE,
  HEAT_FEELING_TITLE,
  heatSessionKey,
  heatTurnKeys,
  type ProbeState,
} from "./heat_response.ts";
import { QUIET_TURN_REASON } from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";

type Mode = "beginner" | "game" | "standard";
// deno-lint-ignore no-explicit-any
type Json = any;

const RESPONSE = { PRACTICE_HEAT_RESPONSE: "true" };
const SCORING = { PRACTICE_HEAT_SCORING: "true" };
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
const moveOf = (r: Chat) => r.log.replyStyle?.heatMove ?? null;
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

/** 找一句在這個模式、這個溫度下會擲中的平常話（決定性：同一句每次都擲中）。 */
async function findMove(mode: Mode, want?: "share" | "ask") {
  for (let i = 0; i < 200; i++) {
    const say = `後來我都改搭 ${i} 號公車了`;
    const turns = said(say);
    const r = await chat({
      mode,
      turns,
      env: RESPONSE,
      probe: live(turns),
    });
    assertEquals(r.status, 200, JSON.stringify(r.body));
    const move = moveOf(r);
    if (move && (!want || move === want)) return { say, turns, move, first: r };
  }
  throw new Error(`找不到會擲中的句子：${mode}`);
}

// ── 開關 ──
Deno.test("開關三種狀態：true＝全部、test＝只有測試帳號、沒設／off／亂填＝關，她收到的字與回應跟沒設一模一樣", async () => {
  for (const mode of MODES) {
    const base = await chat({ mode });
    assert(!base.her.includes(HEAT_FEELING_TITLE));
    assertEquals("probe" in base.facts.replyStyle, false);
    for (const value of ["off", "false", "TRUE", "1", "on", "", " true"]) {
      const r = await chat({ mode, env: { PRACTICE_HEAT_RESPONSE: value } });
      assertEquals(
        [r.calls, r.body, r.rpc, r.log],
        [base.calls, base.body, base.rpc, base.log],
        `${mode} ${JSON.stringify(value)}`,
      );
    }
    const on = await chat({ mode, env: RESPONSE });
    assert(on.her.includes(`${HEAT_FEELING_TITLE}（投入度 90/100`), mode);
    assertEquals(on.log.replyStyle.heatLane, 3);
    assertEquals("heatLane" in base.log.replyStyle, false);
    assertEquals("heatMove" in base.log.replyStyle, false);
    // test：一般帳號照舊，測試帳號才有。
    const testFlag = { PRACTICE_HEAT_RESPONSE: "test" };
    const stranger = await chat({ mode, env: testFlag });
    assertEquals(
      [stranger.calls, stranger.body, stranger.rpc, stranger.log],
      [base.calls, base.body, base.rpc, base.log],
    );
    const tester = await chat({ mode, env: testFlag, email: TEST_EMAILS[0] });
    assert(tester.her.includes(HEAT_FEELING_TITLE), mode);
  }
});

Deno.test("「她有自己的主見」沒開、只觀察、或回覆風格沒開：設了回應開關也不生效／只換好感那幾行", async () => {
  for (const mode of MODES) {
    for (
      const agency of [
        {},
        { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "shadow" },
        { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "off" },
      ] as Record<string, string>[]
    ) {
      const bare = { PRACTICE_REPLY_STYLE_ENABLED: "true", ...agency };
      const base = await chat({ mode, bareEnv: bare });
      const on = await chat({ mode, bareEnv: { ...bare, ...RESPONSE } });
      assertEquals(
        [on.calls, on.body, on.rpc, on.log],
        [base.calls, base.body, base.rpc, base.log],
        `${mode} ${JSON.stringify(agency)}`,
      );
    }
    // 回覆風格沒開（沒有本輪回應方式）：好感照寫，但沒有擲骰；紀錄照寫（PR 5 起，這種輪次
    // 也要推進「明確拒絕過」「還在意」那幾格），裡面不會有「多說過」。
    const noStyle = { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" };
    const r = await chat({ mode, bareEnv: { ...noStyle, ...RESPONSE } });
    assertEquals(r.status, 200);
    assert(r.her.includes(HEAT_FEELING_TITLE));
    assertEquals(r.log.replyStyle, null);
    assertEquals(r.facts.replyStyle.probe.moved, undefined);
    assertEquals(r.facts.replyStyle.recentActs, []);
  }
});

Deno.test("三支開關各自獨立：只開回應＝分數跟今天一樣；只開計分＝她收到的字跟今天一樣；都開也能跑", async () => {
  for (const mode of MODES) {
    for (const heat of [45, 70, 90]) {
      const at = { mode, heat };
      const base = await chat(at);
      const response = await chat({ ...at, env: RESPONSE });
      const scoring = await chat({ ...at, env: SCORING });
      const both = await chat({ ...at, env: { ...RESPONSE, ...SCORING } });
      for (const r of [base, response, scoring, both]) {
        assertEquals(r.status, 200, JSON.stringify(r.body));
      }
      const where = `${mode} ${heat}`;
      // 只開回應：加減分、寫進資料庫的分數都跟今天一樣（不會越熱越難升）。判斷器讀到的說明
      // 從 PR 7 起跟著這支開關換（`heat_probe_handler_test.ts` 守），對話那一則不變。
      assertEquals(response.temperature, base.temperature, where);
      assertEquals(response.written, base.written, where);
      assertNotEquals(response.calls[1][0], base.calls[1][0], where);
      assertEquals(response.calls[1].slice(1), base.calls[1].slice(1), where);
      assertEquals("heatScoring" in response.log, false);
      assertNotEquals(response.her, base.her);
      // 只開計分：沒有好感那一行、沒有升溫紀錄。
      assert(!scoring.her.includes(HEAT_FEELING_TITLE), where);
      assertEquals(scoring.facts.replyStyle.probe, undefined, where);
      assertEquals("heatLane" in scoring.log.replyStyle, false);
      // 都開：分數跟只開計分一樣，她收到的好感跟只開回應一樣。
      assertEquals(both.temperature, scoring.temperature, where);
      assertEquals(both.written, scoring.written, where);
      assert(both.her.includes(HEAT_FEELING_TITLE), where);
      assertEquals(both.log.heatScoring, true);
      assertEquals(
        both.log.replyStyle.heatLane,
        response.log.replyStyle.heatLane,
      );
      assert(both.probe && response.probe);
    }
  }
});

Deno.test("一般模式開著什麼都不變：她收到的字、回應、資料庫、log 跟只開「她有自己的主見」一模一樣", async () => {
  const PRESSED: PracticeTurn[] = [
    { role: "user", text: "妳住哪" },
    { role: "ai", text: "住哪我不想講欸" },
    { role: "user", text: "講一下啦 哪一區" },
  ];
  for (
    const turns of [
      said(PLAIN),
      PRESSED,
      said("剛買了幾杯咖啡"),
      said(PLAIN, "昨天我爸住院了"),
      said("妳那杯哪間的"),
    ]
  ) {
    for (const style of ["true", "off"]) {
      const bare = {
        PRACTICE_REPLY_STYLE_ENABLED: style,
        PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      };
      const base = await chat({ mode: "standard", turns, bareEnv: bare });
      const on = await chat({
        mode: "standard",
        turns,
        bareEnv: { ...bare, ...RESPONSE },
        probe: live(turns),
      });
      const basedOnSameStore = await chat({
        mode: "standard",
        turns,
        bareEnv: bare,
        probe: live(turns),
      });
      assertEquals(on.status, 200);
      assertEquals(
        [on.calls, on.body, on.rpc, on.log],
        [
          basedOnSameStore.calls,
          basedOnSameStore.body,
          basedOnSameStore.rpc,
          basedOnSameStore.log,
        ],
        JSON.stringify(turns.at(-1)),
      );
      assert(!on.her.includes(HEAT_FEELING_TITLE));
      assertEquals(base.status, 200);
    }
  }
});

Deno.test("主審第 1 輪的例子：一般模式「剛買了幾杯咖啡」、開著只留第一則問句的設定，模型回兩行——開著仍是一則，跟關著一樣", async () => {
  const turns = said("剛買了幾杯咖啡");
  for (const style of ["true", "off"]) {
    const bare = {
      PRACTICE_REPLY_STYLE_ENABLED: style,
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      PRACTICE_AGENCY_SHAPE_EXPERIMENT: "truncate",
    };
    const replies = ["有我的嗎？\n我剛好想喝"];
    const base = await chat({
      mode: "standard",
      turns,
      bareEnv: bare,
      replies,
    });
    const on = await chat({
      mode: "standard",
      turns,
      bareEnv: { ...bare, ...RESPONSE },
      replies,
    });
    assertEquals(base.body.reply, "有我的嗎？", style);
    assertEquals(on.body.reply, "有我的嗎？", style);
    assertEquals(
      [on.calls, on.body, on.rpc, on.log],
      [base.calls, base.body, base.rpc, base.log],
      style,
    );
  }
});

// ── 守門 ──
Deno.test("她講出好感那一行的標題或分數：擋下重寫，走原本的重寫（最多再一發），不多一種模型呼叫；關著不攔標題", async () => {
  for (const mode of MODES) {
    const clean = await chat({ mode, env: RESPONSE });
    assertEquals(clean.calls.length, 2);
    for (
      const leak of [
        "聊到現在，你對他的好感還不錯",
        "聊到现在，你对他的好感",
        "我的投入度 90/100",
      ]
    ) {
      const r = await chat({
        mode,
        env: RESPONSE,
        replies: [leak, "那也太慘"],
      });
      assertEquals(r.status, 200, `${mode} ${leak}`);
      assertEquals(r.body.reply, "那也太慘", `${mode} ${leak}`);
      // 她兩發（第一發被擋）＋判斷器一發：比平常多一發，跟今天其他守門重寫一樣。
      assertEquals(r.calls.length, 3, `${mode} ${leak}`);
      // 重寫那一發收到的指令跟第一發一樣（同一份 plan，不會換形狀）。
      assertEquals(r.calls[1][0].content, r.calls[0][0].content);
      assert(
        r.lines.some((x) => x.includes("chat_internal_label_leak")),
        `${mode} ${leak}`,
      );
      assertEquals(r.temperature, clean.temperature);
      assertEquals(r.probe, clean.probe);
    }
    // 兩發都講出來：照原本的整輪失敗，不會把那句話送出去，也不會打第三發。
    const twice = await chat({
      mode,
      env: RESPONSE,
      replies: ["聊到現在，你對他的好感很高", "聊到現在，你對他的好感很高"],
    });
    assertEquals(twice.status, 500);
    assertEquals(twice.body.error, "practice_generation_failed");
    assertEquals(twice.calls.length, 2);
    assertEquals(twice.facts, undefined);
    // 關著：標題不是內部用字（她的指令裡沒有那一行），照原本送出；分數形本來就攔。
    const off = await chat({ mode, replies: ["聊到現在，你對他的好感還不錯"] });
    assertEquals(off.status, 200);
    assertEquals(off.body.reply, "聊到現在，你對他的好感還不錯");
    assertEquals(off.calls.length, 2);
    const score = await chat({
      mode,
      replies: ["我的投入度 90/100", "那也太慘"],
    });
    assertEquals(score.body.reply, "那也太慘");
    assertEquals(score.calls.length, 3);
  }
  // 他自己先講過那幾個字，她引用不算外洩（原本的豁免）。
  const quoted = await chat({
    env: RESPONSE,
    turns: said("聊到現在，你對他的好感 這句話好像歌詞"),
    replies: ["聊到現在，你對他的好感？哪首歌"],
  });
  assertEquals(quoted.body.reply, "聊到現在，你對他的好感？哪首歌");
});

Deno.test("主審第 1 輪的例子：標題中間夾著旁白（旁白移掉之後才接回來）——修補完再看一次，擋下重寫，不會送出去", async () => {
  const SPLIT = "聊到現在，\n（微笑）你對他的好感：很有好感，平常很喜歡跟他聊";
  for (const mode of MODES) {
    for (const style of ["true", "off"]) {
      const bare = {
        PRACTICE_REPLY_STYLE_ENABLED: style,
        PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      };
      const where = `${mode} style=${style}`;
      // 第一發夾旁白、第二發正常：送出第二發；她兩發＋判斷器一發，沒有第三發。
      const r = await chat({
        mode,
        bareEnv: { ...bare, ...RESPONSE },
        replies: [SPLIT, "那也太慘"],
      });
      assertEquals(r.status, 200, where);
      assertEquals(r.body.reply, "那也太慘", where);
      assertEquals(r.calls.length, 3, where);
      assertEquals(r.calls[1][0].content, r.calls[0][0].content, where);
      assert(
        r.lines.some((x) => x.includes("chat_internal_label_leak")),
        where,
      );
      // 兩發都這樣：整輪失敗，不送出去、不扣點、不寫紀錄，也不打第三發。
      const twice = await chat({
        mode,
        bareEnv: { ...bare, ...RESPONSE },
        replies: [SPLIT, SPLIT],
      });
      assertEquals(twice.status, 500, where);
      assertEquals(twice.body.error, "practice_generation_failed", where);
      assertEquals(twice.calls.length, 2, where);
      assertEquals(twice.facts, undefined, where);
      assert(!JSON.stringify(twice.body).includes("好感"), where);
      assertEquals(
        twice.rpc.some((c: Json) => c.fn === "commit_practice_chat_turn"),
        false,
        where,
      );
      // 關著：跟今天一樣（旁白照原本的方式處理，標題不是內部用字）。
      const off = await chat({ mode, bareEnv: bare, replies: [SPLIT] });
      const offAgain = await chat({ mode, bareEnv: bare, replies: [SPLIT] });
      assertEquals(off.status, 200, where);
      assertEquals(off.calls.length, 2, where);
      assertEquals(off.body, offAgain.body);
    }
  }
  // 他自己先講過那幾個字：修補完再看的那一次也照原本的豁免。
  const quoted = await chat({
    env: RESPONSE,
    turns: said("聊到現在，你對他的好感 這句話好像歌詞"),
    replies: ["聊到現在，\n（笑）你對他的好感？哪首歌"],
  });
  assertEquals(quoted.status, 200);
  assertEquals(quoted.calls.length, 2);
});

// ── 存檔 ──
Deno.test("升溫紀錄：開著每一輪寫進 replyStyle.probe（這一句有沒有升溫、有沒有多說、是哪一則、哪一場）；關著不讀不寫", async () => {
  for (const mode of MODES) {
    const turns = said(PLAIN);
    const keys = heatTurnKeys(turns);
    const rose = await chat({ mode, turns, env: RESPONSE });
    assert(rose.temperature.delta > 0);
    // 這是他的第二句、存檔裡還沒有紀錄：前一句有沒有升溫不知道，當作沒有。
    assertEquals(rose.probe, {
      recent: [false, true],
      since: 9,
      at: keys.now!,
      session: heatSessionKey(SESSION_ID),
    });
    // 沒升溫的一句。
    const flat = await chat({
      mode,
      turns,
      env: RESPONSE,
      judge: JUDGE({ connection: "neutral" }),
    });
    assertEquals(flat.temperature.delta, 0);
    assertEquals(flat.probe?.recent, [false, false]);
    // 接著上一輪的紀錄往下寫；其他欄位（她做過的動作、別的功能的 key）照舊。
    const next = said(PLAIN, "我室友又把我的牛奶喝光");
    const second = await chat({
      mode,
      turns: next,
      env: RESPONSE,
      facts: { ...flat.facts, futureFeature: { keep: 1 } },
    });
    assertEquals(second.probe?.recent, [false, false, true]);
    assertEquals(second.probe?.at, heatTurnKeys(next).now);
    assertEquals(second.probe?.before, {
      recent: [false, false],
      since: 9,
      at: keys.now!,
      session: heatSessionKey(SESSION_ID),
    });
    assertEquals(second.facts.futureFeature, { keep: 1 });
    assertEquals(second.facts.replyStyle.recentActs.length, 2);
    // 已經 100 度、接得好：分數不動也算升溫；她起了防備就不算。
    const full = await chat({ mode, heat: 100, turns, env: RESPONSE });
    assertEquals(full.temperature.delta, 0);
    assertEquals(full.probe?.recent, [false, true]);
    const wary = await chat({
      mode,
      heat: 100,
      turns,
      env: RESPONSE,
      judge: JUDGE({ partnerMood: "guarded" }),
    });
    assertEquals(wary.probe?.recent, [false, false]);

    // 關著：存檔裡有紀錄也不讀（她收到的字跟沒有紀錄時一樣）、寫回去的 replyStyle 沒有那一格。
    const stored = { ...rose.facts };
    const { probe: _probe, ...withoutProbe } = stored.replyStyle;
    const off = await chat({ mode, turns: next, facts: stored });
    const never = await chat({
      mode,
      turns: next,
      facts: { ...stored, replyStyle: withoutProbe },
    });
    assertEquals(off.calls, never.calls);
    assertEquals(off.body, never.body);
    assertEquals(off.facts.replyStyle, never.facts.replyStyle);
    assertEquals("probe" in off.facts.replyStyle, false);
  }
});

Deno.test("存檔讀不懂（壞值、舊格式、整列讀不到、換了角色）：照樣回覆，只是這一輪不多說；紀錄重新寫起", async () => {
  for (const mode of MODES) {
    const { turns } = await findMove(mode);
    for (
      const probe of [
        null,
        "x",
        7,
        [],
        {},
        { recent: "no", since: 1 },
        { recent: [true], since: 99 },
        { recent: [true, true, true, true], since: 1 },
        // 舊格式：沒有記是哪一則。
        { recent: [true], since: 3 },
        { recent: [true], since: 3, at: 12, session: {} },
      ]
    ) {
      const r = await chat({ mode, turns, env: RESPONSE, probe });
      assertEquals(r.status, 200, JSON.stringify(probe));
      assertEquals(moveOf(r), null, JSON.stringify(probe));
      assertEquals(r.probe?.at, heatTurnKeys(turns).now);
      assert(r.her.includes(HEAT_FEELING_TITLE));
    }
    // 整份 replyStyle 壞掉、整列讀不到、這段對話還沒有列。
    for (
      const fake of [
        { facts: { source: "practice_chat", replyStyle: "broken" } },
        { fake: { threadError: "boom" } },
        { thread: null },
      ]
    ) {
      const r = await chat({ mode, turns, env: RESPONSE, ...fake } as never);
      assertEquals(r.status, 200, JSON.stringify(fake));
      assertEquals(moveOf(r), null, JSON.stringify(fake));
    }
    // 換了角色：別人的紀錄不帶過來。
    const other = await chat({
      mode,
      turns,
      env: RESPONSE,
      thread: {
        profile_id: "practice_girl_050",
        practice_mode: mode,
        temperature_score: 90,
        familiarity_score: 40,
        recent_facts: defaultFacts(live(turns)),
      },
    });
    assertEquals(other.status, 200);
    assertEquals(moveOf(other), null);
  }
});

// ── 同一則重送、兩個請求同時進來、落帳失敗 ──
Deno.test("同一則重送：她收到的指令跟第一次一字不差、寫回去的紀錄也一樣；下一則不會連著多說", async () => {
  for (const mode of MODES) {
    const { turns, move, first } = await findMove(mode);
    assertEquals(first.probe?.moved, true);
    // 第一次已經寫進存檔，同一則再送一次（App 重試）。
    const again = await chat({
      mode,
      turns,
      env: RESPONSE,
      facts: first.facts,
    });
    assertEquals(moveOf(again), move);
    assertEquals(again.calls[0], first.calls[0]);
    assertEquals(again.probe, first.probe);
    // 再送第三次（讀到的是第二次寫的）：還是一樣。
    const third = await chat({
      mode,
      turns,
      env: RESPONSE,
      facts: again.facts,
    });
    assertEquals(third.calls[0], first.calls[0]);
    assertEquals(third.probe, first.probe);
    // 下一則：不管接哪一句都不擲（上一輪多說過）。
    for (let i = 0; i < 30; i++) {
      const next = [...turns, { role: "ai", text: "嗯嗯 這樣喔" }, {
        role: "user",
        text: `後來我都改搭 ${i} 號公車了`,
      }] as PracticeTurn[];
      const r = await chat({
        mode,
        turns: next,
        env: RESPONSE,
        facts: first.facts,
      });
      assertEquals(moveOf(r), null, `${mode} ${i}`);
      assertEquals(r.probe?.moved, undefined);
    }
  }
});

Deno.test("兩個請求同時進來：讀到同一份舊存檔，也不會比一個一個來多說", async () => {
  for (const mode of MODES) {
    const { say, turns, move, first } = await findMove(mode);
    const stale = defaultFacts(live(turns));
    // 同一則的兩個請求都讀到寫入以前的存檔：擲出來一樣、寫的也一樣（誰後寫都沒差）。
    const twin = await chat({ mode, turns, env: RESPONSE, facts: stale });
    assertEquals(moveOf(twin), move);
    assertEquals(twin.calls[0], first.calls[0]);
    assertEquals(twin.probe, first.probe);
    // 下一則搶在這一則落帳以前就進來（讀到的還是上一則以前的存檔）：不知道這一則有沒有
    // 多說，所以不擲。試 40 句都一樣。
    let wouldHaveRolled = 0;
    for (let i = 0; i < 40; i++) {
      const next = [...turns, { role: "ai", text: "嗯嗯 這樣喔" }, {
        role: "user",
        text: `後來我都改搭 ${i} 號公車了`,
      }] as PracticeTurn[];
      const early = await chat({
        mode,
        turns: next,
        env: RESPONSE,
        facts: stale,
      });
      assertEquals(moveOf(early), null, `${mode} ${say} → ${i}`);
      // 它寫回去的紀錄：中間漏的那一則當作沒升溫，也不會被當成「上一則留下的」。
      assertEquals(early.probe?.recent, [true, false, true]);
      // 對照：如果上一則沒多說、而且有好好落帳，這一句本來有機會擲。
      const orderly = await chat({
        mode,
        turns: next,
        env: RESPONSE,
        probe: live(next),
      });
      if (moveOf(orderly)) wouldHaveRolled++;
    }
    assert(wouldHaveRolled > 0, mode);
    // 舊的那一則在新的一則之後才落帳（順序顛倒）：再下一則一樣不擲。
    const next = said(say, "我室友又把我的牛奶喝光");
    const later = [...next, { role: "ai", text: "哈哈" }, {
      role: "user",
      text: "後來我都改搭 3 號公車了",
    }] as PracticeTurn[];
    const reordered = await chat({
      mode,
      turns: later,
      env: RESPONSE,
      facts: first.facts,
    });
    assertEquals(moveOf(reordered), null);
  }
});

Deno.test("落帳失敗：扣點沒成功就不寫紀錄，重送跟第一次一樣；紀錄沒寫成，下一則只會少說、不會多說", async () => {
  for (const mode of MODES) {
    const { turns, move, first } = await findMove(mode);
    // 扣點那一步失敗：整輪失敗，不寫升溫紀錄；重送（存檔沒變）擲出來跟原本一樣。
    const failed = await chat({
      mode,
      turns,
      env: RESPONSE,
      probe: live(turns),
      fake: {
        rpc: { commit_practice_chat_turn: [{ error: "boom" }] },
      },
    });
    assertNotEquals(failed.status, 200);
    assertEquals(failed.facts, undefined);
    const retry = await chat({
      mode,
      turns,
      env: RESPONSE,
      probe: live(turns),
    });
    assertEquals(moveOf(retry), move);
    assertEquals(retry.calls[0], first.calls[0]);
    // 升溫紀錄那一步寫失敗（原本就不擋回覆）：這一輪照常回。
    const unwritten = await chat({
      mode,
      turns,
      env: RESPONSE,
      probe: live(turns),
      fake: {
        rpc: {
          upsert_practice_relationship_thread: [{ error: "boom" }],
        },
      },
    });
    assertEquals(unwritten.status, 200);
    assertEquals(moveOf(unwritten), move);
    // 下一則讀到的還是舊存檔：不擲。
    const next = [...turns, { role: "ai", text: "嗯嗯 這樣喔" }, {
      role: "user",
      text: "後來我都改點無糖拿鐵了",
    }] as PracticeTurn[];
    for (let i = 0; i < 20; i++) {
      const after = [...next.slice(0, -1), {
        role: "user",
        text: `後來我都改搭 ${i} 號公車了`,
      }] as PracticeTurn[];
      const r = await chat({
        mode,
        turns: after,
        env: RESPONSE,
        probe: live(turns),
      });
      assertEquals(moveOf(r), null, `${mode} ${i}`);
    }
    // 判斷器回的不是 JSON：分數照原本的保底判定（這裡是 0 分），這一輪**照樣寫紀錄**，
    // 記成沒升溫；有沒有多說照實記。回應的分數跟關著時一樣。
    const noJudge = await chat({
      mode,
      turns,
      env: RESPONSE,
      probe: live(turns),
      judge: "不是 JSON",
    });
    const noJudgeOff = await chat({ mode, turns, judge: "不是 JSON" });
    assertEquals(noJudge.status, 200);
    assertEquals(noJudge.status, noJudgeOff.status);
    assertEquals(noJudge.temperature, noJudgeOff.temperature);
    assertEquals(noJudge.temperature.delta, 0);
    assertEquals(moveOf(noJudge), move);
    assertEquals(noJudge.probe, {
      recent: [true, false],
      since: 9,
      moved: true,
      move,
      at: heatTurnKeys(turns).now!,
      session: heatSessionKey(SESSION_ID),
      before: live(turns),
    });
    // 分數那一步說「沒更新」（別的請求先動了那一列）、重試也沒成功：照原本的處理回覆，
    // 這一輪一樣寫紀錄（寫的是這一輪回應裡的分數有沒有加）。
    const stale = await chat({
      mode,
      turns,
      env: RESPONSE,
      probe: live(turns),
      fake: {
        rpc: {
          update_practice_learning_state: [
            { data: { updated: false } },
            { data: { updated: false } },
            { data: { updated: false } },
            { data: { updated: false } },
          ],
        },
      },
    });
    assertEquals(stale.status, 200);
    assertEquals(stale.probe?.at, heatTurnKeys(turns).now);
    assertEquals(stale.probe?.move, move);
    assertEquals(stale.probe?.recent.length, 2);
    assertEquals(stale.probe?.recent.at(-1), stale.temperature.delta > 0);
  }
});

Deno.test("一連聊十二句，每一輪都用上一輪真的存下來的紀錄：有多說，但沒有任何連著兩輪；換新的一場從頭算", async () => {
  for (const mode of MODES) {
    let facts: Json = undefined;
    const turns = [OPENING[0]];
    const moves: (string | null)[] = [];
    for (let i = 0; i < 12; i++) {
      if (i > 0) {
        turns.push({ role: "ai", text: "嗯嗯 這樣喔" });
        turns.push({ role: "user", text: `後來我都改搭 ${i} 號公車了` });
      }
      const r: Chat = await chat({
        mode,
        turns: [...turns],
        env: RESPONSE,
        ...(facts ? { facts } : {}),
      });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      moves.push(moveOf(r));
      assertEquals(r.probe?.moved, moves[i] ? true : undefined);
      assert((r.probe?.recent.length ?? 0) <= 3);
      facts = r.facts;
    }
    // 第一句不擲（他只送過 1 句）；第二句起才有機會。
    assertEquals(moves[0], null);
    assert(moves.some((m) => m !== null), `${mode} ${moves}`);
    for (let i = 1; i < moves.length; i++) {
      assert(!(moves[i] && moves[i - 1]), `${mode} 連兩輪：${moves}`);
    }
    // 換新的一場（畫面上還留著上一場）：上一場的紀錄不讀，這一句不擲；紀錄重新寫起
    // （前一句不知道，當作沒升溫）。
    const fresh = await chat({
      mode,
      turns: [...turns],
      env: RESPONSE,
      facts,
      sessionId: "session-2",
    });
    assertEquals(moveOf(fresh), null);
    assertEquals(fresh.probe?.recent, [false, true]);
    assertEquals("before" in fresh.probe!, false);
    assertEquals(
      fresh.probe?.session,
      heatSessionKey("session-2"),
    );
  }
});

Deno.test("開關一關一開：關著的那一輪不寫紀錄、她收到的字跟今天一樣；再打開的第一輪不擲，之後照常", async () => {
  for (const mode of MODES) {
    const { say, first } = await findMove(mode);
    // 關掉：存檔裡留著紀錄，但這一輪不讀；寫回去的 replyStyle 沒有那一格。
    const next = said(say, "我室友又把我的牛奶喝光");
    const { probe: _probe, ...withoutProbe } = first.facts.replyStyle;
    const off = await chat({ mode, turns: next, facts: first.facts });
    const never = await chat({
      mode,
      turns: next,
      facts: { ...first.facts, replyStyle: withoutProbe },
    });
    assertEquals(off.calls, never.calls);
    assertEquals(off.body, never.body);
    assertEquals("probe" in off.facts.replyStyle, false);
    // 再打開：沒有紀錄，不管接哪一句都不擲；這一輪重新寫起。
    let reopened: Chat | null = null;
    let later: PracticeTurn[] = [];
    for (let i = 0; i < 30; i++) {
      later = [...next, { role: "ai", text: "哈哈" }, {
        role: "user",
        text: `後來我都改搭 ${i} 號公車了`,
      }] as PracticeTurn[];
      reopened = await chat({
        mode,
        turns: later,
        env: RESPONSE,
        facts: off.facts,
      });
      assertEquals(moveOf(reopened), null, `${mode} ${i}`);
    }
    assertEquals(reopened!.probe?.recent, [false, true]);
    assertEquals(reopened!.probe?.at, heatTurnKeys(later).now);
    // 再下一則：紀錄接得上，又有機會擲了。
    let rolled = 0;
    for (let i = 0; i < 60; i++) {
      const after = [...later, { role: "ai", text: "真的假的" }, {
        role: "user",
        text: `後來我都改搭 ${100 + i} 號公車了`,
      }] as PracticeTurn[];
      const r = await chat({
        mode,
        turns: after,
        env: RESPONSE,
        facts: reopened!.facts,
      });
      if (moveOf(r)) rolled++;
    }
    assert(rolled > 0, mode);
  }
});

// ── 畫面上那句原因 ──
Deno.test("有要緊的事、不想講、道歉或收尾，這輪又剛好不加不減：畫面只說不加不減；其他照判斷的原因；關著照今天", async () => {
  const flat = JUDGE({ connection: "neutral" });
  for (const mode of MODES) {
    const usual = (await chat({ mode, judge: flat })).temperature.reason;
    assertNotEquals(usual, QUIET_TURN_REASON);
    for (
      const say of [
        "昨天我爸住院了",
        "這個我不想講",
        "對不起 我剛剛講話太衝了",
        "那我先睡囉",
      ]
    ) {
      const turns = said(PLAIN, say);
      const on = await chat({ mode, turns, env: RESPONSE, judge: flat });
      const off = await chat({ mode, turns, judge: flat });
      assertEquals(on.temperature.delta, 0, say);
      assertEquals(on.temperature.reason, QUIET_TURN_REASON, `${mode} ${say}`);
      assertNotEquals(off.temperature.reason, QUIET_TURN_REASON);
      // 只換那一句原因：分數、階段、她的心情、寫進資料庫的分數都一樣。
      assertEquals(
        { ...on.temperature, reason: off.temperature.reason },
        off.temperature,
        `${mode} ${say}`,
      );
      assertEquals(on.written, off.written);
      // 同一句但判斷器說他有接住（有加分）、或該扣分：照判斷的原因寫。
      const caught = await chat({ mode, turns, env: RESPONSE });
      const caughtOff = await chat({ mode, turns });
      assertEquals(caught.temperature, caughtOff.temperature, `${mode} ${say}`);
      const pushy = JUDGE({
        boundary: "pushy",
        connection: "neutral",
        impact: "medium",
      });
      const minus = await chat({ mode, turns, env: RESPONSE, judge: pushy });
      const minusOff = await chat({ mode, turns, judge: pushy });
      assert(minus.temperature.delta < 0);
      assertEquals(minus.temperature, minusOff.temperature);
    }
    // 普通的一句、不加不減：照原本的原因。
    const plain = await chat({ mode, env: RESPONSE, judge: flat });
    assertEquals(plain.temperature.reason, usual);
    assertEquals("睡了沒".length, 3);
    const asks = await chat({
      mode,
      turns: said(PLAIN, "睡了沒"),
      env: RESPONSE,
      judge: flat,
    });
    assertNotEquals(asks.temperature.reason, QUIET_TURN_REASON);
  }
});

Deno.test("要緊的事那一輪：她收到「先顧這件事」，沒有多說一句的字；紀錄照寫", async () => {
  for (const mode of MODES) {
    const turns = said(PLAIN, "昨天我爸住院了");
    const r = await chat({ mode, turns, env: RESPONSE, probe: live(turns) });
    assertEquals(r.status, 200);
    assertEquals(moveOf(r), null);
    assert(turnPart(r.her).includes(BIG_NEWS_LINE), turnPart(r.her));
    assert(!turnPart(r.her).includes("多說一句"));
    assertEquals(r.probe?.moved, undefined);
    const off = await chat({ mode, turns });
    assert(!off.her.includes(BIG_NEWS_LINE));
  }
});

Deno.test("log：只多溫度階、多做了哪一件、她還在不在意（數字、代號與布林），沒有她的指令文字", async () => {
  for (const mode of MODES) {
    const { first, move } = await findMove(mode);
    const base = await chat({ mode });
    assertEquals(
      Object.keys(first.log.replyStyle).sort(),
      [
        ...Object.keys(base.log.replyStyle),
        "heatLane",
        "heatMove",
        "heatProbe",
        "heatProbeStopped",
        "heatProbed",
        "heatRepairing",
      ].sort(),
    );
    assertEquals(first.log.replyStyle.heatLane, 3);
    assertEquals(first.log.replyStyle.heatMove, move);
    // 其他 log 欄位的 key 一個不多、一個不少。
    assertEquals(Object.keys(first.log).sort(), Object.keys(base.log).sort());
    const all = first.lines.join("\n");
    assert(!all.includes(HEAT_FEELING_TITLE));
    assert(!all.includes("多說一句"));
  }
});

// ── 主審第 1 輪的三個序列 ──
Deno.test("主審第 1 輪：三句都沒升溫、第一句的紀錄沒留下（存檔失敗、前兩句同讀空紀錄、第一句沒有本輪回應方式）——第三句不擲", async () => {
  const flat = JUDGE({ connection: "neutral" });
  const A = [OPENING[0]];
  const B = [...A, OPENING[1], {
    role: "user",
    text: "後來我都改搭 3 號公車了",
  }] as PracticeTurn[];
  for (const mode of MODES) {
    // 第一句的紀錄沒留下：第二句讀到的是空的。
    const second = await chat({ mode, turns: B, env: RESPONSE, judge: flat });
    assertEquals(second.temperature.delta, 0);
    assertEquals(moveOf(second), null);
    // 前一句有沒有升溫不知道，當作沒有；不會只留下一筆。
    assertEquals(second.probe?.recent, [false, false]);
    // 第三句接哪一句都不擲（主審的例子是 7 號公車）。
    for (let i = 0; i < 40; i++) {
      const C = [...B, { role: "ai", text: "嗯嗯 這樣喔" }, {
        role: "user",
        text: `後來我都改搭 ${i} 號公車了`,
      }] as PracticeTurn[];
      const third = await chat({
        mode,
        turns: C,
        env: RESPONSE,
        judge: flat,
        facts: second.facts,
      });
      assertEquals(moveOf(third), null, `${mode} ${i}`);
    }
    // 對照：依序執行（第一句有寫成）時第三句本來就不擲，兩邊一樣。
    const first = await chat({ mode, turns: A, env: RESPONSE, judge: flat });
    assertEquals(first.probe?.recent, [false]);
    const orderly = await chat({
      mode,
      turns: B,
      env: RESPONSE,
      judge: flat,
      facts: first.facts,
    });
    assertEquals(orderly.probe?.recent, [false, false]);
  }
});

Deno.test("主審第 1 輪：34 度沒多說，升到 36 度後重送同一則——照第一次的決定，不多說；下一則才照新的溫度", async () => {
  let wouldRoll = 0;
  for (let i = 0; i < 60; i++) {
    const turns = said(`後來我都改搭 ${i} 號公車了`);
    const first = await chat({
      turns,
      heat: 34,
      env: RESPONSE,
      probe: live(turns),
    });
    assertEquals(first.log.replyStyle.heatLane, 0);
    assertEquals(moveOf(first), null);
    // 沒重送、直接在 36 度送這一句會不會擲（對照）。
    const direct = await chat({
      turns,
      heat: 36,
      env: RESPONSE,
      probe: live(turns),
    });
    if (moveOf(direct)) wouldRoll++;
    const again = await chat({
      turns,
      heat: 36,
      env: RESPONSE,
      facts: first.facts,
    });
    assertEquals(again.log.replyStyle.heatLane, 1);
    assertEquals(moveOf(again), null, String(i));
    assertEquals(again.probe?.moved, undefined);
  }
  assert(wouldRoll > 0, String(wouldRoll));
});

Deno.test("同一則重送、這次沒多說（存檔在中間被別的請求動過）：第一次多說過照樣記著，下一則不會連著說", async () => {
  for (const mode of MODES) {
    const { turns, move, first } = await findMove(mode);
    // 重送時溫度掉回開場附近：這次不多說，但紀錄仍記著第一次多說過。
    const again = await chat({
      mode,
      turns,
      heat: 30,
      env: RESPONSE,
      facts: first.facts,
    });
    assertEquals(moveOf(again), null);
    assertEquals(again.probe?.moved, true);
    assertEquals(again.probe?.move, move);
  }
});

Deno.test("換了新的一場：上一場的紀錄讀的時候就不算，第一句不擲", async () => {
  for (const mode of MODES) {
    const { turns, move } = await findMove(mode);
    // 同一句、同一份存檔，只是場次不同。
    const other = await chat({
      mode,
      turns,
      env: RESPONSE,
      probe: live(turns),
      sessionId: "session-2",
    });
    assert(move);
    assertEquals(moveOf(other), null);
    // 舊格式沒記場次的紀錄也不算。
    const { session: _session, ...unsigned } = live(turns);
    const legacy = await chat({ mode, turns, env: RESPONSE, probe: unsigned });
    assertEquals(moveOf(legacy), null);
  }
});
