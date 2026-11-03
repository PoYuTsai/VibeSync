# 抽卡額度改版實作規格：讓每一次翻牌更珍貴（2026-11-03）

> **狀態**：第一刀已上線（main `63a4d3ab`、practice-chat v481）；第二刀實作中（Eric 2026-11-03「處理乾淨吧 第二刀」，套正式資料庫 migration 與推送另外核准）。Eric 2026-11-03 拍板：§1 D1–D13 照規格（含 D12、D13）；第一刀的 1a、1b 伺服器與 App 一起進 main，伺服器推上去就對 1.0.1 生效，畫面改動跟下一個 build（1.0.2）走（1.0.2 送審時間由 Eric 決定，§6 的舊版落差在那之前都存在）；第二刀（migration）第一刀上線後另外核准。
> **基準**：`2788e9b`。
> **範圍**：練習室翻牌的每日次數、扣額度加抽（含使用者同意）、相關文案與額度列。
> **不動**：稀有度機率與補位規則、台北中午 12 點重置、免費首抽（含發放時機）、起步清單 +1、SR 限定翻牌券、揭曉儀式、圖鑑格子卡。
> **風險等級**：第一刀 R2（訂閱權益、額度、付費頁、Edge 請求與回應欄位，不改資料庫）；第二刀 R3（扣費 RPC 與扣費紀錄的 migration）。

---

## 0. 摘要

付費方案改成「每天中午一位新的她」：

| | Free | Starter（NT$590） | Essential（NT$1,290） |
|---|---|---|---|
| 每天免費翻牌 | 0（不變） | 3 → **1** | 5 → **2** |
| 一次性（首抽／起步清單 +1／SR 限定翻牌） | 不變 | 不變 | 不變 |
| 扣額度加抽 | 不行（不變） | 5 則、無上限 → **取消** | 5 則、無上限 → **每天最多 1 次、每次 20 則** |
| 一天最多 | 只有首抽 1 次 | **1** | **3**（第 3 張要 20 則） |
| 集滿 100 張（天天抽） | — | 約 33 天 → **約 98 天** | 約 20 天 → **約 49 天**（天天加抽約 33 天） |

分兩刀上線：

- **第一刀（R2，不改資料庫，建議拆兩個 PR）**
  - **1a 補既有缺口**：會扣額度的翻牌，伺服器只在使用者按過扣額度確認窗後才扣；額度查詢帶加抽價（§2.1）。
  - **1b 改次數與文案**：次數改 1／2、Starter 取消加抽、文案與「下一位」恢復時間。Essential 暫時保留 5 則加抽。
- **第二刀（R3，要 migration）**：Essential 加抽改成每天最多 1 次、每次 20 則、圖鑑集滿後不開放。

---

## 1. 決策（Gate：請 Eric 確認）

| # | 決定 | 理由 |
|---|---|---|
| D1 | 每天免費翻牌：Free 0／Starter 1／Essential 2 | 對上一天練一位的節奏；Essential 是 Starter 的 2 倍，對上 2.2 倍價差；圖鑑 Starter 撐約一季、Essential 約七週 |
| D2 | Free 不變：只有一次首抽（免費帳號第一次進練習室就發，ADR #35 決定 7） | 已是最少；免費版靠 SR 限定翻牌、續聊、每天一位新的她三個鉤子轉換 |
| D3 | Starter 取消扣額度加抽；今天的翻牌用完 → 付費頁（現成的 Starter 標題「升級 Essential…」） | 加抽沒上限，等於把減少的次數買回來；不開放也給 Starter 一個升級理由 |
| D4 | Essential 加抽：每次 20 則、每個翻牌窗（台北中午到隔天中午）最多 1 次、免費 2 次用完才出現、沒用完不累積 | 20 則約等於 2 次一般分析或 20 場練習，讓翻牌有身價；每天上限守住稀有感；天天用一個月要約 600 則，會自我節制 |
| D5 | 圖鑑集滿後不開放付費加抽（免費翻牌照舊可以抽重複，維持現有「角色已集滿」確認窗） | 20 則換一張重複的人不划算 |
| D6 | 機率、補位規則、重置時間、起步清單 +1、SR 限定翻牌都不變；不加保底 | 一訂閱就送 SR 限定翻牌，Game 不受影響；Starter 每天 1 抽，30 天內至少一張 SR 的機率 96% |
| D7 | 今天的免費翻牌用完時，圖鑑額度列寫出下一次恢復時間（今天／明天中午 12:00） | 讓等待變成期待 |
| D8 | 賣點文案加上「每天中午」的儀式感（逐字見 §4.3、§5.4），Eric 可改字 | 「每天翻 1 位」聽起來很少 |
| D9 | 分兩刀上線；兩刀之間 Essential 暫時保留 5 則、無上限加抽 | 第一刀不用 migration、能先上線驗手感；內測期間可接受這段空窗。不想要空窗就兩刀一起上 |
| D10 | Essential 的加抽用完（或已集滿）時只提示「今天的翻牌用完了，每天中午 12 點恢復。」，不開付費頁 | Essential 沒有更高方案可升級 |
| D11 | 「今天的翻牌都用完了」的伺服器回應：HTTP 429 加 `error: "practice_draw_used_up"`，不帶訊息額度欄位 | 跟「訊息額度不足」的 429 分開；舊版 App 收到 429 也會照 `message` 顯示同一句 |
| D12（新增） | 會扣額度的翻牌一定要使用者明確同意：只有在扣額度確認窗按下確認，請求才帶 `confirmPaidExtra: true`；伺服器沒看到就不扣，回 409 `practice_draw_confirm_required`，App 收到就跳確認窗 | 修 §2.1 缺口 1：現在伺服器加抽不需要同意，App 有路徑會不問就扣。漲到 20 則後代價更高，而且付費取得隨機角色前必須先公開機率 |
| D13（新增） | 額度查詢回傳加抽價（第二刀再加今天剩幾次）；App 不管是否已揭曉，只要知道今天的免費次數用完，都先走同一套付費前判斷 | 修 §2.1 缺口 2：App 重開後不知道加抽價，Essential 會被錯送進付費頁 |

---

## 2. 現況（以程式為準）

