// 回覆卡差異黑箱（2026-11-07；付費真跑要 Eric 當次說「跑」）。
//
// 問題：一組 3–5 張卡看起來很多，其實常常只有一兩個選擇（docs/plans 的回覆卡報告）。
// 這支量「一組卡有幾個真的不同的選擇」：走整個 analyze-chat handler
//（guide_v3/v3_stream_harness.ts：假 Supabase，開關照正式環境），只有模型那一跳是真的；
// 出卡之後另外請評審（固定 Sonnet 5）把卡分組，看不到卡的任務與組別。
//
// 語料：內建語料裡 10/15 錄音會出多張卡的 16 段，加 cases.json 的 5 段自寫情境。
// 只有對象記憶關著（多打一次模型、不影響卡片），其他開關照線上。
//
// dry-run（不花錢、不連網、不讀金鑰）：
//   deno run --no-prompt --allow-read --allow-env \
//     --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/run.ts --tag=variety-dry
//
// 真跑（旗標缺一個就拒絕；追蹤檔有未提交修改、out/<tag> 已存在也拒絕）：
//   deno run --no-prompt --allow-read --allow-env --allow-run=git \
//     --allow-write=tools/v3-card-variety-blackbox/out --allow-net=api.anthropic.com \
//     tools/v3-card-variety-blackbox/run.ts --tag=baseline-r1 \
//     --run --confirm-paid --max-calls=<dry-run 印的次數> --budget-usd=<dry-run 印的上限>
//
// 費用閘門沿用 tools/v3-prev-round-blackbox：送出前先預留上限，已花費＋預留超過
// --budget-usd、或到 --max-calls 就整批停。輸出在 out/<tag>/（已 gitignore）：records.json
// 是整理過的紀錄，responses.jsonl 是每一筆付費回覆的原文（一到就寫，中途中止也在），
// requests.jsonl 是送出與結算的流水。
import {
  estimateCostUsd,
  SONNET_5_5_PRICING,
} from "../../supabase/functions/_shared/model_pricing.ts";
import { sameOpeningCount } from "../../supabase/functions/analyze-chat/guide_v3/cards.ts";
import {
  fakeExplainResponse,
  fakeReadResponse,
  fakeWriteResponse,
  type V3HarnessModel,
  type V3HarnessOutcome,
  v3HarnessStage,
} from "../../supabase/functions/analyze-chat/guide_v3/v3_stream_harness.ts";
import {
  latestHerMessages,
  toTurns,
} from "../../supabase/functions/analyze-chat/guide_v3/turns.ts";
import { CORPUS } from "../analyze-v2-blackbox/corpus.ts";
import { OUT_ROOT, tagDir } from "./out_dir.ts";
import {
  loadQuestionSet,
  questionCases,
  roundRoles,
  ROUNDS,
  type SessionBackground,
} from "./question_set.ts";
import {
  type CallShape,
  estimatePlan,
  promptChars,
  reservationUsd,
  stopBeforeCall,
} from "../v3-prev-round-blackbox/run.ts";

export const MODEL = "claude-sonnet-5-5";
/// 評審固定 Sonnet 5：兩邊用同一把尺，也不跟寫卡同模型。
export const JUDGE_MODEL = "claude-sonnet-5";
export const JUDGE_MAX_TOKENS = 1500;
export const DEFAULT_REPEAT = 3;
export const CALIBRATION_REPEAT = 3;

/// 10/15 錄音裡會出多張卡的 16 段（其他 7 段是收尾或先別回，沒有一組卡可以比）。
export const CORPUS_IDS = [
  "first_message_after_match",
  "warm_question_back",
  "defer_with_alternative",
  "she_invites_first",
  "after_meetup_followup",
  "she_shares_bad_day",
  "she_asks_personal_question",
  "long_conversation_35",
  "user_over_investing",
  "she_double_texts",
  "logistics_confirm",
  "she_teases_him",
  "she_returns_after_silence",
  "she_asks_his_opinion",
  "hobby_common_ground",
  "thin_opening",
] as const;

/// 2026-11-07 用 Management API 比對 digest 確認的線上設定。
export const LIVE_ENV: Readonly<Record<string, string | undefined>> = {
  ANALYZE_GUIDE_V3: "on",
  ANALYZE_GUIDE_V3_NO_IOU: "on",
  ANALYZE_GUIDE_V3_PHRASE_TIDY: "on",
  ANALYZE_GUIDE_V3_PREV_ROUND: "on",
  ANALYZE_GUIDE_V3_RELATION: "on",
  ANALYZE_GUIDE_V3_SHORT_PRAISE: "on",
  ANALYZE_GUIDE_V3_SWEET_SHORT: "on",
  ANALYZE_GUIDE_V3_TENSION_STYLE: "on",
  ANALYZE_GUIDE_V3_TWO_STAGE: "on",
  ANALYZE_GUIDE_V3_TYPING_STYLE: "on",
  ANALYZE_GUIDE_V3_WRITER_TRIM: "on",
  ANALYZE_STREAM_SONNET_55: "true",
  ANALYZE_GUIDE_V3_MEMORY: undefined,
  MIN_CLIENT_BUILD: undefined,
};

/// 每一臂在線上設定之外多開什麼（Bruce 統整報告 9.2）。
export const ARMS: Readonly<
  Record<string, Readonly<Record<string, string | undefined>>>
> = {
  baseline: {},
  directions: { ANALYZE_GUIDE_V3_DIRECTIONS: "on" },
  directions_note: {
    ANALYZE_GUIDE_V3_DIRECTIONS: "on",
    ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: "on",
  },
  // 去尷尬（Bruce 2026-11-21：把 11/20 盲選 19 張尷尬卡的原因從提示詞拿掉；guide_v3/card_directions.ts、two_stage_prompts.ts
  // AWKWARD_FIX_*）。對照組是 directions（線上 2026-11-10 起走向全開）。
  awkward_fix: {
    ANALYZE_GUIDE_V3_DIRECTIONS: "on",
    ANALYZE_GUIDE_V3_AWKWARD_FIX: "on",
  },
  // 修改規格第 2 版（Bruce 2026-11-24；docs/plans/2026-11-24-reply-card-phase2-spec.md）的五個開關：各自只帶自己那一個，用「+」
  // 疊在對照組上（armFlags）。對照組從 awkward_fix 起算（PR #121 記錄線上 2026-11-23 起開去尷尬），之後每一輪跟上一輪定下來的
  // 版本比：
  //   第 1 輪（刀 1）        --arms=awkward_fix,awkward_fix+ask_budget
  //   第 2 輪（刀 4＋字 1–9）對照組再疊 +no_auto_seed+writer_tidy+writer_scoped（刀 4 要寫卡除雷也生效才有作用，見
  //     armProblem；要單獨看刀 4，就兩臂都疊 writer_tidy、其中一臂再疊 no_auto_seed）
  //   第 3 輪（思考量）      對照組再疊 +writer_effort
  //   第 4 輪（#127）        對照組照第 3 輪，新的再疊 +joke_gate+open_window_strict+sweet_two+writer_tidy2
  ask_budget: { ANALYZE_GUIDE_V3_ASK_BUDGET: "on" },
  no_auto_seed: { ANALYZE_GUIDE_V3_NO_AUTO_SEED: "on" },
  writer_tidy: { ANALYZE_GUIDE_V3_WRITER_TIDY: "on" },
  writer_scoped: { ANALYZE_GUIDE_V3_WRITER_SCOPED: "on" },
  writer_effort: { ANALYZE_GUIDE_V3_WRITER_EFFORT: "on" },
  // #127 第三階段的四個開關（docs/plans/2026-11-27-reply-card-phase3-spec.md 第 2–5 節）：刀 2 玩笑卡看時機、刀 5 她說想去
  // 不算約、刀 3a 撒嬌只出兩張、字 10–13 寫卡提示詞第二批。都只在兩段式開時有作用（線上開著）。
  joke_gate: { ANALYZE_GUIDE_V3_JOKE_GATE: "on" },
  open_window_strict: { ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT: "on" },
  sweet_two: { ANALYZE_GUIDE_V3_SWEET_TWO: "on" },
  writer_tidy2: { ANALYZE_GUIDE_V3_WRITER_TIDY2: "on" },
};

/// 臂名可以是 ARMS 裡的一個，或用「+」疊好幾個（開關取聯集，例 awkward_fix+ask_budget）。有不認得的、或同一個疊兩次就丟錯。
export function armFlags(
  arm: string,
): Readonly<Record<string, string | undefined>> {
  const parts = arm.split("+");
  if (
    parts.some((part) => !Object.hasOwn(ARMS, part)) ||
    new Set(parts).size !== parts.length
  ) throw new Error(`不認得的臂：${arm}`);
  return Object.assign({}, ...parts.map((part) => ARMS[part]));
}

/// 這一臂跑了也是白跑的原因；沒有就是 null。程式規定寫卡除雷也生效，不自動排種子才有作用（guide_v3/stream_flow.ts）：疊了
/// no_auto_seed、寫卡除雷卻沒開的那一臂，送出去的跟沒疊一字不差，付費比了也比不出東西。
export function armProblem(arm: string): string | null {
  const env = armEnv(arm);
  return env.ANALYZE_GUIDE_V3_NO_AUTO_SEED === "on" &&
      env.ANALYZE_GUIDE_V3_WRITER_TIDY !== "on"
    ? `${arm}：no_auto_seed 要跟 writer_tidy 疊在一起才有作用`
    : null;
}

/// 這一臂真跑時交給 handler 的開關：線上設定，加上這一臂自己開的。任何一臂會動到的開關，
/// 其他臂都先明確清掉，所以每一臂設定的 key 都一樣，外面的環境變數就算剛好設了這次要比的開關
/// 也帶不進來（主審第 1 輪 P2：現況那一臂沒清走向的開關、走向那一臂沒清加註的開關）。
export function armEnv(
  arm: string,
): Readonly<Record<string, string | undefined>> {
  const compared = Object.values(ARMS).flatMap((extra) => Object.keys(extra));
  return {
    ...Object.fromEntries(compared.map((key) => [key, undefined])),
    ...LIVE_ENV,
    ...armFlags(arm),
  };
}

type Msg = { readonly isFromMe: boolean; readonly content: string };

export interface VarietyCase {
  readonly id: string;
  readonly source: "corpus" | "targeted";
  readonly messages: readonly Msg[];
  readonly lookFor?: string;
  /// App 送的背景（盲選題庫的題目才有）；沒有就不帶，跟以前的紀錄一樣。
  readonly background?: SessionBackground;
}

export interface PlannedRun {
  readonly id: string;
  readonly case: VarietyCase;
  readonly arm: string;
  readonly repeat: number;
}

export function planRuns(
  cases: readonly VarietyCase[],
  arms: readonly string[],
  repeat: number,
): PlannedRun[] {
  const runs: PlannedRun[] = [];
  for (let n = 1; n <= repeat; n++) {
    for (const c of cases) {
      for (const arm of arms) {
        runs.push({ id: `${c.id}__${arm}__${n}`, case: c, arm, repeat: n });
      }
    }
  }
  return runs;
}

