// 生活圈 DeepSeek 花費估算與 D27 保險絲的自測（零網路、零真 DB）。
//
// 這支在部署前關卡（tools/ci/edge-contract-tests.sh）裡跑，所以刻意不讀 docs/：
// 只改規格、直推 main 時不會跑 Edge 測試，要等下一次 Edge 部署才紅，通用函式會
// 一起卡住。規格 11A.1 的單價與尖峰時段、11A.2 的成本表，這裡照抄成字面常數逐格
// 釘住；改單價時，`_shared/model_pricing.ts`、這支測試與規格要一起改。
// 花費帳本與 RPC 的名字讀 M1 migration 原文比對（migration 套用後就不會再改）。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  DEEPSEEK_FLASH_PRICING,
  estimateDeepSeekCostUsd,
} from "../_shared/model_pricing.ts";
import {
  CIRCLE_COST_DAY_COLUMN,
  CIRCLE_COST_FUSE_ENV,
  CIRCLE_COST_MISSING_USAGE_USD,
  CIRCLE_COST_READ_TIMEOUT_MS,
  CIRCLE_COST_RPC,
  CIRCLE_COST_SPENT_COLUMN,
  CIRCLE_COST_TABLE,
  CIRCLE_COST_WRITE_TIMEOUT_MS,
  DEEPSEEK_PEAK_HOURS_TAIPEI,
  deepseekCostUsd,
  isDeepSeekPeak,
  parseCircleCostBudget,
  readCircleFuse,
  readCircleSpentUsdToday,
  recordCircleCall,
  recordCircleCost,
  taipeiDay,
} from "./circle_cost.ts";
import type { CostFuseSupabaseClient } from "./cost_fuse.ts";

const migration = await Deno.readTextFile(
  new URL(
    "../../migrations/20261130140000_practice_circle_global.sql",
    import.meta.url,
  ),
);

const P = DEEPSEEK_FLASH_PRICING;

/** 台北牆上時間 → UTC 瞬間（測試用）。 */
function taipei(iso: string): Date {
  return new Date(`${iso}+08:00`);
}

// ── 單價、尖峰時段、成本表：照抄規格，逐格釘住 ───────────────────────────────

Deno.test("單價照規格 11A.1：離峰 $0.15／$0.003／$0.60，尖峰剛好 ×2", () => {
  assertEquals(P, {
    offPeak: {
      inputCacheMissPerMTok: 0.15,
      inputCacheHitPerMTok: 0.003,
      outputPerMTok: 0.6,
    },
    peak: {
      inputCacheMissPerMTok: 0.3,
      inputCacheHitPerMTok: 0.006,
      outputPerMTok: 1.2,
    },
  });
  assertEquals(
    P.peak.inputCacheMissPerMTok,
    P.offPeak.inputCacheMissPerMTok * 2,
  );
  assertEquals(P.peak.inputCacheHitPerMTok, P.offPeak.inputCacheHitPerMTok * 2);
  assertEquals(P.peak.outputPerMTok, P.offPeak.outputPerMTok * 2);
});

Deno.test("尖峰時段照規格 11A.1：台北 09–12、14–18 點，也就是 UTC 01–04、06–10 點", () => {
  assertEquals(DEEPSEEK_PEAK_HOURS_TAIPEI, [[9, 12], [14, 18]]);
  assertEquals(
    DEEPSEEK_PEAK_HOURS_TAIPEI.flat().map((hour) => hour - 8),
    [1, 4, 6, 10],
  );
});

/**
 * 規格 11A.2 的每次呼叫成本表，照抄：
 * [呼叫, 輸入 tokens, 輸出 tokens, 全離峰, 混合（尖峰 40%）, 全尖峰, 混合＋輸入快取一半]。
 */
const SPEC_11A2_ROWS: ReadonlyArray<
  readonly [string, number, number, number, number, number, number]
> = [
  ["路人貼文（一般）", 1_300, 100, 0.000255, 0.000357, 0.00051, 0.000223],
  ["路人貼文（長文故事）", 1_300, 260, 0.000351, 0.000491, 0.000702, 0.000358],
  ["留言串一波（熱度 0–2）", 1_600, 400, 0.00048, 0.000672, 0.00096, 0.000507],
  ["留言串一波（熱度 3）", 1_800, 700, 0.00069, 0.000966, 0.00138, 0.000781],
  ["審稿", 900, 40, 0.000159, 0.000223, 0.000318, 0.00013],
  ["AI 回覆", 1_300, 60, 0.000231, 0.000323, 0.000462, 0.00019],
  ["她的貼文（既有，參考）", 1_050, 70, 0.000199, 0.000279, 0.000399, 0.000171],
];

