// 升溫改版 PR 6（PRACTICE_HEAT_SCORING）：越熱越難升；約得到的時間跟今天差不多。
//
// 這裡是規則本身（純函式）；從 handler 進、看分數、原因、存檔與紀錄的在
// `heat_pace_handler_test.ts`。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  applyGameLearningDelta,
  evaluateGameFsm,
  spicyLevelFor,
} from "./game_fsm.ts";
import { inviteMaturityFromLearningScores } from "./invite_maturity.ts";
import { difficultyTuningFor } from "./practice_persona.ts";
import {
  applyChallengeRewardGate,
  applyLearningClassification,
  applyScorePremiseGates,
  heldBackBy,
  type LearningJudgement,
  reasonForChange,
  relationshipStageFor,
  type TurnClassification,
  withHeatPace,
  withNonPositiveLearningDeltas,
} from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";

type Mode = "beginner" | "game";
type Difficulty = "easy" | "normal" | "challenge";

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
const MODES: Mode[] = ["beginner", "game"];
const DIFFICULTIES: Difficulty[] = ["easy", "normal", "challenge"];
const IMPACTS = ["minor", "medium", "strong"] as const;
const CAUGHT_REASON = "有接住她的情緒和前文，互動自然升溫。";
const WARY_REASON = "她這句回得有點防備，這一輪先不加溫。";
const CEILING_REASON = "整段聊下來她還沒那麼投入，溫度先停在這裡。";
const u = (text: string): PracticeTurn => ({ role: "user", text });
const PLAIN = "昨天那間麵店老闆多給我一顆蛋";

/**
 * 一句話照 handler 的順序算到「打折」那一步（第 4 到第 7 步）：基本分、新手的加分門檻或 Game 的
 * 鎖和放大、最後 `withHeatPace`。`scoring` 關著＝今天的算法。
 */
const scored = (o: {
  mode: Mode;
  difficulty?: Difficulty;
  heat: number;
  familiarity?: number;
  judged?: Partial<TurnClassification>;
  scoring?: boolean;
  say?: string;
}): LearningJudgement => {
  const on = o.scoring !== false;
  const familiarity = o.familiarity ?? 40;
  const classification = verdict(o.judged);
  const base = applyLearningClassification(
    { heatScore: o.heat, familiarityScore: familiarity },
    classification,
    difficultyTuningFor(o.difficulty ?? "normal"),
    on ? { heatScoring: true } : {},
  );
  if (o.mode === "beginner") {
    const gated = applyChallengeRewardGate({
      judgement: base,
      currentHeat: o.heat,
      currentFamiliarity: familiarity,
      classification,
    });
    return on ? withHeatPace(gated, o.heat) : gated;
  }
  const game = applyGameLearningDelta({
    judgement: base,
    currentTemperature: o.heat,
    currentFamiliarity: familiarity,
    snapshot: evaluateGameFsm({
      turns: [u(o.say ?? PLAIN)],
      temperatureScore: o.heat,
      familiarityScore: familiarity,
      partnerMood: classification.partnerMood,
      classification,
      ...(on ? { heatScoring: true, ignoreHisInvite: true } : {}),
    }),
    ...(on ? { heatScoring: true } : {}),
  });
  return on
    ? withHeatPace(game, o.heat, { currentFamiliarity: familiarity })
    : game;
};

// ── 溫度的折數 ──
Deno.test("40、41、60、61、80、81 度兩側：同一句影響小的好話，40 度以下照今天，之後一段比一段少", () => {
  const row = (mode: Mode, difficulty: Difficulty) =>
    [40, 41, 60, 61, 80, 81].map((heat) =>
      scored({ mode, difficulty, heat }).delta
    );
  assertEquals(row("game", "normal"), [4, 3, 2, 1, 1, 1]);
  assertEquals(row("game", "easy"), [5, 4, 3, 2, 2, 1]);
  assertEquals(row("game", "challenge"), [2, 1, 1, 1, 1, 1]);
  assertEquals(row("beginner", "normal"), [2, 2, 2, 1, 1, 1]);
  assertEquals(row("beginner", "easy"), [3, 2, 2, 2, 2, 1]);
  assertEquals(row("beginner", "challenge"), [1, 1, 1, 1, 1, 1]);
  // 40 度以下，每一度都跟今天一樣。
  for (const mode of MODES) {
    for (const difficulty of DIFFICULTIES) {
      for (const impact of IMPACTS) {
        for (let heat = 0; heat <= 40; heat++) {
          const at = { mode, difficulty, heat, judged: { impact } };
          assertEquals(
            scored(at).delta,
            scored({ ...at, scoring: false }).delta,
            `${mode} ${difficulty} ${impact} ${heat}`,
          );
        }
      }
    }
  }
});

