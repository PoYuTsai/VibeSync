import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  ADMIN_ACCESS_COOKIE,
  ADMIN_ACCESS_COOKIE_MAX_AGE_V2,
} from "@/lib/auth";
import { isLoginTooOld, loginCookies } from "@/lib/server/admin-renewal";
import { checkAdminAccess } from "@/lib/admin-check";
import { isAdminV2Enabled } from "@/lib/operations/admin-v2";
import { resolveAdminAccess } from "@/lib/operations/admin-gate";
import { sessionDenyResponse } from "@/lib/operations/admin-legacy-visible";

interface SessionBody {
  accessToken?: string;
  refreshToken?: string;
}

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return jsonError("Supabase is not configured", 500);
  }

  let body: SessionBody;
  try {
    body = (await request.json()) as SessionBody;
  } catch {
    return jsonError("Invalid request body", 400);
  }

  if (!body.accessToken) {
    return jsonError("Access token is required", 400);
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    global: {
      headers: {
        Authorization: `Bearer ${body.accessToken}`,
      },
    },
  });

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user || (!isAdminV2Enabled() && !user.email)) {
    return jsonError("Unauthorized", 401);
  }

  const adminAccess = await resolveAdminAccess({
    accessToken: body.accessToken,
    legacyCheck: () => checkAdminAccess(supabase, user.email ?? ""),
    touchSession: () => supabase.rpc("admin_v2_touch_session"),
    revokeSession: () => supabase.rpc("admin_v2_revoke_my_session"),
  });

  if (!adminAccess.allowed) {
    // 旗標關閉一比一重現 pre-B1 deny body（error/email/detail）；
    // 開啟只回 generic，不帶 email、reason 細節或底層 RPC 錯誤。
    const deny = sessionDenyResponse(adminAccess, user.email);
    return NextResponse.json(deny.body, { status: deny.status });
  }

  const production = process.env.NODE_ENV === "production";
  if (!isAdminV2Enabled()) {
    // 交來的登入憑證本身就超過 30 天（重送舊憑證）：不收。
    if (isLoginTooOld(body.accessToken, Date.now())) {
      return jsonError("Unauthorized", 401);
    }
    // 一次寫整組：有續期憑證就存，沒有就把舊的清掉，不讓上一個帳號的續期憑證
    // 接在這次登入後面。
    const response = NextResponse.json({ success: true });
    for (
      const cookie of loginCookies(
        {
          accessToken: body.accessToken,
          refreshToken: typeof body.refreshToken === "string"
            ? body.refreshToken
            : null,
        },
        production,
      )
    ) {
      response.cookies.set(cookie);
    }
    return response;
  }

  const response = NextResponse.json({ success: true });
  response.cookies.set({
    name: ADMIN_ACCESS_COOKIE,
    value: body.accessToken,
    httpOnly: true,
    secure: production,
    sameSite: "lax",
    path: "/",
    maxAge: ADMIN_ACCESS_COOKIE_MAX_AGE_V2,
  });

  return response;
}