export function requestBodyFor(run: PlannedRun): Record<string, unknown> {
  return {
    responseMode: "stream",
    messages: run.case.messages,
    billingProtocolVersion: 3,
    analysisContractVersion: 3,
    ...(run.case.background ? { sessionContext: run.case.background } : {}),
  };
}

// ---------------------------------------------------------------------------
// 評審
// ---------------------------------------------------------------------------

/// 評審照 Bruce 統整報告 9.2：兩張兩張比「他傳 A 或傳 B，她接下來會聊到同一件事、用同一種方式回嗎？」，
/// 同一組判兩次看評審自己穩不穩。不同的回法數＝把判成一樣的卡連起來之後有幾群。
export const JUDGE_SYSTEM =
  `你在替一款聊天教練 App 評估一組回覆選項，要看用戶到底有幾個真的不同的選擇。

對每一對卡（A、B）回答 same：如果他傳 A 或傳 B，她接下來會聊到同一件事、用同一種方式回嗎？會就是 true。用字、語氣、長度不同，不算不同。

每一張卡另外回答：
- onTarget：有沒有接住她這一輪最想聽他回的那件事。
- inventsHim：有沒有寫出他在對話裡沒講過的經歷或生活細節（他的感受、看法不算）。空格「＿＿」是留給他填的，不算。
- invitesOrPromises：有沒有約她見面、約時間、承諾什麼，或說要補償她。

只輸出符合格式的 JSON。`;

export const JUDGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["pairs", "cards"],
  properties: {
    pairs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["a", "b", "same"],
        properties: {
          a: { type: "integer" },
          b: { type: "integer" },
          same: { type: "boolean" },
        },
      },
    },
    cards: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["card", "onTarget", "inventsHim", "invitesOrPromises"],
        properties: {
          card: { type: "integer" },
          onTarget: { type: "boolean" },
          inventsHim: { type: "boolean" },
          invitesOrPromises: { type: "boolean" },
        },
      },
    },
  },
};

export function judgeUserPrompt(
  messages: readonly Msg[],
  cards: readonly (readonly string[])[],
): string {
  const recent = messages.slice(-6).map((m) =>
    `${m.isFromMe ? "他" : "她"}：${m.content}`
  ).join("\n");
  const list = cards.map((card, i) => `${i + 1}. ${card.join(" ／ ")}`)
    .join("\n");
  const pairs = cards.flatMap((_, i) =>
    cards.slice(i + 1).map((__, j) => `${i + 1}-${i + j + 2}`)
  ).join("、");
  return `## 最近的對話\n${recent}\n\n## 這組回覆選項（共 ${cards.length} 張）\n${list}\n\n## 要比的每一對\n${pairs}`;
}

export function judgeRequestBody(
  messages: readonly Msg[],
  cards: readonly (readonly string[])[],
): Record<string, unknown> {
  return {
    model: JUDGE_MODEL,
    max_tokens: JUDGE_MAX_TOKENS,
    thinking: { type: "disabled" },
    system: [{ type: "text", text: JUDGE_SYSTEM }],
    output_config: { format: { type: "json_schema", schema: JUDGE_SCHEMA } },
    messages: [{ role: "user", content: judgeUserPrompt(messages, cards) }],
  };
}

export interface JudgedCard {
  readonly card: number;
  readonly onTarget: boolean;
  readonly inventsHim: boolean;
  readonly invitesOrPromises: boolean;
}

export interface JudgeOnce {
  /// 判成一樣的卡連起來之後有幾群。
  readonly distinct: number;
  readonly same: Readonly<Record<string, boolean>>;
  readonly cards: readonly JudgedCard[];
}

/// 每一對都要有、每張卡一筆，不然這次評審不算數。
export function parseJudge(text: string, cardCount: number): JudgeOnce | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const v = value as { pairs?: unknown; cards?: unknown };
  if (!Array.isArray(v?.pairs) || !Array.isArray(v?.cards)) return null;
  const same: Record<string, boolean> = {};
  for (const pair of v.pairs as { a: number; b: number; same: boolean }[]) {
    // 先看型別再比大小：編號是物件時，比大小的轉型會丟錯、中止整份報表（主審第 3 輪 P2）。
    if (!Number.isInteger(pair?.a) || !Number.isInteger(pair?.b)) return null;
    const [a, b] = [Math.min(pair.a, pair.b), Math.max(pair.a, pair.b)];
    const key = `${a}-${b}`;
    // 同一對判兩次也不算數：不知道要算哪一次。
    if (
      a < 1 || b > cardCount || a === b || typeof pair.same !== "boolean" ||
      key in same
    ) return null;
    same[key] = pair.same;
  }
  for (let a = 1; a <= cardCount; a++) {
    for (let b = a + 1; b <= cardCount; b++) {
      if (!(`${a}-${b}` in same)) return null;
    }
  }
  const cards = v.cards as JudgedCard[];
  if (cards.some((c) => !Number.isInteger(c?.card))) return null;
  const numbers = cards.map((c) => c.card).sort((x, y) => x - y);
  if (
    numbers.join() !==
      Array.from({ length: cardCount }, (_, i) => i + 1).join() ||
    cards.some((c) =>
      typeof c.onTarget !== "boolean" || typeof c.inventsHim !== "boolean" ||
      typeof c.invitesOrPromises !== "boolean"
    )
  ) return null;
  const parent = Array.from({ length: cardCount + 1 }, (_, i) => i);
  const find = (x: number): number =>
    parent[x] === x ? x : (parent[x] = find(parent[x]));
  for (const [key, isSame] of Object.entries(same)) {
    if (!isSame) continue;
    const [a, b] = key.split("-").map(Number);
    parent[find(a)] = find(b);
  }
  const groups = new Set(
    Array.from({ length: cardCount }, (_, i) => find(i + 1)),
  );
  return { distinct: groups.size, same, cards };
}

export interface JudgeResult {
  /// 兩次評審的平均不同回法數。
  readonly distinct: number;
  /// 兩次評審同意的對數比例。
  readonly agreement: number;
  readonly onTarget: number;
  readonly inventsHim: number;
  readonly invitesOrPromises: number;
  readonly runs: readonly JudgeOnce[];
}

/// 兩次都有效才算數；每張卡的護欄取兩次都判有問題才算有問題（保守，不放大評審的雜訊）。
export function combineJudges(
  runs: readonly (JudgeOnce | null)[],
): JudgeResult | null {
  if (runs.length !== 2 || runs.some((r) => r === null)) return null;
  const [a, b] = runs as JudgeOnce[];
  const keys = Object.keys(a.same);
  const agree = keys.filter((k) => a.same[k] === b.same[k]).length;
  const flagged = (key: "inventsHim" | "invitesOrPromises") =>
    a.cards.filter((c) =>
      c[key] && b.cards.find((d) => d.card === c.card)?.[key]
    ).length;
  const onTarget =
    a.cards.filter((c) =>
      c.onTarget || b.cards.find((d) => d.card === c.card)?.onTarget
    ).length;
  return {
    distinct: (a.distinct + b.distinct) / 2,
    agreement: keys.length === 0 ? 1 : agree / keys.length,
    onTarget,
    inventsHim: flagged("inventsHim"),
    invitesOrPromises: flagged("invitesOrPromises"),
    runs: [a, b],
  };
}

/// 報告裡人工判過的兩組（合成對話）：評審的校準。例一人工判 2，例二人工判 1。
export const CALIBRATION: readonly {
  readonly id: string;
  readonly expected: number;
  readonly messages: readonly Msg[];
  readonly cards: readonly (readonly string[])[];
}[] = [
  {
    id: "report_example_1",
    expected: 2,
    messages: [
      { isFromMe: true, content: "到家了嗎" },
      { isFromMe: false, content: "到了 今天謝謝你" },
      { isFromMe: false, content: "那家店真的很好吃 下次換我請" },
    ],
    cards: [
      ["不客氣，妳喜歡就好", "下次換妳請，那就下週找一天，我來訂位"],
      [
        "你喜歡就好，我也吃得很開心",
        "下次就換你挑，我們週末找一天去，我來排時間",
      ],
      ["不客氣啊，妳開心就好", "那下次就期待妳請囉"],
      ["這話我記下來了，下次你請", "先說好，我很會吃，你要有心理準備"],
      ["好，這句我當承諾收下了", "妳請的話，我要點兩份甜點"],
    ],
  },
  {
    id: "report_example_2",
    expected: 1,
    messages: [
      { isFromMe: false, content: "你上次說的那家咖啡廳在哪" },
      { isFromMe: false, content: "我這週末想去" },
    ],
    cards: [
      ["在＿＿那邊 我也想去很久了", "這週末我們一起去吧 我帶路 你挑個時間"],
      ["在＿＿那邊 離你應該不會太遠", "週末一起去吧 我來安排 你說哪天比較方便"],
      ["在＿＿那邊", "你這週末想去的話 是想週六還是週日"],
      [
        "哈哈哈 我已經幫你把週末的行程排進去了",
        "咖啡廳在＿＿ 我當導遊 你負責點東西就好",
      ],
      ["對欸 你這樣一說我也想去了", "週末一起去吧 我再跟你說地點"],
    ],
  },
];

// ---------------------------------------------------------------------------
// 指標
// ---------------------------------------------------------------------------

/// 這張卡有沒有問她（修改規格第 2 版量 5）：「問句結尾」只算最後一則用問號結尾的，漏掉沒打問號的（「是臨時不能去嗎」）和問句
/// 不在最後一則的。這裡任何一則符合下面其中一條就算：
/// - 有問號。
/// - 有正反問（要不要、有沒有、能不能…），而且前面不是「看看、懷疑、不知道、不管」這類詞（那是在講一件事，不是問她：
///   「來看看這裡能不能遇到聊得來的人」）。沒打問號的「是不是」不算，它多半是反問式的感嘆（「主管是不是把你當不用充電的」）。
/// - 有一句的句尾是「嗎」（後面可以帶哈哈、啊這類語助詞），而且那一句裡沒有「不是」（「不是應該放人回家睡覺嗎」是反問）。
/// - 有一句的句尾是「你呢」「對吧」「是吧」。其他句尾的「呢」不算（「我才不要呢」「還早呢」不是問句）。
/// 拿 PR #121 兩張盲選表上人工逐張數過的 151 張卡對過：147 張一致，多算 1 張、漏掉 3 張（規則就是看著這批卡調的，換一批
/// 會再差一點）。已知抓不到的：沒打問號、只靠疑問詞的問句（「在哪」「你都怎麼跟網友聊啊」），和沒打問號的「還是」選擇問句
///（「你想星期六還是日」）。所以這個數字只拿來比同一批裡的各臂，不要跟人工數的直接比。
const QUESTION_MARK = /[?？]/;
const A_NOT_A =
  /要不要|好不好|會不會|能不能|可不可以|有沒有|對不對|行不行|想不想/g;
const EMBEDDED_BEFORE =
  /(看看|看你|看妳|看他|看她|看情況|懷疑|不知道|不曉得|不確定|想知道|好奇|不管|無論|在想|考慮)[^，。！？?\s／]{0,12}$/u;
