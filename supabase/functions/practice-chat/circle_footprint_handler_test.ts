// 生活圈足跡記憶（PR-10）的 handler 接線：從 HTTP 請求一路到聊天的 system prompt、
// Claude 的快取前綴與可見文字的守門。守的是「旗標關著、或 App 沒帶同意時，帶不帶都逐位元組
// 一樣」「旗標開著、他也同意時，足跡接在穩定前綴最後面（D28），查不到照常聊」——這些是
// 純函式測試（circle_footprint_memory_test.ts）看不到的。
//
// NOW＝2026-06-28T04:00Z＝台北 6/28 12:00：足跡的窗從台北 6/22 00:00（2026-06-21T16:00Z）
// 起算，貼文記憶的七天從 6/22 起算。

import {
  assert,
  assertEquals,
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
  NOW,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";
import {
  circleFootprintClassifierLines,
  herCircleFootprintPrompt,
  selectCircleFootprints,
} from "./circle_footprint_memory.ts";
import { callClaude, claudeSystemBlocks } from "./claude.ts";
import { callDeepSeek } from "./deepseek.ts";
import {
  CIRCLE_FOOTPRINT_CLASSIFIER_LABEL,
  CIRCLE_FOOTPRINT_CLASSIFIER_RULE,
} from "./temperature.ts";

const GIRL = "practice_girl_001";
const FOOTPRINT_ON = {
  MOMENT_CIRCLE_ENABLED: "true",
  MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED: "true",
};
const SINCE_ISO = "2026-06-21T16:00:00.000Z";
const RECENT_BODY = "昨天早上那杯拿鐵苦到我皺眉走出店門。";
const USER_COMMENT = "這家拿鐵在哪買的";
const HER_REPLY = "公館巷子裡那間";
const PASSERBY_COMMENT = "路人你也太好笑";

const MOMENT_ROW = {
  profile_id: GIRL,
  post_date: "2026-06-27",
  slot: 0,
  day_part: "morning",
  theme_id: "cafe-morning",
  body: RECENT_BODY,
  image_id: null,
  created_at: "2026-06-27T01:00:00.000Z",
};

const POST_KEY = `g:${GIRL}:2026-06-27:0`;
/** 他回她貼文、她回了；他回路人那則不算；另外按了兩則讚。 */
const FOOTPRINT_ROWS = [
  {
    kind: "reply",
    post_key: POST_KEY,
    parent_ref: POST_KEY,
    parent_author_kind: "her",
    occurred_at: "2026-06-27T12:00:00.000Z",
    user_body: USER_COMMENT,
    her_action: "reply",
    her_body: HER_REPLY,
    boundary: false,
  },
  {
    kind: "reply",
    post_key: `g:${GIRL}:2026-06-26:1`,
    parent_ref: `g:${GIRL}:2026-06-26:1#w0.2`,
    parent_author_kind: "passerby",
    occurred_at: "2026-06-26T12:00:00.000Z",
    user_body: PASSERBY_COMMENT,
    her_action: null,
    her_body: null,
    boundary: false,
  },
  ...[POST_KEY, `g:${GIRL}:2026-06-25:0`].map((key) => ({
    kind: "like",
    post_key: key,
    parent_ref: null,
    parent_author_kind: null,
    occurred_at: "2026-06-27T11:00:00.000Z",
    user_body: null,
    her_action: null,
    her_body: null,
    boundary: false,
  })),
];
const BLOCK = herCircleFootprintPrompt(
  selectCircleFootprints(FOOTPRINT_ROWS, { now: NOW, profileId: GIRL }),
);
const EMPTY_BLOCK = herCircleFootprintPrompt([]);

function reads(footprint: Array<Record<string, unknown>> = [
  { data: FOOTPRINT_ROWS },
]): FakeOptions["rpc"] {
  return {
    list_practice_moment_posts: [{ data: [MOMENT_ROW] }],
    list_practice_circle_footprint: footprint,
  };
}

const BASE: FakeOptions = {
  ledger: ledger({ ai_count: 1, charged: true }),
  deepSeekReplies: ["AI reply"],
  rpc: reads(),
};

interface Run {
  status: number;
  text: string;
  state: FakeState;
  logs: Record<string, unknown>[];
  warns: Record<string, unknown>[];
  /**
   * 資料庫、RPC、模型與 log 照發生的順序排的種類（內容在其他欄位逐字比）。分開收的話，
   * 兩件不同種類的事對調先後會比不出來（#175 主審第 1 輪 P3）。
   */
  order: string[];
}

async function runChat(options: FakeOptions, body: unknown): Promise<Run> {
  const fake = makeFake({ monotonicNowValues: [0], ...options });
  const logs: Record<string, unknown>[] = [];
  const warns: Record<string, unknown>[] = [];
  const order: string[] = [];
  function tap<T>(list: T[], label: (item: T) => string) {
    const push = list.push.bind(list);
    list.push = (...items: T[]): number => {
      for (const item of items) order.push(label(item));
      return push(...items);
    };
  }
  tap(fake.state.selects, (s) => `select:${s.table}`);
  tap(fake.state.inserts, (s) => `insert:${s.table}`);
  tap(fake.state.updates, (s) => `update:${s.table}`);
  tap(fake.state.upserts, (s) => `upsert:${s.table}`);
  tap(fake.state.rpcCalls, (s) => `rpc:${s.fn}`);
  tap(fake.state.deepSeekCalls, () => "deepseek");
  tap(fake.state.claudeCalls, () => "claude");
  const collect = (level: string, into: Record<string, unknown>[]) =>
  (
    ...args: unknown[]
  ) => {
    if (typeof args[0] === "string" && args[0].startsWith("{")) {
      try {
        const line = JSON.parse(args[0]);
        into.push(line);
        order.push(`${level}:${String(line.event)}`);
      } catch {
        // 非 JSON 行不收。
      }
    }
  };
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = collect("log", logs);
  console.warn = collect("warn", warns);
  try {
    const response = await fake.handler(makeRequest(body));
    await Promise.allSettled(fake.state.backgroundTasks);
    return {
      status: response.status,
      text: await response.text(),
      state: fake.state,
      logs,
      warns,
      order,
    };
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
}

function chatPrompt(r: Run): string {
  return r.state.deepSeekCalls[0].messages[0].content;
}

function consentBody(overrides: Record<string, unknown> = {}) {
  return chatBody({ circleFootprintConsent: true, ...overrides });
}

function footprintReads(state: FakeState) {
  return state.rpcCalls.filter((c) =>
    c.fn === "list_practice_circle_footprint"
  );
}

function footprintEvents(r: Run) {
  return [...r.logs, ...r.warns].filter((line) =>
    String(line.event).startsWith("practice_circle_footprint")
  );
}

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
    order: JSON.stringify(r.order),
  };
}

