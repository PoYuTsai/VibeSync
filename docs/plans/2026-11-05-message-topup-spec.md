# 加購則數實作規格：付費方案用完月額度後單買則數（2026-11-05）

> **狀態**：提案，尚未實作。待 Eric 拍板 §1 的 D1–D12，並確認 §1.1 的兩件事。App Store Connect／RevenueCat 商品設定、正式資料庫 migration、Edge 部署與每次推送都要另外核准。
> **基準**：`036bf88`（origin/main）。
> **範圍**：Starter、Essential 用完本月額度後，用 App 內購買（消耗型商品）加購則數；加購餘額的發放、扣用、退款、顯示與文案。
> **不動**：三個方案的月費與月／日額度、各功能扣幾則、Free 的權益、加抽翻牌規則（ADR #60）、到期與升級時歸零月／日已用的做法。
> **風險等級**：R3（付款、額度扣費 RPC、資料庫 migration、Edge 回應欄位、App 內購買）。主審要由沒寫這批程式的模型家族擔任；作者家族的審查只算預審（AGENTS.md）。
> **撰寫**：Claude（Anthropic）。成本數字來自 2026-11-05 的成本研究，算法與來源見 §3 與附錄 A。

---

## 0. 摘要

| | Free | Starter（NT$590／300 則） | Essential（NT$1,290／800 則） |
|---|---|---|---|
| 能不能加購 | 不能（只看到升級） | 能 | 能 |
| 50 則 | — | NT$120（每則 2.40） | NT$90（每則 1.80） |
| 150 則 | — | NT$330（每則 2.20） | NT$250（每則 1.67） |
| 300 則 | — | 不提供（這個量該升級） | NT$490（每則 1.63） |
| 月額度用完時看到 | 升級（現狀） | 升級 Essential（推薦）＋加購兩包 | 加購三包（現在只講恢復時間） |

- 加購的則**不過期**。先扣本月額度，不夠的部分才扣加購，可以合扣。
- **每日上限照舊**，加購的則也算進每日上限；撞每日上限不賣加購。
- 加購的則**不能拿來加抽翻牌**。
- 分兩刀上線：
  - **第一刀（伺服器＋資料庫）**：加購餘額欄、帳本、發放與退款；扣費改成「月額度不夠的部分扣加購」；所有額度預檢把加購算進去。上線時所有人餘額都是 0，行為不變；賣不賣由伺服器開關控制，預設關。
  - **第二刀（App）**：購買畫面、額度列、額度不足畫面、文案；商店商品上架；服務條款更新。

---

## 1. 決策（Gate：請 Eric 確認）

| # | 決定 | 理由 |
|---|---|---|
| D1 | 價格照 §0 的表：Starter 每則約 2.2–2.4、Essential 每則約 1.6–1.8，Essential 便宜約 25%。替代案：每個方案單一費率（Starter 2.4、Essential 1.8）。最後照 App Store Connect 台幣價格點微調，微調後仍要符合 §3.4 三條規則 | §3：每一包在每種用法下，毛利都不輸同方案的方案內每則 |
| D2 | 只有當下有效的 Starter／Essential 看得到、買得到；Free 完全看不到加購。萬一方案在付款途中到期，或 App 拿到換方案前的商品，已付款的照商品入帳 | 收了錢一定要給；擋的是入口，不是入帳 |
| D3 | 先扣本月額度，不夠的部分扣加購；一次動作可以兩邊合扣（本月剩 3、這次要 7 → 本月 3＋加購 4） | 月額度每月歸零、加購不會，先用會歸零的對使用者最有利 |
| D4 | 每日上限照舊（Free 15、Starter 50、Essential 120），加購的則也算進去；撞每日上限只講什麼時候恢復，不賣加購 | 每日上限是成本與濫用的保險絲，也保留 Starter 升級 Essential（每日 120）的理由 |
| D5 | 加抽翻牌（Essential 每天 1 次、20 則）只扣本月額度，不能用加購的則 | 翻牌是機率型獎勵；用真錢買的則去抽，等於付費轉蛋，審核與法規風險高。抽卡 RPC 本來就不經 `increment_usage`，不動它就自然排除 |
| D6 | 加購的則不過期；跨月、換方案都保留；訂閱到期變 Free 後，已買的還能用在 Free 有的功能，只是不能再買 | App Store 審核準則 3.1.1：用 App 內購買買的點數不能過期 |
| D7 | 退款：收到退款通知就從加購餘額扣回那一包（扣到 0 為止），扣不到的差額記在帳本；重複退款的帳號由人工停用加購 | 已經用掉的拿不回來，記下來才看得出濫用 |
| D8 | 刪帳號時未用完的加購一併作廢；刪帳號確認頁與服務條款寫明 | 餘額跟帳號綁在一起，帳號沒了就沒有地方記 |
| D9 | 入口：各功能的「額度不足」畫面＋設定頁額度區。Starter 升級在前（推薦徽章在升級）、加購在後；Essential 只有加購 | Starter 買兩包 150 要 NT$660（300 則），跟升級多付的 NT$700 差不多，升級卻多 200 則、本月額度立刻重算、還有 Essential 功能 |
| D10 | 沙盒（TestFlight、App Review）購買照現有訂閱的做法也入帳；帳本記環境，上線後監看沙盒入帳量 | App Review 用沙盒購買，不入帳會被以「購買沒有交付」退件；訂閱的沙盒購買現在也會改正式資料庫的方案 |
| D11 | 伺服器開關 `MESSAGE_TOPUP_SALES`（off／on，沒設＝off）只控制「賣不賣」（回應裡的 `topupEligible`、`topupSalesEnabled`）。已經買的一律照發、照用，不受開關影響 | 出事時不用出新 build 就能先停賣 |
| D12 | 分兩刀上線（§5、§6）：第一刀伺服器與資料庫先上、開關關著；第二刀 App 購買畫面跟下一個 build | 第一刀上線時所有人餘額 0，行為不變，可以先把扣費路徑驗乾淨 |