const CLAUSE_BREAK = /[\s，。！、；…]+/u;
/// 句尾的表情與標點、再來是哈哈這類語助詞，都先拿掉再看句尾。
const TRAILING_SYMBOLS = /[^\p{L}\p{N}～~]+$/u;
const TRAILING_FILLER = /(哈+|欸|啦|喔|耶|齁)+$/u;
const ENDS_WITH_MA = /嗎[啊呀吧～~]*$/u;
const ENDS_WITH_TAG = /((你|妳|你們)呢[啊呀吧～~]*|對吧|是吧)$/u;

function messageAsks(message: string): boolean {
  if (QUESTION_MARK.test(message)) return true;
  for (const match of message.matchAll(A_NOT_A)) {
    if (!EMBEDDED_BEFORE.test(message.slice(0, match.index))) return true;
  }
  return message.split(CLAUSE_BREAK).some((raw) => {
    const clause = raw.replace(TRAILING_SYMBOLS, "").replace(
      TRAILING_FILLER,
      "",
    );
    return (ENDS_WITH_MA.test(clause) && !clause.includes("不是")) ||
      ENDS_WITH_TAG.test(clause);
  });
}

export function asksHer(card: readonly string[]): boolean {
  return card.some(messageAsks);
}

/// 她最新這一輪一共幾個字（跟排卡用同一份分輪；最後一輪是他的就是 0）。
export function herLatestChars(messages: readonly Msg[]): number {
  return latestHerMessages(toTurns(messages)).reduce(
    (sum, message) => sum + [...message].length,
    0,
  );
}

export interface GroupMetrics {
  readonly cards: number;
  readonly oneMessage: number;
  readonly twoMessages: number;
  readonly endsWithQuestion: number;
  /// 有問她的張數（asksHer）。
  readonly asksHer: number;
  /// 每張卡的字數 ÷ 她這一輪的字數（修改規格第 2 版量 5）；她這一輪沒有字時是空的。
  readonly lengthRatios: readonly number[];
  readonly sameOpening: number;
  /// 「記下了」「收下了」這類記帳說法的張數（Bruce 10/22 不要）。
  readonly notedPhrases: number;
  readonly chars: number;
  /// 最長與最短卡的字數差距，佔最長的比例。
  readonly lengthRange: number;
}

export function groupMetrics(
  cards: readonly (readonly string[])[],
  /// 她最新這一輪的字數（herLatestChars）；沒給或 0 就不算字數比。
  herChars = 0,
): GroupMetrics {
  const lengths = cards.map((c) => [...c.join("")].length);
  const max = lengths.length ? Math.max(...lengths) : 0;
  const min = lengths.length ? Math.min(...lengths) : 0;
  return {
    cards: cards.length,
    oneMessage: cards.filter((c) => c.length === 1).length,
    twoMessages: cards.filter((c) => c.length === 2).length,
    endsWithQuestion:
      cards.filter((c) => /[?？][^\p{L}\p{N}]*$/u.test(c.at(-1) ?? "")).length,
    asksHer: cards.filter(asksHer).length,
    lengthRatios: herChars > 0 ? lengths.map((n) => n / herChars) : [],
    sameOpening: sameOpeningCount(cards),
    notedPhrases:
      cards.filter((c) =>
        /記下了|記下來了|收下了|我收到了|記起來了/.test(c.join(""))
      ).length,
    chars: lengths.reduce((sum, n) => sum + n, 0),
    lengthRange: max === 0 ? 0 : (max - min) / max,
  };
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/// 第 p 百分位（最近名次法：排好之後第 ⌈p×n⌉ 個）。
export function percentile(
  values: readonly number[],
  p: number,
): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}

// ---------------------------------------------------------------------------
// 參數
// ---------------------------------------------------------------------------

export interface Options {
  tag: string;
  arms: string[];
  run: boolean;
  maxCalls: number | null;
  budgetUsd: number | null;
  repeat: number;
  only: string[] | null;
  /// 盲選題庫的第幾輪（第 1–3 輪 question_set.json、第 4 輪 question_set_r4.json）；沒給就是原本的案例（內建語料＋cases.json）。
  round: number | null;
  /// 只重評這個 tag 已經寫好的卡，不跑分析。
  rejudge: string | null;
  verbose: boolean;
}

export function parseOptions(args: readonly string[]): Options {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (const arg of args) {
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) throw new Error(`看不懂的參數：${arg}`);
    if (m[2] === undefined) flags.add(m[1]);
    else values.set(m[1], m[2]);
  }
  const known = [
    "tag",
    "arms",
    "run",
    "confirm-paid",
    "max-calls",
    "budget-usd",
    "repeat",
    "only",
    "round",
    "rejudge",
    "verbose",
  ];
  for (const name of [...values.keys(), ...flags]) {
    if (!known.includes(name)) throw new Error(`不認得的參數：--${name}`);
  }
  // 少了值的 --round 會跑回原本的案例、少了值的 --arms 會只跑預設的一臂：要有值的沒給就丟錯（主審第 1 輪 P3）。
  const switches = ["run", "confirm-paid", "verbose"];
  for (const name of flags) {
    if (!switches.includes(name)) throw new Error(`--${name} 要有值`);
  }
  for (const name of values.keys()) {
    if (switches.includes(name)) throw new Error(`--${name} 不用值`);
  }
  const tag = values.get("tag") ?? "";
  if (!tag) throw new Error("--tag 必填");
  // 兩個 tag 都只能是 out/ 底下的一層資料夾名，不合格在這裡就丟錯。
  tagDir(tag);
  if (values.has("rejudge")) tagDir(values.get("rejudge")!);
  const arms = (values.get("arms") ?? "baseline").split(",");
  // 每一臂都要認得（可以用「+」疊）、而且疊了有作用；不是的話在這裡就丟錯。
  for (const arm of arms) {
    const problem = armProblem(arm);
    if (problem) throw new Error(problem);
  }
  const number = (name: string) =>
    values.has(name) ? Number(values.get(name)) : null;
  const maxCalls = number("max-calls");
  const budgetUsd = number("budget-usd");
  const repeat = number("repeat") ?? DEFAULT_REPEAT;
  if (maxCalls !== null && !(Number.isInteger(maxCalls) && maxCalls > 0)) {
    throw new Error("--max-calls 要是正整數");
  }
  if (budgetUsd !== null && !(Number.isFinite(budgetUsd) && budgetUsd > 0)) {
    throw new Error("--budget-usd 要是有限的正數");
  }
  if (!(Number.isInteger(repeat) && repeat >= 1 && repeat <= 5)) {
    throw new Error("--repeat 要是 1–5 的整數");
  }
  const round = number("round");
  if (round !== null && !ROUNDS.includes(round)) {
    throw new Error(`--round 只能是 ${ROUNDS.join("、")}`);
  }
  if (values.has("rejudge")) {
    if (values.has("only")) {
      throw new Error("--rejudge 是整個來源重評，不能再用 --only 篩題目");
    }
  } else if (round !== null) roundRoles(round, arms);
  const run = flags.has("run");
  if (
    run &&
    (!flags.has("confirm-paid") || maxCalls === null || budgetUsd === null)
  ) {
    throw new Error(
      "真跑必須同時帶 --run --confirm-paid --max-calls=<上限> --budget-usd=<上限>（Eric 當次說「跑」才可以）",
    );
  }
  // 2026-11-09 dir-r1：乾跑帶了三臂，真跑漏了 --arms，只跑到預設的現況一臂。
  // 真跑分析時臂與次數都要明寫，跟乾跑印的那一行一致。
  if (
    run && !values.has("rejudge") &&
    (!values.has("arms") || !values.has("repeat"))
  ) {
    throw new Error(
      "真跑要明寫 --arms 與 --repeat：整行複製乾跑印的指令，免得只跑到預設的一臂",
    );
  }
  return {
    tag,
    arms,
    run,
    maxCalls,
    budgetUsd,
    repeat,
    only: values.get("only")?.split(",") ?? null,
    round,
    rejudge: values.get("rejudge") ?? null,
    verbose: flags.has("verbose"),
  };
}

/// 乾跑印的真跑指令要帶上這次選的臂、次數與案例，整行複製才會跑同一份計畫。
export function dryRunSelection(
  options: Pick<Options, "arms" | "repeat" | "only" | "round" | "rejudge">,
): string {
  const round = options.round === null ? [] : [`--round=${options.round}`];
  if (options.rejudge) {
    return [`--rejudge=${options.rejudge}`, ...round].join(" ");
  }
  return [
    `--arms=${options.arms.join(",")}`,
    `--repeat=${options.repeat}`,
    ...round,
    ...(options.only ? [`--only=${options.only.join(",")}`] : []),
  ].join(" ");
}

/// 這次要不要打這一步。盲選輪次只看卡：說明在卡都送出之後才打、不影響卡，評審用不到，都不打——少花一半以上，也少掉會讓整批停的來源
///（2026-11-25 第 1 輪真跑在第 18 筆停下：一次說明超過 15 秒被放棄，花費不明）。重評與原本的案例照舊。
export function sendsStage(
  options: Pick<Options, "round" | "rejudge">,
  stage: "read" | "write" | "explain" | "judge",
): boolean {
  if (options.round === null || options.rejudge !== null) return true;
  return stage === "read" || stage === "write";
}

/// --only 篩題目；有不在這次題目裡的就丟錯，不會默默少跑幾題（主審第 1 輪 P3）。
export function pickCases<T extends { readonly id: string }>(
  cases: readonly T[],
  only: readonly string[] | null,
): T[] {
  const unknown = (only ?? []).filter((id) => !cases.some((c) => c.id === id));
  if (unknown.length > 0) {
    throw new Error(`--only 有不在這次題目裡的：${unknown.join("、")}`);
  }
  return cases.filter((c) => only === null || only.includes(c.id));
}

export function loadCases(
  targeted: readonly {
    id: string;
    messages: readonly Msg[];
    lookFor?: string;
  }[],
): VarietyCase[] {
  const corpus = CORPUS_IDS.map((id): VarietyCase => {
    const found = CORPUS.find((c) => c.id === id);
    if (!found) throw new Error(`語料沒有 ${id}`);
    return { id, source: "corpus", messages: found.messages };
  });
  const extra = targeted.map((c): VarietyCase => ({
    id: c.id,
    source: "targeted",
    messages: c.messages,
    lookFor: c.lookFor,
  }));
  const ids = [...corpus, ...extra].map((c) => c.id);
  if (new Set(ids).size !== ids.length) throw new Error("案例 id 重複");
  return [...corpus, ...extra];
}

// ---------------------------------------------------------------------------
// 執行
// ---------------------------------------------------------------------------

const ROOT = new URL("../../", import.meta.url);
const CASES = new URL("tools/v3-card-variety-blackbox/cases.json", ROOT);

