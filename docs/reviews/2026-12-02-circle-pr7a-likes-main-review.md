# 生活圈 PR-7a（伺服器端的按讚）主審紀錄（#148）

- 對象：PR-7a（#148）：`practice_circle_like` mode、`likedByMe` 與 `canLike`、M2 的包裝 `circle_user_store.ts`，全部藏在旗標 `MOMENT_CIRCLE_LIKES_ENABLED` 後面。
- 主審：Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。碰使用者資料與新的 Edge mode，是 R2。
- 本機預審另有紀錄：`docs/reviews/2026-12-02-circle-pr7a-likes-prereview.md`。

## 第 1 輪（2026-12-02）

- 審的範圍：base `1b57181`（#147 合併後的 main）到 head `87cd47fa3540654856e3424d7784bac190ebd3b3`。
- 封包 `SHA256SUMS.txt` 的 sha256：`7216cd5a7712242c8ecb43c3d569b0a8edd4059f63471fd518374c53c3243de5`。
- 回覆的 sha256：`eae5f835c960b7cc4f4d5b1fb4af90b0ebe66cc05a19bf5428aa1218c5d67e1b`。
- 結論：`APPROVED_WITH_RISK`，3 個 P2、2 個 P3，沒有 P0、P1。身分與隔離、對象與 7 天的驗證、寫入的契約、限流與計費、讚數的算法、隱私牆都核對過沒有問題。原文在 #148 的留言。
- Eric 接受先合併（main `6a8e853`），三個 P2 要在打開 `MOMENT_CIRCLE_LIKES_ENABLED` 之前修掉。
- Eric 那邊另外把同一組請求接在 main 與 head 各跑一次（按讚的旗標不開，19 種讀取請求）：狀態碼、完整回應與資料庫呼叫都逐位元組相同。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P2 | 按讚的旗標關著時，`practice_circle_like` 回 404，main 回 400 `invalid_mode`，「關著跟 main 一樣」少了這一條 | Bruce 選定改回跟 main 一樣：`handler.ts` 的路由在旗標關著時不收這個 mode，照舊走原本的驗證回 400。測試拿一個不存在的 mode 當基準，六種旗標值逐一比對狀態碼、回應文字與每一次資料庫、RPC、模型呼叫；生活圈關著、按讚開著也一樣；兩個都開時走得進按讚（先算限流）。`circle_feed_handler.ts` 直接呼叫時的 404 留著當第二道防線 |
| 2 | P2 | 讀 `likedByMe` 沒有時間上限，查詢變慢或連線停住會拖住整頁 | 加 1.5 秒的期限（`CIRCLE_LIKES_READ_DEADLINE_MS`）：過了就用 `abortSignal` 取消請求、記 `practice_circle_likes_timeout`、照預設值回；讀取先回來時清掉計時器。測試涵蓋動態、串詳情、個人頁的貼文與回覆兩個分頁，各試「查詢支援取消」與「不支援取消」：回應不等卡住的讀取、跟沒按過讚時的回應一模一樣，支援取消時真的取消 |
| 3 | P2 | 跨過 7 天邊界重送時，查有沒有按過的那次讀取失敗，會被回成 404 `target_not_found` | 讀取失敗回 500 `practice_circle_failed` 並記 `practice_circle_like_replay_check_failed`，不寫；確認沒有讚才回 404 |
| 4 | P3 | 讀取的 RPC 回 `{data: null, error: null}` 或缺欄位的列時，被當成空結果 | `listCircleLikedKeys`、`listVisibleAiReplyIds` 檢查形狀：不是陣列、列缺了要用的欄位就回 null；空陣列才是真的沒有 |
| 5 | P3 | 隱私牆的 import 檢查只認雙引號的 `from "./…ts"` | 改成每個 `import` 都要認得出來：單雙引號、只有副作用的、動態（字面字串）、`type`、多行、re-export 都跟著走；行首的註解照實拿掉（區塊註解收尾那行後面的程式照看，`*` 開頭的行只有在區塊註解裡才算註解）；認不得的 import 或 from 寫法（例如 `import(變數)`）、區塊註解沒收尾，都讓測試失敗。掃描函式另有自測 |

### 驗證

- 生活圈相關測試：`circle_feed_handler_test.ts` 56 passed（新增 2 則、改 3 則：旗標、7 天邊界重送、隱私牆），`circle_user_store_test.ts` 6 passed（新增 2 則），`circle_feed_test.ts` 10 passed；用到 handler 的 9 支測試 501 passed。
- 突變 22 個全部變紅：路由不看旗標、路由永遠不收按讚、旗標判斷一律開、旗標讀錯變數名、拿掉期限、期限不接 signal、時間到不取消、查詢不接 signal、批次之間不看取消、重送讀不到又回 404、兩支讀取接受錯的形狀或跳過壞的列、掃描放過認不得的 import、只認雙引號、不認動態 import、拿掉 from 的檢查、`*` 開頭的行一律當註解、丟掉區塊註解收尾後的程式（兩種）、不檢查區塊註解沒收尾。
- 本機預審（另一個獨立的 Claude 子代理，唯讀）：`APPROVED`，沒有 P0 到 P2，4 個 P3 都處理了：
  - 兩個旗標都開時沒有走完整 handler 的測試（它做的兩個壞版本都沒被抓到）：補上，並補「生活圈關著、按讚開著」與回覆分頁的期限測試。
  - 掃描用「整行拿掉」處理註解，會漏掉幾種寫法、from 的檢查也沒被自測用到：改成照實追蹤區塊註解，自測補上這幾種寫法與 from 的檢查。
  - 規格寫 M2、M3 已套用但沒有出處：補上（Eric 在 #148 的留言），也補回「30 天刪除才成立」的理由。
  - 紀錄寫「改 2 則」應該是 3 則；讀讚的期限會讓最壞情況多 1.5 秒：規格補上，PR-8 要更新 App 逾時的註解。
