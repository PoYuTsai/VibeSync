// 問句額度（開關 ANALYZE_GUIDE_V3_ASK_BUDGET；Bruce 2026-11-24 修改規格第 2 版刀 1）的純函式測試：只有約她（不是種子）的卡與
// 走向「問下去」「接另一則」留 1 個問句，其他卡的規格是「不問問題」；走向也開時她回得冷（黃燈，或標到 B05、B07）不排「問下去」。
// 沒開時一字不差。對話全部新寫。從正式入口走的在 phase2_flags_handler_test.ts。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { arrangeDirections } from "./card_directions.ts";
import { planTurn } from "./plan.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  answerableLineCount,
  arrangeCards,
  assignAnswers,
  type CardSpec,
  type PushAction,
} from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";
import { cardSpecLineTwoStage } from "./two_stage_prompts.ts";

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

/// 三句都值得接：第一張接住順帶一句，還剩一句可以排「接另一則」。
const HER = [
  "昨天去看了那部動畫電影",
  "隔壁的小朋友還遞衛生紙給我",
  "最後一幕我直接哭出來",
];
const LINES: TwoStageTags["worthyLines"] = [
  { line: 3, label: "哭出來", kind: "情感" },
  { line: 1, label: "看電影", kind: "其他" },
  { line: 2, label: "小朋友", kind: "其他" },
];
/// 她最想聽他回的那句是在問他，而且這一輪只有這一句。
const ONE_ASK: TwoStageTags["worthyLines"] = [
  { line: 1, label: "問他", kind: "問他" },
];

function stage(
  overrides: Partial<TwoStageTags> = {},
): TwoStageTags {
  return {
    establishedCouple: false,
    herAffection: false,
    herHappyShare: false,
    worthyLines: LINES,
    ...overrides,
  };
}

/// 跟 plan.ts 一樣的順序：排卡、指定回哪則，再排走向。
function run(
  t: ReadTags,
  askBudget: boolean,
  args: {
    readonly push?: PushAction | null;
    readonly two?: TwoStageTags;
    readonly her?: readonly string[];
    /// 沒給是開著（線上去尷尬開著）。
    readonly awkwardFix?: boolean;
  } = {},
) {
  const two = args.two ?? stage();
  const her = args.her ?? HER;
  const push = args.push ?? null;
  const specs = arrangeCards(
    { kind: "send" },
    push,
    t,
    two,
    answerableLineCount(two.worthyLines, her),
    askBudget ? { askBudget: true } : {},
  );
  const answers = assignAnswers(specs.length, two.worthyLines, her);
  const base = specs.map((s, i) => {
    const answer = answers[i];
    return answer ? { ...s, answer } : s;
  });
  return arrangeDirections(base, t, push, two, her, {
    ...(args.awkwardFix === false ? {} : { awkwardFix: true }),
    ...(askBudget ? { askBudget: true } : {}),
  }).specs;
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) =>
    `${s.push ? `推進(${s.push})` : s.task}:${
      s.direction ?? "-"
    }:${s.questionBudget}`
  );

// ── 排卡：問句額度 ────────────────────────────────────────────────────────────

Deno.test("arrangeCards：沒開（沒給、空的、false）跟今天一樣——種子不問、其他每張最多 1 個", () => {
  const t = tags();
  const today = arrangeCards({ kind: "send" }, "種子", t, stage(), 2);
  assertEquals(
    today.map((s) => `${s.push ?? s.task}:${s.questionBudget}`),
    ["種子:0", "接住:1", "帶張力:1", "接住:1", "接住:1"],
  );
  for (const options of [undefined, {}, { askBudget: false }]) {
    assertEquals(
      arrangeCards({ kind: "send" }, "種子", t, stage(), 2, options),
      today,
    );
  }
});

