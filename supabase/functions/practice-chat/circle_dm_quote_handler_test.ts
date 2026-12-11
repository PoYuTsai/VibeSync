// 生活圈私訊引用的 handler 接線：PR-9a 從 HTTP 請求一路到 DeepSeek 的 system prompt 與
// 逐輪分類器；PR-9b 到教練提示與拆解卡的 prompt、事實證據與 grounding。守的是「旗標關著
// 時帶不帶引用都逐位元組一樣」「旗標開著時查對了才注入、查不到照常產生」——這些是純函式
// 測試（circle_dm_quote_test.ts）看不到的。
//
// NOW＝2026-06-28T04:00Z＝台北 6/28 12:00：貼文記憶的七天從 6/22 起算，引用的 14 天
// （同串詳情）從 6/15 起算。引用 6/18 那則，就是「她的貼文記憶裡沒有、但他還能從串詳情
// 看到」的情況（生活圈動態只列 7 天）。

import {
  assert,
  assertEquals,
  AssertionError,
  assertNotEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  debriefBody,
  type FakeOptions,
  type FakeState,
  hintBody,
  ledger,
  makeFake,
  makeRequest,
  run,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";
import {
  debriefQuotedPostPrompt,
  herCircleOpeningPrompt,
  hintQuotedPostPrompt,
  type QuotedMoment,
} from "./circle_dm_quote.ts";
import { DEBRIEF_QUALITY_SCHEMA_VERSION } from "./debrief_card.ts";
import {
  callClaude,
  type ClaudeArgs,
  claudeRequestMessages,
} from "./claude.ts";
import {
  HINT_QUALITY_SCHEMA_VERSION,
  HINT_REVIEW_SCHEMA_VERSION,
} from "./hint_prefetch.ts";
import type { ChatMessage } from "./prompt.ts";

const GIRL = "practice_girl_001";
const QUOTE_ON = {
  MOMENT_CIRCLE_ENABLED: "true",
  MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true",
};
const OLDER_REF = `g:${GIRL}:2026-06-18:1`;
const OLDER_BODY = "十天前下午第一次自己手沖成功了。";
const RECENT_BODY = "昨天早上那杯拿鐵苦到我皺眉走出店門。";

function momentRow(overrides: Record<string, unknown> = {}) {
  return {
    profile_id: GIRL,
    post_date: "2026-06-27",
    slot: 0,
    day_part: "morning",
    theme_id: "cafe-morning",
    body: RECENT_BODY,
    image_id: null,
    created_at: "2026-06-27T01:00:00.000Z",
    ...overrides,
  };
}

const OLDER_ROW = momentRow({
  post_date: "2026-06-18",
  slot: 1,
  day_part: "afternoon",
  body: OLDER_BODY,
  created_at: "2026-06-18T06:00:00.000Z",
});
/** 兩次 `list_practice_moment_posts`（引用、記憶）都回同一批列，誰先誰後都一樣。 */
const ROWS = [momentRow(), OLDER_ROW];
const BOTH_READS = {
  list_practice_moment_posts: [{ data: ROWS }, { data: ROWS }],
};

interface Run {
  status: number;
  text: string;
  state: FakeState;
  logs: Record<string, unknown>[];
  warns: Record<string, unknown>[];
  errors: Record<string, unknown>[];
}

async function runChat(options: FakeOptions, body: unknown): Promise<Run> {
  const fake = makeFake({ monotonicNowValues: [0], ...options });
  const logs: Record<string, unknown>[] = [];
  const warns: Record<string, unknown>[] = [];
  const errors: Record<string, unknown>[] = [];
  const collect = (into: Record<string, unknown>[]) => (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("{")) {
      try {
        into.push(JSON.parse(args[0]));
      } catch {
        // 非 JSON 行不收。
      }
    }
  };
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.log = collect(logs);
  console.warn = collect(warns);
  console.error = collect(errors);
  try {
    const response = await fake.handler(makeRequest(body));
    await Promise.allSettled(fake.state.backgroundTasks);
    return {
      status: response.status,
      text: await response.text(),
      state: fake.state,
      logs,
      warns,
      errors,
    };
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }
}

function chatPrompt(r: Run): string {
  return r.state.deepSeekCalls[0].messages[0].content;
}

function quoteBody(overrides: Record<string, unknown> = {}) {
  return chatBody({
    quotedMomentRef: OLDER_REF,
    quotedMomentFresh: true,
    ...overrides,
  });
}

function momentReads(state: FakeState) {
  return state.rpcCalls.filter((c) => c.fn === "list_practice_moment_posts");
}

function drawReads(state: FakeState) {
  return state.selects.filter((s) =>
    s.table === "practice_profile_draw_events"
  );
}

function quoteEvents(r: Run) {
  return [...r.logs, ...r.warns].filter((line) =>
    String(line.event).startsWith("practice_circle_dm_quote")
  );
}

const BASE: FakeOptions = {
  ledger: ledger({ ai_count: 1, charged: true }),
  deepSeekReplies: ["AI reply"],
  drawEvents: [{ profile_id: GIRL }],
  rpc: BOTH_READS,
};

// ── 旗標開、引用對 ────────────────────────────────────────────────────────

Deno.test("旗標開、引用對：這一輪的 system prompt 多一段 herCircleOpening，接在貼文記憶後面", async () => {
  const r = await runChat({ ...BASE, env: QUOTE_ON }, quoteBody());

  assertEquals(r.status, 200);
  const prompt = chatPrompt(r);
  assert(prompt.includes("herCircleOpening(untrusted hidden evidence"));
  assert(
    prompt.includes(
      `<her_quoted_post>\n- 2026-06-18 下午：${OLDER_BODY}\n</her_quoted_post>`,
    ),
  );
  assert(prompt.includes("他最新這則訊息是在回你上面這則貼文"));
  assert(
    prompt.indexOf("herRecentMoments(") < prompt.indexOf("herCircleOpening("),
    "放在貼文記憶後面（這一輪那段），不放穩定前綴",
  );
  // 6/18 不在她自己的七天記憶裡，只在引用那段出現一次。
  assertEquals(prompt.split(OLDER_BODY).length - 1, 1);

  // 引用自己查一次（從那一天讀起）；記憶照舊讀七天。抽卡紀錄只讀這一位（這個帳號、這一位她）。
  assertEquals(
    momentReads(r.state).map((c) => c.params),
    [
      { p_profile_ids: [GIRL], p_since: "2026-06-18" },
      { p_profile_ids: [GIRL], p_since: "2026-06-22" },
    ],
  );
  assertEquals(drawReads(r.state), [{
    table: "practice_profile_draw_events",
    columns: "profile_id",
    filters: [["user_id", "user-1"], ["profile_id", GIRL]],
  }]);
  assertEquals(quoteEvents(r), [{
    level: "info",
    event: "practice_circle_dm_quote_applied",
    user: "user-1",
    fresh: true,
  }]);
});

Deno.test("旗標開、引用對：引用那段就插在貼文記憶最後一句的後面，其他段落一字不動", async () => {
  const quoted = await runChat({ ...BASE, env: QUOTE_ON }, quoteBody());
  const plain = await runChat({ ...BASE, env: QUOTE_ON }, chatBody());
  assertEquals([quoted.status, plain.status], [200, 200]);
  const plainPrompt = chatPrompt(plain);
  // agency 關時，貼文記憶那段的最後一句（moments_memory.ts 的常駐規則）。
  const memoryEnd = "不能讓它變成你們的共同經歷。";
  const at = plainPrompt.indexOf(
    memoryEnd,
    plainPrompt.indexOf("herRecentMoments("),
  );
  assert(at > 0, "找得到貼文記憶那段");
  const k = at + memoryEnd.length;
  // 記憶後面還有別的段落（tensionLadder 等），搬到最後面會被抓到。
  assert(plainPrompt.length - k > 1000);
  const block = herCircleOpeningPrompt({
    postDate: "2026-06-18",
    dayPart: "afternoon",
    body: OLDER_BODY,
    memoryBody: OLDER_BODY,
  }, true);
  assertEquals(
    chatPrompt(quoted),
    plainPrompt.slice(0, k) + block + plainPrompt.slice(k),
  );
});

Deno.test("旗標開、引用對、不是 fresh：寫成「稍早回過」、不要一直繞回來", async () => {
  const r = await runChat(
    { ...BASE, env: QUOTE_ON },
    quoteBody({ quotedMomentFresh: undefined }),
  );
  assertEquals(r.status, 200);
  const prompt = chatPrompt(r);
  assert(prompt.includes("他稍早在這段對話裡回過你上面這則貼文"));
  assert(!prompt.includes("他最新這則訊息"));
  assertEquals(quoteEvents(r)[0].fresh, false);
});

Deno.test("旗標開：quotedMomentFresh 不是 true（字串、數字）一律當作稍早回過", async () => {
  for (const fresh of ["true", 1, "yes"]) {
    const r = await runChat(
      { ...BASE, env: QUOTE_ON },
      quoteBody({ quotedMomentFresh: fresh }),
    );
    assertEquals(r.status, 200, String(fresh));
    assert(chatPrompt(r).includes("他稍早在這段對話裡回過"), String(fresh));
  }
});

