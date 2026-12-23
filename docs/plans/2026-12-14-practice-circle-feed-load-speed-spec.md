# VibeSync「她們的動態」載入優化實作規格

版本 1.1 ｜ 2026-12-14 ｜ 適用 Flutter、Riverpod、Supabase Edge Functions

**第一次進入動態時，先看到已發布的貼文。點開剛讀過的貼文，手機直接顯示仍有效的正文，只有留言區需要等待。短時間內再進來，先還原列表，再更新資料。〔v1.1〕快取與預讀不能減少背景補內容的機會。**

本文件是待實作的規格，依據 [PoYuTsai/VibeSync 的 main 版本 47269ed](https://github.com/PoYuTsai/VibeSync/commit/47269ed3fbf5eab48c7348a38f5e80153b4f6984)。v1.1 逐條對照這個版本的程式核對了 v1.0。程式位置、函式名稱與常數幾乎全部正確，另外修正了十處設計與流程問題。修正的地方標〔v1.1〕，理由與程式證據見第 0 節。前次離線測試用模擬資料驗證了等待順序。正式環境的功能開關、這台 iPhone 使用的 TestFlight 版本與實際秒數仍待量測。下文新增的欄位、開關、類別名稱與時間門檻都是建議；既有程式會另外標明。

**閱讀順序**　先看第 0 節的修訂摘要與決定紀錄。確認產品體驗看第 1、8 節。開發時先查第 2 節的程式位置，再依第 3 至 6 節實作。第 7 節是測試清單，第 9 節說明如何分批開放與回復，第 10 節是 PR 拆法與審查層級。

## 0. v1.1 修訂紀錄

### 0.1 核對後維持不變的部分

第 2 節每個連結的行號都與 47269ed 對得上。文中提到的既有名稱也都存在，例如 `isCirclePostKey`、`circleFeedWindow`、`rankCircleForYou`、`circleTrending`、`herPostsWithFill`、`herPostsReadOnly`、`scheduleBackgroundThreads`、`newCircleStop`、`CircleLikesClock`、`circleVisibleFeedPosts`、`currentPracticeSessionCredentials`、`defaultPracticeAuthorizedInvoker` 與 `practiceLocalDataEpochProvider`。下列數字也一致：16 秒逾時、8 秒與 25 秒死線、每批 4 則貼文或 4 串留言、候選 40 則、排序視窗 20 則、互動話題 10 筆，以及一般配圖 4:3、梗圖 3:2。

下列三項判斷另外驗證過，維持原規格：

- **舊後端收到新模式名稱只會失敗。** 舊後端的生活圈模式清單裡沒有這兩個名稱，請求會走到 `validateRequest`，得到 `400 invalid_mode`（[validate.ts L150-L156](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/validate.ts#L150-L156)），不會進入任何會生成內容的流程。新後端必須在分派中明確處理這兩個模式，因為 `handlePracticeCircle` 的最後一個分支是個人頁（[L882-L904](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L882-L904)）。如果只把名稱加進清單，請求會被當成個人頁處理。
- **純讀取與補位流程讀到的角色貼文相同。** 第一頁經 `handlePracticeMoments` 讀 14 天，翻頁用 `herPostsReadOnly` 讀 7 天。兩條路徑之後都經過同一段「7 天內且已到發布時間」的過濾（[L1162-L1166](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1162-L1166)），所以改用純讀取不會改變可見內容。
- **用 `extra` 傳遞記憶體物件已有先例。** 私訊引用的網址只帶鍵，物件透過 `extra` 傳遞，型別與鍵都相符才採用（[practiceChatQuoteFromRoute](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/presentation/circle_navigation.dart#L80-L90)、[buildPracticeChatScreen](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/app/routes.dart#L144-L154)）。App 沒有啟用路由狀態還原，`extra` 不會被序列化，也不會寫進磁碟。

### 0.2 修正項目

| # | 章節 | v1.0 的問題 | v1.1 的做法 |
| --- | --- | --- | --- |
| 1 | 6.2、6.3、3.2 | 首屏由快取或預讀提供時，那次進入不會送正式開啟：快取只用純讀取更新，10 秒內的預讀則直接採用。留言區重試也只用純讀取。背景生成只會由正式開啟觸發，而且要等下一次正式開啟成功才能再預讀，結果補內容與預讀都只會隔一次進入才發生。另外，第 6.1 節存的是「最近一次有效的第一頁」，純讀取的更新結果寫回快取後，期限會重新起算 60 秒，所以每隔不到一分鐘進來一次的人，可能一直都沒有正式開啟 | 每次真正進入時，若同一查詢 60 秒內沒有成功的正式開啟，就在首屏畫出後送一次正式開啟。這次進入的正式開啟成功之前，留言區重試也用正式模式 |
| 2 | 3.1 | 暫存貼文從取得起滿 60 秒就停用。使用者在列表停留超過 1 分鐘再點，A 就失效，而這種用法很常見 | 種子就是點擊當下列表上的那篇。只核對帳號、各版本號與貼文鍵，不設時間上限。60 秒只用於跨頁快取 |
| 3 | 4.1、5 | 固定用 `refreshAfterMs: 5000`。熱度 2 以上（含爆文）的第一波要審稿，光是開工門檻就要 7.2–10.8 秒（[時間預算](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L150-L168)、[開工門檻](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L885-L895)、[則數](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_thread_plan.ts#L72-L128)）。5 秒後補查，多半還是 pending | 由伺服器依實際排進背景的工作計算：單篇 4.3–11.8 秒，列表 7 或 9 秒，限制在 3,000–12,000 毫秒 |
| 4 | 4.4 | 表格寫「背景一批 4 串，避免第二批」，下方條列卻寫「計算剩餘時間再接下一批」，而且沒有上限。照表格做，每次開啟補的串會從現在的 8 串（[請求內 4 串、背景 4 串](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L786-L787)）減為 4 串。另外，`scheduleBackgroundThreads` 並沒有 `maxThreads` 參數 | 背景沿用現在的兩段時間：第一段 8 秒、第二段 25 秒，合計最多 8 串。單篇只傳 `[target]` |
| 5 | 8.1 | 計時寫在 App 的紀錄裡，但 TestFlight 版讀不到這些紀錄。Eric 沒有 Mac 或 Xcode，現有的診斷畫面只在 debug build 出現（[kDebugMode](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/analysis/presentation/screens/analysis_screen.dart#L190)） | 使用者看到的時間，用 iPhone 螢幕錄影逐格量測；伺服器各段時間看 Edge log。PR-8：只對測試帳號顯示的計時浮層（已排入計畫，見第 0.3 節） |
| 6 | 9 | 規格要 App 分別開關預覽、快取與預讀，但 App 沒有遠端設定。現有的旗標都是伺服器回傳的能力，例如 [keyboard_assist_feature_flags.dart](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/keyboard/domain/entities/keyboard_assist_feature_flags.dart) 與生活圈既有的 `features` | 把快取與預讀的開關放進新版回應的 `features`，由 Edge 環境變數控制，可以只對測試帳號開放（[先例](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/handler.ts#L2907-L2913)）。正文預覽沒有遠端開關，要回復只能出新 build |
| 7 | 4.5 | 排程沒有列出前置條件，也只補貼文。`practice-chat` 的每個請求都要使用者權杖（[L2472-L2483](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/handler.ts#L2472-L2483)），而 migration 從未啟用過 pg_net，也沒用過 Vault | 列出前置條件：啟用 pg_net 的 migration、Eric 設定的專用密鑰、不經使用者驗證的入口，以及 R3 審查。範圍加上到期的留言波次。另外列出選做的離峰預產 |
| 8 | 新增第 10 節 | 沒有 PR 拆法與審查層級 | 拆成 8 個 PR，標出審查層級、依賴關係，以及需要 Eric 核准的上線動作 |
| 9 | 2 | 「這些數字不能相加」雖然正確，但不完整。8 秒是生成的死線，不是整個請求的上限。死線之後還有收尾和依序執行的讀取，列表第一頁最壞會超過 12 秒，還沒算網路時間（[逾時註解](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/data/providers/practice_circle_providers.dart#L23-L29)）。冷啟動也沒有分開計算 | 改寫現況判讀，量測時分開記錄冷啟動與暖啟動 |
| 10 | 7 | 缺少第 1 至 4 項的測試，指令也漏了圖鑑畫面的測試檔 | 新增 A05、B07、B08、B09、C06，指令補上 `practice_collection_screen_test.dart` |

### 0.3 決定紀錄（2026-12-14）

以下由 PR 作者用選擇題選定。產品與成本的取捨，由 Eric 審這個 PR 時確認。

| # | 問題 | 決定 | 影響的章節 |
| --- | --- | --- | --- |
| 1 | 列表不是空的時候，要不要也補查一次，並顯示「有新動態」提示 | 先不做，維持只有空首頁才補查 | 第 5 節 |
| 2 | 第 4.5 節的排程補內容（PR-7）與測試帳號計時浮層（PR-8）要不要做 | 兩個都排入計畫，等核心優化（PR-1 到 PR-6）上線後再做。離峰預產仍是選做，之後再議 | 第 4.5、8.1、10 節 |
| 3 | 快取與預讀什麼時候從測試帳號開放給所有人 | 量測達標就開：第 8 節四項速度目標都達標（20 次至少 19 次），而且沒有觸發第 9 節的停止條件 | 第 9 節第 3 步 |
| 4 | 規格與第一步要不要放在同一個 PR | 分開：規格文件自己一個 PR；PR-2 伺服器計時 log 另開分支 `claude/circle-feed-timing-logs` | 第 10 節 |

## 1. 產品驗收目標

| 情境 | 使用者看到的結果 | 建議 4G 目標 |
| --- | --- | ---: |
| 首次進入，手機沒有快取，伺服器有可見貼文 | 首篇正文可讀，圖片可以稍後出現 | ≤ 1.5 秒 |
| 從列表點開單篇 | 立即顯示作者、正文、配圖位置、讚數及留言數 | ≤ 0.2 秒 |
| 60 秒內離開再進入，快取有效 | 第一篇已快取的正文可讀，背景更新不打斷閱讀 | ≤ 0.3 秒 |
| 點開已有可見留言的貼文 | 第一則正式留言出現在留言區 | ≤ 1.5 秒 |

從使用者點擊開始計時。列表只看得到標題、沙漏、灰色輪廓或圖片框時，都還在計時中。單篇的正文與留言都以同一次點擊為起點，分開記錄兩個時間。每個情境先測 20 次，至少 19 次達標。量測方法見第 8 節〔v1.1：改用螢幕錄影逐格計算〕。

### 為什麼要分三步做

| 順序 | 要解決的等待 | 可獨立驗收的成果 |
| --- | --- | --- |
| A．先改單篇畫面〔v1.1：計時改由第 8.1 節的錄影與 PR-2 負責〕 | 目前點擊只帶 `post.key`，正文要跟著留言一起等 | 即使詳情 API 一直沒回應，原文仍然可讀，返回鍵也能用 |
| B．把生成移到背景 | 第一頁可能要等角色補文、社群補文與留言；單篇也可能要等補留言 | 暫停模擬 AI 後，兩個 API 仍能回傳已發布的資料 |
| C．短期快取與預讀 | 離開整個動態頁之後，原本的狀態會被釋放 | 重新進入立即可讀，預讀與點入共用請求，預讀不產生 AI 費用。〔v1.1〕每次真正進入仍會送一次正式開啟 |

A 可以沿用現有 API。B 完成純讀取測試後，才開放 C 的預讀。建議先上 A 和 B 並量測，再分別啟用快取與預讀，以判斷各自的效益。〔v1.1〕伺服器計時 log（第 10 節的 PR-2）要最先上線，才有改版前的數據。

**維持原行為的範圍**　保留 AI 模擬內容揭露、已抽到角色的限制、推薦排序、熱門話題、分頁、靜音、按讚、留言額度、個人回覆、活動頁定位、私訊引用與舊版動態入口。這次不調整推薦權重、模型或提示詞，也不新增離線貼文資料庫。〔v1.1〕每次開啟能排入的生成量也維持現狀：社群貼文一批最多 4 則，共用留言最多 8 串，角色補文最多 3 則。

## 2. 現有程式與修改位置

以下連結固定在本規格核對的版本。開工前，先比對目標分支上的同名函式有沒有變動。

| 範圍 | 目前程式 | 這次修改 |
| --- | --- | --- |
| 動態入口 | [角色圖鑑的 _MomentsEntry](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/presentation/screens/practice_collection_screen.dart#L2413-L2450) | 在圖鑑畫面就緒後安排一次低優先預讀，一般聊天頁不預讀 |
| 列表 | [點擊貼文](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart#L275-L294)、[載入與列表狀態](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart#L466-L544) | 傳入可立即顯示的內容，加入輪廓、更新提示與重試 |
| 單篇 | [導覽](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/presentation/circle_navigation.dart#L24-L53)、[路由](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/app/routes.dart#L161-L168)、[單篇正文與留言](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/presentation/screens/practice_circle_thread_screen.dart#L420-L541) | 保留原網址，另外傳入記憶體中的貼文，正文與留言分開處理 |
| 路由先例〔v1.1〕 | [practiceChatQuoteFromRoute](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/presentation/circle_navigation.dart#L80-L90)、[buildPracticeChatScreen](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/app/routes.dart#L144-L154) | 種子照同樣的方式處理：`extra` 的型別和網址中的鍵都相符才採用 |
| App 資料 | [Riverpod 狀態](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/data/providers/practice_circle_providers.dart#L153-L344)、[API 呼叫](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/data/services/practice_chat_api_service.dart#L1239-L1296)、[貼文欄位](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/domain/entities/practice_circle_feed.dart#L244-L301) | 保留 `autoDispose`，另外管理短期資料與進行中的請求，並區分主動開啟和自動讀取 |
| 帳號及靜音 | [練習室資料狀態](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/data/providers/practice_chat_providers.dart#L3867-L3887)、[列表靜音過濾](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/data/providers/practice_circle_moderation_provider.dart#L234-L257) | 快取、畫面和收到的回應都要核對目前的帳號與登入狀態 |
| 後端入口 | [handler.ts](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/handler.ts#L2718-L2803)、[生活圈模式分派](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L882-L904) | 加入新版讀取與純讀取模式，保留舊版行為 |
| 測試帳號旗標〔v1.1〕 | [reply-style 旗標的 `test` 值](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/handler.ts#L2907-L2913) | 快速讀取、快取與預讀的開關都照這個寫法 |
| 列表 API | [角色貼文的兩條讀取路徑](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L842-L878)、[列表流程](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1101-L1213)、[補串與回傳](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1247-L1278) | 先讀已有的內容，需要補寫的工作一律排入背景 |
| 單篇 API | [查貼文、補串與查留言](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1416-L1480)、[個人 AI 回覆](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1505-L1527) | 移除共用留言的同步等待，保留個人回覆的背景流程 |
| 生成與配圖 | [背景排程](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L727-L808)、[生成及認領](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L803-L948)、[角色配圖與清理](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/moments_handler.ts#L656-L676) | 沿用既有的上限、審稿與認領。切換讀取方式時，不能漏掉補圖或清理 |
| 時間預算〔v1.1〕 | [CIRCLE_TIME_BUDGET](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L150-L168)、[熱度與每波則數](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_thread_plan.ts#L72-L128)、[pending 判定](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L547-L561) | 用來計算 `refreshAfterMs`，不新增資料庫查詢 |

### 現況判讀

- 在同一個列表畫面內切換已造訪的分頁時，已有保留資料與捲動位置的機制。需要改善的是離開整個動態頁之後再次進入。
- 〔v1.1 改寫〕手機的 16 秒是請求逾時上限。8 秒只是生成的死線，不是整個請求的上限。列表第一頁的流程如下：
  - 角色補文（有自己的 8 秒）與社群補文平行執行。社群補文與請求內補串共用同一個 8 秒，補串排在貼文之後，只能用剩下的時間。
  - 每一批碰到死線後，最多還要 1 秒收尾。
  - 接著依序執行個人化讀取（最多 1.5 秒）、讀留言、讀按讚（最多 1.5 秒）。

  所以最壞情況會超過 12 秒，還要再加上網路時間與冷啟動（[逾時註解](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/lib/features/practice_chat/data/providers/practice_circle_providers.dart#L23-L29)、[期限常數](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L187-L209)、[收尾](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L192)）。單篇的情況類似：查貼文、補串（8 秒加收尾）、平行讀取（最多 1.5 秒），最後讀按讚（最多 1.5 秒）。換句話說，8、8、16 這三個數字不能直接相加，但也不能只看 8 秒。
- 即使關閉社群生成，第一頁仍可能經過角色補文流程，只移走 `fillCirclePosts` 會漏掉這條路徑。部分元件已經用 `CachedNetworkImage` 顯示圖片，本次優先處理整頁等待。
- 〔v1.1〕Edge isolate 收到的第一個請求有額外的啟動成本，與生成等待無關。量測時要分開記錄冷啟動與暖啟動（第 8.1 節）。

## 3. A 階段　單篇正文先出現

### 3.1 從列表帶入正文

1. 在 `practice_circle_feed_screen.dart` 的 `onOpenPost` 取得畫面上實際顯示、已套用靜音規則的 `CirclePost`。保留原本的 `postKey`，另外建立建議類別 `CircleThreadSeed`，內容包含 `post`、`ownerId`、`accessGeneration`、`dataEpoch`、`visibilityRevision` 與取得時間。〔v1.1〕取得時間只寫進計時紀錄，不用來判斷種子能不能用。
2. `openCircleThread` 增加選填參數 `seed`，用 `context.push(..., extra: seed)` 傳遞。`buildPracticeCircleThreadScreen(Uri uri, {Object? extra})` 只接受正確的型別，做法比照 `practiceChatQuoteFromRoute`〔v1.1〕。修改後，舊的呼叫仍然可以只傳 URI。網址只保留現有的 `key`、`focus`、`from`，禁止把貼文、帳號或留言正文寫進網址、路由的持久化資料或日誌。
3. 〔v1.1 改寫〕路徑中的貼文鍵要先通過 `isCirclePostKey`。畫面要核對登入者、`accessGeneration`、`dataEpoch`、`visibilityRevision`，以及 `seed.post.key == postKey`，任何一項不符就不用這份資料。種子不設時間上限，因為它就是使用者點擊當下在列表上看到的那篇，不會比畫面上的內容更舊。詳情請求會同時送出，回應到了就以伺服器資料為準；遇到 404、權限或可見性變化時，立即撤下預覽（第 3.2 節）。v1.0 規定「滿 60 秒就不用」，這會讓在列表停留超過一分鐘的人失去 A 的效果，因此刪除。壞網址沿用原本的「看不到」處理，不能用預覽繞過驗證。活動頁和外部連結沒有種子，照第 3.2 節第二列處理。
4. 立即監聽 `practiceCircleThreadProvider(postKey)`，同一次點擊只建立一個詳情請求。暫時顯示的正文只是畫面資料，不得偽裝成 `CircleThreadDetail` 的成功結果，也不得寫入訂閱、留言、按讚等共用狀態。

### 3.2 畫面狀態

| 收到的資料或事件 | 正文區 | 留言與互動區 |
| --- | --- | --- |
| 列表貼文可以沿用，詳情還沒回來 | 直接使用 `CirclePostTile`，保留原有的數字與配圖位置 | 設定 `showPreview: false`、`likeable: false`，暫時不提供私訊、留言、按讚或其他操作。顯示「正在讀取留言…」及兩列輪廓 |
| 外部連結、活動頁，或沒有有效預覽 | 顯示單篇輪廓與 AI 揭露，保留返回鍵 | 不顯示「沒有留言」之類的結論，也不能從別的帳號或另一則貼文借用內容 |
| 詳情成功 | 以伺服器回傳的同一篇為準 | 依最新的 `features`、`canLike`、`canReply`、解鎖狀態和額度顯示可用的操作。額度未知時，沿用目前的處理方式 |
| 已有詳情，但 `post.thread.status == pending` | 保留正文 | 已有的留言照常顯示。仍然沒有可見留言時，顯示「留言還在路上」，並依第 5 節最多補查一次 |
| 狀態是 `ready`，但過濾後沒有可顯示的留言 | 保留正文 | 顯示「還沒有人留言」 |
| 斷線或逾時，目前的帳號與預覽仍然有效 | 保留正文，並提示「目前顯示剛才的貼文」 | 顯示「留言載入失敗，點一下重試」。〔v1.1〕新版的重試只重讀詳情。這次進入的正式開啟還沒成功過，就用正式模式；成功過才用純讀取，否則這次進入就不會把該補的留言排進背景。舊版只有在使用者點重試時才沿用原本的讀取流程，不會重送留言 |
| 404、貼文鍵錯誤、失去權限、功能關閉 | 立即撤下預覽，清除受影響的快取 | 顯示原本對應的「看不到」或「功能關閉」畫面。活動頁沿用原有文案 |
| 換帳號、登出、開始清除資料 | 在同一個更新週期內清空預覽與舊資料 | 清除草稿、回覆目標與計時器。舊請求即使成功也不能寫回 |

### 3.3 畫面穩定性

- 兩次繪製之間，作者、正文、圖片位置共用同一個貼文鍵與捲動控制器。一般配圖沿用 4:3，梗圖沿用 3:2。遠端圖片載入失敗時只影響圖片區，App 不要另外下載原圖。
- 詳情由 `comments`、`myBranch` 和既有的本機送出紀錄組成。沿用 `_shownThread`、留言樹以及以留言鍵去重的做法。列表預覽最多兩則，不能直接接在完整留言前面。失敗重送時仍使用原本的回覆 ID。
- 保留從活動頁進來時帶的 `focusKey`。完整留言樹建立後只定位一次，之後的更新不能搶走捲動位置或輸入焦點。返回列表時沿用原有的 `PageStorageKey`，不重建整張列表。
- 列表第一次載入、還沒有資料時，顯示三列貼文輪廓，保留上方切換鈕、返回鍵與揭露文字。輪廓不放假內容、不接受互動，螢幕閱讀器只宣告一次「正在讀取動態」。

## 4. B 階段　後端先回傳現成內容

### 4.1 請求與相容性

沿用 `practice-chat` 函式與登入驗證。下表前兩個模式沿用既有名稱，後兩個是建議新增的純讀取入口。所有請求的帳號都由伺服器從登入狀態判斷。

| 使用時機 | mode | 請求欄位 | 允許背景工作 |
| --- | --- | --- | --- |
| 使用者開啟列表、主動下拉、正常翻頁 | `practice_circle_feed` | 新版加 `readVersion: 2`，另有既有的 `tab`，以及選填的 `topic`、`cursor` | 只在符合既有條件時 |
| 使用者開啟單篇、主動重整 | `practice_circle_thread` | 新版加 `readVersion: 2`、`postKey` | 只在貼文可見且符合既有條件時 |
| 圖鑑預讀、列表自動更新或空頁補查。〔2026-12-22〕第一頁太慢或失敗時的備援讀取（v2 第 4.3 節 S3）。〔2026-12-23〕翻頁太慢或失敗時也一樣，帶那一頁的 `cursor` | `practice_circle_feed_read` | `readVersion: 2`、`tab`，以及選填的 `topic`、`cursor` | 一律禁止 |
| 單篇自動補查 | `practice_circle_thread_read` | `readVersion: 2`、`postKey` | 一律禁止 |

〔v1.1〕留言區的手動重試要依第 3.2 節選擇模式：這次進入的正式開啟成功之前，重試用 `practice_circle_thread`；成功之後才用 `practice_circle_thread_read`。

**用不同的模式名稱保護預讀。** 如果把 `readOnly: true` 附在舊模式上，舊版後端可能忽略這個欄位而觸發 AI。改用新的純讀取模式名稱，舊版後端只會回錯誤。App 必須分辨「不支援純讀取」與「生活圈已關閉」：在 `practice_chat_api_service.dart` 保留 `FunctionException` 的狀態碼對應，先依請求模式分流，再判斷 `_isCircleOff`。預讀不支援時要用獨立的結果表示，不可以沿用一般讀取的 `null`。

請求範例。每次只送出其中一個 JSON 物件。

```json
{"mode":"practice_circle_feed","readVersion":2,"tab":"for_you"}
```

```json
{"mode":"practice_circle_thread","readVersion":2,"postKey":"c:pb_001:2026-12-14:0"}
```

```json
{"mode":"practice_circle_feed_read","readVersion":2,"tab":"for_you"}
```

```json
{"mode":"practice_circle_thread_read","readVersion":2,"postKey":"c:pb_001:2026-12-14:0"}
```

回應保留原有的資料結構，只有實際走新版讀取流程時，才在最外層新增下列欄位。以下只列出欄位片段，數值依下方算法計算。

```json
{
  "readVersion": 2,
  "refreshAfterMs": 8800
}
```

- `readVersion` 必須是整數 2。新版 App 的 `CircleFeedPage`、`CircleThreadDetail` 和對應的狀態類別，都要保留這兩個選填欄位。App 必須在同一次登入中收到正式開啟的回應、確認了版本，之後才能使用預讀和自動補查。如果正式開啟收到的是舊版回應，照常顯示內容，同時清掉新版快取並關閉這兩項功能。〔v1.1〕快取與預讀另外還要看最新一次正式回應中的 `features.feedCache`、`features.feedPrefetch`（見下一點）。
- 〔v1.1 新增〕新版回應的 `features` 加入 `feedCache`、`feedPrefetch` 兩個布林值，既有的 `circle`、`likes`、`replies`、`reports`、`dmQuote` 不變。欄位缺少或值不是 `true`，都當作關閉。兩個值分別由 Edge 環境變數 `MOMENT_CIRCLE_FEED_CACHE`、`MOMENT_CIRCLE_FEED_PREFETCH` 決定：`true` 代表所有人，`test` 代表只有測試帳號，其他值代表關閉。寫法比照 handler.ts 的既有旗標。App 沒有遠端設定，所以這是不出新 build 就能開關 C 階段的唯一方式。
- 〔v1.1 改寫〕`refreshAfterMs` 是選填欄位。只有正式開啟、而且這次確實把第 5 節所列的工作排進背景時才帶，數值依下方算法計算。純讀取的結果永遠不帶這個欄位。App 只接受 3,000 到 12,000 之間的整數，其他值一律忽略，計時器也只會啟動一次。
- 保留 `items`、`nextCursor`、`trending`、`features`、選填的 `activity`，以及單篇的 `post`、`comments`、選填的 `myBranch`、`quota` 和原本的 `serverNow`。`post.thread.status` 仍然只用 `ready` 或 `pending`。未知的未讀數或額度，不得補成 0。
- 在 `CIRCLE_MODES`、`isCircleMode`、`handlePracticeCircle` 和 `handler.ts` 中明確處理兩個新模式。現有分派的最後一個分支是個人頁，所以不能只把名稱加進清單。純讀取請求缺少版本或版本不符時，回 `400 invalid_read_version`，不可以改走一般開啟。

**`refreshAfterMs` 的算法〔v1.1〕**　工作認領之後，同一批是平行生成的（[貼文](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L638-L642)、[留言](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L946-L950)），所以整批的完成時間大約等於最長那一則的時間預算。計算只用記憶體裡已有的資料，不多查資料庫。

| 情況 | 算法 | 數值或例子 |
| --- | --- | --- |
| 單篇是 `pending`，已排入背景補串 | `pending` 表示還沒有任何一波留言，所以要補的是第 0 波。則數 n＝`circleThreadWaveSize(target, circleThreadHeat(target), 0)`，熱度 2 以上要審稿。數值＝3,000＋300×n＋（需要審稿時加 3,000）＋1,000 | 熱度 0、2 則：4,600。熱度 2、6 則：8,800。爆文 16 則：11,800 |
| 列表首頁是空的，已排入社群貼文 | 3,000＋審稿 3,000＋1,000 | 7,000 |
| 列表首頁是空的，已排入角色補文 | `MOMENT_FILL_DEADLINE_MS` 8,000＋1,000 | 9,000 |
| 兩種都已排入 | 取較大值 | 9,000 |

數字一律從 `CIRCLE_TIME_BUDGET` 與 `MOMENT_FILL_DEADLINE_MS` 計算，不寫死在程式裡，結果限制在 3,000–12,000 之間。這些常數日後若有調整，算出的數值會自動跟著變。

| 相容情況 | 必須執行的行為 |
| --- | --- |
| 舊 App 呼叫新版後端 | 沒帶版本就走原流程，不改變舊回應與舊測試 |
| 新 App 呼叫舊後端 | 一般開啟繼續使用舊模式。沒有收到版本確認，就停用新版的自動讀取，也不重送請求。〔2026-12-22〕例外：第一頁太慢或失敗時的備援讀取（v2 第 4.3 節 S3）。〔2026-12-23〕翻頁也一樣 |
| 純讀取收到 `400 invalid_mode`、`invalid_read_version`，或回應缺少版本確認 | 丟棄這次結果，清掉預讀與版本確認，不更新「生活圈不可用」的 10 分鐘紀錄。自動流程到此為止。〔v1.1〕使用者真正點入時，依第 6.2 節送一次正式開啟 |
| 一般模式收到 `400 invalid_mode`，或 `features.circle != true` | 依現有規則清空生活圈資料並更新可用性。列表回到舊畫面，單篇顯示功能不可用 |
| 401、403、404、500、逾時或格式錯誤 | 分別處理登入、權限、看不到或重試。不可用空清單蓋掉錯誤，也不可自動改打另一個會產生費用的模式 |

### 4.2 列表讀取順序

1. 先確認身分、功能開關、分頁、話題與游標。同一次讀取固定使用同一個 `now`。不採信手機傳來的角色清單。
2. 可以獨立進行的讀取都平行處理。沒有話題時，用 `herPostsReadOnly` 查已抽到角色近 7 個台北日的可見貼文。只有「為你推薦」才讀社群候選。同步讀取必要的靜音資料，以及原本就符合條件的互動資料。「追蹤中」不混入路人貼文，話題篩選不混入角色貼文。
3. 沿用 `circleFeedWindow`、`rankCircleForYou`、`circleTrending`。社群候選最多 40 則，現有排序視窗最多 20 則。依可見性、發布時間、停用內容與靜音過濾。保留原有的 `nextCursor` 算法，避免改成只取前三篇而造成漏文或改變排序。
4. 讀取目前可見的留言、分支與按讚狀態。候選視窗確定後，`pageThreads` 可以與分支、話題查詢一起執行，最後依既有排序組裝。推薦頁最多另外查 10 筆互動話題；如果計時確認這一段慢，再評估改成批次查詢。
5. 回傳現成的資料。把資料讀取與排程拆成不同的函式，純讀取函式只接收查詢需要的依賴。新版回應送出之前，不得等待 `herPostsWithFill`、`fillCirclePosts`、`fillCircleThreads`，也不得等待任何模型、審稿或生圖工作。一般開啟把符合條件的工作交給背景，純讀取則直接結束。

### 4.3 單篇讀取順序

1. 以 `findPost` 確認貼文鍵、已抽到的角色及發布時間。保留單篇原本的可見與保存規則。列表的 7 天範圍只用來限制列表和補生成，不能拿來全面截斷活動頁上的舊連結。
2. 找到貼文後，平行讀取 `pageThreads`、本人的 `listCircleBranch`、`readUserState`，以及符合條件的方案資訊。沿用 `feedItem`、`circleCommentViews`、`circleBranchViews` 和 `markLiked`。
3. 單篇仍遵守原本的規則：可以透過連結閱讀已靜音作者的正文，但不能回覆該作者。移除已靜音帳號的留言，以及相關的子串和回覆。在列表中則隱藏該作者的貼文。
4. 需要靜音名單卻讀不到，或留言功能已開但本人的分支讀取失敗時，維持錯誤與重試。不得把「自己留過的話讀不到」顯示成「還沒有人留言」。必要的可見性資料讀取失敗時，撤下暫存內容。如果既有的 `500 practice_circle_failed` 無法再細分，就按這個較嚴格的情況處理。
5. 共用留言還沒補齊時，先送出現有的結果。〔v1.1〕正式開啟會把這一串排進背景，並依第 4.1 節帶上 `refreshAfterMs`。個人 AI 回覆沿用 `scheduleReplyGeneration`，只限一般開啟、而且原本就允許的情況。純讀取連個人 AI 回覆都不能觸發。

### 4.4 背景生成的工作分配

| 工作 | 何時才做 | 實作限制 |
| --- | --- | --- |
| 已抽到角色的文與圖 | 一般開啟、沒有話題的第一頁 | 把原本 `handlePracticeMoments` 的補位工作移出前台。保留原有的時段、保底、使用量限制、配圖接手、清理和測試帳號判斷。舊版 `practice_moments` 不改 |
| 社群貼文 | 一般開啟「為你推薦」，而且全域生成可用 | 沿用 `fillCirclePosts` 的排程與每日預算。每批最多 4 則一般貼文，既有的爆文發布規則照舊 |
| 共用留言 | 一般列表已選出的貼文，或開啟近 7 天內符合條件的單篇 | 〔v1.1 改寫〕列表沿用現在的兩段時間補串。第一段最多 4 串，與社群貼文共用 8 秒；第二段再補最多 4 串，有 25 秒。合計 8 串，等於現在「請求內 4 串加背景 4 串」的量。單篇只傳 `[target]`，自然最多 1 串，直接給 25 秒。`scheduleBackgroundThreads` 沒有 `maxThreads` 參數，也不需要加。兩種情況都要移除原本的同步呼叫 |
| 個人 AI 回覆 | 既有的「送出留言」和「正式開啟單篇時補回覆」兩種條件 | 保留原本的功能開關、審稿、額度及可見時間，不能因為預讀或自動刷新而提早出現 |

- **排程前先確認排程器可用。** 沿用 `deps.waitUntil` 或 `EdgeRuntime.waitUntil`。建議接收工作函式，先取得排程器再開始工作。沒有排程器就略過並記錄，不能退回前台同步等待。背景失敗不能改寫已經成功的讀取結果。
- **控制花費。** 社群貼文與共用留言共用 `newCircleStop()`，保留預算、審稿、資料庫認領、租約與重試上限。同一個貼文格或同一個留言波次，同時只允許一個有效的持有者。檢查到支出超限後，就不再啟動下一批。角色、個人回覆和圖片各自保留既有的限制。
- **保留完成機會。** 〔v1.1 改寫〕背景工作的時間分配照現在：第一段 8 秒做角色補文、社群貼文與第一批串，順序也與現在相同，也就是角色補文與社群貼文平行，串排在社群貼文之後；第二段 25 秒做第二批串。第二段的條件也與現在相同：只要沒有超支就排，`fillCircleThreads` 讀完狀態後若沒有可做的串，會直接結束。這樣每次開啟的生成量、順序與時間分配都和現在一樣，差別只是回應先送出。實作時要確認兩段加起來的長度在 Edge 背景工作的時間上限以內。角色補圖與清理如果還有子工作，必須納入可追蹤的背景生命週期。排程中斷時，由之後符合條件的開啟依既有的認領規則接手，禁止無限重試。
- **純讀取必須完全不生成。** 不能只把 `deps.generation` 設成 `null`，還要停用角色補文、配圖、圖片清理、背景排程及 `replyGeneration`。不得認領、標記已讀、扣額度、寫入使用者資料或呼叫模型。用測試替身逐一驗證這些呼叫的次數都是 0。

### 4.5 新用戶第一次打開

先用既有使用者符合條件的開啟，在背景準備共用內容。如果量測顯示低流量時段常常沒有可見貼文，或常見 `pending`，再啟用以下可以個別停用的補強措施。這些措施預設關閉，需要另外驗證成本與排程的可靠性。核心讀取優化不依賴新的排程，也不需要新增資料表。

**排程補內容（PR-7，R3）**〔v1.1 改寫；2026-12-14 決定排入計畫，核心優化上線後做〕

- **範圍**：補到期但還沒完成的社群貼文（`fillCirclePosts`），以及近 4 個台北日已存在貼文中到期的留言波次（`fillCircleThreads`）。一般貼文與角色貼文的留言最多到第 1 波，爆文最多到第 2 波，波與波相隔 24 小時，所以爆文的最後一波在發文後 48 小時到期（[則數與波數](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_thread_plan.ts#L72-L128)）。範圍取 4 天，每一波到期之後至少還有 24 小時留在範圍內；如果只取 3 天，深夜發的爆文第 2 波可能到期幾分鐘就離開範圍。v1.0 只補貼文，但載入慢的另一半原因是到期卻還沒補的留言。角色貼文本身有使用量限制與測試帳號判斷，仍然由使用者開啟來觸發。
- **頻率**：建議每 30 分鐘一次，每次最多 2 則貼文、4 串留言。沒有缺口就不呼叫模型。與使用者觸發的生成共用認領、帳本與 `newCircleStop()`，不另外開一份額度。
- **前置條件**（缺一不可）：
  1. 一支啟用 `pg_net` 的 migration。目前的 migration 只用過 `pg_cron`（例如 [20261201130000_practice_circle_retention.sql L157](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/migrations/20261201130000_practice_circle_retention.sql#L157)），從未用過 `pg_net` 或 Vault。套用時照 `docs/shared-agent-rules.md` 的目標 migration 程序，絕不使用 `supabase db push`。
  2. 一把專用密鑰，由 Eric 產生，同時放進 Vault 與 Edge secrets。`cron.schedule` 透過 `net.http_post` 帶著這把密鑰呼叫。
  3. 一個不經使用者驗證的入口。`practice-chat` 的每個請求都會先驗證使用者權杖，所以建議另外開一支只接受這把密鑰、只做上述兩件事的 Edge Function，而不是在 `practice-chat` 開後門。閘道的 JWT 驗證要維持開啟還是改用 `--no-verify-jwt`，在 PR-7 決定；`docs/shared-agent-rules.md` 規定部署旗標不能臨時加，所以如果要改，就連同部署 workflow 一起審查。
  4. R3 審查（主審加上對抗式預審）。migration 與 Edge 部署都要 Eric 逐次核准。
- **不採用 GitHub Actions 的定時 workflow**：那等於一個常設的 Actions 執行，與「每次 Actions 執行都要 Eric 核准」的規則衝突。

**離峰預產貼文（選做，排在 PR-7 之後）**〔v1.1 新增〕

- **做法**：台北時間 00:30 之後，一次產生當天所有尚未到發布時間的社群貼文。
- **可行的原因**：
  - 當天的計畫只依賴 D-6 到 D-2 已定稿的貼文，以及 D-1 的淺層計畫，午夜就算得出來（[circleCanonicalPlan](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L406-L446)）。
  - `reserve_practice_circle_post` 不檢查發布時間（[migration L255 起](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/migrations/20261130140000_practice_circle_global.sql#L255)）。
  - 列表與單篇都會隱藏還沒到時間的貼文：列表查詢的上限是 `now`（[L1168-L1177](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1168-L1177)），單篇只找已到時間的貼文（[listCircleDayPosts](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1353-L1372)、[findPost](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler.ts#L1382-L1414)）。
- **需要另做入口**：`fillCirclePosts` 現在會跳過還沒到時間的貼文（[L534](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_generate.ts#L534)），所以要另外做一個預產入口。測試要確認預產的貼文在發布時間之前，無論從列表還是用貼文鍵直接開都看不到。
- **效益**：主要是讓貼文提早就緒，省下的錢很有限。依原規格 11A.2、11A.3 的單價推算，貼文約占全域呼叫的五分之一，全部移到離峰每月約省 NT$5。留言波次要到發文時刻才到期，不能預產。

**抽到新角色之後**

- 先作廢原有的首頁快取，下一次進入時確認該角色有可見內容。
- 如果要在抽卡成功後立即補文，只能在抽卡完成後另外排程，沿用原本的角色發文時段、保底和上限，不能延遲抽卡，也不能重複發文。

## 5. 沒有資料時，如何避免一直等待

| 情況 | 畫面 | 自動動作 |
| --- | --- | --- |
| `items` 是空的，但仍有 `nextCursor` | 保留列表與底部的載入提示 | 先照既有的分頁邏輯往下讀。連續 3 次沒有進展就改成手動，遇到重複的游標就停止 |
| 「追蹤中」還沒抽到角色、話題沒有內容，或已全數靜音 | 沿用目前對應的空畫面 | 沒有自動動作。不能補入其他分類的貼文 |
| 首頁確實沒有可顯示的內容、沒有下一頁，而且後端已成功排入符合條件的補文工作 | 有明確的生成中證據時，顯示「新動態準備中」；只知道已排入背景檢查時，顯示「正在確認有沒有新動態」 | 〔v1.1〕後端依第 4.1 節帶上 `refreshAfterMs`（社群貼文 7,000、角色補文 9,000），時間到了就對同一個首頁做一次純讀取 |
| 單篇是 `pending`，而且有符合條件的共用留言背景工作 | 保留正文和已可見的留言，缺少的區塊顯示「留言還在路上」 | 〔v1.1〕收到補查提示時，依 `refreshAfterMs`（依熱度與則數，約 4.3–11.8 秒）對該篇做一次純讀取。不能改變個人 AI 回覆的可見時間 |
| 已用完補查、工作沒有排入、功能沒開，或預算用盡 | 結束轉圈，顯示目前可見的內容或「目前還沒有新動態」，並提供手動重整 | 沒有自動動作。不能因為 `pending` 就一直輪詢 |
| 讀取失敗 | 顯示錯誤與重試。必要的可見性資料失敗時，清除暫存 | 不啟動生成，也不自動重試寫入 |

**補查的生命週期**　每次實際開啟該頁，最多補查一次。一收到第一個符合條件的正式回應，就記下「已排程」；之後畫面重繪，或補查回來仍是 `pending`，都不能重設這個紀錄。補查只在以下條件都成立時執行：仍是原帳號、同一個查詢或貼文、頁面可見、App 在前景，而且沒有其他更新請求。切換分頁、離開、手動重整、換帳號或進入背景，就取消補查。自動補查失敗時，不能覆蓋剛送出的留言，也不能清空草稿。

**選項：非空列表也補查一次〔v1.1；2026-12-14 決定先不做〕**　如果正式開啟已排入社群貼文，而首頁不是空的，也可以依 `refreshAfterMs` 做一次純讀取。有新貼文時，用第 6.2 節第 3 點的「有新動態」提示，不自動插入列表。開啟後，每次進入會多一個純讀取請求，但不增加 AI 費用。

## 6. C 階段　短期快取與圖鑑預讀

### 6.1 快取範圍

保留現有 `practiceCircleFeedProvider` 和 `practiceCircleThreadProvider` 的 `autoDispose`。新增一個在登入期間共用的記憶體資料層，建議命名為 `CircleFeedMemory`。畫面離開後只保留有限的首頁快照，不讓整個頁面或所有已載入的分頁一直留在記憶體裡。〔v1.1〕只有最新一次正式回應中的 `features.feedCache == true` 時才啟用。

| 項目 | 第一版建議 |
| --- | --- |
| 快取鍵 | `ownerId + accessGeneration + dataEpoch + visibilityRevision + tab + topic`。沒有話題時用固定值，「追蹤中」一律視為沒有話題 |
| 儲存內容 | 每個查詢只放最近一次有效、非空的第一頁，最多 20 則，包含該批的游標、話題與取得時間。最多保留 4 組查詢，超過時移除最久沒用的一組 |
| 不保存 | 完整留言串、個人分支、輸入草稿、登入權杖、原始圖片、錯誤、空結果與額度。新快取不寫入 Hive、檔案或 SharedPreferences |
| 期限 | 從成功取得資料起算 60 秒，使用可以注入的單調時鐘。讀取快取不延長期限。過期只是禁止新的畫面重用，不會把使用者正在看的列表突然清空 |
| 已開啟的畫面 | 沿用 `_visited`、`PageStorageKey` 與目前分頁的資料。回到原列表時保留位置，不需要重建畫面 |

### 6.2 進入、更新和翻頁

1. **快取沒有命中**　顯示列表輪廓，發一次正式的首頁請求。如果相同查詢條件已經有符合條件的預讀在進行，先共用它來畫首屏，並按第 6.3 節處理。
2. **命中一般快取**　〔v1.1 改寫〕立即顯示快取內容，並標示「更新中」。同時送一次更新：同一個查詢 60 秒內沒有成功的正式開啟，就用正式開啟，否則用純讀取。已確認的靜音、下架與權限變化要立刻套用。快取只能提供畫面，不能單獨決定新的權限、未讀數、私訊引用或操作額度。
3. **有新貼文**　使用者正在往下滑時，把新首頁整批暫存起來，並顯示「有新動態」。只有在使用者點這個提示或主動下拉時，才用新首頁和它的 `nextCursor` 一起替換舊資料並回到頂端。新舊頁的資料不能混用游標。舊貼文如果因權限、靜音或下架而變得不可見，要立即撤下，不等使用者點擊。
4. **只有數字或圖片更新**　依貼文鍵原地更新，保留目前的順序。按讚以既有的 `CircleLikesClock` 與本機尚未確認的動作為準。預讀完成前後，都不得覆蓋較新的留言狀態、鈴鐺已讀或私訊開關。
5. **請求失敗**　沒有內容時，顯示可以重試的錯誤。如果只是網路逾時，而且資料仍然符合顯示資格，就保留這次已經顯示的資料，並提示「更新失敗，點一下重試」。權限、靜音與必要資料的失敗，依第 3、4 節撤下內容。翻頁失敗時，只在底部顯示重試。
6. **分頁競爭**　重整時遞增請求序號，舊的「載入更多」結果不能接到新首頁後面。保留原有 `loadingMore`、`usedCursors`、`stalledLoads` 的防護。畫面只顯示快取首頁、還沒通過更新確認時，暫停自動翻頁。如果背景已經有一份新首頁等著套用，使用者繼續滑舊清單時沿用舊游標，切換到新清單後才用新游標。

**每次進入都要有一次正式開啟〔v1.1〕**　背景生成只會由正式開啟觸發。所以不論首屏來自快取、預讀，還是與預讀共用的請求，只要同一個查詢 60 秒內沒有成功的正式開啟，這次進入就要在首屏畫出來之後送一次正式開啟，結果依第 3、4 點套用。B 階段完成後，正式開啟同樣會先回傳現成內容，速度與純讀取幾乎相同，差別只是它會把符合條件的生成工作排進背景，所以每次進入的生成量會和現在一樣。「60 秒內」以 App 記錄的成功時間為準，而且必須是同一個帳號世代、同一個查詢。

### 6.3 預讀與重複請求

- **位置**　入口是 `practice_collection_screen.dart` 的 `_MomentsEntry`。讓它所在的圖鑑畫面在第一個畫面完成後安排一次預讀，建議閒置 400 毫秒後再判斷。不要在每次 `build`、每次聊天，或 App 每次啟動時直接發請求。
- **條件**　以下全部成立才預讀：
  - 登入者與 `practiceDataAccessProvider` 一致，而且已經放行。
  - 圖鑑仍然可見，沒有翻牌或其他優先的工作。
  - 沒有有效的快取，也沒有相同的請求正在進行。
  - 同一次登入中已經收到新版的正式回應，而且〔v1.1〕其中的 `features.feedPrefetch == true`。
  - 沒有「生活圈不可用」的紀錄。

  第一版在本次登入第一次開啟動態之前不預讀，先確保後端支援新版。
- **範圍**　只預讀 `for_you`、沒有話題、沒有游標的第一頁，而且只呼叫 `practice_circle_feed_read`。不預先抓每篇的留言、不下載整頁原圖、不跳出說明卡，也不改動活動的未讀數。兩次預讀至少相隔 60 秒，而且中間必須有一次成功的正式開啟，才能再預讀，避免一直只有讀取、沒有機會補文。〔v1.1〕依第 6.2 節的規則，每次真正進入之後這個條件都會成立。
- **合併請求**　用共用的 `inFlight`，依帳號世代、查詢與游標建立索引。使用者在預讀進行中點入時，沿用同一個 Future 來畫首屏。預讀已經成功、而且在 10 秒內，就直接拿來畫首屏。超過 10 秒但不到 60 秒，走一般的快取流程。〔v1.1〕不論是哪一種，首屏之後都依第 6.2 節「每次進入都要有一次正式開啟」補送。這些時間可以依命中率調整。
- **例外**　〔v1.1〕使用者點入後的正式開啟依第 6.2 節處理，而且只送一次，不會因為預讀是空的、過期或不支援而多送。如果共用的預讀遇到 500 或逾時，顯示手動重試，不自動重打；手動重試送的是正式開啟。已知沒有權限、帳號已改變，或功能已關閉時，不得再發請求。使用者沒有點入，預讀就安靜結束。舊的 Future 結束時，只能移除自己的紀錄，不能把較新的請求刪掉。
- **讀取次序**　預讀開始時，記下原有的按讚時鐘及活動的讀取票號。只有當結果被目前的畫面正式採用時，才依原票號同步一次。重播快取時，絕對不能發出較新的票號。如果已經有更新的狀態，就保留更新的值。

### 6.4 換帳號、靜音與資料清除

每次發送請求前，都以同一份登入狀態核對帳號及權杖。可以沿用 `currentPracticeSessionCredentials` 與 `defaultPracticeAuthorizedInvoker`，並包上與既有服務相同的錯誤對應。不要把權杖寫進快取或日誌。下列檢查同時適用於畫面、快取、按讚、額度、未讀數與功能開關。

```text
取資料前，記下使用者、資料狀態版本、清除次數、可見性版本及本次請求序號。
收到資料後，先核對使用者仍相同、資料仍可讀、各版本與序號仍有效。
任何一項失效，就丟棄回應，不寫入共享狀態。
全部符合後，才套用靜音、更新畫面，並依原本的先後次序同步互動狀態。
```

- `accessGeneration` 取自 `PracticeDataAccess.generation`。`dataEpoch` 用 `practiceLocalDataEpochProvider` 回傳的函式讀取當下的值。登出後再登入同一個帳號，也視為新的一輪。同一個帳號正常換發權杖時，不應該無故重抓所有分頁。
- `visibilityRevision` 是本次建議新增的記憶體計數。以下情況要遞增：靜音或取消靜音成功、已抽到的角色改變、內容被撤回，或功能設定影響可見性。遞增時清掉受影響的首頁、候選更新和預讀。讀取時重新套用 `circleVisibleFeedPosts`。取消靜音時，不能直接把過期的內容放回去。
- 登出、刪除帳號、切換登入者或開始清除練習資料時，要在下一個非同步工作開始前，清除所有舊資料、計時器和預讀紀錄。路由中如果還留著預覽，也不能再畫出來。即使底層的網路請求無法取消，也要在清除時阻止舊請求寫回資料。
- 手機無法立即知道別台裝置剛完成的靜音，也無法知道伺服器剛下架的內容。本方案建議限定在同一次登入中、快照最多重用 60 秒，收到撤銷訊號就立即清除。如果產品要求跨裝置也完全不出現舊內容，就先關閉跨頁快取，只保留這次從列表進入單篇時的過渡畫面。〔v1.1〕這裡的 60 秒只管跨頁快取。從列表帶進單篇的種子是畫面上正在顯示的那篇，不受這個期限限制（第 3.1 節）。

## 7. 工程測試清單

### 7.1 需要新增或延伸的測試

| 編號 | 測試做法 | 通過條件 |
| --- | --- | --- |
| A01 | 列表有一則貼文。點入後讓詳情請求一直等待 | 第一個顯示單篇的畫面就已經有正確的正文。只看到留言輪廓，沒有整頁沙漏，也沒有重複的詳情請求 |
| A02 | 延後回傳正式留言，其中包含列表預覽出現過的留言，以及本機送出的同一則 | 每則只出現一次。圖片慢不擋文字，正文與捲動位置穩定，草稿不消失 |
| A03 | 測試沒有預覽、活動頁指定留言、無效的鍵、404 和網路重試 | 無效的鍵不發任何請求，指定的留言只定位一次。404 時移除預覽，逾時時有重試 |
| A04 | A 帳號點入後登出，換成 B 帳號，或登出再登入 A，最後才放行舊回應 | 第一個新畫面就看不到舊內容。按讚、額度、未讀、私訊設定及快取都沒有被覆蓋 |
| A05〔v1.1〕 | 在列表停留 3 分鐘後才點入。另外測試停留期間靜音該作者、換帳號、清除練習資料 | 停留 3 分鐘後點入，仍立即顯示正文，不因時間而失效。靜音、換帳號或清除資料之後，不使用種子，改顯示輪廓或對應的畫面 |
| B01 | 分別卡住角色補文、社群補文、列表補串、單篇補串，資料庫裡已有貼文 | 在被測的生成工作都還沒解除等待的情況下，仍然先收到成功的回應和正文。解除後，只執行符合條件的背景工作 |
| B02 | 打開所有生成開關，在純讀取下模擬缺文、缺圖、留言未完成、仍在等個人 AI 回覆 | 模型、認領、額度寫入、配圖、清理、背景排程的呼叫次數全部是 0，讀取仍然正常 |
| B03 | 同一篇貼文同時從列表、單篇與另一台裝置觸發補寫。另外測試超支、認領失敗及沒有排程器 | 同一格的同一波只有一個有效的持有者，超限後不再呼叫模型。背景錯誤或沒有排程器時，不阻塞正常讀取 |
| B04 | 預設推薦、追蹤、話題、7 天邊界、未到發布時間、已抽與未抽、靜音、游標與重複貼文 | 在相同時間與固定資料下，新舊流程讀到的可見內容、排序、鍵與游標都一致。比較時關閉會新增內容的生成 |
| B05 | 注入靜音名單錯誤、本人分支讀取失敗、個人化查詢逾時 | 必要資料失敗時顯示重試，不洩漏靜音資料。可以省略的資料沿用原本的降級規則 |
| B06 | 舊 App 配新版後端、新 App 配舊版後端、停用生活圈、停用新版模式、純讀取缺少版本 | 舊入口仍然可用。預讀失敗時不會自動觸發付費模式，也不會誤判整個生活圈已關閉 |
| B07〔v1.1〕 | 單篇 `pending` 時，分別測試熱度 0 到 3、不同則數，以及爆文。列表空首頁時，分別排入社群貼文、角色補文和兩者都排。純讀取。App 端分別收到 0、2,999、12,001、小數和字串 | 單篇的值＝3,000＋300×則數＋（熱度 2 以上時加 3,000）＋1,000，例如熱度 2、6 則是 8,800。列表依序是 7,000、9,000，兩者都排時取較大值。純讀取不帶這個欄位。App 忽略範圍外與非整數的值，而且只補查一次 |
| B08〔v1.1〕 | 列表的目標超過 8 串，第一段有因時間不夠而跳過的長串，以及第一段就超支 | 第一段最多 4 串，第二段再最多 4 串，長串在第二段補上。超支時不排第二段。兩段共用同一個 `stop`。單篇只補自己那一串 |
| B09〔v1.1〕 | （App）單篇正式開啟逾時後點留言區重試，再逾時一次，成功之後再重試 | 正式開啟成功之前的重試都送正式模式，成功之後的重試送純讀取。同一個波次只有一個有效的認領 |
| C01 | 用假時鐘在第 59 秒、第 60 秒回來，並切換追蹤、推薦及話題 | 第 59 秒仍可用，第 60 秒失效。不同頁籤的資料不混用，讀取快取不延長期限 |
| C02 | 圖鑑重繪十次、預讀途中點入、短時間內連點、預讀後完全不點 | 有效的預讀只有一次，點入時用同一個請求畫首屏。沒有點入時，不顯示說明卡、不改鈴鐺，也不呼叫 AI |
| C03 | 返回、連續下拉、重整與翻頁交錯，以及滑到中段時出現新文 | 不重複、不漏接新游標、不跳回頂端，舊回應不能覆蓋新結果。點了更新提示後才切換整頁 |
| C04 | 模擬 `pending`、真正空白、沒有下一頁，以及第一批被過濾掉但還有下一頁 | 〔v1.1〕依 `refreshAfterMs` 最多純讀一次，離開頁面就取消。真正空白時不輪詢，有游標時先翻頁 |
| C05 | 閱讀期間靜音、取消靜音、抽到新角色、功能關閉、清除資料 | 舊快照和過期的請求立即失效，最新的可見性規則正確，按讚、留言和私訊資格都沒有退回舊值 |
| C06〔v1.1〕 | 預讀後 10 秒內點入；快取命中時，60 秒內有或沒有成功的正式開啟；預讀進行中點入；預讀完全沒被採用 | 每次真正進入恰好送一次正式開啟；60 秒內已經有成功的正式開啟時，改送純讀取，正式開啟為零次。預讀本身呼叫 AI 的次數是 0。每次進入都能排入背景生成。下一次正式開啟成功後，可以再預讀 |

**測試方式**　後端用可以手動解除的 Promise，以及假的資料庫、模型和排程器。先確認工作已經進入等待，再斷言正文在生成完成之前就已經回傳，最後解除等待，並等背景工作收尾。不要只用固定的延遲時間猜測測試會通過。Flutter 用 `Completer` 和可控制的時鐘，在回應還沒完成時就檢查畫面，不要只驗證所有動畫都完成之後的結果。

### 7.2 對應測試與指令

在專案根目錄依 `.agent/environment.json` 檢查工具版本與執行環境。下列是交付實作時建議執行的指令。本規格只列出測試方式，還沒有執行新版 App 或後端的測試。

```bash
flutter analyze
flutter test test/features/practice_chat/practice_circle_feed_screen_test.dart
flutter test test/features/practice_chat/practice_circle_thread_profile_screen_test.dart
flutter test test/features/practice_chat/practice_circle_thread_profile_test.dart
flutter test test/features/practice_chat/practice_circle_feed_test.dart
flutter test test/features/practice_chat/practice_circle_moderation_test.dart
flutter test test/features/practice_chat/practice_circle_replies_test.dart
flutter test test/unit/features/practice_chat/data/services/practice_chat_api_service_test.dart
flutter test test/widget/features/practice_chat/practice_collection_screen_test.dart
deno test --allow-env --allow-read supabase/functions/practice-chat/circle_feed_handler_test.ts supabase/functions/practice-chat/circle_feed_test.ts supabase/functions/practice-chat/circle_generate_test.ts supabase/functions/practice-chat/moments_handler_test.ts
bash tools/ci/edge-contract-tests.sh
```

- 原有的[同步生成測試](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler_test.ts#L1476-L1509)保留給舊模式。新版可以沿用[先回傳、再解除模擬模型等待的測試方式](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/supabase/functions/practice-chat/circle_feed_handler_test.ts#L4326-L4428)，另外補上純讀取零副作用的測試。如果新增獨立的後端測試檔，要加進現有的 CI 測試清單。
- 延伸[列表畫面測試](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/test/features/practice_chat/practice_circle_feed_screen_test.dart#L1217-L1334)及[帳號切換測試](https://github.com/PoYuTsai/VibeSync/blob/47269ed3fbf5eab48c7348a38f5e80153b4f6984/test/features/practice_chat/practice_circle_thread_profile_screen_test.dart#L655-L695)。新增記憶體快取與請求合併的單元測試，並保留以下情況的對照截圖：正常動態、慢速載入、沒有預覽、空狀態、錯誤與重試。〔v1.1〕圖鑑預讀的時機與次數，放在 `practice_collection_screen_test.dart`。

## 8. iPhone 4G 驗收紀錄

### 8.1 量測方式

1. 記下 App build、Edge 版本、相關開關、iPhone 型號、iOS 版本、網路與測試時段。改版前後使用同一支手機、相近的網路環境，以及條件相同的帳號。
2. 至少準備三篇貼文：一篇有圖、一篇純文字、一篇已有發布的留言。測試第一次進入時，清掉本功能的記憶體並停用預讀。測試重新進入時，在有效期限內離開整個動態頁再進入。另外分別測試預讀命中與沒命中的情況，分開報告。
3. 〔v1.1 改寫〕使用者看到的時間，用 iPhone 內建的螢幕錄影量測。錄影是 60 fps，每格約 17 毫秒。
   - **起點**：點擊後的第一個畫面反應，也就是點擊高亮或轉場的第一格。
   - **終點**：分別是第一篇正文可以閱讀、第一則留言出現、第一張圖片載入完成的那一格。
   - **判讀**：用可以逐格播放的播放器在電腦上看，例如 VLC 按 E 鍵逐格前進。起點約有 1 到 2 格的誤差，但改版前後都用同一個規則判讀，不影響比較。
   - **留言不在螢幕內時**：首則留言若在螢幕外，改用首屏放得下留言的固定貼文，另外測試長貼文的捲動。

   TestFlight 版看不到 App 內部的計時紀錄，因為現有的診斷只在 debug build 出現。PR-8 的測試帳號計時浮層已排入計畫（2026-12-14 決定），核心優化上線後做；在那之前用錄影量測。
4. 〔v1.1 改寫〕後端的分段記錄放在 PR-2，記錄以下各段：身分驗證、角色及社群查詢、個人化、留言、按讚、組裝、背景排程與生成結果。另外記錄這是該 isolate 的第幾個請求；第 1 個就是冷啟動，要分開統計。伺服器自己產生隨機的請求碼寫進 log。沒有計時浮層時，前後端各自統計分布，不逐筆對照。平行執行的區段不能直接相加。禁止記錄原文、帳號 ID、貼文鍵、完整網址或權杖。log 在 Supabase 後台的 Edge log 查看。
5. 每一項至少測 20 次。把時間由小到大排列，第 19 筆就是這組的 p95。逾時、錯誤，或明明有資料卻顯示空白，都算未達標，排在成功樣本之後。真正沒有可見內容的情況另外列出，不能把空畫面當成載入成功。另外報告中位數、最慢的成功時間與失敗次數。

| 情境 | 建議目標 | 改前 p95 | 改後 p95 | 達標次數 | 失敗數 | 最慢成功時間 |
| --- | ---: | --- | --- | --- | --- | --- |
| 無快取，列表首篇 | 1.5 秒 | 待測 | 待測 | 待測 / 20 | 待測 | 待測 |
| 列表點進單篇正文 | 0.2 秒 | 待測 | 待測 | 待測 / 20 | 待測 | 待測 |
| 60 秒內重入列表 | 0.3 秒 | 待測 | 待測 | 待測 / 20 | 待測 | 待測 |
| 已有留言的單篇 | 1.5 秒 | 待測 | 待測 | 待測 / 20 | 待測 | 待測 |

### 8.2 速度以外的驗收

- [ ] 用慢網路、斷線、滑回上一頁、快速切換分頁測試，返回、下拉與重試都能操作。
- [ ] 換帳號、登出、靜音及功能關閉之後，沒有露出上一份內容。返回單篇時不會重複送出留言。
- [ ] 預讀沒有增加 AI 次數，也沒有重複認領。比較每百次開啟的模型用量與費用、補文成功率、空頁率、待補留言的比例、預讀採用率及圖鑑載入時間。
- [ ] 〔v1.1〕補內容的頻率沒有下降：比較改版前後每百次開啟排入背景的生成次數，以及 `pending` 的比例。
- [ ] 即使後端完全等不到 AI，也能先交出可讀的舊內容。沒有可讀內容時，畫面能結束等待，並提供手動重試。

## 9. 分批上線與回復

| 步驟 | 開放方式 | 遇到問題時 |
| --- | --- | --- |
| 0．伺服器計時〔v1.1〕 | PR-2 最先上線，取得改版前的數據 | 只是 log，不影響行為。有問題就回退這個 PR |
| 1．單篇正文先出現 | App 的正文預覽，API 不變。〔v1.1〕App 沒有遠端設定，所以預覽沒有開關，App 端的計時只在 debug build 出現 | 〔v1.1〕回退 PR-1 並出新 build。因此 A 上線前必須通過 A01 到 A05 |
| 2．後端讀取與生成分開 | 新增建議的 Edge 開關 `MOMENT_CIRCLE_FAST_READ_ENABLED`，預設關閉。〔v1.1〕值設 `test` 只開測試帳號，`true` 開給所有人。先驗證純讀取，再讓新版的一般請求帶 `readVersion: 2` | 關閉開關後，正式開啟回到原模式，純讀取回「不支援」。禁止把純讀取轉給會生成內容的舊流程 |
| 3．先開快取，再開預讀 | 〔v1.1〕由伺服器回應中的 `features.feedCache`、`features.feedPrefetch` 控制。兩個對應的 Edge 環境變數先設成 `test`。〔2026-12-14 決定〕第 8 節四項速度目標都達標（20 次至少 19 次），而且沒有觸發下方的停止條件，就改成 `true` 開給所有人 | 〔v1.1〕由 Eric 改 Edge 環境變數就能停用，不必出 App build。App 收到 `false` 時清空快取、停止預讀 |
| 4．按需要預先準備內容 | 只有空頁比例或新鮮度沒有改善時，才啟用第 4.5 節，並單獨監測費用 | 停用新增的排程或抽卡後補文，保留已有的貼文和一般讀取 |

**停止擴大的條件**　只要發現以下任一情況，就立即停用受影響的優化：跨帳號顯示內容、已靜音的內容重新出現、純讀取觸發模型、留言重複送出、繞過額度或既有權限。〔v1.1〕每百次開啟排入背景的生成次數明顯低於改版前時，也要停用。如果空頁變多或費用異常，先依工作種類對照紀錄，分開檢查排程、生成上限與快取命中率。

**交付完成的判準**　附上這次改動的版本、開關組合、測試結果、實機前後對照、四項量測表，以及還沒驗證的項目。程式通過測試、已部署、TestFlight 實機驗收這三件事要分開記錄。本文件只定義實作與驗收的範圍，不代表已經修改、部署，或批准付費的工作。

## 10. PR 拆法與審查層級〔v1.1 新增〕

依 AGENTS.md，一個 PR 只做一件事，必須能各自測試、合併與回退。R2 和 R3 涵蓋使用者資料、Edge 格式（含 App 端）、AI 成本、DB migration 與正式部署。這類 PR 要做一次跨模型家族的主審，由沒有寫過這段程式的模型家族執行；涉及 migration 的 R3 另外照 `docs/shared-agent-rules.md` 的高風險審查。push、合併進 `main`、Edge 部署、migration 和 Actions 執行，都要 Eric 逐次核准。

| PR | 內容 | 層級 | 依賴 | 測試 | 上線動作 |
| --- | --- | --- | --- | --- | --- |
| PR-1 | A：單篇正文先出現（種子、留言區輪廓、重試），以及列表第一次載入時的輪廓 | R2（使用者資料、跨帳號） | 無 | A01–A05 | App build |
| PR-2 | Edge 分段計時 log，不含個資，標記冷啟動與暖啟動 | R2（正式部署） | 無 | log 欄位不含個資的測試 | 合併進 `main` 會觸發 Edge 部署 |
| PR-3 | B 的伺服器端：`readVersion: 2`、兩個純讀取模式、生成移到背景（兩段，最多 8 串）、`refreshAfterMs`、`features.feedCache` 與 `features.feedPrefetch` | R2（Edge 格式、AI 成本）。這是變動最大的一個，建議比照 R3 加做對抗式預審 | 建議 PR-2 先上 | B01–B08 的伺服器部分 | 合併即部署，但 `MOMENT_CIRCLE_FAST_READ_ENABLED` 預設關閉，行為不變 |
| PR-4 | B 的 App 端：送 `readVersion: 2`、依 `refreshAfterMs` 補查一次、留言區重試的模式 | R2（Edge 格式的 App 端） | PR-3（App 對舊後端仍相容） | B06、B07、B09 的 App 部分，C04 | App build，再由 Eric 開伺服器開關 |
| PR-5 | C 的記憶體快取，以及快取命中時「每次進入都要有一次正式開啟」 | R2（使用者資料、跨帳號、AI 觸發頻率） | PR-4 | C01、C03、C05，C06 的快取部分 | App build，`MOMENT_CIRCLE_FEED_CACHE` 先設 `test` |
| PR-6 | C 的圖鑑預讀；預讀提供首屏時，同樣補送正式開啟 | R2（AI 觸發頻率） | PR-5 | C02，C06 的預讀部分 | App build，`MOMENT_CIRCLE_FEED_PREFETCH` 先設 `test` |
| PR-7 | 第 4.5 節的排程補內容 | R3（migration、驗證、AI 成本） | PR-3 | 排程入口拒絕沒帶密鑰的請求、沒有缺口時不呼叫模型、與使用者觸發共用認領 | 目標 migration（不用 `db push`）、Eric 設定密鑰、Edge 部署 |
| PR-8 | 測試帳號計時浮層：伺服器只對測試帳號回 `features.timingOverlay`，App 顯示計時 | R2（Edge 格式） | PR-3 | 非測試帳號完全看不到 | App build 與 Edge 部署 |

**順序**：PR-2 與 PR-1 可以平行進行，接著依序是 PR-3、PR-4、PR-5、PR-6。PR-7 和 PR-8 已排入計畫，等 PR-1 到 PR-6 上線後再做（2026-12-14 決定）。規格文件自己一個 PR，PR-2 另開分支 `claude/circle-feed-timing-logs`。

**審查包**：每個 PR 的審查包從第一輪就寫明通過標準，也就是原本的問題已修好、沒有任何地方比 `main` 更差，並且最多提出三個具體問題。
