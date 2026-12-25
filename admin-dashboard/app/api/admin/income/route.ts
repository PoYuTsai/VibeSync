import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/server/admin-supabase";
import { REVENUE_ENVIRONMENT_SELECT } from "@/lib/operations/real-numbers";
import { monthlyIncome, type IncomeEvent } from "@/lib/operations/income";

export const dynamic = "force-dynamic";

// 「收入」頁的資料：每個月正式購買與續訂的金額。
const MAX_EVENTS = 5000;

export async function GET() {
  const admin = await getAdminSession();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { data, error } = await admin.session.supabase
    .from("revenue_events")
    .select(`event_type, price_usd, event_timestamp, ${REVENUE_ENVIRONMENT_SELECT}`)
    .in("event_type", ["INITIAL_PURCHASE", "RENEWAL"])
    .order("event_timestamp", { ascending: false })
    .limit(MAX_EVENTS);

  if (error) {
    console.error("[admin/income] read failed", error.code ?? "unknown");
    return NextResponse.json({ error: "讀取收入失敗" }, { status: 500 });
  }

  const events = (data ?? []) as unknown as IncomeEvent[];
  return NextResponse.json({
    ...monthlyIncome(events, Date.now()),
    truncated: events.length >= MAX_EVENTS,
  });
}
