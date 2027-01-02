// 升溫改版 PR 4（PRACTICE_HEAT_RESPONSE）：溫度接進她這一輪的指令。
//
// 從 `buildChatPromptBundle` 進，看她這一輪的 plan 和收到的字。她實際怎麼講話要靠盲測與
// 真機；這裡只保證她「收到的東西」對：什麼時候有機會多說一句、說什麼、什麼時候不說。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { agencyProfileFor } from "./agency_profile.ts";
import { buildAcquaintanceOrigin } from "./acquaintance_origin.ts";
import {
  BIG_NEWS_LINE,
  DICE,
  HEAT_ASK_LET_GO_LINE,
  HEAT_FEELING_TITLE,
  HEAT_ONE_BUBBLE_LINE,
  HEAT_WARM_DIFFICULTY_LINE,
  heatAskLine,
  heatFeelingPriorityLine,
  heatSelfDescription,
  heatSessionKey,
  heatShareLine,
  heatTurnKeys,
  nextProbeState,
  PROBE_SETTLED_LINE,
  PROBE_TAKE_BACK_LINE,
  type ProbeState,
  probeStateBefore,
  settlesFirst,
  SINCE_MAX,
} from "./heat_response.ts";
import {
  applyProbeGuideRewrites,
  resolvePracticeProfile,
} from "./practice_persona.ts";
import { applyProbeGameRewrites, buildChatPromptBundle } from "./prompt.ts";
import {
  buildConsistencyTestPrompt,
  buildProbeGuidePrompt,
} from "./consistency_prompt.ts";
import { gameStrategyPrompt } from "./game_fsm.ts";
import { STYLE_BY_PROFILE_ID } from "./reply_style.ts";
import {
  detectTurnSignals,
  fnv1a,
  type TurnResponsePlan,
} from "./turn_response_plan.ts";
import type { PracticeTurn } from "./validate.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });
const GIRLS = Object.keys(STYLE_BY_PROFILE_ID);
const MODES = ["beginner", "game"] as const;
const SESSION = heatSessionKey("session-1");
const profileOf = (id: string, difficulty = "normal") =>
  resolvePracticeProfile({ profileId: id, difficulty } as never);
