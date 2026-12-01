// 她說想去不算約（開關 ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT；#127 規格第 3 節「刀 5」，Bruce 2026-12-01「照規格的預設」）的純函式測試：
// 讀局面看到的「開窗」多一句定義、讀局面與計畫的 B13 觸發換成同一個說法，說明書原文不動；判讀照抄那一段就不給、一般判讀照給。
// 沒開時一字不差。從正式入口走的在 phase3_flags_handler_test.ts。
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { leakVariants } from "../../_shared/prompt_leak_harness.ts";
import { GUIDE_V3_ENTRIES } from "./entries.ts";
import { vetExplanation } from "./explain.ts";
import { finalizeCard, vetPlanText } from "./finalize.ts";
import { type GuideV3Plan, HOLD_WAIT_FALLBACK, planTurn } from "./plan.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import { decidePush } from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";
import {
  OPEN_WINDOW_READ_LEAK_SENTINELS,
  OPEN_WINDOW_READ_SENTINELS,
  OPEN_WINDOW_STRICT_B13_TRIGGER,
  OPEN_WINDOW_STRICT_NOTE,
  OPEN_WINDOW_STRICT_TRIGGER_LEAK_SENTINELS,
  OPEN_WINDOW_STRICT_TRIGGER_SENTINELS,
  openWindowStrictEntries,
  READ_TWO_STAGE_NOTES,
  readSystemPromptTwoStage,
  readSystemPromptTwoStageWithRelation,
  readTwoStageNotes,
  TWO_STAGE_WRITER_SENTINELS,
} from "./two_stage_prompts.ts";

/// 說明書原文的 B13（不動）。
const ORIGINAL_B13 = "她開窗（想去、說有空、問他時間）";

Deno.test("說明書原文不動：B13 的觸發照舊；新的觸發與「開窗」的定義是同一個說法", () => {
  const b13 = GUIDE_V3_ENTRIES.filter((e) => e.id === "B13");
  assertEquals(b13.length, 1);
  assertEquals(b13[0].trigger, ORIGINAL_B13);
  assertEquals(
    OPEN_WINDOW_STRICT_B13_TRIGGER,
    "她開窗（問他時間、說她有空、問他要不要一起）",
  );
  assertEquals(
    OPEN_WINDOW_STRICT_NOTE,
    "## herMove 的「開窗」\n開窗：她問他什麼時候有空、說她哪天有空、問他要不要一起，或主動提可以一起去。她只是說自己想去某個地方、問地點或怎麼去，不算開窗，算問他的事。",
  );
});

Deno.test("openWindowStrictEntries：只換 B13 的觸發，其他條目原封不動；說明書的 B13 不見或改了開頭就丟錯", () => {
  const out = openWindowStrictEntries();
  assertEquals(out.length, GUIDE_V3_ENTRIES.length);
  for (const [i, entry] of out.entries()) {
    if (entry.id === "B13") {
      assertEquals(entry, {
        ...GUIDE_V3_ENTRIES[i],
        trigger: OPEN_WINDOW_STRICT_B13_TRIGGER,
      });
    } else {
      assert(entry === GUIDE_V3_ENTRIES[i], entry.id);
    }
  }
  assertThrows(() =>
    openWindowStrictEntries(GUIDE_V3_ENTRIES.filter((e) => e.id !== "B13"))
  );
  assertThrows(() =>
    openWindowStrictEntries(
      GUIDE_V3_ENTRIES.map((e) =>
        e.id === "B13" ? { ...e, trigger: "她約他（想去、說有空）" } : e
      ),
    )
  );
});

