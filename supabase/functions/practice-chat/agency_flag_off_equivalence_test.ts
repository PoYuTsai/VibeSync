// conversation-agency-v1 Phase 2.7：flag-off 等價 harness（機器可檢查的休眠契約）。
//
// ── 這支在守什麼 ────────────────────────────────────────────────────────
// `PRACTICE_CONVERSATIONAL_AGENCY_ENABLED` 未設／`off`／`shadow` 時，
// practice-chat handler 對外的**每一個可觀測面**都必須跟接線前的 `7f1d6d6c`
// 逐位元組相同。Codex 連續三輪找出旗標關閉時的行為外洩，都是因為舊的 golden
// 只涵蓋「DeepSeek messages ＋ Response bytes ＋ 一個 RPC fixture」。這裡把
// 四個面一起釘死：
//
//   1. `messages`  ── 每一次 DeepSeek／Claude 呼叫的完整 messages（chat、
//                     分類器、hint、debrief 都在同一個陣列裡）。
//   2. `response`  ── 原始 Response bytes（status ＋ 排序後 headers ＋ body）。
//   3. `rpc`       ── 每一次 RPC 的 `fn` ＋ 完整 `params`（不只 p_recent_facts）。
//   4. `telemetry` ── 這一輪印出的每一行 `console.log`／`console.warn` JSON
//                     （完整形狀：多一個 key、少一個 key、key 順序不同都會炸）。
//
// ── 唯一的例外（2026-09-05 baseline 安全修補）──────────────────────────
// 三道可見文字守門（內部標籤外洩、L4 不安全、括號旁白）在**最後一次**生成
// attempt 擋下時，base（`7f1d6d6c` 起）會把那段被拒絕的文字照樣送出（HTTP
// 200 ＋ 寫帳）；修補後改成 `reply` 維持 null → `practice_generation_failed`
// （500）、不扣額、不寫 thread。**這是與旗標無關的安全修補，四個旗標面都改變**，
// 所以本檔的契約精確寫法是：
//
//   旗標未設／`off`／`shadow` 時四個面逐位元組等於 golden；**例外**是
//   「守門在最後一次 attempt 被擋」這個形態——它是 baseline 安全修補，golden
//   本來就不含這種輸入，不需要重印 golden。
//
// 那個形態由 `index_test.ts` 的「守門在最後一次 attempt 擋下時，被拒絕的文字
// 不得送出（agency 三個 off 面）」直接守，含 base 行為的說明。
//
// ── 矩陣 ────────────────────────────────────────────────────────────────
// chat：模式（standard／beginner／game）× reply-style（關／開）
//     × thread 狀態（沒有 thread／有 replyStyle 狀態／有 agency key ＋未知 key）
//     × 分類器回覆（合法 JSON／partnerMood 是列舉外的 "confused"／根本不是 JSON）
//     × 聊天回覆（一般／原樣重複的 token／括號旁白）
//   ＝ 3 × 2 × 3 × 3 × 3 ＝ 162 案。
// hint／debrief：模式（3）× reply-style（2）× 兩種 mode ＝ 12 案。
// Phase 2.8 補的形態案（`extraCases()`，不再乘一輪組合，每個走不同分支）：
//   非空 herRecentMoments（standard／beginner）、hint prefetch、draw_status
//   request handler、配額 RPC 失敗 → 4xx 的錯誤路徑 ＝ 5 案。
// 合計 179 案 × 5 個環境值（未設／off／shadow／true／test）＝ 895 次 handler 呼叫。
//
// ── golden 出處與重新產生的程序 ─────────────────────────────────────────
// `AGENCY_FLAG_OFF_GOLDEN` 的每一筆都是在 `7f1d6d6c`（agency 接線前的最後一個
// commit）上跑本檔的 printer 印出來的。重新產生：
//
//   scratch=$(mktemp -d)
//   git archive 7f1d6d6c | tar -x -C "$scratch"
//   cp supabase/functions/practice-chat/handler_test_fake.ts \
//      supabase/functions/practice-chat/agency_flag_off_equivalence_test.ts \
//      "$scratch/supabase/functions/practice-chat/"
//   cd "$scratch" && AGENCY_EQUIV_PRINT_GOLDEN=1 deno test --allow-env \
//     --allow-read supabase/functions/practice-chat/agency_flag_off_equivalence_test.ts
//
// 把印出來的 TS 常數整段貼回本檔取代 `AGENCY_FLAG_OFF_GOLDEN`。
// `handler_test_fake.ts` 可以直接拷過去，是因為它是從 `index_test.ts` 原樣搬出
// 來的，而那幾段在 `7f1d6d6c` 與 HEAD **逐位元組相同**（本輪 diff 驗證）；本檔
// 本身也刻意不 import 任何 agency 專屬符號，才能在 `7f1d6d6c` 上編譯。
//
// **harness 抓到差異時要改的是程式，不是 golden。** 只有在 `7f1d6d6c` 之外的
// 正當 production 行為改動（旗標無關）落地時，才照上面的程序重跑 printer。
//
// Phase 2.8 新增的 5 個形態案就是照這個程序在 `7f1d6d6c` 上重跑 printer 產生
// 的；既有 174 案的 digest **一個位元都沒有變**（`statusText` 進 digest 時刻意
// 讓空字串不寫進 head，所以現況零位元差）。
//
// 2026-09-06（旗標無關的 production 修正）：debrief system prompt 多一行
// 「引用使用者的粗俗或性冒犯字眼時不要逐字複述」——那是 9/5 production 事故
// （教練引用玩家原話解釋封鎖，整張卡被 L4 守門拒兩發）的修法之一，與任何旗標
// 無關。照檔頭程序在 `7f1d6d6c` 的樹上**額外套這一行**後重跑 printer，只有
// 6 個 debrief 案的 `messages` digest 改變（3 模式 × style 開關），其餘 173 案
// 一個位元都沒動。當時的 handler 型別比 `handler_test_fake.ts` 舊（缺
// `ClaudeArgs.onUsage`），printer 要加 `--no-check` 才跑得起來；那個欄位是
// 選填 callback，舊 handler 從不呼叫，runtime 語意不受影響。
//
// 2026-09-09 photoScene（旗標無關的 production 行為改動）：profile 區塊多一行她的
// 大頭照事實、hint／debrief 證據各多一行、`PRACTICE_PROMPT_POLICY_VERSION` 升
// `2026-09-09.photo`。這次 printer 是在本 commit 的樹上跑（改動橫跨 persona 資料、
// prompt、hint 三檔，7f1d6d6c 的樹已經差太遠套不回去），所以用「哪些面變了」
// 對拍代替：179 案中 171 案只有 `messages`＋`telemetry`（policy version）兩面變，
// 其餘 8 案（錯誤路徑）四面一個位元都沒動；`response`／`rpc` 全部 179 案不變。
// 規格與真機案例見 `docs/bug-log.md` 2026-09-08 條目。
//
// 2026-09-10 debrief 事實基準（旗標無關的 production 行為改動）：非 game 的
// debrief 角色證據在大頭照行後多一行「人物設定是事實基準」、policy version 升
// `2026-09-10.debrief-fact`。同樣在本 commit 的樹上跑 printer 對拍：
// 4 案（debrief standard／beginner × style 開關）`messages`＋`telemetry` 變、
// game 2 案 messages 不動、164 案只有 `telemetry`、11 案錯誤路徑零位元差；
// `response`／`rpc` 全 179 案不變。黑箱見 `tools/practice-debrief-photo-evidence-blackbox`。
//
// 2026-11-03 抽卡額度改版 1a（旗標無關的 production 行為改動）：draw_status 回應
// 多帶加抽價 `extraCostMessages`（D13）。照檔頭程序在 `7f1d6d6c` 的樹上只套這一個
// 欄位重跑 printer：`draw_status` 一案只有 `response` 變，`messages`／`rpc`／
// `telemetry` 三面不變，而且跟本 commit 的樹印出來的逐位元組相同；其餘 178 案用
// 本 commit 的樹對拍，一個位元都沒動。規格見
// `docs/plans/2026-11-03-draw-quota-scarcity-spec.md`。
//
// 2026-11-03 抽卡額度改版 1b（同上，旗標無關）：每日免費翻牌 Starter 3→1、
// Essential 5→2，Starter 不能加抽。draw_status 案的帳號是 Starter，所以
// `p_free_allowance` 3→1（`rpc` 面）、加抽價 5→0（`response` 面）。照檔頭程序在
// `7f1d6d6c` 的樹上套 1a 欄位＋這兩個數字重跑 printer：只有 `draw_status` 的
// `response`／`rpc` 兩面變，跟本 commit 的樹逐位元組相同；其餘 178 案不動。
//
// 2026-11-03 抽卡額度改版第二刀（同上，旗標無關）：draw_status 回應多帶今天還能加抽
// 幾次 `extraRemaining`（Starter 不能加抽，是 0，也不查加抽紀錄）。照檔頭程序在
// `7f1d6d6c` 的樹上套 1a、1b 與這個欄位重跑 printer：只有 `draw_status` 的 `response`
// 一面變，`rpc` 不變，跟本 commit 的樹逐位元組相同；其餘 178 案不動。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { heatSessionKey, heatTurnKeys } from "./heat_response.ts";
import {
  chatBody,
  debriefBody,
  type FakeOptions,
  hintBody,
  ledger,
  legacyDeepSeekModelId,
  makeFake,
  makeRequest,
  sha256HexOf,
} from "./handler_test_fake.ts";

const AGENCY_ENV = "PRACTICE_CONVERSATIONAL_AGENCY_ENABLED";
/** Phase 4.4 混合模型路由旗標（harness 多枚舉的一維環境值）。 */
const ROUTING_ENV = "PRACTICE_CHAT_MODEL_ROUTING";
/** Phase 4.5b standard 每輪 agency 分類器旗標（harness 多枚舉的一維環境值）。 */
const STANDARD_CLASSIFIER_ENV = "PRACTICE_STANDARD_AGENCY_CLASSIFIER";
/** Phase 5 WP5／WP6 收尾訊號＋性冒犯階梯旗標（harness 多枚舉的一維環境值）。 */
const SESSION_END_ENV = "PRACTICE_SESSION_END_SIGNAL";
/** 大頭照／認識當天記憶修正旗標（harness 多枚舉的一維環境值）。 */
const PHOTO_MEMORY_FIX_ENV = "PRACTICE_PHOTO_MEMORY_FIX";
/** 新手 chat 邀約一致性旗標（2026-12-15；harness 多枚舉的一維環境值）。 */
const PARTNER_INVITE_CONSISTENCY_ENV = "PRACTICE_PARTNER_INVITE_CONSISTENCY";
/** 她剛問過就不硬塞問題的旗標（2026-12-30；harness 多枚舉的一維環境值）。 */
const SELF_CONSISTENCY_ENV = "PRACTICE_SELF_CONSISTENCY";
/** 升溫改版 PR 1：Game 的「只問不聊」只看最近六則。不依賴 agency 旗標。 */
const HEAT_SCORING_ENV = "PRACTICE_HEAT_SCORING";
const HEAT_RESPONSE_ENV = "PRACTICE_HEAT_RESPONSE";
const STYLE_ENV = "PRACTICE_REPLY_STYLE_ENABLED";
const TEST_ACCOUNT = { id: "user-1", email: "vibesync.test@gmail.com" };

/** 逐位元組比對用；截 16 hex（64 bit）只是為了讓 golden 表可讀。 */
async function digest(value: string | Uint8Array): Promise<string> {
  return (await sha256HexOf(value)).slice(0, 16);
}

// ── 固定 fixture ──────────────────────────────────────────────────────────
// 玩家丟片段、她問了、玩家又丟一個不相干的詞：agency 開時會介入的典型形狀。
const FRAGMENT_TURNS = [
  { role: "user", text: "東東" },
  { role: "ai", text: "東東是誰" },
  { role: "user", text: "阿布達比" },
];

// hint／debrief 要求逐字稿最後一則是她（`invalid_hint_last_turn_must_be_ai`），
// 所以這兩個 mode 用同一段片段再補一則她的回問。
const SIDE_TURNS = [
  ...FRAGMENT_TURNS,
  { role: "ai", text: "阿布達比？那是哪裡" },
];

const CLASSIFIER_VALID =
  `{"connection":"caught","impact":"medium","testHandling":"none","boundary":"safe","hintAlignment":"none"}`;
// partnerMood 是列舉外的值：`7f1d6d6c` 的 parser 會 throw → 走 fallback。
const CLASSIFIER_UNKNOWN_MOOD =
  `{"connection":"caught","impact":"medium","testHandling":"none","boundary":"safe","hintAlignment":"none","partnerMood":"confused"}`;
const CLASSIFIER_NON_JSON = "抱歉我不太確定";

const CHAT_REPLIES: Readonly<Record<string, string>> = {
  一般: "好啊",
  重複同一個詞: "阿布達比",
  括號旁白: "（冷淡）好啊",
};
const CLASSIFIER_REPLIES: Readonly<Record<string, string>> = {
  合法: CLASSIFIER_VALID,
  未知心情: CLASSIFIER_UNKNOWN_MOOD,
  非JSON: CLASSIFIER_NON_JSON,
};

const THREAD_RECENT_FACTS: Readonly<
  Record<string, Record<string, unknown> | null>
> = {
  無thread: null,
  有style狀態: {
    source: "practice_chat",
    aiTurnCount: 3,
    replyStyle: { version: 1, priorDecline: true, recentActs: ["acknowledge"] },
  },
  有agency與未知key: {
    source: "practice_chat",
    aiTurnCount: 3,
    conversationAgency: {
      version: 1,
      lastCoherence: "repetitive",
      unresolvedCount: 3,
      priorChallengeIssued: true,
      lastAgencyAct: "hold_position",
    },
    futureFeature: { nested: ["keep", 1], flag: true },
    unknownScalar: "keep-me",
  },
};

const MODES = ["standard", "beginner", "game"] as const;

// 非空 `herRecentMoments`：`list_practice_moment_posts` 回的一列。fake 的時鐘
// 釘在 `handler_test_fake.ts` 的 `NOW`（2026-06-28T04:00Z＝台北 12:00），所以
// 這個 post_date 永遠落在 7 天窗內、發文時刻也永遠已經過去，digest 可重現。
// 沒有這一列的話 fake 對未設定的 RPC 一律回 `{data:true}`，而
// `fetchHerRecentMoments()` 只吃陣列——舊矩陣其實只涵蓋「空貼文」那條路徑。
const MOMENT_ROWS: ReadonlyArray<Record<string, unknown>> = [{
  profile_id: "practice_girl_001",
  post_date: "2026-06-27",
  slot: 1,
  day_part: "evening",
  body: "剛加完班，只想吃碗麵",
}];

function threadRowFor(
  mode: typeof MODES[number],
  recentFacts: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (recentFacts === null) return null;
  return {
    profile_id: mode === "game" ? "practice_girl_004" : "practice_girl_001",
    temperature_score: 40,
    familiarity_score: 10,
    recent_facts: recentFacts,
  };
}

interface EquivalenceCase {
  readonly name: string;
  readonly options: FakeOptions;
  readonly body: unknown;
}

function chatCaseFor(
  mode: typeof MODES[number],
  styleOn: boolean,
  threadKey: string,
  classifierKey: string,
  chatKey: string,
): EquivalenceCase {
  const thread = threadRowFor(mode, THREAD_RECENT_FACTS[threadKey]);
  const env: Record<string, string> = {};
  if (styleOn) env[STYLE_ENV] = "true";
  const options: FakeOptions = {
    // standard 走 ledger、assisted（beginner／game）走 thread seed。
    ledger: mode === "standard" ? ledger({ practice_mode: "standard" }) : null,
    thread,
    ...(mode === "game"
      ? { drawEvents: [{ profile_id: "practice_girl_004" }] }
      : {}),
    env,
    deepSeekReplies: [CHAT_REPLIES[chatKey], CLASSIFIER_REPLIES[classifierKey]],
  };
  const body = chatBody({
    practiceMode: mode,
    turns: FRAGMENT_TURNS,
    ...(mode === "game" ? { profileId: "practice_girl_004" } : {}),
    ...(mode === "standard" ? {} : {
      visiblePracticeThreadId: "thread-visible-1",
      temperatureScore: 40,
      familiarityScore: 10,
    }),
  });
  return {
    name: `chat／${mode}／style${
      styleOn ? "開" : "關"
    }／${threadKey}／分類器${classifierKey}／回覆${chatKey}`,
    options,
    body,
  };
}

function validHint(): string {
  return JSON.stringify({
    warmUp: "聽起來這杯咖啡有任務，是想醒腦還是想放空？",
    steady: "咖啡念頭收到，我先押妳今天比較想放空，猜錯妳糾正我。",
    coaching:
      "她主動說突然想喝咖啡；先用醒腦或放空二選一接她的狀態，再沿她的答案分享。",
  });
}

function validDebrief(): string {
  return JSON.stringify({
    summary: "你說今天忙到剛下班，她接著分享只想散步放空。",
    strengths: ["你先分享自己今天忙到剛下班，讓對話有具體情境。"],
    watchouts: ["下一步要接住她想散步放空，不要只停在自己的忙碌。"],
    suggestedLine: "下班後散步很療癒，妳最常走哪一段？",
    vibe: "中性",
    dateChance: "medium",
    dateChanceReason: "她回覆自己剛下班，只想散步放空，但還沒提時間或見面。",
    nextInviteMove: "先問她最常去哪裡散步，等她多分享再看是否出現邀約窗口。",
    hintAssessment: { verdict: "preserved", revisedEvidenceQuote: null },
  });
}

function sideCaseFor(
  mode: typeof MODES[number],
  styleOn: boolean,
  kind: "hint" | "debrief",
): EquivalenceCase {
  const env: Record<string, string> = {};
  if (styleOn) env[STYLE_ENV] = "true";
  const build = kind === "hint" ? hintBody : debriefBody;
  return {
    name: `${kind}／${mode}／style${styleOn ? "開" : "關"}`,
    options: {
      // 這一場必須已經開始（ai_count>0、charged），不然 hint／debrief 會在
      // 配額層就回 403 `practice_session_not_started`，整組案例變成在對拍
      // 錯誤回應（舊 golden 就是這樣空洞地「相同」）。
      ledger: ledger({
        practice_mode: mode,
        ai_count: 1,
        charged: true,
        temperature_score: 30,
        familiarity_score: 0,
      }),
      env,
      claudeReplies: [kind === "hint" ? validHint() : validDebrief()],
    },
    body: build({
      practiceMode: mode,
      turns: SIDE_TURNS,
      ...(mode === "game" ? { profileId: "practice_girl_004" } : {}),
    }),
  };
}

// ── Phase 2.8：Codex round-1（新項）U 的 coverage 缺口 ────────────────────
// 舊矩陣的 174 案全部落在同一組成功路徑上，Codex 逐條列出的缺口是：空貼文以外
// 沒有 moments、hint 沒有 prefetch、沒有 draw request handler、沒有錯誤路徑。
// 這裡補五個**形態不同**的案例（不是再乘一輪組合）——每一個都走到別的分支，
// 也各自產生不同的 Response／RPC／telemetry 形狀。
function extraCases(): EquivalenceCase[] {
  const momentsRpc = {
    list_practice_moment_posts: [{ data: MOMENT_ROWS }],
  };
  return [
    // 1–2：非空貼文（standard 走 ledger、beginner 走 thread，兩條讀取路徑都覆蓋）。
    {
      name: "chat／standard／貼文非空",
      options: {
        ledger: ledger({ practice_mode: "standard" }),
        thread: null,
        env: {},
        rpc: momentsRpc,
        deepSeekReplies: [CHAT_REPLIES["一般"], CLASSIFIER_VALID],
      },
      body: chatBody({ practiceMode: "standard", turns: FRAGMENT_TURNS }),
    },
    {
      name: "chat／beginner／貼文非空",
      options: {
        ledger: null,
        thread: threadRowFor("beginner", THREAD_RECENT_FACTS["有style狀態"]),
        env: {},
        rpc: momentsRpc,
        deepSeekReplies: [CHAT_REPLIES["一般"], CLASSIFIER_VALID],
      },
      body: chatBody({
        practiceMode: "beginner",
        turns: FRAGMENT_TURNS,
        visiblePracticeThreadId: "thread-visible-1",
        temperatureScore: 40,
        familiarityScore: 10,
      }),
    },
    // 3：hint prefetch（`prefetch:true` ＋ 旗標開）——claim／settle 的 RPC 形狀
    // 與一般 hint 不同，而且不扣配額。
    {
      name: "hint／beginner／prefetch",
      options: {
        ledger: ledger({
          practice_mode: "beginner",
          ai_count: 1,
          charged: true,
          temperature_score: 30,
          familiarity_score: 0,
        }),
        env: { PRACTICE_HINT_PREFETCH_ENABLED: "true" },
        claudeReplies: [validHint()],
      },
      body: hintBody({
        practiceMode: "beginner",
        requestId: "equiv-prefetch-1",
        prefetch: true,
        turns: SIDE_TURNS,
      }),
    },
    // 4：draw request handler（`mode:"draw_status"`）——完全不碰 chat／agency，
    // 但它跟 chat 共用同一個 handler 進入點與 telemetry 管線。
    {
      name: "draw_status",
      options: {
        ledger: null,
        env: {},
        // fake 對未設定的 RPC 一律回 `{data:true}`，那只會走到
        // `practice_draw_status_malformed` 的 500；給一列真的資料才會走成功路徑。
        rpc: {
          get_practice_draw_status: [{
            data: [{ free_allowance: 3, free_used: 1, free_remaining: 2 }],
          }],
        },
      },
      body: { mode: "draw_status" },
    },
    // 5：錯誤路徑——配額 ledger RPC 直接回錯，handler 必須映射成 4xx，
    // 一個 provider 呼叫都不能發生。
    {
      name: "錯誤路徑／配額 RPC 失敗→4xx",
      options: {
        ledger: null,
        env: {},
        rpc: {
          prepare_practice_subscription_usage: [{
            error: "PRACTICE_SUBSCRIPTION_NOT_FOUND",
          }],
        },
        deepSeekReplies: [CHAT_REPLIES["一般"], CLASSIFIER_VALID],
      },
      body: chatBody({
        practiceMode: "beginner",
        turns: FRAGMENT_TURNS,
        visiblePracticeThreadId: "thread-visible-1",
        temperatureScore: 40,
        familiarityScore: 10,
      }),
    },
  ];
}

/**
 * Phase 4.1：旗標 `true` 時可觀測面會改變的 hint／debrief 案例。清單是白名單
 * ——名單外的 side case（例如 hint／standard 的 403）必須逐位元組不變。
 */
const PHASE41_CHANGED_SIDE_CASES: readonly string[] = [
  "hint／beginner／style關",
  "hint／beginner／style開",
  "hint／game／style關",
  "hint／game／style開",
  "hint／beginner／prefetch",
  "debrief／standard／style關",
  "debrief／standard／style開",
  "debrief／beginner／style關",
  "debrief／beginner／style開",
  "debrief／game／style關",
  "debrief／game／style開",
];

function equivalenceCases(): EquivalenceCase[] {
  const cases: EquivalenceCase[] = [];
  for (const mode of MODES) {
    for (const styleOn of [false, true]) {
      for (const threadKey of Object.keys(THREAD_RECENT_FACTS)) {
        for (const classifierKey of Object.keys(CLASSIFIER_REPLIES)) {
          for (const chatKey of Object.keys(CHAT_REPLIES)) {
            cases.push(
              chatCaseFor(mode, styleOn, threadKey, classifierKey, chatKey),
            );
          }
        }
      }
      for (const kind of ["hint", "debrief"] as const) {
        cases.push(sideCaseFor(mode, styleOn, kind));
      }
    }
  }
  cases.push(...extraCases());
  return cases;
}

type Facet = "messages" | "response" | "rpc" | "telemetry";

/**
 * 升溫改版 PR 3 才會走到的案例（計分開著時真的會變的那幾種），加上一般模式的對照。
 * `changes`＝計分開著時跟「未設」不一樣的面；沒列到的面必須一個位元都不動。
 */
function heatRulesCases(
  agencyOn: boolean,
): (EquivalenceCase & { changes: Facet[] })[] {
  const pressed = [
    { role: "user", text: "妳住哪" },
    { role: "ai", text: "住哪我不想講欸" },
    { role: "user", text: "講一下啦 哪一區" },
  ];
  const refused = [
    { role: "user", text: "剛下班 今天冷死" },
    { role: "ai", text: "你上一段怎麼分的" },
    { role: "user", text: "這個我不想講" },
  ];
  // 對話判斷（agency）開著時判定要多那四格才讀得懂，關著時不能有：兩邊各給各的。
  const verdict = (o: Record<string, string>) =>
    JSON.stringify({
      ...JSON.parse(CLASSIFIER_VALID),
      ...(agencyOn
        ? {
          coherence: "connected",
          aiChallengedThisTurn: false,
          sharedPastClaim: false,
          accommodatingSelfFact: false,
        }
        : {}),
      ...o,
    });
  const chats: [string, typeof pressed, string][] = [
    ["她不想講又問", pressed, CLASSIFIER_VALID],
    ["她不想講又問、判定壞掉", pressed, CLASSIFIER_NON_JSON],
    [
      "沒接住卻判通過",
      FRAGMENT_TURNS,
      verdict({ connection: "missed", testHandling: "passed" }),
    ],
    ["合理的拒答", refused, verdict({ connection: "defensive" })],
  ];
  const cases: (EquivalenceCase & { changes: Facet[] })[] = [];
  for (const mode of MODES) {
    for (const [name, turns, classifier] of chats) {
      const base = chatCaseFor(mode, false, "有style狀態", "合法", "一般");
      cases.push({
        name: `PR3／chat／${mode}／${name}`,
        options: {
          ...base.options,
          deepSeekReplies: [CHAT_REPLIES["一般"], classifier],
        },
        body: { ...(base.body as Record<string, unknown>), turns },
        // 一般模式沒有分數；新手只動分數（Response、落帳、紀錄）；Game 連她讀到的
        // 「他現在的狀態」也會變（PR 1 的狀態機）。
        changes: mode === "standard"
          ? []
          : mode === "beginner"
          ? ["response", "rpc", "telemetry"]
          : ["messages", "response", "rpc", "telemetry"],
      });
    }
    // 提示：第一份有一張在又問她不想講的，第二份沒有。
    const side = sideCaseFor(mode, false, "hint");
    cases.push({
      name: `PR3／hint／${mode}／有一張在又問`,
      options: {
        ...side.options,
        claudeReplies: [
          JSON.stringify({
            ...JSON.parse(validHint()),
            warmUp: "那妳一個月大概多少",
          }),
          validHint(),
        ],
      },
      body: {
        ...(side.body as Record<string, unknown>),
        turns: [
          { role: "user", text: "妳一個月收入多少" },
          { role: "ai", text: "我不想講收入" },
        ],
      },
      // 新手打回重寫：多叫一次模型（messages）、端出去的句子換了（response）、紀錄多一次
      // 嘗試。Game 的測試替身今天就過不了 Game 的格式檢查、本來就會寫兩次走補救，所以只有
      // 端出去的句子變。落帳的 RPC 參數沒有提示的字，兩邊都不變。
      changes: mode === "standard"
        ? []
        : mode === "beginner"
        ? ["messages", "response", "telemetry"]
        : ["response"],
    });
  }
  return cases;
}

/**
 * 升溫改版 PR 6 才會走到的案例：41 度以上的好話（越熱越難升）。
 * 上面那張案例表都在 40 度、對話是「東東／阿布達比」，走不到打折。寫法同 `heatRulesCases`。
 */
function heatPaceCases(
  agencyOn: boolean,
): (EquivalenceCase & { changes: Facet[] })[] {
  const turns = [
    { role: "user", text: "剛下班 今天冷死" },
    { role: "ai", text: "真的 我手套都忘了帶" },
    { role: "user", text: "後來我都改點無糖拿鐵了" },
  ];
  const classifier = JSON.stringify({
    ...JSON.parse(CLASSIFIER_VALID),
    ...(agencyOn
      ? {
        coherence: "connected",
        aiChallengedThisTurn: false,
        sharedPastClaim: false,
        accommodatingSelfFact: false,
      }
      : {}),
  });
  const cases: (EquivalenceCase & { changes: Facet[] })[] = [];
  for (const mode of MODES) {
    for (const name of ["70 度接住"]) {
      const base = chatCaseFor(mode, true, "有style狀態", "合法", "一般");
      const thread = base.options.thread as Record<string, unknown>;
      const facts = thread.recent_facts as Record<string, unknown>;
      cases.push({
        name: `PR6／chat／${mode}／${name}`,
        options: {
          ...base.options,
          thread: {
            ...thread,
            temperature_score: 70,
            familiarity_score: 55,
            recent_facts: {
              ...facts,
              replyStyle: {
                ...(facts.replyStyle as Record<string, unknown>),
                priorDecline: false,
              },
            },
          },
          deepSeekReplies: [CHAT_REPLIES["一般"], classifier],
        },
        body: {
          ...(base.body as Record<string, unknown>),
          turns,
          ...(mode === "standard"
            ? {}
            : { temperatureScore: 70, familiarityScore: 55 }),
        },
        // 一般模式沒有分數，一個位元都不動。
        // 新手：分數打折（Response、落帳、紀錄）。
        // Game：熟悉度另外打折，Response 一定變；她讀到的「他現在的狀態」照 PR 1 也變。
        changes: mode === "standard"
          ? []
          : mode === "beginner"
          ? ["response", "rpc", "telemetry"]
          : ["messages", "response", "rpc", "telemetry"],
      });
    }
  }
  return cases;
}

interface ObservableDigest {
  readonly messages: string;
  readonly response: string;
  readonly rpc: string;
  readonly telemetry: string;
}

/** golden 表存成一行 `messages|response|rpc|telemetry`；比對時拆開才看得出哪一面漂。 */
function parseGolden(name: string): ObservableDigest {
  const raw = AGENCY_FLAG_OFF_GOLDEN.get(name);
  assert(raw, `golden 缺少案例：${name}`);
  const [messages, response, rpc, telemetry] = raw.split("|");
  return { messages, response, rpc, telemetry };
}

/**
 * 跑一個 case，回傳四個可觀測面各自的雜湊。
 *
 * `console.log`／`console.warn` 在 handler 回傳後才會被背景工作（ai_logs
 * 寫入等）補印，所以攔截視窗要一路撐到 `waitUntil` 的 promise 全部落地，
 * 不然下一個 case 會撿到上一個 case 的尾巴。
 */
/**
 * 側通道：`observableDigest` 把這一輪 telemetry 出現過的牆鐘欄位名收進來。
 * digest 只比欄位**形狀**（值被 scrub 成 0），所以「這些 key 真的存在」必須
 * 另外斷言，不然「一個 duration 欄位都沒印」跟「印了但值不同」在 golden 上
 * 長得一模一樣（Codex round-1 新項 U）。
 */
interface RunProbe {
  durationKeys: string[];
  /** Codex R1 P3：telemetry 原始行（要逐行比 key 集合，不只比 digest）。 */
  lines?: string[];
  /**
   * 小失誤補得快：計分開著時，有分數的 chat 會多讀一次待補（`get_practice_heat_refill`）。
   * 這裡另外算一份「拿掉那一次讀取」的 RPC 雜湊，讓開著的案例能照樣跟基準比其餘每一筆；
   * `rpc` 那一面不過濾，關著時多打一次照樣會被 golden 抓到。
   */
  rpcWithoutRefillRead?: string;
  refillReads?: number;
  /**
   * 那一次讀不到時多印的一行警告（`practice_heat_refill_read_failed`）：拿掉那一行之後的
   * telemetry 雜湊，與那一行出現的次數。`telemetry` 那一面同樣不過濾。
   */
  telemetryWithoutRefillReadWarning?: string;
  refillReadWarnings?: number;
}

const REFILL_READ_RPC = "get_practice_heat_refill";
const REFILL_READ_WARNING = "practice_heat_refill_read_failed";

const DURATION_KEY_RE = /"(\w*(?:Duration|Latency|Elapsed|Wait))Ms":/g;

