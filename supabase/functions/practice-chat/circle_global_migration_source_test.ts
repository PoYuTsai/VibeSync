// 生活圈 M1（全域表與 RPC）migration 的原始碼契約測試。
//
// PGlite 測試（circle_global_migration_postgres_test.ts）證明「行為對」；這一支證明
// 「權限樣板、隱私牆、常數沒有漏寫或漂移」，而且不必下載 npm 套件，跟其他 Edge 契約
// 測試一起跑。範式沿用 practice_chat_daily_cost_migration_source_test.ts 與
// moments_constants_test.ts 的雙向比對：
//   SQL → TS：從 migration 剖出每一個上限，逐一等於 circle_db_contract.ts 的常數。
//   TS → SQL：常數檔裡每一個數字都有對應的 SQL 檢查；名冊、領域、形式、語氣、類型、
//             爆文、她的角色 id 都要通過 migration 的格式限制。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import * as contract from "./circle_db_contract.ts";
import {
  CIRCLE_COMMENT_AUTHOR_KINDS,
  CIRCLE_DAILY_LEDGER_CAPS,
  CIRCLE_MAX_ATTEMPTS,
  CIRCLE_POST_BODY_DB_MAX_CHARS,
} from "./circle_db_contract.ts";
import {
  CIRCLE_CITY_POSTS_PER_DAY,
  CIRCLE_DAY_PARTS,
  CIRCLE_PASSERBY_POSTS_PER_DAY,
} from "./circle_schedule.ts";
import {
  CIRCLE_DOMAINS,
  CIRCLE_FORMATS,
  CIRCLE_POST_TYPES,
  CIRCLE_TONE_NAMES,
} from "./circle_content_types.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";
import { CIRCLE_VIRAL_POSTS } from "./circle_viral_posts.ts";
import { CIRCLE_STORIES } from "./circle_world.ts";
import {
  addDaysToIsoDate,
  CIRCLE_CALENDAR_YEARS,
  circleEventsOn,
} from "./circle_calendar.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import { MOMENT_IMAGES } from "./moments_image_catalog.ts";

const migration = await Deno.readTextFile(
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
  "practice_circle_posts",
  "practice_circle_threads",
  "practice_circle_daily_ledger",
  "practice_circle_daily_cost",
] as const;

