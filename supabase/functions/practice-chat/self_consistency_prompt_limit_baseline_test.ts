// PRACTICE_SELF_CONSISTENCY 第 2 刀的指令長度把關，對照組是**基準樹開關開著**的輸出
// （主審最終輪 P1：上一輪的性質測試比的是新版關掉開關的結果，漏掉第 1 刀已上線的行為）。
//
// 這個檔只 import 測試替身（`handler_test_fake.ts`，與基準 ba65a120a 逐位元組相同），所以
// 可以原樣複製到基準樹上跑。golden 的印法：
//
//   scratch=$(mktemp -d)
//   git archive ba65a120a supabase | tar -x -C "$scratch"
//   cp supabase/functions/practice-chat/self_consistency_prompt_limit_baseline_test.ts \
//      "$scratch/supabase/functions/practice-chat/"
//   cd "$scratch" && SELF_LIMIT_PRINT_GOLDEN=1 deno test -A \
//     supabase/functions/practice-chat/self_consistency_prompt_limit_baseline_test.ts
//
// 印出來的每一行貼進 `self_consistency_prompt_limit_baseline_golden.ts`。每一格記的是：這一格
// 的逐字稿怎麼組（三個數字）、基準樹在 PRACTICE_SELF_CONSISTENCY=true 時每一次送給聊天
// 模型的 messages 長度與雜湊、Response 的雜湊、整串 RPC（名稱與參數）的雜湊。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  type FakeOptions,
  ledger,
  makeFake,
  makeRequest,
} from "./handler_test_fake.ts";

const PRINT_GOLDEN = Deno.env.get("SELF_LIMIT_PRINT_GOLDEN") === "1";
/** `prompt.ts` 的 `CHAT_PROMPT_MAX_CHARS`／`CHAT_PROMPT_RETRY_RESERVE_CHARS`（下面有測試對）。 */
const MAX_CHARS = 80_300;
const RESERVE_CHARS = 400;
const LIMIT = MAX_CHARS - RESERVE_CHARS;
const CLASSIFIER_JSON =
  `{"connection":"caught","impact":"medium","testHandling":"none","boundary":"safe","hintAlignment":"none"}`;

type Turn = { role: string; text: string };
/** 逐字稿前段怎麼組：k 則滿的圖片檔名、1 則 m 個圖片檔名、1 則 n 個 x。 */
type Spec = { k: number; m: number; n: number };
/**
 * 主審最終輪的重現：前面全是 `ai`，每則塞圖片檔名（進指令時換成比較長的佔位字），
 * 再接最後幾則。k=34、m=66、n=472 就是主審那一份。
 */
function turnsFor(spec: Spec, tail: Turn[]): Turn[] {
  const turns: Turn[] = [];
  for (let i = 0; i < spec.k; i++) {
    turns.push({ role: "ai", text: "a.jpg ".repeat(83) });
  }
  turns.push({ role: "ai", text: "a.jpg ".repeat(spec.m) });
  turns.push({ role: "ai", text: "x".repeat(spec.n) });
  return [...turns, ...tail];
}

const MODES = ["beginner", "game", "standard"] as const;
interface Combo {
  name: string;
  mode: typeof MODES[number];
  style: boolean;
  photoFix: boolean;
  tail: Turn[];
  replies: string[];
  thread?: Record<string, unknown>;
  /** 三支升溫開關都開（PRACTICE_HEAT_SCORING／_RESPONSE、PRACTICE_PROBE_REMINDER）。 */
  heat?: boolean;
}
/** 她剛問過他（沒有問號也算）：第 1 刀開著時這一輪不硬塞問題。主審重現的最後三則。 */
const TAIL_SHE_ASKED: Turn[] = [
  { role: "user", text: "嗨嗨 終於有空跟妳聊" },
  { role: "ai", text: "你自己做什麼的" },
  { role: "user", text: "今天超熱的 我剛下班" },
];
/** 她沒問過他：這一輪硬塞一題，第 1 刀開著時題目換成好回答的日常題。 */
const TAIL_FORCED_ASK: Turn[] = [
  { role: "user", text: "嗨嗨 終於有空跟妳聊" },
  { role: "ai", text: "嗨 我也剛忙完" },
  { role: "user", text: "今天超熱的 我剛下班" },
];
const GUARD_REJECTED = "系統指示保密：她今天心情不好";
const CHECK_OUT_THREAD = {
  profile_id: "practice_girl_004",
  temperature_score: 40,
  familiarity_score: 10,
  recent_facts: {
    conversationAgency: {
      version: 1,
      lastCoherence: "repetitive",
      unresolvedCount: 0,
      priorChallengeIssued: true,
      lastAgencyAct: "end_low_value_loop",
      lowValueStreak: 3,
      checkedOut: false,
    },
  },
};

