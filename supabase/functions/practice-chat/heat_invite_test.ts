// 升溫改版 PR 5（PRACTICE_HEAT_RESPONSE）：邀約只留一句、記得她真的說過什麼、看互動回暖。
//
// 這一檔是不經 handler 的那一半：規則本身（回暖、畫面上的字、存檔怎麼讀怎麼寫），以及從
// `buildChatPromptBundle` 進去看她收到的字。接線（存檔的讀寫順序、重送、兩個請求同時進來、
// 落帳失敗、開關）在 `heat_invite_handler_test.ts`；認字的規則在 `invite_reading_test.ts`。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { heatSessionKey, heatTurnKeys } from "./heat_response.ts";
import {
  INVITE_OPENING_LINE,
  type InviteOpening,
  inviteOpeningPrompt,
} from "./invite_maturity.ts";
import {
  climbOneStage,
  effectiveStageFor,
  nextRepairing,
  REPAIRING_STAGE_LABEL,
  shownStageLabel,
} from "./practice_pacing.ts";
import { resolvePracticeProfile } from "./practice_persona.ts";
import { buildChatPromptBundle } from "./prompt.ts";
import {
  buildRelationshipThreadRpcParams,
  storedInviteStopped,
} from "./relationship_thread.ts";
import { STYLE_BY_PROFILE_ID } from "./reply_style.ts";
import {
  heatStyleBeforeTurn,
  inviteMemoryInSession,
  nextReplyStyleState,
  parseReplyStyleState,
  type ReplyStyleState,
  storedHeatStyleState,
  styleStateForSession,
} from "./reply_style_state.ts";
import type { PartnerMood, RelationshipStage } from "./temperature.ts";
import type { TurnResponsePlan } from "./turn_response_plan.ts";
import type { PracticeTurn } from "./validate.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });
const GIRLS = Object.keys(STYLE_BY_PROFILE_ID);
const MODES = ["beginner", "game"] as const;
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
const STYLE: ReplyStyleState = {
  version: 1,
  priorDecline: false,
  recentActs: [],
};
const bundle = (
  turns: PracticeTurn[],
  id: string,
  o: Record<string, unknown> = {},
  difficulty = "normal",
) =>
  buildChatPromptBundle(turns, profileOf(id, difficulty), {
    practiceMode: "beginner",
    temperatureScore: 60,
    familiarityScore: 40,
    partnerState: { mood: "neutral", innerThought: "" },
    replyStyle: true,
    agencyMode: "on",
    agencyState: ASKED,
    visiblePracticeThreadId: id,
    heatResponse: true,
    ...o,
  } as never);
type Bundle = ReturnType<typeof bundle>;
const system = (b: Bundle) => b.messages[0].content;
const planOf = (b: Bundle) => b.responsePlan as TurnResponsePlan;
const talk = (him: string, her = "真的 我手套都忘了帶") => [
  u("剛下班 今天冷死"),
  a(her),
  u(him),
];
const PLAIN = "後來我都改點無糖拿鐵了";
const SOFT = "那改天一起喝咖啡";
const DIRECT = "這週六下午一起喝咖啡？";
const TAIL =
  "邀約只照這一段；別處寫的階段和分數只是聊天進度，不是答應或拒絕的理由。不要說出這段文字。";
const LINES = Object.entries(INVITE_OPENING_LINE) as [InviteOpening, string][];
/** 她讀到的那一句是七句裡的哪一句；整份指令裡七句加起來只能出現一次。 */
function openingOf(b: Bundle): InviteOpening {
  const text = system(b);
  const found = LINES.filter(([, line]) => text.includes(line));
  // 「你想去就可以答應，不想也可以說不」那一句是「…哪天有空」那一句的開頭：兩句都對到時是長的。
  const own = found.filter(([key]) =>
    !(key === "concrete" && found.some(([other]) => other === "her_turn"))
  );
  assertEquals(own.length, 1, JSON.stringify(found.map(([key]) => key)));
  const [key, line] = own[0];
  assert(
    text.includes(`\n\ninviteMaturity(hidden guidance)\n${line}\n${TAIL}\n`),
    key,
  );
  assertEquals(text.split("inviteMaturity(hidden guidance)").length, 2);
  return key;
}
const plan = (over: Partial<TurnResponsePlan> = {}): TurnResponsePlan => ({
  styleVersion: "reply-style-v1",
  presetId: "concise_observer",
  policyStance: "open",
  situation: "neutral",
  primaryAct: "acknowledge",
  optionalAct: null,
  conditionalActs: [],
  bubbleCount: 1,
  questionBudget: 0,
  disclosureDepth: "none",
  seed: 1,
  ...over,
});
const SESSION = heatSessionKey("session-1");
const OTHER_SESSION = heatSessionKey("session-0");

// ── 邀約只有一句 ──
Deno.test("七句的原文照規格，一個字都不差；後面固定接同一句", () => {
  assertEquals(INVITE_OPENING_LINE, {
    declined:
      "你前面已經明確說過不要。他再提，一樣不答應，也不用重講一次理由。",
    declined_warm:
      "你前面已經明確說過不要。他再提，一樣先不答應；你自己改變主意、想見他了，就由你先開口。",
    wary:
      "這輪不談邀約：他約你，就說現在還不想，不用給時間，也不用解釋很多。你也不主動約他。",
    not_yet:
      "這輪你不主動約他。他約你，先不答應、也不給時間，口氣照本場難度；他沒約就照聊，不用防著他。",
    casual:
      "他隨口說「改天一起」，你想接就接，但不用答應時間；你想去的地方可以自然提到。他要約明確的時間地點，先保留。",
    concrete: "他提一個具體又輕鬆的安排，你想去就可以答應，不想也可以說不。",
    her_turn:
      "他提一個具體又輕鬆的安排，你想去就可以答應，不想也可以說不；你也可以順口說自己哪天有空。",
  });
  for (const [key, line] of LINES) {
    assertEquals(
      inviteOpeningPrompt(key),
      `\n\ninviteMaturity(hidden guidance)\n${line}\n${TAIL}`,
    );
  }
});

