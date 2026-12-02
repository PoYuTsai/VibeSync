// 生活圈 M2（per-user 表與 RPC）migration 的原始碼契約測試。
//
// PGlite 測試（circle_user_layer_migration_postgres_test.ts）證明「行為對」；這一支證明
// 「權限樣板、隱私牆、常數沒有漏寫或漂移」，而且不必下載 npm 套件，跟其他 Edge 契約
// 測試一起跑。範式沿用 circle_global_migration_source_test.ts 的雙向比對：
//   SQL → TS：從 migration 剖出每一個上限與列舉，逐一等於 circle_user_db_contract.ts。
//   TS → SQL：常數檔裡每一個上限都有對應的 SQL 檢查。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_ACTIVITY_PAGE_MAX,
  CIRCLE_AI_REPLY_ACTIONS,
  CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  CIRCLE_AI_REPLY_LEASE_MAX_SECONDS,
  CIRCLE_AI_REPLY_MAX_ATTEMPTS,
  CIRCLE_AI_REPLY_MAX_CHARS,
  CIRCLE_AI_REPLY_MAX_DEPTH,
  CIRCLE_AI_REPLY_VISIBLE_MAX_AHEAD_MINUTES,
  CIRCLE_BRANCH_LIST_MAX_KEYS,
  CIRCLE_CLOCK_SKEW_MINUTES,
  CIRCLE_FOOTPRINT_MAX_ROWS,
  CIRCLE_FOOTPRINT_MAX_WINDOW_DAYS,
  CIRCLE_INTERACTIONS_MAX_ROWS,
  CIRCLE_INTERACTIONS_MAX_WINDOW_DAYS,
  CIRCLE_LIKE_DAILY_CAP,
  CIRCLE_LIKES_LIST_MAX_KEYS,
  CIRCLE_LIKE_TARGET_KINDS,
  CIRCLE_MUTE_KINDS,
  CIRCLE_MUTED_AUTHORS_MAX,
  CIRCLE_MUTED_TOPICS_MAX,
  CIRCLE_REPLY_AUTHOR_KINDS,
  CIRCLE_REPLY_RATE_LIMITS,
  CIRCLE_REPLY_RATE_SCOPE,
  CIRCLE_REPLY_STATUSES,
  CIRCLE_REPLY_TIER_DAILY_QUOTAS,
  CIRCLE_REPORT_DAILY_CAP,
  CIRCLE_REPORT_REASONS,
  CIRCLE_THREAD_DAILY_AI_REPLY_CAP,
  CIRCLE_USER_REPLY_DAILY_HARD_CAP,
  CIRCLE_USER_REPLY_MAX_CHARS,
  circleBranchNodeRef,
} from "./circle_user_db_contract.ts";
import {
  CIRCLE_DB_TRIM_PATTERN,
  CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS,
  CIRCLE_RESERVE_LEASE_MAX_SECONDS,
} from "./circle_db_contract.ts";
import { CIRCLE_DOMAINS } from "./circle_content_types.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";

const migration = await Deno.readTextFile(
  new URL(
    "../../migrations/20261201120000_practice_circle_user_layer.sql",
    import.meta.url,
  ),
);
const m1Migration = await Deno.readTextFile(
  new URL(
    "../../migrations/20261130140000_practice_circle_global.sql",
    import.meta.url,
  ),
);

/** 去掉行註解，讓「不得出現」類斷言與數字剖析不會被說明文字誤判。 */
function withoutComments(sql: string): string {
  return sql
    .split("\n")
    .map((line) => {
      const marker = line.indexOf("--");
      return marker >= 0 ? line.slice(0, marker) : line;
    })
    .join("\n");
}

const executable = withoutComments(migration);
const flat = executable.replace(/\s+/g, " ");

const TABLES = [
  "practice_circle_replies",
  "practice_circle_likes",
  "practice_circle_user_state",
  "practice_circle_reports",
] as const;

