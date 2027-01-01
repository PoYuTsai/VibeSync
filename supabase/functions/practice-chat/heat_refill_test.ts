// 升溫改版 PR 6 的另一張（PRACTICE_HEAT_SCORING）：小失誤補得快。
//
// 這裡是規則本身（純函式）：待補怎麼記、怎麼用。從 handler
// 進、看分數與寫入的在 `heat_refill_handler_test.ts`；資料庫那一支在
// `heat_refill_migration_postgres_test.ts`。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { applyGameLearningDelta, evaluateGameFsm } from "./game_fsm.ts";
import { difficultyTuningFor } from "./practice_persona.ts";
import {
  applyChallengeRewardGate,
  applyLearningClassification,
  applyScorePremiseGates,
  HEAT_REFILL_MAX,
  heatRefillFromStored,
  type LearningJudgement,
  nextHeatRefill,
  type TurnClassification,
  withHeatPace,
} from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";

type Mode = "beginner" | "game";

const BASE: TurnClassification = {
  connection: "caught",
  impact: "minor",
  testHandling: "none",
  boundary: "safe",
  hintAlignment: "none",
  partnerMood: "neutral",
  moodConfidence: 0.9,
  innerThought: "",
};
const verdict = (o: Partial<TurnClassification> = {}): TurnClassification => ({
  ...BASE,
  ...o,
});
/** 太急：Game 一般難度扣 4 分（規格的例子）。 */
const PUSHY = {
  connection: "neutral",
  boundary: "pushy",
  impact: "medium",
} as const;
const u = (text: string): PracticeTurn => ({ role: "user", text });

/** 一句話照 handler 的順序算到打折那一步；`refill`＝這一輪之前還沒補回來的分數。 */
const scored = (o: {
  mode: Mode;
  heat: number;
  familiarity?: number;
  judged?: Partial<TurnClassification>;
  refill?: number;
}): LearningJudgement => {
  const familiarity = o.familiarity ?? 55;
  const classification = verdict(o.judged);
  const base = applyLearningClassification(
    { heatScore: o.heat, familiarityScore: familiarity },
    classification,
    difficultyTuningFor("normal"),
    { heatScoring: true },
  );
  if (o.mode === "beginner") {
    return withHeatPace(
      applyChallengeRewardGate({
        judgement: base,
        currentHeat: o.heat,
        currentFamiliarity: familiarity,
        classification,
      }),
      o.heat,
      undefined,
      o.refill,
    );
  }
  return withHeatPace(
    applyGameLearningDelta({
      judgement: base,
      currentTemperature: o.heat,
      currentFamiliarity: familiarity,
      snapshot: evaluateGameFsm({
        turns: [u("昨天那間麵店老闆多給我一顆蛋")],
        temperatureScore: o.heat,
        familiarityScore: familiarity,
        partnerMood: classification.partnerMood,
        classification,
        heatScoring: true,
        ignoreHisInvite: true,
      }),
      heatScoring: true,
    }),
    o.heat,
    { currentFamiliarity: familiarity },
    o.refill,
  );
};

/** 連著說幾句：每一句用上一句留下來的待補，回每一句之後的 [溫度, 這句加減, 待補]。 */
const play = (
  mode: Mode,
  start: number,
  lines: Partial<TurnClassification>[],
  refill = 0,
) => {
  let heat = start;
  return lines.map((judged) => {
    const judgement = scored({ mode, heat, judged, refill });
    refill = nextHeatRefill(refill, judgement);
    heat = judgement.score;
    return [heat, judgement.delta, refill];
  });
};

Deno.test("規格的例子：Game 一般難度 70 度太急 −4 到 66，接好一句 +4 回到 70，再接好一句 +1", () => {
  assertEquals(play("game", 70, [PUSHY, {}, {}]), [
    [66, -4, 4],
    [70, 4, 0],
    [71, 1, 0],
  ]);
  // 沒有待補時，同一句在 66 度只加 1：多出來的 3 分就是補回來的。
  assertEquals(scored({ mode: "game", heat: 66 }).delta, 1);
});