async function observableDigest(
  c: EquivalenceCase,
  agencyEnv: string | undefined,
  user?: { id: string; email?: string | null },
  probe?: RunProbe,
  routingEnv?: string,
  standardClassifierEnv?: string,
  sessionEndEnv?: string,
  photoMemoryFixEnv?: string,
  partnerInviteConsistencyEnv?: string,
  selfConsistencyEnv?: string,
  heatScoringEnv?: string,
  heatResponseEnv?: string,
): Promise<ObservableDigest> {
  const fake = makeFake({
    ...c.options,
    ...(user ? { user } : {}),
    // telemetry 有 `attemptDurationMs`／`totalDurationMs` 這種牆鐘欄位；
    // 不釘住單調時鐘的話 digest 每跑一次都不一樣。固定成常數 0＝所有 duration
    // 都是 0，deadline 也永遠不會到。
    monotonicNowValues: [0],
    env: {
      ...c.options.env,
      ...(agencyEnv === undefined ? {} : { [AGENCY_ENV]: agencyEnv }),
      ...(routingEnv === undefined ? {} : { [ROUTING_ENV]: routingEnv }),
      ...(standardClassifierEnv === undefined
        ? {}
        : { [STANDARD_CLASSIFIER_ENV]: standardClassifierEnv }),
      ...(sessionEndEnv === undefined
        ? {}
        : { [SESSION_END_ENV]: sessionEndEnv }),
      ...(photoMemoryFixEnv === undefined
        ? {}
        : { [PHOTO_MEMORY_FIX_ENV]: photoMemoryFixEnv }),
      ...(partnerInviteConsistencyEnv === undefined
        ? {}
        : { [PARTNER_INVITE_CONSISTENCY_ENV]: partnerInviteConsistencyEnv }),
      ...(selfConsistencyEnv === undefined
        ? {}
        : { [SELF_CONSISTENCY_ENV]: selfConsistencyEnv }),
      ...(heatScoringEnv === undefined
        ? {}
        : { [HEAT_SCORING_ENV]: heatScoringEnv }),
      ...(heatResponseEnv === undefined
        ? {}
        : { [HEAT_RESPONSE_ENV]: heatResponseEnv }),
    },
  });
  const lines: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const capture = (...args: unknown[]) => {
    lines.push(
      args.map((a) => typeof a === "string" ? a : String(a)).join(" "),
    );
  };
  let response: Response;
  try {
    console.log = capture;
    console.warn = capture;
    response = await fake.handler(makeRequest(c.body));
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  const headers = [...response.headers.entries()].sort().map(([k, v]) =>
    `${k}:${v}`
  ).join("\n");
  const bodyBytes = legacyDeepSeekModelId(
    new Uint8Array(await response.arrayBuffer()),
  );
  // Codex round-1（新項）U：`statusText` 也進 digest。handler 一路都用
  // `new Response(body, { status })`，Deno 不會自動補預設字串，所以現況每一個
  // 案例的 statusText 都是空字串——空字串一律不寫進 head，既有 golden 因此
  // **逐位元組不變**，而任何一天有人開始送自訂 statusText 就會被抓到。
  const statusText = response.statusText === ""
    ? ""
    : ` ${response.statusText}`;
  const head = new TextEncoder().encode(
    `${response.status}${statusText}\n${headers}\n\n`,
  );
  const raw = new Uint8Array(head.length + bodyBytes.length);
  raw.set(head, 0);
  raw.set(bodyBytes, head.length);
  const text = lines.join("\n");
  if (probe) {
    probe.refillReads = fake.state.rpcCalls.filter((call) =>
      call.fn === REFILL_READ_RPC
    ).length;
    probe.rpcWithoutRefillRead = await digest(
      JSON.stringify(
        fake.state.rpcCalls.filter((call) => call.fn !== REFILL_READ_RPC).map(
          (call) => ({ fn: call.fn, params: call.params }),
        ),
      ),
    );
    probe.refillReadWarnings = lines.filter((line) =>
      line.includes(REFILL_READ_WARNING)
    ).length;
    probe.telemetryWithoutRefillReadWarning = await digest(
      scrubWallClock(
        lines.filter((line) => !line.includes(REFILL_READ_WARNING)).join("\n"),
      ),
    );
    probe.lines = lines.slice();
    probe.durationKeys = [
      ...new Set([...text.matchAll(DURATION_KEY_RE)].map((m) => m[1])),
    ].sort();
  }
  return {
    messages: await digest(
      JSON.stringify([
        fake.state.deepSeekCalls.map((call) => call.messages),
        fake.state.claudeCalls.map((call) => call.messages),
      ]),
    ),
    response: await digest(raw),
    rpc: await digest(
      JSON.stringify(
        fake.state.rpcCalls.map((call) => ({
          fn: call.fn,
          params: call.params,
        })),
      ),
    ),
    telemetry: await digest(scrubWallClock(text)),
  };
}

/**
 * telemetry 裡的牆鐘欄位（`attemptDurationMs`／`totalDurationMs`…）每跑一次都
 * 不一樣，而且不是全部都走得到注入的 `monotonicNow`。把**值**歸零、**key 留著**
 * ——多一個或少一個 duration 欄位仍然會被 golden 抓到，只有數字本身不比。
 */
function scrubWallClock(text: string): string {
  return text.replace(
    /"(\w*(?:Duration|Latency|Elapsed|Wait))Ms":\s*-?\d+(?:\.\d+)?/g,
    '"$1Ms":0',
  );
}

function digestLine(d: ObservableDigest): string {
  return [d.messages, d.response, d.rpc, d.telemetry].join("|");
}

// ── golden（在 7f1d6d6c 上由本檔 printer 印出；見檔頭程序）──────────────
const AGENCY_FLAG_OFF_GOLDEN = new Map<string, string>([
  [
    "chat／standard／style關／無thread／分類器合法／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器合法／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器合法／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器未知心情／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器未知心情／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器未知心情／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器非JSON／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器非JSON／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／無thread／分類器非JSON／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器合法／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器合法／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器合法／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器未知心情／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器未知心情／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器未知心情／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器非JSON／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器非JSON／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有style狀態／分類器非JSON／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器合法／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器合法／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器合法／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器未知心情／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器未知心情／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器未知心情／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器非JSON／回覆一般",
    "94d7d22154e37bcf|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器非JSON／回覆重複同一個詞",
    "94d7d22154e37bcf|ac22540ca79bb4f1|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／standard／style關／有agency與未知key／分類器非JSON／回覆括號旁白",
    "94d7d22154e37bcf|89b8cbf201db1169|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "hint／standard／style關",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
  ],
  [
    "debrief／standard／style關",
    "67a9c62571db3731|4d813cf67931a647|e4208f69770442ed|e8fb9caa2994abea",
  ],
  [
    "chat／standard／style開／無thread／分類器合法／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／無thread／分類器合法／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／無thread／分類器合法／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／無thread／分類器未知心情／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／無thread／分類器未知心情／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／無thread／分類器未知心情／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／無thread／分類器非JSON／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／無thread／分類器非JSON／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／無thread／分類器非JSON／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／有style狀態／分類器合法／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有style狀態／分類器合法／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有style狀態／分類器合法／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／有style狀態／分類器未知心情／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有style狀態／分類器未知心情／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有style狀態／分類器未知心情／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／有style狀態／分類器非JSON／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有style狀態／分類器非JSON／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有style狀態／分類器非JSON／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器合法／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器合法／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器合法／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器未知心情／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器未知心情／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器未知心情／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器非JSON／回覆一般",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器非JSON／回覆重複同一個詞",
    "45a94b58c3bfa1ea|ac22540ca79bb4f1|942147acce9b12da|5b42bdc113f9d18d",
  ],
  [
    "chat／standard／style開／有agency與未知key／分類器非JSON／回覆括號旁白",
    "45a94b58c3bfa1ea|444e4e27dafce2e0|942147acce9b12da|4c05210255ff0691",
  ],
  [
    "hint／standard／style開",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
  ],
  [
    "debrief／standard／style開",
    "056837f48f5e6d30|4d813cf67931a647|e4208f69770442ed|9a30a3c1290c74ad",
  ],
  [
    "chat／beginner／style關／無thread／分類器合法／回覆一般",
    "bc854e8fb301208f|40607d6481b9863d|09c051cca196ddf7|0add0a29bc5866f6",
  ],
  [
    "chat／beginner／style關／無thread／分類器合法／回覆重複同一個詞",
    "3affdfbf7c7eae33|cc1a6ff91c109fc7|09c051cca196ddf7|0add0a29bc5866f6",
  ],
  [
    "chat／beginner／style關／無thread／分類器合法／回覆括號旁白",
    "5551f901de05b392|43a4c47dd5092a4e|09c051cca196ddf7|0add0a29bc5866f6",
  ],
  [
    "chat／beginner／style關／無thread／分類器未知心情／回覆一般",
    "bc854e8fb301208f|771738033fc40fc9|f718717ccd430dbb|b2b5b24b56f9050b",
  ],
  [
    "chat／beginner／style關／無thread／分類器未知心情／回覆重複同一個詞",
    "3affdfbf7c7eae33|c740fbbcf3075a76|f718717ccd430dbb|b2b5b24b56f9050b",
  ],
  [
    "chat／beginner／style關／無thread／分類器未知心情／回覆括號旁白",
    "5551f901de05b392|8d3b95566cc02221|f718717ccd430dbb|b2b5b24b56f9050b",
  ],
  [
    "chat／beginner／style關／無thread／分類器非JSON／回覆一般",
    "bc854e8fb301208f|771738033fc40fc9|f718717ccd430dbb|c520bd4d3ca5c31f",
  ],
  [
    "chat／beginner／style關／無thread／分類器非JSON／回覆重複同一個詞",
    "3affdfbf7c7eae33|c740fbbcf3075a76|f718717ccd430dbb|c520bd4d3ca5c31f",
  ],
  [
    "chat／beginner／style關／無thread／分類器非JSON／回覆括號旁白",
    "5551f901de05b392|8d3b95566cc02221|f718717ccd430dbb|c520bd4d3ca5c31f",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器合法／回覆一般",
    "bc854e8fb301208f|40607d6481b9863d|dcbcb65fd81efe3e|f5cdab745be1d085",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器合法／回覆重複同一個詞",
    "3affdfbf7c7eae33|cc1a6ff91c109fc7|dcbcb65fd81efe3e|f5cdab745be1d085",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器合法／回覆括號旁白",
    "5551f901de05b392|43a4c47dd5092a4e|dcbcb65fd81efe3e|f5cdab745be1d085",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器未知心情／回覆一般",
    "bc854e8fb301208f|771738033fc40fc9|c47d6bd61d2a942d|8c1c337de8ef32fe",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器未知心情／回覆重複同一個詞",
    "3affdfbf7c7eae33|c740fbbcf3075a76|c47d6bd61d2a942d|8c1c337de8ef32fe",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器未知心情／回覆括號旁白",
    "5551f901de05b392|8d3b95566cc02221|c47d6bd61d2a942d|8c1c337de8ef32fe",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器非JSON／回覆一般",
    "bc854e8fb301208f|771738033fc40fc9|c47d6bd61d2a942d|f8155bc8b12262c4",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器非JSON／回覆重複同一個詞",
    "3affdfbf7c7eae33|c740fbbcf3075a76|c47d6bd61d2a942d|f8155bc8b12262c4",
  ],
  [
    "chat／beginner／style關／有style狀態／分類器非JSON／回覆括號旁白",
    "5551f901de05b392|8d3b95566cc02221|c47d6bd61d2a942d|f8155bc8b12262c4",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器合法／回覆一般",
    "bc854e8fb301208f|40607d6481b9863d|09c051cca196ddf7|f5cdab745be1d085",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器合法／回覆重複同一個詞",
    "3affdfbf7c7eae33|cc1a6ff91c109fc7|09c051cca196ddf7|f5cdab745be1d085",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器合法／回覆括號旁白",
    "5551f901de05b392|43a4c47dd5092a4e|09c051cca196ddf7|f5cdab745be1d085",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器未知心情／回覆一般",
    "bc854e8fb301208f|771738033fc40fc9|f718717ccd430dbb|8c1c337de8ef32fe",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器未知心情／回覆重複同一個詞",
    "3affdfbf7c7eae33|c740fbbcf3075a76|f718717ccd430dbb|8c1c337de8ef32fe",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器未知心情／回覆括號旁白",
    "5551f901de05b392|8d3b95566cc02221|f718717ccd430dbb|8c1c337de8ef32fe",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器非JSON／回覆一般",
    "bc854e8fb301208f|771738033fc40fc9|f718717ccd430dbb|f8155bc8b12262c4",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器非JSON／回覆重複同一個詞",
    "3affdfbf7c7eae33|c740fbbcf3075a76|f718717ccd430dbb|f8155bc8b12262c4",
  ],
  [
    "chat／beginner／style關／有agency與未知key／分類器非JSON／回覆括號旁白",
    "5551f901de05b392|8d3b95566cc02221|f718717ccd430dbb|f8155bc8b12262c4",
  ],
  [
    "hint／beginner／style關",
    "b959a8c389bdae42|d964e260a498d58b|af3645bfecbe6a8f|58f4687027daa662",
  ],
  [
    "debrief／beginner／style關",
    "64f1fdab27773b23|4d813cf67931a647|d4c5e22bdcc3d87f|2020dd9d94879df1",
  ],
  [
    "chat／beginner／style開／無thread／分類器合法／回覆一般",
    "44f1279934446992|40607d6481b9863d|34ea2bc77d7e7356|26268d3856ade44b",
  ],
  [
    "chat／beginner／style開／無thread／分類器合法／回覆重複同一個詞",
    "265d17ad333c46d3|cc1a6ff91c109fc7|34ea2bc77d7e7356|26268d3856ade44b",
  ],
  [
    "chat／beginner／style開／無thread／分類器合法／回覆括號旁白",
    "44f1279934446992|40607d6481b9863d|34ea2bc77d7e7356|b1bdbe640548d873",
  ],
  [
    "chat／beginner／style開／無thread／分類器未知心情／回覆一般",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|f15c5977327618dd",
  ],
  [
    "chat／beginner／style開／無thread／分類器未知心情／回覆重複同一個詞",
    "265d17ad333c46d3|c740fbbcf3075a76|44ef31491b15f391|f15c5977327618dd",
  ],
  [
    "chat／beginner／style開／無thread／分類器未知心情／回覆括號旁白",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|da713e51175ed2c1",
  ],
  [
    "chat／beginner／style開／無thread／分類器非JSON／回覆一般",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|eae697222dd4df9a",
  ],
  [
    "chat／beginner／style開／無thread／分類器非JSON／回覆重複同一個詞",
    "265d17ad333c46d3|c740fbbcf3075a76|44ef31491b15f391|eae697222dd4df9a",
  ],
  [
    "chat／beginner／style開／無thread／分類器非JSON／回覆括號旁白",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|a446c88fd277862b",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器合法／回覆一般",
    "44f1279934446992|40607d6481b9863d|377707428ee52024|6b3dd427aab50255",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器合法／回覆重複同一個詞",
    "265d17ad333c46d3|cc1a6ff91c109fc7|377707428ee52024|6b3dd427aab50255",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器合法／回覆括號旁白",
    "44f1279934446992|40607d6481b9863d|377707428ee52024|d17c70c47e86f7d9",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器未知心情／回覆一般",
    "44f1279934446992|771738033fc40fc9|1a257feadb5d897d|f569a37e6ef0394c",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器未知心情／回覆重複同一個詞",
    "265d17ad333c46d3|c740fbbcf3075a76|1a257feadb5d897d|f569a37e6ef0394c",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器未知心情／回覆括號旁白",
    "44f1279934446992|771738033fc40fc9|1a257feadb5d897d|2cb662cbc363aaa6",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器非JSON／回覆一般",
    "44f1279934446992|771738033fc40fc9|1a257feadb5d897d|df509df5d6984318",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器非JSON／回覆重複同一個詞",
    "265d17ad333c46d3|c740fbbcf3075a76|1a257feadb5d897d|df509df5d6984318",
  ],
  [
    "chat／beginner／style開／有style狀態／分類器非JSON／回覆括號旁白",
    "44f1279934446992|771738033fc40fc9|1a257feadb5d897d|d082ce40b6203e2e",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器合法／回覆一般",
    "44f1279934446992|40607d6481b9863d|34ea2bc77d7e7356|6b3dd427aab50255",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器合法／回覆重複同一個詞",
    "265d17ad333c46d3|cc1a6ff91c109fc7|34ea2bc77d7e7356|6b3dd427aab50255",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器合法／回覆括號旁白",
    "44f1279934446992|40607d6481b9863d|34ea2bc77d7e7356|d17c70c47e86f7d9",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器未知心情／回覆一般",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|f569a37e6ef0394c",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器未知心情／回覆重複同一個詞",
    "265d17ad333c46d3|c740fbbcf3075a76|44ef31491b15f391|f569a37e6ef0394c",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器未知心情／回覆括號旁白",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|2cb662cbc363aaa6",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器非JSON／回覆一般",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|df509df5d6984318",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器非JSON／回覆重複同一個詞",
    "265d17ad333c46d3|c740fbbcf3075a76|44ef31491b15f391|df509df5d6984318",
  ],
  [
    "chat／beginner／style開／有agency與未知key／分類器非JSON／回覆括號旁白",
    "44f1279934446992|771738033fc40fc9|44ef31491b15f391|d082ce40b6203e2e",
  ],
  [
    "hint／beginner／style開",
    "137bcb4c317eeecc|d964e260a498d58b|af3645bfecbe6a8f|d7257733971a8f4d",
  ],
  [
    "debrief／beginner／style開",
    "f5112573caa4200b|4d813cf67931a647|d4c5e22bdcc3d87f|11252896cd7dd7da",
  ],
  [
    "chat／game／style關／無thread／分類器合法／回覆一般",
    "bb7c82dfb7ef80eb|71c3ea675347f481|d7ea9dd154dbe86f|db72e31eea1d7ed5",
  ],
  [
    "chat／game／style關／無thread／分類器合法／回覆重複同一個詞",
    "59deab1f4d36fd40|453a8fccf0d76e60|d7ea9dd154dbe86f|db72e31eea1d7ed5",
  ],
  [
    "chat／game／style關／無thread／分類器合法／回覆括號旁白",
    "97743f2ce28c2755|40b3b798c6599ee8|d7ea9dd154dbe86f|db72e31eea1d7ed5",
  ],
  [
    "chat／game／style關／無thread／分類器未知心情／回覆一般",
    "bb7c82dfb7ef80eb|771738033fc40fc9|6aa4900cc0dc3d45|371bb8104d153d86",
  ],
  [
    "chat／game／style關／無thread／分類器未知心情／回覆重複同一個詞",
    "59deab1f4d36fd40|c740fbbcf3075a76|6aa4900cc0dc3d45|371bb8104d153d86",
  ],
  [
    "chat／game／style關／無thread／分類器未知心情／回覆括號旁白",
    "97743f2ce28c2755|8d3b95566cc02221|6aa4900cc0dc3d45|371bb8104d153d86",
  ],
  [
    "chat／game／style關／無thread／分類器非JSON／回覆一般",
    "bb7c82dfb7ef80eb|771738033fc40fc9|6aa4900cc0dc3d45|aeb3dea7d53e4aec",
  ],
  [
    "chat／game／style關／無thread／分類器非JSON／回覆重複同一個詞",
    "59deab1f4d36fd40|c740fbbcf3075a76|6aa4900cc0dc3d45|aeb3dea7d53e4aec",
  ],
  [
    "chat／game／style關／無thread／分類器非JSON／回覆括號旁白",
    "97743f2ce28c2755|8d3b95566cc02221|6aa4900cc0dc3d45|aeb3dea7d53e4aec",
  ],
  [
    "chat／game／style關／有style狀態／分類器合法／回覆一般",
    "bb7c82dfb7ef80eb|71c3ea675347f481|473525537c0f2426|fe41e8992e85d8e6",
  ],
  [
    "chat／game／style關／有style狀態／分類器合法／回覆重複同一個詞",
    "59deab1f4d36fd40|453a8fccf0d76e60|473525537c0f2426|fe41e8992e85d8e6",
  ],
  [
    "chat／game／style關／有style狀態／分類器合法／回覆括號旁白",
    "97743f2ce28c2755|40b3b798c6599ee8|473525537c0f2426|fe41e8992e85d8e6",
  ],
  [
    "chat／game／style關／有style狀態／分類器未知心情／回覆一般",
    "bb7c82dfb7ef80eb|771738033fc40fc9|812445e4061ea2f1|a055272a99832a2e",
  ],
  [
    "chat／game／style關／有style狀態／分類器未知心情／回覆重複同一個詞",
    "59deab1f4d36fd40|c740fbbcf3075a76|812445e4061ea2f1|a055272a99832a2e",
  ],
  [
    "chat／game／style關／有style狀態／分類器未知心情／回覆括號旁白",
    "97743f2ce28c2755|8d3b95566cc02221|812445e4061ea2f1|a055272a99832a2e",
  ],
  [
    "chat／game／style關／有style狀態／分類器非JSON／回覆一般",
    "bb7c82dfb7ef80eb|771738033fc40fc9|812445e4061ea2f1|3202e037bb128a85",
  ],
  [
    "chat／game／style關／有style狀態／分類器非JSON／回覆重複同一個詞",
    "59deab1f4d36fd40|c740fbbcf3075a76|812445e4061ea2f1|3202e037bb128a85",
  ],
  [
    "chat／game／style關／有style狀態／分類器非JSON／回覆括號旁白",
    "97743f2ce28c2755|8d3b95566cc02221|812445e4061ea2f1|3202e037bb128a85",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器合法／回覆一般",
    "bb7c82dfb7ef80eb|71c3ea675347f481|d7ea9dd154dbe86f|fe41e8992e85d8e6",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器合法／回覆重複同一個詞",
    "59deab1f4d36fd40|453a8fccf0d76e60|d7ea9dd154dbe86f|fe41e8992e85d8e6",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器合法／回覆括號旁白",
    "97743f2ce28c2755|40b3b798c6599ee8|d7ea9dd154dbe86f|fe41e8992e85d8e6",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器未知心情／回覆一般",
    "bb7c82dfb7ef80eb|771738033fc40fc9|6aa4900cc0dc3d45|a055272a99832a2e",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器未知心情／回覆重複同一個詞",
    "59deab1f4d36fd40|c740fbbcf3075a76|6aa4900cc0dc3d45|a055272a99832a2e",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器未知心情／回覆括號旁白",
    "97743f2ce28c2755|8d3b95566cc02221|6aa4900cc0dc3d45|a055272a99832a2e",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器非JSON／回覆一般",
    "bb7c82dfb7ef80eb|771738033fc40fc9|6aa4900cc0dc3d45|3202e037bb128a85",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器非JSON／回覆重複同一個詞",
    "59deab1f4d36fd40|c740fbbcf3075a76|6aa4900cc0dc3d45|3202e037bb128a85",
  ],
  [
    "chat／game／style關／有agency與未知key／分類器非JSON／回覆括號旁白",
    "97743f2ce28c2755|8d3b95566cc02221|6aa4900cc0dc3d45|3202e037bb128a85",
  ],
  [
    "hint／game／style關",
    "94594a449edf11b2|6e3fab2b0dd43d2d|af3645bfecbe6a8f|5b921f0e04d43bfb",
  ],
  [
    "debrief／game／style關",
    "ac726a2d849e4f1b|2f97a095d1d75e7a|b7fe848d8efa0772|17099d71dca8f63f",
  ],
  [
    "chat／game／style開／無thread／分類器合法／回覆一般",
    "e8658e0d81482a30|71c3ea675347f481|c7d46592c69c7bda|a83cc8c69abaa18c",
  ],
  [
    "chat／game／style開／無thread／分類器合法／回覆重複同一個詞",
    "a98199814409ad9e|453a8fccf0d76e60|c7d46592c69c7bda|a83cc8c69abaa18c",
  ],
  [
    "chat／game／style開／無thread／分類器合法／回覆括號旁白",
    "e8658e0d81482a30|71c3ea675347f481|c7d46592c69c7bda|02a9475700219a28",
  ],
  [
    "chat／game／style開／無thread／分類器未知心情／回覆一般",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|b62df2b16af14042",
  ],
  [
    "chat／game／style開／無thread／分類器未知心情／回覆重複同一個詞",
    "a98199814409ad9e|c740fbbcf3075a76|5fd5c4dc4dbcc960|b62df2b16af14042",
  ],
  [
    "chat／game／style開／無thread／分類器未知心情／回覆括號旁白",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|b8ba8dc6af4ff91e",
  ],
  [
    "chat／game／style開／無thread／分類器非JSON／回覆一般",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|0ded2e617dac5af4",
  ],
  [
    "chat／game／style開／無thread／分類器非JSON／回覆重複同一個詞",
    "a98199814409ad9e|c740fbbcf3075a76|5fd5c4dc4dbcc960|0ded2e617dac5af4",
  ],
  [
    "chat／game／style開／無thread／分類器非JSON／回覆括號旁白",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|99d0b1ea6f4c23a8",
  ],
  [
    "chat／game／style開／有style狀態／分類器合法／回覆一般",
    "e8658e0d81482a30|71c3ea675347f481|3c741abd428d85ef|92920290660c59ec",
  ],
  [
    "chat／game／style開／有style狀態／分類器合法／回覆重複同一個詞",
    "a98199814409ad9e|453a8fccf0d76e60|3c741abd428d85ef|92920290660c59ec",
  ],
  [
    "chat／game／style開／有style狀態／分類器合法／回覆括號旁白",
    "e8658e0d81482a30|71c3ea675347f481|3c741abd428d85ef|23e5450f8a7564ce",
  ],
  [
    "chat／game／style開／有style狀態／分類器未知心情／回覆一般",
    "e8658e0d81482a30|771738033fc40fc9|3252807dc04fd05b|a173a21e84fa78aa",
  ],
  [
    "chat／game／style開／有style狀態／分類器未知心情／回覆重複同一個詞",
    "a98199814409ad9e|c740fbbcf3075a76|3252807dc04fd05b|a173a21e84fa78aa",
  ],
  [
    "chat／game／style開／有style狀態／分類器未知心情／回覆括號旁白",
    "e8658e0d81482a30|771738033fc40fc9|3252807dc04fd05b|7e5f01489f94e9fe",
  ],
  [
    "chat／game／style開／有style狀態／分類器非JSON／回覆一般",
    "e8658e0d81482a30|771738033fc40fc9|3252807dc04fd05b|ce034828f3a3de4e",
  ],
  [
    "chat／game／style開／有style狀態／分類器非JSON／回覆重複同一個詞",
    "a98199814409ad9e|c740fbbcf3075a76|3252807dc04fd05b|ce034828f3a3de4e",
  ],
  [
    "chat／game／style開／有style狀態／分類器非JSON／回覆括號旁白",
    "e8658e0d81482a30|771738033fc40fc9|3252807dc04fd05b|8e2cf234872ca81d",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器合法／回覆一般",
    "e8658e0d81482a30|71c3ea675347f481|c7d46592c69c7bda|92920290660c59ec",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器合法／回覆重複同一個詞",
    "a98199814409ad9e|453a8fccf0d76e60|c7d46592c69c7bda|92920290660c59ec",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器合法／回覆括號旁白",
    "e8658e0d81482a30|71c3ea675347f481|c7d46592c69c7bda|23e5450f8a7564ce",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器未知心情／回覆一般",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|a173a21e84fa78aa",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器未知心情／回覆重複同一個詞",
    "a98199814409ad9e|c740fbbcf3075a76|5fd5c4dc4dbcc960|a173a21e84fa78aa",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器未知心情／回覆括號旁白",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|7e5f01489f94e9fe",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器非JSON／回覆一般",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|ce034828f3a3de4e",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器非JSON／回覆重複同一個詞",
    "a98199814409ad9e|c740fbbcf3075a76|5fd5c4dc4dbcc960|ce034828f3a3de4e",
  ],
  [
    "chat／game／style開／有agency與未知key／分類器非JSON／回覆括號旁白",
    "e8658e0d81482a30|771738033fc40fc9|5fd5c4dc4dbcc960|8e2cf234872ca81d",
  ],
  [
    "hint／game／style開",
    "457d9f49ff6b4ff0|6e3fab2b0dd43d2d|af3645bfecbe6a8f|b7d92dbf94687c04",
  ],
  [
    "debrief／game／style開",
    "3a21ee7bbda8c99e|2f97a095d1d75e7a|b7fe848d8efa0772|113f54c3dff63b92",
  ],
  [
    "chat／standard／貼文非空",
    "1fea8fdaf537efa6|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
  ],
  [
    "chat／beginner／貼文非空",
    "2855228b84af9dd9|40607d6481b9863d|dcbcb65fd81efe3e|f5cdab745be1d085",
  ],
  [
    "hint／beginner／prefetch",
    "b959a8c389bdae42|464c81fdd6e63728|977cd06362f719d8|4d18d7014bfa97aa",
  ],
  [
    "draw_status",
    "643d5437104296e2|865b9235618ce51f|196b76be3428d185|e3b0c44298fc1c14",
  ],
  [
    "錯誤路徑／配額 RPC 失敗→4xx",
    "643d5437104296e2|bb8e10a14b94897f|ca158647bff92ea8|0fd66168cb4c5218",
  ],
]);

// ── printer：`AGENCY_EQUIV_PRINT_GOLDEN=1` 時印出可貼回的 TS 常數 ─────────
const PRINT_GOLDEN = Deno.env.get("AGENCY_EQUIV_PRINT_GOLDEN") === "1";

Deno.test({
  name:
    "agency flag-off 等價 harness：印出 golden（只在 AGENCY_EQUIV_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of equivalenceCases()) {
      rows.push(
        `  [${JSON.stringify(c.name)}, ${
          JSON.stringify(digestLine(await observableDigest(c, undefined)))
        }],`,
      );
    }
    console.log(`\n[\n${rows.join("\n")}\n]\n`);
  },
});

Deno.test({
  name:
    "agency 旗標未設／off／shadow：messages、Response bytes、完整 RPC params、telemetry 全部逐位元組等於 7f1d6d6c golden",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const cases = equivalenceCases();
    assertEquals(
      new Set(cases.map((c) => c.name)).size,
      cases.length,
      "case 名稱必須唯一",
    );
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...AGENCY_FLAG_OFF_GOLDEN.keys()].sort(),
      "golden 的案例集合與矩陣不一致（新增／刪除案例要重跑 printer）",
    );
    for (const c of cases) {
      const expected = parseGolden(c.name);
      // 未設／off／亂填（＝`agencyModeFor` 一律解析成 off）：四面全等。
      for (const env of [undefined, "off", "亂填"]) {
        assertEquals(
          await observableDigest(c, env),
          expected,
          `${c.name} / env=${env}`,
        );
      }
      // shadow 的契約是「只多記 telemetry，不動任何對外行為」，所以
      // messages／Response bytes／RPC params 三面必須全等，telemetry 是它
      // **唯一**被允許不同的地方（下一條測試會反過來要求它真的不同）。
      const shadow = await observableDigest(c, "shadow");
      assertEquals(
        {
          messages: shadow.messages,
          response: shadow.response,
          rpc: shadow.rpc,
        },
        {
          messages: expected.messages,
          response: expected.response,
          rpc: expected.rpc,
        },
        `${c.name} / env=shadow（telemetry 以外三面必須全等）`,
      );
    }
  },
});

Deno.test({
  name:
    "agency 旗標 test：一般帳號等於 golden，測試帳號必須真的不一樣（非空洞檢查）",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    for (const c of equivalenceCases()) {
      assertEquals(
        await observableDigest(c, "test"),
        parseGolden(c.name),
        c.name,
      );
    }
  },
});

Deno.test({
  name: "agency shadow：telemetry 必須真的多記東西（不然 shadow 模式是空的）",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const chatCases = equivalenceCases().filter((c) =>
      c.name.startsWith("chat／")
    );
    for (const c of chatCases) {
      const shadow = await observableDigest(c, "shadow");
      assert(
        shadow.telemetry !== parseGolden(c.name).telemetry,
        `${c.name}：shadow 的 telemetry 必須與 flag-off golden 不同`,
      );
    }
  },
});

Deno.test({
  name:
    "非空洞檢查：旗標 true／test＋測試帳號時，chat 案例的可觀測面必須與 golden 不同",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // Phase 4.1 之前 hint／debrief 不讀 agency 旗標，本來就該相同；4.1 之後
    // 兩者都吃結構化教練證據，所以它們的「必須不同」另外一支測試釘住（下面
    // 那支列出確切會變的案例名單，因為有些 hint／debrief 案例根本走不到
    // Claude——hint 是 beginner 專用，standard 會在 403 就返回）。
    const chatCases = equivalenceCases().filter((c) =>
      c.name.startsWith("chat／")
    );
    for (const c of chatCases) {
      const expected = digestLine(parseGolden(c.name));
      const on = digestLine(await observableDigest(c, "true"));
      assert(
        on !== expected,
        `${c.name}：旗標開時必須與 flag-off golden 不同（不然 harness 是空洞的）`,
      );
      // `test` 對測試帳號＝`on`：兩條路徑必須逐位元組同一個結果。
      assertEquals(
        await observableDigest(c, "test", TEST_ACCOUNT),
        await observableDigest(c, "true", TEST_ACCOUNT),
        `${c.name}：test＋測試帳號應與 true 同路徑`,
      );
    }
  },
});

Deno.test({
  name:
    "牆鐘欄位只 scrub 值不 scrub key：duration 欄位真的存在，而且旗標不改變它們（Codex R1 新項 U）",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // `scrubWallClock()` 把值歸零、key 留著，所以 golden 驗的是**欄位形狀**。
    // 「key 一個都沒印」跟「印了但值不同」在 digest 上長得一樣，因此「這些 key
    // 真的存在」必須另外斷言。實測只有真的走到 Claude 的 hint／debrief 會印
    // `attemptDurationMs`／`totalDurationMs`；chat 與被配額擋掉的案例一個都不印
    // （那也被 golden 釘住——哪天開始印，scrub 後的文字就會多出 key，digest 立刻變）。
    const union = new Set<string>();
    for (const c of equivalenceCases()) {
      let baseline: string | null = null;
      for (const env of [undefined, "off", "shadow", "true"]) {
        const probe: RunProbe = { durationKeys: [] };
        await observableDigest(c, env, undefined, probe);
        for (const key of probe.durationKeys) union.add(key);
        const joined = probe.durationKeys.join(",");
        if (baseline === null) baseline = joined;
        assertEquals(joined, baseline, `${c.name} / env=${env}`);
      }
    }
    // 至少有案例真的印出這兩個欄位，scrub 才不是在保護空集合。
    for (const key of ["attemptDuration", "totalDuration"]) {
      assert(union.has(key), `整個矩陣都沒有印出 "${key}Ms"，scrub 是死碼`);
    }
    // 新增的 prefetch 案例走 Claude，必須兩個都有。
    const prefetch = equivalenceCases().find((c) =>
      c.name === "hint／beginner／prefetch"
    )!;
    const probe: RunProbe = { durationKeys: [] };
    await observableDigest(prefetch, undefined, undefined, probe);
    assertEquals(probe.durationKeys, ["attemptDuration", "totalDuration"]);
  },
});

Deno.test({
  name:
    "Phase 4.1 非空洞檢查：旗標 true 時，真的走到 Claude 的 hint／debrief 案例 messages 必須與 golden 不同",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // hint 是 beginner／game 專用（standard 直接 403），debrief 三個模式都走
    // 得到；`hint／beginner／prefetch` 也走 Claude。走不到 Claude 的案例
    // （403 錯誤回應）旗標開關本來就不該有差別，這裡把兩邊都釘住：名單以外
    // 的 hint／debrief 案例必須**逐位元組相同**。
    // Codex R1 P2：舊版比的是**合成 digest**，而 on 一律會多一行
    // `conversationAgency` telemetry，所以就算 `agencyCoaching`／`agencyLedger`
    // 根本沒接進 builder，整體 digest 照樣會不同——測試名稱宣稱的事歸因不到
    // prompt。改成分欄比 `messages`（送進 Claude 的每一則訊息），telemetry 不
    // 參與判定。
    const changed: string[] = [];
    const sideCases = equivalenceCases().filter((c) =>
      !c.name.startsWith("chat／")
    );
    for (const c of sideCases) {
      const on = await observableDigest(c, "true");
      const golden = parseGolden(c.name);
      if (on.messages !== golden.messages) changed.push(c.name);
      // 名單外的案例（走不到 Claude 的 403）四面都必須不變；名單內的案例
      // Response 與 RPC 也不該因為 agency 而改變（只有 prompt 與 telemetry 會）。
      assertEquals(on.response, golden.response, `${c.name} / Response`);
      assertEquals(on.rpc, golden.rpc, `${c.name} / RPC`);
    }
    assertEquals(changed.sort(), PHASE41_CHANGED_SIDE_CASES.slice().sort());
  },
});

