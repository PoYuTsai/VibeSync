-- 維運每日日帳（純加法：一張新表與一支彙總函式，不改任何既有的表、函式或列）。
--
-- 為什麼要一張表：
--   每日摘要要的數字散在十幾張表裡，其中 ai_logs 只留 30 天、刪帳號會連帶刪掉那個人的
--   revenue_events。不趁當天存下總數，月底就沒辦法重算。這張表一天一列，只放彙總數字。
--
-- 只存數字。不存 Email、user id、對話內容、商品以外的任何逐筆資料。
--
-- 一天的範圍：台北時間的 00:00 到隔天 00:00。兩個例外是既有的花費帳本，各自照它原本
-- 的日界：practice_chat_daily_cost 用 UTC 日、practice_circle_daily_cost 用台北日。
--
-- 不變式（契約測試逐條釘死）：
--   S1  一個區塊算不出來（表不在、欄位不在、權限不夠）時，那個區塊是 null，名字記進
--       unavailable；其他區塊照算。呼叫端據此顯示「未取得」，不會把算不出來當成 0。
--   S2  付費人數只算：方案是付費、RevenueCat 環境是 PRODUCTION、還沒過期、不是測試帳號。
--       沙盒購買、手動設的方案、過期沒降級的各自另外計數，不混進付費人數。
--   S3  收入只算正式環境的 INITIAL_PURCHASE 與 RENEWAL；沙盒事件只計筆數。
--   S4  退款＝CANCELLATION 且 cancel_reason 是 CUSTOMER_SUPPORT；它同時也算在取消裡。
--   S5  函式只讀不寫；同一天重算，資料沒變結果就一樣（generated_at 除外）。
--   S6  表開 RLS、沒有 policy；表與函式只有 service_role 能碰，search_path 固定。

CREATE TABLE public.ops_daily_snapshots (
  day DATE PRIMARY KEY,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ
);

COMMENT ON TABLE public.ops_daily_snapshots IS
  '維運每日日帳：一天一列的彙總數字（台北日）。delivered_at＝那天的摘要已送到 Discord。';

ALTER TABLE public.ops_daily_snapshots ENABLE ROW LEVEL SECURITY;
-- 預設權限會把新表的全部權限給 anon、authenticated、service_role，所以三個都先收回，
-- 再只給 service_role 讀、新增、更新。日帳不給刪。
REVOKE ALL ON TABLE public.ops_daily_snapshots
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.ops_daily_snapshots TO service_role;

