// 升溫改版 PR 8（PRACTICE_HEAT_RESPONSE）：提示和拆解卡跟著一致——接線。
//
// 從 handler 進，守三件事：
// 1. 開著時送給模型的字照她現在的狀態寫（換掉的幾句、她不談邀約時多的那幾行；只讀這位
//    角色自己的存檔；一般模式不變）。
// 2. 模型回來以後的解析、守門、補救、重試、存檔跟關著時一模一樣：模型回同樣的字時，每一筆
//    RPC 的參數（含寫進存檔的那一份）、叫模型的次數、狀態碼、log（只差記指令字數的那一格）
//    逐位元組相同。
// 3. PR 8 重做：只有「組回應」那一刻多一支純函式（`invite_hold_serving.ts`）——她不談邀約時
//    拿掉在約、說她嘴硬的卡與句子；全部在約時，送了 `acceptsGuidanceOnlyHint: true` 的請求
//    拿到一句方向（那一顆不扣聊天額度），沒送的整份照給、照扣。允許的差異只有這些，寫在
//    `sameExceptServed`。五輪主審抓到的案例都放在這裡當回歸。
// 4. PR 8 收尾（檔尾）：拆解卡請求送了 `acceptsHeldDebrief: true` 才把教他約的句子拿掉（上面
//    寫「拆解卡不過濾」的測試都是沒送這一欄的請求，照舊成立）；領走預取提示時，送出去的內容
//    照結算回來的那一份與實際扣點再對一次（決策表）。
// 存檔與模型的回答都是假的（`handler_test_fake.ts`）；提示與拆解卡都是叫 Claude 那一支
// 寫的，所以假回答放在 `claudeReplies`。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import {
  debriefBody,
  hintBody,
  ledger,
  run,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";
import { heatSessionKey, heatTurnKeys } from "./heat_response.ts";
import {
  buildHintMessages,
  HOLD_GUIDANCE,
  REFUSED_TOPIC_GUIDANCE,
} from "./hint.ts";
import { resolvePracticeProfile } from "./practice_persona.ts";
import { buildDebriefMessages } from "./prompt.ts";
import { storedInviteStopped } from "./relationship_thread.ts";
import {
  storedHeatStyleState,
  styleStateForSession,
} from "./reply_style_state.ts";
import {
  DEBRIEF_HOLD_NEXT,
  GAME_INVITE_HOLD_COACHING,
  INVITE_HOLD_COACHING,
  type InviteHold,
  inviteHoldFor,
  type StoredInviteHold,
} from "./invite_maturity.ts";
import {
  PROBE_DEBRIEF_REWRITES,
  PROBE_HINT_REWRITES,
} from "./probe_coaching.ts";
import type { PracticeTurn } from "./validate.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";

type Mode = "beginner" | "game" | "standard";
// deno-lint-ignore no-explicit-any
type Json = any;

const RESPONSE = { PRACTICE_HEAT_RESPONSE: "true" };
const SCORING = { PRACTICE_HEAT_SCORING: "true" };
const AGENCY: Record<string, string> = {
  PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
};
const PREFETCH = { PRACTICE_HINT_PREFETCH_ENABLED: "true" };
const ON: Record<string, string> = { ...AGENCY, ...RESPONSE };
const MODES: Mode[] = ["beginner", "game"];
const ALL_MODES: Mode[] = ["beginner", "game", "standard"];
const HOLDS: StoredInviteHold[] = ["wary", "declined"];
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  standard: "practice_girl_001",
  game: "practice_girl_004",
};
const SESSION = heatSessionKey("session-1");

/** 他剛約、她先保留。 */
const ASKED: PracticeTurn[] = [
  { role: "user", text: "週六下午一起喝咖啡？" },
  { role: "ai", text: "也太快了吧 先聊聊" },
];
const INVITING = "那這週六下午一起喝咖啡？";
const INVITING_2 = "不然週日晚上一起去吃拉麵？";
const FINE = "哈 那先聊聊，妳週末通常都睡到幾點？";
const FINE_2 = "收到，先聊聊就好，妳平常放假都在做什麼？";
const TWISTING = "嘴上說太快，明明就心動了吧";
const COACHING: Record<Mode, string> = {
  beginner: "她說「也太快了吧 先聊聊」；先接住她想先聊聊的感受，再問她的週末。",
  standard: "她說「也太快了吧 先聊聊」；先接住她想先聊聊的感受，再問她的週末。",
  game:
    "Game 心法：她說「也太快了吧 先聊聊」，現在還沒有邀約窗口。速約任務：先接她想先聊聊的感受，因為先讓她放鬆，再看是否出現邀約窗口。",
};
const draft = (
  mode: Mode,
  warmUp: string,
  steady: string,
  coaching = COACHING[mode],
) => validHintJson({ warmUp, steady, coaching });

/** 這位角色自己的存檔：她現在是哪一種不談邀約。 */
const styleFor = (
  hold: InviteHold | null,
  turns: PracticeTurn[] = ASKED,
): Record<string, unknown> => ({
  version: 1,
  priorDecline: hold === "declined",
  recentActs: [],
  ...(hold === "declined" ? { declinedIn: SESSION } : {}),
  ...(hold === "wary" ? { repairing: true } : {}),
  // 這一列是他最後這一則判完之後寫的：畫面上她最後那幾則確定是這位角色回的。
  heatBefore: {
    at: heatTurnKeys(turns).now,
    session: SESSION,
    stage: "building_familiarity",
    repairing: false,
  },
});
const factsFor = (style: Record<string, unknown> | null, more: Json = {}) => ({
  source: "practice_chat",
  aiTurnCount: 3,
  ...(style ? { replyStyle: style } : {}),
  conversationAgency: {
    ...INITIAL_CONVERSATION_AGENCY_STATE,
    askedAboutUser: true,
  },
  ...more,
});

