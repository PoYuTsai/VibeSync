# VibeSync 定價方案 (最終版)

> **原始決定日期**：2026-02-26
> **最新修訂**：2026-07-17（ADR #24–#27 Build 333 產品基線；Build 332 誤由舊 main 建置）
> **目標用戶**：個人用戶
> **計費模式**：訊息制
>
> 詳見 `docs/decisions.md#ADR-10` 與 `#ADR-11`

---

## 訊息計算邏輯（ADR #19 r3，2026-06-11 起）

> 逐則計費（換行分割、每 200 字 1 則）已退役。現制 = **全對話字數合併計費**：
> 手動輸入文字 + 截圖 OCR 文字統一走同一條公式；繼續分析只算**新增字數差**。
> 完整規格與 Codex 把關紀錄見 `docs/decisions.md` ADR #19。

### 計費表（整數閉區間，作用對象 = 本次計費字數）

| 本次計費字數 | 扣費 | 備註 |
|------|------|------|
| 1~40 字 | 1 則 | 每按一次分析最少扣 1 則 |
| 41~400 字 | `ceil(字數/40)` = 2~10 則 | |
| 401~2000 字 | 一律 10 則 | 緩衝帶（soft cap） |
| 2001~4000 字 | **固定 20 則，需用戶確認後才扣** | 確認框顯示精確扣費 |
| 4001+ 字 | 拒絕分析「內容過長，請分批分析」 | **不扣費** |

- **計費字數** = sanitized + trim 後的訊息內容，UTF-16 code units（JS/Dart `String.length` 一致），引用預覽（quotedReplyPreview）不計費。
- **增量計費**：繼續分析只扣「新增字數」的對應則數；soft cap 每次分析各自算，不跨次累計。
- **>2000 字確認**：client 預警 + server 守門兩層；確認綁定 payload hash + idempotency（重送/雙送絕不重扣 20）。拆兩批（各 ≤2000）= 10+10 = 20，一次過也是 20，怎麼選都不吃虧。
- **舊版 App**（未送 `billingProtocolVersion: 3`）：>2000 字往便宜方向收 10 則（user-safe），4001+ 同樣拒絕。

### Essential「我幫你修」例外（ADR #22）

- 草稿潤飾每次**成功產生可用修句固定扣 1 則**，不按帶入的聊天脈絡字數增加。
- AI、格式、扣費前網路失敗或確定未提交的扣費確認失敗不扣；扣費回應中斷時以同一 UUID 安全重試，不會重複扣費。測試帳號維持免扣。
- 同一請求因網路重送時不重複扣費，並回傳第一次成功結果。
- 同一請求的免費重播期限為 7 天；逾期視為新請求。`pg_cron` 每小時清除逾期 live-table 列（最晚約 7 天 + 1 小時）；備份／PITR 副本依 Supabase 供應商週期處理。
- 重播 ledger 欄位只存 AI 產生的潤飾句與理由，不另存原始草稿、完整對話輸入、usage 或 telemetry；生成文字仍可能反映草稿、姓名與對話內容。App 以當次 hash 綁定的草稿重建畫面。
- 既有輸入安全上限仍適用；超過 4000 計費字元或其他 payload hard cap 仍拒絕且不扣。
- 此例外只適用 Essential 草稿潤飾，不改一般分析、圖片分析、Opener 或 Coach 的計費。

### 邊界情況處理

| 情況 | 處理 |
|------|------|
| 空白輸入 | 提示「請輸入對話內容」，不扣額度 |
| 只有空格/換行 | 同上 |
| 超過 4000 字 | 拒絕「內容過長，請分批分析」，**不扣費**（server 守門 + client 預警） |
| 含 emoji | 正常計算，1 emoji ≈ 2 字（UTF-16） |
| 含圖片/貼圖描述 | 用戶需手動描述，按文字計算 |
| 純圖片（食物照/貼圖） | OCR 分類即擋下（`importPolicy: reject`），不進計費 |

### 各層保證分析次數（以正常 ≤2000 字分析計）

> ⚠️ pricing 文案與 App Review 說法**不得**引用以下數字而不帶「≤2000 字」前提。

| 方案 | 月額度 | 保證次數（≤2000 字） | 若全為 >2000 確認分析 |
|------|------|------|------|
| Free | 30 則 | 至少 3 次/月 | 0 次（日上限 15 < 20，自然引導分批或升級） |
| Starter | 300 則 | 至少 30 次 | 15 次 |
| Essential | 800 則 | 至少 80 次 | 40 次 |

---

## 訂閱方案

### 方案設計（2026-04-22 起，共 4 個付費產品）

