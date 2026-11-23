# 「再調一下」改成看使用者的動作結案，並綁住按下去的帳號

依據：

- Eric 2026-11-23 在 #121 的留言：任務卡「再調一下」照 Bruce 11/23 的裁決（2 加）打開入口送 Codex 主審，三輪都 BLOCKED，第 3 輪還有 P1；照事先定的停止條件不開第 4 輪。之後要再開得改設計（結案看使用者的動作，或伺服器端每張卡各自冪等）。
- Bruce 2026-11-23 選定：動手才結案＋綁帳號；「再來一版」算新的一次；草稿潤飾後的「再調一下」一起修；先寫設計文件給 Eric 看、送 Codex 設計審，過了才寫程式。

狀態：設計草案，還沒寫程式。風險等級 R2/R3（扣費與免費次數的結案、Edge 請求多一個欄位）。

## 一句話

付費身分只在使用者對畫面上那一版動手時才結案；每次請求都綁住按下去的帳號，App 和伺服器兩邊都擋。不改資料庫，不改扣費規則。

## 現況

- 正式環境：App 552，加上伺服器去尷尬第一刀（`ANALYZE_GUIDE_V3_AWKWARD_FIX`，#122 已併進 main `4bbb691`）。
- 任務卡「再調一下」的伺服器那半 10/18 已上線（帶卡片規格的微調、任務卡定稿檢查、`guideV3CardChecked`）。App 入口被 `kGuideV3CardRefineEnabled = false` 關著（`lib/features/analysis/presentation/widgets/guide_v3_task_card.dart:32`）。
- 11/23 重開那三輪的修正在 Eric 本機分支 `claude/v3-card-refine-reopen`，沒有推上 GitHub，三輪審查原文也不在 repo。這份的根源分析是從 #121 留言和 main 上的程式推出來的。

## 問題出在哪

先講不用改的：伺服器帳本是穩的。同一個付費身分（每次「再調一下」帶的 requestId）結算時，結果和扣費一起寫進帳本，只扣一次；之後同一個身分再送，伺服器重播同一份、不扣（`supabase/functions/analyze-chat/optimize_message_billing.ts:201`、`optimize_refine_flow.ts`）。免費次數也用同一個身分當冪等鍵（`refine_free_claims`）。所以只要 App 一直帶同一個身分，就不會重扣。

問題在 App 的兩個地方，都是用「那一刻的狀態」去猜：

1. **結案時機是猜的。**
   - 結果一回來、存好草稿，App 只要看到「分析頁還在、App 在前景、畫了一幀」，就把付費身分結案（`lib/features/analysis/presentation/screens/analysis_screen.dart:3705`、`:3774`）。
   - 但結果是畫在「再調一下」面板裡，面板在「調整中…」時可以往下滑掉（`showReplyRefineSheet` 用 `showAppSheet`，`lib/shared/widgets/brand/app_sheet.dart:16-17` 預設可關）。滑掉之後結果回來，分析頁還在，照樣結案。
   - 結果：付了沒看到；再按同一個指令被當成新的一次，再用掉一次免費次數或扣 1 則。草稿快取（24 小時）多半能把「上次調過的」救回來，但卡片字在這之間改過、或超過 24 小時，就救不回來。
2. **背景重試可能換了人。**
   - 送出失敗時最多自動重試 2 次（間隔 1、2 秒），每一次都重新讀「現在登入的帳號」的 token（`lib/features/analysis/data/services/analysis_auxiliary_client.dart:254`、`:372`）。
   - 中途換帳號，下一次重試就用 B 的 token 送出 A 的對話和 A 的身分：A 可能已經扣過（第一次其實成功、只是回應斷了），B 又扣一次；B 的帳本存了用 A 的對話調出來的字。
   - 伺服器只看 token 是誰（`supabase/functions/analyze-chat/analyze_chat_handler.ts:298`），不知道這筆是 A 發起的。

兩個都靠那一刻的狀態判斷：補了「面板關掉」，還有「面板被別的視窗蓋住」「剛好切到背景那一幀」……所以每一輪都找得到更窄的空檔。

