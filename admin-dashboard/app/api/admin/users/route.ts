import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/server/admin-supabase";
import { summarizeUsers, type UserRow } from "@/lib/operations/user-list";

export const dynamic = "force-dynamic";

// 「用戶」頁的資料：一人一列。預設只有外部用戶；內部帳號只回人數，明細要另外要。內部帳號只認 test_users 這一份名單，
// 付費只認正式環境、還沒到期的方案（跟每日摘要同一個定義）。
const MAX_USERS = 1000;

export async function GET(request: Request) {
  // 預設只回外部用戶的明細；內部帳號的明細要明講 ?scope=internal 才回。
  const scope = new URL(request.url).searchParams.get("scope") === "internal"
    ? "internal"
    : "outside";
  const admin = await getAdminSession();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }
  const { supabase } = admin.session;

  const [testUsers, users, subscriptions] = await Promise.all([
    supabase.from("test_users").select("user_id"),
    supabase
      .from("users")
      .select("id, email, created_at")
      .order("created_at", { ascending: false })
      .limit(MAX_USERS),
    supabase
      .from("subscriptions")
      .select(
        "user_id, tier, status, expires_at, revenuecat_environment, monthly_messages_used"
      )
      .limit(MAX_USERS * 2),
  ]);

  const failed = testUsers.error ?? users.error ?? subscriptions.error;
  if (failed) {
    console.error("[admin/users] read failed", failed.code ?? "unknown");
    return NextResponse.json({ error: "讀取用戶失敗" }, { status: 500 });
  }

  const summary = summarizeUsers(
    {
      users: (users.data ?? []) as UserRow[],
      testUserIds: (testUsers.data ?? []).map((row) => row.user_id as string),
      subscriptions: subscriptions.data ?? [],
    },
    Date.now(),
    scope,
  );

  return NextResponse.json({
    ...summary,
    truncated: (users.data ?? []).length >= MAX_USERS,
  });
}
