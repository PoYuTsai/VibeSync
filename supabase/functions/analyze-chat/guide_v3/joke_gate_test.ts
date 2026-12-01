// 玩笑卡看時機（開關 ANALYZE_GUIDE_V3_JOKE_GATE；#127 規格第 2 節「刀 2」，Bruce 2026-12-01「照規格的預設」）的純函式測試：綠燈的
// 帶張力只在她虧他、試探他、大笑收尾，或標到 B19、B24、B25 時照排；其他綠燈局面那一格不出（少一張、最少 3 張），推進的張數不變。
// 已經不排帶張力的局面、不是綠燈、兩段式沒開時都跟今天一樣。沒開時一字不差。對話全部新寫。從正式入口走的在 phase3_flags_handler_test.ts。
import { assertEquals } from "jsr:@std/assert@1";
import { planTurn } from "./plan.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  arrangeCards,
  type CardSpec,
  JOKE_GATE_ENTRIES,
  JOKE_GATE_MOVES,
  tensionInvited,
} from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";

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
    worthyBallCount: 1,
    herTurnsPerfunctory: [],
    matchedEntries: [],
    readForUser: "",
    waitFor: "",
    ...overrides,
  } as ReadTags;
}

function stage(overrides: Partial<TwoStageTags> = {}): TwoStageTags {
  return {
    establishedCouple: false,
    herAffection: false,
    herHappyShare: false,
    worthyLines: [{ line: 1, label: "陶藝課", kind: "其他" }],
    ...overrides,
  };
}

/// 他只傳過一則：她說週末去上陶藝課（沒有聊開，不會排種子）。
const SHORT = toTurns([
  { isFromMe: true, content: "週末有什麼計畫" },
  { isFromMe: false, content: "去上陶藝課 第一次捏杯子" },
]);
/// 兩邊各講過兩輪：會排種子。
const LONG = toTurns([
  { isFromMe: true, content: "週末有什麼計畫" },
  { isFromMe: false, content: "去上陶藝課 第一次捏杯子" },
  { isFromMe: true, content: "捏得出來嗎" },
  { isFromMe: false, content: "老師說我的杯子像碗哈哈" },
]);

const SEND = { kind: "send" } as const;
const ON = { jokeGate: true } as const;
const tasksOf = (specs: readonly CardSpec[]) =>
  specs.map((s) => s.push ? `推進(${s.push})` : s.task);
const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) =>
    `${s.push ? `推進(${s.push})` : s.task}:${s.direction ?? "-"}`
  );

/// 其他綠燈局面（規格 2.2）：帶張力那一格不出。
const QUIET_MOVES: readonly ReadTags["herMove"][] = [
  "生活",
  "情緒",
  "高點",
  "認真問",
  "問他的事",
  "問他意見",
  "開窗",
];

Deno.test("tensionInvited：調侃、試探、大笑收尾，或標到 B19、B24、B25 才算她在玩；其他局面都不算", () => {
  assertEquals([...JOKE_GATE_MOVES], ["調侃", "試探", "大笑收尾"]);
  assertEquals([...JOKE_GATE_ENTRIES], ["B19", "B24", "B25"]);
  for (const move of JOKE_GATE_MOVES) {
    assertEquals(tensionInvited(tags({ herMove: move })), true, move);
  }
  for (const id of JOKE_GATE_ENTRIES) {
    assertEquals(
      tensionInvited(tags({ herMove: "問他的事", matchedEntries: [id] })),
      true,
      id,
    );
    // 讀局面回的條目編號前後有空白也認得（跟其他條目一樣 trim）。
    assertEquals(
      tensionInvited(tags({ matchedEntries: [` ${id} `] })),
      true,
      `${id}（有空白）`,
    );
  }
  for (const move of [...QUIET_MOVES, "煞車" as const]) {
    assertEquals(tensionInvited(tags({ herMove: move })), false, move);
  }
  assertEquals(
    tensionInvited(tags({ matchedEntries: ["B13", "B22", "B44"] })),
    false,
  );
});

Deno.test("arrangeCards：沒開（沒給、空的、false）跟今天一字不差", () => {
  for (
    const t of [tags(), tags({ worthyBallCount: 2 }), tags({ herMove: "開窗" })]
  ) {
    const today = arrangeCards(SEND, null, t, stage());
    assertEquals(arrangeCards(SEND, null, t, stage(), undefined, {}), today);
    assertEquals(
      arrangeCards(SEND, null, t, stage(), undefined, { jokeGate: false }),
      today,
    );
  }
});

