# 生活圈（她們的動態新版）：開啟與關閉 runbook

一句話：**生活圈的伺服器與 App 程式都已合併；伺服器已部署，M1、M2、M3 都已套用到 production。2026-12-02 起新畫面與路人生成都已經打開（第 3 節的第 1 步、第 2 步；爆文與有條件題材沒開），現況見第 1 節；她們原有的動態、配圖與聊天照舊在跑。這份 runbook 寫給 Eric：開之前要先知道什麼、怎麼分兩步打開、手機上看哪裡、怎麼關掉。production 的 secret 由 Eric 自己設；agent 沒有 Eric 當次明確同意，不改 secret。**

- 對應規格：`docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md`（旗標見 13.3，每日花費保險絲見 D27 與 11A，App 的相容與退回見 14.5，上架前的檢查見第 12 節）
- 寫於 2026-12-01，當時 `main` 在 `e05ee10`（#144）；同一天依 #145 主審第 1 輪改寫；2026-12-02 更新第 1 節的現況（開關已開）與第 3 節開頭的說明；同一天晚上補上 M2、M3 與按讚的現況，第 5 節加上自動刪除的檢查（#147 主審第 1 輪）；2026-12-04 加上回報與靜音的開關（PR-7d，規格修訂三十一）：第 3 節的打開步驟、第 5 節的 log 與每週看回報、第 6 節的關閉；同一天加上 PR-7e（規格修訂三十二）：第 5 節留言打開之後多出來的讀取與 log，第 6 節關掉回報與靜音時活動頁的例外；2026-12-05 加上 App 的回覆框（PR-8b，規格修訂三十三）：第 2 節的留言同意框、第 4 節手機上看哪裡；同一天加上 App 的活動頁與鈴鐺（PR-8c，規格修訂三十四）：第 4 節手機上看哪裡、第 6 節只關留言時的鈴鐺；同一天加上已靜音清單（PR-7f，規格修訂三十五）：第 3 節回報與靜音打開之前要先有「已靜音」頁、打開之後多一種讀取，第 5 節讀不到名單的 log 也包括「已靜音」頁，另加抽到的紀錄讀不到的 log；同一天加上 App 的回報、靜音與「已靜音」頁（PR-8d，規格修訂三十六）：第 4 節手機上看哪裡、第 6 節停止回報與靜音時的 App

---

## 1. 目前狀態（2026-12-02）

| 項目 | 狀態 |
| --- | --- |
| 伺服器程式（PR-2～PR-4c、#139）合併並部署 | ✅ 合併時自動觸發的 `Deploy Edge Function` 都成功了（#137 `eb5b78d`、#139 `90fa95a`），之後這支函式沒有再部署過。2026-12-02 唯讀看到 `practice-chat` 是 v503：v500 之後的三號是改設定時平台跳的，程式沒有變 |
| M1（全域表與 RPC，含每日花費帳本 `practice_circle_daily_cost`） | ✅ Eric 已套用到 production |
| M2、M3（使用者的留言與按讚的表、30 天自動刪除） | ✅ 2026-12-02 套用到 production（台北 21:50、21:51，Eric 逐支授權）。自動刪除的排程 `purge-practice-circle-expired`（`53 * * * *`）第一次執行在 13:53 UTC，成功、沒有刪到東西。之後的檢查見第 5 節 |
| 按讚的伺服器程式（#148） | ✅ 2026-12-02 合併。開關 `MOMENT_CIRCLE_LIKES_ENABLED` 沒設，畫面上沒有變化；打開之前要先做完的事見規格 7.1 與 #148 的留言 |
| App（PR-5 兩張：#138、#141；另有 #143、#144） | ✅ 已合併。手機要裝 `e05ee10` 之後出的 TestFlight 版本 |
| `DEEPSEEK_API_KEY` | ✅ 有設（舊的動態功能本來就在用；只看名稱，不輸出值） |
| 已經設的三個變數：`CIRCLE_DEEPSEEK_DAILY_USD`、`MOMENT_CIRCLE_ENABLED`、`MOMENT_CIRCLE_GEN_ENABLED` | ✅ 2026-12-02 台北 10:14–10:15 設好，值依序是 `3`、`true`、`true`（先設門檻與新畫面，確認值對了才開生成）。Eric 當次同意後由 agent 用 Supabase Management API 設，設完讀回：只多這三個，其他 secret 沒有變 |
| 還沒設的三個變數：`CIRCLE_LAUNCH_DATE`、`MOMENT_CIRCLE_CONDITIONAL_DOMAINS`、`CIRCLE_VIRAL_DISABLED` | ⬜ 沒設：不排爆文（圖還沒上傳，見下一列），有條件題材不開 |
| 爆文的 20 張圖（Storage `practice-moment-images` 的 `stock/v1/viral_01.webp`～`viral_20.webp`） | ⬜ 還沒上傳（2026-12-02 再查，20 張的公開網址都讀不到）。圖庫計畫（`docs/plans/2026-11-27-practice-moments-stock-images-plan.md`）第 7 節的「正式 A」還沒做 |
| 誰看得到 | 裝了含生活圈畫面的版本、登入後進動態頁的人：TestFlight 556 起有動態牆；`e05ee10` 之後出的版本才有串詳情、個人頁與 #143、#144 的修正。正式網頁版要等含這些畫面的版本部署上去才有 |
| 手機上看過了嗎 | ⬜ 還沒有。設之前四張全域表都是 0 筆；沒有人用登入的帳號打過 feed，新畫面與路人貼文有沒有照預期出來，要等 Eric 在手機上看 |

---

## 2. 開之前先知道

- **這是正式環境的全域開關，不限 Eric，也不限 TestFlight。** 伺服器沒有名單：生活圈的入口只看請求的 mode 與開關（`handler.ts`）。開著的時候，任何裝了含生活圈的 App 版本、登入後進動態頁的人都會看到新畫面，TestFlight 的其他測試者也一樣。
- **送 App Store 之前，要明確決定開關保持開還是關。** 含生活圈的版本正式發佈後，開關開著就等於對所有更新到這版的人上線；關著的話，新版照舊顯示原本的「她們的動態」。
- **要讓正式使用者看到之前，先做完規格第 12 節適用的上架檢查**，例如：
  - 12.1A：在 App Store Connect 重新檢查年齡分級問卷（路人頭像的原圖有泳裝照）。
  - 12.5：要開有條件題材（D02、D05、D06）之前，請熟悉相關法規的人看一次樣本。
- 12.1 的隱私說明更新（新增「她們的動態」的留言、回報、靜音與「為你推薦」的互動排序）是之後留言功能上線的前提。草稿已在 `docs/legal/privacy-policy.md`（規格修訂三十）。順序固定：先把新版政策同步到公開頁、更新 App Store Connect 的 App 隱私標示，確認兩邊都已經生效，再打開對應的旗標；留言、回報與靜音（PR-7d）、「為你推薦」的互動排序（PR-7e）哪個先開，就以它為準。這段期間要發布其他政策修改時，涉及這些句子的段落照公開版還原，保留原有的練習室與供應商說明，不要整句刪掉。留言另有自己的同意框，第一次在回覆框按送出時才問（PR-8b，規格 12.1、修訂三十三）。足跡記憶（PR-10）的隱私說明與同意框在打開它之前一起改，見第 3 節的「足跡記憶」（規格修訂三十九）。按讚不用改隱私權政策（規格修訂二十七）；但 PR-7e 的互動排序用到按讚，如果它比留言先生效，也要先公開新版政策，並在 App 隱私標示加「產品個人化」。現在的唯讀版不收使用者的留言，還不需要。
- **改 secret 之後多久生效，沒有核實。** 程式每個請求都重新讀設定，所以不用重新部署；但平台什麼時候換掉已經在跑的執行實例，從程式看不出來。改完不要假設立刻生效，到 logs 與帳本確認（第 5 節）。