Deno.test("對答案：一般難度接住她一句，四段溫度各加幾分（規格 PR 6 的表）；剛跨過 40、60 度的前幾度多一點", () => {
  // 每段取中間的溫度：40 度以下｜41 到 60｜61 到 80｜81 以上
  const row = (mode: Mode, impact: typeof IMPACTS[number]) =>
    [30, 50, 70, 90].map((heat) =>
      scored({ mode, heat, judged: { impact } }).delta
    );
  assertEquals(row("game", "minor"), [4, 2, 1, 1]);
  assertEquals(row("game", "medium"), [7, 4, 2, 2]);
  assertEquals(row("game", "strong"), [11, 7, 4, 3]);
  assertEquals(row("beginner", "minor"), [2, 2, 1, 1]);
  assertEquals(row("beginner", "medium"), [4, 3, 2, 2]);
  assertEquals(row("beginner", "strong"), [6, 5, 4, 2]);
  // 規格的例子：41 度聽到 +11 的一句，打 6 折只到 48；從 40 度算會到 51，所以給 +10。
  const strong = (heat: number) =>
    scored({ mode: "game", heat, judged: { impact: "strong" } }).delta;
  assertEquals([40, 41, 42, 43, 44, 45].map(strong), [11, 10, 9, 8, 7, 7]);
  assertEquals([60, 61, 62, 63, 64].map(strong), [7, 6, 5, 4, 4]);
});

Deno.test("只動加分：0 分和扣分原物件不變，新手的熟悉度不變；打折後最少還有 1 分", () => {
  for (const heat of [10, 45, 70, 95]) {
    for (const impact of IMPACTS) {
      for (
        const connection of [
          "caught",
          "neutral",
          "missed",
          "defensive",
          "overstepped",
        ] as const
      ) {
        const j = applyLearningClassification(
          { heatScore: heat, familiarityScore: 40 },
          verdict({ connection, impact }),
        );
        const paced = withHeatPace(j, heat);
        assertEquals(paced.familiarityDelta, j.familiarityDelta);
        if (j.delta <= 0) {
          assertEquals(paced, j);
          // Game 也一樣：扣的時候溫度、熟悉度都不打折。
          assertEquals(withHeatPace(j, heat, { currentFamiliarity: 40 }), j);
        } else {
          assert(paced.delta >= 1 && paced.delta <= j.delta);
          assertEquals(paced.score, Math.min(100, heat + paced.delta));
        }
      }
    }
  }
  // 本來只加 1 的，最熱的那一段也還是 1；溫度段跟著新的分數走。
  const one = { ...scored({ mode: "beginner", heat: 99, scoring: false }) };
  for (const game of [undefined, { currentFamiliarity: 90 }]) {
    const paced = withHeatPace({ ...one, delta: 1 }, 99, game);
    assertEquals([paced.delta, paced.score, paced.band], [1, 100, "hot"]);
  }
});

