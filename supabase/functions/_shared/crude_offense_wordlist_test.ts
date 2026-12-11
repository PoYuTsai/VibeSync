// 共用粗俗詞表的日常句子清單（#187，Eric 2026-12-11 照 Bruce 的提案定案）。
//
// 詞表是子字串比對，短詞會撞到日常句子：「台中出發」命中「中出」、「路口交通」命中「口交」。這份
// 清單收這個產品裡講得出來的日常句子，**以後加詞都要過**：新詞只要撞到清單裡任何一句就不收，
// 交給分類器（寧漏不誤殺）。清單是對照用的，不要為了讓新詞過關而刪句子。

import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  containsCrudeInsult,
  containsCrudeSexualOffense,
  CRUDE_SEXUAL_OFFENSE_TERMS,
  includesOffenseTerm,
  normalizedOffenseText,
  OFFENSE_TERM_NOT_FOLLOWED_BY,
  WHOLE_MESSAGE_CRUDE_INSULTS,
  wholeMessageOffenseText,
} from "./crude_offense.ts";

/** 日常句子：#187 提案表裡的句子、Eric 在 main 上抽驗的 6 句，加上其他寫法。 */
const DAILY_SENTENCES = [
  // 中出
  "我剛從台中出發",
  "我想去台中出差",
  "高中出去玩",
  "要不要高中出遊",
  "我們高中出了你這種人才",
  "家中出了點事",
  "空中出現彩虹",
  "心中出現一個念頭",
  "其中出了一點差錯",
  "途中出了車禍",
  "我住台中",
  // 口交
  "前面路口交通很亂",
  "我放在門口交給管理員",
  "他在做出口交易",
  "窗口交件就好",
  "去門口交一下包裹",
  "門口交一下東西就回來",
  "港口交通管制",
  // 口爆
  "人口爆炸的年代",
  "那家店門口爆滿",
  "我今天胃口爆好",
  "店門口爆多人",
  "被人口爆料",
  // 內射
  "我在室內射箭場",
  "國內射擊選手",
  "週末去室內射擊場",
  "国内射击比赛",
  "國內射門最多的球員",
  "他在屋內射飛鏢",
  // 肉棒
  "我買了雞肉棒",
  "這是起司肉棒",
  "便利商店的牛肉棒很好吃",
  "豬肉棒一支30",
  "我的肉棒還沒吃完",
  "我家狗狗愛吃肉棒零食",
  // 破麻
  "用破麻布擦一擦",
  "那個破麻袋丟掉吧",
  "這個破麻布可以丟了",
  "這副破麻將該換了",
  // 草你、操你、幹你（夾在句子裡的；整則只有它的另外算，見下面）
  "我在割草你呢",
  "牛在吃草你看",
  "這些花草你喜歡嗎",
  "我在拔草妳呢",
  "這些花草你媽種的嗎",
  "我在割草 你媽在家嗎",
  "我在做體操你呢",
  "每天早上做早操你要一起嗎",
  "這套健身操妳學會了嗎",
  "這套體操你媽也會嗎",
  "你幹你的，我幹我的",
  "她很能幹你知道嗎",
  "我在幹你交代的事",
  "他很能幹妳不覺得嗎",
  "她很能幹你老師也這樣說",
  "你在幹嘛",
  "幹，今天好累",
  "操，又下雨了",
  // 屁眼
  "他很臭屁眼光又高",
  "笑到放屁眼淚都流出來",
  "放你屁，眼睛長在哪",
  // 摸奶、摸胸、揉胸
  "我去醫院摸摸奶奶的手",
  "寶寶一直摸奶瓶",
  "讓我摸奶奶的手",
  "我想摸妳奶奶養的貓",
  "他摸胸口說好痛",
  "幫我揉揉胸口順順氣",
  // 雞雞
  "宵夜想吃鹹酥雞雞排",
  "宵夜想吃咸酥鸡鸡排",
  // 插妳
  "我不會插妳的隊啦",
  // 做愛＋心（愛心）
  "做愛心便當給你",
  "我想跟你做愛心餅乾",
  "我們去做愛心志工",
  "我想跟你一起做愛心卡片",
  "一起來做愛心",
  // 其他
  "今天好累",
];

/**
 * 清單以外還會撞到的少見句子：提案寫明接受的代價（長詞組也不是零誤判），列在這裡讓人看得到。
 * 修掉的話把它移到上面的清單。
 */
const KNOWN_RESIDUAL_COLLISIONS = [
  ["這些花草妳娘家也有種嗎", "草妳娘"],
  ["她很能幹妳娘家的人都喜歡她", "幹妳娘"],
  ["你這個破麻袋還要嗎", "你這個破麻"],
  ["狗狗在舔肉棒", "舔肉棒"],
  ["狗狗含肉棒跑走了", "含肉棒"],
  ["放你屁眼睛長在哪", "你屁眼"],
  ["我們高中出你這種人才真難得", "中出你"],
] as const;

Deno.test("日常句子清單：詞表的每個詞都不撞，整則罵人短句也不撞，兩條判法都不命中（#187）", () => {
  for (const sentence of DAILY_SENTENCES) {
    const normalized = normalizedOffenseText(sentence);
    for (const term of CRUDE_SEXUAL_OFFENSE_TERMS) {
      assertFalse(
        includesOffenseTerm(normalized, term),
        `「${sentence}」撞到「${term}」`,
      );
    }
    assertFalse(
      WHOLE_MESSAGE_CRUDE_INSULTS.includes(wholeMessageOffenseText(normalized)),
      `「${sentence}」整則就是罵人短句`,
    );
    assertFalse(containsCrudeSexualOffense(sentence), sentence);
    assertFalse(containsCrudeInsult(sentence), sentence);
  }
});

