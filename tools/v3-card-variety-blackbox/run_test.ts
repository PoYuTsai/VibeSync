import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  CALIBRATION,
  CORPUS_IDS,
  groupMetrics,
  judgeRequestBody,
  judgeUserPrompt,
  LIVE_ENV,
  loadCases,
  median,
  parseJudge,
  parseOptions,
  planRuns,
} from "./run.ts";
import { balancedFlips, BLIND_CASES, BLIND_SEED } from "./blind.ts";

const judged = (moves: string[], stances = 0, wouldSend = true) =>
  JSON.stringify({
    cards: moves.map((move, i) => ({
      card: i + 1,
      move,
      answer: "",
      onTarget: true,
      natural: true,
      wouldSend,
    })),
    stances,
  });

Deno.test("不同選擇由程式數：動作幾種，加上多出來的答案", () => {
  const same = ["約見面或敲定", "約見面或敲定", "開玩笑"];
  assertEquals(parseJudge(judged(same), 3)?.distinct, 2);
  assertEquals(
    parseJudge(judged(["回答或表態", "回答或表態", "回答或表態"], 2), 3)
      ?.distinct,
    2,
  );
  assertEquals(
    parseJudge(judged(["回答或表態", "開玩笑", "問她問題"], 9), 3)?.distinct,
    3,
  );
});

Deno.test("評審要剛好每張一筆，動作要在清單裡", () => {
  assertEquals(parseJudge(judged(["開玩笑", "開玩笑"]), 3), null);
  assertEquals(parseJudge(judged(["亂寫", "開玩笑", "開玩笑"]), 3), null);
  assertEquals(parseJudge("不是 JSON", 3), null);
});

Deno.test("品質護欄照張數算", () => {
  const r = parseJudge(judged(["開玩笑", "收尾"], 0, false), 2);
  assertEquals([r?.onTarget, r?.natural, r?.wouldSend], [2, 2, 0]);
});

Deno.test("評審看不到卡的任務，也不會被要求填任務", () => {
  const body = judgeRequestBody(
    [{ isFromMe: false, content: "你覺得呢" }],
    [["甲"], ["乙"]],
  );
  assertEquals(body.model, "claude-sonnet-5");
  assertEquals(body.thinking, { type: "disabled" });
  const prompt = judgeUserPrompt(
    [{ isFromMe: false, content: "你覺得呢" }],
    [["甲", "丙"], ["乙"]],
  );
  assertEquals(prompt.includes("1. 甲 ／ 丙"), true);
  assertEquals(prompt.includes("接住"), false);
});

Deno.test("卡片指標", () => {
  const m = groupMetrics([
    ["今天好累", "你呢？"],
    ["辛苦了"],
    ["先休息吧", "晚點再聊"],
  ]);
  assertEquals(
    [m.cards, m.oneMessage, m.twoMessages, m.endsWithQuestion],
    [3, 1, 2, 1],
  );
  assertEquals(m.sameOpening, 0);
  assertEquals(Number(m.lengthRange.toFixed(2)), 0.63);
});

Deno.test("問句結尾看最後一則，後面帶表情也算", () => {
  assertEquals(groupMetrics([["好啊", "你呢？😂"]]).endsWithQuestion, 1);
  assertEquals(groupMetrics([["你呢？", "好啊"]]).endsWithQuestion, 0);
});

Deno.test("中位數", () => {
  assertEquals(median([]), null);
  assertEquals(median([3, 1, 2]), 2);
  assertEquals(median([1, 2, 3, 4]), 2.5);
});

Deno.test("跑法：每案每臂每次一筆", () => {
  const cases = loadCases([{ id: "extra", messages: [] }]);
  assertEquals(cases.length, CORPUS_IDS.length + 1);
  assertEquals(planRuns(cases, ["baseline"], 2).length, cases.length * 2);
  assertThrows(() => loadCases([{ id: CORPUS_IDS[0], messages: [] }]));
});

Deno.test("真跑少一個旗標就拒絕", () => {
  assertThrows(() => parseOptions(["--tag=x", "--run"]));
  assertThrows(() => parseOptions(["--tag=x", "--run", "--confirm-paid"]));
  assertThrows(() => parseOptions(["--tag=x", "--arms=nope"]));
  assertEquals(parseOptions(["--tag=x", "--arms=routes"]).arms, ["routes"]);
  assertEquals(parseOptions(["--tag=x", "--rejudge=old"]).rejudge, "old");
  assertEquals(parseOptions(["--tag=x"]).run, false);
  assertEquals(
    parseOptions([
      "--tag=x",
      "--run",
      "--confirm-paid",
      "--max-calls=10",
      "--budget-usd=2",
    ]).run,
    true,
  );
});

Deno.test("線上設定：對象記憶關著以外都照線上", () => {
  assertEquals(LIVE_ENV.ANALYZE_GUIDE_V3_MEMORY, undefined);
  assertEquals(LIVE_ENV.ANALYZE_GUIDE_V3_TWO_STAGE, "on");
  assertEquals(LIVE_ENV.ANALYZE_STREAM_SONNET_55, "true");
});

Deno.test("校準組的人工判定都在", () => {
  assertEquals(CALIBRATION.map((c) => c.expected), [2, 1]);
  assertEquals(CALIBRATION.every((c) => c.cards.length === 5), true);
});

Deno.test("盲選甲乙剛好一半一半，沒有長串同一邊", () => {
  const flips = balancedFlips(BLIND_SEED, BLIND_CASES.length);
  assertEquals(flips.filter(Boolean).length, BLIND_CASES.length / 2);
  let longest = 0;
  let run = 0;
  flips.forEach((flip, i) => {
    run = i > 0 && flip === flips[i - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  assertEquals(longest <= 4, true);
});
