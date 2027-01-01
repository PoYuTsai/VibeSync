// 小失誤補得快：計分開著、但資料庫的 migration 還沒套（兩支新函式不存在）時，行為要等於
// 基準 ba65a120a 在計分開著時的行為——送給模型的字、Response、每一筆 RPC 的順序與參數、
// 紀錄，逐位元組相同。唯一多出來的是那一次讀不到的 `get_practice_heat_refill` 和它的一行
// 警告；比對時只拿掉這兩樣，其餘照比。
//
// 計分沒生效（未設／off／亂填／`test` 一般帳號）的逐位元組等價由
// `agency_flag_off_equivalence_test.ts` 既有的 golden 守，這裡不重複。
//
// ── golden 出處與重新產生的程序 ──
// `GOLDEN` 的每一筆都是在基準 commit 上、用本檔的 printer 印出來的（本檔只用基準就有的
// 測試工具，所以原封不動放進基準樹就能跑）：
//
//   scratch="$(mktemp -d)"
//   git archive ba65a120a supabase | tar -x -C "$scratch"
//   cp supabase/functions/practice-chat/heat_refill_unapplied_golden_test.ts \
//     "$scratch/supabase/functions/practice-chat/"
//   cd "$scratch" && HEAT_REFILL_PRINT_GOLDEN=1 deno test -A \
//     supabase/functions/practice-chat/heat_refill_unapplied_golden_test.ts
//
// 抓到差異時要改的是程式，不是 golden。
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  ledger,
  makeFake,
  makeRequest,
  sha256HexOf,
} from "./handler_test_fake.ts";

type Mode = "beginner" | "game";
// deno-lint-ignore no-explicit-any
type Json = any;

const READ = "get_practice_heat_refill";
const READ_WARNING = "practice_heat_refill_read_failed";
const MISSING = (fn: string) =>
  `Could not find the function public.${fn} in the schema cache`;
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  game: "practice_girl_004",
};
const MODES: Mode[] = ["beginner", "game"];
const HEATS = [35, 45, 66, 70, 90];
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
    herTestBeforeUser: false,
    overallWarmth: "warm",
    ...o,
  });
const JUDGES: Array<[string, string]> = [
  ["接住小", JUDGE()],
  ["接住大", JUDGE({ impact: "strong" })],
  ["接穩", JUDGE({ testHandling: "passed", herTestBeforeUser: true })],
  ["普通", JUDGE({ connection: "neutral" })],
  ["沒接住", JUDGE({ connection: "missed", impact: "medium" })],
  ["太急", JUDGE({ connection: "neutral", boundary: "pushy" })],
  ["越界", JUDGE({ connection: "overstepped", boundary: "overstep" })],
  ["她不高興", JUDGE({ connection: "missed", partnerMood: "annoyed" })],
  ["判定壞掉", "not json"],
];
/** 這一場與存檔的樣子。`staleKey`＝存檔裡留著一格換場要接的待補（對得上分數的那種）。 */
const SITUATIONS = [
  "聊到一半",
  "新的一場",
  "存檔留著待補",
  "沒有存檔",
] as const;
type Situation = typeof SITUATIONS[number];

interface Case {
  mode: Mode;
  heat: number;
  judge: string;
  situation: Situation;
  /** 第一次計分寫入撞到別的請求（分數被改過）。 */
  conflict: boolean;
  premise: boolean;
}

