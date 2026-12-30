// bakeoff 工具自測（零外部 API 呼叫）：驗證工具對 production 管線的保真度，
// 不驗模型行為。fake ModelCaller 記錄每一次呼叫，斷言呼叫形狀與順序。
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  BAKEOFF_MEMORY_SUMMARY,
  BAKEOFF_MOMENT_BODY,
  buildBakeoffContextFixture,
  parseArgs,
  runOneSession,
} from "./bakeoff.ts";
import { resolvePracticeProfile } from "../../supabase/functions/practice-chat/practice_persona.ts";
import { taipeiNowLabel } from "../../supabase/functions/practice-chat/time_context.ts";
import { SCRIPTS } from "./scripts.ts";

interface RecordedCall {
  kind: "chat" | "classify" | "debrief";
  promptText: string;
}

const DEFAULT_CLASSIFICATION = {
  connection: "neutral",
  impact: "minor",
  testHandling: "none",
  boundary: "safe",
  partnerMood: "amused",
  moodConfidence: 1,
  innerThought: "她覺得這個人還算有趣",
};

// jsonMode + maxTokens 區分三種呼叫（與 bakeoff 常數同值：classify 450、debrief 800）。
// classifyResponses 依 classify 次序覆寫回傳（測逐輪累積用）；不足時用預設。
function makeFakeCaller(
  calls: RecordedCall[],
  classifyResponses: Record<string, unknown>[] = [],
) {
  return (args: {
    messages: { role: string; content: string }[];
    maxTokens: number;
    jsonMode?: boolean;
  }): Promise<string> => {
    const promptText = args.messages.map((m) => m.content).join("\n");
    if (!args.jsonMode) {
      calls.push({ kind: "chat", promptText });
      return Promise.resolve(
        `回覆${calls.filter((c) => c.kind === "chat").length}號`,
      );
    }
    if (args.maxTokens === 450) {
      const index = calls.filter((c) => c.kind === "classify").length;
      calls.push({ kind: "classify", promptText });
      return Promise.resolve(
        JSON.stringify(classifyResponses[index] ?? DEFAULT_CLASSIFICATION),
      );
    }
    calls.push({ kind: "debrief", promptText });
    // 故意回不完整卡：debrief 失敗是 fail-open（記 debriefError，不中斷整場）。
    return Promise.resolve("{}");
  };
}

async function runFake(
  contextMode: "minimal" | "full",
  opts: {
    difficulty?: "easy" | "normal" | "challenge";
    classifyResponses?: Record<string, unknown>[];
  } = {},
) {
  const calls: RecordedCall[] = [];
  const record = await runOneSession({
    callModel: makeFakeCaller(calls, opts.classifyResponses ?? []),
    difficulty: opts.difficulty ?? "challenge",
    scriptId: "low_signal_polite",
    runIndex: 1,
    profileId: "practice_girl_001",
    contextMode,
  });
  return { calls, record };
}

Deno.test("分類器在取得回覆之後呼叫，且看得到剛生成的女孩回覆", async () => {
  const { calls } = await runFake("minimal");
  const rounds = SCRIPTS.low_signal_polite.length;
  // 每輪嚴格 chat → classify 交錯，最後一筆是 debrief。
  for (let i = 0; i < rounds; i++) {
    assertEquals(calls[i * 2].kind, "chat");
    assertEquals(calls[i * 2 + 1].kind, "classify");
    // 分類 prompt 內含同一輪剛生成的回覆（assistantReply 有傳）。
    assert(
      calls[i * 2 + 1].promptText.includes(`回覆${i + 1}號`),
      `round ${i + 1} 分類器看不到該輪回覆`,
    );
  }
  assertEquals(calls.at(-1)?.kind, "debrief");
});

Deno.test("partner state 逐輪累積（低信心輪沿用前輪 mood/innerThought），並回灌 prompt", async () => {
  // 第 1 輪高信心 amused；第 2 輪低信心＋空 innerThought——
  // applyPartnerStateUpdate 應沿用第 1 輪狀態（累積），不是被第 2 輪覆蓋。
  const { calls, record } = await runFake("minimal", {
    classifyResponses: [
      { ...DEFAULT_CLASSIFICATION, innerThought: "第一輪：她覺得有趣" },
      {
        ...DEFAULT_CLASSIFICATION,
        partnerMood: "neutral",
        moodConfidence: 0,
        innerThought: "",
      },
    ],
  });
  // 第一輪 chat prompt 尚無 partner state；第二輪起帶第一輪結果。
  assert(!calls[0].promptText.includes("mood: amused"));
  assert(calls[2].promptText.includes("mood: amused"));
  assert(calls[2].promptText.includes("第一輪：她覺得有趣"));
  // 第三輪 chat prompt（calls[4]）＝第二輪低信心後仍是累積下來的第一輪狀態。
  assert(calls[4].promptText.includes("mood: amused"), "低信心輪不得洗掉 mood");
  assert(
    calls[4].promptText.includes("第一輪：她覺得有趣"),
    "空 innerThought 不得洗掉前輪想法",
  );
  assertEquals(record.turns[0].partnerMood, "amused");
  assertEquals(record.turns[1].partnerMood, "amused");
});

