import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  buildRevenueCatUserIdCandidates,
  collectLatestExpirationFromRevenueCatPayload,
  collectTiersFromRevenueCatPayload,
  createRevenueCatTierRefresher,
} from "./revenuecat_reconciliation.ts";
import { buildRevenueCatUserIdCandidates as buildSyncSubscriptionCandidates } from "../sync-subscription/revenuecat_identity.ts";

const USER = "00000000-0000-4000-8000-000000000001";

function makeDeps(overrides: Partial<{
  apiKey: string | undefined;
  subTier: string;
  updateError: { message: string } | null;
  updateReturnsRow: boolean;
}> = {}) {
  const updates: Array<Record<string, unknown>> = [];
  const applied: Array<Record<string, unknown>> = [];
  const refreshedRow = {
    tier: "essential",
    monthly_messages_used: 1,
    daily_messages_used: 1,
    daily_reset_at: null,
    monthly_reset_at: null,
  };
  const sub = {
    tier: overrides.subTier ?? "free",
    monthly_messages_used: 7,
    daily_messages_used: 2,
    daily_reset_at: null,
    monthly_reset_at: null,
  };
  const supabase = {
    from(_table: string) {
      return {
        update(values: Record<string, unknown>) {
          updates.push(values);
          return {
            eq: () => ({
              select: () => ({
                maybeSingle: () =>
                  Promise.resolve({
                    data: overrides.updateReturnsRow === false
                      ? null
                      : refreshedRow,
                    error: overrides.updateError ?? null,
                  }),
              }),
            }),
          };
        },
      };
    },
    // deno-lint-ignore no-explicit-any
  } as any;
  const refresher = createRevenueCatTierRefresher({
    supabase,
    apiKey: "apiKey" in overrides ? overrides.apiKey : "rc-key",
    userId: USER,
    revenueCatAppUserId: "rc-user",
    expectedTier: "essential",
    candidates: ["rc-user", USER],
    readState: () => ({ sub, effectiveTier: sub.tier }),
    applyRefreshedSub: (nextSub) => applied.push(nextSub),
  });
  return { refresher, updates, applied, refreshedRow, sub };
}

function withFakeFetch(
  responder: (url: string) => Response | Promise<Response>,
  run: () => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input) => Promise.resolve(responder(String(input)));
  return run().finally(() => {
    globalThis.fetch = originalFetch;
  });
}

function subscriberResponse(subscriber: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ subscriber }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

Deno.test("RC 對帳：未設 API key → not_configured 且不打網路", async () => {
  const { refresher } = makeDeps({ apiKey: undefined });
  await withFakeFetch(() => {
    throw new Error("must not fetch");
  }, async () => {
    assertEquals(await refresher("test"), "not_configured");
  });
});

Deno.test("RC 對帳：已是 essential → not_paid 不再查詢", async () => {
  const { refresher } = makeDeps({ subTier: "essential" });
  await withFakeFetch(() => {
    throw new Error("must not fetch");
  }, async () => {
    assertEquals(await refresher("test"), "not_paid");
  });
});

Deno.test("RC 對帳：查到更高 tier → 升級持久化並回寫 applied", async () => {
  const { refresher, updates, applied, refreshedRow } = makeDeps();
  await withFakeFetch(
    () =>
      subscriberResponse({
        entitlements: {
          pro: {
            product_identifier: "vibesync_essential_monthly",
            expires_date: new Date(Date.now() + 86400_000).toISOString(),
          },
        },
      }),
    async () => {
      assertEquals(await refresher("client_expected_paid_tier"), "applied");
    },
  );
  assertEquals(updates.length, 1);
  assertEquals(updates[0].tier, "essential");
  assertEquals(updates[0].status, "active");
  assert(typeof updates[0].expires_at === "string");
  assertEquals(applied, [refreshedRow]);
});