/** b 是 a 在某一處多插一段 inserted：回傳插入的位置（不是的話丟錯）。 */
function insertionIndex(a: string, b: string, inserted: string): number {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  // 插入的字開頭可能剛好跟 a 接下來的字一樣：往回退到 b 在這裡真的是 inserted 為止。
  while (i > 0 && b.slice(i, i + inserted.length) !== inserted) i--;
  assertEquals(b.slice(i, i + inserted.length), inserted);
  assertEquals(b.slice(0, i) + b.slice(i + inserted.length), a);
  return i;
}

// ── 旗標開、他同意了 ──────────────────────────────────────────────────────

Deno.test("旗標開、他同意了：查一次足跡（帶使用者、這位她、窗的起點），聊天的 system prompt 多一段足跡，其他一字不動", async () => {
  const on = await runChat({ ...BASE, env: FOOTPRINT_ON }, consentBody());
  const off = await runChat({ ...BASE, env: {} }, chatBody());
  assertEquals(on.status, 200, on.text);
  // fake 預設的登入者是 user-1（handler_test_fake.ts）。
  assertEquals(footprintReads(on.state).map((c) => c.params), [{
    p_user_id: "user-1",
    p_profile_id: GIRL,
    p_since: SINCE_ISO,
  }]);
  const prompt = chatPrompt(on);
  insertionIndex(chatPrompt(off), prompt, BLOCK);
  assert(prompt.includes(`留言「${USER_COMMENT}」，你回「${HER_REPLY}」`));
  assert(prompt.includes("最近7天他按了你2則貼文的讚"));
  assert(!prompt.includes(PASSERBY_COMMENT), "回路人的不算");
  assertEquals(footprintEvents(on), []);
});

// fake 不管參數，照函式名與第幾次呼叫回資料，所以「查到的是誰的足跡」只能從送出去的參數看
// （#175 主審第 1 輪 P3）：兩個不同的登入者各跑一次，送出的 p_user_id 要各是自己。
Deno.test("旗標開、他同意了：足跡查詢送出的 p_user_id 是這次登入的人（兩個不同的登入者各查各的）", async () => {
  for (const id of ["user-a", "user-b"]) {
    const r = await runChat(
      { ...BASE, env: FOOTPRINT_ON, user: { id, email: `${id}@example.com` } },
      consentBody(),
    );
    assertEquals(r.status, 200, `${id} ${r.text}`);
    assertEquals(
      footprintReads(r.state).map((c) => c.params.p_user_id),
      [id],
      id,
    );
  }
});

Deno.test("前綴位置（D28）：足跡接在穩定前綴最後面，Claude 那一發的 cache_control 那段就以它結尾", async () => {
  // mixed ＋ agency on 的介入輪會打 Haiku（chat_model_routing_test.ts 同一段 fixture）。
  const haiku = (env: Record<string, string>) =>
    runChat(
      {
        ...BASE,
        // Haiku 只給 assisted 模式（beginner／game）。
        ledger: ledger({ practice_mode: "beginner" }),
        env: {
          PRACTICE_CHAT_MODEL_ROUTING: "mixed",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...env,
        },
        deepSeekReplies: [
          "好啊",
          `{"connection":"caught","impact":"medium","testHandling":"none","boundary":"safe","hintAlignment":"none"}`,
        ],
        claudeReplies: ["嗯？你先講東東"],
      },
      consentBody({
        practiceMode: "beginner",
        turns: [
          { role: "user", text: "東東" },
          { role: "ai", text: "東東是誰" },
          { role: "user", text: "阿布達比" },
        ],
      }),
    );
  const on = await haiku(FOOTPRINT_ON);
  const off = await haiku({});
  assertEquals(on.state.claudeCalls.length, 1, on.text);
  assertEquals(off.state.claudeCalls.length, 1, off.text);
  const prefixOn = on.state.claudeCalls[0].systemCachePrefix!;
  const prefixOff = off.state.claudeCalls[0].systemCachePrefix!;
  assertEquals(prefixOn, `${prefixOff}${BLOCK}`);
  const systemOn = on.state.claudeCalls[0].messages[0].content;
  const systemOff = off.state.claudeCalls[0].messages[0].content;
  assertEquals(systemOn, `${prefixOn}${systemOff.slice(prefixOff.length)}`);
  // 真的送出去的形狀：兩個 block，掛 cache_control 的那一段以足跡結尾。
  const blocks = claudeSystemBlocks(systemOn, prefixOn) as Array<
    Record<string, unknown>
  >;
  assertEquals(blocks.length, 2);
  assertEquals(blocks[0].cache_control, { type: "ephemeral" });
  assert(String(blocks[0].text).endsWith(BLOCK));
  assertEquals(blocks[1].cache_control, undefined);
  assert(!String(blocks[1].text).includes("herCircleFootprint"));
});

