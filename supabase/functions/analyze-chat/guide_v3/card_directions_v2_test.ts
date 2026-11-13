// 走向第二版（開關 ANALYZE_GUIDE_V3_DIRECTIONS_V2；Bruce 2026-11-11 在 PR #121 裁決；白話規格
// docs/plans/2026-11-11-reply-card-natural-directions-spec.md 第 2.6、4 節、工程說明第 4.6、3–7 節）：兩個判斷的每一列與先後、
// 第 5 輪改成的五種接法什麼時候出、排法骨架（第一張不動、同一種最多一張、不夠分從後面拿、最少 3 張）、接法句只講回應方向。
// Bruce 2026-11-13 對齊題之後（說明書 v3.7、不排帶張力、B29 不留空格、一件事一則）的測試在 guide_v37_test.ts。
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  arrangeDirections,
  arrangeDirectionsV2,
  type Closeness,
  closenessOf,
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
  DIRECTION_TEXT_V2,
  DIRECTION_V2_WRITER_SENTINELS,
  DIRECTION_WRITER_SENTINELS,
  DIRECTIONS_V2_MIN_CARDS,
  directionText,
  type HerNeed,
  herNeedOf,
  isWay,
  KEEP_TALKING_V2_TEXT,
  occasionsOf,
  TECHNIQUE_WAYS,
  TWO_PEOPLE_GROUNDED_TEXT,
  WAY_LIGHT_PUSH_TEXT,
  WAY_TEXT,
} from "./card_directions.ts";
import { GUIDE_V3_SECTIONS } from "./guide_text.ts";
import { planTurn } from "./plan.ts";
import {
  NATURAL_FIRST_V2_WRITER_RULES,
  NATURAL_INVITE_LINE,
  POSTURE_V2_WRITER_SENTINELS,
  twoStageWriterSections,
} from "./two_stage_prompts.ts";
import {
  answerableLineCount,
  arrangeCards,
  assignAnswers,
  type CardSpec,
  DIRECTIONS_V2_MAX_CARDS,
} from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";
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

const HER = ["我週末都在家煮飯", "最近在研究滷肉", "還買了一個新的鍋"];
const THREE_LINES: TwoStageTags["worthyLines"] = [
  { line: 2, label: "滷肉", kind: "其他" },
  { line: 1, label: "煮飯", kind: "其他" },
  { line: 3, label: "新鍋", kind: "其他" },
];
/// 她最想聽他回的那句是在問他。
const ASK_LINES: TwoStageTags["worthyLines"] = [
  { line: 2, label: "問他", kind: "問他" },
  { line: 1, label: "煮飯", kind: "其他" },
  { line: 3, label: "新鍋", kind: "其他" },
];

function stage(
  worthyLines: TwoStageTags["worthyLines"] = THREE_LINES,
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

/// 跟 plan.ts 一樣的順序：照有字的句數排卡、指定回哪則，再用第二版排方向。need、closeness 沒給就照程式算（closeness 用
/// herTurns 3）。
function run(
  t: ReadTags,
  opts: {
    readonly push?: Parameters<typeof arrangeCards>[1];
    readonly two?: TwoStageTags;
    readonly need?: HerNeed;
    readonly closeness?: Closeness;
  } = {},
) {
  const push = opts.push ?? null;
  const two = opts.two ?? stage();
  const specs = arrangeCards(
    { kind: "send" },
    push,
    t,
    two,
    answerableLineCount(two.worthyLines, HER),
    // 第二版不排帶張力、標到 B29 不留空格（plan.ts 也這樣給）。
    { directionsV2: true },
  );
  const answers = assignAnswers(specs.length, two.worthyLines, HER);
  const base = specs.map((s, i) => {
    const answer = answers[i];
    return answer ? { ...s, answer } : s;
  });
  const need = opts.need ?? herNeedOf(t, two, 0);
  const closeness = opts.closeness ??
    closenessOf(need, t, two, push, 3);
  return {
    base,
    need,
    closeness,
    ...arrangeDirectionsV2(base, t, push, two, HER, { need, closeness }),
  };
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) => `${s.task}:${s.direction ?? "-"}`);
const directions = (specs: readonly CardSpec[]) =>
  specs.flatMap((s) => (s.direction ? [s.direction] : []));

// ---------------------------------------------------------------------------
// 第一步：她這輪在做什麼（白話規格第 4.1 節）

Deno.test("她在做什麼：每一列各一個例子", () => {
  const cases: [Partial<ReadTags>, Partial<TwoStageTags>, number, HerNeed][] = [
    [{ herMoodBad: true }, {}, 0, "被理解"],
    [{ drunkOrLateNight: true, herMove: "情緒" }, {}, 0, "被理解"],
    [{ light: "yellow" }, {}, 0, "回得比較短"],
    [{ retreating: true }, {}, 0, "回得比較短"],
    [{ herMove: "煞車" }, {}, 0, "回得比較短"],
    [{ replyWillingness: "low" }, {}, 0, "回得比較短"],
    [{ drunkOrLateNight: true }, {}, 0, "回得比較短"],
    [{}, {}, 2, "回得比較短"],
    [{ matchedEntries: ["B34"] }, {}, 0, "回得比較短"],
    [{ herMove: "開窗" }, {}, 0, "想一起做事"],
    [{ matchedEntries: ["B41"] }, {}, 0, "想一起做事"],
    [{ inviteReadiness: "明確答應" }, {}, 0, "想一起做事"],
    [{ inviteReadiness: "她取消了" }, {}, 0, "想一起做事"],
    [{}, { herAffection: true }, 0, "在表現好感"],
    [{ matchedEntries: ["B04"] }, {}, 0, "在表現好感"],
    [{ matchedEntries: ["B44"] }, {}, 0, "在表現好感"],
    [{ matchedEntries: ["B46"] }, {}, 0, "在表現好感"],
    [{ herMove: "問他的事" }, {}, 0, "想多了解你"],
    [{ herMove: "問他意見" }, {}, 0, "想多了解你"],
    [{ herMove: "認真問" }, {}, 0, "想多了解你"],
    [{ matchedEntries: ["B45"] }, {}, 0, "想多了解你"],
    [{ matchedEntries: ["B29"] }, {}, 0, "想多了解你"],
    [{ herMove: "調侃" }, {}, 0, "在開玩笑"],
    [{ herMove: "試探" }, {}, 0, "在開玩笑"],
    [{ herMove: "大笑收尾" }, {}, 0, "在開玩笑"],
    [{ matchedEntries: ["B25"] }, {}, 0, "在開玩笑"],
    [{ matchedEntries: ["B19"] }, {}, 0, "在開玩笑"],
    [{ matchedEntries: ["B24"] }, {}, 0, "在開玩笑"],
    [{ herMove: "生活" }, {}, 0, "在分享"],
    [{ herMove: "高點" }, {}, 0, "在分享"],
  ];
  for (const [t, two, streak, want] of cases) {
    assertEquals(
      herNeedOf(tags(t), stage(THREE_LINES, two), streak),
      want,
      JSON.stringify([t, two, streak]),
    );
  }
});