| 方案 | 月繳 | 季繳 Product ID | 訊息/月 | 每日上限 | 定位 |
|------|------|-----------------|---------|----------|------|
| **Free** | NT$0 | — | 30 則 | 15 則 | 體驗試用（10/18 曾放寬到 50／20，10/19 照 Bruce 改回） |
| **Starter** | NT$590 | `starter_quarterly` | 300 則 | 50 則 | 輕度用戶（升級 Sonnet）|
| **Essential** | NT$1,290 | `essential_quarterly` | 800 則 | 120 則 | 主力方案 |

> 產品 ID（iOS）：`starter_monthly` / `starter_quarterly` / `essential_monthly` / `essential_quarterly`
> 季繳價以 App Store 為準。

### 功能對照

| 功能 | Free | Starter | Essential |
|------|------|---------|-----------|
| 訊息額度/月 | 30 | 300 | 800 |
| 每日上限 | 15 | 50 | 120 |
| 熱度分析 | ✓ | ✓ | ✓ |
| 延展/調情回覆 | ✓ | ✓ | ✓ |
| 共鳴/幽默/冷讀回覆 | ✗ | ✓ | ✓ |
| 開場白（opener）風格 | 延展／幽默／調情 3 型³ | 5 型全開 | 5 型全開 |
| 新話題（破冰腦力，扣 3 則）| 只看最推薦 1 題（另 4 題升級解鎖）；由 ADR #52 取代（提案中）：5 題全開 | 5 題全開 | 5 題全開 |
| 草稿潤飾器 | ✗ | ✗ | ✓ |
| Needy 警示 | ✗ | ✓ | ✓ |
| 5 維雷達圖 | ✗ | ✓ | ✓ |
| 我的報告 Tab | ✗ | ✓ | ✓ |
| 練習室翻牌（每日免費，台北中午 12 點恢復）| 0 次（每帳號送一次免費首抽，第一次進練習室就發）| 1 次 | 2 次 |
| 翻牌用完加購（要使用者按確認）| ✗（導升級）| ✗（導升級）| 每天 1 次、扣 20 則（圖鑑集滿不開放） |
| 練習室續玩同一位角色 | ✗（僅第 1 輪）| ✓ | ✓ |
| 學習專區（每日上限）| 3 篇/日 | ∞ | ∞ |
| 對話歷史 | 3 個 | 15 個 | 50 個 |
| AI 模型 | 客戶可見 Claude 主路徑 Sonnet 5¹；Practice DeepSeek-first² | 客戶可見 Claude 主路徑 Sonnet 5¹；Practice DeepSeek-first² | 客戶可見 Claude 主路徑 Sonnet 5¹；Practice DeepSeek-first² |
| 有圖片時 | Sonnet 5（強制）| Sonnet 5 | Sonnet 5 |

> ¹ 2026-07-18 起，Free／付費 Analyze、Opener、Coach／Follow-up、Keyboard 與圖片請求的 Claude production primary 都是 Sonnet 5。`analyze-chat` 只有在 timeout、429 或 5xx 等上游中斷時保留 Sonnet 4.6 → Haiku 降級鏈；截斷、拒答與 context-window stop 不會切舊模型。月／日額度、per-user 限流仍是成本上限。Sonnet 5 launch price 到 2026-08-31，到期前必須重審。
> ² Practice 不在這次主模型統一範圍：第一供應商維持 DeepSeek，Claude 只保留既有依 tier 決定的 failover／reviewer（付費 Sonnet 5、Free Haiku）。
>
> ³ 2026-07-24 起 Opener contract v2：新 App（request 帶 `openerContractVersion: 2`）Free 恰好解鎖 `extend`／`humor`／`tease` 三型，鎖 `resonate`／`coldRead`；舊 App（缺版本欄位）維持 legacy `extend` 單卡投影。模型仍固定產五種，差異只在 server 權益投影（ADR #31）。
> 2026-07-17 起 Free `analyze-chat` 固定回傳 `extend`＋`tease` 兩種（analyze 權益與 Opener 各自獨立）。
> 新話題（`mode: new_topic`）成功一律扣 3 則；所有 tier 模型都生成五題，Free 由 server 投影只回最推薦一題（另外四題文字不出 server）。由 ADR #52 取代（提案中）：所有方案都回完整五題，Free 以 `starter` 投影落帳。限流 scope `new_topic`＝3/分、30/日，與 opener 分開計數。Free 只要月／日額度都剩 ≥3 就可用，不因 tier 先擋。
> 上表其餘 gating 對照實碼：草稿潤飾
> client＋server 雙閘 Essential、翻牌 0/1/2＋只有 Essential 能加購、每天 1 次 20 則（`practice-chat/draw_decision.ts` 的 `PRACTICE_DRAW_EXTRA_POLICY`，ADR #60；免費首抽見 ADR #35 決定 7）、
> Free 續玩閘（`practice-chat/quota_decision.ts`）。

### App Store 產品結構（2026-04-22）

