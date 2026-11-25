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
// --budget-usd、或到 --max-calls 就整批停。輸出在 out/<tag>/（已 gitignore）。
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
import { tagDir } from "./out_dir.ts";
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
  ask_budget: { ANALYZE_GUIDE_V3_ASK_BUDGET: "on" },
  no_auto_seed: { ANALYZE_GUIDE_V3_NO_AUTO_SEED: "on" },
  writer_tidy: { ANALYZE_GUIDE_V3_WRITER_TIDY: "on" },
  writer_scoped: { ANALYZE_GUIDE_V3_WRITER_SCOPED: "on" },
  writer_effort: { ANALYZE_GUIDE_V3_WRITER_EFFORT: "on" },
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
    if (
      a < 1 || b > cardCount || a === b || typeof pair.same !== "boolean"
    ) return null;
    same[`${a}-${b}`] = pair.same;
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
    "rejudge",
    "verbose",
  ];
  for (const name of [...values.keys(), ...flags]) {
    if (!known.includes(name)) throw new Error(`不認得的參數：--${name}`);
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
  if (budgetUsd !== null && !(budgetUsd > 0)) {
    throw new Error("--budget-usd 要是正數");
  }
  if (!(Number.isInteger(repeat) && repeat >= 1 && repeat <= 5)) {
    throw new Error("--repeat 要是 1–5 的整數");
  }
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
    rejudge: values.get("rejudge") ?? null,
    verbose: flags.has("verbose"),
  };
}

/// 乾跑印的真跑指令要帶上這次選的臂、次數與案例，整行複製才會跑同一份計畫。
export function dryRunSelection(
  options: Pick<Options, "arms" | "repeat" | "only" | "rejudge">,
): string {
  if (options.rejudge) return `--rejudge=${options.rejudge}`;
  return [
    `--arms=${options.arms.join(",")}`,
    `--repeat=${options.repeat}`,
    ...(options.only ? [`--only=${options.only.join(",")}`] : []),
  ].join(" ");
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
      if (args.verbose) original(...data);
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
  return {
    status: outcome.status,
    errorCode: error ? String(error.code) : null,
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

/// 模型回的用量。有一欄不是有限的非負數就整個不算（呼叫端照沒有用量處理：保留預留額、整批停）：硬轉會變成 NaN，跟預算比大小永遠是
/// false，閘門就失效了（主審第 3 輪 P2）。output_tokens 一定要有，其他欄沒給當 0。
export function usageFrom(raw: unknown): Record<string, number> | null {
  const u = raw as Record<string, unknown> | null | undefined;
  if (!u || !isTokenCount(u.output_tokens)) return null;
  const [input, cacheRead, cacheCreation] = [
    u.input_tokens ?? 0,
    u.cache_read_input_tokens ?? 0,
    u.cache_creation_input_tokens ?? 0,
  ];
  if (
    !isTokenCount(input) || !isTokenCount(cacheRead) ||
    !isTokenCount(cacheCreation)
  ) return null;
  return {
    inputTokens: input,
    outputTokens: u.output_tokens,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheCreation,
  };
}

/// 寫卡串流的旁聽：位元組照樣往下傳，同時從 SSE 讀出用量與 stop_reason，讀完交給 onSettle（只會叫一次）。
/// 模型一回 stop_reason（最後那個 message_delta）就先結算，不等串流讀完：handler 讀到 max_tokens 會丟錯並取消串流，這時
/// flush 不會跑，被上限切斷的那一次原本就沒有用量——偏偏那是「寫卡輸出 token 最大」最該算進去的一次。
/// 串流沒有任何 message_delta 就結束（flush）時 usage 是 null，照舊讓呼叫端整批停下來。
export function writeUsageTap(
  onSettle: (
    usage: Record<string, number> | null,
    stopReason: string | null,
  ) => void,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "";
  const usage: Record<string, number> = {};
  let sawOutput = false;
  let stopReason: string | null = null;
  let settled = false;
  const settleOnce = () => {
    if (settled) return;
    settled = true;
    onSettle(
      sawOutput
        ? {
          inputTokens: usage.inputTokens ?? 0,
          outputTokens: usage.outputTokens ?? 0,
          cacheReadInputTokens: usage.cacheReadInputTokens ?? 0,
          cacheCreationInputTokens: usage.cacheCreationInputTokens ?? 0,
        }
        : null,
      stopReason,
    );
  };
  const scan = (final: boolean) => {
    const lines = buffer.split("\n");
    buffer = final ? "" : lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      try {
        const event = JSON.parse(line.slice(5).trim());
        const start = usageFrom(event?.message?.usage);
        if (event?.type === "message_start" && start) {
          Object.assign(usage, start);
        }
        if (event?.type !== "message_delta") continue;
        if (isTokenCount(event?.usage?.output_tokens)) {
          usage.outputTokens = event.usage.output_tokens;
          sawOutput = true;
        }
        if (typeof event?.delta?.stop_reason === "string") {
          stopReason = event.delta.stop_reason;
        }
      } catch { /* 不是 JSON 的 data 行：略過 */ }
    }
    if (stopReason !== null && sawOutput) settleOnce();
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      scan(false);
      controller.enqueue(chunk);
    },
    flush() {
      buffer += decoder.decode();
      scan(true);
      settleOnce();
    },
  });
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

