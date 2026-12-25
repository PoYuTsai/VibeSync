import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/server/admin-supabase";
import {
  dailyWarnings,
  staleSnapshotWarning,
  toDailyView,
  type DailySnapshotRow,
} from "@/lib/operations/daily-snapshot";

export const dynamic = "force-dynamic";

// 「今日」頁的資料：最近幾天的維運日帳（每日摘要存下來的那一份）。
// 只讀 ops_daily_snapshots；日帳裡只有彙總數字，沒有任何一個用戶的資料。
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

  const days = ((data ?? []) as DailySnapshotRow[]).map((row) => {
    const view = toDailyView(row);
    return { ...view, warnings: dailyWarnings(view) };
  });

  return NextResponse.json({
    days,
    staleWarning: staleSnapshotWarning(days[0]?.day ?? null, Date.now()),
    source: "ops_daily_snapshots（每天台北 09:00 左右算出前一天）",
  });
}
