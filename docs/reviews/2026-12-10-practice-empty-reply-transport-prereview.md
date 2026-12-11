# 練習聊天：供應商回空內容改回傳輸類（規格修訂四十九）預審紀錄（2026-12-10）

## 審了什麼

- 範圍：
  - `provider_json_body.ts`（新檔）：`claude.ts`、`deepseek.ts` 共用。HTTP 200 的內容先整段讀成文字：空的（或只有空白）丟 `*_empty_body`，有內容但不是 JSON 的丟 `*_invalid_json`，型別都是 `SyntaxError`；讀內容時逾時照舊是 `*_timeout`。
  - `telemetry.ts`：`*_empty_body` 算 `provider_error`（傳輸類），排在型別判斷之前；兩個 `*_invalid_json` 改成完整相等。
  - 測試：`claude_test.ts`、`deepseek_test.ts`、`telemetry_test.ts`、`index_test.ts`。`index_test.ts` 測教練提示與拆解卡各 4 種組合，錯誤由真的 `callClaude` 丟出。
  - CI 清單加 `practice-chat/claude_test.ts`；規格修訂四十九與 runbook。
- 審 `95caa2bd..22bb7930`，3 筆 commit：`a7c0eab3` 程式與測試、`23d5034c` CI 清單、`22bb7930` 規格與 runbook。審的時候程式只在本機，接在 main 的 `95caa2bd`（#175 合併）後面。
- 預審者：另一個獨立的 Claude 子代理，第 1 輪。
  - 給它的說明 sha256 `31a8fd8de19ed972f9dd615e5eb189261c816b809032897cf4ed183cdc1cfa15`；它的回覆 sha256 `b8b187992ec364b162e78486b5cc9d93299cb528f8cfff95929502dd83885c27`。
  - 它只讀，跑之前跟之後 worktree 的 `git status` 都是乾淨的；變異實驗在複本上跑，跑完已刪除。沒有叫任何模型 API，也沒有連 GitHub。
  - 自己跑了測試（Deno 2.9.8），全部通過：
    - `claude_test.ts`、`deepseek_test.ts`、`telemetry_test.ts`：共 52 條。
    - `index_test.ts` 修訂四十九那 2 條。
    - CI 清單裡 practice-chat 的 66 支：1973 條過、0 失敗、1 略過。
    - 不在清單裡的 7 支：148 條。
  - 改到的檔案跑 `deno fmt --check`、`deno lint`、`deno check`，都乾淨。
  - 寫了兩支小腳本：
    - 拿 15 種內容比較 `json()` 跟「讀成文字再 parse」。BOM、兩個 BOM、不合法的 UTF-8、UTF-16、NUL、孤立代理字元、尾巴空白、`null`，結果都一樣。
    - 拿 11 種內容比較修訂四十六之前、base、head 三版的分類。
  - 變異實驗 13 個：11 個被抓到，2 個沒抓到（見第 4 項）。
  - 這是預審，不是主審。這張改了 Edge 的錯誤分類，也改了 503 的 `failureReason`，也就是 App 給使用者看的文案，算 R2。主審由 Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。

## 結論

- `APPROVED`：沒有 P0 到 P2，有 5 個 P3。第 5 項是給 Eric 參考的，不算缺陷。
- 修正（`6c87aab8`、`5715ab2a` 與這份紀錄）沒有再給預審者看；整張 PR 由主審看。

