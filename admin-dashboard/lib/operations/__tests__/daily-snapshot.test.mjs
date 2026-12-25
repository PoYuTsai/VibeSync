// 「今日」頁的資料整理。執行：cd admin-dashboard && node --test lib/operations/__tests__/daily-snapshot.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  anthropicEstimateUsd,
  dailyWarnings,
  showCount,
  showUsd,
  staleSnapshotWarning,
  taipeiDayStartIso,
  toDailyView,
  totalTrackedCostUsd,
} from "../daily-snapshot.ts";

// 跟正式環境存下來的日帳同一個形狀（鍵名與順序照彙總函式的輸出），數字是編的。
const SAMPLE_PAYLOAD = {
  version: 1,
  day: "2026-12-24",
  unavailable: [],
  users: { new: 2, total: 120, active: 9, test_accounts: 0 },
  subscriptions: {
    paid_production: 0,
    paid_tier_but_expired: 7,
    paid_tier_test_account: 0,
    paid_production_starter: 0,
    paid_tier_not_production: 7,
    cancelled_not_yet_expired: 0,
    paid_production_essential: 0,
  },
  revenue: {
    refunds: 0,
    renewals: 0,
    gross_usd: 0,
    purchases: 0,
    cancellations: 0,
    billing_issues: 0,
    sandbox_events: 0,
    product_changes: 0,
    month_to_date_gross_usd: 0,
  },
  webhook: { ignored: 0, received: 0, last_received_at: "2026-12-10T05:00:00.000+00:00" },
  ai: { calls: 40, failed: 0, cost_usd: 0.25, filtered: 0, calls_without_cost: 3 },
  cost: { circle_usd: 0.0125, practice_usd: 0.5 },
  feedback: { feedback: 0, circle_reports: 0, feedback_negative: 0 },
  cron: { runs: 217, failed: 0 },
};

const row = (payload, delivered_at = "2026-12-25T13:00:00Z") => ({
  day: "2026-12-24",
  payload,
  delivered_at,
});

test("完整的日帳：每個數字都對到正確的欄位", () => {
  const view = toDailyView(row(SAMPLE_PAYLOAD));
  assert.equal(view.day, "2026-12-24");
  assert.equal(view.delivered, true);
  assert.equal(view.readable, true);
  assert.deepEqual(view.users, { total: 120, fresh: 2, active: 9 });
  assert.deepEqual(view.paid, {
    total: 0,
    starter: 0,
    essential: 0,
    cancelledNotExpired: 0,
    expiredNotDowngraded: 7,
    notProduction: 7,
    internalAccounts: 0,
  });
  assert.equal(view.revenue.grossUsd, 0);
  assert.equal(view.revenue.monthToDateUsd, 0);
  assert.equal(view.webhook.lastReceivedAt, "2026-12-10T05:00:00.000+00:00");
  assert.deepEqual(view.ai, { calls: 40, failed: 0, filtered: 0, costUsd: 0.25 });
  assert.deepEqual(view.cron, { runs: 217, failed: 0 });
  assert.equal(totalTrackedCostUsd(view), 0.5125);
  assert.deepEqual(dailyWarnings(view), [
    "付費方案過期沒降級 7 個帳號",
    "付費方案但不是正式購買 7 個帳號",
  ]);
});

test("算不出來的區塊是 null，畫面寫未取得，不寫 0", () => {
  const view = toDailyView(
    row({ ...SAMPLE_PAYLOAD, revenue: null, cron: null, unavailable: ["revenue", "cron", "zzz"] }),
  );
  assert.equal(view.revenue.grossUsd, null);
  assert.equal(view.cron.failed, null);
  assert.equal(showUsd(view.revenue.grossUsd), "未取得");
  assert.equal(showCount(view.cron.runs), "未取得");
  assert.equal(dailyWarnings(view)[0], "有數字未取得：收入、排程、zzz");
});

test("壞掉的日帳不會讓頁面掛掉：全部未取得", () => {
  for (const payload of [null, undefined, "x", 3, [], {}, { users: "no", revenue: [] }]) {
    const view = toDailyView(row(payload, null));
    assert.equal(view.users.total, null);
    assert.equal(view.paid.total, null);
    assert.equal(view.revenue.grossUsd, null);
    assert.deepEqual(view.unavailable, []);
    assert.equal(view.delivered, false);
    assert.equal(totalTrackedCostUsd(view), null);
    assert.equal(view.readable, false);
    assert.deepEqual(dailyWarnings(view), [
      "這一天的日帳內容讀不出來，下面的數字不可信",
      "這一天的摘要沒有送到 Discord",
    ]);
  }
});

