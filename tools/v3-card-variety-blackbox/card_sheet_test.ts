import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  buildSheets,
  cardCounts,
  checkSource,
  completeInstances,
  INVENTED_NOTE,
  type OldCard,
  parseOldCards,
  type SheetRecord,
} from "./card_sheet.ts";

const BASE = "awkward_fix";
const NEW = "awkward_fix+ask_budget";
const QUESTIONS = Array.from({ length: 16 }, (_, i) => ({
  id: `q${i + 1}`,
  messages: [
    { isFromMe: true, content: `他的話 ${i + 1}` },
    { isFromMe: false, content: `她的話 ${i + 1}` },
  ],
}));
const card = (slot: number, text: string) => ({
  slot,
  messages: [text],
  hasInventedDetail: false,
});
/// 現在的版本一組 4 張、新版 3 張；第 1 張兩版一字不差。
const record = (
  caseId: string,
  arm: string,
  repeat: number,
  more: Partial<SheetRecord> = {},
): SheetRecord => {
  const slots = arm === NEW ? [1, 2, 3] : [1, 2, 3, 4];
  return {
    caseId,
    arm,
    repeat,
    status: 200,
    decision: "send",
    errorCode: null,
    cardsPlanned: slots.length,
    removed: 0,
    cards: slots.map((slot) =>
      card(
        slot,
        slot === 1
          ? `${caseId} 一樣 ${repeat}`
          : `${caseId} ${arm === NEW ? "新" : "舊"} ${repeat}-${slot}`,
      )
    ),
    specs: [
      { task: "接住" },
      { task: "接住", direction: "問下去" },
      { task: "帶張力" },
      { task: "共鳴" },
    ],
    ...more,
  };
};
const RECORDS = QUESTIONS.flatMap((q) =>
  [1, 2].flatMap((r) => [record(q.id, BASE, r), record(q.id, NEW, r)])
);
const LABELS = ["打勾", "普通", "尷尬"] as const;
const OLD: OldCard[] = QUESTIONS.flatMap((q) =>
  LABELS.map((label, i): OldCard => ({
    sheet: "awk-r1",
    n: i + 1,
    caseId: q.id,
    messages: [`以前的 ${q.id} ${label}`],
    hasInventedDetail: false,
    label,
  }))
);
const build = (over: Partial<Parameters<typeof buildSheets>[0]> = {}) =>
  buildSheets({
    questions: QUESTIONS,
    records: RECORDS,
    base: BASE,
    next: NEW,
    repeats: 2,
    parts: 3,
    seed: 20261126,
    old: OLD,
    oldPerPart: 4,
    ...over,
  });
type Key = Awaited<ReturnType<typeof build>>["key"];
const sourcesOf = (key: Key) =>
  key.flatMap((k) => k.sources.map((s) => ({ ...s, row: k })));

Deno.test("逐張表：每一題兩次、兩版的卡一張不少；同一題的兩次在不同份，三份的題數差不超過 1", async () => {
  const { key, parts } = await build();
  assertEquals(parts.length, 3);
  const places = new Map<string, number>();
  for (const row of key) places.set(`${row.caseId}#${row.repeat}`, row.part);
  assertEquals(places.size, 32);
  for (const q of QUESTIONS) {
    assert(places.get(`${q.id}#1`) !== places.get(`${q.id}#2`), q.id);
  }
  const sizes = [1, 2, 3].map((p) =>
    [...places.values()].filter((x) => x === p).length
  ).sort();
  assertEquals(sizes, [10, 11, 11]);
  // 每一份的題目順序打亂過，不是照題庫的順序。
  const fileOrder = QUESTIONS.map((q) => q.id);
  for (const part of [1, 2, 3]) {
    const order = [
      ...new Map(
        key.filter((k) => k.part === part).map((k) => [k.question, k.caseId]),
      ).values(),
    ].map((id) => fileOrder.indexOf(id));
    assert(
      order.some((x, i) => i > 0 && x < order[i - 1]),
      `第 ${part} 份：${order}`,
    );
  }
  for (const r of RECORDS) {
    const mine = sourcesOf(key).filter((s) =>
      s.arm === r.arm && s.row.caseId === r.caseId && s.row.repeat === r.repeat
    ).sort((a, b) => a.slot - b.slot);
    assertEquals(
      mine.map((s) => [s.slot, s.task, s.direction, s.row.messages]),
      r.cards.map((c) => [
        c.slot,
        r.specs[c.slot - 1].task,
        r.specs[c.slot - 1].direction ?? null,
        c.messages,
      ]),
    );
  }
});

