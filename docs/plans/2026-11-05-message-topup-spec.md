# 加購則數實作規格 v2：付費方案用完月額度後單買則數（2026-11-05）

> **狀態**：提案 v2，尚未實作。依 2026-11-05 實作前審查（結論 BLOCKED）修訂，逐條處理見附錄 B。拍板照 §1 的順序：先定錢包環境、退款與刪帳政策，再定交易驗證與對帳，接著凍結扣費路徑與回應格式，價格最後定。商店與 RevenueCat 設定、正式資料庫 migration、Edge 部署與每次推送都要另外核准。
> **基準**：`036bf88`（origin/main）。文中的程式位置都以這個 commit 為準。
> **範圍**：Starter、Essential 用完本月額度後，用 App 內購買（消耗型商品）加購則數；加購錢包的發放、扣用、退款、退款撤銷、刪帳、對帳、顯示與文案。
> **不動**：三個方案的月費、月／日額度、各功能扣幾則、Free 的權益、加抽翻牌規則（ADR #60）、長文確認的既有免扣例外（§6.4）。
> **風險等級**：R3（付款、扣費 RPC、資料庫 migration、Edge 回應格式、App 內購買、刪帳）。照 `docs/shared-agent-rules.md`：反證式預審＋由沒寫這批程式的模型家族主審；正式 migration 要 Eric 逐檔核准。
> **撰寫**：Claude（Anthropic）。

### v1 → v2 修了什麼

| v1 的問題（審查指出，已對程式核實） | v2 |
|---|---|
| 漏了 `charge_stream_analysis_run_v2` 與 `commit_practice_chat_turn` 兩條扣費路徑，還把練習對話誤列為「有傳上限」 | §2.2 列出全部 5 個沒傳上限的函式；新扣費函式與逐支改簽名（§5.2、§5.3） |
| 練習室讀額度的 RPC 讀不到加購 | 新增讀取 RPC 版本（§5.3） |
| 今天的額度不夠時也推加購；加抽共用同一個 429，會誤推 | 加購入口只在「買了這次就做得成」時出現（§4.1） |
| 退款先到後到、部分退款、退款撤銷、跨包扣回都沒定義 | 退款狀態機：凍結、結算、撤銷回補（§5.4），政策 R1–R4 |
| webhook 與同步用不同的 ID，可能入帳兩次；同步接受匿名 ID | 統一交易鍵、只認登入帳號，對不上就顯示「入帳中」交給對帳（§6.2） |
| 沙盒點數進正式錢包；開關與驗收順序互相矛盾 | 測試名單隔離＋三段開關 off／testers／on（W1、§6.5） |
| 刪帳會先刪掉餘額與去重憑據 | 錢包改掛 `auth.users`；刪帳前寫不能回推帳號的交易墓碑（§5.5） |
| 串流、App 本地扣數、重試、長文確認沒處理 | 統一回應格式與扣費收據、App 本地路徑規則（§6.4、§7.2） |
| 「每包都不輸訂閱」在沒加入 Apple 小型企業計畫時不成立 | 改成有條件的結論，提供兩套價格（§3.5、D1） |
| 「升級後本月立刻重算為 800 則」不可靠 | 文案不承諾數字（§7.4）；webhook 與同步的歸零競態另案（§15） |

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
- **加抽翻牌不能用加購。**
- **沙盒購買只對測試名單入帳**；販售開關分 off／testers／on 三段。
- 分兩刀上線：第一刀伺服器與資料庫（開關 off）；第二刀 App（先 testers，送審通過後才 on）。

---

## 1. 拍板順序與決策（Gate：請 Eric 確認）

### 1.1 第一批：錢包環境、退款、刪帳

| # | 決定（建議） | 理由 |
|---|---|---|
| W1 | **測試名單隔離**：沙盒（TestFlight、App Review）購買只對「加購測試名單」上的帳號入帳；名單外的帳號用沙盒購買只記帳、不入帳，App 提示「測試環境的購買不會入帳」。App Review 的示範帳號要在名單上 | TestFlight 購買不收錢；名單外的真實帳號若能入帳，就能在測試版免費買、在正式版花。要可靠分辨每次扣用來自哪個 build 得另外驗 Apple 簽章，這次不做，所以隔離做在帳號上 |
| R1 | **退款從帳戶的加購總餘額扣回**（不分哪一包），扣到 0 為止、餘額不會變負，扣不到的記為差額；條款寫明並提供客服申訴管道。替代案：只追回那一包沒用掉的部分（要追蹤每包消耗，工較大） | 虛擬幣常見做法、實作單純；Apple 的部分退款已經依消耗比例計算 |
| R2 | **部分退款按比例扣回**：扣回則數＝無條件捨去（那包則數 × 退款比例）。拿不到比例時先凍結、查到再結算，不推定全退 | Apple 支援消耗型商品按比例退款（`revocationType` 為 `REFUND_PRORATED`，比例在 `revocationPercentage`） |
| R3 | **退款撤銷要回補**：回補那次退款實際扣回的則數，差額紀錄一併撤銷；同一事件重送不重做 | Apple 規定退款撤銷（`REFUND_REVERSED`）後要恢復之前收回的內容；RevenueCat 有對應事件 |
| R4 | **人工停賣**：錢包有停賣欄位；停賣的帳號看不到、也不能開始購買，已有的合格餘額照用 | v1 只寫「人工停用」，沒有實際欄位 |
| X1 | **刪帳**：確認頁顯示目前加購餘額與「會一併作廢」；刪帳中斷時錢包不能先消失；刪帳後才到的付款不入帳，進客服／退款佇列；保留不能回推帳號的交易墓碑 400 天，防止重複入帳 | 現行刪帳先刪 `subscriptions`、`users`，最後才刪登入帳號（`delete-account/index.ts`），中途失敗會「帳號還在、點數先沒了」 |

### 1.2 第二批：交易身分與對帳

| # | 決定（建議） |
|---|---|
| T1 | 交易鍵＝環境＋商店＋商店交易 ID（字串）；另存 webhook 事件 ID。webhook 與補帳查詢都要拿到同一個商店交易 ID 才入帳；對不上就顯示「入帳中」、交給對帳工作，不用時間、金額或前後餘額猜 |
| T2 | 只把交易入帳給 RevenueCat 交易上的登入帳號（Supabase user id），不接受 App 帶來的匿名 RevenueCat ID；同一交易鍵出現在不同帳號或商品上就停下告警 |
| T3 | 每天跑對帳：已付款未入帳、退款待結算、錢包與流水不一致；超過重試上限就通知人工接手 |

### 1.3 第三批：產品規則

| # | 決定（建議） | 理由 |
|---|---|---|
| D2 | 只有當下有效的 Starter／Essential、沒被停賣的帳號看得到、開始得了購買（App 付款前先問伺服器，§6.2）。已經付款的交易一律依交易兌付。D2 是「官方入口的限制」，擋不住所有過期或外部入口，所以兌付不看入口 | 收了錢一定要給 |
| D3 | 先扣本月額度，不夠的部分扣加購；可以合扣 | 月額度會歸零、加購不會 |
| D4 | 每日上限照舊（Free 15、Starter 50、Essential 120），加購的則也算在內 | 成本保險絲；也保留 Starter 升級的理由 |
| D5 | 加抽翻牌只扣本月額度，不能用加購，也不顯示加購入口 | 用真錢買的則去抽，等於付費轉蛋 |
| D6 | 加購的則不過期；跨月、換方案都保留；訂閱到期變 Free 後還能用在 Free 有的功能（Free 的功能限制與每日 15 則照舊），只是不能再買 | App Store 審核準則 3.1.1 |
| D9 | 入口：各功能的額度不足畫面＋設定頁。設定頁只在本月額度用完、今天的額度還有時才顯示購買，跟「用完月額度後才買」一致。Starter 升級在前、加購在後；Essential 只有加購 | 跟原始需求一致 |
| D11 | 販售開關 `MESSAGE_TOPUP_SALES`：off（都不賣）／testers（只賣測試名單）／on（賣給所有付費方案）。只管「顯示與開始付款」，不管兌付 | 送審時只開給示範帳號；出事時不用出 build 就能停賣 |
| D12 | 單位維持「則」（ADR #19 決定不用「點」或「Token」）。文案寫「則額度」，練習室寫明「一輪扣 1 則額度（一輪最多 20 則回覆）」，不暗示 50 則等於 50 次對話 | 審查建議改成「點」；這跟 ADR #19 衝突，改單位要 Eric 另外決定 |