/** 每支 RPC 與它的參數型別簽章（ACL 區塊要逐字對上）。 */
const FUNCTIONS: Readonly<Record<string, string>> = {
  reserve_practice_circle_post:
    "TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER",
  commit_practice_circle_post:
    "TEXT, DATE, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT",
  release_practice_circle_post: "TEXT, DATE, INTEGER, TEXT, INTEGER",
  publish_practice_circle_viral_post:
    "TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT",
  list_practice_circle_posts:
    "DATE, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER",
  reserve_practice_circle_thread:
    "TEXT, INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER",
  commit_practice_circle_thread: "TEXT, INTEGER, TEXT, JSONB, TEXT, TEXT",
  release_practice_circle_thread: "TEXT, INTEGER, TEXT, INTEGER",
  list_practice_circle_threads: "TEXT[]",
  list_practice_circle_post_states: "DATE, DATE, INTEGER, INTEGER",
  list_practice_circle_thread_states: "TEXT[], INTEGER, INTEGER",
  claim_practice_circle_review: "INTEGER",
  add_practice_circle_cost: "DATE, NUMERIC",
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

/** 取出 CHECK 裡的正規表示式（JS 與 PG 的寫法在這些簡單樣式上語意相同）。 */
function checkRegex(pattern: RegExp, label: string): RegExp {
  const match = flat.match(pattern);
  assert(match, `migration 內找不到 ${label}`);
  return new RegExp(match[1]);
}

function quotedList(pattern: RegExp, label: string): string[] {
  const match = flat.match(pattern);
  assert(match, `migration 內找不到 ${label}`);
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
}

// ---------------------------------------------------------------------------
// 權限、隱私牆、純加法
// ---------------------------------------------------------------------------

Deno.test("四張全域表都開 RLS、沒有 policy，anon／authenticated 拿不到表權限", () => {
  for (const table of TABLES) {
    assert(
      executable.includes(`CREATE TABLE IF NOT EXISTS public.${table} (`),
      `migration 必須建立 ${table}`,
    );
    assert(
      executable.includes(
        `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`,
      ),
      `${table} 必須開 RLS`,
    );
    assert(
      executable.includes(
        `REVOKE ALL ON TABLE public.${table} FROM anon, authenticated;`,
      ),
      `${table} 必須收回 anon／authenticated 的表權限`,
    );
  }
  assert(
    !executable.includes("CREATE POLICY"),
    "無 policy 才等於預設拒絕；加 policy 會讓 client 直接讀到全域資料",
  );
  // Edge 讀今天的花費走直接 select，只給這一張表 SELECT，而且只給 service_role。
  assertEquals(
    [...executable.matchAll(/GRANT SELECT ON TABLE ([a-z_.]+) TO ([a-z_]+);/g)]
      .map((match) => `${match[1]}→${match[2]}`),
    ["public.practice_circle_daily_cost→service_role"],
  );
});

Deno.test("全域表與 RPC 沒有任何使用者欄位或概念（規格 12.3 的牆）", () => {
  for (
    const forbidden of [
      "user_id",
      "auth.users",
      "email",
      "session_id",
      "nickname",
      "turns",
      "memory",
      "replies",
      "likes",
    ]
  ) {
    assert(
      !new RegExp(`\\b${forbidden.replace(".", "\\.")}\\b`).test(executable),
      `M1 不得出現使用者關聯欄位或概念：${forbidden}`,
    );
  }
});

Deno.test("每支 RPC 先用 INVOKER 建立、search_path 只留 pg_catalog 與排在最後的 pg_temp、now() 全限定，檔尾才切成 DEFINER", () => {
  const created = [
    ...executable.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)\(/g),
  ].map((match) => match[1]);
  assertEquals(created.sort(), Object.keys(FUNCTIONS).sort());

  for (const [name, signature] of Object.entries(FUNCTIONS)) {
    const body = functionBody(name);
    assert(
      body.includes("SECURITY INVOKER"),
      `${name}：建立當下不得先暴露 SECURITY DEFINER 給預設的 PUBLIC EXECUTE`,
    );
    assert(!body.includes("SECURITY DEFINER"), `${name}：DEFINER 只能在檔尾切`);
    assert(
      body.includes("SET search_path = pg_catalog, pg_temp"),
      `${name}：search_path 只留 pg_catalog，pg_temp 明寫在最後`,
    );
    assert(
      !/\bnow\(\)/.test(body.replace(/pg_catalog\.now\(\)/g, "")),
      `${name}：now() 必須寫成 pg_catalog.now()`,
    );
    for (
      const statement of [
        `REVOKE ALL ON FUNCTION public.${name}( ${signature} ) FROM PUBLIC;`,
        `REVOKE ALL ON FUNCTION public.${name}( ${signature} ) FROM anon, authenticated;`,
        `GRANT EXECUTE ON FUNCTION public.${name}( ${signature} ) TO service_role;`,
        `ALTER FUNCTION public.${name}( ${signature} ) SECURITY DEFINER;`,
      ]
    ) {
      const compact = statement.replace("( ", "(").replace(" )", ")");
      assert(
        flat.includes(statement) || flat.includes(compact),
        `migration 缺少：${compact}`,
      );
    }
  }
  assertEquals(
    [...executable.matchAll(/\) SECURITY DEFINER;/g)].length,
    Object.keys(FUNCTIONS).length,
    "每支 RPC 都要、也只能在檔尾切一次 DEFINER",
  );
  assert(
    !executable.includes("SET search_path = public"),
    "definer 函式不得把 public 留在 search_path",
  );
  assert(
    !executable.includes("SET search_path = ''"),
    "search_path 空字串時 pg_temp 會被排在最前面，暫存型別可以劫持 TEXT 這類型別名稱",
  );
});

