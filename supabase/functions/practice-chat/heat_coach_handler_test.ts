// 升溫改版 PR 8（PRACTICE_HEAT_RESPONSE）：提示和拆解卡的指令跟著一致——接線。
//
// 主審兩輪後這一刀收斂成「只改送給模型的指令」。從 handler 進，守兩件事：
// 1. 開著時送給模型的字照她現在的狀態寫（換掉的幾句、她不談邀約時多的那幾行；只讀這位
//    角色自己的存檔；一般模式不變）。
// 2. 模型回來以後的每一件事跟關著時一模一樣：模型回同樣的字時，回應、每一筆 RPC 的參數
//    （含寫進存檔的那一份）、叫模型的次數、log（只差記指令字數的那一格）逐位元組相同。
//    主審兩輪抓到的案例都放在這裡當回歸。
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
import { buildHintMessages, REFUSED_TOPIC_GUIDANCE } from "./hint.ts";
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
    texts: (json.replies ?? []).map((r: Json) => r?.text) as string[],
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
const STORED_REPLIES = (texts: string[]) =>
  texts.map((text, i) => ({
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
  }));
const storedResult = (texts: string[], more: Json = {}): Json => ({
  replies: STORED_REPLIES(texts),
  coaching: "她想先聊聊；先接她的話。下次再約她。",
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
    ...(state === "settled" ? {} : {
      // 假的資料庫照實回那一份（這條路沒有先讀到那一列，替身自己組不出來）。
      settle_prefetched_practice_hint: [{
        data: {
          new_hint_count: 1,
          did_charge: true,
          stored_result: { ...result, costDeducted: 1, hintUsedCount: 1 },
          stored_charged: true,
        },
      }],
    }),
  },
});
const HINT_PATHS: [
  string,
  boolean,
  (texts: string[]) => { body: Json; more?: Json },
][] = [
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
  ["領走預先準備的", false, (texts) => ({
    body: { requestId: "press-1", prefetch: false },
    more: rowOf(storedResult(texts), "prefetched"),
  })],
  ["已付過再拿", false, (texts) => ({
    body: { requestId: "press-1", prefetch: false },
    more: rowOf(storedResult(texts, { costDeducted: 1 }), "settled"),
  })],
  ["搶寫入權時才發現有預先準備的", false, (texts) => ({
    body: { requestId: "press-2", prefetch: false },
    more: viaClaim(storedResult(texts), "prefetched"),
  })],
  ["搶寫入權時才發現已付過", false, (texts) => ({
    body: { requestId: "press-2", prefetch: false },
    more: viaClaim(storedResult(texts, { costDeducted: 1 }), "settled"),
  })],
];
/** 存檔的三種狀態：還在意、明確拒絕過、存檔沒記到什麼（他剛約、她先保留——這一種不讀）。 */
const STATES: InviteHold[] = ["wary", "declined", "not_now"];
const DRAFTS: [string, string, string][] = [
  ["兩張都能用", FINE, FINE_2],
  ["有一張在約", INVITING, FINE],
  ["全部在約", INVITING, INVITING_2],
  ["說她嘴硬", TWISTING, FINE],
];

// ── 開著：只有送給模型的字變 ──
Deno.test("提示的每一條路 × 新手與 Game × 存檔的三種狀態 × 模型寫的四種（都能用、有一張在約、全部在約、說她嘴硬）× 三代請求：開著時模型回來以後跟關著一模一樣（回應、每一筆 RPC 含存檔、叫模型的次數、log 除了指令字數）；有叫模型的路，送給模型的字真的變", async () => {
  let compared = 0, changed = 0;
  for (const mode of MODES) {
    for (const [path, callsModel, shape] of HINT_PATHS) {
      for (const [written, warmUp, steady] of DRAFTS) {
        for (const hold of STATES) {
          for (const app of [NEW_APP, MID_APP, OLD_APP]) {
            const where = `${mode} ${path} ${written} ${hold} ${
              JSON.stringify(app)
            }`;
            const { body, more } = shape([warmUp, steady]);
            const ask = (env: Record<string, string>) =>
              hint({
                mode,
                hold,
                env: { ...env, ...PREFETCH },
                body: { ...app, ...body },
                drafts: many(draft(mode, warmUp, steady)),
                more,
              });
            const on = await ask(ON), off = await ask(AGENCY);
            assertEquals(off.status, 200, where + off.body);
            const sentChanged = sameAfterModel(seen(on), seen(off), where);
            assertEquals(sentChanged, callsModel, `${where}：送給模型的字`);
            assertEquals(on.calls > 0, callsModel, where);
            compared++;
            if (sentChanged) changed++;
          }
        }
      }
    }
  }
  // 新手與 Game × 7 條路 × 4 種回答 × 存檔的三種狀態 × 三代請求。
  assertEquals(compared, 2 * 7 * 4 * 3 * 3);
  assertEquals(changed, 2 * 3 * 4 * 3 * 3);
});

