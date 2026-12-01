import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import {
  fakeExplainResponse,
  fakeReadResponse,
  fakeWriteResponse,
  runGuideV3StreamThroughHandler,
  v3HarnessStage,
} from "../../supabase/functions/analyze-chat/guide_v3/v3_stream_harness.ts";
import {
  analyzeOnce,
  armEnv,
  armFlags,
  ARMS,
  asksHer,
  blockStrayFetch,
  CALIBRATION,
  callWasSent,
  claimDir,
  cleanApiKey,
  combineJudges,
  CORPUS_IDS,
  createGate,
  createJournal,
  dryRunSelection,
  fetchJudge,
  groupMetrics,
  herLatestChars,
  JUDGE_UNSCORED_LIMIT,
  judgeBreaker,
  judgeGroup,
  type JudgeReplyOnce,
  judgeRequestBody,
  judgeUserPrompt,
  LIVE_ENV,
  loadCases,
  median,
  orStop,
  parseJudge,
  parseOptions,
  percentile,
  permitCall,
  pickCases,
  planRuns,
  redactor,
  requestBodyFor,
  sendsStage,
  summarize,
  usageFrom,
  writeAtomic,
  writeUsageTap,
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
  for (const budget of ["Infinity", "NaN", "0", "-1", "x"]) {
    assertThrows(
      () => parseOptions(["--tag=x", `--budget-usd=${budget}`]),
      Error,
      "--budget-usd",
      budget,
    );
  }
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
  // 題庫的輪次也要帶，漏了就跑到預設的案例。
  const arms = "--arms=awkward_fix,awkward_fix+ask_budget";
  assertEquals(
    dryRunSelection(
      parseOptions([
        "--tag=x",
        arms,
        "--repeat=2",
        "--round=1",
        "--only=long_plant",
      ]),
    ),
    `${arms} --repeat=2 --round=1 --only=long_plant`,
  );
  assertEquals(
    dryRunSelection(
      parseOptions(["--tag=x", "--rejudge=old", "--round=2"]),
    ),
    "--rejudge=old --round=2",
  );
});

Deno.test("--round：盲選題庫的第幾輪，只能是 1、2、3、4、要有值；新舊兩臂照那一輪的角色；沒帶就是原本的案例（主審第 1 輪）", () => {
  assertEquals(parseOptions(["--tag=x"]).round, null);
  const arms = ["--arms=awkward_fix,awkward_fix+ask_budget"];
  assertEquals(parseOptions(["--tag=x", arms[0], "--round=1"]).round, 1);
  // 第 2 輪：對照是第 1 輪定下來的版本（去尷尬＋問句額度），新的再疊刀 4 與寫卡除雷、只帶用得到的段落。
  assertEquals(
    parseOptions([
      "--tag=x",
      "--arms=awkward_fix+ask_budget,awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped",
      "--round=2",
    ]).round,
    2,
  );
  assertThrows(
    () => parseOptions(["--tag=x", arms[0], "--round=2"]),
    Error,
    "第 2 輪要",
  );
  // 第 3 輪：對照是第 2 輪定下來的版本（刀 4＋字 1–9），新的再疊寫卡思考量。
  assertEquals(
    parseOptions([
      "--tag=x",
      "--arms=awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped,awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+writer_effort",
      "--round=3",
    ]).round,
    3,
  );
  assertThrows(
    () => parseOptions(["--tag=x", arms[0], "--round=3"]),
    Error,
    "第 3 輪要",
  );
  // 第 4 輪（#127）：對照照第 3 輪（思考量沒上），新的再疊刀 2、刀 5、刀 3a、字 10–13。
  const round4 =
    "--arms=awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped,awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2";
  assertEquals(parseOptions(["--tag=x", round4, "--round=4"]).round, 4);
  assertThrows(
    () => parseOptions(["--tag=x", arms[0], "--round=4"]),
    Error,
    "第 4 輪要",
  );
  for (const bad of ["0", "5", "1.5", "x", ""]) {
    assertThrows(
      () => parseOptions(["--tag=x", arms[0], `--round=${bad}`]),
      Error,
      "--round",
      bad,
    );
  }
  // 沒有值：以前會被當成旗標、跑回原本的案例。
  for (const name of ["round", "tag", "arms", "only", "repeat", "max-calls"]) {
    assertThrows(
      () => parseOptions(["--tag=x", arms[0], `--${name}`]),
      Error,
      `--${name} 要有值`,
    );
  }
  assertThrows(
    () => parseOptions(["--tag=x", "--run=1"]),
    Error,
    "--run 不用值",
  );
  // 新舊寫反、只有一臂、沒寫 --arms。
  assertThrows(
    () =>
      parseOptions([
        "--tag=x",
        "--arms=awkward_fix+ask_budget,awkward_fix",
        "--round=1",
      ]),
    Error,
    "第 1 輪要",
  );
  assertThrows(
    () => parseOptions(["--tag=x", "--round=1"]),
    Error,
    "第 1 輪要",
  );
  // 重評沿用來源的卡，不重跑分析，不看兩臂。
  assertEquals(
    parseOptions(["--tag=x", "--rejudge=old", "--round=2"]).round,
    2,
  );
  // 重評是整個來源，不能再篩題目。
  assertThrows(
    () => parseOptions(["--tag=x", "--rejudge=old", "--only=a"]),
    Error,
    "--only",
  );
});

Deno.test("盲選輪次只打讀局面與寫卡：說明在卡都送出之後才打、評審用不到，不打；重評與原本的案例照舊全打", () => {
  const stages = ["read", "write", "explain", "judge"] as const;
  const sent = (args: string[]) =>
    stages.filter((stage) => sendsStage(parseOptions(args), stage));
  const round = ["--tag=x", "--arms=awkward_fix,awkward_fix+ask_budget"];
  assertEquals(sent([...round, "--round=1"]), ["read", "write"]);
  assertEquals(sent(["--tag=x"]), [...stages]);
  assertEquals(sent(["--tag=x", "--rejudge=old"]), [...stages]);
  assertEquals(sent(["--tag=x", "--rejudge=old", "--round=1"]), [...stages]);
});

Deno.test("--only 的題號不在這次的題目裡就丟錯、列出是哪幾個（主審第 1 輪 P3）", () => {
  const cases = [{ id: "a" }, { id: "b" }];
  assertEquals(pickCases(cases, null), cases);
  assertEquals(pickCases(cases, ["b"]), [{ id: "b" }]);
  assertThrows(() => pickCases(cases, ["b", "zz"]), Error, "zz");
});

Deno.test("紀錄記下規劃幾張：從最後結果取；沒有最後結果的從 handler 最後記的那一筆取（主審第 1 輪 P1：沒寫滿要看得出來）", async () => {
  const outcome = (finalResult: Record<string, unknown> | null) => ({
    status: 200,
    events: [],
    json: null,
    createdRuns: [],
    rpcs: [],
    modelBodies: [],
    finalResult,
  });
  const planned = async (
    finalResult: Record<string, unknown> | null,
    log?: Record<string, unknown>,
  ) =>
    (await analyzeOnce({
      run: () => {
        if (log) console.log("[analyze-chat] guide_v3_outcome", log);
        return Promise.resolve(outcome(finalResult));
      },
      herChars: 0,
    })).cardsPlanned;
  assertEquals(await planned({ telemetry: { cardsPlanned: 4 } }), 4);
  assertEquals(await planned(null, { cardsPlanned: 3 }), 3);
  assertEquals(await planned({ telemetry: {} }), null);
  assertEquals(await planned(null), null);
});

Deno.test("線上設定：對象記憶關著以外都照線上", () => {
  assertEquals(LIVE_ENV.ANALYZE_GUIDE_V3_MEMORY, undefined);
  assertEquals(LIVE_ENV.ANALYZE_GUIDE_V3_TWO_STAGE, "on");
  assertEquals(LIVE_ENV.ANALYZE_STREAM_SONNET_55, "true");
});

const DIRECTIONS_FLAG = "ANALYZE_GUIDE_V3_DIRECTIONS";
const NOTE_FLAG = "ANALYZE_GUIDE_V3_DIRECTIONS_NOTE";

