// 聊開了不自動排種子（開關 ANALYZE_GUIDE_V3_NO_AUTO_SEED；Bruce 2026-11-24 修改規格第 2 版刀 4）的純函式測試：兩邊各講過兩輪
// 不再排「推進（種子）」，她給了機會的推進照舊；第一張從種子變成接住，張數不變。沒開時一字不差。對話全部新寫。
// 從正式入口走的在 phase2_flags_handler_test.ts。
import { assertEquals } from "jsr:@std/assert@1";
import { planTurn } from "./plan.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import { type CardSpec, decidePush } from "./rules.ts";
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

/// 兩邊各講過兩輪以上的日常：她說早上去游泳。
const LONG = toTurns([
  { isFromMe: true, content: "今天起得來嗎" },
  { isFromMe: false, content: "起得來啊 六點就去游泳了" },
  { isFromMe: true, content: "六點也太早" },
  { isFromMe: false, content: "早上的池子幾乎沒人 超舒服" },
]);
/// 只講過一輪：本來就不種。
const SHORT = toTurns([
  { isFromMe: true, content: "今天起得來嗎" },
  { isFromMe: false, content: "起得來啊 六點就去游泳了" },
]);
const ON = { noAutoSeed: true } as const;

function stage(overrides: Partial<TwoStageTags> = {}): TwoStageTags {
  return {
    establishedCouple: false,
    herAffection: false,
    herHappyShare: false,
    worthyLines: [{ line: 1, label: "早上的池子", kind: "其他" }],
    ...overrides,
  };
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) =>
    `${s.push ? `推進(${s.push})` : s.task}:${s.direction ?? "-"}`
  );

Deno.test("decidePush：沒開（沒給、空的、false）聊開了照舊種子，黃燈也種；開了就不種", () => {
  for (const options of [undefined, {}, { noAutoSeed: false }]) {
    assertEquals(decidePush(LONG, tags(), options), "種子");
    assertEquals(decidePush(LONG, tags({ light: "yellow" }), options), "種子");
  }
  assertEquals(decidePush(LONG, tags(), ON), null);
  assertEquals(decidePush(LONG, tags({ light: "yellow" }), ON), null);
  // 只講過一輪：開不開都不種。
  assertEquals(decidePush(SHORT, tags()), null);
  assertEquals(decidePush(SHORT, tags(), ON), null);
});

Deno.test("decidePush：她給了機會的推進，開不開都一樣", () => {
  const cases: [Partial<ReadTags>, string | null][] = [
    [{ inviteReadiness: "明確答應" }, "說定"],
    [{ inviteReadiness: "她自己提見面" }, "具體邀約"],
    [{ inviteReadiness: "含糊答應" }, "具體邀約"],
    [{ inviteReadiness: "她取消了", cancelHasAlternative: true }, "說定"],
    [{ inviteReadiness: "她取消了", cancelHasAlternative: false }, "改天"],
    [{ herMove: "開窗" }, "具體邀約"],
    [{ matchedEntries: ["B47"] }, "換地方"],
    // 本來就不推進的：婉拒過、猶豫、她心情差、紅燈、說太快了。
    [{ inviteReadiness: "婉拒過" }, null],
    [{ inviteReadiness: "猶豫" }, null],
    [{ herMoodBad: true }, null],
    [{ light: "red" }, null],
    [{ matchedEntries: ["B34"] }, null],
  ];
  for (const [overrides, expected] of cases) {
    const t = tags(overrides);
    const label = JSON.stringify(overrides);
    assertEquals(decidePush(LONG, t), expected, label);
    assertEquals(decidePush(LONG, t, ON), expected, label);
  }
});

function plan(options: Record<string, unknown>, t: ReadTags = tags()) {
  return planTurn(
    LONG,
    t,
    NO_SAFETY_HITS,
    undefined,
    stage(),
    { directions: true, awkwardFix: true, ...options },
  );
}