Deno.test("arrangeCards：開了、綠燈、她沒在玩——帶張力那一格不出、不換成別的卡，少一張", () => {
  for (const move of QUIET_MOVES) {
    if (move === "開窗") continue; // 開窗會排推進，另外測。
    const t = tags({ herMove: move, hisStatedFacts: ["他說過他是工程師"] });
    const today = arrangeCards(SEND, null, t, stage());
    const on = arrangeCards(SEND, null, t, stage(), undefined, ON);
    assertEquals(tasksOf(today), ["接住", "帶張力", "接住", "接住"], move);
    assertEquals(tasksOf(on), ["接住", "接住", "接住"], move);
  }
  // 一輪丟了好幾顆球（5 張）：少一張變 4 張，都是接住。
  const many = tags({ worthyBallCount: 2 });
  assertEquals(tasksOf(arrangeCards(SEND, null, many, stage())), [
    "接住",
    "帶張力",
    "接住",
    "接住",
    "接住",
  ]);
  assertEquals(
    tasksOf(arrangeCards(SEND, null, many, stage(), undefined, ON)),
    ["接住", "接住", "接住", "接住"],
  );
});

Deno.test("arrangeCards：開了、她開窗（5 張、兩張推進）——推進的張數照舊兩張，只少帶張力那一格", () => {
  const t = tags({ herMove: "開窗", matchedEntries: ["B13"] });
  const today = arrangeCards(SEND, "具體邀約", t, stage());
  const on = arrangeCards(SEND, "具體邀約", t, stage(), undefined, ON);
  assertEquals(tasksOf(today), [
    "推進(具體邀約)",
    "推進(具體邀約)",
    "接住",
    "帶張力",
    "接住",
  ]);
  assertEquals(tasksOf(on), [
    "推進(具體邀約)",
    "推進(具體邀約)",
    "接住",
    "接住",
  ]);
});

Deno.test("arrangeCards：開了、只有 3 張的綠燈（她問他的事、他沒說過自己的事）——拿掉會少於 3 張，那一格照接住", () => {
  const t = tags({ herMove: "問他的事" });
  const today = arrangeCards(SEND, null, t, stage());
  const on = arrangeCards(SEND, null, t, stage(), undefined, ON);
  assertEquals(today.length, 3);
  assertEquals(tasksOf(today).includes("帶張力"), true);
  assertEquals(tasksOf(on), ["接住", "接住", "接住"]);
});

Deno.test("arrangeCards：開了、她在玩（調侃、試探、大笑收尾，或標到 B19、B24、B25）——跟今天一字不差", () => {
  const cases: Partial<ReadTags>[] = [
    ...JOKE_GATE_MOVES.map((herMove) => ({ herMove })),
    ...JOKE_GATE_ENTRIES.map((id): Partial<ReadTags> => ({
      herMove: "問他的事",
      hisStatedFacts: ["他說過他是工程師"],
      matchedEntries: [id],
    })),
  ];
  for (const overrides of cases) {
    const t = tags(overrides);
    const label = JSON.stringify(overrides);
    assertEquals(
      arrangeCards(SEND, null, t, stage(), undefined, ON),
      arrangeCards(SEND, null, t, stage()),
      label,
    );
  }
});

Deno.test("arrangeCards：開了、已經不排帶張力的局面（B43–B46、已經交往、她撒嬌示愛）——照今天換成接住，張數不變", () => {
  const cases: [Partial<ReadTags>, Partial<TwoStageTags>][] = [
    [{ matchedEntries: ["B43"] }, {}],
    [{ matchedEntries: ["B46"] }, {}],
    [{}, { establishedCouple: true }],
    [{}, { herAffection: true }],
  ];
  for (const [overrides, two] of cases) {
    const t = tags(overrides);
    const label = JSON.stringify([overrides, two]);
    const today = arrangeCards(SEND, null, t, stage(two));
    assertEquals(
      arrangeCards(SEND, null, t, stage(two), undefined, ON),
      today,
      label,
    );
    assertEquals(tasksOf(today).includes("帶張力"), false, label);
  }
});

