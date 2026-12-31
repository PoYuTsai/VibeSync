// 提示：App 一定拒收的那一份不扣點——接線（`handler.ts` 用 `hint_app_contract.ts`）。
//
// 修的問題：模型回的可貼句、卡片標題或講評只有 U+0085 這種字時，伺服器的 trim() 當成有字，
// 照樣回 200、扣 1 點；App 的 trim() 當成空的，整份丟掉（`malformed_hint`）。使用者被扣點卻
// 什麼都沒拿到。預先寫好、之後領走的草稿也一樣（含存檔裡本來就有空字串的舊草稿）。
//
// 從 handler 進，守這張表（存檔與模型都是假的，`handler_test_fake.ts`）。判斷只有一道，放在
// 要扣聊天額度的那一刻（現寫落帳前、領走結算前）；選哪一發、預先寫存什麼、補救都不動。
//
// | 情況 | 修正後 |
// | --- | --- |
// | 這一次送出去的那一份 App 收得下 | 跟修正前一樣 |
// | App 拒收、這次本來就不扣聊天額度（預先寫、測試帳號、只給一句方向） | 跟修正前一樣 |
// | 現寫：收下的那一發 App 拒收、這次會扣點 | 不落帳、不扣點、放掉寫入權，回既有的 503；不換下一發 |
// | 領走預先寫好的、那一份 App 拒收、這次會扣點 | 不領走、不扣點、不算一顆、存檔不動，回既有的 503 |
// | 領走時請求的輪次已經過期 | 照舊交給結算 RPC（409） |
// | 已付過再拿（之前已扣過） | 不變 |
//
// 不新增開關、不新增回應形狀、不多叫模型。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import { hintBody, ledger, run, validHintJson } from "./handler_test_fake.ts";
import { heatSessionKey, heatTurnKeys } from "./heat_response.ts";
import { hintRejectedByApp } from "./hint_app_contract.ts";
import type { PracticeTurn } from "./validate.ts";

// deno-lint-ignore no-explicit-any
type Json = any;
type Mode = "beginner" | "game";

const AGENCY = { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" };
const PREFETCH = { PRACTICE_HINT_PREFETCH_ENABLED: "true" };
/** 開關的四種組合：這個修正不看開關，每一種都要成立。 */
const ENVS: [string, Record<string, string>][] = [
  ["全關", AGENCY],
  ["計分開", { ...AGENCY, PRACTICE_HEAT_SCORING: "true" }],
  ["回應開", { ...AGENCY, PRACTICE_HEAT_RESPONSE: "true" }],
  ["都開", {
    ...AGENCY,
    PRACTICE_HEAT_SCORING: "true",
    PRACTICE_HEAT_RESPONSE: "true",
  }],
];
const MODES: Mode[] = ["beginner", "game"];
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  game: "practice_girl_004",
};
const NEW_APP = { acceptsGuidanceOnlyHint: true, acceptsNoPasteableHint: true };
const MID_APP = { acceptsNoPasteableHint: true };
const OLD_APP = {};
const APPS: [string, Json][] = [
  ["新版", NEW_APP],
  ["只收得下空提示", MID_APP],
  ["舊版", OLD_APP],
];
const SESSION = heatSessionKey("session-1");
const ASKED: PracticeTurn[] = [
  { role: "user", text: "週六下午一起喝咖啡？" },
  { role: "ai", text: "也太快了吧 先聊聊" },
];
const INVITING = "那這週六下午一起喝咖啡？";
/** 主審用的那一句：康熙部首的「門口見」。 */
const KANGXI = "\u2F28\u2F1D\u2F92";
const FINE = "哈 那先聊聊，妳週末通常都睡到幾點？";
const FINE_2 = "收到，先聊聊就好，妳平常放假都在做什麼？";
const COACHING: Record<Mode, string> = {
  beginner: "她說「也太快了吧 先聊聊」；先接住她想先聊聊的感受，再問她的週末。",
  game:
    "Game 心法：她說「也太快了吧 先聊聊」，現在還沒有邀約窗口。速約任務：先接她想先聊聊的感受，因為先讓她放鬆，再看是否出現邀約窗口。",
};
/** App 當成空的、伺服器的 trim() 卻當成有字的：都含 U+0085。 */
const APP_ONLY_BLANKS = ["\u0085", " \u0085 ", "\u0085\u3000\u0085"];
const codeOf = (text: string) =>
  [...text].map((char) =>
    `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`
  ).join(" ");