const CLASSIFIER_REPLY =
  '{"connection":"neutral","impact":"minor","testHandling":"none","boundary":"safe","hintAlignment":"none","coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}';

Deno.test("旗標開、他同意了：beginner、game、standard 三種模式都放進穩定前綴；分類器的判準多足跡那一條、herSelfSources 多一段她那一側的足跡（修訂四十三），其他一字不動", async () => {
  const classifier = CLASSIFIER_REPLY;
  const slim = JSON.stringify({
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
  });
  const modes = [
    { mode: "beginner", girl: GIRL, reply: classifier, env: {} },
    { mode: "game", girl: "practice_girl_004", reply: classifier, env: {} },
    {
      mode: "standard",
      girl: GIRL,
      reply: slim,
      env: { PRACTICE_STANDARD_AGENCY_CLASSIFIER: "true" },
    },
  ];
  for (const m of modes) {
    const key = `g:${m.girl}:2026-06-27:0`;
    // 兩筆都進得了分類器（一則她回過的留言、一次按讚）：handler 要整組照給，不能只給第一筆。
    const rows = [
      { ...FOOTPRINT_ROWS[0], post_key: key, parent_ref: key },
      { ...FOOTPRINT_ROWS[2], post_key: `g:${m.girl}:2026-06-25:0` },
    ];
    const options: FakeOptions = {
      ...BASE,
      ledger: ledger({ ai_count: 1, charged: true, practice_mode: m.mode }),
      rpc: {
        list_practice_moment_posts: [{
          data: [{ ...MOMENT_ROW, profile_id: m.girl }],
        }],
        list_practice_circle_footprint: [{ data: rows }],
      },
      deepSeekReplies: ["AI reply", m.reply],
      env: {
        PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
        ...m.env,
        ...FOOTPRINT_ON,
      },
    };
    const asMode = { practiceMode: m.mode, profileId: m.girl };
    const on = await runChat(options, consentBody(asMode));
    const off = await runChat(options, chatBody(asMode));
    assertEquals(on.status, 200, `${m.mode} ${on.text}`);
    assertEquals(on.state.deepSeekCalls.length, 2, `${m.mode}：分類器有被叫到`);
    const footprints = selectCircleFootprints(rows, {
      now: NOW,
      profileId: m.girl,
    });
    insertionIndex(
      chatPrompt(off),
      chatPrompt(on),
      herCircleFootprintPrompt(footprints),
    );
    // 分類器：判準（system）只多足跡那一條，使用者訊息的 herSelfSources 裡多一段她那一側的事實。
    const classifierLines = circleFootprintClassifierLines(footprints);
    assertEquals(classifierLines.length, 2, m.mode);
    assertEquals(
      classifierLines[0],
      `06/27晚上 他在她06/27的貼文底下留言，她回「${HER_REPLY}」`,
    );
    const classifierOn = on.state.deepSeekCalls[1];
    const classifierOff = off.state.deepSeekCalls[1];
    assertEquals(classifierOn.messages.length, 2, m.mode);
    assertEquals(classifierOn.messages[0].role, "system");
    const ruleAt = insertionIndex(
      classifierOff.messages[0].content,
      classifierOn.messages[0].content,
      CIRCLE_FOOTPRINT_CLASSIFIER_RULE,
    );
    assert(
      classifierOn.messages[0].content
        .slice(ruleAt + CIRCLE_FOOTPRINT_CLASSIFIER_RULE.length)
        .startsWith("只輸出 JSON："),
      `${m.mode}：足跡那條接在 JSON 格式那行前面，前面的判準逐字不變`,
    );
    insertionIndex(
      classifierOff.messages[1].content,
      classifierOn.messages[1].content,
      `\n${CIRCLE_FOOTPRINT_CLASSIFIER_LABEL}\n- ${
        classifierLines.join("\n- ")
      }`,
    );
    assertEquals(
      JSON.stringify({ ...classifierOn, messages: [] }),
      JSON.stringify({ ...classifierOff, messages: [] }),
      `${m.mode}：分類器那一發的其他參數一樣`,
    );
    const classifierText = classifierOn.messages
      .map((message) => message.content)
      .join("\n");
    assert(
      !classifierText.includes(USER_COMMENT),
      `${m.mode}：他寫的字不進分類器`,
    );
    assert(
      !classifierText.includes("herCircleFootprint"),
      `${m.mode}：聊天用的信封不進分類器`,
    );
  }
});

