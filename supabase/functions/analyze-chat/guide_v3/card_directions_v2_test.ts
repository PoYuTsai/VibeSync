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
  directionText,
  type HerNeed,
  herNeedOf,
  isWay,
  oneTechniqueWay,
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
// 第三步：五種接法什麼時候出（Bruce 2026-11-12 第 5 輪第 14 題 A；白話規格第 2.6 節、工程說明第 4.6 節）

Deno.test("在分享（第 1 層）：第一張不動；第二版不排帶張力（11/13 第 7 題 A），原本那張改排接住；一組最多一種帶技巧的接法，所以第二張起是分享自己的感受、幽默調皮、自然接話，排不滿就少一張", () => {
  const { base, specs, stats } = run(tags(), { closeness: 1 });
  assertEquals(specs[0], base[0]);
  assertEquals(base.some((s) => s.task === "帶張力"), false);
  assertEquals(base.map((s) => s.task), Array(5).fill("接住"));
  // 今天同一個局面的第二張是帶張力。
  assertEquals(
    arrangeCards({ kind: "send" }, null, tags(), stage(), 3)[1].task,
    "帶張力",
  );
  // 幽默調皮是這一輪先後裡第一種帶技巧的接法；後面的輕微推進、輕鬆自信不再排，5 張變 4 張。
  assertEquals(directions(specs), ["分享感受", "幽默調皮", "自然接話"]);
  assertEquals(specs.length, 4);
  assertEquals(stats?.dropped, 1);
  assertEquals(stats?.herNeed, "在分享");
  assertEquals(stats?.closeness, 1);
  assertEquals(stats?.used, directions(specs));
});

Deno.test("一組最多一種帶技巧的接法：照先後留第一種（輕鬆自信、幽默調皮、輕微推進三選一），自然接話與分享自己的感受不受限，今天的走向也不受限", () => {
  assertEquals(TECHNIQUE_WAYS, ["輕鬆自信", "幽默調皮", "輕微推進"]);
  assertEquals(
    oneTechniqueWay([
      "分享感受",
      "幽默調皮",
      "自然接話",
      "輕微推進",
      "輕鬆自信",
    ]),
    ["分享感受", "幽默調皮", "自然接話"],
  );
  assertEquals(
    oneTechniqueWay([
      "輕鬆自信",
      "幽默調皮",
      "分享感受",
      "輕微推進",
      "自然接話",
    ]),
    ["輕鬆自信", "分享感受", "自然接話"],
  );
  assertEquals(oneTechniqueWay(["自然接話", "分享感受"]), [
    "自然接話",
    "分享感受",
  ]);
  assertEquals(
    oneTechniqueWay(["幽默調皮", "接另一則", "兩個人"]),
    ["幽默調皮", "接另一則", "兩個人"],
  );
  assertEquals(oneTechniqueWay(["接另一則", "問下去", "停在這"]), [
    "接另一則",
    "問下去",
    "停在這",
  ]);
  // 各種局面排出來的每一組，帶技巧的接法都不超過一張。
  for (
    const out of [
      run(tags(), { closeness: 3 }),
      run(tags({ matchedEntries: ["B04"] })),
      run(tags({ matchedEntries: ["B44"], herMove: "問他的事" }), {
        two: stage(ASK_LINES),
      }),
      run(tags({ herMove: "調侃" })),
      run(tags({ herMove: "問他的事", hisStatedFacts: ["最近常加班"] }), {
        two: stage(ASK_LINES),
      }),
      run(tags({ herMove: "開窗" }), { push: "具體邀約" }),
      run(tags(), { two: stage(THREE_LINES, { herAffection: true }) }),
    ]
  ) {
    const used = directions(out.specs).filter((d) =>
      TECHNIQUE_WAYS.includes(d)
    );
    assert(used.length <= 1, JSON.stringify(shape(out.specs)));
  }
});