function uncachedCost(
  input: number,
  output: number,
  pricing: typeof P.offPeak,
): number {
  return estimateDeepSeekCostUsd({
    promptCacheMissTokens: input,
    promptCacheHitTokens: 0,
    completionTokens: output,
  }, pricing);
}

Deno.test("規格 11A.2 的成本表，四欄都用這裡的單價與公式算得出來", () => {
  // 表上四捨五入到 6 位小數（她的貼文全離峰是 0.0001995，表上寫 0.000199），
  // 所以容許最多半個單位的差。
  const close = (actual: number, expected: number, label: string) =>
    assert(
      Math.abs(actual - expected) <= 5e-7 + 1e-12,
      `${label}：算出 ${actual}，表上 ${expected}`,
    );
  for (
    const [name, input, output, offPeak, mixed, peak, mixedHalfCache]
      of SPEC_11A2_ROWS
  ) {
    const halfCached = {
      promptCacheMissTokens: input / 2,
      promptCacheHitTokens: input / 2,
      completionTokens: output,
    };
    const off = uncachedCost(input, output, P.offPeak);
    const on = uncachedCost(input, output, P.peak);
    close(off, offPeak, `${name} 全離峰`);
    close(on, peak, `${name} 全尖峰`);
    // 表上的「混合」是尖峰 40%。
    close(0.6 * off + 0.4 * on, mixed, `${name} 混合`);
    close(
      0.6 * estimateDeepSeekCostUsd(halfCached, P.offPeak) +
        0.4 * estimateDeepSeekCostUsd(halfCached, P.peak),
      mixedHalfCache,
      `${name} 混合＋快取一半`,
    );
  }
});

Deno.test("沒有用量時的保守估值，不低於 11A.2 任何一種呼叫的全尖峰成本", () => {
  const maxPeak = Math.max(
    ...SPEC_11A2_ROWS.map(([, input, output]) =>
      uncachedCost(input, output, P.peak)
    ),
  );
  assert(
    CIRCLE_COST_MISSING_USAGE_USD >= maxPeak,
    `${CIRCLE_COST_MISSING_USAGE_USD} < ${maxPeak}`,
  );
  assert(CIRCLE_COST_MISSING_USAGE_USD < maxPeak * 1.1, "估值不要高到離譜");
});

Deno.test("isDeepSeekPeak：台北平日的兩段尖峰，邊界左閉右開；週末全天離峰", () => {
  const cases: [string, boolean][] = [
    ["2026-11-30T08:59:59", false], // 週一
    ["2026-11-30T09:00:00", true],
    ["2026-11-30T11:59:59", true],
    ["2026-11-30T12:00:00", false],
    ["2026-11-30T13:59:59", false],
    ["2026-11-30T14:00:00", true],
    ["2026-11-30T17:59:59", true],
    ["2026-11-30T18:00:00", false],
    ["2026-11-30T23:30:00", false],
    ["2026-12-04T17:30:00", true], // 週五
    ["2026-12-05T10:00:00", false], // 週六
    ["2026-12-06T15:00:00", false], // 週日
  ];
  for (const [wall, expected] of cases) {
    assertEquals(isDeepSeekPeak(taipei(wall)), expected, wall);
  }
});

Deno.test("taipeiDay：台北午夜切日（UTC 16:00）", () => {
  assertEquals(taipeiDay(new Date("2026-11-30T15:59:59Z")), "2026-11-30");
  assertEquals(taipeiDay(new Date("2026-11-30T16:00:00Z")), "2026-12-01");
  assertEquals(taipeiDay(taipei("2026-12-01T00:00:00")), "2026-12-01");
});

Deno.test("deepseekCostUsd：同樣用量，尖峰是離峰的兩倍；快取命中比未命中便宜 50 倍", () => {
  const usage = {
    promptCacheMissTokens: 800,
    promptCacheHitTokens: 500,
    completionTokens: 100,
  };
  const off = deepseekCostUsd(usage, taipei("2026-11-30T20:00:00"));
  const on = deepseekCostUsd(usage, taipei("2026-11-30T10:00:00"));
  assertEquals(off, (800 * 0.15 + 500 * 0.003 + 100 * 0.6) / 1_000_000);
  assert(Math.abs(on - off * 2) < 1e-15);
  assertEquals(
    P.offPeak.inputCacheMissPerMTok / P.offPeak.inputCacheHitPerMTok,
    50,
  );
});

