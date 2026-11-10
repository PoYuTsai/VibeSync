import { assertEquals } from "jsr:@std/assert@1";
import {
  arrangeDirections,
  DIRECTION_QUESTIONS,
  DIRECTION_REPEAT_NOTE,
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
} from "./card_directions.ts";
import { type GuideV3Plan, planTurn } from "./plan.ts";
import {
  answerableLineCount,
  arrangeCards,
  assignAnswers,
  type CardSpec,
} from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";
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

/// 跟 plan.ts 一樣的順序：照有字的句數排卡、指定回哪則，再排走向。
function run(
  t: ReadTags,
  push: Parameters<typeof arrangeCards>[1] = null,
  two: TwoStageTags = stage(),
) {
  const specs = arrangeCards(
    { kind: "send" },
    push,
    t,
    two,
    answerableLineCount(two.worthyLines, HER),
  );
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
  const t = tags({ herMove: "大笑收尾", replyWillingness: "medium" });
  const { base, specs, stats } = run(t);
  assertEquals(base.length, 5);
  assertEquals(shape(specs), ["收:-", "帶張力:-", "接住:-"]);
  assertEquals(stats?.dropped, 2);
  // 她只有 1 則有字：照句數一開始就只排 4 張，拿掉的少 1 張，剩下的一樣。
  const one = run(t, null, stage(ONE_LINE));
  assertEquals(one.base.length, 4);
  assertEquals(shape(one.specs), ["收:-", "帶張力:-", "接住:-"]);
  assertEquals(one.stats?.dropped, 1);
});

Deno.test("她煞車：第一張不動，其他張停在這，不問", () => {
  const t = tags({ light: "yellow", herMove: "煞車" });
  const { base, specs } = run(t, null, stage(ONE_LINE));
  assertEquals(specs.length, 3);
  assertEquals(specs[0], base[0]);
  assertEquals(specs[1].direction, "停在這");
  assertEquals(specs.some((s) => s.direction === "問下去"), false);
});

Deno.test("她心情差：三張共鳴分到站她那邊、讓她繼續說、停在這，只有讓她繼續說那張可以問一句", () => {
  // #120 第 10 組 Bruce 回 10A：關心她那張（叫她吃東西、洗澡）不好，拿掉這個走向。
  // 再回：替她出氣跟陪著她太像，第二張換成讓她繼續說。
  const t = tags({ herMoodBad: true });
  const { specs, stats } = run(t);
  assertEquals(shape(specs), [
    "共鳴:站她那邊",
    "共鳴:讓她繼續說",
    "共鳴:停在這",
  ]);
  assertEquals(specs.map((s) => s.questionBudget), [0, 1, 0]);
  assertEquals(stats, { kinds: 3, dropped: 0, repeated: 0 });
  const lines = specs.map((s, i) => cardSpecLineTwoStage(s, i + 1, HER));
  assertEquals(
    lines[1].includes(`接下來：${DIRECTION_TEXT.讓她繼續說}`),
    true,
    lines[1],
  );
  assertEquals(lines.map((l) => l.endsWith("問句最多 1 個")), [
    false,
    true,
    false,
  ]);
});

Deno.test("她心情差但不能問她（踩煞車、大笑收尾、在退、紅燈）：第二張照舊陪著她，三張都不問", () => {
  for (
    const t of [
      tags({ herMoodBad: true, herMove: "煞車" }),
      tags({ herMoodBad: true, herMove: "大笑收尾" }),
      tags({ herMoodBad: true, retreating: true }),
      tags({ herMoodBad: true, light: "red" }),
    ]
  ) {
    const { specs, stats } = run(t);
    assertEquals(shape(specs), [
      "共鳴:站她那邊",
      "共鳴:陪著她",
      "共鳴:停在這",
    ], JSON.stringify(t));
    assertEquals(specs.map((s) => s.questionBudget), [0, 0, 0]);
    assertEquals(stats, { kinds: 3, dropped: 0, repeated: 0 });
  }
});

Deno.test("深夜她心情差：三張共鳴都陪著她，後兩張標重複，一張都不拿掉", () => {
  // 深夜共鳴只剩陪著她；三張時不能再拿（最少 3 張），照「不夠分」重複第一個走向。
  const t = tags({ herMoodBad: true, drunkOrLateNight: true });
  const { specs, stats } = run(t);
  assertEquals(shape(specs), ["共鳴:陪著她", "共鳴:陪著她", "共鳴:陪著她"]);
  assertEquals(specs.map((s) => s.directionRepeat === true), [
    false,
    true,
    true,
  ]);
  assertEquals(stats, { kinds: 1, dropped: 0, repeated: 2 });
});

