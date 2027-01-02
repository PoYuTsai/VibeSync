// 升溫改版 PR 6 的另一張（PRACTICE_HEAT_SCORING）：小失誤補得快。
//
// 從 handler 進，一個請求接一個請求跑，看回應的分數、打了哪幾支 RPC、帳本最後長什麼樣。
// 帳本那一列用下面的 `Db` 當替身：兩支計分函式的比對規則照 migration 寫（分數和待補同一筆、
// 都對得上才寫；待補綁著角色；舊函式一寫，待補就失效；新的待補由資料庫照它實際寫入的溫度變化
// 自己算，請求只帶做法 `p_heat_refill_rule`）。每一場從 0 開始，不跨場。真的資料庫行為由
// `heat_refill_migration_postgres_test.ts` 守。規則本身（純函式）在 `heat_refill_test.ts`。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import {
  chatBody,
  ledger,
  makeFake,
  makeRequest,
  type RpcResult,
} from "./handler_test_fake.ts";

type Mode = "beginner" | "game";
type Turn = { role: string; text: string };
// deno-lint-ignore no-explicit-any
type Json = any;

const SCORING = { PRACTICE_HEAT_SCORING: "true" };
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  game: "practice_girl_004",
};
const READ = "get_practice_heat_refill";
const WRITE = "update_practice_learning_state_v3";
/** 還沒換版的 Edge（`828407f49`）打的那一支：請求自己帶新的待補。新版不打。 */
const V2_WRITE = "update_practice_learning_state_v2";
const OLD_WRITE = "update_practice_learning_state";
const UPSERT = "upsert_practice_relationship_thread";
const MISSING =
  "Could not find the function public.get_practice_heat_refill(p_profile_id, p_session_id, p_user_id) in the schema cache";

const JUDGE = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    connection: "caught",
    impact: "minor",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "neutral",
    moodConfidence: 0.9,
    innerThought: "",
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
    ...o,
  });
/** 太急：Game 一般難度扣 4 分（規格的例子）。 */
const PUSHY = JUDGE({
  connection: "neutral",
  boundary: "pushy",
  impact: "medium",
});
const OVERSTEP = JUDGE({ connection: "overstepped", boundary: "overstep" });

/** 他每一輪說的話：都不一樣、都是在分享，才不會被「只問不聊」「重複」擋下。 */
const LINES = [
  "後來我都改點無糖拿鐵了",
  "昨天那間麵店老闆多給我一顆蛋",
  "我週末把陽台的植物全部換盆了",
  "剛剛在巷口看到一隻超胖的橘貓",
  "我最近在學煮咖哩，失敗三次了",
  "上禮拜去爬象山，腿到今天還在痠",
];
const OPENING: Turn[] = [
  { role: "user", text: "剛下班 今天冷死" },
  { role: "ai", text: "真的 我手套都忘了帶" },
];

interface Session {
  mode: Mode;
  temperature: number;
  familiarity: number;
  aiCount: number;
  /** 帳本上有效的待補；null＝沒有（沒記過，或被舊函式的寫入弄失效）。 */
  refill: number | null;
  /** 這份待補是哪一位角色的；換了角色就當沒有。 */
  refillProfile?: string;
}

/** 假的資料庫：一位使用者的場次列與關係列，接在每一個請求的 fake 上。 */
class Db {
  sessions = new Map<string, Session>();
  thread: Record<string, unknown> | null = null;
  /** false＝migration 還沒套：兩支新函式都不存在。 */
  applied = true;
  /** 下一次呼叫這支 RPC 之前先做的事（模擬別的請求剛好插進來），做完就拿掉。 */
  before = new Map<string, () => void>();
  /** 下一次呼叫這支 RPC 的結果換成這個（`applyFirst`＝先照常寫進去再回錯）。 */
  fail = new Map<string, { result: RpcResult; applyFirst?: boolean }>();
  calls: Array<{ fn: string; params: Json }> = [];

  /** 這一列對這位角色來說有效的待補。 */
  private valid(session: Session | undefined, profileId: unknown) {
    return session && session.refillProfile === profileId
      ? session.refill
      : null;
  }

  rpc = (fn: string, params: Json): RpcResult | undefined => {
    this.calls.push({ fn, params });
    const hook = this.before.get(fn);
    if (hook) {
      this.before.delete(fn);
      hook();
    }
    const failure = this.fail.get(fn);
    if (failure) {
      this.fail.delete(fn);
      if (failure.applyFirst) this.run(fn, params);
      return failure.result;
    }
    return this.run(fn, params);
  };

