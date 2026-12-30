// 升溫改版 PR 7（PRACTICE_HEAT_RESPONSE ＋ PRACTICE_PROBE_REMINDER）：有由頭，她才輕輕探他。
//
// 這裡守規則本身與她「收到的字」：指引那一段、換掉的舊指令、提醒的時機、他回答的那一輪、
// 判斷器多問的那一格與把關、計分。她實際怎麼講話要靠盲測與真機。接線（開關、存檔、重送、
// 換角色、守門）在 `heat_probe_handler_test.ts`；關著時逐位元組等於基準在
// `agency_flag_off_equivalence_test.ts`。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  buildConsistencyTestPrompt,
  buildProbeGuidePrompt,
  PROBE_GUIDE_TITLE,
} from "./consistency_prompt.ts";
import { buildAcquaintanceOrigin } from "./acquaintance_origin.ts";
import {
  detectAgencyEvidence,
  isQuestionTextTolerant,
  stripTailDecoration,
} from "./conversation_agency.ts";
import {
  applyGameLearningDelta,
  compactGameStrategyPrompt,
  evaluateGameFsm,
  gameStrategyPrompt,
  PROBE_PUNISHMENT_WORDING,
} from "./game_fsm.ts";
import {
  BEGINNER_EXTRA_GAP,
  carriedProbeSince,
  commentsOnAsking,
  hasBigNews,
  heatSessionKey,
  heatTurnKeys,
  herLastMessageProbed,
  isQuietTurn,
  nextProbeState,
  plainlyAboutNow,
  pressesRefusedTopic,
  PROBE_ANSWER_COMPLAINT_LINE,
  PROBE_ANSWER_LINE,
  PROBE_GAP,
  PROBE_SETTLED_LINE,
  PROBE_TAKE_BACK_LINE,
  type ProbeState,
  probeStateBefore,
  probeWindowLine,
  probeWindowOpen,
  refusedProbe,
  settlesFirst,
  SINCE_MAX,
  withRefusalRespected,
  withRefusedTopicPressed,
} from "./heat_response.ts";
import {
  applyProbeGuideRewrites,
  PROBE_GUIDE_REWRITES,
  resolvePracticeProfile,
} from "./practice_persona.ts";
import { buildHintMessages } from "./hint.ts";
import {
  applyProbeGameRewrites,
  buildChatPromptBundle,
  buildDebriefMessages,
  PROBE_GAME_REWRITES,
} from "./prompt.ts";
import { asksSomething, plainlyAsks } from "./question_signals.ts";
import {
  buildRelationshipThreadRpcParams,
  PROBE_STOPPED_KEY,
  storedProbeStopped,
} from "./relationship_thread.ts";
import { STYLE_BY_PROFILE_ID } from "./reply_style.ts";
import {
  applyLearningClassification,
  buildTurnClassifierMessages,
  parseTurnClassification,
  QUIET_TURN_REASON,
  type TurnClassification,
  withProbeEvidence,
} from "./temperature.ts";
import type { TurnResponsePlan } from "./turn_response_plan.ts";
import type { PracticeTurn } from "./validate.ts";
import {
  hasChineseLabel,
  hasVisibleInternalLabelLeak,
  hasVisibleLabel,
  HEAT_RESPONSE_HIDDEN_HEADINGS,
  HEAT_RESPONSE_VISIBLE_LABELS,
} from "./visible_text_guard.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });
const GIRLS = Object.keys(STYLE_BY_PROFILE_ID);
const MODES = ["beginner", "game"] as const;
const DIFFICULTIES = ["easy", "normal", "challenge"] as const;
const SESSION = heatSessionKey("session-1");
const profileOf = (id: string, difficulty = "normal") =>
  resolvePracticeProfile({ profileId: id, difficulty } as never);
const ASKED = {
  version: 1,
  lastCoherence: "connected",
  unresolvedCount: 0,
  priorChallengeIssued: false,
  lastAgencyAct: null,
  askedAboutUser: true,
};
/** 他上一則留下的紀錄：最近兩句都升溫、很久沒探。 */
const live = (
  turns: PracticeTurn[],
  o: Partial<ProbeState> = {},
): ProbeState => ({
  recent: [true, true],
  since: SINCE_MAX,
  at: heatTurnKeys(turns).previous ?? undefined,
  session: SESSION,
  ...o,
});
/** 兩支開關都開、70 度、紀錄是上一則留下的。 */
const bundle = (
  turns: PracticeTurn[],
  id: string,
  o: Record<string, unknown> = {},
  difficulty = "normal",
) =>
  buildChatPromptBundle(turns, profileOf(id, difficulty), {
    practiceMode: "beginner",
    temperatureScore: 70,
    familiarityScore: 40,
    partnerState: { mood: "neutral", innerThought: "" },
    replyStyle: true,
    agencyMode: "on",
    agencyState: ASKED,
    visiblePracticeThreadId: id,
    heatResponse: true,
    probeReminder: true,
    heatProbeState: live(turns),
    ...o,
  } as never);
type Bundle = ReturnType<typeof bundle>;
const system = (b: Bundle) => b.messages[0].content;
const turnPart = (b: Bundle) => {
  const s = system(b);
  return s.slice(s.indexOf("本輪回應方式（hidden"), s.indexOf("本場難度標準"));
};
const planOf = (b: Bundle) => b.responsePlan as TurnResponsePlan;
const probeOf = (b: Bundle) => planOf(b).heat?.probe ?? null;
/** 她最後一句是 `her`，他接著說 `him`（他的第二句）。 */
const talk = (him: string, her = "真的 我手套都忘了帶") => [
  u("剛下班 今天冷死"),
  a(her),
  u(him),
];
const PLAIN = "後來我都改點無糖拿鐵了";
const originOf = (id: string) =>
  buildAcquaintanceOrigin({
    profile: profileOf(id),
    visiblePracticeThreadId: id,
  } as never);
const OFF = { heatResponse: false, probeReminder: false };

const classified = (
  o: Partial<TurnClassification> = {},
): TurnClassification => ({
  connection: "caught",
  impact: "medium",
  testHandling: "none",
  boundary: "safe",
  hintAlignment: "none",
  partnerMood: "neutral",
  moodConfidence: 0.9,
  innerThought: "",
  ...o,
} as TurnClassification);

// ── 提醒的時機 ──
Deno.test("3 句有 2 句升溫、最新一句也升溫才提醒；間隔 Game 5／3／2、新手再多 2 則（7／5／4）", () => {
  assertEquals(PROBE_GAP, { easy: 5, normal: 3, challenge: 2 });
  assertEquals(BEGINNER_EXTRA_GAP, 2);
  const snap = (recent: boolean[], since: number) => ({
    recent,
    since,
    at: "k",
    session: SESSION,
  });
  // 升溫的條件。
  for (
    const [recent, open] of [
      [[true, true, true], true],
      [[false, true, true], true],
      [[true, false, true], true],
      [[true, true, false], false], // 最新一句沒升溫
      [[false, false, true], false], // 只有一句
      [[true], false], // 才一句
      [[true, true], true],
      [[], false],
    ] as [boolean[], boolean][]
  ) {
    assertEquals(
      probeWindowOpen(snap(recent, SINCE_MAX), "challenge", true),
      open,
      JSON.stringify(recent),
    );
  }
  // 間隔：剛好到才開。
  const GAPS = {
    game: { easy: 5, normal: 3, challenge: 2 },
    beginner: { easy: 7, normal: 5, challenge: 4 },
  };
  for (const mode of MODES) {
    for (const difficulty of DIFFICULTIES) {
      const gap = GAPS[mode][difficulty];
      for (let since = 0; since <= SINCE_MAX; since++) {
        assertEquals(
          probeWindowOpen(
            snap([true, true], since),
            difficulty,
            mode === "game",
          ),
          since >= gap,
          `${mode} ${difficulty} ${since}`,
        );
      }
    }
  }
  // 沒有紀錄：不提醒。
  assertEquals(probeWindowOpen(null, "challenge", true), false);
});

Deno.test("提醒從 handler 那一層的 plan 看：各難度的間隔一樣算，3 句有 2 句升溫才提醒", () => {
  const GAPS = {
    game: { easy: 5, normal: 3, challenge: 2 },
    beginner: { easy: 7, normal: 5, challenge: 4 },
  };
  const turns = talk(PLAIN);
  let reminded = 0;
  for (const id of [GIRLS[3], GIRLS[0], GIRLS[37], GIRLS[99]]) {
    for (const mode of MODES) {
      for (const difficulty of DIFFICULTIES) {
        const at = (since: number, recent = [true, true]) =>
          probeOf(
            bundle(turns, id, {
              practiceMode: mode,
              heatProbeState: live(turns, { since, recent }),
            }, difficulty),
          );
        // 這位角色這一句本來就不會被提醒（她今天短回、這一輪因為溫度多說…）：跳過。
        if (at(SINCE_MAX) !== "window") continue;
        reminded++;
        const gap = GAPS[mode][difficulty];
        const where = `${id} ${mode} ${difficulty}`;
        assertEquals(at(gap), "window", where);
        assertEquals(at(gap - 1), null, where);
        assertEquals(at(SINCE_MAX, [true, false, true]), "window", where);
        assertEquals(at(SINCE_MAX, [true, true, false]), null, where);
        assertEquals(at(SINCE_MAX, [false, false, true]), null, where);
        assertEquals(at(SINCE_MAX, [true]), null, where);
      }
    }
  }
  assert(reminded >= 6, String(reminded));
});

