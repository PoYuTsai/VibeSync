// practice-chat draw_profile handler 測試（mock supabase client 覆蓋 RPC 行為）。
// 跑法：deno test --allow-env supabase/functions/practice-chat/draw_handler_test.ts
//
// 不起 HTTP、不連真 Supabase；以 mock client 注入訂閱列、已抽清單與 RPC 回應，驗證
// handler 對 cost0 / 402 升級 / 409 沒帶同意 / cost5 / 429 quota / idempotent replay /
// 撞號重抽 / 無訂閱 / 測試帳號免扣 的處理，以及「不需要 DEEPSEEK_API_KEY」。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  drawQuotaExceededMessage,
  type DrawSupabaseClient,
  handleDrawProfile,
  handleDrawStatus,
  handlePracticeCollection,
} from "./draw_handler.ts";
import type { PracticeDrawRequest } from "./validate.ts";

// 固定 now = Taipei 14:00（過中午 → 今日視窗）；sub reset_at 設同一 UTC 日/月 → 不觸發 reset。
const NOW = new Date("2026-06-26T06:00:00.000Z");
const RESET_AT = "2026-06-26T06:00:00.000Z";

function sub(
  tier: string,
  daily = 0,
  monthly = 0,
): Record<string, unknown> {
  return {
    tier,
    monthly_messages_used: monthly,
    daily_messages_used: daily,
    daily_reset_at: RESET_AT,
    monthly_reset_at: RESET_AT,
  };
}

interface MockOpts {
  sub: Record<string, unknown> | null;
  preparedSub?: Record<string, unknown> | null;
  subError?: string;
  drawn?: string[];
  /** 完整 draw events 列（含 reset_window_start_at）；優先於 drawn。 */
  drawnRows?: Array<Record<string, unknown>>;
  drawnError?: string;
  rpc: Array<{ data?: unknown; error?: string }>;
}

function mockClient(
  opts: MockOpts,
): {
  client: DrawSupabaseClient;
  rpcCalls: Array<Record<string, unknown>>;
  rpcFns: string[];
  prepareCalls: Array<Record<string, unknown>>;
  subscriptionUpdates: Array<Record<string, unknown>>;
} {
  const rpcCalls: Array<Record<string, unknown>> = [];
  const rpcFns: string[] = [];
  const prepareCalls: Array<Record<string, unknown>> = [];
  const subscriptionUpdates: Array<Record<string, unknown>> = [];
  let rpcIdx = 0;

  // deno-lint-ignore no-explicit-any
  const client: any = {
    from(table: string) {
      return {
        select(_cols: string) {
          // builder 同時是 thenable（events 直接 await）與有 maybeSingle（subscriptions）。
          // deno-lint-ignore no-explicit-any
          const builder: any = {
            eq(_c: string, _v: unknown) {
              return builder;
            },
            maybeSingle() {
              return Promise.resolve(
                opts.subError
                  ? { data: null, error: { message: opts.subError } }
                  : { data: opts.sub, error: null },
              );
            },
            // deno-lint-ignore no-explicit-any
            then(onF: any, onR: any) {
              const res = opts.drawnError
                ? { data: null, error: { message: opts.drawnError } }
                : {
                  data: opts.drawnRows ??
                    (opts.drawn ?? []).map((id) => ({ profile_id: id })),
                  error: null,
                };
              return Promise.resolve(res).then(onF, onR);
            },
          };
          return builder;
        },
        update(values: Record<string, unknown>) {
          if (table === "subscriptions") subscriptionUpdates.push(values);
          return {
            eq(_c: string, _v: unknown) {
              return Promise.resolve({ data: null, error: null });
            },
          };
        },
      };
    },
    rpc(fn: string, params: Record<string, unknown>) {
      if (fn === "prepare_practice_subscription_usage") {
        prepareCalls.push(params);
        if (opts.subError) {
          return Promise.resolve({
            data: null,
            error: { message: opts.subError },
          });
        }
        if (opts.preparedSub === null || opts.sub === null) {
          return Promise.resolve({
            data: null,
            error: { message: "PRACTICE_SUBSCRIPTION_NOT_FOUND" },
          });
        }
        return Promise.resolve({
          data: opts.preparedSub ?? opts.sub,
          error: null,
        });
      }
      rpcCalls.push(params);
      rpcFns.push(fn);
      const r = opts.rpc[Math.min(rpcIdx, opts.rpc.length - 1)];
      rpcIdx++;
      return Promise.resolve(
        r.error
          ? { data: null, error: { message: r.error } }
          : { data: r.data ?? null, error: null },
      );
    },
  };

  return {
    client: client as DrawSupabaseClient,
    rpcCalls,
    rpcFns,
    prepareCalls,
    subscriptionUpdates,
  };
}

function req(
  partial: Partial<PracticeDrawRequest> = {},
): PracticeDrawRequest {
  return {
    mode: "draw_profile",
    requestId: "req-1",
    ...partial,
  };
}

function receipt(over: Record<string, unknown> = {}) {
  return {
    profile_id: "practice_girl_007",
    cost_messages: 0,
    free_allowance: 1,
    free_used: 1,
    free_remaining: 0,
    daily_messages_used: 0,
    monthly_messages_used: 0,
    idempotent_replay: false,
    ...over,
  };
}

async function run(
  opts: MockOpts,
  request = req(),
  email: string | null = "user@example.com",
) {
  const { client, rpcCalls, rpcFns, prepareCalls, subscriptionUpdates } =
    mockClient(opts);
  const result = await handleDrawProfile({
    supabase: client,
    userId: "u-1",
    userEmail: email,
    request,
    now: NOW,
  });
  // deno-lint-ignore no-explicit-any
  return {
    result,
    body: result.body as any,
    rpcCalls,
    rpcFns,
    prepareCalls,
    subscriptionUpdates,
  };
}

