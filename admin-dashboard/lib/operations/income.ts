// 「收入」頁的算法。收入只算正式環境的購買與續訂（跟每日摘要同一套），
// 月份照台北時間切（跟每日摘要的「本月累計」一致）。
//
// 這裡的金額是用戶付的標價（美元），Apple 還沒抽成。兩個人對分的實際金額以 Apple
// 每月撥款為準，這一頁只是讓你們隨時知道大概多少。

import { isCountedRevenueEvent, type RevenueEventLike } from "./real-numbers.ts";

export interface IncomeEvent extends RevenueEventLike {
  event_timestamp: string;
}

export interface IncomeMonth {
  /** YYYY-MM（台北月）。 */
  month: string;
  usd: number;
  purchases: number;
  renewals: number;
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function taipeiMonthKey(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 7);
}

const cents = (usd: number) => Math.round(usd * 100) / 100;

/** 本月（沒有交易也回一筆 0）加上最近有收入的月份，新的在前，最多 12 個月。 */
export function monthlyIncome(
  events: IncomeEvent[],
  nowMs: number,
): { thisMonth: IncomeMonth; months: IncomeMonth[] } {
  const byMonth = new Map<string, IncomeMonth>();
  for (const event of events) {
    if (!isCountedRevenueEvent(event)) continue;
    const key = taipeiMonthKey(new Date(event.event_timestamp).getTime());
    if (!key) continue;
    const row = byMonth.get(key) ??
      { month: key, usd: 0, purchases: 0, renewals: 0 };
    const price = Number(event.price_usd ?? 0);
    row.usd += Number.isFinite(price) ? price : 0;
    if (event.event_type === "INITIAL_PURCHASE") row.purchases += 1;
    else row.renewals += 1;
    byMonth.set(key, row);
  }

  const currentKey = taipeiMonthKey(nowMs) ?? "";
  if (currentKey && !byMonth.has(currentKey)) {
    byMonth.set(currentKey, {
      month: currentKey,
      usd: 0,
      purchases: 0,
      renewals: 0,
    });
  }
  const months = Array.from(byMonth.values())
    .map((row) => ({ ...row, usd: cents(row.usd) }))
    .sort((a, b) => b.month.localeCompare(a.month))
    .slice(0, 12);
  const thisMonth = months.find((row) => row.month === currentKey) ??
    { month: currentKey, usd: 0, purchases: 0, renewals: 0 };
  return { thisMonth, months };
}

/** 一人一半（美元，算到分；總額是奇數分時，多的那一分不分）。 */
export function halfUsd(usd: number): number {
  if (!Number.isFinite(usd)) return 0;
  // 先換成整數分再對分，避開小數誤差（4.60 要是 2.30，不是 2.29）。
  return Math.floor(Math.round(usd * 100) / 2) / 100;
}

export function monthTitle(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  return match ? `${match[1]} 年 ${Number(match[2])} 月` : month;
}
