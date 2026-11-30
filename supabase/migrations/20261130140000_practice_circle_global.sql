-- 練習室生活圈的全域資料層（migration M1，PR-3，純加法）。
--
-- 設計來源：docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md
--   §5.2（全域表與 RPC）、§11.1（每日上限）、§4A.7（審稿帳本）、§4A.9（爆文），
--   M1 實作定案見同一份規格的修訂十三。
-- TS 側常數：supabase/functions/practice-chat/circle_db_contract.ts（兩邊雙向比對）。
--
-- 這裡每一張表都是「全域」的：路人、城市帳號的貼文與每則貼文的留言串，所有使用者
-- 讀到的是同一份。因此沒有任何使用者欄位，也永遠不得寫入使用者的對話、暱稱、回覆
-- 或記憶（規格 12.3 的牆；使用者自己的分支在 M2 的 per-user 表）。
--
-- 不變式（契約測試逐條釘死）：
--   I1  全站每日認領次數由 DB 強制：practice_circle_daily_ledger 的 CHECK 鎖死
--       貼文 132、留言串 400、審稿 200；Edge 傳的 p_daily_cap 超過硬上限就直接拒絕。
--   I2  帳本只在「真的認領到」時 +1（首次 INSERT 或接手），跟認領在同一筆交易；
--       ready、exhausted、租約仍有效、帳本已滿，都不動帳本。
--   I3  帳本日期是「認領當下的台北日」，由 DB 從 now() 算，不吃 Edge 傳的日期：
--       補昨天的貼文算今天的花費，Edge 傳錯日期也繞不過上限。
--   I4  attempts 每列最多 3；首次 INSERT 明寫 1；release 不刪列、不寫內容、不退 attempts。
--   I5  token fencing：只有持有當前 token 的 worker 能 commit／release，舊 token 回 FALSE。
--   I6  ready 一定有真內容（頭尾空白跟 JS 的 trim 一樣去掉後還有字）；有條件領域的貼文
--       要審稿 passed（爆文是人工選定的 curated）；熱度 2 以上的串要審稿 passed。
--       風險分級跟著領域走（D02、D05、D06、D08、D18、D22 是有條件），呼叫端不能把它降成 open；
--       串的熱度在第一次認領時定下，接手不能改。
--   I7  每則爆文全站只有一列（部分唯一索引）；只能經 publish RPC 寫入：直接 ready、
--       不呼叫模型、不扣帳本；爆文梗圖只能配它自己那一則。
--   I8  留言串：貼文要先 ready；後一波要等前一波 ready、熱度一致；熱度 0 只有一波；
--       第三波只給爆文；她的貼文熱度 0–1、最多兩波；她的留言只出現在她自己的貼文串。
--       留言編號跨波接續、嚴格遞增；回覆的對象一定是已經存在的留言（本波前面或前幾波）。
--   I9  RPC 只有 service_role 能執行；表開 RLS、沒有 policy，anon／authenticated 沒有
--       表權限；definer 函式的 search_path 是 pg_catalog, pg_temp（暫存 schema 明寫在最後，
--       呼叫端就不能用暫存型別劫持 TEXT 這類型別名稱）。
--   I10 花費累加只收有限的非負數，回傳累加後的總額（單一 statement 的 upsert）。
--
-- DB 不保證、要由 Edge 保證的（同 practice_moment_posts 的分工）：
--   · author_id 在名冊裡（DB 只驗格式 pb_NNN／city_*）。
--   · post_date、posted_at 是計畫裡的台北日與時刻（DB 只驗 posted_at 落在 post_date 那天）。
--   · 內容過了詞表與守門（DB 只驗長度與結構）。
--
-- 失敗情境對照：
--   情境                                         結果
--   帳本已滿時認領                               claimed=false、cap_reached=true，不留任何列
--   p_daily_cap 超過硬上限                        RAISE，整筆不生效
--   認領 ready／exhausted 的列                    不動，帳本不變
--   worker 中途死掉                               租約逾時後可接手：attempts+1、帳本+1
--   被接手後舊 worker commit／release             回 FALSE，不覆寫
--   有條件貼文沒審稿就 commit                     RAISE，列維持 reserved
--   同一則爆文第二次 publish（任何一天）          published=false
--   用爆文 id 走一般 reserve                      RAISE
--   後一波在前一波 ready 之前認領                 claimed=false，帳本不變
--   非爆文要第三波、她的貼文熱度 2                RAISE
--   她的留言出現在別人的貼文串                    RAISE
--   第二波的留言編號從 1 重來、回覆不存在的留言    RAISE
--   接手時傳了不同的熱度、把 D22 標成 open         RAISE
--   今天的帳本列在認領途中不見（例如被手動刪）    RAISE，不放行
--   花費傳 NaN／負數／Infinity                    RAISE，不留列
--
-- 另有兩支唯讀的狀態查詢（list_practice_circle_post_states、list_practice_circle_thread_states），
-- 讓 Edge 不必為了找出「已耗盡、租約中」的列而去鎖帳本（同 list_practice_moment_slot_states）。
--
-- 去頭尾空白用一個跟 JS `String.prototype.trim` 相同的字元集（btrim 只去 ASCII 空格）。
--
-- 契約測試：
--   supabase/functions/practice-chat/circle_global_migration_source_test.ts
--   supabase/functions/practice-chat/circle_global_migration_postgres_test.ts（PGlite 真 Postgres）

-- ---------------------------------------------------------------------------
-- 路人與城市帳號的貼文（她的貼文仍在 practice_moment_posts，不動）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_posts (
  -- Edge 以名冊驗證；DB 只驗格式。
  author_id        TEXT        NOT NULL
                     CHECK (author_id ~ '^(pb_[0-9]{3}|city_[a-z_]{1,32})$'),
  post_date        DATE        NOT NULL,          -- 台北日
  slot             SMALLINT    NOT NULL CHECK (slot BETWEEN 0 AND 1),
  -- 發文時刻，Edge 依計畫與種子算好。feed 的 keyset 游標 (posted_at, post_key)
  -- 與「時刻未到不顯示」都靠它。
  posted_at        TIMESTAMPTZ NOT NULL,
  day_part         TEXT        NOT NULL
                     CHECK (day_part IN ('morning', 'noon', 'afternoon',
                                         'early_evening', 'evening', 'late_night')),
  topic_tag        TEXT        NOT NULL
                     CHECK (topic_tag ~ '^D(0[1-9]|1[0-9]|2[0-4])$'),
  -- 附錄 C 的類型 C001–C130；爆文是 V01–V20。
  post_type_id     TEXT        NOT NULL
                     CHECK (post_type_id ~ '^(C[0-9]{3}|V[0-9]{2})$'),
  format           TEXT        NOT NULL
                     CHECK (format ~ '^(F(0[1-9]|1[0-9]|2[0-4])|viral)$'),
  tone             TEXT        NOT NULL
                     CHECK (tone IN ('humor', 'snark', 'meltdown', 'jaded', 'earnest',
                                     'rational', 'chuuni', 'warm', 'hype', 'absurd',
                                     'viral')),
  risk_tier        TEXT        NOT NULL CHECK (risk_tier IN ('open', 'conditional')),
  story_id         TEXT        CHECK (story_id IS NULL OR story_id ~ '^story_[a-z0-9_]{1,48}$'),
  event_id         TEXT        CHECK (event_id IS NULL OR event_id ~ '^[a-z][a-z0-9_]{0,47}$'),
  -- passed：過了 4A.7 審稿；curated：爆文，人工選定、不過模型審稿。
  review_status    TEXT        CHECK (review_status IS NULL
                                      OR review_status IN ('passed', 'curated')),
  status           TEXT        NOT NULL CHECK (status IN ('reserved', 'ready', 'exhausted')),
  -- 已消耗的模型呼叫次數，認領就 +1（同 practice_moment_posts）。爆文是 0。
  attempts         SMALLINT    NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  -- 縱深防禦，不是產品規格：產品長度依形式（最長 200 字加 10% 容差），守門在 Edge。
  body             TEXT        CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 300),
  -- 動態配圖圖庫（stock_*、moment_*）或爆文梗圖（viral_*）；NULL＝純文字。
  image_id         TEXT        CHECK (image_id IS NULL
                                      OR image_id ~ '^(stock_[0-9]{3}|moment_[a-z0-9_]{1,48}|viral_[0-9]{2})$'),
  generation_token TEXT        CHECK (generation_token IS NULL
                                      OR char_length(generation_token) BETWEEN 1 AND 64),
  reserved_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  model            TEXT        CHECK (model IS NULL OR char_length(model) BETWEEN 1 AND 64),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (author_id, post_date, slot),
  -- 台灣沒有日光節約時間，台北日就是 UTC+8 的日期。
  CONSTRAINT practice_circle_posts_posted_on_post_date
    CHECK ((posted_at AT TIME ZONE 'Asia/Taipei')::DATE = post_date),
  -- 爆文的 format、tone 固定是 viral；一般貼文不能用 viral。
  CONSTRAINT practice_circle_posts_viral_shape
    CHECK ((post_type_id LIKE 'V%') = (format = 'viral')
           AND (post_type_id LIKE 'V%') = (tone = 'viral')),
  -- curated 只給爆文，爆文一律 curated。
  CONSTRAINT practice_circle_posts_curated_only_viral
    CHECK ((post_type_id LIKE 'V%') = (review_status IS NOT DISTINCT FROM 'curated')),
  -- no-canned 的資料層版本：ready 一定有真的內容（空白字元集同 JS 的 trim）。
  CONSTRAINT practice_circle_posts_ready_has_body
    CHECK (status <> 'ready'
           OR (body IS NOT NULL
               AND char_length(regexp_replace(body, '^[\s   -     　﻿]+|[\s   -     　﻿]+$', '', 'g')) > 0)),
  -- review_status 是 NULL 時 `IN` 得到 NULL，CHECK 會放行，所以先 coalesce。
  CONSTRAINT practice_circle_posts_ready_conditional_reviewed
    CHECK (status <> 'ready' OR risk_tier = 'open'
           OR coalesce(review_status, '') IN ('passed', 'curated')),
  -- 風險分級跟著領域走（4A.3），呼叫端不能把有條件領域標成 open 來跳過審稿。
  CONSTRAINT practice_circle_posts_risk_tier_by_topic
    CHECK ((risk_tier = 'conditional')
           = (topic_tag IN ('D02', 'D05', 'D06', 'D08', 'D18', 'D22'))),
  -- 爆文梗圖只配它自己那一則：viral_07 只能出現在 V07。
  CONSTRAINT practice_circle_posts_viral_image_own_post
    CHECK (image_id IS NULL OR image_id NOT LIKE 'viral%'
           OR (post_type_id LIKE 'V%' AND substr(image_id, 7) = substr(post_type_id, 2)))
);

