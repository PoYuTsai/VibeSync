// PRACTICE_SELF_CONSISTENCY 第 1 刀（2026-12-30 Nora 真機）：她剛問過就不硬塞問題、
// 這場她自己問過他的事就不再塞、真的要塞時換成好回答的日常題目。
//
// 真機那一段：她問「你自己做什麼的」（沒有問號），他答「包工頭 系統櫃」，下一句
// 她被硬塞「他那天怎麼會出現在你工作的地方」，自己補出「我們公司」，再把這個詞
// 賴給他。這裡用同一段逐字稿重組 planner 的決定，不叫模型。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { ACQUAINTANCE_ORIGINS } from "./acquaintance_origin.ts";
import { partnerAskedAboutUser } from "./conversation_agency.ts";
import {
  chatBody,
  ledger,
  makeFake,
  makeRequest,
} from "./handler_test_fake.ts";
import { GIRL_PROFILES, workplaceFor } from "./practice_persona.ts";
import { STYLE_BY_PROFILE_ID } from "./reply_style.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";
import {
  classifySituation,
  computeAgencyDecision,
  detectTurnSignals,
  planTurnResponse,
  type PolicyEvidence,
  policyStanceFor,
  renderTurnPlan,
} from "./turn_response_plan.ts";
import type { PracticeTurn } from "./validate.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });

const OLD_FOCUS = "他那天怎麼會出現在你工作的地方";
const NEW_FOCUS = "他工作平常都在忙什麼";

/** 2026-12-30 真機截圖，到她被硬塞問題的那一輪（第 4 輪）為止。 */
const NORA_TURNS: PracticeTurn[] = [
  u("嗨嗨"),
  a("嗨"),
  u("最近生意好嗎"),
  a("還行，就是稿子一直改\n你問這個是打算介紹案子給我？"),
  u("哈哈 想啊 但我也生意不好"),
  a("那我介紹也沒用\n你自己做什麼的"),
  u("包工頭 系統櫃"),
];

const evidence: PolicyEvidence = {
  practiceMode: "beginner",
  difficulty: "normal",
  partnerMood: null,
  inviteStage: null,
  gameRepairPriority: false,
  gameRealityFlagCount: 0,
  gameInviteDirection: null,
  gameGreasy: false,
  hasMemorySummary: false,
  priorDecline: false,
  userOverEscalated: false,
  recentActs: [],
};

function agencyFor(turns: PracticeTurn[]) {
  const signals = detectTurnSignals(turns);
  const situation = classifySituation(
    signals,
    policyStanceFor(signals, evidence),
  );
  return computeAgencyDecision({
    turns,
    situation,
    agencyMode: "on",
    difficulty: evidence.difficulty,
  });
}

const rare = Object.values(STYLE_BY_PROFILE_ID).find((s) =>
  s.turnTaking.questionHabit === "rare"
)!;

function planFor(
  turns: PracticeTurn[],
  over: { selfConsistency?: boolean; askedAboutUser?: boolean; focus?: string },
) {
  const agency = agencyFor(turns);
  const plan = planTurnResponse({
    turns,
    style: rare,
    evidence,
    seedKey: "nora-2026-12-30",
    agency,
    askUserFocus: over.focus ?? OLD_FOCUS,
    askedAboutUser: over.askedAboutUser ?? false,
    ...(over.selfConsistency ? { selfConsistency: true } : {}),
  });
  return { plan, rendered: renderTurnPlan(plan, rare, agency) };
}

Deno.test("真機重放：開關關著，第 4 輪照今天硬塞那一題（這就是截圖裡出錯的起點）", () => {
  const { plan, rendered } = planFor(NORA_TURNS, {});
  assertEquals(plan.askUserFocus, OLD_FOCUS);
  assert(rendered.includes(`這輪問他一件事：${OLD_FOCUS}，一句就好。`));
});

Deno.test("真機重放：開關開著，她上一則已經在問（沒有問號也算），第 4 輪不塞", () => {
  const { plan, rendered } = planFor(NORA_TURNS, {
    selfConsistency: true,
    focus: NEW_FOCUS,
  });
  assertEquals(plan.askUserFocus, undefined);
  assert(!rendered.includes("這輪問他一件事"));
});