Deno.test("arrangeCards：開時只有約她（不是種子）的卡留 1 個問句；接住、帶張力、共鳴、一起開心、收都不問，其他欄位不變", () => {
  const budgets = (
    push: PushAction | null,
    t: ReadTags,
    two: TwoStageTags = stage(),
  ) => {
    const on = arrangeCards({ kind: "send" }, push, t, two, 2, {
      askBudget: true,
    });
    const off = arrangeCards({ kind: "send" }, push, t, two, 2);
    // 只有問句額度不一樣。
    assertEquals(
      on.map(({ questionBudget: _q, ...rest }) => rest),
      off.map(({ questionBudget: _q, ...rest }) => rest),
    );
    return on.map((s) => `${s.note ?? s.push ?? s.task}:${s.questionBudget}`);
  };
  // 聊開了的種子：一張都不問。
  assertEquals(budgets("種子", tags()), [
    "種子:0",
    "接住:0",
    "帶張力:0",
    "接住:0",
    "接住:0",
  ]);
  // 她給了機會：兩張約她的卡各留 1 個。
  assertEquals(budgets("具體邀約", tags({ herMove: "開窗" })), [
    "具體邀約:1",
    "具體邀約:1",
    "接住:0",
    "帶張力:0",
    "接住:0",
  ]);
  for (const push of ["說定", "改天"] as const) {
    assertEquals(budgets(push, tags())[0], `${push}:1`);
  }
  // 換地方的固定三張：兩張約她的照留，中間那張收不問。
  assertEquals(budgets("換地方", tags({ matchedEntries: ["B47"] })), [
    "換地方:1",
    "收:0",
    "換地方:1",
  ]);
  // 她心情差：整組共鳴都不問。
  assertEquals(
    budgets(null, tags({ herMoodBad: true, herMove: "情緒" })),
    ["共鳴:0", "共鳴:0", "共鳴:0"],
  );
  // 她分享開心的事：換上的那張「一起開心」也不問。
  assertEquals(
    budgets(null, tags(), stage({ herHappyShare: true })),
    ["接住:0", "happy_share:0", "帶張力:0", "接住:0", "接住:0"],
  );
  // 她大笑收尾：收、帶張力、接住都不問。
  assertEquals(budgets(null, tags({ herMove: "大笑收尾" })), [
    "收:0",
    "帶張力:0",
    "接住:0",
    "接住:0",
    "接住:0",
  ]);
});

Deno.test("arrangeCards：婉拒收尾那一張本來就不問，開不開都一樣", () => {
  const close = { kind: "close", reason: "她婉拒或說了界線" } as const;
  const off = arrangeCards(close, null, tags(), stage(), 2);
  assertEquals(off.map((s) => `${s.task}:${s.questionBudget}`), ["收:0"]);
  assertEquals(
    arrangeCards(close, null, tags(), stage(), 2, { askBudget: true }),
    off,
  );
});

// ── 走向：設計來發問的那兩種照留；她回得冷不排「問下去」 ──────────────────────

Deno.test("走向：開時第一張接住與帶張力不問，「問下去」「接另一則」照留 1 個，其他走向照舊不問；沒開跟今天一樣", () => {
  assertEquals(shape(run(tags(), false)), [
    "接住:-:1",
    "帶張力:-:1",
    "接住:問下去:1",
    "接住:接另一則:1",
    "接住:兩個人:0",
  ]);
  assertEquals(shape(run(tags(), true)), [
    "接住:-:0",
    "帶張力:-:0",
    "接住:問下去:1",
    "接住:接另一則:1",
    "接住:兩個人:0",
  ]);
});

Deno.test("走向：黃燈時沒開照舊排「問下去」；開了就不排，她只講一件事時後面兩張都是「停在這」（第二張加註落點要不同）", () => {
  const yellow = tags({ light: "yellow", replyWillingness: "low" });
  const her = ["還行啦 謝謝"];
  const two = stage({
    worthyLines: [{ line: 1, label: "還行", kind: "其他" }],
  });
  assertEquals(shape(run(yellow, false, { two, her })), [
    "接住:-:1",
    "接住:問下去:1",
    "接住:停在這:0",
  ]);
  const on = run(yellow, true, { two, her });
  assertEquals(shape(on), ["接住:-:0", "接住:停在這:0", "接住:停在這:0"]);
  assertEquals(on.map((s) => s.directionRepeat === true), [
    false,
    false,
    true,
  ]);
});

Deno.test("走向：綠燈但標到 B05 或 B07（她回很短、很冷）時，開了也不排「問下去」；沒標到照排", () => {
  for (const id of ["B05", "B07"]) {
    const cold = tags({ matchedEntries: [id] });
    assert(shape(run(cold, false)).includes("接住:問下去:1"), id);
    assertEquals(
      shape(run(cold, true)).some((s) => s.includes("問下去")),
      false,
      id,
    );
  }
  // 沒標到冷的條目：綠燈照排。
  assert(
    shape(run(tags({ matchedEntries: ["B13"] }), true)).includes(
      "接住:問下去:1",
    ),
  );
});

Deno.test("走向：她回得冷但反問他（黃燈、她最想聽的那句在問他）——開了沒有走向可以排：「問下去」因為她回得冷不排，「停在這」「兩個人」因為她在問他本來就不排；三張都是沒有走向、不問問題的接住。沒開照舊是先回答再問", () => {
  const yellow = tags({
    light: "yellow",
    herMove: "問他的事",
    replyWillingness: "medium",
  });
  const her = ["就上班啊 你呢"];
  const two = stage({ worthyLines: ONE_ASK });
  const off = run(yellow, false, { two, her });
  assertEquals(shape(off), ["接住:-:1", "接住:問下去:1", "接住:問下去:1"]);
  assertEquals(off.map((s) => s.directionAnswerFirst === true), [
    false,
    true,
    true,
  ]);
  const on = run(yellow, true, { two, her });
  assertEquals(shape(on), ["接住:-:0", "接住:-:0", "接住:-:0"]);
  // 沒有走向的同規格卡，照舊靠「切入點要跟前面同規格的卡不同」分開（跟標到 B44 時今天的排法一樣）。
  assert(on.some((s) => s.angle > 0));
  assertEquals(on.length, off.length);
});

