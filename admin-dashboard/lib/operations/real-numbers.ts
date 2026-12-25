// 後台「真數字」的共用判斷。純函式，不連資料庫。
//
// 兩條規則，跟每日摘要（supabase/migrations 的 ops_build_daily_snapshot）同一套：
// 1. 收入只算正式環境的購買與續訂。TestFlight 的沙盒購買也會進 revenue_events，
//    金額看起來跟真的一樣，但沒有人付錢。
// 2. 付費用戶＝方案是付費、購買環境是正式環境、而且還沒過期。只看「方案是付費、
//    狀態 active」會把過期沒降級的、沙盒買的、手動設的都算進去。
//
// 沒寫環境的一律不算正式環境：寧可少算，不把測試當成收入。

/** PostgREST select 片段：把 raw_payload 裡的環境取成 environment 欄。 */
export const REVENUE_ENVIRONMENT_SELECT = "environment:raw_payload->>environment";

export interface RevenueEventLike {
  event_type: string;
  price_usd: number | string | null;
  environment?: string | null;
}

export interface SubscriptionLike {
  tier: string | null;
  expires_at: string | null;
  revenuecat_environment?: string | null;
}

export type PaidTier = "starter" | "essential";

function isProduction(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim() === "PRODUCTION";
}

export function isProductionRevenueEvent(event: RevenueEventLike): boolean {
  return isProduction(event.environment);
}

/** 這個事件算不算一筆收入：正式環境的購買或續訂（金額是 0 也算一筆）。 */
export function isCountedRevenueEvent(event: RevenueEventLike): boolean {
  return isProductionRevenueEvent(event) &&
    (event.event_type === "INITIAL_PURCHASE" || event.event_type === "RENEWAL");
}

/** 這個事件算多少收入（美元）。不是正式環境的購買或續訂就是 0。 */
export function countedRevenueUsd(event: RevenueEventLike): number {
  if (!isCountedRevenueEvent(event)) return 0;
  const price = Number(event.price_usd ?? 0);
  return Number.isFinite(price) ? price : 0;
}

/** 是付費用戶就回方案，不是就回 null。 */
export function realPaidTier(
  subscription: SubscriptionLike | null | undefined,
  nowMs: number,
): PaidTier | null {
  if (!subscription) return null;
  const tier = subscription.tier;
  if (tier !== "starter" && tier !== "essential") return null;
  if (!isProduction(subscription.revenuecat_environment)) return null;
  if (!subscription.expires_at) return null;
  const expiresAt = new Date(subscription.expires_at).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) return null;
  return tier;
}

/**
 * 本月相對上月的收入成長率（整數百分比）。沒有資料的月份當 0：上月有收入、本月
 * 沒有就是 -100，不是 0。上月是 0 時，本月有收入算 100，沒有算 0。
 */
export function revenueGrowthPercent(
  thisMonthRevenue: number | null | undefined,
  lastMonthRevenue: number | null | undefined,
): number {
  const current = Number.isFinite(thisMonthRevenue) ? Number(thisMonthRevenue) : 0;
  const previous = Number.isFinite(lastMonthRevenue) ? Number(lastMonthRevenue) : 0;
  if (previous > 0) return Math.round(((current - previous) / previous) * 100);
  return current > 0 ? 100 : 0;
}

/** UTC 月份鍵（YYYY-MM），跟各報表原本的分月方式一致。 */
export function utcMonthKey(value: Date | string): string {
  return new Date(value).toISOString().slice(0, 7);
}

/** 上一個 UTC 月份的鍵。 */
export function previousUtcMonthKey(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 7);
}