### 1.4 第四批：價格（等 §1.5 確認後才定）

| # | 決定 |
|---|---|
| D1a | 已加入小型企業計畫：Starter 50 則 NT$120、150 則 NT$330；Essential 50 則 NT$90、150 則 NT$250、300 則 NT$490 |
| D1b | 沒加入，而且要求加購每則實收不低於滿一年的訂閱：Starter 50 則 NT$120、150 則 NT$360；Essential 50 則 ≥ NT$99、150 則 ≥ NT$295、300 則 ≥ NT$590（取不低於門檻的可售價格點） |
| D1c | 沒加入，但接受比訂閱低的毛利：沿用 D1a，成功條件改成「每一包在 A、B 用法下毛利為正」 |

### 1.5 拍板前要確認的事實

1. 有沒有加入 App Store 小型企業計畫：消耗型商品抽 15% 還是 30%；沒加入時訂閱第 1 年 30%、滿一年 15%。
2. 台灣可售價格點（NT$90／99／120／250／295／330／360／490／590）與兩個季繳實價。
3. RevenueCat 的實際方案與月追蹤營收（1% 只在超過門檻後才收）。
4. RevenueCat 偵測消耗型商品退款的設定：App Store 伺服器通知有沒有轉給 RevenueCat、In-App Purchase Key（`docs/integrations/revenuecat.md` 記 `SF836SBCKL` 已上傳）。
5. RevenueCat 能不能提供：退款比例、退款撤銷事件，以及可以對上 webhook `transaction_id` 的商店交易 ID。v1 的 `non_subscriptions` 官方文件只列 `id`、`is_sandbox`、`purchase_date`、`store`；v2 有 customer purchases 清單。補帳查詢要用伺服器金鑰（secret key，最小權限）。
6. 延後核准（Ask to Buy）完成時，RevenueCat 把交易算給哪個帳號：購買當時的帳號，還是核准後當下登入的帳號。

第 4–6 點這個 session 查不到（`www.revenuecat.com` 不在網路白名單內），實作前要查文件確認。

---

## 2. 現況（以程式為準）

### 2.1 額度、扣費與讀取

| 項目 | 程式位置 | 現值 |
|---|---|---|
| 月／日額度 | `_shared/quota.ts`、`analyze-chat/analyze_chat_handler.ts`、`sync-subscription/index.ts`（三份由 `tier_limits_parity_test.ts` 鎖住） | Free 30／15、Starter 300／50、Essential 800／120 |
| 扣費 | `increment_usage`（`20260702120000_increment_usage_atomic_quota.sql`） | 鎖 `subscriptions` 列；有傳上限才在鎖內複檢；沒有訂閱列就靜默不扣；回傳 VOID；鎖內不做換日換月 |
| 已用欄位 | `00001_initial_schema.sql` | `monthly_messages_used`、`daily_messages_used` 允許 NULL（有 DEFAULT 0、沒有 NOT NULL） |
| 換日換月 | Edge `applyResetsIfNeeded`＋CAS；練習室 `prepare_practice_subscription_usage` 在鎖內做 | UTC 換日（台灣早上 8 點），兩邊語意相同 |
| 預檢順序 | `_shared/quota.ts` `checkQuota`；analyze-chat 自己的預檢 | 先月後日；analyze 的額度預檢在 `my_message` 的 Essential 功能閘之前 |
| 共用 429 | `buildQuotaExceededPayload` | 加抽翻牌（`practice-chat/draw_handler.ts`）也用它 |
| 串流扣費失敗 | `analyze-chat/stream_charge_failure.ts`（v2、v3 共用） | 月、日不足都變成 `QUOTA_EXHAUSTED`，分不出原因 |
| 串流 run | `guide_v3/stream_flow.ts` | 先建 pending run；扣費失敗時標成 failed，run 會留著 |
| 長文確認 | `analyze-chat/overcharge_claims.ts` | 確認後扣費失敗，重送走「已確認」、扣 0（刻意偏向使用者） |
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
| Edge 直接呼叫的 5 處：`analyze_chat_handler.ts`、`opener_charge.ts`、`coach-chat`、`coach-follow-up`、`keyboard-reply` | | 是 | |

- 加抽翻牌 `claim_practice_profile_draw` 自己直接加月／日已用，不經 `increment_usage`。
- 練習室讀額度靠 `prepare_practice_subscription_usage`，只回方案、月／日已用、兩個重置時間（`20260801150000`）。
- repo 的 migration 帳本有歷史漂移，正式資料庫要另外唯讀盤點（§10）。

### 2.3 訂閱事件、身分與 App

| 項目 | 程式位置 | 現值 |
|---|---|---|
| 一次性購買事件 | `revenuecat-webhook/index.ts` | `NON_RENEWING_PURCHASE` 只記 log |
| 取消事件 | `revenuecat-webhook/subscription_update.ts` | 認不出商品也會退回目前方案，寫 `status = cancelled`、到期日與商品資訊 |
| 商品 ID 換方案 | `revenuecat-webhook/tiers.ts`、`sync-subscription/index.ts`、`analyze-chat/revenuecat_reconciliation.ts`、`_shared/quota.ts`、App `subscription_tier_helper.dart` | 都看 ID 含不含 `essential`／`starter` |
| 訂閱商品 | `docs/integrations/revenuecat.md` | 4 個現行 ID＋8 個舊 ID |
| 升級歸零 | webhook 升級只寫方案；`sync-subscription/usage_reset.ts` 只在看到方案改變時歸零 | webhook 先到時不會歸零（Starter 用了 300 升級後，可能只剩 500） |
| 同步身分 | `sync-subscription/revenuecat_identity.ts` | 接受 App 帶來的匿名 RevenueCat ID 當第二個查詢對象 |
| webhook 身分 | `revenuecat-webhook/index.ts` | 匿名 ID 直接略過；已刪除的帳號記錄後略過 |
| App 購買 | `lib/core/services/revenuecat_service.dart` | 只回傳 `CustomerInfo`，丟掉這筆交易 |
| App 付費頁 | `lib/features/subscription/data/providers/subscription_providers.dart` | 讀 `offerings.current` |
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
| 練習室一輪 | 固定 1 則（一輪最多 20 則回覆、5 次提示、3 次檢討） | | 0.040（最壞 0.185） | 1.3（最壞 5.9） |
| 開場救星 | 固定 3 則 | | 0.030 | 0.32 |
| 新話題 | 固定 3 則 | | 0.011 | 0.12 |
| 鍵盤、我幫你修 | 固定 1 則 | | 0.015 | 0.5 |
| 加抽翻牌 | 20 則，只扣本月額度 | | ≈ 0 | ≈ 0 |

- 圖片張數只影響截圖辨識成本（每張約 US$0.0075），不決定則數。
- 分析的成本大多是固定的；扣 1 則的動作每則最貴。

### 3.2 三種用法（假設，沒有正式樣本）

| 用法 | 怎麼花則 | 每則成本 |
|---|---|---|
| A 分析為主 | 八成花在分析（每次約 7 則）、Coach 8%、練習 4%、開場與新話題 6%、鍵盤 2% | NT$0.40 |
| B 教練重度 | 分析 40%、Coach 45%、練習 10%、鍵盤 5% | NT$0.96 |
| C 幾乎只用 1 則的動作 | Coach、練習一輪、短分析各三分之一 | NT$1.35 |