Deno.test("full context 逐區塊注入 chat prompt；minimal 全數不注入", async () => {
  const full = await runFake("full");
  const minimal = await runFake("minimal");
  const fullPrompt = full.calls[0].promptText;
  const minimalPrompt = minimal.calls[0].promptText;
  const fixture = buildBakeoffContextFixture(
    resolvePracticeProfile({
      difficulty: "challenge",
      profileId: "practice_girl_001",
    }),
  );
  // 五個 production 區塊逐一斷言（mutation-test 等級：少注入任一塊就會紅）。
  const blocks: [string, string][] = [
    ["記憶摘要", BAKEOFF_MEMORY_SUMMARY],
    ["朋友圈貼文", BAKEOFF_MOMENT_BODY],
    ["生活情境", fixture.sceneContext.statusLine],
    ["認識管道", fixture.acquaintanceOrigin.sharedFact],
    ["台北時間", taipeiNowLabel(fixture.timeContext)],
  ];
  for (const [name, text] of blocks) {
    assert(text.length > 0, `${name} fixture 內容為空，斷言無效`);
    assert(fullPrompt.includes(text), `full chat prompt 缺${name}`);
    assert(!minimalPrompt.includes(text), `minimal chat prompt 不該有${name}`);
  }
  assertEquals(full.record.contextMode, "full");
  assert(
    full.record.turns[0].promptChars > minimal.record.turns[0].promptChars,
  );
});

Deno.test("debrief prompt：full 帶記憶／情境／管道／時間，但不帶朋友圈；minimal 全數排除", async () => {
  const full = await runFake("full");
  const minimal = await runFake("minimal");
  const debriefPrompt = full.calls.find((c) => c.kind === "debrief")!
    .promptText;
  const minimalDebrief = minimal.calls.find((c) => c.kind === "debrief")!
    .promptText;
  const fixture = buildBakeoffContextFixture(
    resolvePracticeProfile({
      difficulty: "challenge",
      profileId: "practice_girl_001",
    }),
  );
  const blocks: [string, string][] = [
    ["記憶摘要", BAKEOFF_MEMORY_SUMMARY],
    ["生活情境", fixture.sceneContext.statusLine],
    ["台北時間", taipeiNowLabel(fixture.timeContext)],
  ];
  for (const [name, text] of blocks) {
    assert(debriefPrompt.includes(text), `full debrief 缺${name}`);
    assert(!minimalDebrief.includes(text), `minimal debrief 不該有${name}`);
  }
  const hasOrigin = (prompt: string) =>
    prompt.includes(fixture.acquaintanceOrigin.sharedFact) ||
    prompt.includes(fixture.acquaintanceOrigin.debriefStandard);
  assert(hasOrigin(debriefPrompt), "full debrief 缺認識管道");
  assert(!hasOrigin(minimalDebrief), "minimal debrief 不該有認識管道");
  assert(
    !debriefPrompt.includes(BAKEOFF_MOMENT_BODY),
    "debrief 不該帶朋友圈貼文（production 形狀）",
  );
});

Deno.test("同一 fixture 三難度共用：fixture 內容與難度無關", () => {
  const fixtures = (["easy", "normal", "challenge"] as const).map(
    (difficulty) =>
      JSON.stringify(buildBakeoffContextFixture(
        resolvePracticeProfile({
          difficulty,
          profileId: "practice_girl_001",
        }),
      )),
  );
  assertEquals(fixtures[0], fixtures[1]);
  assertEquals(fixtures[1], fixtures[2]);
});

Deno.test("debrief 失敗 fail-open：整場保留、記 debriefError", async () => {
  const { record } = await runFake("minimal");
  assertEquals(record.debrief, null);
  assertNotEquals(record.debriefError, undefined);
  assertEquals(record.turns.length, SCRIPTS.low_signal_polite.length);
});