Deno.test("她在做什麼的先後：心情差蓋過好感、回得短蓋過開玩笑與好感、很會撩算開玩笑不算想多了解你", () => {
  assertEquals(
    herNeedOf(
      tags({ herMoodBad: true }),
      stage(THREE_LINES, { herAffection: true }),
      0,
    ),
    "被理解",
  );
  assertEquals(
    herNeedOf(tags({ light: "yellow", herMove: "調侃" }), stage(), 0),
    "回得比較短",
  );
  assertEquals(
    herNeedOf(
      tags({ light: "yellow" }),
      stage(THREE_LINES, { herAffection: true }),
      0,
    ),
    "回得比較短",
  );
  // 她問「你是不是很會撩」（B24）時讀局面多半標問他的事：算開玩笑。
  assertEquals(
    herNeedOf(
      tags({ herMove: "問他的事", matchedEntries: ["B24"] }),
      stage(),
      0,
    ),
    "在開玩笑",
  );
  // 她問「那我有加分嗎」（B44）也是在問他：算表現好感。
  assertEquals(
    herNeedOf(
      tags({ herMove: "問他的事", matchedEntries: ["B44"] }),
      stage(),
      0,
    ),
    "在表現好感",
  );
  // 開窗蓋過好感。
  assertEquals(
    herNeedOf(
      tags({ herMove: "開窗" }),
      stage(THREE_LINES, { herAffection: true }),
      0,
    ),
    "想一起做事",
  );
  // 條目編號前後有空白照樣認得。
  assertEquals(
    herNeedOf(tags({ matchedEntries: [" B45 "] }), stage(), 0),
    "想多了解你",
  );
});

// ---------------------------------------------------------------------------
// 第二步：最多可以靠多近（白話規格第 4.2 節）

Deno.test("最多可以靠多近：四層各一個例子，推進到具體邀約算第 3 層", () => {
  const t = tags();
  const two = stage();
  assertEquals(closenessOf("被理解", t, two, null, 5), 0);
  assertEquals(closenessOf("回得比較短", t, two, null, 5), 0);
  assertEquals(closenessOf("在分享", t, two, null, 2), 1);
  assertEquals(closenessOf("在分享", t, two, null, 3), 2);
  assertEquals(closenessOf("在分享", tags({ risk: true }), two, null, 3), 1);
  assertEquals(
    closenessOf("在分享", tags({ replyWillingness: "medium" }), two, null, 3),
    1,
  );
  assertEquals(closenessOf("在表現好感", t, two, null, 1), 3);
  assertEquals(closenessOf("想一起做事", t, two, null, 1), 3);
  assertEquals(
    closenessOf(
      "在分享",
      t,
      stage(THREE_LINES, { establishedCouple: true }),
      null,
      1,
    ),
    3,
  );
  assertEquals(closenessOf("在分享", t, two, "具體邀約", 1), 3);
  assertEquals(closenessOf("在分享", t, two, "種子", 1), 1);
});

// ---------------------------------------------------------------------------
// 第三步：先出一般的回法，帶技巧的整組最多一張、有時機才出（Bruce 2026-11-13 第 1、2 題 A；白話規格第 2.8 節、
// 工程說明第 4.8 節）。五種接法的由來見第 2.6 節、工程說明第 4.6 節。

/// 她只傳了一句（沒有別的句子可以接）。
const ONE_LINE: TwoStageTags["worthyLines"] = [
  { line: 1, label: "一句", kind: "其他" },
];

const techniques = (specs: readonly CardSpec[]) =>
  directions(specs).filter((d) => TECHNIQUE_WAYS.includes(d));

Deno.test("在分享、沒有時機：第一張不動、不排帶張力；一組最多 3 張，第二張起是自然接話、順著事情反應，沒有帶技巧的", () => {
  const { base, specs, stats } = run(tags(), { closeness: 1 });
  assertEquals(specs[0], base[0]);
  assertEquals(base.map((s) => s.task), Array(3).fill("接住"));
  // 今天同一個局面有 5 張，第二張是帶張力。
  const today = arrangeCards({ kind: "send" }, null, tags(), stage(), 3);
  assertEquals(today.length, 5);
  assertEquals(today[1].task, "帶張力");
  assertEquals(directions(specs), ["自然接話", "順著反應"]);
  assertEquals(techniques(specs), []);
  assertEquals(specs.length, 3);
  assertEquals(stats?.dropped, 0);
  assertEquals(stats?.herNeed, "在分享");
  assertEquals(stats?.closeness, 1);
  assertEquals(stats?.used, directions(specs));
  // 她只傳了一句也一樣排得滿（這兩種不用她有別的句子）。
  const one = run(tags(), { two: stage(ONE_LINE) });
  assertEquals(directions(one.specs), ["自然接話", "順著反應"]);
  // 已經在交往、她開心分享：照一般的回法，不另外換上那張共鳴。
  for (
    const two of [
      stage(THREE_LINES, { establishedCouple: true }),
      stage(THREE_LINES, { herHappyShare: true }),
    ]
  ) {
    const out = run(tags(), { two });
    assertEquals(out.specs.some((s) => s.task !== "接住"), false);
    assertEquals(out.specs.some((s) => s.note === "happy_share"), false);
    assertEquals(directions(out.specs), ["自然接話", "順著反應"]);
  }
  // 今天她開心分享時第二張是那張共鳴。
  assertEquals(
    arrangeCards(
      { kind: "send" },
      null,
      tags(),
      stage(THREE_LINES, { herHappyShare: true }),
      3,
    )[1].note,
    "happy_share",
  );
});

