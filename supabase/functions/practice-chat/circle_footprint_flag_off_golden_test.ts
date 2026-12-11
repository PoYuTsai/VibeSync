// 生活圈足跡記憶（PR-10）的旗標關閉固定答案：拿合併基準（`d1fe303b`，足跡接線前的 main）真的跑出來的
// 完整事件序列當答案，不是拿這一版自己跟自己比（#175 主審第 1 輪 P3）。
//
// ── 這支在守什麼 ────────────────────────────────────────────────────────
// 足跡旗標關著、App 沒帶同意（或同意不是嚴格的 true）、這一場的關係列是別位她、或這一發是教練提示與
// 拆解卡時，practice-chat 對外看得到的每一件事都要跟足跡接線前一模一樣。
// `circle_footprint_handler_test.ts` 的等價測試是「帶同意」跟「不帶同意」兩次執行互比：兩邊如果
// 同時多了一段共用的 system 文字，那種比法照樣會過。這支把每一件事照發生的順序排成一串，跟基準比：
//
//   - 資料庫：每一次 select、insert、update、upsert（表名＋完整內容）
//   - RPC：每一次呼叫（函式名＋完整參數）
//   - 模型：每一次 DeepSeek／Claude 呼叫（完整 messages 與其他參數）
//   - log：每一行 console.log／warn／error（完整內容）
//   - 回應：最後的狀態碼、排序後的 headers 與 body
//
// 每一筆寫成「種類 內容的 sha256 前 16 個 hex」，所以多一筆、少一筆、內容差一個字、或兩件事的先後
// 對調（包括跨種類，例如 log 跟 RPC 換了順序），都會跟固定答案對不上。
//
// ── 唯一遮掉的欄位 ──────────────────────────────────────────────────────
// 用真實時鐘（`performance.now()`）量的耗時：教練提示與拆解卡的 `totalDurationMs`、`latency_ms`、
// `attemptDurationMs`，以及 standard 精簡分類器的 `standardClassifierDurationMs`。只在 `TIMING_PATHS`
// 列的「哪一種事件的哪一個欄位」上，把非負整數毫秒換成 "<ms>" 再算 digest（#179）：別的事件或別的路徑
// 上同名的欄位照原值比；路徑上的值不是非負整數（例如被改成字串 "<ms>"）就直接失敗。其餘的時間都用 fake
// 的固定時鐘，本來就不會變。
// 本機跑得快時這些耗時常常剛好一樣，漏遮了也照樣過，要到比較慢的 CI 才對不上（第 1 輪的修正推上去時，
// 就是漏了 `standardClassifierDurationMs`）。所以每一案另外在「時鐘變慢」下再跑一次，結果要跟固定答案
// 一樣：漏遮的耗時在本機就會被抓到。
//
// ── 固定答案的出處與重新產生的程序 ─────────────────────────────────────
// `GOLDEN` 的每一筆都是在 `d1fe303b`（這張 PR 合併進來的 main，足跡接線前）上跑本檔的 printer 印出來的：
//
//   scratch=$(mktemp -d)
//   git archive d1fe303b | tar -x -C "$scratch"
//   cp supabase/functions/practice-chat/circle_footprint_flag_off_golden_test.ts \
//      "$scratch/supabase/functions/practice-chat/"
//   cd "$scratch" && CIRCLE_FOOTPRINT_GOLDEN_PRINT=1 deno test --allow-env \
//     --allow-read supabase/functions/practice-chat/circle_footprint_flag_off_golden_test.ts
//
// 把印出來的 TS 常數整段貼回本檔取代 `GOLDEN`。本檔只 import `handler_test_fake.ts` 與 std 的斷言，
// 不碰任何足跡的符號，才能在 `d1fe303b` 上編譯；`handler_test_fake.ts` 在 `d1fe303b` 與這張 PR 逐位元組
// 相同。之後 fake 改了的話，重印時要連它一起拷過去。
//
// **這支抓到差異時要改的是程式，不是固定答案。** 只有跟足跡無關的正當 production 改動落地（例如 chat
// 的 prompt 或 log 改了）時，才照上面的程序在那個改動之後的 main 上重印，並在這裡記一筆。

