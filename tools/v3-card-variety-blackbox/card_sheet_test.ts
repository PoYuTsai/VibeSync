import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  buildSheets,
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
const record = (
  caseId: string,
  arm: string,
  repeat: number,
  more: Partial<SheetRecord> = {},
): SheetRecord => ({
  caseId,
  arm,
  repeat,
  decision: "send",
  errorCode: null,
  cards: [1, 2, 3].map((slot) => ({
    slot,
    messages: [`${caseId} ${arm === NEW ? "新" : "舊"} ${repeat}-${slot}`],
    hasInventedDetail: false,
  })),
  specs: [
    { task: "接住" },
    { task: "接住", direction: "問下去" },
    { task: "帶張力" },
  ],
  ...more,
});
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
const longestRun = (sides: readonly string[]) => {
  let longest = 0;
  let run = 0;
  sides.forEach((s, i) => {
    run = i > 0 && s === sides[i - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  return longest;
};

Deno.test("逐張表：每一題兩次、兩版都在，同一題的兩次在不同份，三份的題數差不超過 1", () => {
  const { key, parts } = build();
  assertEquals(parts.length, 3);
  const instances = new Map<string, number>();
  for (const row of key) {
    if (row.old) continue;
    instances.set(`${row.caseId}#${row.repeat}`, row.part);
  }
  assertEquals(instances.size, 32);
  for (const q of QUESTIONS) {
    assert(instances.get(`${q.id}#1`) !== instances.get(`${q.id}#2`), q.id);
  }
  const sizes = [1, 2, 3].map((p) =>
    [...instances.values()].filter((x) => x === p).length
  ).sort();
  assertEquals(sizes, [10, 11, 11]);
  // 兩版的卡都照 records 的順序、一張不少。
  for (const r of RECORDS) {
    const rows = key.filter((k) =>
      !k.old && k.caseId === r.caseId && k.repeat === r.repeat &&
      k.arm === r.arm
    );
    assertEquals(
      rows.map((k) => [k.slot, k.messages]),
      r.cards.map((c) => [c.slot, c.messages]),
    );
    assertEquals(rows.map((k) => [k.task, k.direction]), [
      ["接住", null],
      ["接住", "問下去"],
      ["帶張力", null],
    ]);
    assertEquals(new Set(rows.map((k) => k.group)).size, 1);
  }
});

Deno.test("新舊各半：每一份 A、B 差不超過 1、同一邊最多連續 2 題；同一題的兩次左右相反", () => {
  const { key } = build();
  for (const part of [1, 2, 3]) {
    const sides: string[] = [];
    const seen = new Set<number>();
    for (const row of key.filter((k) => k.part === part && k.arm === NEW)) {
      if (seen.has(row.question)) continue;
      seen.add(row.question);
      sides.push(row.group);
    }
    const a = sides.filter((s) => s === "A").length;
    assert(Math.abs(a - (sides.length - a)) <= 1, `${part} ${sides}`);
    assert(longestRun(sides) <= 2, `${part} ${sides}`);
  }
  for (const q of QUESTIONS) {
    const groups = [1, 2].map((r) =>
      key.find((k) => k.caseId === q.id && k.repeat === r && k.arm === NEW)!
        .group
    );
    assert(groups[0] !== groups[1], q.id);
  }
});

Deno.test("逐張表的文字：每一份從 (1) 連號、一題兩組、有照實註明 AI 編的細節；看不到哪一版、哪一種卡、以前標過什麼", () => {
  const { key, parts } = build({
    records: RECORDS.map((r) => ({
      ...r,
      cards: r.cards.map((c) => ({ ...c, hasInventedDetail: c.slot === 3 })),
    })),
  });
  parts.forEach((markdown, i) => {
    const rows = key.filter((k) => k.part === i + 1);
    const numbers = [...markdown.matchAll(/^\((\d+)\) /gm)].map((m) =>
      Number(m[1])
    );
    assertEquals(numbers, rows.map((_, n) => n + 1));
    assertEquals(rows.map((k) => k.n), numbers);
    const questions = [...markdown.matchAll(/^\*\*第 (\d+) 題\*\*$/gm)];
    assertEquals(
      questions.map((m) => Number(m[1])),
      questions.map((_, n) => n + 1),
    );
    assertEquals([...markdown.matchAll(/^A 組$/gm)].length, questions.length);
    assertEquals([...markdown.matchAll(/^B 組$/gm)].length, questions.length);
    assert(markdown.includes(INVENTED_NOTE));
    for (
      const leak of [
        BASE,
        "ask_budget",
        "awk-r1",
        "打勾過",
        "接住",
        "問下去",
        "帶張力",
        "repeat",
        ...QUESTIONS.map((q) => `${q.id}__`),
      ]
    ) assertEquals(markdown.includes(leak), false, leak);
    // 每一行卡片的字跟對照表一樣。
    const lines = [...markdown.matchAll(/^\((\d+)\) (.*)$/gm)].map((m) => m[2]);
    assertEquals(
      lines.map((l) => l.replace(INVENTED_NOTE, "")),
      rows.map((k) => k.messages.join(" ／ ")),
    );
  });
});

Deno.test("混入以前標過的卡（量 4）：每一份 4 張，是同一題的卡、不跟這一題的新卡重複、整輪不重複，三種標記都有；不標示", () => {
  const { key, parts } = build();
  const old = key.filter((k) => k.old);
  assertEquals([1, 2, 3].map((p) => old.filter((k) => k.part === p).length), [
    4,
    4,
    4,
  ]);
  for (const row of old) {
    assertEquals(row.arm, null);
    const mates = key.filter((k) =>
      k.part === row.part && k.question === row.question
    );
    assertEquals(new Set(mates.map((k) => k.caseId)), new Set([row.caseId]));
    // 混的是同一題的卡，不是別題的。
    assert(
      row.messages[0].startsWith(`以前的 ${row.caseId} `),
      row.messages[0],
    );
    const same = mates.filter((k) =>
      k.messages.join("\n") === row.messages.join("\n")
    );
    assertEquals(same.length, 1);
  }
  const texts = old.map((k) => k.messages.join("\n"));
  assertEquals(new Set(texts).size, texts.length);
  for (const part of [1, 2, 3]) {
    const labels = new Set(
      old.filter((k) => k.part === part).map((k) => k.old!.label),
    );
    assertEquals(labels, new Set(LABELS));
  }
  // 每一題最多混一張。
  const places = old.map((k) => `${k.part}-${k.question}`);
  assertEquals(new Set(places).size, places.length);
  assert(parts.every((m) => !m.includes("以前標過")));
  // 每題只有一張舊卡時，同一題出現在兩份也不會混兩次（換種子都一樣）。
  for (let seed = 1; seed <= 40; seed++) {
    const picked = build({
      seed,
      old: OLD.filter((o) => o.label === "打勾"),
      oldPerPart: 3,
    }).key.filter((k) => k.old).map((k) => k.messages.join("\n"));
    assertEquals(new Set(picked).size, picked.length, String(seed));
  }
  // 不混：一張都沒有。
  assertEquals(build({ old: [], oldPerPart: 0 }).key.some((k) => k.old), false);
  assertThrows(
    () => build({ old: OLD.slice(0, 3), oldPerPart: 4 }),
    Error,
    "以前標過的卡不夠",
  );
});

Deno.test("同一個種子排法一樣、換種子不一樣；份數要比同一題的次數多", () => {
  assertEquals(build().parts, build().parts);
  assert(build().parts.join() !== build({ seed: 7 }).parts.join());
  assertThrows(() => build({ parts: 1 }), Error, "份數");
  assertThrows(() => build({ next: BASE }), Error, "同一臂");
  for (const oldPerPart of [NaN, -1, 1.5]) {
    assertThrows(
      () => build({ oldPerPart }),
      Error,
      "混入",
      String(oldPerPart),
    );
  }
  for (const seed of [NaN, 1.5]) {
    assertThrows(() => build({ seed }), Error, "種子", String(seed));
  }
});

Deno.test("訊息裡有換行也只佔一行，不會把一張卡拆成兩行；對照表留原文", () => {
  const { key, parts } = build({
    records: RECORDS.map((r) => ({
      ...r,
      cards: r.cards.map((c) => ({
        ...c,
        messages: ["第一句 \n 第二句", "好"],
      })),
    })),
    old: [],
    oldPerPart: 0,
  });
  parts.forEach((markdown, i) => {
    const lines = [...markdown.matchAll(/^\((\d+)\) (.*)$/gm)];
    const rows = key.filter((k) => k.part === i + 1);
    assertEquals(lines.length, rows.length);
    assert(lines.every((m) => m[2] === "第一句 第二句 ／ 好"));
    assert(rows.every((k) => k.messages[0] === "第一句 \n 第二句"));
  });
});

Deno.test("有缺的就不出表：沒出卡、被切斷、少一次、少一版都列出來；兩版都拿掉的那一次用 drop 明講", () => {
  const bad = RECORDS.map((r) =>
    r.caseId === "q1" && r.repeat === 1 && r.arm === NEW
      ? { ...r, decision: "do_not_send", cards: [] }
      : r.caseId === "q2" && r.repeat === 2 && r.arm === BASE
      ? { ...r, errorCode: "STREAM_MAX_TOKENS" }
      : r
  ).filter((r) => !(r.caseId === "q3" && r.repeat === 1 && r.arm === BASE));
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
      "q1#1 awkward_fix+ask_budget 沒出卡",
      "q2#2 awkward_fix STREAM_MAX_TOKENS",
      "q3#1 awkward_fix 沒有紀錄",
    ]
  ) assert(error.message.includes(want), error.message);
  const kept = completeInstances({
    ...args,
    drop: ["q1#1", "q2#2", "q3#1"],
  });
  assertEquals(kept.length, 29);
  assertThrows(
    () => completeInstances({ ...args, drop: ["q99#1"] }),
    Error,
    "q99#1",
  );
  // 拿掉的那一次兩版都不在表裡。
  const { key } = build({ records: bad, drop: ["q1#1", "q2#2", "q3#1"] });
  assertEquals(
    key.some((k) => !k.old && k.caseId === "q1" && k.repeat === 1),
    false,
  );
});

Deno.test("來源要是用 --round 真跑出來的、題庫跟跑的時候同一份；不是就不出表", () => {
  const good = { mode: "paid", round: 1, repeat: 2, casesSha256: "abc" };
  assertEquals(checkSource(good, "abc"), undefined);
  const bad: [string, Record<string, unknown>, string][] = [
    ["真跑", { ...good, mode: "dry-run" }, "abc"],
    ["真跑", { ...good, round: null }, "abc"],
    ["真跑", { ...good, round: undefined }, "abc"],
    ["題庫", good, "abd"],
    ["題庫", { ...good, casesSha256: undefined }, "abc"],
    ["次數", { ...good, repeat: undefined }, "abc"],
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
