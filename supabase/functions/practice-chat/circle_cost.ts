// 生活圈的 DeepSeek 花費估算與每日保險絲（D27；規格 11A.8、13.3）。
//
// 比照 cost_fuse.ts 的三條鐵則：
// 1. **燒斷是降級不是報錯**：`readCircleFuse` 回 `blown: true` 時，呼叫端停掉
//    全域生成與 per-user 回覆生成；feed 照常讀既有內容，不進任何 throw 路徑。
// 2. **DB 讀寫失敗一律 fail-open**：當成沒燒斷、記一行 warn 就繼續。保險絲壞掉
//    的代價是多花一點錢，不是生活圈壞掉。
// 3. **旗標留空＝零 DB 讀寫**：`CIRCLE_DEEPSEEK_DAILY_USD` 空、未設、非正數時，
//    `readCircleFuse` 與 `recordCircleCall` 都不碰 DB。呼叫端直接傳 0、負數、NaN、
//    Infinity 也一樣當成關，不會變成「永遠燒斷」；時間無效時也不丟錯，照鐵則 2 處理。
//
// 跟 cost_fuse.ts 不同的地方：
// - 日界是**台北日**（D27：台北午夜重置），帳本是 M1 的 `practice_circle_daily_cost`。
// - 單價分尖峰與離峰，輸入分快取命中與未命中（`DEEPSEEK_FLASH_PRICING`）。
//
// 已知天花板（同 cost_fuse.ts，規格 11.3）：讀取與准入不原子。同時在途的生成都會
// 讀到同一個「還沒燒斷」，超支上限約是「同時在途的呼叫數 × 單次成本」，單次約
// $0.0003–0.0014（規格 11A.2）。全域生成另有 DB 帳本限制每日認領次數，金額有雙重
// 上限。日界以呼叫開始的時間決定：跨午夜的那一次整筆記在前一天。
// 拿不到用量時（回應沒有可靠的 usage、逾時）記一筆保守估值
// `CIRCLE_COST_MISSING_USAGE_USD`，不記成 0。HTTP 錯誤要不要記，由呼叫端決定。
import {
  DEEPSEEK_FLASH_PRICING,
  type DeepSeekTokenCounts,
  estimateDeepSeekCostUsd,
} from "../_shared/model_pricing.ts";
import {
  type CostFuseSupabaseClient,
  parseCostFuseBudget,
  shouldDegrade,
} from "./cost_fuse.ts";
import { logWarn } from "./logger.ts";

/** 旗標名：數值（USD／台北日）；空／未設／非正數＝關（規格 13.3）。 */
export const CIRCLE_COST_FUSE_ENV = "CIRCLE_DEEPSEEK_DAILY_USD";
/** M1 的花費帳本與累加 RPC；名字由 `circle_cost_test.ts` 對 migration 原文比對。 */
export const CIRCLE_COST_TABLE = "practice_circle_daily_cost";
export const CIRCLE_COST_DAY_COLUMN = "cost_date";
export const CIRCLE_COST_SPENT_COLUMN = "spent_usd";
export const CIRCLE_COST_RPC = "add_practice_circle_cost";

/**
 * 拿不到用量時每次呼叫記的保守估值（USD）：規格 11A.2 單次最貴的一列是
 * 「留言串一波（熱度 3）」全尖峰 $0.00138，往上取到 $0.0014。
 */
export const CIRCLE_COST_MISSING_USAGE_USD = 0.0014;

/** DB 逾時：讀擋在生成前面，所以比寫緊（同 cost_fuse.ts）。逾時＝fail-open。 */
export const CIRCLE_COST_READ_TIMEOUT_MS = 1_500;
export const CIRCLE_COST_WRITE_TIMEOUT_MS = 2_500;

/**
 * DeepSeek 尖峰時段（台北時間，左閉右開，只算平日週一到週五）：09–12 點與 14–18 點，
 * 也就是 UTC 01–04 點與 06–10 點（規格 11A.1）。尖峰單價是離峰的 2 倍。
 * 這兩段的 UTC 日期跟台北日期相同，所以看台北的星期幾就等於看 UTC 的星期幾。
 * 2026-11-30 Eric 方對過官方價格頁（#134）：週一到週五才有尖峰，週末全天離峰。官方
 * 另外寫中國國定假日整天算離峰，這裡不處理，那幾天只會估高。
 */
export const DEEPSEEK_PEAK_HOURS_TAIPEI: ReadonlyArray<
  readonly [number, number]
> = [
  [9, 12],
  [14, 18],
];

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 把瞬間平移成「台北牆上時間」，之後一律用 getUTC* 讀（台灣沒有日光節約時間）。 */
function taipeiWallClock(now: Date): Date {
  return new Date(now.getTime() + TAIPEI_OFFSET_MS);
}

