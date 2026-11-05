# 加購則數實作規格 v2.2：付費方案用完月額度後單買則數（2026-11-05）

> **狀態**：提案 v2.2，尚未實作。依三輪實作前審查修訂（附錄 B、C、D）。第三輪結論：**隔離原型與測試設計放行；正式付款、扣費與資料庫 migration 仍未放行**（§16）。Eric 確認 §1（含新增的 D14）與 v2.2 的五項修訂後凍結規格，交工程在隔離環境實作。商店與 RevenueCat 設定、正式資料庫 migration、Edge 部署與每次推送都要另外核准。
> **基準**：`036bf88`（origin/main）。文中的程式位置都以這個 commit 為準。
> **範圍**：Starter、Essential 用完本月額度後，用 App 內購買（消耗型商品）加購則數；加購錢包的發放、扣用、退款、退款撤銷、刪帳、對帳、顯示與文案。
> **不動**：三個方案的月費、月／日額度、各功能扣幾則（含練習提示每次 1 則）、Free 的權益、加抽翻牌規則（ADR #60）、長文確認的既有免扣例外（§6.3）。
> **風險等級**：R3（付款、扣費 RPC、資料庫 migration、Edge 回應格式、App 內購買、刪帳）。照 `docs/shared-agent-rules.md`：反證式預審＋由沒寫這批程式的模型家族主審；正式 migration 要 Eric 逐檔核准。
> **撰寫**：Claude（Anthropic）。

### v2.1 → v2.2 修了什麼

| v2.1 的問題（第三輪審查指出，已核實） | v2.2 |
|---|---|
| 退款公式：比例變小時先拿「沒收回」去抵，會少補；之後有錢會再追扣舊的沒收回；比例不明時重複通知會凍結到別包；查不到 Apple 時改用事件時間，可能被舊事件倒退 | 改成「目標存量」算法：只在已確認的目標增加時收回；比例變小或撤銷時補回已拿回超過目標的部分，不扣沒收回的；沒收回只記錄、不追扣之後的購買；凍結以每單目標存量計；查不到權威狀態就保留上次已驗證的結果（R1、R2、§5.4，12 個手算例都用參考模型驗算過） |
| 收據認得出同一個 run，認不出同一次按鈕：第一次串流沒收到 run id 就重送會重扣；帳本過期後同一 ID 會重新扣；舊練習提示沒有 request id 也會扣；長文重送會重新生成 | App 在第一次送出前產生操作 ID；伺服器用「帳號＋功能＋操作 ID」綁定；「已扣過」的最小憑據保留 30 天，過期回「操作已過期」（D14）；沒有操作 ID 的請求三層都不准花加購；長文已交付就重播原結果（§5.2、§5.3、§6.3、§6.5） |
| 舊 Edge 的結算本來就帶上限，不能用「上限非空」分辨新版 | 新契約走新版本的 RPC；舊簽名維持只扣本月；驗收分別打兩參數與已帶上限的舊呼叫（§5.3、§10） |
| 刪帳：「讀到沒刪除 → 刪帳標記 → 抄墓碑 → 付款才提交」的交錯會漏單；登入帳號刪了但沒寫完成時沒人續跑 | 刪帳、購買授權、兌付、結算、扣費、取消刪除共用每帳號鎖；墓碑刪除完成才生效、取消就作廢；伺服器排程續跑（X1、§5.5） |
| 測試身分的真錢交易進了會被整包作廢的測試錢包 | 真錢交易進受保護的待交付佇列；還有真款沒處理就不能退役（W1、§6.7） |
| 資料表：流水沒有錢包欄位、沒有 intent 表、商品對映需要額外權限、快照時間不等於版本 | 流水加 `user_id`；新增 intent 表與配對規則、部署時建好的商品對映表、操作憑據表；錢包加整數版本 `wallet_version`（§5.1、§6.2、§6.4） |

前兩輪的修改見附錄 B、C。

---

## 0. 摘要

| | Free | Starter（NT$590／300 則） | Essential（NT$1,290／800 則） |
|---|---|---|---|
| 能不能買 | 不能 | 能 | 能 |
| 50 則（D1a） | — | NT$120（每則 2.40） | NT$90（每則 1.80） |
| 150 則（D1a） | — | NT$330（每則 2.20） | NT$250（每則 1.67） |
| 300 則（D1a） | — | 不提供 | NT$490（每則 1.63） |
| 本月額度不夠、今天的額度夠 | 升級（現狀） | 升級 Essential（推薦）＋加購 | 加購 |

- **價格兩案**：D1a 是已加入 Apple 小型企業計畫時的價格；沒加入時用 D1b（Starter 150 則 NT$360；Essential 每則拉到約 1.97），見 §3.5。
- **加購的則不過期**。先扣本月額度，不夠的部分扣加購，可以合扣。**每日上限照舊**，加購的則也算在內。
- **加購入口只在「買了這次就做得成」時出現**：今天的額度夠、功能有權限、這個功能可以用加購，而且本月加上加購還是不夠。
- **加抽翻牌不能用加購**；只有帶穩定操作 ID 的付費路徑能花加購。
- **退款依權威狀態收斂**：只在已確認的退款目標增加時收回，沒收回的只記錄、不追扣之後的購買；沒兌付的訂單不動錢包。
- **同一次操作只扣一次**：新版 App 在第一次送出前產生操作 ID；沒有操作 ID 的請求不能花加購。
- **沙盒購買只對專用測試身分入帳**；販售開關分 off／testers／on 三段。
- 分兩刀上線：第一刀伺服器與資料庫（開關 off）；第二刀 App（先 testers，送審通過後才 on）。

---

## 1. 拍板順序與決策（Gate：請 Eric 確認）

### 1.1 第一批：錢包環境、退款、刪帳

| # | 決定（建議） | 理由 |
|---|---|---|
| W1 | **專用測試身分**：只有為了測試或送審而建立、公司持有、永不給真實客戶使用的帳號，才列入測試身分。沙盒（TestFlight、App Review）購買只對這些帳號入帳；不在名單的帳號用沙盒購買只記錄、不入帳，App 提示「測試環境的購買不會入帳」。不把真實客戶暫時加進名單；測試身分退役時，錢包作廢並停用。測試身分在正式環境用真錢購買：不進測試錢包，進受保護的真款待交付佇列，由負責人完成可查證的交付或協助退款；還有真款沒處理時不能退役 | 一人只有一個錢包，名單上的帳號在測試版拿到的額度，在正式版也看得到。伺服器目前沒辦法可靠分辨每次扣用來自哪個 build，所以把整個帳號定成「測試用」，它的錢包就全是測試額度 |
| R1 | **退款從帳戶的加購總餘額扣回**（不分哪一包），但每筆最多扣到「那筆訂單實際兌付的則數」，扣到 0 為止、餘額不變負，扣不到的記為沒收回，**只記錄、不追扣之後的購買**；條款寫明並提供客服申訴管道。替代案：只追回那一包沒用掉的部分（要追蹤每包的消耗）；或日後追扣（要另訂觸發時間、扣款順序與客服說明，不能讓對帳的執行時機決定誰被扣） | 虛擬幣的常見做法、實作單純 |
| R2 | **按權威比例收斂**（算法見 §5.4）：目標收回 T＝無條件捨去（兌付則數 × `revocationPercentage` ÷ 100000），比例用 Apple 的千分之一百分點（40% ＝ 40000）。只有已確認的目標增加時才新增收回；比例變小或撤銷時補回已拿回超過目標的部分；同一比例重送不動錢包。查不到權威狀態就保留上次已驗證的結果、事件進待查，不用事件時間判斷先後。比例不明時，已兌付的訂單只凍結這筆、以目標存量計（重複通知不會多凍）；還沒兌付的先不兌付 | Apple 支援消耗型商品按比例退款（`REFUND_PRORATED`）；同一件事可能經 webhook、補帳各來一次，撤銷也可能比退款先到 |
| R3 | **退款撤銷**：權威比例回到 0，就把先少發與已收回的則數都補回；沒收回的只清掉紀錄，不變成多送的額度（例：花了 40、全退時只收回 10，撤銷只補 10） | Apple 規定撤銷後要恢復之前收回的內容 |
| R4 | **人工停賣**：帳號有停賣欄位；停賣的帳號看不到、也不能開始購買，已有的合格餘額照用 | 需要真的欄位與查核入口 |
| X1 | **刪帳**：先標「刪除中」，停止新的購買；刪除中與刪除後才到的付款不進錢包，存到不會被 cascade 的待查區，客服可以查；開始刪資料之後不能取消、只能繼續完成，帳號在這段期間顯示「刪除中」；刪帳、購買授權、兌付、結算、扣費、取消刪除共用每帳號鎖，墓碑只在刪除完成時生效，中斷時由伺服器續跑；確認頁顯示目前加購餘額與「刪除後無法在 VibeSync 使用剩餘額度；待入帳的交易或退款可以聯絡客服」 | 現行刪帳先刪 `subscriptions`、`users`，最後才刪登入帳號（`delete-account/index.ts`），中途失敗會「帳號還在、額度不對」 |

### 1.2 第二批：交易身分與對帳

| # | 決定（建議） |
|---|---|
| T1 | 交易鍵＝環境＋商店＋商店交易 ID（字串）；另存事件 ID。App 回報的交易 ID 只拿來定位，入帳前一律由伺服器查核；空字串不算交易 ID |
| T2 | 歸屬：付款前伺服器簽發 intent（帳號、精確商品、來源、狀態、有效期，§5.1）。商店交易鍵才是每筆付款的唯一識別：RevenueCat 交易上的原始購買者、環境、App、商品、數量都驗過、屬於這個帳號就兌付，有沒有 intent 都一樣（intent 是入口控制，不是兌付條件）；intent 指向別的帳號或商品、或歸屬有疑義就進待查，不依「最後登入的人」兌付。同帳號同 SKU 有多筆時不依先後猜配對，各自用交易鍵處理一次；後來的查詢不能改掉已驗證訂單的擁有人或清掉已發的額度 |
| T3 | 漏單發現來源二選一（實作前查文件決定）：Apple App Store Server API 的通知歷史（`ONE_TIME_CHARGE`、退款、撤銷），或 RevenueCat 定期交易匯出。每日批次處理，只承諾「下一個批次會處理」；待處理佇列每小時重試，超過上限交人工 |
| T4 | 退款的權威狀態用 Apple 的 Get Transaction Info（驗簽章與環境）。查不到就進待查，不從金額差推算比例 |

### 1.3 第三批：產品規則

| # | 決定（建議） | 理由 |
|---|---|---|
| D2 | 只有當下有效的 Starter／Essential、沒被停賣、不在刪除中的帳號看得到、開始得了購買。付款前伺服器重驗：登入帳號、方案、商品屬於這個方案（Starter 不能用舊畫面買 Essential 的包）、販售開關、測試身分、入口條件（D9）。已經付款的交易一律依查核結果兌付；D2 是官方入口的限制，擋不住所有過期或外部入口 | 收了錢一定要給 |
| D3 | 先扣本月額度，不夠的部分扣加購；可以合扣 | 月額度會歸零、加購不會 |
| D4 | 每日上限照舊（Free 15、Starter 50、Essential 120），加購的則也算在內 | 成本保險絲；也保留 Starter 升級的理由 |
| D5 | 加抽翻牌只扣本月額度，不能用加購，也不顯示加購入口 | 用真錢買的則去抽，等於付費轉蛋 |
| D6 | 加購的則不過期；跨月、換方案都保留；訂閱到期變 Free 後還能用在 Free 有的功能（Free 的功能限制與每日 15 則照舊），只是不能再買 | App Store 審核準則 3.1.1 |
| D9 | 入口：各功能的額度不足畫面，以及設定頁。設定頁只在本月額度用完、今天的額度還有時才顯示購買。Starter 升級在前、加購在後；Essential 只有加購 | 跟「用完月額度後才買」一致 |
| D11 | 販售開關 `MESSAGE_TOPUP_SALES`：off（都不賣）／testers（只賣測試身分）／on（賣給所有付費方案）。只管「顯示與開始付款」，不管兌付 | 送審時只開給示範帳號；出事時不用出 build 就能停賣 |
| D12 | 單位沿用「則」，文案寫「則額度」。ADR #19 讓分析預覽沿用「則」、否決「枚／Token」，沒有禁止全產品用「點」；這次選擇沿用「則」，不是已經決議的限制 | 跟現有畫面一致 |
| D13 | 練習室的計費照舊，文案寫清楚：每輪扣 1 則額度（最多 20 則角色回覆）；需付額度的提示每次另扣 1 則 | v2 漏了提示另扣 |
| D14 | 延遲重試：結果內容照各帳本現有期限清理，但「這個操作已扣過」的最小憑據（帳號、功能、操作 ID 的雜湊、扣費時間）保留 30 天；同一操作 ID 在結果過期後再送，回「操作已過期」，不重新執行、不再扣。使用者主動的新操作用新 ID。這會改掉 ADR #22「逾期視為新請求」對新版 App 的做法，要 Eric 確認 | 避免延遲重送讓同一次操作扣兩次 |