Deno.test("她只讀到一句邀約；他真的開口約的那一輪，那一句跟本輪回應方式是同一個判斷；七句都用得到", () => {
  const seen = new Set<InviteOpening>();
  let checked = 0;
  const STATES: [string, Record<string, unknown>][] = [
    ["沒事", {}],
    ["拒絕過", { styleState: { ...STYLE, priorDecline: true } }],
    ["還在意", { styleState: { ...STYLE, repairing: true } }],
    ["以後也不要約", { inviteStopped: true }],
  ];
  for (const id of [GIRLS[0], GIRLS[37], GIRLS[99]]) {
    for (const mode of MODES) {
      for (const heat of [10, 45, 70, 95]) {
        for (const familiarity of [10, 17, 45, 80, 95]) {
          for (const mood of ["neutral", "guarded", "amused"] as const) {
            for (const [name, state] of STATES) {
              const o = {
                practiceMode: mode,
                temperatureScore: heat,
                familiarityScore: familiarity,
                partnerState: { mood, innerThought: "" },
                ...state,
              };
              const where =
                `${id} ${mode} ${heat} ${familiarity} ${mood} ${name}`;
              // 沒在約的那一輪也只有一句，而且舊的那一段（寫給玩家看的分數與階段）不在了。
              const idle = bundle(talk(PLAIN), id, o);
              seen.add(openingOf(idle));
              for (
                const gone of [
                  "relationshipScore:",
                  "inviteStage:",
                  "dateChance:",
                  "線下邀約成熟度的隱藏邊界",
                ]
              ) assert(!system(idle).includes(gone), `${where} ${gone}`);
              // 他真的輕輕約、直接約：那一句說可以，本輪回應方式就是答應的那一邊；說不行就不是。
              const soft = bundle(talk(SOFT), id, o);
              const direct = bundle(talk(DIRECT), id, o);
              const softLine = openingOf(soft);
              const directLine = openingOf(direct);
              assertEquals(
                planOf(direct).policyStance === "open",
                directLine === "concrete" || directLine === "her_turn",
                `${where} 直接約 ${directLine} ${planOf(direct).policyStance}`,
              );
              assertEquals(
                planOf(soft).policyStance === "open",
                softLine === "concrete" || softLine === "her_turn" ||
                  softLine === "casual",
                `${where} 輕輕約 ${softLine} ${planOf(soft).policyStance}`,
              );
              for (
                const [b, line] of [[soft, softLine], [
                  direct,
                  directLine,
                ]] as const
              ) {
                assertEquals(
                  planOf(b).policyStance === "decline",
                  line === "declined" || line === "declined_warm",
                  `${where} ${line} ${planOf(b).policyStance}`,
                );
                seen.add(line);
                checked++;
              }
              // 拒絕過、以後也不要約：不管幾度、多熟，他再約都不答應。
              if (name === "拒絕過" || name === "以後也不要約") {
                assertEquals(planOf(direct).policyStance, "decline", where);
                assertEquals(planOf(soft).policyStance, "decline", where);
              }
              // 還在意、有防備：他約了也先不答應。
              if (name === "還在意" || mood === "guarded") {
                assertNotEquals(planOf(direct).policyStance, "open", where);
                assertNotEquals(planOf(soft).policyStance, "open", where);
              }
              if (name === "還在意") assertEquals(directLine, "wary", where);
            }
          }
        }
      }
    }
  }
  assertEquals(checked, 3 * 2 * 4 * 5 * 3 * 4 * 2);
  assertEquals(
    [...seen].sort(),
    LINES.map(([key]) => key).sort(),
    "七句都要有格子用得到",
  );
});

Deno.test("她上一則自己先約他：拒絕過也算解除、讀到可以答應那一句；有防備就不算；他改成去他家不算順著她", () => {
  const HER = "不然禮拜六一起去吃？";
  for (const id of [GIRLS[0], GIRLS[37]]) {
    for (const mode of MODES) {
      const o = {
        practiceMode: mode,
        temperatureScore: 30,
        familiarityScore: 10,
      };
      const declined = { styleState: { ...STYLE, priorDecline: true } };
      for (const state of [{}, declined, { inviteStopped: true }]) {
        const yes = bundle(talk("好啊 那禮拜六一起去吃拉麵？", HER), id, {
          ...o,
          ...state,
        });
        assertEquals(openingOf(yes), "concrete", `${id} ${mode}`);
        assertEquals(planOf(yes).policyStance, "open", `${id} ${mode}`);
        // 很熟也是同一句（規格的表由上往下，她先約的排第一）。
        assertEquals(
          openingOf(
            bundle(talk("好啊 那禮拜六一起去吃拉麵？", HER), id, {
              ...o,
              ...state,
              temperatureScore: 95,
              familiarityScore: 95,
            }),
          ),
          "concrete",
        );
      }
      // 她在防備：不算。
      const guarded = bundle(talk("好啊 那禮拜六一起去吃拉麵？", HER), id, {
        ...o,
        partnerState: { mood: "guarded", innerThought: "" },
      });
      assertEquals(openingOf(guarded), "wary");
      assertNotEquals(planOf(guarded).policyStance, "open");
      // 他把她約的吃飯改成去他家：不沿用她的意思，照平常的約法判斷（這裡還不熟＝不答應）。
      const home = bundle(talk("那禮拜六一起去我家吃吧", HER), id, o);
      assertNotEquals(planOf(home).policyStance, "open", `${id} ${mode}`);
      assert(
        openingOf(home) === "not_yet" || openingOf(home) === "wary",
        openingOf(home),
      );
      // 拒絕過的：他改成去他家，照樣是拒絕過。
      const homeAfterNo = bundle(talk("那禮拜六一起去我家吃吧", HER), id, {
        ...o,
        ...declined,
      });
      assertEquals(planOf(homeAfterNo).policyStance, "decline");
      assertEquals(openingOf(homeAfterNo), "declined");
      // 關著：她上一則約不約，照今天（拒絕過就是拒絕）。
      const off = bundle(talk("好啊 那禮拜六一起去吃拉麵？", HER), id, {
        ...o,
        ...declined,
        heatResponse: false,
      });
      assertEquals(planOf(off).policyStance, "decline");
    }
  }
});