Deno.test("時機：她先開玩笑看她的動作（調侃、試探、大笑收尾）與 B19、B24、B25；她先示好看撒嬌示愛與 B04、B46；B44 兩邊都不算", () => {
  const of = (t: Partial<ReadTags>, two: Partial<TwoStageTags> = {}) =>
    occasionsOf(tags(t), stage(THREE_LINES, two));
  assertEquals(of({}), { joking: false, affection: false });
  for (const herMove of ["調侃", "試探", "大笑收尾"] as const) {
    assertEquals(of({ herMove }).joking, true, herMove);
  }
  for (const id of ["B19", "B24", "B25"]) {
    assertEquals(of({ matchedEntries: [` ${id} `] }).joking, true, id);
  }
  assertEquals(of({}, { herAffection: true }).affection, true);
  for (const id of ["B04", "B46"]) {
    assertEquals(of({ matchedEntries: [id] }).affection, true, id);
  }
  // B44 同一條包含「你覺得我是怎樣的人」（認真問）；她是在玩的時候靠讀局面標調侃或試探。
  assertEquals(of({ matchedEntries: ["B44"] }), {
    joking: false,
    affection: false,
  });
  assertEquals(of({ herMove: "問他的事" }), {
    joking: false,
    affection: false,
  });
  // 兩個可以同時成立。
  assertEquals(of({ herMove: "調侃", matchedEntries: ["B04"] }), {
    joking: true,
    affection: true,
  });
});

Deno.test("帶技巧的接法整組最多一張、排在最後一張、前面是一般的回法；沒有時機就不出", () => {
  assertEquals(TECHNIQUE_WAYS, ["幽默調皮", "分享感受"]);
  // 她先開玩笑：最後一張是幽默調皮，前面先順著事情反應（這時反問她容易變成盤問）。
  const tease = run(tags({ herMove: "調侃" }));
  assertEquals(tease.need, "在開玩笑");
  assertEquals(shape(tease.specs), [
    "接住:-",
    "接住:順著反應",
    "接住:幽默調皮",
  ]);
  // 她沒在問他：不加先答。
  assertEquals(tease.specs.some((s) => s.directionAnswerFirst === true), false);
  // 她只傳了一句玩笑也一樣。
  assertEquals(
    directions(run(tags({ herMove: "調侃" }), { two: stage(ONE_LINE) }).specs),
    ["順著反應", "幽默調皮"],
  );
  // 她邊問邊鬧（「你是不是在撩我」B24）：兩張都先回答她問的。
  const flirtAsk = run(
    tags({ herMove: "問他的事", matchedEntries: ["B24"] }),
    { two: stage(ASK_LINES) },
  );
  assertEquals(directions(flirtAsk.specs), ["順著反應", "幽默調皮"]);
  for (const spec of flirtAsk.specs.filter((s) => s.direction)) {
    assertEquals(spec.directionAnswerFirst, true, spec.direction);
  }
  // 她先示好、而且有問他：最後一張是分享自己的感受（接在答案後面）。
  const praisedAsk = run(
    tags({ herMove: "問他的事", matchedEntries: ["B04"] }),
    { two: stage(ASK_LINES) },
  );
  assertEquals(directions(praisedAsk.specs), ["輕鬆自信", "分享感受"]);
  assertEquals(
    praisedAsk.specs.find((s) => s.direction === "分享感受")
      ?.directionAnswerFirst,
    true,
  );
  // 各種局面排出來的每一組：帶技巧的不超過一張，有的話一定是最後一張有方向的卡。
  for (
    const out of [
      run(tags()),
      run(tags({ matchedEntries: ["B04"] })),
      run(tags({ matchedEntries: ["B44"], herMove: "問他的事" }), {
        two: stage(ASK_LINES),
      }),
      run(tags({ matchedEntries: ["B44"], herMove: "試探" }), {
        two: stage(ASK_LINES),
      }),
      tease,
      flirtAsk,
      praisedAsk,
      run(tags({ herMove: "調侃", matchedEntries: ["B04"] })),
      run(tags({ herMove: "問他的事", hisStatedFacts: ["最近常加班"] }), {
        two: stage(ASK_LINES),
      }),
      run(tags({ herMove: "開窗" }), { push: "具體邀約" }),
      run(tags(), { two: stage(THREE_LINES, { herAffection: true }) }),
      run(tags({ herMove: "大笑收尾" })),
    ]
  ) {
    const used = techniques(out.specs);
    assert(used.length <= 1, JSON.stringify(shape(out.specs)));
    if (used.length === 1) {
      assertEquals(directions(out.specs).at(-1), used[0]);
    }
    assert(out.specs.length <= 3, JSON.stringify(shape(out.specs)));
    assert(out.specs.length >= 2, JSON.stringify(shape(out.specs)));
  }
});

Deno.test("幽默調皮要她先開玩笑：她只是在分享、在問他、在約時不排；她對自己的投入不好意思（B46）就算在鬧也不排", () => {
  for (
    const out of [
      run(tags()),
      run(tags({ herMove: "高點" })),
      run(tags({ herMove: "問他的事" }), { two: stage(ASK_LINES) }),
      run(tags({ matchedEntries: ["B04"] })),
      run(tags({ herMove: "開窗" }), { push: "具體邀約" }),
      run(tags({ herMove: "調侃", matchedEntries: ["B46"] })),
    ]
  ) {
    assertEquals(
      directions(out.specs).includes("幽默調皮"),
      false,
      JSON.stringify(shape(out.specs)),
    );
  }
  // 她問「有沒有加分」（B44）：讀局面標試探才算她在玩；標成問他的事時照一般的回法。
  assertEquals(
    directions(
      run(tags({ matchedEntries: ["B44"], herMove: "試探" }), {
        two: stage(ASK_LINES),
      }).specs,
    ),
    ["順著反應", "幽默調皮"],
  );
  assertEquals(
    directions(
      run(tags({ matchedEntries: ["B44"], herMove: "問他的事" }), {
        two: stage(ASK_LINES),
      }).specs,
    ),
    ["輕鬆自信", "自然接話"],
  );
});