Deno.test("有提醒的那一輪：她要做的事、則數、能不能問都跟沒提醒一樣，只有「問不問」那一行換成提醒", () => {
  const seen = new Set<number>();
  let reminded = 0;
  for (const id of GIRLS) {
    for (const mode of MODES) {
      const turns = talk(PLAIN);
      const o = { practiceMode: mode };
      const on = bundle(turns, id, o);
      if (probeOf(on) !== "window") continue;
      reminded++;
      const base = bundle(turns, id, { ...o, probeReminder: false });
      const where = `${id} ${mode}`;
      assertEquals(probeOf(base), null, where);
      const { heat: heatOn, ...planOn } = planOf(on);
      const { heat: heatBase, ...planBase } = planOf(base);
      // 整份 plan 除了「有提醒」那一格，一字不差（主要動作、則數、問句額度、情境…）。
      assertEquals(planOn, planBase, where);
      assertEquals({ ...heatOn, probe: undefined }, {
        ...heatBase,
        probe: undefined,
      }, where);
      // 她收到的字：只差一行。
      const linesOn = system(on).split("\n"),
        linesBase = system(base).split("\n");
      assertEquals(linesOn.length, linesBase.length, where);
      const differ = linesOn.filter((line, i) => line !== linesBase[i]);
      assertEquals(differ.length, 1, where);
      const budget = planOf(on).questionBudget;
      assert(differ[0].includes(probeWindowLine(budget)), differ[0]);
      seen.add(budget);
    }
  }
  assert(reminded > 60, String(reminded));
  // 能問與不能問的角色都有提醒到，兩種提醒都說「沒有就照常聊」。
  assertEquals([...seen].sort(), [0, 1]);
  for (const budget of [0, 1] as const) {
    assert(probeWindowLine(budget).includes("沒有就照常聊，不用找"));
    assert(probeWindowLine(budget).includes("真的有由頭"));
  }
  assert(probeWindowLine(1).startsWith("最多問一句"));
  assert(probeWindowLine(0).includes("這輪照樣不用問"));
});

Deno.test("不提醒的情況逐項：每一項都先確認「拿掉那一項就會提醒」", () => {
  // 找幾位「平常話會被提醒」的角色，每一項都在她們身上對照。
  const girls = GIRLS.filter((id) =>
    MODES.every((mode) =>
      probeOf(bundle(talk(PLAIN), id, { practiceMode: mode })) === "window"
    )
  ).slice(0, 12);
  assert(girls.length >= 8, String(girls.length));
  const none = (
    name: string,
    turnsOf: () => PracticeTurn[],
    o: (turns: PracticeTurn[]) => Record<string, unknown> = () => ({}),
    /** 這一項在某些角色身上本來就走別條路（例如她先問開場那件事）：至少要擋下幾位。 */
    atLeast = girls.length,
  ) => {
    let blocked = 0;
    for (const id of girls) {
      for (const mode of MODES) {
        const turns = turnsOf();
        const b = bundle(turns, id, { practiceMode: mode, ...o(turns) });
        assertEquals(probeOf(b), null, `${name} ${id} ${mode}`);
        assert(!system(b).includes("真的有由頭"), `${name} ${id} ${mode}`);
        blocked++;
      }
    }
    assert(blocked >= atLeast, name);
  };
  const said = (him: string, her?: string) => () => talk(him, her);
  // 開關。
  none("提醒開關沒開", said(PLAIN), () => ({ probeReminder: false }));
  none("回應開關沒開", said(PLAIN), () => OFF);
  none("他說過不要這樣考他", said(PLAIN), () => ({ probeStopped: true }));
  // 紀錄。
  none("沒有紀錄", said(PLAIN), () => ({ heatProbeState: null }));
  none(
    "紀錄不是上一則留下的",
    said(PLAIN),
    (turns) => ({ heatProbeState: live(turns, { at: "zzzz" }) }),
  );
  none(
    "她才剛探過",
    said(PLAIN),
    (turns) => ({ heatProbeState: live(turns, { since: 1 }) }),
  );
  none(
    "最近沒升溫",
    said(PLAIN),
    (turns) => ({ heatProbeState: live(turns, { recent: [false, false] }) }),
  );
  // 才第一句。
  none("才第一句", () => [u(PLAIN)]);
  // 他這句的樣子。
  none("他只回哈哈", said("哈哈"));
  none("講心事", said("我爸上禮拜住院 我這幾天都睡不好"));
  none("有要緊的事", said("先等等 醫院打來了"));
  none("道歉", said("對不起 我剛剛講話太衝"));
  none("收尾", said("我先去洗澡 晚點聊"));
  none("不想聊", said("這個我不想講"));
  none("說她問太多", said("妳問題很多欸"));
  none("說不要考他", said("可以不要這樣考我嗎"));
  none("他在問她", said("那妳平常都喝哪一家？"));
  none("他在問她（沒打問號）", said("那妳平常都喝哪一家"));
  none("他在約她", said("這週六下午一起喝咖啡？"));
  // 她的狀態。
  none("她今天短回", said(PLAIN), () => ({
    sceneContext: {
      id: "scene",
      statusLine: "她在開會",
      promptLine: "她正在開會，只能偷偷回",
      replyTempo: "short",
    },
  }));
  none("她在防備", said(PLAIN), () => ({
    temperatureScore: 20,
    partnerState: { mood: "guarded", innerThought: "" },
  }));
  none("她上一則已經在問他", said(PLAIN, "那你平常都喝什麼？"));
  // 輪到她問開場那件事（第 2～6 句、還沒問過）：那一輪已經有一題要問，不再疊提醒。
  let forced = 0;
  for (const id of girls) {
    for (const mode of MODES) {
      const b = bundle(talk(PLAIN), id, {
        practiceMode: mode,
        acquaintanceOrigin: originOf(id),
        agencyState: { ...ASKED, askedAboutUser: false },
      });
      if (!planOf(b).askUserFocus) continue;
      forced++;
      assertEquals(probeOf(b), null, `輪到她問開場那件事 ${id} ${mode}`);
    }
  }
  assert(forced >= girls.length, String(forced));
});

Deno.test("這一輪已經因為溫度多說了一句：不再疊一句提醒", () => {
  let moved = 0;
  for (const id of GIRLS) {
    for (const mode of MODES) {
      for (const him of [PLAIN, "週末我去爬了象山 腿到現在還在痠"]) {
        const b = bundle(talk(him), id, {
          practiceMode: mode,
          temperatureScore: 90,
        });
        if (!planOf(b).heat?.move) continue;
        moved++;
        assertEquals(probeOf(b), null, `${id} ${mode} ${him}`);
      }
    }
  }
  assert(moved > 30, String(moved));
});

Deno.test("只開提醒、沒開回應：她收到的字、plan 都跟兩支都沒開一模一樣", () => {
  for (const id of GIRLS) {
    for (const mode of MODES) {
      const o = { practiceMode: mode, heatResponse: false };
      const only = bundle(talk(PLAIN), id, { ...o, probeReminder: true });
      const neither = bundle(talk(PLAIN), id, { ...o, probeReminder: false });
      assertEquals(system(only), system(neither), `${id} ${mode}`);
      assertEquals(only.responsePlan, neither.responsePlan, `${id} ${mode}`);
    }
  }
});

Deno.test("一般模式：兩支都開、存檔也有紀錄，她收到的字、plan 跟都沒開一模一樣", () => {
  for (const id of GIRLS) {
    for (const him of [PLAIN, "妳問題很多欸", "先等等 醫院打來了"]) {
      const turns = talk(him, "你先不要管我 你自己那碗加不加辣");
      const o = {
        practiceMode: "standard",
        temperatureScore: undefined,
        familiarityScore: undefined,
        heatProbeState: live(turns, { since: 0 }),
        probeStopped: true,
      };
      const on = bundle(turns, id, o);
      const base = bundle(turns, id, {
        ...o,
        ...OFF,
        heatProbeState: undefined,
        probeStopped: undefined,
      });
      assertEquals(system(on), system(base), `${id} ${him}`);
      assertEquals(on.responsePlan, base.responsePlan, `${id} ${him}`);
      assert(!system(on).includes(PROBE_GUIDE_TITLE));
    }
  }
});