CREATE FUNCTION public.ops_build_daily_snapshot(p_day DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
  v_month_start TIMESTAMPTZ;
  v_unavailable TEXT[] := ARRAY[]::TEXT[];
  v_users JSONB;
  v_subscriptions JSONB;
  v_revenue JSONB;
  v_webhook JSONB;
  v_ai JSONB;
  v_cost JSONB;
  v_feedback JSONB;
  v_cron JSONB;
BEGIN
  IF p_day IS NULL THEN
    RAISE EXCEPTION 'p_day is required';
  END IF;

  v_start := (p_day::timestamp AT TIME ZONE 'Asia/Taipei');
  v_end := ((p_day + 1)::timestamp AT TIME ZONE 'Asia/Taipei');
  v_month_start :=
    (date_trunc('month', p_day::timestamp) AT TIME ZONE 'Asia/Taipei');

  -- 用戶：總數、當天新註冊、當天有動作的人數、測試帳號數。
  BEGIN
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM public.users WHERE created_at < v_end),
      'new', (
        SELECT count(*) FROM public.users
        WHERE created_at >= v_start AND created_at < v_end
      ),
      'active', (
        SELECT count(*) FROM (
          SELECT user_id FROM public.ai_logs
          WHERE created_at >= v_start AND created_at < v_end
            AND user_id IS NOT NULL
          UNION
          SELECT user_id FROM public.practice_chat_sessions
          WHERE updated_at >= v_start AND updated_at < v_end
          UNION
          SELECT user_id FROM public.funnel_events
          WHERE created_at >= v_start AND created_at < v_end
            AND user_id IS NOT NULL
        ) AS active_users
      ),
      'test_accounts', (SELECT count(DISTINCT user_id) FROM public.test_users)
    ) INTO v_users;
  EXCEPTION WHEN OTHERS THEN
    v_users := NULL;
    v_unavailable := array_append(v_unavailable, 'users'::text);
  END;

  -- 訂閱：真正的付費人數，以及三種「看起來像付費但不是」的帳號。
  BEGIN
    SELECT jsonb_build_object(
      'paid_production', count(*) FILTER (
        WHERE s.tier IN ('starter', 'essential')
          AND s.revenuecat_environment = 'PRODUCTION'
          AND s.expires_at IS NOT NULL AND s.expires_at >= v_end
          AND t.user_id IS NULL
      ),
      'paid_production_starter', count(*) FILTER (
        WHERE s.tier = 'starter'
          AND s.revenuecat_environment = 'PRODUCTION'
          AND s.expires_at IS NOT NULL AND s.expires_at >= v_end
          AND t.user_id IS NULL
      ),
      'paid_production_essential', count(*) FILTER (
        WHERE s.tier = 'essential'
          AND s.revenuecat_environment = 'PRODUCTION'
          AND s.expires_at IS NOT NULL AND s.expires_at >= v_end
          AND t.user_id IS NULL
      ),
      'cancelled_not_yet_expired', count(*) FILTER (
        WHERE s.tier IN ('starter', 'essential')
          AND s.revenuecat_environment = 'PRODUCTION'
          AND s.status = 'cancelled'
          AND s.expires_at IS NOT NULL AND s.expires_at >= v_end
          AND t.user_id IS NULL
      ),
      'paid_tier_but_expired', count(*) FILTER (
        WHERE s.tier IN ('starter', 'essential')
          AND (s.expires_at IS NULL OR s.expires_at < v_end)
      ),
      'paid_tier_not_production', count(*) FILTER (
        WHERE s.tier IN ('starter', 'essential')
          AND s.revenuecat_environment IS DISTINCT FROM 'PRODUCTION'
      ),
      'paid_tier_test_account', count(*) FILTER (
        WHERE s.tier IN ('starter', 'essential') AND t.user_id IS NOT NULL
      )
    ) INTO v_subscriptions
    FROM public.subscriptions s
    LEFT JOIN (SELECT DISTINCT user_id FROM public.test_users) t
      ON t.user_id = s.user_id;
  EXCEPTION WHEN OTHERS THEN
    v_subscriptions := NULL;
    v_unavailable := array_append(v_unavailable, 'subscriptions'::text);
  END;

  -- 收入事件：只有正式環境算錢；沙盒只計筆數。
  BEGIN
    SELECT jsonb_build_object(
      'purchases', count(*) FILTER (
        WHERE in_day AND is_production AND event_type = 'INITIAL_PURCHASE'
      ),
      'renewals', count(*) FILTER (
        WHERE in_day AND is_production AND event_type = 'RENEWAL'
      ),
      'cancellations', count(*) FILTER (
        WHERE in_day AND is_production AND event_type = 'CANCELLATION'
      ),
      'refunds', count(*) FILTER (
        WHERE in_day AND is_production AND event_type = 'CANCELLATION'
          AND cancel_reason = 'CUSTOMER_SUPPORT'
      ),
      'billing_issues', count(*) FILTER (
        WHERE in_day AND is_production AND event_type = 'BILLING_ISSUE'
      ),
      'product_changes', count(*) FILTER (
        WHERE in_day AND is_production AND event_type = 'PRODUCT_CHANGE'
      ),
      'gross_usd', coalesce(sum(price_usd) FILTER (
        WHERE in_day AND is_production
          AND event_type IN ('INITIAL_PURCHASE', 'RENEWAL')
      ), 0),
      'month_to_date_gross_usd', coalesce(sum(price_usd) FILTER (
        WHERE is_production AND event_type IN ('INITIAL_PURCHASE', 'RENEWAL')
      ), 0),
      'sandbox_events', count(*) FILTER (WHERE in_day AND NOT is_production)
    ) INTO v_revenue
    FROM (
      SELECT
        event_type,
        price_usd,
        raw_payload->>'cancel_reason' AS cancel_reason,
        coalesce(raw_payload->>'environment', '') = 'PRODUCTION' AS is_production,
        event_timestamp >= v_start AS in_day
      FROM public.revenue_events
      WHERE event_timestamp >= v_month_start AND event_timestamp < v_end
    ) AS events;
  EXCEPTION WHEN OTHERS THEN
    v_revenue := NULL;
    v_unavailable := array_append(v_unavailable, 'revenue'::text);
  END;

  -- RevenueCat webhook：當天收到幾筆、最後一筆是什麼時候。
  BEGIN
    SELECT jsonb_build_object(
      'received', count(*) FILTER (
        WHERE created_at >= v_start AND created_at < v_end
      ),
      'ignored', count(*) FILTER (
        WHERE created_at >= v_start AND created_at < v_end
          AND payload->>'ignored_reason' IS NOT NULL
      ),
      'last_received_at', max(created_at)
    ) INTO v_webhook
    FROM public.webhook_logs
    WHERE source = 'revenuecat' AND created_at < v_end;
  EXCEPTION WHEN OTHERS THEN
    v_webhook := NULL;
    v_unavailable := array_append(v_unavailable, 'webhook'::text);
  END;

  -- AI 呼叫：只有寫進 ai_logs 的功能算得到（Coach、鍵盤、練習室一般聊天沒有寫）。
  BEGIN
    SELECT jsonb_build_object(
      'calls', count(*),
      'failed', count(*) FILTER (WHERE status = 'failed'),
      'filtered', count(*) FILTER (WHERE status = 'filtered'),
      'cost_usd', coalesce(sum(cost_usd), 0),
      'calls_without_cost', count(*) FILTER (WHERE cost_usd IS NULL)
    ) INTO v_ai
    FROM public.ai_logs
    WHERE created_at >= v_start AND created_at < v_end;
  EXCEPTION WHEN OTHERS THEN
    v_ai := NULL;
    v_unavailable := array_append(v_unavailable, 'ai'::text);
  END;

  -- 兩本既有的花費帳本。當天沒有列＝那天沒花到（帳本只在有花費時才寫列）。
  BEGIN
    SELECT jsonb_build_object(
      'practice_usd', coalesce(
        (SELECT spent_usd FROM public.practice_chat_daily_cost WHERE day = p_day),
        0
      ),
      'circle_usd', coalesce(
        (SELECT spent_usd FROM public.practice_circle_daily_cost
          WHERE cost_date = p_day),
        0
      )
    ) INTO v_cost;
  EXCEPTION WHEN OTHERS THEN
    v_cost := NULL;
    v_unavailable := array_append(v_unavailable, 'cost'::text);
  END;

  -- 用戶回饋與生活圈檢舉。
  BEGIN
    SELECT jsonb_build_object(
      'feedback', (
        SELECT count(*) FROM public.feedback
        WHERE created_at >= v_start AND created_at < v_end
      ),
      'feedback_negative', (
        SELECT count(*) FROM public.feedback
        WHERE created_at >= v_start AND created_at < v_end
          AND rating = 'negative'
      ),
      'circle_reports', (
        SELECT count(*) FROM public.practice_circle_reports
        WHERE created_at >= v_start AND created_at < v_end
      )
    ) INTO v_feedback;
  EXCEPTION WHEN OTHERS THEN
    v_feedback := NULL;
    v_unavailable := array_append(v_unavailable, 'feedback'::text);
  END;

  -- 資料庫排程：當天跑了幾次、失敗幾次。
  BEGIN
    SELECT jsonb_build_object(
      'runs', count(*),
      'failed', count(*) FILTER (WHERE status IS DISTINCT FROM 'succeeded')
    ) INTO v_cron
    FROM cron.job_run_details
    WHERE start_time >= v_start AND start_time < v_end;
  EXCEPTION WHEN OTHERS THEN
    v_cron := NULL;
    v_unavailable := array_append(v_unavailable, 'cron'::text);
  END;

  RETURN jsonb_build_object(
    'version', 1,
    'day', to_char(p_day, 'YYYY-MM-DD'),
    'window_start', v_start,
    'window_end', v_end,
    'generated_at', now(),
    'users', v_users,
    'subscriptions', v_subscriptions,
    'revenue', v_revenue,
    'webhook', v_webhook,
    'ai', v_ai,
    'cost', v_cost,
    'feedback', v_feedback,
    'cron', v_cron,
    'unavailable', to_jsonb(v_unavailable)
  );
END;
$$;

COMMENT ON FUNCTION public.ops_build_daily_snapshot(DATE) IS
  '算出某個台北日的維運彙總數字（只讀）。算不出來的區塊是 null，名字在 unavailable。';

REVOKE ALL ON FUNCTION public.ops_build_daily_snapshot(DATE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ops_build_daily_snapshot(DATE) TO service_role;