Deno.test("分享自己的感受要她先示好、而且她有問他；她沒問時回她好感交給第一張，也不排會追問的自然接話與順著事情反應，寧可少一張", () => {
  // 她對自己的投入不好意思、用問的（「我是不是講太多了」）：順著她講的內容聊，最後一張說感受；不排輕鬆自信。
  const shyAsking = run(
    tags({ herMove: "問他的事", matchedEntries: ["B46"] }),
    { two: stage(ASK_LINES) },
  );
  assertEquals(shyAsking.need, "在表現好感");
  assertEquals(directions(shyAsking.specs), ["自然接話", "分享感受"]);
  // 同樣不好意思、沒有問他（「我平常不太會跟網友聊這麼多」）：只剩回她另一句，2 張。
  const shy = run(tags({ matchedEntries: ["B46"] }));
  assertEquals(shape(shy.specs), ["接住:-", "接住:接另一則"]);
  assertEquals(shy.stats?.dropped, 1);
  // 她撒嬌示愛、沒問他：一樣。
  const affection = run(tags(), {
    two: stage(THREE_LINES, { herAffection: true }),
  });
  assertEquals(shape(affection.specs), ["接住:-", "接住:接另一則"]);
  // 她只傳了那一句好感：沒有別的句子可以接，第二張是另一張接住（不掛接法），不重複、不硬湊第三張。
  const only = run(tags(), {
    two: stage(ONE_LINE, { herAffection: true }),
  });
  assertEquals(shape(only.specs), ["接住:-", "接住:-"]);
  assertEquals(only.stats?.dropped, 1);
  assertEquals(only.stats?.repeated, 0);
  // 沒有時機（她只是問他的事）：不排分享感受。
  assertEquals(
    directions(
      run(tags({ herMove: "問他的事" }), { two: stage(ASK_LINES) }).specs,
    ).includes("分享感受"),
    false,
  );
});

Deno.test("輕鬆自信只在她認真講到他時排（誇他、問他），排在一般的回法最前面；她在開玩笑、只是在分享、在約、對自己的投入不好意思時不排", () => {
  // 她問他的事（讀局面標成認真問、問他意見時也一樣）：先輕鬆自信、再自然接話，都先回答她問的。
  for (const herMove of ["認真問", "問他的事", "問他意見"] as const) {
    const { specs, need } = run(tags({ herMove }), { two: stage(ASK_LINES) });
    assertEquals(need, "想多了解你", herMove);
    assertEquals(directions(specs), ["輕鬆自信", "自然接話"], herMove);
    for (const spec of specs.filter((s) => s.direction)) {
      assertEquals(spec.directionAnswerFirst, true, herMove);
    }
  }
  for (const id of ["B29", "B45"]) {
    assertEquals(
      directions(
        run(tags({ herMove: "問他的事", matchedEntries: [id] }), {
          two: stage(ASK_LINES),
        }).specs,
      )[0],
      "輕鬆自信",
      id,
    );
  }
  // 她誇他、沒問他：輕鬆自信，再回她另一句（這時不排自然接話、順著事情反應）。
  assertEquals(
    directions(run(tags({ matchedEntries: ["B04"] })).specs),
    ["輕鬆自信", "接另一則"],
  );
  // 她誇他、同時對自己的投入不好意思：照排。
  assertEquals(
    directions(run(tags({ matchedEntries: ["B04", "B46"] })).specs)[0],
    "輕鬆自信",
  );
  for (
    const out of [
      run(tags()),
      run(tags({ herMove: "開窗" }), { push: "具體邀約" }),
      run(tags({ herMove: "調侃" })),
      run(tags({ herMove: "調侃", matchedEntries: ["B04"] })),
      run(tags({ herMove: "問他的事", matchedEntries: ["B24"] }), {
        two: stage(ASK_LINES),
      }),
      run(tags({ matchedEntries: ["B46"] })),
      run(tags({ herMove: "問他的事", matchedEntries: ["B46"] }), {
        two: stage(ASK_LINES),
      }),
    ]
  ) {
    assertEquals(
      directions(out.specs).includes("輕鬆自信"),
      false,
      JSON.stringify(shape(out.specs)),
    );
  }
});

Deno.test("她給了機會：推進那張就是這組帶技巧的那一張，不另外排幽默調皮或分享感受；輕微推進不再排", () => {
  const open = run(tags({ herMove: "開窗" }), { push: "具體邀約" });
  assertEquals(open.need, "想一起做事");
  assertEquals(shape(open.specs), ["推進:-", "接住:-", "接住:自然接話"]);
  const agreed = run(tags({ inviteReadiness: "明確答應" }), { push: "說定" });
  assertEquals(shape(agreed.specs), ["推進:-", "接住:-", "接住:自然接話"]);
  // 她邊開玩笑邊答應：有推進那張，不排幽默調皮。
  const joking = run(
    tags({ herMove: "調侃", inviteReadiness: "明確答應" }),
    { push: "說定" },
  );
  assertEquals(techniques(joking.specs), []);
  // 她直接問他：第一張先接住，推進放後面（今天的排法），最後一張照一般的回法、先答。
  const asked = run(
    tags({ herMove: "問他的事", inviteReadiness: "含糊答應" }),
    { push: "具體邀約", two: stage(ASK_LINES) },
  );
  assertEquals(shape(asked.specs), ["接住:-", "推進:-", "接住:輕鬆自信"]);
  // 輕微推進：哪一種局面都不排（她示好、聊開了、她兩次把提案帶過都一樣）。
  for (
    const out of [
      run(tags(), { two: stage(THREE_LINES, { herAffection: true }) }),
      run(tags(), { closeness: 3 }),
      run(tags({ matchedEntries: ["B33"] }), { closeness: 2 }),
      run(tags({ matchedEntries: ["B46"] })),
    ]
  ) {
    assertEquals(directions(out.specs).includes("輕微推進"), false);
  }
});