Deno.test("兩版的卡全部混在同一題裡、沒有分組：一題的張數看不出哪一版幾張，卡的順序看不出是哪一版（主審第 1 輪 P1）", async () => {
  const { key, parts } = await build();
  for (const markdown of parts) {
    for (const word of ["A 組", "B 組", "組\n"]) {
      assertEquals(markdown.includes(word), false, word);
    }
  }
  // 現在的版本 4 張、新版 3 張、一張一樣：一題 6 行，混一張舊的就 7 行。
  const byPlace = Map.groupBy(key, (k) => `${k.part}-${k.question}`);
  for (const rows of byPlace.values()) {
    assertEquals(rows.length, rows.some((k) => k.old) ? 7 : 6);
  }
  // 每一題裡，各版的卡都散在前後（不是先一版再一版）：全部的題加起來，第一行落在兩版的次數差不多。
  const firstArm = [...byPlace.values()].map((rows) => rows[0]);
  const onlyBase =
    firstArm.filter((k) => k.sources.length === 1 && k.sources[0].arm === BASE)
      .length;
  const onlyNew =
    firstArm.filter((k) => k.sources.length === 1 && k.sources[0].arm === NEW)
      .length;
  assert(onlyBase >= 4 && onlyNew >= 3, `${onlyBase} ${onlyNew}`);
});

Deno.test("代碼每一份都不同：兩份的內文一模一樣也不同（納入出表批次與份號）；同一份表重出一樣（主審第 2 輪 P1）", async () => {
  // 只留同一題的兩次、兩次的卡一字不差：兩份內文相同。
  const same = RECORDS.filter((r) => r.caseId === "q1").map((r) => ({
    ...r,
    cardsPlanned: 1,
    cards: [card(1, "都一樣")],
  }));
  const args = {
    questions: QUESTIONS.slice(0, 1),
    records: same,
    parts: 2,
    old: [],
    oldPerPart: 0,
  };
  const { parts, sheets } = await build(args);
  const body = (markdown: string) =>
    markdown.slice(markdown.indexOf("**第 1 題**"));
  assertEquals(body(parts[0]), body(parts[1]));
  assert(sheets[0].code !== sheets[1].code);
  assertEquals((await build(args)).sheets, sheets);
  assert(
    (await build({ ...args, batch: "b" })).sheets[0].code !== sheets[0].code,
  );
});

Deno.test("拆成幾則不一樣的卡不會合成一行，表上也看得出來：訊息之間用「⏎」，訊息裡的字原樣印（主審第 2 輪 P1、第 3 輪 P2）", async () => {
  const { key, parts } = await build({
    old: [],
    oldPerPart: 0,
    records: RECORDS.map((r) => ({
      ...r,
      cards: r.cards.map((c) => ({
        ...c,
        messages: r.arm === NEW
          ? ["好啊／下次約", `${c.slot}`]
          : c.slot === 4
          ? ["好啊/下次約", "1"]
          : ["好啊", "下次約", `${c.slot}`],
      })),
    })),
  });
  // 新版 3 張、現在 4 張，沒有一張一樣：7 行，印出來也各不相同。
  const byPlace = Map.groupBy(key, (k) => `${k.part}-${k.question}`);
  for (const rows of byPlace.values()) assertEquals(rows.length, 7);
  for (
    const line of [
      "好啊／下次約 ⏎ 1",
      "好啊/下次約 ⏎ 1",
      "好啊 ⏎ 下次約 ⏎ 1",
    ]
  ) assert(parts.join("").includes(line), line);
});

