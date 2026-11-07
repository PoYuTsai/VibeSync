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

const judgeText = (groups: number[][], stances = 0) =>
  JSON.stringify({ cards: [], groups, stances });

Deno.test("評審分組要剛好涵蓋每張卡一次", () => {
  assertEquals(parseJudge(judgeText([[1, 2], [3]]), 3)?.distinct, 2);
  assertEquals(parseJudge(judgeText([[1, 2]]), 3), null);
  assertEquals(parseJudge(judgeText([[1, 2], [2, 3]]), 3), null);
  assertEquals(parseJudge(judgeText([[1, 4], [2, 3]]), 3), null);
  assertEquals(parseJudge(judgeText([[1, 2, 3], []]), 3), null);
  assertEquals(parseJudge("不是 JSON", 3), null);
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
