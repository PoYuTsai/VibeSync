// practice-chat 結構化 log：錯誤字串記之前先去識別（網址、uuid、最多 160 字），其他欄位不動。
// 不連網；把 console 換成收集器，驗實際印出來的那一行。

import {
  assertEquals,
  assertStrictEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  logError,
  LOGGED_ERROR_MAX_CHARS,
  logInfo,
  logWarn,
  redactLoggedError,
  summarizeUser,
} from "./logger.ts";

const USER_UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const SESSION_UUID = "6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b";
/** supabase-js 連線失敗時的訊息長這樣：帶完整的請求網址（含使用者 uuid）。 */
const FETCH_FAILED =
  `TypeError: error sending request for url (https://abc.supabase.co/rest/v1/practice_draw_events?select=profile_id&user_id=eq.${USER_UUID}): client error (Connect)`;
const FETCH_FAILED_REDACTED =
  "TypeError: error sending request for url (<url> client error (Connect)";

type Level = "log" | "warn" | "error";

function captured(run: () => void): { level: Level; line: string }[] {
  const lines: { level: Level; line: string }[] = [];
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  console.log = (line: string) => lines.push({ level: "log", line });
  console.warn = (line: string) => lines.push({ level: "warn", line });
  console.error = (line: string) => lines.push({ level: "error", line });
  try {
    run();
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  }
  return lines;
}

Deno.test("錯誤字串去識別：網址換成 <url>、uuid（大小寫都算）換成 <uuid>，最多 160 字", () => {
  assertEquals(redactLoggedError(FETCH_FAILED), FETCH_FAILED_REDACTED);
  assertEquals(
    redactLoggedError(`rpc failed for ${USER_UUID.toUpperCase()}`),
    "rpc failed for <uuid>",
  );
  assertEquals(
    redactLoggedError(
      "upload failed: http://storage.example/object/sign/a.png?token=abc",
    ),
    "upload failed: <url>",
  );
  assertEquals(redactLoggedError("db down"), "db down");
  assertEquals(LOGGED_ERROR_MAX_CHARS, 160);
  assertEquals(redactLoggedError("錯".repeat(160)), "錯".repeat(160));
  assertEquals(redactLoggedError("錯".repeat(200)), `${"錯".repeat(160)}…`);
  // 照字元算，不是 UTF-16 長度：表情符號算一個字。
  assertEquals(redactLoggedError("😀".repeat(160)), "😀".repeat(160));
  assertEquals(redactLoggedError("😀".repeat(161)), `${"😀".repeat(160)}…`);
  // 重複套用結果不變（9a 的查詢先套過一次，logger 再套一次）。
  for (
    const message of [FETCH_FAILED, "錯".repeat(200), `id ${USER_UUID}`]
  ) {
    const once = redactLoggedError(message);
    assertEquals(redactLoggedError(once), once);
  }
});

Deno.test("logInfo／logWarn／logError：error、message、failureClass 是字串時先去識別，三個層級都一樣", () => {
  const data = {
    user: summarizeUser(USER_UUID),
    error: FETCH_FAILED,
    message: `rpc failed for ${USER_UUID}`,
    failureClass: "錯".repeat(200),
  };
  const lines = captured(() => {
    logInfo("practice_x", data);
    logWarn("practice_x", data);
    logError("practice_x", data);
  });
  assertEquals(lines.map((l) => l.level), ["log", "warn", "error"]);
  for (const [i, level] of ["info", "warn", "error"].entries()) {
    assertEquals(
      lines[i].line,
      JSON.stringify({
        level,
        event: "practice_x",
        user: "0f8f…950e",
        error: FETCH_FAILED_REDACTED,
        message: "rpc failed for <uuid>",
        failureClass: `${"錯".repeat(160)}…`,
      }),
    );
  }
  // 呼叫端的物件不被改。
  assertStrictEquals(data.error, FETCH_FAILED);
  assertStrictEquals(data.message, `rpc failed for ${USER_UUID}`);
});

Deno.test("只動那三個欄位：sessionId 之類刻意記下的 uuid、其他欄位的網址都原樣留著，欄位順序不變", () => {
  const [line] = captured(() =>
    logWarn("practice_x", {
      sessionId: SESSION_UUID,
      error: `boom ${USER_UUID}`,
      note: "see https://example.com/a",
      slot: 1,
    })
  );
  assertEquals(
    line.line,
    JSON.stringify({
      level: "warn",
      event: "practice_x",
      sessionId: SESSION_UUID,
      error: "boom <uuid>",
      note: "see https://example.com/a",
      slot: 1,
    }),
  );
});

Deno.test("沒有要換的字、或那三個欄位不是字串：印出來的跟原本（直接展開 data）逐位元組一樣", () => {
  const cases: (Record<string, unknown> | undefined)[] = [
    undefined,
    {},
    { user: "abcd…wxyz", error: "claude_http_529", failureClass: "timeout" },
    { error: null, message: 42, failureClass: undefined },
    { reason: "not_drawn", mode: "hint", fresh: true },
  ];
  for (const data of cases) {
    const [line] = captured(() => logWarn("practice_x", data));
    assertEquals(
      line.line,
      JSON.stringify({ level: "warn", event: "practice_x", ...(data ?? {}) }),
    );
  }
});
