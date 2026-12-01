// 生活圈 M3（保留期）migration 的原始碼契約測試。
//
// PGlite 測試（circle_retention_migration_postgres_test.ts）證明「刪得對」；這一支證明
// 「權限樣板、排程、刪除範圍、常數沒有漏寫或漂移」，而且不必下載 npm 套件，跟其他 Edge 契約
// 測試一起跑。範式沿用 circle_user_layer_migration_source_test.ts 的雙向比對：
//   SQL → TS：從 migration 剖出每一個天數、排程與 job 名稱，逐一等於 circle_retention_db_contract.ts。
//   TS → SQL：常數檔裡每一個常數都在 SQL 找得到。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_GLOBAL_RETENTION_DAYS,
  CIRCLE_REPORT_RETENTION_DAYS,
  CIRCLE_RETENTION_CRON,
  CIRCLE_RETENTION_JOB_NAME,
  CIRCLE_RETENTION_MARGIN_MINUTES,
  CIRCLE_USER_DATA_RETENTION_DAYS,
} from "./circle_retention_db_contract.ts";
import * as contract from "./circle_retention_db_contract.ts";

const MIGRATION_NAME = "20261201130000_practice_circle_retention.sql";
const migrationsDir = new URL("../../migrations/", import.meta.url);
const migration = await Deno.readTextFile(new URL(MIGRATION_NAME, migrationsDir));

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

const FUNCTION = "purge_practice_circle_expired";
const SIGNATURE = `public.${FUNCTION}()`;

/** 刪除函式的本體（$$ 之間）。 */
function functionBody(): string {
  const start = executable.indexOf(`CREATE OR REPLACE FUNCTION public.${FUNCTION}(`);
  assert(start >= 0, `找不到 ${FUNCTION}`);
  const open = executable.indexOf("$$", start);
  const close = executable.indexOf("$$", open + 2);
  assert(open > start && close > open, `${FUNCTION} 的本體要用 $$ 包起來`);
  return executable.slice(open + 2, close);
}

const body = functionBody();
const bodyFlat = body.replace(/\s+/g, " ");

/** 排程的 DO 區塊。 */
function scheduleBlock(): string {
  const start = executable.indexOf("DO $schedule$");
  const end = executable.indexOf("$schedule$;", start + 1);
  assert(start >= 0 && end > start, "排程要寫在 DO $schedule$ 區塊裡");
  return executable.slice(start, end);
}

const schedule = scheduleBlock();

function constantIn(name: string): number {
  const match = body.match(new RegExp(`${name}\\s+CONSTANT\\s+INTEGER\\s*:=\\s*(\\d+);`));
  assert(match, `找不到常數 ${name}`);
  return Number(match[1]);
}

function count(source: string, pattern: RegExp): number {
  return (source.match(pattern) ?? []).length;
}