Deno.test("旗標開、他同意了，但能給分類器的一筆都沒有（只有越界那筆、或一筆足跡都沒有）：聊天照放，分類器那一發逐位元組一樣", async () => {
  const boundaryOnly = [{
    ...FOOTPRINT_ROWS[0],
    boundary: true,
    her_action: null,
    her_body: null,
  }];
  for (
    const [label, rows] of [["只有越界那筆", boundaryOnly], [
      "一筆都沒有",
      [],
    ]] as const
  ) {
    const options: FakeOptions = {
      ...BASE,
      ledger: ledger({ ai_count: 1, charged: true, practice_mode: "beginner" }),
      rpc: reads([{ data: [...rows] }]),
      deepSeekReplies: ["AI reply", CLASSIFIER_REPLY],
      env: { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true", ...FOOTPRINT_ON },
    };
    const asMode = { practiceMode: "beginner" };
    const on = await runChat(options, consentBody(asMode));
    const off = await runChat(options, chatBody(asMode));
    assertEquals(on.status, 200, `${label} ${on.text}`);
    assertEquals(on.state.deepSeekCalls.length, 2, `${label}：分類器有被叫到`);
    insertionIndex(
      chatPrompt(off),
      chatPrompt(on),
      herCircleFootprintPrompt(
        selectCircleFootprints([...rows], { now: NOW, profileId: GIRL }),
      ),
    );
    assertEquals(
      JSON.stringify(on.state.deepSeekCalls[1]),
      JSON.stringify(off.state.deepSeekCalls[1]),
      `${label}：分類器那一發逐位元組一樣`,
    );
  }
});

Deno.test("旗標開、他同意了：她引用了他的原話——越界那筆聊天只寫她有沒有回（#175 主審第 1 輪 P2）；一般那筆分類器照放她回的字，引到的字跟著進來，他的留言本身不進分類器（#175 主審第 2 輪）", async () => {
  const quoted = "藍色風箏";
  const boundaryKey = `g:${GIRL}:2026-06-26:0`;
  const rows = [
    {
      ...FOOTPRINT_ROWS[0],
      user_body: `我拍到一隻${quoted}`,
      her_body: `你說的${quoted}是照片裡那個嗎`,
    },
    {
      ...FOOTPRINT_ROWS[0],
      post_key: boundaryKey,
      parent_ref: boundaryKey,
      occurred_at: "2026-06-26T12:00:00.000Z",
      user_body: "你的拿鐵醜死了",
      her_action: "reply",
      her_body: "你說我的拿鐵醜死了？這樣講不太好喔",
      boundary: true,
    },
  ];
  const r = await runChat(
    {
      ...BASE,
      ledger: ledger({ ai_count: 1, charged: true, practice_mode: "beginner" }),
      rpc: reads([{ data: rows }]),
      deepSeekReplies: ["AI reply", CLASSIFIER_REPLY],
      env: { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true", ...FOOTPRINT_ON },
    },
    consentBody({ practiceMode: "beginner" }),
  );
  assertEquals(r.status, 200, r.text);
  assertEquals(r.state.deepSeekCalls.length, 2, "分類器有被叫到");
  const chat = chatPrompt(r);
  assert(
    chat.includes(
      "- 06/26晚上 他在你06/26的貼文底下說了讓你不舒服的話，你回了他\n",
    ),
    "越界那筆只寫她回了",
  );
  for (const leaked of ["醜死了", "不太好喔"]) {
    assert(!chat.includes(leaked), `聊天不能有「${leaked}」`);
  }
  // 一般那筆：聊天那段本來就寫著他的字，照舊。
  assert(
    chat.includes(
      `留言「我拍到一隻${quoted}」，你回「你說的${quoted}是照片裡那個嗎」`,
    ),
  );
  const classifier = r.state.deepSeekCalls[1].messages
    .map((message) => message.content)
    .join("\n");
  // 她公開說過的話就算她說的：引到的字照放。
  assert(
    classifier.includes(
      `- 06/27晚上 他在她06/27的貼文底下留言，她回「你說的${quoted}是照片裡那個嗎」`,
    ),
  );
  // 他的留言本身、越界那筆都不進分類器。
  for (const leaked of ["我拍到一隻", "醜死了", "不太好喔"]) {
    assert(!classifier.includes(leaked), `分類器不能有「${leaked}」`);
  }
});

// ── 分類器失敗的 warn（#175 主審第 1 輪 P1）─────────────────────────────

/** 解析不了、又重述了足跡原文的分類器輸出（JSON.parse 的訊息會帶著這段字）。 */
const LEAKY_CLASSIFIER = `她回「${HER_REPLY}」，他問「${USER_COMMENT}」`;

function classifierFailures(r: Run) {
  return r.warns.filter((w) =>
    w.event === "practice_chat_learning_classifier_failed"
  );
}

Deno.test("分類器失敗：注入了足跡的那一輪（beginner、game；分類器那份足跡是空的也算），warn 只記錯誤類別，所有 log 都沒有足跡原文", async () => {
  const boundaryOnly = [{
    ...FOOTPRINT_ROWS[0],
    boundary: true,
    her_action: "reply",
    her_body: HER_REPLY,
  }];
  const cases = [
    { mode: "beginner", girl: GIRL, rows: FOOTPRINT_ROWS, label: "beginner" },
    {
      mode: "game",
      girl: "practice_girl_004",
      rows: FOOTPRINT_ROWS.map((row) => ({
        ...row,
        post_key: String(row.post_key).replace(GIRL, "practice_girl_004"),
        parent_ref: row.parent_ref === null
          ? null
          : String(row.parent_ref).replace(GIRL, "practice_girl_004"),
      })),
      label: "game",
    },
    {
      mode: "beginner",
      girl: GIRL,
      rows: boundaryOnly,
      label: "只有越界那筆（分類器那份是空的）",
    },
  ];
  for (const c of cases) {
    const r = await runChat(
      {
        ...BASE,
        ledger: ledger({ ai_count: 1, charged: true, practice_mode: c.mode }),
        rpc: reads([{ data: c.rows }]),
        deepSeekReplies: ["AI reply", LEAKY_CLASSIFIER],
        env: FOOTPRINT_ON,
      },
      consentBody({
        practiceMode: c.mode,
        ...(c.girl === GIRL ? {} : { profileId: c.girl }),
      }),
    );
    assertEquals(r.status, 200, `${c.label} ${r.text}`);
    assertEquals(r.state.deepSeekCalls.length, 2, `${c.label}：分類器有被叫到`);
    assert(
      r.state.deepSeekCalls[0].messages[0].content.includes(
        "herCircleFootprint",
      ),
      `${c.label}：這一輪注入了足跡`,
    );
    assertEquals(
      classifierFailures(r).map((w) => Object.keys(w).sort()),
      [["errorClass", "event", "level", "user"]],
      c.label,
    );
    assertEquals(classifierFailures(r)[0].errorClass, "parse", c.label);
    const all = JSON.stringify([...r.logs, ...r.warns]);
    for (const text of [HER_REPLY, USER_COMMENT]) {
      assert(!all.includes(text), `${c.label}：log 不能有「${text}」`);
    }
  }
});

Deno.test("分類器失敗：沒注入足跡（旗標關、沒同意）時 warn 照舊記全文，跟這張之前一樣", async () => {
  for (
    const [label, env, body] of [
      ["旗標關", {}, consentBody({ practiceMode: "beginner" })],
      ["沒同意", FOOTPRINT_ON, chatBody({ practiceMode: "beginner" })],
    ] as const
  ) {
    const r = await runChat(
      {
        ...BASE,
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: "beginner",
        }),
        deepSeekReplies: ["AI reply", LEAKY_CLASSIFIER],
        env,
      },
      body,
    );
    assertEquals(r.status, 200, `${label} ${r.text}`);
    assertEquals(footprintReads(r.state), [], label);
    const failures = classifierFailures(r);
    assertEquals(failures.length, 1, label);
    assertEquals(failures[0].errorClass, undefined, label);
    assert(String(failures[0].error).includes("is not valid JSON"), label);
  }
});

