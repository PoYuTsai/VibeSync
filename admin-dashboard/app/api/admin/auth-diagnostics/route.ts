import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/server/admin-supabase";

export const dynamic = "force-dynamic";

// 「問題明細」下半：最近 7 天沒成功的登入、註冊、重設密碼。成功與「開始嘗試」的
// 紀錄不回；只回時間、哪個動作、錯誤代碼、App 版本，不回 email。
const SHOWN = 30;

export async function GET() {
  const admin = await getAdminSession();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await admin.session.supabase
    .from("auth_diagnostics")
    .select("id, event, status, platform, app_version, error_code, created_at")
    .gte("created_at", since)
    .not("status", "in", "(success,info)")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) {
    console.error("[admin/auth-diagnostics] read failed", error.code ?? "unknown");
    return NextResponse.json({ error: "讀取登入紀錄失敗" }, { status: 500 });
  }

  const rows = data ?? [];
  return NextResponse.json({
    last7Days: rows.length,
    capped: rows.length >= 200,
    failures: rows.slice(0, SHOWN).map((row) => ({
      id: row.id as string,
      at: row.created_at as string,
      event: (row.event as string | null) ?? "",
      code: (row.error_code as string | null) ?? "",
      version: (row.app_version as string | null) ?? "",
      platform: (row.platform as string | null) ?? "",
    })),
  });
}