Deno.test("輕微推進看熟悉度（她在表現好感、沒誇他時它是第一種帶技巧的接法）：第 0 層不排、第 1 層只排輕的、第 2 層以上照一般的；她對自己的投入不好意思（B46「不趁機推進」）也只排輕的", () => {
  const push = (out: ReturnType<typeof run>) =>
    out.specs.find((s) => s.direction === "輕微推進");
  const affection = (closeness: Closeness) =>
    run(tags(), {
      two: stage(THREE_LINES, { herAffection: true }),
      closeness,
    });
  // 第 0 層排不到輕微推進，帶技巧的那一張換成先後裡的下一種（幽默調皮）。
  assertEquals(push(affection(0)), undefined);
  assert(directions(affection(0).specs).includes("幽默調皮"));
  assertEquals(push(affection(1))?.directionLight, true);
  for (const closeness of [2, 3] as const) {
    const spec = push(affection(closeness));
    assert(spec, String(closeness));
    assertEquals(spec.directionLight, undefined, String(closeness));
    assertEquals(
      directions(affection(closeness).specs).includes("幽默調皮"),
      false,
    );
  }
  const shy = run(tags({ matchedEntries: ["B46"] }));
  assertEquals(shy.closeness, 3);
  assertEquals(push(shy)?.directionLight, true);
});

Deno.test("同一組已經有一張在做同一件事就讓開：推進或收在不排輕微推進；她兩次把提案帶過（B33）不推。她開心分享時第二版不另外換上那張共鳴，交給分享自己的感受", () => {
  const happy = run(tags(), {
    two: stage(THREE_LINES, { herHappyShare: true }),
    closeness: 2,
  });
  assertEquals(happy.specs.some((s) => s.note === "happy_share"), false);
  assertEquals(happy.specs.some((s) => s.task === "共鳴"), false);
  assertEquals(directions(happy.specs)[0], "分享感受");
  // 今天同一個局面第二張是那張共鳴。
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
  const seeded = run(tags(), { push: "種子", closeness: 2 });
  assert(seeded.specs.some((s) => s.task === "推進"));
  assertEquals(directions(seeded.specs).includes("輕微推進"), false);
  const deflected = run(tags({ matchedEntries: ["B33"] }), { closeness: 2 });
  assertEquals(directions(deflected.specs).includes("輕微推進"), false);
  // 已經在交往：第二張起分享自己的感受、幽默調皮。
  const couple = run(tags(), {
    two: stage(THREE_LINES, { establishedCouple: true }),
  });
  assertEquals(couple.specs.some((s) => s.task === "帶張力"), false);
  assertEquals(directions(couple.specs).slice(0, 2), ["分享感受", "幽默調皮"]);
});

Deno.test("不適合就少一張、不硬湊：輕鬆自信只在她講到他（誇他、問他、虧他）時排；幽默調皮在她對自己的投入不好意思（B46）時不排；她在表現好感、又沒問他時不排會追問的自然接話", () => {
  // 她只是在分享生活：帶技巧的那一張是幽默調皮，不排輕鬆自信。
  const share = run(tags(), { closeness: 2 });
  assertEquals(share.need, "在分享");
  assertEquals(directions(share.specs), ["分享感受", "幽默調皮", "自然接話"]);
  // 她在約、在講一起做的事：也不排輕鬆自信。
  const plan = run(tags({ herMove: "開窗" }), { push: "具體邀約" });
  assertEquals(directions(plan.specs).includes("輕鬆自信"), false);
  // 她對自己的投入不好意思、沒有問他（「我平常不太會跟網友聊這麼多」）：不排幽默調皮、輕鬆自信，也不排會把好感轉成
  // 追問的自然接話；輕微推進只排輕的。剩兩種接法，加第一張共 3 張。
  const shy = run(tags({ matchedEntries: ["B46"] }));
  assertEquals(shy.need, "在表現好感");
  assertEquals(directions(shy.specs), ["分享感受", "輕微推進"]);
  assertEquals(shy.specs.length, 3);
  // 同樣不好意思、但她在問他（「我是不是講太多了」）：自然接話照排（順著她講的內容聊下去）。
  //（他講過自己的事，這組才有 5 張，排得到最後一種。）
  const shyAsking = run(
    tags({
      herMove: "問他的事",
      matchedEntries: ["B46"],
      hisStatedFacts: ["最近常加班"],
    }),
    { two: stage(ASK_LINES) },
  );
  assertEquals(shyAsking.need, "在表現好感");
  assertEquals(directions(shyAsking.specs), [
    "分享感受",
    "輕微推進",
    "自然接話",
  ]);
  // 她撒嬌示愛、沒問他：一樣不排自然接話。
  const affection = run(tags(), {
    two: stage(THREE_LINES, { herAffection: true }),
  });
  assertEquals(directions(affection.specs).includes("自然接話"), false);
  // 她誇他、問有沒有加分：帶技巧的那一張是輕鬆自信。
  for (const id of ["B04", "B44"]) {
    const praised = directions(run(tags({ matchedEntries: [id] })).specs);
    assertEquals(praised[0], "輕鬆自信", id);
    assertEquals(praised.includes("幽默調皮"), false, id);
  }
  // 她誇他、同時對自己的投入不好意思：輕鬆自信照排，幽默調皮不排。
  const both = directions(run(tags({ matchedEntries: ["B04", "B46"] })).specs);
  assert(both.includes("輕鬆自信"));
  assertEquals(both.includes("幽默調皮"), false);
  // 她問他的事（讀局面標成認真問時也一樣）：帶技巧的那一張是輕鬆自信；她虧他：是幽默調皮。
  for (const herMove of ["認真問", "問他的事"] as const) {
    const asking = directions(
      run(tags({ herMove }), { two: stage(ASK_LINES) }).specs,
    );
    assertEquals(asking[0], "輕鬆自信", herMove);
  }
  const teasing = directions(run(tags({ herMove: "調侃" })).specs);
  assertEquals(teasing[0], "幽默調皮");
  assertEquals(teasing.includes("輕鬆自信"), false);
});