| 項目 | 真相源 | 現值 |
|---|---|---|
| 每天免費翻牌 | `supabase/functions/practice-chat/draw_decision.ts` `PRACTICE_DRAW_FREE_ALLOWANCE`；App 鏡像 `lib/core/constants/app_constants.dart` | free 0／starter 3／essential 5 |
| 能不能加抽 | `draw_decision.ts` `paidExtraDrawAllowedForTier` | starter、essential 可以 |
| 加抽價格 | `draw_decision.ts` `PRACTICE_DRAW_EXTRA_COST` | 5 則，沒有次數上限（只受訊息額度限制：Starter 一天最多再加 10 抽、Essential 24 抽） |
| 資料庫把價格鎖死 | 扣費紀錄 `cost_messages IN (0, 5)`（`supabase/migrations/20260626064403_practice_profile_draw_events.sql`）；claim RPC 收到不是 5 就 RAISE（現行版本 `supabase/migrations/20260808155210_claim_draw_exclude_sr_ticket.sql`） | 只能 5 |
| 重置 | `draw_decision.ts` `taipeiNoonResetWindow` | 台北中午 12:00 |
| 圖鑑 | `supabase/functions/practice-chat/practice_persona.ts` | 100 張（SR 20／R 40／N 40），抽過的永遠不再抽到，抽 100 次就集滿 |
| 額度查詢 | `draw_handler.ts` `handleDrawStatus`；App `refreshDrawQuotaStatus` | 只回免費次數，刻意不帶加抽資訊 |
| 扣額度同意 | `practice_collection_screen.dart` `_confirmDraw` 的註解：「伺服器加抽不需要同意，這裡是唯一的關卡」 | 只靠 App 的確認窗 |

為什麼要改（細節見規劃對話）：

1. 圖鑑用得太快：天天抽，Essential 約 20 天、Starter 約 33 天集滿，第一個月就把「每天回來看新的她」用完。
2. 抽到的比練得完的多：一天 3–5 位新角色，很可能多數卡抽了卻沒聊過（推論，未用資料驗證）。
3. 揭曉儀式一天看 5 次就成了例行公事。
4. 加抽沒有上限，只減少每天次數擋不住。

### 2.1 既有缺口（寫規格時發現；從程式推斷，未實機重現）

1. **不問就扣。**
   - 進圖鑑時沒有進行中的練習、也沒有「抽了還沒聊」的草稿，畫面就是「未揭曉」狀態。這時按翻牌，`_onDrawPressed` 的 `!state.isRevealed` 分支不看剩餘次數就直接送出。
   - 付費方案今天的免費次數已用完時，伺服器會直接扣加抽費用（現在 5 則）。使用者沒看到扣額度確認窗，也沒看到這一次的機率；Apple 審核準則 3.1.1 要求付費取得隨機物品前先公開機率。
   - 已揭曉分支在剩餘次數還不知道時（額度查詢失敗）也會直接送出。
   - 重現方式（現在的 Starter 或 Essential 都可以）：用完今天的免費翻牌 → 今天抽到的人都聊過並拆解完 → 關掉 App 重開 → 進圖鑑按翻牌。照程式推斷，會直接扣 5 則、不跳確認窗。
2. **重開後不知道加抽價。**
   - 加抽價只有翻牌回應和「抽了還沒聊」的草稿會帶，從進行中的練習還原（已揭曉）時 `drawExtraCost` 是空的。
   - Essential 免費用完按翻牌時，既有預判看到「免費 0、加抽價 0」，會送進付費頁，而不是扣額度確認窗。

第一刀的 1a 補這兩個缺口：伺服器要求明確同意（D12）、額度查詢帶加抽價、App 兩個分支共用付費前判斷（D13）。第二刀把價格調到 20 則之前一定要先完成 1a。

---

## 3. 目標規則

### 3.1 行為矩陣（第二刀完成後）

| 方案 | 狀態 | 伺服器 | App |
|---|---|---|---|
| Free | 首抽還在 | 200，扣 0 | 揭曉 |
| Free | 首抽已用 | 402 `practice_draw_upgrade_required`（現狀） | 付費頁（免費版標題） |
| Starter | 今天的 1 次還在 | 200，扣 0 | 揭曉 |
| Starter | 今天的 1 次已用 | 402 `practice_draw_upgrade_required` | 付費頁（Starter 標題） |
| Essential | 免費還有 | 200，扣 0 | 揭曉 |
| Essential | 免費 0、加抽還有 1 次、額度 ≥ 20、未集滿 | 請求帶同意 → 200，扣 20 | 先跳確認窗（20 則＋這一次的機率），確認後才送出；揭曉，額度列 −20 |
| Essential | 同上，但請求沒帶同意（例如舊版 App、App 不知道剩餘次數） | 409 `practice_draw_confirm_required`，不扣 | 跳確認窗；舊版 App 顯示「翻牌失敗了，再試一次。」 |
| Essential | 免費 0、今天的加抽已用 | 429 `practice_draw_used_up` | 提示「今天的翻牌用完了，每天中午 12 點恢復。」，不開付費頁 |
| Essential | 免費 0、額度不到 20 則 | 429 訊息額度不足（現狀） | 同上提示（現狀） |
| Essential | 免費 0、圖鑑已集滿 | 不開放加抽 → 429 `practice_draw_used_up` | App 先擋下，同上提示 |
| 任何付費方案 | 使用 SR 限定翻牌券 | 照舊（不佔任何次數） | 照舊 |

第一刀期間：Starter 的行為已是上表的樣子；Essential 免費 0 之後仍是 5 則加抽（要確認、沒有上限）。

### 3.2 數字核對

- 集滿天數：100 張扣掉起步清單 +1 與 SR 限定翻牌 1 張，要靠每天翻牌抽 98 張。
  - Starter 98 ÷ 1 ≈ 98 天。
  - Essential 98 ÷ 2 = 49 天。
  - Essential 天天加抽 98 ÷ 3 ≈ 33 天，加抽約 33 次 × 20 = 約 660 則。
- SR：每抽 10%（還沒抽完時）。
  - Starter 每天 1 抽，30 天內至少一張 SR = 1 − 0.9³⁰ ≈ 96%。
  - Essential 每天 2 抽，7 天內 = 1 − 0.9¹⁴ ≈ 77%。
  - 訂閱另送 SR 限定翻牌，Game 一訂閱就能玩。

---

## 4. 第一刀（R2，不改資料庫）

