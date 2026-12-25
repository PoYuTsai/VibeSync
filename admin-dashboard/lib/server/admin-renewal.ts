// 後台登入續期：登入一次維持 30 天（Eric 2026-12-25：只有他和夥伴兩個人用，
// 7 天太麻煩）。
//
// Supabase 的登入憑證一小時就過期。以前後台只存這一個憑證，所以一小時後就得重新
// Google 登入。現在多存一個續期憑證（httpOnly cookie，瀏覽器裡的程式讀不到），
// 憑證快過期時由伺服器自己換新的。
//
// 守住的事：
// - 30 天從「按 Google 登入」那一刻起算，續期不會把期限往後延。起算時間讀的是
//   登入憑證裡 Supabase 簽過名的那一格（amr 的 timestamp：這次登入是什麼時候驗證
//   身分的，續期不會變），不是我們自己存的 cookie，改 cookie 沒有用。每次驗證登入
//   都要檢查（isLoginTooOld），不只在續期時。
// - 讀不到起算時間的憑證不續期（退回一小時就過期的舊行為），不會因此把人鎖在外面。
// - 換來的新憑證必須是同一個人、同一次登入，而且一樣要過白名單檢查（由呼叫端照
//   原本的流程做）。新 cookie 要等檢查都過了才寫。
// - 換不到就當沒登入，不留半套狀態。
// - 這台裝置另外記著「目前允許使用的是哪一次登入」（session id）。只有正式登入
//   （按 Google 登入那一步）會寫它，登出一定清掉它，續期永遠不會寫它。每次驗證
//   都比對：憑證不是那一次登入的就不收。所以登出之後晚到的續期回應就算把憑證
//   寫了回來，也進不來；換人登入之後，上一個人晚到的續期回應也切不回去。
// - ADMIN_V2 開啟時完全不走這條路，那套有自己的 12 小時與閒置限制。

import {
  ADMIN_ACCESS_COOKIE,
  ADMIN_SESSION_COOKIE,
  ADMIN_LOGIN_AT_COOKIE,
  ADMIN_LOGIN_MAX_AGE_SECONDS,
  ADMIN_REFRESH_COOKIE,
} from "../auth.ts";

/** 憑證剩不到這麼久就先換，免得頁面載入到一半過期。 */
const RENEW_WHEN_LESS_THAN_MS = 5 * 60 * 1000;
const SUPABASE_TIMEOUT_MS = 8000;
const CLOCK_SKEW_MS = 60_000;

export interface TokenClaims {
  /** 憑證到期時間（毫秒）。 */
  expMs: number;
  /** 哪個帳號。 */
  sub: string;
  /** 哪一次登入。 */
  sessionId: string;
  /** 這次登入驗證身分的時間（毫秒）；憑證裡沒有就是 null。 */
  loginAtMs: number | null;
}

/**
 * 讀憑證裡的幾格內容。這裡不驗簽章：呼叫端拿這個憑證問過 Supabase（getUser）
 * 之後，裡面的內容才算數。
 */
export function readTokenClaims(token: string): TokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let payload: Record<string, unknown>;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const parsed: unknown = JSON.parse(atob(padded));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const { exp, sub, session_id: sessionId, amr } = payload;
  if (
    typeof exp !== "number" || !Number.isFinite(exp) ||
    typeof sub !== "string" || !sub ||
    typeof sessionId !== "string" || !sessionId
  ) {
    return null;
  }
  // amr 是「這次登入用過哪些方式驗證身分、各在什麼時候」。取最早的那個當起算。
  let loginAtMs: number | null = null;
  if (Array.isArray(amr)) {
    for (const entry of amr) {
      const timestamp = typeof entry === "object" && entry !== null
        ? (entry as Record<string, unknown>).timestamp
        : null;
      if (
        typeof timestamp === "number" && Number.isFinite(timestamp) &&
        timestamp > 0
      ) {
        const ms = timestamp * 1000;
        loginAtMs = loginAtMs === null ? ms : Math.min(loginAtMs, ms);
      }
    }
  }
  return { expMs: exp * 1000, sub, sessionId, loginAtMs };
}

