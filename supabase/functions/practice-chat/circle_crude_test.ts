// 生活圈判「他寫的字」的詞表比對（circle_crude.ts）：送出時的決策閘（circle_reply.ts）與挑足跡
// （circle_footprint_memory.ts）共用同一個函式。守的是：正規化之後才拿掉格式字元與控制字元（零寬
// 字元拆開的粗話也算，被拿掉的字後面的組合符號也不會黏到前一個字母上）、欲望詞照樣先抽掉，以及
// 沒有格式與控制字元時跟私訊冒犯階梯的 containsCrudeInsult 判得一樣（#184 主審第 1 輪）。送出時
// 的 boundary 與足跡遮字各自的行為在 circle_reply_test.ts 與 circle_footprint_memory_test.ts。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  containsCrudeInsult,
  normalizedOffenseText,
} from "../_shared/crude_offense.ts";
import { circleCrudeInsult, circleOffenseText } from "./circle_crude.ts";

Deno.test("零寬字元、word joiner、ZWJ、軟連字號、控制字元拆開的粗話也算（送出時與足跡同一套，#184 主審第 1 輪 P2）", () => {
  for (
    const text of [
      "婊\u200b子",
      "婊\u2060子",
      "婊\u200d子",
      "婊\u00ad子",
      "婊\u0001子",
      "今晚約炮嗎，婊\u200b子",
      "幹\u200b你",
      "FUCK\u200b YOU",
    ]
  ) {
    assert(circleCrudeInsult(text), JSON.stringify(text));
  }
});

Deno.test("先正規化、再拿掉格式與控制字元：被拿掉的字後面的組合符號不會黏到前一個字母上（#184 主審第 1 輪 P1 同一類）", () => {
  for (
    const text of [
      "FUCK YOU\u200b\u0301",
      "FUCK YOU\u0001\u0301",
      "FUCK YOU\u2060\u0304",
      "FUCK YOU\u200b´",
      "FUCK YOU´",
      "FUCK YOU ¯\\_(ツ)_/¯",
    ]
  ) {
    assert(circleCrudeInsult(text), JSON.stringify(text));
  }
  assertEquals(circleOffenseText("FUCK YOU\u200b\u0301"), "fuckyou\u0301");
  // 前提：順序反過來（先拿掉零寬字元再正規化），組合符號會跟「U」合成「Ú」，就比不到 fuckyou。
  assert(!normalizedOffenseText("FUCK YOU\u0301").includes("fuckyou"));
});

Deno.test("欲望詞照樣先抽掉：只有欲望詞（含零寬字元拆開的）、歧視貶稱、正常留言都不算；旁邊還有別的粗話照樣算", () => {
  for (
    const text of [
      "今晚約炮嗎",
      "約\u200b炮",
      "打\u2060炮嗎",
      "做\u200d愛",
      "我也想學做愛心便當",
      "你這個智障",
      "看起來好好吃",
    ]
  ) {
    assert(!circleCrudeInsult(text), JSON.stringify(text));
  }
  for (
    const text of [
      "約炮嗎婊子",
      "約\u200b炮嗎，婊\u200b子",
      "今晚打炮嗎 FUCK YOU´",
    ]
  ) {
    assert(circleCrudeInsult(text), JSON.stringify(text));
  }
});

Deno.test("沒有格式字元與控制字元時，跟私訊冒犯階梯的 containsCrudeInsult 判得一模一樣（亂數語料）", () => {
  const pieces = [
    "fuck",
    "FUCK",
    "you",
    "me",
    " ",
    "´",
    "¯",
    "\u0301",
    "婊",
    "子",
    "幹",
    "你",
    "好吃",
    "約炮",
    "打砲",
    "做愛",
    "母豬",
    "，",
  ];
  let state = 20261210;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  let hits = 0;
  for (let i = 0; i < 5000; i++) {
    let text = "";
    const length = 1 + (next() % 6);
    for (let j = 0; j < length; j++) text += pieces[next() % pieces.length];
    assertEquals(
      circleOffenseText(text),
      normalizedOffenseText(text),
      JSON.stringify(text),
    );
    const expected = containsCrudeInsult(text);
    assertEquals(circleCrudeInsult(text), expected, JSON.stringify(text));
    if (expected) hits++;
  }
  assert(hits > 200, String(hits));
});