標 **[1a]** 的屬於補缺口的 PR，標 **[1b]** 的屬於改次數與文案的 PR。

### 4.1 伺服器（`supabase/functions/practice-chat/`）

- **[1b]** `draw_decision.ts`
  - `PRACTICE_DRAW_FREE_ALLOWANCE = { free: 0, starter: 1, essential: 2 }`。
  - `paidExtraDrawAllowedForTier(tier)`：只有 `essential` 回 `true`。
  - `PRACTICE_DRAW_EXTRA_COST` 維持 5（第二刀才改）。
  - 檔頭「規則」註解改成新數字，並指向本規格。
- **[1a]** `validate.ts`：`PracticeDrawRequest` 加 `confirmPaidExtra?: boolean`。`validateDrawRequest` 只認 `true`，其他值靜默忽略（比照 `srTicket`，不回 400 鎖死舊 App）。這個欄位不進冪等識別，requestId 照舊。
- **[1a]** `draw_handler.ts` `handleDrawProfile`
  - 拆成兩個值：
    - `tierAllowsPaidExtra = paidExtraDrawAllowedForTier(tier)`：方案有沒有加抽。
    - `allowPaidExtra = tierAllowsPaidExtra && request.confirmPaidExtra === true`：這一次能不能扣。
  - RPC 的 `p_allow_paid_extra` 傳 `allowPaidExtra`。
  - 成功回應的 `extraCostMessages` 改看 `tierAllowsPaidExtra`，免費翻的回應也要告訴 App 下一抽的價格。
  - `mapDrawRpcError` 的 `PRACTICE_DRAW_UPGRADE_REQUIRED`：
    - 方案不能加抽（Free、Starter）→ 現有 402，訊息「升級後每天可以翻更多陪練女孩。」對 Starter 仍正確。
    - 方案能加抽但這次沒同意 → 409 `practice_draw_confirm_required`，不寫事件、不扣費。body 如下：

      ```json
      {
        "error": "practice_draw_confirm_required",
        "message": "這一次會扣額度，請先確認。",
        "draw": {
          "freeAllowance": 2,
          "freeUsed": 2,
          "freeRemaining": 0,
          "extraCostMessages": 5,
          "nextResetAt": "<下一次台北中午>"
        }
      }
      ```

- **[1a]** `handleDrawStatus`：回應的 `draw` 加 `extraCostMessages`。方案能加抽回 `PRACTICE_DRAW_EXTRA_COST`，否則 0。這是新增欄位，不影響舊 App。
- 資料庫：不動。

### 4.2 App

**[1a]**
- `lib/features/practice_chat/data/services/practice_chat_api_service.dart`
  - `drawProfile` 加 `bool confirmPaidExtra = false`，true 時 body 帶 `'confirmPaidExtra': true`。
  - 非券抽的 409 且 `error == 'practice_draw_confirm_required'` → 丟新的 `PracticeDrawConfirmRequiredException`，帶 `freeAllowance`、`extraCostMessages`、`nextResetAt`。
  - `PracticeDrawQuotaStatus` 加選填 `int? extraCostMessages`，`fetchDrawQuotaStatus` 讀進來。缺欄位或負數當 null，不丟例外，跟舊伺服器相容。
- `lib/features/practice_chat/data/providers/practice_chat_providers.dart`
  - `drawNewPracticeGirl` 加 `bool confirmPaidExtra = false`，原樣傳給 API。
  - `_refreshDrawQuotaStatus`：有帶就寫 `drawExtraCost`，拿掉「刻意不動 drawExtraCost」的限制與註解。
  - 收到 `PracticeDrawConfirmRequiredException` 時：
    - requestId 換新（明確拒絕）。
    - 寫 `drawFreeAllowance`、`drawFreeRemaining: 0`、`drawExtraCost`、`drawNextResetAt`。
    - 設新旗標 `drawConfirmRequired: true`，比照 `drawUpgradeRequired`；下一次翻牌開始時清掉。
- `lib/features/practice_chat/presentation/screens/practice_collection_screen.dart`
  - 把已揭曉分支裡「免費次數用完」那段判斷抽成共用 helper，內容包括付費頁、扣額度確認窗、用完提示。
  - 未揭曉分支在免費次數已知用完時也先走這個 helper，不直接送出。「已知用完」指 `drawFreeRemaining == 0`，而且還沒過 `drawNextResetAt`。
  - 只有扣額度確認窗按下確認時，才呼叫 `drawNewPracticeGirl(confirmPaidExtra: true)`。「角色已集滿／仍要翻牌」這類沒提到扣額度的確認，不帶同意；既有「確認窗沒提扣額度就重走判斷」的保護照舊。
  - 監聽到 `drawConfirmRequired`：跳扣額度確認窗（同 `_confirmDraw`，價格照伺服器回的，附這一次的機率），不出錯誤提示。

**[1b]**
- `lib/core/constants/app_constants.dart`：`starterDailyDrawLimit = 1`、`essentialDailyDrawLimit = 2`（註解照舊寫明鏡像伺服器）。付費頁比較表、方案卡、撞牆頁標題裡的數字會自動跟著變。
- `lib/features/subscription/presentation/paywall_entry.dart` `_practiceDrawHeadline`：免費版標題換字（§4.3）。
- `lib/features/subscription/presentation/screens/paywall_screen.dart` `_buyHighlightsFor`：兩張方案卡的翻牌那行換字（§4.3）。
- `lib/features/subscription/presentation/quota_copy.dart`：新增純函式，判斷下一次恢復是「今天」還是「明天」。兩個時間都換算成 UTC+8，跟伺服器 `taipeiNoonResetWindow` 同一套算法（台灣沒有日光節約）：

  ```dart
  /// 翻牌下一次恢復（台北中午 12 點）是今天還是明天。
  String practiceDrawResetDayLabel(DateTime nextResetAt, DateTime now) {
    const taipei = Duration(hours: 8);
    final reset = nextResetAt.toUtc().add(taipei);
    final current = now.toUtc().add(taipei);
    final sameDay = reset.year == current.year &&
        reset.month == current.month &&
        reset.day == current.day;
    return sameDay ? '今天' : '明天';
  }
  ```

