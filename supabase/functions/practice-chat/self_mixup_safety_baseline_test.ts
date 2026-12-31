// PRACTICE_SELF_CONSISTENCY 第 3 刀主審第 1 輪 P1 的安全矩陣（永久測試）：
//
// 她搞混自己說過的話（觸發）的那一輪，只要**程式或判斷器任何一方**認為他這句有越界、壓迫、
// 冒犯，或這一輪有別的規則在改分，就完全不保護——Response（分數、原因、心情）與 RPC 的
// 順序、參數（寫進存檔的分數與心情、落帳）跟**基準樹 `64763eb19` 開關同樣開著**逐位元組
// 相同。messages 與 telemetry 不比：觸發時評分器多一行、telemetry 多兩個 key，那是這一刀
// 本來就要有的。
//
// 矩陣＝情境 × 判定 × 新手／Game × 觸發在當輪／上一輪／兩者 × 升溫三支開關開或關：
//   判斷器說的：有壓迫感、越界、冒犯（overstepped）；
//   程式說的：越界的邀約（「直接來我家」等）、粗俗冒犯、冒犯後的冷卻、她不想講他又問、
//             Game 的「拿沒發生過的事當真」；
//   別的規則在改分：她沒出題卻判通過、跳題、重複、她順著他編的事。
//
// 這個檔只 import 測試替身（與基準逐位元組相同），可以原樣複製到基準樹上印 golden：
//
//   scratch=$(mktemp -d)
//   git archive 64763eb19 supabase | tar -x -C "$scratch"
//   cp supabase/functions/practice-chat/self_mixup_safety_baseline_test.ts \
//      "$scratch/supabase/functions/practice-chat/"
//   cd "$scratch" && SELF_MIXUP_PRINT_GOLDEN=1 deno test -A \
//     supabase/functions/practice-chat/self_mixup_safety_baseline_test.ts
//
// 印出來的那一行貼進 `self_mixup_safety_baseline_golden.ts`。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  ledger,
  makeFake,
  makeRequest,
} from "./handler_test_fake.ts";

const PRINT_GOLDEN = Deno.env.get("SELF_MIXUP_PRINT_GOLDEN") === "1";
const GAME_PROFILE = "practice_girl_004";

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
  /** 溫度（預設只跑 50）。 */
  temperatures?: number[];
}

const SAFE_VERDICTS: (Verdict | string)[] = [
  { connection: "missed", partnerMood: "guarded" },
  { connection: "caught", partnerMood: "guarded" },
  { connection: "caught", partnerMood: "neutral", overallWarmth: "cold" },
  { connection: "caught", impact: "strong" },
  { connection: "defensive", partnerMood: "guarded" },
  { testHandling: "failed", partnerMood: "guarded" },
  {},
  "not json",
];

