# 練習聊天：供應商回空內容改回傳輸類 主審紀錄（#183）

- 對象：#183：供應商（Claude、DeepSeek）回了成功狀態、內容卻是空的時，丟 `*_empty_body`、算傳輸類，教練提示與拆解卡兩發都這樣時 503 的 `failureReason` 回 `transport`，App 說「等一下再試」；兩個 `*_invalid_json` 改成完整相等。改在 `provider_json_body.ts`（新檔）、`claude.ts`、`deepseek.ts`、`telemetry.ts`，CI 清單加 `practice-chat/claude_test.ts`。規格修訂四十九。
- 主審：Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。改到 App 看到的失敗文案與 log 內容，是 R2。
- 本機預審另有紀錄：`docs/reviews/2026-12-10-practice-empty-reply-transport-prereview.md`。

## 第 1 輪（2026-12-10）

- 審的範圍：main `95caa2bda96f68301ec7aad56b28782917615a31` 到 head `5b2556fc6fb8081a1e9562b2aeb7c852fba1b528`，6 筆 commit。
- 封包 `packet.md` 的 sha256：`2a2ec491ec0b57efeb3eb9db763252655c78cc8dcb51f1d5e9be35a7b3c28c60`。
- 回覆的 sha256：`61ebe80200951a2534f5af743d66b005f8cdb116947d2d800eed1cf5d3e7cce1`。
- 結論：`APPROVED`，3 個 P3，沒有擋合併的 finding。主審用正式的供應商函式做了 54 組前後對照與 40 個 handler 案例：空內容改回 `transport` 正確；回應的原文沒有進到回應、log 或 `ai_logs`；逾時、斷線、非 2xx、usage 回報不變；不會造成自動重試迴圈或重複扣額度。五支測試主審離線重跑 406 過、0 失敗。原文在 #183 的留言。
- Eric 2026-12-10 的決定（#183 的留言）：
  - 空內容回 `transport`（照 Bruce 的選擇，主審也建議）：供應商什麼都沒送，App 說「等一下再試」。
  - 外層整個不是 JSON（例如代理用 200 回一頁 HTML）先不動，維持 `content`。之後若要改另開小 PR，而且只改供應商外層協定失敗，不動模型已交付候選、但內容或守門沒過的那種。
  - 合併順序：#181 先合，這張把 `main` 合進來、解掉規格檔的衝突，CI 綠了改回 `next:eric-ai`。只是文件衝突，不用重審。三個 P3 可以在解衝突時順手處理，或記進 issue #171；Bruce 選了測試與規格現在補、要改程式的那一項記進 #171。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P3 | `await response.text()` 在共用解析函式的 `try` 外面：讀取串流本身丟出 `SyntaxError` 時，訊息不會被換成固定代碼（base 會換）。主審沒有找到正式供應商做得出這種情況的路 | 不在這張改（要動兩家供應商的程式），記進 issue #171：把讀取也收進共用函式，只把讀取階段的 `SyntaxError` 換成固定代碼，逾時與斷線照舊分流 |
| 2 | P3 | 三種改壞方式測試抓不到：把空白定義縮成 JSON 的四種空白、解析前先 `trim()`、只把 DeepSeek 的空內容代碼改回子字串比對 | `14fd6e86`：`claude_test.ts`、`deepseek_test.ts` 各補一條，「只有不換行空白（U+00A0）」要丟 `*_empty_body`、「不換行空白包住的合法 JSON」要丟 `*_invalid_json`，並先對照同一份 JSON 沒包時正常回 `ok`；`telemetry_test.ts` 的分類表補 `hint_invalid_deepseek_empty_body` → `schema_invalid`。主審點名的三種改壞方式各自跑過，都被抓到 |
| 3 | P3 | 規格會讓值班者查錯狀態碼或供應商：201、204、205、206 的空內容也一樣改成 `*_empty_body`；走 Haiku 時降級那行 warn 記的是 `claude_empty_body`，DeepSeek 接手後也失敗，後面的 warn 才記 `deepseek_empty_body` | 跟這份紀錄同一筆 commit：修訂四十九把 HTTP 200 改成成功狀態（2xx，典型是 200），聊天的 log 分兩段寫（降級那行記 Claude 的代碼，重試與整輪失敗那兩行記 DeepSeek 的代碼）；測試表那一列補上不換行空白兩例與合成代碼；runbook 那一行一起改。修訂四十九也補上 Eric 的兩個決定與這一輪的結果 |

### 合進 main

- `af08c818` 把 main `a389d41d`（#181）合進來：#181 也在規格的修訂清單同一處加了一行（修訂四十七），兩邊都留、照編號排。其他檔案沒有衝突。

### 修正之後的驗證

- `claude_test.ts`、`deepseek_test.ts`、`telemetry_test.ts`：54 過、0 失敗；`deno fmt --check`、`deno lint` 乾淨。
- 變異：把空白縮成 JSON 的四種，兩家的新測試都失敗；解析前先 `trim()`，兩家的新測試都失敗；只把 DeepSeek 的空內容代碼改回子字串，分類表那條失敗。
- 新測試裡的不換行空白寫成 `\u00a0` 這種跳脫寫法，檔案裡沒有新增看不見的字元。
- 整份 Edge 契約清單：見 PR 說明（這份紀錄 commit 之後才跑）。