async function captureWarnings<T>(
  action: () => Promise<T>,
): Promise<{ value: T; warnings: string[] }> {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    return { value: await action(), warnings };
  } finally {
    console.warn = originalWarn;
  }
}

Deno.test("draw prepares subscription resets through the DB row lock", async () => {
  const { result, prepareCalls, subscriptionUpdates } = await run({
    sub: {
      ...sub("starter", 49, 299),
      daily_reset_at: "2026-06-25T00:00:00.000Z",
      monthly_reset_at: "2026-05-01T00:00:00.000Z",
    },
    preparedSub: sub("starter", 0, 0),
    drawn: [],
    rpc: [{ data: receipt() }],
  });

  assertEquals(result.status, 200);
  assertEquals(prepareCalls, [{ p_user_id: "u-1" }]);
  assertEquals(subscriptionUpdates, []);
});

// ── Free（贈抽制：判定/消耗全在 RPC 交易內，Edge 只傳純 tier 額度）──────────
Deno.test("Free：p_free_allowance 一律傳 0（贈抽由 RPC 內部合併判定）", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("free", 3, 5),
    drawn: [],
    rpc: [{
      data: receipt({
        profile_id: "practice_girl_007",
        // RPC 內含贈抽時回傳有效額度 1（tier 0 + bonus 1）。
        free_allowance: 1,
        free_used: 1,
        free_remaining: 0,
        daily_messages_used: 3,
        monthly_messages_used: 5,
      }),
    }],
  });
  assertEquals(result.status, 200);
  assertEquals(body.profile.profileId, "practice_girl_007");
  assertEquals(body.draw.costMessages, 0);
  // 回應的 freeAllowance 以 RPC receipt 為準（含贈抽），不是 Edge 端 tier 值。
  assertEquals(body.draw.freeAllowance, 1);
  // Free 不可付費額外抽 → 成功 payload 絕不宣傳加抽價格與次數（0）。
  assertEquals(body.draw.extraCostMessages, 0);
  assertEquals(body.draw.extraRemaining, 0);
  // Edge 只傳純 tier 額度，絕不 +1（Codex P1：先讀後傳會跨窗雙花）。
  assertEquals(rpcCalls[0].p_free_allowance, 0);
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
  // 不能加抽也傳合法價格 20（RPC 只驗值）、不設上限。
  assertEquals(rpcCalls[0].p_extra_cost, 20);
  assertEquals(rpcCalls[0].p_extra_limit, null);
  assertEquals(rpcCalls[0].p_charge_quota, true);
});

Deno.test("Starter：p_free_allowance 一律傳 1（不含贈抽）", async () => {
  const { rpcCalls } = await run({
    sub: sub("starter", 0, 0),
    drawn: [],
    rpc: [{ data: receipt({ free_allowance: 2, free_used: 2 }) }],
  });
  assertEquals(rpcCalls[0].p_free_allowance, 1);
});

Deno.test("Essential：p_free_allowance 一律傳 2", async () => {
  const { rpcCalls } = await run({
    sub: sub("essential", 0, 0),
    drawn: [],
    rpc: [{ data: receipt({ free_allowance: 2, free_used: 1 }) }],
  });
  assertEquals(rpcCalls[0].p_free_allowance, 2);
});

// ── Free 第二抽 → 402 升級 ─────────────────────────────────────────────
Deno.test("Free 免費用完：RPC RAISE upgrade → 402 practice_draw_upgrade_required", async () => {
  const { result, body } = await run({
    sub: sub("free", 3, 5),
    drawn: ["practice_girl_007"],
    rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
  });
  assertEquals(result.status, 402);
  assertEquals(body.error, "practice_draw_upgrade_required");
  // free 每日額度已移除（無贈抽時 allowance 0）。
  assertEquals(body.draw.freeAllowance, 0);
  assertEquals(body.draw.freeRemaining, 0);
  // 402＝該 tier 不可付費額外抽 → 絕不宣傳加抽價格。
  assertEquals(body.draw.extraCostMessages, 0);
  assert(typeof body.draw.nextResetAt === "string");
});

// ── Essential 付費額外抽 → cost 20（第二刀）──────────────────────────────
Deno.test("Essential 額外抽（帶同意）：cost 20、用掉今天那 1 次，限額/付費旗標/上限傳給 RPC 正確", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 8, 20),
    drawn: ["a", "b"],
    rpc: [{
      data: receipt({
        profile_id: "practice_girl_010",
        cost_messages: 20,
        free_allowance: 2,
        free_used: 2,
        free_remaining: 0,
        daily_messages_used: 28,
        monthly_messages_used: 40,
        paid_extra_used: 1,
      }),
    }],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 20 }));
  assertEquals(result.status, 200);
  assertEquals(body.profile.profileId, "practice_girl_010");
  assertEquals(body.draw.costMessages, 20);
  // 加抽價照方案宣傳 20；今天那 1 次用掉了。
  assertEquals(body.draw.extraCostMessages, 20);
  assertEquals(body.draw.extraRemaining, 0);
  assertEquals(body.usage.dailyUsed, 28);
  assertEquals(rpcCalls[0].p_extra_cost, 20);
  assertEquals(rpcCalls[0].p_extra_limit, 1);
  assertEquals(body.usage.dailyLimit, 120);
  assertEquals(body.usage.monthlyLimit, 800);
  assertEquals(rpcCalls[0].p_free_allowance, 2);
  assertEquals(rpcCalls[0].p_allow_paid_extra, true);
  assertEquals(rpcCalls[0].p_daily_limit, 120);
  assertEquals(rpcCalls[0].p_monthly_limit, 800);
});