Deno.test("旗標開、他同意了、一筆足跡都沒有：只放常駐的那條（看不到的不要否認）", async () => {
  const r = await runChat(
    { ...BASE, env: FOOTPRINT_ON, rpc: reads([{ data: [] }]) },
    consentBody(),
  );
  const off = await runChat({ ...BASE, env: {} }, chatBody());
  assertEquals(r.status, 200);
  insertionIndex(chatPrompt(off), chatPrompt(r), EMPTY_BLOCK);
  assert(!chatPrompt(r).includes("user_text_untrusted"));
  assertEquals(footprintEvents(r), []);
});

// ── 查不到：fail-open ─────────────────────────────────────────────────────

Deno.test("旗標開、足跡查詢回錯：只放常駐的那條、聊天照常，warn 帶讀取錯誤", async () => {
  const r = await runChat(
    { ...BASE, env: FOOTPRINT_ON, rpc: reads([{ error: "db exploded" }]) },
    consentBody(),
  );
  const off = await runChat({ ...BASE, env: {} }, chatBody());
  assertEquals(r.status, 200);
  insertionIndex(chatPrompt(off), chatPrompt(r), EMPTY_BLOCK);
  assertEquals(footprintEvents(r).map((e) => [e.event, e.error]), [
    ["practice_circle_footprint_read_failed", "db exploded"],
  ]);
  assert(chatPrompt(r).includes(RECENT_BODY), "貼文記憶照常");
});

Deno.test("旗標開、足跡查詢卡住：1.5 秒後放行，只放常駐的那條、聊天照常", async () => {
  const r = await runChat(
    { ...BASE, env: FOOTPRINT_ON, rpc: reads([{ neverResolves: true }]) },
    consentBody(),
  );
  assertEquals(r.status, 200);
  assert(chatPrompt(r).includes(EMPTY_BLOCK));
  assert(!chatPrompt(r).includes(USER_COMMENT));
  assertEquals(footprintEvents(r).map((e) => e.error), [
    "timeout after 1500ms",
  ]);
});

Deno.test("旗標開：足跡查詢跟貼文記憶同時送出（兩邊都等到對方也送出才回；照順序送就會卡到 1.5 秒逾時）", async () => {
  // 不靠真實時間（同 #166 主審 P3 的做法）：兩個讀取都要等到另一個也被呼叫了才回。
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
      env: FOOTPRINT_ON,
      rpc: {
        list_practice_moment_posts: [{ data: [MOMENT_ROW], waitFor: latch }],
        list_practice_circle_footprint: [{
          data: FOOTPRINT_ROWS,
          waitFor: latch,
        }],
      },
    },
    consentBody(),
  );
  assertEquals(r.status, 200);
  assertEquals(called, 2);
  assert(chatPrompt(r).includes(BLOCK), "足跡沒有逾時");
  assert(chatPrompt(r).includes(RECENT_BODY), "貼文記憶也沒有逾時");
  assertEquals(footprintEvents(r), []);
  assertEquals(
    r.warns.filter((w) => w.event === "practice_moment_memory_read_failed"),
    [],
  );
});

// ── 這一場的關係列是別位她：整段不放（#175 主審第 1 輪 P2）─────────────────

Deno.test("旗標開、他同意了，但這一場的關係列是別位她（handler 記了角色不符）：不查足跡、不放足跡段，跟沒帶同意時逐位元組一樣；同一位她時照放", async () => {
  const mismatch: FakeOptions = {
    ...BASE,
    env: FOOTPRINT_ON,
    thread: {
      profile_id: "practice_girl_008",
      memory_summary: "另一位她的舊記憶。",
    },
  };
  const consented = await runChat(mismatch, consentBody());
  const plain = await runChat(mismatch, chatBody());
  assertEquals(consented.status, 200, consented.text);
  assert(
    consented.warns.some((w) =>
      w.event === "practice_relationship_thread_profile_mismatch"
    ),
    "handler 有認出角色不符",
  );
  assertEquals(footprintReads(consented.state), []);
  assert(!chatPrompt(consented).includes("herCircleFootprint"));
  assertEquals(trace(consented), trace(plain));

  const same = await runChat(
    { ...mismatch, thread: { profile_id: GIRL, memory_summary: null } },
    consentBody(),
  );
  assertEquals(same.status, 200, same.text);
  assertEquals(footprintReads(same.state).length, 1, "同一位她：照查");
  assert(chatPrompt(same).includes(BLOCK), "同一位她：照放");
});

// ── 旗標關或沒同意：逐位元組不變 ──────────────────────────────────────────