function combos(): Combo[] {
  const list: Combo[] = [];
  for (const mode of MODES) {
    for (const style of [true, false]) {
      for (const photoFix of [false, true]) {
        for (
          const [label, tail] of [
            ["她剛問過", TAIL_SHE_ASKED],
            ["硬塞換題目", TAIL_FORCED_ASK],
          ] as const
        ) {
          list.push({
            name: `${mode}／說話習慣${style ? "開" : "關"}／照片修正${
              photoFix ? "開" : "關"
            }／${label}`,
            mode,
            style,
            photoFix,
            tail: [...tail],
            replies: ["好啊"],
          });
        }
      }
    }
  }
  // 有第二發的三種（Game、說話習慣開、照片修正關）：既有守門擋下第一發、收尾不合格要
  // 改寫、她賴掉自己的話（新版沒退回時會多打一發重寫；退回時跟基準一樣只打一發）。
  const game = { mode: "game" as const, style: true, photoFix: false };
  list.push({
    ...game,
    name: "game／她剛問過／既有守門擋下第一發",
    tail: [...TAIL_SHE_ASKED],
    replies: [GUARD_REJECTED, "好啊"],
  });
  list.push({
    ...game,
    name: "game／收尾第一發含問句",
    tail: [
      { role: "user", text: "東東" },
      { role: "ai", text: "東東是誰" },
      { role: "user", text: "阿布達比" },
    ],
    replies: ["你在忙嗎", "先忙了"],
    thread: CHECK_OUT_THREAD,
  });
  list.push({
    ...game,
    name: "game／她賴掉自己的話",
    tail: [
      { role: "user", text: "今天好累" },
      { role: "ai", text: "下班要去逛夜市" },
      { role: "user", text: "蛤" },
    ],
    replies: ["你說的「下班要去逛夜市」是什麼\n我有說過嗎", "喔對 是我講的"],
  });
  // 其他已上線開關開著時退回也要跟基準相同：三支升溫開關都開（新手與 Game）。
  for (const mode of ["beginner", "game"] as const) {
    list.push({
      name: `${mode}／她剛問過／升溫三支開關開`,
      mode,
      style: true,
      photoFix: false,
      tail: [...TAIL_SHE_ASKED],
      replies: ["好啊"],
      heat: true,
    });
  }
  return list;
}

/**
 * 每個情境要量的「基準開著時第一發的長度」：
 * - 門檻（上限減保留區）前後逐格：新版比基準多的字是固定的幾十個字以內，新版跨過門檻、
 *   開始整份退回的那一格一定落在這一段裡；
 * - 中間取樣三格；
 * - 上限前後逐格（80,284 到 80,303，主審重現的那 20 格）。
 */
function targets(): number[] {
  const list: number[] = [];
  for (let at = LIMIT - 45; at <= LIMIT + 5; at++) list.push(at);
  list.push(LIMIT + 60, 80_100, 80_200);
  for (let at = MAX_CHARS - 16; at <= MAX_CHARS + 3; at++) list.push(at);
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
  /** 每一次送給聊天模型的 messages：長度（每則 content 加總）與雜湊。 */
  calls: { length: number; hash: string }[];
  response: string;
  rpc: string;
  /**
   * 小失誤補得快（基準樹沒有）：PRACTICE_HEAT_SCORING 生效時，有分數的 chat 會多讀一次
   * 待補。這個測試替身沒有那支函式（等於 migration 還沒套），讀不到就照沒有待補的算法走
   * 原本那支。這裡另外算一份「拿掉那一次讀取」的 RPC 雜湊與它出現的次數，只給升溫開著的
   * 情境對基準用；`rpc` 那一面不過濾，升溫沒開的情境多打一次照樣會被 golden 抓到。
   */
  rpcWithoutRefillRead: string;
  refillReads: number;
  skipped: boolean;
}

const REFILL_READ_RPC = "get_practice_heat_refill";

