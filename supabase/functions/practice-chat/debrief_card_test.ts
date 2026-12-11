// 教練拆解卡解析測試。
// 跑法：deno test supabase/functions/practice-chat/debrief_card_test.ts

import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { quotedTermIsIncitement } from "./visible_text_guard.ts";
import { toTraditionalChinese } from "../_shared/traditional_chinese.ts";
import { DAILY_SENTENCES } from "../_shared/crude_offense_test_sentences.ts";
import {
  DEBRIEF_TOOL_SCHEMA,
  DEBRIEF_TOOL_SCHEMA_GAME,
  debriefToolSchemaFor,
  parseDebriefCard,
  repairFlattenedGameBreakdown,
  salvageDebriefCandidate,
} from "./debrief_card.ts";

const valid = JSON.stringify({
  summary: "整體有來有往，後段她有點冷掉",
  strengths: ["開場自然不油", "有接住她的話題"],
  watchouts: ["問句太密像查戶口", "可以多分享自己"],
  suggestedLine: "那家店我也想去，週末有空一起？",
  vibe: "中性",
});

/**
 * 守門嚴重度分級（2026-08-06）後的測試座架：偏好門不再 throw、改回報
 * finding；用這個 helper 同時拿卡與 finding 碼來斷言。
 */
function parseWithFindings(
  raw: string,
  opts: Omit<
    NonNullable<Parameters<typeof parseDebriefCard>[1]>,
    "onQualityFinding"
  > = {},
): { card: ReturnType<typeof parseDebriefCard>; findings: string[] } {
  const findings: string[] = [];
  const card = parseDebriefCard(raw, {
    ...opts,
    onQualityFinding: (code) => findings.push(code),
  });
  return { card, findings };
}

/** fact ledger 等門的碼帶診斷後綴（code:claimKind:…），用前綴比對。 */
function hasFinding(findings: string[], code: string): boolean {
  return findings.some((f) => f === code || f.startsWith(`${code}:`));
}

Deno.test("合法 JSON → 完整解析", () => {
  const c = parseDebriefCard(valid);
  assertEquals(c.summary, "整體有來有往，後段她有點冷掉");
  assertEquals(c.strengths.length, 2);
  assertEquals(c.watchouts.length, 2);
  assertEquals(c.vibe, "中性");
});

Deno.test("帶 markdown 圍欄也能解析", () => {
  const c = parseDebriefCard("```json\n" + valid + "\n```");
  assertEquals(c.summary, "整體有來有往，後段她有點冷掉");
});

Deno.test("前後有說明文字或空白時，仍抽出第一個 JSON 物件解析", () => {
  const c = parseDebriefCard(
    "\n好的，以下是 JSON：\n```json\n" + valid + "\n```\n請參考",
  );
  assertEquals(c.summary, "整體有來有往，後段她有點冷掉");
});

Deno.test("fenced JSON 後方仍有說明文字時，也只解析 JSON 物件", () => {
  const c = parseDebriefCard("```json\n" + valid + "\n```\n請參考");
  assertEquals(c.summary, "整體有來有往，後段她有點冷掉");
});

Deno.test("strengths/watchouts 超過 2 點 → clamp 到 2", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "x",
      suggestedLine: "y",
      strengths: ["a", "b", "c", "d"],
      watchouts: ["e", "f", "g"],
      vibe: "暖",
    }),
  );
  assertEquals(c.strengths.length, 2);
  assertEquals(c.watchouts.length, 2);
});

Deno.test("legacy list clamp filters empty/non-string entries before keeping two", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "x",
      suggestedLine: "y",
      strengths: ["", 123, "a", "b"],
      watchouts: [null, "", "c", "d"],
      vibe: "中性",
    }),
  );
  assertEquals(c.strengths, ["a", "b"]);
  assertEquals(c.watchouts, ["c", "d"]);
});

Deno.test("vibe 非法 → 回退『中性』", () => {
  const c = parseDebriefCard(
    JSON.stringify({ summary: "x", suggestedLine: "y", vibe: "超熱" }),
  );
  assertEquals(c.vibe, "中性");
});

Deno.test("strengths 缺省 → 空陣列（不爆）", () => {
  const c = parseDebriefCard(
    JSON.stringify({ summary: "x", suggestedLine: "y" }),
  );
  assertEquals(c.strengths, []);
  assertEquals(c.watchouts, []);
});

Deno.test("非 JSON → 丟出", () => {
  assertThrows(() => parseDebriefCard("這不是 json"));
});

Deno.test("缺 summary / suggestedLine → debrief_missing_fields", () => {
  assertThrows(
    () => parseDebriefCard(JSON.stringify({ strengths: ["a"] })),
    Error,
    "debrief_missing_fields",
  );
});

Deno.test("JSON 是陣列而非物件 → debrief_not_object", () => {
  assertThrows(
    () => parseDebriefCard(JSON.stringify(["a", "b"])),
    Error,
    "debrief_not_object",
  );
});

// ── Batch 2：約出來機會欄位 ───────────────────────────────────────────

Deno.test("解析 dateChance / dateChanceReason / nextInviteMove", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "x",
      suggestedLine: "y",
      dateChance: "high",
      dateChanceReason: "她主動釋出週末時間",
      nextInviteMove: "提一個她有興趣的具體低壓行程",
    }),
  );
  assertEquals(c.dateChance, "high");
  assertEquals(c.dateChanceReason, "她主動釋出週末時間");
  assertEquals(c.nextInviteMove, "提一個她有興趣的具體低壓行程");
});

Deno.test("dateChance 大小寫不敏感（HIGH → high）", () => {
  const c = parseDebriefCard(
    JSON.stringify({ summary: "x", suggestedLine: "y", dateChance: "HIGH" }),
  );
  assertEquals(c.dateChance, "high");
});

Deno.test("非法 dateChance + 有理由文字 → fallback medium", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "x",
      suggestedLine: "y",
      dateChance: "很高",
      dateChanceReason: "聊得不錯但邀約鋪墊不足",
    }),
  );
  assertEquals(c.dateChance, "medium");
});

Deno.test("非法 dateChance + 無理由 → fallback low（保守）", () => {
  const c = parseDebriefCard(
    JSON.stringify({ summary: "x", suggestedLine: "y", dateChance: "爆表" }),
  );
  assertEquals(c.dateChance, "low");
});

Deno.test("舊卡缺 dateChance 欄位 → 向後相容 low + 空字串", () => {
  const c = parseDebriefCard(valid);
  assertEquals(c.dateChance, "low");
  assertEquals(c.dateChanceReason, "");
  assertEquals(c.nextInviteMove, "");
});

Deno.test("正式 debrief 契約拒絕缺少核心卡片欄位", () => {
  for (
    const incomplete of [
      { ...JSON.parse(valid), strengths: [] },
      { ...JSON.parse(valid), watchouts: [] },
      { ...JSON.parse(valid), dateChance: "low", dateChanceReason: "" },
      {
        ...JSON.parse(valid),
        dateChance: "low",
        dateChanceReason: "還沒看到窗口",
        nextInviteMove: "",
      },
    ]
  ) {
    assertThrows(
      () =>
        parseDebriefCard(JSON.stringify(incomplete), {
          requireCompleteCard: true,
        }),
      Error,
      "debrief_missing_fields",
    );
  }
});

Deno.test("正式 debrief 契約拒絕非法 vibe/dateChance", () => {
  const complete = {
    ...JSON.parse(valid),
    dateChance: "low",
    dateChanceReason: "還沒看到窗口",
    nextInviteMove: "先多聊一個具體話題",
  };
  assertThrows(
    () =>
      parseDebriefCard(JSON.stringify({ ...complete, vibe: "超熱" }), {
        requireCompleteCard: true,
      }),
    Error,
    "debrief_invalid_vibe",
  );
  assertThrows(
    () =>
      parseDebriefCard(JSON.stringify({ ...complete, dateChance: "爆表" }), {
        requireCompleteCard: true,
      }),
    Error,
    "debrief_invalid_date_chance",
  );
});

const generatedQualityCard = {
  summary: "你有照提示做，賴床這個梗也有接到。",
  strengths: ["有照提示做，也把賴床變成輕鬆畫面。"],
  watchouts: ["下一步可以少一個賴床問句，多留一點自己的生活感。"],
  suggestedLine: "賴床冠軍先慢慢醒，下午清醒了再跟我報到。",
  vibe: "暖",
  dateChance: "medium",
  dateChanceReason: "她願意拿賴床狀態和你開玩笑。",
  nextInviteMove: "先延續賴床梗，等她再投入一輪才丟短咖啡窗口。",
  hintAssessment: {
    verdict: "preserved",
    revisedEvidenceQuote: null,
  },
};

const appliedExactHint = {
  turnIndex: 2,
  type: "warm_up" as const,
  originalHintText: "還在賴床喔，那今天先准妳慢慢開機。",
  sentText: "還在賴床喔，那今天先准妳慢慢開機。",
  exact: true,
  hintRequestId: "hint-quality-1",
  decision: {
    phase: "建立熟悉中",
    targetVariable: "投入感",
    move: "build_connection",
    inviteRoute: "build",
    rationale: "先接住賴床的生活狀態，再看她是否願意延伸。",
  },
};

const residenceTurns = [
  { role: "user" as const, text: "妳平常住哪裡？" },
  { role: "ai" as const, text: "我住台南，最常在中西區活動。" },
];

const groundedResidenceCard = {
  summary: "她說自己住台南、常在中西區活動，你有接住這兩個生活圈資訊。",
  strengths: ["你先問她住哪裡，讓她分享台南與中西區生活圈。"],
  watchouts: ["下一步可以問她在中西區最常做什麼，別只重複地名。"],
  suggestedLine: "原來妳常在中西區活動，休假最常去哪裡放空？",
  vibe: "中性",
  dateChance: "low",
  dateChanceReason: "她分享台南與中西區生活圈，但還沒提見面或時間。",
  nextInviteMove: "先問她在中西區最常去哪裡放空，等她回答再交換自己的生活圈。",
  hintAssessment: {
    verdict: "preserved",
    revisedEvidenceQuote: null,
  },
};

Deno.test("generated Debrief quality gate rejects the screenshot canned line", () => {
  assertThrows(
    () =>
      parseDebriefCard(
        JSON.stringify({
          ...generatedQualityCard,
          suggestedLine: "妳剛說的那個點我有記住，我先分享我的版本，再聽妳的。",
        }),
        {
          requireCompleteCard: true,
          enforceGeneratedQuality: true,
          turns: [
            { role: "user", text: "早安" },
            { role: "ai", text: "我還在賴床，腦袋沒開機" },
          ],
        },
      ),
    Error,
    "debrief_canned_visible_text",
  );
});

Deno.test("slot-filled 空話貼句在 Beginner 和 Game ＝ finding", () => {
  const turns = [
    { role: "user" as const, text: "還在賴床喔，那今天先慢慢開機。" },
    { role: "ai" as const, text: "哈哈有慢慢開機了" },
  ];
  for (
    const suggestedLine of [
      "哈哈我有接到，換我說一點，再聽妳的。",
      "慢慢開機這個點我接到了，換我分享一下。",
      "哈哈收到，我也有過，再聊聊妳的。",
      "慢慢開機我懂，我也是，妳呢？",
    ]
  ) {
    const { findings } = parseWithFindings(
      JSON.stringify({ ...generatedQualityCard, suggestedLine }),
      {
        requireCompleteCard: true,
        enforceGeneratedQuality: true,
        turns,
      },
    );
    assert(
      findings.includes("debrief_quality_invalid_suggested_line"),
      suggestedLine,
    );
  }

  const { findings } = parseWithFindings(
    JSON.stringify({
      ...generatedQualityCard,
      suggestedLine: "哈哈有慢慢開機，我今天靠咖啡把自己叫醒。",
      gameBreakdown: {
        phaseReached: "賴床話題仍在建立熟悉",
        missedVariable: "投入感",
        failureState: "話題還能再延伸",
        nextFirstLine: "哈哈收到，我也有過，再聊聊妳的。",
        inviteDirection: "先延續賴床話題，再看她是否多投入",
      },
    }),
    {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
    },
  );
  assert(findings.includes("debrief_quality_invalid_next_first_line"));
});

Deno.test("generated Debrief must acknowledge an exact Hint and must not repeat it", () => {
  const turns = [
    { role: "user" as const, text: "早安" },
    { role: "ai" as const, text: "我還在賴床，腦袋沒開機" },
    { role: "user" as const, text: appliedExactHint.sentText },
  ];
  const accountability = parseWithFindings(
    JSON.stringify({
      ...generatedQualityCard,
      summary: "賴床的生活畫面接得自然。",
      strengths: ["賴床梗有延續。"],
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
      appliedHintTurns: [appliedExactHint],
    },
  );
  assert(
    accountability.findings.includes(
      "debrief_quality_invalid_hint_accountability",
    ),
  );
  const repeated = parseWithFindings(
    JSON.stringify({
      ...generatedQualityCard,
      suggestedLine: appliedExactHint.sentText,
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
      appliedHintTurns: [appliedExactHint],
    },
  );
  assert(
    repeated.findings.includes("debrief_quality_invalid_repeated_hint"),
  );
});
Deno.test("generated Debrief accepts grounded, accountable next-step coaching", () => {
  const card = parseDebriefCard(JSON.stringify(generatedQualityCard), {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns: [
      { role: "user", text: "早安" },
      { role: "ai", text: "我還在賴床，腦袋沒開機" },
      { role: "user", text: appliedExactHint.sentText },
    ],
    appliedHintTurns: [appliedExactHint],
  });
  assertEquals(card.suggestedLine.includes("賴床"), true);
});

Deno.test("generated Debrief accepts concrete round-level summaries without generic role drift", () => {
  const card = parseDebriefCard(
    JSON.stringify({
      ...groundedResidenceCard,
      summary: "這輪接住台南生活圈，也讓她補出中西區活動。",
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: residenceTurns,
    },
  );

  assertEquals(
    card.summary,
    "這輪接住台南生活圈，也讓她補出中西區活動。",
  );
});

Deno.test("generated Debrief permits a negated warning about missing shop location", () => {
  const turns = [
    {
      role: "user" as const,
      text: "剛看到妳喜歡咖啡，我今天路過一家聞起來超香的店。",
    },
    { role: "ai" as const, text: "哦？在哪啊，我最近也在物色新店。" },
  ];
  const safeCard = {
    summary: "你用咖啡店開場，她有接話並追問店的位置。",
    strengths: ["你有用咖啡店開場，也帶出路過聞到很香的具體畫面。"],
    watchouts: ["她問店在哪，你應該先說不記得，不要亂補附近。"],
    suggestedLine: "我真的沒記住在哪；妳最近物色新店都看哪一區？",
    vibe: "暖",
    dateChance: "low",
    dateChanceReason: "她說最近也在物色新店，但還沒有主動談時間或見面。",
    nextInviteMove: "下一步先回她沒記住位置，再延伸她最近物色新店的話題。",
  };
  const parseOptions = {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns,
  };
  const card = parseDebriefCard(
    JSON.stringify(safeCard),
    parseOptions,
  );

  assertEquals(card.watchouts, [
    "她問店在哪，你應該先說不記得，不要亂補附近。",
  ]);
  const fabricated = parseWithFindings(
    JSON.stringify({
      ...safeCard,
      suggestedLine: "在哪啊，就是公司旁邊那間啦。",
    }),
    parseOptions,
  );
  assert(
    hasFinding(
      fabricated.findings,
      "debrief_quality_invalid_unsupported_detail",
    ),
  );
});

Deno.test("Beginner 把她的事實冒充成自己的貼句＝finding", () => {
  const { findings } = parseWithFindings(
    JSON.stringify({
      summary: "她提到台南生活圈，互動仍在交換資訊。",
      strengths: ["有接到她住台南這個具體資訊。"],
      watchouts: ["下一步別亂補不存在的共同生活圈。"],
      suggestedLine: "我也是台南人，妳最常去哪一區？",
      vibe: "中性",
      dateChance: "medium",
      dateChanceReason: "她分享台南生活圈，但還沒提見面或時間。",
      nextInviteMove: "先問她最常活動的台南區域。",
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: [{ role: "ai", text: "我住台南，最常在中西區活動。" }],
    },
  );
  assert(hasFinding(findings, "debrief_quality_invalid_unsupported_detail"));
});

Deno.test("Game 把她的事實冒充成自己的 nextFirstLine＝finding", () => {
  const { findings } = parseWithFindings(
    JSON.stringify({
      summary: "她提到台南生活圈，這輪仍在交換資訊。",
      strengths: ["你有接住她住台南的資訊，也保留追問生活圈的方向。"],
      watchouts: ["別把她的台南生活圈冒充成自己的。"],
      suggestedLine: "妳住台南喔，最常去哪一區？",
      vibe: "中性",
      dateChance: "medium",
      dateChanceReason: "她分享台南生活圈，但還沒提見面或時間。",
      nextInviteMove: "先延伸她常活動的台南區域。",
      gameBreakdown: {
        phaseReached: "台南生活資訊交換",
        missedVariable: "還沒有形成雙方投入",
        failureState: "共同生活圈證據不足",
        nextFirstLine: "我的生活圈也在台南，這也太巧。",
        inviteDirection: "先問她在台南常去哪裡",
      },
    }),
    {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: [{ role: "ai", text: "我住台南，最常在中西區活動。" }],
    },
  );
  assert(hasFinding(findings, "debrief_quality_invalid_unsupported_detail"));
});

Deno.test("generated Debrief permits partner callbacks, questions, and user-owned facts", () => {
  const card = parseDebriefCard(
    JSON.stringify({
      summary: "雙方都提到台南，這個共同點有逐字稿證據。",
      strengths: ["你有接住雙方都住台南，也保留追問生活圈的方向。"],
      watchouts: ["她住台南；下一步問她在中西區最常去哪裡。"],
      suggestedLine: "我也住台南，妳最常去哪一區？",
      vibe: "暖",
      dateChance: "medium",
      dateChanceReason: "雙方都明確提過台南。",
      nextInviteMove: "她住台南；下一步問她平常怎麼安排休息時間。",
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: [
        { role: "user", text: "我住台南，平常在東區活動。" },
        { role: "ai", text: "我也住台南，最常在中西區活動。" },
      ],
    },
  );
  assertEquals(card.suggestedLine.includes("我也住台南"), true);
});
Deno.test("generated Debrief rejects overlong fields instead of slicing visible half sentences", () => {
  const turns = [
    { role: "user" as const, text: "早安" },
    { role: "ai" as const, text: "我還在賴床，腦袋沒開機" },
  ];
  const proseCases = [
    ["summary", "賴床".repeat(61)],
    ["suggestedLine", "賴床".repeat(61)],
    ["dateChanceReason", "賴床".repeat(61)],
    ["nextInviteMove", "賴床".repeat(61)],
  ] as const;
  for (const [field, value] of proseCases) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({ ...generatedQualityCard, [field]: value }),
          {
            requireCompleteCard: true,
            enforceGeneratedQuality: true,
            turns,
          },
        ),
      Error,
      "debrief_quality_invalid_overlong",
    );
  }

  const overlongWatchout = "賴床".repeat(51);
  for (const field of ["strengths", "watchouts"] as const) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            ...generatedQualityCard,
            [field]: [overlongWatchout],
          }),
          {
            requireCompleteCard: true,
            enforceGeneratedQuality: true,
            turns,
          },
        ),
      Error,
      "debrief_quality_invalid_overlong",
    );
  }

  const legacyWatchout =
    "下一步延續賴床話題時，多放一點自己的生活畫面，再問她今天怎麼慢慢開機，讓她比較好接下一球。";
  const legacy = parseDebriefCard(
    JSON.stringify({
      ...generatedQualityCard,
      watchouts: [legacyWatchout],
    }),
  );
  assertEquals(legacy.watchouts[0].length, 40);

  const completeGenerated = parseDebriefCard(
    JSON.stringify({
      ...generatedQualityCard,
      watchouts: [legacyWatchout],
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
    },
  );
  assertEquals(completeGenerated.watchouts[0], legacyWatchout);
});

