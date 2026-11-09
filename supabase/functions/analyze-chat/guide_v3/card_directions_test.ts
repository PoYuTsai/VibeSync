import { assertEquals } from "jsr:@std/assert@1";
import {
  arrangeDirections,
  DIRECTION_QUESTIONS,
  DIRECTION_REPEAT_NOTE,
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
} from "./card_directions.ts";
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

const HER = ["今天加班到好晚", "主管還說方向不對", "還好同事買了宵夜"];
const TWO_LINES: TwoStageTags["worthyLines"] = [
  { line: 2, label: "主管", kind: "情感" },
  { line: 1, label: "加班", kind: "其他" },
];
const THREE_LINES: TwoStageTags["worthyLines"] = [
  ...TWO_LINES,
  { line: 3, label: "宵夜", kind: "其他" },
];
/// 她最想聽他回的那句是在問他（第 2 則）。
const ASK_LINES: TwoStageTags["worthyLines"] = [
  { line: 2, label: "在哪", kind: "問他" },
  { line: 1, label: "加班", kind: "其他" },
  { line: 3, label: "宵夜", kind: "其他" },
];
const ONE_LINE: TwoStageTags["worthyLines"] = [
  { line: 2, label: "主管", kind: "情感" },
];

function stage(
  worthyLines: TwoStageTags["worthyLines"] = TWO_LINES,
  extra: Partial<TwoStageTags> = {},
): TwoStageTags {
  return {
    establishedCouple: false,
    herAffection: false,
    herHappyShare: false,
    worthyLines,
    ...extra,
  };
}

/// 跟 plan.ts 一樣的順序：排卡、指定回哪則，再排走向。
function run(
  t: ReadTags,
  push: Parameters<typeof arrangeCards>[1] = null,
  two: TwoStageTags = stage(),
) {
  const specs = arrangeCards({ kind: "send" }, push, t, two);
  const answers = assignAnswers(specs.length, two.worthyLines, HER);
  const base = specs.map((s, i) => {
    const answer = answers[i];
    return answer ? { ...s, answer } : s;
  });
  return { base, ...arrangeDirections(base, t, push, two, HER) };
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) => `${s.task}:${s.direction ?? "-"}`);

Deno.test("她在分享：第一張接住維持現況，其他張問下去、接另一則、兩個人，帶張力不動", () => {
  const { base, specs } = run(tags(), null, stage(THREE_LINES));
  assertEquals(shape(specs), [
    "接住:-",
    "帶張力:-",
    "接住:問下去",
    "接住:接另一則",
    "接住:兩個人",
  ]);
  assertEquals(specs[0], base[0]);
  assertEquals(specs[1], base[1]);
});

Deno.test("接另一則一句一張，各接不同的句子，不重複第一張已經順帶的那句", () => {
  const { specs } = run(tags(), null, stage(THREE_LINES));
  const lines = specs.filter((s) => s.direction === "接另一則").map((s) =>
    s.answer?.extra?.line
  );
  assertEquals(lines.length >= 1, true);
  assertEquals(new Set(lines).size, lines.length);
  assertEquals(lines.includes(2), false);
  assertEquals(lines.includes(specs[0].answer?.extra?.line), false);
});

Deno.test("她直接問他：第一張不動，問下去先答再問，不排兩個人與停在這（dir-r1、dir-r2）", () => {
  const t = tags({ herMove: "問他意見" });
  const two = run(t);
  assertEquals(shape(two.specs), ["接住:-", "帶張力:-", "接住:問下去"]);
  assertEquals(two.stats?.dropped, 2);
  assertEquals(two.specs[2].directionAnswerFirst, true);
  const three = run(t, null, stage(THREE_LINES));
  assertEquals(shape(three.specs), [
    "接住:-",
    "帶張力:-",
    "接住:問下去",
    "接住:接另一則",
  ]);
  assertEquals(three.stats?.dropped, 1);
  for (const herMove of ["問他的事", "認真問"] as const) {
    const specs = run(tags({ herMove }), null, stage(THREE_LINES)).specs;
    assertEquals(
      specs.some((s) => s.direction === "兩個人" || s.direction === "停在這"),
      false,
      herMove,
    );
  }
});

