import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import {
  type DigestStore,
  formatDigest,
  formatExpiryReminders,
  handleDigestRequest,
  isAuthorizedDigestCall,
  parseDeepseekBalance,
  resolveDigestDay,
} from "./digest.ts";

const SECRET = "s".repeat(32);
// 台北 2026-12-25 09:00。
const NOW = new Date("2026-12-25T01:00:00Z");

const FULL_SNAPSHOT = {
  version: 1,
  day: "2026-12-24",
  window_start: "2026-12-23T16:00:00+00:00",
  window_end: "2026-12-24T16:00:00+00:00",
  users: { total: 26, new: 1, active: 3, test_accounts: 0 },
  subscriptions: {
    paid_production: 2,
    paid_production_starter: 1,
    paid_production_essential: 1,
    cancelled_not_yet_expired: 0,
    paid_tier_but_expired: 7,
    paid_tier_not_production: 7,
    paid_tier_test_account: 0,
  },
  revenue: {
    purchases: 1,
    renewals: 0,
    cancellations: 1,
    refunds: 1,
    billing_issues: 0,
    product_changes: 0,
    gross_usd: 19.99,
    month_to_date_gross_usd: 59.97,
    sandbox_events: 3,
  },
  webhook: {
    received: 2,
    ignored: 0,
    last_received_at: "2026-12-24T03:05:00+00:00",
  },
  ai: {
    calls: 40,
    failed: 2,
    filtered: 1,
    cost_usd: 1.2345,
    calls_without_cost: 5,
  },
  cost: { practice_usd: 0.312, circle_usd: 0.036 },
  feedback: { feedback: 1, feedback_negative: 1, circle_reports: 0 },
  cron: { runs: 168, failed: 0 },
  unavailable: [],
};

Deno.test("哪一天：沒指定就是台北的昨天", () => {
  assertEquals(resolveDigestDay(NOW), { ok: true, day: "2026-12-24" });
  // 台北 00:30（UTC 前一天 16:30）：昨天是 12/24。
  assertEquals(resolveDigestDay(new Date("2026-12-24T16:30:00Z")), {
    ok: true,
    day: "2026-12-24",
  });
  // 台北 23:59（UTC 同日 15:59）：昨天是 12/23。
  assertEquals(resolveDigestDay(new Date("2026-12-24T15:59:00Z")), {
    ok: true,
    day: "2026-12-23",
  });
});

Deno.test("哪一天：指定的日期要是真實日期、已經過完、不能太舊", () => {
  assertEquals(resolveDigestDay(NOW, "2026-12-20"), {
    ok: true,
    day: "2026-12-20",
  });
  assertEquals(resolveDigestDay(NOW, "2026-12-25"), {
    ok: false,
    error: "day_not_finished",
  });
  assertEquals(resolveDigestDay(NOW, "2026-10-01"), {
    ok: false,
    error: "day_too_old",
  });
  for (const bad of ["2026-02-31", "2026-13-01", "12/24", "", 20261224, {}]) {
    assertEquals(resolveDigestDay(NOW, bad), {
      ok: false,
      error: "invalid_day",
    });
  }
});

Deno.test("密鑰：對才過；沒設或太短算沒設定", () => {
  assertEquals(isAuthorizedDigestCall(SECRET, SECRET), "ok");
  assertEquals(isAuthorizedDigestCall(` ${SECRET} `, SECRET), "ok");
  assertEquals(isAuthorizedDigestCall(null, SECRET), "unauthorized");
  assertEquals(isAuthorizedDigestCall("", SECRET), "unauthorized");
  assertEquals(
    isAuthorizedDigestCall(SECRET.slice(1), SECRET),
    "unauthorized",
  );
  assertEquals(isAuthorizedDigestCall(`${SECRET}s`, SECRET), "unauthorized");
  assertEquals(
    isAuthorizedDigestCall("t".repeat(32), SECRET),
    "unauthorized",
  );
  assertEquals(isAuthorizedDigestCall("short", "short"), "misconfigured");
  assertEquals(isAuthorizedDigestCall("", undefined), "misconfigured");
  assertEquals(isAuthorizedDigestCall("", ""), "misconfigured");
});