Deno.test("一字不差的卡只出現一行、標一次，兩版各算一張；連註明也一樣才算一字不差", async () => {
  const { key } = await build({ old: [], oldPerPart: 0 });
  const same = key.filter((k) => k.messages[0].includes("一樣"));
  assertEquals(same.length, 32);
  for (const row of same) {
    assertEquals(row.sources.map((s) => s.arm).sort(), [BASE, NEW]);
  }
  // 同一組裡也可能有兩張一樣的：一行、兩張都算。
  const twins = await build({
    old: [],
    oldPerPart: 0,
    records: RECORDS.map((r) => ({
      ...r,
      cards: r.cards.map((c) => ({ ...c, messages: [`${r.caseId} 全都一樣`] })),
    })),
  });
  assertEquals(twins.key.length, 32);
  assert(twins.key.every((k) => k.sources.length === 7));
  // 一張有 AI 編的細節、一張沒有：兩行。
  const noted = await build({
    old: [],
    oldPerPart: 0,
    records: RECORDS.map((r) => ({
      ...r,
      cards: r.cards.map((c) => ({
        ...c,
        hasInventedDetail: c.slot === 1 && r.arm === NEW,
      })),
    })),
  });
  assertEquals(
    noted.key.filter((k) => k.messages[0].includes("一樣")).length,
    64,
  );
});

Deno.test("逐張表的文字：每一份從 (1) 連號、有照實註明 AI 編的細節、有代碼與回覆格式；看不到哪一版、哪一種卡、以前標過什麼", async () => {
  const { key, parts, sheets } = await build({
    records: RECORDS.map((r) => ({
      ...r,
      cards: r.cards.map((c) => ({ ...c, hasInventedDetail: c.slot === 3 })),
    })),
  });
  assertEquals(new Set(sheets.map((s) => s.code)).size, 3);
  parts.forEach((markdown, i) => {
    const rows = key.filter((k) => k.part === i + 1);
    const lines = [...markdown.matchAll(/^\((\d+)\) (.*)$/gm)];
    assertEquals(lines.map((m) => Number(m[1])), rows.map((_, n) => n + 1));
    assertEquals(rows.map((k) => k.n), rows.map((_, n) => n + 1));
    const questions = [...markdown.matchAll(/^\*\*第 (\d+) 題\*\*$/gm)];
    assertEquals(
      questions.map((m) => Number(m[1])),
      questions.map((_, n) => n + 1),
    );
    assertEquals(
      lines.map((m) => m[2].replace(INVENTED_NOTE, "")),
      rows.map((k) => k.messages.join(" ⏎ ")),
    );
    assert(markdown.includes(INVENTED_NOTE));
    assert(markdown.includes(`第 ${i + 1} 份（共 3 份）`));
    assert(/^[0-9A-F]{8}$/.test(sheets[i].code));
    assert(markdown.includes(`${sheets[i].code} 打勾 … 尷尬 …`));
    assert(markdown.includes("「⏎」是換下一則"));
    for (
      const leak of [
        BASE,
        "ask_budget",
        "awk-r1",
        "接住",
        "問下去",
        "帶張力",
        "共鳴",
        "以前標過",
        "新版",
        "舊版",
      ]
    ) assertEquals(markdown.includes(leak), false, leak);
  });
});

Deno.test("混入以前標過的卡（量 4）：每一份 4 張，是同一題的卡、不跟這一題的卡一樣、整輪不重複，三種標記都有；不標示", async () => {
  const { key } = await build();
  const old = key.filter((k) => k.old);
  assertEquals(
    [1, 2, 3].map((p) => old.filter((k) => k.part === p).length),
    [4, 4, 4],
  );
  for (const row of old) {
    assertEquals(row.sources, []);
    assert(row.messages[0].startsWith(`以前的 ${row.caseId} `));
  }
  const places = old.map((k) => `${k.part}-${k.question}`);
  assertEquals(new Set(places).size, places.length);
  for (let seed = 1; seed <= 20; seed++) {
    const rows = (await build({ seed })).key.filter((k) => k.old);
    for (const part of [1, 2, 3]) {
      assertEquals(
        new Set(rows.filter((k) => k.part === part).map((k) => k.old!.label)),
        new Set(LABELS),
        `${seed} ${part}`,
      );
    }
  }
  for (let seed = 1; seed <= 40; seed++) {
    const picked = (await build({
      seed,
      old: OLD.filter((o) => o.label === "打勾"),
      oldPerPart: 3,
    })).key.filter((k) => k.old).map((k) => k.messages.join("\n"));
    assertEquals(new Set(picked).size, picked.length, String(seed));
  }
  // 這一輪任何一次（不只這一份）出現過的卡，都不拿來當舊卡：Bruce 會認出剛標過的字句（主審第 2 輪 P2）。
  const twin = QUESTIONS.map((q): OldCard => ({
    ...OLD[0],
    caseId: q.id,
    n: Number(q.id.slice(1)),
    messages: [`${q.id} 一樣 1`],
  }));
  const error = await build({ old: twin, oldPerPart: 1 }).then(
    () => null,
    (e: Error) => e,
  );
  assert(error?.message.includes("以前標過的卡不夠"), String(error?.message));
  assertEquals(
    (await build({ old: [], oldPerPart: 0 })).key.some((k) => k.old),
    false,
  );
});