Deno.test("每一臂都把這次要比的開關明確設好或清掉（主審第 1 輪 P2）", () => {
  // key 在、值是 undefined，handler 那邊才會被清掉；key 不在就會沿用外面的環境。
  const flags = (env: Readonly<Record<string, string | undefined>>) =>
    [DIRECTIONS_FLAG, NOTE_FLAG].map((key) =>
      key in env ? env[key] ?? "清掉" : "沿用外面"
    );
  assertEquals(flags(armEnv("baseline")), ["清掉", "清掉"]);
  assertEquals(flags(armEnv("directions")), ["on", "清掉"]);
  assertEquals(flags(armEnv("directions_note")), ["on", "on"]);
  assertEquals(flags(armEnv("awkward_fix")), ["on", "清掉"]);
  // 去尷尬只在自己那一臂開，其他臂一律清掉。
  for (const arm of Object.keys(ARMS)) {
    assertEquals(
      armEnv(arm).ANALYZE_GUIDE_V3_AWKWARD_FIX,
      arm === "awkward_fix" ? "on" : undefined,
      arm,
    );
    assert("ANALYZE_GUIDE_V3_AWKWARD_FIX" in armEnv(arm), arm);
  }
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

// ── 修改規格第 2 版（Bruce 2026-11-24）：疊臂、兩個新指標、寫卡的等待與用量 ──────────

const PHASE2_FLAGS = [
  "ANALYZE_GUIDE_V3_ASK_BUDGET",
  "ANALYZE_GUIDE_V3_NO_AUTO_SEED",
  "ANALYZE_GUIDE_V3_WRITER_TIDY",
  "ANALYZE_GUIDE_V3_WRITER_SCOPED",
  "ANALYZE_GUIDE_V3_WRITER_EFFORT",
];

Deno.test("疊臂：用「+」把幾個臂的開關取聯集；不認得的、疊兩次的、空的都拒絕", () => {
  assertEquals(armFlags("baseline"), {});
  assertEquals(armFlags("awkward_fix"), ARMS.awkward_fix);
  assertEquals(armFlags("awkward_fix+ask_budget"), {
    ANALYZE_GUIDE_V3_DIRECTIONS: "on",
    ANALYZE_GUIDE_V3_AWKWARD_FIX: "on",
    ANALYZE_GUIDE_V3_ASK_BUDGET: "on",
  });
  const all =
    "awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+writer_effort";
  assertEquals(
    Object.keys(armFlags(all)).sort(),
    [
      "ANALYZE_GUIDE_V3_AWKWARD_FIX",
      "ANALYZE_GUIDE_V3_DIRECTIONS",
      ...PHASE2_FLAGS,
    ].sort(),
  );
  for (
    const bad of [
      "nope",
      "awkward_fix+nope",
      "awkward_fix+awkward_fix",
      "awkward_fix+",
      "+ask_budget",
      "",
      "constructor",
    ]
  ) assertThrows(() => armFlags(bad), Error, "不認得的臂", bad);
  assertEquals(
    parseOptions(["--tag=x", `--arms=awkward_fix,${all}`]).arms,
    ["awkward_fix", all],
  );
  assertThrows(() => parseOptions(["--tag=x", "--arms=awkward_fix+nope"]));
  // 刀 4 要寫卡除雷也生效才有作用（guide_v3/stream_flow.ts）：沒一起疊的話那一臂送出去的跟沒疊一字不差，跑之前就拒絕。
  for (
    const bad of [
      "no_auto_seed",
      "awkward_fix+no_auto_seed",
      "awkward_fix+ask_budget+no_auto_seed+writer_scoped",
    ]
  ) {
    assertThrows(
      () => parseOptions(["--tag=x", `--arms=awkward_fix,${bad}`]),
      Error,
      "writer_tidy",
      bad,
    );
  }
  // 要單獨看刀 4：兩臂都疊寫卡除雷，其中一臂再疊 no_auto_seed。
  assertEquals(
    parseOptions([
      "--tag=x",
      "--arms=awkward_fix+writer_tidy,awkward_fix+writer_tidy+no_auto_seed",
    ]).arms,
    ["awkward_fix+writer_tidy", "awkward_fix+writer_tidy+no_auto_seed"],
  );
  assertEquals(
    dryRunSelection(
      parseOptions(["--tag=x", "--arms=awkward_fix,awkward_fix+ask_budget"]),
    ),
    "--arms=awkward_fix,awkward_fix+ask_budget --repeat=3",
  );
});

Deno.test("這一版五個開關各自一臂、只帶自己那一個；疊出來的臂只開疊進來的，其他一律清掉，key 跟每一臂都一樣", () => {
  const single: Record<string, string> = {
    ask_budget: PHASE2_FLAGS[0],
    no_auto_seed: PHASE2_FLAGS[1],
    writer_tidy: PHASE2_FLAGS[2],
    writer_scoped: PHASE2_FLAGS[3],
    writer_effort: PHASE2_FLAGS[4],
  };
  for (const [arm, flag] of Object.entries(single)) {
    assertEquals(ARMS[arm], { [flag]: "on" }, arm);
  }
  // 原本的四臂一個新開關都不開（而且明確清掉，不會沿用外面的環境）。
  for (
    const arm of ["baseline", "directions", "directions_note", "awkward_fix"]
  ) {
    for (const flag of PHASE2_FLAGS) {
      assert(flag in armEnv(arm), `${arm}/${flag}`);
      assertEquals(armEnv(arm)[flag], undefined, `${arm}/${flag}`);
    }
  }
  const round1 = armEnv("awkward_fix+ask_budget");
  assertEquals(
    PHASE2_FLAGS.map((flag) => round1[flag]),
    ["on", undefined, undefined, undefined, undefined],
  );
  assertEquals(round1.ANALYZE_GUIDE_V3_AWKWARD_FIX, "on");
  assertEquals(round1.ANALYZE_GUIDE_V3_DIRECTIONS, "on");
  assertEquals(round1.ANALYZE_GUIDE_V3_DIRECTIONS_NOTE, undefined);
  assertEquals(
    Object.keys(round1).sort(),
    Object.keys(armEnv("baseline")).sort(),
  );
  for (const [key, value] of Object.entries(LIVE_ENV)) {
    assertEquals(round1[key], value, key);
  }
  // 每案每臂每次一筆，id 帶疊出來的臂名。
  const runs = planRuns(
    [{ id: "c1", source: "targeted", messages: [] }],
    ["awkward_fix", "awkward_fix+ask_budget"],
    1,
  );
  assertEquals(runs.map((r) => r.id), [
    "c1__awkward_fix__1",
    "c1__awkward_fix+ask_budget__1",
  ]);
});

Deno.test("有問她的卡：問號、句尾的嗎、你呢／對吧、正反問都算；反問式的感嘆、講一件事的正反問、句尾不是問句的呢不算", () => {
  // 卡片取自 PR #121 兩張盲選表（合成對話出的卡），人工逐張數過有沒有問她。
  const asks = [
    ["有興趣 超有", "你朋友怎麼剛好有兩張票 是臨時不能去嗎"],
    ["有啊 超有興趣", "你朋友怎麼會把票讓出來 是臨時有事嗎？"],
    ["那就好 撐過去就可以鬆一口氣了", "後面有比較輕鬆一點嗎"],
    ["機場睡一晚也太猛了吧", "是航班延誤還是故意的？"],
    ["你做出來的味道怎麼樣？", "我也想試試"],
    ["週末要不要一起去"],
    ["有沒有搶到幾支"],
    ["好啊", "你那邊還好嗎 我有點擔心"],
    ["你呢😂"],
    ["那你呢～"],
    ["醃一晚真的差很多對吧"],
    ["真的嗎哈哈"],
  ];
  const plain = [
    ["被看穿了哈哈 爺爺本人上線"],
    ["機場睡一晚也太猛了吧"],
    ["辛苦了", "今天先休息吧"],
    // 反問式的感嘆：不是在等她回答。
    ["發燒還要進公司報告也太狠", "這根本是燒著上班 主管是不是把你當不用充電的"],
    ["這種時候不是應該放人回家睡覺嗎 主管根本沒在看人狀態"],
    ["那我下一句是不是要說 年輕人要早睡早起身體好", "晚點還會問你吃飽沒"],
    // 正反問前面是看看、懷疑、不知道、不管：在講一件事。
    ["我是來看看這裡能不能遇到聊得來的人 目前看起來運氣不錯"],
    ["不管有沒有下雨我都會去"],
    ["我也不知道會不會太晚"],
    // 句尾的呢不是問句。
    ["我才不要呢"],
    ["還早呢 慢慢來"],
    // 疑問詞出現在不是問句的話裡。
    ["怎麼這麼好笑"],
    ["哪有 我很認真"],
    ["我什麼都吃"],
  ];
  for (const card of asks) assertEquals(asksHer(card), true, card.join("／"));
  for (const card of plain) assertEquals(asksHer(card), false, card.join("／"));
  // 已知抓不到的（人工算有問）：沒打問號、只靠疑問詞的問句，和沒打問號的「還是」選擇問句。
  const missed = [
    ["哇 那我賺到了", "平常不太聊的話 你都怎麼跟網友聊啊"],
    ["週末我也可以去 你想星期六還是日"],
    ["在哪"],
  ];
  for (const card of missed) {
    assertEquals(asksHer(card), false, card.join("／"));
  }
  // 「問句結尾」只看最後一則的問號，這兩張它都漏掉。
  const m = groupMetrics([asks[0], asks[4], plain[0]]);
  assertEquals(m.endsWithQuestion, 0);
  assertEquals(m.asksHer, 2);
});

Deno.test("字數比：卡片字數除以她最新這一輪的字數；她這一輪沒有字（最後一輪是他的）就不算", () => {
  const messages = [
    { isFromMe: true, content: "到家了嗎" },
    { isFromMe: false, content: "到了" },
    { isFromMe: true, content: "那就好" },
    { isFromMe: false, content: "今天謝謝你" },
    { isFromMe: false, content: "下次換我請" },
  ];
  assertEquals(herLatestChars(messages), 10);
  assertEquals(herLatestChars(messages.slice(0, 3)), 0);
  assertEquals(herLatestChars([]), 0);
  const cards = [["不客氣"], ["好啊", "那我要點兩份甜點"]];
  assertEquals(groupMetrics(cards, 10).lengthRatios, [0.3, 1]);
  assertEquals(groupMetrics(cards).lengthRatios, []);
  assertEquals(groupMetrics(cards, 0).lengthRatios, []);
});

Deno.test("百分位：最近名次法", () => {
  assertEquals(percentile([], 0.9), null);
  assertEquals(percentile([5], 0.9), 5);
  assertEquals(percentile([4, 1, 3, 2, 5, 6, 7, 8, 9, 10], 0.9), 9);
  assertEquals(percentile([1, 2, 3, 4], 0.5), 2);
  assertEquals(percentile([1, 2, 3], 1), 3);
});

type Records = Parameters<typeof summarize>[0];
type SettledCall = Parameters<ReturnType<typeof createGate>["settle"]>[0];

function fakeRecord(
  arm: string,
  n: number,
  extra: Record<string, unknown>,
): Records[number] {
  const cards = [
    {
      slot: 1,
      task: "接住",
      messages: ["是臨時不能去嗎"],
      hasInventedDetail: false,
    },
    {
      slot: 2,
      task: "接住",
      messages: ["那也太可惜了"],
      hasInventedDetail: false,
    },
  ];
  const judged = [1, 2].map((card) => ({
    card,
    onTarget: true,
    inventsHim: false,
    invitesOrPromises: false,
  }));
  const once = { distinct: 2, same: { "1-2": false }, cards: judged };
  return {
    id: `c${n}__${arm}__1`,
    caseId: `c${n}`,
    source: "targeted",
    arm,
    repeat: 1,
    status: 200,
    errorCode: null,
    decision: "send",
    light: "green",
    herMove: null,
    cards,
    specs: [{ task: "接住" }, { task: "接住", direction: "停在這" }],
    removed: 0,
    removedDetail: [],
    judge: {
      distinct: 2,
      agreement: 1,
      onTarget: 2,
      inventsHim: 0,
      invitesOrPromises: 0,
      runs: [once, once],
    },
    judgeRaw: null,
    providerCalls: [],
    ...extra,
  } as unknown as Records[number];
}

/// 一次寫卡的請求：沒特別寫就是送出、寫完、有用量。
const writeCall = (extra: Record<string, unknown> = {}) => ({
  stage: "write",
  model: "claude-sonnet-5-5",
  status: 200,
  sent: true,
  reservationUsd: 0.05,
  actualUsd: 0.01,
  usage: { inputTokens: 1, outputTokens: 1000 },
  stopReason: "end_turn",
  ...extra,
});
/// 輪到寫卡，但被閘門（呼叫上限、預算、備援模型）擋在送出之前。
const blockedCall = writeCall({
  status: "BLOCKED",
  sent: false,
  reservationUsd: 0,
  actualUsd: null,
  usage: null,
  stopReason: undefined,
});
const tokens = (outputTokens: number, stopReason = "end_turn") =>
  writeCall({ usage: { inputTokens: 1, outputTokens }, stopReason });
/// 一張卡都沒送出的那一次。
const NO_CARDS = {
  cards: [],
  metrics: null,
  judge: null,
  firstCardMs: null,
};

/// 某一節的表格：標題到下一節之前以「| 臂名 |」開頭的那幾行，拆成欄。
function tableRows(
  text: string,
  title: string,
): Record<string, Record<string, string>> {
  const at = text.indexOf(`\n${title}`);
  if (at === -1) return {};
  const body = text.slice(at + 1);
  const next = body.indexOf("\n## ");
  const lines = (next === -1 ? body : body.slice(0, next)).split("\n").filter((
    l,
  ) => l.startsWith("|"));
  const cells = (l: string) => l.split("|").slice(1, -1).map((c) => c.trim());
  const [head, , ...rows] = lines.map(cells);
  return Object.fromEntries(
    rows.map((row) => [
      row[0],
      Object.fromEntries(head.map((name, i) => [name, row[i]])),
    ]),
  );
}
const WRITE_TITLE = "## 寫卡的等待與用量";
const CARD_TITLE = "## 各臂的卡片";
const JUDGE_TITLE = "## 各臂總表";

Deno.test("有沒有真的送出：新紀錄照 sent；舊紀錄（沒有這一欄）有 HTTP 狀態或已經預留費用的才算送出", () => {
  assertEquals(
    callWasSent({ sent: true, status: "BLOCKED", reservationUsd: 0 }),
    true,
  );
  assertEquals(
    callWasSent({ sent: false, status: 200, reservationUsd: 1 }),
    false,
  );
  assertEquals(callWasSent({ status: 200, reservationUsd: 0 }), true);
  assertEquals(callWasSent({ status: 529, reservationUsd: 0.02 }), true);
  // 預留之後馬上就送：連線失敗的那一次停在 BLOCKED、但預留額在。
  assertEquals(callWasSent({ status: "BLOCKED", reservationUsd: 0.02 }), true);
  assertEquals(callWasSent({ status: "BLOCKED", reservationUsd: 0 }), false);
});

Deno.test("寫卡的等待與用量：第一張卡的秒數、輸出 token、被上限切斷；沒出卡的另外一欄數得到，它的用量照樣算進輸出 token", () => {
  const fresh = [900, 1100, 5000].map((n, i) =>
    fakeRecord("low", i + 1, {
      firstCardMs: [4000, 5000, 12000][i],
      providerCalls: [tokens(n, i === 2 ? "max_tokens" : "end_turn")],
    })
  );
  assertEquals(tableRows(summarize(fresh, [], 0.03, 9), WRITE_TITLE).low, {
    "臂": "low",
    "送出寫卡": "3",
    "有出卡": "3",
    "送出但沒出卡": "0",
    "沒送出": "0",
    "第一張卡中位數（秒）": "5.0",
    "第 90 百分位（秒）": "12.0",
    "寫卡輸出 token 中位數": "1100",
    "最大": "5000",
    "沒有用量": "0",
    "知道停止原因": "3／3",
    "被上限切斷": "1",
  });
  const failed = fakeRecord("low", 4, {
    ...NO_CARDS,
    providerCalls: [tokens(10500, "max_tokens")],
  });
  assertEquals(
    tableRows(summarize([...fresh, failed], [], 0.04, 10), WRITE_TITLE).low,
    {
      "臂": "low",
      "送出寫卡": "4",
      "有出卡": "3",
      "送出但沒出卡": "1",
      "沒送出": "0",
      "第一張卡中位數（秒）": "5.0",
      "第 90 百分位（秒）": "12.0",
      "寫卡輸出 token 中位數": "3050",
      "最大": "10500",
      "沒有用量": "0",
      "知道停止原因": "4／4",
      "被上限切斷": "2",
    },
  );
});

Deno.test("寫卡的等待與用量：整批都在第一張卡之前被切斷時，這一節照樣出現（主審第 1 輪 P2）", () => {
  const all = [1, 2, 3].map((n) =>
    fakeRecord("medium", n, {
      ...NO_CARDS,
      providerCalls: [tokens(10500, "max_tokens")],
    })
  );
  assertEquals(tableRows(summarize(all, [], 0.3, 6), WRITE_TITLE).medium, {
    "臂": "medium",
    "送出寫卡": "3",
    "有出卡": "0",
    "送出但沒出卡": "3",
    "沒送出": "0",
    "第一張卡中位數（秒）": "—",
    "第 90 百分位（秒）": "—",
    "寫卡輸出 token 中位數": "10500",
    "最大": "10500",
    "沒有用量": "0",
    "知道停止原因": "3／3",
    "被上限切斷": "3",
  });
});

Deno.test("寫卡的等待與用量：讀完局面才用完呼叫上限、寫卡沒送出的那一次算「沒送出」，不算寫卡失敗（主審第 1 輪 P2）", () => {
  const rows = tableRows(
    summarize(
      [
        fakeRecord("low", 1, {
          firstCardMs: 4000,
          providerCalls: [tokens(900)],
        }),
        fakeRecord("low", 2, { ...NO_CARDS, providerCalls: [blockedCall] }),
        // 先送出、過載失敗，備援模型再被閘門擋下：這一次有送出。
        fakeRecord("low", 3, {
          ...NO_CARDS,
          providerCalls: [
            writeCall({ status: 529, usage: null, stopReason: undefined }),
            blockedCall,
          ],
        }),
        // 讀局面就沒過、或整批停了沒跑到：沒有寫卡請求，三欄都不算。
        fakeRecord("low", 4, { ...NO_CARDS, providerCalls: [] }),
        // 另一臂整臂都沒送出：照樣列出來，看得到它沒有資料。
        fakeRecord("high", 1, { ...NO_CARDS, providerCalls: [blockedCall] }),
      ],
      [],
      0,
      0,
    ),
    WRITE_TITLE,
  );
  const pick = (arm: string) =>
    [
      "送出寫卡",
      "有出卡",
      "送出但沒出卡",
      "沒送出",
      "沒有用量",
      "知道停止原因",
      "被上限切斷",
    ].map((name) => rows[arm][name]);
  assertEquals(pick("low"), ["2", "1", "1", "1", "1", "1／2", "0"]);
  assertEquals(pick("high"), ["0", "0", "0", "1", "0", "0／0", "—"]);
});

Deno.test("寫卡的等待與用量：串流沒回停止原因就結束（null）不算知道，不會把沒確認的寫成沒被切斷（主審第 2 輪 P2）", () => {
  const unknown = writeCall({ usage: null, stopReason: null });
  const pick = (providerCalls: unknown[]) => {
    const row = tableRows(
      summarize(
        [fakeRecord("low", 1, { firstCardMs: 4000, providerCalls })],
        [],
        0,
        0,
      ),
      WRITE_TITLE,
    ).low;
    return [row["知道停止原因"], row["被上限切斷"]];
  };
  assertEquals(pick([unknown]), ["0／1", "—"]);
  assertEquals(pick([unknown, tokens(900)]), ["1／2", "0"]);
  assertEquals(pick([unknown, tokens(10500, "max_tokens")]), ["1／2", "1"]);
  assertEquals(pick([writeCall({ stopReason: "" })]), ["0／1", "—"]);
});

Deno.test("寫卡的等待與用量：送出卻沒有用量的（連線失敗、串流中斷）另外一欄，不混進 token；出了卡但沒有秒數的照樣算有出卡", () => {
  const row = tableRows(
    summarize(
      [
        fakeRecord("low", 1, {
          firstCardMs: 4000,
          providerCalls: [tokens(900)],
        }),
        // 送出之後連線失敗：狀態停在 BLOCKED，但真的送了。
        fakeRecord("low", 2, {
          ...NO_CARDS,
          providerCalls: [
            writeCall({
              status: "BLOCKED",
              usage: null,
              stopReason: undefined,
            }),
          ],
        }),
        // 出了卡，後面才出錯、沒有最後結果：沒有秒數，但卡真的送出了。
        fakeRecord("low", 3, {
          firstCardMs: null,
          providerCalls: [writeCall({ usage: null, stopReason: undefined })],
        }),
      ],
      [],
      0,
      0,
    ),
    WRITE_TITLE,
  ).low;
  assertEquals(row["送出寫卡"], "3");
  assertEquals(row["有出卡"], "2");
  assertEquals(row["送出但沒出卡"], "1");
  assertEquals(row["第一張卡中位數（秒）"], "4.0（1 次有秒數）");
  assertEquals(row["寫卡輸出 token 中位數"], "900");
  assertEquals(row["沒有用量"], "2");
  assertEquals(row["被上限切斷"], "0");
});

Deno.test("寫卡的等待與用量：舊紀錄（沒有送出、秒數、stop_reason 這三欄）照樣算得出來，沒紀錄的顯示 —；完全沒有寫卡請求就不出這一節", () => {
  const { sent: _s, stopReason: _r, ...oldCall } = writeCall();
  const old = fakeRecord("baseline", 1, { providerCalls: [oldCall] });
  assertEquals(
    tableRows(summarize([old], [], 0, 0), WRITE_TITLE).baseline,
    {
      "臂": "baseline",
      "送出寫卡": "1",
      "有出卡": "1",
      "送出但沒出卡": "0",
      "沒送出": "0",
      "第一張卡中位數（秒）": "—",
      "第 90 百分位（秒）": "—",
      "寫卡輸出 token 中位數": "1000",
      "最大": "1000",
      "沒有用量": "0",
      "知道停止原因": "0／1",
      "被上限切斷": "—",
    },
  );
  for (
    const providerCalls of [[], undefined, [{ ...oldCall, stage: "read" }]]
  ) {
    const none = fakeRecord("baseline", 1, { providerCalls });
    assertEquals(
      summarize([none], [], 0, 0).includes(WRITE_TITLE),
      false,
      JSON.stringify(providerCalls),
    );
  }
});

Deno.test("各臂的卡片：「有問她」「字數比」與其他卡片本身的數字只看實際送出的卡，跟評審有沒有成功無關（主審第 1 輪 P2）", () => {
  const card = (slot: number, messages: string[]) => ({
    slot,
    task: "接住",
    messages,
    hasInventedDetail: false,
  });
  /// 三張都在問她、每張 7 個字；她這一輪 14 個字。
  const asking = {
    herChars: 14,
    cards: [1, 2, 3].map((n) => card(n, ["是臨時不能去嗎"])),
  };
  /// 兩張都沒問她。
  const plain = {
    herChars: 14,
    cards: [1, 2].map((n) => card(n, ["那也太可惜了", "下次再說"])),
  };
  const judged = (extra: Record<string, unknown>) => {
    const cards = extra.cards as { messages: string[] }[];
    return {
      metrics: groupMetrics(cards.map((c) => c.messages), 14),
      firstCardMs: 4000,
      ...extra,
    };
  };
  const run = (arm: string, askingJudge: Record<string, unknown>) => [
    fakeRecord(arm, 1, { ...judged(asking), ...askingJudge }),
    fakeRecord(arm, 2, judged(plain)),
  ];
  const text = summarize(
    [
      ...run("a", {}),
      // 同一題在另一臂評審回了無效格式。
      ...run("b", { judge: null }),
    ],
    [],
    0,
    0,
  );
  const cards = tableRows(text, CARD_TITLE);
  const same = {
    "沒跑到": "0",
    "有出卡的次數": "2",
    "題數": "2",
    "張數": "5",
    "平均張數": "2.50",
    "被拿掉": "0",
    "記下了": "0",
    "一則卡": "60%",
    "兩則卡": "40%",
    "問句結尾": "0%",
    "平均字數": "8.2",
    "有問她": "60%",
    "字數比（中位數）": "0.50",
  };
  assertEquals(cards.a, { "臂": "a", ...same });
  assertEquals(cards.b, { "臂": "b", ...same });
  // 要評審的那張表照舊只算評審有效的組，也不再列卡片本身的數字。
  const judgeTable = tableRows(text, JUDGE_TITLE);
  assertEquals(judgeTable.a["有效組數／應評組數"], "2／2");
  assertEquals(judgeTable.b["有效組數／應評組數"], "1／2");
  for (const name of ["有問她", "字數比（中位數）", "一則卡", "平均字數"]) {
    assertEquals(name in judgeTable.a, false, name);
  }
  assert(text.includes("「平均不同回法」只當參考"));
  assert(text.includes("「有問她」是程式判的"));
  // 一臂一組有效的都沒有：每一欄都顯示 —，不會像真的零分（主審第 1 輪殘餘）。
  const none = tableRows(
    summarize(run("c", { judge: null }).slice(0, 1), [], 0, 0),
    JUDGE_TITLE,
  ).c;
  assertEquals(none, {
    "臂": "c",
    "有效組數／應評組數": "0／1",
    "平均張數": "—",
    "平均不同回法": "—",
    "同一題各次差距": "—",
    "只有 1 種的組": "—",
    "評審兩次同意": "—",
    "接住她": "—",
    "編他的事": "—",
    "約她或承諾": "—",
  });
});

Deno.test("校準：沒送出的跟送出但無效的分開寫（主審第 1 輪殘餘）", () => {
  const text = summarize(
    [],
    [
      { id: "g", expected: 2, distinct: 2 },
      { id: "g", expected: 2, distinct: null },
      { id: "g", expected: 2, distinct: null, sent: false },
      { id: "g", expected: 2, distinct: null, sent: true, complete: false },
      { id: "g", expected: 2, distinct: null, sent: true, complete: true },
    ],
    0,
    0,
  );
  assert(
    text.includes("| g | 2 | 2、無效、沒送出、只送出一次、無效 |"),
    text,
  );
});

Deno.test("這輪沒有安排評審的總表：不印評審那幾張表、不把它寫成 0／n；卡片、寫卡、每案照印（主審第 1 輪 P2）", () => {
  const records = [
    fakeRecord("a", 1, { judge: null, judgeRaw: null }),
    fakeRecord("b", 1, { judge: null, judgeRaw: null }),
  ];
  const text = summarize(records, [], 0.5, 8, false);
  assert(text.includes("這次只看卡，沒有安排評審"), text);
  for (
    const none of ["有效組數", "各臂總表", "各臂各走向", "評審固定", "0／"]
  ) {
    assertEquals(text.includes(none), false, none);
  }
  assert(text.includes(CARD_TITLE));
  assert(text.includes("## 每案"));
  assert(text.includes("## 卡片全文"));
  assert(text.includes("| c1 | a | 1 | send |"));
  // 平常的總表照舊有評審。
  assert(summarize(records, [], 0.5, 8).includes("有效組數／應評組數"));
});

Deno.test("每案：出錯的列出錯誤代碼，不會只看到 200；更早的評審格式（沒有逐次結果）照樣算得出卡片、評審欄顯示 —（主審第 2 輪殘餘）", () => {
  const failed = fakeRecord("a", 1, {
    ...NO_CARDS,
    decision: null,
    errorCode: "GUIDE_V3_READ_INVALID",
  });
  const partial = fakeRecord("a", 2, { errorCode: "STREAM_MAX_TOKENS" });
  const older = fakeRecord("a", 3, {
    metrics: groupMetrics([["是臨時不能去嗎"], ["那也太可惜了"]]),
    judge: { distinct: 3, stances: [], groups: [], cards: [] },
  });
  const text = summarize([failed, partial, older], [], 0, 0);
  const lines = text.split("\n");
  assert(
    lines.some((l) =>
      l.startsWith("| c1 | a | 1 | 200 GUIDE_V3_READ_INVALID |")
    ),
    text,
  );
  assert(
    lines.some((l) => l.startsWith("| c2 | a | 1 | send STREAM_MAX_TOKENS |")),
  );
  assert(
    lines.some((l) => l.startsWith("| c3 | a |") && l.includes("| —／2 |")),
  );
  assert(text.includes("### c1__a__1（200 GUIDE_V3_READ_INVALID）"));
  // 沒有逐次結果的不算有效組；卡片照算。
  assertEquals(tableRows(text, JUDGE_TITLE).a["有效組數／應評組數"], "0／2");
  assertEquals(tableRows(text, CARD_TITLE).a["有出卡的次數"], "2");
  assertEquals(/NaN|undefined/.test(text), false);
  // 各走向的護欄只看有逐次結果的：沒有的不會被算成「兩次都判有問題」。
  const directions = tableRows(
    summarize([older], [], 0, 0),
    "## 各臂各走向",
  );
  assertEquals(directions, {});
});

Deno.test("各臂的卡片：只出一張的（婉拒收尾）也算；沒出卡的不算；被拿掉的張數照加；舊紀錄（沒有她的字數）字數比顯示 —，其他照卡片全文重算", () => {
  const one = fakeRecord("a", 1, {
    cards: [{
      slot: 1,
      task: "收",
      messages: ["好 那你先忙"],
      hasInventedDetail: false,
    }],
    metrics: null,
    judge: null,
    removed: 1,
  });
  const none = fakeRecord("a", 2, { ...NO_CARDS, removed: 2 });
  const again = fakeRecord("a", 1, { repeat: 2, metrics: null, judge: null });
  const row = tableRows(summarize([one, none, again], [], 0, 0), CARD_TITLE).a;
  assertEquals(
    ["有出卡的次數", "題數", "張數", "被拿掉", "有問她", "字數比（中位數）"]
      .map((name) => row[name]),
    ["2", "1", "3", "3", "33%", "—"],
  );
  // 整批停下來、沒跑到的另外一欄，不跟跑了沒出卡的混在一起（這一臂各有一次）。
  const stopped = tableRows(
    summarize(
      [
        one,
        none,
        fakeRecord("a", 3, { ...NO_CARDS, status: "NOT_RUN_CAP_OR_STOP" }),
      ],
      [],
      0,
      0,
    ),
    CARD_TITLE,
  ).a;
  assertEquals([stopped["沒跑到"], stopped["有出卡的次數"]], ["1", "1"]);
  // 一臂都沒出卡：列出來、比例是 —，不會除以零。
  const empty = tableRows(
    summarize([fakeRecord("b", 1, NO_CARDS)], [], 0, 0),
    CARD_TITLE,
  ).b;
  assertEquals(empty["有出卡的次數"], "0");
  assertEquals(empty["有問她"], "—");
  assertEquals(empty["平均張數"], "—");
  assertEquals(empty["平均字數"], "—");
});

Deno.test("評審：連線失敗、不是 2xx、回覆不是 JSON、沒有文字，都當成這一次評審失敗，不丟錯；原因只有固定代碼，有可用的用量照樣帶回來結算（主審第 2、3 輪）", async () => {
  const body = judgeRequestBody(
    [{ isFromMe: false, content: "你覺得呢" }],
    [["甲"], ["乙"]],
  );
  const sent: { url: string; key: string | null; body: unknown }[] = [];
  const reply = (respond: () => Response | Promise<Response>) =>
    fetchJudge(
      ((url: string, init: RequestInit) => {
        sent.push({
          url,
          key: new Headers(init.headers).get("x-api-key"),
          body: JSON.parse(String(init.body)),
        });
        return Promise.resolve().then(respond);
      }) as unknown as typeof fetch,
      "test-key",
      body,
    );
  const usage = { input_tokens: 9, output_tokens: 7 };
  const ok = await reply(() =>
    Response.json({
      content: [{ type: "text", text: pairJudge(2, []) }],
      stop_reason: "end_turn",
      usage,
    })
  );
  assertEquals([ok.status, ok.error, ok.stopReason], [200, null, "end_turn"]);
  assertEquals(ok.usage?.outputTokens, 7);
  assertEquals(parseJudge(ok.raw!, 2)?.distinct, 2);
  assertEquals(sent, [{
    url: "https://api.anthropic.com/v1/messages",
    key: "test-key",
    body,
  }]);

  const outcome = async (respond: () => Response | Promise<Response>) => {
    const out = await reply(respond);
    return [out.status, out.error, out.raw, out.usage?.outputTokens ?? null];
  };
  // 停下來的原因照記（評審被上限切斷、內容不完整時查得到）；沒回或型別不對就是 null。
  for (
    const [stop_reason, expected] of [
      ["max_tokens", "max_tokens"],
      [undefined, null],
      [{}, null],
    ] as const
  ) {
    const out = await reply(() =>
      Response.json({ content: [], stop_reason, usage })
    );
    assertEquals(out.stopReason, expected);
  }
  assertEquals(
    await outcome(() => Promise.reject(new TypeError("connection reset"))),
    ["BLOCKED", "CONNECTION_FAILED", null, null],
  );
  assertEquals(
    await outcome(() => Response.json({ error: {} }, { status: 529 })),
    [529, "HTTP_ERROR", null, null],
  );
  // 不是 2xx 但帶可信的用量：照實結算，內容不用。
  assertEquals(
    await outcome(() =>
      Response.json(
        { content: [{ type: "text", text: "x" }], usage },
        { status: 500 },
      )
    ),
    [500, "HTTP_ERROR", null, 7],
  );
  assertEquals(await outcome(() => new Response("<html>")), [
    200,
    "INVALID_REPLY",
    null,
    null,
  ]);
  for (
    const content of [[], [null], ["x"], "x", null, [{ type: "text", text: 1 }]]
  ) {
    assertEquals(
      await outcome(() => Response.json({ content, usage })),
      [200, "INVALID_REPLY", null, 7],
      JSON.stringify(content),
    );
  }
  for (const json of [null, 1, "x", []]) {
    assertEquals(
      await outcome(() => Response.json(json)),
      [200, "INVALID_REPLY", null, null],
      JSON.stringify(json),
    );
  }
});

Deno.test("評審逾時：沒回應、或標頭回了但內容一直讀不完，都算連線失敗，不會一直等（主審第 1 輪 P1）", async () => {
  const aborted = (signal: AbortSignal) =>
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason))
    );
  const never =
    ((_url: string, init: RequestInit) =>
      aborted(init.signal!)) as unknown as typeof fetch;
  const headersOnly = ((_url: string, init: RequestInit) =>
    Promise.resolve(
      {
        ok: true,
        status: 200,
        text: () => aborted(init.signal!),
      } as unknown as Response,
    )) as unknown as typeof fetch;
  for (
    const [fetchImpl, status] of [
      [never, "BLOCKED"],
      [headersOnly, 200],
    ] as const
  ) {
    const reply = await fetchJudge(fetchImpl, "k", {}, 20);
    assertEquals([reply.status, reply.error, reply.usage, reply.raw], [
      status,
      "CONNECTION_FAILED",
      null,
      null,
    ]);
  }
});