interface Content {
  warmUp?: string;
  steady?: string;
  coaching?: string;
  warmUpLabel?: string;
  steadyLabel?: string;
}
const draft = (mode: Mode, c: Content = {}) =>
  validHintJson({
    warmUp: FINE,
    steady: FINE_2,
    coaching: COACHING[mode],
    ...c,
  });
const many = <T>(value: T, n = 4): T[] =>
  Array.from({ length: n }, () => value);

/** 這位角色自己的存檔：declined＝她明確拒絕過（不談邀約）；null＝沒有在意的事。 */
const styleFor = (hold: "declined" | null) => ({
  version: 1,
  priorDecline: hold === "declined",
  recentActs: [],
  ...(hold === "declined" ? { declinedIn: SESSION } : {}),
  heatBefore: {
    at: heatTurnKeys(ASKED).now,
    session: SESSION,
    stage: "building_familiarity",
    repairing: false,
  },
});

interface Ask {
  mode: Mode;
  env: Record<string, string>;
  hold?: "declined" | null;
  body?: Json;
  drafts?: (string | Error)[];
  more?: Json;
}
async function hint(o: Ask) {
  const lines: string[] = [], log = console.log, warn = console.warn;
  console.log = (...x: unknown[]) => {
    lines.push(x.map(String).join(" "));
  };
  console.warn = console.log;
  try {
    const { state, response, json } = await run(
      {
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: o.mode,
          hint_count: 0,
          temperature_score: 90,
          familiarity_score: 80,
        }),
        thread: {
          profile_id: GIRL[o.mode],
          practice_mode: o.mode,
          temperature_score: 90,
          familiarity_score: 80,
          recent_facts: {
            source: "practice_chat",
            aiTurnCount: 3,
            replyStyle: styleFor(o.hold ?? null),
            conversationAgency: {
              ...INITIAL_CONVERSATION_AGENCY_STATE,
              askedAboutUser: true,
            },
          },
        },
        ...(o.mode === "game"
          ? { drawEvents: [{ profile_id: GIRL.game }] }
          : {}),
        env: { ...o.env, ...PREFETCH },
        claudeReplies: o.drafts ?? [],
        ...o.more,
      },
      hintBody({
        practiceMode: o.mode,
        profileId: GIRL[o.mode],
        visiblePracticeThreadId: "thread-visible-1",
        turns: ASKED,
        ...o.body,
      }),
    ) as Json;
    const rpcs = state.rpcCalls as Json[];
    const paid = rpcs.filter((c) =>
      c.fn === "record_practice_hint" ||
      c.fn === "settle_prefetched_practice_hint" ||
      c.fn === "record_legacy_practice_hint_replacement"
    );
    return {
      status: response.status as number,
      json,
      texts: (Array.isArray(json.replies) ? json.replies : []).map((r: Json) =>
        r?.text
      ) as string[],
      calls: state.claudeCalls.length as number,
      rpcs: rpcs.map((c) => c.fn as string),
      /** 記下或領走提示的每一筆：扣不扣聊天額度。 */
      paid: paid.map((c) => c.params.p_charge_quota as boolean),
      stored: paid.map((c) => c.params.p_result as Json),
      released: rpcs.filter((c) => c.fn === "release_practice_hint_generation")
        .length,
      /** 寫進資料表的（ai_logs 的觀測列除外）。 */
      writes: [...state.inserts, ...state.updates, ...state.upserts].filter((
        w: Json,
      ) => w.table !== "ai_logs").length as number,
      lines,
    };
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

const UNREADABLE = {
  error: "practice_hint_generation_retryable",
  retryable: true,
  failureReason: "content",
};
const TEST_ACCOUNT = {
  user: { id: "user-1", email: "vibesync.test@gmail.com" },
};
/** 模型寫得出來、App 一定拒收的每一格 × 三種只有 App 當成空的字。 */
const UNREADABLE_DRAFTS: [string, Content][] = APP_ONLY_BLANKS.flatMap((
  blank,
): [string, Content][] => [
  [`升溫那一張是 ${codeOf(blank)}`, { warmUp: blank }],
  [`穩住那一張是 ${codeOf(blank)}`, { steady: blank }],
  [`兩張都是 ${codeOf(blank)}`, { warmUp: blank, steady: blank }],
  [`講評是 ${codeOf(blank)}`, { coaching: blank }],
  [`升溫的標題是 ${codeOf(blank)}`, { warmUpLabel: blank }],
  [`穩住的標題是 ${codeOf(blank)}`, { steadyLabel: blank }],
  [`康熙部首的門口見＋${codeOf(blank)}`, { warmUp: KANGXI, steady: blank }],
  [`${codeOf(blank)}＋在約`, { warmUp: blank, steady: INVITING }],
]);