Deno.test("心情差、回得比較短、深夜、煞車、非綠燈：照今天的走向，不排第二版的接法；一組最多 3 張，不夠分時少一張、不重複", () => {
  for (
    const t of [
      tags({ herMoodBad: true, herMove: "情緒" }),
      tags({ replyWillingness: "low" }),
      tags({ retreating: true }),
      tags({ matchedEntries: ["B34"] }),
      tags({ drunkOrLateNight: true }),
      tags({ herMove: "煞車" }),
      tags({ light: "yellow" }),
      tags({ light: "red" }),
      // 她在降溫時就算在鬧、在示好也不排帶技巧的。
      tags({ light: "yellow", herMove: "調侃" }),
      tags({ replyWillingness: "low", matchedEntries: ["B04"] }),
    ]
  ) {
    const v2 = run(t);
    assertEquals(directions(v2.specs).some(isWay), false, JSON.stringify(t));
    assertEquals(v2.specs.some((s) => s.task === "帶張力"), false);
    assert(v2.specs.length <= 3, JSON.stringify(t));
    assertEquals(v2.stats?.repeated ?? 0, 0, JSON.stringify(t));
  }
  // 心情差：照今天的三張共鳴；讓她繼續說那張換成第二版的寫法（不讓她二選一），今天的排法沒有這個記號。
  const bad = run(tags({ herMoodBad: true, herMove: "情緒" }));
  assertEquals(shape(bad.specs), [
    "共鳴:站她那邊",
    "共鳴:讓她繼續說",
    "共鳴:停在這",
  ]);
  assertEquals(bad.specs.map((s) => s.directionRevised ?? false), [
    false,
    true,
    false,
  ]);
  assertEquals(
    arrangeDirections(
      bad.base,
      tags({ herMoodBad: true, herMove: "情緒" }),
      null,
      stage(),
      HER,
    ).specs.some((s) => s.directionRevised),
    false,
  );
  // 黃燈、紅燈排得滿，跟今天同一份卡排出來的一樣。
  for (const t of [tags({ light: "yellow" }), tags({ light: "red" })]) {
    const v2 = run(t);
    const today = arrangeDirections(v2.base, t, null, stage(), HER);
    assertEquals(shape(v2.specs), shape(today.specs), JSON.stringify(t));
  }
  // 深夜、煞車只有一個走向：今天湊滿 3 張要重複那個走向，第二版少一張。
  for (
    const [t, want] of [
      [tags({ drunkOrLateNight: true }), ["共鳴:陪著她", "接住:-"]],
      [tags({ herMove: "煞車" }), ["接住:-", "接住:停在這"]],
    ] as const
  ) {
    const v2 = run(t);
    assertEquals(shape(v2.specs), [...want], JSON.stringify(t));
    const today = arrangeDirections(v2.base, t, null, stage(), HER);
    assertEquals(today.specs.length, 3, JSON.stringify(t));
    assertEquals(today.stats?.repeated, 1, JSON.stringify(t));
  }
});

Deno.test("大笑收尾（綠燈）：今天另外排一張帶張力讓他可以繼續玩；第二版不排帶張力，繼續玩的那張是最後一張的幽默調皮", () => {
  const t = tags({ herMove: "大笑收尾" });
  const today = arrangeCards({ kind: "send" }, null, t, stage(), 3);
  assertEquals(today.map((s) => s.task).slice(0, 2), ["收", "帶張力"]);
  const v2 = run(t);
  assertEquals(v2.base.map((s) => s.task), ["收", "接住", "接住"]);
  assertEquals(shape(v2.specs), ["收:-", "接住:-", "接住:幽默調皮"]);
  // 她大笑收尾、但已經答應邀約：第一張是推進，不再排幽默調皮，照今天回她另一句。
  const agreed = run(
    tags({ herMove: "大笑收尾", inviteReadiness: "明確答應" }),
    { push: "說定" },
  );
  assertEquals(shape(agreed.specs), ["推進:-", "接住:-", "接住:接另一則"]);
});

Deno.test("她只傳了甜話、三張都短回：第二版是短短接一下與分享自己的感受兩張（今天是短短接一下、說他的、兩個人）", () => {
  const sweet = (spec: CardSpec): CardSpec => ({ ...spec, sweetShort: true });
  const base: CardSpec[] = [0, 1, 2].map((angle) =>
    sweet({
      task: "接住",
      method: "只用反應",
      voice: "照他",
      questionBudget: 0,
      push: null,
      angle,
      answer: { main: { line: 1, with: [] } },
    })
  );
  const two = stage([{ line: 1, label: "撒嬌", kind: "其他" }], {
    herAffection: true,
  });
  const out = arrangeDirectionsV2(base, tags(), null, two, ["想你"], {
    need: "在表現好感",
    closeness: 3,
  });
  assertEquals(directions(out.specs), ["停在這", "分享感受"]);
  assertEquals(out.specs.length, 2);
  assertEquals(out.stats?.dropped, 1);
  for (const spec of out.specs) {
    assertEquals(spec.questionBudget, 0);
    assertEquals(spec.sweetShort, true);
    // 她沒在問他：不加先答。
    assertEquals(spec.directionAnswerFirst, undefined);
  }
  const today = arrangeDirections(base, tags(), null, two, ["想你"]);
  assertEquals(directions(today.specs), ["停在這", "說他的", "兩個人"]);
});