- `practice_collection_screen.dart`
  - `_currentFreeQuota` 多回傳已經解析好的 `resetAt`。
  - `_CollectionHeader` 額度列：付費方案而且 `remaining == 0` 時換字（§4.3）。第一刀用方案判斷：Starter 用「今天的翻牌用完了」那句；Essential 仍能 5 則加抽，用「剩 0 / 2・…恢復」那句。其他情況不變，免費帳號仍是「免費首抽 剩 N 次」。
  - 沿用既有取捨：不掛 Timer，字串在 build 時算；停在頁面上跨過中午或午夜不會自己換字（過了 `resetAt`，`_currentFreeQuota` 本來就會讓整列消失）。

### 4.3 文案（1b，逐字，Eric 可改字）

| 位置 | 現在 | 第一刀 |
|---|---|---|
| 付費頁比較表「陪練女孩翻牌」 | 免費首抽 1 次／每日 3 次／每日 5 次 | 免費首抽 1 次／每日 1 次／每日 2 次（自動） |
| Starter 方案卡 | 陪練每天翻 3 位、同一位能續聊 | 陪練每天中午翻 1 位、同一位能續聊 |
| Essential 方案卡 | 陪練每天翻 5 位、同一位能續聊 | 陪練每天中午翻 2 位、同一位能續聊 |
| 免費版翻牌撞牆的付費頁標題 | 想再練一位？／免費版只有一次翻牌；升級後每天翻 3 位，同一位能續聊 | 想再練一位？／免費版只有一次翻牌；升級後每天中午都有新的她，同一位能續聊 |
| Starter 翻牌用完的付費頁標題 | 今天的翻牌用完了／每天中午 12 點恢復；升級 Essential 每天翻 5 位 | 同一句，數字自動變 2 |
| 圖鑑額度列（Starter，用完） | 今日免費翻牌 剩 0 / 3 | 今天的翻牌用完了・下一位{今天｜明天}中午 12:00 |
| 圖鑑額度列（Essential，免費用完） | 今日免費翻牌 剩 0 / 5 | 今日免費翻牌 剩 0 / 2・{今天｜明天}中午 12:00 恢復 |

方案卡維持數字插值（`AppConstants`），測試繼續用常數比對。

1a 沒有新文案：409 會跳現有的扣額度確認窗。

不改：「每日登入解鎖新女孩」「每日翻牌有機會遇到她」、起步清單與 onboarding 的翻牌說明、機率說明、「今天的翻牌用完了，每天中午 12 點恢復；也可以升級。」。

### 4.4 測試

驗證指令照 `.agent/environment.json`（Git 與 Flutter 產物歸 WSL）。

**[1a] 伺服器（Deno）**
- `validate_test.ts`：`confirmPaidExtra` 只認 `true`，其他值（字串、1、false）都當沒帶，也不回 400。
- `draw_handler_test.ts`：
  - 可加抽方案、免費 0、沒帶同意：`p_allow_paid_extra` false；RPC 回 upgrade → 409 `practice_draw_confirm_required`，`extraCostMessages` 5，沒有扣費。
  - 帶同意：`p_allow_paid_extra` true，扣 5。
  - 免費翻成功：回應 `extraCostMessages` 仍是 5（看方案，不看這次有沒有同意）。
  - Free：維持 402，`extraCostMessages` 0。
  - 既有的加抽測試，請求補上 `confirmPaidExtra: true`。
  - `draw_status`：可加抽方案回 `extraCostMessages` 5，不可加抽回 0。

**[1a] App（Flutter）**
- API：
  - `confirmPaidExtra` 只在 true 時進 body。
  - 409 `practice_draw_confirm_required` → 新例外。
  - 額度查詢的 `extraCostMessages` 有帶、缺席、負數三種情況。
- Controller：
  - 額度查詢寫入 `drawExtraCost`；沒帶時不覆寫。
  - 收到 409 例外後的 state。
  - 同意旗標原樣傳到 API。
- 圖鑑 widget：
  - 未揭曉＋免費 0＋可加抽：先跳確認窗，確認前不送任何請求；確認後的請求帶同意。
  - 伺服器回 409 → 跳確認窗。
  - 未揭曉＋免費 0＋不可加抽 → 付費頁。
  - 從進行中的練習還原（已揭曉）＋免費 0＋可加抽 → 確認窗，不是付費頁。
  - 免費還有 → 照舊直接翻。

**[1b] 伺服器（Deno）**
- `draw_decision_test.ts`：額度 0／1／2；加抽 free false、starter **false**、essential true、未知 false；`PRACTICE_DRAW_EXTRA_COST` 仍是 5。
- `draw_handler_test.ts`：
  - 「Starter：p_free_allowance 一律傳 3」改成 1。
  - 「Starter 額外抽：cost 5」改成 Essential（allowance 2、cost 5、帶同意）。
  - 新增「Starter 免費用完」：`p_allow_paid_extra` false，RPC 回 upgrade → 402，`extraCostMessages` 0。
  - 其他寫死 Starter 3 的斷言跟著改。

**[1b] App（Flutter）**
- `test/widget/screens/paywall_screen_test.dart`：比較表「每日 1 次」「每日 2 次」；免費版標題新字；兩張方案卡新字。
- `test/widget/features/practice_chat/practice_collection_screen_test.dart`：
  - 以「Starter 3 次＋5 則加抽」為前提的案例改成 Essential（2 次＋5 則）；「今日免費翻牌 剩 2 / 3」類斷言改新數字。
  - 新增：Starter 用完 → 額度列「今天的翻牌用完了・下一位…」，再按 → 付費頁。
  - 新增：Essential 免費用完 → 「剩 0 / 2・…恢復」，再按 → 5 則確認窗。
- `quota_copy` 單元測試：`practiceDrawResetDayLabel` 邊界，台北 11:59 → 今天；12:00 之後 → 明天；23:59 → 明天；00:00 → 今天。
- 最後跑 `flutter analyze` 與全套。

### 4.5 驗收（Eric 實機）

**1a build**
1. 先照 §2.1 的重現方式操作：Starter 或 Essential 用完今天的免費翻牌，今天抽到的人都聊過並拆解完，關掉 App 重開，進圖鑑按翻牌。應該先跳「要扣額度翻牌嗎？」，裡面有這一次的機率。
2. 按取消不扣；按確認才扣 5 則。
3. 進行中的練習還沒拆解時，Essential 免費用完按翻牌，也是跳確認窗，不是付費頁。