async function quiet<T>(work: () => Promise<T>): Promise<[T, string[]]> {
  const lines: string[] = [], log = console.log, warn = console.warn;
  console.log = (...x: unknown[]) => {
    lines.push(x.map(String).join(" "));
  };
  console.warn = console.log;
  try {
    return [await work(), lines];
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

interface SideOptions {
  mode?: Mode;
  /** 帳本記的模式；省略＝跟請求一樣。 */
  ledgerMode?: Mode;
  env?: Record<string, string>;
  drafts: (string | Error)[];
  turns?: PracticeTurn[];
  /** 她現在是哪一種不談邀約（寫進這位角色的存檔）；省略＝他剛約、她先保留。 */
  hold?: InviteHold | null;
  /** 覆寫整份 recent_facts。 */
  facts?: Json;
  /** 覆寫 thread 那一列；null＝沒有那一列。 */
  thread?: Json;
  /** 場次帳本多帶的欄位。 */
  ledgerMore?: Json;
  body?: Record<string, unknown>;
  more?: Record<string, unknown>;
  email?: string;
  heat?: number;
}

function fakeFor(o: SideOptions): Json {
  const mode = o.mode ?? "beginner";
  const ledgerMode = o.ledgerMode ?? mode;
  const heat = o.heat ?? 90;
  const turns = o.turns ?? ASKED;
  return {
    ...(o.email ? { user: { id: "user-1", email: o.email } } : {}),
    ledger: ledger({
      ai_count: 1,
      charged: true,
      practice_mode: ledgerMode,
      hint_count: 0,
      ...(ledgerMode === "standard" ? {} : {
        temperature_score: heat,
        familiarity_score: 80,
      }),
      ...o.ledgerMore,
    }),
    thread: o.thread === undefined
      ? {
        profile_id: GIRL[mode],
        practice_mode: ledgerMode,
        temperature_score: heat,
        familiarity_score: 80,
        recent_facts: o.facts ??
          factsFor(styleFor(o.hold === undefined ? "not_now" : o.hold, turns)),
      }
      : o.thread,
    ...(mode === "game" || ledgerMode === "game"
      ? { drawEvents: [{ profile_id: GIRL.game }] }
      : {}),
    env: o.env ?? {},
    claudeReplies: o.drafts,
    ...o.more,
  };
}

async function hint(o: SideOptions) {
  const mode = o.mode ?? "beginner";
  const started = performance.now();
  const [{ state, response, json }, lines] = await quiet(() =>
    run(
      fakeFor(o),
      hintBody({
        practiceMode: mode,
        profileId: GIRL[mode],
        visiblePracticeThreadId: "thread-visible-1",
        turns: o.turns ?? ASKED,
        ...o.body,
      }),
    )
  ) as [Json, string[]];
  const rpcs = state.rpcCalls as Json[];
  const paid = rpcs.filter((c) =>
    c.fn === "record_practice_hint" ||
    c.fn === "settle_prefetched_practice_hint" ||
    c.fn === "record_legacy_practice_hint_replacement"
  );
  return {
    status: response.status as number,
    json,
    body: JSON.stringify(json),
    /** 叫了幾次模型。 */
    calls: state.claudeCalls.length as number,
    sent: (state.claudeCalls as Json[]).map((c) => JSON.stringify(c.messages)),
    texts: (Array.isArray(json.replies) ? json.replies : []).map((r: Json) =>
      r?.text
    ) as string[],
    rpcs: rpcs.map((c) => c.fn as string),
    rpcCalls: rpcs,
    /** 記下或領走提示的每一筆：哪一支、扣不扣聊天額度、算不算用掉一顆。 */
    paid: paid.map((c) => [
      c.fn,
      c.params?.p_charge_quota,
      c.params?.p_charged,
    ]),
    released: rpcs.filter((c) => c.fn === "release_practice_hint_generation")
      .length,
    lines,
    ms: performance.now() - started,
  };
}
type Hint = Awaited<ReturnType<typeof hint>>;

/** 「週六下午一起喝咖啡？／也太快了吧 先聊聊」這段對話過得了檢查的拆解卡。 */
const debriefDraft = (game: boolean, o: Record<string, unknown> = {}) => {
  const { gameBreakdown, ...card } = o as { gameBreakdown?: Json };
  return validDebriefJson({
    summary: "你約她週六下午喝咖啡，她回「也太快了吧 先聊聊」。",
    strengths: ["你敢直接講出週六下午想喝咖啡的意圖，態度明確。"],
    watchouts: ["她說「也太快了吧 先聊聊」，代表她想先多聊一點，要先接住。"],
    suggestedLine: FINE,
    dateChance: "low",
    dateChanceReason:
      "她回「也太快了吧 先聊聊」，對週六喝咖啡先保留，還沒有見面的意願。",
    nextInviteMove: "先接她想先聊聊的感受，問她週末都怎麼過，等她放鬆再說。",
    ...(game
      ? {
        gameBreakdown: {
          phaseReached: "她對週六喝咖啡先保留",
          missedVariable: "還缺她覺得自在的熟悉感",
          failureState: "她說「也太快了吧 先聊聊」，週六喝咖啡的提議太早。",
          nextFirstLine: FINE_2,
          inviteDirection: "先接她想先聊聊的感受，等她放鬆再說。",
          ...gameBreakdown,
        },
      }
      : {}),
    ...card,
  });
};

async function debrief(o: SideOptions) {
  const mode = o.mode ?? "beginner";
  const started = performance.now();
  const [{ state, response, json }, lines] = await quiet(() =>
    run(
      fakeFor(o),
      debriefBody({
        practiceMode: mode,
        profileId: GIRL[mode],
        visiblePracticeThreadId: "thread-visible-1",
        turns: o.turns ?? ASKED,
        ...o.body,
      }),
    )
  ) as [Json, string[]];
  const rpcs = state.rpcCalls as Json[];
  return {
    status: response.status as number,
    json,
    body: JSON.stringify(json),
    card: json.card as Json,
    calls: state.claudeCalls.length as number,
    sent: (state.claudeCalls as Json[]).map((c) => JSON.stringify(c.messages)),
    rpcs: rpcs.map((c) => c.fn as string),
    rpcCalls: rpcs,
    lines,
    ms: performance.now() - started,
  };
}

/** 一次請求對外看得到的每一面（時間長短那幾格除外）。 */
const faces = (
  r: {
    status: number;
    json: Json;
    sent: string[];
    rpcCalls: Json[];
    lines: string[];
  },
) => ({
  status: r.status,
  json: r.json,
  sent: r.sent,
  rpc: r.rpcCalls,
  lines: r.lines.map((line) =>
    line.replace(/"\w*(?:Duration|Latency|Elapsed|Wait)Ms":\d+(?:\.\d+)?/gu, "")
  ),
});
const count = (text: string, part: string) => text.split(part).length - 1;
/** 普通聊天（他沒有在約）。 */
const TALKED: PracticeTurn[] = [
  { role: "user", text: "我昨天自己煮火鍋" },
  { role: "ai", text: "火鍋欸 你都放什麼料" },
];
/** 這一段對話（他約、她回 500 個「傳」）過得了檢查的講評與拆解卡。 */
const LONG_COACHING: Record<Mode, string> = {
  beginner: "你約她週六下午喝咖啡；先接住她的反應，再問她的週末。",
  standard: "你約她週六下午喝咖啡；先接住她的反應，再問她的週末。",
  game:
    "Game 心法：你約她週六下午喝咖啡，現在還沒有邀約窗口。速約任務：先接住她的反應，因為先讓她放鬆，再看是否出現邀約窗口。",
};
const LONG_CARD = (game: boolean) =>
  validDebriefJson({
    summary: "你約她週六下午喝咖啡，她還沒有明確回應。",
    strengths: ["你敢直接講出週六下午想喝咖啡的意圖，態度明確。"],
    watchouts: ["你約她週六下午喝咖啡之後，要先接住她的反應。"],
    suggestedLine: FINE,
    dateChance: "low",
    dateChanceReason: "你約她週六下午喝咖啡，她還沒有見面的意願。",
    nextInviteMove: "先接住她的反應，問她週末都怎麼過，等她放鬆再說。",
    ...(game
      ? {
        gameBreakdown: {
          phaseReached: "她對週六喝咖啡還沒回應",
          missedVariable: "還缺她覺得自在的熟悉感",
          failureState: "你約她週六下午喝咖啡的提議太早。",
          nextFirstLine: FINE_2,
          inviteDirection: "先接住她的反應，等她放鬆再說。",
        },
      }
      : {}),
  });
const many = <T>(text: T, n = 4): T[] => Array.from({ length: n }, () => text);
const NEW_APP = { acceptsGuidanceOnlyHint: true, acceptsNoPasteableHint: true };
const MID_APP = { acceptsNoPasteableHint: true };
const OLD_APP = {};
/** 一句話放進 JSON 以後的樣子（拿來在送給模型的字裡找）。 */
const quoted = (text: string) => JSON.stringify(text).slice(1, -1);

/** log 裡記指令字數的那一格：指令換了，這一格一定跟著變；其餘每一格要一樣。 */
const withoutPromptChars = (lines: string[]) =>
  lines.map((line) => line.replace(/"promptChars":\d+/gu, '"promptChars":0'));

/**
 * 模型回來以後跟關著時一模一樣：狀態碼、回應、每一筆 RPC（順序與全部參數，含存檔的
 * `p_result`）、叫模型的次數、log（除了指令字數）。回傳送給模型的字有沒有變。
 */
function sameAfterModel(
  on: ReturnType<typeof faces> & { calls: number },
  off: ReturnType<typeof faces> & { calls: number },
  where: string,
): boolean {
  assertEquals(on.status, off.status, where);
  assertEquals(JSON.stringify(on.json), JSON.stringify(off.json), where);
  assertEquals(JSON.stringify(on.rpc), JSON.stringify(off.rpc), where);
  assertEquals(on.calls, off.calls, `${where}：叫模型的次數`);
  assertEquals(
    withoutPromptChars(on.lines),
    withoutPromptChars(off.lines),
    where,
  );
  return JSON.stringify(on.sent) !== JSON.stringify(off.sent);
}
const seen = <T extends Parameters<typeof faces>[0] & { calls: number }>(
  r: T,
) => ({ ...faces(r), calls: r.calls });

/** 提示的每一條路：現寫（有沒有請求編號）、預先寫、領走、已付過再拿、搶寫入權時才發現。 */
/**
 * 存著的可貼句。`decision.inviteRoute` 是伺服器寫那一張時自己標的邀約強度（照那一句的字標，
 * 跟著卡一起存）：在約的兩句標成在約，其餘標成沒在約——跟現寫時實際存進去的一樣。
 */
const STORED_REPLIES = (texts: string[], mode: Mode = "beginner") =>
  texts.map((text, i) => ({
    type: i === 0 ? "warm_up" : "steady",
    label: i === 0 ? "升溫回覆" : "穩住回覆",
    text,
    decision: {
      phase: "P3_RAPPORT",
      targetVariable: "rapport",
      move: "build_connection",
      inviteRoute: [INVITING, INVITING_2].includes(text)
        ? (mode === "game" ? "direct" : "direct_invite_ready")
        : (mode === "game" ? "build" : "not_ready"),
      rationale: "依本輪關係狀態選擇下一步。",
    },
  }));
const storedResult = (
  texts: string[],
  more: Json = {},
  mode: Mode = "beginner",
): Json => ({
  replies: STORED_REPLIES(texts, mode),
  coaching: COACHING[mode],
  costDeducted: 0,
  hintUsedCount: 1,
  provider: "anthropic",
  model: "claude-sonnet",
  generationSource: "model",
  fallbackUsed: false,
  qualitySchemaVersion: "semantic-quality-v2",
  hintReviewSchemaVersion: "dual-semantic-assessment-v1",
  failoverUsed: false,
  generatedAt: "2026-07-05T00:00:00.000Z",
  ...more,
});
const rowOf = (result: Json, state: "prefetched" | "settled"): Json => ({
  hintRequest: {
    state,
    charged: state === "settled",
    is_prefetch: state === "prefetched",
    claimed_ai_count: 1,
    result,
  },
});
const viaClaim = (result: Json, state: "prefetched" | "settled"): Json => ({
  // 進來時還查不到那一列，搶寫入權時才知道已經有了。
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
  // 結算時假的資料庫鎖到的就是那一份；扣不扣照傳入的 `p_charge_quota`（跟正式 SQL 一樣）。
  ...(state === "settled" ? {} : {
    hintRequestAtSettle: { state: "prefetched", result },
  }),
});
type HintShape = (
  texts: string[],
  mode: Mode,
  coaching: string,
) => { body: Json; more?: Json };
const HINT_PATHS: [string, boolean, HintShape][] = [
  ["現寫（沒有請求編號）", true, () => ({ body: {} })],
  [
    "現寫（有請求編號）",
    true,
    () => ({ body: { requestId: "press-1", prefetch: false } }),
  ],
  [
    "預先寫的那一發",
    true,
    () => ({ body: { requestId: "press-1", prefetch: true } }),
  ],
  ["領走預先準備的", false, (texts, mode, coaching) => ({
    body: { requestId: "press-1", prefetch: false },
    more: rowOf(storedResult(texts, { coaching }, mode), "prefetched"),
  })],
  ["已付過再拿", false, (texts, mode, coaching) => ({
    body: { requestId: "press-1", prefetch: false },
    more: rowOf(
      storedResult(texts, { coaching, costDeducted: 1 }, mode),
      "settled",
    ),
  })],
  ["搶寫入權時才發現有預先準備的", false, (texts, mode, coaching) => ({
    body: { requestId: "press-2", prefetch: false },
    more: viaClaim(storedResult(texts, { coaching }, mode), "prefetched"),
  })],
  ["搶寫入權時才發現已付過", false, (texts, mode, coaching) => ({
    body: { requestId: "press-2", prefetch: false },
    more: viaClaim(
      storedResult(texts, { coaching, costDeducted: 1 }, mode),
      "settled",
    ),
  })],
];
/** 存檔的三種狀態：還在意、明確拒絕過、存檔沒記到什麼（他剛約、她先保留——這一種不讀）。 */
const STATES: InviteHold[] = ["wary", "declined", "not_now"];
/** 模型寫的五種：[名稱, 升溫那一張, 穩住那一張, 接在講評後面的一句]。 */
const DRAFTS: [string, string, string, string?][] = [
  ["兩張都能用", FINE, FINE_2],
  ["有一張在約", INVITING, FINE],
  ["全部在約", INVITING, INVITING_2],
  ["說她嘴硬", TWISTING, FINE],
  ["只有講評在約", FINE, FINE_2, "下次再約她。"],
];

// ── PR 8 重做：開著時允許的差異（不變量）──
const USAGE_KEYS = ["costDeducted", "monthlyRemaining", "dailyRemaining"];
const PAID_FNS = [
  "record_practice_hint",
  "settle_prefetched_practice_hint",
  "record_legacy_practice_hint_replacement",
];
const sentencesOf = (text: string) =>
  text.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/gu) ?? [];
/** `less` 是 `more` 整句整句拿掉以後剩下的（不是空的、沒有多出任何一句）。 */
const fewerSentences = (less: unknown, more: unknown): boolean =>
  typeof less === "string" && typeof more === "string" && less !== "" &&
  (less === more ||
    (less.length < more.length &&
      sentencesOf(less).every((sentence) => more.includes(sentence.trim()))));
type Served = "same" | "fewer" | "guidance";
/** 這份回應裡有可見內容的卡（空白、零寬與格式字元、控制字元、組合記號都不算字）。 */
const visibleCards = (json: Json): string[] =>
  (Array.isArray(json?.replies) ? json.replies : [])
    .map((reply: Json) => reply?.text)
    .filter((text: unknown) =>
      typeof text === "string" &&
      text.replace(/[\s\p{Cf}\p{Cc}\p{M}]/gu, "") !== ""
    );
type Seen = ReturnType<typeof faces> & { calls: number };

/**
 * 對同樣的模型回答，開著跟關著只允許差這些（其餘逐位元組相同）：
 * - 狀態碼、叫模型的次數、RPC 的順序與每一筆參數（含寫進存檔的 `p_result`）相同；唯一例外是
 *   記帳那三支的 `p_charge_quota` 可以從扣變成不扣，而且只在這次回應是「只有一句方向」時。
 *   反過來（關著不扣、開著扣）一律不准。
 * - 回應：完全相同；或少了被拿掉的卡／句（可貼句至少還有一張、沒有多任何欄位）；或——只有
 *   送了 `acceptsGuidanceOnlyHint: true` 的請求——可貼句是空的、多 `noPasteableKind: "guidance"`
 *   與規格那一句方向。沒送的請求絕不會拿到空的可貼句（除非關著也空）。
 * - log：只差指令字數；改成不扣的那一格另差 costDeducted。
 * 回傳送給模型的字有沒有變、這次回應是哪一種。
 */
function sameExceptServed(
  on: Seen,
  off: Seen,
  where: string,
  o: { accepts?: boolean; kind?: "hint" | "debrief" } = {},
): { sent: boolean; served: Served; uncharged: number } {
  assertEquals(on.status, off.status, `${where}：狀態碼`);
  assertEquals(on.calls, off.calls, `${where}：叫模型的次數`);
  assertEquals(
    on.rpc.map((c: Json) => c.fn),
    off.rpc.map((c: Json) => c.fn),
    `${where}：RPC 的順序`,
  );
  let uncharged = 0;
  on.rpc.forEach((call: Json, i: number) => {
    const mine = call.params, base = off.rpc[i].params;
    if (JSON.stringify(mine) === JSON.stringify(base)) return;
    assert(PAID_FNS.includes(call.fn), `${where}：${call.fn} 的參數不同`);
    assertEquals(
      [mine.p_charge_quota, base.p_charge_quota],
      [false, true],
      `${where}：${call.fn} 只准從扣變成不扣`,
    );
    assertEquals(
      JSON.stringify({ ...mine, p_charge_quota: true }),
      JSON.stringify(base),
      `${where}：${call.fn} 其餘參數（含 p_result）`,
    );
    uncharged++;
  });
  let served: Served = "same";
  const a = on.json, b = off.json;
  // 沒送 `acceptsGuidanceOnlyHint: true` 的提示請求（＝所有現有 App）：嚴格相同——回應逐位元組、
  // 每一筆 RPC 的每一個參數。（狀態碼、發數、RPC 順序上面已經比過。）
  // 拆解卡（不分新舊請求）也一樣：PR 8 重做最終版拆解卡不過濾。
  if (o.kind === "debrief" || o.accepts !== true) {
    // （回應本文就是這個 JSON 的序列化，欄位順序照原樣，所以這等於逐位元組比。）
    assertEquals(
      JSON.stringify(a),
      JSON.stringify(b),
      `${where}：舊請求的回應要跟關著逐位元組相同`,
    );
    assertEquals(
      JSON.stringify(on.rpc),
      JSON.stringify(off.rpc),
      `${where}：舊請求的每一筆 RPC`,
    );
    assertEquals(uncharged, 0, where);
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    const differing = [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
    assert(
      Array.isArray(b.replies) && b.replies.length > 0,
      `${where}：關著沒有可貼句時開著不該不同`,
    );
    assert(Array.isArray(a.replies), where);
    assert(fewerSentences(a.coaching, b.coaching), `${where}：講評`);
    if (a.replies.length === 0) {
      served = "guidance";
      assertEquals(o.accepts, true, `${where}：沒送新欄位卻拿到空的可貼句`);
      assertEquals(a.noPasteableKind, "guidance", where);
      assert(
        Object.values(HOLD_GUIDANCE).includes(a.noPasteableReason),
        where,
      );
      for (const key of differing) {
        assert(
          [
            "replies",
            "coaching",
            "noPasteableReason",
            "noPasteableKind",
            ...(uncharged > 0 ? USAGE_KEYS : []),
          ].includes(key),
          `${where}：${key} 不該變`,
        );
      }
      if (uncharged > 0) {
        assert(a.costDeducted <= b.costDeducted, where);
        assert(a.monthlyRemaining >= b.monthlyRemaining, where);
        assert(a.dailyRemaining >= b.dailyRemaining, where);
      }
    } else {
      served = "fewer";
      const left = b.replies.map((r: Json) => JSON.stringify(r));
      let at = -1;
      for (const reply of a.replies) {
        const found = left.indexOf(JSON.stringify(reply), at + 1);
        assert(found > at, `${where}：多了一張關著沒有的卡`);
        at = found;
      }
      assertEquals(Object.keys(a), Object.keys(b), `${where}：不多任何欄位`);
      for (const key of differing) {
        assert(["replies", "coaching"].includes(key), `${where}：${key}`);
      }
    }
  }
  for (const field of ["inviteChecked"]) assert(!(field in a), where + field);
  // 不變量（主審第 1 輪 P1）：沒送新欄位的請求，只要被扣點，回應裡就至少有一張有可見內容的
  // 卡——除非關著也沒有。
  if (o.kind !== "debrief" && o.accepts !== true) {
    const charged = on.rpc.some((call: Json) =>
      PAID_FNS.includes(call.fn) && call.params.p_charge_quota === true
    );
    if (charged && visibleCards(b).length > 0) {
      assert(visibleCards(a).length > 0, `${where}：扣了點卻沒有看得見的卡`);
    }
  }
  if (served !== "guidance") {
    assert(!("noPasteableKind" in a), `${where}：多了 noPasteableKind`);
    assertEquals(uncharged, 0, `${where}：不是只給一句方向卻少扣`);
  }
  const logs = (lines: string[]) =>
    withoutPromptChars(lines).map((line) =>
      uncharged > 0
        ? line.replace(/"costDeducted":\d/gu, '"costDeducted":0')
        : line
    );
  assertEquals(logs(on.lines), logs(off.lines), `${where}：log`);
  return {
    sent: JSON.stringify(on.sent) !== JSON.stringify(off.sent),
    served,
    uncharged,
  };
}
/** 記帳那三支在這一次請求裡扣不扣聊天額度（照呼叫順序）。 */
const charges = (r: { rpcCalls: Json[] }) =>
  r.rpcCalls.filter((c) => PAID_FNS.includes(c.fn)).map((c) =>
    c.params.p_charge_quota as boolean
  );

// ── 開著：送給模型的字變；組回應那一刻拿掉在約的卡與句子 ──
/** 五種請求：新版、只收得下空提示、舊版、兩種壞值（都當沒送）。 */
const APPS: [string, Json][] = [
  ["新版", NEW_APP],
  ["只收得下空提示", MID_APP],
  ["舊版", OLD_APP],
  ["壞值字串", {
    acceptsGuidanceOnlyHint: "true",
    acceptsNoPasteableHint: true,
  }],
  ["壞值 1", { acceptsGuidanceOnlyHint: 1 }],
];
const accepts = (app: Json) => app.acceptsGuidanceOnlyHint === true;
/** 會記帳（扣聊天額度）的那幾條路：只給一句方向時，這幾條路改成不扣。 */
const CHARGING_PATHS = [
  "現寫（沒有請求編號）",
  "現寫（有請求編號）",
  "領走預先準備的",
  "搶寫入權時才發現有預先準備的",
];

Deno.test("提示七條路 × 新手與 Game × 存檔的三種狀態 × 模型寫的五種（都能用、有一張在約、全部在約、說她嘴硬、只有講評在約）× 五種請求：開著跟關著只差允許的那幾樣——每一筆 RPC（含存檔）相同、叫模型的次數相同、狀態碼相同；她不談邀約時在約與說她嘴硬的那一張拿掉、講評那一句拿掉；全部在約時新版請求拿到一句方向且那一顆不扣聊天額度，其餘四種請求整份照給、照扣", async () => {
  let compared = 0, oldCells = 0, oldDiffers = 0;
  const seenKinds: Record<string, number> = {};
  for (const mode of MODES) {
    for (const [path, callsModel, shape] of HINT_PATHS) {
      for (const [written, warmUp, steady, more] of DRAFTS) {
        for (const hold of STATES) {
          for (const [appName, app] of APPS) {
            const where = `${mode} ${path} ${written} ${hold} ${appName}`;
            const coaching = COACHING[mode] + (more ?? "");
            const { body, more: fake } = shape(
              [warmUp, steady],
              mode,
              coaching,
            );
            const ask = (env: Record<string, string>) =>
              hint({
                mode,
                hold,
                env: { ...env, ...PREFETCH },
                body: { ...app, ...body },
                drafts: many(draft(mode, warmUp, steady, coaching)),
                more: fake,
              });
            const on = await ask(ON), off = await ask(AGENCY);
            assertEquals(off.status, 200, where + off.body);
            const got = sameExceptServed(seen(on), seen(off), where, {
              accepts: accepts(app),
            });
            assertEquals(got.sent, callsModel, `${where}：送給模型的字`);
            assertEquals(on.calls > 0, callsModel, where);
            // 這一格該是哪一種。
            const held = hold !== "not_now" && path !== "預先寫的那一發";
            // 沒送新欄位的請求（四種）一律跟關著相同；送了的才過濾。
            const want: Served =
              !held || written === "兩張都能用" || !accepts(app)
                ? "same"
                : written === "全部在約"
                ? "guidance"
                : "fewer";
            if (!accepts(app)) {
              oldCells++;
              if (on.body !== off.body) oldDiffers++;
            }
            assertEquals(got.served, want, where);
            assertEquals(
              got.uncharged,
              want === "guidance" && CHARGING_PATHS.includes(path) ? 1 : 0,
              `${where}：少扣的筆數`,
            );
            if (want === "fewer") {
              assertEquals(
                on.texts,
                written === "只有講評在約" ? [warmUp, steady] : [FINE],
                where,
              );
              assertEquals(on.json.coaching, COACHING[mode], where);
            }
            if (want === "guidance") {
              assertEquals(on.texts, [], where);
              assertEquals(
                on.json.noPasteableReason,
                HOLD_GUIDANCE[hold],
                where,
              );
              assertEquals(off.texts, [warmUp, steady], where);
            }
            // 沒送新欄位（含壞值）的請求：可貼句絕不是空的。
            if (!accepts(app) && path !== "預先寫的那一發") {
              assert(on.texts.length > 0, where);
            }
            seenKinds[want] = (seenKinds[want] ?? 0) + 1;
            compared++;
          }
        }
      }
    }
  }
  // 新手與 Game × 7 條路 × 5 種回答 × 存檔的三種狀態 × 五種請求。
  assertEquals(compared, 2 * 7 * 5 * 3 * 5);
  // 她不談邀約（2 種）× 6 條會回提示的路 × 新手與 Game ＝ 24 組；每組只有新版請求會變：全部
  // 在約 1 格是一句方向，有一張在約／說她嘴硬／只有講評在約 3 格是少了卡或句。
  assertEquals(seenKinds.guidance, 24);
  assertEquals(seenKinds.fewer, 24 * 3);
  assertEquals(seenKinds.same, compared - 24 * 4);
  // 沒送新欄位的四種請求：840 格，回應跟關著不同的 0 格。
  assertEquals([oldCells, oldDiffers], [2 * 7 * 5 * 3 * 4, 0]);
  console.log(
    `PR 8 B 組：${compared} 格；新版請求 一句方向 ${seenKinds.guidance}、少卡或少句 ${seenKinds.fewer}；` +
      `沒送新欄位的 ${oldCells} 格跟關著不同的 ${oldDiffers} 格`,
  );
});

/** 拆解卡的四條路：現寫（有沒有請求編號）、進來就重播、搶寫入權時才發現已經有了。 */
const DEBRIEF_PATHS: [
  string,
  boolean,
  (stored: Json) => Partial<SideOptions>,
][] = [
  ["現寫（沒有請求編號）", true, () => ({})],
  ["現寫（有請求編號）", true, () => ({ body: { requestId: "debrief-1" } })],
  ["進來就重播", false, (stored) => ({
    body: { requestId: "debrief-1" },
    ledgerMore: {
      debrief_count: 1,
      debrief_request_ledger: {
        "debrief-1": {
          result: stored,
          started_at: null,
          generation_token: null,
          counted: true,
        },
      },
    },
  })],
  ["搶寫入權時才發現已經有了", false, (stored) => ({
    body: { requestId: "debrief-2" },
    more: {
      rpc: {
        claim_practice_debrief: [{
          data: {
            current_debrief_count: 1,
            replay: true,
            in_flight: false,
            stored_result: stored,
          },
        }],
      },
    },
  })],
];
/** 寫進存檔的那一張（關著現寫時記下的）。 */
async function storedDebrief(o: SideOptions): Promise<Json> {
  const written = await debrief({
    ...o,
    env: AGENCY,
    body: { requestId: "debrief-1" },
  });
  assertEquals(written.status, 200, written.body);
  return written.rpcCalls.find((c) => c.fn === "record_practice_debrief")!
    .params.p_result;
}
const NEXT_MOVE = "先接她想先聊聊的感受，問她週末都怎麼過，等她放鬆再說。";
const WATCHOUT = "她說「也太快了吧 先聊聊」，代表她想先多聊一點，要先接住。";
const DIRECTION = "先接她想先聊聊的感受，等她放鬆再說。";
/** 模型寫的五種拆解卡（最後一種是最終審查的案例：過濾過的話某一格會只剩 U+0085）。 */
const CARDS = (game: boolean): [string, Json][] => [
  ["沒在約", {}],
  ["建議句在約", { suggestedLine: INVITING }],
  ["每一格整段都在教他約", {
    watchouts: ["她說「也太快了吧 先聊聊」，下次直接約她週六下午喝咖啡。"],
    nextInviteMove: "下次直接約她週六見面。過兩天再約她一次。",
  }],
  ["講評裡夾著教他約、激她的句子", {
    watchouts: [`${WATCHOUT}你再激她一下。`],
    nextInviteMove: `${NEXT_MOVE}過兩天再約她一次。`,
    ...(game
      ? { gameBreakdown: { inviteDirection: `${DIRECTION}下次再約她。` } }
      : {}),
  }],
  ["教他約的句子前面只有一個 U+0085", {
    nextInviteMove: `${NEXT_MOVE}\u0085下次再約她。`,
    ...(game
      ? {
        gameBreakdown: {
          nextFirstLine: "嗯嗯\u0085下次直接約她。",
          inviteDirection: "先聊\u0085過兩天再約她一次。",
        },
      }
      : {}),
  }],
];

Deno.test("拆解卡四條路 × 請求與帳本九種模式組合 × 存檔的三種狀態 × 模型寫的五種（含教他約、激她、只隔一個 U+0085）：拆解卡不過濾——開著跟關著狀態碼、發數、每一筆 RPC（含落帳的那一張）、回應逐位元組相同，只有送給模型的指令不同", async () => {
  let compared = 0, differs = 0;
  for (const requested of ALL_MODES) {
    for (const ledgerMode of ALL_MODES) {
      const game = ledgerMode === "game";
      for (const [written, o] of CARDS(game)) {
        const drafts = many(debriefDraft(game, o));
        for (const hold of STATES) {
          const base: SideOptions = {
            mode: requested,
            ledgerMode,
            hold,
            drafts,
          };
          const stored = await storedDebrief(base);
          for (const [path, callsModel, shape] of DEBRIEF_PATHS) {
            const where =
              `請求 ${requested}／帳本 ${ledgerMode} ${written} ${hold} ${path}`;
            const ask = (env: Record<string, string>) =>
              debrief({ ...base, env, ...shape(stored) });
            const on = await ask(ON), off = await ask(AGENCY);
            assertEquals(
              [off.status, off.calls],
              [200, callsModel ? 1 : 0],
              where + off.body,
            );
            const got = sameExceptServed(seen(on), seen(off), where, {
              kind: "debrief",
            });
            assertEquals(
              got.sent,
              callsModel && ledgerMode !== "standard",
              where,
            );
            // 拆解卡不過濾：每一格的回應跟關著一樣（上面已經嚴格比過），教他約的句子原樣在。
            assertEquals(got.served, "same", where);
            assertEquals(
              JSON.stringify(on.card),
              JSON.stringify(off.card),
              where,
            );
            if (JSON.stringify(on.json) !== JSON.stringify(off.json)) differs++;
            // 三支開關全開也一樣（對只開計分）。
            const all = { ...ON, ...SCORING, PRACTICE_PROBE_REMINDER: "true" };
            const both = sameExceptServed(
              seen(await ask(all)),
              seen(await ask({ ...AGENCY, ...SCORING })),
              where,
              { kind: "debrief" },
            );
            assertEquals(both.served, got.served, where);
            compared++;
          }
        }
      }
    }
  }
  assertEquals(compared, 9 * 5 * 3 * 4);
  // 拆解卡回應跟關著不同的格子：0。
  assertEquals(differs, 0);
  console.log(
    `PR 8 B 組拆解卡：${compared} 格，回應跟關著不同的 ${differs} 格`,
  );
});

Deno.test("開關：回應沒設／off／亂填、agency 沒開或只觀察、test 但不是測試帳號——提示與拆解卡送給模型的字跟沒設一樣；agency on＋true、或測試帳號＋test 才換指令；一般模式的提示照舊 403", async () => {
  for (const mode of MODES) {
    const drafts = many(draft(mode, FINE, FINE_2));
    const cards = many(debriefDraft(mode === "game"));
    const both = async (env: Record<string, string>, email?: string) => [
      (await hint({ mode, env, drafts, email })).sent,
      (await debrief({ mode, env, drafts: cards, email })).sent,
    ];
    const base = await both(AGENCY);
    for (
      const env of [
        { ...AGENCY, PRACTICE_HEAT_RESPONSE: "off" },
        { ...AGENCY, PRACTICE_HEAT_RESPONSE: "亂填" },
        { ...AGENCY, PRACTICE_HEAT_RESPONSE: "TRUE" },
        { ...AGENCY, PRACTICE_HEAT_RESPONSE: "" },
        { ...AGENCY, PRACTICE_HEAT_RESPONSE: "test" },
        { ...AGENCY, PRACTICE_PROBE_REMINDER: "true" },
      ]
    ) assertEquals(await both(env), base, `${mode} ${JSON.stringify(env)}`);
    // 只開計分：指令照計分那一刀的，跟「計分＋回應關」一樣。
    assertEquals(
      await both({ ...AGENCY, ...SCORING, PRACTICE_HEAT_RESPONSE: "off" }),
      await both({ ...AGENCY, ...SCORING }),
      mode,
    );
    // agency 沒開、只觀察：回應設成 true 也不生效。
    assertEquals(await both(RESPONSE), await both({}), mode);
    const shadow = { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "shadow" };
    assertEquals(await both({ ...shadow, ...RESPONSE }), await both(shadow));
    // 生效的兩種。
    const on = await both(ON);
    assertNotEquals(on[0], base[0], mode);
    assertNotEquals(on[1], base[1], mode);
    const tester = await both(
      { ...AGENCY, PRACTICE_HEAT_RESPONSE: "test" },
      TEST_EMAILS[0],
    );
    const testerBase = await both(AGENCY, TEST_EMAILS[0]);
    assertNotEquals(tester[0], testerBase[0], mode);
    assertNotEquals(tester[1], testerBase[1], mode);
  }
  const standard = await hint({
    mode: "standard",
    env: ON,
    drafts: many(draft("standard", FINE, FINE_2)),
  });
  assertEquals([standard.status, standard.calls], [403, 0]);
});

// ── 指令內容 ──
Deno.test("她不談邀約（還在意、明確拒絕過）× 新手與 Game：提示的指令寫明這輪不約的那一句；拆解卡的指令多「下次要不要約看這裡」那一行；她沒有不談邀約時不多這幾句；關著時一句都沒有", async () => {
  for (const mode of MODES) {
    const game = mode === "game";
    const line = game ? GAME_INVITE_HOLD_COACHING : INVITE_HOLD_COACHING;
    const next = (hold: StoredInviteHold) =>
      `下次第一句與建議句要不要約，看這裡：${DEBRIEF_HOLD_NEXT[hold]}`;
    const ask = async (hold: StoredInviteHold | null, env = ON) => ({
      hint: (await hint({
        mode,
        hold,
        env,
        // 她沒有不談邀約的那一格：對話也不是他剛約。
        ...(hold === null ? { turns: TALKED } : {}),
        drafts: many(draft(mode, FINE, FINE_2)),
      })).sent[0] ?? "",
      debrief: (await debrief({
        mode,
        hold,
        env,
        ...(hold === null ? { turns: TALKED } : {}),
        drafts: many(debriefDraft(game)),
      })).sent[0] ?? "",
    });
    for (const hold of HOLDS) {
      const where = `${mode} ${hold}`;
      const on = await ask(hold), off = await ask(hold, AGENCY);
      // （新手她還在意時，那一句在「目前階段」與「邀約」兩段各寫一次。）
      assert(count(on.hint, quoted(line[hold])) >= 1, where);
      assertEquals(count(on.debrief, quoted(next(hold))), 1, where);
      if (game) {
        assert(!on.hint.includes("本輪階梯位置："), where);
        assert(off.hint.includes("本輪階梯位置："), where);
      }
      for (const other of HOLDS) {
        assert(!off.hint.includes(quoted(line[other])), where);
        assert(!off.debrief.includes(quoted(next(other))), where);
        if (other !== hold) {
          assert(!on.hint.includes(quoted(line[other])), where);
          assert(!on.debrief.includes(quoted(next(other))), where);
        }
      }
    }
    const free = await ask(null);
    for (const hold of HOLDS) {
      assert(!free.hint.includes(quoted(line[hold])), mode);
      assert(!free.debrief.includes(quoted(next(hold))), mode);
    }
    // 拆解卡那一行還在，寫的是照原本的方向。
    assert(
      free.debrief.includes(
        game ? "照 speedInviteDirection 的方向。" : "照上面的邀約成熟度。",
      ),
      mode,
    );
  }
});

Deno.test("換掉的說法：開著時提示與拆解卡（Game 一句）指令裡出現的舊句各換成新的那一句、剛好一次，舊句不見；關著、帳本是一般模式的拆解卡照舊", async () => {
  for (const mode of MODES) {
    const game = mode === "game";
    const ask = async (env: Record<string, string>) => ({
      hint: (await hint({ mode, env, drafts: many(draft(mode, FINE, FINE_2)) }))
        .sent[0],
      debrief: (await debrief({
        mode,
        env,
        drafts: many(debriefDraft(game)),
      })).sent[0],
    });
    const on = await ask(ON), off = await ask(AGENCY);
    let hit = 0;
    for (const [from, to] of PROBE_HINT_REWRITES) {
      if (!off.hint.includes(quoted(from))) continue;
      hit++;
      assertEquals(count(on.hint, quoted(to)), 1, `${mode} ${to}`);
      assert(!on.hint.includes(quoted(from)), `${mode} ${from}`);
      assert(!off.hint.includes(quoted(to)), `${mode} ${to}`);
    }
    // 這段對話的指令裡出現幾句就換幾句（每一句各自命中一次的完整對照在
    // `heat_coach_test.ts`）。
    assert(hit >= 1, mode);
    for (const [from, to] of PROBE_DEBRIEF_REWRITES) {
      if (!game) {
        assert(!off.debrief.includes(quoted(from)), mode);
        continue;
      }
      assertEquals(count(on.debrief, quoted(to)), 1, mode);
      assert(!on.debrief.includes(quoted(from)), mode);
      assert(off.debrief.includes(quoted(from)), mode);
    }
  }
  // 帳本是一般模式：請求填 Game，拆解卡的指令也不換。
  const ask = (env: Record<string, string>) =>
    debrief({
      mode: "game",
      ledgerMode: "standard",
      env,
      drafts: many(debriefDraft(false)),
    });
  assertEquals((await ask(ON)).sent, (await ask(AGENCY)).sent);
});

Deno.test("她談不談邀約只讀這位角色自己存檔裡記著的（還在意、心情、這一場明確拒絕、以後不要約）：那一列是別位角色的、沒有那一列、讀不到——指令跟她沒有不談邀約時一模一樣；上一場的拒絕不帶過來；逐字稿與她最後一則一律不看", async () => {
  for (const mode of MODES) {
    const game = mode === "game";
    const line = game ? GAME_INVITE_HOLD_COACHING : INVITE_HOLD_COACHING;
    const held = (text: string) =>
      HOLDS.filter((hold) => text.includes(quoted(line[hold])));
    const heldCard = (text: string) =>
      HOLDS.filter((hold) => text.includes(quoted(DEBRIEF_HOLD_NEXT[hold])));
    const ask = async (o: Partial<SideOptions>) => ({
      hint: (await hint({
        mode,
        env: ON,
        drafts: many(draft(mode, FINE, FINE_2)),
        ...o,
      })).sent[0],
      debrief: (await debrief({
        mode,
        env: ON,
        drafts: many(debriefDraft(game)),
        ...o,
      })).sent[0],
    });
    const expectHold = async (
      name: string,
      o: Partial<SideOptions>,
      want: StoredInviteHold[],
    ) => {
      const r = await ask(o);
      assertEquals(held(r.hint), want, `${mode} ${name}（提示）`);
      assertEquals(heldCard(r.debrief), want, `${mode} ${name}（拆解卡）`);
      return r;
    };
    const row = (facts: Json, more: Json = {}) => ({
      profile_id: GIRL[mode],
      practice_mode: mode,
      temperature_score: 90,
      familiarity_score: 80,
      recent_facts: facts,
      ...more,
    });
    // 這位角色自己的存檔：三種各自讀到。
    for (const hold of HOLDS) await expectHold(hold, { hold }, [hold]);
    // 沒有那一列：當作沒有，她畫面上那句「先聊聊」也不看。
    const none = await expectHold("沒有那一列", { thread: null }, []);
    // 那一列是別位角色的（存檔裡記著明確拒絕、還在意）：一樣當作沒有，指令跟沒有那一列
    // 時一模一樣。
    const other = await expectHold("別位角色的那一列", {
      thread: {
        ...row(factsFor({ ...styleFor("declined"), repairing: true })),
        profile_id: mode === "game" ? "practice_girl_005" : "practice_girl_002",
        partner_state: { mood: "annoyed" },
      },
    }, []);
    assertEquals(other.debrief, none.debrief, mode);
    // 讀不到那一列。
    await expectHold("讀不到", {
      more: { threadError: { message: "boom" } },
    }, []);
    // 上一場的明確拒絕不帶過來（這一場他也沒有剛約）。
    await expectHold("上一場的拒絕", {
      turns: TALKED,
      facts: factsFor({
        ...styleFor(null, TALKED),
        priorDecline: true,
        declinedIn: heatSessionKey("last-session"),
      }),
    }, []);
    // 「他剛約、她先保留」存檔沒記：就算那一列是他這一則判完之後寫的，也不去讀她最後一則。
    await expectHold("他剛約、她先保留（不讀對話）", { hold: null }, []);
    await expectHold("同上", { hold: "not_now" }, []);
    await expectHold("那一輪存檔沒寫成（沒有指紋）", {
      facts: factsFor({ version: 1, priorDecline: false, recentActs: [] }),
    }, []);
    await expectHold("被較舊的請求蓋掉（指紋是別一則的）", {
      facts: factsFor({
        ...styleFor(null),
        heatBefore: {
          at: heatTurnKeys(TALKED).now,
          session: SESSION,
          stage: "building_familiarity",
          repairing: false,
        },
      }),
    }, []);
    await expectHold("別一場寫的", {
      facts: factsFor({
        ...styleFor(null),
        heatBefore: {
          at: heatTurnKeys(ASKED).now,
          session: heatSessionKey("other-session"),
          stage: "building_familiarity",
          repairing: false,
        },
      }),
    }, []);
    // 存檔是壞的：當作沒有，不丟例外。
    await expectHold("壞值", { facts: factsFor(null, { replyStyle: 7 }) }, []);
  }
});

Deno.test("log 只差指令字數那一格（promptChars）：提示與拆解卡開著時，其餘每一格跟關著逐字相同、指令字數真的不同；沒打問號的問句（「跑多久」）在這兩條路照基準的判法，開著不變", async () => {
  const asked: PracticeTurn[] = [
    { role: "user", text: "嗨" },
    { role: "ai", text: "我最近都在跑步" },
    { role: "user", text: "跑多久" },
    { role: "ai", text: "大概半小時吧" },
  ];
  const charsOf = (lines: string[]) =>
    lines.flatMap((l) =>
      [...l.matchAll(/"promptChars":(\d+)/gu)].map((m) => Number(m[1]))
    );
  const kindOf = (lines: string[]) =>
    lines.map((l) => /"coachingKind":"(\w+)"/u.exec(l)?.[1]).find(Boolean);
  const repairsOf = (lines: string[]) =>
    lines.map((l) => /"repairTurnCount":(\d+)/u.exec(l)?.[1]).find(Boolean);
  for (const mode of MODES) {
    for (const turns of [ASKED, asked]) {
      const where = `${mode} ${turns[0].text}`;
      const h = (env: Record<string, string>) =>
        hint({
          mode,
          turns,
          hold: "declined",
          env,
          drafts: many(validHintJson()),
        });
      const d = (env: Record<string, string>) =>
        debrief({
          mode,
          turns,
          hold: "declined",
          env,
          drafts: many(validDebriefJson()),
        });
      for (
        const [on, off] of [[await h(ON), await h(AGENCY)], [
          await d(ON),
          await d(AGENCY),
        ]]
      ) {
        // 其餘每一格逐字相同。
        assertEquals(
          withoutPromptChars(faces(on).lines),
          withoutPromptChars(faces(off).lines),
          where,
        );
        // 那一格真的不同（指令換了）；有幾筆 log 記它，開著關著一樣多。
        assertEquals(
          charsOf(on.lines).length,
          charsOf(off.lines).length,
          where,
        );
        assert(charsOf(on.lines).length > 0, where);
        assertNotEquals(charsOf(on.lines), charsOf(off.lines), where);
        assertEquals(kindOf(on.lines), kindOf(off.lines), where);
        assertEquals(repairsOf(on.lines), repairsOf(off.lines), where);
      }
    }
    // 「跑多久」沒打問號：這兩條路照基準，當成還沒回她（開著也一樣）。
    const on = await hint({
      mode,
      turns: asked,
      hold: null,
      env: ON,
      drafts: many(validHintJson()),
    });
    assertEquals(kindOf(on.lines), "answer_her_question", mode);
  }
});

// ── 五輪主審抓到的案例（回歸）──
/** 現寫（或預先寫）一份全部在約的提示，回傳寫進存檔的那一份（她明確拒絕過）。 */
async function writtenHint(
  mode: Mode,
  env: Record<string, string>,
  app: Json,
  state: "settled" | "prefetched",
): Promise<Json> {
  const r = await hint({
    mode,
    hold: "declined",
    env: { ...env, ...PREFETCH },
    body: { ...app, requestId: "press-1", prefetch: state === "prefetched" },
    drafts: many(draft(mode, INVITING, INVITING_2)),
  });
  assertEquals(r.status, 200, r.body);
  return r.rpcCalls.find((c) => c.fn === "record_practice_hint")!.params
    .p_result;
}
/** 拿存著的那一份（已結算的重播，或領走預先準備的）。 */
const takeHint = (
  mode: Mode,
  env: Record<string, string>,
  app: Json,
  result: Json,
  state: "settled" | "prefetched",
) =>
  hint({
    mode,
    hold: "declined",
    env: { ...env, ...PREFETCH },
    body: { ...app, requestId: "press-1", prefetch: false },
    drafts: [],
    more: rowOf(result, state),
  });
const STORE_STATES = ["settled", "prefetched"] as const;

Deno.test("主審完整版第 1 輪・新版存、舊版拿 16 格（兩種舊版請求 × 新手與 Game × 開關兩態 × 已結算與預取）：她明確拒絕過、兩張都在約——開著時新版請求寫進存檔的那一份跟關著逐位元組相同（兩張都在、沒有新欄位）；舊版請求拿到兩句、沒有新欄位，每一面跟基準一樣，預取的照扣一點", async () => {
  let cells = 0;
  for (const mode of MODES) {
    for (const state of STORE_STATES) {
      const kept = await writtenHint(mode, ON, NEW_APP, state);
      const base = await writtenHint(mode, AGENCY, NEW_APP, state);
      assertEquals(JSON.stringify(kept), JSON.stringify(base), mode + state);
      assertEquals(kept.replies.length, 2);
      for (const field of ["noPasteableKind", "inviteChecked"]) {
        assert(!(field in kept), field);
      }
      for (const app of [MID_APP, OLD_APP]) {
        for (const env of [ON, AGENCY]) {
          const where = `${mode} ${state} ${JSON.stringify(app)}`;
          const got = await takeHint(mode, env, app, kept, state);
          const want = await takeHint(mode, AGENCY, app, base, state);
          assertEquals(got.status, 200, where);
          assertEquals(got.texts, [INVITING, INVITING_2], where);
          for (const field of ["noPasteableKind", "inviteChecked"]) {
            assert(!(field in got.json), where + field);
          }
          assertEquals(sameAfterModel(seen(got), seen(want), where), false);
          assertEquals(charges(got), state === "prefetched" ? [true] : []);
          cells++;
        }
      }
    }
  }
  assertEquals(cells, 16);
});

Deno.test("主審完整版・跨版本 24 組（寫的人：新版／只收得下空提示／舊版 × 拿的人：新版／舊版 × 已結算與預取 × 新手與 Game）、開著存關著拿 12 組、關著存開著拿 12 組、新版→舊版→新版依序拿 16 組：存檔永遠是原稿；新版請求拿到一句方向（預取的那一顆不扣聊天額度），舊版請求拿到兩句（預取的照扣）；沒有任何一組多扣；關著拿的每一面跟基準一樣", async () => {
  const WRITERS = [NEW_APP, MID_APP, OLD_APP];
  let cross = 0, onThenOff = 0, offThenOn = 0, inTurn = 0;
  for (const mode of MODES) {
    for (const state of STORE_STATES) {
      for (const writer of WRITERS) {
        const stored = await writtenHint(mode, ON, writer, state);
        const base = await writtenHint(mode, AGENCY, writer, state);
        assertEquals(JSON.stringify(stored), JSON.stringify(base));
        const where = `${mode} ${state} 寫 ${JSON.stringify(writer)}`;
        // 跨版本：開著寫、開著拿。
        for (const reader of [NEW_APP, OLD_APP]) {
          const got = await takeHint(mode, ON, reader, stored, state);
          const want = await takeHint(mode, AGENCY, reader, base, state);
          const cmp = sameExceptServed(seen(got), seen(want), where, {
            accepts: accepts(reader),
          });
          if (accepts(reader)) {
            assertEquals(cmp.served, "guidance", where);
            assertEquals(got.texts, [], where);
            assertEquals(got.json.noPasteableReason, HOLD_GUIDANCE.declined);
            assertEquals(charges(got), state === "prefetched" ? [false] : []);
          } else {
            assertEquals(cmp.served, "same", where);
            assertEquals(got.texts, [INVITING, INVITING_2], where);
            assertEquals(charges(got), state === "prefetched" ? [true] : []);
          }
          cross++;
        }
        // 開著存、關著拿：跟基準（關著存、關著拿）每一面一樣。
        const off = await takeHint(mode, AGENCY, writer, stored, state);
        const offBase = await takeHint(mode, AGENCY, writer, base, state);
        assertEquals(sameAfterModel(seen(off), seen(offBase), where), false);
        assertEquals(off.texts, [INVITING, INVITING_2], where);
        onThenOff++;
        // 關著存、開著拿。
        const on = await takeHint(mode, ON, writer, base, state);
        const cmp = sameExceptServed(seen(on), seen(offBase), where, {
          accepts: accepts(writer),
        });
        assertEquals(cmp.served, accepts(writer) ? "guidance" : "same", where);
        offThenOn++;
      }
      // 同一份存檔：新版拿、舊版拿、新版再拿。存檔一個字都不變。
      for (const env of [ON, AGENCY]) {
        for (const old of [MID_APP, OLD_APP]) {
          const where = `${mode} ${state} 依序拿 ${JSON.stringify(old)}`;
          const stored = await writtenHint(mode, env, NEW_APP, state);
          const frozen = JSON.stringify(stored);
          const first = await takeHint(mode, env, NEW_APP, stored, state);
          const second = await takeHint(mode, env, old, stored, state);
          const third = await takeHint(mode, env, NEW_APP, stored, state);
          assertEquals(JSON.stringify(stored), frozen, where);
          assertEquals(second.texts, [INVITING, INVITING_2], where);
          assert(!("noPasteableKind" in second.json), where);
          assertEquals(
            sameAfterModel(
              seen(second),
              seen(await takeHint(mode, AGENCY, old, stored, state)),
              where,
            ),
            false,
          );
          assertEquals(first.body, third.body, where);
          assertEquals(first.texts, env === ON ? [] : [INVITING, INVITING_2]);
          assertEquals(
            first.json.noPasteableKind,
            env === ON ? "guidance" : undefined,
          );
          inTurn++;
        }
      }
    }
  }
  assertEquals([cross, onThenOff, offThenOn, inTurn], [24, 12, 12, 16]);
});

Deno.test("主審第 1 輪・拆解卡 27 格（careStyle、subtextContract、「你對他好奇的時候」× 九種模式組合）：兩發摘要都含這些字樣，開著跟關著一樣一發 200、照送", async () => {
  let cells = 0;
  for (const leak of ["careStyle", "subtextContract", "你對他好奇的時候"]) {
    for (const requested of ALL_MODES) {
      for (const ledgerMode of ALL_MODES) {
        const where = `${leak} 請求 ${requested}／帳本 ${ledgerMode}`;
        const ask = (env: Record<string, string>) =>
          debrief({
            mode: requested,
            ledgerMode,
            env,
            drafts: many(debriefDraft(ledgerMode === "game", {
              summary:
                `你約她週六下午喝咖啡，她在${leak}回「也太快了吧 先聊聊」。`,
            })),
          });
        const on = await ask({
            ...ON,
            ...SCORING,
            PRACTICE_PROBE_REMINDER: "true",
          }),
          off = await ask({ ...AGENCY, ...SCORING });
        assertEquals([on.status, on.calls], [200, 1], where + on.body);
        assert(on.body.includes(leak), where);
        sameAfterModel(seen(on), seen(off), where);
        cells++;
      }
    }
  }
  assertEquals(cells, 27);
});

Deno.test("主審完整版第 2 輪・64 格：第一發全部在約（或說她嘴硬），第二發回沒有根據的 noPasteableReason 或兩句旁白 × 新版與只收得下空提示的請求——開著跟關著叫模型的次數一樣、收下同一發、存進去的逐位元組相同；最舊版請求之後再拿（開關兩態 × 已結算與預取）拿到存著的那幾句、每一面跟基準一樣、預取的照扣", async () => {
  let cells = 0, firstKept = 0;
  for (const mode of MODES) {
    const seconds = [
      JSON.stringify({
        warmUp: "",
        steady: "",
        coaching: COACHING[mode],
        noPasteableReason: "她因為看到你跟前任約會，所以不想理你。",
      }),
      draft(mode, "（她看起來有點猶豫）", "（先等她回覆再說）"),
    ];
    for (const first of [[INVITING, INVITING_2], [TWISTING, TWISTING]]) {
      for (const second of seconds) {
        for (const app of [NEW_APP, MID_APP]) {
          const where = `${mode} ${first[0]} ${second.slice(0, 30)} ${
            JSON.stringify(app)
          }`;
          const ask = (env: Record<string, string>) =>
            hint({
              mode,
              hold: "declined",
              env: { ...env, ...PREFETCH },
              body: { ...app, requestId: "press-1", prefetch: false },
              drafts: [draft(mode, first[0], first[1]), ...many(second)],
            });
          const on = await ask(ON), off = await ask(AGENCY);
          assertEquals(off.status, 200, where + off.body);
          const cmp = sameExceptServed(seen(on), seen(off), where, {
            accepts: accepts(app),
          });
          // 基準收下哪一發是基準的事（開著發數一樣）。收下的那一份每一張都在約或說她嘴硬時：
          // 新版請求拿到一句方向、不扣；只收得下空提示的請求整份照給、照扣。
          const kept = off.texts;
          const allHeld = kept.length > 0 &&
            kept.every((text) =>
              [INVITING, INVITING_2, TWISTING].includes(text)
            );
          if (allHeld) {
            assertEquals(cmp.served, accepts(app) ? "guidance" : "same", where);
            assertEquals(charges(on), [!accepts(app)], where);
            firstKept++;
          }
          if (!accepts(app)) assertEquals(on.body, off.body, where);
          const result = on.rpcCalls.find((c) =>
            c.fn === "record_practice_hint"
          )!.params.p_result as Json;
          assertEquals(result.replies.map((r: Json) => r.text), kept, where);
          // 最舊版請求（收不下空提示）之後再拿：跟基準一樣，兩句都在。
          for (const env of [ON, AGENCY]) {
            for (const state of STORE_STATES) {
              const later = await takeHint(mode, env, OLD_APP, result, state);
              const base = await takeHint(mode, AGENCY, OLD_APP, result, state);
              assertEquals(later.status, 200, where);
              assertEquals(later.texts, kept, where);
              assertEquals(
                sameAfterModel(seen(later), seen(base), where),
                false,
              );
              assertEquals(
                charges(later),
                state === "prefetched" ? [true] : [],
                where,
              );
              cells++;
            }
          }
        }
      }
    }
  }
  assertEquals(cells, 64);
  assert(firstKept > 0, "沒有任何一格收下全部在約的那一發");
  console.log(
    `PR 8 第 2 輪 64 格：收下的那一份全部在約或說她嘴硬的有 ${firstKept}／16 組`,
  );
});

Deno.test("主審完整版第 2 輪・拆解卡 JSON 長度 4,000／4,001（建議句在約、下一步夾著一句教他約、revisedEvidenceQuote 補到剛好在上限前後），第二發一樣、出錯或空物件：她明確拒絕過——開著跟關著同一個狀態碼、同樣的發數與落帳、同樣的回應（教他約的那一句原樣在）", async () => {
  let cells = 0, served = 0;
  for (const mode of MODES) {
    const game = mode === "game";
    const sized = (length: number) => {
      const make = (pad: number) =>
        debriefDraft(game, {
          suggestedLine: INVITING,
          nextInviteMove: `${NEXT_MOVE}過兩天再約她一次。`,
          hintAssessment: {
            verdict: "preserved",
            revisedEvidenceQuote: "嗯".repeat(pad),
          },
        });
      const text = make(length - make(0).length);
      assertEquals(text.length, length);
      return text;
    };
    for (const length of [4000, 4001]) {
      const first = sized(length);
      for (
        const [name, rest] of [
          ["第二發一樣", many<string | Error>(first)],
          ["第二發出錯", many<string | Error>(new Error("529"))],
          ["第二發空物件", many<string | Error>("{}")],
        ] as const
      ) {
        const where = `${mode} ${length} ${name}`;
        const ask = (env: Record<string, string>) =>
          debrief({ mode, hold: "declined", env, drafts: [first, ...rest] });
        const on = await ask(ON), off = await ask(AGENCY);
        const cmp = sameExceptServed(seen(on), seen(off), where, {
          kind: "debrief",
        });
        if (off.status === 200) {
          assertEquals(cmp.served, "same", where);
          assertEquals(
            on.card.nextInviteMove,
            `${NEXT_MOVE}過兩天再約她一次。`,
            where,
          );
          assertEquals(on.card.suggestedLine, INVITING, where);
          served++;
        }
        cells++;
      }
    }
  }
  assertEquals(cells, 12);
  assert(served >= 6, `拿得到卡的只有 ${served} 格`);
});

Deno.test("主審第 2 輪・只開計分、她說「我不想講收入」、兩發都有一句追問收入：照計分那一刀（PR 3）原本的處理——存進去的是留下的那一張與換過的講評；再開回應也一樣，每一筆 RPC 相同", async () => {
  const turns: PracticeTurn[] = [
    { role: "user", text: "妳做什麼工作 薪水應該不錯吧" },
    { role: "ai", text: "我不想講收入" },
  ];
  const PRESSING = "那妳一個月大概賺多少？";
  const OK = "好 不聊這個，妳下班都怎麼放鬆？";
  for (const mode of MODES) {
    const coaching = mode === "game"
      ? "Game 心法：她說「我不想講收入」，現在還沒有邀約窗口。速約任務：先放下收入這題，因為先讓她放鬆，再看是否出現邀約窗口。"
      : "她說「我不想講收入」；先放下收入這題，聊她下班怎麼放鬆。";
    const ask = (env: Record<string, string>, app: Json) =>
      hint({
        mode,
        turns,
        hold: null,
        env: { ...env, ...PREFETCH },
        body: { ...app, requestId: "press-1", prefetch: false },
        drafts: many(draft(mode, PRESSING, OK, coaching)),
      });
    for (const app of [NEW_APP, MID_APP, OLD_APP]) {
      const where = `${mode} ${JSON.stringify(app)}`;
      const scoring = await ask({ ...AGENCY, ...SCORING }, app);
      assertEquals([scoring.status, scoring.calls], [200, 2], scoring.body);
      const stored = scoring.rpcCalls.find((c) =>
        c.fn === "record_practice_hint"
      )!.params.p_result as Json;
      assertEquals(stored.replies.map((r: Json) => r.text), [OK], where);
      assertEquals(stored.coaching, REFUSED_TOPIC_GUIDANCE, where);
      assertEquals(scoring.texts, [OK], where);
      // 再開回應：模型回來以後一模一樣（每一筆 RPC、存檔、回應、發數）。
      const both = await ask({ ...ON, ...SCORING }, app);
      sameAfterModel(seen(both), seen(scoring), where);
    }
  }
});

// ── 寫不出來、很長的字 ──
Deno.test("寫不出來（模型出錯、不是 JSON、空物件、缺欄位、型別錯）：提示與拆解卡開著跟關著一模一樣——狀態、回應、不落帳、寫入權有放掉、發數", async () => {
  for (const mode of MODES) {
    const failures: [string, (string | Error)[]][] = [
      ["模型出錯", many<string | Error>(new Error("upstream 529"))],
      ["不是 JSON", many("這不是 JSON")],
      ["空物件", many("{}")],
      ["缺欄位", many(JSON.stringify({ warmUp: FINE }))],
      [
        "型別錯",
        many(JSON.stringify({ warmUp: 5, steady: ["x"], coaching: {} })),
      ],
      ["陣列", many("[]")],
      ["null", many("null")],
    ];
    for (const [name, drafts] of failures) {
      for (const hold of [null, "declined"] as const) {
        const where = `${mode} ${name} ${hold}`;
        const h = (env: Record<string, string>) =>
          hint({ mode, hold, env, body: NEW_APP, drafts });
        const on = await h(ON), off = await h(AGENCY);
        sameAfterModel(seen(on), seen(off), where);
        assert(on.status >= 500, where);
        assertEquals(on.paid, [], where);
        assert(on.released >= 1, where);
        assertEquals(on.released, off.released, where);
        const d = (env: Record<string, string>) =>
          debrief({ mode, hold, env, drafts });
        const dOn = await d(ON), dOff = await d(AGENCY);
        sameAfterModel(seen(dOn), seen(dOff), where);
        assert(dOn.status >= 500, where);
        assert(!dOn.rpcs.includes("record_practice_debrief"), where);
      }
    }
  }
});

Deno.test("模型回很長、重複的字（單一個字 × 600、30 個哈、499 個☀＋甲）：提示與拆解卡開著跟關著結果一樣，也不會慢一截", async () => {
  const SHAPES = [
    "哈".repeat(600),
    "約".repeat(600),
    `${"哈".repeat(30)}${"嗯".repeat(570)}`,
    `${"☀".repeat(499)}甲`,
  ];
  for (const mode of MODES) {
    for (const text of SHAPES) {
      const where = `${mode} ${text.slice(0, 4)}`;
      const median = async (work: () => Promise<{ ms: number }>) => {
        const times: number[] = [];
        for (let i = 0; i < 5; i++) times.push((await work()).ms);
        return times.sort((x, y) => x - y)[2];
      };
      const h = (env: Record<string, string>) =>
        hint({ mode, env, drafts: many(draft(mode, text, text, text)) });
      sameAfterModel(seen(await h(ON)), seen(await h(AGENCY)), where);
      const d = (env: Record<string, string>) =>
        debrief({
          mode,
          env,
          drafts: many(
            debriefDraft(mode === "game", {
              summary: text,
              suggestedLine: text,
            }),
          ),
        });
      sameAfterModel(seen(await d(ON)), seen(await d(AGENCY)), where);
      const [hOn, hOff, dOn, dOff] = [
        await median(() => h(ON)),
        await median(() => h(AGENCY)),
        await median(() => d(ON)),
        await median(() => d(AGENCY)),
      ];
      // 門檻留給慢的 CI 機器；本機開著關著差不到幾毫秒。
      assert(hOn < hOff + 250, `${where} 提示 ${hOn} vs ${hOff}`);
      assert(dOn < dOff + 250, `${where} 拆解卡 ${dOn} vs ${dOff}`);
    }
  }
});

// ── 簡化版主審兩輪的 P1：期限邊界 ──
const COFFEE: PracticeTurn = { role: "user", text: "週六下午一起喝咖啡？" };
const her = (text: string): PracticeTurn => ({ role: "ai", text });
const his = (text: string): PracticeTurn => ({ role: "user", text });
/** 主審量到會吃掉幾十毫秒的三種輸入（開頭都是同一句邀約，假的講評與拆解卡才引得到原話）。 */
const HEAVY_INPUTS: [string, PracticeTurn[]][] = [
  ["她最後一則是 500 個「傳」", [COFFEE, her("傳".repeat(500))]],
  ["玩家連發 42 則、每則 500 個「你」", [
    COFFEE,
    her("蛤"),
    ...Array.from({ length: 42 }, () => his("你".repeat(500))),
    her("你在說什麼"),
  ]],
  ["正常交替 20 輪、玩家每則「你,」× 250", [
    COFFEE,
    her("蛤"),
    ...Array.from({ length: 20 }, () => [
      his("你,".repeat(250)),
      her("嗯"),
    ]).flat(),
  ]],
];

// 第一次看時鐘是請求開始；之後每一次都是「期限只剩 margin 毫秒」再加上真的花掉的時間。
// 所以叫模型以前多花的每一毫秒都會吃掉餘裕；餘裕低於 3 秒就不叫模型、回 503。
const clockLeaving = (deadlineMs: number, marginMs: number) => {
  let started: number | null = null;
  return () => {
    if (started === null) {
      started = performance.now();
      return 0;
    }
    return deadlineMs - marginMs + (performance.now() - started);
  };
};

Deno.test("期限回歸（主審的三個輸入：她最後一則 500 個「傳」；玩家連發 42 則各 500 個「你」；正常交替 20 輪、玩家每則「你,」× 250）：存檔指紋與場次吻合、沒有既存拒絕，剩餘時間貼著 3 秒邊界——新手與 Game 的提示與拆解卡，開著跟關著一樣一發 200，回應、每一筆 RPC、發數相同", async () => {
  let cells = 0;
  for (const [name, turns] of HEAVY_INPUTS) {
    for (const mode of MODES) {
      // 她沒有不談邀約、她明確拒絕過（過濾會跑）各一次。
      for (const kind of ["hint", "debrief"] as const) {
        for (const hold of [null, "declined"] as const) {
          const where = `${name} ${mode} ${kind} ${hold}`;
          const ask = (env: Record<string, string>) => {
            const o: SideOptions = {
              mode,
              turns,
              hold,
              env,
              drafts: many(
                kind === "hint"
                  ? draft(mode, FINE, FINE_2, LONG_COACHING[mode])
                  : LONG_CARD(mode === "game"),
              ),
              // 提示總期限 35 秒、拆解卡 45 秒；留 3,040 毫秒（門檻 3,000）。
              more: {
                monotonicNow: clockLeaving(
                  kind === "hint" ? 35000 : 45000,
                  3040,
                ),
              },
            };
            return kind === "hint" ? hint(o) : debrief(o);
          };
          // 機器偶爾會頓一下（關著也可能掉出邊界）：最多試三次，要有一次關著成功，而且那
          // 一次開著也一樣。
          let settled = false;
          for (let attempt = 0; attempt < 3 && !settled; attempt++) {
            const off = await ask(AGENCY);
            if (off.status !== 200) continue;
            const on = await ask(ON);
            if (on.status !== 200 && attempt < 2) continue;
            assertEquals([on.status, on.calls], [200, 1], where + on.body);
            assertEquals(off.calls, 1, where);
            assertEquals(
              JSON.stringify(on.json),
              JSON.stringify(off.json),
              where,
            );
            assertEquals(
              JSON.stringify(on.rpcCalls),
              JSON.stringify(off.rpcCalls),
              where,
            );
            settled = true;
          }
          assert(settled, `${where}：關著三次都沒在期限內`);
          cells++;
        }
      }
    }
  }
  assertEquals(cells, 24);
});

Deno.test("期限回歸・模型輸出各欄位塞到上限的重複字元（傳、你、哈、約）× 新手與 Game × 提示與拆解卡，她明確拒絕過、剩餘時間貼著 3 秒邊界：現寫那條路開著跟關著同一個狀態碼、同樣的發數與 RPC；存著的同一份內容重播（過濾真的會掃到這些字）開著關著都是 200", async () => {
  let fresh = 0, replayed = 0;
  for (const ch of ["傳", "你", "哈", "約"]) {
    for (const mode of MODES) {
      const game = mode === "game";
      const heavyHint = draft(
        mode,
        ch.repeat(120),
        ch.repeat(120),
        ch.repeat(320),
      );
      const heavyFields = {
        summary: ch.repeat(120),
        watchouts: [ch.repeat(100), ch.repeat(100), ch.repeat(100)],
        suggestedLine: ch.repeat(120),
        nextInviteMove: ch.repeat(120),
        ...(game
          ? {
            gameBreakdown: {
              nextFirstLine: ch.repeat(140),
              inviteDirection: ch.repeat(140),
            },
          }
          : {}),
      };
      for (const kind of ["hint", "debrief"] as const) {
        const where = `${ch} ${mode} ${kind}`;
        const clock = () => ({
          monotonicNow: clockLeaving(kind === "hint" ? 35000 : 45000, 3040),
        });
        // 現寫：模型回的就是塞滿的字。基準收不收是基準的事；開著要跟它一樣。
        const ask = (env: Record<string, string>) => {
          const o: SideOptions = {
            mode,
            turns: [COFFEE, her("蛤")],
            hold: "declined",
            env,
            body: kind === "hint" ? NEW_APP : {},
            drafts: many(
              kind === "hint" ? heavyHint : debriefDraft(game, heavyFields),
            ),
            more: clock(),
          };
          return kind === "hint" ? hint(o) : debrief(o);
        };
        let settled = false;
        for (let attempt = 0; attempt < 3 && !settled; attempt++) {
          const off = await ask(AGENCY), on = await ask(ON);
          if (on.status !== off.status && attempt < 2) continue;
          assertEquals(
            [on.status, on.calls],
            [off.status, off.calls],
            where + on.body,
          );
          assertEquals(on.rpcs, off.rpcs, where);
          settled = true;
        }
        assert(settled, where);
        fresh++;
        // 重播：存著的那一份每一格都塞滿同一個字，過濾一定會整段掃過。
        const stored = kind === "hint"
          ? storedResult([ch.repeat(120), ch.repeat(120)], {
            coaching: ch.repeat(320),
            costDeducted: 1,
          }, mode)
          : {
            ...(await storedDebrief({
              mode,
              hold: "declined",
              drafts: many(debriefDraft(game)),
            })),
          };
        if (kind === "debrief") {
          stored.card = {
            ...stored.card,
            ...heavyFields,
            ...(game
              ? {
                gameBreakdown: {
                  ...stored.card.gameBreakdown,
                  ...heavyFields.gameBreakdown,
                },
              }
              : {}),
          };
        }
        const replay = (env: Record<string, string>) =>
          kind === "hint"
            ? hint({
              mode,
              hold: "declined",
              env: { ...env, ...PREFETCH },
              body: { ...NEW_APP, requestId: "press-1", prefetch: false },
              drafts: [],
              more: { ...rowOf(stored, "settled"), ...clock() },
            })
            : debrief({
              mode,
              hold: "declined",
              env,
              drafts: [],
              ...DEBRIEF_PATHS[2][2](stored),
              more: clock(),
            });
        const on = await replay(ON), off = await replay(AGENCY);
        assertEquals([on.status, off.status], [200, 200], where + on.body);
        sameExceptServed(seen(on), seen(off), where, {
          accepts: true,
          kind,
        });
        replayed++;
      }
    }
  }
  assertEquals([fresh, replayed], [16, 16]);
});

// ── 扣點矩陣 ──
Deno.test("扣點矩陣：十二條路（現寫有無請求編號、預先寫、領走、搶寫入權時發現預取或已付、已付重拿＝重送、同時兩個請求、舊存檔替換已付與未付、守門兩發、模型失敗）× 新舊請求 × 一般與測試帳號 × 模型寫的三種 × 新手與 Game，她明確拒絕過——每一格對拍記帳那三支的次數與參數：比基準多扣 0、扣了卻沒有可貼句（舊請求）0、寫入權放掉的次數不同 0；跟基準不同的只有一類：新版請求、全部在約、會扣點的路、一般帳號，那一顆照算、聊天額度不扣", async () => {
  const generating = {
    state: "generating",
    charged: false,
    is_prefetch: false,
    claimed_ai_count: 1,
    result: null,
  };
  /** 沒有新版標記的舊存檔：會被換成新寫的一份。 */
  const legacy = (texts: string[], mode: Mode, paid: boolean): Json => {
    const { hintReviewSchemaVersion: _dropped, ...old } = storedResult(
      texts,
      { costDeducted: paid ? 1 : 0 },
      mode,
    );
    return old;
  };
  const NARRATION = ["（她看起來有點猶豫）", "（先等她回覆再說）"];
  type Shape = (texts: string[], mode: Mode) => {
    body: Json;
    more?: Json;
    ledgerMore?: Json;
    drafts?: (string | Error)[];
  };
  const paths: [string, Shape][] = [
    ...HINT_PATHS.map(([name, , shape]) =>
      [name === "已付過再拿" ? "已付過再拿（重送）" : name, (
        texts: string[],
        mode: Mode,
      ) => shape(texts, mode, COACHING[mode])] as [string, Shape]
    ),
    ["同時兩個請求（另一個剛寫完、已付過）", (texts, mode) => ({
      body: { requestId: "press-2", prefetch: false },
      more: {
        ...viaClaim(storedResult(texts, { costDeducted: 1 }, mode), "settled"),
        hintRequest: generating,
      },
    })],
    ["同時兩個請求（另一個還在寫）", () => ({
      body: { requestId: "press-2", prefetch: false },
      more: {
        hintRequest: generating,
        rpc: {
          claim_practice_hint_generation: [{
            error: "PRACTICE_HINT_IN_FLIGHT",
          }],
        },
      },
    })],
    ["舊存檔替換（已付過）", (texts, mode) => ({
      body: { requestId: "press-1", prefetch: false, expectedAiCount: 1 },
      more: rowOf(legacy(texts, mode, true), "settled"),
      ledgerMore: { hint_count: 1 },
    })],
    ["舊存檔替換（還沒付過）", (texts, mode) => ({
      body: { requestId: "press-1", prefetch: false, expectedAiCount: 1 },
      more: rowOf(legacy(texts, mode, false), "settled"),
      ledgerMore: { hint_count: 1 },
    })],
    ["守門兩發（第一發旁白被打回）", (texts, mode) => ({
      body: { requestId: "press-1", prefetch: false },
      drafts: [
        draft(mode, NARRATION[0], NARRATION[1]),
        ...many(draft(mode, texts[0], texts[1])),
      ],
    })],
    ["模型失敗", () => ({
      body: { requestId: "press-1", prefetch: false },
      drafts: many<string | Error>(new Error("upstream 529")),
    })],
  ];
  /** 開著、新版請求、全部在約時改成不扣的那幾條路。 */
  const UNCHARGED_PATHS = [
    ...CHARGING_PATHS,
    "舊存檔替換（還沒付過）",
    "守門兩發（第一發旁白被打回）",
  ];
  let cells = 0, overcharged = 0, paidForNothing = 0, releaseDiffers = 0;
  const different: string[] = [];
  const byPath: Record<string, number> = {};
  for (const mode of MODES) {
    for (const [path, shape] of paths) {
      for (const [written, warmUp, steady] of DRAFTS.slice(0, 3)) {
        for (const [appName, app] of [APPS[0], APPS[2]]) {
          for (const email of [undefined, TEST_EMAILS[0]]) {
            const where = `${mode}｜${path}｜${written}｜${appName}｜${
              email ? "測試帳號" : "一般帳號"
            }`;
            const { body, more, drafts, ledgerMore } = shape(
              [warmUp, steady],
              mode,
            );
            const ask = (env: Record<string, string>) =>
              hint({
                mode,
                hold: "declined",
                env: { ...env, ...PREFETCH },
                body: { ...app, ...body },
                drafts: drafts ?? many(draft(mode, warmUp, steady)),
                more,
                ledgerMore,
                ...(email ? { email } : {}),
              });
            const on = await ask(ON), off = await ask(AGENCY);
            const cmp = sameExceptServed(seen(on), seen(off), where, {
              accepts: accepts(app),
            });
            const [mine, base] = [charges(on), charges(off)];
            assertEquals(mine.length, base.length, where);
            if (mine.some((charge, i) => charge && !base[i])) overcharged++;
            if (
              !accepts(app) && mine.includes(true) && on.texts.length === 0 &&
              off.texts.length > 0
            ) paidForNothing++;
            if (on.released !== off.released) releaseDiffers++;
            // 測試帳號從不扣聊天額度；失敗的不落帳、寫入權有放掉。
            if (email) assert(!mine.includes(true), where);
            if (path === "模型失敗") {
              assertEquals([on.status, mine, on.released >= 1], [
                503,
                [],
                true,
              ]);
            }
            if (path === "同時兩個請求（另一個還在寫）") {
              assert(on.status >= 400 && mine.length === 0, where);
            }
            // 基準這一格送出去的可貼句每一張都在約、而且基準有扣：新版請求改成只給一句方向、
            // 不扣。其餘每一格跟基準一樣。
            const wantUncharged = accepts(app) && off.status === 200 &&
              off.texts.length > 0 && base.includes(true) &&
              off.texts.every((text) => [INVITING, INVITING_2].includes(text));
            if (wantUncharged) byPath[path] = (byPath[path] ?? 0) + 1;
            assertEquals(cmp.uncharged, wantUncharged ? 1 : 0, where);
            if (wantUncharged) {
              assertEquals(cmp.served, "guidance", where);
              // 那一顆照算（現寫帶 `p_charged: true`；領走那一支本來就會算一顆）。
              for (const call of on.rpcCalls) {
                if (call.fn === "record_practice_hint") {
                  assertEquals(call.params.p_charged, true, where);
                }
              }
              // （搶寫入權那條路的假資料庫回的是寫死的一份，不看這一格。）
              if (!path.startsWith("搶寫入權")) {
                assertEquals(on.json.costDeducted, 0, where);
              }
            }
            if (JSON.stringify(mine) !== JSON.stringify(base)) {
              different.push(where);
            }
            cells++;
          }
        }
      }
    }
  }
  assertEquals(cells, 2 * 13 * 3 * 2 * 2);
  assertEquals([overcharged, paidForNothing, releaseDiffers], [0, 0, 0]);
  // 跟基準不同的格子：每一條會扣點的路、新手與 Game 各一格。
  assertEquals(
    Object.keys(byPath).sort(),
    [...UNCHARGED_PATHS].sort(),
    JSON.stringify(byPath),
  );
  assertEquals(
    different.length,
    Object.values(byPath).reduce((sum, n) => sum + n, 0),
    JSON.stringify(byPath),
  );
  console.log(`PR 8 扣點矩陣・改成不扣的格子：${JSON.stringify(byPath)}`);
  for (const where of different) {
    assert(where.includes("全部在約｜新版｜一般帳號"), where);
  }
  console.log(
    `PR 8 扣點矩陣：${cells} 格；多扣 ${overcharged}、扣了卻沒可貼句（舊請求）${paidForNothing}、` +
      `寫入權放掉次數不同 ${releaseDiffers}；跟基準不同的 ${different.length} 格（都是只給一句方向、不扣聊天額度）`,
  );
});

// ── 換角色 ──
Deno.test("換角色（沿用場次與逐字稿）：存檔那一列是舊角色的（記著明確拒絕、還在意、心情不好），場次帳本的心情也是不高興——新角色不套舊角色的不談邀約：現寫、重送、下一輪、領走預先準備的、拆解卡現寫與重播，開著跟關著只差送給模型的字，兩張在約的照給、照扣；同樣的存檔若是這位角色自己的，才會拿掉", async () => {
  for (const mode of MODES) {
    const game = mode === "game";
    const others = {
      profile_id: game ? "practice_girl_005" : "practice_girl_002",
      practice_mode: mode,
      temperature_score: 90,
      familiarity_score: 80,
      recent_facts: factsFor({ ...styleFor("declined"), repairing: true }),
      partner_state: { mood: "annoyed" },
    };
    const mine = { ...others, profile_id: GIRL[mode] };
    const NEXT_ROUND: PracticeTurn[] = [
      ...ASKED,
      { role: "user", text: "好啊 那先聊聊" },
      { role: "ai", text: "嗯嗯 你平常都在幹嘛" },
    ];
    const settled = storedResult([INVITING, INVITING_2], {
      costDeducted: 1,
    }, mode);
    const waiting = storedResult([INVITING, INVITING_2], {}, mode);
    const card = many(debriefDraft(game, {
      nextInviteMove: `${NEXT_MOVE}過兩天再約她一次。`,
    }));
    const stored = await storedDebrief({
      mode,
      hold: "declined",
      drafts: card,
    });
    const hints: [string, Partial<SideOptions>, boolean[]][] = [
      ["現寫", { body: NEW_APP }, [true]],
      ["重送（同一個請求編號）", {
        body: { ...NEW_APP, requestId: "press-1", prefetch: false },
        more: rowOf(settled, "settled"),
      }, []],
      ["下一輪", {
        body: { ...NEW_APP, requestId: "press-9", prefetch: false },
        turns: NEXT_ROUND,
      }, [true]],
      ["領走預先準備的", {
        body: { ...NEW_APP, requestId: "press-1", prefetch: false },
        more: rowOf(waiting, "prefetched"),
      }, [true]],
    ];
    for (const [name, o, charged] of hints) {
      const where = `${mode} ${name}`;
      const ask = (env: Record<string, string>, thread: Json) =>
        hint({
          mode,
          env: { ...env, ...PREFETCH },
          drafts: many(draft(mode, INVITING, INVITING_2)),
          ...o,
          thread,
          // 場次帳本不分角色：舊角色留下的心情還在上面（現寫與下一輪不帶：基準的守門看到
          // 這個心情會先把在約的兩張打回，那是基準本來的行為，跟這一刀無關）。
          ...(o.more ? { ledgerMore: { partner_mood: "annoyed" } } : {}),
        });
      const on = await ask(ON, others), off = await ask(AGENCY, others);
      assertEquals(off.status, 200, where + off.body);
      const cmp = sameExceptServed(seen(on), seen(off), where, {
        accepts: true,
      });
      assertEquals(cmp.served, "same", where);
      assertEquals(on.texts, [INVITING, INVITING_2], where);
      assertEquals(charges(on), charged, where);
      // 對照：同樣的存檔是這位角色自己的，新版請求就只拿到一句方向。
      const own = await ask(ON, mine);
      assertEquals(own.texts, [], where);
      assertEquals(own.json.noPasteableKind, "guidance", where);
    }
    for (const [path, , shape] of DEBRIEF_PATHS) {
      const where = `${mode} 拆解卡 ${path}`;
      const ask = (env: Record<string, string>, thread: Json) =>
        debrief({
          mode,
          env,
          drafts: card,
          ...shape(stored),
          ledgerMore: {
            ...shape(stored).ledgerMore,
            partner_mood: "annoyed",
          },
          thread,
        });
      const on = await ask(ON, others), off = await ask(AGENCY, others);
      assertEquals(off.status, 200, where + off.body);
      const cmp = sameExceptServed(seen(on), seen(off), where, {
        kind: "debrief",
      });
      assertEquals(cmp.served, "same", where);
      assertEquals(
        on.card.nextInviteMove,
        `${NEXT_MOVE}過兩天再約她一次。`,
        where,
      );
      // 拆解卡不過濾：就算是這位角色自己的存檔，送出去的也是原文。
      assertEquals(
        (await ask(ON, mine)).card.nextInviteMove,
        `${NEXT_MOVE}過兩天再約她一次。`,
        where,
      );
    }
  }
});

Deno.test("組回應時讀存檔出錯、存著的形狀看不懂：照原稿送，狀態碼不變（存檔的 replies 不是陣列、卡是 null、講評不是字串）", async () => {
  for (const mode of MODES) {
    for (
      const odd of [
        { replies: "不是陣列" },
        { coaching: 7 },
        { replies: [null, 5] },
        { replies: [] },
      ]
    ) {
      const stored = storedResult([INVITING, INVITING_2], {
        costDeducted: 1,
        ...odd,
      }, mode);
      const where = `${mode} ${JSON.stringify(odd)}`;
      const on = await takeHint(mode, ON, NEW_APP, stored, "settled");
      const off = await takeHint(mode, AGENCY, NEW_APP, stored, "settled");
      assertEquals(on.status, off.status, where);
      assertEquals(sameAfterModel(seen(on), seen(off), where), false);
    }
  }
});

Deno.test("量測：主審的三個輸入下，開著多做的部分（讀她的狀態＋組指令多出來的）不到 5 毫秒（取中位數）；整個請求開著關著的時間差一併印出來", async () => {
  const median = (times: number[]) =>
    [...times].sort((x, y) => x - y)[Math.floor(times.length / 2)];
  const timed = (work: () => unknown, runs = 21) => {
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      const started = performance.now();
      work();
      times.push(performance.now() - started);
    }
    return median(times);
  };
  for (const [name, turns] of HEAVY_INPUTS) {
    for (const mode of MODES) {
      const stored = styleFor("declined", turns);
      const profile = resolvePracticeProfile(
        { profileId: GIRL[mode], difficulty: "normal" } as never,
      );
      // 讀她的狀態：handler 的 `inviteHoldOf` 做的那幾步（只讀存檔的欄位，不看逐字稿）。
      const readState = () => {
        const style = styleStateForSession(
          storedHeatStyleState({ replyStyle: stored }),
          { id: heatSessionKey("session-1"), herReplies: 1 },
        );
        return inviteHoldFor({
          priorDecline: style?.priorDecline === true ||
            storedInviteStopped({ replyStyle: stored }),
          repairing: style?.repairing === true,
          partnerMood: null,
        });
      };
      const prompts = (on: boolean) => () => {
        const hold = on ? readState() as StoredInviteHold | null : null;
        buildHintMessages({
          turns,
          profile,
          practiceMode: mode,
          temperatureScore: 90,
          familiarityScore: 80,
          ...(on
            ? {
              probeGuide: true,
              heatState: { stage: null, repairing: false, inviteHold: hold },
            }
            : {}),
        } as never);
        buildDebriefMessages(turns, profile, {
          practiceMode: mode,
          temperatureScore: 90,
          familiarityScore: 80,
          ...(on ? { probeGuide: true, inviteHold: hold } : {}),
        } as never);
      };
      const extra = timed(prompts(true)) - timed(prompts(false));
      // 從 handler 進：模型的假回答是立刻回的，整個請求的時間差就是開著多做的。
      const whole: Record<string, number> = {};
      for (const kind of ["hint", "debrief"] as const) {
        const run = async (env: Record<string, string>) => {
          const times: number[] = [];
          for (let i = 0; i < 7; i++) {
            const o: SideOptions = {
              mode,
              turns,
              hold: "declined",
              env,
              drafts: many(
                kind === "hint"
                  ? draft(mode, FINE, FINE_2, LONG_COACHING[mode])
                  : LONG_CARD(mode === "game"),
              ),
            };
            times.push((kind === "hint" ? await hint(o) : await debrief(o)).ms);
          }
          return median(times);
        };
        whole[kind] = await run(ON) - await run(AGENCY);
      }
      console.log(
        `PR 8 量測（${name}／${mode}）：組指令多 ${
          extra.toFixed(2)
        }ms、讀狀態 ${timed(readState).toFixed(3)}ms；整個請求 提示 ${
          whole.hint.toFixed(2)
        }ms、拆解卡 ${whole.debrief.toFixed(2)}ms`,
      );
      assert(extra < 5, `${name} ${mode} 組指令多 ${extra.toFixed(2)}ms`);
      assert(timed(readState) < 1, `${name} ${mode}`);
      // 整個請求的差只印出來看：它含機器抖動（同一個輸入來回差十幾毫秒），不拿來擋。
    }
  }
});

Deno.test("範例（給報告用，也當鎖）：她明確拒絕過、模型兩張都在約——新版請求的回應是一句方向、多的欄位只有 noPasteableKind；舊版請求的回應跟關著逐位元組相同；兩種請求寫進存檔的都是原稿、跟關著逐位元組相同", async () => {
  const ask = (env: Record<string, string>, app: Json) =>
    hint({
      mode: "beginner",
      hold: "declined",
      env: { ...env, ...PREFETCH },
      body: { ...app, requestId: "press-1", prefetch: false },
      drafts: many(draft("beginner", INVITING, INVITING_2)),
    });
  const record = (r: { rpcCalls: Json[] }) =>
    r.rpcCalls.find((c) => c.fn === "record_practice_hint")!.params;
  const [newOn, newOff, oldOn, oldOff] = [
    await ask(ON, NEW_APP),
    await ask(AGENCY, NEW_APP),
    await ask(ON, OLD_APP),
    await ask(AGENCY, OLD_APP),
  ];
  // 舊版請求：整個回應、整筆記帳跟關著一樣。
  assertEquals(oldOn.body, oldOff.body);
  assertEquals(JSON.stringify(record(oldOn)), JSON.stringify(record(oldOff)));
  assertEquals(oldOn.texts, [INVITING, INVITING_2]);
  // 新版請求：存檔一樣；回應多的欄位只有 noPasteableKind（noPasteableReason 是既有欄位）。
  assertEquals(
    JSON.stringify(record(newOn).p_result),
    JSON.stringify(record(newOff).p_result),
  );
  assertEquals(
    [record(newOn).p_charge_quota, record(newOn).p_charged],
    [false, true],
  );
  assertEquals(
    Object.keys(newOn.json).filter((key) => !(key in newOff.json)).sort(),
    ["noPasteableKind", "noPasteableReason"],
  );
  assertEquals(
    Object.keys(newOff.json).filter((key) => !(key in newOn.json)),
    [],
  );
  assertEquals(newOn.json.replies, []);
  assertEquals(newOn.json.noPasteableKind, "guidance");
  assertEquals(newOn.json.noPasteableReason, HOLD_GUIDANCE.declined);
  assertEquals(newOn.json.costDeducted, 0);
  if (Deno.env.get("HEAT_SERVE_PRINT_EXAMPLES") === "1") {
    console.log("新版請求的回應：" + newOn.body);
    console.log("舊版請求的回應：" + oldOn.body);
    console.log("存檔：" + JSON.stringify(record(newOn).p_result));
  }
});

// ── 主審重做版第 1 輪 P1：過濾後只剩看不見的卡 ──
Deno.test("主審重做版第 1 輪 P1・32＋32＋32 格：她明確拒絕過，一張在約、另一張只有零寬字元（U+200B／U+2060）、空字串或一般空白（兩種舊版請求 × 新手與 Game × 卡位交換）——現寫（有無請求編號）、實際預取的原稿經兩條路領走、畸形存檔經兩條路領走：舊版請求的回應跟關著逐位元組相同、每一筆 RPC（含扣點）相同；新版請求同樣的輸入拿到一句方向、不扣聊天額度", async () => {
  const take = (
    mode: Mode,
    env: Record<string, string>,
    app: Json,
    shape: { body: Json; more?: Json },
    drafts: string[] = [],
  ) =>
    hint({
      mode,
      hold: "declined",
      env: { ...env, ...PREFETCH },
      body: { ...app, ...shape.body },
      drafts,
      more: shape.more,
    });
  /** 一格：舊版請求跟關著一樣；新版請求只拿到一句方向、不扣。 */
  const cell = async (
    where: string,
    mode: Mode,
    app: Json,
    shape: { body: Json; more?: Json },
    texts: string[],
    drafts: string[] = [],
  ) => {
    const on = await take(mode, ON, app, shape, drafts);
    const off = await take(mode, AGENCY, app, shape, drafts);
    assertEquals(off.status, 200, where + off.body);
    assertEquals(off.texts, texts, `${where}：基準兩張都給`);
    assertEquals(charges(off), [true], `${where}：基準扣一點`);
    assertEquals(on.body, off.body, `${where}：舊版回應`);
    const cmp = sameExceptServed(seen(on), seen(off), where, {
      accepts: false,
    });
    assertEquals([cmp.served, cmp.uncharged], ["same", 0], where);
    assertEquals(charges(on), [true], where);
    // 新版請求、同樣的輸入。
    const fresh = await take(mode, ON, NEW_APP, shape, drafts);
    const freshOff = await take(mode, AGENCY, NEW_APP, shape, drafts);
    const got = sameExceptServed(seen(fresh), seen(freshOff), where, {
      accepts: true,
    });
    assertEquals([got.served, got.uncharged], ["guidance", 1], where);
    assertEquals(fresh.texts, [], where);
    assertEquals(charges(fresh), [false], where);
  };
  let written = 0, prefetched = 0, malformed = 0;
  for (const mode of MODES) {
    for (const swapped of [false, true]) {
      const order = (blank: string) =>
        swapped ? [blank, INVITING] : [INVITING, blank];
      for (const app of [MID_APP, OLD_APP]) {
        const name = `${mode} ${swapped ? "交換" : "原位"} ${
          JSON.stringify(app)
        }`;
        // 第 1 輪的兩個零寬字元，加第 2 輪的盲文空白與四個韓文填充字元。
        for (
          const blank of [
            "\u200B",
            "\u2060",
            "\u2800",
            "\u115F",
            "\u1160",
            "\u3164",
            "\uFFA0",
          ]
        ) {
          const texts = order(blank);
          const drafts = many(draft(mode, texts[0], texts[1], COACHING[mode]));
          const code = `U+${blank.codePointAt(0)!.toString(16).toUpperCase()}`;
          // 現寫：有、沒有請求編號。
          for (
            const body of [{}, { requestId: "press-1", prefetch: false }]
          ) {
            await cell(
              `現寫 ${name} ${code} ${JSON.stringify(body)}`,
              mode,
              app,
              { body },
              texts,
              drafts,
            );
            written++;
          }
          // 實際預取寫下的原稿，經兩條路領走。
          const ahead = await take(mode, ON, app, {
            body: { requestId: "press-1", prefetch: true },
          }, drafts);
          assertEquals(ahead.status, 200, name + ahead.body);
          const stored = ahead.rpcCalls.find((c) =>
            c.fn === "record_practice_hint"
          )!.params.p_result as Json;
          assertEquals(stored.replies.map((r: Json) => r.text), texts, name);
          for (
            const [path, shape] of [
              ["領走", {
                body: { requestId: "press-1", prefetch: false },
                more: rowOf(stored, "prefetched"),
              }],
              ["搶寫入權時領走", {
                body: { requestId: "press-2", prefetch: false },
                more: viaClaim(stored, "prefetched"),
              }],
            ] as const
          ) {
            await cell(`預取 ${path} ${name} ${code}`, mode, app, shape, texts);
            prefetched++;
          }
        }
        // 畸形存檔：另一張是空字串或一般空白。
        for (const blank of ["", "  \n\t　"]) {
          const texts = order(blank);
          const stored = storedResult(texts, {}, mode);
          for (
            const [path, shape] of [
              ["領走", {
                body: { requestId: "press-1", prefetch: false },
                more: rowOf(stored, "prefetched"),
              }],
              ["搶寫入權時領走", {
                body: { requestId: "press-2", prefetch: false },
                more: viaClaim(stored, "prefetched"),
              }],
            ] as const
          ) {
            await cell(
              `畸形存檔 ${path} ${name} ${JSON.stringify(blank)}`,
              mode,
              app,
              shape,
              texts,
            );
            malformed++;
          }
        }
      }
    }
  }
  // 第 1 輪 32＋32＋32；第 2 輪五個字元各 16＋16 ＝ 80＋80。
  assertEquals([written, prefetched, malformed], [32 + 80, 32 + 80, 32]);
});

// ── 總括：現有 App 看到的跟基準一樣 ──
Deno.test("總括（PR 8 重做最終版的性質）：沒送 acceptsGuidanceOnlyHint: true 的請求——提示七條路（四種請求：舊版、只收得下空提示、兩種壞值）與拆解卡四條路（拆解卡沒有這個欄位，帶不帶都一樣）× 新手與 Game × 存檔的三種狀態 × 模型寫的內容（在約、說她嘴硬、講評教他約、主審用過的不可見字元 U+200B／U+2060／U+2800／U+115F／U+1160／U+3164／U+FFA0／U+0085、空字串、一般空白）——開著時回應、每一筆 RPC、發數、狀態碼跟關著逐位元組相同；唯一有新行為的是送了新欄位的提示請求", async () => {
  const BLANKS = [
    "\u200B",
    "\u2060",
    "\u2800",
    "\u115F",
    "\u1160",
    "\u3164",
    "\uFFA0",
    "\u0085",
  ];
  /** 嚴格：四樣逐位元組。不經過 `sameExceptServed`，自己直接比。 */
  const identical = (
    on: { status: number; calls: number; body: string; rpcCalls: Json[] },
    off: { status: number; calls: number; body: string; rpcCalls: Json[] },
    where: string,
  ) => {
    assertEquals(on.status, off.status, `${where}：狀態碼`);
    assertEquals(on.calls, off.calls, `${where}：發數`);
    assertEquals(on.body, off.body, `${where}：回應`);
    assertEquals(
      JSON.stringify(on.rpcCalls),
      JSON.stringify(off.rpcCalls),
      `${where}：RPC`,
    );
  };
  let hints = 0, debriefs = 0, newDiffers = 0;
  for (const mode of MODES) {
    const game = mode === "game";
    // 提示：模型寫的（或存著的）兩張與講評。
    const written: [string, string, string, string][] = [
      ["有一張在約", INVITING, FINE, COACHING[mode]],
      ["全部在約", INVITING, INVITING_2, COACHING[mode]],
      ["說她嘴硬", TWISTING, FINE, COACHING[mode]],
      [
        "講評教他約",
        FINE,
        FINE_2,
        `${COACHING[mode]}下次再約她。你再激她一下。`,
      ],
      ...BLANKS.flatMap((blank): [string, string, string, string][] => {
        const code = `U+${blank.codePointAt(0)!.toString(16).toUpperCase()}`;
        return [
          [`在約＋${code}`, INVITING, blank, COACHING[mode]],
          [`${code}＋在約`, blank, INVITING, COACHING[mode]],
        ];
      }),
    ];
    // 存著的畸形內容（只走不叫模型的路）。
    const malformed: [string, string, string, string][] = [
      ["在約＋空字串", INVITING, "", COACHING[mode]],
      ["一般空白＋在約", "  \n\t　", INVITING, COACHING[mode]],
    ];
    for (const hold of STATES) {
      for (const [path, callsModel, shape] of HINT_PATHS) {
        for (
          const [name, warmUp, steady, coaching] of [
            ...written,
            ...(callsModel ? [] : malformed),
          ]
        ) {
          const { body, more } = shape([warmUp, steady], mode, coaching);
          const ask = (env: Record<string, string>, app: Json) =>
            hint({
              mode,
              hold,
              env: { ...env, ...PREFETCH },
              body: { ...app, ...body },
              drafts: many(draft(mode, warmUp, steady, coaching)),
              more,
            });
          for (const [appName, app] of APPS.slice(1)) {
            const where = `提示 ${mode} ${hold} ${path} ${name} ${appName}`;
            identical(await ask(ON, app), await ask(AGENCY, app), where);
            hints++;
          }
          // 對照：送了新欄位的請求才可能不同（確認上面不是空比）。
          const fresh = await ask(ON, NEW_APP);
          if (fresh.body !== (await ask(AGENCY, NEW_APP)).body) newDiffers++;
        }
      }
      // 拆解卡：每一格文字都夾著教他約的句子與不可見字元。
      for (const blank of ["", ...BLANKS]) {
        const o = {
          summary: `你約她週六，她說先聊聊。${blank}下次再約她。`,
          watchouts: [`${WATCHOUT}${blank}你再激她一下。`],
          suggestedLine: INVITING,
          nextInviteMove: `${NEXT_MOVE}${blank}過兩天再約她一次。`,
          ...(game
            ? {
              gameBreakdown: {
                nextFirstLine: `${blank}下次直接約她。`,
                inviteDirection: `${blank}過兩天再約她一次。`,
              },
            }
            : {}),
        };
        const base: SideOptions = {
          mode,
          hold,
          drafts: many(debriefDraft(game)),
        };
        // 存著的那一張：把這幾格直接放進存檔（不管守門收不收，重播都會原樣送）。
        const stored = await storedDebrief(base);
        stored.card = {
          ...stored.card,
          ...o,
          ...(game
            ? {
              gameBreakdown: {
                ...stored.card.gameBreakdown,
                ...o.gameBreakdown,
              },
            }
            : {}),
        };
        for (const [path, callsModel, shape] of DEBRIEF_PATHS) {
          for (const app of [{}, NEW_APP]) {
            const where = `拆解卡 ${mode} ${hold} ${path} ${
              JSON.stringify(blank)
            } ${JSON.stringify(app)}`;
            const shaped = shape(stored);
            const ask = (env: Record<string, string>) =>
              debrief({
                ...base,
                env,
                ...shaped,
                body: { ...app, ...shaped.body },
                drafts: many(debriefDraft(game, o)),
              });
            const on = await ask(ON), off = await ask(AGENCY);
            identical(on, off, where);
            if (!callsModel) {
              assertEquals(off.status, 200, where + off.body);
              // 存著的原文一個字不少地送出去（含那個不可見字元）。
              assertEquals(on.card.nextInviteMove, o.nextInviteMove, where);
              if (game) {
                assertEquals(
                  on.card.gameBreakdown.nextFirstLine,
                  o.gameBreakdown!.nextFirstLine,
                  where,
                );
              }
            }
            debriefs++;
          }
        }
      }
    }
  }
  // 提示：2 模式 × 3 狀態 ×（3 條叫模型的路 × 20 種 ＋ 4 條不叫模型的路 × 22 種）× 4 種請求。
  assertEquals(hints, 2 * 3 * (3 * 20 + 4 * 22) * 4);
  // 拆解卡：2 模式 × 3 狀態 × 9 種內容 × 4 條路 × 帶不帶新欄位。
  assertEquals(debriefs, 2 * 3 * 9 * 4 * 2);
  assert(newDiffers > 0, "新版請求沒有任何一格不同：上面可能是空比");
  console.log(
    `PR 8 總括：沒送新欄位的提示 ${hints} 格、拆解卡 ${debriefs} 格，跟關著不同的 0 格` +
      `（對照：同樣輸入的新版提示請求有 ${newDiffers} 格不同）`,
  );
});

// ── PR 8 收尾：拆解卡不教他約（只給送了 acceptsHeldDebrief: true 的請求）──
const HELD_APP = { acceptsHeldDebrief: true };
/** 拆解卡請求沒送、或送了不算數的值（只有布林 true 才算）。 */
const NOT_HELD_APPS: Json[] = [
  {},
  { acceptsHeldDebrief: "true" },
  { acceptsHeldDebrief: 1 },
  { acceptsHeldDebrief: false },
];
/** 白名單：至少一個字母或數字（測試自己的一份，不 import 實作）。 */
const hasLetterOrDigit = (text: string) => /[\p{L}\p{N}]/u.test(text);
/** Dart `String.trim()` 清掉的字元（Unicode White_Space 加 U+FEFF）。 */
const DART_SPACE =
  "\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF";
const DART_TRIM_RE = new RegExp(`^[${DART_SPACE}]+|[${DART_SPACE}]+$`, "gu");
const dartTrimmed = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(DART_TRIM_RE, "");
  return trimmed === "" ? null : trimmed;
};
/**
 * App 收不收這張拆解卡——照 `practice_chat_api_service.dart` 的 `requestDebrief` 抄的規則：
 * 1. `qualitySchemaVersion` 要是 App 認的那一版；
 * 2. `card` 要是物件；
 * 3. App 這一場是 Game 時：`gameBreakdown` 不是 null 就必須五格都是字串、照 Dart 的
 *    `trim()` 清完不是空的（`_parseGameBreakdown`／`isComplete`），否則 `malformed_debrief`。
 * 其餘欄位（總結、提醒、建議句、下一步）App 不檢查長度、不檢查內容。
 */
