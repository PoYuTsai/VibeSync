import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  ADMIN_ACCESS_COOKIE,
  ADMIN_ACCESS_COOKIE_MAX_AGE_V2,
} from "@/lib/auth";
import { loginCookies } from "@/lib/server/admin-renewal";
import { checkAdminAccess } from "@/lib/admin-check";
import { isAdminV2Enabled } from "@/lib/operations/admin-v2";
import { resolveAdminAccess } from "@/lib/operations/admin-gate";
import { loginFailedMessage } from "@/lib/operations/admin-legacy-visible";

interface LoginBody {
  email?: string;
  password?: string;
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

  let body: LoginBody;
  try {
    body = (await request.json()) as LoginBody;
  } catch {
    return jsonError("Invalid request body", 400);
  }

  const email = body.email?.trim().toLowerCase();
  const password = body.password;

  if (!email || !password) {
    return jsonError("Email and password are required", 400);
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error || !data.session || !data.user) {
    // 旗標關閉一比一重現 pre-B1（轉發 Supabase 錯誤訊息）；開啟一律 generic。
    return jsonError(loginFailedMessage(isAdminV2Enabled(), error?.message), 401);
  }

  const adminCheckClient = createClient(supabaseUrl, supabaseKey, {
    global: {
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
      },
    },
  });

  const adminAccess = await resolveAdminAccess({
    accessToken: data.session.access_token,
    legacyCheck: () =>
      checkAdminAccess(adminCheckClient, data.user.email ?? email),
    touchSession: () => adminCheckClient.rpc("admin_v2_touch_session"),
    revokeSession: () => adminCheckClient.rpc("admin_v2_revoke_my_session"),
  });

  if (!adminAccess.allowed) {
    await supabase.auth.signOut();
    return jsonError("You do not have access to this dashboard", 403);
  }

  const response = NextResponse.json({ success: true });
  if (!isAdminV2Enabled()) {
    // 跟 Google 登入同一套：整組換掉，並記下這台裝置目前允許的是這一次登入。
    // 這條路不存續期憑證。
    for (
      const cookie of loginCookies(
        { accessToken: data.session.access_token, refreshToken: null },
        process.env.NODE_ENV === "production",
      )
    ) {
      response.cookies.set(cookie);
    }
    return response;
  }
  response.cookies.set({
    name: ADMIN_ACCESS_COOKIE,
    value: data.session.access_token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ADMIN_ACCESS_COOKIE_MAX_AGE_V2,
  });

  return response;
}