Deno.test("走向：綠燈但她回得冷、其他走向也排不到（回覆意願低，不排「兩個人」）時，開了少一張——少了「問下去」走向不夠分，照走向原本的規則從後面拿掉，最少 3 張", () => {
  const cold = tags({ matchedEntries: ["B05"], replyWillingness: "low" });
  const her = ["上班"];
  const two = stage({
    worthyLines: [{ line: 1, label: "上班", kind: "其他" }],
  });
  assertEquals(shape(run(cold, false, { two, her })), [
    "接住:-:1",
    "帶張力:-:1",
    "接住:問下去:1",
    "接住:停在這:0",
  ]);
  assertEquals(shape(run(cold, true, { two, her })), [
    "接住:-:0",
    "帶張力:-:0",
    "接住:停在這:0",
  ]);
});

Deno.test("走向：去尷尬沒開時，共鳴的「讓她繼續說」本來就是設計來問一句的走向，開了問句額度照留 1 個；去尷尬開著（線上）不排這個走向，兩張都不問", () => {
  const mood = tags({ herMoodBad: true, herMove: "情緒" });
  const her = ["被主管當眾罵了 好煩"];
  const two = stage({
    worthyLines: [{ line: 1, label: "被罵", kind: "情感" }],
  });
  assertEquals(shape(run(mood, true, { two, her, awkwardFix: false })), [
    "共鳴:站她那邊:0",
    "共鳴:讓她繼續說:1",
    "共鳴:停在這:0",
  ]);
  assertEquals(shape(run(mood, true, { two, her })), [
    "共鳴:站她那邊:0",
    "共鳴:停在這:0",
  ]);
});

Deno.test("走向：5 張具體邀約的第二張改成接住——拿到走向時照走向的額度；沒拿到走向時，開了就不沿用約她那張的額度", () => {
  // 一般：第二張拿到「問下去」，開不開都是 1。
  const open = tags({ herMove: "開窗" });
  for (const askBudget of [false, true]) {
    const specs = run(open, askBudget, { push: "具體邀約" });
    assertEquals(shape(specs)[0], "推進(具體邀約):-:1");
    assertEquals(shape(specs)[1], "接住:問下去:1");
  }
  // 沒有走向可排：她問他（不排停在這）、她回得冷（開時不排問下去）、沒有別的句子（沒有接另一則），
  // 又標到 B43（帶張力改排接住，要分的卡比能拿掉的多一張）。
  const none = tags({ herMove: "開窗", matchedEntries: ["B05", "B43"] });
  const two = stage({ worthyLines: ONE_ASK });
  const her = ["那家店這週末有開嗎"];
  const on = run(none, true, { push: "具體邀約", two, her });
  assertEquals(shape(on), ["推進(具體邀約):-:1", "接住:-:0", "接住:-:0"]);
});

// ── 計畫與規格行 ──────────────────────────────────────────────────────────────

const MESSAGES = [
  { isFromMe: true, content: "週末有出門嗎" },
  { isFromMe: false, content: HER[0] },
  { isFromMe: false, content: HER[1] },
  { isFromMe: false, content: HER[2] },
];

function plan(options: Record<string, unknown>) {
  return planTurn(
    toTurns(MESSAGES),
    tags(),
    NO_SAFETY_HITS,
    undefined,
    stage(),
    { directions: true, awkwardFix: true, ...options },
  );
}

Deno.test("planTurn：沒開（沒給或 false）整份計畫跟今天一模一樣；開了只有規格的問句額度不同", () => {
  const today = plan({});
  assertEquals(plan({ askBudget: false }), today);
  const on = plan({ askBudget: true });
  assertEquals(
    { ...on, specs: [] },
    { ...today, specs: [] },
  );
  assertEquals(shape(today.specs), [
    "接住:-:1",
    "帶張力:-:1",
    "接住:問下去:1",
    "接住:接另一則:1",
    "接住:兩個人:0",
  ]);
  assertEquals(shape(on.specs), [
    "接住:-:0",
    "帶張力:-:0",
    "接住:問下去:1",
    "接住:接另一則:1",
    "接住:兩個人:0",
  ]);
});

Deno.test("規格行：額度是 0 印「不問問題」，1 印「問句最多 1 個」", () => {
  const lines = plan({ askBudget: true }).specs.map((s, i) =>
    cardSpecLineTwoStage(s, i + 1, HER, { awkwardFix: true })
  );
  assert(lines[0].endsWith("｜不問問題"), lines[0]);
  assert(lines[1].endsWith("｜不問問題"), lines[1]);
  assert(lines[2].endsWith("｜問句最多 1 個"), lines[2]);
  assert(lines[3].endsWith("｜問句最多 1 個"), lines[3]);
  assert(lines[4].endsWith("｜不問問題"), lines[4]);
});