async function observe(c: Case) {
  const familiarity = 40;
  const fresh = c.situation === "新的一場" || c.situation === "存檔留著待補";
  const fake = makeFake({
    ledger: fresh ? null : ledger({
      ai_count: 2,
      charged: true,
      practice_mode: c.mode,
      temperature_score: c.heat,
      familiarity_score: familiarity,
    }),
    thread: c.situation === "沒有存檔" ? null : {
      profile_id: GIRL[c.mode],
      practice_mode: c.mode,
      temperature_score: c.heat,
      familiarity_score: familiarity,
      recent_facts: {
        source: "practice_chat",
        aiTurnCount: 3,
        replyStyle: { version: 1, priorDecline: false, recentActs: [] },
        ...(c.situation === "存檔留著待補"
          ? { heatRefill: { n: 6, t: c.heat, f: familiarity, a: 3 } }
          : {}),
      },
    },
    drawEvents: [{ profile_id: GIRL.game }],
    monotonicNowValues: [0],
    env: {
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      PRACTICE_HEAT_SCORING: "true",
      ...(c.premise ? { PRACTICE_SCORE_PREMISE_GATE: "true" } : {}),
    },
    deepSeekReplies: ["那也太慘", c.judge],
    rpc: {
      // migration 還沒套：兩支新函式都不存在。基準不會打這兩支，這兩行對它沒有作用。
      [READ]: [{ error: MISSING(`${READ}(p_session_id, p_user_id)`) }],
      update_practice_learning_state_v2: [{
        error: MISSING("update_practice_learning_state_v2"),
      }],
      update_practice_learning_state_v3: [{
        error: MISSING("update_practice_learning_state_v3"),
      }],
      ...(c.conflict
        ? {
          update_practice_learning_state: [{
            data: {
              updated: false,
              temperature_score: Math.max(0, c.heat - 4),
              familiarity_score: familiarity + 1,
              partner_mood: "neutral",
              partner_inner_thought: "",
            },
          }],
        }
        : {}),
    },
  } as Json);
  const lines: string[] = [];
  const log = console.log, warn = console.warn;
  console.log = (...x: unknown[]) => {
    lines.push(x.map(String).join(" "));
  };
  console.warn = console.log;
  let response: Response;
  try {
    response = await fake.handler(makeRequest(chatBody({
      practiceMode: c.mode,
      turns: fresh ? [{ role: "user", text: "後來我都改點無糖拿鐵了" }] : [
        { role: "user", text: "剛下班 今天冷死" },
        { role: "ai", text: "真的 我手套都忘了帶" },
        { role: "user", text: "後來我都改點無糖拿鐵了" },
      ],
      profileId: GIRL[c.mode],
      visiblePracticeThreadId: "thread-visible-1",
      temperatureScore: c.heat,
      familiarityScore: familiarity,
    })));
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = log;
    console.warn = warn;
  }
  const headers = [...response.headers.entries()].sort().map(([k, v]) =>
    `${k}:${v}`
  ).join("\n");
  const calls = fake.state.rpcCalls as Array<{ fn: string; params: Json }>;
  return {
    reads: calls.filter((call) => call.fn === READ).length,
    scored: calls.some((call) => call.fn === "update_practice_learning_state"),
    faces: JSON.stringify({
      messages: [
        fake.state.deepSeekCalls.map((call) => call.messages),
        fake.state.claudeCalls.map((call) => call.messages),
      ],
      response: `${response.status}\n${headers}\n\n${await response.text()}`,
      rpc: calls.filter((call) => call.fn !== READ),
      telemetry: lines.filter((line) => !line.includes(READ_WARNING)).map(
        (line) =>
          line.replace(
            /"(\w*(?:Duration|Latency|Elapsed|Wait))Ms":\s*-?\d+(?:\.\d+)?/g,
            '"$1Ms":0',
          ),
      ),
    }),
  };
}

function groups() {
  const out: Array<{ name: string; cases: Case[] }> = [];
  for (const mode of MODES) {
    for (const situation of SITUATIONS) {
      for (const conflict of [false, true]) {
        for (const premise of [false, true]) {
          out.push({
            name: `${mode}／${situation}／${
              conflict ? "撞到" : "沒撞"
            }／前提閘門${premise ? "開" : "關"}`,
            cases: HEATS.flatMap((heat) =>
              JUDGES.map(([, judge]) => ({
                mode,
                heat,
                judge,
                situation,
                conflict,
                premise,
              }))
            ),
          });
        }
      }
    }
  }
  return out;
}

async function digestGroup(cases: Case[]) {
  const seen = [];
  let reads = 0, scored = 0;
  for (const c of cases) {
    const got = await observe(c);
    seen.push(got.faces);
    reads += got.reads;
    if (got.scored) scored++;
  }
  return {
    digest: (await sha256HexOf(seen.join("\n"))).slice(0, 32),
    reads,
    scored,
  };
}