## 問題與處理

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P3 | 修訂四十九寫「聊天、分類器、生活圈生成的 log 裡，空的內容記成 `deepseek_empty_body`」，有三處不對。生活圈生成（貼文、留言串、AI 回覆、審稿）把錯誤收成 `model_error`，log 看不到這個代碼。分類器只有逐輪分類器、而且是沒注入足跡的輪次才記全文；注入足跡的輪次與 standard 分類器只記 `errorClass: "parse"`。動態生成真的會記，文件卻沒列。另外，第 16 節測試表寫 DeepSeek「不記帳」也不精確：錯誤確實不帶用量，但生活圈帳本照樣記一筆保守估值（`circle_cost.ts`）。 | 改文件（`5715ab2a`）。log 位置改成「聊天的重試、降級、整輪失敗那三行 warn，沒注入足跡那幾輪的逐輪分類器 warn，以及動態生成的 log」，並寫明哪些地方看不到；表格改成「錯誤不帶用量」。補一條聊天路徑的測試（`6c87aab8`）：真的 `callDeepSeek` 收到空內容，第一發失敗、第二發成功時，`practice_chat_chat_generation_attempt_failed` 記 `deepseek_empty_body`；兩發都空時，`practice_chat_generation_failed` 也記這個代碼。作者自己核對過這一項引的每一處程式。 |
| 2 | P3 | 「跟修訂四十六之前比，App 看得到的完全一樣」涵蓋太廣，有兩種例外。一是被截斷或格式不對的 JSON，例如 `{"a":`、`{"a":1}x`、`{a:1}`：原生訊息不含 `unexpected token`，修訂四十六之前是 `unknown`→`transport`，修訂四十六起是 `content`。二是只有 U+00A0 這類 JSON 不認的空白：之前是 `content`，現在 `trim()` 當成空的，變成 `transport`。兩種都很少見。 | 改文件（`5715ab2a`）：這句限定在空的內容，另補一句寫出這兩種差異。作者用 Deno 2.9.8 重跑過原生訊息，確認無誤。 |
| 3 | P3 | 「之前 `claude.ts` 在 CI 沒有守門」說過頭：清單裡本來就有的 `circle_footprint_handler_test.ts`，用假 fetch 叫真的 `callClaude`，驗過 `claude_invalid_json` 與 `SyntaxError`。 | 改規格與 CI 腳本的註解（`5715ab2a`）。新說法：`claude_test.ts` 這支之前不在清單裡，請求形狀、快取、讀內容時逾時這幾條測試之前只在本機跑；`claude_invalid_json` 本來就有清單裡的測試驗。`23d5034c` 的 commit 說明也寫了同一句；預審看的就是這幾筆，所以不改寫，以這份紀錄與註解為準。 |
| 4 | P3 | 空內容代碼的「完整相等」沒有測試守住。把 `telemetry.ts` 那行改成 `includes`，測試照樣通過；那樣的話，合成的 `hint_invalid_claude_empty_body` 會被分成 `provider_error`。另外，單發管線會把錯誤攤平成一般 `Error`。就算整個刪掉這個分支，也會落到後面的 `includes("claude_")`，一樣是 `provider_error`，所以 index 測試照過。也就是說，註解寫的「要排在型別判斷之前」，只對沒攤平的錯誤成立。 | 補測試（`6c87aab8`）：分類表加 `[new Error("hint_invalid_claude_empty_body"), "schema_invalid"]`。註解改成：還沒攤平時要排在型別判斷之前，才不會算 `invalid_json`；攤平成一般 `Error` 之後，本來就會落到最後的 `provider_error`。修正之後的變異結果見最後一節。 |
| 5 | P3（給 Eric 參考） | 外層不是 JSON 也是供應商那端出問題，例如中間代理用 HTTP 200 回一頁 HTML，現在仍算 `content`。修訂四十六之前，以 `<` 開頭的內容也算 `content`，所以這張沒有讓它變差。如果原則是「供應商沒送到，就請他再試」，可以一起考慮改成 `transport`。 | 這張不改，寫進 PR 說明，由 Eric 決定。 |

## 預審者核對過、沒有問題的部分

- 教練提示與拆解卡遇到空內容（或只有空白）時，每一條路徑都分到 `provider_error`，沒有一條變成 `content`；有內容但不是 JSON 的，照舊算 `content`。
- 旗標關著時，使用者看得到的變化只有一種：教練提示或拆解卡兩發都失敗、而且至少一發是空內容時，503 的 `failureReason` 從 `content` 回到 `transport`。這包括「一發空、一發不是 JSON」與「一發空、一發被守門擋下」。其他回應都不變。
- log 會變的地方：
  - 每一發與最後失敗那行 warn 的 `failureClass`。
  - ai_logs 的 `error_code`、`failureClasses`、`failureCodes`、`error_message`。
  - 提示預先產生的失敗原因。
  - 第 1 項列的那幾處 log 裡的錯誤字串。
- log 不變的地方：分類器的 `errorClass` 仍是 `parse`，監控記的錯誤類型仍是 `SyntaxError`，生活圈的帳本與 `model_error` 也不變。
- 改成完整相等：單發管線只記 `error.message`，整個專案也沒有地方把這兩個代碼包進別的字串，所以實際上沒有任何行為改變。
- 先讀成文字再 `JSON.parse`：見上面的 15 種內容。讀內容時中斷，照舊轉成 `*_timeout`；`onUsage` 被呼叫的時機也沒變。
- 把 `claude_test.ts` 加進 CI 清單是安全的：
  - 每條測試呼叫前換成假 fetch，結束時在 `finally` 換回來。
  - 不讀環境變數，也不讀檔。
  - 清單沒有開 `--parallel`，換掉全域 fetch 不會互相干擾；跟整批測試一起跑也通過。

## 修正之後的驗證

- 變異測試：作者在修正之後跑了 3 個，都被抓到。
  - 空內容那行改成 `includes`（第 4 項原本沒抓到的那個）：被分類表新加的那列抓到。
  - 整個拿掉空內容那個分支：被沒攤平的 `SyntaxError` 那幾列抓到。攤平之後的照第 4 項說的，本來就分到 `provider_error`。
  - `provider_json_body.ts` 裡 DeepSeek 的空內容代碼改成 `deepseek_invalid_json`：只跑聊天路徑新加的那條，就被抓到。
- 改到的測試檔：`telemetry_test.ts`、`circle_footprint_handler_test.ts`，連同 `claude_test.ts`、`deepseek_test.ts`，共 79 條全過。
- `deno fmt`、`deno lint`、`deno check` 都乾淨；`bash -n tools/ci/edge-contract-tests.sh` 通過。
- 整份 Edge 合約清單（`tools/ci/edge-contract-tests.sh`，用跟 CI 同版的 Deno 2.9.8）：
  - 修正之前（`22bb7930`）：5041 過、0 失敗、1 略過。
  - 修正之後（`5715ab2a`，之後只有這份紀錄）：5042 過、0 失敗、1 略過（多的 1 條是聊天路徑新加的那條）。
