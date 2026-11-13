import { assertEquals } from "jsr:@std/assert@1";
import {
  charCount,
  formatShape,
  herLastTurnChars,
  NAMED_PHRASES,
  shapeStats,
} from "./shape.ts";

Deno.test("字數：空白與標點不算", () => {
  assertEquals(charCount("哈哈好，我收回 剛剛那句！"), 10);
  assertEquals(charCount("被你發現了"), 5);
  assertEquals(charCount(" ／ ？"), 0);
});

Deno.test("她這一輪的字數：只算最後一則他的訊息之後她傳的", () => {
  assertEquals(
    herLastTurnChars([
      { isFromMe: false, content: "前面那句不算" },
      { isFromMe: true, content: "今天還好嗎" },
      { isFromMe: false, content: "還好" },
      { isFromMe: false, content: "有點累。" },
    ]),
    5,
  );
  assertEquals(herLastTurnChars([{ isFromMe: true, content: "嗨" }]), 0);
});

Deno.test("形狀與回歸表：則數、字數、比她這一輪長、空格、編的、哈哈、問句、點名過的說法、各種卡的一則比例", () => {
  const records = [
    {
      caseId: "a",
      cards: [
        { slot: 1, messages: ["被你發現了"], hasInventedDetail: false },
        {
          slot: 2,
          messages: ["有啊，這點我很欣賞", "你下次還想吃什麼？"],
          hasInventedDetail: true,
        },
        { slot: 3, messages: ["因為＿＿哈哈"] },
      ],
      specs: [
        { task: "接住" },
        { task: "接住", direction: "輕鬆自信" },
        { task: "接住", direction: "分享感受" },
      ],
    },
    {
      caseId: "b",
      cards: [{ slot: 1, messages: ["一", "二", "三"] }],
      specs: [{ task: "共鳴" }],
    },
  ];
  const stats = shapeStats(records, (id) => (id === "a" ? 6 : null));
  assertEquals([stats.sets, stats.cards], [2, 4]);
  assertEquals(stats.cardsPerSet, { "3": 1, "1": 1 });
  assertEquals(
    [stats.oneMessage, stats.twoMessages, stats.threeOrMore],
    [2, 1, 1],
  );
  // 字數：5、16、6（空格算字）、3。
  assertEquals(stats.chars, { median: 5.5, q1: 5, q3: 16, max: 16 });
  assertEquals(stats.longerThanNatural, 0);
  // 只有情境 a 給得出她這一輪的字數（6 個字）：三張裡一張比她長。
  assertEquals([stats.longerThanHerTurn, stats.comparable], [1, 3]);
  assertEquals(
    [stats.withBlank, stats.invented, stats.haha, stats.withQuestion],
    [1, 1, 1, 1],
  );
  assertEquals(stats.phrases["欣賞"], 1);
  assertEquals(
    Object.values(stats.phrases).reduce((sum, n) => sum + n, 0),
    1,
  );
  assertEquals(Object.keys(stats.phrases), [...NAMED_PHRASES]);
  assertEquals(stats.byKind, {
    接住: [1, 1],
    輕鬆自信: [1, 0],
    分享感受: [1, 1],
    共鳴: [1, 0],
  });
  const text = formatShape(stats);
  for (
    const part of [
      "2 組、4 張卡",
      "只有一則 2（50%）",
      "比她這一輪還長：1/3（33%）",
      "點名過的說法：「欣賞」1 張",
      "輕鬆自信 0/1",
    ]
  ) {
    assertEquals(text.includes(part), true, part);
  }
  assertEquals(
    formatShape(shapeStats([])).includes("點名過的說法：沒有出現"),
    true,
  );
});