### 1.4 第四批：價格（等 §1.5 確認後才定）

| # | 決定 |
|---|---|
| D1a | 已加入小型企業計畫：Starter 50 則 NT$120、150 則 NT$330；Essential 50 則 NT$90、150 則 NT$250、300 則 NT$490 |
| D1b | 沒加入，而且要求加購每則實收不低於續訂滿一年的訂閱：Starter 50 則 NT$120、150 則 NT$360；Essential 50 則 ≥ NT$99、150 則 ≥ NT$295、300 則 ≥ NT$590（取不低於門檻的可售價格點）。這是「實收打平」，Essential 300 則包只比訂閱多 NT$0.0022／則，AI 成本要另外看 |
| D1c | 沒加入，但接受比訂閱低的毛利：沿用 D1a；要接受 §3.5 壓力測試下可能虧損 |

### 1.5 拍板前要確認的事實

1. 有沒有加入 App Store 小型企業計畫（消耗型商品 15% 或 30%；沒加入時訂閱第 1 年 30%、滿一年 15%）。
2. 台灣可售價格點（NT$90／99／120／250／295／330／360／490／590）與兩個季繳實價。
3. RevenueCat 的實際方案與月追蹤營收（1% 只在超過門檻後才收）。
4. RevenueCat 偵測消耗型商品退款的設定：App Store 伺服器通知有沒有轉給 RevenueCat、In-App Purchase Key（`docs/integrations/revenuecat.md` 記 `SF836SBCKL` 已上傳）。
5. RevenueCat v2 購買查詢：`GET /projects/{project_id}/purchases?store_purchase_identifier=…`（最小權限 `customer_information:purchases:read`）。購買物件同時有 `customer_id` 與 `original_customer_id`，要確認哪一個代表原始購買者；`product_id` 是 RevenueCat 的內部 ID，部署時建好並驗證五個 SKU 的對照表（§5.1 `topup_product_map`），執行時只讀購買；若執行時要查商品，金鑰另需 `project_configuration:products:read`。Apple 的 `appAccountToken` 若存在且驗過簽章，可以輔助核對歸屬，但它在延後核准流程的實際值要用沙盒確認。
6. 延後核准（Ask to Buy）、核准前切換帳號時，RevenueCat 把交易算給誰（A 啟動、切到 B、核准、再登入 A，要有真機或商店測試紀錄）。
7. Apple 的 `ONE_TIME_CHARGE` 通知 2025-05-27 起在正式環境可用（Apple 更新紀錄，已查證）。通知歷史只涵蓋 Apple 嘗試送往 V2 端點的通知、每頁最多 20 筆；審查指出正式環境可回溯 180 天、沙盒 30 天（實作前查文件確認）。App Store Server API 金鑰（Get Transaction Info、通知歷史都要用）要存進 Supabase secrets。

第 4–7 點有一部分這個 session 查不到（`www.revenuecat.com` 不在網路白名單內），實作前要查文件確認。

---

## 2. 現況（以程式為準）

### 2.1 額度、扣費與讀取

| 項目 | 程式位置 | 現值 |
|---|---|---|
| 月／日額度 | `_shared/quota.ts`、`analyze-chat/analyze_chat_handler.ts`、`sync-subscription/index.ts`（三份由 `tier_limits_parity_test.ts` 鎖住） | Free 30／15、Starter 300／50、Essential 800／120 |
| 扣費 | `increment_usage`（`20260702120000_increment_usage_atomic_quota.sql`） | 鎖 `subscriptions` 列；有傳上限才在鎖內複檢；沒有訂閱列就靜默不扣；回傳 VOID；鎖內不做換日換月 |
| 已用欄位 | `00001_initial_schema.sql` | `monthly_messages_used`、`daily_messages_used` 允許 NULL |
| 換日換月 | Edge `applyResetsIfNeeded`＋CAS；`prepare_practice_subscription_usage` 在鎖內做 | UTC 換日（台灣早上 8 點），兩邊語意相同 |
| 預檢順序 | `_shared/quota.ts` `checkQuota`；`analyze_chat_handler.ts` | 先月後日；analyze 的月預檢（第 1291 行）在長文確認查核（第 1466–1554 行）與 `my_message` 功能閘之前 |
| 共用 429 | `buildQuotaExceededPayload` | 加抽翻牌（`practice-chat/draw_handler.ts`）也用它 |
| 成功回應 | `guide_v3/stream_flow.ts` 等 | `usage.quotaReason` 已經存在，意思是計費原因（例：`analyze_message_based`、`stream_analyze`） |
| 串流扣費失敗 | `analyze-chat/stream_charge_failure.ts`（v2、v3 共用） | 月、日不足都變成 `QUOTA_EXHAUSTED` |
| 串流 run | `guide_v3/stream_flow.ts` | 先建 pending run；扣費失敗時標 failed，run 會留著 |
| 長文確認 | `analyze-chat/overcharge_claims.ts` | 確認後扣費失敗，重送走「已確認」、扣 0（刻意偏向使用者） |
| 練習提示 | `practice-chat/hint_prefetch.ts` `hintRecordPolicy` | 預取本身不扣；真正給出的提示每次扣 1 則（測試帳號、已付過的除外） |
| 練習提示的 request id | `record_practice_hint`（`20260711120000`） | 正式提示可以不帶 `p_request_id`，照樣會扣費 |
| 串流 run id | `stream_run_store.ts`、`guide_v3/stream_flow.ts`、App `analyze_stream_client.dart` | 伺服器建 pending run（資料庫產生 id），用第一個串流事件 `analysis.started` 送給 App；App 只有續看時才帶 `analysisRunId`。第一次沒收到 id 就重送，會建新的 run |
| 帳本過期 | Coach、鍵盤回覆、新話題的 claim | 同帳號同 ID 超過 24 小時的舊列會先刪掉再新增，所以過期後同一 ID 被當成新請求 |
| 長文確認重送 | `analyze_chat_handler.ts` 第 1538–1565 行 | 判定為重送時扣 0、但照常重新分析，不是回第一次的結果 |
| 測試帳號 | `_shared/quota.ts` `TEST_EMAILS` | 完全不扣額度 |

### 2.2 呼叫 `increment_usage` 的函式（repo 中各函式的最新定義）

| 函式 | 最新定義 | 傳上限 | 用途 |
|---|---|---|---|
| `charge_stream_analysis_run` | `20260603120100` | 否 | 串流分析 v2：一般建議 |
| `charge_stream_analysis_run_v2` | `20260902120000` | 否 | 串流分析 v2：「先別回」等決策 |
| `charge_stream_analysis_run_v3` | `20261016171939` | 否 | 串流分析 v3 |
| `commit_practice_chat_turn` | `20260708120000` | 否 | 練習室每輪第一次回覆 |
| `create_charged_analysis_run` | `20260528001200` | 否 | 舊路徑，現行 Edge 不呼叫 |
| `increment_usage_idempotent`、`record_practice_hint`、`settle_prefetched_practice_hint`、`record_legacy_practice_hint_replacement`、`settle_coach_request`、`settle_keyboard_reply_request`、`settle_keyboard_assist_request`、`settle_new_topic_request`、`settle_opener_generation`、`settle_optimize_message_request` | 各自的 migration | 是 | |
| Edge 直接呼叫的 5 處：`analyze_chat_handler.ts`（沒帶 requestId 的舊版我幫你修與其他通用路徑）、`opener_charge.ts`（沒帶 requestId 的舊版）、`coach-chat`、`coach-follow-up`（現行 App 已不呼叫）、`keyboard-reply` | | 是 | |

- 加抽翻牌 `claim_practice_profile_draw` 自己直接加月／日已用，不經 `increment_usage`。
- 練習室讀額度靠 `prepare_practice_subscription_usage`，只回方案、月／日已用、兩個重置時間（`20260801150000`）。
- repo 的 migration 帳本有歷史漂移，正式資料庫要另外唯讀盤點（§10）。

### 2.3 訂閱事件、身分與 App

| 項目 | 程式位置 | 現值 |
|---|---|---|
| webhook 驗證 | `revenuecat-webhook/index.ts` | 進事件分流之前，缺 `app_user_id` 就回 400；`TRANSFER` 的範例 payload 只有 `transferred_from`／`transferred_to`、沒有 `app_user_id`，所以現在的 TRANSFER 分支很可能根本走不到 |
| 一次性購買事件 | 同上 | `NON_RENEWING_PURCHASE` 只記 log |
| 取消事件 | `revenuecat-webhook/subscription_update.ts` | 認不出商品也會退回目前方案，寫 `status = cancelled`、到期日與商品資訊 |
| 商品 ID 換方案 | `revenuecat-webhook/tiers.ts`、`sync-subscription/index.ts`、`analyze-chat/revenuecat_reconciliation.ts`、`_shared/quota.ts`、App `subscription_tier_helper.dart` | 都看 ID 含不含 `essential`／`starter` |
| 訂閱商品 | `docs/integrations/revenuecat.md` | 4 個現行 ID＋8 個舊 ID |
| 升級歸零 | webhook 升級只寫方案；`sync-subscription/usage_reset.ts` 只在看到方案改變時歸零 | webhook 先到時不會歸零 |
| 同步身分 | `sync-subscription/revenuecat_identity.ts` | 接受 App 帶來的匿名 RevenueCat ID 當第二個查詢對象 |
| 同步的付費保留 | `sync-subscription/index.ts` 第 336–360 行 | RevenueCat 暫時回 Free 時保留原本的付費方案（`paid_tier_free_snapshot_guard`）；TRANSFER 轉出的一方不能直接套用 |
| App 購買 | `lib/core/services/revenuecat_service.dart`（`purchases_flutter` 鎖 9.13.1） | 只回傳 `CustomerInfo`；SDK 的 `PurchaseResult.storeTransaction.transactionIdentifier` 沒有用到，缺值時 SDK 會給空字串 |
| App 付費頁 | `subscription_providers.dart` | 讀 `offerings.current` |
| App 本地額度 | `usage_service.dart` `checkAndDeduct`／`addUsage`；`subscription_providers.dart` `syncUsageFromServer` | 本地把整筆成本記進月已用；從伺服器的剩餘數回推已用 |
| 刪帳 | `delete-account/index.ts` | 依序刪 `revenue_events`…`subscriptions`…`users`…，最後才刪登入帳號；刪登入帳號時會 cascade 到 `users`、`subscriptions` |
| 使用者能不能改 `subscriptions` | RLS | 只有讀自己的 policy，沒有寫入 policy |
| 條款 | `docs/legal/terms-of-service.md` | 鏡像；發布真相源是 `vibesync-web` 的 `terms/index.html` |

---

## 3. 價格與成本依據

### 3.1 每則的 AI 成本（估計）

模型單價：Sonnet 5 與 5.5 每百萬 token 輸入 US$2、輸出 US$10（`_shared/model_pricing.ts`）。匯率 US$1 ≈ NT$32。

| 動作 | 怎麼算則數 | 例子 | 每次成本（US$） | 每則成本（NT$） |
|---|---|---|---|---|
| 分析（貼上或截圖） | 本次可計費字數：1–40 字 1 則；41–400 字每 40 字 1 則；401–2000 字 10 則 | 約 280 字 → 7 則（例：兩張截圖） | 0.055 | 0.25 |
| 同上 | 同上 | 約 2000 字 → 10 則（例：三張截圖） | 0.070 | 0.22 |
| 長文分析 | 2001–4000 字：新版確認後 20 則；舊版 App 封頂 10 則 | 約 4000 字 → 20 則 | 0.078 | 0.13 |
| 很短的分析 | 40 字以內 | 1 則 | 0.038 | 1.2 |
| Coach 正式建議 | 固定 1 則 | | 0.049 | 1.6 |
| 練習對話一輪 | 固定 1 則（最多 20 則角色回覆；檢討免扣） | 約 12 則回覆＋1 次檢討 | 0.025（最壞 0.085） | 0.79（最壞 2.7） |
| 練習提示 | 每次 1 則（預取本身免扣） | | 0.012（含部分預取浪費） | 0.38 |
| 開場救星 | 固定 3 則 | | 0.030 | 0.32 |
| 新話題 | 固定 3 則 | | 0.011 | 0.12 |
| 鍵盤、我幫你修 | 固定 1 則 | | 0.015 | 0.5 |
| 加抽翻牌 | 20 則，只扣本月額度 | | ≈ 0 | ≈ 0 |