// ── Starter 不能加抽（抽卡額度改版 D3）→ 402 ────────────────────────────
Deno.test("Starter 免費用完：不能加抽（帶了同意也一樣）→ 402 practice_draw_upgrade_required，不出價", async () => {
  for (const confirmPaidExtra of [undefined, true]) {
    const label = `confirmPaidExtra=${confirmPaidExtra}`;
    const { result, body, rpcCalls } = await run({
      sub: sub("starter", 8, 20),
      drawn: ["a"],
      rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
    }, req({ confirmPaidExtra }));
    assertEquals(rpcCalls[0].p_free_allowance, 1, label);
    assertEquals(rpcCalls[0].p_allow_paid_extra, false, label);
    assertEquals(rpcCalls[0].p_extra_cost, 20, label);
    assertEquals(rpcCalls[0].p_extra_limit, null, label);
    assertEquals(result.status, 402, label);
    assertEquals(body.error, "practice_draw_upgrade_required", label);
    assertEquals(body.draw.freeAllowance, 1, label);
    assertEquals(body.draw.freeRemaining, 0, label);
    assertEquals(body.draw.extraCostMessages, 0, label);
  }
});

// ── 扣額度一定要同意（抽卡額度改版 D12，2026-11-03）──────────────────────
Deno.test("可加抽方案（Essential）免費用完、沒帶同意：RPC 不准扣，upgrade → 409 practice_draw_confirm_required，不扣費", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 8, 20),
    drawn: ["a", "b"],
    rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
  });
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
  assertEquals(result.status, 409);
  assertEquals(body.error, "practice_draw_confirm_required");
  assertEquals(body.message, "這一次會扣額度，請先確認。");
  assertEquals(body.draw.freeAllowance, 2);
  assertEquals(body.draw.freeRemaining, 0);
  assertEquals(body.draw.extraCostMessages, 20);
  assertEquals(body.draw.extraRemaining, 1);
  assert(typeof body.draw.nextResetAt === "string");
  // 沒有扣費的痕跡：不回 profile、不回 usage。
  assertEquals(body.profile, undefined);
  assertEquals(body.usage, undefined);
});

// ── 同意綁價格（第二刀預審 P2-2）─────────────────────────────────────────
Deno.test("同意帶的價格跟現價一樣（20）→ RPC 准扣", async () => {
  const { rpcCalls } = await run({
    sub: sub("essential", 0, 0),
    drawnRows: essentialWindowRows(0),
    rpc: [{ data: receipt({ cost_messages: 20, paid_extra_used: 1 }) }],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 20 }));
  assertEquals(rpcCalls[0].p_allow_paid_extra, true);
});

Deno.test("同意帶的價格跟現價不同（畫面還寫 5 則）→ 當沒同意，回 409 附新價格 20，不扣", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 0, 0),
    drawnRows: essentialWindowRows(0),
    rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 5 }));
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
  assertEquals(result.status, 409);
  assertEquals(body.error, "practice_draw_confirm_required");
  assertEquals(body.draw.extraCostMessages, 20);
});

Deno.test("舊 App 只帶同意、沒帶價格 → 不准新的加抽，回 429 請更新（不是 409，不扣）", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 0, 0),
    drawnRows: essentialWindowRows(0),
    rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
  }, req({ confirmPaidExtra: true }));
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
  assertEquals(result.status, 429);
  assertEquals(body.error, "practice_draw_update_required");
  assertEquals(body.profile, undefined);
});

Deno.test("舊 App 只帶同意、沒帶價格：已經扣過的同一個 requestId 照舊回放", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 20, 20),
    drawnRows: essentialWindowRows(1),
    rpc: [{
      data: receipt({
        profile_id: "practice_girl_010",
        cost_messages: 20,
        paid_extra_used: 1,
        idempotent_replay: true,
      }),
    }],
  }, req({ confirmPaidExtra: true }));
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
  assertEquals(result.status, 200);
  assertEquals(body.profile.profileId, "practice_girl_010");
});

Deno.test("圖鑑只差一張、撞號重抽退到收藏過的角色：這一抽不准扣（帶了同意也一樣），免費用完回用完", async () => {
  const lastOne = "practice_girl_033";
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 0, 0),
    drawnRows: historyRows(
      LEGACY_IDS.filter((id) => id !== lastOne),
      OLD_WINDOW_TS,
    ),
    rpc: [
      { error: "PRACTICE_DRAW_PROFILE_CONFLICT" },
      { error: "PRACTICE_DRAW_UPGRADE_REQUIRED" },
    ],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 20 }));
  assertEquals(rpcCalls.length, 2);
  // 第一次是唯一沒收藏的那一位，准扣；撞號後退到收藏過的，不准扣。
  assertEquals(rpcCalls[0].p_profile_id, lastOne);
  assertEquals(rpcCalls[0].p_allow_paid_extra, true);
  assertEquals(rpcCalls[1].p_allow_paid_extra, false);
  assertUsedUp(result, body);
});

// ── 今天的翻牌都用完了（第二刀，D11）：429 practice_draw_used_up ───────────
/** 本窗：免費 2 次＋扣費加抽 [paid] 次。 */
function essentialWindowRows(paid: number): Array<Record<string, unknown>> {
  return [
    {
      profile_id: "practice_girl_001",
      reset_window_start_at: CURRENT_WINDOW_TS,
      cost_messages: 0,
    },
    {
      profile_id: "practice_girl_002",
      reset_window_start_at: CURRENT_WINDOW_TS,
      cost_messages: 0,
    },
    ...Array.from({ length: paid }, (_, i) => ({
      profile_id: `practice_girl_0${10 + i}`,
      reset_window_start_at: CURRENT_WINDOW_TS,
      cost_messages: 20,
    })),
    // 上一窗的加抽不算這一窗。
    {
      profile_id: "practice_girl_050",
      reset_window_start_at: OLD_WINDOW_TS,
      cost_messages: 20,
    },
  ];
}

