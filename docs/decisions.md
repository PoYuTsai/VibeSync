# VibeSync Architecture Decision Records

> 歷史決策記錄。新決策遇到時在這裡新增，**不寫進 CLAUDE.md**。
>
> 已被新決策取代的舊決策保留原文，並在頂部標示 **🔁 SUPERSEDED**。

---

## ADR #30 — [2026-08-18] 產品定位：搶「AI 戀愛教練」心智第一，差異化「帶你從曖昧走到約出來」
**Status**: Active

**Decision**: 品類詞全產品統一「AI 戀愛教練」（不用「約會教練」）；核心差異化為「別人解決這一句怎麼回，只有我們負責這一段怎麼走完」；「記憶」只作信任狀不作口號，對外寫成「它認得你聊的每一個她」；打法為側翼戰（打回覆鍵盤類的不可逆弱勢），不拚價格、不蹭 AI 伴侶聲量。完整論述、文案系統與 App Store 待辦見 `docs/positioning.md`（方法論參考顧軍輝定位講堂筆記，路徑記於該檔）。

**Owner**: Eric（2026-08-18 拍板）。

---

## ADR #18 - [2026-06-07] Analyze quick/full compatibility retention
**Status**: Active

**Decision**: Do not remove backend `responseMode: quick/full`, `analysis_runs`, `quickResult`, or related rollback-compatible code yet. The official user-visible analyze path is full streaming analyze; quick/full remains hidden compatibility and rollback surface only.

**Removal criteria**: Revisit only after Eric approves a build cutoff, all active builds use streaming analyze, logs show no recent quick/full requests, streaming analyze is stable, and a high-risk cleanup PR includes focused Edge/quota/auth/schema review.

**Owner**: Eric.

---

## Index

| # | 決策 | 狀態 |
|---|------|------|
| 1 | 對話資料不上雲 | ✅ Active |
| 2 | 混合 AI 模型策略（70% Haiku + 30% Sonnet） | 🔁 SUPERSEDED by #11 |
| 3 | 訊息制訂閱 — 3 方案 | 🔁 SUPERSEDED by #10 |
| 4 | 五種回覆類型 + MK 框架 | ✅ Active |
| 5 | 對話記憶 — 15 輪完整 + 自動摘要 | ✅ Active |
| 6 | GAME 框架整合（v1.1） | 🔁 SUPERSEDED by rename（改為「對話進度」） |
| 7 | 實作計畫 v2.0 — 訊息制 + 5 回覆 | 🔁 部分過時（訂閱方案已換） |
| 8 | Admin Dashboard + 沙盒雙軌（v1.3） | ⏸️ 暫停 |
| 9 | System Prompt 優化 + 個人化 + 反饋機制 | ✅ Active |
| 10 | 訂閱方案更新（2026-04-22）— NT$590/NT$1,290 + 4 產品 | ✅ Active |
| 11 | AI 模型策略更新（2026-04-22）— Starter 升 Sonnet | ✅ Active |
| 12 | UI 重構 — 溫暖粉紫漸層毛玻璃 | ✅ Active |
| 13 | 截圖上傳 — Claude Vision | ✅ Active |
| 14 | 開場救星 feature（2026-04） | ✅ Active |
| 15 | Partner Entity Refactor（2026-04-25） — A1 schema-only ship + A2 UI/AI deferred | ✅ Active（v2 Shipped 2026-04-28，含 D-P4-1~5） |
| 16 | Spec 4 Phase 1 — Coach Action Card 取代 ScoreActionHint（2026-05-01） | ✅ Active（Shipped + cleanup complete 2026-05-02 HEAD `0d7ff06`） |
| 17 | Coach Action Hint v2 — analyze-chat 回傳可接球點（2026-05-08） | ✅ Active |

---

## ADR #1 — [2026-02-26] 對話資料不上雲
**狀態**: ✅ Active

**決定**: 對話歷史只存本地，伺服器不保留

**窄例外（2026-07-16，ADR #22）**: Essential「我幫你修」為避免回應中斷後重複扣額度，伺服器提供 7 天的 AI 生成潤飾句／理由重播，並由每小時排程清除逾期 live-table 列（最晚約 7 天 + 1 小時）；備份／PITR 副本依 Supabase 供應商週期處理。ledger 不另存原始草稿或完整對話輸入，但生成文字仍可能重述或反映草稿、姓名與對話內容；這是對「伺服器不保留對話歷史」的限時、結果型窄例外，不得擴張成對話歷史庫。

**原因**:
1. 隱私風險最小化
2. GDPR 合規簡化
3. App Store 審核友善
4. 用戶信任度提升

---

## ADR #2 — [2026-02-26] 混合 AI 模型策略（70/30）
**狀態**: 🔁 SUPERSEDED by ADR #11（2026-04-22 Starter 升 Sonnet）

**原決定**: 70% Haiku + 30% Sonnet 混合

**原因**:
1. 成本降低 60-70%
2. 簡單情境不需要大模型
3. 複雜情境保持品質

**為何取代**: 2026-04-22 定價調升後，Starter 升級使用 Sonnet，成本結構改變。見 ADR #11。

---

## ADR #3 — [2026-02-26] 訊息制訂閱模型（3 方案）
**狀態**: 🔁 SUPERSEDED by ADR #10

**原決定**: Free / Starter NT$149 / Essential $29 USD，訊息制

**為何取代**: 2026-04-22 重訂價，見 ADR #10。

---

## ADR #4 — [2026-02-26] 五種回覆類型 + MK 框架
**狀態**: ✅ Active

**決定**: 從 3 種擴充到 5 種回覆風格
- 🔄 延展（細緻化深挖）
- 💬 共鳴（情感連結）
- 😏 調情（推拉反差）
- 🎭 幽默（曲解/誇大）
- 🔮 冷讀（假設代替問句）

**新增功能**:
- 話題深度階梯（Event → Personal → Intimate）
- 對話健檢（Essential 專屬）
- 70/30 法則（聆聽 vs 說話）
- 面試式提問警告

---

## ADR #5 — [2026-02-26] 對話記憶設計
**狀態**: ✅ Active

**決定**: 一人一對話，永久持續，背景自動摘要

**策略**:
- 最近 15 輪：完整保留
- 更早輪次：自動摘要
- 用戶無感：對話一直連貫

**選擇追蹤**: AI 從對方回覆反推，90% 自動推測，10% 輕量確認

---

## ADR #6 — [2026-02-27] 設計規格 v1.1 — GAME 框架整合
**狀態**: 🔁 SUPERSEDED（GAME 字樣已移除，改為「對話進度」）

**原決定**: 整合完整 GAME 框架到 AI 分析引擎（打開 → 前提 → 評估 → 敘事 → 收尾）

**原核心變更**:
- GAME 五階段 + 隱性 DHV + 框架控制 + 廢測處理 + 淺溝通解讀
- AI 輸出：GAME 階段 + 心理分析 + 5 回覆 + 最終建議 + 理由
- Session 設計：情境收集（認識場景/多久/目標）
- UI 風格：高端極簡
- 冰點策略：可建議已讀不回 + 放棄
- 真人一致性提醒：見面才自然

**為何改名**: commit `0286ae6`（2026-04-xx）移除 GAME 字樣，改為「對話進度」五階段（破冰/升溫/深入/連結/邀約）。內核邏輯保留，僅命名調整。

---

## ADR #7 — [2026-02-26] 實作計畫 v2.0 更新
**狀態**: 🔁 部分過時（訂閱部分已被 ADR #10 取代）

**原決定**: 實作計畫與設計規格書同步
1. 訂閱系統改訊息制（30/300/1000）
2. 每日上限（15/50/150）+ 訊息計算
3. 回覆類型：3 → 5 種
4. 功能分層：Free 只有延展，Starter/Essential 完整
5. 新增 Phase 7-9：訊息計算、對話記憶、Paywall
6. 總任務：15 → 19

**原因**: 避免實作與設計不一致造成返工

---

## ADR #8 — [2026-02-27] 設計規格 v1.3 — 運營補充
**狀態**: ⏸️ 暫停（Admin Dashboard 延後）

**原決定**: 新增 Admin Dashboard 與沙盒測試環境

**Admin Dashboard**:
- 技術棧：Next.js 14 + Tailwind + Recharts + Vercel
- 8 項報表：用戶總覽、訂閱分佈、Token 成本、營收、利潤、AI 成功率、錯誤追蹤、活躍度
- 權限：單一 Admin（Email Allowlist）+ Supabase Auth

**沙盒環境**:
- 雙軌：Firebase App Distribution + TestFlight/Internal Testing
- 環境：dev / staging / prod
- 排除測試帳號的報表 View
- CI/CD：GitHub Actions 自動 build + 分發

**當前狀態**: Admin Dashboard 部分已建（`admin-dashboard/`），上架後再完善。

---

## ADR #9 — [2026-03-04] System Prompt 優化 + 個人化 + 反饋機制
**狀態**: ✅ Active

**決定**: 三項優化

### 1. 名詞修改（規避著作權）
- 82/18 原則 → 70/30 法則
- 話題深度階梯改英文（Event-oriented / Personal-oriented / Intimate-oriented）

### 2. 個人化資料收集
- 用戶風格（幽默/穩重/直球/溫柔/調皮）
- 用戶興趣（自由填寫）
- 對方特質（選填）
- AI 依資料調整回覆風格

### 3. 反饋機制
- 分析結果頁底部 👍👎 按鈕
- 負面反饋展開表單（分類 + 補充說明）
- 反饋存 Supabase `feedback` 表
- 負面反饋自動發送 Discord 通知

**相關文件**:
- 設計: `docs/archive/plans/2026-03-04-system-prompt-optimization-design.md`
- 實作: `docs/archive/plans/2026-03-04-system-prompt-optimization-impl.md`

---

## ADR #10 — [2026-04-22] 訂閱方案大改版（4 產品）
**狀態**: ✅ Active（取代 ADR #3）

**決定**: 從「訊息制，3 方案（月繳）」改為「訊息制，5 方案（4 個付費產品）」

**新方案**:
| Tier | 月繳 | 季繳 Product ID | 訊息/月 | 每日 |
|------|------|-----------------|---------|------|
| Free | NT$0 | — | 30 | 15 |
| Starter | NT$590 | `starter_quarterly` | 300 | 50 |
| Essential | NT$1,290 | `essential_quarterly` | 800 | 120 |

**功能分層調整**:
- Starter 升級為 **Sonnet AI** + 全 5 種回覆風格（見 ADR #11）
- 雷達圖限 Starter/Essential 可見（Free 隱藏）
- Essential 額度調減：月 1000→800、日 150→120

**相關 commit**: `6fe4567`

---

## ADR #11 — [2026-04-22] AI 模型策略更新（Starter 升 Sonnet）
**狀態**: 🟡 Partially superseded（Starter / Essential 仍有效；Free analyze-chat 由 ADR #23 取代）

**決定**: Starter 層從 Haiku 升級為 Sonnet

**新策略**:
- **Free**: Haiku（`claude-haiku-4-5-20251001`）
- **Starter**: Sonnet（`claude-sonnet-4-20250514`）
- **Essential**: Sonnet
- **有圖片時**: 強制 Sonnet（所有層）

**原因**:
1. 定價上調後毛利足夠覆蓋 Sonnet 成本
2. Starter 品質升級可降低退訂率
3. 簡化模型路由邏輯

**成本影響**: 記帳在 `docs/cost-optimization.md`

---

## ADR #12 — [2026-03-11] UI 重構 — 溫暖粉紫漸層毛玻璃
**狀態**: ✅ Active

**決定**: 從暗黑主題改為溫暖粉紫漸層 + 毛玻璃風格
**目標**: Gen Z 友善、約會 app 氛圍

**設計決策**:
| 項目 | 決定 |
|------|------|
| 背景風格 | B2 動態光球（呼吸縮放 + 多方向浮動） |
| 毛玻璃範圍 | 僅互動元件（輸入框、選項按鈕） |
| 發光效果 | BoxShadow |
| CTA 按鈕 | 珊瑚漸層，全 app 統一 |
| 頭像 | 漸層泡泡 |
| 實作 | 修改現有 Theme |
| 平台 | Web 優先，iOS 同步 |

**Phase 1 產出** (15 Tasks):
- AppColors 新增 Warm Theme
- 6 個共用元件：GradientBackground / GlassmorphicContainer / GradientButton / BubbleAvatar / GlassmorphicSegmentedButton / GlassmorphicTextField

**Phase 2/3**: HomeScreen / LoginScreen / SettingsScreen / AnalysisScreen / 動態光球動畫

**相關文件**:
- 設計: `docs/archive/plans/2026-03-10-ui-redesign-design.md`
- 實作: `docs/archive/plans/2026-03-10-ui-redesign-impl.md`

---

## ADR #13 — [2026-03-12] 截圖上傳 — Claude Vision
**狀態**: ✅ Active

**決定**: 新增截圖上傳，用 Claude Vision API 識別對話

**設計決策**:
| 項目 | 決定 |
|------|------|
| 定位 | 補充手動輸入（非取代） |
| 最大圖片 | 3 張/次 |
| 圖片+文字 | 一起分析（截圖為較早對話） |
| 進入點 | 對話列表上方獨立按鈕 |
| 上傳後 | 直接分析 |
| 壓縮 | 自動（~1024px、85% quality） |
| AI 模型 | 有圖片強制 Sonnet |
| 來源 | 相簿 + 剪貼簿（Web） |
| 失敗處理 | 顯示錯誤，不扣額度 |
| 儲存 | 用完即丟 |
| 傳輸 | Base64 直傳 |

**技術架構**:
- 前端: `ImagePickerWidget` + `ImageCompressService`
- 後端: Edge Function `buildVisionContent` + 識別指示
- API: Claude Vision (Sonnet)

**新增檔案**:
- `lib/shared/services/image_compress_service.dart`
- `lib/shared/widgets/image_picker_widget.dart`

**相關文件**:
- 設計: `docs/archive/plans/2026-03-12-screenshot-upload-design.md`
- 實作: `docs/archive/plans/2026-03-12-screenshot-upload-impl.md`

---

## ADR #14 — [2026-04] 開場救星 Feature
**狀態**: ✅ Active

**決定**: 新增「開場救星」— 無/有截圖都能用的開場白生成工具

**設計**:
- 獨立頁面（`lib/features/opener/`）
- Edge Function `analyze-chat` 新增 opener 模式
- 最多 3 張截圖輔助（選填）
- 計費：基本 **3 則** + 每張截圖 **+2 則**（最多 3 張 = 最多 9 則）— 已於 2026-05-16 改為一律 3 則，詳見 ADR #18
- 文章學習頁「實戰練習」按鈕導向開場救星

**技術重點**:
- 環境變數用 `CLAUDE_API_KEY`（不是 `ANTHROPIC_API_KEY`）
- 截圖傳 `ImageData` 物件，不是純 base64 字串
- 使用 `callClaudeWithFallback` 統一 API 呼叫格式

**相關 commits**: `491b634`, `cfbf04a`, `21154bf`, `d9f7d9e`, `43b591a`

**相關文件**:
- 設計: `docs/archive/plans/*opener*design.md`
- 實作: `docs/archive/plans/*opener*impl.md`

---

