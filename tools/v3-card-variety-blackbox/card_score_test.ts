import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import {
  readReplies,
  report,
  scoreSheets,
  situationsFor,
  verdict,
} from "./card_score.ts";
import type { SheetKeyRow, SheetSource } from "./card_sheet.ts";
import { QUESTION_SET_R4_SHA256 } from "./question_set.ts";

const CODE = "7Q2F9C01";
const read = (text: string | string[], codes = [CODE]) =>
  readReplies(codes, Array.isArray(text) ? text : [text]);

Deno.test("讀回覆：回覆檔裡每一行非空白的內容，要嘛整行照格式被採用，要嘛停下來報錯；沒有先整理再解析，也沒有看不懂就不看（#142 主審第 3 輪）", () => {
  const ok: [string, number[], number[]][] = [
    [`${CODE} 打勾 1 2 3 尷尬 7`, [1, 2, 3], [7]],
    [`${CODE.toLowerCase()}　打勾 1、2，3　尷尬 無`, [1, 2, 3], []],
    // 空白行、頭尾空白、Windows 的換行都只是空白。
    [`\n  ${CODE} 打勾 4 尷尬 8  \r\n\n`, [4], [8]],
    // 表上的編號印成 (8)：照著寫括號也算（主審第 2 輪 P1）；全形數字（主審第 3 輪 P1）。
    [`${CODE} 打勾 (1) (2) 尷尬 7 (8)`, [1, 2], [7, 8]],
    [`${CODE} 打勾（1）、（2） 尷尬 （7、8）`, [1, 2], [7, 8]],
    [`${CODE} 打勾 １ 尷尬 7（８）`, [1], [7, 8]],
    // 同一行貼兩次：兩行都採用、內容一樣。
    [`${CODE} 打勾 4 尷尬 8\n${CODE} 打勾 4 尷尬 8`, [4], [8]],
  ];
  for (const [text, ticked, awkward] of ok) {
    assertEquals([...read(text)], [[CODE, { ticked, awkward }]], text);
  }
  const notMine = "不是這一批表的代碼開頭";
  const unreadable = "看不懂";
  const bad: [string, string][] = [
    ["", "找不到"],
    ["打勾 1 尷尬 2", notMine],
    ["統計：打勾 14 尷尬 12", notMine],
    ["00000000 打勾 1 尷尬 2", notMine],
    // 不刪反引號、不去清單符號，引用也不跳過。
    [`> ${CODE} 打勾 1 尷尬 2`, notMine],
    [`- ${CODE} 打勾 1 尷尬 2`, notMine],
    [`\`${CODE} 打勾 1 尷尬 2\``, notMine],
    [`${CODE} 打勾 無 尷尬 \`7\`\`8\``, unreadable],
    [`+ ${CODE} 打勾 1 尷尬 7 8`, notMine],
    [`1. ${CODE} 打勾 1 尷尬 7 8`, notMine],
    [`**${CODE} 打勾 1 尷尬 7 8**`, notMine],
    [`「${CODE} 打勾 1 尷尬 7 8」`, notMine],
    // 代碼前面有看不見的字、代碼寫成全形：都不是這一批的代碼開頭。
    [`​${CODE} 打勾 1 尷尬 2`, notMine],
    [`７Q2F9C01 打勾 1 尷尬 2`, notMine],
    // 有一行照格式的，另一行寫錯：照樣停下來，不會只收照格式的那一行（主審第 3 輪 P1）。
    [`${CODE} 打勾 1 尷尬 7\n+ ${CODE} 打勾 1 尷尬 7 8`, notMine],
    [`${CODE} 打勾 1 尷尬 7\n+ ${CODE} 打勾 1 尷尬 7（⑧）`, notMine],
    [`${CODE} 打勾 1 尷尬 7\n> ${CODE} 打勾 1 尷尬 7 8`, notMine],
    // 表上的範例行、另起一行的說明、表格：回覆檔裡都不能有。
    [`${CODE} 打勾 … 尷尬 …\n${CODE} 打勾 4 尷尬 8`, unreadable],
    [`${CODE} 打勾 4 尷尬 8\n（第 4 張說法比較女性化）`, notMine],
    [`${CODE} 打勾 4 尷尬 8\n| 1 | 2 |`, notMine],
    // 代碼那一行的寫法不對（主審第 1、2 輪 P1）。
    [`${CODE} 打勾 1 2`, unreadable],
    [`${CODE} 尷尬 3`, unreadable],
    [`${CODE} 打勾 1-3 尷尬 5`, unreadable],
    [`${CODE} 打勾 1 2 尷尬 5 其他普通`, unreadable],
    [`${CODE} 打勾 1（沒有收尾的括號 尷尬 2`, unreadable],
    [`${CODE} 打勾 無 尷尬 7（８－１０）`, unreadable],
    [`${CODE} 打勾 無 尷尬 7(8-10)`, unreadable],
    [`${CODE} 打勾 無 尷尬 7（8/9）`, unreadable],
    [`${CODE} 打勾 1 2（3 也不錯） 尷尬 4`, unreadable],
    [`${CODE} 打勾 無 尷尬 7（⑧、⑨、⑩）`, unreadable],
    [`${CODE} 打勾 無 尷尬 7（Ⅷ）`, unreadable],
    [`${CODE} 打勾 無 尷尬 7（八、九）`, unreadable],
    [`${CODE} 打勾 ⑧ 尷尬 無`, unreadable],
    [`${CODE} 打勾 無 尷尬 4（說法比較女性化） 6`, unreadable],
    [`${CODE}（這份標完了）`, unreadable],
    [`${CODE} 打勾 1 2 尷尬 …`, unreadable],
    // 同一份兩行不一樣。
    [`${CODE} 打勾 1 尷尬 2\n${CODE} 打勾 3 尷尬 4`, "2 行不一樣"],
  ];
  for (const [text, why] of bad) {
    assertThrows(() => read(text), Error, why, text);
  }
});