Deno.test("摘要：完整日帳的每一行", () => {
  assertEquals(
    formatDigest(FULL_SNAPSHOT),
    [
      "📊 VibeSync 每日摘要｜2026-12-24（台北）",
      "",
      "【用戶】總數 26｜新註冊 1｜有使用 3",
      "【訂閱】付費 2 人（Starter 1、Essential 1）｜已取消未到期 0",
      "　⚠️ 方案是付費但不算付費用戶：過期沒降級 7｜非正式環境 7",
      "【收入・正式環境】購買 1｜續訂 0｜取消 1（其中退款 1）｜扣款失敗 0",
      "　當日 US$19.99｜本月累計 US$59.97｜沙盒事件 3",
      "【Webhook】當日 2 筆｜最後一筆 12/24 11:05",
      "【AI】呼叫 40 次｜⚠️ 失敗 2",
      "【當日估計花費・僅供參考】Anthropic US$1.54（分析與問教練 US$1.23＋練習室 US$0.31）｜DeepSeek 生活圈 US$0.04",
      "　未計入：鍵盤、生圖；實際金額以兩家的帳單為準",
      "【回饋】1 則（負評 1）｜檢舉 0",
      "【排程】168 次｜失敗 0",
    ].join("\n"),
  );
});

Deno.test("摘要：算不出來的區塊寫未取得，不寫 0", () => {
  const text = formatDigest({
    ...FULL_SNAPSHOT,
    subscriptions: null,
    revenue: null,
    cron: null,
    unavailable: ["subscriptions", "revenue", "cron"],
  });
  assertStringIncludes(text, "【訂閱】未取得");
  assertStringIncludes(text, "【收入・正式環境】未取得");
  assertStringIncludes(text, "【排程】未取得");
  assertStringIncludes(text, "⚠️ 未取得的區塊：訂閱、收入、排程");
  assert(!text.includes("付費 0 人"));
});

Deno.test("摘要：區塊在但少一個數字，那一格寫未取得", () => {
  const text = formatDigest({
    ...FULL_SNAPSHOT,
    users: { total: 26, active: "abc" },
    cost: { practice_usd: null },
  });
  assertStringIncludes(text, "【用戶】總數 26｜新註冊 未取得｜有使用 未取得");
  // 少一本帳就不加總：不把缺的當成 0。
  assertStringIncludes(
    text,
    "【當日估計花費・僅供參考】Anthropic 未取得（分析與問教練 US$1.23＋練習室 未取得）｜DeepSeek 生活圈 未取得",
  );
});

Deno.test("摘要：內部測試帳號掛付費方案只說明、不當警告", () => {
  const text = formatDigest({
    ...FULL_SNAPSHOT,
    subscriptions: {
      ...FULL_SNAPSHOT.subscriptions,
      paid_tier_but_expired: 0,
      paid_tier_not_production: 0,
      paid_tier_test_account: 6,
    },
  });
  assert(!text.includes("方案是付費但不算付費用戶"));
  assertStringIncludes(
    text,
    "另有內部測試帳號 6 個掛付費方案（不算付費用戶）",
  );
});

// 主審第 2 輪殘餘風險 1：存著的日帳被改成別天或空的，不能當成這一天發出去。
Deno.test("請求：存著的日帳不是這一天的就不發、不記已送出", async () => {
  for (
    const payload of [{}, { ...FULL_SNAPSHOT, day: "2026-12-19" }, {
      ...FULL_SNAPSHOT,
      day: 20261224,
    }]
  ) {
    for (const body of [{}, { force: true }]) {
      const { deps, calls, sent, rows } = makeDeps({
        stored: { payload, delivered: false },
      });
      const response = await handleDigestRequest(post(body), deps);
      assertEquals(response.status, 500);
      assertEquals((await response.json()).error, "snapshot_failed");
      assertEquals(sent, []);
      assert(!calls.includes("markDelivered:2026-12-24"));
      assertEquals(rows.get("2026-12-24"), { payload, delivered: false });
    }
  }
});

Deno.test("摘要：沒有異常時不出現警告行；webhook 很久沒來會寫幾天前", () => {
  const text = formatDigest({
    ...FULL_SNAPSHOT,
    subscriptions: {
      ...FULL_SNAPSHOT.subscriptions,
      paid_tier_but_expired: 0,
      paid_tier_not_production: 0,
    },
    ai: { ...FULL_SNAPSHOT.ai, failed: 0 },
    webhook: {
      received: 0,
      ignored: 0,
      last_received_at: "2026-12-01T00:00:00+00:00",
    },
  });
  assert(!text.includes("⚠️"));
  assertStringIncludes(text, "最後一筆 12/01 08:00（23 天前）");
  assertStringIncludes(
    formatDigest({
      ...FULL_SNAPSHOT,
      webhook: { received: 0, ignored: 0, last_received_at: null },
    }),
    "最後一筆 從未收到",
  );
});

