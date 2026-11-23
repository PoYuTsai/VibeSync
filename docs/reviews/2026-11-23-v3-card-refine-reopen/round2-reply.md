`d8416f76` 仍擋上線：微調面板在結果尚未可見時仍可能清掉 `requestId` 並造成重扣，帳號切換也還能穿過送出與交付的非同步窗口。

## 第 1 輪逐項核對

1. **P1｜結果可見後才結案，部分修正。** 面板已卸載、結案幀時 App 不在前景，或暫存寫入失敗，都會保留 `requestId`。但面板關閉動畫期間仍可能 `mounted`，被其他頁面蓋住時也一樣。若付費結果在這時回來，回呼仍會結案。使用者沒看到結果，重開後從原句重送同一指令，就可能再扣 1 則。v3、v2 與潤飾後的「再調一下」共用這條路。建議確認面板路由仍是最上層、未開始退出，而且該版預覽已進入可視區，再清除 `requestId`。現有測試把整棵元件樹卸載，沒有涵蓋實際關閉動畫。`evidence/source/lib/features/analysis/presentation/widgets/reply_refine_sheet.dart:293`、`:376`、`evidence/source/test/widget/features/analysis/reply_refine_sheet_test.dart:350`

2. **P1｜帳號切換，部分修正。** 每次嘗試都在讀權杖前核對，已擋住第 1 輪的「用 B 的權杖重送 A 的對話」。但讀取 A 的權杖後，還要等待訂閱資料與 App 版本才會發出 HTTP。若 A 在等待期間登出，原權杖仍被接受時，請求可以照送並消耗 A 的額度。回程也有窗口：協調器核對完 A 才等待存稿，若存稿期間切到 B，完成後仍會把 A 的結果與額度交給尚未卸載的畫面。建議在每次 HTTP 送出前，從同一份登入 session 核對擁有者並取權杖，並在存稿完成後、更新額度及交付畫面前再核對。補測這兩段等待期間換帳號。`ACCOUNT_CHANGED` 本身會終止自動重試，待重播紀錄依帳號與輸入分區，A 換回來後仍可重播。`evidence/source/lib/features/analysis/data/services/analysis_auxiliary_client.dart:398`、`:500`、`evidence/source/lib/features/analysis/application/reply_iteration_coordinator.dart:293`、`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:3707`

3. **P2｜不同片段共用草稿，已修正。** v3 草稿的存取共用包含對話、分析 run、卡片位置與規格的鍵。相同原文與規格的不同卡片，各自恢復自己的草稿。`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:4335`、`evidence/source/lib/features/analysis/application/reply_iteration_coordinator.dart:202`

4. **P2｜截尾出卡後被輸入上限擋回，部分修正。** 125 則短訊息的原案例已處理。另一個可達案例是舊訊息有 2,001 字、最新收到一則短訊息。只分析最後 2,000 字可以出卡，但微調的總量仍低於 20,000 字，所以會把舊訊息一起送出，再被 Edge 的單則 2,000 字上限拒絕。建議 v3 沿用實際出卡的切片，並按 Edge 的單則、引用預覽與總量限制驗證。這次裁切會改變超限請求的指紋，原本符合 Edge 限制且可成功結算的請求仍使用原指紋，未發現升版因此重扣的路徑。`evidence/source/lib/features/analysis/application/analysis_run_preparer.dart:354`、`:373`、`evidence/source/supabase/functions/analyze-chat/analysis_input_compiler.ts:76`

5. **P2｜重新分析時仍可微調舊卡，部分修正。** 一般重新分析設下 `_isAnalyzing` 後會關閉入口，採用時也會核對原結果。但升級後按「重新整理」會先設 `_isRefreshingPremiumReplies` 並等待訂閱同步，這時舊卡仍能開面板及送出。已開面板的檢查也在等待同意與準備 HTTP 之前，之後切到新一輪仍可能送出舊卡。建議入口與送出共用同一個判斷，涵蓋升級刷新，並在每次 HTTP 送出前核對原分析是否仍有效。`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:484`、`:3676`、`:4331`、`:4898`

6. **P2｜任務卡理由外洩，已修正。** 新結果在落帳前清空 `reason`。預檢重播與結算取回帳本結果的兩條回傳路徑也會清空。一般微調與潤飾仍保留理由。重播雜湊只取輸入，這項改動不影響重播身分。`evidence/source/supabase/functions/analyze-chat/optimize_refine_flow.ts:434`、`:460`、`evidence/source/supabase/functions/analyze-chat/optimize_message_billing.ts:29`

7. **P3｜三卡與無卡入口測試，大致補齊。** 三張到齊、關心、先別回、停與零張都已有直接斷言。未成年走同一個關心分支，現有樣本仍少了「再調一下」入口的直接斷言，建議補在該樣本。`evidence/source/test/widget/features/analysis/analysis_screen_presentation_characterization_test.dart:1147`、`:1258`

## 其他殘餘風險

- **P1｜既存，範圍外。** 初次草稿潤飾使用獨立面板。送出後關閉面板，結果回來時分析頁已是最上層，仍可能先清掉 `requestId`，而已卸載的潤飾面板會丟棄結果。重開再送同稿可能再扣 1 則。建議由潤飾面板確認結果可見後再結案。`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:3520`、`evidence/source/lib/features/analysis/presentation/widgets/draft_polish_sheet.dart:97`

封包清單 SHA-256 為 `ec7868bdcea4d385cb21491ef6fe761e58cd32997c74b605ab4214cbb2852e7d`，清單校驗通過，差異中的 15 個變更檔也與快照相符。測試採封包紀錄，本輪僅唯讀審查。

VERDICT: BLOCKED