### 1.1 要 Eric 確認的事實（不是產品選擇）

1. **有沒有加入 App Store 小型企業計畫。** 有：消耗型商品抽 15%；沒有：抽 30%，Essential 加購在「教練重度」用法下毛利會掉到 11–19%（§3.5）。
2. **台幣價格點。** NT$90／120／250／330／490 在 App Store Connect 是不是都有；沒有就取最近、且仍符合 §3.4 的點。

---

## 2. 現況（以程式為準）

| 項目 | 真相源 | 現值 |
|---|---|---|
| 月／日額度 | `supabase/functions/_shared/quota.ts`、`analyze-chat/analyze_chat_handler.ts`、`sync-subscription/index.ts`（三份由 `analyze-chat/tier_limits_parity_test.ts` 鎖成一致） | Free 30／15、Starter 300／50、Essential 800／120 |
| 扣費 | `public.increment_usage`（`supabase/migrations/20260702120000_increment_usage_atomic_quota.sql`） | 鎖 `subscriptions` 列；呼叫端有傳 `p_monthly_limit`／`p_daily_limit` 才在鎖內複檢，超過 RAISE `QUOTA_EXCEEDED_MONTHLY`／`QUOTA_EXCEEDED_DAILY`；回傳 VOID |
| 有傳上限的扣費 | 依 repo 最新定義：練習對話、練習提示、我幫你修、鍵盤兩支、Coach、新話題、開場救星（兩段式與冪等版）；Edge 直接呼叫 `increment_usage` 的 5 處（`analyze_chat_handler.ts`、`opener_charge.ts`、`coach-chat`、`coach-follow-up`、`keyboard-reply`） | 4 個參數 |
| 沒傳上限的扣費 | `charge_stream_analysis_run`（v2）、`charge_stream_analysis_run_v3`（`20261016171939_analysis_stream_runs_card_task.sql`）；`create_charged_analysis_run`（現行 Edge 已不呼叫） | 2 個參數：只靠 Edge 預檢，鎖內不複檢 |
| 加抽翻牌 | `claim_practice_profile_draw`（`20261103160000_practice_draw_essential_extra.sql`） | 自己直接加月／日已用，不經 `increment_usage` |
| 額度預檢 | `_shared/quota.ts` `checkQuota`（coach-chat、coach-follow-up、keyboard-reply、keyboard-assist、practice-chat）；analyze-chat 自己的預檢（`analyze_chat_handler.ts`、`subscription_access.ts`、`opener_handler.ts`、`opener_flow_handler.ts`、`new_topic_handler.ts`、`optimize_refine_flow.ts`） | 只看月／日已用 |
| 一次性購買事件 | `revenuecat-webhook/index.ts` | `NON_RENEWING_PURCHASE` 只記 log，不動作 |
| 商品 ID 換方案 | `revenuecat-webhook/tiers.ts`、`sync-subscription/index.ts`、`analyze-chat/revenuecat_reconciliation.ts`、`_shared/quota.ts`；App `subscription_tier_helper.dart` | 都用「ID 含 `essential`／`starter`」判斷方案（§5.2 第 1 點的坑） |
| 到期、升級 | webhook `subscription_update.ts`（`EXPIRATION`）；`sync-subscription/usage_reset.ts`（App 要求、確認換到付費方案時） | 月／日已用歸零 |
| App 額度模型 | `lib/core/services/usage_service.dart` `UsageData` | `canAfford`／`canAnalyze` 只看月／日剩餘 |
| Essential 用完月額度 | `lib/features/subscription/presentation/quota_copy.dart` | 只講什麼時候恢復，沒有可以買的東西 |
| 舊規劃的訊息包 | `docs/pricing-final.md`「加購訊息包（規劃中，尚未上線）」 | 50／150／300 則＝NT$39／99／179；App 內 Booster sheet 只是預覽，沒有串購買 |
| 測試帳號 | `_shared/quota.ts` `TEST_EMAILS` | 完全不扣額度，驗不到加購扣用（驗收要用一般帳號，§8） |

---

## 3. 價格與成本依據

### 3.1 每則的 AI 成本

模型單價：Sonnet 5 與 5.5 每百萬 token 輸入 US$2、輸出 US$10（`_shared/model_pricing.ts`，2026-09-05、10-12 對過官方價）。匯率抓 US$1 ≈ NT$32（偏保守）。

