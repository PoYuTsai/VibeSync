// 提示：App 一定拒收的那一份不扣點——接線（`handler.ts` 用 `hint_app_contract.ts`）。
//
// 修的問題：模型回的可貼句、卡片標題或講評只有 U+0085 這種字時，伺服器的 trim() 當成有字，
// 照樣回 200、扣 1 點；App 的 trim() 當成空的，整份丟掉（`malformed_hint`）。使用者被扣點卻
// 什麼都沒拿到。預先寫好、之後領走的草稿也一樣（含存檔裡本來就有空字串的舊草稿）。
//
// 從 handler 進，守這張表（存檔與模型都是假的，`handler_test_fake.ts`）：
//
// | 情況 | 修正後 |
// | --- | --- |
// | 這一次送出去的那一份 App 收得下 | 跟修正前一樣（另有對拍；這裡守張數、扣點、叫模型次數） |
// | 現寫：模型這一發 App 拒收 | 當成這一發沒寫出來：換下一發；兩發都這樣回既有的 503，不落帳、不扣點、放掉寫入權 |
// | 預先寫：同上 | 換下一發；都不行回既有的 `practice_hint_prefetch_failed`，不存 |
// | 領走預先寫好的、而那一份 App 拒收 | 不領走、不扣點、不算一顆、存檔不動，回既有的 503 |
// | 已付過再拿（之前已扣過） | 不變（這次不扣點，不在這一刀） |
// | 她不談邀約、新版請求只拿到一句方向（App 收得下） | 不變：算一顆、不扣聊天額度 |
//
// 不新增開關、不新增回應形狀、不多叫模型（每次請求最多還是兩發）。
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

Deno.test("現寫（有無請求編號）× 新手與 Game × 開關四種 × 三種請求 × 模型寫的 24 種（可貼句、標題、講評只有 U+0085 這類字；含主審的「邀約句／康熙部首門口見搭 U+0085」）：兩發都這樣——回既有的 503（提示產不出來）、不落帳、不扣點、放掉寫入權一次、最多兩發；第二發正常——送出第二發、扣 1 點、存的是第二發", async () => {
  let failed = 0, recovered = 0;
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const [appName, app] of APPS) {
        for (const id of [{}, { requestId: "press-1", prefetch: false }]) {
          for (const [name, content] of UNREADABLE_DRAFTS) {
            const where = `${mode} ${envName} ${appName} ${
              JSON.stringify(id)
            } ${name}`;
            const body = { ...app, ...id };
            // 兩發都是 App 拒收的那一份。
            const both = await hint({
              mode,
              env,
              body,
              drafts: many(draft(mode, content)),
            });
            assertEquals([both.status, both.json], [503, UNREADABLE], where);
            assertEquals(
              [both.calls, both.paid, both.released],
              [2, [], 1],
              where,
            );
            failed++;
            // 第一發 App 拒收，第二發正常。
            const second = await hint({
              mode,
              env,
              body,
              drafts: [draft(mode, content), draft(mode), draft(mode)],
            });
            assertEquals(second.status, 200, where + JSON.stringify(second));
            assertEquals(hintRejectedByApp(second.json), null, where);
            assertEquals(second.texts, [FINE, FINE_2], where);
            assertEquals(
              [second.calls, second.paid, second.released],
              [2, [true], 0],
              where,
            );
            assertEquals(second.json.costDeducted, 1, where);
            if ("requestId" in id) {
              assertEquals(
                second.stored[0].replies.map((r: Json) => r.text),
                [FINE, FINE_2],
                where,
              );
            }
            recovered++;
          }
        }
      }
    }
  }
  assertEquals([failed, recovered], [2 * 4 * 3 * 2 * 24, 2 * 4 * 3 * 2 * 24]);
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

Deno.test("預先寫的那一發 × 新手與 Game × 開關四種 × 模型寫的 24 種：兩發都是 App 拒收的——回既有的 practice_hint_prefetch_failed、不存；第二發正常——存第二發、不扣點", async () => {
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const [name, content] of UNREADABLE_DRAFTS) {
        const where = `${mode} ${envName} ${name}`;
        const body = { ...MID_APP, requestId: "press-1", prefetch: true };
        const both = await hint({
          mode,
          env,
          body,
          drafts: many(draft(mode, content)),
        });
        assertEquals(
          [both.status, both.json],
          [503, { error: "practice_hint_prefetch_failed", retryable: true }],
          where,
        );
        assertEquals([both.calls, both.paid, both.released], [2, [], 1], where);
        const second = await hint({
          mode,
          env,
          body,
          drafts: [draft(mode, content), draft(mode), draft(mode)],
        });
        assertEquals(
          [second.status, second.json],
          [200, { prefetched: true }],
          where,
        );
        assertEquals([second.calls, second.paid], [2, [false]], where);
        assertEquals(
          second.stored[0].replies.map((r: Json) => r.text),
          [FINE, FINE_2],
          where,
        );
        assertEquals(
          hintRejectedByApp({ ...second.stored[0] }),
          null,
          where,
        );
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
/** 存著的草稿裡 App 拒收的樣子：修正前寫進去的（U+0085）與畸形的舊存檔（空字串、一般空白、缺欄）。 */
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

Deno.test("領走預先寫好的（兩條路）× 新手與 Game × 開關四種 × 舊版與只收得下空提示的請求 × 存著的 22 種 App 拒收的草稿：不領走、不扣點、不算一顆、不丟掉重寫、不叫模型、不寫任何資料表，回既有的 503（提示產不出來）；存著的是正常的草稿時照舊領走、扣 1 點", async () => {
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
                line.includes("practice_chat_hint_prefetched_unreadable")
              ),
              where,
            );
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
      // 現寫。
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
      // 領走預先寫好的同一份。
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

Deno.test("性質：上面每一種內容 × 每一條會扣點的路 × 開關四種 × 三種請求 × 她有沒有拒絕過——沒有任何一格「扣了聊天額度、回應卻是 App 拒收的」，也沒有任何一格「沒送出提示卻算用掉一顆」；每次請求最多叫模型兩發", async () => {
  let cells = 0, served = 0;
  for (const mode of MODES) {
    for (const [envName, env] of ENVS) {
      for (const [appName, app] of APPS) {
        for (const hold of ["declined", null] as const) {
          const asks: [string, Ask][] = [];
          for (const [name, content] of UNREADABLE_DRAFTS) {
            for (const id of [{}, { requestId: "press-1", prefetch: false }]) {
              asks.push([`現寫 ${name}`, {
                mode,
                env,
                hold,
                body: { ...app, ...id },
                drafts: many(draft(mode, content)),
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
                more,
              }]);
            }
          }
          for (const [name, ask] of asks) {
            const where = `${mode} ${envName} ${appName} ${hold} ${name}`;
            const r = await hint(ask);
            cells++;
            assert(r.calls <= 2, where);
            if (r.status === 200) {
              served++;
              assertEquals(hintRejectedByApp(r.json), null, where);
            } else {
              assertEquals(r.paid, [], `${where}：沒送出卻落帳`);
            }
          }
        }
      }
    }
  }
  // 2 模式 × 4 開關 × 3 請求 × 2 狀態 ×（24 × 2 現寫 ＋ 22 × 2 領走）。
  assertEquals(cells, 2 * 4 * 3 * 2 * (24 * 2 + 22 * 2));
  // 有送出去的只有一種：回應開著、新版請求、她拒絕過、其餘的卡都在約——一句方向。
  assert(served > 0, "沒有任何一格送出：上面可能是空比");
});
