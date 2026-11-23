`87f590ba` 有兩項 P1 擋上線：關閉面板後重試可能重扣，切換帳號時背景重試可能以新帳號送出舊帳號的對話。

1. **P1 · 結果沒顯示就清掉 `requestId`，同一次微調可能扣兩次。** 免費次數用完後送出「短一點」，在回應前關掉面板並重開同一張卡。新面板此時只讀到原稿。第一筆回應到達後，舊面板已卸載，分析頁卻仍會在下一幀清掉待重播的身分。此時在新面板再按「短一點」，App 會產生新的 `requestId`，伺服器可再扣 1 則。把確認移到實際顯示該版本的面板，等該幀完成且面板仍在前景才清除。`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:3704`、`:3774`、`evidence/source/lib/features/analysis/presentation/widgets/reply_refine_sheet.dart:258`

2. **P1 · 重試的登入帳號可能與請求擁有者不同。** A 送出微調後離開分析頁並切換到 B。如果第一個 HTTP 嘗試此時才回可重試錯誤，背景迴圈會保留 A 的對話、草稿和 `requestId`，卻重新讀取 B 的權杖。Edge 會以 B 的身分處理這份資料，並可能扣 B 的額度。把預期的 `ownerUserId` 傳到傳輸層，每次嘗試都從同一份 session 驗證使用者並取權杖，帳號變更時中止重試與後續本機寫入。`evidence/source/lib/features/analysis/application/reply_iteration_coordinator.dart:215`、`evidence/source/lib/features/analysis/data/services/analysis_auxiliary_client.dart:254`、`:372`、`evidence/source/supabase/functions/analyze-chat/analyze_chat_handler.ts:297`

3. **P2 · 不同片段的同文同規格卡會共用草稿。** 同一帳號在片段 A 微調一張卡，24 小時內在片段 B 打開原文、任務、口吻與做法都相同的卡，面板會預選 A 的結果及 `requestId`。按「用這個版本」就會把 A 的草稿套到 B。把對話 ID、分析 run ID 和卡片 slot 納入 v3 草稿鍵，保存與恢復使用同一個卡片身分。`evidence/source/lib/features/analysis/application/reply_iteration_coordinator.dart:161`、`:178`、`:280`、`evidence/source/lib/features/analysis/presentation/widgets/reply_refine_sheet.dart:195`

4. **P2 · 10/27 加入的截尾分析可以出卡，微調卻會被原對話長度擋回。** 例如 125 則短訊息合計約 3,000 字、尚無摘要，額度足以做尾段分析。選「只分析最後 2000 字」後可以正常拿到卡，但微調重新送出全量 125 則，固定被 Edge 的 120 則上限拒絕。讓微調沿用出卡時的訊息切片，並在送出前驗證則數與字數。`evidence/source/lib/features/analysis/application/analysis_run_preparer.dart:285`、`:347`、`evidence/source/supabase/functions/analyze-chat/analysis_input_compiler.ts:55`

5. **P2 · 開始重新分析後，等待訂閱同步時仍可微調舊卡。** 重新分析先把 `_isAnalyzing` 設為 `true`，待訂閱同步後才進入會清除舊結果的串流狀態。這段期間畫面已顯示忙碌，舊卡仍能開啟微調並送出。入口與送出都應檢查分析已完成，且面板仍屬於當前 run。`evidence/source/lib/features/analysis/presentation/screens/analysis_screen.dart:3174`、`:4887`、`evidence/source/lib/features/analysis/application/analysis_session_controller.dart:57`

6. **P2 · 任務卡的外洩檢查漏了 `reason`。** 模型若在 `optimized` 給出正常回覆，卻把任務卡規則原句放在 `reason`，結果會通過定稿，該規則也會寫入帳本並隨 API 回傳。讓回傳及落帳的所有生成欄位通過外洩檢查，並涵蓋重播路徑。`evidence/source/supabase/functions/analyze-chat/optimize_refine_flow.ts:369`、`:458`、`evidence/source/supabase/functions/analyze-chat/optimize_message_billing.ts:134`

7. **P3 · 入口測試少了現行三卡與無卡結果的直接斷言。** 現有測試鎖住兩張已送達卡各有一個入口、串流卡與分析紀錄沒有入口。正向樣本的第三張是舊規格的鎖卡，關心與無卡樣本則驗證其他元件。若第三張已送達的卡漏掉入口，或無卡結果長出一個獨立入口，這些測試仍可能通過。補一個免費方案三張皆已送達的樣本，並對關心、未成年、先別回、停及零張送達直接斷言沒有入口。`evidence/source/test/widget/features/analysis/analysis_screen_presentation_characterization_test.dart:1116`、`:1190`、`evidence/source/test/widget/features/analysis/guide_v3_result_section_test.dart:551`

10/19 取消鎖卡後，畫面依已送達的卡與其規格決定入口，免費與付費方案仍共用同一套微調額度。封包清單的 SHA-256 為 `26a2f40c613cb866a76528bf18061b04dab7048a8c092395365c4bc16d69243c`，清單內檔案校驗通過，三個變更檔與 patch 相符。測試採封包提供的紀錄，這輪僅讀碼核對。兩項 P1 修正後需複審，P2 需修正或由 Eric 明確接受。

VERDICT: BLOCKED