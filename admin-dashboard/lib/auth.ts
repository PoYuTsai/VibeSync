export const ADMIN_ACCESS_COOKIE = "vs-admin-access-token";
// 續期憑證與這次登入的開始時間（毫秒）。只在 ADMIN_V2 關閉時使用，
// 見 lib/server/admin-renewal.ts。
export const ADMIN_REFRESH_COOKIE = "vs-admin-refresh-token";
export const ADMIN_LOGIN_AT_COOKIE = "vs-admin-login-at";
// 登出時記下「哪一次登入已經登出」。見 lib/server/admin-renewal.ts。
export const ADMIN_LOGGED_OUT_COOKIE = "vs-admin-logged-out";
// 登入一次維持 30 天（從按登入起算，續期不延長）。
export const ADMIN_LOGIN_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
export const ADMIN_ACCESS_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
// ADMIN_V2：cookie 壽命對齊 12 小時 absolute session timeout。
export const ADMIN_ACCESS_COOKIE_MAX_AGE_V2 = 60 * 60 * 12;