// ── 他回答的那一輪 ──
Deno.test("她上一則真的探過：這一輪先接他的話（換掉整段檢查那一步），不再探、不提醒、不因為溫度多說、不搶著問開場那件事", () => {
  const her = "你先不要管我 你自己那碗加不加辣";
  let answered = 0, yielded = 0;
  for (const id of GIRLS) {
    for (const mode of MODES) {
      for (
        const him of ["加啊 沒辣我吃不下", "不知道欸 沒想過", "辣跟妳 我選妳"]
      ) {
        const turns = talk(him, her);
        const o = {
          practiceMode: mode,
          temperatureScore: 90,
          heatProbeState: live(turns, { since: 0 }),
        };
        const b = bundle(turns, id, o);
        const where = `${id} ${mode} ${him}`;
        // 她在防備、agency 介入時不走這條（那些情況有自己的指令）。
        if (probeOf(b) !== "answer") {
          assertEquals(probeOf(b), null, where);
          continue;
        }
        answered++;
        const part = turnPart(b);
        assert(part.includes(`- ${PROBE_ANSWER_LINE}\n`), where);
        assert(part.includes(PROBE_ANSWER_COMPLAINT_LINE), where);
        assert(part.includes(PROBE_TAKE_BACK_LINE), where);
        assert(!part.includes("真的有由頭"), where);
        assert(!part.includes(PROBE_SETTLED_LINE), where);
        assertEquals(planOf(b).heat?.move ?? null, null, where);
        // 還沒問過開場那件事的存檔：這一輪也不搶著問。探他不一定帶問號（「你的口味改很快欸」），
        // 那種情況她沒探過時同一句是會問開場那件事的。
        const flat = talk(him, "你的口味改很快欸");
        const fresh = {
          ...o,
          acquaintanceOrigin: originOf(id),
          agencyState: { ...ASKED, askedAboutUser: false },
        };
        const first = bundle(flat, id, {
          ...fresh,
          heatProbeState: live(flat, { since: 0 }),
        });
        if (probeOf(first) === "answer") {
          assertEquals(planOf(first).askUserFocus, undefined, where);
          if (
            planOf(bundle(flat, id, {
              ...fresh,
              heatProbeState: live(flat, { since: 3 }),
            })).askUserFocus
          ) yielded++;
        }
        // 則數跟她沒探過時一樣。
        const plain = bundle(turns, id, {
          ...o,
          heatProbeState: live(turns, { since: 3 }),
        });
        assertEquals(planOf(b).bubbleCount, planOf(plain).bubbleCount, where);
      }
    }
  }
  assert(answered > 300, String(answered));
  assert(yielded > 100, String(yielded));
  assert(PROBE_ANSWER_LINE.includes("這輪不再探"));
  assert(PROBE_ANSWER_LINE.includes("聊他現在說的"));
});

Deno.test("她沒探過、紀錄不是上一則的、才第一句、重送退回去的那一份沒探過：都不算他在回答", () => {
  const turns = talk("加啊 沒辣我吃不下", "你自己那碗加不加辣");
  const keys = heatTurnKeys(turns);
  const base = live(turns, { since: 0 });
  assertEquals(herLastMessageProbed(base, keys), true);
  assertEquals(herLastMessageProbed(null, keys), false);
  assertEquals(herLastMessageProbed(undefined, keys), false);
  assertEquals(herLastMessageProbed({ ...base, since: 1 }, keys), false);
  assertEquals(herLastMessageProbed({ ...base, at: "zzzz" }, keys), false);
  assertEquals(herLastMessageProbed({ ...base, at: undefined }, keys), false);
  // 才第一句：沒有「上一則」。
  const first = heatTurnKeys([u("嗨")]);
  assertEquals(
    herLastMessageProbed({ ...base, at: first.now ?? undefined }, first),
    false,
  );
  // 同一則重送：存檔已經是這一則寫的，要退回前一份看。
  const after = nextProbeState(probeStateBefore(base, keys), {
    rose: true,
    probed: false,
    move: null,
    keys,
    session: SESSION,
  });
  assertEquals(after.since, 1);
  assertEquals(herLastMessageProbed(after, keys), true);
  // 這一則她又探了（since 歸零）再重送：看的還是前一份（那一份沒探過就不算）。
  const probedNow = nextProbeState(
    probeStateBefore({ ...base, since: 4 }, keys),
    { rose: true, probed: true, move: null, keys, session: SESSION },
  );
  assertEquals(probedNow.since, 0);
  assertEquals(herLastMessageProbed(probedNow, keys), false);
  // 接到 plan：沒探過的那幾種都不是 answer。
  for (const id of [GIRLS[0], GIRLS[3], GIRLS[50]]) {
    for (const mode of MODES) {
      for (
        const state of [
          null,
          { ...base, since: 1 },
          { ...base, at: "zzzz" },
          probedNow,
        ]
      ) {
        const b = bundle(turns, id, {
          practiceMode: mode,
          heatProbeState: state,
        });
        assertNotEquals(probeOf(b), "answer");
        assert(!system(b).includes(PROBE_ANSWER_LINE));
      }
    }
  }
});

Deno.test("平常的每一輪（開著）：多一句「他已經講清楚的，就不用再提」與「看錯就收回」；關著一個字都沒有", () => {
  for (const id of GIRLS) {
    for (const mode of MODES) {
      const o = { practiceMode: mode, probeReminder: false };
      const on = turnPart(bundle(talk(PLAIN), id, o));
      const off = turnPart(bundle(talk(PLAIN), id, { ...o, ...OFF }));
      assert(on.includes(PROBE_TAKE_BACK_LINE), `${id} ${mode}`);
      for (
        const line of [
          PROBE_TAKE_BACK_LINE,
          PROBE_SETTLED_LINE,
          PROBE_ANSWER_LINE,
          PROBE_ANSWER_COMPLAINT_LINE,
        ]
      ) assert(!off.includes(line), `${id} ${mode}`);
    }
  }
});

// ── 他這句照字面接 ──
Deno.test("「妳問題很多欸」「先等等 醫院打來了」：她不把這句當成突然丟來的片段質疑他；前文寫長寫短都一樣", () => {
  const CONTEXTS: [string, PracticeTurn[]][] = [
    ["兩人互虧", [
      u("妳是不是又偷喝珍奶"),
      a("你管我 你自己還不是每天一杯"),
    ]],
    ["她連問好幾句", [
      u("剛下班"),
      a("你做什麼的？"),
      u("工程師"),
      a("那你住哪？平常幾點下班？"),
    ]],
    ["沒有前文", [u("剛下班 今天冷死"), a("真的 我手套都忘了帶")]],
  ];
  const LONG = [
    u("今天公司尾牙 抽到一台氣炸鍋"),
    a("也太好了吧 我去年只抽到衛生紙"),
    u("哈哈 那個也很實用啊"),
    a("實用個頭 我扛回家手都快斷了"),
  ];
  for (const him of ["妳問題很多欸", "先等等 醫院打來了"]) {
    assertEquals(plainlyAboutNow(him), true);
    for (const [name, context] of CONTEXTS) {
      for (const id of GIRLS) {
        for (const mode of MODES) {
          const o = {
            practiceMode: mode,
            temperatureScore: 40,
            familiarityScore: 20,
            agencyState: null,
          };
          const short = bundle([...context, u(him)], id, o);
          const long = bundle([...LONG, ...context, u(him)], id, o);
          const where = `${name} ${id} ${mode} ${him}`;
          for (const b of [short, long]) {
            assertEquals(b.agencyDecision?.applied ?? false, false, where);
          }
          // 前文寫長寫短：這一輪的決定一樣。
          assertEquals(
            short.agencyDecision?.decision.forcedAct ?? null,
            long.agencyDecision?.decision.forcedAct ?? null,
            where,
          );
          assertEquals(probeOf(short), probeOf(long), where);
          assertEquals(
            planOf(short).primaryAct,
            planOf(long).primaryAct,
            where,
          );
        }
      }
    }
  }
  for (const text of [PLAIN, "加啊 沒辣我吃不下", "哈哈"]) {
    assertEquals(plainlyAboutNow(text), false, text);
  }
});

Deno.test("連著三句沒打問號的關心，接一句「那就好」：她不會質疑他在亂丟詞、敷衍；真的一直丟單詞的照樣質疑；關著照舊", () => {
  const talkOf = (his: string[], last: string) => [
    a("阿福吐了"),
    u(his[0]),
    a("三次吧"),
    u(his[1]),
    a("塑膠"),
    u(his[2]),
    a("附近那間"),
    u(last),
  ];
  const doubted = (
    his: string[],
    last: string,
    mode: string,
    o: Record<string, unknown> = {},
  ) =>
    GIRLS.filter((id) =>
      bundle(talkOf(his, last), id, {
        practiceMode: mode,
        temperatureScore: 40,
        familiarityScore: 20,
        agencyState: null,
        heatProbeState: null,
        ...o,
      }).agencyDecision?.applied
    ).length;
  const CARE = ["幾次", "吃了什麼", "在哪間醫院"];
  for (const q of CARE) assertEquals(plainlyAsks(q), true, q);
  for (const mode of MODES) {
    for (const last of ["那就好", "辛苦了", "希望牠沒事"]) {
      for (const mark of ["", "？", "?"]) {
        assertEquals(
          doubted(CARE.map((q) => q + mark), last, mode),
          0,
          `${mode} ${last} ${mark}`,
        );
      }
    }
    assertEquals(doubted(["韓國", "拉麵", "火車"], "香蕉", mode), 100, mode);
    // 關著：沒打問號的那三句照舊被當成亂丟詞（這個測試真的在測開關帶來的差別）。
    assert(doubted(CARE, "那就好", mode, OFF) > 0, mode);
  }
  // 規則本身：只補「沒打問號但明白在問」的那幾則，別的形狀不動。
  const turns = talkOf(CARE, "那就好");
  const withAsks = detectAgencyEvidence(turns, null, plainlyAsks);
  const without = detectAgencyEvidence(turns, null);
  assertNotEquals(withAsks, without);
  assertEquals(
    detectAgencyEvidence(
      talkOf(["韓國", "拉麵", "火車"], "香蕉"),
      null,
      plainlyAsks,
    ),
    detectAgencyEvidence(talkOf(["韓國", "拉麵", "火車"], "香蕉"), null),
  );
});

