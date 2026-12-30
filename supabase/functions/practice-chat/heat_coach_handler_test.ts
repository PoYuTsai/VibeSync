// 升溫改版 PR 8（PRACTICE_HEAT_RESPONSE）：提示和拆解卡跟著一致——接線。
//
// 從 handler 進，看送給模型的字、回應、每一筆 RPC（扣不扣、扣多少）。規則本身在
// `heat_coach_test.ts`；這裡守的是：開關與模式、三代 App 各拿到什麼、每一種提示結果怎麼
// 扣、存過的提示再拿出來、換角色、拆解卡看帳本的模式、壞掉的回答、模型呼叫次數、很長的
// 重複字串。存檔與模型的回答都是假的（`handler_test_fake.ts`）；提示與拆解卡都是叫 Claude
// 那一支寫的，所以假回答放在 `claudeReplies`。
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
  HOLD_GUIDANCE,
  REFUSED_TOPIC_GUIDANCE,
  SERVER_NO_PASTEABLE_REASON,
} from "./hint.ts";
import {
  DEBRIEF_HOLD_NEXT,
  GAME_INVITE_HOLD_COACHING,
  INVITE_HOLD_COACHING,
  type InviteHold,
} from "./invite_maturity.ts";
import { inviteLevelInContext, twistsHerNo } from "./invite_reading.ts";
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
const HOLDS: InviteHold[] = ["wary", "declined", "not_now"];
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
const many = <T>(text: T, n = 4): T[] => Array.from({ length: n }, () => text);
const NEW_APP = { acceptsGuidanceOnlyHint: true, acceptsNoPasteableHint: true };
const MID_APP = { acceptsNoPasteableHint: true };
const OLD_APP = {};
/** 這一句有沒有在約、在激她（她不談邀約時不能端出去的）。 */
const invites = (text: string) =>
  inviteLevelInContext(text, ASKED[1].text) !== "none" || twistsHerNo(text);
/** 一句話放進 JSON 以後的樣子（拿來在送給模型的字裡找）。 */
const quoted = (text: string) => JSON.stringify(text).slice(1, -1);

// ── 開關與模式 ──
Deno.test("開關：回應沒設／off／亂填、agency 沒開或只觀察、test 但不是測試帳號——提示與拆解卡的每一面都跟沒設一樣；agency on＋true、或測試帳號＋test 才生效；一般模式不受影響", async () => {
  for (const mode of MODES) {
    for (const kind of ["hint", "debrief"] as const) {
      const once = (env: Record<string, string>, email?: string) =>
        kind === "hint"
          ? hint({
            mode,
            env,
            email,
            drafts: many(draft(mode, INVITING, FINE)),
            body: NEW_APP,
          })
          : debrief({
            mode,
            env,
            email,
            drafts: many(
              debriefDraft(mode === "game", { suggestedLine: INVITING }),
            ),
          });
      const where = `${kind} ${mode}`;
      for (const agency of [undefined, "shadow", "true"]) {
        const a: Record<string, string> = agency
          ? { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: agency }
          : {};
        const base = faces(await once(a));
        for (
          const value of ["", "off", "false", "亂填", "TRUE", "1", "test"]
        ) {
          assertEquals(
            faces(await once({ ...a, PRACTICE_HEAT_RESPONSE: value })),
            base,
            `${where} agency=${agency} 回應=${value}`,
          );
        }
        const on = faces(await once({ ...a, ...RESPONSE }));
        if (agency === "true") {
          // 真的有差：送給模型的字變了（多了這輪不約的那一句）、回應也變了。
          assertNotEquals(on.sent, base.sent, where);
          assertNotEquals(on.json, base.json, where);
        } else assertEquals(on, base, `${where} agency=${agency} 回應=true`);
      }
      // test：只有測試帳號生效。
      const email = TEST_EMAILS[0];
      const testBase = faces(await once(AGENCY, email));
      const testOn = faces(
        await once({ ...AGENCY, PRACTICE_HEAT_RESPONSE: "test" }, email),
      );
      assertNotEquals(testOn.sent, testBase.sent, where);
    }
  }
  // 一般模式：提示本來就沒有（403）；拆解卡每一面都一樣。
  const standardHint = (env: Record<string, string>) =>
    hint({
      mode: "standard",
      env,
      drafts: many(draft("standard", INVITING, FINE)),
    });
  assertEquals((await standardHint(ON)).status, 403);
  assertEquals(
    faces(await standardHint(ON)),
    faces(await standardHint(AGENCY)),
  );
  const standardDebrief = (env: Record<string, string>) =>
    debrief({
      mode: "standard",
      env,
      drafts: many(debriefDraft(false, { suggestedLine: INVITING })),
    });
  const sOn = await standardDebrief(ON);
  assertEquals([sOn.status, sOn.calls], [200, 1]);
  assertEquals(faces(sOn), faces(await standardDebrief(AGENCY)));
});

// ── 她不談邀約時，一句都不教他約 ──
Deno.test("提示：她不談邀約（三種）× 新手與 Game——指令寫明這輪不約；兩次都有一張在約＝留下能用的那一張、說明換成這輪不約；只有說明在約＝拿掉那一句；說她嘴硬的那一張拿掉；回應多一格 inviteChecked", async () => {
  for (const mode of MODES) {
    const coaching = mode === "game"
      ? GAME_INVITE_HOLD_COACHING
      : INVITE_HOLD_COACHING;
    for (const hold of HOLDS) {
      const where = `${mode} ${hold}`;
      // 第一份就沒問題：一發、兩張都給。
      const fine = await hint({
        mode,
        hold,
        env: ON,
        drafts: [draft(mode, FINE, FINE_2)],
      });
      assertEquals([fine.status, fine.calls], [200, 1], where + fine.body);
      assertEquals(fine.texts, [FINE, FINE_2]);
      assertEquals(fine.json.inviteChecked, true);
      // 指令裡寫了這輪不約的那一句（新手與 Game 各一套）。
      assert(fine.sent[0].includes(quoted(coaching[hold])), where);
      // 關著：指令沒有那一句、回應沒有那一格。
      const off = await hint({
        mode,
        hold,
        env: AGENCY,
        drafts: [draft(mode, FINE, FINE_2)],
      });
      for (const line of Object.values(coaching)) {
        assert(!off.sent[0].includes(quoted(line)), where);
      }
      assert(!("inviteChecked" in off.json), where);
      // 第一份有一張在約、第二份沒問題：打回重寫，給第二份。
      const fixed = await hint({
        mode,
        hold,
        env: ON,
        drafts: [draft(mode, INVITING, FINE), draft(mode, FINE, FINE_2)],
      });
      assertEquals([fixed.status, fixed.calls], [200, 2], where);
      assertEquals(fixed.texts, [FINE, FINE_2]);
      // 兩次都有一張在約：留下能用的那一張，說明換成這輪不約。
      const one = await hint({
        mode,
        hold,
        env: ON,
        drafts: many(draft(mode, INVITING, FINE)),
      });
      assertEquals([one.status, one.calls], [200, 2], where + one.body);
      assertEquals(one.texts, [FINE]);
      assertEquals(one.json.coaching, coaching[hold]);
      assertEquals(one.json.noPasteableReason, undefined);
      assertEquals(one.paid, [["record_practice_hint", true, true]]);
      // 說她嘴硬、激她的那一張也拿掉，另一張照給。
      const twist = await hint({
        mode,
        hold,
        env: ON,
        drafts: many(draft(mode, TWISTING, FINE)),
      });
      assertEquals(twist.status, 200, where + twist.body);
      assertEquals(twist.texts, [FINE]);
      // 只有說明在約：兩張照給，說明裡叫他約的那一句拿掉。
      const advised = await hint({
        mode,
        hold,
        env: ON,
        drafts: many(
          draft(mode, FINE, FINE_2, `${COACHING[mode]}下次再約她。`),
        ),
      });
      assertEquals(advised.status, 200, where + advised.body);
      assertEquals(advised.texts, [FINE, FINE_2]);
      assert(!advised.json.coaching.includes("下次再約她"), where);
      assert(advised.json.coaching.length > 0, where);
      // 端出去的字沒有一句在約、在激她。
      for (const r of [fine, fixed, one, twist, advised]) {
        for (const text of r.texts) assert(!invites(text), `${where} ${text}`);
      }
    }
  }
});