Deno.test("在表現好感：她問有沒有加分（B44，在問他）先輕鬆自信再分享自己的感受、每張都先答；她誇他（B04）先輕鬆自信；她說跟他聊很舒服（B46）、撒嬌先分享自己的感受", () => {
  const bonus = run(
    tags({ herMove: "問他的事", matchedEntries: ["B44"] }),
    { two: stage(ASK_LINES) },
  );
  assertEquals(bonus.need, "在表現好感");
  // 帶技巧的只排一種（輕鬆自信），第二張是一般的回法。
  assertEquals(directions(bonus.specs), ["輕鬆自信", "分享感受"]);
  for (const spec of bonus.specs.filter((s) => s.direction)) {
    assertEquals(spec.directionAnswerFirst, true, spec.direction);
  }
  assertEquals(
    directions(run(tags({ matchedEntries: ["B04"] })).specs)[0],
    "輕鬆自信",
  );
  for (
    const out of [
      run(tags({ matchedEntries: ["B46"] })),
      run(tags(), { two: stage(THREE_LINES, { herAffection: true }) }),
    ]
  ) {
    assertEquals(directions(out.specs).slice(0, 2), ["分享感受", "輕微推進"]);
  }
});

Deno.test("想多了解你：先輕鬆自信，她在問他時先答；在開玩笑（她虧他）：先幽默調皮、再分享自己的感受", () => {
  for (const id of [[], ["B29"], ["B45"]]) {
    const { specs, need } = run(
      tags({ herMove: "問他的事", matchedEntries: id }),
      { two: stage(ASK_LINES) },
    );
    assertEquals(need, "想多了解你", JSON.stringify(id));
    assertEquals(directions(specs)[0], "輕鬆自信", JSON.stringify(id));
    assertEquals(
      specs.find((s) => s.direction)?.directionAnswerFirst,
      true,
      JSON.stringify(id),
    );
  }
  const tease = run(tags({ herMove: "調侃" }), { closeness: 1 });
  assertEquals(tease.need, "在開玩笑");
  assertEquals(tease.specs.some((s) => s.task === "帶張力"), false);
  assertEquals(directions(tease.specs).slice(0, 2), ["幽默調皮", "分享感受"]);
  // 她沒在問他：不加先答。
  assertEquals(
    tease.specs.some((s) => s.directionAnswerFirst === true),
    false,
  );
});

Deno.test("想一起做事：自然接話排第一；有推進那張就不排輕微推進", () => {
  const { specs, need } = run(tags({ herMove: "開窗" }), { push: "具體邀約" });
  assertEquals(need, "想一起做事");
  assert(specs.some((s) => s.task === "推進"));
  assertEquals(directions(specs)[0], "自然接話");
  assertEquals(directions(specs).includes("輕微推進"), false);
});

Deno.test("心情差、回得比較短、深夜、煞車、非綠燈：照今天，不排五種接法；深夜、煞車、非綠燈的先後跟今天一樣", () => {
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
    ]
  ) {
    const v2 = run(t);
    assertEquals(directions(v2.specs).some(isWay), false, JSON.stringify(t));
    assertEquals(v2.specs.some((s) => s.task === "帶張力"), false);
  }
  for (
    const t of [
      tags({ drunkOrLateNight: true }),
      tags({ herMove: "煞車" }),
      tags({ light: "yellow" }),
      tags({ light: "red" }),
    ]
  ) {
    const v2 = run(t);
    const today = arrangeDirections(v2.base, t, null, stage(), HER);
    assertEquals(shape(v2.specs), shape(today.specs), JSON.stringify(t));
  }
});

