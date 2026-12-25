import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { ADMIN_ACCESS_COOKIE } from "@/lib/auth";
import {
  clearedLoginCookies,
  revokeSupabaseSession,
} from "@/lib/server/admin-renewal";
import { isAdminV2Enabled } from "@/lib/operations/admin-v2";

export async function POST() {
  // ADMIN_V2：best-effort 撤銷伺服器端 session 列；失敗也必須完成清 cookie。
  if (isAdminV2Enabled()) {
    try {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      const accessToken = (await cookies()).get(ADMIN_ACCESS_COOKIE)?.value;
      if (supabaseUrl && supabaseKey && accessToken) {
        const supabase = createClient(supabaseUrl, supabaseKey, {
          global: {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        });
        await supabase.rpc("admin_v2_revoke_my_session");
      }
    } catch {
      // 登出永遠成功清 legacy cookie 狀態。
    }
  }

  // ADMIN_V2 關閉時：請 Supabase 把這次登入作廢，續期憑證從此換不到新的。
  // 作廢失敗也照樣清 cookie（這台裝置一定登出）。
  if (!isAdminV2Enabled()) {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const accessToken = (await cookies()).get(ADMIN_ACCESS_COOKIE)?.value;
    if (supabaseUrl && supabaseKey && accessToken) {
      await revokeSupabaseSession(accessToken, {
        supabaseUrl,
        anonKey: supabaseKey,
      });
    }
  }

  const response = NextResponse.json({ success: true });
  for (
    const cookie of clearedLoginCookies(process.env.NODE_ENV === "production")
  ) {
    response.cookies.set(cookie);
  }

  return response;
}