Deno.test("同一組同一種最多一張；一組 2–3 張；只有自然接話可以問一個；輕微推進、兩個人與原本 9 個方向不排", () => {
  assertEquals(DIRECTIONS_V2_MIN_CARDS, 2);
  assertEquals(DIRECTIONS_V2_MAX_CARDS, 3);
  for (
    const [t, two] of [
      [tags(), stage()],
      [tags(), stage(ONE_LINE)],
      [tags({ matchedEntries: ["B43"] }), stage()],
      [tags({ herMove: "高點" }), stage()],
      [tags({ herMove: "調侃" }), stage()],
      [tags({ matchedEntries: ["B31"] }), stage()],
      [tags({ matchedEntries: ["B46"] }), stage()],
      [tags({ herMove: "開窗" }), stage()],
      [tags(), stage(THREE_LINES, { establishedCouple: true })],
      [tags(), stage(THREE_LINES, { herAffection: true })],
      [
        tags({ herMove: "問他的事", matchedEntries: ["B45"] }),
        stage(ASK_LINES),
      ],
      [
        tags({ herMove: "問他的事", matchedEntries: ["B29"] }),
        stage(ASK_LINES),
      ],
      [
        tags({ herMove: "問他的事", hisStatedFacts: ["竹科上班", "週末爬山"] }),
        stage(ASK_LINES),
      ],
    ] as const
  ) {
    const label = JSON.stringify(t.matchedEntries) + t.herMove;
    const { specs, stats, base } = run(t, { two });
    const used = directions(specs);
    assert(used.length > 0, label);
    assertEquals(new Set(used).size, used.length, label);
    assert(specs.length >= 2 && specs.length <= 3, label);
    assert(base.length <= 3, label);
    assertEquals(stats?.dropped, base.length - specs.length, label);
    assertEquals(stats?.repeated, 0, label);
    for (const spec of specs.filter((s) => isWay(s.direction))) {
      assertEquals(
        spec.questionBudget,
        spec.direction === "自然接話" ? 1 : 0,
        `${label}/${spec.direction}`,
      );
    }
    for (
      const old of [...Object.keys(DIRECTION_TEXT_V2), "輕微推進", "兩個人"]
    ) {
      assertEquals(used.includes(old as never), false, old);
    }
  }
});

Deno.test("換地方、只有一張：不排（照今天）", () => {
  const one: CardSpec[] = [{
    task: "收",
    method: "只用反應",
    voice: "照他",
    questionBudget: 0,
    push: null,
    angle: 0,
  }];
  const out = arrangeDirectionsV2(one, tags(), null, stage(), HER, {
    need: "在分享",
    closeness: 1,
  });
  assertEquals(out.stats, null);
  assertEquals(out.specs, one);
  // 換地方的固定三張不動。
  const venue = run(tags({ matchedEntries: ["B47"] }), { push: "換地方" });
  assertEquals(venue.stats, null);
  assertEquals(shape(venue.specs), ["推進:-", "收:-", "推進:-"]);
});

// ---------------------------------------------------------------------------
// 接法句（Bruce 第 4.6 節：只講回應方向，不講技巧名稱、不放例句）

Deno.test("接法句：不放技巧名稱與例句；哨兵換成第二版的接法（含順著事情反應）、輕的輕微推進與第二版的兩個人，今天的哨兵不變；先答、輕的、今天的問下去照舊；第二版排到的兩個人換成有契機才連到我們的那一句", () => {
  const texts = [...Object.values(WAY_TEXT), WAY_LIGHT_PUSH_TEXT];
  for (const text of texts) {
    for (
      const word of [
        "推拉",
        "失格",
        "賦格",
        "評價權",
        "男女框架",
        "慢半步",
        "技巧",
        "例如",
        "「",
      ]
    ) {
      assertEquals(text.includes(word), false, `${text}：${word}`);
    }
    assert(DIRECTION_V2_WRITER_SENTINELS.includes(text), text);
    assertEquals(DIRECTION_WRITER_SENTINELS.includes(text), false, text);
  }
  assert(DIRECTION_V2_WRITER_SENTINELS.includes(TWO_PEOPLE_GROUNDED_TEXT));
  assert(DIRECTION_V2_WRITER_SENTINELS.includes(KEEP_TALKING_V2_TEXT));
  assertEquals(DIRECTION_V2_WRITER_SENTINELS.length, texts.length + 2);
  // 今天的走向哨兵：7 句方向句、先答再問、重複加註，共 9 句。
  assertEquals(DIRECTION_WRITER_SENTINELS.length, 9);
  // 兩個人：今天的走向照舊；第二版排到的（directionGrounded）換成 11/13 的那一句，不憑空造場景。
  assertEquals(
    directionText({ direction: "兩個人" }),
    DIRECTION_TEXT.兩個人,
  );
  assertEquals(
    directionText({ direction: "兩個人", directionGrounded: true }),
    TWO_PEOPLE_GROUNDED_TEXT,
  );
  for (
    const part of [
      "她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過",
      "不憑空造場景",
    ]
  ) {
    assert(TWO_PEOPLE_GROUNDED_TEXT.includes(part), part);
  }
  assertEquals(TWO_PEOPLE_GROUNDED_TEXT.includes("好笑的畫面"), false);
  // 讓她繼續說：今天的走向照舊（可以讓她選要他陪著罵還是聽她說）；第二版排到的（directionRevised）改成問她還沒講到的部分，
  // 不讓她二選一。
  assertEquals(
    directionText({ direction: "讓她繼續說" }),
    DIRECTION_TEXT.讓她繼續說,
  );
  assert(DIRECTION_TEXT.讓她繼續說.includes("讓她選要他陪著罵還是聽她說"));
  assertEquals(
    directionText({ direction: "讓她繼續說", directionRevised: true }),
    KEEP_TALKING_V2_TEXT,
  );
  assertEquals(
    KEEP_TALKING_V2_TEXT,
    "接住她之後問一句她還沒講到的部分，讓她想說就能接著說；不給建議",
  );
  assertEquals(KEEP_TALKING_V2_TEXT.includes("還是"), false);
  assertEquals(
    DIRECTION_WRITER_SENTINELS.includes(KEEP_TALKING_V2_TEXT),
    false,
  );
  // 其他今天的走向帶了這個記號也不換。
  assertEquals(
    directionText({ direction: "站她那邊", directionRevised: true }),
    DIRECTION_TEXT.站她那邊,
  );
  // 幽默調皮：順著她的玩笑接、笑點到了就停，沒有自然的玩笑就照常回。帶張力那張原本的玩笑界線放在寫卡的姿態段（整組都
  // 看得到），不只跟著這一種接法。
  assertEquals(
    WAY_TEXT.幽默調皮,
    "順著她的玩笑接一句：小小虧回去，或把她的說法誇張一下，笑點到了就停；用她講的事，不另外編角色或情境。想不到自然的玩笑就照常回",
  );
  // 順著事情反應：反應的對象是那件事（不寫「看法」：會寫成評語）。自然接話：照原本那一句（試過把要問什麼講清楚，卡片變長）。
  assertEquals(
    WAY_TEXT.順著反應,
    "挑她話裡的一個點，說他對那件事的反應，一句就好",
  );
  assertEquals(
    WAY_TEXT.自然接話,
    "順著她提到的東西自然聊下去，有真的想知道的才問一句；不加梗、不繞彎",
  );
  assertEquals(
    directionText({ direction: "順著反應", directionAnswerFirst: true }),
    `先回答她問的，再${WAY_TEXT.順著反應}`,
  );
  // 分享自己的感受的句子沒改（照 Bruce 第 2.6 節的定義），改的是什麼時候排。
  assertEquals(
    WAY_TEXT.分享感受,
    "說他聽到她這句的真實感受，一句就好；不評論她、不分析她的心情",
  );
  assertEquals(
    directionText({ direction: "輕微推進", directionLight: true }),
    WAY_LIGHT_PUSH_TEXT,
  );
  assertEquals(
    directionText({ direction: "輕鬆自信", directionAnswerFirst: true }),
    `先回答她問的，再${WAY_TEXT.輕鬆自信}`,
  );
  assertEquals(
    directionText({ direction: "問下去", directionAnswerFirst: true }),
    DIRECTION_TEXT_ANSWER_FIRST,
  );
  assertEquals(directionText({ direction: "停在這" }), DIRECTION_TEXT.停在這);
  assertEquals(directionText({ direction: "接另一則" }), null);
  assertEquals(directionText({}), null);
});