const appAcceptsDebrief = (json: Json, appMode: Mode): boolean => {
  if (json?.qualitySchemaVersion !== "semantic-quality-v2") return false;
  const card = json.card;
  if (typeof card !== "object" || card === null || Array.isArray(card)) {
    return false;
  }
  if (appMode !== "game") return true;
  const game = card.gameBreakdown;
  if (game === null || game === undefined) return true;
  if (typeof game !== "object" || Array.isArray(game)) return false;
  return [
    "phaseReached",
    "missedVariable",
    "failureState",
    "nextFirstLine",
    "inviteDirection",
  ].every((key) => dartTrimmed(game[key]) !== null);
};
/** 過濾可以動的欄位（路徑）。 */
const HELD_FIELDS =
  /^card\.(summary|suggestedLine|nextInviteMove|watchouts\.\d+|gameBreakdown\.(nextFirstLine|inviteDirection))$/u;
/**
 * `held`（送了新欄位拿到的回應）跟 `plain`（同樣輸入、沒送的回應）比：鍵集合與順序、型別、
 * 陣列長度相同；不同的只能是 `HELD_FIELDS` 那幾格，而且是原文整句整句拿掉剩下的、還有至少
 * 一個字母或數字、照 Dart 的 trim() 不是空的。回傳被改的欄位路徑。
 */