  private run(fn: string, p: Json): RpcResult | undefined {
    const session = this.sessions.get(p.p_session_id);
    const clamp = (n: number) => Math.max(0, Math.min(100, n));
    const limit = session?.mode === "game" ? 18 : 12;
    const capped = (n: number) => Math.max(-limit, Math.min(limit, n));
    if (
      fn === "commit_practice_chat_turn" ||
      fn === "commit_practice_chat_free_trial_turn"
    ) {
      const row = session ?? {
        mode: p.p_practice_mode,
        temperature: p.p_temperature_score,
        familiarity: p.p_familiarity_score ?? 0,
        aiCount: 0,
        refill: null,
      };
      row.aiCount++;
      this.sessions.set(p.p_session_id, row);
      return { data: { new_ai_count: row.aiCount, did_charge: false } };
    }
    if (fn === READ) {
      if (!this.applied) return { error: MISSING, errorCode: "PGRST202" };
      return {
        data: {
          session_exists: session !== undefined,
          heat_refill: this.valid(session, p.p_profile_id),
        },
      };
    }
    if (fn === OLD_WRITE || fn === WRITE || fn === V2_WRITE) {
      // v2 與 v3 都是這支 migration 的：一起存在、一起不存在。
      const tracks = fn !== OLD_WRITE;
      if (tracks && !this.applied) {
        return { error: MISSING, errorCode: "PGRST202" };
      }
      const matches = session !== undefined &&
        session.temperature === p.p_expected_temperature_score &&
        session.familiarity === p.p_expected_familiarity_score &&
        (!tracks ||
          this.valid(session, p.p_profile_id) === p.p_expected_heat_refill);
      if (
        fn === WRITE &&
        !["track", "keep", "clear"].includes(p.p_heat_refill_rule)
      ) {
        return { error: "invalid p_heat_refill_rule", errorCode: "P0001" };
      }
      if (matches) {
        const before = session.temperature;
        const carried = this.valid(session, p.p_profile_id) ?? 0;
        session.temperature = clamp(
          session.temperature + capped(p.p_temperature_delta),
        );
        session.familiarity = clamp(
          session.familiarity + capped(p.p_familiarity_delta),
        );
        // 舊函式不認得待補：它一寫，帳本上的待補就失效。
        // 新函式照帳本實際動了幾度算（下限 0、上限 100、一輪的加減上限都算在內）。
        // v2 照請求帶來的數字寫（還沒換版的 Edge 照判定扣幾分算好送來）。
        session.refill = !tracks
          ? null
          : fn === V2_WRITE
          ? p.p_new_heat_refill
          : p.p_heat_refill_rule === "keep"
          ? carried
          : p.p_heat_refill_rule === "clear"
          ? 0
          : Math.max(0, Math.min(8, carried - (session.temperature - before)));
        session.refillProfile = tracks ? p.p_profile_id : undefined;
      }
      return {
        data: {
          updated: matches,
          temperature_score: session?.temperature ?? null,
          familiarity_score: session?.familiarity ?? null,
          partner_mood: p.p_partner_mood ?? "neutral",
          partner_inner_thought: p.p_partner_inner_thought ?? "",
          ...(tracks
            ? { heat_refill: this.valid(session, p.p_profile_id) }
            : {}),
        },
      };
    }
    if (fn === UPSERT) {
      this.thread = {
        profile_id: p.p_profile_id,
        practice_mode: p.p_practice_mode,
        temperature_score: p.p_temperature_score,
        familiarity_score: p.p_familiarity_score,
        relationship_score: p.p_relationship_score,
        partner_mood: p.p_partner_mood,
        invite_stage: p.p_invite_stage,
        recent_facts: p.p_recent_facts,
      };
      return { data: true };
    }
    return undefined;
  }

  count(fn: string) {
    return this.calls.filter((c) => c.fn === fn).length;
  }
  last(fn: string) {
    return this.calls.filter((c) => c.fn === fn).at(-1)?.params;
  }
  /** 存檔（關係列）的 recent_facts。 */
  get facts() {
    return this.thread?.recent_facts as Json;
  }
}

/** 一場已經聊開的 Game：70 度、熟悉度 55，帳本列和關係列都在。 */
function seeded(o: Partial<Session> = {}, sessionId = "session-1") {
  const db = new Db();
  const session: Session = {
    mode: "game",
    temperature: 70,
    familiarity: 55,
    aiCount: 1,
    refill: null,
    ...o,
  };
  session.refillProfile ??= GIRL[session.mode];
  db.sessions.set(sessionId, session);
  db.thread = {
    profile_id: GIRL[session.mode],
    practice_mode: session.mode,
    temperature_score: session.temperature,
    familiarity_score: session.familiarity,
    recent_facts: {
      source: "practice_chat",
      aiTurnCount: session.aiCount,
      replyStyle: { version: 1, priorDecline: false, recentActs: [] },
      conversationAgency: {
        ...INITIAL_CONVERSATION_AGENCY_STATE,
        askedAboutUser: true,
      },
    },
  };
  return db;
}

interface Ask {
  session?: string;
  mode?: Mode;
  judge?: string;
  say?: string;
  turns?: Turn[];
  env?: Record<string, string>;
  profileId?: string;
}

/** 組一個請求（還沒送）。帳本與存檔在這一刻讀：同時組兩個，就是兩個請求同時進來。 */
function prepare(db: Db, o: Ask = {}) {
  const sessionId = o.session ?? "session-1";
  const row = db.sessions.get(sessionId);
  const mode = o.mode ?? row?.mode ?? "game";
  const said = row?.aiCount ?? 0;
  const turns = o.turns ?? [
    ...OPENING,
    { role: "user", text: o.say ?? LINES[said % LINES.length] },
  ];
  const fake = makeFake({
    ledger: row
      ? ledger({
        ai_count: row.aiCount,
        charged: true,
        practice_mode: row.mode,
        temperature_score: row.temperature,
        familiarity_score: row.familiarity,
      })
      : null,
    thread: db.thread,
    drawEvents: [{ profile_id: GIRL.game }],
    env: {
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      ...(o.env ?? SCORING),
    },
    deepSeekReplies: ["那也太慘", o.judge ?? JUDGE()],
    rpcImpl: db.rpc,
  } as Json);
  const request = makeRequest(chatBody({
    sessionId,
    practiceMode: mode,
    turns,
    profileId: o.profileId ?? GIRL[mode],
    visiblePracticeThreadId: "thread-visible-1",
    temperatureScore: row?.temperature ?? 30,
    familiarityScore: row?.familiarity ?? 10,
  }));
  return async () => {
    const response = await fake.handler(request);
    const json = await response.json();
    await Promise.allSettled(fake.state.backgroundTasks);
    return {
      status: response.status,
      json,
      score: json.temperature?.score as number,
      delta: json.temperature?.delta as number,
      models: fake.state.deepSeekCalls.length + fake.state.claudeCalls.length,
    };
  };
}

/** 跑一段，順便把這段印的紀錄收起來（一次只開一個，不並行覆寫 console）。 */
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
const send = async (db: Db, o: Ask = {}) => (await quiet(prepare(db, o)))[0];
const sendLogged = (db: Db, o: Ask = {}) => quiet(prepare(db, o));
const row = (db: Db, id = "session-1") => {
  const s = db.sessions.get(id)!;
  return [s.temperature, s.refill];
};
const KEPT = { temperature: 66, familiarity: 54, refill: 4 };