Deno.test("摘要：放得進一則 Discord 訊息", () => {
  assert(formatDigest(FULL_SNAPSHOT).length < 1500);
});

function makeDeps(overrides: {
  /** 那一天已經存好的日帳；沒給就是還沒有。 */
  stored?: { payload: Record<string, unknown>; delivered: boolean };
  notifyOk?: boolean;
  failOn?:
    | "loadSnapshot"
    | "buildSnapshot"
    | "insertSnapshotIfAbsent"
    | "markDelivered";
  /** 來源資料現在算出來的毛收入（模擬事後變少）。 */
  liveGross?: number;
} = {}) {
  const calls: string[] = [];
  const sent: string[] = [];
  const rows = new Map<
    string,
    { payload: Record<string, unknown>; delivered: boolean }
  >();
  if (overrides.stored) rows.set("2026-12-24", { ...overrides.stored });
  const fail = (name: string) => {
    if (overrides.failOn === name) {
      throw new Error(`${name} boom secret-detail`);
    }
  };
  const store: DigestStore = {
    loadSnapshot(day) {
      calls.push(`loadSnapshot:${day}`);
      fail("loadSnapshot");
      const row = rows.get(day);
      return Promise.resolve(row ? { ...row } : null);
    },
    buildSnapshot(day) {
      calls.push(`buildSnapshot:${day}`);
      fail("buildSnapshot");
      return Promise.resolve({
        ...FULL_SNAPSHOT,
        day,
        revenue: {
          ...(FULL_SNAPSHOT.revenue as Record<string, unknown>),
          gross_usd: overrides.liveGross ?? 39.99,
        },
        unavailable: ["cron"],
      });
    },
    insertSnapshotIfAbsent(day, payload) {
      calls.push(`insertSnapshotIfAbsent:${day}`);
      fail("insertSnapshotIfAbsent");
      if (!rows.has(day)) rows.set(day, { payload, delivered: false });
      return Promise.resolve();
    },
    markDelivered(day) {
      calls.push(`markDelivered:${day}`);
      fail("markDelivered");
      const row = rows.get(day);
      if (row) row.delivered = true;
      return Promise.resolve();
    },
  };
  return {
    calls,
    sent,
    rows,
    deps: {
      secret: SECRET,
      now: () => NOW,
      store,
      notify: (content: string) => {
        sent.push(content);
        return Promise.resolve(overrides.notifyOk ?? true);
      },
    },
  };
}

const STORED_1999 = {
  ...FULL_SNAPSHOT,
  day: "2026-12-24",
  revenue: {
    ...(FULL_SNAPSHOT.revenue as Record<string, unknown>),
    gross_usd: 19.99,
  },
  unavailable: [],
};

function post(body?: unknown, secret: string | null = SECRET): Request {
  return new Request("https://example.test/ops-digest", {
    method: "POST",
    headers: secret === null ? {} : { "x-ops-digest-secret": secret },
    body: body === undefined
      ? undefined
      : typeof body === "string"
      ? body
      : JSON.stringify(body),
  });
}

Deno.test("請求：正常流程＝算、存、讀回、發、記已送出，回應不帶任何數字", async () => {
  const { deps, calls, sent, rows } = makeDeps();
  const response = await handleDigestRequest(post(), deps);
  assertEquals(response.status, 200);
  assertEquals(await response.json(), {
    ok: true,
    day: "2026-12-24",
    delivered: true,
    unavailable: ["cron"],
  });
  assertEquals(calls, [
    "loadSnapshot:2026-12-24",
    "buildSnapshot:2026-12-24",
    "insertSnapshotIfAbsent:2026-12-24",
    "loadSnapshot:2026-12-24",
    "markDelivered:2026-12-24",
  ]);
  assertEquals(sent.length, 1);
  assertStringIncludes(sent[0], "每日摘要｜2026-12-24");
  assertEquals(rows.get("2026-12-24")?.delivered, true);
});