/** 旗標字串 → 每日預算（USD），規則同 `PRACTICE_COST_FUSE_DAILY_USD`。 */
export function parseCircleCostBudget(raw: string | undefined): number | null {
  return parseCostFuseBudget(raw);
}

/** 帳本日界：台北日（YYYY-MM-DD）。 */
export function taipeiDay(now: Date): string {
  return taipeiWallClock(now).toISOString().slice(0, 10);
}

/** 這個瞬間是不是 DeepSeek 尖峰（見 `DEEPSEEK_PEAK_HOURS_TAIPEI`）。 */
export function isDeepSeekPeak(now: Date): boolean {
  const wall = taipeiWallClock(now);
  const weekday = wall.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const hour = wall.getUTCHours();
  return DEEPSEEK_PEAK_HOURS_TAIPEI.some(([start, end]) =>
    hour >= start && hour < end
  );
}

/** 一次 DeepSeek 呼叫的估算花費（USD）：依呼叫開始時間選尖峰或離峰單價。 */
export function deepseekCostUsd(
  usage: DeepSeekTokenCounts,
  calledAt: Date,
): number {
  return estimateDeepSeekCostUsd(
    usage,
    isDeepSeekPeak(calledAt)
      ? DEEPSEEK_FLASH_PRICING.peak
      : DEEPSEEK_FLASH_PRICING.offPeak,
  );
}

// ── DB：讀今天的花費、累加 ──────────────────────────────────────────────────

/** 給 promise 加死線；逾時就 reject，呼叫端一律走 fail-open（同 cost_fuse.ts）。 */
async function withDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        handle = setTimeout(
          () => reject(new Error("circle_cost_timeout")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (handle !== undefined) clearTimeout(handle);
  }
}

interface DbResult {
  data: unknown;
  error: { message: string } | null;
}

/**
 * 逾時時通知呼叫端（telemetry 用）。回呼本身丟錯也不能讓保險絲跟著丟錯：吞掉、記一行
 * warn，照樣回 fail-open 的結果（#134 主審 P2）。
 */