Deno.test("讀回覆：每一份的代碼都要剛好有一行；同一個檔給兩次、一個檔裡有兩份都可以，內容不一樣就丟錯", () => {
  const codes = [CODE, "ABCDEF01"];
  const one = `${CODE} 打勾 1 尷尬 2`;
  const two = "ABCDEF01 打勾 3 尷尬 4";
  assertEquals(read([`${one}\n${two}`], codes).size, 2);
  assertEquals(read([one, two, one], codes).size, 2);
  assertThrows(() => read([one], codes), Error, "ABCDEF01");
  // 兩份表的代碼一樣（舊版出的表）：一行會套給兩份，不收。
  assertThrows(() => read([one], [CODE, CODE]), Error, "重複");
  assertThrows(
    () => read([one, two, `${CODE} 打勾 9 尷尬 2`], codes),
    Error,
    CODE,
  );
});

const source = (arm: string, slot = 1, direction?: string): SheetSource => ({
  arm,
  slot,
  task: "接住",
  direction: direction ?? null,
});
const row = (
  n: number,
  sources: SheetSource[],
  over: Partial<SheetKeyRow> = {},
): SheetKeyRow => ({
  part: 1,
  n,
  question: 1,
  caseId: "q1",
  repeat: 1,
  sources,
  messages: [`第 ${n} 張`],
  old: null,
  ...over,
});
/// 第 1 題：舊 1–3、新 4–6（第 3 張兩版一字不差，是同一行）；第 2 題：新 7、8，舊 9；10 是混進去的舊卡。
const KEY: SheetKeyRow[] = [
  row(1, [source("舊", 1)]),
  row(2, [source("舊", 2)]),
  row(3, [source("舊", 3), source("新", 3)]),
  row(4, [source("新", 1)]),
  row(5, [source("新", 2, "問下去")]),
  row(6, [source("新", 4)], { question: 2, caseId: "q2" }),
  row(7, [source("新", 1)], { question: 2, caseId: "q2" }),
  row(8, [source("舊", 1)], { question: 2, caseId: "q2" }),
  row(9, [source("舊", 2)], { question: 2, caseId: "q2" }),
  row(10, [], {
    question: 2,
    caseId: "q2",
    old: { sheet: "awk-r1", n: 5, label: "打勾" },
  }),
];
const score = (
  ticked: number[],
  awkward: number[],
  over: Partial<Parameters<typeof scoreSheets>[0]> = {},
) =>
  scoreSheets({
    key: KEY,
    replies: new Map([[1, { ticked, awkward }]]),
    base: "舊",
    next: "新",
    round: 1,
    drop: [],
    ...over,
  });