function assertUsedUp(
  result: { status: number },
  body: Record<string, unknown>,
) {
  assertEquals(result.status, 429);
  assertEquals(body.error, "practice_draw_used_up");
  assertEquals(body.message, "今天的翻牌用完了，每天中午 12 點恢復。");
  // deno-lint-ignore no-explicit-any
  const draw = body.draw as any;
  assertEquals(draw.freeRemaining, 0);
  assertEquals(draw.extraCostMessages, 0);
  assertEquals(draw.extraRemaining, 0);
  assert(typeof draw.nextResetAt === "string");
  // 跟「訊息額度不足」的 429 分開：不帶訊息額度欄位。
  for (
    const key of ["used", "limit", "reason", "quotaNeeded", "dailyRemaining"]
  ) {
    assertEquals(key in body, false, key);
  }
  assertEquals(body.profile, undefined);
}

Deno.test("Essential 沒帶同意、本窗已加抽 → 429 practice_draw_used_up（不是 409）", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 30, 50),
    drawnRows: essentialWindowRows(1),
    rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
  });
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
  assertUsedUp(result, body);
});

Deno.test("Essential 沒帶同意、本窗還沒加抽（上一窗的不算）→ 409 先問", async () => {
  const { result, body } = await run({
    sub: sub("essential", 30, 50),
    drawnRows: essentialWindowRows(0),
    rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
  });
  assertEquals(result.status, 409);
  assertEquals(body.draw.extraRemaining, 1);
});

Deno.test("RPC 加抽上限（併發後到者）→ 429 practice_draw_used_up、Essential 那句、沒有訊息額度欄位", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 30, 50),
    drawnRows: essentialWindowRows(0),
    rpc: [{ error: "PRACTICE_DRAW_EXTRA_LIMIT_REACHED" }],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 20 }));
  assertEquals(rpcCalls[0].p_allow_paid_extra, true);
  assertEquals(rpcCalls[0].p_extra_limit, 1);
  assertUsedUp(result, body);
});

Deno.test("Essential 圖鑑集滿：不開放付費加抽（帶了同意也一樣），upgrade → 429 used_up", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("essential", 0, 0),
    drawnRows: historyRows(LEGACY_IDS, OLD_WINDOW_TS),
    rpc: [{ error: "PRACTICE_DRAW_UPGRADE_REQUIRED" }],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 20 }));
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
  assertUsedUp(result, body);
});

Deno.test("Essential 圖鑑集滿、免費翻成功：價格照方案給 20、剩 0 次（不能加抽；給 0 的話 App 分不出 Essential）", async () => {
  const { result, body } = await run({
    sub: sub("essential", 0, 0),
    drawnRows: historyRows(LEGACY_IDS, OLD_WINDOW_TS),
    rpc: [{
      data: receipt({
        free_allowance: 2,
        free_used: 1,
        free_remaining: 1,
        paid_extra_used: 0,
      }),
    }],
  });
  assertEquals(result.status, 200);
  assertEquals(body.draw.extraCostMessages, 20);
  assertEquals(body.draw.extraRemaining, 0);
});

Deno.test("同意只認 true：confirmPaidExtra 以外的請求一律不准 RPC 扣", async () => {
  const { rpcCalls } = await run({
    sub: sub("essential", 0, 0),
    drawn: [],
    rpc: [{ data: receipt() }],
  }, req({ confirmPaidExtra: undefined }));
  assertEquals(rpcCalls[0].p_allow_paid_extra, false);
});

Deno.test("免費翻成功（沒帶同意）：回應照方案宣傳加抽價與剩幾次（Essential 20／1、Starter 0／0）", async () => {
  for (
    const [tier, extraCost, extraRemaining] of [
      ["essential", 20, 1],
      ["starter", 0, 0],
    ] as const
  ) {
    const { result, body, rpcCalls } = await run({
      sub: sub(tier, 0, 0),
      drawn: [],
      rpc: [{
        data: receipt({
          cost_messages: 0,
          free_allowance: 2,
          free_used: 1,
          free_remaining: 1,
          paid_extra_used: 0,
        }),
      }],
    });
    assertEquals(result.status, 200, tier);
    assertEquals(body.draw.costMessages, 0, tier);
    assertEquals(rpcCalls[0].p_allow_paid_extra, false, tier);
    assertEquals(body.draw.extraCostMessages, extraCost, tier);
    assertEquals(body.draw.extraRemaining, extraRemaining, tier);
  }
});

// ── 付費額外抽但 quota 不足 → 429 ──────────────────────────────────────
Deno.test("Essential 額外抽 quota 不足：RPC RAISE daily → 429 quota payload", async () => {
  const { result, body } = await run({
    sub: sub("essential", 119, 100),
    drawn: ["a", "b"],
    rpc: [{ error: "PRACTICE_DRAW_QUOTA_EXCEEDED_DAILY" }],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 20 }));
  assertEquals(result.status, 429);
  assertEquals(body.error, "Daily limit exceeded");
  assertEquals(body.dailyLimit, 120);
  assertEquals(body.quotaNeeded, 20);
  // 翻牌的說法（Onboarding 第 2 步）：講中午 12 點恢復，不是一般額度的早上 8 點；
  // Essential 不叫他升級。
  assertEquals(body.message, "今天的翻牌用完了，每天中午 12 點恢復。");
});

Deno.test("Essential 額外抽 quota 不足：RPC RAISE monthly → 429 monthly payload", async () => {
  const { result, body } = await run({
    sub: sub("essential", 10, 800),
    drawn: ["a", "b", "c", "d", "e"],
    rpc: [{ error: "PRACTICE_DRAW_QUOTA_EXCEEDED_MONTHLY" }],
  }, req({ confirmPaidExtra: true, confirmPaidExtraCost: 20 }));
  assertEquals(result.status, 429);
  assertEquals(body.error, "Monthly limit exceeded");
  assertEquals(body.monthlyLimit, 800);
  // 每月額度不夠也一樣：免費翻牌照樣中午恢復；Essential 不叫他升級。
  assertEquals(body.message, "今天的翻牌用完了，每天中午 12 點恢復。");
});

