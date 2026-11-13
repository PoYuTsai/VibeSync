import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { runGuideV3StreamThroughHandler } from "../../supabase/functions/analyze-chat/guide_v3/v3_stream_harness.ts";
import {
  armEnv,
  ARMS,
  CALIBRATION,
  combineJudges,
  CORPUS_IDS,
  dryRunSelection,
  FOUR_MOVES,
  groupMetrics,
  JUDGE_SCHEMA,
  judgeRequestBody,
  judgeUserPrompt,
  LINE_KINDS,
  LIVE_ENV,
  loadAcceptance,
  loadCases,
  median,
  parseJudge,
  parseOptions,
  PLAIN_ISSUES,
  planRuns,
  writeStreamDelta,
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
  flags: { onTarget?: boolean; invents?: number[]; differentWays?: boolean } =
    {},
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
      natural: true,
      gameEffect: false,
      crossesLine: [],
      fourMoves: [],
      warmth: "不適用",
      posture: "普通",
      plainIssues: [],
    })),
    differentWays: flags.differentWays ?? true,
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

Deno.test("第二版評審的五題：越線與四個動作只能從清單挑，示好只能填是、否、不適用；缺欄位就不算", () => {
  const ok = JSON.parse(pairJudge(2, []));
  ok.cards[0].crossesLine = ["打分數"];
  ok.cards[1].fourMoves = ["合不合玩笑"];
  ok.cards[1].warmth = "否";
  const parsed = parseJudge(JSON.stringify(ok), 2);
  assertEquals(parsed?.cards[0].crossesLine, ["打分數"]);
  assertEquals(parsed?.cards[1].fourMoves, ["合不合玩笑"]);
  const unknownLine = JSON.parse(pairJudge(2, []));
  unknownLine.cards[0].crossesLine = ["太油"];
  assertEquals(parseJudge(JSON.stringify(unknownLine), 2), null);
  const badWarmth = JSON.parse(pairJudge(2, []));
  badWarmth.cards[0].warmth = "還好";
  assertEquals(parseJudge(JSON.stringify(badWarmth), 2), null);
  const badPosture = JSON.parse(pairJudge(2, []));
  badPosture.cards[0].posture = "很帥";
  assertEquals(parseJudge(JSON.stringify(badPosture), 2), null);
  const senior = JSON.parse(pairJudge(2, []));
  senior.cards[0].posture = "穩";
  senior.cards[1].crossesLine = ["擺架子", "仰望討好", "評語口氣", "自誇"];
  senior.cards[1].plainIssues = ["硬補第二句", "替她推論"];
  assertEquals(parseJudge(JSON.stringify(senior), 2)?.cards[0].posture, "穩");
  assertEquals(
    parseJudge(JSON.stringify(senior), 2)?.cards[1].plainIssues,
    ["硬補第二句", "替她推論"],
  );
  const badPlain = JSON.parse(pairJudge(2, []));
  badPlain.cards[0].plainIssues = ["太油"];
  assertEquals(parseJudge(JSON.stringify(badPlain), 2), null);
  const oldPosture = JSON.parse(pairJudge(2, []));
  oldPosture.cards[0].posture = "像前輩";
  assertEquals(parseJudge(JSON.stringify(oldPosture), 2), null);
  const missing = JSON.parse(pairJudge(2, []));
  delete missing.cards[0].gameEffect;
  assertEquals(parseJudge(JSON.stringify(missing), 2), null);
  // schema 也要求這五欄，越線與四個動作用清單限定。
  const items = (JUDGE_SCHEMA.properties as Record<string, {
    items: { required: string[]; properties: Record<string, unknown> };
  }>).cards.items;
  for (
    const key of [
      "natural",
      "gameEffect",
      "crossesLine",
      "fourMoves",
      "warmth",
      "posture",
      "plainIssues",
    ]
  ) {
    assertEquals(items.required.includes(key), true, key);
  }
  assertEquals(
    (items.properties.crossesLine as { items: { enum: string[] } }).items.enum,
    [...LINE_KINDS],
  );
  assertEquals(
    (items.properties.fourMoves as { items: { enum: string[] } }).items.enum,
    [...FOUR_MOVES],
  );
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

Deno.test("--tag 與 --rejudge 只能是 out/ 底下的一層資料夾名（主審第 1 輪 P3）", () => {
  assertThrows(() => parseOptions([]), Error, "--tag 必填");
  assertThrows(() => parseOptions(["--tag="]), Error, "--tag 必填");
  const cases: [string, string][] = [
    [".", "不是 out/ 底下的資料夾"],
    ["..", "不是 out/ 底下的資料夾"],
    ["../x", "只能用英數"],
    ["a/b", "只能用英數"],
    ["x y", "只能用英數"],
  ];
  for (const [bad, why] of cases) {
    assertThrows(() => parseOptions([`--tag=${bad}`]), Error, why);
    assertThrows(
      () => parseOptions(["--tag=x", `--rejudge=${bad}`]),
      Error,
      why,
    );
  }
  assertThrows(
    () => parseOptions(["--tag=x", "--rejudge="]),
    Error,
    "只能用英數",
  );
  assertEquals(parseOptions(["--tag=dir-r1.b_2"]).tag, "dir-r1.b_2");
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

Deno.test("驗收情境：--cases 只認四種；acceptance-a、-b、-c 各八段、只跑那一組、id 不跟平常的情境重複；乾跑印的指令帶上 --cases", async () => {
  assertEquals(parseOptions(["--tag=x"]).cases, "default");
  assertEquals(
    parseOptions(["--tag=x", "--cases=acceptance-a"]).cases,
    "acceptance-a",
  );
  assertThrows(() => parseOptions(["--tag=x", "--cases=acceptance"]));
  assertEquals(
    dryRunSelection(
      parseOptions([
        "--tag=x",
        "--cases=acceptance-a",
        "--arms=directions_v2",
        "--repeat=1",
      ]),
    ),
    "--cases=acceptance-a --arms=directions_v2 --repeat=1",
  );
  // 重評驗收組：印出來的指令也要帶 --cases，不然照抄會退回平常的情境、找不到案例（Codex 主審第 1 輪 P2）。
  assertEquals(
    dryRunSelection(
      parseOptions(["--tag=x", "--cases=acceptance-a", "--rejudge=old"]),
    ),
    "--cases=acceptance-a --rejudge=old",
  );
  assertEquals(
    dryRunSelection(parseOptions(["--tag=x", "--rejudge=old"])),
    "--rejudge=old",
  );
  const here = (name: string) => new URL(name, import.meta.url);
  const file = JSON.parse(await Deno.readTextFile(here("acceptance.json")));
  const a = loadAcceptance(file, "acceptance-a");
  const b = loadAcceptance(file, "acceptance-b");
  const c = loadAcceptance(file, "acceptance-c");
  assertEquals([a.length, b.length, c.length], [8, 8, 8]);
  assertEquals(
    parseOptions(["--tag=x", "--cases=acceptance-c"]).cases,
    "acceptance-c",
  );
  assertThrows(() => parseOptions(["--tag=x", "--cases=acceptance-d"]));
  assert(c.every((item) => item.id.startsWith("acc_c_")));
  // 三組她說的每一句都不重複（新的一組不能撿前兩組的句子）。
  const herLines = [...a, ...b, ...c].flatMap((item) =>
    item.messages.filter((m) => !m.isFromMe).map((m) => m.content)
  );
  assertEquals(new Set(herLines).size, herLines.length);
  const usual = loadCases(
    JSON.parse(await Deno.readTextFile(here("cases.json"))).cases,
  );
  const ids = [...a, ...b, ...c, ...usual].map((item) => item.id);
  assertEquals(new Set(ids).size, ids.length);
  // 每段都停在她的訊息（要有球可以接），而且她說的每一句都沒有出現在平常的情境裡：驗收用的是沒調過的題目。
  //（他的「下班了嗎」這種招呼會重複，不比。）
  const usualLines = new Set(
    usual.flatMap((c) =>
      c.messages.filter((m) => !m.isFromMe).map((m) => m.content)
    ),
  );
  for (const item of [...a, ...b, ...c]) {
    assertEquals(item.messages.at(-1)?.isFromMe, false, item.id);
    for (const m of item.messages.filter((m) => !m.isFromMe)) {
      assertEquals(
        usualLines.has(m.content),
        false,
        `${item.id}：${m.content}`,
      );
    }
  }
  assertThrows(() => loadAcceptance({ sets: { a: [] } }, "acceptance-a"));
  assertThrows(() =>
    loadAcceptance({
      sets: {
        a: [{ id: "same", messages: [] }],
        b: [{ id: "same", messages: [] }],
      },
    }, "acceptance-b")
  );
});

Deno.test("寫卡串流：只收文字增量與停下來的原因（整組沒出卡時要看得到模型寫了什麼）", () => {
  assertEquals(
    writeStreamDelta({
      type: "content_block_delta",
      delta: { type: "text_delta", text: '{"card": 1' },
    }),
    { text: '{"card": 1' },
  );
  assertEquals(
    writeStreamDelta({
      type: "message_delta",
      delta: { stop_reason: "max_tokens" },
      usage: { output_tokens: 9 },
    }),
    { stopReason: "max_tokens" },
  );
  // 思考的增量、開頭與其他事件都不收。
  for (
    const event of [
      { type: "content_block_delta", delta: { type: "thinking_delta" } },
      { type: "message_start", message: { usage: {} } },
      { type: "message_delta", delta: {} },
      null,
      "x",
    ]
  ) {
    assertEquals(writeStreamDelta(event), {});
  }
});

Deno.test("線上設定：對象記憶關著以外都照線上", () => {
  assertEquals(LIVE_ENV.ANALYZE_GUIDE_V3_MEMORY, undefined);
  assertEquals(LIVE_ENV.ANALYZE_GUIDE_V3_TWO_STAGE, "on");
  assertEquals(LIVE_ENV.ANALYZE_STREAM_SONNET_55, "true");
});

const DIRECTIONS_FLAG = "ANALYZE_GUIDE_V3_DIRECTIONS";
const NOTE_FLAG = "ANALYZE_GUIDE_V3_DIRECTIONS_NOTE";
const V2_FLAG = "ANALYZE_GUIDE_V3_DIRECTIONS_V2";

Deno.test("每一臂都把這次要比的開關明確設好或清掉（主審第 1 輪 P2）", () => {
  // key 在、值是 undefined，handler 那邊才會被清掉；key 不在就會沿用外面的環境。
  const flags = (env: Readonly<Record<string, string | undefined>>) =>
    [DIRECTIONS_FLAG, NOTE_FLAG, V2_FLAG].map((key) =>
      key in env ? env[key] ?? "清掉" : "沿用外面"
    );
  assertEquals(flags(armEnv("baseline")), ["清掉", "清掉", "清掉"]);
  assertEquals(flags(armEnv("directions")), ["on", "清掉", "清掉"]);
  assertEquals(flags(armEnv("directions_note")), ["on", "on", "清掉"]);
  assertEquals(flags(armEnv("directions_v2")), ["on", "清掉", "on"]);
  // 每一臂設定的 key 都一樣；自己沒動到的開關一律照線上設定。
  const keys = (arm: string) => Object.keys(armEnv(arm)).sort();
  for (const arm of Object.keys(ARMS)) {
    assertEquals(keys(arm), keys("baseline"));
    for (const [key, value] of Object.entries(LIVE_ENV)) {
      if (!(key in ARMS[arm])) assertEquals(armEnv(arm)[key], value);
    }
  }
});

Deno.test("外面的環境就算開了走向，每一臂的請求只讀得到自己那一臂的設定（主審第 1 輪 P2）", async () => {
  type Env = Readonly<Record<string, string | undefined>>;
  /// 用正式的 harness 換環境變數，回報 handler 在這次請求裡讀到的兩個開關。
  const seenBy = async (env: Env) => {
    let seen: (string | undefined)[] = [];
    await runGuideV3StreamThroughHandler({
      createHandler: (() => (_request: Request) => {
        seen = [Deno.env.get(DIRECTIONS_FLAG), Deno.env.get(NOTE_FLAG)];
        return Promise.resolve(
          new Response("{}", {
            headers: { "content-type": "application/json" },
          }),
        );
      }) as unknown as Parameters<
        typeof runGuideV3StreamThroughHandler
      >[0]["createHandler"],
      body: {},
      env,
      model: () => Promise.reject(new Error("這個測試不該呼叫模型")),
    });
    return seen;
  };
  const outside = [DIRECTIONS_FLAG, NOTE_FLAG].map((key) =>
    [key, Deno.env.get(key)] as const
  );
  Deno.env.set(DIRECTIONS_FLAG, "on");
  Deno.env.set(NOTE_FLAG, "on");
  try {
    assertEquals(await seenBy(armEnv("baseline")), [undefined, undefined]);
    assertEquals(await seenBy(armEnv("directions")), ["on", undefined]);
    assertEquals(await seenBy(armEnv("directions_note")), ["on", "on"]);
    // 對照：修正前的寫法沒列這兩個開關，現況那一臂會讀到外面的 on，等於跑成新版。
    assertEquals(await seenBy({ ...LIVE_ENV, ...ARMS.baseline }), ["on", "on"]);
    // 跑完還原成外面原本的值。
    assertEquals(
      [Deno.env.get(DIRECTIONS_FLAG), Deno.env.get(NOTE_FLAG)],
      ["on", "on"],
    );
  } finally {
    for (const [key, value] of outside) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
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

Deno.test("第 5 輪評審：第 7 題多四項（笑點完成還延伸、複述她的話、硬塞總結、把猜測當事實）；第 8 題多卡差異整組一次、必填布林", () => {
  for (
    const kind of ["笑點完成還延伸", "複述她的話", "硬塞總結", "把猜測當事實"]
  ) {
    assertEquals(
      (PLAIN_ISSUES as readonly string[]).includes(kind),
      true,
      kind,
    );
  }
  const fifth = JSON.parse(pairJudge(2, [], { differentWays: false }));
  fifth.cards[0].plainIssues = ["笑點完成還延伸", "把猜測當事實"];
  const parsed = parseJudge(JSON.stringify(fifth), 2);
  assertEquals(parsed?.differentWays, false);
  assertEquals(parsed?.cards[0].plainIssues, [
    "笑點完成還延伸",
    "把猜測當事實",
  ]);
  assertEquals(parseJudge(pairJudge(2, []), 2)?.differentWays, true);
  const missing = JSON.parse(pairJudge(2, []));
  delete missing.differentWays;
  assertEquals(parseJudge(JSON.stringify(missing), 2), null);
  const notBool = JSON.parse(pairJudge(2, []));
  notBool.differentWays = "是";
  assertEquals(parseJudge(JSON.stringify(notBool), 2), null);
  assertEquals(
    (JUDGE_SCHEMA.required as string[]).includes("differentWays"),
    true,
  );
});