Deno.test("arrangeCards：開了、本來就沒有帶張力的局面（黃燈、紅燈、她心情差、喝醉或深夜、詐騙換地方）——跟今天一字不差", () => {
  const cases: [Partial<ReadTags>, string | null][] = [
    [{ light: "yellow", replyWillingness: "medium" }, null],
    [{ light: "red" }, null],
    [{ herMoodBad: true }, null],
    [{ drunkOrLateNight: true }, null],
    [{ matchedEntries: ["B47"] }, "換地方"],
  ];
  for (const [overrides, push] of cases) {
    const t = tags(overrides);
    const label = JSON.stringify(overrides);
    assertEquals(
      arrangeCards(SEND, push as never, t, stage(), undefined, ON),
      arrangeCards(SEND, push as never, t, stage()),
      label,
    );
  }
});

Deno.test("arrangeCards：兩段式沒開（沒有讀局面四欄）時開了也沒作用", () => {
  for (const move of ["生活", "問他意見"] as const) {
    const t = tags({ herMove: move, hisStatedFacts: ["他說過他是工程師"] });
    assertEquals(
      arrangeCards(SEND, null, t, undefined, undefined, ON),
      arrangeCards(SEND, null, t),
      move,
    );
  }
});

function plan(
  options: Record<string, unknown>,
  t: ReadTags = tags(),
  turns = SHORT,
  two: TwoStageTags = stage(),
) {
  return planTurn(turns, t, NO_SAFETY_HITS, undefined, two, options);
}

Deno.test("planTurn：沒開（沒給或 false）整份計畫跟今天一模一樣", () => {
  for (const base of [{}, { directions: true, awkwardFix: true }]) {
    const today = plan(base);
    assertEquals(plan({ ...base, jokeGate: false }), today);
  }
});

Deno.test("planTurn：開了、她在分享生活——沒有帶張力、少一張；決定、判讀、條目、訊號都不變", () => {
  const today = plan({});
  const on = plan(ON);
  assertEquals(tasksOf(today.specs), ["接住", "帶張力", "接住", "接住"]);
  assertEquals(tasksOf(on.specs), ["接住", "接住", "接住"]);
  assertEquals({ ...on, specs: [] }, { ...today, specs: [] });
});

Deno.test("planTurn：開了、聊開了有種子——種子照排第一張，只少帶張力那一格", () => {
  const today = plan({}, tags(), LONG);
  const on = plan(ON, tags(), LONG);
  assertEquals(tasksOf(today.specs), [
    "推進(種子)",
    "接住",
    "帶張力",
    "接住",
  ]);
  assertEquals(tasksOf(on.specs), ["推進(種子)", "接住", "接住"]);
});

Deno.test("planTurn：開了、她在虧他——整份計畫跟今天一模一樣", () => {
  const teasing = tags({ herMove: "調侃" });
  assertEquals(plan(ON, teasing), plan({}, teasing));
  assertEquals(
    plan({ ...ON, directions: true, awkwardFix: true }, teasing),
    plan({ directions: true, awkwardFix: true }, teasing),
  );
});

Deno.test("planTurn：開了、走向也開——帶張力那一格不出，再照走向的規則排；最少 3 張", () => {
  const base = { directions: true, awkwardFix: true };
  const many = stage({
    worthyLines: [
      { line: 1, label: "陶藝課", kind: "其他" },
      { line: 2, label: "像碗", kind: "情感" },
    ],
  });
  for (
    const [t, two] of [
      [tags(), stage()],
      [tags({ worthyBallCount: 2 }), many],
      [tags({ herMove: "問他意見" }), stage()],
    ] as const
  ) {
    const today = plan(base, t, SHORT, two);
    const on = plan({ ...base, ...ON }, t, SHORT, two);
    const label = JSON.stringify([t.herMove, two.worthyLines.length]);
    assertEquals(tasksOf(today.specs).includes("帶張力"), true, label);
    assertEquals(tasksOf(on.specs).includes("帶張力"), false, label);
    assertEquals(on.specs.length >= 3, true, label);
    assertEquals(on.specs.length <= today.specs.length, true, label);
    // 走向只排在接住上，跟今天一樣；帶張力那一格不在了，不會變成別的任務。
    assertEquals(
      shape(on.specs).every((s) =>
        s.startsWith("接住") || s.startsWith("推進")
      ),
      true,
      label,
    );
  }
});
