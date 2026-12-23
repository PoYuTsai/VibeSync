-- 練習室首局引導的帳號進度（純加法：兩張新表與六支 RPC，不改任何既有的表、函式或列）。
--
-- 為什麼要一張表：
--   「第一局固定一般難度＋新手模式」與 Sydney 的引導要跟著帳號走，換手機、重裝、清掉最近練習
--   都不能重來。既有資料答不出「看到第幾步」與「上次自己選的難度和模式」：
--   practice_chat_sessions 只有計數，最近練習只在裝置上、會被清掉。
--
-- 只存進度、偏好、版本號，以及短效的顯示權。不存對話、角色、裝置資訊。
--
-- 證據從哪裡來（兩個都只有伺服器的 RPC 會寫，呼叫端沒有參數可以宣稱）：
--   已成功聊過  practice_chat_sessions.ai_count > 0。一般與免費試用的 commit 都在同一筆交易裡遞增。
--   用過 Hint   practice_chat_sessions.hint_count > 0。只有正式取得時遞增
--               （record_practice_hint_result、settle_prefetched_practice_hint），跟
--               practice_hint_requests 轉成 settled 是同一筆交易；預取成功（prefetched）不會動它。
--               用 hint_count 而不是查 settled 列：settled 列會被清理，舊版沒帶 request id 的
--               請求也沒有那一列，次數則一直都在。
--
-- 不變式（契約測試逐條釘死）：
--   G1  一個帳號最多一列。兩台裝置同時第一次同步也只建一列，看到同一個分組。
--   G2  分組只在建列時判一次：當時已有成功回覆＝legacy（功能上線前的老用戶），沒有＝new。
--       之後收到第一則回覆不會把 new 改成 legacy。
--   G3  has_successful_chat、has_used_hint 只由上面的證據推得，一旦為 true 永不回退，
--       來源列之後被刪也一樣。
--   G4  setup_step 只前進（setup → start → done），重送相同的步驟不改任何東西。
--   G5  三個 seen 各自獨立，只由持有顯示權的 ack 寫 true，永不回退。
--   G6  偏好只有已解鎖的帳號能寫，只動有給的欄位；expected_revision 對不上就不寫。
--   G7  同一帳號同一幕最多一個有效的顯示權；同一個 request id 重送拿到同一個 token。
--   G8  只有持有當前 token 的能 ack／release，被接手後舊 token 不動任何東西。
--   G9  進度或偏好真的變了 revision 才 +1；顯示權不算。舊回應因此蓋不掉新狀態。
--   G10 每個動作先鎖住這個帳號那一列，同一帳號的動作逐一執行。
--   G11 表開 RLS、沒有 policy，所有角色都不能直接碰，讀寫只走 RPC；RPC 只有 service_role
--       能執行，search_path 固定。
--   G12 刪帳號時 auth.users 的 ON DELETE CASCADE 連帶刪掉進度與顯示權。
--
-- 失敗情境對照：
--   情境                                       結果
--   帳號還沒有進度列                           任何動作都先建列再執行
--   還沒解鎖就寫偏好                           outcome=locked，不寫
--   偏好帶的 revision 過期                     outcome=conflict，不寫，回最新快照
--   舊戶、已看過、用過 Hint、別台正在顯示      claim 回 granted=false，不留顯示權
--   頭像提醒，但帳號已經收到過回覆             同上（解鎖後不補播）
--   拿到顯示權後 App 被關掉                    到期後別台可以接手
--   過期但還沒被接手時才 ack                   算數（真的看到了）
--   被接手後舊 token 才 ack／release           不動任何東西
--   開關先開、這支還沒套用                     RPC 失敗，Edge 回 503 可重試；App 照沒有引導開局，
--                                              第一局不會鎖。所以開關一定最後開（見下）
--
-- 上線順序（這支不改既有行為，先套再上 Edge）：
--   1. 套用這支 migration（照 docs/shared-agent-rules.md 的單檔流程，不要 supabase db push）。
--   2. 部署 practice-chat；PRACTICE_GUIDE_ENABLED 沒設＝關，新 mode 照舊回 400 invalid_mode。
--   3. 確認前兩步都好了，才把 PRACTICE_GUIDE_ENABLED 設成 true。
--
-- 契約測試：supabase/functions/practice-chat/practice_guide_migration_postgres_test.ts（PGlite）