ALTER TABLE public.practice_circle_posts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_posts FROM anon, authenticated;

-- feed 依日期與作者讀、話題頁依領域讀（規格 5.2）。
CREATE INDEX IF NOT EXISTS practice_circle_posts_date_idx
  ON public.practice_circle_posts (post_date DESC, author_id);
CREATE INDEX IF NOT EXISTS practice_circle_posts_topic_idx
  ON public.practice_circle_posts (topic_tag, post_date DESC);
-- 每則爆文全站只有一列（4A.9）。
CREATE UNIQUE INDEX IF NOT EXISTS practice_circle_posts_viral_once_idx
  ON public.practice_circle_posts (post_type_id)
  WHERE post_type_id LIKE 'V%';

-- ---------------------------------------------------------------------------
-- 每則貼文（她的或生活圈的）的全域留言串，一波一列
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_threads (
  -- 5.1 的貼文鍵：她的 g:{profileId}:{date}:{slot}、生活圈的 c:{authorId}:{date}:{slot}。
  post_key         TEXT        NOT NULL
                     CHECK (post_key ~ '^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$'),
  -- 0 初始、1 第二波、2 只給爆文的第三波（4A.9）。
  wave             SMALLINT    NOT NULL CHECK (wave BETWEEN 0 AND 2),
  heat             SMALLINT    NOT NULL CHECK (heat BETWEEN 0 AND 3),
  review_status    TEXT        CHECK (review_status IS NULL OR review_status = 'passed'),
  status           TEXT        NOT NULL CHECK (status IN ('reserved', 'ready', 'exhausted')),
  attempts         SMALLINT    NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  -- [{n, parent_n, author_kind, author_id, body, offset_min}]，commit 後不改。
  -- 用 CASE 保證先驗型別再取長度（非陣列取長度會直接報錯）。
  comments         JSONB       CHECK (comments IS NULL OR CASE
                                        WHEN jsonb_typeof(comments) = 'array'
                                          THEN jsonb_array_length(comments) <= 16
                                        ELSE FALSE
                                      END),
  generation_token TEXT        CHECK (generation_token IS NULL
                                      OR char_length(generation_token) BETWEEN 1 AND 64),
  reserved_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  model            TEXT        CHECK (model IS NULL OR char_length(model) BETWEEN 1 AND 64),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_key, wave),
  -- 她的貼文串：熱度 0–1、最多兩波，她不會被捲進吵架串（6.3）。
  CONSTRAINT practice_circle_threads_her_calm
    CHECK (post_key NOT LIKE 'g:%' OR (heat <= 1 AND wave <= 1)),
  -- 熱度 0 只有一波（4A.5）。
  CONSTRAINT practice_circle_threads_calm_single_wave
    CHECK (heat >= 1 OR wave = 0),
  CONSTRAINT practice_circle_threads_ready_has_comments
    CHECK (status <> 'ready' OR comments IS NOT NULL),
  -- 用 IS NOT DISTINCT FROM：review_status 是 NULL 時 `=` 得到 NULL，CHECK 會放行。
  CONSTRAINT practice_circle_threads_ready_heated_reviewed
    CHECK (status <> 'ready' OR heat < 2 OR review_status IS NOT DISTINCT FROM 'passed')
);

ALTER TABLE public.practice_circle_threads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_threads FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 全站每日帳本（I1–I3）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_daily_ledger (
  ledger_date DATE        NOT NULL,                -- 認領當下的台北日，由 RPC 算
  kind        TEXT        NOT NULL CHECK (kind IN ('post', 'thread', 'review')),
  claimed     INTEGER     NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ledger_date, kind),
  -- 硬上限：貼文 44 則 × 3 次＝132、留言串 400、審稿 200（規格 11.1）。
  CONSTRAINT practice_circle_daily_ledger_cap
    CHECK (claimed >= 0 AND claimed <= CASE kind
                                         WHEN 'post' THEN 132
                                         WHEN 'thread' THEN 400
                                         WHEN 'review' THEN 200
                                         ELSE -1
                                       END)
);