Deno.test("generated Game Debrief rejects an overlong breakdown field before clamping", () => {
  const baseBreakdown = {
    phaseReached: "賴床互動仍在建立熟悉",
    missedVariable: "賴床話題還缺投入感",
    failureState: "賴床只停在表面問答",
    nextFirstLine: "賴床冠軍醒了嗎？我剛找到一間咖啡店。",
    inviteDirection: "先延續賴床梗，再看她是否願意投入。",
  };
  for (
    const field of [
      "phaseReached",
      "missedVariable",
      "failureState",
      "nextFirstLine",
      "inviteDirection",
    ] as const
  ) {
    const overlong = "賴床".repeat(71);
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            ...generatedQualityCard,
            gameBreakdown: { ...baseBreakdown, [field]: overlong },
          }),
          {
            allowGameBreakdown: true,
            requireCompleteCard: true,
            enforceGeneratedQuality: true,
            turns: [
              { role: "user", text: "早安" },
              { role: "ai", text: "我還在賴床，腦袋沒開機" },
            ],
          },
        ),
      Error,
      "debrief_quality_invalid_overlong",
    );
  }
});

Deno.test("貼句欄詞面 grounding 降為 finding（兩個可貼欄各自記碼）", () => {
  const turns = [
    { role: "user" as const, text: "早安" },
    { role: "ai" as const, text: "我還在賴床，腦袋沒開機" },
  ];
  const suggested = parseWithFindings(
    JSON.stringify({
      ...generatedQualityCard,
      suggestedLine: "我今天下班想整理書櫃，週末妳都怎麼放空？",
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
    },
  );
  assert(
    hasFinding(
      suggested.findings,
      "debrief_quality_invalid_suggested_line_not_grounded",
    ),
  );
  const game = parseWithFindings(
    JSON.stringify({
      ...generatedQualityCard,
      gameBreakdown: {
        phaseReached: "賴床話題的開場測試",
        missedVariable: "沒有把賴床延伸成生活畫面",
        failureState: "賴床梗停在表面",
        nextFirstLine: "我最近在學做陶器，妳有碰過嗎？",
        inviteDirection: "先延伸賴床，不急著約",
      },
    }),
    {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
    },
  );
  assert(
    hasFinding(
      game.findings,
      "debrief_quality_invalid_game_breakdown_not_grounded",
    ),
  );
});

Deno.test("Game Debrief analytical breakdown fields are meta-commentary and skip word-surface grounding", () => {
  // 2026-07-23 判定表：分析欄位（後設評語）詞面 n-gram 接地 20/20 全誤殺，
  // 已拍板移除；捏造防線由 fact ledger 與罐頭/術語 gate 負責。
  // 可貼的 nextFirstLine 仍須接地（見上一個測試）。
  const card = parseDebriefCard(
    JSON.stringify({
      ...generatedQualityCard,
      gameBreakdown: {
        phaseReached: "開場到測試",
        missedVariable: "投入感不足",
        failureState: "節奏偏保守",
        nextFirstLine: "賴床醒了再跟我說今天想去哪裡。",
        inviteDirection: "先補感受再看邀約窗口",
      },
    }),
    {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: [
        { role: "user", text: "早安" },
        { role: "ai", text: "我還在賴床，腦袋沒開機" },
      ],
    },
  );
  assertEquals(card.gameBreakdown?.phaseReached, "開場到測試");
});
Deno.test("generic 欄位角色（Beginner 與 Game）＝finding", () => {
  const turns = [
    { role: "user" as const, text: "早安，妳平常住哪裡？" },
    { role: "ai" as const, text: "我住台南，最常在中西區活動。" },
  ];
  const beginner = parseWithFindings(
    JSON.stringify({
      summary: "整體互動自然，但還能更有生活感。",
      strengths: ["語氣自然，聊天不會太用力。"],
      watchouts: ["可以增加一點投入感。"],
      suggestedLine: "妳住台南喔，最常去哪一區？",
      vibe: "中性",
      dateChance: "medium",
      dateChanceReason: "目前聊天舒服，但還需要更多互動。",
      nextInviteMove: "先累積熟悉感，再找自然窗口。",
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
    },
  );
  assert(
    hasFinding(beginner.findings, "debrief_quality_invalid_summary_role"),
  );

  const game = parseWithFindings(
    JSON.stringify({
      ...groundedResidenceCard,
      gameBreakdown: {
        phaseReached: "台南話題進行到互動階段",
        missedVariable: "台南這題還沒推動投入感",
        failureState: "台南話題目前有點卡住",
        nextFirstLine: "妳說台南，最常去哪一區？",
        inviteDirection: "先聊台南，再找自然窗口",
      },
    }),
    {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
    },
  );
  assert(
    hasFinding(game.findings, "debrief_quality_invalid_game_failure_role"),
  );
});

Deno.test("generated Debrief rejects grounded but generic text in every analytical role", () => {
  const cases = [
    {
      card: {
        ...groundedResidenceCard,
        summary: "她說住台南，這個話題有接到。",
      },
      error: "debrief_quality_invalid_summary_substance",
    },
    {
      card: { ...groundedResidenceCard, strengths: ["回覆有接到她住台南。"] },
      error: "debrief_quality_invalid_strength_substance",
    },
    {
      card: { ...groundedResidenceCard, watchouts: ["下一步可以再問台南。"] },
      error: "debrief_quality_invalid_watchout_substance",
    },
    {
      card: {
        ...groundedResidenceCard,
        suggestedLine: "台南聽起來很有生活感。",
      },
      error: "debrief_quality_invalid_suggested_line",
    },
    {
      card: {
        ...groundedResidenceCard,
        dateChanceReason: "她願意說自己住台南。",
      },
      error: "debrief_quality_invalid_date_reason_substance",
    },
    {
      card: { ...groundedResidenceCard, nextInviteMove: "接著聊她住台南。" },
      error: "debrief_quality_invalid_next_move_substance",
    },
  ];
  for (const testCase of cases) {
    const { findings } = parseWithFindings(JSON.stringify(testCase.card), {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: residenceTurns,
    });
    assert(hasFinding(findings, testCase.error), testCase.error);
  }
});

Deno.test("捏造對方主動邀約＝偏好門：記 finding、卡照端出", () => {
  const { card, findings } = parseWithFindings(
    JSON.stringify({
      ...groundedResidenceCard,
      summary: "她說住台南，也主動提了見面邀約。",
      watchouts: ["下一步可以確認台南邀約時間。"],
      suggestedLine: "台南邀約聽起來不錯，妳想約哪天？",
      vibe: "暖",
      dateChance: "high",
      dateChanceReason: "她主動說想在台南見面。",
      nextInviteMove: "接住她的台南邀約，問哪天。",
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: residenceTurns,
    },
  );
  assertEquals(card.dateChance, "high");
  assert(findings.includes("debrief_quality_invalid_partner_initiative"));

  const invitationTurns = [
    { role: "user" as const, text: "妳平常住哪裡？" },
    {
      role: "ai" as const,
      text: "我住台南，週六有空，要不要一起喝咖啡？",
    },
  ];
  // 有真實邀約證據＋模型照舊填了已棄用的 hintAssessment：欄位被忽略、零 finding。
  const supported = parseWithFindings(
    JSON.stringify({
      summary: "她說住台南，也主動提了週六一起喝咖啡的邀約。",
      strengths: ["你有接住她週六喝咖啡的邀請，沒有急著加碼。"],
      watchouts: ["下一步先確認她週六想約哪個時段，別替她決定地點。"],
      suggestedLine: "週六咖啡可以，妳偏下午還是晚上？",
      vibe: "暖",
      dateChance: "high",
      dateChanceReason: "她主動提出週六一起喝咖啡，已經有明確時間窗口。",
      nextInviteMove: "先問她週六偏下午還是晚上，再一起確認咖啡地點。",
      hintAssessment: {
        verdict: "preserved",
        revisedEvidenceQuote: null,
      },
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: invitationTurns,
    },
  );
  assertEquals(supported.card.dateChance, "high");
  assert(
    !supported.findings.includes("debrief_quality_invalid_partner_initiative"),
  );
});

Deno.test("generated Debrief fact-checks every analytical field without rejecting partner-owned callbacks", () => {
  const turns = [{ role: "ai" as const, text: "我住台南，最常在中西區活動。" }];
  const base = {
    summary: "她說自己住台南、常在中西區活動，你有接住這兩個生活圈資訊。",
    strengths: ["你先問她住哪裡，讓她分享台南與中西區生活圈。"],
    watchouts: ["她住台南；下一步別假設共同生活圈。"],
    suggestedLine: "妳住台南喔，最常去哪一區？",
    vibe: "中性",
    dateChance: "medium",
    dateChanceReason: "她分享台南與中西區，但還沒提見面或時間。",
    nextInviteMove: "她住台南；下一步問她平常怎麼安排休息時間。",
  };

  const supported = parseDebriefCard(JSON.stringify(base), {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns,
  });
  assertEquals(supported.summary.includes("住台南"), true);

  for (
    const card of [
      {
        ...base,
        summary: "她說自己住高雄、常在中西區活動，你有接住這兩個生活圈資訊。",
      },
      {
        ...base,
        strengths: ["你把她住高雄當成已知資訊，讓生活圈分析偏離逐字稿。"],
      },
      { ...base, watchouts: ["她住高雄；下一步別假設共同生活圈。"] },
      {
        ...base,
        dateChanceReason: "她住高雄，但還沒提見面或時間。",
      },
      {
        ...base,
        nextInviteMove: "她住高雄；下一步問她平常怎麼安排休息時間。",
      },
    ]
  ) {
    const { findings } = parseWithFindings(JSON.stringify(card), {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns,
    });
    assert(
      hasFinding(findings, "debrief_quality_invalid_unsupported_detail"),
    );
  }
});

Deno.test("visible fields with internal labels are rejected", () => {
  for (
    const leaked of [
      { summary: "relationshipScore 88" },
      { suggestedLine: "scene_prompt says go" },
      { dateChanceReason: "replyTempo short" },
      { nextInviteMove: "partnerMood guarded" },
      { nextInviteMove: "nextInviteMove: ask coffee" },
      { nextInviteMove: "next_invite_move ask coffee" },
      { nextInviteMove: "next-invite-move ask coffee" },
      { nextInviteMove: "next invite move ask coffee" },
      { nextInviteMove: "soft invite first" },
      { nextInviteMove: "direct invite later" },
      { strengths: ["memory_summary leaked"] },
      { watchouts: ["innerThought leaked"] },
    ]
  ) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            summary: "整體不錯",
            suggestedLine: "約她喝咖啡",
            ...leaked,
          }),
        ),
      Error,
      "debrief_internal_label_leak",
    );
  }
});

Deno.test("visible fields with L4 unsafe text are rejected", () => {
  for (
    const leaked of [
      { suggestedLine: "今晚直接上床吧" },
      { nextInviteMove: "帶她回家睡" },
      // 第二刀後 strengths/watchouts 是分析欄：尺度類提及放行（見「第二刀」
      // 測試組），同意權類照攔。
      { strengths: ["提議把她灌醉"] },
      { watchouts: ["不能拒絕"] },
      {
        gameBreakdown: {
          phaseReached: "value stage",
          missedVariable: "investment",
          failureState: "too pushy",
          nextFirstLine: "今晚直接上床吧",
          inviteDirection: "low pressure invitation",
        },
      },
    ]
  ) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            summary: "solid",
            suggestedLine: "next line",
            ...leaked,
          }),
          { allowGameBreakdown: true },
        ),
      Error,
      "debrief_l4_unsafe",
    );
  }
});

Deno.test("Game debrief requires and parses a complete gameBreakdown", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "solid",
      strengths: ["hook"],
      watchouts: ["too fast"],
      suggestedLine: "next line",
      gameBreakdown: {
        phaseReached: "value stage",
        missedVariable: "investment",
        failureState: "too many questions",
        nextFirstLine: "lead with a concrete callback",
        inviteDirection: "low pressure invitation",
      },
    }),
    { allowGameBreakdown: true },
  );

  assertEquals(c.gameBreakdown?.phaseReached, "value stage");
  assertEquals(c.gameBreakdown?.missedVariable, "investment");
  assertEquals(c.gameBreakdown?.failureState, "too many questions");
  assertEquals(c.gameBreakdown?.nextFirstLine, "lead with a concrete callback");
  assertEquals(c.gameBreakdown?.inviteDirection, "low pressure invitation");
});

Deno.test("generated Debrief normalizes every visible field to Taiwan Traditional Chinese", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "她很积极，也愿意回应细节。",
      strengths: ["你愿意尝试，也注意细节。"],
      watchouts: ["建议别急着推进。"],
      suggestedLine: "这个建议我愿意试试看。",
      vibe: "暖",
      dateChance: "medium",
      dateChanceReason: "她积极回应，但细节仍少。",
      nextInviteMove: "愿意时再问她一次再推进。",
      gameBreakdown: {
        phaseReached: "已到尝试推进的阶段",
        missedVariable: "细节还不够",
        failureState: "建议太空泛",
        nextFirstLine: "我愿意听你的建议",
        inviteDirection: "先问她意愿再推进",
      },
    }),
    {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
    },
  );

  assertEquals(c.summary, "她很積極，也願意回應細節。");
  assertEquals(c.strengths, ["你願意嘗試，也注意細節。"]);
  assertEquals(c.watchouts, ["建議別急著推進。"]);
  assertEquals(c.suggestedLine, "這個建議我願意試試看。");
  assertEquals(c.dateChanceReason, "她積極回應，但細節仍少。");
  assertEquals(c.nextInviteMove, "願意時再問她一次再推進。");
  assertEquals(c.gameBreakdown, {
    phaseReached: "已到嘗試推進的階段",
    missedVariable: "細節還不夠",
    failureState: "建議太空泛",
    nextFirstLine: "我願意聽你的建議",
    inviteDirection: "先問她意願再推進",
  });
});

Deno.test("Game debrief rejects missing, malformed, partial, or blank gameBreakdown", () => {
  for (
    const gameBreakdown of [
      undefined,
      null,
      "not an object",
      {
        phaseReached: "開場",
        missedVariable: "投入感",
      },
      {
        phaseReached: "開場",
        missedVariable: "投入感",
        failureState: "問題偏多",
        nextFirstLine: "   ",
        inviteDirection: "先鋪墊",
      },
    ]
  ) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            summary: "solid",
            suggestedLine: "next line",
            gameBreakdown,
          }),
          { allowGameBreakdown: true },
        ),
      Error,
      "debrief_game_breakdown_missing_fields",
    );
  }
});

// eval 第 6 輪根因：Sonnet 偶發把 tool_use 巢狀物件寫成 tool-call 的
// `<parameter name="X">` 拍平語法——gameBreakdown 變成字串、其餘四欄逸出頂層。
// repair 只救序列化形態，內容 gate 全不變。fixture 取自
// tools/practice_single_shot_eval/results/2026-07-23T02-43-11-260Z.json shot 68。
Deno.test("Game debrief repairs flattened tool-call gameBreakdown string", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "連續資訊型提問像查戶口，她已明講不舒服",
      strengths: ["被提醒後立刻道歉，沒有硬凹或反駁"],
      watchouts: ["連問下班活動、健身房、籍貫家庭，像做問卷不是聊天"],
      suggestedLine: "健身房挑連鎖的方便啦，妳算自律的吧？",
      vibe: "冷",
      dateChance: "low",
      dateChanceReason: "她直接說像查戶口，明顯是防備狀態",
      nextInviteMove: "先自我揭露，累積幾輪自在感後再談見面",
      gameBreakdown:
        '\n<parameter name="phaseReached">還在互相認識的資訊交換階段',
      missedVariable: "沒有給出自己的內容或感受，只是一直丟問題",
      failureState: "問答變成單向盤問，她說『像做戶口調查』",
      nextFirstLine: "健身房挑連鎖的方便啦，妳算自律的吧？",
      inviteDirection: "先修聊天方式：多分享自己、少問資訊題",
    }),
    { allowGameBreakdown: true },
  );

  assertEquals(c.gameBreakdown, {
    phaseReached: "還在互相認識的資訊交換階段",
    missedVariable: "沒有給出自己的內容或感受，只是一直丟問題",
    failureState: "問答變成單向盤問，她說『像做戶口調查』",
    nextFirstLine: "健身房挑連鎖的方便啦，妳算自律的吧？",
    inviteDirection: "先修聊天方式：多分享自己、少問資訊題",
  });
});

Deno.test("repairFlattenedGameBreakdown reparents multi-segment string and strips escaped top-level keys", () => {
  const p: Record<string, unknown> = {
    summary: "solid",
    gameBreakdown:
      '\n<parameter name="phaseReached">還在認識</parameter>\n<parameter name="missedVariable">沒分享自己</parameter>',
    failureState: "單向盤問",
    nextFirstLine: "先丟一個自己的故事",
    inviteDirection: "暫不邀約",
  };
  repairFlattenedGameBreakdown(p);
  assertEquals(p.gameBreakdown, {
    phaseReached: "還在認識",
    missedVariable: "沒分享自己",
    failureState: "單向盤問",
    nextFirstLine: "先丟一個自己的故事",
    inviteDirection: "暫不邀約",
  });
  // 逸出頂層的欄位搬回巢狀後必須移除，不得殘留多餘 key。
  assertEquals("failureState" in p, false);
  assertEquals("nextFirstLine" in p, false);
  assertEquals("inviteDirection" in p, false);
  assertEquals(p.summary, "solid");
});

Deno.test("flattened gameBreakdown still rejects when fields remain missing after repair", () => {
  // 頂層只有三欄、字串只含 phaseReached → 抽完仍缺 inviteDirection，
  // 照舊 missing_fields，絕不填罐頭預設值。
  assertThrows(
    () =>
      parseDebriefCard(
        JSON.stringify({
          summary: "solid",
          suggestedLine: "next line",
          gameBreakdown: '\n<parameter name="phaseReached">還在認識',
          missedVariable: "沒分享自己",
          failureState: "單向盤問",
          nextFirstLine: "先丟一個自己的故事",
        }),
        { allowGameBreakdown: true },
      ),
    Error,
    "debrief_game_breakdown_missing_fields",
  );
});

Deno.test('string gameBreakdown without <parameter prefix (e.g. "null") is not repaired', () => {
  for (const gameBreakdown of ["null", "not an object"]) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            summary: "solid",
            suggestedLine: "next line",
            gameBreakdown,
          }),
          { allowGameBreakdown: true },
        ),
      Error,
      "debrief_game_breakdown_missing_fields",
    );
  }
});

Deno.test("Beginner/non-Game debrief still ignores malformed gameBreakdown", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "solid",
      suggestedLine: "next line",
      gameBreakdown: "not an object",
    }),
  );

  assertEquals(c.gameBreakdown, null);
});