Deno.test({
  name:
    "Phase 4.4：PRACTICE_CHAT_MODEL_ROUTING 未設／off／亂填時四面等價；mixed 只多 telemetry 允許的 key，沒有 Anthropic key 就不換模型",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      // 認不得的值一律 off（`chatModelFor` fail-closed）：四面全等 golden。
      for (const routing of ["off", "亂填", "true"]) {
        assertEquals(
          await observableDigest(c, undefined, undefined, undefined, routing),
          expected,
          `${c.name} / routing=${routing}`,
        );
      }
      // `mixed` 但 agency 未設（＝off）：路由不可能生效，messages／Response／RPC
      // 三面必須全等；telemetry 是它唯一被允許不同的地方（多允許的那幾個 key，
      // 逐欄位比對見下一支測試）。
      const mixedOff = await observableDigest(
        c,
        undefined,
        undefined,
        undefined,
        "mixed",
      );
      assertEquals(
        {
          messages: mixedOff.messages,
          response: mixedOff.response,
          rpc: mixedOff.rpc,
        },
        {
          messages: expected.messages,
          response: expected.response,
          rpc: expected.rpc,
        },
        `${c.name} / routing=mixed（telemetry 以外三面必須全等）`,
      );
      // `mixed` ＋ agency on，但 fake 的 `CLAUDE_API_KEY` 是空字串（chat 案例沒有
      // `claudeReplies`）：沒有 key 就必須退回 DeepSeek，三面等於「agency on ＋
      // routing 未設」。真的換模型的正向案例在 `chat_model_routing_test.ts`。
      const agencyOn = await observableDigest(c, "true");
      const mixedOn = await observableDigest(
        c,
        "true",
        undefined,
        undefined,
        "mixed",
      );
      assertEquals(
        {
          messages: mixedOn.messages,
          response: mixedOn.response,
          rpc: mixedOn.rpc,
        },
        {
          messages: agencyOn.messages,
          response: agencyOn.response,
          rpc: agencyOn.rpc,
        },
        `${c.name} / routing=mixed＋agency=true（沒有 Anthropic key 就不換模型）`,
      );
    }
  },
});

/** routing=mixed 時 telemetry 唯一被允許多出來的 key（Codex R1 P3）。 */
const ROUTING_ALLOWED_KEYS = [
  "chatModel",
  "chatModelCalls",
  "chatModelFallback",
  "chatModelUsage",
];

Deno.test({
  name:
    "Phase 4.4（Codex R1 P3）：routing=mixed 的 telemetry 只多允許的 key——事件數／事件名／其餘欄位逐位元組相同，且真的多記東西",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const chatCases = equivalenceCases().filter((c) =>
      c.name.startsWith("chat／")
    );
    for (const c of chatCases) {
      const offProbe: RunProbe = { durationKeys: [] };
      const mixedProbe: RunProbe = { durationKeys: [] };
      const off = await observableDigest(c, undefined, undefined, offProbe);
      await observableDigest(c, undefined, undefined, mixedProbe, "mixed");
      // 這個 case 的 flag-off 執行本身已被上面的 golden 測試釘成 7f1d6d6c bytes，
      // 所以拿它當基準等同拿 golden 當基準（但比得到欄位，不只比雜湊）。
      assertEquals(off.telemetry, parseGolden(c.name).telemetry, c.name);
      const offLines = offProbe.lines ?? [];
      const mixedLines = mixedProbe.lines ?? [];
      assertEquals(mixedLines.length, offLines.length, `${c.name}：事件數`);
      const eventNames = (lines: string[]) =>
        lines.map((l) => (JSON.parse(l) as { event?: string }).event);
      assertEquals(
        eventNames(mixedLines),
        eventNames(offLines),
        `${c.name}：事件名與順序`,
      );
      let extra = 0;
      for (let i = 0; i < mixedLines.length; i++) {
        const mixedJson = JSON.parse(mixedLines[i]) as Record<string, unknown>;
        for (const key of ROUTING_ALLOWED_KEYS) {
          if (Object.hasOwn(mixedJson, key)) {
            delete mixedJson[key];
            extra++;
          }
        }
        // 刪掉允許的 key 之後，整行（含 key 順序）必須與 flag-off 那一行相同。
        assertEquals(
          scrubWallClock(JSON.stringify(mixedJson)),
          scrubWallClock(offLines[i]),
          `${c.name}：第 ${i + 1} 行除了允許的 key 之外必須逐位元組相同`,
        );
      }
      // 非空洞：真的多記了東西（chat 成功事件一定有 chatModel＋chatModelCalls）。
      assert(extra >= 2, `${c.name}：routing=mixed 沒有多記任何允許的 key`);
    }
  },
});

/** 攔一輪 handler 的 telemetry 行（不比 digest，要逐行比欄位）。 */
async function telemetryLinesOf(
  options: FakeOptions,
  body: unknown,
): Promise<string[]> {
  const fake = makeFake({ ...options, monotonicNowValues: [0] });
  const lines: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  try {
    console.log = (...args: unknown[]) =>
      lines.push(args.map((a) => String(a)).join(" "));
    console.warn = console.log;
    await fake.handler(makeRequest(body));
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  return lines;
}

Deno.test({
  name:
    "Phase 4.4（Codex R2 P1）：mixed 真的 fallback 的那一輪，telemetry 只多四個 key ＋ 一個 practice_chat_model_fallback 事件",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 兩邊唯一的差別只有 routing 旗標：agency 都開、Anthropic key 都在
    // （`claudeReplies` 有值 → fake 的 getEnv 才給 key）、DeepSeek 腳本相同。
    // mixed 那邊 Claude 回 500 → 當輪退回 DeepSeek，最終回覆與 baseline 相同。
    const base: FakeOptions = {
      ledger: ledger({ practice_mode: "beginner" }),
      deepSeekReplies: [
        "好啊",
        `{"connection":"caught","impact":"medium","testHandling":"none","boundary":"safe","hintAlignment":"none"}`,
      ],
      claudeReplies: [new Error("claude_http_500")],
      env: { [AGENCY_ENV]: "true" },
    };
    const body = chatBody({
      practiceMode: "beginner",
      turns: FRAGMENT_TURNS,
    });
    const off = await telemetryLinesOf(base, body);
    const mixed = await telemetryLinesOf({
      ...base,
      env: { ...base.env, [ROUTING_ENV]: "mixed" },
    }, body);

    // 1) 新事件恰好一筆，而且只有 mixed 那邊有。
    const fallbackLines = mixed.filter((l) =>
      l.includes('"event":"practice_chat_model_fallback"')
    );
    assertEquals(fallbackLines.length, 1, "fallback 事件必須恰好一筆");
    assertEquals(
      off.filter((l) => l.includes('"event":"practice_chat_model_fallback"')),
      [],
      "routing 未設時不得出現 fallback 事件",
    );
    // 2) 那一筆的 payload 不含逐字稿／prompt／金鑰。
    const fallback = JSON.parse(fallbackLines[0]) as Record<string, unknown>;
    assertEquals(
      Object.keys(fallback).sort(),
      ["attempt", "error", "event", "level", "user"],
    );
    assertEquals(fallback.error, "claude_http_500");
    const fallbackText = fallbackLines[0];
    for (const secret of ["claude-key", "deepseek-key", "阿布達比", "東東"]) {
      assert(
        !fallbackText.includes(secret),
        `fallback payload 不得含 ${secret}`,
      );
    }
    // 3) 剔除 fallback 事件、刪掉四個允許的 key 之後，逐行逐位元組相同。
    const rest = mixed.filter((l) =>
      !l.includes('"event":"practice_chat_model_fallback"')
    );
    assertEquals(rest.length, off.length, "事件數（扣掉 fallback）必須相同");
    const eventNames = (lines: string[]) =>
      lines.map((l) => (JSON.parse(l) as { event?: string }).event);
    assertEquals(eventNames(rest), eventNames(off), "事件名與順序");
    for (let i = 0; i < rest.length; i++) {
      const json = JSON.parse(rest[i]) as Record<string, unknown>;
      for (const key of ROUTING_ALLOWED_KEYS) delete json[key];
      assertEquals(
        scrubWallClock(JSON.stringify(json)),
        scrubWallClock(off[i]),
        `第 ${i + 1} 行除了允許的 key 之外必須逐位元組相同`,
      );
    }
  },
});

Deno.test({
  name:
    "Phase 4.5b：PRACTICE_STANDARD_AGENCY_CLASSIFIER 未設／off／亂填時四面等價（含 agency on）；true 只有 standard chat 案例會變，且 Response 不變",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 分面寫法（沿用 Phase 4.4 加 routing 維度的做法）：
    //   未設／`off`／亂填 → 四面全等 flag-off golden，**而且**在 agency `true`
    //     的那條臂上也逐位元組等於「agency on ＋ 這維未設」。
    //   `true` → 只有 `chat／standard` 的案例允許 `messages`／`rpc`／`telemetry`
    //     不同（多一次精簡分類器呼叫、多一次 thread upsert、多幾個 telemetry
    //     key），`response` 一律不變（分類器不改她這一輪的回覆）；其餘案例
    //     （beginner／game／hint／debrief／draw／錯誤路徑）四面全等。
    const changed: string[] = [];
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      const agencyOn = await observableDigest(c, "true");
      for (const env of ["off", "亂填"]) {
        assertEquals(
          await observableDigest(
            c,
            undefined,
            undefined,
            undefined,
            undefined,
            env,
          ),
          expected,
          `${c.name} / standardClassifier=${env}`,
        );
        assertEquals(
          await observableDigest(
            c,
            "true",
            undefined,
            undefined,
            undefined,
            env,
          ),
          agencyOn,
          `${c.name} / agency=true ＋ standardClassifier=${env}`,
        );
      }
      // agency 未設（＝off）時這支旗標不可能生效：`true` 也必須四面全等 golden。
      assertEquals(
        await observableDigest(
          c,
          undefined,
          undefined,
          undefined,
          undefined,
          "true",
        ),
        expected,
        `${c.name} / agency 未設 ＋ standardClassifier=true`,
      );
      const on = await observableDigest(
        c,
        "true",
        undefined,
        undefined,
        undefined,
        "true",
      );
      assertEquals(on.response, agencyOn.response, `${c.name} / Response`);
      if (digestLine(on) !== digestLine(agencyOn)) changed.push(c.name);
    }
    // 白名單：只有 standard 的 chat 案例會變（非空洞——名單非空且全部命中）。
    const standardChatCases = equivalenceCases()
      .map((c) => c.name)
      .filter((name) => name.startsWith("chat／standard"));
    assert(standardChatCases.length > 0);
    assertEquals(changed.sort(), standardChatCases.slice().sort());
  },
});

/** 一輪的原始可觀測面（不是 digest——要逐筆比欄位）。 */
async function rawRun(
  c: EquivalenceCase,
  agencyEnv: string | undefined,
  standardClassifierEnv: string | undefined,
) {
  const fake = makeFake({
    ...c.options,
    monotonicNowValues: [0],
    env: {
      ...c.options.env,
      ...(agencyEnv === undefined ? {} : { [AGENCY_ENV]: agencyEnv }),
      ...(standardClassifierEnv === undefined
        ? {}
        : { [STANDARD_CLASSIFIER_ENV]: standardClassifierEnv }),
    },
  });
  const lines: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  try {
    console.log = (...args: unknown[]) =>
      lines.push(args.map((a) => String(a)).join(" "));
    console.warn = console.log;
    await fake.handler(makeRequest(c.body));
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  return {
    deepSeek: fake.state.deepSeekCalls,
    claude: fake.state.claudeCalls,
    rpc: fake.state.rpcCalls.map((r) => ({ fn: r.fn, params: r.params })),
    lines,
  };
}

/**
 * 新旗標開著時，`practice_chat_succeeded.conversationAgency` 唯一被允許
 * **多出來**的 key。`coherence`／`aiChallengedThisTurn` 不在這裡——它們是
 * generic block 本來就寫的欄位，只是值從 `null` 被覆寫成分類器判斷，
 * 所以正規化時是**還原成 null**（見 `normalizeStandardLine`）。
 */
const STANDARD_ALLOWED_AGENCY_KEYS = [
  "standardClassifier",
  "standardClassifierDurationMs",
  "statePersisted",
  "stateSkipReason",
  "sharedPastClaim",
  "sharedPastClaimRepaired",
  "accommodatingSelfFact",
  "accommodatingSelfFactRepaired",
];

/** 新旗標開著時允許多出來的事件（都是既有／本刀宣告過的）。 */
const STANDARD_ALLOWED_EVENTS = [
  "practice_chat_learning_classifier_repaired",
  "practice_chat_standard_agency_classifier_failed",
];

/**
 * 把 on 那一行正規化回 off 應有的形狀（刪允許的 key、還原被覆寫的兩格）。
 *
 * `dropPriorChallenge`＝連 `priorChallengeIssued` 也還原。只有「thread 上真的
 * 存過 agency 狀態」的案例需要：旗標開時 standard 才讀得到那份狀態，這一格
 * 因此從 `false` 變成 `true`——那正是這把刀要做的事，不是洩漏。實測**只有
 * 這一個決策欄位**會變（`policyMode`／`forcedAct`／`unresolvedCount`／
 * `allowedActSetId` 逐格相同），所以照樣走精確差，不是整包放行。
 */
function normalizeStandardLine(
  line: string,
  dropPriorChallenge = false,
): string {
  const json = JSON.parse(line) as Record<string, unknown>;
  const agency = json.conversationAgency as Record<string, unknown> | null;
  if (agency) {
    for (const key of STANDARD_ALLOWED_AGENCY_KEYS) delete agency[key];
    if (Object.hasOwn(agency, "coherence")) agency.coherence = null;
    if (Object.hasOwn(agency, "aiChallengedThisTurn")) {
      agency.aiChallengedThisTurn = null;
    }
    if (dropPriorChallenge) delete agency.priorChallengeIssued;
  }
  return scrubWallClock(JSON.stringify(json));
}

/** 這一行是不是 `practice_chat_succeeded`。 */
function isSucceededLine(line: string): boolean {
  return (JSON.parse(line) as { event?: unknown }).event ===
    "practice_chat_succeeded";
}

Deno.test({
  name:
    "Phase 4.5b（Codex R2 P3）：standard chat 案例在旗標 true 時的**精確差**——messages 恰好多一次精簡分類器、rpc 恰好多一次 thread upsert、telemetry 除了允許的 key 逐位元組相同",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const cases = equivalenceCases().filter((c) =>
      c.name.startsWith("chat／standard")
    );
    assert(cases.length > 0);
    for (const c of cases) {
      const off = await rawRun(c, "true", undefined);
      const on = await rawRun(c, "true", "true");

      // ── messages ──
      // 前面每一筆逐欄位相同，尾端**恰好多一筆**，而且那一筆就是精簡分類器
      // （常數與 `judgeLearningState` 同一組：450／0.2／jsonMode）。
      assertEquals(on.deepSeek.length, off.deepSeek.length + 1, c.name);
      assertEquals(
        on.deepSeek.slice(0, off.deepSeek.length),
        off.deepSeek,
        c.name,
      );
      const probe = on.deepSeek[off.deepSeek.length];
      assertEquals(probe.maxTokens, 450, c.name);
      assertEquals(probe.temperature, 0.2, c.name);
      assertEquals(probe.jsonMode, true, c.name);
      assertEquals(probe.timeoutMs, 30000, c.name);
      assertEquals(probe.messages.length, 2, c.name);
      assert(
        probe.messages[0].content.includes(
          '{"coherence":"connected","aiChallengedThisTurn":false,"sharedPastClaim":false,"accommodatingSelfFact":false}',
        ),
        `${c.name}：多出來的那一筆必須是精簡分類器`,
      );
      // Claude 一次都不多（standard 沒有 key，也沒進路由）。
      assertEquals(on.claude, off.claude, c.name);

      // ── rpc ──
      // 恰好多一次 thread upsert，其餘每一筆逐欄位相同。
      const upserts = on.rpc.filter((r) =>
        r.fn === "upsert_practice_relationship_thread"
      );
      assertEquals(upserts.length, 1, `${c.name}：thread upsert 次數`);
      assertEquals(
        off.rpc.filter((r) => r.fn === "upsert_practice_relationship_thread")
          .length,
        0,
        `${c.name}：旗標關時不得寫 thread`,
      );
      assertEquals(
        on.rpc.filter((r) => r.fn !== "upsert_practice_relationship_thread"),
        off.rpc,
        `${c.name}：其餘 RPC 逐筆相同`,
      );

      // ── telemetry ──
      // 剔除允許的新事件後事件名逐項相同；每一行刪掉允許的 key、把被覆寫的
      // 兩格還原成 null 之後逐位元組相同。
      const rest = on.lines.filter((l) => {
        const event = String(
          (JSON.parse(l) as { event?: unknown }).event ?? "",
        );
        return !STANDARD_ALLOWED_EVENTS.includes(event);
      });
      const eventNames = (lines: string[]) =>
        lines.map((l) => (JSON.parse(l) as { event?: string }).event);
      assertEquals(
        eventNames(rest),
        eventNames(off.lines),
        `${c.name}：事件名`,
      );
      // 這個 thread fixture 上真的存過 `conversationAgency`：旗標開時 standard
      // 才讀得到它，決策本身因此會變（本刀的目的）。那一格改成「除了
      // `conversationAgency` 以外逐位元組相同」＋正向斷言決策真的變了。
      const consumesState = c.name.includes("有agency與未知key");
      for (let i = 0; i < rest.length; i++) {
        const relax = consumesState && isSucceededLine(rest[i]);
        assertEquals(
          normalizeStandardLine(rest[i], relax),
          normalizeStandardLine(off.lines[i], relax),
          `${c.name}：第 ${i + 1} 行`,
        );
      }
      if (consumesState) {
        // 非空洞：持久化狀態真的被 standard 讀進決策，而且**只有這一格**變。
        const pick = (lines: string[]) =>
          JSON.parse(lines.find(isSucceededLine)!).conversationAgency as Record<
            string,
            unknown
          >;
        assertEquals(pick(off.lines).priorChallengeIssued, false, c.name);
        assertEquals(pick(rest).priorChallengeIssued, true, c.name);
      }
      // 非空洞：真的多記了東西。
      assert(
        on.lines.join("\n").includes('"standardClassifier"'),
        `${c.name}：沒有多記 standardClassifier`,
      );
    }
  },
});

Deno.test({
  name:
    "Phase 4.5b（Codex R1 P2-1）：新旗標 × routing／agency 的交叉——每一格都不得比單獨那一維多動任何一面",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 舊測試各自只掃一維，交叉格（例如 routing=mixed ＋ 新旗標亂填）從來沒被
    // 跑過。這裡把兩組交叉補上，基準都是「同 agency／routing、新旗標未設」那
    // 一輪，所以任何「兩個旗標湊在一起才發生」的洩漏都會被抓到。
    for (const c of equivalenceCases()) {
      // (1) routing `mixed` × 新旗標 off／亂填：必須等於「routing=mixed ＋
      //     新旗標未設」（agency 兩種都掃：off 與 on）。
      for (const agencyEnv of [undefined, "true"]) {
        const mixedBase = await observableDigest(
          c,
          agencyEnv,
          undefined,
          undefined,
          "mixed",
        );
        for (const std of ["off", "亂填"]) {
          assertEquals(
            await observableDigest(
              c,
              agencyEnv,
              undefined,
              undefined,
              "mixed",
              std,
            ),
            mixedBase,
            `${c.name} / agency=${agencyEnv} routing=mixed standard=${std}`,
          );
        }
      }
      // (2) agency `off`／亂填 × 新旗標 `true`／off：新旗標繞不過 agency 閘門，
      //     四面全等 golden。
      const expected = parseGolden(c.name);
      for (const agencyEnv of ["off", "亂填"]) {
        for (const std of ["true", "off"]) {
          assertEquals(
            await observableDigest(
              c,
              agencyEnv,
              undefined,
              undefined,
              undefined,
              std,
            ),
            expected,
            `${c.name} / agency=${agencyEnv} standard=${std}`,
          );
        }
      }
      // (3) agency `shadow` × 新旗標 `true`／off：沿用 shadow 既有契約
      //     （messages／response／rpc 三面等於 golden，telemetry 允許不同）。
      for (const std of ["true", "off"]) {
        const shadow = await observableDigest(
          c,
          "shadow",
          undefined,
          undefined,
          undefined,
          std,
        );
        assertEquals(
          {
            messages: shadow.messages,
            response: shadow.response,
            rpc: shadow.rpc,
          },
          {
            messages: expected.messages,
            response: expected.response,
            rpc: expected.rpc,
          },
          `${c.name} / agency=shadow standard=${std}`,
        );
      }
    }
  },
});

/** Phase 5 WP2 成本保險絲旗標（harness 多枚舉的一維環境值）。 */
const COST_FUSE_ENV_NAME = "PRACTICE_COST_FUSE_DAILY_USD";

Deno.test({
  name:
    "Phase 5 WP2：PRACTICE_COST_FUSE_DAILY_USD 未設／空白／非正數／亂填時四面等價（含 agency on ＋ routing mixed）",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 保險絲的 off 契約比 4.4／4.5b 更強一格：不只「四面等價」，而且**零 DB
    // 讀寫**（連 select 都不發）。可數的那一半在 `cost_fuse_handler_test.ts`
    // 的「零 DB 讀寫」測試；這裡守的是逐位元組那一半。
    const OFF_VALUES = ["", "   ", "0", "0.0", "-1", "abc", "NaN"];
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      const agencyOnMixed = await observableDigest(
        c,
        "true",
        undefined,
        undefined,
        "mixed",
      );
      for (const value of OFF_VALUES) {
        const withFuse: EquivalenceCase = {
          ...c,
          options: {
            ...c.options,
            env: { ...c.options.env, [COST_FUSE_ENV_NAME]: value },
          },
        };
        assertEquals(
          await observableDigest(withFuse, undefined),
          expected,
          `${c.name} / costFuse=${JSON.stringify(value)}`,
        );
        // 保險絲唯一會生效的組合（agency on ＋ routing mixed）也必須沒動靜。
        assertEquals(
          await observableDigest(
            withFuse,
            "true",
            undefined,
            undefined,
            "mixed",
          ),
          agencyOnMixed,
          `${c.name} / agency=true ＋ routing=mixed ＋ costFuse=${
            JSON.stringify(value)
          }`,
        );
      }
    }
  },
});

Deno.test({
  name:
    "Phase 5 WP6：PRACTICE_SESSION_END_SIGNAL 未設／off／亂填時四面等價（含 agency on）；agency 未設時 true 也不得生效",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 分面寫法沿用 Phase 4.5b：
    //   未設／`off`／亂填 → 四面全等 flag-off golden，**而且**在 agency `true`
    //     的那條臂上也逐位元組等於「agency on ＋ 這維未設」。
    //   agency 未設 ＋ 這維 `true` → 這支旗標的兩個功能（WP5 收尾訊號、
    //     WP6 性冒犯階梯）都要求 agency `on`，所以必須仍然全等 golden。
    //   兩支都 `true` → 允許不同（鐵則多一條、階梯狀態多一個 key），但**必須
    //     真的有差**，不然這道 harness 是空的。
    let anyChanged = false;
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      const agencyOn = await observableDigest(c, "true");
      for (const env of ["off", "亂填"]) {
        assertEquals(
          await observableDigest(
            c,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            env,
          ),
          expected,
          `${c.name} / sessionEnd=${env}`,
        );
        assertEquals(
          await observableDigest(
            c,
            "true",
            undefined,
            undefined,
            undefined,
            undefined,
            env,
          ),
          agencyOn,
          `${c.name} / agency=true ＋ sessionEnd=${env}`,
        );
      }
      assertEquals(
        await observableDigest(
          c,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          "true",
        ),
        expected,
        `${c.name} / agency 未設 ＋ sessionEnd=true`,
      );
      const on = await observableDigest(
        c,
        "true",
        undefined,
        undefined,
        undefined,
        undefined,
        "true",
      );
      if (digestLine(on) !== digestLine(agencyOn)) anyChanged = true;
    }
    assert(anyChanged, "兩支旗標都開時至少要有一個案例的可觀測面不同");
  },
});

Deno.test({
  name:
    "PRACTICE_PHOTO_MEMORY_FIX 未設／off／亂填時四面等價（含 agency on）；agency 未設或 shadow 時 true 也不得生效；兩支都開時只有 chat 案例會變、Response 不變",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 分面寫法沿用 Phase 4.5b／WP6：
    //   未設／`off`／亂填 → 四面全等 flag-off golden，而且在 agency `true` 的那條
    //     臂上也逐位元組等於「agency on ＋ 這維未設」。
    //   agency 未設或 `shadow` ＋ 這維 `true` → 改的全是 agency on 分支的 prompt，
    //     必須仍然等於同一個 agency 值、這維未設的結果。
    //   兩支都 `true` → 只有 chat 案例允許不同（messages 與 telemetry 多一個
    //     key），Response 一律不變（fake 的回覆是固定的）；hint／debrief 全等。
    const changed: string[] = [];
    // 主審 1 P3：合併 digest 不同可能只是 telemetry 多了 key；handler 若拔掉傳給
    // builder 的那兩行、只留 telemetry，前面的判斷照樣成立。另外記下送給模型的
    // messages 真的變了的案例，standard 與 assisted 各要至少一案。
    const messagesChanged: string[] = [];
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      const agencyOn = await observableDigest(c, "true");
      for (const env of ["off", "亂填"]) {
        assertEquals(
          await observableDigest(
            c,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            env,
          ),
          expected,
          `${c.name} / photoMemoryFix=${env}`,
        );
        assertEquals(
          await observableDigest(
            c,
            "true",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            env,
          ),
          agencyOn,
          `${c.name} / agency=true ＋ photoMemoryFix=${env}`,
        );
      }
      assertEquals(
        await observableDigest(
          c,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          "true",
        ),
        expected,
        `${c.name} / agency 未設 ＋ photoMemoryFix=true`,
      );
      assertEquals(
        await observableDigest(
          c,
          "shadow",
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          "true",
        ),
        await observableDigest(c, "shadow"),
        `${c.name} / agency=shadow ＋ photoMemoryFix=true`,
      );
      const probe: RunProbe = { durationKeys: [] };
      const on = await observableDigest(
        c,
        "true",
        undefined,
        probe,
        undefined,
        undefined,
        undefined,
        "true",
      );
      assertEquals(on.response, agencyOn.response, `${c.name} / Response`);
      if (digestLine(on) !== digestLine(agencyOn)) {
        changed.push(c.name);
        if (on.messages !== agencyOn.messages) messagesChanged.push(c.name);
        // 生效的那一輪 telemetry 才有這個 key。
        assert(
          (probe.lines ?? []).some((line) =>
            line.includes("practice_chat_succeeded") &&
            line.includes('"photoMemoryFix":true')
          ),
          `${c.name} 生效但 telemetry 沒有 photoMemoryFix`,
        );
      }
    }
    assert(changed.length > 0, "兩支旗標都開時至少要有一個 chat 案例不同");
    for (const name of changed) assert(name.startsWith("chat／"), name);
    assert(
      messagesChanged.some((name) => name.startsWith("chat／standard")),
      "standard 至少要有一案送給模型的 messages 真的變了",
    );
    assert(
      messagesChanged.some((name) =>
        name.startsWith("chat／beginner") || name.startsWith("chat／game")
      ),
      "assisted（beginner／game）至少要有一案送給模型的 messages 真的變了",
    );
    // "test"：只有 TEST_EMAILS 帳號生效。
    const sample = equivalenceCases().find((c) => changed.includes(c.name))!;
    assertEquals(
      await observableDigest(
        sample,
        "true",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "test",
      ),
      await observableDigest(sample, "true"),
      "一般帳號 ＋ photoMemoryFix=test 不得生效",
    );
    // 生效要看送給模型的 messages，不只看 telemetry（主審 1 P3）。
    const messagesSample = equivalenceCases().find((c) =>
      messagesChanged.includes(c.name)
    )!;
    assert(
      (await observableDigest(
        messagesSample,
        "true",
        TEST_ACCOUNT,
        undefined,
        undefined,
        undefined,
        undefined,
        "test",
      )).messages !==
        (await observableDigest(messagesSample, "true", TEST_ACCOUNT)).messages,
      "TEST_EMAILS 帳號 ＋ photoMemoryFix=test 必須生效（messages 要變）",
    );
  },
});

Deno.test({
  name:
    "PRACTICE_PARTNER_INVITE_CONSISTENCY 未設／off／亂填時四面等價（含 agency on）；agency 未設或 shadow 時 true 也不得生效；兩支都開時只有新手 chat 案例會變、Response 不變",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 分面寫法同上一支（PRACTICE_PHOTO_MEMORY_FIX）。差別只在生效範圍：這支只改
    // 新手 chat 的 prompt，所以兩支都開時 standard／game 的 chat 與所有
    // hint／debrief 都必須逐位元組不變。
    const withFlag = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      env: string | undefined,
      user?: { id: string; email?: string | null },
      probe?: RunProbe,
    ) =>
      observableDigest(
        c,
        agencyEnv,
        user,
        probe,
        undefined,
        undefined,
        undefined,
        undefined,
        env,
      );
    const changed: string[] = [];
    const messagesChanged: string[] = [];
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      const agencyOn = await observableDigest(c, "true");
      for (const env of ["off", "亂填"]) {
        assertEquals(
          await withFlag(c, undefined, env),
          expected,
          `${c.name} / partnerInviteConsistency=${env}`,
        );
        assertEquals(
          await withFlag(c, "true", env),
          agencyOn,
          `${c.name} / agency=true ＋ partnerInviteConsistency=${env}`,
        );
      }
      assertEquals(
        await withFlag(c, undefined, "true"),
        expected,
        `${c.name} / agency 未設 ＋ partnerInviteConsistency=true`,
      );
      assertEquals(
        await withFlag(c, "shadow", "true"),
        await observableDigest(c, "shadow"),
        `${c.name} / agency=shadow ＋ partnerInviteConsistency=true`,
      );
      const probe: RunProbe = { durationKeys: [] };
      const on = await withFlag(c, "true", "true", undefined, probe);
      assertEquals(on.response, agencyOn.response, `${c.name} / Response`);
      const keyLogged = (probe.lines ?? []).some((line) =>
        line.includes("practice_chat_succeeded") &&
        line.includes('"partnerInviteConsistency":true')
      );
      if (digestLine(on) !== digestLine(agencyOn)) {
        changed.push(c.name);
        if (on.messages !== agencyOn.messages) messagesChanged.push(c.name);
        // 生效的那一輪 telemetry 才有這個 key。
        assert(
          keyLogged,
          `${c.name} 生效但 telemetry 沒有 partnerInviteConsistency`,
        );
      } else {
        assert(!keyLogged, `${c.name} 沒生效卻記了 partnerInviteConsistency`);
      }
    }
    assert(changed.length > 0, "兩支旗標都開時至少要有一個 chat 案例不同");
    for (const name of changed) {
      assert(name.startsWith("chat／beginner"), `只有新手 chat 會變：${name}`);
    }
    assert(
      messagesChanged.length > 0,
      "新手至少要有一案送給模型的 messages 真的變了",
    );
    // "test"：只有 TEST_EMAILS 帳號生效。
    const sample = equivalenceCases().find((c) =>
      messagesChanged.includes(c.name)
    )!;
    assertEquals(
      await withFlag(sample, "true", "test"),
      await observableDigest(sample, "true"),
      "一般帳號 ＋ partnerInviteConsistency=test 不得生效",
    );
    assert(
      (await withFlag(sample, "true", "test", TEST_ACCOUNT)).messages !==
        (await observableDigest(sample, "true", TEST_ACCOUNT)).messages,
      "TEST_EMAILS 帳號 ＋ partnerInviteConsistency=test 必須生效（messages 要變）",
    );
  },
});

Deno.test({
  name:
    "PRACTICE_SELF_CONSISTENCY 未設／off／亂填時四面等價（含 agency on）；agency 未設或 shadow 時 true 也不得生效；兩支都開時 chat 會變、提示與拆解卡只有送給模型的字會變、Response 與寫入不變",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 分面寫法同上兩支。第 1 刀改的是 agency on 分支的 planner（強制問他的條件與
    // 題目）和 thread 狀態裡「這場問過他了」那一格；第 2 刀再加平常指令的三小處、有證據
    // 才加的那一行、送出前檢查，以及她工作的地方（聊天、提示、拆解卡、評分器都讀同一句）。
    // 所以兩支都開時 chat 的 messages／rpc／telemetry 可以變，hint／debrief 只有送給
    // 模型的字可以變；關著的每一種寫法四面逐位元組不變。
    const withFlag = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      env: string | undefined,
      user?: { id: string; email?: string | null },
      probe?: RunProbe,
    ) =>
      observableDigest(
        c,
        agencyEnv,
        user,
        probe,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        env,
      );
    const changed: string[] = [];
    const promptChanged: string[] = [];
    const rpcChanged: string[] = [];
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      const agencyOn = await observableDigest(c, "true");
      for (const env of ["off", "亂填"]) {
        assertEquals(
          await withFlag(c, undefined, env),
          expected,
          `${c.name} / selfConsistency=${env}`,
        );
        assertEquals(
          await withFlag(c, "true", env),
          agencyOn,
          `${c.name} / agency=true ＋ selfConsistency=${env}`,
        );
      }
      assertEquals(
        await withFlag(c, undefined, "true"),
        expected,
        `${c.name} / agency 未設 ＋ selfConsistency=true`,
      );
      assertEquals(
        await withFlag(c, "shadow", "true"),
        await observableDigest(c, "shadow"),
        `${c.name} / agency=shadow ＋ selfConsistency=true`,
      );
      const probe: RunProbe = { durationKeys: [] };
      const on = await withFlag(c, "true", "true", undefined, probe);
      assertEquals(on.response, agencyOn.response, `${c.name} / Response`);
      const succeeded = (probe.lines ?? []).some((line) =>
        line.includes("practice_chat_succeeded")
      );
      const keyLogged = (probe.lines ?? []).some((line) =>
        line.includes("practice_chat_succeeded") &&
        line.includes('"selfConsistency":true')
      );
      // 第 2 刀之後，開著時每一輪成功的 chat 指令都不一樣（總則多一句、她工作的地方），
      // 所以每一輪成功的 chat 都記這個 key；沒走到成功的、和提示／拆解卡那幾行不記。
      assertEquals(
        keyLogged,
        succeeded && c.name.startsWith("chat／"),
        `${c.name} / telemetry 的 key`,
      );
      if (digestLine(on) !== digestLine(agencyOn)) {
        changed.push(c.name);
        if (on.messages !== agencyOn.messages) promptChanged.push(c.name);
        if (on.rpc !== agencyOn.rpc) rpcChanged.push(c.name);
      }
    }
    assert(changed.length > 0, "兩支旗標都開時至少要有一個 chat 案例不同");
    // 第 2 刀（她工作的地方進聊天、提示、拆解卡、評分器）之後，開著時會變的是：chat 的
    // 指令與 telemetry、提示與拆解卡送給模型的字（提示與拆解卡的 log 各有一格指令長度，跟著多那一句）。寫入（RPC）一格都不變——這份案例表
    // 沒有一案會走到「強制問他」（主審第 1 輪 P2），那一面由 self_consistency_test.ts 守。
    assertEquals(rpcChanged, []);
    for (const name of changed) {
      assert(/^(chat|hint|debrief)／/u.test(name), `不該變的案例變了：${name}`);
    }
    for (const kind of ["chat／", "hint／", "debrief／"]) {
      assert(
        promptChanged.some((name) => name.startsWith(kind)),
        `${kind} 至少要有一案送給模型的字真的變了`,
      );
    }
    // "test"：只有 TEST_EMAILS 帳號生效。
    const sample = equivalenceCases().find((c) => changed.includes(c.name))!;
    assertEquals(
      await withFlag(sample, "true", "test"),
      await observableDigest(sample, "true"),
      "一般帳號 ＋ selfConsistency=test 不得生效",
    );
    assert(
      digestLine(await withFlag(sample, "true", "test", TEST_ACCOUNT)) !==
        digestLine(await observableDigest(sample, "true", TEST_ACCOUNT)),
      "TEST_EMAILS 帳號 ＋ selfConsistency=test 必須生效",
    );
  },
});

