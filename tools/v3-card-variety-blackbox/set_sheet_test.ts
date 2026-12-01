import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import {
  buildSetSheets,
  firstCardCheck,
  type OldSet,
  oldSetsFrom,
} from "./set_sheet.ts";
import {
  INVENTED_NOTE,
  lineOf,
  type SheetKeyRow,
  type SheetRecord,
} from "./card_sheet.ts";
import {
  readReplies,
  report,
  scoreSheets,
  situationsOf,
} from "./card_score.ts";
import {
  parseQuestionSet,
  QUESTION_SET_R4_URL,
  questionCases,
} from "./question_set.ts";

const BASE = "arm-base";
const NEXT = "arm-next";

/// 一筆分析紀錄。卡片故意倒著放，測出表照 slot（App 上的順序）排。
function record(
  caseId: string,
  arm: string,
  repeat: number,
  kinds: readonly string[],
  over: Partial<SheetRecord> = {},
): SheetRecord {
  const cards = kinds.map((kind, i) => ({
    slot: i + 1,
    // 卡上的字不帶臂名（A、B 只是方便看），才測得出表上有沒有印出是哪一版。
    messages: [
      `${caseId} ${arm === BASE ? "A" : "B"} r${repeat} 第${i + 1}張 ${kind}`,
    ],
  })).reverse();
  return {
    caseId,
    arm,
    repeat,
    status: 200,
    decision: "ok",
    errorCode: null,
    cardsPlanned: kinds.length,
    removed: 0,
    cards,
    specs: kinds.map((_, i) => ({ task: "接住", direction: `方向${i + 1}` })),
    ...over,
  };
}

const Q = [
  { id: "q1", messages: [{ isFromMe: false, content: "第一題她說的" }] },
  {
    id: "q2",
    messages: [
      { isFromMe: true, content: "寶貝 在幹嘛" },
      { isFromMe: false, content: "想你" },
    ],
    background: {
      meetingContext: "已是伴侶",
      duration: "一個月+",
      goal: "維持熱度",
    },
  },
  { id: "q3", messages: [{ isFromMe: false, content: "第三題她說的" }] },
];

/// 三題 × 兩次 × 兩版。
const RECORDS: SheetRecord[] = Q.flatMap((q) =>
  [1, 2].flatMap((repeat) => [
    record(q.id, BASE, repeat, ["讚", "普", "尷"]),
    record(q.id, NEXT, repeat, ["讚", "普"]),
  ])
);

const build = (over: Partial<Parameters<typeof buildSetSheets>[0]> = {}) =>
  buildSetSheets({
    questions: Q,
    records: RECORDS,
    base: BASE,
    next: NEXT,
    repeats: 2,
    parts: 4,
    seed: 7,
    old: [],
    oldPerPart: 0,
    ...over,
  });

/// 一份裡的每一組：key 的 question 是組號。
const groupsOf = (
  key: readonly SheetKeyRow[],
  part: number,
) => [
  ...Map.groupBy(key.filter((k) => k.part === part), (k) => k.question)
    .values(),
];

Deno.test("一組一組：每一組是一次分析的整組卡，照 App 上的順序；卡在一份裡從 1 連號；表上的那一行跟 key 對得上", async () => {
  const { parts, key } = await build();
  assertEquals(parts.length, 4);
  for (const p of [1, 2, 3, 4]) {
    const rows = key.filter((k) => k.part === p);
    assertEquals(rows.map((k) => k.n), rows.map((_, i) => i + 1));
    for (const group of groupsOf(key, p)) {
      const [first] = group;
      assertEquals(first.sources.length, 1);
      for (const row of group) {
        assertEquals(row.caseId, first.caseId);
        assertEquals(row.repeat, first.repeat);
        assertEquals(row.sources.map((s) => s.arm), [first.sources[0].arm]);
      }
      // 照 slot 排（紀錄裡是倒著放的）。
      assertEquals(
        group.map((k) => k.sources[0].slot),
        group.map((_, i) => i + 1),
      );
      assertEquals(
        group.map((k) => k.sources[0].direction),
        group.map((_, i) => `方向${i + 1}`),
      );
    }
    for (const row of rows) {
      assert(
        parts[p - 1].includes(`(${row.n}) ${lineOf(row.messages, false)}`),
      );
    }
  }
  assertEquals(key.length, 3 * 2 * (3 + 2));
});

