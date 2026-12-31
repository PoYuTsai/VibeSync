// 升溫改版 PR 6 的另一張（PRACTICE_HEAT_SCORING）：小失誤補得快。
//
// 從 handler 進，一個請求接一個請求跑，看回應的分數、打了哪幾支 RPC、帳本和存檔最後長什麼樣。
// 帳本那一列用下面的 `Db` 當替身：兩支計分函式的比對規則照 migration 寫（分數和待補同一筆、
// 都對得上才寫；舊函式一寫，待補就失效）。真的資料庫行為由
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
import { HEAT_REFILL_KEY } from "./relationship_thread.ts";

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
const WRITE = "update_practice_learning_state_v2";
const OLD_WRITE = "update_practice_learning_state";
const UPSERT = "upsert_practice_relationship_thread";
const MISSING =
  "Could not find the function public.get_practice_heat_refill(p_session_id, p_user_id) in the schema cache";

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
          heat_refill: session?.refill ?? null,
        },
      };
    }
    if (fn === OLD_WRITE || fn === WRITE) {
      if (fn === WRITE && !this.applied) {
        return { error: MISSING, errorCode: "PGRST202" };
      }
      const matches = session !== undefined &&
        session.temperature === p.p_expected_temperature_score &&
        session.familiarity === p.p_expected_familiarity_score &&
        (fn === OLD_WRITE || session.refill === p.p_expected_heat_refill);
      if (matches) {
        session.temperature = clamp(
          session.temperature + capped(p.p_temperature_delta),
        );
        session.familiarity = clamp(
          session.familiarity + capped(p.p_familiarity_delta),
        );
        // 舊函式不認得待補：它一寫，帳本上的待補就失效。
        session.refill = fn === WRITE ? p.p_new_heat_refill : null;
      }
      return {
        data: {
          updated: matches,
          temperature_score: session?.temperature ?? null,
          familiarity_score: session?.familiarity ?? null,
          partner_mood: p.p_partner_mood ?? "neutral",
          partner_inner_thought: p.p_partner_inner_thought ?? "",
          ...(fn === WRITE ? { heat_refill: session?.refill ?? null } : {}),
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
  /** 存檔裡換場要接的那一格。 */
  get carried() {
    return (this.thread?.recent_facts as Json)?.[HEAT_REFILL_KEY];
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

// ── 規格的例子，一輪一個請求 ──
Deno.test("Game 70 度太急 −4 到 66，接好一句 +4 回到 70，再接好一句 +1；分數和待補每一輪同一筆寫入", async () => {
  const db = seeded();
  const slip = await send(db, { judge: PUSHY });
  assertEquals([slip.status, slip.score, slip.delta], [200, 66, -4]);
  assertEquals(row(db), [66, 4]);
  assertEquals(db.carried, {
    n: 4,
    t: 66,
    f: slip.json.temperature.familiarityScore,
    a: 2,
  });

  const back = await send(db);
  assertEquals([back.status, back.score, back.delta], [200, 70, 4]);
  assertEquals(row(db), [70, 0]);
  // 補完了：存檔那一格拿掉。
  assertEquals(db.carried, undefined);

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
    c.params.p_new_heat_refill,
  ]);
  assertEquals(writes, [[70, -4, null, 4], [66, 4, 4, 0], [70, 1, 0, 0]]);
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
  // 關著：兩支新函式都沒打，照舊的那一支寫；存檔沒有那一格。
  assertEquals([off.count(READ), off.count(WRITE), off.count(OLD_WRITE)], [
    0,
    0,
    1,
  ]);
  assertEquals(off.carried, undefined);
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
    assertEquals(db.last(WRITE).p_new_heat_refill, 0);
    assertEquals(db.carried, undefined);
  }
});

Deno.test("撞到、而且那一次回來的分數缺一格（主審當年抓的那一格）：之後每一次寫入都跟資料庫當下的待補對過，舊的不會被憑空寫回去", async () => {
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
    // 別的請求沒有動到這一列：0 分，帳本上的 4 分原樣留著（是對過資料庫才留的）。
    const same = seeded({ temperature: 66, familiarity: 54, refill: 4 });
    same.fail.set(WRITE, partial);
    const kept = await send(same, { judge });
    assertEquals([kept.status, kept.delta], [200, 0], judge);
    assertEquals(row(same), [66, 4]);
    // 判定壞掉的那一條路撞到就不再寫：這一輪沒有確定寫進去，存檔那一格不留（下一場不接）。
    assertEquals(same.carried?.n, judge === "not json" ? undefined : 4);

    // 別的請求剛好把 4 分用掉了（66 → 70、待補 0）：這個請求一開始讀到的 4 不會被寫回去。
    const used = seeded({ temperature: 66, familiarity: 54, refill: 4 });
    used.before.set(WRITE, () => {
      const s = used.sessions.get("session-1")!;
      s.temperature = 70;
      s.familiarity = 56;
      s.refill = 0;
    });
    used.fail.set(WRITE, partial);
    const r = await send(used, { judge });
    // 判定壞掉的那一條路撞到就不再寫，回給 App 的是它最後知道的分數（基準就是這樣）。
    assertEquals(
      [r.status, r.score, r.delta],
      [200, judge === "not json" ? 66 : 70, 0],
      judge,
    );
    assertEquals(row(used), [70, 0]);
    assertEquals(used.carried, undefined);
    // 下一句：沒有待補，照 70 度的折數加 1（當年是加到 97、照順序只該到 92 的那種多補）。
    assertEquals((await send(used)).delta, 1);
  }
});