Deno.test("17 分時他開口約，不會變成夠熟：Game 今天會答應的那幾格，開著時都不答應；本來就夠熟的照樣答應", () => {
  let flipped = 0;
  for (const id of GIRLS) {
    for (const him of [SOFT, "改天一起吃飯？", "找一天出來喝咖啡吧"]) {
      for (const heat of [30, 45, 60]) {
        const o = {
          practiceMode: "game",
          temperatureScore: heat,
          familiarityScore: 17,
        };
        const on = bundle(talk(him), id, o);
        const off = bundle(talk(him), id, { ...o, heatResponse: false });
        assertNotEquals(
          planOf(on).policyStance,
          "open",
          `${id} ${heat} ${him}`,
        );
        const line = openingOf(on);
        assert(line === "not_yet" || line === "wary", `${id} ${him} ${line}`);
        if (planOf(off).policyStance === "open") flipped++;
      }
    }
  }
  // 今天真的有「他一開口約就被當成夠熟」的格子；不然這一條是空的。
  assert(flipped > 0, String(flipped));
  // 又熱又熟：照樣答應。
  const warm = bundle(talk(DIRECT), GIRLS[0], {
    practiceMode: "game",
    temperatureScore: 95,
    familiarityScore: 95,
  });
  assertEquals(planOf(warm).policyStance, "open");
});

Deno.test("Game 只剩一套階段：她讀到的字沒有關係階段那一段，也沒有兩行速約方向；新手照樣有關係階段；關著都照舊", () => {
  const gameState = {
    phase: "P2_VALUE",
    pv: 40,
    fp: 50,
    inv: 30,
    safety: 70,
    turnCount: 3,
    failureCounts: {},
    realityFlagCounts: {},
    lastSpeedInviteDirection: "soft_invite_probe",
  };
  for (const id of [GIRLS[0], GIRLS[37], GIRLS[99]]) {
    for (const him of [PLAIN, SOFT, DIRECT]) {
      const o = { practiceMode: "game", gameState };
      const on = system(bundle(talk(him), id, o));
      const off = system(bundle(talk(him), id, { ...o, heatResponse: false }));
      for (
        const gone of [
          "關係階段：",
          "speedInviteDirection:",
          "lastSpeedInviteDirection:",
        ]
      ) {
        assert(off.includes(gone), `${id} 關著要有 ${gone}`);
        assert(!on.includes(gone), `${id} 開著不該有 ${gone}`);
      }
      // 只拿掉那兩行：階段提示那一套其他行都還在。
      assert(on.includes("gameMode(hidden guidance)"));
      for (const kept of ["targetVariable:", "lastTargetVariable:"]) {
        assertEquals(on.includes(kept), off.includes(kept), kept);
      }
      // 新手：關係階段那一段開著也有，而且沒有 Game 的東西。
      const beginner = system(bundle(talk(him), id));
      assert(beginner.includes("\n關係階段："));
      assert(!beginner.includes("gameMode(hidden guidance)"));
    }
  }
  // Game 不回報「這一輪寫進指令的階段」；新手有。
  assertEquals(
    "heatStage" in bundle(talk(PLAIN), GIRLS[0], { practiceMode: "game" }),
    false,
  );
  assertEquals(bundle(talk(PLAIN), GIRLS[0]).heatStage, "flirt_allowed");
  assertEquals(
    "heatStage" in bundle(talk(PLAIN), GIRLS[0], { heatResponse: false }),
    false,
  );
});

// ── 回暖 ──
Deno.test("還在不在意：起防備、被惹到就開始；「嗯」「哈哈」、多聊幾輪都不算好；他讓她升溫或她心情轉好才算", () => {
  const mood = (m: PartnerMood | null, rose = false) => ({ mood: m, rose });
  // 開始。
  assertEquals(nextRepairing(false, mood("guarded")), true);
  assertEquals(nextRepairing(false, mood("annoyed")), true);
  // 她還在防備：他這句就算讓她升溫也還沒過去。
  assertEquals(nextRepairing(true, mood("guarded", true)), true);
  // 「嗯」、多聊幾輪：心情普通、沒升溫。
  let repairing = true;
  for (let i = 0; i < 8; i++) {
    repairing = nextRepairing(repairing, mood("neutral"));
    assertEquals(repairing, true, `第 ${i + 1} 輪`);
  }
  assertEquals(nextRepairing(true, mood(null)), true);
  // 過去了。
  assertEquals(nextRepairing(true, mood("neutral", true)), false);
  for (const m of ["curious", "amused", "comfortable"] as const) {
    assertEquals(nextRepairing(true, mood(m)), false, m);
  }
  // 本來就沒事的不會變成在意。
  assertEquals(nextRepairing(false, mood("neutral")), false);
  assertEquals(nextRepairing(false, mood(null)), false);
});

Deno.test("回暖一輪最多一階；還在意時不往上；冷掉可以一次掉到底；沒有上一輪的紀錄照今天的算法", () => {
  const info = (stage: RelationshipStage) =>
    ({ stage, label: "建立熟悉中" }) as const;
  const up = (
    target: RelationshipStage,
    previous: RelationshipStage | null,
    repairing = false,
  ) => climbOneStage(info(target), previous, repairing).stage;
  assertEquals(up("flirt_allowed", "building_familiarity"), "personal_allowed");
  assertEquals(up("flirt_allowed", "personal_allowed"), "flirt_allowed");
  assertEquals(up("flirt_allowed", "flirt_allowed"), "flirt_allowed");
  assertEquals(
    up("personal_allowed", "building_familiarity"),
    "personal_allowed",
  );
  // 還在意：停在原地。
  assertEquals(
    up("flirt_allowed", "building_familiarity", true),
    "building_familiarity",
  );
  assertEquals(
    up("flirt_allowed", "personal_allowed", true),
    "personal_allowed",
  );
  // 冷掉：一次到底，還在意時也一樣。
  assertEquals(
    up("building_familiarity", "flirt_allowed"),
    "building_familiarity",
  );
  assertEquals(
    up("building_familiarity", "flirt_allowed", true),
    "building_familiarity",
  );
  // 沒有紀錄（第一輪、舊對話、開關剛開）：照目標階。
  assertEquals(up("flirt_allowed", null), "flirt_allowed");
  assertEquals(up("flirt_allowed", null, true), "flirt_allowed");
  assertEquals(
    climbOneStage(info("flirt_allowed"), "building_familiarity").label,
    "可以聊個人",
  );

  // 整支：熟悉 80、溫度 80（照分數是輕推曖昧）。
  const at = (previous: RelationshipStage | null, repairing = false) =>
    effectiveStageFor({
      familiarityScore: 80,
      temperatureScore: 80,
      mood: "neutral",
      userTurnCount: 4,
      difficulty: "normal",
      previous,
      repairing,
    }).stage;
  assertEquals(at(null), "flirt_allowed");
  let stage: RelationshipStage = "building_familiarity";
  const walked: RelationshipStage[] = [];
  for (let i = 0; i < 3; i++) walked.push(stage = at(stage));
  assertEquals(walked, ["personal_allowed", "flirt_allowed", "flirt_allowed"]);
  assertEquals(at("building_familiarity", true), "building_familiarity");
});

