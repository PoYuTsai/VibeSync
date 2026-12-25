// 「今日」頁的資料整理。執行：cd admin-dashboard && node --test lib/operations/__tests__/daily-snapshot.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  dailyWarnings,
  showCount,
  showUsd,
  toDailyView,
  totalTrackedCostUsd,
} from "../daily-snapshot.ts";

// 正式環境 2026-12-24 那一天實際存下來的日帳（只有彙總數字）。
const REAL_PAYLOAD = {
  version: 1,
  day: "2026-12-24",
  unavailable: [],
  users: { new: 0, total: 26, active: 1, test_accounts: 0 },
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
  webhook: { ignored: 0, received: 0, last_received_at: "2026-12-01T05:56:59.055+00:00" },
  ai: { calls: 1, failed: 0, cost_usd: 0, filtered: 0, calls_without_cost: 1 },
  cost: { circle_usd: 0.006711072, practice_usd: 0 },
  feedback: { feedback: 0, circle_reports: 0, feedback_negative: 0 },
  cron: { runs: 217, failed: 0 },
};

const row = (payload, delivered_at = "2026-12-25T13:00:00Z") => ({
  day: "2026-12-24",
  payload,
  delivered_at,
});

test("真的日帳：每個數字都對到正確的欄位", () => {
  const view = toDailyView(row(REAL_PAYLOAD));
  assert.equal(view.day, "2026-12-24");
  assert.equal(view.delivered, true);
  assert.deepEqual(view.users, { total: 26, fresh: 0, active: 1 });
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
  assert.equal(view.webhook.lastReceivedAt, "2026-12-01T05:56:59.055+00:00");
  assert.deepEqual(view.ai, { calls: 1, failed: 0, filtered: 0, costUsd: 0 });
  assert.deepEqual(view.cron, { runs: 217, failed: 0 });
  assert.equal(totalTrackedCostUsd(view), 0.006711072);
  assert.deepEqual(dailyWarnings(view), [
    "付費方案過期沒降級 7 個帳號",
    "付費方案但不是正式購買 7 個帳號",
  ]);
});

test("算不出來的區塊是 null，畫面寫未取得，不寫 0", () => {
  const view = toDailyView(
    row({ ...REAL_PAYLOAD, revenue: null, cron: null, unavailable: ["revenue", "cron", "zzz"] }),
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
    assert.deepEqual(dailyWarnings(view), ["這一天的摘要沒有送到 Discord"]);
  }
});

test("不是數字的值（字串、NaN）當未取得", () => {
  const view = toDailyView(
    row({ ...REAL_PAYLOAD, users: { total: "26", new: Number.NaN, active: null } }),
  );
  assert.deepEqual(view.users, { total: null, fresh: null, active: null });
});

test("警告：退款、扣款失敗、AI 失敗、排程失敗、負評、檢舉都會列出來", () => {
  const view = toDailyView(
    row({
      ...REAL_PAYLOAD,
      subscriptions: {
        ...REAL_PAYLOAD.subscriptions,
        paid_tier_but_expired: 0,
        paid_tier_not_production: 0,
        paid_tier_test_account: 6,
      },
      revenue: { ...REAL_PAYLOAD.revenue, refunds: 1, billing_issues: 2 },
      ai: { ...REAL_PAYLOAD.ai, failed: 3 },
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
      ...REAL_PAYLOAD,
      subscriptions: {
        ...REAL_PAYLOAD.subscriptions,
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
  assert.equal(totalTrackedCostUsd(toDailyView(row({ cost: { practice_usd: 1.5 } }))), 1.5);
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