// ── 規格的例子，一輪一個請求 ──
Deno.test("Game 70 度太急 −4 到 66，接好一句 +4 回到 70，再接好一句 +1；分數和待補每一輪同一筆寫入", async () => {
  const db = seeded();
  const slip = await send(db, { judge: PUSHY });
  assertEquals([slip.status, slip.score, slip.delta], [200, 66, -4]);
  assertEquals(row(db), [66, 4]);

  const back = await send(db);
  assertEquals([back.status, back.score, back.delta], [200, 70, 4]);
  assertEquals(row(db), [70, 0]);
  // 存檔不記待補：每一場從 0 開始。
  assertEquals("heatRefill" in db.facts, false);

  const next = await send(db);
  assertEquals([next.status, next.score, next.delta], [200, 71, 1]);
  assertEquals(row(db), [71, 0]);

  // 三輪都只打新的那一支，舊的一次都沒打；每一輪讀一次。
  assertEquals([db.count(READ), db.count(WRITE), db.count(OLD_WRITE)], [
    3,
    3,
    0,
  ]);
  const writes = db.calls.filter((c) => c.fn === WRITE).map((c) => [
    c.params.p_expected_temperature_score,
    c.params.p_temperature_delta,
    c.params.p_expected_heat_refill,
    c.params.p_heat_refill_rule,
  ]);
  // 請求只帶做法，不帶新的待補：那個數字由資料庫照實際寫入的溫度變化算。
  assertEquals(writes, [
    [70, -4, null, "track"],
    [66, 4, 4, "track"],
    [70, 1, 0, "track"],
  ]);
  assert(
    db.calls.every((c) => !("p_new_heat_refill" in c.params)),
  );
});

Deno.test("沒有待補功能時同一段對話只到 68：對照組（migration 沒套）", async () => {
  const db = seeded();
  db.applied = false;
  const scores = [];
  for (const judge of [PUSHY, JUDGE(), JUDGE()]) {
    scores.push((await send(db, { judge })).score);
  }
  assertEquals(scores, [66, 67, 68]);
});

Deno.test("回應的格式、模型呼叫次數跟沒有待補時一樣；計分關著時不讀也不寫", async () => {
  const tracked = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const plain = seeded({ temperature: 66, familiarity: 54 });
  plain.applied = false;
  const off = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const a = await send(tracked);
  const b = await send(plain);
  const c = await send(off, { env: {} });
  const shape = (x: Json): Json =>
    x && typeof x === "object"
      ? Object.fromEntries(Object.keys(x).map((k) => [k, shape(x[k])]))
      : typeof x;
  assertEquals(shape(a.json), shape(b.json));
  assertEquals(shape(a.json), shape(c.json));
  assertEquals([a.models, b.models, c.models], [2, 2, 2]);
  assertEquals([a.delta, b.delta], [4, 1]);
  // 關著：兩支新函式都沒打，照舊的那一支寫。
  assertEquals([off.count(READ), off.count(WRITE), off.count(OLD_WRITE)], [
    0,
    0,
    1,
  ]);
  // 關著的那一輪動了分數，帳本上的 4 分就失效：再打開也不會拿來補。
  assertEquals(row(off)[1], null);
  const reopened = await send(off);
  assertEquals(reopened.delta, 1);
  // 開著但只對測試帳號生效（`test`）＋一般帳號：等於關著。
  const testOnly = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  await send(testOnly, { env: { PRACTICE_HEAT_SCORING: "test" } });
  assertEquals([testOnly.count(READ), testOnly.count(WRITE)], [0, 0]);
});

// ── 並行與重送 ──
Deno.test("同一場兩個請求同時進來，都接好一句：待補只被用一次，結果跟一個接一個送一樣", async () => {
  const together = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const first = prepare(together);
  const second = prepare(together);
  const [[a, b]] = await quiet(() => Promise.all([first(), second()]));
  assertEquals([a.status, b.status], [200, 200]);
  assertEquals(row(together), [71, 0]);
  assertEquals([a.delta, b.delta].sort(), [1, 4]);
  // 第二個請求撞到之後，用資料庫帶回來的待補（0）重算，沒有沿用一開始讀到的 4。
  const writes = together.calls.filter((c) => c.fn === WRITE).map((c) => [
    c.params.p_expected_temperature_score,
    c.params.p_expected_heat_refill,
    c.params.p_temperature_delta,
  ]);
  assertEquals(writes, [[66, 4, 4], [66, 4, 4], [70, 0, 1]]);

  const inTurn = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  await send(inTurn);
  await send(inTurn);
  assertEquals(row(inTurn), row(together));
});

Deno.test("同一則重送（回應沒送到、App 再送一次）：第二次照已經補完的帳算，不會再補一次", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const body = { say: "後來我都改點無糖拿鐵了" };
  const once = await send(db, body);
  const again = await send(db, body);
  assertEquals([once.delta, again.delta], [4, 1]);
  assertEquals(row(db), [71, 0]);
});

Deno.test("讀完待補之後、寫入之前，別的請求先把它用掉：改用新的待補重算，不多補", async () => {
  for (const judge of [JUDGE(), "not json"]) {
    const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
    db.before.set(WRITE, () => {
      const s = db.sessions.get("session-1")!;
      s.temperature = 70;
      s.familiarity = 56;
      s.refill = 0;
    });
    const r = await send(db, { judge });
    assertEquals(r.status, 200);
    // 判定正常：70 度、沒有待補，加 1。判定壞掉：0 分，而且寫回去的待補是 0，不是舊的 4。
    assertEquals(row(db), [judge === "not json" ? 70 : 71, 0], judge);
    assertEquals(db.last(WRITE).p_expected_heat_refill, 0);
    assertEquals(db.last(WRITE).p_heat_refill_rule, "track");
  }
});

