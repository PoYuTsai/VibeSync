-- 練習室生活圈的 per-user 資料層（migration M2，PR-6a，純加法）。
--
-- 設計來源：docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md
--   §5.3（per-user 表與 RPC）、§7（按讚、回覆、AI 回應）、§10（足跡記憶）、
--   §11.4（每日額度）、§12（隱私），M2 實作定案見同一份規格的修訂二十二。
-- TS 側常數：supabase/functions/practice-chat/circle_user_db_contract.ts（兩邊雙向比對）。
--
-- 這裡每一張表都是 per-user 的：使用者自己的按讚、回覆、AI 對他的回覆、靜音與回報。
-- 只有使用者自己看得到（12.2），不會出現在任何其他使用者面前。全域表（M1）永遠不寫
-- 這裡的內容（12.3 的牆），這支 migration 也不改 M1 的任何表、函式或列。
-- 使用者回覆的原文存 server（D9）：表開 RLS、沒有 policy，只有 service_role 經 RPC；
-- 刪帳號時 auth.users 的 ON DELETE CASCADE 連帶刪除；30 天保留期在 M3（PR-6b）。
--
-- 不變式（契約測試逐條釘死）：
--   U1  每日留言額度由 DB 在寫入時強制（D7；Bruce 選定：算送出的留言，每送一則扣一次）：
--       同一位使用者同一個台北日最多 p_daily_quota 則。p_daily_quota 超過每日存放的硬上限
--       100 則就直接拒絕。同一位使用者的寫入用 advisory lock 排隊，並行送出也不會超過。
--   U2  回覆的 id 由 Edge 產生（決策閘的種子要用，7.4）。重送同一個 id 是冪等的：不再寫、
--       不再扣額度，回原本那筆的 AI 列 id。
--   U3  回覆的對象一定存在：貼文本身（ready）、一則全域留言（那一波 ready、編號在裡面），
--       或這位使用者自己分支裡已經看得到的 AI 回覆。不能回自己的回覆（7.3），也碰不到
--       別人的分支。
--   U4  她的 AI 回覆只會出現在她自己貼文的分支（同 M1 的 I8）。
--   U5  AI 回覆只有真的認領到（claimed）才在同一筆交易計 per-user 用量
--       （increment_model_usage，scope practice_circle_reply；測試帳號不計，同她的貼文）；
--       超限 RAISE、整筆 rollback，attempts 也不會加。p_minute_limit、p_daily_limit 超過
--       硬上限（每分鐘 6、每天 60）就直接拒絕。接手一定要用新的 token。
--   U6  每則 AI 回覆最多 2 次模型呼叫（7.2）：第二次也失敗（release），或最後一次的租約
--       過期，就轉成 exhausted，那一則永遠不回，不寫罐頭。
--   U7  token fencing：只有持有當前 token 的 worker 能 commit／release，舊 token 回 FALSE。
--   U8  列的形狀由 CHECK 鎖死：使用者的列是 posted、內文 1–140 字；AI 的列一定回覆
--       u:{使用者的回覆}、ready 的 reply 一定有內文 1–80 字、like 與 ignore 沒有內文；
--       內文頭尾不能有空白（跟 JS 的 trim 同一個字元集）。
--   U9  讀取只回這位使用者自己的列；AI 回覆只回 ready、而且 visible_at 已經到的（7.5）。
--       晚到的 commit 從 commit 那一刻才看得到；活動頁與未讀數不算靜音的帳號。
--   U10 按讚每個台北日最多 500 個、回報最多 50 則；靜音的帳號最多 200 個。
--   U11 RPC 只有 service_role 能執行；表開 RLS、沒有 policy，anon／authenticated 沒有
--       權限；search_path 是 pg_catalog, pg_temp（同 M1 的 I9）。
--   U12 每一張表的 user_id 都 REFERENCES auth.users ON DELETE CASCADE（D9）。
--   U13 同一串、同一位使用者、同一個台北日，走模型的 AI 回覆最多 6 次（7.4）：由 DB 在寫入時
--       同一把鎖底下數（Edge 看不到還沒到顯示時刻的 AI 列），滿了照樣存回覆、不建 AI 列。
--
-- DB 不保證、要由 Edge 保證的：
--   · 使用者看得到那則貼文與留言（抽到的她、沒有被靜音、留言的 offset 已經到）。
--   · 誰來回（7.3）、決策閘（7.4）、延遲（7.5）、深度遞減。
--   · 內文過了守門與詞表；方案對應的每日額度數字（Free 5、Starter 20、Essential 40）。
--   · 按讚來回切換的次數（U10 數的是今天按下、還在的讚；切換本身由 Edge 限流）。
--
-- 失敗情境對照：
--   情境                                           結果
--   今天已經送滿額度                               inserted=false、outcome=quota_exceeded，不留列
--   p_daily_quota 超過 100、或分鐘／每日上限超過硬上限 RAISE，整筆不生效
--   同一個回覆 id 重送                             inserted=false、outcome=duplicate，回原本的 AI 列
--   這一串今天已經回滿 6 次                         照樣存回覆、不建 AI 列，outcome=ai_capped
--   回覆的貼文、留言、AI 回覆不存在或還看不到      outcome=post_not_found／parent_not_found，不留列
--   回自己的回覆、回別人分支的節點                 outcome=parent_not_found
--   她的 AI 回覆掛在別人的貼文                     RAISE
--   認領 AI 回覆時超過 per-user 限流               RAISE（MODEL_RATE_LIMITED_*），attempts 不變
--   租約還有效時再認領                             claimed=false、outcome=leased
--   拿舊的 token 接手                               RAISE
--   第二次也失敗、或最後一次租約過期後再認領       exhausted，永遠不回
--   被接手後舊 worker commit／release              回 FALSE，不覆寫
--   按讚超過每日上限、回報超過每日上限             outcome=cap_reached，不留列
--   靜音超過 200 個帳號                            outcome=cap_reached，不改
--
-- 契約測試：
--   supabase/functions/practice-chat/circle_user_layer_migration_source_test.ts
--   supabase/functions/practice-chat/circle_user_layer_migration_postgres_test.ts（PGlite 真 Postgres）