Deno.test("三代 App：兩次寫的每一句都在約——新版（送 acceptsGuidanceOnlyHint）拿到一句方向、算一顆提示、不扣聊天額度；只收得下空提示的、更舊的，都拿到今天的整份提示、照常扣；三種都不回錯誤", async () => {
  for (const mode of MODES) {
    for (const hold of HOLDS) {
      const where = `${mode} ${hold}`;
      const ask = (body: Record<string, unknown>, env = ON) =>
        hint({
          mode,
          hold,
          env,
          body,
          drafts: many(draft(mode, INVITING, INVITING_2)),
        });
      const base = await ask(OLD_APP, AGENCY);
      assertEquals(base.status, 200, where + base.body);
      // 新版：一句方向。
      const now = await ask(NEW_APP);
      assertEquals(now.status, 200, where + now.body);
      assertEquals(now.json.replies, []);
      assertEquals(
        [now.json.noPasteableKind, now.json.noPasteableReason],
        ["guidance", HOLD_GUIDANCE[hold]],
        where,
      );
      assert(now.json.coaching.length > 0, where);
      assertEquals(now.json.inviteChecked, true);
      assertEquals(now.json.error, undefined);
      // 算用掉一顆提示（p_charged）、不扣聊天額度（p_charge_quota）；只記一次。
      assertEquals(now.paid, [["record_practice_hint", false, true]], where);
      assertEquals(now.json.costDeducted, 0, where);
      assertEquals(now.json.hintUsedCount, 1, where);
      // 沒有比關著多叫模型（兩邊最多都是兩發）。
      assertEquals(now.calls, 2, where);
      assert(base.calls <= 2, where);
      // 只送 acceptsNoPasteableHint 的、兩個都沒送的：今天的整份提示，照常扣。
      for (const body of [MID_APP, OLD_APP]) {
        const old = await ask(body);
        assertEquals(old.status, 200, where + old.body);
        assertEquals(old.texts, [INVITING, INVITING_2], where);
        assertEquals(old.json.noPasteableKind, undefined, where);
        assertEquals(old.json.noPasteableReason, undefined, where);
        assertEquals(old.json.error, undefined, where);
        assertEquals(old.paid, [["record_practice_hint", true, true]], where);
        assertEquals(old.json.costDeducted, 1, where);
        // 跟關著比：同一筆落帳（扣的一樣多），端出去的句子一樣。
        const off = await ask(body, AGENCY);
        assertEquals(old.paid, off.paid, where);
        assertEquals(old.texts, off.texts, where);
        assertEquals(old.json.costDeducted, off.json.costDeducted, where);
        // 舊版拿到的形狀：除了多一格 inviteChecked，欄位名跟關著時一模一樣。
        assertEquals(
          Object.keys(old.json).filter((k) => k !== "inviteChecked").sort(),
          Object.keys(off.json).sort(),
          where,
        );
        assertEquals(
          old.json.replies.map((r: Json) => Object.keys(r).sort()),
          off.json.replies.map((r: Json) => Object.keys(r).sort()),
          where,
        );
      }
    }
  }
});

Deno.test("她要求停止聯絡（最後一則有敵意）：狀態與落帳跟關著一樣；拿到空提示時是原本那一種（沒有 guidance 那一格、照常扣）；收不下空提示的舊 App 不會拿到空的", async () => {
  const turns: PracticeTurn[] = [
    { role: "user", text: "週六下午一起喝咖啡？" },
    { role: "ai", text: "請不要再聯絡我" },
  ];
  const coaching = "她說「請不要再聯絡我」；尊重她的決定，不再傳訊息。";
  const ask = (body: Record<string, unknown>, env = ON) =>
    hint({
      hold: "declined",
      turns,
      env,
      body,
      drafts: many(draft("beginner", INVITING, INVITING_2, coaching)),
    });
  for (const body of [NEW_APP, MID_APP]) {
    const r = await ask(body);
    const off = await ask(body, AGENCY);
    assertEquals(r.status, off.status, r.body);
    assert(r.paid.length <= 1 && off.paid.length <= 1);
    if (r.status !== 200) continue;
    assertEquals(r.json.noPasteableKind, undefined, r.body);
    if ((r.json.replies ?? []).length === 0) {
      assertEquals(r.json.noPasteableReason, SERVER_NO_PASTEABLE_REASON);
      // 不是只給方向的那一種：照常扣。
      assertEquals(r.paid, [["record_practice_hint", true, true]]);
    }
  }
  // 收不下空提示的舊 App：不會拿到空的。
  const old = await ask(OLD_APP);
  const oldOff = await ask(OLD_APP, AGENCY);
  assertEquals(old.status, oldOff.status, old.body);
  if (old.status === 200) {
    assert(old.json.replies.length > 0, old.body);
    assertEquals(old.paid, oldOff.paid);
  }
});

Deno.test("她沒有不舒服（沒有不談邀約）：約她的、互虧的提示照給，跟關著時端出去的一模一樣、叫模型的次數一樣", async () => {
  const turns: PracticeTurn[] = [
    { role: "user", text: "週六下午一起喝咖啡？" },
    { role: "ai", text: "好啊 幾點" },
  ];
  for (const mode of MODES) {
    const text = validHintJson({
      warmUp: "那就週六下午兩點，一起喝咖啡？",
      steady: "嘴上說好啊，明明就很期待吧，那兩點見？",
      coaching: mode === "game"
        ? "Game 心法：她說「好啊 幾點」，邀約窗口已經打開。速約任務：直接給週六下午兩點，因為她在問時間，把窗口收成具體行程。"
        : "她說「好啊 幾點」；直接給一個具體時間，接住她答應的節奏。",
    });
    const ask = (env: Record<string, string>) =>
      hint({
        mode,
        turns,
        hold: null,
        env,
        body: NEW_APP,
        drafts: many(text),
      });
    const on = await ask(ON), off = await ask(AGENCY);
    assertEquals(on.status, 200, on.body);
    assertEquals(on.texts, off.texts, mode);
    assertEquals(on.texts.length, 2, mode);
    assertEquals(on.json.coaching, off.json.coaching, mode);
    assertEquals(on.calls, off.calls, mode);
    assertEquals(on.paid, off.paid, mode);
    assertEquals(on.json.noPasteableKind, undefined, mode);
  }
});

Deno.test("她不想講又問（PR 3 接好的那一道）：兩張都在問——新版 App 只給規格那一句、不扣聊天額度；舊版照今天整份；只開計分時照 PR 3 不變", async () => {
  const turns: PracticeTurn[] = [
    { role: "user", text: "妳一個月收入多少" },
    { role: "ai", text: "我不想講收入" },
  ];
  const bad = validHintJson({
    warmUp: "那妳一個月大概多少",
    steady: "所以妳薪水到底多少",
  });
  for (const mode of MODES) {
    for (const env of [ON, { ...ON, ...SCORING }]) {
      const now = await hint({
        mode,
        turns,
        hold: null,
        env,
        body: NEW_APP,
        drafts: many(bad),
      });
      assertEquals(now.status, 200, now.body);
      assertEquals(
        [
          now.json.replies.length,
          now.json.noPasteableKind,
          now.json.noPasteableReason,
        ],
        [0, "guidance", REFUSED_TOPIC_GUIDANCE],
        mode,
      );
      assertEquals(now.paid, [["record_practice_hint", false, true]], mode);
      const old = await hint({
        mode,
        turns,
        hold: null,
        env,
        body: MID_APP,
        drafts: many(bad),
      });
      assertEquals(old.texts.length, 2, mode);
      assertEquals(old.paid, [["record_practice_hint", true, true]], mode);
    }
    // 只開計分（回應沒開）：新版 App 也照 PR 3，今天的整份、照常扣——只給方向要回應開著才有。
    const scoringOnly = await hint({
      mode,
      turns,
      hold: null,
      env: { ...AGENCY, ...SCORING },
      body: NEW_APP,
      drafts: many(bad),
    });
    assertEquals(scoringOnly.texts.length, 2, mode);
    assertEquals(scoringOnly.json.noPasteableKind, undefined, mode);
    assertEquals(
      scoringOnly.paid,
      [["record_practice_hint", true, true]],
      mode,
    );
    assert(!("inviteChecked" in scoringOnly.json), mode);
  }
});

