-- 抽卡額度改版第二刀（Bruce 2026-11-03 規格 docs/plans/2026-11-03-draw-quota-scarcity-spec.md §5.1，
-- ADR #60）：Essential 免費翻牌用完後，每個翻牌窗（台北中午到隔天中午）最多扣 20 則加抽 1 次。
--
-- 1. 扣費紀錄 practice_profile_draw_events.cost_messages 的 CHECK 從 (0, 5) 放寬成 (0, 5, 20)。
--    5 留給歷史資料與過渡期的舊伺服器。只認「恰好一條 cost_messages IN (0, 5)」的 CHECK
--    （正式資料庫 2026-11-03 唯讀查過：practice_profile_draw_events_cost_messages_check），
--    對不上就整支失敗，不會默默留下舊限制。放寬是相容變更。
-- 2. claim_practice_profile_draw 換新版：參數最後多 p_extra_limit INTEGER DEFAULT NULL（NULL＝不設
--    上限）。先 DROP 舊的 11 參數簽名再 CREATE：CREATE OR REPLACE 加參數會留下新舊兩個版本，
--    具名呼叫會撞。函式本體以 20260808155210_claim_draw_exclude_sr_ticket.sql 為底逐字沿用，只改：
--    (a) 價格只收 5 或 20；p_extra_limit 不得為負。
--    (b) 4b：本窗 cost_messages > 0 的事件數 >= p_extra_limit 就 RAISE
--        'PRACTICE_DRAW_EXTRA_LIMIT_REACHED'（不寫事件、不扣費）。在兩次冪等回放之後、額度餘量
--        檢查之前，訂閱列 FOR UPDATE 鎖內。
--    (c) 所有回傳路徑（鎖前回放、鎖後回放、unique_violation 回放、正常成功）多帶
--        paid_extra_used＝本窗 cost_messages > 0 的事件數；正常成功用寫入後的數字。
--    其餘一字不動：4 處 free_used 計數（含排除券抽）、贈抽懶消耗、鎖順序（subscriptions →
--    bonuses）、既有錯誤碼、測試帳號（p_charge_quota=false）不扣費。
-- 3. DROP 會帶走授權：對新的 12 參數簽名照原樣 REVOKE（PUBLIC、anon、authenticated）／
--    GRANT（service_role）。
--
-- 相容性（套用後到新伺服器上線前）：舊伺服器不傳 p_extra_limit，解析到新函式、上限不生效；
-- 舊伺服器傳 5 仍然合法，行為跟現在一樣；只有新伺服器會傳 20。get_practice_draw_status 不動。
-- 部署順序：先在正式資料庫只套這一支、驗證後再推 Edge（新伺服器會傳 20 與 p_extra_limit，
-- 舊函式會拒絕）。禁止 `supabase db push`（migration 帳本有歷史漂移）。

-- ── 1. 扣費紀錄允許 20 則 ────────────────────────────────────────────────
DO $$
DECLARE
  v_names TEXT[];
BEGIN
  SELECT array_agg(c.conname) INTO v_names
  FROM pg_constraint AS c
  WHERE c.conrelid = 'public.practice_profile_draw_events'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) = 'CHECK ((cost_messages = ANY (ARRAY[0, 5])))';
  IF v_names IS NULL OR array_length(v_names, 1) <> 1 THEN
    RAISE EXCEPTION
      'practice_profile_draw_events: expected exactly one cost_messages IN (0, 5) check, found %',
      v_names;
  END IF;
  EXECUTE format(
    'ALTER TABLE public.practice_profile_draw_events DROP CONSTRAINT %I',
    v_names[1]
  );
END
$$;

ALTER TABLE public.practice_profile_draw_events
  ADD CONSTRAINT practice_profile_draw_events_cost_messages_check
  CHECK (cost_messages IN (0, 5, 20));

-- ── 2. claim RPC 換新版（多 p_extra_limit）──────────────────────────────
DROP FUNCTION public.claim_practice_profile_draw(
  UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER, INTEGER, BOOLEAN
);

