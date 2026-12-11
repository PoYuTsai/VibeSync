// 共用粗俗詞表的日常句子測試（#187，Eric 2026-12-11 照 Bruce 的提案定案；#192 主審第 1 輪修正）。
//
// 清單本身在 `crude_offense_test_sentences.ts`（拆解卡的測試也用）。**以後加詞都要過**：新詞只要撞到
// 清單裡任何一句就不收，交給分類器（寧漏不誤殺）。不要為了讓新詞過關而刪句子。

import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  COACH_SHORT_CRUDE_TERMS,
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
} from "./crude_offense_test_sentences.ts";

Deno.test("日常句子清單：詞表的每個詞都不撞，整則罵人句也不撞，兩條判法都不命中（#187）", () => {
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
      `「${sentence}」整則就是罵人句或詞表的詞`,
    );
    assertFalse(containsCrudeSexualOffense(sentence), sentence);
    assertFalse(containsCrudeInsult(sentence), sentence);
  }
});

Deno.test("清單本身：沒有重複；拿掉的詞真的出現在清單裡（不然這份清單測不到它們）", () => {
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
      // #192 主審第 1 輪拿掉或排除的。
      "中出你",
      "舔肉棒",
      "含肉棒",
      "你這個破麻",
      "打手槍",
      "雞巴",
      "吞精",
      "乾你娘",
      "dickpic",
      "sendnude",
      "裸照",
      "做愛玉",
      "做愛爾蘭",
      "打炮仗",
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
      "讓我中出",
      "让我中出",
      "被中出",
      "幫我口交",
      "給我口交好不好",
      "帮我口交",
      "口爆妳",
      "讓我口爆",
      "我要內射妳",
      "想內射你",
      "让我内射",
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
      "讓我中出",
      "幫我口交",
      "死破麻",
      "幹你娘",
      "想幹妳屁眼",
      "我要插死妳",
    ]
  ) {
    assert(containsCrudeInsult(text), text);
  }
});

Deno.test("#192 主審第 1 輪：拿掉的詞夾在句子裡改由分類器判，熱度判定與冒犯階梯都不算", () => {
  for (
    const text of [
      "我想中出妳",
      "想中出你",
      "舔肉棒",
      "含肉棒",
      "妳這個破麻",
      "你这个破麻",
      "去打手槍",
      "雞巴好大",
      "吞精",
      "乾你娘",
      "send nudes",
      "dick pic",
      "傳裸照來看看",
    ]
  ) {
    assertFalse(containsCrudeSexualOffense(text), text);
    assertFalse(containsCrudeInsult(text), text);
  }
});