用正式 `ai_logs` 校正要 Eric 授權；Coach、Follow-up、鍵盤目前沒寫 `ai_logs`，要先補紀錄。

### 3.3 方案內每則

實收＝售價 ÷ 1.05（營業稅）×（1 − Apple 抽成）− 售價 × 1%（RevenueCat；只在超過月追蹤營收門檻後才收，這裡保守算進去）。

| 方案（月繳） | 售價每則 | 實收每則（15%） | 實收每則（30%） |
|---|---|---|---|
| Starter NT$590／300 則 | 1.97 | 1.57 | 1.29 |
| Essential NT$1,290／800 則 | 1.61 | 1.29 | 1.06 |

- 分母是「發行的則數」。會買加購的人本月額度已經用完，對他們來說發行＝實際使用。全體訂閱者平均沒用完，按實際使用算的每則實收會更高（例：用了 80%，Essential 每則 1.29 ÷ 0.8 ≈ 1.61）。所以 §3.5 比的是「同一個用完額度的人」。
- 季繳不比「月繳 × 3」貴時，加購每則一定高於季繳每則。

### 3.4 定價規則

1. **加購每則實收不低於同方案訂閱每則實收**（同一個用完額度的人、同樣的費用條件）。D1a 在加入小型企業計畫時成立；沒加入時要用 D1b 才成立，或選 D1c 改成功條件。
2. **Starter 加購要貴過升級的邊際價**：兩個月繳方案標價差 NT$700、額度差 500 則，每則約 1.40。Apple 的同群組升級立即生效、按比例退還舊方案沒用到的期間，當下實際付多少依 Apple 計算，所以不對使用者承諾「再付 700 就好」。
3. **Essential 每則比 Starter 便宜**：D1a 約 25%、D1b 約 18%。

### 3.5 毛利試算

加入小型企業計畫（全部抽 15%）：

| | 售價/則 | 實收/則 | A | B | C |
|---|---|---|---|---|---|
| Starter 方案內 | 1.97 | 1.57 | 75% | 39% | 14% |
| Essential 方案內 | 1.61 | 1.29 | 69% | 26% | −5% |
| Starter 加購 50（NT$120） | 2.40 | 1.92 | 79% | 50% | 30% |
| Starter 加購 150（NT$330） | 2.20 | 1.76 | 77% | 45% | 23% |
| Essential 加購 50（NT$90） | 1.80 | 1.44 | 72% | 33% | 6% |
| Essential 加購 150（NT$250） | 1.67 | 1.33 | 70% | 28% | −1% |
| Essential 加購 300（NT$490） | 1.63 | 1.31 | 69% | 26% | −3% |

沒加入（訂閱第 1 年 30%、滿一年 15%；加購一律 30%）：

| | 售價/則 | 實收/則 | A | B | C |
|---|---|---|---|---|---|
| Starter 方案內（第 1 年／滿一年） | 1.97 | 1.29／1.57 | 69%／75% | 26%／39% | −5%／14% |
| Essential 方案內（第 1 年／滿一年） | 1.61 | 1.06／1.29 | 62%／69% | 9%／26% | −27%／−5% |
| D1a Starter 加購 50／150 | 2.40／2.20 | 1.58／1.44 | 75%／72% | 39%／34% | 14%／7% |
| D1a Essential 加購 50／150／300 | 1.80／1.67／1.63 | 1.18／1.09／1.07 | 66%／63%／63% | 19%／12%／10% | −14%／−23%／−26% |
| D1b Starter 加購 150（NT$360） | 2.40 | 1.58 | 75% | 39% | 14% |
| D1b Essential 加購 50（NT$99） | 1.98 | 1.30 | 69% | 26% | −4% |
| D1b Essential 加購 150（NT$295）／300（NT$590） | 1.97 | 1.29 | 69% | 26% | −5% |

- 加入小型企業計畫（D1a）：每一包在每種用法下，每則實收與毛利都不低於同方案訂閱。
- 沒加入：D1a 的 Essential 三包每則實收（1.07–1.18）低於滿一年的 Essential 訂閱（1.29），B 用法毛利只剩 10–19%。要打平，Essential 每則至少約 1.9633（300 則約 NT$589）、Starter 至少約 2.3945（150 則約 NT$359）；這就是 D1b。
- C 用法在 Essential 方案內本來就是負的，加購也不會變正；要處理的是 Coach 的成本（§15）。
- 比較兩邊的每則實收不涉及成本估計；成本只影響毛利的絕對值。

### 3.6 為什麼不沿用舊規劃的訊息包

`docs/pricing-final.md` 的 50／150／300 則＝NT$39／99／179：每則 NT$0.6–0.78，比兩個方案都便宜一半以上；Starter 加一包 300 則（NT$769、600 則）就比 Essential（NT$1,290、800 則）划算，會吃掉升級；教練重度用法下每則實收約 NT$0.5–0.6，低於成本。

---

## 4. 目標規則

### 4.1 什麼時候顯示加購

伺服器在每個「額度不夠」的回應裡算 `topupOffer`；下面六條全部成立才 `show: true`：

1. 販售開關允許這個帳號（on；或 testers 且帳號在名單上），而且帳號沒被停賣。
2. 方案是 Starter 或 Essential。
3. 這個方案能用這個功能（例：Starter 用 Essential 專屬的 `my_message` 不算）。
4. 這個功能可以用加購（加抽翻牌不行）。
5. 今天剩的額度 ≥ 這次需要的則數。
6. 本月剩的＋加購餘額 < 這次需要的則數。

其餘情況不顯示加購：今天的額度不夠（講恢復時間；Free、Starter 補升級說法）、功能沒權限（顯示原本的升級或說明）、加抽翻牌、模型限流。已付款的重播與續看本來就不會被擋。

### 4.2 行為矩陣

| 情境 | 伺服器 | App |
|---|---|---|
| Free，本月不夠 | 429 monthly，`show = false` | 付費頁（現狀） |
| Free（有舊的加購餘額），本月不夠、本月＋加購夠、今天夠 | 200，扣加購 | 額度列顯示加購餘額，沒有購買入口 |
| 付費方案，本月夠 | 200（現狀） | 現狀 |
| 付費方案，本月不夠、本月＋加購夠、今天夠 | 200，合扣 | 「本月剩 0 則・加購餘額 N 則」 |
| Starter，本月＋加購不夠、今天夠、功能有權限 | 429 monthly，開關允許時 `show = true` | 升級 Essential（推薦）＋加購 50／150 |
| Essential，同上 | 同上 | 加購 50／150／300 |
| 任何方案，今天的額度不夠 | 429 daily，`show = false` | 講恢復時間 |
| 本月與今天都不夠 | 429 monthly（相容舊版），`show = false` | 講今天什麼時候恢復 |
| Starter 用 `my_message` 且本月不夠 | 429 monthly，`show = false` | 升級 Essential |
| 加抽翻牌，本月不到 20 則、加購很多 | 429，`show = false` | 現狀提示 |
| 長文確認（2001–4000 字） | 「額度夠」＝本月＋加購 ≥ 20 且今天 ≥ 20；確認後扣 20，可合扣 | 確認框照舊 |
| Free 長文（每日上限 15，不到 20） | 照舊擋下，`show = false` | 引導分批（現狀） |
| 串流中途被另一台裝置用掉額度 | run 標 failed、不扣、不送付費內容；錯誤事件帶原因與 `topupOffer` | 照原因顯示 |
| 已付款續看、練習同一輪續聊、已確認長文重送 | 不扣（現狀） | 現狀 |
| 開關 off（或 testers 但不在名單） | `show = false` | 不顯示加購；已有的餘額照用 |
| AI 鍵盤撞到本月額度 | 現狀 | 鍵盤裡不能買，提示回 App |

### 4.3 數字核對（附條件）