// ── 寫入失敗 ──
Deno.test("新的寫入被資料庫明確拒絕（什麼都沒寫）：這一輪照沒有待補的算，走舊的那一支；回應照常", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  db.fail.set(WRITE, {
    result: { error: "permission denied for function", errorCode: "42501" },
  });
  const [r, lines] = await sendLogged(db);
  assertEquals([r.status, r.score, r.delta], [200, 67, 1]);
  assertEquals([db.count(WRITE), db.count(OLD_WRITE)], [1, 1]);
  assertEquals(db.last(OLD_WRITE).p_temperature_delta, 1);
  assert(lines.some((x) => x.includes("practice_heat_refill_write_failed")));
  // 舊的那一支一寫，帳本上的 4 分失效；存檔也不留。下一句照折數加。
  assertEquals(row(db), [67, null]);
  assertEquals(db.carried, undefined);
  assertEquals((await send(db)).delta, 1);
});

Deno.test("新的寫入不知道成功沒有（連線斷掉）、其實沒寫進去：照原本寫入失敗的路走，這一輪 0 分，不補", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  db.fail.set(WRITE, { result: { error: "TypeError: fetch failed" } });
  const [r, lines] = await sendLogged(db);
  assertEquals([r.status, r.score, r.delta], [200, 66, 0]);
  assertEquals(row(db), [66, null]);
  assertEquals(db.carried, undefined);
  assert(lines.some((x) => x.includes("practice_heat_refill_write_failed")));
  // 錯誤訊息帶著函式名也不會被當成「學習欄位還沒建好」而回 503。
  const named = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  named.fail.set(WRITE, {
    result: {
      error:
        "Could not find the function public.update_practice_learning_state_v2 in the schema cache",
    },
  });
  assertEquals((await send(named)).status, 200);
});

Deno.test("新的寫入其實寫進去了、只是回應沒回來：不會再加一次，之後也不會再補", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  db.fail.set(WRITE, {
    result: { error: "TypeError: fetch failed" },
    applyFirst: true,
  });
  const r = await send(db);
  assertEquals(r.status, 200);
  // 資料庫已經是 70（補了 4 分、待補歸 0）；這個請求之後走舊的那一支，撞到新分數、0 分。
  assertEquals(db.sessions.get("session-1")!.temperature, 70);
  assertEquals(r.score, 70);
  assertEquals(db.carried, undefined);
  // 下一句：沒有待補，照 70 度的折數加 1。總共 66 → 71，跟正常走完一樣，沒有多。
  assertEquals((await send(db)).score, 71);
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
    assertEquals(db.carried, undefined, label);
    assert(
      lines.some((x) => x.includes("practice_heat_refill_read_failed")),
      label,
    );
  }
  // 待補的數字不合法：當作沒有，但照樣記（這一場之後的小失誤補得回來）。
  for (const bad of [9, -1, "4", 2.5]) {
    const db = seeded({ temperature: 66, familiarity: 54 });
    db.fail.set(READ, {
      result: { data: { session_exists: true, heat_refill: bad } },
    });
    const r = await send(db);
    assertEquals(r.delta, 1, String(bad));
    assertEquals(db.last(WRITE).p_expected_heat_refill, null);
  }
});

