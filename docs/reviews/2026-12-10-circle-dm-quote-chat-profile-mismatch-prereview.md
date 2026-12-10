# 私訊引用：聊天在關係列是別位她時也不用引用（規格修訂四十八）預審紀錄（2026-12-10）

## 審了什麼

- 範圍：Eric 2026-12-09 在 #168 的留言決定，聊天（9a）在這一場的關係列是別位她時也不用引用，比照教練提示與拆解卡的 `profile_mismatch`，另開一張 PR（issue #171 列的第 3 張）。
  - `handler.ts` 的聊天引用查詢：handler 已經認出角色不符（`threadProfileMismatch`）時整個不查，直接當作 `profile_mismatch`，聊天照常。
  - `circle_dm_quote.ts`：`profile_mismatch` 的註解改成三條路都會用。
  - `circle_dm_quote_handler_test.ts`：新增一條。
  - 規格修訂四十八與 runbook。
- 審 `f92ecce6..0b325864`，2 筆 commit：
  - `cf17ab58`：程式與測試。
  - `0b325864`：規格修訂四十八與 runbook。
  - 審的時候都只在本機，疊在私訊引用兩項必修那張（當時的 `f92ecce6`，還沒推）後面。那張之後補了預審的修正與紀錄（`0b37e38e`、`802c5733`、`b651afdb`），這兩筆原樣移到 `b651afdb` 後面，沒有衝突，現在是 `aa2b28af`、`5457b4db`。`git patch-id --stable` 跟審過的兩筆一樣，改的內容沒變。
- 預審者：另一個獨立的 Claude 子代理。
  - 它只讀，worktree 沒有改動（HEAD 仍是 `0b325864`）。變異測試在 scratchpad 的副本做。沒有叫任何模型 API，沒有連網。
  - 跑了這些測試，全過：`circle_dm_quote_handler_test.ts` 加 `circle_dm_quote_test.ts` 106 條；相鄰的五支（足跡、足跡固定答案、standard 分類器、agency 等價、記憶摘要）88 條。
  - 給它的說明 sha256 `32c87a2736b6ae7cf0f1d1cbf27e42aa360c64547016555e34a22fd6b75e6d8c`；它的回覆 sha256 `23ad6b29f53bafae52c09601d2448b14cb14e5140672207628dda2b8dd9e6004`。
  - 這是預審，不是主審。這張改了聊天的 Edge 行為（旗標關著時碰不到），算 R2。主審由 Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。

## 結論

- `APPROVED`：沒有 P0、P1、P2；4 個 P3，都不擋合併。
- 修正（`ac92fabc`、`46b22775`，以及這份紀錄）沒有再給預審者看；整張 PR 由主審看。

## 問題與處理

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P3 | 測試沒守住「關係列是別位她時，沒帶引用或旗標關不能多出 log」：沒帶引用的那一次沒檢查引用的 log 是空的，也沒有「旗標關＋關係列是別位她＋帶引用」的案例。預審者在副本把條件改成先看角色（兩種改法：不看旗標、不看有沒有帶引用），整份 practice-chat 測試照樣全過。 | 修（`ac92fabc`）：原本那條加上沒帶引用時一行引用的 log 都不記；新增一條，旗標關的 4 種設定加上關係列是別位她，帶不帶引用逐位元組一樣、不記 `profile_mismatch`。 |
| 2 | P3 | 新測試的設定沒有叫到逐輪分類器，註解卻寫「含分類器，如果有叫到」。分類器也看不到引用，現在只靠程式結構保證。 | 修（`ac92fabc`）：比照旗標關的那條，beginner、game、standard 三種都先確認分類器真的被叫到，再比聊天、分類器、資料庫讀寫、回應與其他 log 逐位元組一樣。同一位她的對照也逐一模式跑，分類器看得到引用的那一則。 |
| 3 | P3 | 兩個既有設計的邊角，文件都沒寫。(a) 關係列讀取失敗時不算角色不符，引用照查照用；要「讀取失敗」又剛好「那一列是別位她」才會把別位她的貼文放進來，機率很低，跟提示、拆解卡、足跡記憶一致，也不比修之前差，但沒有測試釘住：多加 `|| threadFetchFailed` 整份測試照樣全過。(b) beginner 與 game 在不符的那一輪照常把關係列改成請求選的這一位，下一輪就不算不符，所以實際上只擋第一輪。 | 程式不改。(a) 用測試釘住：關係列讀取失敗時引用照用（`ac92fabc`）。規格 9.2 PR-9a 的「查詢」那條補這兩點，也寫明 standard 遇到角色不符不寫關係列、同一場之後每一輪都不用（`46b22775`）。讀不到時要不要也不用，**由 Eric 決定**。(b) 的寫入在 `handler.ts` 的 assisted 那段核對過：算出關係分數時，`upsertRelationshipThreadFailOpen` 帶的是請求選的 `profileId`。 |
| 4 | P3 | runbook「帶引用的聊天每一輪多兩次唯讀查詢」現在是上限。這個分支疊在還沒合併的修訂四十七那張後面，PR 要先指向那一張，或等它合併後再指向 `main`，修訂編號才對得上。 | 修（`46b22775`）：runbook 補「這一場的關係列是別位她時不查」。PR 的目標分支寫在 PR 說明。 |

