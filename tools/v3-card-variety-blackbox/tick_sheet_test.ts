import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { INVENTED_NOTE, tickSheet, tickVerdict } from "./tick_sheet.ts";

const CASES = [
  {
    id: "one",
    messages: [
      { isFromMe: true, content: "到了嗎" },
      { isFromMe: false, content: "我搭錯車了" },
    ],
  },
  {
    id: "two",
    messages: [{ isFromMe: false, content: "你會彈吉他喔" }],
  },
];

const RECORDS = [
  {
    caseId: "one",
    arm: "directions",
    repeat: 1,
    cards: [{ slot: 1, messages: ["這張是別的臂"] }],
  },
  {
    caseId: "one",
    arm: "directions_v2",
    repeat: 1,
    cards: [
      { slot: 1, messages: ["哈哈也太慘"] },
      { slot: 3, messages: ["坐到哪了", "要不要緊"], hasInventedDetail: true },
    ],
    specs: [
      { task: "接住", method: "只用反應" },
      { task: "接住", direction: "幽默調皮", method: "只用反應" },
      { task: "接住", direction: "自然接話", method: "照樣寫＋標示" },
    ],
  },
  {
    caseId: "two",
    arm: "directions_v2",
    repeat: 1,
    cards: [
      { slot: 1, messages: ["會一點"] },
      { slot: 2, messages: ["學了＿＿年"] },
      { slot: 3, messages: ["還在練"] },
    ],
    specs: [{ task: "接住" }, { task: "接住" }, { task: "接住" }],
  },
];

Deno.test("打勾表：只列指定那一臂、整張表連號、對話照原樣、編的細節有註明；表裡沒有臂名、卡的種類或任何數字以外的標記", () => {
  const { markdown, key } = tickSheet(CASES, RECORDS, "directions_v2");
  assertEquals(
    markdown,
    [
      "**第 1 組**",
      "",
      "- 他：到了嗎",
      "- 她：我搭錯車了",
      "",
      "(1) 哈哈也太慘",
      `(2) 坐到哪了 ／ 要不要緊${INVENTED_NOTE}`,
      "",
      "**第 2 組**",
      "",
      "- 她：你會彈吉他喔",
      "",
      "(3) 會一點",
      "(4) 學了＿＿年",
      "(5) 還在練",
      "",
    ].join("\n"),
  );
  for (const hidden of ["directions", "接住", "幽默調皮", "這張是別的臂"]) {
    assertEquals(markdown.includes(hidden), false, hidden);
  }
  // 對照表另外存：編號對回情境、第幾張、任務與接法（被拿掉的卡不佔編號，slot 照實）。
  assertEquals(key.map((row) => [row.n, row.set, row.caseId, row.slot]), [
    [1, 1, "one", 1],
    [2, 1, "one", 3],
    [3, 2, "two", 1],
    [4, 2, "two", 2],
    [5, 2, "two", 3],
  ]);
  assertEquals(key[1].direction, "自然接話");
  assertEquals(key[1].method, "照樣寫＋標示");
  assertEquals(key[1].messages, 2);
  assertEquals(key[0].direction, null);
  assertThrows(() => tickSheet(CASES, RECORDS, "directions_v2", 2));
  assertThrows(() =>
    tickSheet(
      CASES,
      [{ ...RECORDS[1], cards: [] }, RECORDS[2]],
      "directions_v2",
    )
  );
});

Deno.test("過關的算法（Bruce 選 B）：一組至少 2 張會直接傳、而且沒有一張尷尬；8 組裡 7 組過關才算通過", () => {
  const { key } = tickSheet(CASES, RECORDS, "directions_v2");
  const both = tickVerdict(key, [1, 2, 3, 5], []);
  assertEquals(both.sets.map((s) => [s.sendable, s.awkward, s.pass]), [
    [2, 0, true],
    [2, 0, true],
  ]);
  assertEquals([both.passed, both.accepted], [2, true]);
  // 一張尷尬就不算過；只有一張會傳也不算過。
  const awkward = tickVerdict(key, [1, 2, 3, 5], [4]);
  assertEquals(awkward.sets.map((s) => s.pass), [true, false]);
  assertEquals(awkward.accepted, false);
  assertEquals(tickVerdict(key, [1, 3, 4], []).sets.map((s) => s.pass), [
    false,
    true,
  ]);
  assertThrows(() => tickVerdict(key, [9], []));
  assertThrows(() => tickVerdict(key, [1], [1]));
  // 8 組：7 組過關就通過，6 組不通過。
  const eight = Array.from({ length: 8 }, (_, i) => [
    { n: i * 2 + 1, set: i + 1 },
    { n: i * 2 + 2, set: i + 1 },
  ]).flat().map((row) => ({
    ...row,
    caseId: `c${row.set}`,
    slot: 1,
    task: null,
    direction: null,
    method: null,
    messages: 1,
  }));
  const allTicked = eight.map((row) => row.n);
  assert(tickVerdict(eight, allTicked.slice(2), []).accepted);
  assertEquals(tickVerdict(eight, allTicked.slice(4), []).accepted, false);
});