// ── Game 的熟悉度 ──
Deno.test("Game 的熟悉度看熟到哪裡：還沒混熟、約得到以後打 5 折，混熟了但還約不到打 2 折；冷熱都一樣，接穩的那一句多 1，新手不變", () => {
  // [溫度, 熟悉度]：還沒混熟（冷、熱都一樣）｜混熟了但還約不到｜約得到以後
  const early = [[30, 0], [50, 39], [90, 10]],
    waiting = [[30, 46], [50, 46], [70, 56]],
    after = [[70, 57], [81, 40]];
  const at = (
    rows: number[][],
    difficulty: Difficulty,
    judged: Partial<TurnClassification> = {},
    mode: Mode = "game",
    scoring = true,
  ) =>
    rows.map(([heat, familiarity]) =>
      scored({ mode, difficulty, heat, familiarity, judged, scoring })
        .familiarityDelta
    );
  const same = (rows: number[][], n: number) => rows.map(() => n);
  const pass = { testHandling: "passed" } as const;
  // 今天：不管熟到哪裡都是 +5，接穩 +6。
  const all = [...early, ...waiting, ...after];
  assertEquals(at(all, "normal", {}, "game", false), same(all, 5));
  assertEquals(at(all, "normal", pass, "game", false), same(all, 6));
  assertEquals(at(early, "normal"), same(early, 3));
  assertEquals(at(waiting, "normal"), same(waiting, 1));
  assertEquals(at(after, "normal"), same(after, 3));
  assertEquals(at(early, "normal", pass), same(early, 4));
  assertEquals(at(waiting, "normal", pass), same(waiting, 2));
  assertEquals(at(after, "normal", pass), same(after, 4));
  // 分界用的是現成的兩支，不另外寫死：混熟＝不再是「建立熟悉中」，約得到＝邀約成熟度到了。
  for (const [heat, familiarity] of waiting) {
    assert(
      relationshipStageFor(familiarity, heat).stage !== "building_familiarity",
    );
    assertEquals(canDate(heat, familiarity), false);
  }
  for (const [heat, familiarity] of early) {
    assertEquals(
      relationshipStageFor(familiarity, heat).stage,
      "building_familiarity",
    );
  }
  for (const [heat, familiarity] of after) {
    assertEquals(canDate(heat, familiarity), true);
  }
  for (const difficulty of DIFFICULTIES) {
    for (const impact of IMPACTS) {
      const e = at(early, difficulty, { impact }),
        w = at(waiting, difficulty, { impact });
      assert(Math.min(...w) >= 1 && Math.max(...w) <= Math.min(...e));
      // 接穩多的那 1 分不會超過原本的分數。
      at(all, difficulty, { impact, ...pass }).forEach((paced, i) =>
        assert(
          paced <= at(all, difficulty, { impact, ...pass }, "game", false)[i],
        )
      );
      // 扣的時候不打折：每一段都扣一樣多，而且跟今天一樣。
      const slip = { impact, connection: "defensive" } as const;
      const down = at(all.slice(1), difficulty, slip);
      assertEquals(new Set(down).size, 1);
      assertEquals(down, at(all.slice(1), difficulty, slip, "game", false));
      // 新手的熟悉度不打折。
      assertEquals(
        at(all, difficulty, { impact }, "beginner"),
        at(all, difficulty, { impact }, "beginner", false),
      );
    }
  }
});

// ── 起點高的人，聽完同一句不會落在起點低的人後面 ──
Deno.test("起點差 1 分的兩個人說一樣好的一句：前面的不會落到後面（溫度 0～100、熟悉度 0～100）", () => {
  const judged = (
    delta: number,
    familiarityDelta: number,
    testHandling: TurnClassification["testHandling"] = "none",
  ) =>
    ({
      delta,
      familiarityDelta,
      score: 0,
      familiarityScore: 0,
      classification: verdict({ testHandling }),
    }) as LearningJudgement;
  const top = (n: number) => Math.min(100, n);
  for (let value = 1; value <= 18; value++) {
    for (const game of [undefined, { currentFamiliarity: 20 }]) {
      const at = (heat: number) =>
        top(heat + withHeatPace(judged(value, 0), heat, game).delta);
      for (let heat = 1; heat <= 100; heat++) {
        assert(at(heat) >= at(heat - 1), `溫度 ${value} ${heat}`);
      }
    }
    for (const heat of [30, 49, 50, 64, 65, 70, 90]) {
      for (const handling of ["none", "passed"] as const) {
        const at = (familiarity: number) =>
          top(
            familiarity + withHeatPace(judged(1, value, handling), heat, {
              currentFamiliarity: familiarity,
            }).familiarityDelta,
          );
        for (let familiarity = 1; familiarity <= 100; familiarity++) {
          assert(
            at(familiarity) >= at(familiarity - 1),
            `熟悉度 ${heat} ${handling} ${value} ${familiarity}`,
          );
        }
      }
    }
  }
});