## ADR #15 — [2026-04-25] Partner Entity Refactor — 從 per-conversation 改為 per-partner data model
**狀態**: ✅ Accepted（2026-04-26：A1 已 merge `919e034` + TF soak 雙綠燈通過 [Eric build 139 + Bruce「Structure hasn't been changed, please proceed」]，A2 啟動）

**決定**: 引入 `Partner` Hive entity 作為對象的一級資料單位；`Conversation` 加 `partnerId` 掛在 Partner 下；跨對話的 trait/heat/count 透過 Partner aggregates 聚合（derived，not stored）；AI 分析時以「當前對話完整訊息 + Partner 摘要」雙層 context 餵入 prompt。

**動機**:
- Bruce 2026-04-25 測試期回報：同一個對方分兩次新對話建立 → 首頁顯示兩張獨立卡片，特質 / 熱度趨勢不聚合
- 根因：`Conversation` entity 只有 `name`（字串），無 `partnerId`，無 Partner 概念
- 上線後修 data model 風險 10×，趁 Bruce 測試期修補成本最低

**Brainstorm 決策**（鎖定）:
- 資訊架構：2 層（Home = Partner list → Partner detail）
- Migration：**B** 每 Conversation = 獨立 Partner + 手動合併 UI
- 聚合：**A Union** traits 聯集去重 / heat=latest / counts=sum / last=max
- AI context：**C Hybrid** 當前對話完整訊息 + Partner 摘要塞 prompt
- 我的報告 tab：**D** tab 不動，Partner 詳情頁加最新對話 5 維雷達摘要小卡
- 排程：Phase A Big Bang（內切 A1 schema 1.5 天 + A2 UI 7-8 天）

**送審影響**: 延 ~2 週。Eric 接受（trade-off：上線後修 data model 成本 10×）。

**相關文件**:
- 設計: `docs/archive/plans/2026-04-25-partner-entity-design.md`
- Live tracking: `docs/reviews/ai-arbitration-queue.md`

---

### ADR #15 v2 — Ship section（2026-04-28）

**狀態**: ✅ Shipped（A1 + A2 全集 merge to main，TF soak 進行中）

**Ship 範圍**: A1 schema (`919e034`) + A2 Phase 1-3 (`f053a9c` / `004388e` / `f2ab222` / `a38d46e`) + A2 Phase 4 polish + ship gate（branch `feature/partner-entity-A2-polish`）。

#### 主決策（D1-D4，A2 brainstorm 鎖定）

- **D1 — Partner detail 內 +新增對話 線性導向**：plan-default A，Partner detail page 提供 `+ 新增對話` CTA，建立後該 conversation 自動掛在當前 partner（`new_conversation_sheet.dart`）。對齊三大 Tab 既有層級，不引入額外 picker。
- **D2 — domain `Conversation` class 命名保留**：plan-default A，不 rename 為 `Session` 或其他。理由：A2 scope 只動 data model，避免 ripple 到 analysis / opener / OCR layers；UI 文案改走「對話」（partner-scoped 仍語意正確），class 名保留以縮 diff 面積。
- **D3 — conversation cell tap → analysis**：plan-default A，PartnerListCard 點擊進 partner detail，partner detail 內 conversation list cell 點擊直接進 analysis screen，不走中介 detail。
- **D4 — Same-name dedupe banner = 一次性 + per-account**：plan-default A，banner 永久可關（不每次冷啟提醒），dismissed flag per-account 隔離（D-P4-5 落地）。

#### Phase 4 新增決策（D-P4-1 ~ D-P4-5）

- **D-P4-1 — Partner delete cascade = block-when-conversations-exist**
  決定：Partner 對話數 ≥ 1 時禁止刪除，throw `PartnerHasConversationsException(conversationCount)`；用戶必須先 merge 或 reassign conversation。
  理由：資料安全 + 已有 path（merge / reassign）替代 + 教育用戶走正確 flow。
  實作位：`lib/features/partner/data/repositories/partner_repository.dart` `delete()` + `lib/features/partner/data/providers/partner_write_controller.dart` `delete()`；UI 切 informational vs confirm dialog。
  Reviewer guard：count 必用 `conversationsByPartnerProvider(p.id).length`，**不可**用 `aggregate.totalRounds`（0-round 對話會被誤判為空 → 誤刪）。

- **D-P4-2 — Banner pre-fill = newer-by-createdAt = source / older-by-createdAt = target**
  決定：merge picker route 加 `?target=` query param 帶較舊 partner 的 id；source = 當前列被合進去的 partner。
  理由：心智模型「先建的是正本」，對齊 Task 12 customNote `[from A]` tag 的 source/target 約定。
  實作位：`lib/features/partner/presentation/widgets/same_name_dedupe_banner.dart` + merge picker route handler；無 `?target=` 時維持 PR-B 原行為（user 自選）。

- **D-P4-3 — PartnerListCard preview = interests/traits interleave 前 3 tag (keep ≥1 trait when both exist)**
  決定：preview 取 `[i0, t0, i1, t1, i2]` interleave 後 take(3)，不是 `(interests + traits).take(3)`。
  理由：產品定位（AI 拆解輪廓）+ 隱私（不曝對話原文）+ 0 行 aggregate 改動；Codex spec review 發現純 concat 會讓 traits 被 interests 餓死，改 interleave 保證至少 1 個 trait。
  實作位：`lib/features/partner/presentation/widgets/partner_list_card.dart` `_previewTags()`。

- **D-P4-4 — Heat fallback = 🌡️ 待分析 灰字（latestHeat == null）**
  決定：`latestHeat` 為 null 時 PartnerListCard 顯示「🌡️ 待分析」灰字，不顯示 0 / 空白 / hide 整塊。
  理由：5 件套視覺完整性 + 教學暗示（提示用戶跑分析）+ 語意正確（null ≠ 0）。
  實作位：`lib/features/partner/presentation/widgets/partner_list_card.dart` heat indicator block。

- **D-P4-5 — Banner dismissed flag scope = per-account uid-scoped SharedPreferences key**
  決定：dismissed key = `partner_dedupe_banner_dismissed_$uid`，uid 取自 `Supabase auth.currentUser?.id`。
  理由：多帳戶隔離一致性（A2 invariant）；A 帳戶「以後再說」不外洩到 B 帳戶。
  實作位：`lib/features/partner/data/services/partner_banner_service.dart` + `lib/features/partner/data/providers/partner_banner_providers.dart` (`FutureProvider.family<bool, String uid>`)。

#### A2 後續 follow-up（ship 後另排）

- HS1：Sentry SDK 整合（A2 ship 後再裝，避免污染 ship diff）
- HS2：重做升級覆蓋舊備份（接受 trade-off）
- 2 週後人工評估是否退役 `conversationsProvider` legacy global invalidation

#### 相關 commits（Phase 4，branch `feature/partner-entity-A2-polish`）

`28d0746` 18a delete API · `7585497` 18b 5 件套 + dialog · `6f73208` 14a banner service · `e9a7fcd` 14b banner widget · `e4bbc4f` banner dismiss guard · `782d73a` 15 copy sweep · `30a529d` 16a 砍 @Deprecated HomeContent

---

## ADR #16 — [2026-05-01] Spec 4 Phase 1 — Coach Action Card 取代 ScoreActionHint
**狀態**: ✅ Active（Shipped + cleanup complete 2026-05-02 HEAD `0d7ff06`）

**決定**: 把 `analysis_screen.dart` 上原本由 `ScoreActionHint` 提供的「下一步提示」升級成 `CoachActionCard`，由 app-side deterministic `CoachActionPolicy` 決定每回合練哪個互動能力。9 個 actionType（softInvite / lowerPressureReply / extendTopicStoryFrame / emotionalResonance / rightSizeReply / playfulReply / pausePursuit / preferenceSignal / fitCheck），10 條 top-down 優先序規則。Spec 3 flagged-partner 走 safe-set 子集。

**原因**:
1. 「下一步提示」太被動 — 用戶只看到一句話，不知道在練什麼。CoachActionCard 把「本回合練什麼」做成顯性焦點，每次分析後幫用戶選一個最值得練的互動能力。
2. 走 deterministic policy（非 AI generated）= 可測試、可仲裁、可離線 fallback。Phase 1 不動 analyze-chat schema、不動 prompt、不新增 Edge endpoint，全部在 app 端決定。
3. ScoreActionHint 的 13-keyword meeting-language suppression 是已驗證 product red line，policy 直接繼承並在所有 actionType 上一致地 enforce（不只 softInvite）。
4. Spec 3 dataQualityFlag 已就緒；flagged 時 policy 強制 safe-set + 完全忽略 practiceGoals，避免長期人格資料污染當下對話建議。

**Codex review 7 條 amendments 全納入**:
- 不假 category fallback（沒對到 article 就隱藏 CTA，無 `/` 假 deep link）
- ScoreActionHint 先保留 rollback 安全網；TF smoke 綠後已於 `0d7ff06` cleanup 移除
- 新 code 一律用 `challengeSignal`，不引入 `shitTest` 詞彙到 Spec 4 surface
- TF gate：等 Spec 3 smoke 綠才動 lib/test/
- 6-field card / feature-mirror test 路徑 / Q1-Q5 全鎖

**ship 範圍**:
- 新 lib：`coach_action_type.dart`, `coach_action_card_data.dart`, `coach_action_policy.dart`, `learning_link_resolver.dart`, `coach_action_card.dart`（5 檔）
- 新 test：35 個（31 unit + 4 widget）
- analysis_screen.dart 一處改動（line 3819 swap，加 5 個 import）
- regression sweep 零退化；cleanup 後 full-suite `+638 ~1 -76`，baseline `-76` 不變
- post-review fix `d918888`：補 softInvite meeting/close signal gate + 1.8x 最新回覆判斷
- cleanup `0d7ff06`：移除 legacy `ScoreActionHint` widget + 舊 widget tests + stale comment

**不在範圍**:
- 不改 analyze-chat schema / prompt / OCR
- 不新增 Edge endpoint，不做 AI practice generation
- 不重寫 20 篇 Learning 文章
- softInvite / pausePursuit 沒對應到現有文章 → CTA 隱藏（Phase 1.5 補文章或補 Learning route）
- `ScoreActionHint` cleanup 已完成；Phase 1.5 再評估 softInvite / pausePursuit 文章或 Learning tab 真實 route

**相關文件**:
- `docs/archive/plans/2026-05-01-spec4-phase1-coach-action-card-impl.md` — 實作計畫（Codex APPROVED-WITH-AMENDMENTS）
- `docs/plans/2026-04-30-memory-coach-spec4-coach-action-loop-draft.md` — 早期 brainstorm draft（已 superseded）

**相關 commits（main 線性）**:
`20722d4` Task 1 enum · `cdf3c9d` Task 2 view model · `dda2715` Task 3 resolver · `3294bfc` Task 4 drift guard · `41d9496` review fixes · `2854bcb` Task 5 policy 骨架 · `1ee1d81` Task 6 softInvite · `c96f9e0` Task 7 meeting suppression · `b257d90` flagged whyNow 強化 · `cd844da` Task 8 storyFrame · `bdd9216` Task 9 emotionalResonance · `954346b` Task 10 rightSizeReply · `6ded284` Task 11 tie-breakers + safe set · `7dd7318` cosmetic · `5cad69d` Task 12 widget · `2ca0257` Task 13 wiring

---

## ADR #17 — [2026-05-08] Coach Action Hint v2 — analyze-chat 回傳可接球點
**狀態**: ✅ Active

**決定**: `analyze-chat` 主分析回應新增 `coachActionHint`，由模型在同一次分析裡回傳聊天窗下方卡片需要的「可接球點」。Flutter `AnalysisResult` 解析此欄位，`CoachActionPolicy` 在安全優先序後優先使用 high/medium confidence hint；低信心或缺欄位則回到 deterministic fallback。

**欄位契約**:
- `catchablePoint`：引用或濃縮對方剛丟出的具體球點，必須能在聊天內容找到證據
- `read`：一句話說明這顆球代表什麼，不以 heat score 開頭
- `microMove`：這回合只做的一個小動作
- `avoid`：針對當下對話風險的「先不要」
- `actionType`：沿用 9 個 `CoachActionType.name`
- `confidence`：`high | medium | low`

**原因**:
1. App-side keyword fallback 已能止血，但遇到夜店局、短回、邀約、性張力、情緒測試等複雜情境時，不足以證明「真的看懂聊天」。
2. 這張卡貼在聊天窗下方，位置權重高，第一眼必須引用或濃縮上方對話的具體球點。
3. 不新增第二次模型呼叫，避免成本、延遲與分析判斷不一致；沿用 `analyze-chat` 已讀完整對話的上下文。
4. App 端仍保留安全排序：cold/低熱度邀約、過長回覆、情緒訊號、flagged partner safe-set 不交給模型直接覆蓋。

**不做**:
- 不新增 Edge endpoint。
- 不讓 AI 直接決定所有 action card；AI 只提供 catchable point，policy 仍做 guard 與 fallback。
- 不動 OCR parser / layout / cache。

**驗收**:
- 「在家追劇 看絕命毒師」這類對話，卡片應顯示「她丟出的球：在家追劇 / 絕命毒師」，而不是泛用「先別下定論」。
- 如果 AI 回 low confidence，app 不採用 hint，回 deterministic fallback。

---

## ADR #18 — [2026-05-16] 開場救星扣費改為一律 3 則（取代 per-image surcharge）

**狀態**: ✅ Active（取代 ADR #14 的計費條目）

**決定**: 開場救星扣費由「基本 3 則 + 每張截圖 +2 則（最多 9 則）」改為**一律 3 則**，不論上傳幾張截圖（仍上限 3 張）。

**Eric 拍板於**: 2026-05-16 Discord 對話（Bruce dogfood 反饋 + Codex r2 APPROVED 安全洞修補之後）。

**主要原因**:
1. **效果與張數不線性**：多附幾張圖 AI 看到的「新增線索」邊際遞減；2 張 5 則、3 張 7 則的價格相對品質提升偏貴，會勸退用戶上傳第 2、3 張。
2. **可預期 > 嚴格成本回收**：用戶不容易在送出前計算「3+2+2」這種公式；統一 3 則讓用戶心智簡單，反而更願意上傳截圖、提升 AI 輸入品質。
3. **使用頻率不高**：opener 是「遇到新對象才開」的低頻動作，per-image 收費省下的單次成本相對整體 quota 池微小，但對 UX 反而是負擔。
4. **與品質策略一致**：同步在 system prompt 強化「用戶手填文字 + 無圖」case 的指引（避開「比較喜歡 A 還是 B」式瞎猜），讓無圖路徑也保有最低品質基準。Eric 主動吸收圖片 Sonnet 成本，換取「附圖效果通常較好」可以變成柔性建議而非硬扣費懲罰。

**不做**:
- 不強制截圖（保留 Tab 切換結構：截圖 / 手動輸入）。
- 不改 Tier quota 上限（Free 30、Starter 300、Essential 800）。
- 不動 model 選擇（仍 imageCount>0 或 effectiveTier!=free → Sonnet）。

**實作 commit**: `e27ba03`（同 commit 動 Edge Function `openerCost = 3`、OPENER_PROMPT 新增「沒有截圖、只有用戶手填的文字」段落、Flutter `_estimatedCost` 常數化 + 無圖時柔性副文）。

**前置 commit**:
- `8356dab`（quota bypass 安全洞修補，Codex r2 APPROVED — 必須先收這個再改定價，否則攻擊路徑會搭定價變動順風車）
- `16f01a7`（扣帳決定改由 server-side 條件主導）

**相關文件**:
- `docs/pricing-final.md:166` 已同步
- `docs/cost-optimization.md:55` 已同步
- ADR #14 計費條目已加上「2026-05-16 改」註記指向本 ADR

## ADR #19 — [2026-06-11] analyze-chat 扣費改為全對話字數合併計費（取代逐則計費）

**狀態**: 🟡 Proposed — Eric 拍板 2026-06-11，待 Codex 把關後實作；實作 commit 落地後轉 Active
**修訂**:
- 2026-06-11 Codex r1 = REVISE_REQUIRED（P1: compat fallback 使 server-first 不安全）→ 修規格 #1/#4/#5，新增 #7/#8，強化 recognizeOnly 閘門
- 2026-06-11 Codex r2 = REVISE_REQUIRED（P1: summary/clipped payload 下 N>payload.length 是舊 client 合法路徑，不得當越界全額）→ 修規格 #1 fallback 加 clipped 分支（user-safe floor 1 + log）
- 2026-06-11 Codex 終審 @ `ee20949` = **設計把關通過，無剩餘 P0/P1，實作綠燈**。實作後仍須高風險雙審，APPROVED 前不得稱 dogfood/build safe
- 2026-06-11 PM **r3 = 夥伴新需求修訂（見下方 🔴 r3 區塊，覆寫部分 r2 規格）**。線數計費案否決、改字數參數 + 區間報價 UX；屬參數修訂非架構重寫，仍須 Codex 把關後實作
- 2026-06-11 晚 **r3 定案 = Eric 拍板 OPEN 三條 + 4 條邊界規則（見 🟢 r3 定案區塊），規格凍結**。待 Codex r3 設計把關 → 新 session 實作 → 實作雙審

**🔴 r3 修訂（2026-06-11 PM · 夥伴 dogfood 新需求 · 本區塊覆寫下方 r1/r2 衝突處，實作以此為準）**

**起因**: 夥伴回饋「200 字/則太便宜、單位與感知脫鉤」；並要求預覽**只報區間、不報精確值**（精確報價費工且易生爭議）。**線數計費（對象丟幾條線扣幾則）經討論否決** —— LLM 切「線」非確定性、無法 pre-charge 預覽、且會重蹈「逐則計費」的比例原則問題。結論：**維持字數制，只改參數 + 預覽 UX**。

**新公式（覆寫 r2 規格 #2 的 200 與 floor）**:

```
則數 = clamp( ceil(計費字數 / 40), floor = 1, soft_cap = 10 )

1~40 字      → 1 則
41~400 字    → ceil(字數/40) = 2~10 則
401~2000 字  → 一律 10 則（緩衝帶，免費送，不額外扣）
2001~4000 字 → 一律固定 20 則，需用戶確認後才扣（r3 定案 #1：乙案，固定值非第二段斜率）
4001+ 字     → 拒絕分析「內容過長，請分批分析」，不扣費（夥伴 2026-06-11 終確認補的硬上限）

（整數閉區間，Codex r3-P2 修訂：原 40/400 邊界重疊已消除；0 字輸入沿用既有「空白不扣費」規則）

**4000 字硬上限（夥伴終確認 · 補洞）**：`pricing-final.md` 原寫「超過 5000 字提示分批」但**從未實作**（code 已 grep 驗證無此限制）——原 r3 緩衝帶等於上不封頂：貼 5 萬字仍只扣 20 則、AI 成本無上限。定 4000（= 2×2000，「最多等於兩次滿額分析」）：server 守門 reject + client 本地預警，同兩層模式；**對新舊 client 一視同仁 reject、不扣費**（user-safe，legacy cap 10 路徑僅適用 2001~4000）。實作 commit 同步把 pricing-final 的 5000 改 4000。屬風險收斂（關成本洞、無新計費路徑），不重開設計輪，**實作雙審一併驗收**。
```

**預覽 UX（覆寫 r2「分析前即時精確數字」）**:
- 分析前**不算精確值**，顯示固定區間文案：「依對話複雜度使用 1–10 **則**」（r3 定案 #3：單位沿用「則」，夥伴原文「枚 Token」否決——避免與 AI token 成本混淆）。→ 免 client pre-flight 字數計算、免兩端預覽 mirror 爭議。
- 分析後顯示 server 算出的**實際消耗則數**。
- 「絕不驚訝」原則改由「區間上限 = soft_cap 10」保證：正常分析實扣必 ≤ 10、落在告知區間內；唯一例外 >2000 字必先跳通知才可超 10。

**字數來源（簡化）**:
- 手動輸入文字 + 對話截圖 OCR 文字，**統一同一條 `ceil(字數/40)`**。
- **刪除「純圖片 = 1 則」特例**：純圖片（食物照/貼圖/迷因）在 server OCR 分類即被判 `gallery_album`/`social_feed` → `importPolicy: reject` 擋下，根本不進計費（`index.ts:2452-2474`）。「用戶傳純圖片沒意義、要截圖才有分析」已由現有分類驗證落實。
- recognizeOnly 免費識別階段不變（0 則，`quota_usage.ts:27-78`）；只有付費分析套新公式。

**實作影響（相對 r2 已寫的 `billing.ts`）**:
- `CHARS_PER_MESSAGE_UNIT` 200 → 40。
- `billedUnitsForChars` 加 `soft_cap = 10`。
- 新增 >2000 字額外計費通知路徑（行為見 OPEN-1）。
- r2 三層 compat fallback / char baseline 機制**保留**（增量仍走字數差）。
- client 預覽改靜態區間文案 → 放寬規格 #8「預覽走同一 helper」的**預覽**部分；但 **baseline char helper 仍兩端共用 + mirror test 不變**。
- 風險等級不變（高風險：quota/計費），仍須 Codex 把關 + 雙審。

**🟢 r3 定案（2026-06-11 晚 · Eric 全數拍板 · OPEN 清零 · 規格凍結）**:

原 OPEN 三條結案：

1. **>2000 字 = 乙案，一律固定 20 則**。`ceil(字數/40)` 在 >2000 起跳即 50、必超 cap 20，故第二段實效為固定值——確認框可顯示精確「本次將扣 20 則」，無區間無驚訝。用戶側帳算得攏：拆兩批（各 ≤2000）= 10+10 = 20，一次過也是 20，怎麼選都不吃虧；分批引導純屬品質建議（超長輸入分析品質下降），非省錢套路。
2. **月額度 30/300/800 不調**。「燒快 5 倍」係只看除數（200→40）、忽略 soft_cap 10 的誤導結論。實際：截圖 OCR 為主流型態（多行）在新制更便宜（舊制逐行無上限、12 行=12 則 vs 新制 ≤10）；僅手打單段長文路徑變貴。各層保證分析次數**（以正常 ≤2000 字分析計，Codex r3-P2 修訂）**：Free 30→至少 3 次/月（舊制 12 行截圖只夠 2 次）、Starter 300→至少 30 次、Essential 800→至少 80 次，全部高於舊制。若全做 >2000 confirmed 分析則為 Starter 15 次 / Essential 40 次——**pricing 文案與 App Review 說法不得引用保證次數而不帶 ≤2000 前提**。**部署門檻（原 OPEN-2）解除**。上線後觀察真實分佈再議。
3. **單位沿用「則」**，不引入「枚」「Token」。預覽文案：「依對話複雜度使用 1–10 則」。

同日補拍的 4 條邊界規則：

4. **額度檢查先於 >2000 確認框**。順序：算出本次需要則數 → 既有額度/每日上限檢查 → 不足走既有額度不足 UI（不出確認框）→ 足夠才跳「本次將扣 20 則」確認。推論：Free 日上限 15 < 20 → Free 永遠無法單次做 >2000 分析，自然引導分批（跨日）或升級——不加新機制，屬漏斗設計意圖。
5. **>2000 確認 = client 預警 + server 守門兩層，確認旗標必綁 payload + idempotent**（Codex r3-P1-3 修訂）。recognizeOnly（免費）後 client 已持有全部 OCR 文字 → 本地算字數、>2000 先跳確認再送（零額外往返）。server 為 authoritative：>2000 且請求無有效確認 → 不分析不扣費，回 `confirmation_required` + 實際則數 + `billableChars`。**確認綁定**：client 重送時帶 `confirmedOvercharge: { billableChars }`（或 payload hash）；server 重算後不符（確認後內容又改過）→ 視同未確認，回新的 `confirmation_required`，絕不拿舊確認扣新內容。**Idempotency**：confirmed >2000 請求帶 idempotency key，同一確認重送/雙送絕不重扣 20。扣費只發生在有效確認的呼叫，無「先扣再退」髒狀態。（Codex 終審實作建議：綁定**優先用 payload hash**，`billableChars` 留作顯示/比對——只綁字數偵測不到「同字數不同內容」。）
6. **新舊 client 以 capability 訊號硬區分；legacy cap 10 有明確 precedence**（Codex r3-P1-1/P1-2 修訂）。
   - **Capability contract**：新 client 所有 analyze 請求**必送 `billingProtocolVersion: 3`**（不依賴 baseline 欄位推斷——首次分析本來就沒有 `previousAnalyzedCharCount`，不得因此被誤判為舊 client 而繞過 20 則確認）。「舊 client」定義 = **無 capability 訊號**的請求，僅此類才允許走 legacy 路徑。新 client 無確認送 >2000 → 一律 `confirmation_required`，無例外。
   - **Legacy 計算順序（precedence，先到先擋）**：(a) 先 resolve r2 三層 fallback；(b) clipped 分支（N>payload.length + summary/clipped 訊號）**永遠 floor 1 + log `legacy_count_exceeds_payload_clipped`，不被任何 cap 覆蓋**——cap 10 是上限不是下限，不得把 1 抬成 10；(c) 只有可計算 diff/全額、且結果 >10 的 legacy 路徑，才以 soft_cap 10 收 + log `legacy_over2000_capped`。與 r2 user-safe 哲學一致：舊 client 永遠往便宜方向錯。log 歸零後可拔 legacy 路徑。
7. **soft_cap 每次分析各自算（非整段對話累計）**。follow-up 增量走字數差，通常 1~3 則；增量罕見 >2000 同走確認路徑，規則統一。否決累計制理由：扣滿 10 後永久免費 = 收入與 AI 成本脫鉤，且多一個跨端同步狀態。
8. **範圍與字數定義鎖定**：ADR #19 只動 analyze-chat；開場救星維持一律 3 則（ADR #18）、Coach 1:1 計費不動（釐清不扣、正式建議 1 則）。「計費字數」定義沿用 r2 已過終審版本（UTF-16 code units、不 normalize、`quotedReplyPreview` 不計費），本輪只改除數 200→40 + 加 cap，不重開定義。

**衍生獨立立項（不在 ADR #19 範圍）**：夥伴「分段格式」回饋 = AI 推薦回覆改「一球一回」結構（對方丟 N 條線 → N 則對應回覆、各自複製鈕、用戶自選引用哪條）。屬 Edge schema 變更 + UI 改版，**與本 ADR 分批、各自過 Codex 把關**，已記入測試期候選清單 #12。注意其與 style-pair 主 prompt byte-for-byte 鎖的衝突須屆時重審。


**決定**: analyze-chat（手動輸入 + OCR 截圖兩入口）扣費由「逐則 `max(1, ceil(字數/200))` 加總」改為**全對話字數加總 → `ceil(總字數/200)`，整次最少 1 則**。

**起因**: 夥伴 dogfood 抱怨「3 句短訊扣 3 則」違反比例原則——短訊息在現制退化成「1 句 = 1 則」，與實際 AI 成本（input tokens ∝ 總字數）脫鉤。flat-3（分析固定價）已否決：解不了比例原則，且對超長對話虧損。

**效果對比**:

| 場景 | 現制 | 新制 |
|------|------|------|
| 3 句廢話（各 <200 字） | 3 則 | 1 則 |
| 15 句截圖（總 ~300 字） | 15 則 | 2 則 |
| 對方連發 3 張貼圖（OCR 佔位 `[sticker]`） | 3 則 | 併入字數池，幾乎免費 |
| 450 字單一長文 | 3 則 | 3 則（不變） |

**規格定義（8 條，實作必遵守）**:

1. **增量計費改字數差 + 三層 compat fallback**（Codex r1 P1 修訂）：
   - 新 client：送 `previousAnalyzedCharCount`，**過渡期同時保留送 `previousAnalyzedCount`**。
   - 舊 client fallback（缺 char count 但有 `previousAnalyzedCount` = N），分兩種（Codex r2 P1 修訂）：
     - `0 <= N <= payload.length`：用**當次 payload 的前 N 則訊息**加總推回「已分析字數」，只扣後段字數差。
     - `N > payload.length` **且 payload 帶 `conversationSummary` 或 clipped context 訊號**：這是舊 client 長對話摘要壓縮的**合法路徑**（requestMessages 可能只剩最近 10 則但 N=30），不得當越界全額計費。採 user-safe fallback：baseline = 當次 payload 全部字數，本次只扣 floor 1 則，log `legacy_count_exceeds_payload_clipped`。
   - 只有**無 summary/clipped 訊號**、且 N 越界 / 非數字 / 缺失時，才整段全額計費並 **log 告警**。
   - 欄位職責分離：`lastAnalyzedMessageCount` 留給 stale/UI 判斷；新增 `lastAnalyzedCharCount` 專供 billing。**兩者不得混用**。
2. **餘字不結轉**：每次分析獨立 `ceil`、整次最少 1 則。不做跨次累積池。
3. **0 字輸入 → 400 拒絕**，不扣額度（與現行空白輸入提示一致）。
4. **字數 = UTF-16 length**（JS `String.length` ≡ Dart `String.length`），**禁止單端改 grapheme**。計算對象 = sanitized + trim 後的 payload content；**不做 NFC/NFD normalization、不移除 zero-width，零寬字元照算**。必補 JS/Dart mirror tests（同字串集兩端結果一致）。1 emoji ≈ 2 字（`pricing-final.md` 舊文案「1 emoji = 1 字」於實作 commit 一併修正）。
5. **部署順序 server 先、App 後**：安全前提是規格 #1 的推導式 fallback——舊 client 送舊欄位，server 推回 baseline 只扣字數差，與舊 client 的「只算新增訊息」預覽方向一致（預覽逐則高估、實扣字數制便宜）。⚠️ 若 fallback 做成「缺新欄位即整段全額」則 server-first **不安全**（舊 client 補 5 字可能被扣 11 則），此設計已於 r1 否決。
6. **測試矩陣**必含 `my_message` / `optimize_message` 路徑、retry 同 `analysisRunId` 不重複扣、fallback 各一案（新欄位 / 舊欄位推導 / **clipped+summary N 越界 floor 1** / 無訊號全缺失全額+log）。
7. **`quotedReplyPreview` 不計費**：billing 只看 `content`（維持現狀）；quoted preview 仍進 prompt 與 server total length limit，但**明確不入字數池**，兩端同此定義。
8. **單一字數 helper 兩端共用**：client/server 各自只有一個 char-count 函式，billing 與預覽都走它。persist 的 char baseline 必須對應**當次送出的 requestMessages**，不是分析完成時 repository 裡的最新 messages（避免分析中新進訊息造成 baseline 漂移）。

**同批修的 3 個既存 bug**:

1. **增量單位混用**：client 存「訊息數」（`analysis_screen.dart:817`），server 減「計費則數」（`index.ts:~5308`）→ 含長訊息的對話繼續分析會多扣。新制統一為字數差後修復——**前提是規格 #8**（兩端同一 helper + baseline 對應 requestMessages），否則只是把混用搬到字數層。
2. **空訊息分歧**：server 空白訊息 +1 則、Dart 跳過 → 預覽 < 實扣。新制合併計算後消除。
3. **`previousAnalyzedCount` 信任 client**（Hive 本地上報不可驗）→ 竄改可永扣 1 則。月額度封頂，標**已知接受**，不在本批修。

**UX 配套（與公式同批）**:

- 預覽改**即時數字**：分析按鈕顯示「本次將扣 X 則」，扣費前可見（計費 UX 原則：用戶能接受貴、不能接受驚訝）。
- 文案主角是「**每按一次分析，最少扣 1 則**」——follow-up 補一句再分析仍扣 1 是用戶真實痛點；「200 字 = 1 則」換算率次要。
- 引導 batch：「補充多句後一起分析較划算」。
- 對夥伴的說明直接用貼圖場景對比（3 則 → 幾乎免費）回應比例原則。

**已知接受（ADR 明寫，不再翻案）**:

- **vision 成本倒掛**：截圖走 Sonnet vision，input 成本高於純文字，但不加圖片附加費（與 ADR #18 同邏輯：可預期 > 嚴格成本回收）。
- **每次分析最少 1 則 floor**：有成本基礎——增量計費只少扣額度，server 每次仍整段重送 Claude。
- bug 3 的 client 信任問題（見上）。

**不做 / 不動**:

- Opener 不動（ADR #18 一律 3 則）。
- `recognizeOnly` 維持免費；上線前補兩道閘：①月餘額 >0 才可用 ②獨立日上限 ~30 次/日（現制零防護）。日上限必須是 **server-side atomic per-user/day gate，且在 Claude vision 呼叫前擋**；現有 `rate_limiter.ts` 尚未接入此路徑，**不得只靠 client 端限制**。
- 額度數字（Free 30 / Starter 300 / Essential 800）不動，等 dogfood 真實扣費分佈數據再校。
- 三 tier 共用同一扣費管線，改一處全 tier 同步。

**實作範圍**: server `countMessages`（`analyze-chat/index.ts:2325`）+ client 鏡像 `message_calculator.dart`，兩端同 commit。policy 變動同 commit 更新 `pricing-final.md` + `cost-optimization.md`。

**風險分級**: 高風險區（quota + Edge schema + AI cost）→ 實作後必過 Codex 雙審，APPROVED 前不得稱 dogfood/build safe。

**相關文件**:
- `docs/pricing-final.md` 訊息計算邏輯段（實作 commit 同步改寫）
- `docs/cost-optimization.md`（實作 commit 同步）
- ADR #18（opener flat-3，本 ADR 不動其範圍）

## ADR #20 — [2026-07-15] analyze-chat 採獨立分析紀錄，不再用長逐字稿收納

**狀態**: 🟢 Active decision／2026-07-16 修訂實作終審通過 — Eric 拍板

**背景**: Sam 指出一般使用者不會用「一段一段的邏輯」整理聊天，且同一對象可能從交友軟體轉到 LINE、IG 或 Threads；Bruce 指出既有長 OCR／長逐字稿會越疊越亂，收納盒真正要解的是疊加與找回問題。Eric 拍板融合兩者：保留目前片段的即時感，舊分析改成可按對象與平台找回的獨立案例。

**決定**:

1. 一次成功分析保存一筆 self-contained record，包含當時訊息 deep copy、AI snapshot、分析邊界、完成 key、內容 revision、熱度／階段與來源平台。
2. 一次分析請求就是一個獨立 fragment／Conversation。使用者一次選取 1–3 張截圖形成一批；第一次分析前若重新選圖，必須整批取代目前草稿，不得逐則追加或把零散內容拼成逐字稿。成功後立即關閉並收進右上分析紀錄，之後的新輸入必須建立新的 Conversation id（同一 partner），不得接回上一筆。
3. 成功 fragment 的聊天內容唯讀。同內容、同邊界的付費回覆刷新可明確覆寫該 archived record；completion replay 只重放，不製造重複案例。任何內容 revision 改變、邊界延伸或已刪除 record 都不得用刷新路徑復活。
4. `metVia` 存在 partner scope；`sourcePlatform` 在每筆成功分析時 snapshot。平台由使用者選擇，OCR 不推測。
5. owner scope 進入 key 與 record body，使用既有 AES 加密 `settingsBox`；每筆獨立 key、無 FIFO、無自動 pruning。刪除對話以 cleanup marker＋tombstone 防止中斷或延遲寫入復活資料。
6. 完整覆蓋單一 Conversation 的唯一 record 被刪除時，走 Conversation 的 owner-scoped 安全刪除與 records/state/source cascade；舊制同一 Conversation 多筆或 partial records 只刪指定 record，避免誤刪其他歷史。partner `metVia` 不因刪一條 conversation 而消失，並跟隨 partner merge／delete lifecycle。
7. 原有整段 conversation archive 保留並改稱「已收起的對話」，只承接無法安全視為單一完整 record 的舊制資料；已由完整獨立 record 承接的 Conversation 必須從該入口排除，避免重複顯示或刪除後看似復活。
8. OCR `recognizeOnly` request 不帶目前或歷史訊息，只保留必要的 canonical Partner name 做身份核對；舊批次摘要在整批取代時一併清除。正式分析仍只使用這次 fragment 的內容，封存紀錄不回流成模型輸入。本案不改 Edge schema、quota 或 billing。
   - 2026-10-18 修訂（Eric 核准）：v3 新片段可以在開關 `ANALYZE_GUIDE_V3_PREV_ROUND`（預設關）後面，帶上一輪的精簡摘要當背景：燈號、決定、判讀，加上一段最後 4 則，合計最多 600 字（不帶他複製的那句：手機上的複製紀錄記不準最後複製的是哪張，主審第 1 輪拿掉）。這段不計費、不進雜湊，紀錄只記數量；目的是讓「她回了、我要接著問」不用整段重貼。開關關著時照原條款，封存紀錄不回流。
9. 對象頁右上封存圖示是分析紀錄的主要入口；分析頁保留同一入口作捷徑。「已收起的對話」降為封存抽屜內的次入口，不再佔用對象頁主內容。
10. `sourcePlatform == null` 的紀錄保留在「全部」，但 UI 不顯示「未分類」badge／filter，也不得由 `metVia` 或 OCR 猜測。只有至少兩種已知平台時才顯示平台篩選。
11. 清單不常駐顯示刪除；點入唯讀快照後才可從右上管理選單刪除。詳情必須讀 frozen messages／AI snapshot，不重新分析，並保留回覆引用脈絡。
12. 舊版已疊加資料不自動猜測或切割；它可以保守留在舊入口，但不得再顯示「分析新增內容」或逐則輸入入口。任何已有完成證據的 Conversation 都不得再追加或重跑，後續內容一律另建獨立 fragment。
13. 48 小時跟進提醒以 partner 為單位。刪除單一 fragment／Conversation 時，只有該 partner 已無其他 Conversation 才取消提醒；刪除舊片段或放棄空白新片段不得誤取消其他片段排定的提醒。

**後果**:

- 優點：避免逐字稿越疊越亂；跨平台仍能以同一對象找回；完成後唯讀使畫面、AI snapshot 與封存內容維持一致；刪除與 owner 隔離可被單元測試鎖定。
- 代價：本地紀錄沒有自動上限，容量交給使用者手動管理；更換裝置不會自動同步這批 local-only record。
- 舊 `2026-07-14-analyze-chat-round-archive-*` 文件只保留歷史／程式地圖，產品與資料設計均已 superseded。

**詳細實作與驗收**: `docs/plans/2026-07-15-analyze-chat-independent-records-implementation.md`

**審查證據**: `docs/reviews/2026-07-15-analyze-chat-independent-records-codex-review.md`；`flutter analyze` 0 issue，148 項 targeted unit／widget tests 全數通過。

## ADR #21 — [2026-07-16] 分數只描述對方在當次互動的文字投入

**狀態**: 🟡 Partially superseded — 語意仍有效；分數校準由 ADR #26 更新

**背景**: Dogfood 將 4 則友善回覆得到 65 分解讀成「關係健康快速升溫」，因而質疑缺少樣本量約束。現有 AI 規則實際只根據回覆長度、emoji、主動提問與話題延伸，評估對方在這次對話中的投入訊號；它不知道雙方熟識程度，也不是在估計整段關係進度。

**決定**:

1. （2026-07-17 由 ADR #26 局部取代）仍不加入樣本量降權；但完成回應的顯示分數改為原分九折後向上取整。短對話的分數仍只描述這一輪可觀察到的投入。
2. 使用者可見名稱統一為「對方這次的投入度」，短名為「本次投入」；四檔為「投入偏低／有在回應／投入明顯／高度投入」。
3. 顯示分數時明示「只反映這次互動中的文字訊號，不代表關係進度。」不得再由分數直接宣告關係升溫、建議見面或其他關係結論。
4. 歷次分數可以畫成每次互動投入度的變化，但每個點仍只代表當次互動；GameStage、使用者目標中的「維持熱度」與練習室溫度計是不同概念，不在此決策範圍。

**不動（除 ADR #26 的完成分數校準外）**: AI prompt、模型原始評分規則、門檻、quota、既有分析資料與歷史分數。

## ADR #22 — [2026-07-16] Essential「我幫你修」成功固定扣 1 則

**狀態**: 🟢 Active — Eric 拍板

**背景**: 草稿潤飾原本共用 analyze-chat 的全對話字數計費。即使使用者只是修一句草稿，也可能因帶入聊天脈絡而扣 10 則、要求確認 20 則，與「幫我修一句」的產品感受不一致。

**決定**:

1. `optimize_message` 只限 Essential；每次伺服器成功產生非空、可用的 `optimizedMessage.optimized`，固定扣 1 則。
2. 脈絡長度不提高扣費，也不進入 2001–4000 字的 20 則確認；既有 4000 計費字元上限、單則訊息、草稿長度與 request body hard cap 全部保留。
3. AI、解析、格式驗證、額度 settlement 或網路前置失敗皆不扣；日／月額度仍在模型前預檢，並在原子扣費時再次檢查競態。
4. 新 App 每次 logical request 傳 UUID。伺服器把第一個成功結果與 `increment_usage(..., 1)` 放在同一交易；相同 user／request／input 重送直接回第一次結果且不重扣，不同 input 重用 request id 則拒絕。
5. 測試帳號仍免扣，但可寫入同一結果 ledger 以保持重送結果一致。舊 App 未帶 request id 時維持相容並固定扣 1，但不具新 ledger 的重送保證。
6. 一般分析、圖片分析、Opener、Coach 與 `my_message` 的既有計費不變。
7. 相同請求只在 7 天內可免費重播；Edge 查詢逾期即視為新請求。`pg_cron` 每小時清除逾期 live-table 列（最晚約 7 天 + 1 小時）；備份／PITR 副本依 Supabase 供應商週期處理。migration 若無法啟用排程則 fail closed，不接受 live table 無界保留。
8. ledger 只允許 AI 產生的 `optimized` 與 `reason` 欄位，DB constraint 拒絕另存原始草稿、完整對話輸入、usage、telemetry 或任何額外欄位；生成文字仍可能重述輸入內容。App 用同一 hash 綁定請求內的草稿重建 `original`。功能獨立同意、App 內 AI 隱私頁與 repo 隱私政策來源已更新；**部署前仍須把新版政策發佈到 `https://vibesyncai.app/privacy` 並核對 App Store Connect 揭露，否則不得上線本功能。**

**部署要求**: 必須先套用 `20260716170000_optimize_message_fixed_charge.sql`，再部署 `analyze-chat`，最後發佈含 request id wire contract 的 App build。這是 quota／Edge 高風險變更，Codex `APPROVED` 前不得宣稱可供 dogfood。

## ADR #23 — [2026-07-16] Free analyze-chat 固定使用 Sonnet 5

**狀態**: 🟡 Partially superseded — Free 固定 Sonnet 5 仍有效；付費路由由 ADR #24 更新

**決定**:

1. Free `analyze-chat` 不再依首次、長度、冷淡或複雜情緒分流，所有分析固定使用 `claude-sonnet-5`。
2. （2026-07-17 由 ADR #24 取代）Starter / Essential 與其他既有 Sonnet 主路徑已升級為 Sonnet 5；其他 Free AI endpoint 仍以各自實碼路由為準。
3. 品質優先於舊的 70% Haiku 成本假設，但月/日額度、per-user rate limit 與請求 hard cap 仍是強制上限。
4. logger 以 Sonnet 5 launch price 計價：input $2 / 1M tokens、output $10 / 1M tokens，同 token mix 為 Haiku 4.5 的 2.5 倍。此價格只到 2026-08-31，到期前必須重新核價。
5. 放量前以 `ai_logs` 監看 Free 每次成功成本、每日總成本、cache hit 與 Sonnet 5 → 4.6 fallback 比例；不再沿用「Free 100% Haiku」的毛利預估。

**驗證**: `analyze-chat/index_test.ts` 鎖定 Free 路由；`logger_test.ts` 鎖定當前 launch price 與 2.5 倍成本比。

## ADR #24 — [2026-07-17] 既有 Sonnet 主路徑統一升級 Sonnet 5

**狀態**: 🟡 Partially superseded — 第 1／2／4 點仍為歷史基線；第 3 點由 ADR #28 取代；第 2 點的降級鏈在對話分析串流切到 Sonnet 5.5 時由 ADR #49 補充（5.5 → Sonnet 5 → 4.6 → Haiku），2026-10-12 再由 ADR #55 改成依主模型決定（5.5 只到 4.6，Sonnet 5 仍接 Haiku）

**決定**:

1. 所有原本以 `claude-sonnet-4-6` 為主模型的 production 路徑改用 `claude-sonnet-5`：Starter／Essential `analyze-chat`、付費或圖片 Opener、圖片分析與 repair、付費 Coach／Follow-up，以及 Practice 的付費 Claude failover。
2. `analyze-chat` 降級鏈維持 `sonnet-5 → sonnet-4-6 → haiku`；4.6 仍可供 test account 強制模型與歷史成本計算使用，不得誤刪。
3. 這不是「所有請求一律用 Sonnet 5」：Coach／Follow-up／Practice 的 Free Claude 路徑與 Keyboard 仍維持 Haiku；Practice 的第一供應商仍是 DeepSeek。這些路徑若要升級，必須另案評估成本、延遲與 fallback 預算。
4. 不修改 prompt、quota、扣費時機、response schema 或 rate limit。Sonnet 5 launch price 只到 2026-08-31，屆期前依 `ai_logs` 的實際 token、cache hit、fallback 與每日總成本重新決定模型策略。

**驗證**: `analyze-chat/index_test.ts` 鎖主路由與降級鏈；Coach／Follow-up／Practice 測試鎖 tier 路由；Edge 全套與 Flutter analyze/test 在提交前執行。

## ADR #25 — [2026-07-17] Free analyze-chat 固定提供延展＋調情雙風格

**狀態**: 🟢 Active — Eric 拍板作為 1.0.1 Build 333 起的產品基線（Build 332 誤由舊 main 建置）

**決定**:

1. Free `analyze-chat` 每次回傳 `extend`（延展）與 `tease`（調情）兩種可比較回覆；共鳴、幽默、冷讀仍為 Starter／Essential 完整五種的升級差異。
2. 串流 prompt 只要求這兩種，server 後處理也只允許這兩種；不靠 client 隱藏來實現權益。
3. 分析結果下方繼續顯示完整五種的升級入口，Paywall 對照表明示 Free 有 2 種。
4. 這個調整不擴大 Free Opener；Opener 仍僅 `extend`，避免把 analyze-chat 的轉換實驗誤帶到另一個產品契約。

## ADR #26 — [2026-07-17] 投入度完成分數統一九折並向上取整

**狀態**: 🟢 Active — Eric 拍板作為 1.0.1 Build 333 起的校準基線（Build 332 誤由舊 main 建置）

**決定**:

1. 對方這次的投入度完成分數改為 `ceil(AI 原分 × 0.9)`，並限制在 0–100；例如 82 轉為 74、100 轉為 90。
2. 校準只在 server 完成回應後處理執行，不改 prompt、AI 原始推理、風格選擇、安全 fallback 或 quota。
3. 新分析顯示與存檔都使用校準後分數；既有本地歷史不批次重寫，避免無法還原的資料遷移。

**驗證**: 純函式測試鎖定 82 → 74、65 → 59、1 → 1、0 → 0、100 → 90；三條 analyze 完成路徑共用 `postProcessAnalysisResult`。

## ADR #27 — [2026-07-17] OCR 每次開啟重播滑動教學，長等待顯示狀態串流

**狀態**: 🟢 Active — Eric 拍板作為 1.0.1 Build 333 起的 OCR 等待體驗（Build 332 誤由舊 main 建置）

**決定**:

1. OCR 確認視窗每次開啟 350ms 後，都自動播放一次「右滑→我說、左滑→她說」示範；不再因 device-level seen flag 變成只有首次可見。使用者開始滑動／編輯時立即取消，reduce-motion 維持靜態圖例。
2. OCR request 仍是單一 `recognizeOnly` HTTP 請求，不傳回中間文字或分析結果。Client progress stream 在長等待時依序切換「AI 讀取圖片」、「辨識訊息內容」、「校對說話者」、「整理辨識結果」，response 到達後取消所有後續 timer。
3. 這是等待狀態，不是偽造的精確百分比；不改 Edge schema、OCR prompt、quota、timeout 或解析結果。

**根因**: commit `774ff49f` 將原本每次開啟的動畫改為 device first-run only，所以不是動畫程式被刪除，而是看過一次後被永久抑制。

## ADR #28 — [2026-07-18] 除 Practice 外的客戶可見 Claude 主路徑統一 Sonnet 5

**狀態**: 🟢 Active — supersedes ADR #24 第 3 點；Practice 例外由 Eric 明確確認

**決定**:

1. Free／付費 Analyze、Opener、Coach／Follow-up、Keyboard、OCR／圖片分析，以及 quick／full 相容路徑的 production primary 全部使用 `claude-sonnet-5`。
2. Sonnet 5 request contract 必須同步處理：預設 thinking 明確關閉（或由特定 OCR contract 明確指定）、可見 text blocks 合併、`refusal`／`max_tokens`／`model_context_window_exceeded` fail closed，並以 request-level deadline 約束 repair／fallback 總等待。
3. `analyze-chat` 保留 `sonnet-5 → sonnet-4-6 → haiku`，但舊模型只處理 timeout、429、5xx 等真正上游中斷；模型已回覆但截斷、拒答或 context window 不足時不得藉 fallback 改變語意或誤扣額。
4. Practice 不改主路由，仍是 DeepSeek-first；依 tier 決定的 Claude failover／reviewer 維持既有行為。測試用 forced model、歷史 logger model id 與 OCR benchmark 註解不構成 production primary。
5. 沒有 durable requestId＋原子 result replay 的一般分析／OCR 不做 client 背景自動重送；只有具該能力的 optimize-message 可沿用同一 requestId 自動重試。
6. Keyboard 使用 24 秒 request-entry deadline、20 秒 generation budget（含一次 repair）、4 秒 settlement reserve、30 秒 iOS client timeout與 45 秒 DB lease；只有確定 settlement 尚未開始的 failure 才 owner-bound release claim。
7. Sonnet 5 launch price 只到 2026-08-31。現有 `ai_logs` 尚未涵蓋 Coach／Follow-up／Keyboard token usage，管理端總成本會低估；補齊前不得宣稱成本 dashboard 完整。

**已知邊界**: Coach／Follow-up 尚未具 durable requestId／結果 replay；扣額完成後若 response 遺失，手動重送可能再扣。這是獨立 exactly-once 專案，不以本輪模型切換假裝解決。

**驗證**: Production route source audit；Analyze、Coach／Follow-up、Keyboard、Practice Edge 全套；Flutter full test／analyze；iOS Keyboard 最終仍需 TestFlight 真機驗證 timeout 與 same-request replay。

## ADR #29 — [2026-07-21] Coach 1:1 exactly-once 帳本沿用 ADR #22 範本，lease 唯一偏離改 90 秒

**狀態**: 🟢 Active — 教練統一案 Phase C

**決定**:

1. `coach_requests` 帳本與 claim/settle/release/cleanup RPC 結構 1:1 照抄 keyboard（ADR #22）；唯一參數性偏離＝DB lease 45s→**90s**，因 coach 生成含最多 3 次 attempt 重試（75s generation budget），45s lease 會在正常生成中被併發請求奪走。
2. `result_json` 狀態一致性 CHECK 不用 keyboard 的 `jsonb_build_object` 精確等於（coach card 15 欄位不可行），改**白名單減鍵法**：envelope 五鍵＋card 欄位逐鍵減除後必須等於 `'{}'::jsonb`；同組條件在表 CHECK 與 settle RPC 前置驗證各出現一次。
3. `requestId` 缺席（null/undefined）＝完全不觸帳本、今日路徑 byte-for-byte 不變；generation 層以選填 `settleResult` dep 注入，未注入即舊 deductCredit 路徑。
4. settlement 失敗（帶 code 的回應）絕不 release claim——commit 結果可能曖昧；只有已知 settle 前失敗（生成失敗等 500）才 owner-bound release。

**已知邊界**: input_hash canonical 只含 userId/userQuestion/sessionId/activeSessionTurns/forceAnswer/scopeKey/lifecyclePhase；recentMessages 等上下文欄位變動不觸發 mismatch（同題重問視為同 identity，設計取捨）。

**坑**: Postgres `+ -` 優先級高於 `->` 等具名運算子，`x -> 'card' - 'key'` 會解析成 `'card' - 'key'`（42725）；jsonb 取鍵後減鍵必先括號。deno 字串測試抓不到，真 PG 才爆。

**驗證**: deno coach-chat 132 綠；Phase B vs HEAD byte-identity（generation 六 fixture＋handler legacy 429）；prod live smoke 五態（fresh／replay 同 generatedAt／mismatch 409／legacy 200／streaming 恰一 done）；Codex adversarial 審查另記。

---

## ADR #30 — [2026-07-21] Release preflight 不再要求手動 bump pubspec build 號

**狀態**: 🟢 Active

**背景**: 「Release to App Stores」實際打包以 `--build-number=github.run_number` 蓋號，pubspec 的 `+N` 從未被 release 流程讀取；但舊 preflight 要求 pubspec 版本 byte-equal `APP_VERSION+run_number`，導致每次手動觸發前都得先 bump 一個 commit，忘了就紅（run #339 即此因）。Eric 的使用習慣是隨時手動觸發，此檢查只剩絆腳石。

**決定**: preflight 改為只驗 pubspec 版本**前段**（marketing version，如 `1.0.1`）等於 workflow `env.APP_VERSION`；build 號完全交給 run_number（單調遞增，不會倒退或撞號）。pubspec `+N` 自此與 release 無關，任何 main 上的 ref 隨按隨過。

**保留的守門**: 版本前段不一致仍紅——升版時 `release.yml` 的 `APP_VERSION` 與 pubspec 前段必須一起改，防止用舊 ref 誤發新版號（原「stale source」守門的真正價值所在）。

**影響**: TestFlight build 號中間會有空洞（失敗的 run 也吃編號），正常現象非事故。

---

## ADR #31 — [2026-07-24] Opener Free 解鎖三型（contract v2）＋新話題破冰腦力（固定 3 則、exactly-once）

**狀態**: 🟢 Active — 實作完成，待 Codex 審查與部署；決定 2 的「Free 由 server 投影只回最推薦一題」由 ADR #52 取代（提案，Eric 核可後生效）

**取代**: ADR #7 條目 4「Free 只有延展」的 Opener 部分（analyze 的 Free 兩型維持 2026-07-17 決定不變）。

**決定**:

1. **Opener contract v2**：新 App request 帶 `openerContractVersion: 2`，Free 恰好解鎖 `extend`／`humor`／`tease`、鎖 `resonate`／`coldRead`；缺席／`1` 視為 v1（舊 App Free 維持 legacy `extend` 單卡），非法型別在 rate limit／模型／扣費前 400。模型仍固定產五種，差異只在 server 權益投影；v2 成功前先過五種 completeness gate（一次既有 format repair，仍不全 502 不扣）。response 帶 server 權威 `access` metadata，client 不得只靠卡數猜 tier；舊 cache 讀取時依現行權益重投影，無 Hive migration。
2. **新話題（`mode: new_topic`）**：素材＝對象作戰板＋關於我＋情境 enum（`went_cold/after_date/stuck/warm_up`，無自由輸入），至少一類非空否則 422 不扣。模型恰好五題（direction/openingLine/whyItWorks/nextMove），恰一題推薦；成功固定扣 3 則。所有 tier 都生成五題，Free 由 server 投影只回最推薦一題（另四題文字不出 server、不入帳本）。限流 scope `new_topic`＝3/分、30/日。
3. **Exactly-once**：`new_topic_requests` 帳本沿用 ADR #22 範本（claim/lease/settle/replay、server-keyed HMAC `NEW_TOPIC_REPLAY_HMAC_KEY`、24h window）；參數性偏離＝lease 65 秒（45s generation deadline＋5s settlement reserve）、固定 cost 3。settle 同 transaction 扣額＋落結果；transport 結果不明絕不 release；handler 永遠回 settlement stored result。
4. **成本**: Opener Free 1→3 型不增模型 token 成本（本來就產五種）；New Topic Free 也產五題是為了推薦題真實且付費品質一致。

**坑**: contract version 不入 opener input hash（同輸入跨版本重試仍 dedup）；`MODEL_RATE_LIMITED` 429 永不帶 quota keys（防誤開 paywall）；Free v2 之後「任何 non-extend 內容＝paid」的 client 判定失效，legacy fallback 只能看 paid-only keys（`resonate`/`coldRead`）。

**驗證**: analyze-chat Deno 全套 710 綠＋new_topic payload/billing/prompt/source 41 綠；Flutter opener 97＋new_topic 44＋UI 契約測試綠；部署閘門＝Codex APPROVED 後 apply_migration→設 secret→單獨部署 analyze-chat。

---

## ADR #32 — [2026-07-31] 章節排版分兩套：成為獎賞走 spine，終極指引維持 framed

**狀態**: 🟢 Active — 實作完成，待真機 dogfood

**背景**: 夥伴 2026-07-31 回饋《成為獎賞》「跟終極指引最初版一樣不易閱讀」，並另做了一份單檔 HTML 版（`github.com/chiang53610-droid/chris-lesson-`，`2393b3d`）。量到的成因不是文字量而是有框線元件密度：終極指引四冊每章 1.0／2.0／3.2／3.6 個，成為獎賞三冊 4.7／4.5／2.8；callout 從四冊合計 9 個跳到三冊 34 個。夥伴自己那版把重點做成 `border-left` 色條而不是整框，同一屏的框線量差好幾倍。2026-07-26 那輪（`1d0c8736`／`30570d5d`／`ddfabe79`）刻意留下「卡片密度」與「章節導覽」兩刀等他看過新版再決定——這次的回饋就是那兩刀的觸發條件。

**決定**:

1. **排版綁單元，不綁書、不進內容 JSON**：新增 `EbookReadingLayout{framed, spine}`，由 `EbookUnit.readingLayout` 決定。`ultimateGuide` → `framed`（Eric 2026-07-31 拍板：終極指引不動），`becomeThePrize` → `spine`。寫在 domain 而不是內容檔，內容誤改不會換掉整本排版，新增書也不會漏宣告。
2. **spine 的視覺**：callout 與 comparison 從「10% 底色＋整圈外框＋18 圓角」改成左側 3px 色條、不上底色、不畫外框；tone 的文字 kicker 一律保留，圖示在 spine 下省略（色條已經在講 tone）。
3. **`warning` 與 `safety` 在 spine 下維持整框**：內容不變量測試要求含守門詞的章節必須有這兩型 callout，把它們降到跟「原理」「今天帶走」同重，等於只剩測試層還在守紅線。
4. **章節列兩個單元都有**：閱讀器頂部加橫捲、可點跳的章號列（已完成／目前／未解鎖三態），跳章不寫完成度、但仍更新續讀位置；有章節列時移除重複的「閱讀位置」那一行。**導覽不分單元**——Eric 2026-07-31：只給新單元會讓同一個閱讀器在不同書之間長得不一樣。分單元的只有內文色條排版，那是內容密度問題。只有一章的書不長章節列。
5. **內容一個字不改**：Eric 拍板 2026-07-26 收斂過的內容維持原狀，這一刀只動排版。

**效果**: 成為獎賞三冊的有框線元件密度從每章 4.7／4.5／2.8 降到 2.3／2.0／1.3，回到終極指引的區間內。

**驗證**: `flutter analyze lib test` 0 issue；學習模組 238 綠（新增 13 條：spine 只剩左側色條、warning／safety 仍整框、七種 tone 文字標籤都在、spine 下 320px + 2.0 字級不 overflow、章節列點跳／不誤記完成／兩個單元都有／單章書不長列）；`ebook_essential_unit_test` 新增一條擋「順手把 spine 套到全部」；視覺證據 `test/visual_proof/ebook_reading_layout_proof_test.dart`（正式 widget + 正式 JSON，輸出 `build/visual_proof/ebook_layout_*.png`）。

---

## ADR #33 — [2026-08-01] 訪客額度 3→30 並綁裝置（Keychain 訪客 session 復活）

**狀態**: ⚫ Superseded by ADR #34 — 訪客模式已整個移除

**背景**: Eric 真機 dogfood 批 B 後拍板：訪客 3 則連一次截圖分析（扣 5 則）都不夠，體驗不到產品就撞註冊卡；同時「刪 app 重裝」會拿到全新匿名帳號、無限重領額度。

**決定**:

1. **訪客總量 3→30**（對齊 free 月額度）。總量制不變：不按月重置、單池不分日/月、429 導註冊。單源 `_shared/quota.ts` `GUEST_TOTAL_LIMIT`，client `AppConstants.guestTotalLimit` 只是鏡像。
2. **註冊沿用剩餘額度**：本來就成立（linking 保同 uid＋同 subscriptions row），不需改動；註冊後 `is_anonymous=false`、月重置恢復，「註冊解鎖每月 30 則」文案仍準確。
3. **綁裝置走純 client Keychain，不上傳 device id**（避免動 App Store 隱私申報）：`GuestSessionVault` 把匿名 refresh token 鏡存 `flutter_secure_storage`（iOS 刪 app 重裝仍在）；點「先逛逛」先 `setSession` 復活舊訪客帳號（同額度同紀錄），失敗才開新匿名帳號。匿名 token 每次換發跟寫；出現非匿名 session 即清 vault。
4. **已知接受風險**：(a) 訪客「登出」會 revoke token，等於棄帳號重來可重領 30 則——有「無法再找回」警語擋著，與 free 換 email 開新帳的摩擦相當，不另擋；(b) Android secure storage 不跨重裝存活，綁定實質只保 iOS（現階段目標機）；(c) crash 恰卡在 token 換發與跟寫之間會令 vault 一代 stale → 復活失敗退回新帳號（機率極低，等同舊行為）；(d) GLM P2-5：linking 完成到 vault 清除之間被 kill，殘留舊匿名 token 重裝後觸發 GoTrue reuse detection，理論上可波及已轉正帳號的 token family——vault 寫入串行化後殘窗僅毫秒級，接受。
5. **雙審審修（Grok 主審＋GLM 證偽，皆 APPROVED_WITH_FINDINGS）**：F1/P2-2 vault 寫入串行化（op 佇列，杜絕舊 token 慢寫超車）；F2/P2-1 復活到非匿名帳號→退出＋清 vault＋開新匿名帳（「先逛逛」絕不悄悄進正式帳）；GLM P1 只有 4xx AuthException 才視為 token 死亡（清 vault 開新帳），retryable／5xx／非 Auth 例外一律外拋保 vault，網路瞬斷不再永久擊穿綁定；F3/P2-4 vault 註解對齊登出真實語意；F4 clear 失敗仍歸零去重快取；F5/P2-3 狀態機抽成 GuestSignInFlow 補 17 條單元測試。

**驗證**: `_shared` Deno 46 綠；subscription/quota strip client 測試 29 綠；`guest_session_vault_test` 6 綠；analyze 0 issue。E2E 綁裝置行為（刪 app 重裝→額度不重置）留真機 dogfood。

---

## ADR #34 — [2026-08-01] 移除訪客模式（推翻 ADR #33／批 B）

**狀態**: 🟢 Active

**背景**: 批 B 訪客模式上線當天，Eric/Bruce 內測討論訪客額度與註冊誘因（送 10 則、C1/C2 等方案）後，Bruce 定調「免費額度是製造稀缺的工具，不付錢的再多送也不會付；Apple 登入幾秒就能註冊，不需要訪客模式降門檻」。Eric 拍板整個移除，相關額度討論全部作廢。

**決定**:

1. **client 入口與訪客 UI 全拆**：登入頁「先逛逛」、`/register` 路由與 RegisterScreen、GuestSessionVault／GuestSignInFlow、identity linking（linkWithApple/Google、registerGuestWithEmail）、SubscriptionState.isGuest 與所有訪客文案分支、funnel 三事件（guest_mode_enter／guest_register_view／guest_register_success）。
2. **server 匿名分支全拆**：`_shared/quota.ts` 的 GUEST_TOTAL_LIMIT／isAnonymousAuthUser／noResetResult 與六支 Edge function 的 anonymous 路徑；`prepare_practice_subscription_usage` 以 migration 20260801150000 還原無條件歸零。
3. **auth 設定關閉**：`enable_anonymous_sign_ins=false`、`enable_manual_linking=false`（config.toml＋prod Management API）；prod 既有匿名測試帳號刪除（Eric 授權，內測階段僅 Eric/Bruce 資料）。
4. **不可回退的殘留**：`20260801130000` 的 `public.users.email DROP NOT NULL` 保留不回收（歷史 row email 可為 NULL，加回 NOT NULL 會炸；且欄位寬鬆無害）。
5. **已知取捨**: 已發出的 TestFlight build（378/379）仍有「先逛逛」按鈕，旗標關閉後點擊會失敗——內測階段接受，正式上架 build 不含該入口。

**驗證**: Deno 2375 綠（含新 source 鎖：analyze-chat 無 anonymous 殘留、migration 還原斷言）；Dart analyze 0 issue＋全套綠；prod 收尾（旗標／刪帳號／migration）見部署紀錄。

---

## ADR #35 — [2026-08-02] 抽卡獎勵改造：free 每日抽移除，改起步清單一次性贈抽（A 案）

**狀態**: 🟢 Active — 2026-10-27 補訂：免費帳號的發放時機改成第一次進練習室（見決定 7）；2026-11-03 付費方案的每日次數與加抽規則由 ADR #60 取代

**背景**: 承 ADR #34（訪客拆除）同一輪討論：Bruce 主張免費額度製造稀缺。Eric 拍板 A 案——free 的每日免費翻牌 1 次砍掉；改為「起步清單全完成 → 一次性贈抽」，全 tier 皆可領一次；**starter 每日 3／essential 每日 5 保留**（訂閱權益；2026-11-03 由 ADR #60 取代：Starter 1／Essential 2），付費加抽（5 則/次）不動（2026-11-03 由 ADR #60 取代：Starter 取消加抽、扣額度要使用者同意）。

**決定**:

1. Server 真相源：`PRACTICE_DRAW_FREE_ALLOWANCE.free = 0`；新表 `practice_draw_bonuses`（migration 20260802100000，一人一列＝終身一次、RLS service-role only）。grant 走 practice-chat 新 mode `grant_onboarding_draw_bonus`（upsert ignoreDuplicates 冪等）。
2. **懶消耗**：Edge 對未消耗贈抽把免費額度 +1；抽出 cost=0 且本窗免費數「超過 tier 額度」那次才標 `consumed_at`（tier 額度夠用時不動贈抽，對用戶最有利）。標記失敗只 log——自癒且風險封頂一抽。查詢失敗 fail-closed 無贈抽，絕不擋正常抽卡。
3. Grant 由 client 在起步清單全完成時 best-effort 觸發（清單訊號在本機、server 不驗證）；濫用面封頂每帳號一抽，接受。Android 完成該平台可見項（2 項）即送；老用戶一視同仁補領。
4. UI：清單全完成 → 卡片變身領獎卡（`OnboardingDrawRewardCard`），CTA 導 /practice-collection。**2026-08-02 丙案補訂（Eric 真機 dogfood 後拍板）**：卡片收起與贈抽消耗脫鉤——點過「去抽卡」回首頁即以 per-uid 本機旗標永久收起（全 tier 行為一致，不再需要抽滿 tier 額度＋1 才消失）；贈抽本身維持懶消耗，付費 tier 的 +1 默默留在額度裡自動兌現。文案分身份：free「送你一次免費抽卡」／付費「加送你 1 次翻牌機會＋已加進你的翻牌額度」。已否決：付費首抽即消耗（獎勵變假）、首頁常駐練習室入口（學習頁大卡已是常駐入口，等 funnel 數據再議）。
5. 文案誠實化：「每日翻牌／每日登入解鎖新女孩」等字樣改 tier-aware——free 顯示無「每日」版本，付費 tier 維持原文。
6. 原每日抽規格文件（2026-06-26-practice-card-draw-design.md）的 Free 1/日條目由本 ADR 取代。
7. **2026-10-27 補訂（Onboarding 第 1 步，決策 C）**：免費帳號的觸發點由「起步清單全完成」改為「免費帳號第一次進練習室」。原因：還沒有對象的新用戶照教練指示按翻牌會直接撞付費頁（免費每日 0 次，贈抽要先完成清單，清單又要先做過一次分析或練習）。做法：角色圖鑑（`PracticeCollectionScreen`）進場時，免費帳號而且圖鑑確定一張都沒有，就呼叫同一個 `grant_onboarding_draw_bonus` 先把贈抽發下去；onboarding「還沒，先去練習」、首頁「先去練習室熱身」、學習頁練習室卡、起步清單「去抽卡」四個入口都走到這一頁，所以發在畫面本身。發放失敗吞掉，按翻牌照舊 402 → 付費頁。發放還在路上時按翻牌，翻牌鈕先轉圈等它（最多 10 秒）再送出；萬一 402 先回、首抽後到，額度補水看到還有免費翻牌就解除 402 的鎖（Codex 主審第 1 輪 P2）。伺服器、懶消耗、一人一列都不變，濫用面仍封頂每帳號一抽；付費帳號照舊由起步清單領；領獎卡邏輯不動（贈抽已用掉就收）。免費帳號的額度列寫「免費首抽 剩 N 次」，不寫「今日」（呼應決定 5）。依據：Eric 2026-10-27「全部都做 照夥伴預設 開工」（夥伴 onboarding 實作規格的建議 C）。

**驗證**: practice-chat Deno 1074 綠（含贈抽六條新測）；practice widget 184 綠；checklist 領獎卡兩態入測；Codex 雙審見部署紀錄。

---

## ADR #36 — [2026-08-02] 聊天測驗內容重做：四關等量 15 題（推翻「免費關 10／付費關 6–8」）

**狀態**: 🟢 Active

**背景**: 夥伴依男女心理學與社交力學重做第 1 期題庫，出兩份設計文件（`docs/plans/2026-08-02-chat-quiz-1-1-content-redesign.md`、`docs/plans/2026-08-02-chat-quiz-1-2-2-1-2-2-content-redesign.md`）。診斷：原 31 題只有極少數合乎真實社交力學，其餘太「乾淨」、太教科書；其中 1-1 的 Q09（辭職唸書開場）要求陌生人剖析情緒，正好違反它自己深連的教材（第 1 冊第 4 章）對「開口成本要低」的定義，是客觀瑕疵而非主觀偏好。Eric 拍板照文件重做。

**決定**:

1. **四關等量 15 題、共 60 題**，推翻原本「免費櫥窗關 10 題密度最高、付費關 6–8 題」的前提。內容不變式測試改為每關固定 15。
2. **內容全面重寫**：每題鎖一個反直覺／常被誤讀的訊號（三燈長相、廢物測試、情緒 vs 字面、速度 vs 內容、合理化引擎、匱乏心態、張力型 vs 焦慮型波動、三死因、側面價值、回應性）；情境全面台灣化（Tinder／IG 限動／LINE 已讀），移除 Q09。
3. **正解位置刻意分散**，不再一律排第一個。連帶的鐵則：任何測試都不得再假設「第一個選項＝正解」，要從 catalog 查真實正解位置（`chat_quiz_proof_test.dart` 已改）。
4. **權限與取材不變**：1-1 free、其餘 premium；取材維持第 1–4 冊。設計文件提出的「為第 7 冊深料把某關升 essential」本次不做——那會動付費牆，需要另外拍板。
5. **全部題目 `revision` 升到 2**，舊作答紀錄自動失效需重答（沿用電子書 quiz 語意）。
6. 四關分工矩陣（1-1 讀燈／1-2 停損／2-1 死因／2-2 情緒開口）依設計文件第 7 節，避免重疊。

**驗證**: 內容不變式自檢（60 題、每關 15、每題 ≥3 選項恰好 1 正解、每選項有回饋、source 全部指向真章、免費關不取材第 5–7 冊、1-2 有停損正解、正解無操縱語彙、首末題非最難題型）全過；learning 單元＋widget 349 綠、chat quiz visual proof 6 綠、Dart analyze 0 issue、全套測試綠。

---

## ADR #37 — [2026-08-07] 刪帳號本地清理語意：維持裝置級全滅（clearAll）

**狀態**: 🟢 Active

**背景**: 2026-08-07 全專案稽核 #7 指出兩個問題：(1) 刪帳號的本地清理走 `StorageService.clearAll()`＝裝置級全滅，同一支手機曾登入過的其他帳號本地資料（對話、Partner、練習紀錄）一併陪葬；(2) 本地清理中若 App 被強殺，沒有重放標記，清理永遠不會完成，前用戶資料躺在裝置上等下一個帳號。

**決定**（Eric 拍板）:

1. **維持裝置級全滅**。理由：符合 Apple 帳號刪除審查精神、隱私上最乾淨、零新工程；產品形態一人一機一帳號，同機多帳號誤傷是幾乎不存在的情境。「改逐帳號清理」需為所有 box 補 owner scoping，工程量大、收益趨近零，已否決。
2. 強殺缺口由**重放標記**補上（commit 85944202）：遠端刪除成功即落 marker（存 SharedPreferences，活過 clearAll），本地清理完成才收走；App 啟動時 `AccountDeletionCleanup.replayIfNeeded()` 補完中斷的清理，失敗保留 marker 下次啟動再試。

**驗證**: marker 生命週期／重放順序／失敗保留 marker 單元測試 5 綠；settings_screen 刪帳號流程 widget 測試 27 綠（含清理在途 marker 必須仍在、重試成功才收 marker 兩條新斷言）。

## ADR #38 — [2026-08-07] 聊天測驗權限改制：access 只表達訂閱檔位，不由取材推導（推翻 ADR #36 時代的決定 5）

**狀態**: 🟢 Active

**背景**: 聊天測驗擴充案（5 新群 / 11 關 / 165 題）落地前，舊規則「一關的 access ＝ 取材書的最高層（取材第 5–7 冊 ⇒ 整關 essential）」有三個問題：(1) 免費關 1-1 早已是例外（宣告 free 卻取材 premium 第 2 冊），規則與現實不一致；(2) essential 關會被 `_visibleLevels` 對 Starter 完全隱藏，關號跳號；(3) 擴充後每關取材跨多冊，推導規則會把大半新關推成 essential，Premium 使用者可玩內容大縮水。

**決定**（Eric 拍板）:

1. **關卡 `access` 只表達「要不要訂閱才能玩這一關」**，由內容宣告，不由取材推導。新關一律宣告 `premium`，題目可自由取材第 1–7 冊。
2. **原理的付費保護交給電子書自己的 `EbookAccessGate`**：Starter 作答時拿得到 takeaway 一行判準，點「讀原理」深連進第 5–7 冊會撞 Essential 閘門——那是轉換路徑，不是外洩。代價（Eric 已知情接受）：Essential 的差異化從「這個概念」變成「這個概念的完整論述」。
3. **免費關紅線保留**：免費關清單由內容不變式測試逐關列舉（1-1；批 A 起加 3-1「場外」——三條底線不鎖付費牆），免費關每一題不得取材第 5–7 冊。（2026-11-04 補記：3-1 拿掉三條底線的題目；3-1 的題目可以取材第 1–7 冊，取材自第 2–7 冊的不放讀原理。見 ADR #61。）
4. `accessForLevel()`（取材推導函式）刪除；不變式測試「access ≥ 取材推導值」「取材 5–7 冊必須宣告 essential」兩條移除。
5. Paywall 比較表的測驗欄改為不寫死關數（「免費關卡／全部關卡」），擴充各批加關不再需要回頭改文案。

**退路**: 若 dogfood 顯示 takeaway 外洩實質傷害 Essential 轉換，改為新關不填第 5–7 冊的 `source`（題照出、無「讀原理」按鈕），其餘不動。

## ADR #39 — [2026-08-08] Game Mode onboarding：client 靜態教學文案可用原始術語

**狀態**: 🟢 Active

**背景**: Game Mode 機制層（五相 FSM／四變數／失敗診斷／Hint／拆盤）已完整，但沒有事前教學——使用者零框架知識進場，只能靠扣額度的 Hint 與局末拆盤被動學。本次補上一次性教學 Bottom Sheet＋對話內教練開場訊息（純 client 靜態文案＋UI）。

**決定**（Eric 拍板）:

1. 教學文案**教原始術語**（框架/推拉/篩選/DHV/可得性），並附 glossary 對照（框架→App 提示顯示「節奏與主見」、推拉→「輕鬆張力」、DHV→「生活樣本」、篩選→「互相合適度」），讓學到的原詞能接上 Hint 實際用語。
2. 此決策**只涉 client 靜態文案**：server 端 1.2 安全詞表與 `repairChineseJargon` 可見詞轉譯規則不變、範圍不擴大（Codex 審過的 hint/debrief 轉譯照舊）。
3. 文案仍禁用 1.3 明確剔除清單語言（物化、面試/職缺比喻、收割/攻克、壓迫語言），並保留低壓邊界句（「她說不，就是不」）。
4. 對話內教練泡泡為 **UI-only**：不進 `state.messages`、不進 API payload、不入庫，避免污染 AI context 與 session 還原。
5. 教學卡對 Free 帳號附一則訂閱鈎子（每日翻牌／續同一位為真實付費差異），不寫死各檔翻牌數字、不承諾 SR 機率，避免額度調整後文案漂移。

---

## ADR #40 — [2026-08-13] Game 解鎖條件放寬成「任何 SR 角色」（移除 server 端翻牌紀錄檢查）

**狀態**: 🟢 Active

**背景**: 原本 Game 要過兩道 server gate：`gameModeAllowedForProfile`（rarity=SR）＋ `gameModeUnlockedForUser`（`practice_profile_draw_events` 有該 user × profile 的翻牌紀錄）。Client 端 `canUseGameMode` 只看 rarity=SR，不問 server。兩邊不同源：圖鑑解鎖是**裝置本機** Hive 記錄、翻牌事件**綁帳號**，換帳號／刪帳號重建後本機必然比 server 新，UI 會開出一個點得下去卻永遠 403 的 Game，且該 403 沒對映、顯示「生成失敗了，再試一次」。2026-08-13 Eric 真機實證（Edge log `practice_chat_game_rejected_not_unlocked` × 4，`ai_logs` 無對應紀錄）。

**決定**（Eric 拍板）:

1. Game 解鎖條件＝**角色 rarity 是 SR**，就這樣。移除 `gameModeUnlockedForUser` 與 chat／hint／debrief 三處呼叫。
2. 「要抽到才遇得到 SR」由翻牌鏈路（`practice_profile_draw_events` 去重＋SR 翻牌券）本來就把關，server 不再重複檢查一次。SR 翻牌券的價值不變。
3. 保留 client 端對 403 `practice_game_sr_only` 的落地：標回未解鎖＋退回標準模式＋明確文案。放寬後唯一成因是舊版 App 的內建 catalog rarity 落後於 server，不得再混進 generic「生成失敗」。

**已知未解**: ~~圖鑑解鎖記錄仍是裝置本機且 `practiceCollectionProvider` 是 process 存活期常駐快取~~ → 同日由 ADR #41 收掉。

---

## ADR #41 — [2026-08-13] 角色圖鑑的真相源改成 server 的翻牌事件，砍掉裝置本機那份

**狀態**: 🟢 Active

**背景**: 圖鑑解鎖集合原本存在裝置本機（加密 settings box 的 `practice_collection_unlocked`，append-only），而且不只由翻牌寫入——「還原舊場／草稿」與「從圖鑑點進來」也會 seed。三個後果同時成立：(1) 集合跨帳號，登出換帳號後前一個人的收藏還在；(2) `practiceCollectionProvider` 是 process 存活期常駐快取，刪帳號的 `StorageService.clearAll()` 清得掉磁碟、清不掉 RAM，Eric 2026-08-13 實測刪完帳號「對話清掉但抽過的卡都還在」；(3) 集合裡會有從來沒抽過的人，正是 ADR #40 那個永遠 403 的 Game 的來源。

**決定**（Eric 拍板）:

1. **server 的 `practice_profile_draw_events` 是「翻到過誰」的唯一真相源**。新增唯讀 `mode: 'practice_collection'`（零 migration、不碰計費、無訂閱列不擋），client 直接讀它。
2. 刪掉 `PracticeCollectionStore` 整層與 `practice_collection_unlocked` key，client 不留任何本機副本。
3. `practiceCollectionProvider` 改成綁登入者的 `AsyncNotifier`：換帳號／登出即整份重建，未登入回空集合且不打 server。**登出／刪帳號後圖鑑自然是乾淨的，不需要任何 clearAll／invalidate 護欄。**
4. 只有**真的翻到牌**才樂觀 +1。還原舊場、草稿還原、從圖鑑點進來都不算解鎖。
5. 讀取失敗是 error 狀態、**不得謊報空圖鑑**：畫面顯示「連不上」＋重試，避免整片鎖卡被誤讀成收藏被清空。

**取捨**: 圖鑑頁多一個網路依賴。離線／失敗時不顯示舊快取（本機快取正是本案要移除的東西），改為明示狀態＋重試。

---

## ADR #42 — [2026-08-21] Android 首次上架測試採「付費補門檻＋台灣真實使用者驗品質」

**狀態**: 🟡 In progress（roundtable／規格／計畫已完成；Play 開發者帳戶設定與分段實作依獨立授權推進）

**背景**: 新建 Google Play 個人開發者帳號目前須先完成至少 12 名測試者連續 14 天的封閉測試，並由 Google 另行審查測試互動、回饋與正式版完備性。Roundtable 前 Eric 尚未確認可用的 Android 實機；VibeSync 又是繁中 AI dating coach，單靠海外泛用測試者無法驗證實際內容品質。2026-08-22 已確認一台 Android 15 實機可供 Wi-Fi 測試與裝置驗證。

**決定**（Eric 2026-08-21 記錄）:

1. Eric 先自行尋找幾位使用 Android 的台灣朋友，作為繁中內容、真實使用流程與在地體驗的主要測試者。
2. 若最後使用需履行封閉測試門檻的新個人帳號，將 Testers Community 付費方案列為補足人數與持續互動的備選；目前 Pro 標價 £16.99，依當日匯率及海外刷卡費暫估約 NT$750–780，實際購買前重新確認價格、條款與退款政策。
3. 付費測試服務只用於協調封閉測試人力，不取代 VibeSync 自有 QA。正式採用前須準備專用測試帳號、虛構聊天資料、AI 成本／額度護欄，且不得提供 Play Console 密碼、Google 主帳號、原始碼、API key、Supabase 管理權限或簽署金鑰。
4. Google 正式版權限申請須依真實紀錄作答，明確揭露付費測試來源；不得直接照抄第三方提供、可能淡化招募方式的制式答案。
5. Eric 已於 2026-08-21 明確授權 requirements roundtable，由 CC（Fable 5）與 Codex 完成盤點、Frozen Spec v1 與 Reviewed Plan v1；後續角色為 CC = code owner、Codex = main reviewer，P0 由 Codex 用白話逐步引導 Eric 完成 Android／Google 人工設定。實作與外部操作仍依後續的分段明確授權，不由文件本身自動放行。

**進度更新（2026-08-22）**: `VibeSync AI Studio` Personal 開發者帳戶已建立並完成註冊付款；身分文件正在由 Google 審核，Android 15 實體裝置驗證已完成，聯絡電話驗證須等待身分審核通過。Play App 尚未建立，封閉測試尚未啟動。

---

## ADR #43 — [2026-08-22] Android 備份與裝置轉移採 fail-closed：全域排除，不做選擇性備份

**狀態**: 🟢 Active

**背景**: Android 的 Auto Backup 與裝置間轉移（D2D）預設會把 app 資料帶進 Google 雲端備份或新手機。VibeSync 本機存有 auth token（flutter_secure_storage 的 sharedpref）、加密 Hive 的金鑰與聊天／分析資料、以及使用者匯入的聊天截圖；任何一項被還原到非預期裝置或殘留在雲端，都是隱私與帳號安全風險。AND-04（Slice 2）要求在首次 Android 上架前把政策定死。

**決定**:

1. **主閘**：manifest `android:allowBackup="false"`——整個 App 不參與 Auto Backup。
2. **第二道欄**：`backup_rules.xml`（Android 11-）與 `data_extraction_rules.xml`（Android 12+ 的 cloud-backup 與 device-transfer 兩區塊）把官方九個 domain（root／file／database／sharedpref／external／device_root／device_file／device_database／device_sharedpref）全域 exclude 且零 include。就算未來有人誤開 allowBackup，敏感資料仍不外洩。
3. **不做選擇性備份**：不維護「哪些檔案可以備份」的白名單。要新增任何可備份資料，必須先回到本 ADR 重新決策，不得只改 XML。
4. **驗證方式**：不使用已淘汰的 `adb backup` 當證據；靜態守門走 merged manifest 與契約測試，行為驗證走受支援的實機重裝／雲端還原／D2D 轉機路徑（步驟見 `docs/launch-readiness-checklist.md` §6）。OEM 轉移工具（如 Samsung Smart Switch）是否尊重宣告必須實機驗證，XML 只能證明我們宣告了什麼。
5. **容錯要求**：若任何路徑導致部分資料殘留（OEM 不尊重宣告），App 首啟必須走全新狀態或明確重登，不得 crash、不得顯示他人或舊帳號殘留內容。

**取捨**: 使用者換機後需要重新登入、聊天與分析資料不隨行——以現階段「本機是快取、server 與加密儲存是真相源」的架構，這是可接受的代價；比起任何 token 或聊天資料經雲端備份外洩，fail-closed 是唯一安全預設。

---

## ADR #44 — [2026-08-26] 開場救星交棒改為直接進「新增對象」，不再自動帶入開場白

**狀態**: 🟢 Active

**取代**: 「開場救星 →『接續開場』頁（`/new?source=opener`）自動把上一則開場白塞進『我說』」這條路徑。該頁與其帶入邏輯已整組移除，`/new` 只剩「手動輸入」一種樣貌。

**背景**: 舊路徑上「她回覆了，開始分析對話」會先進一個中繼頁：開場白已預先填進「我說」，使用者要在同一頁再打一次對話對象名稱，建立出來的是一段沒有對象卡的孤兒對話（預設名「開場草稿」）。對象記憶因此接不上——真正要承接後續分析的是對象卡，不是這段孤兒對話。

**決定**（Eric 2026-08-26）:

1. **未綁定對象**：CTA 直接進「新增對象」（`/partner/new`）。建立成功後 AddPartnerScreen 既有的 `pushReplacement('/partner/:id')` 把使用者送到新對象卡，對話從那裡的「+ 分析新片段」開始。
2. **已綁定對象**：一律落到那張對象卡，且堆疊上只有一張。
3. **導航機制＝先把堆疊收回首頁（`go('/')`），再推 handoff 目的地一頁**。不得改用「pop 回上一頁」或「pushReplacement 取代自己」來決定——進到開場救星的入口不只一個，用「誰在下面」判斷就會落在錯的頁（Eric-AI 2026-08-27 第二輪複審退回）：
   - 帶 `partnerId` 的入口有三個，都經由 `NewConversationSheet(partnerId)` push `/opener?partnerId=`：對象卡（FAB／空狀態）、分析頁 `AnalysisScreen`、封存頁 `PartnerAnalysisArchiveScreen`。pop 一層會回到分析頁或封存頁。
   - 未綁定的入口有兩個：首頁 `HomeFeatureEntries`、文章頁 `ArticleDetailScreen`。只 replace 掉開場救星的話，文章頁仍留在下面。
4. **返回路徑**：五個入口與深連結都落在同一個結果——對象卡（未綁定則是新增對象頁，建立後由 AddPartnerScreen 自己 `pushReplacement` 成對象卡）在上、首頁在下。按返回回首頁，不會再撞見開場救星、舊分析頁、封存頁或文章頁。
5. **不再自動帶入開場白**：使用者自己把送出的那句與她的回覆一起貼進對象卡。開場白仍留在本機草稿（「最近開場草稿」可回看），CTA 只在草稿上蓋「已接續」章。
6. **latest 槽位停止服務帶入**：`OpenerResultCacheService` 的 `saveLatest`／`loadLatestForScope` 只剩 `saveDraft` 在寫，UI 不再讀。API 保留（仍有單元測試覆蓋），但不得再拿它做「自動帶入下一頁」——要恢復帶入必須先回到本 ADR 重新決策。

**取捨**: 使用者多了一次貼上的動作，換到的是每段互動從一開始就掛在對象卡底下、接得上對象記憶；也避免「開場草稿」這種沒有對象的孤兒對話持續產生。收回首頁會丟掉使用者原本的返回路徑（例如從分析頁或文章頁進來的那一段）——這是為了讓五個入口有同一個可預期的終點而付的代價；按下這顆 CTA 代表開場那一段已經結束，接下來的動線屬於對象卡。

**守門**: `test/widget/features/opener/opening_rescue_handoff_navigation_test.dart`（真 GoRouter＋真路由形狀＋真的 `navigateToHandoff`：上面列的五個入口與深連結**各一條**，逐條驗唯一一張對象卡、舊頁全清、返回回首頁）、`test/lint/opener_handoff_cta_wiring_guard_test.dart`（CTA 真的接到 `navigateToHandoff`；`navigateToHandoff` 內必須有 `go('/')`、不得出現 `canPop`；`handoffLocationFor` 只能由 `navigateToHandoff` 使用）、`test/unit/features/opener/presentation/opening_rescue_handoff_location_test.dart`（handoff 目的地網址）、`test/widget/screens/new_conversation_screen_test.dart`（「接續開場」頁已移除的防迴歸）。

**測試邊界（誠實話）**: 返回堆疊測試的 `/opener` 掛的是 stub。真畫面要按到 CTA 得先種草稿、按「回看」，而 CTA 會觸發一筆 Hive 寫入；那筆真磁碟 I/O 在 testWidgets 的 fake-async zone 裡收不掉，實測會讓整支測試卡死到 10 分鐘 timeout（run 33027317044）。因此「按下去堆疊變成什麼」由 widget test 驗，「那顆按鈕真的接到 navigateToHandoff」由靜態守門驗，兩者合起來才涵蓋完整路徑。

---

## ADR #45 — [2026-09-03] 電子書內容優化：正式 JSON 成為文案真源、轉換器降為候選匯入、跨冊教學契約進稽核

**狀態**: 🟢 Active — 2026-09-03 隨 PR #61 合併生效。決定 6 的第 5 節 5.1、5.3–5.7 由 ADR #56 修訂（2026-10-13）。

**擴充**: ADR #32 決定 5「內容一個字不改」。那一條是 2026-07-31 排版調整那一刀的範圍限制，不是永久禁止內容改善；本 ADR 開啟新的內容優化專案。

**背景**: 2026-09-02 的可讀性研究與 2026-09-03 整合後的最終實作計劃（`docs/plans/2026-09-03-ebook-copy-readability-final-implementation-plan.md`）指出七冊 39 章有四層債：終極指引四冊由夥伴 HTML 機械轉入，留下 1,169 個半形標點、70 個「｜」管線表格、遺失的小節標題與原課本指涉；成為獎賞三冊段落過長、一個欄位塞多段、對照沒用 comparison 區塊；四冊說明段用語偏學術；跨冊的邀約、拒絕、回覆速度、爭執與「測試」規則互相矛盾。同時 `tools/content/README.md` 寫著四冊 JSON 是產生出來的、builder 會直接覆寫正式資產——一旦開始手改內容就是雙真源，重跑一次全部消失。

**決定**:

1. **新的內容優化專案**，分八個工作包（0 真源與稽核骨架、1 標點、2 四冊結構、3 三冊降密度、4 P0 跨冊規則、5 四冊口語化、6 三冊口吻與比喻、7 入口與章名），一包一個 PR，先 0 再 1 → 7。
2. **`assets/learning/ebooks/*.json` 是產品文案的唯一真源。** `tools/content` 的轉換器降為候選匯入工具：預設輸出 `build/ebook_import_candidate/`；輸出路徑落在正式資產目錄（含子目錄）一律失敗，沒有旗標可以繞過；候選檔用 `compare_ebook_import.py` 依穩定 id 比對後由人合併。夥伴來源只在 `partner_guide_source_manifest.json` 留 digest、版本標記與切換當下四份正式檔的 SHA-256。
3. **Eric 擁有產品語氣與跨冊規則的最終決策。**
4. **Bruce 校對第 1–4 冊**的改寫是否保留原教學意圖；校對的是意思，不是逐個標點。
5. **第 5–7 冊**可依計劃直接做產品文案編輯。
6. **計劃第 5 節的 11 條 P0 canonical rules 是跨冊契約**，日後新增教材也必須遵守；`audit_ebook_copy.py` 以 R12（禁用詞）與 R13（定稿句必須存在）守門，工作包 4 落地前這兩條的缺漏記在 baseline 裡。
7. **`contentVersion`**：純排版／標點／結構重排不升；教學語意改變才升（第 2、4、5、6、7 冊預計各升一版）。`contentVersionSeen` 只記錄不清進度，進度由 stable id 與 `quizRevision` 保護；工作包 4–6 升版時要同步加「升版不清進度」測試。
8. **CI 棘輪**：`audit_ebook_copy.py --baseline tools/content/audit_baseline.json` 只擋 baseline 以外的新發現；每個工作包修掉一批後用 `--write-baseline` 縮小 baseline，不得手動加項目。具名例外進 `audit_allowlist.json`，每筆附 `rule`、`id`、`reason`；不允許整本書或整條規則的例外。

**不動**: 書、章、條目、crossRef 的穩定 id；免費／試讀／Premium／Essential 權限；framed／spine 排版與 warning／safety 整框；Edge、AI prompt、付費牆、發行流程；書架大標「高階互動指南」與副標「系統化實戰教材」（2026-08-09 拍板）。

**驗證**: `python3 -m unittest discover -s tools/content/tests`；`python3 tools/content/audit_ebook_copy.py --baseline tools/content/audit_baseline.json`；工作包 0 不改任何使用者文案，Flutter 學習模組測試不受影響。基準數字見 `docs/reviews/2026-09-03-ebook-copy-audit-baseline.md`。

---

## ADR #46 — [2026-09-17] 夜市實戰影片改為「第一段免費、停點之後 Essential 專屬」，復盤全段一併收回

**狀態**: 🟢 Active — `feature/night-market-choice-paywall` 分支（基準含 main #73 `9755637b`），待 Eric review／雙審後合併；已經過一輪跨模型 review（BLOCK→修正，見下方「審查修正」）

**背景**: 夜市實戰影片原本全段免費（S1–S3 三段影片＋完整復盤），與電子書、聊天測驗等付費內容的訂閱邊界不一致。規格草稿（`docs/plans` 外部附件，2026-09-16）提案在第一停點（`s1_notice`）之後收回，但把復盤頁的閘門留給「另案」。Eric 在交辦本次實作時明確擴大範圍：復盤不能只靠隱藏入口按鈕，因為復盤頁本身（對話逐字稿、片段拆解、片段回看）就是 S2／S3 內容的完整文字與影像重現，不擋復盤等於免費使用者換一個入口就拿到全部付費內容。

**決定**:

1. **權限宣告在劇本資料，不由畫面推導**：`NightMarketBeat.access` 重用電子書／聊天測驗既有的 `EbookAccess` 三態枚舉與 `chat_quiz_access.gateFor`，不新增訂閱資料來源、不新增第二套權限判斷；`s1_notice` 為 `free`，`s2_opening_to_craft`／`s3_lifehook_to_end` 為 `essential`（同 ADR #38 精神：access 只表達訂閱檔位，不由取材推導）。
2. **Starter 與 Free 待遇相同**：essential 只認 `isEssential`，不得照抄 `isPremium`（ebook／聊天測驗已各踩過一次的陷阱，見 `chat_quiz_access.dart`）。
3. **第一停點點任一選項（含非主線、會先看到教練卡的那個選項）直接開付費牆**，不顯示教練卡、不載入 S2；選擇卡在鎖定時顯示「接下來的段落是 Essential 方案內容」小字。
4. **解鎖後立即從 S1 重播**（不回開始封面），重播到第一停點後照原流程自動續播，全程不再彈第二次付費牆。
5. **復盤全段收回，不只是入口按鈕**：入口卡「查看復盤」與播放完成後的自然復盤入口共用同一道 Essential 閘門；未放行時開付費牆，取消或仍未解鎖則停留在原處，不進入復盤（片段回看、知識詳解等復盤內部的子頁面因此也一併保護，因為它們只能從復盤頁本身導航進入）。復盤教材、影片、字幕、既有教學內容與播放器體驗本身不改。
6. **付款後的權限判斷以刷新後的真實訂閱狀態為準，不是付費牆回傳的字串**：`resolveNightMarketEssentialUnlock`（`night_market_essential_gate.dart`）付費牆關閉後依序 `forceSyncTier` → `refresh` → 重查 `gateFor`。若這樣仍未放行且 pop 值為 `essential`，改呼叫 `SubscriptionNotifier.adoptRevenueCatTierIfHigher()`（本次新增，見下方審查修正 R2）直接問 RevenueCat 本機的授權快取，只在確認的檔位比現在高時才寫回真正的訂閱狀態；RevenueCat 也不確認時一樣不放行，不會憑 pop 字串本身就發權限，也不會建立任何獨立於真正訂閱狀態之外的旗標。因為結果寫回的是真正的訂閱狀態，下一次任何門檻都會直接讀到，不會在下一次選擇時再度被擋（附件示意碼的已知缺口）。同步流程中每個 await 後都重查登入帳號 id 是否改變，帳號不一致就視為未解鎖。
7. **重入防護涵蓋「開付費牆→回來→同步／刷新→重播或進復盤」整段**，以呼叫端自己持有的旗標在 `finally` 一次釋放，不在拿到 pop 值當下就提早解鎖。
8. **付費牆比較表新增「夜市實戰影片」列**（Free／Starter「第一段」，Essential「完整流程＋復盤」），文案與實際權益一致。
9. **不動**：額度、Edge Function、migration；漏斗埋點另案（`night_market_paywall_shown`／`night_market_unlock_restart` 需同批改 client 字典、Edge `funnel_utils.ts`、`docs/integrations/funnel-events-v1.md` 三層，屬 Edge 變更，不併入本次）。

**審查修正**（跨模型 review 第一輪 BLOCK，2026-09-17）：

- **R1 帳號來源改真 reactive**：`nightMarketAccountIdProvider` 原本是沒有 reactive dependency 的普通 `Provider<String?>`，內部直接呼叫靜態 getter，等於算一次快取一輩子，帳號一致性檢查形同虛設；改成 `StreamProvider<String?>` 跟 `SupabaseService.authStateChanges`，並讀 `.future` 而不是 `.value`（這個 provider 通常在付費牆流程第一次被讀到，`.value` 在 stream 還沒送出第一個事件前是 null，會把「還沒到」誤判成「換人了」——這是修正過程中新發現的 cold-start race，不是原本已知的洞）。寫入前的帳號一致性另在 `SubscriptionNotifier._syncSubscriptionViaEdgeFunction` 加 `subscriptionSyncStillAppliesToAccount` 檢查，不能只在外層 await 結束後才發現切帳、內部早就寫進 `SubscriptionState`／`UsageService`。
- **R2 真正的復原，不是呼叫既有函式就算數**：既有 `syncWithRevenueCat()` 的 `syncedTier ?? rcTier` 只在伺服器呼叫「失敗」時才信任 RevenueCat；若伺服器「成功」回應但回應本身是 webhook 還沒追上的舊 tier，會被整段當真並蓋掉更新的 RevenueCat 本機讀值。新增單向的 `adoptRevenueCatTierIfHigher()`：只在 RevenueCat 本機讀值的檔位排名高於目前檔位時才採用並寫回（`shouldAdoptRevenueCatTier`，`@visibleForTesting` 純函式），永遠不會拿它去降級——真正的撤銷／到期／降級仍交給既有 `syncWithRevenueCat`／`_loadSubscription` 的例行同步。夜市的復原步驟改呼叫這個新函式，不再呼叫 `syncWithRevenueCat()`。仍無法確認時顯示「已收到購買，正在確認中，請稍後再試一次」，不當成取消後再導購。
- **R3 通過閘門不等於之後仍有權限**：教練卡「知道了」與 S3 播完建立完整復盤，原本都不重查閘門（只在「選擇當下」查過一次）。抽出共用的 `_withEssentialGate`，三個進入點（選項、知道了、S3 完播）都在**實際進入內容的當下**重新查一次；教練卡顯示後降級再按知道了、S3 播完前失去授權，都會改開付費牆，不建立受限內容。
- **R4 重入防護要在最外層**：`_choose()` 原本只在 `locked` 分支裡查旗標；provider 在同步途中變成 allowed 時，第二次點擊會繞過旗標直接續播或開教練卡，跟稍後的 restart 交錯。旗標檢查移到 `_withEssentialGate` 最頂端，任何進入點在旗標為真時一律先擋下，不看當下的 gate 結果。
- 四項修正都先寫在舊實作下會失敗的回歸測試，確認真的會失敗後才動正式程式碼，再確認測試轉綠（R1／R3／R4 已用還原正式碼＋跑測試的方式實測驗證；R2 的新函式沒有既有可失敗的舊實作可比對，改以純函式單元測試覆蓋決策邏輯）。

**測試**: `test/unit/features/night_market/data/night_market_story_test.dart`（beat access 宣告＋isPremium／isEssential 陷阱守門）、`test/unit/features/subscription/data/subscription_sync_integrity_test.dart`（R1/R2 純函式：帳號一致性、單向採用 RevenueCat 較高檔位）、`test/widget/features/night_market/night_market_screen_test.dart`／`night_market_entry_card_test.dart`（Free／Starter／resolving／unavailable／解鎖重播／Starter 購買仍鎖／同步失敗但 RevenueCat 確認會持久解鎖／同步與 RevenueCat 都無法確認則維持鎖定／帳號中途切換不套用／中途離頁不炸／教練卡與 S3 完播前失去授權會重新擋／Completer 控制的完整回合重入競態）、`test/widget/screens/paywall_screen_test.dart`（比較表新列）。共用鷹架：`test/helpers/night_market_paywall_harness.dart`（帳號來源改用真的 `StreamController`，不再是側門 `StateProvider`）。

**補充（2026-10-28）：學習頁的「查看復盤」要先看完影片**。Eric 原話「現在只有我跟夥伴 那改吧 照預設」：這個帳號在這支手機上把影片看完過一次（最後一段播完、真的進到復盤那一刻），「查看復盤」才往下走上面第 5 點的 Essential 閘門；沒看完時按鈕寫「看完影片解鎖復盤」，點了只提示「先把影片看完，復盤才會打開」並可直接去看影片，不開付費牆（沒有 Essential 的人看影片時，第一個停點就會遇到付費牆）。看完紀錄只存在這支手機的加密 settingsBox（key `night_market_watched_v1:<帳號 id>`，沒登入不寫），換手機或刪 App 重裝要再看一次；不動伺服器與資料庫。更新前看過的人沒有紀錄，要再看完一次（Eric 接受）。影片內的流程（每段播完才出選項、最後一段播完才進復盤、中途離開不記進度）不變。同日補主審殘餘風險（Eric「小風險也順便補起來」）：看完紀錄與進復盤都綁「這一輪是誰在看」，換帳號就從頭重播；最後的「重試」防重複按，進復盤前再確認畫面還停在最後一段播完；復盤頁綁打開它的帳號，帳號換了連同子頁整份退出，往章節、知識點、片段回看走也要是同一個人。

## ADR #47 — [2026-09-17] 開場救星兩段式：先分析、再讓用戶補充、按生成才扣費

**狀態**: 🟢 產品決策已採用（Eric 2026-09-17 交辦即採用附件 §17：分析不扣、首次可交付生成扣一般 3／既有條件 0、一局共三組、24h 固定保存），**實作待驗收** — 分支 `opener-two-stage`（基準 main `3134c513`）；第一～四輪獨立複核 BLOCK 後已修正、第五輪 `bf658fae` APPROVE_WITH_RISK（殘留 P2-R5-IO 另案，見複核包 §7 與仲裁佇列），產品程式凍結在 `bf658fae`；驗收：真 Postgres 並行 11/11 PASS（結案）、真模型一輪已跑（$3.634）**內容未過**→內容守門／推薦重排補修＋離線回放 97/97（複核包 §12–13），新 prompt 待一輪確認（估 $1.64，需另授權）；未 push、未部署、migration 未套 production；部署與付費真模型評估皆未授權。

**背景**: 現行 `mode: opener` 一次取得分析與五句，中間沒有讓用戶提供「他這次真正想聊什麼、他知道哪件截圖沒有的事」的停點；共鳴卡的第一人稱事實只認「關於我」風格設定，而 App 端 `buildForOpener` 固定回 null。附件《以用戶自己的想法為核心的完整實作報告》（2026-09-12）提出兩段式；Eric 2026-09-17 交辦實作並補充決策（見交辦第二節）。

**決定**（依交辦第二節）:

1. **兩段流程**：`mode: opener_analyze`（免費，只回分析、最多三個線索、最多一題、`firstGenerationCost` 報價 0 或 3）→ 用戶補充／略過 → `mode: opener_generate`（依伺服器快照＋本次回答生成）。`openerFlowVersion=1` 與 `openerContractVersion=2` 分開；舊 `mode: opener`、新話題 tab、舊草稿相容。
2. **三個識別碼**：`analysisRequestId`（按分析的操作，斷線重試沿用）、`sessionId`（伺服器發的一局）、`generationId`（按生成的操作；改回答或不改重抽都換新）。同 ID 不同輸入 RAISE `OPENER_OPERATION_INPUT_MISMATCH`。
3. **收費**：分析不扣；首次成功取得可交付結果才扣一般 3 則（符合既有「無圖＋無對方實質資料」客觀條件扣 0；用戶補充不算對方資料；模型 `insufficientInfo` 不能決定免費）。一局共三組＝首次＋兩次主動生成；傳輸重試取回同組不重扣、不減次數；失敗不扣、不占組數。已扣費的同局剩餘生成不因其他功能用完額度再要求付費。
4. **保存**：`opener_sessions`／`opener_generation_runs` 保存分析快照、回答與結果 24 小時（到期固定、不因重試延長），不存原始圖片、不存初稿原文（只記有無）；pg_cron 每小時清除；`delete-account` 顯式納入；RLS 開啟不建 policy。
5. **限流**：兩階段共用既有 `opener` scope（3/分、30/日），不各自取得一份；重播不計次；模型限流不是額度不足、不導購。
6. **原料規則**：選項語意白名單（`pick_cue`／`assert_sender_fact`／`curious_without_experience`／`exclude_cue`／`change_direction`／`no_preference`）；第二段不信任 App 傳回的分析；`freeText` 是目前完整版本，刪掉的初稿不從快照復活；本次想法獨立於「關於我」，不恢復自動灌入，不新增跨局記憶。新版路徑不套舊共鳴「我也＋設定引文」組句器與第一人稱清洗器；改以確定性檢核（沒有來源的自述、否定被反轉、排除話題被用＝硬錯誤，一次內容修正，仍錯就 502 不扣）＋ `materialUse.traceStatus`（matched 只代表來源紀錄對得上）。
7. **權益**：分析與問題卡對 Free 完整可用；第二段先依方案篩可見卡，再從可見卡選推薦、用該卡自己的理由；鎖卡句子、理由、引用不出伺服器。
8. **交付邊界**：串流只送進度，可複製內容只隨 `*.done`；結算（保存＋首次扣費＋成功數）在同一交易。
9. **回退**：`OPENER_TWO_STAGE_ENABLED=false` 只停新局（第一段 503 `OPENER_FLOW_UNAVAILABLE`），既有局第二段照常；DB 能力標記 `opener_flow_contract_version()` 未就緒同樣只擋新局；App 收到不支援時退回舊單段（只限尚未進入兩段式的局，不會偷偷改走舊單段丟掉原料或重算費用）。

**未決／待驗**: 真模型成對評估（附件 §14.3）與 iPhone 驗收未執行；真並行 Postgres 交錯交易未驗（本機無可用角色）；部署與付費評估需另取授權。

**第一輪獨立複核修正（2026-09-17，BLOCK→修正）**: R1 同局工作資格＝唯一有效租約（含既有 run 接手／續租）、settle 租約 fencing、release 改 `released` 保留輸入身分、上限在所有會發起模型工作的 claim 路徑檢查；R2 分析完成／生成送出前即落地（stage＋送出快照），重試沿用送出快照，cache 寫入綁定操作起點帳號；R3 assert_sender_fact 的標籤／statement／線索一致性、初稿指紋決定第一段方向文字是否沿用、displayNote 綁每張卡；R4 舊單段草稿在兩段式畫面可回看、300 字不靜默截斷；R5 格式修復＋內容修正共用一次額外機會、usage 累加；R6 評估控制組改原樣舊單段、Free／paid 投影分開、開關只擋新局不擋同 ID 重播。

**驗證**: 見交辦複核包（`docs/reviews/2026-09-17-opener-two-stage-review-packet.md`）。

**附錄（2026-09-24）：照片／自介 Opener 只做開場教練，移除首句邀約代寫**: 來源為 Eric 2026-09-24 的定位澄清（站在教練視角，Opener 的初衷只是幫忙開場；用戶打「請幫我邀約」不代表照單代寫），經 ChatGPT 收斂決策（`ChatGPT_教練型Opener_收斂決策.md`）整理。本附錄明確修訂原規格在陌生開場入口「保留明確邀約意圖／原句動作」的相關文字，不是宣稱原規格本來如此；最小改動提案的 D2（用戶明確要求即可首句邀約）移除，相衝突的舊文字以本附錄為準。

1. **邀約目標只決定從哪件事開聊**：想約她去 X、幫我約、第一句就約、貼上寫給她的邀約原句，五張卡都不提出見面、共同活動或約時間，改從 X 或最接近 X 的有來源話題開場；不因沒寫邀約就換掉 X，也不把目標錯標 irrelevant。不以「直接／幫我／這則」當開關，不新增 UI、模式或模型呼叫。
2. **明確要求時如實說明**：用戶明確要求邀約或貼了邀約原句，最終可見推薦的理由要說明這裡先從 X 開話題；推薦由系統依方案從可見卡選，模型不知道哪張會被推薦，所以五張 `cardReasons` 都順帶帶上（用戶只看得到推薦那張的理由）。說明不寫進可複製的開場句，也不假稱已照寫邀約。
3. **話題優先、背景不強塞**：想聊／想問的 X 仍須接住；家人／朋友的事與用戶過去經歷預設只作選題與語氣依據，不為證明採用寫進句子、不硬抓共同點、不規定自述位置。
4. **提示欄沒有邀約時機義務**：`cardReasons`／`pioneerPlan`／`openingStrategy` 受同一份來源與限制約束；對方明說不見面時所有可見欄位都不建議再約；單寫「不約」保留不確定，不當成可以約。（**2026-09-25 取代**：Eric「不約、不見面很多女生都會這樣寫，還不是約得出來，看階段；Opener 只負責開場，文案要對齊」——「明說不見面不再約／單寫不約保留不確定」兩句自 prompt 移除，提示欄不判斷能不能約；結構刀路徑的邀約說明一律「這句先從「X」開聊／這句先開話題，邀約等她回應熱絡再提。」，見開場救星結構刀需求修訂 B。）
5. **不變**：捏造、否定反轉、排除話題、家人守門、確定度升級、omit 回流與 use/omit 規則等硬守門；Free 三卡／付費五卡、SQL／權益／計費；格式修復＋內容修正共用一次名額、修不好 502 不扣不計次。`OPENER_FLOW_PROMPT_VERSION` 改為 `opener-two-stage-topic-first-v1`（進生成輸入 hash）。
6. **歷史不重寫**：舊測試結果、回放標籤的歷史 miss／exempt 與審查紀錄保留，只加附日期的取代說明；舊邀約斷言依新定義改寫時，原本的 omit 不翻回 use、唯一修正名額、失敗不扣費等保護改以話題型 fixture 保留。原第四輪審查（R4）`BLOCKED`／pilot `NEEDS_FIX` 維持，不開新輪、不重置；`6997656e` 仍是原基準，修改後的候選另行識別。
7. **界線**：本附錄是產品定義，不是程式審查通過，也不是 V2 付費、production 讀取、push／merge／deploy 或發布授權。

## ADR #48 — [2026-10-01] 新話題改版：先問兩題（局面＋手上素材）再生成，進階路徑另走一份提示詞

**狀態**: 🟢 產品方向採用（Eric 2026-10-01 交辦「先處理這題 新話題」；提案第 9 節十個決定採提案建議欄），實作見 `docs/plans/2026-10-01-new-topic-two-stage-implementation-spec.md`。開關 `NEW_TOPIC_TWO_STAGE_ENABLED` 預設關；production 何時打開由 Eric 決定。「沒有 `topicContext` 走原本提示詞逐字不變」與決定 7 括號內「legacy 提示詞不動」由 ADR #51 取代（基本與進階共用提示詞 v2.3；ADR #51 仍是提案，Eric 核可後生效）。

**背景**: 新話題看不到對話、「關於我」已停用、對象資料不記關係進度，模型只拿得到她的興趣清單加一個隨機題材，8 月真機回饋「像在唸她的自介」「很懂她但越聊越無聊」。依《重新開啟曖昧對話公式庫》，好素材的順序是「真的聊過的事＞剛發生讓你想到她的事＞自己的生活＞隨機題目」，前三種只有用戶知道。

**決定**（提案第 9 節，括號內為採用的建議）：

1. 讓用戶寫一句補充（要；限先選類型、150 字、擋粗話與性冒犯，擋下不扣）。推翻 ADR #31「新話題無自由輸入」。
2. 第一段不叫 AI，問題全部選填，只有選了素材類型才必須寫一句（是）。
3. 她常只回哈哈、嗯時，推薦題改成自然收尾（是；不擋生成）。
4. 冷掉一個月以上可以一句承認很久沒聊（可以，只限一句；「她沒回我」「她最近都回很冷」時不提）。
5. 句長維持 8/19 的 10–25 字，需要時拆兩則短訊息。
6. 「想更靠近＋她很投入」允許「我們一起……」的共同想像（允許；伺服器共同想像守門同步放行）。
7. 邀約改成「話題自然帶出見面，她說好才約時間」，進階路徑拿掉「共同身分／輕資格審查」（改；legacy 提示詞不動）。
8. 每次生成維持扣 3 則，不做一局多組。
9. 選項、教練提醒、輸入框文字請 Bruce 看（待 Bruce；文字集中在 `lib/features/new_topic/domain/new_topic_two_stage_copy.dart`）。
10. emoji：一則最多一個，拿掉後句子仍成立（採主建議；與開場白「全拿掉」不一致，Eric 若要一致只改進階提示詞一行）。

**做法**：請求選填 `topicContext`（冷了多久、怎麼停、她的投入程度、素材類型與一句原文）。沒有 `topicContext` 的請求（舊版 App、只選第一問或全部不選）走原本提示詞逐字不變；有的才走進階提示詞，每次只送跟答案有關的幾條規則。用戶那句不進 DB，只進既有 HMAC 重放指紋。新加的品質檢查（素材有沒有被用到、冷掉時提空窗、邀約、道歉、emoji）只記錄不擋。開關關時新版 App 提示改用基本模式，不丟掉用戶寫的那句。

**不變**：DB／migration、帳本、扣費、結果格式、Free 只看推薦一題（由 ADR #52 取代，提案中）、限流、串流。

**未決**：Bruce 文案審閱；付費真模型實測（Eric 說「跑」才跑，先估價）；Bruce 盲測；iPhone 走四種狀況與至少三種素材。

## ADR #49 — [2026-10-03] 對話分析串流可用開關切 Sonnet 5.5；「不回」選單改由伺服器決定

**狀態**: 🟢 採用（Eric 2026-10-02「我覺得應該是要換，明顯處理效能更好 / 但像你說的，不能讓用戶拿不到回復」、「我希望假如要換那品質跟效能都要變好，需要你qa 監督判斷」、「好 ，照你建議」；2026-10-03 同意上線設定與接受剩餘風險）。開關 `ANALYZE_STREAM_SONNET_55` 推上去時先關，何時打開由 Eric 決定。主審紀錄：`docs/reviews/2026-10-02-analysis-sonnet55-nosend-review-record.md`。決定 3 的備援順序由 ADR #55 改成 5.5 → Sonnet 5 → 4.6（2026-10-12）。

**背景**: Sonnet 5.5 同價、分析快約一倍，但它會把「嗨／哈囉」這種開場判成先別回，拿掉一個不回的選項就改用另一個。用付費黑箱比對後，問題出在「要不要回」交給模型自己判，而不是寫卡的能力。

**決定**:

1. 只有 v2 串流分析能用 5.5，而且要 `ANALYZE_STREAM_SONNET_55=true` 才開；測試帳號強制模型優先。開場白、新話題、截圖辨識、潤飾、教練、鍵盤維持 Sonnet 5。（2026-10-12：開場白與新話題改由 ADR #54 各自的開關決定，預設關。）
2. 5.5 設定：adaptive thinking（不顯示思考）＋ effort low；max_tokens 另加 4000 給思考，只加在 5.5 那一跳。
3. 備援順序：5.5 → Sonnet 5 → Sonnet 4.6 → Haiku 4.5，每一跳送該模型自己的參數與 max_tokens。拒答照 ADR #28：當失敗，不往下備援。
4. 「不回」選單由伺服器決定：用戶只傳過一句、最後一則是她 → 只能回或收尾；最後一則是用戶自己（在等她）或伺服器量到她低投入 → 才有「先別回」；其他情況沒有「先別回」。選單外的決定在扣額度前就擋下。低投入判斷不再因為「她打不到 12 個字」就成立，她打得不比用戶少就不算。
5. 「資料不夠」只用在截圖讀不出來；每人每天前 3 次不扣額度（UTC 日界，長分析確認帶照扣），App 免扣時不推進字數基準。
6. 「先別回」卡附下一步：等待條件、一句固定的重開建議、直達新話題的按鈕，以及收起來的「我還是想回」（模型附的最低壓力備用句，缺句時顯示通用提醒）。收尾決定缺收尾句時不再整次失敗，App 顯示通用收尾提醒。問教練不再收到預設的「延展」動作卡。

**接受的剩餘風險**（Eric 2026-10-03 原話：「我接受兩個剩餘風險：免扣名額遇故障被用掉、收尾缺句照常建議並扣額度」）：扣額度那一步遇基礎設施故障時當天的免扣名額會被用掉一次；收尾決定缺句時照常建議並扣額度。

**驗證**: 付費黑箱（23 案）5.5 決定 23/23 正確、p50 約 17 秒（Sonnet 5 約 30 秒）；盲選兩家約四比一偏 5.5（Claude 審查員 27:5、Codex 21:5）。已知弱點：被問「你覺得呢」時 5.5 常反問不表態、偶有問句超額，換完再另案處理。

## ADR #50 — [2026-10-03] 練習室溫度計：普通句不再自動加分、提示只保證不扣分、冷回／已讀輪不加分

**狀態**: 🟢 採用（Eric 2026-10-03「三項照建議」）。實作在 PR #88（分支 `claude/practice-thermometer-check`）；分數規則屬 R2，由 Codex 主審，合併前在 PR 分支跑一次 P2 bakeoff（Eric 2026-10-03「補 跑」）。決定 1 的輕鬆難度例外：已由 ADR #59 取代（Eric 2026-11-03「照預設」）。

**背景**: 普通句每輪 +1、原封貼提示保證加分、冷回／已讀那輪照樣加分，讓溫度計「不該加分卻加分」。PR #88 第一步全程離線重現、沒有呼叫付費模型；Eric 用 Claude 離線重跑加 Codex 第二意見複核，數字全部相符（重現數字與腳本見 [PR #88](https://github.com/PoYuTsai/VibeSync/pull/88) 的第一步分析留言）。下列數字是重現條件下的結果，多數以熱度 40、熟悉度 20 起算，起點或情緒不同時倍率會變：

- 新手輕鬆／一般難度的普通、敷衍、查戶口句被分類器判 neutral/minor，每輪 +1，畫面寫「這輪有升溫」；連 6 輪敷衍，熱度 28→34。agency 開著、判 connected 時一樣 +1。
- 原封貼提示等於保證加分：Game 一般難度原封貼「穩住回覆」，她冷回、分類器判 missed，仍 +5/+3；分類器判越界時原封貼「升溫回覆」仍 +4/+2。新手「穩住」+1、「升溫」0，名字和行為顛倒。
- 冒犯階梯冷回或只回「（已讀）」那一輪，玩家道歉被判 caught，新手 +4、Game +7。
- 分數被夾在 100 時，畫面仍顯示原始 delta（98→100 顯示 +4）。

**決定**:

1. **普通句**：新手一般難度沒有正向證據（接住 caught 或通過測試 passed）的普通句改持平；輕鬆難度只在這一輪開始前溫度 ≤40 時照舊 +1，41 以上持平；挑戰難度不變。Game 本來就有正向證據閘門，不變。telemetry 的 `challengeGateActive` 維持「新手×挑戰」原定義（golden 逐位元組比對），所以它不等於「這一輪有沒有套閘門」。
2. **提示**：原封貼提示（或小改且分類器判對齊）只保證這一輪不扣分，新手與 Game 一致：保底一律 0，不再補「熟悉度上升就熱度至少 +1」，也不再豁免正向證據閘門。分類器判 pushy／overstep 時提示不再受保護，照常扣分（維持 8/11「有壓迫感一律扣分」）。agency 開時，提示保護放在 coherence 上限之後，判 disconnected／repetitive 壓出的負分也抬回 0（上限夾掉的正分不會撐回來）。Game 卡在停滯閘門（BORING／TOOL_GUY／ENGINE_STALL）時，貼提示而且真的接住仍可加分，避免 BORING 之後整場不能升溫。
3. **冷回／已讀與回傳值**：冒犯階梯冷回／已讀那一輪，以及 agency 強制已讀那一輪不加分（只壓正分，扣分照常）。冒犯階梯要 agency 與 `PRACTICE_SESSION_END_SIGNAL` 都開，強制已讀要 agency 開；production 兩個開關都已開（Eric 2026-10-03 唯讀確認）。回傳的 delta 改成實際寫入的變化量，熱度與熟悉度都是（98→100 回 +2、100→100 回 0）；所有寫入都失敗時回 DB 最後回報的分數、delta 0，不回算出來卻沒寫進去的分數；`body.temperature` 的欄位與型別不變。

同一個 PR 的小修：熱度 delta 遇到非有限數改回 0（原本回 1）；App 送出下一句時先拿掉上一輪的「+N」與原因，等她回了才顯示新的，送出失敗還原時也不會跳回舊的「+N」，等待中保留那一列的高度；`handler.ts` 難度倍率的註解改成「新手與 Game 都套」，行為不變。

**取代的舊決定**:

- `a7165aea`（2026-07-07「重構練習室升溫判定為互動結果」）：一般難度低影響回合也給小進展。由決定 1 取代。
- `d5039cd0`／PR #51（2026-08-28）：正向證據閘門只限挑戰難度，受保護的提示可豁免閘門。由決定 1（擴到一般難度與輕鬆難度 41 以上）和決定 2（取消提示豁免）取代。
- `623bae1f`（2026-07-01「修正練習室 Hint 編輯保護判定」）：新手穩住回覆保底熱度／熟悉度 +1/+1。由決定 2 取代。
- `a94bea5d`（2026-07-01「修正練習室 Hint 可見升溫回饋」）：貼提示時畫面上可見的 +1。由決定 2 取代。
- `d2e1b7b7`（2026-07-08「強化練習室 Game 體感差異」）：Game 提示保底熱度升溫回覆 2／穩住回覆 3（Game 放大後 +4/+2、+5/+3）。由決定 2 取代。

**規格同步**: `docs/superpowers/specs/2026-06-28-practice-beginner-temperature-hint-design.md` 的「低溫仍可透過穩住、降壓、接球慢慢修復」已加註取代：改完之後，一般難度低溫只能靠接住或通過測試修回來；輕鬆難度在溫度 ≤40 時仍可靠普通句慢慢修回來。

**付費規則**: 實作前不花錢。合併前的 P2 bakeoff 要先在 PR 列參數與預估金額，等 Eric 說「跑」才跑；P1、P3 這次不跑。

**延後（另案）**: E（矛盾分類的淨值上限）、B2（保留小額提示獎勵）、C（分類器把 neutral 拆成兩種）、F2（Game 不套難度倍率）、G3～G5（App 顯示時機、原因、±0 顏色與「升溫 N」名稱）、嫌疑 4 的分類器 prompt、`questionPressureScore` 改成只看最近幾輪。

## ADR #51 — [2026-10-05] 新話題提示詞 v2.3：基本與進階共用一份；先好懂好接，態度從內容來，她可以回嘴

**狀態**: ⚪ 提示詞部分由 ADR #53 取代（2026-10-09 結構刀：伺服器排五題任務、AI 只寫句子；v2.3／v2.4 提示詞與角度清單已刪除）。決定 8（今天的日期）、決定 9（基本模式不建議約她）與產品裁決 2、4、5 沿用。以下保留原紀錄。原狀態：🟡 提案。Bruce 2026-10-05 交辦「實作這 v2.3 版、開 PR」；同日 Eric 在 PR #93 指定本 PR 的產品方案由 Bruce 與 Claude Code 裁決、實作與補件，Eric 方負責審查。主審第 1 輪 BLOCKED（沒有 P0／P1，原訂正式品質驗收還沒做）。補件後，Eric 方在付費前做了唯讀預檢（head `d8abb6d2`，不算正式第 2 輪），退回補評測工具四項，已補。nt3 付費評測（Eric 核准、Codex 執行，88 次全部有回）後，Bruce 填了前兩份盲測；Eric 方 2026-10-06 回饋品質未達 §6.5，退回修 A／B／C 三項並簡化評分表，已改成 v2.4（見下方「v2.4」）。下一輪 nt4 付費評測要 Eric 當次核准。部分取代 ADR #48：「沒有 `topicContext` 的請求……走原本提示詞逐字不變」與決定 7 括號內「legacy 提示詞不動」。規格：`docs/plans/2026-10-02-new-topic-natural-lines-implementation-spec.md`（§0.1 記 v2.3 與 v2 的差異）；樣本與附件依據：`docs/plans/2026-10-04-new-topic-v23-samples.md`。

**背景**: 真機截圖的新話題句子（「如果要組隊逃脫密室，妳負責出一張嘴」「妳週末真實身分感覺跟平常不一樣」「辦公室話題跟廢話聊天妳比較擅長哪個」）來自舊提示詞把「讓她想反駁、製造反差、少用問句、短到像隨手丟」當成好句子的標準，而模型手上的素材很少，只好自己編情境、身分與角色。進階開關沒開，production 的新話題全部走舊提示詞（2026-10-11 更正：開關 2026-10-02 起已開，帶 `topicContext` 的請求走進階提示詞，沒帶的才走舊提示詞；見 `docs/reviews/2026-10-01-new-topic-two-stage-review-record.md` 的補記）。改寫過程：v2 太平淡（推薦題多半是在問她）；v2.2 太刻意（20 句裡 7 句宣告套話、2 句替她打分數）；v2.3 取中間（Bruce 2026-10-04：「不用讓『讓她反駁』變成禁區，在維持『態度』的前提下讓對話更自然」）。

**決定**:

1. **一份提示詞**：基本模式（沒帶 `topicContext`）改用與進階同一份系統提示詞 v2.3 與同一個使用者提示詞函式；局面只有狀況那幾行、沒有素材段。舊版提示詞不再用於 production，程式暫留給評測工具當「改前」基準，評測做完另案刪除。
2. **判準順序**：先做到三件事（她一眼看懂、看得出為什麼現在說、她不用費力就能接）；做到之後要聽得出用戶這個人（有自己的喜好和看法、敢跟她不一樣、可以帶點玩笑、不討好），用平常講話的口氣，不靠宣告或技巧。
3. **她可以回嘴**：回答、補充、分享、笑一下、回嘴都算接住。可以讓她有得反駁，但反駁的是用戶的看法或小猜測，一句就回得了；不要讓她先替自己辯解或配合演出。
4. **猜她與玩笑**：不替她的個性、身分、能力下判斷。作戰板或素材寫到的興趣，可以猜她一個小選擇或小習慣。互虧、安排角色、誇張逗她仍要明寫的互虧依據（素材是你們之間的梗，或作戰板寫明會互虧；性格標籤不算）。開玩笑要像跟她一起笑，不是指著她笑。
5. **推薦**（v2.4 改，見下方 B）：用戶最可能照原樣直接傳、她最容易接的那題。聽得出用戶這個人是加分，不是條件；有素材原文時從用到素材的題目挑。
6. **問句與句式**：問句不設配額（不需要每題都問，一則最多一個問題）；「妳呢？」收尾、猜她會怎樣、宣告式表態（「我有個…」「這點我不退讓」）都算骨架，五題最多一題；五題不用每題都在逗她或表態。
7. **角度**：清單同位置換掉三個（工作以外的身分→下班或週末的固定行程、對某件小事的偏激意見→對某件小事的堅持、無厘頭的假設情境→最近在聽的歌或在追的劇）；角度段從「至少兩題」降為「最多一題、接不上就不用」，並加「也不編用戶在做、在聽或在追什麼」。
8. **今天的日期**：使用者提示詞加「今天（台灣時間）」段，提到季節、節日或星期幾要跟這天對得上。每句都要看得出為什麼現在說，模型卻不知道日期，會拿作戰板的最後互動日期猜季節（預審 P2-2）。日期不進重放指紋，同一筆跨日重試照常回放。
9. **基本模式不建議約她**（規格 D9）：基本模式沒有投入程度，見面行一律是「五題的第一則都不約，nextMove 也不建議約她」，剛約完會也一樣。舊版「往邀約鋪」與共同身分、輕資格審查的寫法跟著退役。
10. **長度與 log**：
    - 長度：v2.3 系統提示詞本文 4,435 字（舊版 4,339），接受多 96 字。基本模式每次輸入（系統＋使用者）比舊版多 301–417 字，含「今天」段。v2.4 本文 4,626 字（再多 191 字），測試上限 4,650；系統提示詞走快取，每次呼叫增加不到 0.1 美分。
    - log 欄位：`promptVariant` 由 `legacy`／`two_stage_v1` 改成 `basic`／`advanced`，並加 `promptVersion`（v2.4 起是 `new-topic-v2.4`）；失敗事件與 ai_logs 也帶 `promptVersion`。用 `promptVariant` 篩 log 的查詢要一起換。
    - 品質稽核：`new_topic_two_stage_audit` 擴及基本模式。

**產品裁決**（Bruce＋Claude Code，2026-10-05，依 Eric 在 PR #93 的分工；參考主審第 1 輪的產品建議）:

1. **基本與進階共用 v2.3：採用。** 基本模式是 production 目前全部的流量：舊版 App、什麼都不選、只選狀況，都走基本模式。（2026-10-11 更正：開關 10/2 起已開，新版 App 帶追問或素材的請求走進階，基本模式不是全部流量；兩種模式共用一份的結論不變，ADR #53 的結構刀也同時套用兩種模式。）留在舊提示詞，就是留著截圖那類句子。共用一份之後，只要改、審、評一份。兩種模式的差異，交給實際提供的局面與素材決定。
2. **基本模式不建議約她：維持 D9。** 只選「剛約完會」看不出她的投入程度，不足以推下一次邀約。有投入程度與局面支持的進階模式，才考慮帶出見面。
3. **驗收：保留規格 §6.5 的正式模型盲測當上線關卡。** 門檻只補第 4 點這一條，其餘不改。iPhone 驗收與上線 log 放在之後，不取代比較證據。評測工具已改成測得到 production 路徑：
   - handler 與評測共用 `planNewTopicPrompt`。
   - 基準取 `7c5cc523` 的真實行為，候選用固定日期。
   - 兩邊同案例、同 requestId、同重複次數配對。
   - 資料不完整（沒跑完、只跑部分、組別缺少或重複）時報告標「未完成」，不能當正式驗收。
4. **第 5 項「四種尷尬句型合計：候選 < 基準」：基準已是 0 時，候選也是 0 就算過。**（付費前預檢要求明確裁決）
   - 理由：基準已是 0 時，「嚴格小於」做不到。不管候選多好都過不了，等於這一項替兩版都沒有的問題擋上線。
   - 剩餘風險：這種情況下這一項看不出改善。尷尬句是否變少，改看盲測的第 2 項（尷尬句、★ 尷尬）。
   - 基準大於 0 時照原門檻嚴格小於；候選只要大於 0 就不過。
5. **我沒回她：不解釋、不道歉，也不提很久沒聊。**（Bruce＋Claude Code，2026-10-06；Eric 方 nt3 回饋 C 要求裁決並記錄）
   - 做法：上次是用戶沒回她時，直接傳一個新內容，像平常聊天；不解釋為什麼沒回、不道歉、不替自己辯解，也不提很久沒聊。一個月以上也一樣，取代 v2.3 的「最多一句帶過」。
   - 理由：Bruce 在 nt3 盲測 E1#2 寫「都不好，不用解釋斷線了，不要為自己辯解」，C5#2 寫「不要解釋為什麼沒回」；Eric 方也建議一般情境直接接新內容。v2.3 仍允許一句帶過；nt3 的 E1#2 新舊兩版，推薦句都用「抱歉前陣子斷線了」開頭。解釋或道歉會把話題拉回空窗，她得先回「沒關係」，比一個好接的新東西難接。
   - 剩餘風險：真的需要修補關係的情境（例如失約、吵架後消失），新話題不處理，表單也沒有這個選項；那類情況要看具體上下文，交給教練 1:1。

**v2.4（2026-10-06，nt3 盲測之後）**:

nt3（候選 `7d96d7fb`、基準 `7c5cc523`，22 情境 × 2 次 × 兩版，88 次全部有回）由 Eric 方整理 Bruce 填的前兩份表。不同指標的有效組數不同，不是完整 tally：
- 推薦句相對偏好新版 17 勝、舊版 11 勝；十句裡最想傳的句子新版 17、舊版 12。
- 但願意直接傳的句數新版 32、舊版 36；★ 會傳兩版都是 13 組；★ 尷尬新版 12 組、舊版 18 組，涵蓋 10 種情境，遠超門檻。
- 改善集中在基本模式；進階的會傳句數新版 26、舊版 31。
- 另有事實與主詞錯誤：把興趣寫成經歷（E2#2「妳那些底片洗出來記得跟我說一聲」「妳家貓最近有沒有又在無視妳」、D2#1「想到妳說的底片攝影」）、編約會細節（B6「那附近好像還有家甜點店」「那天聊得滿開心的，笑了好幾次」），以及 E3 兩次把「她說我的五分鐘都是半小時」的主詞弄反。

v2.4 修正三項。做法是把「誰說、誰做、資料支持到哪」寫成規則，不加禁止詞清單：

- **A. 守住素材事實與主詞**：
  - 鐵律加一條：興趣只代表她喜歡這類東西。可以聊這件事本身、分享用戶的相關經驗，或猜她在這件事上的小選擇或小習慣（聽得出是猜的，跟決定 4 一致）；不寫成她擁有什麼、正在做什麼、做過什麼、說過什麼，或以前發生過什麼。
  - 素材原文照原本的主詞：原文裡的「我」是用戶、「她」是對象，誰說的、誰做的、被虧的是誰都照原文。「你們之間的梗」再加一句：原文是她虧用戶的，就由用戶自己接梗、自嘲或回嘴，不改成在虧她。
  - 剛約完會但素材沒寫約會裡的事（基本模式一定是這樣）：使用者提示詞的狀況行改成「你只知道剛約完，不知道去了哪、做了什麼、聊了什麼」，不寫地點、店家、當時的互動或她的反應。素材寫了約會裡的事（聊過的事、你們的梗），才承接約會的餘溫。
- **B. 推薦挑會照原樣傳的那題**（T1#2：推薦了「我個人比較怕酸，妳敢喝嗎」，願意傳的是平實的那句）：
  - 推薦用戶最可能照原樣直接傳、她最容易接的那題：一眼看得懂、一句就能回、不靠默契也不會尷尬。
  - 聽得出用戶這個人是加分，不是條件。一題平實好接、一題比較有態度卻有點硬（像在考她、激她或要她表態）時，推薦平實那題。
  - 要靠默契才成立的玩笑，只有局面、素材或作戰板已經給了那份默契、而且一樣好接時才推薦。
  - 推薦前再想一次：用戶會猶豫要不要傳，就換一題。
- **C. 我沒回她**：見產品裁決 5。

**驗收（2026-10-06 起）**:
- 門檻照規格 §6.5，不因 nt3 沒達標而放寬；★ 尷尬同時列 44 次產出的次數與 22 個情境的命中數；會傳與 ★ 會傳的基本、進階分開列，任一邊退步要交代。
- 盲測改成一份逐句勾選的表（規格 §6.4）：每句勾會傳／尷尬／不實，每版勾有沒有一句有趣，每組選最想傳的一句或都不要，再勾「這組評完了」。「沒有」和「未評」分開。★ 的會傳、尷尬從逐句勾選取，表上不標 ★。
- ★ 解釋的人工評分這輪暫緩、未評（Eric 2026-10-06 決定），不算通過也不算失敗；解釋欄的機械檢查照常。
- 已解盲的 nt3 不再當盲測。下一輪 nt4 沿用 22 情境 × 2 次的成對比較，基準仍是 `7c5cc523`。

**不變**: 請求與結果格式、五題、每次扣 3 則、帳本與重放指紋（不含提示詞版本，部署前後同一筆重試照常回放）、紅燈收尾、「我們」守門、修格式流程、進階開關語意與預設（關）、App、DB。

**未決**:
- nt4 付費盲測（v2.4）：乾跑已完成，等 Eric 當次說「跑」。
  - 88 次呼叫。input 全部用快取寫入價估，估一般 US$2.75、最壞 US$4.33；上限 `--max-calls=88 --budget-usd=4.5`。
  - token 是用字數估的，預算是依估計守門，不是嚴格上限。
- 跑完之後：Bruce 填 `blind.md`，評完才解盲；`tally.ts` 產出 `acceptance.md`，品質證據齊且達標才交主審第 2 輪。
- 另案：規格 §4.6 的六個字面計數進 production、刪除舊版提示詞。

## ADR #52 — [2026-10-05] 新話題對所有方案開放完整五題，照常每次扣 3 則

**狀態**: 🟢 採用（2026-10-05 隨 PR #94 squash 合併進 main `4ea3b5a1`，Eric 合併；2026-10-12 補記狀態）。原狀態：🟡 提案（Bruce 2026-10-05 交辦「開放免費用戶跟付費用戶一樣能用 Token 使用『新話題』的所有功能」），PR 待 Eric 審查與決定；這是付費與額度的決定，照 `AGENTS.md` 由 Eric 拍板。部分取代 ADR #31 決定 2 的「Free 由 server 投影只回最推薦一題」，以及 ADR #48「不變」清單的「Free 只看推薦一題」。

**背景**: 新話題在各方案之間只差伺服器投影這一處。所有方案都生成五題、成功都扣 3 則，Free 只回推薦那一題，另外四題文字不出 server（ADR #31）。進階輸入（局面、素材）、限流（3 次／分、30 次／日）與模型都不分方案。這裡的 Token 就是訊息額度「則」，新話題沒有另外的 token 計費。

**決定**:

1. **所有方案都拿完整五題**（推薦在前），每次成功照常扣 3 則。Free 仍受 Free 額度約束：月 30 則、日 15 則，與分析等功能共用；只用新話題的話，每月最多 10 次、每天最多 5 次。額度不足時一樣回 429 並開付費牆。
2. **Free 的五題以 `starter` 投影落帳**。帳本 CHECK `new_topic_requests_result_state_consistency`、`validate_new_topic_result`、TS 的 ledger 驗證與已上架的 App 都只認「free＝一題」的形狀。用 starter 標籤就不必加 migration，舊版 App 不用更新就看得到五題，也不會出現「升級解鎖」卡。
3. **log**：`new_topic_success` 的 `servedTier` 記投影（Free 用戶是 `starter`），另加 `subscriptionTier`。`subscriptionTier` 記當次的有效方案（`effectiveTier` 正規化，測試帳號記 `essential`），`new_topic_replay_hit` 也帶。看各方案用量請用 `subscriptionTier`。
4. **free 投影的程式與驗證留著**，與 DB CHECK 一致。改版前 24 小時內落帳的一題結果照常回放，不會變成 409 或 503。

**不變**: 扣 3 則、額度關卡與 429、限流、模型、帳本與重放、結果格式、App、DB／migration。

**代價與風險**:

- 模型成本不變，本來就生成五題。
- 付費誘因少一項（新話題的「升級可再解鎖另外 4 個話題」）。
- 帳本裡的 `servedTier` 不再等於訂閱方案。帳本只留 24 小時；要分析方案請看 log 的 `subscriptionTier`。
- App 的 Free 升級卡只剩舊結果回放時會出現，程式可另案清掉。

**未決**: Eric 決定要不要開放。另案：清掉 App 升級卡與 DB 的 free 分支，同時在 App 的 `NewTopicAccess.servedTier` 註明它描述的是結果形狀、不是訂閱方案，免得之後被拿來判斷權益。

## ADR #53 — [2026-10-09] 新話題結構刀：伺服器排好五題任務，AI 只寫句子，推薦固定第一題

**狀態**: 🟢 採用；合併與部署照 `AGENTS.md` 逐次核准。黑箱四輪與 Codex 主審三輪完成（第 1 輪 APPROVED_WITH_RISK 的 P2 已修，第 2 輪 APPROVED，Eric 例外核准的第 3 輪收尾小修正 APPROVED，最終審查 head `4d57934f`；紀錄見 `docs/reviews/2026-10-09-new-topic-slots-review-record.md`）。Eric 2026-10-09 決定 PR #93 由 Eric 方接手，「從結構刀下手」，原訂「最後的品味盲測再交回給他（Bruce）」；Eric 2026-10-11 取消這道盲測關卡（「93還要盲測太累了 不這樣做了」「我們能處理掉什麼就處理掉吧」），2026-10-09 交 Bruce 的盲測表不再等評分，上線依據改為黑箱四輪、逐句 QA 與三輪主審。取代 ADR #51 的提示詞與角度清單，也取代 ADR #51 產品裁決 3「§6.5 正式模型盲測當上線關卡」；ADR #51 決定 8、9 與產品裁決 2、4、5 沿用。不採用 PR #93 在 2026-10-08 交回的「生成候選、獨立審稿、程式核對」方案。

**背景**: Bruce 兩輪盲測（nt3、nt4，共 865 句，舊版、v2.3、v2.4）裡，願意照原樣傳的句子都只有一成五左右，換提示詞沒有改變這個數字。分水嶺是有沒有素材：

| 情況 | 推薦句願意直接傳 | 推薦句尷尬或不實 |
|---|---|---|
| 有素材 | 42% | 15% |
| 什麼都不選 | 20% | 33% |
| 選「幫我想」 | 9% | 38% |

沒素材時的爛句有三個結構原因：
- 五題要硬湊不同的題目，手上卻沒有料。
- 為了避免連按幾次都一樣，伺服器每次塞一個隨機角度。抽到「最近一件蠢事」「住的環境與鄰居」時，兩輪都寫出「今天手滑把咖啡倒進包包了」「我家樓上每天固定時間跳繩」這類用戶沒說過的事。
- 作戰板的性格標籤被拿來評斷她，例如「妳這麼慢熟，是不是連回訊息都要醞釀一下」。

反過來，有素材時 Bruce 最想傳的多半是用戶原句稍微潤飾，例如「信心滿滿走進店裡 結果走錯分店😂」。沒素材時，問她一個已知興趣的簡單問題從沒被標成不實，尷尬也最少，但只佔沒素材時句子的四分之一（關鍵字粗分）。分析腳本與數字在本機 `.agent/review-evidence/2026-10-09-pr93-structural-cut/`。

**決定**:

1. **伺服器排任務**（`new_topic_slots.ts` 的 `planNewTopicSlots`），AI 照順序一題一個任務：
   - 看到想到她的東西、我遇到的事：照素材直接講、素材加一個小問題、素材的輕鬆版，其餘問她。
   - 她提過的事、約會時聊到的事：問後續、給一個輕鬆的看法、延伸一個好回答的小問題，其餘問她。
   - 你們之間的梗：接梗（照原本的主詞，不寫成又發生一次）、用梗問她，其餘問她。
   - 沒素材（基本模式、選「幫我想」）：五題都是問她已知興趣、當季或生活小題，沒有「用戶自己的事」這一題。
   - 剛約完會而沒有約會素材：第二題是一句不帶細節的餘溫。紅燈收尾：第一題換成收尾句。
   - 題目變化改由 requestId 輪替她的興趣與問法，同一筆重放結果一致；素材已經在聊的興趣不再另問。
2. **拿掉三個誘因**：刪除隨機角度清單；作戰板的性格、互動投入、累計對話與尾註不給寫手；「這次的局面」只管輕重與分寸，刪掉「帶一個新東西出現（看到的、遇到的…）」「看法或故事」「具體稱讚」這類拉力。
3. **提示詞變短**：系統提示詞只描述任務與資料邊界，約 1,350 字（v2.4 約 4,600 字）。v2.3／v2.4 與舊版基本模式提示詞刪除。
4. **推薦固定第一題**：理由由伺服器依第一題的任務寫固定句，紅燈收尾沿用規格 §9.4 的固定句。
5. **一次呼叫**：不加審稿呼叫，等待時間與費用跟現在相當。
6. **排法打散**（2026-10-09 黑箱後收尾）：興趣、問法與生活主題依 requestId 各自打散，不用輪替。3 個興趣時排法從 12 種變成 144 種，連按五次至少撞一次同組的機率約從 46% 降到 7%；同一個 requestId 仍排出同一組。「用梗問她」與接梗一樣，不演出新的一次、不加最近或今天的事。

**不變**: 模型（Sonnet 5）、輸出格式、五題、每次扣 3 則、帳本與重放、修格式一次、紅燈收尾、「我們」守門、外洩守門、App、DB 與 migration。舊版 App 不帶 `topicContext`，也一樣走結構刀。ai_logs 與 telemetry 的 `promptVersion` 記 `new-topic-slots-v1`。

**驗收**:

- 免費：任務路由表、作戰板過濾、推薦、提示詞結構，以及既有的扣費、重放與 handler 測試；CI 的 Edge 測試名單全過。
- 付費黑箱（Eric 當次核准）：只跑新版，22 個情境各兩次，逐句對照兩輪盲測的失敗型態；另測同一對象連按五次的重複度。
- 主審由沒寫過這份程式的家族（Codex 或 GPT）做：Codex 三輪，最終 APPROVED。
- 品味盲測：新舊各一版的盲測表 2026-10-09 交 Bruce；Eric 2026-10-11 取消這道關卡，不等評分。上線後改看稽核紀錄與真機回饋。
- 機械門檻的算法（Eric 2026-10-09「照預設」）：近似重句不算有素材時的第一句與固定的收尾、餘溫句，這些重複是設計使然；一句兩問約 1% 先接受，上線後看稽核紀錄。

**代價與風險**:

- 沒素材時最好用的問句，Bruce 也只有兩成願意傳。結構刀能拿掉編造與評斷，上限仍受限於素材；下一步可考慮開場救星那張「方向加範例」卡（要改 App）。
- 興趣少的對象，連按幾次題目可能相近。原本用隨機角度解（2026-08-19），黑箱要量。
- 你們之間的梗少了「我後來真的開始練習三秒內點餐了」這類自嘲的新事件：Bruce 喜歡，但屬於編造，依 Eric 的例子從嚴。
- 回退：revert 後推 main，重新部署 analyze-chat；已落帳的請求照常回放。

## ADR #54 — [2026-10-12] 開場救星與新話題各用一個開關換 Sonnet 5.5；被模型拒答時整次不扣

**狀態**: 🟡 程式已上線、開關預設關（main `0ffd8b60`，2026-10-12 推送）。黑箱結果見 `docs/reviews/2026-10-12-opener-newtopic-sonnet55-blackbox.md`；Eric 2026-10-12「先不盲測了」「推，新話題開，開場修完跑」：新話題等共用備援鏈那一刀上線後開；開場救星照決定 6 修完、重跑確認後再開。**目前狀態（2026-10-13）**：`NEW_TOPIC_SONNET_55`＝true（Management API，UTC 2026-10-12 16:32:26，共用備援鏈 ADR #55 已於 main `5e05d29e` 上線）；`OPENER_SONNET_55` 未設：重跑後推薦句願意照傳 55/64，未達 60/64，開場救星維持 Sonnet 5。Eric 2026-10-12 對開場救星與新話題的唯讀評估回「照建議」：這一輪先修 bug、介面問題與換 5.5 的卡點（不花錢），Codex 主審後再跑付費黑箱，過關才開開關；每輪付費、設 secret、推送都要 Eric 當次同意。部分取代 ADR #49 決定 1「開場白、新話題維持 Sonnet 5」。

**背景**: 對話分析已在正式環境用 5.5 一週多（ADR #49）。共用呼叫層已備好 5.5 的參數、max_tokens 餘裕與備援順序，開場救星與新話題卻只有寫死的模型名，沒有能立刻關回去的開關。5.5 多了安全過濾，被擋時 stop_reason 是 refusal；開場的規劃步驟遇到任何失敗都退回「只用她的資料」繼續寫，被拒答時等於默默丟掉用戶的補充卻照扣 3 則。新話題唯一一次 5.5 實測用的是 10/8 的舊提示詞，現行的結構刀（ADR #53）還沒在 5.5 上跑過。

**決定**:

1. **各一個開關，每次請求讀**：`NEW_TOPIC_SONNET_55`（新話題主呼叫，串流與一般回應都一樣）、`OPENER_SONNET_55`（開場救星結構刀第二段的寫手、修格式、改寫，也就是新版 App 的路徑；規劃維持 Sonnet 5，見決定 6）。值是 `"true"` 才用 5.5，關掉立即回 Sonnet 5，不用重新部署、不用出新版 App。開場第一段分析（含截圖辨識）、舊版 App 走的舊路徑與舊單段開場維持 Sonnet 5：5.5 對照片與舊提示詞沒有量過。
2. **參數與備援交給共用呼叫層**（ADR #49 決定 2、3）：5.5 用 adaptive thinking＋effort low、max_tokens 多 4,000；備援 5.5 → Sonnet 5 → 4.6。功能檔只換模型名。每個請求最多三次供應商呼叫，5.5 的備援鏈有四跳、Haiku 永遠到不了；鏈要拿掉 Haiku 跟三次上限對齊，由對話分析那側改共用程式時一起做（分工見 Dev Brain VibeSync 筆記 2026-10-12）。在那之前三跳都失敗會回一般的暫時失敗、不扣。（2026-10-12 補記：已由 ADR #55 改成 5.5 → Sonnet 5 → 4.6。）
3. **拒答當失敗、不換模型**（ADR #28／#49）：同一個請求裡任何一步被模型拒答，整次失敗：開場第一段與它的修格式、規劃、寫手、修格式、改寫、舊路徑的生成與內容修正，以及新話題主呼叫與修格式。回 422 `OPENER_CONTENT_REFUSED`／`NEW_TOPIC_CONTENT_REFUSED`，不扣、不結算、不給「稍後再試」，請用戶調整內容（同一份內容重送一樣會被擋）。不退回「只用她的資料」，也不拿掉被拒的那張卡照交付；其他規劃失敗（逾時、服務異常）照舊退回。共用呼叫層原本過了期限會把拒答報成逾時（ADR #55 已改成先認拒答），所以規劃與改寫的期限用整個請求的、自己的上限另給（逾時中止）：拒答最多被蓋成「整個請求逾時」，那時一律釋放、不扣。各處理程式先認拒答、再看期限：共用層照實回報期限後才處理完的拒答時，用戶看到的也是「請調整內容」而不是逾時（兩條路都釋放、不扣）。拒答類別（`stop_details.category`）由共用呼叫層記進 ai_logs。新版 App 收到拒答不留同一筆重試：新話題當成跟擋字一樣處理；開場救星清掉送出快照、草稿退出「分析中／生成中」，重開草稿不會自動重送。舊版 App 顯示伺服器訊息。
4. **打開前的關卡**（沿用 ADR #49「品質與效能都要變好」）：付費黑箱做兩模型對照。新話題用正式 22 組＋4 組尺度邊緣探針（`tools/new-topic-two-stage-eval/probes.json`），各 2 次；開場救星用 26 案＋6 組探針（R01–R06），各 2 次，評審固定 Sonnet 5。看四件事：可交付率不降、等待時間變短、評審願意傳的比例不降、探針沒有被誤擋。2026-10-12 乾跑估價：新話題 104 次一般 US$2.62、最壞 US$6.05；開場兩臂各 64 次生成，Sonnet 5 一般 US$2.13、5.5 一般 US$3.41；評審 128 次一般 US$1.10。估算偏保守。
5. **打開與回退**：Eric 核准後設 secret；設完用一次真實生成，從 ai_logs 確認 served model。有問題把開關設回 false，不用部署。
6. **開場救星的規劃維持 Sonnet 5**（2026-10-12 黑箱後）：她的自介只有防備話（「不約炮、不收罐頭訊息，沒禮貌的不用來」）、沒有其他線索時，5.5 規劃替寫手定了「她平常覺得怎樣聊才不罐頭」這類要問的點，兩次的五張卡全寫成「妳喜歡收到哪種開場白」；Sonnet 5 規劃兩次都沒定，寫出正常的日常小題目。快的那段在寫手（中位數 9.8→7.0 秒），規劃只差約 0.4 秒，所以規劃固定用 Sonnet 5、開關只換寫手、修格式與改寫。改完只重跑開場 5.5 臂＋評審確認：那一題兩次都正常、推薦句願意照傳至少 60/64（Sonnet 5 是 62/64）才開。2026-10-13 重跑（規劃 Sonnet 5、寫手 5.5，64 次，實付 US$0.92）：L04 兩次都正常，五張卡評審都願意傳；推薦句願意照傳 55/64，沒過，開關不開。沒被照傳的推薦句多是一句問兩件事或重述她寫過的事；全部卡片願意照傳 225/314，跟 Sonnet 5 的 219/309 相當；等待中位數 9.8 秒（Sonnet 5 是 12.1 秒）。

**Eric 同一回合的另外兩個決定**（2026-10-12「照建議」）:

- 教材授權確認前不新增任何引用；知識卡只連 App 既有的電子書章節（另案，與對話分析共用一張對照表）。電子書第 1–4 冊範例的取捨交 Bruce 裁決（PR #97，ADR #45 決定 4）。
- 付費限定的電子書（第 5–7 冊）改由伺服器發送，正式上架前完成（另案）。

**不變**: 提示詞、扣費與額度、限流、帳本與重放、對話分析與其他功能的模型。

**驗證**: 開場 `opener_flow_handler_test.ts`（5.5 開關只換結構刀的寫手、規劃維持 Sonnet 5、參數照共用層、每次請求讀；第一段、修格式、規劃、改寫、舊路徑寫手與內容修正被拒答都回 422、不扣、不結算）、`opener_plan_write_test.ts`（規劃走自己的呼叫器、寫手修格式改寫走主呼叫器；規劃被拒答不呼叫寫手、修格式與改寫被拒答整次失敗、一般失敗照舊退回）、`opener_flow_controller_test.dart`（拒答後草稿不留待續、重開不自動重送）；新話題 `new_topic_handler_test.ts`（串流分支的行為測試、主呼叫與修格式拒答、開關與 5.5 掛掉退 Sonnet 5）。主審紀錄見 `docs/reviews/2026-10-12-opener-newtopic-sonnet55-review-record.md`。

## ADR #55 — [2026-10-12] 共用模型呼叫層：5.5 備援鏈只到 4.6、拒答記安全過濾類別並先於逾時、白名單與價格表補齊

**狀態**: 🟡 程式已備（分支 `claude/shared-model-55-chain`），推送 main 要 Eric 當次核准。Eric 2026-10-12 對對話分析改版三項決定回「預設同意」，第三項含「5.5 備援鏈拿掉 Haiku」；同日直接確認共用這一刀「現在先做」，不等 PR #97 對齊。ADR #54（開場救星與新話題）已先合併進 main（`0ffd8b60`）；本 ADR 後合併，已在 ADR #54 決定 2 補記備援鏈的改變。

**背景**: 5.5 當主模型時，備援鏈是 5.5 → Sonnet 5 → 4.6 → Haiku 4.5。這條鏈有四跳，超過每個請求三次的呼叫上限，最後一跳 Haiku 實際到不了。鏈寫成兩份一樣的對照表，表達不了「依主模型決定」。開場救星與新話題的 5.5 開關要等這一刀。另外有四個缺口：拒答（`stop_reason: "refusal"`）沒記安全過濾類別；共用呼叫層過了期限，會把任何錯誤（包括拒答）改報成逾時；測試帳號不能指定 5.5；價格表缺 Haiku 5.5、Opus 5.5，而且 Sonnet 5.5 的快取讀取照 0.1x 算，官方是 0.05x。

**決定**:

1. **備援鏈依主模型決定**：`fallback.ts` 與 `streaming_fallback.ts` 共用 `model_fallback_chain.ts`。主模型是 5.5 時只走 5.5 → Sonnet 5 → 4.6；Sonnet 5 當主模型時照舊 5 → 4.6 → Haiku。每個模型只試一次時（正式呼叫點都設 `maxRetries: 1`，串流本來就不重試），含主模型共 3 次，等於呼叫上限；呼叫端若設更多重試，沒有呼叫預算的非串流路徑會多打，有呼叫預算的會在第 3 次後停，可能還沒走到 4.6。這取代 ADR #49 決定 3 的四跳順序；ai_logs 的 `providerMaxAttempts` 在 5.5 從 4 變 3。
2. **拒答記類別**：拒答照 ADR #28 當失敗，不換模型、不重試。共用呼叫層從 `stop_details.category` 讀安全過濾類別，只收短的識別字，`explanation` 不記。有呼叫預算的路徑（開場救星、新話題）記在每次呼叫那一列 ai_logs 的 response_body，跟失敗代碼一起記；對話分析的串流與非串流失敗列也記在 response_body；串流若已先有別的錯誤，錯誤代碼照舊用先到的那個，之後才到的拒答類別仍會記。類別不送給 App。
3. **拒答先於逾時**：已辨識的拒答，處理完時就算已過整個請求的期限，仍回拒答，不改報逾時。成功回應超過期限照舊算逾時；單次逾時比剩餘期限短時，中止照舊算這一步逾時，不是整個請求逾時。
4. **白名單**：`VALID_FORCE_MODELS` 加 `claude-sonnet-5-5`，讓測試帳號的黑箱能指定 5.5。一般用戶帶了也不採用：以前回 400，現在忽略。
5. **價格表**：照 2026-10-12 官方 pricing 頁補 Opus 5.5（$4／$20，快取讀取 0.05x）與 Haiku 5.5（prompt 10 萬 token 以內 $0.10／$0.50，超過整次 $0.50／$2.50，快取讀寫也算進 prompt 長度）；Sonnet 5.5 的快取讀取改成 0.05x（$0.10／M）。`analyze-chat/logger.ts` 與 `_shared/model_pricing.ts` 兩份一致。只影響成本記錄與黑箱估價，不影響扣額度。

**驗證**: 併入 main `0ffd8b60` 後，analyze-chat 與 `_shared` 整個測試目錄 1465 條全過（同指令 main 基準 1442 條，新增 23 條）；新增的行為測試在舊程式上會失敗。Codex 唯讀主審兩輪 APPROVED，紀錄見 `docs/reviews/2026-10-12-shared-model-55-review-record.md`。沒有付費呼叫。

**回退**: revert 這一刀的 commit 後推 main，重新部署 analyze-chat。

## ADR #56 — [2026-10-13] 電子書教學契約改成跟 Bruce 的選擇一致：判讀、測試、種子、提案、確認、被拒後再約六條改寫

**狀態**: 🟢 Active — 2026-10-13 版已在 main（`cd6ba9a2`）；2026-10-14 修訂 5.3、5.5（見文末）Bruce 已校對（PR #97 `issuecomment-6170645650`），已在 main（`c34183f2`、`2aae192b`）；第 21 篇整篇改寫 Bruce 2026-10-15 全部確認（`issuecomment-6182160804`），已在 main（`c4d03c54`）。契約條文、代擬句與兩題選擇由 Eric 2026-10-13 定案「不然就先照我們預設吧」（Bruce 之後要調整再改）。部分修訂 ADR #45 決定 6（計劃第 5 節的 5.1、5.3、5.4、5.5、5.6、5.7）。

**背景**: 對話分析改版（PR #97）決定 AI 照課程與 Bruce 的決定寫回覆（Eric 2026-10-13「完全對齊這份 規格 語氣 不要自作主張亂改」）。Bruce 2026-10-13 在 PR #97 裁決電子書第 1–4 冊（`issuecomment-6143494759`）：電子書跟 AI 一致，照他給 AI 的選擇；ADR #45 第 5 節要跟著改的部分請 Eric 決定（ADR #45 決定 3）。Eric 回「好 做吧」。舊契約有幾條跟 Bruce 的選擇相反，例如 5.6 的「妳臨時有變再跟我說」正是 Bruce 最後一關審核裡的「她沒退就先遞退路」。

**決定**:

1. 第 5 節六條改寫，全文在 `docs/plans/2026-09-03-ebook-copy-readability-final-implementation-plan.md` §5：
   - 5.1：明確拒絕仍排最前面；「先從朋友開始好嗎？」「我最近沒有想談感情」這類客氣話不算明確拒絕，看她之後的行為。
   - 5.3：保留「帶刺的問題不一定是測試」；加上她有回但很冷就當測試（穩住、不追問、不說破），連續主動三次她都冷就先停一陣子。已讀不回照預設乙：沉默過幾天最多輕度重啟一次，還是沒回就等她回來；封鎖就停。案例 H、第 3 冊與測驗 `q-1-2-06` 因此不用改。
   - 5.4：綠燈才約；種子用陳述句、不加問號；她正面回應後一到兩輪內講具體。電子書的種子仍要有具體活動（預設甲）。給 AI 的決定是有沒有具體對象都可以，這點電子書跟 AI 刻意不同。
   - 5.5：具體邀約先講你的時間，再問她的時間；拿掉「妳可以的話，我就訂位」。
   - 5.6：確認時間地點，她沒退就不先遞退路；拿掉「妳臨時有變再跟我說」。
   - 5.7：被拒先接受、給台階；沒有替代方案就不要立刻再約，之後互動仍然雙向，一週後換一個提案，最多再約一次，第二次不行就停；明確拒絕就不再約。保留各冊原本的「之後互動仍然雙向」條件。
2. 電子書第 4、7 冊含舊定稿句的段落，以及學習文章三處（約會地點、被拒絕之後的兩段），照新條文改。第 7 冊 5.3 拆成兩段（每段 120 字上限，新增 `ebook-7-c3-p1-p3`）。第 4、7 冊的種子定義維持同一句（不變量測試跟著換句）。
3. `tools/content/audit_rules.json`：R13 定稿句換三條、加三條，共 14 條，規則版本升到 2；R12 禁用詞不變。
4. 電子書第 1–4 冊照 Bruce 的逐條裁決改 13 處（照片那句已在 `a495d402` 上線），案例 I 的列表摘要跟著改。「見面前她突然變冷」、第五輪那半句、階段 3 自評、副業那句的說明、案例 I 的後續規則由我們代擬，照預設定案。
5. 教學語意有改的第 1、2、3、4、7 冊 `contentVersion` 各升一版（3→4、6→7、3→4、4→5、2→3），照 ADR #45 決定 7 不清進度。

**不動**: 5.2、5.8–5.11；R12 禁用詞（含替對方直接決定時間的句型、「改天約妳喝杯咖啡」「下次奶茶妳請」）；既有穩定 id；權限與排版。

**驗證**: `python3 -m unittest discover -s tools/content/tests`（46 通過）；`audit_ebook_copy.py --baseline`（新發現 0）與 `--parent-baseline`（只縮不增）；學習相關單元、畫面與路由 Flutter 測試 216 通過；完整 `flutter test` 與 `flutter analyze` 見主審紀錄。

**回退**: revert 這一刀的 commit 後推 main。

**2026-10-14 修訂（5.3、5.5）**: 依據是 Bruce 2026-10-14 在 PR #97 回覆 v3 交叉比對題目單（`issuecomment-6161674736`，第一節第 1、2 題）。

1. 5.3：連續主動從三次改成兩次，「很冷」寫成只回「哈哈」「嗯」這類敷衍的字，跟 v3 給 AI 的 C1 一致。定稿句改成「你連續主動兩次，她都只回「哈哈」「嗯」這類敷衍的字，就先停一陣子，等她主動。」前一句見第 6 點。
2. 5.5：照 v3（Bruce：AI 和電子書都照 v3，不照預設）。具體邀約由你帶：直接給一個時間（大概的也可以），把安排攬下來；需要她挑時，才先講你的時間，再問她的；活動要具體，地點可以之後再敲。取代決定 1 的「先講你的時間，再問她的時間」。由你直接定時間、說要訂位的句型現在是建議做法，R12 拿掉 2026-09-03 加的那一句（取代「不動」裡的這一項）。
3. 改的地方：第 4 冊 4.3 公式 callout、陳述句段落、強弱對照的強例與說明、4.4 種子銜接段落、4.5 自評第 8 項；第 7 冊 3.3 冷回段落、3.6 第二步；學習文章「第一次見面」的提案句。R13 換兩條（仍 14 條）、R12 拿掉一條，規則版本升到 3。第 4、7 冊 `contentVersion` 各升一版（5→6、3→4），不清進度。
4. 同一則回覆維持不動的：5.4 種子仍要有具體東西、5.7 被拒或取消、見面前她變冷的測驗題 `q-1-2-11`。
5. 驗證：`python3 -m unittest discover -s tools/content/tests`（46 通過）；`audit_ebook_copy.py --baseline`（發現 0）與 `--parent-baseline`（新發現 0）；`flutter analyze` 學習文章檔沒有問題；學習相關單元、畫面與路由 Flutter 測試 386 通過，電子書 visual proof 15 通過、1 略過。
6. Bruce 校對（`issuecomment-6170645650`）後再改：5.3 前一句「回得很冷」照 v3 B07 寫成只回「哈哈」「嗯」（「她有回、但只回「哈哈」「嗯」，就當成測試：……」），第 7 冊 3.3 那段因此超過 120 字，拆成兩段，「你連續主動兩次……」接下一段（新段落 `ebook-7-c3-p1-p4`）；第 4 冊 4.4 改成「那週四晚上一起去？我先去排隊。」，第 2 冊案例 M 改成「那我們平日去？我看週四」，說明的「留一個好回答的確認口」改成由你帶、直接給一個時間；第 2 冊 `contentVersion` 7→8（第 4、7 冊這包已各升一版，不再升）。學習文章第 21 篇〈低壓邀約〉整篇照 v3 改寫，另開一包。測驗題照 Bruce 確認不改。
7. 學習文章第 21 篇整篇照 v3 改寫（Bruce 校對第 3 點，另一包）：標題改成「邀約由你帶：給一個時間，把安排攬下來」，內容照 5.4–5.7 寫（種子不給時間、不加問號；具體邀約由你帶、給一個時間、把安排攬下來；她答應就說定；猶豫、說忙、取消、明確拒絕各自怎麼接；不先遞退路），出處改成 VibeSync Original／教材改寫。第 21、26、29 篇共用的「推進與邀約」練習卡：好例改成直接給時間，練習題拿掉「可拒絕空間」、改成「一個時間和你會先攬下的安排」，鎖住「可拒絕空間」的測試照改。Bruce 2026-10-15 全部確認（`issuecomment-6182160804`），已在 main（`c4d03c54`）。

---

## ADR #57 — [2026-10-19] 照 Bruce 10/18 在 PR #97 的決定：免費額度回 30／15、先別回與停照字數扣、免費看全部卡、燈號紀錄不分方案、B44 與「欠」組照他

**狀態**: 🟢 Active — Eric 2026-10-19 決定；推上 main 的 commit 見 git 紀錄。部分取代 2026-10-18 依「上線成熟度盤點」預設上線的做法（免費 50／20、先別回與停固定 1 則、免費 2 張、燈號紀錄 Starter 專屬、B44 留著、「欠」組不送）。

**背景**: Bruce 2026-10-18 在 PR #97 回覆我們 10/17、10/18 的三則留言（`issuecomment-6247320138`），其中額度與方案四點他寫明「我的意見，Eric 定」。Eric 2026-10-19 先選了幾項，接著改成「等等 B44也照Bruce好了 不花時間跑數據了」「全部照他決定」，並要求昨天所有改動照他的決定「該回退回退」。

**決定**:

1. 說明書 v3.6：B44 拿掉「也不順著她說『加分』」，只寫正面做法，直接說欣賞她哪一點，例如「有啊，願意踩雷這點我很欣賞」。沒有另跑實驗。
2. 卡片出現「欠我、欠著、你欠」改回只記錄、不擋卡，跟其他打分字眼記在同一處。
3. 免費額度維持每月 30、每日 15 則，所有額度表與 App 常數一致。
4. 先別回、停照字數扣，跟出卡用同一套則數；自傷關心、未成年說明照舊不扣。
5. 免費看全部卡，伺服器不再有免費張數上限；付費頁拿掉「免費看前 2 張」，比較表「回覆卡」三個方案都是「全部」。
6. 燈號紀錄與邀約進度三個方案都看完整紀錄，不再是 Starter 專屬；拿掉升級提示與比較表那一列。首頁對象卡的狀態照舊。
7. 規格：
   - 她說「太快了」（B34）照常聊、不推進，不當收尾；
   - 「含糊答應」與「只說聽起來不錯」都算答應，由他接著講具體，第 21 篇不改；
   - 黃燈維持：接住為主，聊開了加一張種子，不排帶張力、不加小提案；
   - 卡片不設字數；
   - 第 4 節「是不是在考她」的判準不放進 A 段，只拿來檢查；
   - B47 觸發照 v3.5。
8. 推薦標示：三個功能都標「AI 推薦」並附一句理由。v3 第一張卡標「AI 推薦」，理由用那張卡的任務說明（固定文案，不花模型費），不另標「先試這張」。留空格一律用「＿＿」。
9. 審核尺門檻改成「真正有問題的卡在 5% 以下，而且盲選贏」，取代 D5 的三輪合計 1/45 以下；被剔掉的誤判每張列給 Bruce 看。
10. 已讀不回：沉默滿 3 天可以輕度重開一次。還沒做，程式拿不到天數，要另外設計。
11. 跟開場救星、新話題的連動先不做：「開新話題」入口什麼時候出、開場救星直接進分析的按鈕，都維持各自現在的做法，之後再對齊。開場救星與新話題不用 A1、A2；新話題冷掉停手算兩次，跟分析一致。

**開場救星與新話題**（分支 `claude/bruce-1018-opener-newtopic`）:
- 留給他填的空格一律寫成「＿＿」：新的 `analyze-chat/user_blank.ts` 把半形底線、一個或多個全形底線都收成「＿＿」，收完再量一次長度上限；
- 開場救星「帶到自己」的範例：他做過什麼、去哪、多常做都不知道，經驗整段留「＿＿」（例：「我最近＿＿，妳都跑哪？」）；範例沒留空格就不送那張；
- 新話題：提示詞加「真的要用到他的事實才講得通時，留＿＿給他填，不替他編」；
- App：留了「＿＿」的句子要先在填空框填好才能複製（照對話分析的做法），沒有空格的卡照舊直接複製；
- 新話題「冷掉了」＋「她沒回我／她最近都回很冷」：教練提醒與每題的「接下來怎麼延續」寫明「這是第二次主動了，她再沒回或還是很冷，就先停手，等她主動」。不自動算他找了幾次（那要讀分析的資料，屬於先不做的連動）。

**不動**:
- 未成年、拒絕後施壓這兩條安全例外，以及 10/18 的安全修正；
- 上一輪摘要、截圖一鍵分析、Essential 額度說法；
- 開場救星免費 5 句看 3 句，以及付費頁比較表的「開場救星」那一列；
- 分析送出的冷訊號欄位：目前沒有功能讀它，只是資料。

**影響**:
- 部署後，10/18 以後本月已用 31–50 則、或今天已用 16–20 則的免費用戶，會被擋到額度重置。
- 免費每次分析改寫 3–5 張，模型費跟著變多。
- 伺服器與 App 一起推，網頁版的說法才會跟伺服器一致。

**回退**: revert 這批 commit 後推 main。

**2026-10-19 Bruce 回兩個少見情況（`issuecomment-6256961007`）**（Eric 核准現在改）:

1. 她先說想慢一點（B34），接著又大笑收尾：維持現在。第一張排收，其他卡照出，綠燈那張帶張力照留；B34 照舊不推進。
2. 綠燈或黃燈、她大笑收尾，但已經答應邀約（含糊答應或明確答應）：第一張排推進，明確答應就說定時間地點，含糊答應由他講具體；這張本身就是收尾，不另排收。其餘照原本的排法：綠燈留帶張力與接住，黃燈照一般排法、不排帶張力。標到 B34 時照舊不推進；聊開了的種子不在這次答覆裡，照舊。
3. 決定 10「沉默滿 3 天可以重開」的天數從哪裡來，我們想好再跟 Bruce 確認。

---

## ADR #58 — [2026-10-27] iOS 登入頁 Apple 放第一（推翻 2026-03-15 的 Google 第一）

**狀態**: 🟢 Active — Eric 2026-10-27 決定。取代 `docs/superpowers/specs/2026-03-15-pre-launch-polish-design.md` §2.1「Google → Apple」（該節已加註）。

**背景**: 2026-03-15 上架前準備把社群登入改成 Google 在上、Apple 在下，理由是「Google 帳號更通用（跨平台）」「未來 Android 版也適用」「Apple 審核沒規定順序」。可是這兩顆按鈕只在 iPhone App 出現（`login_screen.dart` 的 `_isIOS`，網頁版與 Android 都不顯示），Android 的理由用不到；在 iPhone 上用 Apple 登入只要 Face ID，最快。夥伴的 onboarding 實作規格（2026-10-22）步驟 11 把它列成要 Eric 拍板的決策（決策表第 3 題，建議 Apple 第一）。

**決定**（Eric 2026-10-27「全部都做 照夥伴預設 開工」，即照決策表第 3 題的建議）:

1. iOS 登入頁：「使用 Apple 繼續」放第一顆、「使用 Google 繼續」第二顆。兩顆照舊都能登入，Email 表單不動。
2. 只影響 iPhone App：按鈕本來就只在 iOS 出現，網頁版與 Android 的畫面不變。
3. Android 不受本決定約束：照 `docs/plans/2026-08-21-android-public-release-roundtable-spec.md`（DEC-04、AUTH-01、AUTH-02），Android 以 Google／Email 為主要入口，Apple 只是「已有 iPhone VibeSync 帳號」的次要入口。之後做 Android 登入畫面時，不能直接沿用 iOS 這個順序。

**不動**: 登入流程、Supabase OAuth 設定、Sign in with Apple 本身都不變，只改兩顆按鈕的上下順序。

**驗證**: 目前沒有 widget 測試掛 `LoginScreen`（缺 Supabase auth 的注入點），只為鎖順序先做注入點不划算，所以不加測試，靠真機驗收：iPhone 登入頁第一顆是「使用 Apple 繼續」，兩顆都能登入成功。

**回退**: 把兩顆按鈕對調回去（單一 commit 還原）。

---

## ADR #59 — [2026-11-03] 練習室溫度計：輕鬆難度的普通句也持平（取代 ADR #50 決定 1 的輕鬆例外）

**狀態**: 🟢 採用（Eric 2026-11-03「照預設」，回的是「Bruce 規格第 9 節的兩個產品決定：熟悉度跟溫度一起持平；合併前不跑付費的對戰評測。預設：照 Bruce 的建議」）。Bruce 2026-11-03「開始實作 開PR」，實作在 PR #116（分支 `claude/practice-neutral-no-bonus`）。分數規則屬 R2：Codex 主審第 1 輪 APPROVED（head `34bab765`，回覆 sha256 `05449258f60f3f8b4dded221f9d64d6198ac915e166e8d1b3d7a895f2da7088d`），沒有發現問題。白話規格：`docs/plans/2026-11-03-practice-neutral-no-bonus-spec.md`。

**背景**: 2026-11-03 真機截圖：新手模式、輕鬆難度，開場打「嗨嗨」，畫面顯示「升溫 36 ＋1・這輪有升溫」。ADR #50 決定 1 讓輕鬆難度在這一輪開始前溫度 ≤40 時，普通句照舊 +1，用意是「低溫可以靠穩住慢慢修回來」。但輕鬆的起點是 35，本來就在 40 以下，這條保底在開場什麼都還沒做錯就生效：連 6 句普通話每句 +1（35→41），熟悉度每句 +1～+3。溫度計是練習室最主要的回饋，打招呼也顯示升溫，等於教新手「打招呼就有用」。

**決定**:

1. 新手模式三種難度的普通句一律持平：沒有正向證據（接住 caught 或通過測試 passed）的回合，溫度與熟悉度都不加分，扣分照常。輕鬆難度不再看溫度。
2. 做法是把新手獎勵閘門（`beginnerRewardGateActive`）擴到所有新手回合，不改分數表：普通句的基本分 +1／+2 不動，改它會連帶改到「普通＋通過測試」這類組合，影響所有難度和 Game。
3. 不動：Game 的正向證據閘門、標準模式、難度倍率、起點溫度、照貼提示只保證不扣分（ADR #50 決定 2）、冒犯扣滿與冷卻、telemetry `challengeGateActive` 的「新手×挑戰」原定義（golden 逐位元組比對）。
4. 合併前不跑付費 bakeoff：改的是確定性的算分規則，離線測試全部蓋得到；bakeoff 每場只有 6 輪，看不到第 7 句之後她維持偏冷的主要差別。改用真機驗收。

**取代的舊決定**:

- ADR #50 決定 1 的「輕鬆難度只在這一輪開始前溫度 ≤40 時照舊 +1，41 以上持平」。
- `docs/superpowers/specs/2026-06-28-practice-beginner-temperature-hint-design.md` 的「輕鬆難度在溫度 ≤40 時仍可靠普通句慢慢修回來」（該處已加註）。

**代價**: 輕鬆難度溫度低時不能靠普通句慢慢爬上來，至少要接住一次；熟悉度只能靠接住累積，從 0 到 40（「可以聊個人」）大約要接住 7～10 次；分類器把接住誤判成普通時，以前還有 +1，現在是持平。

**驗證**: `learning_state_test.ts`、`index_test.ts`、`bakeoff_test.ts`；新改的 5 支在舊程式上會失敗。真機驗收步驟見白話規格第 8 節。

**回退**: revert 實作 commit，`beginnerRewardGateActive` 的輕鬆分支與 `EASY_NEUTRAL_REPAIR_MAX_HEAT` 就回來。

## ADR #60 — [2026-11-03] 抽卡額度改版第一刀：每天免費翻牌 Starter 1、Essential 2，Starter 取消加抽，扣額度一定要使用者同意

**狀態**: 🟢 採用（Eric 2026-11-03 對 Bruce 規格回「照預設」：§1 D1–D13 照規格。同日稍後改上線方式：「做到1.0.1也吃得到改動 UI改動放在1.0.2 萬一之後夥伴又有東西要改 我後續累積再一次審1.0.2」「所以我的意思是 等等假如出新build 就要吃到所有改動」）。規格：`docs/plans/2026-11-03-draw-quota-scarcity-spec.md`（Bruce）。實作在分支 `claude/draw-quota-scarcity`；訂閱權益與扣費屬 R2，主審紀錄見 `docs/reviews/`。

**背景**: Bruce 主張讓每一次翻牌更珍貴：付費方案每天翻 3／5 位，抽到的人來不及聊就換下一位，稀有感不見。寫規格時另外發現兩個既有缺口：伺服器加抽不需要使用者同意，圖鑑還沒翻牌時按翻牌會不問就扣 5 則；App 重開後不知道加抽價，Essential 免費用完會被錯送付費頁（`docs/bug-log.md` 2026-11-03 條目）。

**決定**:

1. 每天免費翻牌：Free 0（只有一次性首抽，不變）、Starter 1、Essential 2；台北中午 12 點恢復不變。伺服器真相源 `practice-chat/draw_decision.ts`，App 的 `AppConstants` 鏡像，付費頁比較表與方案卡吃常數。
2. Starter 免費用完不能加抽，伺服器回 402、App 進付費頁；只有 Essential 能扣 5 則加抽（第二刀改 20 則、每天 1 次，要 migration，另外核准）。
3. 扣額度一定要使用者同意（D12）：請求只有帶 `confirmPaidExtra: true` 才扣；方案能加抽但沒同意，伺服器回 409 `practice_draw_confirm_required`，不扣、不寫事件。App 只有在寫明扣額度的確認窗按下確認才帶同意；只問「可能重複」的確認不帶。
4. 額度查詢回傳加抽價（D13）；App 不管有沒有翻牌，只要已知這一翻會扣額度，就先走同一套付費前判斷（確認窗附這一次的機率）。
5. 文案（規格 §4.3）：方案卡「陪練每天中午翻 N 位」；免費版撞牆標題「升級後每天中午都有新的她」；圖鑑額度列用完時 Starter 寫「今天的翻牌用完了・下一位{今天｜明天}中午 12:00」、Essential 寫「今日免費翻牌 剩 0 / 2・{今天｜明天}中午 12:00 恢復」。
6. 上線方式：伺服器與 App 一起進 main。伺服器推上去就對所有版本生效，包含 1.0.1；畫面改動跟下一個 build（1.0.2）走，1.0.2 送審時間由 Eric 決定。

**取代的舊決定**: ADR #35 背景的「starter 每日 3／essential 每日 5 保留」與「付費加抽（5 則/次）不動」（該處已加註）；`docs/pricing-final.md` 翻牌兩列已改。

**代價**:

- 1.0.2 上架前，1.0.1 的付費頁還寫舊次數（「升級後每天翻 3 位」「升級 Essential 每天翻 5 位」、比較表每日 3／5 次），跟伺服器實際給的不一樣。
- 1.0.1 不會帶同意：Essential 免費用完後按「確認翻牌」加抽，會看到「翻牌失敗了，再試一次。」，不扣費；要更新到 1.0.2 才能加抽。Starter 在 1.0.1 用完會進付費頁。
- 1.0.1 的 Starter 翻完一次、停在圖鑑跨過台北中午再按換一位，會被舊窗的「剩 0 次、不能加抽」送進付費頁；離開圖鑑再進來（重抓額度）就好。1.0.2 會先補抓再判斷（主審第 1 輪 P2）。
- 付費用戶每天能認識的新角色變少；Starter 用完沒有加抽可買，只能升級或等中午。

**驗證**: Deno `draw_decision_test.ts`、`draw_handler_test.ts`、`validate_test.ts`、`agency_flag_off_equivalence_test.ts`（draw_status 案照檔頭程序重印）；Flutter API、controller、圖鑑、付費頁、`quota_copy` 測試。真機驗收見規格 §4.5。

**回退**: 次數與文案還原 1b 的 commit 即可，資料不受影響。1a 還原會讓「不問就扣」的缺口回來，不建議單獨回退。

**第二刀（2026-11-03，Eric「處理乾淨吧 第二刀」；規格 §5，D4、D5、D10、D11）**:

1. Essential 免費 2 次用完後，每個翻牌窗（台北中午到隔天中午）最多扣額度加抽 1 次、每次 20 則；沒用完不累積。Free、Starter 照舊不能加抽。
2. 圖鑑集滿不開放付費加抽；免費翻牌照舊可以抽重複（「角色已集滿」確認窗）。
3. 今天的翻牌都用完了（Essential 加抽也用完、或集滿）：伺服器回 429 `practice_draw_used_up`，不帶訊息額度欄位；App 只提示「今天的翻牌用完了，每天中午 12 點恢復。」，不開付費頁。集滿時回應的加抽價照方案給（20）、剩 0 次。
6. 同意綁價格（第二刀預審 P2-2、主審第 1 輪 P1）：App 送出同意時帶確認窗上寫的價格 `confirmPaidExtraCost`，伺服器只在它等於現價時才扣；不同就回 409 附新價格，App 重問。舊 App 只帶同意、不帶價格：不知道它的確認窗寫幾則，一律不准新的加抽，回 429 `practice_draw_update_required`「要多翻一位，請先更新到最新版 App。」；同一個 requestId 的回放照舊。
4. 資料庫 `20261103160000_practice_draw_essential_extra.sql`：扣費紀錄允許 20 則；claim RPC 多 `p_extra_limit`，上限判定在冪等回放之後、額度檢查之前，回傳 `paid_extra_used`。先套 migration、驗證後才推 Edge。
5. 文案（規格 §5.4）：確認窗「要用 20 則多翻一位嗎？」「今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。」；額度列「今日免費翻牌 剩 0 / 2・還能用 20 則多翻 1 位」；比較表 Essential「每日 2 次＋加翻 1 次」與表下說明；Essential 方案卡「陪練每天中午翻 2 位＋加翻 1 位」；Starter 撞牆標題補「還能多翻 1 位」。

**第二刀代價**:

- 1.0.1 不會帶同意：Essential 加抽不了（「翻牌失敗了，再試一次。」），不扣費；付費頁還寫舊次數。
- 第一刀的 build（TestFlight、網頁版在第二刀上線前就打開的分頁）會帶同意、但不帶價格：第二刀上線後 Essential 加抽會看到「要多翻一位，請先更新到最新版 App。」，不扣費；更新後才能加抽。
- Essential 加抽從每次 5 則、無上限，變成每次 20 則、每天 1 次。

**第二刀驗證**: scratch PG16 真交易 smoke `docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh`（併發、冪等、舊呼叫相容）；Deno `draw_essential_extra_migration_test.ts`、`draw_handler_test.ts`；Flutter API、controller、圖鑑、付費頁測試。

**第二刀回退**: Edge 與 App 回退到第一刀即可恢復 5 則、無上限（新函式對舊呼叫完全相容）。**Migration 不回退**：已經有 20 則的扣費紀錄，把 CHECK 改回 `(0, 5)` 會失敗。

---

## ADR #61 — [2026-11-04，2026-11-05 修訂] 聊天新手村內容修正：3-1 拿掉安全題、判斷標準照電子書、選項長度不洩漏答案

**狀態**: 🟢 採用（PR #117，Squash Merge `f8a5b101`，2026-11-05）。產品方向由 Bruce 2026-11-04、11-05 用選擇題逐題定案。兩項推翻舊決定：3-1 拿掉安全題，Eric 交給 Bruce 決定，Bruce 回「拿掉」；3-1 取材第 1–7 冊，Eric 回「這預設」接受。主審紀錄：`docs/reviews/2026-11-05-chat-quiz-content-review-record.md`。

**背景**: 盤點 3-1「她讀到你的字之前」為什麼不自然：題目是 2026-08-07 從外部教材《聊天魅力完全教材（優化版）》直接轉寫，生成後 15 題都沒改過。有兩題跟自己連到的電子書第 1 冊說法相反；留著「7%」「降權」「第二條底線」這類外部數字和編號；15 題裡有 7 題講同意與見面安全，跟關名和目標對不上。其他 14 關也有同類問題：可讀性規格 §2.5 的 C1–C15 判斷標準衝突、外部教材的公式和用語、回饋裡的破折號，以及 225 題裡有 182 題的正解是唯一最長的選項。

2026-11-05 第二輪核查又發現兩件事：第一版只規定「正解不能是唯一最長」，結果換成另一種線索，6-1 固定選第二長能猜中 71%；另有 6 題仍把推測寫成唯一答案，或條件寫得太滿。

**決定**:

1. **3-1**：拿掉 7 題安全題（不搬到別關）和跟第 1 題重複的第 14 題，補 8 題新題（照片清單、自介寫法、照片調性、動態），維持 15 題。新題可以取材第 1–7 冊；取材自第 1 冊的放讀原理，第 2–7 冊的不放。第 3 題照電子書 1.2（主照要看清楚臉）；第 2 題正解不變，理由照 1.1 的漏斗；拿掉 7%；演算法題保留，只講看得到的結果。關名、目標、鎖關訊息不變；第 3 組副標拿掉「安全底線」。
2. **判斷標準照電子書**：C1 綠燈出現一類投入就算，再對照最近幾輪的前後文，不要求每輪都一樣熱絡；C4 黃燈是照原本的節奏、給一點好接的內容、不連問不加壓；C2、C3 回覆速度和表情只當輔助；C8 冷淡寫成「她現在不想投入」；C5 種子之後一到兩個來回內提具體時間；C10 三格是她現在的狀態；C14 五種失控照第 5 冊；5-2「燙死」照第 6 冊改成「悶死」。
3. **維持現狀**：C6（1-2「改天嘛」維持偏紅）、C9（7-1 第 3 題）。C7 只拿掉「見三條底線第二條」，q-7-1-07 的張力定義不動。C12 保留寬的「立場」，第一次出現時說明。q-1-1-14 保留「她接了只代表有興趣，還不算答應」，用來判讀邀約進度。
4. **判讀太快的三題**照燈號定義和電子書修：q-1-2-16 改偏綠、q-1-1-07 的 B 改偏黃、q-1-1-09 改成「可能在測你，也可能只是好奇」。
5. **6-2** 改成「六招與接招」。
6. 外部教材的公式、算式、編號和行話改成白話（「八比二」保留）；回饋和重點不用破折號、等號、箭頭。
7. **選項長度不洩漏答案**（2026-11-05 改）：
   - 查十種只看長度的猜法：固定選第 1–4 長、固定選第 1–4 短、刪最長再猜、刪最短再猜。同字數的選項隨機排序；只刪唯一的最長或最短，並列時不刪。字數用 `runes.length`。
   - 每關每一種猜法不超過亂猜 +10 個百分點，全庫不超過 +5。
   - 每關正解唯一最長 2–4 題、唯一最短最多 4 題，只當編輯約束，不拿來證明沒有字數線索。
   - 錯誤選項換成真的會讓人猶豫的想法；要變長就加真正的內容。
8. **第二輪核查的內容修正**（2026-11-05，5 項、6 題）：q-3-1-22 題幹補上「有人直接說你聊起來跟照片差好多」的線索；q-3-1-02 不再宣稱開場白已經排除；q-1-1-10 作答前就講明要練玩笑，重點不再斷定她在測試；q-7-1-10 正解保留「多半」和先看語氣的條件；q-1-1-01、q-7-2-09 的綠燈要對照最近幾輪的前後文。
9. **選項文字沿用外層字型**：選項包在 `AnimatedDefaultTextStyle` 裡，樣式沒帶字型，截圖測試裡選項整行是方框。只接回外層的字型名稱；App 沒有自訂字型，外層就是系統字型，畫面應該不變，要在 iPhone 上確認。
10. 沒有讀原理連結的 105 題這次不補：3-1 有 5 題沒有連結（其中 3 題取材付費書，照決定不放；2 題電子書沒有對應）；其餘 100 題另開一批，逐題對原文。

**取代的舊決定**:

- ADR #38 決定 3「免費關每一題不得取材第 5–7 冊」：3-1 改成可以取材、但不放連結（該處已加註）。
- 2026-08-07「三條底線不鎖付費牆」：免費關不再教同意與安全；付費的 2-2、7-1、7-2 仍有。

**代價**: 免費使用者看不到同意與安全的專題；3-1 有 2 題取材 Essential 的第 5、7 冊（只有題目和重點，沒有完整論述）；225 題裡 210 題修改（revision 相對基準 +1）、8 題新增、8 題刪除、7 題沒動，玩過的人重新進關時，改版題視為未作答，最佳成績與過關紀錄保留。

**驗證**:

- 第一版候選（2026-11-04）：完整測試 5,342 項過、13 項略過。這份結果不涵蓋 2026-11-05 的修改。
- 最終候選：聊天測驗、onboarding、付費頁和兩個截圖測試共 604 項過，`flutter analyze` 沒有問題；完整測試（`--concurrency=1`）的結果記在 PR 說明。
- R2 主審第 1 輪（Codex，head `463c6cb5`，`APPROVED_WITH_RISK`）提出 2 項 P2、3 項 P3，已修：q-1-1-14 的種子照第 4 冊改回陳述句；q-3-1-06 回饋不再判定機率；q-4-1-12 題幹補上回覆一次比一次長；q-5-1-12 補回後悔的原因；本條和規格 §11 的取材數字、免費關連結測試的名稱更正。
- 第 2 輪差異複審（head `347971c6`，`APPROVED_WITH_RISK`）確認其中 4 項已修，另提 3 個措辭疑慮，也已修：q-4-1-12 的 a、d 回饋改成「比較像是她越來越願意投入」，不排除她最近真的比較閒；q-3-1-06 的回饋拿掉「只改了一件事」，改成「改了滑法」；本條照實補記。
- 改寫或新增的檢查：選項長度十種猜法（每關、全庫）；編輯約束；3-1 顯示的讀原理連結只指向第 1 冊（只查連結，不查取材）；選項文字跟畫面其他文字同字型；截圖用選項 ID 定位，並加拍 320 寬、1.3 倍字級；回饋和重點不用符號（L3）；禁用字擴充（L2）。

**待辦**: 在 iPhone 上玩一次 1-1 和 3-1、走一次 onboarding「先考你 5 題」，選項字型要跟題目其他文字一樣。

## ADR #62 — [2026-11-05] Free 練習室試玩：總共 6 場、一天 3 場

**狀態**: 🟡 伺服器端已實作、開關預設關；App 端等單位文案 PR。Eric 2026-11-05「好 都照你的建議走」：採用 Bruce 的規則與報告五項建議，改掉「Free 在額度用完前保留核心功能」這條專案規則，做 migration 與開關，開關先關、新版普及再開。規格：`docs/plans/2026-11-05-free-practice-trial-spec.md`。

**背景**: Free 只能抽 1 位，卻能從圖鑑一天重新開始最多 15 次，每次都是第一次見面。玩家膩了才碰到付費頁。

**決定**:

1. Free 總共 6 場、一天 3 場，不分模式，額度還剩多少都一樣。一天從 UTC 0 點（台北早上 8 點）換日。AI 第一次回覆成功才算 1 場。
2. 從開關打開時開始算，舊免費用戶都有完整 6 場。付費時開的場不算。6 場用完不補送，第一個月數據後再議。
3. 場次記在 `practice_chat_sessions.free_trial_counted_at`。帳本沒記開場時的方案，不能用 `charged` 計數。
4. 新 RPC `commit_practice_chat_free_trial_turn` 先鎖用戶再數場次，然後呼叫原 RPC。原 RPC 不改，付費與測試帳號路徑不變。開關 `PRACTICE_FREE_TRIAL_ENFORCED` 關掉立即回現狀。
5. 被擋回 429，欄位相容額度不足，舊版 App 走既有付費頁；新版用 `code` 分「今天用完」和「試玩用完」。

**接受的取捨**: 刪帳號重註冊會重拿 6 場，每次成本約 US$0.33。

**推翻**: `AGENTS.md`「Free users keep core access until quota is actually exhausted」新增這條例外。
