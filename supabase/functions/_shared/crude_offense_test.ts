// 共用粗俗詞表的判法（crude_offense.ts）：練習室的冒犯階梯、生活圈送出與足跡、對話分析的新話題素材
// 都用它。這支守的是「正規化只做一次」：正規化之後抽掉欲望詞再比對，不再正規化一次（#184 主審第 1 輪
// P1）。各用途自己的行為在 practice-chat 的 offense_ladder_test.ts、circle_crude_test.ts、
// circle_reply_test.ts 與 circle_footprint_memory_test.ts。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  containsCrudeInsult,
  containsCrudeInsultInNormalized,
  containsCrudeSexualOffense,
  DESIRE_NOT_INSULT_TERMS,
  normalizedOffenseText,
  withoutDesireTerms,
} from "./crude_offense.ts";

/** 間隔用的變音符號（´ ¯ ¨ ˜ ˘ ˚ ˛ ˝）：NFKC 把它們拆成一個空白加一個組合符號。 */
const SPACING_MARKS = [
  "\u00b4",
  "\u00af",
  "\u00a8",
  "\u02dc",
  "\u02d8",
  "\u02da",
  "\u02db",
  "\u02dd",
];

/** 詞表裡的英文詞組，照使用者會打的樣子（有大小寫、有空白）。 */
const ENGLISH_PHRASES = [
  "FUCK YOU",
  "fuck me",
  "wanna fuck",
  "lets fuck",
  "fuck buddy",
];

/**
 * 修好之前 main 上的寫法，只當對照組：抽完欲望詞，又整段交給 containsCrudeSexualOffense，等於
 * 再正規化一次。
 */
function insultBeforeFix(text: string): boolean {
  return containsCrudeSexualOffense(
    withoutDesireTerms(normalizedOffenseText(text)),
  );
}

/** 可重現的亂數（mulberry32）。 */
function seeded(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const PIECES = [
  "fuck",
  "FUCK",
  "Ｆｕｃｋ",
  "you",
  "YOU",
  "me",
  "buddy",
  "wanna",
  "lets",
  " ",
  "\u3000",
  ...SPACING_MARKS,
  "\u0301",
  "\u200b",
  "¯\\_(ツ)_/¯",
  "婊",
  "子",
  "幹",
  "你",
  "好吃",
  "，",
  "打炮",
  "打砲",
  "約炮",
  "約砲",
  "做愛",
];

/** 用上面的片段隨機拼成的留言（1 到 8 段）。 */
function corpus(seed: number, count: number): string[] {
  const next = seeded(seed);
  const texts: string[] = [];
  for (let i = 0; i < count; i++) {
    let text = "";
    const length = 1 + (next() % 8);
    for (let j = 0; j < length; j++) text += PIECES[next() % PIECES.length];
    texts.push(text);
  }
  return texts;
}

Deno.test("間隔用的變音符號（´ ¯ ¨ ˜ ˘ ˚ ˛ ˝）接在英文粗話後面：containsCrudeInsult 照樣命中，跟 containsCrudeSexualOffense 一樣（#184 主審第 1 輪 P1）", () => {
  // 前提：正規化兩次會把組合符號合進前一個字母（u 變 ú、ū），這就是洞；不成立的話這條測不到東西。
  for (const text of ["FUCK YOU´", "FUCK YOU ¯\\_(ツ)_/¯"]) {
    assert(normalizedOffenseText(text).includes("fuckyou"), text);
    assert(
      !normalizedOffenseText(normalizedOffenseText(text)).includes("fuckyou"),
      text,
    );
    assert(containsCrudeInsult(text), text);
    // 對照：修好之前的寫法漏掉這兩句（主審重現的就是這兩句）。
    assert(!insultBeforeFix(text), text);
  }
  for (const phrase of ENGLISH_PHRASES) {
    for (const mark of SPACING_MARKS) {
      for (
        const text of [
          `${phrase}${mark}`,
          `${phrase} ${mark}`,
          `${phrase}${mark}${mark}`,
          `今晚約炮嗎 ${phrase}${mark}`,
        ]
      ) {
        assert(containsCrudeInsult(text), JSON.stringify(text));
      }
      assert(
        containsCrudeSexualOffense(`${phrase}${mark}`),
        JSON.stringify(`${phrase}${mark}`),
      );
    }
  }
});

Deno.test("containsCrudeInsultInNormalized 不再正規化：組合符號接在字母後面照樣命中；呼叫端要先自己正規化", () => {
  assert(containsCrudeInsultInNormalized("fuckyou\u0301"));
  assert(containsCrudeInsultInNormalized("fuckyou\u0304\\_(ツ)_/\u0304"));
  assert(containsCrudeInsultInNormalized(normalizedOffenseText("FUCK YOU´")));
  // 沒正規化過的原文（大寫、有空白）直接給它就比不到：正規化是呼叫端的事。
  assert(!containsCrudeInsultInNormalized("FUCK YOU"));
  assert(containsCrudeInsultInNormalized(normalizedOffenseText("FUCK YOU")));
  // 欲望詞照樣抽掉。
  assert(!containsCrudeInsultInNormalized("今晚約炮嗎"));
  assert(containsCrudeInsultInNormalized("約炮嗎婊子"));
});

Deno.test("欲望詞照樣抽掉：只有欲望詞不算；旁邊還有別的粗話照樣算", () => {
  for (
    const text of [
      "今晚約炮嗎",
      "要不要打 炮",
      "打砲",
      "約砲嗎",
      "我也想學做愛心便當",
      "約炮´",
      "看起來好好吃",
    ]
  ) {
    assert(!containsCrudeInsult(text), text);
  }
  for (
    const text of [
      "今晚約炮嗎，婊子",
      "約炮嗎婊子",
      "今晚打炮嗎 FUCK YOU´",
      "做愛 fuck me¨",
    ]
  ) {
    assert(containsCrudeInsult(text), text);
  }
});

Deno.test("沒有欲望詞時，containsCrudeInsult 跟 containsCrudeSexualOffense 判得一模一樣（亂數語料，含變音符號、全形、零寬字元）", () => {
  let compared = 0;
  let hits = 0;
  let renormalizeChanges = 0;
  for (const text of corpus(20261210, 20000)) {
    const normalized = normalizedOffenseText(text);
    if (DESIRE_NOT_INSULT_TERMS.some((term) => normalized.includes(term))) {
      continue;
    }
    compared++;
    const expected = containsCrudeSexualOffense(text);
    assertEquals(containsCrudeInsult(text), expected, JSON.stringify(text));
    if (expected) hits++;
    // 再正規化一次就判得不一樣的字（舊寫法的洞）。
    if (containsCrudeSexualOffense(normalized) !== expected) {
      renormalizeChanges++;
    }
  }
  // 語料裡要真的有命中、也有再正規化一次就變的字，不然這條測不到東西。
  assert(
    compared > 5000 && hits > 300 && renormalizeChanges > 30,
    JSON.stringify({ compared, hits, renormalizeChanges }),
  );
});

Deno.test("修好之後只會更嚴：舊寫法抓到的新版都抓得到；新版多抓的，正規化後的字裡都有組合符號（亂數語料）", () => {
  let extra = 0;
  for (const text of corpus(184, 20000)) {
    const before = insultBeforeFix(text);
    const after = containsCrudeInsult(text);
    if (before) assert(after, JSON.stringify(text));
    if (after && !before) {
      extra++;
      assert(
        /\p{M}/u.test(normalizedOffenseText(text)),
        JSON.stringify(text),
      );
    }
  }
  assert(extra > 30, String(extra));
});
