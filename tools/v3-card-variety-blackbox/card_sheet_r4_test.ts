// 第 4 輪的盲選表（#127 規格第 8 節；Bruce 2026-12-01 看過 #142 主審第 1 輪後決定照第 2、3 輪的逐張混排）：題目自己的背景、混進去的
// 舊題（第 2、3 輪整題的一塊）、出表前量第一張卡，以及接上 card_score.ts 的算分。
import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import {
  buildSheets,
  firstCardCheck,
  INVENTED_NOTE,
  lineOf,
  type OldBlock,
  oldBlocksFrom,
  sha256,
  type SheetKeyRow,
  type SheetQuestion,
  type SheetRecord,
} from "./card_sheet.ts";
import {
  readReplies,
  report,
  scoreSheets,
  situationsOf,
} from "./card_score.ts";
import { loadQuestionSet, questionCases } from "./question_set.ts";

const BASE = "arm-base";
const NEXT = "arm-next";

/// 一筆分析紀錄。卡上的字不帶臂名（A、B 只是方便看），才測得出表上有沒有印出是哪一版。
function record(
  caseId: string,
  arm: string,
  repeat: number,
  kinds: readonly string[],
  over: Partial<SheetRecord> = {},
): SheetRecord {
  return {
    caseId,
    arm,
    repeat,
    status: 200,
    decision: "ok",
    errorCode: null,
    cardsPlanned: kinds.length,
    removed: 0,
    cards: kinds.map((kind, i) => ({
      slot: i + 1,
      messages: [
        `${caseId} ${arm === BASE ? "A" : "B"} r${repeat} 第${i + 1}張 ${kind}`,
      ],
    })),
    specs: kinds.map((_, i) => ({ task: "接住", direction: `方向${i + 1}` })),
    ...over,
  };
}

const PARTNER = {
  meetingContext: "已是伴侶",
  duration: "一個月+",
  goal: "維持熱度",
};
const Q: SheetQuestion[] = [
  { id: "q1", messages: [{ isFromMe: false, content: "第一題她說的" }] },
  {
    id: "q2",
    messages: [
      { isFromMe: true, content: "寶貝 在幹嘛" },
      { isFromMe: false, content: "想你" },
    ],
    ownBackground: PARTNER,
  },
  { id: "q3", messages: [{ isFromMe: false, content: "第三題她說的" }] },
];

/// 三題 × 兩次 × 兩版；新版少一張（像撒嬌只出兩張）。
const RECORDS: SheetRecord[] = Q.flatMap((q) =>
  [1, 2].flatMap((repeat) => [
    record(q.id, BASE, repeat, ["讚", "普", "尷"]),
    record(q.id, NEXT, repeat, ["讚", "普"]),
  ])
);

const build = (over: Partial<Parameters<typeof buildSheets>[0]> = {}) =>
  buildSheets({
    questions: Q,
    records: RECORDS,
    base: BASE,
    next: NEXT,
    repeats: 2,
    parts: 2,
    seed: 7,
    old: [],
    oldPerPart: 0,
    ...over,
  });

/// 一份裡的每一題：key 的 question 是題號。
const blocksOf = (key: readonly SheetKeyRow[], part: number) => [
  ...Map.groupBy(key.filter((k) => k.part === part), (k) => k.question)
    .values(),
];

