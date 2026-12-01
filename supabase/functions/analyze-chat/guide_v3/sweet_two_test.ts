// 撒嬌只出兩張（開關 ANALYZE_GUIDE_V3_SWEET_TWO；#127 規格第 4 節「刀 3a」，Bruce 2026-12-01「照規格的預設」）的純函式測試：甜話短回
// 成立、她心情不差、沒有推進時只出 2 張——甜話短回那張，加一張接住、走向「停在這」回她同樣的感受。她心情差又撒嬌、有推進、甜話短回
// 沒開或不成立時跟今天一樣。沒開時一字不差。對話全部新寫。從正式入口走的在 phase3_flags_handler_test.ts。
import { assertEquals } from "jsr:@std/assert@1";
import { planTurn } from "./plan.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import { arrangeSweetShort, type CardSpec } from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { latestHerMessages, toTurns } from "./turns.ts";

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

/// 已經在交往、他只傳過一則（不會排種子）：她先撒嬌一句很短的甜話，再說會議開到頭昏。
const MIXED = toTurns([
  { isFromMe: true, content: "下班了嗎" },
  { isFromMe: false, content: "想你🥺" },
  { isFromMe: false, content: "今天會議開到頭昏" },
]);
/// 同一段，她最新這一輪只有那句甜話。
const SWEET_ONLY = toTurns([
  { isFromMe: true, content: "下班了嗎" },
  { isFromMe: false, content: "想你🥺" },
]);

function stage(overrides: Partial<TwoStageTags> = {}): TwoStageTags {
  return {
    establishedCouple: true,
    herAffection: true,
    herHappyShare: false,
    worthyLines: [
      { line: 1, label: "想他", kind: "撒嬌" },
      { line: 2, label: "會議", kind: "其他" },
    ],
    ...overrides,
  };
}
const SWEET_STAGE = stage({
  worthyLines: [{ line: 1, label: "想他", kind: "撒嬌" }],
});

const SWEET = { sweetShort: true } as const;
const TWO = { sweetShort: true, sweetTwo: true } as const;
const DIRECTED = { directions: true, awkwardFix: true } as const;

function plan(
  options: Record<string, unknown>,
  turns = MIXED,
  t: ReadTags = tags(),
  two: TwoStageTags = stage(),
) {
  return planTurn(turns, t, NO_SAFETY_HITS, undefined, two, options);
}

const brief = (s: CardSpec) => ({
  task: s.task,
  line: s.answer?.main.line,
  extra: s.answer?.extra?.line,
  sweetShort: s.sweetShort === true,
  direction: s.direction,
  sameFeeling: s.sameFeeling === true,
  questionBudget: s.questionBudget,
  push: s.push,
});

/// 開了之後的兩張：第一張是甜話短回（回那句甜話、帶短回的指示），第二張是接住、走向「停在這」、也回那句甜話、不問問題。
const TWO_CARDS: ReturnType<typeof brief>[] = [
  {
    task: "接住",
    line: 1,
    extra: undefined,
    sweetShort: true,
    direction: undefined,
    sameFeeling: false,
    questionBudget: 1,
    push: null,
  },
  {
    task: "接住",
    line: 1,
    extra: undefined,
    sweetShort: false,
    direction: "停在這",
    sameFeeling: true,
    questionBudget: 0,
    push: null,
  },
];

Deno.test("arrangeSweetShort：沒開（沒給、空的、false）跟今天一字不差", () => {
  const today = plan(SWEET);
  const specs = plan({}).specs;
  const herLatest = latestHerMessages(MIXED);
  assertEquals(
    arrangeSweetShort(specs, stage(), herLatest),
    arrangeSweetShort(specs, stage(), herLatest, {}),
  );
  assertEquals(
    arrangeSweetShort(specs, stage(), herLatest, { two: false }),
    arrangeSweetShort(specs, stage(), herLatest),
  );
  assertEquals(plan({ ...SWEET, sweetTwo: false }), today);
});