Deno.test("請求：同一天已經送過就不重發", async () => {
  const first = makeDeps({
    stored: { payload: STORED_1999, delivered: true },
  });
  const response = await handleDigestRequest(post({}), first.deps);
  assertEquals(response.status, 200);
  assertEquals((await response.json()).alreadyDelivered, true);
  assertEquals(first.calls, ["loadSnapshot:2026-12-24"]);
  assertEquals(first.sent, []);
});

// 主審第 1 輪 P2：付款人刪帳後來源收入變成 0，force 重發不能把存好的 19.99 蓋掉，
// 發出去的也要是當初存的那一份。
Deno.test("請求：force 重發的是存好的那一份，不重算、不覆寫", async () => {
  const forced = makeDeps({
    stored: { payload: STORED_1999, delivered: true },
    liveGross: 0,
  });
  const again = await handleDigestRequest(post({ force: true }), forced.deps);
  assertEquals(again.status, 200);
  assertEquals(forced.calls, [
    "loadSnapshot:2026-12-24",
    "markDelivered:2026-12-24",
  ]);
  assertEquals(forced.sent.length, 1);
  assertStringIncludes(forced.sent[0], "US$19.99");
  assertEquals(forced.rows.get("2026-12-24")?.payload, STORED_1999);
});

Deno.test("請求：force 重發時 Discord 失敗，日帳原封不動", async () => {
  const forced = makeDeps({
    stored: { payload: STORED_1999, delivered: true },
    liveGross: 0,
    notifyOk: false,
  });
  const again = await handleDigestRequest(post({ force: true }), forced.deps);
  assertEquals(again.status, 502);
  assertEquals(forced.calls, ["loadSnapshot:2026-12-24"]);
  assertEquals(forced.rows.get("2026-12-24"), {
    payload: STORED_1999,
    delivered: true,
  });
});

Deno.test("請求：上次存了但沒送到，重試發的是存好的那一份", async () => {
  const retry = makeDeps({
    stored: { payload: STORED_1999, delivered: false },
    liveGross: 0,
  });
  const response = await handleDigestRequest(post(), retry.deps);
  assertEquals(response.status, 200);
  assert(!retry.calls.includes("buildSnapshot:2026-12-24"));
  assert(!retry.calls.includes("insertSnapshotIfAbsent:2026-12-24"));
  assertStringIncludes(retry.sent[0], "US$19.99");
  assertEquals(retry.rows.get("2026-12-24")?.payload, STORED_1999);
});

Deno.test("請求：Discord 沒送到回 502，日帳照存、不記已送出", async () => {
  const { deps, calls, rows } = makeDeps({ notifyOk: false });
  const response = await handleDigestRequest(post(), deps);
  assertEquals(response.status, 502);
  assertEquals((await response.json()).error, "discord_delivery_failed");
  assert(calls.includes("insertSnapshotIfAbsent:2026-12-24"));
  assert(!calls.includes("markDelivered:2026-12-24"));
  assertEquals(rows.get("2026-12-24")?.delivered, false);
});

Deno.test("請求：資料庫出錯回 500，錯誤內容不外流", async () => {
  for (
    const failOn of [
      "loadSnapshot",
      "buildSnapshot",
      "insertSnapshotIfAbsent",
    ] as const
  ) {
    const { deps, sent } = makeDeps({ failOn });
    const response = await handleDigestRequest(post(), deps);
    assertEquals(response.status, 500);
    const text = await response.text();
    assertEquals(JSON.parse(text).error, "snapshot_failed");
    assert(!text.includes("secret-detail"));
    assertEquals(sent, []);
  }
});

// 主審第 1 輪 P2：這支函式不驗 JWT，沒設定密鑰時不能回 5xx——監控對每一個 5xx
// 都送一筆 Sentry，外人可以一直打。
Deno.test("請求：密鑰不對或沒設定都是 401、都不碰資料庫，沒有任何 5xx", async () => {
  const wrong = makeDeps();
  assertEquals(
    (await handleDigestRequest(post({}, "x".repeat(32)), wrong.deps)).status,
    401,
  );
  assertEquals(
    (await handleDigestRequest(post({}, null), wrong.deps)).status,
    401,
  );
  assertEquals(wrong.calls, []);

  for (const secret of [undefined, "", "too-short"]) {
    const unset = makeDeps();
    for (const request of [post(), post({}, null), post({}, "too-short")]) {
      const response = await handleDigestRequest(request, {
        ...unset.deps,
        secret,
      });
      assertEquals(response.status, 401);
      assertEquals((await response.json()).error, "not_configured");
    }
    assertEquals(unset.calls, []);
    assertEquals(unset.sent, []);
  }
});