// ---------------------------------------------------------------------------
// 從 planTurn 走（真的 decideReply、arrangeCards、withAnswers）

Deno.test("planTurn：只開走向跟今天一樣；再開第二版才換成第二版的接法、一組最多 3 張、不自動排種子，紀錄多兩個判斷與用了哪些方向", () => {
  const turns = toTurns([
    { isFromMe: true, content: "週末在幹嘛" },
    { isFromMe: false, content: HER[0] },
    { isFromMe: true, content: "會煮什麼" },
    { isFromMe: false, content: HER[1] },
    { isFromMe: false, content: HER[2] },
  ]);
  const t = tags();
  const two = stage();
  const today = planTurn(turns, t, NO_SAFETY_HITS, undefined, two, {
    directions: true,
  });
  const onlyV2 = planTurn(turns, t, NO_SAFETY_HITS, undefined, two, {
    directionsV2: true,
  });
  const none = planTurn(turns, t, NO_SAFETY_HITS, undefined, two);
  // 第二版不能單獨開：沒開走向就跟都沒開一樣。
  assertEquals(onlyV2, none);
  const v2 = planTurn(turns, t, NO_SAFETY_HITS, undefined, two, {
    directions: true,
    directionsV2: true,
  });
  assertEquals(Object.keys(today.directionStats ?? {}), [
    "kinds",
    "dropped",
    "repeated",
  ]);
  assertEquals(v2.directionStats?.herNeed, "在分享");
  // 她回了 2 輪：第 1 層。
  assertEquals(v2.directionStats?.closeness, 1);
  assertEquals(v2.directionStats?.used, directions(v2.specs));
  assert(directions(v2.specs).length > 0);
  assert(directions(v2.specs).every(isWay), JSON.stringify(shape(v2.specs)));
  assertEquals(shape(v2.specs), ["接住:-", "接住:自然接話", "接住:順著反應"]);
  // 決定、判讀、條目都不變。
  assertEquals(v2.decision, today.decision);
  assertEquals(v2.judgment, today.judgment);
  assertEquals(v2.entries, today.entries);
  // 聊開了（兩邊各回了 2 輪）：今天自動排一張種子，第二版不排（Bruce 2026-11-13：只有她給了機會才出推進的卡）。
  assertEquals(today.push, "種子");
  assert(today.specs.some((s) => s.task === "推進"));
  assertEquals(v2.push, null);
  assertEquals(v2.specs.some((s) => s.task === "推進"), false);
  // 她給了機會：兩邊都排推進那張。
  const agreed = tags({ inviteReadiness: "明確答應" });
  const todayAgreed = planTurn(turns, agreed, NO_SAFETY_HITS, undefined, two, {
    directions: true,
  });
  const v2Agreed = planTurn(turns, agreed, NO_SAFETY_HITS, undefined, two, {
    directions: true,
    directionsV2: true,
  });
  assertEquals(todayAgreed.push, "說定");
  assertEquals(v2Agreed.push, "說定");
  assertEquals(shape(v2Agreed.specs), [
    "推進:-",
    "接住:-",
    "接住:自然接話",
  ]);
  // 已經在交往、她撒嬌：不記帳不承諾開著時種子本來就拿掉，兩邊一樣是沒有推進。
  const couple = stage(THREE_LINES, {
    establishedCouple: true,
    herAffection: true,
  });
  for (const directionsV2 of [false, true]) {
    assertEquals(
      planTurn(turns, t, NO_SAFETY_HITS, undefined, couple, {
        directions: true,
        directionsV2,
        noIou: true,
      }).push,
      null,
    );
  }
});