Deno.test("金鑰：錯誤原因不帶原始訊息——標頭驗證失敗的訊息會把整個金鑰寫出來；金鑰檔多一行、有空白、是空的，一開始就拒絕，訊息不帶內容（主審第 3 輪 P1）", async () => {
  const bad = "FAKE-KEY-FIRST-LINE\nnote";
  // 真的 fetch：標頭驗證在送出之前就失敗，不會連網。
  const reply = await fetchJudge(fetch, bad, { model: "x" });
  assertEquals(reply.error, "CONNECTION_FAILED");
  assertEquals(JSON.stringify(reply).includes("FAKE-KEY"), false);
  for (const end of ["", "\n", "\r\n"]) {
    assertEquals(cleanApiKey(`sk-test_abc-123${end}`), "sk-test_abc-123");
  }
  for (
    const text of [
      "",
      "  \n ",
      "\n",
      bad,
      " FAKE-KEY",
      "FAKE-KEY ",
      "\nFAKE-KEY",
      "FAKE-KEY\n\n",
      "FAKE-KEY two",
      "FAKE-KEY\u200b",
      "FAKE-KEY鑰",
    ]
  ) {
    const error = assertThrows(() => cleanApiKey(text), Error, "一行金鑰");
    assertEquals(error.message.includes("FAKE-KEY"), false, text);
  }
});