Deno.test("帳本只在認領的 RPC 裡寫，日期由 DB 用台北時間算（I2、I3）", () => {
  const writers = Object.keys(FUNCTIONS).filter((name) =>
    functionBody(name).includes("public.practice_circle_daily_ledger")
  );
  assertEquals(writers.sort(), [
    "claim_practice_circle_review",
    "reserve_practice_circle_post",
    "reserve_practice_circle_thread",
  ]);
  for (const name of writers) {
    assert(
      functionBody(name).includes(
        "v_ledger_date := (pg_catalog.now() AT TIME ZONE 'Asia/Taipei')::DATE;",
      ),
      `${name}：帳本日期要用認領當下的台北日`,
    );
  }
  assert(
    !/\bp_ledger_date\b/.test(executable),
    "帳本日期不得由 Edge 傳入，否則傳錯日期就能繞過上限",
  );
  // 認領成功的兩條路（首次 INSERT、接手）各加一次；審稿只有一條路。
  for (
    const name of [
      "reserve_practice_circle_post",
      "reserve_practice_circle_thread",
    ]
  ) {
    assertEquals(
      [...functionBody(name).matchAll(/SET claimed = l\.claimed \+ 1/g)].length,
      2,
      `${name}：只有首次認領與接手會加帳本`,
    );
  }
});

Deno.test("帳本列先 FOR UPDATE 鎖住再判斷上限（PGlite 單連線驗不了併發，這裡守寫法）", () => {
  for (
    const [name, kind] of [
      ["reserve_practice_circle_post", "post"],
      ["reserve_practice_circle_thread", "thread"],
    ] as const
  ) {
    const body = functionBody(name).replace(/\s+/g, " ");
    const lock =
      `SELECT l.claimed INTO v_used FROM public.practice_circle_daily_ledger AS l WHERE l.ledger_date = v_ledger_date AND l.kind = '${kind}' FOR UPDATE;`;
    const lockAt = body.indexOf(lock);
    assert(lockAt >= 0, `${name}：帳本列要 FOR UPDATE`);
    assert(
      lockAt < body.indexOf("IF v_used >= p_daily_cap THEN"),
      `${name}：先鎖帳本，才判斷上限`,
    );
  }
  // 審稿的 claim 是單一 UPDATE 帶上限條件，列鎖本身就保證不超過。
  assert(
    functionBody("claim_practice_circle_review").replace(/\s+/g, " ").includes(
      "AND l.kind = 'review' AND l.claimed < p_daily_cap RETURNING l.claimed INTO v_count;",
    ),
  );
});

Deno.test("release 不刪列、不寫內容、不退 attempts（no-canned 與成本計數）", () => {
  for (
    const name of [
      "release_practice_circle_post",
      "release_practice_circle_thread",
    ]
  ) {
    const body = functionBody(name);
    assert(!body.includes("DELETE"), `${name} 不得刪列`);
    assert(!/\bbody\s*=/.test(body), `${name} 不得寫內文`);
    assert(!/\bcomments\s*=/.test(body), `${name} 不得寫留言`);
    assert(!/\battempts\s*=/.test(body), `${name} 不得改 attempts`);
  }
});