Deno.test("planTurn 寫卡瘦身開著：第二版也照 10/27 的決定把 B44 留給寫卡（11/13 直接改掉 B44 的寫法，不再另外藏）；條目照給進來的那一份", () => {
  const turns = toTurns([
    { isFromMe: true, content: "那家牛肉麵你一定要去吃" },
    { isFromMe: false, content: "我今天真的去吃了 超好吃" },
    { isFromMe: false, content: "那我有加分嗎" },
  ]);
  const t = tags({ herMove: "問他的事", matchedEntries: ["B44", "B04"] });
  const two = stage([
    { line: 2, label: "加分", kind: "問他" },
    { line: 1, label: "去吃了", kind: "其他" },
  ]);
  const ids = (list: readonly { id: string }[] | undefined) =>
    (list ?? []).map((e) => e.id);
  const today = planTurn(turns, t, NO_SAFETY_HITS, undefined, two, {
    directions: true,
    writerTrim: true,
  });
  const v2 = planTurn(turns, t, NO_SAFETY_HITS, undefined, two, {
    directions: true,
    directionsV2: true,
    writerTrim: true,
  });
  assert(ids(today.writerEntries).includes("B44"));
  assert(ids(v2.writerEntries).includes("B44"));
  assert(ids(v2.writerEntries).includes("B04"));
  assertEquals(v2.writerEntries, today.writerEntries);
  assertEquals(v2.entries, today.entries);
});

// ---------------------------------------------------------------------------
// 寫卡的「先像正常人聊天」與約她的那張（Bruce 2026-11-12 第 5 輪；工程說明第 4.6 節第 2–4 點）

Deno.test("先像正常人聊天：多讀懂她為什麼說這句（照 Bruce 的原話）；最後一條換成五項檢查，另外加笑點到了就停、不重講她的話、不重複同一個說法、不知道的不寫成已知", () => {
  const rules = NATURAL_FIRST_V2_WRITER_RULES;
  assert(
    rules.includes(
      "她說「有加分嗎」「這樣可以嗎」這類話，多半是開玩笑或撒嬌，順著玩就好，不要給評分理由；她說跟他聊得很舒服，先接住這份感受，不轉成追問、不說自己賺到或榮幸；她分享糗事，輕鬆接或同感，不分析她的心情。",
    ),
  );
  const checks = ["真人直覺", "刪減", "憑空創造", "技巧必要性", "多卡差異"];
  const at = checks.map((name, i) => rules.indexOf(`  ${i + 1}. ${name}：`));
  assert(at.every((i) => i > 0), JSON.stringify(at));
  assertEquals([...at].sort((a, b) => a - b), at);
  for (
    const part of [
      "笑點到了也就停",
      "不重講她已經說的話",
      "「今天賺到了」",
      "不重複「賺到」「榮幸」「我很欣賞」",
      "她點哪一碗、是不是馬上就去，她沒說就不寫成事實",
    ]
  ) {
    assert(rules.includes(part), part);
  }
  assertEquals(rules.includes("寫完每張卡再看一次"), false);
  // 她說聊得開心時可以把同樣的感受回給她（他 11/13 確認的界線；原本寫「不評論你們的聊天本身」，跟上面他自己的那一條衝突）。
  assert(
    rules.split("\n").includes(
      "- 她說跟他聊得開心時，把同樣的感受回給她就好；不解釋你們為什麼聊得來，也不分析你們聊得怎樣。",
    ),
  );
  assertEquals(rules.includes("不評論你們的聊天本身"), false);
  assert(
    POSTURE_V2_WRITER_SENTINELS.includes(
      "她說跟他聊得開心時，把同樣的感受回給她就好；不解釋你們為什麼聊得來，也不分析你們聊得怎樣。",
    ),
  );
  // 哨兵：項目符號與五項檢查的編號拿掉，另外有約她那一行。
  assert(
    POSTURE_V2_WRITER_SENTINELS.includes(
      "真人直覺：一個人看到她的訊息，真的可能直接打出這句嗎？",
    ),
  );
  assertEquals(
    POSTURE_V2_WRITER_SENTINELS.some((s) => /^\s|^- |^\d+\. /.test(s)),
    false,
  );
  assert(POSTURE_V2_WRITER_SENTINELS.includes(NATURAL_INVITE_LINE.slice(4)));
});

Deno.test("約她的那張：第二版開時寫卡看到的具體邀約換成先給答案、再帶一句一起去或大概的時間，A5 另外不帶「帶張力」那一條與底下的手法；說明書原文與沒開時一字不差", () => {
  const original = GUIDE_V3_SECTIONS.A5.split("\n").find((l) =>
    l.startsWith("  - 具體邀約：")
  )!;
  assert(original.includes("把安排攬下來"));
  for (
    const part of [
      "先把答案給她",
      "再帶一句一起去或大概的時間",
      "不替她點東西",
      "不硬塞二選一",
      "不說時間都讓她挑、他配合",
    ]
  ) {
    assert(NATURAL_INVITE_LINE.includes(part), part);
  }
  assertEquals(NATURAL_INVITE_LINE.includes("把安排攬下來"), false);
  for (
    const options of [
      {},
      { tensionStyle: true },
      { writerTrim: true },
      { tensionStyle: true, writerTrim: true },
    ]
  ) {
    const off = twoStageWriterSections(undefined, options);
    const on = twoStageWriterSections(undefined, {
      ...options,
      directionsV2: true,
    });
    assert(off.A5.includes(original), JSON.stringify(options));
    // 帶張力那一條到下一條（推進）之前的幾行都拿掉，其他照舊。
    const lines = off.A5.replace(original, NATURAL_INVITE_LINE).split("\n");
    const from = lines.findIndex((l) => l.startsWith("- **帶張力**："));
    const to = lines.findIndex((l) => l.startsWith("- **推進**："));
    assert(from > 0 && to > from, JSON.stringify(options));
    assert(lines.slice(from + 1, to).every((l) => l.startsWith("  - ")));
    assertEquals(
      on.A5,
      [...lines.slice(0, from), ...lines.slice(to)].join("\n"),
    );
    for (const gone of ["**帶張力**", "手法輪流用", "力道看她"]) {
      assert(off.A5.includes(gone), gone);
      assertEquals(on.A5.includes(gone), false, gone);
    }
    assertEquals(on.A6, off.A6);
  }
});
