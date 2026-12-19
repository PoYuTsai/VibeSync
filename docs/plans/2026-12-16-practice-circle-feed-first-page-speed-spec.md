# VibeSync「她們的動態」首頁載入優化規格 v2（參考 Threads）

版本 2.0 ｜ 2026-12-16 ｜ 接續 [載入優化規格 v1.1](2026-12-14-practice-circle-feed-load-speed-spec.md)

**打開「她們的動態」時，先畫出手機上已經有的第一頁，再到背景換成最新的。手機上沒有的時候，伺服器在一次請求、最多四輪資料庫往返內回傳第一頁。這兩件事都做到之前，先量測，確定時間花在哪一段。**

本文件說的「首頁」，是打開「她們的動態」時看到的第一頁：「為你推薦」分頁，沒有篩選話題。「追蹤中」與話題頁沿用同樣的做法，但不列為這次的驗收重點。

程式連結固定在 [main 版本 b64968e](https://github.com/PoYuTsai/VibeSync/commit/b64968e7a99d1976882f9026552c7dcbc0f934ac)，也就是 #220 合併後的版本。文中新增的欄位、開關、類別名稱與時間門檻都是建議；既有程式會另外標明。

**閱讀順序**　第 1 節說明截圖卡在哪一步。第 2 節整理 Threads 的做法與我們的差距。第 3 節是動工前的量測，第 4 節是改法，第 5 節是目標，第 6 節是 PR 拆法。要 Eric 決定的事集中在第 7 節。

## 1. 現況：截圖卡在哪一步

### 1.1 截圖是「第一個回應還沒回來」

2026-12-16 的 TestFlight 截圖停在沙漏，標題是「正在讀她們的動態…」，說明是「第一次進來可能要等一下，她們正在寫。」。這個畫面只在 `state == null` 時出現，也就是第一頁的回應還沒回到手機（[practice_circle_feed_screen.dart L546-L553](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart#L546-L553)）。它不是「空的首頁正在補查」，補查的畫面寫的是「正在確認有沒有新動態…」（[L565](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart#L565)）。

所以這段等待，全部花在打開時送出的**那一次** `practice_circle_feed` 請求上。App 在送出之前只讀本機的登入者，沒有其他會擋住的工作。

### 1.2 一次首頁請求經過的步驟

| # | 步驟 | 現在的做法 | 記錄到的時間 |
| --- | --- | --- | --- |
| 1 | App 送出 | 進畫面才送。不碰 Hive，沒有任何本機副本（決定 D7，[providers L5](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/data/providers/practice_circle_providers.dart#L5)）。逾時 16 秒（[L29](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/data/providers/practice_circle_providers.dart#L29)） | 沒有。TestFlight 版看不到 App 的 log，Sentry 的效能追蹤也是關的（`tracesSampleRate = 0`） |
| 2 | 網路 | 4G 的 DNS、TLS 連線與請求往返。Dart 的連線預設閒置 15 秒就關，之後的請求要重新建立連線 | 沒有 |
| 3 | Edge 啟動 | `practice-chat` 一支函式載入 244 個模組：本機 98 個約 2.5 MB，外部 146 個約 1.4 MB（`deno info` 統計的原始碼大小）。冷啟動時要先全部載入 | 沒有。`cold` 只標出這是不是冷啟動後的第一個請求；載入模組的時間發生在請求進來之前，不在數字裡（[circle_timing.ts L15-L16](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_timing.ts#L15-L16)） |
| 4 | 身分驗證 | `auth.getUser(token)`：再呼叫一次 Supabase Auth 伺服器（[handler.ts L2498-L2502](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/handler.ts#L2498-L2502)） | `authMs` |
| 5 | 讀資料 | 純讀取依序跑 7 輪資料庫往返，見 1.3 | `ms` 裡的各段與 `totalMs` |
| 6 | 回傳與畫面 | JSON 回到手機，畫出列表 | 沒有 |
| 7 | 圖片 | 列表畫出來之後，每張圖才開始下載。她的配圖原檔是 JPEG，2026-08-27 實測一張約 2.1 MB（[生成圖規格 L51](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/docs/plans/2026-08-25-practice-moments-generated-images.md?plain=1#L51)），列表照原尺寸解碼（[practice_moment_tile.dart L234](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/presentation/widgets/practice_moment_tile.dart#L234)） | 沒有 |

### 1.3 伺服器裡依序的 7 輪資料庫往返

新版讀取（`readVersion: 2`，開關 `MOMENT_CIRCLE_FAST_READ_ENABLED` 已開）不在請求裡生成內容。剩下的讀取依序是：

| 輪 | 讀什麼 | 程式 | 一定要等前一輪嗎 |
| --- | --- | --- | --- |
| 1 | 抽過哪些角色；同時讀使用者狀態、互動清單 | [phase1 L1960](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L1960)、[herPostsForRead L994-L1006](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L994-L1006) | — |
| 2 | 那些角色的貼文 | 同上，等第 1 輪的角色清單 | 要 |
| 3 | 生活圈候選 40 則 | [candidates L2032](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L2032) | **不用**：只看日期、話題和游標 |
| 4 | 個人化：這一頁的分支、互動話題 | [personal L2081](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L2081) | 要等這一頁（window）確定 |
| 5 | 這一頁的留言串 | [threads L2147](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L2147)、[pageThreads L788](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L788) | **不用等第 4 輪**：這一頁的貼文跟 window 是同一批，只是順序不同 |
| 6 | 還沒有留言的串的狀態 | 同上 | 要等第 5 輪 |
| 7 | 按讚（貼文與預覽留言） | [likes L2167](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L2167)、[markLiked L1851](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/circle_feed_handler.ts#L1851) | 要等第 4、5 輪拿到留言鍵，**不用等第 6 輪** |

加上身分驗證，一次首頁請求要 8 次依序的網路往返。Edge 跟資料庫在同一區時，每次只要幾毫秒到幾十毫秒；不同區時每次可能上百毫秒。

### 1.4 截圖看不出來、但可能是主因的兩件事

- **TestFlight 版本**：如果這支手機的 build 早於 #217（[0cf153b](https://github.com/PoYuTsai/VibeSync/commit/0cf153b3498fafbb37ab7c6c9f700c3b6908461a)），App 不會帶 `readVersion: 2`，伺服器走舊流程，在請求裡先補生成。舊流程的生成死線是 8 秒，列表第一頁最壞超過 12 秒（v1.1 第 0.2 節第 9 項）。這時 #214、#220 的加速都不會生效。
- **新用戶或很久沒來**：現成的貼文不夠時，第一頁是空的，要等背景補完再補查（`refreshAfterMs`）。v1.1 的 PR-7（排程補內容）還沒做。

### 1.5 v1.1 做到哪裡，為什麼剩下的 PR 也救不了這張截圖

v1.1 已完成 PR-2（計時 log，#208）、PR-3（純讀取、生成移到背景，#214）、PR-4（App 帶版本，#217），以及 #219 第 2 項（背景補完後重讀，#220）。還沒做的是 PR-1（單篇正文先出現、列表輪廓）、PR-5（60 秒記憶體快取）、PR-6（圖鑑預讀）、PR-7 與 PR-8。

就算 PR-5、PR-6 都上線，截圖這種情況仍然要等。記憶體快取只在 60 秒內再進來時有用，App 關掉就沒了。預讀則設計成「這次登入第一次正式開啟之後」才做（v1.1 第 6.3 節），而這個紀錄只在記憶體裡，所以 App 每次重新啟動或重新登入後，第一次打開一定要等。這正是 Threads 最在意的情境：從 App 啟動到看到動態。

## 2. Threads 為什麼快，我們差在哪

Threads 沿用 Instagram 的 App 程式與後端，也用 Meta 共用的基礎設施（[6][7]），所以下面多數做法出自 Instagram 與 Facebook 的工程文章。

**出處狀態**　這次的研究環境連不上 engineering.fb.com 與 instagram-engineering.com，內容是從搜尋引擎的摘要讀到的，原文沒有直接開啟。[18] 只有媒體報導。數字只當參考，不當承諾。

| # | Threads／Instagram 的做法 | 我們現在 | 差距 |
| --- | --- | --- | --- |
| T1 | **先畫手機上已有的，再到背景更新**。instagram.com 把一部分狀態存在瀏覽器資料庫，打開就先畫；網路回來的結果先放在另一份，再一次換上。動態畫完的時間快了 2.5%，限時動態列快了 11%（[3]）。Facebook 把還沒看過的動態存在手機上，從存的和新抓的一起挑（[10]）。2024 年 11 月起，Instagram 打開時不再把畫面上的舊貼文整批換掉，新貼文在背景載好，往下滑時才出現（[18]） | 手機上什麼都不存（D7），每次都從沙漏開始 | **最大** |
| T2 | **在使用者打開之前先抓**。Instagram Android 進背景時，在不計費的 Wi-Fi 下、兩次使用之間抓一次還沒看過的動態，由一個集中的預抓元件負責（[4]） | 預讀（PR-6）還沒做；設計成每次登入第一次開啟之後才預讀 | 大 |
| T3 | **縮短送出第一個請求之前的路**。Facebook iOS 發現冷啟動有很大一段花在送出動態請求之前，就把前置條件減到只剩權杖和游標（[9]） | 進畫面立刻送，前置條件只讀本機登入者 | 小 |
| T4 | **第一個回應就帶齊首屏要的資料**，不用第二次請求（[1][2]） | 一次請求就回第一頁，含串預覽與按讚 | 小；但伺服器內部依序 7 輪 |
| T5 | **先暖好連線和伺服器**。冷的加密連線約要 3 次往返；Facebook iOS 先送一個小封包，讓伺服器先開始準備動態（[9]）。改用 QUIC 後，尾端延遲少了 20%（[14]） | 沒有。第一個請求同時付連線、Edge 冷啟動與驗證的成本 | 中 |
| T6 | **貼文在讀之前就做好，讀取只負責挑**。排序在既有的貼文上做，重的工作不放在請求路徑上，背景工作排隊並限流（[7][11][12][13]） | #214 已把生成移到背景；新用戶的第一頁仍可能沒東西可挑（PR-7 未做） | 中（新用戶） |
| T7 | **圖片：佔位資料跟第一個回應一起來，只顯示準備好的**。約 200 位元組的模糊預覽放在 API 回應裡，不多一次往返（[16]）；漸進式 JPEG 少約 10% 資料（[17]）；按畫面順序一張一張預抓（[1]） | 灰色色塊佔位；她的配圖原檔約 2.1 MB，列表照原尺寸解碼 | 中，影響首頁「看起來完整」的時間 |
| T8 | **量「看到新內容的時間」和「等不及就走的人」**。Threads 的 TTNC 從啟動量到「新鮮、個人化的動態」出現，只顯示快取不算；%FIRE 量圖片出現前就離開的比例。他們的理由是：盯著啟動畫面、轉圈或閃爍的骨架太久，使用者就會關掉 App（[5]） | 只有伺服器分段時間，App 端在 TestFlight 量不到 | 中：沒有數字，就不知道先改哪段 |

T8 也提醒一件事：骨架畫面比沙漏好，但仍然算在等。所以第 5 節的目標同時看「多快看到可讀的貼文」和「多快換成最新的」。

## 3. 第 0 步：先量，再決定先改哪一段

這一步不改程式。A 一定要先做，否則量到的可能是舊流程。

| 檢查 | 做法 | 誰 | 看什麼 |
| --- | --- | --- | --- |
| A. TestFlight 版本 | 在 iPhone 的 TestFlight 看這支 build 的編號，對照 Build & Distribute 的 SHA，確認包含 0cf153b（#217） | Eric | 不包含就先發一版包含 #217 的 TestFlight 再量 |
| B. 伺服器分段時間 | Supabase Dashboard → Logs Explorer，取 2026-12-16 12:59（台北；Logs Explorer 用 UTC，是 04:59）#220 的 Edge 部署之後的 20 筆以上，分 `cold: true` 與 `false`。查詢範例在表格下方 | Eric，或有 Dashboard 權限的人 | `authMs`、`preMs`、`totalMs` 的中位數與最大值；`ms` 裡哪一段最長 |
| C. Edge 的整段時間 | 同一個請求在 `function_edge_logs` 的 `execution_time_ms`（兩種 log 用同一個 `execution_id` 對得起來；欄位名以 Logs Explorer 顯示的為準，見 [Supabase 文件](https://supabase.com/docs/guides/observability/advanced-log-filtering)） | 同上 | 冷啟動的請求，`execution_time_ms` 減掉 `preMs + totalMs`，大約就是載入模組的時間 |
| D. 使用者看到的時間 | 照 v1.1 第 8.1 節錄影：點進動態到第一則正文出現。記下每次的時間，事後對照 B 的 `cold` | Bruce 或 Eric | 錄影秒數減掉 `execution_time_ms`，就是網路加上 App 畫面的時間 |
| E. 區域 | Dashboard → Project Settings → General 看資料庫區域；Edge 執行的區域看回應標頭 `x-sb-edge-region`（[Supabase 文件](https://supabase.com/docs/guides/functions/regional-invocation)），或等 4.3 的 S0 把區域記進 log | Eric | 兩個不同區時，每一輪資料庫往返都要跨區 |

B 的查詢範例（舊版 log 結構；Logs Explorer 已改用新結構時，照畫面上的欄位名改）：

```sql
select timestamp, event_message
from function_logs
where event_message like '%"event":"practice_circle_timing"%'
  and event_message like '%"mode":"feed"%'
  and event_message like '%"readVersion":2%'
order by timestamp desc
limit 50
```

**依數字決定先做哪一項**

- 錄影的時間比 `execution_time_ms` 多 1 秒以上：時間花在網路與連線。先做 4.1（手機快照）與 4.2（預讀）。伺服器內部再快，使用者也感覺不出來。
- 冷啟動的請求比例高，而且 C 算出的載入時間明顯：4.2 的預讀兼暖機要先做。
- `totalMs` 中位數超過 600 毫秒：做 4.3 的 S1（平行讀取），再看是哪一段最長。
- `authMs` 中位數超過 150 毫秒：評估 4.3 的 S2（本機驗證權杖）。
- 資料庫和 Edge 不在同一區：4.3 的 S3（指定執行區域）優先，因為 8 次往返每次都要跨區。
- 首頁常常是 `items: 0` 而且帶 `refreshAfterMs`：把 v1.1 的 PR-7 提前（4.6）。

## 4. 改法

依對首頁的效果排序。每一項都可以單獨上線、單獨回退。

### 4.1 手機上的首頁快照（對應 T1，效果最大）

打開動態時，先畫出上次的第一頁，再到背景換成最新的。這是 Threads 與 Instagram 一打開就有東西可看的主要原因。4G 很慢或 Edge 冷啟動時，也只有這個做法能讓使用者完全不用等。

**這需要 Eric 重新決定 D7**（「不碰 Hive、每次進畫面重抓、沒有本機副本要在刪帳號時清」）。Eric 2026-12-17 選了改（第 7 節第 1 題的 (a)，#224）。快照屬於使用者資料，審查層級是 R2。

| 項目 | 建議 |
| --- | --- |
| 存什麼 | 首頁最多 20 則：作者、時間、正文、圖片網址、讚數、留言數、角色留言的串預覽、游標、取得時間與帳號。**不存**：權杖、私訊、使用者自己的分支內容、草稿、原始圖片（圖片照舊交給圖片快取）、錯誤與空結果 |
| 存在哪 | 既有的加密 Hive（`StorageService` 的 `HiveAesCipher`，[storage_service.dart L58-L59](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/core/services/storage_service.dart#L58-L59)）。〔PR-10a，Bruce 2026-12-18 選定〕一個鍵 `practice_circle_feed_snapshot`，算練習室的紀錄。一台手機只留一份，記著是哪個帳號存的；讀的時候帳號不同就當作沒有，並刪掉。〔#233 主審第 1 輪〕另有一個鍵 `practice_circle_feed_snapshot_pending_clear`，是「待清除」標記（見「什麼時候清」）。〔PR-10a 補強，Bruce 2026-12-18 改選〕PR-10a 原本放在既有的 settings box（同翻牌草稿）；#233 拆小之後的主審建議分開（見下面「開開關之前要做的事」第 4、5 點），改放在自己的加密盒子 `practice_circle_feed_snapshot`（同一把 `HiveAesCipher`；壞掉重建只是少了快照）。盒子裡只有這兩個鍵，鍵名不變。開關一直關著，settings box 裡不應該有舊的兩個鍵；萬一有，登出、換帳號、清除練習室資料時跟著練習室的紀錄一起清掉，刪帳號時跟著 settings box 一起清掉，也沒有人再讀。〔#234 主審第 1 輪 P1-1，Bruce 2026-12-18 選定〕開 App 時這一盒開不了（重試、刪掉重建都失敗），或 3 秒還沒開好，這一次開 App 就不用快照：不存、不畫，照樣往下啟動；晚一點才開好也不用。〔#234 主審第 2 輪，Bruce 2026-12-19 選定〕這一次的清除（登出、換帳號、清除練習室資料、刪帳號，以及首頁讀取要求的清除，例如開關關著時）在 settings 記一個「下次先清」的註記（鍵 `practice_circle_feed_snapshot_clear_on_open_v1`，算設定、不算練習室的紀錄；刪帳號清完 settings 之後再記一次），記好就算確認。下次開 App 開得了這一盒時，先整盒清，確認清掉才拿掉註記（見「刪帳號怎麼清快照」） |
| 多久有效 | 24 小時（Eric 2026-12-17 選定，#224）。超過、或手機時鐘往回調到存的時間之前，就當作沒有並刪掉，改顯示 4.4 的骨架。存檔格式帶版本號，之後改格式時，舊的一份讀到也當作沒有 |
| 什麼時候寫 | 首頁（為你推薦、不篩話題）的正式開啟、下拉重整或補查（純讀取）成功，伺服器開著 `features.feedCache`，而且這一頁不是空的，就寫入。〔PR-10a〕送出之後換了帳號、登出、清過練習室資料（練習室資料關卡與世代，同聊天控制器）、又有更新的一次讀取，或快照的世代變了（別的讀取說開關關了或不支援、清過練習室資料），這一份就不寫。〔#233 主審第 1 輪〕有清除還沒確認（含上次開 App 留下的待清除標記）、帳號清理中，也一律不寫。不另外套用靜音：伺服器回的已經篩過。〔#233 主審第 2 輪拆分〕靜音之後讓快照失效不在 PR-10a，見下面「開開關之前要做的事」第 3 點 |
| 什麼時候清 | 登出、刪帳號、清除練習室資料（在既有的 `clearAll`、`clearPracticeRoomState` 裡）與換帳號時整個清掉。〔PR-10a〕換帳號與登出由練習室資料關卡呼叫 `clearPracticeRoomState`，所以都清得到。〔#233 主審第 1 輪〕`clearPracticeRoomState` 一開始（第一個 await 之前）就擋住快照寫入，最後等排在前面的快照存取做完，刪掉並確認不在；確認不了就丟錯，資料關卡照既有的做法顯示失敗與［再試一次］，不記新的資料主人。`clearAll` 整個清完之前都擋住寫入。〔PR-10a 補強，Bruce 2026-12-18 選定；取代 #233 主審第 2 輪的「跟著 settings box 一起清」〕`clearAll`（刪帳號）照 main 的順序清完其他資料，最後才整盒清快照那一盒，最多等 3 秒；等不到或清不掉也照樣往下刪帳號，確認清掉之前誰都讀不到。〔#234 主審第 1 輪 P1-2，Bruce 2026-12-18 選定；第 2 輪改成要「確定」〕這一盒確定是空的（沒有鍵，而且開好盒子之後查過檔案是 0 位元組、之後沒再動過，例如開關沒開過）就不整盒清，直接算確認；不確定就整盒清。保證到哪裡、哪裡不保證，見表格下面「刪帳號怎麼清快照」。〔#233 主審第 2 輪拆分，Bruce 2026-12-18 選定〕靜音（帳號或話題）在 PR-10a 不動快照，靜音的流程同 main（送出之前不等任何東西）；PR-10a 只存不畫，快照裡被靜音的內容沒有人看得到。檢舉不刪：檢舉之後 App 與伺服器都不會把那一則拿掉，快照也照樣留著。伺服器說 `features.feedCache` 不是開的、生活圈不可用（舊 server、旗標關）、或補查的純讀取說不支援時，也整份刪掉。讀取失敗、逾時與空的首頁不刪。〔#233 主審第 1 輪〕清除都要確認過才算：先記待清除標記，刪快照、確認不在，再拿掉標記、確認不在。確認之前讀不到、也不寫，之後每一次讀、寫、清都再試一次。標記存在手機上：刪除失敗、清到一半 App 被收掉，下次開 App 照樣不用那一份，並且再清一次。手機上什麼都沒有時，清除不寫檔（開關關著時，每次讀到首頁都會要求清除） |
| 畫上去之後 | 頂端小字標「更新中」，不擋操作；同時送一次正式開啟（同 v1.1 第 6.2 節「每次進入都要有一次正式開啟」） |
| 新的第一頁回來時 | 讚數、留言數與串預覽，依貼文鍵原地更新，順序不動。被靜音、下架或沒有權限的貼文立刻拿掉。新貼文的處理方式由 Eric 決定（第 7 節第 2 題）。建議：打開 3 秒內、使用者還沒滑也沒點，就原地換成新的一頁；否則頂端顯示「有新動態」，點了才換。Instagram 2024 年改掉的，正是在使用者眼前整批換掉（[18]） |
| 快照不能做的事 | 只能拿來畫。按讚、留言、私訊引用、未讀數、額度與靜音狀態，都以伺服器的新回應為準。新回應回來之前，讚與留言的按鈕顯示但停用；逾時就照 v1.1 第 6.2 節第 5 點，保留畫面並提示「更新失敗，點一下重試」 |
| 開關 | 〔PR-10a，Bruce 2026-12-18 選定〕沿用伺服器已經有的 `features.feedCache`（`MOMENT_CIRCLE_FEED_CACHE`：`true` 開給所有人、`test` 只開測試帳號、其他值關），不另外加 `features.feedSnapshot`，所以不改 Edge。只有新版讀取的回應會帶這個欄位。App 讀到不是 true 就不存，並刪除快照 |

**刪帳號怎麼清快照（PR-10a 補強，Bruce 2026-12-18 選定）**　#233 拆小之後的主審擋的兩項（下面「開開關之前要做的事」第 4、5 點）都出在快照跟 settings 共用一盒。改成：

- 快照自己一盒（上表「存在哪」）。刪帳號（`clearAll`）照 main 的順序做完原本的 13 個清理（含 settings、usage 整盒），最後才整盒清快照那一盒。快照的寫入卡住時只有這一盒等，settings、usage 照常清完。
- 整盒清除也排在快照那一列：排在前面的存取做完（成功，或寫檔失敗被 Hive 還原）才清；整盒清除之後才要求的清除排在後面，盒子已經空了就不寫檔。所以不會有單鍵刪除跨過整盒清除、寫檔失敗時被 Hive 還原回記憶體的情形，也不會在整盒清除之後才把待清除標記寫進磁碟。
- 盒子裡有快照、還沒有標記時，整盒清之前先記待清除標記；記不進去也照樣清。刪帳號一開始（第一個 await 之前）就擋住寫入、讀不到，直到整盒清除確認（兩個鍵都不在）為止。
- 〔#234 主審第 1 輪 P1-2，Bruce 2026-12-18 選定；第 2 輪開開關之前第 1、2 項，Bruce 2026-12-19 選定〕輪到整盒清除時，先看這一盒是不是確定是空的。是就不截檔、直接算確認：開關沒開過的手機從來沒寫過這一盒，刪帳號不多一次整盒清除，截檔卡住也碰不到。不確定就整盒清。只是刪掉了鍵不算空：Hive 刪鍵只在檔案後面補一筆「刪掉了」，舊的那一份（加密的）還在檔案裡，照樣整盒清。怎麼算確定是空的：
  - 開好盒子之後查一次檔案大小，最多等 1 秒。沒有鍵、查到 0 位元組，才記成空的。查不到（讀不到、1 秒內沒回來）就是不確定，不記。第 1 輪的做法是看不到就只看有沒有鍵；主審第 2 輪重現過：沒有鍵、檔案裡還有 872 位元組的舊資料，查詢丟錯或逾時之後沒截檔，舊資料還在。所以改掉。
  - 刪帳號時不再查檔案大小，只看開盒之後記下的結果。盒子空的時候，刪帳號不用等檔案系統（第 2 輪的 P2）。
  - 會改到檔案的動作（寫入、刪鍵、整盒清除）一開始就讓「空的」作廢；整盒清除成功（截成 0 位元組）之後才再記成空的，截檔失敗就不記。
  - 查檔案大小、看結果都排在那一列裡：排在前面的存取做完之後才查、才看，看到的才是手機上真的有的。
  - 網頁版沒有檔案，只看有沒有鍵。
- 〔#234 主審第 1 輪 P1-1，Bruce 2026-12-18 選定〕開 App 時這一盒開不了或 3 秒還沒開好：這一次開 App 不用快照（不存、不讀）。練習室不會因為開不了盒子一直顯示失敗，刪帳號也不用多等。〔#234 主審第 2 輪開開關之前第 3 項，Bruce 2026-12-19 選定〕這時登出、換帳號、刪帳號的清除在 settings 記「下次先清」的註記（上表「存在哪」），記好就算確認；已經記過就不再寫。下次開 App 開得了盒子時，先整盒清（一樣先看是不是確定是空的），確認清掉才拿掉註記；清不掉就留著註記，下一次開 App 再清。清掉之前快照照樣讀不到、也不寫。

保證的範圍：

- 3 秒內沒清完或清不掉，刪帳號照樣往下走（清鍵盤憑證、登出）。快照還排在那一列，確認清掉之前誰都讀不到、也不寫；清不掉時之後每一次讀、寫、清都再試。
- 登出之後練習室資料關卡再清一次並確認（排在同一列）。清不掉就顯示失敗與［再試一次］。關卡清之前先把資料主人記成「不知道是誰的」，記進 settings 之後，任何帳號要用練習室都先清。〔#234 主審第 1 輪〕這一點有條件：記不進 settings（手機儲存寫不進去）時，只有這一次開 App 的記憶體知道。重開之後關卡照 settings 裡原本的紀錄比對，可能不先清就放行（例如紀錄不見了，當成從舊版升上來）。這時手機上要是還留著上一個帳號的快照，讀的時候核對快照自己記的帳號，不同就當作沒有並刪掉。主審重現過：關卡放行、上一個帳號的快照還在，新帳號讀不到。

不保證（還剩的風險）。〔#234 主審第 1 輪 P1-2 之後；第 2 輪改〕前兩點只有這一盒不確定是空的時候才碰得到：手機上存過快照（開關開過、這支手機讀過首頁；之後刪掉了鍵、檔案裡還有舊位元組的也算），或開好盒子之後查不到檔案大小（讀不到、1 秒內沒回來）。開關沒開過、開好盒子之後查過是空的手機，刪帳號不截檔：

- 手機儲存卡住、快照的寫入或整盒清除（截檔）一直不回來時，關卡的清除也跟著等：之後登入的帳號，練習室顯示「整理中」，到那次寫入回來或 App 重開為止。這段期間快照讀不到。#233 的做法在這種情況下更糟：settings、usage 的整盒清除跟著等，刪帳號停在那一步（主審第 2 項）。
- App 在清完之前被收掉，手機上可能還留著那一份（寫不進標記時連標記也沒有）。下次開 App，沒有帳號登入時關卡就先清；那一份記著的是已刪除的帳號，讀的時候帳號不同也當作沒有。
- 〔#234 主審第 1 輪 P1-1；第 2 輪改〕這一次開 App 快照的盒子開不了：手機上萬一還留著之前的那一份，這一次清不到（這一次也誰都讀不到），清除只記下「下次先清」，下次開得了盒子時先清。settings 也寫不進去時記不了：這一次的清除就沒確認（這一次照樣誰都讀不到，之後每一次讀、寫、清都再試；登出、換帳號時練習室顯示失敗與［再試一次］，資料關卡記資料主人也一樣寫不進 settings）。重開之後沒有註記，讀的時候照樣先看待清除標記，再核對帳號與有效期限：別的帳號讀到就當作沒有並刪掉；同一個帳號 24 小時內再登入，可能看到自己登出前的那一份。
- 〔#234 主審第 2 輪 P2，Eric 2026-12-19 接受；改法之後還剩的部分〕開好盒子之後 1 秒內就刪帳號、手機儲存又很慢，那一次查檔案大小還沒結束時：刪帳號的整盒清除排在它後面，最多多等 1 秒（登出、換帳號的清除也一樣）；查到是空的就不截檔，查不到就截檔。

測試（Bruce 2026-12-18 選定做法）：用假的檔案層（`test/helpers/controllable_hive_files.dart`）讓真的 Hive 停在截檔或寫檔那一步，或讓寫檔失敗。主審要的兩種都有：整盒清除開始之後才要求的單鍵刪除寫檔失敗（看當下的盒子與重開之後）；真的拿著寫入鎖的前序工作（首頁讀取存新的一份、清除先記待清除標記），各做照常寫完、寫檔失敗、一直不結束。整盒清除改成不排隊，或拿掉 3 秒上限，這些測試會失敗。〔#234 主審第 1 輪〕再加：盒子從來沒存過、截檔會卡住時，刪帳號不截檔、不用等 3 秒，接著登出、換帳號馬上清完，新帳號照常存；刪掉了鍵、檔案裡還有舊位元組時照樣截成 0 位元組；開盒子每次都失敗（開、重試、刪掉重建）或一直不回來時，照樣往下走、這一次不用快照，晚開好的盒子也不用，清到一半的那一份下次開 App 照樣不用；登出、換帳號、刪帳號在開不了盒子時照樣清完其他資料；「一直不結束」那一組加上限（3 秒加 2 秒容差）。拿掉「空的不截檔」、只看有沒有鍵、拿掉看檔案或開盒子的上限、開盒失敗照樣丟錯或不停用快照，這些測試會失敗。〔#234 主審第 2 輪〕第 1 輪「看檔案大小一直不回來，1 秒後只看有沒有鍵」那一個改掉，換成：沒有鍵、檔案裡還有上一次的舊位元組，開好盒子之後查檔案大小丟錯或一直不回來（1 秒上限加 2 秒容差）時，不記成空的，刪帳號照樣截成 0 位元組，也不再查（主審重現的那一種）。再加：開好盒子之後查過是空的，刪帳號不再查檔案大小、不截檔，查大小或截檔會卡住也不等，接著登出、換帳號的清除也馬上做完；查檔案大小慢（800 毫秒）、最後查到 0 位元組時，之後刪帳號與後面的清除都不等（主審建議的測試）；還沒查過就照樣整盒清；寫檔失敗（Hive 把記憶體還原成沒有鍵）、清除、讀到別的帳號順手刪掉之後，之前的判斷作廢（刪鍵那一個另外繞過正式流程寫進一份，單獨釘住）；整盒清除成功之後記成空的，截檔失敗不記（有鍵、只剩舊位元組兩種）；網頁版這種沒有檔案的盒子只看有沒有鍵；開不了盒子的那一次，清除與整盒清在 settings 記好「下次先清」才算確認，記不進去就不算確認、讀的時候再試，刪帳號清完 settings 之後再記一次；下次開得了盒子先整盒清，清掉之前讀不到，同一個帳號再登入也看不到登出前的那一份，確認之後才拿掉註記；截檔失敗就留著註記、照樣讀不到，下一次開 App 再清；沒有註記就照常用。拿掉這些（查不到當成空的、刪帳號再查、不作廢、截檔之前就記成空的、不記註記、記到別的鍵、有註記卻不先清、先拿掉註記再清），這些測試會失敗。

**拆成兩張（Bruce 2026-12-18 選定）**　PR-10a「存與清」：上表的寫入與清除，先不畫。PR-10b「顯示與換新」：打開先畫快照、3 秒規則、「有新動態」、新回應回來前停用按讚與留言。PR-10a 合併之後開關照樣關著；PR-10b 上 TestFlight 時再請 Eric 設成 `test`，量過再設 `true`。快照裡的貼文在新的第一頁沒有出現（使用者已經滑過，或過了 3 秒）時怎麼處理，留到 PR-10b 再定。

**靜音的部分再拆出來（Bruce 2026-12-18 選定）**　#233 主審第 2 輪 BLOCKED（靜音前等手機儲存：等的期間換帳號會用錯帳號送出，清除排在很慢的寫入後面時也擋不住重開之後讀到舊的）。照 AGENTS.md「PR Review Tiers」第 4 點不再審第 3 輪：PR-10a 只留存與清（含登出、換帳號、刪帳號的清理），靜音改回 main 的做法；靜音之後讓快照失效跟 PR-10b 一起做（同一張或另一張），設成 `test` 之前要做完。

**開開關之前要做的事（#233 主審第 1、2 輪與拆小之後的主審，不擋 PR-10a 合併）**　把 `MOMENT_CIRCLE_FEED_CACHE` 設成 `test` 之前（PR-10b 上 TestFlight 時）要先處理。第 1 至 3 點與第 6 點在 PR-10b 做，第 4、5 點在 PR-10a 補強做，第 7 點在 PR-10a 補強之二做：

1. 靜音功能的開關關掉、`feedCache` 還開著時，伺服器會再提供原本被靜音的內容，這些內容會存進快照。重新打開靜音功能之後，PR-10b 要能認出這種快照，不拿來畫。〔Bruce 2026-12-18 選定〕存檔時記下靜音功能（`features.reports`）的狀態，存的時候是關的就不畫。
2. 圖片網址原樣存。現在是公開 bucket 的網址（`/storage/v1/object/public/…`），不帶權杖；之後伺服器如果改回帶簽章權杖的網址，權杖會存進手機。〔Bruce 2026-12-18 選定〕只存確認是公開的網址；圖片網址不是公開網址的貼文，那一則不存。
3. 靜音之後讓快照失效（#233 主審第 2 輪，從 PR-10a 拆出）。做法在 PR-10b 定，要避開第 2 輪的兩個問題：
   - 等的期間換了帳號：送出靜音之前不能等手機儲存這類會讓出執行緒的事。要等的話，送出之前要同步再確認還是同一個帳號、同一次登入，送出用的也要是那一次登入的權杖；不然 A 的靜音會用 B 的權杖送到 B 的帳號上。
   - 清除排在很慢的寫入後面：只靠「送出之前清完、最多等幾秒」不夠。等到上限照樣送出，靜音成功之後 App 被收掉，重開讀得到舊的那一份。
   - 還剩的風險（Bruce 2026-12-18 接受，寫進文件）：手機儲存完全寫不進去（連待清除標記也寫不進去），而且下一次清成功之前 App 被收掉，重開之後讀得到舊的那一份。PR-10b 畫快照時不能讓舊的被靜音內容一直留在畫面上。
4. 〔#233 拆小之後的主審第 1 項，Eric 2026-12-18 接受為開開關之前要處理〕刪帳號的整盒清除開始之後，較晚開始的單鍵刪除寫檔失敗，Hive 把快照還原回還開著的 settings box 的記憶體。同一類：本來沒有標記時，較晚的清除把標記排到整盒清除之後才寫進磁碟。處理：快照搬到自己的盒子，整盒清除也排在快照那一列（見上面「刪帳號怎麼清快照」）。
5. 〔#233 拆小之後的主審第 2 項，同上〕快照的寫入卡在 Hive 的寫入鎖、一直不結束時，`settingsBox.clear()` 跟著等，`usageBox.clear()` 跑不到。處理：快照自己一盒，不跟 settings 搶同一把寫入鎖；快照那一盒最後清，最多等 3 秒，等不到也不擋（見上面「刪帳號怎麼清快照」）。
6. 〔#234 主審第 1 輪，不擋合併〕資料主人的紀錄寫不進 settings、快照又清不掉，重開 App 之後有帳號登入時，關卡可能不先清就放行（見上面「保證的範圍」）。PR-10b 畫快照時要一直核對快照自己記的帳號，不能因為關卡放行就不看；待清除標記與還沒確認的清除也要照樣擋住、照樣重試。要有測試：重現這個情況，新帳號的首頁不畫上一個帳號的快照。
7. 〔#234 主審第 2 輪，Eric 2026-12-19 接受唯一的 P2 並合併 #234；Bruce 2026-12-19 選定先開一張小 PR 處理〕主審列了四項開開關之前要修的事。前三項在 PR-10a 補強之二做（見上面「刪帳號怎麼清快照」），第 2 輪的 P2 也一起改掉：
   - 查不到檔案大小不能當成空的盒子：讀不到、等不到都是不確定，照樣整盒清；只有網頁版（沒有檔案）只看有沒有鍵。要有「舊位元組加查詢失敗」的測試。
   - 空的盒子，刪帳號不等新的一次查檔案大小：開好盒子之後查一次、記下結果，刪帳號只看結果。這一步排在同一列，會改到檔案的動作都讓結果作廢。
   - 快照的盒子開不了的那一次開 App，有登出、換帳號、刪帳號（或首頁讀取要求的清除）時，在 settings 記「下次先清」；下次開得了盒子先整盒清，確認清掉才拿掉。
   - 第 4 項（靜音之後讓快照失效、只存公開的圖片網址、畫的時候核對帳號）就是上面第 1 至 3 點與第 6 點，在 PR-10b 做。

v1.1 的 PR-5（60 秒記憶體快取）可以併進這一項：快照就是記憶體快取的持久版，換帳號、靜音、清除的規則沿用 v1.1 第 6.4 節。Eric 不同意改 D7 時，退一步只做 PR-5。

### 4.2 提早預讀，兼暖機（對應 T2、T5）

修改 v1.1 的 PR-6：

- **什麼時候**　圖鑑畫面（動態的入口 [_MomentsEntry](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/presentation/screens/practice_collection_screen.dart#L2413) 所在的畫面）畫好、閒置 400 毫秒後；App 從背景回到前景、而且圖鑑在最上層時，再判斷一次。
- **拿掉一個限制**　不再要求「這次登入第一次正式開啟之後」才預讀。這個限制原本是怕後端不支援純讀取；#214 已經上線、開關已開。萬一遇到舊後端回 `invalid_mode`，就記下「不支援」，這次登入不再預讀。
- **做什麼**　只呼叫 `practice_circle_feed_read`。這是純讀取，不叫 AI，不產生生成成本。結果寫進 4.1 的快照；沒做 4.1 時，放進 v1.1 的 60 秒記憶體快取。
- **順便暖機**　這個請求會讓 Edge 熱起來、驗過一次權杖，也建立一條連線。連線只維持十幾秒，所以主要的效果是 Edge 不再冷啟動，以及使用者點進來時快照已經是新的。
- **不變的規則**　預讀不能取代正式開啟。使用者真正進入時，照 v1.1 第 6.2 節補送一次正式開啟，背景生成的機會跟現在一樣。
- **限制**　同一次登入，兩次預讀至少隔 60 秒；快照不到 60 秒時不預讀。只抓 JSON，不預抓圖片原檔。

### 4.3 伺服器：少幾輪資料庫往返

**S1　平行讀取**（不用 migration，R2）

只改純讀取（`readOnly`）的路徑；舊流程與正式開啟的背景工作都不動。

1. 生活圈候選（第 3 輪）跟第 1 輪一起開始。被靜音的話題直接回空頁時，取消這個查詢。
2. 這一頁確定後，個人化（第 4 輪）與留言串（第 5 輪）同時開始。
3. 按讚等第 4、5 輪都讀到就開始，跟串的狀態（第 6 輪）同時進行。
4. 結果：依序的往返從 7 輪降到 4 輪，加上身分驗證是 5 次。

驗收：用同一份假資料庫，新舊做法的回應要完全相同，逐欄位比對。任何一段讀不到或逾時，結果要跟現在一樣；錯誤的判斷順序不變，例如她的貼文或靜音名單讀不到時，仍然先回 `practice_circle_failed`。加一個開關 `MOMENT_CIRCLE_PARALLEL_READ_ENABLED`（`test`／`true`／其他值為關），出問題不用重新部署就能關掉。

**S0　計時 log 補區域**（可以跟 S1 同一個 PR）

`practice_circle_timing` 多記 `region`，值是 Edge 環境變數 `SB_REGION`。這是固定的區域代碼，不是個資。有了它，第 3 節 E 的區域問題就有證據。

**S2　本機驗證權杖**（看第 3 節 B 的 `authMs` 再決定，R3）

現在每個請求都先呼叫 `auth.getUser`，多一次到 Auth 伺服器的往返。改成在 Edge 本機驗證，需要三個條件：

- 專案改用非對稱的 JWT 簽章金鑰。這是全專案的設定，由 Eric 決定（[Supabase 文件](https://supabase.com/docs/guides/auth/signing-keys)）。仍用舊的對稱金鑰時，`getClaims` 會退回呼叫 `getUser`，等於沒省。
- `practice-chat` 的 supabase-js 目前是 2.39.0（[index.ts L2](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/supabase/functions/practice-chat/index.ts#L2)），要升到有 `getClaims` 的版本，或用 JWKS 自行驗證。
- 接受取捨：被撤銷的登入，在權杖到期前（預設 1 小時）仍然通過。年齡檢查讀的是使用者的 `app_metadata`，改成讀權杖裡的版本後，更新要等權杖換發才會生效。

這一項影響所有練習室請求，只有 `authMs` 真的明顯時才做。

**S3　指定 Edge 執行區域**（第 3 節 E 發現不同區時才做，R2）

Supabase 預設在離使用者最近的區域執行 Edge 函式。資料庫在別區時，每一輪資料庫往返都要跨區。App 用的 `functions_client` 2.5.0 已經支援 `region` 參數，會帶 `x-region` 標頭與 `forceFunctionRegion` 參數（[Supabase 文件](https://supabase.com/docs/guides/functions/regional-invocation)）。取捨：指定區域後，那一區出問題時，不會自動改到別區。

量測與決定（2026-12-17，PR-12）：

- Eric 量到計時 log 的 `region` 全是 `ap-northeast-1`（東京），資料庫在 `ap-southeast-2`（雪梨），所以要做 S3（#227）。
- 範圍：只有首頁的兩種讀取指定雪梨，也就是正式開啟（`practice_circle_feed`）與自動補查（`practice_circle_feed_read`）。其他請求都不指定，跟之前一樣。程式只改 App 的兩個正式送法共用的那一段。
  - 第一版是整支 practice-chat 都指定（Bruce 選「讓首頁讀取比較快的方式」），想讓圖鑑畫面的請求先把雪梨的伺服器叫醒。
  - 主審第 1 輪（#231）擋下兩項：指定的那一區自己出錯時，拆解卡與正式提示會清掉防重複扣次的編號、翻牌會顯示額度用完；那一區很慢但最後有回時，畫面先放棄，路由卻一直指定。聊天、提示、拆解卡本來就要跑很久，沒辦法用同一個時間判斷「太慢」。Bruce 選縮小成首頁兩種讀取。
  - 代價：其他請求不再先把雪梨的伺服器叫醒，第一頁比較常碰到剛啟動的伺服器。TestFlight 要看 `cold` 的那幾筆。
  - 其他請求要不要也指定，等 TestFlight 量完再另開 PR，逐一確認那一種請求怎麼處理平台自己的錯誤與逾時。
- 安全網（Bruce 選）：
  - 連不上，或回應不是 practice-chat 自己發的錯誤時，這次開 App 接下來都不指定，交給 Supabase 照預設挑。
  - practice-chat 自己的錯誤不論狀態碼都帶 `{error: <代碼>}`，代碼不是空的，例如生活圈讀取失敗的 500、新版讀取不支援的 400，這種不退回。權杖過期的 401 也不退回。
  - 其他錯誤都退回，包括平台不接受指定區域時可能回的 4xx。退回之後就跟指定之前一樣。
  - 送出 8 秒還沒回也退回（主審第 1 輪）。首頁畫面等 16 秒，所以畫面放棄的時候一定已經退回；#227 量到首頁在東京執行時，伺服器時間的中位數約 2～3 秒。
  - 路由不自動重送，也不取消還在路上的請求，晚到的結果照樣交給呼叫端。重開 App 才會再指定。
- 網頁版不指定：practice-chat 的跨網域設定沒有放行 `x-region` 標頭。
- 開法（Bruce 選）：只改 App，不加伺服器開關。Eric 先用 TestFlight 版確認三件事，再上架：
  - 計時 log 的 `region` 變成 `ap-southeast-2`。
  - `totalMs` 沒有變慢，特別是 `cold` 的那幾筆。
  - 正式開啟排的背景生成照常完成（新的貼文與留言照常長出來）。背景生成會從雪梨連 AI 供應商，距離跟從東京不同。練習對話沒有指定，不受影響。
- 改回：發一版不指定區域的 App。

**S4　她的貼文一次查完**（S1 之後第 1、2 輪仍是最長的一段才做，R3）

現在先查「抽過哪些角色」，再查她們的貼文，是兩輪。用一個 SQL 函式一次查完，可以再少一輪，但要新增 migration，照 `docs/shared-agent-rules.md` 的目標 migration 流程，不用 `db push`。

**不建議現在做：把動態拆成另一支小函式**　Supabase 建議少數幾支「大函式」（[Supabase 文件](https://supabase.com/docs/guides/functions/development-tips)），因為流量分散到小函式後，每一支更常冷啟動。`practice-chat` 被練習室的所有功能共用，反而比較常是熱的。冷啟動先用 4.2 的暖機處理；第 3 節 C 量出載入模組仍是主因時，再評估延後載入用不到的模組或拆函式。

### 4.4 骨架畫面（對應 T8）

v1.1 的 PR-1 已經包含「列表第一次載入時的輪廓」。建議把這一塊從 PR-1 拆出來先做，因為它只改畫面，屬第 2 層；PR-1 的單篇部分涉及使用者資料，是 R2。

- 沙漏換成跟貼文同樣排版的灰色輪廓，共 5 則純文字貼文：頭像圓、名字、一兩行字、讚與留言的位置。不畫圖片框：列表多半是純文字，配圖單張而且次要，放大的圖片框會比真的內容搶眼，換成內容時畫面也跳得比較多。
- 「第一次進來可能要等一下，她們正在寫。」不再出現在一般的載入中。真的空的首頁補查時，照舊顯示「正在確認有沒有新動態…」（#217 已有）。伺服器不支援生活圈時退回的舊動態畫面不動。
- 輪廓不擋手勢，載入中照樣能下拉重整；讀屏只念一句「正在讀她們的動態」。
- 降低動態效果的設定開著時，輪廓不閃，改成靜止的色塊。

### 4.5 圖片（對應 T7）

- **列表降採樣解碼**（第 2 層）：梗圖（[circle_post_tile.dart L541](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/presentation/widgets/circle_post_tile.dart#L541)）與她的配圖（[practice_moment_tile.dart L234](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/presentation/widgets/practice_moment_tile.dart#L234)）的 `CachedNetworkImage` 加上 `memCacheWidth`，依顯示寬度乘以螢幕倍率計算。私訊引用已經這樣做（[practice_chat_quote_widgets.dart L71](https://github.com/PoYuTsai/VibeSync/blob/b64968e7a99d1976882f9026552c7dcbc0f934ac/lib/features/practice_chat/presentation/widgets/practice_chat_quote_widgets.dart#L71)）。點開大圖仍用原圖。這一項省的是解碼時間與記憶體，不省流量。
- **按畫面順序預抓**：第一頁回來後，先抓前 2 則的圖，其他照捲動載入。
- **縮圖網址**（R2，有費用，Eric 決定）：Supabase Storage 的圖片轉換可以給列表一個約 720 寬的版本，4G 下一張圖從 2.1 MB 降到約 100 KB 以內（估計值，要實測）。需要 Pro 方案；每個計費週期含 100 張原圖，超過後每 1,000 張原圖 5 美元（[Supabase 文件](https://supabase.com/docs/guides/platform/manage-your-usage/storage-image-transformations)）。不付費的替代做法，是生成時另存一份小圖，但 Edge 目前不做影像處理，要另外評估。

### 4.6 內容先準備好（對應 T6）

v1.1 的 PR-7（排程補內容，R3）讓新用戶第一次打開時也有現成的貼文可挑，不用等背景補完再補查。第 3 節 B 如果看到很多 `items: 0` 帶 `refreshAfterMs` 的首頁，就把 PR-7 提前到 4.1 之後。

## 5. 目標

沿用 v1.1 第 8 節的量法：錄影逐格計算，從點擊開始計時，20 次至少 19 次達標。

| 情境 | 使用者看到的結果 | 4G 目標 |
| --- | --- | ---: |
| 手機上有 24 小時內的快照（4.1） | 第一則正文可讀 | ≤ 0.5 秒 |
| 預讀已完成（4.2） | 第一則正文可讀 | ≤ 0.5 秒 |
| 沒有快照，也沒有預讀（同 v1.1） | 第一則正文可讀 | ≤ 1.5 秒 |
| 以上任一情境 | 換成最新的第一頁（Threads 的 TTNC） | ≤ 2.5 秒 |
| 伺服器（第 3 節 B，暖啟動） | `preMs + totalMs` 的中位數 | ≤ 400 毫秒 |

伺服器的目標要等第 3 節的數字出來再確認，表中先寫建議值。

## 6. PR 拆法與順序

編號接續 v1.1 第 10 節；在 PR 標題與留言裡寫「載入優化 PR-9」這樣的全名，避免跟生活圈規格的 PR-9c 等編號混淆。push、合併進 `main`、Edge 部署、migration 與 Actions 執行，都要 Eric 逐次核准。

| 順序 | PR | 內容 | 層級 | 依賴 |
| --- | --- | --- | --- | --- |
| 0 | — | 第 3 節的量測，不改程式 | — | 無 |
| 1 | PR-1a（從 v1.1 PR-1 拆出） | 4.4 骨架畫面 | 第 2 層 | 無 |
| 1 | PR-9 | 4.3 的 S1 平行讀取與 S0 區域欄位，開關預設關 | R2（Edge、正式部署） | 無 |
| 2 | PR-10a（PR-10 拆出，取代 v1.1 PR-5） | 4.1 手機首頁快照的存與清，開關沿用 `features.feedCache` | R2（使用者資料、跨帳號） | Eric 決定 D7（已選改） |
| 2 | PR-10a 補強 | 4.1 快照搬到自己的加密盒子；刪帳號最後整盒清，最多等 3 秒（#233 拆小之後的主審）；盒子真的空的不清，開不了或 3 秒沒開好就這一次不用快照（#234 主審第 1 輪） | R2（使用者資料、刪帳號） | PR-10a |
| 2 | PR-10a 補強之二 | 4.1 確定是空的盒子才不清（開好盒子之後查一次，刪帳號不再查）；開不了盒子那一次有清除，下次開 App 先清（#234 主審第 2 輪開開關之前第 1 至 3 項與 P2） | R2（使用者資料、刪帳號） | PR-10a 補強 |
| 3 | PR-10b | 4.1 打開先畫快照、換成新的一頁；靜音之後讓快照失效（可以另開一張，設成 `test` 之前做完） | R2 | PR-10a |
| 4 | PR-6（修改） | 4.2 提早預讀兼暖機 | R2 | PR-10b，或 v1.1 的 PR-5 |
| 1 | PR-11 | 4.5 列表降採樣解碼與按順序預抓 | 第 2 層 | 無 |
| 2 | PR-12 | 4.3 的 S3：首頁的兩種讀取指定資料庫所在的區域（App 端），失敗或 8 秒沒回就退回預設區域 | R2（正式部署；首頁讀取與它排的背景生成換區域執行） | 第 3 節量到不同區（已量到） |
| 視量測 | — | S2、S4、縮圖網址、PR-7 提前 | R2／R3 | 第 3 節的結果 |

PR-1a、PR-9、PR-11 互不依賴，可以平行做。PR-1 剩下的單篇部分照 v1.1 進行。

**進度（2026-12-17）**　PR-1a（#223）、PR-9（#226）、PR-11（#229）、PR-12（#231）已合併。PR-9 的平行讀取開關從 2026-12-17 16:58（台北）起對所有人開（#227）。PR-12 等 Eric 用 TestFlight 量，比對的預期數字見 #231 的更正留言。第 7 節五題，Eric 2026-12-17 都選了建議（#224）。下一張是 PR-10，接著 PR-6。

**進度（2026-12-18）**　PR-10a（#233）已合併，`MOMENT_CIRCLE_FEED_CACHE` 照樣關著。PR-10a 補強處理 #233 拆小之後主審留下的四件事（第 4.1 節「開開關之前要做的事」第 4、5 點、「刪帳號怎麼清快照」與兩種測試）。PR-10a 補強（#234）主審第 1 輪擋了兩項：快照的盒子開不了會讓 App 開不起來、空的盒子也截檔。第 2 輪的修法：開不了或 3 秒沒開好，這一次開 App 不用快照、照樣啟動；盒子真的空的就不截檔（第 4.1 節「刪帳號怎麼清快照」）。之後是 PR-10b，接著 PR-6。

**進度（2026-12-19）**　PR-10a 補強（#234）已合併（`537ef320`），`MOMENT_CIRCLE_FEED_CACHE` 照樣關著。主審第 2 輪審 `900f9727`（送審內容 sha256 `6dc4365322db3939ec44fe50b1484491b3aac8fa671dfab1640f43db07fc313f`，回覆 sha256 `5df2ea59f2c3041872d86051714ec25a1e22c7bf7573e865b0d677cd429ab1aa`），判 BLOCKED，只擋一項 P2：盒子是空的、查檔案大小很慢時，刪帳號最多多等 1 秒。Eric 2026-12-19 接受這項風險並合併。主審另列四項開開關之前要修的事（第 4.1 節「開開關之前要做的事」第 7 點）；前三項 Bruce 2026-12-19 選定先開一張小 PR（PR-10a 補強之二）處理，P2 也一起改掉，第 4 項在 PR-10b。之後是 PR-10b，接著 PR-6。

## 7. 要 Eric 決定的事

1. **手機首頁快照（D7 要不要改）**
   - (a) 改：存在加密 Hive，24 小時有效，登出與刪帳號時清掉（建議）
   - (b) 不改 D7，只做 v1.1 的 60 秒記憶體快取
   - (c) 都不做
2. **快照畫上去之後，新的第一頁回來時**
   - (a) 打開 3 秒內、還沒滑也沒點，就原地換；否則顯示「有新動態」（建議）
   - (b) 一律顯示「有新動態」，點了才換
   - (c) 一律直接換
3. **預讀時機**
   - (a) 每次登入都在圖鑑預讀，不必等第一次開啟（建議）
   - (b) 照 v1.1，這次登入第一次開啟之後才預讀
4. **列表縮圖要不要付費開 Storage 圖片轉換**
   - (a) 先只做免費的降採樣，量完再說（建議）
   - (b) 現在就開
5. **權杖改本機驗證**
   - (a) 等第 3 節的 `authMs` 出來再說（建議）
   - (b) 現在就做

## 8. 不在這次範圍

- 不改推薦排序、模型、提示詞與每次開啟的生成量（同 v1.1 第 1 節）。
- 不在手機上產生貼文；手機只存伺服器給過的內容。
- 不改舊版動態入口與追蹤中、話題頁的驗收標準。

## 出處

[1] Making instagram.com faster: Part 1 — https://instagram-engineering.com/making-instagram-com-faster-part-1-62cc0c327538
[2] Making instagram.com faster: Part 2 — https://instagram-engineering.com/making-instagram-com-faster-part-2-f350c8fba0d4
[3] Making instagram.com faster: Part 3, cache first — https://instagram-engineering.com/making-instagram-com-faster-part-3-cache-first-6f3f130b9669
[4] Improving performance with background data prefetching — https://instagram-engineering.com/improving-performance-with-background-data-prefetching-b191acb39898
[5] How we think about Threads' iOS performance（2024）— https://engineering.fb.com/2024/12/18/ios/how-we-think-about-threads-ios-performance/
[6] Threads: the inside story（2023）— https://engineering.fb.com/2023/09/07/culture/threads-inside-story-metas-newest-social-app/
[7] How Meta built the infrastructure for Threads（2023）— https://engineering.fb.com/2023/12/19/core-infra/how-meta-built-the-infrastructure-for-threads/
[9] Optimizing Facebook for iOS start time（2015）— https://engineering.fb.com/2015/11/20/ios/optimizing-facebook-for-ios-start-time/
[10] Client-side ranking to more efficiently show people stories in feed（2016）— https://engineering.fb.com/2016/10/20/networking-traffic/client-side-ranking-to-more-efficiently-show-people-stories-in-feed/
[11] How machine learning powers Facebook's News Feed ranking algorithm（2021）— https://engineering.fb.com/2021/01/26/core-infra/news-feed-ranking/
[12] Serving Facebook Multifeed（2015）— https://engineering.fb.com/2015/03/10/production-engineering/serving-facebook-multifeed-efficiency-performance-gains-through-redesign/
[13] Powered by AI: Instagram's Explore recommender system（2019）— https://ai.meta.com/blog/powered-by-ai-instagrams-explore-recommender-system/
[14] How Facebook is bringing QUIC to billions（2020）— https://engineering.fb.com/2020/10/21/networking-traffic/how-facebook-is-bringing-quic-to-billions/
[16] The technology behind preview photos（2015）— https://engineering.fb.com/2015/08/06/android/the-technology-behind-preview-photos/
[17] Adopting Progressive JPEG in Facebook for iOS（2015）— https://engineering.fb.com/2015/01/28/ios/faster-photos-in-facebook-for-ios/
[18] Instagram 取消打開時整批換掉舊貼文（2024-11，媒體報導）— https://www.androidcentral.com/apps-software/instagram-removes-rug-pull-feature-for-good

以上原文都沒有直接開啟，內容來自搜尋引擎摘要（見第 2 節的出處狀態）。編號沿用研究筆記，所以有跳號。