Deno.test("現寫（有無請求編號）× 新手與 Game × 開關四種 × 三種請求 × 模型寫的 24 種（可貼句、標題、講評只有 U+0085 這類字；含主審的「邀約句／康熙部首門口見搭 U+0085」）：一般帳號——回既有的 503（提示產不出來）、不落帳、不扣點、放掉寫入權一次；測試帳號（本來就不扣點）——照舊 200、算一顆、不扣", async () => {
  let blocked = 0;
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const [appName, app] of APPS) {
        for (const id of [{}, { requestId: "press-1", prefetch: false }]) {
          for (const [name, content] of UNREADABLE_DRAFTS) {
            const where = `${mode} ${envName} ${appName} ${
              JSON.stringify(id)
            } ${name}`;
            const body = { ...app, ...id };
            const drafts = many(draft(mode, content));
            const r = await hint({ mode, env, body, drafts });
            assertEquals([r.status, r.json], [503, UNREADABLE], where);
            assertEquals([r.paid, r.released], [[], 1], where);
            assert(r.calls <= 2, where);
            assert(
              r.lines.some((line) =>
                line.includes("practice_chat_hint_unreadable_not_charged")
              ),
              where,
            );
            blocked++;
            // 測試帳號：這一顆本來就不扣聊天額度，不擋（跟修正前一樣）。
            const free = await hint({
              mode,
              env,
              body,
              drafts,
              more: TEST_ACCOUNT,
            });
            assertEquals(free.status, 200, where);
            assertEquals([free.paid, free.calls], [[false], r.calls], where);
            assertEquals(free.json.costDeducted, 0, where);
          }
        }
      }
    }
  }
  assertEquals(blocked, 2 * 4 * 3 * 2 * 24);
});

Deno.test("現寫被擋下時的 RPC 序列：跟「兩發都寫不出來」的 503 同一串（讀用量、搶寫入權、記模型頻率、放掉寫入權），沒有落帳那一支、沒有存草稿、沒有寫任何資料表（觀測列除外）；選哪一發不變——第一發 App 拒收、第二發正常時收下的還是第一發，只叫模型一次", async () => {
  for (const [, env] of ENVS) {
    for (const id of [{}, { requestId: "press-1", prefetch: false }]) {
      const body = { ...MID_APP, ...id };
      const blocked = await hint({
        mode: "beginner",
        env,
        body,
        drafts: [draft("beginner", { steady: "\u0085" }), draft("beginner")],
      });
      assertEquals([blocked.status, blocked.json], [503, UNREADABLE]);
      assertEquals([blocked.calls, blocked.paid, blocked.writes], [1, [], 0]);
      assertEquals(blocked.rpcs, [
        "prepare_practice_subscription_usage",
        "claim_practice_hint_generation",
        "increment_model_usage",
        "release_practice_hint_generation",
      ]);
      const failed = await hint({
        mode: "beginner",
        env,
        body,
        drafts: ["not json", "{"],
      });
      assertEquals(failed.status, 503);
      assertEquals(failed.json.error, "practice_hint_generation_retryable");
      assertEquals(failed.rpcs, blocked.rpcs);
      assertEquals(failed.writes, 0);
    }
  }
});

Deno.test("不多擋：看不見、但 App 的 trim() 不清的字（U+200B／U+2060／U+2800／U+3164）與前後夾著 U+0085 的正常句子，照舊第一發就收、扣 1 點、原字送出（App 收得下）", async () => {
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const blank of ["\u200B", "\u2060", "\u2800", "\u3164"]) {
        const where = `${mode} ${envName} ${codeOf(blank)}`;
        const r = await hint({
          mode,
          env,
          body: { ...MID_APP, requestId: "press-1", prefetch: false },
          drafts: many(draft(mode, { steady: blank })),
        });
        assertEquals(r.status, 200, where + JSON.stringify(r.json));
        assertEquals([r.texts, r.paid], [[FINE, blank], [true]], where);
        assertEquals(hintRejectedByApp(r.json), null, where);
      }
      const padded = await hint({
        mode,
        env,
        body: { ...MID_APP, requestId: "press-1", prefetch: false },
        drafts: many(
          draft(mode, { warmUp: `\u0085${FINE}`, steady: `${FINE_2}\u0085` }),
        ),
      });
      assertEquals(padded.status, 200, `${mode} ${envName}`);
      // 伺服器存的、送的都是模型的原字（U+0085 還在）；App 自己會清掉頭尾。
      assertEquals(padded.texts, [`\u0085${FINE}`, `${FINE_2}\u0085`]);
      assertEquals(padded.paid, [true]);
      assertEquals(hintRejectedByApp(padded.json), null);
    }
  }
});

