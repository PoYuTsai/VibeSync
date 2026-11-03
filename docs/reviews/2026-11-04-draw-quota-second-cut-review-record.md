# 審查紀錄：抽卡額度改版第二刀（Bruce 2026-11-03 規格 §5）

- 日期：2026-11-03～04
- 範圍：origin/main `63a4d3ab` 之後：`da498201`（migration）、`8346cf56`（伺服器）、`dbd3fa05`（App）、`75807dc6`（文件）、`08b6c08b`（預審修正）、`1e986fa3`（主審 1 修正）與本紀錄。
- 風險等級：R3（扣費 RPC、扣費紀錄 migration、訂閱權益）。
- 撰寫：Claude（Anthropic）；對抗式預審：另一個 Claude session（唯讀）；主審：Codex（OpenAI，唯讀，reasoning high）。

## 決定依據

- Eric 2026-11-03「處理乾淨吧 第二刀」「都乾淨處理掉」；數字與規則早在第一刀「照預設」核過（D4、D5、D10、D11）。
- Eric 2026-11-04「接受，套」：接受主審第 2 輪殘餘風險、核准正式套用 migration。

## 對抗式預審

0 P0／P1、2 P2、8 P3，全部處理在 `08b6c08b`：Essential 用完後不誤開付費頁（先看伺服器回過的用完、加抽價不知道不在本機擋、集滿照方案給價）；同意綁確認窗上的價格；額度查詢只撈本窗；草稿記住今天還能加抽幾次；圖鑑只差一張時撞號重抽不准扣；確認窗開著時已知用完就不送；PG smoke 改單一交易。

## 主審（R3）

### 第 1 輪（全範圍 `63a4d3ab..08b6c08b`）

- 封包 SHA256SUMS.txt `15c152cf2f2cdb4b70f196e4dc80129cbc87e53177c1169317d1256ccf88071c`；changes.patch `f89d554aef62c3c0653b927e19b6a8a14464385ba527eeb2eb1babcb7f5e5f23`；提示 `ccf8e07f45c14da8ffc6d6a35f174085cd1192237d3329beb20efdf4def6bc52`。
- 回覆 sha256 `409b63f2ecbe2fe2c80cd228ea82746c4e2af3df116468b4d77e18ba80169129`，`VERDICT: BLOCKED`：P1 沒帶價格的同意仍可扣 20 則（第一刀 App 確認窗寫 5 則）；P3 券抽 smoke 可能假通過；P3 帳本沒標待套用。三條核實，修在 `1e986fa3`：沒帶價格的同意不准新的加抽，回 429 `practice_draw_update_required`，同 requestId 回放照舊。

### 第 2 輪（差異 `08b6c08b..1e986fa3`）

- 封包 SHA256SUMS.txt `1e5032a91d395cc6d7c8e293ef7c2c98925631ea9efa926f85d77bf3c3aaec26`；changes-delta.patch `4bfca8764fc03736e37aba5425d15183de142ca7fe9495f7c6a2d5b51f1c9557`；提示 `ac26e1877533d6929b71fdba7e78a26cd7b3153004f04681e10cce5a3bbe2ac7`。
- 回覆 sha256 `cd74c5649d042b34ed1722c2990e796a7f0cc174f052ff7e298f1f15fffc871a`，`VERDICT: APPROVED_WITH_RISK`：第 1 輪三條已修；殘餘 P3：第一刀 App 收到 update_required 後再按，提示會被改成「今天的翻牌用完了」（不扣、不自動重送、換窗解除）。Eric 2026-11-04 接受。

## 正式資料庫

- 2026-11-04 `supabase.exe migration up --linked` 只套 `20261103160000_practice_draw_essential_extra.sql`（sha256 `bfd45cbb11cfddb362f3e440f67b27a2711a0180452abd937213be300686caa0`；套前確認是唯一 pending）。
- 唯讀驗證：CHECK `(0, 5, 20)`；claim 只剩含 `p_extra_limit` 的 12 參數簽名，ACL 只有 postgres、service_role；帳本最新 `20261103160000`。