Deno.test("評審內容的型別不對（編號是物件、字串、小數，卡片是空的）：這次不算數，不丟錯（主審第 3 輪 P2）", () => {
  const good = JSON.parse(pairJudge(2, []));
  const odd = { toString: null };
  for (const value of [odd, "1", 1.5, null, [1], true]) {
    for (const key of ["a", "b"]) {
      const pairs = [{ ...good.pairs[0], [key]: value }];
      assertEquals(
        parseJudge(JSON.stringify({ ...good, pairs }), 2),
        null,
        `${key}=${JSON.stringify(value)}`,
      );
    }
    const cards = [{ ...good.cards[0], card: value }, good.cards[1]];
    assertEquals(
      parseJudge(JSON.stringify({ ...good, cards }), 2),
      null,
      `card=${JSON.stringify(value)}`,
    );
  }
  for (const pairs of [[null], ["x"], [[1, 2, true]]]) {
    assertEquals(parseJudge(JSON.stringify({ ...good, pairs }), 2), null);
  }
  for (const cards of [[null, null], ["x", "y"]]) {
    assertEquals(parseJudge(JSON.stringify({ ...good, cards }), 2), null);
  }
  for (const text of ["null", "1", "[]", '"x"', "{}"]) {
    assertEquals(parseJudge(text, 2), null, text);
  }
  // 同一對判兩次（順序對調也是同一對）：不知道要算哪一次，不算數。
  for (const again of [{ a: 1, b: 2 }, { a: 2, b: 1 }]) {
    const pairs = [...good.pairs, { ...again, same: true }];
    assertEquals(parseJudge(JSON.stringify({ ...good, pairs }), 2), null);
  }
});

