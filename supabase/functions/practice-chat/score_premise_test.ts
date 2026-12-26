// issue #283：溫度評分的三道閘（PRACTICE_SCORE_PREMISE_GATE）。
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { resolvePracticeProfile } from "./practice_persona.ts";
import {
  applyLearningClassification,
  applyScorePremiseGates,
  applyTestPremise,
  buildTurnClassifierMessages,
  parseTurnClassification,
  SCORE_PREMISE_CLASSIFIER_RULES,
  type TurnClassification,
} from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";

const BASE: TurnClassification = {
  connection: "neutral",
  impact: "minor",
  testHandling: "passed",
  boundary: "safe",
  hintAlignment: "none",
  partnerMood: "neutral",
  moodConfidence: 0.7,
  innerThought: "",
};

const TURNS: PracticeTurn[] = [
  { role: "user", text: "嗨 在幹嘛" },
  { role: "ai", text: "剛下班 在等捷運" },
  { role: "user", text: "蠻智能 你是ai吧" },
];

function judge(classification: TurnClassification, heat = 20) {
  return applyLearningClassification(
    { heatScore: heat, familiarityScore: 0 },
    classification,
  );
}

Deno.test("第一刀：她沒出題時 passed 當成 none，她有出題或沒回答時照舊", () => {
  assertEquals(
    applyTestPremise({ ...BASE, herTestBeforeUser: false }).testHandling,
    "none",
  );
  const withTest = { ...BASE, herTestBeforeUser: true };
  assertEquals(applyTestPremise(withTest), withTest);
  // 旗標關或分類器漏答：欄位不存在，不動。
  assertEquals(applyTestPremise(BASE), BASE);
});

Deno.test("第一刀只收緊加分：failed 的扣分不因為沒出題而取消", () => {
  const failed: TurnClassification = {
    ...BASE,
    testHandling: "failed",
    herTestBeforeUser: false,
  };
  assertEquals(applyTestPremise(failed), failed);
});

Deno.test("Eric 12/25 那一句：neutral＋passed 原本加分，套前提後不靠 passed 加分", () => {
  const before = judge({ ...BASE, herTestBeforeUser: false });
  const after = judge(applyTestPremise({ ...BASE, herTestBeforeUser: false }));
  assertEquals(before.delta > after.delta, true);
  // neutral／minor 自己只值 1×0.6，四捨五入後不到 1 分。
  assertEquals(after.delta <= 1, true);
});

Deno.test("第二刀：她回覆後 guarded／annoyed 且信心夠，這一輪不給正分", () => {
  for (const mood of ["guarded", "annoyed"] as const) {
    const classification: TurnClassification = {
      ...BASE,
      connection: "caught",
      testHandling: "none",
      partnerMood: mood,
      moodConfidence: 0.8,
    };
    const judgement = judge(classification);
    assertEquals(judgement.delta > 0, true);
    const gated = applyScorePremiseGates({
      judgement,
      currentHeat: 20,
      currentFamiliarity: 0,
      classification,
    });
    assertEquals(gated.applied, "partner_reaction");
    assertEquals(gated.judgement.delta, 0);
    assertEquals(gated.judgement.familiarityDelta, 0);
    assertEquals(gated.judgement.score, 20);
    assertEquals(gated.judgement.reason.includes("升溫"), false);
  }
});

Deno.test("第二刀不碰：信心不夠、心情不是防備或不悅、本來就是扣分", () => {
  const caught: TurnClassification = {
    ...BASE,
    connection: "caught",
    testHandling: "none",
  };
  for (
    const classification of [
      { ...caught, partnerMood: "guarded" as const, moodConfidence: 0.5 },
      { ...caught, partnerMood: "amused" as const, moodConfidence: 0.9 },
      {
        ...caught,
        connection: "defensive" as const,
        partnerMood: "annoyed" as const,
        moodConfidence: 0.9,
      },
    ]
  ) {
    const judgement = judge(classification);
    const gated = applyScorePremiseGates({
      judgement,
      currentHeat: 20,
      currentFamiliarity: 0,
      classification,
    });
    assertEquals(gated.applied, "none");
    assertEquals(gated.judgement, judgement);
  }
});

