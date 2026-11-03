# 審查紀錄：Onboarding 改版（Bruce 2026-11-02 實作報告 A1–A6）

- 日期：2026-11-03
- 範圍：origin/main `36dd2daf` 之後的 4 個 commit：`3bed4903`（畫面、第 1 頁新文案、拿掉「先逛逛」＝報告的 PR-1 範圍）、`7806f1a4`（第 2 頁 1 題改 5 題、登入前暫存欄位、漏斗語意＝報告的 PR-2 範圍）、`3b12ade6`（主審 1 修正）與本紀錄。owner lane 不開 PR，報告的兩個 PR 改成兩組 commit，各自可 revert。
- 風險等級：R2（登入前暫存格式、漏斗事件語意、送審動線）。沒有 Edge Function、資料庫 migration、計費、額度、付費牆或 AI 呼叫的改動。
- 撰寫：Claude（Anthropic）；主審：Codex `gpt-6-astra`（OpenAI，唯讀，reasoning high）。Bruce 的原型也是 Claude 寫的，主審家族都沒有寫過這批程式。

## 決定依據

- Bruce 2026-11-02〈Onboarding 改版實作報告〉（claude.ai artifact 與同內容 PDF，不在 repo；基準 main `36dd2da`）：A1–A6 與決策紀錄 D1–D11、規格 S0–S9。
- Eric 2026-11-03「照他給我們的資料 我們直接接手處理吧」：照報告做，5 題照規格。
- Eric 2026-11-03 看過改前改後真機截圖（iPhone 14、SE、字級 1.3 倍；對照頁 https://claude.ai/artifact/9BJKNsgZiB6qNyi7BaokrR）回「Ok」，才 commit（DESIGN.md §10）。

## 改了什麼（白話）

| 頁 | 改版前 | 改版後 |
|---|---|---|
| 第 1 頁 | 48pt 頭像＋「你現在最想先搞定哪一件？」＋三張文字卡＋「先逛逛」 | Sydney 招手大圖、「嗨，我是 Sydney，你的 AI 戀愛教練」、「你現在卡在哪一步？」、三張卡加圓章（練習卡是百位女孩拼貼）與講結果的副標；沒有「先逛逛」 |
| 第 2 頁 | 1 題，情境是一段字，作答前底部是灰色停用鍵 | 5 題（免費關 1-1：綠黃紅綠黃），Sydney 頭像標題列、對話泡泡、進度列；作答前底部一行提示（選項看不到時「往下看選項」）；答完「下一題」，第 5 題「看結果」：答對幾題＋逐題燈號 |
| 第 3 頁 | 內容貼頂、下方大片空白 | 垂直置中，鏡像卡第一行帶 Sydney 小頭像 |
| 第 4 頁 | 純文字 | 主圖依路徑：她回我了＝示範判讀卡（預錄、標「示範」）、還沒有對象＝百位女孩拼貼、剛配對＝Sydney 比讚；資訊列改「小標＋內容」 |
| 漏斗 | `onboarding_quiz_answer` 一次最多 1 筆；「先逛逛」送 `onboarding_skip`、`intent=browse` | 每題第一次作答 1 筆、一次最多 5 筆、不帶題號；不再送 `onboarding_skip`、`browse` |
| 登入前暫存 | `quizCorrect`（bool） | `quizAnswered`、`quizCorrectCount`（版本號不變，讀得懂 1 題版） |

## 主審（R2）

### 第 1 輪（全範圍）

- base `36dd2daf1677edcf006b298dfd516f0d72be7ce5` → head `7806f1a4d5e04d6f877da083ffebf6ef6ba9c349`（tree `76f8b15ee7c71355ca4a3484ac3d8e49d438d88e`）。
- 封包 SHA256SUMS.txt sha256 `bde03edfe2c0e1ae93e3acfb298a69f376067ff519d25e5f21589835e79f4bd4`；changes.patch sha256 `f1c16d6d589ef2d8100364de5869c353f405ae43701fbe504cc5267b255527c4`。
- 回覆 sha256 `b9eac97c0969d4c82ba9666b338d7546b7f146b951f538ccd9de755508842f1f`，`VERDICT: BLOCKED`：P2 換題淡出期間連點舊「下一題」會跳過沒答的題；P3 暫存成績沒擋超過題數、新欄位壞掉會退回讀舊欄位；P3 第 4 頁示範對話讀屏沒有說話者。三條都對照程式核實成立。
- 處理 `3b12ade6`：「下一題／看結果」綁按下時的題號並核對、淡出中的舊按鈕不收點擊；有新鍵就只看新格式且 0 ≤ 答對 ≤ 答了 ≤ 題數；示範對話整塊讀屏「她：…／你：…」。新測試在修正前 4 條失敗、修正後全過。

### 第 2 輪（差異）