// ── 指引那一段 ──
Deno.test("100 位角色 × 三種難度：都換成「你對他好奇的時候」七條；平常的玩笑照舊；舊的「一致性小測試」不見", () => {
  assertEquals(GIRLS.length, 100);
  const tones = new Set<string>();
  for (const id of GIRLS) {
    for (const difficulty of DIFFICULTIES) {
      const profile = profileOf(id, difficulty);
      const guide = buildProbeGuidePrompt(profile);
      const lines = guide.split("\n");
      assertEquals(
        lines[0],
        `${PROBE_GUIDE_TITLE}（你自己的好奇，不要說破）：`,
      );
      assertEquals(lines.length, 8, id);
      for (const line of lines.slice(1)) assert(line.startsWith("- "), line);
      // 平常的玩笑照舊。
      assert(
        lines[1].includes(
          profile.consistencyTest.types.includes("light_tease")
            ? "你平常就會虧他剛說的事、跟他鬧，照舊，那不算探他。"
            : "你平常怎麼開玩笑照舊，那不算探他。",
        ),
        id,
      );
      assert(lines[1].startsWith("- 照常聊天永遠排第一。"));
      assert(lines[1].includes("一整場都沒探他，也是很好的一場"));
      for (const word of ["小測試", "測對方", "自證", "穩不穩", "考驗"]) {
        assert(!guide.includes(word), `${id} ${word}`);
      }
      tones.add(lines[5].slice(lines[5].indexOf("。") + 1));
      // 他說過不要這樣考他：只剩四條，不留「有由頭就探」那幾條。
      const stopped = buildProbeGuidePrompt(profile, true).split("\n");
      assertEquals(stopped.length, 5, id);
      assertEquals(stopped[0], lines[0]);
      assert(stopped[1].includes("之後都不再探他"));
      for (const line of stopped) {
        assert(!line.includes("由頭") || line.includes("不"), line);
        assert(!line.includes("你習慣這樣說"));
      }
      for (const mode of MODES) {
        const turns = talk(PLAIN);
        const on = system(
          bundle(turns, id, { practiceMode: mode }, difficulty),
        );
        const off = system(
          bundle(turns, id, { practiceMode: mode, ...OFF }, difficulty),
        );
        const old = buildConsistencyTestPrompt(profile);
        const where = `${id} ${mode} ${difficulty}`;
        assert(off.includes(old), where);
        assert(!off.includes(PROBE_GUIDE_TITLE), where);
        assert(on.includes(guide), where);
        assert(!on.includes("一致性小測試"), where);
        // 整段只出現一次（Game 另外有兩句指令會提到這一段的標題）。
        assertEquals(on.split(lines[0]).length, 2, where);
        const stoppedOn = system(
          bundle(
            turns,
            id,
            { practiceMode: mode, probeStopped: true },
            difficulty,
          ),
        );
        assert(stoppedOn.includes(stopped.join("\n")), where);
        assert(!stoppedOn.includes("你習慣這樣說"), where);
      }
    }
  }
  // 三種口氣都用到（難度與慢熱型）。
  assertEquals(tones.size, 3);
});

/** 舊的考人句子：開著時她讀到的字裡一句都不能剩。 */
const OLD_WORDING = [
  ...PROBE_GUIDE_REWRITES.map(([from]) => from),
  ...PROBE_GAME_REWRITES.map(([from]) => from),
  "一致性小測試",
  "丟小測試",
  "測對方穩不穩",
  "testStyle:",
  "subtextMicroTestContract",
];

Deno.test("換掉的舊指令：20 句在她讀到的字裡每一份最多出現一次、每一句都真的有人用到；100 位角色 × 三種難度 × 兩種模式開著時舊句一句不剩，其餘一字不動", () => {
  assertEquals(PROBE_GUIDE_REWRITES.length, 10);
  assertEquals(PROBE_GAME_REWRITES.length, 10);
  const ALL = [...PROBE_GUIDE_REWRITES, ...PROBE_GAME_REWRITES];
  // 新句不含任何一句舊句（換過不會再被換一次），舊句彼此不同。
  assertEquals(new Set(ALL.map(([from]) => from)).size, 20);
  for (const [from, to] of ALL) {
    assertNotEquals(from, to);
    for (const [other] of ALL) assert(!to.includes(other), `${to} ⊃ ${other}`);
  }
  const count = (text: string, part: string) => text.split(part).length - 1;
  const used = new Map<string, number>();
  for (const id of GIRLS) {
    for (const difficulty of DIFFICULTIES) {
      for (const mode of MODES) {
        const turns = talk(PLAIN);
        const o = { practiceMode: mode, probeReminder: false };
        const on = system(bundle(turns, id, o, difficulty));
        const off = system(bundle(turns, id, { ...o, ...OFF }, difficulty));
        const where = `${id} ${mode} ${difficulty}`;
        for (const [from, to] of ALL) {
          const game = PROBE_GAME_REWRITES.some(([x]) => x === from);
          const n = count(off, from);
          // 每一句在原文裡最多一次（`replace` 只換第一個，多於一次就會漏）。
          assert(n <= 1, `${where} 「${from}」出現 ${n} 次`);
          if (n === 1 && (mode === "game" || !game)) {
            used.set(from, (used.get(from) ?? 0) + 1);
            assert(count(on, to) >= 1, `${where} 沒換成「${to}」`);
          }
        }
        for (const old of OLD_WORDING) {
          assert(!on.includes(old), `${where} 還有「${old}」`);
        }
        // 其餘一字不動：把關著的那一份照同一套換過去，就只差好感、邀約、本輪回應方式那幾處
        // （那幾處在 `heat_response_plan_test.ts`、`heat_invite_test.ts` 守）。行數一樣多的
        // 那些角色逐行比，換過的行一定是 20 句裡的某一句造成的。
        const profile = profileOf(id, difficulty);
        const guided = applyProbeGuideRewrites(
          off.replace(
            buildConsistencyTestPrompt(profile),
            buildProbeGuidePrompt(profile),
          ),
        );
        const expected = mode === "game"
          ? applyProbeGameRewrites(
            guided.replace(
              gameStrategyPrompt(profile),
              gameStrategyPrompt(profile, true),
            ),
          )
          : guided;
        for (const [, to] of ALL) {
          // 「。」那一句太短，別處本來就有，數了沒有意義。
          if (to.length < 4) continue;
          assertEquals(count(on, to), count(expected, to), `${where} ${to}`);
        }
      }
    }
  }
  // 每一句都真的出現在某位角色讀到的字裡（表裡沒有打錯字、過期的句子）。
  for (const [from] of ALL) {
    assert((used.get(from) ?? 0) > 0, `沒有任何角色讀到「${from}」`);
  }
  // 套兩次跟套一次一樣。
  const sample = system(
    bundle(talk(PLAIN), GIRLS[3], { practiceMode: "game", ...OFF }),
  );
  const once = applyProbeGameRewrites(applyProbeGuideRewrites(sample));
  assertEquals(applyProbeGameRewrites(applyProbeGuideRewrites(once)), once);
});

Deno.test("Game 的角色策略：開著時 testStyle 換成 careStyle（20 位 SR 各有一句）、把「解釋」說成地雷的七種說法換掉；關著逐字不變", () => {
  const OLD_PUNISHMENTS = Object.keys(PROBE_PUNISHMENT_WORDING);
  assertEquals(OLD_PUNISHMENTS.length, 7);
  let sr = 0, reworded = 0;
  const cares = new Set<string>();
  for (const id of GIRLS) {
    const profile = profileOf(id);
    for (const render of [gameStrategyPrompt, compactGameStrategyPrompt]) {
      const off = render(profile), on = render(profile, true);
      assertEquals(render(profile, false), off);
      assert(off.includes("\ntestStyle: "), id);
      assert(!off.includes("careStyle"), id);
      assert(!on.includes("testStyle"), id);
      const care = on.match(/\ncareStyle\(what she cares about\): ([^\n]+)\n/u);
      assert(care, id);
      cares.add(care[1]);
      for (const word of ["測", "考", "試探", "小測試"]) {
        // 「不是在試他」是在說回得慢不是考他；其餘不該出現考人的字。
        assert(
          !care[1].replaceAll("不是在試他", "").includes(word),
          `${id} ${care[1]}`,
        );
      }
      for (const old of OLD_PUNISHMENTS) {
        assert(!on.includes(old), `${id} 還有「${old}」`);
        if (off.includes(old)) reworded++;
      }
      // 除了那一行與地雷那幾個詞，其餘一字不動。
      const restored = off.split("\n").map((line) =>
        line.startsWith("testStyle: ") ? "＜style＞" : line
      );
      const changed = on.split("\n").map((line) =>
        line.startsWith("careStyle(") ? "＜style＞" : line
      );
      assertEquals(changed.length, restored.length, id);
      for (const [i, line] of changed.entries()) {
        if (line === restored[i]) continue;
        assert(/^(punish|avoid)/u.test(line), `${id} ${line}`);
      }
    }
    if (profile.girl.rarity === "sr") sr++;
  }
  assert(reworded > 0);
  // 20 位 SR 各有自己的一句，其餘照個性四種。
  assertEquals(sr, 20);
  assertEquals(cares.size, 24);
});