Deno.test("真機重放：她第 2 輪那句「你問這個是打算介紹案子給我？」就算問過他，整場不再塞", () => {
  assert(partnerAskedAboutUser(NORA_TURNS[3].text, false));
  // 後面某一輪她上一則沒在問（「辛苦了」）：狀態沒黏住就會塞，黏住了才不塞。
  // 兩邊都斷言，這條測試才不會因為別的原因剛好不塞而空過（主審第 1 輪 P2）。
  const later: PracticeTurn[] = [
    ...NORA_TURNS,
    a("辛苦了"),
    u("我明天還要趕工"),
  ];
  const at = (askedAboutUser: boolean) =>
    planFor(later, { selfConsistency: true, askedAboutUser, focus: NEW_FOCUS })
      .plan.askUserFocus;
  assertEquals(at(false), NEW_FOCUS);
  assertEquals(at(true), undefined);
});

// 主審第 1 輪 P2 的反例：她問的那句沒有「你」字，狀態原本不會黏住，開關開著反而
// 晚一輪補塞。每一輪都把上一輪該寫進狀態的值帶到下一輪。
const NO_YOU_TURNS: PracticeTurn[] = [
  u("我今天剛收工"),
  a("做什麼的"),
  u("我做系統櫃的"),
];

Deno.test("她問「做什麼的」（沒有你字）：開著這一輪讓掉、並記成問過他，下一輪不會補塞；關著照今天第 2 輪就塞", () => {
  assertEquals(partnerAskedAboutUser("做什麼的", false), false);
  const off = planFor(NO_YOU_TURNS, {});
  assertEquals(off.plan.askUserFocus, OLD_FOCUS);
  assertEquals("askSkippedForHerQuestion" in off.plan, false);

  const on = planFor(NO_YOU_TURNS, { selfConsistency: true, focus: NEW_FOCUS });
  assertEquals(on.plan.askUserFocus, undefined);
  assertEquals(on.plan.askSkippedForHerQuestion, true);

  const third: PracticeTurn[] = [
    ...NO_YOU_TURNS,
    a("辛苦了"),
    u("我明天還要趕工"),
  ];
  const next = (askedAboutUser: boolean) =>
    planFor(third, { selfConsistency: true, askedAboutUser, focus: NEW_FOCUS })
      .plan;
  // 狀態有寫進去（handler 的測試在下面）：不塞。沒寫進去就會塞——這就是那個反例。
  assertEquals(next(true).askUserFocus, undefined);
  assertEquals(next(false).askUserFocus, NEW_FOCUS);
  // 本來就不會塞的輪次不算「讓掉」：已經問過他、或她上一則沒在問。
  assertEquals("askSkippedForHerQuestion" in next(true), false);
  assertEquals("askSkippedForHerQuestion" in next(false), false);
});

Deno.test("她整場都沒問過他、上一則也不是問句：開關開著照樣塞一題，句型一個字不動，只換題目", () => {
  const turns = [
    u("嗨嗨 終於有空跟妳聊"),
    a("嗨 我也剛忙完"),
    u("今天超熱的 我剛下班"),
  ];
  const off = planFor(turns, {});
  const on = planFor(turns, { selfConsistency: true, focus: NEW_FOCUS });
  assertEquals(off.plan.askUserFocus, OLD_FOCUS);
  assertEquals(on.plan.askUserFocus, NEW_FOCUS);
  assert(on.rendered.includes(`這輪問他一件事：${NEW_FOCUS}，一句就好。`));
  // 除了題目，這一輪的計畫跟開關關著時完全一樣。
  assertEquals(
    on.rendered.replace(NEW_FOCUS, OLD_FOCUS),
    off.rendered,
  );
});

Deno.test("沒傳開關時，她上一則有沒有在問都不影響 plan（跟接線前逐字相同）", () => {
  for (const turns of [NORA_TURNS, NORA_TURNS.slice(0, 5)]) {
    const agency = agencyFor(turns);
    const base = {
      turns,
      style: rare,
      evidence,
      seedKey: "nora-2026-12-30",
      agency,
      askUserFocus: OLD_FOCUS,
    } as const;
    assertEquals(
      planTurnResponse({ ...base, selfConsistency: false }),
      planTurnResponse(base),
    );
  }
});

Deno.test("partnerAskedAboutUser：同一個泡泡裡是問句又有你／妳才算；agency 介入的那一輪不算", () => {
  for (
    const text of [
      "你自己做什麼的",
      "還行，就是稿子一直改\n你問這個是打算介紹案子給我？",
      "妳呢？",
      "你吃飽了嗎",
    ]
  ) {
    assert(partnerAskedAboutUser(text, false), text);
    assert(!partnerAskedAboutUser(text, true), `agency 介入：${text}`);
  }
  for (
    const text of [
      "嗨",
      "系統櫃老闆喔",
      "我今天也好累",
      // 問句和「你」不在同一個泡泡：不算問到他的事。
      "你說的那間我知道\n真的假的？",
      "",
    ]
  ) {
    assert(!partnerAskedAboutUser(text, false), text);
  }
});