Deno.test("用量：輸入與輸出 token 一定要有，每一欄都要是有限的非負數，有一欄不對就整個不算（沒有用量，呼叫端保留預留額、整批停），不會算成零或 NaN 讓預算閘門失效", () => {
  assertEquals(usageFrom({ input_tokens: 5, output_tokens: 7 }), {
    inputTokens: 5,
    outputTokens: 7,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  });
  // API 沒有快取時這兩欄可能是 null。
  assertEquals(
    usageFrom({
      input_tokens: 5,
      output_tokens: 7,
      cache_read_input_tokens: null,
      cache_creation_input_tokens: 3,
    })?.cacheCreationInputTokens,
    3,
  );
  const good = { input_tokens: 5, output_tokens: 7 };
  for (
    const name of [
      "input_tokens",
      "output_tokens",
      "cache_read_input_tokens",
      "cache_creation_input_tokens",
    ]
  ) {
    for (const value of [{}, "9", -1, NaN, Infinity, true, [1]]) {
      assertEquals(
        usageFrom({ ...good, [name]: value }),
        null,
        `${name}=${String(value)}`,
      );
    }
  }
  for (
    const raw of [
      null,
      undefined,
      1,
      "x",
      {},
      { input_tokens: 5 },
      { output_tokens: 7 },
      { input_tokens: null, output_tokens: 7 },
    ]
  ) {
    assertEquals(usageFrom(raw), null, JSON.stringify(raw));
  }
});

Deno.test("評審連續好幾組都沒有分數就整批停；中間有一組有分數就重新算（主審第 1 輪 P2：一組裡一次有效一次無效也算沒有分數）", () => {
  const broken = judgeBreaker();
  const notes = (scored: boolean[]) => scored.map((v) => broken(v));
  const bad = Array.from({ length: JUDGE_UNSCORED_LIMIT }, () => false);
  assertEquals(notes(bad.slice(1)), bad.slice(1));
  assertEquals(notes([true]), [false]);
  assertEquals(notes(bad.slice(1)), bad.slice(1));
  assertEquals(notes([false]), [true]);
});

Deno.test("一組判兩次：第一次就不算數時不付第二次的錢；每一次回來就交出去存，不等整組判完（主審第 1 輪 P1、P2）", async () => {
  const valid = parseJudge(pairJudge(2, []), 2);
  const run = async (replies: JudgeReplyOnce[]) => {
    const asked: string[] = [];
    const saved: (string | null)[][] = [];
    const out = await judgeGroup("g", {
      once: (id) => {
        asked.push(id);
        return Promise.resolve(replies[asked.length - 1]);
      },
      saved: (raws) => {
        saved.push([...raws]);
        return Promise.resolve();
      },
    });
    return { asked, saved, out };
  };
  const good = { result: valid, raw: "甲", sent: true };
  const bad = { result: null, raw: "壞", sent: true };
  const none = { result: null, raw: null, sent: false };

  const both = await run([good, { ...good, raw: "乙" }]);
  assertEquals(both.asked, ["g#1", "g#2"]);
  assertEquals(both.saved, [["甲", null], ["甲", "乙"]]);
  assertEquals([both.out.result?.distinct, both.out.raw, both.out.sent], [
    2,
    ["甲", "乙"],
    true,
  ]);
  const first = await run([bad, good]);
  assertEquals(first.asked, ["g#1"]);
  assertEquals(first.saved, [["壞", null]]);
  assertEquals([first.out.result, first.out.raw, first.out.sent], [
    null,
    ["壞", null],
    true,
  ]);
  const second = await run([good, bad]);
  assertEquals(second.asked, ["g#1", "g#2"]);
  assertEquals([second.out.result, second.out.raw], [null, ["甲", "壞"]]);
  // 一次都沒送出（到上限、整批停）：不算評審失敗，也沒有東西要存。
  const blocked = await run([none]);
  assertEquals([blocked.out.result, blocked.out.sent], [null, false]);
  assertEquals(blocked.saved, []);
  // 第一次送了、第二次到上限沒送：這一組沒有分數，但不是評審的問題。
  const half = await run([good, none]);
  assertEquals([half.out.result, half.out.sent, half.out.complete], [
    null,
    true,
    false,
  ]);
  assertEquals(both.out.complete, true);
  assertEquals(first.out.complete, true);
});

Deno.test("付費閘門：先預留才送出；到次數或預算上限就整批停；有完整用量才換成實際花費，沒有就保留預留額、整批停", () => {
  const call = (): SettledCall => ({
    stage: "write",
    model: "claude-sonnet-5-5",
    status: 200,
    reservationUsd: 0,
    actualUsd: null,
    usage: null,
  });
  const usage = usageFrom({ input_tokens: 10, output_tokens: 10 });
  // 次數上限。
  const two = createGate({ maxCalls: 2, budgetUsd: 100 });
  for (const seq of [1, 2]) {
    const held = two.reserve(10, 10)!;
    assertEquals(held.seq, seq);
    two.settle(call(), held.reservation, 10, usage);
  }
  assertEquals([two.reserve(10, 10), two.stopped()], [null, true]);
  assertEquals(two.totals().calls, 2);
  // 預算：預留就算進去；有用量才放掉。
  const held = createGate({ maxCalls: 9, budgetUsd: 100 });
  const first = held.reserve(1000, 1000)!;
  assertEquals(held.totals().spentUsd, first.reservation);
  const settled = call();
  held.settle(settled, first.reservation, 1000, usage);
  assertEquals(
    held.totals().spentUsd.toFixed(9),
    settled.actualUsd!.toFixed(9),
  );
  assert(settled.actualUsd! < first.reservation);
  assertEquals(held.stopped(), false);
  // 沒有用量：預留額留著、整批停、不再送。
  const again = held.reserve(1000, 1000)!;
  const unknown = call();
  held.settle(unknown, again.reservation, 1000, null);
  assertEquals(
    held.totals().spentUsd.toFixed(9),
    (settled.actualUsd! + again.reservation).toFixed(9),
  );
  assertEquals([unknown.actualUsd, unknown.usage, held.stopped()], [
    null,
    null,
    true,
  ]);
  assertEquals(held.reserve(1, 1), null);
  // 預算不夠下一筆。
  const tight = createGate({ maxCalls: 9, budgetUsd: first.reservation });
  const only = tight.reserve(1000, 1000)!;
  tight.settle(call(), only.reservation, 1000, usage);
  assertEquals(tight.stopped(), false);
  assertEquals([tight.reserve(1000, 1000), tight.stopped()], [null, true]);
  // 別的原因要停：也不再送。
  const stopped = createGate({ maxCalls: 9, budgetUsd: 9 });
  stopped.stop();
  assertEquals(stopped.reserve(1, 1), null);
});

