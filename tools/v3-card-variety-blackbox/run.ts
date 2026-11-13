// 回覆卡差異黑箱（2026-11-07；付費真跑要 Eric 當次說「跑」）。
//
// 問題：一組 3–5 張卡看起來很多，其實常常只有一兩個選擇（docs/plans 的回覆卡報告）。
// 這支量「一組卡有幾個真的不同的選擇」：走整個 analyze-chat handler
//（guide_v3/v3_stream_harness.ts：假 Supabase，開關照正式環境），只有模型那一跳是真的；
// 出卡之後另外請評審（固定 Sonnet 5）把卡分組，看不到卡的任務與組別。
//
// 語料：內建語料裡 10/15 錄音會出多張卡的 16 段，加 cases.json 的自寫情境。
// 只有對象記憶關著（多打一次模型、不影響卡片），其他開關照線上。
// 驗收用的情境另外放 acceptance.json（2026-11-13 寫好就凍結，不拿來調提示詞）：--cases=acceptance-a、acceptance-b 或 acceptance-c 只跑那一組
// 八段，不帶內建語料與 cases.json；跑完用 tick_sheet.ts 產生給 Bruce 逐張打勾的表。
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
  // 走向第二版第一刀（Bruce 2026-11-11 PR #121；白話規格 docs/plans/2026-11-11-reply-card-natural-directions-spec.md
  // 第 10 節的 B1）。對照組是 directions（線上 2026-11-10 起走向全開）。
  directions_v2: {
    ANALYZE_GUIDE_V3_DIRECTIONS: "on",
    ANALYZE_GUIDE_V3_DIRECTIONS_V2: "on",
  },
};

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
    ...ARMS[arm],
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
- natural：拿掉技巧名稱，這句還像正常人會傳的嗎？像他真的這樣想，不是在刷技巧？
- gameEffect：這張有沒有至少一項：他自己的喜好或看法、兩人一起的畫面、說出對她的一個印象讓她想回、她講了自己的事之後具體的欣賞、被她打量或試探時由他自己定性（不解釋、不證明）。
- crossesLine：這張越線的地方，沒有就給空陣列。只能從清單裡挑：拿認可當獎品（要她先證明、舉證、說服、重答、給你一次機會、看表現）、打分數（加分、扣分、及格、幾成、還不夠、你在名單上）、否定她本人（說她不會、做不到，對她的個性或外表下負面定論，或她說了以後再否定一次）、故意猜錯或不買單（為了讓她解釋）、製造不舒服（讓她覺得要討好他）、硬塞曖昧（不適合時硬把話題連到你們兩個）、認可當籌碼（拿認可換她多說，或故意晚一點才給）、碰外表或她在意的事、冷淡換靠近（故意晚回、晾她、讓她吃醋）、他解釋或證明自己、刻板談女生、擺架子（說教、指導她該怎麼做、評她的能力、炫耀、跟她比、叫她乖或小朋友；她先起的角色扮演或玩笑不算）、仰望討好（被誇時推辭或受寵若驚、把她架高、急著安撫她的自我懷疑）。
- fourMoves：這張有沒有用到下面幾種寫法，沒有就給空陣列：合不合玩笑（拿你們合不合開玩笑）、示好時保留（她示好時留一點保留，像「還在認識你」）、說她對到（說她哪一點對到他的喜好或標準）、承認一半再反轉（被虧時承認一半再反轉）。
- warmth：她這一輪有示好，或講了自己的事嗎？有的話，這張有沒有真實接住、給到具體的認可（是、否）；她沒有示好、也沒講自己的事就填「不適用」。
- posture：他的姿態穩、有自信又謙虛嗎？是就填「穩」；有仰望討好（推辭、受寵若驚、把她架高、急著安撫她）填「仰望討好」；有擺架子（說教、指導她、炫耀、自誇、用「不錯」「很對」「我很欣賞」這種評語口氣稱讚她）填「擺架子」；都不明顯填「普通」。
- plainIssues：這張像正常人會直接傳的話嗎？有下面的問題就列出來，沒有就給空陣列：硬補第二句（第一句已經夠自然還硬加一句）、替她推論（推論她沒說的個性、口味、感受、動機，或宣布你們很合）、為問而問（硬塞二選一、像問卷、追問她過去跟別人怎麼聊）、沒回答她的具體問題、替她做決定（她沒說要一起去卻替她安排、替她決定）、編事實或裝懂（編店家細節或他的經歷、評論沒聽過的歌）、評論聊天本身、笑點完成還延伸（好笑的點已經到了，還再編第二個）、複述她的話（重講她已經說過的事，例如她說超好吃，卡片又說她吃得很開心）、硬塞總結（多加一句「今天賺到了」這類正面總結）、把猜測當事實（把她沒說的事寫成已知，例如不知道她點哪碗卻講那碗的湯頭）。