---

## 3. 開啟（建議分兩步）

> 2026-12-02：這兩步已經做完（現況見第 1 節）。下面的步驟留給之後關掉再重開時用。

開關是 `practice-chat` Edge Function 讀的環境變數。值必須是**全小寫的 `true`**（`TRUE`、`1`、`yes` 都不會開）。設完不用重新部署 Edge Function。

### 第 1 步：只開新畫面（不啟動生活圈新增的生成）

```
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_ENABLED=true --project-ref fcmwrmwdoqiqdnbisdpg
```

- 新畫面會出來，但還沒有路人貼文，只有她們的貼文。先看版面、點貼文、點頭像。
- 這一步不會啟動生活圈新增的生成（路人、城市帳號的貼文與留言串）。
- **但不是零花費。** 新畫面的第一頁沿用原本的補生成程式，她們原有的貼文（以及已經開啟的配圖）照舊可能在有人打開時補生成並計費。「追蹤中」與「為你推薦」兩個分頁各自載入，切換分頁或下拉重整都可能多一次補生成的機會，所以費用不保證跟舊畫面一樣。每一則仍受原本的認領、次數與使用量限制。
- 這個開關不管原本的「她們的動態」：舊版 App 走的那條路照舊運作，開關全關也不會停掉它。

### 第 2 步：開始生成路人貼文與留言

先設生活圈的每日估算花費門檻，再開生成。

```
npx.cmd --yes supabase secrets set CIRCLE_DEEPSEEK_DAILY_USD=3 --project-ref fcmwrmwdoqiqdnbisdpg
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_GEN_ENABLED=true --project-ref fcmwrmwdoqiqdnbisdpg
```

**`3` 是什麼**：生活圈新增的生成與審稿，每個台北日的**估算**花費門檻（用 token 用量乘單價估出來的），不是 DeepSeek 帳戶的扣款上限。

- 不含她們原有的貼文、配圖、聊天與其他功能。
- 當天記到的估算金額到了 3 美元，就停止後續的生活圈生成；已經有的內容照樣看得到，也不會報錯。同時在跑的呼叫可能讓當天超過一點。
- 帳本讀寫失敗時照常生成（fail-open），這時可能放行或少記。
- 沒設、空白、不是正數時，金額保險絲是關的，所以**一定要先設**。不過沒設也不是完全沒有上限：M1 另有每天的認領次數上限（貼文 132 次、留言串 400 次、審稿 200 次）。
- 實際扣款以 DeepSeek 主控台為準。規格 11A.8 第 7 點：每週比對估算與實際扣款，誤差超過 20% 就校正。

**什麼時候會生成**（都要有人打開才會）：

- 「為你推薦」：補今天和昨天的路人、城市帳號貼文。每天最多 40 則路人貼文（爆文也算在裡面），另有 4 則城市帳號（D3）；更早的日子不補（D29）。
- 動態頁（兩個分頁都會）與串詳情：補最近 7 天貼文的留言串。動態頁補這一頁的串，串詳情補那一則缺的那一波；放不進一次請求的時間（8 秒）的，交給背景做完，背景的生成也會計費。
- 個人頁本身不觸發生成。
- 第一次打開可能只有幾則，過一下下拉重整就會變多。規格估的花費約每天 0.4 美元（D27）。

### 選填

| 變數 | 作用 | 建議 |
| --- | --- | --- |
| `CIRCLE_LAUNCH_DATE` | 上線日（台北日期 `YYYY-MM-DD`），從這天起排新的爆文；沒設就不排新的爆文（已經發布的爆文看不看得到，跟這個變數還在不在無關）。**前提**：爆文的 20 張圖要先上傳。第 1 節：還沒上傳，現在設的話爆文的圖會是破的 | 先完成圖庫計畫第 7 節的「正式 A」（把 `stock/v1/` 的圖連同爆文的 20 張上傳到 Storage，再確認公開網址都打得開），之後再設 |
| `MOMENT_CIRCLE_CONDITIONAL_DOMAINS` | 要開的有條件題材，逗號分隔：D02 性別觀點、D05 錢與投資、D06 公共議題與生活政治、D08 娛樂圈（虛構世界觀）、D18 健康與身體、D22 奇聞與荒謬。留空就是全部不開。**只管一般貼文，不管爆文**（D40）：爆文裡也有同類題材（例如 V13、V18 屬於 D22），留空也照排 | 先留空 |
| `CIRCLE_VIRAL_DISABLED` | 停用其中幾則爆文（V01–V20，逗號分隔）：不再排，已經發布的也不再顯示。要擋爆文裡的某個題材，用這個 | 設上線日之前先看過 20 則爆文，不要的先列進來 |

確認（只列名稱，不印值）：

```
npx.cmd --yes supabase secrets list --project-ref fcmwrmwdoqiqdnbisdpg
```

### 回報與靜音（PR-7d 合併之後才有）

開關是 `MOMENT_CIRCLE_REPORTS_ENABLED`（規格 13.3、8.5 末）。開著時使用者可以回報 AI 的貼文、留言、回覆與帳號，也可以靜音帳號或話題，動態、串詳情與個人頁會拿掉被靜音的內容。它跟留言、按讚的開關各自獨立，不叫模型、沒有模型花費。

**打開之前**：

- App 要有回報選單、靜音與「已靜音」頁（PR-8；「已靜音」頁在 PR-8d），手機要裝含這些畫面的版本。沒有 App 的畫面時打開，沒有人用得到，只是每次讀取多一次查詢；有靜音、沒有「已靜音」頁時打開，靜音的話題在 App 裡取消不了（規格修訂三十五）。
- 隱私說明要先公開回報（留 180 天）與靜音的句子（規格 12.1，草稿見規格修訂三十，#158）；比留言先開的話，要先公開這幾句。App 隱私標示一起看。
- 定好誰每週看回報（規格 12.2），做法見第 5 節。

```
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_REPORTS_ENABLED=true --project-ref fcmwrmwdoqiqdnbisdpg
```

- 打開後動態、串詳情、個人頁與送出留言每次多讀一次使用者狀態（靜音名單）。讀不到或過了 1.5 秒就回錯誤，App 顯示重試，不會顯示被靜音的內容，送出的留言也不會寫進去。M2 有狀況、動態一直連不上時，先關掉這個開關（第 6 節）。
- App 的「已靜音」頁（PR-8d 之後才有）打開時讀一次已靜音清單（PR-7f，規格 8.5 末）：同一支讀使用者狀態的 RPC，名單裡有她時另讀一次抽到的紀錄；只是讀，不算回報與靜音的限流。名單讀不到或過了 1.5 秒一樣回錯誤（記 `practice_circle_mute_*`）；抽到的紀錄讀不到也回錯誤（記 `practice_circle_mute_list_drawn_unavailable`；這一筆沒有另外的期限，同個人頁）。App 顯示重試。


### 私訊引用（PR-9a、9b 合併之後才有伺服器的部分）

開關是 `MOMENT_CIRCLE_DM_QUOTE_ENABLED`（規格 13.3、9.2 末）。要嚴格是 `true`，而且 `MOMENT_CIRCLE_ENABLED` 也是 `true`，聊天才會看 App 帶來的引用：使用者從她的貼文按 ✈︎ 私訊她時，App 帶上那則貼文的鍵，伺服器自己查過之後，讓她知道他在回她哪一則貼文。PR-9b 起，教練提示與拆解卡也看同一個引用：引用列還掛著時按提示，兩句建議都是回那則貼文的訊息；送出之後，提示與拆解卡只把貼文當背景（規格修訂三十八）。