Deno.test("爆文只能經 publish 寫入，每則全站一列（I7）", () => {
  assert(
    functionBody("reserve_practice_circle_post").includes(
      "IF p_post_type_id LIKE 'V%' THEN",
    ),
    "一般 reserve 必須拒絕爆文 id",
  );
  assert(
    flat.includes(
      "CREATE UNIQUE INDEX IF NOT EXISTS practice_circle_posts_viral_once_idx ON public.practice_circle_posts (post_type_id) WHERE post_type_id LIKE 'V%';",
    ),
  );
  const publish = functionBody("publish_practice_circle_viral_post");
  assert(
    publish.replace(/\s+/g, " ").includes(
      `'${contract.CIRCLE_VIRAL_FORMAT}', '${contract.CIRCLE_VIRAL_TONE}', p_risk_tier, NULL, NULL, '${contract.CIRCLE_VIRAL_REVIEW_STATUS}', 'ready', 0,`,
    ),
    "爆文直接 ready、format 與 tone 是 viral、審稿是 curated、attempts 是 0",
  );
  assert(
    publish.includes(`'${contract.CIRCLE_VIRAL_MODEL}', pg_catalog.now()`),
  );
  assert(publish.includes("ON CONFLICT DO NOTHING"));
  assert(
    !publish.includes("practice_circle_daily_ledger"),
    "爆文不呼叫模型，不扣帳本",
  );
});

Deno.test("留言作者種類跟 TS 一致，她只能出現在自己的貼文串", () => {
  const body = functionBody("commit_practice_circle_thread");
  const kinds = [...body.matchAll(/v_kind = '([a-z]+)'/g)].map((match) =>
    match[1]
  );
  assertEquals(kinds.sort(), [...CIRCLE_COMMENT_AUTHOR_KINDS].sort());
  assert(
    body.includes(
      "IF v_her_id IS NULL OR v_author IS DISTINCT FROM v_her_id THEN",
    ),
  );
});

Deno.test("純加法：沒有 DROP、DELETE、TRUNCATE", () => {
  for (const destructive of ["DROP ", "DELETE FROM", "TRUNCATE"]) {
    assert(
      !executable.includes(destructive),
      `純加法 migration 不得含 ${destructive.trim()}`,
    );
  }
});

Deno.test("migration 結尾要求 PostgREST 重載 schema cache", () => {
  assert(executable.trim().endsWith("NOTIFY pgrst, 'reload schema';"));
});

// ---------------------------------------------------------------------------
// 常數：SQL ↔ circle_db_contract.ts
// ---------------------------------------------------------------------------