Deno.test("第 4 輪逐張混排：同一題同一次兩版的卡混在一起，同一題的兩次在不同份；表上不寫哪一版；卡在一份裡連號", async () => {
  const { parts, key } = await build();
  for (const p of [1, 2]) {
    const rows = key.filter((k) => k.part === p);
    assertEquals(rows.map((k) => k.n), rows.map((_, i) => i + 1));
    const blocks = blocksOf(key, p);
    assertEquals(blocks.map((b) => b[0].caseId).sort(), ["q1", "q2", "q3"]);
    for (const block of blocks) {
      assertEquals(new Set(block.map((k) => k.caseId)).size, 1);
      assertEquals(new Set(block.map((k) => k.repeat)).size, 1);
      // 兩版的卡都在同一題底下：看不出哪幾張是同一組，也數不出各版幾張。
      assertEquals(
        new Set(block.flatMap((k) => k.sources.map((s) => s.arm))),
        new Set([BASE, NEXT]),
      );
      assertEquals(block.length, 5);
    }
    for (const row of rows) {
      assert(
        parts[p - 1].includes(`(${row.n}) ${lineOf(row.messages, false)}`),
      );
    }
  }
  for (const q of Q) {
    const partsOf = new Set(
      key.filter((k) => k.caseId === q.id).map((k) => `${k.part}#${k.repeat}`),
    );
    assertEquals(partsOf.size, 2, q.id);
    assertEquals(
      new Set(key.filter((k) => k.caseId === q.id).map((k) => k.part)).size,
      2,
      q.id,
    );
  }
  for (const markdown of parts) {
    assert(!markdown.includes(BASE) && !markdown.includes(NEXT));
    assert(!markdown.includes("**第 1 組**"));
  }
});

Deno.test("題目自己的背景印在題目開頭，沒有的不印；AI 編的細節照實註明", async () => {
  const records = RECORDS.map((r) =>
    r.caseId === "q1" && r.arm === NEXT && r.repeat === 1
      ? {
        ...r,
        cards: r.cards.map((c) =>
          c.slot === 1 ? { ...c, hasInventedDetail: true } : c
        ),
      }
      : r
  );
  const { parts } = await build({ records });
  const all = parts.join("\n");
  assertEquals(
    all.split("（背景：已是伴侶、一個月+、維持熱度）").length - 1,
    2,
  );
  for (const markdown of parts) {
    for (const block of markdown.split("**第 ").slice(1)) {
      assertEquals(block.includes("（背景："), block.includes("寶貝 在幹嘛"));
    }
  }
  assertEquals(all.split(INVENTED_NOTE).length - 1, 1);
});

/// 表頭的回覆說明：#142 主審第 2 輪 P1 之前與之後。
const OLD_INSTRUCTION =
  "回這一行就好：代碼留著，把「…」換成編號；沒有就寫「無」，要補充說明放在括號裡。";
const NEW_INSTRUCTION =
  "回這一行就好：代碼留著，把「…」換成編號；沒有就寫「無」。代碼那一行只寫編號，要補充說明請另起一行。";

/// 代碼（只雜湊表的內文）跟改之前一樣；整份表把說明那一句換回舊的，雜湊也跟改之前一樣。
async function sameAsBefore(
  out: Awaited<ReturnType<typeof buildSheets>>,
  before: readonly (readonly [string, string])[],
): Promise<void> {
  assertEquals(out.sheets.map((s) => s.code), before.map(([code]) => code));
  for (const [i, markdown] of out.parts.entries()) {
    assert(markdown.includes(NEW_INSTRUCTION));
    assertEquals(
      await sha256(markdown.replace(NEW_INSTRUCTION, OLD_INSTRUCTION)),
      before[i][1],
    );
    assertEquals(await sha256(markdown), out.sheets[i].sha256);
  }
}