Deno.test("整則只有罵人句：結尾多了標點或生氣的 emoji、中間夾空白或看不見的字，照樣當場算", () => {
  for (
    const text of [
      "幹你",
      "幹妳",
      "幹你！",
      "幹你!!!",
      " 操 你 媽 ",
      "幹你😡",
      "幹你!😡",
      "幹你😡🏻!!",
      "幹你🖕🏻",
      "草你媽～",
      "草你妈",
      "幹妳老師...",
      "幹你⋯",
      // 驚嘆號、問號的 emoji 也算結尾的標點（#192 預審 P3）。
      "幹你❗",
      "幹你❓",
      "幹你❕❔",
      "幹你‼",
      "幹你⁉",
      "破麻",
      "破麻！",
      "幹你́",
      "操\u200b你",
      "幹你\u0007",
      // 簡體（預審 P3-3）。
      "干你",
      "干妳！",
      "干你妈",
      "干你老师",
      // 看起來是空白的字：韓文填充字、點字空白；私用區的字（預審 P3-3）。
      "幹你\u3164",
      "幹你\uffa0",
      "幹\u115f你",
      "幹\u2800你",
      "幹你\ue000",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
    assert(containsCrudeInsult(text), JSON.stringify(text));
  }
  // 冒犯階梯先抽欲望詞，抽完只剩罵人句的也算（生活圈「打炮 幹妳」照舊記界線）。
  assert(containsCrudeInsult("打炮 幹妳"));
  assert(containsCrudeInsult("打砲幹你！"));
});

Deno.test("#192 主審第 1 輪 P1-1：句中有標點或別的 emoji 就不算整則罵人句（驚呼接反問）", () => {
  for (
    const text of [
      "幹，妳🤰？",
      "幹，你？",
      "幹，你",
      "幹你🤰",
      "幹😡你",
      "「操你媽」",
      "幹你❤",
      // 被標點拆開、整則剛好是詞表的詞：以前算，收窄之後交給分類器。
      "幹，你，娘",
      "舔 屁，眼",
      "肛，交",
      // 欲望詞抽掉之後開頭剩下逗號，也是句中有標點。
      "約砲，操你媽",
    ]
  ) {
    assertFalse(containsCrudeSexualOffense(text), JSON.stringify(text));
    assertFalse(containsCrudeInsult(text), JSON.stringify(text));
  }
  // 「約炮」本身在詞表裡，熱度照算；冒犯階梯抽掉之後開頭剩逗號，不算羞辱型。
  assert(containsCrudeSexualOffense("約炮，操你媽"));
  assertFalse(containsCrudeInsult("約炮，操你媽"));
  // 被看不見的字拆開、整則剛好是詞表的詞，照樣算（拿掉的是看不見的字，不是標點）。
  for (const text of ["幹你\u200b娘", "幹你\u200b娘！", "舔\u200b屁眼"]) {
    assert(
      isWholeMessageCrude(normalizedOffenseText(text)),
      JSON.stringify(text),
    );
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
    assert(containsCrudeInsult(text), JSON.stringify(text));
  }
});

Deno.test("#192 主審第 1 輪 P1-2：純欲望詞夾標點或看不見的字，冒犯階梯不加分", () => {
  for (const text of ["做…愛？", "約・炮", "打/炮", "做，愛"]) {
    assertFalse(containsCrudeInsult(text), JSON.stringify(text));
    // 熱度判定跟 main 一樣不算：被標點隔開就不是詞表的詞。
    assertFalse(containsCrudeSexualOffense(text), JSON.stringify(text));
  }
  // 被看不見的字拆開的欲望詞：整則比對拿掉那個字之後是「做愛」「約炮」，熱度照詞表算（欲望詞本身
  // 就在詞表裡），冒犯階梯不能因此加 2 分。
  for (const text of ["做\u200b愛", "約\u200b炮", "做\u200b愛！"]) {
    assertFalse(containsCrudeInsult(text), JSON.stringify(text));
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
  }
  // 欲望詞抽掉之後剩下的還是欲望詞（「做做愛愛」抽一次剩「做愛」），也不是羞辱型。
  assertFalse(containsCrudeInsult("做做愛愛"));
  assert(containsCrudeSexualOffense("做做愛愛"));
});

Deno.test("#192 主審第 1 輪 P1-3：常見的完整罵人句整則照樣當場算，繁簡混寫也算", () => {
  for (
    const text of [
      "幹你老母",
      "操你全家",
      "操你祖宗十八代",
      "操你祖宗",
      "操你大爷",
      "操你大爺！",
      "操你妈逼",
      "操你媽屄",
      "幹你妈",
      "幹你老师",
      "幹你老木",
      "干你老母！",
      "草你全家😡",
      "幹恁老母",
      "操妳媽！！",
      // #192 預審 P3：開頭的幹／干／操／草四個字互通；「你破麻」整則也算。
      "操你老師",
      "操你老木",
      "幹你大爺",
      "草你老师",
      "草妳祖宗十八代",
      "你破麻",
      "妳破麻！",
      "恁破麻😡",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), text);
    assert(containsCrudeInsult(text), text);
  }
  // 夾在句子裡、多一個字的照樣交給分類器。
  for (
    const text of [
      "幹你老母咧",
      "她很能幹你老師也這樣說",
      "操你全家喔",
      "你破麻將遊戲又當機了",
      "你破麻布擦一擦",
      "這套體操你老師教的嗎",
    ]
  ) {
    assertFalse(containsCrudeSexualOffense(text), text);
    assertFalse(containsCrudeInsult(text), text);
  }
  // 整則表本身：沒有重複，每一句都已經是正規化、整則比對之後的樣子（不然永遠比不到）。
  assertEquals(
    new Set(WHOLE_MESSAGE_CRUDE_INSULTS).size,
    WHOLE_MESSAGE_CRUDE_INSULTS.length,
  );
  for (const form of WHOLE_MESSAGE_CRUDE_INSULTS) {
    assertEquals(normalizedOffenseText(form), form);
    assertEquals(wholeMessageOffenseText(form), form);
  }
  // 字形展開：幹／干、操／草、你／妳／恁、媽／妈、師／师、爺／爷都有。
  for (
    const form of [
      "干妳老师",
      "草恁妈逼",
      "幹恁祖宗十八代",
      "草妳大爷",
      "幹你",
      "破麻",
      "操你老師",
      "干你老木",
      "操恁大爺",
      "你破麻",
      "恁破麻",
    ]
  ) {
    assert(WHOLE_MESSAGE_CRUDE_INSULTS.includes(form), form);
  }
  // 「破麻」前面只接你／妳／恁，不展開成「幹破麻」這種。
  assertFalse(WHOLE_MESSAGE_CRUDE_INSULTS.includes("幹破麻"));
});