**1b build**
1. Starter sandbox 帳號：
   1. 翻 1 次 → 額度列變「今天的翻牌用完了・下一位明天中午 12:00」（中午前測是「今天」）。
   2. 再按 → 付費頁，標題「今天的翻牌用完了 每天中午 12 點恢復；升級 Essential 每天翻 2 位」，沒有扣額度。
2. Essential：
   1. 翻 2 次 → 額度列「今日免費翻牌 剩 0 / 2・…恢復」。
   2. 再按 → 「要扣額度翻牌嗎？」（5 則，第一刀暫時）。
3. 免費新帳號：第一次進練習室有首抽，翻完再按 → 付費頁新標題。
4. 付費頁比較表與兩張方案卡的翻牌字。
5. 過了台北中午 12 點，Starter、Essential 次數恢復。

### 4.6 上線

- 建議 1a、1b 各一個 PR（一個 PR 一個目的），1a 先上。
- Git：照 `AGENTS.md` 的分支規則（owner lane 直接 main；協作者走分支加 PR）。
- 審查：每個 PR 都是 R2，一次獨立主審，由沒寫這段程式的模型家族做。
- 推 main 前照 `docs/shared-agent-rules.md`「Edge Function Delivery」比對 generic Edge 全套差異。
- 推送要 Eric 核准。推 main 會觸發 `Deploy Edge Function`（practice-chat）與 `Build & Distribute`，TestFlight 由 Eric 自己上。
- 不需要 migration。

---

## 5. 第二刀（R3，改資料庫）

前提：1a、1b 都已上線。

### 5.1 Migration

檔名：`supabase/migrations/<實作當天時間戳>_practice_draw_essential_extra.sql`，時間戳要晚於目前最新的 `20261016171939`。

內容要求：

1. **放寬扣費紀錄的價格**：`practice_profile_draw_events.cost_messages` 的 CHECK 從 `IN (0, 5)` 改成 `IN (0, 5, 20)`。
   - 5 保留給歷史資料與過渡期的舊伺服器。
   - 這個 CHECK 寫在建表時的欄位上，PG 預設名稱應為 `practice_profile_draw_events_cost_messages_check`。**實作前先用 `pg_constraint` 唯讀查證**，再寫 DROP／ADD。
   - 放寬是相容變更；表很小，直接 ADD 即可。
2. **claim RPC 換新版**：
   - 同一個 migration 內先 `DROP FUNCTION public.claim_practice_profile_draw(UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER, INTEGER, BOOLEAN, INTEGER, INTEGER, BOOLEAN)`，再 `CREATE FUNCTION`。參數最後多一個 `p_extra_limit INTEGER DEFAULT NULL`，NULL 代表不設上限。
   - 不能用 `CREATE OR REPLACE` 直接加參數：會留下新舊兩個版本，具名呼叫會撞。
   - 函式本體以 `20260808155210_claim_draw_exclude_sr_ticket.sql` 為底逐字沿用，只改下面幾處：
     1. 價格檢查：`p_extra_cost` 不在 `(5, 20)` 才 RAISE。
     2. 加抽上限：決定 `v_cost > 0` 之後、額度餘量檢查之前，若 `p_extra_limit IS NOT NULL`，數本窗 `cost_messages > 0` 的事件；數量 `>= p_extra_limit` 就 `RAISE EXCEPTION 'PRACTICE_DRAW_EXTRA_LIMIT_REACHED'`（不寫事件、不扣費）。這一步在訂閱列 `FOR UPDATE` 鎖內，同一人的併發請求天然排隊。
     3. 上限判定必須在兩次冪等回放（鎖前、鎖後）之後：已經成功的加抽重送時要回放，不能被上限擋下。
     4. 所有回傳路徑都多帶 `paid_extra_used`，等於本窗 `cost_messages > 0` 的事件數。回傳路徑包括鎖前回放、鎖後回放、unique_violation 回放和正常成功；正常成功時用寫入後的數字。
     5. 其他一字不動：4 處 free_used 計數（含排除券抽）、贈抽懶消耗、鎖順序（subscriptions → bonuses）、既有錯誤碼、測試帳號不扣費。
3. **權限**：DROP 會帶走授權。CREATE 之後照原樣對新的 12 參數簽名：
   - `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated`
   - `GRANT EXECUTE ... TO service_role`
4. 檔尾 `NOTIFY pgrst, 'reload schema';`。
5. 檔頭註解寫清楚：用途、本規格路徑、相容性、部署順序（先套本檔再推 Edge）、禁止 `supabase db push`。

**相容性**（套用後到新伺服器上線前）：

- 舊伺服器不傳 `p_extra_limit`，會解析到新函式，上限不生效。
- 舊伺服器傳 5 仍然合法，行為跟現在一樣。
- 只有新伺服器會傳 20。

不改 `get_practice_draw_status`：加抽已用數由 Edge 直接算（§5.2）。

### 5.2 伺服器（`supabase/functions/practice-chat/`）

- `draw_decision.ts`
  - 新增加抽規則表，取代 `PRACTICE_DRAW_EXTRA_COST`：

    ```ts
    /** 扣額度加抽（只有 Essential）；null＝不開放。 */
    export const PRACTICE_DRAW_EXTRA_POLICY = {
      free: null,
      starter: null,
      essential: { costMessages: 20, perWindow: 1 },
    } as const;

    export function drawExtraPolicyForTier(
      tier: string | null | undefined,
    ): { costMessages: number; perWindow: number } | null {
      return PRACTICE_DRAW_EXTRA_POLICY[normalizeTier(tier)];
    }
    ```

  - `paidExtraDrawAllowedForTier` 改成 `drawExtraPolicyForTier(tier) !== null`，或移除後讓呼叫點直接用規則表。
  - RPC 一定要收到合法價格：不能加抽的方案也傳 20。RPC 只驗值，`p_allow_paid_extra = false` 不會扣。
