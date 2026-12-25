import { test } from "node:test";
import assert from "node:assert/strict";

import { planLabel, summarizeUsers } from "../user-list.ts";

const NOW = Date.parse("2026-12-26T00:00:00Z");
const FUTURE = "2027-01-20T00:00:00Z";
const PAST = "2026-12-01T00:00:00Z";
const user = (id, created) => ({
  id,
  email: `${id}@example.test`,
  created_at: created,
});

test("用戶頁：內部帳號不算人數、不算付費；付費只認正式環境沒到期", () => {
  const input = {
      users: [
        user("new-outside", "2026-12-24T00:00:00Z"),
        user("old-paying", "2026-10-01T00:00:00Z"),
        user("cancelled-still-valid", "2026-10-02T00:00:00Z"),
        user("sandbox", "2026-10-03T00:00:00Z"),
        user("expired", "2026-10-04T00:00:00Z"),
        user("internal-paid", "2026-12-25T00:00:00Z"),
        user("no-subscription", "2026-12-19T00:00:01Z"),
      ],
      testUserIds: ["internal-paid", null, "internal-paid"],
      subscriptions: [
        {
          user_id: "old-paying",
          tier: "essential",
          status: "active",
          expires_at: FUTURE,
          revenuecat_environment: "PRODUCTION",
          monthly_messages_used: 12,
        },
        {
          user_id: "cancelled-still-valid",
          tier: "starter",
          status: "cancelled",
          expires_at: FUTURE,
          revenuecat_environment: "PRODUCTION",
        },
        {
          user_id: "sandbox",
          tier: "essential",
          status: "active",
          expires_at: FUTURE,
          revenuecat_environment: "SANDBOX",
        },
        {
          user_id: "expired",
          tier: "starter",
          status: "active",
          expires_at: PAST,
          revenuecat_environment: "PRODUCTION",
        },
        {
          user_id: "internal-paid",
          tier: "essential",
          status: "active",
          expires_at: FUTURE,
          revenuecat_environment: "PRODUCTION",
        },
      ],
    };
  const result = summarizeUsers(input, NOW);
  assert.deepEqual(result.counts, {
    outside: 6,
    newLast7Days: 2,
    paying: 2,
    internal: 1,
  });
  const byId = Object.fromEntries(result.users.map((u) => [u.id, u]));
  assert.equal(byId["old-paying"].paidTier, "essential");
  assert.equal(byId["old-paying"].monthlyUsed, 12);
  assert.equal(byId["cancelled-still-valid"].paidTier, "starter");
  assert.equal(byId["cancelled-still-valid"].cancelled, true);
  assert.equal(byId["sandbox"].paidTier, null);
  assert.equal(byId["sandbox"].planOnRecord, "essential");
  assert.equal(byId["expired"].paidTier, null);
  // 主審第 1 輪 P2：預設只回外部用戶的明細，內部帳號只有人數。
  assert.equal(result.users.length, 6);
  assert.equal(byId["internal-paid"], undefined);
  const internal = summarizeUsers(input, NOW, "internal");
  assert.deepEqual(internal.counts, result.counts);
  assert.deepEqual(internal.users.map((u) => u.id), ["internal-paid"]);
  assert.equal(internal.users[0].paidTier, null);
  assert.equal(internal.users[0].internal, true);
  assert.equal(byId["no-subscription"].planOnRecord, "free");
  assert.equal(byId["no-subscription"].monthlyUsed, 0);
});

test("用戶頁：7 天的邊界、未來的註冊時間、空資料", () => {
  const edge = summarizeUsers(
    {
      users: [
        user("exactly-7-days", "2026-12-19T00:00:00Z"),
        user("just-inside", "2026-12-19T00:00:01Z"),
        user("future", "2026-12-27T00:00:00Z"),
        user("bad-date", "not a date"),
      ],
      testUserIds: [],
      subscriptions: [],
    },
    NOW,
  );
  assert.equal(edge.counts.newLast7Days, 1);
  assert.deepEqual(
    summarizeUsers({ users: [], testUserIds: [], subscriptions: [] }, NOW)
      .counts,
    { outside: 0, newLast7Days: 0, paying: 0, internal: 0 },
  );
});

test("方案名稱：不認得的當免費", () => {
  assert.equal(planLabel("starter"), "Starter");
  assert.equal(planLabel("essential"), "Essential");
  assert.equal(planLabel("free"), "免費");
  assert.equal(planLabel("toString"), "免費");
});
