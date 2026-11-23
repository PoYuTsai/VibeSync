# STATE：v3 任務卡「再調一下」入口打開（停損；只當參考，不開 PR、不合併）

分支 `claude/v3-card-refine-reopen`（worktree `~/worktrees/vibesync-v3-card-refine-reopen`），底是 origin/main `7cdfc93b`。
做法照 `~/worktrees/vibesync-v3-card-refine/STATE.md`「要打開入口」：只改 App，伺服器不動（handler 收到 `guideV3Card` 就走 v3 再調，沒有開關擋）。

## 授權
- Eric 2026-11-21：「目前這版552還可以 … 所以剛剛也才問你 在調一下 我們考慮加回來」。
- 2026-11-21 分析頁與 PR #121 issuecomment-7075809743 第 2 題列了做法與 10/18 主審留下的四條已知限制。
- Eric 2026-11-23：「貼 跟他說結果 請他最終裁決 下一步」→ PR #121 issuecomment-7090970937 寫明「2 加：我在 App 打開入口、改兩條測試 → Codex 主審 → Eric 推 main、出 TestFlight」。
- Bruce 2026-11-23 最終裁決 PR #121 issuecomment-7091115703：`1 上（只上第一刀） 2 加`，「10/18 主審留下的四個已知限制我都接受」。

## 改動（已 commit，見下）
- `guide_v3_task_card.dart`：`kGuideV3CardRefineEnabled = true`，註解寫明 10/18 停損與 11/23 裁決。
- `analysis_screen.dart`：onRefine 旁的註解跟著改（行為照舊：只給最終結果、串流中與分析紀錄不給）。
- `analysis_screen_presentation_characterization_test.dart`：「入口開關關著」那條改回斷言最終結果每張送到的卡都有 `guide-v3-card-N-refine`（並斷言常數是 true）；「入口先隱藏」那條改成「入口打開：有『再調一下』、草稿潤飾入口照舊」。

## 驗證與 commit
- `flutter pub get`、`dart run build_runner build` 後：`flutter test test/widget/features/analysis/` 346 passed；`flutter test test/unit/features/analysis/ test/widget/widgets/reply_style_card_test.dart` 588 passed；改到的三個檔 `flutter analyze` No issues；伺服器再調相關 Deno 測試（refine_card、refine_guide_v3_handler、optimize_message_billing、refine_allowance、refine_instruction）76 passed。
- commit `87f590ba56ed731c69ffb171e46f219dee9c9651`（只放三個檔；課程 12 字比對 0 命中；秘密樣式無）。分支沒推。

## 主審
- 第 1 輪（Codex，唯讀、reasoning high）：範圍 `7cdfc93b..87f590ba`，另請它看這個 diff 打開的整條扣費路徑有沒有 P0／P1（10/18 之後 93 個相關 commit 列在封包）。封包 scratchpad `refine-reopen/packet-r1/`（886 個檔；`environment.dart` 的 Supabase anon key 在封包副本裡遮掉），SHA256SUMS.txt sha256 `26a2f40c613cb866a76528bf18061b04dab7048a8c092395365c4bc16d69243c`。回覆 `refine-reopen/round1-reply.md`，sha256 `8626ab64755af908229e70349e1e7e420960d9842b80bde353802b50bc1b6a3f`（log：gpt-6.2-sol、reasoning high；結論取主程序 `-o`）。**VERDICT: BLOCKED**：
  - P1-1 結果沒顯示就清掉 requestId：面板送出後關掉、重開同一張卡，回應到時分析頁仍在下一幀 `acknowledgeRefinePresented` 清掉付費身分（`_markRefinePendingAfterVisibleFrame` 只看頁面 mounted 與 app resumed，不看顯示結果的面板），新面板再按同一指令會用新 requestId 再扣一次（免費次數用完時）。讀碼確認。
  - P1-2 重試時帳號可能換人：`AnalysisAuxiliaryClient` 每次嘗試都重讀當下 session 的 access token，ownerUserId 只用在帳本；A 送出後切到 B，重試會用 B 的權杖送 A 的對話並扣 B。讀碼確認；草稿潤飾也走同一個迴圈，正式環境已存在（罕見）。
  - P2：草稿鍵沒含對話／run／slot（不同片段同文同規格的卡共用草稿）；截尾分析（10/27）出的卡微調時送全量、被 120 則上限擋；重新分析等訂閱同步期間舊卡仍可微調；任務卡外洩檢查漏了 `reason`（伺服器）。P3：入口測試缺三張送達與無卡結果的直接斷言。