## 殘餘風險

- 第一刀 App 的更新提示會被改寫（上面）；1.0.1 不能加抽、付費頁還寫舊次數（ADR #60）。
- draw_profile 為了永久去重仍撈全歷史扣費紀錄；超過 PostgREST 列數上限時 Edge 會少算加抽次數，只會多問一次 409，RPC 鎖內重數、不多扣。
- PG smoke 只在 PG16 跑過（正式是 PG17）；真機與 TestFlight 未測。

## 測試證據

- Flutter 全套（`08b6c08b`）5339 passed、13 skipped；`1e986fa3` 只改伺服器與文件。
- Deno practice-chat 2131 passed；PG16 smoke（單一交易）29/29。

### 主審 1 回覆全文

**結論：BLOCKED。** 固定快照仍有一項 P1：第一刀 App 可能同意扣 5 則，卻被第二刀 Edge 扣 20 則。需修正後再做差異複審。

審查範圍：`63a4d3ab..08b6c08b`。封包雜湊核對通過；`SHA256SUMS.txt` 的 SHA-256 為 `15c152cf2f2cdb4b70f196e4dc80129cbc87e53177c1169317d1256ccf88071c`。

1. **P1 — 缺少價格仍被視為有效扣費同意**
   
   **位置：** `supabase/functions/practice-chat/draw_handler.ts:235`
   
   **問題與情境：** 第一刀 App 已開啟寫著「5 則」的確認窗，第二刀 Edge 部署後使用者才按確認。舊 App 只傳 `confirmPaidExtra: true`；程式把缺少 `confirmPaidExtraCost` 視為符合現價，因而允許 RPC 扣 20 則，超出明示同意 15 則。這是此次漲價引入的問題，不是範圍外殘餘。ADR 記錄風險不代表 Eric 已接受；`draw_handler_test.ts:397` 甚至明確斷言此請求可以扣費。
   
   **建議修法：** 缺少價格或價格不符時，不允許新的付費加抽；仍呼叫 RPC 並讓既有 requestId 優先回放。舊 App 的付費加抽應要求更新，或另設能驗證已確認現價的協議。補上部署交界測試，斷言不新增事件、不扣額度，且既有成功請求仍能回放。

2. **P3 — 券抽 smoke 可能假通過**
   
   **位置：** `docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh:193`
   
   **問題與情境：** 建立券及執行券抽未檢查成功，券抽錯誤也被丟棄。即使券抽完全失敗，後續兩次一般抽仍會免費，T12 照樣通過，不能據此證明券抽不占免費次數。
   
   **建議修法：** 前置操作失敗立即停止，先確認券已消耗、`bonus_source='subscription_sr'` 事件存在，再驗證免費與加抽計數。

3. **P3 — migration 帳本未區分待套用與已套用**
   
   **位置：** `docs/migrations-ledger.md:11`
   
   **問題與情境：** 檔頭規定正式套用後才新增紀錄，但本次 migration 已列入且沒有 pending 標示；封包中的正式 catalog 證據則顯示尚未套用，容易誤讀部署前置狀態。
   
   **建議修法：** 標明「待授權／待正式套用」，完成後再補實際套用與驗證證據。

其餘檢查結果：

- **Migration：** CHECK 放寬與提供的正式約束一致；函式本體比對未見非預期改動。上限位於訂閱鎖內、兩次回放之後、額度檢查之前；舊 11 參數呼叫、成本 5、測試帳號與券抽排除邏輯保留，權限設定正確。**安全套用依賴整支單一交易**；重跑會在第一步拒絕。
- **Edge／第二刀 App：** 未發現新增的重扣、併發超抽或自動重送迴圈。Edge 少算加抽次數時可能多問一次確認，RPC 仍會擋住超抽。第二刀 App 的同意出口綁定確認窗價格並顯示機率；pending request 優先沿用原 requestId 回放。
- **範圍外殘餘：** 全歷史查詢沒有分頁，以及過期快照補抓失敗後仍可能受既有本機鎖阻擋，屬第一刀已有結構。
- **驗證：** 本輪以 `--no-check` 重跑相關 Deno 測試，**173 通過、0 失敗**。Flutter 全套、PG smoke、PG17、正式 PostgREST 相容性與實機部署交界均**未核實**；封包中的執行結果仍屬撰寫者提供的證據。