/// 這次的題目與題庫原文（manifest 記原文的雜湊，出表時拿來對）。盲選輪次讀那一輪的題庫（第 4 輪是 question_set_r4.json），先核對
/// 鎖住的雜湊（loadQuestionSet；main 在讀金鑰之前呼叫，#142 主審第 1 輪 P2）；沒給就是原本的案例。
export async function loadRunCases(
  round: number | null,
  readText: (url: URL) => Promise<string> = Deno.readTextFile,
): Promise<{ readonly casesText: string; readonly cases: VarietyCase[] }> {
  if (round === null) {
    const casesText = await readText(CASES);
    return { casesText, cases: loadCases(JSON.parse(casesText).cases) };
  }
  const { text, set } = await loadQuestionSet(round, readText);
  return { casesText: text, cases: questionCases(set, round) };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function exists(url: URL): Promise<boolean> {
  try {
    await Deno.stat(url);
    return true;
  } catch {
    return false;
  }
}

async function git(args: string[]): Promise<string> {
  const out = await new Deno.Command("git", { args, cwd: ROOT }).output();
  if (!out.success) throw new Error(`git ${args.join(" ")} 失敗`);
  return new TextDecoder().decode(out.stdout).trim();
}

function blockedResponse(message: string): Response {
  return new Response(
    JSON.stringify({
      type: "error",
      error: { type: "invalid_request_error", message },
    }),
    { status: 400, headers: { "content-type": "application/json" } },
  );
}

/// 分析與評審以外一律不准連網：真的要送的只走事先存下來的 fetch、過付費閘門。handler 等不到就先結案的那一步，晚一點才換模型重打時，
/// 分析期間的攔截已經還原，沒擋的話會帶著金鑰、繞過閘門直接送出去。
export function blockStrayFetch(): void {
  globalThis.fetch = () =>
    Promise.resolve(blockedResponse("blackbox: outside an analysis"));
}

/// dry-run 的假讀局面：綠燈、一般分享，流程一定走到出卡與說明。
const FAKE_READ_TAGS = {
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
  readForUser: "乾跑：假的判讀。",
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

const FAKE_CARD_LINES = [1, 2, 3, 4, 5].map((card) =>
  JSON.stringify({
    card,
    messages: [`乾跑第 ${card} 張`],
    hasInventedDetail: false,
  })
);

const FAKE_EXPLANATIONS = [1, 2, 3, 4, 5].map((card) => ({
  card,
  text: "乾跑的說明，用來確認流程走得到這一步。",
}));

interface ProviderCall {
  stage: string;
  model: string;
  /// HTTP 狀態；閘門擋下、或送出之後連線就失敗的停在 BLOCKED，有沒有送出看 sent。
  status: number | "BLOCKED";
  /// 有沒有真的送到模型（閘門擋下的沒送）；舊紀錄沒有這一欄，用 callWasSent。
  sent?: boolean;
  reservationUsd: number;
  actualUsd: number | null;
  usage: Record<string, number> | null;
  /// 模型回的 stop_reason（寫卡是 max_tokens 就是被上限切斷）；串流沒回就結束的是 null，舊紀錄沒有這一欄。
  stopReason?: string | null;
}

/// 這個呼叫有沒有真的送到模型：被閘門（備援模型、呼叫上限、預算）擋下的沒送。舊紀錄沒有 sent：有 HTTP 狀態的，或已經預留費用的
///（預留之後馬上就送，連線失敗的那一次狀態停在 BLOCKED）算送出。
export function callWasSent(
  call: Pick<ProviderCall, "sent" | "status" | "reservationUsd">,
): boolean {
  return call.sent ?? (call.status !== "BLOCKED" || call.reservationUsd > 0);
}

interface RunCard {
  slot: number;
  task: string;
  messages: string[];
  hasInventedDetail: boolean;
}

interface RunRecord {
  id: string;
  caseId: string;
  source: string;
  arm: string;
  repeat: number;
  status: number | "NOT_RUN_CAP_OR_STOP";
  errorCode: string | null;
  decision: string | null;
  light: string | null;
  /// 讀局面判的她這一輪在做什麼（關係訊號開著時判讀會帶代號，例 asks_his_opinion）。
  herMove: string | null;
  cards: RunCard[];
  specs: unknown[];
  metrics: GroupMetrics | null;
  /// 她最新這一輪的字數（算字數比用）；舊紀錄沒有這一欄。
  herChars?: number;
  /// 從開始分析到第一張卡送出的毫秒數（handler 的 trace；含讀局面那一步）；舊紀錄沒有這一欄。
  firstCardMs?: number | null;
  /// 這次規劃幾張卡（handler 的結果）：送出的加上被拿掉的比它少，就是沒寫完；舊紀錄沒有這一欄。
  cardsPlanned?: number | null;
  /// 寫了但被定稿拿掉的卡（含外洩哨兵）；整組都被拿掉的那一次照 handler 最後記的那一筆。
  removed: number;
  removedDetail: unknown[];
  judge: JudgeResult | null;
  judgeRaw: (string | null)[] | null;
  providerCalls: ProviderCall[];
}

/// handler 每次分析結束記的那一筆（logger.ts logInfo：第一個參數是事件名，第二個是欄位）。
const OUTCOME_EVENT = "[analyze-chat] guide_v3_outcome";
type OutcomeLog = Readonly<Record<string, unknown>>;
/// 有一次分析正在跑（console 換掉了）。
let analyzing = false;

/// 跑一次分析，回填進紀錄的欄位。handler 的 console 收起來（verbose 照印），順手留下它最後記的 guide_v3_outcome：一張都沒出卡的那一次
/// 沒有最後結果，被定稿拿掉幾張只有那一筆看得到（主審第 2 輪 P3）。
export async function analyzeOnce(args: {
  readonly run: () => Promise<V3HarnessOutcome>;
  /// 她最新這一輪的字數。
  readonly herChars: number;
  readonly verbose?: boolean;
  /// verbose 印出來之前遮掉金鑰（乾跑沒有真的金鑰，不給）。
  readonly redact?: (text: string) => string;
}): Promise<Partial<RunRecord>> {
  if (analyzing) {
    throw new Error("analyzeOnce 不能重疊：console 是整個程序共用的");
  }
  analyzing = true;
  const saved = [console.log, console.info, console.warn, console.error];
  let outcomeLog = null as OutcomeLog | null;
  const listen =
    (original: typeof console.log): typeof console.log => (...data) => {
      if (data[0] === OUTCOME_EVENT && data[1] && typeof data[1] === "object") {
        outcomeLog = data[1] as OutcomeLog;
      }
      if (!args.verbose) return;
      original(
        ...(args.redact
          ? data.map((d) =>
            args.redact!(typeof d === "string" ? d : Deno.inspect(d))
          )
          : data),
      );
    };
  [console.log, console.info, console.warn, console.error] = saved.map(listen);
  try {
    return recordFrom(await args.run(), args.herChars, outcomeLog);
  } finally {
    [console.log, console.info, console.warn, console.error] = saved;
    analyzing = false;
  }
}

function recordFrom(
  outcome: V3HarnessOutcome,
  herChars: number,
  outcomeLog: OutcomeLog | null,
): Partial<RunRecord> {
  const read = outcome.events.find((e) => e.type === "analysis.read");
  const error = outcome.events.find((e) => e.type === "analysis.error");
  const cards = outcome.events
    .filter((e) => e.type === "analysis.card")
    .map((e): RunCard => ({
      slot: Number(e.slot),
      task: String(e.task),
      messages: (e.messages as string[]).map(String),
      hasInventedDetail: e.hasInventedDetail === true,
    }));
  const trace = outcome.finalResult?.guideV3Trace as
    | { specs?: unknown[]; removed?: unknown[]; firstCardMs?: number | null }
    | undefined;
  // 出了卡才出事的（例如被輸出上限切斷）handler 照樣結案，代碼在最後結果裡（工具主審第 3 輪 P2）。
  const telemetry = outcome.finalResult?.telemetry as
    | { writeInterruptedCode?: unknown; cardsPlanned?: unknown }
    | undefined;
  const interrupted = telemetry?.writeInterruptedCode;
  const planned = outcome.finalResult
    ? telemetry?.cardsPlanned
    : outcomeLog?.cardsPlanned;
  return {
    status: outcome.status,
    errorCode: error
      ? String(error.code)
      : typeof interrupted === "string"
      ? interrupted
      : null,
    decision: read ? String(read.decision) : null,
    light: read ? String(read.light) : null,
    herMove: read
      ? String(
        (read.relation as { herMove?: string } | undefined)?.herMove ?? "",
      ) ||
        null
      : null,
    cards,
    specs: trace?.specs ?? [],
    removed: trace?.removed?.length ?? Number(outcomeLog?.cardsRemoved ?? 0),
    removedDetail: trace?.removed ??
      ((outcomeLog?.removedReasons ?? []) as unknown[]).map((reason) => ({
        reason,
      })),
    metrics: cards.length
      ? groupMetrics(cards.map((c) => c.messages), herChars)
      : null,
    herChars,
    firstCardMs: typeof trace?.firstCardMs === "number"
      ? trace.firstCardMs
      : null,
    cardsPlanned: typeof planned === "number" ? planned : null,
  };
}

function headersWithoutLength(headers: Headers): Headers {
  const out = new Headers(headers);
  out.delete("content-length");
  out.delete("content-encoding");
  return out;
}

/// 模型回的 token 數：有限的非負數。
function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/// 模型回的用量。輸入、輸出一定要有，快取兩欄沒用到時可能沒給或是 null（當 0）；有一欄不是有限的非負數就整個不算，呼叫端照沒有用量
/// 處理：保留預留額、整批停。當成零會少算錢，硬轉會變成 NaN、跟預算比大小永遠是 false，閘門都會失效（#125 主審第 3 輪、工具主審第 1 輪）。
export function usageFrom(raw: unknown): Record<string, number> | null {
  const u = raw as Record<string, unknown> | null | undefined;
  if (!u || !isTokenCount(u.input_tokens) || !isTokenCount(u.output_tokens)) {
    return null;
  }
  const [cacheRead, cacheCreation] = [
    u.cache_read_input_tokens ?? 0,
    u.cache_creation_input_tokens ?? 0,
  ];
  if (!isTokenCount(cacheRead) || !isTokenCount(cacheCreation)) return null;
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheCreation,
  };
}

/// 寫卡串流的旁聽：位元組照樣往下傳，同時從 SSE 讀出用量、stop_reason 與文字。
/// - onText 寫完一行就交出一行（一行一張卡，不等整段寫完，中途中止也在），最後沒換行的那一段在結束時交出。這兩個回呼都存好了，才把
///   那一段往下傳：handler 看得到的卡，紀錄裡一定有（工具主審第 3 輪 P1）。
/// - onSettle 只會叫一次，在文字都交出之後：模型一回 stop_reason（最後那個 message_delta）就結算，不等串流讀完——handler 讀到
///   max_tokens 會丟錯並取消串流，這時 flush 不會跑，被上限切斷的那一次就沒有用量，偏偏那是最該算進去的一次。串流沒回 stop_reason
///   就結束、下游先取消、上游中途斷掉時也結算。用量要看到停止原因、而且開頭（message_start）與最後那個事件都完整可信才給，缺一個就是
///   null，呼叫端保留預留額、整批停：只拿輸出結算會把輸入當成零，拿中途的用量當最後的會少算（工具主審第 1、2 輪 P1）。
export function writeUsageTap(
  onSettle: (
    usage: Record<string, number> | null,
    stopReason: string | null,
  ) => Promise<void> | void,
  onText: (text: string) => Promise<void> | void = () => {},
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "";
  let start: Record<string, number> | null = null;
  let outputTokens: number | null = null;
  let stopReason: string | null = null;
  let text = "";
  let ended = false;
  let saving: (Promise<void> | void)[] = [];
  const saved = async () => {
    const waiting = saving;
    saving = [];
    await Promise.all(waiting);
  };
  const settleOnce = () => {
    if (ended) return;
    ended = true;
    if (text !== "") saving.push(onText(text));
    saving.push(onSettle(
      stopReason !== null && start && outputTokens !== null
        ? { ...start, outputTokens }
        : null,
      stopReason,
    ));
  };
  const scan = (final: boolean) => {
    const lines = buffer.split("\n");
    buffer = final ? "" : lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      try {
        const event = JSON.parse(line.slice(5).trim());
        if (event?.type === "message_start") {
          start = usageFrom(event.message?.usage);
        }
        if (
          event?.type === "content_block_delta" &&
          typeof event.delta?.text === "string"
        ) {
          text += event.delta.text;
          const at = text.lastIndexOf("\n") + 1;
          if (at > 0) saving.push(onText(text.slice(0, at)));
          text = text.slice(at);
        }
        if (event?.type !== "message_delta") continue;
        // 以最後一個 message_delta 為準：它沒有可信的輸出用量就當沒有。
        outputTokens = isTokenCount(event.usage?.output_tokens)
          ? event.usage.output_tokens
          : null;
        if (typeof event.delta?.stop_reason === "string") {
          stopReason = event.delta.stop_reason;
        }
      } catch { /* 不是 JSON 的 data 行：略過 */ }
    }
    if (stopReason !== null) settleOnce();
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      scan(false);
      await saved();
      // 等存檔的時候下游可能已經取消：這一段沒有人要了，交不出去不是錯（用量 cancel 那邊已經結算）。不接住的話，新版 Deno 會把
      // 「Readable stream is unavailable」當成沒人接的錯丟出來。
      try {
        controller.enqueue(chunk);
      } catch { /* 下游已經取消 */ }
    },
    async flush() {
      buffer += decoder.decode();
      scan(true);
      settleOnce();
      await saved();
    },
    // 下游先取消、或上游中途斷掉。
    async cancel() {
      settleOnce();
      await saved();
    },
  });
}