Deno.test("第三刀：整段看起來冷，分數不越過上界；沒越過或沒回答就不動", () => {
  const caught: TurnClassification = {
    ...BASE,
    connection: "caught",
    testHandling: "none",
    overallWarmth: "cold",
  };
  // 已經在上界以上：不再加。
  const above = judge(caught, 45);
  const blocked = applyScorePremiseGates({
    judgement: above,
    currentHeat: 45,
    currentFamiliarity: 0,
    classification: caught,
  });
  assertEquals(blocked.applied, "overall_warmth");
  assertEquals(blocked.judgement.delta, 0);
  assertEquals(blocked.judgement.score, 45);
  assertEquals(blocked.judgement.reason.includes("升溫"), false);
  // 會越過上界：只加到上界；熟悉度不跟著夾。
  const near = judge(caught, 39);
  const trimmed = applyScorePremiseGates({
    judgement: near,
    currentHeat: 39,
    currentFamiliarity: 0,
    classification: caught,
  });
  assertEquals(trimmed.judgement.score, 40);
  assertEquals(trimmed.judgement.delta, 1);
  assertEquals(trimmed.judgement.familiarityDelta, near.familiarityDelta);
  // 還有空間：不動。
  const low = judge(caught, 20);
  assertEquals(
    applyScorePremiseGates({
      judgement: low,
      currentHeat: 20,
      currentFamiliarity: 0,
      classification: caught,
    }).judgement,
    low,
  );
  // 整段看起來熱：到 100 都不擋。
  const hot = { ...caught, overallWarmth: "warm" as const };
  const high = judge(hot, 90);
  assertEquals(
    applyScorePremiseGates({
      judgement: high,
      currentHeat: 90,
      currentFamiliarity: 0,
      classification: hot,
    }).applied,
    "none",
  );
});

Deno.test("三道閘都不會把扣分變小、也不會加分", () => {
  const classification: TurnClassification = {
    ...BASE,
    connection: "overstepped",
    testHandling: "none",
    partnerMood: "annoyed",
    moodConfidence: 1,
    overallWarmth: "cold",
    herTestBeforeUser: false,
  };
  const judgement = judge(applyTestPremise(classification), 50);
  const gated = applyScorePremiseGates({
    judgement,
    currentHeat: 50,
    currentFamiliarity: 0,
    classification,
  });
  assertEquals(gated.judgement, judgement);
});

Deno.test("評分器 prompt：沒開時逐字照舊；開了只在 JSON 範例前多兩條判準、範例多兩個欄位", () => {
  const profile = resolvePracticeProfile({
    difficulty: "challenge",
    profileId: "practice_girl_004",
  });
  for (const agencyEnabled of [false, true]) {
    const args = {
      turns: TURNS,
      profile,
      heatScore: 20,
      familiarityScore: 0,
      assistantReply: "蛤？什麼意思啦",
      agencyEnabled,
    };
    const off = buildTurnClassifierMessages(args);
    assertEquals(
      buildTurnClassifierMessages({ ...args, premiseEnabled: false }),
      off,
    );
    const on = buildTurnClassifierMessages({ ...args, premiseEnabled: true });
    assertEquals(on[1], off[1]);
    const marker = "只輸出 JSON：";
    const cut = off[0].content.indexOf(marker);
    assertEquals(
      on[0].content,
      off[0].content.slice(0, cut) + SCORE_PREMISE_CLASSIFIER_RULES +
        off[0].content.slice(cut, -1) +
        ',"herTestBeforeUser":false,"overallWarmth":"neutral"}',
    );
  }
});

Deno.test("解析：沒開時多出的新欄位照舊拒收；開了收下，壞值不整筆作廢、也不動分數", () => {
  const raw = (extra: string) =>
    `{"connection":"neutral","impact":"minor","testHandling":"passed","boundary":"safe","hintAlignment":"none","partnerMood":"neutral","moodConfidence":0.7,"innerThought":"嗯"${extra}}`;
  let threw = false;
  try {
    parseTurnClassification(raw(',"herTestBeforeUser":false'));
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
  const ok = parseTurnClassification(
    raw(',"herTestBeforeUser":false,"overallWarmth":"cool"'),
    { requirePremise: true },
  );
  assertEquals(ok.herTestBeforeUser, false);
  assertEquals(ok.overallWarmth, "cool");
  assertEquals(ok.repairedFields, undefined);
  const broken = parseTurnClassification(
    raw(',"herTestBeforeUser":"no","overallWarmth":"lukewarm"'),
    { requirePremise: true },
  );
  assertEquals(broken.herTestBeforeUser, undefined);
  assertEquals(broken.overallWarmth, undefined);
  assertEquals(broken.repairedFields, ["herTestBeforeUser", "overallWarmth"]);
  // 壞值＝前提不明：passed 照舊算，不替玩家多扣。
  assertEquals(applyTestPremise(broken).testHandling, "passed");
  const missing = parseTurnClassification(raw(""), { requirePremise: true });
  assertEquals(missing.repairedFields, ["herTestBeforeUser", "overallWarmth"]);
});