- 50 則約可分析 5–7 次：以每次 280–400 字（7–10 則）計算；如果全是 40 字以內的短分析，就是 50 次。練習室 50 則＝50 輪。
- Starter 用完 300 則後：買一包 150（D1a NT$330），本月合計 450 則、NT$920；兩包是 600 則、NT$1,250；Essential 月繳 800 則、NT$1,290。升級當下實付依 Apple 按比例計算。
- Essential 用完 800 則後：300 則包 D1a NT$490（每則 1.63）。

---

## 5. 資料庫（第一刀，R3）

### 5.1 錢包與帳本

1. **`message_topup_wallets`**（一人一列）

   | 欄位 | 說明 |
   |---|---|
   | `user_id` | PK → `auth.users(id)` ON DELETE CASCADE。不掛 `public.users`：刪帳中途刪 `users` 時，錢包不會被連帶刪掉（§5.5） |
   | `balance` | 可用則數，`NOT NULL DEFAULT 0`，`>= 0` |
   | `held` | 退款待結算而凍結的則數，`>= 0` |
   | `is_tester` | 加購測試名單（W1） |
   | `sales_blocked_at`、`sales_blocked_reason` | 人工停賣（R4） |
   | `updated_at` | |

2. **`message_topup_purchases`**（一筆商店交易一列）

   | 欄位 | 說明 |
   |---|---|
   | `id`、`user_id` | `user_id` → `auth.users(id)` ON DELETE CASCADE |
   | `environment`、`store`、`store_transaction_id` | 交易鍵，`UNIQUE (environment, store, store_transaction_id)` |
   | `product_id`、`product_tier`、`units` | 由伺服器商品表決定 |
   | `state` | `granted`／`sandbox_not_credited`／`refund_pending`／`refunded`／`refunded_before_grant` |
   | `granted_units` | 實際入帳（沙盒未入帳＝0；先退後買＝淨額） |
   | `refund_ratio_milli` | 退款比例，0–100000（千分位） |
   | `clawback_target`、`clawback_applied`、`clawback_shortfall` | R1–R3 |
   | `first_event_id`、`refund_event_id`、`reversal_event_id` | webhook 事件 ID |
   | `price_amount`、`currency` | 用 RevenueCat 的 `price_in_purchased_currency`＋`currency`，未知就空；webhook 的 `price` 是美金 |
   | `purchased_at`、`granted_at`、`updated_at` | |

3. **`message_topup_entries`**（錢包流水，只新增不修改）

   | 欄位 | 說明 |
   |---|---|
   | `id`、`user_id`、`created_at` | |
   | `kind` | `grant`／`spend`／`hold`／`release`／`clawback`／`clawback_held`／`restore`／`forfeit` |
   | `units` | 正數；方向由 `kind` 決定 |
   | `purchase_id` | 跟交易有關時填 |
   | `charge_ref` | 扣用時填（run id、request id 等）；`spend` 的 `charge_ref` 唯一 |
   | `source_event_id` | 事件造成的變動填 webhook 事件 ID；`(source_event_id, kind)` 唯一，防重做 |

4. **`quota_charge_receipts`**（扣費收據）：`charge_ref` PK、`user_id`、`from_monthly`、`from_purchased`、`created_at`；保存 30 天，併進既有的清理排程。
5. **不變式**：`balance`＝grant＋release＋restore − spend − hold − clawback − forfeit；`held`＝hold − release − clawback_held。對帳工作每天檢查（§6.6）。

### 5.2 新扣費函式 `charge_message_quota`

```text
charge_message_quota(p_user_id, p_messages, p_monthly_limit, p_daily_limit,
                     p_allow_purchased, p_charge_ref)
  → (from_monthly, from_purchased, monthly_used, daily_used, purchased_balance)
```

1. `p_messages` 必須是正整數（同現狀）；兩個上限必填。
2. 鎖 `subscriptions` 列；**沒有列就 RAISE `QUOTA_SUBSCRIPTION_NOT_FOUND`**，不再靜默不扣。
3. 在鎖內做換日換月（照 `prepare_practice_subscription_usage`：UTC 換月、換日；NULL 視為沒重置過），並把 NULL 的已用欄位當 0 寫回。避免跨月那一刻拿上個月的已用去算，誤扣加購。
4. `p_charge_ref` 有收據：直接回傳那份收據，不再扣。
5. 本月可用＝max(0, 月上限 − 月已用)；從本月扣＝min(需要, 本月可用)；從加購扣＝需要 − 從本月扣。
6. 從加購扣 > 0 時：`p_allow_purchased` 是 false 就 RAISE `QUOTA_EXCEEDED_MONTHLY`；否則鎖錢包列（鎖序見 §5.4），沒有錢包列視為餘額 0，餘額不夠也 RAISE `QUOTA_EXCEEDED_MONTHLY`。
7. 日已用＋需要 > 每日上限 → RAISE `QUOTA_EXCEEDED_DAILY`（每日算全部）。RAISE 的先後維持先月後日，跟舊版一致；要不要顯示加購由 Edge 另外判斷（§6.3）。
8. 寫入：月已用＋從本月扣；日已用＋需要；錢包餘額－從加購扣，並寫一筆 `spend`；有 `p_charge_ref` 就寫收據；`users.total_analyses`＋1（同現狀）。
9. 回傳這次的拆分與扣完後的狀態，Edge 不必再讀一次。

`increment_usage` 保留成相容外殼：

- 有傳上限（4 個參數）→ 呼叫 `charge_message_quota`，可用加購、沒有收據鍵。現有這類呼叫者都是可以用加購的功能（加抽不經這裡）。
- 沒傳上限（舊的 2 個參數）→ 維持舊行為，不碰加購。上線前所有 2 參數呼叫者都要改掉（§5.3）；之後只有部署空窗期的舊 Edge 會走這條路。

### 5.3 改簽名與讀取 RPC

| 函式 | 改法 |
|---|---|
| `charge_stream_analysis_run`、`charge_stream_analysis_run_v2`、`charge_stream_analysis_run_v3` | 加 `p_monthly_limit`、`p_daily_limit`（DEFAULT NULL）；有上限時改呼叫 `charge_message_quota`，收據鍵用 run id；拆分存進 run 的新欄位 `charged_from_purchased`，續看與重播回同一份。原本免扣的結果（`p_charge_quota = false`）照舊不扣 |
| `commit_practice_chat_turn` | 同上，收據鍵用練習的 session id；只有每輪第一次結算扣，同一輪後續回覆照舊不扣 |
| `create_charged_analysis_run` | 現行 Edge 不呼叫；正式盤點確認也沒有呼叫者後停用（或改成必須帶上限） |
| `prepare_practice_subscription_usage` | 不改原函式（避免動到回傳欄位）；新增 `prepare_practice_subscription_usage_v2` 多回 `purchased_balance`。Edge 的解析器、提示重播與成功回應改用 v2 |

- 加參數會產生新的 overload：照 `20260702120000` 的前例，先 `DROP FUNCTION` 舊簽名再 `CREATE`，重新 REVOKE／GRANT，最後 `NOTIFY pgrst, 'reload schema'`。
- 舊 Edge 呼叫新函式（沒帶上限）仍能跑完，但不會扣加購，所以 Edge 一定要在 migration 之後、開賣之前全部換新（§10）。

### 5.4 發放、退款、撤銷

共同規則：全域鎖序固定為「`subscriptions` 列 → 錢包列 → 交易列」（扣費只鎖前兩個，發放與退款只鎖後兩個，所以不會互等）；狀態、餘額、流水在同一筆交易提交；只有存證成功才回 200，資料庫暫時失敗回 5xx，讓 RevenueCat 重送；同一事件 ID 不重做。