Deno.test("旗標：名字照規格 13.3；空、未設、非正數、非數字一律關", () => {
  assertEquals(CIRCLE_COST_FUSE_ENV, "CIRCLE_DEEPSEEK_DAILY_USD");
  for (
    const raw of [undefined, "", "  ", "0", "-1", "abc", "NaN", "Infinity"]
  ) {
    assertEquals(parseCircleCostBudget(raw), null, JSON.stringify(raw));
  }
  assertEquals(parseCircleCostBudget("3"), 3);
  assertEquals(parseCircleCostBudget(" 6 "), 6);
});

Deno.test("花費帳本與 RPC 的名字跟 M1 migration 一致（名字一漂移，保險絲就永遠 fail-open）", () => {
  const tableStart = migration.indexOf(
    `CREATE TABLE IF NOT EXISTS public.${CIRCLE_COST_TABLE} (`,
  );
  assert(tableStart >= 0, `migration 沒有 ${CIRCLE_COST_TABLE}`);
  const tableDef = migration.slice(
    tableStart,
    migration.indexOf("\n);", tableStart),
  );
  assert(
    new RegExp(`^\\s+${CIRCLE_COST_DAY_COLUMN}\\s+DATE\\s+PRIMARY KEY`, "m")
      .test(tableDef),
    "日期欄",
  );
  assert(
    new RegExp(`^\\s+${CIRCLE_COST_SPENT_COLUMN}\\s+NUMERIC\\s+NOT NULL`, "m")
      .test(tableDef),
    "花費欄",
  );
  assert(
    new RegExp(
      `CREATE OR REPLACE FUNCTION public\\.${CIRCLE_COST_RPC}\\(\\s*p_day DATE,\\s*p_usd NUMERIC\\s*\\)\\s*RETURNS NUMERIC`,
    ).test(migration),
    "RPC 簽名",
  );
  assert(
    migration.includes(
      `GRANT SELECT ON TABLE public.${CIRCLE_COST_TABLE} TO service_role;`,
    ),
    "service_role 直接讀帳本",
  );
  assert(
    migration.includes(
      `GRANT EXECUTE ON FUNCTION public.${CIRCLE_COST_RPC}(DATE, NUMERIC) TO service_role;`,
    ),
    "service_role 執行 RPC",
  );
});

// ── fake client ─────────────────────────────────────────────────────────────

interface FakeCalls {
  selects: Array<
    { table: string; columns: string; column: string; day: unknown }
  >;
  rpcs: Array<{ fn: string; params: Record<string, unknown> }>;
}

function fakeClient(opts: {
  row?: Record<string, unknown> | null;
  selectError?: string;
  selectThrows?: boolean;
  rpcData?: unknown;
  rpcError?: string;
  rpcThrows?: boolean;
} = {}): { client: CostFuseSupabaseClient; calls: FakeCalls } {
  const calls: FakeCalls = { selects: [], rpcs: [] };
  const client: CostFuseSupabaseClient = {
    from(table: string) {
      return {
        select(columns: string) {
          let column = "";
          let day: unknown;
          const builder = {
            eq(name: string, value: unknown) {
              column = name;
              day = value;
              return builder;
            },
            maybeSingle() {
              calls.selects.push({ table, columns, column, day });
              if (opts.selectThrows) throw new Error("boom");
              return Promise.resolve(
                opts.selectError
                  ? { data: null, error: { message: opts.selectError } }
                  : { data: opts.row ?? null, error: null },
              );
            },
          };
          return builder;
        },
      };
    },
    rpc(fn: string, params: Record<string, unknown>) {
      calls.rpcs.push({ fn, params });
      if (opts.rpcThrows) throw new Error("boom");
      return Promise.resolve(
        opts.rpcError
          ? { data: null, error: { message: opts.rpcError } }
          : { data: opts.rpcData ?? null, error: null },
      );
    },
  };
  return { client, calls };
}