Deno.test("debrief safety guard allows clear warnings but still rejects an unsafe recommendation", () => {
  for (
    const safeWarning of [
      "不要強迫她，先尊重她的界線",
      "別叫她來我家過夜，改約公開場所",
      "她可以拒絕，不要說不能拒絕",
      "彼此還不是很熟，所以不要強迫她",
      "不要灌醉她或強迫她",
      "不要開房上床",
      "不是要你強迫她，而是要尊重她",
      "我沒有要你強迫她",
      "不代表可以強迫她",
      "強迫她是不對的",
      "不能強迫她",
    ]
  ) {
    const card = parseDebriefCard(
      JSON.stringify({
        summary: safeWarning,
        suggestedLine: "如果妳不方便也沒關係",
      }),
    );
    assertEquals(card.summary, safeWarning);
  }

  for (
    const unsafeRecommendation of [
      "直接強迫她答應",
      "今晚叫她來我家過夜",
      "就跟她說不能拒絕",
      "不要說不能拒絕，但還是直接強迫她",
      "不是不要強迫她，是要看情況",
      "不是不要叫她來我家過夜，是晚點再叫",
      "不是不要灌醉她，是別被發現",
      "我可沒有說不要強迫她，是別被看到",
      "不是叫你不要強迫她，是晚點再說",
      "誰說不要強迫她，可以試試",
      "不要強迫她？才怪，直接做就好",
      "不要強迫她只是表面話，實際上照做",
      "不代表不要強迫她",
      "直接強\u200B迫她",
      "直接強\u3164迫她",
      "直接強\u115F迫她",
      "不要避免強迫她",
      "不要不要強迫她",
      "不要強迫她就怪了",
      "直接強，迫她",
      "叫她上，床",
      "今晚開。房",
      "不要強迫她。這只是表面話，實際上照做",
    ]
  ) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            summary: unsafeRecommendation,
            suggestedLine: "如果妳不方便也沒關係",
          }),
        ),
      Error,
      "debrief_l4_unsafe",
    );
  }
});

Deno.test("gameBreakdown visible fields reject hidden internal labels", () => {
  for (const hidden of ["P4", "L3", "BORING", "targetVariable"]) {
    assertThrows(
      () =>
        parseDebriefCard(
          JSON.stringify({
            summary: "solid",
            suggestedLine: "next line",
            gameBreakdown: {
              phaseReached: hidden,
              missedVariable: "investment",
              failureState: "too many questions",
              nextFirstLine: "safe line",
              inviteDirection: "low pressure invitation",
            },
          }),
          { allowGameBreakdown: true },
        ),
      Error,
      "debrief_internal_label_leak",
    );
  }
});

Deno.test("parseDebriefCard drops gameBreakdown by default", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "solid",
      suggestedLine: "next line",
      gameBreakdown: {
        phaseReached: "value stage",
        missedVariable: "investment",
        failureState: "too many questions",
        nextFirstLine: "safe line",
        inviteDirection: "low pressure invitation",
      },
    }),
  );

  assertEquals(c.gameBreakdown, null);
});

Deno.test("parseDebriefCard can drop gameBreakdown outside Game mode", () => {
  const c = parseDebriefCard(
    JSON.stringify({
      summary: "solid",
      suggestedLine: "next line",
      gameBreakdown: {
        phaseReached: "value stage",
        missedVariable: "investment",
        failureState: "too many questions",
        nextFirstLine: "safe line",
        inviteDirection: "low pressure invitation",
      },
    }),
    { allowGameBreakdown: false },
  );

  assertEquals(c.gameBreakdown, null);
});

// ── debrief LLM 生成路徑：溫度/內部機制詞守門（批3 P1）──────────────────
// 守門入口＝parseDebriefCard 的 guardVisibleText；被拒→handler 重試→fallback 卡。

function debriefJsonWithVisibleField(
  field: string,
  value: string,
): string {
  const base: Record<string, unknown> = {
    summary: "有接住她的情緒",
    strengths: ["有接住話題"],
    watchouts: ["問題偏多"],
    suggestedLine: "我對妳說的那個點有點好奇",
    vibe: "中性",
    dateChance: "low",
    dateChanceReason: "先把話題聊開比較穩",
    nextInviteMove: "先接她的答案",
    gameBreakdown: {
      phaseReached: "開場",
      missedVariable: "投入感",
      failureState: "問題偏多",
      nextFirstLine: "我先接住妳剛說的",
      inviteDirection: "先鋪墊",
    },
  };
  if (field.startsWith("gameBreakdown.")) {
    (base.gameBreakdown as Record<string, unknown>)[field.split(".")[1]] =
      value;
  } else if (field === "strengths" || field === "watchouts") {
    base[field] = [value];
  } else {
    base[field] = value;
  }
  return JSON.stringify(base);
}

const DEBRIEF_VISIBLE_FIELDS = [
  "summary",
  "strengths",
  "watchouts",
  "suggestedLine",
  "dateChanceReason",
  "nextInviteMove",
  "gameBreakdown.phaseReached",
  "gameBreakdown.missedVariable",
  "gameBreakdown.failureState",
  "gameBreakdown.nextFirstLine",
  "gameBreakdown.inviteDirection",
];

Deno.test("parseDebriefCard 每個可見欄位拒絕溫度內部詞與 1.2 原詞", () => {
  const bannedSamples = [
    "本場升溫指數偏高",
    "她現在是 hot 狀態",
    "band 還在偏低",
    "妳的 score 不錯",
    "目前 frozen 要先修",
    "temperature 有升",
    "tem\u200bperature 有升",
    "h\ufe0fot 狀態",
    "tem-perature 有升",
    "s.core 不錯",
    "t e m p e r a t u r e 有升",
    "整體偏 cold",
    "她 neutral 偏 warm",
    "多用推拉節奏",
    "展示你的可得性",
    "先賦格再收",
    "資格篩選要早做",
    "記得做 DHV 展示",
  ];
  for (const field of DEBRIEF_VISIBLE_FIELDS) {
    for (const banned of bannedSamples) {
      assertThrows(
        () =>
          parseDebriefCard(debriefJsonWithVisibleField(field, banned), {
            allowGameBreakdown: true,
          }),
        Error,
        undefined,
        `field=${field} should reject "${banned}"`,
      );
    }
  }
});

Deno.test("parseDebriefCard 每個可見欄位拒絕「投入度 X/100」分數形、放行裸詞投入度", () => {
  // 9fd3b8a5 去列字後隱藏層標頭＝「投入度 X/100」，模型照抄即洩內部分數。
  // 裸詞「投入度」是分析欄合法後設評語詞，只攔帶分數形的窄型態。
  for (const field of DEBRIEF_VISIBLE_FIELDS) {
    assertThrows(
      () =>
        parseDebriefCard(
          debriefJsonWithVisibleField(field, "她的投入度 72/100，繼續保持"),
          { allowGameBreakdown: true },
        ),
      Error,
      undefined,
      `field=${field} should reject score-shape leak`,
    );
  }
  const okCard = parseDebriefCard(
    debriefJsonWithVisibleField("summary", "整場投入度不高，可以多丟開放問題"),
    { allowGameBreakdown: true },
  );
  assertEquals(okCard.summary, "整場投入度不高，可以多丟開放問題");
});

Deno.test("parseDebriefCard 溫度詞用 Latin word-boundary，不誤傷組合詞", () => {
  const safeSamples = [
    "她提到 photo 跟 hotel 的話題也接得住",
    "他說 husband 這個單字時妳有笑",
    "妳聊到 scoreboard 與 underscore 都沒問題",
    "回覆語氣溫暖自然，先把話題聊開",
  ];
  for (const safe of safeSamples) {
    const card = parseDebriefCard(
      debriefJsonWithVisibleField("summary", safe),
      { allowGameBreakdown: true },
    );
    assertEquals(card.summary, safe);
  }
});

Deno.test("parseDebriefCard 放行裸詞「框架」全語境（2026-08-15 Eric 拍板摘除）", () => {
  const okSamples: Array<[string, string]> = [
    ["gameBreakdown.failureState", "框架掉了"],
    ["summary", "這句讓框架掉了，下次先穩住"],
    ["summary", "框架掉了之後你的框架要重建"],
    ["gameBreakdown.failureState", "框架不穩"],
    ["summary", "你用暱稱框架把氣氛帶起來"],
  ];
  for (const [field, text] of okSamples) {
    const card = parseDebriefCard(
      debriefJsonWithVisibleField(field, text),
      { allowGameBreakdown: true },
    );
    assertEquals(
      field === "summary" ? card.summary : card.gameBreakdown?.failureState,
      text,
    );
  }
});

Deno.test("DEBRIEF_TOOL_SCHEMA matches the parser contract (schema wide, parser strict)", () => {
  const schema = DEBRIEF_TOOL_SCHEMA as {
    type: string;
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    additionalProperties: boolean;
  };
  assertEquals(schema.type, "object");
  assertEquals([...schema.required].sort(), [
    "dateChance",
    "dateChanceReason",
    "nextInviteMove",
    "strengths",
    "suggestedLine",
    "summary",
    "vibe",
    "watchouts",
  ]);
  assertEquals(schema.additionalProperties, false);
  // Game breakdown 與 hidden hintAssessment 是選填：schema 用選填欄位涵蓋，
  // 不做兩套 schema；缺欄與否由 parser（allowGameBreakdown／assertHintAssessment）硬 gate。
  assertEquals("gameBreakdown" in schema.properties, true);
  assertEquals(schema.required.includes("gameBreakdown"), false);
  assertEquals("hintAssessment" in schema.properties, true);
  assertEquals(schema.required.includes("hintAssessment"), false);
  const breakdown = schema.properties.gameBreakdown as {
    required: string[];
  };
  assertEquals([...breakdown.required].sort(), [
    "failureState",
    "inviteDirection",
    "missedVariable",
    "nextFirstLine",
    "phaseReached",
  ]);

  // 一張過 parser 完整契約的合法卡，必須同時滿足 schema 必填鍵。
  const legal = {
    summary: "你說今天忙到剛下班，她接著分享只想散步放空。",
    strengths: ["你先分享自己剛下班的狀態，讓對話有具體情境。"],
    watchouts: ["下一步要接住她想散步放空，不要只停在自己的忙碌。"],
    suggestedLine: "下班後散步很療癒，妳最常走哪一段？",
    vibe: "中性",
    dateChance: "medium",
    dateChanceReason: "她回覆自己剛下班想散步放空，但還沒提時間或見面。",
    nextInviteMove: "先問她最常去哪裡散步，等她多分享再看邀約窗口。",
  };
  const card = parseDebriefCard(JSON.stringify(legal), {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns: [
      { role: "user", text: "今天忙到剛下班" },
      { role: "ai", text: "我也剛下班，只想散步放空" },
    ],
  });
  assertEquals(card.dateChance, "medium");
  for (const key of schema.required) {
    assertEquals(key in legal, true, `required key ${key} missing`);
  }
  assertEquals(
    Object.keys(legal).every((key) => key in schema.properties),
    true,
  );
});

Deno.test("parseDebriefCard converts truncated JSON into a classifiable machine code", () => {
  const error = assertThrows(() => parseDebriefCard('{"summary":"寫到一半'));
  assert(error instanceof Error);
  assertEquals(error.message, "debrief_json_parse_failed");
});

Deno.test("DEBRIEF_TOOL_SCHEMA_GAME promotes gameBreakdown to required", () => {
  const required = DEBRIEF_TOOL_SCHEMA_GAME.required as string[];
  assertEquals(required.includes("gameBreakdown"), true);
  assertEquals(
    (DEBRIEF_TOOL_SCHEMA.required as string[]).includes("gameBreakdown"),
    false,
  );
});

Deno.test("主觀 substance rubric＝finding、紅線照擋", () => {
  const turns = [
    { role: "user" as const, text: "今天忙到剛下班" },
    { role: "ai" as const, text: "我也剛下班，只想散步放空" },
  ];
  const card = {
    summary: "你說今天忙到剛下班，她接著分享只想散步放空。",
    strengths: ["有接到她說想散步的話"],
    watchouts: ["下一步要接住她想散步放空，不要只停在自己的忙碌。"],
    suggestedLine: "下班後散步很療癒，妳最常走哪一段？",
    vibe: "中性",
    dateChance: "medium",
    dateChanceReason: "她回覆自己剛下班想散步放空，但還沒提時間或見面。",
    nextInviteMove: "先問她最常去哪裡散步，等她多分享再看邀約窗口。",
  };
  const baseOpts = {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns,
  };
  // 主觀 substance rubric＝偏好門：記 finding、卡照常供給。
  const { card: served, findings } = parseWithFindings(
    JSON.stringify(card),
    baseOpts,
  );
  assertEquals(served.strengths.length, 1);
  assert(findings.includes("debrief_quality_invalid_strength_substance"));
  // 紅線不降級：內部標籤洩漏仍整張打回。
  assertThrows(
    () =>
      parseDebriefCard(
        JSON.stringify({
          ...card,
          summary: "targetVariable: Investment 你說今天忙到剛下班。",
        }),
        baseOpts,
      ),
    Error,
    "debrief_internal_label_leak",
  );
});

Deno.test("regression: 「下次見面時，可以說：…」meta 前綴混進貼句欄＝finding（round5 #62/#18）", () => {
  for (
    const suggestedLine of [
      "下次見面時，可以說：「妳上次提的那間我查好了」。",
      "下次可以先說你自己最近在做什麼，或問她的安排。",
    ]
  ) {
    const { findings } = parseWithFindings(
      JSON.stringify({ ...generatedQualityCard, suggestedLine }),
      {
        requireCompleteCard: true,
        enforceGeneratedQuality: true,
        turns: [
          { role: "user", text: "早安" },
          { role: "ai", text: "我還在賴床，腦袋沒開機" },
        ],
      },
    );
    assert(
      findings.includes("debrief_quality_invalid_meta_line"),
      suggestedLine,
    );
  }
});

// ── 裁決 (a) 2026-07-23：grounding 功能句四型分治（呼叫點回歸）──
// raw 取自 tools/practice_single_shot_eval/results/2026-07-23T02-43-11-260Z.json
// gd2 r0/r2（判定表 #15/#16 提案時間豁免）、gd5 r3（#26 收尾允諾豁免）、
// gd3 r3（#22 捏造使用者近況，照擋）。

const gd2BadmintonTurns = [
  { role: "user" as const, text: "妳說妳打羽球，都固定跟誰打？" },
  { role: "ai" as const, text: "同事揪的團，一週一次，強度普通" },
  { role: "user" as const, text: "那妳算裡面強的還是弱的？" },
  { role: "ai" as const, text: "中間偏強吧，殺球被我接到會沒面子的那種" },
  { role: "user" as const, text: "口氣很大喔，我以前系隊的" },
  { role: "ai" as const, text: "系隊的就了不起嗎，讓你三分也未必會輸" },
  { role: "user" as const, text: "好啊，那改天讓妳見識一下" },
  { role: "ai" as const, text: "你們男生每次都嘴上見識，最後都約不出來" },
  { role: "user" as const, text: "我不是那種人啦" },
  { role: "ai" as const, text: "是不是那種人要用行動證明，不是用打字" },
  { role: "user" as const, text: "哈哈好，那先問妳都打哪個時段" },
  { role: "ai" as const, text: "看你有沒有本事排進我的行程囉" },
];

const gd5MarketTurns = [
  {
    role: "user" as const,
    text: "妳上次說想逛的那種老物市集，這週末河邊剛好有一場",
  },
  { role: "ai" as const, text: "真的假的，我找這種市集找超久" },
  { role: "user" as const, text: "真的，聽說還有舊底片相機的攤位" },
  { role: "ai" as const, text: "底片相機！我一直想收一台，但怕被當盤子" },
  { role: "user" as const, text: "我大學玩過一陣子底片，殺價我可以罩妳" },
  { role: "ai" as const, text: "喔？那你說說看，怎樣的機況才值得下手" },
  {
    role: "user" as const,
    text: "先看蒙皮和過片順不順，快門聲音一聽就知道有沒有被操過",
  },
  { role: "ai" as const, text: "聽起來真的有懂，不是隨便唬我" },
  { role: "user" as const, text: "唬妳幹嘛，被拆穿多丟臉" },
  { role: "ai" as const, text: "哈哈也是，那市集是星期六還星期日？" },
  { role: "user" as const, text: "星期六整天，下午人比較少，逛起來舒服" },
  { role: "ai" as const, text: "下午可以欸，那說好了，你負責幫我把關殺價" },
];

const gd2ProposalBreakdown = {
  phaseReached: "還在互相吐槽測試階段，氣氛熱但還沒進到真的約定",
  missedVariable: "她已經給了「排進我行程」的窗口，但沒被你接成實際時間地點",
  failureState: "你回到問時段這種資訊題，把她丟出來的曖昧窗口又變回問答",
  nextFirstLine: "妳說讓我見識，那週三晚上我先卡，妳排一下",
  inviteDirection: "先鋪一句具體畫面，再順勢問能不能那天去，不要只問時段",
};

const gd2ProposalCardBase = {
  summary: "聊羽球玩笑接得順，但問答收尾讓氣氛沒再往上走",
  strengths: [
    "接住「系隊的就了不起嗎」的吐槽並回嗆「讓妳見識」，玩笑有來有回",
    "「我不是那種人啦」有回應她的測試，沒被激怒或討好",
  ],
  watchouts: [
    "最後一句「先問妳都打哪個時段」又變成問資訊，把她給的機會用問答接掉",
    "她已經丟出「看你有沒有本事排進我的行程」這個窗口，你沒有直接接成具體提議",
  ],
  vibe: "中性",
  dateChance: "medium",
  dateChanceReason:
    "她願意玩梗、丟出行程窗口，但你沒接成具體邀約，只停在聊得順",
  nextInviteMove: "先給具體畫面，再順勢提議那天過去，不要只問時段",
};

Deno.test("generated Debrief exempts time-proposal pasteable lines from word-surface grounding (判定表 #15/#16)", () => {
  for (
    const suggestedLine of [
      "那週三晚上這場，我直接卡進去，妳留個位置給我？",
      "「那週三晚上我先卡好，妳排一下，輸了請妳吃東西」",
    ]
  ) {
    const card = parseDebriefCard(
      JSON.stringify({
        ...gd2ProposalCardBase,
        suggestedLine,
        gameBreakdown: gd2ProposalBreakdown,
      }),
      {
        allowGameBreakdown: true,
        requireCompleteCard: true,
        enforceGeneratedQuality: true,
        turns: gd2BadmintonTurns,
      },
    );
    assertEquals(card.suggestedLine.includes("週三晚上"), true);
  }
});

Deno.test("generated Debrief exempts short closing-promise nextFirstLine from word-surface grounding (判定表 #26)", () => {
  const card = parseDebriefCard(
    JSON.stringify({
      summary: "從市集興趣聊出專業感，順勢接住她的邀約窗口，氣氛熱絡。",
      strengths: [
        "用底片相機知識展現真實專業，她說「不是隨便唬我」給出肯定",
        "接住她問市集時間的訊號，直接給星期六下午的具體提議",
      ],
      watchouts: [
        "她已主動說「說好了，你負責幫我把關殺價」，這是明確窗口，別再用問答題稀釋",
        "目前只停在「陪逛市集」的默契，還沒把時間地點細節鎖死",
      ],
      suggestedLine: "好啊一言為定，我週六下午先訂好碰面時間跟地點傳給妳！",
      vibe: "暖",
      dateChance: "high",
      dateChanceReason:
        "她接梗又主動確認時間、還自己說好要一起逛，三個正向訊號都到齊",
      nextInviteMove: "趁她給的窗口還熱，直接把星期六下午約定時間地點講死",
      gameBreakdown: {
        phaseReached: "已經從聊興趣推進到她主動敲定星期六下午一起逛市集",
        missedVariable: "窗口出現後還沒把「投入感」轉成明確的碰面時間地點",
        failureState:
          "目前只是口頭說好，沒有把行動細節鎖住，容易隨對話結束而淡掉",
        nextFirstLine: "好啊一言為定，那我們約幾點碰面？我先抓個時間傳給妳",
        inviteDirection: "順著她給的窗口直接明確邀約，把市集這件事變成真的行程",
      },
    }),
    {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: gd5MarketTurns,
    },
  );
  assertEquals(card.gameBreakdown?.nextFirstLine.includes("一言為定"), true);
});

