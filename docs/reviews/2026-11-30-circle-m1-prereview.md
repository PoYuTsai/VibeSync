# 生活圈 M1 migration 預審紀錄（2026-11-30）

- 對象：`supabase/migrations/20261130140000_practice_circle_global.sql`，以及兩支契約測試 `circle_global_migration_source_test.ts`、`circle_global_migration_postgres_test.ts`。預審時的 head 是 `85508b0`。
- 預審者：另一個獨立的 Claude 子代理。
  - 它只讀，沒看過撰寫者的結論，自己在 PGlite 跑重現。
  - 這是預審，不是 R3 的主審。主審要找沒寫過這段程式的模型家族（不是 Claude）。
- 結論：沒有 P0、P1，有 2 個 P2、10 個 P3。每一條都對照原始碼核對過，處理方式如下。修正在 `5211c91`。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P2 | 審稿的兩條 CHECK 遇到 `review_status` 是 NULL 時會放行：`NULL IN (...)` 是 NULL，CHECK 會過。只有 RPC 擋得住，直接寫表擋不住 | 修：改成 `coalesce(...) IN (...)` 與 `IS NOT DISTINCT FROM`，並補直接寫表的測試 |
| 2 | P2 | 規格說留言編號跨波接續，但 DB 沒驗，第二波從 1 重編也收 | 修：commit 時讀前幾波的編號，這一波要接著編；回覆一定要指向存在的留言 |
| 3 | P3 | 少寫 `parent_n` 也收，讀的一方會拿到 undefined | 修：`parent_n` 一定要寫，頂層留言寫 null |
| 4 | P3 | `btrim` 只去 ASCII 空格，只有換行或全形空白的內文可以 ready；留言存的是沒 trim 的原文 | 修：改用跟 JS `trim` 相同的字元集；留言要求 Edge 先 trim |
| 5 | P3 | 風險分級由呼叫端傳，D22 可以標成 open 跳過審稿；接手可以改分級、改熱度 | 修：CHECK 把分級綁定領域；串的熱度在第一次認領時定下 |
| 6 | P3 | 帳本列在上鎖前不見（例如被手動刪掉）時，`v_used` 是 NULL，認領會放行 | 修：`v_used` 是 NULL 就報錯 |
| 7 | P3 | `search_path` 空字串時 `pg_temp` 排在最前面，暫存 domain 可以劫持 `TEXT` | 修：改成 `pg_catalog, pg_temp`，並補回歸測試。既有的 `increment_practice_chat_daily_cost` 也是同一個寫法，不在這個 PR 的範圍 |
| 8 | P3 | `list_practice_circle_threads` 只看陣列第一維，二維陣列可以繞過 100 個鍵的上限 | 修：改用 `cardinality`，而且只收一維 |
| 9 | P3 | publish 的兩種衝突回同一個答案，Edge 分不出「發過了」與「作者那格被佔走」 | 修：回傳 `reason` |
| 10 | P3 | PR-4 需要、但 M1 沒有的東西 | 部分修：新增兩支唯讀狀態查詢（貼文、留言串）。其他四項記在規格的「留給後面的 PR」：個人頁的回覆分頁、爆文與 M3 保留期、情境圖每天 6 張的計數、花費帳本的日期 |
| 11 | P3 | 測試缺口：GRANT 只驗 SELECT、表權限只驗兩種、`assertDbRejects` 不核對是哪個錯、`[01]` 寫死、留言串接手沒測 | 修：GRANT 白名單、完整的表權限矩陣、可以核對錯誤訊息、`[01]` 綁定 `CIRCLE_SLOT_COUNT`、留言串接手的三個情境 |
| 12 | P3 | 套用時 CREATE TABLE 到 REVOKE 之間有空窗（沿用 repo 既有 migration 的寫法，沒有包 BEGIN／COMMIT） | 不改程式：規格寫明要整份一次套用 |

## 預審確認沒問題的地方

- **帳本的併發**：INSERT … ON CONFLICT DO NOTHING 會等進行中的插入，FOR UPDATE 讓認領排隊；CHECK 再擋住 132／400／200。審稿的 UPDATE 在等待之後會重新檢查上限。
- **鎖的順序**：一律先鎖帳本，再鎖列；commit、release、publish 只鎖列，不會死結。
- **呼叫端能控制的輸入**：帳本日期不能傳入；每日上限與嘗試次數都有上界；沒有任何路徑讓帳本減少或加兩次。
- **狀態轉移**：token fencing 守得住；ready 與 exhausted 是終點；沒有任何路徑退回 attempts。
- **分頁**：keyset `(posted_at, post_key)` 是唯一的；比較與排序都用 C 定序。
- **權限**：anon、authenticated 對四張表與測過的函式都被拒絕。

## 驗證

- 修正後，原始碼測試 39 passed、PGlite 測試 35 passed，PR-2 的生活圈測試也照舊全過。
- 6 個針對修正的突變檢查，每一個都讓原始碼測試與 PGlite 測試同時變紅：
  - 審稿 CHECK 改回會被 NULL 繞過的寫法。
  - `search_path` 改回空字串。
  - 不記錄本波的編號。
  - 拿掉「熱度不能改」。
  - 拿掉「帳本列不見要報錯」。
  - 拿掉分級 CHECK。