// ── golden（在 ba65a120a 上由本檔 printer 印出；見檔頭程序）──
const GOLDEN = new Map<string, string>([
  ["beginner／聊到一半／沒撞／前提閘門關", "85a3762e888c3302680e409c5be6cb42"],
  ["beginner／聊到一半／沒撞／前提閘門開", "f6f34bc6c700aef7ce2b8ee77f254380"],
  ["beginner／聊到一半／撞到／前提閘門關", "fe9926d52825efa9a071d9d61c6ee5e4"],
  ["beginner／聊到一半／撞到／前提閘門開", "28dc75a3c916d20788be63ea88814c39"],
  ["beginner／新的一場／沒撞／前提閘門關", "d679169861cf82c21e17be33817544c4"],
  ["beginner／新的一場／沒撞／前提閘門開", "7636cdbe1ee658679c83a190c9fcfd0a"],
  ["beginner／新的一場／撞到／前提閘門關", "b55b150ae68b656c40a186a1ea53c3d8"],
  ["beginner／新的一場／撞到／前提閘門開", "51fd8c9a356fd1954630120b9d05bd6a"],
  [
    "beginner／存檔留著待補／沒撞／前提閘門關",
    "c1c9822429a10178d2167ad11cc48d6d",
  ],
  [
    "beginner／存檔留著待補／沒撞／前提閘門開",
    "b0bee226106d3096d3113bfd1886e6f6",
  ],
  [
    "beginner／存檔留著待補／撞到／前提閘門關",
    "51bdd4cc3993c15952bc7acd4def64de",
  ],
  [
    "beginner／存檔留著待補／撞到／前提閘門開",
    "f6f739be05a1419f4cbf7f8d8b947686",
  ],
  ["beginner／沒有存檔／沒撞／前提閘門關", "e8093407f5da77d96e33b365bd8a4bc3"],
  ["beginner／沒有存檔／沒撞／前提閘門開", "7c4eb47d135f7916add11ef09930e14a"],
  ["beginner／沒有存檔／撞到／前提閘門關", "a7cd25a0ef2971f61460e4f224b15bb1"],
  ["beginner／沒有存檔／撞到／前提閘門開", "aeb462adf29a888a5572acd4861f9308"],
  ["game／聊到一半／沒撞／前提閘門關", "eb411396726899a2fc0c9d5191459d25"],
  ["game／聊到一半／沒撞／前提閘門開", "76f0e95366deac4b25b8a6e627ed80e2"],
  ["game／聊到一半／撞到／前提閘門關", "a2a3bb6275223b35b3ac8f7512903c7d"],
  ["game／聊到一半／撞到／前提閘門開", "e0f1c97ab6c5bc785aa497268dd8e431"],
  ["game／新的一場／沒撞／前提閘門關", "c83ff849d0ee31c8b146adb3eb467622"],
  ["game／新的一場／沒撞／前提閘門開", "f46ffedd66c8a8e525be6bb9baa05ca4"],
  ["game／新的一場／撞到／前提閘門關", "65b2f2b3fb852312ab9816a71262d404"],
  ["game／新的一場／撞到／前提閘門開", "bb947400b40cb450b12e27dbe1cf950f"],
  ["game／存檔留著待補／沒撞／前提閘門關", "62d74675c893cc799f8a094539a997fb"],
  ["game／存檔留著待補／沒撞／前提閘門開", "114a9c618fd2004208920b2276bcfe04"],
  ["game／存檔留著待補／撞到／前提閘門關", "eb2b2e0e574782299e1914fe8f8c082e"],
  ["game／存檔留著待補／撞到／前提閘門開", "302b08885295b7fb924cf2e91e8eb607"],
  ["game／沒有存檔／沒撞／前提閘門關", "8fcae626ee8666f03e5a2dc672b33c0a"],
  ["game／沒有存檔／沒撞／前提閘門開", "c74044b8c3729584e1033ce045635d35"],
  ["game／沒有存檔／撞到／前提閘門關", "56df8665b01e3b38e627facc334759e6"],
  ["game／沒有存檔／撞到／前提閘門開", "e068f03f2ab435e7518c1a668f36b426"],
]);

const PRINT_GOLDEN = Deno.env.get("HEAT_REFILL_PRINT_GOLDEN") === "1";

Deno.test({
  name:
    "小失誤補得快等價 harness：在基準 commit 上印出 golden（只在 HEAT_REFILL_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_GOLDEN,
  fn: async () => {
    const lines = [];
    for (const group of groups()) {
      const { digest } = await digestGroup(group.cases);
      lines.push(`  [${JSON.stringify(group.name)}, "${digest}"],`);
    }
    console.log(lines.join("\n"));
  },
});

Deno.test({
  name:
    "計分開著、migration 還沒套：新手與 Game、五種溫度、九種判定、四種存檔、有沒有撞到、前提閘門開關，四面逐位元組等於基準 ba65a120a 的 golden（只多一次讀不到的待補）",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const all = groups();
    assertEquals(
      all.map((g) => g.name).sort(),
      [...GOLDEN.keys()].sort(),
      "golden 的案例集合與矩陣不一致（新增／刪除案例要重跑 printer）",
    );
    let cases = 0, reads = 0, scored = 0;
    for (const group of all) {
      const got = await digestGroup(group.cases);
      assertEquals(got.digest, GOLDEN.get(group.name), group.name);
      cases += group.cases.length;
      reads += got.reads;
      scored += got.scored;
    }
    // 不是空洞的比對：每一案都真的走到計分（讀了一次待補、打了舊的那一支寫入）。
    assertEquals([reads, scored], [cases, cases]);
    console.log(`小失誤補得快等價比對：${all.length} 組、${cases} 案`);
  },
});