| 動作 | 扣幾則 | 每次成本（US$） | 每則成本（NT$） |
|---|---|---|---|
| 截圖分析（一般，2 張圖） | 7 | 0.055 | 0.25 |
| 截圖分析（3 張圖） | 10 | 0.070 | 0.22 |
| 超長分析（確認後扣） | 20 | 0.078 | 0.13 |
| 很短的分析（40 字以內） | 1 | 0.038 | 1.2 |
| Coach 正式建議 | 1 | 0.049 | 1.6 |
| 練習室一輪 | 1 | 0.040（最壞 0.185） | 1.3（最壞 5.9） |
| 開場救星 | 3 | 0.030 | 0.32 |
| 新話題 | 3 | 0.011 | 0.12 |
| 鍵盤、我幫你修 | 1 | 0.015 | 0.5 |
| Essential 加抽翻牌 | 20 | ≈ 0 | ≈ 0 |

- 分析的成本大多是固定的（兩段提示詞＋輸出），扣越多則、每則越便宜。
- 只扣 1 則的動作每則最貴：
  - Coach 沒開提示詞快取，每次正式建議是生成＋語意審核兩次呼叫，再加上免費釐清與重試。
  - 練習一輪可以有 20 則回覆、5 次提示、3 次檢討。

### 3.2 三種用法

| 用法 | 怎麼花則 | 每則成本 |
|---|---|---|
| A 分析為主 | 八成花在截圖分析（每次約 7 則）、Coach 8%、練習 4%、開場與新話題 6%、鍵盤 2% | NT$0.40 |
| B 教練重度 | 分析 40%、Coach 45%、練習 10%、鍵盤 5% | NT$0.96 |
| C 幾乎只用 1 則的動作 | Coach、練習一輪、短分析各三分之一 | NT$1.35 |

### 3.3 方案內每則

實收＝售價 ÷ 1.05（營業稅）×（1 − Apple 15%）− 售價 × 1%（RevenueCat）。

| 方案（月繳） | 售價每則 | 實收每則 |
|---|---|---|
| Starter NT$590／300 則 | 1.97 | 1.57 |
| Essential NT$1,290／800 則 | 1.61 | 1.29 |

季繳實價只在 App Store Connect；只要季繳不比「月繳 × 3」貴，加購每則就一定高於季繳每則。

### 3.4 定價規則

1. **加購每則不低於該方案月繳每則。** 加購不會比訂閱划算，每則賺的也不會比方案內少。
2. **Starter 加購要貴過升級的邊際價。** 升級 Essential 多付 NT$700 換 500 則，每則 NT$1.40；Starter 買到第二包就該引導升級，所以 Starter 不提供 300 則包。
3. **Essential 每則比 Starter 便宜約 25%。**

### 3.5 毛利試算

Apple 抽 15%：

| | 售價/則 | 實收/則 | A | B | C |
|---|---|---|---|---|---|
| Starter 方案內 | 1.97 | 1.57 | 75% | 39% | 14% |
| Essential 方案內 | 1.61 | 1.29 | 69% | 26% | −5% |
| Starter 加購 50 | 2.40 | 1.92 | 79% | 50% | 30% |
| Starter 加購 150 | 2.20 | 1.76 | 77% | 46% | 23% |
| Essential 加購 50 | 1.80 | 1.44 | 72% | 34% | 6% |
| Essential 加購 150 | 1.67 | 1.33 | 70% | 28% | −1% |
| Essential 加購 300 | 1.63 | 1.31 | 69% | 27% | −3% |

Apple 抽 30%（沒加入小型企業計畫；訂閱滿一年後會降到 15%，消耗型商品不會降）：

| | 實收/則 | A | B | C |
|---|---|---|---|---|
| Starter 方案內 | 1.29 | 69% | 26% | −5% |
| Essential 方案內 | 1.06 | 62% | 10% | −27% |
| Starter 加購 50／150 | 1.58／1.44 | 75%／72% | 39%／34% | 14%／7% |
| Essential 加購 50／150／300 | 1.18／1.09／1.07 | 66%／64%／63% | 19%／13%／11% | −14%／−23%／−26% |

- 每一包在每種用法下，毛利都不輸同方案的方案內每則。這個比較兩邊用同一套成本，所以就算成本估計有誤差，結論也不變。
- C 是極端用法：Essential 方案內本來就是負的，加購沒有讓它更糟。要把 C 拉回正數，要處理的是 Coach 的成本（§14），不是加購價。

### 3.6 為什麼不沿用舊規劃的訊息包

`docs/pricing-final.md` 的 50／150／300 則＝NT$39／99／179：

- 每則 NT$0.6–0.78，比兩個方案的每則都便宜一半以上。
- Starter 加一包 300 則（NT$769、600 則）就比 Essential（NT$1,290、800 則）划算，會吃掉升級。
- 教練重度用法下每則實收約 NT$0.5–0.6，低於成本 NT$0.96。

---

## 4. 目標規則

### 4.1 行為矩陣