這是共用程式，照程式看線上也有：

- 草稿潤飾後的「再調一下」（`lib/features/analysis/presentation/widgets/draft_polish_sheet.dart:391`）走同一條 `_refineReply`，第 1 個空檔現在線上就有。
- 潤飾和所有「再調一下」都走同一個重試迴圈，第 2 個空檔也在線上。
- 草稿潤飾本身用另一種猜法：等分析頁回到最上層才結案（`analysis_screen.dart:3526`、`:4461`）。潤飾面板在處理中被滑掉時，結果回來就會結案。這一項不在 Bruce 選的範圍，見「要 Eric 決定」第 3 題。

## 規則一：什麼時候結案

付費身分只在使用者對面板上看得到的那一版做這兩件事時結案：

| 使用者做了什麼 | 結案嗎 | 之後同一句、同一個指令再按 |
|---|---|---|
| 選了調過的某一版、按「用這一版」 | 結掉那一版的身分 | 新的一次，照常計次 |
| 回到同一版、再按同一個指令（再來一版） | 先結掉畫面上那一版的身分，再開新的一次 | 這一次就是新的，照常計次 |
| 結果回來、畫面畫好 | 不結案 | 重播同一份，不扣 |
| 調整中把面板滑掉、切背景、App 被殺或閃退、換頁 | 不結案 | 重播同一份，不扣 |
| 換帳號 | 不結案，身分留給原帳號 | 原帳號登回來再按：重播，不扣 |
| 出錯、被擋 | 不結案（照舊） | 照舊 |

細則：

- 「再來一版」只認這一次打開面板後出現過的版本：面板記下每一版是用哪一句、哪個指令調出來的。打開面板時從草稿快取帶回來的「上次調過的」不知道當初的指令，不算。這時按同一個指令會重播同一份，面板直接選回那一版、提示「這就是上次調好的，沒有另外扣」；再按一次才算再來一版。
- 再來一版只結掉「畫面上那一版」的身分。如果同一句同一個指令還有一個沒看過的結果（例如上一次送出後回應斷了），按下去先重播那一份，不另外扣。
- 伺服器拒絕這個身分時照舊換新身分（`INVALID_OPTIMIZE_MESSAGE_REQUEST_ID`、`OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH`，見 `optimize_request_runner.dart`）。
- 拿掉所有「等一幀、看前景、看最上層」的結案判斷。使用者動手一定是在那一版已經畫在畫面上之後，所以沒有時間空檔。

## 規則二：綁住按下去的帳號

App：

- 按下去那一刻記住帳號（`_refineReply` 已經有 `ownerUserId`），一路帶到送出。
- 每一次送出前（含背景重試）都核對目前登入的還是不是這個帳號。不是就停、不送，回「帳號已切換，這次沒有送出，不會扣額度」。這個錯誤不重試、不換身分。
- 請求多帶 `expectedUserId`。
- 結果回來時帳號已經換了：不顯示；草稿照舊存在原帳號名下；身分照規則一不結案，留給原帳號。

伺服器（analyze-chat）：

- 驗完 token 後、在讀帳本、算額度、呼叫模型之前，先比 `expectedUserId` 和 token 的帳號。不一樣就回 409 `ACCOUNT_MISMATCH`：不讀帳本、不呼叫模型、不佔免費次數、不扣。
- 格式錯（不是 UUID 字串）回 400，一樣不扣。
- 沒帶這欄（舊 App）行為一字不變。
- 欄位有帶就比，跟哪種請求無關；這次 App 只在潤飾與「再調一下」帶。

App 的核對擋掉大部分情況，伺服器的比對保證一定擋得到。扣費對象永遠是按下去的那個帳號，不靠時間點。

## App 要改的地方

