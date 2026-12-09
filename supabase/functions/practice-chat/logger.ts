// practice-chat 結構化 log（鏡射 coach-chat/logger.ts）。使用者 id 一律匿名化。

/** 記進 log 的錯誤字串最多幾個字（超過時留前 159 字再加「…」，連「…」剛好 160 字）。 */
export const LOGGED_ERROR_MAX_CHARS = 160;

/**
 * 這幾個欄位放的是原樣的錯誤字串（supabase-js、RPC、模型與圖片服務丟出來的例外），
 * 記之前一律先去識別（`redactLoggedError`）。只看這幾個欄位、而且值是字串時才動：
 * `sessionId` 這類刻意記下來對 log 用的 id 不能被換掉。
 */
const ERROR_TEXT_KEYS = ["error", "message", "failureClass"] as const;

/**
 * 網址：`http://` 或 `https://` 到下一個空白為止。`//` 後面只剩整段最後的「…」不算網址：
 * 那是截斷時加的，不然截斷剛好停在 `https://` 後面時，再套一次會多換出一個 `<url>`。
 *
 * 網址後面沒有空白、直接接著的字會跟網址一起換掉，例如 `fetch (https://…):ECONNRESET`
 * 只剩 `fetch (<url>`，錯誤碼也看不到。這是接受的取捨（#169 主審第 2 輪，Eric 2026-12-09
 * 決定）：猜網址在外框哪裡結束的規則被主審找到漏洞，會把憑證與 id 留進 log，所以不猜。
 */
const URL_PATTERN = /https?:\/\/(?!…$)\S+/giu;

/**
 * 記進 log 之前把錯誤字串去識別：網址換成 `<url>`、uuid 換成 `<uuid>`，整段最多 160 字
 * （超過時留前 159 字再加「…」）。supabase-js 連線失敗時，訊息會帶完整的請求網址（含
 * `user_id=eq.<完整 uuid>`）；儲存空間的錯誤可能帶簽名網址。重複套用結果不變。
 */
export function redactLoggedError(message: string): string {
  const redacted = message
    .replace(URL_PATTERN, "<url>")
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu,
      "<uuid>",
    );
  const chars = [...redacted];
  return chars.length <= LOGGED_ERROR_MAX_CHARS
    ? redacted
    : `${chars.slice(0, LOGGED_ERROR_MAX_CHARS - 1).join("")}…`;
}

/** 沒有要換的字時回傳同一個物件，log 跟原本逐位元組一樣；有才複製一份，不改呼叫端的物件。 */
function redactErrorText(
  data: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (data === undefined) return {};
  let redacted: Record<string, unknown> | null = null;
  for (const key of ERROR_TEXT_KEYS) {
    const value = data[key];
    if (typeof value !== "string") continue;
    const clean = redactLoggedError(value);
    if (clean === value) continue;
    redacted ??= { ...data };
    redacted[key] = clean;
  }
  return redacted ?? data;
}

export function logInfo(event: string, data?: Record<string, unknown>): void {
  console.log(
    JSON.stringify({ level: "info", event, ...redactErrorText(data) }),
  );
}

export function logWarn(event: string, data?: Record<string, unknown>): void {
  console.warn(
    JSON.stringify({ level: "warn", event, ...redactErrorText(data) }),
  );
}

export function logError(event: string, data?: Record<string, unknown>): void {
  console.error(
    JSON.stringify({ level: "error", event, ...redactErrorText(data) }),
  );
}

export function summarizeUser(userId: string): string {
  if (userId.length <= 8) return userId;
  return `${userId.slice(0, 4)}…${userId.slice(-4)}`;
}