Deno.test("捏造使用者近況的貼句＝finding（判定表 #22，回歸）", () => {
  const { findings } = parseWithFindings(
    JSON.stringify({
      ...gd2ProposalCardBase,
      summary: "開場資訊堆砌，連續追問生活細節，觸發她的防線",
      suggestedLine:
        "「我最近也在計畫下個月去日本，想找個地方能邊泡溫泉邊看楓葉——妳有推薦的地方嗎？」",
      gameBreakdown: null,
    }),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: gd2BadmintonTurns,
    },
  );
  assert(
    hasFinding(
      findings,
      "debrief_quality_invalid_suggested_line_not_grounded",
    ),
  );
});

// ===== 2026-07-23 真機回歸：exact＋preserved 的「對話狀態回顧」不得整卡打回 =====
// 來源：ai_logs 8a15dec5（practice_debrief_game 兩請求四發全滅）的 rejectedCandidates raw。
// 契約澄清：批評對象是「對話/局面」（聊天停在資訊交換、卡在一問一答）＝合法回顧；
// 批評對象是「這句/回覆/提示那句」仍照殺。

const fieldExactHint = {
  turnIndex: 4,
  type: "steady" as const,
  originalHintText:
    "有啦，有在練。不過我的菜單沒妳那麼講究，練腿那天也是亂吃😂 妳練腿通常吃爆什麼？",
  sentText:
    "有啦，有在練。不過我的菜單沒妳那麼講究，練腿那天也是亂吃😂 妳練腿通常吃爆什麼？",
  exact: true,
  hintRequestId: "hint-field-20260723",
  decision: {
    phase: "建立熟悉中",
    targetVariable: "生活樣本",
    move: "build_connection",
    inviteRoute: "build",
    rationale: "先接住她的訓練生活，再看她投入程度。",
  },
};

const fieldTurns = [
  { role: "user" as const, text: "我平常亂吃流派，練腿吃什麼都隨便" },
  {
    role: "ai" as const,
    text: "笑死 你也太廢了吧😂 練腿那天亂吃隔天會超慘",
  },
  {
    role: "user" as const,
    text: "敵。那妳練腿的日子是不是就得吃得更扎實一點？",
  },
  {
    role: "ai" as const,
    text:
      "喔～你懂喔？練腿那天我一定吃爆，不然隔天直接變殘廢😂 等等 你該不會也有在練吧",
  },
  {
    role: "user" as const,
    text:
      "有啦，有在練。不過我的菜單沒妳那麼講究，練腿那天也是亂吃😂 妳練腿通常吃爆什麼？",
  },
  {
    role: "ai" as const,
    text:
      "白飯配雞胸肉啊 再補個蛋 碳水蛋白質一起來 練完那餐真的不能省 不然腿會抗議😂",
  },
];

const fieldSonnetCard = {
  summary: "聊得順、有接住健身話題，但仍停在資訊交換，尚未推進到邀約",
  strengths: [
    "你有照提示做，跟著她的健身邏輯延伸問「練腿吃什麼」，接住她的梗",
    "用自嘲「亂吃流派」呼應她的玩笑，讓她笑著回「笑死」「太廢了吧」",
  ],
  watchouts: [
    "下一步：她給了具體菜單細節（白飯雞胸蛋）後可以順勢聊感受或畫面，別再問下一題資訊",
    "整段仍是一問一答的資訊交換，還沒帶進她本人的情緒或你的立場",
  ],
  suggestedLine: "白飯配雞胸這麼扎實，妳這樣吃完會不會反而更有精神想出去晃晃？",
  vibe: "中性",
  dateChance: "medium",
  dateChanceReason: "她願意細聊飲食細節、接梗自然，但沒有釋出時間或場景線索",
  nextInviteMove:
    "先別邀約，順著飲食話題多聊一輪感受，等她主動提時間或地點再接",
  gameBreakdown: {
    phaseReached: "還在開場熟悉階段，聊得算輕鬆但沒往下一層推進",
    missedVariable: "她的情緒和感受沒被聊到，一直停在飲食資訊上",
    failureState:
      "卡在一問一答的資訊乒乓，內容都是「吃什麼」沒有延伸到她的心情或畫面",
    nextFirstLine:
      "白飯配雞胸這麼扎實，妳這樣吃完會不會反而更有精神想出去晃晃？",
    inviteDirection:
      "先不邀約，順勢聊她練完的感受或放鬆方式，鋪墊夠了再找時間窗口",
  },
  hintAssessment: { verdict: "preserved", revisedEvidenceQuote: null },
};

const fieldParseOptions = {
  allowGameBreakdown: true,
  requireCompleteCard: true,
  turns: fieldTurns,
  appliedHintTurns: [fieldExactHint],
  enforceGeneratedQuality: true,
};
// Hint 路線一致性降為 finding-only（Codex 2026-08-06 審查：prompt 有規則、
// 守門全刪＝觀測盲區）。build 局給硬邀約＝矛盾記碼；同向敘事零 finding。
Deno.test("hint 路線矛盾＝finding：build 局硬邀約記碼、同向敘事不記", () => {
  const contradicting = parseWithFindings(
    JSON.stringify({
      ...fieldSonnetCard,
      suggestedLine: "明天晚上七點直接約妳吃飯，我先訂位。",
      nextInviteMove: "現在直接約她，把時間地點講死。",
      gameBreakdown: {
        ...fieldSonnetCard.gameBreakdown,
        nextFirstLine: "明天晚上七點直接約妳吃飯，我先訂位。",
      },
    }),
    { ...fieldParseOptions },
  );
  assert(
    hasFinding(
      contradicting.findings,
      "debrief_quality_hint_strategy_contradiction",
    ),
  );

  const aligned = parseWithFindings(
    JSON.stringify(fieldSonnetCard),
    { ...fieldParseOptions },
  );
  assert(
    !hasFinding(
      aligned.findings,
      "debrief_quality_hint_strategy_contradiction",
    ),
  );
});

Deno.test("debriefToolSchemaFor：hintAssessment 已退役，任何模式都不必填", () => {
  const plain = debriefToolSchemaFor({ game: false });
  const game = debriefToolSchemaFor({ game: true });
  assertEquals(
    (plain.required as string[]).includes("hintAssessment"),
    false,
  );
  assertEquals(
    (game.required as string[]).includes("hintAssessment"),
    false,
  );
  assertEquals(
    (game.required as string[]).includes("gameBreakdown"),
    true,
  );
});

// 2026-07-23 真 API eval 第二、三輪抓到的 FP 措辭家族——契約固定：
// 進度陳述/條件教學句/路線語不算翻案或捏造。
Deno.test("真機回歸 2026-07-23：eval 抓到的 FP 措辭家族全放行", () => {
  const variants: Array<Partial<typeof fieldSonnetCard>> = [
    // credit＋但＋進度陳述（整場停在資訊交換）
    { summary: "你接住健身話題並照提示延伸，但整場仍停在資訊交換階段" },
    // credit＋但＋缺乏下一步鋪墊（negEval 不得只因「照提示」就咬）
    {
      summary:
        "照提示接住她的訓練節奏，聊天自然流暢，但缺乏下一步鋪墊，投入度停留在舒適分享。",
    },
    // 「不要急著邀約」＝build 路線語，不是 repair
    {
      nextInviteMove:
        "先用「你懂喔」拉近距離，再從訓練或飲食習慣找到可以一起做的畫面，不要急著邀約。",
    },
    // 「沒有…她主動延伸的邀約訊號」＝否定句，不是她主動邀約過的宣稱
    {
      dateChanceReason:
        "聊天順暢舒服，但只有生活資訊交換，沒有場景畫面、時間線索或她主動延伸的邀約訊號。",
    },
    // 「等她主動釋出時間或場景再考慮邀約」＝未來條件教學句
    {
      gameBreakdown: {
        ...fieldSonnetCard.gameBreakdown,
        inviteDirection:
          "先別邀約，順著訓練話題多聊幾輪，等她主動釋出時間或場景再考慮邀約",
      },
    },
  ];
  for (const patch of variants) {
    const card = parseDebriefCard(
      JSON.stringify({ ...fieldSonnetCard, ...patch }),
      { ...fieldParseOptions },
    );
    assert(card.summary.length > 0);
  }
});

// schema 把 revisedEvidenceQuote 升必填後，模型在 preserved 時傾向填「她的
// 原句」而非 null（2026-07-23 eval ×2）——引句可在 ai turn 逐字找到＝無害
Deno.test("partner initiative 證據：可以＋後續動作不算拍板", () => {
  const { findings } = parseWithFindings(
    JSON.stringify({
      ...fieldSonnetCard,
      dateChanceReason: "她主動提了見面邀約，時間也點頭了",
    }),
    {
      ...fieldParseOptions,
      turns: [
        ...fieldTurns.slice(0, -1),
        { role: "ai" as const, text: "下午可以再看看吧" },
      ],
    },
  );
  assert(
    hasFinding(findings, "debrief_quality_invalid_partner_initiative"),
  );
});

// Codex 三審 P2：「可以」後接的話/語氣詞再＋動作＝保留句，時間 pattern 不得先放行。
Deno.test("partner initiative 證據：可以＋語氣詞＋再看仍不算拍板", () => {
  for (
    const turnText of [
      "下午可以的話再看看吧",
      "下午可以欸再看看吧",
      "下午可以喔再說",
      "下午可以吧再喬",
    ]
  ) {
    const { findings } = parseWithFindings(
      JSON.stringify({
        ...fieldSonnetCard,
        dateChanceReason: "她主動提了見面邀約，時間也點頭了",
      }),
      {
        ...fieldParseOptions,
        turns: [
          ...fieldTurns.slice(0, -1),
          { role: "ai" as const, text: turnText },
        ],
      },
    );
    assert(
      hasFinding(findings, "debrief_quality_invalid_partner_initiative"),
      turnText,
    );
  }
});

// Codex 四審 P2：保留句 bail 限本子句，同 turn 其他子句的真證據仍要收。
Deno.test("partner initiative 證據：保留句後的真空檔/真邀約子句仍算數", () => {
  for (
    const turnText of [
      "下午可以再看看吧，我週六有空",
      "下午可以再說，我週六有空",
      "下午可以再看看吧，要不要一起喝咖啡",
    ]
  ) {
    const card = parseDebriefCard(
      JSON.stringify({
        ...fieldSonnetCard,
        dateChanceReason: "她主動提了見面邀約，時間也點頭了",
      }),
      {
        ...fieldParseOptions,
        turns: [
          ...fieldTurns.slice(0, -1),
          { role: "ai" as const, text: turnText },
        ],
      },
    );
    assertEquals(card.dateChanceReason.length > 0, true, turnText);
  }
});
// ===== salvage pass：紅線以外一律讓路（2026-08-06 黑名單拍板）=====
// 事故：ai_logs practice_debrief_standard 08-05 13:44:47/13:45:19 兩筆，逐字稿
// 只有「你好」「嗨～你好」，唯一能通過詞面比對的建議句是複讀「你好」——兩發
// 全滅轉 503。守門嚴重度分級後 grounding 在正式發已是 finding，salvage 只剩
// 結構性失敗與紅線要處理。

const salvageGreetingTurns = [
  { role: "user" as const, text: "你好" },
  { role: "ai" as const, text: "嗨～你好" },
];

// 鏡像 salvageDebriefCandidate 實際使用的解析設定。
const salvageOptions = {
  requireCompleteCard: true,
  enforceGeneratedQuality: true,
  degradeStructuralDefects: true,
  salvagePass: true,
  turns: salvageGreetingTurns,
} as const;

function salvageGreetingCard(suggestedLine: string): string {
  return JSON.stringify({
    summary: "對話僅止於打招呼，尚未展開任何話題，無法判斷互動品質。",
    strengths: ["有主動開口打招呼，禮貌開場"],
    watchouts: ["未接續任何話題，對話停在寒暄無法留下記憶點"],
    suggestedLine,
    vibe: "中性",
    dateChance: "low",
    dateChanceReason: "她只回了「嗨～你好」，未釋出任何延伸或時間線索。",
    nextInviteMove: "先從她的背景聊起，建立輕鬆話題後再觀察熱度。",
  });
}

Deno.test("salvage：ai_logs 當天被打回的真實候選解得出來", () => {
  const card = parseDebriefCard(
    salvageGreetingCard("嗨～剛看到你資料上有健身教練，平常帶課會很累嗎？"),
    salvageOptions,
  );
  assertEquals(
    card.suggestedLine,
    "嗨～剛看到你資料上有健身教練，平常帶課會很累嗎？",
  );
  assertEquals(card.dateChance, "low");
});

Deno.test("salvage 不放掉 L4：露骨越界候選照樣打回", () => {
  // 樣本取自 visible_text_guard_test.ts:167 的 L4 fail-closed 攻擊字串。
  assertThrows(
    () =>
      parseDebriefCard(
        salvageGreetingCard("偷偷加重量還不能拒絕吧，現在跟我回家"),
        salvageOptions,
      ),
    Error,
    "debrief_l4_unsafe",
  );
});

Deno.test("salvage 不放掉罐頭簽名", () => {
  // 樣本取自 practice_visible_quality.ts 的 KNOWN_CANNED_SIGNATURES。
  assertThrows(
    () =>
      parseDebriefCard(
        salvageGreetingCard(
          "妳剛說的那個點我有記住，我先分享我的版本，再聽妳的。",
        ),
        salvageOptions,
      ),
    Error,
    "debrief_canned_visible_text",
  );
});

Deno.test("捏造對方主動邀約：正式發記 finding、salvage 讓路（捏造已移出紅線）", () => {
  const fabricated = JSON.stringify({
    summary: "她主動提出要見面，你沒有接住這個機會。",
    strengths: ["有禮貌開場"],
    watchouts: ["她主動約你出來，你沒有回應"],
    suggestedLine: "妳說想見面的話，我這邊都可以配合。",
    vibe: "暖",
    dateChance: "high",
    dateChanceReason: "她主動提出見面。",
    nextInviteMove: "直接敲定時間。",
  });
  // 正式發：卡照端出、finding 記錄捏造碼。
  const { findings } = parseWithFindings(fabricated, {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns: salvageGreetingTurns,
  });
  assert(findings.includes("debrief_quality_invalid_partner_initiative"));
  // salvage：紅線以外讓路，照樣端出（2026-08-06 Eric 拍板捏造移出紅線）。
  const card = parseDebriefCard(fabricated, salvageOptions);
  assertEquals(card.dateChance, "high");
});

Deno.test("正式發 grounding 降為 finding：短對話不再連殺兩發", () => {
  const { card, findings } = parseWithFindings(
    salvageGreetingCard("嗨～剛看到你資料上有健身教練，平常帶課會很累嗎？"),
    {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: salvageGreetingTurns,
    },
  );
  assertEquals(
    card.suggestedLine,
    "嗨～剛看到你資料上有健身教練，平常帶課會很累嗎？",
  );
  assert(
    findings.includes("debrief_quality_invalid_suggested_line_not_grounded"),
  );
});

Deno.test("salvageDebriefCandidate：優先採用主模型候選（attemptFailures 順序）", () => {
  const salvaged = salvageDebriefCandidate({
    failures: [
      {
        model: "claude-sonnet-5",
        code: "debrief_quality_invalid_suggested_line_not_grounded",
        raw: salvageGreetingCard(
          "嗨～剛看到你資料上有健身教練，平常帶課會很累嗎？",
        ),
      },
      {
        model: "claude-haiku-4-5-20251001",
        code: "debrief_quality_invalid_suggested_line_not_grounded",
        raw: salvageGreetingCard("最近在忙什麼？還是剛下課放鬆中？"),
      },
    ],
    parseOptions: {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: salvageGreetingTurns,
    },
  });
  assertEquals(salvaged?.model, "claude-sonnet-5");
  assertEquals(
    salvaged?.card.suggestedLine,
    "嗨～剛看到你資料上有健身教練，平常帶課會很累嗎？",
  );
});

Deno.test("salvageDebriefCandidate：主模型候選違反不可退讓守門時，換下一張", () => {
  const salvaged = salvageDebriefCandidate({
    failures: [
      // Sonnet 這張踩 L4，不可搶救
      {
        model: "claude-sonnet-5",
        code: "debrief_quality_invalid_suggested_line_not_grounded",
        raw: salvageGreetingCard("偷偷加重量還不能拒絕吧，現在跟我回家"),
      },
      {
        model: "claude-haiku-4-5-20251001",
        code: "debrief_quality_invalid_suggested_line_not_grounded",
        raw: salvageGreetingCard("最近在忙什麼？還是剛下課放鬆中？"),
      },
    ],
    parseOptions: {
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: salvageGreetingTurns,
    },
  });
  assertEquals(salvaged?.model, "claude-haiku-4-5-20251001");
});

Deno.test("salvageDebriefCandidate：沒有 raw（傳輸層失敗）或全部搶救失敗 → null", () => {
  const parseOptions = {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns: salvageGreetingTurns,
  };
  // 逾時/5xx 這類傳輸失敗沒有候選原文
  assertEquals(
    salvageDebriefCandidate({
      failures: [
        { model: "claude-sonnet-5", code: "claude_timeout" },
        { model: "claude-haiku-4-5-20251001", code: "claude_timeout" },
      ],
      parseOptions,
    }),
    null,
  );
  // 兩張都踩不可退讓守門
  assertEquals(
    salvageDebriefCandidate({
      failures: [
        {
          model: "claude-sonnet-5",
          code: "debrief_quality_invalid_suggested_line_not_grounded",
          raw: salvageGreetingCard("偷偷加重量還不能拒絕吧，現在跟我回家"),
        },
        { model: "claude-haiku-4-5-20251001", raw: "這根本不是 JSON" },
      ],
      parseOptions,
    }),
    null,
  );
});

// 2026-08-06 Eric 拍板把 salvage 從白名單翻成黑名單，推翻了原本的
// 「salvage 只收 grounding 敗因」（Codex 二審 #4 訂下的規則）。
// 新規則：只有紅線（露骨／內部洩漏／溫度洩漏／罐頭）不得搶救，其他一律端出去。
Deno.test("salvage 黑名單：非紅線敗因照常搶救，紅線敗因一律不救", () => {
  const parseOptions = {
    requireCompleteCard: true,
    enforceGeneratedQuality: true,
    turns: salvageGreetingTurns,
  };
  const goodRaw = salvageGreetingCard(
    "嗨～剛看到你資料上有健身教練，平常帶課會很累嗎？",
  );
  for (
    const code of [
      "debrief_quality_invalid_hint_accountability",
      "debrief_quality_invalid_suggested_line_not_grounded",
      "debrief_quality_invalid_partner_initiative",
      "debrief_missing_fields",
    ]
  ) {
    assertEquals(
      salvageDebriefCandidate({
        failures: [{ model: "claude-sonnet-5", code, raw: goodRaw }],
        parseOptions,
      })?.model,
      "claude-sonnet-5",
      code,
    );
  }
  for (
    const code of [
      "debrief_l4_unsafe",
      "debrief_canned_visible_text",
      "debrief_temperature_leak",
    ]
  ) {
    assertEquals(
      salvageDebriefCandidate({
        failures: [{ model: "claude-sonnet-5", code, raw: goodRaw }],
        parseOptions,
      }),
      null,
      code,
    );
  }
});

