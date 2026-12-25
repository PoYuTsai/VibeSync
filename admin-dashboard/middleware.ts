import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  ADMIN_ACCESS_COOKIE,
  ADMIN_LOGGED_OUT_COOKIE,
  ADMIN_REFRESH_COOKIE,
} from "@/lib/auth";
import {
  clearedLoginCookies,
  isLoginTooOld,
  loginCookies,
  renewIfNeeded,
} from "@/lib/server/admin-renewal";
import { checkAdminAccess } from "@/lib/admin-check";
import { isAdminV2Enabled } from "@/lib/operations/admin-v2";
import { resolveAdminAccess } from "@/lib/operations/admin-gate";

const PUBLIC_PATHS = ["/login", "/403", "/auth/callback"];

function clearAdminCookie(response: NextResponse) {
  for (
    const cookie of clearedLoginCookies(process.env.NODE_ENV === "production")
  ) {
    response.cookies.set(cookie);
  }
}

export async function middleware(request: NextRequest) {
  if (PUBLIC_PATHS.includes(request.nextUrl.pathname)) {
    return NextResponse.next();
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    const response = NextResponse.redirect(new URL("/login", request.url));
    clearAdminCookie(response);
    return response;
  }

  // 登入憑證快過期就先換新的（30 天內不用重新登入）；換來的憑證照樣走下面的檢查。
  const renewal = await renewIfNeeded(
    {
      access: request.cookies.get(ADMIN_ACCESS_COOKIE)?.value,
      refresh: request.cookies.get(ADMIN_REFRESH_COOKIE)?.value,
      loggedOut: request.cookies.get(ADMIN_LOGGED_OUT_COOKIE)?.value,
    },
    {
      nowMs: Date.now(),
      supabaseUrl,
      anonKey: supabaseKey,
      adminV2: isAdminV2Enabled(),
    },
  );

  if (renewal.kind !== "keep" && renewal.kind !== "renewed") {
    const response = NextResponse.redirect(new URL("/login", request.url));
    clearAdminCookie(response);
    return response;
  }
  const accessToken = renewal.accessToken;
  // 新 cookie 等下面的檢查都過了才寫。
  const renewedCookies = renewal.kind === "renewed"
    ? loginCookies(renewal, process.env.NODE_ENV === "production")
    : [];

  const supabase = createClient(supabaseUrl, supabaseKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  // legacy 路徑靠 email 白名單，缺 email 直接退回登入；
  // ADMIN_V2 開啟時真相是 user_id，不要求 email、也不得退回 email 白名單。
  if (authError || !user || (!isAdminV2Enabled() && !user.email)) {
    const response = NextResponse.redirect(new URL("/login", request.url));
    clearAdminCookie(response);
    return response;
  }

  // 這次登入超過 30 天就要重新登入（起算時間讀 Supabase 簽過名的憑證，剛驗過）。
  if (!isAdminV2Enabled() && isLoginTooOld(accessToken, Date.now())) {
    const response = NextResponse.redirect(new URL("/login", request.url));
    clearAdminCookie(response);
    return response;
  }

  const adminAccess = await resolveAdminAccess({
    accessToken,
    legacyCheck: () => checkAdminAccess(supabase, user.email ?? ""),
    touchSession: () => supabase.rpc("admin_v2_touch_session"),
    revokeSession: () => supabase.rpc("admin_v2_revoke_my_session"),
  });

  if (!adminAccess.allowed) {
    const response = NextResponse.redirect(new URL("/403", request.url));
    clearAdminCookie(response);
    return response;
  }

  if (renewedCookies.length === 0) return NextResponse.next();

  // 換了新憑證：這次請求後面的頁面要讀到新的，瀏覽器也要存下新的。
  for (const cookie of renewedCookies) {
    request.cookies.set(cookie.name, cookie.value);
  }
  const response = NextResponse.next({ request: { headers: request.headers } });
  for (const cookie of renewedCookies) {
    response.cookies.set(cookie);
  }
  return response;
}

export const config = {
  matcher: [
    // 主畫面設定檔與圖示要在沒登入時也讀得到（裡面沒有任何資料）。
    "/((?!api|_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest$|apple-icon\\.png$|icons/icon-(?:192|512)\\.png$|login|403|auth/callback).*)",
  ],
};
