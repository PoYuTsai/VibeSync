// 後台真數字的判斷。執行：cd admin-dashboard && node --test lib/operations/__tests__/real-numbers.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  REVENUE_ENVIRONMENT_SELECT,
  countedRevenueUsd,
  isProductionRevenueEvent,
  previousUtcMonthKey,
  realPaidTier,
  utcMonthKey,
} from "../real-numbers.ts";

const NOW = Date.parse("2026-12-25T04:00:00Z");

test("收入：只有正式環境的購買與續訂算錢", () => {
  const purchase = { event_type: "INITIAL_PURCHASE", price_usd: 39.99 };
  assert.equal(countedRevenueUsd({ ...purchase, environment: "PRODUCTION" }), 39.99);
  assert.equal(
    countedRevenueUsd({ event_type: "RENEWAL", price_usd: "19.99", environment: "PRODUCTION" }),
    19.99,
  );
  for (const environment of ["SANDBOX", "", null, undefined, "production"]) {
    assert.equal(countedRevenueUsd({ ...purchase, environment }), 0);
    assert.equal(isProductionRevenueEvent({ ...purchase, environment }), false);
  }
});

test("收入：取消、扣款失敗、換方案不算錢；壞掉的金額當 0", () => {
  for (const event_type of ["CANCELLATION", "BILLING_ISSUE", "PRODUCT_CHANGE", "EXPIRATION"]) {
    assert.equal(countedRevenueUsd({ event_type, price_usd: 39.99, environment: "PRODUCTION" }), 0);
  }
  assert.equal(
    countedRevenueUsd({ event_type: "RENEWAL", price_usd: "abc", environment: "PRODUCTION" }),
    0,
  );
  assert.equal(
    countedRevenueUsd({ event_type: "RENEWAL", price_usd: null, environment: "PRODUCTION" }),
    0,
  );
});

test("付費用戶：方案付費、正式環境、還沒過期，三個都要", () => {
  const base = {
    tier: "essential",
    expires_at: "2027-01-25T00:00:00Z",
    revenuecat_environment: "PRODUCTION",
  };
  assert.equal(realPaidTier(base, NOW), "essential");
  assert.equal(realPaidTier({ ...base, tier: "starter" }, NOW), "starter");

  assert.equal(realPaidTier({ ...base, tier: "free" }, NOW), null);
  assert.equal(realPaidTier({ ...base, tier: null }, NOW), null);
  assert.equal(realPaidTier({ ...base, revenuecat_environment: "SANDBOX" }, NOW), null);
  assert.equal(realPaidTier({ ...base, revenuecat_environment: null }, NOW), null);
  assert.equal(realPaidTier({ tier: "essential", expires_at: base.expires_at }, NOW), null);
  assert.equal(realPaidTier({ ...base, expires_at: "2026-11-27T00:00:00Z" }, NOW), null);
  assert.equal(realPaidTier({ ...base, expires_at: null }, NOW), null);
  assert.equal(realPaidTier({ ...base, expires_at: "not a date" }, NOW), null);
  assert.equal(realPaidTier({ ...base, expires_at: new Date(NOW).toISOString() }, NOW), null);
  assert.equal(realPaidTier(undefined, NOW), null);
});

test("月份鍵：用 UTC；上個月跨年也對", () => {
  assert.equal(utcMonthKey("2026-12-25T04:00:00Z"), "2026-12");
  assert.equal(previousUtcMonthKey(new Date("2026-12-25T04:00:00Z")), "2026-11");
  assert.equal(previousUtcMonthKey(new Date("2027-01-03T00:00:00Z")), "2026-12");
  assert.equal(previousUtcMonthKey(new Date("2027-03-31T12:00:00Z")), "2027-02");
});

// 四支報表都要走這一套判斷，而且查詢要真的把環境取回來；少一支就會有一頁
// 還在把沙盒當收入、或把過期帳號當付費。
test("四支報表都用共用判斷，查收入時有取環境", () => {
  const read = (path) =>
    readFileSync(new URL(`../../../app/api/admin/${path}/route.ts`, import.meta.url), "utf8");

  for (const route of ["revenue", "overview", "costs"]) {
    const source = read(route);
    assert.ok(source.includes("REVENUE_ENVIRONMENT_SELECT"), `${route} 沒有取環境`);
    assert.ok(source.includes("countedRevenueUsd("), `${route} 沒有用共用的收入判斷`);
    assert.ok(!/Number\(\w+\.price_usd/.test(source), `${route} 還在直接加總 price_usd`);
  }
  for (const route of ["overview", "subscriptions"]) {
    const source = read(route);
    assert.ok(source.includes("realPaidTier("), `${route} 沒有用共用的付費判斷`);
    assert.ok(source.includes("revenuecat_environment"), `${route} 沒有取購買環境`);
    assert.ok(!source.includes('status === "active"'), `${route} 還在只看 active`);
  }
  assert.equal(REVENUE_ENVIRONMENT_SELECT, "environment:raw_payload->>environment");
});
