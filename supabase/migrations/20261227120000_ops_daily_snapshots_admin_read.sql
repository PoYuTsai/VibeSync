-- 維運日帳：讓後台管理員讀得到（只讀）。
--
-- 後台的手機版「今日」頁要顯示每天的彙總數字。後台是用登入的管理員身分
-- （authenticated 角色＋admin_users 白名單）讀資料，跟它讀 revenue_events、
-- subscriptions 的方式一樣（見 20260526003000、20260526006000）。
--
-- 只開「讀」：一般登入用戶因為 policy 不成立，一列都讀不到；沒登入的 anon 連表
-- 都碰不到。寫入仍然只有 service_role（ops-digest 函式）。日帳裡只有彙總數字，
-- 沒有任何一個用戶的資料。
--
-- 不變式：
-- A1 authenticated 只有 SELECT，沒有 INSERT、UPDATE、DELETE。
-- A2 SELECT 要過 public.is_admin_user()；不是管理員讀到 0 列。
-- A3 anon 沒有任何權限。
-- A4 彙總函式 ops_build_daily_snapshot 的執行權不變：只有 service_role。

GRANT SELECT ON TABLE public.ops_daily_snapshots TO authenticated;

DROP POLICY IF EXISTS "Admins can read ops_daily_snapshots"
  ON public.ops_daily_snapshots;
CREATE POLICY "Admins can read ops_daily_snapshots"
  ON public.ops_daily_snapshots
  FOR SELECT TO authenticated
  USING (public.is_admin_user());

NOTIFY pgrst, 'reload schema';
