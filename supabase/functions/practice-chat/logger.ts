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
 */
const URL_PATTERN = /https?:\/\/(?!…$)\S+/giu;

/** 網址前一個字是這些開頭外框時，外框的收尾符號跟後面緊接的文字（錯誤碼）要留著。 */
const URL_ENCLOSURES: ReadonlyMap<string, string> = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["<", ">"],
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
]);

/** 外框收尾之後那段帶這些網址結構字元時，可能還是網址的一部分：整段一起換掉，寧可多遮。 */
const URL_SYNTAX = /[/?#=&%@]/u;

/**
 * 網址在外框裡時，外框收在 `url` 的哪個位置，找不到回 -1。括號類取最後一個沒有配對的收尾
 * （網址路徑裡成對的括號不算）；引號類取最後一個同樣的引號（路徑裡的撇號不算）。
 */
function enclosureEnd(url: string, opener: string, closer: string): number {
  if (opener === closer) return url.lastIndexOf(closer);
  let depth = 0;
  let end = -1;
  for (let i = 0; i < url.length; i++) {
    if (url[i] === opener) {
      depth++;
    } else if (url[i] === closer) {
      if (depth > 0) depth--;
      else end = i;
    }
  }
  return end;
}

/**
 * 網址換成 `<url>`。網址包在外框裡（例如 `fetch (https://…):ECONNRESET`）時只換到外框收尾
 * 之前，收尾符號和後面緊接的錯誤碼留著；沒有外框、找不到收尾，或收尾之後看起來還像網址，
 * 就跟原本一樣換到下一個空白。
 */
function redactUrls(message: string): string {
  return message.replace(
    URL_PATTERN,
    (url: string, at: number, whole: string) => {
      const opener = whole[at - 1] ?? "";
      const closer = URL_ENCLOSURES.get(opener);
      if (closer === undefined) return "<url>";
      const end = enclosureEnd(url, opener, closer);
      if (end < 0) return "<url>";
      const tail = url.slice(end);
      return URL_SYNTAX.test(tail) ? "<url>" : `<url>${tail}`;
    },
  );
}

/**
 * 記進 log 之前把錯誤字串去識別：網址換成 `<url>`、uuid 換成 `<uuid>`，整段最多 160 字
 * （超過時留前 159 字再加「…」）。supabase-js 連線失敗時，訊息會帶完整的請求網址（含
 * `user_id=eq.<完整 uuid>`）；儲存空間的錯誤可能帶簽名網址。重複套用結果不變。
 */
export function redactLoggedError(message: string): string {
  const redacted = redactUrls(message)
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