Deno.test("沒有舊題要混時，跟改之前的逐張表一字不差：用改之前（a2ab56b）的 card_sheet.ts 算同一份輸入，兩份表的代碼與雜湊鎖在這裡；只有表頭回覆說明那一句改過（#142 主審第 2 輪 P1），換回舊的那句就跟當時的雜湊一樣（第 1–3 輪不受影響）", async () => {
  const questions = Q.map(({ id, messages }) => ({ id, messages }));
  const old = Q.flatMap((q, i) => [
    {
      sheet: "older",
      n: i * 3 + 1,
      caseId: q.id,
      messages: [`${q.id} 舊卡一`],
      label: "打勾" as const,
    },
    {
      sheet: "older",
      n: i * 3 + 2,
      caseId: q.id,
      messages: [`${q.id} 舊卡二`],
      label: "普通" as const,
    },
    {
      sheet: "older",
      n: i * 3 + 3,
      caseId: q.id,
      messages: [`${q.id} 舊卡三`],
      label: "尷尬" as const,
    },
  ]);
  const plain = await build({ questions, batch: "lock" });
  await sameAsBefore(plain, [
    [
      "6759416B",
      "827d0c6b44f0b9016d4bd65be625b7929dbc4df1a4b9647c268f08e6a1f6fc45",
    ],
    [
      "164592C3",
      "75e5eeb42f8049d76e916bcdb665d2008f7a858824456291cade32282a5abb6a",
    ],
  ]);
  // 混同一題的舊卡（第 1–3 輪的做法）也一樣。
  const withOld = await build({ questions, old, oldPerPart: 1, batch: "lock" });
  await sameAsBefore(withOld, [
    [
      "49388FAD",
      "9276bf8dcf4f2a209cf27345f41fd04a1f8274ffbd7490f05f92d87ef7cc0fd4",
    ],
    [
      "F0C86F60",
      "651fa715a28534718eb44b020bb3e6c8e63ae17ae5c45c40cda5828df365c531",
    ],
  ]);
  // 明寫不混舊題，結果一樣。
  assertEquals(
    await build({
      questions,
      batch: "lock",
      oldBlocks: [],
      oldBlocksPerPart: 0,
    }),
    plain,
  );
  assert(!plain.parts.join("\n").includes("（背景："));
});

// ---------------------------------------------------------------------------
// 舊題（第 2、3 輪整題的一塊）
// ---------------------------------------------------------------------------

const OLD_CODE = "OLD00001";
const oldRow = (
  n: number,
  caseId: string,
  sources: [string, number][],
  text: string,
): SheetKeyRow => ({
  part: 1,
  n,
  question: 1,
  caseId,
  repeat: 1,
  sources: sources.map(([arm, slot]) => ({
    arm,
    slot,
    task: "接住",
    direction: null,
  })),
  messages: [text],
  old: null,
});
const OLD_KEY = {
  from: "r2-r1",
  round: 2,
  sheets: [{ code: OLD_CODE, sha256: "x" }],
  rows: [
    oldRow(1, "old_x", [["甲", 1]], "舊x 甲一 讚"),
    oldRow(2, "old_x", [["甲", 2]], "舊x 甲二"),
    oldRow(3, "old_x", [["乙", 1]], "舊x 乙一 尷"),
    // 兩版一字不差：當時只印一行。
    oldRow(4, "old_x", [["甲", 3], ["乙", 2]], "舊x 一樣 讚"),
    oldRow(5, "old_y", [["甲", 1]], "舊y 甲"),
    oldRow(6, "old_y", [["乙", 1]], "舊y 乙 讚"),
    // 當時混進去的舊卡：沒有來源，不算那一輪的題。
    {
      ...oldRow(7, "old_y", [], "更早的卡"),
      old: { sheet: "older", n: 3, label: "打勾" as const },
    },
    // old_w 只有甲的第 1 張上表（第 2 張沒上）：整塊不收。
    oldRow(8, "old_w", [["甲", 1]], "舊w 一"),
  ],
};
const oldRecord = (
  caseId: string,
  arm: string,
  cards: SheetRecord["cards"],
): SheetRecord => ({
  caseId,
  arm,
  repeat: 1,
  status: 200,
  decision: "ok",
  errorCode: null,
  cardsPlanned: cards.length,
  removed: 0,
  cards,
  specs: [],
});
const OLD_RECORDS: SheetRecord[] = [
  oldRecord("old_x", "甲", [
    { slot: 1, messages: ["舊x 甲一 讚"], hasInventedDetail: true },
    { slot: 2, messages: ["舊x 甲二"] },
    { slot: 3, messages: ["舊x 一樣 讚"] },
  ]),
  oldRecord("old_x", "乙", [
    { slot: 1, messages: ["舊x 乙一 尷"] },
    { slot: 2, messages: ["舊x 一樣 讚"] },
  ]),
  oldRecord("old_y", "甲", [{ slot: 1, messages: ["舊y 甲"] }]),
  oldRecord("old_y", "乙", [{ slot: 1, messages: ["舊y 乙 讚"] }]),
  oldRecord("old_w", "甲", [
    { slot: 1, messages: ["舊w 一"] },
    { slot: 2, messages: ["舊w 二"] },
  ]),
  // 沒有上表（例：被 --drop 拿掉）：不收。
  oldRecord("old_z", "甲", [{ slot: 1, messages: ["舊z"] }]),
];
const OLD_QUESTIONS = new Map([
  ["old_x", [{ isFromMe: false, content: "舊題 x" }]],
  ["old_y", [{ isFromMe: false, content: "舊題 y" }]],
  ["old_w", [{ isFromMe: false, content: "舊題 w" }]],
  ["old_z", [{ isFromMe: false, content: "舊題 z" }]],
]);
// 當時的標記：1、4 打勾，6 尷尬，其他普通。
const OLD_REPLY = readReplies([OLD_CODE], [`${OLD_CODE} 打勾 1 4 尷尬 6\n`]);
const oldBlocks = (over: Partial<Parameters<typeof oldBlocksFrom>[0]> = {}) =>
  oldBlocksFrom({
    key: OLD_KEY,
    records: OLD_RECORDS,
    questions: OLD_QUESTIONS,
    replies: OLD_REPLY,
    ...over,
  });