/** 其他 migration 排的 pg_cron job：{ job 名稱 → 排程 }。 */
async function otherCronJobs(): Promise<Map<string, string>> {
  const jobs = new Map<string, string>();
  for await (const entry of Deno.readDir(migrationsDir)) {
    if (!entry.isFile || !entry.name.endsWith(".sql") || entry.name === MIGRATION_NAME) continue;
    const sql = withoutComments(await Deno.readTextFile(new URL(entry.name, migrationsDir)));
    for (const match of sql.matchAll(/cron\.schedule\(\s*'([^']+)',\s*'([^']+)'/g)) {
      jobs.set(match[1], match[2]);
    }
  }
  return jobs;
}

Deno.test("M3 的天數與提前量等於 TS 常數（SQL → TS），本體裡不寫死數字", () => {
  assertEquals(constantIn("v_global_days"), CIRCLE_GLOBAL_RETENTION_DAYS);
  assertEquals(constantIn("v_user_days"), CIRCLE_USER_DATA_RETENTION_DAYS);
  assertEquals(constantIn("v_report_days"), CIRCLE_REPORT_RETENTION_DAYS);
  assertEquals(constantIn("v_margin_minutes"), CIRCLE_RETENTION_MARGIN_MINUTES);
  assertEquals(count(bodyFlat, /make_interval\((days|mins) => \d+\)/g), 0, "make_interval 只收常數");
  assert(bodyFlat.includes("::DATE - v_global_days;"), "貼文的截止日用 v_global_days");
  assert(
    bodyFlat.includes(
      "v_user_cutoff := v_now - pg_catalog.make_interval(days => v_user_days) + pg_catalog.make_interval(mins => v_margin_minutes);",
    ),
    "使用者資料的截止時刻：30 天前再往後一小時",
  );
  assert(
    bodyFlat.includes(
      "v_report_cutoff := v_now - pg_catalog.make_interval(days => v_report_days) + pg_catalog.make_interval(mins => v_margin_minutes);",
    ),
    "回報的截止時刻：180 天前再往後一小時",
  );
  assertEquals(count(bodyFlat, /make_interval\(days => v_user_days\)/g), 1);
  assertEquals(count(bodyFlat, /make_interval\(days => v_report_days\)/g), 1);
  assertEquals(count(bodyFlat, /make_interval\(mins => v_margin_minutes\)/g), 2);
});

Deno.test("M3 的排程與 job 名稱等於 TS 常數；常數檔裡每一個常數都在 SQL 找得到（TS → SQL）", () => {
  const scheduled = schedule.match(
    /cron\.schedule\(\s*'([^']+)',\s*'([^']+)',\s*'SELECT \* FROM public\.purge_practice_circle_expired\(\);'\s*\)/,
  );
  assert(scheduled, "cron.schedule 要排 purge_practice_circle_expired");
  assertEquals(scheduled[1], CIRCLE_RETENTION_JOB_NAME);
  assertEquals(scheduled[2], CIRCLE_RETENTION_CRON);
  assertEquals(count(schedule, /cron\.schedule\(/g), 1, "只排一個 job");

  for (const [name, value] of Object.entries(contract)) {
    if (typeof value === "number") {
      assert(new RegExp(`CONSTANT INTEGER := ${value};`).test(flat), `${name}=${value} 在 SQL 找不到`);
    } else {
      assert(executable.includes(`'${value}'`), `${name}=${value} 在 SQL 找不到`);
    }
  }
});

Deno.test("M3 每小時跑一次，提前量剛好蓋住兩次排程的間隔；那一分鐘沒有其他 pg_cron job", async () => {
  const [minute, hour, ...rest] = CIRCLE_RETENTION_CRON.split(" ");
  assert(/^[0-5]?[0-9]$/.test(minute), "固定在某一分鐘");
  assertEquals([hour, ...rest], ["*", "*", "*", "*"], "每小時一次");
  assertEquals(CIRCLE_RETENTION_MARGIN_MINUTES, 60, "提前量等於排程間隔");
  assert(Number(minute) !== 0, "避開整點");

  const others = await otherCronJobs();
  assert(others.size > 0, "要掃得到其他 migration 的排程");
  assert(!others.has(CIRCLE_RETENTION_JOB_NAME), "job 名稱沒有跟別的 migration 撞");
  for (const [name, cron] of others) {
    assert(cron.split(" ")[0] !== minute, `${name}（${cron}）跟保留期排在同一分鐘`);
  }
});

Deno.test("M3 的排程沿用 repo 慣例：沒有 pg_cron 就失敗，只有 PGlite 測試放行；重跑先 unschedule 同名的", () => {
  assert(
    schedule.includes("IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN"),
    "先檢查 pg_cron 在不在",
  );
  assert(
    schedule.includes("current_setting('app.allow_missing_pg_cron', true) = 'pglite-contract-test'"),
    "測試放行的 GUC 跟 20260902160000 一樣",
  );
  assert(
    /RAISE EXCEPTION 'pg_cron is required[^']*';/.test(schedule),
    "正式環境缺 pg_cron 要讓 migration 失敗",
  );
  const missingCheck = schedule.indexOf("pg_available_extensions");
  const raise = schedule.indexOf("RAISE EXCEPTION");
  const create = schedule.indexOf("CREATE EXTENSION IF NOT EXISTS pg_cron;");
  const unschedule = schedule.indexOf("PERFORM cron.unschedule(v_job_id);");
  const scheduleCall = schedule.indexOf("PERFORM cron.schedule(");
  assert(
    missingCheck < raise && raise < create && create < unschedule && unschedule < scheduleCall,
    "順序：檢查 → 失敗 → 建擴充 → 拿掉同名 → 排程",
  );
  assert(
    schedule.includes(`SELECT jobid FROM cron.job WHERE jobname = '${CIRCLE_RETENTION_JOB_NAME}'`),
    "拿掉的是同名的 job",
  );
});

Deno.test("M3 的權限：只有 service_role 能執行；先以 invoker 建立、最後切成 definer；search_path 固定", () => {
  const create = flat.indexOf(`CREATE OR REPLACE FUNCTION ${SIGNATURE.slice(0, -1)}`);
  assert(create >= 0, "函式要存在");
  const header = flat.slice(create, flat.indexOf("AS $$", create));
  assert(header.includes("SECURITY INVOKER"), "先以 invoker 建立");
  assert(header.includes("SET search_path = pg_catalog, pg_temp"), "search_path 固定");
  assert(flat.includes(`REVOKE ALL ON FUNCTION ${SIGNATURE} FROM PUBLIC;`));
  assert(flat.includes(`REVOKE ALL ON FUNCTION ${SIGNATURE} FROM anon, authenticated;`));
  assert(flat.includes(`GRANT EXECUTE ON FUNCTION ${SIGNATURE} TO service_role;`));
  const grant = flat.indexOf(`GRANT EXECUTE ON FUNCTION ${SIGNATURE} TO service_role;`);
  const definer = flat.indexOf(`ALTER FUNCTION ${SIGNATURE} SECURITY DEFINER;`);
  assert(definer > grant, "權限收好之後才切成 definer");
  assertEquals(count(flat, /GRANT [A-Z ,]+ ON /g), 1, "唯一的 GRANT 是給 service_role 的 EXECUTE");
  assert(!/GRANT[^;]*\b(anon|authenticated|PUBLIC)\b/.test(flat), "不授權給 anon、authenticated、PUBLIC");
  assert(flat.includes(`COMMENT ON FUNCTION ${SIGNATURE}`), "有 COMMENT");
  assert(!/\bEXECUTE\s+(format|'|\$)/.test(bodyFlat), "沒有動態 SQL");
});

Deno.test("M3 只刪五張表，不碰她的貼文、使用者狀態與兩本帳本", () => {
  const targets = [...body.matchAll(/DELETE FROM public\.([a-z_]+)/g)].map((m) => m[1]);
  assertEquals(targets.sort(), [
    "practice_circle_likes",
    "practice_circle_posts",
    "practice_circle_replies",
    "practice_circle_reports",
    "practice_circle_threads",
  ]);
  for (const table of [
    "practice_moment_posts",
    "practice_circle_user_state",
    "practice_circle_daily_ledger",
    "practice_circle_daily_cost",
  ]) {
    assert(!executable.includes(table), `M3 不碰 ${table}`);
  }
  assert(!/\b(UPDATE|INSERT INTO|TRUNCATE|DROP|ALTER TABLE)\b/.test(body), "函式只刪，不改、不寫、不清空");
  assert(!/\b(DROP|TRUNCATE|ALTER TABLE)\b/.test(executable), "migration 不改既有的表");
});

Deno.test("M3 的爆文不刪：貼文與它的留言串都排除 V 開頭的類型", () => {
  const posts = bodyFlat.slice(bodyFlat.indexOf("DELETE FROM public.practice_circle_posts"));
  assert(
    posts.slice(0, posts.indexOf(";")).includes("p.post_type_id NOT LIKE 'V%'"),
    "刪貼文時排除爆文",
  );
  const threads = bodyFlat.slice(bodyFlat.indexOf("DELETE FROM public.practice_circle_threads"));
  const threadDelete = threads.slice(0, threads.indexOf("GET DIAGNOSTICS"));
  assert(threadDelete.includes("NOT EXISTS ("), "刪留言串時排除爆文的串");
  assert(threadDelete.includes("p.post_type_id LIKE 'V%'"), "用貼文表認出爆文");
  assert(
    threadDelete.includes(
      "t.post_key = 'c:' || p.author_id || ':' || pg_catalog.to_char(p.post_date, 'YYYY-MM-DD') || ':' || p.slot::TEXT",
    ),
    "爆文的串用貼文鍵對上",
  );
});

Deno.test("M3 的分支以（使用者、貼文）為單位整個刪；按讚與回報看自己的 created_at；有刪就寫 log", () => {
  const replies = bodyFlat.slice(bodyFlat.indexOf("DELETE FROM public.practice_circle_replies"));
  const replyDelete = replies.slice(0, replies.indexOf("GET DIAGNOSTICS"));
  assert(replyDelete.includes("SELECT DISTINCT o.user_id, o.post_key"), "先找出最早一列到期的分支");
  assert(replyDelete.includes("WHERE o.created_at < v_user_cutoff"), "分支看最早一列的 created_at");
  assert(replyDelete.includes("WHERE r.user_id = expired.user_id AND r.post_key = expired.post_key"), "整個分支一起刪");
  assert(bodyFlat.includes("WHERE l.created_at < v_user_cutoff;"), "按讚看 created_at");
  assert(bodyFlat.includes("WHERE rp.created_at < v_report_cutoff;"), "回報看 created_at");
  assert(
    /RAISE LOG 'purge_practice_circle_expired: posts=% threads=% replies=% likes=% reports=%', deleted_posts, deleted_threads, deleted_replies, deleted_likes, deleted_reports;/
      .test(bodyFlat),
    "刪了幾列寫進 Postgres 的 log",
  );
  // 刪除要用得上索引：M2 的索引都以 user_id 開頭。
  assert(flat.includes("CREATE INDEX IF NOT EXISTS practice_circle_replies_created_idx ON public.practice_circle_replies (created_at);"));
  assert(flat.includes("CREATE INDEX IF NOT EXISTS practice_circle_likes_created_idx ON public.practice_circle_likes (created_at);"));
});

Deno.test("M3 的截止日看台北日；留言串的日期取自貼文鍵", () => {
  assert(bodyFlat.includes("v_cutoff_date := (v_now AT TIME ZONE 'Asia/Taipei')::DATE - v_global_days;"));
  assert(bodyFlat.includes("v_cutoff_key := pg_catalog.to_char(v_cutoff_date, 'YYYY-MM-DD');"));
  assert(
    bodyFlat.includes(
      "WHERE pg_catalog.substring(t.post_key, ':([0-9]{4}-[0-9]{2}-[0-9]{2}):[01]$') < v_cutoff_key",
    ),
    "留言串用貼文鍵裡的日期比",
  );
  assert(bodyFlat.includes("WHERE p.post_date < v_cutoff_date"), "貼文用 post_date 比");
  assert(bodyFlat.includes("v_now TIMESTAMPTZ := pg_catalog.now();"), "整次刪除用同一個時刻");
});