import {
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  debriefBody,
  type FakeOptions,
  hintBody,
  ledger,
  makeFake,
  makeRequest,
  sha256HexOf,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";

const PRINT = Deno.env.get("CIRCLE_FOOTPRINT_GOLDEN_PRINT") === "1";

const GIRL = "practice_girl_001";
const GAME_GIRL = "practice_girl_004";
/** 兩個旗標都開（足跡的總開關要兩個都嚴格是 "true"）。在基準上第二個旗標不存在，設了也沒作用。 */
const FOOTPRINT_ON = {
  MOMENT_CIRCLE_ENABLED: "true",
  MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED: "true",
};

function momentRow(profileId: string) {
  return {
    profile_id: profileId,
    post_date: "2026-06-27",
    slot: 0,
    day_part: "morning",
    theme_id: "cafe-morning",
    body: "昨天早上那杯拿鐵苦到我皺眉走出店門。",
    image_id: null,
    created_at: "2026-06-27T01:00:00.000Z",
  };
}

/**
 * fake 對足跡查詢準備了真的資料：如果哪一天旗標關著卻去查了，序列會多一筆 RPC，
 * 查到的足跡也會進 prompt，兩邊都對不上固定答案。
 */
function footprintRows(profileId: string) {
  const key = `g:${profileId}:2026-06-27:0`;
  return [
    {
      kind: "reply",
      post_key: key,
      parent_ref: key,
      parent_author_kind: "her",
      occurred_at: "2026-06-27T12:00:00.000Z",
      user_body: "這家拿鐵在哪買的",
      her_action: "reply",
      her_body: "公館巷子裡那間",
      boundary: false,
    },
    {
      kind: "like",
      post_key: `g:${profileId}:2026-06-25:0`,
      parent_ref: null,
      parent_author_kind: null,
      occurred_at: "2026-06-27T11:00:00.000Z",
      user_body: null,
      her_action: null,
      her_body: null,
      boundary: false,
    },
  ];
}

function reads(profileId: string): FakeOptions["rpc"] {
  return {
    list_practice_moment_posts: [{ data: [momentRow(profileId)] }],
    list_practice_circle_footprint: [{ data: footprintRows(profileId) }],
  };
}

const STANDARD: FakeOptions = {
  ledger: ledger({ ai_count: 1, charged: true }),
  deepSeekReplies: ["AI reply"],
  rpc: reads(GIRL),
};

const CLASSIFIER_REPLY =
  '{"connection":"neutral","impact":"minor","testHandling":"none","boundary":"safe","hintAlignment":"none","coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}';
const STANDARD_CLASSIFIER_REPLY = JSON.stringify({
  coherence: "connected",
  aiChallengedThisTurn: false,
  sharedPastClaim: false,
  accommodatingSelfFact: false,
});

/** 玩家丟片段、她問了、玩家又丟一個不相干的詞：mixed ＋ agency 開時這一輪會打 Haiku。 */
const FRAGMENT_TURNS = [
  { role: "user", text: "東東" },
  { role: "ai", text: "東東是誰" },
  { role: "user", text: "阿布達比" },
];

function consent(overrides: Record<string, unknown> = {}) {
  return chatBody({ circleFootprintConsent: true, ...overrides });
}

function assisted(mode: "beginner" | "game", env: Record<string, string>) {
  const girl = mode === "game" ? GAME_GIRL : GIRL;
  return {
    options: {
      ...STANDARD,
      ledger: ledger({ ai_count: 1, charged: true, practice_mode: mode }),
      rpc: reads(girl),
      deepSeekReplies: ["AI reply", CLASSIFIER_REPLY],
      env: { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true", ...env },
    } satisfies FakeOptions,
    as: { practiceMode: mode, profileId: girl },
  };
}

interface GoldenCase {
  readonly name: string;
  readonly options: FakeOptions;
  readonly body: unknown;
}

function cases(): GoldenCase[] {
  const beginnerOff = assisted("beginner", {});
  const beginnerOn = assisted("beginner", FOOTPRINT_ON);
  const gameOff = assisted("game", {});
  return [
    {
      name: "chat／standard／旗標關、帶同意",
      options: { ...STANDARD, env: {} },
      body: consent(),
    },
    {
      name: "chat／standard／只開生活圈、帶同意",
      options: { ...STANDARD, env: { MOMENT_CIRCLE_ENABLED: "true" } },
      body: consent(),
    },
    {
      name: "chat／standard／旗標開、沒帶同意",
      options: { ...STANDARD, env: FOOTPRINT_ON },
      body: chatBody(),
    },
    {
      name: "chat／standard／旗標開、同意不是嚴格的 true",
      options: { ...STANDARD, env: FOOTPRINT_ON },
      body: chatBody({ circleFootprintConsent: "true" }),
    },
    {
      name: "chat／standard／旗標開、帶同意、這一場的關係列是別位她",
      options: {
        ...STANDARD,
        env: FOOTPRINT_ON,
        thread: {
          profile_id: "practice_girl_008",
          memory_summary: "另一位她的舊記憶。",
        },
      },
      body: consent(),
    },
    {
      name: "chat／standard＋每輪分類器／旗標關、帶同意",
      options: {
        ...STANDARD,
        deepSeekReplies: ["AI reply", STANDARD_CLASSIFIER_REPLY],
        env: {
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          PRACTICE_STANDARD_AGENCY_CLASSIFIER: "true",
        },
      },
      body: consent(),
    },
    {
      name: "chat／beginner＋agency／旗標關、帶同意",
      options: beginnerOff.options,
      body: consent(beginnerOff.as),
    },
    {
      name: "chat／beginner＋agency／旗標開、沒帶同意、分類器回的不是 JSON",
      options: {
        ...beginnerOn.options,
        deepSeekReplies: ["AI reply", "抱歉我不太確定"],
      },
      body: chatBody(beginnerOn.as),
    },
    {
      name: "chat／game＋agency／旗標關、帶同意",
      options: gameOff.options,
      body: consent(gameOff.as),
    },
    {
      name: "chat／beginner＋Haiku 介入輪／旗標開、沒帶同意",
      options: {
        ...STANDARD,
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: "beginner",
        }),
        env: {
          PRACTICE_CHAT_MODEL_ROUTING: "mixed",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...FOOTPRINT_ON,
        },
        // 這一輪的回覆走 Haiku，DeepSeek 只剩分類器那一發。
        deepSeekReplies: [CLASSIFIER_REPLY],
        claudeReplies: ["嗯？你先講東東"],
      },
      body: chatBody({ practiceMode: "beginner", turns: FRAGMENT_TURNS }),
    },
    {
      name: "hint／beginner／旗標開、帶同意",
      options: {
        ...STANDARD,
        env: FOOTPRINT_ON,
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: "beginner",
        }),
        claudeReplies: [validHintJson()],
      },
      body: {
        ...hintBody({ practiceMode: "beginner" }),
        circleFootprintConsent: true,
      },
    },
    {
      name: "debrief／standard／旗標開、帶同意",
      options: {
        ...STANDARD,
        env: FOOTPRINT_ON,
        ledger: ledger({ ai_count: 1, charged: true }),
        claudeReplies: [validDebriefJson()],
      },
      body: { ...debriefBody(), circleFootprintConsent: true },
    },
  ];
}

