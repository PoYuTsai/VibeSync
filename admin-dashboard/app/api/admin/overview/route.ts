import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/server/admin-supabase";
import {
  REVENUE_ENVIRONMENT_SELECT,
  countedRevenueUsd,
  realPaidTier,
} from "@/lib/operations/real-numbers";

export const dynamic = "force-dynamic";

interface UserRow {
  id: string;
}

interface TestUserRow {
  user_id: string | null;
}

interface SubscriptionRow {
  user_id: string;
  tier: string | null;
  expires_at: string | null;
  revenuecat_environment: string | null;
}

interface RevenueEventRow {
  event_type: string;
  price_usd: number | string | null;
  environment: string | null;
}

interface AiLogRow {
  status: string;
}

function monthStartIso() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    .toISOString();
}

export async function GET() {
  const admin = await getAdminSession();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { supabase } = admin.session;

  const [
    testUsersResult,
    usersResult,
    subscriptionsResult,
    revenueResult,
    aiLogsResult,
  ] = await Promise.all([
    supabase.from("test_users").select("user_id"),
    supabase.from("users").select("id").limit(1000),
    supabase
      .from("subscriptions")
      .select("user_id, tier, expires_at, revenuecat_environment"),
    supabase
      .from("revenue_events")
      .select(`event_type, price_usd, ${REVENUE_ENVIRONMENT_SELECT}`)
      .gte("event_timestamp", monthStartIso()),
    supabase
      .from("ai_logs")
      .select("status")
      .gte(
        "created_at",
        new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
      ),
  ]);

  const firstError =
    testUsersResult.error ??
    usersResult.error ??
    subscriptionsResult.error ??
    revenueResult.error ??
    aiLogsResult.error;

  if (firstError) {
    return NextResponse.json({ error: firstError.message }, { status: 500 });
  }

  const testUserIds = new Set(
    ((testUsersResult.data ?? []) as TestUserRow[])
      .map((row) => row.user_id)
      .filter((id): id is string => Boolean(id))
  );
  const realUserIds = new Set(
    ((usersResult.data ?? []) as UserRow[])
      .filter((user) => !testUserIds.has(user.id))
      .map((user) => user.id)
  );

  const nowMs = Date.now();
  const activeSubscriptions = ((subscriptionsResult.data ?? []) as SubscriptionRow[])
    .filter((subscription) => realUserIds.has(subscription.user_id))
    .filter((subscription) => realPaidTier(subscription, nowMs) !== null).length;

  const monthlyRevenue = ((revenueResult.data ?? []) as RevenueEventRow[])
    .reduce((sum, event) => sum + countedRevenueUsd(event), 0);

  const aiLogs = (aiLogsResult.data ?? []) as AiLogRow[];
  const aiSuccessRate = aiLogs.length > 0
    ? Math.round(
        (aiLogs.filter((log) => log.status === "success").length /
          aiLogs.length) *
          10000
      ) / 100
    : null;

  return NextResponse.json({
    stats: {
      totalUsers: realUserIds.size,
      activeSubscriptions,
      monthlyRevenue,
      aiSuccessRate,
    },
    sources: {
      totalUsers: "users - test_users",
      activeSubscriptions: "subscriptions：付費方案、正式環境、未過期",
      monthlyRevenue: "revenue_events（只算正式環境）",
      aiSuccessRate: "ai_logs last 7 days",
    },
  });
}