/**
 * 數讀寫次數的 client：保險絲關時不得讀寫 DB（鐵則 3）。用次數斷言，不靠丟錯，因為
 * 受測函式會吞掉 DB 的例外，丟錯的假 client 抓不到違規（#134 主審 P2）。
 */
function countingClient(): {
  client: CostFuseSupabaseClient;
  counts: { reads: number; writes: number };
} {
  const counts = { reads: 0, writes: 0 };
  const client: CostFuseSupabaseClient = {
    from(_table: string) {
      counts.reads++;
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
      };
      return builder;
    },
    rpc() {
      counts.writes++;
      return Promise.resolve({ data: 1, error: null });
    },
  };
  return { client, counts };
}

/** 永不 settle 的 client：只有死線能讓呼叫回來。 */
function stuckClient(): CostFuseSupabaseClient {
  const stuck = () => new Promise(() => {});
  return {
    from(_table: string) {
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: stuck,
      };
      return builder;
    },
    // deno-lint-ignore no-explicit-any
    rpc: stuck as any,
  };
}

async function warnsOf(fn: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) =>
    lines.push(args.map((a) => String(a)).join(" "));
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return lines;
}

const USAGE = {
  promptCacheMissTokens: 1_000,
  promptCacheHitTokens: 300,
  completionTokens: 120,
};

// ── readCircleFuse ──────────────────────────────────────────────────────────

Deno.test("readCircleFuse：旗標關＝完全不讀 DB、沒燒斷", async () => {
  const { client, counts } = countingClient();
  assertEquals(
    await readCircleFuse({
      supabase: client,
      budgetUsd: null,
      now: new Date(),
    }),
    { budgetUsd: null, spentUsd: null, blown: false },
  );
  assertEquals(counts, { reads: 0, writes: 0 });
});

Deno.test("readCircleFuse：讀台北日那一列；到達預算就算燒斷（>=）", async () => {
  const now = new Date("2026-11-30T16:30:00Z"); // 台北 12/01 00:30
  const under = fakeClient({ row: { spent_usd: "2.99" } });
  assertEquals(
    await readCircleFuse({ supabase: under.client, budgetUsd: 3, now }),
    { budgetUsd: 3, spentUsd: 2.99, blown: false },
  );
  assertEquals(under.calls.selects, [{
    table: CIRCLE_COST_TABLE,
    columns: CIRCLE_COST_SPENT_COLUMN,
    column: CIRCLE_COST_DAY_COLUMN,
    day: "2026-12-01",
  }]);
  const at = fakeClient({ row: { spent_usd: 3 } });
  assertEquals(
    (await readCircleFuse({ supabase: at.client, budgetUsd: 3, now })).blown,
    true,
  );
  const empty = fakeClient({ row: null });
  assertEquals(
    await readCircleFuse({ supabase: empty.client, budgetUsd: 3, now }),
    { budgetUsd: 3, spentUsd: 0, blown: false },
  );
});

Deno.test("readCircleFuse：DB 錯誤、丟例外、髒值都 fail-open（沒燒斷）＋ 一行 warn", async () => {
  for (
    const opts of [
      { selectError: "permission denied" },
      { selectThrows: true },
      { row: { spent_usd: "abc" } },
    ]
  ) {
    const { client } = fakeClient(opts);
    let status = null as Awaited<ReturnType<typeof readCircleFuse>> | null;
    const warns = await warnsOf(async () => {
      status = await readCircleFuse({
        supabase: client,
        budgetUsd: 3,
        now: new Date(),
      });
    });
    assertEquals(
      status,
      { budgetUsd: 3, spentUsd: null, blown: false },
      JSON.stringify(opts),
    );
    assertEquals(warns.length, 1);
    assert(warns[0].includes("practice_circle_cost_read_failed"));
  }
});

Deno.test("預算不是有限的正數就當成關：不碰 DB、不燒斷、不記帳（呼叫端傳錯也不會變成永遠停生成）", async () => {
  const { client, counts } = countingClient();
  for (const budgetUsd of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assertEquals(
      await readCircleFuse({
        supabase: client,
        budgetUsd,
        now: new Date(),
      }),
      { budgetUsd: null, spentUsd: null, blown: false },
      String(budgetUsd),
    );
    assertEquals(
      await recordCircleCall({
        supabase: client,
        budgetUsd,
        usage: USAGE,
        calledAt: new Date(),
      }),
      null,
      String(budgetUsd),
    );
  }
  assertEquals(counts, { reads: 0, writes: 0 });
});

