// 「用戶」頁的整理規則。跟每日摘要、收入頁同一套定義：
// - 內部帳號＝在 test_users 名單裡的帳號，不算進「用戶」人數。
// - 付費中＝正式環境買的、還沒到期的方案（realPaidTier）。

import { realPaidTier, type PaidTier } from "./real-numbers.ts";

export interface UserRow {
  id: string;
  email: string | null;
  created_at: string;
}

export interface SubscriptionRow {
  user_id: string;
  tier: string | null;
  status?: string | null;
  expires_at: string | null;
  revenuecat_environment?: string | null;
  monthly_messages_used?: number | null;
}

export interface ListedUser {
  id: string;
  email: string;
  createdAt: string;
  internal: boolean;
  /** 付費中的方案；沒有付費就是 null。 */
  paidTier: PaidTier | null;
  /** 資料庫上掛的方案（內部帳號可能掛著付費方案但不是買的）。 */
  planOnRecord: string;
  /** 已按取消、還沒到期。 */
  cancelled: boolean;
  expiresAt: string | null;
  monthlyUsed: number;
}

export interface UserSummary {
  counts: {
    /** 外部用戶（不含內部帳號）。 */
    outside: number;
    /** 外部用戶裡，最近 7 天註冊的。 */
    newLast7Days: number;
    /** 外部用戶裡，付費中的。 */
    paying: number;
    internal: number;
  };
  users: ListedUser[];
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** 要列哪一群人的明細：外部用戶，或內部帳號。人數兩種都會算。 */
export type UserScope = "outside" | "internal";

export function summarizeUsers(
  input: {
    users: UserRow[];
    testUserIds: Array<string | null>;
    subscriptions: SubscriptionRow[];
  },
  nowMs: number,
  scope: UserScope = "outside",
): UserSummary {
  const internalIds = new Set(
    input.testUserIds.filter((id): id is string => Boolean(id)),
  );
  const subscriptionByUser = new Map<string, SubscriptionRow>();
  for (const row of input.subscriptions) {
    if (row && typeof row.user_id === "string") {
      subscriptionByUser.set(row.user_id, row);
    }
  }

  const users = input.users.map((user): ListedUser => {
    const subscription = subscriptionByUser.get(user.id);
    const internal = internalIds.has(user.id);
    // 內部帳號就算掛著正式方案也不算付費用戶。
    const paidTier = internal ? null : realPaidTier(subscription, nowMs);
    const plan = subscription?.tier;
    return {
      id: user.id,
      email: user.email ?? "",
      createdAt: user.created_at,
      internal,
      paidTier,
      planOnRecord: plan === "starter" || plan === "essential" ? plan : "free",
      cancelled: paidTier !== null && subscription?.status === "cancelled",
      expiresAt: subscription?.expires_at ?? null,
      monthlyUsed: Number.isFinite(subscription?.monthly_messages_used)
        ? Number(subscription?.monthly_messages_used)
        : 0,
    };
  });

  const outside = users.filter((user) => !user.internal);
  return {
    counts: {
      outside: outside.length,
      newLast7Days: outside.filter((user) => {
        const created = new Date(user.createdAt).getTime();
        return Number.isFinite(created) && created > nowMs - SEVEN_DAYS_MS &&
          created <= nowMs;
      }).length,
      paying: outside.filter((user) => user.paidTier !== null).length,
      internal: users.length - outside.length,
    },
    // 只回被要求的那一群的明細；另一群只有人數。
    users: users.filter((user) => user.internal === (scope === "internal")),
  };
}

const PLAN_LABELS: Record<string, string> = {
  free: "免費",
  starter: "Starter",
  essential: "Essential",
};

export function planLabel(plan: string): string {
  return Object.hasOwn(PLAN_LABELS, plan) ? PLAN_LABELS[plan] : "免費";
}