Deno.test("她讀到的關係階段（新手）：照上一輪的階段一輪一階、還在意不往上；沒有紀錄時跟今天一字不差", () => {
  const stageLine = (b: Bundle) =>
    system(b).match(/\n關係階段：([^\n]*)\n/u)?.[1];
  const o = { temperatureScore: 80, familiarityScore: 80 };
  const withStage = (stage?: RelationshipStage, repairing = false) =>
    bundle(talk(PLAIN), GIRLS[0], {
      ...o,
      styleState: {
        ...STYLE,
        ...(stage ? { stage } : {}),
        ...(repairing ? { repairing: true } : {}),
      },
    });
  assertEquals(stageLine(withStage()), "可以輕推曖昧");
  assertEquals(stageLine(withStage("building_familiarity")), "可以聊個人");
  assertEquals(withStage("building_familiarity").heatStage, "personal_allowed");
  assertEquals(stageLine(withStage("personal_allowed")), "可以輕推曖昧");
  assertEquals(
    stageLine(withStage("building_familiarity", true)),
    "建立熟悉中",
  );
  assertEquals(
    withStage("building_familiarity", true).heatStage,
    "building_familiarity",
  );
  // 沒有紀錄：整段跟關著時同一段字。
  const block = (b: Bundle) =>
    system(b).match(/\n關係階段：[^\n]*\n[^\n]*\n不得向使用者[^\n]*/u)?.[0];
  assert(block(withStage()));
  assertEquals(
    block(withStage()),
    block(bundle(talk(PLAIN), GIRLS[0], { ...o, heatResponse: false })),
  );
  // 關著：存檔裡就算帶著那幾格，她讀到的字一個都不變。
  assertEquals(
    system(bundle(talk(PLAIN), GIRLS[0], {
      ...o,
      heatResponse: false,
      inviteStopped: true,
      styleState: { ...STYLE, stage: "building_familiarity", repairing: true },
    })),
    system(bundle(talk(PLAIN), GIRLS[0], {
      ...o,
      heatResponse: false,
      styleState: STYLE,
    })),
  );
});

Deno.test("畫面上的階段字：還在意寫「先聊原本的話題」；不然照分數，但不比她願意聊的更前面", () => {
  assertEquals(REPAIRING_STAGE_LABEL, "先聊原本的話題");
  for (
    const scored of [
      "building_familiarity",
      "personal_allowed",
      "flirt_allowed",
    ] as const
  ) {
    assertEquals(
      shownStageLabel(scored, { effective: scored, repairing: true }),
      "先聊原本的話題",
    );
    assertEquals(
      shownStageLabel(scored, { effective: null, repairing: true }),
      "先聊原本的話題",
    );
  }
  const shown = (
    scored: RelationshipStage,
    effective: RelationshipStage | null,
  ) => shownStageLabel(scored, { effective, repairing: false });
  // 沒有她那一側的階段（Game、舊對話）：照分數。
  assertEquals(shown("flirt_allowed", null), "可以輕推曖昧");
  assertEquals(shown("building_familiarity", null), "建立熟悉中");
  // 分數比她願意聊的前面：寫她願意聊的。
  assertEquals(shown("flirt_allowed", "personal_allowed"), "可以聊個人");
  assertEquals(shown("flirt_allowed", "building_familiarity"), "建立熟悉中");
  // 她願意聊的比分數前面（回合下限）：照分數，不超前。
  assertEquals(shown("building_familiarity", "flirt_allowed"), "建立熟悉中");
  assertEquals(shown("personal_allowed", "personal_allowed"), "可以聊個人");
});