Deno.test("算分：尷尬率、打勾率以張計；一字不差的那一行兩版各算一張；混入的舊卡不算進任何一版", () => {
  const s = score([1, 2, 4, 5, 10], [3, 6, 8]);
  assertEquals(s.arms.舊, {
    cards: 5,
    ticked: 2,
    awkward: 2,
    plain: 1,
    groups: 2,
    passed: 0,
    withTicked: 1,
    withAwkward: 2,
  });
  assertEquals(s.arms.新, {
    cards: 5,
    ticked: 2,
    awkward: 2,
    plain: 1,
    groups: 2,
    passed: 0,
    withTicked: 1,
    withAwkward: 2,
  });
  assertEquals(s.pairs, 2);
  assertEquals(s.repeatability, {
    total: 1,
    same: 1,
    rows: [{ sheet: "awk-r1", n: 5, before: "打勾", now: "打勾" }],
  });
  assertEquals(s.byKind["新｜問下去"], { cards: 1, ticked: 1, awkward: 0 });
  assertEquals(s.byKind["舊｜接住"], { cards: 5, ticked: 2, awkward: 2 });
  // 過關：一題一次一版是一組，至少兩張打勾、沒有尷尬。
  const passed = score([4, 5], [1]);
  assertEquals([passed.arms.新.passed, passed.arms.舊.passed], [1, 0]);
  assertEquals(score([4], []).arms.新.passed, 0);
  // 舊卡這次標得不一樣。
  assertEquals(score([], [10]).repeatability.same, 0);
});

Deno.test("算分：編號不在表裡、同一張又打勾又尷尬、少一份回覆、多一份、同一個編號寫兩次都丟錯", () => {
  const bad: [string, () => unknown][] = [
    ["沒有 (12)", () => score([12], [])],
    ["又打勾又尷尬", () => score([1], [1])],
    ["寫了兩次", () => score([1, 1], [])],
    ["第 1 份", () => score([], [], { replies: new Map() })],
    [
      "第 2 份",
      () =>
        score([], [], {
          replies: new Map([
            [1, { ticked: [], awkward: [] }],
            [2, { ticked: [], awkward: [] }],
          ]),
        }),
    ],
  ];
  for (const [why, run] of bad) assertThrows(run, Error, why);
});

/// 每版 cards 張、分在 questions 題的兩次、尷尬各 baseAwkward、nextAwkward 張的對照表。
const sized = (
  cards: number,
  baseAwkward: number,
  nextAwkward: number,
  questions = 16,
) => {
  const key: SheetKeyRow[] = [];
  const awkward: number[] = [];
  for (
    const [arm, bad] of [["舊", baseAwkward], ["新", nextAwkward]] as const
  ) {
    for (let i = 0; i < cards; i++) {
      const n = key.length + 1;
      key.push(
        row(n, [source(arm)], {
          caseId: `q${i % questions}`,
          repeat: 1 + (Math.floor(i / questions) % 2),
        }),
      );
      if (i < bad) awkward.push(n);
    }
  }
  return { key, awkward };
};
const judge = (
  cards: number,
  baseAwkward: number,
  nextAwkward: number,
  over: Partial<Parameters<typeof scoreSheets>[0]> = {},
  questions = 16,
) => {
  const { key, awkward } = sized(cards, baseAwkward, nextAwkward, questions);
  return scoreSheets({
    key,
    replies: new Map([[1, { ticked: [], awkward }]]),
    base: "舊",
    next: "新",
    round: 1,
    drop: [],
    ...over,
  });
};