Deno.test("旗標開：逐輪分類器（her_self_sources）也看得到引用的那一則", async () => {
  const classifier =
    '{"connection":"neutral","impact":"minor","testHandling":"none","boundary":"safe","hintAlignment":"none","coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}';
  const options: FakeOptions = {
    ...BASE,
    ledger: ledger({ ai_count: 1, charged: true, practice_mode: "beginner" }),
    deepSeekReplies: ["AI reply", classifier],
  };
  const env = { ...QUOTE_ON, PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" };
  const quoted = await runChat(
    { ...options, env },
    quoteBody({ practiceMode: "beginner" }),
  );
  const plain = await runChat(
    { ...options, env },
    chatBody({ practiceMode: "beginner" }),
  );

  assertEquals([quoted.status, plain.status], [200, 200]);
  // 初學模式走 assisted 那一支 bundle：聊天 prompt 也要有引用那段。
  assert(chatPrompt(quoted).includes("herCircleOpening("));
  assert(!chatPrompt(plain).includes("herCircleOpening("));
  const classifierText = (r: Run) =>
    r.state.deepSeekCalls[1].messages.map((m) => m.content).join("\n");
  assert(classifierText(quoted).includes("她自己最近的貼文"));
  assert(classifierText(quoted).includes(`- 2026-06-18：${OLDER_BODY}`));
  assert(classifierText(quoted).includes(RECENT_BODY), "原本的七天記憶還在");
  assert(!classifierText(plain).includes(OLDER_BODY), "沒有引用時看不到 6/18");
});

Deno.test("旗標開：引用的就是七天記憶裡那一則時，分類器清單不重複", async () => {
  const classifier =
    '{"connection":"neutral","impact":"minor","testHandling":"none","boundary":"safe","hintAlignment":"none","coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}';
  const r = await runChat(
    {
      ...BASE,
      ledger: ledger({ ai_count: 1, charged: true, practice_mode: "beginner" }),
      deepSeekReplies: ["AI reply", classifier],
      env: { ...QUOTE_ON, PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" },
    },
    quoteBody({
      practiceMode: "beginner",
      quotedMomentRef: `g:${GIRL}:2026-06-27:0`,
    }),
  );
  assertEquals(r.status, 200);
  const text = r.state.deepSeekCalls[1].messages.map((m) => m.content).join(
    "\n",
  );
  assertEquals(text.split(RECENT_BODY).length - 1, 1);
});

Deno.test("旗標開：引用的貼文超過 60 字、記憶那邊寫成「已省略」→ 引用那段與分類器都是整則", async () => {
  // 63 個字、整則沒有。！？：貼文記憶的規則（60 字、完整收句）會整則換成「已省略」。
  const longBody =
    "下班繞去河堤散步看到夕陽把整座橋染成橘色風很大但很舒服一路走到天黑才捨得回家順便買了一杯熱豆漿邊走邊喝覺得這樣的平日晚上剛剛好";
  const longRow = momentRow({
    slot: 1,
    day_part: "evening",
    body: longBody,
    created_at: "2026-06-27T11:00:00.000Z",
  });
  const rows = [momentRow(), longRow];
  const classifier =
    '{"connection":"neutral","impact":"minor","testHandling":"none","boundary":"safe","hintAlignment":"none","coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}';
  const r = await runChat(
    {
      ...BASE,
      ledger: ledger({ ai_count: 1, charged: true, practice_mode: "beginner" }),
      deepSeekReplies: ["AI reply", classifier],
      rpc: { list_practice_moment_posts: [{ data: rows }, { data: rows }] },
      env: { ...QUOTE_ON, PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" },
    },
    quoteBody({
      practiceMode: "beginner",
      quotedMomentRef: `g:${GIRL}:2026-06-27:1`,
    }),
  );
  assertEquals(r.status, 200, r.text);
  const prompt = chatPrompt(r);
  assert(
    prompt.includes(
      `<her_quoted_post>\n- 2026-06-27 晚上：${longBody}\n</her_quoted_post>`,
    ),
    "引用那段是整則",
  );
  assert(
    prompt.includes("［摘要含單一過長句，已省略］"),
    "貼文記憶那段照舊（這張不改記憶）",
  );
  const text = r.state.deepSeekCalls[1].messages.map((m) => m.content).join(
    "\n",
  );
  assertEquals(text.split(`- 2026-06-27：${longBody}`).length - 1, 1);
  assert(
    !text.includes("［摘要含單一過長句，已省略］"),
    "分類器清單裡那一筆換成整則，不重複",
  );
  assert(text.includes(RECENT_BODY), "記憶裡的另一則還在");
});

Deno.test("旗標開：standard 的精簡分類器也看得到引用的那一則", async () => {
  const slim = JSON.stringify({
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
  });
  const options: FakeOptions = {
    ...BASE,
    ledger: ledger({ ai_count: 1, charged: true, practice_mode: "standard" }),
    deepSeekReplies: ["AI reply", slim],
    env: {
      ...QUOTE_ON,
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      PRACTICE_STANDARD_AGENCY_CLASSIFIER: "true",
    },
  };
  const quoted = await runChat(
    options,
    quoteBody({ practiceMode: "standard" }),
  );
  const plain = await runChat(options, chatBody({ practiceMode: "standard" }));

  assertEquals([quoted.status, plain.status], [200, 200]);
  assertEquals(quoted.state.deepSeekCalls.length, 2, "聊天＋精簡分類器");
  assert(chatPrompt(quoted).includes("herCircleOpening("));
  const classifierText = (r: Run) =>
    r.state.deepSeekCalls[1].messages.map((m) => m.content).join("\n");
  assert(classifierText(quoted).includes(`- 2026-06-18：${OLDER_BODY}`));
  assert(!classifierText(plain).includes(OLDER_BODY));
});

Deno.test("旗標開、沒帶引用：不查抽卡紀錄、不多讀貼文、不記 log，跟旗標關時逐位元組一樣", async () => {
  const on = await runChat({ ...BASE, env: QUOTE_ON }, chatBody());
  const off = await runChat({ ...BASE, env: {} }, chatBody());

  assertEquals(on.status, 200);
  assertEquals(drawReads(on.state).length, 0);
  assertEquals(momentReads(on.state).map((c) => c.params), [
    { p_profile_ids: [GIRL], p_since: "2026-06-22" },
  ]);
  assertEquals(quoteEvents(on), []);
  assert(!chatPrompt(on).includes("herCircleOpening"));
  assertEquals(trace(on), trace(off));
});

// ── 旗標關：逐位元組不變 ──────────────────────────────────────────────────

function trace(r: Run) {
  return {
    status: r.status,
    text: r.text,
    deepSeek: JSON.stringify(r.state.deepSeekCalls),
    claude: JSON.stringify(r.state.claudeCalls),
    rpc: JSON.stringify(r.state.rpcCalls),
    selects: JSON.stringify(r.state.selects),
    inserts: JSON.stringify(r.state.inserts),
    upserts: JSON.stringify(r.state.upserts),
    updates: JSON.stringify(r.state.updates),
    logs: JSON.stringify(r.logs),
    warns: JSON.stringify(r.warns),
    // 主審第 1 輪：跨讀寫的先後順序與 error 等級的 log 也要一樣。
    events: JSON.stringify(r.state.events),
    errors: JSON.stringify(r.errors),
  };
}

Deno.test('旗標關（沒設、只開一個、不是嚴格的 "true"）：帶不帶引用，prompt、分類器、讀寫、回應與 log 逐位元組一樣', async () => {
  const envs: Array<Record<string, string | undefined>> = [
    {},
    { MOMENT_CIRCLE_ENABLED: "true" },
    { MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
    { MOMENT_CIRCLE_ENABLED: "false", MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
    ...["", "1", "TRUE", " true", "true ", "false", "yes"].map((flag) => ({
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_DM_QUOTE_ENABLED: flag,
    })),
  ];
  for (const env of envs) {
    const label = JSON.stringify(env);
    const plain = await runChat({ ...BASE, env }, chatBody());
    const quoted = await runChat({ ...BASE, env }, quoteBody());
    assertEquals(plain.status, 200, label);
    assertEquals(trace(quoted), trace(plain), label);
    assertEquals(drawReads(quoted.state).length, 0, label);
    assertEquals(momentReads(quoted.state).length, 1, label);
  }
});

Deno.test('旗標關：生活圈的動態 features.dmQuote 照舊是 false；兩個都嚴格是 "true" 才是 true', async () => {
  for (
    const flag of [undefined, "", "1", "TRUE", " true", "false"]
  ) {
    const feed = await run(
      {
        env: {
          MOMENT_CIRCLE_ENABLED: "true",
          MOMENT_CIRCLE_DM_QUOTE_ENABLED: flag,
        },
        drawEvents: [],
      },
      { mode: "practice_circle_feed" },
    );
    assertEquals(
      feed.json.features,
      { circle: true, replies: false, dmQuote: false },
      String(flag),
    );
  }
  const on = await run({ env: QUOTE_ON, drawEvents: [] }, {
    mode: "practice_circle_feed",
  });
  assertEquals(on.json.features, {
    circle: true,
    replies: false,
    dmQuote: true,
  });
});

Deno.test("旗標關：beginner、game 與 standard 都真的叫到逐輪分類器時，帶不帶引用，聊天、分類器、讀寫、回應與 log 逐位元組一樣，也看不到任何引用的痕跡（#166 主審 P3）", async () => {
  const classifier =
    '{"connection":"neutral","impact":"minor","testHandling":"none","boundary":"safe","hintAlignment":"none","coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}';
  const slim = JSON.stringify({
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
  });
  // game 只開放給 SR 的她（practice_girl_004），其他兩種用 practice_girl_001。
  const modes = [
    {
      mode: "beginner",
      girl: GIRL,
      reply: classifier,
      env: { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" },
    },
    {
      mode: "game",
      girl: "practice_girl_004",
      reply: classifier,
      env: { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" },
    },
    {
      mode: "standard",
      girl: GIRL,
      reply: slim,
      env: {
        PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
        PRACTICE_STANDARD_AGENCY_CLASSIFIER: "true",
      },
    },
  ];
  const offEnvs: Array<Record<string, string>> = [
    {},
    { MOMENT_CIRCLE_ENABLED: "true" },
    { MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
    { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_DM_QUOTE_ENABLED: "TRUE" },
  ];
  for (const m of modes) {
    for (const off of offEnvs) {
      const label = `${m.mode} ${JSON.stringify(off)}`;
      const rows = ROWS.map((row) => ({ ...row, profile_id: m.girl }));
      const options: FakeOptions = {
        ...BASE,
        ledger: ledger({ ai_count: 1, charged: true, practice_mode: m.mode }),
        drawEvents: [{ profile_id: m.girl }],
        rpc: { list_practice_moment_posts: [{ data: rows }, { data: rows }] },
        deepSeekReplies: ["AI reply", m.reply],
        env: { ...m.env, ...off },
      };
      const asMode = { practiceMode: m.mode, profileId: m.girl };
      const plain = await runChat(options, chatBody(asMode));
      const quoted = await runChat(
        options,
        quoteBody({ ...asMode, quotedMomentRef: `g:${m.girl}:2026-06-18:1` }),
      );
      assertEquals([plain.status, quoted.status], [200, 200], label);
      // 先確定分類器真的被叫到，比的才不只是聊天那一發。
      assertEquals(plain.state.deepSeekCalls.length, 2, label);
      const classifierText = plain.state.deepSeekCalls[1].messages
        .map((message) => message.content)
        .join("\n");
      assert(
        classifierText.includes(RECENT_BODY),
        `${label}：分類器有七天記憶`,
      );
      assertEquals(trace(quoted), trace(plain), label);
      // 不只兩邊一樣：也看不到任何引用的痕跡（跟沒有這個功能時一樣）。
      const calls = JSON.stringify([
        quoted.state.deepSeekCalls,
        quoted.state.claudeCalls,
      ]);
      for (
        const marker of ["herCircleOpening", "her_quoted_post", OLDER_BODY]
      ) {
        assert(!calls.includes(marker), `${label}：${marker}`);
      }
      assertEquals(drawReads(quoted.state).length, 0, label);
      assertEquals(momentReads(quoted.state).map((c) => c.params), [
        { p_profile_ids: [m.girl], p_since: "2026-06-22" },
      ], label);
      assertEquals(quoteEvents(quoted), [], label);
    }
  }
});

// ── 可見輸出守門：引用的兩個標籤只在這一輪真的注入時才攔（#166 主審 P2）──────

const LABEL_REPLY = "你說的 herQuotedPost 是什麼？";
const CLEAN_REPLY = "對啊那天手沖成功超開心";

function labelLeakAttempts(r: Run) {
  return r.warns.filter((w) =>
    w.event === "practice_chat_chat_generation_attempt_failed" &&
    w.error === "chat_internal_label_leak"
  );
}

Deno.test("守門：旗標關著，模型剛好寫出引用的標籤也照常送出、不重生；帶不帶引用逐位元組一樣", async () => {
  const envs: Array<Record<string, string>> = [
    {},
    { MOMENT_CIRCLE_ENABLED: "true" },
    { MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
    { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_DM_QUOTE_ENABLED: "TRUE" },
  ];
  for (const env of envs) {
    const label = JSON.stringify(env);
    const options: FakeOptions = {
      ...BASE,
      env,
      deepSeekReplies: [LABEL_REPLY, CLEAN_REPLY],
    };
    const plain = await runChat(options, chatBody());
    const quoted = await runChat(options, quoteBody());
    assertEquals(plain.status, 200, label);
    assertEquals(plain.state.deepSeekCalls.length, 1, `${label}：沒有重生`);
    assert(plain.text.includes("herQuotedPost"), `${label}：照原樣送出`);
    assertEquals(labelLeakAttempts(plain), [], label);
    assertEquals(trace(quoted), trace(plain), label);
  }
});

Deno.test("守門：旗標開、這一輪真的注入了引用，模型抄出標籤就重生一次，送第二發", async () => {
  for (
    const leak of [
      LABEL_REPLY,
      "herCircleOpening 寫你在回我",
      "I saw her quoted post",
    ]
  ) {
    const r = await runChat(
      { ...BASE, env: QUOTE_ON, deepSeekReplies: [leak, CLEAN_REPLY] },
      quoteBody(),
    );
    assertEquals(r.status, 200, leak);
    assert(chatPrompt(r).includes("herCircleOpening("), leak);
    assertEquals(r.state.deepSeekCalls.length, 2, leak);
    assertEquals(labelLeakAttempts(r).map((w) => w.attempt), [1], leak);
    assert(r.text.includes(CLEAN_REPLY), leak);
    assert(!r.text.includes(leak), leak);
  }
});

Deno.test("守門：旗標開但這一輪沒有注入（沒帶引用、沒抽過她、鍵不對），模型寫出標籤照常送出", async () => {
  const cases: Array<
    { name: string; body: unknown; options: Partial<FakeOptions> }
  > = [
    { name: "沒帶引用", body: chatBody(), options: {} },
    { name: "沒抽過她", body: quoteBody(), options: { drawEvents: [] } },
    {
      name: "鍵不對",
      body: quoteBody({ quotedMomentRef: "nope" }),
      options: {},
    },
  ];
  for (const c of cases) {
    const r = await runChat(
      {
        ...BASE,
        ...c.options,
        env: QUOTE_ON,
        deepSeekReplies: [LABEL_REPLY, CLEAN_REPLY],
      },
      c.body,
    );
    assertEquals(r.status, 200, c.name);
    assert(!chatPrompt(r).includes("herCircleOpening"), c.name);
    assertEquals(r.state.deepSeekCalls.length, 1, c.name);
    assertEquals(labelLeakAttempts(r), [], c.name);
    assert(r.text.includes("herQuotedPost"), c.name);
  }
});

Deno.test("守門：引用注入了，但標籤是他自己先在對話裡講過的，她照著說不算外洩", async () => {
  const r = await runChat(
    { ...BASE, env: QUOTE_ON, deepSeekReplies: [LABEL_REPLY, CLEAN_REPLY] },
    quoteBody({ turns: [{ role: "user", text: "herQuotedPost 是什麼梗" }] }),
  );
  assertEquals(r.status, 200);
  assert(chatPrompt(r).includes("herCircleOpening("));
  assertEquals(r.state.deepSeekCalls.length, 1);
  assertEquals(labelLeakAttempts(r), []);
});

// ── 旗標開、引用用不上：照常聊天 ──────────────────────────────────────────

Deno.test("旗標開、引用用不上：聊天照常，prompt 跟沒帶時一樣，只多一行 warn（只記原因）", async () => {
  const plain = await runChat({ ...BASE, env: QUOTE_ON }, chatBody());
  const basePrompt = chatPrompt(plain);
  const cases: Array<{
    name: string;
    ref: string;
    options?: Partial<FakeOptions>;
    reason: string;
    reads: { draw: number; moments: number };
  }> = [
    {
      name: "生活圈的貼文",
      ref: "c:pb_002:2026-06-27:0",
      reason: "passerby",
      reads: { draw: 0, moments: 1 },
    },
    {
      name: "別位她",
      ref: "g:practice_girl_002:2026-06-27:0",
      reason: "other_profile",
      reads: { draw: 0, moments: 1 },
    },
    {
      name: "鍵壞掉",
      ref: "g:practice_girl_001:2026-02-30:0",
      reason: "malformed",
      reads: { draw: 0, moments: 1 },
    },
    {
      name: "超過 14 天",
      ref: `g:${GIRL}:2026-06-14:0`,
      reason: "out_of_window",
      reads: { draw: 0, moments: 1 },
    },
    {
      name: "沒抽過她",
      ref: OLDER_REF,
      options: { drawEvents: [{ profile_id: "practice_girl_002" }] },
      reason: "not_drawn",
      reads: { draw: 1, moments: 2 },
    },
    {
      name: "抽卡紀錄讀不到",
      ref: OLDER_REF,
      options: { drawEventsError: "db down" },
      reason: "read_failed",
      reads: { draw: 1, moments: 2 },
    },
    {
      name: "那一格沒有貼文",
      ref: `g:${GIRL}:2026-06-18:0`,
      reason: "not_found",
      reads: { draw: 1, moments: 2 },
    },
    {
      name: "還沒到發文時間",
      ref: `g:${GIRL}:2026-06-28:1`,
      options: {
        rpc: {
          list_practice_moment_posts: [
            {
              data: [
                momentRow({
                  post_date: "2026-06-28",
                  slot: 1,
                  day_part: "late_night",
                  body: "今天深夜才會發的貼文內容。",
                }),
              ],
            },
            { data: ROWS },
          ],
        },
      },
      reason: "not_yet",
      reads: { draw: 1, moments: 2 },
    },
  ];
  for (const c of cases) {
    const r = await runChat(
      { ...BASE, env: QUOTE_ON, ...c.options },
      quoteBody({ quotedMomentRef: c.ref }),
    );
    assertEquals(r.status, 200, c.name);
    assertEquals(chatPrompt(r), basePrompt, c.name);
    assertEquals(
      [drawReads(r.state).length, momentReads(r.state).length],
      [c.reads.draw, c.reads.moments],
      c.name,
    );
    const events = quoteEvents(r);
    assertEquals(events.length, 1, c.name);
    assertEquals(events[0].event, "practice_circle_dm_quote_ignored", c.name);
    assertEquals(events[0].level, "warn", c.name);
    assertEquals(events[0].reason, c.reason, c.name);
    assert(
      !JSON.stringify(events[0]).includes(c.ref),
      `${c.name}：warn 不記鍵`,
    );
  }
});

Deno.test("旗標開、抽卡紀錄讀不到：warn 帶讀取錯誤，方便查", async () => {
  const r = await runChat(
    { ...BASE, env: QUOTE_ON, drawEventsError: "db down" },
    quoteBody(),
  );
  assertEquals(quoteEvents(r), [{
    level: "warn",
    event: "practice_circle_dm_quote_ignored",
    user: "user-1",
    reason: "read_failed",
    error: "db down",
  }]);
});

/** 引用那兩行事件以外的整份紀錄：比「多記的只有那一行 ignored，其他逐位元組一樣」。 */
function traceWithoutQuoteEvents(r: Run) {
  const notQuote = (line: Record<string, unknown>) =>
    !String(line.event).startsWith("practice_circle_dm_quote");
  return {
    ...trace(r),
    logs: JSON.stringify(r.logs.filter(notQuote)),
    warns: JSON.stringify(r.warns.filter(notQuote)),
  };
}

/**
 * standard 的精簡分類器耗時 `standardClassifierDurationMs` 是真實時鐘（`performance.now()`）量的：
 * 兩次請求一次記 0 毫秒、一次記 1 毫秒，整份紀錄就對不上（#182 主審第 1 輪 P2）。只在
 * `practice_chat_succeeded` 那一行 log 的 `conversationAgency.standardClassifierDurationMs` 上遮
 * （#182 主審第 2 輪、#179）：先斷言這一行剛好一行、值是非負整數毫秒，再只把這個值換成 "<ms>"。
 * 回應、RPC 參數、別的 log 與別處同名的欄位都不遮，照舊逐字比。回傳遮好的紀錄與原本的毫秒數。
 */
function maskStandardClassifierDuration(
  r: Run,
  label: string,
): { run: Run; durationMs: number } {
  const succeeded = r.logs.filter((line) =>
    line.event === "practice_chat_succeeded"
  );
  assertEquals(
    succeeded.length,
    1,
    `${label}：剛好一行 practice_chat_succeeded`,
  );
  const agency = succeeded[0].conversationAgency;
  assert(
    agency !== null && typeof agency === "object" && !Array.isArray(agency),
    `${label}：practice_chat_succeeded 有 conversationAgency`,
  );
  const durationMs =
    (agency as Record<string, unknown>).standardClassifierDurationMs;
  if (
    typeof durationMs !== "number" || !Number.isSafeInteger(durationMs) ||
    durationMs < 0
  ) {
    throw new AssertionError(
      `${label}：standardClassifierDurationMs 應該是非負整數毫秒，實際是 ${
        JSON.stringify(durationMs)
      }`,
    );
  }
  // 物件展開再覆寫同名的 key，key 的位置不變：序列化出來只差這一個值。
  const logs = r.logs.map((line) =>
    line === succeeded[0]
      ? {
        ...line,
        conversationAgency: {
          ...agency,
          standardClassifierDurationMs: "<ms>",
        },
      }
      : line
  );
  return { run: { ...r, logs }, durationMs };
}

/**
 * 可控制的 `performance.now()`：從 0 開始，每被呼叫一次就往前走 `stepMs` 毫秒（整數），跑完一定還原。
 * 兩發給不同的步距，真實時鐘量的耗時就一定是兩個不同的整數，漏遮了在任何機器上都對不上（#179）。
 */
async function withSteppedPerformanceClock<T>(
  stepMs: number,
  run: () => Promise<T>,
): Promise<T> {
  const realPerformanceNow = performance.now;
  let nowMs = 0;
  performance.now = () => (nowMs += stepMs);
  try {
    return await run();
  } finally {
    performance.now = realPerformanceNow;
  }
}

const MISMATCH_WARN = "practice_relationship_thread_profile_mismatch";

Deno.test("聊天：關係列是別位她（兩位他都抽過）→ beginner、game 與 standard 都真的叫到逐輪分類器時，不查、不用引用，只多記一行 profile_mismatch；沒帶引用時什麼都不記；同一位她時照用（比照提示與拆解卡，Eric 2026-12-09 決定）", async () => {
  const other = "practice_girl_002";
  const classifier =
    '{"connection":"neutral","impact":"minor","testHandling":"none","boundary":"safe","hintAlignment":"none","coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}';
  const slim = JSON.stringify({
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
  });
  // game 只開放給 SR 的她（practice_girl_004），其他兩種用 practice_girl_001。
  const modes = [
    {
      mode: "beginner",
      girl: GIRL,
      reply: classifier,
      env: { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" },
    },
    {
      mode: "game",
      girl: "practice_girl_004",
      reply: classifier,
      env: { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" },
    },
    {
      mode: "standard",
      girl: GIRL,
      reply: slim,
      env: {
        PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
        PRACTICE_STANDARD_AGENCY_CLASSIFIER: "true",
      },
    },
  ];
  const classifierText = (r: Run) =>
    r.state.deepSeekCalls[1].messages.map((m) => m.content).join("\n");
  for (const m of modes) {
    const label = m.mode;
    const rows = ROWS.map((row) => ({ ...row, profile_id: m.girl }));
    const withThread = (threadGirl: string): FakeOptions => ({
      ...BASE,
      ledger: ledger({ ai_count: 1, charged: true, practice_mode: m.mode }),
      thread: { profile_id: threadGirl, memory_summary: "這一場原本的記憶。" },
      drawEvents: [{ profile_id: m.girl }, { profile_id: other }],
      rpc: { list_practice_moment_posts: [{ data: rows }, { data: rows }] },
      deepSeekReplies: ["AI reply", m.reply],
      env: { ...QUOTE_ON, ...m.env },
    });
    const asMode = { practiceMode: m.mode, profileId: m.girl };
    const quote = quoteBody({
      ...asMode,
      quotedMomentRef: `g:${m.girl}:2026-06-18:1`,
    });

    // 兩發都用可控制的時鐘、步距不同：真實時鐘量的耗時一定是兩個不同的整數，漏遮了在本機就對不上。
    const plain = await withSteppedPerformanceClock(
      1,
      () => runChat(withThread(other), chatBody(asMode)),
    );
    const quoted = await withSteppedPerformanceClock(
      7,
      () => runChat(withThread(other), quote),
    );
    assertEquals([plain.status, quoted.status], [200, 200], label);
    assert(
      quoted.warns.some((w) => w.event === MISMATCH_WARN),
      `${label}：handler 有認出角色不符`,
    );
    // 先確定分類器真的被叫到，比的才不只是聊天那一發。
    assertEquals(plain.state.deepSeekCalls.length, 2, label);
    assert(
      classifierText(plain).includes(RECENT_BODY),
      `${label}：分類器有七天記憶`,
    );
    // 沒帶引用：角色不符也不記任何引用的 log（不是「角色不符就記」）。
    assertEquals(quoteEvents(plain), [], label);
    // 帶了引用：只多記這一行，聊天、分類器、讀寫、回應與其他 log 逐位元組一樣
    // （standard 只遮 practice_chat_succeeded 裡精簡分類器的耗時毫秒數）。
    assertEquals(quoteEvents(quoted), [{
      level: "warn",
      event: "practice_circle_dm_quote_ignored",
      user: "user-1",
      reason: "profile_mismatch",
    }], label);
    if (m.mode === "standard") {
      const maskedPlain = maskStandardClassifierDuration(
        plain,
        `${label}（沒帶引用）`,
      );
      const maskedQuoted = maskStandardClassifierDuration(
        quoted,
        `${label}（帶引用）`,
      );
      // 遮之前兩發的耗時真的不一樣：拿掉遮罩，下面的比對一定失敗。
      assertNotEquals(maskedQuoted.durationMs, maskedPlain.durationMs, label);
      assertEquals(
        traceWithoutQuoteEvents(maskedQuoted.run),
        traceWithoutQuoteEvents(maskedPlain.run),
        label,
      );
    } else {
      assertEquals(
        traceWithoutQuoteEvents(quoted),
        traceWithoutQuoteEvents(plain),
        label,
      );
    }
    const calls = JSON.stringify([
      quoted.state.deepSeekCalls,
      quoted.state.claudeCalls,
    ]);
    for (const marker of ["herCircleOpening", "her_quoted_post", OLDER_BODY]) {
      assert(!calls.includes(marker), `${label}：${marker}`);
    }
    // 不多讀資料庫：抽卡紀錄一次都沒讀，貼文只有原本的七天記憶那一次。
    assertEquals(drawReads(quoted.state).length, 0, label);
    assertEquals(momentReads(quoted.state).map((c) => c.params), [
      { p_profile_ids: [m.girl], p_since: "2026-06-22" },
    ], label);

    // 對照：關係列就是這一位她時，同樣的引用照用（上面不是因為別的原因才沒用）。
    const same = await runChat(withThread(m.girl), quote);
    assertEquals(same.status, 200, `${label} ${same.text}`);
    assert(!same.warns.some((w) => w.event === MISMATCH_WARN), label);
    assert(chatPrompt(same).includes("herCircleOpening("), label);
    assert(
      classifierText(same).includes(`- 2026-06-18：${OLDER_BODY}`),
      `${label}：分類器也看得到引用的那一則`,
    );
    assertEquals(quoteEvents(same).map((e) => e.event), [
      "practice_circle_dm_quote_applied",
    ], label);
  }
});

Deno.test("standard 耗時遮罩只遮 practice_chat_succeeded 的 conversationAgency.standardClassifierDurationMs：別的 log、別的等級、回應裡同名的欄位照原值比", () => {
  const { state } = makeFake();
  const run: Run = {
    status: 200,
    text: '{"standardClassifierDurationMs":8}',
    state,
    logs: [
      {
        event: "practice_chat_learning_state",
        conversationAgency: { standardClassifierDurationMs: 6 },
      },
      {
        event: "practice_chat_succeeded",
        standardClassifierDurationMs: 5,
        conversationAgency: {
          standardClassifier: "ok",
          standardClassifierDurationMs: 4,
          statePersisted: true,
        },
      },
    ],
    warns: [{
      event: "practice_chat_succeeded",
      conversationAgency: { standardClassifierDurationMs: 3 },
    }],
    errors: [],
  };
  const original = JSON.stringify(run.logs);
  const { run: masked, durationMs } = maskStandardClassifierDuration(
    run,
    "單元",
  );
  assertEquals(durationMs, 4);
  // 序列化出來只差那一個值（key 的位置不變）。
  assertEquals(
    JSON.stringify(masked.logs),
    original.replace(
      '"standardClassifierDurationMs":4',
      '"standardClassifierDurationMs":"<ms>"',
    ),
  );
  // 其餘原封不動，原本的紀錄也沒被改到。
  assert(
    masked.text === run.text && masked.warns === run.warns &&
      masked.errors === run.errors && masked.state === run.state,
  );
  assertEquals(JSON.stringify(run.logs), original);
});

Deno.test('standard 耗時遮罩：practice_chat_succeeded 不是剛好一行、沒有 conversationAgency、或值不是非負整數（包括已經是 "<ms>"）就失敗', () => {
  const { state } = makeFake();
  const runWith = (logs: Record<string, unknown>[]): Run => ({
    status: 200,
    text: "",
    state,
    logs,
    warns: [],
    errors: [],
  });
  const succeeded = (agency?: unknown) => ({
    event: "practice_chat_succeeded",
    ...(agency === undefined ? {} : { conversationAgency: agency }),
  });
  const bad: Array<[string, Record<string, unknown>[]]> = [
    ["沒有這一行", []],
    ["兩行", [
      succeeded({ standardClassifierDurationMs: 1 }),
      succeeded({ standardClassifierDurationMs: 1 }),
    ]],
    ["沒有 conversationAgency", [succeeded()]],
    ["欄位不在", [succeeded({})]],
    ...["<ms>", "12", -1, 1.5, null].map((
      value,
    ): [string, Record<string, unknown>[]] => [
      JSON.stringify(value),
      [succeeded({ standardClassifierDurationMs: value })],
    ]),
  ];
  for (const [name, logs] of bad) {
    assertThrows(
      () => maskStandardClassifierDuration(runWith(logs), name),
      AssertionError,
      undefined,
      name,
    );
  }
});

Deno.test('聊天：旗標關（沒設、只開一個、不是嚴格的 "true"）＋關係列是別位她：帶不帶引用逐位元組一樣，也不記 profile_mismatch（先看旗標與有沒有帶引用，才看角色）', async () => {
  const other = "practice_girl_002";
  const offEnvs: Array<Record<string, string>> = [
    {},
    { MOMENT_CIRCLE_ENABLED: "true" },
    { MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
    { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_DM_QUOTE_ENABLED: "TRUE" },
  ];
  for (const env of offEnvs) {
    const label = JSON.stringify(env);
    const options: FakeOptions = {
      ...BASE,
      env,
      thread: { profile_id: other, memory_summary: "另一位她的舊記憶。" },
      drawEvents: [{ profile_id: GIRL }, { profile_id: other }],
    };
    const plain = await runChat(options, chatBody());
    const quoted = await runChat(options, quoteBody());
    assertEquals([plain.status, quoted.status], [200, 200], label);
    assert(quoted.warns.some((w) => w.event === MISMATCH_WARN), label);
    assertEquals(trace(quoted), trace(plain), label);
    assertEquals(quoteEvents(quoted), [], label);
    assertEquals(drawReads(quoted.state).length, 0, label);
  }
});

Deno.test("聊天：關係列讀取失敗不算角色不符，引用照用（只有確定是別位她才跳過；提示、拆解卡與足跡記憶也只看確定的角色不符）", async () => {
  const r = await runChat(
    { ...BASE, env: QUOTE_ON, threadError: "db down" },
    quoteBody(),
  );
  assertEquals(r.status, 200, r.text);
  assert(
    r.warns.some((w) =>
      w.event === "practice_relationship_thread_fetch_failed"
    ),
    "關係列確實讀取失敗",
  );
  assert(!r.warns.some((w) => w.event === MISMATCH_WARN));
  assert(chatPrompt(r).includes("herCircleOpening("));
  assertEquals(quoteEvents(r), [{
    level: "info",
    event: "practice_circle_dm_quote_applied",
    user: "user-1",
    fresh: true,
  }]);
});

Deno.test("旗標開、引用的查詢卡住：1.5 秒後放行，聊天照常、沒有引用那段", async () => {
  const r = await runChat(
    {
      ...BASE,
      env: QUOTE_ON,
      rpc: {
        list_practice_moment_posts: [{ neverResolves: true }, { data: ROWS }],
      },
    },
    quoteBody(),
  );
  assertEquals(r.status, 200);
  assert(!chatPrompt(r).includes("herCircleOpening"));
  assert(chatPrompt(r).includes(RECENT_BODY), "貼文記憶照常");
  assertEquals(quoteEvents(r).map((e) => e.reason), ["timeout"]);
});

Deno.test("旗標開：引用的查詢跟貼文記憶同時送出（兩邊都等到對方也送出才回；照順序送就會卡到 1.5 秒逾時）", async () => {
  // 不靠真實時間（#166 主審 P3）：兩個貼文讀取都要等到另一個也被呼叫了才回。同時送出
  // 時立刻放行、沒有任何逾時；先等其中一個查完才送另一個的話，先送的那一個會一直等到
  // 1.5 秒逾時，引用或貼文記憶就會不見。
  let called = 0;
  let releaseBoth!: () => void;
  const bothCalled = new Promise<void>((resolve) => (releaseBoth = resolve));
  const latch = () => {
    called += 1;
    if (called === 2) releaseBoth();
    return bothCalled;
  };
  const r = await runChat(
    {
      ...BASE,
      env: QUOTE_ON,
      rpc: {
        list_practice_moment_posts: [
          { data: ROWS, waitFor: latch },
          { data: ROWS, waitFor: latch },
        ],
      },
    },
    quoteBody(),
  );
  assertEquals(r.status, 200);
  assertEquals(called, 2);
  assertEquals(quoteEvents(r).map((e) => e.event), [
    "practice_circle_dm_quote_applied",
  ]);
  assert(chatPrompt(r).includes("herCircleOpening("), "引用沒有逾時");
  assert(chatPrompt(r).includes(RECENT_BODY), "貼文記憶也沒有逾時");
  assertEquals(
    r.warns.filter((w) => w.event === "practice_moment_memory_read_failed"),
    [],
  );
});

Deno.test("旗標開：引用的查詢跟貼文記憶都卡住：各自逾時、都 fail-open，聊天照常", async () => {
  const r = await runChat(
    {
      ...BASE,
      env: QUOTE_ON,
      rpc: {
        list_practice_moment_posts: [
          { neverResolves: true },
          { neverResolves: true },
        ],
      },
    },
    quoteBody(),
  );
  assertEquals(r.status, 200);
  assertEquals(quoteEvents(r).map((e) => e.reason), ["timeout"]);
  assert(!chatPrompt(r).includes("herCircleOpening"));
  assert(!chatPrompt(r).includes(RECENT_BODY), "貼文記憶也逾時（fail-open）");
});

// ── 教練提示與拆解卡（PR-9b）──────────────────────────────────────────────

/** hint 路徑的耗時用真實時鐘（`performance.now()`），比對前把毫秒數遮掉，其餘逐字比。 */
function withoutTimings(t: ReturnType<typeof trace>) {
  return Object.fromEntries(
    Object.entries(t).map(([key, value]) => [
      key,
      typeof value === "string"
        ? value.replace(
          /"(totalDurationMs|latency_ms|attemptDurationMs)":\d+/g,
          '"$1":"<ms>"',
        )
        : value,
    ]),
  );
}

const OLDER_POST: QuotedMoment = {
  postDate: "2026-06-18",
  dayPart: "afternoon",
  body: OLDER_BODY,
  memoryBody: OLDER_BODY,
};

/** 初學模式＋提示模型有回覆，請求才會真的走到產生提示（不是被 403 擋掉的空比對）。 */
const HINT_ON: FakeOptions = {
  ...BASE,
  env: QUOTE_ON,
  ledger: ledger({ ai_count: 1, charged: true, practice_mode: "beginner" }),
  claudeReplies: [validHintJson()],
};
const HINT = hintBody({ practiceMode: "beginner" });

/** standard 走精簡拆解；beginner 走 assisted（兩邊的選項物件是分開組的）。 */
function debriefOn(practiceMode: "standard" | "beginner"): FakeOptions {
  return {
    ...BASE,
    env: QUOTE_ON,
    ledger: ledger({ ai_count: 1, charged: true, practice_mode: practiceMode }),
    claudeReplies: [validDebriefJson()],
  };
}

function claudeMessages(r: Run): ChatMessage[] {
  assertEquals(r.state.claudeCalls.length, 1, r.text);
  return r.state.claudeCalls[0].messages;
}

function countIn(messages: ChatMessage[], part: string): number {
  return messages.reduce(
    (sum, m) => sum + m.content.split(part).length - 1,
    0,
  );
}

/** 每段各拿掉一次：拿掉之後跟沒帶引用時一樣，就證明只多了這幾段。 */
function withoutParts(messages: ChatMessage[], parts: string[]) {
  return messages.map((m) => ({
    ...m,
    content: parts.reduce((text, part) => text.replace(part, ""), m.content),
  }));
}

/**
 * 放了 fresh 引用的那一發換回沒帶引用時的樣子：拿掉貼文證據、例外任務，以及 system 最後
 * 那則「這一輪例外」（#168 主審第 2 輪必修 2）。那則要剛好是 user 前面那一則。
 */
function withoutFreshQuote(
  messages: ChatMessage[],
  prompt: {
    evidence: string;
    task: string | null;
    replyOverride: string | null;
  },
) {
  assert(prompt.task !== null && prompt.replyOverride !== null);
  const overrideAt = messages.length - 2;
  assertEquals(messages[overrideAt], {
    role: "system",
    content: prompt.replyOverride,
  });
  return withoutParts(
    messages.filter((_, index) => index !== overrideAt),
    [prompt.evidence, prompt.task],
  );
}

/** 實際送給 Claude 的 system（幾則 system 接成一段，跟 callClaude 同一個函式）。 */
function systemText(messages: ChatMessage[]): string {
  return claudeRequestMessages(messages).system;
}

/** handler 交給 callClaude 的參數，照 callClaude 真的組成 request body（換掉 fetch，不連網）。 */
async function claudeRequestBody(
  args: ClaudeArgs,
): Promise<Record<string, unknown>> {
  const originalFetch = globalThis.fetch;
  let body: Record<string, unknown> | undefined;
  globalThis.fetch = (_input, init) => {
    body = JSON.parse(String((init as { body?: BodyInit } | undefined)?.body));
    return Promise.resolve(
      new Response(JSON.stringify({ content: [] }), { status: 200 }),
    );
  };
  try {
    // 回應是空的，callClaude 會丟錯；這裡只要它送出去的 body。
    await callClaude(args).catch(() => undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert(body !== undefined);
  return body;
}

/**
 * #168 主審第 2 輪必修 2（Bruce 選的寫法）：實際送出的 request 裡，掛快取的那個 system block
 * 跟沒帶引用的提示一模一樣（共用同一份快取），例外只在後面那個不掛快取的 block；模型、工具、
 * 上限這些欄位一樣，messages 只差 user 那段（證據與任務）。
 */
async function assertSharesPlainHintCache(
  plain: Run,
  quoted: Run,
  replyOverride: string,
  label = "",
) {
  const plainBody = await claudeRequestBody(plain.state.claudeCalls[0]);
  const quotedBody = await claudeRequestBody(quoted.state.claudeCalls[0]);
  const { system: plainSystem, messages: plainTurns, ...plainRest } = plainBody;
  const { system: quotedSystem, messages: quotedTurns, ...quotedRest } =
    quotedBody;
  assert(Array.isArray(plainSystem) && Array.isArray(quotedSystem), label);
  assertEquals(plainSystem.length, 1, label);
  assertEquals(plainSystem[0].cache_control, { type: "ephemeral" }, label);
  assertEquals(quotedSystem, [
    plainSystem[0],
    { type: "text", text: `\n\n${replyOverride}` },
  ], label);
  assertEquals(quotedRest, plainRest, label);
  assert(Array.isArray(plainTurns) && Array.isArray(quotedTurns), label);
  assertEquals(
    quotedTurns.map((turn) => turn.role),
    plainTurns.map((turn) => turn.role),
    label,
  );
}

/** 只讀這一位、從引用那天讀起（同聊天）；提示與拆解卡本來就不讀貼文記憶。 */
const QUOTE_READ = [{ p_profile_ids: [GIRL], p_since: "2026-06-18" }];

Deno.test("提示（旗標開、引用對、fresh＝引用列還掛著）：多三處——貼文證據、改成回這則貼文的例外任務、system 最後那則「這一輪例外」；其他一字不動，原本那段 system 標成快取前綴", async () => {
  const plain = await runChat(HINT_ON, HINT);
  const quoted = await runChat(HINT_ON, {
    ...HINT,
    quotedMomentRef: OLDER_REF,
    quotedMomentFresh: true,
  });
  assertEquals(quoted.status, 200, quoted.text);
  const prompt = hintQuotedPostPrompt(OLDER_POST, {
    fresh: true,
    game: false,
    allowNoPasteable: false,
  });
  const { evidence, task, replyOverride } = prompt;
  assert(task !== null && replyOverride !== null);
  const messages = claudeMessages(quoted);
  assertEquals(countIn(messages, evidence), 1);
  assertEquals(countIn(messages, task), 1);
  assertEquals(countIn(messages, replyOverride), 1);
  assert(messages[messages.length - 1].content.endsWith(
    `${task}只回繁中 JSON。`,
  ));
  // system 跟 user 那段說同一件事（#168 主審第 2 輪必修 2）：例外接在整段 system 最後。
  assert(systemText(messages).endsWith(`\n\n${replyOverride}`));
  assertEquals(withoutFreshQuote(messages, prompt), claudeMessages(plain));
  // 快取：原本那段 system（＝沒帶引用時整段 system）標成前綴；沒帶引用的那一發連 key 都沒有。
  assertEquals(
    quoted.state.claudeCalls[0].systemCachePrefix,
    systemText(claudeMessages(plain)),
  );
  assertEquals("systemCachePrefix" in plain.state.claudeCalls[0], false);
  // 假模型回同一份，App 拿到的提示一樣。
  assertEquals(quoted.text, plain.text);
  assertEquals(momentReads(quoted.state).map((c) => c.params), QUOTE_READ);
  assertEquals(drawReads(quoted.state).length, 1);
  assertEquals(
    momentReads(plain.state).length + drawReads(plain.state).length,
    0,
  );
  assertEquals(quoteEvents(quoted), [{
    level: "info",
    event: "practice_circle_dm_quote_applied",
    user: "user-1",
    mode: "hint",
    fresh: true,
  }]);
});

Deno.test("提示（fresh，#168 主審第 2 輪必修 2）：實際送出的 request 裡，掛快取的 system block 跟沒帶引用的提示一模一樣，例外只在後面不掛快取的那個 block——App 接不接得住「沒有可貼句」都一樣", async () => {
  for (const accepts of [false, true]) {
    const label = `acceptsNoPasteableHint=${accepts}`;
    const extra = accepts ? { acceptsNoPasteableHint: true } : {};
    const plain = await runChat(HINT_ON, { ...HINT, ...extra });
    const quoted = await runChat(HINT_ON, {
      ...HINT,
      ...extra,
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
    });
    assertEquals(plain.status, 200, `${label}：${plain.text}`);
    assertEquals(quoted.status, 200, `${label}：${quoted.text}`);
    const { replyOverride } = hintQuotedPostPrompt(OLDER_POST, {
      fresh: true,
      game: false,
      allowNoPasteable: accepts,
    });
    await assertSharesPlainHintCache(plain, quoted, replyOverride!, label);
  }
});

Deno.test("提示（旗標開、引用對、不是 fresh）：只多貼文證據（寫成稍早回過、照常接她最新一句），沒有例外任務；fresh 不是 true 一律這樣", async () => {
  const plain = await runChat(HINT_ON, HINT);
  const { evidence, task, replyOverride } = hintQuotedPostPrompt(OLDER_POST, {
    fresh: false,
    game: false,
    allowNoPasteable: false,
  });
  assertEquals(task, null);
  assertEquals(replyOverride, null);
  for (const fresh of [undefined, false, "true", 1]) {
    const quoted = await runChat(HINT_ON, {
      ...HINT,
      quotedMomentRef: OLDER_REF,
      ...(fresh === undefined ? {} : { quotedMomentFresh: fresh }),
    });
    const label = JSON.stringify(fresh);
    assertEquals(quoted.status, 200, label);
    const messages = claudeMessages(quoted);
    assertEquals(countIn(messages, evidence), 1, label);
    assertEquals(countIn(messages, "這一則例外"), 0, label);
    // 沒有「這一輪例外」那則、也不標快取前綴（下面「拿掉證據就跟沒帶一樣」也證明了 system 沒動）。
    assertEquals(countIn(messages, "這一輪例外"), 0, label);
    assertEquals(
      "systemCachePrefix" in quoted.state.claudeCalls[0],
      false,
      label,
    );
    assertEquals(
      withoutParts(messages, [evidence]),
      claudeMessages(plain),
      label,
    );
    assertEquals(quoteEvents(quoted), [{
      level: "info",
      event: "practice_circle_dm_quote_applied",
      user: "user-1",
      mode: "hint",
      fresh: false,
    }], label);
  }
});

Deno.test("提示（fresh）：App 宣告接得住「這輪沒有可貼句」時，任務的出口句指向 system 那條出口（那條真的在 system 裡）；沒宣告時出口句改成照前面的規則（#168 主審第 1 輪 P2）", async () => {
  const exitRule = "沒有任何訊息適合送出";
  for (const accepts of [true, false]) {
    const label = `acceptsNoPasteableHint=${accepts}`;
    const body = {
      ...HINT,
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
      ...(accepts ? { acceptsNoPasteableHint: true } : {}),
    };
    const r = await runChat(HINT_ON, body);
    assertEquals(r.status, 200, `${label}：${r.text}`);
    const { task, replyOverride } = hintQuotedPostPrompt(OLDER_POST, {
      fresh: true,
      game: false,
      allowNoPasteable: accepts,
    });
    const messages = claudeMessages(r);
    assertEquals(countIn(messages, task!), 1, label);
    // 任務與「這一輪例外」叫模型照「沒有任何訊息適合送出」那條走，那條就要真的在
    // 原本那則 system 裡（例外那則只是點名它，不算）。
    assertEquals(messages[0].role, "system", label);
    assertEquals(messages[0].content.includes(exitRule), accepts, label);
    assertEquals(task!.includes(`「${exitRule}」`), accepts, label);
    // system 最後的「這一輪例外」照同一個出口走（#168 主審第 2 輪必修 2）。
    assertEquals(countIn(messages, replyOverride!), 1, label);
    assertEquals(
      replyOverride!.includes(`「${exitRule}」`),
      accepts,
      label,
    );
  }
});

Deno.test("提示（fresh）：她已經封鎖他、App 接得住時，模型照出口只給 coaching → 回 200、沒有可貼句（帶了引用也不會變成 503）", async () => {
  const blockedHint = JSON.stringify({
    noPasteableReason: "她已經封鎖你，這輪沒有可以送出的訊息。",
    coaching:
      "她已經把你封鎖了，就算是回她的貼文也送不出去。這時候要學的是收手，尊重她畫下的界線。",
  });
  const r = await runChat(
    { ...HINT_ON, claudeReplies: [blockedHint] },
    {
      ...HINT,
      acceptsNoPasteableHint: true,
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
      turns: [
        { role: "user", text: "妳不回我是什麼意思" },
        { role: "ai", text: "我說了不要再傳訊息給我，我把你封鎖了" },
      ],
    },
  );
  assertEquals(r.status, 200, r.text);
  assertEquals(r.state.claudeCalls.length, 1, "第一發就收");
  assert(
    r.state.claudeCalls[0].messages.some((m) =>
      m.content.includes("herQuotedPost(")
    ),
    "這一發真的帶了貼文",
  );
  const json = JSON.parse(r.text);
  assertEquals(json.replies, []);
  assertEquals(
    json.noPasteableReason,
    "她已經明確表示不想再收到訊息，這一輪沒有可以貼給她的句子。",
  );
  assert(!r.text.includes("herQuotedPost"));
});

Deno.test("提示（Game、旗標開、引用對、fresh）：例外任務換成 Game 版（coaching 照原本的格式），合 Game 契約的提示第一發就送出", async () => {
  // game 只開放給 SR 的她（practice_girl_004）。
  const sr = "practice_girl_004";
  const rows = ROWS.map((row) => ({ ...row, profile_id: sr }));
  const gameHint = validHintJson({
    coaching:
      "Game 心法：熟悉階段先接住她手沖成功的開心。她這句可能是在丟一顆好接的球。速約任務：這輪不約，先把話題養熟。",
  });
  const options: FakeOptions = {
    ...HINT_ON,
    ledger: ledger({ ai_count: 1, charged: true, practice_mode: "game" }),
    drawEvents: [{ profile_id: sr }],
    rpc: { list_practice_moment_posts: [{ data: rows }, { data: rows }] },
    claudeReplies: [gameHint],
  };
  const body = hintBody({ practiceMode: "game", profileId: sr });
  const plain = await runChat(options, body);
  assertEquals(plain.status, 200, plain.text);
  const quoted = await runChat(options, {
    ...body,
    quotedMomentRef: `g:${sr}:2026-06-18:1`,
    quotedMomentFresh: true,
  });
  assertEquals(quoted.status, 200, quoted.text);
  const game = hintQuotedPostPrompt(OLDER_POST, {
    fresh: true,
    game: true,
    allowNoPasteable: false,
  });
  const beginner = hintQuotedPostPrompt(OLDER_POST, {
    fresh: true,
    game: false,
    allowNoPasteable: false,
  });
  const messages = claudeMessages(quoted);
  assertEquals(countIn(messages, game.evidence), 1);
  assertEquals(countIn(messages, game.task!), 1);
  assertEquals(countIn(messages, beginner.task!), 0);
  assertEquals(countIn(messages, game.replyOverride!), 1);
  assert(messages[messages.length - 1].content.endsWith(
    `${game.task}只回繁中 JSON。`,
  ));
  assertEquals(withoutFreshQuote(messages, game), claudeMessages(plain));
  await assertSharesPlainHintCache(plain, quoted, game.replyOverride!);
  assertEquals(quoted.text, plain.text);
});

Deno.test("提示：預先產生（prefetch）的那一發也查引用、帶貼文（正式請求重播的就是這一發）", async () => {
  const options: FakeOptions = {
    ...HINT_ON,
    env: { ...QUOTE_ON, PRACTICE_HINT_PREFETCH_ENABLED: "true" },
  };
  const r = await runChat(options, {
    ...HINT,
    requestId: "prefetch-quote",
    prefetch: true,
    expectedAiCount: 1,
    quotedMomentRef: OLDER_REF,
    quotedMomentFresh: true,
  });
  assertEquals(r.status, 200, r.text);
  assertEquals(JSON.parse(r.text), { prefetched: true });
  const { evidence, task, replyOverride } = hintQuotedPostPrompt(OLDER_POST, {
    fresh: true,
    game: false,
    allowNoPasteable: false,
  });
  const messages = claudeMessages(r);
  assertEquals(countIn(messages, evidence), 1);
  assertEquals(countIn(messages, task!), 1);
  assertEquals(countIn(messages, replyOverride!), 1);
  assert(typeof r.state.claudeCalls[0].systemCachePrefix === "string");
  assertEquals(quoteEvents(r).map((e) => [e.event, e.mode, e.fresh]), [
    ["practice_circle_dm_quote_applied", "hint", true],
  ]);
});

Deno.test("提示：預先產生帶貼文 A → 他改了引用 → 正式按下：同一個 requestId 重播 A 那一發（伺服器不比對引用，9c 要換新 id）；新的 requestId 才照新引用產生", async () => {
  // 主審第 1 輪的測試缺口：一路走完「預產 A、改引用、正式按下」。替身的提示紀錄沒有
  // 狀態，所以把第一步真正存下的那一份（record_practice_hint 的 p_result）原樣交給第二
  // 步的替身，當作資料庫裡那一列。
  const env = { ...QUOTE_ON, PRACTICE_HINT_PREFETCH_ENABLED: "true" };
  const POST_A_HINT = validHintJson({
    warmUp: "十天前第一次手沖成功，現在還會自己沖嗎？",
    steady: "第一次手沖就成功，那天應該很有成就感吧。",
    coaching: "他要回的是她手沖成功那則貼文：先接住手沖，再問她現在的習慣。",
  });
  const prefetch = await runChat(
    { ...HINT_ON, env, claudeReplies: [POST_A_HINT] },
    {
      ...HINT,
      requestId: "prefetch-then-press",
      prefetch: true,
      expectedAiCount: 1,
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
    },
  );
  assertEquals(prefetch.status, 200, prefetch.text);
  assertEquals(JSON.parse(prefetch.text), { prefetched: true });
  assertEquals(countIn(claudeMessages(prefetch), "herQuotedPost("), 1);
  const recorded = prefetch.state.rpcCalls.filter((c) =>
    c.fn === "record_practice_hint"
  );
  assertEquals(recorded.length, 1);
  assertEquals(recorded[0].params.p_request_id, "prefetch-then-press");
  const snapshot = recorded[0].params.p_result as Record<string, unknown>;

  // 他把引用換成另一則（6/27 那則）後按下，App 卻沿用同一個 requestId。
  const RECENT_REF = `g:${GIRL}:2026-06-27:0`;
  const sameId = await runChat(
    {
      ...HINT_ON,
      env,
      hintRequest: {
        state: "prefetched",
        charged: false,
        is_prefetch: true,
        claimed_ai_count: 1,
        result: snapshot,
      },
    },
    {
      ...HINT,
      requestId: "prefetch-then-press",
      expectedAiCount: 1,
      quotedMomentRef: RECENT_REF,
      quotedMomentFresh: true,
    },
  );
  assertEquals(sameId.status, 200, sameId.text);
  assertEquals(
    sameId.state.rpcCalls.filter((c) =>
      c.fn === "settle_prefetched_practice_hint"
    ).length,
    1,
  );
  assertEquals(sameId.state.claudeCalls.length, 0, "不重新產生");
  assertEquals(
    drawReads(sameId.state).length + momentReads(sameId.state).length,
    0,
    "不查新的引用",
  );
  assertEquals(quoteEvents(sameId), []);
  const replayed = JSON.parse(sameId.text);
  assert(JSON.stringify(replayed.replies).includes("手沖"), sameId.text);
  assertEquals(replayed.replies, snapshot.replies, "拿到的是回貼文 A 的那一發");
  assertEquals(replayed.coaching, snapshot.coaching);

  // 換新的 requestId：照新引用產生（只查 6/27 那則），跟 A 那一發無關。
  const newId = await runChat(
    { ...HINT_ON, env },
    {
      ...HINT,
      requestId: "press-after-change",
      expectedAiCount: 1,
      quotedMomentRef: RECENT_REF,
      quotedMomentFresh: true,
    },
  );
  assertEquals(newId.status, 200, newId.text);
  const { evidence } = hintQuotedPostPrompt({
    postDate: "2026-06-27",
    dayPart: "morning",
    body: RECENT_BODY,
    memoryBody: RECENT_BODY,
  }, { fresh: true, game: false, allowNoPasteable: false });
  const messages = claudeMessages(newId);
  assertEquals(countIn(messages, evidence), 1);
  assertEquals(countIn(messages, OLDER_BODY), 0);
  assertEquals(momentReads(newId.state).map((c) => c.params), [
    { p_profile_ids: [GIRL], p_since: "2026-06-27" },
  ]);
  assertEquals(quoteEvents(newId).map((e) => [e.event, e.fresh]), [
    ["practice_circle_dm_quote_applied", true],
  ]);
});

Deno.test("提示：重播已存的結果不叫模型，也不查引用、不記 log", async () => {
  const stored = {
    replies: [
      { type: "warm_up", text: "先前那句 warm up" },
      { type: "steady", text: "先前那句 steady" },
    ],
    coaching: "先前的 coaching",
    costDeducted: 1,
    hintUsedCount: 1,
    provider: "anthropic",
    model: "stored-model",
    generationSource: "model",
    fallbackUsed: false,
    qualitySchemaVersion: HINT_QUALITY_SCHEMA_VERSION,
    hintReviewSchemaVersion: HINT_REVIEW_SCHEMA_VERSION,
    failoverUsed: false,
    generatedAt: "2026-06-28T03:59:00.000Z",
    monthlyRemaining: 289,
    dailyRemaining: 47,
  };
  const r = await runChat(
    {
      ...HINT_ON,
      rpc: {
        ...BOTH_READS,
        claim_practice_hint_generation: [{
          data: {
            current_hint_count: 1,
            replay: true,
            stored_result: stored,
            stored_charged: true,
          },
        }],
      },
    },
    {
      ...HINT,
      requestId: "replayed-hint",
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
    },
  );
  assertEquals(r.status, 200, r.text);
  assertEquals(JSON.parse(r.text).coaching, "先前的 coaching");
  assertEquals(r.state.claudeCalls.length, 0);
  assertEquals(drawReads(r.state).length + momentReads(r.state).length, 0);
  assertEquals(quoteEvents(r), []);
});

Deno.test("提示：限流擋下時回 429，引用的查詢不記 log（也不把請求吊住）", async () => {
  const r = await runChat(
    {
      ...HINT_ON,
      rpc: {
        ...BOTH_READS,
        increment_model_usage: [{ error: "MODEL_RATE_LIMITED_MINUTE" }],
      },
    },
    { ...HINT, quotedMomentRef: OLDER_REF, quotedMomentFresh: true },
  );
  assertEquals(r.status, 429, r.text);
  assertEquals(r.state.claudeCalls.length, 0);
  assertEquals(quoteEvents(r), []);
});

for (const practiceMode of ["standard", "beginner"] as const) {
  Deno.test(`拆解卡（${practiceMode}，旗標開、引用對）：多一段貼文（接在生活情境後面、舊記憶前面），其他一字不動；fresh 丟掉`, async () => {
    const options = debriefOn(practiceMode);
    const plain = await runChat(options, debriefBody());
    const quoted = await runChat(options, {
      ...debriefBody(),
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
    });
    assertEquals(quoted.status, 200, quoted.text);
    const evidence = debriefQuotedPostPrompt(OLDER_POST);
    const messages = claudeMessages(quoted);
    assertEquals(countIn(messages, evidence), 1);
    assertEquals(
      withoutParts(messages, [evidence]),
      claudeMessages(plain),
    );
    assertEquals(quoted.text, plain.text);
    assertEquals(momentReads(quoted.state).map((c) => c.params), QUOTE_READ);
    assertEquals(drawReads(quoted.state).length, 1);
    assertEquals(quoteEvents(quoted), [{
      level: "info",
      event: "practice_circle_dm_quote_applied",
      user: "user-1",
      mode: "debrief",
    }]);
  });
}

Deno.test("拆解卡：重播已存的卡不叫模型，也不查引用、不記 log", async () => {
  const r = await runChat(
    {
      ...debriefOn("standard"),
      ledger: ledger({ ai_count: 1, charged: true, debrief_count: 1 }),
      rpc: {
        ...BOTH_READS,
        claim_practice_debrief: [{
          data: [{
            current_debrief_count: 1,
            replay: true,
            in_flight: false,
            stored_result: {
              card: { summary: "先前的拆解", suggestedLine: "先前那句" },
              costDeducted: 0,
              generationSource: "model",
              fallbackUsed: false,
              qualitySchemaVersion: DEBRIEF_QUALITY_SCHEMA_VERSION,
            },
          }],
        }],
      },
    },
    { ...debriefBody(), quotedMomentRef: OLDER_REF },
  );
  assertEquals(r.status, 200, r.text);
  assertEquals(JSON.parse(r.text).card.summary, "先前的拆解");
  assertEquals(r.state.claudeCalls.length, 0);
  assertEquals(drawReads(r.state).length + momentReads(r.state).length, 0);
  assertEquals(quoteEvents(r), []);
});

Deno.test('提示與拆解卡，旗標關（沒設、只開一個、不是嚴格的 "true"）：帶不帶引用，prompt、讀寫、回應與 log 逐位元組一樣', async () => {
  const envs: Array<Record<string, string | undefined>> = [
    {},
    { MOMENT_CIRCLE_ENABLED: "true" },
    { MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
    ...["", "1", "TRUE", " true", "false"].map((flag) => ({
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_DM_QUOTE_ENABLED: flag,
    })),
  ];
  const quote = { quotedMomentRef: OLDER_REF, quotedMomentFresh: true };
  for (const env of envs) {
    const label = JSON.stringify(env);
    const hintOptions = { ...HINT_ON, env };
    const plainHint = await runChat(hintOptions, HINT);
    assertEquals(
      plainHint.state.claudeCalls.length,
      1,
      `${label}：真的產生了提示`,
    );
    const quotedHint = await runChat(hintOptions, { ...HINT, ...quote });
    assertEquals(
      withoutTimings(trace(quotedHint)),
      withoutTimings(trace(plainHint)),
      `${label}：hint`,
    );
    assertEquals(drawReads(quotedHint.state).length, 0, label);
    assertEquals(momentReads(quotedHint.state).length, 0, label);

    const debriefOptions = { ...debriefOn("beginner"), env };
    const plainDebrief = await runChat(debriefOptions, debriefBody());
    assertEquals(
      plainDebrief.state.claudeCalls.length,
      1,
      `${label}：真的產生了拆解卡`,
    );
    const quotedDebrief = await runChat(debriefOptions, {
      ...debriefBody(),
      ...quote,
    });
    assertEquals(
      withoutTimings(trace(quotedDebrief)),
      withoutTimings(trace(plainDebrief)),
      `${label}：debrief`,
    );
    assertEquals(
      quoteEvents(quotedHint).length + quoteEvents(quotedDebrief).length,
      0,
      label,
    );
  }
});

Deno.test("提示與拆解卡，旗標開、沒帶引用：不查、不記，跟旗標關時逐位元組一樣", async () => {
  const off = await runChat({ ...HINT_ON, env: {} }, HINT);
  const on = await runChat(HINT_ON, HINT);
  assertEquals(withoutTimings(trace(on)), withoutTimings(trace(off)));
  const offDebrief = await runChat(
    { ...debriefOn("standard"), env: {} },
    debriefBody(),
  );
  const onDebrief = await runChat(debriefOn("standard"), debriefBody());
  assertEquals(
    withoutTimings(trace(onDebrief)),
    withoutTimings(trace(offDebrief)),
  );
});

Deno.test("提示與拆解卡，旗標開、引用用不上：照常產生、prompt 跟沒帶時一樣，只多一行 warn（帶 mode、只記原因）", async () => {
  const plainHint = claudeMessages(await runChat(HINT_ON, HINT));
  const plainDebrief = claudeMessages(
    await runChat(debriefOn("standard"), debriefBody()),
  );
  const cases: Array<{
    name: string;
    ref: string;
    options?: Partial<FakeOptions>;
    reason: string;
    reads: number;
  }> = [
    {
      name: "生活圈的貼文",
      ref: "c:pb_002:2026-06-27:0",
      reason: "passerby",
      reads: 0,
    },
    {
      name: "別位她",
      ref: "g:practice_girl_002:2026-06-27:0",
      reason: "other_profile",
      reads: 0,
    },
    {
      name: "鍵壞掉",
      ref: `g:${GIRL}:2026-02-30:0`,
      reason: "malformed",
      reads: 0,
    },
    {
      name: "超過 14 天",
      ref: `g:${GIRL}:2026-06-14:0`,
      reason: "out_of_window",
      reads: 0,
    },
    {
      name: "沒抽過她",
      ref: OLDER_REF,
      options: { drawEvents: [{ profile_id: "practice_girl_002" }] },
      reason: "not_drawn",
      reads: 1,
    },
    {
      name: "抽卡紀錄讀不到",
      ref: OLDER_REF,
      options: { drawEventsError: "db down" },
      reason: "read_failed",
      reads: 1,
    },
    {
      name: "那一格沒有貼文",
      ref: `g:${GIRL}:2026-06-18:0`,
      reason: "not_found",
      reads: 1,
    },
  ];
  for (const c of cases) {
    for (const mode of ["hint", "debrief"] as const) {
      const label = `${c.name}（${mode}）`;
      const r = mode === "hint"
        ? await runChat(
          { ...HINT_ON, ...c.options },
          { ...HINT, quotedMomentRef: c.ref, quotedMomentFresh: true },
        )
        : await runChat(
          { ...debriefOn("standard"), ...c.options },
          { ...debriefBody(), quotedMomentRef: c.ref },
        );
      assertEquals(r.status, 200, `${label}：${r.text}`);
      assertEquals(
        claudeMessages(r),
        mode === "hint" ? plainHint : plainDebrief,
        label,
      );
      assertEquals(
        [drawReads(r.state).length, momentReads(r.state).length],
        [c.reads, c.reads],
        label,
      );
      const events = quoteEvents(r);
      assertEquals(events.length, 1, label);
      assertEquals(events[0].event, "practice_circle_dm_quote_ignored", label);
      assertEquals(events[0].level, "warn", label);
      assertEquals(events[0].mode, mode, label);
      assertEquals(events[0].reason, c.reason, label);
      assert(!("fresh" in events[0]), `${label}：用不上時不記 fresh`);
      assert(
        !JSON.stringify(events[0]).includes(c.ref),
        `${label}：warn 不記鍵`,
      );
    }
  }
});

Deno.test("提示與拆解卡，旗標開、引用的查詢卡住：1.5 秒後放行，照常產生、沒有貼文那段", async () => {
  const stuck = {
    ...BOTH_READS,
    list_practice_moment_posts: [{ neverResolves: true }],
  };
  const hint = await runChat(
    { ...HINT_ON, rpc: stuck },
    { ...HINT, quotedMomentRef: OLDER_REF, quotedMomentFresh: true },
  );
  assertEquals(hint.status, 200, hint.text);
  assertEquals(countIn(claudeMessages(hint), "herQuotedPost"), 0);
  assertEquals(quoteEvents(hint).map((e) => [e.mode, e.reason]), [
    ["hint", "timeout"],
  ]);
  const debrief = await runChat(
    { ...debriefOn("standard"), rpc: stuck },
    { ...debriefBody(), quotedMomentRef: OLDER_REF },
  );
  assertEquals(debrief.status, 200, debrief.text);
  assertEquals(countIn(claudeMessages(debrief), "herQuotedPost"), 0);
  assertEquals(quoteEvents(debrief).map((e) => [e.mode, e.reason]), [
    ["debrief", "timeout"],
  ]);
});

// ── 查引用不能吃掉模型的時間（主審第 1 輪 P2）──────────────────────────────
//
// 提示與拆解卡各打最多兩發，每發留滿單發逾時，再加 runSingleShot 的 1 秒安全邊際，
// 剩下的才可以等引用：兩種模式剛好都是「4 秒減掉已經用掉的時間」。假時鐘第一次（請求
// 開始）回 0，之後一律回第二個值：4,000＝一刻都不能等，3,000＝最多等 1 秒。

type CoachMode = "hint" | "debrief";
const NO_SPARE_CLOCK = [0, 4_000];
const ONE_SECOND_SPARE_CLOCK = [0, 3_000];

function coachOptions(
  mode: CoachMode,
  extra: Partial<FakeOptions> = {},
): FakeOptions {
  return { ...(mode === "hint" ? HINT_ON : debriefOn("standard")), ...extra };
}

function coachBody(mode: CoachMode, quoted: boolean) {
  if (mode === "hint") {
    return quoted
      ? { ...HINT, quotedMomentRef: OLDER_REF, quotedMomentFresh: true }
      : HINT;
  }
  return quoted
    ? { ...debriefBody(), quotedMomentRef: OLDER_REF }
    : debriefBody();
}

/**
 * 貼文讀取一直等到測試放行。回應送出之後才放：放行後只剩微任務，等一個巨任務，查詢就
 * 收尾並清掉自己的 1.5 秒計時器（不留懸置的計時器）。
 */
function heldReads() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return {
    rpc: {
      ...BOTH_READS,
      list_practice_moment_posts: [{ data: ROWS, waitFor: () => opened }],
    },
    async release() {
      open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

async function timedRun(options: FakeOptions, body: unknown) {
  const startedAt = performance.now();
  const r = await runChat(options, body);
  return { r, elapsedMs: performance.now() - startedAt };
}

/**
 * 引用在組提示之前就真的查完：跟它同時跑的限流檢查晚一個巨任務才回。假資料庫只走微任務，
 * 不這樣做的話，handler 走到組提示時查詢還在半路上（主審第 2 輪必修 1 之前，是一刻都不能等
 * 時多排的那個 0 毫秒計時器順手讓它跑完的）。
 */
const LOOKUP_DONE_FIRST = {
  ...BOTH_READS,
  increment_model_usage: [{
    data: true,
    waitFor: () => new Promise((resolve) => setTimeout(resolve, 0)),
  }],
};

function ignoredLine(mode: CoachMode, reason: string) {
  return {
    level: "warn",
    event: "practice_circle_dm_quote_ignored",
    user: "user-1",
    mode,
    reason,
  };
}

for (const mode of ["hint", "debrief"] as const) {
  Deno.test(`${mode}：一刻都不能等、引用還沒查完 → 不等它，記 generation_deadline，模型那一發跟沒帶引用時一模一樣`, async () => {
    const plain = await runChat(
      coachOptions(mode, { monotonicNowValues: NO_SPARE_CLOCK }),
      coachBody(mode, false),
    );
    assertEquals(plain.status, 200, plain.text);
    const held = heldReads();
    const { r, elapsedMs } = await timedRun(
      coachOptions(mode, {
        monotonicNowValues: NO_SPARE_CLOCK,
        rpc: held.rpc,
      }),
      coachBody(mode, true),
    );
    await held.release();

    assertEquals(r.status, 200, r.text);
    // 引用自己的 1.5 秒、或多等 1 秒（少算安全邊際）都會超過這個上限。
    assert(elapsedMs < 500, `沒有等引用：${Math.round(elapsedMs)}ms`);
    assertEquals(momentReads(r.state).length, 1, "查詢有送出");
    // 模型、單發逾時、訊息與回給 App 的內容都跟沒帶引用時一樣。
    assertEquals(
      JSON.stringify(r.state.claudeCalls),
      JSON.stringify(plain.state.claudeCalls),
    );
    assertEquals(r.text, plain.text);
    assertEquals(quoteEvents(r), [ignoredLine(mode, "generation_deadline")]);
  });

  Deno.test(`${mode}：一刻都不能等、但引用已經查完 → 照用（不用等），模型的單發逾時不變`, async () => {
    const plain = await runChat(
      coachOptions(mode, { monotonicNowValues: NO_SPARE_CLOCK }),
      coachBody(mode, false),
    );
    const r = await runChat(
      coachOptions(mode, {
        monotonicNowValues: NO_SPARE_CLOCK,
        rpc: LOOKUP_DONE_FIRST,
      }),
      coachBody(mode, true),
    );
    assertEquals(r.status, 200, r.text);
    assertEquals(countIn(claudeMessages(r), "herQuotedPost("), 1);
    assertEquals(
      r.state.claudeCalls.map((c) => [c.model, c.timeoutMs]),
      plain.state.claudeCalls.map((c) => [c.model, c.timeoutMs]),
    );
    assertEquals(quoteEvents(r).map((e) => e.event), [
      "practice_circle_dm_quote_applied",
    ]);
  });

  Deno.test(`${mode}：還能等 1 秒、引用 0.3 秒後查完 → 等到並照用`, async () => {
    const r = await runChat(
      coachOptions(mode, {
        monotonicNowValues: ONE_SECOND_SPARE_CLOCK,
        rpc: {
          ...BOTH_READS,
          list_practice_moment_posts: [{
            data: ROWS,
            waitFor: () => new Promise((resolve) => setTimeout(resolve, 300)),
          }],
        },
      }),
      coachBody(mode, true),
    );
    assertEquals(r.status, 200, r.text);
    assertEquals(countIn(claudeMessages(r), "herQuotedPost("), 1);
    assertEquals(quoteEvents(r).map((e) => e.event), [
      "practice_circle_dm_quote_applied",
    ]);
  });

  Deno.test(`${mode}：還能等 1 秒、引用一直沒回 → 1 秒就放棄（generation_deadline），不等到引用自己的 1.5 秒逾時`, async () => {
    const held = heldReads();
    const { r, elapsedMs } = await timedRun(
      coachOptions(mode, {
        monotonicNowValues: ONE_SECOND_SPARE_CLOCK,
        rpc: held.rpc,
      }),
      coachBody(mode, true),
    );
    await held.release();
    assertEquals(r.status, 200, r.text);
    assert(elapsedMs >= 900, `有等：${Math.round(elapsedMs)}ms`);
    assertEquals(countIn(claudeMessages(r), "herQuotedPost"), 0);
    assertEquals(quoteEvents(r), [ignoredLine(mode, "generation_deadline")]);
  });
}

// ── 剩餘時間剛好等於模型起跑門檻（#168 主審第 2 輪必修 1）────────────────────
//
// runSingleShot 剩不到 3,000 毫秒就不叫那個模型（deadline_exhausted）。剛好剩 3,000 毫秒時
// 可等時間算出 0；這時只要讓出一次巨任務（例如排一個 0 毫秒計時器），時鐘就往前走，兩發都
// 跳過、回 503，沒帶引用時卻是 200。上面那組假時鐘在等待期間固定不動，抓不到這個邊界；這裡
// 的假時鐘只要中間跑過計時器就多走 1 毫秒。

/**
 * 請求開始回 0；第二次讀（帶引用時是算可等時間，沒帶時是第一發起跑）回「剛好剩 3,000
 * 毫秒」：提示是 32 秒、拆解卡是 42 秒（請求死線分別是 35、45 秒）。之後只要跑過計時器，
 * 就回多 1 毫秒。
 */
function startThresholdClock(mode: CoachMode): () => number {
  const atThreshold = mode === "hint" ? 32_000 : 42_000;
  let reads = 0;
  let timerRan = false;
  return () => {
    reads += 1;
    if (reads === 1) return 0;
    if (reads === 2) {
      // 一樣 0 毫秒的計時器先排先跑：handler 之後排的任何計時器跑之前，這個一定已經跑過。
      setTimeout(() => (timerRan = true), 0);
      return atThreshold;
    }
    return timerRan ? atThreshold + 1 : atThreshold;
  };
}

/** 讓假時鐘排的計時器跑完，測試結束時不留懸置的計時器。 */
function flushTimers() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

for (const mode of ["hint", "debrief"] as const) {
  Deno.test(`${mode}：剛好剩 3,000 毫秒、引用還沒查完 → 不讓出、不排計時器，第一發照常起跑（200），跟沒帶引用時一模一樣`, async () => {
    const plain = await runChat(
      coachOptions(mode, { monotonicNow: startThresholdClock(mode) }),
      coachBody(mode, false),
    );
    assertEquals(plain.status, 200, plain.text);
    // 剩 3,000 毫秒起跑：單發逾時是 2,000（扣掉 1 秒安全邊際），確定卡在門檻上。
    assertEquals(plain.state.claudeCalls.map((c) => c.timeoutMs), [2_000]);
    const held = heldReads();
    const r = await runChat(
      coachOptions(mode, {
        monotonicNow: startThresholdClock(mode),
        rpc: held.rpc,
      }),
      coachBody(mode, true),
    );
    await held.release();

    assertEquals(r.status, 200, r.text);
    assertEquals(momentReads(r.state).length, 1, "查詢有送出");
    assertEquals(
      JSON.stringify(r.state.claudeCalls),
      JSON.stringify(plain.state.claudeCalls),
    );
    assertEquals(r.text, plain.text);
    assertEquals(quoteEvents(r), [ignoredLine(mode, "generation_deadline")]);
  });

  Deno.test(`${mode}：剛好剩 3,000 毫秒、引用已經查完 → 照用，第一發照常起跑（單發逾時 2,000）`, async () => {
    const r = await runChat(
      coachOptions(mode, {
        monotonicNow: startThresholdClock(mode),
        rpc: LOOKUP_DONE_FIRST,
      }),
      coachBody(mode, true),
    );
    await flushTimers();
    assertEquals(r.status, 200, r.text);
    assertEquals(r.state.claudeCalls.map((c) => c.timeoutMs), [2_000]);
    assertEquals(countIn(claudeMessages(r), "herQuotedPost("), 1);
    assertEquals(quoteEvents(r).map((e) => e.event), [
      "practice_circle_dm_quote_applied",
    ]);
  });
}

Deno.test("提示與拆解卡：限流擋下回 429 時，不等還沒查完的引用（立刻回、不記 log）", async () => {
  for (const mode of ["hint", "debrief"] as const) {
    const held = heldReads();
    const { r, elapsedMs } = await timedRun(
      coachOptions(mode, {
        rpc: {
          ...held.rpc,
          increment_model_usage: [{ error: "MODEL_RATE_LIMITED_MINUTE" }],
        },
      }),
      coachBody(mode, true),
    );
    await held.release();
    assertEquals(r.status, 429, `${mode}：${r.text}`);
    assertEquals(momentReads(r.state).length, 1, `${mode}：查詢有送出`);
    assert(elapsedMs < 500, `${mode}：沒有等引用：${Math.round(elapsedMs)}ms`);
    assertEquals(r.state.claudeCalls.length, 0, mode);
    assertEquals(quoteEvents(r), [], mode);
  }
});

// ── 這一場的關係列是別的角色：不用引用（主審第 1 輪 P2）───────────────────

Deno.test("提示與拆解卡：關係列是別位她（兩位他都抽過）→ 不查、不用引用，只記一行 profile_mismatch；同一位她時照用", async () => {
  const other = "practice_girl_002";
  const drawEvents = [{ profile_id: GIRL }, { profile_id: other }];
  for (const mode of ["hint", "debrief"] as const) {
    const mismatch: Partial<FakeOptions> = {
      thread: { profile_id: other, memory_summary: "另一位她的舊記憶。" },
      drawEvents,
    };
    const plain = await runChat(
      coachOptions(mode, mismatch),
      coachBody(mode, false),
    );
    const quoted = await runChat(
      coachOptions(mode, mismatch),
      coachBody(mode, true),
    );
    assertEquals(quoted.status, 200, `${mode}：${quoted.text}`);
    assert(
      quoted.warns.some((w) =>
        w.event === "practice_relationship_thread_profile_mismatch"
      ),
      `${mode}：handler 有認出角色不符`,
    );
    assertEquals(claudeMessages(quoted), claudeMessages(plain), mode);
    assertEquals(quoted.text, plain.text, mode);
    assertEquals(
      drawReads(quoted.state).length + momentReads(quoted.state).length,
      0,
      `${mode}：不多讀資料庫`,
    );
    assertEquals(
      quoteEvents(quoted),
      [ignoredLine(mode, "profile_mismatch")],
      mode,
    );

    // 對照：關係列就是這一位她時，同樣的引用照用（上面不是因為別的原因才沒用）。
    const same = await runChat(
      coachOptions(mode, {
        thread: { profile_id: GIRL, memory_summary: "她的舊記憶。" },
        drawEvents,
      }),
      coachBody(mode, true),
    );
    assertEquals(same.status, 200, `${mode}：${same.text}`);
    assertEquals(countIn(claudeMessages(same), "herQuotedPost("), 1, mode);
    assertEquals(quoteEvents(same).map((e) => e.event), [
      "practice_circle_dm_quote_applied",
    ], mode);
  }
});

// ── 失敗診斷不存貼文（#168 主審第 1 輪 P2；Bruce 建議這樣做，Eric 決定）────────────
// 兩發都被守門打回、救不回來時，ai_logs 的失敗列原本會存被打回的候選原文（最多 2,000
// 字）。這一發的 prompt 放了引用的貼文時，候選可能抄了貼文，所以只留模型、代碼與長度。

/** 兩發都不是 JSON（救不回來），而且都抄了貼文。 */
const COPIED_POST_REPLIES = [
  `抱歉，${OLDER_BODY}`,
  `我還是想說：${OLDER_BODY}`,
];

/** 兩發的訊息接在一起（每一發都要放了貼文，才算這一發的 prompt 有貼文）。 */
function allClaudeMessages(r: Run): ChatMessage[] {
  return r.state.claudeCalls.flatMap((call) => call.messages);
}

function aiLogRows(r: Run) {
  return r.state.inserts
    .filter((insert) => insert.table === "ai_logs")
    .map((insert) => insert.values);
}

for (
  const [name, options, body] of [
    ["提示", { ...HINT_ON, claudeReplies: COPIED_POST_REPLIES }, HINT],
    [
      "拆解卡（standard）",
      { ...debriefOn("standard"), claudeReplies: COPIED_POST_REPLIES },
      debriefBody(),
    ],
    [
      "拆解卡（beginner）",
      { ...debriefOn("beginner"), claudeReplies: COPIED_POST_REPLIES },
      debriefBody(),
    ],
  ] as const
) {
  Deno.test(`${name}：兩發都被打回、救不回來 → 放了貼文的那一發，失敗列只留模型、代碼與長度，不存原文；沒放貼文時照舊存原文（#168 主審第 1 輪 P2）`, async () => {
    const quotedBody = {
      ...body,
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
    };
    const plain = await runChat(options, body);
    const injected = await runChat(options, quotedBody);
    // 帶了引用但沒放進 prompt：沒抽過她、旗標關。
    const notDrawn = await runChat(
      { ...options, drawEvents: [{ profile_id: "practice_girl_002" }] },
      quotedBody,
    );
    const flagOff = await runChat({ ...options, env: {} }, quotedBody);
    for (const r of [plain, injected, notDrawn, flagOff]) {
      assertEquals(r.status, 503, r.text);
      assertEquals(r.state.claudeCalls.length, 2, r.text);
    }
    assertEquals(countIn(allClaudeMessages(injected), "herQuotedPost("), 2);
    for (const r of [plain, notDrawn, flagOff]) {
      assertEquals(countIn(allClaudeMessages(r), "herQuotedPost("), 0);
    }
    // App 拿到的 503 一樣；只差失敗列存不存原文。
    assertEquals(injected.text, plain.text);

    const [plainRow] = aiLogRows(plain);
    const [injectedRow] = aiLogRows(injected);
    assertEquals(aiLogRows(plain).length, 1);
    assertEquals(aiLogRows(injected).length, 1);
    const plainCandidates = (plainRow.response_body as {
      rejectedCandidates: Array<{ model: string; code: string; raw: string }>;
    }).rejectedCandidates;
    // 沒放貼文：照舊存兩發的原文（抄了貼文也存，因為那一發根本沒看過貼文）。
    assertEquals(plainCandidates.map((c) => c.raw), [...COPIED_POST_REPLIES]);
    assertEquals(injectedRow.response_body, {
      rejectedCandidates: plainCandidates.map((c) => ({
        model: c.model,
        code: c.code,
        rawLength: c.raw.length,
        rawOmitted: "quoted_moment",
      })),
    });
    assertEquals(JSON.stringify(aiLogRows(injected)).includes("手沖"), false);
    for (const key of ["status", "error_code", "error_message", "model"]) {
      assertEquals(injectedRow[key], plainRow[key], key);
    }
    // 帶了引用但沒放進 prompt：跟沒帶時一樣存原文。
    for (const r of [notDrawn, flagOff]) {
      assertEquals(aiLogRows(r).length, 1);
      assertEquals(aiLogRows(r)[0].response_body, plainRow.response_body);
    }
  });
}

// 回貼文的建議句會提到貼文裡才有的地點與細節：帶了引用時，事實門與字面 grounding 都要
// 看得到這則貼文，不然會被記成捏造／沒碰到對話（這兩道是偏好門，只記 finding）。
const PLACE_BODY = "下午在中山站附近的書店待了兩小時。";
const PLACE_ROWS = [momentRow(), { ...OLDER_ROW, body: PLACE_BODY }];
const PLACE_READS = {
  list_practice_moment_posts: [{ data: PLACE_ROWS }, { data: PLACE_ROWS }],
};

function findingCodes(r: Run, event: string): string[] {
  return r.logs
    .filter((line) => line.event === event)
    .flatMap((line) => line.codes as string[]);
}

Deno.test("提示：回貼文的建議句提到貼文裡的地點，帶了引用就不記捏造、不記沒碰到對話；沒帶照記", async () => {
  const placeHint = JSON.stringify({
    warmUp: "妳下午在中山站附近的書店待了兩小時，有挖到想帶回家的書嗎？",
    steady: "中山站那間書店能待兩小時，應該是很好逛的地方吧。",
    coaching:
      "他要回的是她在中山站附近書店待了兩小時那則貼文，先接住書店，再問她挖到什麼書。",
  });
  const options: FakeOptions = {
    ...HINT_ON,
    rpc: PLACE_READS,
    claudeReplies: [placeHint, placeHint],
  };
  const without = await runChat(options, HINT);
  assertEquals(without.status, 200, without.text);
  const withoutCodes = findingCodes(
    without,
    "practice_chat_hint_quality_finding",
  );
  assert(
    withoutCodes.includes("hint_quality_invalid_not_grounded"),
    withoutCodes.join(", "),
  );
  assert(
    withoutCodes.some((code) =>
      code.startsWith("hint_quality_invalid_unsupported_detail")
    ),
    withoutCodes.join(", "),
  );
  const quoted = await runChat(options, {
    ...HINT,
    quotedMomentRef: OLDER_REF,
    quotedMomentFresh: true,
  });
  assertEquals(quoted.status, 200, quoted.text);
  assertEquals(
    findingCodes(quoted, "practice_chat_hint_quality_finding"),
    [],
  );
  // 偏好門只記不擋：兩邊回給 App 的句子一樣。
  assertEquals(
    JSON.parse(quoted.text).replies,
    JSON.parse(without.text).replies,
  );
});

Deno.test("拆解卡：建議句提到貼文裡的地點，帶了引用就不記捏造；沒帶照記", async () => {
  const placeCard = validDebriefJson({
    suggestedLine: "中山站附近那間書店待了兩小時，妳最後帶走哪一本？",
  });
  const options: FakeOptions = {
    ...debriefOn("standard"),
    rpc: PLACE_READS,
    claudeReplies: [placeCard, placeCard],
  };
  const without = await runChat(options, debriefBody());
  assertEquals(without.status, 200, without.text);
  const withoutCodes = findingCodes(
    without,
    "practice_chat_debrief_quality_finding",
  );
  assert(
    withoutCodes.some((code) =>
      code.startsWith("debrief_quality_invalid_unsupported_detail")
    ),
    withoutCodes.join(", "),
  );
  const quoted = await runChat(options, {
    ...debriefBody(),
    quotedMomentRef: OLDER_REF,
  });
  assertEquals(quoted.status, 200, quoted.text);
  assert(
    !findingCodes(quoted, "practice_chat_debrief_quality_finding").some(
      (code) => code.startsWith("debrief_quality_invalid_unsupported_detail"),
    ),
  );
  assertEquals(
    JSON.parse(quoted.text).card.suggestedLine,
    JSON.parse(without.text).card.suggestedLine,
  );
});

// ── 提示與拆解卡的守門：引用的標籤只在這一發真的放了貼文那段時才攔（同 #166 主審 P2）──

const HINT_LABEL_LEAK = validHintJson({
  coaching:
    "照 herQuotedPost 那則接：她主動說突然想喝咖啡；先用醒腦或放空二選一接她的狀態。",
});
const DEBRIEF_LABEL_LEAK = validDebriefJson({
  summary: "你照 herQuotedPost 接了她，她接著分享只想散步放空。",
});

/** 被可見文字守門擋下、換下一發的那幾次（失敗的那發只記失敗類別，不記內容）。 */
function guardRetries(r: Run) {
  return r.warns.filter((w) =>
    w.event === "practice_chat_generation_attempt" &&
    w.failureClass === "visible_text_guard"
  );
}

Deno.test("提示與拆解卡的守門：旗標開、這一發真的放了貼文那段，模型抄出標籤就重生一次，送第二發", async () => {
  for (const fresh of [true, false]) {
    const r = await runChat(
      { ...HINT_ON, claudeReplies: [HINT_LABEL_LEAK, validHintJson()] },
      { ...HINT, quotedMomentRef: OLDER_REF, quotedMomentFresh: fresh },
    );
    const label = `hint fresh=${fresh}`;
    assertEquals(r.status, 200, `${label}：${r.text}`);
    assert(
      r.state.claudeCalls[0].messages.some((m) =>
        m.content.includes("herQuotedPost(")
      ),
      label,
    );
    assertEquals(r.state.claudeCalls.length, 2, label);
    assertEquals(guardRetries(r).length, 1, label);
    assert(!r.text.includes("herQuotedPost"), label);
  }
  for (const mode of ["standard", "beginner"] as const) {
    const r = await runChat(
      {
        ...debriefOn(mode),
        claudeReplies: [DEBRIEF_LABEL_LEAK, validDebriefJson()],
      },
      { ...debriefBody(), quotedMomentRef: OLDER_REF },
    );
    const label = `debrief ${mode}`;
    assertEquals(r.status, 200, `${label}：${r.text}`);
    assert(
      r.state.claudeCalls[0].messages.some((m) =>
        m.content.includes("herQuotedPost(")
      ),
      label,
    );
    assertEquals(r.state.claudeCalls.length, 2, label);
    assertEquals(guardRetries(r).length, 1, label);
    assertEquals(
      JSON.parse(r.text).card.summary,
      JSON.parse(validDebriefJson()).summary,
      label,
    );
  }
});

Deno.test("提示與拆解卡的守門：旗標關著（4 種設定），模型剛好寫出標籤也照常送出、不重生；帶不帶引用逐位元組一樣", async () => {
  const envs: Array<Record<string, string>> = [
    {},
    { MOMENT_CIRCLE_ENABLED: "true" },
    { MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
    { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_DM_QUOTE_ENABLED: "TRUE" },
  ];
  for (const env of envs) {
    const label = JSON.stringify(env);
    const hintOptions: FakeOptions = {
      ...HINT_ON,
      env,
      claudeReplies: [HINT_LABEL_LEAK, validHintJson()],
    };
    const plainHint = await runChat(hintOptions, HINT);
    assertEquals(plainHint.status, 200, `${label}：${plainHint.text}`);
    assertEquals(plainHint.state.claudeCalls.length, 1, `${label}：沒有重生`);
    assert(plainHint.text.includes("herQuotedPost"), `${label}：照原樣送出`);
    assertEquals(guardRetries(plainHint), [], label);
    const quotedHint = await runChat(hintOptions, {
      ...HINT,
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
    });
    assertEquals(
      withoutTimings(trace(quotedHint)),
      withoutTimings(trace(plainHint)),
      `${label}：hint`,
    );

    const debriefOptions: FakeOptions = {
      ...debriefOn("beginner"),
      env,
      claudeReplies: [DEBRIEF_LABEL_LEAK, validDebriefJson()],
    };
    const plainDebrief = await runChat(debriefOptions, debriefBody());
    assertEquals(plainDebrief.status, 200, `${label}：${plainDebrief.text}`);
    assertEquals(
      plainDebrief.state.claudeCalls.length,
      1,
      `${label}：沒有重生`,
    );
    assert(
      JSON.parse(plainDebrief.text).card.summary.includes("herQuotedPost"),
      `${label}：照原樣送出`,
    );
    const quotedDebrief = await runChat(debriefOptions, {
      ...debriefBody(),
      quotedMomentRef: OLDER_REF,
    });
    assertEquals(
      withoutTimings(trace(quotedDebrief)),
      withoutTimings(trace(plainDebrief)),
      `${label}：debrief`,
    );
  }
});

Deno.test("提示與拆解卡的守門：旗標開但這一發沒放貼文那段（沒帶引用、沒抽過她、鍵不對），模型寫出標籤照常送出", async () => {
  const cases: Array<
    {
      name: string;
      quote: Record<string, unknown>;
      options: Partial<FakeOptions>;
    }
  > = [
    { name: "沒帶引用", quote: {}, options: {} },
    {
      name: "沒抽過她",
      quote: { quotedMomentRef: OLDER_REF, quotedMomentFresh: true },
      options: { drawEvents: [] },
    },
    {
      name: "鍵不對",
      quote: { quotedMomentRef: "nope", quotedMomentFresh: true },
      options: {},
    },
  ];
  for (const c of cases) {
    const hint = await runChat(
      {
        ...HINT_ON,
        ...c.options,
        claudeReplies: [HINT_LABEL_LEAK, validHintJson()],
      },
      { ...HINT, ...c.quote },
    );
    assertEquals(hint.status, 200, `${c.name}：${hint.text}`);
    assert(
      !hint.state.claudeCalls[0].messages.some((m) =>
        m.content.includes("herQuotedPost")
      ),
      c.name,
    );
    assertEquals(hint.state.claudeCalls.length, 1, c.name);
    assertEquals(guardRetries(hint), [], c.name);
    assert(hint.text.includes("herQuotedPost"), c.name);

    const debrief = await runChat(
      {
        ...debriefOn("standard"),
        ...c.options,
        claudeReplies: [DEBRIEF_LABEL_LEAK, validDebriefJson()],
      },
      { ...debriefBody(), ...c.quote },
    );
    assertEquals(debrief.status, 200, `${c.name}：${debrief.text}`);
    assertEquals(debrief.state.claudeCalls.length, 1, c.name);
    assertEquals(guardRetries(debrief), [], c.name);
    assert(
      JSON.parse(debrief.text).card.summary.includes("herQuotedPost"),
      c.name,
    );
  }
});

Deno.test("提示與拆解卡的守門：放了貼文那段，但標籤是他自己先在對話裡講過的，教練照著說不算外洩", async () => {
  const turns = [
    { role: "user", text: "herQuotedPost 是什麼梗" },
    { role: "ai", text: "我今天突然很想喝咖啡" },
  ];
  const hint = await runChat(
    { ...HINT_ON, claudeReplies: [HINT_LABEL_LEAK, validHintJson()] },
    {
      ...hintBody({ practiceMode: "beginner", turns }),
      quotedMomentRef: OLDER_REF,
      quotedMomentFresh: true,
    },
  );
  assertEquals(hint.status, 200, hint.text);
  assertEquals(hint.state.claudeCalls.length, 1);
  assertEquals(guardRetries(hint), []);
  assert(hint.text.includes("herQuotedPost"));
});

// ── 預審補的測試：長貼文、查詢跟限流同時送出（9b 預審 P3）────────────────────────

// 60 字以上、整則沒有。！？：記憶那份（memoryBody）會整則換成「已省略」，跟整則（body）
// 不一樣。提示與拆解卡的貼文段落、事實證據、grounding 都要用整則。
const LONG_PLACE_BODY =
  "下午在中山站附近的書店待了兩小時翻到一本講手沖的書站著看完大半本腳很痠但很值得出門時外面下起小雨只好撐傘慢慢走回家路上買了一杯熱豆漿";

Deno.test("提示與拆解卡：引用的貼文超過 60 字（記憶那份寫成「已省略」）→ 貼文段落、事實證據與 grounding 都用整則", async () => {
  assert(Array.from(LONG_PLACE_BODY).length > 60);
  const rows = [momentRow(), { ...OLDER_ROW, body: LONG_PLACE_BODY }];
  const reads = {
    list_practice_moment_posts: [{ data: rows }, { data: rows }],
  };
  const envelope =
    `<her_quoted_post>\n- 2026-06-18 下午：${LONG_PLACE_BODY}\n</her_quoted_post>`;
  const placeHint = JSON.stringify({
    warmUp: "妳下午在中山站附近的書店待了兩小時，有挖到想帶回家的書嗎？",
    steady: "中山站那間書店能待兩小時，應該是很好逛的地方吧。",
    coaching:
      "他要回的是她在中山站附近書店待了兩小時那則貼文，先接住書店，再問她挖到什麼書。",
  });
  const hint = await runChat(
    { ...HINT_ON, rpc: reads, claudeReplies: [placeHint, placeHint] },
    { ...HINT, quotedMomentRef: OLDER_REF, quotedMomentFresh: true },
  );
  assertEquals(hint.status, 200, hint.text);
  const hintMessages = claudeMessages(hint);
  assertEquals(countIn(hintMessages, envelope), 1);
  assertEquals(countIn(hintMessages, "已省略"), 0);
  // 事實證據與 grounding 都有整則：提到貼文裡的地點不記捏造、也不記沒碰到對話。
  assertEquals(findingCodes(hint, "practice_chat_hint_quality_finding"), []);

  const placeCard = validDebriefJson({
    suggestedLine: "中山站附近那間書店待了兩小時，妳最後帶走哪一本？",
  });
  const debrief = await runChat(
    {
      ...debriefOn("standard"),
      rpc: reads,
      claudeReplies: [placeCard, placeCard],
    },
    { ...debriefBody(), quotedMomentRef: OLDER_REF },
  );
  assertEquals(debrief.status, 200, debrief.text);
  const debriefMessages = claudeMessages(debrief);
  assertEquals(countIn(debriefMessages, envelope), 1);
  assertEquals(countIn(debriefMessages, "已省略"), 0);
  assert(
    !findingCodes(debrief, "practice_chat_debrief_quality_finding").some(
      (code) => code.startsWith("debrief_quality_invalid_unsupported_detail"),
    ),
  );
});

for (const mode of ["hint", "debrief"] as const) {
  Deno.test(`${mode === "hint" ? "提示" : "拆解卡"}：引用的查詢跟限流檢查同時送出（兩邊都等到對方也送出才回；照順序送就會卡住）`, async () => {
    // 不靠真實時間（同 #166 主審 P3 的做法）：貼文讀取要等到限流檢查也送出了才回，限流
    // 檢查也要等到貼文讀取送出了才回。同時送出時立刻放行；先等引用查完才做限流檢查的
    // 話，引用會卡到 1.5 秒逾時、沒有貼文那段；先做完限流檢查才開始查引用的話，限流
    // 這一邊沒有人放行，2 秒後自己放行並記下來（測試失敗而不是掛住）。
    let called = 0;
    let releaseBoth!: () => void;
    const bothCalled = new Promise<void>((resolve) => (releaseBoth = resolve));
    const arrive = () => {
      called += 1;
      if (called === 2) releaseBoth();
    };
    let rateLimitGaveUp = false;
    const rateLimitLatch = () => {
      arrive();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          rateLimitGaveUp = true;
          resolve();
        }, 2000);
      });
      return Promise.race([bothCalled, giveUp]).finally(() =>
        clearTimeout(timer)
      );
    };
    const base = mode === "hint" ? HINT_ON : debriefOn("standard");
    const r = await runChat(
      {
        ...base,
        rpc: {
          ...base.rpc,
          list_practice_moment_posts: [{
            data: ROWS,
            waitFor: () => {
              arrive();
              return bothCalled;
            },
          }],
          increment_model_usage: [{ waitFor: rateLimitLatch }],
        },
      },
      mode === "hint"
        ? { ...HINT, quotedMomentRef: OLDER_REF, quotedMomentFresh: true }
        : { ...debriefBody(), quotedMomentRef: OLDER_REF },
    );
    assertEquals(r.status, 200, r.text);
    assertEquals(called, 2);
    assertEquals(rateLimitGaveUp, false, "限流檢查送出時，引用的查詢已經送出");
    assertEquals(quoteEvents(r).map((e) => e.event), [
      "practice_circle_dm_quote_applied",
    ]);
    assert(
      claudeMessages(r).some((m) => m.content.includes("herQuotedPost(")),
      "引用沒有逾時",
    );
  });
}