- `lib/features/analysis/application/reply_iteration_coordinator.dart`：
  - `runRefineRound` 多兩個參數：再來一版時要結掉的那一版身分（只有跟目前找到的身分是同一顆才結）、發起帳號。
  - 新增 `acknowledgeRefineAdopted(requestId)`：記住這次畫面裡用過的身分（新開的、重播沿用的都算），按「用這一版」時結掉；找不到（例如草稿快取帶回來的）就不動。
  - 拿掉 `acknowledgeRefinePresented`。
  - 結果回來後核對帳號。
- `lib/features/analysis/presentation/widgets/reply_refine_sheet.dart`：每一版記下用哪一句、哪個指令調出來；送出時判斷是不是再來一版；回來的字跟面板上某一版一模一樣時直接選回那一版、顯示提示；「用這一版」照舊回傳 requestId。
- `lib/features/analysis/presentation/screens/analysis_screen.dart`：拿掉 `_markRefinePendingAfterVisibleFrame`；任務卡（`onAdopted`）和一般複製兩條路，採用後都呼叫 `acknowledgeRefineAdopted`。
- `lib/features/analysis/application/ports/reply_iteration_ports.dart`、`lib/features/analysis/data/services/analysis_auxiliary_client.dart`：潤飾與「再調一下」的呼叫多帶發起帳號；`_analyze` 每一次送出前核對；請求帶 `expectedUserId`；新錯誤碼 `ACCOUNT_CHANGED` 不放進可重試清單。
- `lib/features/analysis/data/services/optimize_message_request_session.dart`：身分會留比較久，加過期清理。只刪讀得懂、而且超過 7 天的列（伺服器 7 天後本來就不能重播）；讀不懂的列照舊不刪。這些列放在設定箱裡，設定箱整個載進記憶體，不清會越積越多。
- `lib/features/analysis/presentation/widgets/guide_v3_task_card.dart`：最後一個 commit 才把 `kGuideV3CardRefineEnabled` 改成 `true`，連同兩條鎖住入口關閉的測試（`test/widget/features/analysis/analysis_screen_presentation_characterization_test.dart:1117`、`:1136`）。

## 伺服器要改的地方

- `supabase/functions/analyze-chat/analyze_chat_handler.ts`：讀 `expectedUserId`，照規則二的位置比對。
- 不動：帳本、結算、免費次數、重播、任務卡定稿、資料庫。沒有 migration。
- 部署：push main 會自動部署 analyze-chat（要 `--no-verify-jwt`，workflow 已處理），要 Eric 當次核准。先上伺服器或先上 App 都安全：還沒更新的伺服器不認這欄，只是少一層保護，App 端的核對照樣有效。

## 使用者會看到的變化

- 調整中把面板滑掉，再打開同一張卡按同一個指令：拿到剛剛那一版，不扣（現在會再扣一次）。
- 看得到上一版時再按同一個指令：出新版本，照常計次（跟現在一樣）。
- 調整中換帳號：新帳號什麼都沒扣；原帳號之後再按同一個，拿到那一版、不扣。
- 草稿潤飾後的「再調一下」也照這樣。任務卡入口在最後一個 commit 才打開。

## 測試

照專案習慣，每一項都用改壞的版本確認測試會失敗。

App（`test/unit/features/analysis/application/reply_iteration_coordinator_test.dart`、`test/unit/features/analysis/data/services/optimize_message_request_session_test.dart`、`test/widget/features/analysis/reply_refine_sheet_test.dart`、`test/unit/features/analysis/data/services/analysis_auxiliary_flows_characterization_test.dart`）：

- 結果回來、畫面畫好，身分都不結案；調整中滑掉面板後再按同一個：帶同一顆 requestId，假帳本只扣一次。
- 按「用這一版」只結掉那一版；再來一版先結掉畫面上那一版再開新的；有沒看過的結果時先重播、不結案。
- 回來的字跟面板上某一版一樣：不多出一版、顯示提示。
- 兩次重試之間換帳號：第二次不送、不換身分、回 `ACCOUNT_CHANGED`；結果回來時帳號已換：不顯示、不結案。
- 請求帶 `expectedUserId`；過期清理只刪讀得懂且超過 7 天的列。

