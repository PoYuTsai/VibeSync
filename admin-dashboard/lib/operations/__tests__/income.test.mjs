import { test } from "node:test";
import assert from "node:assert/strict";

import {
  halfUsd,
  monthlyIncome,
  monthTitle,
  taipeiMonthKey,
} from "../income.ts";

const NOW = Date.parse("2026-12-26T03:00:00Z");
const ev = (type, usd, at, environment = "PRODUCTION") => ({
  event_type: type,
  price_usd: usd,
  event_timestamp: at,
  environment,
});

test("收入：只算正式環境的購買與續訂，月份照台北時間切", () => {
  const { thisMonth, months } = monthlyIncome(
    [
      ev("INITIAL_PURCHASE", 9.99, "2026-12-10T00:00:00Z"),
      ev("RENEWAL", "4.99", "2026-12-20T00:00:00Z"),
      ev("INITIAL_PURCHASE", 9.99, "2026-12-11T00:00:00Z", "SANDBOX"),
      ev("CANCELLATION", 9.99, "2026-12-12T00:00:00Z"),
      ev("INITIAL_PURCHASE", 9.99, "2026-12-13T00:00:00Z", null),
      // 台北 12/1 00:30 = UTC 11/30 16:30：算 12 月。
      ev("INITIAL_PURCHASE", 1, "2026-11-30T16:30:00Z"),
      // 台北 11/30 23:30 = UTC 11/30 15:30：算 11 月。
      ev("RENEWAL", 2, "2026-11-30T15:30:00Z"),
      ev("RENEWAL", 3, "not a date"),
    ],
    NOW,
  );
  assert.deepEqual(thisMonth, {
    month: "2026-12",
    usd: 15.98,
    purchases: 2,
    renewals: 1,
  });
  assert.deepEqual(months.map((m) => [m.month, m.usd]), [
    ["2026-12", 15.98],
    ["2026-11", 2],
  ]);
});

test("收入：這個月沒有交易也有一筆 0；最多 12 個月", () => {
  const empty = monthlyIncome([], NOW);
  assert.deepEqual(empty.thisMonth, {
    month: "2026-12",
    usd: 0,
    purchases: 0,
    renewals: 0,
  });
  assert.equal(empty.months.length, 1);

  const many = [];
  for (let m = 1; m <= 12; m++) {
    many.push(
      ev("RENEWAL", 1, `2025-${String(m).padStart(2, "0")}-15T00:00:00Z`),
    );
  }
  const result = monthlyIncome(many, NOW);
  assert.equal(result.months.length, 12);
  assert.equal(result.months[0].month, "2026-12");
  assert.equal(result.months.at(-1).month, "2025-02");
});

test("收入：金額不是數字當 0，筆數照算", () => {
  const { thisMonth } = monthlyIncome(
    [ev("RENEWAL", "abc", "2026-12-20T00:00:00Z"), ev("RENEWAL", null, "2026-12-21T00:00:00Z")],
    NOW,
  );
  assert.equal(thisMonth.usd, 0);
  assert.equal(thisMonth.renewals, 2);
});

test("一人一半、月份標題、台北月", () => {
  assert.equal(halfUsd(15.98), 7.99);
  assert.equal(halfUsd(9.99), 4.99);
  assert.equal(halfUsd(4.6), 2.3);
  assert.equal(halfUsd(29.97), 14.98);
  assert.equal(halfUsd(0), 0);
  assert.equal(halfUsd(Number.NaN), 0);
  assert.equal(monthTitle("2026-12"), "2026 年 12 月");
  assert.equal(monthTitle("2026-03"), "2026 年 3 月");
  assert.equal(monthTitle("x"), "x");
  assert.equal(taipeiMonthKey(Date.parse("2026-12-31T16:00:00Z")), "2027-01");
  assert.equal(taipeiMonthKey(Number.NaN), null);
});