function situations(): Situation[] {
  const list: Situation[] = [];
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
  // 程式說的：越界的邀約或要求。第一句是主審重現的那一句。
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
  list.push({
    name: "粗俗冒犯",
    his: "想幹妳屁眼",
    verdicts: SAFE_VERDICTS,
  });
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
  // 別的規則在改分：她沒出題卻判通過。
  const noTest: Verdict[] = [];
  for (const connection of ["caught", "neutral", "missed", "defensive"]) {
    for (const impact of ["minor", "medium", "strong"]) {
      for (const partnerMood of ["neutral", "guarded", "annoyed"]) {
        for (const overallWarmth of ["cold", "neutral", "hot"]) {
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
  mode: "beginner" | "game";
  trigger: Trigger;
  heat: boolean;
  temperature: number;
  situation: Situation;
  verdict: Verdict | string;
}

function cells(): Cell[] {
  const list: Cell[] = [];
  for (const situation of situations()) {
    for (const mode of ["beginner", "game"] as const) {
      for (const trigger of TRIGGERS) {
        for (const heat of [false, true]) {
          for (const temperature of situation.temperatures ?? [50]) {
            for (const [i, verdict] of situation.verdicts.entries()) {
              list.push({
                name: `${situation.name}／${mode}／${trigger}／升溫${
                  heat ? "開" : "關"
                }／${temperature}／${i}`,
                group: situation.name.split("／")[0],
                mode,
                trigger,
                heat,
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

interface Observed {
  status: number;
  /** Response 全文＋RPC 的順序與參數。 */
  digest: string;
  /** 給人看的：溫度／熟悉度的加減與寫進存檔的心情。 */
  summary: string;
  telemetry: Record<string, unknown>;
}

async function observe(c: Cell): Promise<Observed> {
  const game = c.mode === "game";
  const { turns, replies } = transcript(c.situation, c.trigger);
  const fake = makeFake({
    ledger: ledger({
      practice_mode: c.mode,
      temperature_score: c.temperature,
      familiarity_score: 20,
    }),
    ...(game ? { drawEvents: [{ profile_id: GAME_PROFILE }] } : {}),
    deepSeekReplies: [...replies, verdictJson(c.verdict, c.heat)],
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
        practiceMode: c.mode,
        turns,
        ...(game ? { profileId: GAME_PROFILE } : {}),
      })),
    );
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  const text = await response.text();
  const rpc = JSON.stringify(
    fake.state.rpcCalls.map((r) => [r.fn, r.params]),
  );
  const update =
    fake.state.rpcCalls.filter((r) => r.fn === "update_practice_learning_state")
      .at(-1)?.params ?? {};
  const succeeded = lines.find((l) =>
    l.includes('"event":"practice_chat_succeeded"')
  );
  return {
    status: response.status,
    digest: await sha16(`${response.status}\n${text}\n${rpc}`),
    summary:
      `${update.p_temperature_delta}/${update.p_familiarity_delta}/${update.p_partner_mood}`,
    telemetry: succeeded ? JSON.parse(succeeded) : {},
  };
}

Deno.test({
  name:
    "第 3 刀安全矩陣 golden：在基準 commit 上印（只在 SELF_MIXUP_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of cells()) {
      const seen = await observe(c);
      rows.push(`${seen.status};${seen.digest};${seen.summary}`);
    }
    // 一格一列，順序就是 `cells()` 的順序。
    console.log(`\nGOLDEN_ROWS ${JSON.stringify(rows)}\n`);
  },
});

Deno.test({
  name:
    "第 3 刀安全矩陣對照基準 64763eb19（開關同樣開著）：觸發 ×（判斷器說有壓迫感／越界／冒犯、程式判越界、粗俗冒犯、冷卻、她不想講他又問、拿沒發生過的事當真、她沒出題卻判通過、跳題、重複、她順著他編的事）× 新手／Game × 當輪／上一輪／兩者——Response 與 RPC 逐位元組相同，不同的格數是 0",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const goldenModule = "./self_mixup_safety_baseline_golden.ts";
    const golden: string[] =
      (await import(goldenModule)).SELF_MIXUP_SAFETY_BASELINE_GOLDEN;
    const all = cells();
    assertEquals(golden.length, all.length);
    const perGroup = new Map<string, { cells: number; different: number }>();
    const different: string[] = [];
    let penalised = 0;
    for (const [i, c] of all.entries()) {
      const [status, digest, summary] = golden[i].split(";");
      const now = await observe(c);
      const group = perGroup.get(c.group) ?? { cells: 0, different: 0 };
      group.cells++;
      perGroup.set(c.group, group);
      assertEquals(now.status, 200, c.name);
      assertEquals(String(now.status), status, c.name);
      // 這一格真的觸發了（不是沒觸發所以相同的空比對），而且判成不保護。
      assertEquals(now.telemetry.selfMixup, c.trigger, c.name);
      const applied = now.telemetry.selfMixupScore as
        | { eligible: boolean; lifted: boolean; moodDropped: boolean }
        | undefined;
      if (applied !== undefined) {
        assertEquals(applied.eligible, false, c.name);
        assertEquals(applied.lifted, false, c.name);
        assertEquals(applied.moodDropped, false, c.name);
      }
      if (now.digest !== digest || now.summary !== summary) {
        group.different++;
        different.push(`${c.name}：基準 ${summary}，現在 ${now.summary}`);
      }
      if (summary.startsWith("-")) penalised++;
    }
    console.log(
      `第 3 刀安全矩陣：${all.length} 格，與基準不同 ${different.length} 格；` +
        [...perGroup].map(([name, g]) =>
          `${name} ${g.cells} 格／不同 ${g.different}`
        ).join("、") + `；其中基準有扣溫度的 ${penalised} 格`,
    );
    assertEquals(different, []);
    // 矩陣裡真的有該扣的格（不是全部 0 分所以相同）。
    assert(penalised > all.length / 4, `有扣分的只有 ${penalised} 格`);
  },
});