| Product ID | Tier | 週期 | 目標價 |
|------------|------|------|--------|
| `starter_monthly` | Starter | 月繳 | NT$590 |
| `starter_quarterly` | Starter | 季繳 | 以 App Store 為準 |
| `essential_monthly` | Essential | 月繳 | NT$1,290 |
| `essential_quarterly` | Essential | 季繳 | 以 App Store 為準 |

### 月繳 / 季繳切換規則

同方案更改月繳 / 季繳會由 App Store 確認，實際生效時間與費用以 Apple 畫面為準。
Paywall 預設選取照目前方案（Onboarding 第 9 步，Eric 2026-10-27 決定）：免費用戶看購買版、先選 `starter_monthly`；Starter、Essential 用戶看管理版、先選 `essential_monthly`；「推薦」徽章一律標在 Essential（購買版月繳、季繳都標 Essential 那張；管理版標 `essential_monthly`），跟預設選取分開。該方案尚未回傳時，會 fallback 到第一個 available package，避免首屏卡在「正在同步方案資訊」。
同 tier 的月繳 / 季繳在 app 內視為不同產品，不應互相被誤判成同一個目前方案。

---

## 加購訊息包（規劃中，尚未上線）

| 訊息包 | 規劃價格 | 每則成本 |
|--------|------|----------|
| 50 則 | NT$39 | NT$0.78 |
| 150 則 | NT$99 | NT$0.66 |
| 300 則 | NT$179 | NT$0.60 |

> 目前 App 內 Booster sheet 仍是 read-only preview，尚未串接 RevenueCat one-time purchase。
> 這段先保留作為規劃參考，不作為目前對外銷售中的 source of truth。

---

## 成本與毛利（2026-04-22 更新）

| 方案 | 月費 | 最大成本（全用滿） | 毛利率 |
|------|------|--------------------|--------|
| Free | NT$0 | ~NT$4–13（沿用舊 token 假設；Sonnet 5 launch price 約 2.5× Haiku） | — |
| Starter | NT$590 | ~NT$100 (300 × Sonnet) | ~83% |
| Essential | NT$1,290 | ~NT$270 (800 × Sonnet) | ~79% |

> 2026-07-16 起，Free 分析對話使用 Sonnet 5；表內 Free 成本只是沿用舊 token 分佈的粗估，營運決策以 `ai_logs` 為準。
> 2026-07-17 起，Starter／Essential 的主要 Claude 路徑使用 Sonnet 5；launch price 低於既有 Sonnet 4.6，但到 2026-08-31 前仍須依真實 `ai_logs` 重估毛利。
> 有圖片時所有層強制 Sonnet 5（Vision API 需求）。
> Prompt Caching 啟用可降 ~60% cost（`cache_control: { type: "ephemeral" }`）。

### 損益平衡（估算）

| 月成本 | 需 Starter | 需 Essential |
|--------|-----------|--------------|
| NT$5,000 | 10 人 | 5 人 |
| NT$20,000 | 41 人 | 20 人 |

---

## UI 顯示規則

### 分析前預覽（ADR #19 r3：靜態區間，不報精確值）

```
┌─────────────────────────────────────────┐
│  依對話複雜度使用 1–10 則               │
│                                         │
│  剩餘額度：288 / 300 則                 │
│  ████████████████████████░░░            │
│                                         │
│  [取消]              [確認分析]         │
└─────────────────────────────────────────┘
```

- 分析前不算精確值；分析後顯示 server 回傳的**實際消耗則數**。
- 「絕不驚訝」由區間上限 = soft cap 10 保證；唯一例外 >2000 字必先跳確認框（顯示精確「本次將扣 20 則」）才可超 10。
- **>2000 確認順序**：先檢查額度/每日上限（不足走額度不足 UI，**不出確認框**）→ 足夠才跳確認。

> **繼續對話**：只收**增量**計費（字數差），不重複計算舊對話（2026-04；ADR #19 改字數制）
> **開場救星**：**一律 3 則**（不論幾張截圖；上限仍 3 張）— 2026-05-16 改，前版「基本 3 + 每張 +2」已停用，rationale 見 `docs/decisions.md` ADR #18

### 額度不足

```
┌─────────────────────────────────────────┐
│  訊息額度不足                           │
│                                         │
│  本次需要：25 則                        │
│  剩餘額度：18 則                        │
│                                         │
│  [管理方案]         [升級方案]          │
└─────────────────────────────────────────┘
```

### 每日上限

```
┌─────────────────────────────────────────┐
│  今日分析額度已用完                     │
│                                         │
│  今日已用：50 / 50 則                   │
│  明天重置：還有 6 小時 23 分            │
│                                         │
│  💡 升級 Essential 每日可用 120 則      │
│                                         │
│  [升級方案]              [知道了]       │
└─────────────────────────────────────────┘
```