1. **發放 `grant_message_topup`**
   - 沒有這個交易鍵：建一列。PRODUCTION → `granted`；SANDBOX 且帳號在測試名單 → `granted`；SANDBOX 但不在名單 → `sandbox_not_credited`，入帳 0。
   - 已經是 `refunded_before_grant`：只入帳淨額（則數 − 扣回目標），全退就是 0。
   - 已經入帳：不重複，回原結果。
   - 同交易鍵、但帳號或商品不同：不入帳、告警（§6.2）。
   - 交易鍵在刪帳墓碑裡：不入帳，進客服佇列（§5.5）。
2. **退款 `refund_message_topup`**
   - 交易還沒入帳也要先存證：建一列 `refunded_before_grant`，記下比例與事件 ID。
   - 有比例：扣回目標＝無條件捨去（則數 × 比例）；從可用餘額扣（R1：帳戶總餘額），扣不到的記差額；狀態 `refunded`。
   - 沒有比例：把 min(則數, 可用餘額) 移到 `held`（凍結、不能花），狀態 `refund_pending`；查到比例後結算（從凍結扣回目標、其餘釋放）；7 天還查不到就進人工佇列。
   - 同一交易之後比例變了，只調整差額。
3. **撤銷 `reverse_message_topup_refund`**（`REFUND_REVERSED`）
   - 回補 `clawback_applied`，清掉差額，狀態回 `granted`；凍結中的直接釋放。

### 5.5 刪帳

1. 錢包、交易、流水都掛 `auth.users`。`delete-account` 先刪 `users`、`subscriptions` 時不會被 cascade，登入帳號刪除成功時才一起刪；刪帳中途失敗，錢包還在。
2. 刪登入帳號之前，寫交易墓碑 `message_topup_tombstones`：環境、商店、交易 ID 的 HMAC（伺服器密鑰，不能回推帳號）、狀態、則數，`expires_at = 刪除時間 + 400 天`，不存 user id。用途只有防重複入帳與處理之後才到的退款；過期列由每小時的清理排程刪除。
3. 刪帳後才到的購買（例如延後核准）：webhook 查到墓碑或帳號不存在 → 不入帳，寫 `message_topup_orphans`（交易 HMAC、商品、環境、時間），由客服處理退款。
4. 刪帳確認頁顯示目前加購餘額、有沒有待核准的購買，並寫明「未用完的加購則數會一併作廢，無法退回」。
5. 墓碑的保存目的與期限要跟隱私權政策、退款說法一起審（§13）。

### 5.6 權限與安全

- 新表都開 RLS、不給使用者 policy。新函式都 `SECURITY DEFINER`、`SET search_path = public`，先 `REVOKE … FROM PUBLIC, anon, authenticated`，再 `GRANT … TO service_role`。
- 測試：用一般使用者的 JWT 試著改自己或別人的錢包、交易、`subscriptions` 欄位，全部都要失敗。

### 5.7 相容性與刻意的行為改變

- 開關 off、所有人餘額 0 時，結果大致不變，但有三個刻意的改變，不能宣稱「第一刀行為完全相同」：
  1. 分析與練習改成帶上限後，同時送出的請求超過上限會被擋（以前會超扣）。
  2. 沒有訂閱列時改成失敗，而不是靜默不扣。
  3. 換日換月在扣費的鎖內也做一次。
- 新參數都有 DEFAULT，migration 能跟舊 Edge、舊 App 並存。

---

## 6. 伺服器（Edge，第一刀）

### 6.1 商品表與事件分流

1. **商品表 `_shared/topup_products.ts`**（伺服器是唯一真相源，只決定入帳則數，價格只寫在商店）

   | 商品 ID | 方案 | 則數 |
   |---|---|---|
   | `topup_s50` | starter | 50 |
   | `topup_s150` | starter | 150 |
   | `topup_e50` | essential | 50 |
   | `topup_e150` | essential | 150 |
   | `topup_e300` | essential | 300 |

   - 商品 ID 不含 `starter`、`essential`（§2.3 的方案判斷都看這兩個字）；四個伺服器端判斷與 App 的 `SubscriptionTierHelper` 前面再加 `isTopupProduct` 排除。App Store 的商品 ID 建了就不能改，建之前要定案。
2. **webhook 分流順序**（在現有訂閱邏輯之前）
   1. 加購商品（任何事件類型）→ 加購處理：`NON_RENEWING_PURCHASE` 發放、退款的 `CANCELLATION` 退款、`REFUND_REVERSED` 撤銷、`TRANSFER` 不搬錢包只記錄並告警。
   2. 已知訂閱商品（4 個現行＋8 個舊 ID）→ 現有訂閱邏輯。
   3. 未知商品 → 存進待查表並告警，不進訂閱邏輯；`CANCELLATION` 不能再退回目前方案寫 cancelled。
   4. 沒有商品 ID 的 `TRANSFER` → 照現有訂閱轉移邏輯，不碰錢包。
3. RevenueCat 後台的 `TEST` 事件是範例，只能驗通道；購買與退款要用真實的沙盒交易驗。

### 6.2 交易身分與入帳

- 入帳來源只有兩個：webhook，以及補帳查詢（App 購買後呼叫、每日對帳）。兩邊都用同一個交易鍵（T1）。
- 補帳查詢用 RevenueCat 伺服器端 API，以登入帳號（Supabase user id）查購買紀錄，拿到商店交易 ID 才入帳；拿不到能對上 webhook `transaction_id` 的 ID 就不入帳，回「入帳中」，等 webhook 或對帳。v1／v2 用哪個欄位，實作前查文件確認（§1.5）。
- 加購不用 `sync-subscription` 的匿名 ID 候選，只查登入帳號。
- `sync-subscription` 加兩個動作：
  - `topup_intent`：App 開始付款前呼叫，伺服器核對登入帳號、方案、販售開關、名單、停賣，通過才回 intent id，App 收到才呼叫 StoreKit。intent 只用來擋入口與比對（購買者跟 intent 的帳號不同就告警），兌付不靠 intent。
  - `topup_status`：查某一筆交易入帳沒有，順便補帳。
- 延後核准、帳號切換、`TRANSFER`、別名合併：依 RevenueCat 交易上的帳號入帳；跟 intent 的帳號不同就停下來人工確認（§1.5 第 6 點）。

### 6.3 額度預檢與加購入口

- `_shared/quota.ts`：`checkQuota` 加 `allowPurchased` 參數，改成「本月剩＋加購餘額 ≥ 需要」才過（不允許加購時只看本月），每日照算全部；`SubscriptionRow` 加加購餘額（從錢包讀）。
- 新增 `decideTopupOffer`（§4.1 六條件），所有額度 429 與串流額度錯誤都用它。加抽翻牌的 429 傳 `allowPurchased = false`；analyze 的 `my_message` 傳功能權限。
- 預檢要跳過的路徑維持不變：已付款續看、已知重播、長文確認重送、練習同一輪續聊、quota care。
- analyze 現在「預估超過月額度就先向 RevenueCat 刷新方案」；改成本月＋加購都不夠時才刷新。
- 讀額度的地方都要拿到加購餘額：coach-chat、coach-follow-up、keyboard-reply、keyboard-assist（讀錢包）；practice-chat（`prepare_practice_subscription_usage_v2`）；analyze-chat 的 `analyze_chat_handler.ts`、`subscription_access.ts`、`opener_handler.ts`、`opener_flow_handler.ts`、`new_topic_handler.ts`、`optimize_refine_flow.ts`。開場救星第一段與截圖辨識的「有沒有額度」關卡也把加購算進去。

### 6.4 回應格式與收據

統一的欄位，HTTP 429、串流錯誤事件、成功回應、同步回應都用同一組名字：

| 欄位 | 意思 |
|---|---|
| `monthlyRemaining`、`dailyRemaining` | 現有欄位，意思不變（`monthlyRemaining` 只算本月額度） |
| `purchasedRemaining` | 目前加購餘額（扣完之後） |
| `chargeBreakdown` | 成功扣費才有：`{ fromMonthly, fromPurchased }`，來自扣費函式的回傳 |
| `quotaReason` | `monthly`／`daily`／`feature`（429 與串流錯誤） |
| `quotaNeeded` | 這次需要幾則（現有欄位） |
| `topupOffer` | `{ show, needed, available }`；`available`＝本月剩＋加購 |