Deno.test("翻牌 429 的說法：Starter 可以升級，Essential 只講恢復時間，不認得的方案當免費", () => {
  assertEquals(
    drawQuotaExceededMessage("starter"),
    "今天的翻牌用完了，每天中午 12 點恢復；也可以升級。",
  );
  assertEquals(
    drawQuotaExceededMessage("essential"),
    "今天的翻牌用完了，每天中午 12 點恢復。",
  );
  assertEquals(
    drawQuotaExceededMessage("unknown_tier"),
    drawQuotaExceededMessage("free"),
  );
  for (const tier of ["free", "starter", "essential"]) {
    const text = drawQuotaExceededMessage(tier);
    assert(!text.includes("明天"), `${tier} 不能說明天`);
    assert(!text.includes("早上 8 點"), `${tier} 翻牌不是早上 8 點恢復`);
  }
});

// ── idempotent replay：回原本抽到的那一位 ──────────────────────────────
Deno.test("idempotent replay：RPC 回原 profile_id → 回應用 receipt 的人，不是本地重選", async () => {
  const { result, body } = await run({
    sub: sub("starter", 0, 0),
    drawn: [],
    rpc: [{
      data: receipt({
        profile_id: "practice_girl_002",
        cost_messages: 0,
        free_allowance: 3,
        free_used: 1,
        free_remaining: 2,
        idempotent_replay: true,
      }),
    }],
  }, req({ currentProfileId: "practice_girl_001" }));
  assertEquals(result.status, 200);
  assertEquals(body.profile.profileId, "practice_girl_002");
  assertEquals(body.draw.freeRemaining, 2);
});

// ── 撞號重抽：第一次 conflict，第二次成功 ──────────────────────────────
Deno.test("撞號：RPC 第一次 PROFILE_CONFLICT → 換一張重抽，第二次成功（呼叫 2 次）", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("starter", 0, 0),
    drawn: [],
    rpc: [
      { error: "PRACTICE_DRAW_PROFILE_CONFLICT" },
      { data: receipt({ profile_id: "practice_girl_015", free_allowance: 3 }) },
    ],
  });
  assertEquals(result.status, 200);
  assertEquals(body.profile.profileId, "practice_girl_015");
  assertEquals(rpcCalls.length, 2);
  // 兩次帶不同候選 profile（換一張）
  assert(rpcCalls[0].p_profile_id !== rpcCalls[1].p_profile_id);
});

// ── 無訂閱 → 403，且不呼叫 RPC ─────────────────────────────────────────
Deno.test("無訂閱列：403 No subscription，不呼叫 RPC", async () => {
  const { result, body, rpcCalls } = await run({ sub: null, rpc: [] });
  assertEquals(result.status, 403);
  assertEquals(body.error, "No subscription found");
  assertEquals(rpcCalls.length, 0);
});

// ── 測試帳號：p_charge_quota=false（仍寫 event）──────────────────────────
Deno.test("測試帳號：傳給 RPC p_charge_quota=false（免扣但仍記錄）", async () => {
  const { rpcCalls } = await run(
    {
      sub: sub("starter", 8, 20),
      drawn: ["a", "b", "c"],
      rpc: [{ data: receipt({ cost_messages: 5, free_allowance: 3 }) }],
    },
    req(),
    "vibesync.test@gmail.com",
  );
  assertEquals(rpcCalls[0].p_charge_quota, false);
});

// ── 不需要 DEEPSEEK_API_KEY ─────────────────────────────────────────────
Deno.test("draw handler 不需要 DEEPSEEK_API_KEY（移除 env 仍正常）", async () => {
  const prev = Deno.env.get("DEEPSEEK_API_KEY");
  Deno.env.delete("DEEPSEEK_API_KEY");
  try {
    const { result } = await run({
      sub: sub("free", 0, 0),
      drawn: [],
      rpc: [{ data: receipt() }],
    });
    assertEquals(result.status, 200);
  } finally {
    if (prev !== undefined) Deno.env.set("DEEPSEEK_API_KEY", prev);
  }
});

// ── catalogSize 相容 gate 接線（handler → selectPracticeDrawProfile）────────
// 舊 client（無 catalogSize）候選一律 001–060；新 client 宣告 100 → 可及全池。
// 斷言對象是傳給 RPC 的 p_profile_id（= server 選的候選），不依賴 RPC 回應內容。

function girlIndexOf(profileId: unknown): number {
  return Number(String(profileId).replace("practice_girl_", ""));
}

Deno.test("catalogSize 缺席：多 requestId 掃描，RPC 候選全部 ≤ 060", async () => {
  for (let i = 0; i < 40; i++) {
    const { rpcCalls } = await run(
      { sub: sub("free", 0, 0), drawn: [], rpc: [{ data: receipt() }] },
      req({ requestId: `legacy-${i}` }),
    );
    const idx = girlIndexOf(rpcCalls[0].p_profile_id);
    if (!(idx >= 1 && idx <= 60)) {
      throw new Error(
        `無 catalogSize 候選逃出舊池：${rpcCalls[0].p_profile_id}`,
      );
    }
  }
});

Deno.test("catalogSize=100：多 requestId 掃描，RPC 候選出現 061+（全池打開）", async () => {
  let sawExpanded = false;
  for (let i = 0; i < 40; i++) {
    const { rpcCalls } = await run(
      { sub: sub("free", 0, 0), drawn: [], rpc: [{ data: receipt() }] },
      req({ requestId: `full-${i}`, catalogSize: 100 }),
    );
    if (girlIndexOf(rpcCalls[0].p_profile_id) > 60) sawExpanded = true;
  }
  assert(
    sawExpanded,
    "catalogSize=100 掃 40 個 requestId 應至少一個候選 > 060",
  );
});