function heldDifferences(held: Json, plain: Json, where: string): string[] {
  const changed: string[] = [];
  const walk = (a: Json, b: Json, path: string) => {
    assertEquals(typeof a, typeof b, `${where} ${path}：型別`);
    if (Array.isArray(b)) {
      assert(Array.isArray(a), `${where} ${path}`);
      assertEquals(a.length, b.length, `${where} ${path}：陣列長度`);
      b.forEach((item, i) => walk(a[i], item, `${path}.${i}`));
    } else if (b !== null && typeof b === "object") {
      assert(a !== null && !Array.isArray(a), `${where} ${path}`);
      assertEquals(Object.keys(a), Object.keys(b), `${where} ${path}：鍵集合`);
      for (const key of Object.keys(b)) {
        walk(a[key], b[key], path ? `${path}.${key}` : key);
      }
    } else if (a !== b) {
      assert(HELD_FIELDS.test(path), `${where} ${path}：這一格不該變`);
      assert(typeof a === "string" && typeof b === "string", where + path);
      assert(fewerSentences(a, b) && a !== b, `${where} ${path}：${a}｜${b}`);
      assert(hasLetterOrDigit(a), `${where} ${path}：沒有字母或數字`);
      assert(dartTrimmed(a) !== null, `${where} ${path}：App 會當成空的`);
      changed.push(path);
    }
  };
  walk(held, plain, "");
  return changed;
}
/** 嚴格：狀態碼、發數、回應本文、每一筆 RPC 逐位元組相同。 */
const identicalFaces = (
  on: { status: number; calls: number; body: string; rpcCalls: Json[] },
  off: { status: number; calls: number; body: string; rpcCalls: Json[] },
  where: string,
) => {
  assertEquals(on.status, off.status, `${where}：狀態碼`);
  assertEquals(on.calls, off.calls, `${where}：發數`);
  assertEquals(on.body, off.body, `${where}：回應`);
  assertEquals(
    JSON.stringify(on.rpcCalls),
    JSON.stringify(off.rpcCalls),
    `${where}：RPC`,
  );
};