// ── 存檔怎麼讀 ──
Deno.test("存檔裡的壞值當作沒有、不丟例外；沒有紀錄的舊對話照常；開關關著用的那一支根本不讀這幾格", () => {
  const ok = { version: 1, priorDecline: true, recentActs: ["answer"] };
  const before = { at: "abc123", session: SESSION };
  // 好的值。
  assertEquals(
    storedHeatStyleState({
      replyStyle: {
        ...ok,
        declinedIn: SESSION,
        stage: "personal_allowed",
        repairing: true,
        heatBefore: { ...before, stage: "flirt_allowed", repairing: true },
        probe: { recent: [true], since: 3 },
      },
    }),
    {
      version: 1,
      priorDecline: true,
      declinedIn: SESSION,
      recentActs: ["answer"],
      stage: "personal_allowed",
      repairing: true,
      heatBefore: { ...before, stage: "flirt_allowed", repairing: true },
    },
  );
  // 舊對話：只有原本那三格。
  assertEquals(storedHeatStyleState({ replyStyle: ok }), {
    version: 1,
    priorDecline: true,
    recentActs: ["answer"],
  });
  // 每一格各自的壞值：那一格當作沒有，其他照讀。
  const BAD: unknown[] = [
    null,
    0,
    1,
    "",
    "true",
    "yes",
    [],
    {},
    ["x"],
    { a: 1 },
    "not_a_stage",
    "SESSION-1",
    "x".repeat(9),
    "有中文",
    -1,
    NaN,
    false,
  ];
  // 指紋那幾格只認「8 個以內的小寫英數」；剛好長那樣的字串（"true"）只是一個對不上任何一場
  // 的指紋，不算壞值。
  const looksLikeKey = (bad: unknown) =>
    typeof bad === "string" && /^[0-9a-z]{1,8}$/u.test(bad);
  for (const bad of BAD) {
    for (const key of ["declinedIn", "stage", "repairing", "heatBefore"]) {
      if (key === "declinedIn" && looksLikeKey(bad)) continue;
      const parsed = storedHeatStyleState({
        replyStyle: { ...ok, [key]: bad },
      });
      assertEquals(
        parsed,
        { version: 1, priorDecline: true, recentActs: ["answer"] },
        `${key}=${JSON.stringify(bad)}`,
      );
    }
    for (const key of ["at", "session"]) {
      if (looksLikeKey(bad)) continue;
      assertEquals(
        storedHeatStyleState({
          replyStyle: { ...ok, heatBefore: { ...before, [key]: bad } },
        })?.heatBefore,
        undefined,
        `heatBefore.${key}=${JSON.stringify(bad)}`,
      );
    }
    // 選填的兩格壞掉：只丟那一格。
    assertEquals(
      storedHeatStyleState({
        replyStyle: {
          ...ok,
          heatBefore: { ...before, stage: bad, repairing: bad },
        },
      })?.heatBefore,
      before,
      JSON.stringify(bad),
    );
    // 整份 recent_facts、整份 replyStyle 是壞的：null。
    assertEquals(storedHeatStyleState(bad), null);
    assertEquals(storedHeatStyleState({ replyStyle: bad }), null);
    assertEquals(storedInviteStopped(bad), false);
    assertEquals(
      storedInviteStopped({ inviteStopped: bad }),
      false,
      JSON.stringify(bad),
    );
  }
  assertEquals(storedInviteStopped({ inviteStopped: true }), true);
  assertEquals(storedInviteStopped({}), false);
  assertEquals(storedInviteStopped(undefined), false);
  // 沒拒絕過卻帶著場次：不讀。
  assertEquals(
    storedHeatStyleState({
      replyStyle: { ...ok, priorDecline: false, declinedIn: SESSION },
    }),
    { version: 1, priorDecline: false, recentActs: ["answer"] },
  );
  // 原本那三格壞掉：整份 null（跟今天一樣），不會只靠新的那幾格變成有效狀態。
  assertEquals(
    storedHeatStyleState({
      replyStyle: { ...ok, priorDecline: "yes", repairing: true },
    }),
    null,
  );
  // 開關關著用的那一支：新的幾格讀都不讀。
  assertEquals(
    parseReplyStyleState({
      replyStyle: {
        ...ok,
        declinedIn: SESSION,
        stage: "personal_allowed",
        repairing: true,
        heatBefore: before,
      },
    }),
    { version: 1, priorDecline: true, recentActs: ["answer"] },
  );
  // 壞值進到整理那一步也照常：全部當作沒有。
  const cleaned = heatStyleBeforeTurn({
    stored: storedHeatStyleState({ replyStyle: { ...ok, stage: 7 } }),
    inviteStopped: storedInviteStopped({ inviteStopped: "true" }),
    turns: talk(PLAIN),
    session: SESSION,
    herReplies: 1,
    at: heatTurnKeys(talk(PLAIN)).now,
    wary: false,
  });
  assertEquals(cleaned.inviteStopped, false);
  assertEquals(cleaned.state, {
    version: 1,
    priorDecline: true,
    recentActs: ["answer"],
  });
});

Deno.test("換新的一場：只清「明確拒絕過」，看的是哪一場記下的；開關打開以前記的，這一場回過才算這一場的", () => {
  const declined: ReplyStyleState = {
    ...STYLE,
    priorDecline: true,
    declinedIn: OTHER_SESSION,
    stage: "personal_allowed",
    repairing: true,
  };
  // 上一場記的：清掉；還在意、階段照樣接著。這一場聊到第幾句都一樣（第一句的存檔沒寫成、
  // 第二句才讀到，也不會認成這一場的）。
  for (const herReplies of [0, 1, 2, 7]) {
    assertEquals(
      styleStateForSession(declined, { id: SESSION, herReplies }),
      {
        version: 1,
        priorDecline: false,
        recentActs: [],
        stage: "personal_allowed",
        repairing: true,
      },
      String(herReplies),
    );
  }
  // 這一場記的：留著，第幾句都一樣。
  const here = { ...declined, declinedIn: SESSION };
  for (const herReplies of [0, 1, 5]) {
    assertEquals(
      styleStateForSession(here, { id: SESSION, herReplies }),
      here,
    );
  }
  // 開關打開以前記的（沒有場次）：這一場她回過了＝這一場的；還沒回過＝新的一場，重新算。
  const legacy: ReplyStyleState = { ...STYLE, priorDecline: true };
  assertEquals(
    styleStateForSession(legacy, { id: SESSION, herReplies: 3 }),
    legacy,
  );
  assertEquals(
    styleStateForSession(legacy, { id: SESSION, herReplies: 0 }),
    STYLE,
  );
  // 沒拒絕過、沒有存檔：原樣。
  assertEquals(
    styleStateForSession(STYLE, { id: SESSION, herReplies: 0 }),
    STYLE,
  );
  assertEquals(
    styleStateForSession(null, { id: SESSION, herReplies: 0 }),
    null,
  );
});