Deno.test("分份：份數不少於一題的組數時，同一題的四組（兩版 × 兩次）在四份、每一份每題一組；表上不寫哪一版", async () => {
  const { parts, key } = await build();
  for (const p of [1, 2, 3, 4]) {
    const ids = groupsOf(key, p).map((g) => g[0].caseId).sort();
    assertEquals(ids, ["q1", "q2", "q3"]);
  }
  for (const q of Q) {
    const places = new Set(
      key.filter((k) => k.caseId === q.id).map((k) =>
        `${k.sources[0].arm}#${k.repeat}`
      ),
    );
    assertEquals(places.size, 4);
  }
  for (const markdown of parts) {
    assert(!markdown.includes(BASE) && !markdown.includes(NEXT));
    assert(!markdown.includes("現在") && !markdown.includes("新版"));
  }
});

Deno.test("分份：份數少於一題的組數時，同一題的兩組不相鄰", async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { key } = await build({ parts: 2, seed });
    for (const p of [1, 2]) {
      const ids = groupsOf(key, p).map((g) => g[0].caseId);
      assertEquals(ids.length, 6);
      assert(ids.every((id, i) => i === 0 || ids[i - 1] !== id), `${seed}`);
    }
  }
  await assertRejects(() => build({ parts: 1 }), Error, "不能少於");
});

Deno.test("固定的亂數：種子一樣出來一模一樣，種子不同順序就不同；兩份的代碼不同、回覆那一行印在最前面", async () => {
  const a = await build({ seed: 11 });
  const b = await build({ seed: 11 });
  const c = await build({ seed: 12 });
  assertEquals(a, b);
  assertNotEquals(a.parts, c.parts);
  assertEquals(new Set(a.sheets.map((s) => s.code)).size, 4);
  for (const [i, markdown] of a.parts.entries()) {
    assert(markdown.includes(`\n${a.sheets[i].code} 打勾 … 尷尬 …\n`));
    assert(markdown.startsWith(`# 第 ${i + 1} 份（共 4 份）`));
  }
});

Deno.test("題目自己的背景印在那一組的開頭，沒有的不印；AI 編的細節照實註明", async () => {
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
    4,
  );
  for (const markdown of parts) {
    for (const block of markdown.split("**第 ").slice(1)) {
      assertEquals(block.includes("（背景："), block.includes("寶貝 在幹嘛"));
    }
  }
  assertEquals(all.split(INVENTED_NOTE).length - 1, 1);
});

Deno.test("不完整就不出表：少一版、沒寫完都列出來；--drop 兩版一起拿掉", async () => {
  const missing = RECORDS.filter((r) =>
    !(r.caseId === "q2" && r.arm === NEXT && r.repeat === 2)
  );
  await assertRejects(() => build({ records: missing }), Error, "q2#2");
  const short = RECORDS.map((r) =>
    r.caseId === "q3" && r.arm === BASE && r.repeat === 1
      ? { ...r, cardsPlanned: 5 }
      : r
  );
  await assertRejects(() => build({ records: short }), Error, "沒寫完");
  const { key } = await build({ records: missing, drop: ["q2#2"] });
  assertEquals(key.filter((k) => k.caseId === "q2" && k.repeat === 2), []);
});

// ---------------------------------------------------------------------------
// 舊組（第 2、3 輪 Bruce 逐張標過的整組）
// ---------------------------------------------------------------------------

