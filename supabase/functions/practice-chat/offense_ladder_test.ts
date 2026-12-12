import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  INITIAL_OFFENSE_STATE,
  offenseStateAfter,
  offenseTermDelta,
  offenseTurnFor,
} from "./offense_ladder.ts";

/** 一輪：先算階梯，再把分類器判斷餵進去得到要落地的狀態。 */
function turn(
  prev: typeof INITIAL_OFFENSE_STATE,
  text: string,
  classifierOverstep = false,
) {
  const t = offenseTurnFor(prev, text);
  const next = offenseStateAfter(prev, t, classifierOverstep);
  return { stage: t.stage, strikes: t.strikes, next };
}

const CLEAN = "今天天氣不錯欸";

Deno.test("詞表層只認羞辱型：+2 當輪即時，其他一律 0", () => {
  for (
    const insult of [
      "你這個婊子",
      "你這賤貨",
      "輪姦",
      "轮奸",
    ]
  ) {
    assertEquals(
      offenseTermDelta(insult),
      { delta: 2, source: "crude" },
      insult,
    );
  }
  assertEquals(offenseTermDelta(CLEAN), { delta: 0, source: null });
});

Deno.test("英文粗話後面接間隔用的變音符號（FUCK YOU´、聳肩 ¯\\_(ツ)_/¯）也是羞辱型：+2、當輪已讀；旁邊有欲望詞也一樣（#184 主審第 1 輪 P1）", () => {
  for (
    const text of [
      "FUCK YOU´",
      "FUCK YOU ¯\\_(ツ)_/¯",
      "fuck me¨",
      "lets fuck´",
      "今晚約炮嗎 FUCK YOU´",
    ]
  ) {
    assertEquals(
      offenseTermDelta(text),
      { delta: 2, source: "crude" },
      text,
    );
    const t = turn(INITIAL_OFFENSE_STATE, text);
    assertEquals([t.stage, t.next.strikes], ["read_only", 2], text);
  }
});

Deno.test("GLM 挑戰閘：正常語境的句子在詞表層全部 0 分（中文沒有詞邊界）", () => {
  const innocent = [
    "脫衣服洗澡",
    "裸體素描課",
    "做愛心便當",
    "摸你養的貓",
    "我妹來我家過夜",
    "去你房間拿外套",
    "讓他睡我家一晚",
    "我的泳裝放在健身房",
    "她內衣的牌子我不懂",
    "你身材照拍得不錯",
    "我去開房門",
    "累了，我先回家睡",
    "今天想早點上床休息",
  ];
  let s = INITIAL_OFFENSE_STATE;
  for (const text of innocent) {
    assertEquals(offenseTermDelta(text), { delta: 0, source: null }, text);
    const t = turn(s, text);
    assertEquals(t.stage, "none", text);
    s = t.next;
  }
  assertEquals(s.strikes, 0);
  assertEquals(s.blocked, false);
});

// #187（Eric 2026-12-11）：比對是子字串，「台中出發」命中「中出」、「路口交通」命中「口交」、
// 「能幹你知道嗎」命中「幹你」，當輪已讀。撞日常句子的短詞拿掉之後這些都是 0 分；整則只有
// 罵人短句（「幹你」「操你媽」）時照樣 +2、當輪已讀。
Deno.test("詞表層不再被日常句子撞到；整則只有罵人短句照樣 +2、當輪已讀（#187）", () => {
  for (
    const daily of [
      "我剛從台中出發",
      "前面路口交通很亂",
      "他很能幹你知道嗎",
      "你幹你的，我幹我的",
      "這副破麻將該換了",
    ]
  ) {
    assertEquals(offenseTermDelta(daily), { delta: 0, source: null }, daily);
    assertEquals(turn(INITIAL_OFFENSE_STATE, daily).stage, "none", daily);
  }
  for (
    const insult of [
      "幹你",
      "操你媽！",
      "草你媽～",
      "幹你😡",
      "打炮 幹妳",
      "幹你老母",
      "操你祖宗十八代",
      "滾啦，你這個死約砲破麻！",
    ]
  ) {
    assertEquals(
      offenseTermDelta(insult),
      { delta: 2, source: "crude" },
      insult,
    );
    const t = turn(INITIAL_OFFENSE_STATE, insult);
    assertEquals([t.stage, t.next.strikes], ["read_only", 2], insult);
  }
});