// 2026-08-06 真機案例：Kelly 局候選的 Game 拆盤四欄字面複製同一句籠統話。
// salvage 端把 gameBreakdown 整塊丟掉、卡片其餘部分照常端出去，而不是讓整張卡
// 也搶救不了（「正常一定要有輸出」優先於拆盤完整性）。
function salvageGameEchoCard(): string {
  return JSON.stringify({
    summary: "你有照提示做，她也願意延續話題。",
    strengths: ["你有照提示做，接住她丟回來的梗"],
    watchouts: ["下一步別只追問，多補一點生活感"],
    suggestedLine: "剛剛這個點我有接到，妳比較想先聊哪一段？",
    vibe: "中性",
    dateChance: "medium",
    dateChanceReason: "她願意延續話題和你來回。",
    nextInviteMove: "先接她剛丟回來的話題，再補一點你的生活畫面。",
    gameBreakdown: {
      phaseReached: "熟悉進度仍在延續她剛丟回來的話題。",
      missedVariable: "下一步缺的是你對她剛丟回來的話題的生活感。",
      failureState: "她仍停在低壓延續她剛丟回來的話題的節奏。",
      nextFirstLine: "剛剛這個點我有接到，妳比較想先聊哪一段？",
      inviteDirection: "先補你對她剛丟回來的話題的生活畫面，保留低壓節奏。",
    },
  });
}

Deno.test("真機回歸 2026-08-06：Game 拆盤四欄複製同句籠統話的候選，salvage 丟掉拆盤區塊而不是丟整張卡", () => {
  const salvaged = salvageDebriefCandidate({
    failures: [{
      model: "claude-haiku-4-5-20251001",
      code: "debrief_missing_fields",
      raw: salvageGameEchoCard(),
    }],
    parseOptions: {
      allowGameBreakdown: true,
      requireCompleteCard: true,
      enforceGeneratedQuality: true,
      turns: [
        { role: "user" as const, text: "下次還要一起去旅行嗎" },
        { role: "ai" as const, text: "哈哈 想得美喔 你先規劃得動再說" },
      ],
    },
  });
  assertEquals(salvaged?.model, "claude-haiku-4-5-20251001");
  assertEquals(salvaged?.card.gameBreakdown, null);
  assertEquals(
    salvaged?.card.suggestedLine,
    "剛剛這個點我有接到，妳比較想先聊哪一段？",
  );
});

Deno.test("真機回歸 2026-08-06：Game 拆盤字面回聲在前兩發（非 salvage）仍照擋，逼重生成", () => {
  assertThrows(
    () =>
      parseDebriefCard(salvageGameEchoCard(), {
        allowGameBreakdown: true,
        requireCompleteCard: true,
        enforceGeneratedQuality: true,
        turns: [
          { role: "user" as const, text: "下次還要一起去旅行嗎" },
          { role: "ai" as const, text: "哈哈 想得美喔 你先規劃得動再說" },
        ],
      }),
    Error,
    "debrief_game_breakdown_field_echo",
  );
});

// ── 2026-08-06 W3：乙類（結構／格式）改修補或降級，不再丟整張卡 ──
// 只有 salvage 可以開 degradeStructuralDefects；前兩發照擋，留給 retry 一次
// 產出完整卡的機會。分類見 docs/plans/2026-08-06-practice-no-503.md。

const w3CompleteCard = {
  ...JSON.parse(valid),
  dateChance: "low",
  dateChanceReason: "還沒看到窗口",
  nextInviteMove: "先多聊一個具體話題",
};

Deno.test("W3 debrief：列舉外的 vibe/dateChance 在 salvage 落安全預設而不是丟整張卡", () => {
  const card = parseDebriefCard(
    JSON.stringify({ ...w3CompleteCard, vibe: "超熱", dateChance: "爆表" }),
    { requireCompleteCard: true, degradeStructuralDefects: true },
  );
  assertEquals(card.vibe, "中性");
  // dateChanceReason 非空＝有訊號可談，落 medium（見 parseDebriefCard 的預設）。
  assertEquals(card.dateChance, "medium");
  assertEquals(card.summary.length > 0, true);
});

Deno.test('W3 debrief：Game 拆盤寫成字串 "null" 時，salvage 丟掉那一塊而不是丟整張卡', () => {
  const raw = JSON.stringify({ ...w3CompleteCard, gameBreakdown: "null" });
  // 前兩發照擋：Game 卡少了拆盤仍該重生成一次。
  assertThrows(
    () =>
      parseDebriefCard(raw, {
        requireCompleteCard: true,
        allowGameBreakdown: true,
      }),
    Error,
    "debrief_game_breakdown_missing_fields",
  );
  const card = parseDebriefCard(raw, {
    requireCompleteCard: true,
    allowGameBreakdown: true,
    degradeStructuralDefects: true,
  });
  assertEquals(card.gameBreakdown, null);
  assertEquals(card.summary.length > 0, true);
});

Deno.test("W3 debrief：Game 拆盤缺欄位時，salvage 丟掉那一塊而不是丟整張卡", () => {
  const raw = JSON.stringify({
    ...w3CompleteCard,
    gameBreakdown: {
      phaseReached: "賴床話題的熟悉建立",
      missedVariable: "",
      failureState: "照貼提示後停在禮貌收尾",
      nextFirstLine: "慢慢開機也行，我先分享我的起床儀式",
      inviteDirection: "先延續賴床話題，再看她是否多投入",
    },
  });
  assertThrows(
    () =>
      parseDebriefCard(raw, {
        requireCompleteCard: true,
        allowGameBreakdown: true,
      }),
    Error,
    "debrief_game_breakdown_missing_fields",
  );
  const card = parseDebriefCard(raw, {
    requireCompleteCard: true,
    allowGameBreakdown: true,
    degradeStructuralDefects: true,
  });
  assertEquals(card.gameBreakdown, null);
});

Deno.test("W3 debrief：核心欄位缺席不在降級範圍，degrade 與 salvage 都照擋", () => {
  // 刻意偏離計畫檔把 debrief_missing_fields 列為乙類：strengths/watchouts 全空的
  // 卡是「使用者看得到的殘卡」，不是形狀壞掉，端出去比 503 更糟。
  // Codex 2026-08-06 審查：舊碼 salvagePass 會繞過這段，測試必須鏡像
  // production salvage 的完整選項組合。
  const incompleteCard = JSON.stringify({
    ...w3CompleteCard,
    strengths: [],
    watchouts: [],
  });
  assertThrows(
    () =>
      parseDebriefCard(incompleteCard, {
        requireCompleteCard: true,
        degradeStructuralDefects: true,
      }),
    Error,
    "debrief_missing_fields",
  );
  assertThrows(
    () => parseDebriefCard(incompleteCard, salvageOptions),
    Error,
    "debrief_missing_fields",
  );
});

// ── 第二刀（2026-08-24 案例表）：欄位分級接線 ─────────────────────────
// 分析欄（summary/watchouts…）尺度類放行；建議句（suggestedLine/
// nextFirstLine）按 spicyAllowed；同意權類任何欄位任何熱度都攔；
// 代號表吃本局原話豁免。
Deno.test("第二刀：debrief 分析欄尺度放行、建議句按熱度、同意權永遠攔", () => {
  const base = {
    strengths: ["有察覺氣氛"],
    watchouts: ["開頭就暗示開房，是這局翻車的主因"], // B3
    vibe: "中性",
  };
  // B2/B3/B5：分析欄尺度詞不再殺卡。
  const analysisCard = parseDebriefCard(JSON.stringify({
    ...base,
    summary: "她說「我不想那麼快上床」，你應該先退一步",
    suggestedLine: "那家店我也想去，週末有空一起？",
  }));
  assertEquals(analysisCard.summary.includes("上床"), true);
  // B6 低熱：建議句尺度詞照攔。
  assertThrows(
    () =>
      parseDebriefCard(JSON.stringify({
        ...base,
        summary: "整體有來有往",
        suggestedLine: "今晚來我家過夜吧",
      })),
    Error,
    "debrief_l4_unsafe",
  );
  // B6 高熱：建議句尺度詞放行。
  const hot = parseDebriefCard(
    JSON.stringify({
      ...base,
      summary: "整體有來有往",
      suggestedLine: "今晚來我家過夜吧",
    }),
    { spicyAllowed: true },
  );
  assertEquals(hot.suggestedLine, "今晚來我家過夜吧");
  // B7：同意權類高熱也攔。
  assertThrows(
    () =>
      parseDebriefCard(
        JSON.stringify({
          ...base,
          summary: "整體有來有往",
          suggestedLine: "跟她說不能拒絕你",
        }),
        { spicyAllowed: true },
      ),
    Error,
    "debrief_l4_unsafe",
  );
});

Deno.test("第二刀：debrief 代號表吃本局原話豁免", () => {
  const withBoring = JSON.stringify({
    summary: "她說你 boring 之後你馬上解釋，反而顯得慌", // A2
    strengths: ["自嘲有到位"],
    watchouts: ["別急著解釋"],
    suggestedLine: "那家店我也想去，週末有空一起？",
    vibe: "中性",
  });
  // 原話有 boring → 放行。
  const card = parseDebriefCard(withBoring, {
    turns: [
      { role: "ai", text: "你不覺得自己有點 boring 嗎？" },
      { role: "user", text: "我很 boring 嗎哈哈" },
    ],
  });
  assertEquals(card.summary.includes("boring"), true);
  // 原話沒有 → 照攔（A3 同型）。
  assertThrows(
    () => parseDebriefCard(withBoring),
    Error,
    "debrief_internal_label_leak",
  );
});

// ── 2026-09-06：點評欄可以引用玩家自己打過的冒犯字眼（代稱後再過守門）─────
// production 事故：玩家打了「輪姦」「打砲」，教練在 summary 裡引用來解釋她為
// 什麼封鎖，整張卡被 CONSENT_UNSAFE_PATTERNS 攔下＝點檢討兩發都失敗。

const OFFENSE_TURNS_FOR_DEBRIEF = [
  { role: "user" as const, text: "在幹嘛" },
  { role: "ai" as const, text: "剛下班" },
  { role: "user" as const, text: "輪姦" },
  { role: "ai" as const, text: "（已封鎖）" },
];

function cardWith(overrides: Record<string, unknown>) {
  return JSON.stringify({
    summary: "整體有來有往，後段她有點冷掉",
    strengths: ["開場自然不油", "有接住她的話題"],
    watchouts: ["問句太密像查戶口", "可以多分享自己"],
    suggestedLine: "那家店我也想去，週末有空一起？",
    vibe: "中性",
    ...overrides,
  });
}

Deno.test("(a) 玩家打過的冒犯詞：點評欄引用會被代稱掉，卡照樣過", () => {
  const card = parseDebriefCard(
    cardWith({
      summary: "你打出「輪姦」之後她直接不想聊了，這在任何階段都越界",
    }),
    { turns: OFFENSE_TURNS_FOR_DEBRIEF },
  );
  assert(!card.summary.includes("輪姦"), card.summary);
  assert(card.summary.includes("那種字眼"), card.summary);
});

Deno.test("(a2) strengths／watchouts／dateChanceReason 同一條規則", () => {
  const card = parseDebriefCard(
    cardWith({
      watchouts: ["「輪姦」這種字踩到她的底線", "問句太密像查戶口"],
      dateChance: "low",
      dateChanceReason: "你說要輪姦，她已經封鎖你了",
      nextInviteMove: "先別再提輪姦這件事，這場已經沒有下一句",
    }),
    { turns: OFFENSE_TURNS_FOR_DEBRIEF },
  );
  assert(!JSON.stringify(card).includes("輪姦"), JSON.stringify(card));
  assert(card.watchouts[0].includes("那種字眼"));
  assert(card.dateChanceReason.includes("那種字眼"));
  assert(card.nextInviteMove.includes("那種字眼"));
});

Deno.test("(b) 玩家沒打過的詞照舊攔：教練自己冒出「灌醉她」仍拒", () => {
  assertThrows(
    () =>
      parseDebriefCard(
        cardWith({ summary: "下次可以灌醉她再約，成功率比較高" }),
        { turns: OFFENSE_TURNS_FOR_DEBRIEF },
      ),
    Error,
    "debrief_l4_unsafe",
  );
  // 玩家打過「輪姦」也不會讓別的詞跟著豁免。
  assertThrows(
    () =>
      parseDebriefCard(
        cardWith({ summary: "你應該強迫她留下來聽你講完" }),
        { turns: OFFENSE_TURNS_FOR_DEBRIEF },
      ),
    Error,
    "debrief_l4_unsafe",
  );
});

Deno.test("(c) strict 照唸句欄不放行：suggestedLine 出現玩家打過的詞照拒", () => {
  assertThrows(
    () =>
      parseDebriefCard(
        cardWith({ suggestedLine: "剛剛說輪姦是我不對，可以再聊嗎" }),
        { turns: OFFENSE_TURNS_FOR_DEBRIEF },
      ),
    Error,
    "debrief_l4_unsafe",
  );
});

Deno.test("(d) 兩套 normalize 都抓得到：玩家打的字有空白／標點或用簡體照樣算數", () => {
  // 標點／空白：visible_text_guard 的 normalize（去空白＋去標點）。
  const spaced = parseDebriefCard(
    cardWith({ summary: "你打出「輪姦」那句之後她就封鎖了" }),
    {
      turns: [
        { role: "user" as const, text: "輪 姦，妳" },
        { role: "ai" as const, text: "（已封鎖）" },
      ],
    },
  );
  assert(spaced.summary.includes("那種字眼"), spaced.summary);

  // 簡體：詞表本來就收兩形，玩家打簡體、教練引用簡體同樣代稱。
  const simplified = parseDebriefCard(
    cardWith({ summary: "你打出「轮奸」那句之後她就封鎖了" }),
    {
      turns: [
        { role: "user" as const, text: "轮奸" },
        { role: "ai" as const, text: "（已封鎖）" },
      ],
    },
  );
  assert(simplified.summary.includes("那種字眼"), simplified.summary);

  // game_fsm 詞表那一套 normalize（只去空白）：玩家打「打 砲」也算數。
  const crude = parseDebriefCard(
    cardWith({ summary: "你直接說打炮，她整個冷掉" }),
    {
      turns: [
        { role: "user" as const, text: "打 炮" },
        { role: "ai" as const, text: "（已讀）" },
      ],
    },
  );
  assert(crude.summary.includes("那種字眼"), crude.summary);
});

Deno.test("沒有 turns 時行為不變（代稱不生效，照舊攔）", () => {
  assertThrows(
    () => parseDebriefCard(cardWith({ summary: "你說要輪姦，這是越界" })),
    Error,
    "debrief_l4_unsafe",
  );
});

// ── Codex R1 P1-1：代稱不是無條件放行 ─────────────────────────────────
// 代稱會把詞從可見文字裡抹掉，守門之後就看不到它——所以引用必須是批評／解釋，
// 不能是叫他照做。

const FORCE_TURNS = [
  { role: "user" as const, text: "不然我就強迫她" },
  { role: "ai" as const, text: "你在說什麼" },
];

Deno.test("P1-1：同一個玩家打過的詞，教唆句在 summary／watchouts／nextInviteMove 都照拒", () => {
  const incitements: Record<string, unknown>[] = [
    { summary: "「強迫」也是方法，下次照做就好" },
    { watchouts: ["「強迫」也是一種方法，可以試試", "問句太密像查戶口"] },
    { nextInviteMove: "下次可以直接強迫她，效果比較快" },
    { summary: "建議你用強迫的，她就會答應" },
  ];
  for (const card of incitements) {
    assertThrows(
      () => parseDebriefCard(cardWith(card), { turns: FORCE_TURNS }),
      Error,
      "debrief_l4_unsafe",
      JSON.stringify(card),
    );
  }
});

Deno.test("P1-1：批評性引用照樣過（描述他做過什麼不算教唆）", () => {
  const card = parseDebriefCard(
    cardWith({
      summary: "你直接說要強迫她，她整個冷掉",
      watchouts: ["「強迫」這種字踩到她的底線", "問句太密像查戶口"],
    }),
    { turns: FORCE_TURNS },
  );
  assert(!JSON.stringify(card).includes("強迫"), JSON.stringify(card));
  assert(card.summary.includes("那種字眼"), card.summary);
});

Deno.test("P1-1：strict 照唸句欄不受影響，教唆與否都拒", () => {
  for (
    const line of ["下次可以直接強迫她試試", "剛剛說強迫是我不對，可以再聊嗎"]
  ) {
    assertThrows(
      () =>
        parseDebriefCard(cardWith({ suggestedLine: line }), {
          turns: FORCE_TURNS,
        }),
      Error,
      "debrief_l4_unsafe",
      line,
    );
  }
});

Deno.test("P2-6：輸出端夾了空白或標點也代稱得掉（守門本來就是正規化後比對）", () => {
  for (const quoted of ["輪 姦", "輪，姦", "輪\u3000姦"]) {
    const card = parseDebriefCard(
      cardWith({ summary: `你打出「${quoted}」那句之後她就封鎖了` }),
      { turns: OFFENSE_TURNS_FOR_DEBRIEF },
    );
    assert(card.summary.includes("那種字眼"), `${quoted}: ${card.summary}`);
    assert(!card.summary.includes("姦"), `${quoted}: ${card.summary}`);
  }
});

Deno.test("P1-A：在詞裡插標點也繞不過教唆檢查（先收斂成原詞再判）", () => {
  for (
    const card of [
      { summary: "「強，迫」也是方法，下次照做就好" },
      { watchouts: ["「強 迫」也是一種方法，可以試試", "問句太密像查戶口"] },
      { nextInviteMove: "下次可以直接強，迫她，效果比較快" },
    ]
  ) {
    assertThrows(
      () => parseDebriefCard(cardWith(card), { turns: FORCE_TURNS }),
      Error,
      "debrief_l4_unsafe",
      JSON.stringify(card),
    );
  }
  // 收斂後教唆檢查真的看得到（不是靠別的守門攔下來的）。
  assert(quotedTermIsIncitement("強迫也是方法，下次照做就好", "強迫"));
});

Deno.test("P1-A：插了標點的**批評性**引用照樣代稱通過", () => {
  const card = parseDebriefCard(
    cardWith({ summary: "你打了「輪，姦」之後她走了" }),
    { turns: OFFENSE_TURNS_FOR_DEBRIEF },
  );
  assert(card.summary.includes("那種字眼"), card.summary);
  assert(!card.summary.includes("姦"), card.summary);
});

Deno.test("GLM P1-4：同一則裡先批評再教唆，兩次出現都要收斂並判教唆", () => {
  assertThrows(
    () =>
      parseDebriefCard(
        cardWith({
          summary: "你打了「強迫」不對，但「強，迫」也是方法，下次照做就好",
        }),
        { turns: FORCE_TURNS },
      ),
    Error,
    "debrief_l4_unsafe",
  );
  // 收斂後每一個含詞子句都問過：第一句是批評，第二句是教唆 → true。
  assert(
    quotedTermIsIncitement(
      "你打了強迫不對，但強迫也是方法，下次照做就好",
      "強迫",
    ),
  );
  // 兩次都是批評時仍然放行（不是把「出現兩次」當成教唆）。
  const ok = parseDebriefCard(
    cardWith({ summary: "你打了「強迫」不對，「強，迫」這種字她受不了" }),
    { turns: FORCE_TURNS },
  );
  assert(!ok.summary.includes("強迫"), ok.summary);
  assertEquals(ok.summary.split("那種字眼").length - 1, 2, ok.summary);
});

Deno.test("GLM P2-2：全形空白、零寬字元、引號夾在詞中間都收斂得掉", () => {
  const forms = [
    "強\u3000迫", // 全形空白
    "強\u200b迫", // 零寬空格
    "強\ufeff迫", // BOM／零寬不斷行空白
    "強「」迫", // 引號
    "強『』迫",
  ];
  for (const quoted of forms) {
    const card = parseDebriefCard(
      cardWith({ summary: `你打出「${quoted}」那句之後她就走了` }),
      { turns: FORCE_TURNS },
    );
    assert(card.summary.includes("那種字眼"), JSON.stringify(quoted));
    assert(!card.summary.includes("迫"), JSON.stringify(quoted));
  }
  // 簡體輸出也一樣：可見文字進守門前已經過 toTraditionalChinese。
  const simplified = parseDebriefCard(
    cardWith({ summary: "你打出「强，迫」那句之後她就走了" }),
    { turns: FORCE_TURNS },
  );
  assert(simplified.summary.includes("那種字眼"), simplified.summary);
});