Deno.test("拆解卡 × 請求與帳本九種模式組合 × 存檔的三種狀態 × 模型寫的三種（沒在約、建議句在約、整張都在教他約）：開著時模型回來以後跟關著一模一樣、都是一發；帳本是新手或 Game 時送給模型的字真的變，帳本是一般模式時一個字都不變", async () => {
  let compared = 0;
  for (const requested of ALL_MODES) {
    for (const ledgerMode of ALL_MODES) {
      const game = ledgerMode === "game";
      const cards: [string, Record<string, unknown>][] = [
        ["沒在約", {}],
        ["建議句在約", { suggestedLine: INVITING }],
        ["整張都在教他約", {
          suggestedLine: INVITING,
          watchouts: [
            "她說「也太快了吧 先聊聊」，下次直接約她週六下午喝咖啡。",
          ],
          nextInviteMove: "下次直接約她週六見面。過兩天再約她一次。",
          ...(game
            ? {
              gameBreakdown: {
                nextFirstLine: INVITING_2,
                inviteDirection: "下次直接約她週日吃拉麵。再邀她一次。",
              },
            }
            : {}),
        }],
      ];
      for (const [written, o] of cards) {
        for (const hold of STATES) {
          const where =
            `請求 ${requested}／帳本 ${ledgerMode} ${written} ${hold}`;
          const ask = (env: Record<string, string>) =>
            debrief({
              mode: requested,
              ledgerMode,
              hold,
              env,
              drafts: many(debriefDraft(game, o)),
            });
          const on = await ask(ON), off = await ask(AGENCY);
          assertEquals([off.status, off.calls], [200, 1], where + off.body);
          const sentChanged = sameAfterModel(seen(on), seen(off), where);
          assertEquals(sentChanged, ledgerMode !== "standard", where);
          // 三支開關全開也一樣。
          const all = { ...ON, ...SCORING, PRACTICE_PROBE_REMINDER: "true" };
          const scoring = { ...AGENCY, ...SCORING };
          sameAfterModel(seen(await ask(all)), seen(await ask(scoring)), where);
          compared++;
        }
      }
    }
  }
  assertEquals(compared, 9 * 3 * 3);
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

// ── 主審兩輪抓到的案例（回歸）──
Deno.test("主審第 1 輪・跨版本 16 格（兩種舊版請求 × 新手與 Game × 開關兩態 × 已結算與預取）：開著、新版請求寫進存檔的那一份跟關著時逐位元組相同；舊版請求拿到兩句、沒有新欄位，每一面跟基準一樣", async () => {
  let cells = 0;
  for (const mode of MODES) {
    const drafts = many(draft(mode, INVITING, INVITING_2));
    for (const state of ["settled", "prefetched"] as const) {
      const write = async (env: Record<string, string>) => {
        const r = await hint({
          mode,
          env: { ...env, ...PREFETCH },
          body: {
            ...NEW_APP,
            requestId: "press-1",
            prefetch: state === "prefetched",
          },
          drafts,
        });
        assertEquals(r.status, 200, r.body);
        return r.rpcCalls.find((c) => c.fn === "record_practice_hint")!
          .params.p_result as Json;
      };
      const kept = await write(ON), base = await write(AGENCY);
      assertEquals(JSON.stringify(kept), JSON.stringify(base), mode + state);
      assertEquals(kept.replies.length, 2);
      for (const field of ["noPasteableKind", "inviteChecked"]) {
        assert(!(field in kept), field);
      }
      for (const body of [MID_APP, OLD_APP]) {
        for (const env of [ON, AGENCY]) {
          const where = `${mode} ${state} ${JSON.stringify(body)}`;
          const take = (result: Json, withEnv: Record<string, string>) =>
            hint({
              mode,
              env: { ...withEnv, ...PREFETCH },
              body: { ...body, requestId: "press-1", prefetch: false },
              drafts,
              more: rowOf(result, state),
            });
          const got = await take(kept, env), want = await take(base, AGENCY);
          assertEquals(got.texts, [INVITING, INVITING_2], where);
          for (const field of ["noPasteableKind", "inviteChecked"]) {
            assert(!(field in got.json), where + field);
          }
          assertEquals(sameAfterModel(seen(got), seen(want), where), false);
          cells++;
        }
      }
    }
  }
  assertEquals(cells, 16);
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

Deno.test("主審第 2 輪・第一發全部在約（或說她嘴硬），第二發回沒有根據的 noPasteableReason 或兩句旁白：開著跟關著一樣收第一發、兩句照給、只叫一次模型；存進去的也一樣，最舊版請求再拿仍是兩句", async () => {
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
          const where = `${mode} ${first[0]} ${second.slice(0, 30)}`;
          const ask = (env: Record<string, string>) =>
            hint({
              mode,
              env: { ...env, ...PREFETCH },
              body: { ...app, requestId: "press-1", prefetch: false },
              drafts: [draft(mode, first[0], first[1]), ...many(second)],
            });
          const on = await ask(ON), off = await ask(AGENCY);
          sameAfterModel(seen(on), seen(off), where);
          if (off.status !== 200) continue;
          assertEquals(on.texts, off.texts, where);
          const result = on.rpcCalls.find((c) =>
            c.fn === "record_practice_hint"
          )!.params.p_result as Json;
          // 最舊版請求（收不下空提示）再拿：跟基準一樣。
          const again = (env: Record<string, string>) =>
            hint({
              mode,
              env: { ...env, ...PREFETCH },
              body: { requestId: "press-1", prefetch: false },
              drafts: [],
              more: rowOf(result, "settled"),
            });
          const later = await again(ON), laterOff = await again(AGENCY);
          sameAfterModel(seen(later), seen(laterOff), where);
          assertEquals(later.texts, on.texts, where);
        }
      }
    }
  }
});

