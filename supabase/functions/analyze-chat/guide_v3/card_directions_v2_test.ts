// 走向第二版（開關 ANALYZE_GUIDE_V3_DIRECTIONS_V2；Bruce 2026-11-11 在 PR #121 裁決；白話規格
// docs/plans/2026-11-11-reply-card-natural-directions-spec.md 第 4–6 節、工程說明第 3–7 節）：兩個判斷的每一列與先後、
// 每個方向什麼時候出、排法骨架（第一張不動、同方向最多一張、不夠分從後面拿、最少 3 張）、方向句照 v2 寫成真實反應。
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  arrangeDirections,
  arrangeDirectionsV2,
  type Closeness,
  closenessOf,
  DIRECTION_QUESTIONS,
  DIRECTION_TEXT_V2,
  DIRECTION_V2_WRITER_SENTINELS,
  DIRECTION_WRITER_SENTINELS,
  type HerNeed,
  herNeedOf,
} from "./card_directions.ts";
import { planTurn } from "./plan.ts";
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
// 第三步：每個方向什麼時候出（工程說明第 5、6 節）

Deno.test("在分享、剛聊不久（第 1 層）：第一張不動、帶張力不動，其他張說出好惡、猜她一下", () => {
  const { base, specs, stats } = run(tags(), { closeness: 1 });
  assertEquals(specs[0], base[0]);
  assertEquals(specs[1], base[1]);
  assertEquals(directions(specs).slice(0, 2), ["露立場", "猜她"]);
  assertEquals(stats?.herNeed, "在分享");
  assertEquals(stats?.closeness, 1);
  assertEquals(stats?.used, directions(specs));
});

Deno.test("在分享、聊開了（第 2 層）：把你們放進同一個畫面排在說出好惡前面", () => {
  const { specs } = run(tags(), { closeness: 2 });
  assertEquals(directions(specs).slice(0, 2), ["兩個人", "露立場"]);
});

Deno.test("她講了自己的事（B43、高點）：說出欣賞她哪一點排第一，不排猜她一下", () => {
  for (
    const [t, two] of [
      [tags({ matchedEntries: ["B43"] }), stage()],
      [tags({ herMove: "高點" }), stage()],
    ] as const
  ) {
    const { specs } = run(t, { two, closeness: 1 });
    assertEquals(directions(specs)[0], "看見她");
    assertEquals(directions(specs).includes("猜她"), false);
  }
  // 她在跟你解釋自己（B43）：照今天的條件不排兩個人（報告 6.2），聊開了也一樣，第二張是說出好惡。
  const { specs } = run(tags({ matchedEntries: ["B43"] }), { closeness: 2 });
  assertEquals(directions(specs).slice(0, 2), ["看見她", "露立場"]);
});

Deno.test("她開心分享：已經有一張共鳴替她高興，不排說出欣賞她哪一點（Claude 讀第 3、4 輪）；也不排猜她一下", () => {
  const happy = run(tags(), {
    two: stage(THREE_LINES, { herHappyShare: true }),
    closeness: 2,
  });
  assert(happy.specs.some((s) => s.note === "happy_share"));
  assertEquals(directions(happy.specs).includes("看見她"), false);
  assertEquals(directions(happy.specs).includes("猜她"), false);
  assertEquals(directions(happy.specs).slice(0, 2), ["兩個人", "露立場"]);
});

Deno.test("說出好惡、說你的偏好：他的喜好對話裡多半沒說過，「他的事怎麼寫」改成照樣寫＋標示（Bruce 2026-11-12 第 4 輪）", () => {
  const share = run(tags(), { closeness: 1 });
  const stance = share.specs.find((s) => s.direction === "露立場");
  assertEquals(stance?.method, "照樣寫＋標示");
  const ask = run(
    tags({ herMove: "問他的事", matchedEntries: ["B45"] }),
    { two: stage(ASK_LINES) },
  );
  const pref = ask.specs.find((s) => s.direction === "說真偏好");
  assertEquals(pref?.method, "照樣寫＋標示");
  // 其他方向的「他的事怎麼寫」不動。
  const guess = share.specs.find((s) => s.direction === "猜她");
  assertEquals(guess?.method, share.base[share.specs.indexOf(guess!)]?.method);
});