| 方案 | 狀態 | 伺服器 | App |
|---|---|---|---|
| Free | 本月額度用完 | 429 `Monthly limit exceeded`（現狀），`topupEligible: false` | 付費頁（現狀），沒有加購 |
| Free（以前付費、還有加購餘額） | 本月額度用完、加購夠 | 200，扣加購 | 額度列顯示加購餘額；不能再買 |
| Starter／Essential | 本月額度夠 | 200，扣本月額度（現狀） | 現狀 |
| Starter／Essential | 本月額度不夠、加購夠 | 200，本月剩的先扣，不夠的扣加購 | 額度列「本月剩 0 則・加購 N 則」 |
| Starter | 本月＋加購都不夠 | 429 monthly，`topupEligible: true`（開關開時） | 額度不足畫面：升級 Essential（推薦）＋加購 50／150 |
| Essential | 本月＋加購都不夠 | 429 monthly，`topupEligible: true`（開關開時） | 額度不足畫面：加購 50／150／300，不叫升級 |
| 任何方案 | 撞每日上限 | 429 daily（現狀），`topupEligible: false` | 現狀（講恢復時間；Free／Starter 補升級說法） |
| Essential | 加抽翻牌：本月剩不到 20 則、加購有 20 則以上 | 429 訊息額度不足（現狀：加抽不用加購） | 現狀提示 |
| 任何方案 | 2001–4000 字分析 | 「額度夠」改成本月＋加購夠；確認後扣 20，照 D3 合扣 | 確認框照舊顯示「本次將扣 20 則」 |
| 任何方案 | 開關關 | `topupEligible: false`、`topupSalesEnabled: false` | 不顯示加購；已有的加購照用 |
| 任何方案 | 在 AI 鍵盤撞到本月額度 | 現狀 | 鍵盤 extension 不能購買：照舊提示，回 App 才能加購 |

### 4.2 數字核對

- 加購 50 則 ≈ 5–7 次截圖分析，或 50 次 Coach 正式建議。
- Starter 用完 300 則之後：
  - 買一包 150（NT$330）：這個月合計 450 則、NT$920。
  - 買兩包：600 則、NT$1,250。
  - 升級 Essential：800 則、NT$1,290，而且從 App 升級時 sync-subscription 會把本月已用歸零（`usage_reset.ts`）。
- Essential 用完 800 則之後：300 則包 NT$490，每則 1.63（方案內 1.61）。

### 4.3 文案（草稿，Eric 可改字）

| 位置 | 文字 |
|---|---|
| 額度列（有加購餘額時） | 本月剩 {X} 則・加購 {Y} 則 |
| Starter 月額度用完（標題） | 本月額度用完了 |
| Starter 月額度用完（內文） | 升級 Essential，本月額度立刻重算為 800 則；或先加購則數撐到下個月。 |
| Essential 月額度用完（內文） | 本月額度下個月 1 日早上 8 點恢復；需要的話可以先加購。 |
| 加購按鈕 | 加購 {N} 則・NT${P} |
| 購買前確認窗 | 加購 {N} 則・NT${P}。本月額度用完後才會用到，不會過期；每日上限照舊。 |
| 購買成功 | 已加購 {N} 則 |
| 入帳延遲 | 購買完成，則數入帳中，稍後會出現在額度列。 |
| 等待核准（Ask to Buy） | 購買等待核准，核准後會自動入帳。 |
| 設定頁額度區 | 加購餘額 {Y} 則（不會過期）；按鈕「加購則數」 |
| 刪帳號確認（新增一句） | 未用完的加購則數會一併作廢。 |
| App Store 商品顯示名稱 | 加購 50 則（Starter）、加購 150 則（Essential）……（30 字以內） |

---

## 5. 第一刀：伺服器＋資料庫（R3）

### 5.1 Migration（一個檔，例：`2026111xxxxxxx_message_topup.sql`）

1. **`subscriptions` 加欄位**
   ```sql
   purchased_messages_balance INTEGER NOT NULL DEFAULT 0
     CHECK (purchased_messages_balance >= 0)
   ```
2. **加購帳本 `message_topup_purchases`**（RLS 開、不給使用者 policy，只有 service_role 讀寫）

   | 欄位 | 說明 |
   |---|---|
   | `id` | UUID PK |
   | `user_id` | → `public.users(id)` ON DELETE CASCADE |
   | `store` | `app_store`／`play_store` |
   | `store_transaction_id` | 商店交易 ID；`UNIQUE (store, store_transaction_id)` 防重複入帳 |
   | `product_id` | 商品 ID |
   | `product_tier` | 商品屬於哪個方案（`starter`／`essential`） |
   | `tier_at_grant` | 入帳當下使用者的方案（可能是 free，D2） |
   | `units` | 入帳則數（> 0）；由伺服器商品表決定，不信任 App |
   | `environment` | `PRODUCTION`／`SANDBOX`（D10） |
   | `price_amount`、`currency` | 商店回報的金額（可空，對帳用） |
   | `purchased_at`、`granted_at` | |
   | `grant_source` | `webhook`／`client_sync` |
   | `refunded_at`、`refund_clawback_units`、`refund_shortfall_units` | 退款（D7） |