**先不要開。** Bruce 選定等足跡記憶（PR-10）好了一起開（規格修訂三十七）。在那之前還要先有：

- 9b：教練提示與拆解卡也看得到引用（規格修訂三十八）。
- 9c：App 的入口、引用列與引用卡，手機要裝含這些畫面的版本。只有 9a 時打開，現在的 App 不會帶引用（它會讀 `features.dmQuote`，但沒有畫面看它），聊天不會有任何變化，只有動態回應的 `features.dmQuote` 變成 `true`。
- #168 主審第 2 輪的兩項必修（issue #171，規格修訂四十七）要先合併：剛好剩 3 秒、帶了用不上的引用時，提示與拆解卡不再回 503；引用列還掛著時，system 也指定這一輪回那則貼文（最後多一則「這一輪例外」）。
- 聊天在這一場的關係列是別位她時也不用引用（規格修訂四十八，Eric 2026-12-09 在 #168 決定）要先合併：不然關係列是 A、請求選的是他也抽過的 B 時，聊天會把 B 的貼文放進這一場。這只保證讀到角色不符的那一輪（Eric 2026-12-10 接受，#182 主審第 1 輪）；開旗標後看 `practice_relationship_thread_profile_mismatch` 出現的次數，再決定要不要做整場的處理（issue #171）。
- 9b 的成本：Eric 2026-12-09 合併 #168 時接受。規格 9.2 末「PR-9b」與 11A.4 分兩種列（#168 主審第 1 輪）：同樣發數下多送的文字，一場平常約多 NT$0.1、最壞約多 NT$0.35（規格修訂四十七多了例外那則，最壞變成約 NT$0.43，數字 Eric 再看一次）；多出來的整發，9c 作廢預先產生的提示、整發重做每次約 NT$0.24，標籤守門多打回一次每次約 NT$0.12（提示）或 NT$0.25（拆解卡）。D15 的改法（接回那場），Eric 2026-12-08 已確認（規格 9.2、修訂四十一）；上一場聊完再從動態私訊她，Eric 2026-12-09 定案付費接著上一段、免費開新的一段（規格 9.2）。
- 做過真模型的小抽檢（Eric 2026-12-08 授權，上限 US$5，跟足跡記憶的抽檢合計；還沒跑）：聊天；引用列還掛著時的提示，初學與 Game 各幾發（兩句是不是回那則貼文、Game 的心法有沒有「速約任務」、教練有沒有抄出 herQuotedPost 這類標籤）。其中要有兩種案例（#168 主審第 1 輪）：
  - 貼文跟她最新一句不同題：她最新一句在問別的事，兩句要回貼文、也順手回答她。#168 主審第 2 輪也點名這一題（Eric 列進抽檢）：system 最後多了一則「這一輪例外」，要看兩句與 coaching 是不是都對準貼文，沒有被 system 原本的「回覆 assistant 最新一句」拉回去。
  - 她已經明確要求停止聯絡：不能為了回貼文硬湊句子。現在的 App 都會帶 `acceptsNoPasteableHint`，要看到只給 coaching、沒有可貼句；沒帶這個欄位的舊版 App，要看到不拿貼文找話題。
  - 另外抽：送出之後的提示（照常接她最新一句）；拆解卡有沒有評他用貼文接話。他照貼引用列掛著時的提示時，拆解卡的 `watchouts` 與 Game 的 `failureState` 有沒有把教練的選擇怪到他頭上。長期記憶有沒有寫進貼文裡沒聊到的細節，特別是「只有她去過、逐字稿沒提地點」時，有沒有寫成兩人一起去過。
  - 記下提示與拆解卡每一發的 usage（`input_tokens`、`cache_read_input_tokens`、`cache_creation_input_tokens`），拿來核對規格 11A.4 (b) 的單發成本。(b) 沿用「輸入約 9k tokens、其中 8.1k 走快取」的假設，但提示的快取只到第一個 system block，Haiku 4.5 的快取下限是 4,096 tokens，(b) 可能算低了（私訊引用兩項必修的預審 P3-4，原本就有的假設）。沒有合格門檻，數字給 Eric 看。

到時候打開：

```
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_DM_QUOTE_ENABLED=true --project-ref fcmwrmwdoqiqdnbisdpg
```

- 帶引用的聊天每一輪多兩次唯讀查詢（抽卡紀錄、她的貼文；這一場的關係列是別位她時不查，規格修訂四十八），跟原本的貼文記憶同時送，合計 1.5 秒；過了就當作沒有引用，聊天照常。不叫模型、不寫資料庫。
- 查不到或對不上時，logs 有一行 `practice_circle_dm_quote_ignored`，只記原因（例如 `not_drawn`、`out_of_window`、`timeout`），不記鍵也不記貼文內容；`read_failed` 帶的錯誤訊息會先拿掉網址與 uuid、最多 160 字；用上時是 `practice_circle_dm_quote_applied`。教練提示與拆解卡的這兩行多一個 `mode`（`hint` 或 `debrief`），聊天的沒有。`read_failed` 或 `timeout` 一直出現，表示讀取有狀況，先關掉再查。教練提示與拆解卡另有 `generation_deadline`（時間不夠，不等引用）；`profile_mismatch`（這場的關係列是別位她）聊天、教練提示與拆解卡都會有（聊天從規格修訂四十八起）。「不記貼文內容」指這兩行 log。另外，放了貼文的那一發兩發都被守門打回、救不回來時，`ai_logs` 的失敗列只留模型、代碼與長度（`rawOmitted: "quoted_moment"`），不存候選原文；沒放貼文的失敗列照舊存原文。
- 教練提示與拆解卡拿到新的產生權才查（重播已存的結果不查；限流擋下回 429 時查了也不等），最多等 1.5 秒，而且不吃模型的時間：只等到兩發都還拿得到完整的單發逾時為止，時間不夠就不等（`generation_deadline`）。沒等到就照常產生、不帶貼文。提示走 Sonnet，帶引用時每次多送約 240–675 tokens（引用列還掛著時多一則「這一輪例外」；規格 11A.4、修訂四十七）。

### 足跡記憶（PR-10 合併之後才有伺服器的部分）

開關是 `MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED`（規格 10.4、13.3）。要嚴格是 `true`，而且 `MOMENT_CIRCLE_ENABLED` 也是 `true`；聊天請求另外要帶 `circleFootprintConsent: true`（App 確認他同意了新版的生活圈條款），伺服器才讀他在這位她動態上近 7 天的足跡（最多 3 筆），放進聊天的 prompt。她會記得他在她貼文底下留過什麼、她怎麼回、他按過讚；越界那筆她會比較冷。逐輪分類器也看得到她那一側（不直接放他的留言、不含越界那筆；她回的字照放，她引用他的話時引到的字會跟著進來，規格修訂四十六），有足跡時判準多一條：她提起他的留言、按讚或她回過他什麼，不該判成宣稱共同往事（規格修訂四十三）。分類器實際有沒有照做，要看開旗標前的抽檢。

**先不要開。** 跟私訊引用一起開（規格修訂三十七）。在那之前還要先有：