/**
 * 用真實時鐘量的耗時出現在哪一種事件的哪一個欄位（#179）。只在這些路徑上遮：別的事件或別的路徑上
 * 同名的欄位照原值進 digest，變了照樣對不上。路徑上的值是 null 時不遮，照原樣比。
 */
const TIMING_PATHS: Readonly<Record<string, ReadonlyArray<readonly string[]>>> =
  {
    "log:practice_chat_succeeded": [[
      "conversationAgency",
      "standardClassifierDurationMs",
    ]],
    "log:practice_chat_generation_attempt": [["attemptDurationMs"]],
    "log:practice_chat_generation_outcome": [["totalDurationMs"]],
    "insert:ai_logs": [
      ["values", "latency_ms"],
      ["values", "request_body", "totalDurationMs"],
    ],
  };

/**
 * 把 `label` 這一種事件已知路徑上的耗時換成 "<ms>"。原值必須是非負整數毫秒，不是就直接失敗：
 * 整數被誤改成字串 "<ms>" 時，換完的文字會跟遮過的一模一樣，只有在這裡擋得住。
 * 內容要是 `JSON.stringify` 的標準輸出，遮完重組才不會順手改到別的位元組。
 */
function maskTimings(label: string, text: string): string {
  const paths = TIMING_PATHS[label];
  if (!paths) return text;
  const parsed = JSON.parse(text);
  assertEquals(JSON.stringify(parsed), text, `${label}：內容是標準 JSON`);
  for (const path of paths) {
    let parent: unknown = parsed;
    for (const key of path.slice(0, -1)) {
      parent = parent !== null && typeof parent === "object"
        ? (parent as Record<string, unknown>)[key]
        : undefined;
    }
    const key = path[path.length - 1];
    if (
      parent === null || typeof parent !== "object" ||
      !Object.hasOwn(parent, key)
    ) continue;
    const record = parent as Record<string, unknown>;
    const value = record[key];
    if (value === null) continue;
    if (
      typeof value !== "number" || !Number.isSafeInteger(value) || value < 0
    ) {
      throw new Error(
        `${label}：${path.join(".")} 應該是非負整數毫秒，實際是 ${
          JSON.stringify(value)
        }`,
      );
    }
    record[key] = "<ms>";
  }
  return JSON.stringify(parsed);
}