- `draw_handler.ts` `handleDrawProfile`
  - 讀抽卡紀錄的 select 加 `cost_messages`，算出 `paidUsedInWindow`：本窗 `cost_messages > 0` 的筆數，視窗用既有的 Date 比對。
  - `tierAllowsPaidExtra = policy !== null && !dedupFallbackUsed`（集滿不開放，D5）。要等 `dedupFallbackUsed` 算出來之後再決定。
  - `allowPaidExtra = tierAllowsPaidExtra && request.confirmPaidExtra === true`（D12，沿用 1a）。
  - RPC 參數：
    - `p_extra_cost: policy?.costMessages ?? 20`
    - `p_extra_limit: policy?.perWindow ?? null`
    - `p_allow_paid_extra: allowPaidExtra`
  - `DrawReceipt` 加 `paid_extra_used?: number`。
  - 成功回應的 `draw` 加兩個欄位：
    - `extraRemaining`：`tierAllowsPaidExtra ? max(0, perWindow − paid_extra_used) : 0`。
    - `extraCostMessages`：`tierAllowsPaidExtra ? costMessages : 0`。
  - `mapDrawRpcError` 的 `PRACTICE_DRAW_UPGRADE_REQUIRED`，依序判斷：
    1. 沒有加抽規則（Free、Starter）→ 現有 402。
    2. 圖鑑已集滿（`dedupFallbackUsed`）→「用完」回應。
    3. 沒帶同意：`paidUsedInWindow >= perWindow` →「用完」回應；否則 → 409 `practice_draw_confirm_required`，`extraCostMessages` 20，並帶 `extraRemaining`。
  - `PRACTICE_DRAW_EXTRA_LIMIT_REACHED` →「用完」回應。
  - 訊息額度不足的 429：`cost` 改用規則表的 20。
  - 「用完」回應（新，D11）：

    ```json
    {
      "error": "practice_draw_used_up",
      "message": "<drawQuotaExceededMessage(tier)>",
      "draw": {
        "freeAllowance": 2,
        "freeUsed": 2,
        "freeRemaining": 0,
        "extraCostMessages": 0,
        "extraRemaining": 0,
        "nextResetAt": "<下一次台北中午>"
      }
    }
    ```

    HTTP 429，不帶 `used`、`limit`、`reason` 等訊息額度欄位。
- `handleDrawStatus`：
  - `extraCostMessages`：有規則回 20，否則 0。
  - 新增 `extraRemaining`：有規則就是 `max(0, perWindow − 本窗 cost > 0 的事件數)`，否則 0。
  - 事件數用 service client 查 `practice_profile_draw_events`：條件 `user_id` 相等，取 `cost_messages, reset_window_start_at`，視窗用 Date 比對（同 `handleDrawProfile` 既有寫法）。
  - 查詢失敗回 500；App 既有的 fail-quiet 會讓額度列不顯示。
- SR 限定翻牌券路徑不動。

### 5.3 App

- `lib/features/practice_chat/data/services/practice_chat_api_service.dart`
  - `PracticeDrawReceipt` 加 `final int? extraRemaining;`（null 代表舊伺服器沒帶），`_parseDrawResult` 讀 `draw['extraRemaining']`。
  - `PracticeDrawQuotaStatus` 加選填 `int? extraRemaining`。缺欄位或負數當 null，不丟例外。
  - `PracticeDrawConfirmRequiredException` 多帶選填的 `extraRemaining`。
  - `drawProfile` 的 429：`data['error'] == 'practice_draw_used_up'` 時丟新的 `PracticeDrawUsedUpException(message, nextResetAt)`；其他 429 照舊丟 `PracticeQuotaExceededException`。
- `lib/features/practice_chat/data/providers/practice_chat_providers.dart`
  - `PracticeChatState` 加 `drawExtraRemaining`（`int?`）。
  - 一般翻牌成功、額度查詢、409 確認例外都有帶就寫 `drawExtraRemaining`；券抽照舊沿用之前的值。
  - 收到 `PracticeDrawUsedUpException` 時：
    - requestId 換新（明確拒絕）。
    - `drawQuotaExceeded: true`，`errorMessage` 用例外帶的 message。
    - `drawFreeRemaining: 0`、`drawExtraRemaining: 0`。
    - 例外有帶 `nextResetAt` 就更新 `drawNextResetAt`。
- `lib/features/practice_chat/presentation/screens/practice_collection_screen.dart`（改 1a 的共用 helper）
  - 「現在能付費加抽」需要三個條件同時成立：
    - `drawExtraCost > 0`
    - `drawExtraRemaining > 0`；null 時視為有，跟舊伺服器相容。
    - 圖鑑還沒集滿。
  - 免費 0 而且不能加抽時：
    - 還能升級（`canUpgradeQuota`：Free、Starter）→ 付費頁（現狀）。
    - Essential → `lockDrawQuotaExceeded(message: practiceDrawUsedUpMessage(tier))` 並出提示，**不開付費頁**（D10）。
  - 確認窗換字（§5.4），保留這一次的機率句（`_drawOddsSentence`）。集滿時不會出現付費確認，只剩免費抽重複的既有確認窗。
  - 額度列（`_CollectionHeader`，付費方案、免費 0）改用 `drawExtraRemaining` 判斷，不再看方案：
    - 能加抽：「今日免費翻牌 剩 0 / 2・還能用 20 則多翻 1 位」。
    - 不能加抽：「今天的翻牌用完了・下一位{今天｜明天}中午 12:00」。
- `lib/features/subscription/presentation/screens/paywall_screen.dart`：比較表 Essential 欄、表下說明、Essential 方案卡換字（§5.4）。
- `lib/features/subscription/presentation/paywall_entry.dart`：Starter 翻牌用完的標題補「還能多翻 1 位」（§5.4）。
- `lib/core/constants/app_constants.dart`：加 `essentialExtraDrawCost = 20`、`essentialDailyExtraDrawLimit = 1`。這兩個鏡像伺服器 `PRACTICE_DRAW_EXTRA_POLICY`、只給文案用；實際扣多少以伺服器回應為準。

### 5.4 文案（逐字，Eric 可改字）

