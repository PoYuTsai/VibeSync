// 升溫改版 PR 1（PRACTICE_HEAT_SCORING）：問太多，不再鎖一整場。
//
// 從 handler 進、從回應的分數與原因、送給她的字、寫進資料庫的帳看。每種句子算幾點、
// 四種聊法的點數、她說不想講又問、工具人、回太短這些規則本身在 `stagnation_test.ts`；
// 這裡守的是接線：同一份選項有沒有傳到計分、她、落帳、提示、拆解卡，以及開關三種狀態。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  debriefBody,
  hintBody,
  ledger,
  run,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";
import { applyGameLearningDelta, evaluateGameFsm } from "./game_fsm.ts";
import { recentStagnation } from "./stagnation.ts";
import type { LearningJudgement } from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";

type Mode = "beginner" | "game";
type Turn = { role: string; text: string };
// deno-lint-ignore no-explicit-any
type Json = any;

const HEAT_ENV = "PRACTICE_HEAT_SCORING";
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  game: "practice_girl_004",
};
const INTERVIEW_REASON = "這句溫度先持平。";

/** 判斷器：這一句有接住、小影響。 */
const JUDGE = JSON.stringify({
  connection: "caught",
  impact: "minor",
  testHandling: "none",
  boundary: "safe",
  hintAlignment: "none",
  partnerMood: "neutral",
  moodConfidence: 0.9,
  innerThought: "",
});

/** 他說的幾句（她中間各回一句）接成一段對話；最後一則是他。 */
const pairUp = (his: string[], hers: string[]): Turn[] =>
  his.flatMap((text, i) => [
    { role: "user", text },
    ...(i < hers.length ? [{ role: "ai", text: hers[i] }] : []),
  ]);

/** 連著跟她要基本資料；最後一句由測試決定。 */
const interview = (last: string): Turn[] =>
  pairUp(["妳做什麼的", "在哪上班", "住哪", last], ["設計", "信義區", "附近"]);

/**
 * 開頭問很多（五句基本資料），之後六句都在正常聊。
 * 舊算法數整場：五句問句的分數夠高，後面每講一次自己只抵 1 分，聊到這裡還是鎖著。
 */
const EARLY_QUIZ_THEN_CHAT: Turn[] = pairUp([
  "妳幾歲？",
  "妳住哪裡？",
  "妳做什麼工作？",
  "妳收入多少？",
  "妳交過幾個？",
  "我也住那附近，巷口那間豆漿店我每天報到",
  "我都點鹹豆漿加蛋，妳說的那間我還沒吃過",
  "我上禮拜才被同事拉去吃宵夜，胖了兩公斤",
  "我最近在學做菜，昨天煎魚整條黏鍋",
  "我後來乾脆改用不沾鍋，結果煎得還行",
  "我下次想挑戰紅燒，先拿豆腐練手",
], [
  "26",
  "信義區",
  "設計",
  "不告訴你",
  "幹嘛問這個",
  "真的假的 那間很有名",
  "鹹豆漿不錯啊",
  "哈哈 宵夜很危險",
  "黏鍋超崩潰",
  "不沾鍋是救星",
]);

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
  turns: Turn[];
  /** PRACTICE_HEAT_SCORING 的值；省略＝未設。 */
  flag?: string;
  env?: Record<string, string>;
  email?: string;
  heat?: number;
  familiarity?: number;
  /** 這一場她回過幾次；省略＝照逐字稿（他每說一次、她回一次）。 */
  aiCount?: number;
  /** 上一輪落帳的 game_state。 */
  gameState?: Record<string, unknown>;
  /** 落帳回傳的輪數；省略＝讀到的輪數加 1（沒有別的請求插隊）。 */
  committedAiCount?: number;
}