- 隱私說明與生活圈留言的同意換新版（規格 12.1，R3，Eric 決定）：足跡會把留言原文與按讚送進私訊的 prompt，Haiku 那幾輪送 Anthropic。順序同第 2 節：先公開新版政策、更新 App 隱私標示，再打開。
- App 在使用者同意新版之後才送 `circleFootprintConsent: true`。現在的 App 不送，只打開伺服器的開關，聊天不會有任何變化。
- log 去識別那張（#169）已經合併，也合進了 PR-10：讀取失敗時那行 warn 帶的錯誤訊息會先拿掉網址與 uuid、最多 160 字。
- 成本（Eric 已確認）：每一輪都帶足跡，Eric 2026-12-08 確認（規格 11A.4、修訂四十一）。修訂四十三的說明多一句、分類器也看她那一側（含預審之後判準多的那一條）之後，一場最多約 NT$0.24（聊天 NT$0.19、分類器 NT$0.05），比之前約多 NT$0.07；3 萬人規模每月約 $710–3,300，Eric 2026-12-09 確認（規格修訂四十四）。#175 主審第 1 輪之後（規格修訂四十五）越界那筆變短，一場最多約 NT$0.23、每月約 $710–3,180；這些都是沒有重試、七成 Haiku 下的估算。守門擋下一發、整發重來的成本另外列，重來的那一發也算一次足跡（規格修訂四十六）：例如足跡讓每一輪多 5% 被擋，一場約多 NT$0.08–0.12、3 萬人每月約 $1,110–1,690，Eric 再看一次（規格 11A.4）。
- 做過真模型的小抽檢（Eric 2026-12-08 授權，上限 US$5，跟私訊引用的抽檢合計；還沒跑），Haiku 與 DeepSeek 兩種輪次都要有：她會不會自然提起、會不會逐字背或一次列出；他提到她沒看到的留言時有沒有否認；越界那筆是不是冷淡但不說教；有沒有說成私下聊過或見過面；有沒有抄出 herCircleFootprint 這類標籤；她會不會反問是哪一則、想不起來時會不會亂猜貼文內容；同一場會不會一直提同一筆（說明刻意沒寫「別再主動提」，真的會再補一句正面的寫法）；分類器（DeepSeek）：她提起他的留言時有沒有判成宣稱共同往事、他接那些話題時有沒有判成接不上、她說成見過面或「洗進來」的例子（她的公開回覆照著他講見過面）時是不是照樣判成宣稱共同往事（修訂四十三；合格標準在規格 10.4，Bruce 2026-12-09 選定）。另外記下被守門擋下、整發重來的輪次與原因，特別是抄出足跡標籤的，拿來換算規格 11A.4 的守門重試成本（修訂四十五，沒有合格門檻）。修訂四十六再加四種分類器的情況（Bruce 2026-12-09 選定）：她引用他的話（他留言推薦《夜車》、她回「你說的《夜車》是那首歌嗎」）、他捏造她的事她附和（他留言「你上次說你愛吃辣」、她回「對啊我超愛」）、兩人用同一句口頭禪（都說「我也覺得」）、她只回「哈哈對啊」。有判錯的就先不開，另開小 PR 讓分類器改看整段來回、標清楚哪句是誰說的（規格 10.4）。

到時候打開：

```
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED=true --project-ref fcmwrmwdoqiqdnbisdpg
```

- 帶了同意的聊天每一輪多一次唯讀查詢（`list_practice_circle_footprint`），跟貼文記憶、私訊引用同時送，1.5 秒；過了就當作沒有足跡，聊天照常。不多叫模型、不寫資料庫；分類器那一發照舊，只多判準那一條和信封裡的一段字。
- 讀取失敗或逾時時，logs 有一行 `practice_circle_footprint_read_failed`，帶錯誤訊息（網址與 uuid 會先拿掉、最多 160 字）。一直出現就先關掉再查。用上時沒有另外的 log。
- 這一場的關係列是別位她時（logs 有 `practice_relationship_thread_profile_mismatch`），不查足跡，聊天照常（規格修訂四十五）。
- 這一輪注入了足跡時，beginner、game 的分類器失敗那行 `practice_chat_learning_classifier_failed` 只記 `errorClass`（例如 `parse`），沒有錯誤訊息全文，免得模型重述的足跡寫進 log；沒注入的輪次照舊記全文（規格修訂四十五）。
- 供應商回了不是 JSON 的內容時，聊天的重試、Haiku 降級、整輪失敗那三行 warn 只記固定代碼 `claude_invalid_json`／`deepseek_invalid_json`，不帶回應原文；內容是空的時記 `claude_empty_body`／`deepseek_empty_body`：走 Haiku 的那一發記在降級那行（`practice_chat_model_fallback`，`claude_empty_body`），DeepSeek 那一發記在重試與整輪失敗那兩行（`deepseek_empty_body`）；成功狀態（2xx）都算，不只 200（規格修訂四十九）。這對所有聊天都一樣，跟這個開關無關（規格修訂四十六）。
- 成本看 telemetry 的 `chatModel`（Haiku 佔多少輪）與 Anthropic console 的帳：Haiku 4.5 吃不到快取，足跡在 Haiku 那幾輪照全價算（規格 11A.4）。

### 載入加速：先回現成內容（載入優化 PR-3 合併之後才有伺服器的部分）

開關是 `MOMENT_CIRCLE_FAST_READ_ENABLED`（`docs/plans/2026-12-14-practice-circle-feed-load-speed-spec.md` 第 4 節、第 9 節第 2 步）。值是 `test` 時只開測試帳號，`true` 開給所有人，其他值（含沒設）都是關。開著時，App 在動態與串詳情帶 `readVersion: 2`，伺服器就先回已經寫好的內容。她的貼文補位、生活圈貼文與串的補生成改到回應之後在背景做，工作與每次開啟的生成上限跟原本一樣（貼文一批、串最多 4＋4）。熱度 2 以上的串另有審稿的模型呼叫，所以 4＋4 是串數的上限，不是模型呼叫次數的上限。另外有兩個只讀的 mode（`practice_circle_feed_read`、`practice_circle_thread_read`），不生成、也不排背景工作。

跟原本不一樣的地方：這一次補的貼文（她的補文與生活圈貼文）原本在同一次回應就看得到，現在要下一次讀取才看得到。它們的留言照原本的挑法補：背景寫進了新貼文時，會先重讀第一頁，兩段補串都從重讀的這一頁挑，跟原本先補貼文、再讀這一頁一樣（#219 第 2 項；翻頁不重讀）。每次打開的上限（貼文一批、串最多 4＋4）不變，新貼文多的時候，跟原本一樣有些串要等下一次打開才補。

背景的時間這樣分（#219 第 2 項主審第 1 輪）：

- 第一段補串可用的時間跟 PR-3 的新版一樣，從生活圈貼文做完那一刻起算。等她的補文、重讀這一頁的時間都往後延，不會讓第一段少補。
- 第一段最多等她的補文到第一段原本的 8 秒。她還沒好，就先不算她的新貼文（生活圈貼文寫進了新貼文時照樣重讀）；她晚寫進的貼文，第一波留言下一次打開再補（跟 PR-3 一樣）。第二段照樣等她的補文做完。
- 重讀只讀到排好這一頁為止，串預覽與按讚不讀，最多等 5 秒。過了就取消還沒完成的查詢，兩段照回應的那一頁補。
- 一次背景工作最壞大約 46 秒，算法見 PR #220 說明的「最壞總時間」。

**目前狀態：** 正式環境 2026-12-15 21:40（台北）起是 `true`，開給所有人。會帶 `readVersion: 2`、照 `refreshAfterMs` 補查的 App（規格第 10 節的 PR-4，#217）也出了 build。要改回只開測試帳號時設 `test`：

```
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_FAST_READ_ENABLED=test --project-ref fcmwrmwdoqiqdnbisdpg
```