| 位置 | 第一刀 | 第二刀 |
|---|---|---|
| 付費頁比較表 Essential 欄 | 每日 2 次 | 每日 2 次＋加翻 1 次 |
| 比較表下方說明（接在現有句子後） | — | Essential 免費翻牌用完後，每天可再用 20 則多翻 1 位。 |
| Essential 方案卡 | 陪練每天中午翻 2 位、同一位能續聊 | 陪練每天中午翻 2 位＋加翻 1 位、同一位能續聊 |
| Starter 翻牌用完的付費頁標題 | 今天的翻牌用完了／每天中午 12 點恢復；升級 Essential 每天翻 2 位 | 今天的翻牌用完了／每天中午 12 點恢復；升級 Essential 每天翻 2 位，還能多翻 1 位 |
| 加抽確認窗標題 | 要扣額度翻牌嗎？ | 要用 20 則多翻一位嗎？ |
| 加抽確認窗內文 | 今日 2 次免費換人已用完，再按一次會扣 5 則額度。 | 今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。（後接這一次的機率） |
| 圖鑑額度列（Essential，免費 0，還能加抽） | 今日免費翻牌 剩 0 / 2・{今天｜明天}中午 12:00 恢復 | 今日免費翻牌 剩 0 / 2・還能用 20 則多翻 1 位 |
| 圖鑑額度列（不能再翻） | Starter：今天的翻牌用完了・下一位… | 所有付費方案：今天的翻牌用完了・下一位{今天｜明天}中午 12:00 |
| Essential 用完提示 | — | 今天的翻牌用完了，每天中午 12 點恢復。（現成的 `practiceDrawUsedUpMessage`，伺服器 `drawQuotaExceededMessage` 同一句） |

確認窗與額度列裡的 20、2、1 都從伺服器回應或 `AppConstants` 帶入，不寫死。

### 5.5 測試

**伺服器（Deno）**
- `draw_decision_test.ts`：加抽規則 free、starter、未知 → null；essential → 20／1。
- `draw_handler_test.ts`：
  1. Essential 免費翻：RPC 收到 `p_extra_cost` 20、`p_extra_limit` 1；回應 `extraCostMessages` 20、`extraRemaining` 1。
  2. Essential 加抽（帶同意）：收據 cost 20、`paid_extra_used` 1 → `costMessages` 20、`extraRemaining` 0、usage 同步。
  3. Essential 沒帶同意、本窗還沒加抽 → 409 `practice_draw_confirm_required`（`extraCostMessages` 20、`extraRemaining` 1）。
  4. Essential 沒帶同意、本窗已加抽 → 429 `practice_draw_used_up`（不是 409）。
  5. RPC `PRACTICE_DRAW_EXTRA_LIMIT_REACHED` → 429 `practice_draw_used_up`、Essential 那句、沒有訊息額度欄位。
  6. Essential 圖鑑集滿（已抽涵蓋全池）→ `p_allow_paid_extra` false；RPC upgrade → 429 `practice_draw_used_up`。
  7. Starter：`p_allow_paid_extra` false、`p_extra_cost` 20、`p_extra_limit` null；upgrade → 402（現狀）。
  8. Essential 訊息額度不足 → 429 額度 payload 的 `cost` 是 20。
  9. `draw_status`：Essential 本窗加抽 0 筆、1 筆 → `extraRemaining` 1、0；Starter、Free → 0、0；事件查詢失敗 → 500。
- `migration_source_test.ts` 鎖新 migration：
  - CHECK `(0, 5, 20)`。
  - DROP 舊的 11 參數簽名；新簽名含 `p_extra_limit INTEGER DEFAULT NULL`。
  - 價格檢查允許 5 與 20；有上限 RAISE 字樣，而且出現在兩次回放之後、額度檢查之前。
  - 4 處 free_used 計數仍在、仍排除券抽；`paid_extra_used` 出現在 4 個回傳路徑。
  - REVOKE／GRANT 只給 service_role；有 NOTIFY。
- `draw_status_migration_test.ts`：claim 檔改讀新 migration，讓「status 與 claim 謂詞同語意」的守門指著現行版本。

**PG 併發 smoke**（scratch PG16、真交易，比照 `docs/plans/2026-08-09-sr-ticket-pg-smoke.sh`）
1. Essential 窗內：前 2 抽扣 0；第 3 抽（`p_extra_limit` 1、cost 20）扣 20；第 4 抽 `PRACTICE_DRAW_EXTRA_LIMIT_REACHED`，沒有事件、沒有扣費。
2. 併發：兩個不同 requestId 同時送第 3 抽 → 恰好一筆 20 則事件，另一個收到上限錯誤，只扣 20。
3. 冪等：上限已滿後，用成功那筆的 requestId 重送 → 回放（不是上限錯誤），不重扣。
4. 舊呼叫相容：不傳 `p_extra_limit`、cost 5 → 跟現在一樣沒有上限。
5. 換窗：下一個中午之後，免費與加抽都恢復。
6. 額度不夠：當日剩不到 20 則 → `PRACTICE_DRAW_QUOTA_EXCEEDED_DAILY`，沒有事件。
7. `p_allow_paid_extra` false、免費用完 → `PRACTICE_DRAW_UPGRADE_REQUIRED`。

**App（Flutter）**
- `test/unit/features/practice_chat/data/services/practice_chat_api_service_test.dart`：
  - 收據的 `extraRemaining` 有帶、缺席兩種情況。
  - 額度查詢的 `extraRemaining` 有帶、缺席、負數三種情況。
  - 429 `practice_draw_used_up` → 新例外；其他 429 → 額度例外。
- `test/unit/features/practice_chat/data/providers/practice_chat_controller_test.dart`：成功、額度查詢、確認例外、用完例外四種狀態變化，以及「舊伺服器沒帶欄位不覆寫」。
- `test/widget/features/practice_chat/practice_collection_screen_test.dart`：
  - Essential 能加抽 → 確認窗新字＋機率 → 帶同意送出、扣 20。
  - Essential 加抽已用 → 提示，不開付費頁。
  - Essential 集滿、免費 0 → 不出付費確認。
  - Starter 用完 → 付費頁。
  - 額度列兩種新字。
- `test/widget/screens/paywall_screen_test.dart`：比較表、說明、Essential 方案卡、Starter 標題。

### 5.6 驗收（Eric 實機，第二刀 build）

1. Essential sandbox：
   1. 翻 2 次後，額度列是「今日免費翻牌 剩 0 / 2・還能用 20 則多翻 1 位」。
   2. 按下翻牌 → 確認窗「要用 20 則多翻一位嗎？」，裡面有機率。
   3. 確認 → 揭曉，首頁額度少 20。
   4. 額度列變「今天的翻牌用完了・下一位明天中午 12:00」。
   5. 再按 → 提示「今天的翻牌用完了，每天中午 12 點恢復。」，**不開付費頁、不扣額度**。