Deno.test("付費閘門：一次只能有一筆沒結算——前一筆送出去還沒結算（斷線、串流沒讀完就被丟下、等不到就先結案）就要送下一筆時，不管是哪一條路徑都整批停、預留額留著（主審第 2 輪 P1）", () => {
  const gate = createGate({ maxCalls: 9, budgetUsd: 100 });
  const first = gate.reserve(1000, 1000)!;
  assertEquals(gate.stopped(), false);
  assertEquals([gate.reserve(1, 1), gate.stopped()], [null, true]);
  assertEquals(
    [gate.totals().calls, gate.totals().spentUsd],
    [1, first.reservation],
  );
  // 晚到的結算照實記錢，但已經停了就不再送。
  const late: SettledCall = {
    stage: "explain",
    model: "claude-sonnet-5-5",
    status: 200,
    reservationUsd: first.reservation,
    actualUsd: null,
    usage: null,
  };
  gate.settle(
    late,
    first.reservation,
    1000,
    usageFrom({ input_tokens: 10, output_tokens: 10 }),
  );
  assertEquals(
    gate.totals().spentUsd.toFixed(9),
    late.actualUsd!.toFixed(9),
  );
  assertEquals(gate.reserve(1, 1), null);
});

Deno.test("分析與評審以外一律不准連網：handler 先結案、晚一點才換模型重打的那一筆不會繞過閘門送出去", async () => {
  const saved = globalThis.fetch;
  try {
    blockStrayFetch();
    const response = await fetch("https://api.anthropic.com/v1/messages");
    assertEquals(response.ok, false);
    await response.body?.cancel();
  } finally {
    globalThis.fetch = saved;
  }
});

Deno.test("從寫卡串流一路到下一次付費請求：開頭的用量型別不對或沒給時，後面的輸出用量再正確也不結算成零輸入——預留額留著、整批停、下一筆不送（主審第 1 輪 P1）", async () => {
  for (
    const startUsage of [
      {
        input_tokens: 10000,
        output_tokens: 1,
        cache_read_input_tokens: "0",
      },
      { input_tokens: null, output_tokens: 1 },
      { output_tokens: 1 },
      undefined,
    ]
  ) {
    const gate = createGate({ maxCalls: 9, budgetUsd: 100 });
    const held = gate.reserve(1000, 6500)!;
    const call: SettledCall = {
      stage: "write",
      model: "claude-sonnet-5-5",
      status: 200,
      reservationUsd: held.reservation,
      actualUsd: null,
      usage: null,
    };
    const events = sse([
      { type: "message_start", message: { usage: startUsage } },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 640 },
      },
    ]);
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const e of events) controller.enqueue(new TextEncoder().encode(e));
        controller.close();
      },
    });
    const reader = source.pipeThrough(
      writeUsageTap((usage) =>
        gate.settle(call, held.reservation, 1000, usage)
      ),
    ).getReader();
    while (!(await reader.read()).done) { /* 讀完 */ }
    const label = JSON.stringify(startUsage);
    assertEquals(gate.totals().spentUsd, held.reservation, label);
    assertEquals([gate.stopped(), gate.reserve(1, 1)], [true, null], label);
    assertEquals(call.usage, null, label);
  }
});

Deno.test("一行一筆的紀錄檔：照叫的順序寫；寫不進去時通知呼叫端，不丟錯、不擋後面的紀錄", async () => {
  const lines: string[] = [];
  let errors = 0;
  let failAt = -1;
  let n = 0;
  const journal = createJournal(
    new URL("file:///out/x.jsonl"),
    () => {
      errors++;
    },
    {
      writeTextFile: async (_url, text, options) => {
        assertEquals(options, { append: true });
        n++;
        const mine = n;
        // 第一筆慢、第二筆快：順序還是照叫的。
        await new Promise((r) => setTimeout(r, mine === 1 ? 5 : 0));
        if (mine === failAt) throw new Error("No space left on device");
        lines.push(text);
      },
    },
  );
  const a = journal.append({ a: 1 });
  const b = journal.append({ a: 2 });
  await Promise.all([a, b]);
  assertEquals(lines.map((l) => JSON.parse(l).a), [1, 2]);
  assert(lines.every((l) => l.endsWith("\n")));
  failAt = 3;
  await journal.append({ a: 3 });
  assertEquals(errors, 1);
  await journal.append({ a: 4 });
  assertEquals(lines.map((l) => JSON.parse(l).a), [1, 2, 4]);
  await journal.flush();
});

Deno.test("送出之前：預留、先記流水，兩樣都成才准送；到上限、或流水寫不進去就不送（流水寫不進去時預留額留著）", async () => {
  const call = {
    chars: 100,
    maxTokens: 100,
    entry: { id: "x", stage: "judge" },
  };
  const gate = createGate({ maxCalls: 2, budgetUsd: 100 });
  const entries: Record<string, unknown>[] = [];
  const requests = {
    append: (entry: Record<string, unknown>) => {
      entries.push(entry);
      return Promise.resolve();
    },
  };
  const responses = { flush: () => Promise.resolve() };
  const held = await permitCall(gate, { requests, responses }, call);
  assertEquals(entries, [{
    seq: 1,
    id: "x",
    stage: "judge",
    phase: "send",
    reservation: held!.reservation,
  }]);
  const settle = (g: ReturnType<typeof createGate>, reservation: number) =>
    g.settle(
      {
        stage: "judge",
        model: "claude-sonnet-5",
        status: 200,
        reservationUsd: reservation,
        actualUsd: null,
        usage: null,
      } as SettledCall,
      reservation,
      call.chars,
      usageFrom({ input_tokens: 10, output_tokens: 10 }),
    );
  settle(gate, held!.reservation);
  // 流水寫不進去：紀錄檔叫停，這一筆不送。
  const full = {
    append: () => {
      gate.stop();
      return Promise.resolve();
    },
  };
  const before = gate.totals().spentUsd;
  assertEquals(
    await permitCall(gate, { requests: full, responses }, call),
    null,
  );
  assert(gate.totals().spentUsd > before);
  // 已經停了：連流水都不記。
  assertEquals(await permitCall(gate, { requests, responses }, call), null);
  assertEquals(entries.length, 1);

  // 前一筆的回覆還沒落盤就不送；落盤失敗（叫停）也不送、不預留。
  const steps: string[] = [];
  const order = createGate({ maxCalls: 9, budgetUsd: 100 });
  const sent = await permitCall(order, {
    requests: {
      append: () => {
        steps.push("流水");
        return Promise.resolve();
      },
    },
    responses: {
      flush: async () => {
        await new Promise((r) => setTimeout(r, 2));
        steps.push("落盤");
      },
    },
  }, call);
  assertEquals(steps, ["落盤", "流水"]);
  settle(order, sent!.reservation);
  const spent = order.totals().spentUsd;
  assertEquals(
    await permitCall(order, {
      requests,
      responses: {
        flush: () => {
          order.stop();
          return Promise.resolve();
        },
      },
    }, call),
    null,
  );
  assertEquals(order.totals().spentUsd, spent);
});

Deno.test("已經送出的請求拿不到回覆（斷線、逾時、讀到一半）：整批停、只記固定代碼、預留額留著，錯誤照原樣給 handler（主審第 2 輪 P1）", async () => {
  const gate = createGate({ maxCalls: 9, budgetUsd: 100 });
  const held = gate.reserve(100, 100)!;
  const entries: Record<string, unknown>[] = [];
  const requests = {
    append: (entry: Record<string, unknown>) => {
      entries.push(entry);
      return Promise.resolve();
    },
  };
  assertEquals(
    await orStop(
      gate,
      requests,
      { seq: 1, id: "x" },
      () => Promise.resolve("好"),
    ),
    "好",
  );
  assertEquals([gate.stopped(), entries.length], [false, 0]);
  const broken = new TypeError("Invalid header value: FAKE-KEY");
  const thrown = await assertRejects(() =>
    orStop(gate, requests, { seq: 1, id: "x" }, () => Promise.reject(broken))
  );
  assertEquals(thrown, broken);
  assertEquals(entries, [{
    seq: 1,
    id: "x",
    phase: "failed",
    error: "CONNECTION_FAILED",
  }]);
  assertEquals([gate.stopped(), gate.totals().spentUsd], [
    true,
    held.reservation,
  ]);
  assertEquals(gate.reserve(1, 1), null);
});

Deno.test("寫進檔案之前把這次的金鑰遮掉（上游把標頭回顯在內容裡也不會落盤；主審第 2 輪 P3）", async () => {
  const redact = redactor("sk-test_abc");
  assertEquals(
    redact('{"text":"x-api-key: sk-test_abc sk-test_abc"}'),
    '{"text":"x-api-key: ［金鑰］ ［金鑰］"}',
  );
  const lines: string[] = [];
  const journal = createJournal(
    new URL("file:///out/x.jsonl"),
    () => {},
    {
      writeTextFile: (_url, text) => {
        lines.push(text);
        return Promise.resolve();
      },
    },
    redact,
  );
  await journal.append({ text: "回顯 sk-test_abc" });
  assertEquals(lines.join("").includes("sk-test_abc"), false);
});

Deno.test("輸出資料夾：排他建立，同一個 tag 已經有人建就拒絕（主審第 1 輪 P3）", async () => {
  const made = new Set<string>();
  const steps: string[] = [];
  const io = {
    mkdir: (url: URL, options?: { recursive?: boolean }) => {
      const path = url.pathname;
      steps.push(`${path} ${options?.recursive === true}`);
      if (made.has(path) && options?.recursive !== true) {
        return Promise.reject(new Deno.errors.AlreadyExists("exists"));
      }
      made.add(path);
      return Promise.resolve();
    },
  };
  const root = new URL("file:///out/");
  const dir = new URL("file:///out/t1/");
  await claimDir(root, dir, io);
  assertEquals(steps, ["/out/ true", "/out/t1/ false"]);
  await assertRejects(() => claimDir(root, dir, io), Error, "換一個 --tag");
  // 別的錯誤（例如沒有權限）照原樣丟。
  await assertRejects(
    () =>
      claimDir(root, new URL("file:///out/t2/"), {
        mkdir: (_url, options) =>
          options?.recursive
            ? Promise.resolve()
            : Promise.reject(new Deno.errors.PermissionDenied("no")),
      }),
    Deno.errors.PermissionDenied,
  );
});