Deno.test("她最想聽他回的那句是在問他：就算讀局面判開窗或生活，也先答再問、不排停在這", () => {
  const open = run(
    tags({ herMove: "開窗", inviteReadiness: "她自己提見面" }),
    "具體邀約",
    stage(ASK_LINES),
  ).specs;
  assertEquals(shape(open), [
    "推進:-",
    "接住:問下去",
    "接住:-",
    "帶張力:-",
    "接住:接另一則",
  ]);
  assertEquals(open[1].directionAnswerFirst, true);
  const life = run(tags(), null, stage(ASK_LINES)).specs;
  assertEquals(shape(life), [
    "接住:-",
    "帶張力:-",
    "接住:問下去",
    "接住:接另一則",
  ]);
  const line = cardSpecLineTwoStage(life[2], 3, HER);
  assertEquals(
    line.includes(`接下來：${DIRECTION_TEXT_ANSWER_FIRST}`),
    true,
    line,
  );
});

Deno.test("她沒問他：問下去照報告原句，停在這照排", () => {
  const { specs } = run(tags());
  assertEquals(shape(specs), [
    "接住:-",
    "帶張力:-",
    "接住:問下去",
    "接住:兩個人",
    "接住:停在這",
  ]);
  assertEquals(specs[2].directionAnswerFirst, undefined);
  assertEquals(
    cardSpecLineTwoStage(specs[2], 3, HER).includes(
      `接下來：${DIRECTION_TEXT.問下去}`,
    ),
    true,
  );
});

Deno.test("她調侃他：第一張不動，接著先停在這", () => {
  const t = tags({ herMove: "調侃" });
  assertEquals(shape(run(t).specs).filter((s) => s !== "帶張力:-"), [
    "接住:-",
    "接住:停在這",
    "接住:問下去",
    "接住:兩個人",
  ]);
});

Deno.test("具體邀約 5 張：第二張推進改成接住（D6）拿走向，原本的第一張接住不動，不排兩個人", () => {
  const t = tags({ herMove: "開窗", inviteReadiness: "她自己提見面" });
  const { base, specs } = run(t, "具體邀約");
  assertEquals(shape(specs), [
    "推進:-",
    "接住:問下去",
    "接住:-",
    "帶張力:-",
    "接住:停在這",
  ]);
  assertEquals(specs[1].push, null);
  assertEquals(specs[2], base[2]);
});

Deno.test("紅燈：不問；她其他的句子第一張已經順帶了就不另排，收不動", () => {
  const t = tags({ light: "red" });
  assertEquals(shape(run(t).specs), ["接住:-", "接住:-", "收:-"]);
  const three = run(t, null, stage(THREE_LINES)).specs;
  assertEquals(shape(three), ["接住:-", "接住:接另一則", "收:-"]);
  assertEquals(three.some((s) => s.direction === "問下去"), false);
});

Deno.test("只剩 3 張還不夠分：重複第一個走向，加註落點不同", () => {
  const t = tags({ light: "yellow", herMove: "煞車" });
  const { specs, stats } = run(t, null, stage(ONE_LINE));
  assertEquals(shape(specs), ["接住:-", "接住:停在這", "接住:停在這"]);
  assertEquals(specs[2].directionRepeat, true);
  assertEquals(stats?.repeated, 1);
  assertEquals(
    cardSpecLineTwoStage(specs[2], 3, HER).includes(DIRECTION_REPEAT_NOTE),
    true,
  );
});

Deno.test("不夠分就從最後面的接住卡拿掉，最少 3 張", () => {
  const t = tags({
    herMove: "大笑收尾",
    replyWillingness: "medium",
    worthyBallCount: 2,
  });
  const { base, specs, stats } = run(t, null, stage(ONE_LINE));
  assertEquals(base.length, 5);
  assertEquals(shape(specs), ["收:-", "帶張力:-", "接住:-"]);
  assertEquals(stats?.dropped, 2);
});

Deno.test("她煞車：第一張不動，其他張停在這，不問", () => {
  const t = tags({ light: "yellow", herMove: "煞車" });
  const { base, specs } = run(t, null, stage(ONE_LINE));
  assertEquals(specs.length, 3);
  assertEquals(specs[0], base[0]);
  assertEquals(specs[1].direction, "停在這");
  assertEquals(specs.some((s) => s.direction === "問下去"), false);
});