Deno.test("沒有待補（省略或 0）時，每一種判定、每一度的結果跟沒有這個參數時完全一樣", () => {
  const judgedList: Partial<TurnClassification>[] = [
    {},
    { impact: "medium" },
    { impact: "strong" },
    { testHandling: "passed" },
    { connection: "neutral" },
    { connection: "missed" },
    { connection: "defensive" },
    PUSHY,
    { boundary: "overstep" },
  ];
  let compared = 0;
  for (const mode of ["beginner", "game"] as const) {
    for (let heat = 0; heat <= 100; heat++) {
      for (const judged of judgedList) {
        const plain = scored({ mode, heat, judged });
        assertEquals(scored({ mode, heat, judged, refill: 0 }), plain);
        // 扣分和 0 分：有再多待補也一樣。
        if (plain.delta <= 0) {
          assertEquals(scored({ mode, heat, judged, refill: 8 }), plain);
        }
        compared++;
      }
    }
  }
  assertEquals(compared, 2 * 101 * judgedList.length);
});

Deno.test("加分時取「打折後」與「原本的分數、待補取小的」兩個裡面大的：不會超過原本的分數，也不會少於打折後", () => {
  let lifted = 0;
  for (const mode of ["beginner", "game"] as const) {
    for (let heat = 0; heat <= 100; heat++) {
      for (const impact of ["minor", "medium", "strong"] as const) {
        const judged = { impact };
        const discounted = scored({ mode, heat, judged }).delta;
        // 原本的分數＝40 度以下不打折時同一句會加的；這裡直接從打折前的那一份讀。
        for (let refill = 1; refill <= HEAT_REFILL_MAX; refill++) {
          const got = scored({ mode, heat, judged, refill });
          const full = scored({ mode, heat, judged, refill: 99 }).delta;
          assertEquals(
            got.delta,
            Math.max(discounted, Math.min(full, refill)),
            `${mode} ${heat} ${impact} ${refill}`,
          );
          assert(got.delta >= discounted && got.delta <= full);
          assertEquals(got.score, Math.min(100, heat + got.delta));
          // 熟悉度不看待補。
          assertEquals(
            got.familiarityDelta,
            scored({ mode, heat, judged }).familiarityDelta,
          );
          if (got.delta > discounted) lifted++;
        }
      }
    }
  }
  // 真的有補到（不然上面只是在比同一個數字）。
  assert(lifted > 1000, String(lifted));
});

Deno.test("扣幾分記幾分、加幾分減幾分、0 分不動；最多記 8 分", () => {
  const j = (delta: number, o: Partial<TurnClassification> = {}) => ({
    delta,
    classification: verdict(o),
  });
  const slip = { connection: "missed" } as const;
  assertEquals(nextHeatRefill(0, j(-4, slip)), 4);
  assertEquals(nextHeatRefill(4, j(-2, slip)), 6);
  assertEquals(nextHeatRefill(6, j(-5, slip)), 8);
  assertEquals(nextHeatRefill(8, j(-12, slip)), 8);
  assertEquals(nextHeatRefill(0, j(-30, slip)), HEAT_REFILL_MAX);
  assertEquals(nextHeatRefill(4, j(4)), 0);
  assertEquals(nextHeatRefill(4, j(1)), 3);
  assertEquals(nextHeatRefill(4, j(11)), 0);
  assertEquals(nextHeatRefill(0, j(11)), 0);
  assertEquals(nextHeatRefill(4, j(0)), 4);
  assertEquals(nextHeatRefill(4, j(0, slip)), 4);
  // 讀進來的數字不合法就當 0。
  for (const bad of [-1, 9, 2.5, Number.NaN]) {
    assertEquals(nextHeatRefill(bad, j(-3, slip)), 3);
  }
});

Deno.test("一路小失誤最多記 8：之後連著接好，只有前 8 分不打折", () => {
  const down = play("game", 70, [PUSHY, PUSHY, PUSHY]);
  assertEquals(down.map((x) => x[2]), [4, 8, 8]);
  assertEquals(down.at(-1)![0], 58);
  const up = play("game", 58, [{}, {}, {}, {}], 8);
  // 前兩句各補 4 分（原本的分數），補完 8 分之後回到照折數加。
  assertEquals(up.map((x) => x[2]), [4, 0, 0, 0]);
  assertEquals(up.map((x) => x[1]), [4, 4, 1, 1]);
});

