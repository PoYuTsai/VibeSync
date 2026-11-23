`9f406174` 仍有 P1：兩個面板可能在結果尚未可見時結案，而共用傳輸的改動讓截圖辨識可能用新帳號送出舊帳號的圖片。依第三輪停損條件，v3「再調一下」先不上線，入口維持隱藏，主審到此輪為止。

## 第 2 輪逐項核對

1. **P1｜微調面板結案，部分修正。** 退場動畫中、被其他路由蓋住、App 不在前景時，回呼會跳過結案。但 `isCurrent` 只確認路由在最上層。使用者滑到下方送自訂指令後，新版預覽可能仍在捲動區上方，回呼卻已清掉 `requestId`。如果使用者直接關閉，等本機草稿的 24 小時期限過後再從原句重送同一指令，即使仍在伺服器的 7 天重播窗內，也可能再扣 1 則。建議確認該版預覽進入可視區後才結案。`evidence/source/lib/features/analysis/presentation/widgets/reply_refine_sheet.dart:297`、`evidence/source/lib/features/analysis/presentation/widgets/reply_refine_sheet.dart:380`、`evidence/source/lib/features/analysis/data/services/reply_refine_draft_store.dart:8`
2. **P1｜微調送出與存稿期間切換帳號，兩個原窗口已修。** 每次 HTTP 都在兩個 `await` 結束後核對帳號、讀權杖並送出。存稿期間切換帳號，存完會在更新免費次數與交付結果前中止。截圖辨識的回歸另列於下。`evidence/source/lib/features/analysis/data/services/analysis_auxiliary_client.dart:475`、`evidence/source/lib/features/analysis/application/reply_iteration_coordinator.dart:308`
3. **P2｜不同片段共用草稿，仍已修正。** 存取都使用包含對話、分析 run、卡片位置與規格的分區鍵。`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:4322`、`evidence/source/lib/features/analysis/application/reply_iteration_coordinator.dart:202`
4. **P2｜截尾後撞單則上限，原案例已修正。** 舊訊息超過 2,000 字或引用預覽超過 300 字，會從該則之後取尾段。最新一則本身超限時，仍由伺服器拒絕。原本符合上限的請求保留原輸入與重播身分。`evidence/source/lib/features/analysis/application/analysis_run_preparer.dart:382`
5. **P2｜升級刷新期間送出舊卡，已修正。** 入口會隨刷新停用。同意完成後和每次 HTTP 前都會重查，背景重試也受同一判斷約束。`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:3663`、`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:4312`、`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:4874`
6. **P2｜任務卡理由欄，仍已修正。** 新結果落帳前清空 `reason`，兩條帳本結果回傳路徑也會清空。`evidence/source/supabase/functions/analyze-chat/optimize_refine_flow.ts:434`、`evidence/source/supabase/functions/analyze-chat/optimize_refine_flow.ts:460`
7. **P3｜未成年樣本，已修正。** 測試直接斷言「再調一下」沒有出現。`evidence/source/test/widget/features/analysis/analysis_screen_presentation_characterization_test.dart:1281`
8. **加審 P1｜第一次草稿潤飾，部分修正。** 關閉面板後才收到結果，分析頁已不會代為結案。但潤飾結果在可捲動清單的送出按鈕下方。小視窗裡，結果可以整段在視窗外，結案回呼仍會執行。此時使用者關閉、重開並送出相同草稿與脈絡，可能立即再扣 1 則。建議讓兩個面板都以結果進入可視區為結案條件。`evidence/source/lib/features/analysis/presentation/widgets/draft_polish_sheet.dart:129`、`evidence/source/lib/features/analysis/presentation/widgets/draft_polish_sheet.dart:341`

## 新發現

- **P1｜截圖辨識可能用錯帳號送出，擋上線。** 這輪把讀權杖延後到共用傳輸的兩個 `await` 之後，但截圖辨識沒有傳預期帳號。如果 A 的圖片正在等 App 版本讀取，登入 session 此時切成 B，原請求就會拿 B 的權杖，把 A 的圖片送到 Edge 以 B 的身分處理。建議在辨識開始時鎖定擁有者，將其一路帶到傳輸層，並在送出前以同一份 session 核對擁有者與取得權杖。`evidence/source/lib/features/analysis/data/services/analysis_auxiliary_client.dart:160`、`evidence/source/lib/features/analysis/data/services/analysis_auxiliary_client.dart:478`
- **P2｜潤飾結果稍後可見時沒有補結案，殘餘風險。** 若首個確認幀剛好在 App 暫時失焦或面板被蓋住時，回呼會直接跳過。之後返回面板，即使使用者看過或複製結果，原 `requestId` 仍會保留。相同請求會先重播舊結果，重播結果正常呈現後即可結案。重播本身不扣費，待重播身分也有 7 天期限。建議面板保留該版確認回呼，在回前景、重新露出或捲入可視區時再次檢查。`evidence/source/lib/features/analysis/presentation/widgets/draft_polish_sheet.dart:129`、`evidence/source/lib/features/analysis/data/services/optimize_message_request_session.dart:207`、`evidence/source/lib/features/analysis/data/services/optimize_message_request_session.dart:230`

封包清單 SHA-256 為 `4df9badb7c05f27bb89fcd08c4695b87df874a6ad8451d1e6f829d3ea551a4f1`，890 筆校驗通過，差異的 14 個變更檔及完整淨差異的 18 個變更檔均與快照相符。測試結果採封包紀錄，本輪只做唯讀核對。

VERDICT: BLOCKED