## 預審者核對過、沒有問題的部分

- 旗標任一個不是嚴格的 `"true"`、或沒帶引用時，查詢還是 null：不 await、不讀、不記。旗標全關、只開一個、沒帶引用三種都沒有引用的 log，抽卡紀錄讀 0 次。
- 同一位她時照舊走 `resolveQuotedMoment`，行為不變。
- 角色不符時：
  - 不呼叫 `resolveQuotedMoment`。抽卡紀錄讀 0 次，貼文 RPC 只剩原本貼文記憶的那一次。
  - log 是 `practice_circle_dm_quote_ignored`、`reason: profile_mismatch`，沒有 `mode`。
  - prompt 沒有 `herCircleOpening`，可見文字的守門不帶引用標籤，分類器用的是同一個陣列。
  - 鍵的格式不對、或帶的是另一位她的鍵時，也記 `profile_mismatch`。這跟提示與拆解卡「先看不符」的順序一樣，也符合文件說的「鍵也不看」。
- `threadProfileMismatch` 只在兩處設值，都在分流到各模式之前，查詢開始後不會再變。
- 修訂四十八、9.2（PR-9a、PR-9b、PR-10）、13.2、第 16 節與 runbook 的寫法都跟程式對得上。runbook 把這張列成開引用旗標前要先合併是對的：拿掉修正後，另一位她的貼文確實會放進聊天（變異驗過）。
- 變異測試（在副本）：拿掉修正、原因寫錯、條件反過來、照讀資料庫再丟掉結果、不符時不記 log，五種都被抓到。三種條件重排與 `|| threadFetchFailed` 當時沒被抓到，就是第 1、3 項。
- `deno fmt --check`：`handler.ts`、`circle_dm_quote.ts` 通過。測試檔當時的兩處格式問題是基準原本就有的；兩項必修那張的 `802c5733` 已經排好，這兩筆移過去之後整支通過。

## 沒能驗證的

- 這張沒有真模型的部分：角色不符時送出的就是沒帶引用的那一份 prompt，旗標關著時碰不到。
- 正式環境裡「關係列是一位、請求選另一位」有多常見：開旗標後看 `practice_relationship_thread_profile_mismatch` 與 `profile_mismatch` 的 warn 數。

## 修正之後的驗證

- 變異測試 7 個全抓到（對 `ac92fabc` 的測試）：條件先看角色（旗標與引用都不看、只看有沒有帶引用、只看旗標）、多加 `|| threadFetchFailed`、原因寫錯、條件反過來、整段拿掉。每次跑完都還原 `handler.ts`，`git status` 只剩測試檔的改動。
- 5 支相關測試（`circle_dm_quote_handler_test.ts`、`circle_dm_quote_test.ts`、`circle_footprint_flag_off_golden_test.ts`、`circle_footprint_handler_test.ts`、`standard_agency_classifier_test.ts`）在 `ac92fabc` 上 164 過、0 失敗。
- `circle_dm_quote_handler_test.ts` 通過 `deno fmt --check` 與 `deno lint`。
- 整份 Edge 契約清單（`tools/ci/edge-contract-tests.sh`，Deno 2.9.8）在 `46b22775` 上 5028 過、0 失敗、1 略過。之後的 commit 只加這份紀錄。