Deno.test("舊題：從對照表、那一輪的紀錄與 Bruce 的回覆，拼回那一題那一次的一塊（兩版、一字不差的一行）；標記照回覆、AI 編的細節照紀錄；沒有整塊上表的不收", () => {
  const blocks = oldBlocks();
  assertEquals(blocks.map((b) => b.caseId), ["old_x", "old_y"]);
  assertEquals(blocks[0], {
    from: "r2-r1",
    round: 2,
    caseId: "old_x",
    repeat: 1,
    messages: [{ isFromMe: false, content: "舊題 x" }],
    cards: [
      {
        sheet: OLD_CODE,
        n: 1,
        messages: ["舊x 甲一 讚"],
        hasInventedDetail: true,
        label: "打勾",
      },
      { sheet: OLD_CODE, n: 2, messages: ["舊x 甲二"], label: "普通" },
      { sheet: OLD_CODE, n: 3, messages: ["舊x 乙一 尷"], label: "普通" },
      { sheet: OLD_CODE, n: 4, messages: ["舊x 一樣 讚"], label: "打勾" },
    ],
  });
  assertEquals(blocks[1].cards.map((c) => c.label), ["普通", "尷尬"]);
});

Deno.test("舊題：字對不上、回覆少一份、編號不在表上、同一張寫兩次，都丟錯，不拿對不上的資料量一致性；舊標記跟新回覆用同一個讀法", () => {
  const changed = OLD_RECORDS.map((r) =>
    r.caseId === "old_y" && r.arm === "乙"
      ? { ...r, cards: [{ slot: 1, messages: ["改過的字"] }] }
      : r
  );
  assertThrows(() => oldBlocks({ records: changed }), Error, "字不一樣");
  assertThrows(() => oldBlocks({ replies: new Map() }), Error, OLD_CODE);
  assertThrows(
    () =>
      oldBlocks({
        replies: new Map([[OLD_CODE, { ticked: [9], awkward: [] }]]),
      }),
    Error,
    "表上沒有",
  );
  assertThrows(
    () =>
      oldBlocks({
        replies: new Map([[OLD_CODE, { ticked: [1], awkward: [1] }]]),
      }),
    Error,
    "寫了兩次",
  );
  // 舊題的回覆也是 readReplies 讀的：別的文字、括號裡像編號的都停下來（#142 主審第 1–3 輪）。
  assertThrows(
    () => readReplies([OLD_CODE], [`附錄\n${OLD_CODE} 打勾 1 4 尷尬 6`]),
    Error,
    "不是這一批表的代碼開頭",
  );
  assertThrows(
    () => readReplies([OLD_CODE], [`${OLD_CODE} 打勾 1 尷尬 6（２－３）`]),
    Error,
    "看不懂",
  );
});