const NUMERIC_CHECKS: Readonly<Record<string, (value: number) => void>> = {
  CIRCLE_MAX_ATTEMPTS: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /CHECK \(attempts BETWEEN 0 AND (\d+)\)/g,
        "attempts CHECK",
        2,
      ),
      value,
    );
    assertEquals(
      soleNumber(
        executable,
        /p_max_attempts\s+INTEGER DEFAULT (\d+)/g,
        "p_max_attempts 預設",
        4,
      ),
      value,
    );
    assertEquals(
      soleNumber(
        executable,
        /p_max_attempts > (\d+) THEN/g,
        "p_max_attempts 上界",
        4,
      ),
      value,
    );
  },
  CIRCLE_SLOT_COUNT: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /CHECK \(slot BETWEEN 0 AND (\d+)\)/g,
        "slot CHECK",
      ) + 1,
      value,
    );
    assertEquals(
      soleNumber(executable, /p_slot > (\d+) THEN/g, "p_slot 上界", 4) + 1,
      value,
    );
  },
  CIRCLE_POST_BODY_DB_MAX_CHARS: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /char_length\(body\) BETWEEN 1 AND (\d+)\)/g,
        "body CHECK",
      ),
      value,
    );
    for (
      const name of [
        "commit_practice_circle_post",
        "publish_practice_circle_viral_post",
      ]
    ) {
      assertEquals(
        soleNumber(
          functionBody(name),
          /char_length\(v_body\) > (\d+) THEN/g,
          `${name} 內文上限`,
        ),
        value,
      );
    }
  },
  CIRCLE_THREAD_MAX_COMMENTS_PER_WAVE: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /jsonb_array_length\(comments\) <= (\d+)/g,
        "comments CHECK",
      ),
      value,
    );
    assertEquals(
      soleNumber(
        executable,
        /jsonb_array_length\(p_comments\) > (\d+) THEN/g,
        "p_comments 上限",
      ),
      value,
    );
  },
  CIRCLE_COMMENT_BODY_DB_MAX_CHARS: (value) => {
    assertEquals(
      soleNumber(
        functionBody("commit_practice_circle_thread"),
        /char_length\(v_body\) > (\d+) THEN/g,
        "留言內文上限",
      ),
      value,
    );
  },
  CIRCLE_COMMENT_OFFSET_MAX_MINUTES: (value) => {
    assertEquals(
      soleNumber(executable, /v_offset > (\d+) THEN/g, "offset_min 上限"),
      value,
    );
  },
  CIRCLE_COMMENT_NUMBER_MAX: (value) => {
    assertEquals(
      soleNumber(executable, /v_n > (\d+) OR/g, "留言編號上限"),
      value,
    );
  },
  CIRCLE_THREAD_MAX_HEAT: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /CHECK \(heat BETWEEN 0 AND (\d+)\)/g,
        "heat CHECK",
      ),
      value,
    );
    assertEquals(
      soleNumber(
        executable,
        /p_heat < 0 OR p_heat > (\d+) THEN/g,
        "p_heat 上界",
      ),
      value,
    );
  },
  CIRCLE_HER_THREAD_MAX_HEAT: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /heat <= (\d+) AND wave <= \d+/g,
        "她的串熱度 CHECK",
      ),
      value,
    );
    assertEquals(
      soleNumber(
        executable,
        /p_heat > (\d+) OR p_wave > \d+/g,
        "她的串熱度上界",
      ),
      value,
    );
  },
  CIRCLE_THREAD_MAX_WAVE: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /CHECK \(wave BETWEEN 0 AND (\d+)\)/g,
        "wave CHECK",
      ),
      value,
    );
    assertEquals(
      soleNumber(
        executable,
        /p_wave < 0 OR p_wave > (\d+) THEN/g,
        "p_wave 上界",
        3,
      ),
      value,
    );
  },
  CIRCLE_HER_THREAD_MAX_WAVE: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /heat <= \d+ AND wave <= (\d+)/g,
        "她的串波數 CHECK",
      ),
      value,
    );
    assertEquals(
      soleNumber(
        executable,
        /p_heat > \d+ OR p_wave > (\d+)/g,
        "她的串波數上界",
      ),
      value,
    );
  },
  CIRCLE_LIST_POSTS_MAX_LIMIT: (value) => {
    assertEquals(
      soleNumber(executable, /p_limit > (\d+) THEN/g, "p_limit 上界"),
      value,
    );
  },
  CIRCLE_LIST_THREADS_MAX_KEYS: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /cardinality\(p_post_keys\) > (\d+) THEN/g,
        "p_post_keys 上界",
        2,
      ),
      value,
    );
  },
  CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /p_lease_seconds\s+INTEGER DEFAULT (\d+)/g,
        "租約預設",
        2,
      ),
      value,
    );
  },
  CIRCLE_RESERVE_LEASE_MAX_SECONDS: (value) => {
    assertEquals(
      soleNumber(executable, /p_lease_seconds > (\d+) THEN/g, "租約上界", 4),
      value,
    );
  },
  CIRCLE_STATE_LIST_MAX_DAY_SPAN: (value) => {
    assertEquals(
      soleNumber(
        executable,
        /p_until - p_since > (\d+) THEN/g,
        "狀態查詢的天數範圍",
      ),
      value,
    );
  },
};

Deno.test("TS → SQL：常數檔裡每一個數字都有對應的 SQL 檢查", () => {
  const numericExports = Object.entries(contract)
    .filter(([, value]) => typeof value === "number")
    .map(([name]) => name)
    .sort();
  assertEquals(numericExports, Object.keys(NUMERIC_CHECKS).sort());
});

for (const [name, check] of Object.entries(NUMERIC_CHECKS)) {
  Deno.test(`SQL → TS：${name}`, () => {
    check((contract as Record<string, unknown>)[name] as number);
  });
}