Deno.test("請求：只收 POST；壞掉的內容與日期回 400", async () => {
  const { deps, calls } = makeDeps();
  assertEquals(
    (await handleDigestRequest(
      new Request("https://example.test/ops-digest", {
        headers: { "x-ops-digest-secret": SECRET },
      }),
      deps,
    )).status,
    405,
  );
  assertEquals((await handleDigestRequest(post("{oops"), deps)).status, 400);
  assertEquals((await handleDigestRequest(post("[1]"), deps)).status, 400);
  assertEquals(
    (await handleDigestRequest(post({ day: "2026-12-25" }), deps)).status,
    400,
  );
  assertEquals(calls, []);
});

Deno.test("請求：可以指定回補某一天", async () => {
  const { deps, calls } = makeDeps();
  const response = await handleDigestRequest(post({ day: "2026-12-20" }), deps);
  assertEquals(response.status, 200);
  assert(calls.includes("buildSnapshot:2026-12-20"));
});

Deno.test("DeepSeek 餘額：整理回應；格式不對回 null", () => {
  assertEquals(
    parseDeepseekBalance({
      is_available: true,
      balance_infos: [
        { currency: "usd", total_balance: "9.87", granted_balance: "0" },
        { currency: "CNY", total_balance: 12 },
        { currency: "??", total_balance: "1" },
        { currency: "USD", total_balance: "abc" },
        null,
      ],
    }),
    {
      available: true,
      balances: [{ currency: "USD", total: 9.87 }, {
        currency: "CNY",
        total: 12,
      }],
    },
  );
  for (
    const body of [null, [], {}, { is_available: "true", balance_infos: [] }, {
      is_available: true,
    }]
  ) {
    assertEquals(parseDeepseekBalance(body), null);
  }
  // 明講不能用時，清單缺了或壞了也要把停用帶出去。
  for (const balance_infos of [undefined, "x", null]) {
    assertEquals(parseDeepseekBalance({ is_available: false, balance_infos }), {
      available: false,
      balances: [],
    });
  }
});

Deno.test("DeepSeek 餘額：沒查不顯示；查不到、夠用、快用完、不能用各一種寫法", () => {
  const line = (deepseek: Parameters<typeof formatDigest>[1]) =>
    formatDigest(FULL_SNAPSHOT, deepseek).split("\n").find((l) =>
      l.startsWith("【DeepSeek 餘額・發送時查詢】")
    );
  assertEquals(line(undefined), undefined);
  assertEquals(line({}), undefined);
  assertEquals(line({ deepseek: null }), "【DeepSeek 餘額・發送時查詢】未取得");
  assertEquals(
    line({
      deepseek: {
        available: true,
        balances: [{ currency: "USD", total: 9.5 }],
      },
    }),
    "【DeepSeek 餘額・發送時查詢】USD 9.50",
  );
  assertEquals(
    line({
      deepseek: {
        available: true,
        balances: [{ currency: "USD", total: 2.99 }],
      },
    }),
    "【DeepSeek 餘額・發送時查詢】⚠️ USD 2.99｜快用完了，請儲值",
  );
  // 人民幣帳戶用人民幣的門檻；有一個幣別還夠就不提醒。
  assertEquals(
    line({
      deepseek: {
        available: true,
        balances: [{ currency: "CNY", total: 19.99 }],
      },
    }),
    "【DeepSeek 餘額・發送時查詢】⚠️ CNY 19.99｜快用完了，請儲值",
  );
  assertEquals(
    line({
      deepseek: {
        available: true,
        balances: [{ currency: "USD", total: 0 }, {
          currency: "CNY",
          total: 50,
        }],
      },
    }),
    "【DeepSeek 餘額・發送時查詢】USD 0.00、CNY 50.00",
  );
  assertEquals(
    line({
      deepseek: {
        available: false,
        balances: [{ currency: "USD", total: 0 }],
      },
    }),
    "【DeepSeek 餘額・發送時查詢】🚨 USD 0.00｜帳戶目前不能呼叫，生活圈會停，請儲值",
  );
  assertEquals(
    line({ deepseek: { available: true, balances: [] } }),
    "【DeepSeek 餘額・發送時查詢】未取得",
  );
  // 主審第 1 輪：停用但沒有金額也要警告；沒設門檻的幣別不拿 0 當門檻。
  assertEquals(
    line({ deepseek: { available: false, balances: [] } }),
    "【DeepSeek 餘額・發送時查詢】🚨 金額未取得｜帳戶目前不能呼叫，生活圈會停，請儲值",
  );
  assertEquals(
    line({
      deepseek: {
        available: true,
        balances: [{ currency: "USD", total: 1 }, {
          currency: "EUR",
          total: 0,
        }],
      },
    }),
    "【DeepSeek 餘額・發送時查詢】⚠️ USD 1.00、EUR 0.00｜快用完了，請儲值",
  );
  assertEquals(
    line({
      deepseek: {
        available: true,
        balances: [{ currency: "USD", total: 1 }, {
          currency: "EUR",
          total: 9,
        }],
      },
    }),
    "【DeepSeek 餘額・發送時查詢】USD 1.00、EUR 9.00",
  );
  assertEquals(
    line({
      deepseek: { available: true, balances: [{ currency: "EUR", total: 0 }] },
    }),
    "【DeepSeek 餘額・發送時查詢】EUR 0.00",
  );
});