async function chat(o: ChatOptions) {
  const mode = o.mode ?? "game";
  const heat = o.heat ?? 30;
  const familiarity = o.familiarity ?? 20;
  const aiCount = o.aiCount ??
    Math.max(1, o.turns.filter((t) => t.role === "user").length - 1);
  const committed = {
    data: {
      new_ai_count: o.committedAiCount ?? aiCount + 1,
      did_charge: true,
    },
  };
  const [{ state, response, json }, lines] = await quiet(() =>
    run(
      {
        ...(o.email ? { user: { id: "user-1", email: o.email } } : {}),
        rpc: {
          commit_practice_chat_turn: [committed],
          commit_practice_chat_free_trial_turn: [committed],
        },
        ledger: ledger({
          ai_count: aiCount,
          charged: true,
          practice_mode: mode,
          temperature_score: heat,
          familiarity_score: familiarity,
          ...(o.gameState ? { game_state: o.gameState } : {}),
        }),
        thread: {
          profile_id: GIRL[mode],
          practice_mode: mode,
          temperature_score: heat,
          familiarity_score: familiarity,
          recent_facts: { source: "practice_chat", aiTurnCount: 3 },
        },
        ...(mode === "game" ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
        env: {
          ...(o.flag === undefined ? {} : { [HEAT_ENV]: o.flag }),
          ...o.env,
        },
        deepSeekReplies: ["那也太慘", JUDGE],
      },
      chatBody({
        practiceMode: mode,
        turns: o.turns,
        profileId: GIRL[mode],
        visiblePracticeThreadId: "thread-visible-1",
        temperatureScore: heat,
        familiarityScore: familiarity,
      }),
    )
  ) as [Json, string[]];
  assertEquals(response.status, 200, JSON.stringify(json));
  const done = lines.filter((x) => x.includes("practice_chat_succeeded")).map((
    x,
  ) => JSON.parse(x.slice(x.indexOf("{")))).at(0);
  const saved = state.rpcCalls.filter((c: Json) =>
    c.fn === "update_practice_game_state"
  ).at(-1)?.params.p_game_state as Json;
  return {
    temperature: json.temperature as Json,
    /** 她收到的 system prompt。 */
    her: (state.deepSeekCalls[0]?.messages[0].content ?? "") as string,
    calls: state.deepSeekCalls.map((c: Json) => c.messages) as Json[],
    saved,
    log: (done?.data ?? done) as Json,
  };
}

const result = (r: Awaited<ReturnType<typeof chat>>) => [
  r.temperature.delta,
  r.temperature.familiarityDelta,
  r.temperature.reason,
];

// ── (a)(b) 連問會擋，一講自己當句就加 ──
Deno.test("Game、開關開著：連著問四句基本資料，這一句不加分，原因只說「這句溫度先持平。」", async () => {
  const asked = await chat({ flag: "true", turns: interview("妳幾歲") });
  assertEquals(result(asked), [0, 0, INTERVIEW_REASON]);
  assertEquals(asked.log.heatScoring, true);
  // 她讀到的「他現在的狀態」也是同一個算法：這一句是只問不聊。
  assert(/failureStates:[^\n]*BORING/u.test(asked.her), asked.her);
});

Deno.test("Game、開關開著：前三句都在問，第四句一講自己，當句就照常加分（跟關著時這一句拿到的一樣多或更多）", async () => {
  const last = "我上禮拜也搬到那附近，超吵";
  const shared = await chat({ flag: "true", turns: interview(last) });
  assert(shared.temperature.delta > 0, JSON.stringify(shared.temperature));
  assert(shared.temperature.reason !== INTERVIEW_REASON);
  assert(!/failureStates:[^\n]*BORING/u.test(shared.her), shared.her);
  const today = await chat({ turns: interview(last) });
  assert(shared.temperature.delta >= today.temperature.delta);
});

Deno.test("Game：PRACTICE_SCORE_PREMISE_GATE 開著或關著，連問那一句都是 0 分、同一句原因", async () => {
  for (const gate of [undefined, "true"]) {
    const asked = await chat({
      flag: "true",
      turns: interview("妳幾歲"),
      env: gate ? { PRACTICE_SCORE_PREMISE_GATE: gate } : {},
    });
    assertEquals(result(asked), [0, 0, INTERVIEW_REASON], String(gate));
  }
});

// ── 一直關心她剛說的事，不是查戶口；一句附和不能抵 ──
const MARKS = ["", "？", "?"];

Deno.test("Game：連著四句都在關心她家的貓，三種標點都照常加分，她也不會被告知他在查戶口", async () => {
  const seen = [];
  for (const mark of MARKS) {
    const r = await chat({
      flag: "true",
      turns: pairUp(
        ["阿福還在吐嗎", "有送急診嗎", "醫生有找到原因嗎", "那牠要留院嗎"]
          .map((q) => q + mark),
        ["剛剛又吐了一次", "到醫院了", "說可能吞到塑膠"],
      ),
    });
    assert(r.temperature.delta > 0, mark);
    assert(!/failureStates:[^\n]*BORING/u.test(r.her), mark);
    seen.push(result(r));
  }
  assertEquals(seen, Array(3).fill(seen[0]));
});

Deno.test("Game：「我也是。妳薪水多少」不能靠一句附和過關，三種標點都是 0 分", async () => {
  for (const mark of MARKS) {
    const r = await chat({
      flag: "true",
      turns: pairUp([
        `妳幾歲${mark}`,
        `妳住哪${mark}`,
        `妳做什麼工作${mark}`,
        `我也是。妳薪水多少${mark}`,
      ], ["26", "板橋", "護理師"]),
    });
    assertEquals(result(r), [0, 0, INTERVIEW_REASON], mark);
  }
});

// ── 三句新原因：另外兩句（急著幫忙、回太短） ──
Deno.test("Game：她沒開口、他連著三次說要幫——這一句不加分，原因寫「一直在幫她做事，這次先不加分」；關著照今天的原因", async () => {
  const turns = pairUp(
    ["我載妳回家", "我買給妳", "我請妳喝飲料"],
    ["不用啦", "哈哈"],
  );
  const on = await chat({ flag: "true", turns });
  assertEquals(result(on), [0, 0, "一直在幫她做事，這次先不加分"]);
  const off = await chat({ turns });
  assert(off.temperature.reason !== on.temperature.reason);
});

Deno.test("Game：連著三則都很短、這一則只回「好喔」——不加分，原因寫「最近幾句都很短，這次先不加分」；有說到東西當句就照常加", async () => {
  const thin = await chat({
    flag: "true",
    turns: pairUp(["嗯", "哈哈", "好喔"], ["剛下班", "晚點要去吃麵"]),
  });
  assertEquals(result(thin), [0, 0, "最近幾句都很短，這次先不加分"]);
  const said = await chat({
    flag: "true",
    turns: pairUp(["嗯", "哈哈", "巷口那間牛肉麵我也常去"], [
      "剛下班",
      "晚點要去吃麵",
    ]),
  });
  assert(said.temperature.delta > 0, JSON.stringify(said.temperature));
});

// ── (c) 只看最近六則：開頭問很多，之後正常聊，不再被鎖 ──
Deno.test("Game：開頭問了五句基本資料、之後六句都在正常聊——開著照常加分；關著整場還鎖著（今天的行為）", async () => {
  const on = await chat({ flag: "true", turns: EARLY_QUIZ_THEN_CHAT });
  assert(on.temperature.delta > 0, JSON.stringify(on.temperature));
  assert(!/failureStates:[^\n]*BORING/u.test(on.her), on.her);
  for (const flag of [undefined, "off", "亂填"]) {
    const off = await chat({ flag, turns: EARLY_QUIZ_THEN_CHAT });
    // 關著：數整場，開頭那三句讓這一句照樣不加分，原因也照今天寫（不是新的那句）。
    assertEquals(off.temperature.delta, 0, String(flag));
    assert(off.temperature.reason !== INTERVIEW_REASON, String(flag));
    assert(/failureStates:[^\n]*BORING/u.test(off.her), String(flag));
    assertEquals("heatScoring" in off.log, false, String(flag));
  }
});

// ── (d) 落帳用段數，不是句數 ──
Deno.test("Game 落帳：failureCounts.BORING 開著記的是連問了幾段；關著照舊每一則加 1", async () => {
  const quiz = pairUp(
    ["妳做什麼的", "在哪上班", "住哪", "妳幾歲", "薪水多少"],
    ["設計", "信義區", "附近", "26"],
  );
  // 上一輪已經落帳一次（同一段連問的前一句）。
  const previous = {
    phase: "P1_OPEN",
    pv: 30,
    fp: 0,
    inv: 0,
    safety: 70,
    turnCount: 4,
    failureCounts: { BORING: 1 },
    realityFlagCounts: {},
  };
  const on = await chat({ flag: "true", turns: quiz, gameState: previous });
  // 同一段連問又多一句：還是一段。
  assertEquals(on.saved.failureCounts.BORING, 1);
  // 同一句重送（上一次已經把這一段記進去）：不多記。
  const resent = await chat({
    flag: "true",
    turns: quiz,
    gameState: on.saved,
  });
  assertEquals(resent.saved.failureCounts.BORING, 1);
  const off = await chat({ turns: quiz, gameState: previous });
  assertEquals(off.saved.failureCounts.BORING, 2);

  // 連問一段、中間好好聊、又連問一段：兩段。
  const twice = pairUp([
    "妳做什麼的",
    "在哪上班",
    "住哪",
    "我也住那附近，巷口那間豆漿店我每天報到",
    "我都點鹹豆漿加蛋，妳說的那間我還沒吃過",
    "我最近在學做菜，昨天煎魚整條黏鍋",
    "妳幾歲",
    "薪水多少",
    "哪裡人",
    "交過幾個",
  ], [
    "設計",
    "信義區",
    "附近",
    "真的假的",
    "鹹豆漿不錯啊",
    "黏鍋超崩潰",
    "26",
    "不告訴你",
    "台中",
  ]);
  const second = await chat({ flag: "true", turns: twice });
  assertEquals(second.saved.failureCounts.BORING, 2);

  // 換新的一場第一句：畫面上還留著上一場那段連問，不算進這一場。
  const fresh = await chat({
    flag: "true",
    turns: [...quiz, { role: "ai", text: "不告訴你" }, {
      role: "user",
      text: "妳喜歡吃辣嗎",
    }],
    aiCount: 0,
  });
  assertEquals(fresh.saved.failureCounts.BORING, 0);
  assert(fresh.temperature.reason !== INTERVIEW_REASON);
});

Deno.test("開關在一場聊到一半才打開：舊帳的 BORING 記的是句數，對話涵蓋整場時照重數的段數記，不把句數當成段數；一關一開也不會越記越多", async () => {
  const quiz = pairUp(
    ["妳做什麼的", "在哪上班", "住哪", "妳幾歲", "薪水多少"],
    ["設計", "信義區", "附近", "26"],
  );
  // 關著時每一則加 1：這一段連問已經被記成 3。
  const perSentence = {
    phase: "P1_OPEN",
    pv: 30,
    fp: 0,
    inv: 0,
    safety: 70,
    turnCount: 4,
    failureCounts: { BORING: 3, TOOL_GUY: 2 },
    realityFlagCounts: {},
  };
  const on = await chat({ flag: "true", turns: quiz, gameState: perSentence });
  // 這一場其實只連問了一段；別的計數不動。
  assertEquals(on.saved.failureCounts.BORING, 1);
  assertEquals(on.saved.failureCounts.TOOL_GUY, 2);
  // 又關掉：照舊每一則加 1。再打開：還是照整場重數，不會停在關著時累加的數字。
  const off = await chat({ turns: quiz, gameState: on.saved });
  assertEquals(off.saved.failureCounts.BORING, 2);
  const again = await chat({ flag: "true", turns: quiz, gameState: off.saved });
  assertEquals(again.saved.failureCounts.BORING, 1);
  // 舊帳是壞值、沒有這一格、整份看不懂：都不丟例外，照重數的記。
  for (
    const gameState of [
      { ...perSentence, failureCounts: { BORING: "很多" } },
      { ...perSentence, failureCounts: { BORING: -5 } },
      { ...perSentence, failureCounts: { BORING: 99999 } },
      { ...perSentence, failureCounts: {} },
      { phase: "看不懂" },
    ]
  ) {
    const r = await chat({ flag: "true", turns: quiz, gameState });
    assertEquals(r.saved.failureCounts.BORING, 1, JSON.stringify(gameState));
  }
  // 對話沒有涵蓋整場（這一場她已經回過 9 次，送進來的只有後面 5 則）：只數得到後半場，
  // 這時照舊跟舊帳取大的——開關中途才打開的話，這裡仍可能把句數當成段數（已知的殘留）。
  const partial = await chat({
    flag: "true",
    turns: quiz,
    gameState: perSentence,
    aiCount: 9,
  });
  assertEquals(partial.saved.failureCounts.BORING, 3);
  // 另一個請求先落了帳（回傳的輪數比讀到的多 2）：這邊推的「這一場說到第幾則」已經過期，
  // 不直接採用重數的結果，跟舊帳取大的——已經記下的那一段不會被蓋成 0（主審 P2）。
  const chatting = pairUp(
    ["我昨天去爬山", "山上超冷", "我還帶了泡麵", "下次一起去"],
    ["真的假的", "哈哈", "也太會"],
  );
  const oneStretch = { ...perSentence, failureCounts: { BORING: 1 } };
  const racedSave = await chat({
    flag: "true",
    turns: chatting,
    gameState: oneStretch,
    committedAiCount: chatting.filter((t) => t.role === "user").length + 1,
  });
  assertEquals(racedSave.saved.failureCounts.BORING, 1);
  // 同一段對話、沒有別的請求插隊：照整場重數（這段沒有連問）。
  const cleanSave = await chat({
    flag: "true",
    turns: chatting,
    gameState: oneStretch,
  });
  assertEquals(cleanSave.saved.failureCounts.BORING, 0);
  // 從頭就開著、對話被截掉：之前記的段數不會倒退。
  const kept = await chat({
    flag: "true",
    turns: pairUp(["我今天騎車被雨淋成落湯雞"], []),
    gameState: { ...perSentence, failureCounts: { BORING: 2 } },
    aiCount: 9,
  });
  assertEquals(kept.saved.failureCounts.BORING, 2);
});

// ── (e) 開關三種狀態 ──
Deno.test("開關填 test：一般帳號不生效，TEST_EMAILS 帳號生效", async () => {
  const turns = interview("妳幾歲");
  const off = await chat({ turns });
  const normal = await chat({ flag: "test", turns });
  assertEquals(normal.temperature, off.temperature);
  assertEquals(normal.calls, off.calls);
  assertEquals(normal.saved, off.saved);
  assertEquals("heatScoring" in normal.log, false);
  assert(TEST_EMAILS.length > 0);
  const tester = await chat({ flag: "test", turns, email: TEST_EMAILS[0] });
  assertEquals(tester.temperature.reason, INTERVIEW_REASON);
  assertEquals(tester.log.heatScoring, true);
});

Deno.test("開關未設／off／亂填：分數、原因、送出去的字、落帳都跟未設一樣，telemetry 沒有這個 key", async () => {
  for (const turns of [interview("妳幾歲"), EARLY_QUIZ_THEN_CHAT]) {
    const unset = await chat({ turns });
    for (const flag of ["off", "亂填", "TRUE", ""]) {
      const r = await chat({ flag, turns });
      assertEquals(r.temperature, unset.temperature, flag);
      assertEquals(r.calls, unset.calls, flag);
      assertEquals(r.saved, unset.saved, flag);
      assertEquals("heatScoring" in r.log, false, flag);
    }
  }
});

// ── (f) 新手沒有這個鎖 ──
Deno.test("新手：開關開著也沒有這個鎖——連問四句照今天加分，送出去的字與分數跟關著一樣，只有 telemetry 多一個 key", async () => {
  const turns = interview("妳幾歲");
  const on = await chat({ mode: "beginner", flag: "true", turns });
  const off = await chat({ mode: "beginner", turns });
  assert(on.temperature.delta > 0, JSON.stringify(on.temperature));
  assert(on.temperature.reason !== INTERVIEW_REASON);
  assertEquals(on.temperature, off.temperature);
  assertEquals(on.calls, off.calls);
  assertEquals(on.log.heatScoring, true);
  assertEquals("heatScoring" in off.log, false);
});

// ── 同一份選項也要傳到提示與拆解卡 ──
const HER_LAST = { role: "ai", text: "還好啦 普通上班族" };

async function side(
  kind: "hint" | "debrief",
  o: {
    turns: Turn[];
    flag?: string;
    aiCount: number;
    gameState?: Record<string, unknown>;
  },
) {
  const [{ state, response, json }] = await quiet(() =>
    run(
      {
        ledger: ledger({
          ai_count: o.aiCount,
          charged: true,
          practice_mode: "game",
          temperature_score: 30,
          familiarity_score: 20,
          ...(o.gameState ? { game_state: o.gameState } : {}),
        }),
        drawEvents: [{ profile_id: GIRL.game }],
        env: o.flag === undefined ? {} : { [HEAT_ENV]: o.flag },
        claudeReplies: [
          kind === "hint" ? validHintJson() : validDebriefJson(),
          kind === "hint" ? validHintJson() : validDebriefJson(),
        ],
      },
      (kind === "hint" ? hintBody : debriefBody)({
        practiceMode: "game",
        profileId: GIRL.game,
        turns: o.turns,
      }),
    )
  ) as [Json, string[]];
  assert(state.claudeCalls.length > 0, JSON.stringify(json));
  assertEquals(response.status, 200, JSON.stringify(json));
  return {
    status: response.status as number,
    prompt: JSON.stringify(state.claudeCalls[0].messages),
  };
}

Deno.test("Game 提示：開頭問很多、之後正常聊——開著教練不再被告知他在查戶口；關著照今天", async () => {
  const turns = [...EARLY_QUIZ_THEN_CHAT, HER_LAST];
  const aiCount = turns.filter((t) => t.role === "ai").length;
  const on = await side("hint", { flag: "true", turns, aiCount });
  const off = await side("hint", { turns, aiCount });
  assert(/failureStates:[^\\]*BORING/u.test(off.prompt), off.prompt);
  assert(!/failureStates:[^\\]*BORING/u.test(on.prompt), on.prompt);
  for (const flag of ["off", "亂填"]) {
    assertEquals(
      (await side("hint", { flag, turns, aiCount })).prompt,
      off.prompt,
    );
  }
});

const LEDGER_LINE = "BORING 記的是連問了幾段，不是幾句。";

Deno.test("Game 拆解卡：這場連問過，開著才多一行「連問最多講一次」；沒連問過或關著都沒有這一行", async () => {
  const turns = [...EARLY_QUIZ_THEN_CHAT, HER_LAST];
  const aiCount = turns.filter((t) => t.role === "ai").length;
  const state = (boring: number) => ({
    phase: "P2_VALUE",
    pv: 30,
    fp: 10,
    inv: 10,
    safety: 70,
    turnCount: 9,
    failureCounts: { BORING: boring },
    realityFlagCounts: {},
  });
  const on = await side("debrief", {
    flag: "true",
    turns,
    aiCount,
    gameState: state(1),
  });
  assert(on.prompt.includes(LEDGER_LINE), on.prompt);
  const never = await side("debrief", {
    flag: "true",
    turns,
    aiCount,
    gameState: state(0),
  });
  assert(!never.prompt.includes(LEDGER_LINE));
  const off = await side("debrief", { turns, aiCount, gameState: state(1) });
  assert(!off.prompt.includes(LEDGER_LINE));
  // 還沒落帳時拆解卡現算狀態機：開頭那段連問，開著不再算在現在這一句頭上。
  const freshOn = await side("debrief", { flag: "true", turns, aiCount });
  const freshOff = await side("debrief", { turns, aiCount });
  assert(/failureStates:[^\\]*BORING/u.test(freshOff.prompt), freshOff.prompt);
  assert(!/failureStates:[^\\]*BORING/u.test(freshOn.prompt), freshOn.prompt);
  for (const flag of ["off", "亂填"]) {
    assertEquals(
      (await side("debrief", { flag, turns, aiCount, gameState: state(1) }))
        .prompt,
      off.prompt,
    );
  }
});

// ── 主審第 1 輪 ──
const userTurns = (...lines: string[]): PracticeTurn[] =>
  lines.map((text) => ({ role: "user", text }));

Deno.test("連問那一則判定有接住、卻因為有壓迫感真的扣分：原因照判定原本的，不寫成持平", () => {
  const turns = userTurns("妳幾歲", "妳住哪", "妳做什麼的", "妳薪水多少")
    .flatMap((turn, i): PracticeTurn[] =>
      i === 0 ? [turn] : [{ role: "ai", text: "嗯" }, turn]
    );
  const snapshot = evaluateGameFsm({
    turns,
    temperatureScore: 30,
    familiarityScore: 20,
    heatScoring: true,
  });
  assert(snapshot.failureStates.includes("BORING"));
  const judge = (delta: number) =>
    ({
      score: 30,
      delta,
      band: "warm",
      reason: "有點壓迫感",
      familiarityScore: 20,
      familiarityDelta: 0,
      stage: "stranger",
      stageLabel: "陌生",
      classification: { connection: "caught", testHandling: "none" },
    }) as unknown as LearningJudgement;
  const apply = (delta: number, heatScoring: boolean) =>
    applyGameLearningDelta({
      judgement: judge(delta),
      currentTemperature: 30,
      currentFamiliarity: 20,
      snapshot,
      ...(heatScoring ? { heatScoring: true } : {}),
    });
  const deducted = apply(-2, true);
  assert(deducted.delta < 0);
  assertEquals(deducted.reason, "有點壓迫感");
  // 本來要加、被鎖成 0 的那一則才換原因；關著兩種都照舊。
  const blocked = apply(2, true);
  assertEquals([blocked.delta, blocked.reason], [0, INTERVIEW_REASON]);
  assertEquals(apply(2, false).reason, "有點壓迫感");
  assertEquals(apply(-2, false).reason, "有點壓迫感");
});

Deno.test("一長串重複的字不會讓認字規則卡住（每則上限 500 字）", () => {
  const long = [
    "我" + "剛".repeat(490) + "在想",
    "哈".repeat(490) + "我也是啦妳呢",
    "我也" + "哈".repeat(490) + "嗯",
    "對啊".repeat(160) + "我也覺得妳",
  ];
  const started = performance.now();
  for (const text of long) {
    recentStagnation([
      { role: "ai", text: "你呢 最近在忙什麼" },
      { role: "user", text },
      { role: "ai", text: "是喔" },
      { role: "user", text },
    ]);
  }
  const elapsed = performance.now() - started;
  assert(elapsed < 1000, `認字花了 ${Math.round(elapsed)}ms`);
});

Deno.test("改寫後的兩條規則跟 Bruce 參考實作認得的字串一樣", () => {
  // 參考實作的原樣（短字串上沒有回頭試的問題，只拿來對答案）。
  const refAsked = /我(剛剛?|不是|之前|上次)*問(過)?(了)?[你妳]?/gu;
  const newAsked = /我(剛|不是|之前|上次)*問(過)?(了)?[你妳]?/gu;
  const refAgree =
    /^(哈+|喔|嗯|對啊?|真的)*我也(是|一樣|有|對|愛|會|想|喜歡|覺得|不會|不喜歡|這樣(覺得|想)?)?(欸|啊|耶|喔|啦|哈+)*$/u;
  const newAgree =
    /^(哈|喔|嗯|對啊?|真的)*我也(是|一樣|有|對|愛|會|想|喜歡|覺得|不會|不喜歡|這樣(覺得|想)?)?(欸|啊|耶|喔|啦|哈)*$/u;
  const parts = [
    "我",
    "剛",
    "剛剛",
    "不是",
    "之前",
    "上次",
    "問",
    "過",
    "了",
    "妳",
    "住哪",
  ];
  const agreeParts = [
    "哈",
    "哈哈",
    "喔",
    "嗯",
    "對",
    "對啊",
    "真的",
    "我也",
    "是",
    "這樣覺得",
    "欸",
    "啦",
    "妳呢",
  ];
  const combos = (pool: string[]) => {
    const out: string[] = [""];
    for (const a of pool) {
      out.push(a);
      for (const b of pool) {
        out.push(a + b);
        for (const c of pool) out.push(a + b + c, a + b + c + pool[0] + b);
      }
    }
    return out;
  };
  for (const text of combos(parts)) {
    assertEquals(
      text.replace(newAsked, "|"),
      text.replace(refAsked, "|"),
      text,
    );
  }
  for (const text of combos(agreeParts)) {
    assertEquals(newAgree.test(text), refAgree.test(text), text);
  }
});