const OLD_CODE = "OLD00001";
const oldRow = (
  n: number,
  caseId: string,
  slot: number,
  text: string,
): SheetKeyRow => ({
  part: 1,
  n,
  question: 1,
  caseId,
  repeat: 1,
  sources: [{ arm: "甲", slot, task: "接住", direction: null }],
  messages: [text],
  old: null,
});
const OLD_KEY = {
  from: "r2-r1",
  round: 2,
  sheets: [{ code: OLD_CODE, sha256: "x" }],
  rows: [
    oldRow(1, "old_x", 1, "舊x 讚"),
    oldRow(2, "old_x", 2, "舊x 普"),
    oldRow(3, "old_y", 1, "舊y 尷"),
    oldRow(4, "old_y", 2, "舊y 普"),
    // 當時混進去的舊卡：沒有來源，不算那一輪的組。
    {
      ...oldRow(5, "old_y", 9, "更早的卡"),
      sources: [],
      old: { sheet: "older", n: 3, label: "打勾" as const },
    },
    // old_w 只有第 1 張上表（第 2 張沒寫完被拿掉之類）：整組不收。
    oldRow(6, "old_w", 1, "舊w 一"),
  ],
};
const oldRecord = (
  caseId: string,
  cards: SheetRecord["cards"],
): SheetRecord => ({
  caseId,
  arm: "甲",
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
  oldRecord("old_x", [
    { slot: 2, messages: ["舊x 普"] },
    { slot: 1, messages: ["舊x 讚"], hasInventedDetail: true },
  ]),
  oldRecord("old_y", [
    { slot: 1, messages: ["舊y 尷"] },
    { slot: 2, messages: ["舊y 普"] },
  ]),
  // 沒有上表（例：被 --drop 拿掉）：不收。
  oldRecord("old_z", [{ slot: 1, messages: ["舊z"] }]),
  // 只有一半上表：不收。
  oldRecord("old_w", [
    { slot: 1, messages: ["舊w 一"] },
    { slot: 2, messages: ["舊w 二"] },
  ]),
];
const OLD_QUESTIONS = new Map([
  ["old_x", [{ isFromMe: false, content: "舊題 x" }]],
  ["old_y", [{ isFromMe: false, content: "舊題 y" }]],
  ["old_z", [{ isFromMe: false, content: "舊題 z" }]],
  ["old_w", [{ isFromMe: false, content: "舊題 w" }]],
]);
const OLD_REPLY = `附錄\n\n${OLD_CODE} 打勾 1 尷尬 4\n`;
const oldSets = (over: Partial<Parameters<typeof oldSetsFrom>[0]> = {}) =>
  oldSetsFrom({
    key: OLD_KEY,
    records: OLD_RECORDS,
    questions: OLD_QUESTIONS,
    replies: [OLD_REPLY],
    ...over,
  });

Deno.test("舊組：從對照表、那一輪的紀錄與 Bruce 的回覆拼回整組；標記照回覆、卡照當時的順序；沒有整組上表的不收", () => {
  const sets = oldSets();
  assertEquals(sets.map((s) => s.caseId), ["old_x", "old_y"]);
  assertEquals(sets[0], {
    from: "r2-r1",
    round: 2,
    caseId: "old_x",
    repeat: 1,
    arm: "甲",
    messages: [{ isFromMe: false, content: "舊題 x" }],
    cards: [
      {
        sheet: OLD_CODE,
        n: 1,
        messages: ["舊x 讚"],
        hasInventedDetail: true,
        label: "打勾",
      },
      { sheet: OLD_CODE, n: 2, messages: ["舊x 普"], label: "普通" },
    ],
  });
  assertEquals(sets[1].cards.map((c) => c.label), ["普通", "尷尬"]);
});

Deno.test("舊組：字對不上、回覆少一份、編號不在表上、同一張寫兩次，都丟錯，不拿對不上的資料量一致性", () => {
  const changed = OLD_RECORDS.map((r) =>
    r.caseId === "old_y"
      ? { ...r, cards: [{ slot: 1, messages: ["改過的字"] }, r.cards[1]] }
      : r
  );
  assertThrows(() => oldSets({ records: changed }), Error, "字不一樣");
  assertThrows(() => oldSets({ replies: ["沒有標記"] }), Error, OLD_CODE);
  assertThrows(
    () => oldSets({ replies: [`${OLD_CODE} 打勾 9 尷尬 無`] }),
    Error,
    "表上沒有",
  );
  assertThrows(
    () => oldSets({ replies: [`${OLD_CODE} 打勾 1 尷尬 1`] }),
    Error,
    "寫了兩次",
  );
  // 舊標記跟算分用同一個解析器：括號裡看起來像編號的也整行不認（#142 主審第 1 輪 P1）。
  assertThrows(
    () => oldSets({ replies: [`${OLD_CODE} 打勾 1 尷尬 4（２－３）`] }),
    Error,
    "看不懂",
  );
});

Deno.test("混進去的舊組：每一份 N 組、每一題最多一組、不標示；key 帶當時的代碼、編號與標記，來源是空的；不夠就丟錯", async () => {
  const pool: OldSet[] = [
    ...oldSets(),
    // 同一題的另一組：每一題最多拿一組。
    { ...oldSets()[0], repeat: 2 },
  ];
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const picked = (await build({ parts: 2, seed, old: pool, oldPerPart: 1 }))
      .key.filter((k) => k.old);
    assertEquals(
      new Set(picked.map((k) => k.caseId)),
      new Set(["old_x", "old_y"]),
      `${seed}`,
    );
    assertEquals(picked.filter((k) => k.caseId === "old_x").length, 2);
  }
  const { parts, key } = await build({ parts: 2, old: pool, oldPerPart: 1 });
  const old = key.filter((k) => k.old);
  for (const p of [1, 2]) {
    const mine = old.filter((k) => k.part === p);
    assertEquals(new Set(mine.map((k) => k.question)).size, 1);
    for (const k of mine) {
      assertEquals(k.sources, []);
      assertEquals(k.repeat, 0);
    }
  }
  const x = old.filter((k) => k.caseId === "old_x");
  assertEquals(x.map((k) => k.old), [
    { sheet: OLD_CODE, n: 1, label: "打勾" },
    { sheet: OLD_CODE, n: 2, label: "普通" },
  ]);
  const all = parts.join("\n");
  assert(all.includes("- 她：舊題 x") && all.includes("- 她：舊題 y"));
  assert(!all.includes(OLD_CODE) && !all.includes("舊組"));
  assert(all.includes(`舊x 讚${INVENTED_NOTE}`));
  await assertRejects(
    () => build({ parts: 2, old: pool, oldPerPart: 2 }),
    Error,
    "舊組不夠",
  );
  // 舊組不能是這一輪的題。
  const same = { ...oldSets()[0], caseId: "q1" };
  await assertRejects(
    () => build({ parts: 2, old: [same, oldSets()[1]], oldPerPart: 1 }),
    Error,
    "舊組不夠",
  );
});