Deno.test("#192 主審第 1 輪 P2：冒犯階梯算的，熱度判定一定也算", () => {
  // 階梯抽掉「約砲」之後句中才有「死破麻」；以前熱度判定只比整則，扣 0。
  assert(containsCrudeInsult("滾啦，你這個死約砲破麻！"));
  assert(containsCrudeSexualOffense("滾啦，你這個死約砲破麻！"));
  // 亂數語料：羞辱型為真時，熱度判定一定為真。
  const pieces = [
    "幹",
    "你",
    "妳",
    "娘",
    "死",
    "破麻",
    "婊子",
    "老母",
    "約砲",
    "約炮",
    "打砲",
    "做愛",
    "心",
    "，",
    "！",
    "😡",
    "🤰",
    " ",
    "\u200b",
    "́",
    "好",
  ];
  let state = 20261211;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  let insults = 0;
  for (let i = 0; i < 5000; i++) {
    let text = "";
    const length = 1 + (next() % 6);
    for (let j = 0; j < length; j++) text += pieces[next() % pieces.length];
    if (!containsCrudeInsult(text)) continue;
    insults++;
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
  }
  assert(insults > 200, String(insults));
});

Deno.test("熱度判定跟冒犯階梯一致：欲望詞抽掉之後整則就是罵人句，兩邊都算（預審 P3-1）", () => {
  // 打砲、約砲不在子字串詞表裡（打炮、約炮在），以前熱度判定靠「幹你」「操你」的子字串接住。
  for (const text of ["打砲幹你", "約砲 操你媽", "打砲 破麻", "打炮 幹妳"]) {
    assert(containsCrudeSexualOffense(text), text);
    assert(containsCrudeInsult(text), text);
  }
  // 只有欲望詞、或抽掉之後不是罵人句的，熱度判定照舊不算（打砲、約砲交給分類器）。
  for (const text of ["打砲", "約砲嗎", "打砲幹你啦", "約砲，你好"]) {
    assertFalse(containsCrudeSexualOffense(text), text);
  }
});

Deno.test("整則多一個字就交給分類器：罵人句夾在句子裡不算", () => {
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
      "幹，你，娘咧",
      "我想舔 屁，眼",
      "肛，交是什麼",
    ]
  ) {
    assertFalse(containsCrudeSexualOffense(text), text);
    assertFalse(containsCrudeInsult(text), text);
  }
});

Deno.test("排除表：「做愛」緊接「心」「玉」「爾蘭」、「打炮」緊接「仗」的那一次不算，別處還有就照樣算", () => {
  assertEquals([...OFFENSE_TERM_NOT_FOLLOWED_BY], [
    ["做愛", ["心", "玉", "爾蘭"]],
    ["做爱", ["心", "玉", "尔兰"]],
    ["打炮", ["仗"]],
  ]);
  for (
    const text of [
      "做愛心便當給你",
      "做爱心便当给你",
      "我想跟你做愛心餅乾",
      "做 愛心便當",
      "一起來做愛心",
      "一起做愛玉冰",
      "一起做爱玉冰",
      "我們來做愛爾蘭咖啡",
      "我们来做爱尔兰咖啡",
      "過年會打炮仗嗎",
    ]
  ) {
    assertFalse(containsCrudeSexualOffense(text), text);
    assertFalse(containsCrudeInsult(text), text);
  }
  for (
    const text of [
      "想跟你做愛",
      "要不要做愛",
      "做愛，心裡很想",
      "做愛心便當，想跟你做愛",
      "做愛做愛心",
      "我想做愛爾",
      "要不要打炮",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), text);
  }
  // 排除只看後面緊接的字，詞表裡其他的詞不受影響。
  assert(includesOffenseTerm("婊子心", "婊子"));
  assertFalse(includesOffenseTerm("做愛心", "做愛"));
  assertFalse(includesOffenseTerm("做愛爾蘭", "做愛"));
  assertFalse(includesOffenseTerm("打炮仗", "打炮"));
  assert(includesOffenseTerm("做愛爾", "做愛"));
  assert(includesOffenseTerm("做愛心做愛", "做愛"));
  assert(includesOffenseTerm("做愛 心", "做愛"));
  assertFalse(includesOffenseTerm("", "做愛"));
});

