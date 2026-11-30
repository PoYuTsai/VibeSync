// 生活圈 DeepSeek 花費估算與 D27 保險絲的自測（零網路、零真 DB）。
//
// 單價與尖峰時段直接跟規格 11A.1 比對，規格 11A.2 的每次呼叫成本表也要用這裡的
// 公式算得出來：數字只在一邊改了，這支就會紅。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  DEEPSEEK_FLASH_PRICING,
  estimateDeepSeekCostUsd,
} from "../_shared/model_pricing.ts";
import {
  CIRCLE_COST_FUSE_ENV,
  CIRCLE_COST_READ_TIMEOUT_MS,
  CIRCLE_COST_RPC,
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

const spec = await Deno.readTextFile(
  new URL(
    "../../../docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md",
    import.meta.url,
  ),
);

const P = DEEPSEEK_FLASH_PRICING;

/** 台北牆上時間 → UTC 瞬間（測試用）。 */
function taipei(iso: string): Date {
  return new Date(`${iso}+08:00`);
}

// ── 單價、尖峰時段：跟規格對 ──────────────────────────────────────────────────

Deno.test("單價跟規格 11A.1 一致：離峰三格、尖峰剛好 ×2", () => {
  const offPeak = spec.match(
    /輸入（快取未命中）\$([\d.]+)／百萬 tokens；輸入（快取命中）\$([\d.]+)；輸出 \$([\d.]+)/,
  );
  assert(offPeak, "規格 11A.1 找不到離峰單價");
  assertEquals(offPeak.slice(1).map(Number), [
    P.offPeak.inputCacheMissPerMTok,
    P.offPeak.inputCacheHitPerMTok,
    P.offPeak.outputPerMTok,
  ]);
  const peak = spec.match(/全部 ×2：\$([\d.]+)／\$([\d.]+)／\$([\d.]+)/);
  assert(peak, "規格 11A.1 找不到尖峰單價");
  assertEquals(peak.slice(1).map(Number), [
    P.peak.inputCacheMissPerMTok,
    P.peak.inputCacheHitPerMTok,
    P.peak.outputPerMTok,
  ]);
  assertEquals(
    P.peak.inputCacheMissPerMTok,
    P.offPeak.inputCacheMissPerMTok * 2,
  );
  assertEquals(P.peak.inputCacheHitPerMTok, P.offPeak.inputCacheHitPerMTok * 2);
  assertEquals(P.peak.outputPerMTok, P.offPeak.outputPerMTok * 2);
});

Deno.test("尖峰時段跟規格 11A.1 一致：台北平日 09–12、14–18，也就是 UTC 01–04、06–10", () => {
  const taipeiHours = spec.match(/台北平日 (\d+)–(\d+) 點與 (\d+)–(\d+) 點/);
  assert(taipeiHours, "規格 11A.1 找不到台北尖峰時段");
  const [a, b, c, d] = taipeiHours.slice(1).map(Number);
  assertEquals(DEEPSEEK_PEAK_HOURS_TAIPEI, [[a, b], [c, d]]);
  const utcHours = spec.match(/尖峰是 UTC (\d+)–(\d+) 點與 (\d+)–(\d+) 點/);
  assert(utcHours, "規格 11A.1 找不到 UTC 尖峰時段");
  assertEquals(
    utcHours.slice(1).map(Number),
    DEEPSEEK_PEAK_HOURS_TAIPEI.flat().map((hour) => hour - 8),
  );
});

Deno.test("規格 11A.2 的每次呼叫成本表，四欄都用這裡的公式算得出來", () => {
  const section = spec.slice(
    spec.indexOf("### 11A.2 每次呼叫的 token 與成本"),
    spec.indexOf("### 11A.3"),
  );
  const rows = [
    ...section.matchAll(
      /^\| ([^|]+) \| ([\d,]+) \| ([\d,]+) \| \$([\d.]+) \| \$([\d.]+) \| \$([\d.]+) \| \$([\d.]+) \|$/gm,
    ),
  ];
  assert(rows.length >= 6, `只讀到 ${rows.length} 列`);
  // 表上四捨五入到 6 位小數（她的貼文全離峰是 0.0001995，表上寫 0.000199），
  // 所以容許最多半個單位的差。
  const close = (actual: number, expected: number, label: string) =>
    assert(
      Math.abs(actual - expected) <= 5e-7 + 1e-12,
      `${label}：算出 ${actual}，表上 ${expected}`,
    );
  for (const row of rows) {
    const [name, input, output] = [
      row[1].trim(),
      Number(row[2].replace(/,/g, "")),
      Number(row[3].replace(/,/g, "")),
    ];
    const [offPeak, mixed, peak, mixedHalfCache] = row.slice(4).map(Number);
    const uncached = {
      promptCacheMissTokens: input,
      promptCacheHitTokens: 0,
      completionTokens: output,
    };
    const halfCached = {
      promptCacheMissTokens: input / 2,
      promptCacheHitTokens: input / 2,
      completionTokens: output,
    };
    const off = estimateDeepSeekCostUsd(uncached, P.offPeak);
    const on = estimateDeepSeekCostUsd(uncached, P.peak);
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

Deno.test("旗標：名字跟規格 13.3 一致；空、未設、非正數、非數字一律關", () => {
  assertEquals(CIRCLE_COST_FUSE_ENV, "CIRCLE_DEEPSEEK_DAILY_USD");
  assert(spec.includes(`\`${CIRCLE_COST_FUSE_ENV}\``));
  for (
    const raw of [undefined, "", "  ", "0", "-1", "abc", "NaN", "Infinity"]
  ) {
    assertEquals(parseCircleCostBudget(raw), null, JSON.stringify(raw));
  }
  assertEquals(parseCircleCostBudget("3"), 3);
  assertEquals(parseCircleCostBudget(" 6 "), 6);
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

/** 一碰就紅的 client：旗標關時保險絲不得讀寫 DB（鐵則 3）。 */
const untouchable: CostFuseSupabaseClient = {
  from() {
    throw new Error("旗標關時不得讀 DB");
  },
  rpc() {
    throw new Error("旗標關時不得寫 DB");
  },
};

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
  assertEquals(
    await readCircleFuse({
      supabase: untouchable,
      budgetUsd: null,
      now: new Date(),
    }),
    { budgetUsd: null, spentUsd: null, blown: false },
  );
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
    columns: "spent_usd",
    column: "cost_date",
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
  assertEquals(
    await recordCircleCall({
      supabase: untouchable,
      budgetUsd: null,
      usage: USAGE,
      calledAt: new Date(),
    }),
    null,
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
});

Deno.test("recordCircleCall：沒有用量 → 不寫 DB ＋ 一行 warn；用量是 0 → 不打 RPC", async () => {
  const { client, calls } = fakeClient({ rpcData: 1 });
  const warns = await warnsOf(async () => {
    assertEquals(
      await recordCircleCall({
        supabase: client,
        budgetUsd: 3,
        usage: null,
        calledAt: new Date(),
      }),
      null,
    );
  });
  assert(warns[0].includes("practice_circle_cost_usage_missing"));
  assertEquals(
    await recordCircleCall({
      supabase: client,
      budgetUsd: 3,
      usage: {
        promptCacheMissTokens: 0,
        promptCacheHitTokens: 0,
        completionTokens: 0,
      },
      calledAt: new Date(),
    }),
    null,
  );
  assertEquals(calls.rpcs.length, 0);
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