async function digest(label: string, text: string): Promise<string> {
  return (await sha256HexOf(maskTimings(label, text))).slice(0, 16);
}

function logLabel(level: string, args: unknown[]): string {
  if (typeof args[0] === "string" && args[0].startsWith("{")) {
    try {
      const event = (JSON.parse(args[0]) as Record<string, unknown>).event;
      if (typeof event === "string") return `${level}:${event}`;
    } catch {
      // 不是 JSON 的 log 一樣收，只是標籤沒有事件名。
    }
  }
  return `${level}:text`;
}

function logText(args: unknown[]): string {
  return args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg))
    .join(" ");
}

/** 跑一次 handler，回傳照發生順序排的「種類 digest」。 */
async function sequence(c: GoldenCase): Promise<string[]> {
  const fake = makeFake({ monotonicNowValues: [0], ...c.options });
  const events: Array<[string, string]> = [];
  function tap<T>(list: T[], label: (item: T) => string) {
    const push = list.push.bind(list);
    list.push = (...items: T[]): number => {
      for (const item of items) {
        events.push([label(item), JSON.stringify(item)]);
      }
      return push(...items);
    };
  }
  const { state } = fake;
  tap(state.selects, (s) => `select:${s.table}`);
  tap(state.inserts, (s) => `insert:${s.table}`);
  tap(state.updates, (s) => `update:${s.table}`);
  tap(state.upserts, (s) => `upsert:${s.table}`);
  tap(state.rpcCalls, (s) => `rpc:${s.fn}`);
  tap(state.deepSeekCalls, () => "deepseek");
  tap(state.claudeCalls, () => "claude");
  tap(state.semanticCalls, () => "semantic");

  const levels = ["log", "warn", "error", "info", "debug"] as const;
  const original = levels.map((level) => console[level]);
  for (const level of levels) {
    console[level] = (...args: unknown[]) => {
      events.push([logLabel(level, args), logText(args)]);
    };
  }
  try {
    const response = await fake.handler(makeRequest(c.body));
    await Promise.allSettled(state.backgroundTasks);
    const headers = [...response.headers.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    events.push([
      `response:${response.status}`,
      JSON.stringify({ headers, body: await response.text() }),
    ]);
  } finally {
    levels.forEach((level, i) => {
      console[level] = original[i];
    });
  }
  return await Promise.all(
    events.map(async ([label, payload]) =>
      `${label} ${await digest(label, payload)}`
    ),
  );
}

/**
 * 「時鐘變慢」：`performance.now()` 與 `Date.now()` 每被呼叫一次就多走幾毫秒，像在比本機慢的 CI 上跑。
 * 跑完一定還原。
 */
async function withSlowClocks<T>(run: () => Promise<T>): Promise<T> {
  const realPerformanceNow = performance.now;
  const realDateNow = Date.now;
  let extraMs = 0;
  performance.now = () =>
    realPerformanceNow.call(performance) + (extraMs += 7.3);
  Date.now = () => realDateNow() + Math.round(extraMs += 7);
  try {
    return await run();
  } finally {
    performance.now = realPerformanceNow;
    Date.now = realDateNow;
  }
}

/** 每一案都要真的走到產生（200、叫到模型），不是拿兩個錯誤回應空比對。 */
function assertReachedGeneration(name: string, seq: string[]) {
  assertEquals(seq.at(-1)?.startsWith("response:200 "), true, name);
  assertEquals(
    seq.some((e) => e.startsWith("deepseek ") || e.startsWith("claude ")),
    true,
    `${name}：叫到模型`,
  );
}

// ── 固定答案（在 d1fe303b 上印出來的，見檔頭）──────────────────────────────
const GOLDEN: Readonly<Record<string, readonly string[]>> = {
  "chat／standard／旗標關、帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 08941e6f303e7c9f",
    "rpc:commit_practice_chat_turn 5e61245b8b4a38fe",
    "log:practice_chat_succeeded cabaffd2013ea6fd",
    "response:200 3caebfe29ef1a44e",
  ],
  "chat／standard／只開生活圈、帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 08941e6f303e7c9f",
    "rpc:commit_practice_chat_turn 5e61245b8b4a38fe",
    "log:practice_chat_succeeded cabaffd2013ea6fd",
    "response:200 3caebfe29ef1a44e",
  ],
  "chat／standard／旗標開、沒帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 08941e6f303e7c9f",
    "rpc:commit_practice_chat_turn 5e61245b8b4a38fe",
    "log:practice_chat_succeeded cabaffd2013ea6fd",
    "response:200 3caebfe29ef1a44e",
  ],
  "chat／standard／旗標開、同意不是嚴格的 true": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 08941e6f303e7c9f",
    "rpc:commit_practice_chat_turn 5e61245b8b4a38fe",
    "log:practice_chat_succeeded cabaffd2013ea6fd",
    "response:200 3caebfe29ef1a44e",
  ],
  "chat／standard／旗標開、帶同意、這一場的關係列是別位她": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "warn:practice_relationship_thread_profile_mismatch c24e7f6fd7de6f51",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 08941e6f303e7c9f",
    "rpc:commit_practice_chat_turn 5e61245b8b4a38fe",
    "log:practice_chat_succeeded cabaffd2013ea6fd",
    "response:200 3caebfe29ef1a44e",
  ],
  "chat／standard＋每輪分類器／旗標關、帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 86631bab7ee5abf4",
    "rpc:commit_practice_chat_turn 5e61245b8b4a38fe",
    "deepseek a1fbc73508e075a9",
    "rpc:upsert_practice_relationship_thread 5a3b9f8eb04abfe7",
    "log:practice_chat_succeeded 15e318b18dd5dd05",
    "response:200 3caebfe29ef1a44e",
  ],
  "chat／beginner＋agency／旗標關、帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 3a37ed6d14de2d1a",
    "rpc:commit_practice_chat_turn d294b0165af012d6",
    "deepseek d76f58fbaf69132d",
    "rpc:update_practice_learning_state 02c827b58dfdf9b5",
    "rpc:upsert_practice_relationship_thread a38763e4ce7f0982",
    "log:practice_chat_succeeded 1d765649e0ba4896",
    "response:200 4583339505580807",
  ],
  "chat／beginner＋agency／旗標開、沒帶同意、分類器回的不是 JSON": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "deepseek 3a37ed6d14de2d1a",
    "rpc:commit_practice_chat_turn d294b0165af012d6",
    "deepseek d76f58fbaf69132d",
    "warn:practice_chat_learning_classifier_failed d0865757e7a1febc",
    "rpc:update_practice_learning_state 02c827b58dfdf9b5",
    "rpc:upsert_practice_relationship_thread 93d394936e48430f",
    "log:practice_chat_succeeded 6737e681eadeaa34",
    "response:200 5b3bf3b3d54ee117",
  ],
  "chat／game＋agency／旗標關、帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 512e10ebe3d76db5",
    "deepseek 7c4f325760d1096a",
    "rpc:commit_practice_chat_turn 35aa631e5167d203",
    "deepseek 4ee422367c6390c0",
    "rpc:update_practice_learning_state 02c827b58dfdf9b5",
    "rpc:update_practice_game_state e3dbb35521bd42ef",
    "rpc:upsert_practice_relationship_thread 0f47976b1418c204",
    "log:practice_chat_succeeded 78ceecfee8a2ad11",
    "response:200 4583339505580807",
  ],
  "chat／beginner＋Haiku 介入輪／旗標開、沒帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:increment_model_usage a5bf9a370fe0c931",
    "rpc:assert_practice_learning_ready 20e7e65e7ee1679a",
    "rpc:list_practice_moment_posts 25ad21ce2cc053d1",
    "claude c5546b451752dc07",
    "rpc:commit_practice_chat_turn d294b0165af012d6",
    "deepseek f66307f1159b6dcc",
    "rpc:update_practice_learning_state 02c827b58dfdf9b5",
    "rpc:upsert_practice_relationship_thread d7380772e59b5a0e",
    "log:practice_chat_succeeded 0f021adebfa89571",
    "response:200 f9ebf4b1ec0bccc3",
  ],
  "hint／beginner／旗標開、帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions 1df1cbdb0a07978e",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:claim_practice_hint_generation 928de79c84d98034",
    "rpc:increment_model_usage 96afe70b1ebc6f48",
    "claude 54b6cbfef42d05b8",
    "log:practice_chat_generation_attempt b41bad298ec2b236",
    "log:practice_chat_generation_outcome fafcb06133a94c8e",
    "rpc:record_practice_hint 8ba3470b6f36262c",
    "insert:ai_logs d7b273c135457fc6",
    "log:practice_chat_succeeded 9ff570a7c4e599bc",
    "response:200 9e711b3a3b9c4a88",
  ],
  "debrief／standard／旗標開、帶同意": [
    "rpc:prepare_practice_subscription_usage 8867e313d046893e",
    "select:practice_chat_sessions dcb9bb61c25b4786",
    "select:practice_relationship_threads effe98f1de0ac8be",
    "rpc:claim_practice_debrief 2e0a022697078b00",
    "rpc:increment_model_usage 06d24bd1de68c620",
    "claude 883855817b1de549",
    "log:practice_chat_generation_attempt 1f08c83b151e9209",
    "log:practice_chat_generation_outcome cbdfbd0523e6d58c",
    "rpc:record_practice_debrief c83032c998bd0841",
    "insert:ai_logs 661019cb8910e105",
    "log:practice_chat_succeeded cb8944c6ab233db8",
    "response:200 ab07d0ffc4688b74",
  ],
};

