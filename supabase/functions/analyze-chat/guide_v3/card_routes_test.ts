import { assertEquals } from "jsr:@std/assert@1";
import { arrangeCardRoutes, NO_INVITE_CARD_PART } from "./card_routes.ts";
import { arrangeCards, assignAnswers, type CardSpec } from "./rules.ts";
import { cardSpecLineTwoStage } from "./two_stage_prompts.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";

function tags(overrides: Partial<ReadTags> = {}): ReadTags {
  return {
    light: "green",
    herMove: "生活",
    herMoodBad: false,
    drunkOrLateNight: false,
    inviteReadiness: "沒機會",
    cancelHasAlternative: false,
    retreating: false,
    declinedOrBoundary: false,
    explicitRejection: false,
    blocked: false,
    risk: false,
    selfHarmSignal: false,
    minorSignal: false,
    needsHisFacts: false,
    identityQuestion: false,
    hisStatedFacts: [],
    hasHisVoiceSample: true,
    replyWillingness: "high",
    worthyBallCount: 2,
    herTurnsPerfunctory: [],
    matchedEntries: [],
    readForUser: "",
    waitFor: "",
    ...overrides,
  } as ReadTags;
}

const TWO_STAGE: TwoStageTags = {
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [],
};

const HER = ["今天加班到好晚", "主管還說方向不對"];

/// 跟 plan.ts 一樣的順序：排卡、指定回哪則，再套往哪聊。
function planned(
  t: ReadTags,
  push: Parameters<typeof arrangeCards>[1] = null,
  worthy: TwoStageTags["worthyLines"] = [
    { line: 1, label: "加班", kind: "其他" },
    { line: 2, label: "主管", kind: "情感" },
  ],
  twoStage: TwoStageTags = TWO_STAGE,
): CardSpec[] {
  const specs = arrangeCards({ kind: "send" }, push, t, twoStage);
  const answers = assignAnswers(specs.length, worthy, HER);
  return specs.map((s, i) => {
    const answer = answers[i];
    return answer ? { ...s, answer } : s;
  });
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) => `${s.task}:${s.route ?? "-"}`);

Deno.test("一般綠燈：第一張不動，後面照順序指定往哪聊", () => {
  const out = arrangeCardRoutes(planned(tags()), tags(), null);
  assertEquals(shape(out), [
    "接住:-",
    "帶張力:-",
    "接住:順著問",
    "接住:回另一句",
    "接住:短短接",
  ]);
});

Deno.test("第一張的規格跟原本一樣，不多任何東西", () => {
  const original = planned(tags())[0];
  const out = arrangeCardRoutes(planned(tags()), tags(), null);
  assertEquals(out[0].route, undefined);
  assertEquals(out[0].noInvite, undefined);
  assertEquals(out[0].answer, original.answer);
});

Deno.test("她問他意見：第二張接住站另一邊", () => {
  const t = tags({ herMove: "問他意見" });
  assertEquals(shape(arrangeCardRoutes(planned(t), t, null)), [
    "接住:-",
    "帶張力:-",
    "接住:站另一邊",
    "接住:短短接",
    "接住:順著問",
  ]);
});

Deno.test("她問他的事：先短答，再反問", () => {
  const t = tags({ herMove: "問他的事", hisStatedFacts: ["週末拍照"] });
  assertEquals(shape(arrangeCardRoutes(planned(t), t, null)).slice(2), [
    "接住:短短接",
    "接住:順著問",
    "接住:回另一句",
  ]);
});

Deno.test("分不到聊法的卡不出：沒有別句可回時少一張", () => {
  const t = tags({ worthyBallCount: 2 });
  const oneBall = planned(t, null, [{ line: 2, label: "主管", kind: "情感" }]);
  assertEquals(oneBall.length, 5);
  assertEquals(shape(arrangeCardRoutes(oneBall, t, null)), [
    "接住:-",
    "帶張力:-",
    "接住:順著問",
    "接住:短短接",
  ]);
});

Deno.test("她虧他、試探他：不順著問", () => {
  for (const herMove of ["調侃", "試探"] as const) {
    const t = tags({ herMove });
    assertEquals(shape(arrangeCardRoutes(planned(t), t, null)), [
      "接住:-",
      "帶張力:-",
      "接住:短短接",
      "接住:回另一句",
    ]);
  }
});

Deno.test("她煞車：不追問，最少留 3 張", () => {
  const t = tags({ light: "yellow", herMove: "煞車" });
  const out = arrangeCardRoutes(planned(t), t, null);
  assertEquals(out.length, 3);
  assertEquals(out.some((s) => s.route === "順著問"), false);
});

Deno.test("紅燈：接住、短短接、收", () => {
  const t = tags({ light: "red" });
  assertEquals(shape(arrangeCardRoutes(planned(t), t, null)), [
    "接住:-",
    "接住:短短接",
    "收:-",
  ]);
});

Deno.test("她心情差：共鳴不問她經過", () => {
  const t = tags({ herMoodBad: true });
  const out = arrangeCardRoutes(planned(t), t, null);
  assertEquals(shape(out), ["共鳴:-", "共鳴:替她出氣", "共鳴:短短接"]);
  assertEquals(out.every((s) => s.questionBudget === 1), true);
});