2. 照 §2.1 的重現方式（拆解完、重開 App）再試一次 Essential 加抽：一定先跳確認窗。
3. Starter：翻 1 次後再按 → 付費頁標題有「還能多翻 1 位」。
4. 付費頁比較表 Essential 欄、表下說明、Essential 方案卡。
5. 過了台北中午 12 點：Essential 免費 2 次與加抽 1 次都恢復。

### 5.7 上線順序

1. 分支完成；Deno、Flutter 與 PG smoke 全綠。
2. R3 審查（`docs/shared-agent-rules.md`「High-Risk Review」）：
   - 一次獨立主審，由沒寫程式的模型家族做。
   - 另外一個 session 做對抗式預審。
3. Eric 針對這支 migration 檔授權套用到正式資料庫：
   - 用 Supabase MCP `apply_migration`；或先確認它是唯一 pending，再用 `supabase migration up --linked`。
   - **禁止 `supabase db push`**。
4. 套完驗證：
   - CHECK 定義是 `(0, 5, 20)`。
   - `claim_practice_profile_draw` 只剩一個簽名，權限只給 service_role。
   - 遠端帳本版本等於檔名。
   - `docs/migrations-ledger.md` 補一行。
5. 比對 Edge 全套差異後，經 Eric 核准推 main：
   - `Deploy Edge Function` 部署 practice-chat。
   - `Build & Distribute` 產新 build。
   - Eric 上 TestFlight 驗收。

Migration 一定要先於 Edge 上線：新伺服器會傳 20 和 `p_extra_limit`，舊函式會拒絕。

---

## 6. 舊版 App 相容

- **1a 伺服器＋更舊的 App**：
  - 舊 App 不會帶同意旗標。付費方案免費用完後的加抽，伺服器回 409，舊 App 顯示「翻牌失敗了，再試一次。」，不扣費。
  - 要更新到 1a 之後的 build 才能加抽。
  - 這正好擋住舊 App「不問就扣」的路徑；內測可以接受。
- **1b 伺服器＋舊 App**：
  - Starter 用完一樣會被送到付費頁，但舊 App 的標題寫「升級 Essential 每天翻 5 位」，比較表寫 3／5（舊常數）。
  - 部署當下，如果 Starter 手上有部署前存的草稿（加抽價 5），會先跳「扣 5 則」確認窗；送出後伺服器回 402、轉付費頁，不會扣費。
  - 內測可以接受；**送審一定要用新 build**。
- **第二刀伺服器＋第一刀 App**：
  - 確認窗的價格讀伺服器回應（翻牌回應、額度查詢、409），會正確顯示 20 則。
  - 第一刀 App 不知道每天限 1 次：加抽用完後再按，仍可能跳確認窗；送出後收到 429 `practice_draw_used_up`，第一刀 App 當成額度不足，顯示伺服器那句「今天的翻牌用完了，每天中午 12 點恢復。」，不扣費。
- 第二刀 App 跟伺服器在同一次推 main，Edge 會比 iOS build 先部署，不會出現新 App 對舊伺服器的情況。解析仍一律容許欄位缺席。

---

## 7. 回退

- **1a**：還原就回到「只靠 App 確認窗」，§2.1 缺口會重新出現。不建議單獨回退；有問題優先往前修。
- **1b**：還原常數與文案的 commit 即可，資料不受影響。
- **第二刀**：
  - Edge 與 App 回退到第一刀版本即可恢復舊行為，因為舊伺服器不傳上限、傳 5 仍合法。
  - **Migration 不回退**：已經有 20 則的扣費紀錄，把 CHECK 改回 `(0, 5)` 會失敗。新函式對舊呼叫完全相容，留著無害。

---

## 8. 要一起更新的文件

- `docs/bug-log.md`：1a 落地時記一筆（症狀／Root Cause／修復／預防／相關檔案）。
  - 症狀：未揭曉狀態按翻牌不問就扣加抽費用，App 重開後 Essential 被錯送付費頁。
  - Root Cause：伺服器加抽不需要同意。
- `docs/decisions.md`：
  - 1b 落地時新增一條 ADR（目前最新是 #58），記錄次數、Starter 取消加抽、文案與 D12 同意規則。
  - 第二刀落地時在同一條 ADR 補記 Essential 20 則加抽。
  - ADR #35 背景裡的「starter 每日 3／essential 每日 5 保留」「付費加抽（5 則/次）不動」加註「由新 ADR 取代」。
- `docs/migrations-ledger.md`：第二刀 migration 上 production 後補一行。

---

## 9. 上線後看什麼

- 付費用戶每天實際翻幾次、多少人天天回來翻。
- Essential 加抽一週用幾次：
  - 幾乎沒人用 → 考慮降到 10 則（要再一支 migration，CHECK 與 RPC 都要允許 10）。
  - 很多人天天用 → 上限已經守住稀有感，不用動。
- 翻牌撞牆後打開付費頁（`paywall_opened`，entry 是 `practice_draw`）的次數，以及購買完成（`paywall_purchase_completed`，entry 是 `practice_draw`）的次數。

唯讀查詢（近 30 天，每個方案每天的免費翻牌、加抽次數與人數）：

```sql
select tier_at_draw,
       (reset_window_start_at at time zone 'Asia/Taipei')::date as window_day,
       count(*) filter (where cost_messages = 0 and bonus_source is null) as free_draws,
       count(*) filter (where cost_messages > 0) as paid_draws,
       count(*) filter (where cost_messages = 20) as essential_extra_draws,
       count(distinct user_id) as users
from public.practice_profile_draw_events
where reset_window_start_at >= now() - interval '30 days'
group by 1, 2
order by 2 desc, 1;
```

---

## 10. 這次不做

- 機率與補位規則不改。
  - 目前收藏到後半段 SR 會變多：N 抽完後，N 的 60% 先補給 SR，第 61–90 抽每 10 抽裡 SR 佔 36%–59%。
  - 新額度下，Starter 約兩個月、Essential 約一個月後才會碰到。
  - 要改的話另開規格，同時改伺服器 `practice_persona.ts` 與 App `practice_draw_odds.dart` 的機率說明。
- 不加保底、不做累積、不改重置時間。
- 不改 Free（含首抽發放時機）。
- 不動 SR 限定翻牌券與起步清單贈抽。
- 不新增埋點事件：翻牌紀錄表與既有付費頁事件已經夠用。
- 不改 `get_practice_draw_status`。