-- 建外鍵會在 auth.users 上拿 SHARE ROW EXCLUSIVE，跟註冊、登入的寫入衝突；排隊沒有上限的話，後面的寫入全部
-- 塞在它後面。寧可等 5 秒拿不到就失敗、換個時間重來（同 20260729000000_refine_free_allowance.sql）。
-- SET LOCAL 只在交易裡有效：整支要在同一個交易裡套用，失敗就整支退回。
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.practice_guide_progress (
  user_id             UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  guide_version       SMALLINT    NOT NULL DEFAULT 1 CHECK (guide_version = 1),
  cohort              TEXT        NOT NULL CHECK (cohort IN ('new', 'legacy')),
  setup_step          TEXT        NOT NULL DEFAULT 'setup'
                        CHECK (setup_step IN ('setup', 'start', 'done')),
  has_successful_chat BOOLEAN     NOT NULL DEFAULT FALSE,
  has_used_hint       BOOLEAN     NOT NULL DEFAULT FALSE,
  avatar_seen         BOOLEAN     NOT NULL DEFAULT FALSE,
  temperature_seen    BOOLEAN     NOT NULL DEFAULT FALSE,
  hint_seen           BOOLEAN     NOT NULL DEFAULT FALSE,
  -- NULL＝使用者從來沒有自己選過這一項。
  last_difficulty     TEXT        CHECK (last_difficulty IN ('easy', 'normal', 'challenge', 'random')),
  last_mode           TEXT        CHECK (last_mode IN ('standard', 'beginner', 'game')),
  revision            BIGINT      NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT practice_guide_progress_legacy_unlocked
    CHECK (cohort <> 'legacy' OR has_successful_chat),
  CONSTRAINT practice_guide_progress_preference_unlocked
    CHECK (has_successful_chat OR (last_difficulty IS NULL AND last_mode IS NULL))
);

-- 顯示權：同一幕同時只讓一台裝置顯示。過期的列不必清，下一次 claim 直接接手。
CREATE TABLE IF NOT EXISTS public.practice_guide_cue_leases (
  user_id     UUID        NOT NULL
                REFERENCES public.practice_guide_progress(user_id) ON DELETE CASCADE,
  cue         TEXT        NOT NULL CHECK (cue IN ('avatar', 'temperature', 'hint')),
  request_id  TEXT        NOT NULL CHECK (request_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  claim_token UUID        NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, cue)
);

ALTER TABLE public.practice_guide_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.practice_guide_cue_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_guide_progress
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.practice_guide_cue_leases
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 內部工具：只給下面的 definer 函式用，任何角色都不能直接呼叫
-- ---------------------------------------------------------------------------

-- 每個動作的第一步：沒有列就建、鎖住、把伺服器的證據併進來，回傳最新的列（G1–G3、G10）。
CREATE OR REPLACE FUNCTION public.practice_guide_lock_progress(p_user_id UUID)
RETURNS public.practice_guide_progress
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row      public.practice_guide_progress%ROWTYPE;
  v_has_chat BOOLEAN;
  v_has_hint BOOLEAN;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'practice_guide: p_user_id is required';
  END IF;

  v_has_chat := EXISTS (
    SELECT 1 FROM public.practice_chat_sessions AS s
    WHERE s.user_id = p_user_id AND s.ai_count > 0
  );
  v_has_hint := EXISTS (
    SELECT 1 FROM public.practice_chat_sessions AS s
    WHERE s.user_id = p_user_id AND s.hint_count > 0
  );

  INSERT INTO public.practice_guide_progress (
    user_id, cohort, has_successful_chat, has_used_hint
  )
  VALUES (
    p_user_id,
    CASE WHEN v_has_chat THEN 'legacy' ELSE 'new' END,
    v_has_chat,
    v_has_hint
  )
  ON CONFLICT (user_id) DO NOTHING;

  SELECT p.* INTO STRICT v_row
  FROM public.practice_guide_progress AS p
  WHERE p.user_id = p_user_id
  FOR UPDATE;

  IF (v_has_chat AND NOT v_row.has_successful_chat)
     OR (v_has_hint AND NOT v_row.has_used_hint) THEN
    UPDATE public.practice_guide_progress AS p
    SET has_successful_chat = p.has_successful_chat OR v_has_chat,
        has_used_hint       = p.has_used_hint OR v_has_hint,
        revision            = p.revision + 1,
        updated_at          = pg_catalog.now()
    WHERE p.user_id = p_user_id
    RETURNING p.* INTO v_row;
  END IF;

  RETURN v_row;
END;
$$;