Deno.test("具體邀約：第二張推進讓她挑，接住先不敲時間地點", () => {
  const t = tags({ herMove: "開窗", inviteReadiness: "她自己提見面" });
  const out = arrangeCardRoutes(planned(t, "具體邀約"), t, "具體邀約");
  assertEquals(shape(out), [
    "推進:-",
    "推進:讓她挑",
    "接住:-",
    "帶張力:玩笑帶約",
    "接住:順著問",
  ]);
  // 帶張力另外交代用玩笑帶出約她，不走先不敲時間地點。
  assertEquals(out.map((s) => s.noInvite ?? false), [
    false,
    false,
    true,
    false,
    true,
  ]);
});

Deno.test("說定：沒有其他聊法，三張就好", () => {
  const t = tags({ herMove: "開窗", inviteReadiness: "明確答應" });
  const before = planned(t, "說定");
  assertEquals(before.length, 5);
  assertEquals(shape(arrangeCardRoutes(before, t, "說定")), [
    "推進:-",
    "接住:短短接",
    "帶張力:-",
  ]);
});

Deno.test("說定：帶張力不用再約", () => {
  const t = tags({ herMove: "開窗", inviteReadiness: "明確答應" });
  const out = arrangeCardRoutes(planned(t, "說定"), t, "說定");
  assertEquals(out.find((s) => s.task === "帶張力")?.route, undefined);
});

Deno.test("問句留給要問的那張，第一張與帶張力的額度不動", () => {
  const out = arrangeCardRoutes(planned(tags()), tags(), null);
  assertEquals(
    out.map((s) => s.questionBudget),
    [1, 1, 1, 0, 0],
  );
});

Deno.test("整組沒有要問的卡時，第一張照舊可以問", () => {
  const t = tags({ light: "red" });
  const out = arrangeCardRoutes(planned(t), t, null);
  assertEquals(out[0].questionBudget, 1);
});

Deno.test("可以順帶只留給第一張、帶張力與回另一句", () => {
  const out = arrangeCardRoutes(planned(tags()), tags(), null);
  assertEquals(
    out.map((s) => s.answer?.extra !== undefined),
    [true, true, false, true, false],
  );
});

Deno.test("切入點不再出現", () => {
  const t = tags({ herMove: "問他意見", hasHisVoiceSample: false });
  const before = planned(t);
  assertEquals(before.some((s) => s.angle > 0), true);
  assertEquals(
    arrangeCardRoutes(before, t, null).every((s) => s.angle === 0),
    true,
  );
});

Deno.test("甜話短回整組不套，換地方的固定三張不套", () => {
  const sweet = planned(tags()).map((s) => ({
    ...s,
    sweetShort: true as const,
  }));
  assertEquals(arrangeCardRoutes(sweet, tags(), null), sweet);
  const venue = planned(tags(), "換地方");
  assertEquals(arrangeCardRoutes(venue, tags(), "換地方"), venue);
});

Deno.test("她開心分享那張共鳴維持原本的任務", () => {
  const two = { ...TWO_STAGE, herHappyShare: true };
  const specs = planned(tags(), null, undefined, two);
  const out = arrangeCardRoutes(specs, tags(), null);
  const warm = out.find((s) => s.note === "happy_share");
  assertEquals(warm?.route, undefined);
});

Deno.test("收尾只有一張時原樣回", () => {
  const close = arrangeCards(
    { kind: "close", reason: "婉拒" },
    null,
    tags(),
  );
  assertEquals(arrangeCardRoutes(close, tags(), null), close);
});

Deno.test("分不夠三張時補回來，不會少於 3 張", () => {
  const t = tags({ light: "yellow", herMove: "大笑收尾" });
  const out = arrangeCardRoutes(planned(t), t, null);
  assertEquals(out.length >= 3, true);
});

Deno.test("規格行：往哪聊接在回哪則後面，第一張沒有", () => {
  const out = arrangeCardRoutes(planned(tags()), tags(), null);
  const first = cardSpecLineTwoStage(out[0], 1, HER);
  const third = cardSpecLineTwoStage(out[2], 3, HER);
  assertEquals(first.includes("接完"), false);
  assertEquals(
    third.includes(
      "這張接：她的「主管還說方向不對」｜接完順著她的話問一個她會想回答的問題",
    ),
    true,
  );
  assertEquals(third.includes("切入點"), false);
});

Deno.test("規格行：有推進時接住卡先不敲時間地點，帶張力用玩笑帶約", () => {
  const t = tags({ herMove: "開窗", inviteReadiness: "她自己提見面" });
  const out = arrangeCardRoutes(planned(t, "具體邀約"), t, "具體邀約");
  const line = (i: number) => cardSpecLineTwoStage(out[i], i + 1, HER);
  assertEquals(line(0).includes(NO_INVITE_CARD_PART), false);
  assertEquals(line(2).includes(NO_INVITE_CARD_PART), true);
  assertEquals(line(3).includes(NO_INVITE_CARD_PART), false);
  assertEquals(line(3).includes("用玩笑把約她這件事帶出來"), true);
});