Deno.test("新手獎勵閘門接進 bakeoff：challenge neutral 輪夾 0 並記 challengeGateApplied", async () => {
  // 預設分類全是 neutral（無 caught／passed 證據）→ challenge 每輪都該被夾。
  const challenge = await runFake("minimal");
  assert(challenge.record.turns.length > 0);
  for (const turn of challenge.record.turns) {
    assertEquals(turn.challengeGateApplied, true);
    assertEquals(turn.heatDelta, 0);
    assertEquals(turn.familiarityDelta, 0);
  }

  // 有正向證據（caught）的輪不夾：challengeGateApplied false、正分保留。
  const caught = await runFake("minimal", {
    classifyResponses: [{ ...DEFAULT_CLASSIFICATION, connection: "caught" }],
  });
  assertEquals(caught.record.turns[0].challengeGateApplied, false);
  assert((caught.record.turns[0].heatDelta ?? 0) > 0);

  // PR #88 A：normal 也套閘門，neutral 輪一樣夾 0。
  const normal = await runFake("minimal", { difficulty: "normal" });
  for (const turn of normal.record.turns) {
    assertEquals(turn.challengeGateApplied, true);
    assertEquals(turn.heatDelta, 0);
    assertEquals(turn.familiarityDelta, 0);
  }

  // 2026-11 起 easy 也套閘門、不再看熱度（取代 PR #88 的 easy ≤40 例外）：
  // neutral 輪跟 normal 一樣夾 0（handler 同一支 beginnerRewardGateActive）。
  const easy = await runFake("minimal", { difficulty: "easy" });
  for (const turn of easy.record.turns) {
    assertEquals(turn.challengeGateApplied, true);
    assertEquals(turn.heatDelta, 0);
    assertEquals(turn.familiarityDelta, 0);
  }
});

Deno.test("standard 模式：chat prompt 不帶分數區塊，分類僅作量測、不回灌 prompt", async () => {
  const calls: RecordedCall[] = [];
  const record = await runOneSession({
    callModel: makeFakeCaller(calls, [
      { ...DEFAULT_CLASSIFICATION, partnerMood: "guarded" },
    ]),
    difficulty: "normal",
    scriptId: "low_signal_polite",
    runIndex: 1,
    profileId: "practice_girl_001",
    contextMode: "minimal",
    practiceMode: "standard",
  });
  for (const call of calls.filter((c) => c.kind === "chat")) {
    // production standard 不帶 practiceMode／分數：不得出現溫度或分數區塊
    assertEquals(call.promptText.includes("她的投入度"), false);
    // standard 有自己的無分數 invite 區塊（production 同款）
    assertEquals(
      call.promptText.includes("relationshipScore: unavailable"),
      true,
    );
    // 分類器輸出（partner state）不得回灌 standard prompt
    assertEquals(call.promptText.includes("partnerState(hidden"), false);
  }
  // 分數欄位一律 null；classification 仍記錄（量測用）
  for (const turn of record.turns) {
    assertEquals(turn.temperatureAfter, null);
    assertEquals(turn.heatDelta, null);
    assertEquals(typeof turn.classification.connection, "string");
  }
  assertEquals(record.finalTemperature, null);
});

Deno.test("game 模式：chat prompt 帶 gameMode 區塊，gameState 逐輪演進、分數走 game delta", async () => {
  const calls: RecordedCall[] = [];
  const record = await runOneSession({
    callModel: makeFakeCaller(calls),
    difficulty: "normal",
    scriptId: "low_signal_polite",
    runIndex: 1,
    profileId: "practice_girl_001",
    contextMode: "minimal",
    practiceMode: "game",
  });
  const chatCalls = calls.filter((c) => c.kind === "chat");
  for (const call of chatCalls) {
    assertEquals(call.promptText.includes("gameMode(hidden guidance)"), true);
  }
  // 第 2 輪起 prompt 帶上一輪演進出的 game ledger 證據（buildNextGameState 回灌）
  assert(
    chatCalls[1].promptText.includes("gameLedger") ||
      chatCalls[1].promptText.includes("turnCount"),
    "第 2 輪 chat prompt 未見 game ledger 演進證據",
  );
  // game 有分數（走 applyGameLearningDelta），欄位不為 null
  assertEquals(typeof record.finalTemperature, "number");
  for (const turn of record.turns) {
    assertEquals(typeof turn.heatDelta, "number");
    assertEquals(turn.challengeGateApplied, null);
  }
});