Deno.test("請求：餘額查詢失敗或拋例外都不影響摘要發送，也不存進日帳", async () => {
  for (
    const deepseekBalance of [
      () => Promise.resolve(null),
      () => Promise.reject(new Error("boom")),
      () =>
        Promise.resolve({
          available: true,
          balances: [{ currency: "USD", total: 1 }],
        }),
    ]
  ) {
    const h = makeDeps({});
    const response = await handleDigestRequest(post(), {
      ...h.deps,
      deepseekBalance,
    });
    assertEquals(response.status, 200);
    assertEquals(h.sent.length, 1);
    assertStringIncludes(h.sent[0], "【DeepSeek 餘額・發送時查詢】");
    const stored = JSON.stringify([...h.rows.values()]);
    assert(!stored.includes("DeepSeek"));
    assert(!stored.includes("deepseek"));
  }
  // 沒接餘額查詢：摘要照舊，沒有那一行。
  const plain = makeDeps({});
  await handleDigestRequest(post(), plain.deps);
  assert(!plain.sent[0].includes("【DeepSeek 餘額・發送時查詢】"));
});

Deno.test("到期提醒：30 天內才出現；當天與過期用警示；日期壞掉不出現", () => {
  const items = [{ label: "年費", date: "2027-03-01" }];
  // 日帳 1/29 → 1/30 發，還有 30 天。
  assertEquals(formatExpiryReminders("2027-01-28", items), []);
  assertEquals(formatExpiryReminders("2027-01-29", items), [
    "⏰ 年費 2027-03-01 到期，還有 30 天",
  ]);
  assertEquals(formatExpiryReminders("2027-02-27", items), [
    "⏰ 年費 2027-03-01 到期，還有 1 天",
  ]);
  assertEquals(formatExpiryReminders("2027-02-28", items), [
    "🚨 年費今天到期（2027-03-01）",
  ]);
  assertEquals(formatExpiryReminders("2027-03-05", items), [
    "🚨 年費已在 2027-03-01 過期，請立刻處理",
  ]);
  assertEquals(formatExpiryReminders("未知日期", items), []);
  assertEquals(
    formatExpiryReminders("2027-02-27", [{ label: "x", date: "壞的" }]),
    [],
  );
});

Deno.test("到期提醒：還很久時摘要不多任何一行；快到時接在最後", () => {
  assert(!formatDigest(FULL_SNAPSHOT).includes("到期提醒"));
  const near = formatDigest({ ...FULL_SNAPSHOT, day: "2027-02-20" });
  assertStringIncludes(
    near,
    "\n\n【到期提醒】\n⏰ Apple 開發者年費 2027-03-01 到期，還有 8 天\n⏰ 簽章憑證（Distribution） 2027-03-06 到期，還有 13 天\n⏰ 網域 vibesyncai.app 2027-03-12 到期，還有 19 天",
  );
});