// ── 寫入失敗：只有三種結果 ──
// 主審第 1 輪的失敗矩陣：Game 66 度、待補 4、正常接好一句（沒有待補功能時 +1 到 67）。
const GOOD_ROW = {
  updated: true,
  temperature_score: 70,
  familiarity_score: 56,
  partner_mood: "neutral",
  partner_inner_thought: "",
  heat_refill: 0,
};
type Failure = {
  label: string;
  result: RpcResult;
  /** 資料庫其實已經寫進去了，只是回應出狀況。 */
  written?: boolean;
};
const UNKNOWN: Failure[] = [
  {
    label: "明確拒絕（42501）",
    result: { error: "permission denied for function", errorCode: "42501" },
  },
  {
    label: "資料庫回錯（P0001）",
    result: { error: "invalid p_heat_refill_rule", errorCode: "P0001" },
  },
  {
    label: "逾時回錯、實際未寫（57014）",
    result: { error: "canceling statement", errorCode: "57014" },
  },
  {
    label: "連線斷掉、錯誤碼空白、實際未寫",
    result: { error: "TypeError: fetch failed", errorCode: "" },
  },
  {
    label: "已寫入、回應遺失、錯誤碼空白",
    result: { error: "TypeError: fetch failed", errorCode: "" },
    written: true,
  },
  {
    label: "已寫入、回應遺失、沒有錯誤碼",
    result: { error: "TypeError: fetch failed" },
    written: true,
  },
  {
    label: "SDK TimeoutError（status 0、code 23）、實際已寫",
    result: { error: "TimeoutError: signal timed out", errorCode: "23" },
    written: true,
  },
  {
    label: "SDK TimeoutError（code 23）、實際未寫",
    result: { error: "TimeoutError: signal timed out", errorCode: "23" },
  },
  {
    label: "錯誤訊息像函式不存在、但錯誤碼不是那兩個",
    result: {
      error:
        "Could not find the function public.update_practice_learning_state_v3 in the schema cache",
      errorCode: "PGRST203",
    },
  },
  { label: "回傳看不懂（true）、實際未寫", result: { data: true } },
  { label: "回傳空陣列、實際未寫", result: { data: [] } },
  {
    label: "回傳只有 {updated:true}、實際已寫",
    result: { data: { updated: true } },
    written: true,
  },
  {
    label: "回傳只有 {updated:true}、實際未寫",
    result: { data: { updated: true } },
  },
  {
    label: "回傳兩列",
    result: { data: [GOOD_ROW, GOOD_ROW] },
    written: true,
  },
  ...([
    ["溫度超出範圍", { temperature_score: 101 }],
    ["溫度是字串", { temperature_score: "70" }],
    ["熟悉度是 null", { familiarity_score: null }],
    ["心情不認得", { partner_mood: "furious" }],
    ["心裡話不是字串", { partner_inner_thought: 5 }],
    ["待補超出範圍", { heat_refill: 9 }],
    ["待補缺格", { heat_refill: undefined }],
    ["待補跟這一筆寫的不一樣", { heat_refill: 3 }],
    ["updated 不是布林", { updated: "true" }],
  ] as Array<[string, Json]>).map(([label, patch]): Failure => ({
    label: `已寫入、回傳的${label}`,
    result: { data: { ...GOOD_ROW, ...patch } },
    written: true,
  })),
];

Deno.test("新的寫入成敗不明（逾時、任何其他錯誤、回傳有一格不對）：不再寫任何東西，這一輪 0 分、回 200；不重算、不走舊的那一支", async () => {
  for (const f of UNKNOWN) {
    const db = seeded(KEPT);
    db.fail.set(WRITE, { result: f.result, applyFirst: f.written });
    const [r, lines] = await sendLogged(db);
    // 回給 App 的是最後確定的分數，這一輪不加不減。
    assertEquals([r.status, r.score, r.delta], [200, 66, 0], f.label);
    // 新的那支只打一次，舊的一次都沒打：沒有第二筆寫入。
    assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [1, 0], f.label);
    // 帳本：真的寫進去了就是 70／待補 0（只加一次），沒寫進去就原樣 66／待補 4。
    assertEquals(row(db), f.written ? [70, 0] : [66, 4], f.label);
    assert(
      lines.some((x) =>
        x.includes("practice_heat_refill_write_failed") &&
        x.includes("unknown")
      ),
      f.label,
    );
    // 下一句照帳本走：已經補過的不再補（71），還沒補的這時才補（70）。兩條路最後都沒有多。
    const next = await send(db);
    assertEquals(
      [next.score, next.delta],
      f.written ? [71, 1] : [70, 4],
      f.label,
    );
  }
});

Deno.test("成敗不明、判定又壞掉的那一輪：一樣不再寫，0 分、回 200", async () => {
  for (const f of UNKNOWN) {
    const db = seeded(KEPT);
    db.fail.set(WRITE, { result: f.result });
    const r = await send(db, { judge: "not json" });
    assertEquals([r.status, r.score, r.delta], [200, 66, 0], f.label);
    assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [1, 0], f.label);
    assertEquals(row(db), [66, 4], f.label);
  }
});

Deno.test("能確定新的那支函式不存在（只認 PGRST202 與 42883）：等於 migration 沒套，照沒有待補的算法走舊的那一支", async () => {
  for (const errorCode of ["PGRST202", "42883"]) {
    const db = seeded(KEPT);
    db.fail.set(WRITE, { result: { error: MISSING, errorCode } });
    const [r, lines] = await sendLogged(db);
    assertEquals([r.status, r.score, r.delta], [200, 67, 1], errorCode);
    assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [1, 1], errorCode);
    assertEquals(db.last(OLD_WRITE).p_temperature_delta, 1);
    // 舊的那一支一寫，帳本上的 4 分失效。
    assertEquals(row(db), [67, null], errorCode);
    assert(
      lines.some((x) => x.includes("practice_heat_refill_write_failed")),
    );
  }
});

Deno.test("新的寫入永遠不回來：期限內回 200，這一輪 0 分，不再寫；扣點與落帳跟沒有待補功能時一樣", async () => {
  const plain = seeded(KEPT);
  plain.applied = false;
  await send(plain);
  const commits = (db: Db) =>
    db.calls.filter((c) => c.fn.startsWith("commit_practice_chat")).map(
      (c) => [c.fn, c.params.p_session_id],
    );

  const db = seeded(KEPT);
  db.fail.set(WRITE, { result: { neverResolves: true } });
  const started = Date.now();
  const [r, lines] = await sendLogged(db);
  assert(Date.now() - started < 5_000, "超過期限");
  assertEquals([r.status, r.score, r.delta], [200, 66, 0]);
  assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [1, 0]);
  assertEquals(row(db), [66, 4]);
  assertEquals(commits(db), commits(plain));
  assertEquals(db.sessions.get("session-1")!.aiCount, 2);
  assert(
    lines.some((x) =>
      x.includes("practice_heat_refill_write_failed") && x.includes("timeout")
    ),
  );
});

Deno.test("讀待補永遠不回來：期限內回 200，這一輪跟沒有待補功能時一模一樣（分數、寫入、扣點與落帳）", async () => {
  const plain = seeded(KEPT);
  plain.applied = false;
  const base = await send(plain);

  for (const judge of [JUDGE(), "not json"]) {
    const db = seeded(KEPT);
    db.fail.set(READ, { result: { neverResolves: true } });
    const started = Date.now();
    const [r, lines] = await sendLogged(db, { judge });
    assert(Date.now() - started < 5_000, "超過期限");
    assertEquals(r.status, 200);
    assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [0, 1], judge);
    assert(
      lines.some((x) =>
        x.includes("practice_heat_refill_read_failed") &&
        x.includes("timeout")
      ),
    );
    if (judge === "not json") continue;
    assertEquals(r.json, base.json);
    const face = (d: Db) =>
      d.calls.filter((c) => c.fn !== READ && c.fn !== WRITE).map((c) => [
        c.fn,
        c.params,
      ]);
    assertEquals(face(db), face(plain));
    assertEquals(row(db), [67, null]);
  }
});