Deno.test("舊題的回覆檔 old_replies_r2_r3.txt：就是查核文件附錄那七行、一字不差；要用第 2、3 輪全部的代碼一次讀，只用一輪的代碼讀會停下來", async () => {
  const file = await Deno.readTextFile(
    new URL("./old_replies_r2_r3.txt", import.meta.url),
  );
  const doc = await Deno.readTextFile(
    new URL(
      "../../docs/reviews/2026-12-01-reply-card-phase3-records-check.md",
      import.meta.url,
    ),
  );
  const lines = file.trim().split("\n");
  assertEquals(lines.length, 7);
  assertEquals(
    lines,
    doc.split("\n").filter((line) => /^[0-9A-F]{8} 打勾 /.test(line)),
  );
  const round2 = ["73A901DB", "69CFDE21", "A2A593A3", "F1AAF29D"];
  const round3 = ["2395B890", "8909369F", "5C9C6AD4"];
  const replies = readReplies([...round2, ...round3], [file]);
  assertEquals(replies.size, 7);
  assertThrows(
    () => readReplies(round2, [file]),
    Error,
    "不是這一批表的代碼開頭",
  );
});

Deno.test("混進去的舊題：每一份 N 塊、每一題最多一塊、不標示、不印背景；key 帶當時的代碼、編號與標記，來源是空的；不夠就丟錯；不能是這一輪的題", async () => {
  const pool: OldBlock[] = [
    ...oldBlocks(),
    // 同一題的另一次：每一題最多拿一塊。
    { ...oldBlocks()[0], repeat: 2 },
  ];
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const picked = (await build({ seed, oldBlocks: pool, oldBlocksPerPart: 1 }))
      .key.filter((k) => k.old);
    assertEquals(
      new Set(picked.map((k) => k.caseId)),
      new Set(["old_x", "old_y"]),
      `${seed}`,
    );
    assertEquals(picked.filter((k) => k.caseId === "old_x").length, 4);
  }
  const { parts, key } = await build({ oldBlocks: pool, oldBlocksPerPart: 1 });
  for (const p of [1, 2]) {
    const mine = key.filter((k) => k.part === p && k.old);
    assertEquals(new Set(mine.map((k) => k.question)).size, 1);
    for (const k of mine) {
      assertEquals(k.sources, []);
      assertEquals(k.repeat, 0);
    }
    // 一份裡是三題新的加一題舊的。
    assertEquals(blocksOf(key, p).length, 4);
  }
  assertEquals(
    key.filter((k) => k.caseId === "old_x").map((k) => k.old).sort((a, b) =>
      a!.n - b!.n
    ),
    [
      { sheet: OLD_CODE, n: 1, label: "打勾" },
      { sheet: OLD_CODE, n: 2, label: "普通" },
      { sheet: OLD_CODE, n: 3, label: "普通" },
      { sheet: OLD_CODE, n: 4, label: "打勾" },
    ],
  );
  const all = parts.join("\n");
  assert(all.includes("- 她：舊題 x") && all.includes("- 她：舊題 y"));
  assert(!all.includes(OLD_CODE) && !all.includes("舊題 w"));
  assert(all.includes(`舊x 甲一 讚${INVENTED_NOTE}`));
  assertEquals(all.split("（背景：").length - 1, 2);
  await assertRejects(
    () => build({ oldBlocks: pool, oldBlocksPerPart: 2 }),
    Error,
    "舊題不夠",
  );
  const same = { ...oldBlocks()[0], caseId: "q1" };
  await assertRejects(
    () => build({ oldBlocks: [same, oldBlocks()[1]], oldBlocksPerPart: 1 }),
    Error,
    "舊題不夠",
  );
});

// ---------------------------------------------------------------------------
// 第一張卡的等待（#127 規格第 8 節第 7 點；跟第 3 輪一樣：新版比現在多不超過 7 秒）
// ---------------------------------------------------------------------------

const timed = (arm: string, ms: (number | null)[], cards = 2) =>
  ms.map((firstCardMs, i) => ({
    ...record(`t${i}`, arm, 1, Array.from({ length: cards }, () => "普")),
    firstCardMs,
  }));