Deno.test("RC 對帳：持久化失敗仍 applied，回寫本地升級視圖", async () => {
  const { refresher, applied, sub } = makeDeps({
    updateError: { message: "boom" },
    updateReturnsRow: false,
  });
  await withFakeFetch(
    () =>
      subscriberResponse({
        subscriptions: {
          vibesync_starter_monthly: {
            expires_date: new Date(Date.now() + 86400_000).toISOString(),
          },
        },
      }),
    async () => {
      assertEquals(await refresher("monthly_limit_exceeded"), "applied");
    },
  );
  assertEquals(applied, [{ ...sub, tier: "starter" }]);
});

Deno.test("RC 對帳：全部 candidate 失敗 → unavailable；查到但沒更高 tier → not_paid", async () => {
  const failing = makeDeps();
  await withFakeFetch(
    () => new Response("nope", { status: 502 }),
    async () => {
      assertEquals(await failing.refresher("test"), "unavailable");
    },
  );
  assertEquals(failing.applied.length, 0);

  const notPaid = makeDeps();
  await withFakeFetch(
    () => subscriberResponse({ entitlements: {}, subscriptions: {} }),
    async () => {
      assertEquals(await notPaid.refresher("test"), "not_paid");
    },
  );
  assertEquals(notPaid.updates.length, 0);
});

Deno.test("RC payload：過期訂閱不算、取最高 tier 與最晚到期", () => {
  const future = new Date(Date.now() + 86400_000).toISOString();
  const later = new Date(Date.now() + 2 * 86400_000).toISOString();
  const past = new Date(Date.now() - 86400_000).toISOString();
  const subscriber = {
    entitlements: {
      a: { product_identifier: "vibesync_essential", expires_date: past },
      b: { product_identifier: "vibesync_starter", expires_date: future },
    },
    subscriptions: {
      vibesync_starter_monthly: { expires_date: later },
    },
  };
  assertEquals(collectTiersFromRevenueCatPayload(subscriber), "starter");
  assertEquals(collectLatestExpirationFromRevenueCatPayload(subscriber), later);
});

Deno.test("RC candidates：去重、去空白、保序", () => {
  assertEquals(
    buildRevenueCatUserIdCandidates({
      revenueCatAppUserId: `  ${USER}  `,
      userId: USER,
    }),
    [USER],
  );
  assertEquals(
    buildRevenueCatUserIdCandidates({ revenueCatAppUserId: "", userId: USER }),
    [USER],
  );
});

const VICTIM = "00000000-0000-4000-8000-0000000000ff";
const ANON = "$RCAnonymousID:0123456789abcdef0123456789abcdef";

Deno.test("RC candidates：App 傳來別人的帳號 id 不會被拿去查", () => {
  // 補查到的方案會寫回「當前帳號」。如果照單全收 App 傳來的 id，
  // 傳一個付費用戶的 Supabase user id 就能把對方的方案併到自己身上。
  assertEquals(
    buildRevenueCatUserIdCandidates({
      revenueCatAppUserId: VICTIM,
      userId: USER,
    }),
    [USER],
  );
});

Deno.test("RC candidates：匿名 id 仍會查，而且跟改之前一樣排在前面", () => {
  // 登入前在這支手機上買的方案掛在匿名 id 底下；那個 id 猜不到、只存在本機。
  // 補查迴圈查到第一個較高的方案就結束，所以順序不能動（主審第 1 輪 P2-1、P2-2）。
  assertEquals(
    buildRevenueCatUserIdCandidates({
      revenueCatAppUserId: `  ${ANON}  `,
      userId: USER,
    }),
    [ANON, USER],
  );
});