/// 打一次評審。連線失敗、不是 2xx、回覆不是 JSON、沒有文字，都當成這一次評審失敗、不丟錯：丟出去會中止整份報表，這一題已經花錢出好的
/// 卡也跟著沒有紀錄（主審第 2 輪 P2）。
export async function fetchJudge(
  fetchImpl: typeof fetch,
  apiKey: string,
  body: Record<string, unknown>,
): Promise<JudgeReply> {
  let response: Response;
  try {
    response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });
  } catch {
    return {
      status: "BLOCKED",
      usage: null,
      raw: null,
      stopReason: null,
      error: "CONNECTION_FAILED",
    };
  }
  const status = response.status;
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return {
      status,
      usage: null,
      raw: null,
      stopReason: null,
      error: "HTTP_ERROR",
    };
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  const reply = json as { usage?: unknown; stop_reason?: unknown } | null;
  const usage = usageFrom(reply?.usage);
  const stopReason = typeof reply?.stop_reason === "string"
    ? reply.stop_reason
    : null;
  const raw = textOf(json);
  return raw === ""
    ? { status, usage, raw: null, stopReason, error: "INVALID_REPLY" }
    : { status, usage, raw, stopReason, error: null };
}

/// 評審的內容連續幾次無效就整批停。單獨一次無效只是那一組不算、照跑；一直無效代表評審壞了，再跑下去每一組都白付兩次評審的錢
///（主審第 3 輪 P2）。
export const JUDGE_INVALID_LIMIT = 4;

/// 記一次評審的內容有沒有效，回「該不該整批停」。
export function judgeBreaker(): (valid: boolean) => boolean {
  let invalid = 0;
  return (valid) => {
    invalid = valid ? 0 : invalid + 1;
    return invalid >= JUDGE_INVALID_LIMIT;
  };
}

