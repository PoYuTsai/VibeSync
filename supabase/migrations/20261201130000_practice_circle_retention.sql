-- 練習室生活圈的保留期（migration M3，PR-6b，純加法）。
--
-- 設計來源：docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md
--   §5.4（保留期）、§12.1（30 天自動刪除）、§5.2 末「留給後面的 PR」的 M3 項（爆文每則全站一次），
--   M3 實作定案見同一份規格的修訂二十三。
-- TS 側常數：supabase/functions/practice-chat/circle_retention_db_contract.ts（兩邊雙向比對）。
-- 要先套 M1（20261130140000）與 M2（20261201120000），這裡只刪它們的表，不改它們的結構。
--
-- 每天一次（pg_cron，UTC 20:23＝台北 04:23），刪掉過了保留期的生活圈資料。
-- 不變式（契約測試逐條釘死）：
--   R1 生活圈貼文（practice_circle_posts）與每則貼文的全域留言串（practice_circle_threads）依貼文的
--      台北日期：比今天早超過 30 天就刪（日期是今天往前第 31 天或更早）。feed 與個人頁只看 7 天。
--      留言串的日期取自它的貼文鍵，所以她的貼文底下的串也一樣 30 天刪；她的貼文本身
--      （practice_moment_posts）不動。
--   R2 爆文（V01–V20）的貼文與留言串都不刪：「每則全站一次」靠 practice_circle_posts_viral_once_idx，
--      列刪掉之後換了上線日就會重發。全部加起來最多 20 則。
--   R3 使用者的分支（practice_circle_replies）以「一位使用者在一則貼文底下」為單位刪：最早的一列滿
--      30 天，整個分支一起刪（包括比較新的回覆與 AI 列），不會留下缺了上層的回覆。所以任何一列都
--      不會留超過 30 天。
--   R4 按讚（practice_circle_likes）滿 30 天刪；回報（practice_circle_reports）滿 180 天刪。
--   R5 不碰：使用者狀態（靜音、已讀）、全站每日帳本、每日花費帳本、她的貼文，也不碰任何其他功能的
--      表。刪帳號另外靠 M2 的 ON DELETE CASCADE。
--   R6 函式只有 service_role 能執行（pg_cron 以擁有者的身分跑）；先以 invoker 建立、最後切成
--      definer，search_path 是 pg_catalog, pg_temp（同 M1、M2）。
--   R7 沒有 pg_cron 就沒有「保留期」，正式環境缺 pg_cron 直接讓 migration 失敗（沿用
--      20260902160000_retention_cleanup_schedules.sql 的慣例）；只有 PGlite 契約測試用
--      GUC app.allow_missing_pg_cron 放行。重跑時先 unschedule 同名的 job，不會排出兩個。
--
-- 契約測試：
--   supabase/functions/practice-chat/circle_retention_migration_source_test.ts
--   supabase/functions/practice-chat/circle_retention_migration_postgres_test.ts（PGlite 真 Postgres）

-- 分支與按讚的刪除要依 created_at 掃全表；M2 的索引都以 user_id 開頭，用不上。
CREATE INDEX IF NOT EXISTS practice_circle_replies_created_idx
  ON public.practice_circle_replies (created_at);
CREATE INDEX IF NOT EXISTS practice_circle_likes_created_idx
  ON public.practice_circle_likes (created_at);

