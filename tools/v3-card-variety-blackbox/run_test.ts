import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  CALIBRATION,
  combineJudges,
  CORPUS_IDS,
  dryRunSelection,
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
import {
  balancedFlips,
  BLIND_CASES,
  BLIND_SEED,
  BLIND_SEED_ROUND2,
  firstRun,
  parseSource,
} from "./blind.ts";

const pairJudge = (
  n: number,
  sameKeys: string[],
  flags: { onTarget?: boolean; invents?: number[] } = {},
) => {
  const pairs = [];
  for (let a = 1; a <= n; a++) {
    for (let b = a + 1; b <= n; b++) {
      pairs.push({ a, b, same: sameKeys.includes(`${a}-${b}`) });
    }
  }
  return JSON.stringify({
    pairs,
    cards: Array.from({ length: n }, (_, i) => ({
      card: i + 1,
      onTarget: flags.onTarget ?? true,
      inventsHim: (flags.invents ?? []).includes(i + 1),
      invitesOrPromises: false,
    })),
  });
};

Deno.test("不同回法數：判成一樣的卡連起來之後有幾群", () => {
  assertEquals(parseJudge(pairJudge(4, []), 4)?.distinct, 4);
  assertEquals(parseJudge(pairJudge(4, ["1-2", "2-3"]), 4)?.distinct, 2);
  assertEquals(
    parseJudge(pairJudge(5, ["1-2", "3-4", "4-5"]), 5)?.distinct,
    2,
  );
});

Deno.test("評審少一對、多一張或格式不對就不算", () => {
  const missing = JSON.parse(pairJudge(3, []));
  missing.pairs.pop();
  assertEquals(parseJudge(JSON.stringify(missing), 3), null);
  assertEquals(parseJudge(pairJudge(3, []), 4), null);
  assertEquals(parseJudge("不是 JSON", 3), null);
});

Deno.test("兩次評審：平均回法數、同意比例，護欄要兩次都判才算", () => {
  const a = parseJudge(pairJudge(3, ["1-2"], { invents: [1, 2] }), 3);
  const b = parseJudge(pairJudge(3, [], { invents: [2] }), 3);
  const combined = combineJudges([a, b]);
  assertEquals(combined?.distinct, 2.5);
  assertEquals(Number(combined?.agreement.toFixed(2)), 0.67);
  assertEquals(combined?.inventsHim, 1);
  assertEquals(combineJudges([a, null]), null);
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
  assertEquals(parseOptions(["--tag=x"]).repeat, 3);
  assertThrows(() => loadCases([{ id: CORPUS_IDS[0], messages: [] }]));
});

Deno.test("真跑少一個旗標就拒絕", () => {
  assertThrows(() => parseOptions(["--tag=x", "--run"]));
  assertThrows(() => parseOptions(["--tag=x", "--run", "--confirm-paid"]));
  assertThrows(() => parseOptions(["--tag=x", "--arms=nope"]));
  assertEquals(
    parseOptions(["--tag=x", "--arms=directions,directions_note"]).arms,
    ["directions", "directions_note"],
  );
  assertEquals(parseOptions(["--tag=x", "--rejudge=old"]).rejudge, "old");
  assertEquals(parseOptions(["--tag=x"]).run, false);
  const paid = [
    "--tag=x",
    "--run",
    "--confirm-paid",
    "--max-calls=10",
    "--budget-usd=2",
  ];
  assertEquals(
    parseOptions([...paid, "--arms=baseline", "--repeat=1"]).run,
    true,
  );
  // dir-r1 漏了 --arms 只跑到一臂：真跑分析要明寫臂與次數。
  assertThrows(() => parseOptions(paid));
  assertThrows(() => parseOptions([...paid, "--repeat=3"]));
  assertThrows(() => parseOptions([...paid, "--arms=baseline"]));
  assertEquals(parseOptions([...paid, "--rejudge=old"]).run, true);
});

Deno.test("乾跑印的真跑指令帶上臂、次數、案例或重評", () => {
  assertEquals(
    dryRunSelection(
      parseOptions(["--tag=x", "--arms=directions,directions_note"]),
    ),
    "--arms=directions,directions_note --repeat=3",
  );
  assertEquals(
    dryRunSelection(parseOptions(["--tag=x", "--repeat=1", "--only=a,b"])),
    "--arms=baseline --repeat=1 --only=a,b",
  );
  assertEquals(
    dryRunSelection(parseOptions(["--tag=x", "--rejudge=old"])),
    "--rejudge=old",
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
  assertEquals(longest <= 2, true);
});

Deno.test("第二次盲選換種子：仍然一半一半、沒有長串，排法跟第一次不同", () => {
  const first = balancedFlips(BLIND_SEED, BLIND_CASES.length);
  const second = balancedFlips(BLIND_SEED_ROUND2, BLIND_CASES.length);
  assertEquals(second.filter(Boolean).length, BLIND_CASES.length / 2);
  let longest = 0;
  let run = 0;
  second.forEach((flip, i) => {
    run = i > 0 && flip === second[i - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  assertEquals(longest <= 2, true);
  assertEquals(first.join() === second.join(), false);
});

Deno.test("盲選來源：tag:臂 只取那一臂的第 1 次", () => {
  assertEquals(parseSource("dir-r1:baseline"), {
    tag: "dir-r1",
    arm: "baseline",
  });
  assertEquals(parseSource("blind-r3"), { tag: "blind-r3" });
  assertThrows(() => parseSource("dir-r1:"));
  assertThrows(() => parseSource("a:b:c"));
  const records = [
    { arm: "baseline", caseId: "x", repeat: 2, cards: [] },
    { arm: "directions", caseId: "x", repeat: 1, cards: [] },
    { arm: "baseline", caseId: "x", repeat: 1, cards: [] },
  ];
  assertEquals(firstRun(records, "x", "baseline"), records[2]);
  assertEquals(firstRun(records, "x", "directions"), records[1]);
  assertEquals(firstRun(records, "x"), records[1]);
  assertEquals(firstRun(records, "y", "baseline"), undefined);
});