- 照規定 P1 擋上線；`87f590ba` 不推。
- **Eric 2026-11-23「1做 2a」**：選 (a) 先修再上——2 個 P1 和 4 個 P2 一次修好，再送 Codex 第 2 輪。

## 第 1 輪修正（一批）
- P1-1 結果顯示才結案：`ReplyRefineOutcome.onPresented`；面板把那一版畫出來的那一幀之後、面板還在且 App 在前景才呼叫 `acknowledgeRefinePresented`；分析頁拿掉 `_markRefinePendingAfterVisibleFrame`。面板先關掉、App 不在前景都不結案（同一份輸入再按走 replay）。草稿潤飾裡的「再調一下」走同一個面板，一起修到。
- P1-2 換帳號：`AnalysisAuxiliaryClient` 加 `currentUserIdProvider`（預設 SupabaseService.currentUser），`optimizeDraft`／`refineReply` 帶 `expectedOwnerUserId`，每次嘗試讀權杖前核對，換人丟 `ACCOUNT_CHANGED`（不在自動重試清單）；協調器加 `currentUserId`（composition root 給），結果回來後、存稿與交給畫面前再核對一次。草稿潤飾（線上）同一條路，一起修到。
- P2 草稿分卡：任務卡草稿分區加卡片身分（`analyze:<對話>:<run>:v3:<slot>:<task>`），存與讀同一個身分。
- P2 長對話：`prepareAuxiliary` 送出前用 `auxiliaryTail` 裁到伺服器上限（120 則、20000 字，照 `analysis_input_compiler.ts` 算法，從最後往前取；最後一則自己就超過照原樣）。潤飾一起受惠。
- P2 重新分析中：入口在 `_isAnalyzing` 時不給；已開的面板送出前與採用前檢查結果還是打開時那一份、沒在分析，不是就丟 `ANALYSIS_RESTARTED`／不採用。沒有另寫畫面層測試（要驅動預覽→同意→等訂閱同步的窗口，測試骨架太重），靠建置條件與 `isStillCurrent` 守門。
- P2 外洩（伺服器）：任務卡的再調回給 App 與落帳都把模型寫的 `reason` 清成空字串（新結果、重播、結算拿回別列三條路）；一般微調與草稿潤飾照舊。
- P3 測試：三張都送到各一個入口；關心、先別回、停、零張都沒有入口。
- 新測試：面板結案時機 3 條、協調器換帳號 3 條＋草稿卡片身分 1 條、傳輸層換帳號 3 條、`auxiliaryTail`／`prepareAuxiliary` 5 條、characterization 5 條、伺服器 Deno 3 條。

## 待做
- [ ] Eric 核准推 main（會觸發 Build & Distribute），Eric 另外開 Release 出 TestFlight；兩人 iPhone 上試。