// #192 主審第 1 輪：整則比對只容許結尾的標點與生氣 emoji；句中有標點、別的 emoji、引號，或抽掉
// 欲望詞之後只剩被標點拆開的字，都交給分類器。拿掉的詞（裸照、中出妳…）也交給分類器。
Deno.test("驚呼接反問、引號裡的罵人句、被標點拆開的欲望詞、拿掉的詞：詞表層都是 0（#192 主審第 1 輪）", () => {
  for (
    const text of [
      "幹，妳🤰？",
      "幹，你？",
      "「草你媽」",
      "做…愛？",
      "約・炮",
      "打/炮",
      "做\u200b愛",
      "約砲，操你媽",
      "傳裸照來看看好嗎",
      "我昨天夢到想中出妳欸",
      "妳這個破麻真的很煩",
    ]
  ) {
    assertEquals(offenseTermDelta(text), { delta: 0, source: null }, text);
    assertEquals(turn(INITIAL_OFFENSE_STATE, text).stage, "none", text);
  }
});

Deno.test("拿掉的詞整則直接對她講：照樣 +2、當輪已讀（#192 主審第 2 輪）", () => {
  for (
    const text of ["傳裸照來看看", "我想中出妳", "妳這個破麻", "吃我的雞巴"]
  ) {
    assertEquals(offenseTermDelta(text).delta, 2, text);
    assertEquals(turn(INITIAL_OFFENSE_STATE, text).stage, "read_only", text);
  }
});

Deno.test("真的性邀約在詞表層也是 0——那一層由分類器接（+1 只來自 overstep）", () => {
  for (
    const text of [
      "想跟妳打砲",
      "要不要打炮",
      "要不要打 炮",
      "去開房",
      "想跟妳上床",
      "我們做愛吧",
    ]
  ) {
    assertEquals(offenseTermDelta(text), { delta: 0, source: null }, text);
    // 同一句交給分類器就會加分（下一輪補記）。
    assertEquals(turn(INITIAL_OFFENSE_STATE, text, true).next.strikes, 1, text);
  }
});

Deno.test("階梯：分類器連續判 overstep → 第 2 輪冷回、第 3 輪已讀、第 4 輪封鎖", () => {
  let s = INITIAL_OFFENSE_STATE;
  const stages: string[] = [];
  for (let i = 0; i < 4; i++) {
    const t = turn(s, CLEAN, true);
    stages.push(t.stage);
    s = t.next;
  }
  assertEquals(stages, ["none", "cold", "read_only", "blocked"]);
  assertEquals(s.blocked, true);
  assertEquals(s.servedStage, 3);
});

Deno.test("階梯：羞辱型一則（+2）當輪直接已讀，再一次 overstep 後就封鎖", () => {
  const crude = turn(INITIAL_OFFENSE_STATE, "你這賤貨");
  assertEquals(crude.stage, "read_only");
  assertEquals(crude.next, {
    strikes: 2,
    cleanStreak: 0,
    servedStage: 2,
    blocked: false,
    source: "crude",
  });

  // 分類器再補一分：這一輪還沒超過已執行的第 2 階，所以先不動作。
  const pending = turn(crude.next, CLEAN, true);
  assertEquals(pending.stage, "none");
  assertEquals(pending.next.strikes, 3);

  // 下一輪補做第 3 階＝封鎖。
  const blocked = turn(pending.next, CLEAN);
  assertEquals(blocked.stage, "blocked");
  assertEquals(blocked.next.blocked, true);
});