Deno.test("帳本硬上限：CHECK 與三支 RPC 的 p_daily_cap 上界都等於 TS 常數", () => {
  assertEquals(
    CIRCLE_DAILY_LEDGER_CAPS.post,
    (CIRCLE_PASSERBY_POSTS_PER_DAY + CIRCLE_CITY_POSTS_PER_DAY) *
      CIRCLE_MAX_ATTEMPTS,
  );
  for (const kind of ["post", "thread", "review"] as const) {
    assertEquals(
      soleNumber(
        executable,
        new RegExp(`WHEN '${kind}' THEN (\\d+)`, "g"),
        `帳本 CHECK ${kind}`,
      ),
      CIRCLE_DAILY_LEDGER_CAPS[kind],
    );
  }
  const rpcs = {
    post: "reserve_practice_circle_post",
    thread: "reserve_practice_circle_thread",
    review: "claim_practice_circle_review",
  } as const;
  for (const [kind, name] of Object.entries(rpcs)) {
    assertEquals(
      soleNumber(
        functionBody(name),
        /p_daily_cap > (\d+) THEN/g,
        `${name} 的 p_daily_cap 上界`,
      ),
      CIRCLE_DAILY_LEDGER_CAPS[kind as keyof typeof rpcs],
    );
  }
  assertEquals(
    quotedList(/CHECK \(kind IN \(([^)]*)\)\)/, "帳本 kind CHECK").sort(),
    Object.keys(CIRCLE_DAILY_LEDGER_CAPS).sort(),
  );
});

// ---------------------------------------------------------------------------
// 列舉與 id 格式：SQL ↔ PR-2 的資料
// ---------------------------------------------------------------------------

Deno.test("時段、語氣、風險分級的清單跟 TS 一模一樣", () => {
  assertEquals(
    quotedList(/CHECK \(day_part IN \(([^)]*)\)\)/, "day_part CHECK"),
    [...CIRCLE_DAY_PARTS],
  );
  assertEquals(
    quotedList(/CHECK \(tone IN \(([^)]*)\)\)/, "tone CHECK").sort(),
    [...Object.keys(CIRCLE_TONE_NAMES), contract.CIRCLE_VIRAL_TONE].sort(),
  );
  const tiers = quotedList(
    /CHECK \(risk_tier IN \(([^)]*)\)\)/,
    "risk_tier CHECK",
  );
  assertEquals(
    [...new Set(CIRCLE_DOMAINS.map((domain) => domain.tier))].sort(),
    tiers.sort(),
  );
});

Deno.test("領域與形式代碼：SQL 的樣式剛好接受 TS 的那幾個", () => {
  const topic = checkRegex(
    /CHECK \(topic_tag ~ '([^']+)'\)/,
    "topic_tag CHECK",
  );
  const format = checkRegex(/CHECK \(format ~ '([^']+)'\)/, "format CHECK");
  const domains = new Set<string>(CIRCLE_DOMAINS.map((domain) => domain.code));
  const formats = new Set<string>(CIRCLE_FORMATS.map((item) => item.code));
  formats.add(contract.CIRCLE_VIRAL_FORMAT);
  for (let i = 0; i <= 99; i++) {
    const two = String(i).padStart(2, "0");
    assertEquals(topic.test(`D${two}`), domains.has(`D${two}`), `D${two}`);
    assertEquals(format.test(`F${two}`), formats.has(`F${two}`), `F${two}`);
  }
  assert(format.test(contract.CIRCLE_VIRAL_FORMAT));
});