/// 金鑰檔要剛好是一行、沒有空白與看不見的字：多一行備註時標頭驗證會失敗，錯誤訊息會帶著整個金鑰。不合格就丟錯，訊息不帶內容
///（主審第 3 輪 P1）。
export function cleanApiKey(text: string): string {
  const key = text.trim();
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error(
      "~/.config/anthropic/key 要剛好是一行金鑰，不能是空的，中間不能有空白或換行",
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

export function summarize(
  records: readonly RunRecord[],
  calibration: readonly {
    id: string;
    expected: number;
    distinct: number | null;
  }[],
  spentUsd: number,
  calls: number,
): string {
  const lines: string[] = [
    "# 回覆卡走向黑箱結果",
    "",
    `實際 ${calls} 次呼叫，約 US$${
      spentUsd.toFixed(4)
    }。評審固定 Sonnet 5，兩張兩張比，同一組判兩次。`,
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
          rows.map((c) => c.distinct ?? "無效").join("、")
        } |`,
      );
    }
    lines.push("");
  }
  const arms = [...new Set(records.map((r) => r.arm))];
  const ok = (arm: string) =>
    records.filter((r) =>
      r.arm === arm && r.judge && r.metrics && r.metrics.cards >= 2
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
  lines.push(
    "## 各臂總表（只算有出多張卡、兩次評審都有效的組）",
    "",
    "| 臂 | 組數 | 平均張數 | 平均不同回法 | 同一題各次差距 | 只有 1 種的組 | 評審兩次同意 | 接住她 | 編他的事 | 約她或承諾 |",
    "|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const arm of arms) {
    const rows = ok(arm);
    const cards = rows.reduce((s, r) => s + r.metrics!.cards, 0);
    const sum = (f: (r: RunRecord) => number) =>
      rows.reduce((s, r) => s + f(r), 0);
    const pct = (n: number) =>
      cards === 0 ? "—" : `${Math.round((n / cards) * 100)}%`;
    lines.push(
      `| ${arm} | ${rows.length} | ${fmt(cards / (rows.length || 1))} | ${
        fmt(sum((r) => r.judge!.distinct) / (rows.length || 1))
      } | ${fmt(spread(arm))} | ${
        rows.filter((r) => r.judge!.distinct <= 1).length
      } | ${fmt(sum((r) => r.judge!.agreement) / (rows.length || 1))} | ${
        pct(sum((r) => r.judge!.onTarget))
      } | ${sum((r) => r.judge!.inventsHim)} | ${
        sum((r) => r.judge!.invitesOrPromises)
      } |`,
    );
  }
  lines.push(
    "",
    "「平均不同回法」只當參考：它獎勵把卡分得越開越好；改版好不好看盲選每張卡的尷尬率（修改規格第 2 版第 2 節）。",
    ...cardReport(records, arms),
    ...writeReport(records, arms),
  );
  // 各走向的護欄：哪一種走向在出問題。
  const byDirection = new Map<
    string,
    { n: number; off: number; invents: number; invites: number }
  >();
  for (const r of records) {
    if (!r.judge) continue;
    const specs = r.specs as { direction?: string; task?: string }[];
    r.cards.forEach((card, i) => {
      const spec = specs[card.slot - 1] ?? {};
      const key = `${r.arm}｜${spec.direction ?? card.task}`;
      const cell = byDirection.get(key) ??
        { n: 0, off: 0, invents: 0, invites: 0 };
      const judged = r.judge!.runs.map((run) =>
        run.cards.find((c) => c.card === i + 1)
      );
      cell.n++;
      if (judged.every((c) => c && !c.onTarget)) cell.off++;
      if (judged.every((c) => c?.inventsHim)) cell.invents++;
      if (judged.every((c) => c?.invitesOrPromises)) cell.invites++;
      byDirection.set(key, cell);
    });
  }
  lines.push(
    "",
    "## 各臂各走向（兩次評審都判有問題才算）",
    "",
    "| 臂｜走向或任務 | 張數 | 沒接住她 | 編他的事 | 約她或承諾 |",
    "|---|---|---|---|---|",
    ...[...byDirection.entries()].sort().map(([key, c]) =>
      `| ${key} | ${c.n} | ${c.off} | ${c.invents} | ${c.invites} |`
    ),
    "",
    "## 每案",
    "",
    "| 案 | 臂 | 次 | 決定 | 走向 | 不同回法／張數 | 評審兩次 |",
    "|---|---|---|---|---|---|---|",
  );
  for (const r of records) {
    const specs = r.specs as { direction?: string; task?: string }[];
    lines.push(
      `| ${r.caseId} | ${r.arm} | ${r.repeat} | ${r.decision ?? r.status} | ${
        r.cards.map((c) => specs[c.slot - 1]?.direction ?? c.task).join(" ")
      } | ${r.judge ? fmt(r.judge.distinct, 1) : "—"}／${r.cards.length} | ${
        r.judge ? r.judge.runs.map((x) => x.distinct).join("、") : "—"
      } |`,
    );
  }
  lines.push("", "## 卡片全文");
  for (const r of records) {
    const specs = r.specs as { direction?: string; task?: string }[];
    lines.push("", `### ${r.id}（${r.decision ?? r.status}）`);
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
  const casesText = await Deno.readTextFile(CASES);
  const allCases = loadCases(JSON.parse(casesText).cases);
  const cases = options.only
    ? allCases.filter((c) => options.only!.includes(c.id))
    : allCases;
  if (cases.length === 0) throw new Error("--only 沒有選到任何案例");
  const prior: RunRecord[] | null = options.rejudge
    ? JSON.parse(
      await Deno.readTextFile(
        new URL("records.json", tagDir(options.rejudge)),
      ),
    )
    : null;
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

  const print = console.log.bind(console);

  await Deno.mkdir(outDir, { recursive: true });
  const requestsLog = new URL("requests.jsonl", outDir);
  const appendLog = (entry: Record<string, unknown>) =>
    Deno.writeTextFile(
      requestsLog,
      JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n",
      { append: true },
    );

  const records: RunRecord[] = [];
  const saveRecords = () =>
    writeAtomic(
      new URL("records.json", outDir),
      JSON.stringify(records, null, 2),
    );
  const judgeIsBroken = judgeBreaker();
  const callShapes: CallShape[] = [];
  const systemKeys = new Set<string>();
  let spentUsd = 0;
  let calls = 0;
  let stopped = false;
  let tokensPerChar = 2;

  const settle = (
    call: ProviderCall,
    reservation: number,
    chars: number,
    usage: Record<string, number> | null,
  ) => {
    if (!usage) {
      stopped = true;
      return;
    }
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

  /// 預留費用：過不了就回 null（整批停），過了回預留額與序號。
  const reserve = (chars: number, maxTokens: number) => {
    const reservation = reservationUsd(chars, maxTokens, tokensPerChar);
    if (
      stopBeforeCall({
        stopped,
        calls,
        maxCalls: options.maxCalls!,
        spentUsd,
        reservationUsd: reservation,
        budgetUsd: options.budgetUsd!,
      })
    ) {
      stopped = true;
      return null;
    }
    calls++;
    spentUsd += reservation;
    return { reservation, seq: calls };
  };

  const callJudge = async (
    id: string,
    messages: readonly Msg[],
    cards: readonly (readonly string[])[],
    sink: ProviderCall[],
  ): Promise<{ result: JudgeOnce | null; raw: string | null }> => {
    const body = judgeRequestBody(messages, cards);
    const chars = await noteShape(body);
    if (!options.run) return { result: null, raw: null };
    const total = chars.system + chars.user;
    const held = reserve(total, JUDGE_MAX_TOKENS);
    if (!held) return { result: null, raw: null };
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
    await appendLog({ seq: held.seq, id, stage: "judge", phase: "send" });
    call.sent = true;
    const reply = await fetchJudge(nativeFetch, apiKey, body);
    call.status = reply.status;
    call.stopReason = reply.stopReason;
    // 有可用的用量就照實結算，沒有就保留預留額、整批停。
    settle(call, held.reservation, total, reply.usage);
    if (reply.error !== null) {
      stopped = true;
      await appendLog({
        seq: held.seq,
        id,
        phase: "failed",
        status: reply.status,
        error: reply.error,
        actualUsd: call.actualUsd,
      });
      return { result: null, raw: null };
    }
    const result = parseJudge(reply.raw ?? "", cards.length);
    if (judgeIsBroken(result !== null)) stopped = true;
    await appendLog({
      seq: held.seq,
      id,
      phase: "done",
      actualUsd: call.actualUsd,
      ...(result === null ? { judge: "INVALID_CONTENT" } : {}),
    });
    return { result, raw: reply.raw };
  };

  const judgeTwice = async (
    id: string,
    messages: readonly Msg[],
    cards: readonly (readonly string[])[],
    sink: ProviderCall[],
  ) => {
    const first = await callJudge(`${id}#1`, messages, cards, sink);
    const second = await callJudge(`${id}#2`, messages, cards, sink);
    return {
      result: combineJudges([first.result, second.result]),
      raw: [first.raw, second.raw],
    };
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
    if (stopped) continue;

    const model: V3HarnessModel = async (request, init) => {
      const stage = v3HarnessStage(request);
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
      const held = reserve(total, Number(request.max_tokens));
      if (!held) return blockedResponse("blackbox: budget or call cap reached");
      call.reservationUsd = held.reservation;
      await appendLog({
        seq: held.seq,
        id: run.id,
        stage,
        phase: "send",
        reservation: held.reservation,
      });
      call.sent = true;
      const response = await nativeFetch(
        "https://api.anthropic.com/v1/messages",
        init,
      );
      call.status = response.status;
      if (!response.ok || !response.body) {
        stopped = true;
        await appendLog({
          seq: held.seq,
          id: run.id,
          phase: "failed",
          status: call.status,
        });
        return response;
      }
      if (stage !== "write") {
        const json = await response.json();
        call.stopReason = typeof json?.stop_reason === "string"
          ? json.stop_reason
          : null;
        settle(call, held.reservation, total, usageFrom(json?.usage));
        await appendLog({
          seq: held.seq,
          id: run.id,
          phase: "done",
          actualUsd: call.actualUsd,
        });
        return new Response(JSON.stringify(json), {
          status: response.status,
          headers: headersWithoutLength(response.headers),
        });
      }
      const tap = writeUsageTap((usage, stopReason) => {
        call.stopReason = stopReason;
        settle(call, held.reservation, total, usage);
        void appendLog({
          seq: held.seq,
          id: run.id,
          phase: "done",
          actualUsd: call.actualUsd,
        });
      });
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
      }),
    );
    // 評審之前先存一次：評審那一步就算出事，這一題已經花錢出好的卡也在（主審第 2 輪 P2）。
    if (options.run) await saveRecords();
    if (record.cards.length >= 2) {
      const judged = await judgeTwice(
        run.id,
        run.case.messages,
        record.cards.map((c) => c.messages),
        record.providerCalls,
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
          spentUsd.toFixed(4)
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
    if (stopped || record.cards.length < 2) continue;
    const source = cases.find((c) => c.id === record.caseId);
    if (!source) throw new Error(`找不到案例 ${record.caseId}`);
    const judged = await judgeTwice(
      record.id,
      source.messages,
      record.cards.map((c) => c.messages),
      record.providerCalls,
    );
    record.judge = judged.result;
    record.judgeRaw = judged.raw;
    // 重評的每一組都付過錢：評完一組就存一次。
    if (options.run) await saveRecords();
  }

  const calibration: {
    id: string;
    expected: number;
    distinct: number | null;
  }[] = [];
  const calibrationCalls: ProviderCall[] = [];
  for (const sample of CALIBRATION) {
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
      });
    }
  }

  const estimate = estimatePlan(callShapes, plan.length);
  const manifest = {
    tag: options.tag,
    mode: options.run ? "paid" : "dry-run",
    head: options.run ? head : null,
    model: MODEL,
    judgeModel: JUDGE_MODEL,
    arms: options.arms,
    repeat: options.repeat,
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
  await Deno.writeTextFile(
    new URL("manifest.json", outDir),
    JSON.stringify(manifest, null, 2),
  );
  await saveRecords();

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
        `dry-run：${cases.length} 案 × ${options.arms.length} 臂 × ${options.repeat} 次＝${plan.length} 次分析，每次讀局面＋寫卡＋說明＋評審；校準 ${
          CALIBRATION.length * CALIBRATION_REPEAT
        } 次。共 ${callShapes.length} 次模型呼叫。`,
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

  await Deno.writeTextFile(
    new URL("summary.md", outDir),
    summarize(records, calibration, spentUsd, calls),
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