/**
 * 這次登入是不是已經超過 30 天。每次驗證登入都要問（傳已經通過 getUser 的憑證）。
 * 讀不到起算時間回 false：那種憑證本來就不會被續期，最多活一小時。
 */
export function isLoginTooOld(accessToken: string, nowMs: number): boolean {
  const claims = readTokenClaims(accessToken);
  if (!claims || claims.loginAtMs === null) return false;
  return nowMs - claims.loginAtMs > ADMIN_LOGIN_MAX_AGE_SECONDS * 1000;
}

function canRenew(claims: TokenClaims, nowMs: number): boolean {
  if (claims.loginAtMs === null) return false;
  if (claims.loginAtMs > nowMs + CLOCK_SKEW_MS) return false;
  return nowMs - claims.loginAtMs <= ADMIN_LOGIN_MAX_AGE_SECONDS * 1000;
}

export interface AdminCookieValues {
  access?: string;
  refresh?: string;
  /** 這台裝置目前允許使用的那一次登入的 session id。 */
  current?: string;
}

export type RenewalResult =
  /** 現有憑證照用（還沒到期，或沒有東西可以拿來換）。呼叫端照常驗證它。 */
  | { kind: "keep"; accessToken: string }
  /** 換到新的了。呼叫端驗證通過之後才把兩個 cookie 寫回去。 */
  | { kind: "renewed"; accessToken: string; refreshToken: string }
  /** 沒有可用的登入。 */
  | { kind: "none" }
  /** 換回來的不是同一個人、同一次登入、同一個起算時間：當成沒登入，並清掉 cookie。 */
  | { kind: "mismatch" }
  /** 憑證不是這台裝置目前允許的那一次登入（已登出、或換人登入了）：當成沒登入，並清掉 cookie。 */
  | { kind: "notCurrent" };

export interface SupabaseAuthDeps {
  supabaseUrl: string;
  anonKey: string;
  fetchImpl?: typeof fetch;
}

export interface RenewalDeps extends SupabaseAuthDeps {
  nowMs: number;
  adminV2: boolean;
}