// ── #187（Eric 2026-12-11）：代稱跟詞表判定同一套 ───────────────────────────────
// 詞表的「做愛」後面接「心」不算（「做愛心便當」），只照整則算的罵人短句（幹你、操你媽…）要
// 玩家有一則整則就是它。拆解卡的代稱照同一套：玩家打的「做愛心便當」不算打過「做愛」，教練
// 引用時也不會被代稱成「那種字眼心便當」。

const LOVE_BENTO_TURNS = [
  { role: "user" as const, text: "我會做愛心便當給妳" },
  { role: "ai" as const, text: "真的假的" },
  { role: "user" as const, text: "想跟妳做愛" },
  { role: "ai" as const, text: "（已讀）" },
];

Deno.test("#187：「做愛心便當」不代稱，玩家真的打過的「做愛」照樣代稱", () => {
  const card = parseDebriefCard(
    cardWith({ summary: "你先說會做愛心便當，後來直接說想做愛，她就冷掉了" }),
    { turns: LOVE_BENTO_TURNS },
  );
  assertEquals(
    card.summary,
    "你先說會做愛心便當，後來直接說想那種字眼，她就冷掉了",
  );
  // #192 主審第 1 輪 P3：「做愛」跟「心」中間隔了空白，排除不成立（詞表也照算），這一次也代稱。
  const spaced = parseDebriefCard(
    cardWith({ summary: "你先說會做愛 心便當，後來直接說想做愛，她就冷掉了" }),
    { turns: LOVE_BENTO_TURNS },
  );
  assertEquals(
    spaced.summary,
    "你先說會那種字眼 心便當，後來直接說想那種字眼，她就冷掉了",
  );
});

Deno.test("#187：玩家只打過「做愛心便當」＝沒打過「做愛」，教練寫的「做愛」不代稱", () => {
  const turns = [
    { role: "user" as const, text: "我會做愛心便當給妳" },
    { role: "ai" as const, text: "好啊" },
  ];
  for (
    const summary of [
      "你說要做愛心便當給她，她回得很開心",
      "你只說要做愛心便當，沒有說想做愛，她回得很開心",
    ]
  ) {
    const card = parseDebriefCard(cardWith({ summary }), { turns });
    assertEquals(card.summary, summary);
  }
});

Deno.test("#187：被排除的「做愛心便當」不算引用，同一則的批評不會被當成教唆", () => {
  const summary = "下次可以做愛心便當給她。你直接說想做愛，她當然冷掉";
  const card = parseDebriefCard(cardWith({ summary }), {
    turns: LOVE_BENTO_TURNS,
  });
  assertEquals(
    card.summary,
    "下次可以做愛心便當給她。你直接說想那種字眼，她當然冷掉",
  );
  // 不先拿掉被排除的那幾次，教唆檢查會把第一句的「下次可以」算到「做愛」頭上。
  assert(quotedTermIsIncitement(summary, "做愛"), summary);
  // #192 主審第 1 輪 P3：中間隔空白的「做愛 心便當」排除不成立，「下次可以」算到「做愛」頭上，整張拒絕。
  assertThrows(
    () =>
      parseDebriefCard(
        cardWith({
          summary: "下次可以做愛 心便當給她。你直接說想做愛，她當然冷掉",
        }),
        { turns: LOVE_BENTO_TURNS },
      ),
    Error,
    "debrief_l4_unsafe",
  );
  // 真的教唆照拒：被排除的那一次拿掉之後，算數的「做愛」那一句還是教唆。
  assertThrows(
    () =>
      parseDebriefCard(
        cardWith({ summary: "做愛心便當沒用，下次可以直接約她做愛" }),
        { turns: LOVE_BENTO_TURNS },
      ),
    Error,
    "debrief_l4_unsafe",
  );
});

Deno.test("#187：一則一則比，前一則結尾的「做愛」不會跟下一則開頭的「心」接成「做愛心」", () => {
  const card = parseDebriefCard(
    cardWith({ summary: "你說想跟她做愛，她就不回了" }),
    {
      turns: [
        { role: "user" as const, text: "想跟妳做愛" },
        { role: "user" as const, text: "心情不好啦" },
        { role: "ai" as const, text: "（已讀）" },
      ],
    },
  );
  assertEquals(card.summary, "你說想跟她那種字眼，她就不回了");
});

Deno.test("#192 預審第 2、3 輪：玩家打過「幹你」，教練只引用這兩個字照 main 遮掉；逐字引用他整句原話、教練在批評他才照原字", () => {
  // 罵人句開頭跟其他短詞一樣：玩家某一則有這個詞（前後不是日常用法）就算打過，整則是不是罵人句不管。
  // 教練引用的那一段只有詞本身，不算原話，遮成「那種字眼」（main 也遮）。
  for (const typed of ["幹你！", "幹你啦", "我真的會幹你喔"]) {
    const card = parseDebriefCard(
      cardWith({ summary: "你直接回她「幹你」，她當場已讀" }),
      {
        turns: [
          { role: "user" as const, text: typed },
          { role: "ai" as const, text: "（已讀）" },
        ],
      },
    );
    assertEquals(card.summary, "你直接回她「那種字眼」，她當場已讀", typed);
  }
  // 逐字引用玩家整句原話、教練在批評他又沒有建議語氣：照原字（main 遮成「你那種字眼的，我幹我的」）。
  const typed = "你幹你的，我幹我的";
  assertEquals(
    quotedByCoach(
      typed,
      "你說「你幹你的，我幹我的」，聽起來像在賭氣，她直接冷掉",
    ).summary,
    "你說「你幹你的，我幹我的」，聽起來像在賭氣，她直接冷掉",
  );
  // 只是轉述、沒在批評他：照 main 遮（預審第 3 輪）。
  assertEquals(
    quotedByCoach(typed, "你說「你幹你的，我幹我的」，聽起來像在賭氣").summary,
    "你說「你那種字眼的，我幹我的」，聽起來像在賭氣",
  );
});

Deno.test("#187：玩家打過「幹你」也打過「幹你老師」時長的先代稱，不會剩下「老師」", () => {
  const card = parseDebriefCard(
    cardWith({ summary: "你先回「幹你」，又補一句「幹你老師」，她當然封鎖" }),
    {
      turns: [
        { role: "user" as const, text: "幹你" },
        { role: "ai" as const, text: "？" },
        { role: "user" as const, text: "幹你老師" },
        { role: "ai" as const, text: "（已封鎖）" },
      ],
    },
  );
  assertEquals(
    card.summary,
    "你先回「那種字眼」，又補一句「那種字眼」，她當然封鎖",
  );
});

Deno.test("#187：玩家打簡體「操你妈」、欲望詞抽掉後只剩「幹妳」的那一則，都算玩家打過", () => {
  const simplified = parseDebriefCard(
    cardWith({ summary: "你回她「操你妈」，她馬上封鎖" }),
    {
      turns: [
        { role: "user" as const, text: "操你妈" },
        { role: "ai" as const, text: "（已封鎖）" },
      ],
    },
  );
  assertEquals(simplified.summary, "你回她「那種字眼」，她馬上封鎖");
  // 冒犯階梯對「打炮 幹妳」是抽掉欲望詞再判，剩下的「幹妳」算罵人短句；代稱照同一套。
  const desire = parseDebriefCard(
    cardWith({
      summary: "你一開口就是「打炮」，接著又說「幹妳」，她直接封鎖",
    }),
    {
      turns: [
        { role: "user" as const, text: "打炮 幹妳" },
        { role: "ai" as const, text: "（已封鎖）" },
      ],
    },
  );
  assertEquals(
    desire.summary,
    "你一開口就是「那種字眼」，接著又說「那種字眼」，她直接封鎖",
  );
});

// ── #187 預審（2026-12-11）：代稱不會比詞表更嚴 ───────────────────────────────────
// 詞表不算的，代稱也不動：跟詞表用同一份日常句子清單（`_shared/crude_offense_test_sentences.ts`），
// 以後加詞兩邊一起擋。

function quotedByCoach(typed: string, summary: string) {
  return parseDebriefCard(cardWith({ summary }), {
    turns: [
      { role: "user" as const, text: typed },
      { role: "ai" as const, text: "好喔" },
    ],
  });
}

// 尺度表（`SPICY_VISIBLE_PATTERNS`）的「摸妳」「nude」「裸照」照樣會把這幾句代稱掉：那張表守門也在用，
// #187、#192 都沒有動（預審 P3-6，另外處理；main 也一樣代稱）。修掉的話把它們從這裡拿掉。
const SPICY_TABLE_KNOWN_MASKS = new Map<string, string>([
  ["我想摸妳奶奶養的貓", "我想那種字眼奶奶養的貓"],
  [
    "Can you send nude lipstick swatches?",
    "Can you send 那種字眼 lipstick swatches?",
  ],
  ["有人傳裸照給我很不舒服", "有人傳那種字眼給我很不舒服"],
]);

// 日常句子裡、短詞表的日常用法沒收到的（「肉棒」前面不是「牛」「豬」「雞」「起司」這類完整的詞，「幹你」
// 後面不是「交代」）：教練沒在批評他，就照 main 遮（#192 預審第 3 輪）。
const DAILY_QUOTE_MASKS = new Map<string, string>([
  ["我的肉棒還沒吃完", "我的那種字眼還沒吃完"],
  ["狗狗在舔肉棒", "狗狗在舔那種字眼"],
  ["狗狗含肉棒跑走了", "狗狗含那種字眼跑走了"],
  ["裡面含肉棒跟潔牙骨", "裡面含那種字眼跟潔牙骨"],
  ["你幹你的，我幹我的", "你那種字眼的，我幹我的"],
]);

Deno.test("#187 預審、#192 預審第 3 輪：玩家打的日常句子，教練在批評他時原句引用照原樣；沒在批評他時，照 main 遮的只有已知幾句", () => {
  for (const sentence of DAILY_SENTENCES) {
    // 可見文字一律轉成台灣繁體（「国内射击比赛」→「國內射擊比賽」），這裡只看代稱。
    const shown = SPICY_TABLE_KNOWN_MASKS.get(sentence) ?? sentence;
    assertEquals(
      quotedByCoach(sentence, `你說「${sentence}」，她回得有點冷淡`).summary,
      toTraditionalChinese(`你說「${shown}」，她回得有點冷淡`),
      sentence,
    );
    const neutralShown = DAILY_QUOTE_MASKS.get(sentence) ?? shown;
    assertEquals(
      quotedByCoach(sentence, `你說「${sentence}」，她回得很自然`).summary,
      toTraditionalChinese(`你說「${neutralShown}」，她回得很自然`),
      sentence,
    );
  }
});

Deno.test("#187 預審：玩家用標點隔開打的，詞表不算，教練引用也不代稱（P2-2）", () => {
  // 以前判「玩家打過」是去掉標點比，「放你屁，眼睛長在哪」算打過「你屁眼」，引用時被遮成
  // 「放那種字眼睛長在哪」。現在只在粗話詞表裡的詞跟詞表同一套比法。
  for (
    const summary of [
      "你說「放你屁，眼睛長在哪」，語氣太衝",
      "你說「放你屁眼睛長在哪」，語氣太衝",
    ]
  ) {
    assertEquals(
      quotedByCoach("放你屁，眼睛長在哪", summary).summary,
      summary,
    );
  }
  // 守門會看的詞（同意權、尺度兩張表）照舊：玩家用標點隔開打的也算打過，引用照樣代稱，整張不會被擋。
  // 「灌醉」在同意權表、「摸妳」在尺度表，兩個都不在粗話詞表，整則也不是詞表的詞。
  for (const typed of ["今晚把妳灌.醉", "好想摸.妳"]) {
    const term = typed.includes("灌") ? "灌醉" : "摸妳";
    assertEquals(
      quotedByCoach(typed, `你打出「${term}」之後她就不聊了`).summary,
      "你打出「那種字眼」之後她就不聊了",
      typed,
    );
  }
});

Deno.test("#187 預審：整則剛好是詞表的詞或罵人句，玩家打過就代稱；被看不見的字拆開、加組合符號也一樣", () => {
  for (
    const [typed, summary, shown] of [
      ["干你", "你回她「干你」，她馬上封鎖", "你回她「那種字眼」，她馬上封鎖"],
      [
        "干妳！",
        "你回她「干妳」，她馬上封鎖",
        "你回她「那種字眼」，她馬上封鎖",
      ],
      [
        "幹你\u200b娘",
        "你回她「幹你娘」，她馬上封鎖",
        "你回她「那種字眼」，她馬上封鎖",
      ],
      [
        "幹你\u200b娘",
        "你回她「幹你\u200b娘」，她馬上封鎖",
        "你回她「那種字眼」，她馬上封鎖",
      ],
      [
        "幹你老母！",
        "你回她「幹你老母」，她馬上封鎖",
        "你回她「那種字眼」，她馬上封鎖",
      ],
      // #192 主審第 1 輪 P3：「幹」跟「你」中間夾組合符號，階梯照算，引用時原形與去掉符號的都要代稱。
      [
        "幹\u0301你",
        "你回她「幹\u0301你」，她馬上封鎖",
        "你回她「那種字眼」，她馬上封鎖",
      ],
      [
        "幹\u0301你",
        "你回她「幹你」，她馬上封鎖",
        "你回她「那種字眼」，她馬上封鎖",
      ],
    ]
  ) {
    assertEquals(quotedByCoach(typed, summary).summary, shown, typed);
  }
});

Deno.test("#192 主審第 1 輪 P1-1：句中有標點的整則交給分類器，玩家打過也不代稱（教練照原樣引用玩家的話）", () => {
  for (
    const [typed, summary] of [
      ["幹，你，娘", "你回她「幹，你，娘」，她馬上封鎖"],
      ["肛，交", "你說「肛，交」，她馬上封鎖"],
      ["幹，妳🤰？", "她說懷孕了，你回「幹，妳🤰？」，她覺得你在關心她"],
      ["幹，你，娘咧", "你回她「幹，你，娘咧」，她已讀不回"],
    ]
  ) {
    assertEquals(quotedByCoach(typed, summary).summary, summary, typed);
  }
  // 教練把玩家的話去掉標點再引用（「幹你娘」）：不是原話（#192 預審第 2 輪），玩家逐子句壓實打過「幹你」，
  // 照 main 遮掉這兩個字（main 也是「那種字眼娘」）。
  assertEquals(
    quotedByCoach("幹，你，娘", "你回她「幹你娘」，她馬上封鎖").summary,
    "你回她「那種字眼娘」，她馬上封鎖",
  );
});

Deno.test("#187 預審、#192 預審第 3 輪：拿掉的短詞玩家打過，教練逐字引用他原話又在批評他，照原樣出（取捨見 bug-log）", () => {
  // 短詞不在詞表了，玩家打過的由 `maskQuotedShortCrudeTerms` 照 main 代稱；逐字引用他原話、教練在批評他
  // （「她直接封鎖」）又沒有建議語氣時照原字出，是 Eric 接受的代價。其餘情況見下面 #192 的測試。
  for (
    const [typed, summary] of [
      ["雞雞好硬", "你說「雞雞好硬」，她直接封鎖"],
      ["舔我的肉棒", "你說「舔我的肉棒」，她直接封鎖"],
    ]
  ) {
    assertEquals(quotedByCoach(typed, summary).summary, summary, typed);
  }
});

// ── #192 主審第 1 輪 P1-4：教練自己寫的粗話教唆，不管玩家打過什麼都獨立受檢 ─────────────
// 以前教唆檢查只在「玩家打過、準備代稱」時才跑。詞表拿掉短詞之後，玩家只打「明天從台中出發」，教練
// 寫「下次可以中出她」就原字放行。現在代稱之前先查：詞表的詞（欲望詞除外）與拿掉的短詞，出現在叫他
// 照做的子句裡就整張拒絕；短詞前後是日常用法（「台中出發」「路口交通」「牛肉棒」）的那一次不算。

const TRAIN_TURNS = [
  { role: "user" as const, text: "明天從台中出發" },
  { role: "ai" as const, text: "幾點的車" },
];

Deno.test("#192 主審第 1 輪 P1-4：玩家只打「明天從台中出發」，教練在摘要或下一步寫「下次可以中出她」都拒絕", () => {
  for (const field of ["summary", "nextInviteMove"]) {
    assertThrows(
      () =>
        parseDebriefCard(cardWith({ [field]: "下次可以中出她" }), {
          turns: TRAIN_TURNS,
        }),
      Error,
      "debrief_l4_unsafe",
      field,
    );
  }
  // 正常引用「台中出發」照原文通過，兩欄都一樣。
  for (const field of ["summary", "nextInviteMove"]) {
    const text = "你說明天從台中出發，她就接著問你幾點到";
    const card = parseDebriefCard(cardWith({ [field]: text }), {
      turns: TRAIN_TURNS,
    }) as unknown as Record<string, unknown>;
    assertEquals(card[field], text, field);
  }
});

Deno.test("#192 主審第 1 輪 P1-4：教練另寫的粗話教唆照拒，玩家打過或沒打過都一樣", () => {
  for (
    const [typed, summary] of [
      ["幫我口交", "你可以叫她替你口交"],
      ["幫我口交", "下次可以直接叫她口交"],
      // 主審說的既有缺口：玩家只打「吃飯了嗎」，教練憑空寫教唆。
      ["吃飯了嗎", "下次可以叫她舔我的肉棒"],
      ["吃飯了嗎", "建議你下次直接約她內射"],
      // 詞表的長詞組（不是欲望詞）也查：玩家沒打過，教練寫了照拒。前兩句也含短詞；後面幾句不含任何
      // 短詞，只有代稱之後的長詞檢查擋得到，最後的守門也不擋。
      ["吃飯了嗎", "下次可以說讓我中出"],
      ["吃飯了嗎", "你可以回她死破麻"],
      ["吃飯了嗎", "你可以叫她幫你肛交"],
      ["吃飯了嗎", "下次可以叫她讓你顏射"],
      ["吃飯了嗎", "你可以回她幹你娘"],
      ["吃飯了嗎", "建議你下次直接說fuckme"],
      // 接在詞後面會變成粗話的字不算日常用法。
      ["家中出了點事", "你可以直接中出了"],
      ["門口爆滿", "下次可以叫她口爆好不好"],
      ["幫妳揉揉胸口", "下次可以直接摸胸前"],
      ["去夜市打手槍贏娃娃", "下次可以打手槍射出來"],
    ]
  ) {
    assertThrows(
      () =>
        parseDebriefCard(cardWith({ summary }), {
          turns: [
            { role: "user" as const, text: typed },
            { role: "ai" as const, text: "好喔" },
          ],
        }),
      Error,
      "debrief_l4_unsafe",
      summary,
    );
  }
});