Deno.test("時間無效時不丟錯、不碰 DB：讀端當成沒燒斷，寫端回 null，各記一行 warn", async () => {
  const invalid = new Date(Number.NaN);
  const { client, counts } = countingClient();
  let status = null as Awaited<ReturnType<typeof readCircleFuse>> | null;
  let record: unknown = 0;
  const warns = await warnsOf(async () => {
    status = await readCircleFuse({
      supabase: client,
      budgetUsd: 3,
      now: invalid,
    });
    record = await recordCircleCall({
      supabase: client,
      budgetUsd: 3,
      usage: USAGE,
      calledAt: invalid,
    });
  });
  assertEquals(status, { budgetUsd: 3, spentUsd: null, blown: false });
  assertEquals(record, null);
  assertEquals(counts, { reads: 0, writes: 0 });
  assertEquals(warns.length, 2);
  assert(warns[0].includes("practice_circle_cost_read_failed"));
  assert(warns[1].includes("practice_circle_cost_write_failed"));
});

Deno.test("readCircleSpentUsdToday：撞死線 → null ＋ onTimeout 響一次", async () => {
  let timeouts = 0;
  let result: number | null = 0;
  const warns = await warnsOf(async () => {
    result = await readCircleSpentUsdToday(
      stuckClient(),
      "2026-12-01",
      () => timeouts++,
    );
  });
  assertEquals(result, null);
  assertEquals(timeouts, 1);
  assert(warns[0].includes("circle_cost_timeout"));
});

// ── recordCircleCall ────────────────────────────────────────────────────────

Deno.test("recordCircleCall：旗標關＝完全不寫 DB", async () => {
  const { client, counts } = countingClient();
  assertEquals(
    await recordCircleCall({
      supabase: client,
      budgetUsd: null,
      usage: USAGE,
      calledAt: new Date(),
    }),
    null,
  );
  assertEquals(counts, { reads: 0, writes: 0 });
});

Deno.test("逾時回呼丟錯也不讓保險絲丟錯：照樣回 fail-open 的結果（#134 主審 P2）", async () => {
  const boom = () => {
    throw new Error("telemetry down");
  };
  let read: unknown = 0;
  let write: unknown = 0;
  let fuse = null as Awaited<ReturnType<typeof readCircleFuse>> | null;
  const warns = await warnsOf(async () => {
    read = await readCircleSpentUsdToday(stuckClient(), "2026-12-01", boom);
    write = await recordCircleCost(stuckClient(), "2026-12-01", 0.5, boom);
    fuse = await readCircleFuse({
      supabase: stuckClient(),
      budgetUsd: 3,
      now: new Date(),
      onTimeout: boom,
    });
  });
  assertEquals(read, null);
  assertEquals(write, null);
  assertEquals(fuse, { budgetUsd: 3, spentUsd: null, blown: false });
  assert(
    warns.some((w) => w.includes("practice_circle_cost_on_timeout_failed")),
  );
});

Deno.test("recordCircleCall：用呼叫時間的台北日與尖峰價記帳，回傳累加前後與有沒有跨過預算", async () => {
  const calledAt = taipei("2026-11-30T10:00:00"); // 週一尖峰
  const usd = deepseekCostUsd(USAGE, calledAt);
  assertEquals(usd, estimateDeepSeekCostUsd(USAGE, P.peak));
  const { client, calls } = fakeClient({ rpcData: 1 + usd / 2 });
  const record = await recordCircleCall({
    supabase: client,
    budgetUsd: 1,
    usage: USAGE,
    calledAt,
  });
  assertEquals(calls.rpcs, [{
    fn: CIRCLE_COST_RPC,
    params: { p_day: "2026-11-30", p_usd: usd },
  }]);
  assert(record);
  assertEquals(
    record.crossed,
    true,
    "累加前低於預算、累加後到達預算＝剛好跨過",
  );
  assertEquals(record.after, 1 + usd / 2);

  const later = fakeClient({ rpcData: 1 + usd * 2 });
  assertEquals(
    (await recordCircleCall({
      supabase: later.client,
      budgetUsd: 1,
      usage: USAGE,
      calledAt,
    }))
      ?.crossed,
    false,
    "已經超過預算之後不再算跨過（一天最多一次）",
  );

  const exact = fakeClient({ rpcData: 1 });
  assertEquals(
    (await recordCircleCall({
      supabase: exact.client,
      budgetUsd: 1,
      usage: USAGE,
      calledAt,
    }))
      ?.crossed,
    true,
    "累加後剛好等於預算也算跨過（到達就燒斷，同 shouldDegrade 的 >=）",
  );
});