- 圖片張數只影響截圖辨識成本（每張約 US$0.0075），不決定則數。
- 分析的成本大多是固定的；扣 1 則的 Coach、短分析每則最貴。

### 3.2 三種用法（假設，沒有正式樣本）

| 用法 | 怎麼花則 | 每則成本 |
|---|---|---|
| A 分析為主 | 分析 80%（每次約 7 則）、Coach 8%、練習對話 2.4%、練習提示 1.6%、開場與新話題 6%、鍵盤 2% | NT$0.37 |
| B 教練重度 | 分析 40%、Coach 45%、練習對話 6%、練習提示 4%、鍵盤 5% | NT$0.89 |
| C 幾乎只用 1 則的動作 | Coach、練習對話一輪、短分析各三分之一 | NT$1.19 |
| B＋30%（壓力測試） | B 的成本上升 30% | NT$1.16 |

用正式 `ai_logs` 校正要 Eric 授權；Coach、Follow-up、鍵盤目前沒寫 `ai_logs`，要先補紀錄。

### 3.3 方案內每則

實收＝售價 ÷ 1.05（營業稅）×（1 − Apple 抽成）− 售價 × 1%（RevenueCat；只在超過月追蹤營收門檻後才收，這裡保守算進去）。

| 方案（月繳） | 售價每則 | 實收每則（15%） | 實收每則（30%） |
|---|---|---|---|
| Starter NT$590／300 則 | 1.97 | 1.57 | 1.29 |
| Essential NT$1,290／800 則 | 1.61 | 1.29 | 1.06 |

- 分母是「發行的則數」。會撞到月額度的人通常已經用到接近 100%，所以 §3.5 比的是「同一個幾乎用完額度的人」。全體訂閱者平均沒用完，按實際使用算的每則實收會更高（例：用 80%，Essential 1.29 ÷ 0.8 ≈ 1.61）。
- 加購本身也有沒用完的：例如月剩 3、這次要 7 就買 50 則，可能只花 4。上線後要分開記「售出、已花、還沒用」（§14）。
- 季繳不比「月繳 × 3」貴時，加購每則一定高於季繳每則。

### 3.4 定價規則

1. **加購每則實收不低於同方案訂閱每則實收**（同一個幾乎用完額度的人、同樣的費用條件）。D1a 在加入小型企業計畫時成立；沒加入時要用 D1b，或選 D1c 改成功條件。
2. **Starter 加購要貴過升級的邊際價**：兩個月繳方案標價差 NT$700、額度差 500 則，每則約 1.40。Apple 的同群組升級立即生效、按比例退還舊方案沒用到的期間，當下實際付多少依 Apple 計算，所以不對使用者承諾「再付 700 就好」。
3. **Essential 每則比 Starter 便宜**：D1a 約 25%、D1b 約 18%。

### 3.5 毛利試算

加入小型企業計畫（全部抽 15%）：

| | 售價/則 | 實收/則 | A | B | C | B＋30% |
|---|---|---|---|---|---|---|
| Starter 方案內 | 1.97 | 1.57 | 76% | 43% | 24% | 26% |
| Essential 方案內 | 1.61 | 1.29 | 71% | 31% | 8% | 10% |
| Starter 加購 50（NT$120） | 2.40 | 1.92 | 81% | 54% | 38% | 40% |
| Starter 加購 150（NT$330） | 2.20 | 1.76 | 79% | 49% | 32% | 34% |
| Essential 加購 50（NT$90） | 1.80 | 1.44 | 74% | 38% | 17% | 19% |
| Essential 加購 150（NT$250） | 1.67 | 1.33 | 72% | 33% | 11% | 13% |
| Essential 加購 300（NT$490） | 1.63 | 1.31 | 71% | 32% | 9% | 11% |

沒加入（訂閱第 1 年 30%、滿一年 15%；加購一律 30%）：

| | 售價/則 | 實收/則 | A | B | C | B＋30% |
|---|---|---|---|---|---|---|
| Starter 方案內（第 1 年／滿一年） | 1.97 | 1.29／1.57 | 71%／76% | 31%／43% | 8%／24% | 10%／26% |
| Essential 方案內（第 1 年／滿一年） | 1.61 | 1.06／1.29 | 65%／71% | 16%／31% | −12%／8% | −10%／10% |
| D1a Starter 加購 50／150 | 2.40／2.20 | 1.58／1.44 | 76%／74% | 43%／38% | 24%／18% | 26%／20% |
| D1a Essential 加購 50／150／300 | 1.80／1.67／1.63 | 1.18／1.09／1.07 | 68%／66%／65% | 25%／18%／17% | −1%／−9%／−11% | 2%／−6%／−8% |
| D1b Starter 加購 150（NT$360） | 2.40 | 1.58 | 76% | 43% | 24% | 26% |
| D1b Essential 加購 50（NT$99） | 1.98 | 1.30 | 71% | 31% | 8% | 11% |
| D1b Essential 加購 150（NT$295）／300（NT$590） | 1.97 | 1.29 | 71% | 31% | 8% | 10% |

- 加入小型企業計畫（D1a）：每一包在每種用法下，每則實收與毛利都不低於同方案訂閱，而且全部為正。
- 沒加入：D1a 的 Essential 三包每則實收（1.07–1.18）低於續訂滿一年的 Essential 訂閱（1.29）；C 用法與壓力測試下 150、300 則包是負的。要打平，Essential 每則至少約 1.9633、Starter 至少約 2.3945（D1b）。
- 比較兩邊的每則實收不用到成本估計；成本只影響毛利的絕對值。

### 3.6 為什麼不沿用舊規劃的訊息包

`docs/pricing-final.md` 的 50／150／300 則＝NT$39／99／179：每則 NT$0.6–0.78，比兩個方案都便宜一半以上，教練重度用法下每則實收約 NT$0.5–0.6，低於成本。至於「Starter 加一包 300 則（NT$769、600 則）比 Essential 划算、會吃掉升級」，這是待驗證的商業假設，上線後用同群付費用戶的升級率與總貢獻驗證。

---

## 4. 目標規則

### 4.1 什麼時候顯示加購

伺服器在每個「額度不夠」的回應裡算 `topupOffer`；下面六條全部成立才 `show: true`：

1. 販售開關允許這個帳號（on；或 testers 且是測試身分），帳號沒被停賣、不在刪除中。
2. 方案是 Starter 或 Essential。
3. 這個方案能用這個功能（例：Starter 用 Essential 專屬的 `my_message` 不算）。
4. 這個付費路徑可以花加購（加抽翻牌、沒有穩定操作 ID 的舊路徑不行，§6.5）。
5. 今天剩的額度 ≥ 這次需要的則數。
6. 本月剩的＋加購餘額 < 這次需要的則數。

其餘情況不顯示加購：今天的額度不夠（講恢復時間；Free、Starter 補升級說法）、功能沒權限（顯示原本的升級或說明）、加抽翻牌、模型限流。已付款的重播與續看本來就不會被擋（長文確認重送見 §6.3）。

### 4.2 行為矩陣

| 情境 | 伺服器 | App |
|---|---|---|
| Free，本月不夠 | 429，`show = false` | 付費頁（現狀） |
| Free（有舊的加購餘額），本月不夠、本月＋加購夠、今天夠 | 200，扣加購 | 額度列顯示加購餘額，沒有購買入口 |
| 付費方案，本月夠 | 200（現狀） | 現狀 |
| 付費方案，本月不夠、本月＋加購夠、今天夠 | 200，合扣 | 「本月剩 0 則・加購餘額 N 則」 |
| Starter，本月＋加購不夠、今天夠、功能有權限 | 429，`blockReason = monthly`，`nextAction = buy_topup`，開關允許時 `show = true` | 升級 Essential（推薦）＋加購 50／150 |
| Essential，同上 | 同上 | 加購 50／150／300 |
| 任何方案，今天的額度不夠 | 429，`blockReason = daily`，`nextAction = wait_daily_reset` | 講恢復時間 |
| 本月與今天都不夠 | 429，`blockReason = monthly`（相容舊版），`nextAction = wait_daily_reset` | 講今天什麼時候恢復 |
| Starter 用 `my_message` 且本月不夠 | 429，`blockReason = feature`，`nextAction = upgrade` | 升級 Essential |
| 加抽翻牌，本月不到 20 則、加購很多 | 429，`show = false` | 現狀提示 |
| 長文確認（2001–4000 字） | 「額度夠」＝本月＋加購 ≥ 20 且今天 ≥ 20；確認後扣 20，可合扣 | 確認框照舊 |
| Free 長文（每日上限 15，不到 20） | 照舊擋下 | 引導分批（現狀） |
| 串流中途被另一台裝置用掉額度 | run 標 failed、不扣、不送付費內容；錯誤事件帶 `blockReason`、`topupOffer` | 照原因顯示 |
| 已付款續看、練習同一輪續聊、已確認長文重送 | 不扣（§6.3） | 現狀 |
| 開關 off（或 testers 但不是測試身分） | `show = false` | 不顯示加購；已有的餘額照用 |
| AI 鍵盤撞到本月額度 | 現狀 | 鍵盤裡不能買，提示回 App |
| 刪除中 | 一律擋下，`nextAction = none` | 顯示「刪除中」 |

### 4.3 數字核對（附條件）

- 50 則約可分析 5–7 次：以每次 280–400 字（7–10 則）計算；全是 40 字以內的短分析就是 50 次。
- 練習室：沒用付費提示時 50 則＝50 輪；每輪用 5 次提示時，一輪 6 則，50 則約 8 輪。
- Starter 用完 300 則後：買一包 150（D1a NT$330），本月合計 450 則、NT$920；兩包 600 則、NT$1,250；Essential 月繳 800 則、NT$1,290（升級當下實付依 Apple 按比例計算）。
- Essential 用完 800 則後：300 則包 D1a NT$490（每則 1.63）。

---

## 5. 資料庫（第一刀，R3）

### 5.1 資料表

1. **`message_topup_wallets`**（一人一列；`user_id` → `auth.users(id)` ON DELETE CASCADE，不掛 `public.users`）：`balance`（可用，`>= 0`）、`held`（凍結，`>= 0`）、`wallet_version`（每次寫錢包在鎖內加 1）、`sales_blocked_at`、`sales_blocked_reason`、`updated_at`。
2. **`topup_test_identities`**（W1）：`user_id` → `auth.users(id)`、`purpose`、`created_by`、`created_at`、`retired_at`。只放公司持有的測試與送審帳號。
3. **`message_topup_orders`**（一筆商店交易一列；`user_id` → `auth.users(id)` ON DELETE CASCADE）

   | 欄位 | 說明 |
   |---|---|
   | `environment`、`store`、`store_transaction_id` | 交易鍵，`UNIQUE (environment, store, store_transaction_id)` |
   | `product_id`、`product_tier` | 商店 SKU 與所屬方案（伺服器商品表） |
   | `honored` | 這筆是否兌付（名單外沙盒、刪除中、歸屬不明＝false） |
   | `eligible_units` | 有資格兌付的則數（`honored = false` 時 0） |
   | `revocation_milli` | 權威退款比例，0–100000；NULL＝退款已發生但比例不明 |
   | `revocation_source`、`revocation_checked_at` | 比例從哪裡來（Apple Get Transaction Info／事件）、何時查的 |
   | `confirmed_target` | 上一次已確認並結算的目標收回 T（§5.4） |
   | `observation_version` | 權威查詢的序號；較舊的查詢結果不能覆蓋較新的 |
   | `withheld_units` | 兌付時因為已知退款而先少發的則數 |
   | `recovered_units` | 兌付後實際從可用或凍結餘額收回的則數 |
   | `unrecovered_units` | 應收回但餘額不夠、沒收到的則數（只記錄） |
   | `held_units` | 為這筆訂單凍結的則數 |
   | `credited_at` | 第一次兌付的時間；NULL＝還沒兌付 |
   | `intent_id`、`buyer_customer_id` | 付款前的 intent 與 RevenueCat 原始購買者 |
   | `price_amount`、`currency` | `price_in_purchased_currency`＋`currency`，未知就空（webhook 的 `price` 是美金） |
   | `state` | `pending_verification`／`active`／`not_honored`／`pending_review` |
   | `purchased_at`、`updated_at` | |