Deno.test("planTurn：沒開（沒給或 false）整份計畫跟今天一模一樣", () => {
  const today = plan({});
  assertEquals(today.push, "種子");
  assertEquals(plan({ noAutoSeed: false }), today);
});

Deno.test("planTurn：開了——推進是 null、第一張從種子變成接住；這一題走向夠分，張數不變，後面的接住照沒有推進的先後排走向", () => {
  const today = plan({});
  const on = plan({ noAutoSeed: true });
  assertEquals(shape(today.specs), [
    "推進(種子):-",
    "接住:-",
    "帶張力:-",
    "接住:問下去",
  ]);
  assertEquals(on.push, null);
  assertEquals(shape(on.specs), [
    "接住:-",
    "帶張力:-",
    "接住:問下去",
    "接住:兩個人",
  ]);
  assertEquals(on.specs.length, today.specs.length);
  assertEquals(on.specs.some((s) => s.task === "推進"), false);
  // 其他欄位（決定、判讀、條目、稱讚、訊號）都不變。
  assertEquals(
    { ...on, push: null, specs: [], directionStats: null },
    { ...today, push: null, specs: [], directionStats: null },
  );
});

Deno.test("planTurn：她給了機會時，開不開整份計畫都一樣（具體邀約照排第一張）", () => {
  const open = tags({ herMove: "開窗", matchedEntries: ["B13"] });
  const today = plan({}, open);
  assertEquals(today.push, "具體邀約");
  assertEquals(plan({ noAutoSeed: true }, open), today);
});

Deno.test("planTurn：黃燈聊開了，沒開排一張種子，開了三張都是接住", () => {
  const yellow = tags({ light: "yellow", replyWillingness: "medium" });
  assertEquals(shape(plan({}, yellow).specs)[0], "推進(種子):-");
  const on = plan({ noAutoSeed: true }, yellow);
  assertEquals(on.specs.length, 3);
  assertEquals(on.specs.every((s) => s.task === "接住"), true);
});

Deno.test("planTurn：開了之後排出來的卡，跟同樣內容的短對話今天排的一模一樣（短對話本來就沒有種子）", () => {
  for (
    const t of [
      tags(),
      tags({ light: "yellow", replyWillingness: "medium" }),
      tags({ herMove: "問他意見" }),
      tags({ herMove: "調侃" }),
      tags({ replyWillingness: "low" }),
    ]
  ) {
    const long = planTurn(LONG, t, NO_SAFETY_HITS, undefined, stage(), {
      directions: true,
      awkwardFix: true,
      noAutoSeed: true,
    });
    const short = planTurn(SHORT, t, NO_SAFETY_HITS, undefined, stage(), {
      directions: true,
      awkwardFix: true,
    });
    assertEquals(shape(long.specs), shape(short.specs), JSON.stringify(t));
    assertEquals(long.specs, short.specs, JSON.stringify(t));
  }
});

Deno.test("planTurn：張數不是每一題都不變——原本種子那一格變成接住之後排不到走向（例如她在問他，只排得到「問下去」）就照走向的規則拿掉，少一張，最少 3 張", () => {
  const asking = tags({ herMove: "問他意見" });
  const two = stage({
    worthyLines: [{ line: 1, label: "該不該換", kind: "問他" }],
  });
  const plan = (options: Record<string, unknown>) =>
    planTurn(LONG, asking, NO_SAFETY_HITS, undefined, two, {
      directions: true,
      awkwardFix: true,
      ...options,
    });
  const today = plan({});
  // 她直接問他：第一張排接住，種子在第二張。
  assertEquals(shape(today.specs), [
    "接住:-",
    "推進(種子):-",
    "帶張力:-",
    "接住:問下去",
  ]);
  const on = plan({ noAutoSeed: true });
  assertEquals(shape(on.specs), ["接住:-", "帶張力:-", "接住:問下去"]);
  assertEquals(on.specs.length, today.specs.length - 1);
  assertEquals(on.directionStats?.dropped, 1);
});