/** 每支 RPC 與它的參數型別簽章（ACL 區塊要逐字對上）。 */
const FUNCTIONS: Readonly<Record<string, string>> = {
  insert_practice_circle_user_reply:
    "UUID, UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER",
  reserve_practice_circle_ai_reply:
    "UUID, UUID, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER",
  commit_practice_circle_ai_reply: "UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT",
  release_practice_circle_ai_reply: "UUID, UUID, TEXT",
  list_practice_circle_branch: "UUID, TEXT[]",
  list_practice_circle_pending_ai_replies: "UUID, TEXT[], INTEGER",
  list_practice_circle_footprint: "UUID, TEXT, TIMESTAMPTZ",
  list_practice_circle_activity: "UUID, TIMESTAMPTZ, UUID, INTEGER",
  list_practice_circle_likes: "UUID, TEXT[]",
  list_practice_circle_interactions: "UUID, TIMESTAMPTZ",
  get_practice_circle_user_state: "UUID",
  mark_practice_circle_seen: "UUID, TIMESTAMPTZ, BOOLEAN",
  set_practice_circle_mute: "UUID, TEXT, TEXT, BOOLEAN",
  set_practice_circle_like: "UUID, TEXT, TEXT, BOOLEAN",
  insert_practice_circle_report: "UUID, TEXT, TEXT",
};

/** 內部工具：只給上面的 definer 函式用，任何角色都不能直接呼叫。 */
const HELPERS: Readonly<Record<string, string>> = {
  practice_circle_taipei_day_start: "",
  practice_circle_post_ready: "TEXT",
  practice_circle_comment_ready: "TEXT",
  practice_circle_visible_ai_reply: "UUID, TEXT, TEXT",
  practice_circle_lock_user: "UUID",
};

/** 取出一支函式從 CREATE 到 `$$;` 的原始碼。 */
function functionBody(name: string): string {
  const start = executable.indexOf(
    `CREATE OR REPLACE FUNCTION public.${name}(`,
  );
  assert(start >= 0, `migration 必須宣告 ${name}`);
  const end = executable.indexOf("\n$$;\n", start);
  assert(end > start, `${name} 必須以 $$; 收尾`);
  return executable.slice(start, end);
}

function numbersIn(source: string, pattern: RegExp): number[] {
  return [...source.matchAll(pattern)].map((match) => Number(match[1]));
}

/** 剖出所有符合的數字：至少要有 minCount 處，而且全部相同。 */
function soleNumber(
  source: string,
  pattern: RegExp,
  label: string,
  minCount = 1,
): number {
  const values = numbersIn(source, pattern);
  assert(
    values.length >= minCount,
    `${label} 只找到 ${values.length} 處，至少要 ${minCount} 處`,
  );
  assertEquals(
    new Set(values).size,
    1,
    `${label} 在 migration 內有互相矛盾的值：${values.join(", ")}`,
  );
  return values[0];
}

function quotedList(source: string, pattern: RegExp, label: string): string[] {
  const match = source.match(pattern);
  assert(match, `migration 內找不到 ${label}`);
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const POST_KEY_REGEX_SQL =
  "^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$";
const NODE_REF_REGEX_SQL =
  "^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const AUTHOR_ID_REGEX_SQL =
  "^(practice_girl_[0-9]{3}|pb_[0-9]{3}|city_[a-z_]{1,32})$";
const TOPIC_REGEX_SQL = "^D(0[1-9]|1[0-9]|2[0-4])$";

// ---------------------------------------------------------------------------
// 權限樣板與隱私牆（U11、U12、12.3）
// ---------------------------------------------------------------------------

Deno.test("M2 每一張表都開 RLS、收回 anon 與 authenticated 的權限，整份沒有任何 policy", () => {
  for (const table of TABLES) {
    assert(
      flat.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`),
      `${table} 必須開 RLS`,
    );
    assert(
      flat.includes(`REVOKE ALL ON TABLE public.${table} FROM anon, authenticated;`),
      `${table} 必須收回 anon、authenticated 的權限`,
    );
  }
  assert(!/CREATE POLICY/i.test(executable), "M2 不得建任何 policy（只有 service_role 經 RPC）");
  assert(!/GRANT\s+[A-Z, ]+\s+ON\s+TABLE/i.test(executable), "M2 不得對表另外授權");
});

Deno.test("M2 每一張表的 user_id 都跟著帳號刪除（ON DELETE CASCADE，D9）", () => {
  for (const table of TABLES) {
    const start = flat.indexOf(`CREATE TABLE IF NOT EXISTS public.${table} (`);
    assert(start >= 0, `找不到 ${table}`);
    const end = flat.indexOf(");", flat.indexOf("CONSTRAINT", start) >= 0 ? start : start);
    const definition = flat.slice(start, flat.indexOf("ALTER TABLE", start));
    assert(end > start);
    assert(
      /user_id UUID (NOT NULL|PRIMARY KEY) REFERENCES auth\.users\(id\) ON DELETE CASCADE/.test(definition),
      `${table}.user_id 必須 REFERENCES auth.users(id) ON DELETE CASCADE`,
    );
  }
  const references = flat.match(/REFERENCES auth\.users\(id\)[^,]*/g) ?? [];
  assertEquals(references.length, TABLES.length, "每張表剛好一個 auth.users 外鍵");
  for (const reference of references) {
    assert(reference.includes("ON DELETE CASCADE"), `外鍵必須 cascade：${reference}`);
  }
});

Deno.test("M2 的每支 RPC：search_path 固定、收回 PUBLIC／anon／authenticated、只給 service_role，最後才切 definer", () => {
  for (const [name, signature] of Object.entries(FUNCTIONS)) {
    const body = functionBody(name);
    assert(
      body.includes("SECURITY INVOKER") && body.includes("SET search_path = pg_catalog, pg_temp"),
      `${name} 先以 INVOKER 建立，search_path 是 pg_catalog, pg_temp`,
    );
    assert(!body.includes("SECURITY DEFINER"), `${name} 不得在 CREATE 時就是 definer`);
    const sig = escapeRegExp(signature);
    for (
      const pattern of [
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\( ?${sig} ?\\) FROM PUBLIC;`),
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\( ?${sig} ?\\) FROM anon, authenticated;`),
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}\\( ?${sig} ?\\) TO service_role;`),
        new RegExp(`ALTER FUNCTION public\\.${name}\\( ?${sig} ?\\) SECURITY DEFINER;`),
        new RegExp(`COMMENT ON FUNCTION public\\.${name}\\(${sig}\\)`),
      ]
    ) {
      assert(pattern.test(flat), `${name} 缺少：${pattern}`);
    }
  }
  const declared = [...executable.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)\(/g)]
    .map((match) => match[1]);
  assertEquals(
    new Set(declared),
    new Set([...Object.keys(FUNCTIONS), ...Object.keys(HELPERS)]),
    "migration 宣告的函式要剛好是清單上的 RPC 與內部工具",
  );
});

