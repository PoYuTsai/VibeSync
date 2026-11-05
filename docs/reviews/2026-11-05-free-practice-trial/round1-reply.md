發現 **2 項 P2**，未見 P0／P1。需修正或由 Eric 明確接受風險，才能通過審查閘門。全程未修改檔案。

1. **P2：同場重送可能被錯誤擋成試玩用完。**  
   [handler.ts:4847](/tmp/claude-1000/-home-eric1-work-VibeSync/58411fbf-b211-4f9a-90a4-15d396307a2d/scratchpad/packet-trial-r1/source/supabase/functions/practice-chat/handler.ts:4847)  
   Free 今天已用 2 場，同一新 `session_id` 的 A、B 請求重疊：B 先讀到尚未結算；A 隨後結算第 3 場；B 再讀總用量便直接收到 429。此時同場已結算，權威 RPC 原本會放行，卻被較舊的預判狀態攔截。逾時重送也可能觸發。應在拒絕前重讀該場結算狀態，或將場次與用量判定合併為一致的資料庫操作。

2. **P2：正式資料表建索引會阻塞寫入。**  
   [20261105120000_practice_free_trial.sql:9](/tmp/claude-1000/-home-eric1-work-VibeSync/58411fbf-b211-4f9a-90a4-15d396307a2d/scratchpad/packet-trial-r1/source/supabase/migrations/20261105120000_practice_free_trial.sql:9)  
   一般 `CREATE INDEX` 即使索引結果為空，仍須掃描既有資料表，期間阻塞帳本寫入。若整份 migration 使用同一交易，前面 `ALTER TABLE` 的排他鎖還會持續到建索引完成，影響讀取。應拆出交易外的 `CREATE INDEX CONCURRENTLY`，或提供資料量、執行時間及維護窗證據。實際阻塞時間未核實。[PostgreSQL 索引文件](https://www.postgresql.org/docs/current/sql-createindex.html)、[鎖定文件](https://www.postgresql.org/docs/current/explicit-locking.html)。

其餘靜態檢查結果：

- 旗標關閉時，既有結算 RPC 與參數保持一致；付費與測試帳號維持原路徑。
- 未找到提示／拆解繞過首次結算的路徑。已結算的付費場轉 Free 不追計；同場重送不重複計場，仍受 20 回覆上限約束。
- wrapper 未見輸出變數歧義，權限撤銷與授權正確。試玩拒絕不留下該 RPC 交易內的扣額度、計場或半寫入；先前模型成本與限流紀錄仍可能存在，客戶端收到 429。
- status 已驗證身分，查詢限定本人，不呼叫模型。`AGENTS.md` 的例外範圍符合 Practice 規格。

273 個封包檔案雜湊全部吻合，審查 head 為 `44f091cb17f29ec18e9ee1e5d2bfb971ab005b29`。未重跑測試；3466 通過及 PGlite 通過是封包提供的證據。真實多連線併發、正式 migration 執行程序及舊 iOS 解析安全均未核實；429 欄位型別與既有格式一致，但封包沒有客戶端程式。部署仍應遵守 migration → Edge（旗標關閉）→ 新版 App → 核准開旗標的順序。

VERDICT: APPROVED_WITH_RISK