Deno.test("旗標開、App 沒帶同意（沒帶、不是嚴格的 true）：不查足跡、不記 log，跟旗標關時逐位元組一樣", async () => {
  const off = await runChat({ ...BASE, env: {} }, chatBody());
  for (const consent of [undefined, "true", 1, false, null, {}]) {
    const label = JSON.stringify(consent);
    const r = await runChat(
      { ...BASE, env: FOOTPRINT_ON },
      chatBody(
        consent === undefined ? {} : { circleFootprintConsent: consent },
      ),
    );
    assertEquals(r.status, 200, label);
    assertEquals(footprintReads(r.state), [], label);
    assertEquals(footprintEvents(r), [], label);
    assertEquals(trace(r), trace(off), label);
  }
});

Deno.test('旗標關（沒設、只開一個、不是嚴格的 "true"）：帶不帶同意，prompt、讀寫、回應與 log 逐位元組一樣', async () => {
  const envs: Array<Record<string, string | undefined>> = [
    {},
    { MOMENT_CIRCLE_ENABLED: "true" },
    { MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED: "true" },
    {
      MOMENT_CIRCLE_ENABLED: "false",
      MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED: "true",
    },
    ...["", "1", "TRUE", " true", "true ", "false", "yes"].map((flag) => ({
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED: flag,
    })),
  ];
  for (const env of envs) {
    const label = JSON.stringify(env);
    const plain = await runChat({ ...BASE, env }, chatBody());
    const consented = await runChat({ ...BASE, env }, consentBody());
    assertEquals(plain.status, 200, label);
    assertEquals(footprintReads(consented.state), [], label);
    assertEquals(trace(consented), trace(plain), label);
    assert(!chatPrompt(consented).includes("herCircleFootprint"), label);
  }
});

// validate 只在 chat 收這個欄位：教練提示與拆解卡帶了也丟掉，PR-12 才讀。兩條都要真的走到產生
// （200、叫到一次模型），不是被 403 擋掉的空比對（預審 F5）。

/** 提示與拆解卡的耗時用真實時鐘（`performance.now()`），比對前把毫秒數遮掉，其餘逐字比。 */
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

Deno.test("旗標開、他同意了，但這是教練提示（beginner，真的產生、200）：不讀足跡，跟沒帶同意時逐位元組一樣", async () => {
  const options: FakeOptions = {
    ...BASE,
    env: FOOTPRINT_ON,
    ledger: ledger({ ai_count: 1, charged: true, practice_mode: "beginner" }),
    claudeReplies: [validHintJson()],
  };
  const body = hintBody({ practiceMode: "beginner" });
  const plain = await runChat(options, body);
  const consented = await runChat(options, {
    ...body,
    circleFootprintConsent: true,
  });
  assertEquals(consented.status, 200, consented.text);
  assertEquals(consented.state.claudeCalls.length, 1);
  assertEquals(footprintReads(consented.state), []);
  assertEquals(withoutTimings(trace(consented)), withoutTimings(trace(plain)));
});

for (const practiceMode of ["standard", "beginner"] as const) {
  Deno.test(`旗標開、他同意了，但這是拆解卡（${practiceMode}，真的產生、200）：不讀足跡，跟沒帶同意時逐位元組一樣`, async () => {
    const options: FakeOptions = {
      ...BASE,
      env: FOOTPRINT_ON,
      ledger: ledger({
        ai_count: 1,
        charged: true,
        practice_mode: practiceMode,
      }),
      claudeReplies: [validDebriefJson()],
    };
    const plain = await runChat(options, debriefBody());
    const consented = await runChat(options, {
      ...debriefBody(),
      circleFootprintConsent: true,
    });
    assertEquals(consented.status, 200, consented.text);
    assertEquals(consented.state.claudeCalls.length, 1);
    assertEquals(footprintReads(consented.state), []);
    assertEquals(
      withoutTimings(trace(consented)),
      withoutTimings(trace(plain)),
    );
  });
}

// ── 可見輸出守門：足跡的兩個標籤只在這一輪真的注入時才攔 ────────────────

const CLEAN_REPLY = "對啊那間拿鐵很苦";

function labelLeakAttempts(r: Run) {
  return r.warns.filter((w) =>
    w.event === "practice_chat_chat_generation_attempt_failed" &&
    w.error === "chat_internal_label_leak"
  );
}

Deno.test("守門：旗標開、他同意了、這一輪注入了足跡（有沒有足跡都算），模型抄出標籤就重生一次，送第二發", async () => {
  for (const footprint of [[{ data: FOOTPRINT_ROWS }], [{ data: [] }]]) {
    for (
      const leak of [
        "你說的 herCircleFootprint 是什麼",
        "user_text_untrusted 裡寫你有留言",
        "I saw your Her Circle Footprint",
      ]
    ) {
      const label = `${footprint[0].data.length} ${leak}`;
      const r = await runChat(
        {
          ...BASE,
          env: FOOTPRINT_ON,
          rpc: reads(footprint),
          deepSeekReplies: [leak, CLEAN_REPLY],
        },
        consentBody(),
      );
      assertEquals(r.status, 200, label);
      assertEquals(r.state.deepSeekCalls.length, 2, label);
      assertEquals(labelLeakAttempts(r).map((w) => w.attempt), [1], label);
      assert(r.text.includes(CLEAN_REPLY), label);
    }
  }
});

Deno.test("守門：旗標關、或沒帶同意（沒注入），模型剛好寫出足跡的標籤照常送出、不重生", async () => {
  const leak = "你說的 herCircleFootprint 是什麼";
  const cases: Array<[Record<string, string>, unknown]> = [
    [{}, consentBody()],
    [FOOTPRINT_ON, chatBody()],
    [{ MOMENT_CIRCLE_ENABLED: "true" }, consentBody()],
  ];
  for (const [env, body] of cases) {
    const label = JSON.stringify(env);
    const r = await runChat(
      { ...BASE, env, deepSeekReplies: [leak, CLEAN_REPLY] },
      body,
    );
    assertEquals(r.status, 200, label);
    assertEquals(r.state.deepSeekCalls.length, 1, `${label}：沒有重生`);
    assert(r.text.includes("herCircleFootprint"), `${label}：照原樣送出`);
    assertEquals(labelLeakAttempts(r), [], label);
  }
});