type Standing = readonly [heat: number, familiarity: number];
/** 說完一句之後站在哪：溫度、熟悉度。 */
const nextStanding = (
  mode: Mode,
  difficulty: Difficulty,
  [heat, familiarity]: Standing,
  judged: Partial<TurnClassification>,
): Standing => {
  const j = scored({ mode, difficulty, heat, familiarity, judged });
  return [j.score, j.familiarityScore];
};

Deno.test("16,038 種「第一句說錯」和「第一句接好」比（1～99 度、兩種模式、三種難度）：第二句說得一樣好，溫度和熟悉度沒有一種反過來", () => {
  let pairs = 0;
  for (const mode of MODES) {
    for (const difficulty of DIFFICULTIES) {
      for (const familiarity of [20, 39]) {
        for (let heat = 1; heat < 100; heat++) {
          const first = (connection: "missed" | "caught") =>
            IMPACTS.map((impact) =>
              nextStanding(mode, difficulty, [heat, familiarity], {
                connection,
                impact,
              })
            );
          const slipped = first("missed"), good = first("caught");
          for (const impact of IMPACTS) {
            const then = (s: Standing) =>
              nextStanding(mode, difficulty, s, { impact });
            const best = slipped.map(then), worst = good.map(then);
            for (const bad of best) {
              for (const fine of worst) {
                pairs++;
                assert(
                  bad[0] <= fine[0] && bad[1] <= fine[1],
                  `${mode} ${difficulty} ${heat} ${bad} ${fine}`,
                );
              }
            }
          }
        }
      }
    }
  }
  // 每種模式 16,038 種。
  assertEquals(pairs, 16038 * 2);
});

// ── 約得到的時間跟今天差不多 ──
/** 照固定的節奏一路聊下去（1 接住、0 普通、-1 沒接住），回傳第一次達到某個條件是第幾句。 */
const firstSentence = (
  pattern: number[],
  difficulty: Difficulty,
  reached: (heat: number, familiarity: number) => boolean,
): number => {
  let s: Standing = [difficultyTuningFor(difficulty).startTemperature, 0];
  for (let i = 0; i < 80; i++) {
    s = nextStanding("game", difficulty, s, {
      connection: (["missed", "neutral", "caught"] as const)[
        pattern[i % pattern.length] + 1
      ],
    });
    if (reached(s[0], s[1])) return i + 1;
  }
  return 999;
};
function canDate(heat: number, familiarity: number): boolean {
  const stage = inviteMaturityFromLearningScores({
    temperatureScore: heat,
    familiarityScore: familiarity,
    partnerMood: "neutral",
  })?.stage;
  return stage !== "not_ready" && stage !== "soft_invite_ready";
}
/** 一般玩家：10 句接住 6 句、1 句沒接住。高手：20 句接住 17 句。每場 20 句連著算。 */
const AVERAGE = [1, 1, 0, 1, -1, 1, 1, 0, 1, 0],
  EXPERT = [1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];

Deno.test("固定劇本，Game 一般難度：一般玩家要到第三場才約得到具體時間，高手在第二場；輕鬆比較早、挑戰比較晚；一直只是普通就約不到", () => {
  const average = firstSentence(AVERAGE, "normal", canDate),
    expert = firstSentence(EXPERT, "normal", canDate);
  assertEquals([average, expert], [44, 28]);
  assert(average > 40 && average <= 60, `一般玩家第 ${average} 句`);
  assert(expert > 20 && expert <= 40, `高手第 ${expert} 句`);
  assert(firstSentence(EXPERT, "easy", canDate) < expert);
  assert(firstSentence(EXPERT, "challenge", canDate) > expert);
  // 一直沒接住就不會只靠聊得久約到。
  assertEquals(firstSentence([0], "easy", canDate), 999);
});

