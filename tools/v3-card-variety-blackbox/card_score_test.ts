import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  parseReply,
  repliesByPart,
  scoreSheets,
  verdict,
} from "./card_score.ts";
import type { SheetKeyRow } from "./card_sheet.ts";

Deno.test("讀回覆：打勾、尷尬兩串編號；括號裡的說明不算、沒有就寫無；有反引號只看反引號裡那一組，引用我們例子的那幾行不看", () => {
  const cases: [string, number[], number[], number | null][] = [
    ["打勾 1 2 3 尷尬 7", [1, 2, 3], [7], null],
    ["第1份 打勾 1 2 尷尬 4（說法比較女性化） 6 7", [1, 2], [4, 6, 7], 1],
    ["第 2 份\n打勾 1 2\n尷尬 3 4", [1, 2], [3, 4], 2],
    ["打勾 1 2（3 也不錯） 尷尬 4(5 還好)", [1, 2], [4], null],
    ["打勾 無 尷尬 1 2", [], [1, 2], null],
    ["打勾 1、2，3 尷尬 無", [1, 2, 3], [], null],
    [
      "回覆第二刀（Bruce）：\n\n`打勾 1 2 5 尷尬 8 9`（其他 24 張普通）\n\n逐張：A 組 36 張打勾 10、尷尬 13；B 組打勾 14、尷尬 10。\n\n| 1 | 2 |",
      [1, 2, 5],
      [8, 9],
      null,
    ],
    [
      "> 回一行就好，例如 `第1份 打勾 1 2 5 尷尬 7`\n\n`第3份 打勾 4 尷尬 無`",
      [4],
      [],
      3,
    ],
  ];
  for (const [text, ticked, awkward, part] of cases) {
    assertEquals(parseReply(text), { ticked, awkward, part }, text);
  }
});

Deno.test("讀回覆：看不懂就丟錯，不猜——缺一串、兩組標記、編號用範圍、夾了別的字", () => {
  const bad = [
    "",
    "打勾 1 2",
    "尷尬 3",
    "1 2 3",
    "`打勾 1 尷尬 2` `打勾 3 尷尬 4`",
    "打勾 1 尷尬 2\n打勾 3 尷尬 4",
    "打勾 1-3 尷尬 5",
    "打勾 1~3 尷尬 5",
    "打勾 1 2 尷尬 5 其他普通",
    "打勾 一 二 尷尬 3",
    "第1份 第2份 打勾 1 尷尬 2",
  ];
  for (const text of bad) assertThrows(() => parseReply(text), Error, "", text);
});

Deno.test("哪一份的回覆對哪一張表要明寫；回覆裡自己寫的份數對不上就丟錯", () => {
  const reply = (text: string) => parseReply(text);
  assertEquals(
    [
      ...repliesByPart([
        ["1", reply("第1份 打勾 1 尷尬 2")],
        ["2", reply("打勾 3 尷尬 無")],
      ]).keys(),
    ],
    [1, 2],
  );
  assertThrows(
    () => repliesByPart([["1", reply("第2份 打勾 1 尷尬 2")]]),
    Error,
    "第 2 份",
  );
  assertThrows(
    () =>
      repliesByPart([
        ["1", reply("打勾 1 尷尬 2")],
        ["1", reply("打勾 3 尷尬 4")],
      ]),
    Error,
    "兩次",
  );
  for (const part of ["0", "x", "1.5", ""]) {
    assertThrows(
      () => repliesByPart([[part, reply("打勾 1 尷尬 2")]]),
      Error,
      "份",
      part,
    );
  }
});

const row = (
  over: Partial<SheetKeyRow> & { n: number },
): SheetKeyRow => ({
  part: 1,
  question: 1,
  group: "A",
  caseId: "q1",
  repeat: 1,
  arm: "舊",
  slot: 1,
  task: "接住",
  direction: null,
  messages: ["嗯"],
  old: null,
  ...over,
});
/// 一份：第 1 題 A（舊）3 張、B（新）3 張；第 2 題 A（新）2 張、B（舊）2 張；另混一張以前標過的。
const KEY: SheetKeyRow[] = [
  row({ n: 1 }),
  row({ n: 2 }),
  row({ n: 3 }),
  row({ n: 4, group: "B", arm: "新" }),
  row({ n: 5, group: "B", arm: "新" }),
  row({ n: 6, group: "B", arm: "新", direction: "問下去" }),
  row({ n: 7, question: 2, caseId: "q2", arm: "新" }),
  row({ n: 8, question: 2, caseId: "q2", arm: "新" }),
  row({
    n: 9,
    question: 2,
    caseId: "q2",
    arm: null,
    slot: null,
    old: { sheet: "awk-r1", n: 5, label: "打勾" },
  }),
  row({ n: 10, question: 2, caseId: "q2", group: "B" }),
  row({ n: 11, question: 2, caseId: "q2", group: "B" }),
];

