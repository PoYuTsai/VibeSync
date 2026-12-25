import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { ADMIN_ACCESS_COOKIE, ADMIN_REFRESH_COOKIE } from "@/lib/auth";
import { clearedLoginCookies, revokeLogin } from "@/lib/server/admin-renewal";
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

  // 這台裝置的登出不靠 Supabase：下面一定會清掉「目前允許的是哪一次登入」，
  // 之後晚到的續期回應就算把憑證寫回來也進不來（續期不能重建那個 cookie）。
  // 另外請 Supabase 把這次登入整個作廢（別台裝置拿到憑證也不能用）；沒確認作廢要
  // 老實回報。
  let revoked = true;
  if (!isAdminV2Enabled()) {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const cookieStore = await cookies();
    revoked = supabaseUrl && supabaseKey
      ? await revokeLogin(
        {
          access: cookieStore.get(ADMIN_ACCESS_COOKIE)?.value,
          refresh: cookieStore.get(ADMIN_REFRESH_COOKIE)?.value,
        },
        { supabaseUrl, anonKey: supabaseKey, nowMs: Date.now() },
      )
      : false;
  }

  const response = NextResponse.json({ success: true, revoked });
  for (
    const cookie of clearedLoginCookies(process.env.NODE_ENV === "production")
  ) {
    response.cookies.set(cookie);
  }

  return response;
}