Deno.test("PR 8 收尾・拆解卡四條路 × 請求與帳本九種模式組合 × 存檔的三種狀態 × 模型寫的五種：送了 acceptsHeldDebrief: true 的請求——狀態碼、發數、每一筆 RPC（含落帳的原稿）跟關著逐位元組相同；回應只在她不談邀約、帳本是新手或 Game 時少幾句（鍵集合、型別、陣列長度不變，被改的欄位都還有字母或數字），App 的解析規則照收；沒送或送壞值的四種請求、以及開關關著時送了的請求，回應跟基準逐位元組相同", async () => {
  let cells = 0, changedCells = 0, notHeld = 0, offHeld = 0;
  const changedFields = new Set<string>();
  for (const requested of ALL_MODES) {
    for (const ledgerMode of ALL_MODES) {
      const game = ledgerMode === "game";
      for (const [written, o] of CARDS(game)) {
        const drafts = many(debriefDraft(game, o));
        for (const hold of STATES) {
          const base: SideOptions = {
            mode: requested,
            ledgerMode,
            hold,
            drafts,
          };
          const stored = await storedDebrief(base);
          const before = JSON.stringify(stored);
          for (const [path, callsModel, shape] of DEBRIEF_PATHS) {
            const where =
              `請求 ${requested}／帳本 ${ledgerMode} ${written} ${hold} ${path}`;
            const shaped = shape(stored);
            const ask = (env: Record<string, string>, app: Json) =>
              debrief({
                ...base,
                env,
                ...shaped,
                body: { ...app, ...shaped.body },
              });
            // 基準：關著、沒送。
            const off = await ask(AGENCY, {});
            assertEquals(
              [off.status, off.calls],
              [200, callsModel ? 1 : 0],
              where + off.body,
            );
            // 開關關著（或只開計分）時送了：完全沒作用。
            for (const env of [AGENCY, { ...AGENCY, ...SCORING }, RESPONSE]) {
              identicalFaces(
                await ask(env, HELD_APP),
                await ask(env, {}),
                `${where}／關著送了 ${JSON.stringify(env)}`,
              );
              offHeld++;
            }
            // 開著、沒送或送壞值：跟開著沒送逐位元組相同，回應本文跟關著也相同。
            const plain = await ask(ON, {});
            assertEquals(plain.body, off.body, `${where}：開著沒送的回應`);
            for (const app of NOT_HELD_APPS.slice(1)) {
              identicalFaces(
                await ask(ON, app),
                plain,
                `${where}／${JSON.stringify(app)}`,
              );
              notHeld++;
            }
            // 開著、送了。
            const held = await ask(ON, HELD_APP);
            assertEquals(held.status, plain.status, `${where}：狀態碼`);
            assertEquals(held.calls, plain.calls, `${where}：發數`);
            assertEquals(
              JSON.stringify(held.rpcCalls),
              JSON.stringify(plain.rpcCalls),
              `${where}：每一筆 RPC（含落帳的那一張）`,
            );
            assertEquals(held.sent, plain.sent, `${where}：送給模型的字`);
            assertEquals(
              withoutPromptChars(held.lines).map((line) =>
                line.replace(
                  /"\w*(?:Duration|Latency|Elapsed|Wait)Ms":[\d.]+/gu,
                  "",
                )
              ),
              withoutPromptChars(plain.lines).map((line) =>
                line.replace(
                  /"\w*(?:Duration|Latency|Elapsed|Wait)Ms":[\d.]+/gu,
                  "",
                )
              ),
              `${where}：log`,
            );
            const changed = heldDifferences(held.json, plain.json, where);
            const effective = ledgerMode !== "standard" && hold !== "not_now";
            if (!effective) assertEquals(changed, [], where);
            // App 那一邊用它自己這一場的模式（＝請求的模式）解析：送了以後照收。
            assertEquals(
              appAcceptsDebrief(held.json, requested),
              appAcceptsDebrief(plain.json, requested),
              `${where}：App 收不收`,
            );
            assert(appAcceptsDebrief(held.json, requested), where);
            if (written === "講評裡夾著教他約、激她的句子") {
              assertEquals(
                changed,
                effective
                  ? [
                    "card.watchouts.0",
                    "card.nextInviteMove",
                    ...(game ? ["card.gameBreakdown.inviteDirection"] : []),
                  ]
                  : [],
                where,
              );
              if (effective) {
                assertEquals(held.card.watchouts, [WATCHOUT], where);
                assertEquals(held.card.nextInviteMove, NEXT_MOVE, where);
                if (game) {
                  assertEquals(
                    held.card.gameBreakdown.inviteDirection,
                    DIRECTION,
                    where,
                  );
                }
              }
            }
            if (written === "教他約的句子前面只有一個 U+0085") {
              // 下一步前面還有正常的句子：拿掉教他約的那一句。Game 兩格整格只有一句（中間
              // 沒有句號），拿掉就沒有內容了：保留原文（上一版主審 P1 的案例）。
              assertEquals(
                changed,
                effective ? ["card.nextInviteMove"] : [],
                where,
              );
              if (game) {
                assertEquals(
                  held.card.gameBreakdown.nextFirstLine,
                  "嗯嗯\u0085下次直接約她。",
                  where,
                );
              }
            }
            if (written === "每一格整段都在教他約") {
              // 拿掉就一句都不剩的欄位保留原文。
              assertEquals(changed, [], where);
            }
            if (changed.length > 0) changedCells++;
            changed.forEach((field) => changedFields.add(field));
            cells++;
          }
          // 存檔的那一張沒被改到。
          assertEquals(JSON.stringify(stored), before);
        }
      }
    }
  }
  assertEquals(cells, 9 * 5 * 3 * 4);
  assertEquals([notHeld, offHeld], [cells * 3, cells * 3]);
  // 會變的：帳本新手或 Game（6 種模式組合）× 兩種不談邀約 × 4 條路 × 兩種有句子可拿的卡。
  assertEquals(changedCells, 6 * 2 * 4 * 2);
  console.log(
    `PR 8 收尾・拆解卡：送了新欄位 ${cells} 格（RPC／發數／狀態碼不同 0、App 拒收 0、回應少幾句的 ${changedCells} 格：${
      [...changedFields].sort().join("、")
    }）；沒送或壞值 ${notHeld} 格、關著送了 ${offHeld} 格，跟基準不同 0`,
  );
});