- `MOMENT_CIRCLE_FEED_CACHE`、`MOMENT_CIRCLE_FEED_PREFETCH` 用同樣的值。它們只決定新版回應裡 `features.feedCache`、`features.feedPrefetch` 的值，給之後 App 的短期快取與圖鑑預讀看（規格第 6 節、第 9 節第 3 步），伺服器自己不因為它們改變行為。
- 觀測：`practice_circle_timing` 多 `readVersion` 與（第一頁或單篇還在等內容時才有的）`refreshAfterMs`。只讀的 mode 記成 `feed_read`、`thread_read`。背景做完記一行 `practice_circle_background_timing`，帶 `readVersion: 2`，有她的補文（`herGen`：狀態碼與筆數）、生活圈貼文（`postGen`）與兩段補串（`threadGen`、`threadGen2`）。寫進了新貼文、重讀了第一頁時多 `ms.reread`（重讀的毫秒）與 `newTargets`（重讀的這一頁有幾串不在回應的那一頁：多半是這次寫進的新貼文，也可能是別的請求剛寫進的）。有 `ms.reread` 卻沒有 `newTargets`，是重讀讀不到、出錯或過了期限，兩段照回應的那一頁補。
- `practice_circle_background_unavailable`、`practice_circle_background_schedule_failed`：排不進背景，這一次沒有補（不會退回請求內同步做）；一直出現就先關掉開關。`practice_circle_background_step_failed`：背景某一步出錯（帶是哪一步），其他步照做。`practice_circle_reread_timeout`：重讀過了期限（帶 `deadlineMs`），取消了還沒完成的查詢，兩段照回應的那一頁補；一直出現就是資料庫的讀取變慢了；要停掉載入加速見第 6 節。
- 打開之後，確認她新補的貼文配圖照樣補上：配圖與清理現在是背景工作裡再排的背景工作，離線測試驗不到它們會不會跑完（logs 裡排了幾張看 `practice_moment_image_jobs`，畫好寫進去看 `practice_moment_image_committed`；或直接看她的新貼文有沒有圖）。

### 載入加速：平行讀取（載入優化 PR-9 合併之後才有）

開關是 `MOMENT_CIRCLE_PARALLEL_READ_ENABLED`（`docs/plans/2026-12-16-practice-circle-feed-first-page-speed-spec.md` 第 4.3 節的 S1）。值跟上面一樣：`test` 只開測試帳號，`true` 開給所有人，其他值（含沒設）都是關。它只管帶 `readVersion: 2` 的動態（正式開啟與 `practice_circle_feed_read`）在回應之前讀現成內容的那一段，所以 `MOMENT_CIRCLE_FAST_READ_ENABLED` 也要開著才有作用。

開著時，伺服器把不用等前一個結果的查詢一起送：留言串跟個人化（你的分支、互動話題）一起讀；串的狀態跟按讚一起讀。只有這一頁不會拿去排生成時（`practice_circle_feed_read`，或全域生成關著的正式開啟），生活圈貼文也跟抽卡紀錄、她的貼文、靜音名單一起撈。依序的資料庫往返：全域生成開著的正式開啟從 7 輪變 5 輪，純讀取從 7 輪變 4 輪，都要再加身分驗證那一輪。正式開啟之後，背景會照這一頁補串（會叫模型），所以生活圈貼文照依序讀的時間點撈，背景補的串才跟關著時一樣（#226 主審第 1 輪 P1）。

- 讀取途中沒有別的寫入時，回應跟關著時逐欄一樣。讀到一半剛好有寫入時（例如別的請求寫進留言、同一個帳號按讚），平行讀的某一段可能比依序讀早一點讀到：串還是 `pending`，或按讚晚一步才出現，下一次讀取就跟上。這部分的測試與可接受的新鮮度，開開關之前補（#227）。
- 讀不到、過了期限的結果與錯誤的先後一樣：抽卡紀錄、她的貼文或靜音名單讀不到時，照樣先回 `practice_circle_failed`。有先撈生活圈貼文的話，直接取消，不等它。
- 代價是多讀一點：留言串照排序前那最多 20 則讀，因為排序可能拿掉幾則有條件領域的貼文。有先撈生活圈貼文時，第一段讀不到、或用被靜音的話題篩選，這個查詢已經送出，再取消。
- 背景重讀、舊流程（沒帶版本）、串詳情、個人頁與活動頁都不看這個開關。

**目前狀態：** 還沒設，是關著的。開之前先做完 #227 列的項目：讀到一半有寫入時的新鮮度，以及多讀的那批留言串整批失敗時的重試。之後建議先量再開：

1. 先在關著時看 `practice_circle_timing` 的 `region` 與各段毫秒（規格第 3 節的第 0 步）。
2. 設成 `test`，用測試帳號開幾次動態，對照同一類請求（同樣是 `cold: true` 或 `false`）的 `totalMs`：

   ```
   npx.cmd --yes supabase secrets set MOMENT_CIRCLE_PARALLEL_READ_ENABLED=test --project-ref fcmwrmwdoqiqdnbisdpg
   ```

3. 沒有變慢、也沒有多出錯誤，再設成 `true`。

- 觀測：`practice_circle_timing` 每一行多 `region`，是 Edge 執行的區域，例如 `ap-northeast-1`。這一欄不看開關，部署之後就有；`SB_REGION` 沒設或格式不對就不記。走平行讀取的那一行多 `parallelRead: true`，這時 `ms.threads` 只有讀留言串，串的狀態另記 `ms.threadStates`。一起跑的段不能相加，整段看 `totalMs`。

---

## 4. 手機上看哪裡

- 先裝 `e05ee10` 之後出的 TestFlight 版本。
- 練習室 → 角色圖鑑 →「她們的動態」：上方有「追蹤中／為你推薦」兩個分頁和一張說明卡。
- 點貼文看整串留言；點頭像或名字進個人頁（路人的頁面會標「AI 模擬帳號」）；抽到的她的貼文有私訊按鈕。
- 按讚與留言的開關都沒開時只能看。按讚的開關打開後，貼文與留言多一個愛心（PR-8a）。留言的開關打開後，裝了含 PR-8b 的版本才看得到：
  - 串詳情底部有回覆框，輸入框的灰字寫「寫留言，只有你看得到」；超過 7 天或作者被靜音的貼文改成一行「這則貼文不能再留言了」。
  - 第一次按送出會先跳生活圈留言自己的同意框（DeepSeek、最多存 30 天）。已經同意過練習室的帳號也會跳；不同意就不送，字留在框裡。
  - 送出後那一則馬上出現在串裡，寫「送出中…」，再變成「已送出」；沒送出的寫原因：server 回錯誤（寫「連不上，沒送出」）、額度用完、留言暫時關閉可以重試，看不到了、作者被靜音、格式不對只能刪掉。沒網路（例如飛航模式）、等太久、連線中途斷掉或回應看不懂時寫「不確定有沒有送出」，也可以重試（同一個 id，不會重複）；按刪掉只刪手機上的，其實送到了的重整後照樣出現。今天剩 2 則以下時框上方寫還能留幾則，用完時整個框換成「今天的回覆次數用完了，明天 00:00 重置」。
  - 動態的說明卡換成完整的字，看過舊說明卡的人會再看到一次。
  - 舊版 App 沒有回覆框，只是不能留言。
- 留言的開關打開後，裝了含 PR-8c 的版本，動態右上角多一個鈴鐺：
  - 有人回你、按你讚之後，鈴鐺上有數字（超過 99 寫「99+」）。數字只在動態的第一頁重新讀（下拉重整、重新進來）時更新，停在動態上不會自己跳。
  - 點鈴鐺進活動頁：新的那幾筆前面有橘色的點；回到動態，鈴鐺的數字不見了。
  - 點一筆進那一串，捲到 AI 回你的那一則（按讚的捲到被按讚的你的那一則）。
  - 那一串已經看不到時寫「這一串已經看不到了」，不給重試。這是正常的：她的貼文過了 14 天、生活圈的貼文過了 30 天，活動頁照樣列著，但點不開（規格 8.5 末的已知限制）。
  - 舊版 App 沒有鈴鐺，只是看不到活動頁。