// ---------------------------------------------------------------------------
// 接上算分（card_score.ts）
// ---------------------------------------------------------------------------

/// Bruce 照卡上的字標：有「讚」打勾、有「尷」尷尬，其他普通。
const labelByText = (text: string) =>
  text.includes("讚") ? "打勾" : text.includes("尷") ? "尷尬" : "普通";

Deno.test("算分接得上：第 4 輪照 card_score.ts 算每張卡的尷尬率、整組的兩個數字、各局面與舊組的一致率；樣本不足不判定", async () => {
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
  const { parts, sheets, key } = await build({
    questions: two,
    records,
    parts: 2,
    old: oldSets(),
    oldPerPart: 1,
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
  // 舊組：舊x 讚（打勾→打勾）、舊x 普（普通→普通）、舊y 尷（普通→尷尬）、舊y 普（尷尬→普通）。
  assertEquals([score.repeatability.same, score.repeatability.total], [2, 4]);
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
  assert(text.includes("同一張舊卡兩次標得一樣：2／4"));
  assertEquals(parts.length, 2);
});

Deno.test("第 1–3 輪的報表不多印整組那兩張表（跟以前算的一樣）", () => {
  const score = scoreSheets({
    key: [{
      part: 1,
      n: 1,
      question: 1,
      caseId: "q1",
      repeat: 1,
      sources: [{ arm: BASE, slot: 1, task: null, direction: null }],
      messages: ["一張"],
      old: null,
    }, {
      part: 1,
      n: 2,
      question: 1,
      caseId: "q1",
      repeat: 1,
      sources: [{ arm: NEXT, slot: 1, task: null, direction: null }],
      messages: ["另一張"],
      old: null,
    }],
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

Deno.test("第 4 輪的題庫照真的出：19 題 × 兩版 × 2 次、4 份，每一份 19 組、每題一組；交往中的兩題印「已是伴侶」；局面照題庫的 kind", async () => {
  const set = parseQuestionSet(
    JSON.parse(await Deno.readTextFile(QUESTION_SET_R4_URL)),
  );
  const questions = questionCases(set, 4).map((c) => {
    const own = set.questions.find((q) => q.id === c.id)!.background;
    return {
      id: c.id,
      messages: c.messages,
      ...(own ? { background: own } : {}),
    };
  });
  const records = questions.flatMap((q) =>
    [1, 2].flatMap((repeat) => [
      record(q.id, BASE, repeat, ["讚", "普", "尷"]),
      record(q.id, NEXT, repeat, ["讚", "普"]),
    ])
  );
  const { parts, key } = await build({ questions, records, seed: 2026 });
  for (const p of [1, 2, 3, 4]) {
    const ids = groupsOf(key, p).map((g) => g[0].caseId);
    assertEquals(ids.length, 19);
    assertEquals(new Set(ids).size, 19);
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
  // 報表照題庫的局面順序列，不照出現的順序。
  const score = scoreSheets({
    key,
    replies: new Map([1, 2, 3, 4].map((p) => [p, { ticked: [], awkward: [] }])),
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