// ── 永久去重（全歷史排除）＋池抽滿降級回視窗排除 ─────────────────────────
// NOW = Taipei 2026-06-26 14:00 → 本窗起點 2026-06-26T04:00:00Z。
// rows 用 PostgREST timestamptz 常見格式（+00:00）驗 handler 不靠字串比對。

const CURRENT_WINDOW_TS = "2026-06-26T04:00:00+00:00";
const OLD_WINDOW_TS = "2026-06-20T04:00:00+00:00";

function historyRows(
  ids: string[],
  resetWindowStartAt: string,
): Array<Record<string, unknown>> {
  return ids.map((id) => ({
    profile_id: id,
    reset_window_start_at: resetWindowStartAt,
  }));
}

const LEGACY_IDS = Array.from(
  { length: 60 },
  (_, i) => `practice_girl_${String(i + 1).padStart(3, "0")}`,
);

Deno.test("永久去重：舊視窗歷史也排除（全池-1 → 候選必為唯一剩餘）", async () => {
  const excludedIds = LEGACY_IDS.filter((id) => id !== "practice_girl_033");
  const { result, rpcCalls } = await run({
    sub: sub("free", 0, 0),
    drawnRows: historyRows(excludedIds, OLD_WINDOW_TS),
    rpc: [{ data: receipt({ profile_id: "practice_girl_033" }) }],
  });
  assertEquals(result.status, 200);
  assertEquals(rpcCalls[0].p_profile_id, "practice_girl_033");
});

Deno.test("池抽滿：全歷史覆蓋全池 → 降級回視窗排除，仍成功回卡且 response 形狀不變", async () => {
  const { result, body, rpcCalls } = await run({
    sub: sub("free", 0, 0),
    drawnRows: [
      ...historyRows(LEGACY_IDS, OLD_WINDOW_TS),
      ...historyRows(["practice_girl_005"], CURRENT_WINDOW_TS),
    ],
    rpc: [{ data: receipt() }],
  });
  assertEquals(result.status, 200);
  assertEquals(rpcCalls.length, 1);
  // 降級後仍要排除本窗已抽（絕不同窗重複），且不逃出切池。
  assert(rpcCalls[0].p_profile_id !== "practice_girl_005");
  const idx = girlIndexOf(rpcCalls[0].p_profile_id);
  assert(
    idx >= 1 && idx <= 60,
    `降級候選逃出舊池：${rpcCalls[0].p_profile_id}`,
  );
  // response 形狀不變（profile / draw / usage 三段齊全）。
  assertEquals(body.profile.profileId, "practice_girl_007");
  assertEquals(body.draw.freeAllowance, 1);
  assertEquals(typeof body.usage.monthlyUsed, "number");
});

Deno.test("duplicate telemetry：非 replay、非池滿退避卻回歷史角色 → 記 unexpected", async () => {
  const { value, warnings } = await captureWarnings(() =>
    run({
      sub: sub("starter", 0, 0),
      drawnRows: historyRows(["practice_girl_002"], OLD_WINDOW_TS),
      rpc: [{
        data: receipt({
          profile_id: "practice_girl_002",
          idempotent_replay: false,
          free_allowance: 3,
        }),
      }],
    })
  );

  assertEquals(value.result.status, 200); // telemetry 絕不把已成功 RPC 改成失敗
  assert(
    warnings.some((line) =>
      line.includes('"event":"practice_draw_unexpected_duplicate"') &&
      line.includes('"historicalDuplicate":true')
    ),
    `應記 unexpected duplicate，實際 warnings=${warnings.join(" | ")}`,
  );
});

Deno.test("duplicate telemetry：非 replay 卻回目前角色 → 即使非歷史重複也記 unexpected", async () => {
  const { value, warnings } = await captureWarnings(() =>
    run(
      {
        sub: sub("starter", 0, 0),
        drawnRows: [],
        rpc: [{
          data: receipt({
            profile_id: "practice_girl_001",
            idempotent_replay: false,
            free_allowance: 3,
          }),
        }],
      },
      req({ currentProfileId: "practice_girl_001" }),
    )
  );

  assertEquals(value.result.status, 200);
  assert(
    warnings.some((line) =>
      line.includes('"event":"practice_draw_unexpected_duplicate"') &&
      line.includes('"currentProfileDuplicate":true')
    ),
    `應記 current-profile duplicate，實際 warnings=${warnings.join(" | ")}`,
  );
});

Deno.test("duplicate telemetry：idempotent replay 與池滿退避的歷史重複都不誤報", async () => {
  const replay = await captureWarnings(() =>
    run({
      sub: sub("starter", 0, 0),
      drawnRows: historyRows(["practice_girl_002"], OLD_WINDOW_TS),
      rpc: [{
        data: receipt({
          profile_id: "practice_girl_002",
          idempotent_replay: true,
          free_allowance: 3,
        }),
      }],
    })
  );
  assertEquals(replay.value.result.status, 200);
  assertEquals(
    replay.warnings.some((line) =>
      line.includes('"event":"practice_draw_unexpected_duplicate"')
    ),
    false,
  );

  const fallback = await captureWarnings(() =>
    run({
      sub: sub("starter", 0, 0),
      drawnRows: historyRows(LEGACY_IDS, OLD_WINDOW_TS),
      rpc: [{
        data: receipt({
          profile_id: "practice_girl_007",
          idempotent_replay: false,
          free_allowance: 3,
        }),
      }],
    })
  );
  assertEquals(fallback.value.result.status, 200);
  assert(
    fallback.warnings.some((line) =>
      line.includes('"event":"practice_draw_dedup_fallback"')
    ),
  );
  assertEquals(
    fallback.warnings.some((line) =>
      line.includes('"event":"practice_draw_unexpected_duplicate"')
    ),
    false,
  );
});