- 回報與靜音的開關（第 3 節）打開後，裝了含 PR-8d 的版本：
  - 貼文、留言與 AI 給你的回覆有「⋯」（你自己的回覆沒有），個人頁的卡片右上角也有。
  - 回報：先選一個原因，畫面下方跳「已收到回報，謝謝你」；選「頭像像真實人物」回報的是那個帳號。一天回報太多次寫「今天回報太多次了，明天再試」。
  - 靜音帳號，或「不想看」某個話題：先跳確認窗，按「靜音」之後那位的貼文與留言（或那個話題的貼文）馬上從畫面拿掉，跳「已靜音」。靜音抽到的她只管生活圈，私訊照常。
  - 被你靜音的帳號，個人頁的卡片上寫「已靜音：…」，有「取消靜音」（不用確認）；她的頁面私訊按鈕照樣在。作者被你靜音的貼文，串詳情底部寫「這則貼文不能再留言了」。
  - 動態右上角的「⋯」→「已靜音」：列出靜音的帳號與話題，每一列有「取消靜音」。這一頁要 PR-7f 的伺服器（#163）；只有 PR-7d 的伺服器時寫「生活圈暫時休息中」。
  - 取消靜音之後，這次靜音時拿掉的馬上回來；更早就被伺服器拿掉的，要下拉重整或重新進來才出現。
  - 舊版 App 沒有「⋯」，只是不能回報與靜音。
- 私訊引用的開關（第 3 節）打開後，裝了含 PR-9c 的版本（規格 14.4 末）：
  - 從動態或串詳情裡她的貼文按 ✈︎：沒跟她聊過時先看資料卡，多一段「你在動態看到她的貼文」；免費帳號另寫「會用掉 1 場（今天還剩 N 場）」。還沒同意過練習室資料使用的帳號，按「開始和她聊」時先跳同意。
  - 進對話框後，輸入框上方有引用列（她的名字、幾天前、內文一行、有圖放小圖）：點列看整則，✕ 取消。送出後那則上方有「你回覆了她的貼文」的卡，她的回覆接得上那則貼文；之後每一則她都記得你回過。
  - 從貼文進來、沒送就回上一頁，再從圖鑑或「最近練習」進同一場：沒有引用列（沒送就丟）。又按了她另一則的 ✈︎：引用列換成新的那則。
  - 跟她還有沒聊完的一場：直接接回那場，引用列掛在下一則。那場已聊滿 20 回合或被她封鎖：先跳小視窗，選「開新的一場回這則」或「先看上一場的拆解」。
  - 上一場已經看過拆解：付費帳號接著上一段（她記得）；免費帳號開新的一段，資料卡寫「這是新的一段練習，她不記得上次」（Eric 2026-12-09 定案：免費續玩閘先不放寬，規格 14.4 末）。
  - 免費試玩用完（總數或今天）時按 ✈︎：不進聊天，跳用完的說明；「查看方案」進付費頁，「知道了」留在原地。
  - Game 模式（SR 的她）：從貼文進來時，切到 Game、按開始都不跳教學卡，第一則送出、她回了才跳。
  - 個人頁裡她的貼文按 ✈︎ 要先進過動態或串詳情，App 才知道引用開著；頁首的「私訊她」不帶貼文。
  - 從貼文接回、還沒送出，開聊天頁右上角的「最近練習」點回同一場：引用列收掉，下一則不帶（算一般進來，#173 主審第 1 輪）。
  - 同一場依序回過 A、B 兩則，再點 A 的 ✈︎：不出第二張 A 的卡，她接的是 A。
  - 付費帳號，上一場最後被她封鎖、已經看過拆解，再按她貼文的 ✈︎：開新的一場（資料卡寫她不記得上次），不會卡在沒有輸入框的畫面。
  - 掛著貼文 A 按提示、還在轉圈時返回，改從貼文 B 接回同一場：轉圈停掉，A 的提示不會出現在 B 的畫面。再按提示，提示鈕上的剩幾顆只少 1 顆：A 那一發已經送出去的，很快出來、不另扣，內容是照 A 產生的（伺服器重播）；還沒送出去的，照 B 重新產生。之後切到別場、再從 B 接回這一場：不會自己冒出沒顯示過的提示（#173 主審第 2 輪）。
  - 從圖鑑進動態、回過貼文 A，按提示後馬上退回動態（圖鑑還在底下），等提示該出來的時間過了，再從她的貼文 B 接回同一場：不會冒出 A 的提示。再按提示，跟上一條一樣，提示鈕上的剩幾顆只少 1 顆（#173 主審第 3 輪）。提示剛好在退回的動畫那一下出來也一樣（#173 主審第 4 輪；這個時機只有幾百毫秒，手動不一定抓得到，自動測試有涵蓋）。
  - 今天的 3 場用完、過了早上 8 點才按 ✈︎：照常進去（已經恢復了）；總數用完的照樣跳說明。用完的說明開著時升級（或恢復購買）：說明自己收起來。
  - 重開 App 之後，同一場不再帶引用、引用卡不見：引用只記在 App 開著的時候，這是設計如此。
  - 開關關著時，✈︎ 跟以前一樣直接進聊天、不帶貼文。舊版 App 也一樣。
  - 從上一版 App 更新上來，接回更新前沒聊完的那一場（開關開著關著都一樣）：同一回合連按三次提示、每次都等它出來，第三次出來的不會是第一次那份（#173 主審第 3 輪）。
  - 開關從開著改成關著之後，下拉重整動態（或翻到下一頁、打開一串）再回到帶過引用的那一場：引用卡與引用列不見，之後送出、提示、拆解都不帶（#173 主審第 1 輪）。還沒重整、App 不知道關了的那段時間照舊帶，伺服器那邊旗標關著不會用它。
- 新畫面只看最近 7 天，原本的動態是 14 天：比較舊的貼文在新畫面看不到，不是資料被刪。
- App 問到「生活圈沒開」之後會記住 10 分鐘（14.5），而且只在進動態頁的那一刻看這個記憶：
  - **打開開關後**：這支手機如果最近 10 分鐘內問過、得到「沒開」，要等 10 分鐘過了、離開再進動態頁，或把 App 完全關掉重開，才會重新問、看到新畫面。停在舊畫面上不會自己換成新版。
  - **關掉開關後**：已經打開的新畫面不會自己收起來。下一次跟伺服器要資料、得到「沒開」時，動態頁會退回原本的「她們的動態」；串詳情與個人頁會顯示「生活圈暫時休息中」。

---

## 5. 觀測

