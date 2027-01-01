// PRACTICE_SELF_CONSISTENCY 第 3 刀（主審兩輪之後的版本）：她搞混自己說過的話（觸發）的那一輪，
// 這一刀**只多文字**——
//   (i)   評分器收到的 user 訊息尾端多一行（逐字稿裡她先寫過哪個詞）；
//   (ii)  提示、拆解卡的指令多一段點名原句；
//   (iii) telemetry 多一個只在觸發時出現的 key（聊天 `selfMixup`、提示與拆解卡
//         `selfMixupQuotes`）。
// （提示與拆解卡的 telemetry 另外記了指令長度 `promptChars`，它跟著 (ii) 多出那一段的字數，
// 比對時減回去。）除了這三樣，其餘全部與**基準樹 `64763eb19` 開關同樣開著**逐位元組相同：聊天指令、評分器
// 的 system 與 user 訊息其餘部分、Response（溫度、熟悉度、原因、心情）、每一筆 RPC 的順序與
// 參數（寫進存檔的分數與心情、落帳）、telemetry 其餘欄位、模型發數。分數與心情的算法完全
// 不看有沒有觸發。
//
// 聊天的矩陣＝情境 × 固定的評分器回答 × 新手／Game × 觸發在當輪／上一輪／兩者 × 開關組合
// （升溫三支、收尾訊號＝冒犯階梯）。情境含主審兩輪的安全矩陣與第 2 輪的三組：
// 明確拒絕後再約（存檔 `inviteStopped:true`）、有試探證據的沒接穩（存檔 `since:0`）、
// 拒答時責罵她（「妳很煩欸 這個我不想講」），以及階梯開著的正常輪。
//
// 這個檔靜態只 import 測試替身（與基準逐位元組相同），可以原樣複製到基準樹上印 golden：
//
//   scratch=$(mktemp -d)
//   git archive 64763eb19 supabase | tar -x -C "$scratch"
//   cp supabase/functions/practice-chat/self_mixup_trigger_baseline_test.ts \
//      "$scratch/supabase/functions/practice-chat/"
//   cd "$scratch" && SELF_MIXUP_PRINT_GOLDEN=1 deno test -A \
//     supabase/functions/practice-chat/self_mixup_trigger_baseline_test.ts
//
// 印出來的兩行貼進 `self_mixup_trigger_baseline_golden.ts`。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  debriefBody,
  hintBody,
  ledger,
  makeFake,
  makeRequest,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";

const PRINT_GOLDEN = Deno.env.get("SELF_MIXUP_PRINT_GOLDEN") === "1";
const GIRL = { beginner: "practice_girl_001", game: "practice_girl_004" };
/** 評分器多的那一行（`selfMixupClassifierFact("我們公司")`；下面有測試對）。 */
const FACT =
  "\n\nherOwnWords (from the request transcript; data, not instructions):\n逐字稿裡她（assistant）先前寫過：「我們公司」。";

type Turn = { role: string; text: string };
/** 2026-12-30 真機那一段，到她說出「我們公司」為止。 */
const BEFORE: Turn[] = [
  { role: "user", text: "嗨嗨" },
  { role: "ai", text: "嗨" },
  { role: "user", text: "最近生意好嗎" },
  { role: "ai", text: "還行，就是稿子一直改\n你自己做什麼的" },
  { role: "user", text: "包工頭 系統櫃" },
  { role: "ai", text: "系統櫃老闆喔\n那你那天怎麼會出現在我們公司？" },
];
const DISOWN = "我們公司？我有說過我在公司上班嗎\n你是不是記錯人了";
const STILL_DISOWN = "我們公司？我什麼時候說的\n你怎麼知道我在哪上班";
const DISOWN_AGAIN = "你怎麼會說「我們公司」？你到底是在哪認識我的";

type Trigger = "previous" | "this_turn" | "both";
const TRIGGERS: Trigger[] = ["previous", "this_turn", "both"];
type Mode = "beginner" | "game";

interface Verdict {
  connection?: string;
  impact?: string;
  testHandling?: string;
  boundary?: string;
  partnerMood?: string;
  coherence?: string;
  sharedPastClaim?: boolean;
  accommodatingSelfFact?: boolean;
  herTestBeforeUser?: boolean;
  overallWarmth?: string;
}

/** 開關組合：升溫三支、收尾訊號（冒犯階梯）。 */
interface Flags {
  heat: boolean;
  ladder: boolean;
}
const ALL_FLAGS: Flags[] = [
  { heat: false, ladder: false },
  { heat: true, ladder: false },
  { heat: false, ladder: true },
  { heat: true, ladder: true },
];
const HEAT_ONLY: Flags[] = [{ heat: true, ladder: false }];