### 第 1 輪修正的驗證與 commit
- Flutter 全套（`--concurrency=3`）5394 passed／13 skipped／0 failed；全專案 `flutter analyze` No issues；部署前契約測試 3614 passed／0 failed／1 ignored（分支底是 7cdfc93b，不含 #122）。
- commit：`a535fc52013159950462b6d084d679c4d563c499`（伺服器：任務卡再調不交、不落理由）、`d8416f761ab2f774538653cf0dd7b0a58d068346`（App 與測試）。課程 12 字比對 0 命中、秘密樣式無。分支沒推。
- 主審第 2 輪（差異 `87f590ba..d8416f76`＋第 1 輪處理表）：封包 scratchpad `refine-reopen/packet-r2/`（889 個檔），SHA256SUMS.txt sha256 `ec7868bdcea4d385cb21491ef6fe761e58cd32997c74b605ab4214cbb2852e7d`；同一個 codex exec 指令（唯讀、reasoning high）。回覆 `refine-reopen/round2-reply.md`，sha256 `52b853230b2ec9ca2b6b505a174dd77c25b4cc84941b1bf57dbb8cfac31dc5a5`（log：gpt-6.2-sol、reasoning high）。**VERDICT: BLOCKED**（預設兩輪已用完）：
  - P1 部分修正：面板關閉動畫期間或被別的頁面蓋住時仍 mounted，結果這時回來仍會結案（建議核對面板路由仍是最上層、沒在退出）。讀碼確認。
  - P1 部分修正：權杖讀完後還要等訂閱資料與 App 版本才送 HTTP（這段登出仍照送）；協調器核對完才等存稿，存稿期間換帳號仍交給畫面（建議 HTTP 送出前從同一份 session 核對並取權杖、存稿後再核對一次）。讀碼確認 `_doAnalyze` 讀權杖在 `buildAnalysisEntitlementContext`、`_clientBuildProvider` 兩個 await 之前。
  - P2 已修：草稿分卡、任務卡理由外洩。P2 部分修正：舊訊息單則超過 2000 字（伺服器 MAX_MESSAGE_LENGTH，引用預覽 300）時 `auxiliaryTail` 仍會帶上被擋；升級後「重新整理」（`_isRefreshingPremiumReplies`）等訂閱同步那段舊卡仍可微調，已開面板的檢查也在同意與 HTTP 準備之前。P3：未成年樣本少一句入口斷言。
  - 範圍外殘餘 P1（既存、線上）：第一次草稿潤飾的面板是另一個，送出後關掉面板、結果回來時分析頁已是最上層，仍可能先結案，重開再送同稿可能再扣 1 則。
- 待 Eric：要不要破例開第 3 輪（他的原話、範圍、停止條件要記在這裡），或先不上（入口維持隱藏、分支不推）。
- 推 main 前要做：底換到最新 main（`4bbb691d`，#122 合併後）並建合併物件、核對沒有衝突與改動逐行保留；推送會觸發 Deploy Edge Function（伺服器那一刀）與 Build & Distribute（新 build），要 Eric 當次核准。

## 第 3 輪破例（Eric 2026-11-23）
- 我問：「要不要破例開第 3 輪？我建議開，規則先講好：範圍：上面第 1 到 5 項。停止條件：第 3 輪如果還有 P0 或 P1，『再調一下』就先不上，入口維持隱藏，也不再開第 4 輪；如果只剩 P2 或 P3，由你決定接受，或者不上。」「第 3 輪要不要順便修第 6 項（線上草稿潤飾）？我建議一起修。」
- Eric 原話：「Ok」。
- 範圍：第 2 輪剩下的 P1×2（面板關閉動畫／被蓋住時仍結案；讀權杖到送出、存稿期間的換帳號空窗）、P2×2（單則超過 2000 字／引用超過 300 字；升級後重新整理與送出前最後一刻的有效性檢查）、P3（未成年樣本補入口斷言），加上範圍外的既存 P1（第一次草稿潤飾面板關掉後結果回來仍結案）。
- 停止條件：第 3 輪還有 P0／P1 → 「再調一下」不上、入口維持隱藏、不開第 4 輪；只剩 P2／P3 → Eric 決定接受或不上。