- App 的 Dart 模型用 `purchasedBalance`，對應 wire 的 `purchasedRemaining`，在程式註解寫明，不再出現第三種名字。
- 串流：`mapStreamChargeFailure` 改成分辨 `QUOTA_EXCEEDED_MONTHLY`、`QUOTA_EXCEEDED_DAILY` 與功能限制，錯誤事件帶上表欄位；錯誤碼 `QUOTA_EXHAUSTED` 保留給舊版。run 照現狀標 failed，不標已扣、不送付費內容。
- 扣費成功、但之後組回應失敗：回應要能對帳（帶 run id 或 request id，加上 `chargeBreakdown`），不能說「本次不會扣額度」。
- 收據：同一個可重試的付費操作（同收據鍵）重送時，回同一份 `chargeBreakdown`，不重扣。
- 長文確認的既有例外保留：確認後扣費失敗、重送扣 0（ADR #19 偏向使用者）；這種情況 `chargeBreakdown` 是 `{ 0, 0 }`。

### 6.5 開關與名單

- `MESSAGE_TOPUP_SALES`：off／testers／on，沒設＝off，每次請求讀；只影響 `topupOffer.show`、`topupSalesEnabled`、`topup_intent`。
- 測試名單：`message_topup_wallets.is_tester`，經 Eric 核准後設定，包含 App Review 示範帳號。
- 停賣：`sales_blocked_at`；停賣的帳號 `show = false`、`topup_intent` 拒絕，餘額照用。

### 6.6 對帳工作

每天跑一次（排程對齊現有的清理機制），另外 App 購買後會即時補帳：

1. 從 RevenueCat 拉近期的加購交易，找「已付款、超過 30 分鐘還沒入帳」的補帳（同一交易鍵冪等）。
2. `refund_pending` 超過 7 天 → 人工佇列。
3. 錢包與流水的不變式不一致 → 告警。
4. 每項最多重試 3 次，之後用 Discord 營運通知交人工。
5. 統計一律排除沙盒。

---

## 7. App（第二刀，R3）

### 7.1 商店與 RevenueCat（Eric 操作）

1. App Store Connect 建 5 個消耗型商品（ID 見 §6.1），不開「推廣 App 內購買項目」。
2. RevenueCat：加 5 個商品、2 個 offering（`topup_s`、`topup_e`）。App 用 ID 取 offering，**不能設成 current**（付費頁讀 `offerings.current`）；不掛 entitlement。
3. 確認 App Store 伺服器通知與 In-App Purchase Key（§1.5 第 4 點）。
4. Google Play（Android 公開版時）同樣建 5 個。

### 7.2 App 改動

| 檔案 | 改什麼 |
|---|---|
| `lib/core/services/revenuecat_service.dart` | 購買回傳 `CustomerInfo`＋這筆的商店交易 ID；依 ID 取兩個加購 offering |
| `lib/core/services/usage_service.dart` | `UsageData` 加 `purchasedBalance`；`canAfford`＝本月＋加購夠、而且今天夠；加抽另用只看本月的判斷；`checkAndDeduct`／`addUsage` 不再把整筆記進月已用，只做樂觀顯示，之後以伺服器回傳的 `chargeBreakdown` 與剩餘數覆蓋 |
| `lib/features/subscription/data/providers/subscription_providers.dart` | `syncUsageFromServer` 收 `purchasedRemaining`；回應沒有這個欄位時保留同一帳號上次的值，不能抹掉；換帳號時清掉上一個人的加購餘額 |
| `lib/features/subscription/domain/services/subscription_tier_helper.dart` | 判斷方案前先排除加購商品 ID |
| 新增 `lib/features/subscription/presentation/widgets/topup_sheet.dart` | 加購清單與確認窗 |
| `home_quota_strip.dart`、`quota_copy.dart`，以及分析、開場救星、新話題、Coach、練習室的額度不足畫面 | 依 `topupOffer` 與 `quotaReason` 顯示；`quotaReason = daily` 只講恢復時間 |
| `lib/features/subscription/presentation/screens/settings_screen.dart` | 顯示加購餘額；D9 的條件成立才顯示購買 |
| 刪帳確認頁 | 顯示加購餘額、待核准的購買與作廢說明 |

### 7.3 購買流程

1. 顯示：`topupOffer.show` 為 true，或設定頁符合 D9。
2. 付款前呼叫 `topup_intent`；沒通過就關掉並說明原因（例：方案剛到期）。已經開著的清單、舊的 offering 也都要過這一關。
3. Apple 購買視窗成功、拿到交易 ID → 呼叫 `topup_status`：
   - 已入帳：顯示「已加購 N 則」，更新額度列。
   - 還沒入帳：顯示「購買完成，則數入帳中」；背景每幾秒查一次，最多 2 分鐘，之後交給 webhook 與對帳。重開 App 時再查還沒完成的交易。
4. 不自動重送剛剛被擋的動作，讓使用者自己再按一次。
5. 取消：關掉、不提示錯誤。延後核准：「購買等待核准，核准後會自動入帳。」失敗：沿用 `purchase_error_message.dart` 的說法。
6. 沙盒且不在名單：「測試環境的購買不會入帳。」
7. 連買兩包、買完馬上花、webhook 先到：一律以交易鍵與伺服器回傳的餘額為準。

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
| 成功 | 已加購 {N} 則 |
| 入帳中 | 購買完成，則數入帳中，稍後會出現在額度列。 |
| 等待核准 | 購買等待核准，核准後會自動入帳。 |
| 沙盒、不在名單 | 測試環境的購買不會入帳。 |
| 設定頁 | 加購餘額 {Y} 則（不會過期） |
| 練習室說明 | 練習一輪扣 1 則額度（一輪最多 20 則回覆） |
| 刪帳確認 | 你還有 {Y} 則加購額度，刪除帳號後會一併作廢，無法退回。 |
| Free（有舊餘額） | 額度列照樣顯示加購餘額；沒有購買按鈕 |
| 鍵盤 | 本月額度用完了，請回 VibeSync App 查看。 |

- 價格一律顯示商店回傳的本地化價格，不寫死。
- 不承諾「升級後剩幾則」或「50 則一定能分析幾次」。

### 7.5 漏斗事件

`topup_offer_shown`、`topup_intent_rejected`、`topup_store_purchase_succeeded`（以交易 ID 去重）、`topup_granted`（伺服器確認入帳）、`topup_grant_pending`、`topup_purchase_failed`。退款與撤銷看伺服器帳本，不從 App 送。寫進 `docs/integrations/funnel-events-v1.md`。

---

## 8. 測試

### 8.1 資料庫（scratch PG16 真交易 smoke，比照 `docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh`）

- 合扣；加購不夠；今天不夠；不准用加購（`p_allow_purchased = false`）。
- 跨月：上個月用滿、加購 10，本月第一次扣 → 先歸零再扣本月，不動加購；跨日同理。
- 已用欄位是 NULL → 當 0，不誤扣加購。
- 沒有訂閱列 → RAISE。
- 收據：同一收據鍵重送回同一份，不重扣。
- 併發：加購只剩 1 則、兩個請求同時要 1 則 → 最多一個成功。
- 三支串流 RPC 與 `commit_practice_chat_turn`：帶上限時合扣並存拆分；不帶時照舊；`p_charge_quota = false` 不扣；練習同一輪後續不扣。
- 發放：同一交易兩次只入帳一次；沙盒且不在名單 → 入帳 0；同鍵不同帳號 → 拒絕。
- 退款：全退扣回；部分退款（50 則退 40% → 扣 20）；先退後買（淨 0）；比例未知先凍結再結算；撤銷只回補實扣；事件重送不重做；不同順序重放結果一樣。
- 刪帳：刪 `users`、`subscriptions` 後錢包仍在；刪登入帳號後 cascade；墓碑存在時不入帳。
- 權限：一般使用者不能改錢包、交易與 `subscriptions`。
- 加抽 `claim_practice_profile_draw` 不動錢包。