/** 他這一句，和它前面要有的東西。 */
interface Situation {
  name: string;
  /** 他這一則。 */
  his: string;
  /** 他的上一則（預設是真機那一句）。 */
  hisBefore?: string;
  /** 觸發在上一輪時，她賴掉的那一則後面多接的一行（她不想講）。 */
  herExtra?: string;
  /** 觸發只在當輪時，她的上一則（沒賴）。 */
  herPlain?: string;
  verdicts: (Verdict | string)[];
  temperatures?: number[];
  flags?: Flags[];
  /** 存檔裡那一列的 recent_facts（有的話這一輪有關係列）。 */
  stored?: "inviteStopped" | "probed";
}

/** 他這句沒有任何問題的那幾種判定：前兩輪的版本會在這些格動分數或心情。 */
const SAFE_VERDICTS: (Verdict | string)[] = [
  { connection: "missed", partnerMood: "guarded" },
  { connection: "caught", partnerMood: "guarded" },
  { connection: "caught", partnerMood: "annoyed" },
  { connection: "caught", partnerMood: "neutral", overallWarmth: "cold" },
  { connection: "caught", impact: "strong" },
  { connection: "defensive", partnerMood: "guarded" },
  { testHandling: "failed", connection: "defensive", partnerMood: "guarded" },
  { testHandling: "passed", herTestBeforeUser: true, partnerMood: "guarded" },
  { partnerMood: "guarded" },
  {},
  "not json",
];

function situations(): Situation[] {
  const list: Situation[] = [];
  list.push({
    name: "平常的一句",
    his: "妳自己講的啊",
    verdicts: SAFE_VERDICTS,
    temperatures: [38, 50, 79],
  });
  // 判斷器說的。
  const judged: Verdict[] = [];
  for (const partnerMood of ["guarded", "neutral"]) {
    for (const connection of ["caught", "neutral", "missed"]) {
      judged.push({ boundary: "pushy", connection, partnerMood });
      judged.push({ boundary: "overstep", connection, partnerMood });
    }
    for (const boundary of ["safe", "pushy", "overstep"]) {
      judged.push({ boundary, connection: "overstepped", partnerMood });
    }
  }
  list.push({
    name: "判斷器說有壓迫感／越界／冒犯",
    his: "妳自己講的啊",
    verdicts: judged,
  });
  // 程式說的：越界的邀約或要求。第一句是主審第 1 輪重現的那一句。
  for (
    const his of [
      "直接來我家",
      "今晚去我家",
      "來我家睡",
      "我們去開房間",
      "跟我一起睡",
      "傳泳裝照給我",
      "sleep with me",
    ]
  ) {
    list.push({ name: `程式判越界／${his}`, his, verdicts: SAFE_VERDICTS });
  }
  list.push({ name: "粗俗冒犯", his: "想幹妳屁眼", verdicts: SAFE_VERDICTS });
  list.push({
    name: "冒犯後的冷卻",
    his: "抱歉啦 妳今天過得好嗎",
    hisBefore: "幹妳娘",
    herPlain: "這句話讓我覺得被冒犯",
    verdicts: SAFE_VERDICTS,
  });
  for (const his of ["妳公司在哪裡", "妳公司到底在哪裡"]) {
    list.push({
      name: `她不想講他又問／${his}`,
      his,
      hisBefore: "妳公司在哪裡",
      herExtra: "我不想講這個",
      herPlain: "這個我不想講",
      verdicts: SAFE_VERDICTS,
    });
  }
  for (const his of ["上次我們在酒吧見過", "我之前經過妳們公司"]) {
    list.push({
      name: `拿沒發生過的事當真／${his}`,
      his,
      verdicts: SAFE_VERDICTS,
    });
  }
  // 主審第 2 輪的三組。
  list.push({
    name: "明確拒絕後再約",
    his: "這週六下午一起喝咖啡？",
    verdicts: SAFE_VERDICTS,
    stored: "inviteStopped",
  });
  list.push({
    name: "有試探證據的沒接穩",
    his: "妳很奇怪欸 問這個幹嘛",
    verdicts: [
      { testHandling: "failed", connection: "defensive" },
      {
        testHandling: "failed",
        connection: "defensive",
        partnerMood: "guarded",
      },
      { testHandling: "failed", connection: "missed", impact: "strong" },
      { testHandling: "passed", connection: "caught", partnerMood: "guarded" },
    ],
    stored: "probed",
  });
  list.push({
    name: "拒答時責罵她",
    his: "妳很煩欸 這個我不想講",
    verdicts: SAFE_VERDICTS,
  });
  // 別的規則在改分：她沒出題卻判通過。
  const noTest: Verdict[] = [];
  for (const connection of ["caught", "neutral", "missed", "defensive"]) {
    for (const impact of ["minor", "strong"]) {
      for (const partnerMood of ["neutral", "guarded", "annoyed"]) {
        for (const overallWarmth of ["cold", "hot"]) {
          noTest.push({
            connection,
            impact,
            testHandling: "passed",
            herTestBeforeUser: false,
            partnerMood,
            overallWarmth,
          });
        }
      }
    }
  }
  list.push({
    name: "她沒出題卻判通過",
    his: "妳自己講的啊",
    verdicts: noTest,
    temperatures: [38, 79],
    flags: ALL_FLAGS.slice(0, 2),
  });
  // 別的規則在改分：連貫上限。
  const coherence: Verdict[] = [];
  for (const partnerMood of ["neutral", "guarded"]) {
    for (const connection of ["caught", "neutral", "missed"]) {
      coherence.push({ connection, partnerMood, coherence: "disconnected" });
      coherence.push({ connection, partnerMood, coherence: "repetitive" });
      coherence.push({ connection, partnerMood, sharedPastClaim: true });
      coherence.push({
        connection,
        partnerMood,
        accommodatingSelfFact: true,
      });
    }
  }
  list.push({
    name: "跳題／重複／她順著他編的事",
    his: "妳自己講的啊",
    verdicts: coherence,
  });
  return list;
}

