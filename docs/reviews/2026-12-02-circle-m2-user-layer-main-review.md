# 生活圈 M2 migration 主審紀錄（#146）

- 對象：PR-6a（#146）的 M2 migration `supabase/migrations/20261201120000_practice_circle_user_layer.sql`、TS 常數與兩支契約測試。
- 主審：Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。PR-6a 碰使用者資料與 DB migration，是 R3。
- 本機預審另有紀錄：`docs/reviews/2026-12-01-circle-m2-user-layer-prereview.md`。

## 第 1 輪（2026-12-02）

- 審的範圍：base `064d2624f50e32baa661a506f3ad8e59ff095b9d` 到 head `710e9d7341b6ed9de655891fd3d4a757fc44fbe4`。
- 封包 `SHA256SUMS.txt` 的 sha256：`067f763742aab13890800b63b5003db5c64840ee3c6af090b8cb49f13849c40a`。
- 回覆的 sha256：`95d3a4ad557ee9f65c780600e0a5a4fc1a551eb34477de12c5f8780ef9a7caad`。
- 結論：`APPROVED_WITH_RISK`，3 個 P2、3 個 P3，沒有 P0、P1。原文在 #146 的留言。
- Eric 的決定：
  - 第 1 條在這張修掉。
  - 其餘由 Bruce 判斷：便宜的一起改，不改的交回時各寫一句理由，合併時 Eric 再決定接不接受。
  - D7 的算法 Eric 確認照 Bruce 選的，算「送出的留言」。
- Eric 那邊另外用真的 PostgreSQL 16.15、多條連線實測過權限、使用者之間的隔離與並行下的額度，都過（見 #146 的留言）。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P2 | 互動清單的 `LEFT JOIN … ON l.target_kind = 'reply' AND n.id = substr(l.target_key, 3)::UUID`：ON 的條件誰先算不保證，資料變多、換成 Hash Join 之後貼文與留言的讚也會被轉型，整支報 `invalid input syntax for type uuid` | 修：轉型包進 `CASE WHEN l.target_kind = 'reply' THEN … END`；足跡的子查詢同樣包起來。PGlite 新增一則測試，三種讚混在一起，在 6 組 planner 設定下呼叫（每次重新規劃）；改回原本的寫法，這則測試就報上面那個錯。原始碼測試也擋「表欄位的裸轉型」 |
| 2 | P2 | 午夜前開始、午夜後才拿到鎖的請求，日期用交易開始的時間；reserve 在列鎖之前取時間 | 不改（已知風險，寫進規格 5.3 末）：同一個台北日存下來的則數不會超過額度，跨日那一瞬間多放的量跟使用者 23:59 與 00:01 各送一輪是同一回事；列鎖只等幾毫秒，租約 120 秒 |
| 3 | P2 | 晚到的 AI 回覆可能被已讀越過；已讀收未來 5 分鐘內的時間 | 修便宜的兩項：commit 的 `visible_at` 用 `clock_timestamp()`（實際寫入的時刻），已讀時刻最多記到現在（不帶已讀時刻時照舊不記）。殘餘：寫進去之後、交易提交之前那一瞬間標的已讀仍可能越過，要完全消除得換成伺服器發的已讀水位；影響只是未讀數少算一則，寫進規格的已知風險 |
| 4 | P3 | 懶補拿不到生成要用的資料（`parent_ref`、作者、深度） | 修：reserve 認領到時回 `post_key`、`parent_ref`、`author_kind`、`author_id`、`depth`，沒認領到都是 NULL。要回的那則留言與上下文用分支清單讀 |
| 5 | P3 | release 會清掉 token，之後拿同一個 token 認領會成功 | 不改（同 M1）：規格 5.3 末寫進 PR-7 要遵守的事，每次認領（包括 release 之後重試）都用新產生的 token，要有測試 |
| 6 | P3 | 隔很久才重送同一個 id，會先被顯示時刻的時間窗擋掉 | 修：先判重、再驗時間窗；新的回覆照樣要在範圍內 |

- 主審列的殘餘風險裡，PR-7 要保留的契約也寫進規格 5.3 末：測試帳號豁免、方案額度與 user id 由伺服器端決定；`duplicate` 而 AI id 是 NULL 不要補建；最後一次的租約過期的列一直是 pending、照樣算進同一串每天 6 次。
- 範圍外、沒有在這張動：既有的 `increment_model_usage` 跨 UTC 日的計數倒退風險（主審建議另案）。

### 修正與驗證

- 修正 commit：`53c8cfe`。
- reserve 的回傳欄位變了：舊版 M2 如果套用在任何還留著的資料庫上，要先 DROP 這支函式再套（正式環境還沒套用）。
- 原始碼測試 21 passed（新增 3 則），PGlite 測試 54 passed（新增 4 則、改 3 則）。
- 這一輪的突變 21 個全部變紅，其中 15 個只跑 PGlite，確認真 Postgres 的測試自己就抓得到。突變的內容：
  - 互動清單或足跡改回裸轉型（足跡的子查詢原本就不會報錯，只有原始碼測試擋）。
  - commit 改回交易開始的時刻，或不推 visible_at。
  - 已讀直接存，或用 LEAST 不先判 NULL。
  - reserve 少回或回錯欄位，或沒認領到也回欄位。
  - 時間窗搬回判重之前、只驗 reply、整個拿掉、拿掉下限，或搬到額度之後。