Deno.test("第一張卡：新版的中位數與第 90 百分位都比現在多不超過 7 秒才過；剛好 7 秒算過", () => {
  const base = timed(BASE, [3000, 3200, 3400, 4000, 9000]);
  const ok = firstCardCheck(
    [...base, ...timed(NEXT, [5000, 5200, 5400, 6000, 16000])],
    BASE,
    NEXT,
  );
  assertEquals(ok.base, { count: 5, medianMs: 3400, p90Ms: 9000 });
  assertEquals(ok.missing, []);
  assertEquals([ok.next.medianMs, ok.next.p90Ms], [5400, 16000]);
  assert(ok.ok);
  // 中位數剛好多 7000 毫秒：過。
  assert(
    firstCardCheck(
      [...base, ...timed(NEXT, [9000, 9000, 10400, 11000, 12000])],
      BASE,
      NEXT,
    ).ok,
  );
  // 第 90 百分位多 7001 毫秒：不過。
  assert(
    !firstCardCheck(
      [...base, ...timed(NEXT, [5000, 5200, 5400, 6000, 16001])],
      BASE,
      NEXT,
    ).ok,
  );
  // 中位數多 7001 毫秒：不過。
  assert(
    !firstCardCheck(
      [...base, ...timed(NEXT, [9000, 9000, 10401, 11000, 12000])],
      BASE,
      NEXT,
    ).ok,
  );
});