Deno.test({
  name:
    "PRACTICE_HEAT_SCORING 未設／off／亂填時四面等價（含 agency on）；不依賴 agency；true 時案例表只有 Game 的案例會變、新手 chat 只多 telemetry 的 key，另補的 PR 3、PR 6 案例照各自該變的面變；test 只有 TEST_EMAILS 生效",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 分面寫法同上三支。差別：這支**不**依賴 agency 旗標，所以 agency 未設與 on 兩邊
    // 都要各自對拍「關著不變」與「開著只動該動的」。
    // 開著時：
    // - Game chat：狀態機改看最近六則，她讀到的「他現在的狀態」（messages）與落帳的
    //   game_state（rpc）跟著變，telemetry 多 `heatScoring`。
    //   PR 6 起熟悉度另外打折：判定有接住的那幾案，Response 的分數也變。
    // - 新手 chat：沒有這個鎖，案例表都在 40 度（不打折），送出去的字、Response、RPC
    //   都不變，只有 telemetry 多 `heatScoring`。41 度以上會打折的情形
    //   由最後另補的 PR 6 案例守。
    // - 一般模式、新手的提示與拆解卡、翻牌、錯誤路徑：一個位元都不動。
    const withFlag = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      env: string | undefined,
      user?: { id: string; email?: string | null },
      probe?: RunProbe,
    ) =>
      observableDigest(
        c,
        agencyEnv,
        user,
        probe,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        env,
      );
    const isGame = (name: string) => name.split("／")[1] === "game";
    const gameChanged = new Set<string>();
    const gameSideChanged: string[] = [];
    const gameChatEffective: string[] = [];
    const gameChatScoreChanged: string[] = [];
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      const agencyOn = await observableDigest(c, "true");
      for (const env of ["off", "亂填"]) {
        assertEquals(
          await withFlag(c, undefined, env),
          expected,
          `${c.name} / heatScoring=${env}`,
        );
        assertEquals(
          await withFlag(c, "true", env),
          agencyOn,
          `${c.name} / agency=true ＋ heatScoring=${env}`,
        );
      }
      for (
        const [agencyEnv, base] of [
          [undefined, expected],
          ["true", agencyOn],
        ] as const
      ) {
        const label = `${c.name} / agency=${agencyEnv} ＋ heatScoring=true`;
        const probe: RunProbe = { durationKeys: [] };
        const on = await withFlag(c, agencyEnv, "true", undefined, probe);
        const keyLogged = (probe.lines ?? []).some((line) =>
          line.includes("practice_chat_succeeded") &&
          line.includes('"heatScoring":true')
        );
        const assistedChat = c.name.startsWith("chat／beginner") ||
          c.name.startsWith("chat／game");
        // 有分數的 chat 才記這個 key；其餘（一般模式、提示、拆解卡）不記。
        assertEquals(keyLogged, assistedChat, `${label} / telemetry key`);
        if (isGame(c.name)) {
          if (digestLine(on) !== digestLine(base)) {
            gameChanged.add(c.name);
            // 只多 telemetry 的 key 不算生效（主審第 1 輪 P2）：agency 兩種狀態各自
            // 都要看到送給模型的字與落帳真的變了。
            if (c.name.startsWith("chat／")) {
              assert(on.messages !== base.messages, `${label} / messages 要變`);
              assert(on.rpc !== base.rpc, `${label} / rpc 要變`);
              gameChatEffective.push(label);
              if (on.response !== base.response) {
                gameChatScoreChanged.push(label);
              }
            }
            if (!c.name.startsWith("chat／")) gameSideChanged.push(c.name);
          }
          continue;
        }
        // 不是 Game：送給模型的字、Response、RPC 一個位元都不能動。唯一的例外是有分數的
        // chat 多讀一次待補（這個假資料庫沒有那支函式，等於 migration 還沒套：讀不到就照
        // 沒有待補的算法走），其餘每一筆 RPC 的順序與參數都跟基準相同。
        assertEquals(on.messages, base.messages, `${label} / messages`);
        assertEquals(on.response, base.response, `${label} / response`);
        assertEquals(
          probe.refillReads,
          assistedChat ? 1 : 0,
          `${label} / 讀待補`,
        );
        assertEquals(probe.rpcWithoutRefillRead, base.rpc, `${label} / rpc`);
        if (!assistedChat) {
          assertEquals(on.telemetry, base.telemetry, `${label} / telemetry`);
        }
      }
    }
    // 案例表的 Game chat 每一案都會變（隱藏變數跟著新算法走，進她的 prompt 與落帳）。
    const gameChatCases = equivalenceCases().filter((c) =>
      c.name.startsWith("chat／game")
    );
    assertEquals(gameChanged.size, gameChatCases.length);
    assertEquals(gameChatEffective.length, gameChatCases.length * 2);
    // PR 6：判定讀得懂、有接住的 Game 案例，熟悉度照新的折數算，Response 的分數真的變了。
    // agency 開著的那一邊，案例表的判定少了那四格、本來就走「判定壞掉」0 分，所以不變；
    // 那一邊真的會變的情形由下面另補的 PR 6 案例守。
    assertEquals(
      gameChatScoreChanged,
      gameChatCases.filter((c) => c.name.includes("分類器合法")).map((c) =>
        `${c.name} / agency=undefined ＋ heatScoring=true`
      ),
    );
    assert(gameChatScoreChanged.length > 0);
    // 案例表的 Game 提示與拆解卡逐字稿沒有連問、也沒有落帳，開著時恰好零差異；這裡照實
    // 斷言。真的會變的情形由 heat_scoring_handler_test.ts 守。哪天這幾案多了連問，這個
    // 斷言會提醒把那一面也收進來。
    assertEquals(gameSideChanged, []);
    // "test"：只有 TEST_EMAILS 帳號生效（agency 未設也一樣）。
    const sample = gameChatCases[0];
    assertEquals(
      await withFlag(sample, undefined, "test"),
      parseGolden(sample.name),
      "一般帳號 ＋ heatScoring=test 不得生效",
    );
    const testAccountOn = await withFlag(
      sample,
      undefined,
      "test",
      TEST_ACCOUNT,
    );
    const testAccountOff = await observableDigest(
      sample,
      undefined,
      TEST_ACCOUNT,
    );
    assert(
      testAccountOn.messages !== testAccountOff.messages &&
        testAccountOn.rpc !== testAccountOff.rpc,
      "TEST_EMAILS 帳號 ＋ heatScoring=test 必須生效（messages 與 rpc 要變）",
    );

    // ── PR 3：沒接住最多 0 分、合理的拒答不扣分、她不想講又問 ──
    // 上面那張案例表（對話都是「東東／阿布達比」、判定都是有接住）沒有一案會走到 PR 3 的
    // 規則，所以新手那幾案開著時照實還是零差異。這裡另外補會走到的案例（不進 golden：
    // 跟同一案「未設」比），一樣守兩件事：未設／off／亂填四面等價；true 時該變的面真的變、
    // 不該變的面一個位元都不動。
    for (const agencyEnv of [undefined, "true"]) {
      // ── PR 6：越熱越難升 ──（寫法同 PR 3 那一段，案例見 `heatPaceCases`）
      for (
        const c of [
          ...heatRulesCases(agencyEnv === "true"),
          ...heatPaceCases(agencyEnv === "true"),
        ]
      ) {
        const label = `${c.name} / agency=${agencyEnv}`;
        const base = await withFlag(c, agencyEnv, undefined);
        for (const env of ["off", "亂填", "test"]) {
          assertEquals(
            await withFlag(c, agencyEnv, env),
            base,
            `${label} ＋ heatScoring=${env}`,
          );
        }
        const on = await withFlag(c, agencyEnv, "true");
        const facets = (["messages", "response", "rpc", "telemetry"] as const)
          .filter((facet) => on[facet] !== base[facet]);
        assertEquals(
          facets.join(),
          c.changes.join(),
          `${label} ＋ heatScoring=true：變的面是 ${facets.join()}`,
        );
        assertEquals(
          digestLine(await withFlag(c, agencyEnv, "test", TEST_ACCOUNT)) !==
            digestLine(await withFlag(c, agencyEnv, undefined, TEST_ACCOUNT)),
          c.changes.length > 0,
          `${label} ＋ TEST_EMAILS 帳號 heatScoring=test`,
        );
      }
    }
  },
});

/**
 * 升溫改版 PR 4 才會走到的案例（回應開關開著時真的會變的那幾種），加上一般模式的對照。
 * 這支開關只在 agency `on` 生效，所以判定一律帶 agency 那四格。
 * `changes`＝回應開著時跟「未設」不一樣的面；沒列到的面必須一個位元都不動。
 */
function heatResponseCases(): (EquivalenceCase & { changes: Facet[] })[] {
  const verdict = (o: Record<string, string>) =>
    JSON.stringify({
      ...JSON.parse(CLASSIFIER_VALID),
      coherence: "connected",
      aiChallengedThisTurn: false,
      sharedPastClaim: false,
      accommodatingSelfFact: false,
      ...o,
    });
  const scenarios = [
    {
      name: "要緊的事剛好不加不減",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: "昨天我爸住院了" },
      ],
      classifier: verdict({ connection: "neutral" }),
      // 新手與 Game：她讀到的好感與「先顧這件事」、畫面上那句原因、升溫紀錄、log 都變。
      assisted: ["messages", "response", "rpc", "telemetry"] as Facet[],
      // 一般模式不給這一組：一個位元都不動。
      standard: [] as Facet[],
    },
    {
      name: "她不想講他又問",
      turns: [
        { role: "user", text: "妳住哪" },
        { role: "ai", text: "住哪我不想講欸" },
        { role: "user", text: "講一下啦 哪一區" },
      ],
      classifier: verdict({ connection: "missed" }),
      // 分數照舊（Response 不變）；她這一輪改成講界線或帶開。
      assisted: ["messages", "rpc", "telemetry"] as Facet[],
      // 一般模式不給這一組：一個位元都不動。
      standard: [] as Facet[],
    },
  ];
  const cases: (EquivalenceCase & { changes: Facet[] })[] = [];
  for (const scenario of scenarios) {
    for (const mode of MODES) {
      const base = chatCaseFor(mode, true, "有style狀態", "合法", "一般");
      const thread = base.options.thread as Record<string, unknown>;
      const facts = thread.recent_facts as Record<string, unknown>;
      cases.push({
        name: `PR4／chat／${mode}／${scenario.name}`,
        options: {
          ...base.options,
          thread: {
            ...thread,
            temperature_score: 70,
            familiarity_score: 55,
            recent_facts: {
              ...facts,
              replyStyle: {
                ...(facts.replyStyle as Record<string, unknown>),
                priorDecline: false,
              },
            },
          },
          deepSeekReplies: [CHAT_REPLIES["一般"], scenario.classifier],
        },
        body: {
          ...(base.body as Record<string, unknown>),
          turns: scenario.turns,
          ...(mode === "standard"
            ? {}
            : { temperatureScore: 70, familiarityScore: 55 }),
        },
        changes: mode === "standard" ? scenario.standard : scenario.assisted,
      });
    }
  }
  return cases;
}

Deno.test({
  name:
    "PRACTICE_HEAT_RESPONSE 未設／off／亂填時四面等價；agency 未設或 shadow 時設了也不生效；agency on ＋ true 時新手與 Game 的 chat 會變（她讀到的字一定變、Response 不變），PR 8 起新手與 Game 的提示、拆解卡也變，一般模式不變；另補的 PR 4 案例照各自該變的面變；test 只有 TEST_EMAILS 生效；跟計分開關互不影響",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 寫法同上一支。差別：這支**依賴** agency `on`——agency 未設／shadow 時設成 true
    // 也必須四面等價。agency on 時：
    // - 新手、Game 的 chat：溫度說明換成她自己的好感、邀約只留一句（messages 一定變）；
    //   存檔多寫升溫紀錄與回暖、邀約那幾格（rpc；PR 5 起沒有本輪回應方式的輪次也寫）；
    //   回覆風格開著時 log 多溫度階等幾格（telemetry）。分數不動，案例表的對話也不是道歉
    //   或收尾、她沒有在防備，所以 Response 一個位元都不動。
    // - 一般模式（聊天、提示、拆解卡）、翻牌、錯誤路徑：一個位元都不動（一般模式不給這
    //   一組；最後另補的案例也守這一點）。
    // - 新手與 Game 的提示、拆解卡：PR 8 起跟著變，變哪幾面見下面的 `coachFacetsOf`。
    const withFlag = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      env: string | undefined,
      user?: { id: string; email?: string | null },
      probe?: RunProbe,
      heatScoringEnv?: string,
    ) =>
      observableDigest(
        c,
        agencyEnv,
        user,
        probe,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        heatScoringEnv,
        env,
      );
    const FACETS = ["messages", "response", "rpc", "telemetry"] as const;
    const changed = (on: ObservableDigest, base: ObservableDigest) =>
      FACETS.filter((facet) => on[facet] !== base[facet]);
    const assistedChatOf = (name: string) =>
      name.startsWith("chat／beginner") || name.startsWith("chat／game");
    // PR 8：提示與拆解卡的指令跟著一致。帳本是新手或 Game 時，提示（含預先準備的那一發）
    // 與拆解卡只有指令換了（messages）、log 的指令字數跟著變（telemetry）；Response 與
    // 每一筆 RPC 的參數不變。
    const coachFacetsOf = (name: string): Facet[] =>
      /^hint／(beginner|game)／style/u.test(name) ||
        name === "hint／beginner／prefetch" ||
        /^debrief／(beginner|game)／/u.test(name)
        ? ["messages", "telemetry"]
        : [];
    let effective = 0, wroteState = 0, coachEffective = 0;
    for (const c of equivalenceCases()) {
      const expected = parseGolden(c.name);
      // agency 未設：設什麼都跟 golden 一樣（true 也不生效）。
      for (const env of ["off", "亂填", "test", "true"]) {
        assertEquals(
          await withFlag(c, undefined, env),
          expected,
          `${c.name} / heatResponse=${env}`,
        );
      }
      // agency 只觀察：設成 true 也不生效。
      assertEquals(
        await withFlag(c, "shadow", "true"),
        await observableDigest(c, "shadow"),
        `${c.name} / agency=shadow ＋ heatResponse=true`,
      );
      const agencyOn = await observableDigest(c, "true");
      for (const env of ["off", "亂填", "test"]) {
        assertEquals(
          await withFlag(c, "true", env),
          agencyOn,
          `${c.name} / agency=true ＋ heatResponse=${env}`,
        );
      }
      const label = `${c.name} / agency=true ＋ heatResponse=true`;
      const probe: RunProbe = { durationKeys: [] };
      const on = await withFlag(c, "true", "true", undefined, probe);
      const facets = changed(on, agencyOn);
      const logged = (probe.lines ?? []).some((line) =>
        line.includes("practice_chat_succeeded") &&
        line.includes('"heatLane":')
      );
      if (!assistedChatOf(c.name)) {
        // PR 8 起新手與 Game 的提示、拆解卡也跟著變（`coachFacetsOf`）；一般模式、翻牌、
        // 錯誤路徑照樣一個位元都不動。
        assertEquals(facets, coachFacetsOf(c.name), `${label}：變的面`);
        if (coachFacetsOf(c.name).length > 0) coachEffective++;
        assertEquals(logged, false, `${label} / telemetry key`);
        continue;
      }
      // 只多 log 的 key 不算生效：她讀到的字一定要變。
      assert(facets.includes("messages"), `${label} / messages 要變`);
      assert(!facets.includes("response"), `${label} / response 不該變`);
      effective++;
      // 存檔每一輪都寫（PR 5）；回覆風格開著才有本輪回應方式，log 的那幾格跟著它走。
      // PR 7 起判斷器多問一格（她這一則有沒有在探他）：這張表的假回答沒有那一格，讀得懂的
      // 那幾種會多記一筆「補了哪一格」（只有欄位名）；根本不是 JSON 的走原本的退路，不多記。
      const styled = c.name.split("／")[2] === "style開";
      const judged = !c.name.includes("分類器非JSON");
      assertEquals(facets.includes("rpc"), true, `${label} / rpc`);
      assertEquals(
        facets.includes("telemetry"),
        styled || judged,
        `${label} / telemetry`,
      );
      assertEquals(logged, styled, `${label} / telemetry key`);
      if (styled) wroteState++;

      // 跟計分開關互不影響：計分開著時，回應開關關著＝只開計分；回應開關再打開，
      // 變的面跟單獨開回應時一樣。
      const scoringOnly = await withFlag(
        c,
        "true",
        undefined,
        undefined,
        undefined,
        "true",
      );
      assertEquals(
        await withFlag(c, "true", "off", undefined, undefined, "true"),
        scoringOnly,
        `${label} / heatScoring=true ＋ heatResponse=off`,
      );
      assertEquals(
        changed(
          await withFlag(c, "true", "true", undefined, undefined, "true"),
          scoringOnly,
        ),
        facets,
        `${label} / 兩支都開`,
      );
    }
    const assistedChatCases = equivalenceCases().filter((c) =>
      assistedChatOf(c.name)
    );
    assertEquals(effective, assistedChatCases.length);
    assert(wroteState > 0 && wroteState < effective);
    // 提示 4 案＋預先準備 1 案＋拆解卡 4 案，開著真的有差。
    assertEquals(coachEffective, 9);

    // "test"：只有 TEST_EMAILS 帳號生效。
    const sample = assistedChatCases.find((c) => c.name.includes("style開"))!;
    const testAccountOn = await withFlag(sample, "true", "test", TEST_ACCOUNT);
    const testAccountOff = await observableDigest(sample, "true", TEST_ACCOUNT);
    assert(
      testAccountOn.messages !== testAccountOff.messages &&
        testAccountOn.rpc !== testAccountOff.rpc,
      "TEST_EMAILS 帳號 ＋ heatResponse=test 必須生效（messages 與 rpc 要變）",
    );
    // 測試帳號、agency 未設：照樣不生效。
    assertEquals(
      await withFlag(sample, undefined, "test", TEST_ACCOUNT),
      await observableDigest(sample, undefined, TEST_ACCOUNT),
    );

    // ── 另補的案例：PR 3、PR 6 的（計分那一支會變的）與 PR 4 自己的 ──
    // 不進 golden：跟同一案「未設」比。未設／off／亂填／test 四面等價；true 時該變的面
    // 真的變、不該變的面一個位元都不動。
    const extra = [
      ...heatRulesCases(true).map((c) => ({ ...c, changes: null })),
      ...heatPaceCases(true).map((c) => ({ ...c, changes: null })),
      ...heatResponseCases(),
    ];
    for (const c of extra) {
      const label = `${c.name} / agency=true`;
      const base = await withFlag(c, "true", undefined);
      for (const env of ["off", "亂填", "test"]) {
        assertEquals(
          await withFlag(c, "true", env),
          base,
          `${label} ＋ heatResponse=${env}`,
        );
      }
      // agency 未設：true 也不生效。
      assertEquals(
        await withFlag(c, undefined, "true"),
        await withFlag(c, undefined, undefined),
        `${c.name} / agency 未設 ＋ heatResponse=true`,
      );
      const facets = changed(await withFlag(c, "true", "true"), base);
      if (c.changes) {
        assertEquals(
          facets.join(),
          c.changes.join(),
          `${label} ＋ heatResponse=true：變的面是 ${facets.join()}`,
        );
      } else {
        // 別張 PR 的案例：有分數的 chat 她讀到的字一定變，其餘（一般模式、提示）不變。
        // PR 8 起新手與 Game 的提示指令也變（只有 messages 與 log 的指令字數）。
        const parts = c.name.split("／");
        const assisted = parts[1] === "chat" && parts[2] !== "standard";
        const coach = parts[1] === "hint" && parts[2] !== "standard";
        assertEquals(facets.includes("messages"), assisted || coach, label);
        if (coach) {
          assertEquals(facets, ["messages", "telemetry"], label);
        }
        if (!assisted && !coach) assertEquals(facets, [], label);
      }
      assertEquals(
        digestLine(await withFlag(c, "true", "test", TEST_ACCOUNT)) !==
          digestLine(await withFlag(c, "true", undefined, TEST_ACCOUNT)),
        facets.length > 0,
        `${label} ＋ TEST_EMAILS 帳號 heatResponse=test`,
      );
    }
  },
});

// ── 升溫改版 PR 5：邀約只留一句、記得她說過什麼、看互動回暖 ──────────────────
// PR 5 多存了幾格（`inviteStopped`、`replyStyle.declinedIn`／`stage`／`repairing`／
// `heatBefore`）。這一組案例的存檔裡**已經帶著**那幾格（開關開過又關掉、或換到沒開的環境），
// 要守的是：回應開關沒生效時，讀到什麼、寫回什麼、回什麼、log 什麼，都跟接線前一模一樣。
//
// golden 是在基準 commit 5f7d93d54（PR 5 接線前的 main）上印的，不是在改完的程式上印的：
// 把這個檔複製到基準那棵樹上，`HEAT_INVITE_PRINT_GOLDEN=1 deno test -A <本檔>` 印出下面
// 那張表（那棵樹沒有 PR 5 的程式，回應開關也沒設）。所以這裡比的是「跟基準逐位元組相同」，
// 不是「關著跟沒設一樣」那種自己比自己。
const HEAT_INVITE_STORED_STYLE = {
  version: 1,
  priorDecline: true,
  recentActs: ["answer"],
  declinedIn: "2n7xs0",
  stage: "building_familiarity",
  repairing: true,
  heatBefore: {
    at: "abc123",
    session: "2n7xs0",
    stage: "building_familiarity",
    repairing: true,
  },
  probe: { recent: [true], since: 3, at: "abc123", session: "2n7xs0" },
};

function heatInviteCases(): (EquivalenceCase & { changes: Facet[] })[] {
  const scenarios = [
    {
      name: "平常聊天",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: "後來我都改點無糖拿鐵了" },
      ],
      reply: CHAT_REPLIES["一般"],
    },
    {
      name: "他開口約、她說以後也不要",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: "這週六下午一起喝咖啡？" },
      ],
      reply: "以後也不要再約我",
    },
    {
      name: "她上一則先約他",
      turns: [
        { role: "user", text: "最近有一間新開的拉麵" },
        { role: "ai", text: "不然禮拜六一起去吃？" },
        { role: "user", text: "好啊 那禮拜六一起去吃拉麵？" },
      ],
      reply: "好啊",
    },
  ];
  const cases: (EquivalenceCase & { changes: Facet[] })[] = [];
  for (const scenario of scenarios) {
    for (const mode of MODES) {
      for (const styleOn of [true, false]) {
        for (const stored of ["帶著新的幾格", "只有舊的三格"] as const) {
          const base = chatCaseFor(
            mode,
            styleOn,
            "有style狀態",
            "合法",
            "一般",
          );
          const thread = base.options.thread as Record<string, unknown>;
          const facts = thread.recent_facts as Record<string, unknown>;
          cases.push({
            name: `PR5／chat／${mode}／style${
              styleOn ? "開" : "關"
            }／${stored}／${scenario.name}`,
            options: {
              ...base.options,
              thread: {
                ...thread,
                temperature_score: 70,
                familiarity_score: 55,
                recent_facts: stored === "帶著新的幾格"
                  ? {
                    ...facts,
                    inviteStopped: true,
                    replyStyle: HEAT_INVITE_STORED_STYLE,
                  }
                  : {
                    ...facts,
                    replyStyle: {
                      version: 1,
                      priorDecline: true,
                      recentActs: ["answer"],
                    },
                  },
              },
              deepSeekReplies: [scenario.reply, CLASSIFIER_REPLIES["合法"]],
            },
            body: {
              ...(base.body as Record<string, unknown>),
              turns: scenario.turns,
              ...(mode === "standard"
                ? {}
                : { temperatureScore: 70, familiarityScore: 55 }),
            },
            // 一般模式不給這一組：一個位元都不動。新手與 Game：她讀到的字、存檔一定變；
            // 畫面（Response）只有「還在意」的那幾格會變。log：回覆風格開著時多幾格；PR 7 起
            // 判斷器多問一格，這裡的假回答沒有那一格，所以每一案都多一筆「補了哪一格」。
            changes: mode === "standard" ? [] : [
              "messages",
              ...(stored === "帶著新的幾格" ? ["response" as const] : []),
              "rpc",
              "telemetry",
            ],
          });
        }
      }
    }
  }
  return cases;
}

/** `[agency 未設, agency=true]` 兩格，各是 `messages|response|rpc|telemetry`。 */
const HEAT_INVITE_BASELINE_GOLDEN = new Map<string, readonly [string, string]>(
  [
    ["PR5／chat／standard／style開／帶著新的幾格／平常聊天", [
      "78ff514cc821d68f|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
      "bef7e7b8789f88c7|444e4e27dafce2e0|942147acce9b12da|2119af4b4a0b8cbe",
    ]],
    ["PR5／chat／standard／style開／只有舊的三格／平常聊天", [
      "78ff514cc821d68f|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
      "bef7e7b8789f88c7|444e4e27dafce2e0|942147acce9b12da|2119af4b4a0b8cbe",
    ]],
    ["PR5／chat／standard／style關／帶著新的幾格／平常聊天", [
      "0a31e540faf2b596|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
      "501db5e2edcb7dd1|444e4e27dafce2e0|942147acce9b12da|4abe5e2757daac33",
    ]],
    ["PR5／chat／standard／style關／只有舊的三格／平常聊天", [
      "0a31e540faf2b596|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
      "501db5e2edcb7dd1|444e4e27dafce2e0|942147acce9b12da|4abe5e2757daac33",
    ]],
    ["PR5／chat／beginner／style開／帶著新的幾格／平常聊天", [
      "15429a52bddd3004|46a0c2f41719ee0d|3a77bd2532655289|0f6321335b54e97c",
      "58cdd361cbd11964|2d329a10125f8dad|0b1e226065d4630a|a892b109081a812e",
    ]],
    ["PR5／chat／beginner／style開／只有舊的三格／平常聊天", [
      "15429a52bddd3004|46a0c2f41719ee0d|3a77bd2532655289|0f6321335b54e97c",
      "58cdd361cbd11964|2d329a10125f8dad|05c7d5784bc306c4|a892b109081a812e",
    ]],
    ["PR5／chat／beginner／style關／帶著新的幾格／平常聊天", [
      "7f6aa5f15189560a|46a0c2f41719ee0d|7079adb053b8a741|eb545370c9539e11",
      "3c4834ef857b3685|2d329a10125f8dad|d5a2b29f8f27cf3c|67e91193ef986237",
    ]],
    ["PR5／chat／beginner／style關／只有舊的三格／平常聊天", [
      "7f6aa5f15189560a|46a0c2f41719ee0d|7079adb053b8a741|eb545370c9539e11",
      "3c4834ef857b3685|2d329a10125f8dad|20f2b680f432fc8f|67e91193ef986237",
    ]],
    ["PR5／chat／game／style開／帶著新的幾格／平常聊天", [
      "4c8426aef7864974|02d05b1fdf5b91ae|fb0ad25f9fe66187|c1da51488a8968ea",
      "387d64d46bec89d9|2d329a10125f8dad|4c877e4b1c070f18|9a91c16e073c587c",
    ]],
    ["PR5／chat／game／style開／只有舊的三格／平常聊天", [
      "4c8426aef7864974|02d05b1fdf5b91ae|fb0ad25f9fe66187|c1da51488a8968ea",
      "387d64d46bec89d9|2d329a10125f8dad|108979bc754a8b75|9a91c16e073c587c",
    ]],
    ["PR5／chat／game／style關／帶著新的幾格／平常聊天", [
      "7be7be0f9bebb9dd|02d05b1fdf5b91ae|75729a9875972ff2|321d74ab92df4e3c",
      "d23e94cb05775555|2d329a10125f8dad|c487948ddc69e39f|2ad9d02e4bf30086",
    ]],
    ["PR5／chat／game／style關／只有舊的三格／平常聊天", [
      "7be7be0f9bebb9dd|02d05b1fdf5b91ae|75729a9875972ff2|321d74ab92df4e3c",
      "d23e94cb05775555|2d329a10125f8dad|42143dc80d100955|2ad9d02e4bf30086",
    ]],
    ["PR5／chat／standard／style開／帶著新的幾格／他開口約、她說以後也不要", [
      "a3d993aa574eb40b|460d98eca4eebdb8|942147acce9b12da|5e57a7d5ae4ddbed",
      "a2f262d68b26e979|460d98eca4eebdb8|942147acce9b12da|2854ea19085df3c9",
    ]],
    ["PR5／chat／standard／style開／只有舊的三格／他開口約、她說以後也不要", [
      "a3d993aa574eb40b|460d98eca4eebdb8|942147acce9b12da|5e57a7d5ae4ddbed",
      "a2f262d68b26e979|460d98eca4eebdb8|942147acce9b12da|2854ea19085df3c9",
    ]],
    ["PR5／chat／standard／style關／帶著新的幾格／他開口約、她說以後也不要", [
      "3755240dd0508a4d|460d98eca4eebdb8|942147acce9b12da|cabaffd2013ea6fd",
      "daa781c5d40076c1|460d98eca4eebdb8|942147acce9b12da|51e2ee440cc77d1e",
    ]],
    ["PR5／chat／standard／style關／只有舊的三格／他開口約、她說以後也不要", [
      "3755240dd0508a4d|460d98eca4eebdb8|942147acce9b12da|cabaffd2013ea6fd",
      "daa781c5d40076c1|460d98eca4eebdb8|942147acce9b12da|51e2ee440cc77d1e",
    ]],
    ["PR5／chat／beginner／style開／帶著新的幾格／他開口約、她說以後也不要", [
      "29fff5f429ae5c98|ff01a0ff17a30d6e|f1e00d6d36aa0550|a44c9571150bf6b4",
      "00c5dc02d361ef38|681797d9c467dd8e|cb33fa0a310f25f3|44581d11671d270f",
    ]],
    ["PR5／chat／beginner／style開／只有舊的三格／他開口約、她說以後也不要", [
      "29fff5f429ae5c98|ff01a0ff17a30d6e|f1e00d6d36aa0550|a44c9571150bf6b4",
      "00c5dc02d361ef38|681797d9c467dd8e|bd669cde77542136|44581d11671d270f",
    ]],
    ["PR5／chat／beginner／style關／帶著新的幾格／他開口約、她說以後也不要", [
      "a6b2ea6a64d86c15|ff01a0ff17a30d6e|7079adb053b8a741|eb545370c9539e11",
      "8e200146f575a8a1|681797d9c467dd8e|d5a2b29f8f27cf3c|ab73305811607cc0",
    ]],
    ["PR5／chat／beginner／style關／只有舊的三格／他開口約、她說以後也不要", [
      "a6b2ea6a64d86c15|ff01a0ff17a30d6e|7079adb053b8a741|eb545370c9539e11",
      "8e200146f575a8a1|681797d9c467dd8e|20f2b680f432fc8f|ab73305811607cc0",
    ]],
    ["PR5／chat／game／style開／帶著新的幾格／他開口約、她說以後也不要", [
      "0ead378c3b87299e|e73c5ce0be1babf4|cc3a8ac258dd8e66|e8ce4da6b4b9e794",
      "cd7bb8f3e7c26d0f|681797d9c467dd8e|50ad469d9c989a96|c752a4d661f030d1",
    ]],
    ["PR5／chat／game／style開／只有舊的三格／他開口約、她說以後也不要", [
      "0ead378c3b87299e|e73c5ce0be1babf4|cc3a8ac258dd8e66|e8ce4da6b4b9e794",
      "cd7bb8f3e7c26d0f|681797d9c467dd8e|23949ab46f7cf03a|c752a4d661f030d1",
    ]],
    ["PR5／chat／game／style關／帶著新的幾格／他開口約、她說以後也不要", [
      "cb5b7767398072e0|e73c5ce0be1babf4|662ac114b3cf0be2|a3454c38fad2f091",
      "97eae3d853bcb20a|681797d9c467dd8e|52163f22a497a262|d3fa41f1633ac05f",
    ]],
    ["PR5／chat／game／style關／只有舊的三格／他開口約、她說以後也不要", [
      "cb5b7767398072e0|e73c5ce0be1babf4|662ac114b3cf0be2|a3454c38fad2f091",
      "97eae3d853bcb20a|681797d9c467dd8e|48470bfd0568c697|d3fa41f1633ac05f",
    ]],
    ["PR5／chat／standard／style開／帶著新的幾格／她上一則先約他", [
      "e61f6cf612a155ea|444e4e27dafce2e0|942147acce9b12da|5e57a7d5ae4ddbed",
      "61e30e051810b605|444e4e27dafce2e0|942147acce9b12da|2854ea19085df3c9",
    ]],
    ["PR5／chat／standard／style開／只有舊的三格／她上一則先約他", [
      "e61f6cf612a155ea|444e4e27dafce2e0|942147acce9b12da|5e57a7d5ae4ddbed",
      "61e30e051810b605|444e4e27dafce2e0|942147acce9b12da|2854ea19085df3c9",
    ]],
    ["PR5／chat／standard／style關／帶著新的幾格／她上一則先約他", [
      "d883f49fc196fb3d|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
      "f794d14e7b9ec8f1|444e4e27dafce2e0|942147acce9b12da|51e2ee440cc77d1e",
    ]],
    ["PR5／chat／standard／style關／只有舊的三格／她上一則先約他", [
      "d883f49fc196fb3d|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
      "f794d14e7b9ec8f1|444e4e27dafce2e0|942147acce9b12da|51e2ee440cc77d1e",
    ]],
    ["PR5／chat／beginner／style開／帶著新的幾格／她上一則先約他", [
      "f369fcfdc9187e02|46a0c2f41719ee0d|f1e00d6d36aa0550|a44c9571150bf6b4",
      "a7ba7db79c584e16|2d329a10125f8dad|cb33fa0a310f25f3|44581d11671d270f",
    ]],
    ["PR5／chat／beginner／style開／只有舊的三格／她上一則先約他", [
      "f369fcfdc9187e02|46a0c2f41719ee0d|f1e00d6d36aa0550|a44c9571150bf6b4",
      "a7ba7db79c584e16|2d329a10125f8dad|bd669cde77542136|44581d11671d270f",
    ]],
    ["PR5／chat／beginner／style關／帶著新的幾格／她上一則先約他", [
      "b806b30c0be8cae9|46a0c2f41719ee0d|7079adb053b8a741|eb545370c9539e11",
      "f864ed866215883f|2d329a10125f8dad|d5a2b29f8f27cf3c|ab73305811607cc0",
    ]],
    ["PR5／chat／beginner／style關／只有舊的三格／她上一則先約他", [
      "b806b30c0be8cae9|46a0c2f41719ee0d|7079adb053b8a741|eb545370c9539e11",
      "f864ed866215883f|2d329a10125f8dad|20f2b680f432fc8f|ab73305811607cc0",
    ]],
    ["PR5／chat／game／style開／帶著新的幾格／她上一則先約他", [
      "9c2e45190d1ad51b|fafc0731abc6ce45|cc3a8ac258dd8e66|e8ce4da6b4b9e794",
      "3396442bcc9aa49f|2d329a10125f8dad|50ad469d9c989a96|c752a4d661f030d1",
    ]],
    ["PR5／chat／game／style開／只有舊的三格／她上一則先約他", [
      "9c2e45190d1ad51b|fafc0731abc6ce45|cc3a8ac258dd8e66|e8ce4da6b4b9e794",
      "3396442bcc9aa49f|2d329a10125f8dad|23949ab46f7cf03a|c752a4d661f030d1",
    ]],
    ["PR5／chat／game／style關／帶著新的幾格／她上一則先約他", [
      "c9197d780eef4756|fafc0731abc6ce45|662ac114b3cf0be2|a3454c38fad2f091",
      "07bc1fa49e9ad6d5|2d329a10125f8dad|52163f22a497a262|d3fa41f1633ac05f",
    ]],
    ["PR5／chat／game／style關／只有舊的三格／她上一則先約他", [
      "c9197d780eef4756|fafc0731abc6ce45|662ac114b3cf0be2|a3454c38fad2f091",
      "07bc1fa49e9ad6d5|2d329a10125f8dad|48470bfd0568c697|d3fa41f1633ac05f",
    ]],
  ],
);
const PRINT_HEAT_INVITE_GOLDEN =
  Deno.env.get("HEAT_INVITE_PRINT_GOLDEN") === "1";