test("不是數字的值（字串、NaN）當未取得", () => {
  const view = toDailyView(
    row({ ...SAMPLE_PAYLOAD, users: { total: "26", new: Number.NaN, active: null } }),
  );
  assert.deepEqual(view.users, { total: null, fresh: null, active: null });
});

test("警告：退款、扣款失敗、AI 失敗、排程失敗、負評、檢舉都會列出來", () => {
  const view = toDailyView(
    row({
      ...SAMPLE_PAYLOAD,
      subscriptions: {
        ...SAMPLE_PAYLOAD.subscriptions,
        paid_tier_but_expired: 0,
        paid_tier_not_production: 0,
        paid_tier_test_account: 6,
      },
      revenue: { ...SAMPLE_PAYLOAD.revenue, refunds: 1, billing_issues: 2 },
      ai: { ...SAMPLE_PAYLOAD.ai, failed: 3 },
      cron: { runs: 217, failed: 4 },
      feedback: { feedback: 5, feedback_negative: 1, circle_reports: 2 },
    }),
  );
  assert.deepEqual(dailyWarnings(view), [
    "退款 1 筆",
    "扣款失敗 2 筆",
    "AI 失敗 3 次",
    "排程失敗 4 次",
    "負評 1 則",
    "生活圈檢舉 2 則",
  ]);
  // 內部測試帳號掛付費方案是刻意的，不算警告。
  assert.equal(view.paid.internalAccounts, 6);
});

test("沒有異常的一天沒有任何警告", () => {
  const view = toDailyView(
    row({
      ...SAMPLE_PAYLOAD,
      subscriptions: {
        ...SAMPLE_PAYLOAD.subscriptions,
        paid_tier_but_expired: 0,
        paid_tier_not_production: 0,
      },
    }),
  );
  assert.deepEqual(dailyWarnings(view), []);
});

test("金額與數字的顯示", () => {
  assert.equal(showUsd(0), "$0.00");
  assert.equal(showUsd(39.99), "$39.99");
  assert.equal(showUsd(1234.5), "$1,234.50");
  assert.equal(showUsd(0.006711072), "$0.01");
  assert.equal(showUsd(0.0004), "<$0.01");
  assert.equal(showCount(0), "0");
  assert.equal(showCount(12345), "12,345");
});

// 主審第 1 輪殘餘風險：少一本帳時不能把缺的那本當 0 加起來。
test("花費合計：兩本都有才加總，少任何一本就是未取得", () => {
  const cost = (value) => totalTrackedCostUsd(toDailyView(row({ day: "2026-12-24", cost: value })));
  assert.equal(cost({ practice_usd: 1.5, circle_usd: 0.25 }), 1.75);
  assert.equal(cost({ practice_usd: 0, circle_usd: 0 }), 0);
  assert.equal(cost({ practice_usd: 0 }), null);
  assert.equal(cost({ circle_usd: 0.25 }), null);
  assert.equal(cost({ practice_usd: 1.5, circle_usd: "0.25" }), null);
  assert.equal(cost(null), null);
});

// 主審第 1 輪殘餘風險：整列壞掉但已送達時，畫面不能顯示成「沒有需要處理的事」。
test("壞掉但已送達的日帳：一定有一條警告", () => {
  for (const payload of [null, {}, [], { ...SAMPLE_PAYLOAD, day: "2026-12-19" }, { ...SAMPLE_PAYLOAD, day: 20261224 }]) {
    const view = toDailyView(row(payload));
    assert.equal(view.delivered, true);
    assert.equal(view.readable, false);
    assert.equal(dailyWarnings(view)[0], "這一天的日帳內容讀不出來，下面的數字不可信");
  }
});

// 主審第 2 輪殘餘風險：日期對、但數字全沒了的日帳，不能顯示成「沒有需要處理的事」。
test("只剩日期的日帳算壞的；八塊都算不出來但有說明的算讀得出來", () => {
  const onlyDay = toDailyView(row({ day: "2026-12-24" }));
  assert.equal(onlyDay.readable, false);
  assert.equal(dailyWarnings(onlyDay)[0], "這一天的日帳內容讀不出來，下面的數字不可信");

  const emptyList = toDailyView(row({ day: "2026-12-24", unavailable: [] }));
  assert.equal(emptyList.readable, false);

  const allUnavailable = toDailyView(
    row({ day: "2026-12-24", unavailable: ["users", "revenue"], users: null, revenue: null }),
  );
  assert.equal(allUnavailable.readable, true);
  assert.equal(dailyWarnings(allUnavailable)[0], "有數字未取得：用戶、收入");

  const oneSection = toDailyView(row({ day: "2026-12-24", cron: { runs: 1, failed: 0 } }));
  assert.equal(oneSection.readable, true);
});