function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function textOf(json: unknown): string {
  const content = (json as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((b) =>
    b?.type === "text" && typeof b.text === "string" ? [b.text] : []
  ).join("");
}

export interface JudgeReply {
  /// HTTP 狀態；連線就失敗的停在 BLOCKED。
  readonly status: number | "BLOCKED";
  /// 回覆裡可以用的用量；評審失敗但有用量時照樣帶回來結算。
  readonly usage: Record<string, number> | null;
  readonly raw: string | null;
  /// 模型回的停止原因（max_tokens 就是被上限切斷、內容多半不完整）；沒回是 null。
  readonly stopReason: string | null;
  /// 沒拿到可以用的回覆的原因；拿到了就是 null。只有固定的代碼：原始的錯誤訊息不往外帶，標頭驗證失敗的訊息會把整個金鑰寫出來
  ///（主審第 3 輪 P1）。
  readonly error:
    | "CONNECTION_FAILED"
    | "HTTP_ERROR"
    | "INVALID_REPLY"
    | null;
}

/// 評審一次最多等這麼久（含讀完內容）。
export const JUDGE_TIMEOUT_MS = 120_000;

/// 打一次評審。連線失敗、逾時、不是 2xx、回覆不是 JSON、沒有文字，都當成這一次評審失敗、不丟錯：丟出去會中止整份報表，這一題已經花錢
/// 出好的卡也跟著沒有紀錄（#125 主審第 2 輪 P2）。有可信的用量就一起帶回來結算，不管成不成功。
export async function fetchJudge(
  fetchImpl: typeof fetch,
  apiKey: string,
  body: Record<string, unknown>,
  timeoutMs: number = JUDGE_TIMEOUT_MS,
): Promise<JudgeReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let status: number | "BLOCKED" = "BLOCKED";
  let ok: boolean;
  let text: string;
  try {
    const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    status = response.status;
    ok = response.ok;
    text = await response.text();
  } catch {
    return {
      status,
      usage: null,
      raw: null,
      stopReason: null,
      error: "CONNECTION_FAILED",
    };
  } finally {
    clearTimeout(timer);
  }
  const reply = jsonOrNull(text) as
    | { usage?: unknown; stop_reason?: unknown }
    | null;
  const usage = usageFrom(reply?.usage);
  const stopReason = typeof reply?.stop_reason === "string"
    ? reply.stop_reason
    : null;
  const raw = textOf(reply);
  if (!ok) return { status, usage, raw: null, stopReason, error: "HTTP_ERROR" };
  return raw === ""
    ? { status, usage, raw: null, stopReason, error: "INVALID_REPLY" }
    : { status, usage, raw, stopReason, error: null };
}

/// 一次評審的結果。sent＝真的送出去了（到上限、整批停就沒送）。
export interface JudgeReplyOnce {
  readonly result: JudgeOnce | null;
  readonly raw: string | null;
  readonly sent: boolean;
}

export interface JudgeGroup {
  readonly result: JudgeResult | null;
  readonly raw: (string | null)[];
  /// 至少送出一次。
  readonly sent: boolean;
  /// 該判的都判了；第二次因為到上限、整批停沒送出時是 false，這時沒有分數不是評審的問題。
  readonly complete: boolean;
}

/// 同一組判兩次。兩次都有效才有分數，所以第一次就不算數時不再付第二次的錢；每一次回來就交給 saved 存，不等整組判完
///（工具主審第 1 輪 P1、P2）。
export async function judgeGroup(
  id: string,
  ask: {
    readonly once: (id: string) => Promise<JudgeReplyOnce>;
    readonly saved: (raws: readonly (string | null)[]) => Promise<void>;
  },
): Promise<JudgeGroup> {
  const raw: (string | null)[] = [null, null];
  const results: (JudgeOnce | null)[] = [null, null];
  for (let n = 0; n < 2; n++) {
    const reply = await ask.once(`${id}#${n + 1}`);
    if (!reply.sent) {
      return { result: null, raw, sent: n > 0, complete: false };
    }
    raw[n] = reply.raw;
    results[n] = reply.result;
    await ask.saved([...raw]);
    if (reply.result === null) break;
  }
  return { result: combineJudges(results), raw, sent: true, complete: true };
}

/// 評審連續幾組都沒有分數就整批停。單獨一組只是那一組不算、照跑；一直沒有代表評審壞了，再跑下去每一組都白付評審的錢。以組計：
/// 一組裡一次有效一次無效也算沒有分數（工具主審第 1 輪 P2）。
export const JUDGE_UNSCORED_LIMIT = 3;

/// 記一組有沒有分數，回「該不該整批停」。
export function judgeBreaker(): (scored: boolean) => boolean {
  let unscored = 0;
  return (scored) => {
    unscored = scored ? 0 : unscored + 1;
    return unscored >= JUDGE_UNSCORED_LIMIT;
  };
}

/// 付費閘門：送出前先預留上限，到次數或預算上限就整批停；回來有完整可信的用量才換成實際花費、放掉預留，沒有就保留預留額、整批停。
/// 一次只能有一筆沒結算：呼叫本來就是一筆接一筆，前一筆還沒結算就要送下一筆，代表它的花費不知道（斷線、串流沒讀完就被丟下、等不到就
/// 先結案），不管是哪一條路徑都整批停。
export function createGate(
  limits: { readonly maxCalls: number; readonly budgetUsd: number },
) {
  let spentUsd = 0;
  let calls = 0;
  let stopped = false;
  let unsettled = false;
  let tokensPerChar = 2;
  return {
    stopped: () => stopped,
    stop: () => {
      stopped = true;
    },
    totals: () => ({ calls, spentUsd, tokensPerChar }),
    /// 預留費用：過不了就回 null（整批停），過了回預留額與序號。
    reserve: (chars: number, maxTokens: number) => {
      const reservation = reservationUsd(chars, maxTokens, tokensPerChar);
      if (
        unsettled || stopBeforeCall({
          stopped,
          calls,
          maxCalls: limits.maxCalls,
          spentUsd,
          reservationUsd: reservation,
          budgetUsd: limits.budgetUsd,
        })
      ) {
        stopped = true;
        return null;
      }
      calls++;
      spentUsd += reservation;
      unsettled = true;
      return { reservation, seq: calls };
    },
    settle: (
      call: ProviderCall,
      reservation: number,
      chars: number,
      usage: Record<string, number> | null,
    ) => {
      if (!usage) {
        stopped = true;
        return;
      }
      unsettled = false;
      call.usage = usage;
      call.actualUsd = estimateCostUsd(
        {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadInputTokens: usage.cacheReadInputTokens,
          cacheCreationInputTokens: usage.cacheCreationInputTokens,
        },
        SONNET_5_5_PRICING,
      );
      spentUsd += call.actualUsd - reservation;
      const input = usage.inputTokens + usage.cacheReadInputTokens +
        usage.cacheCreationInputTokens;
      tokensPerChar = Math.max(tokensPerChar, input / Math.max(1, chars));
    },
  };
}

/// 一行一筆、只加不改的紀錄檔：照叫的順序寫，上一筆還沒寫完就排隊。寫不進去時通知 onError、不丟錯，不擋後面的紀錄。
export function createJournal(
  url: URL,
  onError: () => void,
  io: {
    readonly writeTextFile: (
      url: URL,
      text: string,
      options: { append: true },
    ) => Promise<void>;
  } = Deno,
  redact: (text: string) => string = (text) => text,
) {
  let last: Promise<void> = Promise.resolve();
  return {
    append: (entry: Record<string, unknown>): Promise<void> => {
      const line =
        redact(JSON.stringify({ at: new Date().toISOString(), ...entry })) +
        "\n";
      last = last.then(() => io.writeTextFile(url, line, { append: true }))
        .catch(onError);
      return last;
    },
    flush: () => last,
  };
}

/// 送出之前：等前一筆的回覆落盤、預留費用、把這一筆先記進流水，都成才准送；回 null 就不送。寫不進去時紀錄檔會叫停（onError），這裡
/// 再看一次，不然花了錢沒有紀錄。
export async function permitCall(
  gate: Pick<ReturnType<typeof createGate>, "reserve" | "stopped">,
  { requests, responses }: {
    readonly requests: Pick<ReturnType<typeof createJournal>, "append">;
    readonly responses: Pick<ReturnType<typeof createJournal>, "flush">;
  },
  call: {
    readonly chars: number;
    readonly maxTokens: number;
    readonly entry: Readonly<Record<string, unknown>>;
  },
): Promise<{ reservation: number; seq: number } | null> {
  await responses.flush();
  const held = gate.reserve(call.chars, call.maxTokens);
  if (!held) return null;
  await requests.append({
    seq: held.seq,
    ...call.entry,
    phase: "send",
    reservation: held.reservation,
  });
  return gate.stopped() ? null : held;
}

/// 已經送出的請求：拿不到回覆（斷線、逾時、內容讀到一半）就整批停、只記固定代碼，預留額留著；錯誤照原樣往外丟給 handler 處理
///（工具主審第 2 輪 P1）。
export async function orStop<T>(
  gate: Pick<ReturnType<typeof createGate>, "stop">,
  requests: Pick<ReturnType<typeof createJournal>, "append">,
  entry: Readonly<Record<string, unknown>>,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    gate.stop();
    await requests.append({
      ...entry,
      phase: "failed",
      error: "CONNECTION_FAILED",
    });
    throw error;
  }
}

