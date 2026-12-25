import { cookies } from "next/headers";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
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
import {
  resolveAdminAccess,
  type AdminCapability,
  type AdminRole,
} from "@/lib/operations/admin-gate";

export interface AdminSession {
  supabase: SupabaseClient;
  user: User;
  adminId: string;
  /** 只有 ADMIN_V2 開啟時才有值；legacy 路徑維持原輸出。 */
  role?: AdminRole;
  capabilities?: readonly AdminCapability[];
  lastReauthAt?: string | null;
}

function clearCookies(store: Awaited<ReturnType<typeof cookies>>) {
  try {
    for (
      const cookie of clearedLoginCookies(process.env.NODE_ENV === "production")
    ) {
      store.set(cookie);
    }
  } catch {
    // 不能寫 cookie 的地方就算了；這個登入本來就不會再被接受。
  }
}

export async function getAdminSession(): Promise<
  | { ok: true; session: AdminSession }
  | { ok: false; status: number; error: string }
> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return { ok: false, status: 500, error: "Supabase is not configured" };
  }

  const cookieStore = await cookies();
  // 登入憑證快過期就先換新的（頁面開著超過一小時再按重新整理也不會被登出）。
  const renewal = await renewIfNeeded(
    {
      access: cookieStore.get(ADMIN_ACCESS_COOKIE)?.value,
      refresh: cookieStore.get(ADMIN_REFRESH_COOKIE)?.value,
      loggedOut: cookieStore.get(ADMIN_LOGGED_OUT_COOKIE)?.value,
    },
    {
      nowMs: Date.now(),
      supabaseUrl,
      anonKey: supabaseKey,
      adminV2: isAdminV2Enabled(),
    },
  );

  if (renewal.kind !== "keep" && renewal.kind !== "renewed") {
    if (renewal.kind !== "none") clearCookies(cookieStore);
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  const accessToken = renewal.accessToken;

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

  if (authError || !user || (!isAdminV2Enabled() && !user.email)) {
    // Supabase 不認這個登入了（例如已經登出作廢）：把 cookie 清掉，不留著。
    if (!isAdminV2Enabled()) clearCookies(cookieStore);
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const adminAccess = await resolveAdminAccess({
    accessToken,
    legacyCheck: () => checkAdminAccess(supabase, user.email ?? ""),
    touchSession: () => supabase.rpc("admin_v2_touch_session"),
    revokeSession: () => supabase.rpc("admin_v2_revoke_my_session"),
  });

  if (!adminAccess.allowed) {
    return { ok: false, status: adminAccess.status, error: adminAccess.publicError };
  }

  // 這次登入超過 30 天就要重新登入（起算時間讀 Supabase 簽過名的憑證，剛驗過）。
  if (!isAdminV2Enabled() && isLoginTooOld(accessToken, Date.now())) {
    clearCookies(cookieStore);
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  // 都驗過了才把換來的新憑證存回瀏覽器。
  if (renewal.kind === "renewed") {
    try {
      for (
        const cookie of loginCookies(
          renewal,
          process.env.NODE_ENV === "production",
        )
      ) {
        cookieStore.set(cookie);
      }
    } catch {
      // 在不能寫 cookie 的地方被呼叫（例如伺服器元件）：這次照用新憑證，
      // 下一個請求會再換一次。
    }
  }

  return {
    ok: true,
    session: {
      supabase,
      user,
      adminId: user.id,
      ...(adminAccess.mode === "v2"
        ? {
            role: adminAccess.role,
            capabilities: adminAccess.capabilities,
            lastReauthAt: adminAccess.lastReauthAt,
          }
        : {}),
    },
  };
}