Deno.test("十種認識方式都有新題目：60 字內、跟舊題目不同、不問認識那天也不叫她講自己的場所", () => {
  assertEquals(ACQUAINTANCE_ORIGINS.length, 10);
  const seen = new Set<string>();
  for (const origin of ACQUAINTANCE_ORIGINS) {
    const focus = origin.askFocus;
    assert(focus.trim().length > 0 && focus.length <= 60, origin.id);
    assert(focus !== origin.curiosityFocus, origin.id);
    assert(!seen.has(focus), `重複：${focus}`);
    seen.add(focus);
    assert(focus.startsWith("他") || focus.includes("，他"), origin.id);
    assert(!/那天|那趟|那堂|你工作|你自介|看到你/u.test(focus), origin.id);
    // 只能是一個問題。
    assert(!/[、；]|還有|以及/u.test(focus), origin.id);
  }
  assertEquals(
    ACQUAINTANCE_ORIGINS.find((o) => o.id === "work_encounter")!.askFocus,
    NEW_FOCUS,
  );
});

// ── handler：這場她自己問過他的事 → 寫進 thread 狀態 ───────────────────────
const CLASSIFIER_JSON =
  `{"connection":"caught","impact":"medium","testHandling":"none","boundary":"safe","hintAlignment":"none"}`;
/** 他在問她：planner 這一輪不會強制她問他，「問過他了」只可能來自她自己那一則。 */
const HE_ASKS_TURNS = [
  { role: "user", text: "嗨嗨" },
  { role: "ai", text: "嗨" },
  { role: "user", text: "妳今天忙嗎" },
];
const SHARE_TURNS = [
  { role: "user", text: "嗨嗨 終於有空跟妳聊" },
  { role: "ai", text: "嗨 我也剛忙完" },
  { role: "user", text: "今天超熱的 我剛下班" },
];