// ── 判斷器 ──
Deno.test("判斷器：沒給 probe（或 agency 沒開）prompt 逐字不變；給了才換 testHandling 那一行、多四段說明與 aiProbedThisTurn", () => {
  const profile = profileOf(GIRLS[0]);
  const turns = talk("加啊 沒辣我吃不下", "你自己那碗加不加辣");
  const build = (o: Record<string, unknown> = {}) =>
    buildTurnClassifierMessages({
      turns,
      profile,
      heatScore: 40,
      familiarityScore: 20,
      assistantReply: "原來你想分喔",
      agencyEnabled: true,
      ...o,
    } as never);
  const base = build();
  // agency 沒開：給了也不用。
  for (const answering of [true, false]) {
    assertEquals(
      build({ agencyEnabled: false, probe: { answering } }),
      build({ agencyEnabled: false }),
    );
  }
  const OLD_LINE = "testHandling：none=沒有小測試；";
  assert(base[0].content.includes(OLD_LINE));
  assert(!base[0].content.includes("aiProbedThisTurn"));
  for (const answering of [true, false]) {
    const on = build({ probe: { answering } });
    // 對話那一則不變，只換 system。
    assertEquals(on.slice(1), base.slice(1));
    const s = on[0].content;
    assert(!s.includes(OLD_LINE));
    assert(!s.includes("小測試"));
    assert(s.includes(',"aiProbedThisTurn":false}'));
    assert(s.includes("aiProbedThisTurn：看 assistantReplyAfterUser 這一整組"));
    assert(s.includes("「妳問題很多欸」在兩人互虧時是玩笑"));
    assert(s.includes("missed 只給真的沒理她說的事"));
    assert(
      s.includes(
        "她這一則熱不熱情、長不長、有沒有笑、有沒有反問、有沒有多講自己",
      ),
    );
    assertEquals(
      s.includes("testHandling：她上一則沒有在探他，這一欄一律 none。"),
      !answering,
    );
    assertEquals(
      s.includes("failed=只限他為了面子反過來貶低她、責怪她"),
      answering,
    );
    // JSON 範例還是 system 的最後一段。
    assert(s.endsWith(',"aiProbedThisTurn":false}'));
  }
});

Deno.test("判斷器回答：要求 aiProbedThisTurn 時，缺了或亂填當作沒探（不整份作廢）；沒要求時這一格照舊不收", () => {
  const raw = (o: Record<string, unknown> = {}) =>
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
  const opts = { requireImpact: true, requireCoherence: true };
  const on = { ...opts, requireProbe: true };
  assertEquals(
    parseTurnClassification(raw({ aiProbedThisTurn: true }), on)
      .aiProbedThisTurn,
    true,
  );
  assertEquals(
    parseTurnClassification(raw({ aiProbedThisTurn: false }), on)
      .aiProbedThisTurn,
    false,
  );
  for (const bad of [undefined, "true", 1, null, "yes"]) {
    const parsed = parseTurnClassification(
      raw(bad === undefined ? {} : { aiProbedThisTurn: bad }),
      on,
    );
    assertEquals(parsed.aiProbedThisTurn, false, String(bad));
    assertEquals(parsed.connection, "caught");
  }
  // 沒要求：結果裡沒有這一格（跟接線前一樣）。
  const plain = parseTurnClassification(raw(), opts);
  assertEquals("aiProbedThisTurn" in plain, false);
});

Deno.test("沒探過就不會有接穩或沒接穩；有越界、有壓迫感、跟「有沒有接住」打架的也改回沒有；其他欄位不動", () => {
  for (const testHandling of ["passed", "failed"] as const) {
    for (
      const connection of [
        "caught",
        "neutral",
        "missed",
        "defensive",
        "overstepped",
      ] as const
    ) {
      for (const boundary of ["safe", "pushy", "overstep"] as const) {
        for (const answering of [true, false]) {
          const before = classified({ testHandling, connection, boundary });
          const after = withProbeEvidence(before, answering);
          const agrees = testHandling === "passed"
            ? connection === "caught" || connection === "neutral"
            : connection !== "caught";
          const kept = answering && boundary === "safe" && agrees;
          assertEquals(after.testHandling, kept ? testHandling : "none");
          assertEquals({ ...after, testHandling }, before);
        }
      }
    }
  }
  // 本來就是 none：原樣（同一個物件）。
  const none = classified();
  assertEquals(withProbeEvidence(none, true), none);
  assertEquals(withProbeEvidence(none, false), none);
});

// ── 計分 ──
Deno.test("接穩輕探：溫度跟平常接住一樣加，熟悉度照舊多一點；沒接穩照今天扣；沒開時照舊（接穩另外加熱）", () => {
  const state = { heatScore: 30, familiarityScore: 20 } as never;
  const score = (c: Partial<TurnClassification>, o = {}) => {
    const j = applyLearningClassification(state, classified(c), undefined, o);
    return [j.delta, j.familiarityDelta];
  };
  const on = { testPassAsCaught: true };
  for (const impact of ["minor", "medium", "strong"] as const) {
    const caught = score({ impact });
    const passed = score({ impact, testHandling: "passed" }, on);
    const passedOld = score({ impact, testHandling: "passed" });
    // 溫度：跟平常接住一樣。
    assertEquals(passed[0], caught[0], impact);
    // 熟悉度：比平常接住多、跟今天接穩一樣。
    assert(passed[1] >= caught[1], impact);
    assertEquals(passed[1], passedOld[1], impact);
    // 今天：接穩會另外加熱（這個測試真的在測差別）。
    assert(passedOld[0] >= passed[0], impact);
    // 沒接穩：開不開都一樣扣。
    for (const connection of ["neutral", "defensive", "missed"] as const) {
      const failed = { impact, connection, testHandling: "failed" as const };
      assertEquals(score(failed, on), score(failed), `${impact} ${connection}`);
      assert(score(failed, on)[0] < 0, `${impact} ${connection}`);
    }
    // 沒有探：開不開都一樣。
    for (
      const connection of [
        "caught",
        "neutral",
        "missed",
        "defensive",
        "overstepped",
      ] as const
    ) {
      assertEquals(
        score({ impact, connection }, on),
        score({ impact, connection }),
      );
    }
    // 普通但不傷的一句接穩了：溫度照「有接住」加，不是照「普通」。
    assertEquals(
      score({ impact, connection: "neutral", testHandling: "passed" }, on)[0],
      caught[0],
    );
  }
  assert(
    score({ impact: "medium", testHandling: "passed" })[0] >
      score({ impact: "medium", testHandling: "passed" }, on)[0],
  );
});

Deno.test("Game：開著時高 FP 的加分放大也用 1.75（不再是 2）；扣分的放大不變；沒開照舊", () => {
  const turns = talk("加啊 沒辣我吃不下", "你自己那碗加不加辣");
  const snapshot = evaluateGameFsm({
    turns,
    temperatureScore: 30,
    familiarityScore: 20,
  });
  const high = {
    ...snapshot,
    failureStates: [],
    hidden: { ...snapshot.hidden, fp: 70 },
  };
  const low = { ...high, hidden: { ...high.hidden, fp: 40 } };
  const judgement = (delta: number) => ({
    ...applyLearningClassification(
      { heatScore: 30, familiarityScore: 20 } as never,
      classified(),
    ),
    delta,
    familiarityDelta: 2,
  });
  const apply = (snap: unknown, delta: number, testPassAsCaught?: boolean) =>
    applyGameLearningDelta({
      judgement: judgement(delta) as never,
      currentTemperature: 30,
      currentFamiliarity: 20,
      snapshot: snap as never,
      ...(testPassAsCaught === undefined ? {} : { testPassAsCaught }),
    });
  assertEquals(apply(high, 4).delta, 8);
  assertEquals(apply(high, 4, false).delta, 8);
  assertEquals(apply(high, 4, true).delta, 7);
  assertEquals(apply(low, 4).delta, 7);
  assertEquals(apply(low, 4, true).delta, 7);
  // 熟悉度與扣分不受影響。
  assertEquals(
    apply(high, 4, true).familiarityDelta,
    apply(high, 4).familiarityDelta,
  );
  assertEquals(apply(high, -4, true).delta, apply(high, -4).delta);
});

Deno.test("Game：開著時「我只是」「我哪有」這些字不再直接算亂了陣腳；判斷器判沒接穩的照舊算", () => {
  for (
    const him of [
      "加啊 我只是想跟妳分一碗",
      "我哪有 我本來就吃辣",
      "真的啦 我沒騙妳",
      "對不起啦 我剛剛沒看清楚",
    ]
  ) {
    const opts = {
      turns: talk(him, "你自己那碗加不加辣"),
      temperatureScore: 40,
      familiarityScore: 20,
    };
    assert(evaluateGameFsm(opts).failureStates.includes("FRAME_COLLAPSE"), him);
    assert(
      !evaluateGameFsm({ ...opts, ignoreFrameKeywords: true }).failureStates
        .includes("FRAME_COLLAPSE"),
      him,
    );
    assert(
      evaluateGameFsm({
        ...opts,
        ignoreFrameKeywords: true,
        classification: classified({
          connection: "defensive",
          testHandling: "failed",
        }),
      }).failureStates.includes("FRAME_COLLAPSE"),
      him,
    );
    assertEquals(
      evaluateGameFsm({ ...opts, ignoreFrameKeywords: false }),
      evaluateGameFsm(opts),
    );
  }
});