Deno.test("大笑收尾（綠燈）：今天另外排一張帶張力讓他可以繼續玩；第二版不排帶張力，繼續玩的那張交給幽默調皮，其他照今天的先後", () => {
  const t = tags({ herMove: "大笑收尾" });
  const today = arrangeCards({ kind: "send" }, null, t, stage(), 3);
  assertEquals(today.map((s) => s.task).slice(0, 2), ["收", "帶張力"]);
  const v2 = run(t);
  assertEquals(v2.base.map((s) => s.task), [
    "收",
    "接住",
    "接住",
    "接住",
    "接住",
  ]);
  // 收、第一張接住不掛方向；接著先是幽默調皮，後面照今天（回她另一句…）。
  assertEquals(shape(v2.specs).slice(0, 3), [
    "收:-",
    "接住:-",
    "接住:幽默調皮",
  ]);
  const rest = directions(v2.specs).slice(1);
  assert(rest.length > 0);
  assertEquals(rest.some(isWay), false, JSON.stringify(rest));
  assertEquals(rest[0], "接另一則");
  assertEquals(directions(v2.specs).filter((d) => d === "幽默調皮").length, 1);
});

Deno.test("她只傳了甜話、三張都短回：分成分享自己的感受、幽默調皮、輕微推進（今天是短短接一下、說他的、兩個人）", () => {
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
  assertEquals(directions(out.specs), ["分享感受", "幽默調皮", "輕微推進"]);
  for (const spec of out.specs) assertEquals(spec.questionBudget, 0);
  const today = arrangeDirections(base, tags(), null, two, ["想你"]);
  assertEquals(directions(today.specs), ["停在這", "說他的", "兩個人"]);
});

Deno.test("同一組同一種最多一張；不夠分從後面拿掉、最少 3 張；只有自然接話可以問一個；原本 9 個方向不排", () => {
  for (
    const [t, two] of [
      [tags(), stage()],
      [tags({ matchedEntries: ["B43"] }), stage()],
      [tags({ herMove: "高點" }), stage()],
      [tags({ herMove: "調侃" }), stage()],
      [tags({ matchedEntries: ["B31"] }), stage()],
      [tags({ matchedEntries: ["B46"] }), stage()],
      [tags({ herMove: "開窗" }), stage()],
      [tags(), stage(THREE_LINES, { establishedCouple: true })],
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
    const ways = directions(specs).filter(isWay);
    assert(ways.length > 0, label);
    assertEquals(new Set(ways).size, ways.length, label);
    assertEquals(directions(specs).length, ways.length, label);
    assert(specs.length >= 3, label);
    assertEquals(stats?.dropped, base.length - specs.length, label);
    for (const spec of specs.filter((s) => isWay(s.direction))) {
      assertEquals(
        spec.questionBudget,
        spec.direction === "自然接話" ? 1 : 0,
        `${label}/${spec.direction}`,
      );
    }
    for (const old of Object.keys(DIRECTION_TEXT_V2)) {
      assertEquals(directions(specs).includes(old as never), false, old);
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
});

// ---------------------------------------------------------------------------
// 接法句（Bruce 第 4.6 節：只講回應方向，不講技巧名稱、不放例句）

Deno.test("接法句：不放技巧名稱與例句；哨兵換成五種接法、輕的輕微推進與第二版的兩個人，今天的哨兵不變；先答、輕的、今天的問下去照舊；第二版排到的兩個人換成有契機才連到我們的那一句", () => {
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
  assertEquals(DIRECTION_V2_WRITER_SENTINELS.length, texts.length + 1);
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
  // 幽默調皮：笑點到了就停。帶張力那張原本的玩笑界線放在寫卡的姿態段（整組都看得到），不只跟著這一種接法。
  assertEquals(
    WAY_TEXT.幽默調皮,
    "抓她話裡的一個點，小小虧她一句或誇張一下，笑點到了就停，不再延伸第二個；用她講的事，不另外編角色或情境",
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

Deno.test("planTurn：只開走向跟今天一樣；再開第二版才換成五種接法，紀錄多兩個判斷與用了哪些方向", () => {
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
  // 決定、判讀、條目、推進都不變。
  assertEquals(v2.decision, today.decision);
  assertEquals(v2.judgment, today.judgment);
  assertEquals(v2.entries, today.entries);
  assertEquals(v2.push, today.push);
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