// 這支 API 只能讀日帳表、只能用登入管理員的身分，而且不能把查詢錯誤的內容回給瀏覽器。
test("今日頁的 API：只讀日帳、走管理員登入、有筆數上限", () => {
  const source = readFileSync(
    new URL("../../../app/api/admin/daily/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("getAdminSession()"));
  assert.ok(source.includes('.from("ops_daily_snapshots")'));
  assert.ok(source.includes('.select("day, payload, delivered_at")'));
  assert.ok(/\.limit\(\w+\)/.test(source));
  assert.ok(!/\.(insert|update|upsert|delete|rpc)\(/.test(source));
  assert.ok(!source.includes("error.message"));
});

// 台北 12/26 09:59 = UTC 12/26 01:59；台北 12/26 10:00 = UTC 12/26 02:00。
test("日帳過期：10 點前前天的也算正常，10 點後要有昨天的", () => {
  const before10 = Date.parse("2026-12-26T01:59:00Z");
  const after10 = Date.parse("2026-12-26T02:00:00Z");
  assert.equal(staleSnapshotWarning("2026-12-25", before10), null);
  assert.equal(staleSnapshotWarning("2026-12-24", before10), null);
  assert.equal(
    staleSnapshotWarning("2026-12-23", before10),
    "最新的日帳停在 2026-12-23，之後的每日摘要沒有產生",
  );
  assert.equal(staleSnapshotWarning("2026-12-25", after10), null);
  assert.equal(
    staleSnapshotWarning("2026-12-24", after10),
    "最新的日帳停在 2026-12-24，之後的每日摘要沒有產生",
  );
});

test("日帳過期：跨月、台北午夜剛過、沒有資料、日期壞掉", () => {
  // 台北 2027-01-01 00:30 = UTC 2026-12-31 16:30；10 點前，前天是 12/30。
  const newYear = Date.parse("2026-12-31T16:30:00Z");
  assert.equal(staleSnapshotWarning("2026-12-30", newYear), null);
  assert.notEqual(staleSnapshotWarning("2026-12-29", newYear), null);
  const now = Date.parse("2026-12-26T05:00:00Z");
  assert.equal(
    staleSnapshotWarning(null, now),
    "還沒有任何一天的日帳，每日摘要可能沒有在跑",
  );
  assert.equal(staleSnapshotWarning("12/25", now), "最新一筆日帳的日期讀不出來");
  // 未來的日期（手動補跑）不算過期。
  assert.equal(staleSnapshotWarning("2026-12-27", now), null);
  assert.equal(staleSnapshotWarning("2026-12-25", Number.NaN), null);
});

test("Anthropic 估計花費：逐筆記帳加練習室日帳；超過 1 美元才提醒；少一邊就是未取得", () => {
  const view = (ai, cost) =>
    toDailyView(row({ day: "2026-12-24", ai, cost }));
  const normal = view({ cost_usd: 0.25 }, { practice_usd: 0.3, circle_usd: 9 });
  assert.equal(anthropicEstimateUsd(normal), 0.55);
  assert.equal(dailyWarnings(normal).some((w) => w.includes("Anthropic")), false);

  const exactly = view({ cost_usd: 0.5 }, { practice_usd: 0.5, circle_usd: 0 });
  assert.equal(dailyWarnings(exactly).some((w) => w.includes("Anthropic")), false);

  const high = view({ cost_usd: 0.8 }, { practice_usd: 0.45, circle_usd: 0 });
  assert.ok(
    dailyWarnings(high).includes("Anthropic 估計花費 US$1.25，比平常高"),
  );

  assert.equal(anthropicEstimateUsd(view(null, { practice_usd: 5 })), null);
  assert.equal(anthropicEstimateUsd(view({ cost_usd: 5 }, null)), null);
  assert.equal(
    dailyWarnings(view(null, { practice_usd: 5, circle_usd: 0 })).some((w) =>
      w.includes("Anthropic")
    ),
    false,
  );
});

test("今天台北 0 點", () => {
  // 台北 12/26 08:00 = UTC 12/26 00:00 → 台北 0 點是 UTC 12/25 16:00。
  assert.equal(
    taipeiDayStartIso(Date.parse("2026-12-26T00:00:00Z")),
    "2026-12-25T16:00:00.000Z",
  );
  assert.equal(
    taipeiDayStartIso(Date.parse("2026-12-25T15:59:59Z")),
    "2026-12-24T16:00:00.000Z",
  );
  assert.equal(
    taipeiDayStartIso(Date.parse("2026-12-25T16:00:00Z")),
    "2026-12-25T16:00:00.000Z",
  );
});