伺服器（`supabase/functions/analyze-chat/refine_guide_v3_handler_test.ts`，沿用 `guide_v3/refine_harness.ts`）：

- 帳號不符回 409：沒有讀帳本、授權免費次數、結算、呼叫模型。
- 格式錯回 400；沒帶時回應跟現在一字不差；潤飾、一般「再調一下」、任務卡的再調都適用。

要跑：`flutter analyze`、`flutter test`、`tools/ci/edge-contract-tests.sh`。

## iPhone 驗收

不要用測試帳號（測試帳號不計次）：

1. 任務卡按「更幽默」，調整中把面板滑掉；再打開同一張卡按「更幽默」：拿到剛剛那一版，免費次數沒有多少 1。
2. 看得到第一版時，回到原句再按同一個指令：出新版本，次數少 1。
3. 調整中到設定登出，換另一個帳號登入：新帳號的次數完全沒動。
4. 草稿潤飾後的「再調一下」照第 1 項再做一次。

## 上線順序

1. Eric 看這份；送 Codex 設計審（唯讀，看這份與相關程式）。過了才寫程式。
2. 一個 PR、兩刀：伺服器加帳號比對；App 改結案規則、帳號核對、過期清理，最後一個 commit 打開任務卡入口。主審找沒寫這份程式的模型家族，停止條件由 Eric 定（這次是三輪不過就停）。
3. Eric 核准推 main：自動部署 analyze-chat，並觸發 Build & Distribute。
4. Eric 出 TestFlight，照上面四項在 iPhone 驗收。
5. 出問題時：入口開關改回 `false` 出新版；伺服器的比對只擋帳號不符的請求，不影響其他人。

## 已知取捨

- 身分留比較久，「伺服器更新後，重播的舊結果過不了新的檢查」（10/18 已知限制 1）會稍微容易遇到：一樣不重扣，但那一句、那個指令要換指令或改字才拿得到新的。
- 10/18 主審留下、Bruce 11/23 接受的四個已知限制照舊：扣了卻拿不到能用的結果（極少數）、調完偏離原本用途、空格旁邊被補上編出來的身分、結算失敗時免費次數不退。
- 同一句同一個指令，沒看過的結果 7 天內都可以免費拿回；看過但沒採用的，再按算再來一版、照常計次。
- 換手機或重裝 App 時本機身分不見，跟現在一樣：剛好回應斷掉又重裝才可能多扣一次，不在這次範圍。

## 不選的方案

- **伺服器端每張卡各自冪等**（伺服器用帳號、分析、卡位、原句、指令自己算身分）：本機身分丟了也不會重扣，但要改資料庫與 Edge 格式；換帳號和再來一版還是要靠上面兩條規則。之後要加固再談。
- **採用才扣**：最公平，但等於重做計費，還要另訂每天生成上限來控 AI 成本，是 Eric 的產品決定。
- **繼續補時間點**（例如調整中不准滑掉面板）：只堵得住一個空檔，App 被殺、切背景、換帳號一樣會漏，就是前三輪走的路。

## 請 Codex 設計審回答

1. 規則一能不能保證「沒動手就不結案」，因此不會再有「沒看到就結案」的時間空檔？有沒有漏掉的結案路徑？
2. 規則二能不能保證每一次扣費都落在按下去的帳號？App 核對和伺服器比對之間還有沒有空檔？
3. 身分留比較久（最多 7 天），有沒有新的重扣或拿不到結果的路？
4. 要動的檔案和測試有沒有漏？

## 要 Eric 決定

1. 這個方向（Bruce 已選）可不可以送設計審。
2. 把本機分支 `claude/v3-card-refine-reopen` 推上來（不用開 PR），或把第 3 輪審查原文放進 `docs/reviews/`，讓設計審能對著真正的 P1 看，三輪寫好的測試也可能沿用。
3. 草稿潤飾本身（不是潤飾後的「再調一下」）也用猜的方式結案：要同一個 PR 一起改，還是另開？建議另開，這個 PR 比較好審。
4. 誰實作：Bruce 這邊開分支和 PR，或 Eric 那邊接手。