- base `7806f1a4` → head `3b12ade671a1c93659dae820fd5c7b26073da29c`（tree `62bdb8cc521da12c5897ffa2e74baaa141efc174`）。
- 封包 SHA256SUMS.txt sha256 `b14e2f1e5ad83996358f9e385e7c177a088e183edb3d26422e553f0e28a019fc`；changes-delta.patch sha256 `ad72b0a94a8857303408ab07471d05836c50bb02ee643c1ede21af2253f950d7`。
- 回覆 sha256 `b22dabef36dac6263383794a650c2b6ad4d7e4f916afb815e311e38bfdcbe591`，`VERDICT: APPROVED`：三條都已修，測試守得住，範圍內沒有新的擋路問題。預設兩輪用完。

## 殘餘風險

- 真機 VoiceOver 與字級大於 1.3 倍沒有實測（主審兩輪都註明未核實）；版面驗收用 Noto Sans TC 量，真機是蘋方。
- 大圖高度用內容保留高度估算（第 1 頁 390、第 4 頁 330）：iPhone 14 與 SE 真字型下都排得下，SE 第 3 頁鏡像卡只剩 4pt、第 1 頁 17pt；字級 1.0–1.15 倍之間的 SE 可能要捲一點才看到最下面。
- SE 上 AI 隱私那一行斷在「傳／送」（規格要求那一行不動，改版前同字型也一樣）；結果頁最後一句在 390 寬斷在「先／別回」（Bruce 原型相同）。
- 沒有遠端開關：5 題讓註冊變少要縮題或退回，都要改清單或 revert 再出新版。
- 漏斗語意改變（每次最多 5 筆、不再有 skip／browse），跨版本比較要用上線日期切（funnel-events-v1.md 已註明）。

## 上線步驟

1. Eric 核准把分支併進 main 並推送（Build & Distribute 會跑，Edge 不會）。
2. Eric 手動跑 Release to App Stores，TestFlight 收到 1.0.2 後用 iPhone 走三條路徑與 5 題。
3. App Store Connect：1.0.1 若還在 Pending Developer Release 先發布；新增 1.0.2、選 build、寫此版本新功能。Review Notes 照用 1.0.1 送出的那份（只叫審核員按「我有帳號」，按鈕字沒變）。

## 測試證據

- 整套 `flutter test --concurrency=3`：commit 前最終工作樹（= `7806f1a4` 的 tree）5294 通過、13 略過、0 失敗。
- `3b12ade6`：整套 `flutter test --concurrency=3` 5298 通過、13 略過、0 失敗；onboarding、app、lint 棘輪、funnel、visual proof 280 通過；`flutter analyze` 無問題。
- 驗收測試（真機畫框＋真字型，CI 有裝 Noto Sans CJK TC）：iPhone 14 與 SE 第 1 頁三張卡、第 2 頁每題選項與底部提示、第 3 頁鏡像卡、第 4 頁三條路徑的隱私一行與「繼續」都不用捲動就看得到；字級 1.3 倍不溢出。

### 主審 1 回覆全文