Deno.test("第一張卡：母體是出了卡、分析跑完的每一筆（含之後用 --drop 拿掉的）；母體裡缺秒數或秒數不合理就不過，列出題、次、臂（#142 主審第 1 輪 P2）", () => {
  const base = timed(BASE, [3000, 3000, 3000]);
  // 沒出卡的不在母體裡。
  const noCard = timed(NEXT, [60000], 0);
  const fine = firstCardCheck(
    [...base, ...timed(NEXT, [4000]), ...noCard],
    BASE,
    NEXT,
  );
  assertEquals(fine.next, { count: 1, medianMs: 4000, p90Ms: 4000 });
  assertEquals(fine.missing, []);
  assert(fine.ok);
  // 有卡卻沒有秒數、負的、不是有限的：都不過，列出是哪一筆。
  for (const bad of [null, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const check = firstCardCheck(
      [...base, ...timed(NEXT, [4000, bad])],
      BASE,
      NEXT,
    );
    assertEquals(check.missing, [`t1#1 ${NEXT}`], String(bad));
    assertEquals(check.next, { count: 1, medianMs: 4000, p90Ms: 4000 });
    assert(!check.ok, String(bad));
  }
  // 對照缺也一樣。
  assertEquals(
    firstCardCheck([...timed(BASE, [null]), ...timed(NEXT, [4000])], BASE, NEXT)
      .missing,
    [`t0#1 ${BASE}`],
  );
  // 分析中途出錯的不在母體裡（本來就進不了表）。
  const errored = timed(NEXT, [null]).map((r) => ({
    ...r,
    caseId: "err",
    errorCode: "STREAM_ERROR",
  }));
  assert(
    firstCardCheck([...base, ...timed(NEXT, [4000]), ...errored], BASE, NEXT)
      .ok,
  );
  // 沒寫完、會被 --drop 拿掉的那一筆照樣算：它很慢，新版的第 90 百分位就跟著變慢。
  const slowDropped = timed(NEXT, [30000]).map((r) => ({
    ...r,
    caseId: "dropped",
    cardsPlanned: 5,
  }));
  const withDropped = firstCardCheck(
    [...base, ...timed(NEXT, [4000, 4000]), ...slowDropped],
    BASE,
    NEXT,
  );
  assertEquals(withDropped.next.p90Ms, 30000);
  assert(!withDropped.ok);
  // 一版一次秒數都沒有（全部缺）：不過。
  assert(
    !firstCardCheck([...base, ...timed(NEXT, [null, null])], BASE, NEXT).ok,
  );
});

// ---------------------------------------------------------------------------
// 接上算分（card_score.ts）
// ---------------------------------------------------------------------------

/// Bruce 照卡上的字標：有「讚」打勾、有「尷」尷尬，其他普通。
const labelByText = (text: string) =>
  text.includes("讚") ? "打勾" : text.includes("尷") ? "尷尬" : "普通";

Deno.test("算分接得上：第 4 輪逐張混排照 card_score.ts 算每張卡的尷尬率、整組的兩個數字（從逐張的標記算）、各局面與舊題的一致率；樣本不足不判定", async () => {
  // 現在：q1#1 讚普尷、q1#2 讚普普、q2#1 尷普普、q2#2 讚讚普；新版：q1#1 讚普、q1#2 普普、q2#1 讚尷、q2#2 讚普。
  const two = Q.slice(0, 2);
  const kinds: Record<string, string[]> = {
    [`q1${BASE}1`]: ["讚", "普", "尷"],
    [`q1${BASE}2`]: ["讚", "普", "普"],
    [`q2${BASE}1`]: ["尷", "普", "普"],
    [`q2${BASE}2`]: ["讚", "讚", "普"],
    [`q1${NEXT}1`]: ["讚", "普"],
    [`q1${NEXT}2`]: ["普", "普"],
    [`q2${NEXT}1`]: ["讚", "尷"],
    [`q2${NEXT}2`]: ["讚", "普"],
  };
  const records = two.flatMap((q) =>
    [1, 2].flatMap((repeat) =>
      [BASE, NEXT].map((arm) =>
        record(q.id, arm, repeat, kinds[`${q.id}${arm}${repeat}`])
      )
    )
  );
  const { sheets, key } = await build({
    questions: two,
    records,
    oldBlocks: oldBlocks(),
    oldBlocksPerPart: 1,
  });
  const replyText = sheets.map(({ code }, i) => {
    const rows = key.filter((k) => k.part === i + 1);
    const pick = (label: string) =>
      rows.filter((k) => labelByText(k.messages[0]) === label).map((k) => k.n);
    const list = (ns: number[]) => ns.length === 0 ? "無" : ns.join(" ");
    return `${code} 打勾 ${list(pick("打勾"))} 尷尬 ${list(pick("尷尬"))}`;
  }).join("\n");
  const found = readReplies(sheets.map((s) => s.code), [replyText]);
  const score = scoreSheets({
    key,
    replies: new Map(sheets.map((s, i) => [i + 1, found.get(s.code)!])),
    base: BASE,
    next: NEXT,
    round: 4,
    drop: [],
    situationOf: new Map([["q1", "甲局面"], ["q2", "乙局面"]]),
  });
  assertEquals(score.arms[BASE], {
    cards: 12,
    ticked: 4,
    awkward: 2,
    plain: 6,
    groups: 4,
    passed: 1,
    withTicked: 3,
    withAwkward: 2,
  });
  assertEquals(score.arms[NEXT], {
    cards: 8,
    ticked: 3,
    awkward: 1,
    plain: 4,
    groups: 4,
    passed: 0,
    withTicked: 3,
    withAwkward: 1,
  });
  assertAlmostEquals(score.awkwardDiffPp, 12.5 - 200 / 12, 1e-6);
  assertEquals(score.bySituation, {
    [`${BASE}｜甲局面`]: { cards: 6, awkward: 1, groups: 2, withAwkward: 1 },
    [`${BASE}｜乙局面`]: { cards: 6, awkward: 1, groups: 2, withAwkward: 1 },
    [`${NEXT}｜甲局面`]: { cards: 4, awkward: 0, groups: 2, withAwkward: 0 },
    [`${NEXT}｜乙局面`]: { cards: 4, awkward: 1, groups: 2, withAwkward: 1 },
  });
  // 舊題：舊x 甲一 讚（打勾→打勾）、甲二（普通→普通）、乙一 尷（普通→尷尬）、一樣 讚（打勾→打勾）；舊y 甲（普通→普通）、
  // 乙 讚（尷尬→打勾）。
  assertEquals([score.repeatability.same, score.repeatability.total], [4, 6]);
  assert(score.verdict.startsWith("樣本不足，不判定"));
  assert(score.verdict.includes("第 4 輪要 19 題"));
  const text = report(score, BASE, NEXT);
  assert(
    text.includes("| 整組（副指標） | 組數 | 有會直接傳的卡 | 有尷尬的卡 |"),
  );
  assert(text.includes("| 現在 | 4 | 3（75.0%） | 2（50.0%） |"));
  assert(text.includes("| 新版 | 4 | 3（75.0%） | 1（25.0%） |"));
  assert(
    text.includes(
      "| 乙局面 | 1／6（16.7%）；1／2 組 | 1／4（25.0%）；1／2 組 |",
    ),
  );
  assert(text.includes("同一張舊卡兩次標得一樣：4／6"));
});

Deno.test("第 1–3 輪的報表不多印整組那兩張表（跟以前算的一樣）", () => {
  const row = (n: number, arm: string): SheetKeyRow => ({
    part: 1,
    n,
    question: 1,
    caseId: "q1",
    repeat: 1,
    sources: [{ arm, slot: 1, task: null, direction: null }],
    messages: [`第 ${n} 張`],
    old: null,
  });
  const score = scoreSheets({
    key: [row(1, BASE), row(2, NEXT)],
    replies: new Map([[1, { ticked: [1], awkward: [2] }]]),
    base: BASE,
    next: NEXT,
    round: 2,
    drop: [],
  });
  const text = report(score, BASE, NEXT);
  assert(!text.includes("整組（副指標）"));
  assert(!text.includes("局面"));
  assertEquals(score.bySituation, {});
});

Deno.test("第 4 輪的題庫照真的出：19 題 × 兩版 × 2 次、2 份，每一份 19 題、每題兩版混在一起；交往中的兩題印「已是伴侶」；局面照題庫的 kind、報表照固定順序", async () => {
  const { set } = await loadQuestionSet(4);
  const questions: SheetQuestion[] = questionCases(set, 4).map((c) => {
    const own = set.questions.find((q) => q.id === c.id)!.background;
    return {
      id: c.id,
      messages: c.messages,
      ...(own ? { ownBackground: own } : {}),
    };
  });
  const records = questions.flatMap((q) =>
    [1, 2].flatMap((repeat) => [
      record(q.id, BASE, repeat, ["讚", "普", "尷"]),
      record(q.id, NEXT, repeat, ["讚", "普"]),
    ])
  );
  const { parts, key } = await build({ questions, records, seed: 2026 });
  for (const p of [1, 2]) {
    const blocks = blocksOf(key, p);
    assertEquals(blocks.length, 19);
    assertEquals(new Set(blocks.map((b) => b[0].caseId)).size, 19);
    assertEquals(
      parts[p - 1].split("（背景：已是伴侶、一個月+、維持熱度）").length - 1,
      2,
    );
  }
  const situations = situationsOf(set.questions);
  assertEquals(situations.get("r4_ask_where_ramen"), "她問他事情");
  assertEquals(situations.get("r4_sweet_miss"), "她撒嬌示好");
  assertEquals(situations.get("r4_burst_day"), "她分享生活小事");
  assertEquals(situations.get("r4_ctrl_cold"), "對照（已經解決的局面）");
  assertEquals(situations.get("r4_real_invite"), "她真的約他");
  const score = scoreSheets({
    key,
    replies: new Map([1, 2].map((p) => [p, { ticked: [], awkward: [] }])),
    base: BASE,
    next: NEXT,
    round: 4,
    drop: [],
    situationOf: situations,
  });
  const text = report(score, BASE, NEXT);
  const at = (s: string) => text.indexOf(`| ${s} |`);
  const order = [
    "她問他事情",
    "她撒嬌示好",
    "她分享生活小事",
    "對照（已經解決的局面）",
    "她真的約他",
  ].map(at);
  assert(order.every((i) => i > 0), JSON.stringify(order));
  assertEquals([...order].sort((a, b) => a - b), order);
});