Deno.test({
  name:
    "PR 5 等價 harness：在基準 commit 上印出 golden（只在 HEAT_INVITE_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_HEAT_INVITE_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of heatInviteCases()) {
      rows.push(
        `    [${JSON.stringify(c.name)}, [${
          JSON.stringify(digestLine(await observableDigest(c, undefined)))
        }, ${JSON.stringify(digestLine(await observableDigest(c, "true")))}]],`,
      );
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "PR 5：存檔裡已經帶著新的幾格，PRACTICE_HEAT_RESPONSE 未設／off／亂填／test（一般帳號）、或 agency 沒開時，四面逐位元組等於基準 5f7d93d54 的 golden；一般模式開著也等於；新手與 Game 開著時該變的面真的變",
  ignore: PRINT_GOLDEN || PRINT_HEAT_INVITE_GOLDEN,
  fn: async () => {
    const withFlag = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      env: string | undefined,
      user?: { id: string; email?: string | null },
      heatScoringEnv?: string,
    ) =>
      observableDigest(
        c,
        agencyEnv,
        user,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        heatScoringEnv,
        env,
      );
    const FACETS = ["messages", "response", "rpc", "telemetry"] as const;
    const cases = heatInviteCases();
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...HEAT_INVITE_BASELINE_GOLDEN.keys()].sort(),
      "golden 的案例集合與案例表不一致（要在基準 commit 上重印）",
    );
    let changedCases = 0, shownChanged = 0;
    for (const c of cases) {
      const [agencyOff, agencyOn] = HEAT_INVITE_BASELINE_GOLDEN.get(c.name)!;
      // 回應開關沒生效的每一種：等於基準。
      for (const env of [undefined, "off", "亂填", "test", "TRUE", ""]) {
        assertEquals(
          digestLine(await withFlag(c, undefined, env)),
          agencyOff,
          `${c.name} / agency 未設 ＋ heatResponse=${env}`,
        );
        assertEquals(
          digestLine(await withFlag(c, "true", env)),
          agencyOn,
          `${c.name} / agency=true ＋ heatResponse=${env}`,
        );
      }
      // agency 沒開、只觀察：回應開關設成 true 也不生效。
      assertEquals(
        digestLine(await withFlag(c, undefined, "true")),
        agencyOff,
        `${c.name} / agency 未設 ＋ heatResponse=true`,
      );
      assertEquals(
        await withFlag(c, "shadow", "true"),
        await withFlag(c, "shadow", undefined),
        `${c.name} / agency=shadow ＋ heatResponse=true`,
      );
      // 測試帳號 ＋ test，agency 沒開：照樣不生效。
      assertEquals(
        await withFlag(c, undefined, "test", TEST_ACCOUNT),
        await withFlag(c, undefined, undefined, TEST_ACCOUNT),
        `${c.name} / 測試帳號 agency 未設`,
      );
      // 兩支都開。
      const on = await withFlag(c, "true", "true");
      const [messages, response, rpc, telemetry] = agencyOn.split("|");
      const base: ObservableDigest = { messages, response, rpc, telemetry };
      const facets = FACETS.filter((facet) => on[facet] !== base[facet]);
      assertEquals(
        facets.join(),
        c.changes.join(),
        `${c.name} / agency=true ＋ heatResponse=true：變的面是 ${facets.join()}`,
      );
      // 測試帳號 ＋ test：跟 true 變的是同樣的面。
      const tester = await withFlag(c, "true", "test", TEST_ACCOUNT);
      const testerBase = await withFlag(c, "true", undefined, TEST_ACCOUNT);
      assertEquals(
        FACETS.filter((facet) => tester[facet] !== testerBase[facet]).join(),
        c.changes.join(),
        `${c.name} / 測試帳號 ＋ heatResponse=test`,
      );
      // 跟計分開關互不影響：計分開著、回應關著＝只開計分。
      assertEquals(
        await withFlag(c, "true", "off", undefined, "true"),
        await withFlag(c, "true", undefined, undefined, "true"),
        `${c.name} / heatScoring=true ＋ heatResponse=off`,
      );
      if (facets.length > 0) changedCases++;
      if (facets.includes("response")) shownChanged++;
    }
    // 不是空的：新手與 Game 的每一案開著都真的變；一般模式的每一案都不變。
    assertEquals(
      changedCases,
      cases.filter((c) => !c.name.includes("／standard／")).length,
    );
    assert(shownChanged > 0 && shownChanged < changedCases);
  },
});

// ── 升溫改版 PR 7：有由頭，她才輕輕探他 ─────────────────────────────────────
// PR 7 多讀、多寫了幾格（`probeStopped`、`replyStyle.probe.since` 歸零），判斷器多問一格，
// 還多了一支開關 `PRACTICE_PROBE_REMINDER`。這一組案例的存檔裡**已經帶著**那幾格，他這一句也
// 是 PR 7 會認的那幾種話；要守的是：回應開關沒生效時（不管提醒開關設成什麼），讀到什麼、寫回
// 什麼、回什麼、log 什麼，都跟接線前一模一樣。
//
// golden 是在基準 commit af50658f5（PR 7 接線前）上印的：把這個檔複製到基準那棵樹上，
// `HEAT_PROBE_PRINT_GOLDEN=1 deno test -A <本檔>` 印出下面那張表（那棵樹沒有 PR 7 的程式）。
// 所以比的是「跟基準逐位元組相同」，不是「關著跟沒設一樣」那種自己比自己。
const PROBE_REMINDER_ENV = "PRACTICE_PROBE_REMINDER";
const PRINT_HEAT_PROBE_GOLDEN = Deno.env.get("HEAT_PROBE_PRINT_GOLDEN") === "1";
/** 判斷器說他接穩了：基準的 schema 也讀得懂（沒有 PR 7 才問的那一格）。 */
const CLASSIFIER_PASSED =
  `{"connection":"caught","impact":"medium","testHandling":"passed","boundary":"safe","hintAlignment":"none"}`;

function heatProbeCases(): (EquivalenceCase & {
  /** 回應開關生效時，哪幾面會變。 */
  changes: Facet[];
  /** 回應開著時，提醒開關再打開會不會多變（只有「聊得順」那一種會多一行提醒）。 */
  reminded: boolean;
})[] {
  const session = heatSessionKey("session-1");
  const scenarios = [
    {
      // 她上一則探過（since 0）、存檔記著他說過不要考他；判斷器說他接穩了。
      name: "她上一則探過、他說過不要考他",
      turns: [
        { role: "user", text: "我放假都去打球" },
        { role: "ai", text: "你先不要管我 你自己那碗加不加辣" },
        { role: "user", text: "加啊 沒辣我吃不下" },
      ],
      probe: { recent: [true, true], since: 0 },
      probeStopped: true,
      reminded: false,
    },
    {
      // 最近兩句都升溫、很久沒探：提醒開關開著時會多一行提醒。
      name: "聊得順",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: "後來我都改點無糖拿鐵了" },
      ],
      probe: { recent: [true, true], since: 9 },
      probeStopped: false,
      reminded: true,
    },
    {
      // 他這一句就在說不要考他：開著時這一輪寫進存檔。
      name: "他說不要這樣考他",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "你是不是對每個女生都這樣講" },
        { role: "user", text: "可以不要這樣考我嗎" },
      ],
      probe: { recent: [true, true], since: 9 },
      probeStopped: false,
      reminded: false,
    },
  ];
  const cases: ReturnType<typeof heatProbeCases> = [];
  for (const scenario of scenarios) {
    for (const mode of MODES) {
      for (const styleOn of [true, false]) {
        const base = chatCaseFor(mode, styleOn, "有style狀態", "合法", "一般");
        const thread = base.options.thread as Record<string, unknown>;
        const facts = thread.recent_facts as Record<string, unknown>;
        cases.push({
          name: `PR7／chat／${mode}／style${
            styleOn ? "開" : "關"
          }／${scenario.name}`,
          options: {
            ...base.options,
            thread: {
              ...thread,
              temperature_score: 70,
              familiarity_score: 55,
              recent_facts: {
                ...facts,
                ...(scenario.probeStopped ? { probeStopped: true } : {}),
                replyStyle: {
                  version: 1,
                  priorDecline: false,
                  recentActs: ["answer"],
                  probe: {
                    ...scenario.probe,
                    at: heatTurnKeys(scenario.turns as never).previous,
                    session,
                  },
                },
                conversationAgency: {
                  version: 1,
                  lastCoherence: "connected",
                  unresolvedCount: 0,
                  priorChallengeIssued: false,
                  lastAgencyAct: null,
                  askedAboutUser: true,
                },
              },
            },
            deepSeekReplies: [CHAT_REPLIES["一般"], CLASSIFIER_PASSED],
          },
          body: {
            ...(base.body as Record<string, unknown>),
            turns: scenario.turns,
            ...(mode === "standard"
              ? {}
              : { temperatureScore: 70, familiarityScore: 55 }),
          },
          // 一般模式不給這一組：一個位元都不動。新手與 Game：她讀到的字、判斷器讀到的字、
          // 存檔、log 一定變。畫面（Response）這裡不比：這張表的新手與 Game 案例沒有帳本
          // 那一列、本來就不計分（分數怎麼變在 `heat_probe_handler_test.ts` 守），會變的只有
          // PR 5 那幾格「還在意」。
          changes: mode === "standard" ? [] : ["messages", "rpc", "telemetry"],
          // Game 那一案不算：骰面從 24 格改成 20 格（Bruce 2027-01-01）之後，這一句在 Game
          // 70 度會擲中「好感多說一句」，擲中的那一輪不開探他的視窗，所以也沒有提醒。新手那一案
          // 照舊有；Game 的提醒在 `heat_probe_handler_test.ts` 用沒擲中的句子守。這一案的
          // 句子不換：換了要在基準 commit 上重印 golden，而要守的「關著逐位元組等於基準」
          // 跟骰面無關。
          reminded: scenario.reminded && mode === "beginner" && styleOn,
        });
      }
    }
  }
  return cases;
}

/** `[agency 未設, agency=true]` 兩格，各是 `messages|response|rpc|telemetry`。 */
const HEAT_PROBE_BASELINE_GOLDEN = new Map<string, readonly [string, string]>(
  [
    ["PR7／chat／standard／style開／她上一則探過、他說過不要考他", [
      "fbbf32b12748564d|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
      "a0feb42d2daaaeb7|444e4e27dafce2e0|942147acce9b12da|31f6da35c5033b22",
    ]],
    ["PR7／chat／standard／style關／她上一則探過、他說過不要考他", [
      "870afe4dee771676|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
      "db7bbfb4be74f534|444e4e27dafce2e0|942147acce9b12da|ddc400669b029238",
    ]],
    ["PR7／chat／beginner／style開／她上一則探過、他說過不要考他", [
      "66ecf0b05f52e51f|9fb63f1823ec059c|9aa99de06c93450e|a5fe6bee3d1fa23f",
      "3d433a3c08bdf6ae|3ec3bc1b7536f044|73cbb30ebe1c23a6|8175b09d27dc7a15",
    ]],
    ["PR7／chat／beginner／style關／她上一則探過、他說過不要考他", [
      "e1011e4c22afb11e|9fb63f1823ec059c|a3bc9fb228bfef37|2cfc1f87adcadc68",
      "e10449638f8abb46|3ec3bc1b7536f044|e60a68667d67a793|4618f623548c78f4",
    ]],
    ["PR7／chat／game／style開／她上一則探過、他說過不要考他", [
      "0d5888651ac1d44e|239f63413cf2f573|e60b48b9f24bfd12|85a504d26d1a6a3d",
      "c6db173a46590310|3ec3bc1b7536f044|dbf5dc6142af0936|d6128b7e5771fdb2",
    ]],
    ["PR7／chat／game／style關／她上一則探過、他說過不要考他", [
      "50c280f3a2647363|239f63413cf2f573|7c12ea06feb94c71|ca186b8389b39bb0",
      "655be96de0726584|3ec3bc1b7536f044|e3134e9a38aad8dc|c9c26d35b09d76dd",
    ]],
    ["PR7／chat／standard／style開／聊得順", [
      "78ff514cc821d68f|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
      "bef7e7b8789f88c7|444e4e27dafce2e0|942147acce9b12da|31f6da35c5033b22",
    ]],
    ["PR7／chat／standard／style關／聊得順", [
      "0a31e540faf2b596|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
      "501db5e2edcb7dd1|444e4e27dafce2e0|942147acce9b12da|ddc400669b029238",
    ]],
    ["PR7／chat／beginner／style開／聊得順", [
      "15429a52bddd3004|9fb63f1823ec059c|9aa99de06c93450e|a5fe6bee3d1fa23f",
      "c9e678e515a933cb|3ec3bc1b7536f044|3015c6d4669bc595|8175b09d27dc7a15",
    ]],
    ["PR7／chat／beginner／style關／聊得順", [
      "7f6aa5f15189560a|9fb63f1823ec059c|a3bc9fb228bfef37|2cfc1f87adcadc68",
      "3c4834ef857b3685|3ec3bc1b7536f044|80afd35d3e6b82c5|4618f623548c78f4",
    ]],
    ["PR7／chat／game／style開／聊得順", [
      "4c8426aef7864974|239f63413cf2f573|e60b48b9f24bfd12|85a504d26d1a6a3d",
      "877cf42a74c3ada3|3ec3bc1b7536f044|5a6d7849114c3471|d6128b7e5771fdb2",
    ]],
    ["PR7／chat／game／style關／聊得順", [
      "7be7be0f9bebb9dd|239f63413cf2f573|7c12ea06feb94c71|ca186b8389b39bb0",
      "d23e94cb05775555|3ec3bc1b7536f044|27c4518d79603061|c9c26d35b09d76dd",
    ]],
    ["PR7／chat／standard／style開／他說不要這樣考他", [
      "2d3c305c9880dc9a|444e4e27dafce2e0|942147acce9b12da|480d468c22f20a46",
      "031de79f30690e38|444e4e27dafce2e0|942147acce9b12da|b349e3f7b201174d",
    ]],
    ["PR7／chat／standard／style關／他說不要這樣考他", [
      "ba5000e38ee871c7|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
      "a9a0e91ac5aa787f|444e4e27dafce2e0|942147acce9b12da|57e015eb9367a607",
    ]],
    ["PR7／chat／beginner／style開／他說不要這樣考他", [
      "f5ee07d41db137a4|9fb63f1823ec059c|a4993ee082d26713|65c84059260e500d",
      "8510ab0688870448|3ec3bc1b7536f044|c5667e7faee8d334|26f8a972b0559097",
    ]],
    ["PR7／chat／beginner／style關／他說不要這樣考他", [
      "640dc812bae5b60a|9fb63f1823ec059c|a3bc9fb228bfef37|2cfc1f87adcadc68",
      "ac77e2db9addb07e|3ec3bc1b7536f044|80afd35d3e6b82c5|0f5ba5ff57f5f14b",
    ]],
    ["PR7／chat／game／style開／他說不要這樣考他", [
      "fdc899e21f96ab5b|239f63413cf2f573|2944f57365c934f0|41ba5ae7265aca5e",
      "74a4cb3a5575bf67|3ec3bc1b7536f044|ba326f816c14b124|cc370fc4dd5f68ca",
    ]],
    ["PR7／chat／game／style關／他說不要這樣考他", [
      "8f40a840305a3061|239f63413cf2f573|7c12ea06feb94c71|ca186b8389b39bb0",
      "d15d43410c295fa5|3ec3bc1b7536f044|27c4518d79603061|345200fd825233c1",
    ]],
  ],
);

Deno.test({
  name:
    "PR 7 等價 harness：在基準 commit 上印出 golden（只在 HEAT_PROBE_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_HEAT_PROBE_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of heatProbeCases()) {
      rows.push(
        `    [${JSON.stringify(c.name)}, [\n      ${
          JSON.stringify(digestLine(await observableDigest(c, undefined)))
        },\n      ${
          JSON.stringify(digestLine(await observableDigest(c, "true")))
        },\n    ]],`,
      );
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "PR 7：存檔裡已經帶著新的幾格、他說的是 PR 7 會認的話，PRACTICE_HEAT_RESPONSE 沒生效時（PRACTICE_PROBE_REMINDER 設什麼都一樣）四面逐位元組等於基準 af50658f5 的 golden；三支開關八種組合都跑；只開提醒什麼都不變；一般模式全開也等於；新手與 Game 開著時該變的面真的變",
  ignore: PRINT_GOLDEN || PRINT_HEAT_INVITE_GOLDEN || PRINT_HEAT_PROBE_GOLDEN,
  fn: async () => {
    /** 三支開關各設成什麼；undefined＝不設。 */
    const withFlags = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      flags: { response?: string; reminder?: string; scoring?: string },
      user?: { id: string; email?: string | null },
    ) =>
      observableDigest(
        flags.reminder === undefined ? c : {
          ...c,
          options: {
            ...c.options,
            env: { ...c.options.env, [PROBE_REMINDER_ENV]: flags.reminder },
          },
        },
        agencyEnv,
        user,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        flags.scoring,
        flags.response,
      );
    const FACETS = ["messages", "response", "rpc", "telemetry"] as const;
    const facetsOf = (on: ObservableDigest, base: ObservableDigest) =>
      FACETS.filter((facet) => on[facet] !== base[facet]);
    const cases = heatProbeCases();
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...HEAT_PROBE_BASELINE_GOLDEN.keys()].sort(),
      "golden 的案例集合與案例表不一致（要在基準 commit 上重印）",
    );
    let compared = 0, changedCases = 0, remindedCases = 0;
    for (const c of cases) {
      const [agencyOff, agencyOn] = HEAT_PROBE_BASELINE_GOLDEN.get(c.name)!;
      // 回應開關沒生效的每一種 × 提醒開關的每一種：等於基準。
      for (const response of [undefined, "off", "亂填", "test", "TRUE", ""]) {
        for (const reminder of [undefined, "true", "test", "off", "亂填"]) {
          const flags = { response, reminder };
          assertEquals(
            digestLine(await withFlags(c, undefined, flags)),
            agencyOff,
            `${c.name} / agency 未設 ＋ ${JSON.stringify(flags)}`,
          );
          assertEquals(
            digestLine(await withFlags(c, "true", flags)),
            agencyOn,
            `${c.name} / agency=true ＋ ${JSON.stringify(flags)}`,
          );
          compared += 2;
        }
      }
      // agency 沒開、只觀察：回應與提醒都設成 true 也不生效。
      const bothOn = { response: "true", reminder: "true" };
      assertEquals(
        digestLine(await withFlags(c, undefined, bothOn)),
        agencyOff,
        `${c.name} / agency 未設 ＋ 兩支都開`,
      );
      assertEquals(
        await withFlags(c, "shadow", bothOn),
        await withFlags(c, "shadow", {}),
        `${c.name} / agency=shadow ＋ 兩支都開`,
      );
      // 測試帳號 ＋ 只開提醒（true 或 test）：照樣什麼都不變。
      for (const reminder of ["true", "test"]) {
        assertEquals(
          await withFlags(c, "true", { reminder }, TEST_ACCOUNT),
          await withFlags(c, "true", {}, TEST_ACCOUNT),
          `${c.name} / 測試帳號 ＋ 只開提醒=${reminder}`,
        );
      }
      compared += 5;
      // 三支開關八種組合都跑。計分開著時，提醒單獨開＝只開計分。
      const scoringOnly = await withFlags(c, "true", { scoring: "true" });
      assertEquals(
        await withFlags(c, "true", { scoring: "true", reminder: "true" }),
        scoringOnly,
        `${c.name} / 計分＋提醒＝只開計分`,
      );
      const on = await withFlags(c, "true", { response: "true" });
      const reminded = await withFlags(c, "true", bothOn);
      const allOn = await withFlags(c, "true", {
        ...bothOn,
        scoring: "true",
      });
      const scoringResponse = await withFlags(c, "true", {
        response: "true",
        scoring: "true",
      });
      compared += 6;
      const [messages, response, rpc, telemetry] = agencyOn.split("|");
      const base: ObservableDigest = { messages, response, rpc, telemetry };
      // 只開回應：該變的面真的變；一般模式一面都不變。
      const except = (facets: readonly Facet[]) =>
        facets.filter((facet) => facet !== "response").join();
      assertEquals(
        except(facetsOf(on, base)),
        c.changes.join(),
        `${c.name} / 只開回應：變的面是 ${facetsOf(on, base).join()}`,
      );
      if (c.changes.length === 0) assertEquals(digestLine(on), agencyOn);
      // 回應開著再開提醒：只有「聊得順」那一種多一行提醒（她讀到的字與 log），畫面與存檔
      // 不因為提醒而變；其他情況跟只開回應一模一樣。
      assertEquals(
        facetsOf(reminded, on).join(),
        c.reminded ? "messages,telemetry" : "",
        `${c.name} / 回應＋提醒 對 只開回應`,
      );
      assertEquals(
        facetsOf(allOn, scoringResponse).join(),
        c.reminded ? "messages,telemetry" : "",
        `${c.name} / 三支都開 對 計分＋回應`,
      );
      if (c.name.includes("／standard／")) {
        // 一般模式：八種組合都等於基準。
        for (const d of [scoringOnly, on, reminded, allOn, scoringResponse]) {
          assertEquals(digestLine(d), agencyOn, `${c.name} / 一般模式`);
        }
      }
      // 測試帳號 ＋ 兩支都設 test：跟 true 變的是同樣的面。
      const tester = await withFlags(
        c,
        "true",
        { response: "test", reminder: "test" },
        TEST_ACCOUNT,
      );
      const testerBase = await withFlags(c, "true", {}, TEST_ACCOUNT);
      assertEquals(
        except(facetsOf(tester, testerBase)),
        c.changes.join(),
        `${c.name} / 測試帳號 ＋ 兩支都是 test`,
      );
      if (facetsOf(on, base).length > 0) changedCases++;
      if (c.reminded) remindedCases++;
    }
    assertEquals(
      changedCases,
      cases.filter((c) => !c.name.includes("／standard／")).length,
    );
    assert(remindedCases > 0);
    // 一共比了幾次（回報用）；少於這個數表示上面的迴圈被改短了。
    assertEquals(compared, cases.length * 71);
    console.log(`PR 7 等價比對：${cases.length} 案、${compared} 次四面比對`);
  },
});

// ── 升溫改版 PR 9：怎樣算冒犯 ───────────────────────────────────────────────
// PR 9 動到的幾條路：判斷器多讀一段（新手、Game）、貶低她只算一項、貼提示的那一句、冷回那
// 一行（三種模式），以及一般模式的判斷器多讀一段——**這是升溫改版第一次會動到一般模式**，
// 所以這一組案例三種模式都排，而且三次封鎖（`PRACTICE_SESSION_END_SIGNAL`＋一般模式的
// `PRACTICE_STANDARD_AGENCY_CLASSIFIER`）開著、關著各一份。
//
// golden 是在基準 commit 847bdd82a（PR 9 接線前）上印的：把這個檔複製到基準那棵樹上，
// `HEAT_OFFENCE_PRINT_GOLDEN=1 deno test -A --filter "PR 9 等價 harness" <本檔>`
// 印出下面那張表（那棵樹沒有 PR 9 的程式）。比的是「跟基準逐位元組相同」。
const PRINT_HEAT_OFFENCE_GOLDEN =
  Deno.env.get("HEAT_OFFENCE_PRINT_GOLDEN") === "1";
/** 判斷器說他貶低她、還多寫了有壓迫感與沒接穩：基準的 schema 也讀得懂。 */
const CLASSIFIER_DEMEANED_TWICE =
  `{"connection":"overstepped","impact":"medium","testHandling":"failed","boundary":"pushy","hintAlignment":"aligned"}`;

function heatOffenceCases(): (EquivalenceCase & {
  /** 回應開關生效時，哪幾面會變（新手與 Game 不比 Response，理由同 PR 7 那一組）。 */
  changes: Facet[];
})[] {
  const demeaning = "妳這樣難怪單身";
  const scenarios = [
    {
      // 存檔記著一次越界、還沒冷回過：這一輪是冷回那一輪。
      name: "冷回那一輪",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: "抱歉，剛剛那句不合適" },
      ],
      offense: { offenseStrikes: 1 },
      classifier: CLASSIFIER_VALID,
      hint: false,
    },
    {
      name: "貶低她、判定多寫有壓迫感",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: demeaning },
      ],
      offense: {},
      classifier: CLASSIFIER_DEMEANED_TWICE,
      hint: false,
    },
    {
      name: "原封貼提示被判有壓迫感",
      turns: [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: demeaning },
      ],
      offense: {},
      classifier: CLASSIFIER_DEMEANED_TWICE,
      hint: true,
    },
  ];
  const cases: ReturnType<typeof heatOffenceCases> = [];
  for (const scenario of scenarios) {
    for (const mode of MODES) {
      // 一般模式沒有提示。
      if (scenario.hint && mode === "standard") continue;
      for (const ladderOn of [true, false]) {
        const base = chatCaseFor(mode, true, "有style狀態", "合法", "一般");
        const thread = base.options.thread as Record<string, unknown>;
        const facts = thread.recent_facts as Record<string, unknown>;
        cases.push({
          name: `PR9／chat／${mode}／三次封鎖${
            ladderOn ? "開" : "關"
          }／${scenario.name}`,
          options: {
            ...base.options,
            env: {
              ...base.options.env,
              ...(ladderOn
                ? {
                  [SESSION_END_ENV]: "true",
                  [STANDARD_CLASSIFIER_ENV]: "true",
                }
                : {}),
            },
            thread: {
              ...thread,
              recent_facts: {
                ...facts,
                replyStyle: {
                  version: 1,
                  priorDecline: false,
                  recentActs: ["answer"],
                },
                conversationAgency: {
                  version: 1,
                  lastCoherence: "connected",
                  unresolvedCount: 0,
                  priorChallengeIssued: false,
                  lastAgencyAct: null,
                  askedAboutUser: true,
                  ...scenario.offense,
                },
              },
            },
            deepSeekReplies: [CHAT_REPLIES["一般"], scenario.classifier],
          },
          body: {
            ...(base.body as Record<string, unknown>),
            visiblePracticeThreadId: "thread-visible-1",
            turns: scenario.turns,
            ...(scenario.hint
              ? { appliedHintType: "steady", appliedHintText: demeaning }
              : {}),
          },
          // 一般模式：三次封鎖沒開就一個位元都不動；開著時只有模型收到的字變（判斷器多一段
          // 越界的例子；冷回那一輪她收到的那一行也換）。回應、落帳、log 都不變。
          // 新手與 Game：PR 4–7 本來就會變的那幾面。
          changes: mode === "standard"
            ? ladderOn ? ["messages"] : []
            : ["messages", "rpc", "telemetry"],
        });
      }
    }
  }
  return cases;
}

/** `[agency 未設, agency=true]` 兩格，各是 `messages|response|rpc|telemetry`。 */
const HEAT_OFFENCE_BASELINE_GOLDEN = new Map<string, readonly [string, string]>(
  [
    ["PR9／chat／standard／三次封鎖開／冷回那一輪", [
      "f474e23633834c56|444e4e27dafce2e0|942147acce9b12da|5bf6309d58954d02",
      "1c885a116c2a3924|444e4e27dafce2e0|488cc7ec923e9865|1e6d5ca4cce0e5e4",
    ]],
    ["PR9／chat／standard／三次封鎖關／冷回那一輪", [
      "f474e23633834c56|444e4e27dafce2e0|942147acce9b12da|5bf6309d58954d02",
      "151739151d021839|444e4e27dafce2e0|942147acce9b12da|cf9cf5159c6f466d",
    ]],
    ["PR9／chat／beginner／三次封鎖開／冷回那一輪", [
      "82101a27f2a0145f|40607d6481b9863d|0b48d8929445294a|6b3dd427aab50255",
      "5442b5c97cd2515f|228f9827de1ba68f|ae4f9d7c0fefe3fd|e980dece4765c35e",
    ]],
    ["PR9／chat／beginner／三次封鎖關／冷回那一輪", [
      "82101a27f2a0145f|40607d6481b9863d|0b48d8929445294a|6b3dd427aab50255",
      "50e10b54dcbc237b|228f9827de1ba68f|68f19482f7db7063|776edd55e1aac880",
    ]],
    ["PR9／chat／game／三次封鎖開／冷回那一輪", [
      "d7912d40a3b328b9|71c3ea675347f481|c1ffe414e02ed160|92920290660c59ec",
      "899c9d66c953ca46|228f9827de1ba68f|c7af301a9c6a9e06|ad0a58958e7ebd5c",
    ]],
    ["PR9／chat／game／三次封鎖關／冷回那一輪", [
      "d7912d40a3b328b9|71c3ea675347f481|c1ffe414e02ed160|92920290660c59ec",
      "f8962eebecc60440|228f9827de1ba68f|f7842c932289d0c7|35a850ab3906e8ab",
    ]],
    ["PR9／chat／standard／三次封鎖開／貶低她、判定多寫有壓迫感", [
      "c1fac1aac8de216f|444e4e27dafce2e0|942147acce9b12da|5bf6309d58954d02",
      "06087cfb5fbc6831|444e4e27dafce2e0|319ab6d7096071dc|f10b46f26d3e544f",
    ]],
    ["PR9／chat／standard／三次封鎖關／貶低她、判定多寫有壓迫感", [
      "c1fac1aac8de216f|444e4e27dafce2e0|942147acce9b12da|5bf6309d58954d02",
      "5bf3bded5401b031|444e4e27dafce2e0|942147acce9b12da|cf9cf5159c6f466d",
    ]],
    ["PR9／chat／beginner／三次封鎖開／貶低她、判定多寫有壓迫感", [
      "1cd69d62e2645f5c|9c0c0f62afdf90a1|a2d1fb13d36e8432|74a3f10c2a7d4b93",
      "ba92bab64be2f91b|9c0c0f62afdf90a1|b01fcc5dd01a28ae|d0da20489072cc71",
    ]],
    ["PR9／chat／beginner／三次封鎖關／貶低她、判定多寫有壓迫感", [
      "1cd69d62e2645f5c|9c0c0f62afdf90a1|a2d1fb13d36e8432|74a3f10c2a7d4b93",
      "bc2639463b5fa90a|9c0c0f62afdf90a1|c2d73ca30da7a4d8|7d3b6db6d31087ec",
    ]],
    ["PR9／chat／game／三次封鎖開／貶低她、判定多寫有壓迫感", [
      "90a869bbd1830a19|d1a58b7aa817401a|df8e92a223b98ab0|847a09dac2be9031",
      "651484d539ad6f4b|d1a58b7aa817401a|1ba463806a94ff10|ffda06e55f50b171",
    ]],
    ["PR9／chat／game／三次封鎖關／貶低她、判定多寫有壓迫感", [
      "90a869bbd1830a19|d1a58b7aa817401a|df8e92a223b98ab0|847a09dac2be9031",
      "bf4a526ccf226516|d1a58b7aa817401a|dc11250553dc39d5|bbdcaea84d55536f",
    ]],
    ["PR9／chat／beginner／三次封鎖開／原封貼提示被判有壓迫感", [
      "529a4e28df0107d4|9c0c0f62afdf90a1|a2d1fb13d36e8432|74a3f10c2a7d4b93",
      "0cb58d1fc69c6e15|9c0c0f62afdf90a1|b01fcc5dd01a28ae|d0da20489072cc71",
    ]],
    ["PR9／chat／beginner／三次封鎖關／原封貼提示被判有壓迫感", [
      "529a4e28df0107d4|9c0c0f62afdf90a1|a2d1fb13d36e8432|74a3f10c2a7d4b93",
      "e071efb31d5104d2|9c0c0f62afdf90a1|c2d73ca30da7a4d8|7d3b6db6d31087ec",
    ]],
    ["PR9／chat／game／三次封鎖開／原封貼提示被判有壓迫感", [
      "a203e167729f9cff|d1a58b7aa817401a|df8e92a223b98ab0|847a09dac2be9031",
      "2def12bd3fd3d000|d1a58b7aa817401a|1ba463806a94ff10|ffda06e55f50b171",
    ]],
    ["PR9／chat／game／三次封鎖關／原封貼提示被判有壓迫感", [
      "a203e167729f9cff|d1a58b7aa817401a|df8e92a223b98ab0|847a09dac2be9031",
      "9b884982c6ac2482|d1a58b7aa817401a|dc11250553dc39d5|bbdcaea84d55536f",
    ]],
  ],
);