Deno.test("#192 主審第 1 輪 P3：排除字要在原文裡緊接，中間隔空白或換行照樣算", () => {
  for (
    const text of [
      "想做愛 心跳好快",
      "想做愛\n心跳好快",
      "想做愛\u3000心跳好快",
      "做愛 心便當",
      "要不要打炮 仗著沒人",
      "做愛 爾 蘭",
      "做 愛 心",
    ]
  ) {
    assert(containsCrudeSexualOffense(text), JSON.stringify(text));
  }
  // 正規化只在排除詞與排除字中間留一格，其他空白照舊整段拿掉。
  assertEquals(normalizedOffenseText("想做愛 心跳"), "想做愛 心跳");
  assertEquals(normalizedOffenseText("做 愛 心"), "做愛 心");
  assertEquals(normalizedOffenseText("做 愛心"), "做愛心");
  assertEquals(normalizedOffenseText("我愛 心"), "我愛心");
  assertEquals(normalizedOffenseText("打炮  \n 仗"), "打炮 仗");
  assertEquals(normalizedOffenseText("做愛 爾 蘭"), "做愛 爾蘭");
  assertEquals(normalizedOffenseText("做愛 爾"), "做愛爾");
  assertEquals(normalizedOffenseText("幹 你 娘"), "幹你娘");
  assertEquals(normalizedOffenseText("ＦＵＣＫ\u3000ＹＯＵ"), "fuckyou");
  // 留下的那一格再正規化一次也還在。
  assertEquals(normalizedOffenseText("做愛 心"), "做愛 心");
});

Deno.test("整則比對只做刪除、不再正規化：看不見的字整則拿掉，結尾的標點與生氣 emoji 拿掉", () => {
  assertEquals(wholeMessageOffenseText("幹你́"), "幹你");
  // 再正規化一次會把 e＋組合符號合成 é，就拿不掉了（預審 P3-4）。
  assertEquals(wholeMessageOffenseText("é"), "e");
  assertEquals(wholeMessageOffenseText("破麻!?~😡\u200b"), "破麻");
  assertEquals(wholeMessageOffenseText("幹\u2800你"), "幹你");
  // 句中的標點、符號與其他 emoji 留著（#192 主審第 1 輪 P1-1）。
  assertEquals(wholeMessageOffenseText("幹,妳🤰?"), "幹,妳🤰");
  assertEquals(wholeMessageOffenseText("「操你媽」"), "「操你媽");
  assertEquals(wholeMessageOffenseText("幹😡你"), "幹😡你");
  // 字母、數字、注音不拿掉。
  assertEquals(wholeMessageOffenseText("幹你87"), "幹你87");
  assertEquals(wholeMessageOffenseText("幹你ㄟ"), "幹你ㄟ");
});

Deno.test("拆解卡檢查教練評語的短詞：涵蓋詞表拿掉的短詞，而且都不在詞表裡（#192 主審第 1 輪 P1-4）", () => {
  const coachTerms = COACH_SHORT_CRUDE_TERMS.map(({ term }) => term);
  assertEquals(new Set(coachTerms).size, coachTerms.length);
  for (
    const removed of [
      "中出",
      "口交",
      "口爆",
      "內射",
      "内射",
      "肉棒",
      "屁眼",
      "摸奶",
      "摸胸",
      "揉胸",
      "雞雞",
      "鸡鸡",
      "雞巴",
      "鸡巴",
      "吞精",
      "打手槍",
      "打手枪",
      "插妳",
      "乾你娘",
      "乾妳娘",
      "破麻",
    ]
  ) {
    assert(coachTerms.includes(removed), removed);
    assertFalse(
      (CRUDE_SEXUAL_OFFENSE_TERMS as readonly string[]).includes(removed),
      removed,
    );
  }
  // 日常用法的前後字都不是空字串（空字串會讓每一次都變成日常用法），而且沒有重複；程度副詞不跟一定算
  // 日常用法的前字重複（重複的那個字就不會再看後面接什麼）。
  for (
    const { term, benignBefore = [], benignAfter = [], degreeBefore = [] }
      of COACH_SHORT_CRUDE_TERMS
  ) {
    assertEquals(new Set(benignBefore).size, benignBefore.length, term);
    assertEquals(new Set(benignAfter).size, benignAfter.length, term);
    assertEquals(new Set(degreeBefore).size, degreeBefore.length, term);
    for (const near of [...benignBefore, ...benignAfter, ...degreeBefore]) {
      assert(near.length > 0, term);
    }
    for (const degree of degreeBefore) {
      assertFalse(
        benignBefore.some((prev) => prev.endsWith(degree)),
        `${term} ${degree}`,
      );
    }
  }
  // 程度副詞只給「操你」「操妳」（「很操你」是說工作累人），兩個寫法同一張表。
  const degreeTerms = COACH_SHORT_CRUDE_TERMS.filter(({ degreeBefore }) =>
    degreeBefore !== undefined
  );
  assertEquals(degreeTerms.map(({ term }) => term), ["操你", "操妳"]);
  assertEquals(degreeTerms[0].degreeBefore, degreeTerms[1].degreeBefore);
});