ALTER TABLE public.practice_circle_daily_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_daily_ledger FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 生活圈的 DeepSeek 每日估算花費（D27 保險絲；比照 practice_chat_daily_cost）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practice_circle_daily_cost (
  cost_date  DATE        PRIMARY KEY,              -- 台北日（保險絲在台北午夜重置）
  -- 單價來源是 _shared/model_pricing.ts，不是帳單實數。
  -- `>= 0` 擋不住 NaN（PG 的 numeric NaN 比任何值都大），±Infinity 也要各自點名。
  spent_usd  NUMERIC     NOT NULL DEFAULT 0
               CHECK (
                 spent_usd >= 0
                 AND spent_usd <> 'NaN'::NUMERIC
                 AND spent_usd <> 'Infinity'::NUMERIC
                 AND spent_usd <> '-Infinity'::NUMERIC
               ),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.practice_circle_daily_cost ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.practice_circle_daily_cost FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 貼文 reserve：六態轉移表同 reserve_practice_moment_slot，另外扣帳本
-- ---------------------------------------------------------------------------
-- 進入時列狀態                                              動作                          結果
-- 不存在 + 帳本未滿（INSERT 成功）                           reserved、attempts=1、帳本+1   ✅ 放行
-- 不存在 + 帳本已滿                                          不動                           ❌ cap_reached
-- ready／exhausted                                          不動                           ❌ 拒絕
-- reserved + token 非 NULL + 租約未逾時                      不動                           ❌ 拒絕
-- reserved +（token NULL 或逾時）+ attempts >= 上限           轉 exhausted、清 token          ❌ 拒絕
-- reserved +（token NULL 或逾時）+ attempts < 上限 + 帳本已滿  不動                           ❌ cap_reached
-- reserved +（token NULL 或逾時）+ attempts < 上限 + 帳本未滿  attempts+1、換發 token、帳本+1  ✅ 放行
--
-- 帳本列先 FOR UPDATE 鎖住：同一天所有貼文認領排隊經過它，併發也不會超過上限。
-- 鎖的順序固定是「帳本列 → 貼文列」，其他函式不會反過來鎖，不會死結。
CREATE OR REPLACE FUNCTION public.reserve_practice_circle_post(
  p_author_id        TEXT,
  p_post_date        DATE,
  p_slot             INTEGER,
  p_posted_at        TIMESTAMPTZ,
  p_day_part         TEXT,
  p_topic_tag        TEXT,
  p_post_type_id     TEXT,
  p_format           TEXT,
  p_tone             TEXT,
  p_risk_tier        TEXT,
  p_story_id         TEXT,
  p_event_id         TEXT,
  p_generation_token TEXT,
  p_daily_cap        INTEGER,
  p_max_attempts     INTEGER DEFAULT 3,
  p_lease_seconds    INTEGER DEFAULT 120
)
RETURNS TABLE(claimed BOOLEAN, token TEXT, attempt_count SMALLINT, cap_reached BOOLEAN)
LANGUAGE plpgsql
-- statement-by-statement runner 安全：先用 caller 權限建立，完成 REVOKE 後
-- 才在檔尾切成 definer，避免 migration 中途留下 PUBLIC 可執行的 definer RPC。
SECURITY INVOKER
-- definer 函式只搜尋 pg_catalog，pg_temp 明寫在最後：沒寫的話暫存 schema 會被排在最前面，
-- 呼叫端可以用暫存型別劫持 TEXT 這類型別名稱。表名一律全限定、now() 寫成 pg_catalog.now()。
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row         public.practice_circle_posts%ROWTYPE;
  v_ledger_date DATE;
  v_used        INTEGER;
  v_inserted    INTEGER := 0;
  v_attempts    SMALLINT;
BEGIN
  -- SECURITY DEFINER 下 RLS 不擋垃圾輸入，逐項明確驗；值域另由表的 CHECK 把關。
  IF p_author_id IS NULL
     OR char_length(p_author_id) = 0
     OR char_length(p_author_id) > 64 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_author_id';
  END IF;
  IF p_post_date IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: p_post_date is required';
  END IF;
  IF p_slot IS NULL OR p_slot < 0 OR p_slot > 1 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_slot';
  END IF;
  IF p_posted_at IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: p_posted_at is required';
  END IF;
  IF p_day_part IS NULL
     OR char_length(p_day_part) = 0
     OR char_length(p_day_part) > 32 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_day_part';
  END IF;
  IF p_topic_tag IS NULL OR char_length(p_topic_tag) <> 3 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_topic_tag';
  END IF;
  IF p_post_type_id IS NULL
     OR char_length(p_post_type_id) = 0
     OR char_length(p_post_type_id) > 8 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_post_type_id';
  END IF;
  -- 爆文不呼叫模型，只能經 publish_practice_circle_viral_post 寫入（I7）。
  IF p_post_type_id LIKE 'V%' THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: viral posts are published, not reserved';
  END IF;
  IF p_format IS NULL
     OR char_length(p_format) = 0
     OR char_length(p_format) > 8 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_format';
  END IF;
  IF p_tone IS NULL
     OR char_length(p_tone) = 0
     OR char_length(p_tone) > 16 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_tone';
  END IF;
  IF p_risk_tier IS NULL OR p_risk_tier NOT IN ('open', 'conditional') THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_risk_tier';
  END IF;
  IF p_story_id IS NOT NULL
     AND (char_length(p_story_id) = 0 OR char_length(p_story_id) > 64) THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_story_id';
  END IF;
  IF p_event_id IS NOT NULL
     AND (char_length(p_event_id) = 0 OR char_length(p_event_id) > 64) THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_event_id';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_generation_token';
  END IF;
  IF p_daily_cap IS NULL OR p_daily_cap <= 0 OR p_daily_cap > 132 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_daily_cap';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts <= 0 OR p_max_attempts > 3 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_max_attempts';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: invalid p_lease_seconds';
  END IF;

  -- 帳本：今天（台北日）的貼文列，先鎖住（I1、I3）。
  v_ledger_date := (pg_catalog.now() AT TIME ZONE 'Asia/Taipei')::DATE;
  INSERT INTO public.practice_circle_daily_ledger AS l (
    ledger_date, kind, claimed, updated_at
  ) VALUES (
    v_ledger_date, 'post', 0, pg_catalog.now()
  )
  ON CONFLICT (ledger_date, kind) DO NOTHING;
  SELECT l.claimed INTO v_used
  FROM public.practice_circle_daily_ledger AS l
  WHERE l.ledger_date = v_ledger_date
    AND l.kind = 'post'
  FOR UPDATE;
  -- 帳本列在 INSERT 與鎖之間不見（例如被手動刪掉）：不能當成 0 放行。
  IF v_used IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_post: ledger row missing';
  END IF;

  SELECT p.* INTO v_row
  FROM public.practice_circle_posts AS p
  WHERE p.author_id = p_author_id
    AND p.post_date = p_post_date
    AND p.slot = p_slot::SMALLINT
  FOR UPDATE;

  IF NOT FOUND THEN
    IF v_used >= p_daily_cap THEN
      claimed := FALSE;
      token := NULL;
      attempt_count := NULL;
      cap_reached := TRUE;
      RETURN NEXT;
      RETURN;
    END IF;

    -- attempts 明寫 1，不能靠 DEFAULT 0（否則每列實際跑 4 次）。
    INSERT INTO public.practice_circle_posts AS p (
      author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id,
      format, tone, risk_tier, story_id, event_id,
      status, attempts, generation_token, reserved_at, created_at, updated_at
    ) VALUES (
      p_author_id, p_post_date, p_slot::SMALLINT, p_posted_at, p_day_part,
      p_topic_tag, p_post_type_id, p_format, p_tone, p_risk_tier, p_story_id,
      p_event_id, 'reserved', 1, p_generation_token, pg_catalog.now(),
      pg_catalog.now(), pg_catalog.now()
    )
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    IF v_inserted = 0 THEN
      -- 同一個鍵剛被爆文 publish 寫走（publish 不經帳本鎖）：不認領、不扣帳本。
      claimed := FALSE;
      token := NULL;
      attempt_count := NULL;
      cap_reached := FALSE;
      RETURN NEXT;
      RETURN;
    END IF;

    UPDATE public.practice_circle_daily_ledger AS l
    SET claimed = l.claimed + 1,
        updated_at = pg_catalog.now()
    WHERE l.ledger_date = v_ledger_date
      AND l.kind = 'post';

    claimed := TRUE;
    token := p_generation_token;
    attempt_count := 1::SMALLINT;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- ready／exhausted 一律不動、不呼叫模型。
  IF v_row.status <> 'reserved' THEN
    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 別人正在跑，租約仍有效。
  IF v_row.generation_token IS NOT NULL
     AND v_row.reserved_at > pg_catalog.now() - pg_catalog.make_interval(secs => p_lease_seconds) THEN
    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 以下是「token NULL（被 release 過）或租約逾時」的接手分支。
  IF v_row.attempts >= p_max_attempts THEN
    UPDATE public.practice_circle_posts AS p
    SET status = 'exhausted',
        generation_token = NULL,
        updated_at = pg_catalog.now()
    WHERE p.author_id = p_author_id
      AND p.post_date = p_post_date
      AND p.slot = p_slot::SMALLINT;

    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_used >= p_daily_cap THEN
    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := TRUE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 接手：計畫欄位照這次的計畫更新（同 reserve_practice_moment_slot）。
  UPDATE public.practice_circle_posts AS p
  SET attempts = v_row.attempts + 1,
      generation_token = p_generation_token,
      reserved_at = pg_catalog.now(),
      posted_at = p_posted_at,
      day_part = p_day_part,
      topic_tag = p_topic_tag,
      post_type_id = p_post_type_id,
      format = p_format,
      tone = p_tone,
      risk_tier = p_risk_tier,
      story_id = p_story_id,
      event_id = p_event_id,
      updated_at = pg_catalog.now()
  WHERE p.author_id = p_author_id
    AND p.post_date = p_post_date
    AND p.slot = p_slot::SMALLINT
  RETURNING p.attempts INTO v_attempts;

  UPDATE public.practice_circle_daily_ledger AS l
  SET claimed = l.claimed + 1,
      updated_at = pg_catalog.now()
  WHERE l.ledger_date = v_ledger_date
    AND l.kind = 'post';

  claimed := TRUE;
  token := p_generation_token;
  attempt_count := v_attempts;
  cap_reached := FALSE;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 貼文 commit：只有持有當前 token 的 worker 能寫成 ready
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.commit_practice_circle_post(
  p_author_id        TEXT,
  p_post_date        DATE,
  p_slot             INTEGER,
  p_generation_token TEXT,
  p_body             TEXT,
  p_image_id         TEXT DEFAULT NULL,
  p_review_status    TEXT DEFAULT NULL,
  p_model            TEXT DEFAULT NULL
)
RETURNS TABLE(committed BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row  public.practice_circle_posts%ROWTYPE;
  v_body TEXT;
BEGIN
  IF p_author_id IS NULL
     OR char_length(p_author_id) = 0
     OR char_length(p_author_id) > 64 THEN
    RAISE EXCEPTION 'commit_practice_circle_post: invalid p_author_id';
  END IF;
  IF p_post_date IS NULL THEN
    RAISE EXCEPTION 'commit_practice_circle_post: p_post_date is required';
  END IF;
  IF p_slot IS NULL OR p_slot < 0 OR p_slot > 1 THEN
    RAISE EXCEPTION 'commit_practice_circle_post: invalid p_slot';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'commit_practice_circle_post: invalid p_generation_token';
  END IF;

  v_body := regexp_replace(coalesce(p_body, ''), '^[\s   -     　﻿]+|[\s   -     　﻿]+$', '', 'g');
  IF char_length(v_body) = 0 OR char_length(v_body) > 300 THEN
    RAISE EXCEPTION 'commit_practice_circle_post: invalid p_body';
  END IF;
  IF p_image_id IS NOT NULL
     AND (char_length(p_image_id) = 0 OR char_length(p_image_id) > 64) THEN
    RAISE EXCEPTION 'commit_practice_circle_post: invalid p_image_id';
  END IF;
  -- curated 只給爆文的 publish；一般貼文只會是 NULL 或 passed。
  IF p_review_status IS NOT NULL AND p_review_status <> 'passed' THEN
    RAISE EXCEPTION 'commit_practice_circle_post: invalid p_review_status';
  END IF;
  IF p_model IS NOT NULL
     AND (char_length(p_model) = 0 OR char_length(p_model) > 64) THEN
    RAISE EXCEPTION 'commit_practice_circle_post: invalid p_model';
  END IF;

  SELECT p.* INTO v_row
  FROM public.practice_circle_posts AS p
  WHERE p.author_id = p_author_id
    AND p.post_date = p_post_date
    AND p.slot = p_slot::SMALLINT
  FOR UPDATE;

  -- token fencing：被接手的舊 worker、或遲到的重複回應，一律回 FALSE 而不覆寫。
  IF NOT FOUND
     OR v_row.status <> 'reserved'
     OR v_row.generation_token IS NULL
     OR v_row.generation_token IS DISTINCT FROM p_generation_token THEN
    committed := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 有條件領域沒過審稿就不能 ready（I6）；這是呼叫端的錯，不是生成失敗。
  IF v_row.risk_tier = 'conditional' AND p_review_status IS DISTINCT FROM 'passed' THEN
    RAISE EXCEPTION 'commit_practice_circle_post: conditional posts need review_status passed';
  END IF;

  UPDATE public.practice_circle_posts AS p
  SET status = 'ready',
      body = v_body,
      image_id = p_image_id,
      review_status = p_review_status,
      model = p_model,
      generation_token = NULL,
      updated_at = pg_catalog.now()
  WHERE p.author_id = p_author_id
    AND p.post_date = p_post_date
    AND p.slot = p_slot::SMALLINT;

  committed := TRUE;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 貼文 release：生成或審稿失敗時交還租約
-- ---------------------------------------------------------------------------
-- 三條鐵則：絕不刪列（成本計數要留著）、絕不寫內容（no-canned）、絕不退 attempts。
CREATE OR REPLACE FUNCTION public.release_practice_circle_post(
  p_author_id        TEXT,
  p_post_date        DATE,
  p_slot             INTEGER,
  p_generation_token TEXT,
  p_max_attempts     INTEGER DEFAULT 3
)
RETURNS TABLE(released BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_circle_posts%ROWTYPE;
BEGIN
  IF p_author_id IS NULL
     OR char_length(p_author_id) = 0
     OR char_length(p_author_id) > 64 THEN
    RAISE EXCEPTION 'release_practice_circle_post: invalid p_author_id';
  END IF;
  IF p_post_date IS NULL THEN
    RAISE EXCEPTION 'release_practice_circle_post: p_post_date is required';
  END IF;
  IF p_slot IS NULL OR p_slot < 0 OR p_slot > 1 THEN
    RAISE EXCEPTION 'release_practice_circle_post: invalid p_slot';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'release_practice_circle_post: invalid p_generation_token';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts <= 0 OR p_max_attempts > 3 THEN
    RAISE EXCEPTION 'release_practice_circle_post: invalid p_max_attempts';
  END IF;

  SELECT p.* INTO v_row
  FROM public.practice_circle_posts AS p
  WHERE p.author_id = p_author_id
    AND p.post_date = p_post_date
    AND p.slot = p_slot::SMALLINT
  FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'reserved'
     OR v_row.generation_token IS NULL
     OR v_row.generation_token IS DISTINCT FROM p_generation_token THEN
    released := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.practice_circle_posts AS p
  SET status = CASE
        WHEN v_row.attempts >= p_max_attempts THEN 'exhausted'
        ELSE 'reserved'
      END,
      generation_token = NULL,
      updated_at = pg_catalog.now()
  WHERE p.author_id = p_author_id
    AND p.post_date = p_post_date
    AND p.slot = p_slot::SMALLINT;

  released := TRUE;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 爆文 publish：原文原圖直接 ready，不呼叫模型、不扣帳本（4A.9、I7）
-- ---------------------------------------------------------------------------
-- ON CONFLICT 不指定目標：同一個 (author_id, post_date, slot) 已有列、或同一則爆文
-- 已經發過（部分唯一索引），都回 published = FALSE，不報錯、不覆寫；reason 分開兩種：
-- already_published（這則發過了）、slot_taken（作者那一格被一般貼文佔走，要 Edge 處理）。
CREATE OR REPLACE FUNCTION public.publish_practice_circle_viral_post(
  p_author_id    TEXT,
  p_post_date    DATE,
  p_slot         INTEGER,
  p_posted_at    TIMESTAMPTZ,
  p_day_part     TEXT,
  p_topic_tag    TEXT,
  p_post_type_id TEXT,
  p_risk_tier    TEXT,
  p_body         TEXT,
  p_image_id     TEXT DEFAULT NULL
)
RETURNS TABLE(published BOOLEAN, reason TEXT)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_body     TEXT;
  v_inserted INTEGER := 0;
BEGIN
  IF p_author_id IS NULL
     OR char_length(p_author_id) = 0
     OR char_length(p_author_id) > 64 THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_author_id';
  END IF;
  IF p_post_date IS NULL THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: p_post_date is required';
  END IF;
  IF p_slot IS NULL OR p_slot < 0 OR p_slot > 1 THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_slot';
  END IF;
  IF p_posted_at IS NULL THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: p_posted_at is required';
  END IF;
  IF p_day_part IS NULL
     OR char_length(p_day_part) = 0
     OR char_length(p_day_part) > 32 THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_day_part';
  END IF;
  IF p_topic_tag IS NULL OR char_length(p_topic_tag) <> 3 THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_topic_tag';
  END IF;
  IF p_post_type_id IS NULL OR p_post_type_id !~ '^V[0-9]{2}$' THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_post_type_id';
  END IF;
  IF p_risk_tier IS NULL OR p_risk_tier NOT IN ('open', 'conditional') THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_risk_tier';
  END IF;
  v_body := regexp_replace(coalesce(p_body, ''), '^[\s   -     　﻿]+|[\s   -     　﻿]+$', '', 'g');
  IF char_length(v_body) = 0 OR char_length(v_body) > 300 THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_body';
  END IF;
  IF p_image_id IS NOT NULL AND p_image_id !~ '^viral_[0-9]{2}$' THEN
    RAISE EXCEPTION 'publish_practice_circle_viral_post: invalid p_image_id';
  END IF;

  INSERT INTO public.practice_circle_posts AS p (
    author_id, post_date, slot, posted_at, day_part, topic_tag, post_type_id,
    format, tone, risk_tier, story_id, event_id, review_status,
    status, attempts, body, image_id, generation_token, reserved_at, model,
    created_at, updated_at
  ) VALUES (
    p_author_id, p_post_date, p_slot::SMALLINT, p_posted_at, p_day_part,
    p_topic_tag, p_post_type_id, 'viral', 'viral', p_risk_tier, NULL, NULL,
    'curated', 'ready', 0, v_body, p_image_id, NULL, pg_catalog.now(),
    'curated', pg_catalog.now(), pg_catalog.now()
  )
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 1 THEN
    published := TRUE;
    reason := 'published';
  ELSIF EXISTS (
    SELECT 1 FROM public.practice_circle_posts AS p
    WHERE p.post_type_id = p_post_type_id
  ) THEN
    published := FALSE;
    reason := 'already_published';
  ELSE
    published := FALSE;
    reason := 'slot_taken';
  END IF;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 貼文 list：feed、話題頁、個人頁的讀取路徑，只回 ready
-- ---------------------------------------------------------------------------
-- keyset 游標是 (posted_at, post_key)，新到舊排；post_key 用 C 定序比較，跟 JS 的
-- 字串比較一致。p_until 由 Edge 傳 server 現在時刻：時刻未到的貼文不出現。
CREATE OR REPLACE FUNCTION public.list_practice_circle_posts(
  p_since            DATE,
  p_until            TIMESTAMPTZ,
  p_topic            TEXT DEFAULT NULL,
  p_author_id        TEXT DEFAULT NULL,
  p_before_posted_at TIMESTAMPTZ DEFAULT NULL,
  p_before_post_key  TEXT DEFAULT NULL,
  p_limit            INTEGER DEFAULT 40
)
RETURNS TABLE(
  post_key     TEXT,
  author_id    TEXT,
  post_date    DATE,
  slot         SMALLINT,
  posted_at    TIMESTAMPTZ,
  day_part     TEXT,
  topic_tag    TEXT,
  post_type_id TEXT,
  format       TEXT,
  tone         TEXT,
  risk_tier    TEXT,
  story_id     TEXT,
  event_id     TEXT,
  body         TEXT,
  image_id     TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_since IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_posts: p_since is required';
  END IF;
  IF p_until IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_posts: p_until is required';
  END IF;
  IF p_limit IS NULL OR p_limit <= 0 OR p_limit > 100 THEN
    RAISE EXCEPTION 'list_practice_circle_posts: invalid p_limit';
  END IF;
  IF (p_before_posted_at IS NULL) <> (p_before_post_key IS NULL) THEN
    RAISE EXCEPTION 'list_practice_circle_posts: cursor needs both posted_at and post_key';
  END IF;
  IF p_before_post_key IS NOT NULL AND char_length(p_before_post_key) > 80 THEN
    RAISE EXCEPTION 'list_practice_circle_posts: invalid p_before_post_key';
  END IF;

  RETURN QUERY
  SELECT k.post_key,
         k.author_id,
         k.post_date,
         k.slot,
         k.posted_at,
         k.day_part,
         k.topic_tag,
         k.post_type_id,
         k.format,
         k.tone,
         k.risk_tier,
         k.story_id,
         k.event_id,
         k.body,
         k.image_id
  FROM (
    SELECT ('c:' || cp.author_id || ':'
            || pg_catalog.to_char(cp.post_date::TIMESTAMP, 'YYYY-MM-DD')
            || ':' || cp.slot::TEXT) AS post_key,
           cp.author_id,
           cp.post_date,
           cp.slot,
           cp.posted_at,
           cp.day_part,
           cp.topic_tag,
           cp.post_type_id,
           cp.format,
           cp.tone,
           cp.risk_tier,
           cp.story_id,
           cp.event_id,
           cp.body,
           cp.image_id
    FROM public.practice_circle_posts AS cp
    WHERE cp.status = 'ready'
      AND cp.post_date >= p_since
      AND cp.posted_at <= p_until
      AND (p_topic IS NULL OR cp.topic_tag = p_topic)
      AND (p_author_id IS NULL OR cp.author_id = p_author_id)
  ) AS k
  WHERE p_before_posted_at IS NULL
     OR k.posted_at < p_before_posted_at
     OR (k.posted_at = p_before_posted_at
         AND k.post_key COLLATE "C" < p_before_post_key COLLATE "C")
  ORDER BY k.posted_at DESC, k.post_key COLLATE "C" DESC
  LIMIT p_limit;
END;
$$;

-- ---------------------------------------------------------------------------
-- 留言串 reserve：同貼文的六態，加上串的結構規則（I8），另外扣帳本
-- ---------------------------------------------------------------------------
-- 結構規則：
--   · 貼文要先 ready（生活圈貼文看 practice_circle_posts，她的貼文看
--     practice_moment_posts）；還沒 ready 就不認領，不是錯誤（可能還在生成）。
--   · 她的貼文串熱度 0–1、最多兩波；熱度 0 只有一波；第三波只給爆文。違反就 RAISE。
--   · 後一波要等前一波 ready，熱度跟前一波一致。
CREATE OR REPLACE FUNCTION public.reserve_practice_circle_thread(
  p_post_key         TEXT,
  p_wave             INTEGER,
  p_heat             INTEGER,
  p_generation_token TEXT,
  p_daily_cap        INTEGER,
  p_max_attempts     INTEGER DEFAULT 3,
  p_lease_seconds    INTEGER DEFAULT 120
)
RETURNS TABLE(claimed BOOLEAN, token TEXT, attempt_count SMALLINT, cap_reached BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_parts       TEXT[];
  v_post_date   DATE;
  v_slot        SMALLINT;
  v_post_type   TEXT;
  v_prev        public.practice_circle_threads%ROWTYPE;
  v_row         public.practice_circle_threads%ROWTYPE;
  v_ledger_date DATE;
  v_used        INTEGER;
  v_inserted    INTEGER := 0;
  v_attempts    SMALLINT;
BEGIN
  IF p_post_key IS NULL OR char_length(p_post_key) > 80 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_post_key';
  END IF;
  v_parts := pg_catalog.regexp_match(
    p_post_key,
    '^(g|c):([a-z0-9_]+):([0-9]{4}-[0-9]{2}-[0-9]{2}):([01])$'
  );
  IF v_parts IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_post_key';
  END IF;
  IF p_wave IS NULL OR p_wave < 0 OR p_wave > 2 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_wave';
  END IF;
  IF p_heat IS NULL OR p_heat < 0 OR p_heat > 3 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_heat';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_generation_token';
  END IF;
  IF p_daily_cap IS NULL OR p_daily_cap <= 0 OR p_daily_cap > 400 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_daily_cap';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts <= 0 OR p_max_attempts > 3 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_max_attempts';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: invalid p_lease_seconds';
  END IF;

  v_post_date := v_parts[3]::DATE;
  v_slot := v_parts[4]::SMALLINT;

  IF v_parts[1] = 'g' AND (p_heat > 1 OR p_wave > 1) THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: her threads stay at heat 0-1 and two waves';
  END IF;
  IF p_heat = 0 AND p_wave > 0 THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: heat 0 threads have a single wave';
  END IF;

  IF v_parts[1] = 'c' THEN
    SELECT cp.post_type_id INTO v_post_type
    FROM public.practice_circle_posts AS cp
    WHERE cp.author_id = v_parts[2]
      AND cp.post_date = v_post_date
      AND cp.slot = v_slot
      AND cp.status = 'ready';
  ELSE
    SELECT 'her'::TEXT INTO v_post_type
    FROM public.practice_moment_posts AS mp
    WHERE mp.profile_id = v_parts[2]
      AND mp.post_date = v_post_date
      AND mp.slot = v_slot
      AND mp.status = 'ready';
  END IF;
  IF NOT FOUND THEN
    claimed := FALSE;
    token := NULL;
    attempt_count := NULL;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_wave = 2 AND v_post_type NOT LIKE 'V%' THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: only viral posts get a third wave';
  END IF;

  IF p_wave > 0 THEN
    SELECT t.* INTO v_prev
    FROM public.practice_circle_threads AS t
    WHERE t.post_key = p_post_key
      AND t.wave = p_wave - 1
      AND t.status = 'ready';
    IF NOT FOUND THEN
      claimed := FALSE;
      token := NULL;
      attempt_count := NULL;
      cap_reached := FALSE;
      RETURN NEXT;
      RETURN;
    END IF;
    IF v_prev.heat <> p_heat THEN
      RAISE EXCEPTION 'reserve_practice_circle_thread: heat must match the previous wave';
    END IF;
  END IF;

  -- 帳本：今天（台北日）的留言串列，先鎖住（I1、I3）。
  v_ledger_date := (pg_catalog.now() AT TIME ZONE 'Asia/Taipei')::DATE;
  INSERT INTO public.practice_circle_daily_ledger AS l (
    ledger_date, kind, claimed, updated_at
  ) VALUES (
    v_ledger_date, 'thread', 0, pg_catalog.now()
  )
  ON CONFLICT (ledger_date, kind) DO NOTHING;
  SELECT l.claimed INTO v_used
  FROM public.practice_circle_daily_ledger AS l
  WHERE l.ledger_date = v_ledger_date
    AND l.kind = 'thread'
  FOR UPDATE;
  -- 帳本列在 INSERT 與鎖之間不見（例如被手動刪掉）：不能當成 0 放行。
  IF v_used IS NULL THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: ledger row missing';
  END IF;

  SELECT t.* INTO v_row
  FROM public.practice_circle_threads AS t
  WHERE t.post_key = p_post_key
    AND t.wave = p_wave::SMALLINT
  FOR UPDATE;

  IF NOT FOUND THEN
    IF v_used >= p_daily_cap THEN
      claimed := FALSE;
      token := NULL;
      attempt_count := NULL;
      cap_reached := TRUE;
      RETURN NEXT;
      RETURN;
    END IF;

    INSERT INTO public.practice_circle_threads AS t (
      post_key, wave, heat, status, attempts, generation_token, reserved_at,
      created_at, updated_at
    ) VALUES (
      p_post_key, p_wave::SMALLINT, p_heat::SMALLINT, 'reserved', 1,
      p_generation_token, pg_catalog.now(), pg_catalog.now(), pg_catalog.now()
    )
    ON CONFLICT (post_key, wave) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    IF v_inserted = 0 THEN
      claimed := FALSE;
      token := NULL;
      attempt_count := NULL;
      cap_reached := FALSE;
      RETURN NEXT;
      RETURN;
    END IF;

    UPDATE public.practice_circle_daily_ledger AS l
    SET claimed = l.claimed + 1,
        updated_at = pg_catalog.now()
    WHERE l.ledger_date = v_ledger_date
      AND l.kind = 'thread';

    claimed := TRUE;
    token := p_generation_token;
    attempt_count := 1::SMALLINT;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_row.status <> 'reserved' THEN
    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_row.generation_token IS NOT NULL
     AND v_row.reserved_at > pg_catalog.now() - pg_catalog.make_interval(secs => p_lease_seconds) THEN
    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_row.attempts >= p_max_attempts THEN
    UPDATE public.practice_circle_threads AS t
    SET status = 'exhausted',
        generation_token = NULL,
        updated_at = pg_catalog.now()
    WHERE t.post_key = p_post_key
      AND t.wave = p_wave::SMALLINT;

    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_used >= p_daily_cap THEN
    claimed := FALSE;
    token := NULL;
    attempt_count := v_row.attempts;
    cap_reached := TRUE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 熱度在第一次認領時定下：接手時改熱度，等於能把熱度 3 降成 1 來跳過審稿（I6）。
  IF v_row.heat <> p_heat THEN
    RAISE EXCEPTION 'reserve_practice_circle_thread: heat is fixed at the first reservation';
  END IF;

  UPDATE public.practice_circle_threads AS t
  SET attempts = v_row.attempts + 1,
      generation_token = p_generation_token,
      reserved_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  WHERE t.post_key = p_post_key
    AND t.wave = p_wave::SMALLINT
  RETURNING t.attempts INTO v_attempts;

  UPDATE public.practice_circle_daily_ledger AS l
  SET claimed = l.claimed + 1,
      updated_at = pg_catalog.now()
  WHERE l.ledger_date = v_ledger_date
    AND l.kind = 'thread';

  claimed := TRUE;
  token := p_generation_token;
  attempt_count := v_attempts;
  cap_reached := FALSE;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 留言串 commit：驗每一則留言的結構，持 token 才能寫成 ready
-- ---------------------------------------------------------------------------
-- 每則留言：{n, parent_n, author_kind, author_id, body, offset_min}，六個欄位都要有、不收其他欄位。
--   · n 是整數、嚴格遞增，而且跨波接續：第二波的第一則要比前一波最大的 n 還大。
--   · parent_n 是 null，或是一則已經存在的留言（本波前面或前幾波），所以一定比 n 小。
--   · author_kind 是 passerby／city／her；她只能出現在她自己的貼文串（D10：未抽到的
--     角色不能出現在任何地方，第一期的全域串不做逐人過濾，所以在這裡擋）。
--   · body 頭尾不能有空白（Edge 先 trim，DB 驗它真的 trim 過），1–80 字；offset_min 是 0–5760 的整數。
CREATE OR REPLACE FUNCTION public.commit_practice_circle_thread(
  p_post_key         TEXT,
  p_wave             INTEGER,
  p_generation_token TEXT,
  p_comments         JSONB,
  p_review_status    TEXT DEFAULT NULL,
  p_model            TEXT DEFAULT NULL
)
RETURNS TABLE(committed BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row    public.practice_circle_threads%ROWTYPE;
  v_parts  TEXT[];
  v_her_id TEXT;
  v_known  INTEGER[];
  v_item   JSONB;
  v_n      NUMERIC;
  v_prev_n NUMERIC := 0;
  v_parent NUMERIC;
  v_kind   TEXT;
  v_author TEXT;
  v_body   TEXT;
  v_offset NUMERIC;
BEGIN
  IF p_post_key IS NULL OR char_length(p_post_key) > 80 THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: invalid p_post_key';
  END IF;
  v_parts := pg_catalog.regexp_match(
    p_post_key,
    '^(g|c):([a-z0-9_]+):([0-9]{4}-[0-9]{2}-[0-9]{2}):([01])$'
  );
  IF v_parts IS NULL THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: invalid p_post_key';
  END IF;
  IF p_wave IS NULL OR p_wave < 0 OR p_wave > 2 THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: invalid p_wave';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: invalid p_generation_token';
  END IF;
  IF p_review_status IS NOT NULL AND p_review_status <> 'passed' THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: invalid p_review_status';
  END IF;
  IF p_model IS NOT NULL
     AND (char_length(p_model) = 0 OR char_length(p_model) > 64) THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: invalid p_model';
  END IF;
  IF p_comments IS NULL OR jsonb_typeof(p_comments) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: p_comments must be an array';
  END IF;
  IF jsonb_array_length(p_comments) > 16 THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: too many comments';
  END IF;

  v_her_id := CASE WHEN v_parts[1] = 'g' THEN v_parts[2] ELSE NULL END;

  -- 前幾波已經存在的留言編號：這一波要接著編，回覆也只能指向存在的留言。
  SELECT coalesce(array_agg((e.value ->> 'n')::INTEGER), ARRAY[]::INTEGER[])
    INTO v_known
  FROM public.practice_circle_threads AS t
  CROSS JOIN LATERAL jsonb_array_elements(t.comments) AS e(value)
  WHERE t.post_key = p_post_key
    AND t.wave < p_wave
    AND t.status = 'ready';
  v_prev_n := coalesce((SELECT max(k.n) FROM unnest(v_known) AS k(n)), 0);

  FOR v_item IN
    SELECT e.value FROM pg_catalog.jsonb_array_elements(p_comments) AS e(value)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: each comment must be an object';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.jsonb_object_keys(v_item) AS k(key)
      WHERE k.key NOT IN ('n', 'parent_n', 'author_kind', 'author_id', 'body', 'offset_min')
    ) THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: unknown comment field';
    END IF;

    IF jsonb_typeof(v_item -> 'n') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: comment n must be a number';
    END IF;
    v_n := (v_item ->> 'n')::NUMERIC;
    IF v_n <> trunc(v_n) OR v_n < 1 OR v_n > 999 OR v_n <= v_prev_n THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: comment numbers must be increasing integers';
    END IF;

    -- 頂層留言也要明寫 parent_n: null，讀的一方才不會拿到 undefined。
    IF NOT (v_item ? 'parent_n') THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: parent_n is required';
    END IF;
    IF jsonb_typeof(v_item -> 'parent_n') <> 'null' THEN
      IF jsonb_typeof(v_item -> 'parent_n') <> 'number' THEN
        RAISE EXCEPTION 'commit_practice_circle_thread: parent_n must be a number';
      END IF;
      v_parent := (v_item ->> 'parent_n')::NUMERIC;
      IF v_parent <> trunc(v_parent) OR v_parent < 1 OR v_parent > 999
         OR NOT (v_parent::INTEGER = ANY (v_known)) THEN
        RAISE EXCEPTION 'commit_practice_circle_thread: parent_n must point to an existing earlier comment';
      END IF;
    END IF;

    IF jsonb_typeof(v_item -> 'author_kind') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_item -> 'author_id') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: author_kind and author_id must be strings';
    END IF;
    v_kind := v_item ->> 'author_kind';
    v_author := v_item ->> 'author_id';
    IF v_kind = 'passerby' THEN
      IF v_author !~ '^pb_[0-9]{3}$' THEN
        RAISE EXCEPTION 'commit_practice_circle_thread: invalid passerby author_id';
      END IF;
    ELSIF v_kind = 'city' THEN
      IF v_author !~ '^city_[a-z_]{1,32}$' THEN
        RAISE EXCEPTION 'commit_practice_circle_thread: invalid city author_id';
      END IF;
    ELSIF v_kind = 'her' THEN
      IF v_her_id IS NULL OR v_author IS DISTINCT FROM v_her_id THEN
        RAISE EXCEPTION 'commit_practice_circle_thread: her comments only appear on her own posts';
      END IF;
    ELSE
      RAISE EXCEPTION 'commit_practice_circle_thread: invalid author_kind';
    END IF;

    IF jsonb_typeof(v_item -> 'body') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: comment body must be a string';
    END IF;
    v_body := v_item ->> 'body';
    IF regexp_replace(v_body, '^[\s   -     　﻿]+|[\s   -     　﻿]+$', '', 'g') <> v_body THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: comment body must be trimmed';
    END IF;
    IF char_length(v_body) = 0 OR char_length(v_body) > 80 THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: invalid comment body length';
    END IF;

    IF jsonb_typeof(v_item -> 'offset_min') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: offset_min must be a number';
    END IF;
    v_offset := (v_item ->> 'offset_min')::NUMERIC;
    IF v_offset <> trunc(v_offset) OR v_offset < 0 OR v_offset > 5760 THEN
      RAISE EXCEPTION 'commit_practice_circle_thread: invalid offset_min';
    END IF;

    v_prev_n := v_n;
    v_known := v_known || v_n::INTEGER;
  END LOOP;

  SELECT t.* INTO v_row
  FROM public.practice_circle_threads AS t
  WHERE t.post_key = p_post_key
    AND t.wave = p_wave::SMALLINT
  FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'reserved'
     OR v_row.generation_token IS NULL
     OR v_row.generation_token IS DISTINCT FROM p_generation_token THEN
    committed := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 熱度 2 以上沒過審稿就不能 ready（I6）。
  IF v_row.heat >= 2 AND p_review_status IS DISTINCT FROM 'passed' THEN
    RAISE EXCEPTION 'commit_practice_circle_thread: heated threads need review_status passed';
  END IF;

  UPDATE public.practice_circle_threads AS t
  SET status = 'ready',
      comments = p_comments,
      review_status = p_review_status,
      model = p_model,
      generation_token = NULL,
      updated_at = pg_catalog.now()
  WHERE t.post_key = p_post_key
    AND t.wave = p_wave::SMALLINT;

  committed := TRUE;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 留言串 release：三條鐵則同貼文的 release
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_practice_circle_thread(
  p_post_key         TEXT,
  p_wave             INTEGER,
  p_generation_token TEXT,
  p_max_attempts     INTEGER DEFAULT 3
)
RETURNS TABLE(released BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row public.practice_circle_threads%ROWTYPE;
BEGIN
  IF p_post_key IS NULL
     OR char_length(p_post_key) = 0
     OR char_length(p_post_key) > 80 THEN
    RAISE EXCEPTION 'release_practice_circle_thread: invalid p_post_key';
  END IF;
  IF p_wave IS NULL OR p_wave < 0 OR p_wave > 2 THEN
    RAISE EXCEPTION 'release_practice_circle_thread: invalid p_wave';
  END IF;
  IF p_generation_token IS NULL
     OR char_length(p_generation_token) = 0
     OR char_length(p_generation_token) > 64 THEN
    RAISE EXCEPTION 'release_practice_circle_thread: invalid p_generation_token';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts <= 0 OR p_max_attempts > 3 THEN
    RAISE EXCEPTION 'release_practice_circle_thread: invalid p_max_attempts';
  END IF;

  SELECT t.* INTO v_row
  FROM public.practice_circle_threads AS t
  WHERE t.post_key = p_post_key
    AND t.wave = p_wave::SMALLINT
  FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'reserved'
     OR v_row.generation_token IS NULL
     OR v_row.generation_token IS DISTINCT FROM p_generation_token THEN
    released := FALSE;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.practice_circle_threads AS t
  SET status = CASE
        WHEN v_row.attempts >= p_max_attempts THEN 'exhausted'
        ELSE 'reserved'
      END,
      generation_token = NULL,
      updated_at = pg_catalog.now()
  WHERE t.post_key = p_post_key
    AND t.wave = p_wave::SMALLINT;

  released := TRUE;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 留言串 list：一次拿一頁貼文的串，只回 ready
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_practice_circle_threads(
  p_post_keys TEXT[]
)
RETURNS TABLE(
  post_key   TEXT,
  wave       SMALLINT,
  heat       SMALLINT,
  comments   JSONB,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- cardinality 算全部元素：array_length(…, 1) 只看第一維，二維陣列會繞過上限。
  IF p_post_keys IS NULL OR cardinality(p_post_keys) = 0 THEN
    RETURN;
  END IF;
  IF array_ndims(p_post_keys) <> 1 OR cardinality(p_post_keys) > 100 THEN
    RAISE EXCEPTION 'list_practice_circle_threads: invalid p_post_keys';
  END IF;

  RETURN QUERY
  SELECT t.post_key,
         t.wave,
         t.heat,
         t.comments,
         t.updated_at
  FROM public.practice_circle_threads AS t
  WHERE t.post_key = ANY (p_post_keys)
    AND t.status = 'ready'
  ORDER BY t.post_key, t.wave;
END;
$$;

-- ---------------------------------------------------------------------------
-- 狀態查詢：唯讀判斷既有的列還值不值得再認領（同 list_practice_moment_slot_states）
-- ---------------------------------------------------------------------------
-- Edge 補生成時要先知道哪些列已經 ready、已耗盡、或租約中；只看 list 的話分不出
-- 「還沒生成」與「已耗盡」，會一直對耗盡的列呼叫 reserve（每次都鎖帳本）。
-- 查詢與 reserve 之間仍可能有競態，Edge 之後一定要再走 reserve，帳本與 attempts 的
-- 原子 gate 不變。
CREATE OR REPLACE FUNCTION public.list_practice_circle_post_states(
  p_since         DATE,
  p_until         DATE,
  p_max_attempts  INTEGER DEFAULT 3,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE(
  author_id TEXT,
  post_date DATE,
  slot      SMALLINT,
  status    TEXT,
  claimable BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_since IS NULL OR p_until IS NULL THEN
    RAISE EXCEPTION 'list_practice_circle_post_states: p_since and p_until are required';
  END IF;
  IF p_until < p_since OR p_until - p_since > 7 THEN
    RAISE EXCEPTION 'list_practice_circle_post_states: invalid date range';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts <= 0 OR p_max_attempts > 3 THEN
    RAISE EXCEPTION 'list_practice_circle_post_states: invalid p_max_attempts';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'list_practice_circle_post_states: invalid p_lease_seconds';
  END IF;

  RETURN QUERY
  SELECT cp.author_id,
         cp.post_date,
         cp.slot,
         cp.status,
         (cp.status = 'reserved'
          AND cp.attempts < p_max_attempts
          AND (cp.generation_token IS NULL
               OR cp.reserved_at <= pg_catalog.now() - make_interval(secs => p_lease_seconds)))
           AS claimable
  FROM public.practice_circle_posts AS cp
  WHERE cp.post_date BETWEEN p_since AND p_until
  ORDER BY cp.post_date, cp.author_id, cp.slot;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_practice_circle_thread_states(
  p_post_keys     TEXT[],
  p_max_attempts  INTEGER DEFAULT 3,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE(
  post_key  TEXT,
  wave      SMALLINT,
  status    TEXT,
  claimable BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_post_keys IS NULL OR cardinality(p_post_keys) = 0 THEN
    RETURN;
  END IF;
  IF array_ndims(p_post_keys) <> 1 OR cardinality(p_post_keys) > 100 THEN
    RAISE EXCEPTION 'list_practice_circle_thread_states: invalid p_post_keys';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts <= 0 OR p_max_attempts > 3 THEN
    RAISE EXCEPTION 'list_practice_circle_thread_states: invalid p_max_attempts';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'list_practice_circle_thread_states: invalid p_lease_seconds';
  END IF;

  RETURN QUERY
  SELECT t.post_key,
         t.wave,
         t.status,
         (t.status = 'reserved'
          AND t.attempts < p_max_attempts
          AND (t.generation_token IS NULL
               OR t.reserved_at <= pg_catalog.now() - make_interval(secs => p_lease_seconds)))
           AS claimable
  FROM public.practice_circle_threads AS t
  WHERE t.post_key = ANY (p_post_keys)
  ORDER BY t.post_key, t.wave;
END;
$$;

-- ---------------------------------------------------------------------------
-- 審稿 claim：每次 4A.7 審稿前扣今天的審稿帳本（上限 200）
-- ---------------------------------------------------------------------------
-- 單一 UPDATE 帶 `claimed < p_daily_cap` 條件：列鎖讓併發也不會超過上限。
-- 回傳這次有沒有扣到，以及扣完（或沒扣到時）今天已用的次數。
CREATE OR REPLACE FUNCTION public.claim_practice_circle_review(
  p_daily_cap INTEGER
)
RETURNS TABLE(claimed BOOLEAN, claimed_count INTEGER)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ledger_date DATE;
  v_count       INTEGER;
BEGIN
  IF p_daily_cap IS NULL OR p_daily_cap <= 0 OR p_daily_cap > 200 THEN
    RAISE EXCEPTION 'claim_practice_circle_review: invalid p_daily_cap';
  END IF;

  v_ledger_date := (pg_catalog.now() AT TIME ZONE 'Asia/Taipei')::DATE;
  INSERT INTO public.practice_circle_daily_ledger AS l (
    ledger_date, kind, claimed, updated_at
  ) VALUES (
    v_ledger_date, 'review', 0, pg_catalog.now()
  )
  ON CONFLICT (ledger_date, kind) DO NOTHING;

  UPDATE public.practice_circle_daily_ledger AS l
  SET claimed = l.claimed + 1,
      updated_at = pg_catalog.now()
  WHERE l.ledger_date = v_ledger_date
    AND l.kind = 'review'
    AND l.claimed < p_daily_cap
  RETURNING l.claimed INTO v_count;

  IF FOUND THEN
    claimed := TRUE;
    claimed_count := v_count;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT l.claimed INTO v_count
  FROM public.practice_circle_daily_ledger AS l
  WHERE l.ledger_date = v_ledger_date
    AND l.kind = 'review';

  claimed := FALSE;
  claimed_count := v_count;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 花費累加：一次 upsert 把這次的估算金額加進當天，回傳累加後的值（I10）
-- ---------------------------------------------------------------------------
-- 回傳累加後的值是刻意的：Edge 端用 `after - p_usd < budget <= after` 判斷「這一次
-- 剛好跨過門檻」，保險絲事件一天恰好一筆（同 increment_practice_chat_daily_cost）。
CREATE OR REPLACE FUNCTION public.add_practice_circle_cost(
  p_day DATE,
  p_usd NUMERIC
)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_total NUMERIC;
BEGIN
  IF p_day IS NULL THEN
    RAISE EXCEPTION 'add_practice_circle_cost: p_day is required';
  END IF;
  -- PG 的 numeric NaN 之間相等，直接用 `= 'NaN'::NUMERIC` 判。
  IF p_usd IS NULL
     OR p_usd = 'NaN'::NUMERIC
     OR p_usd = 'Infinity'::NUMERIC
     OR p_usd = '-Infinity'::NUMERIC
     OR p_usd < 0 THEN
    RAISE EXCEPTION 'add_practice_circle_cost: p_usd must be a finite non-negative number';
  END IF;

  INSERT INTO public.practice_circle_daily_cost AS c (cost_date, spent_usd, updated_at)
  VALUES (p_day, p_usd, pg_catalog.now())
  ON CONFLICT (cost_date) DO UPDATE
    SET spent_usd  = c.spent_usd + EXCLUDED.spent_usd,
        updated_at = pg_catalog.now()
  RETURNING c.spent_usd INTO v_total;

  RETURN v_total;
END;
$$;

-- ---------------------------------------------------------------------------
-- 權限：一律 service_role only（client 永遠經 Edge），最後才切成 definer
-- ---------------------------------------------------------------------------
-- Edge 讀今天的花費是直接 select（同 cost_fuse.ts），所以 service_role 要明確的 SELECT，
-- 不依賴專案的 default privileges。
GRANT SELECT ON TABLE public.practice_circle_daily_cost TO service_role;

REVOKE ALL ON FUNCTION public.reserve_practice_circle_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  TEXT, TEXT, INTEGER, INTEGER, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_practice_circle_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  TEXT, TEXT, INTEGER, INTEGER, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_practice_circle_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  TEXT, TEXT, INTEGER, INTEGER, INTEGER
) TO service_role;
ALTER FUNCTION public.reserve_practice_circle_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  TEXT, TEXT, INTEGER, INTEGER, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.commit_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commit_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;
ALTER FUNCTION public.commit_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.release_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, INTEGER
) TO service_role;
ALTER FUNCTION public.release_practice_circle_post(
  TEXT, DATE, INTEGER, TEXT, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.publish_practice_circle_viral_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.publish_practice_circle_viral_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_practice_circle_viral_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;
ALTER FUNCTION public.publish_practice_circle_viral_post(
  TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_posts(
  DATE, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_posts(
  DATE, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_posts(
  DATE, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER
) TO service_role;
ALTER FUNCTION public.list_practice_circle_posts(
  DATE, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.reserve_practice_circle_thread(
  TEXT, INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_practice_circle_thread(
  TEXT, INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_practice_circle_thread(
  TEXT, INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER
) TO service_role;
ALTER FUNCTION public.reserve_practice_circle_thread(
  TEXT, INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.commit_practice_circle_thread(
  TEXT, INTEGER, TEXT, JSONB, TEXT, TEXT
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commit_practice_circle_thread(
  TEXT, INTEGER, TEXT, JSONB, TEXT, TEXT
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_practice_circle_thread(
  TEXT, INTEGER, TEXT, JSONB, TEXT, TEXT
) TO service_role;
ALTER FUNCTION public.commit_practice_circle_thread(
  TEXT, INTEGER, TEXT, JSONB, TEXT, TEXT
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.release_practice_circle_thread(
  TEXT, INTEGER, TEXT, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_practice_circle_thread(
  TEXT, INTEGER, TEXT, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_practice_circle_thread(
  TEXT, INTEGER, TEXT, INTEGER
) TO service_role;
ALTER FUNCTION public.release_practice_circle_thread(
  TEXT, INTEGER, TEXT, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_threads(TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_threads(TEXT[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_threads(TEXT[]) TO service_role;
ALTER FUNCTION public.list_practice_circle_threads(TEXT[]) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_post_states(
  DATE, DATE, INTEGER, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_post_states(
  DATE, DATE, INTEGER, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_post_states(
  DATE, DATE, INTEGER, INTEGER
) TO service_role;
ALTER FUNCTION public.list_practice_circle_post_states(
  DATE, DATE, INTEGER, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.list_practice_circle_thread_states(
  TEXT[], INTEGER, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_practice_circle_thread_states(
  TEXT[], INTEGER, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_practice_circle_thread_states(
  TEXT[], INTEGER, INTEGER
) TO service_role;
ALTER FUNCTION public.list_practice_circle_thread_states(
  TEXT[], INTEGER, INTEGER
) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.claim_practice_circle_review(INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_practice_circle_review(INTEGER) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_practice_circle_review(INTEGER) TO service_role;
ALTER FUNCTION public.claim_practice_circle_review(INTEGER) SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.add_practice_circle_cost(DATE, NUMERIC) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.add_practice_circle_cost(DATE, NUMERIC) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_practice_circle_cost(DATE, NUMERIC) TO service_role;
ALTER FUNCTION public.add_practice_circle_cost(DATE, NUMERIC) SECURITY DEFINER;

COMMENT ON TABLE public.practice_circle_posts
IS 'Global practice circle posts by passersby and city accounts: one row per (author_id, post_date, slot). Never stores user-derived content. Model calls are capped by attempts (3 per row) and by the daily ledger (132 post claims per Taipei day). Viral posts (V01-V20) are curated, published once globally, and never call a model.';
COMMENT ON TABLE public.practice_circle_threads
IS 'Global comment threads for her posts (g:) and circle posts (c:), one row per (post_key, wave). Comments are immutable after commit. Her comments only appear on her own posts.';
COMMENT ON TABLE public.practice_circle_daily_ledger
IS 'Global per-Taipei-day claim ledger for circle generation. CHECK caps: post 132, thread 400, review 200. Incremented only inside claiming RPCs.';
COMMENT ON TABLE public.practice_circle_daily_cost
IS 'Estimated DeepSeek spend for the practice circle per Taipei day (D27 fuse). Service role reads it directly; writes go through add_practice_circle_cost.';
COMMENT ON FUNCTION public.reserve_practice_circle_post(TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER)
IS 'Leases one circle post slot. A successful claim increments attempts and the Taipei-day post ledger in the same transaction; a full ledger returns cap_reached without changing any row.';
COMMENT ON FUNCTION public.commit_practice_circle_post(TEXT, DATE, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT)
IS 'Token-fenced commit of a generated circle post. Conditional-tier posts require review_status passed.';
COMMENT ON FUNCTION public.release_practice_circle_post(TEXT, DATE, INTEGER, TEXT, INTEGER)
IS 'Token-fenced release after a failed generation or review. Never deletes the row, never writes a body, never refunds attempts.';
COMMENT ON FUNCTION public.publish_practice_circle_viral_post(TEXT, DATE, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
IS 'Publishes a curated viral post as ready without a model call or ledger claim. Each viral id can exist once globally; a repeat returns published = false with reason already_published, and a taken slot returns reason slot_taken.';
COMMENT ON FUNCTION public.list_practice_circle_posts(DATE, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER)
IS 'Reads ready circle posts newest first with a (posted_at, post_key) keyset cursor; posts scheduled after p_until stay hidden.';
COMMENT ON FUNCTION public.reserve_practice_circle_thread(TEXT, INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER)
IS 'Leases one thread wave after checking the post is ready and the wave rules hold. A successful claim increments the Taipei-day thread ledger in the same transaction.';
COMMENT ON FUNCTION public.commit_practice_circle_thread(TEXT, INTEGER, TEXT, JSONB, TEXT, TEXT)
IS 'Token-fenced commit of one thread wave after validating every comment: numbers continue across waves, parents must exist, bodies must be trimmed. Heat 2+ requires review_status passed.';
COMMENT ON FUNCTION public.release_practice_circle_thread(TEXT, INTEGER, TEXT, INTEGER)
IS 'Token-fenced release of a thread wave. Never deletes the row, never writes comments, never refunds attempts.';
COMMENT ON FUNCTION public.list_practice_circle_threads(TEXT[])
IS 'Reads ready thread waves for up to 100 post keys.';
COMMENT ON FUNCTION public.list_practice_circle_post_states(DATE, DATE, INTEGER, INTEGER)
IS 'Read-only status of existing circle post rows in a date range (at most 8 days), with whether each is claimable now; Edge still has to reserve afterwards.';
COMMENT ON FUNCTION public.list_practice_circle_thread_states(TEXT[], INTEGER, INTEGER)
IS 'Read-only status of existing thread waves for up to 100 post keys, with whether each is claimable now.';
COMMENT ON FUNCTION public.claim_practice_circle_review(INTEGER)
IS 'Claims one review call from the Taipei-day review ledger if it is below the cap.';
COMMENT ON FUNCTION public.add_practice_circle_cost(DATE, NUMERIC)
IS 'Service-role-only accumulator for the practice circle daily DeepSeek cost fuse. Returns the post-increment total.';

NOTIFY pgrst, 'reload schema';