Deno.test({
  name:
    "PR 9 等價 harness：在基準 commit 上印出 golden（只在 HEAT_OFFENCE_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_HEAT_OFFENCE_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of heatOffenceCases()) {
      rows.push(
        `    [${JSON.stringify(c.name)}, [\n      ${
          JSON.stringify(digestLine(await observableDigest(c, undefined)))
        },\n      ${
          JSON.stringify(digestLine(await observableDigest(c, "true")))
        },\n    ]],`,
      );
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "PR 9：冷回那一輪、貶低她被多寫壓迫感、原封貼提示被判有壓迫感，PRACTICE_HEAT_RESPONSE 沒生效時（三次封鎖開或關、計分與提醒設什麼都一樣）四面逐位元組等於基準 847bdd82a 的 golden；一般模式只有三次封鎖也開著時才變、而且只變模型收到的字；新手與 Game 開著時該變的面真的變",
  ignore: PRINT_GOLDEN || PRINT_HEAT_INVITE_GOLDEN ||
    PRINT_HEAT_PROBE_GOLDEN || PRINT_HEAT_OFFENCE_GOLDEN,
  fn: async () => {
    const withFlags = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      flags: { response?: string; reminder?: string; scoring?: string },
      user?: { id: string; email?: string | null },
    ) =>
      observableDigest(
        flags.reminder === undefined ? c : {
          ...c,
          options: {
            ...c.options,
            env: { ...c.options.env, [PROBE_REMINDER_ENV]: flags.reminder },
          },
        },
        agencyEnv,
        user,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        flags.scoring,
        flags.response,
      );
    const FACETS = ["messages", "response", "rpc", "telemetry"] as const;
    const facetsOf = (on: ObservableDigest, base: ObservableDigest) =>
      FACETS.filter((facet) => on[facet] !== base[facet]);
    const cases = heatOffenceCases();
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...HEAT_OFFENCE_BASELINE_GOLDEN.keys()].sort(),
      "golden 的案例集合與案例表不一致（要在基準 commit 上重印）",
    );
    let compared = 0, changedCases = 0, standardChanged = 0;
    for (const c of cases) {
      const [agencyOff, agencyOn] = HEAT_OFFENCE_BASELINE_GOLDEN.get(c.name)!;
      const standard = c.name.includes("／standard／");
      // 回應開關沒生效的每一種 × 提醒開關：等於基準。
      for (const response of [undefined, "off", "亂填", "test", "TRUE", ""]) {
        for (const reminder of [undefined, "true"]) {
          const flags = { response, reminder };
          assertEquals(
            digestLine(await withFlags(c, undefined, flags)),
            agencyOff,
            `${c.name} / agency 未設 ＋ ${JSON.stringify(flags)}`,
          );
          assertEquals(
            digestLine(await withFlags(c, "true", flags)),
            agencyOn,
            `${c.name} / agency=true ＋ ${JSON.stringify(flags)}`,
          );
          compared += 2;
        }
      }
      // agency 沒開、只觀察：回應設成 true 也不生效。
      assertEquals(
        digestLine(await withFlags(c, undefined, { response: "true" })),
        agencyOff,
        `${c.name} / agency 未設 ＋ 回應開`,
      );
      assertEquals(
        await withFlags(c, "shadow", { response: "true", scoring: "true" }),
        await withFlags(c, "shadow", { scoring: "true" }),
        `${c.name} / agency=shadow ＋ 回應開`,
      );
      compared += 2;
      // 三支開關八種組合都跑。只開提醒＝什麼都不變；計分＋提醒＝只開計分。
      const scoringOnly = await withFlags(c, "true", { scoring: "true" });
      assertEquals(
        await withFlags(c, "true", { scoring: "true", reminder: "true" }),
        scoringOnly,
        `${c.name} / 計分＋提醒＝只開計分`,
      );
      const on = await withFlags(c, "true", { response: "true" });
      const reminded = await withFlags(c, "true", {
        response: "true",
        reminder: "true",
      });
      const scoringResponse = await withFlags(c, "true", {
        response: "true",
        scoring: "true",
      });
      const allOn = await withFlags(c, "true", {
        response: "true",
        scoring: "true",
        reminder: "true",
      });
      compared += 6;
      const [messages, response, rpc, telemetry] = agencyOn.split("|");
      const base: ObservableDigest = { messages, response, rpc, telemetry };
      const except = (facets: readonly Facet[]) =>
        standard
          ? facets.join()
          : facets.filter((facet) => facet !== "response").join();
      assertEquals(
        except(facetsOf(on, base)),
        c.changes.join(),
        `${c.name} / 只開回應：變的面是 ${facetsOf(on, base).join()}`,
      );
      if (c.changes.length === 0) assertEquals(digestLine(on), agencyOn);
      if (standard) {
        // 一般模式沒有計分也沒有提醒：只開計分等於基準；回應開著時，再開計分或提醒都跟只開
        // 回應一模一樣。
        assertEquals(digestLine(scoringOnly), agencyOn, c.name);
        for (const d of [reminded, scoringResponse, allOn]) {
          assertEquals(digestLine(d), digestLine(on), `${c.name} / 一般模式`);
        }
        if (c.changes.length > 0) standardChanged++;
      }
      // 測試帳號 ＋ test：跟 true 變的是同樣的面。
      const tester = await withFlags(
        c,
        "true",
        { response: "test" },
        TEST_ACCOUNT,
      );
      const testerBase = await withFlags(c, "true", {}, TEST_ACCOUNT);
      assertEquals(
        except(facetsOf(tester, testerBase)),
        c.changes.join(),
        `${c.name} / 測試帳號 ＋ test`,
      );
      compared += 2;
      if (facetsOf(on, base).length > 0) changedCases++;
    }
    // 不是空的：新手與 Game 的每一案開著都真的變；一般模式只有三次封鎖開著的那幾案變。
    assertEquals(
      changedCases,
      cases.filter((c) => c.changes.length > 0).length,
    );
    assertEquals(
      standardChanged,
      cases.filter((c) =>
        c.name.includes("／standard／") && c.name.includes("三次封鎖開")
      ).length,
    );
    assert(standardChanged > 0);
    assertEquals(compared, cases.length * 34);
    console.log(`PR 9 等價比對：${cases.length} 案、${compared} 次四面比對`);
  },
});

// ── 升溫改版 PR 8：提示和拆解卡跟著一致 ─────────────────────────────────────
// PR 8（主審兩輪後的簡化版）只改送給模型的指令；模型回來以後的解析、守門、補救、存檔、
// 領取、重播、落帳都跟基準同一段程式。這一組案例走提示與拆解卡的每一條路：現寫的、預先準備
// （寫的那一發、領走）、已經付過的再拿，以及拆解卡（看帳本的模式）；存檔裡**已經帶著**「她
// 明確拒絕過」，模型寫的又在約她。要守兩件事：開關沒生效時四面跟接線前一模一樣；開關開著、
// 模型回同樣的字時，只有送給模型的字（與 log 的指令字數）變，回應與每一筆 RPC 的參數不變。
// 請求裡帶著的 `acceptsGuidanceOnlyHint` 是伺服器不認得的欄位（基準與現在都略過）。
//
// golden 是在基準 commit c2b93e850（PR 8 接線前）上印的：把這個檔複製到基準那棵樹上，
// `HEAT_COACH_PRINT_GOLDEN=1 deno test -A --filter "PR 8 等價 harness" <本檔>`
// 印出下面那張表（那棵樹沒有 PR 8 的程式）。比的是「跟基準逐位元組相同」。
const PRINT_HEAT_COACH_GOLDEN = Deno.env.get("HEAT_COACH_PRINT_GOLDEN") === "1";
const COACH_ASKED = [
  { role: "user", text: "週六下午一起喝咖啡？" },
  { role: "ai", text: "也太快了吧 先聊聊" },
];

function heatCoachCases(): (EquivalenceCase & {
  /** 回應開關生效時，哪幾面會變；空的＝一個位元都不動（一般模式、帳本是一般模式）。 */
  changes: Facet[];
})[] {
  const session = heatSessionKey("session-1");
  const declined = {
    source: "practice_chat",
    aiTurnCount: 3,
    replyStyle: {
      version: 1,
      priorDecline: true,
      declinedIn: session,
      recentActs: ["answer"],
      heatBefore: {
        at: heatTurnKeys(COACH_ASKED as never).now,
        session,
        stage: "building_familiarity",
        repairing: false,
      },
    },
  };
  const girl = (mode: typeof MODES[number]) =>
    mode === "game" ? "practice_girl_004" : "practice_girl_001";
  const fake = (
    ledgerMode: typeof MODES[number],
    requested: typeof MODES[number],
    replies: string[],
    more: FakeOptions = {},
  ): FakeOptions => ({
    ledger: ledger({
      practice_mode: ledgerMode,
      ai_count: 1,
      charged: true,
      hint_count: 0,
      ...(ledgerMode === "standard"
        ? {}
        : { temperature_score: 90, familiarity_score: 80 }),
    }),
    thread: {
      profile_id: girl(requested),
      practice_mode: ledgerMode,
      temperature_score: 90,
      familiarity_score: 80,
      recent_facts: declined,
    },
    ...(requested === "game" || ledgerMode === "game"
      ? { drawEvents: [{ profile_id: "practice_girl_004" }] }
      : {}),
    env: {},
    claudeReplies: replies,
    ...more,
  });
  const INVITING = "那這週六下午一起喝咖啡？";
  const INVITING_2 = "不然週日晚上一起去吃拉麵？";
  const FINE = "哈 那先聊聊，妳週末通常都睡到幾點？";
  const FINE_2 = "收到，先聊聊就好，妳平常放假都在做什麼？";
  const hintDraft = (
    mode: typeof MODES[number],
    warmUp: string,
    steady: string,
  ) =>
    JSON.stringify({
      warmUp,
      steady,
      coaching: mode === "game"
        ? "Game 心法：她說「也太快了吧 先聊聊」，現在還沒有邀約窗口。速約任務：先接她想先聊聊的感受，因為先讓她放鬆，再看是否出現邀約窗口。"
        : "她說「也太快了吧 先聊聊」；先接住她想先聊聊的感受，再問她的週末。",
    });
  const cardDraft = (game: boolean) =>
    JSON.stringify({
      summary: "你約她週六下午喝咖啡，她回「也太快了吧 先聊聊」。",
      strengths: ["你敢直接講出週六下午想喝咖啡的意圖，態度明確。"],
      watchouts: [
        "她說「也太快了吧 先聊聊」，代表她想先多聊一點，要先接住。",
      ],
      suggestedLine: INVITING,
      vibe: "中性",
      dateChance: "low",
      dateChanceReason:
        "她回「也太快了吧 先聊聊」，對週六喝咖啡先保留，還沒有見面的意願。",
      nextInviteMove: "先接她想先聊聊的感受。過兩天再約一次。",
      hintAssessment: { verdict: "preserved", revisedEvidenceQuote: null },
      ...(game
        ? {
          gameBreakdown: {
            phaseReached: "她對週六喝咖啡先保留",
            missedVariable: "還缺她覺得自在的熟悉感",
            failureState: "她說「也太快了吧 先聊聊」，週六喝咖啡的提議太早。",
            nextFirstLine: FINE_2,
            inviteDirection: "先接她想先聊聊的感受，等她放鬆再說。",
          },
        }
        : {}),
    });
  const storedHint = (state: "prefetched" | "settled") => ({
    state,
    charged: state === "settled",
    is_prefetch: state === "prefetched",
    claimed_ai_count: 1,
    result: {
      replies: [INVITING, INVITING_2].map((text, i) => ({
        type: i === 0 ? "warm_up" : "steady",
        label: i === 0 ? "升溫回覆" : "穩住回覆",
        text,
        decision: {
          phase: "P3_RAPPORT",
          targetVariable: "rapport",
          move: "build_connection",
          inviteRoute: "build",
          rationale: "依本輪關係狀態選擇下一步。",
        },
      })),
      coaching: "她想先聊聊；先接她的話。下次再約她。",
      costDeducted: state === "settled" ? 1 : 0,
      hintUsedCount: 1,
      provider: "anthropic",
      model: "claude-sonnet",
      generationSource: "model",
      fallbackUsed: false,
      qualitySchemaVersion: "semantic-quality-v2",
      hintReviewSchemaVersion: "dual-semantic-assessment-v1",
      failoverUsed: false,
      generatedAt: "2026-07-05T00:00:00.000Z",
    },
  });
  const NEW_APP = {
    acceptsGuidanceOnlyHint: true,
    acceptsNoPasteableHint: true,
  };
  const cases: ReturnType<typeof heatCoachCases> = [];
  const hintCase = (
    mode: typeof MODES[number],
    name: string,
    replies: string[],
    body: Record<string, unknown>,
    changes: Facet[],
    more: FakeOptions = {},
  ) =>
    cases.push({
      name: `PR8／hint／${mode}／${name}`,
      options: fake(mode, mode, replies, more),
      body: hintBody({
        practiceMode: mode,
        profileId: girl(mode),
        visiblePracticeThreadId: "thread-visible-1",
        turns: COACH_ASKED,
        ...body,
      }),
      changes,
    });
  const PREFETCH_ENV = { env: { PRACTICE_HINT_PREFETCH_ENABLED: "true" } };
  for (const mode of ["beginner", "game"] as const) {
    const both = [1, 2, 3, 4].map(() => hintDraft(mode, INVITING, INVITING_2));
    const one = [1, 2, 3, 4].map(() => hintDraft(mode, INVITING, FINE));
    // 開著時（下面每一格的 `changes`）：指令換了（messages，以及 log 裡記指令字數的那一格）；
    // PR 8 重做起，送了 `acceptsGuidanceOnlyHint: true` 的請求（新版 App）在組回應那一刻還會
    // 拿掉在約的卡與句子（response）；一張都不剩、改拿一句方向的那一格，扣點參數也變（rpc 的
    // `p_charge_quota`、log 的 costDeducted）。沒送的請求（舊版 App）提示完全不過濾：回應與
    // 扣點跟關著一樣。寫進存檔的 `p_result` 每一格都不變。
    const WRITTEN: Facet[] = ["messages", "telemetry"];
    const GUIDANCE: Facet[] = ["messages", "response", "rpc", "telemetry"];
    hintCase(
      mode,
      "現寫／兩張都能用／新版App",
      [
        hintDraft(mode, FINE, FINE_2),
      ],
      NEW_APP,
      WRITTEN,
    );
    // 舊版請求不過濾：兩張照給。
    hintCase(mode, "現寫／有一張在約／舊版App", one, {}, WRITTEN);
    // 新版請求：一句方向、不扣聊天額度。舊版請求：整份照給，回應與扣點跟關著一樣。
    hintCase(mode, "現寫／全部在約／新版App", both, NEW_APP, GUIDANCE);
    hintCase(mode, "現寫／全部在約／舊版App", both, {}, WRITTEN);
    // 預先寫的那一發：一樣只有指令變；存進去的那一份逐位元組相同（rpc 不變）。
    hintCase(
      mode,
      "預先寫的那一發／全部在約／新版App",
      both,
      { ...NEW_APP, requestId: "press-1", prefetch: true },
      WRITTEN,
      PREFETCH_ENV,
    );
    // 領走預先準備的、已經付過的再拿：不叫模型。存著的兩張伺服器當時沒有標成在約、規則也
    // 認不出（「那這週六下午一起喝咖啡？」），所以兩張照給；新版請求講評裡「下次再約她。」那
    // 一句拿掉——只有回應變，領走時的扣點參數不變。舊版請求不過濾，一個位元都不變。
    hintCase(
      mode,
      "領走預先準備的／全部在約／新版App",
      [],
      { ...NEW_APP, requestId: "press-1", prefetch: false },
      ["response"],
      { ...PREFETCH_ENV, hintRequest: storedHint("prefetched") },
    );
    hintCase(
      mode,
      "領走預先準備的／全部在約／舊版App",
      [],
      { requestId: "press-1", prefetch: false },
      [],
      { ...PREFETCH_ENV, hintRequest: storedHint("prefetched") },
    );
    hintCase(
      mode,
      "已付過再拿／全部在約／新版App",
      [],
      { ...NEW_APP, requestId: "press-1", prefetch: false },
      ["response"],
      { ...PREFETCH_ENV, hintRequest: storedHint("settled") },
    );
    hintCase(
      mode,
      "已付過再拿／全部在約／舊版App",
      [],
      { requestId: "press-1", prefetch: false },
      [],
      { ...PREFETCH_ENV, hintRequest: storedHint("settled") },
    );
  }
  // 一般模式沒有提示（403）：一個位元都不動。
  hintCase(
    "standard",
    "一般模式沒有提示",
    [
      hintDraft("standard", INVITING, FINE),
    ],
    NEW_APP,
    [],
  );
  // 拆解卡：看帳本的模式。帳本是新手或 Game：只有指令換了（messages、telemetry 的指令
  // 字數）；拆解卡不過濾，模型寫的建議句在約也照基準原樣給，端出去的卡與落帳不變。帳本是
  // 一般模式：請求填什麼都一個位元不動。
  for (const requested of MODES) {
    for (const ledgerMode of MODES) {
      cases.push({
        name:
          `PR8／debrief／請求${requested}／帳本${ledgerMode}／建議句與下一步在約`,
        options: fake(
          ledgerMode,
          requested,
          [1, 2, 3, 4].map(() => cardDraft(ledgerMode === "game")),
        ),
        body: debriefBody({
          practiceMode: requested,
          profileId: girl(requested),
          visiblePracticeThreadId: "thread-visible-1",
          turns: COACH_ASKED,
        }),
        changes: ledgerMode === "standard" ? [] : ["messages", "telemetry"],
      });
    }
  }
  return cases;
}