Deno.test("readTwoStageNotes：沒開（沒給、空的、false）跟今天一字不差；開了只在最後多「開窗」那一段，甜話短回、不記帳不承諾的改法照舊", () => {
  assertEquals(readTwoStageNotes(), READ_TWO_STAGE_NOTES);
  assertEquals(readTwoStageNotes({}), READ_TWO_STAGE_NOTES);
  assertEquals(
    readTwoStageNotes({ openWindowStrict: false }),
    READ_TWO_STAGE_NOTES,
  );
  for (
    const base of [
      {},
      { sweetShort: true },
      { noIou: true },
      { sweetShort: true, noIou: true },
    ]
  ) {
    assertEquals(
      readTwoStageNotes({ ...base, openWindowStrict: true }),
      `${readTwoStageNotes(base)}\n\n${OPEN_WINDOW_STRICT_NOTE}`,
      JSON.stringify(base),
    );
  }
});

Deno.test("讀局面的系統提示詞：開了之後只差兩處——B13 那一行換成新的觸發、兩段式欄位說明後面多「開窗」那一段；關係訊號也開時一樣", () => {
  for (
    const build of [
      readSystemPromptTwoStage,
      readSystemPromptTwoStageWithRelation,
    ]
  ) {
    const off = build();
    assertEquals(build(undefined, undefined, undefined, {}), off);
    const on = build(undefined, openWindowStrictEntries(), undefined, {
      openWindowStrict: true,
    });
    assert(off.includes(`- B13：${ORIGINAL_B13}`));
    assert(!on.includes(ORIGINAL_B13));
    assert(on.includes(`- B13：${OPEN_WINDOW_STRICT_B13_TRIGGER}`));
    assert(on.includes(OPEN_WINDOW_STRICT_NOTE));
    assertEquals(
      on
        .replace(`\n\n${OPEN_WINDOW_STRICT_NOTE}`, "")
        .replace(
          `- B13：${OPEN_WINDOW_STRICT_B13_TRIGGER}`,
          `- B13：${ORIGINAL_B13}`,
        ),
      off,
    );
  }
});

