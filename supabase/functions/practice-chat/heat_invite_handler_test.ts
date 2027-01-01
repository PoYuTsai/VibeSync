// 升溫改版 PR 5（PRACTICE_HEAT_RESPONSE）：邀約只留一句、記得她真的說過什麼、看互動回暖。
//
// 從 handler 進，一輪接一輪地跑：每一輪讀到的存檔就是上一輪真的寫回去的那一份。規則本身在
// `heat_invite_test.ts`、認字在 `invite_reading_test.ts`；這裡守的是接線——畫面上的字、她讀到的
// 那一句、存檔的讀寫順序（同一則重送、兩個請求同時讀、較舊的請求晚寫入、存檔寫失敗、沒有本輪
// 回應方式的輪次、判定壞掉、換場、換模式、換人），以及開關關著時一個位元都不動。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import { chatBody, ledger, run } from "./handler_test_fake.ts";
import { HEAT_FEELING_TITLE, heatSessionKey } from "./heat_response.ts";
import { INVITE_OPENING_LINE, type InviteOpening } from "./invite_maturity.ts";
import type { PracticeTurn } from "./validate.ts";

type Mode = "beginner" | "game" | "standard";
// deno-lint-ignore no-explicit-any
type Json = any;

const RESPONSE = { PRACTICE_HEAT_RESPONSE: "true" };
const STYLE_AND_AGENCY = {
  PRACTICE_REPLY_STYLE_ENABLED: "true",
  PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
};
const ON = { ...STYLE_AND_AGENCY, ...RESPONSE };
const GIRL = "practice_girl_004";
const OTHER_GIRL = "practice_girl_001";
/** Game 只有 SR 角色能玩；換人的 Game 測試用這一位。 */
const OTHER_SR_GIRL = "practice_girl_006";
const REPAIRING_LABEL = "先聊原本的話題";