Deno.test("RC candidates：收哪些 id 跟 sync-subscription 逐例相同", () => {
  // 兩支函式各有一份這條規則（各自打包部署）。這條測試讓它們不會再走岔。
  // 只比「收了哪些」：sync-subscription 會看完全部候選取最高，順序不影響它。
  for (
    const hint of [
      "",
      "   ",
      USER,
      `  ${USER}  `,
      VICTIM,
      ANON,
      ` ${ANON} `,
      "$RCAnonymousID",
      "rc_custom_alias",
      "$rcanonymousid:lowercase",
      `x${ANON}`,
    ]
  ) {
    assertEquals(
      buildRevenueCatUserIdCandidates({
        revenueCatAppUserId: hint,
        userId: USER,
      }).toSorted(),
      buildSyncSubscriptionCandidates(USER, hint).toSorted(),
      `hint=${JSON.stringify(hint)}`,
    );
  }
});

// 下面三條把「建候選」跟「實際補查」串起來：用假的 RevenueCat 回應，
// 看實際查了誰、最後寫回什麼方案（主審第 1 輪：只測候選清單鎖不住補查結果）。
async function runRefreshWithFakeRevenueCat(input: {
  hint: string;
  respond: (revenueCatUserId: string) => Response;
}) {
  const queried: string[] = [];
  const updates: Array<Record<string, unknown>> = [];
  let sub: Record<string, unknown> = { tier: "free" };
  const supabase = {
    from: () => ({
      update(values: Record<string, unknown>) {
        updates.push(values);
        return {
          eq: () => ({
            select: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: { ...sub, ...values }, error: null }),
            }),
          }),
        };
      },
    }),
    // deno-lint-ignore no-explicit-any
  } as any;
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request) => {
    const id = decodeURIComponent(String(url).split("/subscribers/")[1]);
    queried.push(id);
    try {
      return Promise.resolve(input.respond(id));
    } catch (error) {
      return Promise.reject(error);
    }
  }) as typeof fetch;
  try {
    const refresher = createRevenueCatTierRefresher({
      supabase,
      apiKey: "test-key",
      userId: USER,
      revenueCatAppUserId: input.hint,
      expectedTier: "essential",
      candidates: buildRevenueCatUserIdCandidates({
        revenueCatAppUserId: input.hint,
        userId: USER,
      }),
      readState: () => ({ sub, effectiveTier: String(sub.tier) }),
      applyRefreshedSub: (next) => {
        sub = next;
      },
    });
    const status = await refresher("test");
    return { status, queried, updates, tier: sub.tier };
  } finally {
    globalThis.fetch = realFetch;
  }
}

function subscriberWith(productId: string | null): Response {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  return new Response(
    JSON.stringify({
      subscriber: {
        entitlements: productId
          ? {
            premium: { product_identifier: productId, expires_date: future },
          }
          : {},
        subscriptions: productId
          ? { [productId]: { expires_date: future } }
          : {},
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

Deno.test("補查：傳別人的帳號 id，只查自己、不會升級", async () => {
  const result = await runRefreshWithFakeRevenueCat({
    hint: VICTIM,
    respond: (id) => subscriberWith(id === VICTIM ? "essential_monthly" : null),
  });
  assertEquals(result.queried, [USER]);
  assertEquals(result.updates, []);
  assertEquals(result.tier, "free");
});

Deno.test("補查：自己帳號是 Starter、匿名 id 是 Essential，升到 Essential", async () => {
  const result = await runRefreshWithFakeRevenueCat({
    hint: ANON,
    respond: (id) =>
      subscriberWith(id === ANON ? "essential_monthly" : "starter_monthly"),
  });
  assertEquals(result.status, "applied");
  assertEquals(result.queried, [ANON]);
  assertEquals(result.tier, "essential");
});

Deno.test("補查：查自己帳號會連線失敗時，匿名 id 的方案仍補得回來", async () => {
  const result = await runRefreshWithFakeRevenueCat({
    hint: ANON,
    respond: (id) => {
      if (id === USER) throw new TypeError("network down");
      return subscriberWith("essential_monthly");
    },
  });
  assertEquals(result.status, "applied");
  assertEquals(result.tier, "essential");
});