3. **加購扣用紀錄 `message_topup_usage`**（`user_id`、`units`、`created_at`；只有 service_role）：每次從加購扣就寫一列，給對帳與上線後分析用。
4. **`increment_usage` 改版**：簽名與回傳型別不變（VOID），用 `CREATE OR REPLACE`。
   ```text
   鎖 subscriptions 列（FOR UPDATE，同現狀）
   若有給 p_monthly_limit：
     本月可用 = max(0, p_monthly_limit − monthly_messages_used)
     從本月扣 = min(p_messages, 本月可用)
     從加購扣 = p_messages − 從本月扣
     若 從加購扣 > purchased_messages_balance → RAISE QUOTA_EXCEEDED_MONTHLY
   若沒給 p_monthly_limit（舊的 2 參數呼叫）：
     從本月扣 = p_messages；從加購扣 = 0（現狀行為）
   若有給 p_daily_limit 且 daily_messages_used + p_messages > p_daily_limit
     → RAISE QUOTA_EXCEEDED_DAILY（每日上限算全部，D4；月先於日的順序不變）
   UPDATE：月已用 += 從本月扣；日已用 += p_messages；加購餘額 −= 從加購扣
   若 從加購扣 > 0 → 寫一列 message_topup_usage
   users.total_analyses + 1（現狀）
   ```
   - 扣完之後的顯示數字（`purchasedRemaining`）由 Edge 重讀一次 `subscriptions` 列取得，不改回傳型別，包裝 RPC 也不用動。
5. **分析的扣費 RPC 改成傳上限**：`charge_stream_analysis_run`、`charge_stream_analysis_run_v3` 各加 `p_monthly_limit INTEGER DEFAULT NULL, p_daily_limit INTEGER DEFAULT NULL`，原樣傳給 `increment_usage`。
   - 一定要做。不改的話，本月額度用完、有加購餘額的人會通過 Edge 預檢，扣費卻全部記到本月已用、加購餘額不減，等於白送。
   - 加參數會變成新的 overload：照 `20260702120000` 的前例，先 `DROP FUNCTION` 舊簽名再 `CREATE`，重新 `REVOKE`／`GRANT`，最後 `NOTIFY pgrst, 'reload schema'`。
   - `create_charged_analysis_run`：現行 Edge 已不呼叫，不改；§9 的唯讀掃描會列出它，確認正式環境也沒有呼叫者。
6. **發放 RPC `grant_message_topup(...)`**
   - 先確保 `subscriptions` 列存在（沒有就插 free 預設列），再鎖列。
   - `INSERT … ON CONFLICT (store, store_transaction_id) DO NOTHING`；有插進去才 `purchased_messages_balance += units`。
   - 回傳 `(granted BOOLEAN, purchased_balance INTEGER)`；同一筆交易重送回 `granted = false`、餘額不變。
7. **退款 RPC `refund_message_topup(p_store, p_store_transaction_id, p_refunded_at)`**
   - 鎖帳本列與 `subscriptions` 列；已經退過就不動。
   - 扣回 = min(units, 目前餘額)；差額 = units − 扣回；兩個數字寫回帳本。
   - 找不到交易（例如退款通知比入帳早到）：回 `not_found`。Edge 記錄並回 200，讓 RevenueCat 不重送，另外告警。
8. **權限**：新函式都 `SECURITY DEFINER`、`SET search_path = public`，只 GRANT service_role（同 `increment_usage`）。
9. **不動**：`claim_practice_profile_draw`（加抽不用加購，D5）、月／日重置。

### 5.2 伺服器（Edge）

1. **商品表 `_shared/topup_products.ts`**：商品 ID → `{ tier, units }`。伺服器是唯一真相源，App 只鏡像顯示用。

   | 商品 ID | 方案 | 則數 | 價格（只寫在商店） |
   |---|---|---|---|
   | `topup_s50` | starter | 50 | NT$120 |
   | `topup_s150` | starter | 150 | NT$330 |
   | `topup_e50` | essential | 50 | NT$90 |
   | `topup_e150` | essential | 150 | NT$250 |
   | `topup_e300` | essential | 300 | NT$490 |

   - **商品 ID 不能含 `starter`、`essential` 這兩個字。** §2 列的四個伺服器端判斷都用「ID 含這兩個字」決定方案；若命名成 `topup_essential_150`，它的退款事件會被當成 Essential 訂閱取消處理。App Store 的商品 ID 建了就不能改名、也不能重用，建之前要定案。
   - 另外在這四個判斷與 App 的 `SubscriptionTierHelper` 前面都先擋 `isTopupProduct(id)`（雙重保險）。
   - 不在表上的一次性購買：不入帳、告警（營運錯誤監看）。
2. **`_shared/quota.ts`**
   - `SubscriptionRow` 加 `purchased_messages_balance`。
   - `checkQuota`：本月可用 + 加購餘額 ≥ cost 才過；月先於日、每日照算全部。
   - `buildQuotaExceededPayload` 加 `purchasedRemaining`、`topupEligible`（開關開、方案是 starter／essential、原因是 monthly 才是 true）。
3. **analyze-chat**
   - `analyze_chat_handler.ts`、`subscription_access.ts`、`opener_handler.ts`、`opener_flow_handler.ts`、`new_topic_handler.ts`、`optimize_refine_flow.ts` 的預檢與 429 回應同上。
   - `stream_run_store.ts` 呼叫 v2／v3 扣費 RPC 時帶上限。
   - 成功回應的 `usage` 加 `purchasedRemaining`。
   - 開場救星第一段與截圖辨識的「有沒有額度」關卡把加購算進去。