// 以下兩條都用假的模型（上面的 makeFakeCaller），不連網、不花錢。
Deno.test("--heatScoring：預設關，跟沒有這個選項一樣；開著時加分照開關的規則、溫度不會跑得比較快", async () => {
  assertEquals(parseArgs([]).heatScoring, false);
  assertEquals(parseArgs(["--heatScoring=off"]).heatScoring, false);
  assertEquals(parseArgs(["--heatScoring=on"]).heatScoring, true);
  assertThrows(
    () => parseArgs(["--heatScoring=yes"]),
    Error,
    "bakeoff_invalid_heat_scoring",
  );
  const ends: Record<string, (number | null)[]> = {};
  for (const practiceMode of ["beginner", "game"] as const) {
    const run = (heatScoring?: boolean) =>
      runOneSession({
        callModel: makeFakeCaller(
          [],
          Array(20).fill({
            ...DEFAULT_CLASSIFICATION,
            connection: "caught",
            impact: "strong",
          }),
        ),
        difficulty: "easy",
        scriptId: "high_quality",
        runIndex: 1,
        profileId: "practice_girl_004",
        contextMode: "minimal",
        practiceMode,
        heatScoring,
      });
    const off = await run(), explicit = await run(false), on = await run(true);
    assertEquals(explicit, off);
    assert(on.finalTemperature !== null && off.finalTemperature !== null);
    assert(
      on.finalTemperature < off.finalTemperature,
      `${practiceMode} ${on.finalTemperature} ${off.finalTemperature}`,
    );
    for (const [i, turn] of on.turns.entries()) {
      assert((turn.heatDelta ?? 0) >= 0);
      // 每一句都不會比今天加得多。
      assert((turn.heatDelta ?? 0) <= (off.turns[i].heatDelta ?? 0));
    }
    // Game 的熟悉度也打折。
    if (practiceMode === "game") {
      assert(on.finalFamiliarity! < off.finalFamiliarity!);
    }
    ends[practiceMode] = [off.finalTemperature, on.finalTemperature];
  }
  // 一般模式沒有分數：帶了選項也一樣。
  const standard = (heatScoring?: boolean) =>
    runOneSession({
      callModel: makeFakeCaller([]),
      difficulty: "easy",
      scriptId: "high_quality",
      runIndex: 1,
      profileId: "practice_girl_004",
      contextMode: "minimal",
      practiceMode: "standard",
      heatScoring,
      scorePremiseGate: heatScoring,
    });
  assertEquals(await standard(true), await standard());
  console.log(
    "[bakeoff_test] 六句都接得很好，結束時的溫度（今天／開著）",
    ends,
  );
});

Deno.test("--scorePremiseGate：預設關，跟原本一樣；開著時判斷器多問兩題，她還在防備就不加分，她放鬆了才加", async () => {
  assertEquals(parseArgs([]).scorePremiseGate, false);
  assertEquals(parseArgs(["--scorePremiseGate=on"]).scorePremiseGate, true);
  assertThrows(
    () => parseArgs(["--scorePremiseGate=yes"]),
    Error,
    "bakeoff_invalid_score_premise_gate",
  );
  const PREMISE = { herTestBeforeUser: false, overallWarmth: "warm" };
  const slip = { connection: "missed", impact: "strong" };
  const caught = { connection: "caught", impact: "strong" };
  for (const practiceMode of ["beginner", "game"] as const) {
    const run = async (
      scorePremiseGate: boolean | undefined,
      partnerMood: string,
      extra: Record<string, unknown> = {},
    ) => {
      const calls: Parameters<typeof makeFakeCaller>[0] = [];
      const record = await runOneSession({
        callModel: makeFakeCaller(
          calls,
          [slip, ...Array(19).fill(caught)].map((judged) => ({
            ...DEFAULT_CLASSIFICATION,
            ...judged,
            partnerMood,
            moodConfidence: 0.9,
            ...extra,
          })),
        ),
        difficulty: "easy",
        scriptId: "high_quality",
        runIndex: 1,
        profileId: "practice_girl_004",
        contextMode: "minimal",
        practiceMode,
        heatScoring: true,
        scorePremiseGate,
      });
      return {
        record,
        asked: calls.some((c) => c.promptText.includes("herTestBeforeUser")),
        gains: record.turns.map((t) => t.heatDelta ?? 0),
      };
    };
    const off = await run(undefined, "guarded");
    assertEquals(await run(false, "guarded"), off);
    assertEquals(off.asked, false);
    assert(off.gains.some((d) => d > 0));
    const on = await run(true, "guarded", PREMISE);
    assertEquals(on.asked, true);
    assert(on.gains[0] < 0 && on.gains.slice(1).every((d) => d === 0));
    // 她放鬆了：第一句失誤照扣，下一句照加（這一場還在 40 度以下，不打折，加的不比扣的少）。
    const eased = await run(true, "neutral", PREMISE);
    assert(eased.gains[0] < 0 && eased.gains[1] >= -eased.gains[0]);
  }
});