4. **`message_topup_order_events`**（已處理事件，只新增）：`provider`、`provider_event_id`（唯一）、`order_id`、`type`、`event_ts`、`received_at`、`result`。同一件事經 webhook 與補帳各來一次，各自留一筆。
5. **`message_topup_entries`**（錢包流水，只新增）：`user_id`（非空，指向錢包）、`kind`（`grant`／`spend`／`hold`／`release`／`recover`／`recover_held`／`restore`／`forfeit`）、`units`（正數）、`order_id`（跟訂單有關的項目必填；扣用通常不屬於某一筆訂單）、`op_ref`（扣用時的操作參照，只供稽核、不設唯一）、`wallet_version`（寫入後的錢包版本）、`created_at`。
6. **`topup_pending_review`**（不掛任何帳號、不會被 cascade）：受保護的商店交易參照、事件 ID、商品、環境、金額、原因（刪除中、刪除後、歸屬不明、名單外異常）、`received_at`、`expires_at`；只有 service_role 能讀，給客服查。
7. **`message_topup_tombstones`**（不存 user id）：環境、商店、交易 ID 的 HMAC、則數、`state`（`pending`＝刪除進行中、`effective`＝刪除完成後才生效、`void`＝取消刪除而作廢）、`deletion_id`、`expires_at`（刪除完成＋400 天）；HMAC 金鑰輪替時保留舊金鑰到它的墓碑全部過期。
8. **`account_deletions`**（刪帳狀態，§5.5）：`user_id`、`state`（`deleting`／`completed`）、`started_at`、`step`、`last_error`、`completed_at`；完成後 user id 改存 HMAC。
9. **`topup_intents`**：`id`、`user_id`、`sku`、`source`（額度不足畫面／設定頁）、`state`（`open`／`linked`／`expired`／`cancelled`）、`created_at`、`expires_at`、`linked_order_id`。同帳號同 SKU 可以同時有多張；配對靠交易鍵與查核結果，不靠先後。
10. **`topup_product_map`**：部署時建立並驗證的五筆對照（商店 SKU、RevenueCat 商品 ID、方案、則數）；執行時只讀這張表。
11. **`quota_operation_credentials`**（D14）：帳號、功能、操作 ID 的雜湊、扣費時間、`expires_at`（30 天）；只存最小憑據，不存內容。

不變式（每日對帳檢查）：`balance`＝grant＋release＋restore − spend − hold − recover − forfeit；`held`＝hold − release − recover_held＝各訂單 `held_units` 的合計；比例已知且結算完成的訂單 `withheld + recovered + unrecovered = T`。

刪帳時：錢包、訂單、事件、流水、intent 隨登入帳號 cascade；待查區、墓碑、操作憑據不掛帳號，依各自期限清理。

### 5.2 扣費函式 `charge_message_quota`

```text
charge_message_quota(p_user_id, p_messages, p_monthly_limit, p_daily_limit,
                     p_expected_tier, p_allow_purchased, p_op_ref)
  → (from_monthly, from_purchased, monthly_used, daily_used, purchased_balance)
```

1. `p_messages` 必須是正整數；兩個上限必填。
2. 先取每帳號鎖（§5.5），再鎖 `subscriptions` 列；沒有列就 RAISE `QUOTA_SUBSCRIPTION_NOT_FOUND`。帳號在刪除中就 RAISE `ACCOUNT_DELETING`。
3. 鎖內的方案跟 `p_expected_tier` 不同就 RAISE `QUOTA_TIER_CHANGED`；Edge 先重新核對功能權限（降級後可能已經不能用這個功能），再用新的方案與上限重試一次。
4. 鎖內做換日換月（照 `prepare_practice_subscription_usage`：UTC 換月、換日；NULL 視為沒重置過），把 NULL 的已用欄位當 0 寫回。
5. 本月可用＝max(0, 月上限 − 月已用)；從本月扣＝min(需要, 本月可用)；從加購扣＝需要 − 從本月扣。
6. 從加購扣 > 0 時：`p_allow_purchased` 是 false、或 `p_op_ref` 是空的，就 RAISE `QUOTA_EXCEEDED_MONTHLY`；否則鎖錢包列（鎖序見 §5.4），沒有錢包列視為 0，可用餘額不夠也 RAISE `QUOTA_EXCEEDED_MONTHLY`。
7. 日已用＋需要 > 每日上限 → RAISE `QUOTA_EXCEEDED_DAILY`（每日算全部）。RAISE 的先後維持先月後日，跟舊版一致；要顯示什麼由 Edge 另外判斷（§6.3）。
8. 寫入：月已用＋從本月扣；日已用＋需要；錢包可用－從加購扣、`wallet_version`＋1，寫一筆 `spend`（帶 `op_ref`）；`users.total_analyses`＋1（同現狀）。
9. 回傳這次的拆分、扣完後的狀態與 `wallet_version`。**收據不由這個函式保存**：呼叫它的帳本函式要在同一筆交易裡，把拆分寫進自己的帳本列，並寫一筆 `quota_operation_credentials`（D14、§5.3、§6.5）。

`increment_usage` 保留成相容外殼，**一律不能花加購**：

- 有傳上限 → 呼叫 `charge_message_quota`，`p_allow_purchased = false`、方案用鎖內現值。
- 沒傳上限（舊的 2 參數）→ 維持舊行為。

### 5.3 改簽名、收據欄位與讀取 RPC

| 函式 | 改法 |
|---|---|
| `charge_stream_analysis_run`、`charge_stream_analysis_run_v2`、`charge_stream_analysis_run_v3` | 加 `p_monthly_limit`、`p_daily_limit`、`p_expected_tier`（DEFAULT NULL）；有上限時改呼叫 `charge_message_quota`（可花加購，`op_ref` 用 run id）；拆分寫進 run 的新欄位 `charged_from_monthly`、`charged_from_purchased`。原本免扣的結果（`p_charge_quota = false`）照舊不扣 |
| `commit_practice_chat_turn` | 同上，`op_ref` 用練習的 session id；拆分寫進 `practice_chat_sessions`；只有每輪第一次結算扣，同一輪後續回覆照舊不扣 |
| 有帳本的結算函式（§2.2 傳上限那一列的 10 支） | 新增明確版本的 RPC（例：`settle_coach_request_v2`），帶 `p_expected_tier`、操作 ID 與收據契約，改呼叫 `charge_message_quota`（可花加購），拆分寫進帳本列（新增兩個欄位）。**舊簽名保留、只扣本月**：舊 Edge 本來就帶上限，不能用「上限非空」分辨新版。`record_practice_hint` 沒帶 `p_request_id` 的正式提示一律只扣本月 |
| `analysis_stream_runs` | 加 `operation_id` 與 `(user_id, operation_id)` 唯一索引；新版請求帶同一個操作 ID 時找回同一個 run（已扣就重播、沒完成就續看），不建新 run |
| `create_charged_analysis_run` | 現行 Edge 不呼叫；正式盤點確認也沒有呼叫者後停用 |
| `prepare_practice_subscription_usage` | 不改原函式；新增 `prepare_practice_subscription_usage_v2` 多回 `purchased_balance`。Edge 解析器、提示重播與成功回應改用 v2 |

- 加參數會產生新的 overload：照 `20260702120000` 的前例，先 `DROP FUNCTION` 舊簽名再 `CREATE`，重新 REVOKE／GRANT，最後 `NOTIFY pgrst, 'reload schema'`。
- 舊 Edge 的呼叫（兩參數，或已帶上限的舊簽名）都能跑完、都只扣本月，不會花加購；Edge 要在 migration 之後、開賣之前全部換成新版本的 RPC（§10）。

### 5.4 訂單結算：依權威狀態收斂

全域鎖序：每帳號鎖（§5.5）→ `subscriptions` 列 → 錢包列 → 訂單列（多筆時依 id 由小到大）。狀態、餘額、流水、事件紀錄在同一筆交易提交；只有存證成功才回 200，資料庫暫時失敗回 5xx，讓 RevenueCat 重送。

每筆訂單的符號：

- `E`＝`eligible_units`（不兌付的訂單為 0）
- `T`＝無條件捨去（E × `revocation_milli` ÷ 100000），用 64 位元整數算；沒退款或已撤銷時 `revocation_milli = 0`
- `A`＝`withheld_units + recovered_units`（實際先少發或拿回的）
- `U`＝`unrecovered_units`（應收回但沒收到，只記錄）
- `Tc`＝`confirmed_target`（上一次已確認並結算的 T）

**`settle_topup_order(order)`**（每次有新資訊就呼叫）：

1. **取得權威狀態**：用 Apple Get Transaction Info（T4）分開解讀「沒退款／全額退款／按比例退款／撤銷」，不能只靠「有沒有比例」判斷；`revocation_milli` 取自 `revocationPercentage`，全額退款＝100000。查不到時**不改已驗證的結算**，事件存進待查、稍後重查；每筆訂單有 `observation_version`，較舊的查詢結果晚回來也不能覆蓋較新的。
2. **不兌付**（`honored = false`）：錢包永遠不動，只記錄。
3. **還沒兌付**：比例不明 → 先不兌付（`pending_verification`）；比例已知 → 兌付 `E − T`，`withheld = T`，`Tc = T`。
4. **已兌付、T 大於 Tc**（新增或加重退款）：要新增收回 `T − Tc`。先從這筆的凍結收，再從可用餘額收，合計最多 `T − Tc`；收到的加進 `recovered`。
5. **已兌付、T 小於 A**（比例變小或撤銷）：補回 `A − T`。固定先沖銷 `recovered`、再沖銷 `withheld`，都加回可用餘額；**補回的數量不扣 U**。
6. **其他情況**（同一比例重送，或比例變小但仍不低於 A）：錢包不動。
7. **每次結算最後**：`Tc = T`；`U = max(T − A, 0)`；比例已知時檢查 `A + U = T`。U 只記錄，不追扣之後的購買（R1）。這筆還有凍結的就釋放。
8. **已兌付、比例不明**：這筆的目標凍結＝`E − A`；新增凍結＝`max(0, 目標凍結 − 這筆已凍結)`，再受可用餘額限制。比例查到後照第 4、5 步從這筆的凍結結算，多的釋放；7 天還查不到進人工佇列。凍結期間扣用只用可用餘額。

手算例（一筆 50 則的訂單；每一例都跟參考模型的結果一致）：

| # | 事件順序 | 結果 |
|---|---|---|
| 1 | 購買 | 兌付 50，錢包 +50 |
| 2 | 購買、沒花、全退 | 收回 50；錢包淨 0 |
| 3 | 購買、花 40、全退 | 可用只剩 10：收回 10、U＝40；錢包 0 |
| 4 | 3 之後撤銷退款 | 補回 10（A − T＝10 − 0）；U＝0；錢包 +10 |
| 5 | 3 之後改成退 10%（T＝5） | 補回 5（A − T＝10 − 5）；U＝0；錢包 +5 |
| 6 | 3 之後另買 B 包 50，對帳又讀到 A 全退 | T 等於 Tc，錢包不動；B 仍有 50 |
| 7 | 先收到 40% 退款、再收到購買 | 兌付 30（先少發 20）；錢包 +30 |
| 8 | 7 之後撤銷 | 補回先少發的 20；錢包共 +50 |
| 9 | 沒兌付的訂單（例：名單外沙盒）收到退款 | 錢包增減 0 |
| 10 | 退款 40% 後改成 100%、可用夠 | 先收回 20，再收回 30；錢包淨 0 |
| 11 | 兩包合計可用 100，A 包 50 收到比例不明的退款，兩個來源各通知一次 | 可用 50、凍結 50（第二次通知新增 0） |
| 12 | Apple 已確認撤銷；舊退款事件重送時 Apple 查詢暫時失敗 | 保留撤銷後的結算，事件進待查；查得到之後也不再扣回 |

### 5.5 刪帳狀態機

1. **每帳號鎖**：開始刪帳、`topup_intent`、兌付與結算、扣費、取消刪除，都先取同一把每帳號鎖（例：以 user id 計算的 `pg_advisory_xact_lock`，不依賴任何資料列是否存在），在鎖內重讀刪帳狀態再寫帳。結果只有兩種：付款先提交 → 刪帳一定看得到它並寫進墓碑；刪帳先標記 → 付款一定進待查區。
2. **開始**：在鎖內把 `account_deletions` 寫成 `deleting`。之後 `topup_intent` 拒絕、扣費 RAISE `ACCOUNT_DELETING`、新的兌付進 `topup_pending_review`。App 顯示「刪除中」。
3. **可以取消的階段**：進入第 5 步之前，客服可以取消（在鎖內進行，跟進入第 5 步互斥）：清掉狀態、讓這次的墓碑作廢，待查區屬於這個帳號的交易依查核結果兌付。
4. **墓碑**：在鎖內把這個帳號所有訂單的交易鍵 HMAC 寫進墓碑，狀態 `pending`；刪除完成時才改成 `effective`，取消刪除時改成 `void`，不會擋住之後的補帳。
5. **刪資料**（現有步驟）：錢包與訂單掛 `auth.users`，刪 `users`、`subscriptions` 時不會被 cascade。這一步開始後不能取消、只能繼續完成；失敗時狀態維持 `deleting`、記下 `step` 與錯誤，重試從失敗的步驟接著做。
6. **刪登入帳號**：成功後錢包、訂單、流水 cascade 刪除；墓碑改成 `effective`；`account_deletions` 標 `completed`，user id 改存 HMAC。
7. **伺服器端續跑**：排程掃描停在 `deleting` 的紀錄。登入帳號已經不存在、但還沒標 `completed` 的，由伺服器補完第 6 步，不需要使用者再登入；其他停住的照第 5 步接著重試。
8. **之後才到的交易**：webhook 找不到帳號、或交易鍵在 `effective` 的墓碑裡 → 不兌付，進待查區（受保護的交易參照、事件 ID、商品、環境、金額）。客服可以協助使用者向 Apple 申請退款，退不退由 Apple 決定。
9. **墓碑期限**：刪除完成後 400 天，長於對帳的回溯範圍（§6.6）；對帳不自動兌付比回溯範圍更舊的交易，所以墓碑過期後舊交易也不會發給重建的帳號。HMAC 金鑰輪替時保留舊金鑰到它的墓碑全部過期。
10. `delete-account` 的改動跟著這次一起審、一起部署與驗證（§10）。