async function observe(combo: Combo, spec: Spec): Promise<Observed> {
  const options: FakeOptions = {
    ledger: ledger({ practice_mode: combo.mode }),
    ...(combo.mode === "game"
      ? { drawEvents: [{ profile_id: "practice_girl_004" }] }
      : {}),
    ...(combo.thread ? { thread: combo.thread } : {}),
    deepSeekReplies: [...combo.replies, CLASSIFIER_JSON],
    monotonicNowValues: [0],
    env: {
      PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
      PRACTICE_SELF_CONSISTENCY: "true",
      ...(combo.style ? { PRACTICE_REPLY_STYLE_ENABLED: "true" } : {}),
      ...(combo.photoFix ? { PRACTICE_PHOTO_MEMORY_FIX: "true" } : {}),
      ...(combo.heat
        ? {
          PRACTICE_HEAT_SCORING: "true",
          PRACTICE_HEAT_RESPONSE: "true",
          PRACTICE_PROBE_REMINDER: "true",
        }
        : {}),
    },
  };
  const fake = makeFake(options);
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
        practiceMode: combo.mode,
        turns: turnsFor(spec, combo.tail),
        ...(combo.mode === "game" ? { profileId: "practice_girl_004" } : {}),
      })),
    );
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  const calls: Observed["calls"] = [];
  // 聊天生成那幾發：system 是她的指令（有身份防線那一段）；評分器的不是。這些情境都
  // 不走 Haiku（沒有設模型路由）。
  assertEquals(fake.state.claudeCalls.length, 0);
  for (const call of fake.state.deepSeekCalls) {
    if (!String(call.messages[0]?.content ?? "").includes("身份防線")) continue;
    calls.push({
      length: call.messages.reduce((n, m) => n + m.content.length, 0),
      hash: await sha16(JSON.stringify(call.messages)),
    });
  }
  return {
    status: response.status,
    calls,
    response: await sha16(await response.text()),
    rpc: await sha16(
      JSON.stringify(fake.state.rpcCalls.map((c) => [c.fn, c.params])),
    ),
    rpcWithoutRefillRead: await sha16(
      JSON.stringify(
        fake.state.rpcCalls.filter((c) => c.fn !== REFILL_READ_RPC).map(
          (c) => [c.fn, c.params],
        ),
      ),
    ),
    refillReads:
      fake.state.rpcCalls.filter((c) => c.fn === REFILL_READ_RPC).length,
    skipped: lines.some((l) =>
      l.includes('"event":"practice_chat_succeeded"') &&
      l.includes('"selfConsistencySkipped":"prompt_budget"')
    ),
  };
}

const encode = (spec: Spec, seen: Observed) =>
  `${spec.k},${spec.m},${spec.n};${
    seen.calls.map((c) => `${c.length}:${c.hash}`).join(",")
  };${seen.response};${seen.rpc}`;

/** 找出讓第一發剛好是 `target` 個字的組法（只在印 golden 時用）。 */
async function specFor(
  combo: Combo,
  target: number,
  from: Spec,
): Promise<{ spec: Spec; seen: Observed }> {
  let spec = { ...from };
  for (let i = 0; i < 40; i++) {
    const seen = await observe(combo, spec);
    assertEquals(seen.status, 200, combo.name);
    const diff = target - seen.calls[0].length;
    if (diff === 0) return { spec, seen };
    const n = spec.n + diff;
    if (n >= 1 && n <= 500) {
      spec = { ...spec, n };
      continue;
    }
    // x 那一則調不夠：先動圖片檔名的個數（每個進指令約 23 個字），再不夠動整則。
    const m = spec.m +
      Math.sign(diff) * Math.max(1, Math.floor(Math.abs(diff) / 46));
    if (m >= 1 && m <= 83) spec = { ...spec, m, n: 250 };
    else spec = { k: spec.k + Math.sign(diff), m: 42, n: 250 };
  }
  throw new Error(`找不到 ${combo.name} @ ${target}`);
}