### 8.2 Deno

- 商品表與事件分流：加購、已知訂閱（含 8 個舊 ID）、未知商品、沒有商品 ID 的 `TRANSFER`；未知商品的 `CANCELLATION` 不寫 cancelled。
- 四個伺服器端方案判斷遇到加購 ID 都不回方案。
- `decideTopupOffer` 的六個條件逐一測：加抽、Starter 用 `my_message`、今天不夠、開關 off／testers、停賣。
- `checkQuota`：本月＋加購、每日算全部、先月後日。
- `mapStreamChargeFailure` 分辨月、日、功能；舊錯誤碼保留。
- 補帳：只查登入帳號、不用匿名候選；對不上交易鍵回「入帳中」。
- `topup_intent`：方案到期、停賣、testers 模式但不在名單 → 拒絕。
- `EXPIRATION` 與升級歸零都不動錢包。
- `tier_limits_parity_test.ts` 照舊通過。

### 8.3 Flutter

- `UsageData` 與本地扣數不把加購記進月已用；回應缺欄位不抹掉餘額；換帳號會清掉。
- 各畫面依 `topupOffer`、`quotaReason` 顯示；Free 沒有購買入口。
- 購買流程：成功、入帳中、等待核准、取消、失敗、沙盒不在名單、intent 被拒。
- 付費頁仍讀 `offerings.current`，加購 offering 不影響付費頁。

### 8.4 必過案例（從正常入口跑，不能只單測扣費 SQL）

| # | 案例 | 合格結果 |
|---|---|---|
| 1 | 月剩 3、加購 10、今天剩 7，分析扣 7 | 月 0、加購 6、今天 0；查得到「3＋4」；重送不再扣 |
| 2 | 月剩 0、加購 1，分別走串流一般建議、v2 需扣的「先別回」、v3 需扣的決策、練習第一輪 | 各只扣加購 1；練習同一輪續聊、已付款續看、原本免扣的結果都不扣 |
| 3 | 只剩 1 則，兩台裝置同時送 | 最多一個成功；另一個在 HTTP 與串流都看得出原因；失敗的 run 查得到狀態 |
| 4 | 退款→購買→補帳；購買→部分退款→撤銷；事件重送 | 全退淨額 0；50 則退 40% 扣回 20；撤銷只回補實扣；順序重放或中斷重試結果一樣 |
| 5 | webhook 與補帳同時到；同一商品連買兩次；中途換帳號 | 同一交易只發一次、不同交易各發一次；A 付的錢不會發給 B；App 只對這筆交易顯示已入帳 |
| 6 | 名單外帳號在 TestFlight 買 50 再登入正式版；正式停賣時已付款的交易 | 名單外不入帳、正式營收不增加；名單內可以正常買、用、退；停賣前已付款的照樣兌付 |
| 7 | 月與日都不夠；今天剩 2 而分析要 7；加抽時加購很多 | 三者都不顯示加購；Essential 本月不足 20、加購 100 也不能加抽 |
| 8 | 訂閱到期變 Free、加購 50；跨日、跨月再用 | Free 有的功能可用加購；Free 的功能限制與每日 15 照舊；新月先用月額度（到期與換月各測一次） |
| 9 | webhook 先升級、sync 先升級各跑一次 | App 顯示伺服器回傳的實際剩餘；不會歸零兩次（歸零本身另案，§15） |
| 10 | 舊版 App 長文、新版長文確認、確認後扣費失敗再重送 | 舊版封頂 10、新版 20、既有免扣例外照舊；沒確認不扣；Free 每日 15 不能靠加購做 20 則的長文 |
| 11 | 有待核准的購買時刪帳、刪帳中斷、之後重建帳號 | 照 X1：不重複入帳、不遺失交易憑據、還在的帳號不會少點 |
| 12 | 商品還沒上架、未知商品的取消事件、商店或補帳逾時 | 不顯示假價格、不假裝成功；未知取消不改訂閱；已付款可以用交易追查，超過時限有人接手 |

---

## 9. 驗收（Eric 實機）

前提：販售開關 testers；用名單內、但不在 `TEST_EMAILS` 的一般帳號（測試帳號不扣額度）；調整已用則數要先經 Eric 核准。

1. 名單內的 Starter：本月用完 → 看到升級與加購；真實沙盒購買 50 則 → 入帳、額度列正確；合扣正確；今天不夠時沒有加購。
2. 名單內的 Essential：只看到加購。
3. 名單外的帳號：看不到加購；硬用沙盒買也不入帳，並看到提示。
4. Free：任何地方都沒有加購。
5. 加抽：本月不足 20、加購足夠 → 仍是額度不足提示，沒有加購。
6. 沙盒退款（用 App 內的退款請求）→ 帳本與餘額正確；重送事件不重做。
7. 開關改 off → 加購入口消失，已有的餘額照用。

---

## 10. 上線順序

1. **拍板**：§1.1 → §1.2 → §1.3 → §1.4；§1.5 的事實先查清楚。
2. **盤點（在 migration 之前）**
   - 唯讀列出正式資料庫所有呼叫 `increment_usage` 的函式、簽名與權限（`pg_get_functiondef`；讀正式資料要 Eric 核准），跟 §2.2 對齊。
   - Edge 呼叫端盤點：每個 RPC 由哪些 function 呼叫、傳什麼參數。
   - 兩份都放進審查封包。
3. **審查**：反證式預審＋非撰寫家族主審（R3）；正式 migration 逐檔請 Eric 核准。
4. **Migration**：照 `docs/shared-agent-rules.md` 的單檔程序（不用 `supabase db push`）。先證明新資料庫＋舊 Edge＋舊 App 能並存；套完唯讀驗證欄位、函式、權限與帳本版本。
5. **Edge 逐支部署、逐支驗證**，記下每支的回退版本：
   - 扣費路徑：analyze-chat（`--no-verify-jwt`）、practice-chat、coach-chat、coach-follow-up；keyboard-reply、keyboard-assist 不在通用部署流程，照各自的 runbook。
   - 入帳路徑：revenuecat-webhook（`--no-verify-jwt`）、sync-subscription、對帳工作。
   - 販售開關保持 off。
6. **App 第二刀**：條款與隱私權政策先在 `vibesync-web` 更新上線，再同步 repo 的鏡像 → build → 開關改 testers → 用真實沙盒交易驗收（§9），並把那些交易的真實事件重送一次驗防重 → 送審（示範帳號在名單上；審核備註寫明消耗型商品、只賣給付費方案、用完月額度才用、不過期）。
7. **開賣**：審核通過、§1.5 都確認、價格定案後，開關改 on。

---

## 11. 舊版 App 相容

- 舊版看不到也買不到加購；伺服器給舊版的回應只是多了欄位。
- 有加購餘額的人用舊版：伺服器照常放行，但舊版的本地判斷可能先擋，要更新才用得到。只會比較嚴，不會多扣。
- 串流錯誤碼 `QUOTA_EXHAUSTED` 對舊版照舊。

---

## 12. 回退

- **停賣**：開關改 off（或 testers）。
- **App**：回退 build。
- **Edge**：開賣後不能退回不認得錢包的版本，否則會擋住已付款的則；要退就先停賣，保留預檢、扣費與入帳的加購邏輯。入帳路徑（webhook、補帳）在任何回退裡都要保留。
- **Migration** 不回退。

---

## 13. 要一起更新的文件