Deno.test("planTurn：甜話短回成立、她還說了別的——沒開是一張回甜話、其他卡回她別的話；開了只出兩張：甜話短回，加一張接住「停在這」", () => {
  const today = plan(SWEET);
  assertEquals(today.specs.filter((s) => s.sweetShort === true).length, 1);
  assertEquals(today.specs.length > 2, true);
  assertEquals(
    today.specs.filter((s) => s.sweetShort !== true).every((s) =>
      s.answer?.main.line === 2
    ),
    true,
  );
  const on = plan(TWO);
  assertEquals(on.specs.map(brief), TWO_CARDS);
  // 只換了卡：決定、判讀、條目、訊號都不變。
  assertEquals({ ...on, specs: [] }, { ...today, specs: [] });
});

Deno.test("planTurn：她只傳了那句甜話——沒開是三張都短回；開了也是兩張：甜話短回，加一張接住「停在這」", () => {
  const today = plan(
    SWEET,
    SWEET_ONLY,
    tags({ worthyBallCount: 1 }),
    SWEET_STAGE,
  );
  assertEquals(today.specs.length, 3);
  assertEquals(today.specs.every((s) => s.sweetShort === true), true);
  const on = plan(TWO, SWEET_ONLY, tags({ worthyBallCount: 1 }), SWEET_STAGE);
  assertEquals(on.specs.map(brief), TWO_CARDS);
});

Deno.test("planTurn：走向也開——還是兩張，第二張的走向「停在這」原樣留著（走向不換、不補張數）", () => {
  for (
    const [turns, t, two] of [
      [MIXED, tags(), stage()],
      [SWEET_ONLY, tags({ worthyBallCount: 1 }), SWEET_STAGE],
    ] as const
  ) {
    const on = plan({ ...DIRECTED, ...TWO }, turns, t, two);
    assertEquals(on.specs.map(brief), TWO_CARDS);
  }
});

Deno.test("planTurn：她心情差又撒嬌（照今天三張，Bruce 11/23 裁決）、有推進（她答應見面）——開了跟今天一模一樣", () => {
  const cases: [Partial<ReadTags>][] = [
    [{ herMoodBad: true }],
    [{ inviteReadiness: "明確答應" }],
    [{ inviteReadiness: "含糊答應" }],
  ];
  for (const [overrides] of cases) {
    const t = tags(overrides);
    const label = JSON.stringify(overrides);
    assertEquals(plan(TWO, MIXED, t), plan(SWEET, MIXED, t), label);
    assertEquals(
      plan({ ...DIRECTED, ...TWO }, MIXED, t),
      plan({ ...DIRECTED, ...SWEET }, MIXED, t),
      label,
    );
  }
});

Deno.test("planTurn：甜話短回沒開、或不成立（她沒撒嬌、甜話太長、她先問了他）——開了跟今天一模一樣", () => {
  // 甜話短回沒開：只開撒嬌只出兩張沒作用。
  assertEquals(plan({ sweetTwo: true }), plan({}));
  const notSweet: TwoStageTags[] = [
    stage({ herAffection: false }),
    stage({
      worthyLines: [
        { line: 1, label: "想他", kind: "情感" },
        { line: 2, label: "會議", kind: "其他" },
      ],
    }),
    stage({
      worthyLines: [
        { line: 2, label: "會議", kind: "問他" },
        { line: 1, label: "想他", kind: "撒嬌" },
      ],
    }),
  ];
  for (const two of notSweet) {
    const label = JSON.stringify(two.worthyLines);
    assertEquals(
      plan(TWO, MIXED, tags(), two),
      plan(SWEET, MIXED, tags(), two),
      label,
    );
  }
  // 甜話太長（超過 6 個字）。
  const long = toTurns([
    { isFromMe: true, content: "下班了嗎" },
    { isFromMe: false, content: "好想你喔今天一直想到你" },
    { isFromMe: false, content: "今天會議開到頭昏" },
  ]);
  assertEquals(plan(TWO, long), plan(SWEET, long));
});
