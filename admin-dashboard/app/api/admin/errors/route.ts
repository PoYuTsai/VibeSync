import { NextResponse } from "next/server";
import {
  mapAiErrorRow,
  resolveAiErrorsSource,
  type AiErrorRowInput,
} from "@/lib/operations/ai-logs-read";
import { getAdminSession } from "@/lib/server/admin-supabase";

export const dynamic = "force-dynamic";

// 「問題明細」上半：最近失敗的 AI 請求。只回時間與錯誤類別，不回錯誤原文
// （原文可能帶到用戶內容）與用戶識別。
const SHOWN = 30;

export async function GET() {
  const admin = await getAdminSession();
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const source = resolveAiErrorsSource();
  const { data, error } = source.mode === "v2"
    ? await admin.session.supabase.rpc(source.rpc)
    : await admin.session.supabase
      .from(source.table)
      .select(source.select)
      .eq("status", "failed")
      .order("created_at", { ascending: false })
      .limit(200);

  if (error) {
    console.error("[admin/errors] read failed", error.code ?? "unknown");
    return NextResponse.json({ error: "讀取失敗紀錄失敗" }, { status: 500 });
  }

  const rows = ((data ?? []) as unknown as AiErrorRowInput[])
    .map((row) => mapAiErrorRow(row, source.mode))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const weekAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    .toISOString();

  return NextResponse.json({
    last7Days: rows.filter((row) => row.created_at >= weekAgoIso).length,
    errors: rows.slice(0, SHOWN).map((row) => ({
      id: row.id,
      at: row.created_at,
      kind: row.error_type,
    })),
  });
}