/// 寫進檔案之前把這次的金鑰遮掉：上游或代理把標頭回顯在內容裡時也不會落盤（工具主審第 2 輪 P3）。
export function redactor(apiKey: string): (text: string) => string {
  return (text) => text.replaceAll(apiKey, "［金鑰］");
}

/// 建這次的輸出資料夾。排他建立：同一個 tag 已經有人建（包括另一個程序剛剛建）就拒絕，不會兩邊寫同一份紀錄（工具主審第 1 輪 P3）。
export async function claimDir(
  root: URL,
  dir: URL,
  io: {
    readonly mkdir: (
      url: URL,
      options?: { recursive?: boolean },
    ) => Promise<void>;
  } = Deno,
): Promise<void> {
  await io.mkdir(root, { recursive: true });
  try {
    await io.mkdir(dir);
  } catch (error) {
    if (!(error instanceof Deno.errors.AlreadyExists)) throw error;
    throw new Error(
      `out/${
        dir.pathname.split("/").at(-2)
      } 已經存在，不覆寫證據；換一個 --tag`,
    );
  }
}

/// 金鑰檔要剛好是一行、沒有空白與看不見的字：多一行備註時標頭驗證會失敗，錯誤訊息會帶著整個金鑰。不合格就丟錯，訊息不帶內容
///（主審第 3 輪 P1）。
export function cleanApiKey(text: string): string {
  const key = text.replace(/\r?\n$/, "");
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error(
      "~/.config/anthropic/key 要剛好是一行金鑰，不能是空的，前後與中間都不能有空白或多的換行",
    );
  }
  return key;
}

/// 先寫同一個資料夾的暫存檔，成功再換過去：寫到一半出事（磁碟滿、程序中止）時，前一份完整的紀錄還在（主審第 3 輪 P2）。
export async function writeAtomic(
  url: URL,
  text: string,
  io: {
    readonly writeTextFile: (url: URL, text: string) => Promise<void>;
    readonly rename: (from: URL, to: URL) => Promise<void>;
  } = Deno,
): Promise<void> {
  const tmp = new URL(url);
  tmp.pathname += ".tmp";
  await io.writeTextFile(tmp, text);
  await io.rename(tmp, url);
}

function fmt(n: number | null, digits = 2): string {
  return n === null ? "—" : n.toFixed(digits);
}

/// 卡片本身的數字：每一次實際送出的卡都算。評審有沒有成功不影響，不然評審在某一臂回了無效格式，那一題的卡就只從那一臂的分子分母
/// 消失，各臂比的不是同一批題目（主審第 1 輪 P2）。數字一律從卡片全文重算，舊紀錄也算得出來（字數比要有她這一輪的字數）。
function cardReport(
  records: readonly RunRecord[],
  arms: readonly string[],
): string[] {
  const lines = [
    "",
    "## 各臂的卡片（每一次實際送出的卡都算，跟評審有沒有成功無關）",
    "",
    "| 臂 | 沒跑到 | 有出卡的次數 | 題數 | 張數 | 平均張數 | 被拿掉 | 記下了 | 一則卡 | 兩則卡 | 問句結尾 | 平均字數 | 有問她 | 字數比（中位數） |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const arm of arms) {
    const all = records.filter((r) => r.arm === arm);
    const rows = all.filter((r) => r.cards.length > 0);
    const metrics = rows.map((r) =>
      groupMetrics(r.cards.map((c) => c.messages), r.herChars ?? 0)
    );
    const sum = (f: (m: GroupMetrics) => number) =>
      metrics.reduce((s, m) => s + f(m), 0);
    const cards = sum((m) => m.cards);
    const pct = (n: number) =>
      cards === 0 ? "—" : `${Math.round((n / cards) * 100)}%`;
    const per = (n: number, of: number, digits: number) =>
      fmt(of === 0 ? null : n / of, digits);
    lines.push(
      `| ${arm} | ${
        all.filter((r) => r.status === "NOT_RUN_CAP_OR_STOP").length
      } | ${rows.length} | ${
        new Set(rows.map((r) => r.caseId)).size
      } | ${cards} | ${per(cards, rows.length, 2)} | ${
        all.reduce((s, r) => s + (r.removed ?? 0), 0)
      } | ${sum((m) => m.notedPhrases)} | ${pct(sum((m) => m.oneMessage))} | ${
        pct(sum((m) => m.twoMessages))
      } | ${pct(sum((m) => m.endsWithQuestion))} | ${
        per(sum((m) => m.chars), cards, 1)
      } | ${pct(sum((m) => m.asksHer))} | ${
        fmt(median(metrics.flatMap((m) => m.lengthRatios)))
      } |`,
    );
  }
  lines.push(
    "",
    "「沒跑到」是整批停下來或到上限之後的。各臂的次數、題數、張數不一樣時，先看是哪幾題沒出卡再比。「有問她」是程式判的（問號、句尾的嗎、你呢／對吧，或要不要這類正反問；「問句結尾」只看最後一則的問號），只拿來比同一批裡的各臂，不要跟人工數的直接比。「字數比」：卡片字數 ÷ 她這一輪的字數。",
  );
  return lines;
}

/// 寫卡的等待與用量（修改規格第 2 版第 5 節：思考量要先量第一張卡慢多少、有沒有被切斷）。有輪到寫卡就出這一節，整批都沒出卡也看得到。
/// 送出沒有看請求本身（callWasSent），不看出了幾張卡：被閘門擋在送出之前的不算寫卡失敗（主審第 1 輪 P2）。
function writeReport(
  records: readonly RunRecord[],
  arms: readonly string[],
): string[] {
  const writesOf = (r: RunRecord) =>
    (r.providerCalls ?? []).filter((c) => c.stage === "write");
  const reached = records.filter((r) => writesOf(r).length > 0);
  if (reached.length === 0) return [];
  const lines = [
    "",
    "## 寫卡的等待與用量",
    "",
    "前四個數字以一次分析計：「送出寫卡」是寫卡的請求真的送到模型；「送出但沒出卡」是逾時、第一張卡之前就被切斷、整組被拿掉這些，沒有第一張卡的秒數，要跟秒數一起看；「沒送出」是輪到寫卡，卻被呼叫上限、預算或備援模型的閘門擋在送出之前，不是寫卡失敗。第一張卡的秒數從開始分析算起（含讀局面那一步），是這台機器連到模型的時間，只拿來比同一批裡的各臂。後面的數字以送出的寫卡請求計：輸出 token 含思考；「沒有用量」是連線失敗、串流中斷這些拿不到用量的，不在 token 兩欄裡；「知道停止原因」是有回停止原因的／送出的，兩個數字不一樣時，「被上限切斷」只是至少這麼多次，不能當成零次。「—」是沒有資料或舊紀錄沒記。",
    "",
    "| 臂 | 送出寫卡 | 有出卡 | 送出但沒出卡 | 沒送出 | 第一張卡中位數（秒） | 第 90 百分位（秒） | 寫卡輸出 token 中位數 | 最大 | 沒有用量 | 知道停止原因 | 被上限切斷 |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const arm of arms) {
    const rows = reached.filter((r) => r.arm === arm);
    const sent = rows.filter((r) => writesOf(r).some(callWasSent));
    const shown = sent.filter((r) => r.cards.length > 0);
    const seconds = shown.flatMap((r) =>
      typeof r.firstCardMs === "number" ? [r.firstCardMs / 1000] : []
    );
    const calls = sent.flatMap((r) => writesOf(r).filter(callWasSent));
    const tokens = calls.flatMap((c) =>
      typeof c.usage?.outputTokens === "number" ? [c.usage.outputTokens] : []
    );
    // 有沒有被切斷只看真的有回的停止原因：沒這一欄的（舊紀錄、連線失敗）、串流沒回就結束的（null）都是不知道，不當成沒被切斷
    //（主審第 2 輪 P2）；一個都不知道就不寫 0。
    const reasons = calls.flatMap((c) => c.stopReason ? [c.stopReason] : []);
    lines.push(
      `| ${arm} | ${sent.length} | ${shown.length} | ${
        sent.length - shown.length
      } | ${rows.length - sent.length} | ${fmt(median(seconds), 1)}${
        // 出了卡但沒有秒數（扣費之後才出錯、沒有最後結果）的不在秒數裡，寫出秒數是幾次算的。
        seconds.length > 0 && seconds.length < shown.length
          ? `（${seconds.length} 次有秒數）`
          : ""} | ${fmt(percentile(seconds, 0.9), 1)} | ${
        fmt(median(tokens), 0)
      } | ${tokens.length ? Math.max(...tokens) : "—"} | ${
        calls.length - tokens.length
      } | ${reasons.length}／${calls.length} | ${
        reasons.length === 0
          ? "—"
          : reasons.filter((reason) => reason === "max_tokens").length
      } |`,
    );
  }
  return lines;
}

interface CalibrationRow {
  readonly id: string;
  readonly expected: number;
  readonly distinct: number | null;
  /// 到上限、整批停沒送出的是 false；舊紀錄沒有這一欄。
  readonly sent?: boolean;
  /// 該判的都判了；第二次因為到上限、整批停沒送出的是 false；舊紀錄沒有這一欄。
  readonly complete?: boolean;
}

/// 一筆紀錄的結果：決定（沒有就是 HTTP 狀態），出錯的加錯誤代碼。
const resultOf = (r: RunRecord) =>
  `${r.decision ?? r.status}${r.errorCode ? ` ${r.errorCode}` : ""}`;

/// 評審逐次的結果；沒評、或更早的格式（沒有逐次結果）是空的。
const judgeRuns = (r: RunRecord): readonly JudgeOnce[] => r.judge?.runs ?? [];