VERDICT: BLOCKED

### 主審 2 回覆全文

**第一輪 P1 與兩條 P3 均已修正；未發現本輪修法新增未經同意扣費、資料遺失或憑證外洩。剩下一項舊版介面殘餘風險。**

審查範圍：`08b6c08b..1e986fa3`。封包雜湊全部通過，差異反向檢查通過。`SHA256SUMS.txt` 的 SHA-256：
`1e5032a91d395cc6d7c8e293ef7c2c98925631ea9efa926f85d77bf3c3aaec26`

1. **原 P1：缺少價格仍可扣費——已修正。**  
   位置：`supabase/functions/practice-chat/draw_handler.ts:236、273`；`supabase/migrations/20261103160000_practice_draw_essential_extra.sql:222`。  
   沒帶價格、價格無效或不符現價，都不能開啟 `p_allow_paid_extra`；撞號重試也不會放寬。免費用完後，RPC 在新增事件與扣費之前拒絕。券抽另走不扣訊息額度的路徑。原本「同意 5 則卻扣 20 則」的漏洞已封住。

   **同 requestId 回放保留：** SQL 第 114、161 行的兩次回放檢查均早於同意判斷；缺少價格不會阻止既有成功事件回放，也不新增扣費。新增 handler 測試通過；真資料庫交易仍未核實。

2. **原 P3：券抽 smoke 假通過——已修正。**  
   位置：`docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh:193、199、222`。  
   建券與券抽錯誤會立即退出；另驗證券已消耗及存在一筆 `subscription_sr` 事件。後置斷言失敗雖仍繼續其他檢查，但會累計失敗並讓整支非零退出，不再假通過。Shell 語法檢查通過；作者提供的 PG16「29/29」未獨立重跑。

3. **原 P3：migration 帳本狀態不明——已修正。**  
   位置：`docs/migrations-ledger.md:11`。  
   已明確標示「待 Eric 授權、待正式套用」，並要求套用後補時間與驗證結果。正式環境是否套用，本輪未核實。

4. **P3／殘餘風險：第一刀 App 會鎖住翻牌，重按可能遺失更新提示。**  
   位置：第一刀 commit `63a4d3ab` 的 `practice_chat_api_service.dart:1104`、`practice_chat_providers.dart:1797、1620`、`practice_collection_screen.dart:589、883`。  
   實際程式路徑是：429 轉成額度例外、清除 pending request、設定 `drawQuotaExceeded`，首次顯示更新提示；**不會自動重送、反覆彈確認窗或直接開付費頁**。但已有角色時再次點擊，提示會被改成「今天翻牌用完」，掩蓋必須更新的原因。同窗刷新且免費剩餘為零時，鎖仍保留；換窗後成功補抓到免費次數才解除，因此不是永久鎖死。補抓失敗時，既有鎖可能繼續阻擋。

   建議修法：後續 App 對更新需求使用專用錯誤狀態，保留更新提示並與額度鎖分開；已發布第一刀的此項相容代價需明確記錄。上述為原始碼追蹤，實機未核實。

**第二刀價格傳遞：** `practice_collection_screen.dart:703、783` 的唯一付費同意出口，將確認窗固定的 `shownCost` 同時傳給 controller 與 API；目前所有實際付費確認路徑都帶價格。免費、券抽及 pending 回放不帶付費同意。底層參數仍可為空，並非型別上的永久保證，但漏帶時伺服器會拒絕新扣費。

本輪以 `--no-check` 執行相關 Deno 測試，共 **161 項通過**；migration 測試首次因未開讀取權限失敗，補上唯讀權限後 8 項通過。Flutter、PG 真交易及部署交界實機驗證均**未核實**。殘餘風險未視為 Eric 已接受。

VERDICT: APPROVED_WITH_RISK