```
本輪發現 **1 項 P2、2 項 P3**。建議先修正換題連點漏洞，再送差異複審；目前沒有已接受此 P2 風險的紀錄，因此判定不通過。未發現 P0／P1。

1. **P2：快速連點「下一題」會跳過未作答題目。**  
   位置：[onboarding_screen.dart:308](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review-r1/source/lib/features/onboarding/presentation/screens/onboarding_screen.dart:308)；同檔 432 行的底部動畫。

   答完第 1 題，在「下一題」按鈕左右空白處快速連點：第一次進入第 2 題，但淡出的舊按鈕仍保留約 200 毫秒；提示列的文字外區域不攔截點擊，第二次可命中舊按鈕。callback 無條件執行 `_quizIndex++`，因此跳到第 3 題。最後結果可能列出「沒作答」，標題卻說「5 題都答完了」。Flutter 的淡出效果本身不會停用點擊。[官方說明](https://api.flutter.dev/flutter/widgets/FadeTransition-class.html)

   **建議修法：** callback 捕捉預期索引／題號，執行前核對目前頁面、索引及已答狀態；退場按鈕另以 `IgnorePointer` 禁止操作。補測動畫結束前連點原按鈕空白處。目前換題測試透過 `tapLabel` 等待 `pumpAndSettle`，漏掉此情境。

2. **P3：成績解析未完整遵守範圍與新欄位優先規則。**  
   位置：[onboarding_service.dart:259](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review-r1/source/lib/features/onboarding/data/onboarding_service.dart:259)。

   暫存含 `quizAnswered: 6, quizCorrectCount: 6` 時，會接受超過五題的成績；若新欄位都是字串，例如 `"5"`、`"4"`，且同時有 `quizCorrect: true`，則回退成 1／1，並非將損壞的新成績視為 null。現在沒有功能消費這些欄位，因此暫無導頁影響。

   **建議修法：** 用 `containsKey` 判斷新格式是否存在，再驗證兩欄均為整數且符合 `0 ≤ correct ≤ answered ≤ 5`；僅在兩個新欄位都不存在時讀舊欄位。補測上述輸入與新舊欄位共存的優先順序。

3. **P3：第 4 頁示範對話缺少讀屏說話者標籤。**  
   位置：[onboarding_visuals.dart:182](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review-r1/source/lib/features/onboarding/presentation/widgets/onboarding_visuals.dart:182)。

   選「她回我了」進入第 4 頁並使用 VoiceOver，示範卡只提供三句對話內容，沒有「你／她」標籤；使用者無法從左右排列辨識說話者，後續判讀卻依賴這項資訊。

   **建議修法：** 比照測驗情境，加入包含「她：…／你：…」的 `Semantics`，排除重複子節點，並補讀屏標籤測試。

其餘重點核對結果：

- 版本號維持 2，目前不破壞交接：新版正確讀取舊 `quizCorrect` 的 true／false／null；舊解析器遇到新版資料只會將成績當 null，仍保留路由與目標。
- 正常操作下，每題依題號只記一次，最多五筆；返回再進入會保留答案與索引。新流程沒有送出 `onboarding_skip` 或 `intent=browse`。
- 「直接開始」、題庫失敗與空題庫出口有實作及測試；「我有帳號」等指定按鈕字未變。
- 未找到捲動通知造成 build 期間 `setState` 的具體情境，也未發現可證實的新增溢出問題。版面測試涵蓋 iPhone 14／SE 與 1.3 倍字級，更大字級未核實。

全程唯讀，未執行 Flutter／Dart。證據檔記載相關測試 223 通過、完整套件 5294 通過及 13 略過；這些是送審紀錄，並非本輪重跑結果。已核對全部 25 個變更檔案的最終 Git blob 雜湊，與 patch 一致。

審查綁定 head：`7806f1a4d5e04d6f877da083ffebf6ef6ba9c349`  
`changes.patch` SHA-256：`f1c16d6d589ef2d8100364de5869c353f405ae43701fbe504cc5267b255527c4`

VERDICT: BLOCKED
```

### 主審 2 回覆全文

```
本輪三項均判定 **已修**，測試斷言能守住原先回歸情境；未發現本輪範圍內新增的阻擋問題。

1. **P2：連點舊「下一題」跳題——已修。**  
   `source/lib/features/onboarding/presentation/screens/onboarding_screen.dart:307` 捕捉原題索引與題號，執行前核對頁面、索引及已答狀態，再設定下一題；同檔 `:448` 將退場元件包入 `IgnorePointer`。  
   `source/test/widget/features/onboarding/onboarding_quiz_teaser_page_test.dart:255` 在動畫未結束時點擊舊按鈕空白處，斷言仍停在第 2 題、顯示作答提示且只記一次答案；`:272` 直接重複呼叫舊 callback，另行守住索引防護。

2. **P3：成績範圍與新欄位優先規則——已修。**  
   `source/lib/features/onboarding/data/onboarding_service.dart:259` 以 `containsKey` 判斷新格式，要求兩欄均為整數且符合 `0 ≤ correct ≤ answered ≤ 5`；新格式損壞不再退回舊欄位。雖未獨立檢查 `answered < 0`，現有條件已涵蓋負值。  
   `source/test/unit/features/onboarding/onboarding_service_handoff_test.dart:208` 涵蓋超過五題、缺欄及字串新欄位搭配舊成績，並斷言成績為 null、其他交接資料保留；`:241` 驗證新格式優先，`:260` 保留舊格式相容性測試。

3. **P3：示範對話讀屏缺少說話者——已修。**  
   `source/lib/features/onboarding/data/onboarding_demo.dart:21` 依每句說話者產生「她／你」標籤；`source/lib/features/onboarding/presentation/widgets/onboarding_visuals.dart:182` 套用完整語意標籤並排除子節點，避免重複朗讀。  
   `source/test/widget/features/onboarding/onboarding_finish_page_test.dart:134` 啟用語意樹，以獨立寫出的完整三句標籤驗證角色與順序，能抓到原先缺標籤的問題。

全程唯讀，未執行 Flutter／Dart。[送審測試紀錄](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review-r2/evidence/tests-r1-fix.txt:1) 記載分析通過、280 項測試通過，以及還原修正前程式後四條測試失敗；這是送審證據，並非本輪重跑結果。真機 VoiceOver 表現未核實。

七個變更檔案的 Git blob 雜湊皆與差異檔一致。審查綁定：
- Head：`3b12ade671a1c93659dae820fd5c7b26073da29c`
- `changes-delta.patch` SHA-256：`ad72b0a94a8857303408ab07471d05836c50bb02ee643c1ede21af2253f950d7`

VERDICT: APPROVED
```