function tags(overrides: Partial<ReadTags> = {}): ReadTags {
  return {
    light: "green",
    herMove: "問他的事",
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

const STAGE: TwoStageTags = {
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [{ line: 1, label: "那家甜點店", kind: "問他" }],
};

/// 她問他那家甜點店在哪（句子全新）。
const TURNS = toTurns([
  { isFromMe: true, content: "最近有發現什麼好吃的嗎" },
  { isFromMe: false, content: "你知道巷口新開的甜點店在哪嗎" },
]);

Deno.test("排卡規則不變：標成開窗照排具體邀約、標成問他的事不排推進（開關只改讀局面看到的定義）", () => {
  assertEquals(decidePush(TURNS, tags({ herMove: "開窗" })), "具體邀約");
  assertEquals(decidePush(TURNS, tags()), null);
});

Deno.test("planTurn：B13 有標到時，計畫給寫卡（含寫卡瘦身那份）的條目是新的觸發；其他欄位跟用原本條目的計畫一樣；沒標到時整份計畫一樣", () => {
  const open = tags({ herMove: "開窗", matchedEntries: ["B13"] });
  const options = { writerTrim: true };
  const today = planTurn(
    TURNS,
    open,
    NO_SAFETY_HITS,
    undefined,
    STAGE,
    options,
  );
  const on = planTurn(
    TURNS,
    open,
    NO_SAFETY_HITS,
    openWindowStrictEntries(),
    STAGE,
    options,
  );
  const b13 = (plan: GuideV3Plan) =>
    [
      ...plan.entries,
      ...(plan.writerEntries ?? []),
    ].filter((e) => e.id === "B13").map((e) => e.trigger);
  assertEquals(b13(today), [ORIGINAL_B13, ORIGINAL_B13]);
  assertEquals(b13(on), [
    OPEN_WINDOW_STRICT_B13_TRIGGER,
    OPEN_WINDOW_STRICT_B13_TRIGGER,
  ]);
  assertEquals(
    { ...on, entries: [], writerEntries: [] },
    { ...today, entries: [], writerEntries: [] },
  );
  const plain = tags();
  assertEquals(
    planTurn(
      TURNS,
      plain,
      NO_SAFETY_HITS,
      openWindowStrictEntries(),
      STAGE,
      options,
    ),
    planTurn(TURNS, plain, NO_SAFETY_HITS, undefined, STAGE, options),
  );
});

/// 只有提示詞才會寫的記號。
const PROMPT_ONLY_MARKERS: readonly string[] = [
  "herMove",
  "不算開窗",
  "或主動提可以一起去",
];

/// 一般判讀自己會講的話：不能被清掉。
const ORDINARY_JUDGMENTS: readonly string[] = [
  "她只是說自己想去那家甜點店，還沒有在約你。",
  "她問你什麼時候有空，這是她給的機會，可以直接約。",
  "她問你那家店在哪，先把地點告訴她。",
  "她說她週六有空，可以順勢約她。",
  "她想知道怎麼去，你可以先回答她。",
];

const PLAN: GuideV3Plan = {
  decision: "send",
  judgment: "她在問你事情。",
  reason: "照常回",
  waitFor: "",
  push: null,
  specs: [],
  entries: [],
  signals: {
    inviteReadiness: "沒機會",
    cold: { c1: false, herPerfunctoryStreak: 0 },
  },
};

function vetted(judgment: string, waitFor: string, extra: readonly string[]) {
  const removed: string[] = [];
  const out = vetPlanText(
    { ...PLAN, judgment, waitFor },
    (field) => removed.push(field),
    extra,
  );
  return { judgment: out.judgment, waitFor: out.waitFor, removed };
}

Deno.test("「開窗」那一段的哨兵：每句都照抄自那一段、帶只有提示詞才會寫的記號、至少 8 個字；整理過的那份一起比", () => {
  for (const sentinel of OPEN_WINDOW_READ_SENTINELS) {
    assert(OPEN_WINDOW_STRICT_NOTE.includes(sentinel), sentinel);
    assert(
      PROMPT_ONLY_MARKERS.some((marker) => sentinel.includes(marker)),
      `沒有提示詞記號：${sentinel}`,
    );
    assert([...sentinel].length >= 8, sentinel);
  }
  for (const sentinel of OPEN_WINDOW_READ_SENTINELS) {
    assert(OPEN_WINDOW_READ_LEAK_SENTINELS.includes(sentinel), sentinel);
  }
});

Deno.test("判讀檢查：照抄「開窗」那一段的各種寫法都不給；一般判讀照給；沒開時不比", () => {
  const missed: string[] = [];
  for (const sentinel of OPEN_WINDOW_READ_SENTINELS) {
    for (const variant of leakVariants(sentinel)) {
      const out = vetted(
        `她在問你，${variant}，可以接著聊。`,
        `等她${variant}再回`,
        OPEN_WINDOW_READ_LEAK_SENTINELS,
      );
      if (
        out.judgment !== "" || out.waitFor !== HOLD_WAIT_FALLBACK ||
        out.removed.join() !== "judgment,waitFor"
      ) missed.push(variant);
    }
  }
  assertEquals(missed, []);
  for (const judgment of ORDINARY_JUDGMENTS) {
    assertEquals(
      vetted(judgment, "", OPEN_WINDOW_READ_LEAK_SENTINELS),
      { judgment, waitFor: "", removed: [] },
      judgment,
    );
  }
  // 沒開：照抄那一段也不在這份檢查裡（跟今天一樣，只比原本的哨兵）。
  const copied = `她在問你。${OPEN_WINDOW_READ_SENTINELS[2]}。`;
  assertEquals(vetted(copied, "", []).judgment, copied);
});

// ── B13 新觸發句的外洩哨兵（Codex 主審第 1 輪 P2）─────────────────────────────

Deno.test("B13 新觸發句的哨兵：每條照抄自新觸發、帶只有提示詞才會寫的記號、至少 8 個字；整理過的那份一起比", () => {
  assertEquals(OPEN_WINDOW_STRICT_TRIGGER_SENTINELS.length, 2);
  for (const sentinel of OPEN_WINDOW_STRICT_TRIGGER_SENTINELS) {
    assert(OPEN_WINDOW_STRICT_B13_TRIGGER.includes(sentinel), sentinel);
    assert(
      sentinel.startsWith("她開窗（") || sentinel.includes("、說她有空、"),
      `沒有提示詞記號：${sentinel}`,
    );
    assert(
      [...sentinel.normalize("NFKC").replace(/\s+/g, "")].length >= 8,
      sentinel,
    );
    assert(
      OPEN_WINDOW_STRICT_TRIGGER_LEAK_SENTINELS.includes(sentinel),
      sentinel,
    );
  }
});

function writtenCard(message: string) {
  return {
    card: 1,
    messages: [message],
    hasInventedDetail: false,
    expectedReaction: "",
  };
}

/// 開關開時三邊多比的哨兵：讀局面是「開窗」那一段加 B13 新觸發句，寫卡與說明是 B13 新觸發句（stream_flow.ts）。
const READ_EXTRA = [
  ...OPEN_WINDOW_READ_LEAK_SENTINELS,
  ...OPEN_WINDOW_STRICT_TRIGGER_LEAK_SENTINELS,
];
const WRITER_EXTRA = [
  ...TWO_STAGE_WRITER_SENTINELS,
  ...OPEN_WINDOW_STRICT_TRIGGER_LEAK_SENTINELS,
];

Deno.test("判讀、卡片、說明照抄 B13 新觸發句（整句與各種寫法）都不給；同一段字沒給這份哨兵（沒開）時照給；一般的判讀、卡片、說明照給", () => {
  const copies = [
    OPEN_WINDOW_STRICT_B13_TRIGGER,
    ...OPEN_WINDOW_STRICT_TRIGGER_SENTINELS.flatMap((s) => leakVariants(s)),
  ];
  const missed: string[] = [];
  for (const copy of copies) {
    const judgment = `她在約你，${copy}，可以接著聊。`;
    if (vetted(judgment, "", READ_EXTRA).judgment !== "") {
      missed.push(`判讀：${copy}`);
    }
    if (vetted(judgment, "", OPEN_WINDOW_READ_LEAK_SENTINELS).judgment === "") {
      missed.push(`判讀（沒有這份哨兵也擋，測不到）：${copy}`);
    }
    const card = finalizeCard(
      writtenCard(`${copy} 那就這週末吧`),
      { voice: "預設" },
      "",
      WRITER_EXTRA,
    );
    if (card.ok || card.reason !== "prompt_leak") missed.push(`卡片：${copy}`);
    const control = finalizeCard(
      writtenCard(`${copy} 那就這週末吧`),
      { voice: "預設" },
      "",
      TWO_STAGE_WRITER_SENTINELS,
    );
    if (!control.ok) missed.push(`卡片（沒有這份哨兵也擋，測不到）：${copy}`);
    const explanation = `她${copy}，所以可以直接約。`;
    if (
      vetExplanation(explanation, OPEN_WINDOW_STRICT_TRIGGER_LEAK_SENTINELS).ok
    ) {
      missed.push(`說明：${copy}`);
    }
    if (!vetExplanation(explanation).ok) {
      missed.push(`說明（沒有這份哨兵也擋，測不到）：${copy}`);
    }
  }
  assertEquals(missed, []);
  for (const judgment of ORDINARY_JUDGMENTS) {
    assertEquals(vetted(judgment, "", READ_EXTRA).judgment, judgment);
  }
  for (
    const message of [
      "你哪天有空 我們一起去吃",
      "週六我有空 要不要一起去",
      "我問一下時間 再跟你說",
    ]
  ) {
    assert(
      finalizeCard(writtenCard(message), { voice: "預設" }, "", WRITER_EXTRA)
        .ok,
      message,
    );
  }
  for (
    const explanation of [
      "她問你什麼時候有空，直接給時間就好。",
      "她說她週六有空，這是她在給你機會。",
    ]
  ) {
    assert(
      vetExplanation(explanation, OPEN_WINDOW_STRICT_TRIGGER_LEAK_SENTINELS).ok,
      explanation,
    );
  }
});