Deno.test("對不上、帶回來的現值有一格不對：當成敗不明，不拿來重算", async () => {
  const partial = {
    result: {
      data: {
        updated: false,
        temperature_score: 89,
        familiarity_score: null,
        partner_mood: "neutral",
        partner_inner_thought: "",
        heat_refill: null,
      },
    },
  };
  for (const judge of [JUDGE(), "not json"]) {
    // 別的請求剛好把 4 分用掉了（66 → 70、待補 0）：這個請求一開始讀到的 4 不會被寫回去。
    const used = seeded(KEPT);
    used.before.set(WRITE, () => {
      const s = used.sessions.get("session-1")!;
      s.temperature = 70;
      s.familiarity = 56;
      s.refill = 0;
    });
    used.fail.set(WRITE, partial);
    const r = await send(used, { judge });
    assertEquals([r.status, r.score, r.delta], [200, 66, 0], judge);
    assertEquals([used.count(WRITE), used.count(OLD_WRITE)], [1, 0], judge);
    assertEquals(row(used), [70, 0]);
    // 下一句：沒有待補，照 70 度的折數加 1。
    assertEquals((await send(used)).delta, 1);
  }
});

Deno.test("對不上、帶回來的現值每一格都合法（她的心情還沒記過也算）：用帶回來的分數與待補重算一次", async () => {
  const db = seeded(KEPT);
  db.before.set(WRITE, () => {
    const s = db.sessions.get("session-1")!;
    s.temperature = 70;
    s.familiarity = 56;
    s.refill = 0;
  });
  db.fail.set(WRITE, {
    result: {
      data: [{
        updated: false,
        temperature_score: 70,
        familiarity_score: 56,
        partner_mood: null,
        partner_inner_thought: null,
        heat_refill: 0,
      }],
    },
  });
  const r = await send(db);
  assertEquals([r.status, r.score, r.delta], [200, 71, 1]);
  assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [2, 0]);
  assertEquals(row(db), [71, 0]);
});

Deno.test("讀待補失敗、回來的東西看不懂、migration 還沒套：都照沒有待補的算法，走舊的那一支，回應照常", async () => {
  const cases: Array<[string, (db: Db) => void]> = [
    ["函式不存在", (db) => {
      db.applied = false;
    }],
    ["連線斷掉", (db) => {
      db.fail.set(READ, { result: { error: "TypeError: fetch failed" } });
    }],
    ["回 true", (db) => {
      db.fail.set(READ, { result: { data: true } });
    }],
    ["回空陣列", (db) => {
      db.fail.set(READ, { result: { data: [] } });
    }],
    ["說沒有這一場", (db) => {
      db.fail.set(READ, {
        result: { data: { session_exists: false, heat_refill: 4 } },
      });
    }],
  ];
  for (const [label, arrange] of cases) {
    const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
    arrange(db);
    const [r, lines] = await sendLogged(db);
    assertEquals([r.status, r.score, r.delta], [200, 67, 1], label);
    assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [0, 1], label);
    assert(
      lines.some((x) => x.includes("practice_heat_refill_read_failed")),
      label,
    );
  }
  // 回來的東西有一格不對（待補的數字不合法、缺格、多一列）：整個不採用，這一輪走舊的那一支。
  const row4 = { session_exists: true, heat_refill: 4 };
  const bads: Json[] = [
    ...[9, -1, "4", 2.5, undefined].map((heat_refill) => ({
      session_exists: true,
      heat_refill,
    })),
    { session_exists: "true", heat_refill: 4 },
    { heat_refill: 4 },
    [row4, row4],
  ];
  for (const bad of bads) {
    const db = seeded(KEPT);
    db.fail.set(READ, { result: { data: bad } });
    const r = await send(db);
    assertEquals([r.status, r.delta], [200, 1], JSON.stringify(bad));
    assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [0, 1]);
  }
});

// ── 規則接線 ──
Deno.test("越界那一句：扣分、待補清掉；之後接好照折數加，沒有補", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const bad = await send(db, { judge: OVERSTEP });
  assert(bad.delta < -4, String(bad.delta));
  assertEquals(row(db)[1], 0);
  const after = await send(db);
  const plain = seeded({
    temperature: bad.score,
    familiarity: bad.json.temperature.familiarityScore,
    aiCount: 2,
  });
  plain.applied = false;
  assertEquals(after.delta, (await send(plain)).delta);
});

Deno.test("判定壞掉的那一輪：0 分，待補原樣留著（下一句還補得回來）", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const broken = await send(db, { judge: "not json" });
  assertEquals([broken.status, broken.delta], [200, 0]);
  assertEquals(row(db), [66, 4]);
  assertEquals((await send(db)).delta, 4);
});

Deno.test("一路小失誤最多記 8 分", async () => {
  const db = seeded();
  for (const expected of [4, 8, 8]) {
    await send(db, { judge: PUSHY });
    assertEquals(row(db)[1], expected);
  }
  assertEquals(row(db)[0], 58);
});

// ── 照實際少掉的度數記（Bruce 2027-01-01 回覆第二節「待補怎麼記」）──
Deno.test("2 度被扣 4 分只少 2 度：待補記 2，不是 4；下一句接好最多補回那 2 度", async () => {
  for (const mode of ["game", "beginner"] as const) {
    const slipJudge = mode === "game"
      ? PUSHY
      : JUDGE({ connection: "defensive", impact: "medium" });
    const db = seeded({ mode, temperature: 2, familiarity: 30 });
    const slip = await send(db, { judge: slipJudge });
    // 請求帶去的是判定扣的分數（4 分以上）；帳本只掉 2 度，畫面上也是 −2。
    assert(
      db.last(WRITE).p_temperature_delta <= -4,
      `${mode} ${db.last(WRITE).p_temperature_delta}`,
    );
    assertEquals([slip.status, slip.score, slip.delta], [200, 0, -2], mode);
    assertEquals(row(db), [0, 2], mode);
    assertEquals(db.last(WRITE).p_heat_refill_rule, "track", mode);
    // 下一句：跟沒有待補功能時比，最多只多補到那 2 度，補完待補歸 0。
    const back = await send(db, { judge: JUDGE({ impact: "strong" }) });
    const plain = seeded({
      mode,
      temperature: 0,
      familiarity: slip.json.temperature.familiarityScore,
      aiCount: 2,
    });
    plain.applied = false;
    const without = await send(plain, { judge: JUDGE({ impact: "strong" }) });
    assert(back.delta >= without.delta, mode);
    assert(back.delta <= Math.max(without.delta, 2), `${mode} ${back.delta}`);
    assertEquals(row(db), [back.score, Math.max(0, 2 - back.delta)], mode);
  }
});