Deno.test("作者、類型、爆文、劇情、事件、圖片、貼文鍵：TS 的每一個 id 都通過 SQL 格式", () => {
  const author = checkRegex(
    /CHECK \(author_id ~ '([^']+)'\)/,
    "author_id CHECK",
  );
  for (
    const id of [
      ...CIRCLE_PASSERSBY.map((p) => p.id),
      ...CIRCLE_CITY_ACCOUNTS.map((c) => c.id),
    ]
  ) {
    assert(author.test(id), `作者 ${id}`);
  }
  for (
    const bad of ["pb_1000", "pb_01", "city_", "practice_girl_001", "PB_001"]
  ) {
    assert(!author.test(bad), `不該接受作者 ${bad}`);
  }

  const postType = checkRegex(
    /CHECK \(post_type_id ~ '([^']+)'\)/,
    "post_type_id CHECK",
  );
  for (const type of CIRCLE_POST_TYPES) {
    assert(postType.test(type.id), `類型 ${type.id}`);
  }
  for (const viral of CIRCLE_VIRAL_POSTS) {
    assert(postType.test(viral.id), `爆文 ${viral.id}`);
  }
  for (const bad of ["C1000", "V100", "X001", "c001"]) {
    assert(!postType.test(bad), `不該接受類型 ${bad}`);
  }

  const story = checkRegex(/story_id ~ '([^']+)'/, "story_id CHECK");
  for (const item of CIRCLE_STORIES) {
    assert(story.test(item.id), `劇情 ${item.id}`);
  }

  const event = checkRegex(/event_id ~ '([^']+)'/, "event_id CHECK");
  const eventIds = new Set<string>();
  for (const year of CIRCLE_CALENDAR_YEARS) {
    for (
      let date = `${year}-01-01`;
      date.startsWith(String(year));
      date = addDaysToIsoDate(date, 1)
    ) {
      for (const item of circleEventsOn(date)) eventIds.add(item.id);
    }
  }
  assert(eventIds.size >= 10, `只收集到 ${eventIds.size} 個事件`);
  for (const id of eventIds) assert(event.test(id), `事件 ${id}`);

  const image = checkRegex(
    /CHECK \(image_id IS NULL OR image_id ~ '([^']+)'\)/,
    "image_id CHECK",
  );
  for (let i = 1; i <= 100; i++) {
    assert(image.test(`stock_${String(i).padStart(3, "0")}`));
  }
  for (const item of MOMENT_IMAGES) {
    assert(image.test(item.id), `舊圖庫 ${item.id}`);
  }
  for (const viral of CIRCLE_VIRAL_POSTS) {
    assert(image.test(viral.imageId), `爆文梗圖 ${viral.imageId}`);
    // 梗圖只配它自己那一則：viral_07 ↔ V07（practice_circle_posts_viral_image_own_post）。
    assertEquals(viral.imageId.slice(6), viral.id.slice(1), viral.id);
    assert(
      [...viral.text.trim()].length <= CIRCLE_POST_BODY_DB_MAX_CHARS,
      `爆文 ${viral.id} 超過 DB 內文上限`,
    );
  }

  const postKey = checkRegex(
    /CHECK \(post_key ~ '([^']+)'\)/,
    "post_key CHECK",
  );
  for (const profile of GIRL_PROFILES) {
    assert(
      postKey.test(`g:${profile.profileId}:2026-11-30:1`),
      `她的貼文鍵 ${profile.profileId}`,
    );
  }
  for (
    const id of [
      ...CIRCLE_PASSERSBY.map((p) => p.id),
      ...CIRCLE_CITY_ACCOUNTS.map((c) => c.id),
    ]
  ) {
    assert(postKey.test(`c:${id}:2026-11-30:0`), `生活圈貼文鍵 ${id}`);
  }
  for (
    const bad of [
      "c:pb_001:2026-11-30:2",
      "g:pb_001:2026-11-30:0",
      "x:pb_001:2026-11-30:0",
      "c:pb_001:20261130:0",
    ]
  ) {
    assert(!postKey.test(bad), `不該接受貼文鍵 ${bad}`);
  }
});

// ---------------------------------------------------------------------------
// 預審（2026-11-30）補上的守門
// ---------------------------------------------------------------------------

Deno.test("GRANT 只給 service_role：每支 RPC 一個 EXECUTE，加上花費帳本的 SELECT", () => {
  const grants = flat
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.startsWith("GRANT "))
    .map((statement) => statement.replace("( ", "(").replace(" )", ")"))
    .sort();
  assertEquals(
    grants,
    [
      ...Object.entries(FUNCTIONS).map(([name, signature]) =>
        `GRANT EXECUTE ON FUNCTION public.${name}(${signature}) TO service_role`
      ),
      "GRANT SELECT ON TABLE public.practice_circle_daily_cost TO service_role",
    ].sort(),
  );
});