-- ---------------------------------------------------------------------------
-- 使用者的分支：使用者的回覆與 AI 對他的回覆（5.3）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_replies (
  -- 使用者的回覆：Edge 產生（決策閘的種子）；AI 的列：DB 產生。
  id               UUID        PRIMARY KEY,
  user_id          UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- 5.1 的貼文鍵（同 M1 的 practice_circle_threads）。
  post_key         TEXT        NOT NULL
                     CHECK (post_key ~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$'),
  -- 回覆對象：貼文本身、全域留言 {post_key}#w{wave}.{n}，或分支節點 u:{uuid}。
  parent_ref       TEXT        NOT NULL,
  author_kind      TEXT        NOT NULL CHECK (author_kind IN ('user', 'her', 'passerby', 'city')),
  author_id        TEXT,
  body             TEXT,
  -- 使用者：posted。AI：pending（等生成）、ready、skipped（模型決定不回）、exhausted。
  status           TEXT        NOT NULL
                     CHECK (status IN ('posted', 'pending', 'ready', 'skipped', 'exhausted')),
  -- AI 的決定：reply、like、ignore（閘說 reply，模型仍可以改成 like 或 ignore，7.4）。
  action           TEXT        CHECK (action IS NULL OR action IN ('reply', 'like', 'ignore')),
  -- 這則使用者回覆是否越界（決策閘的粗俗詞，或 AI commit 時判定）。只在使用者的列有意義。
  boundary         BOOLEAN     NOT NULL DEFAULT FALSE,
  -- 使用者的回覆命中歧視貶稱（7.4）；第一期只記不用。
  public_hostile   BOOLEAN     NOT NULL DEFAULT FALSE,
  -- AI 的列：這條分支裡 AI 已經回過幾次（深度遞減用，7.4）。
  depth            SMALLINT    CHECK (depth IS NULL OR depth BETWEEN 0 AND 255),
  -- AI 的列：這個時刻之後才顯示（7.5）。建立時定；晚到的 commit 推到 commit 的時刻（U9）。
  visible_at       TIMESTAMPTZ,
  -- AI 的列：已消耗的模型呼叫次數，認領就 +1。
  attempts         SMALLINT    NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 2),
  generation_token TEXT        CHECK (generation_token IS NULL
                                      OR char_length(generation_token) BETWEEN 1 AND 64),
  reserved_at      TIMESTAMPTZ,
  model            TEXT        CHECK (model IS NULL OR char_length(model) BETWEEN 1 AND 64),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT practice_circle_replies_parent_shape CHECK (
    parent_ref = post_key
    OR (pg_catalog.starts_with(parent_ref, post_key)
        AND pg_catalog.substr(parent_ref, char_length(post_key) + 1)
            ~ '^#w[0-2]\.[1-9][0-9]{0,2}$')
    OR parent_ref ~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  -- 頭尾空白的字元集跟 JS 的 trim 相同（circle_db_contract.ts 的 CIRCLE_DB_TRIM_PATTERN）。
  CONSTRAINT practice_circle_replies_body_trimmed CHECK (
    body IS NULL
    OR body = pg_catalog.regexp_replace(body, '^[\s   -     　﻿]+|[\s   -     　﻿]+$', '', 'g')
  ),
  CONSTRAINT practice_circle_replies_user_shape CHECK (
    author_kind <> 'user' OR (
      author_id IS NULL AND action IS NULL AND status = 'posted'
      AND body IS NOT NULL AND char_length(body) BETWEEN 1 AND 140
      AND depth IS NULL AND visible_at IS NULL AND attempts = 0
      AND generation_token IS NULL AND reserved_at IS NULL AND model IS NULL
    )
  ),
  CONSTRAINT practice_circle_replies_ai_shape CHECK (
    author_kind = 'user' OR (
      author_id IS NOT NULL AND action IS NOT NULL AND status <> 'posted'
      AND parent_ref ~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND depth IS NOT NULL AND visible_at IS NOT NULL
      AND boundary = FALSE AND public_hostile = FALSE
    )
  ),
  -- 她的 AI 回覆只在她自己貼文的分支（U4）。
  CONSTRAINT practice_circle_replies_ai_author CHECK (
    author_kind = 'user'
    OR (author_kind = 'her'
        AND author_id ~ '^practice_girl_[0-9]{3}$'
        AND pg_catalog.starts_with(post_key, 'g:' || author_id || ':'))
    OR (author_kind = 'passerby' AND author_id ~ '^pb_[0-9]{3}$')
    OR (author_kind = 'city' AND author_id ~ '^city_[a-z_]{1,32}$')
  ),
  CONSTRAINT practice_circle_replies_ai_status CHECK (
    author_kind = 'user'
    OR (action = 'reply' AND status IN ('pending', 'ready', 'exhausted'))
    OR (action = 'like' AND status = 'ready')
    OR (action = 'ignore' AND status = 'skipped')
  ),
  CONSTRAINT practice_circle_replies_ai_body CHECK (
    author_kind = 'user'
    OR (action = 'reply' AND status = 'ready'
        AND body IS NOT NULL AND char_length(body) BETWEEN 1 AND 80)
    OR (NOT (action = 'reply' AND status = 'ready') AND body IS NULL)
  ),
  CONSTRAINT practice_circle_replies_lease_pair CHECK (
    generation_token IS NULL OR reserved_at IS NOT NULL
  )
);

ALTER TABLE public.practice_circle_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_replies FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS practice_circle_replies_user_post_idx
  ON public.practice_circle_replies (user_id, post_key);
CREATE INDEX IF NOT EXISTS practice_circle_replies_user_created_idx
  ON public.practice_circle_replies (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS practice_circle_replies_user_parent_idx
  ON public.practice_circle_replies (user_id, parent_ref);
-- 活動頁：AI 回你、AI 按你讚，依顯示時刻。
CREATE INDEX IF NOT EXISTS practice_circle_replies_activity_idx
  ON public.practice_circle_replies (user_id, visible_at DESC, id DESC)
  WHERE author_kind <> 'user' AND status = 'ready';

-- ---------------------------------------------------------------------------
-- 按讚：貼文、全域留言、分支節點（AI 給你的回覆）。按讚不叫模型（7.1）。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_likes (
  user_id     UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_key  TEXT        NOT NULL,
  target_kind TEXT        NOT NULL CHECK (target_kind IN ('post', 'comment', 'reply')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_key),
  CONSTRAINT practice_circle_likes_target_shape CHECK (
    (target_kind = 'post'
      AND target_key ~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$')
    OR (target_kind = 'comment'
      AND target_key ~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]#w[0-2]\.[1-9][0-9]{0,2}$')
    OR (target_kind = 'reply'
      AND target_key ~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  )
);

ALTER TABLE public.practice_circle_likes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_likes FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS practice_circle_likes_user_created_idx
  ON public.practice_circle_likes (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 使用者的狀態：活動頁看到哪裡、說明卡看過沒、靜音的帳號與話題（D14、D24）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_user_state (
  user_id          UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  activity_seen_at TIMESTAMPTZ,
  intro_seen_at    TIMESTAMPTZ,
  -- 帳號 id 的陣列（pb_NNN、city_*、practice_girl_NNN），最多 200 個。
  muted_authors    JSONB       NOT NULL DEFAULT '[]'::JSONB
                     CHECK (CASE
                              WHEN jsonb_typeof(muted_authors) = 'array'
                                THEN jsonb_array_length(muted_authors) <= 200
                              ELSE FALSE
                            END),
  -- 領域代碼的陣列（D01–D24）。
  muted_topics     JSONB       NOT NULL DEFAULT '[]'::JSONB
                     CHECK (CASE
                              WHEN jsonb_typeof(muted_topics) = 'array'
                                THEN jsonb_array_length(muted_topics) <= 24
                              ELSE FALSE
                            END),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.practice_circle_user_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_user_state FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 回報 AI 內容（D14）：每週人工看一次（12.2）。原因是固定選項（Bruce 選定）。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_reports (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- 貼文、全域留言、分支節點，或帳號（頭像像真實人物要回報帳號本身）。
  target_key  TEXT        NOT NULL
                CHECK (target_key ~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01](#w[0-2]\.[1-9][0-9]{0,2})?$'
                       OR target_key ~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       OR target_key ~ '^(practice_girl_[0-9]{3}|pb_[0-9]{3}|city_[a-z_]{1,32})$'),
  reason      TEXT        NOT NULL
                CHECK (reason IN ('offensive', 'sexual_or_harassment', 'avatar_real_person',
                                  'misinformation', 'other')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT practice_circle_reports_once UNIQUE (user_id, target_key, reason)
);

ALTER TABLE public.practice_circle_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_reports FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS practice_circle_reports_created_idx
  ON public.practice_circle_reports (created_at DESC);
CREATE INDEX IF NOT EXISTS practice_circle_reports_user_created_idx
  ON public.practice_circle_reports (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 內部工具：只給下面的 definer 函式用，任何角色都不能直接呼叫
-- ---------------------------------------------------------------------------

-- 現在這個台北日的 00:00（台灣沒有日光節約時間）。每日上限都從這一刻算起（11.4）。
CREATE OR REPLACE FUNCTION public.practice_circle_taipei_day_start()
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (((pg_catalog.now() AT TIME ZONE 'Asia/Taipei')::DATE)::TIMESTAMP)
           AT TIME ZONE 'Asia/Taipei'
$$;

-- 貼文鍵對應的貼文已經 ready（她的貼文看 practice_moment_posts；生活圈貼文看
-- practice_circle_posts，而且發文時刻已經到）。格式不對回 FALSE。
CREATE OR REPLACE FUNCTION public.practice_circle_post_ready(p_post_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_parts TEXT[];
  v_date  DATE;
BEGIN
  v_parts := pg_catalog.regexp_match(
    p_post_key,
    '^([gc]):(practice_girl_[0-9]{3}|pb_[0-9]{3}|city_[a-z_]{1,32}):([0-9]{4}-[0-9]{2}-[0-9]{2}):([01])$'
  );
  IF v_parts IS NULL THEN
    RETURN FALSE;
  END IF;
  BEGIN
    v_date := v_parts[3]::DATE;
  EXCEPTION WHEN others THEN
    RETURN FALSE;
  END;

  IF v_parts[1] = 'g' THEN
    IF v_parts[2] !~ '^practice_girl_[0-9]{3}$' THEN
      RETURN FALSE;
    END IF;
    RETURN EXISTS (
      SELECT 1
      FROM public.practice_moment_posts AS mp
      WHERE mp.profile_id = v_parts[2]
        AND mp.post_date = v_date
        AND mp.slot = v_parts[4]::SMALLINT
        AND mp.status = 'ready'
    );
  END IF;

  IF v_parts[2] ~ '^practice_girl_' THEN
    RETURN FALSE;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.practice_circle_posts AS cp
    WHERE cp.author_id = v_parts[2]
      AND cp.post_date = v_date
      AND cp.slot = v_parts[4]::SMALLINT
      AND cp.status = 'ready'
      AND cp.posted_at <= pg_catalog.now()
  );
END;
$$;

-- 全域留言鍵 {post_key}#w{wave}.{n} 對應的留言存在：那一波 ready，編號在裡面。
CREATE OR REPLACE FUNCTION public.practice_circle_comment_ready(p_comment_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_parts TEXT[];
BEGIN
  v_parts := pg_catalog.regexp_match(
    p_comment_key,
    '^((g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01])#w([0-2])\.([1-9][0-9]{0,2})$'
  );
  IF v_parts IS NULL THEN
    RETURN FALSE;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.practice_circle_threads AS t,
         pg_catalog.jsonb_array_elements(t.comments) AS c(elem)
    WHERE t.post_key = v_parts[1]
      AND t.wave = v_parts[4]::SMALLINT
      AND t.status = 'ready'
      AND (c.elem ->> 'n') = (v_parts[5]::INTEGER)::TEXT
  );
END;
$$;

-- 分支節點 u:{uuid} 是這位使用者看得到的 AI 回覆：ready 的 reply、visible_at 已經到。
-- p_post_key 不是 NULL 時，還要在同一串。
CREATE OR REPLACE FUNCTION public.practice_circle_visible_ai_reply(
  p_user_id  UUID,
  p_node_ref TEXT,
  p_post_key TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_node_ref IS NULL
     OR p_node_ref !~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN FALSE;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.practice_circle_replies AS r
    WHERE r.id = pg_catalog.substr(p_node_ref, 3)::UUID
      AND r.user_id = p_user_id
      AND (p_post_key IS NULL OR r.post_key = p_post_key)
      AND r.author_kind <> 'user'
      AND r.action = 'reply'
      AND r.status = 'ready'
      AND r.visible_at <= pg_catalog.now()
  );
END;
$$;

-- 同一位使用者的寫入排隊（U1、U10）：額度與上限的「先數再寫」不會被並行請求繞過。
CREATE OR REPLACE FUNCTION public.practice_circle_lock_user(p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('practice_circle_user:' || p_user_id::TEXT, 0)
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 送出回覆（7.2）：寫使用者的列，同一筆交易依決策閘建 AI 的列
-- ---------------------------------------------------------------------------
-- p_ai_action：reply 建一筆 pending 的 AI 列（之後背景 reserve → 模型 → commit）；
-- like 建一筆 ready 的 AI 按讚（不叫模型）；ignore 不建（真人的沉默）。
CREATE OR REPLACE FUNCTION public.insert_practice_circle_user_reply(
  p_user_id        UUID,
  p_reply_id       UUID,
  p_post_key       TEXT,
  p_parent_ref     TEXT,
  p_body           TEXT,
  p_daily_quota    INTEGER,
  p_boundary       BOOLEAN,
  p_public_hostile BOOLEAN,
  p_ai_action      TEXT,
  p_ai_author_kind TEXT,
  p_ai_author_id   TEXT,
  p_ai_visible_at  TIMESTAMPTZ,
  p_ai_depth       INTEGER
)
RETURNS TABLE(inserted BOOLEAN, outcome TEXT, ai_reply_id UUID, replies_today INTEGER)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_existing  public.practice_circle_replies%ROWTYPE;
  v_day_start TIMESTAMPTZ;
  v_count     INTEGER;
  v_thread_ai INTEGER;
  v_ai_capped BOOLEAN;
  v_ai_id     UUID;
  v_now       TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: p_user_id is required';
  END IF;
  IF p_reply_id IS NULL THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: p_reply_id is required';
  END IF;
  IF p_post_key IS NULL
     OR p_post_key !~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$' THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_post_key';
  END IF;
  IF p_parent_ref IS NULL
     OR NOT (
       p_parent_ref = p_post_key
       OR (pg_catalog.starts_with(p_parent_ref, p_post_key)
           AND pg_catalog.substr(p_parent_ref, char_length(p_post_key) + 1)
               ~ '^#w[0-2]\.[1-9][0-9]{0,2}$')
       OR p_parent_ref ~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     ) THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_parent_ref';
  END IF;
  IF p_body IS NULL
     OR char_length(p_body) NOT BETWEEN 1 AND 140
     OR p_body <> pg_catalog.regexp_replace(p_body, '^[\s   -     　﻿]+|[\s   -     　﻿]+$', '', 'g') THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_body';
  END IF;
  IF p_daily_quota IS NULL OR p_daily_quota <= 0 OR p_daily_quota > 100 THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_daily_quota';
  END IF;
  IF p_boundary IS NULL OR p_public_hostile IS NULL THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: flags are required';
  END IF;
  IF p_ai_action IS NULL OR p_ai_action NOT IN ('reply', 'like', 'ignore') THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_ai_action';
  END IF;
  IF p_ai_action = 'ignore' THEN
    IF p_ai_author_kind IS NOT NULL OR p_ai_author_id IS NOT NULL
       OR p_ai_visible_at IS NOT NULL OR p_ai_depth IS NOT NULL THEN
      RAISE EXCEPTION 'insert_practice_circle_user_reply: ignore takes no AI fields';
    END IF;
  ELSE
    IF p_ai_author_kind IS NULL OR p_ai_author_kind NOT IN ('her', 'passerby', 'city') THEN
      RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_ai_author_kind';
    END IF;
    IF p_ai_author_id IS NULL
       OR (p_ai_author_kind = 'her' AND p_ai_author_id !~ '^practice_girl_[0-9]{3}$')
       OR (p_ai_author_kind = 'passerby' AND p_ai_author_id !~ '^pb_[0-9]{3}$')
       OR (p_ai_author_kind = 'city' AND p_ai_author_id !~ '^city_[a-z_]{1,32}$') THEN
      RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_ai_author_id';
    END IF;
    -- 她的 AI 回覆只在她自己貼文的分支（U4）。
    IF p_ai_author_kind = 'her'
       AND NOT pg_catalog.starts_with(p_post_key, 'g:' || p_ai_author_id || ':') THEN
      RAISE EXCEPTION 'insert_practice_circle_user_reply: her reply outside her own post';
    END IF;
    -- 時間窗等判重之後才檢查（見下面）；這裡只擋沒給。
    IF p_ai_visible_at IS NULL THEN
      RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_ai_visible_at';
    END IF;
    IF p_ai_depth IS NULL OR p_ai_depth < 0 OR p_ai_depth > 255 THEN
      RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_ai_depth';
    END IF;
  END IF;

  PERFORM public.practice_circle_lock_user(p_user_id);
  v_day_start := public.practice_circle_taipei_day_start();

  SELECT pg_catalog.count(*)::INTEGER INTO v_count
  FROM public.practice_circle_replies AS r
  WHERE r.user_id = p_user_id
    AND r.author_kind = 'user'
    AND r.created_at >= v_day_start;

  -- 同一個 id 重送（U2）：回原本那筆，不再寫、不再扣額度。
  SELECT r.* INTO v_existing
  FROM public.practice_circle_replies AS r
  WHERE r.id = p_reply_id;
  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM p_user_id OR v_existing.author_kind <> 'user' THEN
      RAISE EXCEPTION 'insert_practice_circle_user_reply: p_reply_id belongs to another row';
    END IF;
    SELECT r.id INTO v_ai_id
    FROM public.practice_circle_replies AS r
    WHERE r.user_id = p_user_id
      AND r.parent_ref = 'u:' || p_reply_id::TEXT
      AND r.author_kind <> 'user'
    ORDER BY r.created_at
    LIMIT 1;
    inserted := FALSE;
    outcome := 'duplicate';
    ai_reply_id := v_ai_id;
    replies_today := v_count;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 時間窗在判重之後：隔很久才重送同一個 id，也拿得回原本的結果，不會先被時間擋掉
  -- （#146 主審 P3）。新的回覆照樣要在容許的範圍內。
  IF p_ai_action <> 'ignore'
     AND (p_ai_visible_at < v_now - pg_catalog.make_interval(mins => 5)
          OR p_ai_visible_at > v_now + pg_catalog.make_interval(mins => 900)) THEN
    RAISE EXCEPTION 'insert_practice_circle_user_reply: invalid p_ai_visible_at';
  END IF;

  IF v_count >= p_daily_quota THEN
    inserted := FALSE;
    outcome := 'quota_exceeded';
    ai_reply_id := NULL;
    replies_today := v_count;
    RETURN NEXT;
    RETURN;
  END IF;

  IF NOT public.practice_circle_post_ready(p_post_key) THEN
    inserted := FALSE;
    outcome := 'post_not_found';
    ai_reply_id := NULL;
    replies_today := v_count;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 回覆對象存在（U3）：貼文本身已經驗過；全域留言要那一波 ready、編號在裡面；
  -- 分支節點要是自己這一串、已經看得到的 AI 回覆（不能回自己的回覆）。
  IF p_parent_ref <> p_post_key
     AND NOT (
       (pg_catalog.starts_with(p_parent_ref, p_post_key || '#')
         AND public.practice_circle_comment_ready(p_parent_ref))
       OR public.practice_circle_visible_ai_reply(p_user_id, p_parent_ref, p_post_key)
     ) THEN
    inserted := FALSE;
    outcome := 'parent_not_found';
    ai_reply_id := NULL;
    replies_today := v_count;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 同一串、同一位使用者、同一個台北日，AI 最多回 6 次（7.4）。數的是走模型的 AI 列
  -- （還在等、已經 commit、用完次數的都算；決策閘直接給的按讚不算）。滿了就照樣存使用者的
  -- 回覆、不建 AI 列，回 ai_capped（對方像真人一樣慢慢不回）。Edge 看不到還沒到顯示時刻的
  -- AI 列，所以由 DB 在同一把鎖底下數（預審 P2-2）。
  v_ai_capped := FALSE;
  IF p_ai_action = 'reply' THEN
    SELECT pg_catalog.count(*)::INTEGER INTO v_thread_ai
    FROM public.practice_circle_replies AS r
    WHERE r.user_id = p_user_id
      AND r.post_key = p_post_key
      AND r.author_kind <> 'user'
      AND r.created_at >= v_day_start
      AND (r.model IS NOT NULL OR r.status IN ('pending', 'exhausted'));
    v_ai_capped := v_thread_ai >= 6;
  END IF;

  INSERT INTO public.practice_circle_replies AS r (
    id, user_id, post_key, parent_ref, author_kind, body, status,
    boundary, public_hostile, created_at, updated_at
  ) VALUES (
    p_reply_id, p_user_id, p_post_key, p_parent_ref, 'user', p_body, 'posted',
    p_boundary, p_public_hostile, v_now, v_now
  );

  v_ai_id := NULL;
  IF p_ai_action = 'like' OR (p_ai_action = 'reply' AND NOT v_ai_capped) THEN
    v_ai_id := gen_random_uuid();
    INSERT INTO public.practice_circle_replies AS r (
      id, user_id, post_key, parent_ref, author_kind, author_id, status, action,
      depth, visible_at, created_at, updated_at
    ) VALUES (
      v_ai_id, p_user_id, p_post_key, 'u:' || p_reply_id::TEXT,
      p_ai_author_kind, p_ai_author_id,
      CASE WHEN p_ai_action = 'reply' THEN 'pending' ELSE 'ready' END,
      p_ai_action, p_ai_depth::SMALLINT, p_ai_visible_at, v_now, v_now
    );
  END IF;

  inserted := TRUE;
  outcome := CASE WHEN v_ai_capped THEN 'ai_capped' ELSE NULL END;
  ai_reply_id := v_ai_id;
  replies_today := v_count + 1;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- AI 回覆的認領、commit、release（U5–U7）
-- ---------------------------------------------------------------------------
-- p_count_user_usage：測試帳號不計 per-user 用量（同 reserve_practice_moment_slot 與
-- Edge 的 enforceModelRateLimit 對測試帳號的豁免）；其他帳號一律傳 TRUE。
CREATE OR REPLACE FUNCTION public.reserve_practice_circle_ai_reply(
  p_user_id          UUID,
  p_ai_reply_id      UUID,
  p_generation_token TEXT,
  p_minute_limit     INTEGER,
  p_daily_limit      INTEGER,
  p_count_user_usage BOOLEAN,
  p_lease_seconds    INTEGER DEFAULT 120
)
RETURNS TABLE(
  claimed       BOOLEAN,
  outcome       TEXT,
  attempt_count SMALLINT,
  -- 認領到時一併回生成要用的欄位（懶補不用再讀表；#146 主審 P3）；沒認領到都是 NULL。
  post_key      TEXT,
  parent_ref    TEXT,
  author_kind   TEXT,
  author_id     TEXT,
  depth         SMALLINT
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_circle_replies%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: p_user_id is required';
  END IF;
  IF p_ai_reply_id IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: p_ai_reply_id is required';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: invalid p_generation_token';
  END IF;
  IF p_minute_limit IS NULL OR p_minute_limit <= 0 OR p_minute_limit > 6 THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: invalid p_minute_limit';
  END IF;
  IF p_daily_limit IS NULL OR p_daily_limit <= 0 OR p_daily_limit > 60 THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: invalid p_daily_limit';
  END IF;
  IF p_count_user_usage IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: p_count_user_usage is required';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: invalid p_lease_seconds';
  END IF;

  SELECT r.* INTO v_row
  FROM public.practice_circle_replies AS r
  WHERE r.id = p_ai_reply_id
    AND r.user_id = p_user_id
    AND r.author_kind <> 'user'
  FOR UPDATE;

  IF NOT FOUND THEN
    claimed := FALSE;
    outcome := 'not_found';
    attempt_count := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_row.status <> 'pending' THEN
    claimed := FALSE;
    outcome := v_row.status;
    attempt_count := v_row.attempts;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_row.generation_token IS NOT NULL
     AND v_row.reserved_at + pg_catalog.make_interval(secs => p_lease_seconds) > v_now THEN
    claimed := FALSE;
    outcome := 'leased';
    attempt_count := v_row.attempts;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 接手一定要用新的 token（同 PR-4b 對 M1 的要求）：拿舊 token 接手，死掉的 worker 回來
  -- 就能用同一個 token commit。
  IF v_row.generation_token IS NOT NULL
     AND v_row.generation_token = p_generation_token THEN
    RAISE EXCEPTION 'reserve_practice_circle_ai_reply: generation token reused';
  END IF;

  -- 最後一次的租約過期（worker 中途死掉）：次數用完，這一則永遠不回（U6）。
  IF v_row.attempts >= 2 THEN
    UPDATE public.practice_circle_replies AS r
    SET status = 'exhausted',
        generation_token = NULL,
        reserved_at = NULL,
        updated_at = v_now
    WHERE r.id = p_ai_reply_id;
    claimed := FALSE;
    outcome := 'exhausted';
    attempt_count := v_row.attempts;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 真的認領到才計 per-user 用量；超限 RAISE，整筆 rollback（U5）。
  IF p_count_user_usage THEN
    PERFORM public.increment_model_usage(
      p_user_id, 'practice_circle_reply', p_minute_limit, p_daily_limit
    );
  END IF;

  UPDATE public.practice_circle_replies AS r
  SET attempts = v_row.attempts + 1,
      generation_token = p_generation_token,
      reserved_at = v_now,
      updated_at = v_now
  WHERE r.id = p_ai_reply_id;

  claimed := TRUE;
  outcome := NULL;
  attempt_count := v_row.attempts + 1;
  post_key := v_row.post_key;
  parent_ref := v_row.parent_ref;
  author_kind := v_row.author_kind;
  author_id := v_row.author_id;
  depth := v_row.depth;
  RETURN NEXT;
END;
$$;

-- 模型的決定：reply（有內文）→ ready；like → ready、沒有內文；ignore → skipped。
-- p_boundary：模型判定使用者這則回覆越界，記在使用者的列（10.1 的足跡要用）。
CREATE OR REPLACE FUNCTION public.commit_practice_circle_ai_reply(
  p_user_id          UUID,
  p_ai_reply_id      UUID,
  p_generation_token TEXT,
  p_action           TEXT,
  p_body             TEXT,
  p_boundary         BOOLEAN,
  p_model            TEXT
)
RETURNS TABLE(committed BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_circle_replies%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_user_id IS NULL OR p_ai_reply_id IS NULL THEN
    RAISE EXCEPTION 'commit_practice_circle_ai_reply: ids are required';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'commit_practice_circle_ai_reply: invalid p_generation_token';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('reply', 'like', 'ignore') THEN
    RAISE EXCEPTION 'commit_practice_circle_ai_reply: invalid p_action';
  END IF;
  IF p_action = 'reply' THEN
    IF p_body IS NULL
       OR char_length(p_body) NOT BETWEEN 1 AND 80
       OR p_body <> pg_catalog.regexp_replace(p_body, '^[\s   -     　﻿]+|[\s   -     　﻿]+$', '', 'g') THEN
      RAISE EXCEPTION 'commit_practice_circle_ai_reply: invalid p_body';
    END IF;
  ELSIF p_body IS NOT NULL THEN
    RAISE EXCEPTION 'commit_practice_circle_ai_reply: like and ignore take no body';
  END IF;
  IF p_boundary IS NULL THEN
    RAISE EXCEPTION 'commit_practice_circle_ai_reply: p_boundary is required';
  END IF;
  IF p_model IS NULL OR char_length(p_model) = 0 OR char_length(p_model) > 64 THEN
    RAISE EXCEPTION 'commit_practice_circle_ai_reply: invalid p_model';
  END IF;

  SELECT r.* INTO v_row
  FROM public.practice_circle_replies AS r
  WHERE r.id = p_ai_reply_id
    AND r.user_id = p_user_id
    AND r.author_kind <> 'user'
  FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'pending'
     OR v_row.generation_token IS NULL
     OR v_row.generation_token IS DISTINCT FROM p_generation_token THEN
    committed := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 晚到的 commit（懶補在顯示時刻過了才寫進來）從現在才看得到：visible_at 往後推到現在，
  -- 活動頁的未讀與排序才不會漏掉它。還沒到預定時刻就 commit 的，照預定時刻。
  UPDATE public.practice_circle_replies AS r
  SET action = p_action,
      status = CASE WHEN p_action = 'ignore' THEN 'skipped' ELSE 'ready' END,
      body = CASE WHEN p_action = 'reply' THEN p_body ELSE NULL END,
      visible_at = CASE
        WHEN p_action = 'ignore' THEN r.visible_at
        -- 用實際寫入的時刻，不用交易開始的時刻：commit 等鎖或做事的這段時間，使用者如果
        -- 剛好標了已讀，回覆的 visible_at 不會早於已讀時間而被跳過（#146 主審 P2）。
        ELSE GREATEST(r.visible_at, pg_catalog.clock_timestamp())
      END,
      model = p_model,
      generation_token = NULL,
      reserved_at = NULL,
      updated_at = v_now
  WHERE r.id = p_ai_reply_id;

  IF p_boundary THEN
    UPDATE public.practice_circle_replies AS r
    SET boundary = TRUE,
        updated_at = v_now
    WHERE r.id = pg_catalog.substr(v_row.parent_ref, 3)::UUID
      AND r.user_id = p_user_id
      AND r.author_kind = 'user';
  END IF;

  committed := TRUE;
  RETURN NEXT;
END;
$$;

-- 生成或驗證失敗時交還：不寫內文、不退 attempts、不退用量；次數用完就 exhausted（U6）。
CREATE OR REPLACE FUNCTION public.release_practice_circle_ai_reply(
  p_user_id          UUID,
  p_ai_reply_id      UUID,
  p_generation_token TEXT
)
RETURNS TABLE(released BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_circle_replies%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_ai_reply_id IS NULL THEN
    RAISE EXCEPTION 'release_practice_circle_ai_reply: ids are required';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'release_practice_circle_ai_reply: invalid p_generation_token';
  END IF;

  SELECT r.* INTO v_row
  FROM public.practice_circle_replies AS r
  WHERE r.id = p_ai_reply_id
    AND r.user_id = p_user_id
    AND r.author_kind <> 'user'
  FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'pending'
     OR v_row.generation_token IS NULL
     OR v_row.generation_token IS DISTINCT FROM p_generation_token THEN
    released := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.practice_circle_replies AS r
  SET status = CASE WHEN v_row.attempts >= 2 THEN 'exhausted' ELSE 'pending' END,
      generation_token = NULL,
      reserved_at = NULL,
      updated_at = pg_catalog.now()
  WHERE r.id = p_ai_reply_id;

  released := TRUE;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 讀取（U9）
-- ---------------------------------------------------------------------------

-- 使用者在這幾串的分支：自己的回覆全部，AI 只回 ready 而且已經看得到的（reply 與 like）。
CREATE OR REPLACE FUNCTION public.list_practice_circle_branch(
  p_user_id   UUID,
  p_post_keys TEXT[]
)
RETURNS TABLE(
  id          UUID,
  post_key    TEXT,
  parent_ref  TEXT,
  author_kind TEXT,
  author_id   TEXT,
  body        TEXT,
  action      TEXT,
  depth       SMALLINT,
  boundary    BOOLEAN,
  created_at  TIMESTAMPTZ,
  visible_at  TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_branch: p_user_id is required';
  END IF;
  -- 空陣列回空結果（同 M1 的 list_practice_circle_threads）。
  IF p_post_keys IS NOT NULL AND pg_catalog.cardinality(p_post_keys) = 0 THEN
    RETURN;
  END IF;
  IF p_post_keys IS NULL
     OR pg_catalog.array_ndims(p_post_keys) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_post_keys) > 100
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_post_keys) AS k(key)
       WHERE k.key IS NULL
          OR k.key !~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$'
     ) THEN
    RAISE EXCEPTION 'list_practice_circle_branch: invalid p_post_keys';
  END IF;

  RETURN QUERY
  SELECT r.id, r.post_key, r.parent_ref, r.author_kind, r.author_id, r.body,
         r.action, r.depth, r.boundary, r.created_at, r.visible_at
  FROM public.practice_circle_replies AS r
  WHERE r.user_id = p_user_id
    AND r.post_key = ANY (p_post_keys)
    AND (
      r.author_kind = 'user'
      OR (r.status = 'ready' AND r.visible_at <= pg_catalog.now())
    )
  ORDER BY r.created_at, r.id;
END;
$$;

-- 懶補（7.2）：這幾串裡還在等生成的 AI 回覆，附「現在能不能認領」與預定的顯示時刻，
-- 最早該出現的排前面（懶補先補它）。唯讀，Edge 之後還是要 reserve（同 M1 的
-- list_practice_circle_thread_states）。次數已經用完的不算能認領（它只會在 reserve 時轉成
-- exhausted，不必佔懶補的名額）。
CREATE OR REPLACE FUNCTION public.list_practice_circle_pending_ai_replies(
  p_user_id       UUID,
  p_post_keys     TEXT[],
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE(
  id            UUID,
  post_key      TEXT,
  attempt_count SMALLINT,
  claimable     BOOLEAN,
  visible_at    TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_pending_ai_replies: p_user_id is required';
  END IF;
  -- 空陣列回空結果（同 M1 的 list_practice_circle_threads）。
  IF p_post_keys IS NOT NULL AND pg_catalog.cardinality(p_post_keys) = 0 THEN
    RETURN;
  END IF;
  IF p_post_keys IS NULL
     OR pg_catalog.array_ndims(p_post_keys) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_post_keys) > 100
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_post_keys) AS k(key)
       WHERE k.key IS NULL
          OR k.key !~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$'
     ) THEN
    RAISE EXCEPTION 'list_practice_circle_pending_ai_replies: invalid p_post_keys';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'list_practice_circle_pending_ai_replies: invalid p_lease_seconds';
  END IF;

  RETURN QUERY
  SELECT r.id, r.post_key, r.attempts,
         (r.attempts < 2
           AND (r.generation_token IS NULL
                OR r.reserved_at + pg_catalog.make_interval(secs => p_lease_seconds)
                   <= pg_catalog.now())),
         r.visible_at
  FROM public.practice_circle_replies AS r
  WHERE r.user_id = p_user_id
    AND r.post_key = ANY (p_post_keys)
    AND r.author_kind <> 'user'
    AND r.status = 'pending'
  ORDER BY r.visible_at, r.id;
END;
$$;

-- 足跡記憶（第 10 節）：這位使用者對這位她在 p_since 之後的公開互動，最多 30 筆。越界的
-- 排最前面（10.1 的第一優先，不會因為比較舊被擠掉），其餘新的在前。
-- reply：他在她貼文底下的回覆，附他回的對象（parent_ref）與對象是誰（parent_author_kind：
-- 回貼文本身算 her；回留言看那則留言的作者；回分支節點看那則 AI 回覆的作者），分得出是
-- 回她還是回路人；再附她看得到的回應（reply 的內文、like，或 ignore），還沒生成或還沒到
-- 顯示時刻的回應當成沒有。
-- like：他按了她貼文的讚。
CREATE OR REPLACE FUNCTION public.list_practice_circle_footprint(
  p_user_id    UUID,
  p_profile_id TEXT,
  p_since      TIMESTAMPTZ
)
RETURNS TABLE(
  kind               TEXT,
  post_key           TEXT,
  parent_ref         TEXT,
  parent_author_kind TEXT,
  occurred_at        TIMESTAMPTZ,
  user_body          TEXT,
  her_action         TEXT,
  her_body           TEXT,
  boundary           BOOLEAN
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prefix TEXT;
  v_now    TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_footprint: p_user_id is required';
  END IF;
  IF p_profile_id IS NULL OR p_profile_id !~ '^practice_girl_[0-9]{3}$' THEN
    RAISE EXCEPTION 'list_practice_circle_footprint: invalid p_profile_id';
  END IF;
  IF p_since IS NULL
     OR p_since < v_now - pg_catalog.make_interval(days => 8)
     OR p_since > v_now THEN
    RAISE EXCEPTION 'list_practice_circle_footprint: invalid p_since';
  END IF;
  v_prefix := 'g:' || p_profile_id || ':';

  RETURN QUERY
  SELECT f.kind, f.post_key, f.parent_ref, f.parent_author_kind, f.occurred_at, f.user_body,
         f.her_action, f.her_body, f.boundary
  FROM (
    SELECT 'reply'::TEXT AS kind,
           u.post_key,
           u.parent_ref,
           CASE
             WHEN u.parent_ref = u.post_key THEN 'her'::TEXT
             WHEN pg_catalog.starts_with(u.parent_ref, 'u:') THEN (
               SELECT n.author_kind
               FROM public.practice_circle_replies AS n
               WHERE n.user_id = p_user_id
                 AND n.id = CASE
                              WHEN pg_catalog.starts_with(u.parent_ref, 'u:')
                                THEN pg_catalog.substr(u.parent_ref, 3)::UUID
                            END
             )
             ELSE (
               SELECT c.elem ->> 'author_kind'
               FROM public.practice_circle_threads AS t,
                    pg_catalog.jsonb_array_elements(t.comments) AS c(elem)
               WHERE t.post_key = u.post_key
                 AND t.wave = (pg_catalog.regexp_match(
                       u.parent_ref, '#w([0-2])\.([1-9][0-9]{0,2})$'))[1]::SMALLINT
                 AND (c.elem ->> 'n') = (pg_catalog.regexp_match(
                       u.parent_ref, '#w([0-2])\.([1-9][0-9]{0,2})$'))[2]
               LIMIT 1
             )
           END AS parent_author_kind,
           u.created_at AS occurred_at,
           u.body AS user_body,
           h.action AS her_action,
           h.body AS her_body,
           u.boundary
    FROM public.practice_circle_replies AS u
    LEFT JOIN LATERAL (
      SELECT a.action, a.body
      FROM public.practice_circle_replies AS a
      WHERE a.user_id = p_user_id
        AND a.parent_ref = 'u:' || u.id::TEXT
        AND a.author_kind = 'her'
        AND a.author_id = p_profile_id
        AND a.status IN ('ready', 'skipped')
        AND a.visible_at <= v_now
      ORDER BY a.created_at
      LIMIT 1
    ) AS h ON TRUE
    WHERE u.user_id = p_user_id
      AND u.author_kind = 'user'
      AND pg_catalog.starts_with(u.post_key, v_prefix)
      AND u.created_at >= p_since
    UNION ALL
    SELECT 'like'::TEXT AS kind,
           l.target_key AS post_key,
           NULL::TEXT AS parent_ref,
           NULL::TEXT AS parent_author_kind,
           l.created_at AS occurred_at,
           NULL::TEXT AS user_body,
           NULL::TEXT AS her_action,
           NULL::TEXT AS her_body,
           FALSE AS boundary
    FROM public.practice_circle_likes AS l
    WHERE l.user_id = p_user_id
      AND l.target_kind = 'post'
      AND pg_catalog.starts_with(l.target_key, v_prefix)
      AND l.created_at >= p_since
  ) AS f
  ORDER BY f.boundary DESC, f.occurred_at DESC
  LIMIT 30;
END;
$$;

-- 活動頁（8.5）：AI 回你、AI 按你讚，依顯示時刻新的在前；keyset 游標 (visible_at, id)。
-- 靜音的帳號不列（跟未讀數一致）。
CREATE OR REPLACE FUNCTION public.list_practice_circle_activity(
  p_user_id           UUID,
  p_before_visible_at TIMESTAMPTZ,
  p_before_id         UUID,
  p_limit             INTEGER
)
RETURNS TABLE(
  id          UUID,
  post_key    TEXT,
  parent_ref  TEXT,
  author_kind TEXT,
  author_id   TEXT,
  action      TEXT,
  body        TEXT,
  visible_at  TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_activity: p_user_id is required';
  END IF;
  IF (p_before_visible_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'list_practice_circle_activity: cursor needs both parts';
  END IF;
  IF p_limit IS NULL OR p_limit <= 0 OR p_limit > 50 THEN
    RAISE EXCEPTION 'list_practice_circle_activity: invalid p_limit';
  END IF;

  RETURN QUERY
  SELECT r.id, r.post_key, r.parent_ref, r.author_kind, r.author_id, r.action, r.body,
         r.visible_at
  FROM public.practice_circle_replies AS r
  WHERE r.user_id = p_user_id
    AND r.author_kind <> 'user'
    AND r.status = 'ready'
    AND r.visible_at <= pg_catalog.now()
    AND NOT EXISTS (
      SELECT 1 FROM public.practice_circle_user_state AS s
      WHERE s.user_id = p_user_id
        AND s.muted_authors @> pg_catalog.jsonb_build_array(r.author_id)
    )
    AND (p_before_visible_at IS NULL
         OR (r.visible_at, r.id) < (p_before_visible_at, p_before_id))
  ORDER BY r.visible_at DESC, r.id DESC
  LIMIT p_limit;
END;
$$;

-- 這位使用者按過讚的對象（8.4、8.5 的 likedByMe）：從給的鍵裡挑出按過的。一次最多 500 個鍵
-- （一頁貼文加上一串的留言與分支節點都放得下）；空陣列回空結果。
CREATE OR REPLACE FUNCTION public.list_practice_circle_likes(
  p_user_id     UUID,
  p_target_keys TEXT[]
)
RETURNS TABLE(target_key TEXT, target_kind TEXT)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_likes: p_user_id is required';
  END IF;
  IF p_target_keys IS NOT NULL AND pg_catalog.cardinality(p_target_keys) = 0 THEN
    RETURN;
  END IF;
  IF p_target_keys IS NULL
     OR pg_catalog.array_ndims(p_target_keys) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_target_keys) > 500
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_target_keys) AS k(key)
       WHERE k.key IS NULL
          OR NOT (
            k.key ~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01](#w[0-2]\.[1-9][0-9]{0,2})?$'
            OR k.key ~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          )
     ) THEN
    RAISE EXCEPTION 'list_practice_circle_likes: invalid p_target_keys';
  END IF;

  RETURN QUERY
  SELECT l.target_key, l.target_kind
  FROM public.practice_circle_likes AS l
  WHERE l.user_id = p_user_id
    AND l.target_key = ANY (p_target_keys)
  ORDER BY l.target_key;
END;
$$;

-- 這位使用者最近按讚與回覆過的貼文（8.1 的互動話題加權：近 14 天，DB 容許到 15 天），新的在前、
-- 最多 500 筆。留言與分支節點的讚換成它所在的那則貼文；話題由 Edge 依貼文去對。
CREATE OR REPLACE FUNCTION public.list_practice_circle_interactions(
  p_user_id UUID,
  p_since   TIMESTAMPTZ
)
RETURNS TABLE(kind TEXT, post_key TEXT, occurred_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_interactions: p_user_id is required';
  END IF;
  IF p_since IS NULL
     OR p_since < v_now - pg_catalog.make_interval(days => 15)
     OR p_since > v_now THEN
    RAISE EXCEPTION 'list_practice_circle_interactions: invalid p_since';
  END IF;

  RETURN QUERY
  SELECT i.kind, i.post_key, i.occurred_at
  FROM (
    SELECT 'reply'::TEXT AS kind, r.post_key, r.created_at AS occurred_at
    FROM public.practice_circle_replies AS r
    WHERE r.user_id = p_user_id
      AND r.author_kind = 'user'
      AND r.created_at >= p_since
    UNION ALL
    SELECT 'like'::TEXT AS kind,
           CASE
             WHEN l.target_kind = 'post' THEN l.target_key
             WHEN l.target_kind = 'comment' THEN pg_catalog.split_part(l.target_key, '#', 1)
             ELSE n.post_key
           END AS post_key,
           l.created_at AS occurred_at
    FROM public.practice_circle_likes AS l
    -- 轉型包在 CASE 裡：ON 的條件誰先算 SQL 不保證，換成 Hash Join 時貼文與留言的鍵也會被
    -- 轉成 UUID 而整支報錯（#146 主審 P2）。CASE 保證只有分支節點的鍵才轉型。
    LEFT JOIN public.practice_circle_replies AS n
      ON l.target_kind = 'reply'
     AND n.user_id = p_user_id
     AND n.id = CASE
                  WHEN l.target_kind = 'reply'
                    THEN pg_catalog.substr(l.target_key, 3)::UUID
                END
    WHERE l.user_id = p_user_id
      AND l.created_at >= p_since
  ) AS i
  WHERE i.post_key IS NOT NULL
  ORDER BY i.occurred_at DESC
  LIMIT 500;
END;
$$;

-- ---------------------------------------------------------------------------
-- 使用者狀態
-- ---------------------------------------------------------------------------

-- 讀狀態；沒有列時回預設值。unread_activity：看得到、比 activity_seen_at 新、不是靜音帳號的
-- AI 回應數；replies_today：今天（台北日）已經送出的回覆數。
CREATE OR REPLACE FUNCTION public.get_practice_circle_user_state(p_user_id UUID)
RETURNS TABLE(
  activity_seen_at TIMESTAMPTZ,
  intro_seen_at    TIMESTAMPTZ,
  muted_authors    JSONB,
  muted_topics     JSONB,
  unread_activity  INTEGER,
  replies_today    INTEGER
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state public.practice_circle_user_state%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'get_practice_circle_user_state: p_user_id is required';
  END IF;

  SELECT s.* INTO v_state
  FROM public.practice_circle_user_state AS s
  WHERE s.user_id = p_user_id;

  activity_seen_at := v_state.activity_seen_at;
  intro_seen_at := v_state.intro_seen_at;
  muted_authors := COALESCE(v_state.muted_authors, '[]'::JSONB);
  muted_topics := COALESCE(v_state.muted_topics, '[]'::JSONB);
  SELECT pg_catalog.count(*)::INTEGER INTO unread_activity
  FROM public.practice_circle_replies AS r
  WHERE r.user_id = p_user_id
    AND r.author_kind <> 'user'
    AND r.status = 'ready'
    AND r.visible_at <= pg_catalog.now()
    AND (v_state.activity_seen_at IS NULL OR r.visible_at > v_state.activity_seen_at)
    AND NOT (COALESCE(v_state.muted_authors, '[]'::JSONB)
             @> pg_catalog.jsonb_build_array(r.author_id));
  -- 今天（台北日）已經送了幾則：App 送出前就能顯示額度用完（D8、11.4）。
  SELECT pg_catalog.count(*)::INTEGER INTO replies_today
  FROM public.practice_circle_replies AS r
  WHERE r.user_id = p_user_id
    AND r.author_kind = 'user'
    AND r.created_at >= public.practice_circle_taipei_day_start();
  RETURN NEXT;
END;
$$;

-- 活動頁看到哪裡（只往後推，不倒退）與說明卡看過了（只記第一次）。
CREATE OR REPLACE FUNCTION public.mark_practice_circle_seen(
  p_user_id          UUID,
  p_activity_seen_at TIMESTAMPTZ,
  p_intro_seen       BOOLEAN
)
RETURNS TABLE(updated BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'mark_practice_circle_seen: p_user_id is required';
  END IF;
  IF p_intro_seen IS NULL THEN
    RAISE EXCEPTION 'mark_practice_circle_seen: p_intro_seen is required';
  END IF;
  IF p_activity_seen_at IS NOT NULL
     AND p_activity_seen_at > v_now + pg_catalog.make_interval(mins => 5) THEN
    RAISE EXCEPTION 'mark_practice_circle_seen: invalid p_activity_seen_at';
  END IF;

  INSERT INTO public.practice_circle_user_state AS s (
    user_id, activity_seen_at, intro_seen_at, updated_at
  ) VALUES (
    p_user_id,
    -- 最多記到現在：時鐘差容許的未來 5 分鐘內新出現的回覆，不會直接算已讀（#146 主審 P2）。
    -- 不能直接寫 LEAST：它會略過 NULL，只標說明卡時就會被記成全部已讀。
    CASE
      WHEN p_activity_seen_at IS NULL THEN NULL
      ELSE LEAST(p_activity_seen_at, v_now)
    END,
    CASE WHEN p_intro_seen THEN v_now ELSE NULL END,
    v_now
  )
  ON CONFLICT (user_id) DO UPDATE
    SET activity_seen_at = CASE
          WHEN EXCLUDED.activity_seen_at IS NULL THEN s.activity_seen_at
          WHEN s.activity_seen_at IS NULL THEN EXCLUDED.activity_seen_at
          ELSE GREATEST(s.activity_seen_at, EXCLUDED.activity_seen_at)
        END,
        intro_seen_at = COALESCE(s.intro_seen_at, EXCLUDED.intro_seen_at),
        updated_at = v_now;

  updated := TRUE;
  RETURN NEXT;
END;
$$;

-- 靜音與取消靜音（D14、D24）：author 是帳號 id，topic 是領域代碼。冪等。
CREATE OR REPLACE FUNCTION public.set_practice_circle_mute(
  p_user_id UUID,
  p_kind    TEXT,
  p_value   TEXT,
  p_muted   BOOLEAN
)
RETURNS TABLE(muted BOOLEAN, changed BOOLEAN, outcome TEXT)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state public.practice_circle_user_state%ROWTYPE;
  v_list  JSONB;
  v_has   BOOLEAN;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'set_practice_circle_mute: p_user_id is required';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('author', 'topic') THEN
    RAISE EXCEPTION 'set_practice_circle_mute: invalid p_kind';
  END IF;
  IF p_value IS NULL
     OR (p_kind = 'author'
         AND p_value !~ '^(practice_girl_[0-9]{3}|pb_[0-9]{3}|city_[a-z_]{1,32})$')
     OR (p_kind = 'topic' AND p_value !~ '^D(0[1-9]|1[0-9]|2[0-4])$') THEN
    RAISE EXCEPTION 'set_practice_circle_mute: invalid p_value';
  END IF;
  IF p_muted IS NULL THEN
    RAISE EXCEPTION 'set_practice_circle_mute: p_muted is required';
  END IF;

  INSERT INTO public.practice_circle_user_state AS s (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT s.* INTO v_state
  FROM public.practice_circle_user_state AS s
  WHERE s.user_id = p_user_id
  FOR UPDATE;

  v_list := CASE WHEN p_kind = 'author' THEN v_state.muted_authors ELSE v_state.muted_topics END;
  v_has := v_list @> pg_catalog.jsonb_build_array(p_value);

  IF p_muted = v_has THEN
    muted := v_has;
    changed := FALSE;
    outcome := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_muted THEN
    IF p_kind = 'author' AND pg_catalog.jsonb_array_length(v_list) >= 200 THEN
      muted := FALSE;
      changed := FALSE;
      outcome := 'cap_reached';
      RETURN NEXT;
      RETURN;
    END IF;
    v_list := v_list || pg_catalog.jsonb_build_array(p_value);
  ELSE
    SELECT COALESCE(pg_catalog.jsonb_agg(e.elem ORDER BY e.ord), '[]'::JSONB) INTO v_list
    FROM pg_catalog.jsonb_array_elements(v_list) WITH ORDINALITY AS e(elem, ord)
    WHERE e.elem <> pg_catalog.to_jsonb(p_value);
  END IF;

  IF p_kind = 'author' THEN
    UPDATE public.practice_circle_user_state AS s
    SET muted_authors = v_list, updated_at = pg_catalog.now()
    WHERE s.user_id = p_user_id;
  ELSE
    UPDATE public.practice_circle_user_state AS s
    SET muted_topics = v_list, updated_at = pg_catalog.now()
    WHERE s.user_id = p_user_id;
  END IF;

  muted := p_muted;
  changed := TRUE;
  outcome := NULL;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 按讚（7.1）與回報（D14）
-- ---------------------------------------------------------------------------

-- 按讚與取消讚，冪等。按讚時對象要存在（貼文 ready、留言那一波 ready、分支節點是自己
-- 看得到的 AI 回覆）；取消讚不看對象（對象不見了也能取消）。
CREATE OR REPLACE FUNCTION public.set_practice_circle_like(
  p_user_id     UUID,
  p_target_key  TEXT,
  p_target_kind TEXT,
  p_liked       BOOLEAN
)
RETURNS TABLE(liked BOOLEAN, changed BOOLEAN, outcome TEXT)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_count INTEGER;
  v_rows  INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'set_practice_circle_like: p_user_id is required';
  END IF;
  IF p_target_kind IS NULL OR p_target_kind NOT IN ('post', 'comment', 'reply') THEN
    RAISE EXCEPTION 'set_practice_circle_like: invalid p_target_kind';
  END IF;
  IF p_target_key IS NULL
     OR (p_target_kind = 'post'
         AND p_target_key !~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$')
     OR (p_target_kind = 'comment'
         AND p_target_key !~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]#w[0-2]\.[1-9][0-9]{0,2}$')
     OR (p_target_kind = 'reply'
         AND p_target_key !~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RAISE EXCEPTION 'set_practice_circle_like: invalid p_target_key';
  END IF;
  IF p_liked IS NULL THEN
    RAISE EXCEPTION 'set_practice_circle_like: p_liked is required';
  END IF;

  PERFORM public.practice_circle_lock_user(p_user_id);

  IF NOT p_liked THEN
    DELETE FROM public.practice_circle_likes AS l
    WHERE l.user_id = p_user_id AND l.target_key = p_target_key;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    liked := FALSE;
    changed := v_rows > 0;
    outcome := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.practice_circle_likes AS l
    WHERE l.user_id = p_user_id AND l.target_key = p_target_key
  ) THEN
    liked := TRUE;
    changed := FALSE;
    outcome := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF NOT (
    (p_target_kind = 'post' AND public.practice_circle_post_ready(p_target_key))
    OR (p_target_kind = 'comment' AND public.practice_circle_comment_ready(p_target_key))
    OR (p_target_kind = 'reply'
        AND public.practice_circle_visible_ai_reply(p_user_id, p_target_key, NULL))
  ) THEN
    liked := FALSE;
    changed := FALSE;
    outcome := 'target_not_found';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT pg_catalog.count(*)::INTEGER INTO v_count
  FROM public.practice_circle_likes AS l
  WHERE l.user_id = p_user_id
    AND l.created_at >= public.practice_circle_taipei_day_start();
  IF v_count >= 500 THEN
    liked := FALSE;
    changed := FALSE;
    outcome := 'cap_reached';
    RETURN NEXT;
    RETURN;
  END IF;

  INSERT INTO public.practice_circle_likes AS l (user_id, target_key, target_kind)
  VALUES (p_user_id, p_target_key, p_target_kind);

  liked := TRUE;
  changed := TRUE;
  outcome := NULL;
  RETURN NEXT;
END;
$$;

-- 回報 AI 內容。同一個對象、同一個原因只記一次（重複回 duplicate）；每天最多 50 則。
-- 分支節點只收自己看得到的 AI 回覆；貼文、留言、帳號只驗格式（內容可能已經不在 feed）。
CREATE OR REPLACE FUNCTION public.insert_practice_circle_report(
  p_user_id    UUID,
  p_target_key TEXT,
  p_reason     TEXT
)
RETURNS TABLE(reported BOOLEAN, outcome TEXT)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'insert_practice_circle_report: p_user_id is required';
  END IF;
  IF p_target_key IS NULL
     OR NOT (
       p_target_key ~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01](#w[0-2]\.[1-9][0-9]{0,2})?$'
       OR p_target_key ~ '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR p_target_key ~ '^(practice_girl_[0-9]{3}|pb_[0-9]{3}|city_[a-z_]{1,32})$'
     ) THEN
    RAISE EXCEPTION 'insert_practice_circle_report: invalid p_target_key';
  END IF;
  IF p_reason IS NULL
     OR p_reason NOT IN ('offensive', 'sexual_or_harassment', 'avatar_real_person',
                         'misinformation', 'other') THEN
    RAISE EXCEPTION 'insert_practice_circle_report: invalid p_reason';
  END IF;

  PERFORM public.practice_circle_lock_user(p_user_id);

  IF pg_catalog.starts_with(p_target_key, 'u:')
     AND NOT public.practice_circle_visible_ai_reply(p_user_id, p_target_key, NULL) THEN
    reported := FALSE;
    outcome := 'target_not_found';
    RETURN NEXT;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.practice_circle_reports AS rp
    WHERE rp.user_id = p_user_id
      AND rp.target_key = p_target_key
      AND rp.reason = p_reason
  ) THEN
    reported := FALSE;
    outcome := 'duplicate';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT pg_catalog.count(*)::INTEGER INTO v_count
  FROM public.practice_circle_reports AS rp
  WHERE rp.user_id = p_user_id
    AND rp.created_at >= public.practice_circle_taipei_day_start();
  IF v_count >= 50 THEN
    reported := FALSE;
    outcome := 'cap_reached';
    RETURN NEXT;
    RETURN;
  END IF;

  INSERT INTO public.practice_circle_reports AS rp (user_id, target_key, reason)
  VALUES (p_user_id, p_target_key, p_reason);

  reported := TRUE;
  outcome := NULL;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 權限：一律 service_role only（client 永遠經 Edge），最後才切成 definer
-- ---------------------------------------------------------------------------
-- 內部工具：誰都不能直接呼叫，只有下面的 definer 函式（以擁有者身分）用得到。
REVOKE ALL ON FUNCTION public.practice_circle_taipei_day_start() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.practice_circle_taipei_day_start() FROM anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.practice_circle_post_ready(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.practice_circle_post_ready(TEXT) FROM anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.practice_circle_comment_ready(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.practice_circle_comment_ready(TEXT) FROM anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.practice_circle_visible_ai_reply(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.practice_circle_visible_ai_reply(UUID, TEXT, TEXT) FROM anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.practice_circle_lock_user(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.practice_circle_lock_user(UUID) FROM anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.insert_practice_circle_user_reply(
  UUID, UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_practice_circle_user_reply(
  UUID, UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_practice_circle_user_reply(
  UUID, UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER
) TO service_role;
ALTER FUNCTION public.insert_practice_circle_user_reply(
  UUID, UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.reserve_practice_circle_ai_reply(
  UUID, UUID, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_practice_circle_ai_reply(
  UUID, UUID, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_practice_circle_ai_reply(
  UUID, UUID, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER
) TO service_role;
ALTER FUNCTION public.reserve_practice_circle_ai_reply(
  UUID, UUID, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.commit_practice_circle_ai_reply(
  UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commit_practice_circle_ai_reply(
  UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_practice_circle_ai_reply(
  UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT
) TO service_role;
ALTER FUNCTION public.commit_practice_circle_ai_reply(
  UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.release_practice_circle_ai_reply(UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_practice_circle_ai_reply(UUID, UUID, TEXT) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_practice_circle_ai_reply(UUID, UUID, TEXT) TO service_role;
ALTER FUNCTION public.release_practice_circle_ai_reply(UUID, UUID, TEXT) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_branch(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_branch(UUID, TEXT[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_branch(UUID, TEXT[]) TO service_role;
ALTER FUNCTION public.list_practice_circle_branch(UUID, TEXT[]) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_pending_ai_replies(UUID, TEXT[], INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_pending_ai_replies(UUID, TEXT[], INTEGER) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_pending_ai_replies(UUID, TEXT[], INTEGER) TO service_role;
ALTER FUNCTION public.list_practice_circle_pending_ai_replies(UUID, TEXT[], INTEGER) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_footprint(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_footprint(UUID, TEXT, TIMESTAMPTZ) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_footprint(UUID, TEXT, TIMESTAMPTZ) TO service_role;
ALTER FUNCTION public.list_practice_circle_footprint(UUID, TEXT, TIMESTAMPTZ) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_activity(UUID, TIMESTAMPTZ, UUID, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_activity(UUID, TIMESTAMPTZ, UUID, INTEGER) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_activity(UUID, TIMESTAMPTZ, UUID, INTEGER) TO service_role;
ALTER FUNCTION public.list_practice_circle_activity(UUID, TIMESTAMPTZ, UUID, INTEGER) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_likes(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_likes(UUID, TEXT[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_likes(UUID, TEXT[]) TO service_role;
ALTER FUNCTION public.list_practice_circle_likes(UUID, TEXT[]) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_interactions(UUID, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_interactions(UUID, TIMESTAMPTZ) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_interactions(UUID, TIMESTAMPTZ) TO service_role;
ALTER FUNCTION public.list_practice_circle_interactions(UUID, TIMESTAMPTZ) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.get_practice_circle_user_state(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_practice_circle_user_state(UUID) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_practice_circle_user_state(UUID) TO service_role;
ALTER FUNCTION public.get_practice_circle_user_state(UUID) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.mark_practice_circle_seen(UUID, TIMESTAMPTZ, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_practice_circle_seen(UUID, TIMESTAMPTZ, BOOLEAN) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_practice_circle_seen(UUID, TIMESTAMPTZ, BOOLEAN) TO service_role;
ALTER FUNCTION public.mark_practice_circle_seen(UUID, TIMESTAMPTZ, BOOLEAN) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.set_practice_circle_mute(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_practice_circle_mute(UUID, TEXT, TEXT, BOOLEAN) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_practice_circle_mute(UUID, TEXT, TEXT, BOOLEAN) TO service_role;
ALTER FUNCTION public.set_practice_circle_mute(UUID, TEXT, TEXT, BOOLEAN) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.set_practice_circle_like(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_practice_circle_like(UUID, TEXT, TEXT, BOOLEAN) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_practice_circle_like(UUID, TEXT, TEXT, BOOLEAN) TO service_role;
ALTER FUNCTION public.set_practice_circle_like(UUID, TEXT, TEXT, BOOLEAN) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.insert_practice_circle_report(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_practice_circle_report(UUID, TEXT, TEXT) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_practice_circle_report(UUID, TEXT, TEXT) TO service_role;
ALTER FUNCTION public.insert_practice_circle_report(UUID, TEXT, TEXT) SECURITY DEFINER;

COMMENT ON TABLE public.practice_circle_replies
IS 'Per-user practice circle branches: the user''s own replies (raw text, D9) and AI replies to them. Visible only to that user; deleted with the account (FK cascade); 30-day retention arrives in M3.';
COMMENT ON TABLE public.practice_circle_likes
IS 'Per-user likes on circle posts, global comments and AI replies in the user''s own branches. Likes never call a model.';
COMMENT ON TABLE public.practice_circle_user_state
IS 'Per-user circle state: activity seen marker, intro card seen marker, muted authors (max 200) and muted topic domains.';
COMMENT ON TABLE public.practice_circle_reports
IS 'User reports on AI circle content with a fixed reason list, reviewed manually each week. One row per user, target and reason.';
COMMENT ON FUNCTION public.insert_practice_circle_user_reply(UUID, UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER)
IS 'Stores one user reply under the Taipei-day quota (posted replies, hard cap 100) and, per the decision gate, a pending AI reply or an AI like in the same transaction. At most 6 model-path AI replies per thread, user and Taipei day (ai_capped). Replaying the same reply id is idempotent.';
COMMENT ON FUNCTION public.reserve_practice_circle_ai_reply(UUID, UUID, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER)
IS 'Leases one pending AI reply. Only a real claim increments attempts and, unless the caller is a test account, the practice_circle_reply per-user rate limit, in the same transaction; a rate limit error rolls the claim back. A takeover must use a fresh token. A successful claim also returns the post key, parent, author and depth the generation needs.';
COMMENT ON FUNCTION public.commit_practice_circle_ai_reply(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT)
IS 'Token-fenced commit of the model decision: reply (with body) or like becomes ready and visible no earlier than the actual write time, ignore becomes skipped. A boundary verdict is recorded on the user''s reply.';
COMMENT ON FUNCTION public.release_practice_circle_ai_reply(UUID, UUID, TEXT)
IS 'Token-fenced release after a failed generation. Never writes a body, never refunds attempts or usage; the second failure makes the row exhausted.';
COMMENT ON FUNCTION public.list_practice_circle_branch(UUID, TEXT[])
IS 'Reads one user''s branch rows for up to 100 posts: all of the user''s replies, and AI rows only when ready and visible.';
COMMENT ON FUNCTION public.list_practice_circle_pending_ai_replies(UUID, TEXT[], INTEGER)
IS 'Read-only list of pending AI replies for up to 100 posts, earliest scheduled visibility first, with whether each is claimable now; Edge still has to reserve afterwards.';
COMMENT ON FUNCTION public.list_practice_circle_footprint(UUID, TEXT, TIMESTAMPTZ)
IS 'Footprint memory input: one user''s public interactions with her posts since a time within the last 8 days, boundary rows first then newest, at most 30 rows, with the parent each reply addressed and who wrote that parent. Her responses count only once visible.';
COMMENT ON FUNCTION public.list_practice_circle_activity(UUID, TIMESTAMPTZ, UUID, INTEGER)
IS 'Activity page: visible AI replies and likes from unmuted authors for one user, newest first, with a (visible_at, id) keyset cursor.';
COMMENT ON FUNCTION public.list_practice_circle_likes(UUID, TEXT[])
IS 'Returns which of up to 500 given post, comment or branch node keys one user has liked (likedByMe).';
COMMENT ON FUNCTION public.list_practice_circle_interactions(UUID, TIMESTAMPTZ)
IS 'Posts one user liked or replied to since a time within the last 15 days, newest first, at most 500 rows; comment and branch node likes map to their post.';
COMMENT ON FUNCTION public.get_practice_circle_user_state(UUID)
IS 'Reads one user''s circle state with defaults, the number of visible AI responses from unmuted authors newer than the activity seen marker, and today''s (Taipei day) sent replies.';
COMMENT ON FUNCTION public.mark_practice_circle_seen(UUID, TIMESTAMPTZ, BOOLEAN)
IS 'Moves the activity seen marker forward only and records the first time the intro card was seen.';
COMMENT ON FUNCTION public.set_practice_circle_mute(UUID, TEXT, TEXT, BOOLEAN)
IS 'Idempotent mute or unmute of an author id or a topic domain; at most 200 muted authors.';
COMMENT ON FUNCTION public.set_practice_circle_like(UUID, TEXT, TEXT, BOOLEAN)
IS 'Idempotent like or unlike. Liking needs an existing target and stays under 500 likes per Taipei day; unliking always works.';
COMMENT ON FUNCTION public.insert_practice_circle_report(UUID, TEXT, TEXT)
IS 'Records one report with a fixed reason, once per user, target and reason, at most 50 per Taipei day.';

NOTIFY pgrst, 'reload schema';