// ── 扣點表 ──
const cardOf = (type: string, text: string) => ({
  type,
  label: type === "warm_up" ? "升溫回覆" : "穩住回覆",
  text,
  decision: {
    phase: "P3_RAPPORT",
    targetVariable: "rapport",
    move: "build_connection",
    inviteRoute: "build",
    rationale: "依本輪關係狀態選擇下一步。",
  },
});
const STORED_COACHING = "她想先聊聊；先接她的話，再問她的週末。";
const storedResult = (replies: Json[], more: Json = {}) => ({
  replies,
  coaching: STORED_COACHING,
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
const stored = (
  replies: Json[],
  state: "prefetched" | "settled",
  more: Json = {},
): Json => ({
  hintRequest: {
    state,
    charged: state === "settled",
    is_prefetch: state === "prefetched",
    claimed_ai_count: 1,
    result: storedResult(replies, {
      costDeducted: state === "settled" ? 1 : 0,
      ...more,
    }),
  },
});
const BOTH_INVITE = [
  cardOf("warm_up", INVITING),
  cardOf("steady", INVITING_2),
];
const ONE_INVITES = [cardOf("warm_up", INVITING), cardOf("steady", FINE)];
const BOTH_FINE = [cardOf("warm_up", FINE), cardOf("steady", FINE_2)];

/**
 * 扣點表的一格：開著（`on`）與基準（回應關著，`off`）各跑一次。這裡先守三件每一格都要成立
 * 的事，各格自己的數字在呼叫的地方斷言：
 * - 落帳的筆數、用的 RPC、算不算用掉一顆，跟基準一樣；
 * - 扣不扣聊天額度：不會出現「基準不扣、開著扣」；
 * - 整串 RPC 的順序、每一筆其餘的參數，跟基準一模一樣。
 */
async function cell(
  o: Omit<SideOptions, "env">,
  env: Record<string, string> = {},
) {
  const on = await hint({ ...o, env: { ...ON, ...env } });
  const off = await hint({ ...o, env: { ...AGENCY, ...env } });
  assertEquals(on.paid.length, off.paid.length, "落帳筆數");
  for (const [i, [fn, quota, charged]] of on.paid.entries()) {
    assertEquals(fn, off.paid[i][0], "同一支 RPC");
    assertEquals(charged, off.paid[i][2], "算不算用掉一顆");
    assert(!(quota === true && off.paid[i][1] !== true), "不比基準多扣");
  }
  assertEquals(on.rpcs, off.rpcs, "RPC 順序");
  const params = (r: Hint) =>
    r.rpcCalls.map((c) => ({
      ...c.params,
      p_charge_quota: undefined,
      p_result: undefined,
    }));
  assertEquals(params(on), params(off), "RPC 參數");
  return { on, off };
}

Deno.test("扣點表・現寫的提示：正常、兩次都有一張在約、全部在約（新舊 App）、測試帳號——每一格的 RPC、次數、參數，開著不比基準多扣", async () => {
  for (const mode of MODES) {
    // 正常：一顆提示、扣 1。開著跟基準一樣。
    const normal = await cell({ mode, drafts: [draft(mode, FINE, FINE_2)] });
    assertEquals(normal.on.paid, [["record_practice_hint", true, true]]);
    assertEquals(normal.on.paid, normal.off.paid);
    assertEquals([normal.on.status, normal.on.json.costDeducted], [200, 1]);
    // 兩次都有一張在約：一顆提示、扣 1（跟基準一樣）。
    const one = await cell({
      mode,
      drafts: many(draft(mode, INVITING, FINE)),
    });
    assertEquals(one.on.paid, [["record_practice_hint", true, true]]);
    assertEquals(one.on.paid, one.off.paid);
    // 全部在約、新版 App：一顆提示、不扣聊天額度（基準扣 1）。
    const guided = await cell({
      mode,
      body: NEW_APP,
      drafts: many(draft(mode, INVITING, INVITING_2)),
    });
    assertEquals(guided.on.paid, [["record_practice_hint", false, true]]);
    assertEquals(guided.off.paid, [["record_practice_hint", true, true]]);
    assertEquals(
      [guided.on.json.costDeducted, guided.off.json.costDeducted],
      [0, 1],
    );
    assertEquals(guided.on.json.hintUsedCount, guided.off.json.hintUsedCount);
    // 全部在約、舊版 App：整份、扣 1（跟基準一樣）。
    const old = await cell({
      mode,
      body: OLD_APP,
      drafts: many(draft(mode, INVITING, INVITING_2)),
    });
    assertEquals(old.on.paid, [["record_practice_hint", true, true]]);
    assertEquals(old.on.paid, old.off.paid);
    // 測試帳號：本來就不扣；開著也不扣。
    for (
      const drafts of [
        [draft(mode, FINE, FINE_2)],
        many(draft(mode, INVITING, INVITING_2)),
      ]
    ) {
      const t = await cell({
        mode,
        email: TEST_EMAILS[0],
        body: NEW_APP,
        drafts,
      });
      assertEquals(t.on.paid, [["record_practice_hint", false, true]]);
      assertEquals(t.on.paid, t.off.paid);
    }
  }
});

Deno.test("扣點表・預先準備：寫的那一發不扣、不算一顆（開著關著一樣，只回一個收到）；領走時走原本的領取（settle），不丟掉重寫——還有能用的照常扣、全部在約新版 App 不扣聊天額度、舊版照常扣、寫的時候就只剩方向的不扣", async () => {
  for (const mode of MODES) {
    // 寫的那一發（prefetch: true）：記一筆「還沒領」，不扣、不算一顆。
    const written = await cell({
      mode,
      body: { ...NEW_APP, requestId: "press-1", prefetch: true },
      drafts: many(draft(mode, INVITING, INVITING_2)),
    }, PREFETCH);
    assertEquals(written.on.paid, [["record_practice_hint", false, false]]);
    assertEquals(written.on.paid, written.off.paid);
    assertEquals(written.on.json, written.off.json);
    assert(!("replies" in written.on.json), written.on.body);
    // 領走：每一格都只叫一次 settle，不叫 discard、不叫模型、不另外記一筆。
    const take = (
      replies: Json[],
      body: Record<string, unknown>,
      more: Json = {},
      email?: string,
    ) =>
      cell({
        mode,
        email,
        body: { ...body, requestId: "press-1", prefetch: false },
        drafts: many(draft(mode, FINE, FINE_2)),
        more: stored(replies, "prefetched", more),
      }, PREFETCH);
    const settle = (quota: boolean) => [
      ["settle_prefetched_practice_hint", quota, undefined],
    ];
    const checkPath = (r: { on: Hint; off: Hint }) => {
      for (const side of [r.on, r.off]) {
        assertEquals(side.status, 200, side.body);
        assertEquals(side.calls, 0);
        assert(!side.rpcs.includes("discard_prefetched_practice_hint"));
        assert(!side.rpcs.includes("record_practice_hint"));
        assert(!side.rpcs.includes("claim_practice_hint_generation"));
      }
    };
    // 兩張都能用：整份、扣 1。
    const fine = await take(BOTH_FINE, NEW_APP);
    checkPath(fine);
    assertEquals(fine.on.paid, settle(true));
    assertEquals(fine.on.texts, [FINE, FINE_2]);
    assertEquals(fine.on.json.coaching, STORED_COACHING);
    // 有一張在約：只留能用的那張、扣 1（跟基準一樣多）。
    const one = await take(ONE_INVITES, NEW_APP);
    checkPath(one);
    assertEquals(one.on.paid, settle(true));
    assertEquals(one.on.texts, [FINE]);
    assertEquals(one.off.texts, [INVITING, FINE]);
    // 全部在約、新版 App：一句方向、算一顆、不扣聊天額度（基準扣 1）。
    const guided = await take(BOTH_INVITE, NEW_APP);
    checkPath(guided);
    assertEquals(guided.on.paid, settle(false));
    assertEquals(guided.off.paid, settle(true));
    assertEquals(
      [
        guided.on.json.replies,
        guided.on.json.noPasteableKind,
        guided.on.json.noPasteableReason,
      ],
      [[], "guidance", HOLD_GUIDANCE.not_now],
    );
    assertEquals(guided.on.json.costDeducted, 0);
    assertEquals(guided.on.json.hintUsedCount, 1);
    // 全部在約、舊版 App（兩種）：存著的那份整份給、扣 1（跟基準一樣）。
    for (const body of [MID_APP, OLD_APP]) {
      const old = await take(BOTH_INVITE, body);
      checkPath(old);
      assertEquals(old.on.paid, settle(true));
      assertEquals(old.on.texts, [INVITING, INVITING_2]);
      assertEquals(old.on.json.noPasteableKind, undefined);
      assertEquals(
        { ...old.on.json, inviteChecked: undefined },
        { ...old.off.json, inviteChecked: undefined },
      );
    }
    // 測試帳號：本來就不扣。
    const tester = await take(BOTH_INVITE, NEW_APP, {}, TEST_EMAILS[0]);
    assertEquals(tester.on.paid, settle(false));
    assertEquals(tester.off.paid, settle(false));
  }
});

Deno.test("扣點表・已經付過的再拿（重送、重開 App、同一顆按兩次）：不叫模型、不再落任何一筆帳；還有能用的只留能用的；全部在約新版 App 給一句方向、舊版照存著的原樣；兩個請求同時進來，後到的那個也一樣", async () => {
  for (const mode of MODES) {
    const again = (replies: Json[], body: Record<string, unknown>) =>
      cell({
        mode,
        body: { ...body, requestId: "press-1", prefetch: false },
        drafts: many(draft(mode, FINE, FINE_2)),
        more: stored(replies, "settled"),
      }, PREFETCH);
    const free = (r: { on: Hint; off: Hint }) => {
      for (const side of [r.on, r.off]) {
        assertEquals([side.status, side.calls], [200, 0], side.body);
        assertEquals(side.paid, []);
        assert(!side.rpcs.includes("settle_prefetched_practice_hint"));
        assert(!side.rpcs.includes("discard_prefetched_practice_hint"));
        // 這一次請求沒有扣：回應裡這一格是 0。
        assertEquals(side.json.costDeducted, 0);
      }
    };
    const one = await again(ONE_INVITES, NEW_APP);
    free(one);
    assertEquals(one.on.texts, [FINE]);
    const guided = await again(BOTH_INVITE, NEW_APP);
    free(guided);
    assertEquals(
      [guided.on.json.replies, guided.on.json.noPasteableKind],
      [[], "guidance"],
    );
    for (const body of [MID_APP, OLD_APP]) {
      const old = await again(BOTH_INVITE, body);
      free(old);
      assertEquals(old.on.texts, [INVITING, INVITING_2]);
      assertEquals(
        { ...old.on.json, inviteChecked: undefined },
        { ...old.off.json, inviteChecked: undefined },
      );
    }
    // 同時按兩次：先到的那個已經落帳，後到的在搶寫入權時被告知「已經有了」——同一份、不再扣。
    const raced = (state: "settled" | "prefetched", replies: Json[]) =>
      cell({
        mode,
        body: { ...NEW_APP, requestId: "press-2", prefetch: false },
        drafts: many(draft(mode, FINE, FINE_2)),
        more: {
          // 進來時還查不到那一列（先到的還沒寫完），搶寫入權時才知道已經有了。
          hintRequest: null,
          rpc: {
            claim_practice_hint_generation: [{
              data: {
                current_hint_count: 1,
                replay: true,
                stored_result: storedResult(replies, {
                  costDeducted: state === "settled" ? 1 : 0,
                }),
                stored_charged: state === "settled",
              },
            }],
          },
        },
      }, PREFETCH);
    const late = await raced("settled", BOTH_INVITE);
    for (const side of [late.on, late.off]) {
      assertEquals([side.status, side.calls, side.paid], [200, 0, []]);
    }
    assertEquals(late.on.json.noPasteableKind, "guidance");
    assertEquals(late.off.texts, [INVITING, INVITING_2]);
    // 搶寫入權時才知道有一份預先準備好的：一樣走原本的領取（settle），不丟掉、不重寫；
    // 全部在約的新版 App 不扣聊天額度、舊版照常扣。
    for (
      const [replies, body, quota] of [
        [BOTH_FINE, NEW_APP, true],
        [BOTH_INVITE, NEW_APP, false],
        [BOTH_INVITE, OLD_APP, true],
      ] as const
    ) {
      const viaClaim = await cell({
        mode,
        body: { ...body, requestId: "press-2", prefetch: false },
        drafts: many(draft(mode, FINE, FINE_2)),
        more: {
          hintRequest: null,
          rpc: {
            claim_practice_hint_generation: [{
              data: {
                current_hint_count: 0,
                replay: true,
                stored_result: storedResult([...replies], { costDeducted: 0 }),
                stored_charged: false,
              },
            }],
            // 假的資料庫在這裡照實回那一份（這一格沒有先讀到那一列，替身自己組不出來）。
            settle_prefetched_practice_hint: [{
              data: {
                new_hint_count: 1,
                did_charge: true,
                stored_result: storedResult([...replies], {
                  costDeducted: 1,
                  hintUsedCount: 1,
                }),
                stored_charged: true,
              },
            }],
          },
        },
      }, PREFETCH);
      for (const side of [viaClaim.on, viaClaim.off]) {
        assertEquals([side.status, side.calls], [200, 0], side.body);
        assert(!side.rpcs.includes("discard_prefetched_practice_hint"));
        assert(!side.rpcs.includes("record_practice_hint"));
      }
      assertEquals(
        viaClaim.on.paid.map(([fn, charge]) => [fn, charge]),
        [["settle_prefetched_practice_hint", quota]],
      );
      assertEquals(
        viaClaim.off.paid.map(([fn, charge]) => [fn, charge]),
        [["settle_prefetched_practice_hint", true]],
      );
    }
    // 另一個請求還在寫：照原本擋下（403），不叫模型、不落帳。
    const busy = await cell({
      mode,
      body: NEW_APP,
      drafts: many(draft(mode, FINE, FINE_2)),
      more: {
        rpc: {
          claim_practice_hint_generation: [{
            error: "PRACTICE_HINT_IN_FLIGHT",
          }],
        },
      },
    });
    assertEquals([busy.on.status, busy.on.calls, busy.on.paid], [403, 0, []]);
    assertEquals(busy.on.json, busy.off.json);
  }
});

// ── 存檔永遠是原稿（PR 8 主審第 1 輪 P1）──
/** 真的跑一次，拿它寫進存檔的那一份（`p_result`）。 */
async function storedBy(
  mode: Mode,
  env: Record<string, string>,
  body: Record<string, unknown>,
  prefetch: boolean,
  drafts: string[],
) {
  const r = await hint({
    mode,
    env: { ...env, ...PREFETCH },
    body: { ...body, requestId: "press-1", prefetch },
    drafts,
  });
  assertEquals(r.status, 200, r.body);
  const write = r.rpcCalls.find((c) => c.fn === "record_practice_hint")!;
  return { result: write.params.p_result as Json, run: r };
}
/**
 * 一份提示去掉「寫的當下」那兩格以後的字串：伺服器替每一句記的判斷（`decision`，照她當時
 * 的狀態算的）與這一份是不是補救來的（`failoverUsed`；開著時打回重寫過就是 true）。這兩格
 * 基準也有、型別一樣，內容本來就跟著寫的那一次走。
 */
const plain = (result: Json) =>
  JSON.stringify({
    ...result,
    failoverUsed: undefined,
    replies: (result.replies ?? []).map((r: Json) => ({
      ...r,
      decision: undefined,
    })),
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

Deno.test("存檔永遠存模型寫的原稿：開著、新版 App 寫的（現寫與預先寫）存進去的跟關著時同一份，沒有 noPasteableKind、inviteChecked、沒有清空的 replies；新版當次只拿到一句方向、不扣聊天額度", async () => {
  for (const mode of MODES) {
    const drafts = many(draft(mode, INVITING, INVITING_2));
    for (const prefetch of [false, true]) {
      const where = `${mode} ${prefetch ? "預先寫" : "現寫"}`;
      const on = await storedBy(mode, ON, NEW_APP, prefetch, drafts);
      const off = await storedBy(mode, AGENCY, NEW_APP, prefetch, drafts);
      const texts = (result: Json) => result.replies.map((r: Json) => r.text);
      assertEquals(texts(on.result), [INVITING, INVITING_2], where);
      assertEquals(on.result.noPasteableKind, undefined, where);
      assertEquals(on.result.noPasteableReason, undefined, where);
      assertEquals(on.result.inviteChecked, undefined, where);
      assertEquals(
        Object.keys(on.result).sort(),
        Object.keys(off.result).sort(),
        where,
      );
      // 伺服器替每一句記的判斷（`decision`）是寫的當下照她的狀態算的，開著關著可以不同，
      // 但格子一樣。
      assertEquals(
        on.result.replies.map((r: Json) => Object.keys(r.decision).sort()),
        off.result.replies.map((r: Json) => Object.keys(r.decision).sort()),
        where,
      );
      if (prefetch) {
        // 預先寫的那一發：除了 decision，存進去的跟關著時一模一樣。
        assertEquals(plain(on.result), plain(off.result), where);
        assertEquals(on.run.paid, [["record_practice_hint", false, false]]);
      } else {
        // 現寫：只差「這一次有沒有扣」那幾格（新版當次只拿到方向、沒扣），其餘一模一樣。
        const usage = (result: Json) =>
          Object.fromEntries(
            Object.entries(result).filter(([key]) =>
              key !== "costDeducted" &&
              !/remaining|Remaining|used|Used/.test(key)
            ),
          );
        assertEquals(plain(usage(on.result)), plain(usage(off.result)), where);
        assertEquals(on.result.costDeducted, 0, where);
        assertEquals(off.result.costDeducted, 1, where);
        assertEquals(on.run.paid, [["record_practice_hint", false, true]]);
        assertEquals(off.run.paid, [["record_practice_hint", true, true]]);
        // 當次端出去的：一句方向（存檔裡沒有這一格）。
        assertEquals(
          [on.run.json.replies, on.run.json.noPasteableKind],
          [[], "guidance"],
          where,
        );
      }
      // 舊版 App 開著寫：存的（除了 decision）、扣的都跟關著時一樣。
      for (const body of [MID_APP, OLD_APP]) {
        const oldOn = await storedBy(mode, ON, body, prefetch, drafts);
        const oldOff = await storedBy(mode, AGENCY, body, prefetch, drafts);
        assertEquals(plain(oldOn.result), plain(oldOff.result), where);
        assertEquals(oldOn.run.paid, oldOff.run.paid, where);
      }
    }
  }
});

Deno.test("新版 App 存、舊版 App 拿（主審的 16 格：兩種舊版 × 新手與 Game × 開關兩態 × 已結算與預取）：舊版拿到原稿整份（replies 不是空的、沒有 noPasteableKind），扣點跟基準相同；開著存、關著拿，跟基準存的那一份拿到的一樣", async () => {
  let cells = 0;
  for (const mode of MODES) {
    const drafts = many(draft(mode, INVITING, INVITING_2));
    for (const state of ["settled", "prefetched"] as const) {
      const prefetch = state === "prefetched";
      // 開著、新版 App 存的；基準（關著）存的。
      const kept = await storedBy(mode, ON, NEW_APP, prefetch, drafts);
      const base = await storedBy(mode, AGENCY, NEW_APP, prefetch, drafts);
      for (const body of [MID_APP, OLD_APP]) {
        for (const env of [ON, AGENCY]) {
          const where = `${mode} ${state} ${JSON.stringify(body)} ${
            env === ON ? "開" : "關"
          }`;
          const take = (result: Json, withEnv: Record<string, string>) =>
            hint({
              mode,
              env: { ...withEnv, ...PREFETCH },
              body: { ...body, requestId: "press-1", prefetch: false },
              drafts,
              more: rowOf(result, state),
            });
          const got = await take(kept.result, env);
          // 基準：關著存、關著拿。
          const want = await take(base.result, AGENCY);
          assertEquals([got.status, got.calls], [200, 0], where + got.body);
          assertEquals(got.texts, [INVITING, INVITING_2], where);
          assertEquals(got.json.noPasteableKind, undefined, where);
          assertEquals(got.json.noPasteableReason, undefined, where);
          // 扣點跟基準相同：已結算不落帳；預取照原本領走、扣 1。
          assertEquals(got.paid, want.paid, where);
          assertEquals(
            got.paid,
            prefetch
              ? [["settle_prefetched_practice_hint", true, undefined]]
              : [],
            where,
          );
          assertEquals(got.rpcs, want.rpcs, where);
          assertEquals(got.json.costDeducted, prefetch ? 1 : 0, where);
          // 關著拿：除了伺服器替每一句記的那一格判斷（`decision`，寫的當下算的）與當時有沒有
          // 扣，回應的每一格都跟基準存的那一份一樣。逐位元組的比對在
          // `agency_flag_off_equivalence_test.ts`（同一份存檔丟給基準那棵樹）。
          if (env === AGENCY) {
            assertEquals(
              plain({ ...got.json, costDeducted: want.json.costDeducted }),
              plain(want.json),
              where,
            );
          }
          cells++;
        }
      }
      // 開關關掉以後，新版 App 自己再拿：也沒有新欄位。
      const later = await hint({
        mode,
        env: { ...AGENCY, ...PREFETCH },
        body: { ...NEW_APP, requestId: "press-1", prefetch: false },
        drafts,
        more: rowOf(kept.result, state),
      });
      assertEquals(later.texts, [INVITING, INVITING_2]);
      assertEquals(later.json.noPasteableKind, undefined);
      assertEquals(later.json.inviteChecked, undefined);
    }
  }
  assertEquals(cells, 16);
});

Deno.test("關著存、開著拿：當次過濾——新版 App 只拿到一句方向（預取領走不扣聊天額度、已結算不落帳）；有一張能用就只給那一張；舊版照原稿整份", async () => {
  for (const mode of MODES) {
    for (const state of ["settled", "prefetched"] as const) {
      const prefetch = state === "prefetched";
      const take = async (
        drafts: string[],
        body: Record<string, unknown>,
      ) => {
        const base = await storedBy(mode, AGENCY, OLD_APP, prefetch, drafts);
        return hint({
          mode,
          env: { ...ON, ...PREFETCH },
          body: { ...body, requestId: "press-1", prefetch: false },
          drafts,
          more: rowOf(base.result, state),
        });
      };
      const where = `${mode} ${state}`;
      const guided = await take(
        many(draft(mode, INVITING, INVITING_2)),
        NEW_APP,
      );
      assertEquals([guided.status, guided.calls], [200, 0], where);
      assertEquals(
        [guided.json.replies, guided.json.noPasteableKind],
        [[], "guidance"],
        where,
      );
      assertEquals(
        guided.paid,
        prefetch ? [["settle_prefetched_practice_hint", false, undefined]] : [],
        where,
      );
      const one = await take(many(draft(mode, INVITING, FINE)), NEW_APP);
      assertEquals(one.texts, [FINE], where);
      assertEquals(
        one.paid,
        prefetch ? [["settle_prefetched_practice_hint", true, undefined]] : [],
        where,
      );
      const old = await take(many(draft(mode, INVITING, INVITING_2)), OLD_APP);
      assertEquals(old.texts, [INVITING, INVITING_2], where);
      assertEquals(old.json.noPasteableKind, undefined, where);
      assertEquals(
        old.paid,
        prefetch ? [["settle_prefetched_practice_hint", true, undefined]] : [],
        where,
      );
    }
  }
});

Deno.test("扣點表・寫不出來：模型出錯、回的不是 JSON、缺欄位、型別錯——狀態與回應跟基準一模一樣、不落帳、寫入權有放掉、沒有沒接住的例外", async () => {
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
        const r = await cell({ mode, hold, body: NEW_APP, drafts });
        const where = `${mode} ${name} ${hold}`;
        assertEquals(r.on.status, r.off.status, `${where} ${r.on.body}`);
        assert(r.on.status >= 500, where);
        assertEquals(r.on.json, r.off.json, where);
        assertEquals(r.on.paid, [], where);
        assertEquals(r.on.calls, r.off.calls, where);
        assert(r.on.released >= 1, where);
        assertEquals(r.on.released, r.off.released, where);
      }
    }
  }
});

Deno.test("寫出 careStyle、subtextContract、「你對他好奇的時候」：提示照 PR 7 打回重寫、每一份都這樣就不送出去（跟原本就會擋的 testStyle 同一種結果、不落帳）；拆解卡不接這一組守門——新手與 Game 帳本、兩發摘要都含這些字樣，開著跟關著一樣一發 200", async () => {
  const LEAKS = [
    "careStyle",
    "subtextContract",
    "你對他好奇的時候",
    "你对他好奇的时候",
  ];
  for (const mode of MODES) {
    const game = mode === "game";
    for (const leak of LEAKS) {
      const where = `${mode} ${leak}`;
      const withLabel = (label: string) =>
        draft(mode, FINE, FINE_2, `${COACHING[mode]}這是她${label}的樣子。`);
      // 第一份洩漏、第二份乾淨：送出乾淨的那一份。
      const fixed = await hint({
        mode,
        env: ON,
        drafts: [withLabel(leak), draft(mode, FINE, FINE_2)],
      });
      assertEquals([fixed.status, fixed.calls], [200, 2], where + fixed.body);
      assert(!fixed.body.includes(leak), where);
      // 每一份都洩漏：不送出去；跟原本就會擋的標籤同一種結果，不多一種模型呼叫、不多落帳。
      const always = await hint({
        mode,
        env: ON,
        drafts: many(withLabel(leak)),
      });
      const same = await hint({
        mode,
        env: ON,
        drafts: many(withLabel("testStyle")),
      });
      assert(!always.body.includes(leak), where + always.body);
      assertEquals(
        [always.status, always.calls],
        [same.status, same.calls],
        where,
      );
      assertEquals(always.paid, same.paid, where);
      // 關著：不多擋（簡體那一句關著時另有繁體守門，不比）。
      if (leak !== "你对他好奇的时候") {
        const off = await hint({
          mode,
          env: AGENCY,
          drafts: many(withLabel(leak)),
        });
        assertEquals([off.status, off.calls], [200, 1], where + off.body);
        assert(off.body.includes(leak), where);
      }
      // 拆解卡不接這一組守門（PR 8 主審第 1 輪 P1 退回基準）：兩發摘要都含這幾個字樣，
      // 開著跟關著一樣一發、200、照送。殘餘：拆解卡仍可能把這組字樣送出去。
      const cardWith = (label: string) =>
        debriefDraft(game, {
          summary:
            `你約她週六下午喝咖啡，她在${label}回「也太快了吧 先聊聊」。`,
        });
      for (
        const env of [ON, {
          ...ON,
          ...SCORING,
          PRACTICE_PROBE_REMINDER: "true",
        }]
      ) {
        const dOn = await debrief({ mode, env, drafts: many(cardWith(leak)) });
        const dOff = await debrief({
          mode,
          env: AGENCY,
          drafts: many(cardWith(leak)),
        });
        assertEquals([dOn.status, dOn.calls], [200, 1], where + dOn.body);
        assertEquals([dOff.status, dOff.calls], [200, 1], where + dOff.body);
        assertEquals(dOn.card.summary, dOff.card.summary, where);
        assertEquals(dOn.rpcs, dOff.rpcs, where);
        assert(dOn.rpcs.includes("record_practice_debrief"), where);
      }
    }
  }
});

// ── 換角色、存檔的每一種狀況 ──
Deno.test("她談不談邀約只讀這位角色自己的存檔：那一列是別位角色的、沒有那一列、讀不到——一律當作沒有（跟她沒有不舒服時一模一樣），畫面上她的上一則也不看", async () => {
  for (const mode of MODES) {
    const drafts = many(draft(mode, INVITING, INVITING_2));
    const ask = (o: Partial<SideOptions>) =>
      hint({ mode, env: ON, body: NEW_APP, drafts, ...o });
    // 對照：同一位角色、存檔說她拒絕過／還在意／他剛約她先保留——都只給一句方向。
    for (const hold of HOLDS) {
      assertEquals(
        (await ask({ hold })).json.noPasteableKind,
        "guidance",
        `${mode} ${hold}`,
      );
    }
    // 沒有那一列。
    const none = await ask({ thread: null });
    assertEquals(none.status, 200, none.body);
    assertEquals(none.json.noPasteableKind, undefined, mode);
    assertEquals(none.texts.length, 2, mode);
    for (const hold of HOLDS) {
      const where = `${mode} ${hold}`;
      const facts = factsFor(styleFor(hold), {
        inviteStopped: hold === "declined",
      });
      const othersRow = (mood: string) => ({
        profile_id: "practice_girl_002",
        practice_mode: mode,
        temperature_score: 90,
        familiarity_score: 80,
        partner_mood: mood,
        recent_facts: facts,
      });
      // 那一列是別位角色的：她拒絕過、還在意、以後都不要約、心情有防備，全部不帶過來。
      const other = await ask({ thread: othersRow("guarded") });
      assertEquals(other.status, 200, where + other.body);
      assertEquals(other.json.noPasteableKind, undefined, where);
      assertEquals(other.texts, none.texts, where);
      assertEquals(other.paid, [["record_practice_hint", true, true]], where);
      // 指令裡沒有任何一句「這輪不約」。
      for (
        const line of [
          ...Object.values(INVITE_HOLD_COACHING),
          ...Object.values(GAME_INVITE_HOLD_COACHING),
        ]
      ) {
        assert(!other.sent[0].includes(quoted(line)), where);
      }
      // 讀存檔那一步出錯：跟關著時同一種結果；拿得到提示的話也當作沒有。
      const broken = await ask({ hold, more: { threadError: "boom" } });
      const brokenOff = await hint({
        mode,
        env: AGENCY,
        body: NEW_APP,
        drafts,
        hold,
        more: { threadError: "boom" },
      });
      assertEquals(broken.status, brokenOff.status, where);
      if (broken.status === 200) {
        assertEquals(broken.json.noPasteableKind, undefined, where);
      }
      // 拆解卡也一樣：別位角色的存檔不帶過來，建議句在約也照給（跟關著一樣一發）。
      const d = await debrief({
        mode,
        env: ON,
        drafts: many(
          debriefDraft(mode === "game", { suggestedLine: INVITING }),
        ),
        thread: othersRow("annoyed"),
      });
      assertEquals([d.status, d.calls], [200, 1], where + d.body);
      assertEquals(d.card.suggestedLine, INVITING, where);
      for (const line of Object.values(DEBRIEF_HOLD_NEXT)) {
        assert(!d.sent[0].includes(line), where);
      }
    }
  }
});

Deno.test("存檔的每一種狀況（這一刀沒有多存任何一格）：重送、那一輪存檔沒寫成、被較舊的請求蓋掉、壞值、換新的一場、心情——各自讀成什麼", async () => {
  const drafts = many(draft("beginner", INVITING, INVITING_2));
  const kind = async (o: Partial<SideOptions>) => {
    const r = await hint({ env: ON, body: NEW_APP, drafts, ...o });
    assertEquals(r.status, 200, r.body);
    return [r.json.noPasteableKind ?? null, r.json.noPasteableReason ?? null];
  };
  const NONE = [null, null];
  const guided = (hold: InviteHold) => ["guidance", HOLD_GUIDANCE[hold]];
  const style = (o: Json) => factsFor({ ...styleFor(null), ...o });
  // 同一則重送（同一份存檔、同一段對話）：兩次讀到的一樣。
  assertEquals(await kind({ hold: "not_now" }), guided("not_now"));
  assertEquals(await kind({ hold: "not_now" }), guided("not_now"));
  // 他最後這一則的存檔沒寫成、或被較舊的請求蓋掉（存檔停在別一則）：不讀畫面上她的上一則。
  assertEquals(
    await kind({
      facts: style({
        heatBefore: {
          at: heatTurnKeys([{ role: "user", text: "別的話" }]).now,
          session: SESSION,
        },
      }),
    }),
    NONE,
  );
  // 存檔是別一場寫的（場次對不上）：一樣不讀。
  assertEquals(
    await kind({
      facts: style({
        heatBefore: {
          at: heatTurnKeys(ASKED).now,
          session: heatSessionKey("other-session"),
        },
      }),
    }),
    NONE,
  );
  // 沒有 heatBefore（開關打開以前的舊存檔）、壞值：不讀。
  for (
    const heatBefore of [undefined, null, "壞值", 5, [], { at: 5, session: [] }]
  ) {
    assertEquals(
      await kind({ facts: style({ heatBefore }) }),
      NONE,
      JSON.stringify(heatBefore),
    );
  }
  // 整格壞掉、不是物件：當作沒有，不會壞。
  for (
    const replyStyle of [null, "壞值", 7, [], {
      version: 99,
      priorDecline: true,
    }]
  ) {
    const r = await hint({
      env: ON,
      body: NEW_APP,
      drafts,
      facts: { source: "practice_chat", replyStyle },
    });
    assertEquals(r.status, 200, JSON.stringify(replyStyle));
    assertEquals(r.json.noPasteableKind, undefined);
  }
  for (const facts of ["壞值", 5, []]) {
    const r = await hint({ env: ON, body: NEW_APP, drafts, facts });
    assertEquals(r.status, 200, JSON.stringify(facts));
    assertEquals(r.json.noPasteableKind, undefined);
  }
  // 存檔記的「明確拒絕過」是這一場的：算；是上一場的：不帶過來。
  assertEquals(
    await kind({
      facts: style({
        priorDecline: true,
        declinedIn: SESSION,
        heatBefore: undefined,
      }),
    }),
    guided("declined"),
  );
  assertEquals(
    await kind({
      facts: style({
        priorDecline: true,
        declinedIn: heatSessionKey("last-session"),
        heatBefore: undefined,
      }),
    }),
    NONE,
  );
  // 「以後也不要約」（整段關係）：換場也算。
  assertEquals(
    await kind({
      facts: factsFor({ ...styleFor(null), heatBefore: undefined }, {
        inviteStopped: true,
      }),
    }),
    guided("declined"),
  );
  // 還在意：算有防備，而且蓋過拒絕過。
  assertEquals(
    await kind({
      facts: style({
        repairing: true,
        priorDecline: true,
        declinedIn: SESSION,
      }),
    }),
    guided("wary"),
  );
  // 這位角色那一列記的心情有防備、不爽：算；其餘心情不算。
  const threadWith = (mood: string | null) => ({
    profile_id: GIRL.beginner,
    practice_mode: "beginner",
    temperature_score: 90,
    familiarity_score: 80,
    ...(mood ? { partner_mood: mood } : {}),
    recent_facts: factsFor({ ...styleFor(null), heatBefore: undefined }),
  });
  assertEquals(await kind({ thread: threadWith("guarded") }), guided("wary"));
  assertEquals(await kind({ thread: threadWith("annoyed") }), guided("wary"));
  for (
    const mood of ["neutral", "curious", "amused", "comfortable", null, "亂填"]
  ) {
    assertEquals(await kind({ thread: threadWith(mood) }), NONE, String(mood));
  }
  // 場次帳本的心情不看（帳本不分角色）。
  const ledgerMood = await hint({
    env: ON,
    body: NEW_APP,
    drafts,
    thread: threadWith(null),
    more: {
      ledger: ledger({
        ai_count: 1,
        charged: true,
        practice_mode: "beginner",
        hint_count: 0,
        temperature_score: 90,
        familiarity_score: 80,
        partner_mood: "annoyed",
      }),
    },
  });
  assertEquals(ledgerMood.status, 200, ledgerMood.body);
  assertEquals(ledgerMood.json.noPasteableKind, undefined, ledgerMood.body);
  // 她後來自己開口約：他剛約、她先保留那一種就不算了。
  const sheAsks: PracticeTurn[] = [ASKED[0], {
    role: "ai",
    text: "不然禮拜六一起去吃？",
  }];
  assertEquals(await kind({ turns: sheAsks, hold: "not_now" }), NONE);
});

// ── 拆解卡 ──
Deno.test("拆解卡看帳本的模式、不看請求填的模式：九種組合——帳本是新手或 Game 才有這一組（指令多一行、建議句在約打回）；帳本是一般模式時，請求填什麼都跟關著一模一樣", async () => {
  for (const requested of ALL_MODES) {
    for (const ledgerMode of ALL_MODES) {
      const where = `請求 ${requested}／帳本 ${ledgerMode}`;
      const game = ledgerMode === "game";
      const ask = (env: Record<string, string>, o: Record<string, unknown>) =>
        debrief({
          mode: requested,
          ledgerMode,
          hold: "declined",
          env,
          drafts: many(debriefDraft(game, o)),
        });
      const all = { ...ON, ...SCORING, PRACTICE_PROBE_REMINDER: "true" };
      const leak = {
        summary:
          "你約她週六下午喝咖啡，她在你對他好奇的時候回「也太快了吧 先聊聊」。",
      };
      const inviting = { suggestedLine: INVITING };
      const fine = await ask(all, {});
      assertEquals([fine.status, fine.calls], [200, 1], where + fine.body);
      const line =
        `下次第一句與建議句要不要約，看這裡：${DEBRIEF_HOLD_NEXT.declined}`;
      const leaked = await ask(all, leak);
      const invited = await ask(all, inviting);
      if (ledgerMode === "standard") {
        // 一般模式：指令沒有那一行；標籤照送；建議句在約照給；每一面跟只開 agency 一樣。
        assert(!fine.sent[0].includes(line), where);
        assertEquals(
          [leaked.status, leaked.calls],
          [200, 1],
          where + leaked.body,
        );
        assert(leaked.body.includes("你對他好奇的時候"), where);
        assertEquals([invited.status, invited.calls], [200, 1], where);
        assertEquals(invited.card.suggestedLine, INVITING, where);
        for (const o of [{}, leak, inviting]) {
          const on = await ask(ON, o), off = await ask(AGENCY, o);
          assertEquals(faces(on), faces(off), where);
        }
      } else {
        assert(fine.sent[0].includes(line), where);
        // 新標籤拆解卡不守（退回基準）：一發、200、照送。
        assertEquals(
          [leaked.status, leaked.calls],
          [200, 1],
          where + leaked.body,
        );
        assert(leaked.body.includes("你對他好奇的時候"), where);
        // 建議句在約：打回重寫（兩發）；Game 借另一句，新手只有一句、照模型寫的留著。
        assertEquals(
          [invited.status, invited.calls],
          [200, 2],
          where + invited.body,
        );
        if (game) {
          assertEquals(invited.card.suggestedLine, FINE_2, where);
          assert(!invites(invited.card.gameBreakdown.nextFirstLine), where);
        } else assertEquals(invited.card.suggestedLine, INVITING, where);
        // 關著：一發、照給、標籤照送。
        const offLeak = await ask(AGENCY, leak);
        assertEquals([offLeak.status, offLeak.calls], [200, 1], where);
        const offInvite = await ask(AGENCY, inviting);
        assertEquals([offInvite.status, offInvite.calls], [200, 1], where);
        assertEquals(offInvite.card.suggestedLine, INVITING, where);
      }
    }
  }
});

Deno.test("拆解卡：她結束前不談邀約（三種）× 新手與 Game——指令寫明下次怎麼開頭；講評裡叫他約的整句拿掉（不重寫）；建議句在約就打回重寫，第二份好了給第二份；優點與機率理由不動；落帳跟關著一樣一筆", async () => {
  for (const mode of MODES) {
    const game = mode === "game";
    for (const hold of HOLDS) {
      const where = `${mode} ${hold}`;
      const ask = (drafts: string[], env = ON) =>
        debrief({ mode, hold, env, drafts });
      const fine = await ask([debriefDraft(game)]);
      assertEquals([fine.status, fine.calls], [200, 1], where + fine.body);
      assert(
        fine.sent[0].includes(
          `下次第一句與建議句要不要約，看這裡：${DEBRIEF_HOLD_NEXT[hold]}`,
        ),
        where,
      );
      // 講評裡叫他約：拿掉那一句，一發。
      const advised = await ask([
        debriefDraft(game, {
          nextInviteMove: "過兩天再約一次。",
          watchouts: [
            "她說「也太快了吧 先聊聊」，代表她想先多聊一點，要先接住。",
            "找機會約她見面。",
          ],
          ...(game
            ? { gameBreakdown: { inviteDirection: "下次直接約時間。" } }
            : {}),
        }),
      ]);
      assertEquals(
        [advised.status, advised.calls],
        [200, 1],
        where + advised.body,
      );
      assertEquals(advised.card.nextInviteMove, DEBRIEF_HOLD_NEXT[hold], where);
      assertEquals(advised.card.watchouts.length, 1, where);
      if (game) {
        assertEquals(
          advised.card.gameBreakdown.inviteDirection,
          DEBRIEF_HOLD_NEXT[hold],
          where,
        );
      }
      assertEquals(advised.card.strengths, fine.card.strengths, where);
      assertEquals(
        advised.card.dateChanceReason,
        fine.card.dateChanceReason,
        where,
      );
      // 建議句在約：打回；第二份好了就給第二份。
      const fixed = await ask([
        debriefDraft(game, { suggestedLine: INVITING }),
        debriefDraft(game),
      ]);
      assertEquals([fixed.status, fixed.calls], [200, 2], where + fixed.body);
      assertEquals(fixed.card.suggestedLine, FINE, where);
      // 落帳：每一種都跟關著一樣，一筆 record_practice_debrief。
      const off = await ask([debriefDraft(game)], AGENCY);
      const count = (r: { rpcs: string[] }) =>
        r.rpcs.filter((fn) => fn === "record_practice_debrief").length;
      assertEquals(
        [count(fine), count(advised), count(fixed), count(off)],
        [1, 1, 1, 1],
        where,
      );
      // 關著：指令沒有那一行。
      assert(!off.sent[0].includes("下次第一句與建議句要不要約"), where);
    }
    // 她沒有不談邀約：那一行照原本的方向。
    const free = await debrief({
      mode,
      hold: null,
      turns: [ASKED[0], { role: "ai", text: "好啊 幾點" }],
      env: ON,
      drafts: many(validDebriefJson()),
    });
    assert(
      free.sent[0].includes(
        game
          ? "看這裡：照 speedInviteDirection 的方向。"
          : "看這裡：照上面的邀約成熟度。",
      ),
      mode,
    );
  }
});

Deno.test("拆解卡自查（PR 8 主審第 1 輪）：基準拿得到卡的，開著也拿得到——模型每一份都寫滿教他約的句子（建議句、下一步、注意點、Game 兩句台詞全在約）仍然 200、最多兩發；第一份在約、第二份模型出錯或寫壞，也用第一份補救成 200", async () => {
  for (const mode of MODES) {
    const game = mode === "game";
    const full = debriefDraft(game, {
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
    });
    for (const hold of HOLDS) {
      for (
        const [name, drafts] of [
          ["每一份都在約", many<string | Error>(full)],
          ["第二份模型出錯", [full, ...many<string | Error>(new Error("529"))]],
          ["第二份不是 JSON", [full, ...many<string | Error>("這不是 JSON")]],
          ["第二份空物件", [full, ...many<string | Error>("{}")]],
        ] as const
      ) {
        const where = `${mode} ${hold} ${name}`;
        const on = await debrief({ mode, hold, env: ON, drafts: [...drafts] });
        const off = await debrief({
          mode,
          hold,
          env: AGENCY,
          drafts: [...drafts],
        });
        assertEquals([off.status, off.calls], [200, 1], where + off.body);
        assertEquals(on.status, 200, where + on.body);
        assert(on.calls <= 2, where);
        assertEquals(
          on.rpcs.filter((fn) => fn === "record_practice_debrief").length,
          off.rpcs.filter((fn) => fn === "record_practice_debrief").length,
          where,
        );
        // 優點與機率理由沒被動到。
        assertEquals(on.card.strengths, off.card.strengths, where);
      }
    }
  }
});

Deno.test("拆解卡寫不出來：模型出錯、不是 JSON、缺欄位、型別錯——狀態與回應跟基準一模一樣、不落帳、寫入權有放掉", async () => {
  for (const mode of MODES) {
    for (
      const [name, drafts] of [
        ["模型出錯", many<string | Error>(new Error("upstream 529"))],
        ["不是 JSON", many("這不是 JSON")],
        ["空物件", many("{}")],
        [
          "型別錯",
          many(
            JSON.stringify({ summary: 5, strengths: "x", suggestedLine: {} }),
          ),
        ],
        ["null", many("null")],
      ] as [string, (string | Error)[]][]
    ) {
      const where = `${mode} ${name}`;
      const on = await debrief({ mode, hold: "declined", env: ON, drafts });
      const off = await debrief({
        mode,
        hold: "declined",
        env: AGENCY,
        drafts,
      });
      assertEquals(on.status, off.status, where + on.body);
      assertEquals(on.json, off.json, where);
      assert(on.status >= 500, where);
      assertEquals(on.calls, off.calls, where);
      assertEquals(on.rpcs, off.rpcs, where);
      assert(!on.rpcs.includes("record_practice_debrief"), where);
      assert(on.rpcs.includes("release_practice_debrief_generation"), where);
    }
  }
});

// ── 說法一致、沒打問號的問句 ──
Deno.test("提示與拆解卡的說法跟她、跟判定一致：開著時換成 PR 7 的說法（每一句剛好一次）、不帶「她會怎麼考他」；關著、一般模式照舊", async () => {
  const turns: PracticeTurn[] = [
    { role: "user", text: "我昨天自己煮火鍋" },
    { role: "ai", text: "那你衝浪嗎" },
  ];
  const count = (text: string, part: string) =>
    text.split(quoted(part)).length - 1;
  for (const mode of MODES) {
    const table = mode === "game"
      ? PROBE_HINT_REWRITES
      : PROBE_HINT_REWRITES.slice(0, 2);
    const h = (env: Record<string, string>) =>
      hint({ mode, turns, hold: null, env, drafts: many(validHintJson()) });
    const on = await h(ON), off = await h(AGENCY);
    for (const [from, to] of table) {
      assertEquals(
        [count(on.sent[0], from), count(on.sent[0], to)],
        [0, 1],
        `${mode} ${to.slice(0, 20)}`,
      );
      assertEquals(
        [count(off.sent[0], from), count(off.sent[0], to)],
        [1, 0],
        `${mode} ${from.slice(0, 20)}`,
      );
    }
    assert(
      off.sent[0].includes("testStyle") && !on.sent[0].includes("testStyle"),
      mode,
    );
    assert(on.sent[0].includes("一句就好"), mode);
  }
  const d = (mode: Mode, env: Record<string, string>) =>
    debrief({
      mode,
      turns,
      hold: null,
      env,
      drafts: many(validDebriefJson()),
    });
  const [from, to] = PROBE_DEBRIEF_REWRITES[0];
  const gOn = await d("game", ON), gOff = await d("game", AGENCY);
  assertEquals([count(gOn.sent[0], from), count(gOn.sent[0], to)], [0, 1]);
  assertEquals([count(gOff.sent[0], from), count(gOff.sent[0], to)], [1, 0]);
  // （拆解卡帶不帶「她會怎麼考他」那一行要看聊到哪一階，這段對話本來就沒帶；有帶的情況
  // 在 `heat_coach_test.ts` 守。）
  assert(!gOn.sent[0].includes("testStyle"));
  // 一般模式：一個字都不動。
  assertEquals(
    (await d("standard", ON)).sent,
    (await d("standard", AGENCY)).sent,
  );
});

Deno.test("沒打問號的問句，提示和拆解卡也算在問她（跟聊天同一個判法）：他問「跑多久」——關著被當成沒接上，開著不算；帳本是一般模式的拆解卡照舊", async () => {
  const shortTalk: PracticeTurn[] = [
    { role: "ai", text: "我最近都在跑步" },
    { role: "user", text: "跑多久" },
    { role: "ai", text: "蛤" },
  ];
  const asked: PracticeTurn[] = [
    { role: "user", text: "嗨" },
    { role: "ai", text: "我最近都在跑步" },
    { role: "user", text: "跑多久" },
    { role: "ai", text: "大概半小時吧" },
  ];
  const kindOf = (r: Hint) =>
    r.lines.map((l) => /"coachingKind":"(\w+)"/u.exec(l)?.[1]).find(Boolean);
  const repairsOf = (r: { lines: string[] }) =>
    Number(
      r.lines.map((l) => /"repairTurnCount":(\d+)/u.exec(l)?.[1]).find((x) =>
        x !== undefined
      ),
    );
  for (const mode of MODES) {
    const h = (env: Record<string, string>) =>
      hint({
        mode,
        turns: asked,
        hold: null,
        env,
        drafts: many(validHintJson()),
      });
    const off = await h(AGENCY), on = await h(ON);
    assertEquals(kindOf(off), "answer_her_question", mode);
    assertEquals(kindOf(on), "none", mode);
    assert(off.sent[0].includes("這輪先處理沒接上"), mode);
    assert(!on.sent[0].includes("這輪先處理沒接上"), mode);
    const d = (env: Record<string, string>, ledgerMode: Mode = mode) =>
      debrief({
        mode,
        ledgerMode,
        turns: shortTalk,
        hold: null,
        env,
        drafts: many(validDebriefJson()),
      });
    assertEquals(repairsOf(await d(AGENCY)), 1, mode);
    assertEquals(repairsOf(await d(ON)), 0, mode);
    // 帳本是一般模式（請求填新手或 Game）：照舊算一輪沒接上。
    assertEquals(repairsOf(await d(ON, "standard")), 1, mode);
  }
});

// ── 模型呼叫次數、指令多了幾個字、很長的重複字串 ──
Deno.test("沒有多任何一種模型呼叫：提示與拆解卡最壞都還是兩發（跟關著的上限一樣），沒有叫到 DeepSeek；指令多出來的字數有上限", async () => {
  const report: string[] = [];
  const signed = (n: number) => `${n >= 0 ? "+" : ""}${n}`;
  for (const mode of MODES) {
    const game = mode === "game";
    for (const hold of [null, ...HOLDS]) {
      const where = `${mode} ${hold}`;
      const chars = (r: { lines: string[] }) =>
        Number(
          r.lines.map((l) => /"promptChars":(\d+)/u.exec(l)?.[1]).find((x) =>
            x !== undefined
          ),
        );
      const h = (env: Record<string, string>, drafts: string[]) =>
        hint({ mode, hold, env, body: NEW_APP, drafts });
      const worst = await h(ON, many(draft(mode, INVITING, INVITING_2), 8));
      const worstOff = await h(
        AGENCY,
        many(draft(mode, INVITING, INVITING_2), 8),
      );
      assert(worst.calls <= 2 && worstOff.calls <= 2, where);
      const on = await h(ON, [draft(mode, FINE, FINE_2)]);
      const off = await h(AGENCY, [draft(mode, FINE, FINE_2)]);
      assertEquals([on.calls, off.calls], [1, 1], where);
      const d = (env: Record<string, string>, drafts: string[]) =>
        debrief({ mode, hold, env, drafts });
      const dWorst = await d(
        ON,
        many(
          debriefDraft(game, {
            suggestedLine: INVITING,
            gameBreakdown: { nextFirstLine: INVITING_2 },
          }),
          8,
        ),
      );
      assert(dWorst.calls <= 2, where);
      const dOn = await d(ON, [debriefDraft(game)]);
      const dOff = await d(AGENCY, [debriefDraft(game)]);
      assertEquals([dOn.calls, dOff.calls], [1, 1], where);
      const extra = [chars(on) - chars(off), chars(dOn) - chars(dOff)];
      report.push(
        `${mode}/${hold ?? "沒有不談"}：提示 ${signed(extra[0])}、拆解卡 ${
          signed(extra[1])
        }`,
      );
      assert(extra[0] < 900 && extra[1] < 400, `${where} ${extra}`);
    }
  }
  console.log(`指令字數（開著減關著）：${report.join("；")}`);
});

Deno.test("模型回很長、重複的字（單一個字 × 600、30 個哈、499 個☀＋甲）：提示與拆解卡、存過的提示，開著不會比關著慢一截", async () => {
  const shapes: [string, string][] = [
    ["約 × 600", "約".repeat(600)],
    ["哈 × 600", "哈".repeat(600)],
    ["激 × 600", "激".repeat(600)],
    ["30 個哈＋嗯", `${"哈".repeat(30)}${"嗯".repeat(570)}`],
    ["499 個☀＋甲", `${"☀".repeat(499)}甲`],
    ["下次再約她。× 150", "下次再約她。".repeat(150)],
  ];
  const median = async (work: () => Promise<{ ms: number }>) => {
    await work();
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) samples.push((await work()).ms);
    return samples.sort((x, y) => x - y)[2];
  };
  const report: string[] = [];
  for (const mode of MODES) {
    const game = mode === "game";
    for (const [name, text] of shapes) {
      const hintDrafts = many(
        JSON.stringify({ warmUp: text, steady: `${text}嗯`, coaching: text }),
      );
      const cardDrafts = many(
        debriefDraft(game, {
          summary: text,
          watchouts: [text, text],
          suggestedLine: text,
          nextInviteMove: text,
          ...(game
            ? { gameBreakdown: { nextFirstLine: text, inviteDirection: text } }
            : {}),
        }),
      );
      const hOff = await median(() =>
        hint({
          mode,
          hold: "declined",
          env: AGENCY,
          body: NEW_APP,
          drafts: hintDrafts,
        })
      );
      const hOn = await median(() =>
        hint({
          mode,
          hold: "declined",
          env: ON,
          body: NEW_APP,
          drafts: hintDrafts,
        })
      );
      const dOff = await median(() =>
        debrief({ mode, hold: "declined", env: AGENCY, drafts: cardDrafts })
      );
      const dOn = await median(() =>
        debrief({ mode, hold: "declined", env: ON, drafts: cardDrafts })
      );
      // 門檻寫得很寬（關著的兩倍再加 150 ms），只擋「慢一截」，不擋機器抖動。
      assert(hOn < hOff * 2 + 150, `提示 ${mode} ${name} 關 ${hOff} 開 ${hOn}`);
      assert(
        dOn < dOff * 2 + 150,
        `拆解卡 ${mode} ${name} 關 ${dOff} 開 ${dOn}`,
      );
      // 存過的提示（已付過、預先準備的）裡是這種字：落帳前再看一次也很快。
      const long = [cardOf("warm_up", text), cardOf("steady", `${text}嗯`)];
      const kept: string[] = [];
      for (const state of ["settled", "prefetched"] as const) {
        const more = stored(long, state, { coaching: text });
        const body = { ...NEW_APP, requestId: "press-1", prefetch: false };
        const off = await median(() =>
          hint({
            mode,
            env: { ...AGENCY, ...PREFETCH },
            body,
            drafts: [],
            more,
          })
        );
        const on = await median(() =>
          hint({ mode, env: { ...ON, ...PREFETCH }, body, drafts: [], more })
        );
        assert(
          on < off * 2 + 150,
          `存過的 ${state} ${mode} ${name} 關 ${off} 開 ${on}`,
        );
        kept.push(`${off.toFixed(0)}／${on.toFixed(0)}`);
      }
      report.push(
        `${mode} ${name}：提示 ${hOff.toFixed(0)}／${hOn.toFixed(0)}、拆解卡 ${
          dOff.toFixed(0)
        }／${dOn.toFixed(0)}、已付過 ${kept[0]}、預先準備 ${kept[1]}`,
      );
    }
  }
  console.log(`整個請求的時間（關／開，中位數 ms）：${report.join("；")}`);
});