Deno.test("0 度被扣分：溫度沒掉，不留待補；下一句跟沒有待補功能時一模一樣", async () => {
  for (const mode of ["game", "beginner"] as const) {
    const slipJudge = mode === "game"
      ? PUSHY
      : JUDGE({ connection: "defensive", impact: "medium" });
    const db = seeded({ mode, temperature: 0, familiarity: 30 });
    const slip = await send(db, { judge: slipJudge });
    // 判定照樣扣了 4 分以上、也照樣送去帳本；帳本在 0 度沒得掉，畫面上是 0。
    assert(
      db.last(WRITE).p_temperature_delta <= -4,
      `${mode} ${db.last(WRITE).p_temperature_delta}`,
    );
    assertEquals([slip.status, slip.score, slip.delta], [200, 0, 0], mode);
    assertEquals(row(db), [0, 0], mode);
    // 連著再錯兩句也一樣：一度都沒掉，就一度都不記。
    await send(db, { judge: slipJudge });
    const third = await send(db, { judge: slipJudge });
    assertEquals(row(db), [0, 0], mode);
    const next = await send(db, { judge: JUDGE({ impact: "strong" }) });
    const plain = seeded({
      mode,
      temperature: 0,
      familiarity: third.json.temperature.familiarityScore,
      aiCount: 4,
    });
    plain.applied = false;
    const without = await send(plain, { judge: JUDGE({ impact: "strong" }) });
    assertEquals(
      [next.score, next.delta],
      [without.score, without.delta],
      mode,
    );
  }
});

Deno.test("3 度連著兩句太急：第一句掉 3 度記 3，第二句已經 0 度、不再多記", async () => {
  const db = seeded({ temperature: 3, familiarity: 30 });
  await send(db, { judge: PUSHY });
  assertEquals(row(db), [0, 3]);
  await send(db, { judge: PUSHY });
  assertEquals(row(db), [0, 3]);
});

Deno.test("兩個請求都以為現在 2 度、都太急：只有一筆照 2 度算，另一筆對不上、用帶回來的 0 度重算，待補一共只記 2", async () => {
  const db = seeded({ temperature: 2, familiarity: 30 });
  const first = prepare(db, { judge: PUSHY });
  const second = prepare(db, { judge: PUSHY, say: LINES[3] });
  const [[a], [b]] = [await quiet(first), await quiet(second)];
  assertEquals([a.status, b.status], [200, 200]);
  assertEquals(row(db), [0, 2]);
  // 第二個請求的第一筆寫入帶著舊的溫度（2 度），對不上、什麼都沒寫；重算後帶的是帳本的現值
  // （0 度、待補 2），這一筆實際沒掉分，待補還是 2。
  const writes = db.calls.filter((c) => c.fn === WRITE).map((c) => [
    c.params.p_expected_temperature_score,
    c.params.p_expected_heat_refill,
    c.params.p_heat_refill_rule,
  ]);
  assertEquals(writes, [[2, null, "track"], [2, 2, "track"], [0, 2, "track"]]);
});

Deno.test("資料庫帶回來的待補跟照帶回來的溫度算出來的不一樣（例如它沒有照實際度數記）：當成敗不明，不再寫", async () => {
  const db = seeded({ temperature: 2, familiarity: 30 });
  // 帳本實際只掉 2 度，卻回報記了 4（照判定扣幾分記的舊做法）。
  db.fail.set(WRITE, {
    result: {
      data: {
        updated: true,
        temperature_score: 0,
        familiarity_score: 29,
        partner_mood: "neutral",
        partner_inner_thought: "",
        heat_refill: 4,
      },
    },
    applyFirst: true,
  });
  const [r, lines] = await sendLogged(db, { judge: PUSHY });
  assertEquals([r.status, r.delta], [200, 0]);
  assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [1, 0]);
  assert(
    lines.some((x) =>
      x.includes("practice_heat_refill_write_failed") && x.includes("unknown")
    ),
  );
});

// ── 新舊版 Edge 混著跑（主審第 1 輪 P1）──
/** 還沒換版的 Edge 送一輪：打 v2，新的待補照它自己的算法（判定扣幾分記幾分）算好帶來。 */
function oldEdgeTurn(db: Db, delta: number, familiarityDelta = 0) {
  const s = db.sessions.get("session-1")!;
  const stored = s.refillProfile === GIRL.game ? s.refill : null;
  return db.rpc(V2_WRITE, {
    p_session_id: "session-1",
    p_expected_temperature_score: s.temperature,
    p_expected_familiarity_score: s.familiarity,
    p_temperature_delta: delta,
    p_familiarity_delta: familiarityDelta,
    p_profile_id: GIRL.game,
    p_expected_heat_refill: stored,
    p_new_heat_refill: Math.min(8, Math.max(0, (stored ?? 0) - delta)),
  })!.data as Json;
}

Deno.test("主審的混版劇本：新版太急掉 4 度留待補 4 → 還沒換版的 Edge 下一輪 0 分（打 v2）→ 新版再接好一句升回 70；新版自己從頭到尾不打 v2", async () => {
  const db = seeded();
  const slip = await send(db, { judge: PUSHY });
  assertEquals([slip.score, slip.delta], [66, -4]);
  assertEquals(row(db), [66, 4]);
  // 舊版那一輪：v2 還在，寫得進去，待補原樣是 4（不會退回舊函式把待補弄失效）。
  const old = oldEdgeTurn(db, 0);
  assertEquals([old.updated, old.temperature_score, old.heat_refill], [
    true,
    66,
    4,
  ]);
  assertEquals(row(db), [66, 4]);
  const back = await send(db);
  assertEquals([back.status, back.score, back.delta], [200, 70, 4]);
  assertEquals(row(db), [70, 0]);
  // 新版兩輪都只打 v3；v2 只有上面舊版那一次；舊的計分函式一次都沒打。
  assertEquals([db.count(WRITE), db.count(V2_WRITE), db.count(OLD_WRITE)], [
    2,
    1,
    0,
  ]);
});