CREATE FUNCTION public.claim_practice_profile_draw(
  p_user_id                UUID,
  p_request_id             TEXT,
  p_profile_id             TEXT,
  p_reset_window_start_at  TIMESTAMPTZ,
  p_tier                   TEXT,
  p_free_allowance         INTEGER,
  p_extra_cost             INTEGER,
  p_allow_paid_extra       BOOLEAN,
  p_daily_limit            INTEGER,
  p_monthly_limit          INTEGER,
  p_charge_quota           BOOLEAN DEFAULT TRUE,
  p_extra_limit            INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing        public.practice_profile_draw_events;
  v_sub             public.subscriptions;
  v_free_used       INTEGER;
  v_cost            INTEGER;
  v_did_charge      BOOLEAN;
  v_free_after      INTEGER;
  v_bonus_available BOOLEAN := FALSE;
  v_allowance       INTEGER;
  v_paid_extra_used INTEGER;
BEGIN
  -- 輸入驗證（SECURITY DEFINER 下 RLS 不擋垃圾輸入，逐項明確驗）。
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'claim_practice_profile_draw: p_user_id is required';
  END IF;
  IF p_request_id IS NULL OR length(p_request_id) = 0 OR length(p_request_id) > 64 THEN
    RAISE EXCEPTION 'claim_practice_profile_draw: invalid p_request_id';
  END IF;
  IF p_profile_id IS NULL OR length(p_profile_id) = 0 OR length(p_profile_id) > 64 THEN
    RAISE EXCEPTION 'claim_practice_profile_draw: invalid p_profile_id';
  END IF;
  IF p_reset_window_start_at IS NULL THEN
    RAISE EXCEPTION 'claim_practice_profile_draw: p_reset_window_start_at is required';
  END IF;
  IF p_free_allowance IS NULL OR p_free_allowance < 0 THEN
    RAISE EXCEPTION 'claim_practice_profile_draw: invalid p_free_allowance';
  END IF;
  -- 額外翻牌成本只收 5（歷史資料與過渡期的舊伺服器）或 20（Essential，抽卡額度改版
  -- 第二刀），與 ledger CHECK cost_messages IN (0, 5, 20) 一致。
  IF p_extra_cost IS NULL OR p_extra_cost NOT IN (5, 20) THEN
    RAISE EXCEPTION 'claim_practice_profile_draw: invalid p_extra_cost';
  END IF;
  -- 加抽上限：NULL＝不設上限（舊伺服器不傳）；有傳就不得為負。
  IF p_extra_limit IS NOT NULL AND p_extra_limit < 0 THEN
    RAISE EXCEPTION 'claim_practice_profile_draw: invalid p_extra_limit';
  END IF;

  -- ── 1. Idempotency：同 request_id 已成功抽過 → 回放，不重扣、不碰贈抽消耗 ──
  SELECT * INTO v_existing
  FROM public.practice_profile_draw_events
  WHERE user_id = p_user_id AND request_id = p_request_id;

  IF FOUND THEN
    SELECT * INTO v_sub FROM public.subscriptions WHERE user_id = p_user_id;
    SELECT count(*) INTO v_free_used
    FROM public.practice_profile_draw_events
    WHERE user_id = p_user_id
      AND reset_window_start_at = p_reset_window_start_at
      AND cost_messages = 0
      AND bonus_source IS NULL;
    SELECT count(*) INTO v_paid_extra_used
    FROM public.practice_profile_draw_events
    WHERE user_id = p_user_id
      AND reset_window_start_at = p_reset_window_start_at
      AND cost_messages > 0;
    -- replay 只讀不鎖：回傳的 allowance 反映現況（含未消耗贈抽），不做任何寫入。
    SELECT (b.consumed_at IS NULL) INTO v_bonus_available
    FROM public.practice_draw_bonuses AS b
    WHERE b.user_id = p_user_id;
    v_allowance := p_free_allowance +
      (CASE WHEN COALESCE(v_bonus_available, FALSE) THEN 1 ELSE 0 END);
    RETURN jsonb_build_object(
      'profile_id', v_existing.profile_id,
      'cost_messages', v_existing.cost_messages,
      'free_allowance', v_allowance,
      'free_used', v_free_used,
      'free_remaining', GREATEST(0, v_allowance - v_free_used),
      'daily_messages_used', COALESCE(v_sub.daily_messages_used, 0),
      'monthly_messages_used', COALESCE(v_sub.monthly_messages_used, 0),
      'paid_extra_used', v_paid_extra_used,
      'idempotent_replay', TRUE
    );
  END IF;

  -- ── 2. 鎖訂閱列（與扣費同交易，原子）─────────────────────────────────────
  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRACTICE_DRAW_NO_SUBSCRIPTION';
  END IF;

  -- ── 2a. 鎖後二次 replay 檢查（Codex 二輪 P2：併發同 requestId 的後到者從
  --     訂閱鎖醒來時，先到者的 event 可能已 commit——不先回放，會在下方
  --     402/429 判定被錯擋，破壞冪等。回放不消耗贈抽。）────────────────────
  SELECT * INTO v_existing
  FROM public.practice_profile_draw_events
  WHERE user_id = p_user_id AND request_id = p_request_id;

  IF FOUND THEN
    SELECT count(*) INTO v_free_used
    FROM public.practice_profile_draw_events
    WHERE user_id = p_user_id
      AND reset_window_start_at = p_reset_window_start_at
      AND cost_messages = 0
      AND bonus_source IS NULL;
    SELECT count(*) INTO v_paid_extra_used
    FROM public.practice_profile_draw_events
    WHERE user_id = p_user_id
      AND reset_window_start_at = p_reset_window_start_at
      AND cost_messages > 0;
    SELECT (b.consumed_at IS NULL) INTO v_bonus_available
    FROM public.practice_draw_bonuses AS b
    WHERE b.user_id = p_user_id;
    v_allowance := p_free_allowance +
      (CASE WHEN COALESCE(v_bonus_available, FALSE) THEN 1 ELSE 0 END);
    RETURN jsonb_build_object(
      'profile_id', v_existing.profile_id,
      'cost_messages', v_existing.cost_messages,
      'free_allowance', v_allowance,
      'free_used', v_free_used,
      'free_remaining', GREATEST(0, v_allowance - v_free_used),
      'daily_messages_used', v_sub.daily_messages_used,
      'monthly_messages_used', v_sub.monthly_messages_used,
      'paid_extra_used', v_paid_extra_used,
      'idempotent_replay', TRUE
    );
  END IF;

  -- ── 2b. 鎖贈抽列（Codex P1 根治：判定與消耗同交易串行）────────────────────
  v_bonus_available := FALSE;
  SELECT (b.consumed_at IS NULL) INTO v_bonus_available
  FROM public.practice_draw_bonuses AS b
  WHERE b.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    v_bonus_available := FALSE;
  END IF;
  v_allowance := p_free_allowance +
    (CASE WHEN v_bonus_available THEN 1 ELSE 0 END);

  -- ── 3. 數本 window 已用免費次數（cost=0 的事件；排除 SR 券抽）───────────
  SELECT count(*) INTO v_free_used
  FROM public.practice_profile_draw_events
  WHERE user_id = p_user_id
    AND reset_window_start_at = p_reset_window_start_at
    AND cost_messages = 0
    AND bonus_source IS NULL;

  -- ── 4. 決定本次成本（tier 額度＋贈抽合併判定）────────────────────────────
  IF v_free_used < v_allowance THEN
    v_cost := 0;
  ELSE
    IF NOT COALESCE(p_allow_paid_extra, FALSE) THEN
      -- Free：免費用完不開放額外扣點 → 導升級。不寫 event、不扣費。
      RAISE EXCEPTION 'PRACTICE_DRAW_UPGRADE_REQUIRED';
    END IF;
    v_cost := p_extra_cost;
  END IF;

  -- ── 4b. 本窗已扣費加抽幾次（cost > 0 的事件）；加抽上限（抽卡額度改版第二刀）────
  --     到上限就不再扣：不寫 event、不扣費。在訂閱列 FOR UPDATE 鎖內，同一人的併發
  --     請求排隊；兩次冪等回放在前面，已經成功的加抽重送會先回放，不會被上限擋下。
  SELECT count(*) INTO v_paid_extra_used
  FROM public.practice_profile_draw_events
  WHERE user_id = p_user_id
    AND reset_window_start_at = p_reset_window_start_at
    AND cost_messages > 0;
  IF v_cost > 0 AND p_extra_limit IS NOT NULL
     AND v_paid_extra_used >= p_extra_limit THEN
    RAISE EXCEPTION 'PRACTICE_DRAW_EXTRA_LIMIT_REACHED';
  END IF;

  -- 測試帳號（p_charge_quota=false）：仍寫 event，但不真扣 quota。
  v_did_charge := (v_cost > 0) AND COALESCE(p_charge_quota, TRUE);

  -- ── 5. 付費額外抽：鎖內 quota headroom 複檢（防 Edge preflight 後競態）────
  --     月先於日，與 _shared/quota.ts checkQuota 一致。
  IF v_did_charge THEN
    IF p_monthly_limit IS NULL OR p_daily_limit IS NULL THEN
      RAISE EXCEPTION 'claim_practice_profile_draw: paid extra needs limits';
    END IF;
    IF v_sub.monthly_messages_used + v_cost > p_monthly_limit THEN
      RAISE EXCEPTION 'PRACTICE_DRAW_QUOTA_EXCEEDED_MONTHLY';
    END IF;
    IF v_sub.daily_messages_used + v_cost > p_daily_limit THEN
      RAISE EXCEPTION 'PRACTICE_DRAW_QUOTA_EXCEEDED_DAILY';
    END IF;
  END IF;

  -- ── 6. 寫 event（unique 防重複 profile / 重複 request）──────────────────
  BEGIN
    INSERT INTO public.practice_profile_draw_events (
      user_id, request_id, profile_id, tier_at_draw,
      reset_window_start_at, cost_messages
    ) VALUES (
      p_user_id, p_request_id, p_profile_id, COALESCE(p_tier, 'free'),
      p_reset_window_start_at, v_cost
    );
  EXCEPTION WHEN unique_violation THEN
    -- 並發同 request_id 重送 → 回放既有事件，不重扣、不消耗贈抽。
    SELECT * INTO v_existing
    FROM public.practice_profile_draw_events
    WHERE user_id = p_user_id AND request_id = p_request_id;
    IF FOUND THEN
      SELECT count(*) INTO v_free_used
      FROM public.practice_profile_draw_events
      WHERE user_id = p_user_id
        AND reset_window_start_at = p_reset_window_start_at
        AND cost_messages = 0
        AND bonus_source IS NULL;
      SELECT count(*) INTO v_paid_extra_used
      FROM public.practice_profile_draw_events
      WHERE user_id = p_user_id
        AND reset_window_start_at = p_reset_window_start_at
        AND cost_messages > 0;
      RETURN jsonb_build_object(
        'profile_id', v_existing.profile_id,
        'cost_messages', v_existing.cost_messages,
        'free_allowance', v_allowance,
        'free_used', v_free_used,
        'free_remaining', GREATEST(0, v_allowance - v_free_used),
        'daily_messages_used', v_sub.daily_messages_used,
        'monthly_messages_used', v_sub.monthly_messages_used,
        'paid_extra_used', v_paid_extra_used,
        'idempotent_replay', TRUE
      );
    END IF;
    -- 否則為同 window 同 profile 撞號 → 要求 Edge 換一張重抽。
    RAISE EXCEPTION 'PRACTICE_DRAW_PROFILE_CONFLICT';
  END;

  -- ── 6b. 贈抽懶消耗（同交易；寫入成功才會走到這）─────────────────────────
  --     本次 cost=0 且寫入前本窗免費數已達 tier 額度＝這一抽靠贈抽成立。
  IF v_cost = 0 AND v_bonus_available AND v_free_used >= p_free_allowance THEN
    UPDATE public.practice_draw_bonuses
    SET consumed_at = now()
    WHERE user_id = p_user_id AND consumed_at IS NULL;
  END IF;

  -- ── 7. 真扣 quota（與 insert 同交易；UPDATE RAISE 則整體 rollback）────────
  --     不用 increment_usage()（避免連帶 +1 total_analyses）；列已 FOR UPDATE 鎖住。
  IF v_did_charge THEN
    UPDATE public.subscriptions
    SET monthly_messages_used = monthly_messages_used + v_cost,
        daily_messages_used   = daily_messages_used + v_cost
    WHERE user_id = p_user_id;
    v_sub.daily_messages_used   := v_sub.daily_messages_used + v_cost;
    v_sub.monthly_messages_used := v_sub.monthly_messages_used + v_cost;
  END IF;

  -- ── 8. 算回傳 free_used（付費抽不佔免費額度）與寫入後的加抽次數 ─────────────
  IF v_cost = 0 THEN
    v_free_after := v_free_used + 1;
  ELSE
    v_free_after := v_free_used;
    v_paid_extra_used := v_paid_extra_used + 1;
  END IF;

  RETURN jsonb_build_object(
    'profile_id', p_profile_id,
    'cost_messages', v_cost,
    'free_allowance', v_allowance,
    'free_used', v_free_after,
    'free_remaining', GREATEST(0, v_allowance - v_free_after),
    'daily_messages_used', v_sub.daily_messages_used,
    'monthly_messages_used', v_sub.monthly_messages_used,
    'paid_extra_used', v_paid_extra_used,
    'idempotent_replay', FALSE
  );
END;
$$;

-- ── 3. service_role only（DROP 帶走了原本的授權）─────────────────────────
REVOKE EXECUTE ON FUNCTION public.claim_practice_profile_draw(
  UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER, INTEGER, BOOLEAN, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_practice_profile_draw(
  UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER, INTEGER, BOOLEAN, INTEGER
) TO service_role;

NOTIFY pgrst, 'reload schema';