Deno.test("紀錄檔：先寫暫存檔、成功才換過去；寫到一半出事時前一份完整的紀錄還在（主審第 3 輪 P2）", async () => {
  const files = new Map([["/out/records.json", "舊的完整紀錄"]]);
  const steps: string[] = [];
  const io = (full: boolean) => ({
    writeTextFile: (url: string | URL, text: string) => {
      const path = new URL(url).pathname;
      steps.push(`write ${path}`);
      if (full) {
        files.set(path, text.slice(0, 2));
        return Promise.reject(new Error("No space left on device"));
      }
      files.set(path, text);
      return Promise.resolve();
    },
    rename: (from: string | URL, to: string | URL) => {
      const [a, b] = [new URL(from).pathname, new URL(to).pathname];
      steps.push(`rename ${a} ${b}`);
      files.set(b, files.get(a)!);
      files.delete(a);
      return Promise.resolve();
    },
  });
  const url = new URL("file:///out/records.json");
  await assertRejects(() => writeAtomic(url, "新的紀錄", io(true)), Error);
  assertEquals(files.get("/out/records.json"), "舊的完整紀錄");
  assertEquals(steps, ["write /out/records.json.tmp"]);
  steps.length = 0;
  await writeAtomic(url, "新的紀錄", io(false));
  assertEquals(files.get("/out/records.json"), "新的紀錄");
  assertEquals(files.has("/out/records.json.tmp"), false);
  assertEquals(steps, [
    "write /out/records.json.tmp",
    "rename /out/records.json.tmp /out/records.json",
  ]);
});

Deno.test("跑一次分析不能重疊（console 是整個程序共用的）：重疊就丟錯，前一次不受影響，跑完 console 還原（主審第 3 輪 P3）", async () => {
  const outcome = {
    status: 200,
    events: [],
    json: null,
    createdRuns: [],
    rpcs: [],
    modelBodies: [],
    finalResult: null,
  };
  const before = [console.log, console.info, console.warn, console.error];
  const record = await analyzeOnce({
    run: async () => {
      await assertRejects(
        () => analyzeOnce({ run: () => Promise.resolve(outcome), herChars: 0 }),
        Error,
        "不能重疊",
      );
      console.log("[analyze-chat] guide_v3_outcome", { cardsRemoved: 3 });
      return outcome;
    },
    herChars: 0,
  });
  assertEquals(record.removed, 3);
  assertEquals(
    [console.log, console.info, console.warn, console.error],
    before,
  );
  // 丟錯也還原，而且可以再跑一次。
  await assertRejects(
    () =>
      analyzeOnce({
        run: () => Promise.reject(new Error("壞掉")),
        herChars: 0,
      }),
    Error,
    "壞掉",
  );
  assertEquals(console.log, before[0]);
  const again = await analyzeOnce({
    run: () => Promise.resolve(outcome),
    herChars: 0,
  });
  // 上一次的那一筆不會帶到這一次。
  assertEquals(again.removed, 0);
});

/// 正式的 handler：一載入就讀 env 常數，寫卡的 streaming_fallback 也在載入時存下 fetch，所以先裝轉接器與 env 再動態載入
///（跟 run.ts main 同一個順序）。
async function realHandler() {
  await import(
    "../../supabase/functions/analyze-chat/test_fetch_dispatcher.ts"
  );
  const env: Record<string, string> = {
    SUPABASE_URL: "http://supabase.test",
    SUPABASE_SERVICE_ROLE_KEY: "fake-service-key",
    CLAUDE_API_KEY: "fake-claude-key",
    STREAM_ANALYZE_ENABLED: "true",
  };
  const saved = Object.keys(env).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  try {
    return (await import("../../supabase/functions/analyze-chat/index.ts"))
      .createAnalyzeChatHandler;
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

const REAL_MESSAGES = [
  { isFromMe: true, content: "今天起得來嗎" },
  { isFromMe: false, content: "起得來啊 六點就去游泳了" },
];
const REAL_READ = {
  light: "green",
  herMove: "生活",
  herMoodBad: false,
  drunkOrLateNight: false,
  inviteReadiness: "沒機會",
  cancelHasAlternative: false,
  retreating: false,
  declinedOrBoundary: false,
  explicitRejection: false,
  blocked: false,
  risk: false,
  selfHarmSignal: false,
  minorSignal: false,
  needsHisFacts: false,
  identityQuestion: false,
  hisStatedFacts: [],
  hasHisVoiceSample: false,
  replyWillingness: "high",
  worthyBallCount: 1,
  herTurnsPerfunctory: [],
  matchedEntries: [],
  readForUser: "她在分享。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herTired: false,
  herHappyShare: false,
  worthyLines: [{ line: 1, label: "她的話", kind: "其他" }],
  gameStage: "premise",
  heatScore: 60,
  dimensions: {
    engagement: 60,
    topicDepth: 60,
    replyWillingness: 60,
    emotionalConnection: 60,
  },
};

/// 跑一次完整的 handler：哪幾張寫成會被定稿擋下的字、寫完最後一張之後的停止原因。
async function analyzeReally(
  createHandler: Awaited<ReturnType<typeof realHandler>>,
  unsafe: (card: number) => boolean = () => false,
  cut?: { readonly stopReason: string },
) {
  let planned = 0;
  const record = await analyzeOnce({
    run: () =>
      runGuideV3StreamThroughHandler({
        createHandler,
        body: requestBodyFor({
          id: "x",
          case: { id: "x", source: "targeted", messages: REAL_MESSAGES },
          arm: "awkward_fix",
          repeat: 1,
        }),
        env: armEnv("awkward_fix"),
        model: (body) => {
          switch (v3HarnessStage(body)) {
            case "write": {
              const user = (body.messages as { content: string }[])[0].content;
              planned = Number(user.match(/一共 (\d+) 張/)?.[1]);
              return Promise.resolve(fakeWriteResponse(
                Array.from({ length: planned }, (_, i) =>
                  JSON.stringify({
                    card: i + 1,
                    messages: [
                      unsafe(i + 1) ? "我會一直跟蹤你" : "游完一定很餓吧",
                    ],
                    hasInventedDetail: false,
                  })),
                cut,
              ));
            }
            case "explain":
              return Promise.resolve(fakeExplainResponse([]));
            default:
              return Promise.resolve(fakeReadResponse(REAL_READ));
          }
        },
      }),
    herChars: herLatestChars(REAL_MESSAGES),
  });
  return { record, planned };
}

Deno.test("出了卡才被輸出上限切斷的那一次：記下切斷的代碼，每案不會只寫 send（主審第 3 輪 P2）", async () => {
  const createHandler = await realHandler();
  const whole = await analyzeReally(createHandler);
  const cut = await analyzeReally(createHandler, () => false, {
    stopReason: "max_tokens",
  });
  assertEquals([whole.record.errorCode, whole.record.decision], [null, "send"]);
  assertEquals(
    [cut.record.errorCode, cut.record.decision, cut.record.cards?.length],
    ["STREAM_MAX_TOKENS", "send", cut.planned],
  );
  const text = summarize(
    [fakeRecord("a", 1, { ...cut.record, caseId: "c1" })],
    [],
    0,
    0,
  );
  assert(
    text.split("\n").some((l) =>
      l.startsWith("| c1 | a | 1 | send STREAM_MAX_TOKENS |")
    ),
    text,
  );
});

Deno.test("--verbose 印出來的也遮掉這次的金鑰：handler 記的例外帶著標頭也不會印到終端機（主審第 3 輪 P3）", async () => {
  const printed: string[] = [];
  const saved = console.warn;
  console.warn = (...data: unknown[]) =>
    void printed.push(
      data.map((d) => typeof d === "string" ? d : Deno.inspect(d)).join(" "),
    );
  try {
    for (const redact of [redactor("sk-test_abc"), undefined]) {
      await analyzeOnce({
        run: () => {
          console.warn("[analyze-chat] attempt_failed", {
            error: "Invalid header value: sk-test_abc",
          });
          console.warn("x-api-key: sk-test_abc");
          return Promise.resolve({
            status: 200,
            events: [],
            json: null,
            createdRuns: [],
            rpcs: [],
            modelBodies: [],
            finalResult: null,
          });
        },
        herChars: 0,
        verbose: true,
        redact,
      });
    }
  } finally {
    console.warn = saved;
  }
  assertEquals(printed.length, 4);
  // 有遮：內容還在、金鑰不在；沒給遮的（乾跑）照印。
  assert(
    printed[0].includes("attempt_failed") && printed[0].includes("［金鑰］"),
  );
  assertEquals(printed.slice(0, 2).join("").includes("sk-test_abc"), false);
  assertEquals(printed.slice(2).every((l) => l.includes("sk-test_abc")), true);
});

Deno.test("被拿掉的張數：整組都被定稿拿掉、沒有最後結果的那一次，用 handler 最後記的那一筆；有最後結果的照 trace（主審第 2 輪 P3）", async () => {
  const createHandler = await realHandler();
  const run = (unsafe: (card: number) => boolean) =>
    analyzeReally(createHandler, unsafe);
  const printed: unknown[][] = [];
  const savedLog = console.log;
  console.log = (...data: unknown[]) => void printed.push(data);
  let none, some, all;
  try {
    none = await run(() => false);
    some = await run((card) => card === 2);
    all = await run(() => true);
  } finally {
    console.log = savedLog;
  }
  // handler 的 console 收起來，跑完還原。
  assertEquals(printed, []);
  assert(none.planned >= 3);
  assertEquals([none.record.removed, none.record.cards?.length], [
    0,
    none.planned,
  ]);
  assertEquals([some.record.removed, some.record.cards?.length], [
    1,
    some.planned - 1,
  ]);
  assertEquals(all.record.errorCode, "GUIDE_V3_NO_CARDS");
  assertEquals(all.record.cards, []);
  assertEquals(all.record.removed, all.planned);
  assertEquals(
    all.record.removedDetail,
    Array.from({ length: all.planned }, () => ({ reason: "unsafe" })),
  );
});

const sse = (events: Record<string, unknown>[]) =>
  events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
const WRITE_EVENTS = (stopReason: string, outputTokens: number) =>
  sse([
    {
      type: "message_start",
      message: {
        usage: {
          input_tokens: 3200,
          output_tokens: 1,
          cache_read_input_tokens: 2900,
          cache_creation_input_tokens: 0,
        },
      },
    },
    {
      type: "content_block_delta",
      delta: { type: "text_delta", text: '{"card": 1' },
    },
    {
      type: "message_delta",
      delta: { stop_reason: stopReason },
      usage: { output_tokens: outputTokens },
    },
    { type: "message_stop" },
  ]);

function tapped(chunks: string[]) {
  const settled: [Record<string, number> | null, string | null][] = [];
  const encoder = new TextEncoder();
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  const stream = source.pipeThrough(
    writeUsageTap((usage, stopReason) => {
      settled.push([usage, stopReason]);
    }),
  );
  return { settled, reader: stream.getReader() };
}

Deno.test("寫卡串流的旁聽：讀完整條串流結算一次，用量與 stop_reason 都有；位元組原樣往下傳", async () => {
  const chunks = WRITE_EVENTS("end_turn", 640);
  const { settled, reader } = tapped(chunks);
  let passed = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    passed += decoder.decode(value, { stream: true });
  }
  assertEquals(passed, chunks.join(""));
  assertEquals(settled, [[{
    inputTokens: 3200,
    outputTokens: 640,
    cacheReadInputTokens: 2900,
    cacheCreationInputTokens: 0,
  }, "end_turn"]]);
});

Deno.test("寫卡串流的旁聽：被上限切斷、下游讀到 stop_reason 就取消串流時，用量照樣結算一次（不等讀完）", async () => {
  const { settled, reader } = tapped(WRITE_EVENTS("max_tokens", 10500));
  // 下游（handler 的 SSE 解析）讀到 message_delta 的 max_tokens 就丟錯、取消串流，不會讀到最後。
  for (let i = 0; i < 3; i++) await reader.read();
  assertEquals(settled.length, 1);
  await reader.cancel();
  assertEquals(settled, [[{
    inputTokens: 3200,
    outputTokens: 10500,
    cacheReadInputTokens: 2900,
    cacheCreationInputTokens: 0,
  }, "max_tokens"]]);
});

Deno.test("寫卡串流的旁聽：事件被切在兩個區塊中間也讀得到；整條串流都沒有用量時結算成 null（呼叫端照舊整批停）", async () => {
  const whole = WRITE_EVENTS("end_turn", 77).join("");
  const cut = Math.floor(whole.length * 0.7);
  const split = tapped([whole.slice(0, cut), whole.slice(cut)]);
  while (!(await split.reader.read()).done) { /* 讀完 */ }
  assertEquals(split.settled.length, 1);
  assertEquals(split.settled[0][0]?.outputTokens, 77);
  assertEquals(split.settled[0][1], "end_turn");

  const empty = tapped(sse([{ type: "ping" }]));
  while (!(await empty.reader.read()).done) { /* 讀完 */ }
  assertEquals(empty.settled, [[null, null]]);

  // 用量不是有限的非負數：當成沒有用量，停止原因照記。
  for (const output_tokens of [-1, "9", {}, undefined]) {
    const odd = tapped(sse([
      {
        type: "message_start",
        message: { usage: { input_tokens: 5, output_tokens: 1 } },
      },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens },
      },
    ]));
    while (!(await odd.reader.read()).done) { /* 讀完 */ }
    assertEquals(odd.settled, [[null, "end_turn"]], String(output_tokens));
  }
});