Deno.test("樣本不足不給判定：每一版不到 100 張、同一題沒跑滿兩次、題數跟那一輪不一樣；數字照列（主審第 1 輪 P1）", () => {
  const enough = judge(100, 30, 10);
  assertEquals([enough.awkwardDiffPp, enough.verdict], [-20, "明顯變好"]);
  const small = judge(99, 30, 10);
  assert(small.verdict.startsWith("樣本不足，不判定"), small.verdict);
  assert(small.verdict.includes("99 張"), small.verdict);
  assertEquals(small.arms.新.awkward, 10);
  // 次數也數表上真的有的：--drop 拿掉一次，題數沒變、張數夠，照樣不判定（主審第 2 輪 P1）。
  const { key, awkward } = sized(110, 30, 10);
  const dropped = key.filter((k) => !(k.caseId === "q3" && k.repeat === 2));
  const once = scoreSheets({
    key: dropped,
    replies: new Map([[1, {
      ticked: [],
      awkward: awkward.filter((n) => dropped.some((k) => k.n === n)),
    }]]),
    base: "舊",
    next: "新",
    round: 1,
    drop: ["q3#2"],
  });
  assert(Object.values(once.arms).every((a) => a.cards >= 100));
  assertEquals(once.questions, 16);
  assert(once.verdict.startsWith("樣本不足，不判定"), once.verdict);
  assert(once.verdict.includes("q3 只有 1 次（要 2 次）"), once.verdict);
  // 只有一版有那一次也不算。
  const oneSide = scoreSheets({
    key: key.filter((k) =>
      !(k.caseId === "q3" && k.repeat === 2 && k.sources[0].arm === "新")
    ),
    replies: new Map([[1, { ticked: [], awkward: [] }]]),
    base: "舊",
    next: "新",
    round: 1,
    drop: [],
  });
  assert(oneSide.verdict.includes("q3 只有 1 次（要 2 次）"), oneSide.verdict);
  // 題數數表上真的有的（兩次都被拿掉的題不算）。
  const few = judge(100, 30, 10, {}, 15);
  assert(few.verdict.startsWith("樣本不足"), few.verdict);
  assert(few.verdict.includes("15 題（第 1 輪要 16 題）"), few.verdict);
  // 第 2 輪是 20 題。
  assertEquals(judge(100, 30, 10, { round: 2 }, 20).verdict, "明顯變好");
  assert(
    judge(100, 30, 10, { round: 2 }, 16).verdict.startsWith("樣本不足"),
  );
});