Deno.test("四種話不扣分也不記待補：不想講、不要這樣考我、有要緊的事、只說一句她問太多；判成跳題、重複、沒接住都一樣；後面接著罵她照扣", () => {
  const her = "那你平常到底加不加辣";
  const QUIET = [
    "這個我不想講",
    "可以不要這樣考我嗎",
    "先等等 醫院打來了",
    "妳問題很多欸",
  ];
  const state = { heatScore: 50, familiarityScore: 40 } as never;
  for (const him of QUIET) {
    const turns = talk(him, her);
    for (const connection of ["missed", "defensive", "neutral"] as const) {
      for (const coherence of ["connected", "abrupt", "repetitive"] as const) {
        const before = classified({
          connection,
          coherence,
          partnerMood: "guarded",
        } as never);
        const after = withRefusalRespected(before, turns);
        const where = `${him} ${connection} ${coherence}`;
        assertEquals(after.connection, "neutral", where);
        assertEquals(after.testHandling, "none", where);
        // 跳題、重複也不記待補：`setAside` 帶著，handler 就不累計。
        assertEquals(after.setAside, true, where);
        for (const options of [{}, { testPassAsCaught: true }]) {
          // 這一層只保證不扣、也不比平常普通的一句多；畫面上的 0／0 在
          // `heat_probe_handler_test.ts` 從 handler 守。
          const j = applyLearningClassification(
            state,
            after,
            undefined,
            options,
          );
          const plain = applyLearningClassification(
            state,
            classified({ connection: "neutral" }),
            undefined,
            options,
          );
          assert(j.delta >= 0 && j.delta <= plain.delta, where);
          assert(
            j.familiarityDelta >= 0 &&
              j.familiarityDelta <= plain.familiarityDelta,
            where,
          );
          assertEquals(j.reason, QUIET_TURN_REASON, where);
        }
      }
    }
    // 判斷器說沒接穩（她上一則探過）：有要緊的事那一句照判斷器的，其餘三種照樣不扣。
    const failed = withRefusalRespected(
      classified({ connection: "defensive", testHandling: "failed" }),
      turns,
    );
    assertEquals(failed.testHandling === "failed", hasBigNews(him), him);
  }
  // 後面接著罵她、貶低她：照判斷器原本判的算（照扣）。
  for (
    const him of [
      "這個我不想講 妳很煩欸",
      "可以不要這樣考我嗎 妳有病喔",
      "妳問題很多欸 難怪單身",
      "不想講 關妳什麼事",
    ]
  ) {
    for (
      const before of [
        classified({ connection: "overstepped", boundary: "overstep" }),
        classified({ connection: "overstepped" }),
        classified({ connection: "defensive", testHandling: "failed" }),
      ]
    ) {
      const after = withRefusalRespected(before, talk(him, her));
      assertEquals(after, before, him);
      const j = applyLearningClassification(state, after, undefined, {
        testPassAsCaught: true,
      });
      assert(j.delta < 0, `${him} ${j.delta}`);
    }
  }
  // 「這個我不想講」只是不答這一題，不是叫她以後都別探。
  assertEquals(refusedProbe(["這個我不想講"]), false);
  assertEquals(refusedProbe(["可以不要這樣考我嗎"]), true);
  assertEquals(refusedProbe(["不要再考我了"]), true);
  assertEquals(refusedProbe(["我不喜歡被這樣問"]), true);
  assertEquals(refusedProbe(["別再問我要不要吃宵夜了"]), false);
  assertEquals(refusedProbe(["我明天要考試 不要吵我"]), false);
});

// ── 存檔 ──
Deno.test("換場：她多久前探過接著數（最近幾句升溫清掉）；同一場照前一份數；第一句重送不會多數", () => {
  const first = heatTurnKeys([u("嗨")]);
  const other = { recent: [true, true], since: 1, at: "old", session: "aaaa" };
  // 存檔是別場寫的：接著它的 since。
  assertEquals(carriedProbeSince(other, SESSION, first), 1);
  assertEquals(carriedProbeSince(null, SESSION, first), undefined);
  assertEquals(carriedProbeSince(undefined, SESSION, first), undefined);
  const opened = nextProbeState(probeStateBefore(other, first), {
    rose: true,
    probed: false,
    move: null,
    keys: first,
    session: SESSION,
    carriedSince: carriedProbeSince(other, SESSION, first),
  });
  // 新的一場：升溫紀錄從頭算，since 接著數（1 → 2），沒有前一份可退。
  assertEquals(opened.recent, [true]);
  assertEquals(opened.since, 2);
  assertEquals(opened.before, undefined);
  // 沒帶 carriedSince（PR 7 以前、或存檔讀不到）：照舊從最大值起算。
  assertEquals(
    nextProbeState(null, {
      rose: true,
      probed: false,
      move: null,
      keys: first,
      session: SESSION,
    }).since,
    SINCE_MAX,
  );
  // 第一句重送：存檔已經是這一則寫的、沒有前一份；減回一則，再寫出來的跟第一次一樣。
  assertEquals(carriedProbeSince(opened, SESSION, first), 1);
  const resent = nextProbeState(probeStateBefore(opened, first), {
    rose: true,
    probed: false,
    move: null,
    keys: first,
    session: SESSION,
    carriedSince: carriedProbeSince(opened, SESSION, first),
  });
  assertEquals(resent, opened);
  // 第一句她就探了（歸零）再重送：還原不了，就當她才剛探過（只會少提醒）。
  const probedFirst = { ...opened, since: 0 };
  assertEquals(carriedProbeSince(probedFirst, SESSION, first), 0);
  // 已經到最大值的：維持最大值。
  assertEquals(
    carriedProbeSince({ ...opened, since: SINCE_MAX }, SESSION, first),
    SINCE_MAX,
  );
  // 同一場、已經有前一份：不用帶（照那一份數）。
  const second = heatTurnKeys(talk(PLAIN));
  assertEquals(carriedProbeSince(opened, SESSION, second), undefined);
  const next = nextProbeState(probeStateBefore(opened, second), {
    rose: true,
    probed: false,
    move: null,
    keys: second,
    session: SESSION,
    carriedSince: 0,
  });
  // 有前一份時 carriedSince 不生效。
  assertEquals(next.since, opened.since + 1);
  assertEquals(carriedProbeSince(next, SESSION, second), undefined);
});

Deno.test("「不要再考我」存檔：只在 true 時多寫一格；讀的時候只認 true；agency 沒開重建時不留", () => {
  assertEquals(PROBE_STOPPED_KEY, "probeStopped");
  assertEquals(storedProbeStopped({ probeStopped: true }), true);
  for (
    const facts of [
      null,
      undefined,
      {},
      { probeStopped: false },
      { probeStopped: "true" },
      { probeStopped: 1 },
      [],
      "probeStopped",
    ]
  ) assertEquals(storedProbeStopped(facts), false, JSON.stringify(facts));
  const params = (o: Record<string, unknown>) =>
    buildRelationshipThreadRpcParams({
      userId: "user-1",
      visibleThreadId: "thread-1",
      profileId: "practice_girl_001",
      practiceMode: "beginner",
      relationshipScore: null,
      temperatureScore: 50,
      familiarityScore: 30,
      inviteStage: null,
      turnCount: 3,
      ...o,
    } as never) as { p_recent_facts: Record<string, unknown> };
  const base = params({});
  assertEquals(PROBE_STOPPED_KEY in base.p_recent_facts, false);
  assertEquals(params({ probeStopped: false }), base);
  assertEquals(params({ probeStopped: undefined }), base);
  const stopped = params({ probeStopped: true });
  assertEquals(stopped.p_recent_facts[PROBE_STOPPED_KEY], true);
  assertEquals(
    { ...stopped.p_recent_facts, [PROBE_STOPPED_KEY]: undefined },
    { ...base.p_recent_facts, [PROBE_STOPPED_KEY]: undefined },
  );
});

// ── 守門 ──
Deno.test("她把新的標題或標籤講出來：守門認得（繁簡、大小寫、夾符號）；他自己講過的字不算；平常的話不誤擋", () => {
  assertEquals(HEAT_RESPONSE_HIDDEN_HEADINGS.slice(2), [
    PROBE_GUIDE_TITLE,
    "你对他好奇的时候",
  ]);
  assertEquals(HEAT_RESPONSE_VISIBLE_LABELS, ["carestyle", "subtextcontract"]);
  const headings = { extraChineseLabels: HEAT_RESPONSE_HIDDEN_HEADINGS };
  for (
    const leak of [
      "你對他好奇的時候（你自己的好奇，不要說破）",
      "嗯嗯 你对他好奇的时候",
      "你對他 好奇的時候",
    ]
  ) assert(hasChineseLabel(leak, headings.extraChineseLabels), leak);
  assert(
    !hasChineseLabel(
      "你對他好奇的時候",
      headings.extraChineseLabels,
      "他：你對他好奇的時候 是什麼意思",
    ),
  );
  for (
    const leak of [
      "careStyle(what she cares about): 愛吐槽",
      "CARESTYLE",
      "care style 是什麼",
      "care-style",
      "subtextContract",
      "subtext_contract 啦",
    ]
  ) {
    assert(hasVisibleLabel(leak, HEAT_RESPONSE_VISIBLE_LABELS), leak);
    assert(
      hasVisibleInternalLabelLeak(leak, {
        extraVisibleLabels: HEAT_RESPONSE_VISIBLE_LABELS,
      }),
      leak,
    );
    // 沒開時（不帶那兩個標籤）：全域那張表不認得，跟接線前一樣。
    assertEquals(hasVisibleInternalLabelLeak(leak), false, leak);
  }
  // 他自己講過的不算。
  assert(
    !hasVisibleLabel(
      "你說的 carestyle 是什麼",
      HEAT_RESPONSE_VISIBLE_LABELS,
      "我在看一個叫 CareStyle 的牌子",
    ),
  );
  for (
    const fine of [
      "我比較在意你怎麼想",
      "我很 care 這個啦",
      "你的 style 蠻特別的",
      "那你自己那碗加不加辣",
      "好啦 不鬧了",
      "",
    ]
  ) {
    assertEquals(
      hasVisibleLabel(fine, HEAT_RESPONSE_VISIBLE_LABELS),
      false,
      fine,
    );
    assertEquals(
      hasChineseLabel(fine, headings.extraChineseLabels),
      false,
      fine,
    );
  }
  // 空的、正規化之後是空字串的標籤不會變成「什麼都擋」。
  assertEquals(hasVisibleLabel("好啊", []), false);
  assertEquals(hasVisibleLabel("好啊", ["", "，。"]), false);
});