/** 拿續期憑證跟 Supabase 換一組新的。換不到回 null，不拋。 */
export async function exchangeRefreshToken(
  refreshToken: string,
  deps: SupabaseAuthDeps,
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
        signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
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
  if (!access) return { kind: "none" };
  const keep: RenewalResult = { kind: "keep", accessToken: access };

  if (deps.adminV2) return keep;

  // 續期一定要有原本的登入憑證（過期的也行）：要拿它確認換回來的是同一次登入。
  const claims = readTokenClaims(access);
  if (!claims) return keep;
  if (cookies.current !== claims.sessionId) return { kind: "notCurrent" };
  if (claims.expMs - deps.nowMs > RENEW_WHEN_LESS_THAN_MS) return keep;
  if (!cookies.refresh || !canRenew(claims, deps.nowMs)) return keep;

  const exchanged = await exchangeRefreshToken(cookies.refresh, deps);
  if (!exchanged) return keep;

  const renewed = readTokenClaims(exchanged.accessToken);
  if (
    !renewed || renewed.sub !== claims.sub ||
    renewed.sessionId !== claims.sessionId ||
    // 續期不能把 30 天的起算時間往後移。
    renewed.loginAtMs !== claims.loginAtMs
  ) {
    return { kind: "mismatch" };
  }
  return {
    kind: "renewed",
    accessToken: exchanged.accessToken,
    refreshToken: exchanged.refreshToken,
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

/**
 * 正式登入成功後要寫的 cookie，一次寫整組：登入憑證、續期憑證（沒有就清掉舊的，
 * 不讓上一個帳號留下來的接在新登入後面）、以及「目前允許的是這一次登入」。
 * cookie 的壽命只是讓瀏覽器自己清掉舊東西；30 天的上限由 isLoginTooOld 把關。
 */
export function loginCookies(
  tokens: { accessToken: string; refreshToken?: string | null },
  production: boolean,
): AdminCookieToSet[] {
  const maxAge = ADMIN_LOGIN_MAX_AGE_SECONDS;
  const claims = readTokenClaims(tokens.accessToken);
  return [
    cookie(ADMIN_ACCESS_COOKIE, tokens.accessToken, maxAge, production),
    // 讀不出是哪一次登入的憑證不續期，續期憑證也不留。
    tokens.refreshToken && claims
      ? cookie(ADMIN_REFRESH_COOKIE, tokens.refreshToken, maxAge, production)
      : cookie(ADMIN_REFRESH_COOKIE, "", 0, production),
    claims
      ? cookie(ADMIN_SESSION_COOKIE, claims.sessionId, maxAge, production)
      : cookie(ADMIN_SESSION_COOKIE, "", 0, production),
    // 早期版本存過登入時間的 cookie，現在不用了，順手清掉。
    cookie(ADMIN_LOGIN_AT_COOKIE, "", 0, production),
  ];
}

/**
 * 續期成功後要寫的 cookie：只有兩個憑證。「目前允許的是哪一次登入」不在這裡，
 * 續期回應不管多晚到，都不能建立或恢復它。
 */
export function renewedCookies(
  tokens: { accessToken: string; refreshToken: string },
  production: boolean,
): AdminCookieToSet[] {
  const maxAge = ADMIN_LOGIN_MAX_AGE_SECONDS;
  return [
    cookie(ADMIN_ACCESS_COOKIE, tokens.accessToken, maxAge, production),
    cookie(ADMIN_REFRESH_COOKIE, tokens.refreshToken, maxAge, production),
  ];
}

/** 登出或登入失效時全部清掉，包含「目前允許的是哪一次登入」。 */
export function clearedLoginCookies(production: boolean): AdminCookieToSet[] {
  return [
    ADMIN_ACCESS_COOKIE,
    ADMIN_REFRESH_COOKIE,
    ADMIN_SESSION_COOKIE,
    ADMIN_LOGIN_AT_COOKIE,
  ].map((name) => cookie(name, "", 0, production));
}

async function revokeOnce(
  accessToken: string,
  deps: SupabaseAuthDeps,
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
        signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
        cache: "no-store",
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * 登出：請 Supabase 把這次登入整個作廢。作廢之後，這次登入的續期憑證換不到新的，
 * 已經發出去的登入憑證 Supabase 也不再認（所以就算有晚到的續期回應把 cookie 寫回
 * 來，下一次驗證也會被拒絕、cookie 被清掉）。
 *
 * 登入憑證已經過期時，先用續期憑證換一個有效的再作廢。失敗重試一次。
 * 回傳有沒有確認作廢；手上什麼憑證都沒有算作廢完成（沒有東西可以作廢）。不拋。
 */
export async function revokeLogin(
  cookies: AdminCookieValues,
  deps: SupabaseAuthDeps & { nowMs: number },
): Promise<boolean> {
  if (!cookies.access && !cookies.refresh) return true;

  const tokens: string[] = [];
  const claims = cookies.access ? readTokenClaims(cookies.access) : null;
  if (cookies.access && claims && claims.expMs > deps.nowMs) {
    tokens.push(cookies.access);
  }
  if (tokens.length === 0 && cookies.refresh) {
    const exchanged = await exchangeRefreshToken(cookies.refresh, deps);
    const renewed = exchanged ? readTokenClaims(exchanged.accessToken) : null;
    // 只作廢自己這一次登入；換回來的是別次登入就不拿它去作廢。
    if (
      exchanged && renewed && claims && renewed.sub === claims.sub &&
      renewed.sessionId === claims.sessionId
    ) {
      tokens.push(exchanged.accessToken);
    }
  }
  // 換不到有效的：拿原本的試（Supabase 可能已經不認這次登入了，那也等於作廢）。
  if (tokens.length === 0 && cookies.access) tokens.push(cookies.access);

  for (const token of tokens) {
    if (await revokeOnce(token, deps)) return true;
    if (await revokeOnce(token, deps)) return true;
  }
  return false;
}
