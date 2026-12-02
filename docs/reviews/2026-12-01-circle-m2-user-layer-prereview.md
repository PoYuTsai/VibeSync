# 生活圈 M2 migration 預審紀錄（2026-12-01）

- 對象：PR-6a 的 `supabase/migrations/20261201120000_practice_circle_user_layer.sql`、TS 常數 `circle_user_db_contract.ts`，以及兩支契約測試 `circle_user_layer_migration_source_test.ts`、`circle_user_layer_migration_postgres_test.ts`。預審時的 head 是 `4972427`（只在本機，還沒推送）。
- 預審者：另一個獨立的 Claude 子代理。
  - 它只讀，沒看過撰寫者的結論，自己跑了兩支測試（原始碼 17 passed、PGlite 34 passed）。
  - 這是預審，不是主審。PR-6a 碰使用者資料與 DB migration，是 R3；主審要找沒寫過這段程式的模型家族（不是 Claude）。
- 結論：沒有 P0、P1，有 2 個 P2、11 組 P3，判定 `APPROVED_WITH_RISK`（P2 修掉或 Eric 明確接受就解除）。兩個 P2 都修了，P3 除了第 10 項（接受）和第 13 項的兩個測試限制，其餘都修了。修正在 `7b098d8`。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P2 | 規格留給 M2 的讀取沒做：8.4、8.5 的 likedByMe，8.1 的近 14 天互動話題，D8、11.4 要的送出前額度狀態。PR-7 只能直接讀表（違反只走 RPC 的規則），或再加一支 migration；App 也要送出被拒才知道額度用完 | 修：加 `list_practice_circle_likes`（從給的鍵裡挑出按過讚的，一次最多 500 個鍵）、`list_practice_circle_interactions`（近 14 天，DB 容許到 15 天，最多 500 筆；留言與分支節點的讚換成它所在的貼文）；狀態加 `replies_today` |
| 2 | P2 | 7.4「同一串、同一使用者、同一天，AI 最多回 6 次」交給 Edge，但 Edge 數不到：分支只回看得到的 AI 列，懶補只回 pending。10 分鐘內連送 10 則，她的延遲是 10–90 分鐘，Edge 看到 0 則，10 則都會叫模型 | 修：DB 在寫入時、同一把鎖底下數。數的是走模型的 AI 列（還在等的、已經 commit 的、次數用完的）；決策閘直接給的按讚不算。滿了照樣存回覆、照樣扣額度，但不建 AI 列，回 `ai_capped` |
| 3 | P3 | AI 列的 `author_id` 是 NULL 時，U4 的 CHECK 得到 NULL 會放行，她的回覆可以掛在生活圈貼文底下 | 修：`ai_shape` 加 `author_id IS NOT NULL`，補直接寫表的測試 |
| 4 | P3 | 留言鍵沒錨定也不正規：`{post_key}#X#w0.1`、`{post_key}##w0.1` 會過；編號可以補 0，`#w0.03` 會對到 3 樓，同一則留言可以按兩次讚、回報兩次 | 修：每一處都改成 `#w[0-2]\.[1-9][0-9]{0,2}`（同 M1 的 1–999），接在貼文鍵後面而且只接一段；回覆對象、按讚、回報、likedByMe 都只收這個形 |
| 5 | P3 | 空陣列會 RAISE（`array_ndims('{}')` 是 NULL），M1 是回空結果 | 修：分支、懶補、likedByMe 都先回空結果 |
| 6 | P3 | 懶補清單把次數用完的列標成能認領，白佔懶補的名額；也沒有顯示時刻可以排優先 | 修：次數用完的不算能認領；附 `visible_at`，最早該出現的排前面 |
| 7 | P3 | 測試帳號一律被限流，repo 其他地方都豁免（`reserve_practice_moment_slot` 的 `p_count_user_usage`、Edge 的 `enforceModelRateLimit`）；之後再加參數會改簽名 | 修：reserve 加 `p_count_user_usage`，測試帳號傳 FALSE、不計 per-user 用量，傳 NULL 直接 RAISE |
| 8 | P3 | 足跡用新近度取 30 筆，比較舊的越界會被擠掉，但它是 10.1 的第一優先；也沒有對象欄位，他回路人的留言會被讀成「她沒回」 | 修：越界的排最前面；每則回覆附 `parent_ref` 與 `parent_author_kind`（回貼文本身算她；回留言看那則留言的作者；回分支節點看那則 AI 回覆的作者） |
| 9 | P3 | 晚到的 commit 永遠不算未讀：visible_at 是建立時定的，懶補晚寫進來的回覆時間比已讀早，活動頁游標也可能已經過了它；未讀數也沒排除靜音的帳號 | 修：commit 時把 visible_at 推到 commit 的時刻（ignore 不改）；未讀數與活動頁都不算靜音的帳號 |
| 10 | P3 | 取消再按可以繞過每日 500 個讚的上限 | 不改（接受）：上限數的是今天按下、還在的讚，存下來的讚不會超過 500；切換只寫一列、不叫模型，濫用交給 PR-7 的 Edge 限流。寫進規格的 M2 實作定案與 migration 的「DB 不保證」 |
| 11 | P3 | 足跡用的 `(user_id, author_id, created_at DESC)` 索引，足跡查詢用不到 | 修：拿掉；規格註明不建 |
| 12 | P3 | 流程：12.1 承諾的 30 天刪除靠 M3，PR-7 上線前要先套用；D7 還寫「會得到 AI 回應的回覆數」，修訂二十二卻說第 2 節沒改；PR-4b「接手要用新 token」要帶進 PR-7 | 修：規格寫明 M3 要在 PR-7 上線前套用；D7 改寫成送出的回覆數並標成待 Eric 確認，修訂二十二同步改說法；reserve 拿舊 token 接手直接 RAISE |
| 13 | P3 | 測試缺口：PGlite 用 superuser 套用；並行只看語句順序；台北午夜只有在 UTC 16–24 點跑才分得出台北與 UTC；空陣列、別串的 `u:` 父節點、路人與城市帳號沒測；權限只測 13 支 RPC 裡的 1 支 | 部分修：台北午夜改驗 `AT TIME ZONE 'Asia/Taipei'` 之後是 00:00；補空陣列、別串的父節點、路人與城市帳號；15 支 RPC 逐一驗 anon、authenticated 都被拒。superuser 與真並行沒做，見下一節 |

