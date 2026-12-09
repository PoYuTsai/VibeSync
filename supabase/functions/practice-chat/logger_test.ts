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
  // 超過 160 字：留前 159 字再加「…」，連「…」剛好 160 字。
  assertEquals(redactLoggedError("錯".repeat(161)), `${"錯".repeat(159)}…`);
  assertEquals(redactLoggedError("錯".repeat(200)), `${"錯".repeat(159)}…`);
  // 照字元算，不是 UTF-16 長度：表情符號算一個字。
  assertEquals(redactLoggedError("😀".repeat(160)), "😀".repeat(160));
  assertEquals(redactLoggedError("😀".repeat(161)), `${"😀".repeat(159)}…`);
  for (const long of ["錯".repeat(161), "錯".repeat(200), "😀".repeat(161)]) {
    assertEquals([...redactLoggedError(long)].length, LOGGED_ERROR_MAX_CHARS);
  }
  // 重複套用結果不變（9a 的查詢先套過一次，logger 再套一次）。後三個是截斷剛好停在
  // `https://`、`http://`、`https:/` 後面的情況（主審第 1 輪 P3 的例子）。
  for (
    const message of [
      FETCH_FAILED,
      "錯".repeat(200),
      `id ${USER_UUID}`,
      `${"a".repeat(151)}https:// x`,
      `${"a".repeat(152)}http:// x`,
      `${"a".repeat(152)}https:// `,
    ]
  ) {
    const once = redactLoggedError(message);
    assertEquals(redactLoggedError(once), once, message);
  }
  // 截斷加上的「…」不會讓空的 `https://` 變成網址；「…」不在最後時照樣當網址換掉。
  assertEquals(
    redactLoggedError(`${"a".repeat(151)}https:// x`),
    `${"a".repeat(151)}https://…`,
  );
  assertEquals(
    redactLoggedError("see https://…/p?token=SECRET"),
    "see <url>",
  );
});

Deno.test("網址一律換到下一個空白：外框與引號都不猜，緊接的錯誤碼也一起換掉（Eric 接受）", () => {
  // 主審第 1 輪 P2 的例子：錯誤碼跟網址一起換掉。這是接受的取捨（#169 主審第 2 輪，
  // Eric 2026-12-09 決定），猜外框收尾的規則會把憑證留進 log，所以不猜。
  const cases: [string, string][] = [
    ["fetch (https://example.test/p):ECONNRESET", "fetch (<url>"],
    ["fetch (https://example.test/a(b):ECONNRESET", "fetch (<url>"],
    [
      "upload (https://storage.example/object/sign/a.png?token=SECRET):ECONNRESET",
      "upload (<url>",
    ],
    ["fetch [https://s.example/p?token=SECRET]:503", "fetch [<url>"],
    ["fetch 'https://s.example/it's.png?token=SECRET':500", "fetch '<url>"],
    [
      "fetch (https://a.example/x),(https://b.example/y?token=SECRET)",
      "fetch (<url>",
    ],
    ["see https://s.example/p?token=SECRET, retrying", "see <url> retrying"],
  ];
  for (const [message, expected] of cases) {
    assertEquals(redactLoggedError(message), expected, message);
    assertEquals(redactLoggedError(expected), expected, `重複套用：${message}`);
  }
});

Deno.test("回歸（#169 主審第 2 輪 P1）：外框裡藏著的憑證與 32 碼 id 整段遮掉，實際印出的 log 也看不到", () => {
  const leaks: [string, string][] = [
    // token 的值是 `)DEMO_CAP(`：上一版把參數裡的 `)` 當成外框收尾，整個值留在 log 裡。
    [
      "fetch (https://example.test/file?token=)DEMO_CAP():ECONNRESET",
      "DEMO_CAP",
    ],
    // 帳號路徑裡 32 碼、沒有連字號的 id：上一版整段留著（有連字號的才會被換成 <uuid>）。
    [
      "fetch (https://example.test/u/)0123456789abcdef0123456789abcdef():ECONNRESET",
      "0123456789abcdef0123456789abcdef",
    ],
  ];
  for (const [message, secret] of leaks) {
    assertEquals(redactLoggedError(message), "fetch (<url>", message);
    const lines = captured(() => {
      logInfo("practice_x", { error: message });
      logWarn("practice_x", { message });
      logError("practice_x", { failureClass: message });
    });
    assertEquals(lines.map((l) => l.line), [
      JSON.stringify({
        level: "info",
        event: "practice_x",
        error: "fetch (<url>",
      }),
      JSON.stringify({
        level: "warn",
        event: "practice_x",
        message: "fetch (<url>",
      }),
      JSON.stringify({
        level: "error",
        event: "practice_x",
        failureClass: "fetch (<url>",
      }),
    ]);
    for (const { line } of lines) {
      assertEquals(line.includes(secret), false, line);
      assertEquals(line.includes("example.test"), false, line);
    }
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
        failureClass: `${"錯".repeat(159)}…`,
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