### 5.6 權限與安全

- 新表都開 RLS、不給使用者 policy。新函式都 `SECURITY DEFINER`、`SET search_path = public`，先 `REVOKE … FROM PUBLIC, anon, authenticated`，再 `GRANT … TO service_role`。
- 測試：用一般使用者的 JWT 試著改自己或別人的錢包、訂單、`subscriptions` 欄位，全部都要失敗。

### 5.7 相容性與刻意的行為改變

開關 off、所有人餘額 0 時，結果大致不變，但有幾個刻意的改變，不能宣稱「第一刀行為完全相同」：

1. 分析與練習改成帶上限後，同時送出的請求超過上限會被擋（以前會超扣）。
2. 沒有訂閱列時改成失敗，而不是靜默不扣。
3. 換日換月在扣費的鎖內也做一次。
4. 生成期間方案變了，扣費會先失敗一次再用新上限重試。
5. 刪除中的帳號一律擋下。
6. webhook 的 `TRANSFER` 不再一律回 400（§6.1）。
7. 已帶上限的舊簽名維持只扣本月；新契約走新版本的 RPC。

新參數都有 DEFAULT，migration 能跟舊 Edge、舊 App 並存。

---

## 6. 伺服器（Edge，第一刀）

### 6.1 商品表與事件分流

1. **商品表 `_shared/topup_products.ts`**（伺服器是唯一真相源，只決定兌付則數，價格只寫在商店）

   | 商品 ID | 方案 | 則數 |
   |---|---|---|
   | `topup_s50` | starter | 50 |
   | `topup_s150` | starter | 150 |
   | `topup_e50` | essential | 50 |
   | `topup_e150` | essential | 150 |
   | `topup_e300` | essential | 300 |

   - 商品 ID 不含 `starter`、`essential`；四個伺服器端的方案判斷與 App 的 `SubscriptionTierHelper` 前面再加 `isTopupProduct` 排除。App Store 的商品 ID 建了就不能改，建之前要定案。
2. **webhook 先依事件類型分流，再看商品**（都在現有訂閱邏輯之前）：
   1. `TRANSFER`：在檢查 `app_user_id` 之前就處理。payload 只有 `transferred_from`／`transferred_to`（可能含匿名 ID、順序不保證、可能沒有環境）。對兩邊認得出的帳號各自向 RevenueCat 重新查訂閱狀態：轉出的一方要能失去資格，不能直接套用 `sync-subscription` 的「付費保留」（`paid_tier_free_snapshot_guard`）；查不到就待查。不從缺少的 SKU 猜方案；加購錢包不搬移。
   2. 其他事件：商品是加購商品 → 加購處理（`NON_RENEWING_PURCHASE`、退款的 `CANCELLATION`、`REFUND_REVERSED` 都只是「重新結算這筆訂單」的觸發，§5.4）。
   3. 已知訂閱商品（4 個現行＋8 個舊 ID）→ 現有訂閱邏輯。
   4. 未知商品 → 存進待查區並告警，不進訂閱邏輯；`CANCELLATION` 不能再退回目前方案寫 cancelled。
3. RevenueCat 後台的 `TEST` 事件是範例，只能驗通道；購買與退款要用真實的沙盒交易驗。

### 6.2 交易查核與歸屬

1. **入口**：webhook、App 購買後呼叫的 `topup_status`、每日對帳（§6.6）。三個入口都只是「找到交易鍵 → 查核 → `settle_topup_order`」。
2. **查核**：用 RevenueCat v2 `GET /projects/{project_id}/purchases?store_purchase_identifier={交易 ID}`（伺服器金鑰、最小權限 `customer_information:purchases:read`）。核對：所屬專案與 App、環境、商店、原始購買者、商品（用 `topup_product_map` 把 RevenueCat 的 `product_id` 對到商店 SKU，執行時不查商品資源）、數量、狀態（已退款或已轉移的不能當成新購買）。欄位名稱以 §1.5 第 5 點查到的為準。
3. **歸屬**（T2）：交易查核通過、原始購買者是這個帳號就兌付，intent 只用來比對；intent 指向別的帳號或 SKU、或歸屬有疑義，就進待查，不依最後登入的人兌付，不同 SKU 不互相抵用。同帳號同 SKU 的多張 intent 不依先後配對。延後核准與核准前切換帳號，要先取得 §1.5 第 6 點的端到端證據；在那之前保留人工交付分支，文案寫「核准後會處理入帳」。
4. 加購不用 `sync-subscription` 的匿名 ID 候選，只查登入帳號。
5. **沙盒**：環境是 SANDBOX 時，只有測試身分的訂單 `honored = true`；其餘 `not_honored`。
6. 同一交易鍵出現在不同帳號或商品 → 不兌付、告警。

### 6.3 額度預檢、加購入口與長文重播

- `_shared/quota.ts`：`checkQuota` 加 `allowPurchased`，可花加購時改成「本月剩＋加購可用 ≥ 需要」，每日照算全部；`SubscriptionRow` 加加購可用餘額（讀錢包）。
- 沒有穩定操作 ID 的請求：預檢只看本月（`allowPurchased = false`），也不顯示購買入口；SQL 結算同樣不准花加購（§6.5 三層一致）。
- 新增 `decideTopupOffer`（§4.1 六條件），所有額度 429 與串流額度錯誤都用它；加抽翻牌傳 `allowPurchased = false`；analyze 的 `my_message` 傳功能權限。
- **長文確認重送**：現在月預檢（`analyze_chat_handler.ts` 第 1291 行）比確認查核（第 1466–1554 行）早，「第一次剛好用掉最後 20 則、回應斷線、同一確認重送」會先被 429 擋下。改成：請求帶確認 ID 時，先查伺服器上可信的既有確認（同帳號、同 payload hash、TTL 內）或已付的 run；查到才跳過預檢、走重播。只憑 App 傳一個 ID 不能免扣。已經交付過的，重播原本的結果；第一次沒交付的，才照既有的「確認後扣費失敗、重送扣 0」例外重跑，並限制同一操作的並行生成與重跑次數（現在的重送是扣 0 但重新分析）。
- 其他要跳過預檢的路徑維持現狀：已付款續看、已知重播、練習同一輪續聊、quota care。
- analyze「預估超過月額度就先向 RevenueCat 刷新方案」改成本月＋加購都不夠才刷新。
- 讀額度的地方都要拿到加購餘額：coach-chat、keyboard-reply、keyboard-assist（讀錢包）；practice-chat（`prepare_practice_subscription_usage_v2`）；analyze-chat 的 `analyze_chat_handler.ts`、`subscription_access.ts`、`opener_handler.ts`、`opener_flow_handler.ts`、`new_topic_handler.ts`、`optimize_refine_flow.ts`。開場救星第一段與截圖辨識的「有沒有額度」關卡也把加購算進去。

### 6.4 回應格式

HTTP 429、串流錯誤事件、成功回應、同步回應都用同一組名字：

| 欄位 | 意思 |
|---|---|
| `monthlyRemaining`、`dailyRemaining` | 現有欄位，意思不變（`monthlyRemaining` 只算本月額度） |
| `purchasedRemaining` | 目前的加購可用餘額 |
| `walletVersion` | 這份餘額對應的錢包版本（鎖內遞增的整數）；App 只用版本較大的快照覆蓋。重播舊回應時回原本的拆分加上目前的快照，不會產生比實際更新的版本 |
| `chargeBreakdown` | `{ fromMonthly, fromPurchased }`：這次扣費的拆分；重播時是原本那次的拆分（從帳本讀） |
| `blockReason` | `monthly`／`daily`／`feature`（只在 429 與串流錯誤）。不使用 `quotaReason` 這個名字：成功回應的 `usage.quotaReason` 已經是「計費原因」 |
| `nextAction` | `wait_daily_reset`／`wait_monthly_reset`／`upgrade`／`buy_topup`／`none`（新版 App 用）；月日都不夠時是 `wait_daily_reset` |
| `quotaNeeded` | 這次需要幾則（現有欄位） |
| `topupOffer` | `{ show, needed, available, skus }`；`available`＝本月剩＋加購，`skus` 是這個方案可買的商品 |

- 舊版 App 照舊看錯誤碼與 `monthlyRemaining`；月日都不夠時伺服器仍回 monthly 的 429。
- App 的 Dart 模型用 `purchasedBalance`，對應 wire 的 `purchasedRemaining`，在程式註解寫明。
- 串流：`mapStreamChargeFailure` 分辨 `QUOTA_EXCEEDED_MONTHLY`、`QUOTA_EXCEEDED_DAILY`、`ACCOUNT_DELETING` 與功能限制；錯誤碼 `QUOTA_EXHAUSTED` 保留給舊版。run 照現狀標 failed，不標已扣、不送付費內容。
- 扣費成功、之後組回應失敗：回應要能對帳（帶 run id 或 request id 與 `chargeBreakdown`），不能說「本次不會扣額度」。

### 6.5 各付費路徑的操作 ID 與收據

規則：

1. **只有帶穩定操作 ID 的請求能花加購**；沒有的話，預檢、購買入口、SQL 結算三層都不准花加購，只扣本月。
2. 新版 App 在第一次送出前產生操作 ID 並保存，重試沿用；使用者主動的新操作用新 ID。
3. 伺服器以「帳號＋功能＋操作 ID」唯一綁定請求內容與計費條件；同一 ID 換帳號、換功能、換內容或成本，拿不到別筆結果，也不扣費。
4. 收據（拆分）跟扣費在同一筆交易寫進各自的帳本列。結果內容照各帳本現有期限清理；「已扣過」的最小憑據保留 30 天（D14），結果過期後同一 ID 再送，回「操作已過期」。
5. 每個功能寫明一張收據涵蓋什麼；免費的續聊不能被當成再次扣款。
6. 生成期間方案變了：先重新核對功能權限，再用新的方案與上限扣費（§5.2 第 3 點）。

| 付費路徑 | 操作 ID | 收據涵蓋 | 收據存在 | 結果保留 | 能花加購 |
|---|---|---|---|---|---|
| 串流分析（v2 一般建議、v2 先別回、v3） | 新版：App 產生的操作 ID，伺服器據此找回同一個 run；舊版只有伺服器的 run id | 一次分析 | run 列 | run 的到期與重試保留 | 新版能，舊版不能 |
| 長文確認 | 操作 ID＋確認 ID（`claim_overcharge_confirmation`） | 一次分析 | run 列 | 確認的 TTL | 新版能 |
| 我幫你修、回覆微調（新版） | requestId＋input hash | 一次生成 | `settle_optimize_message_request` 帳本 | 7 天 | 能 |
| Coach（新版） | requestId | 一次正式建議 | `settle_coach_request` 帳本 | 24 小時 | 能 |
| 鍵盤回覆、鍵盤助手 | requestId | 一次生成 | 各自帳本 | 24 小時 | 能 |
| 新話題 | requestId | 一次生成 | `settle_new_topic_request` 帳本 | 24 小時 | 能 |
| 開場救星（兩段式） | session id | 一次生成 | `settle_opener_generation` 的 session 列 | 1 小時 | 能 |
| 開場救星（舊冪等版） | requestId | 一次生成 | `increment_usage_idempotent` 帳本 | 7 天 | 能 |
| 練習對話 | 練習 session id | 一個回合（同一輪續聊不再扣） | `practice_chat_sessions` 列 | 同一輪 | 能 |
| 練習提示（帶 request id） | 提示 requestId | 一次提示 | 提示帳本 | 照現有帳本 | 能 |
| 練習提示（沒帶 request id 的舊版） | 沒有 | — | — | — | 不能 |
| 其他走通用 `increment_usage` 的模式（例如 `my_message`，實作時逐一確認） | 目前沒有 | — | — | — | 補上操作 ID 之前不能 |
| 舊版 App 沒帶 requestId 的我幫你修、開場救星、Coach、鍵盤 | 沒有 | — | — | — | 不能（只扣本月） |
| coach-follow-up（現行 App 已不呼叫） | 沒有 | — | — | — | 不能 |