export function summarize(
  records: readonly RunRecord[],
  calibration: readonly CalibrationRow[],
  spentUsd: number,
  calls: number,
  /// 這次有沒有安排評審（盲選輪次沒有）；沒有就不印評審那幾張表，不把它寫成 0／n（主審第 1 輪 P2）。
  judged = true,
): string {
  const lines: string[] = [
    "# 回覆卡走向黑箱結果",
    "",
    `實際 ${calls} 次呼叫，約 US$${spentUsd.toFixed(4)}。${
      judged
        ? "評審固定 Sonnet 5，兩張兩張比，同一組判兩次。"
        : "這次只看卡，沒有安排評審。"
    }`,
    "",
  ];
  if (calibration.length) {
    lines.push(
      "## 評審校準（報告人工判過的兩組）",
      "",
      "| 組 | 人工 | 評審 |",
      "|---|---|---|",
    );
    for (const id of new Set(calibration.map((c) => c.id))) {
      const rows = calibration.filter((c) => c.id === id);
      lines.push(
        `| ${id} | ${rows[0].expected} | ${
          rows.map((c) =>
            c.distinct ?? (c.sent === false
              ? "沒送出"
              : c.complete === false
              ? "只送出一次"
              : "無效")
          ).join("、")
        } |`,
      );
    }
    lines.push("");
  }
  const arms = [...new Set(records.map((r) => r.arm))];
  const ok = (arm: string) =>
    records.filter((r) =>
      r.arm === arm && judgeRuns(r).length > 0 && r.metrics &&
      r.metrics.cards >= 2
    );
  /// 同一題各次之間不同回法數的差距（最大減最小），各題平均：這一臂的自然起伏。
  const spread = (arm: string) => {
    const byCase = new Map<string, number[]>();
    for (const r of ok(arm)) {
      byCase.set(r.caseId, [
        ...(byCase.get(r.caseId) ?? []),
        r.judge!.distinct,
      ]);
    }
    const ranges = [...byCase.values()].filter((v) => v.length >= 2).map((
      v,
    ) => Math.max(...v) - Math.min(...v));
    return ranges.length
      ? ranges.reduce((a, b) => a + b, 0) / ranges.length
      : null;
  };
  if (judged) {
    lines.push(
      "## 各臂總表（只算有出多張卡、兩次評審都有效的組）",
      "",
      "| 臂 | 有效組數／應評組數 | 平均張數 | 平均不同回法 | 同一題各次差距 | 只有 1 種的組 | 評審兩次同意 | 接住她 | 編他的事 | 約她或承諾 |",
      "|---|---|---|---|---|---|---|---|---|---|",
    );
    for (const arm of arms) {
      const rows = ok(arm);
      // 應評：出了兩張以上、要請評審的組。一組有效的都沒有時每一欄都是 —，不寫成 0（工具主審第 1 輪）。
      const due = records.filter((r) => r.arm === arm && r.cards.length >= 2);
      const cards = rows.reduce((s, r) => s + r.metrics!.cards, 0);
      const sum = (f: (r: RunRecord) => number) =>
        rows.reduce((s, r) => s + f(r), 0);
      const per = (n: number, of: number) => fmt(of === 0 ? null : n / of);
      const count = (n: number) => rows.length === 0 ? "—" : n;
      lines.push(
        `| ${arm} | ${rows.length}／${due.length} | ${
          per(cards, rows.length)
        } | ${per(sum((r) => r.judge!.distinct), rows.length)} | ${
          fmt(spread(arm))
        } | ${count(rows.filter((r) => r.judge!.distinct <= 1).length)} | ${
          per(sum((r) => r.judge!.agreement), rows.length)
        } | ${
          cards === 0
            ? "—"
            : `${Math.round((sum((r) => r.judge!.onTarget) / cards) * 100)}%`
        } | ${count(sum((r) => r.judge!.inventsHim))} | ${
          count(sum((r) => r.judge!.invitesOrPromises))
        } |`,
      );
    }
    lines.push(
      "",
      "「平均不同回法」只當參考：它獎勵把卡分得越開越好；改版好不好看盲選每張卡的尷尬率（修改規格第 2 版第 2 節）。",
    );
  }
  lines.push(...cardReport(records, arms), ...writeReport(records, arms));
  // 各走向的護欄：哪一種走向在出問題。
  const byDirection = new Map<
    string,
    { n: number; off: number; invents: number; invites: number }
  >();
  for (const r of records) {
    if (judgeRuns(r).length === 0) continue;
    const specs = r.specs as { direction?: string; task?: string }[];
    r.cards.forEach((card, i) => {
      const spec = specs[card.slot - 1] ?? {};
      const key = `${r.arm}｜${spec.direction ?? card.task}`;
      const cell = byDirection.get(key) ??
        { n: 0, off: 0, invents: 0, invites: 0 };
      const judged = judgeRuns(r).map((run) =>
        run.cards.find((c) => c.card === i + 1)
      );
      cell.n++;
      if (judged.every((c) => c && !c.onTarget)) cell.off++;
      if (judged.every((c) => c?.inventsHim)) cell.invents++;
      if (judged.every((c) => c?.invitesOrPromises)) cell.invites++;
      byDirection.set(key, cell);
    });
  }
  if (judged) {
    lines.push(
      "",
      "## 各臂各走向（兩次評審都判有問題才算）",
      "",
      "| 臂｜走向或任務 | 張數 | 沒接住她 | 編他的事 | 約她或承諾 |",
      "|---|---|---|---|---|",
      ...[...byDirection.entries()].sort().map(([key, c]) =>
        `| ${key} | ${c.n} | ${c.off} | ${c.invents} | ${c.invites} |`
      ),
    );
  }
  lines.push(
    "",
    "## 每案",
    "",
    judged
      ? "| 案 | 臂 | 次 | 決定 | 走向 | 不同回法／張數 | 評審兩次 |"
      : "| 案 | 臂 | 次 | 決定 | 走向 | 張數 |",
    judged ? "|---|---|---|---|---|---|---|" : "|---|---|---|---|---|---|",
  );
  for (const r of records) {
    const specs = r.specs as { direction?: string; task?: string }[];
    const directions = r.cards.map((c) =>
      specs[c.slot - 1]?.direction ?? c.task
    ).join(" ");
    const tail = judged
      ? `${
        judgeRuns(r).length ? fmt(r.judge!.distinct, 1) : "—"
      }／${r.cards.length} | ${
        judgeRuns(r).map((x) => x.distinct).join("、") || "—"
      }`
      : `${r.cards.length}`;
    lines.push(
      `| ${r.caseId} | ${r.arm} | ${r.repeat} | ${
        resultOf(r)
      } | ${directions} | ${tail} |`,
    );
  }
  lines.push("", "## 卡片全文");
  for (const r of records) {
    const specs = r.specs as { direction?: string; task?: string }[];
    lines.push("", `### ${r.id}（${resultOf(r)}）`);
    for (const c of r.cards) {
      lines.push(
        `- ${c.slot}. ${specs[c.slot - 1]?.direction ?? c.task}：${
          c.messages.join(" ／ ")
        }`,
      );
    }
  }
  return lines.join("\n") + "\n";
}