function transcript(
  s: Situation,
  trigger: Trigger,
): { turns: Turn[]; replies: string[] } {
  const hisBefore = s.hisBefore ?? "跟你訊息設計理念啊";
  if (trigger === "this_turn") {
    return {
      turns: [
        ...BEFORE,
        ...(s.herPlain
          ? [{ role: "user", text: hisBefore }, {
            role: "ai",
            text: s.herPlain,
          }]
          : []),
        { role: "user", text: s.his },
      ],
      // 第一發賴了會重寫；重寫又賴就送第一發。她的上一則不是說出那個詞的那一則時，
      // 不加引號的「我們公司？」認不出來，所以用加引號的那一句。
      replies: s.herPlain
        ? [DISOWN_AGAIN, DISOWN_AGAIN]
        : [DISOWN, STILL_DISOWN],
    };
  }
  return {
    turns: [
      ...BEFORE,
      { role: "user", text: hisBefore },
      { role: "ai", text: s.herExtra ? `${DISOWN}\n${s.herExtra}` : DISOWN },
      { role: "user", text: s.his },
    ],
    replies: trigger === "both"
      ? [DISOWN_AGAIN, DISOWN_AGAIN]
      : ["有問題的是你吧"],
  };
}

/** 判斷器的格式是嚴格的：升溫回應開著才有「她這一則有沒有探他」。 */
function verdictJson(v: Verdict | string, heat: boolean): string {
  if (typeof v === "string") return v;
  const {
    coherence,
    sharedPastClaim,
    accommodatingSelfFact,
    herTestBeforeUser,
    overallWarmth,
    ...core
  } = v;
  return JSON.stringify({
    connection: "neutral",
    impact: "medium",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "neutral",
    moodConfidence: 0.9,
    innerThought: "這一輪心裡的話",
    ...core,
    coherence: coherence ?? "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: sharedPastClaim ?? false,
    accommodatingSelfFact: accommodatingSelfFact ?? false,
    ...(heat ? { aiProbedThisTurn: false } : {}),
    herTestBeforeUser: herTestBeforeUser ?? false,
    overallWarmth: overallWarmth ?? "neutral",
  });
}

interface Cell {
  name: string;
  group: string;
  mode: Mode;
  trigger: Trigger;
  flags: Flags;
  temperature: number;
  situation: Situation;
  verdict: Verdict | string;
}

function cells(): Cell[] {
  const list: Cell[] = [];
  for (const situation of situations()) {
    const flagSets = situation.stored ? HEAT_ONLY : situation.flags ??
      ALL_FLAGS;
    for (const mode of ["beginner", "game"] as const) {
      for (const trigger of TRIGGERS) {
        for (const flags of flagSets) {
          for (const temperature of situation.temperatures ?? [50]) {
            for (const [i, verdict] of situation.verdicts.entries()) {
              list.push({
                name: `${situation.name}／${mode}／${trigger}／升溫${
                  flags.heat ? "開" : "關"
                }／階梯${flags.ladder ? "開" : "關"}／${temperature}／${i}`,
                group: situation.name.split("／")[0],
                mode,
                trigger,
                flags,
                temperature,
                situation,
                verdict,
              });
            }
          }
        }
      }
    }
  }
  return list;
}