上線前，現行 App 的每一個付費功能都要落在「能」那幾列；還有功能只能走通用路徑的，就先補操作 ID，或接受那個功能只能用本月額度。

### 6.6 發現來源與對帳

1. **漏單發現**（T3 二選一）：
   - Apple App Store Server API 通知歷史（建議用於 iOS；`ONE_TIME_CHARGE` 2025-05-27 起正式可用）：抓 `ONE_TIME_CHARGE`、退款、撤銷。只涵蓋 Apple 嘗試送往 V2 端點的通知，每頁最多 20 筆；正式、沙盒分開存游標，區間重疊重跑。歷史紀錄是當時的狀態，結算前要再用 Get Transaction Info 查一次現況。沒查到通知不代表沒有付款；訂單年齡與通知日期分開看：老訂單今天才退款仍要結算，超出回溯範圍的舊訂單不能因此重新兌付。
   - RevenueCat 定期交易匯出：依更新版本增量重播。
   - 兩者都要能補跑斷檔、處理舊購買今天才退款或撤銷、跨日落檔。
2. **頻率**：每日批次；只承諾「下一個批次會處理（最晚隔天）」。待處理佇列（`pending_verification`、`pending_review`、未結算的比例）每小時重試，最多 3 次，之後用 Discord 營運通知交人工。若要承諾 30 分鐘內救回，另外加排程與告警。
3. **檢查**：錢包與流水的不變式、每筆訂單的收回不超過兌付、凍結超過 7 天的訂單。
4. 統計一律排除沙盒。

### 6.7 開關與測試身分

- `MESSAGE_TOPUP_SALES`：off／testers／on，沒設＝off，每次請求讀；只影響 `topupOffer.show`、`topupSalesEnabled`、`topup_intent`。
- 測試身分：`topup_test_identities`，經 Eric 核准後設定，包含 App Review 示範帳號。測試身分在正式環境真的付款：不進測試錢包，進受保護的真款待交付佇列（`topup_pending_review`，原因「測試身分真款」）並告警，由負責人完成可查證的交付或協助退款；還有真款沒處理時不能退役，停用帳號不等於真款已結案。
- 停賣：`sales_blocked_at`；停賣帳號 `show = false`、`topup_intent` 拒絕，餘額照用。

---

## 7. App（第二刀，R3）

### 7.1 商店與 RevenueCat（Eric 操作）

1. App Store Connect 建 5 個消耗型商品（ID 見 §6.1），不開「推廣 App 內購買項目」。
2. RevenueCat：加 5 個商品、2 個 offering（`topup_s`、`topup_e`）；App 用 ID 取 offering，**不能設成 current**（付費頁讀 `offerings.current`）；不掛 entitlement。
3. 確認 App Store 伺服器通知與 In-App Purchase Key、App Store Server API 金鑰（§1.5 第 4、7 點）。
4. Google Play（Android 公開版時）同樣建 5 個。

### 7.2 App 改動

| 檔案 | 改什麼 |
|---|---|
| `lib/core/services/revenuecat_service.dart` | 訂閱購買的回傳不變；新增加購購買方法，回傳 `CustomerInfo` 與 `PurchaseResult.storeTransaction.transactionIdentifier`。空字串＝沒拿到交易 ID，進「入帳中」，不能當成功或唯一鍵；依 ID 取兩個加購 offering |
| `lib/core/services/usage_service.dart` | `UsageData` 加 `purchasedBalance`；`canAfford`＝本月＋加購夠、而且今天夠；加抽另用只看本月的判斷；`checkAndDeduct`／`addUsage` 不再把整筆記進月已用，只做樂觀顯示，之後以伺服器的 `chargeBreakdown` 與剩餘數覆蓋 |
| `lib/features/subscription/data/providers/subscription_providers.dart` | `syncUsageFromServer` 收 `purchasedRemaining` 與 `walletVersion`；只用版本較大的快照覆蓋；回應沒有這個欄位時保留同一帳號上次的值；換帳號時清掉上一個人的餘額 |
| 各付費功能的請求（分析串流、開場救星、新話題、Coach、鍵盤、我幫你修、練習） | 第一次送出前產生並保存操作 ID，重試沿用；分析串流新增 `operationId` 參數 |
| `lib/features/subscription/domain/services/subscription_tier_helper.dart` | 判斷方案前先排除加購商品 ID |
| 新增 `lib/features/subscription/presentation/widgets/topup_sheet.dart` | 加購清單與確認窗 |
| `home_quota_strip.dart`、`quota_copy.dart`，以及分析、開場救星、新話題、Coach、練習室的額度不足畫面 | 依 `topupOffer`、`blockReason`、`nextAction` 顯示 |
| `lib/features/subscription/presentation/screens/settings_screen.dart` | 顯示加購餘額；D9 條件成立才顯示購買 |
| 刪帳確認頁與刪除中畫面 | 顯示加購餘額、待入帳交易與 §7.4 的說明；刪除中時顯示狀態 |
| 測試身分專用的退款請求入口（`beginRefundRequest`） | 給沙盒驗收用；只對測試身分顯示 |

### 7.3 購買流程

1. 顯示：`topupOffer.show` 為 true，或設定頁符合 D9。
2. 付款前呼叫 `topup_intent`（帶來源與 SKU）；伺服器重驗 D2 的全部條件，沒通過就關掉並說明原因（例：方案剛到期、這個包不屬於你目前的方案）。已經開著的清單、舊的 offering 也都要過這一關。
3. Apple 購買視窗成功：
   - 拿到非空的交易 ID → 呼叫 `topup_status` → 只看「這一筆」：已入帳就顯示這筆實際入帳的則數（已部分或全額退款時可能是 30 或 0，不是包裝上的 50）並更新額度列；還沒就顯示「購買完成，則數入帳中」，背景每幾秒查一次、最多 2 分鐘，之後交給 webhook 與對帳；重開 App 時再查還沒完成的交易。
   - 交易 ID 是空字串 → 直接顯示「入帳中」，交給 webhook 與對帳。
4. 不自動重送剛剛被擋的動作，讓使用者自己再按一次。
5. 取消：關掉、不提示錯誤。延後核准：「購買等待核准；核准後會處理入帳。」失敗：沿用 `purchase_error_message.dart` 的說法。
6. 沙盒且不是測試身分：「測試環境的購買不會入帳。」
7. 連買兩包、買完馬上花、webhook 先到：一律以交易鍵與伺服器的快照為準。

### 7.4 文案（Eric 可改字）

| 位置 | 文字 |
|---|---|
| 額度列（有加購時） | 本月剩 {X} 則・加購餘額 {Y} 則 |
| 本月不夠、可以加購 | 這次需要 {N} 則，目前可用 {A} 則（本月 {X}＋加購 {Y}）。 |
| Starter 內文 | 升級 Essential 每月 800 則額度；或先加購則數撐到下個月。 |
| Essential 內文 | 本月額度下個月 1 日早上 8 點恢復；需要的話可以先加購。 |
| 今天的額度不夠 | 照現有說法（先講什麼時候恢復） |
| 加購按鈕 | 加購 {N} 則・{商店的本地化價格} |
| 確認窗 | 加購 {N} 則額度・{價格}。本月額度用完後才會用到，不會過期；每日上限照舊。 |
| 成功 | 已加購 {這筆實際入帳的則數} 則 |
| 操作已過期（D14） | 這次的結果已經過期，請重新操作一次。 |
| 入帳中 | 購買完成，則數入帳中，稍後會出現在額度列。 |
| 等待核准 | 購買等待核准；核准後會處理入帳。 |
| 沙盒、不是測試身分 | 測試環境的購買不會入帳。 |
| 設定頁 | 加購餘額 {Y} 則（不會過期） |
| 練習室說明 | 練習對話每輪扣 1 則額度（最多 20 則角色回覆）；需付額度的提示每次另扣 1 則。 |
| 刪帳確認 | 你還有 {Y} 則加購額度。刪除後無法在 VibeSync 使用剩餘額度；待入帳的交易或退款可以聯絡客服（退款由 Apple 決定）。 |
| 刪除中 | 帳號刪除中，暫時無法使用。 |
| Free（有舊餘額） | 額度列照樣顯示加購餘額；沒有購買按鈕 |
| 鍵盤 | 本月額度用完了，請回 VibeSync App 查看。 |

- 價格一律顯示商店回傳的本地化價格，不寫死。
- 不承諾「升級後剩幾則」或「50 則一定能分析幾次」。

### 7.5 漏斗事件

`topup_offer_shown`、`topup_intent_rejected`、`topup_store_purchase_succeeded`（以交易 ID 去重）、`topup_granted`（伺服器確認兌付）、`topup_grant_pending`、`topup_purchase_failed`。「商店付款成功」「伺服器兌付」「退款與撤銷」分開看；退款與撤銷看伺服器帳本，不從 App 送。寫進 `docs/integrations/funnel-events-v1.md`。

---

## 8. 測試

### 8.1 資料庫（隔離的資料庫，真交易 smoke，比照 `docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh`）

- 扣費：合扣；加購不夠；今天不夠；`p_allow_purchased = false`；相容外殼不花加購；方案變了 RAISE `QUOTA_TIER_CHANGED`；刪除中 RAISE。
- 跨月、跨日：上個月用滿、加購 10，本月第一次扣 → 先歸零再扣本月，不動加購。
- 已用欄位是 NULL → 當 0，不誤扣加購；沒有訂閱列 → RAISE。
- 併發：加購只剩 1 則、兩個請求同時要 1 則 → 最多一個成功。
- 五個改簽名的函式與 10 支帳本函式：拆分寫進帳本、重播回同一份；`p_charge_quota = false` 不扣；練習同一輪後續不扣。
- 結算：§5.4 手算例 1–12 全部照表，並跟參考模型逐例比對；同一事件重送、webhook 與補帳各來一次、不同順序重放，結果都一樣；凍結以每單目標存量計；凍結期間扣用不動凍結；每次結算後檢查 `withheld + recovered + unrecovered = T`。
- 刪帳：用兩條連線製造交錯（付款程序先讀到「沒刪除」後停住 → 刪帳標記並抄墓碑 → 付款恢復），結果一定是被墓碑涵蓋或進待查區；第 5 步失敗後重試能接著完成；登入帳號已刪但沒寫 `completed` 時由排程補完；刪除完成後墓碑才生效、擋住重複兌付；取消刪除（第 5 步前）讓這批墓碑作廢，待查區的交易依查核兌付。
- 權限：一般使用者不能改錢包、訂單與 `subscriptions`。
- 加抽 `claim_practice_profile_draw` 不動錢包。

### 8.2 Deno

- 商品表與事件分流：`TRANSFER`（沒有 `app_user_id`，含匿名 ID、兩邊長度不同）不再回 400、不搬錢包；加購、已知訂閱（含 8 個舊 ID）、未知商品；未知商品的 `CANCELLATION` 不寫 cancelled。
- 四個伺服器端方案判斷遇到加購 ID 都不回方案。
- `decideTopupOffer` 的六個條件逐一測。
- `checkQuota`、`blockReason`、`nextAction`：月日都不夠時回 monthly 的 429 加 `wait_daily_reset`；成功回應的 `usage.quotaReason` 不變。
- `mapStreamChargeFailure` 分辨月、日、刪除中與功能；舊錯誤碼保留。
- 長文：第一次剛好用掉 20 則、回應斷線、同一確認重送 → 走重播不 429；只帶 ID 沒有伺服器紀錄 → 照常預檢。
- 查核：RevenueCat v2 查詢結果的專案、環境、購買者、商品對映、狀態不符時不兌付；空字串交易 ID 不查核；只查登入帳號、不用匿名候選。
- `topup_intent`：方案到期、SKU 不屬於目前方案、停賣、刪除中、testers 模式但不是測試身分 → 拒絕。
- 對帳：通知歷史或匯出的斷檔補跑、舊交易今天退款、超過回溯範圍的交易不自動兌付。
- `EXPIRATION` 與升級歸零都不動錢包；`tier_limits_parity_test.ts` 照舊通過。

### 8.3 Flutter

- 加購購買方法：交易 ID 正常、空字串、取消、等待核准、失敗。
- `UsageData` 與本地扣數不把加購記進月已用；舊快照不覆蓋新快照；回應缺欄位不抹掉餘額；換帳號會清掉。
- 各畫面依 `topupOffer`、`blockReason`、`nextAction` 顯示；Free 沒有購買入口；刪除中畫面。
- 付費頁仍讀 `offerings.current`，加購 offering 不影響付費頁。

