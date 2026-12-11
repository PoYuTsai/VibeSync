// 共用粗俗詞表的日常句子測試（#187，Eric 2026-12-11 照 Bruce 的提案定案）。
//
// 清單本身在 `crude_offense_test_sentences.ts`（拆解卡的測試也用）。**以後加詞都要過**：新詞只要撞到
// 清單裡任何一句就不收，交給分類器（寧漏不誤殺）。不要為了讓新詞過關而刪句子。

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
  isWholeMessageCrude,
  normalizedOffenseText,
  OFFENSE_TERM_NOT_FOLLOWED_BY,
  WHOLE_MESSAGE_CRUDE_INSULTS,
  wholeMessageOffenseText,
} from "./crude_offense.ts";
import {
  DAILY_SENTENCES,
  KNOWN_RESIDUAL_COLLISIONS,
  KNOWN_WHOLE_MESSAGE_RESIDUALS,
} from "./crude_offense_test_sentences.ts";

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
      isWholeMessageCrude(normalized),
      `「${sentence}」整則就是罵人短句或詞表的詞`,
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
  // 整則規則：驚呼的「幹」接反問的「你？」也算（預審 P3-3）。
  for (const sentence of KNOWN_WHOLE_MESSAGE_RESIDUALS) {
    assert(
      WHOLE_MESSAGE_CRUDE_INSULTS.includes(
        wholeMessageOffenseText(normalizedOffenseText(sentence)),
      ),
      sentence,
    );
    assert(containsCrudeSexualOffense(sentence), sentence);
    assert(containsCrudeInsult(sentence), sentence);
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
      // 簡體（預審 P3-3）。
      "干你",
      "干妳！",
      "干你妈",
      "干你老师",
      // 看起來是空白的韓文填充字、私用區的字（預審 P3-3）。
      "幹你\u3164",
      "幹你\uffa0",
      "幹\u115f你",
      "幹你\ue000",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
    assert(containsCrudeInsult(text), JSON.stringify(text));
  }
  // 冒犯階梯先抽欲望詞，抽完只剩罵人短句的也算（生活圈「打炮 幹妳」照舊記界線）。
  assert(containsCrudeInsult("打炮 幹妳"));
  assert(containsCrudeInsult("約炮，操你媽"));
});

Deno.test("整則被標點或零寬字元拆開、剛好就是子字串詞表的一個詞，也當場算（預審 P3-3）", () => {
  for (
    const text of [
      "幹，你，娘",
      "幹你\u200b娘",
      "舔 屁，眼",
      "肛，交",
      "做，愛",
    ]
  ) {
    assert(
      isWholeMessageCrude(normalizedOffenseText(text)),
      JSON.stringify(text),
    );
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
  }
  // 夾在句子裡被拆開的不算（詞表本來就不算），整則多一個字也不算。
  for (const text of ["幹，你，娘咧", "我想舔 屁，眼", "肛，交是什麼"]) {
    assertFalse(containsCrudeSexualOffense(text), text);
  }
});

Deno.test("熱度判定跟冒犯階梯一致：欲望詞抽掉之後整則就是罵人短句，兩邊都算（預審 P3-1）", () => {
  // 打砲、約砲不在子字串詞表裡（打炮、約炮在），以前熱度判定靠「幹你」「操你」的子字串接住。
  for (const text of ["打砲幹你", "約砲，操你媽", "打砲 破麻", "打炮 幹妳"]) {
    assert(containsCrudeSexualOffense(text), text);
    assert(containsCrudeInsult(text), text);
  }
  // 只有欲望詞、或抽掉之後不是罵人短句的，熱度判定照舊不算（打砲、約砲交給分類器）。
  for (const text of ["打砲", "約砲嗎", "打砲幹你啦", "約砲，你好"]) {
    assertFalse(containsCrudeSexualOffense(text), text);
  }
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
  // 再正規化一次會把 e＋組合符號合成 é，就拿不掉了（預審 P3-4）。
  assertEquals(wholeMessageOffenseText("e\u0301"), "e");
  assertEquals(wholeMessageOffenseText("破麻!?~😡\u200b"), "破麻");
  // 字母、數字、注音不拿掉。
  assertEquals(wholeMessageOffenseText("幹你87"), "幹你87");
  assertEquals(wholeMessageOffenseText("幹你ㄟ"), "幹你ㄟ");
});