// ── SR 限定翻牌券（srTicket: true）────────────────────────────────────────

import { GIRL_PROFILES } from "./practice_persona.ts";

const SR_IDS = new Set(
  GIRL_PROFILES.filter((g) => g.rarity === "sr").map((g) => g.profileId),
);
const FIRST_SR_ID = [...SR_IDS][0];

function srTicketReq(partial: Partial<PracticeDrawRequest> = {}) {
  return req({ srTicket: true, catalogSize: 100, ...partial });
}

Deno.test("SR 券抽：走 claim_practice_sr_ticket_draw、候選必為 SR、cost 0、不碰主 RPC", async () => {
  const { result, body, rpcCalls, rpcFns, subscriptionUpdates } = await run(
    {
      sub: sub("starter"),
      rpc: [{
        data: { profile_id: FIRST_SR_ID, idempotent_replay: false },
      }],
    },
    srTicketReq(),
  );
  assertEquals(result.status, 200);
  assertEquals(rpcFns, ["claim_practice_sr_ticket_draw"]);
  assert(SR_IDS.has(String(rpcCalls[0].p_profile_id)), "候選必為 SR");
  assertEquals(rpcCalls[0].p_request_id, "req-1");
  assertEquals(body.profile.profileId, FIRST_SR_ID);
  assertEquals(body.draw.costMessages, 0);
  assertEquals(body.draw.srTicket, true);
  // 券抽不扣一般 quota。
  assertEquals(subscriptionUpdates.length, 0);
});

Deno.test("SR 券抽：Free tier 也走券 RPC（授權在 DB 券列，不驗當下 tier）", async () => {
  const { result, rpcFns } = await run(
    {
      sub: sub("free"),
      rpc: [{
        data: { profile_id: FIRST_SR_ID, idempotent_replay: false },
      }],
    },
    srTicketReq(),
  );
  assertEquals(result.status, 200);
  assertEquals(rpcFns, ["claim_practice_sr_ticket_draw"]);
});

Deno.test("SR 券抽：無券/已用 → 409 sr_ticket_not_available", async () => {
  const { result, body } = await run(
    {
      sub: sub("starter"),
      rpc: [{ error: "PRACTICE_SR_TICKET_NOT_AVAILABLE" }],
    },
    srTicketReq(),
  );
  assertEquals(result.status, 409);
  assertEquals(body.error, "sr_ticket_not_available");
});

Deno.test("SR 券抽：同窗撞號 → 換一張 SR 重抽（兩次候選不同且都 SR）", async () => {
  const { result, rpcCalls } = await run(
    {
      sub: sub("starter"),
      rpc: [
        { error: "PRACTICE_DRAW_PROFILE_CONFLICT" },
        { data: { profile_id: FIRST_SR_ID, idempotent_replay: false } },
      ],
    },
    srTicketReq(),
  );
  assertEquals(result.status, 200);
  assertEquals(rpcCalls.length, 2);
  assert(SR_IDS.has(String(rpcCalls[0].p_profile_id)));
  assert(SR_IDS.has(String(rpcCalls[1].p_profile_id)));
  assert(rpcCalls[0].p_profile_id !== rpcCalls[1].p_profile_id);
});

Deno.test("SR 券抽：冪等 replay → 一律回 ledger 上原本抽到的 SR", async () => {
  const { result, body, rpcFns } = await run(
    {
      sub: sub("starter"),
      rpc: [{
        data: { profile_id: FIRST_SR_ID, idempotent_replay: true },
      }],
    },
    srTicketReq(),
  );
  assertEquals(result.status, 200);
  assertEquals(rpcFns, ["claim_practice_sr_ticket_draw"]);
  assertEquals(body.profile.profileId, FIRST_SR_ID);
});

Deno.test("SR 券抽：SR 全收藏 → 降級允許重複，仍只出 SR、不 500", async () => {
  const { result, rpcCalls } = await run(
    {
      sub: sub("starter"),
      drawn: [...SR_IDS],
      rpc: [{
        data: { profile_id: FIRST_SR_ID, idempotent_replay: false },
      }],
    },
    srTicketReq(),
  );
  assertEquals(result.status, 200);
  assert(SR_IDS.has(String(rpcCalls[0].p_profile_id)));
});

// ── draw_status（圖鑑額度列 v2：唯讀，不 prepare、不扣費）─────────────────

async function runStatus(opts: MockOpts) {
  const { client, rpcCalls, rpcFns, prepareCalls } = mockClient(opts);
  const result = await handleDrawStatus({
    supabase: client,
    userId: "u-1",
    now: NOW,
  });
  // deno-lint-ignore no-explicit-any
  return { result, body: result.body as any, rpcCalls, rpcFns, prepareCalls };
}

Deno.test("draw_status：Starter → 唯讀 RPC 收 allowance 1＋台北中午窗；200 對映回值；不能加抽 → 加抽價 0", async () => {
  const { result, body, rpcCalls, rpcFns, prepareCalls } = await runStatus({
    sub: sub("starter"),
    rpc: [{ data: { free_allowance: 1, free_used: 1, free_remaining: 0 } }],
  });
  assertEquals(result.status, 200);
  // 唯讀鐵則：絕不呼叫 prepare（那會 row lock＋reset 寫入）。
  assertEquals(prepareCalls.length, 0);
  assertEquals(rpcFns, ["get_practice_draw_status"]);
  assertEquals(rpcCalls[0].p_free_allowance, 1);
  // NOW=Taipei 14:00 → 窗起點今日台北中午（04:00Z）、下次重置明日同時刻。
  assertEquals(rpcCalls[0].p_reset_window_start_at, "2026-06-26T04:00:00.000Z");
  assertEquals(body.draw.freeAllowance, 1);
  assertEquals(body.draw.freeUsed, 1);
  assertEquals(body.draw.freeRemaining, 0);
  assertEquals(body.draw.nextResetAt, "2026-06-27T04:00:00.000Z");
  assertEquals(body.draw.extraCostMessages, 0);
});

