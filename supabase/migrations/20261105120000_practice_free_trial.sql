-- Free 練習室試玩：總共 6 場、一天 3 場（ADR #62）。
--
-- 帳本沒有記開場時的方案，所以不能用 charged 計數：付費後退回 Free 的人，
-- 付費時開的場會被算進去。free_trial_counted_at 有值才算 1 場，只由下面的
-- RPC 寫入。上線前的舊資料都是 NULL，等於舊用戶都有完整 6 場。
ALTER TABLE public.practice_chat_sessions
  ADD COLUMN IF NOT EXISTS free_trial_counted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_practice_chat_sessions_free_trial
  ON public.practice_chat_sessions (user_id, free_trial_counted_at)
  WHERE free_trial_counted_at IS NOT NULL;

-- 原本的 commit_practice_chat_turn 只鎖單一場次，擋不住同時開兩場。這層先鎖
-- 用戶再數場次，然後呼叫原 RPC。付費與測試帳號不走這裡，原 RPC 一字不改。
CREATE OR REPLACE FUNCTION public.commit_practice_chat_free_trial_turn(
  p_user_id               UUID,
  p_session_id            TEXT,
  p_max_replies           INTEGER,
  p_practice_mode         TEXT,
  p_temperature_score     INTEGER,
  p_familiarity_score     INTEGER,
  p_partner_mood          TEXT,
  p_partner_inner_thought TEXT,
  p_total_limit           INTEGER,
  p_daily_limit           INTEGER
)
RETURNS TABLE(new_ai_count INTEGER, did_charge BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_charged    BOOLEAN;
  v_used       INTEGER;
  v_used_today INTEGER;
  v_day_start  TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'commit_practice_chat_free_trial_turn: p_user_id is required';
  END IF;
  IF p_total_limit IS NULL OR p_total_limit <= 0
    OR p_daily_limit IS NULL OR p_daily_limit <= 0 THEN
    RAISE EXCEPTION 'commit_practice_chat_free_trial_turn: invalid limits';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('practice_free_trial:' || p_user_id::TEXT, 0)
  );

  SELECT s.charged INTO v_charged
  FROM public.practice_chat_sessions s
  WHERE s.user_id = p_user_id AND s.session_id = p_session_id;

  IF NOT COALESCE(v_charged, FALSE) THEN
    -- 換日跟每日額度一樣用 UTC 0 點（台北早上 8 點）。
    v_day_start := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

    SELECT
      count(*),
      count(*) FILTER (WHERE s.free_trial_counted_at >= v_day_start)
    INTO v_used, v_used_today
    FROM public.practice_chat_sessions s
    WHERE s.user_id = p_user_id
      AND s.free_trial_counted_at IS NOT NULL;

    IF v_used >= p_total_limit THEN
      RAISE EXCEPTION 'PRACTICE_FREE_TRIAL_TOTAL_USED';
    END IF;
    IF v_used_today >= p_daily_limit THEN
      RAISE EXCEPTION 'PRACTICE_FREE_TRIAL_DAILY_USED';
    END IF;
  END IF;

  SELECT t.new_ai_count, t.did_charge
  INTO new_ai_count, did_charge
  FROM public.commit_practice_chat_turn(
    p_user_id,
    p_session_id,
    TRUE,
    p_max_replies,
    p_practice_mode,
    p_temperature_score,
    p_familiarity_score,
    p_partner_mood,
    p_partner_inner_thought
  ) t;

  IF did_charge THEN
    UPDATE public.practice_chat_sessions s
    SET free_trial_counted_at = now()
    WHERE s.user_id = p_user_id AND s.session_id = p_session_id;
  END IF;

  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.commit_practice_chat_free_trial_turn(
  UUID, TEXT, INTEGER, TEXT, INTEGER, INTEGER, TEXT, TEXT, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.commit_practice_chat_free_trial_turn(
  UUID, TEXT, INTEGER, TEXT, INTEGER, INTEGER, TEXT, TEXT, INTEGER, INTEGER
) TO service_role;