Deno.test("判定照規格：低 12 個百分點以上明顯變好、高 6 以上變差、中間分不出來；離門檻 2 個百分點以內（含）另外註明，顯示值不會跨過門檻（主審第 1 輪 P2）", () => {
  const near = "（剛好在門檻附近，不要硬判）";
  assertEquals(verdict(-12), `明顯變好${near}`);
  assertEquals(verdict(-14), `明顯變好${near}`);
  assertEquals(verdict(-14.01), "明顯變好");
  assertEquals(verdict(-11.99), `分不出來${near}`);
  assertEquals(verdict(-10), `分不出來${near}`);
  assertEquals(verdict(0), "分不出來");
  assertEquals(verdict(4), `分不出來${near}`);
  assertEquals(verdict(5.9596), `分不出來${near}`);
  assertEquals(verdict(6), `變差${near}`);
  assertEquals(verdict(8), `變差${near}`);
  assertEquals(verdict(8.01), "變差");
  // 24/110 對 30/108：差 5.9596，不會印成 6。
  const { key, awkward } = sized(108, 24, 30);
  const extra = [
    row(key.length + 1, [source("舊")]),
    row(key.length + 2, [source("舊")]),
  ];
  const s = scoreSheets({
    key: [...key, ...extra],
    replies: new Map([[1, { ticked: [], awkward }]]),
    base: "舊",
    next: "新",
    round: 1,
    drop: [],
  });
  const text = report(s, "舊", "新");
  assert(text.includes("5.96 個百分點 → 分不出來"), text);
  // 20/139 對 21/103：差 5.99986，三位小數會印成 6.000（主審第 2 輪 P2）。
  const uneven = [
    ...sized(139, 0, 0).key.filter((k) => k.sources[0].arm === "舊"),
    ...sized(103, 0, 0).key.filter((k) => k.sources[0].arm === "新")
      .map((k) => ({ ...k, n: k.n + 1000 })),
  ];
  const skewed = scoreSheets({
    key: uneven,
    replies: new Map([[1, {
      ticked: [],
      awkward: [
        ...uneven.filter((k) => k.sources[0].arm === "舊").slice(0, 20),
        ...uneven.filter((k) => k.sources[0].arm === "新").slice(0, 21),
      ].map((k) => k.n),
    }]]),
    base: "舊",
    next: "新",
    round: 1,
    drop: [],
  });
  assert(
    report(skewed, "舊", "新").includes("5.999860 個百分點 → 分不出來"),
    report(skewed, "舊", "新"),
  );
  const close = judge(150, 41, 50, {});
  assertEquals(close.awkwardDiffPp, 6);
  const tight = scoreSheets({
    key: [
      ...sized(149, 0, 0).key,
    ],
    replies: new Map([[1, {
      ticked: [],
      awkward: [
        ...Array.from({ length: 40 }, (_, i) => i + 1),
        ...Array.from({ length: 49 }, (_, i) => 149 + i + 1),
      ],
    }]]),
    base: "舊",
    next: "新",
    round: 1,
    drop: [],
  });
  // (49 − 40) / 149 = 6.0403：印出來跟判定一致。
  assert(report(tight, "舊", "新").includes("6.04 個百分點 → 變差"));
});

Deno.test("報告寫出那一輪的上線規則、題數、配對數、拿掉的那幾次與各版張數", () => {
  const text = report(
    judge(100, 30, 10, { drop: ["q1#1"], round: 3 }),
    "舊",
    "新",
  );
  for (
    const want of [
      "第 3 輪",
      "要明顯變好才上",
      "16 題",
      "拿掉：q1#1",
      "| 現在（舊） | 100 |",
      "| 新版（新） | 100 |",
    ]
  ) assert(text.includes(want), `${want}\n${text}`);
  assert(report(judge(100, 30, 10), "舊", "新").includes("沒有變差就上"));
});

Deno.test("算分的局面：只有第 4 輪有；題庫先核對鎖住的雜湊，再跟 key.json 記的比，出表之後題庫改了就不算（#142 主審第 1 輪 P2）", async () => {
  assertEquals(await situationsFor({ round: 2 }), undefined);
  const ok = await situationsFor({
    round: 4,
    casesSha256: QUESTION_SET_R4_SHA256,
  });
  assertEquals(ok?.size, 19);
  assertEquals(ok?.get("r4_real_invite"), "她真的約他");
  await assertRejects(
    () => situationsFor({ round: 4, casesSha256: "別的題庫" }),
    Error,
    "key.json 記的題庫雜湊",
  );
  await assertRejects(
    () => situationsFor({ round: 4 }),
    Error,
    "key.json 記的題庫雜湊",
  );
  // 本機題庫的 kind 改了：雜湊對不上，擋下。
  const tampered = (url: URL) =>
    Deno.readTextFile(url).then((text) =>
      text.replace('"kind": "invite"', '"kind": "ask"')
    );
  await assertRejects(
    () =>
      situationsFor(
        { round: 4, casesSha256: QUESTION_SET_R4_SHA256 },
        tampered,
      ),
    Error,
    "跟鎖住的那一份不一樣",
  );
});
