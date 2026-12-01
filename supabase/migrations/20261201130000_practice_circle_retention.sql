-- 練習室生活圈的保留期（migration M3，PR-6b，純加法）。
--
-- 設計來源：docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md
--   §5.4（保留期）、§12.1（30 天自動刪除）、§5.2 末「留給後面的 PR」的 M3 項（爆文每則全站一次），
--   M3 實作定案見同一份規格的修訂二十三。
-- TS 側常數：supabase/functions/practice-chat/circle_retention_db_contract.ts（兩邊雙向比對）。
-- 要先套 M1（20261130140000）與 M2（20261201120000），這裡只刪它們的表，不改它們的結構。
--
-- 每小時一次（pg_cron，每小時的 :53），刪掉過了保留期的生活圈資料。
-- 不變式（契約測試逐條釘死）：
--   R1 生活圈貼文（practice_circle_posts）與每則貼文的全域留言串（practice_circle_threads）依貼文的
--      台北日期：比今天早超過 30 天就刪（日期是今天往前第 31 天或更早）。feed 與個人頁只看 7 天。
--      留言串的日期取自它的貼文鍵，所以她的貼文底下的串也一樣 30 天刪；她的貼文本身
--      （practice_moment_posts）不動。
--   R2 爆文（V01–V20）的貼文與留言串都不刪：「每則全站一次」靠 practice_circle_posts_viral_once_idx，
--      列刪掉之後換了上線日就會重發。全部加起來最多 20 則。
--   R3 使用者的分支（practice_circle_replies）以「一位使用者在一則貼文底下」為單位刪：最早的一列快滿
--      30 天（差一小時以內），整個分支一起刪（包括比較新的回覆與 AI 列），不會留下缺了上層的回覆。
--   R4 按讚（practice_circle_likes）一樣快滿 30 天就刪；回報（practice_circle_reports）快滿 180 天
--      就刪。排程每小時跑，提前一小時刪，所以只要排程有在跑，使用者的資料不會留超過 30 天、
--      回報不會留超過 180 天；某一次失敗，下一小時會再刪一次。
--   R5 不碰：使用者狀態（靜音、已讀）、全站每日帳本、每日花費帳本、她的貼文，也不碰任何其他功能的
--      表。刪帳號另外靠 M2 的 ON DELETE CASCADE。
--   R6 函式只有 service_role 能執行（pg_cron 以排程者的身分跑，也就是擁有者）；先以 invoker 建立、
--      最後切成 definer，search_path 是 pg_catalog, pg_temp（同 M1、M2）。
--   R7 沒有 pg_cron 就沒有「保留期」，正式環境缺 pg_cron 直接讓 migration 失敗（沿用
--      20260902160000_retention_cleanup_schedules.sql 的慣例）；只有 PGlite 契約測試用
--      GUC app.allow_missing_pg_cron 放行。重跑時先 unschedule 同名的 job，不會排出兩個。
--
-- DB 不保證、要由 Edge 保證的：
--   · 快到期的分支不會再有寫入：PR-7 的回覆、按讚與懶補只接受 7 天內的貼文。分支最早的一列一定
--     比貼文晚，所以要過了 23 天以上才會到期，到期的分支不會跟寫入撞在一起（M2 的 insert 驗上層
--     時沒有鎖上層，commit 先鎖 AI 列再改上層，跟這裡的刪除順序相反）。
--
-- 契約測試：
--   supabase/functions/practice-chat/circle_retention_migration_source_test.ts
--   supabase/functions/practice-chat/circle_retention_migration_postgres_test.ts（PGlite 真 Postgres）

-- 分支與按讚的刪除要依 created_at 掃全表；M2 的索引都以 user_id 開頭，用不上。
CREATE INDEX IF NOT EXISTS practice_circle_replies_created_idx
  ON public.practice_circle_replies (created_at);
CREATE INDEX IF NOT EXISTS practice_circle_likes_created_idx
  ON public.practice_circle_likes (created_at);

-- 回傳這一次各刪了幾列（手動執行時看得到）；有刪到東西時也 RAISE LOG，寫進 Postgres 的 log。
-- 重跑是冪等的：刪過的不會再刪。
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
  v_global_days    CONSTANT INTEGER := 30;
  v_user_days      CONSTANT INTEGER := 30;
  v_report_days    CONSTANT INTEGER := 180;
  -- 排程每小時一次：提前這麼多分鐘刪，兩次排程之間到期的也不會留超過保留期。
  v_margin_minutes CONSTANT INTEGER := 60;
  v_now            TIMESTAMPTZ := pg_catalog.now();
  v_cutoff_date    DATE;
  v_cutoff_key     TEXT;
  v_user_cutoff    TIMESTAMPTZ;
  v_report_cutoff  TIMESTAMPTZ;
BEGIN
  -- 貼文日期早於這一天就刪（台灣沒有日光節約時間，台北日就是 UTC+8 的日期）。
  v_cutoff_date := (v_now AT TIME ZONE 'Asia/Taipei')::DATE - v_global_days;
  v_cutoff_key := pg_catalog.to_char(v_cutoff_date, 'YYYY-MM-DD');
  v_user_cutoff := v_now - pg_catalog.make_interval(days => v_user_days)
                   + pg_catalog.make_interval(mins => v_margin_minutes);
  v_report_cutoff := v_now - pg_catalog.make_interval(days => v_report_days)
                     + pg_catalog.make_interval(mins => v_margin_minutes);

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

  -- R3：分支以（使用者、貼文）為單位，最早的一列快滿 30 天就整個分支一起刪。
  DELETE FROM public.practice_circle_replies AS r
  USING (
    SELECT DISTINCT o.user_id, o.post_key
    FROM public.practice_circle_replies AS o
    WHERE o.created_at < v_user_cutoff
  ) AS expired
  WHERE r.user_id = expired.user_id
    AND r.post_key = expired.post_key;
  GET DIAGNOSTICS deleted_replies = ROW_COUNT;

  -- R4：按讚 30 天、回報 180 天（都提前一小時）。
  DELETE FROM public.practice_circle_likes AS l
  WHERE l.created_at < v_user_cutoff;
  GET DIAGNOSTICS deleted_likes = ROW_COUNT;

  DELETE FROM public.practice_circle_reports AS rp
  WHERE rp.created_at < v_report_cutoff;
  GET DIAGNOSTICS deleted_reports = ROW_COUNT;

  IF deleted_posts + deleted_threads + deleted_replies + deleted_likes + deleted_reports > 0 THEN
    RAISE LOG 'purge_practice_circle_expired: posts=% threads=% replies=% likes=% reports=%',
      deleted_posts, deleted_threads, deleted_replies, deleted_likes, deleted_reports;
  END IF;

  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_practice_circle_expired() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_practice_circle_expired() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_practice_circle_expired() TO service_role;

ALTER FUNCTION public.purge_practice_circle_expired() SECURITY DEFINER;

COMMENT ON FUNCTION public.purge_practice_circle_expired()
IS 'Hourly retention for the practice circle: circle posts and global comment threads older than 30 Taipei days (viral posts and their threads are kept so each viral post stays published once), per-user branches as a whole once their oldest row is about to turn 30 days old, likes before they turn 30 days old, reports before they turn 180 days old (one hour early, matching the hourly schedule). Never touches her posts, user state or the ledgers. Returns and logs the deleted row counts.';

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
    '53 * * * *',
    'SELECT * FROM public.purge_practice_circle_expired();'
  );
END
$schedule$;

NOTIFY pgrst, 'reload schema';