-- 回傳這一次各刪了幾列（pg_cron 的 job 紀錄看得到）。重跑是冪等的：刪過的不會再刪。
CREATE OR REPLACE FUNCTION public.purge_practice_circle_expired()
RETURNS TABLE(
  deleted_posts   INTEGER,
  deleted_threads INTEGER,
  deleted_replies INTEGER,
  deleted_likes   INTEGER,
  deleted_reports INTEGER
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_global_days CONSTANT INTEGER := 30;
  v_user_days   CONSTANT INTEGER := 30;
  v_report_days CONSTANT INTEGER := 180;
  v_now         TIMESTAMPTZ := pg_catalog.now();
  v_cutoff_date DATE;
  v_cutoff_key  TEXT;
BEGIN
  -- 貼文日期早於這一天就刪（台灣沒有日光節約時間，台北日就是 UTC+8 的日期）。
  v_cutoff_date := (v_now AT TIME ZONE 'Asia/Taipei')::DATE - v_global_days;
  v_cutoff_key := pg_catalog.to_char(v_cutoff_date, 'YYYY-MM-DD');

  -- R1、R2：留言串。日期取自貼文鍵（ISO 日期的字串順序就是日期順序）；爆文的串不刪。
  DELETE FROM public.practice_circle_threads AS t
  WHERE pg_catalog.substring(t.post_key, ':([0-9]{4}-[0-9]{2}-[0-9]{2}):[01]$') < v_cutoff_key
    AND NOT EXISTS (
      SELECT 1
      FROM public.practice_circle_posts AS p
      WHERE p.post_type_id LIKE 'V%'
        AND t.post_key = 'c:' || p.author_id || ':'
                         || pg_catalog.to_char(p.post_date, 'YYYY-MM-DD') || ':'
                         || p.slot::TEXT
    );
  GET DIAGNOSTICS deleted_threads = ROW_COUNT;

  -- R1、R2：生活圈貼文；爆文不刪。
  DELETE FROM public.practice_circle_posts AS p
  WHERE p.post_date < v_cutoff_date
    AND p.post_type_id NOT LIKE 'V%';
  GET DIAGNOSTICS deleted_posts = ROW_COUNT;

  -- R3：分支以（使用者、貼文）為單位，最早的一列滿 30 天就整個分支一起刪。
  DELETE FROM public.practice_circle_replies AS r
  USING (
    SELECT DISTINCT o.user_id, o.post_key
    FROM public.practice_circle_replies AS o
    WHERE o.created_at < v_now - pg_catalog.make_interval(days => v_user_days)
  ) AS expired
  WHERE r.user_id = expired.user_id
    AND r.post_key = expired.post_key;
  GET DIAGNOSTICS deleted_replies = ROW_COUNT;

  -- R4：按讚 30 天、回報 180 天。
  DELETE FROM public.practice_circle_likes AS l
  WHERE l.created_at < v_now - pg_catalog.make_interval(days => v_user_days);
  GET DIAGNOSTICS deleted_likes = ROW_COUNT;

  DELETE FROM public.practice_circle_reports AS rp
  WHERE rp.created_at < v_now - pg_catalog.make_interval(days => v_report_days);
  GET DIAGNOSTICS deleted_reports = ROW_COUNT;

  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_practice_circle_expired() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_practice_circle_expired() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_practice_circle_expired() TO service_role;

ALTER FUNCTION public.purge_practice_circle_expired() SECURITY DEFINER;

COMMENT ON FUNCTION public.purge_practice_circle_expired()
IS 'Daily retention for the practice circle: circle posts and global comment threads older than 30 Taipei days (viral posts and their threads are kept so each viral post stays published once), per-user branches once their oldest row is 30 days old (whole branch at once), likes after 30 days, reports after 180 days. Never touches her posts, user state or the ledgers. Returns the deleted row counts.';

-- R7：排程。沒有 pg_cron 就失敗；只有 PGlite 契約測試放行。
DO $schedule$
DECLARE
  v_job_id BIGINT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    IF current_setting('app.allow_missing_pg_cron', true) = 'pglite-contract-test' THEN
      RAISE NOTICE 'pg_cron not available; practice circle retention job skipped (test mode)';
      RETURN;
    END IF;
    RAISE EXCEPTION 'pg_cron is required to schedule practice circle retention';
  END IF;

  CREATE EXTENSION IF NOT EXISTS pg_cron;

  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'purge-practice-circle-expired'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;

  PERFORM cron.schedule(
    'purge-practice-circle-expired',
    '23 20 * * *',
    'SELECT * FROM public.purge_practice_circle_expired();'
  );
END
$schedule$;

NOTIFY pgrst, 'reload schema';