### 8.4 必過案例（從正常入口跑，不能只單測扣費 SQL）

| # | 案例 | 唯一合格結果 |
|---|---|---|
| 1 | 月剩 3、加購 10、今天剩 7，分析扣 7 | 月 0、加購 6、今天 0；查得到「3＋4」；重送不再扣，回同一份拆分 |
| 2 | 月剩 0、加購 1，分別走串流一般建議、v2 需扣的「先別回」、v3 需扣的決策、練習第一輪、帶 request id 的練習提示 | 各只扣加購 1；練習同一輪續聊、已付款續看、原本免扣的結果都不扣 |
| 3 | 只剩 1 則，兩台裝置同時送 | 最多一個成功；另一個在 HTTP 與串流都看得出原因；失敗的 run 查得到狀態 |
| 4 | 第一次分析已扣費、手機沒收到 run id 就重送；Coach 同一操作第 25 小時再送 | 都不新增扣款；結果還在就重播，過期就回「操作已過期」；使用者主動的新操作用新的操作 ID |
| 5 | 同一操作 ID 換帳號、換功能、換內容或成本 | 拿不到別筆結果，也不扣費 |
| 6 | 沒有 request id 的舊練習提示，月剩 0、加購 50 | 不顯示加購、不動加購；同一功能帶操作 ID 的新版請求才能扣 |
| 7 | §5.4 手算例 1–12 | 每一例都只有一個結果，跟表一致；任何通知重放都不再增減 |
| 8 | 兩張同 SKU 的 intent，兩筆交易反序到達、其中一筆重送；回應延遲 | 兩筆各只結算一次；不錯發給別的帳號；舊的錢包快照不會把已花的額度顯示回來 |
| 9 | 延後核准（A 啟動、切到 B、核准、再登入 A）；webhook 與補帳同時到 | 拿不到可信歸屬就進待查；A 付的錢不會給 B；App 只對這筆交易顯示已入帳 |
| 10 | 付款程序先讀到「沒刪除」後停住，刪帳標記並抄完墓碑，付款才恢復；另測取消刪除 | 這筆交易不是被墓碑涵蓋，就是進了待查區，不會被刪光；取消後不會被這次的墓碑擋住 |
| 11 | 登入帳號已刪、還沒寫 `completed` 就中斷 | 伺服器排程補完，不需要使用者再登入 |
| 12 | 測試身分：沙盒買 50、再用真錢買 50，然後退款、退役 | 真錢那筆在受保護的待交付佇列，不進測試錢包；測試額度的退款與作廢不動真錢；還有真款沒處理時不能退役 |
| 13 | 名單外帳號用沙盒買 | 不兌付、錢包不動、正式營收不增加 |
| 14 | 月與日都不夠；今天剩 2 而分析要 7；加抽時加購很多 | 都不顯示加購；Essential 本月不足 20、加購 100 也不能加抽 |
| 15 | 訂閱到期變 Free、加購 50；跨日、跨月再用 | Free 有的功能可用加購；Free 的功能限制與每日 15 照舊；新月先用月額度 |
| 16 | 分析生成期間升級或降級 | 先重核功能權限，再用鎖內最新的方案與上限扣費 |
| 17 | 舊版長文、新版長文確認、確認後扣費失敗再重送、剛好用掉 20 則後斷線再重送 | 舊版封頂 10、新版 20；已交付的重播原結果、沒交付的照舊免扣重跑（限同一操作、限次數）；沒確認不扣；Free 每日 15 不能靠加購做 20 則的長文 |
| 18 | `TRANSFER`：A 轉給 B；RevenueCat 暫時查不到 | A 失去訂閱資格、B 得到，不被同步的「付費保留」擋住；查不到時待查；兩人的加購錢包都不搬 |
| 19 | 漏收 webhook、使用者之後再也不開 App | 下一個對帳批次找到並結算（或進待查） |
| 20 | 商品還沒上架、未知商品的取消事件、商店或補帳逾時 | 不顯示假價格、不假裝成功；未知取消不改訂閱；已付款可以用交易追查，超過時限有人接手 |

---

## 9. 驗收（Eric 實機）

前提：在隔離的環境先驗過 §8；販售開關 testers；用測試身分、但不在 `TEST_EMAILS` 的帳號（測試帳號不扣額度）；調整已用則數要先經 Eric 核准。

1. 測試身分（Starter）：本月用完 → 看到升級與加購；真實沙盒購買 50 則 → 兌付、額度列正確；合扣正確；今天不夠時沒有加購。
2. 測試身分（Essential）：只看到加購。
3. 非測試身分的帳號：看不到加購；硬用沙盒買也不兌付，並看到提示。
4. Free：任何地方都沒有加購。
5. 加抽：本月不足 20、加購足夠 → 仍是額度不足提示，沒有加購。
6. 沙盒退款（測試身分專用的退款入口）→ 訂單與錢包照 §5.4；把收到的真實事件原樣重送一次，不重做。
7. 開關改 off → 加購入口消失，已有的餘額照用。
8. 刪帳：測試身分刪帳的確認頁與刪除中畫面正確。

實機要拿到的證據：同一 SKU 真實沙盒購買兩次、A 等待核准時切到 B、退款後的權威狀態回查、停賣後仍交付、對帳來源真的找回一筆刻意漏掉的交易。商店無法穩定製造的亂序，用有來源的事件樣本回放驗結算；手算或樣本回放不算實機成功。

---

## 10. 上線順序

1. **拍板**：§1.1 → §1.2 → §1.3 → §1.4；§1.5 的事實先查清楚。
2. **隔離驗證**（§16 現在可以先做的事）：RevenueCat／Apple 的交易識別、商品對映、退款比例來源，用沙盒交易在隔離環境確認。
3. **盤點（migration 之前）**：唯讀列出正式資料庫所有呼叫 `increment_usage` 的函式、簽名與權限（`pg_get_functiondef`；讀正式資料要 Eric 核准），跟 §2.2 對齊；Edge 呼叫端盤點。兩份都放進審查封包。
4. **審查**：反證式預審＋非撰寫家族主審（R3）；正式 migration 逐檔請 Eric 核准。
5. **Migration**：照 `docs/shared-agent-rules.md` 的單檔程序（不用 `supabase db push`）。先證明新資料庫＋舊 Edge＋舊 App 能並存：分別打兩參數的舊呼叫與已帶上限的舊簽名，確認都只扣本月；套完唯讀驗證欄位、函式、權限與帳本版本。
6. **Edge 逐支部署、逐支驗證**，記下每支的回退版本：
   - 扣費路徑：analyze-chat（`--no-verify-jwt`）、practice-chat、coach-chat、coach-follow-up；keyboard-reply、keyboard-assist 不在通用部署流程，照各自的 runbook。
   - 入帳路徑：revenuecat-webhook（`--no-verify-jwt`）、sync-subscription、對帳排程。
   - delete-account（刪帳狀態機）與刪帳續跑排程。
   - Supabase secrets：RevenueCat 伺服器金鑰、App Store Server API 金鑰、墓碑 HMAC 金鑰。
   - 販售開關保持 off。
7. **App 第二刀**：條款與隱私權政策先在 `vibesync-web` 更新上線，再同步 repo 的鏡像 → build → 開關改 testers → 照 §9 驗收 → 送審（示範帳號是測試身分；審核備註寫明消耗型商品、只賣給付費方案、用完月額度才用、不過期）。
8. **開賣**：§16 放行條件 3 達成後，開關改 on。

---

## 11. 舊版 App 相容

- 舊版看不到也買不到加購；伺服器給舊版的回應只是多了欄位。
- 舊版沒帶 requestId 的路徑不能花加購（§6.5）；有加購餘額、只剩加購的人用舊版會被擋，要更新才用得到。只會比較嚴，不會多扣。
- 串流錯誤碼 `QUOTA_EXHAUSTED` 對舊版照舊。

---

## 12. 回退

- **停賣**：開關改 off（或 testers）。
- **App**：回退 build。
- **Edge**：開賣後不能退回不認得錢包的版本，否則會擋住已付款的則；要退就先停賣，保留預檢、扣費、兌付與結算的加購邏輯。入帳與結算路徑（webhook、補帳、對帳）在任何回退裡都要保留。
- **Migration** 不回退。

---

## 13. 要一起更新的文件

- `docs/decisions.md`：拍板後加 ADR。
- `docs/pricing-final.md`：換掉「加購訊息包（規劃中）」那一段。
- 條款：真相源是 `vibesync-web` 的 `terms/index.html`，改完再同步 `docs/legal/terms-of-service.md`。§4.4 退款寫部分退款、跨包收回、撤銷；§4.5 寫加購不過期、使用順序、每日上限、刪帳後無法使用。
- 隱私權政策：訂單、待查區、墓碑的保存目的、期限與權限。
- `docs/integrations/revenuecat.md`、`docs/app-review-submission-package.md`、`docs/testflight-regression-checklist.md`、`docs/migrations-ledger.md`、`docs/integrations/funnel-events-v1.md`。

---

## 14. 上線後看什麼（一律排除沙盒）

- 付費用戶撞到本月額度、而且今天還夠的比例；看到加購到兌付的轉換率。
- 加購的則：售出、已花、還沒用（分開記）。
- 商店付款成功到伺服器兌付的時間（P50／P95）；已付款未兌付、待查區的筆數。
- 退款、部分退款、撤銷的筆數；凍結中的訂單；沒收回的總數。
- 錢包與流水不一致的告警次數。
- Starter 加購過的人 30 天內升級的比例；「舊低價包會吃掉升級」這個假設也用同群升級率驗證。
- 流通中的加購餘額（已收款、還沒提供服務）。
- 每則實際成本：讀正式 `ai_logs` 要 Eric 授權；Coach、Follow-up、鍵盤要先補紀錄。

---

## 15. 這次不做／另案

- Free 購買、比 50 則更小的包、加購突破每日上限、加購用於加抽。
- 給使用者看的加購紀錄頁；管理端營收報表加加購收入。
- 自動續訂的加購方案、家人共享、網頁版購買。
- 依環境分開的錢包（要伺服器驗證每次請求來自哪個 build，例如驗 Apple 簽章）：這次用專用測試身分代替。
- **升級歸零競態（現有問題）**：webhook 先把方案升級時，同步看到同方案就不歸零。要的話另訂「升級一次性歸零」契約，兩種順序都測；在那之前文案不承諾升級後的數字。
- **Coach 成本**：每則約 NT$1.6，高於 Essential 方案內每則實收 NT$1.29。固定提示詞（`SYSTEM_PROMPT_BASE` 5,346 字＋固定結尾 1,143 字，以 JavaScript 字串長度計）沒開快取，另案評估。
- analyze 的額度預檢排在 `my_message` 功能閘之前（現狀）：這次只在判斷加購入口時考慮功能權限，不改預檢順序。

---

## 16. 放行條件與現在可以先做的事

**目前狀態（第三輪審查）**：隔離原型與測試設計放行；正式付款、扣費與資料庫 migration 未放行。Eric 確認 §1（含 D14）與 v2.2 的修訂後就凍結規格，交工程在隔離環境實作，順序：退款結算 → 扣費去重 → 刪帳競態測試 → 購買畫面。價格與文案已經定到「等商店後台確認」，不需要為價格或畫面再開一輪規格討論。

**現在可以先做**（不碰正式資料庫、不收款）：在隔離環境做原型，用沙盒交易驗證 RevenueCat／Apple 回傳的交易 ID、歸屬欄位、商品對映、退款比例來源；把 §5.4 的算法與手算例、§8.4 的必過案例寫成測試；查文件補齊 §1.5。

1. **規格可交付實作**：Eric 確認 §1.1–§1.3 與 D14；§5.4 的每個退款情境都能手算出唯一結果；§6.5 每個付費功能都有操作 ID、收據涵蓋範圍與重播行為；RevenueCat／Apple 的交易識別與商品對映已在隔離環境驗證。
2. **可以進 TestFlight 收款驗收**：隔離資料庫的真交易測試通過，涵蓋 §8.4 全部案例（含刪帳交錯、測試身分真款、同 SKU 多張 intent）；付款成功但回應遺失仍查得到收據；delete-account 與續跑排程已部署並驗證；沙盒退款入口已做好。
3. **可以正式開賣**：五個商店商品與價格點、抽成、對帳資料來源、通知與金鑰的實際狀態都確認；有 §9 列的實機證據；停賣後仍能交付已付款的訂單。價格依是否加入小型企業計畫選 D1a 或 D1b；D1c 只在 Eric 接受成本上升時可能虧損後才採用。

---

## 附錄 A：成本試算的算法與資料來源