Deno.test("PR 8 收尾・拆解卡每一格都夾著教他約的句子與主審用過的不可見字元（U+200B／U+2060／U+2800／U+115F／U+1160／U+3164／U+FFA0／U+0085）× 新手與 Game × 存檔的三種狀態 × 四條路：送了 acceptsHeldDebrief: true 的請求——狀態碼、發數、RPC 不變；回應的鍵集合、型別、陣列長度不變；每個被改的欄位都還有字母或數字；App 的解析規則在基準收的每一格照收（Game 拆盤兩格只剩不可見字元時保留原文）", async () => {
  const BLANKS = [
    "\u200B",
    "\u2060",
    "\u2800",
    "\u115F",
    "\u1160",
    "\u3164",
    "\uFFA0",
    "\u0085",
  ];
  let cells = 0, changedCells = 0, keptWhole = 0;
  for (const mode of MODES) {
    const game = mode === "game";
    for (const hold of STATES) {
      for (const blank of ["", ...BLANKS]) {
        const o = {
          summary: `你約她週六，她說先聊聊。${blank}下次再約她。`,
          watchouts: [
            `${WATCHOUT}${blank}你再激她一下。`,
            `${blank}下次再約她。`,
          ],
          suggestedLine: `${blank}過兩天再約她一次。${blank}`,
          nextInviteMove: `${NEXT_MOVE}${blank}過兩天再約她一次。`,
          ...(game
            ? {
              gameBreakdown: {
                nextFirstLine: `${blank}下次直接約她。`,
                inviteDirection:
                  `${DIRECTION}${blank}過兩天再約她一次。${blank}`,
              },
            }
            : {}),
        };
        const base: SideOptions = {
          mode,
          hold,
          drafts: many(debriefDraft(game)),
        };
        // 存著的那一張：把這幾格直接放進存檔（不管守門收不收，重播都會原樣送）。
        const stored = await storedDebrief(base);
        stored.card = {
          ...stored.card,
          ...o,
          ...(game
            ? {
              gameBreakdown: {
                ...stored.card.gameBreakdown,
                ...o.gameBreakdown,
              },
            }
            : {}),
        };
        for (const [path, callsModel, shape] of DEBRIEF_PATHS) {
          const where = `拆解卡 ${mode} ${hold} ${path} ${
            JSON.stringify(blank)
          }`;
          const shaped = shape(stored);
          const ask = (env: Record<string, string>, app: Json) =>
            debrief({
              ...base,
              env,
              ...shaped,
              body: { ...app, ...shaped.body },
              drafts: many(debriefDraft(game, o)),
            });
          const off = await ask(AGENCY, {});
          const plain = await ask(ON, {});
          const held = await ask(ON, HELD_APP);
          assertEquals(plain.body, off.body, where);
          assertEquals(held.status, off.status, `${where}：狀態碼`);
          assertEquals(held.calls, off.calls, `${where}：發數`);
          assertEquals(
            JSON.stringify(held.rpcCalls),
            JSON.stringify(plain.rpcCalls),
            `${where}：RPC`,
          );
          identicalFaces(
            await ask(AGENCY, HELD_APP),
            off,
            `${where}／關著送了`,
          );
          cells++;
          if (held.status !== 200) {
            // 守門不收這種草稿（現寫的路）：跟基準一樣的錯誤回應。
            assertEquals(held.body, off.body, where);
            continue;
          }
          const changed = heldDifferences(held.json, plain.json, where);
          assertEquals(
            appAcceptsDebrief(held.json, mode),
            appAcceptsDebrief(off.json, mode),
            `${where}：App 收不收`,
          );
          if (!callsModel) {
            assert(appAcceptsDebrief(held.json, mode), where);
            if (hold === "not_now") {
              assertEquals(changed, [], where);
            } else {
              // 前面有正常句子的三格拿掉了教他約的那一句；整格只有教他約的句子與不可見
              // 字元的三格（第二則提醒、建議句、Game 的下次第一句）保留原文。
              assertEquals(changed, [
                "card.summary",
                "card.watchouts.0",
                "card.nextInviteMove",
                ...(game ? ["card.gameBreakdown.inviteDirection"] : []),
              ], where);
              assertEquals(held.card.watchouts[1], o.watchouts[1], where);
              assertEquals(held.card.suggestedLine, o.suggestedLine, where);
              keptWhole += 2;
              if (game) {
                assertEquals(
                  held.card.gameBreakdown.nextFirstLine,
                  o.gameBreakdown!.nextFirstLine,
                  where,
                );
                keptWhole++;
              }
            }
          }
          if (changed.length > 0) changedCells++;
        }
      }
    }
  }
  assertEquals(cells, 2 * 3 * 9 * 4);
  assert(changedCells >= 2 * 2 * 9 * 2, `${changedCells}`);
  console.log(
    `PR 8 收尾・拆解卡不可見字元：${cells} 格，回應少幾句的 ${changedCells} 格、保留原文的欄位 ${keptWhole} 個；App 拒收 0`,
  );
});