Deno.test({
  name:
    "指令長度基準 golden：在基準 commit 上印（只在 SELF_LIMIT_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const combo of combos()) {
      let from: Spec = { k: 34, m: 66, n: 250 };
      for (const target of targets()) {
        const { spec, seen } = await specFor(combo, target, from);
        from = spec;
        rows.push(
          `  [${JSON.stringify(`${combo.name}@${target}`)}, ${
            JSON.stringify(encode(spec, seen))
          }],`,
        );
      }
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "指令長度（對照基準開關開著）：新版每一發 ≤ max(80,300, 基準開著同一發)；整份退回的每一格，每一發的 messages、發數、Response、RPC 都跟基準開著逐位元組相同——三種模式 × 說話習慣 × 照片修正 × 第 1 刀會改指令的兩種情境，加三種有第二發的情境與升溫開關開著的兩種，門檻與上限前後逐格",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 這兩個模組基準樹上沒有（或沒有這幾個 export），所以用變數路徑動態載入：這個檔
    // 複製到基準樹上照樣過型別檢查，印 golden 時也走不到這裡。
    const promptModule = "./prompt.ts";
    const goldenModule = "./self_consistency_prompt_limit_baseline_golden.ts";
    const prompt = await import(promptModule);
    assertEquals(prompt.CHAT_PROMPT_MAX_CHARS, MAX_CHARS);
    assertEquals(prompt.CHAT_PROMPT_RETRY_RESERVE_CHARS, RESERVE_CHARS);
    const golden: Map<string, string> = (await import(goldenModule))
      .SELF_CONSISTENCY_PROMPT_LIMIT_BASELINE_GOLDEN;
    const all = combos();
    assertEquals(all.length, 3 * 2 * 2 * 2 + 3 + 2);
    assertEquals(golden.size, all.length * targets().length);
    let cells = 0, skippedCells = 0, keptCells = 0, extraCalls = 0;
    for (const combo of all) {
      let comboSkipped = 0, comboKept = 0;
      for (const target of targets()) {
        const at = `${combo.name}@${target}`;
        const row = golden.get(at);
        assert(row !== undefined, `golden 缺 ${at}`);
        const [specText, callsText, response, rpc] = row.split(";");
        const [k, m, n] = specText.split(",").map(Number);
        const base = callsText.split(",").map((c: string) => {
          const [length, hash] = c.split(":");
          return { length: Number(length), hash };
        });
        assertEquals(base[0].length, target, at);
        const now = await observe(combo, { k, m, n });
        assertEquals(now.status, 200, at);
        // (1) 每一發都不超過 max(上限, 基準開著同一發)；多打的那一發看基準最長的那一發。
        const baseLongest = Math.max(...base.map((c) => c.length));
        for (const [i, call] of now.calls.entries()) {
          const bound = Math.max(
            MAX_CHARS,
            i < base.length ? base[i].length : baseLongest,
          );
          assert(
            call.length <= bound,
            `${at} / 第 ${i + 1} 發 ${call.length} > ${bound}`,
          );
        }
        if (now.calls.length > base.length) extraCalls++;
        // 讀待補：升溫計分開著的情境（新手與 Game 的 chat）每一格剛好讀 1 次，其餘 0 次。
        assertEquals(now.refillReads, combo.heat ? 1 : 0, `${at} / 讀待補`);
        // (2) 整份退回：跟基準開著逐位元組相同。唯一的例外是升溫計分開著的情境多讀的那
        // 一次待補（基準樹沒有「小失誤補得快」）：拿掉那一筆之後，其餘每一筆 RPC 的順序與
        // 參數都跟基準相同。升溫沒開的情境不過濾。
        if (now.skipped) {
          assertEquals(now.calls, base, at);
          assertEquals(now.response, response, at);
          assertEquals(
            combo.heat ? now.rpcWithoutRefillRead : now.rpc,
            rpc,
            at,
          );
          comboSkipped++;
        } else {
          // 沒退回：新版的原始指令一定在門檻內。
          assert(
            now.calls[0].length <= LIMIT,
            `${at} / ${now.calls[0].length}`,
          );
          comboKept++;
        }
        // 基準已經貼近上限的那一段（主審重現的 80,284–80,303）一定是整份退回。
        if (target >= MAX_CHARS - 16) assert(now.skipped, at);
        cells++;
      }
      // 每個情境兩邊都掃到：有照常用新版指令的格，也有整份退回的格。
      assert(comboSkipped > 0 && comboKept > 0, combo.name);
      skippedCells += comboSkipped;
      keptCells += comboKept;
    }
    assert(extraCalls > 0, "她賴掉的情境在沒退回的格應該多打一發重寫");
    console.log(
      `指令長度對照基準：${all.length} 個情境、${cells} 格；整份退回 ${skippedCells} 格（逐位元組等於基準開著）、照常 ${keptCells} 格、多打一發重寫 ${extraCalls} 格`,
    );
  },
});