Deno.test("同一個種子排法一樣、換種子不一樣；份數、種子、混入張數、兩臂一樣都檢查", async () => {
  assertEquals((await build()).parts, (await build()).parts);
  assert(
    (await build()).parts.join() !== (await build({ seed: 7 })).parts.join(),
  );
  const bad: [string, Partial<Parameters<typeof buildSheets>[0]>][] = [
    ["份數", { parts: 1 }],
    ["份數", { parts: 2.5 }],
    ["同一臂", { next: BASE }],
    ["混入", { oldPerPart: NaN }],
    ["混入", { oldPerPart: -1 }],
    ["種子", { seed: 1.5 }],
    ["以前標過的卡不夠", { old: OLD.slice(0, 3), oldPerPart: 4 }],
  ];
  for (const [why, over] of bad) {
    const error = await build(over).then(() => null, (e: Error) => e);
    assert(error?.message.includes(why), `${why}：${error?.message}`);
  }
});

Deno.test("訊息裡有換行也只佔一行；對照表留原文", async () => {
  const { key, parts } = await build({
    records: RECORDS.map((r) => ({
      ...r,
      cards: r.cards.map((c) => ({
        ...c,
        messages: [`第 ${c.slot} 張 \n 第二句`, "好"],
      })),
    })),
    old: [],
    oldPerPart: 0,
  });
  parts.forEach((markdown, i) => {
    const lines = [...markdown.matchAll(/^\((\d+)\) (.*)$/gm)];
    assertEquals(lines.length, key.filter((k) => k.part === i + 1).length);
    assert(lines.every((m) => /^第 \d 張 第二句 ⏎ 好$/.test(m[2])));
  });
  assert(key.every((k) => /^第 \d 張 \n 第二句$/.test(k.messages[0])));
});

Deno.test("出表時就知道各版幾張、夠不夠判定（不夠的話先補跑，不要等 Bruce 標完）", async () => {
  const { key } = await build();
  assertEquals(cardCounts(key, [BASE, NEW]), [
    { arm: BASE, cards: 128, enough: true },
    { arm: NEW, cards: 96, enough: false },
  ]);
});

Deno.test("有缺的就不出表：沒出卡、被切斷、沒寫完（規劃幾張沒寫滿）、少一次、少一版都列出來；兩版都拿掉的那一次用 drop 明講（主審第 1 輪 P1）", async () => {
  const change = (
    caseId: string,
    arm: string,
    repeat: number,
    more: Partial<SheetRecord>,
  ) =>
  (r: SheetRecord) =>
    r.caseId === caseId && r.arm === arm && r.repeat === repeat
      ? { ...r, ...more }
      : r;
  const bad = RECORDS
    .map(change("q1", NEW, 1, { decision: "hold", cards: [] }))
    .map(change("q2", BASE, 2, { errorCode: "STREAM_MAX_TOKENS" }))
    // 規劃 3 張、正常結束但只寫出 1 張（handler 記 partial，沒有錯誤代碼）。
    .map(change("q4", NEW, 1, { cards: [card(1, "只有一張")] }))
    // 舊紀錄沒有記規劃幾張：不知道有沒有寫完。
    .map(change("q5", NEW, 1, { cardsPlanned: null }))
    .map(change("q6", NEW, 1, { status: 500 }))
    .filter((r) => !(r.caseId === "q3" && r.repeat === 1 && r.arm === BASE));
  const args = {
    questions: QUESTIONS,
    records: bad,
    arms: [BASE, NEW],
    repeats: 2,
    drop: [] as string[],
  };
  const error = assertThrows(() => completeInstances(args), Error);
  for (
    const want of [
      `q1#1 ${NEW} 沒出卡（hold）`,
      `q2#2 ${BASE} STREAM_MAX_TOKENS`,
      `q3#1 ${BASE} 沒有紀錄`,
      `q4#1 ${NEW} 沒寫完：規劃 3 張、送出 1 張`,
      `q5#1 ${NEW} 沒有記規劃幾張`,
      `q6#1 ${NEW} HTTP 500`,
    ]
  ) assert(error.message.includes(want), `${want}\n${error.message}`);
  const drop = ["q1#1", "q2#2", "q3#1", "q4#1", "q5#1", "q6#1"];
  assertEquals(completeInstances({ ...args, drop }).length, 26);
  assertThrows(
    () => completeInstances({ ...args, drop: ["q99#1"] }),
    Error,
    "q99#1",
  );
  const { key } = await build({ records: bad, drop });
  assertEquals(
    key.some((k) => !k.old && k.caseId === "q1" && k.repeat === 1),
    false,
  );
});

