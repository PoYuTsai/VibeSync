// 寫卡提示詞第二批（開關 ANALYZE_GUIDE_V3_WRITER_TIDY2；#127 規格第 5 節「字 10–13」，Bruce 2026-12-01「照規格的預設」）的純函式測試：
// 只改寫卡看到的那一份（A5 四行、B28 的寫法、標到 B28 時第一張接住多一段），說明看到的 B28 跟寫卡一致，說明書原文不動；新句子都有
// 外洩哨兵、一般的卡不會中。沒開時一字不差。從正式入口走的在 phase3_flags_handler_test.ts。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { GUIDE_V3_ENTRIES } from "./entries.ts";
import { GUIDE_V3_SECTIONS } from "./guide_text.ts";
import type { ReadTags } from "./read_tags.ts";
import type { CardSpec } from "./rules.ts";
import { toTurns } from "./turns.ts";
import {
  AWKWARD_FIX_ENTRY_WRITING,
  explainEntryWriting,
  twoStageEntryWriting,
  twoStageWriterSections,
  WRITER_TIDY2_AMOUNT_FROM,
  WRITER_TIDY2_AMOUNT_TO,
  WRITER_TIDY2_ASK_FROM,
  WRITER_TIDY2_ASK_TO,
  WRITER_TIDY2_B28_CARD_PART,
  WRITER_TIDY2_DROPPED_METHODS,
  WRITER_TIDY2_ENTRY_WRITING,
  WRITER_TIDY2_EXPLAIN_SENTINELS,
  WRITER_TIDY2_MATERIAL_LINE,
  WRITER_TIDY2_TEASE_LINE,
  WRITER_TIDY2_WRITER_SENTINELS,
  WRITER_TIDY_ENTRY_WRITING,
  writerEntryWriting,
  writeSystemPromptTwoStage,
  writeUserPromptTwoStage,
} from "./two_stage_prompts.ts";

/// 線上的寫卡組合（帶張力改寫法、寫卡瘦身、去尷尬、寫卡除雷）。
const LIVE = {
  tensionStyle: true,
  writerTrim: true,
  awkwardFix: true,
  writerTidy: true,
} as const;

const lineOf = (text: string, head: string) =>
  text.split("\n").find((l) => l.startsWith(head));

Deno.test("說明書原文不動：拿掉的三段、換掉的半句都照抄得到原文；B28 原文照舊", () => {
  const a5 = GUIDE_V3_SECTIONS.A5;
  for (const dropped of WRITER_TIDY2_DROPPED_METHODS) {
    assert(a5.includes(dropped.slice(1)), dropped);
  }
  assert(a5.includes("材料從她話裡的矛盾、疑點、誇張處長出來"));
  assert(a5.includes(WRITER_TIDY2_AMOUNT_FROM));
  assert(a5.includes(WRITER_TIDY2_ASK_FROM));
  const b28 = GUIDE_V3_ENTRIES.find((e) => e.id === "B28")!;
  assertEquals(
    b28.writing,
    "誠實、不承諾，順勢帶一句想見面聊聊看；這是種子，不給時間",
  );
  assertEquals(b28.trigger, "「你在找什麼」");
});

Deno.test("twoStageWriterSections：沒開（沒給、false）跟今天一字不差；兩段式原本、線上組合都只差四處（接住、材料、手法加一行、份量相當）", () => {
  for (const base of [{}, LIVE]) {
    const off = twoStageWriterSections(undefined, base).A5;
    assertEquals(
      twoStageWriterSections(undefined, { ...base, writerTidy2: false }).A5,
      off,
    );
    const on = twoStageWriterSections(undefined, {
      ...base,
      writerTidy2: true,
    }).A5;
    // 字 13：接住那一行。
    assert(lineOf(on, "- **接住**：")!.includes(WRITER_TIDY2_ASK_TO));
    // 字 10：材料那一行換新的、手法拿掉三種、下面多一行。
    assertEquals(lineOf(on, "  - 材料"), WRITER_TIDY2_MATERIAL_LINE);
    const methods = lineOf(on, "  - 手法輪流用：")!;
    for (const dropped of WRITER_TIDY2_DROPPED_METHODS) {
      assert(!methods.includes(dropped), dropped);
    }
    assertEquals(
      methods,
      "  - 手法輪流用：誇張解讀、反差、好笑的類比、用小故事回答。",
    );
    const lines = on.split("\n");
    assertEquals(lines[lines.indexOf(methods) + 1], WRITER_TIDY2_TEASE_LINE);
    // 字 12：份量相當那一行。
    assert(lineOf(on, "- 份量相當：")!.endsWith(WRITER_TIDY2_AMOUNT_TO));
    // 其他字一個都不變：把四處換回去就是沒開的那一份。
    const restored = on
      .replace(WRITER_TIDY2_ASK_TO, WRITER_TIDY2_ASK_FROM)
      .replace(WRITER_TIDY2_MATERIAL_LINE, lineOf(off, "  - 材料")!)
      .replace(
        `${methods}\n${WRITER_TIDY2_TEASE_LINE}`,
        lineOf(off, "  - 手法輪流用：")!,
      )
      .replace(WRITER_TIDY2_AMOUNT_TO, WRITER_TIDY2_AMOUNT_FROM);
    assertEquals(restored, off, JSON.stringify(base));
  }
});