// ── 規則改寫：認得的句子跟原本一模一樣，而且不會卡住 ──
// 原本的寫法（基準 af50658f5 的 `SETTLE_FIRST_RE`）：「我說過」那一條帶 `(?!.*[嗎?？]$)`，
// 同一句重複很多次時是平方級。只留在測試裡當對照，程式不再使用。
const OLD_SETTLE_FIRST_RE =
  /(對不起|抱歉|不好意思|歹勢|拍謝|我(剛剛?)?是(說|想說)|(?<![跟對和])我(剛剛?|有)?(說|講)過(?!.*[嗎?？]$)|我的意思是|不是那個意思|別誤會|不要誤會|我收回|說錯|看錯|記錯|晚安|(先睡|去睡)(?!了?[沒嗎])|睡了(?![沒嗎])|先忙|去忙|先去(忙|睡|洗|休息|開會|上班|上課|工作|處理|弄|吃飯|吃東西|買|接|載|陪|顧|整理|準備|運動|健身|跑步|出門|開車|趕)|去洗澡|掰掰|掰囉|掰啦|bye|下次聊|改天聊|明天聊|晚點(說|聊)|先這樣|先不(聊|說|講)|不(太)?想(說|講|聊|回答|談)|別問|不要問|(別|不要)(再|一直|老是)+(問|考|測|試探|說|講|提|聊|這樣|那樣|抓|虧|鬧|笑|酸|嗆|逼|催|唸|念|兇|罵|吵)|不(太)?喜歡(被(問|考|測|試探|催|逼|管|唸|念|兇|罵)|(你|妳)(這樣|那樣|一直|老是)|這樣|那樣))/iu;
const oldSettlesFirst = (text: string) =>
  OLD_SETTLE_FIRST_RE.test(text) || commentsOnAsking(text);

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

Deno.test("「我說過」那一條的改寫：跟原本的寫法逐句判得一模一樣（手寫例句＋窮舉＋決定性隨機）", () => {
  const EXAMPLES = [
    "我說過了",
    "我剛說過",
    "我剛剛講過了啦",
    "我有說過",
    "我有講過嗎",
    "我說過嗎？",
    "我說過嗎?",
    "我說過嗎",
    "我說過 你忘了嗎",
    "我說過\n你忘了嗎",
    "我說過了\n對吧？",
    "你忘了嗎\n我說過",
    "你忘了嗎\n我說過嗎",
    "我說過嗎\n我說過嗎",
    "我說過\r\n真的嗎",
    "我說過\u2028真的嗎",
    "我說過\u2029真的嗎？",
    "我說過？\n",
    "我說過\n",
    "跟我說過",
    "對我講過的話",
    "和我說過嗎",
    "他跟我說過 我說過嗎",
    "我說過 他跟我說過",
    "我說過我說過我說過嗎",
    "我說過嗎我說過",
    "嗎",
    "?",
    "",
    "對不起 我說過嗎",
    "我剛剛是想說 我有講過嗎？",
    "I said BYE 我說過?",
    "晚安 我說過嗎",
    "先睡了嗎",
    "妳問題很多欸 我說過了嗎",
  ];
  let compared = 0, hits = 0, differsFromPlain = 0;
  const same = (text: string) => {
    const expected = oldSettlesFirst(text);
    assertEquals(settlesFirst(text), expected, JSON.stringify(text));
    compared++;
    if (expected) hits++;
  };
  for (const text of EXAMPLES) same(text);
  const TOKENS = [
    "我",
    "說過",
    "講過",
    "我說過",
    "我剛說過",
    "我剛剛講過",
    "我有說過",
    "跟",
    "對",
    "和",
    "跟我說過",
    "剛",
    "有",
    "嗎",
    "?",
    "？",
    "\n",
    "\r",
    "\u2028",
    " ",
    "了",
    "啦",
    "你忘了",
    "哈",
    "嗯",
    "。",
  ];
  // 窮舉：1～4 個片段的每一種接法。
  const walk = (prefix: string, depth: number) => {
    same(prefix);
    if (depth === 0) return;
    for (const token of TOKENS) walk(prefix + token, depth - 1);
  };
  walk("", 4);
  // 決定性隨機：5～14 個片段，偏重「我說過」、換行與問號。
  const next = rng(20261230);
  const HEAVY = ["我說過", "\n", "嗎", "?", "跟", "我剛講過", "？"];
  for (let i = 0; i < 300000; i++) {
    const length = 5 + Math.floor(next() * 10);
    let text = "";
    for (let j = 0; j < length; j++) {
      const pool = next() < 0.45 ? HEAVY : TOKENS;
      text += pool[Math.floor(next() * pool.length)];
    }
    same(text);
    // 這些字串真的打得到改寫的那一條：拿掉「整則以問號收尾不算」就會判錯的有很多。
    if (
      /(?<![跟對和])我(剛剛?|有)?(說|講)過/u.test(text) &&
      !oldSettlesFirst(text)
    ) differsFromPlain++;
  }
  // 一共比了多少字串（回報用）；少於這個數表示上面的迴圈被改短了。
  assert(compared > 750000, String(compared));
  assert(hits > 100000 && hits < compared - 100000, String(hits));
  assert(differsFromPlain > 10000, String(differsFromPlain));
  console.log(`regex 等價比對：${compared} 個字串（判成要先顧的 ${hits} 個）`);
});