Deno.test("M2 的內部工具誰都不能直接呼叫：收回 PUBLIC 與三個角色、從不授權、一直是 invoker", () => {
  for (const [name, signature] of Object.entries(HELPERS)) {
    const body = functionBody(name);
    assert(
      body.includes("SECURITY INVOKER") && body.includes("SET search_path = pg_catalog, pg_temp"),
      `${name} 是 invoker、search_path 固定`,
    );
    const sig = escapeRegExp(signature);
    assert(
      new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\(${sig}\\) FROM PUBLIC;`).test(flat),
      `${name} 要收回 PUBLIC`,
    );
    assert(
      new RegExp(
        `REVOKE ALL ON FUNCTION public\\.${name}\\(${sig}\\) FROM anon, authenticated, service_role;`,
      ).test(flat),
      `${name} 要收回三個角色`,
    );
    assert(
      !new RegExp(`GRANT [A-Z ]+ ON FUNCTION public\\.${name}\\(`).test(flat),
      `${name} 不得授權給任何角色`,
    );
    assert(
      !new RegExp(`ALTER FUNCTION public\\.${name}\\(`).test(flat),
      `${name} 不得切成 definer`,
    );
  }
});

Deno.test("M2 不寫任何全域表、不改 M1 或她的貼文（12.3 的牆），也不用動態 SQL", () => {
  for (
    const table of [
      "practice_circle_posts",
      "practice_circle_threads",
      "practice_circle_daily_ledger",
      "practice_circle_daily_cost",
      "practice_moment_posts",
      "model_call_rate_limits",
    ]
  ) {
    assert(
      !new RegExp(`(INSERT INTO|UPDATE|DELETE FROM|ALTER TABLE|DROP TABLE|TRUNCATE)\\s+public\\.${table}\\b`, "i")
        .test(executable),
      `M2 不得寫入或改動 ${table}`,
    );
  }
  assert(!/\bDROP\s+(FUNCTION|TABLE|INDEX)/i.test(executable), "M2 是純加法，不 DROP 任何東西");
  assert(!/\bEXECUTE\s+(format|'|\$|v_)/i.test(executable), "M2 不用動態 SQL");
  assert(flat.trimEnd().endsWith("NOTIFY pgrst, 'reload schema';"), "最後要通知 PostgREST 重新載入");
});

Deno.test("M2 只在 reserve 呼叫 increment_model_usage，scope 是 practice_circle_reply，而且在所有不認領的分支之後", () => {
  const calls = [...executable.matchAll(/public\.increment_model_usage\(/g)];
  assertEquals(calls.length, 1, "整份只呼叫一次 increment_model_usage");
  const reserve = functionBody("reserve_practice_circle_ai_reply");
  const call = reserve.indexOf("public.increment_model_usage(");
  assert(call > 0, "呼叫在 reserve 裡");
  assert(
    reserve.slice(call, call + 200).includes(`'${CIRCLE_REPLY_RATE_SCOPE}'`),
    "scope 要等於 CIRCLE_REPLY_RATE_SCOPE",
  );
  for (const notClaimed of ["'not_found'", "outcome := v_row.status", "'leased'", "'exhausted'"]) {
    const at = reserve.indexOf(notClaimed);
    assert(at > 0 && at < call, `${notClaimed} 的分支要在計用量之前就 RETURN（U5）`);
  }
  const update = reserve.indexOf("SET attempts = v_row.attempts + 1");
  assert(update > call, "attempts 在計用量之後才加：超限 RAISE 時整筆不生效");
  const guard = reserve.indexOf("IF p_count_user_usage THEN");
  assert(guard > 0 && guard < call, "測試帳號（p_count_user_usage = FALSE）不計用量");
  const reuse = reserve.indexOf("generation token reused");
  assert(reuse > 0 && reuse < call, "拿舊 token 接手在計用量之前就擋下");
});

Deno.test("M2 的每日上限都從台北日的 00:00 算，寫入前先用 advisory lock 排隊", () => {
  assert(
    functionBody("practice_circle_taipei_day_start").includes("AT TIME ZONE 'Asia/Taipei'"),
    "台北日由 DB 從 now() 算",
  );
  for (const name of ["insert_practice_circle_user_reply", "set_practice_circle_like", "insert_practice_circle_report"]) {
    const body = functionBody(name);
    const lock = body.indexOf("public.practice_circle_lock_user(p_user_id)");
    const day = body.indexOf("public.practice_circle_taipei_day_start()");
    assert(lock > 0, `${name} 要先排隊`);
    assert(day > lock, `${name} 在排隊之後才數今天的筆數`);
  }
  assert(
    functionBody("practice_circle_lock_user").includes("pg_advisory_xact_lock"),
    "排隊用交易層級的 advisory lock（交易結束自動放）",
  );
});

// ---------------------------------------------------------------------------
// 常數雙向比對
// ---------------------------------------------------------------------------

Deno.test("M2 的長度上限：使用者回覆 140 字、AI 回覆 80 字，CHECK 與函式一致", () => {
  assertEquals(
    soleNumber(flat, /char_length\(body\) BETWEEN 1 AND (140)\b/g, "使用者回覆 CHECK"),
    CIRCLE_USER_REPLY_MAX_CHARS,
  );
  assertEquals(
    soleNumber(flat, /char_length\(p_body\) NOT BETWEEN 1 AND (140)\b/g, "insert 驗長度"),
    CIRCLE_USER_REPLY_MAX_CHARS,
  );
  assertEquals(
    soleNumber(flat, /char_length\(body\) BETWEEN 1 AND (80)\b/g, "AI 回覆 CHECK"),
    CIRCLE_AI_REPLY_MAX_CHARS,
  );
  assertEquals(
    soleNumber(flat, /char_length\(p_body\) NOT BETWEEN 1 AND (80)\b/g, "commit 驗長度"),
    CIRCLE_AI_REPLY_MAX_CHARS,
  );
});

Deno.test("M2 的次數與硬上限：attempts 2、每日存放 100、限流每分鐘 6 與每天 60", () => {
  assertEquals(
    soleNumber(flat, /attempts BETWEEN 0 AND (\d+)\)/g, "attempts CHECK"),
    CIRCLE_AI_REPLY_MAX_ATTEMPTS,
  );
  assertEquals(
    soleNumber(flat, /v_row\.attempts >= (\d+)/g, "用完次數就 exhausted", 2),
    CIRCLE_AI_REPLY_MAX_ATTEMPTS,
  );
  assertEquals(
    soleNumber(flat, /p_daily_quota > (\d+)/g, "每日存放硬上限"),
    CIRCLE_USER_REPLY_DAILY_HARD_CAP,
  );
  assertEquals(
    soleNumber(flat, /p_minute_limit > (\d+)/g, "每分鐘硬上限"),
    CIRCLE_REPLY_RATE_LIMITS.perMinute,
  );
  assertEquals(
    soleNumber(flat, /p_daily_limit > (\d+)/g, "每天硬上限"),
    CIRCLE_REPLY_RATE_LIMITS.perDay,
  );
  for (const [tier, quota] of Object.entries(CIRCLE_REPLY_TIER_DAILY_QUOTAS)) {
    assert(
      quota > 0 && quota <= CIRCLE_USER_REPLY_DAILY_HARD_CAP,
      `${tier} 的每日額度 ${quota} 要在 1 到硬上限之間，DB 才收得下`,
    );
  }
});

Deno.test("M2 的每日與數量上限：按讚 500、回報 50、靜音帳號 200、話題 24", () => {
  assertEquals(soleNumber(flat, /v_count >= (500)\b/g, "按讚每日上限"), CIRCLE_LIKE_DAILY_CAP);
  assertEquals(soleNumber(flat, /v_count >= (50)\b/g, "回報每日上限"), CIRCLE_REPORT_DAILY_CAP);
  assertEquals(
    soleNumber(flat, /jsonb_array_length\((?:muted_authors|v_list)\) (?:<=|>=) (\d+)/g, "靜音帳號上限", 2),
    CIRCLE_MUTED_AUTHORS_MAX,
  );
  assertEquals(
    soleNumber(flat, /jsonb_array_length\(muted_topics\) <= (\d+)/g, "靜音話題上限"),
    CIRCLE_MUTED_TOPICS_MAX,
  );
  assertEquals(CIRCLE_MUTED_TOPICS_MAX, CIRCLE_DOMAINS.length, "話題上限等於領域總數");
});

Deno.test("M2 的時間與讀取上限：深度 255、visible_at 最多晚 900 分鐘、早 5 分鐘、足跡 8 天 30 筆", () => {
  assertEquals(
    soleNumber(flat, /depth BETWEEN 0 AND (\d+)/g, "depth CHECK"),
    CIRCLE_AI_REPLY_MAX_DEPTH,
  );
  assertEquals(
    soleNumber(flat, /p_ai_depth > (\d+)/g, "insert 驗深度"),
    CIRCLE_AI_REPLY_MAX_DEPTH,
  );
  assertEquals(
    soleNumber(flat, /p_ai_visible_at > v_now \+ pg_catalog\.make_interval\(mins => (\d+)\)/g, "visible_at 上限"),
    CIRCLE_AI_REPLY_VISIBLE_MAX_AHEAD_MINUTES,
  );
  assertEquals(
    soleNumber(flat, /p_ai_visible_at < v_now - pg_catalog\.make_interval\(mins => (\d+)\)/g, "visible_at 下限"),
    CIRCLE_CLOCK_SKEW_MINUTES,
  );
  assertEquals(
    soleNumber(flat, /p_activity_seen_at > v_now \+ pg_catalog\.make_interval\(mins => (\d+)\)/g, "已讀時刻上限"),
    CIRCLE_CLOCK_SKEW_MINUTES,
  );
  assertEquals(
    soleNumber(functionBody("list_practice_circle_footprint"), /make_interval\(days => (\d+)\)/g, "足跡最長窗口"),
    CIRCLE_FOOTPRINT_MAX_WINDOW_DAYS,
  );
  assertEquals(
    soleNumber(functionBody("list_practice_circle_interactions"), /make_interval\(days => (\d+)\)/g, "互動最長窗口"),
    CIRCLE_INTERACTIONS_MAX_WINDOW_DAYS,
  );
  assertEquals(
    soleNumber(functionBody("list_practice_circle_interactions"), /LIMIT (\d+);/g, "互動筆數"),
    CIRCLE_INTERACTIONS_MAX_ROWS,
  );
  assertEquals(
    soleNumber(functionBody("list_practice_circle_footprint"), /LIMIT (\d+);/g, "足跡筆數"),
    CIRCLE_FOOTPRINT_MAX_ROWS,
  );
});

Deno.test("M2 的批次與租約上限：分支 100 串、活動頁 50 筆、租約預設 120 秒、最長 3600 秒（同 M1）", () => {
  assertEquals(
    soleNumber(flat, /cardinality\(p_post_keys\) > (\d+)/g, "一次幾串", 2),
    CIRCLE_BRANCH_LIST_MAX_KEYS,
  );
  assertEquals(
    soleNumber(flat, /p_limit > (\d+)/g, "活動頁一頁"),
    CIRCLE_ACTIVITY_PAGE_MAX,
  );
  assertEquals(
    soleNumber(flat, /cardinality\(p_target_keys\) > (\d+)/g, "likedByMe 一次幾個鍵"),
    CIRCLE_LIKES_LIST_MAX_KEYS,
  );
  assertEquals(
    soleNumber(flat, /v_thread_ai >= (\d+)/g, "同一串一天 AI 最多回幾次"),
    CIRCLE_THREAD_DAILY_AI_REPLY_CAP,
  );
  assertEquals(
    soleNumber(flat, /p_lease_seconds INTEGER DEFAULT (\d+)/g, "租約預設", 2),
    CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  );
  assertEquals(
    soleNumber(flat, /p_lease_seconds > (\d+)/g, "租約上限", 2),
    CIRCLE_AI_REPLY_LEASE_MAX_SECONDS,
  );
  assertEquals(CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS, CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS);
  assertEquals(CIRCLE_AI_REPLY_LEASE_MAX_SECONDS, CIRCLE_RESERVE_LEASE_MAX_SECONDS);
});

Deno.test("M2 的列舉跟 TS 雙向一致：回報原因、按讚對象、作者種類、AI 決定、狀態、靜音種類", () => {
  const sortEq = (actual: string[], expected: readonly string[], label: string) =>
    assertEquals([...actual].sort(), [...expected].sort(), label);
  sortEq(
    quotedList(flat, /reason TEXT NOT NULL CHECK \(reason IN \(([^)]+)\)\)/, "回報原因 CHECK"),
    CIRCLE_REPORT_REASONS,
    "回報原因",
  );
  sortEq(
    quotedList(flat, /p_reason NOT IN \(([^)]+)\)/, "回報原因的函式檢查"),
    CIRCLE_REPORT_REASONS,
    "回報原因（函式）",
  );
  sortEq(
    quotedList(flat, /target_kind TEXT NOT NULL CHECK \(target_kind IN \(([^)]+)\)\)/, "按讚對象 CHECK"),
    CIRCLE_LIKE_TARGET_KINDS,
    "按讚對象",
  );
  sortEq(
    quotedList(flat, /author_kind TEXT NOT NULL CHECK \(author_kind IN \(([^)]+)\)\)/, "作者種類 CHECK"),
    CIRCLE_REPLY_AUTHOR_KINDS,
    "作者種類",
  );
  sortEq(
    quotedList(flat, /action IS NULL OR action IN \(([^)]+)\)/, "AI 決定 CHECK"),
    CIRCLE_AI_REPLY_ACTIONS,
    "AI 決定",
  );
  sortEq(
    quotedList(flat, /status TEXT NOT NULL CHECK \(status IN \(([^)]+)\)\)/, "狀態 CHECK"),
    CIRCLE_REPLY_STATUSES,
    "狀態",
  );
  sortEq(
    quotedList(flat, /p_kind NOT IN \(([^)]+)\)/, "靜音種類"),
    CIRCLE_MUTE_KINDS,
    "靜音種類",
  );
});

Deno.test("M2 的鍵格式跟 M1 一致，名冊、她的角色與領域都過得了 M2 的格式檢查", () => {
  assert(m1Migration.includes(POST_KEY_REGEX_SQL), "M1 的貼文鍵格式沒變");
  assert(migration.includes(POST_KEY_REGEX_SQL), "M2 用同一個貼文鍵格式");
  assert(migration.includes(NODE_REF_REGEX_SQL), "分支節點 u:{uuid}");
  assert(migration.includes(AUTHOR_ID_REGEX_SQL), "帳號 id 格式");
  assert(migration.includes(TOPIC_REGEX_SQL), "領域代碼格式");

  const postKey = new RegExp(POST_KEY_REGEX_SQL);
  const authorId = new RegExp(AUTHOR_ID_REGEX_SQL);
  for (const passerby of CIRCLE_PASSERSBY) {
    assert(authorId.test(passerby.id), `路人 ${passerby.id}`);
    assert(postKey.test(`c:${passerby.id}:2026-12-01:0`), `路人的貼文鍵 ${passerby.id}`);
  }
  for (const city of CIRCLE_CITY_ACCOUNTS) {
    assert(authorId.test(city.id), `城市帳號 ${city.id}`);
    assert(postKey.test(`c:${city.id}:2026-12-01:1`), `城市帳號的貼文鍵 ${city.id}`);
  }
  for (const girl of GIRL_PROFILES) {
    assert(authorId.test(girl.profileId), `她 ${girl.profileId}`);
    assert(postKey.test(`g:${girl.profileId}:2026-12-01:0`), `她的貼文鍵 ${girl.profileId}`);
  }
  const topic = new RegExp(TOPIC_REGEX_SQL);
  for (const domain of CIRCLE_DOMAINS) {
    assert(topic.test(domain.code), `領域 ${domain.code}`);
  }
  assert(!topic.test("D00") && !topic.test("D25"), "領域範圍外的代碼要擋");

  const node = new RegExp(NODE_REF_REGEX_SQL);
  const ref = circleBranchNodeRef(crypto.randomUUID().toUpperCase());
  assert(node.test(ref), "circleBranchNodeRef 產生的鍵（小寫）過得了 DB 格式");
});

Deno.test("M2 的留言鍵是正規形：編號 1–999、不能補 0，接在貼文鍵後面而且只接一段", () => {
  assert(!migration.includes("{1,3}"), "不再用會收前導 0 的 [0-9]{1,3}");
  const canonical = (migration.match(/\[1-9\]\[0-9\]\{0,2\}/g) ?? []).length;
  assert(canonical >= 7, `CHECK、函式與 comment_ready 都用 [1-9][0-9]{0,2}（找到 ${canonical} 處）`);
  assert(
    flat.includes("pg_catalog.substr(parent_ref, char_length(post_key) + 1) ~ '^#w[0-2]\\.[1-9][0-9]{0,2}$'"),
    "回覆對象的留言鍵：貼文鍵後面整段要剛好是 #w{wave}.{n}",
  );
  const comment = /^#w[0-2]\.[1-9][0-9]{0,2}$/;
  for (const ok of ["#w0.1", "#w2.999"]) assert(comment.test(ok), ok);
  for (const bad of ["#w0.0", "#w0.03", "#w3.1", "#X#w0.1", "##w0.1", "#w0.1000"]) {
    assert(!comment.test(bad), bad);
  }
});

Deno.test("M2 的去頭尾空白跟 M1、JS 的 trim 同一個字元集", () => {
  // 從原文剖：樣式本身就有空白字元，壓過空白的 flat 會把它弄壞。
  const patterns = [...executable.matchAll(/regexp_replace\([^,]+,\s*'([^']+)',\s*'',\s*'g'\)/g)]
    .map((match) => match[1]);
  assert(patterns.length >= 3, "CHECK、insert、commit 都要驗");
  for (const pattern of patterns) {
    assertEquals(pattern, CIRCLE_DB_TRIM_PATTERN, "跟 circle_db_contract.ts 同一個樣式");
  }
  const trim = new RegExp(CIRCLE_DB_TRIM_PATTERN, "g");
  for (const sample of [" a", "a\n", "　a", "a ", "﻿a", " a "]) {
    assertEquals(sample.replace(trim, ""), sample.trim(), `樣式跟 JS trim 一致：${JSON.stringify(sample)}`);
  }
});

Deno.test("M2 鎖死她的 AI 回覆只在她自己貼文的分支（U4），CHECK 與函式兩道", () => {
  assert(
    flat.includes("AND pg_catalog.starts_with(post_key, 'g:' || author_id || ':'))"),
    "CHECK：author_kind = her 時 post_key 要是她自己的 g: 貼文",
  );
  assert(
    functionBody("insert_practice_circle_user_reply")
      .includes("NOT pg_catalog.starts_with(p_post_key, 'g:' || p_ai_author_id || ':')"),
    "insert 先擋，給清楚的錯誤",
  );
});

Deno.test("M2 把表欄位轉成 UUID 時一定包在 CASE 裡：JOIN 的 ON 或子查詢誰先算不保證（#146 主審 P2）", () => {
  // 裸的 `= pg_catalog.substr(別名.欄位, 3)::UUID` 會在 Hash Join 或換索引時對每一列都轉型，
  // 貼文與留言的鍵不是 UUID 就整支報錯。plpgsql 變數（v_、p_ 開頭）只算一次，不在此限。
  const bare = [...flat.matchAll(/= pg_catalog\.substr\(([a-z_]+)\.[a-z_]+, 3\)::UUID/g)]
    .filter((match) => !/^(v|p)_/.test(match[1]));
  assertEquals(bare.map((match) => match[0]), [], "表欄位的轉型要寫成 CASE WHEN … THEN …::UUID END");
  const interactions = withoutComments(functionBody("list_practice_circle_interactions")).replace(/\s+/g, " ");
  assert(
    interactions.includes(
      "n.id = CASE WHEN l.target_kind = 'reply' THEN pg_catalog.substr(l.target_key, 3)::UUID END",
    ),
    "互動清單只把分支節點的讚轉型",
  );
  const footprint = withoutComments(functionBody("list_practice_circle_footprint")).replace(/\s+/g, " ");
  assert(
    footprint.includes(
      "n.id = CASE WHEN pg_catalog.starts_with(u.parent_ref, 'u:') THEN pg_catalog.substr(u.parent_ref, 3)::UUID END",
    ),
    "足跡只把回分支節點的回覆轉型",
  );
});

Deno.test("M2 的未讀不會被越過：commit 用實際寫入的時刻，已讀時刻最多記到現在而且 NULL 不記（#146 主審 P2）", () => {
  const commit = withoutComments(functionBody("commit_practice_circle_ai_reply")).replace(/\s+/g, " ");
  assert(
    commit.includes("ELSE GREATEST(r.visible_at, pg_catalog.clock_timestamp())"),
    "commit 的 visible_at 用 clock_timestamp()，不用交易開始的 now()",
  );
  const seen = withoutComments(functionBody("mark_practice_circle_seen")).replace(/\s+/g, " ");
  // 整段 VALUES 逐字比：已讀時刻只經過這個 CASE 才寫進表（LEAST 會略過 NULL，所以 NULL 要先判）。
  assert(
    seen.includes(
      "VALUES ( p_user_id, CASE WHEN p_activity_seen_at IS NULL THEN NULL ELSE LEAST(p_activity_seen_at, v_now) END, " +
        "CASE WHEN p_intro_seen THEN v_now ELSE NULL END, v_now )",
    ),
    "已讀時刻最多記到現在，沒帶就不記",
  );
});

Deno.test("M2 的 reserve 認領到時回生成要用的欄位，insert 的時間窗在判重之後（#146 主審 P3）", () => {
  const reserve = functionBody("reserve_practice_circle_ai_reply");
  const returns = reserve.slice(reserve.indexOf("RETURNS TABLE("), reserve.indexOf("LANGUAGE plpgsql"));
  for (const column of ["post_key TEXT", "parent_ref TEXT", "author_kind TEXT", "author_id TEXT", "depth SMALLINT"]) {
    assert(returns.replace(/\s+/g, " ").includes(column), `reserve 回 ${column}`);
  }
  const claimedAt = reserve.indexOf("claimed := TRUE;");
  for (const field of ["post_key", "parent_ref", "author_kind", "author_id", "depth"]) {
    const assigned = reserve.indexOf(`${field} := v_row.${field};`);
    assert(assigned > claimedAt, `${field} 只在認領到的分支給`);
    assertEquals(reserve.indexOf(`${field} := v_row.${field};`, assigned + 1), -1, `${field} 只給一次`);
  }

  const insert = functionBody("insert_practice_circle_user_reply");
  const duplicate = insert.indexOf("outcome := 'duplicate';");
  const window = insert.indexOf("p_ai_visible_at < v_now - pg_catalog.make_interval(mins =>");
  assert(duplicate > 0 && window > duplicate, "時間窗在判重之後：隔很久重送也拿得回原本的結果");
  const quota = insert.indexOf("IF v_count >= p_daily_quota THEN");
  assert(window < quota, "新的回覆照樣先驗時間窗，才看額度與寫入");
});

Deno.test("M2 的讀取只回自己的列，AI 只回 ready 而且到了顯示時刻的（U9）", () => {
  for (
    const name of [
      "list_practice_circle_branch",
      "list_practice_circle_pending_ai_replies",
      "list_practice_circle_activity",
      "get_practice_circle_user_state",
      "list_practice_circle_interactions",
    ]
  ) {
    assert(functionBody(name).includes("r.user_id = p_user_id"), `${name} 只讀這位使用者的列`);
  }
  assert(
    functionBody("list_practice_circle_likes").includes("l.user_id = p_user_id"),
    "likedByMe 只讀這位使用者的讚",
  );
  const branch = functionBody("list_practice_circle_branch");
  assert(
    branch.includes("r.author_kind = 'user'") &&
      branch.includes("r.status = 'ready' AND r.visible_at <= pg_catalog.now()"),
    "分支：自己的回覆全部，AI 只回 ready 而且看得到的",
  );
  const activity = functionBody("list_practice_circle_activity");
  assert(
    activity.includes("r.status = 'ready'") && activity.includes("r.visible_at <= pg_catalog.now()"),
    "活動頁只回看得到的 AI 回應",
  );
  const footprint = functionBody("list_practice_circle_footprint");
  assert(footprint.includes("a.visible_at <= v_now"), "足跡裡她的回應要到顯示時刻才算");
  assert(
    footprint.includes("u.user_id = p_user_id") && footprint.includes("l.user_id = p_user_id"),
    "足跡只讀這位使用者的回覆與按讚",
  );
});