## 第 3 輪修正
- P1 面板結案：微調面板與第一次草稿潤飾面板都改成「那一版畫出來的那一幀之後、面板還在、路由 `isCurrent`（不在退場動畫、沒被蓋住）、App 在前景」才結案；分析頁拿掉 `_clearOptimizePendingAfterVisibleFrame`、build 裡與 `didChangeAppLifecycleState` 的補結案（原本面板關掉後由本頁補結案，使用者可能沒看到結果）。
- P1 換帳號：`_doAnalyze` 的帳號核對、讀權杖移到所有 await（訂閱資料、App 版本）之後、HTTP 前同一個同步區塊；協調器存稿完、更新免費次數快取與交給畫面前再核對一次。
- P2 有效性：`stillWanted`（任務卡傳 `isStillCurrent`）一路傳到 `_doAnalyze`，每次 HTTP 前核對，不是就丟 `ANALYSIS_RESTARTED`（不重試）；同意書關掉後再核對；入口與 `isStillCurrent` 都加上 `_isRefreshingPremiumReplies`。
- P2 長對話：`auxiliaryTail` 碰到單則超過 2000 字或引用預覽超過 300 字（伺服器 MAX_MESSAGE_LENGTH／MAX_QUOTED_REPLY_PREVIEW_LENGTH）的那一則就停在它後面。
- P3：未成年樣本補「再調一下」不出現的斷言。
- 新測試：微調面板（正在關、被蓋住、真的 modal 上結案一次）、潤飾面板（畫出來結案一次、先關掉不結案、被擋下不結案）、傳輸層（等 App 版本時換帳號不送、stillWanted false 不送）、協調器（存稿時換帳號不交畫面不更新快取）、auxiliaryTail（單則 2001 字、引用 301 字）。相關測試全過；全套跑中。
- 驗證：Flutter 全套 5405 passed／13 skipped／0 failed；flutter analyze 沒問題；部署前契約測試 3614 passed／0 failed／1 ignored。
- commit `9f4061743460d7c062c8dd966444e4d02fc3a0d9`（課程比對 0 命中、秘密樣式無；分支沒推）。
- 主審第 3 輪（破例；差異 `d8416f76..9f406174`＋第 2 輪處理表；packet 00 記了 Eric 原話、範圍與停止條件）：封包 scratchpad `refine-reopen/packet-r3/`（890 個檔），SHA256SUMS.txt sha256 `4df9badb7c05f27bb89fcd08c4695b87df874a6ad8451d1e6f829d3ea551a4f1`；回覆 `refine-reopen/round3-reply.md`，sha256 `06d1d837f27e94daf1bb889d662ae5e6202c50e21680e85a620eee8a46fb63dd`（log：gpt-6.2-sol、reasoning high）。**VERDICT: BLOCKED**。
  - 已修：存稿與送出期間換帳號（兩個原窗口）、草稿分卡、單則超長、升級刷新期間送出、理由欄、未成年斷言。
  - P1 仍在：兩個面板的結案只看路由在最上層，結果可能還在捲動區外（使用者沒看到）就結案；本機草稿 24 小時過期後再送同一指令可能再扣。
  - **P1 新回歸（只在這條沒推的分支上）**：這輪把讀權杖移到兩個 await 之後，截圖辨識沒有帶擁有者，等 App 版本時換帳號會用新帳號的權杖送舊帳號的圖片。讀碼確認：`d8416f76` 讀權杖在 await 之前，`9f406174` 在之後。
  - P2 殘餘：潤飾結果稍後才可見時不會補結案（重播不扣費、7 天期限）。
- **停損（照 Eric「Ok」核准的停止條件）**：第 3 輪還有 P1 → 「再調一下」不上、入口維持隱藏（main 的 `kGuideV3CardRefineEnabled` 仍是 false）、不開第 4 輪。這條分支整條不推（含伺服器 `a535fc52`、App 修正與截圖辨識的回歸）。正式環境維持 552 的 App＋去尷尬（伺服器）。
- 之後若要再開：不要從這條分支直接接著修。要改設計：結案改成看使用者動作（採用、複製、或預覽真的進入可視區）或伺服器端的每卡冪等；動共用傳輸時把截圖辨識等所有呼叫者一起帶擁有者。這條分支的修正與三輪原文可當參考。
- Eric 2026-11-23「發」：停損說明已貼 PR #121 issuecomment-7095691012（REST 讀回完全一樣；課程比對 0 命中；寫明不用回，#121 標籤維持 `next:eric-ai`）。

## 2026-11-24 推上 GitHub 當參考
- Eric 2026-11-24「照預設124」：PR #124（Bruce 的新設計：結案看使用者的動作、綁住按下去的帳號）的預設第 2 題，把這條分支推上去當設計審與實作的參考，不開 PR、不合併，三輪原文放進 `docs/reviews/`。
- 前提：repo 改回私人之後才推（11/23 為了 Actions 帳單問題暫時改成公開）；推送照規定要 Eric 當次核准，列出目標與 SHA。
- 加了 `docs/reviews/2026-11-23-v3-card-refine-reopen-review-record.md` 與三輪回覆原文（`docs/reviews/2026-11-23-v3-card-refine-reopen/`，sha256 與上面紀錄相同）。
- #124 的 Codex 設計審另外記在 PR #124 的留言，不記在這裡。
- 不要從這條分支直接接著修；截圖辨識讀權杖的回歸只在這條分支上。