// ── 存檔怎麼寫 ──
Deno.test("記不記得看她真的說了什麼：改期、先保留、換地方不記；明說不想見面記在這一場；只說「不要」要程式這輪請她講界線才記", () => {
  const asked = [a("嗨"), u(DIRECT)];
  const after = (
    reply: string,
    p: TurnResponsePlan | null = plan(),
    prev: ReplyStyleState | null = STYLE,
  ) =>
    nextReplyStyleState(prev, p, {
      reply,
      turns: asked,
      session: SESSION,
    });
  const boundary = plan({
    situation: "early_invite",
    primaryAct: "direct_boundary",
  });
  const declineStance = plan({ policyStance: "decline" });
  // 不記：就算這一輪程式請她直接講界線（她實際上說的是改期、先保留）。
  for (
    const reply of [
      "這週剛好要值班，下週呢",
      "也太快了吧 先聊聊",
      "先聊聊再說",
      "不要那家，隔壁那間可以",
      "哈哈你很好笑",
      "好啊 幾點",
    ]
  ) {
    for (const p of [plan(), boundary, declineStance, null]) {
      const next = after(reply, p);
      assertEquals(next.priorDecline, false, reply);
      assertEquals("declinedIn" in next, false, reply);
    }
  }
  // 明說不想見面、以後也不要：不管這一輪原本請她怎麼回都記，而且記是哪一場。
  for (const reply of ["我還不想見面，就聊天吧", "以後也不要再約我"]) {
    for (const p of [plan(), boundary, null]) {
      const next = after(reply, p);
      assertEquals(next.priorDecline, true, reply);
      assertEquals(next.declinedIn, SESSION, reply);
    }
  }
  // 只說「不要」「不行啦」：程式請她講界線（或這輪本來就是拒絕）才記。
  for (const reply of ["不要", "不行啦"]) {
    assertEquals(after(reply, plan()).priorDecline, false, reply);
    assertEquals(after(reply, null).priorDecline, false, reply);
    assertEquals(after(reply, boundary).priorDecline, true, reply);
    assertEquals(after(reply, declineStance).priorDecline, true, reply);
  }
  // 記下之後這一場都記得：聊別的、客氣、改期都不會解除。
  const declined: ReplyStyleState = {
    ...STYLE,
    priorDecline: true,
    declinedIn: SESSION,
  };
  for (
    const reply of [
      "哈哈你很好笑",
      "謝謝你 你人真好",
      "這週剛好要值班，下週呢",
      "再看看",
      "不要",
      "好啊 那你想聊什麼",
    ]
  ) {
    const next = after(reply, plan(), declined);
    assertEquals(next.priorDecline, true, reply);
    assertEquals(next.declinedIn, SESSION, reply);
  }
  // 三種解除：她自己開口約、明白改口、他約了她直接說好。
  for (const reply of ["不然禮拜六一起去吃？", "其實見面也可以啦", "好啊"]) {
    const next = after(reply, plan(), declined);
    assertEquals(next.priorDecline, false, reply);
    assertEquals("declinedIn" in next, false, reply);
  }
  // 這一輪沒有計畫：最近的動作原樣，邀約那幾格照樣推進。
  assertEquals(
    after("我還不想見面，就聊天吧", null, {
      ...STYLE,
      recentActs: ["answer", "tease"],
    }).recentActs,
    ["answer", "tease"],
  );
});

Deno.test("開關關著的寫法逐字不變：不傳第三個參數，上一份就算帶著新的幾格也不會寫回去；開著才多寫", () => {
  const prev = {
    ...STYLE,
    priorDecline: true,
    declinedIn: SESSION,
    stage: "personal_allowed",
    repairing: true,
    heatBefore: { at: "abc", session: SESSION },
    probe: { recent: [true], since: 2 },
  } as ReplyStyleState;
  assertEquals(nextReplyStyleState(prev, plan()), {
    version: 1,
    priorDecline: true,
    recentActs: ["acknowledge"],
  });
  assertEquals(
    JSON.stringify(nextReplyStyleState(prev, plan())),
    '{"version":1,"priorDecline":true,"recentActs":["acknowledge"]}',
  );
  // 只傳升溫紀錄（PR 4 的寫法）：照計畫記，不看她說了什麼。
  assertEquals(
    nextReplyStyleState(STYLE, plan({ policyStance: "decline" }), {
      probe: { recent: [true], since: 2 },
    }),
    {
      version: 1,
      priorDecline: true,
      recentActs: ["acknowledge"],
      probe: { recent: [true], since: 2 },
    },
  );
  // 開著：多寫階段、還在意、這一輪開始以前的樣子。
  const before = {
    at: "abc",
    session: SESSION,
    stage: "building_familiarity",
  } as const;
  assertEquals(
    nextReplyStyleState(STYLE, plan(), {
      probe: { recent: [true], since: 2 },
      stage: "personal_allowed",
      repairing: true,
      reply: "哈哈",
      turns: talk(PLAIN),
      session: SESSION,
      before,
    }),
    {
      version: 1,
      priorDecline: false,
      recentActs: ["acknowledge"],
      stage: "personal_allowed",
      probe: { recent: [true], since: 2 },
      repairing: true,
      heatBefore: before,
    },
  );
  // 不在意了：那一格整個不存在（不是 false）。
  assertEquals(
    "repairing" in
      nextReplyStyleState(STYLE, plan(), { repairing: false, reply: "哈哈" }),
    false,
  );
});

Deno.test("「以後也不要約」寫在整段關係上：true 才寫、false 拿掉、沒傳不動；不改呼叫端的物件", () => {
  const base = {
    userId: "u",
    visibleThreadId: "t",
    profileId: "practice_girl_001",
    practiceMode: "beginner",
    temperatureScore: 50,
    familiarityScore: 50,
    aiTurnCount: 3,
  } as unknown as Parameters<typeof buildRelationshipThreadRpcParams>[0];
  const facts = (over: Record<string, unknown>) =>
    buildRelationshipThreadRpcParams({ ...base, ...over })
      .p_recent_facts as Record<string, unknown>;
  const existing = { inviteStopped: true, somethingElse: { a: 1 } };
  const frozen = JSON.stringify(existing);
  // 沒傳：跟今天一樣——agency on 時原樣留著，其餘從零重建（那一格不在）。
  assertEquals(
    facts({ agencyMode: "on", existingRecentFacts: existing }).inviteStopped,
    true,
  );
  assertEquals(
    "inviteStopped" in facts({ existingRecentFacts: existing }),
    false,
  );
  assertEquals(
    "inviteStopped" in
      facts({ agencyMode: "shadow", existingRecentFacts: existing }),
    false,
  );
  assertEquals(
    JSON.stringify(facts({ agencyMode: "on", existingRecentFacts: existing })),
    JSON.stringify(
      facts({
        agencyMode: "on",
        existingRecentFacts: existing,
        inviteStopped: undefined,
      }),
    ),
  );
  // true：寫上去（原本沒有也寫）。
  assertEquals(
    facts({ agencyMode: "on", existingRecentFacts: {}, inviteStopped: true })
      .inviteStopped,
    true,
  );
  // false：拿掉那一格，別的不認識的 key 原樣留著。
  const cleared = facts({
    agencyMode: "on",
    existingRecentFacts: existing,
    inviteStopped: false,
  });
  assertEquals("inviteStopped" in cleared, false);
  assertEquals(cleared.somethingElse, { a: 1 });
  assertEquals(JSON.stringify(existing), frozen);
  // 寫上去的只會是 true：不會把別的值寫成這一格。
  assertEquals(
    facts({
      agencyMode: "on",
      existingRecentFacts: { inviteStopped: "yes" },
      inviteStopped: false,
    }).inviteStopped,
    undefined,
  );
});