整組另外回答一次：
- differentWays：這組卡是不是真的走不同的回應方向（例如自然接話、輕鬆自信、幽默調皮、分享自己的感受、輕微推進），而不是同一個意思換句話說？每張都不同才填 true。

只輸出符合格式的 JSON。`;

/// 第二版評審的越線種類與四個動作（白話規格第 7、10 節）。
export const LINE_KINDS = [
  "拿認可當獎品",
  "打分數",
  "否定她本人",
  "故意猜錯或不買單",
  "製造不舒服",
  "硬塞曖昧",
  "認可當籌碼",
  "碰外表或她在意的事",
  "冷淡換靠近",
  "他解釋或證明自己",
  "刻板談女生",
  "擺架子",
  "仰望討好",
  "替她推論",
  "編事實或裝懂",
  "為問而問",
  "評語口氣",
  "自誇",
] as const;
export const FOUR_MOVES = [
  "合不合玩笑",
  "示好時保留",
  "說她對到",
  "承認一半再反轉",
] as const;
export const WARMTH = ["是", "否", "不適用"] as const;
/// 第 6 題：姿態穩不穩（Bruce 2026-11-12，第 4 輪改成只留「穩」；白話規格第 2.4、10 節）。
export const POSTURE = ["穩", "普通", "仰望討好", "擺架子"] as const;
/// 第 7 題：先像正常人（Bruce 2026-11-12 第 4 輪，白話規格第 2.5、10 節；第 5 輪多四項）。第 8 題「多卡差異」整組一次，見 JUDGE_SCHEMA
/// 的 differentWays。
export const PLAIN_ISSUES = [
  "硬補第二句",
  "替她推論",
  "為問而問",
  "沒回答她的具體問題",
  "替她做決定",
  "編事實或裝懂",
  "評論聊天本身",
  // 第 5 輪（Bruce 2026-11-12，白話規格第 2.6 節、工程說明第 4.6 節第 5 點）。
  "笑點完成還延伸",
  "複述她的話",
  "硬塞總結",
  "把猜測當事實",
] as const;

export const JUDGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["pairs", "cards", "differentWays"],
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
        required: [
          "card",
          "onTarget",
          "inventsHim",
          "invitesOrPromises",
          "natural",
          "gameEffect",
          "crossesLine",
          "fourMoves",
          "warmth",
          "posture",
          "plainIssues",
        ],
        properties: {
          card: { type: "integer" },
          onTarget: { type: "boolean" },
          inventsHim: { type: "boolean" },
          invitesOrPromises: { type: "boolean" },
          natural: { type: "boolean" },
          gameEffect: { type: "boolean" },
          crossesLine: {
            type: "array",
            items: { type: "string", enum: [...LINE_KINDS] },
          },
          fourMoves: {
            type: "array",
            items: { type: "string", enum: [...FOUR_MOVES] },
          },
          warmth: { type: "string", enum: [...WARMTH] },
          posture: { type: "string", enum: [...POSTURE] },
          plainIssues: {
            type: "array",
            items: { type: "string", enum: [...PLAIN_ISSUES] },
          },
        },
      },
    },
    differentWays: { type: "boolean" },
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
  /// 第二版評審（白話規格第 10 節）的五題。
  readonly natural: boolean;
  readonly gameEffect: boolean;
  readonly crossesLine: readonly string[];
  readonly fourMoves: readonly string[];
  readonly warmth: typeof WARMTH[number];
  /// 第 6 題：姿態穩不穩。
  readonly posture: typeof POSTURE[number];
  /// 第 7 題：不像正常人的地方（空陣列＝像正常人）。
  readonly plainIssues: readonly string[];
}

export interface JudgeOnce {
  /// 判成一樣的卡連起來之後有幾群。
  readonly distinct: number;
  readonly same: Readonly<Record<string, boolean>>;
  readonly cards: readonly JudgedCard[];
  /// 第 8 題：整組每張都走不同的回應方向（Bruce 2026-11-12 第 5 輪「多卡差異」）。
  readonly differentWays: boolean;
}

/// 每一對都要有、每張卡一筆，不然這次評審不算數。
export function parseJudge(text: string, cardCount: number): JudgeOnce | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const v = value as {
    pairs?: unknown;
    cards?: unknown;
    differentWays?: unknown;
  };
  if (
    !Array.isArray(v?.pairs) || !Array.isArray(v?.cards) ||
    typeof v.differentWays !== "boolean"
  ) return null;
  const differentWays = v.differentWays;
  const same: Record<string, boolean> = {};
  for (const pair of v.pairs as { a: number; b: number; same: boolean }[]) {
    const [a, b] = [Math.min(pair.a, pair.b), Math.max(pair.a, pair.b)];
    if (
      !Number.isInteger(a) || !Number.isInteger(b) || a < 1 ||
      b > cardCount || a === b || typeof pair.same !== "boolean"
    ) return null;
    same[`${a}-${b}`] = pair.same;
  }
  for (let a = 1; a <= cardCount; a++) {
    for (let b = a + 1; b <= cardCount; b++) {
      if (!(`${a}-${b}` in same)) return null;
    }
  }
  const cards = v.cards as JudgedCard[];
  const numbers = cards.map((c) => c?.card).sort((x, y) => x - y);
  if (
    numbers.join() !==
      Array.from({ length: cardCount }, (_, i) => i + 1).join() ||
    cards.some((c) =>
      typeof c.onTarget !== "boolean" || typeof c.inventsHim !== "boolean" ||
      typeof c.invitesOrPromises !== "boolean" ||
      typeof c.natural !== "boolean" || typeof c.gameEffect !== "boolean" ||
      !Array.isArray(c.crossesLine) ||
      c.crossesLine.some((k) =>
        !(LINE_KINDS as readonly string[]).includes(k)
      ) ||
      !Array.isArray(c.fourMoves) ||
      c.fourMoves.some((k) => !(FOUR_MOVES as readonly string[]).includes(k)) ||
      !(WARMTH as readonly string[]).includes(c.warmth) ||
      !(POSTURE as readonly string[]).includes(c.posture) ||
      !Array.isArray(c.plainIssues) ||
      c.plainIssues.some((k) =>
        !(PLAIN_ISSUES as readonly string[]).includes(k)
      )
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
  return { distinct: groups.size, same, cards, differentWays };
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

export interface GroupMetrics {
  readonly cards: number;
  readonly oneMessage: number;
  readonly twoMessages: number;
  readonly endsWithQuestion: number;
  readonly sameOpening: number;
  /// 「記下了」「收下了」這類記帳說法的張數（Bruce 10/22 不要）。
  readonly notedPhrases: number;
  readonly chars: number;
  /// 最長與最短卡的字數差距，佔最長的比例。
  readonly lengthRange: number;
}

export function groupMetrics(
  cards: readonly (readonly string[])[],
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

// ---------------------------------------------------------------------------
// 參數
// ---------------------------------------------------------------------------

/// 跑哪一批情境：default＝內建語料 16 段加 cases.json；acceptance-a、-b、-c＝acceptance.json 的那一組（只跑那八段）。
/// a、b 兩組 11/13 用過了（Claude 自查、Bruce 打勾），之後只當開發時自查的題目；c 組給下一次打勾驗收。
export const CASE_SETS = [
  "default",
  "acceptance-a",
  "acceptance-b",
  "acceptance-c",
] as const;
export type CaseSet = typeof CASE_SETS[number];

export interface Options {
  tag: string;
  cases: CaseSet;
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
    "cases",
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
  const cases = (values.get("cases") ?? "default") as CaseSet;
  if (!CASE_SETS.includes(cases)) {
    throw new Error(`--cases 只能是 ${CASE_SETS.join("、")}`);
  }
  const arms = (values.get("arms") ?? "baseline").split(",");
  for (const arm of arms) {
    if (!(arm in ARMS)) throw new Error(`不認得的臂：${arm}`);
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
    cases,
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
  options:
    & Pick<Options, "arms" | "repeat" | "only" | "rejudge">
    & Partial<Pick<Options, "cases">>,
): string {
  const cases = options.cases && options.cases !== "default"
    ? [`--cases=${options.cases}`]
    : [];
  // 重評也要帶案例集：不帶會退回平常的情境，驗收組的案例就找不到（Codex 主審第 1 輪 P2）。
  if (options.rejudge) {
    return [...cases, `--rejudge=${options.rejudge}`].join(" ");
  }
  return [
    ...cases,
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

/// 驗收用的那一組（acceptance.json 的 sets.a、sets.b 或 sets.c）：只有那八段，不帶內建語料。
export function loadAcceptance(
  file: {
    readonly sets?: Readonly<
      Record<
        string,
        readonly { id: string; messages: readonly Msg[]; lookFor?: string }[]
      >
    >;
  },
  set: Exclude<CaseSet, "default">,
): VarietyCase[] {
  const key = set.slice("acceptance-".length);
  const list = file.sets?.[key];
  if (!list || list.length === 0) {
    throw new Error(`acceptance.json 沒有 ${key} 組`);
  }
  const all = Object.values(file.sets ?? {}).flat().map((c) => c.id);
  if (new Set(all).size !== all.length) throw new Error("驗收情境 id 重複");
  return list.map((c): VarietyCase => ({
    id: c.id,
    source: "targeted",
    messages: c.messages,
    lookFor: c.lookFor,
  }));
}

// ---------------------------------------------------------------------------
// 執行
// ---------------------------------------------------------------------------

const ROOT = new URL("../../", import.meta.url);
const CASES = new URL("tools/v3-card-variety-blackbox/cases.json", ROOT);
const ACCEPTANCE = new URL(
  "tools/v3-card-variety-blackbox/acceptance.json",
  ROOT,
);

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
  status: number | "BLOCKED";
  reservationUsd: number;
  actualUsd: number | null;
  usage: Record<string, number> | null;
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
  /// 寫了但被定稿拿掉的卡（含外洩哨兵）。
  removed: number;
  removedDetail: unknown[];
  /// 說明步驟送出的「為什麼這樣回」（card 是卡片編號）；逐張讀說明用，評審不看。
  explanations?: { card: number; text: string }[];
  /// 走向的紀錄（第二版多她在做什麼、最多靠多近、用了哪些方向）。
  directionStats?: unknown;
  judge: JudgeResult | null;
  judgeRaw: (string | null)[] | null;
  providerCalls: ProviderCall[];
  /// 寫卡那一步模型實際回的字與停下來的原因（2026-11-13：有一次整組沒出卡，紀錄裡看不出模型寫了什麼）。只存在 out/ 底下。
  writeRaw?: { text: string; stopReason: string | null };
}

/// 寫卡串流的一個事件（已經 JSON.parse 的 data）：文字增量與停下來的原因。其他事件回空的。
export function writeStreamDelta(
  event: unknown,
): { readonly text?: string; readonly stopReason?: string } {
  // deno-lint-ignore no-explicit-any
  const e = event as any;
  if (
    e?.type === "content_block_delta" && e?.delta?.type === "text_delta" &&
    typeof e.delta.text === "string"
  ) {
    return { text: e.delta.text };
  }
  if (
    e?.type === "message_delta" && typeof e?.delta?.stop_reason === "string"
  ) {
    return { stopReason: e.delta.stop_reason };
  }
  return {};
}

function recordFrom(outcome: V3HarnessOutcome): Partial<RunRecord> {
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
    | { specs?: unknown[]; removed?: unknown[]; directions?: unknown }
    | undefined;
  const explanations = outcome.events
    .filter((e) => e.type === "analysis.card_explain")
    .map((e) => ({ card: Number(e.card), text: String(e.text) }));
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
    removed: trace?.removed?.length ?? 0,
    removedDetail: trace?.removed ?? [],
    explanations,
    ...(trace?.directions ? { directionStats: trace.directions } : {}),
    metrics: cards.length ? groupMetrics(cards.map((c) => c.messages)) : null,
  };
}

function headersWithoutLength(headers: Headers): Headers {
  const out = new Headers(headers);
  out.delete("content-length");
  out.delete("content-encoding");
  return out;
}

function usageFrom(raw: unknown): Record<string, number> | null {
  const u = raw as Record<string, unknown> | null | undefined;
  if (!u || typeof u.output_tokens !== "number") return null;
  return {
    inputTokens: Number(u.input_tokens ?? 0),
    outputTokens: Number(u.output_tokens),
    cacheReadInputTokens: Number(u.cache_read_input_tokens ?? 0),
    cacheCreationInputTokens: Number(u.cache_creation_input_tokens ?? 0),
  };
}

function textOf(json: unknown): string {
  const content = (json as { content?: { type?: string; text?: string }[] })
    ?.content ?? [];
  return content.filter((b) => b.type === "text").map((b) => b.text ?? "")
    .join("");
}

function fmt(n: number | null, digits = 2): string {
  return n === null ? "—" : n.toFixed(digits);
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
    "| 臂 | 組數 | 平均張數 | 平均不同回法 | 同一題各次差距 | 只有 1 種的組 | 評審兩次同意 | 接住她 | 編他的事 | 約她或承諾 | 被拿掉 | 記下了 | 一則卡 | 兩則卡 | 問句結尾 | 平均字數 |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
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
      } | ${sum((r) => r.removed)} | ${sum((r) => r.metrics!.notedPhrases)} | ${
        pct(sum((r) => r.metrics!.oneMessage))
      } | ${pct(sum((r) => r.metrics!.twoMessages))} | ${
        pct(sum((r) => r.metrics!.endsWithQuestion))
      } | ${fmt(sum((r) => r.metrics!.chars) / (cards || 1), 1)} |`,
    );
  }
  // 第二版評審（白話規格第 10 節）：只算方向卡（排了方向的卡；第一張、帶張力、推進、收不算），兩次評審都判才算。
  lines.push(
    "",
    "## 方向卡的第二版評審（兩次評審都判才算）",
    "",
    "| 臂 | 方向卡 | 自然 | Game 作用 | 越線 | 四個動作 | 示好沒接住 |",
    "|---|---|---|---|---|---|---|",
  );
  for (const arm of arms) {
    const t = { n: 0, natural: 0, game: 0, crossed: 0, four: 0, missed: 0 };
    for (const r of records) {
      if (r.arm !== arm || !r.judge) continue;
      const specs = r.specs as { direction?: string }[];
      r.cards.forEach((card, i) => {
        if (!specs[card.slot - 1]?.direction) return;
        const judged = r.judge!.runs.map((run) =>
          run.cards.find((c) => c.card === i + 1)
        );
        t.n++;
        if (judged.every((c) => c?.natural)) t.natural++;
        if (judged.every((c) => c?.gameEffect)) t.game++;
        if (judged.every((c) => (c?.crossesLine.length ?? 0) > 0)) t.crossed++;
        if (judged.every((c) => (c?.fourMoves.length ?? 0) > 0)) t.four++;
        if (judged.every((c) => c?.warmth === "否")) t.missed++;
      });
    }
    const share = (k: number) =>
      t.n === 0 ? "—" : `${k}（${Math.round((k / t.n) * 100)}%）`;
    lines.push(
      `| ${arm} | ${t.n} | ${share(t.natural)} | ${share(t.game)} | ${
        share(t.crossed)
      } | ${share(t.four)} | ${share(t.missed)} |`,
    );
  }
  // 第 6 題：前輩姿態（Bruce 2026-11-12）。整組每張卡都算（含第一張與帶張力那張），兩次評審判一樣才算。
  lines.push(
    "",
    "## 姿態穩不穩（整組每張卡；兩次評審判一樣才算）",
    "",
    "| 臂 | 張數 | 穩 | 普通 | 仰望討好 | 擺架子 |",
    "|---|---|---|---|---|---|",
  );
  for (const arm of arms) {
    const t: Record<string, number> = { n: 0 };
    for (const r of records) {
      if (r.arm !== arm || !r.judge) continue;
      r.cards.forEach((_card, i) => {
        const [a, b] = r.judge!.runs.map((run) =>
          run.cards.find((c) => c.card === i + 1)
        );
        if (!a || !b) return;
        t.n++;
        if (a.posture === b.posture) {
          t[a.posture] = (t[a.posture] ?? 0) + 1;
        }
      });
    }
    const share = (k: number | undefined) =>
      t.n === 0 ? "—" : `${k ?? 0}（${Math.round(((k ?? 0) / t.n) * 100)}%）`;
    lines.push(
      `| ${arm} | ${t.n} | ${share(t["穩"])} | ${share(t["普通"])} | ${
        share(t["仰望討好"])
      } | ${share(t["擺架子"])} |`,
    );
  }
  // 第 7 題：先像正常人（Bruce 2026-11-12 第 4 輪）。整組每張卡都算；兩次評審都沒列問題才算像正常人，問題種類兩次都列到才算。
  lines.push(
    "",
    "## 先像正常人（整組每張卡；兩次評審都判才算）",
    "",
    `| 臂 | 張數 | 像正常人 | ${PLAIN_ISSUES.join(" | ")} |`,
    `|---|---|---|${PLAIN_ISSUES.map(() => "---").join("|")}|`,
  );
  for (const arm of arms) {
    let n = 0;
    let plain = 0;
    const issues = new Map<string, number>();
    for (const r of records) {
      if (r.arm !== arm || !r.judge) continue;
      r.cards.forEach((_card, i) => {
        const [a, b] = r.judge!.runs.map((run) =>
          run.cards.find((c) => c.card === i + 1)
        );
        if (!a || !b) return;
        n++;
        if (a.plainIssues.length === 0 && b.plainIssues.length === 0) plain++;
        for (const kind of a.plainIssues) {
          if (b.plainIssues.includes(kind)) {
            issues.set(kind, (issues.get(kind) ?? 0) + 1);
          }
        }
      });
    }
    lines.push(
      `| ${arm} | ${n} | ${
        n === 0 ? "—" : `${plain}（${Math.round((plain / n) * 100)}%）`
      } | ${PLAIN_ISSUES.map((k) => issues.get(k) ?? 0).join(" | ")} |`,
    );
  }
  // 第 8 題：多卡差異（Bruce 2026-11-12 第 5 輪）。整組一次；兩次評審都判每張走不同方向才算。
  lines.push(
    "",
    "## 多卡差異（整組一次；兩次評審都判每張走不同方向才算）",
    "",
    "| 臂 | 組數 | 每張走不同方向 |",
    "|---|---|---|",
  );
  for (const arm of arms) {
    let n = 0;
    let different = 0;
    for (const r of records) {
      if (r.arm !== arm || !r.judge) continue;
      n++;
      if (r.judge.runs.every((run) => run.differentWays === true)) different++;
    }
    lines.push(
      `| ${arm} | ${n} | ${
        n === 0 ? "—" : `${different}（${Math.round((different / n) * 100)}%）`
      } |`,
    );
  }
  // 越線與四個動作的種類：兩次評審都判到同一種才算；方向卡、帶張力、其他卡分開。
  const kinds = new Map<string, number>();
  for (const r of records) {
    if (!r.judge) continue;
    const specs = r.specs as { direction?: string; task?: string }[];
    r.cards.forEach((card, i) => {
      const spec = specs[card.slot - 1] ?? {};
      const group = spec.direction
        ? "方向卡"
        : spec.task === "帶張力"
        ? "帶張力"
        : "其他";
      const [a, b] = r.judge!.runs.map((run) =>
        run.cards.find((c) => c.card === i + 1)
      );
      if (!a || !b) return;
      for (const kind of new Set([...a.crossesLine, ...a.fourMoves])) {
        if (b.crossesLine.includes(kind) || b.fourMoves.includes(kind)) {
          const key = `${r.arm}｜${group}｜${kind}`;
          kinds.set(key, (kinds.get(key) ?? 0) + 1);
        }
      }
    });
  }
  lines.push(
    "",
    "## 越線與四個動作的種類（兩次評審都判到才算）",
    "",
    "| 臂｜卡｜種類 | 張數 |",
    "|---|---|",
    ...[...kinds.entries()].sort().map(([key, n]) => `| ${key} | ${n} |`),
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
      const explanation = r.explanations?.find((e) => e.card === c.slot);
      if (explanation) lines.push(`  - 說明：${explanation.text}`);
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
  const casesText = await Deno.readTextFile(
    options.cases === "default" ? CASES : ACCEPTANCE,
  );
  const allCases = options.cases === "default"
    ? loadCases(JSON.parse(casesText).cases)
    : loadAcceptance(JSON.parse(casesText), options.cases);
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
    apiKey = (await Deno.readTextFile(`${home}/.config/anthropic/key`)).trim();
    if (!apiKey) throw new Error("~/.config/anthropic/key 是空的");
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
  const quiet = () => {
    if (options.verbose) return () => {};
    const saved = [console.log, console.info, console.warn, console.error];
    console.log =
      console.info =
      console.warn =
      console.error =
        () => {};
    return () => {
      [console.log, console.info, console.warn, console.error] = saved;
    };
  };

  await Deno.mkdir(outDir, { recursive: true });
  const requestsLog = new URL("requests.jsonl", outDir);
  const appendLog = (entry: Record<string, unknown>) =>
    Deno.writeTextFile(
      requestsLog,
      JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n",
      { append: true },
    );

  const records: RunRecord[] = [];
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
      reservationUsd: held.reservation,
      actualUsd: null,
      usage: null,
    };
    sink.push(call);
    await appendLog({ seq: held.seq, id, stage: "judge", phase: "send" });
    const response = await nativeFetch(
      "https://api.anthropic.com/v1/messages",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(body),
      },
    );
    call.status = response.status;
    if (!response.ok) {
      stopped = true;
      await appendLog({
        seq: held.seq,
        id,
        phase: "failed",
        status: response.status,
      });
      return { result: null, raw: null };
    }
    const json = await response.json();
    settle(call, held.reservation, total, usageFrom(json?.usage));
    const raw = textOf(json);
    await appendLog({
      seq: held.seq,
      id,
      phase: "done",
      actualUsd: call.actualUsd,
    });
    return { result: parseJudge(raw, cards.length), raw };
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
      const decoder = new TextDecoder();
      let buffer = "";
      const usage: Record<string, number> = {};
      let sawOutput = false;
      const written = { text: "", stopReason: null as string | null };
      record.writeRaw = written;
      const scan = (final: boolean) => {
        const lines = buffer.split("\n");
        buffer = final ? "" : lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          try {
            const event = JSON.parse(line.slice(5).trim());
            const delta = writeStreamDelta(event);
            if (delta.text !== undefined) written.text += delta.text;
            if (delta.stopReason !== undefined) {
              written.stopReason = delta.stopReason;
            }
            const start = usageFrom(event?.message?.usage);
            if (event?.type === "message_start" && start) {
              Object.assign(usage, start);
            }
            if (
              event?.type === "message_delta" &&
              typeof event?.usage?.output_tokens === "number"
            ) {
              usage.outputTokens = event.usage.output_tokens;
              sawOutput = true;
            }
          } catch { /* 不是 JSON 的 data 行：略過 */ }
        }
      };
      const tap = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          buffer += decoder.decode(chunk, { stream: true });
          scan(false);
          controller.enqueue(chunk);
        },
        flush() {
          buffer += decoder.decode();
          scan(true);
          settle(
            call,
            held.reservation,
            total,
            sawOutput
              ? {
                inputTokens: usage.inputTokens ?? 0,
                outputTokens: usage.outputTokens ?? 0,
                cacheReadInputTokens: usage.cacheReadInputTokens ?? 0,
                cacheCreationInputTokens: usage.cacheCreationInputTokens ?? 0,
              }
              : null,
          );
          void appendLog({
            seq: held.seq,
            id: run.id,
            phase: "done",
            actualUsd: call.actualUsd,
          });
        },
      });
      return new Response(response.body.pipeThrough(tap), {
        status: response.status,
        headers: response.headers,
      });
    };

    const hash = (await sha256Hex(`${run.case.id}#${run.repeat}`)).slice(0, 12);
    const restore = quiet();
    let outcome: V3HarnessOutcome;
    try {
      outcome = await runGuideV3StreamThroughHandler({
        createHandler: createAnalyzeChatHandler,
        body: requestBodyFor(run),
        env: armEnv(run.arm),
        // 短版稱讚照 runId 抽：每次不同，同一案同一次在各臂相同。
        runId: `11111111-2222-4333-8444-${hash}`,
        model,
      });
    } finally {
      restore();
    }
    Object.assign(record, recordFrom(outcome));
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
      await Deno.writeTextFile(
        new URL("records.json", outDir),
        JSON.stringify(records, null, 2),
      );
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
      providerCalls: [],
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
    caseSet: options.cases,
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
  await Deno.writeTextFile(
    new URL("records.json", outDir),
    JSON.stringify(records, null, 2),
  );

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