/** 判斷器的回答；省略的欄位＝有接住、影響小、她好好的、對話接得上。 */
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
/** 他接得好，她被逗笑。 */
const GOOD = JUDGE({ partnerMood: "amused" });
/** 不加不減，她心情普通（他只回「嗯」那種）。 */
const FLAT = JUDGE({ connection: "neutral" });
/** 他踩到她，她起了防備。 */
const HURT = JUDGE({
  connection: "missed",
  boundary: "pushy",
  partnerMood: "guarded",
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

const INITIAL_FACTS = () => ({
  source: "practice_chat",
  aiTurnCount: 3,
  replyStyle: { version: 1, priorDecline: false, recentActs: [] },
  conversationAgency: {
    ...INITIAL_CONVERSATION_AGENCY_STATE,
    askedAboutUser: true,
  },
});
const LINES = Object.entries(INVITE_OPENING_LINE) as [InviteOpening, string][];

interface SayOptions {
  reply?: string;
  judge?: string;
  /** 這一輪的存檔沒寫成。 */
  loseWrite?: boolean;
  /** 同一則再送一次（對話不變、帳本已經多一輪）。 */
  resend?: boolean;
  env?: Record<string, string>;
}

/**
 * 一段對話：每一輪把上一輪寫回去的存檔、帳本的輪數與她的心情餵回去，跟線上一樣。
 * 欄位都是公開的，測試可以直接改（模擬較舊的請求晚寫入、換場、換模式、換人）。
 */
class Talk {
  mode: Mode = "beginner";
  girl = GIRL;
  sessionId = "session-1";
  env: Record<string, string> = ON;
  /** App 帶上來的對話（含上一場留在畫面上的）。 */
  turns: PracticeTurn[] = [];
  /** 這一場她回過幾次（場次帳本）。 */
  aiCount = 0;
  heat = 60;
  familiarity = 45;
  /** 場次帳本裡她的心情。 */
  mood: string | null = null;
  /** `practice_relationship_threads` 那一列；null＝還沒有列。 */
  thread: Record<string, unknown> | null = null;
  private last: PracticeTurn[] = [];

  constructor(o: Partial<Talk> = {}) {
    Object.assign(this, o);
    if (o.thread === undefined) {
      this.thread = this.row(INITIAL_FACTS());
    }
  }

  row(facts: Json): Record<string, unknown> {
    return {
      profile_id: this.girl,
      practice_mode: this.mode,
      temperature_score: this.heat,
      familiarity_score: this.familiarity,
      partner_mood: this.mood,
      recent_facts: facts,
    };
  }

  get facts(): Json {
    return this.thread?.recent_facts;
  }

  clone(): Talk {
    const copy = new Talk({ thread: null });
    Object.assign(copy, this, {
      turns: [...this.turns],
      thread: this.thread ? structuredClone(this.thread) : null,
    });
    copy.last = [...this.last];
    return copy;
  }

  /** 換新的一場：帳本重新算；畫面上的對話留著（App 會帶上來）。 */
  newSession(id: string, keepTranscript = true): this {
    this.sessionId = id;
    this.aiCount = 0;
    this.mood = null;
    if (!keepTranscript) this.turns = [];
    return this;
  }

  async say(text: string, o: SayOptions = {}) {
    const reply = o.reply ?? "嗯嗯 這樣喔";
    const turns = o.resend
      ? this.last
      : [...this.turns, { role: "user" as const, text }];
    const assisted = this.mode !== "standard";
    const [{ state, response, json }, lines] = await quiet(() =>
      run(
        {
          ledger: ledger({
            ai_count: this.aiCount,
            charged: this.aiCount > 0,
            practice_mode: this.mode,
            ...(assisted
              ? {
                temperature_score: this.heat,
                familiarity_score: this.familiarity,
              }
              : {}),
            ...(this.mood ? { partner_mood: this.mood } : {}),
          }),
          thread: this.thread,
          drawEvents: [{ profile_id: this.girl }],
          env: o.env ?? this.env,
          deepSeekReplies: [reply, o.judge ?? JUDGE()],
          rpc: {
            commit_practice_chat_turn: [{
              data: { new_ai_count: this.aiCount + 1, did_charge: true },
            }],
            ...(o.loseWrite
              ? { upsert_practice_relationship_thread: [{ error: "boom" }] }
              : {}),
          },
        } as Json,
        chatBody({
          practiceMode: this.mode,
          turns,
          profileId: this.girl,
          visiblePracticeThreadId: "thread-visible-1",
          sessionId: this.sessionId,
          ...(assisted
            ? {
              temperatureScore: this.heat,
              familiarityScore: this.familiarity,
            }
            : {}),
        }),
      )
    ) as [Json, string[]];
    assertEquals(response.status, 200, JSON.stringify(json));
    assertEquals(json.reply, reply, "她的回覆被改寫了：測試的假回覆順序會亂掉");
    const write = (state.rpcCalls as Json[]).filter((c) =>
      c.fn === "upsert_practice_relationship_thread"
    ).at(-1)?.params;
    const her = (state.deepSeekCalls[0]?.messages[0].content ?? "") as string;
    const done = lines.filter((x) => x.includes("practice_chat_succeeded"))
      .map((x) => JSON.parse(x.slice(x.indexOf("{")))).at(0);
    // 帳本、分數、對話往前走；存檔寫成了才換。
    if (!o.resend) {
      this.last = turns;
      this.turns = [
        ...turns,
        ...reply.split("\n").map((bubble) => ({
          role: "ai" as const,
          text: bubble,
        })),
      ];
      this.aiCount++;
    }
    if (json.temperature) {
      this.heat = json.temperature.score;
      this.familiarity = json.temperature.familiarityScore;
    }
    if (json.partnerState?.mood) this.mood = json.partnerState.mood;
    if (write && !o.loseWrite) {
      this.thread = {
        profile_id: write.p_profile_id,
        practice_mode: write.p_practice_mode,
        temperature_score: write.p_temperature_score,
        familiarity_score: write.p_familiarity_score,
        partner_mood: write.p_partner_mood,
        recent_facts: structuredClone(write.p_recent_facts),
      };
    }
    const found = LINES.filter(([, line]) => her.includes(line)).map(([key]) =>
      key
    );
    return {
      body: json as Json,
      /** 畫面上那幾個字。 */
      label: json.temperature?.stageLabel as string | undefined,
      /** 她這一輪讀到的整份指令。 */
      her,
      /** 她讀到的關係階段（新手）。 */
      stage: her.match(/\n關係階段：([^\n]*)\n/u)?.[1],
      /** 她讀到的那一句邀約（七句裡的哪一句）。 */
      invite: (found.includes("her_turn") ? "her_turn" : found[0]) as
        | InviteOpening
        | undefined,
      /** 這一輪寫回去的整份 recent_facts（沒寫成也拿得到它想寫的）。 */
      wrote: write?.p_recent_facts as Json,
      style: write?.p_recent_facts?.replyStyle as Json,
      rpc: state.rpcCalls as Json[],
      calls: state.deepSeekCalls.map((c: Json) => c.messages) as Json[],
      log: (done?.data ?? done) as Json,
      lines,
    };
  }
}

const INVITE = "這週六下午一起喝咖啡？";
const NO_MEETING = "我還不想見面，就聊天吧";
const NEVER = "以後也不要再約我";
const REFUSING: InviteOpening[] = ["declined", "declined_warm"];

// ── 回暖與畫面 ──
Deno.test("規格那張表：她防備的那一輪、他只回「嗯」、又多聊幾輪，畫面都寫「先聊原本的話題」；他接回話題、她聊開了才照分數", async () => {
  const t = new Talk({ heat: 45, familiarity: 45 });
  const calm = await t.say("今天下班好累");
  assertEquals(calm.label, "可以聊個人");
  assertEquals(calm.log.replyStyle.heatRepairing, false);
  assertEquals("repairing" in calm.style, false);
  // 她說不想講住哪的那一輪。
  const hurt = await t.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  assertEquals(hurt.label, REPAIRING_LABEL);
  assertEquals(hurt.style.repairing, true);
  assertEquals(hurt.log.replyStyle.heatRepairing, true);
  // 他只回「嗯」：不算和好。她這一輪讀到的邀約是「這輪不談」，關係階段也沒有往上。
  const hm = await t.say("嗯", { judge: FLAT });
  assertEquals(hm.label, REPAIRING_LABEL);
  assertEquals(hm.invite, "wary");
  assertEquals(hm.style.repairing, true);
  // 只是又多聊了幾輪（不加不減、她心情普通）：一樣。
  for (const line of ["哈哈", "喔喔", "今天天氣不錯", "我剛吃飽"]) {
    const more = await t.say(line, { judge: FLAT });
    assertEquals(more.label, REPAIRING_LABEL, line);
    assertEquals(more.style.repairing, true, line);
    assertEquals(more.invite, "wary", line);
    assert(more.body.temperature.delta <= 0, line);
  }
  // 他接回原本的話題，她聊得開心：過去了，畫面照分數。
  const back = await t.say("妳剛說下班想去吃的那間拉麵 後來去了嗎", {
    reply: "有欸 超好吃",
    judge: GOOD,
  });
  assertNotEquals(back.label, REPAIRING_LABEL);
  assert(
    ["建立熟悉中", "可以聊個人", "可以輕推曖昧"].includes(back.label!),
    back.label,
  );
  assertEquals("repairing" in back.style, false);
  assertEquals(back.log.replyStyle.heatRepairing, false);
  // 下一輪她讀到的邀約不再是「這輪不談」。
  const next = await t.say("那間我也想吃吃看");
  assertNotEquals(next.invite, "wary");
  assertNotEquals(next.label, REPAIRING_LABEL);
});

Deno.test("他有一句讓她升溫，判定對她的心情要有 0.6 的把握才算過去：0.59 還在意，0.6 過去", async () => {
  const base = new Talk({ heat: 45, familiarity: 45 });
  await base.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  await base.say("嗯", { judge: FLAT });
  for (
    const [confidence, cleared] of [[0.59, false], [0.6, true], [
      0.9,
      true,
    ]] as const
  ) {
    const t = base.clone();
    const r = await t.say("妳剛說的那間拉麵 後來去了嗎", {
      judge: JUDGE({ moodConfidence: confidence }),
    });
    // 這一句真的有加分；差別只在把握。
    assert(r.body.temperature.delta > 0, String(confidence));
    assertEquals(r.label !== REPAIRING_LABEL, cleared, String(confidence));
    assertEquals("repairing" in r.style, !cleared, String(confidence));
  }
  // 她心情轉好（好奇、被逗笑、自在）：這一句沒加分也算過去。
  for (const mood of ["curious", "amused", "comfortable"]) {
    const t = base.clone();
    const r = await t.say("哈哈", {
      judge: JUDGE({ connection: "neutral", partnerMood: mood }),
    });
    assertNotEquals(r.label, REPAIRING_LABEL, mood);
  }
  // 她還在防備：他這一句再好也還沒過去。
  const t = base.clone();
  const still = await t.say("妳剛說的那間拉麵 後來去了嗎", {
    judge: JUDGE({ partnerMood: "guarded" }),
  });
  assertEquals(still.label, REPAIRING_LABEL);
});

Deno.test("回暖一輪最多一階，畫面跟她一致：畫面寫的就是她下一輪讀到的那一階；同一則重送不會多走一階", async () => {
  // 熟悉 38：照分數還在「建立熟悉中」；下一輪過 40、溫度 60，照分數一口氣到「可以輕推曖昧」。
  const t = new Talk({ heat: 60, familiarity: 38 });
  const first = await t.say("今天下班好累", { judge: GOOD });
  assertEquals(first.stage, "建立熟悉中");
  assertEquals(first.style.stage, "building_familiarity");
  assert(first.body.temperature.familiarityScore >= 40);
  // 照分數已經是輕推曖昧，但她下一輪最多往上一階：畫面寫「可以聊個人」。
  assertEquals(first.label, "可以聊個人");
  // 關著時同一輪畫面會直接寫到「可以輕推曖昧」（確認這一條不是空的）。
  const off = await new Talk({
    heat: 60,
    familiarity: 38,
    env: STYLE_AND_AGENCY,
  }).say("今天下班好累", { judge: GOOD });
  assertEquals(off.label, "可以輕推曖昧");

  const beforeSecond = t.clone();
  const second = await t.say("後來我都改點無糖拿鐵了", { judge: GOOD });
  // 她這一輪讀到的＝上一輪畫面寫的。
  assertEquals(second.stage, first.label);
  assertEquals(second.style.stage, "personal_allowed");
  assertEquals(second.label, "可以輕推曖昧");
  // 同一則重送：她讀到的還是「可以聊個人」，存檔的階段也沒有多走。
  const again = await t.say("", { resend: true, judge: GOOD });
  assertEquals(again.stage, "可以聊個人");
  assertEquals(again.style.stage, "personal_allowed");
  assertEquals(again.style.heatBefore, second.style.heatBefore);
  const thrice = await t.say("", { resend: true, judge: GOOD });
  assertEquals(thrice.stage, "可以聊個人");
  assertEquals(thrice.style.stage, "personal_allowed");
  // 再下一輪才到輪推曖昧。
  const third = await t.say("那妳平常都喝什麼", { judge: GOOD });
  assertEquals(third.stage, second.label);
  assertEquals(third.stage, "可以輕推曖昧");
  // 沒有重送的那條線，第三輪一樣（重送沒有讓它變快或變慢）。
  await beforeSecond.say("後來我都改點無糖拿鐵了", { judge: GOOD });
  assertEquals(
    (await beforeSecond.say("那妳平常都喝什麼", { judge: GOOD })).stage,
    "可以輕推曖昧",
  );
});

Deno.test("同一則重送不會把「還在意」洗掉：第一次判完她不在意了，重送時她讀到的仍然是還在意", async () => {
  const t = new Talk({ heat: 45, familiarity: 45 });
  await t.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  await t.say("嗯", { judge: FLAT });
  const fixed = await t.say("妳剛說的那間拉麵 後來去了嗎", { judge: GOOD });
  assertEquals(fixed.invite, "wary");
  assertEquals("repairing" in fixed.style, false);
  // 重送：存檔已經是「不在意了」，但這一則開始以前她還在意。
  const again = await t.say("", { resend: true, judge: GOOD });
  assertEquals(again.invite, "wary");
  assertEquals(again.style.heatBefore.repairing, true);
  // 重送那次判定說沒升溫：照樣還在意（不會因為第一次寫過「不在意」就算了）。
  const flat = await t.say("", { resend: true, judge: FLAT });
  assertEquals(flat.label, REPAIRING_LABEL);
  assertEquals(flat.style.repairing, true);
});

Deno.test("他只是說這件事不想講（計分開關也開著時認得出來）：她這一輪就算有點防備，也不會開始算「還在意」；原本就在意的照樣在意", async () => {
  const BOTH = { ...ON, PRACTICE_HEAT_SCORING: "true" };
  const WARY = JUDGE({ connection: "neutral", partnerMood: "guarded" });
  const asked = () => {
    const t = new Talk({ heat: 45, familiarity: 45, env: BOTH });
    t.turns = [
      { role: "user", text: "今天下班好累" },
      { role: "ai", text: "辛苦了 那你住哪一區？" },
    ];
    t.aiCount = 1;
    return t;
  };
  const t = asked();
  const aside = await t.say("這個我先不講", { judge: WARY });
  assertNotEquals(aside.label, REPAIRING_LABEL);
  assertEquals("repairing" in aside.style, false);
  assertEquals(aside.log.replyStyle.heatRepairing, false);
  // 對照：同一輪、同一個判定，他說的是別的話——開始算還在意。
  const rude = await asked().say("問這個幹嘛", { judge: WARY });
  assertEquals(rude.label, REPAIRING_LABEL);
  assertEquals(rude.style.repairing, true);
  // 原本就在意：他說不想講，不會因此變成不在意。
  const hurt = asked();
  hurt.thread = hurt.row({
    ...INITIAL_FACTS(),
    replyStyle: { ...INITIAL_FACTS().replyStyle, repairing: true },
  });
  const still = await hurt.say("這個我先不講", { judge: WARY });
  assertEquals(still.label, REPAIRING_LABEL);
  assertEquals(still.style.repairing, true);
});

// ── 記得她真的說過什麼 ──
Deno.test("改期、先保留不記成拒絕；明說不想見面這一場都記得；她自己開口約、明白改口、他約了她直接答應才解除", async () => {
  // 改期、先保留、換地方：不記。
  for (
    const reply of [
      "這週剛好要值班，下週呢",
      "也太快了吧 先聊聊",
      "不要那家，隔壁那間可以",
    ]
  ) {
    const t = new Talk();
    const asked = await t.say(INVITE, { reply });
    assertEquals(asked.style.priorDecline, false, reply);
    assertEquals("declinedIn" in asked.style, false, reply);
    const next = await t.say("好啊 那先聊妳的貓");
    assert(!REFUSING.includes(next.invite!), `${reply} ${next.invite}`);
  }
  // 明說不想見面：記在這一場，之後幾輪她讀到的都是「前面已經明確說過不要」。
  const t = new Talk();
  const no = await t.say(INVITE, { reply: NO_MEETING });
  assertEquals(no.style.priorDecline, true);
  assertEquals(no.style.declinedIn, heatSessionKey("session-1"));
  assertEquals("inviteStopped" in no.wrote, false);
  for (
    const [line, reply, judge] of [
      ["好 那聊妳的貓", "牠叫阿福", GOOD],
      ["阿福幾歲了", "三歲 很皮", GOOD],
      ["哈哈 妳人真好", "謝謝你", GOOD],
      [INVITE, "再看看啦", FLAT],
    ] as const
  ) {
    const r = await t.say(line, { reply, judge });
    assert(REFUSING.includes(r.invite!), `${line} ${r.invite}`);
    assertEquals(r.style.priorDecline, true, line);
    assertEquals(r.style.declinedIn, heatSessionKey("session-1"), line);
  }
  // 分數變高、她變客氣都沒有解除；下面三種才解除。
  for (
    const [line, reply] of [
      ["最近有一間新開的拉麵", "不然禮拜六一起去吃？"],
      ["最近有一間新開的拉麵", "其實見面也可以啦"],
      [INVITE, "好啊"],
    ] as const
  ) {
    const open = t.clone();
    const r = await open.say(line, { reply, judge: GOOD });
    assertEquals(r.style.priorDecline, false, reply);
    assertEquals("declinedIn" in r.style, false, reply);
    const after = await open.say("那就這樣說定", { judge: GOOD });
    assert(!REFUSING.includes(after.invite!), `${reply} ${after.invite}`);
    assertEquals(after.style.priorDecline, false, reply);
  }
  // 她自己剛開口約的那一輪：他接著講，她讀到的是可以答應那一句。
  const open = t.clone();
  await open.say("最近有一間新開的拉麵", {
    reply: "不然禮拜六一起去吃？",
    judge: GOOD,
  });
  const yes = await open.say("好啊 那禮拜六一起去吃拉麵？", { judge: GOOD });
  assertEquals(yes.invite, "concrete");
  // 他把她約的吃飯改成去他家：不算順著她；她回一聲「好啊」也不拿來解除別的。
  const home = t.clone();
  await home.say("最近有一間新開的拉麵", {
    reply: "那間我也想吃",
    judge: GOOD,
  });
  const moved = await home.say("那禮拜六一起去我家吃吧", { reply: "好啊" });
  assertEquals(moved.style.priorDecline, true);
});

Deno.test("換新的一場重新算拒絕，還在意的照樣接著；第一句重送、第一句的存檔沒寫成也一樣；同一場則一直記得", async () => {
  const t = new Talk({ heat: 45, familiarity: 45 });
  await t.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  const no = await t.say(INVITE, { reply: NO_MEETING, judge: FLAT });
  assertEquals(no.style.priorDecline, true);
  assertEquals(no.style.repairing, true);

  // 新的一場第一句：拒絕重新算，還在意接著上一場（畫面也是）。
  const fresh = t.clone().newSession("session-2");
  const first = await fresh.say("嗨 今天好嗎", { judge: FLAT });
  assert(!REFUSING.includes(first.invite!), first.invite);
  assertEquals(first.invite, "wary");
  assertEquals(first.style.priorDecline, false);
  assertEquals("declinedIn" in first.style, false);
  assertEquals(first.style.repairing, true);
  assertEquals(first.label, REPAIRING_LABEL);
  // 第一句重送：一樣不算拒絕過。
  const resent = await fresh.say("", { resend: true, judge: FLAT });
  assert(!REFUSING.includes(resent.invite!), resent.invite);
  assertEquals(resent.style.priorDecline, false);
  // 第二句：還是不算。
  const second = await fresh.say("今天好冷", { judge: FLAT });
  assert(!REFUSING.includes(second.invite!), second.invite);

  // 第一句的存檔沒寫成：第二句讀到的還是上一場那一份，照樣不認成這一場的。
  const lost = t.clone().newSession("session-2");
  await lost.say("嗨 今天好嗎", { judge: FLAT, loseWrite: true });
  assertEquals(lost.facts.replyStyle.declinedIn, heatSessionKey("session-1"));
  const afterLost = await lost.say("今天好冷", { judge: FLAT });
  assert(!REFUSING.includes(afterLost.invite!), afterLost.invite);
  assertEquals(afterLost.style.priorDecline, false);
  assertEquals(afterLost.style.repairing, true);
  // 第一句她答應了、存檔沒寫成：第二句不會變成「前面已經明確說過不要」。
  const agreed = t.clone().newSession("session-2");
  await agreed.say(INVITE, { reply: "好啊", judge: GOOD, loseWrite: true });
  const afterYes = await agreed.say("那禮拜六下午兩點？", { judge: GOOD });
  assert(!REFUSING.includes(afterYes.invite!), afterYes.invite);
  assertEquals(afterYes.style.priorDecline, false);

  // 對照：同一場下一句，照樣記得。
  const same = await t.say("好 那聊妳的貓", { judge: FLAT });
  assert(REFUSING.includes(same.invite!) || same.invite === "wary");
  assertEquals(same.style.priorDecline, true);
  // 新的一場、畫面上沒有舊對話：一樣重新算。
  const clean = t.clone().newSession("session-3", false);
  const cleanFirst = await clean.say("嗨", { judge: FLAT });
  assertEquals(cleanFirst.style.priorDecline, false);
});

Deno.test("開關打開以前記的拒絕（沒有記是哪一場）：這一場她回過了就照樣算，換新的一場重新算", async () => {
  const legacy = () => ({
    ...INITIAL_FACTS(),
    replyStyle: { version: 1, priorDecline: true, recentActs: ["answer"] },
  });
  // 這一場聊到一半才打開開關。
  const mid = new Talk({ aiCount: 2 });
  mid.thread = mid.row(legacy());
  mid.turns = [
    { role: "user", text: INVITE },
    { role: "ai", text: "不要" },
    { role: "user", text: "好啦" },
    { role: "ai", text: "嗯" },
  ];
  const r = await mid.say("那聊妳的貓");
  assert(REFUSING.includes(r.invite!), r.invite);
  assertEquals(r.style.priorDecline, true);
  // 從這一輪起記上是這一場。
  assertEquals(r.style.declinedIn, heatSessionKey("session-1"));
  // 新的一場第一句：重新算。
  const fresh = new Talk();
  fresh.thread = fresh.row(legacy());
  const first = await fresh.say("嗨");
  assert(!REFUSING.includes(first.invite!), first.invite);
  assertEquals(first.style.priorDecline, false);
  // 關著：照今天，一直算拒絕過（讀寫都不動）。
  const off = new Talk({ env: STYLE_AND_AGENCY });
  off.thread = off.row(legacy());
  const offFirst = await off.say("嗨");
  assertEquals(offFirst.style, {
    version: 1,
    priorDecline: true,
    recentActs: [
      ...legacy().replyStyle.recentActs,
      offFirst.style.recentActs.at(-1),
    ],
  });
});

Deno.test("「以後也不要約」換場、換模式都記得；換人不帶；她自己開口約才拿掉；做某件事的「以後別約」不記", async () => {
  const t = new Talk();
  const never = await t.say(INVITE, { reply: NEVER, judge: FLAT });
  assertEquals(never.wrote.inviteStopped, true);
  assertEquals(never.style.priorDecline, true);
  // 同一場：記得。
  const same = await t.say("好 那聊別的", { judge: FLAT });
  assert(REFUSING.includes(same.invite!), same.invite);
  assertEquals(same.wrote.inviteStopped, true);

  // 換新的一場：這一場的「拒絕過」清掉了，但「以後也不要約」還在，他再約一樣不答應。
  const fresh = t.clone().newSession("session-2", false);
  const first = await fresh.say("嗨 今天好嗎", { judge: GOOD });
  assert(REFUSING.includes(first.invite!), first.invite);
  assertEquals(first.style.priorDecline, false);
  assertEquals(first.wrote.inviteStopped, true);
  const asks = await fresh.say(INVITE, { reply: "不要", judge: FLAT });
  assert(REFUSING.includes(asks.invite!), asks.invite);
  assertEquals(asks.log.replyStyle.policyStance, "decline");
  assertEquals(asks.wrote.inviteStopped, true);

  // 換模式（新手 → Game → 新手）：都記得。
  const game = t.clone().newSession("session-3", false);
  game.mode = "game";
  const inGame = await game.say("嗨 今天好嗎", { judge: GOOD });
  assert(REFUSING.includes(inGame.invite!), inGame.invite);
  assertEquals(inGame.wrote.inviteStopped, true);
  game.newSession("session-4", false).mode = "beginner";
  const backToBeginner = await game.say("嗨", { judge: GOOD });
  assert(REFUSING.includes(backToBeginner.invite!), backToBeginner.invite);
  // 中間插一場一般模式：一般模式照今天（不讀、不改），那一格原樣留著，回到新手還在。
  const viaStandard = t.clone().newSession("session-5", false);
  viaStandard.mode = "standard";
  const standardTurn = await viaStandard.say("嗨 今天好嗎");
  assert(!standardTurn.her.includes(HEAT_FEELING_TITLE));
  assertEquals(viaStandard.facts.inviteStopped, true);
  viaStandard.newSession("session-6", false).mode = "beginner";
  const afterStandard = await viaStandard.say("嗨", { judge: GOOD });
  assert(REFUSING.includes(afterStandard.invite!), afterStandard.invite);

  // 換人：不帶。那一列是別的角色的，讀都不讀；寫回去的也沒有。
  const other = t.clone().newSession("session-7", false);
  other.girl = OTHER_GIRL;
  const stranger = await other.say("嗨 今天好嗎", { judge: GOOD });
  assert(!REFUSING.includes(stranger.invite!), stranger.invite);
  assertEquals("inviteStopped" in stranger.wrote, false);
  assertEquals(stranger.style.priorDecline, false);
  assertEquals("repairing" in stranger.style, false);

  // 她自己開口約：拿掉，下一輪讀到的不再是「說過不要」。
  const reopened = t.clone();
  const invite = await reopened.say("最近有一間新開的拉麵", {
    reply: "不然禮拜六一起去吃？",
    judge: GOOD,
  });
  assertEquals("inviteStopped" in invite.wrote, false);
  assertEquals(invite.style.priorDecline, false);
  const after = await reopened.say("好啊 那禮拜六一起去吃拉麵？", {
    judge: GOOD,
  });
  assertEquals(after.invite, "concrete");
  assertEquals("inviteStopped" in after.wrote, false);
  // 客氣、分數變高：不拿掉。
  const polite = t.clone();
  for (const line of ["妳的貓好可愛", "哈哈 妳人真好", "那間拉麵我也喜歡"]) {
    const r = await polite.say(line, { reply: "謝謝你 哈哈", judge: GOOD });
    assertEquals(r.wrote.inviteStopped, true, line);
    assert(REFUSING.includes(r.invite!), line);
  }

  // 只是不想做那件事：不記成拒絕，也不寫「以後也不要約」。
  for (
    const reply of [
      "下次別約我吃火鍋",
      "之後別再約我看恐怖片了",
      "以後不要再約我吃辣的了",
    ]
  ) {
    const food = new Talk();
    const r = await food.say("上次那間麻辣鍋好吃嗎", { reply, judge: FLAT });
    assertEquals("inviteStopped" in r.wrote, false, reply);
    assertEquals(r.style.priorDecline, false, reply);
    const next = await food.say("好啦 那下次換別的");
    assert(!REFUSING.includes(next.invite!), `${reply} ${next.invite}`);
  }
  // 針對他、針對見面的：照記。
  for (
    const reply of [
      "以後不要再約我出去了",
      "之後別再約我了",
      "以後不要再約我吃飯了",
    ]
  ) {
    const stop = new Talk();
    const r = await stop.say(INVITE, { reply, judge: FLAT });
    assertEquals(r.wrote.inviteStopped, true, reply);
    assertEquals(r.style.priorDecline, true, reply);
  }
});

// ── Bruce 2027-01-01 的裁決（第 6、7 題）：整輪跑一次，看存檔真的寫了什麼、她下一輪讀到什麼 ──
const BRUCE_NOT_HER_INVITE = [
  "我才不要跟你出去",
  "誰要跟你一起去",
  "我不想跟你一起吃飯",
  "我們不適合見面",
  "我們一起吃飯不太好吧",
  "我們沒有要一起去吧",
  "我沒有興趣跟你一起去逛街",
  "你出門記得帶行動電源",
  "我改變主意了，頭髮留長比較好整理",
];

Deno.test("第 7 題：清單九句都不會讓她忘記拒絕——這一場的不要照樣記得、「以後也不要約」照樣留著，下一輪她讀到的仍是說過不要", async () => {
  const declined = new Talk();
  await declined.say(INVITE, { reply: NO_MEETING });
  const never = new Talk();
  await never.say(INVITE, { reply: NEVER, judge: FLAT });
  for (const reply of BRUCE_NOT_HER_INVITE) {
    // 他在約、他在聊天，兩種都一樣。
    for (const line of [INVITE, "最近有一間新開的拉麵"]) {
      const t = declined.clone();
      const r = await t.say(line, { reply, judge: GOOD });
      assertEquals(r.style.priorDecline, true, reply);
      assertEquals(r.style.declinedIn, heatSessionKey("session-1"), reply);
      const next = await t.say("好 那聊別的", { judge: GOOD });
      assert(REFUSING.includes(next.invite!), `${reply} ${next.invite}`);

      const n = never.clone();
      const kept = await n.say(line, { reply, judge: GOOD });
      assertEquals(kept.wrote.inviteStopped, true, reply);
      const after = await n.say("好 那聊別的", { judge: GOOD });
      assert(REFUSING.includes(after.invite!), `${reply} ${after.invite}`);
      assertEquals(after.wrote.inviteStopped, true, reply);
    }
  }
});

Deno.test("第 6 題：「當朋友就好」「我有男朋友了」、回他邀約的「沒興趣」記成這一場先不約；新的一場重新算；平常說沒興趣、對電影沒興趣不記", async () => {
  for (
    const [line, reply] of [
      [INVITE, "我們還是當朋友就好"],
      ["妳平常都跟誰出去", "我們還是當朋友就好"],
      [INVITE, "我有男朋友了"],
      ["妳平常都跟誰出去", "我有男朋友了"],
      [INVITE, "沒興趣"],
    ] as const
  ) {
    const t = new Talk();
    const r = await t.say(line, { reply, judge: FLAT });
    assertEquals(r.style.priorDecline, true, `${line} ${reply}`);
    assertEquals(r.style.declinedIn, heatSessionKey("session-1"), reply);
    // 跟「還不想見面」同一種：不寫「以後也不要約」。
    assertEquals("inviteStopped" in r.wrote, false, reply);
    const same = await t.say("好 那聊別的", { judge: GOOD });
    assert(REFUSING.includes(same.invite!), `${reply} ${same.invite}`);
    assertEquals(same.style.priorDecline, true, reply);
    // 新的一場重新算。
    const fresh = t.clone().newSession("session-2", false);
    const first = await fresh.say("嗨 今天好嗎", { judge: GOOD });
    assert(!REFUSING.includes(first.invite!), `${reply} ${first.invite}`);
    assertEquals(first.style.priorDecline, false, reply);
  }
  // 不記：他沒在約時的「沒興趣」；回他的邀約但講的是電影。
  for (
    const [line, reply] of [
      ["妳喜歡看電影嗎", "沒興趣"],
      ["妳喜歡看電影嗎", "我對電影沒興趣"],
      ["這週六下午一起看電影？", "我對電影沒興趣"],
    ] as const
  ) {
    const t = new Talk();
    const r = await t.say(line, { reply, judge: FLAT });
    assertEquals(r.style.priorDecline, false, `${line} ${reply}`);
    assertEquals("declinedIn" in r.style, false, `${line} ${reply}`);
  }
});

Deno.test("Bruce 2027-01-01 這幾題在開關關著時不作用：她說什麼都不讀——同一個存檔、同一句他的話，她回清單裡任何一句，寫回去的存檔都跟她回「嗯嗯」一樣", async () => {
  const replies = [
    ...BRUCE_NOT_HER_INVITE,
    "好啊",
    "我改變主意了",
    "我們還是當朋友就好",
    "我有男朋友了",
    "沒興趣",
    "不然禮拜六一起去吃？",
  ];
  for (
    const env of [
      STYLE_AND_AGENCY,
      { PRACTICE_REPLY_STYLE_ENABLED: "true" },
      {},
    ] as Record<string, string>[]
  ) {
    // 存檔裡先有這一場的不要與以後也不要約（開著時記下的）。
    const seeded = new Talk();
    await seeded.say(INVITE, { reply: NEVER, judge: FLAT });
    for (const line of [INVITE, "最近有一間新開的拉麵"]) {
      const control = seeded.clone();
      control.env = env;
      const base = await control.say(line, { reply: "嗯嗯", judge: FLAT });
      for (const reply of replies) {
        const t = seeded.clone();
        t.env = env;
        const r = await t.say(line, { reply, judge: FLAT });
        assertEquals(r.wrote, base.wrote, `${line} ${reply}`);
        // 她讀到的指令、判定收到的 system 也一樣（這一輪她還沒回，當然不受她的回覆影響；
        // 這裡守的是「他的那一句」不會走到新的認字）。
        assertEquals(r.her, base.her, `${line} ${reply}`);
      }
    }
  }
});

Deno.test("開關關著：存檔裡已經有的「以後也不要約」原樣留著、她不讀；回覆風格那一份照今天只留原本三格；再打開照樣記得", async () => {
  const t = new Talk({ heat: 45, familiarity: 45 });
  await t.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  const never = await t.say(INVITE, { reply: NEVER, judge: FLAT });
  assertEquals(never.wrote.inviteStopped, true);
  assertEquals(never.style.repairing, true);

  // 關掉開關聊一輪（「她有自己的主見」開著：不認識的 key 原樣留著）。
  const off = t.clone();
  off.env = STYLE_AND_AGENCY;
  const stored = structuredClone(off.facts);
  const r = await off.say("好 那聊別的", { judge: FLAT });
  assert(!r.her.includes(HEAT_FEELING_TITLE));
  assert(!LINES.some(([, line]) => r.her.includes(line)));
  assertEquals(r.wrote.inviteStopped, true);
  // 回覆風格那一份：照今天，重寫成原本三格（新的幾格不會被關著的程式寫回去）。
  assertEquals(Object.keys(r.style).sort(), [
    "priorDecline",
    "recentActs",
    "version",
  ]);
  assertEquals(r.style.priorDecline, stored.replyStyle.priorDecline);
  // 畫面照分數，不寫「先聊原本的話題」；log 沒有這一張的 key。
  assertNotEquals(r.label, REPAIRING_LABEL);
  assertEquals("heatRepairing" in r.log.replyStyle, false);
  // 再打開：「以後也不要約」還在。
  off.env = ON;
  const back = await off.say("今天好冷", { judge: FLAT });
  assert(REFUSING.includes(back.invite!), back.invite);
  assertEquals(back.wrote.inviteStopped, true);

  // 「她有自己的主見」也關著：照今天從零重建，那一格本來就不會留（不是這一張造成的）。
  const bare = t.clone();
  bare.env = { PRACTICE_REPLY_STYLE_ENABLED: "true", ...RESPONSE };
  const rebuilt = await bare.say("好 那聊別的", { judge: FLAT });
  assertEquals("inviteStopped" in rebuilt.wrote, false);
  assert(!rebuilt.her.includes(HEAT_FEELING_TITLE));
});

// ── 存檔的讀寫順序 ──
Deno.test("存檔沒寫成就是不記得：不從畫面上的對話或帳本的心情補回來；存檔有的照存檔", async () => {
  for (const reply of [NO_MEETING, NEVER]) {
    const t = new Talk();
    await t.say("今天下班好累", { judge: GOOD });
    const lost = await t.say(INVITE, { reply, judge: FLAT, loseWrite: true });
    // 那一輪想寫的是對的，只是沒寫成；存檔還是上一輪的樣子。
    assertEquals(lost.style.priorDecline, true);
    assertEquals(t.facts.replyStyle.priorDecline, false);
    assertEquals("inviteStopped" in t.facts, false);
    // 下一輪：她說過的那一則還在畫面上，但她不記得（已接受）。
    const next = await t.say("好 那聊妳的貓", { judge: GOOD });
    assert(!REFUSING.includes(next.invite!), `${reply} ${next.invite}`);
    assertEquals(next.style.priorDecline, false, reply);
    assertEquals("inviteStopped" in next.wrote, false, reply);
  }
  // 她起防備的那一輪存檔沒寫成：帳本裡的心情還是防備，但不拿來補「還在意」。
  const t = new Talk({ heat: 45, familiarity: 45 });
  await t.say("妳住哪", {
    reply: "住哪我不想講欸",
    judge: HURT,
    loseWrite: true,
  });
  assertEquals("repairing" in t.facts.replyStyle, false);
  assertEquals(t.mood, "guarded");
  const hm = await t.say("嗯", { judge: FLAT });
  assertNotEquals(hm.label, REPAIRING_LABEL);
  assertEquals("repairing" in hm.style, false);
  // 兩個請求同時讀同一份舊存檔、各自寫，後寫的蓋掉先寫的：下一輪照存檔裡留下的那一份。
  const base = new Talk();
  await base.say("今天下班好累", { judge: GOOD });
  const a = base.clone(), b = base.clone();
  const first = await a.say(INVITE, { reply: NO_MEETING, judge: FLAT });
  const secondWrite = await b.say(INVITE, { reply: "再看看啦", judge: FLAT });
  assertEquals(first.style.priorDecline, true);
  assertEquals(secondWrite.style.priorDecline, false);
  // 存檔是說不要的那一份：記得。
  b.thread = { ...b.thread!, recent_facts: structuredClone(first.wrote) };
  const kept = await b.say("好 那聊妳的貓", { judge: GOOD });
  assert(REFUSING.includes(kept.invite!), kept.invite);
  assertEquals(kept.style.priorDecline, true);
  // 存檔是沒拒絕的那一份：不記得（畫面上留的是她說不要的那一則也一樣）。
  a.thread = { ...a.thread!, recent_facts: structuredClone(secondWrite.wrote) };
  const forgot = await a.say("好 那聊妳的貓", { judge: GOOD });
  assertEquals(forgot.style.priorDecline, false);
});

Deno.test("沒有本輪回應方式的輪次（回覆風格沒開）：照樣記她說的不要、照樣算還在意；判定壞掉的那一輪也不會忘", async () => {
  const NO_STYLE = {
    PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
    ...RESPONSE,
  };
  for (const reply of [NO_MEETING, NEVER]) {
    const t = new Talk({ env: NO_STYLE });
    await t.say("今天下班好累", { judge: GOOD });
    const no = await t.say(INVITE, { reply, judge: FLAT });
    assertEquals(no.log.replyStyle, null);
    assertEquals(no.style.priorDecline, true, reply);
    assertEquals(no.style.declinedIn, heatSessionKey("session-1"), reply);
    assertEquals(no.wrote.inviteStopped === true, reply === NEVER, reply);
    // 沒有計畫：最近的動作那一格原樣。
    assertEquals(no.style.recentActs, []);
    const next = await t.say("好 那聊妳的貓", { judge: GOOD });
    assert(REFUSING.includes(next.invite!), `${reply} ${next.invite}`);
    assertEquals(next.style.priorDecline, true, reply);
  }
  // 還在意。
  const t = new Talk({ env: NO_STYLE, heat: 45, familiarity: 45 });
  const hurt = await t.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  assertEquals(hurt.label, REPAIRING_LABEL);
  assertEquals(hurt.style.repairing, true);
  const hm = await t.say("嗯", { judge: FLAT });
  assertEquals(hm.label, REPAIRING_LABEL);
  assertEquals(hm.invite, "wary");

  // 判定壞掉（判斷器回的不是 JSON）：拒絕照記（那一格不靠判定）；原本在意的照樣在意。
  const broken = new Talk({ heat: 45, familiarity: 45 });
  await broken.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  const bad = await broken.say(INVITE, {
    reply: NEVER,
    judge: "抱歉我不太確定",
  });
  assertEquals(bad.style.priorDecline, true);
  assertEquals(bad.wrote.inviteStopped, true);
  assertEquals(bad.style.repairing, true);
  assertEquals(bad.label, REPAIRING_LABEL);
  const badAgain = await broken.say("嗯", { judge: "{" });
  assertEquals(badAgain.style.repairing, true);
  assertEquals(badAgain.style.priorDecline, true);
  assertEquals(badAgain.wrote.inviteStopped, true);
  assert(REFUSING.includes(badAgain.invite!) || badAgain.invite === "wary");
});

Deno.test("存檔裡的壞值：照常回 200，都當作沒有；沒有紀錄的舊對話、沒有那一列的新對話照常", async () => {
  const BAD_STYLES: Json[] = [
    { declinedIn: 123, stage: "x", repairing: "yes", heatBefore: "boom" },
    { declinedIn: null, stage: null, repairing: null, heatBefore: null },
    { declinedIn: {}, stage: [], repairing: 1, heatBefore: [1, 2] },
    { heatBefore: { at: 5, session: {} } },
    { heatBefore: { at: "ok", session: "ok", stage: 9, repairing: "true" } },
  ];
  for (const bad of BAD_STYLES) {
    for (const inviteStopped of ["true", 1, null, {}, []]) {
      const t = new Talk();
      t.thread = t.row({
        ...INITIAL_FACTS(),
        inviteStopped,
        replyStyle: { ...INITIAL_FACTS().replyStyle, ...bad },
      });
      const r = await t.say("今天下班好累", { judge: GOOD });
      const where = JSON.stringify([bad, inviteStopped]);
      assert(!REFUSING.includes(r.invite!), where);
      assertNotEquals(r.invite, "wary", where);
      assertNotEquals(r.label, REPAIRING_LABEL, where);
      assertEquals(r.style.priorDecline, false, where);
      assertEquals("repairing" in r.style, false, where);
      // 壞的「以後也不要約」不會被寫成 true。
      assertNotEquals(r.wrote.inviteStopped, true, where);
    }
  }
  // 整份回覆風格讀不懂：當作沒有紀錄。
  for (const replyStyle of ["x", null, [], { version: 2 }, 7]) {
    const t = new Talk();
    t.thread = t.row({ ...INITIAL_FACTS(), replyStyle });
    const r = await t.say("今天下班好累", { judge: GOOD });
    assertEquals(r.style.priorDecline, false);
    assert(r.label);
  }
  // 整份 recent_facts 是壞的、沒有那一列：照常。
  for (const facts of [null, "x", [], 3]) {
    const t = new Talk();
    t.thread = t.row(facts);
    assert((await t.say("今天下班好累", { judge: GOOD })).label);
  }
  const none = new Talk({ thread: null });
  none.thread = null;
  const r = await none.say("今天下班好累", { judge: GOOD });
  assert(r.label);
  assertEquals(r.style.priorDecline, false);
  // 沒有紀錄的舊對話：關係階段照今天的算法（跟關著時同一個字）。
  for (const [heat, familiarity] of [[30, 20], [45, 45], [70, 60]]) {
    const on = await new Talk({ heat, familiarity }).say("今天下班好累", {
      judge: FLAT,
    });
    const off = await new Talk({ heat, familiarity, env: STYLE_AND_AGENCY })
      .say("今天下班好累", { judge: FLAT });
    assertEquals(on.stage, off.stage);
    assertEquals(on.label, off.label);
  }
});

// ── Game 與一般模式 ──
Deno.test("Game：她讀到的只剩一套階段，狀態機的存檔照舊；還在意時畫面一樣寫「先聊原本的話題」；新手的階段紀錄經過 Game 不會不見", async () => {
  const start = new Talk({ heat: 45, familiarity: 45 });
  await start.say("今天下班好累", { judge: GOOD });
  assertEquals(start.facts.replyStyle.stage, "personal_allowed");
  const on = start.clone().newSession("session-2", false);
  on.mode = "game";
  const off = on.clone();
  off.env = STYLE_AND_AGENCY;
  const a = await on.say("嗨 今天好嗎", { judge: GOOD });
  const b = await off.say("嗨 今天好嗎", { judge: GOOD });
  for (
    const gone of [
      "關係階段：",
      "speedInviteDirection:",
      "lastSpeedInviteDirection:",
    ]
  ) {
    assert(!a.her.includes(gone), gone);
  }
  assert(b.her.includes("關係階段："));
  assert(b.her.includes("speedInviteDirection:"));
  assert(a.her.includes("gameMode(hidden guidance)"));
  // 狀態機、分數、帳本的寫入一個位元都不動：除了關係那一列的 recent_facts，全部一樣。
  const withoutFacts = (rpc: Json[]) =>
    rpc.map((c) =>
      c.fn === "upsert_practice_relationship_thread"
        ? { fn: c.fn, params: { ...c.params, p_recent_facts: null } }
        : c
    );
  assertEquals(withoutFacts(a.rpc), withoutFacts(b.rpc));
  // 回應：沒在意時畫面跟關著一樣（Game 照分數）。
  assertEquals(a.body, b.body);
  // 新手那一階原樣留在存檔裡。
  assertEquals(a.style.stage, "personal_allowed");
  // 她起防備：畫面寫「先聊原本的話題」，她讀到「這輪不談邀約」。
  const hurt = await on.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  assertEquals(hurt.label, REPAIRING_LABEL);
  const hm = await on.say("嗯", { judge: FLAT });
  assertEquals(hm.label, REPAIRING_LABEL);
  assertEquals(hm.invite, "wary");
  assertEquals(hm.style.stage, "personal_allowed");
});

Deno.test("一般模式：開著關著整輪一個位元都不動，存檔裡帶著這一張的幾格也一樣", async () => {
  const facts = {
    ...INITIAL_FACTS(),
    inviteStopped: true,
    replyStyle: {
      version: 1,
      priorDecline: true,
      recentActs: ["answer"],
      declinedIn: heatSessionKey("session-1"),
      stage: "building_familiarity",
      repairing: true,
      heatBefore: { at: "abc", session: heatSessionKey("session-1") },
    },
  };
  for (const agency of ["true", "shadow", undefined]) {
    const env: Record<string, string> = {
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      ...(agency ? { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: agency } : {}),
    };
    const make = (extra: Record<string, string>) => {
      const t = new Talk({ mode: "standard", env: { ...env, ...extra } });
      t.thread = t.row(structuredClone(facts));
      return t;
    };
    for (const line of ["今天下班好累", INVITE]) {
      const on = await make(RESPONSE).say(line, { reply: NEVER });
      const off = await make({}).say(line, { reply: NEVER });
      assertEquals(
        [on.calls, on.body, on.rpc, on.log],
        [off.calls, off.body, off.rpc, off.log],
        `${agency} ${line}`,
      );
    }
  }
});

Deno.test("開關沒開、亂填，或「她有自己的主見」沒開：存檔裡帶著這一張的幾格，整輪也跟沒設一模一樣", async () => {
  const facts = {
    ...INITIAL_FACTS(),
    inviteStopped: true,
    replyStyle: {
      version: 1,
      priorDecline: true,
      recentActs: ["answer"],
      declinedIn: heatSessionKey("session-0"),
      stage: "building_familiarity",
      repairing: true,
      heatBefore: { at: "abc", session: heatSessionKey("session-1") },
    },
  };
  for (const mode of ["beginner", "game"] as const) {
    for (const styled of [true, false]) {
      const make = (env: Record<string, string>) => {
        const t = new Talk({
          mode,
          heat: 70,
          familiarity: 60,
          env: {
            ...(styled ? { PRACTICE_REPLY_STYLE_ENABLED: "true" } : {}),
            ...env,
          },
        });
        t.thread = t.row(structuredClone(facts));
        return t;
      };
      const agencyOn = { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true" };
      for (const line of ["今天下班好累", INVITE]) {
        const where = `${mode} ${styled} ${line}`;
        const base = await make(agencyOn).say(line, { reply: NEVER });
        for (const value of ["off", "false", "TRUE", "1", "", "test"]) {
          const r = await make({
            ...agencyOn,
            PRACTICE_HEAT_RESPONSE: value,
          }).say(line, { reply: NEVER });
          assertEquals(
            [r.calls, r.body, r.rpc, r.log],
            [base.calls, base.body, base.rpc, base.log],
            `${where} ${JSON.stringify(value)}`,
          );
        }
        // 關著的寫法照今天：「以後也不要約」原樣留著；有本輪回應方式時回覆風格重寫成原本
        // 三格，沒有時原樣帶回讀得懂的那三格。她說了什麼不看（照計畫記）。
        assertEquals(base.wrote.inviteStopped, true, where);
        assertEquals(
          Object.keys(base.style).sort(),
          ["priorDecline", "recentActs", "version"],
          where,
        );
        assertEquals(base.style.priorDecline, true, where);
        // 「她有自己的主見」沒開／只觀察：回應開關設成 true 也不生效。
        for (const agency of [undefined, "shadow", "off"]) {
          const env: Record<string, string> = agency
            ? { PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: agency }
            : {};
          const a = await make(env).say(line, { reply: NEVER });
          const b = await make({ ...env, ...RESPONSE }).say(line, {
            reply: NEVER,
          });
          assertEquals(
            [b.calls, b.body, b.rpc, b.log],
            [a.calls, a.body, a.rpc, a.log],
            `${where} agency=${agency}`,
          );
          // 這幾種照今天從零重建，那一格本來就不留。
          assertEquals("inviteStopped" in a.wrote, false, where);
        }
        // 開著：真的不一樣（不然上面是空的）。
        const on = await make({ ...agencyOn, ...RESPONSE }).say(line, {
          reply: NEVER,
        });
        assertNotEquals(on.calls, base.calls, where);
        assertNotEquals(on.wrote, base.wrote, where);
      }
    }
  }
});

Deno.test("同一則既像先保留又像她開口約（「改天再一起聊」「先聊聊 見面也可以啦」）：不解除這一場的拒絕，也不拿掉「以後也不要約」；她上一則這樣說，他接著約也不算她先約", async () => {
  for (
    const reply of [
      "改天再一起聊",
      "先聊聊 見面也可以啦",
      "再看看啦 改天一起去",
    ]
  ) {
    const t = new Talk();
    const never = await t.say(INVITE, { reply: NEVER, judge: FLAT });
    assertEquals(never.wrote.inviteStopped, true);
    const kept = await t.say("好 那聊別的", { reply, judge: GOOD });
    assertEquals(kept.wrote.inviteStopped, true, reply);
    assertEquals(kept.style.priorDecline, true, reply);
    // 下一輪他接著約：她讀到的還是「說過不要」，不是「可以答應」。
    const asks = await t.say("好啊 那禮拜六一起去吃拉麵？", {
      reply: "再看看",
      judge: FLAT,
    });
    assert(REFUSING.includes(asks.invite!), `${reply} ${asks.invite}`);
    assertEquals(asks.log.replyStyle.policyStance, "decline", reply);
    assertEquals(asks.wrote.inviteStopped, true, reply);
    // 換新的一場也還在。
    const fresh = t.clone().newSession("session-2", false);
    const first = await fresh.say("嗨", { judge: GOOD });
    assert(REFUSING.includes(first.invite!), reply);
  }
});

/** 同一個狀態、同一句話，開關關著（基準）時本輪的邀約立場。不動原本那一段對話。 */
async function baselineStance(t: Talk, text: string): Promise<string> {
  const off = await t.clone().say(text, {
    reply: "再看看啦",
    judge: FLAT,
    env: STYLE_AND_AGENCY,
  });
  return off.log.replyStyle.policyStance as string;
}

// ── 主審第 1 輪 P1：換角色時，舊角色的拒絕與防備不能帶到新角色 ──
/** 寫給新角色的 RPC 參數裡沒有任何一格是舊角色留下的；她讀到的邀約也不是「說過不要」。 */
function assertNothingCarried(
  r: Awaited<ReturnType<Talk["say"]>>,
  where: string,
  girl = OTHER_GIRL,
) {
  const write = r.rpc.filter((c: Json) =>
    c.fn === "upsert_practice_relationship_thread"
  ).at(-1)?.params;
  assert(write, `${where}：這一輪要有寫入`);
  assertEquals(write.p_profile_id, girl, where);
  const facts = write.p_recent_facts;
  assertEquals("inviteStopped" in facts, false, where);
  assertEquals(facts.replyStyle.priorDecline, false, where);
  assertEquals("declinedIn" in facts.replyStyle, false, where);
  assertEquals("repairing" in facts.replyStyle, false, where);
  assertEquals(
    "repairing" in (facts.replyStyle.heatBefore ?? {}),
    false,
    where,
  );
  assert(!REFUSING.includes(r.invite!), `${where} ${r.invite}`);
  assertNotEquals(r.label, REPAIRING_LABEL, where);
}

/** 跟 004 聊到她說「以後也不要再約我」、而且還在防備。 */
async function refusedByFirstGirl(): Promise<Talk> {
  const t = new Talk({ heat: 45, familiarity: 45 });
  await t.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  const never = await t.say(INVITE, { reply: NEVER, judge: HURT });
  assertEquals(never.wrote.inviteStopped, true);
  assertEquals(never.style.repairing, true);
  assertEquals(t.mood, "guarded");
  return t;
}
const NO_STYLE_ON = {
  PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
  ...RESPONSE,
};

Deno.test("換角色但沿用同一場、畫面上的舊對話也帶上來：舊角色說的不要與防備一格都不寫給新角色；接下來同一場繼續聊也不會補回來", async () => {
  for (const env of [ON, NO_STYLE_ON]) {
    for (const judge of [GOOD, FLAT]) {
      const t = await refusedByFirstGirl();
      t.env = env;
      // 同一場、同一份對話、同一個 visible thread，只有角色換了（那一列還是 004 的）。
      t.girl = OTHER_GIRL;
      assertEquals(t.thread!.profile_id, GIRL);
      assertEquals(t.aiCount, 2);
      const where = `${JSON.stringify(Object.keys(env))} ${judge === GOOD}`;
      const first = await t.say("嗨 今天好嗎", { judge });
      assertNothingCarried(first, `${where} 換人的那一輪`);
      // 同一則重送。
      assertNothingCarried(
        await t.say("", { resend: true, judge }),
        `${where} 重送`,
      );
      // 接下來同一場繼續聊（這時那一列已經是新角色的，舊對話還在畫面上）：照樣不算。
      const second = await t.say("今天好冷", { judge });
      assertNothingCarried(second, `${where} 下一輪`);
      // 他約她：照新角色自己的狀態判斷，不是「說過不要」。
      const asks = await t.say(INVITE, { reply: "再看看啦", judge });
      assertNothingCarried(asks, `${where} 他約`);
      if (env === ON) {
        assertNotEquals(asks.log.replyStyle.policyStance, "decline", where);
      }
    }
  }
  // 新角色自己說的不要照樣記（不是整場都不記了）。
  const t = await refusedByFirstGirl();
  t.girl = OTHER_GIRL;
  await t.say("嗨 今天好嗎", { judge: GOOD });
  const own = await t.say(INVITE, { reply: NO_MEETING, judge: FLAT });
  assertEquals(own.style.priorDecline, true);
  assertEquals("inviteStopped" in own.wrote, false);
  const after = await t.say("好 那聊妳的貓", { judge: GOOD });
  assert(REFUSING.includes(after.invite!), after.invite);
});

Deno.test("換角色、沿用同一場、沒有舊對話，只剩場次帳本裡舊角色的防備：不寫「還在意」給新角色；判定壞掉的那一輪也一樣", async () => {
  for (const env of [ON, NO_STYLE_ON]) {
    for (const judge of [GOOD, FLAT, "抱歉我不太確定"]) {
      const t = await refusedByFirstGirl();
      t.env = env;
      t.girl = OTHER_GIRL;
      t.turns = [];
      assertEquals(t.mood, "guarded");
      const where = `${JSON.stringify(Object.keys(env))} ${judge.slice(0, 12)}`;
      assertNothingCarried(
        await t.say("嗨 今天好嗎", { judge }),
        `${where} 換人的那一輪`,
      );
      // 下一輪：帳本裡的心情要是還是舊角色的（上一輪判定壞掉沒更新），也不拿來補。
      t.mood = "guarded";
      assertNothingCarried(
        await t.say("今天好冷", { judge }),
        `${where} 下一輪`,
      );
    }
  }
  // 新角色自己起防備：照樣算還在意。
  const t = await refusedByFirstGirl();
  t.girl = OTHER_GIRL;
  t.turns = [];
  await t.say("嗨 今天好嗎", { judge: GOOD });
  const hurt = await t.say("妳住哪", { reply: "住哪我不想講欸", judge: HURT });
  assertEquals(hurt.style.repairing, true);
  assertEquals(hurt.label, REPAIRING_LABEL);
  assertEquals((await t.say("嗯", { judge: FLAT })).label, REPAIRING_LABEL);
});

Deno.test("換角色＋換新的一場（有沒有舊對話都一樣）：一格都不帶；換回原本的角色、那一列還是她的時候照樣記得", async () => {
  for (const keepTranscript of [true, false]) {
    for (const env of [ON, NO_STYLE_ON]) {
      const t = (await refusedByFirstGirl()).newSession(
        "session-9",
        keepTranscript,
      );
      t.env = env;
      t.girl = OTHER_GIRL;
      const where = `${keepTranscript} ${JSON.stringify(Object.keys(env))}`;
      assertNothingCarried(
        await t.say("嗨 今天好嗎", { judge: GOOD }),
        `${where} 第一句`,
      );
      assertNothingCarried(
        await t.say(INVITE, { reply: "再看看啦", judge: FLAT }),
        `${where} 他約`,
      );
    }
  }
  // 對照：沒換人（同一位、那一列還是她的）換新的一場，「以後也不要約」照樣在。
  const same = (await refusedByFirstGirl()).newSession("session-9");
  const r = await same.say("嗨 今天好嗎", { judge: GOOD });
  assert(REFUSING.includes(r.invite!), r.invite);
  assertEquals(r.wrote.inviteStopped, true);
});

// ── 主審第 2 輪的四條路徑：狀態只來自這位角色自己的存檔與她這一輪送出去的那一則 ──
Deno.test("主審第 2 輪 (i)：004 第一則「嗨」之後說以後別約；換 001 只送「嗨」，下一輪 App 補回完整逐字稿——004 的不要不會算到 001 頭上", async () => {
  for (const env of [ON, NO_STYLE_ON]) {
    const t = new Talk({ heat: 45, familiarity: 45 });
    await t.say("嗨", { reply: "嗨", judge: FLAT });
    const never = await t.say(INVITE, { reply: NEVER, judge: HURT });
    assertEquals(never.wrote.inviteStopped, true);
    const old = [...t.turns];
    t.env = env;
    t.girl = OTHER_GIRL;
    // 這一輪 App 只帶了「嗨」一則：跟 004 那一場的第一則是同一句話。
    t.turns = [];
    const where = JSON.stringify(Object.keys(env));
    const first = await t.say("嗨", { reply: "嗨嗨", judge: FLAT });
    assertNothingCarried(first, `${where} 只送嗨`);
    // 下一輪完整逐字稿回來了（前面是 004 說的那幾則）。
    t.turns = [...old, ...t.turns];
    const second = await t.say("今天好冷", { judge: FLAT });
    assertNothingCarried(second, `${where} 補回逐字稿`);
    const asks = await t.say(INVITE, { reply: "再看看啦", judge: FLAT });
    assertNothingCarried(asks, `${where} 他約`);
    // 邀約立場跟關著（基準）一樣。
    if (env === ON) {
      const base = await baselineStance(t, INVITE);
      assertEquals(asks.log.replyStyle.policyStance, base, where);
    }
  }
});

Deno.test("主審第 2 輪 (ii)：換人之後開關關一輪再打開——004 的不要與防備不會回來", async () => {
  const t = await refusedByFirstGirl();
  t.girl = OTHER_GIRL;
  assertNothingCarried(
    await t.say("嗨 今天好嗎", { judge: FLAT }),
    "換人的那一輪",
  );
  // 關一輪：照今天的寫法寫（回覆風格只留原本三格）。
  const off = await t.say("今天好冷", { judge: FLAT, env: STYLE_AND_AGENCY });
  assertEquals(Object.keys(off.style).sort(), [
    "priorDecline",
    "recentActs",
    "version",
  ]);
  assertEquals(off.style.priorDecline, false);
  assertEquals("inviteStopped" in off.wrote, false);
  // 再打開：畫面上 004 的那幾則還在，照樣不算。
  assertNothingCarried(
    await t.say("我剛吃飽", { judge: FLAT }),
    "再打開的那一輪",
  );
  const asks = await t.say(INVITE, { reply: "再看看啦", judge: FLAT });
  assertNothingCarried(asks, "再打開之後他約");
  assertEquals(
    asks.log.replyStyle.policyStance,
    await baselineStance(t, INVITE),
  );
  // 換人的那一輪就是關著的也一樣。
  const u = await refusedByFirstGirl();
  u.girl = OTHER_GIRL;
  await u.say("嗨 今天好嗎", { judge: FLAT, env: STYLE_AND_AGENCY });
  assertNothingCarried(await u.say("今天好冷", { judge: FLAT }), "關著換人");
  assertNothingCarried(
    await u.say(INVITE, { reply: "再看看啦", judge: FLAT }),
    "關著換人之後他約",
  );
});

Deno.test("主審第 2 輪 (iii)：只剩 004 留下的防備；換 001 的那一輪判定壞掉，下一場判定正常、她心情普通——不寫「還在意」給 001", async () => {
  for (
    const judge of [
      JUDGE(),
      FLAT,
      // 判定對她的心情沒把握：回傳的心情沿用讀回來的防備，照樣不拿來開始「還在意」。
      JUDGE({ connection: "neutral", moodConfidence: 0.3 }),
    ]
  ) {
    const t = await refusedByFirstGirl();
    t.girl = OTHER_GIRL;
    t.turns = [];
    assertEquals(t.mood, "guarded");
    const broken = await t.say("嗨 今天好嗎", { judge: "抱歉我不太確定" });
    const where = judge.slice(0, 60);
    // 判定壞掉的那一輪要是有寫，也沒有 004 的東西。
    if (broken.wrote) assertNothingCarried(broken, `${where} 判定壞掉`);
    // 下一場：帳本重新算，那一列留著的心情不管是什麼都一樣。
    t.newSession("session-2", false);
    if (t.thread) t.thread = { ...t.thread, partner_mood: "guarded" };
    const next = await t.say("今天下班好累", { judge });
    assertNothingCarried(next, `${where} 下一場`);
    assertEquals(next.log.replyStyle.heatRepairing, false, where);
    assertNothingCarried(
      await t.say("我剛吃飽", { judge }),
      `${where} 下一場第二句`,
    );
  }
});

Deno.test("主審第 2 輪 (iv)：004 上一句主動約吃拉麵；換 001 後他接著約——001 不會被當成自己先約他，邀約立場跟基準一樣先不答應", async () => {
  const SHE_ASKS = "那禮拜六一起去吃拉麵？";
  const HE_FOLLOWS = "好啊 那禮拜六一起去吃拉麵";
  for (const mode of ["beginner", "game"] as const) {
    const t = new Talk({ mode, heat: 45, familiarity: 45 });
    await t.say("最近好想吃拉麵", { reply: SHE_ASKS, judge: GOOD });
    // 對照：沒換人，他接著約，她讀到的是可以答應那一句。
    const same = await t.clone().say(HE_FOLLOWS, { judge: GOOD });
    assertEquals(same.invite, "concrete", mode);
    assertEquals(same.log.replyStyle.policyStance, "open", mode);
    // 換人：她的上一則是 004 說的。（Game 只有 SR 角色能玩，換成另一位 SR。）
    t.girl = mode === "game" ? OTHER_SR_GIRL : OTHER_GIRL;
    // 對照組：一模一樣，只是 004 上一句沒有約他。兩邊的邀約立場要相同（她的上一則不算數）。
    const plain = new Talk({ mode, heat: 45, familiarity: 45 });
    await plain.say("最近好想吃拉麵", { judge: GOOD });
    plain.girl = t.girl;
    const control = await plain.say(HE_FOLLOWS, {
      reply: "再看看啦",
      judge: FLAT,
    });
    // 新手：跟開關關著（基準）一樣是先不答應。Game 開著時邀約本來就改看熟不熟，不拿關著比。
    if (mode === "beginner") {
      assertEquals(await baselineStance(t, HE_FOLLOWS), "hold");
      assertEquals(control.log.replyStyle.policyStance, "hold");
    }
    const r = await t.say(HE_FOLLOWS, { reply: "再看看啦", judge: FLAT });
    assertNothingCarried(r, `${mode} 換人後他接著約`, t.girl);
    assertEquals(
      r.log.replyStyle.policyStance,
      control.log.replyStyle.policyStance,
      mode,
    );
    assertNotEquals(r.log.replyStyle.policyStance, "open", mode);
    assertEquals(r.invite, control.invite, mode);
    assert(
      r.invite !== "concrete" && r.invite !== "her_turn",
      `${mode} ${r.invite}`,
    );
    // 同一則重送也一樣（那一列這時已經是 001 的，但這一則開始以前的樣子記著）。
    const again = await t.say("", {
      resend: true,
      reply: "再看看啦",
      judge: FLAT,
    });
    assertNothingCarried(again, `${mode} 重送`, t.girl);
  }
});