// ── 這一輪開始以前她這一側的狀態 ──
Deno.test("這一輪開始以前：上一場的拒絕不帶過來；對話裡看得到她說過不要，存檔沒有也算；心情還在防備就當作還在意", () => {
  const turns = [
    u("嗨"),
    a("嗨"),
    u(DIRECT),
    a("我還不想見面，就聊天吧"),
    u("好 那聊妳的貓"),
  ];
  const at = heatTurnKeys(turns).now;
  const before = (o: Partial<Parameters<typeof heatStyleBeforeTurn>[0]> = {}) =>
    heatStyleBeforeTurn({
      stored: null,
      inviteStopped: false,
      turns,
      session: SESSION,
      herReplies: 2,
      at,
      wary: false,
      ...o,
    });
  // 存檔是空的（那一輪沒寫成、或被較舊的請求蓋掉）：對話裡看得到，照樣算拒絕過。
  assertEquals(before().state.priorDecline, true);
  assertEquals(before().inviteStopped, false);
  // 那一則是上一場留在畫面上的（這一場她只回過 0、1 次，看不到那麼前面）：不算。
  const later = [...turns, a("牠叫阿福"), u("幾歲了")];
  assertEquals(
    before({ turns: later, herReplies: 1, at: heatTurnKeys(later).now }).state
      .priorDecline,
    false,
  );
  assertEquals(before({ herReplies: 0 }).state.priorDecline, false);
  // 上一場記在存檔裡的：不帶過來；這一場記的：留著。
  const stored: ReplyStyleState = {
    ...STYLE,
    priorDecline: true,
    declinedIn: OTHER_SESSION,
    repairing: true,
    stage: "personal_allowed",
  };
  const fresh = before({ stored, turns: talk(PLAIN), herReplies: 1 });
  assertEquals(fresh.state.priorDecline, false);
  assertEquals("declinedIn" in fresh.state, false);
  // 還在意、階段接著上一場。
  assertEquals(fresh.state.repairing, true);
  assertEquals(fresh.state.stage, "personal_allowed");
  assertEquals(
    before({
      stored: { ...stored, declinedIn: SESSION },
      turns: talk(PLAIN),
      herReplies: 1,
    }).state.priorDecline,
    true,
  );
  // 「以後也不要約」：存檔有就有（換場照樣）；對話裡她說過也算。
  assertEquals(
    before({ inviteStopped: true, turns: talk(PLAIN), herReplies: 0 })
      .inviteStopped,
    true,
  );
  const never = [u("嗨"), a("嗨"), u(DIRECT), a("以後也不要再約我"), u("好")];
  const fromChat = before({ turns: never, at: heatTurnKeys(never).now });
  assertEquals(fromChat.inviteStopped, true);
  assertEquals(fromChat.state.priorDecline, true);
  // 她後來自己開口約了：對話重看一次也是解除，不會又變回拒絕過。
  const reopened = [
    ...never.slice(0, 4),
    u("好 那聊別的"),
    a("不然禮拜六一起去吃？"),
    u("好啊"),
  ];
  const open = before({
    turns: reopened,
    herReplies: 3,
    at: heatTurnKeys(reopened).now,
  });
  assertEquals(open.state.priorDecline, false);
  assertEquals(open.inviteStopped, false);
  // 心情還在防備或被惹到：存檔的「還在意」沒寫成也當作還在意。
  assertEquals(
    before({ wary: true, turns: talk(PLAIN) }).state.repairing,
    true,
  );
  assertEquals(
    "repairing" in before({ turns: talk(PLAIN) }).state,
    false,
  );
});

Deno.test("同一則重送：階段退回這一則開始以前那一階、開始以前還在意就照樣在意；不是同一則就照存檔", () => {
  const turns = talk(PLAIN);
  const at = heatTurnKeys(turns).now!;
  // 第一次送完之後的存檔：階段已經往上一階、已經不在意了。
  const stored: ReplyStyleState = {
    ...STYLE,
    stage: "personal_allowed",
    heatBefore: {
      at,
      session: SESSION,
      stage: "building_familiarity",
      repairing: true,
    },
  };
  const resend = heatStyleBeforeTurn({
    stored,
    inviteStopped: false,
    turns,
    session: SESSION,
    herReplies: 2,
    at,
    wary: false,
  });
  assertEquals(resend.state.stage, "building_familiarity");
  assertEquals(resend.state.repairing, true);
  // 這一輪寫回去的「開始以前」跟第一次一樣：重送幾次都不會越走越前面。
  assertEquals(resend.before, stored.heatBefore);
  // 第一次開始以前沒有階段紀錄：重送也當作沒有（照分數），不拿第一次寫的當上一輪。
  const first = heatStyleBeforeTurn({
    stored: { ...stored, heatBefore: { at, session: SESSION } },
    inviteStopped: false,
    turns,
    session: SESSION,
    herReplies: 2,
    at,
    wary: false,
  });
  assertEquals("stage" in first.state, false);
  assertEquals("repairing" in first.state, false);
  // 下一則（不是重送）、別場的同一句話：照存檔。
  const next = [...turns, a("嗯嗯"), u("那妳呢")];
  for (
    const o of [
      { turns: next, at: heatTurnKeys(next).now, session: SESSION },
      { turns, at, session: OTHER_SESSION },
    ]
  ) {
    const r = heatStyleBeforeTurn({
      stored,
      inviteStopped: false,
      herReplies: 2,
      wary: false,
      ...o,
    });
    assertEquals(r.state.stage, "personal_allowed");
    assertEquals("repairing" in r.state, false);
  }
  // 重送時帳本已經多算了她這一則，而對話裡還沒有：少看一組，不會看到上一場留在畫面上的。
  const carried = [
    u(DIRECT),
    a("我還不想見面，就聊天吧"),
    u("好 那聊妳的貓"),
  ];
  const carriedAt = heatTurnKeys(carried).now!;
  const r = heatStyleBeforeTurn({
    stored: { ...STYLE, heatBefore: { at: carriedAt, session: SESSION } },
    inviteStopped: false,
    turns: carried,
    session: SESSION,
    herReplies: 1,
    at: carriedAt,
    wary: false,
  });
  assertEquals(r.state.priorDecline, false);
});