Deno.test("審稿的兩條 CHECK 不怕 NULL（review_status 是 NULL 時不能放行）", () => {
  assert(
    flat.includes("OR coalesce(review_status, '') IN ('passed', 'curated'))"),
    "貼文：NULL IN (...) 是 NULL，CHECK 會放行，要先 coalesce",
  );
  assert(
    flat.includes("OR review_status IS NOT DISTINCT FROM 'passed')"),
    "留言串：NULL = 'passed' 是 NULL，CHECK 會放行",
  );
});

Deno.test("風險分級跟著領域走：CHECK 的有條件領域清單等於 TS", () => {
  assertEquals(
    quotedList(/\(topic_tag IN \(([^)]*)\)\)/, "risk_tier_by_topic CHECK"),
    [...contract.CIRCLE_CONDITIONAL_DOMAIN_CODES],
  );
  assertEquals(
    [...contract.CIRCLE_CONDITIONAL_DOMAIN_CODES].sort(),
    CIRCLE_DOMAINS.filter((domain) => domain.tier === "conditional")
      .map((domain) => domain.code)
      .sort(),
  );
});

Deno.test("去頭尾空白：四個地方都用 TS 常數那個樣式，不再用只去 ASCII 空格的 btrim", () => {
  assertEquals(
    executable.split(contract.CIRCLE_DB_TRIM_PATTERN).length - 1,
    4,
    "貼文的 ready CHECK、commit 貼文、publish 爆文、commit 留言",
  );
  assert(!/\bbtrim\(/.test(executable), "btrim 只去 ASCII 空格");
});

Deno.test("帳本列不見就報錯，不當成 0 放行", () => {
  for (
    const name of [
      "reserve_practice_circle_post",
      "reserve_practice_circle_thread",
    ]
  ) {
    assert(functionBody(name).includes("IF v_used IS NULL THEN"), name);
  }
});

Deno.test("留言串：編號跨波接續、回覆要指向存在的留言、parent_n 一定要寫", () => {
  const body = functionBody("commit_practice_circle_thread");
  assert(body.includes("AND t.wave < p_wave"), "要讀前幾波已有的編號");
  assert(body.includes("v_known := v_known || v_n::INTEGER;"));
  assert(body.includes("NOT (v_parent::INTEGER = ANY (v_known))"));
  assert(body.includes("IF NOT (v_item ? 'parent_n') THEN"));
  assertEquals(
    soleNumber(executable, /v_parent > (\d+)/g, "parent_n 上界"),
    contract.CIRCLE_COMMENT_NUMBER_MAX,
  );
});

Deno.test("接手時熱度不能改；陣列參數只收一維、用 cardinality 算總數", () => {
  const reserve = functionBody("reserve_practice_circle_thread");
  assert(reserve.includes("IF v_row.heat <> p_heat THEN"));
  assert(!/\bheat = p_heat/.test(reserve), "接手不得覆寫熱度");
  for (
    const name of [
      "list_practice_circle_threads",
      "list_practice_circle_thread_states",
    ]
  ) {
    const body = functionBody(name);
    assert(body.includes("array_ndims(p_post_keys) <> 1"), name);
    assert(!body.includes("array_length(p_post_keys"), name);
  }
});

Deno.test("貼文鍵的 slot 寫死成 [01]，所以 CIRCLE_SLOT_COUNT 必須是 2", () => {
  assertEquals(contract.CIRCLE_SLOT_COUNT, 2);
  assertEquals(
    [...executable.matchAll(/:\(\[01\]\)\$'|:\[01\]\$'/g)].length,
    3,
    "threads 的 CHECK 與兩支 RPC 的貼文鍵樣式",
  );
});