Deno.test("算分：尷尬率、打勾率以張計，混入的舊卡不算進任何一版；過關組數是至少 2 張打勾、沒有尷尬", () => {
  const score = scoreSheets({
    key: KEY,
    replies: new Map([[1, { ticked: [1, 2, 4, 5, 9], awkward: [3, 6, 10] }]]),
    base: "舊",
    next: "新",
  });
  assertEquals(score.arms.舊, {
    cards: 5,
    ticked: 2,
    awkward: 2,
    plain: 1,
    groups: 2,
    passed: 0,
  });
  assertEquals(score.arms.新, {
    cards: 5,
    ticked: 2,
    awkward: 1,
    plain: 2,
    groups: 2,
    passed: 0,
  });
  // 舊卡：以前打勾、這次也打勾。
  assertEquals(score.repeatability, {
    total: 1,
    same: 1,
    rows: [{ sheet: "awk-r1", n: 5, before: "打勾", now: "打勾" }],
  });
  assertEquals(score.awkwardDiffPp, -20);
  assertEquals(score.verdict, "明顯變好");
  // 過關：新版第 1 題兩張打勾、沒有尷尬時算一組。
  const passed = scoreSheets({
    key: KEY,
    replies: new Map([[1, { ticked: [4, 5], awkward: [1] }]]),
    base: "舊",
    next: "新",
  });
  assertEquals([passed.arms.新.passed, passed.arms.舊.passed], [1, 0]);
  // 只有一張打勾不算過關；舊卡這次標得不一樣就不算一樣。
  const one = scoreSheets({
    key: KEY,
    replies: new Map([[1, { ticked: [4], awkward: [] }]]),
    base: "舊",
    next: "新",
  });
  assertEquals([one.arms.新.passed, one.arms.舊.passed], [0, 0]);
  assertEquals(one.repeatability, {
    total: 1,
    same: 0,
    rows: [{ sheet: "awk-r1", n: 5, before: "打勾", now: "普通" }],
  });
  // 各種卡。
  assertEquals(score.byKind["新｜問下去"], { cards: 1, ticked: 0, awkward: 1 });
  assertEquals(score.byKind["舊｜接住"], { cards: 5, ticked: 2, awkward: 2 });
});

Deno.test("算分：編號不在表裡、同一張又打勾又尷尬、少一份回覆、同一個編號寫兩次都丟錯", () => {
  const args = { key: KEY, base: "舊", next: "新" };
  const bad: [string, { ticked: number[]; awkward: number[] }][] = [
    ["沒有 (12)", { ticked: [12], awkward: [] }],
    ["又打勾又尷尬", { ticked: [1], awkward: [1] }],
    ["寫了兩次", { ticked: [1, 1], awkward: [] }],
  ];
  for (const [why, reply] of bad) {
    assertThrows(
      () => scoreSheets({ ...args, replies: new Map([[1, reply]]) }),
      Error,
      why,
    );
  }
  assertThrows(
    () => scoreSheets({ ...args, replies: new Map() }),
    Error,
    "第 1 份",
  );
  assertThrows(
    () =>
      scoreSheets({
        ...args,
        replies: new Map([
          [1, { ticked: [], awkward: [] }],
          [2, { ticked: [], awkward: [] }],
        ]),
      }),
    Error,
    "第 2 份",
  );
});

Deno.test("判定照規格：低 12 個百分點以上明顯變好、高 6 以上變差、中間分不出來；門檻 2 個百分點以內另外註明", () => {
  assertEquals(verdict(-12), "明顯變好（剛好在門檻附近，不要硬判）");
  assertEquals(verdict(-15), "明顯變好");
  assertEquals(verdict(-11), "分不出來（剛好在門檻附近，不要硬判）");
  assertEquals(verdict(0), "分不出來");
  assertEquals(verdict(5), "分不出來（剛好在門檻附近，不要硬判）");
  assertEquals(verdict(6), "變差（剛好在門檻附近，不要硬判）");
  assertEquals(verdict(9), "變差");
});
