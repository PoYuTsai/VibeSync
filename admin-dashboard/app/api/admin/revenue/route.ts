import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/server/admin-supabase";
import {
  REVENUE_ENVIRONMENT_SELECT,
  countedRevenueUsd,
  isProductionRevenueEvent,
  previousUtcMonthKey,
  utcMonthKey,
} from "@/lib/operations/real-numbers";

export const dynamic = "force-dynamic";

interface RevenueEventRow {
  event_type: string;
  price_usd: number | string | null;
  event_timestamp: string;
  environment: string | null;
}

function monthLabel(key: string): string {
  return new Date(`${key}-01T00:00:00.000Z`).toLocaleDateString("zh-TW", {
    year: "2-digit",
    month: "short",
  });
}

export async function GET() {
  const admin = await getAdminSession();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { data, error } = await admin.session.supabase
    .from("revenue_events")
    .select(`event_type, price_usd, event_timestamp, ${REVENUE_ENVIRONMENT_SELECT}`)
    .order("event_timestamp", { ascending: true })
    .limit(5000);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const byMonth = new Map<
    string,
    {
      month: string;
      revenue: number;
      new_subscriptions: number;
      renewals: number;
      cancellations: number;
    }
  >();

  for (const event of (data ?? []) as RevenueEventRow[]) {
    // 沙盒（TestFlight）的事件整筆不算：不算錢，也不算進購買、續訂、取消的筆數。
    if (!isProductionRevenueEvent(event)) continue;
    const key = utcMonthKey(event.event_timestamp);
    const row = byMonth.get(key) ?? {
      month: key,
      revenue: 0,
      new_subscriptions: 0,
      renewals: 0,
      cancellations: 0,
    };

    row.revenue += countedRevenueUsd(event);
    if (event.event_type === "INITIAL_PURCHASE") {
      row.new_subscriptions += 1;
    } else if (event.event_type === "RENEWAL") {
      row.renewals += 1;
    } else if (event.event_type === "CANCELLATION") {
      row.cancellations += 1;
    }

    byMonth.set(key, row);
  }

  const round = (value: number) => Math.round(value * 100) / 100;
  const revenueData = Array.from(byMonth.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-12)
    .map((row) => ({
      ...row,
      month: monthLabel(row.month),
      revenue: round(row.revenue),
    }));

  // 「本月」「上月」照日曆算。之前拿「最後一個有資料的月份」當本月，沒有新交易時
  // 會把幾個月前的數字顯示成本月。
  const now = new Date();
  const monthTotals = (key: string) => {
    const row = byMonth.get(key);
    return row ? { ...row, revenue: round(row.revenue) } : null;
  };
  const thisMonth = monthTotals(utcMonthKey(now));
  const lastMonth = monthTotals(previousUtcMonthKey(now));
  const growth =
    thisMonth && lastMonth
      ? lastMonth.revenue > 0
        ? Math.round(((thisMonth.revenue - lastMonth.revenue) / lastMonth.revenue) * 100)
        : thisMonth.revenue > 0
          ? 100
          : 0
      : 0;

  return NextResponse.json({
    revenueData,
    totals: {
      thisMonth: thisMonth?.revenue ?? 0,
      lastMonth: lastMonth?.revenue ?? 0,
      growth,
      totalSubscriptions:
        (thisMonth?.new_subscriptions ?? 0) + (thisMonth?.renewals ?? 0),
    },
    source: "revenue_events（只算正式環境）",
  });
}