Deno.test("在表現好感：接住好感排第一；她沒講自己的事時不排說出欣賞她哪一點", () => {
  const { specs } = run(tags({ matchedEntries: ["B46"] }));
  assertEquals(directions(specs)[0], "接住好感");
  assertEquals(directions(specs).includes("看見她"), false);
  // 好感的條目（B44、B46）照今天不排兩個人。
  assertEquals(directions(specs).includes("兩個人"), false);
  // 她示好、又跟他解釋了自己（B43）：接住好感、說出欣賞她哪一點。
  const shared = run(tags({ matchedEntries: ["B43"] }), {
    two: stage(THREE_LINES, { herAffection: true }),
  });
  assertEquals(directions(shared.specs).slice(0, 2), ["接住好感", "看見她"]);
});

Deno.test("她問你喜歡怎樣的人（B45）：說你的偏好排第一，問下去先答再問，不排說出好惡、猜她一下、短短接一下", () => {
  const { specs } = run(
    tags({ herMove: "問他的事", matchedEntries: ["B45"] }),
    { two: stage(ASK_LINES) },
  );
  assertEquals(directions(specs)[0], "說真偏好");
  for (const no of ["露立場", "猜她", "停在這", "兩個人"] as const) {
    assertEquals(directions(specs).includes(no), false, no);
  }
  const ask = specs.find((s) => s.direction === "問下去");
  assertEquals(ask?.directionAnswerFirst, true);
});

Deno.test("她問你為什麼單身（B29）、為什麼想認識她（B30）：用你的標準回答；在找什麼（B28，第一張已經會答）與條件題（B27）不排", () => {
  for (const id of ["B29", "B30"]) {
    const { specs } = run(
      tags({ herMove: "問他的事", matchedEntries: [id] }),
      { two: stage(ASK_LINES) },
    );
    assertEquals(directions(specs)[0], "講標準", id);
  }
  for (const id of ["B27", "B28"]) {
    const { specs } = run(
      tags({ herMove: "問他的事", matchedEntries: [id] }),
      { two: stage(ASK_LINES) },
    );
    assertEquals(directions(specs).includes("講標準"), false, id);
  }
});

Deno.test("她虧你：順著鬧回去、說出好惡；她問你是不是很會撩（B24，在問你）：不排說出好惡與短短接一下", () => {
  const tease = run(tags({ herMove: "調侃" }), { closeness: 1 });
  assertEquals(directions(tease.specs).slice(0, 2), ["順著玩", "露立場"]);
  const asked = run(
    tags({ herMove: "問他的事", matchedEntries: ["B24"] }),
    { two: stage(ASK_LINES) },
  );
  assertEquals(directions(asked.specs)[0], "順著玩");
  for (const no of ["露立場", "停在這", "兩個人"] as const) {
    assertEquals(directions(asked.specs).includes(no), false, no);
  }
});

Deno.test("對話裡意見不同（B31）：守住你的看法排第一；黃燈時不排（照今天的先後）", () => {
  const { specs } = run(tags({ matchedEntries: ["B31"] }), { closeness: 1 });
  assertEquals(directions(specs)[0], "講真看法");
  const yellow = run(tags({ light: "yellow", matchedEntries: ["B31"] }));
  assertEquals(directions(yellow.specs).includes("講真看法"), false);
});

Deno.test("只露一角：他講過 2 件以上自己的事才排，改用他說過的；0、1 件不排", () => {
  for (const facts of [[], ["我在竹科上班"]]) {
    const { specs } = run(
      tags({ herMove: "問他的事", hisStatedFacts: facts }),
      { two: stage(ASK_LINES) },
    );
    assertEquals(
      directions(specs).includes("半段故事"),
      false,
      String(facts.length),
    );
  }
  const { specs } = run(
    tags({
      herMove: "問他的事",
      hisStatedFacts: ["我在竹科上班", "我週末會去爬山"],
    }),
    { two: stage(ASK_LINES) },
  );
  const half = specs.find((s) => s.direction === "半段故事");
  assert(half, JSON.stringify(shape(specs)));
  assertEquals(half.method, "用他說過的");
  assertEquals(half.questionBudget, 0);
});