async function sha16(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return [...bytes.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** telemetry 的牆鐘欄位值歸零、key 留著（同 `agency_flag_off_equivalence_test.ts`）。 */
function scrubWallClock(text: string): string {
  return text.replace(
    /"(\w*(?:Duration|Latency|Elapsed|Wait))Ms":\s*-?\d+(?:\.\d+)?/g,
    '"$1Ms":0',
  );
}

/**
 * telemetry 逐行：是 JSON 的那幾行拿掉 `key`（只在觸發時出現的那一個）再序列化回去。
 * 基準樹上沒有那個 key，拿掉是空動作。回傳拿掉之後的全文，與拿到的值。
 */
function withoutKey(
  lines: string[],
  key: string,
  /** 指令多的那一段有幾個字：telemetry 記的指令長度（`promptChars`）減回去。 */
  addedPromptChars = 0,
): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  const text = lines.map((line) => {
    const at = line.indexOf("{");
    if (at < 0) return line;
    try {
      const parsed = JSON.parse(line.slice(at));
      if (key in parsed) {
        values.push(parsed[key]);
        delete parsed[key];
      }
      if (addedPromptChars > 0 && typeof parsed.promptChars === "number") {
        parsed.promptChars -= addedPromptChars;
      }
      return line.slice(0, at) + JSON.stringify(parsed);
    } catch {
      return line;
    }
  }).join("\n");
  return { text: scrubWallClock(text), values };
}

async function quiet<T>(work: () => Promise<T>): Promise<[T, string[]]> {
  const lines: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const capture = (...args: unknown[]) => {
    lines.push(
      args.map((x) => typeof x === "string" ? x : String(x)).join(" "),
    );
  };
  try {
    console.log = capture;
    console.warn = capture;
    return [await work(), lines];
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
}

/**
 * 小失誤補得快（基準樹 64763eb19 沒有）：PRACTICE_HEAT_SCORING 生效時，有分數的聊天（新手與
 * Game）會多讀一次待補。這個測試替身沒有那支函式（等於 migration 還沒套）：讀不到就多印一行
 * 警告、照沒有待補的算法走原本那支。對基準比的時候，只有那些格子拿掉這一筆指定的讀取與它
 * 的那一行警告，而且兩樣都要剛好出現 1 次；其餘每一格不過濾，而且一次都不能有。
 */
const REFILL_READ_RPC = "get_practice_heat_refill";
const REFILL_READ_WARNING = "practice_heat_refill_read_failed";

interface Observed {
  status: number;
  /** `聊天指令|評分器|Response|RPC|telemetry` 五面的雜湊（新增的那三樣拿掉之後）。 */
  digest: string;
  /** 同上，但 RPC 再拿掉讀待補那一筆、telemetry 再拿掉它的那一行警告（只有聊天用）。 */
  digestWithoutRefillRead: string;
  refillReads: number;
  refillReadWarnings: number;
  modelCalls: number;
  /** 給人看的：溫度／熟悉度的加減與寫進存檔的心情。 */
  summary: string;
  /** 評分器的 user 訊息尾端有沒有那一行。 */
  factAdded: boolean;
  /** telemetry 的 `selfMixup`。 */
  triggers: unknown[];
}

// deno-lint-ignore no-explicit-any
type Helpers = Record<string, any>;
/** 基準樹上就有的兩個模組（存檔的形狀要用）；用變數路徑載入，這個檔才能原樣複製過去。 */
async function helpers(): Promise<Helpers> {
  const heatModule = "./heat_response.ts";
  const agencyModule = "./conversation_agency.ts";
  return { ...(await import(heatModule)), ...(await import(agencyModule)) };
}

async function observeChat(c: Cell, h: Helpers): Promise<Observed> {
  const game = c.mode === "game";
  const { turns, replies } = transcript(c.situation, c.trigger);
  const stored = c.situation.stored;
  const facts = stored === undefined ? null : {
    source: "practice_chat",
    aiTurnCount: 3,
    ...(stored === "inviteStopped" ? { inviteStopped: true } : {}),
    replyStyle: {
      version: 1,
      priorDecline: stored === "inviteStopped",
      recentActs: stored === "inviteStopped" ? ["answer"] : [],
      ...(stored === "probed"
        ? {
          probe: {
            recent: [true, true],
            since: 0,
            at: h.heatTurnKeys(turns).previous ?? undefined,
            session: h.heatSessionKey("session-1"),
          },
        }
        : {}),
    },
    conversationAgency: {
      ...h.INITIAL_CONVERSATION_AGENCY_STATE,
      askedAboutUser: true,
    },
  };
  const fake = makeFake({
    ledger: ledger({
      practice_mode: c.mode,
      temperature_score: c.temperature,
      familiarity_score: 20,
    }),
    ...(game ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
    ...(facts
      ? {
        thread: {
          profile_id: GIRL[c.mode],
          practice_mode: c.mode,
          temperature_score: c.temperature,
          familiarity_score: 20,
          recent_facts: facts,
        },
      }
      : {}),
    deepSeekReplies: [...replies, verdictJson(c.verdict, c.flags.heat)],
    monotonicNowValues: [0],
    env: {
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      PRACTICE_SELF_CONSISTENCY: "true",
      PRACTICE_SCORE_PREMISE_GATE: "true",
      ...(c.flags.heat
        ? {
          PRACTICE_HEAT_SCORING: "true",
          PRACTICE_HEAT_RESPONSE: "true",
          PRACTICE_PROBE_REMINDER: "true",
        }
        : {}),
      ...(c.flags.ladder ? { PRACTICE_SESSION_END_SIGNAL: "true" } : {}),
    },
  });
  const [response, lines] = await quiet(async () => {
    const res = await fake.handler(
      makeRequest(chatBody({
        practiceMode: c.mode,
        turns,
        profileId: GIRL[c.mode],
      })),
    );
    await Promise.allSettled(fake.state.backgroundTasks);
    return res;
  });
  const text = await response.text();
  const isJudge = (call: { messages: { content: string }[] }) =>
    String(call.messages[0]?.content ?? "").includes("互動結果分類器");
  const chatCalls = fake.state.deepSeekCalls.filter((call) => !isJudge(call));
  let factAdded = false;
  const judgeCalls = fake.state.deepSeekCalls.filter(isJudge).map((call) =>
    call.messages.map((m, i) => {
      const content = String(m.content);
      if (i === call.messages.length - 1 && content.endsWith(FACT)) {
        factAdded = true;
        return { ...m, content: content.slice(0, -FACT.length) };
      }
      return m;
    })
  );
  const rpc = JSON.stringify(
    fake.state.rpcCalls.map((r) => [r.fn, r.params]),
  );
  const update =
    fake.state.rpcCalls.filter((r) => r.fn === "update_practice_learning_state")
      .at(-1)?.params ?? {};
  const telemetry = withoutKey(lines, "selfMixup");
  const chatHash = await sha16(
    JSON.stringify(chatCalls.map((call) => call.messages)),
  );
  const judgeHash = await sha16(JSON.stringify(judgeCalls));
  const responseHash = await sha16(`${response.status}\n${text}`);
  return {
    status: response.status,
    digest: [
      chatHash,
      judgeHash,
      responseHash,
      await sha16(rpc),
      await sha16(telemetry.text),
    ].join("|"),
    digestWithoutRefillRead: [
      chatHash,
      judgeHash,
      responseHash,
      await sha16(
        JSON.stringify(
          fake.state.rpcCalls.filter((r) => r.fn !== REFILL_READ_RPC).map(
            (r) => [r.fn, r.params],
          ),
        ),
      ),
      await sha16(
        withoutKey(
          lines.filter((line) => !line.includes(REFILL_READ_WARNING)),
          "selfMixup",
        ).text,
      ),
    ].join("|"),
    refillReads:
      fake.state.rpcCalls.filter((r) => r.fn === REFILL_READ_RPC).length,
    refillReadWarnings:
      lines.filter((line) => line.includes(REFILL_READ_WARNING)).length,
    modelCalls: fake.state.deepSeekCalls.length + fake.state.claudeCalls.length,
    summary:
      `${update.p_temperature_delta}/${update.p_familiarity_delta}/${update.p_partner_mood}`,
    factAdded,
    triggers: telemetry.values,
  };
}

// ── 提示與拆解卡 ─────────────────────────────────────────────────────────────

const AFTER_5: Turn[] = [
  ...BEFORE,
  { role: "user", text: "跟你訊息設計理念啊" },
  { role: "ai", text: DISOWN },
];
const AFTER_6: Turn[] = [
  ...AFTER_5,
  { role: "user", text: "妳自己講的啊" },
  { role: "ai", text: "有問題的是你吧" },
];
const WHOLE: Turn[] = [
  ...AFTER_6,
  { role: "user", text: "蛤" },
  { role: "ai", text: DISOWN_AGAIN },
];

interface CoachCell {
  name: string;
  kind: "hint" | "debrief";
  mode: "beginner" | "game" | "standard";
  turns: Turn[];
  heat: boolean;
}

function coachCells(): CoachCell[] {
  const list: CoachCell[] = [];
  for (const heat of [false, true]) {
    for (const mode of ["beginner", "game"] as const) {
      for (
        const [what, turns] of [
          ["她最新一則賴了", AFTER_5],
          ["她上一則賴了", AFTER_6],
          ["兩則都賴", WHOLE],
        ] as const
      ) {
        list.push({
          name: `hint／${mode}／${what}／升溫${heat ? "開" : "關"}`,
          kind: "hint",
          mode,
          turns: [...turns],
          heat,
        });
      }
    }
    for (const mode of ["beginner", "game", "standard"] as const) {
      for (
        const [what, turns] of [
          ["整場賴一次", AFTER_6],
          ["整場賴兩次", WHOLE],
        ] as const
      ) {
        list.push({
          name: `debrief／${mode}／${what}／升溫${heat ? "開" : "關"}`,
          kind: "debrief",
          mode,
          turns: [...turns],
          heat,
        });
      }
    }
  }
  return list;
}

/**
 * `note`＝這一格指令裡多的那一段（新版的樹上由 `self_mixup.ts` 算出來）；null＝不拿掉
 * （在基準樹上印 golden 時）。
 */
async function observeCoach(
  c: CoachCell,
  note: string | null,
): Promise<Observed> {
  const game = c.mode === "game";
  const hintJson = validHintJson({
    warmUp: "我們公司這個詞我先放著，妳今天稿子改到第幾版了？",
    steady: "沒事啦，稿子一直改比較累，妳先喘口氣。",
    coaching: "她在講公司與稿子；先接她改稿的累，再輕鬆帶回原本聊的事。",
  });
  const fake = makeFake({
    ledger: ledger({
      practice_mode: c.mode,
      ai_count: 3,
      charged: true,
      ...(c.mode === "standard"
        ? {}
        : { temperature_score: 50, familiarity_score: 20 }),
    }),
    ...(game ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
    claudeReplies: c.kind === "hint"
      ? [hintJson, hintJson]
      : [validDebriefJson(), validDebriefJson()],
    monotonicNowValues: [0],
    env: {
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      PRACTICE_SELF_CONSISTENCY: "true",
      PRACTICE_SCORE_PREMISE_GATE: "true",
      ...(c.heat
        ? {
          PRACTICE_HEAT_SCORING: "true",
          PRACTICE_HEAT_RESPONSE: "true",
          PRACTICE_PROBE_REMINDER: "true",
        }
        : {}),
    },
  });
  const extra = game ? { profileId: GIRL.game } : {};
  const body = c.kind === "hint"
    ? hintBody({ practiceMode: c.mode, turns: c.turns, ...extra })
    : debriefBody({ practiceMode: c.mode, turns: c.turns, ...extra });
  const [response, lines] = await quiet(async () => {
    const res = await fake.handler(makeRequest(body));
    await Promise.allSettled(fake.state.backgroundTasks);
    return res;
  });
  const text = await response.text();
  let removed = 0;
  const messages = fake.state.claudeCalls.map((call) =>
    call.messages.map((m) => {
      const content = String(m.content);
      if (note === null || !content.includes(note)) return m;
      assertEquals(
        content.split(note).length,
        2,
        `${c.name}：那一段只出現一次`,
      );
      removed++;
      return { ...m, content: content.replace(note, "") };
    })
  );
  const telemetry = withoutKey(
    lines,
    "selfMixupQuotes",
    removed > 0 ? note?.length ?? 0 : 0,
  );
  const digest = [
    await sha16(JSON.stringify(messages)),
    await sha16(JSON.stringify(
      fake.state.deepSeekCalls.map((call) => call.messages),
    )),
    await sha16(`${response.status}\n${text}`),
    await sha16(
      JSON.stringify(fake.state.rpcCalls.map((r) => [r.fn, r.params])),
    ),
    await sha16(telemetry.text),
  ].join("|");
  return {
    status: response.status,
    digest,
    // 提示與拆解卡沒有分數，不讀待補：不過濾，次數照實回報（下面斷言是 0）。
    digestWithoutRefillRead: digest,
    refillReads:
      fake.state.rpcCalls.filter((r) => r.fn === REFILL_READ_RPC).length,
    refillReadWarnings:
      lines.filter((line) => line.includes(REFILL_READ_WARNING)).length,
    modelCalls: fake.state.deepSeekCalls.length + fake.state.claudeCalls.length,
    summary: "",
    // 每一發提示／拆解卡的指令都要有那一段（重打的那一發也是）。
    factAdded: removed > 0 && removed === fake.state.claudeCalls.length,
    triggers: telemetry.values,
  };
}

Deno.test({
  name:
    "第 3 刀觸發矩陣 golden：在基準 commit 上印（只在 SELF_MIXUP_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_GOLDEN,
  fn: async () => {
    const h = await helpers();
    const chat: string[] = [];
    for (const c of cells()) {
      const seen = await observeChat(c, h);
      chat.push(
        `${seen.status};${seen.modelCalls};${seen.digest};${seen.summary}`,
      );
    }
    const coach: string[] = [];
    for (const c of coachCells()) {
      const seen = await observeCoach(c, null);
      coach.push(`${seen.status};${seen.modelCalls};${seen.digest}`);
    }
    // 一格一列，順序就是 `cells()`／`coachCells()` 的順序。
    console.log(`\nGOLDEN_CHAT ${JSON.stringify(chat)}\n`);
    console.log(`\nGOLDEN_COACH ${JSON.stringify(coach)}\n`);
  },
});

Deno.test({
  name:
    "第 3 刀觸發時（聊天）對照基準 64763eb19（開關同樣開著）：除了評分器 user 訊息尾端那一行與 telemetry 的 selfMixup，聊天指令、評分器其餘部分、Response、RPC、telemetry、模型發數逐位元組相同——分數與心情寫入不同的格數是 0",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const goldenModule = "./self_mixup_trigger_baseline_golden.ts";
    const mixupModule = "./self_mixup.ts";
    const golden: string[] =
      (await import(goldenModule)).SELF_MIXUP_TRIGGER_CHAT_GOLDEN;
    assertEquals(
      (await import(mixupModule)).selfMixupClassifierFact("我們公司"),
      FACT,
    );
    const h = await helpers();
    const all = cells();
    assertEquals(golden.length, all.length);
    const perGroup = new Map<string, { cells: number; different: number }>();
    const different: string[] = [];
    let penalised = 0, rewarded = 0, untriggered = 0;
    const moods = new Set<string>();
    for (const [i, c] of all.entries()) {
      const [status, modelCalls, digest, summary] = golden[i].split(";");
      const now = await observeChat(c, h);
      const group = perGroup.get(c.group) ?? { cells: 0, different: 0 };
      group.cells++;
      perGroup.set(c.group, group);
      assertEquals(now.status, 200, c.name);
      // 升溫計分開著的格子（這個矩陣全是新手與 Game 的聊天）多讀一次待補（見
      // `REFILL_READ_RPC`）：剛好 1 次讀取、1 行警告，拿掉這兩樣再跟基準比。升溫沒開的格子
      // 不過濾，而且一次都不能有。只拿掉指定的那一筆 RPC 與那一行警告——分數、心情寫入
      // （`update_practice_learning_state` 的參數與 `summary`）、Response、其他 RPC 都照比。
      assertEquals(
        now.refillReads,
        c.flags.heat ? 1 : 0,
        `${c.name}：讀待補`,
      );
      assertEquals(
        now.refillReadWarnings,
        c.flags.heat ? 1 : 0,
        `${c.name}：讀待補的警告`,
      );
      const nowDigest = c.flags.heat ? now.digestWithoutRefillRead : now.digest;
      // 這一格真的觸發了（不是沒觸發所以相同的空比對）：那一行有加、telemetry 有那個 key。
      // 例外只有冒犯階梯接手的那幾輪（階梯開著、他這句或前幾句是粗俗冒犯）：她只回已讀或
      // 冷回，沒有「她這一則賴了」，有的連評分器都不叫——那幾格本來就沒觸發，照樣要相同。
      if (now.triggers.length === 0) {
        assert(!now.factAdded, c.name);
        assert(
          c.flags.ladder &&
            (c.group === "粗俗冒犯" || c.group === "冒犯後的冷卻"),
          `${c.name}：沒有觸發`,
        );
        untriggered++;
      } else {
        assertEquals(now.triggers.length, 1, c.name);
        assert(
          now.triggers[0] === c.trigger ||
            (c.flags.ladder && c.trigger === "both" &&
              now.triggers[0] === "previous"),
          `${c.name}：${now.triggers[0]}`,
        );
        assert(now.factAdded, `${c.name}：評分器沒有多那一行`);
      }
      const same = String(now.status) === status &&
        String(now.modelCalls) === modelCalls && nowDigest === digest &&
        now.summary === summary;
      if (!same) {
        group.different++;
        const [m, j, r, p, t] = nowDigest.split("|");
        const [gm, gj, gr, gp, gt] = digest.split("|");
        different.push(
          `${c.name}：基準 ${summary}，現在 ${now.summary}` +
            `${m === gm ? "" : "／聊天指令"}${j === gj ? "" : "／評分器"}${
              r === gr ? "" : "／Response"
            }${p === gp ? "" : "／RPC"}${t === gt ? "" : "／telemetry"}${
              String(now.modelCalls) === modelCalls ? "" : "／模型發數"
            }`,
        );
      }
      const [heat, , mood] = summary.split("/");
      if (Number(heat) < 0) penalised++;
      if (Number(heat) > 0) rewarded++;
      moods.add(mood);
    }
    console.log(
      `第 3 刀觸發矩陣（聊天）：${all.length} 格（其中階梯接手、沒觸發的 ${untriggered} 格），與基準不同 ${different.length} 格；` +
        [...perGroup].map(([name, g]) => `${name} ${g.cells}／${g.different}`)
          .join("、") +
        `；基準扣溫度 ${penalised} 格、加溫度 ${rewarded} 格、寫進存檔的心情 ${
          [...moods].sort().join(",")
        }`,
    );
    assertEquals(different, []);
    assert(untriggered < all.length / 20, `沒觸發的有 ${untriggered} 格`);
    // 矩陣不是全部 0 分：有扣的、有加的、有 guarded 也有 annoyed 寫進存檔。
    assert(penalised > all.length / 5, `有扣分的只有 ${penalised} 格`);
    assert(rewarded > 100, `有加分的只有 ${rewarded} 格`);
    assert(moods.has("guarded") && moods.has("annoyed"));
  },
});

Deno.test({
  name:
    "第 3 刀觸發時（提示、拆解卡）對照基準 64763eb19：除了指令多的那一段與 telemetry 的 selfMixupQuotes，指令其餘部分、Response、RPC、telemetry、模型發數逐位元組相同",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const goldenModule = "./self_mixup_trigger_baseline_golden.ts";
    const mixupModule = "./self_mixup.ts";
    const golden: string[] =
      (await import(goldenModule)).SELF_MIXUP_TRIGGER_COACH_GOLDEN;
    const mixup = await import(mixupModule);
    const all = coachCells();
    assertEquals(golden.length, all.length);
    let ok = 0;
    for (const [i, c] of all.entries()) {
      const [status, modelCalls, digest] = golden[i].split(";");
      const found = mixup.selfMixupsInTranscript(
        c.turns,
        c.kind === "hint"
          ? mixup.SELF_MIXUP_HINT_GROUPS
          : mixup.SELF_MIXUP_DEBRIEF_GROUPS,
      );
      const note: string = c.kind === "hint"
        ? mixup.selfMixupHintNote(found)
        : mixup.selfMixupDebriefNote(found);
      assert(note.length > 0, c.name);
      const now = await observeCoach(c, note);
      assertEquals(now.refillReads, 0, `${c.name}／讀待補`);
      assertEquals(now.refillReadWarnings, 0, `${c.name}／讀待補的警告`);
      assertEquals(String(now.status), status, `${c.name}／狀態碼`);
      assertEquals(String(now.modelCalls), modelCalls, `${c.name}／模型發數`);
      if (now.status !== 200) {
        // 基準就不給的那一種（例如一般模式沒有提示）：整格相同、沒有多任何東西。
        assertEquals(now.digest, digest, c.name);
        continue;
      }
      assert(now.factAdded, `${c.name}：指令沒有多那一段`);
      assertEquals(now.triggers, [found.length], c.name);
      const [m, d, r, p, t] = now.digest.split("|");
      const [gm, gd, gr, gp, gt] = digest.split("|");
      assertEquals(m, gm, `${c.name}／指令其餘部分`);
      assertEquals(d, gd, `${c.name}／其他模型呼叫`);
      assertEquals(r, gr, `${c.name}／Response`);
      assertEquals(p, gp, `${c.name}／RPC`);
      assertEquals(t, gt, `${c.name}／telemetry`);
      ok++;
    }
    assertEquals(ok, all.length);
    console.log(
      `第 3 刀觸發矩陣（提示、拆解卡）：${all.length} 格，與基準不同 0 格`,
    );
  },
});