Deno.test("她心情差又在問他：不排讓她繼續說與停在這，第二張陪著她、第三張重複站她那邊", () => {
  // 她最想聽他回的那句是在問他（ASK_LINES 第 2 則）：讓她繼續說不排（要先答她，不反問），
  // 照舊排陪著她；停在這不排，共鳴只剩兩個走向。跟改成讓她繼續說之前一樣。
  const t = tags({ herMoodBad: true });
  const { specs, stats } = run(t, null, stage(ASK_LINES));
  assertEquals(shape(specs), ["共鳴:站她那邊", "共鳴:陪著她", "共鳴:站她那邊"]);
  assertEquals(specs.map((s) => s.directionRepeat === true), [
    false,
    false,
    true,
  ]);
  assertEquals(stats, { kinds: 2, dropped: 0, repeated: 1 });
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

// ── 張數照有字的句數算（Bruce 2026-11-09 第 3 點；Eric 2026-11-10 核准跟走向一起做）────────────────────────────
// 讀局面同一件事答了兩次：她這一輪有幾顆值得接的球（worthyBallCount）、是哪幾則（worthyLines）。走向開著時張數照程式從
// 「哪幾則」算出來的句數排，球數只留在紀錄裡；沒開時照舊看球數。

/// 她一輪傳了八則：有字的只有第 1、6、7 則。
const MIXED_HER = [
  "今天加班到好晚",
  "[照片]",
  "[貼圖：小熊比愛心]",
  "😂😂",
  "（引用：「你到家了嗎」）",
  "（引用：「你到家了嗎」）到了 剛洗完澡",
  "哈哈 😆",
  "『[照片]",
];
const lines = (...nums: number[]): TwoStageTags["worthyLines"] =>
  nums.map((line) => ({ line, label: "她的話", kind: "其他" as const }));

Deno.test("有字的句數：照片、貼圖、只有表情、只有引用的不算；編號不在她這一輪、重複的也不算", () => {
  assertEquals(
    answerableLineCount(lines(1, 2, 3, 4, 5, 6, 7, 8), MIXED_HER),
    3,
  );
  assertEquals(answerableLineCount(lines(2, 3, 4, 5, 8), MIXED_HER), 0);
  assertEquals(answerableLineCount(lines(1, 1, 0, 9, -1), MIXED_HER), 1);
  assertEquals(answerableLineCount(lines(7, 6), MIXED_HER), 2);
  assertEquals(answerableLineCount([], MIXED_HER), 0);
  assertEquals(answerableLineCount(lines(1, 2), []), 0);
  // 標成哪一種都不影響：有字的那則被標成照片或貼圖照算，照片那則被標成情感照樣不算。
  assertEquals(
    answerableLineCount([
      { line: 1, label: "加班", kind: "照片或貼圖" },
      { line: 2, label: "照片", kind: "情感" },
    ], MIXED_HER),
    1,
  );
});

Deno.test("有字的句數就是排卡時真的會被指定到的那幾則（跟 assignAnswers 同一批）", () => {
  const cases: [TwoStageTags["worthyLines"], readonly string[]][] = [
    [lines(1, 2, 3, 4, 5, 6, 7, 8), MIXED_HER],
    [lines(2, 3, 4, 5, 8), MIXED_HER],
    [lines(1, 1, 0, 9), MIXED_HER],
    [THREE_LINES, HER],
    [ONE_LINE, HER],
    [[], HER],
  ];
  for (const [worthy, her] of cases) {
    const used = new Set<number>();
    for (const answer of assignAnswers(12, worthy, her)) {
      if (!answer) continue;
      used.add(answer.main.line);
      if (answer.extra) used.add(answer.extra.line);
    }
    assertEquals(answerableLineCount(worthy, her), used.size);
  }
});

/// 走完整個 planTurn：他先問一句，她回這幾則。
const chat = (
  her: readonly string[] = HER,
  after: readonly { isFromMe: boolean; content: string }[] = [],
) =>
  toTurns([
    { isFromMe: true, content: "今天過得怎樣" },
    ...her.map((content) => ({ isFromMe: false, content })),
    ...after,
  ]);

const plan = (
  t: ReadTags,
  two: TwoStageTags | undefined,
  directions: boolean,
  turns = chat(),
) =>
  planTurn(
    turns,
    t,
    NO_SAFETY_HITS,
    undefined,
    two,
    directions ? { directions: true } : {},
  );

/// 排走向之前排了幾張：走向不夠分拿掉的加回去。
const arranged = (p: GuideV3Plan) =>
  p.specs.length + (p.directionStats?.dropped ?? 0);

Deno.test("讀局面說有 2 顆球、列出來只有 1 則有字：走向開著排 4 張，沒開照舊 5 張", () => {
  const t = tags({ worthyBallCount: 2 });
  const on = plan(t, stage(ONE_LINE), true);
  assertEquals(on.worthyLineCount, 1);
  assertEquals(arranged(on), 4);
  assertEquals(shape(on.specs), [
    "接住:-",
    "帶張力:-",
    "接住:問下去",
    "接住:兩個人",
  ]);
  const off = plan(t, stage(ONE_LINE), false);
  assertEquals(off.specs.length, 5);
  assertEquals("worthyLineCount" in off, false);
});

Deno.test("讀局面說只有 1 顆球、列出來有 2 則有字：走向開著排 5 張，沒開照舊 4 張", () => {
  const t = tags({ worthyBallCount: 1 });
  const on = plan(t, stage(TWO_LINES), true);
  assertEquals(on.worthyLineCount, 2);
  assertEquals(arranged(on), 5);
  const off = plan(t, stage(TWO_LINES), false);
  assertEquals(off.specs.length, 4);
  assertEquals("worthyLineCount" in off, false);
});

Deno.test("她傳照片、一句話、一串表情，讀局面說 3 顆球：有字的只有 1 則，走向開著排 4 張", () => {
  const her = ["[照片]", "主管還說方向不對", "😂😂"];
  const two = stage([
    { line: 1, label: "照片", kind: "照片或貼圖" },
    { line: 2, label: "主管", kind: "情感" },
    { line: 3, label: "笑", kind: "其他" },
  ]);
  const t = tags({ worthyBallCount: 3 });
  const on = plan(t, two, true, chat(her));
  assertEquals(on.worthyLineCount, 1);
  assertEquals(arranged(on), 4);
  // 照片與表情照樣併進那一則有字的，每張卡都看得到。
  assertEquals(on.specs[0].answer, { main: { line: 2, with: [1, 3] } });
  assertEquals(plan(t, two, false, chat(her)).specs.length, 5);
});

Deno.test("讀局面一則都沒列：句數是 0，走向開著排 4 張（紀錄看得到 0 對 2）", () => {
  const on = plan(tags({ worthyBallCount: 2 }), stage([]), true);
  assertEquals(on.worthyLineCount, 0);
  assertEquals(arranged(on), 4);
});

Deno.test("有推進或她開窗：照舊 5 張，不看句數", () => {
  for (
    const t of [
      tags({ herMove: "開窗", inviteReadiness: "她自己提見面" }),
      tags({ herMove: "開窗", worthyBallCount: 0 }),
      tags({ inviteReadiness: "明確答應", worthyBallCount: 0 }),
    ]
  ) {
    const on = plan(t, stage(ONE_LINE), true);
    assertEquals(on.worthyLineCount, 1);
    assertEquals(arranged(on), 5, JSON.stringify(on.push));
  }
});

Deno.test("本來就 3 張的局面（黃燈、她心情差、換地方）：句數再多也是 3 張", () => {
  for (
    const t of [
      tags({ light: "yellow" }),
      tags({ herMoodBad: true }),
      tags({ matchedEntries: ["B47"] }),
    ]
  ) {
    const on = plan(t, stage(THREE_LINES), true);
    assertEquals(on.worthyLineCount, 3);
    assertEquals(arranged(on), 3);
  }
});

Deno.test("不是照常出卡（收尾、先別回、停、關心）或沒有兩段式那幾欄：不算句數，計畫不多這個 key", () => {
  const two = stage(THREE_LINES);
  const others: [string, GuideV3Plan][] = [
    ["close", plan(tags({ declinedOrBoundary: true }), two, true)],
    [
      "hold",
      plan(
        tags(),
        two,
        true,
        chat(HER, [{ isFromMe: true, content: "辛苦了" }]),
      ),
    ],
    ["stop", plan(tags({ blocked: true }), two, true)],
    ["care", plan(tags({ selfHarmSignal: true }), two, true)],
  ];
  for (const [decision, p] of others) {
    assertEquals(p.decision, decision);
    assertEquals("worthyLineCount" in p, false, decision);
  }
  // 沒有兩段式那幾欄（正式入口不會這樣給）：跟沒開一模一樣，照球數排。
  assertEquals(plan(tags(), undefined, true), plan(tags(), undefined, false));
});

/// 甜話短回也開著時走完整個 planTurn（排卡、指定回哪則、甜話短回、走向），跟正式流程同一條路。
const sweetPlan = (
  t: ReadTags,
  two: TwoStageTags,
  her: readonly string[],
  directions: boolean,
) =>
  planTurn(chat(her), t, NO_SAFETY_HITS, undefined, two, {
    sweetShort: true,
    ...(directions ? { directions: true } : {}),
  });

const SWEET_HER = ["想你", "今天工作真的好煩"];
const SWEET_LINES: TwoStageTags["worthyLines"] = [
  { line: 2, label: "工作", kind: "情感" },
  { line: 1, label: "想你", kind: "撒嬌" },
];

Deno.test("她撒嬌又說工作很煩、心情差：回甜話那張共鳴不動，另外兩張才分走向（主審第 1 輪 P2）", () => {
  const t = tags({ herMoodBad: true });
  const two = stage(SWEET_LINES, { herAffection: true });
  const off = sweetPlan(t, two, SWEET_HER, false);
  const on = sweetPlan(t, two, SWEET_HER, true);
  assertEquals(
    off.specs.map((s) => s.sweetShort === true),
    [true, false, false],
  );
  assertEquals(shape(on.specs), [
    "共鳴:-",
    "共鳴:站她那邊",
    "共鳴:讓她繼續說",
  ]);
  // 回甜話那張跟走向沒開時一模一樣：只回「想你」、帶短回的指示，沒有「接下來」。
  assertEquals(on.specs[0], off.specs[0]);
  assertEquals(on.specs[0].answer, { main: { line: 1, with: [] } });
  assertEquals(on.directionStats, { kinds: 2, dropped: 0, repeated: 0 });
});

Deno.test("她只傳了甜話、心情差：三張短回的共鳴都不動", () => {
  const t = tags({ herMoodBad: true });
  const two = stage(
    [{ line: 1, label: "想你", kind: "撒嬌" }],
    { herAffection: true },
  );
  const off = sweetPlan(t, two, ["想你"], false);
  const on = sweetPlan(t, two, ["想你"], true);
  assertEquals(off.specs.length, 3);
  assertEquals(
    off.specs.every((s) => s.task === "共鳴" && s.sweetShort === true),
    true,
  );
  assertEquals(on.specs, off.specs);
  assertEquals(on.directionStats, { kinds: 0, dropped: 0, repeated: 0 });
});

Deno.test("她只傳了甜話、深夜：接住的短回照 D5 分走向，兩張共鳴的短回不動", () => {
  const t = tags({ drunkOrLateNight: true });
  const two = stage(
    [{ line: 1, label: "想你", kind: "撒嬌" }],
    { herAffection: true },
  );
  const off = sweetPlan(t, two, ["想你"], false);
  const on = sweetPlan(t, two, ["想你"], true);
  assertEquals(shape(off.specs), ["共鳴:-", "接住:-", "共鳴:-"]);
  assertEquals(off.specs.every((s) => s.sweetShort === true), true);
  assertEquals(shape(on.specs), ["共鳴:-", "接住:停在這", "共鳴:-"]);
  // 兩張共鳴跟走向沒開時一模一樣；接住那張多了走向，仍然是短回。
  assertEquals(on.specs[0], off.specs[0]);
  assertEquals(on.specs[2], off.specs[2]);
  assertEquals(on.specs[1].sweetShort, true);
  assertEquals(on.directionStats, { kinds: 1, dropped: 0, repeated: 0 });
});

Deno.test("深夜她撒嬌又說別的：回甜話那張共鳴不動、不佔共鳴的走向，其他卡照排；深夜共鳴只有陪著她，多的那張拿掉", () => {
  // 回甜話那張若佔了共鳴的走向，第 3 張會分不到陪著她、兩張共鳴都被拿掉，只剩 3 張。
  const t = tags({ drunkOrLateNight: true });
  const two = stage(SWEET_LINES, { herAffection: true });
  const off = sweetPlan(t, two, SWEET_HER, false);
  const on = sweetPlan(t, two, SWEET_HER, true);
  assertEquals(on.specs[0].sweetShort, true);
  assertEquals(on.specs[0], off.specs[0]);
  assertEquals(shape(on.specs), [
    "共鳴:-",
    "接住:-",
    "共鳴:陪著她",
    "接住:停在這",
  ]);
  assertEquals(on.directionStats?.dropped, 1);
});

Deno.test("只有一張共鳴可以排（另一張是回甜話的）：不排共鳴走向", () => {
  // 深夜 3 張：共鳴（回甜話）、接住、共鳴。可以排的共鳴只剩一張，照「兩張以上才排」不排。
  const t = tags({ drunkOrLateNight: true, light: "yellow" });
  const two = stage(SWEET_LINES, { herAffection: true });
  const off = sweetPlan(t, two, SWEET_HER, false);
  const on = sweetPlan(t, two, SWEET_HER, true);
  assertEquals(shape(off.specs), ["共鳴:-", "接住:-", "共鳴:-"]);
  assertEquals(on.specs, off.specs);
});