Deno.test("深夜、煞車、非綠燈、大笑收尾：先後照今天，不排第二版的方向", () => {
  for (
    const t of [
      tags({ drunkOrLateNight: true }),
      tags({ herMove: "煞車" }),
      tags({ light: "yellow" }),
      tags({ light: "red" }),
      tags({ herMove: "大笑收尾" }),
    ]
  ) {
    const v2 = run(t);
    const base = v2.base;
    const today = arrangeDirections(base, t, null, stage(), HER);
    assertEquals(shape(v2.specs), shape(today.specs), JSON.stringify(t));
  }
});

Deno.test("她只傳了甜話、三張都短回：分成短短接一下、接住好感、兩個人", () => {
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
  assertEquals(directions(out.specs), ["停在這", "接住好感", "兩個人"]);
  // 今天是「停在這、說他的、兩個人」。
  const today = arrangeDirections(base, tags(), null, two, ["想你"]);
  assertEquals(directions(today.specs), ["停在這", "說他的", "兩個人"]);
});

Deno.test("同一組同方向最多一張；不夠分從後面拿掉、最少 3 張；新方向都不問", () => {
  for (
    const t of [
      tags(),
      tags({ matchedEntries: ["B43"] }),
      tags({ herMove: "調侃" }),
      tags({ herMove: "問他的事", matchedEntries: ["B45"] }),
      tags({ herMove: "問他的事", matchedEntries: ["B29"] }),
      tags({ matchedEntries: ["B31"] }),
    ]
  ) {
    const { specs, stats } = run(t, {
      two: t.herMove === "問他的事" ? stage(ASK_LINES) : stage(),
    });
    const used = directions(specs).filter((d) => d !== "接另一則");
    assertEquals(new Set(used).size, used.length, JSON.stringify(t));
    assert(specs.length >= 3);
    assertEquals(
      stats?.dropped,
      run(t, {
        two: t.herMove === "問他的事" ? stage(ASK_LINES) : stage(),
      }).base.length - specs.length,
    );
    for (const spec of specs) {
      if (spec.direction && spec.direction in DIRECTION_TEXT_V2) {
        assertEquals(spec.questionBudget, 0, spec.direction);
        assertEquals(DIRECTION_QUESTIONS[spec.direction], 0);
      }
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
// 方向句照 v2 寫成真實反應（Bruce 2026-11-11）

Deno.test("方向句：不放目的語，四個動作只會以「不做」出現；第二版的句子另放一份哨兵，今天的哨兵不變", () => {
  for (const [direction, text] of Object.entries(DIRECTION_TEXT_V2)) {
    for (
      const word of [
        "推一下",
        "讓她投入",
        "評價權",
        "投入",
        "推拉",
        "失格",
        "賦格",
      ]
    ) {
      assertEquals(text.includes(word), false, `${direction}：${word}`);
    }
    assertEquals(text.includes("承認一半"), false, direction);
  }
  assert(DIRECTION_TEXT_V2.露立場.includes("不扣到你們合不合"));
  assert(DIRECTION_TEXT_V2.接住好感.includes("不保留"));
  assert(DIRECTION_TEXT_V2.說真偏好.includes("不說她符不符合"));
  assert(DIRECTION_TEXT_V2.猜她.includes("不故意猜錯"));
  // 今天的走向哨兵：7 句方向句、先答再問、重複加註，共 9 句，不含第二版的句子。
  assertEquals(DIRECTION_WRITER_SENTINELS.length, 9);
  for (const text of Object.values(DIRECTION_TEXT_V2)) {
    assertEquals(DIRECTION_WRITER_SENTINELS.includes(text), false);
    assert(DIRECTION_V2_WRITER_SENTINELS.includes(text));
  }
});

// ---------------------------------------------------------------------------
// 從 planTurn 走（真的 decideReply、arrangeCards、withAnswers）

Deno.test("planTurn：只開走向跟今天一樣；再開第二版才換排法，紀錄多兩個判斷與用了哪些方向", () => {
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
  assertEquals(directions(v2.specs).includes("露立場"), true);
  // 決定、判讀、條目、推進都不變。
  assertEquals(v2.decision, today.decision);
  assertEquals(v2.judgment, today.judgment);
  assertEquals(v2.entries, today.entries);
  assertEquals(v2.push, today.push);
});