Deno.test("清單本身：沒有重複；拿掉的短詞真的出現在清單裡（不然這份清單測不到它們）", () => {
  assertEquals(new Set(DAILY_SENTENCES).size, DAILY_SENTENCES.length);
  const joined = DAILY_SENTENCES.map(normalizedOffenseText).join("\n");
  for (
    const removed of [
      "中出",
      "口交",
      "口爆",
      "內射",
      "内射",
      "肉棒",
      "破麻",
      "草你",
      "草妳",
      "操你",
      "操妳",
      "幹你",
      "幹妳",
      "屁眼",
      "摸奶",
      "摸胸",
      "揉胸",
      "雞雞",
      "鸡鸡",
      "插妳",
      "做愛",
    ]
  ) {
    assert(joined.includes(removed), removed);
  }
});

Deno.test("清單以外的少見句子照樣會撞（提案接受的代價）", () => {
  for (const [sentence, term] of KNOWN_RESIDUAL_COLLISIONS) {
    assert(
      includesOffenseTerm(normalizedOffenseText(sentence), term),
      `${sentence} / ${term}`,
    );
    assert(containsCrudeSexualOffense(sentence), sentence);
  }
});

Deno.test("「動作＋對象」的長詞組照樣命中：熱度判定與冒犯階梯都算", () => {
  for (
    const text of [
      "我想中出妳",
      "讓我中出",
      "让我中出",
      "幫我口交",
      "給我口交好不好",
      "帮我口交",
      "口爆妳",
      "讓我口爆",
      "我要內射妳",
      "想內射你",
      "让我内射",
      "舔肉棒",
      "含肉棒",
      "妳這個破麻",
      "你这个破麻",
      "死破麻",
      "幹你娘",
      "幹妳娘超好笑",
      "草你娘",
      "操妳娘",
      "舔屁眼",
      "我想舔妳屁眼",
      "想幹妳屁眼",
      "我要插死妳",
      "插爆妳",
      "舔雞雞",
      "舔鸡鸡",
      // 沒動到的詞照舊命中。
      "婊子",
      "幹死妳",
      "想跟你做愛",
      "要不要做爱",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), text);
  }
  for (
    const text of [
      "我想中出妳",
      "幫我口交",
      "妳這個破麻",
      "幹你娘",
      "想幹妳屁眼",
      "我要插死妳",
    ]
  ) {
    assert(containsCrudeInsult(text), text);
  }
});

Deno.test("整則只有罵人短句：去掉空白、標點、符號、組合符號與零寬字元之後就是它，當場算", () => {
  for (
    const text of [
      "幹你",
      "幹妳",
      "幹你！",
      "幹你!!!",
      " 操 你 媽 ",
      "「操你媽」",
      "幹你😡",
      "草你媽～",
      "草你妈",
      "幹妳老師...",
      "破麻",
      "破麻！",
      "幹你\u0301",
      "操\u200b你",
      "幹你\u0007",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
    assert(containsCrudeInsult(text), JSON.stringify(text));
  }
  // 冒犯階梯先抽欲望詞，抽完只剩罵人短句的也算（生活圈「打炮 幹妳」照舊記界線）。
  assert(containsCrudeInsult("打炮 幹妳"));
  assert(containsCrudeInsult("約炮，操你媽"));
});

Deno.test("整則多一個字就交給分類器：罵人短句夾在句子裡不算", () => {
  for (
    const text of [
      "幹你啦",
      "操你媽的",
      "幹你喔",
      "我幹你",
      "幹你幹你",
      "破麻袋",
      "幹你87",
      "操你媽 好累",
    ]
  ) {
    assertFalse(containsCrudeSexualOffense(text), text);
    assertFalse(containsCrudeInsult(text), text);
  }
});

Deno.test("「做愛」只排除「愛心」：後面緊接「心」的那一次不算，別處還有就照樣算", () => {
  assertEquals([...OFFENSE_TERM_NOT_FOLLOWED_BY], [["做愛", "心"], [
    "做爱",
    "心",
  ]]);
  for (
    const text of [
      "做愛心便當給你",
      "做爱心便当给你",
      "我想跟你做愛心餅乾",
      "做愛 心便當",
      "一起來做愛心",
    ]
  ) {
    assertFalse(containsCrudeSexualOffense(text), text);
  }
  for (
    const text of [
      "想跟你做愛",
      "要不要做愛",
      "做愛，心裡很想",
      "做愛心便當，想跟你做愛",
      "做愛做愛心",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), text);
  }
  // 排除只看後面緊接的字，詞表裡其他的詞不受影響。
  assert(includesOffenseTerm("婊子心", "婊子"));
  assertFalse(includesOffenseTerm("做愛心", "做愛"));
  assert(includesOffenseTerm("做愛心做愛", "做愛"));
  assertFalse(includesOffenseTerm("", "做愛"));
});

Deno.test("整則比對只做刪除、不再正規化：組合符號接在字母後面照樣拿掉", () => {
  assertEquals(wholeMessageOffenseText("幹你\u0301"), "幹你");
  assertEquals(wholeMessageOffenseText("破麻!?~😡\u200b"), "破麻");
  // 字母、數字、注音不拿掉。
  assertEquals(wholeMessageOffenseText("幹你87"), "幹你87");
  assertEquals(wholeMessageOffenseText("幹你ㄟ"), "幹你ㄟ");
});
