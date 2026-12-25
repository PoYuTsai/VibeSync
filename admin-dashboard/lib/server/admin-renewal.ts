// 後台登入續期：登入一次維持 30 天（Eric 2026-12-25：只有他和夥伴兩個人用，
// 7 天太麻煩）。
//
// Supabase 的登入憑證一小時就過期。以前後台只存這一個憑證，所以一小時後就得重新
// Google 登入。現在多存一個續期憑證（httpOnly cookie，瀏覽器裡的程式讀不到），
// 憑證快過期時由伺服器自己換新的。
//
// 守住的事：
// - 從「按 Google 登入」那一刻起算最多 30 天，續期不會把期限往後延。
// - 換來的新憑證一樣要過白名單檢查（由呼叫端照原本的流程做），這裡只管換。
// - 換不到就當沒登入，不留半套狀態。
// - ADMIN_V2 開啟時完全不走這條路，那套有自己的 12 小時與閒置限制。

import {
  ADMIN_ACCESS_COOKIE,
  ADMIN_LOGIN_AT_COOKIE,
  ADMIN_LOGIN_MAX_AGE_SECONDS,
  ADMIN_REFRESH_COOKIE,
} from "../auth.ts";

/** 憑證剩不到這麼久就先換，免得頁面載入到一半過期。 */
const RENEW_WHEN_LESS_THAN_MS = 5 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 8000;

export interface AdminCookieValues {
  access?: string;
  refresh?: string;
  loginAt?: string;
}

export type RenewalResult =
  /** 現有憑證照用（還沒到期，或沒有東西可以拿來換）。 */
  | { kind: "keep"; accessToken: string }
  /** 換到新的了；呼叫端要把三個 cookie 寫回去。 */
  | {
    kind: "renewed";
    accessToken: string;
    refreshToken: string;
    loginAt: string;
    maxAgeSeconds: number;
  }
  /** 沒有可用的登入。 */
  | { kind: "none" };

/** 讀憑證裡的到期時間（毫秒）。只用來決定要不要換，不拿來當驗證。 */
export function accessTokenExpiresAtMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
}

/** 這次登入還剩幾秒（從按登入起算 30 天）。讀不出登入時間就是 0。 */
export function remainingLoginSeconds(
  loginAt: string | undefined,
  nowMs: number,
): number {
  if (!loginAt || !/^\d{10,16}$/.test(loginAt)) return 0;
  const startedMs = Number(loginAt);
  // 登入時間在未來＝cookie 被改過或時鐘錯亂，不認。
  if (!Number.isFinite(startedMs) || startedMs > nowMs + 60_000) return 0;
  const endsMs = startedMs + ADMIN_LOGIN_MAX_AGE_SECONDS * 1000;
  return Math.max(0, Math.floor((endsMs - nowMs) / 1000));
}

export interface RenewalDeps {
  nowMs: number;
  supabaseUrl: string;
  anonKey: string;
  adminV2: boolean;
  fetchImpl?: typeof fetch;
}

async function exchangeRefreshToken(
  refreshToken: string,
  deps: RenewalDeps,
): Promise<{ accessToken: string; refreshToken: string } | null> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(
      `${deps.supabaseUrl}/auth/v1/token?grant_type=refresh_token`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: deps.anonKey,
        },
        body: JSON.stringify({ refresh_token: refreshToken }),
        signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
        cache: "no-store",
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as {
      access_token?: unknown;
      refresh_token?: unknown;
    };
    if (
      typeof body.access_token !== "string" || !body.access_token ||
      typeof body.refresh_token !== "string" || !body.refresh_token
    ) {
      return null;
    }
    return { accessToken: body.access_token, refreshToken: body.refresh_token };
  } catch {
    return null;
  }
}

/** 決定這次請求用哪個憑證；需要時先換新的。 */
export async function renewIfNeeded(
  cookies: AdminCookieValues,
  deps: RenewalDeps,
): Promise<RenewalResult> {
  const access = cookies.access || undefined;
  const keep: RenewalResult = access
    ? { kind: "keep", accessToken: access }
    : { kind: "none" };

  if (deps.adminV2) return keep;

  if (access) {
    const expiresAt = accessTokenExpiresAtMs(access);
    if (expiresAt !== null && expiresAt - deps.nowMs > RENEW_WHEN_LESS_THAN_MS) {
      return keep;
    }
  }

  if (!cookies.refresh) return keep;
  const maxAgeSeconds = remainingLoginSeconds(cookies.loginAt, deps.nowMs);
  // 滿 30 天：不再續期。手上的憑證如果還沒過期就讓它用到過期為止（最多一小時）。
  if (maxAgeSeconds <= 0) return keep;

  const exchanged = await exchangeRefreshToken(cookies.refresh, deps);
  if (!exchanged) return keep;

  return {
    kind: "renewed",
    accessToken: exchanged.accessToken,
    refreshToken: exchanged.refreshToken,
    loginAt: cookies.loginAt as string,
    maxAgeSeconds,
  };
}

export interface AdminCookieToSet {
  name: string;
  value: string;
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
  maxAge: number;
}

function cookie(
  name: string,
  value: string,
  maxAge: number,
  production: boolean,
): AdminCookieToSet {
  return {
    name,
    value,
    httpOnly: true,
    secure: production,
    sameSite: "lax",
    path: "/",
    maxAge,
  };
}

/** 登入或續期成功後要寫的三個 cookie，壽命都是這次登入剩下的時間。 */
export function loginCookies(
  tokens: { accessToken: string; refreshToken: string; loginAt: string },
  maxAgeSeconds: number,
  production: boolean,
): AdminCookieToSet[] {
  return [
    cookie(ADMIN_ACCESS_COOKIE, tokens.accessToken, maxAgeSeconds, production),
    cookie(ADMIN_REFRESH_COOKIE, tokens.refreshToken, maxAgeSeconds, production),
    cookie(ADMIN_LOGIN_AT_COOKIE, tokens.loginAt, maxAgeSeconds, production),
  ];
}

/** 登出或登入失效時把三個 cookie 都清掉。 */
export function clearedLoginCookies(production: boolean): AdminCookieToSet[] {
  return [ADMIN_ACCESS_COOKIE, ADMIN_REFRESH_COOKIE, ADMIN_LOGIN_AT_COOKIE].map(
    (name) => cookie(name, "", 0, production),
  );
}

/** 登出時請 Supabase 把這次登入作廢，續期憑證從此換不到新的。失敗不拋。 */
export async function revokeSupabaseSession(
  accessToken: string,
  deps: Pick<RenewalDeps, "supabaseUrl" | "anonKey" | "fetchImpl">,
): Promise<boolean> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(
      `${deps.supabaseUrl}/auth/v1/logout?scope=local`,
      {
        method: "POST",
        headers: {
          apikey: deps.anonKey,
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
        cache: "no-store",
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}