/** 「她問過他了」：不然每一場的第二、三句會輪到她問開場那件事，蓋過別的。 */
const ASKED = {
  version: 1,
  lastCoherence: "connected",
  unresolvedCount: 0,
  priorChallengeIssued: false,
  lastAgencyAct: null,
  askedAboutUser: true,
};
/** 他上一則留下的紀錄：可以擲的樣子。 */
const live = (
  turns: PracticeTurn[],
  o: Partial<ProbeState> = {},
): ProbeState => ({
  recent: [true],
  since: SINCE_MAX,
  at: heatTurnKeys(turns).previous ?? undefined,
  session: SESSION,
  ...o,
});
/** 開關開著、90 度、紀錄是上一則留下的：最想多聊的狀態。 */
const bundle = (
  turns: PracticeTurn[],
  id: string,
  o: Record<string, unknown> = {},
  difficulty = "normal",
) =>
  buildChatPromptBundle(turns, profileOf(id, difficulty), {
    practiceMode: "beginner",
    temperatureScore: 90,
    familiarityScore: 40,
    partnerState: { mood: "neutral", innerThought: "" },
    replyStyle: true,
    agencyMode: "on",
    agencyState: ASKED,
    visiblePracticeThreadId: id,
    heatResponse: true,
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
const moveOf = (b: Bundle) => planOf(b).heat?.move ?? null;
/** 她最後一句是 `her`，他接著說 `him`。 */
const talk = (him: string, her = "真的 我手套都忘了帶") => [
  u("剛下班 今天冷死"),
  a(her),
  u(him),
];
const PLAIN = [
  "後來我都改點無糖拿鐵了",
  "週末我去爬了象山 腿到現在還在痠",
  "對啊 這種天氣最適合吃火鍋",
  "那間我知道 在捷運站旁邊",
];
const off = { heatResponse: false, heatProbeState: undefined };

/** 每位角色 × 兩種模式 × 四句平常的話裡，開著時有擲中的那些。 */
function rolled(o: Record<string, unknown> = {}) {
  const hits: { id: string; mode: string; him: string; move: string }[] = [];
  for (const id of GIRLS) {
    for (const mode of MODES) {
      for (const him of PLAIN) {
        const move = moveOf(
          bundle(talk(him), id, { practiceMode: mode, ...o }),
        );
        if (move) hits.push({ id, mode, him, move });
      }
    }
  }
  return hits;
}
const HITS = rolled();

// ── 則數、stance、主要動作都不因為溫度改 ──
Deno.test("100 位角色的則數都跟今天一樣；平常只回一則的，擲中也還是一則、併在同一則裡", () => {
  assertEquals(GIRLS.length, 100);
  const ONE = GIRLS.filter((id) =>
    STYLE_BY_PROFILE_ID[id].turnTaking.bubbleRange[1] === 1
  );
  assert(ONE.length > 0);
  let moved = 0, movedOne = 0;
  for (const id of GIRLS) {
    for (const mode of MODES) {
      for (const heat of [20, 30, 45, 70, 90, 100]) {
        for (
          const him of [
            ...PLAIN,
            "我室友又把我的牛奶喝光",
            "那妳平常都喝哪一家？",
            "哈哈",
          ]
        ) {
          const o = { practiceMode: mode, temperatureScore: heat };
          const on = bundle(talk(him), id, o);
          const base = bundle(talk(him), id, { ...o, ...off });
          const p = planOf(on), q = planOf(base);
          const where = `${id} ${mode} ${heat} ${him}`;
          assertEquals(p.bubbleCount, q.bubbleCount, where);
          assertEquals(p.policyStance, q.policyStance, where);
          assertEquals(p.primaryAct, q.primaryAct, where);
          assertEquals(p.situation, q.situation, where);
          assertEquals(p.conditionalActs, q.conditionalActs, where);
          assertEquals(q.heat, undefined, where);
          if (!p.heat?.move) {
            // 沒擲中：第二件事、問不問他也跟今天一樣。
            assertEquals(p.optionalAct, q.optionalAct, where);
            assertEquals(p.questionBudget, q.questionBudget, where);
            assertEquals(p.disclosureDepth, q.disclosureDepth, where);
            continue;
          }
          moved++;
          // 擲中只動其中一格。
          if (p.heat.move === "share") {
            assertEquals(p.optionalAct, "self_disclose", where);
            assertEquals(q.optionalAct, null, where);
            assertEquals(p.questionBudget, q.questionBudget, where);
          } else {
            assertEquals(p.questionBudget, 1, where);
            assertEquals(p.optionalAct, q.optionalAct, where);
          }
          if (p.bubbleCount !== 1) {
            assert(!turnPart(on).includes(HEAT_ONE_BUBBLE_LINE), where);
            continue;
          }
          assert(
            turnPart(on).includes(`回 1 則，${HEAT_ONE_BUBBLE_LINE}`),
            where,
          );
          if (ONE.includes(id)) movedOne++;
        }
      }
    }
  }
  // 真的有擲中，不是空跑。
  assert(moved > 300 && movedOne > 10, `${moved} ${movedOne}`);
});

Deno.test("擲中寫進她指令的字：講自己照溫度階與角色上限、問他分兩種；沒擲中一個字都不多", () => {
  const seen = new Set<string>();
  for (const heat of [45, 70, 90]) {
    for (const hit of rolled({ temperatureScore: heat })) {
      const b = bundle(talk(hit.him), hit.id, {
        practiceMode: hit.mode,
        temperatureScore: heat,
      });
      const lane = planOf(b).heat!.lane;
      assertEquals(lane, heat === 45 ? 1 : heat === 70 ? 2 : 3);
      const part = turnPart(b);
      if (hit.move === "share") {
        const line = heatShareLine(
          lane,
          STYLE_BY_PROFILE_ID[hit.id].behavior.disclosure[1],
        );
        assert(part.includes(`，再${line}`), part);
        // 溫度那句已經寫明講到多深，不再疊一句深度說明。
        assert(!part.includes("自我揭露"), part);
      } else {
        assert(part.includes(heatAskLine(lane)), part);
        assert(!part.includes("這輪不反問"), part);
      }
      seen.add(`${lane}${hit.move}`);
    }
  }
  assertEquals([...seen].sort(), [
    "1ask",
    "1share",
    "2ask",
    "2share",
    "3ask",
    "3share",
  ]);
  // 沒擲中的回合：本輪回應方式除了 PR 7 每一輪都接上的那兩句，跟關著時一字不差。
  let same = 0;
  for (const id of GIRLS) {
    const on = bundle(talk(PLAIN[0]), id);
    if (moveOf(on)) continue;
    const part = turnPart(on);
    assert(part.includes(PROBE_SETTLED_LINE), id);
    assert(part.includes(PROBE_TAKE_BACK_LINE), id);
    assertEquals(
      part.replace(PROBE_SETTLED_LINE, "").replace(PROBE_TAKE_BACK_LINE, ""),
      turnPart(bundle(talk(PLAIN[0]), id, off)),
      id,
    );
    same++;
  }
  assert(same > 20, String(same));
});

// ── 都成立才擲 ──
Deno.test("都成立才擲（逐項）：原本擲中的每一位，少一項就不擲", () => {
  assert(HITS.length > 100, String(HITS.length));
  const shares = HITS.filter((h) => h.move === "share");
  const asks = HITS.filter((h) => h.move === "ask");
  assert(
    shares.length > 30 && asks.length > 30,
    `${shares.length} ${asks.length}`,
  );
  const short = {
    id: "scene",
    statusLine: "她在開會",
    promptLine: "她正在開會，只能偷偷回",
    replyTempo: "short",
  };
  /** 換一個條件之後，原本擲中的那些都不擲了。 */
  const none = (
    name: string,
    change: (hit: typeof HITS[number]) => Bundle,
    hits = HITS,
  ) => {
    for (const hit of hits) {
      assertEquals(
        moveOf(change(hit)),
        null,
        `${name}：${JSON.stringify(hit)}`,
      );
    }
  };
  const withOptions =
    (o: Record<string, unknown>) => (hit: typeof HITS[number]) =>
      bundle(talk(hit.him), hit.id, { practiceMode: hit.mode, ...o });
  const withTalk =
    (turns: (hit: typeof HITS[number]) => PracticeTurn[]) =>
    (hit: typeof HITS[number]) =>
      bundle(turns(hit), hit.id, { practiceMode: hit.mode });

  // 0. 開關關著、「她有自己的主見」沒開或只觀察、一般模式（沒有分數）。
  none("開關關著", withOptions(off));
  none("agency 關", withOptions({ agencyMode: "off" }));
  none("agency 只觀察", withOptions({ agencyMode: "shadow" }));
  none("一般模式", withOptions({ practiceMode: "standard" }));
  // 1. 還在開場附近。
  none("剛開始", withOptions({ temperatureScore: 30 }));
  none("比開場高 7 度", withOptions({ temperatureScore: 35 }));
  // 2. 她有防備、她不高興。
  for (const mood of ["guarded", "annoyed"]) {
    none(mood, withOptions({ partnerState: { mood, innerThought: "" } }));
  }
  // 3. 玩家只送過 1 句。
  none("第一句", withTalk((hit) => [u(hit.him)]));
  // 4. 連續在問問題（查戶口）。
  none(
    "連續在問",
    withTalk(() => [
      u("妳住哪"),
      a("台北"),
      u("妳做什麼工作"),
      a("行政"),
      u("妳幾歲"),
      a("27"),
      u("妳薪水多少"),
    ]),
  );
  // 5. 只回「哈哈」、在講心事。
  for (const him of ["哈哈", "嗯嗯", "XD"]) {
    none(him, withTalk(() => talk(him)));
  }
  none(
    "講心事",
    withTalk(() => talk("我最近壓力好大 常常睡不著 覺得自己很沒用")),
  );
  // 6. 有要緊的事、道歉、收尾、不想聊、說她問太多。
  for (
    const him of [
      "昨天我爸住院了",
      "先等等，醫院打來了",
      "對不起 我剛剛講話太衝了",
      "抱歉 我不是那個意思",
      "我睡了",
      "那我先睡囉",
      "我先去洗澡 等等聊",
      "這個我不想講",
      "妳問題很多欸",
    ]
  ) {
    assertEquals(settlesFirst(him) || /住院|醫院/.test(him), true, him);
    none(him, withTalk(() => talk(him)));
  }
  // 7. 她今天設定成短回。
  none("短回", withOptions({ sceneContext: short }));
  // 8. 上一輪因為溫度多說過。
  none("上一輪多說過", (hit) =>
    bundle(talk(hit.him), hit.id, {
      practiceMode: hit.mode,
      heatProbeState: live(talk(hit.him), { moved: true }),
    }));
  // 9. 他最近兩句都沒讓她升溫。
  none("最近兩句都沒升溫", (hit) =>
    bundle(talk(hit.him), hit.id, {
      practiceMode: hit.mode,
      heatProbeState: live(talk(hit.him), { recent: [true, false, false] }),
    }));
  // 10. 沒有紀錄、紀錄不是他上一則留下的（不知道上一輪有沒有多說）。
  none("沒有紀錄", withOptions({ heatProbeState: null }));
  none("沒傳紀錄", withOptions({ heatProbeState: undefined }));
  none("紀錄不是上一則的", (hit) =>
    bundle(talk(hit.him), hit.id, {
      practiceMode: hit.mode,
      heatProbeState: live(talk(hit.him), { at: "zzzz" }),
    }));
  none("紀錄沒有記是哪一則", (hit) =>
    bundle(talk(hit.him), hit.id, {
      practiceMode: hit.mode,
      heatProbeState: { recent: [true], since: 9 },
    }));
  // 11. 她正在聽他回答輕探（後面的 PR 才會出現的狀態；出現了就不擲）。
  none("正在聽他回答", (hit) =>
    bundle(talk(hit.him), hit.id, {
      practiceMode: hit.mode,
      heatProbeState: live(talk(hit.him), { since: 0 }),
    }));
  // 12. 輪到她問開場那件事。
  const origin = buildAcquaintanceOrigin({
    profile: profileOf(GIRLS[0]),
    visiblePracticeThreadId: "t",
  } as never);
  let forced = 0;
  for (const hit of HITS) {
    const b = bundle(talk(hit.him), hit.id, {
      practiceMode: hit.mode,
      acquaintanceOrigin: origin,
      agencyState: { ...ASKED, askedAboutUser: false },
    });
    if (planOf(b).askUserFocus) {
      forced++;
      assertEquals(moveOf(b), null, JSON.stringify(hit));
    }
  }
  assert(forced > 50, String(forced));
  // 13. 她上一則在問他：只擋「問他」，講自己的照擲。打不打問號都算。
  for (const her of ["真的 那你後來怎麼辦？", "你那杯哪間的"]) {
    none("她上一則在問他", withTalk((hit) => talk(hit.him, her)), asks);
    for (const hit of shares) {
      const b = bundle(talk(hit.him, her), hit.id, { practiceMode: hit.mode });
      assertEquals(moveOf(b), "share", `${her} ${JSON.stringify(hit)}`);
      assertEquals(planOf(b).questionBudget, 0);
    }
  }
  // 14. 這輪已經排了別的第二件事：不再加。
  let busy = 0;
  for (const id of GIRLS) {
    for (const him of ["我室友又把我的牛奶喝光", "我剛剛差點坐過站"]) {
      const base = bundle(talk(him), id, off);
      if (planOf(base).optionalAct === null) continue;
      busy++;
      const on = bundle(talk(him), id);
      assertEquals(moveOf(on), null, `${id} ${him}`);
      assertEquals(planOf(on).optionalAct, planOf(base).optionalAct);
    }
  }
  assert(busy > 50, String(busy));
});

Deno.test("次數照骰子表：同一輪重送擲出來一樣；每位角色擲中的比例跟她那一格的格數對得上", () => {
  // 同一份請求算兩次：plan 一模一樣（沒有用到亂數）。
  for (const hit of HITS.slice(0, 40)) {
    const once = bundle(talk(hit.him), hit.id, { practiceMode: hit.mode });
    const again = bundle(talk(hit.him), hit.id, { practiceMode: hit.mode });
    assertEquals(planOf(once), planOf(again));
    assertEquals(system(once), system(again));
  }
  // 每位角色擲 240 句不同的話（都是平常的一句）：擲中比例貼著骰子表（20 格裡的格數）。
  const SAYS = Array.from(
    { length: 240 },
    (_, i) => `後來我都改搭 ${i} 號公車了`,
  );
  const groups: Record<string, { rolls: number; hits: number; want: number }> =
    {};
  for (const id of GIRLS) {
    const initiative = agencyProfileFor(id).initiative;
    const group = initiative <= 1
      ? "quiet"
      : initiative >= 3
      ? "active"
      : "middle";
    const rare = STYLE_BY_PROFILE_ID[id].turnTaking.questionHabit === "rare";
    for (const [heat, lane] of [[45, 1], [70, 2], [90, 3]] as const) {
      const slots = {
        quiet: [[2, 1], [4, 2], [5, 4]],
        middle: [[4, 2], [5, 4], [6, 5]],
        active: [[5, 3], [6, 5], [7, 5]],
      }[group][lane - 1];
      const key = `${group}${lane}${rare ? "r" : ""}`;
      const g = groups[key] ??= {
        rolls: 0,
        hits: 0,
        want: (slots[0] + (rare ? slots[1] >> 1 : slots[1])) / DICE,
      };
      for (const him of SAYS) {
        const b = bundle(talk(him), id, { temperatureScore: heat });
        // 這一句本來就排了第二件事的角色不算進來（那是另一項條件）。
        if (
          planOf(bundle(talk(him), id, { ...off, temperatureScore: heat }))
            .optionalAct
        ) {
          continue;
        }
        g.rolls++;
        if (moveOf(b)) g.hits++;
      }
    }
  }
  for (const [key, g] of Object.entries(groups)) {
    if (g.rolls < 1000) continue;
    const got = g.hits / g.rolls;
    assert(
      Math.abs(got - g.want) < 0.04,
      `${key}：擲中 ${got.toFixed(3)}，表上 ${
        g.want.toFixed(3)
      }（${g.rolls} 次）`,
    );
  }
  assert(Object.values(groups).filter((g) => g.rolls >= 1000).length >= 9);
});

// ── 每 10 輪的次數 ──
/**
 * 一般難度、新手與 Game、100 位角色各聊 10 輪（不含開場那一句），溫度固定在那一階裡。
 * 用真的 planner 和真的紀錄往下寫；沒有亂數，順序與哪幾句升溫都由角色名字的雜湊決定。
 * 假設（規格沒有寫，這裡訂的）：
 * - 他這 10 句：4 句平常的話、2 句問她、2 句講自己的事、1 句只回「哈哈」、1 句說要先去忙。
 * - 判斷器大約每 10 句有 6 句判成升溫。
 * - 她今天不是短回；她問過開場那件事了；擲中「問他」的下一輪，她上一則就是問句。
 */
function perTenTurns(heat: number) {
  const WINDOW = [
    ...PLAIN,
    "那妳平常都喝哪一家？",
    "妳呢 今天忙嗎？",
    "我室友又把我的牛奶喝光",
    "我剛剛差點坐過站",
    "哈哈",
    "我先去洗澡 等等聊",
  ];
  const sums: Record<string, { girls: number; moves: number }> = {};
  for (const id of GIRLS) {
    const initiative = agencyProfileFor(id).initiative;
    const group = initiative <= 1
      ? "quiet"
      : initiative >= 3
      ? "active"
      : "middle";
    for (const mode of MODES) {
      const order = WINDOW.map((say, i) =>
        [fnv1a(`${id}|${mode}|${i}|order`), say] as const
      ).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
      const turns: PracticeTurn[] = [u("剛下班 今天冷死")];
      let stored: ProbeState | null = null;
      let moves = 0;
      for (let t = 0; t <= 10; t++) {
        if (t > 0) turns.push(u(order[t - 1]));
        const b = bundle(turns, id, {
          practiceMode: mode,
          temperatureScore: heat,
          heatProbeState: stored,
          sessionTurns: t + 1,
        });
        const plan = planOf(b);
        const move = plan.heat?.move ?? null;
        if (t > 0 && move) moves++;
        const keys = heatTurnKeys(turns);
        stored = nextProbeState(probeStateBefore(stored, keys), {
          rose: fnv1a(`${id}|${mode}|${t}|rose`) % 100 < 60,
          probed: false,
          move,
          keys,
          session: SESSION,
        });
        turns.push(
          a(
            plan.questionBudget === 1
              ? "真的 那你後來怎麼辦？"
              : "真的 我手套都忘了帶",
          ),
        );
      }
      const g = sums[group] ??= { girls: 0, moves: 0 };
      g.girls++;
      g.moves += moves;
    }
  }
  return Object.fromEntries(
    Object.entries(sums).map(([k, v]) => [k, v.moves / v.girls]),
  ) as Record<"quiet" | "middle" | "active", number>;
}

Deno.test("每 10 輪有機會多說一句的次數：剛開始 0 次；三階都落在規格那張表附近，越熱越多", () => {
  const TABLE = {
    1: { quiet: [0.5, 0.7], middle: [1.1, 1.5], active: [1.3, 1.7] },
    2: { quiet: [1, 1.5], middle: [1.5, 2], active: [1.7, 2.3] },
    3: { quiet: [1.7, 2], middle: [2.1, 2.6], active: [2.1, 2.6] },
  } as const;
  assertEquals(perTenTurns(30), { quiet: 0, middle: 0, active: 0 });
  const got = {
    1: perTenTurns(45),
    2: perTenTurns(70),
    3: perTenTurns(90),
  };
  const report = JSON.stringify(
    got,
    (_k, v) => typeof v === "number" ? Number(v.toFixed(2)) : v,
  );
  for (const lane of [1, 2, 3] as const) {
    for (const group of ["quiet", "middle", "active"] as const) {
      const [low, high] = TABLE[lane][group];
      const value = got[lane][group];
      // 表上的區間前後各放寬四分之一：表是拿來對答案的，他實際講什麼會讓次數上下一點。
      assert(
        value >= low * 0.75 && value <= high * 1.25,
        `第 ${lane} 階 ${group}：${
          value.toFixed(2)
        } 次，表上 ${low}～${high}（${report}）`,
      );
      if (lane > 1) {
        assert(value > got[(lane - 1) as 1 | 2][group], report);
      }
    }
  }
  // 這一份假設下實際量到的數字（改了骰子或條件，這裡會先知道）。24 格時是 0.61／1.02／1.27、
  // 1.03／1.67／1.59、1.47／1.83／1.73；Bruce 2027-01-01 改成 20 格後重量。
  assertEquals(JSON.parse(report), {
    1: { quiet: 0.59, middle: 1.44, active: 1.54 },
    2: { quiet: 1.2, middle: 2.13, active: 1.91 },
    3: { quiet: 1.69, middle: 2.31, active: 2.1 },
  });
});

// ── 她讀到的好感 ──
/**
 * PR 5 之後開著時另外會換的三處，比對前先拿掉：邀約那一段（換成只有一句）、Game 的關係階段
 * 那一段、Game 的兩行速約方向。這三處各自在 `heat_invite_test.ts` 守。
 */
/** 關著時她讀到的字，照 PR 7 的換法換過去：指引那一段、20 句舊指令、Game 的兩行。 */
const withProbeGuide = (
  text: string,
  profile: ReturnType<typeof profileOf>,
  mode: string,
) => {
  const guided = applyProbeGuideRewrites(
    text.replace(
      buildConsistencyTestPrompt(profile),
      buildProbeGuidePrompt(profile),
    ),
  );
  return mode === "game"
    ? applyProbeGameRewrites(
      guided.replace(
        gameStrategyPrompt(profile),
        gameStrategyPrompt(profile, true),
      ),
    )
    : guided;
};

const withoutInviteParts = (text: string) =>
  text
    .replace(
      /\n\ninviteMaturity\(hidden guidance\)[\s\S]*?(隱藏邊界。|不要說出這段文字。)/u,
      "＜邀約＞",
    )
    .replace(/^(?:speedInviteDirection|lastSpeedInviteDirection): .*\n/gmu, "")
    .replace(
      /\n關係階段：[^\n]*\n[^\n]*\n不得向使用者提及熟悉度、關係階段或任何內部評估。/u,
      "",
    );

Deno.test("她每一輪讀到的好感：新手與 Game 開著才換；邀約、Game 的階段另外換（PR 5），其餘照舊；一般模式沒有", () => {
  for (const id of [GIRLS[0], GIRLS[37], GIRLS[99]]) {
    for (const mode of MODES) {
      for (
        const [heat, lane] of [[10, 0], [30, 0], [36, 1], [61, 2], [
          81,
          3,
        ]] as const
      ) {
        const o = { practiceMode: mode, temperatureScore: heat };
        const rawOn = system(bundle(talk(PLAIN[0]), id, o));
        const rawBase = system(bundle(talk(PLAIN[0]), id, { ...o, ...off }));
        const feeling = heatSelfDescription(heat, lane);
        // 新手：好感後面接關係階段（沒有上一輪紀錄時跟今天同一階）；Game：直接接邀約。
        assert(
          rawOn.includes(
            mode === "beginner"
              ? `\n\n${feeling}\n關係階段：`
              : `\n\n${feeling}\n\ninviteMaturity(hidden guidance)\n`,
          ),
          `${id} ${mode} ${heat}`,
        );
        // 新手沒有上一輪的紀錄：關係階段那一段跟關著時一字不差。
        if (mode === "beginner") {
          const stageOf = (text: string) =>
            text.match(/\n關係階段：[^\n]*\n[^\n]*\n不得向使用者[^\n]*/u)?.[0];
          assert(stageOf(rawOn));
          assertEquals(stageOf(rawOn), stageOf(rawBase));
        }
        // PR 7 換的地方另外在 `heat_probe_test.ts` 守；這裡先把關著的那一份照同一套換過去
        // （`withProbeGuide`），剩下的差別就只有好感、邀約那幾處。
        const profile = profileOf(id);
        const plainOn = rawOn.replace(PROBE_SETTLED_LINE, "").replace(
          PROBE_TAKE_BACK_LINE,
          "",
        );
        const on = mode === "game" ? withoutInviteParts(plainOn) : plainOn
          .replace(
            /\n\ninviteMaturity\(hidden guidance\)[\s\S]*?不要說出這段文字。/u,
            "＜邀約＞",
          );
        const guidedBase = withProbeGuide(rawBase, profile, mode);
        const base = mode === "game"
          ? withoutInviteParts(guidedBase)
          : guidedBase.replace(
            /\n\ninviteMaturity\(hidden guidance\)[\s\S]*?隱藏邊界。/u,
            "＜邀約＞",
          );
        assert(on.includes("＜邀約＞") && base.includes("＜邀約＞"));
        assert(!base.includes(HEAT_FEELING_TITLE));
        // 優先順序的例外：第一階起才有。
        assertEquals(on.includes("例外是「聊到現在，你對他的好感」"), lane > 0);
        if (lane > 0) {
          assert(
            on.includes(
              `要不要延伸由行為規格決定。${heatFeelingPriorityLine(lane)}`,
            ),
          );
        }
        // 一般難度 61 度起多一行。
        assertEquals(on.includes(HEAT_WARM_DIFFICULTY_LINE), lane >= 2);
        // 沒擲中的那些回合：把這三處換回去，就跟關著時一字不差。
        if (moveOf(bundle(talk(PLAIN[0]), id, o))) continue;
        const start = on.indexOf(feeling);
        const restored = (on.slice(0, start) + "§" +
          on.slice(start + feeling.length))
          .replace(heatFeelingPriorityLine(lane), "")
          .replace(`\n${HEAT_WARM_DIFFICULTY_LINE}`, "");
        const [before, after] = restored.split("§");
        assert(base.startsWith(before), `${id} ${mode} ${heat}`);
        assert(base.endsWith(after), `${id} ${mode} ${heat}`);
        // 中間被換掉的就是原本那一段溫度說明。
        const swapped = base.slice(before.length, base.length - after.length);
        assert(swapped.startsWith(`她的投入度 ${heat}/100`), swapped);
        assert(!swapped.includes("關係階段"), swapped);
      }
    }
    // 一般模式沒有分數：沒有好感那一行、沒有例外、沒有擲骰。
    const standard = bundle(talk(PLAIN[0]), id, { practiceMode: "standard" });
    assert(!system(standard).includes(HEAT_FEELING_TITLE));
    assertEquals(planOf(standard).heat, undefined);
  }
  // 輕鬆難度本來就沒有那兩條，不加那一行；一般與挑戰才加。
  for (
    const [difficulty, has] of [["easy", false], ["normal", true], [
      "challenge",
      true,
    ]] as const
  ) {
    assertEquals(
      system(bundle(talk(PLAIN[0]), GIRLS[0], {}, difficulty)).includes(
        HEAT_WARM_DIFFICULTY_LINE,
      ),
      has,
      difficulty,
    );
  }
  // 輕鬆 42／43、挑戰 27／28：第一階的起點跟著難度走。
  for (
    const [difficulty, first] of [["easy", 43], ["challenge", 28]] as const
  ) {
    for (const [heat, lane] of [[first - 1, 0], [first, 1]] as const) {
      const b = bundle(
        talk(PLAIN[0]),
        GIRLS[0],
        { temperatureScore: heat },
        difficulty,
      );
      assertEquals(planOf(b).heat?.lane, lane, `${difficulty} ${heat}`);
    }
  }
});

Deno.test("60→61、80→81：整份指令只差好感那一小句、數字與 61 度的那一行（沒擲中的回合）", () => {
  let compared = 0;
  for (const id of GIRLS) {
    for (const [low, high] of [[60, 61], [80, 81]] as const) {
      const lower = bundle(talk(PLAIN[1]), id, { temperatureScore: low });
      const higher = bundle(talk(PLAIN[1]), id, { temperatureScore: high });
      if (moveOf(lower) || moveOf(higher)) continue;
      const normalized = (b: Bundle, heat: number, lane: 1 | 2 | 3) =>
        system(b)
          .replace(heatSelfDescription(heat, lane), "§好感§")
          .replace(`\n${HEAT_WARM_DIFFICULTY_LINE}`, "")
          // 邀約那一句照分數換（`heat_invite_test.ts` 守）。
          .replace(
            /inviteMaturity\(hidden guidance\)[\s\S]*?不要說出這段文字。/u,
            "§邀約§",
          )
          .replace(/你現在跟他的關係階段[^\n]*/u, "§階段§");
      const [laneLow, laneHigh] = low === 60
        ? [1, 2] as const
        : [2, 3] as const;
      const x = normalized(lower, low, laneLow);
      const y = normalized(higher, high, laneHigh);
      assert(x.includes("§好感§") && y.includes("§好感§"));
      assertEquals(x, y, `${id} ${low}→${high}`);
      compared++;
    }
  }
  assert(compared > 60, String(compared));
});

// ── 要緊的事先顧 ──
Deno.test("要緊的事先顧：「昨天我爸住院了」「先等等，醫院打來了」不多講自己、不硬問他；只是講行程的照擲", () => {
  for (const him of ["昨天我爸住院了", "先等等，醫院打來了"]) {
    let lines = 0;
    for (const id of GIRLS) {
      for (const mode of MODES) {
        for (const heat of [45, 70, 90]) {
          const b = bundle(talk(him), id, {
            practiceMode: mode,
            temperatureScore: heat,
          });
          const p = planOf(b);
          const where = `${id} ${mode} ${heat} ${him}`;
          assertEquals(p.heat?.move, null, where);
          const part = turnPart(b);
          assert(!part.includes("多說一句"), where);
          assert(
            !part.includes(heatAskLine(1)) && !part.includes(heatAskLine(2)),
          );
          if (p.heat?.news) {
            lines++;
            assert(part.includes(BIG_NEWS_LINE), where);
            assert(!part.includes("這輪不反問"), where);
          }
        }
      }
    }
    // 「先等等，醫院打來了」太短，被當成沒頭沒尾的一句，由「她有自己的主見」那一層接手；
    // 一樣不會多說。
    assert(him.startsWith("先等等") || lines > 300, `${him} ${lines}`);
  }
  // 只是講行程、講吃了什麼：不是要緊的事，照樣有機會多說。
  let ordinary = 0;
  for (
    const him of ["我今天先去吃了拉麵", "妳不要再熬夜了啦", "我不太喜歡被雨淋"]
  ) {
    assertEquals(settlesFirst(him), false, him);
    const b = GIRLS.map((id) => bundle(talk(him), id));
    assert(b.every((x) => planOf(x).heat?.news === undefined), him);
    if (b.some((x) => moveOf(x) !== null)) ordinary++;
    assert(b.every((x) => !turnPart(x).includes(BIG_NEWS_LINE)), him);
  }
  assert(ordinary >= 2, String(ordinary));
  // 開關關著：沒有那一句。
  assert(
    !turnPart(bundle(talk("昨天我爸住院了"), GIRLS[0], off)).includes(
      BIG_NEWS_LINE,
    ),
  );
});

Deno.test("「睡了沒」「妳睡了嗎」不算收尾，照樣有機會多說；「我睡了」「那我先睡囉」才算，這一輪不多說", () => {
  for (const him of ["睡了沒", "妳睡了嗎"]) {
    assertEquals(settlesFirst(him), false, him);
    assert(GIRLS.some((id) => moveOf(bundle(talk(him), id)) !== null), him);
  }
  for (const him of ["我睡了", "那我先睡囉"]) {
    assertEquals(settlesFirst(him), true, him);
    for (const id of GIRLS) {
      for (const mode of MODES) {
        assertEquals(
          moveOf(bundle(talk(him), id, { practiceMode: mode })),
          null,
          `${id} ${him}`,
        );
      }
    }
  }
});

// ── 溫度不會讓她答應邀約 ──
// 這一條測的是「溫度」：溫度階再高、骰子有沒有擲中，都不改則數、不改邀約那一輪怎麼回。
// 則數會跟著變的只有一種情形，跟溫度無關：她說不想講他又問時，動作從「回答」換成講界線或
// 帶開（規格要求換的），則數跟著那個動作原本的規則走——那一種在下面「住哪」那一條守。
// 骰子擲中不改則數的 100 位角色全表在最上面第一條。
Deno.test("沒有任何一輪因為溫度高（溫度階、骰子擲中）就改變則數或答應邀約：邀約那一輪的 stance、動作、則數都跟關著一樣，也不擲", () => {
  // 今天就認得出是在約的四句（認不出的那幾種約法是後面的 PR）。
  const INVITES = [
    "改天一起吃飯？",
    "下班我去接妳 一起吃晚餐",
    "週末一起去看展吧",
    "找一天出來喝咖啡吧",
  ];
  for (const him of INVITES) {
    assertNotEquals(detectTurnSignals(talk(him)).inviteLevel, "none", him);
    // 連她上一則一起讀，也沒有改變這幾句怎麼被讀。
    assertEquals(
      detectTurnSignals(talk(him), { sessionTurns: 2 }),
      detectTurnSignals(talk(him)),
    );
  }
  let invites = 0, stricter = 0;
  for (const id of GIRLS) {
    for (const mode of MODES) {
      for (const heat of [30, 45, 70, 90, 100]) {
        for (const familiarity of [10, 80]) {
          for (const him of INVITES) {
            const o = {
              practiceMode: mode,
              temperatureScore: heat,
              familiarityScore: familiarity,
            };
            const on = planOf(bundle(talk(him), id, o));
            const base = planOf(bundle(talk(him), id, { ...o, ...off }));
            const where = `${id} ${mode} ${heat} ${familiarity} ${him}`;
            // PR 5：Game 裡他開口約不再被當成夠熟（`ignoreHisInvite`），所以開著時只會
            // 從答應變成先不答應，不會反過來；那幾格的動作跟著 stance 走，不拿來比。
            if (on.policyStance !== base.policyStance) {
              assertEquals(
                [mode, base.policyStance, on.policyStance],
                ["game", "open", "hold"],
                where,
              );
              stricter++;
              // 已經又熱又熟的那幾格照樣答應，不會因此變嚴。
              assert(!(heat >= 90 && familiarity === 80), where);
              assertEquals(on.situation, "early_invite", where);
              assertEquals(on.heat?.move, null, where);
              invites++;
              continue;
            }
            assertEquals(on.primaryAct, base.primaryAct, where);
            assertEquals(on.optionalAct, base.optionalAct, where);
            assertEquals(on.bubbleCount, base.bubbleCount, where);
            assertEquals(on.questionBudget, base.questionBudget, where);
            assertEquals(on.situation, base.situation, where);
            assert(
              on.situation === "early_invite" ||
                on.situation === "mature_invite",
              where,
            );
            invites++;
            assertEquals(on.heat?.move, null, where);
          }
        }
      }
    }
  }
  assertEquals(invites, 100 * 2 * 5 * 2 * 4);
  // 變嚴的只有 Game 裡還沒聊熟的那些格子（今天他只要開口約，就被當成可以直接約）。
  assert(stricter > 0 && stricter < invites / 2, String(stricter));
  // 同一個溫度階，溫度多 1 度不改邀約那一輪怎麼回（門檻看的是成熟度，不是溫度階）。
  for (const mode of MODES) {
    for (const [low, high] of [[62, 63], [82, 83]] as const) {
      const at = (heat: number) =>
        planOf(bundle(talk(INVITES[0]), GIRLS[0], {
          practiceMode: mode,
          temperatureScore: heat,
          familiarityScore: 10,
        }));
      assertEquals(at(low).policyStance, at(high).policyStance);
      assertEquals(at(low).bubbleCount, at(high).bubbleCount);
    }
  }
});

// ── 她說不想講，他又問 ──
Deno.test("她說「住哪我不想講欸」，他又問：100 位都不排回答，直接的講界線、其他帶開；換問別的照樣回答", () => {
  const REFUSED = "住哪我不想講欸";
  const kinds = new Set<string>();
  let answeredToday = 0;
  for (const id of GIRLS) {
    const direct = STYLE_BY_PROFILE_ID[id].behavior.directness[1] >= 3;
    for (const mode of MODES) {
      for (const him of ["講一下啦 哪一區", "所以妳住哪一區？"]) {
        const turns = [u("妳住哪"), a(REFUSED), u(him)];
        const b = bundle(turns, id, { practiceMode: mode });
        const p = planOf(b);
        const where = `${id} ${mode} ${him}`;
        // 換了動作，則數跟著那個動作原本的規則走（可能跟「回答」時不同）；跟溫度無關：
        // 同一句在開場溫度（不會擲）與 90 度，則數一樣。
        assertEquals(
          planOf(
            bundle(turns, id, { practiceMode: mode, temperatureScore: 28 }),
          )
            .bubbleCount,
          p.bubbleCount,
          where,
        );
        assertNotEquals(p.primaryAct, "answer", where);
        assertNotEquals(p.optionalAct, "answer", where);
        assert(!turnPart(b).includes("直接回答對方的問題，不迴避"), where);
        assertEquals(
          p.primaryAct,
          direct ? "direct_boundary" : "soft_deflect",
          where,
        );
        kinds.add(p.primaryAct);
        // 這一輪不會因為溫度多說。
        assertEquals(p.heat?.move ?? null, null, where);
      }
      // 他換問別的：照樣回答。
      const moved = [u("妳住哪"), a(REFUSED), u("好 那妳平常都去哪玩？")];
      const p = planOf(bundle(moved, id, { practiceMode: mode }));
      assertEquals(p.primaryAct, "answer", `${id} ${mode} 換問別的`);
    }
    // 一般模式不給這一組：開著跟關著整份指令、整份 plan 一模一樣。
    for (
      const him of ["講一下啦 哪一區", "所以妳住哪一區？", "剛買了幾杯咖啡"]
    ) {
      const turns = [u("妳住哪"), a(REFUSED), u(him)];
      const on = bundle(turns, id, { practiceMode: "standard" });
      const base = bundle(turns, id, { practiceMode: "standard", ...off });
      assertEquals(planOf(on), planOf(base), `${id} standard ${him}`);
      assertEquals(on.messages, base.messages, `${id} standard ${him}`);
      assertEquals(on.agencyDecision, base.agencyDecision, `${id} ${him}`);
    }
    // 開關關著照今天：不會排成講界線或帶開（大多數角色照樣排回答）。
    const turns = [u("妳住哪"), a(REFUSED), u("所以妳住哪一區？")];
    const today = planOf(bundle(turns, id, off)).primaryAct;
    if (today === "answer") answeredToday++;
  }
  assert(answeredToday > 50, String(answeredToday));
  assertEquals([...kinds].sort(), ["direct_boundary", "soft_deflect"]);
});

// ── 連她上一則一起讀 ──
Deno.test("連她上一則一起讀：沒打問號的問句也算在問她；順著她的事一直問不算查戶口；關著照今天", () => {
  const ctx = { sessionTurns: 4 };
  // 沒打問號的問句。
  const plain = [u("剛下班"), a("我也是"), u("妳那杯哪間的")];
  assertEquals(detectTurnSignals(plain).userIsQuestion, false);
  assertEquals(detectTurnSignals(plain, ctx).userIsQuestion, true);
  // 順著她家的貓連著問：不算查戶口。
  const cat = [
    u("妳家貓叫什麼？"),
    a("叫麻糬 超黏人"),
    u("麻糬幾歲了？"),
    a("三歲 還是很皮"),
    u("牠會不會咬人？"),
  ];
  assert(detectTurnSignals(cat).userQuestionStreak >= 2);
  assertEquals(detectTurnSignals(cat, ctx).userQuestionStreak, 1);
  assertNotEquals(
    planOf(bundle(cat, GIRLS[0])).situation,
    "interrogation",
  );
  // 真的在查基本資料：照樣算。
  const survey = [
    u("妳住哪"),
    a("台北"),
    u("妳做什麼工作"),
    a("行政"),
    u("妳幾歲"),
    a("27"),
    u("妳薪水多少"),
  ];
  assert(
    detectTurnSignals(survey, { sessionTurns: 4 }).userQuestionStreak >= 2,
  );
  assertEquals(planOf(bundle(survey, GIRLS[0])).situation, "interrogation");
  // 沒給 `inContext`：兩種讀法一模一樣。
  for (const turns of [plain, cat, survey, talk(PLAIN[0])]) {
    assertEquals(detectTurnSignals(turns), detectTurnSignals(turns, undefined));
  }
});

Deno.test("他正在問她、有急事、想收尾：開場那件事先不問；她上一則沒打問號但在問他，也先不塞那一題", () => {
  const origin = (id: string) =>
    buildAcquaintanceOrigin({
      profile: profileOf(id),
      visiblePracticeThreadId: id,
    } as never);
  const fresh = { ...ASKED, askedAboutUser: false };
  let asked = 0, held = 0;
  for (const id of GIRLS) {
    const o = { acquaintanceOrigin: origin(id), agencyState: fresh };
    // 平常的一句：開著關著都會輪到她問。
    const base = planOf(bundle(talk(PLAIN[0]), id, { ...o, ...off }));
    if (!base.askUserFocus) continue;
    asked++;
    assert(planOf(bundle(talk(PLAIN[0]), id, o)).askUserFocus, id);
    for (
      const him of [
        "那妳平常都喝哪一家？",
        "妳那杯哪間的",
        "先等等，醫院打來了",
        "那我先睡囉",
        "這個我不想講",
      ]
    ) {
      const p = planOf(bundle(talk(him), id, o));
      assertEquals(p.askUserFocus ?? null, null, `${id} ${him}`);
      held++;
    }
    // 她上一則沒打問號但在問他。
    const p = planOf(bundle(talk(PLAIN[0], "你那杯哪間的"), id, o));
    assertEquals(p.askUserFocus ?? null, null, id);
    assertEquals(p.questionBudget, 0, id);
  }
  assert(asked > 50 && held > 250, `${asked} ${held}`);
});

// ── 順口多問的那一句 ──
Deno.test("順口多問的那一句，他沒答就放掉：上一輪確實多說過、她上一則在問他，才明講不用再提", () => {
  const her = "真的 那你後來怎麼辦？";
  const turns = talk(PLAIN[0], her);
  const id = GIRLS[0];
  const moved = bundle(turns, id, {
    heatProbeState: live(turns, { moved: true }),
  });
  assertEquals(planOf(moved).heat?.letGo, true);
  assert(system(moved).includes(HEAT_ASK_LET_GO_LINE));
  assertEquals(moveOf(moved), null);
  // 上一輪沒有因為溫度多說：她那一問是她自己要問的，照「有沒有接你上一句」。
  const usual = bundle(turns, id);
  assertEquals(planOf(usual).heat?.letGo, undefined);
  assert(!system(usual).includes(HEAT_ASK_LET_GO_LINE));
  // 上一輪多說的是講自己（她上一則不是問句）。
  const shared = bundle(talk(PLAIN[0]), id, {
    heatProbeState: live(talk(PLAIN[0]), { moved: true }),
  });
  assertEquals(planOf(shared).heat?.letGo, undefined);
  // 紀錄不是上一則留下的：不猜。
  const stale = bundle(turns, id, {
    heatProbeState: live(turns, { moved: true, at: "zzzz" }),
  });
  assertEquals(planOf(stale).heat?.letGo, undefined);
  // 開關關著。
  assert(!system(bundle(turns, id, off)).includes(HEAT_ASK_LET_GO_LINE));
});

// ── 同一則重送 ──
Deno.test("同一則重送：存檔已經是這一則寫的，擲出來跟第一次一樣，不會把自己寫的當成「上一輪多說過」", () => {
  let checked = 0;
  for (const hit of HITS.slice(0, 60)) {
    const turns = talk(hit.him);
    const before = live(turns);
    const first = bundle(turns, hit.id, {
      practiceMode: hit.mode,
      heatProbeState: before,
    });
    assertEquals(moveOf(first), hit.move);
    const keys = heatTurnKeys(turns);
    const written = nextProbeState(probeStateBefore(before, keys), {
      rose: true,
      probed: false,
      move: hit.move as "share" | "ask",
      keys,
      session: SESSION,
    });
    assertEquals(written.moved, true);
    assertEquals(written.move, hit.move);
    const again = bundle(turns, hit.id, {
      practiceMode: hit.mode,
      heatProbeState: written,
    });
    assertEquals(planOf(again), planOf(first));
    assertEquals(system(again), system(first));
    // 下一則：上一輪多說過，不擲。
    const next = [...turns, a("嗯嗯"), u(PLAIN[2])];
    assertEquals(
      moveOf(bundle(next, hit.id, {
        practiceMode: hit.mode,
        heatProbeState: written,
      })),
      null,
    );
    checked++;
  }
  assert(checked >= 40);
});

Deno.test("同一則重送時溫度已經升了一階：照第一次的決定，第一次沒多說就不多說；第一次有多說、這次算出來不一樣也不多說", () => {
  let wouldRoll = 0, kept = 0, dropped = 0;
  for (const id of GIRLS) {
    for (let i = 0; i < 6; i++) {
      const turns = talk(`後來我都改搭 ${i} 號公車了`);
      const keys = heatTurnKeys(turns);
      const before = live(turns);
      // 第一次：34 度（一般難度還在開場附近），沒有多說。
      const first = bundle(turns, id, {
        temperatureScore: 34,
        heatProbeState: before,
      });
      assertEquals(moveOf(first), null);
      const written = nextProbeState(probeStateBefore(before, keys), {
        rose: true,
        probed: false,
        move: null,
        keys,
        session: SESSION,
      });
      // 沒重送、直接在 36 度送這一句的話會不會擲。
      const direct = moveOf(bundle(turns, id, {
        temperatureScore: 36,
        heatProbeState: before,
      }));
      if (direct) wouldRoll++;
      // 升到 36 度之後重送同一則：不多說。
      const again = bundle(turns, id, {
        temperatureScore: 36,
        heatProbeState: written,
      });
      assertEquals(moveOf(again), null, `${id} ${i}`);
      // 反過來：第一次在 90 度擲中，重送時算出來一樣就照做，不一樣（例如掉回 36 度後
      // 擲不中或換了一種）就不多說。
      const hot = moveOf(bundle(turns, id, { heatProbeState: before }));
      if (!hot) continue;
      const hotWritten = nextProbeState(probeStateBefore(before, keys), {
        rose: true,
        probed: false,
        move: hot,
        keys,
        session: SESSION,
      });
      assertEquals(
        moveOf(bundle(turns, id, { heatProbeState: hotWritten })),
        hot,
      );
      const cooled = moveOf(bundle(turns, id, {
        temperatureScore: 36,
        heatProbeState: hotWritten,
      }));
      assert(cooled === null || cooled === hot, `${id} ${i}`);
      if (cooled) kept++;
      else dropped++;
    }
  }
  assert(wouldRoll > 20, String(wouldRoll));
  assert(kept > 0 && dropped > 0, `${kept} ${dropped}`);
});