| 項目 | 數字 | 來源 |
|---|---|---|
| Sonnet 5／5.5 單價 | 輸入 US$2、輸出 US$10（每百萬 token）；5.5 快取寫 2.5、讀 0.1 | `supabase/functions/_shared/model_pricing.ts` |
| v3 分析提示詞 | 讀局面 3,289 字、寫卡 5,174 字（預設開關，JavaScript 字串長度） | 本機呼叫 `readSystemPrompt()`、`writeSystemPrompt()` 量的 |
| v3 每次分析 | 快取沒命中約 US$0.035、命中約 US$0.014；對話每多 1,000 字約 +US$0.004 | 23 個內建案例（`analyze-chat/testdata/guide_v3_replay_fixtures.json`）；輸入每字 1 token、輸出每字 0.75 token，每次呼叫另加 200 token 思考 |
| 輸出 token／可見字 | 約 0.63（Sonnet 5.5、effort low，含思考） | `tools/analyze-v2-blackbox/out/2026-10-02-e2e/records.json` |
| v2 每次分析（對照） | US$0.073 | `tools/analyze-v2-blackbox/out/2026-10-02-e2e/summary.md` |
| 截圖辨識 | 每張約 US$0.0075 | `docs/plans/2026-06-12-ocr-golden-set-design.md` |
| 分析的其他呼叫 | 對象記憶（Haiku 5.5）約 US$0.001；重試與備援 +5% | `analyze-chat/guide_v3/model_calls.ts` |
| 開場救星、新話題生成 | 每次 US$0.010–0.012 | `docs/reviews/2026-10-12-opener-newtopic-sonnet55-blackbox.md` |
| Coach | 固定提示詞 6,489 字（`SYSTEM_PROMPT_BASE` 5,346＋固定結尾 1,143）＋社交知識（知識庫全部約 1,700 個中文字，每次只選一部分）＋脈絡；沒開快取；輸出上限 1,200 token；語意審核約 US$0.009；估每次正式建議 US$0.049（含 12% 重試、平均 0.5 次免費釐清） | `supabase/functions/coach-chat/prompts.ts`、`generation.ts`、`semantic_critic.ts`、`_shared/social/knowledge_registry.ts` |
| 練習對話 | 一輪約 12 則 DeepSeek 回覆（每則 US$0.0006–0.0011）＋1 次免扣檢討（約 US$0.015）；最壞 20 則走 Haiku（每則約 US$0.002）＋3 次檢討 | `tools/practice-agency-eval/README.md`、`supabase/functions/practice-chat/cost_fuse.ts` |
| 練習提示 | Sonnet 單發約 US$0.005–0.02；取 US$0.012（含部分預取沒用到的浪費）；每次扣 1 則 | `docs/plans/2026-07-22-hint-single-shot-redesign-design.md`、`practice-chat/hint_prefetch.ts` |
| 匯率、稅、平台費 | US$1 ≈ NT$32；營業稅 5%（含在售價內）；Apple 15%／30%；RevenueCat 1%（超過門檻才收） | 假設 |

- 沒有讀正式 `ai_logs`，成本沒有樣本可以校正；§3.2 的用法比例與 B＋30% 都只是假設區間。
- §3.5 比較「加購每則實收」與「訂閱每則實收」時不用成本，結論只看抽成與價格。

---

## 附錄 B：第一輪實作前審查（2026-11-05）處理紀錄

審查檔：`VibeSync_Message_Topup_Preimplementation_Review_2026-11-05.md`（結論 BLOCKED）。

| # | 審查發現 | 核實結果 | 處理 |
|---|---|---|---|
| 1 | 漏 v2 串流 RPC；練習首輪 2 參數；練習讀額度 RPC 沒有加購欄位 | 成立；repo 盤點共 5 支 2 參數 | §2.2、§5.2、§5.3 |
| 2 | 今天不夠也推加購；加抽共用 429；功能閘在額度檢查之後 | 成立 | §4.1、§6.3 |
| 3 | 退款先後、部分退款、撤銷、鎖序、跨包、停賣欄位 | 成立 | R1–R4、§5.4 |
| 4 | 交易身分不一致；匿名 ID；App 拿不到交易 | 成立 | T1–T4、§6.2、§7.2 |
| 5 | 沙盒點數進正式錢包；開關與驗收順序矛盾 | 成立 | W1、D11、§6.7、§9、§10 |
| 6 | 刪帳先刪餘額與憑據 | 成立 | X1、§5.5 |
| 7 | 串流錯誤、收據、Flutter 本地路徑、長文例外 | 成立 | §6.3–§6.5、§7.2 |
| 8 | 定價反例與前提 | 部分成立：數字正確；加入小型企業計畫時原結論成立，所以改成有條件並提供 D1b、D1c | §3、D1 |
| 二 | 購買資格、事件隔離、資料庫安全、部署順序、文案、對帳 | 成立；「改用『點』」不採納 | §1.3、§5.6、§6.1、§10 |
| 三 | 驗收案例與拍板順序 | 採納 | §1、§8.4 |

---

## 附錄 C：第二輪最終審查（2026-11-05）處理紀錄

審查檔：`VibeSync_Message_Topup_v2_Final_Review_2026-11-05.md`（結論：正式付款與扣費實作仍 BLOCKED）。每一條都對照 `036bf88` 的程式核實；外部說法能查的查了。

| # | 審查發現 | 核實結果 | v2.1 處理 |
|---|---|---|---|
| 1 | 先收到部分退款再收到購買，撤銷後只補「實際收回」會少發；沒兌付的訂單收到退款會扣到別包；比例格式；比例不明不該凍結別的訂單；要有獨立的事件紀錄與權威狀態 | **成立**。照 v2 §5.4 字面推演確實如此 | R1–R3、T4、§5.1、§5.4（收斂與手算例） |
| 2 | 測試名單上的帳號，測試版與正式版的額度混在一起 | **成立**。v2 的錢包只以 `user_id` 為鍵 | W1（專用測試身分）、§6.7、§8.4 #7 |
| 3 | 4 參數相容外殼能花加購卻沒有收據；收據保留 30 天與流水唯一鍵衝突；收據要分帳號與功能並綁內容；鎖內方案；長文重送會先被預檢擋 | **成立**。`analyze_chat_handler.ts` 第 1291 行的月預檢比第 1466–1554 行的確認查核早；coach-follow-up 直接扣費（現行 App 已不呼叫）。各帳本的重播期限：我幫你修 7 天、Coach／鍵盤／新話題 24 小時、兩段式開場 1 小時 | §5.2（外殼不花加購、`p_expected_tier`）、§5.3、§6.3、§6.5 |
| 4 | 歸屬與對帳要落到可用的 API；`purchases_flutter 9.13.1`；TRANSFER 會被 400；漏單要有獨立發現來源；退款比例的來源 | **成立**。`pubspec.lock` 鎖 9.13.1，`StoreTransaction.transactionIdentifier` 缺值時是空字串（已讀 SDK 原始碼）；webhook 在分流前對缺 `app_user_id` 回 400；RevenueCat v2 有 `store_purchase_identifier` 查詢、購買物件不帶商店 SKU；TRANSFER 範例沒有 `app_user_id`；Apple 有 `ONE_TIME_CHARGE` 通知與通知歷史。RevenueCat 文件本身這個 session 連不到，細節列在 §1.5 | T1–T4、§6.1、§6.2、§6.6、§7.2、§7.3 |
| 5 | 刪帳：寫墓碑與刪登入帳號之間的時間差；刪除中進單；客服查不到晚到的付款；墓碑期限與回溯範圍 | **成立** | X1、§5.1、§5.5、§10 |
| 價格 | D1b 門檻（Starter 2.3945、Essential 1.9633）；Essential 300 則包只比訂閱多 NT$0.0022 | **成立**（重算一致） | D1b 說明 |
| 價格 | 練習提示每次另扣 1 則，v2 把它算在一輪裡 | **成立**（`hintRecordPolicy`）。重算後各用法成本都下降：A 0.40→0.37、B 0.96→0.89、C 1.35→1.19 | §3.1、§3.2、§3.5、D13、§7.4 |
| 價格 | 「C 用法加購也不會變正」與表格矛盾；壓力測試 | **成立**。審查的「D1c 300 則包在 B＋30% 下 −16.4%」是用 v2 的舊成本 0.96 算的；用修正後的成本重算約 −8%，結論（可能虧損）不變 | §3.5 |
| 價格 | 「發行＝兌用」要分開記；「吃掉升級」是待驗證假設 | **成立** | §3.3、§3.6、§14 |
| 欄位 | 新的 `quotaReason` 跟成功回應的 `usage.quotaReason` 撞名；付款前重驗 SKU 是否屬於目前方案 | **成立**（`stream_flow.ts` 的成功回應已有 `quotaReason`） | §6.4（`blockReason`、`nextAction`）、D2、§7.3 |
| D12 | ADR #19 沒有禁止全產品用「點」 | **成立**（原文是分析預覽沿用「則」、否決「枚／Token」） | D12 |
| 放行 | 三層放行條件；可以先做隔離原型與反例測試 | **採納** | §16 |

---

## 附錄 D：第三輪最終審查（2026-11-05）處理紀錄

審查檔：`VibeSync_Message_Topup_v2_1_Final_Review_2026-11-05.md`（結論：隔離原型與測試設計放行；正式付款、扣費與資料庫 migration 仍未放行）。每一條都對照 `036bf88` 的程式核實；退款算法另外寫成參考模型逐例驗算。

| # | 審查發現 | 核實結果 | v2.2 處理 |
|---|---|---|---|
| 1 | 退款公式：比例變小時先拿沒收回去抵；之後有錢會再追扣；比例不明時重複通知會多凍；查不到權威狀態時改用事件時間會倒退 | **成立**。照 v2.1 §5.4 正文推演確實如此，而且正文跟它自己的手算例 4 互相矛盾。審查提出的算法用參考模型驗算：花 40 後全退再改 10% 補 5、撤銷補 10、另買的 B 包仍有 50、重複通知只凍 50，全部符合 | R1、R2、§5.1、§5.4 |
| 2 | 第一次串流沒收到 run id 就重送會重扣 | **成立**。pending run 的 id 由資料庫產生，只放在第一個 `analysis.started` 事件；App 只有續看時才帶 `analysisRunId` | §5.3（`operation_id`）、§6.5、§7.2 |
| 2 | 帳本過期後同一 ID 會重新扣 | **成立**。Coach 的 claim 先刪同帳號同 ID 超過 24 小時的舊列再新增，鍵盤回覆同樣。審查建議的「過期回已處理或已過期」會改掉 ADR #22「逾期視為新請求」，所以列成 D14 請 Eric 決定 | D14、§5.1、§6.5 |
| 2 | 舊練習提示沒有 request id 也會扣；長文重送會重新生成 | **成立**（`record_practice_hint` 允許正式提示不帶 `p_request_id`；`analyze_chat_handler.ts` 第 1538–1565 行判定重送時扣 0 但照常分析） | §5.3、§6.3、§6.5 |
| 2 | 舊 Edge 的結算本來就帶上限 | **成立**（`coach-chat/billing.ts` 呼叫 `settle_coach_request` 時已傳 `p_monthly_limit`、`p_daily_limit`） | §5.3、§5.7、§10 |
| 3 | 刪帳與兌付沒有共用鎖，交錯會漏單；沒有伺服器續跑 | **成立**（先讀後寫的競態） | X1、§5.2、§5.5、§8.1 |
| 4 | 測試身分的真錢交易與退役作廢互相衝突 | **成立** | W1、§6.7、§8.4 #12 |
| 5 | 流水缺錢包欄位、缺 intent 表、商品對映的權限、快照版本 | **成立** | T2、§1.5、§5.1、§6.2、§6.4 |
| 查證 | `ONE_TIME_CHARGE` 2025-05-27 起正式可用 | **成立**（Apple 更新紀錄） | §1.5、§6.6 |
| 查證 | 通知歷史正式 180 天、沙盒 30 天 | **這個 session 查不到**，列為實作前確認 | §1.5 |
| 查證 | TRANSFER 轉出方不能套用同步的付費保留 | **成立**（`sync-subscription/index.ts` 的 `paid_tier_free_snapshot_guard`） | §2.3、§6.1、§8.4 #18 |
| 價格 | B 約 NT$0.8935、B＋30% 約 NT$1.1616；Essential 300／490 在 30% 壓力下約 −8.30%；D1b 300／590 約 +10.05% | **成立**，跟 v2.1 四捨五入後的表一致，價格表不用重做 | — |
| 案例 | 取代 §8 的新增案例 | **採納** | §8.4 |
| 建議 | 修訂確認後凍結規格；隔離實作順序：退款 → 去重 → 刪帳競態 → 購買畫面 | **採納** | §16 |