Deno.test("預先寫的那一發 × 新手與 Game × 開關四種 × 模型寫的 24 種：預先寫本身不扣點，不判——照舊回 ack、照舊存下模型寫的那一份（不打回、不擋）", async () => {
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const [name, content] of UNREADABLE_DRAFTS) {
        const where = `${mode} ${envName} ${name}`;
        const body = { ...MID_APP, requestId: "press-1", prefetch: true };
        const r = await hint({
          mode,
          env,
          body,
          drafts: many(draft(mode, content)),
        });
        assertEquals([r.status, r.json], [200, { prefetched: true }], where);
        assertEquals([r.paid, r.released], [[false], 0], where);
        // 存下來的就是 App 拒收的那一份：預先寫不判、不打回。
        assert(hintRejectedByApp(r.stored[0]) !== null, where);
      }
    }
  }
});

// ── 領走預先寫好的 ──
const decisionOf = (text: string, mode: Mode) => ({
  phase: "P3_RAPPORT",
  targetVariable: "rapport",
  move: "build_connection",
  inviteRoute: text === INVITING
    ? (mode === "game" ? "direct" : "direct_invite_ready")
    : (mode === "game" ? "build" : "not_ready"),
  rationale: "依本輪關係狀態選擇下一步。",
});
const storedResult = (mode: Mode, c: Content = {}, more: Json = {}): Json => ({
  replies: [
    {
      type: "warm_up",
      label: c.warmUpLabel ?? "升溫回覆",
      text: c.warmUp ?? FINE,
      decision: decisionOf(c.warmUp ?? FINE, mode),
    },
    {
      type: "steady",
      label: c.steadyLabel ?? "穩住回覆",
      text: c.steady ?? FINE_2,
      decision: decisionOf(c.steady ?? FINE_2, mode),
    },
  ],
  coaching: c.coaching ?? COACHING[mode],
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
/** 進來時還查不到那一列，搶寫入權時才知道已經有了。 */
const viaClaim = (result: Json, state: "prefetched" | "settled"): Json => ({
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
const CLAIMS: [string, (result: Json) => { body: Json; more: Json }][] = [
  ["領走預先準備的", (result) => ({
    body: { requestId: "press-1", prefetch: false },
    more: rowOf(result, "prefetched"),
  })],
  ["搶寫入權時才發現有預先準備的", (result) => ({
    body: { requestId: "press-2", prefetch: false },
    more: viaClaim(result, "prefetched"),
  })],
];
/** 存著的草稿裡 App 拒收的樣子：模型寫的（U+0085）與畸形的舊存檔（空字串、一般空白、缺欄）。 */
const UNREADABLE_STORED: [string, (mode: Mode) => Json][] = [
  ...[...APP_ONLY_BLANKS, "", "  \n\t\u3000"].flatMap((
    blank,
  ): [string, (mode: Mode) => Json][] => [
    [
      `穩住那一張是 ${JSON.stringify(blank)}`,
      (mode) => storedResult(mode, { steady: blank }),
    ],
    [
      `升溫那一張是 ${JSON.stringify(blank)}、另一張在約`,
      (mode) => storedResult(mode, { warmUp: blank, steady: INVITING }),
    ],
    [
      `講評是 ${JSON.stringify(blank)}`,
      (mode) => storedResult(mode, { coaching: blank }),
    ],
    [
      `標題是 ${JSON.stringify(blank)}`,
      (mode) => storedResult(mode, { warmUpLabel: blank }),
    ],
  ]),
  ["有一張沒有 decision", (mode) => {
    const stored = storedResult(mode);
    delete stored.replies[1].decision;
    return stored;
  }],
  ["三張可貼句", (mode) => {
    const stored = storedResult(mode);
    stored.replies.push(stored.replies[1]);
    return stored;
  }],
];

Deno.test("領走預先寫好的（兩條路）× 新手與 Game × 開關四種 × 舊版與只收得下空提示的請求 × 存著的 22 種 App 拒收的草稿：一般帳號——不領走、不扣點、不算一顆、不丟掉重寫、不叫模型、不寫任何資料表，回既有的 503；測試帳號（本來就不扣點）——照舊領走、p_charge_quota=false；存著的是正常的草稿時照舊領走、扣 1 點", async () => {
  let cells = 0;
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const [appName, app] of APPS.slice(1)) {
        for (const [path, shape] of CLAIMS) {
          for (const [name, stored] of UNREADABLE_STORED) {
            const where = `${mode} ${envName} ${appName} ${path} ${name}`;
            const { body, more } = shape(stored(mode));
            const r = await hint({
              mode,
              env,
              body: { ...app, ...body },
              more,
            });
            assertEquals([r.status, r.json], [503, UNREADABLE], where);
            assertEquals(
              [r.paid, r.calls, r.released, r.writes],
              [[], 0, 0, 0],
              where,
            );
            for (
              const fn of [
                "settle_prefetched_practice_hint",
                "discard_prefetched_practice_hint",
                "record_practice_hint",
                "claim_legacy_practice_hint_replacement",
              ]
            ) assert(!r.rpcs.includes(fn), `${where}：${fn}`);
            assert(
              r.lines.some((line) =>
                line.includes("practice_chat_hint_unreadable_not_charged")
              ),
              where,
            );
            const free = await hint({
              mode,
              env,
              body: { ...app, ...body },
              more: { ...more, ...TEST_ACCOUNT },
            });
            assertEquals([free.status, free.paid], [200, [false]], where);
            cells++;
          }
          // 對照：正常的草稿照舊。
          const { body, more } = shape(storedResult(mode));
          const ok = await hint({ mode, env, body: { ...app, ...body }, more });
          assertEquals(ok.status, 200, `${mode} ${envName} ${path}`);
          assertEquals([ok.texts, ok.paid], [[FINE, FINE_2], [true]]);
          assertEquals(ok.json.costDeducted, 1);
          assertEquals(hintRejectedByApp(ok.json), null);
        }
      }
    }
  }
  assertEquals(cells, 2 * 4 * 2 * 2 * 22);
});

Deno.test("領走時請求帶的輪次已經過期（expectedAiCount 跟帳本不同）：App 拒收的草稿也不在這裡擋，照舊交給結算 RPC——它回過期就是 409 practice_hint_stale（App 靠這個代碼停止重試）", async () => {
  for (const mode of MODES) {
    for (const [, env] of ENVS) {
      const { body, more } = CLAIMS[0][1](
        storedResult(mode, { steady: "\u0085" }),
      );
      const r = await hint({
        mode,
        env,
        body: { ...MID_APP, ...body, expectedAiCount: 2 },
        more: {
          ...more,
          rpc: {
            settle_prefetched_practice_hint: [{
              error: "PRACTICE_HINT_STALE",
            }],
          },
        },
      });
      assertEquals(
        [r.status, r.json],
        [409, { error: "practice_hint_stale" }],
      );
      assert(r.rpcs.includes("settle_prefetched_practice_hint"));
    }
  }
});

Deno.test("已付過再拿（之前已經扣過的那一份）：這次不扣點，照舊原樣回——不在這一刀的範圍", async () => {
  for (const mode of MODES) {
    for (const [, env] of ENVS) {
      const stored = storedResult(mode, { steady: "\u0085" }, {
        costDeducted: 1,
      });
      for (
        const shape of [
          {
            body: { requestId: "press-1", prefetch: false },
            more: rowOf(stored, "settled"),
          },
          {
            body: { requestId: "press-2", prefetch: false },
            more: viaClaim(stored, "settled"),
          },
        ]
      ) {
        const r = await hint({
          mode,
          env,
          body: { ...MID_APP, ...shape.body },
          more: shape.more,
        });
        assertEquals([r.status, r.texts], [200, [FINE, "\u0085"]]);
        assertEquals([r.paid, r.calls, r.json.costDeducted], [[], 0, 0]);
      }
    }
  }
});

Deno.test("她明確拒絕過、回應開著、新版請求：一張在約、另一張只有 U+0085——這一次送出去的是一句方向（App 收得下），現寫與領走都照舊算一顆、不扣聊天額度；同樣的內容整份照送的請求（舊版請求，或開關關著）不落帳、不扣點", async () => {
  const ON = ENVS[2][1], OFF = ENVS[0][1];
  for (const mode of MODES) {
    for (const blank of APP_ONLY_BLANKS) {
      const content = { warmUp: INVITING, steady: blank };
      const where = `${mode} ${codeOf(blank)}`;
      const ask = (env: Record<string, string>, app: Json) =>
        hint({
          mode,
          env,
          hold: "declined",
          body: { ...app, requestId: "press-1", prefetch: false },
          drafts: many(draft(mode, content)),
        });
      const fresh = await ask(ON, NEW_APP);
      assertEquals(fresh.status, 200, where + JSON.stringify(fresh.json));
      assertEquals(
        [fresh.texts, fresh.json.noPasteableKind, fresh.paid],
        [[], "guidance", [false]],
        where,
      );
      assertEquals(fresh.json.costDeducted, 0, where);
      assertEquals(hintRejectedByApp(fresh.json), null, where);
      for (
        const whole of [
          await ask(ON, MID_APP),
          await ask(ON, OLD_APP),
          await ask(OFF, NEW_APP),
        ]
      ) {
        assertEquals([whole.status, whole.json], [503, UNREADABLE], where);
        assertEquals([whole.paid, whole.released], [[], 1], where);
      }
      for (const [path, shape] of CLAIMS) {
        const { body, more } = shape(storedResult(mode, content));
        const take = (env: Record<string, string>, app: Json) =>
          hint({
            mode,
            env,
            hold: "declined",
            body: { ...app, ...body },
            more,
          });
        const taken = await take(ON, NEW_APP);
        assertEquals(taken.status, 200, `${where} ${path}`);
        assertEquals(
          [taken.texts, taken.json.noPasteableKind, taken.paid],
          [[], "guidance", [false]],
          `${where} ${path}`,
        );
        for (
          const whole of [await take(ON, OLD_APP), await take(OFF, NEW_APP)]
        ) {
          assertEquals(
            [whole.status, whole.json, whole.paid],
            [503, UNREADABLE, []],
            `${where} ${path}`,
          );
        }
      }
    }
  }
});

// ── 主審第 1 輪的兩個反例 ──
const HELD_1 = "下次再約她。";
const HELD_2 = "明天再約她。";

Deno.test("主審第 1 輪 P1 反例 (i)：新手、她明確拒絕過、回應開著、新版請求，第一發兩張都在教他約、講評只有 U+0085——送出去的是一句方向、這一顆不扣聊天額度（App 讀不到講評，但沒有扣點）。第二發正常、或每一發都是這一份（走補救）都一樣：不換成要扣點的另一發，跟基準相同（p_charge_quota=false、costDeducted 0、只叫模型一次或走原本的補救）", async () => {
  const ON = ENVS[2][1];
  const first = draft("beginner", {
    warmUp: HELD_1,
    steady: HELD_2,
    coaching: "\u0085",
  });
  for (
    const [name, drafts] of [
      ["第二發正常", [first, draft("beginner"), draft("beginner")]],
      ["每一發都是這一份", many(first)],
    ] as [string, string[]][]
  ) {
    for (const id of [{}, { requestId: "press-1", prefetch: false }]) {
      const where = `${name} ${JSON.stringify(id)}`;
      const r = await hint({
        mode: "beginner",
        env: ON,
        hold: "declined",
        body: { ...NEW_APP, ...id },
        drafts,
      });
      assertEquals(r.status, 200, where + JSON.stringify(r.json));
      assertEquals(
        [r.texts, r.json.noPasteableKind, r.json.coaching],
        [[], "guidance", "\u0085"],
        where,
      );
      assertEquals([r.paid, r.json.costDeducted], [[false], 0], where);
      // 收下的是模型的第一發（存進去的也是它），沒有因為 App 讀不到就換成第二發。
      if ("requestId" in id) {
        assertEquals(
          r.stored[0].replies.map((reply: Json) => reply.text),
          [HELD_1, HELD_2],
          where,
        );
        assertEquals(r.stored[0].coaching, "\u0085", where);
      }
      // 對外是 App 拒收的內容，但沒有扣點：留給已知殘餘，不在這一刀改。
      assert(hintRejectedByApp(r.json) !== null, where);
    }
  }
});

Deno.test("主審第 1 輪 P1 反例 (ii)：預先寫的請求帶著 acceptsGuidanceOnlyHint，正式領取時 App 因為本文剛好超過大小上限自動拿掉這一欄（這裡用「預先寫帶、領取不帶」重現）；講評是「下次再約她。U+0085」——預先寫存的是模型第一發的原字（不因為當下過濾後只剩空白就改存第二發），領取時整份原字送出（App 收得下）、照舊扣 1 點", async () => {
  const ON = ENVS[2][1];
  const coaching = `${HELD_1}\u0085`;
  const first = draft("beginner", {
    warmUp: HELD_1,
    steady: HELD_2,
    coaching,
  });
  const ahead = await hint({
    mode: "beginner",
    env: ON,
    hold: "declined",
    body: { ...NEW_APP, requestId: "press-1", prefetch: true },
    drafts: [first, draft("beginner"), draft("beginner")],
  });
  assertEquals([ahead.status, ahead.json], [200, { prefetched: true }]);
  assertEquals([ahead.paid, ahead.calls], [[false], 1]);
  const stored = ahead.stored[0];
  assertEquals(stored.replies.map((r: Json) => r.text), [HELD_1, HELD_2]);
  assertEquals(stored.coaching, coaching);
  for (const [path, shape] of CLAIMS) {
    const { body, more } = shape(stored);
    const taken = await hint({
      mode: "beginner",
      env: ON,
      hold: "declined",
      // 領取的請求少了 acceptsGuidanceOnlyHint。
      body: { ...MID_APP, ...body },
      more,
    });
    assertEquals(taken.status, 200, path + JSON.stringify(taken.json));
    assertEquals(
      [taken.texts, taken.json.coaching, taken.paid],
      [[HELD_1, HELD_2], coaching, [true]],
      path,
    );
    assertEquals(hintRejectedByApp(taken.json), null, path);
  }
});

Deno.test("性質：上面每一種內容 × 每一條會扣點的路 × 開關四種 × 三種請求 × 她有沒有拒絕過 × 一般與測試帳號——沒有任何一格「扣了聊天額度、回應卻是 App 拒收的」，也沒有任何一格「沒送出提示卻落帳」；回 503 的每一格都是一般帳號；每次請求最多叫模型兩發", async () => {
  let cells = 0, served = 0, blocked = 0;
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const [appName, app] of APPS) {
        for (const hold of ["declined", null] as const) {
          for (const account of [{}, TEST_ACCOUNT]) {
            const asks: [string, Ask][] = [];
            for (const [name, content] of UNREADABLE_DRAFTS) {
              for (
                const id of [{}, { requestId: "press-1", prefetch: false }]
              ) {
                asks.push([`現寫 ${name}`, {
                  mode,
                  env,
                  hold,
                  body: { ...app, ...id },
                  drafts: many(draft(mode, content)),
                  more: account,
                }]);
              }
            }
            for (const [name, stored] of UNREADABLE_STORED) {
              for (const [path, shape] of CLAIMS) {
                const { body, more } = shape(stored(mode));
                asks.push([`${path} ${name}`, {
                  mode,
                  env,
                  hold,
                  body: { ...app, ...body },
                  more: { ...more, ...account },
                }]);
              }
            }
            for (const [name, ask] of asks) {
              const where = `${mode} ${envName} ${appName} ${hold} ${
                "user" in account ? "測試帳號" : "一般帳號"
              } ${name}`;
              const r = await hint(ask);
              cells++;
              assert(r.calls <= 2, where);
              if (r.status === 200) {
                served++;
                if (hintRejectedByApp(r.json) !== null) {
                  assert(!r.paid.includes(true), `${where}：扣點後 App 拒收`);
                }
              } else {
                blocked++;
                assertEquals([r.status, r.json], [503, UNREADABLE], where);
                assertEquals(r.paid, [], `${where}：沒送出卻落帳`);
                assert(!("user" in account), `${where}：不扣點的帳號被擋`);
              }
            }
          }
        }
      }
    }
  }
  // 2 模式 × 4 開關 × 3 請求 × 2 狀態 × 2 帳號 ×（24 × 2 現寫 ＋ 22 × 2 領走）。
  assertEquals(cells, 2 * 4 * 3 * 2 * 2 * (24 * 2 + 22 * 2));
  assert(served > cells / 2 && blocked > 0, `${served} ${blocked}`);
});