Deno.test("混版的其他交錯：舊版扣的分新版接著補；新版在 2 度記的 2，舊版加 1 分後剩 1；都不會復活、不超過 8", async () => {
  // 舊版太急 −4（記 4），新版接好：補回 70。
  const a = seeded();
  assertEquals(oldEdgeTurn(a, -4, -1).heat_refill, 4);
  const back = await send(a);
  assertEquals([back.score, back.delta], [70, 4]);
  assertEquals(row(a), [70, 0]);
  // 已經補完：舊版再來一輪 0 分，待補還是 0；新版下一句照平常 +1。
  assertEquals(oldEdgeTurn(a, 0).heat_refill, 0);
  assertEquals((await send(a)).delta, 1);
  // 新版在 2 度掉 2 度記 2；舊版加 1 分 → 剩 1。
  const b = seeded({ temperature: 2, familiarity: 30 });
  await send(b, { judge: PUSHY });
  assertEquals(row(b), [0, 2]);
  assertEquals(oldEdgeTurn(b, 1).heat_refill, 1);
  assertEquals(row(b), [1, 1]);
  // 新版記到 8，舊版再扣：還是 8。
  const c = seeded();
  await send(c, { judge: PUSHY });
  await send(c, { judge: PUSHY });
  assertEquals(row(c), [62, 8]);
  assertEquals(oldEdgeTurn(c, -4).heat_refill, 8);
  // 新版越界清掉之後，舊版 0 分的一輪不會把它帶回來。
  const d = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  await send(d, { judge: OVERSTEP });
  assertEquals(row(d)[1], 0);
  assertEquals(oldEdgeTurn(d, 0).heat_refill, 0);
});

Deno.test("「這個我不想講」那一句不加不減，待補不動", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const r = await send(db, {
    turns: [
      ...OPENING,
      { role: "ai", text: "你上一段怎麼分的" },
      { role: "user", text: "這個我不想講" },
    ],
    judge: JUDGE({ connection: "missed", partnerMood: "annoyed" }),
  });
  assertEquals([r.status, r.delta], [200, 0]);
  assertEquals(row(db), [66, 4]);
});

// ── Bruce 2027-01-01 回覆第 3 題（清單 15、19）：有急事又接住她的那一句 ──
Deno.test("有急事又接住她的那一句：照常加分（跟沒有待補時加的一樣，越熱越難升照算），待補不用也不減；下一句平常接好才補", async () => {
  const BIG_NEWS: Turn[] = [
    ...OPENING,
    { role: "ai", text: "你週末要幹嘛" },
    { role: "user", text: "陪我媽去醫院看外婆 她上週開刀" },
  ];
  for (const mode of ["game", "beginner"] as const) {
    const start = { mode, temperature: 66, familiarity: 54 };
    const db = seeded({ ...start, refill: 4 });
    const aside = await send(db, { turns: BIG_NEWS, judge: JUDGE() });
    // 對照一：同一句、帳本上沒有待補（0）→ 加的一模一樣（沒有拿待補來補）。
    const none = seeded({ ...start, refill: 0 });
    const asideNone = await send(none, { turns: BIG_NEWS, judge: JUDGE() });
    assert(aside.delta > 0, `${mode} ${aside.delta}`);
    assertEquals(
      [aside.status, aside.score, aside.delta],
      [200, asideNone.score, asideNone.delta],
      mode,
    );
    // 對照二：同一句、沒有待補功能（migration 沒套）→ 也一樣：就是平常打折後的加分。
    const plain = seeded(start);
    plain.applied = false;
    const asidePlain = await send(plain, { turns: BIG_NEWS, judge: JUDGE() });
    assertEquals([aside.score, aside.delta], [
      asidePlain.score,
      asidePlain.delta,
    ], mode);
    // 畫面的原因照平常寫。
    assertEquals(
      aside.json.temperature.reason,
      "有接住她的情緒和前文，互動自然升溫。",
      mode,
    );
    // 待補沒用、也沒減：帳本還是 4，請求帶的做法是 keep。
    assertEquals(row(db), [aside.score, 4], mode);
    assertEquals(db.last(WRITE).p_heat_refill_rule, "keep", mode);
    assertEquals(db.last(WRITE).p_expected_heat_refill, 4, mode);
    // 對照三：平常接好的一句（不是急事）會拿待補來補，加得比較多。
    const usual = seeded({ ...start, refill: 4 });
    const boosted = await send(usual, { judge: JUDGE() });
    assert(boosted.delta > aside.delta, `${mode} ${boosted.delta}`);
    // Game 66 度、待補 4：急事又接住的那一句 +1（打折後），平常接好的一句 +4（先補回來）。
    // 新手同條件是 +1 對 +2。
    assertEquals(
      [aside.delta, boosted.delta],
      mode === "game" ? [1, 4] : [1, 2],
    );
    assertEquals(row(usual)[1], Math.max(0, 4 - boosted.delta), mode);
    // 急事那一句之後，下一句平常接好：那 4 度待補還在、這時才補。
    const next = await send(db, { judge: JUDGE() });
    const nextPlain = seeded({
      ...start,
      temperature: aside.score,
      familiarity: aside.json.temperature.familiarityScore,
      aiCount: 2,
    });
    nextPlain.applied = false;
    assert(
      next.delta > (await send(nextPlain, { judge: JUDGE() })).delta,
      mode,
    );
    assertEquals(row(db)[1], Math.max(0, 4 - next.delta), mode);
  }
});

Deno.test("有急事、判定說沒接住的那一句：不加不減，待補不動", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const r = await send(db, {
    turns: [
      ...OPENING,
      { role: "ai", text: "你上一段怎麼分的" },
      { role: "user", text: "先等等，醫院打來了" },
    ],
    judge: JUDGE({ connection: "missed", partnerMood: "annoyed" }),
  });
  assertEquals([r.status, r.delta], [200, 0]);
  assertEquals(row(db), [66, 4]);
  assertEquals(db.last(WRITE).p_heat_refill_rule, "keep");
});