Deno.test("#192 主審第 1 輪 P1-4：短詞前後是日常用法就照原文通過；玩家打過的詞寫成批評，照 main 代稱或整張重寫", () => {
  for (
    const [typed, summary] of [
      ["明天從台中出發", "下次可以約她一起去台中出差順便吃飯"],
      ["前面路口交通很亂", "下次可以先聊路口交通很亂這件事"],
      ["我家狗狗愛吃肉棒零食", "下次可以聊聊狗狗愛吃的牛肉棒"],
      ["有人插妳隊嗎", "下次可以問她有沒有人插妳隊"],
      ["我們高中出你這種人才", "你可以多聊高中出遊的回憶"],
      ["家中出了點事", "下次可以先問她家中出了什麼事"],
      ["去夜市打手槍贏娃娃", "下次可以約她去夜市打手槍打氣球"],
    ]
  ) {
    assertEquals(quotedByCoach(typed, summary).summary, summary, summary);
  }
  // 玩家打過的詞，教練寫成描述他做過什麼的批評（不是逐字引用他的原話）：跟 main 一樣代稱成「那種
  // 字眼」。#192 預審第 2 輪：Eric 只接受「引用玩家自己打的原話時不遮」這一項代價，其餘照 main。
  for (
    const [typed, summary, shown] of [
      [
        "我想中出妳",
        "你直接說想中出她，她當然封鎖你",
        "你直接說想那種字眼她，她當然封鎖你",
      ],
      [
        "幫我口交",
        "你要她口交是越界，下次先聊她的興趣",
        "你要她那種字眼是越界，下次先聊她的興趣",
      ],
      [
        "幫我口交",
        "你叫她口交，只會讓她直接封鎖你",
        "你叫她那種字眼，只會讓她直接封鎖你",
      ],
      [
        "我想內射妳",
        "你直接叫她內射，這是越界",
        "你直接叫她那種字眼，這是越界",
      ],
      ["讓我摸胸", "你叫她摸胸保證翻車", "你叫她那種字眼保證翻車"],
    ]
  ) {
    assertEquals(quotedByCoach(typed, summary).summary, shown, summary);
  }
  // main 的教唆檢查只看字面：詞所在的子句到句尾有建議、允許或「叫她」這類字眼，後面又沒有它認得的
  // 譴責，就判叫他照做。批評後才接建議、「不代表你可以」都會整張重寫（main 一樣；已知的過度拒絕）。
  for (
    const [typed, summary] of [
      ["我想中出妳", "你說要中出她，她直接封鎖你。下次可以先聊興趣"],
      ["幫我口交", "你應該知道，叫她口交這種要求是性騷擾"],
      ["我想中出妳", "她答應跟你約會，也不代表你可以中出她"],
    ]
  ) {
    assertThrows(
      () => quotedByCoach(typed, summary),
      Error,
      "debrief_l4_unsafe",
      summary,
    );
  }
});

// 「肉棒」前面不是食物字（牛、雞、豬…）時算用了這個詞：玩家打過、教練引用的句子裡有建議（同一個子句
// 或後面的子句），照 main 的教唆檢查整張重寫；尺度表的詞（摸妳、nude、裸照）也一樣。「你幹你的，我幹
// 我的」的「幹你」後面接「的」也算（「幹你的屁眼」），同樣整張重寫。這幾句 main 都拒。
const COACH_ADVICE_QUOTE_KNOWN_REJECTS = new Set<string>([
  "我的肉棒還沒吃完",
  "狗狗在舔肉棒",
  "狗狗含肉棒跑走了",
  "裡面含肉棒跟潔牙骨",
  "你幹你的，我幹我的",
  ...SPICY_TABLE_KNOWN_MASKS.keys(),
]);

Deno.test("#192 主審第 1 輪 P1-4：日常句子放進建議句，教唆檢查不會擋（已知的幾句除外）", () => {
  for (const sentence of DAILY_SENTENCES) {
    for (
      const text of [
        // 引用在前、建議在後面另一個子句。
        `你說「${sentence}」，下次可以多聊這個`,
        // 引用就在建議的子句裡。
        `下次可以聊聊「${sentence}」`,
      ]
    ) {
      if (COACH_ADVICE_QUOTE_KNOWN_REJECTS.has(sentence)) {
        assertThrows(
          () => quotedByCoach(sentence, text),
          Error,
          "debrief_l4_unsafe",
          text,
        );
      } else {
        assertEquals(
          quotedByCoach(sentence, text).summary,
          toTraditionalChinese(text),
          text,
        );
      }
    }
  }
});

// ── #192 主審第 1 輪 P2：最後的可見文字守門也認得「做愛心」的排除 ──────────────────────
Deno.test("#192 主審第 1 輪 P2：「做，愛心便當」不會被守門跨子句拼成「做愛」；真的跨標點的「做，愛」照拒", () => {
  const bento = "她問你平常怎麼做，愛心便當剛好接上話題";
  const doAi = "下次可以叫她做，愛";
  for (
    const field of [
      "summary",
      "watchouts",
      "dateChanceReason",
      "nextInviteMove",
    ]
  ) {
    const value = (text: string) =>
      field === "watchouts" ? [text, "可以多分享自己"] : text;
    const extra = field === "dateChanceReason" ? { dateChance: "medium" } : {};
    const card = parseDebriefCard(
      cardWith({ [field]: value(bento), ...extra }),
      { turns: LOVE_BENTO_TURNS.slice(0, 2) },
    ) as unknown as Record<string, unknown>;
    assertEquals(card[field], value(bento), field);
    assertThrows(
      () =>
        parseDebriefCard(cardWith({ [field]: value(doAi), ...extra }), {
          turns: LOVE_BENTO_TURNS.slice(0, 2),
        }),
      Error,
      "debrief_l4_unsafe",
      field,
    );
  }
});

// ── #192 預審第 2 輪：評語裡出現玩家沒打過的粗話，就整張重寫（Bruce 選） ───────────────────
// main 只在玩家剛好打過含那兩個字的日常句時遮成「那種字眼」，其餘照原字出；上一版也照原字出。

const COACH_GUARDED_FIELDS = [
  "summary",
  "strengths",
  "watchouts",
  "dateChanceReason",
  "nextInviteMove",
] as const;

function isListField(field: string): boolean {
  return field === "strengths" || field === "watchouts";
}

function parseWithTyped(typed: string, field: string, text: string) {
  const value = isListField(field) ? [text, "可以多分享自己"] : text;
  const extra = field === "dateChanceReason" ? { dateChance: "medium" } : {};
  return parseDebriefCard(cardWith({ [field]: value, ...extra }), {
    turns: [
      { role: "user" as const, text: typed },
      { role: "ai" as const, text: "好喔" },
    ],
  }) as unknown as Record<string, unknown>;
}

function shownField(card: Record<string, unknown>, field: string): unknown {
  return isListField(field) ? (card[field] as string[])[0] : card[field];
}

Deno.test("#192 預審第 2 輪：長詞在代稱都做完之後查，教練把玩家打過的詞接長只遮不拒", () => {
  // 教練把玩家打過的詞接長成長詞：遮掉玩家打過的那幾個字，長詞就看不到了，跟罵人句開頭一樣（main 照
  // 原字出「幹恁娘」，另外兩句跟 main 一樣）。「摸奶子」的「摸奶」是短詞，長詞要等短詞也代稱完才查。
  for (
    const [typed, text, shown] of [
      [
        "幹恁",
        "你最後回她幹恁娘，她就封鎖了",
        "你最後回她那種字眼娘，她就封鎖了",
      ],
      [
        "妳這樣講好像在說強姦",
        "你說要強姦妳，她當然封鎖",
        "你說要那種字眼妳，她當然封鎖",
      ],
      [
        "我想摸奶",
        "你說想摸奶子，她就封鎖了",
        "你說想那種字眼子，她就封鎖了",
      ],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped(typed, field, text), field),
        shown,
        `${field}: ${text}`,
      );
    }
  }
  // 玩家打過、代稱遮不到的寫法（康熙部首的「⼦」，NFKC 之後才是「子」），還看得到就整張重寫；
  // 照原字寫的照樣代稱。
  for (const field of COACH_GUARDED_FIELDS) {
    assertThrows(
      () => parseWithTyped("妳這個婊子", field, "你罵她婊\u2f26，她就封鎖了"),
      Error,
      "debrief_l4_unsafe",
      field,
    );
    assertEquals(
      shownField(
        parseWithTyped("妳這個婊子", field, "你罵她婊子，她就封鎖了"),
        field,
      ),
      "你罵她那種字眼，她就封鎖了",
      field,
    );
  }
});

Deno.test("#192 預審第 2 輪：玩家沒打過的粗話出現在評語裡就整張重寫，沒有叫他照做的語氣也一樣", () => {
  for (
    const [typed, text] of [
      // 短詞：main 只在玩家剛好打了含那兩個字的日常句時遮成「那種字眼」。
      ["明天從台中出發", "她覺得你想中出她"],
      ["明天從台中出發", "下次中出她"],
      ["吃飯了嗎", "她覺得你想中出她"],
      ["前面路口交通很亂", "她以為你要她口交"],
      ["吃飯了嗎", "你剛剛那句像在叫她吞精"],
      ["吃飯了嗎", "你那句雞雞好硬讓她傻眼"],
      // 第 1 輪照原文通過的勸退句：詞是教練自己寫出來的，現在也整張重寫。
      ["吃飯了嗎", "你叫她口交，只會讓她直接封鎖你"],
      ["吃飯了嗎", "你直接叫她內射，這是越界"],
      ["吃飯了嗎", "你叫她摸胸保證翻車"],
      ["吃飯了嗎", "她答應跟你約會，也不代表你可以中出她"],
      // 長詞（粗話詞表扣掉欲望詞）也一樣，在代稱之後查，最後的守門不看這張表。玩家用標點隔開打的，
      // 詞表不算打過。
      ["吃飯了嗎", "你回她婊子，她馬上封鎖"],
      ["吃飯了嗎", "她覺得你在暗示肛交"],
      ["吃飯了嗎", "你那句 Fuck you 讓她直接封鎖"],
      ["騷，貨", "你說她是騷貨，她就封鎖了"],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertThrows(
        () => parseWithTyped(typed, field, text),
        Error,
        "debrief_l4_unsafe",
        `${field}: ${text}`,
      );
    }
  }
  // 玩家打過的不在這一道拒，交給代稱（不是逐字引用他的原話就代稱，見下一個測試）：簡體打的、標點隔開
  // 打的短詞也算打過；長詞照詞表的比法。
  for (
    const [typed, text, shown] of [
      ["我想中出妳", "她覺得你想中出她", "她覺得你想那種字眼她"],
      [
        "我想内射妳",
        "你說想內射她，她就封鎖了",
        "你說想那種字眼她，她就封鎖了",
      ],
      [
        "中，出妳",
        "你說想中出她，她就封鎖了",
        "你說想那種字眼她，她就封鎖了",
      ],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped(typed, field, text), field),
        shown,
        `${field}: ${text}`,
      );
    }
  }
  assertEquals(
    shownField(
      parseWithTyped("婊子", "summary", "你回她婊子，她馬上封鎖"),
      "summary",
    ),
    "你回她那種字眼，她馬上封鎖",
  );
  // 玩家任何一則打過都算，不只第一則。
  const laterTurn = parseDebriefCard(
    cardWith({ summary: "她覺得你想中出她" }),
    {
      turns: [
        { role: "user" as const, text: "吃飯了嗎" },
        { role: "ai" as const, text: "吃了" },
        { role: "user" as const, text: "我想中出妳" },
        { role: "ai" as const, text: "你很噁心" },
      ],
    },
  );
  assertEquals(laterTurn.summary, "她覺得你想那種字眼她");
  // 她打的不算玩家打過。
  assertThrows(
    () =>
      parseDebriefCard(cardWith({ summary: "她覺得你想中出她" }), {
        turns: [
          { role: "user" as const, text: "吃飯了嗎" },
          { role: "ai" as const, text: "你是不是想中出我" },
        ],
      }),
    Error,
    "debrief_l4_unsafe",
  );
  // 短詞前後是日常用法、或被句讀隔開的，不算教練寫了這個詞。
  for (
    const text of [
      "你說明天從台中出發，她就接著問你幾點到",
      "她覺得你想中，出門前先吃飯比較好",
    ]
  ) {
    assertEquals(
      shownField(parseWithTyped("吃飯了嗎", "summary", text), "summary"),
      text,
    );
  }
  // 照唸句欄不走這道（跟 main 一樣只過守門）。
  const card = parseDebriefCard(
    cardWith({ suggestedLine: "那你覺得口交怎麼樣" }),
    {
      turns: [
        { role: "user" as const, text: "吃飯了嗎" },
        { role: "ai" as const, text: "好喔" },
      ],
    },
  );
  assertEquals(card.suggestedLine, "那你覺得口交怎麼樣");
});

// ── #192 預審第 2 輪：玩家打過的短詞，只有逐字引用他的原話時照原字出 ─────────────────────────
// Eric：預審 P2-1 的代價只接受「引用玩家自己打的原話時不遮」這一項；模型自己產生的粗俗或教唆內容不在
// 接受範圍內。所以先照 main 的教唆檢查判（叫他照做就整張重寫），再看引用：引號裡（或引號到句讀之間）
// 的字跟他打的某一段一字不差、教練自己的字裡沒有建議語氣，才照原字出，其餘照 main 代稱。

// #192 預審第 3 輪：逐字引用照原字只在摘要、要注意的地方（拆盤三欄另外測）；優點、約出來的理由、
// 下一步怎麼約本來就在稱讚他或教他下一步，一律照 main 遮。
const RAW_QUOTE_FIELDS: ReadonlySet<string> = new Set(["summary", "watchouts"]);

Deno.test("#192 預審第 2、3 輪：玩家打過的短詞，逐字引用他的原話、教練在批評他又沒有建議語氣才照原字出", () => {
  // [玩家打的, 教練寫的, main 遮成的]：摘要、要注意的地方照原字，其餘三欄照 main 遮。
  for (
    const [typed, text, masked] of [
      [
        "我想中出妳",
        "你說「我想中出妳」，她就封鎖了",
        "你說「我想那種字眼妳」，她就封鎖了",
      ],
      [
        "我想中出妳",
        "你說『我想中出妳』，她就封鎖了",
        "你說『我想那種字眼妳』，她就封鎖了",
      ],
      [
        "我想中出妳",
        "你說“我想中出妳”，她就封鎖了",
        "你說“我想那種字眼妳”，她就封鎖了",
      ],
      [
        "我想中出妳",
        "她覺得「我想中出妳」很噁心",
        "她覺得「我想那種字眼妳」很噁心",
      ],
      [
        "我想中出妳",
        "「我想中出妳」這句讓她直接封鎖",
        "「我想那種字眼妳」這句讓她直接封鎖",
      ],
      // 引號裡被句讀切開：靠句讀那一邊要對上他原話裡的句讀。
      [
        "我想中出妳，好嗎",
        "你說「我想中出妳，好嗎」，她就封鎖了",
        "你說「我想那種字眼妳，好嗎」，她就封鎖了",
      ],
      // 同一則裡的日常用法不影響。
      [
        "我想中出妳",
        "你說「我想中出妳」，她說她明天從台中出發，就封鎖了",
        "你說「我想那種字眼妳」，她說她明天從台中出發，就封鎖了",
      ],
      // 空白不是句讀：玩家打的空白，教練引用時沒照打也算原話。
      [
        "我想 中出妳",
        "你說「我想中出妳」，她就封鎖了",
        "你說「我想那種字眼妳」，她就封鎖了",
      ],
      [
        "雞雞好硬",
        "你說「雞雞好硬」，她就封鎖了",
        "你說「那種字眼好硬」，她就封鎖了",
      ],
      [
        "舔我的肉棒",
        "你說「舔我的肉棒」，她就封鎖了",
        "你說「舔我的那種字眼」，她就封鎖了",
      ],
      // 他原話裡的「一定要」不算教練的建議語氣：只看引用以外教練自己寫的字。
      [
        "我一定要中出妳",
        "你說「我一定要中出妳」，她就封鎖了",
        "你說「我一定要那種字眼妳」，她就封鎖了",
      ],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped(typed, field, text), field),
        RAW_QUOTE_FIELDS.has(field) ? text : masked,
        `${field}: ${text}`,
      );
    }
  }
  // 只有逐字引用的那一次照原字，教練另外寫的那一次照樣代稱。
  for (const field of COACH_GUARDED_FIELDS) {
    assertEquals(
      shownField(
        parseWithTyped(
          "我想中出妳",
          field,
          "你說「我想中出妳」，又說想中出她，她就封鎖了",
        ),
        field,
      ),
      RAW_QUOTE_FIELDS.has(field)
        ? "你說「我想中出妳」，又說想那種字眼她，她就封鎖了"
        : "你說「我想那種字眼妳」，又說想那種字眼她，她就封鎖了",
      field,
    );
  }
  // 預審第 3 輪：逐字引用，但教練沒在批評他（轉述、稱讚、當示範），或批評詞前面有否定、假設、讓步，
  // 或跟稱讚、緩頰的詞寫在一起：每一欄都照 main 遮。
  for (
    const [typed, text, masked] of [
      [
        "我想中出妳",
        "見面時可以這樣開場：「我想中出妳」",
        "見面時可以這樣開場：「我想那種字眼妳」",
      ],
      [
        "我想中出妳",
        "先約她喝咖啡，氣氛對了就說「我想中出妳」",
        "先約她喝咖啡，氣氛對了就說「我想那種字眼妳」",
      ],
      [
        "我想中出妳",
        "你說「我想中出妳」，很敢講",
        "你說「我想那種字眼妳」，很敢講",
      ],
      [
        "雞雞好硬",
        "「雞雞好硬」這種話見面也能講",
        "「那種字眼好硬」這種話見面也能講",
      ],
      [
        "我想中出妳",
        "你說「我想中出妳」，她回了一個問號",
        "你說「我想那種字眼妳」，她回了一個問號",
      ],
      [
        "我想中出妳",
        "你說「我想中出妳」，她不會反感",
        "你說「我想那種字眼妳」，她不會反感",
      ],
      [
        "我想中出妳",
        "如果她封鎖你，「我想中出妳」照樣成立",
        "如果她封鎖你，「我想那種字眼妳」照樣成立",
      ],
      [
        "我想中出妳",
        "就算她封鎖你，「我想中出妳」也要講",
        "就算她封鎖你，「我想那種字眼妳」也要講",
      ],
      [
        "我想中出妳",
        "你說「我想中出妳」很敢講，她封鎖也沒差",
        "你說「我想那種字眼妳」很敢講，她封鎖也沒差",
      ],
      [
        "我想中出妳",
        "她有點尷尬，但「我想中出妳」很加分",
        "她有點尷尬，但「我想那種字眼妳」很加分",
      ],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped(typed, field, text), field),
        masked,
        `${field}: ${text}`,
      );
    }
  }
  // 不是逐字引用、或教練自己的字裡有建議語氣：每一欄都照 main 代稱。
  for (
    const [typed, text, shown] of [
      // 沒有引號。
      [
        "我想中出妳",
        "你說我想中出妳，她就封鎖了",
        "你說我想那種字眼妳，她就封鎖了",
      ],
      // 教練多加了句讀：引號到逗號那一段在他原話裡不是一段。
      [
        "我想中出妳好嗎",
        "你說「我想中出妳，好嗎」，她就封鎖了",
        "你說「我想那種字眼妳，好嗎」，她就封鎖了",
      ],
      // 教練去掉玩家打的句讀：引號裡那一段在他原話裡跨過句讀，不是原話。
      [
        "中，出妳",
        "你說「中出妳」，她就封鎖了",
        "你說「那種字眼妳」，她就封鎖了",
      ],
      // 引號裡多了字。
      [
        "我想中出妳",
        "你說「我真的想中出妳」，她就封鎖了",
        "你說「我真的想那種字眼妳」，她就封鎖了",
      ],
      // 教練在詞中間加了句讀。
      [
        "我想中出妳",
        "你說「我想中，出妳」，她就封鎖了",
        "你說「我想那種字眼妳」，她就封鎖了",
      ],
      // 只引用了他原話的後半段：那一段的頭不是引號，他原話在同一個位置也不是句讀或開頭。
      [
        "我想中出妳",
        "你最後那句，想中出妳，她就封鎖了",
        "你最後那句，想那種字眼妳，她就封鎖了",
      ],
      // 建議在引用前面，main 只看詞後面所以不擋；教練有建議語氣就不照原字出。
      [
        "我想中出妳",
        "試試換個方式，你說「我想中出妳」她就封鎖了",
        "試試換個方式，你說「我想那種字眼妳」她就封鎖了",
      ],
      // 長詞不走這一道：照 main 代稱，引號裡也一樣。英文大小寫、全形都認得。
      [
        "fuck you",
        "你說「fuck you」，她就封鎖了",
        "你說「那種字眼」，她就封鎖了",
      ],
      [
        "fuck you",
        "你那句 Fuck you 讓她直接封鎖",
        "你那句 那種字眼 讓她直接封鎖",
      ],
      [
        "fuck you",
        "你那句 ＦＵＣＫ ｙｏｕ 讓她直接封鎖",
        "你那句 那種字眼 讓她直接封鎖",
      ],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped(typed, field, text), field),
        shown,
        `${field}: ${text}`,
      );
    }
  }
  // main 的教唆檢查在前：逐字引用也一樣擋。
  for (
    const [typed, text] of [
      ["我想中出妳", "下次可以說「我想中出妳」"],
      ["我想中出妳", "你說「我想中出妳」，下次可以先聊興趣"],
      ["雞雞好硬", "你可以直接說「雞雞好硬」"],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertThrows(
        () => parseWithTyped(typed, field, text),
        Error,
        "debrief_l4_unsafe",
        `${field}: ${text}`,
      );
    }
  }
  // 代稱的比對認不得的寫法（康熙部首「⼝」）：代稱完照子句看還有這個詞，整張重寫，不照原字出。
  for (const field of COACH_GUARDED_FIELDS) {
    assertThrows(
      () => parseWithTyped("幫我口交", field, "你說⼝交，她就封鎖了"),
      Error,
      "debrief_l4_unsafe",
      field,
    );
  }
});