Deno.test("熟悉度放慢之後，可以輕推曖昧的時間不比今天晚；更放得開的兩級最多晚 5 句", () => {
  const level = (n: number) => (heat: number, familiarity: number) =>
    Number(
      spicyLevelFor({
        temperatureScore: heat,
        familiarityScore: familiarity,
        partnerMood: "neutral",
        failures: [],
        realityFlags: [],
      }).slice(1),
    ) >= n;
  const canFlirt = (heat: number, familiarity: number) =>
    relationshipStageFor(familiarity, heat).stage === "flirt_allowed";
  // 今天第一次達到的句數，照規格參考實作的估算（中位數，含今天「只問不聊」整場鎖住的情形）：
  // 可以輕推曖昧｜L2｜L3
  for (
    const [who, difficulty, before] of [
      [AVERAGE, "easy", [24, 26, 43]],
      [AVERAGE, "normal", [29, 41, 999]],
      [EXPERT, "easy", [21, 22, 26]],
      [EXPERT, "normal", [23, 24, 41]],
    ] as [number[], Difficulty, number[]][]
  ) {
    [canFlirt, level(2), level(3)].forEach((reached, i) => {
      const n = firstSentence(who, difficulty, reached);
      assert(
        n <= before[i] + (i === 0 ? 0 : 5),
        `${difficulty} 第 ${i} 級：第 ${n} 句`,
      );
    });
  }
});

// ── 他開口約，不算進熟悉度的倍率 ──
const INVITES = [
  "這禮拜六下午去喝咖啡？",
  "這禮拜六下午一起去喝咖啡？",
  "要不要一起去喝咖啡",
  "改天一起去吃那間拉麵吧",
  "週末我們去看展好不好",
];
Deno.test("同一個約人的意思換五種寫法：計分那一份的 hidden.inv 跟沒在約的一句一樣，從加成前就不加（不是先截到 100 再扣回來）；省略參數照今天", () => {
  for (
    const [heat, familiarity] of [[40, 20], [60, 58], [85, 70], [100, 100]]
  ) {
    const fsm = (say: string, ignoreHisInvite?: boolean) =>
      evaluateGameFsm({
        turns: [u(say)],
        temperatureScore: heat,
        familiarityScore: familiarity,
        partnerMood: "neutral",
        classification: verdict({ impact: "strong" }),
        ...(ignoreHisInvite === undefined ? {} : { ignoreHisInvite }),
      });
    const plain = fsm(PLAIN, true);
    // 沒在約的一句：帶不帶這個參數都一樣。
    assertEquals(plain, fsm(PLAIN));
    assertEquals(fsm(PLAIN, false), fsm(PLAIN));
    const base = Math.round(familiarity * 0.45 + heat * 0.25);
    assertEquals(plain.hidden.inv, base);
    // 今天：程式認得的約法多 40（到 100 為止），認不得的（第一句少了「一起」）不加——同一個
    // 意思，寫法不同分數就不同。
    assertEquals(
      INVITES.map((say) => fsm(say).hidden.inv),
      [base, ...Array(4).fill(Math.min(100, base + 40))],
    );
    for (const say of INVITES) {
      assertEquals(fsm(say, true).hidden.inv, base, say);
      const paced = (text: string) => {
        const j = scored({
          mode: "game",
          heat,
          familiarity,
          judged: { impact: "strong" },
          say: text,
        });
        return [j.delta, j.familiarityDelta];
      };
      assertEquals(paced(say), paced(PLAIN), `${heat} ${say}`);
    }
  }
  // 今天的算法下，同一句多了約的意思，熟悉度會多拿：這一張拿掉的就是這個差。
  const today = (say: string) =>
    scored({
      mode: "game",
      heat: 40,
      familiarity: 20,
      judged: { impact: "strong" },
      say,
      scoring: false,
    }).familiarityDelta;
  assertEquals(today(INVITES[0]), today(PLAIN));
  for (const say of INVITES.slice(1)) assert(today(say) > today(PLAIN), say);
});

