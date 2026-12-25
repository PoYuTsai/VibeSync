import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/server/admin-supabase";
import {
  dailyWarnings,
  staleSnapshotWarning,
  taipeiDayStartIso,
  toDailyView,
  type DailySnapshotRow,
} from "@/lib/operations/daily-snapshot";

export const dynamic = "force-dynamic";

// 「今日」頁的資料：最近幾天的維運日帳（每日摘要存下來的那一份）。
// 主體讀 ops_daily_snapshots（只有彙總數字）；另外即時數兩個今天的數字（新註冊、
// 正式購買），只回人數與筆數，不回任何一個用戶的資料。
const MAX_DAYS = 31;

export async function GET() {
  const admin = await getAdminSession();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { data, error } = await admin.session.supabase
    .from("ops_daily_snapshots")
    .select("day, payload, delivered_at")
    .order("day", { ascending: false })
    .limit(MAX_DAYS);

  if (error) {
    console.error("[admin/daily] read failed", error.code ?? "unknown");
    return NextResponse.json({ error: "讀取日帳失敗" }, { status: 500 });
  }

  // 「今天到現在」：日帳只有昨天以前的，今天的新註冊與正式購買另外即時數。
  // 內部帳號不算；數不出來就是 null（畫面寫未取得）。
  const since = taipeiDayStartIso(Date.now());
  const supabase = admin.session.supabase;
  const [newUsers, testUsers, purchases] = await Promise.all([
    supabase.from("users").select("id").gte("created_at", since).limit(1000),
    supabase.from("test_users").select("user_id"),
    supabase
      .from("revenue_events")
      .select("id", { count: "exact", head: true })
      .in("event_type", ["INITIAL_PURCHASE", "RENEWAL"])
      .eq("raw_payload->>environment", "PRODUCTION")
      .gte("event_timestamp", since),
  ]);
  const internal = new Set(
    (testUsers.data ?? []).map((row) => row.user_id as string),
  );
  const soFar = {
    newUsers: newUsers.error || testUsers.error
      ? null
      : (newUsers.data ?? []).filter((row) => !internal.has(row.id as string))
        .length,
    purchases: purchases.error ? null : purchases.count ?? 0,
  };

  const days = ((data ?? []) as DailySnapshotRow[]).map((row) => {
    const view = toDailyView(row);
    return { ...view, warnings: dailyWarnings(view) };
  });

  return NextResponse.json({
    days,
    soFar,
    staleWarning: staleSnapshotWarning(days[0]?.day ?? null, Date.now()),
    source: "ops_daily_snapshots（每天台北 09:00 左右算出前一天）",
  });
}