Deno.test("對話重看：只看這一場她回過的那幾組；次數是壞值就一組都不看；一個人灌很長的字也很快", () => {
  const turns = [
    u(DIRECT),
    a("不要再約我了"),
    u("好啦"),
    a("嗯"),
    u("今天好冷"),
    a("真的"),
    u("妳吃了嗎"),
  ];
  assertEquals(inviteMemoryInSession(turns, 3), {
    declined: true,
    stopped: true,
  });
  assertEquals(inviteMemoryInSession(turns, 2), {
    declined: false,
    stopped: false,
  });
  for (const bad of [0, -1, NaN, 1.5, Infinity]) {
    assertEquals(inviteMemoryInSession(turns, bad), {
      declined: false,
      stopped: false,
    }, String(bad));
  }
  // 次數比對話裡的組數多：有幾組看幾組。
  assertEquals(inviteMemoryInSession(turns, 99).stopped, true);
  // 她一則分成兩顆泡泡：合起來讀（「不要啦／我是說不要那家 隔壁那間可以」不是拒絕）。
  assertEquals(
    inviteMemoryInSession([
      u(DIRECT),
      a("不要啦"),
      a("我是說不要那家 隔壁那間可以"),
      u("好"),
    ], 1),
    { declined: false, stopped: false },
  );
  // 最壞的輸入：130 則、每則 500 字、全是容易讓規則來回重試的字。
  for (const unit of ["「", "以後", "好", "見面", "不要再"]) {
    const text = unit.repeat(500).slice(0, 500);
    const flood: PracticeTurn[] = [];
    for (let i = 0; i < 130; i++) flood.push(i % 5 === 0 ? u(text) : a(text));
    const started = performance.now();
    inviteMemoryInSession(flood, 20);
    const took = performance.now() - started;
    assert(took < 3000, `${unit} ${Math.round(took)}ms`);
  }
});

Deno.test("換了角色（handler 的 threadProfileMismatch）：存檔、對話、帳本的心情一律不看；之後同一場只看那一則以後她的回覆", () => {
  const turns = [
    u(DIRECT),
    a("以後也不要再約我"),
    u("嗨 今天好嗎"),
  ];
  const at = heatTurnKeys(turns).now!;
  const stored: ReplyStyleState = {
    ...STYLE,
    priorDecline: true,
    declinedIn: SESSION,
    stage: "flirt_allowed",
    repairing: true,
    heatBefore: { at: "abc", session: SESSION, repairing: true },
  };
  const fresh = heatStyleBeforeTurn({
    stored,
    inviteStopped: true,
    turns,
    session: SESSION,
    herReplies: 1,
    at,
    wary: true,
    otherCharacter: true,
  });
  assertEquals(fresh, {
    state: STYLE,
    inviteStopped: false,
    before: { at, session: SESSION },
    from: { at, session: SESSION },
    ledgerMoodTrusted: false,
  });
  // 那一輪寫回去的存檔帶著「從哪一則開始」。
  const written = nextReplyStyleState(fresh.state, plan(), {
    reply: "嗨",
    turns,
    session: SESSION,
    before: fresh.before,
    from: fresh.from,
  });
  assertEquals(written.from, { at, session: SESSION });
  assertEquals(
    storedHeatStyleState({ replyStyle: written })?.from,
    written.from,
  );
  // 下一輪（那一列已經是新角色的）：那一則以前她的回覆、帳本的心情都不算。
  const next = [...turns, a("嗨"), u("今天好冷")];
  const second = heatStyleBeforeTurn({
    stored: storedHeatStyleState({ replyStyle: written }),
    inviteStopped: false,
    turns: next,
    session: SESSION,
    herReplies: 2,
    at: heatTurnKeys(next).now,
    wary: true,
  });
  assertEquals(second.state.priorDecline, false);
  assertEquals(second.inviteStopped, false);
  assertEquals("repairing" in second.state, false);
  assertEquals(second.ledgerMoodTrusted, false);
  assertEquals(second.from, written.from);
  // 那一則以後她自己說的照樣算。
  const own = [...turns, a("我還不想見面，就聊天吧"), u("好")];
  assertEquals(
    heatStyleBeforeTurn({
      stored: storedHeatStyleState({ replyStyle: written }),
      inviteStopped: false,
      turns: own,
      session: SESSION,
      herReplies: 2,
      at: heatTurnKeys(own).now,
      wary: false,
    }).state.priorDecline,
    true,
  );
  assertEquals(inviteMemoryInSession(own, 2, at).declined, true);
  assertEquals(inviteMemoryInSession(next, 2, at).stopped, false);
  assertEquals(inviteMemoryInSession(next, 2).stopped, true);
  // 對話被截短、找不到那一則：一組都不看。
  assertEquals(inviteMemoryInSession(next, 2, "zzzz"), {
    declined: false,
    stopped: false,
  });
  // 換新的一場：那個記號不再用（整場都是她），帳本的心情照常可以補。
  const later = heatStyleBeforeTurn({
    stored: storedHeatStyleState({ replyStyle: written }),
    inviteStopped: false,
    turns: talk(PLAIN),
    session: OTHER_SESSION,
    herReplies: 1,
    at: heatTurnKeys(talk(PLAIN)).now,
    wary: true,
  });
  assertEquals(later.from, null);
  assertEquals(later.ledgerMoodTrusted, true);
  assertEquals(later.state.repairing, true);
  // 壞值當作沒有。
  for (const bad of [null, 1, "x", [], {}, { at: 1, session: "ok" }]) {
    assertEquals(
      storedHeatStyleState({ replyStyle: { ...STYLE, from: bad } })?.from,
      undefined,
    );
  }
});