Deno.test("寫卡的系統提示詞：只帶這一輪用得到的段落開時，任務定義不在系統提示詞，只差「份量相當」那一行", () => {
  const off = writeSystemPromptTwoStage(undefined, undefined, undefined, {
    ...LIVE,
    writerScoped: true,
  });
  const on = writeSystemPromptTwoStage(undefined, undefined, undefined, {
    ...LIVE,
    writerScoped: true,
    writerTidy2: true,
  });
  assert(on.includes(WRITER_TIDY2_AMOUNT_TO));
  assert(!off.includes(WRITER_TIDY2_AMOUNT_TO));
  assert(!on.includes(WRITER_TIDY2_ASK_TO));
  assert(!on.includes(WRITER_TIDY2_MATERIAL_LINE));
  assertEquals(
    on.replace(WRITER_TIDY2_AMOUNT_TO, WRITER_TIDY2_AMOUNT_FROM),
    off,
  );
});

Deno.test("條目寫法：寫卡與說明看到的 B28 換新的（觸發不變），其他條目照舊；跟寫卡除雷的 B44、去尷尬的 B04 各自獨立", () => {
  const b28 = GUIDE_V3_ENTRIES.find((e) => e.id === "B28")!;
  const b44 = GUIDE_V3_ENTRIES.find((e) => e.id === "B44")!;
  const b04 = GUIDE_V3_ENTRIES.find((e) => e.id === "B04")!;
  const b13 = GUIDE_V3_ENTRIES.find((e) => e.id === "B13")!;
  // 寫卡。
  assertEquals(writerEntryWriting({})(b28), twoStageEntryWriting(b28));
  assertEquals(
    writerEntryWriting({ writerTidy2: true })(b28),
    WRITER_TIDY2_ENTRY_WRITING.B28,
  );
  const all = writerEntryWriting({
    awkwardFix: true,
    writerTidy: true,
    writerTidy2: true,
  });
  assertEquals(all(b28), WRITER_TIDY2_ENTRY_WRITING.B28);
  assertEquals(all(b44), WRITER_TIDY_ENTRY_WRITING.B44);
  assertEquals(all(b04), AWKWARD_FIX_ENTRY_WRITING.B04);
  assertEquals(all(b13), twoStageEntryWriting(b13));
  // 說明：不用另外開寫卡除雷。
  assertEquals(explainEntryWriting({})(b28), b28.writing);
  assertEquals(
    explainEntryWriting({ writerTidy2: true })(b28),
    WRITER_TIDY2_ENTRY_WRITING.B28,
  );
  assertEquals(explainEntryWriting({ writerTidy2: true })(b44), b44.writing);
  assertEquals(
    explainEntryWriting({ writerTidy: true, writerTidy2: true })(b44),
    WRITER_TIDY_ENTRY_WRITING.B44,
  );
});

function tags(overrides: Partial<ReadTags> = {}): ReadTags {
  return {
    light: "green",
    herMove: "認真問",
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
    matchedEntries: ["B28"],
    readForUser: "",
    waitFor: "",
    ...overrides,
  } as ReadTags;
}

/// 她問他在這裡找什麼（句子全新）。
const TURNS = toTurns([
  { isFromMe: true, content: "你的狗好可愛" },
  { isFromMe: false, content: "謝謝 你在這裡是想找什麼樣的人" },
]);

const spec = (task: CardSpec["task"], overrides: Partial<CardSpec> = {}) =>
  ({
    task,
    method: "只用反應",
    voice: "照他",
    questionBudget: 0,
    push: null,
    angle: 0,
    answer: { main: { line: 1, with: [] } },
    ...overrides,
  }) as CardSpec;

/// 推進在前（第一張接住不是第一張）。
const CARDS: readonly CardSpec[] = [
  spec("推進", { push: "種子" }),
  spec("接住"),
  spec("接住", { angle: 1 }),
];