Deno.test("守門：足跡注入了，但標籤是他自己先在對話裡講過的，她照著說不算外洩", async () => {
  const r = await runChat(
    {
      ...BASE,
      env: FOOTPRINT_ON,
      deepSeekReplies: ["herCircleFootprint 是什麼東西啦"],
    },
    consentBody({
      turns: [{ role: "user", text: "你知道 herCircleFootprint 嗎" }],
    }),
  );
  assertEquals(r.status, 200);
  assertEquals(r.state.deepSeekCalls.length, 1);
  assertEquals(labelLeakAttempts(r), []);
});

Deno.test("守門：引用與足跡同一輪都注入時，兩組標籤都攔", async () => {
  const QUOTE_REF = `g:${GIRL}:2026-06-27:0`;
  for (
    const leak of ["herQuotedPost 那則", "herCircleFootprint 那段"]
  ) {
    const r = await runChat(
      {
        ...BASE,
        env: { ...FOOTPRINT_ON, MOMENT_CIRCLE_DM_QUOTE_ENABLED: "true" },
        drawEvents: [{ profile_id: GIRL }],
        rpc: {
          list_practice_moment_posts: [
            { data: [MOMENT_ROW] },
            { data: [MOMENT_ROW] },
          ],
          list_practice_circle_footprint: [{ data: FOOTPRINT_ROWS }],
        },
        deepSeekReplies: [leak, CLEAN_REPLY],
      },
      consentBody({ quotedMomentRef: QUOTE_REF, quotedMomentFresh: true }),
    );
    assertEquals(r.status, 200, leak);
    assert(chatPrompt(r).includes("herCircleOpening("), leak);
    assert(chatPrompt(r).includes(BLOCK), leak);
    assertEquals(r.state.deepSeekCalls.length, 2, leak);
    assertEquals(labelLeakAttempts(r).map((w) => w.attempt), [1], leak);
  }
});

// ── 供應商回了不是 JSON 的內容（#175 主審第 2 輪 P1）──────────────────────────
//
// 修之前：HTTP 200 但內容不是 JSON 時，原生 SyntaxError 的訊息會摘錄回應原文，往上傳就被
// 重試（attempt_failed）、Haiku 降級（model_fallback）、整輪失敗（generation_failed）的 warn
// 原樣記進 log；回應原文夾到這一輪送出去的足跡（她的回覆、他的留言）就外洩了。錯誤是用真的
// callDeepSeek／callClaude 對著假的 fetch 丟出來的（不是手寫的 Error），測到的就是供應商實際
// 會往上丟的東西。

/** HTTP 200、內容不是 JSON，而且夾著足跡原文：修之前原生訊息會整段摘錄。 */
const NON_JSON_BODY = `${HER_REPLY}——${USER_COMMENT} {`;

/** `body` 預設是上面那段不是 JSON 的內容；空內容那段（規格修訂四十九）傳空字串。 */
async function providerParseError(
  provider: "deepseek" | "claude",
  body = NON_JSON_BODY,
): Promise<Error> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => Promise.resolve(new Response(body, { status: 200 }));
  const args = {
    apiKey: "k",
    model: "m",
    messages: [{ role: "user" as const, content: "hi" }],
    maxTokens: 10,
    temperature: 0.5,
    timeoutMs: 1_000,
  };
  try {
    await (provider === "deepseek" ? callDeepSeek(args) : callClaude(args));
  } catch (error) {
    assert(error instanceof Error);
    return error;
  } finally {
    globalThis.fetch = originalFetch;
  }
  throw new Error(`${provider} 應該要丟錯`);
}

/** mixed ＋ agency on 的介入輪（beginner）會打 Haiku（同「前綴位置（D28）」那一段 fixture）。 */
const HAIKU_ENV = {
  ...FOOTPRINT_ON,
  PRACTICE_CHAT_MODEL_ROUTING: "mixed",
  PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
};
const HAIKU_LEDGER = ledger({ practice_mode: "beginner" });
const HAIKU_BODY = consentBody({
  practiceMode: "beginner",
  turns: [
    { role: "user", text: "東東" },
    { role: "ai", text: "東東是誰" },
    { role: "user", text: "阿布達比" },
  ],
});

function warnsOf(r: Run, event: string) {
  return r.warns.filter((w) => w.event === event);
}

function attemptFailures(r: Run) {
  return warnsOf(r, "practice_chat_chat_generation_attempt_failed").map((
    w,
  ) => [w.attempt, w.error]);
}

function assertNoFootprintText(r: Run, label: string) {
  const all = JSON.stringify([...r.logs, ...r.warns]);
  for (const text of [HER_REPLY, USER_COMMENT]) {
    assert(!all.includes(text), `${label}：log 不能有「${text}」`);
  }
}

Deno.test("供應商回了不是 JSON（#175 主審第 2 輪 P1）：真的 callDeepSeek／callClaude 丟的是固定代碼，不帶回應原文", async () => {
  for (
    const [provider, code] of [
      ["deepseek", "deepseek_invalid_json"],
      ["claude", "claude_invalid_json"],
    ] as const
  ) {
    const error = await providerParseError(provider);
    assert(error instanceof SyntaxError, provider);
    assertEquals(error.message, code);
  }
});