4. **其他扣費的 function**：coach-chat、coach-follow-up、keyboard-reply、keyboard-assist、practice-chat（對話、提示）讀 `subscriptions` 時多拿 `purchased_messages_balance`，走新的 `checkQuota`。`practice-chat/draw_handler.ts` 不改（D5）。
5. **revenuecat-webhook**
   - 先判斷 `isTopupProduct(product_id)`，**在訂閱的 switch 之前**分流；加購商品的事件一律不碰訂閱欄位。
   - `NON_RENEWING_PURCHASE`：`grant_message_topup`（`grant_source = webhook`，帶 `environment`、交易 ID、`price`、`currency`、`purchased_at_ms`）。
   - 退款：RevenueCat 對消耗型商品退款送 `CANCELLATION`（`cancel_reason` 為 `CUSTOMER_SUPPORT`；實作時以 RevenueCat 文件再確認）→ `refund_message_topup`。
   - `TRANSFER`：不搬加購餘額（消耗型商品不能還原，餘額跟 VibeSync 帳號走）。
   - 已刪除的使用者：跟現狀一樣記錄後略過。
6. **sync-subscription**（App 購買後立刻呼叫，也是漏收 webhook 時的補救）
   - 從 RevenueCat subscriber 的 `non_subscriptions` 找出還沒入帳的加購交易 → `grant_message_topup`（`grant_source = client_sync`）。
   - 回應加 `purchasedMessagesBalance`、`topupSalesEnabled`。
7. **開關 `MESSAGE_TOPUP_SALES`**：每次請求讀；只影響 `topupEligible`、`topupSalesEnabled`。發放、退款、扣用都不看開關（D11）。

### 5.3 上線後的狀態

- 上線時所有人加購餘額都是 0：扣費結果與現狀相同，429 只多兩個欄位。
- 舊版 App 不認得新欄位，照舊顯示。

---

## 6. 第二刀：App（R3）

### 6.1 商店與 RevenueCat（Eric 操作）

1. App Store Connect 建 5 個**消耗型**商品（§5.2 商品表），顯示名稱寫明則數與方案。不要開「推廣 App 內購買項目」，免得 Free 從商店頁買到。
2. RevenueCat 加這 5 個商品，建兩個 offering：`topup_s`（50、150）、`topup_e`（50、150、300）。不掛 entitlement。
3. Google Play（Android 公開版時）：同樣 5 個消耗型商品。

### 6.2 App 改動（預計檔案）

| 檔案 | 改什麼 |
|---|---|
| `lib/core/services/usage_service.dart` | `UsageData` 加 `purchasedBalance`；`canAfford(n)`＝本月剩＋加購 ≥ n 且今日剩 ≥ n；`canAnalyze` 同理；另加只看本月的判斷給加抽翻牌用（D5） |
| `lib/core/services/revenuecat_service.dart` | 依方案拉 `topup_s`／`topup_e` offering；購買消耗型商品 |
| `lib/features/subscription/domain/services/subscription_tier_helper.dart` | 判斷方案前先排除加購商品 ID |
| `lib/features/subscription/data/providers/subscription_providers.dart` | 購買後呼叫 sync-subscription、更新加購餘額 |
| 新增 `lib/features/subscription/presentation/widgets/topup_sheet.dart` | 加購清單＋購買前確認窗（§4.3） |
| `lib/features/subscription/presentation/widgets/home_quota_strip.dart` | 有加購餘額時顯示「本月剩 X 則・加購 Y 則」 |
| `lib/features/subscription/presentation/quota_copy.dart` | 月額度用完的說法：Starter 升級＋加購、Essential 加購（§4.3） |
| `lib/features/analysis/presentation/helpers/analysis_quota_hints.dart`、`lib/shared/widgets/analysis_preview_dialog.dart`、`lib/features/opener/presentation/widgets/opener_quota_sheet.dart`、`lib/features/new_topic/presentation/widgets/new_topic_view.dart`、`lib/features/coach_chat/presentation/widgets/coach_surface.dart`、`lib/features/practice_chat/presentation/screens/practice_collection_screen.dart` | 收到 `topupEligible: true` 的月額度 429 時開加購（Starter 另有升級）；圖鑑的加抽判斷改用只看本月的版本 |
| `lib/features/subscription/presentation/screens/settings_screen.dart` | 額度區顯示加購餘額；`topupSalesEnabled` 時顯示「加購則數」 |
| 刪帳號確認頁 | 加一句「未用完的加購則數會一併作廢。」 |

### 6.3 購買流程

1. 伺服器回 `topupEligible: true`，或設定頁 `topupSalesEnabled: true` 且方案是 starter／essential，才顯示加購。
2. 使用者選包 → 我們的確認窗 → Apple 購買視窗。
3. 成功 → 呼叫 sync-subscription → 顯示「已加購 N 則」、更新額度列。
   - 不自動重送剛剛被擋的動作，免得使用者沒按就扣；回到原畫面讓他再按一次。
4. 取消：關掉，不提示錯誤。等待核准（Ask to Buy）：顯示 §4.3 那句。失敗：沿用 `purchase_error_message.dart` 的說法。
5. 付款成功但 sync 失敗或還沒入帳：顯示「入帳延遲」那句；webhook 到了就會入帳，下次開額度列會更新。

### 6.4 漏斗事件

新增 `topup_offer_shown`（帶 tier、觸發的功能）、`topup_purchase_started`、`topup_purchase_completed`（帶商品、則數）、`topup_purchase_failed`（帶原因），寫進 `docs/integrations/funnel-events-v1.md`。