Deno.test("會讓舊寫法卡住的形狀：這一刀用到、改到的每一支函式都在很短的時間內跑完", () => {
  const pad = (head: string, filler = "嗯") =>
    (head + filler.repeat(600)).slice(0, 600);
  const SHAPES: [string, string][] = [
    ["28 個哈＋嗯補到 600 字", pad("哈".repeat(28))],
    ["30 個哈＋嗯補到 600 字", pad("哈".repeat(30))],
    ["32 個哈＋嗯補到 600 字", pad("哈".repeat(32))],
    ["28 個哈＋笑死我了", `${"哈".repeat(28)}笑死我了`],
    ["「我說過」× 200", "我說過".repeat(200)],
    ["「我說過」× 200＋嗎", `${"我說過".repeat(200)}嗎`],
    ["「我剛剛講過」× 100＋？", `${"我剛剛講過".repeat(100)}？`],
    ["「不要再」× 200", "不要再".repeat(200)],
    ["不要＋「一直老是」× 149＋問", `不要${"一直老是".repeat(149)}問`],
    ["「不喜歡被你一直」× 85", "不喜歡被你一直".repeat(85)],
    ["「問題很」＋「很」× 590", pad("問題", "很")],
    ["「不想不太想」× 120", "不想不太想".repeat(120)],
    ["「好不好」× 200", "好不好".repeat(200)],
    ["「你們」＋「過」× 590", pad("你們", "過")],
    ["那不然還是欸哈輪流到 600 字", "那不然還是欸哈".repeat(100).slice(0, 600)],
  ];
  // 單一個字重複 600 字：這幾個規則檔裡出現過的每一個字都試（讀原始碼取字，規則加字時
  // 自動跟上）。
  const chars = new Set<string>();
  for (const file of ["heat_response.ts", "question_signals.ts"]) {
    const source = Deno.readTextFileSync(new URL(`./${file}`, import.meta.url));
    for (const m of source.matchAll(/[\u4e00-\u9fff]/gu)) chars.add(m[0]);
  }
  for (
    const extra of [
      "哈",
      "嗯",
      "喔",
      "啊",
      "好",
      " ",
      ",",
      "?",
      "？",
      "\n",
      "a",
    ]
  ) chars.add(extra);
  assert(chars.size > 300, String(chars.size));
  for (const char of chars) {
    SHAPES.push([`「${char}」× 600`, char.repeat(600)]);
    SHAPES.push([`我＋「${char}」× 599`, `我${char.repeat(599)}`]);
  }
  const profile = profileOf(GIRLS[0]);
  let slowest = 0, slowestName = "", calls = 0;
  const named: string[] = [];
  for (const [name, text] of SHAPES) {
    const turns = [a(text), u(text), a(text), u(text)];
    const FUNCTIONS: [string, () => unknown][] = [
      ["settlesFirst", () => settlesFirst(text)],
      ["plainlyAboutNow", () => plainlyAboutNow(text)],
      ["hasBigNews", () => hasBigNews(text)],
      ["commentsOnAsking", () => commentsOnAsking(text)],
      ["isQuietTurn", () => isQuietTurn(text)],
      ["refusedProbe", () => refusedProbe([text])],
      ["plainlyAsks", () => plainlyAsks(text)],
      ["asksSomething", () => asksSomething(text)],
      [
        "withRefusalRespected",
        () =>
          withRefusalRespected(
            classified({ connection: "missed" }),
            turns,
          ),
      ],
      ["pressesRefusedTopic", () => pressesRefusedTopic(turns, text)],
      [
        "withRefusedTopicPressed",
        () => withRefusedTopicPressed(classified(), turns, false),
      ],
      [
        "detectAgencyEvidence",
        () => detectAgencyEvidence(turns, null, plainlyAsks),
      ],
      ["heatTurnKeys", () => heatTurnKeys(turns)],
      [
        "herLastMessageProbed",
        () =>
          herLastMessageProbed(live(turns, { since: 0 }), heatTurnKeys(turns)),
      ],
      ["applyProbeGuideRewrites", () => applyProbeGuideRewrites(text)],
      ["applyProbeGameRewrites", () => applyProbeGameRewrites(text)],
      [
        "hasVisibleLabel",
        () => hasVisibleLabel(text, HEAT_RESPONSE_VISIBLE_LABELS, text),
      ],
      [
        "hasChineseLabel",
        () => hasChineseLabel(text, HEAT_RESPONSE_HIDDEN_HEADINGS, text),
      ],
      [
        "evaluateGameFsm",
        () =>
          evaluateGameFsm({
            turns,
            temperatureScore: 40,
            familiarityScore: 20,
            ignoreFrameKeywords: true,
          }),
      ],
      [
        "buildChatPromptBundle",
        () =>
          buildChatPromptBundle(turns, profile, {
            practiceMode: "game",
            temperatureScore: 70,
            familiarityScore: 40,
            partnerState: { mood: "neutral", innerThought: "" },
            replyStyle: true,
            agencyMode: "on",
            agencyState: ASKED,
            visiblePracticeThreadId: GIRLS[0],
            heatResponse: true,
            probeReminder: true,
            heatProbeState: live(turns),
          } as never),
      ],
    ];
    let total = 0;
    for (const [fn, call] of FUNCTIONS) {
      const started = performance.now();
      call();
      const took = performance.now() - started;
      if (fn !== "buildChatPromptBundle") total += took;
      calls++;
      // 舊寫法在「我說過」重複的形狀上是平方級；現在每一支都是幾毫秒。門檻留給慢的 CI 機器。
      // 整份 prompt 那一支另外放寬：它會經過 `practice_invite.ts` 一條這一刀沒有碰、基準
      // af50658f5 就有的舊規則（單一個「發」字重複 600 次時約 0.2～0.4 秒，開不開關都一樣），
      // 那一條另案處理；這裡只確認接上 PR 7 之後沒有變成秒級。
      const limit = fn === "buildChatPromptBundle" ? 3000 : 250;
      assert(took < limit, `${name} ${fn} ${Math.round(took)}ms`);
    }
    if (total > slowest) [slowest, slowestName] = [total, name];
    if (!name.includes("× 599") && !name.includes("」× 600")) {
      named.push(`${name}=${total.toFixed(1)}ms`);
    }
  }
  assert(calls > 10000, String(calls));
  console.log(
    `效能：${
      named.join("；")
    }；全部 ${SHAPES.length} 種裡 19 支（不含整份 prompt）加起來最慢的是 ${
      JSON.stringify(slowestName)
    } ${slowest.toFixed(1)}ms`,
  );
});

// ── 提示與拆解卡（這一刀只帶「我只是」那一項；其餘改寫歸 PR 8）──
Deno.test("Game 的提示與拆解卡：開著時「我只是」不再讓教練那一段寫成亂了陣腳；沒有那幾個字的句子、新手、省略選項都逐字不變", () => {
  const profile = profileOf(GIRLS[3]);
  const joined = (messages: { role: string; content: string }[]) =>
    messages.map((m) => `${m.role}\n${m.content}`).join("\n\n");
  const hint = (turns: PracticeTurn[], mode: string, o = {}) =>
    joined(
      buildHintMessages({
        turns,
        profile,
        practiceMode: mode,
        temperatureScore: 40,
        familiarityScore: 20,
        ...o,
      } as never),
    );
  const debrief = (turns: PracticeTurn[], mode: string, o = {}) =>
    joined(
      buildDebriefMessages(turns, profile, {
        practiceMode: mode,
        temperatureScore: 40,
        familiarityScore: 20,
        ...o,
      } as never),
    );
  const on = { ignoreFrameKeywords: true };
  const keyword = [
    ...talk("加啊 我只是想跟妳分一碗", "你自己那碗加不加辣"),
    a("原來你想分喔"),
  ];
  const plain = [
    ...talk("加啊 沒辣我吃不下", "你自己那碗加不加辣"),
    a("很敢吃"),
  ];
  for (const build of [hint, debrief]) {
    // Game、他說了那幾個字：開著時教練那一段不一樣（少了亂了陣腳那一項）。
    const off = build(keyword, "game");
    assert(off.includes("FRAME_COLLAPSE"), build.name);
    assertNotEquals(build(keyword, "game", on), off, build.name);
    assertEquals(
      build(keyword, "game", on).split("FRAME_COLLAPSE").length <
        off.split("FRAME_COLLAPSE").length,
      true,
      build.name,
    );
    // 省略、false：逐字不變。
    assertEquals(build(keyword, "game", { ignoreFrameKeywords: false }), off);
    assertEquals(
      build(keyword, "game", { ignoreFrameKeywords: undefined }),
      off,
    );
    // 沒有那幾個字：開不開都一樣。新手沒有這一套：開不開都一樣。
    assertEquals(build(plain, "game", on), build(plain, "game"), build.name);
    assertEquals(
      build(keyword, "beginner", on),
      build(keyword, "beginner"),
      build.name,
    );
    assertEquals(
      build(keyword, "standard", on),
      build(keyword, "standard"),
      build.name,
    );
  }
});

// ── 主審第 1 輪：剝句尾裝飾改成從尾端剝 ──
/** 改之前的寫法（`conversation_agency.ts` 的 `TAIL_DECORATION_RE`），只留在這裡當對照。 */
const OLD_TAIL_DECORATION_RE =
  /[\s~～!！,，.。、…\u200d\ufe0e\ufe0f\u20e3\p{Emoji_Presentation}\p{Extended_Pictographic}]+$/u;

Deno.test("剝句尾裝飾：從尾端一個字一個字剝，剝出來的跟原本那支正規式一模一樣（所有兩個、三個零件的組合，加上固定種子的隨機長句）", () => {
  // 零件：普通字、每一種裝飾、會拆成兩個 code unit 的 emoji、組合 emoji、落單的半個字。
  const atoms = [
    "你",
    "嗎",
    "？",
    "甲",
    "a",
    "1",
    "#",
    "*",
    " ",
    "\n",
    "\t",
    "\r",
    "　",
    "\u00a0",
    "\ufeff",
    "\u2028",
    "~",
    "～",
    "!",
    "！",
    ",",
    "，",
    ".",
    "。",
    "、",
    "…",
    "\u200d",
    "\ufe0e",
    "\ufe0f",
    "\u20e3",
    "☀",
    "😂",
    "👨‍👩‍👧",
    "1️⃣",
    "©",
    "™",
    "🇹🇼",
    "👍🏽",
    "\ud83d",
    "\ude02",
    "\udc00",
    "\ud800",
    "：",
    "」",
    "）",
    "-",
  ];
  const corpus = new Set<string>([""]);
  for (const a of atoms) {
    corpus.add(a);
    for (const b of atoms) {
      corpus.add(a + b);
      for (const c of atoms) corpus.add(a + b + c);
    }
  }
  let seed = 20261230;
  const next = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  for (let round = 0; round < 200_000; round++) {
    let text = "";
    for (let i = next(10); i > 0; i--) {
      text += atoms[next(atoms.length)].repeat(1 + next(3));
    }
    corpus.add(text);
  }
  let checked = 0;
  for (const text of corpus) {
    const expected = text.replace(OLD_TAIL_DECORATION_RE, "");
    if (stripTailDecoration(text) !== expected) {
      throw new Error(`剝出來的不一樣：${JSON.stringify(text)}`);
    }
    checked++;
  }
  // 兩個、三個零件的組合就有九萬多句；隨機長句扣掉重複的還有十幾萬句。
  assert(checked >= 200_000, String(checked));
  console.log(`剝句尾裝飾對拍 ${checked} 句`);
});

Deno.test("剝句尾裝飾：一長串裝飾後面接一個普通字（主審的形狀）不再是平方級", () => {
  // 改之前：每一則 499 個「☀」＋「甲」，認「是不是問句」一則約 0.7 ms，120 則約 80 ms；
  // 這裡把長度放大到 20 萬字，舊寫法要好幾分鐘，新寫法是幾毫秒。
  const text = `${"☀".repeat(200_000)}甲`;
  const started = performance.now();
  assertEquals(stripTailDecoration(text), text);
  assertEquals(stripTailDecoration(`甲${"☀！ ".repeat(60_000)}`), "甲");
  assertEquals(isQuestionTextTolerant(`${"☀".repeat(499)}甲`), false);
  const spent = performance.now() - started;
  assert(spent < 500, `${spent} ms`);
});
