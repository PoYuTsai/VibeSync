-- 練習室首局引導：老用戶改看「上線日之前有沒有聊過」。
--
-- 只換掉內部函式 practice_guide_lock_progress 判斷分組的那一行；不改表、不動既有的列、不改權限與其他 RPC。
--
-- 為什麼：
--   20261222120000 的 G2 是「建進度列時已有成功回覆＝legacy」。新帳號的第一則聊天比進度同步早到
--   （網路慢、開關剛打開），就會被當成老用戶，而且分組不會再變，之後的講解永遠看不到。
--
-- 改成（取代原本的 G2，其餘 G1、G3–G12 不變）：
--   legacy＝建列當時，有一場 created_at 早於上線日、而且已有成功回覆的練習。其他都是 new，跟聊天、同步誰先到無關。
--   分組一樣只在建列時判一次：套用前已經建好的列（含記成 legacy 的）都不重判。開關到現在沒開過，正式環境照理
--   還沒有任何一列；套用前先查一次列數確認。
--
-- 上線日固定寫成 2026-12-25 00:00（台灣時間），不用套用當下的時間：重套、別的環境結果都一樣。
-- PRACTICE_GUIDE_ENABLED 只能在這個時間之後打開。早於它打開，那段時間的新帳號還是可能被當成老用戶。
-- 上線日到開關打開之間才開始聊的人算 new：第一局已經過了，會看到還沒看過的溫度計與提示按鈕講解。
--
-- 失敗情境對照：
--   情境                                     結果
--   新帳號第一則先入帳、之後才同步           new，has_successful_chat=true；溫度計、提示照樣能講
--   新帳號先同步、之後才聊                   new（跟原本一樣）
--   上線日前聊過、之後又聊                   legacy，三幕都不給
--   上線日前只建了場次、沒有回覆             new
--   讀證據的同時剛好有一則入帳               三個判斷來自同一次讀取，不會互相矛盾
--   這支還沒套用就打開開關                   照舊規則判，不會出錯，但先聊後同步的新帳號看不到講解
--
-- 上線順序：先套這支，再打開 PRACTICE_GUIDE_ENABLED（照 docs/shared-agent-rules.md 的單檔流程，不要
-- supabase db push）。App 與 Edge 都不依賴它，不用一起上。
-- 重跑：安全，結果一樣。不用包交易：只有換函式與收權限兩句，單獨成立都沒問題，也不鎖任何使用中的表。
-- 退回：重跑 20261222120000（整支可重跑），或只執行裡面同名函式的 CREATE OR REPLACE；不用動資料。
--
-- 契約測試：supabase/functions/practice-chat/practice_guide_migration_postgres_test.ts（PGlite）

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
  v_legacy   BOOLEAN;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'practice_guide: p_user_id is required';
  END IF;

  -- 三個一次讀完：分開讀的話，中間剛好有一則入帳，會變成「老用戶卻沒聊過」，被表上的 CHECK 退回。
  SELECT
    COALESCE(bool_or(s.ai_count > 0), FALSE),
    COALESCE(bool_or(s.hint_count > 0), FALSE),
    COALESCE(bool_or(
      s.ai_count > 0 AND s.created_at < TIMESTAMPTZ '2026-12-25 00:00:00+08'
    ), FALSE)
  INTO v_has_chat, v_has_hint, v_legacy
  FROM public.practice_chat_sessions AS s
  WHERE s.user_id = p_user_id;

  INSERT INTO public.practice_guide_progress (
    user_id, cohort, has_successful_chat, has_used_hint
  )
  VALUES (
    p_user_id,
    CASE WHEN v_legacy THEN 'legacy' ELSE 'new' END,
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

-- CREATE OR REPLACE 會保留原本的權限；再收一次，單獨看這支也知道誰都不能直接呼叫。
REVOKE ALL ON FUNCTION public.practice_guide_lock_progress(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