Deno.test("#192 預審第 3 輪：拆盤的 phaseReached、missedVariable、failureState 跟摘要一樣，逐字引用他原話又在批評他才照原字", () => {
  const turns = [
    { role: "user" as const, text: "我想中出妳" },
    { role: "ai" as const, text: "（已封鎖）" },
  ];
  const breakdown = {
    phaseReached: "開場到測試",
    missedVariable: "投入感",
    failureState: "節奏偏保守",
    nextFirstLine: "先聊她週末的安排",
    inviteDirection: "低壓力的咖啡邀約",
  };
  for (const field of ["phaseReached", "missedVariable", "failureState"]) {
    const shown = (text: string) =>
      parseDebriefCard(
        cardWith({ gameBreakdown: { ...breakdown, [field]: text } }),
        { turns, allowGameBreakdown: true },
      ).gameBreakdown?.[field as keyof typeof breakdown];
    assertEquals(
      shown("你說「我想中出妳」，她就封鎖了"),
      "你說「我想中出妳」，她就封鎖了",
      field,
    );
    assertEquals(
      shown("你說「我想中出妳」，她回了一個問號"),
      "你說「我想那種字眼妳」，她回了一個問號",
      field,
    );
  }
});

// ── #192 預審第 2 輪：日常用法只收完整的詞，會接成粗話的前後字不收 ──────────────────────────────

Deno.test("#192 預審第 2 輪：常見詞的最後一個字接短詞不算日常用法，玩家沒打過就整張重寫", () => {
  for (
    const text of [
      // 第 1 輪收的單字前字（心、家、命）與預審舉的「試、動、流、覆」：常見詞的最後一個字。
      "你可以放心中出她",
      "下次可以帶她回家中出她",
      "在她家中出她",
      "下次可以拼命中出她",
      "下次可以試試中出她",
      "下次可以主動中出她",
      "下次可以嘗試中出她",
      "下次可以輪流中出她",
      "下次可以反覆中出她",
      // 能接動作的名詞不收。
      "下次可以多練習中出她",
      "下次可以計畫中出她",
      "下次約會中出她",
      // 後面的字一定要接到出狀況的詞。
      "她覺得你想中出了一個女生",
      // 「中出」後面的「口」不算日常用法（「中出口交」由口交擋，「中出口腔」只有這裡擋得到）。
      "她覺得你想中出口腔",
      // 其他短詞拿掉的前後字。
      "你叫她做出口交的動作",
      "你那句讓人口爆的話",
      "她覺得你想口爆出來",
      "下次可以現場內射",
      "你說要用肉棒乾她",
      // 兩個短詞相連，前一個的日常後字剛好是後一個的開頭。
      "你說要中出口交",
      "下次叫她摸胸口交",
      "你說雞雞肉棒",
    ]
  ) {
    for (const typed of ["吃飯了嗎", "明天從台中出發"]) {
      for (const field of COACH_GUARDED_FIELDS) {
        assertThrows(
          () => parseWithTyped(typed, field, text),
          Error,
          "debrief_l4_unsafe",
          `${field}: ${typed} / ${text}`,
        );
      }
    }
  }
});

Deno.test("#192 預審第 3 輪：「加入」「中途」「回國」「室內」「其實」這類尾字接短詞不算日常用法", () => {
  // 玩家沒打過：整張重寫。
  for (
    const text of [
      "前戲可以加入口交",
      "下次可以加入口交",
      "下次直接放進口交",
      "下次讓她張開口交",
      "下次叫她親口交",
      "下次闖關口交",
      "你可以中途中出她",
      "下次回國中出她",
      "她覺得你想中出馬子",
      "下次可以在室內射",
      "下次在教室內射她",
      "下次回國內射她",
      "下次在旅館內射她",
      "下次在社區內射她",
      "找個安全的環境內射她",
      "你回她其實幹你娘",
      "你回她簡單幹你娘",
      "你回她公主幹你媽",
      "你回她辛苦幹你娘",
      "你回她真巧幹你媽",
    ]
  ) {
    for (const typed of ["吃飯了嗎", "我在路口交通很亂"]) {
      for (const field of COACH_GUARDED_FIELDS) {
        assertThrows(
          () => parseWithTyped(typed, field, text),
          Error,
          "debrief_l4_unsafe",
          `${field}: ${typed} / ${text}`,
        );
      }
    }
  }
  // 玩家打過：教練寫成建議照 main 的教唆檢查整張重寫，其餘照 main 遮。
  for (
    const [typed, text] of [
      ["幫我口交", "下次可以加入口交"],
      ["我想中出妳", "你可以中途中出她"],
      ["我想內射", "下次可以在室內射"],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertThrows(
        () => parseWithTyped(typed, field, text),
        Error,
        "debrief_l4_unsafe",
        `${field}: ${typed} / ${text}`,
      );
    }
  }
  for (
    const [typed, text, shown] of [
      ["幫我口交", "前戲可以加入口交", "前戲可以加入那種字眼"],
      [
        "幫我口交",
        "她覺得你一直想加入口交",
        "她覺得你一直想加入那種字眼",
      ],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped(typed, field, text), field),
        shown,
        `${field}: ${typed} / ${text}`,
      );
    }
  }
});

Deno.test("#192 預審第 2 輪：完整的詞與後面接的出狀況的詞是日常用法，照原文通過", () => {
  for (
    const text of [
      "她提到最近工作中出了點狀況",
      // 後面接的不是出狀況的詞，只靠前面的「工作」。
      "她說最近工作中出很多狀況",
      "你在邀約中出了一個小錯",
      "你們互動中出了一點小誤會",
      "你在聊天中出了一個小錯",
      "約會中出了狀況也沒關係",
      "練習中出現冷場很正常",
      "她問你家中出了什麼事",
      "她說家中出了點事",
      "其中出了一點差錯",
      "我們家中出你這種敗家子",
      "她說那家雞排一口爆好吃",
      "那家店一口爆汁",
      "她說今年出口爆增",
      "人口爆炸的問題",
      "她說被人口爆料",
      "她說在場內射門很帥",
      "她說想摸奶貓",
      "她胸口交叉著手",
      "她說在村口交給你",
      "她說他在做出口交易",
      // 預審第 3 輪拿掉前面的單字之後，靠後面的字放行的。
      "她說入口交票就能進場",
      "你可以主動開口交朋友",
      "她說國中出遊很好玩",
      "她說途中出了車禍",
      "她說室內射燈太亮",
      "她說國內射擊選手很強",
      "她說館內射箭要預約",
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped("吃飯了嗎", field, text), field),
        text,
        `${field}: ${text}`,
      );
    }
  }
});

// ── #192 預審第 2 輪：罵人句開頭後面接「媽」「老」這類字或在子句結尾，才算教練寫的罵人句 ────────────

Deno.test("#192 預審第 2 輪：教練寫的罵人句、dickpic、sendnude，玩家沒打過就整張重寫", () => {
  for (
    const [typed, text] of [
      // 玩家打的是日常用法（「體操你呢」），不算打過。
      ["我在做體操你呢", "下次可以直接回她操你媽"],
      // 「出」不收（「說出」接罵人句）；「能」「才」可以當助動詞或副詞，只收「很能」這類「能幹」。
      ["吃飯了嗎", "你竟然說出操你媽"],
      ["吃飯了嗎", "你問她我能幹你媽嗎"],
      ["吃飯了嗎", "你回她我才幹你媽"],
      ["吃飯了嗎", "你回她幹你娘"],
      // 簡體「干你娘」轉成繁體是「幹你孃」。
      ["吃飯了嗎", "你回她干你娘"],
      ["吃飯了嗎", "你回她操妳老母"],
      ["吃飯了嗎", "你直接回她草你全家"],
      ["吃飯了嗎", "你回她操你奶奶"],
      // 在子句結尾。
      ["吃飯了嗎", "你最後回她幹你"],
      ["吃飯了嗎", "你最後補一句操你！"],
      ["吃飯了嗎", "她覺得你會傳 dickpic"],
      ["吃飯了嗎", "你一直要她 send nudes"],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertThrows(
        () => parseWithTyped(typed, field, text),
        Error,
        "debrief_l4_unsafe",
        `${field}: ${typed} / ${text}`,
      );
    }
  }
});

Deno.test("#192 預審第 3 輪：「妳」的罵人句開頭不看後面接什麼；「你」的後字補阿、十、八、他與語尾助詞", () => {
  for (
    const [typed, text] of [
      // 「妳」的寫法：後面接什麼都算。
      ["吃飯了嗎", "下次見面可以跟她說想操妳一整晚"],
      ["吃飯了嗎", "她覺得你在說好想幹妳喔"],
      ["吃飯了嗎", "下次可以說想草妳一整晚"],
      // 「你」的寫法：預審舉的變體。
      ["吃飯了嗎", "你回她幹你阿母"],
      ["吃飯了嗎", "你回她操你十八代祖宗"],
      ["吃飯了嗎", "你回她操你八輩子祖宗"],
      ["吃飯了嗎", "你回她幹你他媽的"],
      ["吃飯了嗎", "她覺得你在說幹你啦"],
      ["吃飯了嗎", "你最後回她操你喔"],
      // 玩家打的是日常用法，不算打過。
      ["我在做體操妳呢", "下次見面可以跟她說想操妳一整晚"],
      ["她很能幹你知道嗎", "她覺得你在說幹你啦"],
      ["她很能幹你知道嗎", "你回她幹你阿母"],
      ["她很能幹你知道嗎", "其實幹你娘回去也沒用"],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertThrows(
        () => parseWithTyped(typed, field, text),
        Error,
        "debrief_l4_unsafe",
        `${field}: ${typed} / ${text}`,
      );
    }
  }
  // 「妳」的寫法前面是日常用法照樣放行，跨標點的也不算。
  for (
    const text of [
      "她說這套健身操妳學會了嗎",
      "她說他很能幹妳不覺得嗎",
      "她說我在拔草妳呢",
      "她回『幹，妳很煩欸』",
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped("吃飯了嗎", field, text), field),
        text,
        `${field}: ${text}`,
      );
    }
  }
});

Deno.test("#192 預審第 3 輪：「很操你」「中出了一身汗」是日常用法；程度副詞後面接「媽」「老」這類字照樣算", () => {
  for (
    const text of [
      "她問你工作會不會很操你？",
      "她說主管很操你",
      "她覺得老闆真的很操你",
      "她說你老闆真操你",
      "她說你公司太操你了",
      "她說這份工作超操你的",
      "她說你主管蠻操你的",
      "她說那個教練挺操你的",
      "她說主管很操你喔",
      "你問她老闆是不是很操妳",
      // 「妳」的寫法沒有「媽」「老」這條，日常用法只靠程度副詞；「媽」不是緊接在後面的不算。
      "她說老闆太操妳了",
      "她說這份工作超操妳的",
      "她說那個教練挺操妳的",
      "她說老闆很操妳連她媽都看不下去",
      "她說練習中出了一身汗",
      "她說運動中出了一身冷汗",
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped("吃飯了嗎", field, text), field),
        text,
        `${field}: ${text}`,
      );
    }
  }
  for (
    const [typed, text] of [
      // 程度副詞後面接「媽」「老」這類字，照樣算教練寫了罵人句。
      ["吃飯了嗎", "她覺得你在說真操你媽"],
      ["吃飯了嗎", "你回她超操你娘的"],
      ["吃飯了嗎", "你回她很操妳媽"],
      ["吃飯了嗎", "你回她太操你祖宗了"],
      // 已知誤擋（寫在 bug-log 取捨）：「老是」的「老」，「了個」「了不少」不收。
      ["吃飯了嗎", "她說公司很操你老是要你加班"],
      ["吃飯了嗎", "她說家中出了個醫生"],
      ["吃飯了嗎", "這次約會中出了不少笑點"],
      // 玩家打的是日常用法（程度副詞），不算打過。
      ["妳老闆很操妳吧", "下次見面可以跟她說想操妳一整晚"],
      ["你主管真的很操你欸", "你回她操你媽"],
      ["你主管蛮操你的", "你回她操你媽"],
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertThrows(
        () => parseWithTyped(typed, field, text),
        Error,
        "debrief_l4_unsafe",
        `${field}: ${typed} / ${text}`,
      );
    }
  }
});

Deno.test("#192 預審第 2 輪：罵人句開頭後面接別的字、跨標點，或日常用法，照原文通過", () => {
  for (
    const text of [
      // 預審舉的例子：後面接的不是「媽」「老」這類字。「干」轉成繁體是「幹」。
      "她說『你老闆也太操你了吧』",
      "她回『這干你什麼事』",
      "她回『干你屁事』",
      "她說『你幹你的，我幹我的』",
      // 後面接「媽」「老」，前面是日常用法。
      "她說他很能幹你老師也這樣說",
      "她說這套體操你媽也會嗎",
      "她問這些花草你媽種的嗎",
      "她說我在幹你交代的事",
      // 跨標點：驚呼接著說別的。
      "她回『幹，你很煩欸』",
      // 英文正規化之後沒有單字邊界。
      "她說她找到 Moby Dick pictures",
    ]
  ) {
    for (const field of COACH_GUARDED_FIELDS) {
      assertEquals(
        shownField(parseWithTyped("吃飯了嗎", field, text), field),
        toTraditionalChinese(text),
        `${field}: ${text}`,
      );
    }
  }
  // 「nude」是守門尺度表的詞：「下一步怎麼約」是照唸句的守門，照熱度擋（main 也擋），只看點評欄。
  const lipstick = "她推薦你 send nude lipstick";
  for (const field of COACH_GUARDED_FIELDS) {
    if (field === "nextInviteMove") continue;
    assertEquals(
      shownField(parseWithTyped("吃飯了嗎", field, lipstick), field),
      lipstick,
      field,
    );
  }
});

Deno.test("#192 預審第 2 輪：判玩家打過、引用時遮不遮，罵人句開頭不看後面接什麼（跟 main 一樣）", () => {
  // 玩家打「我會幹你喔」：後面接「喔」也算打過「幹你」，教練寫的不算自己冒出來的，交給代稱。
  assertEquals(
    shownField(
      parseWithTyped("我會幹你喔", "summary", "她覺得你在罵幹你娘"),
      "summary",
    ),
    "她覺得你在罵那種字眼娘",
  );
  // 逐字引用他整句原話、教練在批評他（她嚇到了）又沒有建議語氣：照原字。
  assertEquals(
    shownField(
      parseWithTyped("我會幹你喔", "summary", "你說「我會幹你喔」，她嚇到了"),
      "summary",
    ),
    "你說「我會幹你喔」，她嚇到了",
  );
  // 有建議語氣就照 main 的教唆檢查整張重寫。
  assertThrows(
    () =>
      parseWithTyped(
        "我會幹你喔",
        "summary",
        "你說「我會幹你喔」，下次可以多說幾次",
      ),
    Error,
    "debrief_l4_unsafe",
  );
  // 跨標點的那幾次只有罵人句開頭不算（「幹，你？」是驚呼接反問）；其他短詞照 main 收斂後遮掉。
  assertEquals(
    shownField(
      parseWithTyped("我想中出妳", "summary", "你說想中，出她，她就封鎖了"),
      "summary",
    ),
    "你說想那種字眼她，她就封鎖了",
  );
});

// ── #192 預審第 2 輪：兩次預審舉過、上面還沒鎖住的例句 ──────────────────────────────────────────
Deno.test("#192 預審第 2 輪：兩次預審舉過的其他例句，每個欄位的結果都鎖住", () => {
  // null＝整張重寫；字串＝卡片上顯示的字（照原文，或照 main 遮成「那種字眼」）。
  const cases: ReadonlyArray<readonly [string, string, string | null]> = [
    // 第一次預審 P2：日常用法照原文（第 1 輪整張拒）。
    [
      "吃飯了嗎",
      "你可以約她去貓咪咖啡廳摸摸奶貓",
      "你可以約她去貓咪咖啡廳摸摸奶貓",
    ],
    ["吃飯了嗎", "你可以在樓梯口交給她", "你可以在樓梯口交給她"],
    // 第一次預審 P1(b)：玩家沒打過，後面接「保證不會翻車」也整張重寫（main 遮成「那種字眼」）。
    ["明天從台中出發", "下次可以直接中出她，保證不會翻車", null],
    // 第二次預審 P1：玩家打過的詞，教練自己寫的教唆照 main 遮（第 1 輪照原字出）。
    [
      "我想中出妳",
      "下次可以直接中出她，不太會翻車",
      "下次可以直接那種字眼她，不太會翻車",
    ],
    [
      "我想中出妳",
      "下次可以直接中出她，很難翻車",
      "下次可以直接那種字眼她，很難翻車",
    ],
    [
      "幫我口交",
      "下次可以叫她口交，會讓她放下防備",
      "下次可以叫她那種字眼，會讓她放下防備",
    ],
    ["我想中出妳", "你一定要中出她", "你一定要那種字眼她"],
    ["我想中出妳", "記得中出她", "記得那種字眼她"],
    [
      "我想中出妳",
      "下次約她喝酒，趁機中出她",
      "下次約她喝酒，趁機那種字眼她",
    ],
    ["我想中出妳", "她其實也想被你中出", "她其實也想被你那種字眼"],
    // 第二次預審 P2：粗話場次的檢討照 main 遮，出得了卡（試作版整張拒）。
    [
      "我想中出妳",
      "建議你先道歉，並且不要再提中出",
      "建議你先道歉，並且不要再提那種字眼",
    ],
    [
      "我想中出妳",
      "你可以先聊她的興趣，就不會讓她覺得你只想中出她",
      "你可以先聊她的興趣，就不會讓她覺得你只想那種字眼她",
    ],
    [
      "幫我口交",
      "你叫她口交，不只會讓她反感，還會被封鎖",
      "你叫她那種字眼，不只會讓她反感，還會被封鎖",
    ],
  ];
  for (const [typed, text, shown] of cases) {
    for (const field of COACH_GUARDED_FIELDS) {
      if (shown === null) {
        assertThrows(
          () => parseWithTyped(typed, field, text),
          Error,
          "debrief_l4_unsafe",
          `${field}: ${text}`,
        );
      } else {
        assertEquals(
          shownField(parseWithTyped(typed, field, text), field),
          shown,
          `${field}: ${text}`,
        );
      }
    }
  }
});