async function runChat(opts: {
  flag?: string;
  agency?: string;
  reply: string;
  user?: { id: string; email?: string | null };
  turns?: Array<{ role: string; text: string }>;
}) {
  const fake = makeFake({
    ledger: ledger({ practice_mode: "beginner" }),
    ...(opts.user ? { user: opts.user } : {}),
    deepSeekReplies: [opts.reply, CLASSIFIER_JSON],
    env: {
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: opts.agency ?? "true",
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      ...(opts.flag === undefined
        ? {}
        : { PRACTICE_SELF_CONSISTENCY: opts.flag }),
    },
  });
  const lines: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const capture = (...args: unknown[]) => {
    lines.push(
      args.map((x) => typeof x === "string" ? x : String(x)).join(" "),
    );
  };
  let response: Response;
  try {
    console.log = capture;
    console.warn = capture;
    response = await fake.handler(
      makeRequest(chatBody({
        practiceMode: "beginner",
        turns: opts.turns ?? SHARE_TURNS,
      })),
    );
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  assertEquals(response.status, 200);
  const writes = fake.state.rpcCalls.filter((c) =>
    c.fn === "upsert_practice_relationship_thread"
  );
  assertEquals(writes.length, 1);
  const agencyState = (writes[0].params.p_recent_facts as Record<
    string,
    Record<string, unknown>
  >).conversationAgency;
  const succeeded = JSON.parse(
    lines.find((l) => l.includes('"event":"practice_chat_succeeded"'))!,
  ) as Record<string, unknown>;
  const chatPrompt = JSON.stringify(fake.state.deepSeekCalls[0].messages);
  return { agencyState, succeeded, chatPrompt };
}

Deno.test("handler：開關開著，她這一則自己問到他的事 → thread 狀態記下「這場問過他了」", async () => {
  const on = await runChat({
    flag: "true",
    reply: "還好啊\n你做什麼的",
    turns: HE_ASKS_TURNS,
  });
  assertEquals(on.agencyState.askedAboutUser, true);
  assertEquals(on.succeeded.selfConsistency, true);
  // 她沒問他：不記。
  const noAsk = await runChat({
    flag: "true",
    reply: "還好啊 剛忙完",
    turns: HE_ASKS_TURNS,
  });
  assertEquals(noAsk.agencyState.askedAboutUser, undefined);
});

Deno.test("handler：開關關著／亂填，她問了也不記，telemetry 也沒有這個 key", async () => {
  for (const flag of [undefined, "off", "亂填"]) {
    const r = await runChat({
      flag,
      reply: "還好啊\n你做什麼的",
      turns: HE_ASKS_TURNS,
    });
    assertEquals(r.agencyState.askedAboutUser, undefined, String(flag));
    assertEquals("selfConsistency" in r.succeeded, false, String(flag));
  }
});

Deno.test("handler：開關填 test，只有測試帳號生效", async () => {
  const normal = await runChat({
    flag: "test",
    reply: "還好啊\n你做什麼的",
    turns: HE_ASKS_TURNS,
  });
  assertEquals(normal.agencyState.askedAboutUser, undefined);
  assert(TEST_EMAILS.length > 0);
  const tester = await runChat({
    flag: "test",
    reply: "還好啊\n你做什麼的",
    user: { id: "user-test", email: TEST_EMAILS[0] },
    turns: HE_ASKS_TURNS,
  });
  assertEquals(tester.agencyState.askedAboutUser, true);
});

Deno.test("handler：送給模型的指令——開關關著塞舊題目，開著換新題目；她上一則在問時開著就不塞", async () => {
  const focusIn = (prompt: string) =>
    /這輪問他一件事：([^，]+)，一句就好。/u.exec(prompt)?.[1] ?? null;
  const oldFocuses = new Set(ACQUAINTANCE_ORIGINS.map((o) => o.curiosityFocus));
  const newFocuses = new Set(ACQUAINTANCE_ORIGINS.map((o) => o.askFocus));
  const off = await runChat({ reply: "辛苦了" });
  const on = await runChat({ flag: "true", reply: "辛苦了" });
  const offFocus = focusIn(off.chatPrompt);
  const onFocus = focusIn(on.chatPrompt);
  assert(offFocus !== null && oldFocuses.has(offFocus), String(offFocus));
  assert(onFocus !== null && newFocuses.has(onFocus), String(onFocus));
  // 除了題目那幾個字、和第 2 刀平常就在的三小處（總則多一句、她工作的地方一句、身份
  // 那一行少掉跟鐵則重複的半句），兩份指令逐字相同。
  const girl = GIRL_PROFILES.find((g) =>
    on.chatPrompt.includes(`${g.professionPrompt}你${workplaceFor(g)}。`)
  )!;
  const identityRepeat = "：被問到或情境自然才補，要具體，興趣不必剛好跟他一樣";
  assert(off.chatPrompt.includes(identityRepeat));
  assertEquals(
    on.chatPrompt
      .replace(onFocus, offFocus)
      .replace("自己講過的都算自己講的，講錯的也算。", "")
      .replace(
        `${girl.professionPrompt}你${workplaceFor(girl)}。`,
        girl.professionPrompt,
      )
      .replace(
        "補自己的細節照鐵則的摩擦原則。",
        `補自己的細節照鐵則的摩擦原則${identityRepeat}。`,
      ),
    off.chatPrompt,
  );

  // 她上一則沒有問號、但確實在問他：關著照塞，開著不塞。
  const asked = [
    { role: "user", text: "嗨嗨 終於有空跟妳聊" },
    { role: "ai", text: "嗨 你自己做什麼的" },
    { role: "user", text: "我做系統櫃的 今天剛收工" },
  ];
  const askedOff = await runChat({ reply: "辛苦了", turns: asked });
  const askedOn = await runChat({
    flag: "true",
    reply: "辛苦了",
    turns: asked,
  });
  assert(focusIn(askedOff.chatPrompt) !== null);
  assertEquals(focusIn(askedOn.chatPrompt), null);
});

Deno.test("handler：因為她剛問過而讓掉強制的那一輪，thread 狀態也記成問過他（她這一則沒問、問句也沒有你字）", async () => {
  const turns = [
    { role: "user", text: "我今天剛收工" },
    { role: "ai", text: "做什麼的" },
    { role: "user", text: "我做系統櫃的" },
  ];
  const focusIn = (prompt: string) => prompt.includes("這輪問他一件事：");
  const on = await runChat({ flag: "true", reply: "辛苦了", turns });
  assertEquals(focusIn(on.chatPrompt), false);
  assertEquals(on.agencyState.askedAboutUser, true);
  // 關著：這一輪照今天硬塞，狀態也照今天記。
  const off = await runChat({ reply: "辛苦了", turns });
  assertEquals(focusIn(off.chatPrompt), true);
  assertEquals(off.agencyState.askedAboutUser, true);
  // 開關填 test、一般帳號：跟關著一樣。
  const normal = await runChat({ flag: "test", reply: "辛苦了", turns });
  assertEquals(focusIn(normal.chatPrompt), true);
});