Deno.test("新手也接上了：扣掉的分數下一句先補回來", async () => {
  const db = seeded({ mode: "beginner", temperature: 70, familiarity: 30 });
  const slip = await send(db, {
    judge: JUDGE({ connection: "defensive", impact: "medium" }),
  });
  assertEquals(slip.delta, -5);
  assertEquals(row(db), [65, 5]);
  const back = await send(db, { judge: JUDGE({ impact: "strong" }) });
  const plain = seeded({
    mode: "beginner",
    temperature: 65,
    familiarity: slip.json.temperature.familiarityScore,
    aiCount: 2,
  });
  plain.applied = false;
  const without = await send(plain, { judge: JUDGE({ impact: "strong" }) });
  assertEquals([back.delta, without.delta], [5, 4]);
  assertEquals(row(db), [70, 0]);
});

// ── 換場、換人 ──
const GIRL_006 = "practice_girl_006";
/** 沒接到又太急、力道大：Game 高溫時一次扣 9 分（主審的案例：94 → 85）。 */
const BIG_SLIP = JUDGE({
  connection: "missed",
  boundary: "pushy",
  impact: "strong",
});
const STRONG = JUDGE({ impact: "strong" });

Deno.test("同一場換角色（主審的案例）：004 從 94 扣到 85 留 8 分，同一個 sessionId 換 006，下一句跟沒有待補時一樣；換回 004 也沒有", async () => {
  const db = seeded({ temperature: 94, familiarity: 80 });
  const slip = await send(db, { judge: BIG_SLIP });
  assertEquals([slip.status, slip.score], [200, 85]);
  assertEquals(row(db), [85, 8]);
  const familiarity = db.sessions.get("session-1")!.familiarity;

  // 對照組：同樣 85 度、沒有待補功能。
  const plain = seeded({ temperature: 85, familiarity, aiCount: 2 });
  plain.applied = false;
  const without = await send(plain, { profileId: GIRL_006, judge: STRONG });
  // 同一位 004 接著聊的話，這一句會把 8 分補回來（93）。
  const same = seeded({ temperature: 85, familiarity, aiCount: 2, refill: 8 });
  assertEquals((await send(same, { judge: STRONG })).score, 93);

  const other = await send(db, { profileId: GIRL_006, judge: STRONG });
  assertEquals(
    [other.status, other.score, other.delta],
    [200, without.score, without.delta],
  );
  assertEquals(other.score, 88);
  assertEquals(db.last(READ).p_profile_id, GIRL_006);
  assertEquals(db.last(WRITE).p_profile_id, GIRL_006);
  assertEquals(db.last(WRITE).p_expected_heat_refill, null);
  assertEquals(row(db), [88, 0]);
  assertEquals(db.sessions.get("session-1")!.refillProfile, GIRL_006);

  // 換回 004：006 那一輪的寫入已經把這一列改成 006 的，004 的 8 分不會回來。
  const plainBack = seeded({
    temperature: 88,
    familiarity: db.sessions.get("session-1")!.familiarity,
    aiCount: 3,
  });
  plainBack.applied = false;
  const back = await send(db, { judge: STRONG });
  assertEquals(back.delta, (await send(plainBack, { judge: STRONG })).delta);
  assertEquals(db.last(WRITE).p_expected_heat_refill, null);
});

Deno.test("同一場換角色、那一輪沒寫進新的那支（讀失敗走舊的）：換回原本的角色也沒有待補", async () => {
  const db = seeded(KEPT);
  db.fail.set(READ, { result: { error: "TypeError: fetch failed" } });
  await send(db, { profileId: GIRL_006 });
  assertEquals(row(db), [67, null]);
  const back = await send(db);
  assertEquals(back.delta, 1);
});

Deno.test("同一場換角色、兩個請求同時進來（一個 004、一個 006）：004 的待補最多被 004 用一次，006 用不到", async () => {
  const db = seeded(KEPT);
  const mine = prepare(db);
  const hers = prepare(db, { profileId: GIRL_006 });
  // 006 先寫：004 那個請求撞到之後，帶回來的是「沒有待補」。
  const [[b, a]] = await quiet(() => Promise.all([hers(), mine()]));
  assertEquals([a.status, b.status], [200, 200]);
  assertEquals([b.delta, a.delta], [1, 1]);
  assertEquals(row(db), [68, 0]);
});

Deno.test("新手同一場換角色：前一位留下的待補用不到", async () => {
  const db = seeded({ mode: "beginner", temperature: 70, familiarity: 30 });
  const slip = await send(db, {
    judge: JUDGE({ connection: "defensive", impact: "medium" }),
  });
  assertEquals(row(db), [65, 5]);
  const plain = seeded({
    mode: "beginner",
    temperature: 65,
    familiarity: slip.json.temperature.familiarityScore,
    aiCount: 2,
  });
  plain.applied = false;
  const strong = { judge: JUDGE({ impact: "strong" }), profileId: GIRL_006 };
  const without = await send(plain, strong);
  const other = await send(db, strong);
  assertEquals([other.status, other.delta], [200, without.delta]);
  assertEquals(other.delta, 4);
  assertEquals(row(db), [69, 0]);
});

Deno.test("每一場從 0 開始：新的一場不接上一場的待補，存檔不寫也不讀那一格", async () => {
  const db = seeded();
  await send(db, { judge: PUSHY });
  assertEquals(row(db), [66, 4]);
  assertEquals("heatRefill" in db.facts, false);
  // 存檔裡就算留著舊版寫的那一格、分數也對得上，新的一場照樣不拿來用。
  db.facts.heatRefill = { n: 4, t: 66, f: db.thread!.familiarity_score, a: 2 };
  const first = await send(db, {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  });
  assertEquals([first.status, first.score, first.delta], [200, 67, 1]);
  assertEquals(db.last(WRITE).p_expected_heat_refill, null);
  assertEquals(row(db, "session-2"), [67, 0]);
});

Deno.test("回到上一場繼續聊：用的是那一場自己帳本上的分數與待補", async () => {
  const db = seeded();
  await send(db, { judge: PUSHY });
  await send(db, {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  });
  const back = await send(db);
  assertEquals([back.score, back.delta], [70, 4]);
  assertEquals(row(db), [70, 0]);
  assertEquals((await send(db)).delta, 1);
});