- `docs/decisions.md`：拍板後加 ADR。
- `docs/pricing-final.md`：換掉「加購訊息包（規劃中）」那一段。
- 條款：真相源是 `vibesync-web` 的 `terms/index.html`，改完再同步 `docs/legal/terms-of-service.md`。§4.4 退款寫部分退款、跨包扣回、撤銷；§4.5 寫加購不過期、使用順序、每日上限、刪帳作廢。
- 隱私權政策：加購交易紀錄與墓碑的保存目的、期限。
- `docs/integrations/revenuecat.md`、`docs/app-review-submission-package.md`、`docs/testflight-regression-checklist.md`、`docs/migrations-ledger.md`、`docs/integrations/funnel-events-v1.md`。

---

## 14. 上線後看什麼（一律排除沙盒）

- 付費用戶撞到本月額度、而且今天還夠的比例；看到加購到入帳的轉換率。
- 商店付款成功到伺服器入帳的時間（P50／P95）；已付款未入帳的筆數。
- 退款、部分退款、撤銷的筆數；凍結待結算筆數；差額總數。
- 錢包與流水不一致的告警次數。
- Starter 加購過的人 30 天內升級的比例。
- 流通中的加購餘額（已收款、還沒提供服務）。
- 每則實際成本：讀正式 `ai_logs` 要 Eric 授權；Coach、Follow-up、鍵盤要先補紀錄。

---

## 15. 這次不做／另案

- Free 購買、比 50 則更小的包、加購突破每日上限、加購用於加抽。
- 給使用者看的加購紀錄頁；管理端營收報表加加購收入。
- 自動續訂的加購方案、家人共享、網頁版購買。
- **升級歸零競態（現有問題）**：webhook 先把方案升級時，同步看到同方案就不歸零。要的話另訂「升級一次性歸零」契約，兩種順序都測；在那之前文案不承諾升級後的數字。
- **Coach 成本**：每則約 NT$1.6，高於 Essential 方案內每則實收 NT$1.29。固定提示詞（`SYSTEM_PROMPT_BASE` 5,346 字＋固定結尾 1,143 字，以 JavaScript 字串長度計）沒開快取，另案評估。
- analyze 的額度預檢排在 `my_message` 功能閘之前（現狀）：這次只在判斷加購入口時考慮功能權限，不改預檢順序。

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
| 練習室 | DeepSeek 每則回覆 US$0.0006–0.0011；Haiku 對話一輪約 US$0.002、檢討約 US$0.015；提示約 US$0.01 | `tools/practice-agency-eval/README.md`、`supabase/functions/practice-chat/cost_fuse.ts`、`docs/plans/2026-07-22-hint-single-shot-redesign-design.md` |
| 匯率、稅、平台費 | US$1 ≈ NT$32；營業稅 5%（含在售價內）；Apple 15%／30%；RevenueCat 1%（超過門檻才收） | 假設 |

- 沒有讀正式 `ai_logs`，成本沒有樣本可以校正；§3.2 的三種用法與 ±30% 都只是假設區間。
- §3.5 比較「加購每則實收」與「訂閱每則實收」時不用成本，結論只看抽成與價格。

---

## 附錄 B：實作前審查（2026-11-05）處理紀錄

審查檔：`VibeSync_Message_Topup_Preimplementation_Review_2026-11-05.md`（結論 BLOCKED）。每一條都對照 `036bf88` 的程式核實；外部說法能查的查了，查不到的列在 §1.5。

| # | 審查發現 | 核實結果 | v2 處理 |
|---|---|---|---|
| 1 | 漏了 v2 串流 RPC；練習首輪用 2 參數扣費；練習讀額度 RPC 沒有加購欄位 | **成立**。`stream_run_store.ts` 分三支 RPC；`20260902120000`、`20260708120000` 都用 2 參數；`20260801150000` 的回傳沒有餘額。另外 repo 盤點共有 5 支 2 參數（含 `create_charged_analysis_run`） | §2.2、§5.2、§5.3 |
| 2 | 今天的額度不夠也推加購；加抽共用 429；功能閘排在額度檢查之後 | **成立**。`checkQuota` 先月後日；`draw_handler.ts` 用共用 builder；`analyze_chat_handler.ts` 的額度預檢在 `my_message` 閘之前 | §4.1、§6.3 |
| 3 | 退款先後順序、部分退款、退款撤銷、鎖序、跨包扣回、停賣欄位 | **成立**。Apple 支援消耗型按比例退款（`REFUND_PRORATED`、`revocationPercentage`），`REFUND_REVERSED` 要回補；RevenueCat 有 `REFUND_REVERSED` 事件。RevenueCat 會不會轉送比例，這個 session 查不到 | R1–R4、§5.4、§1.5 |
| 4 | webhook 與同步的交易身分不一致；匿名 ID；App 拿不到交易 | **成立**。v1 官方文件的 `non_subscriptions` 只列 `id`、`is_sandbox`、`purchase_date`、`store`；`revenuecat_service.dart` 只回 `CustomerInfo`；`revenuecat_identity.ts` 接受匿名候選 | T1–T3、§6.2、§7.2、§7.3 |
| 5 | 沙盒點數進正式錢包；開關與驗收順序矛盾；`TEST` 事件只能驗通道 | **成立** | W1、D11、§6.5、§9、§10 |
| 6 | 刪帳會先刪掉餘額與去重憑據 | **成立**。`delete-account/index.ts` 先刪 `subscriptions`、`users`，最後才刪登入帳號 | X1、§5.5 |
| 7 | 串流錯誤、扣費收據、Flutter 本地路徑、長文確認例外 | **成立**。`stream_charge_failure.ts` 不分月日；v3 先建 run；`usage_service.dart` 本地扣數；`syncUsageFromServer` 回推已用；`overcharge_claims.ts` 的免扣例外 | §6.4、§7.2 |
| 8 | 「每包都不輸訂閱」有反例 | **部分成立**。數字正確（NT$1.9633／則、300 則約 NT$589）。v1 比的是同抽成條件，加入小型企業計畫時結論仍成立；沒加入、訂閱滿一年時不成立。所以不是整句刪除，而是加上條件並提供 D1b、D1c | §3.4、§3.5、D1a–D1c |
| 8 | 圖片張數與則數混用；「50 則約 5–7 次」缺條件；±30% 沒有樣本；Coach 字數口徑 | **成立** | §3.1、§4.3、附錄 A |
| 8 | 不宜承諾「只付 700」；升級歸零有條件；webhook `price` 是美金 | **部分成立**。v1 只在內部理由用 NT$700（月繳標價差），沒寫進使用者文案；但「本月額度立刻重算為 800」確實不可靠：webhook 先到時不會歸零（`subscription_update.ts`、`usage_reset.ts`） | §3.4、§5.1、§7.4、§15 |
| 二 | 購買資格分三層；D2、D11 只是入口限制 | **成立** | D2、D11、§6.2（`topup_intent`）、§7.3 |
| 二 | 訂閱事件隔離、未知商品的取消、舊 SKU、current offering | **成立**。`subscription_update.ts` 未知商品的 `CANCELLATION` 會退回目前方案寫 cancelled；付費頁讀 `offerings.current` | §6.1、§7.1 |
| 二 | 資料庫安全：缺訂閱列、NULL 欄位、跨月、REVOKE | **成立**。RLS 目前沒有使用者寫入 policy（現況安全，改用測試鎖住） | §5.2、§5.6 |
| 二 | 部署順序、兩支鍵盤 function、「行為完全相同」的承諾 | **成立**（`docs/shared-agent-rules.md`） | §5.7、§10 |
| 二 | 文案：Free 舊客、設定頁時機、改用「點」、條款真相源 | **大部分成立**。改用「點」不採納：ADR #19 決定單位叫「則」；改成文案寫「則額度」，並說明練習一輪的意思 | D9、D12、§7.4、§13 |
| 二 | 營運對帳 | **成立** | T3、§6.6、§7.5、§14 |
| 三 | 開發前寫進測試的驗收案例 | **採納** | §8.4 |
| — | 拍板順序：先政策、再交易、再契約、最後價格 | **採納** | §1 |