## 已知限制（接受，沒改）

- **PGlite 以 superuser 套用 migration**，函式擁有者的權限（例如對 `increment_model_usage` 的 EXECUTE）沒有真的驗到。正式環境的 migration 都由同一個擁有者套用，M2 的函式與 `increment_model_usage` 擁有者相同，擁有者本來就有 EXECUTE。M1 也是同樣的限制。
- **並行**：PGlite 是單一連線，沒辦法真的並行。原始碼測試釘住「先上鎖、再數、再寫」的語句順序，鎖用 `pg_advisory_xact_lock`，跟 M1 的帳本同一種寫法。

## 預審確認沒問題的地方

- **額度**：數量在 advisory lock 之後才讀；函式是 VOLATILE，讀到的是上鎖後的新快照。
- **重送**：同一個回覆 id 在檢查額度之前就回原本那筆。
- **回覆對象與 U4**：對象都有驗；她的 AI 回覆只在她自己貼文的分支。
- **AI 回覆的狀態機**：最多 2 次、租約接手、次數用完轉 exhausted 都對。
- **限流**：只有真的認領到才計數，超限 RAISE 會整筆 rollback。
- **token fencing** 守得住。
- **可見性**：分支、活動頁、足跡的過濾都對。
- **權限**：表開 RLS、沒有 policy；REVOKE 齊全；先以 invoker 建立、最後切成 definer；內部工具誰都不能呼叫；沒有動態 SQL；不寫 M1 的表；四張表都 cascade。
- **PL/pgSQL**：沒有欄位名稱或 OUT 參數的歧義。
- **Postgres 版本**：沒有用到 PG16 以上才有、或只在 PGlite 能跑的東西。

## 驗證

- 修正後，原始碼測試 18 passed、PGlite 測試 50 passed（原本 34 則，新增 16 則）。
- 突變測試 68 個（原本的 30 個加上 38 個針對這次修正的），每一個都讓測試變紅。新的突變包括：拿掉同一串 6 次的上限、上限跨天或跨串數、按讚也算進上限、測試帳號也計用量、允許拿舊 token 接手、晚到的 commit 不推 visible_at、未讀數或活動頁算進靜音的帳號、likedByMe 不分使用者、互動的讚不換成貼文、足跡不是越界優先、足跡對象一律當成她、懶補清單不照顯示時刻排、AI 列允許 NULL 作者、留言鍵允許補 0 或不錨定、空陣列 RAISE、台北日改用 UTC、likedByMe 開放給 authenticated。