// ── PR 8 收尾：預取提示的扣點綁定結算回來的那一份 ──
Deno.test("PR 8 收尾・正式 SQL 的事實（釘住）：結算預取提示的 RPC 只用使用者、場次、請求編號找那一列，沒有內容或版本條件；存檔的 costDeducted 是它照實際扣了沒有寫的；已結算的那一列原樣重播、這一次不扣", async () => {
  const sql = await Deno.readTextFile(
    new URL(
      "../../migrations/20260711120000_practice_hint_prefetch.sql",
      import.meta.url,
    ),
  );
  const start = sql.indexOf(
    "CREATE OR REPLACE FUNCTION public.settle_prefetched_practice_hint(",
  );
  const end = sql.indexOf(
    "CREATE OR REPLACE FUNCTION public.discard_prefetched_practice_hint(",
  );
  assert(start > 0 && end > start);
  const settle = sql.slice(start, end);
  // 之後的 migration 沒有再重新定義它（有的話這裡的事實要重查）。
  for await (
    const entry of Deno.readDir(new URL("../../migrations/", import.meta.url))
  ) {
    if (entry.name === "20260711120000_practice_hint_prefetch.sql") continue;
    const other = await Deno.readTextFile(
      new URL(`../../migrations/${entry.name}`, import.meta.url),
    );
    assert(
      !other.includes(
        "CREATE OR REPLACE FUNCTION public.settle_prefetched_practice_hint(",
      ),
      entry.name,
    );
  }
  // 參數只有這九個：沒有可以拿來比對內容的指紋、版本或寫入權杖。
  const params = settle.slice(0, settle.indexOf("RETURNS TABLE")).match(
    /p_\w+/gu,
  );
  assertEquals(params, [
    "p_user_id",
    "p_session_id",
    "p_request_id",
    "p_charge_quota",
    "p_max_hints",
    "p_max_replies",
    "p_monthly_limit",
    "p_daily_limit",
    "p_expected_ai_count",
  ]);
  // 找那一列的條件。
  assert(
    /FROM public\.practice_hint_requests AS r\s+WHERE r\.user_id = p_user_id\s+AND r\.session_id = p_session_id\s+AND r\.request_id = p_request_id\s+FOR UPDATE;/u
      .test(settle),
  );
  // 已結算：原樣重播、不扣。
  assert(
    /IF v_request\.state = 'settled' THEN\s+new_hint_count := v_session\.hint_count;\s+did_charge := FALSE;\s+stored_result := v_request\.result;/u
      .test(settle),
  );
  // 這一次結算：扣不扣照傳入的旗標，存檔的 costDeducted 跟著它。
  assert(settle.includes("did_charge := p_charge_quota;"));
  assert(
    /v_final_result := v_request\.result \|\| jsonb_build_object\(\s+'costDeducted', CASE WHEN did_charge THEN 1 ELSE 0 END,/u
      .test(settle),
  );
});

Deno.test("PR 8 收尾・預取結算決策表（新版請求、她明確拒絕過或還在意 × 新手與 Game × 兩條領走的路 × 領之前讀到的兩種 × 結算回來的兩種 × 那一列結算時的三種狀態）：扣不扣照領之前讀到的那一份（跟改之前一樣），送什麼照結算回來的那一份——扣了就有可貼句（過濾後沒卡就送原稿整份），沒扣就只有一句方向；比基準多扣 0；舊版請求與測試帳號每一格跟改之前相同", async () => {
  type Kind = "cards" | "inviting";
  const TEXTS: Record<Kind, [string, string][]> = {
    // [領之前讀到的, 結算回來的另一份]
    cards: [[FINE, FINE_2], ["先聊她的貓就好，牠叫什麼名字？", FINE]],
    inviting: [[INVITING, INVITING_2], [INVITING_2, INVITING]],
  };
  const KINDS: Kind[] = ["cards", "inviting"];
  /** 那一列在結算時的狀態：這一次結算、別的請求已結算且扣了、別的請求已結算但沒扣。 */
  const AT_SETTLE = ["prefetched", "settled-paid", "settled-free"] as const;
  let cells = 0, mismatched = 0, oldCells = 0, testCells = 0;
  const table: string[] = [];
  for (const mode of MODES) {
    for (const hold of HOLDS) {
      for (const via of ["進來就讀到", "搶寫入權時才發現"] as const) {
        for (const read of KINDS) {
          for (const settled of KINDS) {
            for (const same of read === settled ? [true, false] : [false]) {
              for (const at of AT_SETTLE) {
                const readResult = storedResult(TEXTS[read][0], {}, mode);
                const settledResult = same
                  ? readResult
                  : storedResult(TEXTS[settled][1], {}, mode);
                const atSettle = {
                  state: at === "prefetched" ? "prefetched" : "settled",
                  result: at === "prefetched" ? settledResult : {
                    ...settledResult,
                    costDeducted: at === "settled-paid" ? 1 : 0,
                    hintUsedCount: 1,
                  },
                };
                const more = {
                  ...(via === "進來就讀到"
                    ? rowOf(readResult, "prefetched")
                    : viaClaim(readResult, "prefetched")),
                  hintRequestAtSettle: atSettle,
                };
                const ask = (
                  env: Record<string, string>,
                  app: Json,
                  email?: string,
                ) =>
                  hint({
                    mode,
                    hold,
                    env: { ...env, ...PREFETCH },
                    body: { ...app, requestId: "press-1", prefetch: false },
                    drafts: [],
                    more,
                    email,
                  });
                const where =
                  `${mode} ${hold} ${via} 讀到${read} 結算${settled}${
                    same ? "（同一份）" : "（另一份）"
                  } ${at}`;
                const off = await ask(AGENCY, NEW_APP);
                const on = await ask(ON, NEW_APP);
                assertEquals(
                  [on.status, off.status],
                  [200, 200],
                  where + on.body,
                );
                assertEquals(on.calls, 0, where);
                assertEquals(on.rpcs, off.rpcs, where);
                const flag = charges(on);
                // 扣點旗標照領之前讀到的那一份：只剩方向就不扣；絕不比基準多扣。
                assertEquals(flag, [read === "cards"], where);
                assertEquals(charges(off), [true], where);
                const didCharge = at === "prefetched" && flag[0];
                const paid = didCharge || at === "settled-paid";
                assertEquals(on.json.costDeducted, didCharge ? 1 : 0, where);
                const sentTexts = TEXTS[settled][same ? 0 : 1];
                const got = on.texts.length === 0
                  ? "一句方向"
                  : on.texts.length === 2 && settled === "inviting"
                  ? "原稿整份"
                  : "過濾後的卡";
                // 決策表。
                const want = paid
                  ? (settled === "cards" ? "過濾後的卡" : "原稿整份")
                  : "一句方向";
                assertEquals(got, want, where);
                if (got === "一句方向") {
                  assertEquals(on.json.replies, [], where);
                  assertEquals(on.json.noPasteableKind, "guidance", where);
                  assertEquals(
                    on.json.noPasteableReason,
                    HOLD_GUIDANCE[hold],
                    where,
                  );
                } else {
                  assertEquals(on.texts, sentTexts, where);
                  assert(!("noPasteableKind" in on.json), where);
                  assert(!("noPasteableReason" in on.json), where);
                  // 有卡的回應跟關著只差用量三格（原稿整份、或本來就不用過濾的卡）。
                  const strip = (json: Json) =>
                    JSON.stringify({
                      ...json,
                      ...Object.fromEntries(USAGE_KEYS.map((k) => [k, 0])),
                    });
                  assertEquals(strip(on.json), strip(off.json), where);
                }
                // 兩條硬規則：扣了就有可貼句；沒扣就沒有卡。
                assertEquals(on.texts.length > 0, paid, where);
                // 兩次讀到同一份、這一次結算：跟改這裡之前的行為一樣（落在「照常」那幾格）。
                if (same && at === "prefetched") {
                  assertEquals(
                    got,
                    read === "cards" ? "過濾後的卡" : "一句方向",
                    where,
                  );
                } else if (
                  got !== (settled === "cards" ? "過濾後的卡" : "一句方向")
                ) mismatched++;
                table.push(
                  `${read}→${settled}${same ? "＝" : "≠"} ${at}：旗標${
                    flag[0] ? "扣" : "不扣"
                  }、實際${paid ? "有扣" : "沒扣"} → ${got}`,
                );
                cells++;
                // 舊版請求（沒送新欄位）：每一面跟關著逐位元組相同。
                for (const app of [MID_APP, OLD_APP]) {
                  identicalFaces(
                    await ask(ON, app),
                    await ask(AGENCY, app),
                    `${where}／舊版`,
                  );
                  oldCells++;
                }
                // 測試帳號（一律不扣）：照過濾後的那一份送，不套決策表。
                const tester = await ask(ON, NEW_APP, TEST_EMAILS[0]);
                assertEquals(charges(tester), [false], where);
                assertEquals(
                  tester.texts,
                  settled === "cards" ? sentTexts : [],
                  `${where}／測試帳號`,
                );
                testCells++;
              }
            }
          }
        }
      }
    }
  }
  // 讀到 × 結算：同種同一份 2、同種另一份 2、不同種 2 ＝ 6；× 三種結算狀態 ＝ 18。
  assertEquals(cells, 2 * 2 * 2 * 18);
  assertEquals([oldCells, testCells], [cells * 2, cells]);
  assert(mismatched > 0);
  console.log(
    `PR 8 收尾・預取結算決策表：${cells} 格（其中送出的內容因為實際扣點而改的 ${mismatched} 格）、舊版 ${oldCells} 格、測試帳號 ${testCells} 格；多扣 0、扣了沒卡 0、沒扣有卡 0\n` +
      [...new Set(table)].map((line) => `  ${line}`).join("\n"),
  );
});