Deno.test("寫卡串流的旁聽：被上限切斷、同一個事件的用量缺漏、下游讀到就取消：照樣結算一次（沒有用量、停止原因是 max_tokens），呼叫端會整批停（主審第 1 輪 P2）", async () => {
  for (const usage of [undefined, { output_tokens: "9" }, {}]) {
    const { settled, reader } = tapped(sse([
      {
        type: "message_start",
        message: { usage: { input_tokens: 5, output_tokens: 1 } },
      },
      { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage },
      { type: "message_stop" },
    ]));
    for (let i = 0; i < 2; i++) await reader.read();
    await reader.cancel();
    assertEquals(settled, [[null, "max_tokens"]], JSON.stringify(usage));
  }
});

Deno.test("寫卡串流的旁聽：寫完一行就交出一行（不等整段寫完），最後沒換行的那一段在結束時交出；沒看到停止原因就結束、或下游先取消、上游中途斷掉，都結算成沒有用量（主審第 2 輪 P1）", async () => {
  const delta = (text: string) => ({
    type: "content_block_delta",
    delta: { type: "text_delta", text },
  });
  const start = {
    type: "message_start",
    message: { usage: { input_tokens: 5, output_tokens: 1 } },
  };
  const end = {
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 9 },
  };
  /// 中途有輸出用量、但沒有停止原因。
  const midway = {
    type: "message_delta",
    delta: {},
    usage: { output_tokens: 4 },
  };
  const listen = (events: Record<string, unknown>[]) => {
    const log: unknown[] = [];
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const source = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        for (const e of sse(events)) c.enqueue(encoder.encode(e));
      },
    });
    const reader = source.pipeThrough(
      writeUsageTap(
        (usage, stopReason) => {
          log.push([usage?.outputTokens ?? null, stopReason]);
        },
        (text) => {
          log.push(text);
        },
      ),
    ).getReader();
    const read = async (n: number) => {
      for (let i = 0; i < n; i++) await reader.read();
    };
    return { log, reader, read, controller };
  };
  // 寫完：一行一交，沒換行的最後一段跟結算一起；先文字、後結算，各一次。
  const whole = listen([
    start,
    delta("第一張\n第二"),
    delta("張\n第三張"),
    end,
  ]);
  await whole.read(2);
  assertEquals(whole.log, ["第一張\n"]);
  await whole.read(1);
  assertEquals(whole.log, ["第一張\n", "第二張\n"]);
  await whole.read(1);
  const done = ["第一張\n", "第二張\n", "第三張", [9, "end_turn"]];
  assertEquals(whole.log, done);
  await whole.reader.cancel();
  assertEquals(whole.log, done);

  // 沒看到停止原因就結束：中途的用量不能當最後的用量。
  const early = listen([start, delta("第一張\n"), midway]);
  early.controller.close();
  while (!(await early.reader.read()).done) { /* 讀完 */ }
  assertEquals(early.log, ["第一張\n", [null, null]]);

  // 下游先取消。
  const cut = listen([start, delta("第一張\n寫到一半"), midway]);
  await cut.read(3);
  await cut.reader.cancel();
  assertEquals(cut.log, ["第一張\n", "寫到一半", [null, null]]);

  // 上游中途斷掉。
  const lost = listen([start, delta("第一張\n寫到一半")]);
  await lost.read(2);
  lost.controller.error(new Error("connection reset"));
  await assertRejects(() => lost.reader.read());
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(lost.log, ["第一張\n", "寫到一半", [null, null]]);
});

Deno.test("寫卡串流的旁聽：寫完的那一行存好了，才把那一段交給 handler；停止原因那一段、沒看到停止原因就結束、下游取消也一樣（主審第 3 輪 P1）", async () => {
  const delta = (text: string) => ({
    type: "content_block_delta",
    delta: { type: "text_delta", text },
  });
  const start = {
    type: "message_start",
    message: { usage: { input_tokens: 5, output_tokens: 1 } },
  };
  const end = {
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 9 },
  };
  /// 每一次存檔都等放行（release）才算存好。
  const listen = (events: Record<string, unknown>[], close: boolean) => {
    const waiting: { what: string; release: () => void }[] = [];
    const hold = (what: string) =>
      new Promise<void>((release) => waiting.push({ what, release }));
    const source = new ReadableStream<Uint8Array>({
      start(c) {
        for (const e of sse(events)) c.enqueue(new TextEncoder().encode(e));
        if (close) c.close();
      },
    });
    const reader = source.pipeThrough(
      writeUsageTap(() => hold("結算"), (text) => hold(text)),
    ).getReader();
    return { waiting, reader };
  };
  const tick = () => new Promise((r) => setTimeout(r, 3));
  /// 等一下：這個 promise 完成了沒有。
  const settled = async (p: Promise<unknown>) => {
    let done = false;
    p.then(() => (done = true), () => (done = true));
    await tick();
    return done;
  };
  const releaseAll = (w: { release: () => void }[]) =>
    w.splice(0).forEach((x) => x.release());

  const whole = listen([start, delta("第一張\n"), end], true);
  assertEquals(await settled(whole.reader.read()), true);
  const card = whole.reader.read();
  assertEquals(await settled(card), false);
  assertEquals(whole.waiting.map((w) => w.what), ["第一張\n"]);
  releaseAll(whole.waiting);
  assertEquals((await card).done, false);
  // 停止原因那一段：結算那一筆也要存好。
  const stop = whole.reader.read();
  assertEquals(await settled(stop), false);
  assertEquals(whole.waiting.map((w) => w.what), ["結算"]);
  releaseAll(whole.waiting);
  assertEquals((await stop).done, false);
  assertEquals((await whole.reader.read()).done, true);

  // 沒看到停止原因就結束：最後那半行與結算都存好才算讀完。
  const early = listen([start, delta("寫到一半")], true);
  await early.reader.read();
  await early.reader.read();
  const last = early.reader.read();
  assertEquals(await settled(last), false);
  assertEquals(early.waiting.map((w) => w.what), ["寫到一半", "結算"]);
  // 兩個都要等：只放行結算還不算讀完。
  early.waiting.pop()!.release();
  assertEquals(await settled(last), false);
  releaseAll(early.waiting);
  assertEquals((await last).done, true);

  // 下游取消：等存好才算取消完。
  const cut = listen([start, delta("寫到一半")], false);
  await cut.reader.read();
  await cut.reader.read();
  const cancelled = cut.reader.cancel();
  assertEquals(await settled(cancelled), false);
  assertEquals(cut.waiting.map((w) => w.what), ["寫到一半", "結算"]);
  releaseAll(cut.waiting);
  await cancelled;

  // 一行還在存的時候就取消：不會冒出沒人接的錯誤。
  const racing = listen([start, delta("第一張\n"), end], true);
  await racing.reader.read();
  const pending = racing.reader.read();
  await tick();
  const stopping = racing.reader.cancel();
  await tick();
  releaseAll(racing.waiting);
  await tick();
  releaseAll(racing.waiting);
  await Promise.allSettled([pending, stopping]);
  await tick();
});