Deno.test("recordCircleCall：台北午夜後的離峰呼叫，記在台北的新一天、用離峰價", async () => {
  // 台北 12/01（週二）00:30，UTC 還是 11/30；跟上一個測試的尖峰案例合起來，
  // 日期或計價時間只要沒用 calledAt，總有一個會紅。
  const calledAt = new Date("2026-11-30T16:30:00Z");
  const usd = estimateDeepSeekCostUsd(USAGE, P.offPeak);
  const { client, calls } = fakeClient({ rpcData: 0.5 });
  const record = await recordCircleCall({
    supabase: client,
    budgetUsd: 3,
    usage: USAGE,
    calledAt,
  });
  assertEquals(calls.rpcs, [{
    fn: CIRCLE_COST_RPC,
    params: { p_day: "2026-12-01", p_usd: usd },
  }]);
  assertEquals(record?.usd, usd);
  assertEquals(record?.crossed, false);
});

Deno.test("recordCircleCall：沒有用量 → 記保守估值 ＋ 一行 warn；用量是 0 → 不打 RPC", async () => {
  const calledAt = new Date("2026-11-30T16:30:00Z"); // 台北 12/01
  const { client, calls } = fakeClient({ rpcData: 1 });
  let record = null as Awaited<ReturnType<typeof recordCircleCall>>;
  const warns = await warnsOf(async () => {
    record = await recordCircleCall({
      supabase: client,
      budgetUsd: 3,
      usage: null,
      calledAt,
    });
  });
  assertEquals(warns.length, 1);
  assert(warns[0].includes("practice_circle_cost_usage_missing"));
  assertEquals(calls.rpcs, [{
    fn: CIRCLE_COST_RPC,
    params: { p_day: "2026-12-01", p_usd: CIRCLE_COST_MISSING_USAGE_USD },
  }]);
  assertEquals(record?.usd, CIRCLE_COST_MISSING_USAGE_USD);

  const zero = fakeClient({ rpcData: 1 });
  assertEquals(
    await recordCircleCall({
      supabase: zero.client,
      budgetUsd: 3,
      usage: {
        promptCacheMissTokens: 0,
        promptCacheHitTokens: 0,
        completionTokens: 0,
      },
      calledAt,
    }),
    null,
  );
  assertEquals(zero.calls.rpcs.length, 0);
});

Deno.test("recordCircleCost：RPC 回純量、陣列、單欄物件都吃得下；錯誤與髒回傳一律 null ＋ warn", async () => {
  for (
    const rpcData of [1.5, [1.5], [{ add_practice_circle_cost: "1.5" }], {
      total: 1.5,
    }]
  ) {
    const { client } = fakeClient({ rpcData });
    assertEquals(
      (await recordCircleCost(client, "2026-12-01", 0.5))?.after,
      1.5,
      JSON.stringify(rpcData),
    );
  }
  for (
    const opts of [
      { rpcError: "boom" },
      { rpcThrows: true },
      { rpcData: "not-a-number" },
      { rpcData: { a: 1, b: 2 } },
    ]
  ) {
    const { client } = fakeClient(opts);
    let result: unknown = 0;
    const warns = await warnsOf(async () => {
      result = await recordCircleCost(client, "2026-12-01", 0.5);
    });
    assertEquals(result, null, JSON.stringify(opts));
    assert(warns[0].includes("practice_circle_cost_write_failed"));
  }
});

Deno.test("recordCircleCost：撞死線 → null ＋ onTimeout 響一次；讀的死線比寫緊", async () => {
  let timeouts = 0;
  const warns = await warnsOf(async () => {
    assertEquals(
      await recordCircleCost(
        stuckClient(),
        "2026-12-01",
        0.5,
        () => timeouts++,
      ),
      null,
    );
  });
  assertEquals(timeouts, 1);
  assert(warns[0].includes("circle_cost_timeout"));
  assert(CIRCLE_COST_READ_TIMEOUT_MS < CIRCLE_COST_WRITE_TIMEOUT_MS);
});