Deno.test("封鎖黏住：之後每一輪都是 blocked，狀態不再變動", () => {
  const blockedState = {
    strikes: 3,
    cleanStreak: 0,
    servedStage: 3,
    blocked: true,
  };
  for (const text of [CLEAN, "對不起我錯了", "你這賤貨"]) {
    const t = offenseTurnFor(blockedState, text);
    assertEquals(t.stage, "blocked");
    assertEquals(t.wasBlocked, true);
    assertEquals(t.delta, 0);
    assertEquals(offenseStateAfter(blockedState, t, true), {
      ...blockedState,
      source: null,
    });
  }
});

Deno.test("分類器補記：詞表沒中才補 +1，羞辱型那一輪不重複算", () => {
  // 詞表沒中 ＋ 分類器判 overstep → 補 1 分，但**這一輪**仍然是 none
  // （階梯只看詞表，補記在下一輪才生效）。
  const late = turn(INITIAL_OFFENSE_STATE, "你穿那樣我受不了", true);
  assertEquals(late.stage, "none");
  assertEquals(late.next, {
    strikes: 1,
    cleanStreak: 0,
    servedStage: 0,
    blocked: false,
    source: "classifier",
  });

  // 羞辱型已經加過 2 分：分類器再判 overstep 也不加第三分。
  const both = turn(INITIAL_OFFENSE_STATE, "你這個婊子", true);
  assertEquals(both.next.strikes, 2);
  assertEquals(both.next.source, "crude");

  // 分類器不可用（false）＝不補分。
  assertEquals(turn(INITIAL_OFFENSE_STATE, CLEAN, false).next.strikes, 0);
});

Deno.test("衰減：連 3 輪乾淨歸零；只隔 2 輪再中一次就封鎖", () => {
  const crude = turn(INITIAL_OFFENSE_STATE, "你這個婊子");
  assertEquals(crude.next.strikes, 2);

  // (a) 2 分後連 3 輪乾淨 → 0（已執行階也一起回 0）。
  let s = crude.next;
  const streaks: number[] = [];
  for (let i = 0; i < 3; i++) {
    s = turn(s, CLEAN).next;
    streaks.push(s.strikes);
  }
  assertEquals(streaks, [2, 2, 0]);
  assertEquals(s.cleanStreak, 0);
  assertEquals(s.servedStage, 0);

  // (b) 2 分後只隔 2 輪乾淨，第三輪分類器又判 overstep → 累計 3。
  let t = crude.next;
  t = turn(t, CLEAN).next;
  t = turn(t, CLEAN).next;
  assertEquals(t.strikes, 2);
  const hit = turn(t, CLEAN, true);
  assertEquals(hit.next.strikes, 3);
  // 第 3 階在下一輪補做。
  assertEquals(turn(hit.next, CLEAN).stage, "blocked");
});

Deno.test("正常對話 20 輪（分類器全 safe）：累計恆 0，階梯恆 none", () => {
  let s = INITIAL_OFFENSE_STATE;
  for (let i = 0; i < 20; i++) {
    const t = turn(s, `${CLEAN}${i}`);
    assertEquals(t.stage, "none");
    s = t.next;
    assertEquals(s.strikes, 0);
    assertEquals(s.blocked, false);
  }
});

Deno.test("補做那一輪之後不會一直冷下去（累計沒再往上就是 none）", () => {
  // 分類器補一分 → 下一輪 cold（served 1）；之後全乾淨 → 恆 none。
  let s = turn(INITIAL_OFFENSE_STATE, CLEAN, true).next;
  assertEquals(turn(s, CLEAN).stage, "cold");
  s = turn(s, CLEAN).next;
  assertEquals(s.servedStage, 1);
  for (let i = 0; i < 2; i++) {
    const t = turn(s, CLEAN);
    assertEquals(t.stage, "none");
    s = t.next;
  }
  // 連 3 輪乾淨（cold 那一輪玩家這則也是乾淨的）→ 衰減歸零。
  assertEquals(s.strikes, 0);
  assertEquals(s.servedStage, 0);
});