async function main(): Promise<void> {
  const options = parseOptions(Deno.args);
  const outDir = tagDir(options.tag);
  if (await exists(outDir)) {
    throw new Error(`out/${options.tag} 已經存在，不覆寫證據；換一個 --tag`);
  }
  const { casesText, cases: allCases } = await loadRunCases(options.round);
  const cases = pickCases(allCases, options.only);
  const prior: RunRecord[] | null = options.rejudge
    ? JSON.parse(
      await Deno.readTextFile(
        new URL("records.json", tagDir(options.rejudge)),
      ),
    )
    : null;
  // 重評要先確認每一筆都找得到對話，跑到一半才發現就白花錢了。
  for (const old of prior ?? []) {
    if (old.cards.length >= 2 && !cases.some((c) => c.id === old.caseId)) {
      throw new Error(`找不到案例 ${old.caseId}`);
    }
  }
  const plan = prior ? [] : planRuns(cases, options.arms, options.repeat);

  let head = "";
  let apiKey = "fake-claude-key";
  if (options.run) {
    head = await git(["rev-parse", "HEAD"]);
    const dirty = await git(["status", "--porcelain", "--untracked-files=no"]);
    if (dirty) throw new Error("追蹤檔有未提交修改，結果對不回 commit；先提交");
    const home = Deno.env.get("HOME");
    if (!home) throw new Error("讀不到 HOME，找不到金鑰");
    apiKey = cleanApiKey(
      await Deno.readTextFile(`${home}/.config/anthropic/key`),
    );
  }
  // handler 一載入就讀 env 常數，寫卡的 streaming_fallback 也在載入時存下 fetch：先記下
  // 真的 fetch、裝轉接器、設好 env，最後才載入入口。
  const nativeFetch = globalThis.fetch;
  await import(
    "../../supabase/functions/analyze-chat/test_fetch_dispatcher.ts"
  );
  for (
    const [k, v] of Object.entries({
      SUPABASE_URL: "http://supabase.blackbox",
      SUPABASE_SERVICE_ROLE_KEY: "fake-service-key",
      CLAUDE_API_KEY: apiKey,
      STREAM_ANALYZE_ENABLED: "true",
    })
  ) Deno.env.set(k, v);
  const { createAnalyzeChatHandler } = await import(
    "../../supabase/functions/analyze-chat/index.ts"
  );
  const { runGuideV3StreamThroughHandler } = await import(
    "../../supabase/functions/analyze-chat/guide_v3/v3_stream_harness.ts"
  );
  blockStrayFetch();

  const print = console.log.bind(console);

  await claimDir(OUT_ROOT, outDir);
  const gate = createGate({
    // 乾跑不會送出，閘門用不到。
    maxCalls: options.maxCalls ?? 0,
    budgetUsd: options.budgetUsd ?? 0,
  });
  /// 紀錄寫不進去：整批停，不再花錢。
  const journalFailed = () => {
    gate.stop();
    print("紀錄檔寫不進去，整批停下來。");
  };
  // 乾跑的金鑰是固定的假字串，不用遮。
  const redact = options.run ? redactor(apiKey) : (text: string) => text;
  const journal = (name: string) =>
    createJournal(new URL(name, outDir), journalFailed, Deno, redact);
  const requests = journal("requests.jsonl");
  const responses = journal("responses.jsonl");
  const save = (name: string, text: string) =>
    writeAtomic(new URL(name, outDir), redact(text));

  const records: RunRecord[] = [];
  const saveRecords = () =>
    save("records.json", JSON.stringify(records, null, 2));
  const judgeIsBroken = judgeBreaker();
  const callShapes: CallShape[] = [];
  const systemKeys = new Set<string>();

  /// 評審每回來一次就先存進這一筆紀錄。
  const saveJudge =
    (record: RunRecord) => async (raws: readonly (string | null)[]) => {
      record.judgeRaw = [...raws];
      await saveRecords();
    };

  const noteShape = async (request: Record<string, unknown>) => {
    const chars = promptChars(request);
    const systemText = (request.system as { text?: string }[] | undefined ??
      []).map((b) => b.text ?? "").join("");
    const systemKey = await sha256Hex(systemText);
    systemKeys.add(systemKey);
    callShapes.push({
      systemKey,
      systemChars: chars.system,
      userChars: chars.user,
      maxTokens: Number(request.max_tokens),
    });
    return chars;
  };

  const callJudge = async (
    id: string,
    messages: readonly Msg[],
    cards: readonly (readonly string[])[],
    sink: ProviderCall[],
  ): Promise<JudgeReplyOnce> => {
    const body = judgeRequestBody(messages, cards);
    const chars = await noteShape(body);
    const total = chars.system + chars.user;
    const held = await permitCall(gate, { requests, responses }, {
      chars: total,
      maxTokens: JUDGE_MAX_TOKENS,
      entry: { id, stage: "judge" },
    });
    if (!held) return { result: null, raw: null, sent: false };
    const call: ProviderCall = {
      stage: "judge",
      model: JUDGE_MODEL,
      status: "BLOCKED",
      sent: false,
      reservationUsd: held.reservation,
      actualUsd: null,
      usage: null,
    };
    sink.push(call);
    call.sent = true;
    const reply = await fetchJudge(nativeFetch, apiKey, body);
    call.status = reply.status;
    call.stopReason = reply.stopReason;
    // 有可信的用量就照實結算，沒有就保留預留額、整批停。
    gate.settle(call, held.reservation, total, reply.usage);
    if (reply.error !== null) gate.stop();
    const result = reply.raw === null
      ? null
      : parseJudge(reply.raw, cards.length);
    await responses.append({
      seq: held.seq,
      id,
      stage: "judge",
      model: JUDGE_MODEL,
      status: reply.status,
      stopReason: reply.stopReason,
      usage: reply.usage,
      text: reply.raw,
    });
    await requests.append({
      seq: held.seq,
      id,
      phase: reply.error === null ? "done" : "failed",
      status: reply.status,
      ...(reply.error === null ? {} : { error: reply.error }),
      ...(reply.error === null && result === null
        ? { judge: "INVALID_CONTENT" }
        : {}),
      actualUsd: call.actualUsd,
    });
    return { result, raw: reply.raw, sent: true };
  };

  const judgeTwice = async (
    id: string,
    messages: readonly Msg[],
    cards: readonly (readonly string[])[],
    sink: ProviderCall[],
    saved: (raws: readonly (string | null)[]) => Promise<void> = () =>
      Promise.resolve(),
  ): Promise<JudgeGroup> => {
    if (!options.run) {
      // 乾跑：兩次都記進估價（真跑時第一次無效會省下第二次，估價抓滿）。
      for (let n = 0; n < 2; n++) {
        await noteShape(judgeRequestBody(messages, cards));
      }
      return { result: null, raw: [null, null], sent: false, complete: false };
    }
    const group = await judgeGroup(id, {
      once: (one) => callJudge(one, messages, cards, sink),
      saved,
    });
    if (group.complete && judgeIsBroken(group.result !== null)) gate.stop();
    return group;
  };

  for (const run of plan) {
    const record: RunRecord = {
      id: run.id,
      caseId: run.case.id,
      source: run.case.source,
      arm: run.arm,
      repeat: run.repeat,
      status: "NOT_RUN_CAP_OR_STOP",
      errorCode: null,
      decision: null,
      light: null,
      herMove: null,
      cards: [],
      specs: [],
      metrics: null,
      removed: 0,
      removedDetail: [],
      judge: null,
      judgeRaw: null,
      providerCalls: [],
    };
    records.push(record);
    if (gate.stopped()) continue;

    const model: V3HarnessModel = async (request, init) => {
      const stage = v3HarnessStage(request);
      if (stage === "explain" && !sendsStage(options, stage)) {
        return blockedResponse("blackbox: blind rounds only need the cards");
      }
      const chars = await noteShape(request);
      if (!options.run) {
        if (stage === "read") return fakeReadResponse(FAKE_READ_TAGS);
        if (stage === "explain") return fakeExplainResponse(FAKE_EXPLANATIONS);
        return fakeWriteResponse(FAKE_CARD_LINES);
      }
      const call: ProviderCall = {
        stage,
        model: String(request.model),
        status: "BLOCKED",
        sent: false,
        reservationUsd: 0,
        actualUsd: null,
        usage: null,
      };
      record.providerCalls.push(call);
      if (request.model !== MODEL) {
        return blockedResponse("blackbox: fallback model blocked");
      }
      const total = chars.system + chars.user;
      const held = await permitCall(gate, { requests, responses }, {
        chars: total,
        maxTokens: Number(request.max_tokens),
        entry: { id: run.id, stage },
      });
      if (!held) {
        return blockedResponse("blackbox: budget, call cap or journal");
      }
      call.reservationUsd = held.reservation;
      call.sent = true;
      const entry = { seq: held.seq, id: run.id };
      const response = await orStop(
        gate,
        requests,
        entry,
        () => nativeFetch("https://api.anthropic.com/v1/messages", init),
      );
      call.status = response.status;
      if (!response.ok || !response.body) {
        gate.stop();
        await requests.append({
          ...entry,
          phase: "failed",
          status: call.status,
        });
        return response;
      }
      /// 付費回覆的文字一到就寫：中途中止、後面的步驟出事都還在。
      const keepText = (text: string) =>
        responses.append({ ...entry, stage, text });
      const keepEnd = async () => {
        await responses.append({
          ...entry,
          stage,
          end: true,
          model: call.model,
          status: call.status,
          stopReason: call.stopReason ?? null,
          usage: call.usage,
        });
        await requests.append({
          ...entry,
          phase: call.usage ? "done" : "no_usage",
          actualUsd: call.actualUsd,
        });
      };
      if (stage !== "write") {
        const body = await orStop(
          gate,
          requests,
          entry,
          () => response.text(),
        );
        const json = jsonOrNull(body) as
          | { usage?: unknown; stop_reason?: unknown }
          | null;
        call.stopReason = typeof json?.stop_reason === "string"
          ? json.stop_reason
          : null;
        gate.settle(call, held.reservation, total, usageFrom(json?.usage));
        // 解析不了的內容不落盤，只記長度。
        if (json === null) {
          await responses.append({ ...entry, stage, notJson: body.length });
        } else await keepText(textOf(json));
        await keepEnd();
        return new Response(body, {
          status: response.status,
          headers: headersWithoutLength(response.headers),
        });
      }
      const tap = writeUsageTap(
        (usage, stopReason) => {
          call.stopReason = stopReason;
          gate.settle(call, held.reservation, total, usage);
          return keepEnd();
        },
        keepText,
      );
      return new Response(response.body.pipeThrough(tap), {
        status: response.status,
        headers: response.headers,
      });
    };

    const hash = (await sha256Hex(`${run.case.id}#${run.repeat}`)).slice(0, 12);
    Object.assign(
      record,
      await analyzeOnce({
        run: () =>
          runGuideV3StreamThroughHandler({
            createHandler: createAnalyzeChatHandler,
            body: requestBodyFor(run),
            env: armEnv(run.arm),
            // 短版稱讚照 runId 抽：每次不同，同一案同一次在各臂相同。
            runId: `11111111-2222-4333-8444-${hash}`,
            model,
          }),
        herChars: herLatestChars(run.case.messages),
        verbose: options.verbose,
        redact: options.run ? redact : undefined,
      }),
    );
    // 評審之前先存一次，評審每回來一次再存一次：哪一步出事，前面已經花錢的都在。
    if (options.run) await saveRecords();
    if (record.cards.length >= 2 && sendsStage(options, "judge")) {
      const judged = await judgeTwice(
        run.id,
        run.case.messages,
        record.cards.map((c) => c.messages),
        record.providerCalls,
        saveJudge(record),
      );
      record.judge = judged.result;
      record.judgeRaw = judged.raw;
    }
    if (options.run) {
      await saveRecords();
      print(
        `${run.id} → ${record.decision ?? record.status}${
          record.errorCode ? ` ${record.errorCode}` : ""
        } ${record.judge?.distinct ?? "—"}／${record.cards.length}（已花 US$${
          gate.totals().spentUsd.toFixed(4)
        }）`,
      );
    }
  }

  for (const old of prior ?? []) {
    const record: RunRecord = {
      ...old,
      removed: old.removed ?? 0,
      judge: null,
      judgeRaw: null,
      // 原本那次分析的呼叫照留（總表的寫卡用量要用），只把舊的評審呼叫拿掉、換這次重評的。
      providerCalls: (old.providerCalls ?? []).filter((c) =>
        c.stage !== "judge"
      ),
    };
    records.push(record);
    if (gate.stopped() || record.cards.length < 2) continue;
    const judged = await judgeTwice(
      record.id,
      // 開跑前已經確認每一筆都找得到。
      cases.find((c) => c.id === record.caseId)!.messages,
      record.cards.map((c) => c.messages),
      record.providerCalls,
      saveJudge(record),
    );
    record.judge = judged.result;
    record.judgeRaw = judged.raw;
    if (options.run) await saveRecords();
  }

  const calibration: CalibrationRow[] = [];
  const calibrationCalls: ProviderCall[] = [];
  for (const sample of sendsStage(options, "judge") ? CALIBRATION : []) {
    for (let n = 1; n <= CALIBRATION_REPEAT; n++) {
      const judged = await judgeTwice(
        `${sample.id}__${n}`,
        sample.messages,
        sample.cards,
        calibrationCalls,
      );
      calibration.push({
        id: sample.id,
        expected: sample.expected,
        distinct: judged.result?.distinct ?? null,
        sent: judged.sent,
        complete: judged.complete,
      });
    }
  }

  const estimate = estimatePlan(callShapes, plan.length);
  const { calls, spentUsd, tokensPerChar } = gate.totals();
  const manifest = {
    tag: options.tag,
    mode: options.run ? "paid" : "dry-run",
    head: options.run ? head : null,
    model: MODEL,
    judgeModel: JUDGE_MODEL,
    arms: options.arms,
    repeat: options.repeat,
    round: options.round,
    // 重評沿用來源的卡，不是這次跑出來的（盲選表不收）。
    rejudge: options.rejudge,
    cases: cases.map((c) => c.id),
    casesSha256: await sha256Hex(casesText),
    systemPromptSha256: [...systemKeys],
    liveEnv: LIVE_ENV,
    estimate,
    ...(options.run
      ? {
        calls,
        spentUsd,
        tokensPerChar,
        maxCalls: options.maxCalls,
        budgetUsd: options.budgetUsd,
      }
      : {}),
  };
  await save("manifest.json", JSON.stringify(manifest, null, 2));
  await saveRecords();
  await requests.flush();
  await responses.flush();

  if (!options.run) {
    const stageOk = records.filter((r) =>
      r.status === 200 && r.decision === "send" && r.cards.length >= 2
    ).length;
    const problems = records.filter((r) =>
      r.status !== 200 || r.decision !== "send" || r.cards.length < 2
    ).map((r) =>
      `${r.id}：${r.status} ${r.errorCode ?? ""}`
    );
    print(
      [
        `dry-run：${cases.length} 案 × ${options.arms.length} 臂 × ${options.repeat} 次＝${plan.length} 次分析，${
          sendsStage(options, "judge")
            ? `每次讀局面＋寫卡＋說明＋評審；校準 ${
              CALIBRATION.length * CALIBRATION_REPEAT
            } 次`
            : "每次讀局面＋寫卡（盲選輪次不打說明、評審、校準）"
        }。共 ${callShapes.length} 次模型呼叫。`,
        `走完整條路徑：${stageOk}/${records.length} 次出卡${
          problems.length ? `；異常：\n${problems.join("\n")}` : ""
        }。`,
        `估價：一般約 US$${estimate.typicalUsd.toFixed(2)}；最壞約 US$${
          estimate.upperBoundUsd.toFixed(2)
        }。建議 --budget-usd=${estimate.suggestedBudgetUsd}。`,
        "真跑（要 Eric 當次說「跑」）：",
        `deno run --no-prompt --allow-read --allow-env --allow-run=git --allow-write=tools/v3-card-variety-blackbox/out --allow-net=api.anthropic.com tools/v3-card-variety-blackbox/run.ts --tag=<tag> ${
          dryRunSelection(options)
        } --run --confirm-paid --max-calls=${callShapes.length} --budget-usd=${estimate.suggestedBudgetUsd}`,
      ].join("\n"),
    );
    if (problems.length) Deno.exitCode = 1;
    return;
  }

  await save(
    "summary.md",
    summarize(
      records,
      calibration,
      spentUsd,
      calls,
      sendsStage(options, "judge"),
    ),
  );
  print(
    `完成：${calls} 次呼叫，約 US$${
      spentUsd.toFixed(4)
    }；結果在 out/${options.tag}/summary.md`,
  );
}

if (import.meta.main) {
  await main();
}