---

## 7. 測試

### 7.1 資料庫（scratch PG16 真交易 smoke，比照 `docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh`）

- 合扣：本月剩 3、加購 10、扣 7 → 本月 +3、加購 −4、寫一列扣用紀錄。
- 本月剩 0、加購 5、扣 7 → RAISE monthly，什麼都不變（整筆 rollback，包裝 RPC 的 run 也不留）。
- 每日上限：加購夠、今日剩不足 → RAISE daily。
- 2 參數舊呼叫：行為與現狀相同、不動加購。
- 併發：兩個請求同時扣、加購只夠一個 → 一成一敗，餘額不會變負。
- v2／v3 分析扣費 RPC 帶上限時走合扣；不帶時照舊。
- 發放冪等：同一筆交易送兩次 → 只入帳一次。
- 退款：餘額夠就全扣回；只剩部分 → 扣到 0、差額記帳本；退兩次只算一次；找不到交易回 not_found。
- `claim_practice_profile_draw` 不動加購餘額。
- 刪除使用者時帳本 cascade。

### 7.2 Deno

- 商品表：五個商品的則數；未知商品不入帳；四個伺服器端方案判斷遇到加購商品 ID 都不回方案。
- `checkQuota`：本月＋加購的各種邊界；月先於日不變；429 新欄位；開關關時 `topupEligible: false`。
- webhook：`NON_RENEWING_PURCHASE` 入帳（含沙盒）、重送不重複；加購商品的 `CANCELLATION` 走退款、不碰訂閱欄位；`TRANSFER` 不搬餘額；`EXPIRATION` 歸零的 payload 不含加購餘額；訂閱事件其餘行為不變。
- sync-subscription：補入帳 `non_subscriptions` 裡還沒入帳的交易；升級歸零不動加購餘額；回應新欄位。
- analyze-chat：v2／v3 扣費 RPC 呼叫帶上限；分析、開場救星、新話題、我幫你修、截圖辨識關卡在「本月 0、加購夠」時放行。
- `tier_limits_parity_test.ts` 照舊通過（額度表沒改）。

### 7.3 Flutter

- `UsageData.canAfford`／`canAnalyze` 含加購；加抽判斷只看本月。
- 額度列兩種顯示。
- 額度不足畫面：Free 沒有加購；Starter 升級在前＋兩包；Essential 三包；`topupEligible: false` 時不顯示。
- 購買流程：成功、取消、等待核准、失敗、入帳延遲。
- `SubscriptionTierHelper` 遇到加購商品 ID 不回方案。
- 設定頁入口與刪帳號確認文案。

---

## 8. 驗收（Eric 實機，TestFlight 沙盒）

驗收要用**不在 `TEST_EMAILS`** 的一般帳號（測試帳號不扣額度）。把本月已用調到接近上限要改正式資料，先經 Eric 核准。

1. Starter 帳號用完本月額度 → 分析被擋 → 看到升級 Essential（推薦）與加購 50／150。
2. 買 50 則 → 額度列「本月剩 0 則・加購 50 則」→ 分析 7 則 → 「加購 43 則」。
3. 本月剩 3 則時分析 7 則 → 本月 0、加購少 4。
4. 撞每日上限 → 只講明天恢復，沒有加購。
5. Essential 帳號用完 → 只看到三包，沒有升級字樣。
6. Free 帳號：任何地方都沒有加購。
7. 加抽翻牌：本月不足 20、加購足夠 → 仍是額度不足提示。
8. 伺服器開關關掉 → 加購入口消失，已有的加購照用。
9. 退款：用 RevenueCat 測試事件或伺服器測試驗（實機沙盒退款不好觸發）。

---

## 9. 上線順序

1. Eric 確認 §1、§1.1；商品 ID 定案後在 App Store Connect、RevenueCat 建好（第二刀才用，可以先做）。
2. **第一刀**
   1. 主審 APPROVED 後，照 `docs/shared-agent-rules.md` 的單檔 migration 程序套用到正式資料庫（不用 `supabase db push`），套完唯讀驗證欄位、函式與權限。
   2. 唯讀列出正式資料庫裡所有呼叫 `increment_usage` 的函式（`pg_get_functiondef`），確認沒有漏掉的 2 參數呼叫者（讀正式資料要 Eric 核准）。
   3. migration 驗證過才推 Edge（`analyze-chat` 照舊 `--no-verify-jwt`）；`MESSAGE_TOPUP_SALES` 保持關。
   4. 用 RevenueCat 的測試事件對測試帳號驗入帳、重送、退款。
3. **第二刀**：服務條款、隱私權政策先更新上線 → App build（TestFlight 照 §8 驗收）→ 開 `MESSAGE_TOPUP_SALES` → 送審。App Review 備註寫明：消耗型商品、只賣給訂閱者、用完月額度才會用、不過期。

---

## 10. 舊版 App 相容

- 舊版不會顯示加購，也買不到；第一刀對舊版完全透明（餘額 0）。
- 有加購餘額的人若用舊版：伺服器照常放行，但舊版自己的事前判斷（只看本月剩餘）可能先擋下，要更新才用得到加購。只會比較嚴，不會多扣。

