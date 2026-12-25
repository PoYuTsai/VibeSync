import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { ADMIN_ACCESS_COOKIE, ADMIN_REFRESH_COOKIE } from "@/lib/auth";
import {
  clearedLoginCookies,
  loggedOutMarker,
  revokeLogin,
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

  // ADMIN_V2 關閉時：請 Supabase 把這次登入整個作廢。作廢之後，就算有晚到的續期
  // 回應把 cookie 寫回來，Supabase 也不認那個登入了。沒確認作廢也照樣清 cookie
  // （這台裝置一定登出），但要老實回報，讓畫面提醒再登出一次。
  let revoked = true;
  let marker = null;
  if (!isAdminV2Enabled()) {
    // 先記下「這一次登入已經在這台裝置登出」。之後這次登入的憑證一律不收，
    // 不管作廢有沒有成功、有沒有晚到的續期回應把 cookie 寫回來。
    marker = loggedOutMarker(
      (await cookies()).get(ADMIN_ACCESS_COOKIE)?.value,
      process.env.NODE_ENV === "production",
    );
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
  if (marker) response.cookies.set(marker);

  return response;
}