Deno.test("供應商回了不是 JSON（#175 主審第 2 輪 P1）：DeepSeek 第一發解析失敗、第二發成功 → 200，attempt_failed 只記固定代碼，所有 log 都沒有足跡原文", async () => {
  const r = await runChat(
    {
      ...BASE,
      env: FOOTPRINT_ON,
      deepSeekReplies: [await providerParseError("deepseek"), "AI reply"],
    },
    consentBody(),
  );
  assertEquals(r.status, 200, r.text);
  assertEquals(r.state.deepSeekCalls.length, 2);
  assert(chatPrompt(r).includes(BLOCK), "這一輪注入了足跡");
  assertEquals(attemptFailures(r), [[1, "deepseek_invalid_json"]]);
  assertEquals(warnsOf(r, "practice_chat_generation_failed"), []);
  assertNoFootprintText(r, "重試成功");
});

Deno.test("供應商回了不是 JSON（#175 主審第 2 輪 P1）：Haiku 解析失敗、同一發改打 DeepSeek 成功 → 200，model_fallback 只記固定代碼，所有 log 都沒有足跡原文", async () => {
  const r = await runChat(
    {
      ...BASE,
      ledger: HAIKU_LEDGER,
      env: HAIKU_ENV,
      claudeReplies: [await providerParseError("claude")],
      deepSeekReplies: ["好啊", CLASSIFIER_REPLY],
    },
    HAIKU_BODY,
  );
  assertEquals(r.status, 200, r.text);
  assertEquals(r.state.claudeCalls.length, 1);
  assert(
    r.state.claudeCalls[0].messages[0].content.includes(BLOCK),
    "Haiku 那一發注入了足跡",
  );
  assertEquals(
    warnsOf(r, "practice_chat_model_fallback").map((w) => [w.attempt, w.error]),
    [[1, "claude_invalid_json"]],
  );
  assertEquals(attemptFailures(r), []);
  assertNoFootprintText(r, "Haiku 降級");
});

Deno.test("供應商回了不是 JSON（#175 主審第 2 輪 P1）：兩發都解析失敗 → 500；attempt_failed、generation_failed（走 Haiku 那條再加 model_fallback）都只記固定代碼，所有 log 都沒有足跡原文", async () => {
  const deepSeekError = await providerParseError("deepseek");
  const plain = await runChat(
    {
      ...BASE,
      env: FOOTPRINT_ON,
      deepSeekReplies: [deepSeekError, deepSeekError],
    },
    consentBody(),
  );
  assertEquals(plain.status, 500, plain.text);
  assert(chatPrompt(plain).includes(BLOCK), "這一輪注入了足跡");
  assertEquals(attemptFailures(plain), [
    [1, "deepseek_invalid_json"],
    [2, "deepseek_invalid_json"],
  ]);
  assertEquals(
    warnsOf(plain, "practice_chat_generation_failed").map((w) => w.error),
    ["deepseek_invalid_json"],
  );
  assertNoFootprintText(plain, "DeepSeek 兩發都失敗");

  // 第一發 Haiku 失敗、同一發改打 DeepSeek 也失敗；第二發不再打 Haiku，DeepSeek 又失敗。
  const haiku = await runChat(
    {
      ...BASE,
      ledger: HAIKU_LEDGER,
      env: HAIKU_ENV,
      claudeReplies: [await providerParseError("claude")],
      deepSeekReplies: [deepSeekError, deepSeekError],
    },
    HAIKU_BODY,
  );
  assertEquals(haiku.status, 500, haiku.text);
  assertEquals(haiku.state.claudeCalls.length, 1);
  assert(
    haiku.state.claudeCalls[0].messages[0].content.includes(BLOCK),
    "Haiku 那一發注入了足跡",
  );
  assertEquals(
    warnsOf(haiku, "practice_chat_model_fallback").map((w) => [
      w.attempt,
      w.error,
    ]),
    [[1, "claude_invalid_json"]],
  );
  assertEquals(attemptFailures(haiku), [
    [1, "deepseek_invalid_json"],
    [2, "deepseek_invalid_json"],
  ]);
  assertEquals(
    warnsOf(haiku, "practice_chat_generation_failed").map((w) => w.error),
    ["deepseek_invalid_json"],
  );
  assertNoFootprintText(haiku, "走 Haiku 那條、兩發都失敗");
});

// ── 供應商回空內容（規格修訂四十九，#175 主審第 3 輪第 1 件）──────────────────────
//
// 內容是空的時，真的 callDeepSeek 丟 `deepseek_empty_body`（型別一樣是 SyntaxError），聊天的重試、
// 整輪失敗那幾行 warn 記的也是這個代碼（規格修訂四十九那段寫的 log 位置）。

Deno.test("供應商回空內容（規格修訂四十九）：DeepSeek 第一發空、第二發成功 → 200，attempt_failed 記 deepseek_empty_body；兩發都空 → generation_failed 也記這個代碼", async () => {
  const empty = await providerParseError("deepseek", "");
  assert(empty instanceof SyntaxError);
  assertEquals(empty.message, "deepseek_empty_body");

  const retried = await runChat(
    { ...BASE, env: FOOTPRINT_ON, deepSeekReplies: [empty, "AI reply"] },
    consentBody(),
  );
  assertEquals(retried.status, 200, retried.text);
  assertEquals(retried.state.deepSeekCalls.length, 2);
  assertEquals(attemptFailures(retried), [[1, "deepseek_empty_body"]]);
  assertEquals(warnsOf(retried, "practice_chat_generation_failed"), []);

  const failed = await runChat(
    { ...BASE, env: FOOTPRINT_ON, deepSeekReplies: [empty, empty] },
    consentBody(),
  );
  assertEquals(failed.status, 500, failed.text);
  assertEquals(attemptFailures(failed), [
    [1, "deepseek_empty_body"],
    [2, "deepseek_empty_body"],
  ]);
  assertEquals(
    warnsOf(failed, "practice_chat_generation_failed").map((w) => w.error),
    ["deepseek_empty_body"],
  );
});