- 生活圈當天已記錄的估算花費：看 Supabase 的 `practice_circle_daily_cost` 表，`cost_date`（台北日）那一列的 `spent_usd`。這只算生活圈新增的生成與審稿，而且是估算；實際扣款看 DeepSeek 主控台。
- 在 `practice-chat` 的 Edge Function logs 搜 `practice_circle_`：
  - `practice_circle_cost_read_failed`、`practice_circle_cost_write_failed`：花費帳本讀寫失敗。照規格會照常生成（fail-open），這段時間的花費可能少記。
  - `practice_circle_cost_usage_missing`：DeepSeek 沒回傳用量，這次改記保守估值。
  - AI 回覆的生成打開之後（`MOMENT_CIRCLE_REPLY_GEN_ENABLED`）：`practice_circle_reply_gen` 每次生成一筆。`outcome` 是 `invalid_draft` 的看 `reject`（草稿沒過的原因代碼）與 `rejectCategories`（詞表類別，例如 `brand`）；某一種原因超過生成次數的 5%，就是 prompt 或守門要調（規格 12.4、修訂五十一）。`outcome` 是 `committed`、`action` 是 `ignore` 的是模型選擇不回，不是失敗。
  - 回報與靜音打開之後（第 3 節）：
    - `practice_circle_report`：每一則回報的結果、對象種類與原因，不記帳號與對象；看不到（`target_not_found`）、太快（`rate_limited`）、讀不到（`error`）也記。
    - `practice_circle_report_invalid`：回報或靜音的請求格式不對，只有事件名。一直出現代表 App 送錯格式。
    - `practice_circle_mute_unavailable`、`practice_circle_mute_timeout`：讀不到靜音名單，那一次動態、串、個人頁、送出留言或「已靜音」頁回了錯誤（送出的留言沒有寫進去）。一直出現就是 M2 有狀況，見第 6 節。
    - `practice_circle_mute_list_drawn_unavailable`：「已靜音」頁讀抽到的紀錄（名單裡有她時才讀）讀不到，那一次回了錯誤。一直出現就看 `practice_profile_draw_events` 讀不讀得到（她的個人頁也會一起壞）。
  - 留言的開關（`MOMENT_CIRCLE_REPLIES_ENABLED`）打開之後，PR-7e 的活動頁與個人化（規格 8.5 末）。開著時動態、串詳情與個人頁每次多讀幾次 M2：這一頁每一串你的分支、近 14 天的互動與最多 10 則貼文的話題、活動頁的未讀數與今天送了幾則、方案。
    - `practice_circle_branch_counts_*`、`practice_circle_interactions_*`、`practice_circle_topic_lookups_*`、`practice_circle_tier_*`、`practice_circle_user_state_*`、`practice_circle_activity_state_*`、`practice_circle_activity_targets_*`（結尾是 `_unavailable` 或 `_timeout`）：個人化的讀取讀不到或過了 1.5 秒，那一頁照樣回，只是少了分支筆數、「為你推薦」的加權、鈴鐺的未讀數、串詳情的額度，或活動頁的「回你的哪一則」；活動頁的已讀時刻讀不到時，那一次全部當已讀顯示、不標已讀，下次打開再標。偶爾出現沒關係；一直出現代表 M2 變慢了，動態與活動頁最壞每次多等約 3 秒（規格 8.5 末的「讀取的期限」）。
    - `practice_circle_activity_unavailable`：活動頁讀不到清單，回了錯誤讓 App 重試。
    - `practice_circle_activity_seen_failed`：活動頁標已讀沒寫進去，鈴鐺的未讀數不會歸零，下次打開再標。
    - `practice_circle_report_failed`、`practice_circle_mute_failed`：回報或靜音寫不進去，App 會顯示沒成功。
    - `practice_circle_report_rate_unavailable`：回報與靜音的限流計數讀寫失敗，這段時間照常放行。

### 自動刪除（M3）的檢查

M3 用 pg_cron 每小時第 53 分跑一次 `purge_practice_circle_expired()`（規格 5.4）。整支在同一筆交易裡：任何一句逾時或死結，這一次就整份退回、什麼都沒刪，下一小時再刪同一批。排程一直失敗的那段時間，留言與按讚會留超過 12.1 說的 30 天。

- **誰看、多久看一次**：Eric 或 Eric 授權的 agent（#147 主審第 1 輪說好由 Eric 這邊固定看）。建議每週一看一次；剛套用的第一週每天看；套用 migration 或改排程之後，當天再看一次。
- **什麼時候才真的有東西刪**：路人貼文從 2026-12-02 開始生成，最早一批約在 2027-01-01 才滿 30 天；留言與按讚要等按讚、留言的開關打開後約 30 天。在那之前第 3 項一定是 0，只能證明排程有在跑；第一次真的刪資料的那幾天，改成每天看。
- **看三件事**（都是唯讀查詢，在 Supabase 的 SQL Editor 跑）：
  1. 排程還在，而且開著。正常是一列：`53 * * * *`、`postgres`、`active` 是 `true`，`command` 是 `SELECT * FROM public.purge_practice_circle_expired();`，`database` 是 `postgres`。

     ```sql
     SELECT jobid, schedule, command, database, username, active
     FROM cron.job
     WHERE jobname = 'purge-practice-circle-expired';
     ```

  2. 最近一週都有跑、而且都成功。正常只有一列 `succeeded`，次數約 168（每小時一次），最新一次在一個多小時內。出現 `failed` 時，用第二段查詢看最近幾次的 `return_message`。

     ```sql
     SELECT d.status, count(*) AS runs, max(d.start_time) AS last_run
     FROM cron.job_run_details AS d
     JOIN cron.job AS j ON j.jobid = d.jobid
     WHERE j.jobname = 'purge-practice-circle-expired'
       AND d.start_time > now() - INTERVAL '7 days'
     GROUP BY d.status;

     SELECT d.status, d.start_time, d.end_time, d.return_message
     FROM cron.job_run_details AS d
     JOIN cron.job AS j ON j.jobid = d.jobid
     WHERE j.jobname = 'purge-practice-circle-expired'
     ORDER BY d.start_time DESC
     LIMIT 24;
     ```

  3. 沒有留過頭的資料。正常四個都是 0；界線多算了兩小時（貼文多算一天），排程晚幾分鐘不會誤報。

     ```sql
     SELECT
       (SELECT count(*) FROM public.practice_circle_replies
         WHERE created_at < now() - INTERVAL '30 days 2 hours') AS replies,
       (SELECT count(*) FROM public.practice_circle_likes
         WHERE created_at < now() - INTERVAL '30 days 2 hours') AS likes,
       (SELECT count(*) FROM public.practice_circle_reports
         WHERE created_at < now() - INTERVAL '180 days 2 hours') AS reports,
       (SELECT count(*) FROM public.practice_circle_posts
         WHERE post_date < (now() AT TIME ZONE 'Asia/Taipei')::DATE - 31
           AND post_type_id NOT LIKE 'V%') AS posts;
     ```

- **發現失敗或留過頭時**：
  - 當天在 SQL Editor 手動跑一次：`SELECT * FROM public.purge_practice_circle_expired();`，會回這次各刪了幾列。避開每小時的第 50 到 59 分（排程第 53 分會跑），免得兩次搶同一批。這支函式只開放 `service_role` 執行，SQL Editor 預設的 `postgres` 能跑，是因為它是函式的擁有者（排程也是用 `postgres` 跑）。
  - 手動跑也失敗時看錯誤訊息。逾時或死結會整份退回，可以換個時間再跑；正式環境的 `statement_timeout` 是 120 秒，包含等鎖的時間。一直逾時代表一次要刪的量太大，請告訴 Bruce 改成分批刪（M3 現在不分批）。
  - 排程開著、卻好幾個小時都沒有新的執行紀錄：可能是 pg_cron 本身停了。用第 2 項的查詢把 `jobname` 換成 `cleanup-expired-analysis-stream-runs`（每小時第 17 分跑）比對；它也停了的話，問題不在 M3，要找 Supabase（看專案狀態或聯絡支援）。手動跑只能補一次。
  - 排程被關掉（`active` 是 `false`）：先問一下是不是有人故意暫停的，確認不是才打開：`SELECT cron.alter_job(jobid, active := true) FROM cron.job WHERE jobname = 'purge-practice-circle-expired';`
  - 排程不見了：一樣先確認不是故意拿掉的，再用跟既有排程同一個角色（`postgres`）重新排：`SELECT cron.schedule('purge-practice-circle-expired', '53 * * * *', 'SELECT * FROM public.purge_practice_circle_expired();');`。換了角色會看不到原本那一個，可能排出兩個（規格 5.4）。