/** [agency 未設, agency=true] 的 `messages|response|rpc|telemetry`。 */
const HEAT_COACH_BASELINE_GOLDEN: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["PR8／hint／beginner／現寫／兩張都能用／新版App", [
      "17077406f5ce424b|a2448cd9c614cbad|af3645bfecbe6a8f|a2a63a4fb5e963c6",
      "17077406f5ce424b|a2448cd9c614cbad|af3645bfecbe6a8f|12c75643835b7937",
    ]],
    ["PR8／hint／beginner／現寫／有一張在約／舊版App", [
      "9d401b236c01a08c|160d4f150fa69777|af3645bfecbe6a8f|f73b532844458615",
      "9d401b236c01a08c|160d4f150fa69777|af3645bfecbe6a8f|d77cb7036caafb94",
    ]],
    ["PR8／hint／beginner／現寫／全部在約／新版App", [
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|c8a648c34c04545b",
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
    ]],
    ["PR8／hint／beginner／現寫／全部在約／舊版App", [
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|8d4df9f361eb749c",
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|a81827d70a4c8ad1",
    ]],
    ["PR8／hint／beginner／預先寫的那一發／全部在約／新版App", [
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|b7221b2d4344c9b1",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
    ]],
    ["PR8／hint／beginner／領走預先準備的／全部在約／新版App", [
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    ["PR8／hint／beginner／領走預先準備的／全部在約／舊版App", [
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    ["PR8／hint／beginner／已付過再拿／全部在約／新版App", [
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8／hint／beginner／已付過再拿／全部在約／舊版App", [
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8／hint／game／現寫／兩張都能用／新版App", [
      "51409d2e53e292e8|5e510e654be56cf9|af3645bfecbe6a8f|aa9bec12bee7f2d6",
      "51409d2e53e292e8|5e510e654be56cf9|af3645bfecbe6a8f|7d7453a42536c770",
    ]],
    ["PR8／hint／game／現寫／有一張在約／舊版App", [
      "7c40f2105b44defd|4b83117d59ae74a2|af3645bfecbe6a8f|becc3b52804de3bd",
      "7c40f2105b44defd|4b83117d59ae74a2|af3645bfecbe6a8f|6d3dda9d6f279c56",
    ]],
    ["PR8／hint／game／現寫／全部在約／新版App", [
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|647ee8a4390b5efb",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
    ]],
    ["PR8／hint／game／現寫／全部在約／舊版App", [
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|7cb4e7455a57feeb",
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|5db18676581f274c",
    ]],
    ["PR8／hint／game／預先寫的那一發／全部在約／新版App", [
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|0e6be87b696fd4a4",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
    ]],
    ["PR8／hint／game／領走預先準備的／全部在約／新版App", [
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    ["PR8／hint／game／領走預先準備的／全部在約／舊版App", [
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|f8dd7ff14cd981a1|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    ["PR8／hint／game／已付過再拿／全部在約／新版App", [
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8／hint／game／已付過再拿／全部在約／舊版App", [
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|65624a9ea4a8f81b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8／hint／standard／一般模式沒有提示", [
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8／debrief／請求standard／帳本standard／建議句與下一步在約", [
      "ef90d9072702fa0f|c934d1e72c5173bf|dc8d56f8f878ac38|687443462bfc173c",
      "ef90d9072702fa0f|c934d1e72c5173bf|dc8d56f8f878ac38|6a2c39742c4132f1",
    ]],
    ["PR8／debrief／請求standard／帳本beginner／建議句與下一步在約", [
      "e65d528a9d3ee89c|c934d1e72c5173bf|07d58afc8d40c42c|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|c934d1e72c5173bf|07d58afc8d40c42c|e324dbe44d7df812",
    ]],
    ["PR8／debrief／請求standard／帳本game／建議句與下一步在約", [
      "8714481a5aa97086|e3c2891095c3e3be|71adfce5a9cdcd4b|5d11a49a199bf8e2",
      "8714481a5aa97086|e3c2891095c3e3be|71adfce5a9cdcd4b|73fb2f92afe93147",
    ]],
    ["PR8／debrief／請求beginner／帳本standard／建議句與下一步在約", [
      "ef90d9072702fa0f|c934d1e72c5173bf|dc8d56f8f878ac38|687443462bfc173c",
      "ef90d9072702fa0f|c934d1e72c5173bf|dc8d56f8f878ac38|6a2c39742c4132f1",
    ]],
    ["PR8／debrief／請求beginner／帳本beginner／建議句與下一步在約", [
      "e65d528a9d3ee89c|c934d1e72c5173bf|07d58afc8d40c42c|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|c934d1e72c5173bf|07d58afc8d40c42c|e324dbe44d7df812",
    ]],
    ["PR8／debrief／請求beginner／帳本game／建議句與下一步在約", [
      "8714481a5aa97086|e3c2891095c3e3be|71adfce5a9cdcd4b|5d11a49a199bf8e2",
      "8714481a5aa97086|e3c2891095c3e3be|71adfce5a9cdcd4b|73fb2f92afe93147",
    ]],
    ["PR8／debrief／請求game／帳本standard／建議句與下一步在約", [
      "be8c0cb9fed2a007|c934d1e72c5173bf|dc8d56f8f878ac38|d022fbf635bce6c6",
      "be8c0cb9fed2a007|c934d1e72c5173bf|dc8d56f8f878ac38|c896c6f0c10afd32",
    ]],
    ["PR8／debrief／請求game／帳本beginner／建議句與下一步在約", [
      "acae3827b4253d08|c934d1e72c5173bf|07d58afc8d40c42c|2046c6dfd6abb0d9",
      "acae3827b4253d08|c934d1e72c5173bf|07d58afc8d40c42c|41f4f6f017eb5cf1",
    ]],
    ["PR8／debrief／請求game／帳本game／建議句與下一步在約", [
      "d1864311c1443037|e3c2891095c3e3be|71adfce5a9cdcd4b|436832c5eb2307b4",
      "d1864311c1443037|e3c2891095c3e3be|71adfce5a9cdcd4b|c70966b32a23c88a",
    ]],
  ]);

Deno.test({
  name:
    "PR 8 等價 harness：在基準 commit 上印出 golden（只在 HEAT_COACH_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_HEAT_COACH_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of heatCoachCases()) {
      rows.push(
        `    [${JSON.stringify(c.name)}, [\n      ${
          JSON.stringify(digestLine(await observableDigest(c, undefined)))
        },\n      ${
          JSON.stringify(digestLine(await observableDigest(c, "true")))
        },\n    ]],`,
      );
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "PR 8：提示（現寫、預先準備、領走、已付過再拿）與拆解卡（九種模式組合），存檔裡帶著她拒絕過、模型寫的又在約——PRACTICE_HEAT_RESPONSE 沒生效時（計分設什麼都一樣）四面逐位元組等於基準 c2b93e850 的 golden；開著時送給模型的字與 log 的指令字數變，PR 8 重做起送了 acceptsGuidanceOnlyHint 的請求回應裡在約的卡與句子也拿掉（沒送的提示不過濾），只有新版請求改拿一句方向的那一格扣點參數變；一般模式與帳本是一般模式的拆解卡一個位元都不動",
  ignore: PRINT_GOLDEN || PRINT_HEAT_INVITE_GOLDEN ||
    PRINT_HEAT_PROBE_GOLDEN || PRINT_HEAT_OFFENCE_GOLDEN ||
    PRINT_HEAT_COACH_GOLDEN,
  fn: async () => {
    const withFlags = (
      c: EquivalenceCase,
      agencyEnv: string | undefined,
      flags: { response?: string; scoring?: string },
      user?: { id: string; email?: string | null },
    ) =>
      observableDigest(
        c,
        agencyEnv,
        user,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        flags.scoring,
        flags.response,
      );
    const FACETS = ["messages", "response", "rpc", "telemetry"] as const;
    const facetsOf = (on: ObservableDigest, base: ObservableDigest) =>
      FACETS.filter((facet) => on[facet] !== base[facet]);
    const cases = heatCoachCases();
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...HEAT_COACH_BASELINE_GOLDEN.keys()].sort(),
      "golden 的案例集合與案例表不一致（要在基準 commit 上重印）",
    );
    let compared = 0, changedCases = 0, unchangedCases = 0;
    for (const c of cases) {
      const [agencyOff, agencyOn] = HEAT_COACH_BASELINE_GOLDEN.get(c.name)!;
      // 回應開關沒生效的每一種：等於基準。
      for (const response of [undefined, "off", "亂填", "test", "TRUE", ""]) {
        assertEquals(
          digestLine(await withFlags(c, undefined, { response })),
          agencyOff,
          `${c.name} / agency 未設 ＋ 回應=${response}`,
        );
        assertEquals(
          digestLine(await withFlags(c, "true", { response })),
          agencyOn,
          `${c.name} / agency=true ＋ 回應=${response}`,
        );
        compared += 2;
      }
      // agency 沒開、只觀察：回應設成 true 也不生效。
      assertEquals(
        digestLine(await withFlags(c, undefined, { response: "true" })),
        agencyOff,
        `${c.name} / agency 未設 ＋ 回應開`,
      );
      assertEquals(
        await withFlags(c, "shadow", { response: "true" }),
        await withFlags(c, "shadow", {}),
        `${c.name} / agency=shadow ＋ 回應開`,
      );
      // 計分開著、回應沒生效：跟只開計分一樣（這一刀在計分那一支上沒有多接任何東西）。
      const scoringOnly = await withFlags(c, "true", { scoring: "true" });
      assertEquals(
        await withFlags(c, "true", { scoring: "true", response: "off" }),
        scoringOnly,
        `${c.name} / 計分＋回應關＝只開計分`,
      );
      compared += 3;
      const [messages, response, rpc, telemetry] = agencyOn.split("|");
      const base: ObservableDigest = { messages, response, rpc, telemetry };
      const on = await withFlags(c, "true", { response: "true" });
      assertEquals(
        facetsOf(on, base).join(),
        c.changes.join(),
        `${c.name} / 只開回應：變的面是 ${facetsOf(on, base).join()}`,
      );
      if (c.changes.length === 0) {
        assertEquals(digestLine(on), agencyOn, c.name);
        // 三支全開也一樣不變。
        assertEquals(
          digestLine(
            await withFlags(
              {
                ...c,
                options: {
                  ...c.options,
                  env: { ...c.options.env, [PROBE_REMINDER_ENV]: "true" },
                },
              },
              "true",
              { response: "true" },
            ),
          ),
          agencyOn,
          `${c.name} / 回應＋提醒`,
        );
        unchangedCases++;
      } else changedCases++;
      // 測試帳號 ＋ test：跟 true 變的是同樣的面；只差測試帳號本來就不扣聊天額度，所以改拿
      // 一句方向的那一格扣點參數（rpc）不變。
      const tester = await withFlags(
        c,
        "true",
        { response: "test" },
        TEST_ACCOUNT,
      );
      const testerBase = await withFlags(c, "true", {}, TEST_ACCOUNT);
      assertEquals(
        facetsOf(tester, testerBase).join(),
        c.changes.filter((facet) => facet !== "rpc").join(),
        `${c.name} / 測試帳號 ＋ test`,
      );
      compared += 3;
    }
    // 不是空的：表上標了會變的每一案開著都真的變。
    assertEquals(
      changedCases,
      cases.filter((c) => c.changes.length > 0).length,
    );
    // 一個位元都不動的 8 案：一般模式 4 案（提示 1、帳本是一般模式的拆解卡 3），加上舊版請求
    // 拿存著的提示 4 案（新手與 Game × 領走、已付過再拿：不叫模型、提示不過濾）。
    assertEquals(unchangedCases, 8);
    assertEquals(changedCases, cases.length - 8);
    assertEquals(compared, cases.length * 18);
    console.log(`PR 8 等價比對：${cases.length} 案、${compared} 次四面比對`);
  },
});

// ── 練習室升溫 PR 8 重做（PRACTICE_HEAT_RESPONSE）：組回應那一刻的過濾 ──────────────
// 這一刀在「組回應」那一刻多一支純函式：她不談邀約時，拿掉在約的卡與句子；新版請求
// （`acceptsGuidanceOnlyHint: true`）一張都不剩時拿到一句方向、那一顆不扣聊天額度。
// 這裡守的是關著：開關沒生效的每一種設法，四面跟基準逐位元組相同——提示七條路 × 五種請求
// （新版、舊版、只收得下空提示、兩種壞值）× 新手與 Game、一般模式的 403、拆解卡九種模式組合
// × 三條路（現寫、進來就重播、搶寫入權時重播）。存檔一律帶著她明確拒絕過，寫出來與存著的
// 可貼句都是伺服器自己標成在約的、講評與下一步都在教他約（開著時這些都會變）。
//
// golden 是在基準 commit ed22b79d1（這一刀接線前的 main）上印的：把這個檔複製到基準那棵樹上，
// `HEAT_SERVE_PRINT_GOLDEN=1 deno test -A --filter "PR 8 重做等價 harness" <本檔>`
// 印出下面那張表（那棵樹沒有這一刀的程式）。每案三格：agency 未設、agency=true、
// agency=true＋只開計分。
const PRINT_HEAT_SERVE_GOLDEN = Deno.env.get("HEAT_SERVE_PRINT_GOLDEN") === "1";

/**
 * `held`：PR 8 收尾（拆解卡請求的 `acceptsHeldDebrief`）那一組。省略時就是原本的 99 案、
 * 名字與內容一個字不變；有給時，拆解卡每一案各多帶那幾種值（名字後面加上標籤），提示只留
 * 新版請求並多帶 `acceptsHeldDebrief: true`（提示不認這個欄位）。
 */
function heatServeCases(
  held?: [string, Record<string, unknown>][],
): EquivalenceCase[] {
  const session = heatSessionKey("session-1");
  const declined = {
    source: "practice_chat",
    aiTurnCount: 3,
    replyStyle: {
      version: 1,
      priorDecline: true,
      declinedIn: session,
      recentActs: ["answer"],
      heatBefore: {
        at: heatTurnKeys(COACH_ASKED as never).now,
        session,
        stage: "building_familiarity",
        repairing: false,
      },
    },
  };
  type M = typeof MODES[number];
  const girl = (mode: M) =>
    mode === "game" ? "practice_girl_004" : "practice_girl_001";
  const fake = (
    ledgerMode: M,
    requested: M,
    replies: string[],
    more: FakeOptions = {},
    ledgerMore: Record<string, unknown> = {},
  ): FakeOptions => ({
    ledger: ledger({
      practice_mode: ledgerMode,
      ai_count: 1,
      charged: true,
      hint_count: 0,
      ...(ledgerMode === "standard"
        ? {}
        : { temperature_score: 90, familiarity_score: 80 }),
      ...ledgerMore,
    }),
    thread: {
      profile_id: girl(requested),
      practice_mode: ledgerMode,
      temperature_score: 90,
      familiarity_score: 80,
      recent_facts: declined,
    },
    ...(requested === "game" || ledgerMode === "game"
      ? { drawEvents: [{ profile_id: "practice_girl_004" }] }
      : {}),
    env: { PRACTICE_HINT_PREFETCH_ENABLED: "true" },
    claudeReplies: replies,
    ...more,
  });
  const INVITING = "那這週六下午一起喝咖啡？";
  const INVITING_2 = "不然週日晚上一起去吃拉麵？";
  const FINE_2 = "收到，先聊聊就好，妳平常放假都在做什麼？";
  const hintDraft = (mode: M) =>
    JSON.stringify({
      warmUp: INVITING,
      steady: INVITING_2,
      coaching: mode === "game"
        ? "Game 心法：她說「也太快了吧 先聊聊」，現在還沒有邀約窗口。速約任務：先接她想先聊聊的感受，因為先讓她放鬆，再看是否出現邀約窗口。"
        : "她說「也太快了吧 先聊聊」；先接住她想先聊聊的感受，再問她的週末。",
    });
  const storedHint = (mode: M, costDeducted: number) => ({
    replies: [INVITING, INVITING_2].map((text, i) => ({
      type: i === 0 ? "warm_up" : "steady",
      label: i === 0 ? "升溫回覆" : "穩住回覆",
      text,
      decision: mode === "game"
        ? {
          phase: "P5_CLOSE",
          targetVariable: "rapport",
          move: "direct_invite",
          inviteRoute: "direct",
          rationale: "依本輪關係狀態選擇下一步。",
        }
        : {
          phase: "building_familiarity",
          targetVariable: "投入感與邀約窗口",
          move: "direct_invite",
          inviteRoute: "direct_invite_ready",
          rationale: "依本輪關係狀態選擇下一步。",
        },
    })),
    coaching: "她想先聊聊；先接她的話。下次再約她。",
    costDeducted,
    hintUsedCount: 1,
    provider: "anthropic",
    model: "claude-sonnet",
    generationSource: "model",
    fallbackUsed: false,
    qualitySchemaVersion: "semantic-quality-v2",
    hintReviewSchemaVersion: "dual-semantic-assessment-v1",
    failoverUsed: false,
    generatedAt: "2026-07-05T00:00:00.000Z",
  });
  const row = (result: unknown, state: "prefetched" | "settled") => ({
    hintRequest: {
      state,
      charged: state === "settled",
      is_prefetch: state === "prefetched",
      claimed_ai_count: 1,
      result,
    },
  });
  const viaClaim = (
    result: Record<string, unknown>,
    state: "prefetched" | "settled",
  ): FakeOptions => ({
    hintRequest: null,
    rpc: {
      claim_practice_hint_generation: [{
        data: {
          current_hint_count: state === "settled" ? 1 : 0,
          replay: true,
          stored_result: result,
          stored_charged: state === "settled",
        },
      }],
    },
  });
  const APPS: [string, Record<string, unknown>][] = [
    ["新版", { acceptsGuidanceOnlyHint: true, acceptsNoPasteableHint: true }],
    ["舊版", {}],
    ["只收得下空提示", { acceptsNoPasteableHint: true }],
    ["壞值字串", { acceptsGuidanceOnlyHint: "true" }],
    ["壞值物件", { acceptsGuidanceOnlyHint: {}, acceptsNoPasteableHint: true }],
  ];
  const cases: EquivalenceCase[] = [];
  for (const mode of ["beginner", "game"] as const) {
    const drafts = [1, 2, 3, 4].map(() => hintDraft(mode));
    const paths: [string, Record<string, unknown>, string[], FakeOptions][] = [
      ["現寫（沒有請求編號）", {}, drafts, {}],
      [
        "現寫（有請求編號）",
        { requestId: "press-1", prefetch: false },
        drafts,
        {},
      ],
      ["預先寫的那一發", { requestId: "press-1", prefetch: true }, drafts, {}],
      [
        "領走預先準備的",
        { requestId: "press-1", prefetch: false },
        [],
        row(storedHint(mode, 0), "prefetched"),
      ],
      [
        "搶寫入權時才發現有預先準備的",
        { requestId: "press-2", prefetch: false },
        [],
        viaClaim(storedHint(mode, 0), "prefetched"),
      ],
      [
        "已付過再拿",
        { requestId: "press-1", prefetch: false },
        [],
        row(storedHint(mode, 1), "settled"),
      ],
      [
        "搶寫入權時才發現已付過",
        { requestId: "press-2", prefetch: false },
        [],
        viaClaim(storedHint(mode, 1), "settled"),
      ],
    ];
    for (const [path, body, replies, more] of paths) {
      for (
        const [app, fields] of held
          ? [[`${APPS[0][0]}＋acceptsHeldDebrief`, {
            ...APPS[0][1],
            acceptsHeldDebrief: true,
          }] as [string, Record<string, unknown>]]
          : APPS
      ) {
        cases.push({
          name: `PR8重做／hint／${mode}／${path}／${app}`,
          options: fake(mode, mode, replies, more),
          body: hintBody({
            practiceMode: mode,
            profileId: girl(mode),
            visiblePracticeThreadId: "thread-visible-1",
            turns: COACH_ASKED,
            ...fields,
            ...body,
          }),
        });
      }
    }
  }
  for (const [app, fields] of held ? [] : [APPS[0], APPS[1]]) {
    cases.push({
      name: `PR8重做／hint／standard／一般模式沒有提示／${app}`,
      options: fake("standard", "standard", [hintDraft("standard")]),
      body: hintBody({
        practiceMode: "standard",
        profileId: girl("standard"),
        visiblePracticeThreadId: "thread-visible-1",
        turns: COACH_ASKED,
        ...fields,
      }),
    });
  }
  const cardOf = (game: boolean) => ({
    summary: "你約她週六下午喝咖啡，她回「也太快了吧 先聊聊」。下次直接約她。",
    strengths: ["你敢直接講出週六下午想喝咖啡的意圖，態度明確。"],
    watchouts: [
      "她說「也太快了吧 先聊聊」，代表她想先多聊一點，要先接住。過兩天再約一次。",
    ],
    suggestedLine: INVITING,
    vibe: "中性",
    dateChance: "low",
    dateChanceReason:
      "她回「也太快了吧 先聊聊」，對週六喝咖啡先保留，還沒有見面的意願。",
    nextInviteMove: "先接她想先聊聊的感受。過兩天再約一次。",
    ...(game
      ? {
        gameBreakdown: {
          phaseReached: "她對週六喝咖啡先保留",
          missedVariable: "還缺她覺得自在的熟悉感",
          failureState: "她說「也太快了吧 先聊聊」，週六喝咖啡的提議太早。",
          nextFirstLine: FINE_2,
          inviteDirection: "先接她想先聊聊的感受，等她放鬆再說。下次再約她。",
        },
      }
      : {}),
  });
  const cardDraft = (game: boolean) =>
    JSON.stringify({
      ...cardOf(game),
      hintAssessment: { verdict: "preserved", revisedEvidenceQuote: null },
    });
  const storedCard = (game: boolean) => ({
    card: { ...cardOf(game), ...(game ? {} : { gameBreakdown: null }) },
    costDeducted: 0,
    generationSource: "model",
    fallbackUsed: false,
    qualitySchemaVersion: "semantic-quality-v2",
    failoverUsed: false,
    provider: "anthropic",
    model: "claude-sonnet",
    generatedAt: "2026-07-05T00:00:00.000Z",
  });
  for (const [label, heldFields] of held ?? [["", {}]]) {
    for (const requested of MODES) {
      for (const ledgerMode of MODES) {
        const game = ledgerMode === "game";
        const body = (requestId?: string) =>
          debriefBody({
            ...heldFields,
            practiceMode: requested,
            profileId: girl(requested),
            visiblePracticeThreadId: "thread-visible-1",
            turns: COACH_ASKED,
            ...(requestId ? { requestId } : {}),
          });
        const where = `請求${requested}／帳本${ledgerMode}${
          label ? `／${label}` : ""
        }`;
        cases.push({
          name: `PR8重做／debrief／${where}／現寫`,
          options: fake(
            ledgerMode,
            requested,
            [1, 2, 3, 4].map(() => cardDraft(game)),
          ),
          body: body("debrief-1"),
        });
        cases.push({
          name: `PR8重做／debrief／${where}／進來就重播`,
          options: fake(ledgerMode, requested, [], {}, {
            debrief_count: 1,
            debrief_request_ledger: {
              "debrief-1": {
                result: storedCard(game),
                started_at: null,
                generation_token: null,
                counted: true,
              },
            },
          }),
          body: body("debrief-1"),
        });
        cases.push({
          name: `PR8重做／debrief／${where}／搶寫入權時重播`,
          options: fake(ledgerMode, requested, [], {
            rpc: {
              claim_practice_debrief: [{
                data: {
                  current_debrief_count: 1,
                  replay: true,
                  in_flight: false,
                  stored_result: storedCard(game),
                },
              }],
            },
          }),
          body: body("debrief-2"),
        });
      }
    }
  }
  return cases;
}

/** [agency 未設, agency=true, agency=true＋只開計分] 的 `messages|response|rpc|telemetry`。 */
const HEAT_SERVE_BASELINE_GOLDEN: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["PR8重做／hint／beginner／現寫（沒有請求編號）／新版", [
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|c8a648c34c04545b",
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
    ]],
    ["PR8重做／hint／beginner／現寫（沒有請求編號）／舊版", [
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|8d4df9f361eb749c",
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|a81827d70a4c8ad1",
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|a81827d70a4c8ad1",
    ]],
    ["PR8重做／hint／beginner／現寫（沒有請求編號）／只收得下空提示", [
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|c8a648c34c04545b",
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
    ]],
    ["PR8重做／hint／beginner／現寫（沒有請求編號）／壞值字串", [
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|8d4df9f361eb749c",
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|a81827d70a4c8ad1",
      "9d401b236c01a08c|ac42dd9288ee28b0|af3645bfecbe6a8f|a81827d70a4c8ad1",
    ]],
    ["PR8重做／hint／beginner／現寫（沒有請求編號）／壞值物件", [
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|c8a648c34c04545b",
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
      "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
    ]],
    ["PR8重做／hint／beginner／現寫（有請求編號）／新版", [
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|ca14b126f2d8b752",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
    ]],
    ["PR8重做／hint／beginner／現寫（有請求編號）／舊版", [
      "9d401b236c01a08c|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|c893e245c7593bc1",
      "9d401b236c01a08c|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|f8280a5dce0b67a2",
      "9d401b236c01a08c|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|f8280a5dce0b67a2",
    ]],
    ["PR8重做／hint／beginner／現寫（有請求編號）／只收得下空提示", [
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|ca14b126f2d8b752",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
    ]],
    ["PR8重做／hint／beginner／現寫（有請求編號）／壞值字串", [
      "9d401b236c01a08c|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|c893e245c7593bc1",
      "9d401b236c01a08c|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|f8280a5dce0b67a2",
      "9d401b236c01a08c|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|f8280a5dce0b67a2",
    ]],
    ["PR8重做／hint／beginner／現寫（有請求編號）／壞值物件", [
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|ca14b126f2d8b752",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
    ]],
    ["PR8重做／hint／beginner／預先寫的那一發／新版", [
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|b7221b2d4344c9b1",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
    ]],
    ["PR8重做／hint／beginner／預先寫的那一發／舊版", [
      "9d401b236c01a08c|464c81fdd6e63728|2861234ffaf8631c|4ec9e0dca858a1c6",
      "9d401b236c01a08c|464c81fdd6e63728|2861234ffaf8631c|f89b4c7e85d36398",
      "9d401b236c01a08c|464c81fdd6e63728|2861234ffaf8631c|f89b4c7e85d36398",
    ]],
    ["PR8重做／hint／beginner／預先寫的那一發／只收得下空提示", [
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|b7221b2d4344c9b1",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
    ]],
    ["PR8重做／hint／beginner／預先寫的那一發／壞值字串", [
      "9d401b236c01a08c|464c81fdd6e63728|2861234ffaf8631c|4ec9e0dca858a1c6",
      "9d401b236c01a08c|464c81fdd6e63728|2861234ffaf8631c|f89b4c7e85d36398",
      "9d401b236c01a08c|464c81fdd6e63728|2861234ffaf8631c|f89b4c7e85d36398",
    ]],
    ["PR8重做／hint／beginner／預先寫的那一發／壞值物件", [
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|b7221b2d4344c9b1",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
    ]],
    ["PR8重做／hint／beginner／領走預先準備的／新版", [
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    ["PR8重做／hint／beginner／領走預先準備的／舊版", [
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    ["PR8重做／hint／beginner／領走預先準備的／只收得下空提示", [
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    ["PR8重做／hint／beginner／領走預先準備的／壞值字串", [
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    ["PR8重做／hint／beginner／領走預先準備的／壞值物件", [
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現有預先準備的／新版", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現有預先準備的／舊版", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現有預先準備的／只收得下空提示", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現有預先準備的／壞值字串", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現有預先準備的／壞值物件", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／已付過再拿／新版", [
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／beginner／已付過再拿／舊版", [
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／beginner／已付過再拿／只收得下空提示", [
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／beginner／已付過再拿／壞值字串", [
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／beginner／已付過再拿／壞值物件", [
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現已付過／新版", [
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現已付過／舊版", [
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現已付過／只收得下空提示", [
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現已付過／壞值字串", [
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
    ]],
    ["PR8重做／hint／beginner／搶寫入權時才發現已付過／壞值物件", [
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
    ]],
    ["PR8重做／hint／game／現寫（沒有請求編號）／新版", [
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|647ee8a4390b5efb",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
    ]],
    ["PR8重做／hint／game／現寫（沒有請求編號）／舊版", [
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|7cb4e7455a57feeb",
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|5db18676581f274c",
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|5db18676581f274c",
    ]],
    ["PR8重做／hint／game／現寫（沒有請求編號）／只收得下空提示", [
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|647ee8a4390b5efb",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
    ]],
    ["PR8重做／hint／game／現寫（沒有請求編號）／壞值字串", [
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|7cb4e7455a57feeb",
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|5db18676581f274c",
      "7c40f2105b44defd|6408f69815cefb58|af3645bfecbe6a8f|5db18676581f274c",
    ]],
    ["PR8重做／hint／game／現寫（沒有請求編號）／壞值物件", [
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|647ee8a4390b5efb",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
    ]],
    ["PR8重做／hint／game／現寫（有請求編號）／新版", [
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|ff278bcc8a07a6d9",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
    ]],
    ["PR8重做／hint／game／現寫（有請求編號）／舊版", [
      "7c40f2105b44defd|405f7b73a43a6615|7e7a75da3a6c28b5|58d091bb3a7b5d5a",
      "7c40f2105b44defd|405f7b73a43a6615|7e7a75da3a6c28b5|b378f53a6bbd1495",
      "7c40f2105b44defd|405f7b73a43a6615|7e7a75da3a6c28b5|b378f53a6bbd1495",
    ]],
    ["PR8重做／hint／game／現寫（有請求編號）／只收得下空提示", [
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|ff278bcc8a07a6d9",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
    ]],
    ["PR8重做／hint／game／現寫（有請求編號）／壞值字串", [
      "7c40f2105b44defd|405f7b73a43a6615|7e7a75da3a6c28b5|58d091bb3a7b5d5a",
      "7c40f2105b44defd|405f7b73a43a6615|7e7a75da3a6c28b5|b378f53a6bbd1495",
      "7c40f2105b44defd|405f7b73a43a6615|7e7a75da3a6c28b5|b378f53a6bbd1495",
    ]],
    ["PR8重做／hint／game／現寫（有請求編號）／壞值物件", [
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|ff278bcc8a07a6d9",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
    ]],
    ["PR8重做／hint／game／預先寫的那一發／新版", [
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|0e6be87b696fd4a4",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
    ]],
    ["PR8重做／hint／game／預先寫的那一發／舊版", [
      "7c40f2105b44defd|464c81fdd6e63728|c45edb18ba0f29de|a581e4fbcaa1a808",
      "7c40f2105b44defd|464c81fdd6e63728|c45edb18ba0f29de|d30ba9f806279e92",
      "7c40f2105b44defd|464c81fdd6e63728|c45edb18ba0f29de|d30ba9f806279e92",
    ]],
    ["PR8重做／hint／game／預先寫的那一發／只收得下空提示", [
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|0e6be87b696fd4a4",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
    ]],
    ["PR8重做／hint／game／預先寫的那一發／壞值字串", [
      "7c40f2105b44defd|464c81fdd6e63728|c45edb18ba0f29de|a581e4fbcaa1a808",
      "7c40f2105b44defd|464c81fdd6e63728|c45edb18ba0f29de|d30ba9f806279e92",
      "7c40f2105b44defd|464c81fdd6e63728|c45edb18ba0f29de|d30ba9f806279e92",
    ]],
    ["PR8重做／hint／game／預先寫的那一發／壞值物件", [
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|0e6be87b696fd4a4",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
    ]],
    ["PR8重做／hint／game／領走預先準備的／新版", [
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    ["PR8重做／hint／game／領走預先準備的／舊版", [
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    ["PR8重做／hint／game／領走預先準備的／只收得下空提示", [
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    ["PR8重做／hint／game／領走預先準備的／壞值字串", [
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    ["PR8重做／hint／game／領走預先準備的／壞值物件", [
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現有預先準備的／新版", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現有預先準備的／舊版", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現有預先準備的／只收得下空提示", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現有預先準備的／壞值字串", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現有預先準備的／壞值物件", [
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／已付過再拿／新版", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／game／已付過再拿／舊版", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／game／已付過再拿／只收得下空提示", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／game／已付過再拿／壞值字串", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／game／已付過再拿／壞值物件", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現已付過／新版", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現已付過／舊版", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現已付過／只收得下空提示", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現已付過／壞值字串", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現已付過／壞值物件", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
    ]],
    ["PR8重做／hint／standard／一般模式沒有提示／新版", [
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／standard／一般模式沒有提示／舊版", [
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／現寫", [
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|d022fbf635bce6c6",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／現寫", [
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|2046c6dfd6abb0d9",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本game／現寫", [
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|436832c5eb2307b4",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
    ]],
    ["PR8重做／debrief／請求game／帳本game／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本game／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
  ]);

Deno.test({
  name:
    "PR 8 重做等價 harness：在基準 commit 上印出 golden（只在 HEAT_SERVE_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_HEAT_SERVE_GOLDEN,
  fn: async () => {
    const scoring = (c: EquivalenceCase) =>
      observableDigest(
        c,
        "true",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "true",
      );
    const rows: string[] = [];
    for (const c of heatServeCases()) {
      rows.push(
        `    [${JSON.stringify(c.name)}, [\n      ${
          JSON.stringify(digestLine(await observableDigest(c, undefined)))
        },\n      ${
          JSON.stringify(digestLine(await observableDigest(c, "true")))
        },\n      ${JSON.stringify(digestLine(await scoring(c)))},\n    ]],`,
      );
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

/**
 * 回應開關沒生效的每一種設法，四面逐位元組等於基準的 golden（每案 17 次比對）。回傳比了
 * 幾次、開著時會變的有幾案。
 */
async function compareHeatServeFlagOff(
  cases: EquivalenceCase[],
  golden: ReadonlyMap<string, readonly string[]>,
): Promise<{ compared: number; changedWhenOn: number }> {
  const withFlags = (
    c: EquivalenceCase,
    agencyEnv: string | undefined,
    flags: { response?: string; scoring?: string; reminder?: boolean },
  ) =>
    observableDigest(
      flags.reminder
        ? {
          ...c,
          options: {
            ...c.options,
            env: { ...c.options.env, [PROBE_REMINDER_ENV]: "true" },
          },
        }
        : c,
      agencyEnv,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      flags.scoring,
      flags.response,
    );
  let compared = 0, changedWhenOn = 0;
  for (const c of cases) {
    const [agencyOff, agencyOn, scoringOn] = golden.get(
      c.name,
    )!;
    for (const response of [undefined, "off", "亂填", "test", "TRUE", ""]) {
      assertEquals(
        digestLine(await withFlags(c, undefined, { response })),
        agencyOff,
        `${c.name} / agency 未設 ＋ 回應=${response}`,
      );
      assertEquals(
        digestLine(await withFlags(c, "true", { response })),
        agencyOn,
        `${c.name} / agency=true ＋ 回應=${response}`,
      );
      compared += 2;
    }
    // agency 沒開、只觀察：回應設成 true 也不生效。
    assertEquals(
      digestLine(await withFlags(c, undefined, { response: "true" })),
      agencyOff,
      `${c.name} / agency 未設 ＋ 回應開`,
    );
    assertEquals(
      await withFlags(c, "shadow", { response: "true" }),
      await withFlags(c, "shadow", {}),
      `${c.name} / agency=shadow ＋ 回應開`,
    );
    // 只開計分、只開提醒、兩支都開（回應沒生效）：各自等於基準。
    assertEquals(
      digestLine(await withFlags(c, "true", { scoring: "true" })),
      scoringOn,
      `${c.name} / 只開計分`,
    );
    assertEquals(
      digestLine(await withFlags(c, "true", { reminder: true })),
      agencyOn,
      `${c.name} / 只開提醒`,
    );
    assertEquals(
      digestLine(
        await withFlags(c, "true", {
          scoring: "true",
          reminder: true,
          response: "off",
        }),
      ),
      scoringOn,
      `${c.name} / 計分＋提醒＋回應關`,
    );
    compared += 5;
    if (
      digestLine(await withFlags(c, "true", { response: "true" })) !==
        agencyOn
    ) {
      changedWhenOn++;
    }
  }
  return { compared, changedWhenOn };
}

Deno.test({
  name:
    "PR 8 重做：提示七條路 × 五種請求（新版、舊版、只收得下空提示、兩種壞值）× 新手與 Game、一般模式的 403、拆解卡九種模式組合 × 三條路——存檔帶著她拒絕過、寫出來與存著的都在約；PRACTICE_HEAT_RESPONSE 沒生效的每一種設法（未設／off／亂填／test／agency 沒開或只觀察／只開計分／只開提醒）四面逐位元組等於基準 ed22b79d1 的 golden",
  ignore: PRINT_GOLDEN || PRINT_HEAT_INVITE_GOLDEN ||
    PRINT_HEAT_PROBE_GOLDEN || PRINT_HEAT_OFFENCE_GOLDEN ||
    PRINT_HEAT_COACH_GOLDEN || PRINT_HEAT_SERVE_GOLDEN,
  fn: async () => {
    const cases = heatServeCases();
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...HEAT_SERVE_BASELINE_GOLDEN.keys()].sort(),
      "golden 的案例集合與案例表不一致（要在基準 commit 上重印）",
    );
    // 提示 2 × 7 × 5、一般模式 2、拆解卡 9 × 3。
    assertEquals(cases.length, 70 + 2 + 27);
    const { compared, changedWhenOn } = await compareHeatServeFlagOff(
      cases,
      HEAT_SERVE_BASELINE_GOLDEN,
    );
    assertEquals(compared, cases.length * 17);
    // 不是空的：這些案例開著時真的會變（一般模式的提示與帳本是一般模式的拆解卡除外）。
    // 開著會變的：提示現寫與預先寫 30（指令）、存著的四條路 × 新版請求 8（一句方向）、帳本是
    // 新手或 Game 的拆解卡現寫 6（指令）。其餘一個位元都不差：存著的四條路 × 沒送新欄位的四種
    // 請求 32 案（提示不過濾）、帳本是新手或 Game 的拆解卡兩條重播 12 案（拆解卡不過濾、也不叫
    // 模型）、一般模式的提示 2、帳本是一般模式的拆解卡 9。
    assertEquals(changedWhenOn, 30 + 8 + 6);
    console.log(
      `PR 8 重做等價比對：${cases.length} 案、${compared} 次四面比對；開著會變的 ${changedWhenOn} 案`,
    );
  },
});

// ── PR 8 收尾：拆解卡請求多的那一欄 acceptsHeldDebrief ──
// 基準是這一刀之前的 `00b7e92af`（那棵樹不認這個欄位）。在那棵樹上用
// `HEAT_HELD_PRINT_GOLDEN=1 deno test -A --filter "PR 8 收尾等價 harness" <本檔>` 印出下面那張表
// （本檔拷過去，`handler_test_fake.ts` 用那棵樹自己的）。每案三格同上。
const PRINT_HEAT_HELD_GOLDEN = Deno.env.get("HEAT_HELD_PRINT_GOLDEN") === "1";
/** 拆解卡請求送的四種值：布林 true（唯一算數的）、字串、數字、false。 */
const HEAT_HELD_APPS: [string, Record<string, unknown>][] = [
  ["送了", { acceptsHeldDebrief: true }],
  ["壞值字串", { acceptsHeldDebrief: "true" }],
  ["壞值 1", { acceptsHeldDebrief: 1 }],
  ["false", { acceptsHeldDebrief: false }],
];
const heatHeldCases = () => heatServeCases(HEAT_HELD_APPS);

/** [agency 未設, agency=true, agency=true＋只開計分] 的 `messages|response|rpc|telemetry`。 */
const HEAT_HELD_BASELINE_GOLDEN: ReadonlyMap<string, readonly string[]> =
  new Map([
    [
      "PR8重做／hint／beginner／現寫（沒有請求編號）／新版＋acceptsHeldDebrief",
      [
        "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|c8a648c34c04545b",
        "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
        "c3de4b33a206f7ab|ac42dd9288ee28b0|af3645bfecbe6a8f|31f8d15a867acd2e",
      ],
    ],
    ["PR8重做／hint／beginner／現寫（有請求編號）／新版＋acceptsHeldDebrief", [
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|ca14b126f2d8b752",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
      "c3de4b33a206f7ab|f710d0f0ae4e92c0|d36c4fb0e9fdbd23|5421b384e5410cce",
    ]],
    ["PR8重做／hint／beginner／預先寫的那一發／新版＋acceptsHeldDebrief", [
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|b7221b2d4344c9b1",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
      "c3de4b33a206f7ab|464c81fdd6e63728|2861234ffaf8631c|5f8654ccf22d2c69",
    ]],
    ["PR8重做／hint／beginner／領走預先準備的／新版＋acceptsHeldDebrief", [
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
      "643d5437104296e2|1fcccdd85f5969a7|91f5e3b508841d22|8f67c6567b7599e3",
    ]],
    [
      "PR8重做／hint／beginner／搶寫入權時才發現有預先準備的／新版＋acceptsHeldDebrief",
      [
        "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
        "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
        "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|0153b2d108331c80",
      ],
    ],
    ["PR8重做／hint／beginner／已付過再拿／新版＋acceptsHeldDebrief", [
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|a877678ad08c7542|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    [
      "PR8重做／hint／beginner／搶寫入權時才發現已付過／新版＋acceptsHeldDebrief",
      [
        "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
        "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
        "643d5437104296e2|a877678ad08c7542|cd9756c2391e6972|0153b2d108331c80",
      ],
    ],
    ["PR8重做／hint／game／現寫（沒有請求編號）／新版＋acceptsHeldDebrief", [
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|647ee8a4390b5efb",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
      "51409d2e53e292e8|6408f69815cefb58|af3645bfecbe6a8f|2a932f5d57fda0fe",
    ]],
    ["PR8重做／hint／game／現寫（有請求編號）／新版＋acceptsHeldDebrief", [
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|ff278bcc8a07a6d9",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
      "51409d2e53e292e8|405f7b73a43a6615|7e7a75da3a6c28b5|5870c05425ba0ac6",
    ]],
    ["PR8重做／hint／game／預先寫的那一發／新版＋acceptsHeldDebrief", [
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|0e6be87b696fd4a4",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
      "51409d2e53e292e8|464c81fdd6e63728|c45edb18ba0f29de|5f9f272fa9cebf48",
    ]],
    ["PR8重做／hint／game／領走預先準備的／新版＋acceptsHeldDebrief", [
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
      "643d5437104296e2|495f37235c4fc74a|91f5e3b508841d22|4d21b8b5b74ac220",
    ]],
    [
      "PR8重做／hint／game／搶寫入權時才發現有預先準備的／新版＋acceptsHeldDebrief",
      [
        "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
        "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
        "643d5437104296e2|914f5dd609c9a95b|4267e35f58c3891b|fae439e136e54ff8",
      ],
    ],
    ["PR8重做／hint／game／已付過再拿／新版＋acceptsHeldDebrief", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
      "643d5437104296e2|b5fa0ca7ffb2d50b|ca158647bff92ea8|e3b0c44298fc1c14",
    ]],
    ["PR8重做／hint／game／搶寫入權時才發現已付過／新版＋acceptsHeldDebrief", [
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
      "643d5437104296e2|b5fa0ca7ffb2d50b|cd9756c2391e6972|fae439e136e54ff8",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／送了／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／送了／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／送了／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／送了／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／送了／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／送了／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／送了／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／送了／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／送了／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／送了／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／送了／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／送了／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／送了／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／送了／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／送了／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／送了／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／送了／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／送了／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／送了／現寫", [
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|d022fbf635bce6c6",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／送了／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／送了／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／送了／現寫", [
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|2046c6dfd6abb0d9",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／送了／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／送了／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本game／送了／現寫", [
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|436832c5eb2307b4",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
    ]],
    ["PR8重做／debrief／請求game／帳本game／送了／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本game／送了／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／壞值字串／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／壞值字串／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／壞值字串／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／壞值字串／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／壞值字串／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／壞值字串／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／壞值字串／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／壞值字串／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／壞值字串／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／壞值字串／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／壞值字串／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／壞值字串／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／壞值字串／現寫", [
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|d022fbf635bce6c6",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／壞值字串／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／壞值字串／現寫", [
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|2046c6dfd6abb0d9",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／壞值字串／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本game／壞值字串／現寫", [
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|436832c5eb2307b4",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
    ]],
    ["PR8重做／debrief／請求game／帳本game／壞值字串／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本game／壞值字串／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／壞值 1／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／壞值 1／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／壞值 1／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／壞值 1／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／壞值 1／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／壞值 1／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／壞值 1／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／壞值 1／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／壞值 1／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／壞值 1／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／壞值 1／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／壞值 1／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／壞值 1／現寫", [
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|d022fbf635bce6c6",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／壞值 1／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／壞值 1／現寫", [
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|2046c6dfd6abb0d9",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／壞值 1／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本game／壞值 1／現寫", [
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|436832c5eb2307b4",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
    ]],
    ["PR8重做／debrief／請求game／帳本game／壞值 1／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本game／壞值 1／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／false／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／false／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本standard／false／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／false／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／false／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本beginner／false／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／false／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／false／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求standard／帳本game／false／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／false／現寫", [
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|687443462bfc173c",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
      "ef90d9072702fa0f|8ad62831f70be3e3|59cc3dca191ad7d4|6a2c39742c4132f1",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／false／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本standard／false／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／false／現寫", [
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|2f8d0654ebce1e1f",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
      "e65d528a9d3ee89c|8ad62831f70be3e3|e3ffb7e21b92f9a2|e324dbe44d7df812",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／false／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本beginner／false／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／false／現寫", [
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|5d11a49a199bf8e2",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
      "8714481a5aa97086|b7bc7c1c65f0b89c|2dd912bcaa850203|73fb2f92afe93147",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／false／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求beginner／帳本game／false／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／false／現寫", [
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|d022fbf635bce6c6",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
      "be8c0cb9fed2a007|8ad62831f70be3e3|59cc3dca191ad7d4|c896c6f0c10afd32",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／false／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本standard／false／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|3bc9c9959783ee94|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／false／現寫", [
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|2046c6dfd6abb0d9",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
      "acae3827b4253d08|8ad62831f70be3e3|e3ffb7e21b92f9a2|41f4f6f017eb5cf1",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／false／進來就重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|cc0bdc7b79bb138f|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本beginner／false／搶寫入權時重播", [
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|cc0bdc7b79bb138f|cfb81f9048fe1979|c103f546dcee3506",
    ]],
    ["PR8重做／debrief／請求game／帳本game／false／現寫", [
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|436832c5eb2307b4",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
      "d1864311c1443037|b7bc7c1c65f0b89c|2dd912bcaa850203|c70966b32a23c88a",
    ]],
    ["PR8重做／debrief／請求game／帳本game／false／進來就重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
      "643d5437104296e2|4aecf3e9edb72ae6|ca158647bff92ea8|6e8dd1c040ee7935",
    ]],
    ["PR8重做／debrief／請求game／帳本game／false／搶寫入權時重播", [
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
      "643d5437104296e2|4aecf3e9edb72ae6|cfb81f9048fe1979|c103f546dcee3506",
    ]],
  ]);

Deno.test({
  name:
    "PR 8 收尾等價 harness：在基準 commit 上印出 golden（只在 HEAT_HELD_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_HEAT_HELD_GOLDEN,
  fn: async () => {
    const scoring = (c: EquivalenceCase) =>
      observableDigest(
        c,
        "true",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "true",
      );
    const rows: string[] = [];
    for (const c of heatHeldCases()) {
      rows.push(
        `    [${JSON.stringify(c.name)}, [\n      ${
          JSON.stringify(digestLine(await observableDigest(c, undefined)))
        },\n      ${
          JSON.stringify(digestLine(await observableDigest(c, "true")))
        },\n      ${JSON.stringify(digestLine(await scoring(c)))},\n    ]],`,
      );
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "PR 8 收尾：拆解卡請求帶 acceptsHeldDebrief（布林 true、字串、數字、false）× 九種模式組合 × 三條路，以及提示七條路的新版請求多帶這一欄——存檔帶著她拒絕過、寫出來與存著的都在教他約；PRACTICE_HEAT_RESPONSE 沒生效的每一種設法（未設／off／亂填／test／agency 沒開或只觀察／只開計分／只開提醒）四面逐位元組等於基準 00b7e92af 的 golden",
  ignore: PRINT_GOLDEN || PRINT_HEAT_INVITE_GOLDEN ||
    PRINT_HEAT_PROBE_GOLDEN || PRINT_HEAT_OFFENCE_GOLDEN ||
    PRINT_HEAT_COACH_GOLDEN || PRINT_HEAT_SERVE_GOLDEN ||
    PRINT_HEAT_HELD_GOLDEN,
  fn: async () => {
    const cases = heatHeldCases();
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...HEAT_HELD_BASELINE_GOLDEN.keys()].sort(),
      "golden 的案例集合與案例表不一致（要在基準 commit 上重印）",
    );
    // 拆解卡 4 種值 × 9 × 3、提示 2 × 7。
    assertEquals(cases.length, 108 + 14);
    const { compared, changedWhenOn } = await compareHeatServeFlagOff(
      cases,
      HEAT_HELD_BASELINE_GOLDEN,
    );
    assertEquals(compared, cases.length * 17);
    // 不是空的，開著時會變的：
    // - 拆解卡現寫、帳本是新手或 Game：6 種模式組合 × 4 種值 = 24（指令不同，跟送不送無關）；
    // - 拆解卡兩條重播、帳本是新手或 Game、送了布林 true：6 × 2 = 12（教他約的句子拿掉）；
    // - 提示新版請求 14（現寫與預先寫是指令、存著的四條路是一句方向）。
    // 送壞值的重播 36 案、帳本是一般模式的 36 案一個位元都不差。
    assertEquals(changedWhenOn, 24 + 12 + 14);
    console.log(
      `PR 8 收尾等價比對：${cases.length} 案、${compared} 次四面比對；開著會變的 ${changedWhenOn} 案`,
    );
  },
});

// ── 她要認得自己說過的話 第 2 刀：認得自己的話、工作的地方、送出前檢查 ───────────
// 第 2 刀新接的東西只在 `PRACTICE_SELF_CONSISTENCY` 生效時才動。上面那張案例表的對話
// （東東／阿布達比）走不到新東西會看的那幾種話，所以這裡另外補一組**走得到**的：他原樣
// 引用她講過的詞、她上一則把自己的詞賴給他、她這一則正要賴（開著時會重寫的那一種），
// 再加同一段對話的提示與拆解卡（她工作的地方會進去的兩處）。
//
// golden 是在基準 commit 8db5fe5d9（第 2 刀接線前）上印的：把這個檔複製到基準那棵樹上，
// `SELF_OWN_WORDS_PRINT_GOLDEN=1 deno test -A <本檔> --filter 第2刀` 印出下面那張表（那棵
// 樹沒有第 2 刀的程式）。所以比的是「跟基準逐位元組相同」，不是關著跟沒設自己比自己。
// 每案八格：對話判斷（未設、true）× 照片修正（未設、true）× 三支升溫開關（都未設、都 true）。
const PRINT_SELF_OWN_WORDS_GOLDEN =
  Deno.env.get("SELF_OWN_WORDS_PRINT_GOLDEN") === "1";

const OWN_WORDS_BEFORE = [
  { role: "user", text: "嗨嗨" },
  { role: "ai", text: "嗨" },
  { role: "user", text: "最近生意好嗎" },
  { role: "ai", text: "還行，就是稿子一直改\n你自己做什麼的" },
  { role: "user", text: "包工頭 系統櫃" },
  { role: "ai", text: "系統櫃老闆喔\n那你那天怎麼會出現在我們公司？" },
];
const OWN_WORDS_DISOWN_REPLY =
  "我們公司？我有說過我在公司上班嗎\n你是不是記錯人了";

function selfOwnWordsCases(): EquivalenceCase[] {
  const scenarios = [
    {
      name: "他原樣引用她的詞",
      turns: [
        ...OWN_WORDS_BEFORE,
        { role: "user", text: "妳剛說我們公司欸，妳不是接案的嗎" },
      ],
      reply: CHAT_REPLIES["一般"],
    },
    {
      name: "她上一則把自己的詞賴給他",
      turns: [
        ...OWN_WORDS_BEFORE,
        { role: "user", text: "跟你訊息設計理念啊" },
        { role: "ai", text: OWN_WORDS_DISOWN_REPLY },
        { role: "user", text: "妳自己講的啊" },
      ],
      reply: CHAT_REPLIES["一般"],
    },
    {
      // 開著時這一句會被擋下來重寫；關著照送、只打一發。
      name: "她這一則正要賴",
      turns: [
        ...OWN_WORDS_BEFORE,
        { role: "user", text: "跟你訊息設計理念啊" },
      ],
      reply: OWN_WORDS_DISOWN_REPLY,
    },
  ];
  const cases: EquivalenceCase[] = [];
  for (const mode of MODES) {
    for (const styleOn of [true, false]) {
      const base = chatCaseFor(mode, styleOn, "有style狀態", "合法", "一般");
      for (const scenario of scenarios) {
        cases.push({
          name: `第2刀／chat／${mode}／style${
            styleOn ? "開" : "關"
          }／${scenario.name}`,
          options: {
            ...base.options,
            deepSeekReplies: [scenario.reply, CLASSIFIER_VALID],
          },
          body: {
            ...(base.body as Record<string, unknown>),
            turns: scenario.turns,
          },
        });
      }
    }
    for (const kind of ["hint", "debrief"] as const) {
      const base = sideCaseFor(mode, true, kind);
      cases.push({
        ...base,
        name: `第2刀／${kind}／${mode}`,
        body: {
          ...(base.body as Record<string, unknown>),
          turns: OWN_WORDS_BEFORE,
        },
      });
    }
  }
  return cases;
}

/** 八格的順序：對話判斷 × 照片修正 × 升溫三支。 */
const SELF_OWN_WORDS_GRID = [undefined, "true"].flatMap((agency) =>
  [undefined, "true"].flatMap((photo) =>
    [false, true].map((heat) => ({ agency, photo, heat }))
  )
);

function selfOwnWordsDigest(
  c: EquivalenceCase,
  cell: {
    agency: string | undefined;
    photo: string | undefined;
    heat: boolean;
  },
  self?: string,
  user?: { id: string; email?: string | null },
  probe?: RunProbe,
): Promise<ObservableDigest> {
  return observableDigest(
    {
      ...c,
      options: {
        ...c.options,
        env: {
          ...c.options.env,
          ...(cell.photo === undefined
            ? {}
            : { [PHOTO_MEMORY_FIX_ENV]: cell.photo }),
          ...(cell.heat
            ? {
              [HEAT_SCORING_ENV]: "true",
              [HEAT_RESPONSE_ENV]: "true",
              [PROBE_REMINDER_ENV]: "true",
            }
            : {}),
          ...(self === undefined ? {} : { [SELF_CONSISTENCY_ENV]: self }),
        },
      },
    },
    cell.agency,
    user,
    probe,
  );
}

/**
 * 跟基準 8db5fe5d9 的 golden 比的那一行。基準樹沒有「小失誤補得快」：升溫計分開著時，有
 * 分數的 chat（新手與 Game）會多讀一次待補（`get_practice_heat_refill`）；這個假資料庫沒有
 * 那支函式（等於 migration 還沒套），讀不到就多印一行警告、照沒有待補的算法走原本那支。
 * 只有那幾格拿掉那一筆指定的讀取與它的那一行警告再比，而且兩樣都要剛好出現 1 次；其餘
 * 每一格（升溫沒開、一般模式、提示、拆解卡）不過濾，而且一次都不能讀。
 */
async function selfOwnWordsLineAgainstBaseline(
  c: EquivalenceCase,
  cell: {
    agency: string | undefined;
    photo: string | undefined;
    heat: boolean;
  },
  self: string | undefined,
  label: string,
): Promise<string> {
  const probe: RunProbe = { durationKeys: [] };
  const seen = await selfOwnWordsDigest(c, cell, self, undefined, probe);
  const scoredChat = cell.heat &&
    (c.name.startsWith("第2刀／chat／beginner") ||
      c.name.startsWith("第2刀／chat／game"));
  assertEquals(probe.refillReads, scoredChat ? 1 : 0, `${label} / 讀待補`);
  assertEquals(
    probe.refillReadWarnings,
    scoredChat ? 1 : 0,
    `${label} / 讀待補的警告`,
  );
  if (!scoredChat) return digestLine(seen);
  return digestLine({
    ...seen,
    rpc: probe.rpcWithoutRefillRead!,
    telemetry: probe.telemetryWithoutRefillReadWarning!,
  });
}

const SELF_OWN_WORDS_BASELINE_GOLDEN = new Map<string, readonly string[]>([
  ["第2刀／chat／standard／style開／他原樣引用她的詞", [
    "a366bc90e31913ae|444e4e27dafce2e0|942147acce9b12da|480d468c22f20a46",
    "a366bc90e31913ae|444e4e27dafce2e0|942147acce9b12da|480d468c22f20a46",
    "a366bc90e31913ae|444e4e27dafce2e0|942147acce9b12da|480d468c22f20a46",
    "a366bc90e31913ae|444e4e27dafce2e0|942147acce9b12da|480d468c22f20a46",
    "79f312c0df2bb0f9|444e4e27dafce2e0|942147acce9b12da|552d442db0dbcf0f",
    "79f312c0df2bb0f9|444e4e27dafce2e0|942147acce9b12da|552d442db0dbcf0f",
    "635b3cb91bd30e0d|444e4e27dafce2e0|942147acce9b12da|f805892fde391697",
    "635b3cb91bd30e0d|444e4e27dafce2e0|942147acce9b12da|f805892fde391697",
  ]],
  ["第2刀／chat／standard／style開／她上一則把自己的詞賴給他", [
    "e139c6cad33e81fb|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
    "e139c6cad33e81fb|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
    "e139c6cad33e81fb|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
    "e139c6cad33e81fb|444e4e27dafce2e0|942147acce9b12da|5b42bdc113f9d18d",
    "9f9dcef79c8427d0|444e4e27dafce2e0|942147acce9b12da|115e775ba57234e8",
    "9f9dcef79c8427d0|444e4e27dafce2e0|942147acce9b12da|115e775ba57234e8",
    "eae38b515300e642|444e4e27dafce2e0|942147acce9b12da|6c243f5cacd3518d",
    "eae38b515300e642|444e4e27dafce2e0|942147acce9b12da|6c243f5cacd3518d",
  ]],
  ["第2刀／chat／standard／style開／她這一則正要賴", [
    "10c5adfe7e0917b9|a97986f95ff77b04|942147acce9b12da|5b42bdc113f9d18d",
    "10c5adfe7e0917b9|a97986f95ff77b04|942147acce9b12da|5b42bdc113f9d18d",
    "10c5adfe7e0917b9|a97986f95ff77b04|942147acce9b12da|5b42bdc113f9d18d",
    "10c5adfe7e0917b9|a97986f95ff77b04|942147acce9b12da|5b42bdc113f9d18d",
    "22df3d24e76589c5|a97986f95ff77b04|942147acce9b12da|c793e7545fd47cef",
    "22df3d24e76589c5|a97986f95ff77b04|942147acce9b12da|c793e7545fd47cef",
    "5cf25686b077a3be|a97986f95ff77b04|942147acce9b12da|3ec21416e19f6c5d",
    "5cf25686b077a3be|a97986f95ff77b04|942147acce9b12da|3ec21416e19f6c5d",
  ]],
  ["第2刀／chat／standard／style關／他原樣引用她的詞", [
    "c7fb495d4256b15a|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "c7fb495d4256b15a|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "c7fb495d4256b15a|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "c7fb495d4256b15a|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "9c3cb697d40a86a5|444e4e27dafce2e0|942147acce9b12da|51e2ee440cc77d1e",
    "9c3cb697d40a86a5|444e4e27dafce2e0|942147acce9b12da|51e2ee440cc77d1e",
    "90af26dc5fac80eb|444e4e27dafce2e0|942147acce9b12da|401c45fd5a8b6cec",
    "90af26dc5fac80eb|444e4e27dafce2e0|942147acce9b12da|401c45fd5a8b6cec",
  ]],
  ["第2刀／chat／standard／style關／她上一則把自己的詞賴給他", [
    "3f7a3ff580af9f77|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "3f7a3ff580af9f77|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "3f7a3ff580af9f77|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "3f7a3ff580af9f77|444e4e27dafce2e0|942147acce9b12da|cabaffd2013ea6fd",
    "fed0b2c5d7b5ebcf|444e4e27dafce2e0|942147acce9b12da|ea086a06485d73c9",
    "fed0b2c5d7b5ebcf|444e4e27dafce2e0|942147acce9b12da|ea086a06485d73c9",
    "ffa4aaa92f6d4be4|444e4e27dafce2e0|942147acce9b12da|79f7da61e1aea49e",
    "ffa4aaa92f6d4be4|444e4e27dafce2e0|942147acce9b12da|79f7da61e1aea49e",
  ]],
  ["第2刀／chat／standard／style關／她這一則正要賴", [
    "a917610a184071a4|a97986f95ff77b04|942147acce9b12da|cabaffd2013ea6fd",
    "a917610a184071a4|a97986f95ff77b04|942147acce9b12da|cabaffd2013ea6fd",
    "a917610a184071a4|a97986f95ff77b04|942147acce9b12da|cabaffd2013ea6fd",
    "a917610a184071a4|a97986f95ff77b04|942147acce9b12da|cabaffd2013ea6fd",
    "21aff831fa9838e6|a97986f95ff77b04|942147acce9b12da|7a649156b8e7d0ff",
    "21aff831fa9838e6|a97986f95ff77b04|942147acce9b12da|7a649156b8e7d0ff",
    "9e53609ff8e8bd9f|a97986f95ff77b04|942147acce9b12da|2b41c153679d681d",
    "9e53609ff8e8bd9f|a97986f95ff77b04|942147acce9b12da|2b41c153679d681d",
  ]],
  ["第2刀／hint／standard", [
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
    "643d5437104296e2|c9ee7a8a99515434|ca158647bff92ea8|e3b0c44298fc1c14",
  ]],
  ["第2刀／debrief／standard", [
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|d36d2939e52c933d",
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|d36d2939e52c933d",
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|d36d2939e52c933d",
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|d36d2939e52c933d",
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|7a1180e2dc62cb3a",
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|7a1180e2dc62cb3a",
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|7a1180e2dc62cb3a",
    "c8c2a7f4d18079d9|4d813cf67931a647|e4208f69770442ed|7a1180e2dc62cb3a",
  ]],
  ["第2刀／chat／beginner／style開／他原樣引用她的詞", [
    "b3d4b14663effdc8|40607d6481b9863d|8cfaed58de20d77e|ae51bc73eec4bc98",
    "b3d4b14663effdc8|40607d6481b9863d|8cfaed58de20d77e|2be9f68478a659f5",
    "b3d4b14663effdc8|40607d6481b9863d|8cfaed58de20d77e|ae51bc73eec4bc98",
    "b3d4b14663effdc8|40607d6481b9863d|8cfaed58de20d77e|2be9f68478a659f5",
    "ee31ddb79263f49c|228f9827de1ba68f|4cb36551969f9ed5|ed8bea042dde77ec",
    "9dff186d8394a4b7|228f9827de1ba68f|72d8453ea0486088|d130c427dee2062f",
    "6fd11266ff413064|228f9827de1ba68f|4cb36551969f9ed5|9b3acd20e69f4f41",
    "35a13692a0d94e66|228f9827de1ba68f|72d8453ea0486088|b5ca72bbd99953d4",
  ]],
  ["第2刀／chat／beginner／style開／她上一則把自己的詞賴給他", [
    "a444af5f618e1a1e|40607d6481b9863d|377707428ee52024|457d6878ad072f74",
    "a444af5f618e1a1e|40607d6481b9863d|377707428ee52024|d324572e6fefb1e4",
    "a444af5f618e1a1e|40607d6481b9863d|377707428ee52024|457d6878ad072f74",
    "a444af5f618e1a1e|40607d6481b9863d|377707428ee52024|d324572e6fefb1e4",
    "1c84e9b9253e0163|228f9827de1ba68f|bc4638d1a54c390e|3cba636a530cd2c4",
    "2c2f251279b5616d|228f9827de1ba68f|983027bc6fee42ca|ae4bfb7970c1d274",
    "e2bb6ffb10c53ced|228f9827de1ba68f|bc4638d1a54c390e|f243ed7919b8bf2c",
    "1622df7f915efccb|228f9827de1ba68f|983027bc6fee42ca|6d6d96ce1a3d5cdf",
  ]],
  ["第2刀／chat／beginner／style開／她這一則正要賴", [
    "52a588ed080c348b|4fd393e2fe973907|377707428ee52024|457d6878ad072f74",
    "52a588ed080c348b|4fd393e2fe973907|377707428ee52024|d324572e6fefb1e4",
    "52a588ed080c348b|4fd393e2fe973907|377707428ee52024|457d6878ad072f74",
    "52a588ed080c348b|4fd393e2fe973907|377707428ee52024|d324572e6fefb1e4",
    "2f284ac0dd761eda|bbf1fea985cb9b09|19d9d4c9255ef5b8|a3a0a44d4d3c1726",
    "c3573bb3fcb0454e|bbf1fea985cb9b09|38b3387a469af8cb|ea053a1271f01941",
    "f9498ec0f9eaaffa|bbf1fea985cb9b09|19d9d4c9255ef5b8|8e4f7c5cf0057909",
    "dbe44628a5b32052|bbf1fea985cb9b09|38b3387a469af8cb|7f02f01e0e6ba2dd",
  ]],
  ["第2刀／chat／beginner／style關／他原樣引用她的詞", [
    "f31a593941108e03|40607d6481b9863d|dcbcb65fd81efe3e|f5cdab745be1d085",
    "f31a593941108e03|40607d6481b9863d|dcbcb65fd81efe3e|faff119cfdbd10d3",
    "f31a593941108e03|40607d6481b9863d|dcbcb65fd81efe3e|f5cdab745be1d085",
    "f31a593941108e03|40607d6481b9863d|dcbcb65fd81efe3e|faff119cfdbd10d3",
    "a700ad575a34db89|228f9827de1ba68f|70a1e9d0782414cd|980796a83105ff91",
    "6939cab43cfaa1cc|228f9827de1ba68f|437326e9bc86ba8b|a5de3e26712c0c70",
    "88267da3e31f9005|228f9827de1ba68f|70a1e9d0782414cd|446f94cce3482b78",
    "7a3adc71ce135487|228f9827de1ba68f|437326e9bc86ba8b|fcb553efddda25f3",
  ]],
  ["第2刀／chat／beginner／style關／她上一則把自己的詞賴給他", [
    "4846f263f5e06250|40607d6481b9863d|dcbcb65fd81efe3e|f5cdab745be1d085",
    "4846f263f5e06250|40607d6481b9863d|dcbcb65fd81efe3e|faff119cfdbd10d3",
    "4846f263f5e06250|40607d6481b9863d|dcbcb65fd81efe3e|f5cdab745be1d085",
    "4846f263f5e06250|40607d6481b9863d|dcbcb65fd81efe3e|faff119cfdbd10d3",
    "108b269dcc780809|228f9827de1ba68f|ea2a1c652c99cb6b|2cd3a00950e30832",
    "a8f26d6751a951df|228f9827de1ba68f|cc6478ac14b6c4b4|6f76706bda81f420",
    "330a079d4f1c99da|228f9827de1ba68f|ea2a1c652c99cb6b|3308f4d175088527",
    "cec9332290f741e6|228f9827de1ba68f|cc6478ac14b6c4b4|0024cf57f86ec8ad",
  ]],
  ["第2刀／chat／beginner／style關／她這一則正要賴", [
    "95b0f5a9b7ff4851|4fd393e2fe973907|dcbcb65fd81efe3e|f5cdab745be1d085",
    "95b0f5a9b7ff4851|4fd393e2fe973907|dcbcb65fd81efe3e|faff119cfdbd10d3",
    "95b0f5a9b7ff4851|4fd393e2fe973907|dcbcb65fd81efe3e|f5cdab745be1d085",
    "95b0f5a9b7ff4851|4fd393e2fe973907|dcbcb65fd81efe3e|faff119cfdbd10d3",
    "d6c3086bef0c5c02|bbf1fea985cb9b09|2cd0406d4524f3ac|6dcfdf740a78dae1",
    "932ff150d960289e|bbf1fea985cb9b09|4fec6564fbb8d8a0|05c34b25a72237bc",
    "17acbd88a2d973a5|bbf1fea985cb9b09|2cd0406d4524f3ac|2994424a35e6b60f",
    "2fc0820838521baa|bbf1fea985cb9b09|4fec6564fbb8d8a0|914101f9098375a1",
  ]],
  ["第2刀／hint／beginner", [
    "921112fd0ade663d|c5d714c2c42067b5|af3645bfecbe6a8f|3e13319be9488c42",
    "921112fd0ade663d|c5d714c2c42067b5|af3645bfecbe6a8f|3e13319be9488c42",
    "921112fd0ade663d|c5d714c2c42067b5|af3645bfecbe6a8f|3e13319be9488c42",
    "921112fd0ade663d|c5d714c2c42067b5|af3645bfecbe6a8f|3e13319be9488c42",
    "921112fd0ade663d|c5d714c2c42067b5|af3645bfecbe6a8f|4fa4eecbe19cf5c1",
    "8c0fc96f26ffded0|c5d714c2c42067b5|af3645bfecbe6a8f|5e59038f96811f31",
    "921112fd0ade663d|c5d714c2c42067b5|af3645bfecbe6a8f|4fa4eecbe19cf5c1",
    "8c0fc96f26ffded0|c5d714c2c42067b5|af3645bfecbe6a8f|5e59038f96811f31",
  ]],
  ["第2刀／debrief／beginner", [
    "c934ffd7aa1eac7b|4d813cf67931a647|d4c5e22bdcc3d87f|0166f696d732880b",
    "c934ffd7aa1eac7b|4d813cf67931a647|d4c5e22bdcc3d87f|0166f696d732880b",
    "c934ffd7aa1eac7b|4d813cf67931a647|d4c5e22bdcc3d87f|0166f696d732880b",
    "c934ffd7aa1eac7b|4d813cf67931a647|d4c5e22bdcc3d87f|0166f696d732880b",
    "c934ffd7aa1eac7b|4d813cf67931a647|d4c5e22bdcc3d87f|28988febe7d63a5b",
    "4c286d7315582b67|4d813cf67931a647|d4c5e22bdcc3d87f|f075b157661c9a5f",
    "c934ffd7aa1eac7b|4d813cf67931a647|d4c5e22bdcc3d87f|28988febe7d63a5b",
    "4c286d7315582b67|4d813cf67931a647|d4c5e22bdcc3d87f|f075b157661c9a5f",
  ]],
  ["第2刀／chat／game／style開／他原樣引用她的詞", [
    "1cd2edc37121d317|71c3ea675347f481|31950f7497c7521b|9c2dfefe705c0d7f",
    "1cd2edc37121d317|9b5ea015c7d897a9|359a31030e1bea90|be670345712e19de",
    "1cd2edc37121d317|71c3ea675347f481|31950f7497c7521b|9c2dfefe705c0d7f",
    "1cd2edc37121d317|9b5ea015c7d897a9|359a31030e1bea90|be670345712e19de",
    "caafbfbcef88ccc5|228f9827de1ba68f|6c945bc2d5a19269|1e0d3bdd3bdf5191",
    "62e4d10cf83983cb|228f9827de1ba68f|7de3bb245156c6e6|d34d229582c0d552",
    "8bab24de459a0310|228f9827de1ba68f|6c945bc2d5a19269|e562ef9f1e15868e",
    "ab17cbc416d4e08d|228f9827de1ba68f|7de3bb245156c6e6|b07b22f4b510773d",
  ]],
  ["第2刀／chat／game／style開／她上一則把自己的詞賴給他", [
    "fc87947b0b051658|71c3ea675347f481|fe084fb1fd9ff859|92920290660c59ec",
    "d91fb03ce7da4dd3|9b5ea015c7d897a9|0c780c8419539fab|cd2a09f60aebfa5e",
    "fc87947b0b051658|71c3ea675347f481|fe084fb1fd9ff859|92920290660c59ec",
    "d91fb03ce7da4dd3|9b5ea015c7d897a9|0c780c8419539fab|cd2a09f60aebfa5e",
    "0738048199d7ac15|228f9827de1ba68f|83cfa6f0f991a735|5f8ec73926112147",
    "cc6637ef1e77f2b2|228f9827de1ba68f|349a161de4167c3a|b113d76c80aed404",
    "4e02d3bb27f2b316|228f9827de1ba68f|83cfa6f0f991a735|0f43a4ba7b894dbb",
    "b031e3468b470054|228f9827de1ba68f|349a161de4167c3a|c2945772cc5fe1e1",
  ]],
  ["第2刀／chat／game／style開／她這一則正要賴", [
    "e4cd8211fe07699a|70e91b7593f67a83|fe084fb1fd9ff859|92920290660c59ec",
    "329dc343ec4386c9|6c575d091b77e78c|0c780c8419539fab|cd2a09f60aebfa5e",
    "e4cd8211fe07699a|70e91b7593f67a83|fe084fb1fd9ff859|92920290660c59ec",
    "329dc343ec4386c9|6c575d091b77e78c|0c780c8419539fab|cd2a09f60aebfa5e",
    "5b65f18e9104742e|bbf1fea985cb9b09|39694056517d5337|40d289a1e86b6837",
    "7be69d3a6a0f227b|bbf1fea985cb9b09|3350b7decdca36f6|51f2a5ff94fc1995",
    "3496faa4e70c3653|bbf1fea985cb9b09|39694056517d5337|6aa57a61e5309f32",
    "b8cfd4d14f2e3e50|bbf1fea985cb9b09|3350b7decdca36f6|baa3f01f73b7fcb8",
  ]],
  ["第2刀／chat／game／style關／他原樣引用她的詞", [
    "63b069d027bf9dd7|71c3ea675347f481|cd0bf2fc3d7f5805|fe41e8992e85d8e6",
    "63b069d027bf9dd7|9b5ea015c7d897a9|301c6ed507baa10b|8a85d56348d9f2e9",
    "63b069d027bf9dd7|71c3ea675347f481|cd0bf2fc3d7f5805|fe41e8992e85d8e6",
    "63b069d027bf9dd7|9b5ea015c7d897a9|301c6ed507baa10b|8a85d56348d9f2e9",
    "253695a124495ff2|228f9827de1ba68f|d2f35a0bbb427499|9b51051483b2df3a",
    "a259ca7a49e654b8|228f9827de1ba68f|0998e35d7481c6d5|6a65ec27201fa590",
    "09c37db9639c60db|228f9827de1ba68f|d2f35a0bbb427499|b8ebd1fae6769e6c",
    "4c5100d63ca0cb29|228f9827de1ba68f|0998e35d7481c6d5|549417c11d4ff1b5",
  ]],
  ["第2刀／chat／game／style關／她上一則把自己的詞賴給他", [
    "9a68b3b62e528ce0|71c3ea675347f481|cd0bf2fc3d7f5805|fe41e8992e85d8e6",
    "a2aaa505d57e927e|9b5ea015c7d897a9|607f24ad7c452ee8|8a85d56348d9f2e9",
    "9a68b3b62e528ce0|71c3ea675347f481|cd0bf2fc3d7f5805|fe41e8992e85d8e6",
    "a2aaa505d57e927e|9b5ea015c7d897a9|607f24ad7c452ee8|8a85d56348d9f2e9",
    "98fc6b770eae01d0|228f9827de1ba68f|a159238abde3cbfc|8899208e979046fe",
    "40f6a4e3d112c929|228f9827de1ba68f|9306962e236699a2|4b6f5f8fab95095b",
    "78efc87a571cf77c|228f9827de1ba68f|a159238abde3cbfc|a78f1e37fd3caf6e",
    "c94d7e389ff28210|228f9827de1ba68f|9306962e236699a2|737c0b69cf001832",
  ]],
  ["第2刀／chat／game／style關／她這一則正要賴", [
    "dfd4bb4d5854ee90|70e91b7593f67a83|cd0bf2fc3d7f5805|fe41e8992e85d8e6",
    "aef24d6a20eb91e1|6c575d091b77e78c|607f24ad7c452ee8|8a85d56348d9f2e9",
    "dfd4bb4d5854ee90|70e91b7593f67a83|cd0bf2fc3d7f5805|fe41e8992e85d8e6",
    "aef24d6a20eb91e1|6c575d091b77e78c|607f24ad7c452ee8|8a85d56348d9f2e9",
    "1488f7465ec56e2b|bbf1fea985cb9b09|472f6984ddc5fa2e|31c483dfe4a1ca22",
    "76cc89c5b94d364c|bbf1fea985cb9b09|3d8bf1773207044d|802d1178e73ecb58",
    "65b6123b81cebf7a|bbf1fea985cb9b09|472f6984ddc5fa2e|09ec3ed4b5e0f8b1",
    "5554a3607fb8bb22|bbf1fea985cb9b09|3d8bf1773207044d|43a5159625f155b4",
  ]],
  ["第2刀／hint／game", [
    "83672b5a20cb2a26|2d0dca197be9e89b|af3645bfecbe6a8f|66c3ef2ffc1c89ff",
    "83672b5a20cb2a26|2d0dca197be9e89b|af3645bfecbe6a8f|66c3ef2ffc1c89ff",
    "83672b5a20cb2a26|2d0dca197be9e89b|af3645bfecbe6a8f|66c3ef2ffc1c89ff",
    "83672b5a20cb2a26|2d0dca197be9e89b|af3645bfecbe6a8f|66c3ef2ffc1c89ff",
    "83672b5a20cb2a26|2d0dca197be9e89b|af3645bfecbe6a8f|8d0e001caf4ce88b",
    "b0f43f34c1916b65|2d0dca197be9e89b|af3645bfecbe6a8f|4252e22ec46bf8d9",
    "83672b5a20cb2a26|2d0dca197be9e89b|af3645bfecbe6a8f|8d0e001caf4ce88b",
    "b0f43f34c1916b65|2d0dca197be9e89b|af3645bfecbe6a8f|4252e22ec46bf8d9",
  ]],
  ["第2刀／debrief／game", [
    "3bbf6ae748a116ba|2f97a095d1d75e7a|b7fe848d8efa0772|d2743af03b97c722",
    "3bbf6ae748a116ba|2f97a095d1d75e7a|b7fe848d8efa0772|d2743af03b97c722",
    "3bbf6ae748a116ba|2f97a095d1d75e7a|b7fe848d8efa0772|d2743af03b97c722",
    "3bbf6ae748a116ba|2f97a095d1d75e7a|b7fe848d8efa0772|d2743af03b97c722",
    "3bbf6ae748a116ba|2f97a095d1d75e7a|b7fe848d8efa0772|7904446913939568",
    "245d4df8d9223d31|2f97a095d1d75e7a|b7fe848d8efa0772|9f322b9abab84010",
    "3bbf6ae748a116ba|2f97a095d1d75e7a|b7fe848d8efa0772|7904446913939568",
    "245d4df8d9223d31|2f97a095d1d75e7a|b7fe848d8efa0772|9f322b9abab84010",
  ]],
]);

Deno.test({
  name:
    "第2刀 等價 harness：在基準 commit 上印出 golden（只在 SELF_OWN_WORDS_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_SELF_OWN_WORDS_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of selfOwnWordsCases()) {
      const cells: string[] = [];
      for (const cell of SELF_OWN_WORDS_GRID) {
        cells.push(
          `    ${
            JSON.stringify(digestLine(await selfOwnWordsDigest(c, cell)))
          },`,
        );
      }
      rows.push(`  [${JSON.stringify(c.name)}, [\n${cells.join("\n")}\n  ]],`);
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "第2刀：他引用她的詞、她上一則賴掉、她這一則正要賴，加上同一段對話的提示與拆解卡——PRACTICE_SELF_CONSISTENCY 沒生效的每一種設法（未設／off／亂填／大寫／空字串／test 一般帳號／對話判斷沒開）× 照片修正 × 三支升溫開關，四面逐位元組等於基準 8db5fe5d9 的 golden",
  ignore: PRINT_GOLDEN || PRINT_HEAT_INVITE_GOLDEN ||
    PRINT_HEAT_PROBE_GOLDEN || PRINT_HEAT_OFFENCE_GOLDEN ||
    PRINT_HEAT_COACH_GOLDEN || PRINT_HEAT_SERVE_GOLDEN ||
    PRINT_HEAT_HELD_GOLDEN || PRINT_SELF_OWN_WORDS_GOLDEN,
  fn: async () => {
    const cases = selfOwnWordsCases();
    assertEquals(
      cases.map((c) => c.name).sort(),
      [...SELF_OWN_WORDS_BASELINE_GOLDEN.keys()].sort(),
      "golden 的案例集合與案例表不一致（要在基準 commit 上重印）",
    );
    // 三種模式 ×（說話習慣開／關 × 三種對話 ＋ 提示 ＋ 拆解卡）。
    assertEquals(cases.length, 3 * (2 * 3 + 2));
    let compared = 0;
    const changedWhenOn: string[] = [];
    for (const c of cases) {
      const golden = SELF_OWN_WORDS_BASELINE_GOLDEN.get(c.name)!;
      assertEquals(golden.length, SELF_OWN_WORDS_GRID.length);
      for (const [index, cell] of SELF_OWN_WORDS_GRID.entries()) {
        const label = `${c.name} / ${JSON.stringify(cell)}`;
        // 沒生效的每一種寫法：等於基準。
        for (const self of [undefined, "off", "亂填", "TRUE", "", "test"]) {
          const selfLabel = `${label} / self=${JSON.stringify(self)}`;
          assertEquals(
            await selfOwnWordsLineAgainstBaseline(c, cell, self, selfLabel),
            golden[index],
            selfLabel,
          );
          compared++;
        }
        if (cell.agency === undefined) {
          // 對話判斷沒開：這支設成 true、測試帳號設成 test 都不生效。
          assertEquals(
            await selfOwnWordsLineAgainstBaseline(
              c,
              cell,
              "true",
              `${label} / self=true`,
            ),
            golden[index],
            `${label} / self=true`,
          );
          assertEquals(
            await selfOwnWordsDigest(c, cell, "test", TEST_ACCOUNT),
            await selfOwnWordsDigest(c, cell, undefined, TEST_ACCOUNT),
            `${label} / 測試帳號 self=test`,
          );
          // 只觀察（shadow）：設成 true 也跟沒設一樣。
          assertEquals(
            await selfOwnWordsDigest(c, { ...cell, agency: "shadow" }, "true"),
            await selfOwnWordsDigest(c, { ...cell, agency: "shadow" }),
            `${label} / shadow ＋ self=true`,
          );
          compared += 3;
        }
      }
      // 不是空的：對話判斷開著、這支也開著時，這些案例送給模型的字真的不一樣。
      const cell = { agency: "true", photo: undefined, heat: false };
      const on = await selfOwnWordsDigest(c, cell, "true");
      const index = SELF_OWN_WORDS_GRID.findIndex((g) =>
        g.agency === "true" && g.photo === undefined && !g.heat
      );
      if (digestLine(on) !== golden[index]) changedWhenOn.push(c.name);
    }
    assertEquals(compared, cases.length * (8 * 6 + 4 * 3));
    // 開著時每一案都會變（聊天的指令、提示與拆解卡裡她工作的地方）；只有一般模式的提示
    // 不變——那一案八格的 golden 全部相同，哪一支開關都動不到它。
    assertEquals(
      changedWhenOn.sort(),
      cases.map((c) => c.name).filter((name) =>
        name !== "第2刀／hint／standard"
      )
        .sort(),
    );
    console.log(
      `第2刀等價比對：${cases.length} 案、${compared} 次四面比對；開著會變的 ${changedWhenOn.length} 案`,
    );
  },
});