Deno.test("主審第 2 輪・拆解卡 JSON 長度 4,001（建議句在約、revisedEvidenceQuote 補到剛好超過上限），第二發一樣、出錯或空物件：開著跟關著一模一樣（狀態、發數、落帳）；4,000 也一樣", async () => {
  for (const mode of MODES) {
    const game = mode === "game";
    const sized = (length: number) => {
      const make = (pad: number) =>
        debriefDraft(game, {
          suggestedLine: INVITING,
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
        sameAfterModel(seen(on), seen(off), where);
      }
    }
  }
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

Deno.test("期限回歸（主審的三個輸入：她最後一則 500 個「傳」；玩家連發 42 則各 500 個「你」；正常交替 20 輪、玩家每則「你,」× 250）：存檔指紋與場次吻合、沒有既存拒絕，剩餘時間貼著 3 秒邊界——新手與 Game 的提示與拆解卡，開著跟關著一樣一發 200，回應、每一筆 RPC、發數相同", async () => {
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
  let cells = 0;
  for (const [name, turns] of HEAVY_INPUTS) {
    for (const mode of MODES) {
      for (const kind of ["hint", "debrief"] as const) {
        const where = `${name} ${mode} ${kind}`;
        const ask = (env: Record<string, string>) => {
          const o: SideOptions = {
            mode,
            turns,
            hold: null,
            env,
            drafts: many(
              kind === "hint"
                ? draft(mode, FINE, FINE_2, LONG_COACHING[mode])
                : LONG_CARD(mode === "game"),
            ),
            // 提示總期限 35 秒、拆解卡 45 秒；留 3,040 毫秒（門檻 3,000）。
            more: {
              monotonicNow: clockLeaving(kind === "hint" ? 35000 : 45000, 3040),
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
  assertEquals(cells, 12);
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