---

## 11. 回退

- **停賣**：關 `MESSAGE_TOPUP_SALES`，不用出 build；已買的照用。
- **App 第二刀**：回退 build 或關開關。
- **Edge**：開賣之後不能退回不認得加購餘額的版本，否則有餘額的人會被擋，等於扣住已付款的則；要退就先停賣，保留預檢與扣費的加購邏輯。
- **Migration 不回退**：有了入帳紀錄與餘額之後，拿掉欄位會丟資料。

---

## 12. 要一起更新的文件

- `docs/decisions.md`：拍板後加 ADR（加購則數）。
- `docs/pricing-final.md`：「加購訊息包（規劃中）」整段換成這份的價格與規則。
- `docs/legal/terms-of-service.md` §4.4（退款）、§4.5（加購不過期、使用順序、每日上限、刪帳號作廢）；隱私權政策補加購紀錄。
- `docs/integrations/revenuecat.md`：消耗型商品、offering、webhook 事件。
- `docs/app-review-submission-package.md`：App 內購買清單與審核備註。
- `docs/testflight-regression-checklist.md`：§8 的步驟。
- `docs/migrations-ledger.md`、`docs/integrations/funnel-events-v1.md`。

---

## 13. 上線後看什麼

- 付費用戶撞到本月額度的比例；看到加購到真的買的轉換率。
- Starter 加購過的人 30 天內升級 Essential 的比例（D9 的升級梯子有沒有作用）。
- 退款率與退款差額（D7）；沙盒入帳量（D10）。
- 流通中的加購餘額總數（已收款、還沒提供服務）。
- 每則實際成本：讀正式 `ai_logs`（要 Eric 授權）核對 §3.1。Coach、Follow-up、鍵盤目前完全沒寫 `ai_logs`，要先補紀錄才量得到。

---

## 14. 這次不做

- Free 購買、比 50 則更小的包。
- 加購的則突破每日上限、拿去加抽翻牌。
- 給使用者看的加購紀錄頁（帳本先只給伺服器用）。
- 自動續訂的加購方案、家人共享、網頁版購買。
- 管理端營收報表加加購收入（另案）。
- **Coach 的成本**：每則約 NT$1.6，高過 Essential 方案內每則實收 NT$1.29，是 C 用法負毛利的主因。它固定的提示詞約 5,300 字、沒開快取；另案評估加快取或改扣法。

---

## 附錄 A：成本試算的算法與資料來源

| 項目 | 數字 | 來源 |
|---|---|---|
| Sonnet 5／5.5 單價 | 輸入 US$2、輸出 US$10／百萬 token；5.5 快取寫 2.5、讀 0.1 | `supabase/functions/_shared/model_pricing.ts` |
| v3 分析提示詞 | 讀局面 3,289 字、寫卡 5,174 字（預設開關） | 本機呼叫 `readSystemPrompt()`、`writeSystemPrompt()` 量的 |
| v3 每次分析 | 快取沒命中約 US$0.035、命中約 US$0.014；對話每多 1,000 字約 +US$0.004 | 23 個內建案例（`analyze-chat/testdata/guide_v3_replay_fixtures.json`）；輸入每字 1 token、輸出每字 0.75 token，每次呼叫另加 200 token 思考 |
| 輸出 token／可見字 | 約 0.63（Sonnet 5.5、effort low，含思考） | `tools/analyze-v2-blackbox/out/2026-10-02-e2e/records.json` |
| v2 每次分析（對照） | US$0.073 | `tools/analyze-v2-blackbox/out/2026-10-02-e2e/summary.md` |
| 截圖辨識 | 每張約 US$0.0075 | `docs/plans/2026-06-12-ocr-golden-set-design.md` |
| 分析其他 | 對象記憶（Haiku 5.5）約 US$0.001；重試與備援 +5% | `analyze-chat/guide_v3/model_calls.ts` |
| 開場救星／新話題生成 | 每次 US$0.010–0.012 | `docs/reviews/2026-10-12-opener-newtopic-sonnet55-blackbox.md` |
| Coach | 固定提示詞約 6,500 字＋社交知識（≤1,700 字）＋脈絡；沒開快取；輸出上限 1,200 token；語意審核約 US$0.009；估每次正式建議 US$0.049（含 12% 重試、平均 0.5 次免費釐清） | `supabase/functions/coach-chat/prompts.ts`、`generation.ts`、`semantic_critic.ts` |
| 練習室 | DeepSeek 每則回覆 US$0.0006–0.0011；Haiku 對話一輪約 US$0.002、檢討約 US$0.015；提示約 US$0.01 | `tools/practice-agency-eval/README.md`、`supabase/functions/practice-chat/cost_fuse.ts`、`docs/plans/2026-07-22-hint-single-shot-redesign-design.md` |
| 匯率、稅、平台費 | US$1 ≈ NT$32；營業稅 5%（含在售價內）；Apple 15%／30%；RevenueCat 1% | 假設 |

- 這份沒有讀正式 `ai_logs`，誤差可能有 ±30%。§3.5「加購每則不輸方案內每則」的結論兩邊用同一套成本比較，不受這個誤差影響。
- Coach、Follow-up、鍵盤的成本是從提示詞長度推的，因為它們沒寫 `ai_logs`。