function user(
  options: { writerTidy2?: boolean; entries?: typeof GUIDE_V3_ENTRIES } = {},
) {
  return writeUserPromptTwoStage({
    turns: TURNS,
    tags: tags(),
    entries: options.entries ??
      GUIDE_V3_ENTRIES.filter((e) => e.id === "B28"),
    cards: CARDS,
    ...(options.writerTidy2 ? { writerTidy2: true } : {}),
  });
}
const specLinesOf = (text: string) =>
  text.split("\n").filter((l) => /^\d\. 任務：/.test(l));

Deno.test("寫卡的使用者訊息：標到 B28 時條目是新寫法、只有第一張接住多「可以帶一句想見面聊聊看（不給時間）」；其他字跟沒開一樣", () => {
  const off = user();
  const on = user({ writerTidy2: true });
  assert(off.includes("順勢帶一句想見面聊聊看；這是種子，不給時間"));
  assert(
    on.includes(`B28（「你在找什麼」）：${WRITER_TIDY2_ENTRY_WRITING.B28}`),
  );
  const lines = specLinesOf(on);
  assertEquals(
    lines.map((l) => l.includes(WRITER_TIDY2_B28_CARD_PART)),
    [false, true, false],
  );
  assertEquals(
    specLinesOf(off).some((l) => l.includes(WRITER_TIDY2_B28_CARD_PART)),
    false,
  );
  assertEquals(
    specLinesOf(on).map((l) =>
      l.replace(`｜${WRITER_TIDY2_B28_CARD_PART}`, "")
    ),
    specLinesOf(off),
  );
});

Deno.test("寫卡的使用者訊息：沒標到 B28 時開了也一字不差（規格不多那一段）", () => {
  const b13 = GUIDE_V3_ENTRIES.filter((e) => e.id === "B13");
  assertEquals(
    user({ writerTidy2: true, entries: b13 }),
    user({ entries: b13 }),
  );
  assertEquals(user({ writerTidy2: true, entries: [] }), user({ entries: [] }));
});

Deno.test("寫卡的使用者訊息：只帶這一輪用得到的段落開時，那一段的接住是改過的寫法", () => {
  const scoped = (writerTidy2: boolean) =>
    writeUserPromptTwoStage({
      turns: TURNS,
      tags: tags(),
      entries: [],
      cards: CARDS,
      awkwardFix: true,
      writerTidy: true,
      writerScoped: { tensionStyle: true, writerTrim: true },
      ...(writerTidy2 ? { writerTidy2: true } : {}),
    });
  assert(scoped(true).includes(WRITER_TIDY2_ASK_TO));
  assert(!scoped(false).includes(WRITER_TIDY2_ASK_TO));
});

/// 一般的卡：小提醒、想見面聊聊看本來就是要寫進卡片的話，不能被當成照抄。
const ORDINARY_CARDS: readonly string[] = [
  "在巷口那間 假日人超多 建議先訂位",
  "想認識聊得來的人 有機會見面聊聊看",
  "哈哈 被你發現了 我承認",
  "要不要訂位都可以 平日去比較好排",
  "我也是 被你虧完心情更好",
];

Deno.test("寫卡提示詞第二批的哨兵：每句都照抄自新加的字、至少 8 個字；一般的卡（含小提醒與想見面聊聊看）不會中；說明的哨兵是 B28 整句", () => {
  const added = [
    WRITER_TIDY2_ASK_TO,
    WRITER_TIDY2_MATERIAL_LINE,
    WRITER_TIDY2_TEASE_LINE,
    WRITER_TIDY2_AMOUNT_TO,
    WRITER_TIDY2_ENTRY_WRITING.B28,
    WRITER_TIDY2_B28_CARD_PART,
  ];
  for (const sentinel of WRITER_TIDY2_WRITER_SENTINELS) {
    assert(added.some((text) => text.includes(sentinel)), sentinel);
    assert([...sentinel].length >= 8, sentinel);
    for (const card of ORDINARY_CARDS) {
      assert(!card.includes(sentinel), `${sentinel} / ${card}`);
    }
  }
  // 每一處新加的字都有哨兵。
  for (const text of added) {
    assert(
      WRITER_TIDY2_WRITER_SENTINELS.some((s) => text.includes(s)),
      text,
    );
  }
  assertEquals([...WRITER_TIDY2_EXPLAIN_SENTINELS], [
    WRITER_TIDY2_ENTRY_WRITING.B28,
  ]);
});