Deno.test("draw_status：Essential → allowance 2；能加抽 → 加抽價 20、今天還剩 1 次（D13、第二刀）", async () => {
  const { result, body, rpcCalls } = await runStatus({
    sub: sub("essential"),
    drawnRows: essentialWindowRows(0),
    rpc: [{ data: { free_allowance: 2, free_used: 2, free_remaining: 0 } }],
  });
  assertEquals(result.status, 200);
  assertEquals(rpcCalls[0].p_free_allowance, 2);
  assertEquals(body.draw.freeRemaining, 0);
  assertEquals(body.draw.extraCostMessages, 20);
  assertEquals(body.draw.extraRemaining, 1);
});

Deno.test("draw_status：Essential 本窗已加抽 1 次 → 今天剩 0 次（上一窗的不算）", async () => {
  const { body } = await runStatus({
    sub: sub("essential"),
    drawnRows: essentialWindowRows(1),
    rpc: [{ data: { free_allowance: 2, free_used: 2, free_remaining: 0 } }],
  });
  assertEquals(body.draw.extraCostMessages, 20);
  assertEquals(body.draw.extraRemaining, 0);
});

Deno.test("draw_status：Essential 查加抽紀錄失敗 → 500 draw_status_failed（client fail-quiet）", async () => {
  const { result, body } = await runStatus({
    sub: sub("essential"),
    drawnError: "boom",
    rpc: [{ data: { free_allowance: 2, free_used: 0, free_remaining: 2 } }],
  });
  assertEquals(result.status, 500);
  assertEquals(body.error, "draw_status_failed");
});

Deno.test("draw_status：Free → 加抽價 0（不能加抽，不出價）", async () => {
  const { result, body } = await runStatus({
    sub: sub("free"),
    rpc: [{ data: { free_allowance: 0, free_used: 0, free_remaining: 0 } }],
  });
  assertEquals(result.status, 200);
  assertEquals(body.draw.extraCostMessages, 0);
});

Deno.test("draw_status：無訂閱列 → 403 fail-closed（claim 同語意），不呼叫 RPC", async () => {
  const { result, body, rpcCalls } = await runStatus({
    sub: null,
    rpc: [{ data: { free_allowance: 1, free_used: 0, free_remaining: 1 } }],
  });
  // 真 draw 對無訂閱列必 403（PRACTICE_DRAW_NO_SUBSCRIPTION）；status 不得
  // 憑未消耗贈抽顯示「還能抽」（Codex 雙審 blocking）。client fail-quiet 隱藏。
  assertEquals(result.status, 403);
  assertEquals(body.error, "No subscription found");
  assertEquals(rpcCalls.length, 0);
});

Deno.test("draw_status：訂閱讀取失敗 → 500 draw_status_failed（client fail-quiet）", async () => {
  const { result, body } = await runStatus({
    sub: null,
    subError: "boom",
    rpc: [],
  });
  assertEquals(result.status, 500);
  assertEquals(body.error, "draw_status_failed");
});

Deno.test("draw_status：RPC 失敗或回形狀不對 → 一律 500", async () => {
  const rpcErr = await runStatus({
    sub: sub("essential"),
    rpc: [{ error: "boom" }],
  });
  assertEquals(rpcErr.result.status, 500);

  const malformed = await runStatus({
    sub: sub("essential"),
    rpc: [{ data: { free_allowance: "5" } }],
  });
  assertEquals(malformed.result.status, 500);
  assertEquals(malformed.body.error, "draw_status_failed");
});

// ── practice_collection（角色圖鑑唯讀清單：server 是「翻到過誰」唯一真相源）──

async function runCollection(opts: MockOpts) {
  const { client, rpcCalls, prepareCalls } = mockClient(opts);
  const result = await handlePracticeCollection({
    supabase: client,
    userId: "u-1",
  });
  // deno-lint-ignore no-explicit-any
  return { result, body: result.body as any, rpcCalls, prepareCalls };
}

Deno.test("practice_collection：回本帳號翻到過的 profileId（去重＋排序），唯讀不碰 RPC", async () => {
  const { result, body, rpcCalls, prepareCalls } = await runCollection({
    sub: sub("free"),
    drawn: ["practice_girl_009", "practice_girl_004", "practice_girl_009"],
    rpc: [],
  });
  assertEquals(result.status, 200);
  assertEquals(body.profileIds, ["practice_girl_004", "practice_girl_009"]);
  assertEquals(rpcCalls.length, 0);
  assertEquals(prepareCalls.length, 0);
});

Deno.test("practice_collection：沒抽過 → 空清單 200（不是錯誤）", async () => {
  const { result, body } = await runCollection({
    sub: sub("free"),
    drawn: [],
    rpc: [],
  });
  assertEquals(result.status, 200);
  assertEquals(body.profileIds, []);
});

Deno.test("practice_collection：無訂閱列不擋（唯讀收藏頁，無計費語意）", async () => {
  const { result, body } = await runCollection({
    sub: null,
    drawn: ["practice_girl_004"],
    rpc: [],
  });
  assertEquals(result.status, 200);
  assertEquals(body.profileIds, ["practice_girl_004"]);
});

Deno.test("practice_collection：讀取失敗 → 500，絕不回空清單假裝圖鑑是空的", async () => {
  const { result, body } = await runCollection({
    sub: sub("free"),
    drawnError: "boom",
    rpc: [],
  });
  assertEquals(result.status, 500);
  assertEquals(body.error, "practice_collection_failed");
});