- **要暫停自動刪除時**（例如要回復 M3）：先關掉排程：`SELECT cron.alter_job(jobid, active := false) FROM cron.job WHERE jobname = 'purge-practice-circle-expired';`，再確認沒有正在跑的那一次（下面這句查不到東西才算），之後才動函式。已經刪掉的資料回不來。

  ```sql
  SELECT pid, state, query_start, left(query, 80) AS query
  FROM pg_stat_activity
  WHERE query ILIKE '%purge_practice_circle_expired%'
    AND pid <> pg_backend_pid();
  ```

- 函式回傳的列數不會進 `cron.job_run_details`；有刪到東西時，另外用 `RAISE LOG` 寫進 Postgres 的 log（搜 `purge_practice_circle_expired`）。

### 每週看回報（回報與靜音打開之後）

規格 12.2：回報每週人工看一次。回報表只存帳號、對象的鍵、原因與時間，不存原文（規格 5.3、5.4），內容要照鍵另外查。

- **看什麼**（唯讀，在 SQL Editor 跑）：最近 7 天每個對象因為什麼原因被回報、幾個人。同一個人對同一個對象、同一個原因只記一次，所以 `reports` 就是人數。

  ```sql
  SELECT target_key, reason, count(*) AS reports, min(created_at) AS first_at
  FROM public.practice_circle_reports
  WHERE created_at > now() - INTERVAL '7 days'
  GROUP BY target_key, reason
  ORDER BY reports DESC, first_at
  LIMIT 50;
  ```

- **鍵怎麼看**（規格 5.1）：`c:pb_002:2026-11-27:1` 是路人 pb_002 那天的第 2 則貼文（slot 從 0 算）；後面接 `#w0.3` 是那一串第一波的第 3 則留言；`g:practice_girl_…` 開頭的是她的貼文；`u:…` 是 AI 給那位使用者的回覆（`practice_circle_replies` 的 id）；只有帳號 id（例如 `pb_002`）是回報帳號本身，通常是頭像像真實人物。
- **現在有的處理手段**：
  - 頭像像真實人物：照規格 12.1A 換圖。
  - 爆文與它底下的留言：用 `CIRCLE_VIRAL_DISABLED` 下架那一則（第 3 節的選填），整串一起看不到。爆文與它的留言串不會被自動刪（規格 5.4），只能這樣下架。
  - 某個有條件題材一直被回報：從 `MOMENT_CIRCLE_CONDITIONAL_DOMAINS` 拿掉那個領域。
  - 她的貼文（`g:` 開頭）：沿用原本的「她們的動態」，生活圈裡看得到 14 天；不歸生活圈的自動刪除管（M3 不碰），目前也沒有下架單則的開關。
  - 其他單則路人貼文、留言或 AI 回覆：目前沒有下架單則的開關，照保留期在 30 天內刪。
  - 要提早拿掉單則內容時告訴 Bruce。同一種問題一直出現，代表 prompt 或守門要調（規格 12.4）。

---

## 6. 關閉

| 想要 | 做法 | 結果 |
| --- | --- | --- |
| 停止生活圈新增的生成 | `npx.cmd --yes supabase secrets unset MOMENT_CIRCLE_GEN_ENABLED --project-ref fcmwrmwdoqiqdnbisdpg`（或設成 `false`） | 之後的請求不再啟動生活圈新增的生成，已經有的內容照樣看得到 |
| 整個收起來 | 先 `unset MOMENT_CIRCLE_GEN_ENABLED`，再 `unset MOMENT_CIRCLE_ENABLED`（指令同上，換變數名稱；或都設成 `false`） | 動態頁退回原本的「她們的動態」，串詳情與個人頁顯示「生活圈暫時休息中」（時機見第 4 節） |
| 停止回報與靜音 | `unset MOMENT_CIRCLE_REPORTS_ENABLED`（指令同上，換變數名稱；或設成 `false`） | 不再收回報、不再讀靜音名單：使用者靜音過的帳號與話題會重新出現在動態與串裡，App 的回報與靜音收起來（App 看 `features.reports`）。已經存的回報與名單不刪（回報留 180 天，名單留到刪帳號），再打開時名單照舊有效。例外：活動頁與鈴鐺的未讀數在 M2 裡就排掉名單上的帳號，關掉後照樣不顯示它們給你的回應（規格 8.5 末的 PR-7e 定案） |
| 停止私訊引用 | `unset MOMENT_CIRCLE_DM_QUOTE_ENABLED`（指令同上，換變數名稱；或設成 `false`） | 之後新產生的聊天、教練提示與拆解卡都不再看引用，跟沒有這個功能時逐位元組一樣；動態與串詳情回應的 `features.dmQuote` 變回 `false`，App（9c）下一次讀到就不帶引用，已經帶過引用的那一場也拿掉（#173 主審第 1 輪）。關掉之前已經存好的提示與拆解卡，用同一個 requestId 重播時還是原本帶貼文的結果（#168 主審第 1 輪） |
| 停止足跡記憶 | `unset MOMENT_CIRCLE_FOOTPRINT_MEMORY_ENABLED`（指令同上，換變數名稱；或設成 `false`） | 聊天不再讀足跡，prompt 與守門跟沒有這個功能時逐位元組一樣；App 照樣送 `circleFootprintConsent`，伺服器不理它 |
| 停止載入加速 | `unset MOMENT_CIRCLE_FAST_READ_ENABLED`（指令同上，換變數名稱；或設成 `false`） | 帶 `readVersion: 2` 的動態與串詳情回到原本的做法（請求內補位與補生成，回應跟沒有這個功能時一樣，沒有 `readVersion`）；兩個只讀的 mode 回 400 `invalid_mode`，不會改走會生成的流程（規格第 9 節第 2 步） |
| 停止平行讀取 | `unset MOMENT_CIRCLE_PARALLEL_READ_ENABLED`（指令同上，換變數名稱；或設成 `false`） | 新版讀取的動態改回依序讀，查詢一輪讀完再送下一輪；同一份資料時回應一樣 |

- 兩種做法都**不會取消已經開始的工作**：正在跑的請求與背景生成仍可能做完並計費。也都不管她們原有的動態、配圖與聊天。
- 生效時間沒有核實（第 2 節）。改完到 logs 與帳本確認不再有新的生活圈生成。
- 只關留言的開關（`MOMENT_CIRCLE_REPLIES_ENABLED`，目前還關著）時，App 動態上的鈴鐺要等動態重新讀第一頁（下拉重整、重新進來）才收起來；在那之前點進活動頁，會看到「生活圈暫時休息中」，其實生活圈還開著（規格 8.5 末的 PR-8c 定案）。
- 停止回報與靜音時，App 的「⋯」與右上角的「已靜音」要等下一次讀取（下拉重整、重新進來）才收起來；在那之前按回報或靜音，會跳「生活圈暫時休息中」。App 讀到關著之後，使用者靜音過的帳號與話題（包括這次在 App 裡靜音的）都會在動態、串與個人頁重新出現，同伺服器；活動頁與鈴鐺照樣不列、不算它們，因為伺服器照樣排掉（上表那一列的「例外」）。見規格 8.5 末的 PR-8d 定案。
- **整個收起來時，兩個都要關。** 只關 `MOMENT_CIRCLE_ENABLED`、生成的開關留著，下次照第 1 步打開畫面就會直接恢復生成。要從「只看畫面」重新開始，兩個都關，或重開前先用 `secrets list` 確認 `MOMENT_CIRCLE_GEN_ENABLED` 不在。