Deno.test("越界、貶低她、沒接穩她的試探、她真的不高興：一分都不記，之前沒補完的也清掉", () => {
  const big: Partial<TurnClassification>[] = [
    { boundary: "overstep" },
    { connection: "overstepped" },
    { testHandling: "failed" },
    { partnerMood: "annoyed", moodConfidence: 0.6 },
    { partnerMood: "annoyed", moodConfidence: 0.9 },
  ];
  for (const judged of big) {
    for (const delta of [-18, -8, -4, 0, 3]) {
      assertEquals(
        nextHeatRefill(5, { delta, classification: verdict(judged) }),
        0,
        JSON.stringify(judged),
      );
    }
  }
  // 她只是有點不高興（把握不到 0.6）、有點防備：照小失誤記。
  for (
    const judged of [
      { partnerMood: "annoyed", moodConfidence: 0.59 },
      { partnerMood: "guarded", moodConfidence: 0.9 },
      { connection: "defensive" },
      PUSHY,
    ] as Partial<TurnClassification>[]
  ) {
    assertEquals(
      nextHeatRefill(2, { delta: -3, classification: verdict(judged) }),
      5,
      JSON.stringify(judged),
    );
  }
  // 從算分那一頭進：70 度越界之後接好一句，照 70 度以下的折數加，沒有補。
  const after = play("game", 70, [{ boundary: "overstep" }, {}]);
  assertEquals(after[0][2], 0);
  assertEquals(after[1][1], scored({ mode: "game", heat: after[0][0] }).delta);
});

Deno.test("不計分的那一句（setAside）不動待補：判定順手寫她不高興也不清掉，接住了也不用它、不減它", () => {
  const aside = (o: Partial<TurnClassification> = {}) =>
    verdict({ ...o, setAside: true });
  for (
    const classification of [
      aside({ connection: "neutral" }),
      aside({ connection: "missed", partnerMood: "annoyed" }),
      aside({ connection: "overstepped", boundary: "overstep" }),
      aside({ testHandling: "failed" }),
      aside(),
    ]
  ) {
    for (const delta of [-4, 0, 4]) {
      assertEquals(nextHeatRefill(4, { delta, classification }), 4);
    }
  }
  // 有急事又接住她的那一句照常加（打折後的分數），不拿待補來補：不然待補不減，可以一補再補。
  for (const mode of ["beginner", "game"] as const) {
    const judged = { setAside: true as const };
    const plain = scored({ mode, heat: 66, judged });
    assert(plain.delta > 0);
    assertEquals(scored({ mode, heat: 66, judged, refill: 8 }), plain);
  }
});

Deno.test("前提閘門把加分擋成 0 的那一輪：待補不動；擋掉一部分就只減真的加到的", () => {
  // 她還在防備（Eric 的那一道）：打折、補完之後才擋。
  const judged = { partnerMood: "guarded" as const };
  const paced = scored({ mode: "game", heat: 66, judged, refill: 4 });
  assertEquals(paced.delta, 4);
  const gated = applyScorePremiseGates({
    judgement: paced,
    currentHeat: 66,
    currentFamiliarity: 55,
    classification: verdict(judged),
  }).judgement;
  assertEquals(gated.delta, 0);
  assertEquals(nextHeatRefill(4, gated), 4);
});

Deno.test("新手也一樣：60 度以上沒接住扣分，接好一句先補回來", () => {
  const [slip, back, next] = play("beginner", 70, [
    { connection: "defensive", impact: "medium" },
    { impact: "strong" },
    { impact: "strong" },
  ]);
  assert(slip[1] < 0);
  assertEquals(slip[2], -slip[1]);
  // 補回來的那一句至少加到扣掉的分數（原本的加分夠的話），下一句回到照折數。
  const discounted = scored({
    mode: "beginner",
    heat: slip[0],
    judged: { impact: "strong" },
  }).delta;
  assert(back[1] > discounted, `${back[1]} ${discounted}`);
  assertEquals(back[2], Math.max(0, slip[2] - back[1]));
  assertEquals(
    next[1],
    scored({ mode: "beginner", heat: back[0], judged: { impact: "strong" } })
      .delta,
  );
});

Deno.test("帳本讀回來的待補只認 0 到 8 的整數", () => {
  for (const ok of [0, 1, 8]) assertEquals(heatRefillFromStored(ok), ok);
  for (const bad of [-1, 9, 1.5, "4", null, undefined, true, Number.NaN, {}]) {
    assertEquals(heatRefillFromStored(bad), null);
  }
});