Deno.test("她心情差：三張共鳴分到站她那邊、陪著她、顧一下她", () => {
  const t = tags({ herMoodBad: true });
  assertEquals(shape(run(t).specs), [
    "共鳴:站她那邊",
    "共鳴:陪著她",
    "共鳴:顧一下她",
  ]);
});

Deno.test("兩個人：她回得不積極、在退、有風險或標到 B43 時不排", () => {
  for (
    const t of [
      tags({ replyWillingness: "medium" }),
      tags({ retreating: true }),
      tags({ risk: true }),
      tags({ matchedEntries: ["B43"] }),
      tags({ light: "yellow" }),
    ]
  ) {
    assertEquals(
      run(t, null, stage(THREE_LINES)).specs.some((s) =>
        s.direction === "兩個人"
      ),
      false,
    );
  }
});

Deno.test("問句額度照走向，可以順帶只留在接另一則", () => {
  const { specs } = run(tags(), null, stage(THREE_LINES));
  for (const spec of specs.filter((s) => s.direction)) {
    assertEquals(spec.questionBudget, DIRECTION_QUESTIONS[spec.direction!]);
    assertEquals(
      spec.answer?.extra !== undefined,
      spec.direction === "接另一則",
      spec.direction,
    );
    assertEquals(spec.angle, 0);
  }
});

Deno.test("她開心分享那張共鳴、甜話短回那張不動", () => {
  const happy = run(tags(), null, stage(TWO_LINES, { herHappyShare: true }));
  const warm = happy.specs.find((s) => s.note === "happy_share");
  assertEquals(warm?.direction, undefined);

  const { base } = run(tags());
  const mixed = base.map((s, i) =>
    i === 0 ? { ...s, sweetShort: true as const } : s
  );
  const out = arrangeDirections(mixed, tags(), null, stage(), HER).specs;
  assertEquals(out[0], mixed[0]);
});

Deno.test("她只傳了甜話：3 張短回也分走向，每張仍是短回", () => {
  const { base } = run(tags({ light: "yellow" }), null, stage(ONE_LINE));
  const sweet = base.map((s) => ({ ...s, sweetShort: true as const }));
  const out = arrangeDirections(
    sweet,
    tags({ light: "yellow" }),
    null,
    stage(ONE_LINE),
    HER,
  ).specs;
  assertEquals(out.map((s) => s.direction), ["停在這", "說他的", "停在這"]);
  assertEquals(out.every((s) => s.sweetShort === true), true);
});

Deno.test("換地方的固定排法、只有一張的收尾都不動", () => {
  const venue = run(tags(), "換地方");
  assertEquals(venue.specs, venue.base);
  assertEquals(venue.stats, null);
  const close = arrangeCards({ kind: "close", reason: "婉拒" }, null, tags());
  assertEquals(
    arrangeDirections(close, tags(), null, stage(), HER).specs,
    close,
  );
});

Deno.test("規格行：接下來接在這張接後面，不印可以順帶與切入點", () => {
  const { specs } = run(tags(), null, stage(THREE_LINES));
  const third = cardSpecLineTwoStage(specs[2], 3, HER);
  assertEquals(
    third.includes(
      `這張接：她的「主管還說方向不對」｜接下來：${DIRECTION_TEXT.問下去}`,
    ),
    true,
    third,
  );
  for (const [i, spec] of specs.entries()) {
    const line = cardSpecLineTwoStage(spec, i + 1, HER);
    if (!spec.direction) continue;
    assertEquals(line.includes("可以順帶"), false, line);
    assertEquals(line.includes("切入點"), false, line);
  }
  const another = specs.findIndex((s) => s.direction === "接另一則");
  assertEquals(
    cardSpecLineTwoStage(specs[another], another + 1, HER).includes(
      "接下來：第二則接她的「還好同事買了宵夜」",
    ),
    true,
  );
  const first = cardSpecLineTwoStage(specs[0], 1, HER);
  assertEquals(first.includes("接下來："), false, first);
  assertEquals(first.includes("可以順帶：她的「今天加班到好晚」"), true, first);
});

Deno.test("紀錄：用了幾種、拿掉幾張、重複幾張", () => {
  const { stats } = run(tags(), null, stage(THREE_LINES));
  assertEquals(stats, { kinds: 3, dropped: 0, repeated: 0 });
});