-- 每支 RPC 共用的回傳：outcome 加上完整快照（欄位名就是 API 的欄位名）。
CREATE OR REPLACE FUNCTION public.practice_guide_result(
  p_outcome TEXT,
  p_row     public.practice_guide_progress
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'outcome', p_outcome,
    'snapshot', pg_catalog.jsonb_build_object(
      'guideVersion', p_row.guide_version,
      'revision', p_row.revision,
      'cohort', p_row.cohort,
      'setupStep', p_row.setup_step,
      'hasSuccessfulChat', p_row.has_successful_chat,
      'hasUsedHint', p_row.has_used_hint,
      'avatarSeen', p_row.avatar_seen,
      'temperatureSeen', p_row.temperature_seen,
      'hintSeen', p_row.hint_seen,
      'lastDifficulty', p_row.last_difficulty,
      'lastMode', p_row.last_mode
    )
  )
$$;

-- ---------------------------------------------------------------------------
-- 對 Edge 開放的六支 RPC
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.sync_practice_guide(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN public.practice_guide_result('ok', public.practice_guide_lock_progress(p_user_id));
END;
$$;

-- 只前進（G4）。start 那次沒送到時，done 可以直接從 setup 跳過去。
CREATE OR REPLACE FUNCTION public.advance_practice_guide(p_user_id UUID, p_step TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_guide_progress%ROWTYPE;
BEGIN
  IF p_step IS NULL OR p_step NOT IN ('start', 'done') THEN
    RAISE EXCEPTION 'practice_guide: invalid p_step';
  END IF;

  v_row := public.practice_guide_lock_progress(p_user_id);
  IF v_row.setup_step = 'setup'
     OR (v_row.setup_step = 'start' AND p_step = 'done') THEN
    UPDATE public.practice_guide_progress AS p
    SET setup_step = p_step,
        revision   = p.revision + 1,
        updated_at = pg_catalog.now()
    WHERE p.user_id = p_user_id
    RETURNING p.* INTO v_row;
  END IF;
  RETURN public.practice_guide_result('ok', v_row);
END;
$$;

-- 只寫有給的欄位（G6）。
CREATE OR REPLACE FUNCTION public.set_practice_guide_preference(
  p_user_id           UUID,
  p_expected_revision BIGINT,
  p_difficulty        TEXT,
  p_mode              TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_guide_progress%ROWTYPE;
BEGIN
  IF p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'practice_guide: p_expected_revision is required';
  END IF;
  IF p_difficulty IS NULL AND p_mode IS NULL THEN
    RAISE EXCEPTION 'practice_guide: a preference is required';
  END IF;

  v_row := public.practice_guide_lock_progress(p_user_id);
  IF NOT v_row.has_successful_chat THEN
    RETURN public.practice_guide_result('locked', v_row);
  END IF;
  IF v_row.revision <> p_expected_revision THEN
    RETURN public.practice_guide_result('conflict', v_row);
  END IF;

  IF COALESCE(p_difficulty, v_row.last_difficulty) IS DISTINCT FROM v_row.last_difficulty
     OR COALESCE(p_mode, v_row.last_mode) IS DISTINCT FROM v_row.last_mode THEN
    -- 值不在列舉裡時由表的 CHECK 擋下，整筆不生效。
    UPDATE public.practice_guide_progress AS p
    SET last_difficulty = COALESCE(p_difficulty, p.last_difficulty),
        last_mode       = COALESCE(p_mode, p.last_mode),
        revision        = p.revision + 1,
        updated_at      = pg_catalog.now()
    WHERE p.user_id = p_user_id
    RETURNING p.* INTO v_row;
  END IF;
  RETURN public.practice_guide_result('ok', v_row);
END;
$$;

-- 拿顯示權（G7）。帳號那一列已經鎖住，看顯示權與寫顯示權之間不會有別的請求插進來。
CREATE OR REPLACE FUNCTION public.claim_practice_guide_cue(
  p_user_id       UUID,
  p_cue           TEXT,
  p_request_id    TEXT,
  p_lease_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row   public.practice_guide_progress%ROWTYPE;
  v_lease public.practice_guide_cue_leases%ROWTYPE;
  v_now   TIMESTAMPTZ;
BEGIN
  IF p_cue IS NULL OR p_cue NOT IN ('avatar', 'temperature', 'hint') THEN
    RAISE EXCEPTION 'practice_guide: invalid p_cue';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'practice_guide: invalid p_lease_seconds';
  END IF;

  v_row := public.practice_guide_lock_progress(p_user_id);
  IF v_row.cohort = 'legacy'
     OR (p_cue = 'avatar' AND (v_row.avatar_seen OR v_row.has_successful_chat))
     OR (p_cue = 'temperature' AND v_row.temperature_seen)
     OR (p_cue = 'hint' AND (v_row.hint_seen OR v_row.has_used_hint)) THEN
    RETURN public.practice_guide_result('ok', v_row)
      || pg_catalog.jsonb_build_object('granted', FALSE);
  END IF;

  -- 等鎖的時間不算進租期，所以用實際時刻，不用交易開始的時刻。
  v_now := pg_catalog.clock_timestamp();
  SELECT l.* INTO v_lease
  FROM public.practice_guide_cue_leases AS l
  WHERE l.user_id = p_user_id AND l.cue = p_cue;

  IF FOUND AND v_lease.expires_at > v_now THEN
    IF v_lease.request_id IS DISTINCT FROM p_request_id THEN
      RETURN public.practice_guide_result('ok', v_row)
        || pg_catalog.jsonb_build_object('granted', FALSE);
    END IF;
  ELSE
    INSERT INTO public.practice_guide_cue_leases AS l (
      user_id, cue, request_id, claim_token, expires_at
    )
    VALUES (
      p_user_id, p_cue, p_request_id, pg_catalog.gen_random_uuid(),
      v_now + pg_catalog.make_interval(secs => p_lease_seconds)
    )
    ON CONFLICT (user_id, cue) DO UPDATE
    SET request_id  = EXCLUDED.request_id,
        claim_token = EXCLUDED.claim_token,
        expires_at  = EXCLUDED.expires_at
    RETURNING l.* INTO v_lease;
  END IF;

  RETURN public.practice_guide_result('ok', v_row) || pg_catalog.jsonb_build_object(
    'granted', TRUE,
    'claimToken', v_lease.claim_token,
    'expiresAt', v_lease.expires_at
  );
END;
$$;

-- 第一個看得到的畫面出來之後才 ack（G5、G8）。
CREATE OR REPLACE FUNCTION public.ack_practice_guide_cue(
  p_user_id     UUID,
  p_cue         TEXT,
  p_claim_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_guide_progress%ROWTYPE;
BEGIN
  v_row := public.practice_guide_lock_progress(p_user_id);
  DELETE FROM public.practice_guide_cue_leases AS l
  WHERE l.user_id = p_user_id AND l.cue = p_cue AND l.claim_token = p_claim_token;
  IF FOUND THEN
    UPDATE public.practice_guide_progress AS p
    SET avatar_seen      = p.avatar_seen OR p_cue = 'avatar',
        temperature_seen = p.temperature_seen OR p_cue = 'temperature',
        hint_seen        = p.hint_seen OR p_cue = 'hint',
        revision         = p.revision + 1,
        updated_at       = pg_catalog.now()
    WHERE p.user_id = p_user_id
    RETURNING p.* INTO v_row;
  END IF;
  RETURN public.practice_guide_result('ok', v_row);
END;
$$;

-- 沒顯示就離開時交還，別台不必等到過期（G8）。
CREATE OR REPLACE FUNCTION public.release_practice_guide_cue(
  p_user_id     UUID,
  p_cue         TEXT,
  p_claim_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_guide_progress%ROWTYPE;
BEGIN
  v_row := public.practice_guide_lock_progress(p_user_id);
  DELETE FROM public.practice_guide_cue_leases AS l
  WHERE l.user_id = p_user_id AND l.cue = p_cue AND l.claim_token = p_claim_token;
  RETURN public.practice_guide_result('ok', v_row);
END;
$$;

-- ---------------------------------------------------------------------------
-- 權限（G11）
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.practice_guide_lock_progress(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.practice_guide_result(TEXT, public.practice_guide_progress)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.sync_practice_guide(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_practice_guide(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.advance_practice_guide(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_practice_guide(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.set_practice_guide_preference(UUID, BIGINT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_practice_guide_preference(UUID, BIGINT, TEXT, TEXT)
  TO service_role;

REVOKE ALL ON FUNCTION public.claim_practice_guide_cue(UUID, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_practice_guide_cue(UUID, TEXT, TEXT, INTEGER)
  TO service_role;

REVOKE ALL ON FUNCTION public.ack_practice_guide_cue(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ack_practice_guide_cue(UUID, TEXT, UUID) TO service_role;

REVOKE ALL ON FUNCTION public.release_practice_guide_cue(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_practice_guide_cue(UUID, TEXT, UUID) TO service_role;

COMMENT ON TABLE public.practice_guide_progress IS
  'Per-account progress of the practice room first-session guide: setup step, server-derived unlock and Hint evidence, seen flags and the last explicitly chosen difficulty and mode. No conversation content or device data. Deleted with the account.';
COMMENT ON TABLE public.practice_guide_cue_leases IS
  'Short-lived right to show one guide cue, at most one valid holder per account and cue. Deleted with the account.';

NOTIFY pgrst, 'reload schema';