// ── 規則接線 ──
Deno.test("越界那一句：扣分、待補清掉；之後接好照折數加，沒有補", async () => {
  const db = seeded({ temperature: 66, familiarity: 54, refill: 4 });
  const bad = await send(db, { judge: OVERSTEP });
  assert(bad.delta < -4, String(bad.delta));
  assertEquals(row(db)[1], 0);
  assertEquals(db.carried, undefined);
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
  assertEquals(db.carried.n, 8);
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
Deno.test("換一場接著上一場的待補：新的一場第一句補得回來，而且只補一次", async () => {
  const db = seeded();
  await send(db, { judge: PUSHY });
  assertEquals(db.carried.n, 4);
  // 新的一場：帳本還沒有這一列，分數與待補都從關係列接過來。
  const opener = {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  };
  const first = await send(db, opener);
  assertEquals([first.status, first.score, first.delta], [200, 70, 4]);
  assertEquals(row(db, "session-2"), [70, 0]);
  assertEquals(db.last(WRITE).p_expected_heat_refill, null);
  assertEquals(db.carried, undefined);
  // 第二句：這一場的帳本已經記著 0，不再看關係列。
  assertEquals((await send(db, { session: "session-2" })).delta, 1);
});

Deno.test("新的一場兩個請求同時進來：接過來的待補只有一個用得到", async () => {
  const db = seeded();
  await send(db, { judge: PUSHY });
  const opener = {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  };
  const first = prepare(db, opener);
  const second = prepare(db, opener);
  const [[a, b]] = await quiet(() => Promise.all([first(), second()]));
  assertEquals([a.status, b.status], [200, 200]);
  assertEquals([a.delta, b.delta].sort(), [1, 4]);
  assertEquals(row(db, "session-2"), [71, 0]);
});

Deno.test("新的一場第一句沒記到（讀待補失敗）：之後不會回頭去拿上一場的", async () => {
  const db = seeded();
  await send(db, { judge: PUSHY });
  db.fail.set(READ, { result: { error: "TypeError: fetch failed" } });
  const opener = {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  };
  assertEquals((await send(db, opener)).delta, 1);
  assertEquals((await send(db, { session: "session-2" })).delta, 1);
});

Deno.test("這一場的帳本已經開了：只看帳本，存檔那一格就算對得上分數也不拿來用", async () => {
  const db = seeded({ temperature: 66, familiarity: 54 });
  (db.thread as Json).recent_facts[HEAT_REFILL_KEY] = {
    n: 4,
    t: 66,
    f: 54,
    a: 1,
  };
  const r = await send(db);
  assertEquals([r.status, r.delta], [200, 1]);
  assertEquals(db.last(WRITE).p_expected_heat_refill, null);
  // 同一份存檔、新的一場：這時才接。
  const fresh = seeded({ temperature: 66, familiarity: 54 });
  (fresh.thread as Json).recent_facts[HEAT_REFILL_KEY] = {
    n: 4,
    t: 66,
    f: 54,
    a: 1,
  };
  const first = await send(fresh, {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  });
  assertEquals(first.delta, 4);
});

Deno.test("換了角色、換了模式、存檔的分數後來被別的寫入改過：都不接", async () => {
  // 換了角色：這一列是別位她的。
  const other = seeded();
  await send(other, { judge: PUSHY });
  (other.thread as Json).profile_id = "practice_girl_009";
  const stranger = await send(other, {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  });
  assertEquals(stranger.status, 200);
  assertEquals(other.last(WRITE).p_new_heat_refill, 0);
  // 沒有從 66 度補 4 分：這一場是照 App 帶上來的溫度（30）開的。
  assert(stranger.score < 66, String(stranger.score));

  // 換了模式（Game 記的，新的一場是新手）。
  const switched = seeded();
  await send(switched, { judge: PUSHY });
  const beginner = await send(switched, {
    session: "session-2",
    mode: "beginner",
    profileId: GIRL.game,
    turns: [{ role: "user", text: LINES[3] }],
    judge: JUDGE({ impact: "strong" }),
  });
  const control = seeded();
  await send(control, { judge: PUSHY });
  control.applied = false;
  const beginnerPlain = await send(control, {
    session: "session-2",
    mode: "beginner",
    profileId: GIRL.game,
    turns: [{ role: "user", text: LINES[3] }],
    judge: JUDGE({ impact: "strong" }),
  });
  assertEquals(beginner.status, 200);
  assertEquals(beginner.delta, beginnerPlain.delta);

  // 計分關著的一輪改了存檔的分數，卻把那一格原樣帶著（對話判斷開著時不認識的欄位會留下）。
  const stale = seeded();
  await send(stale, { judge: PUSHY });
  await send(stale, { env: {} });
  assertEquals(stale.carried.n, 4);
  const later = await send(stale, {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  });
  assertEquals(later.delta, 1);
  assertEquals(stale.carried, undefined);
});

Deno.test("回到上一場繼續聊：用的是那一場自己帳本上的分數與待補，兩場各算各的，沒有哪一條分數線多補", async () => {
  const db = seeded();
  await send(db, { judge: PUSHY });
  await send(db, {
    session: "session-2",
    turns: [{ role: "user", text: LINES[3] }],
  });
  assertEquals(row(db, "session-2"), [70, 0]);
  // 上一場的帳本還停在 66 度、待補 4：那 4 分在這一場的分數線上確實還沒補。
  const back = await send(db);
  assertEquals([back.score, back.delta], [70, 4]);
  assertEquals(row(db), [70, 0]);
  assertEquals((await send(db)).delta, 1);
});