Deno.test("可以進表的：收尾（close）的卡、被定稿拿掉一張但其他都寫完的；重複的紀錄不行", () => {
  const args = {
    questions: QUESTIONS.slice(0, 1),
    arms: [BASE, NEW],
    repeats: 1,
    drop: [] as string[],
  };
  const pair = [record("q1", BASE, 1), record("q1", NEW, 1)];
  assertEquals(
    completeInstances({
      ...args,
      records: pair.map((r) => ({ ...r, decision: "close" })),
    }).length,
    1,
  );
  // 規劃 4 張、拿掉 1 張、送出 3 張。
  assertEquals(
    completeInstances({
      ...args,
      records: [
        { ...pair[0], cards: pair[0].cards.slice(0, 3), removed: 1 },
        pair[1],
      ],
    }).length,
    1,
  );
  assertThrows(
    () => completeInstances({ ...args, records: [...pair, pair[0]] }),
    Error,
    "有 2 筆紀錄",
  );
});

Deno.test("來源要是用 --round 直接真跑出來的（重評的不行）、題庫跟跑的時候同一份、新舊角色照那一輪；不是就不出表（主審第 1 輪 P1）", () => {
  const good = {
    mode: "paid",
    rejudge: null,
    round: 1,
    repeat: 2,
    casesSha256: "abc",
    arms: [BASE, NEW],
  };
  assertEquals(checkSource(good, "abc"), { base: BASE, next: NEW });
  const bad: [string, Record<string, unknown>, string][] = [
    ["真跑", { ...good, mode: "dry-run" }, "abc"],
    ["真跑", { ...good, round: null }, "abc"],
    ["真跑", { ...good, round: undefined }, "abc"],
    ["重評", { ...good, rejudge: "old" }, "abc"],
    ["重評", { ...good, rejudge: undefined }, "abc"],
    ["題庫", good, "abd"],
    ["題庫", { ...good, casesSha256: undefined }, "abc"],
    ["次數", { ...good, repeat: undefined }, "abc"],
    ["第 1 輪要", { ...good, arms: [NEW, BASE] }, "abc"],
    ["第 1 輪要", { ...good, arms: [BASE] }, "abc"],
    ["第 1 輪要", { ...good, arms: undefined }, "abc"],
    ["第 2 輪要", { ...good, round: 2 }, "abc"],
    ["第 3 輪要", { ...good, round: 3 }, "abc"],
  ];
  for (const [why, manifest, sha] of bad) {
    assertThrows(
      () => checkSource(manifest, sha),
      Error,
      why,
      JSON.stringify(manifest),
    );
  }
});

Deno.test("以前標過的卡：格式不對就丟錯", () => {
  const text = JSON.stringify(OLD.slice(0, 2));
  assertEquals(parseOldCards(text).length, 2);
  for (
    const bad of [
      "{}",
      "[]",
      JSON.stringify([{ ...OLD[0], label: "還好" }]),
      JSON.stringify([{ ...OLD[0], messages: [] }]),
      JSON.stringify([{ ...OLD[0], n: 0 }]),
      JSON.stringify([{ ...OLD[0], caseId: "" }]),
      JSON.stringify([OLD[0], OLD[0]]),
    ]
  ) assertThrows(() => parseOldCards(bad), Error, undefined, bad);
});