if (PRINT) {
  Deno.test("印出固定答案（CIRCLE_FOOTPRINT_GOLDEN_PRINT=1）", async () => {
    const lines = [
      "const GOLDEN: Readonly<Record<string, readonly string[]>> = {",
    ];
    for (const c of cases()) {
      const seq = await sequence(c);
      assertReachedGeneration(c.name, seq);
      lines.push(`  ${JSON.stringify(c.name)}: [`);
      for (const entry of seq) lines.push(`    ${JSON.stringify(entry)},`);
      lines.push("  ],");
    }
    lines.push("};");
    console.log(lines.join("\n"));
  });
} else {
  Deno.test("固定答案涵蓋的案例跟這支跑的案例一一對應", () => {
    assertEquals(Object.keys(GOLDEN), cases().map((c) => c.name));
  });

  for (const c of cases()) {
    Deno.test(`旗標關的固定答案：${c.name}，事件序列跟足跡接線前的 main 一樣`, async () => {
      const seq = await sequence(c);
      assertReachedGeneration(c.name, seq);
      assertEquals(seq, GOLDEN[c.name]);
    });
  }

  Deno.test("耗時遮罩只遮已知事件的已知路徑：同一種事件別的路徑、別種事件的同名欄位都照原值比", () => {
    const succeeded = (agency: unknown, top: unknown) =>
      JSON.stringify({
        event: "practice_chat_succeeded",
        standardClassifierDurationMs: top,
        conversationAgency: agency,
      });
    assertEquals(
      maskTimings(
        "log:practice_chat_succeeded",
        succeeded({ standardClassifierDurationMs: 7 }, 5),
      ),
      succeeded({ standardClassifierDurationMs: "<ms>" }, 5),
    );
    const aiLogs = (requestBody: Record<string, unknown>) =>
      JSON.stringify({
        table: "ai_logs",
        values: { latency_ms: 81, request_body: requestBody },
      });
    assertEquals(
      maskTimings(
        "insert:ai_logs",
        aiLogs({ totalDurationMs: 81, attemptDurationMs: 9, latency_ms: 4 }),
      ),
      JSON.stringify({
        table: "ai_logs",
        values: {
          latency_ms: "<ms>",
          request_body: {
            totalDurationMs: "<ms>",
            attemptDurationMs: 9,
            latency_ms: 4,
          },
        },
      }),
    );
    for (
      const [label, text] of [
        [
          "rpc:commit_practice_chat_turn",
          JSON.stringify({
            fn: "commit_practice_chat_turn",
            params: { latency_ms: 12, totalDurationMs: 3 },
          }),
        ],
        [
          "log:practice_chat_generation_outcome",
          JSON.stringify({
            event: "practice_chat_generation_outcome",
            attemptDurationMs: 4,
            totalDurationMs: null,
          }),
        ],
        [
          "response:200",
          JSON.stringify({
            headers: [],
            body: '{"standardClassifierDurationMs":3,"latency_ms":2}',
          }),
        ],
      ]
    ) {
      assertEquals(maskTimings(label, text), text, label);
    }
  });

  Deno.test('耗時遮罩：已知路徑上不是非負整數就失敗（整數被改成字串 "<ms>" 也抓得到），內容不是標準 JSON 也失敗', () => {
    for (const bad of ["<ms>", "12", -1, 1.5]) {
      assertThrows(
        () =>
          maskTimings(
            "log:practice_chat_generation_outcome",
            JSON.stringify({
              event: "practice_chat_generation_outcome",
              totalDurationMs: bad,
            }),
          ),
        Error,
        "非負整數毫秒",
        JSON.stringify(bad),
      );
    }
    assertThrows(() =>
      maskTimings(
        "log:practice_chat_generation_attempt",
        '{"event": "practice_chat_generation_attempt", "attemptDurationMs": 3}',
      )
    );
  });

  Deno.test("時鐘變慢時，每一案的事件序列照樣跟固定答案一樣（耗時欄位都有遮）", async () => {
    for (const c of cases()) {
      const seq = await withSlowClocks(() => sequence(c));
      assertEquals(seq, GOLDEN[c.name], c.name);
    }
  });
}