function notifyTimeout(onTimeout: (() => void) | undefined): void {
  try {
    onTimeout?.();
  } catch (e) {
    logWarn("practice_circle_cost_on_timeout_failed", {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

/** 髒值（null／字串亂碼／NaN）一律當成讀不到。 */
function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** RPC 回傳可能是純量、單元素陣列或單欄物件（PostgREST 三種形狀）。 */
function scalarFromRpc(data: unknown): number | null {
  const first = Array.isArray(data) ? data[0] : data;
  if (first !== null && typeof first === "object") {
    const values = Object.values(first as Record<string, unknown>);
    return values.length === 1 ? finiteNumber(values[0]) : null;
  }
  return finiteNumber(first);
}

/** 今天（台北日）已經花掉多少 USD。沒有列＝0；讀不到一律 null（呼叫端 fail-open）。 */
export async function readCircleSpentUsdToday(
  supabase: CostFuseSupabaseClient,
  day: string,
  /** 逾時（不是一般 DB 錯誤）時響一次，供呼叫端記 telemetry。 */
  onTimeout?: () => void,
): Promise<number | null> {
  try {
    const { data, error } = await withDeadline<DbResult>(
      supabase
        .from(CIRCLE_COST_TABLE)
        .select(CIRCLE_COST_SPENT_COLUMN)
        .eq(CIRCLE_COST_DAY_COLUMN, day)
        .maybeSingle(),
      CIRCLE_COST_READ_TIMEOUT_MS,
    );
    if (error) {
      logWarn("practice_circle_cost_read_failed", {
        day,
        error: error.message,
      });
      return null;
    }
    if (data === null || data === undefined) return 0;
    // PostgREST 的 numeric 可能回字串。
    const spent = finiteNumber(
      (data as Record<string, unknown>)[CIRCLE_COST_SPENT_COLUMN],
    );
    if (spent === null) {
      logWarn("practice_circle_cost_read_failed", {
        day,
        error: "invalid_spent_usd",
      });
      return null;
    }
    return spent;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message === "circle_cost_timeout") notifyTimeout(onTimeout);
    logWarn("practice_circle_cost_read_failed", { day, error: message });
    return null;
  }
}

/**
 * 把一筆花費累加進今天，回傳 `{ usd, before, after }`。
 * 注意：死線不會取消底層的 DB 請求，逾時回 null 時那一筆仍可能已經寫進去；呼叫端
 * 不要把逾時當成「沒寫進去」重送（#134 主審的殘餘風險）。`after` 來自單一 statement
 * 的 upsert（`add_practice_circle_cost`），所以 `before < budget <= after` 可以判斷
 * 「這一次剛好跨過門檻」。`usd <= 0` 時完全不打 RPC；失敗一律回 null ＋ 一行 warn。
 */
export async function recordCircleCost(
  supabase: CostFuseSupabaseClient,
  day: string,
  usd: number,
  onTimeout?: () => void,
): Promise<{ usd: number; before: number; after: number } | null> {
  if (!(usd > 0)) return null;
  try {
    const { data, error } = await withDeadline(
      supabase.rpc(CIRCLE_COST_RPC, { p_day: day, p_usd: usd }),
      CIRCLE_COST_WRITE_TIMEOUT_MS,
    );
    if (error) {
      logWarn("practice_circle_cost_write_failed", {
        day,
        error: error.message,
      });
      return null;
    }
    const after = scalarFromRpc(data);
    if (after === null) {
      logWarn("practice_circle_cost_write_failed", {
        day,
        error: "invalid_rpc_result",
      });
      return null;
    }
    return { usd, before: after - usd, after };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message === "circle_cost_timeout") notifyTimeout(onTimeout);
    logWarn("practice_circle_cost_write_failed", { day, error: message });
    return null;
  }
}

// ── 呼叫端用的兩支：生成前看保險絲、每次呼叫後記帳 ────────────────────────────

/** 預算要是有限的正數才算開；null、0、負數、NaN、Infinity 一律當成關（鐵則 3）。 */
function activeBudget(budgetUsd: number | null): number | null {
  return typeof budgetUsd === "number" && Number.isFinite(budgetUsd) &&
      budgetUsd > 0
    ? budgetUsd
    : null;
}

/** 無效的 Date 會讓 `taipeiDay` 丟 RangeError，進 DB 之前先擋下來。 */
function isValidDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export interface CircleFuseStatus {
  /** null＝保險絲關（旗標沒開，或預算不是有限的正數）。 */
  budgetUsd: number | null;
  /** null＝沒讀（保險絲關）或讀不到（fail-open）。 */
  spentUsd: number | null;
  blown: boolean;
}

/**
 * 生成前呼叫：保險絲燒斷了沒。保險絲關時完全不讀 DB；讀不到或時間無效時
 * 當成沒燒斷（鐵則 2、3）。不丟錯。
 */
export async function readCircleFuse(opts: {
  supabase: CostFuseSupabaseClient;
  budgetUsd: number | null;
  now: Date;
  onTimeout?: () => void;
}): Promise<CircleFuseStatus> {
  const budget = activeBudget(opts.budgetUsd);
  if (budget === null) {
    return { budgetUsd: null, spentUsd: null, blown: false };
  }
  if (!isValidDate(opts.now)) {
    logWarn("practice_circle_cost_read_failed", { error: "invalid_now" });
    return { budgetUsd: budget, spentUsd: null, blown: false };
  }
  const spent = await readCircleSpentUsdToday(
    opts.supabase,
    taipeiDay(opts.now),
    opts.onTimeout,
  );
  return {
    budgetUsd: budget,
    spentUsd: spent,
    blown: spent !== null && shouldDegrade(spent, budget),
  };
}

export interface CircleCostRecord {
  usd: number;
  before: number;
  after: number;
  /** 這一筆剛好讓今天跨過預算（`before < budget <= after`），一天最多一次。 */
  crossed: boolean;
}

/**
 * 每次 DeepSeek 呼叫後（含失敗但已計費的呼叫）記帳，日期與尖峰都看呼叫開始的
 * 時間 `calledAt`。保險絲關時完全不寫 DB。沒有用量（回應沒有可靠的 usage、逾時）
 * 時記保守估值 `CIRCLE_COST_MISSING_USAGE_USD` 並記一行 warn。寫入失敗或時間無效
 * 回 null（鐵則 2、3）。不丟錯。
 */
export async function recordCircleCall(opts: {
  supabase: CostFuseSupabaseClient;
  budgetUsd: number | null;
  usage: DeepSeekTokenCounts | null;
  calledAt: Date;
  onTimeout?: () => void;
}): Promise<CircleCostRecord | null> {
  const budget = activeBudget(opts.budgetUsd);
  if (budget === null) return null;
  if (!isValidDate(opts.calledAt)) {
    logWarn("practice_circle_cost_write_failed", {
      error: "invalid_called_at",
    });
    return null;
  }
  const day = taipeiDay(opts.calledAt);
  let usd: number;
  if (opts.usage === null) {
    logWarn("practice_circle_cost_usage_missing", {
      day,
      fallbackUsd: CIRCLE_COST_MISSING_USAGE_USD,
    });
    usd = CIRCLE_COST_MISSING_USAGE_USD;
  } else {
    usd = deepseekCostUsd(opts.usage, opts.calledAt);
  }
  const recorded = await recordCircleCost(
    opts.supabase,
    day,
    usd,
    opts.onTimeout,
  );
  if (recorded === null) return null;
  return {
    ...recorded,
    crossed: recorded.before < budget && budget <= recorded.after,
  };
}