// ── 原因最後才定 ──
Deno.test("原因照實際的加減寫：有加（就算被夾掉一部分）寫原本的；沒加才寫被什麼擋下；扣分、沒接住照判定", () => {
  /** 照 handler 最後兩步：打折之後過 Eric 的那兩道，再定原因。 */
  const told = (
    heat: number,
    judged: Partial<TurnClassification>,
    o: { gate?: boolean; cap?: "none" | "read_only" } = {},
  ) => {
    const classification = verdict({ impact: "medium", ...judged });
    const paced = scored({
      mode: "game",
      heat,
      familiarity: 80,
      judged: classification,
    });
    // 她只回已讀的那一輪，加分在前面就被壓成 0（原因不換）。
    const earned = o.cap === "read_only"
      ? withNonPositiveLearningDeltas(paced, heat, 80)
      : paced;
    const judgement = o.gate === false ? earned : applyScorePremiseGates({
      judgement: earned,
      currentHeat: heat,
      currentFamiliarity: 80,
      classification,
    }).judgement;
    return [
      // 實際加上去的（100 度時分數不會再動）。
      judgement.score - heat,
      reasonForChange({
        judgement,
        earned: earned.reason,
        currentHeat: heat,
        classification,
        deltaCapApplied: o.cap ?? "none",
      }),
    ];
  };
  const fine = { partnerMood: "amused", overallWarmth: "warm" } as const;
  // 58 → 60：整段偏冷的上限 60，只加到 60，還是有加，寫有接到。
  assertEquals(told(58, { ...fine, overallWarmth: "cool" }), [
    2,
    CAUGHT_REASON,
  ]);
  // 已經在上限：完全沒加，才寫整段還沒那麼投入。
  assertEquals(told(60, { ...fine, overallWarmth: "cool" }), [
    0,
    CEILING_REASON,
  ]);
  assertEquals(told(72, { ...fine, overallWarmth: "cool" }), [
    0,
    CEILING_REASON,
  ]);
  // 99 度接住：實際 +1，寫有接到。100 度再接住：0，照樣寫有接到（App 會顯示已經滿了）。
  assertEquals(told(99, fine), [1, CAUGHT_REASON]);
  assertEquals(told(100, fine), [0, CAUGHT_REASON]);
  // 她起了防備（Eric 的那一道擋下）：不管幾度都寫防備，100 度也一樣。
  for (const heat of [24, 45, 90, 100]) {
    assertEquals(told(heat, { partnerMood: "guarded" }), [0, WARY_REASON]);
  }
  // Eric 的開關關著時沒有那一道：她防備也照加，原因照原本的。
  assertEquals(told(45, { partnerMood: "guarded" }, { gate: false }), [
    4,
    CAUGHT_REASON,
  ]);
  // 把握不到 0.6 的防備不算。
  assertEquals(
    told(100, { partnerMood: "guarded", moodConfidence: 0.5 }),
    [0, CAUGHT_REASON],
  );
  // 100 度、整段只是普通：寫整段還沒那麼投入。
  assertEquals(told(100, { ...fine, overallWarmth: "neutral" }), [
    0,
    CEILING_REASON,
  ]);
  // 100 度，但她這輪只回已讀（加分被壓住）：這輪持平。
  assertEquals(told(100, fine, { cap: "read_only" }), [
    0,
    "這句溫度先持平。",
  ]);
  // 扣分、沒接住：照判定的原因，她有沒有防備都一樣。
  for (const partnerMood of ["neutral", "guarded"] as const) {
    assertEquals(told(50, { connection: "missed", partnerMood }), [
      -3,
      "這句沒有接住她前面的情緒或梗。",
    ]);
    assertEquals(
      told(50, { connection: "neutral", boundary: "pushy", partnerMood })[1],
      "這句有壓迫感，先放慢，讓她覺得你穩。",
    );
    assertEquals(
      told(50, { connection: "neutral", partnerMood })[1],
      "低壓接住對話，讓互動穩定前進。",
    );
  }
});

Deno.test("是哪一道擋的：她起了防備排在整段上限前面；上限是 100 的不算擋；沒回報整段溫度當作沒有上限", () => {
  const by = (judged: Partial<TurnClassification>, heat: number) =>
    heldBackBy(verdict(judged), heat);
  assertEquals(
    by({ partnerMood: "guarded", overallWarmth: "cold" }, 90),
    "partner_reaction",
  );
  assertEquals(by({ partnerMood: "annoyed" }, 10), "partner_reaction");
  assertEquals(by({ overallWarmth: "cold" }, 39), "none");
  assertEquals(by({ overallWarmth: "cold" }, 40), "overall_warmth");
  assertEquals(by({ overallWarmth: "cool" }, 60), "overall_warmth");
  assertEquals(by({ overallWarmth: "neutral" }, 100), "overall_warmth");
  for (const overallWarmth of ["warm", "hot", undefined] as const) {
    assertEquals(by({ overallWarmth }, 100), "none");
  }
});
