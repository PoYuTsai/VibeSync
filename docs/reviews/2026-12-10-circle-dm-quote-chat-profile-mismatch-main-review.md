# 私訊引用：聊天在關係列是別位她時也不用引用 主審紀錄（#182）

- 對象：#182：聊天（9a）在這一場的關係列是別位她時也不用引用（`profile_mismatch`），比照教練提示與拆解卡。改在 `circle_dm_quote.ts` 與 `handler.ts`，全部藏在旗標 `MOMENT_CIRCLE_ENABLED` 與 `MOMENT_CIRCLE_DM_QUOTE_ENABLED` 後面。規格修訂四十八。
- 主審：Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。改到聊天的 Edge 行為，是 R2。
- 本機預審另有紀錄：`docs/reviews/2026-12-10-circle-dm-quote-chat-profile-mismatch-prereview.md`。

## 第 1 輪（2026-12-10）

- 審的範圍：只有這張自己的 5 筆 commit，`b651afdbb4c4ade4e3341dfb57b9e2957f383b3b`（#181 當時的 head）到 `ad66ef87471d24dbc3bb85f3c08365978265ba34`。#181 的內容不在這一輪。
- 封包 `packet.md` 的 sha256：`0fe7b8bf395c7f34a3bf333b391fb5405c323bb5ca2af05355aa9ed94f1fcbeb`。校驗清單 663 項主審全部核對過。
- 回覆的 sha256：`8b32a18f590e0c23104d58509f684ec06437335c87673a98c98290d83ef82d71`。
- 結論：`APPROVED_WITH_RISK`，1 個 P2、1 個 P3，沒有 P0、P1。主審確認：角色不符的那一輪，引用完全沒有進到聊天、兩種分類器、守門重試、降級的那一發與任何寫回；旗標關著、沒帶引用、角色相符時行為不變；新增的那行 log 不帶內容；把條件拿掉、反過來或只留一個模式，測試都抓得到。凍結的封包裡兩支引用測試 108 過、0 失敗。原文在 #182 的留言。
- Eric 2026-12-10 的決定（#182 的留言）：
  - 關係列讀不到時：照 Bruce 的建議維持照用引用。
  - 只保護角色不符的那一輪：beginner、game 會把關係列改寫成請求選的那一位，下一輪若 App 還送著 A 的歷史與 B 的引用，兩者會同時進到模型。Eric 接受這張只當單輪的安全網；整場的處理走 Bruce 記在 issue #171 的做法（伺服器告訴 App、App 自動開 B 自己的那一場），開旗標後看角色不符那行 warn 的次數再決定。規格 9.2 要寫清楚「只保證當輪」。
  - 修完推到同一個分支、改回 `next:eric-ai`，第 2 輪只看差異。#181 先合，這張改指向 `main`、CI 綠了才合併。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P2 | 新增的 standard 測試會在慢的 CI 上偶發失敗：整份紀錄逐字比對時，standard 精簡分類器的 `standardClassifierDurationMs` 是用真實時鐘量的，帶引用與沒帶引用兩次請求一次記 0、一次記 1 就對不上。跟 #175 第 1 輪之後 `aaedc3d7` 修的是同一個欄位 | `f65a03cc`：新增 `maskStandardClassifierDuration`，先斷言紀錄裡真的有這個欄位、每一個都是整數毫秒，再只把這個數值換成 `"<ms>"`，其餘照舊逐字比。只用在 standard，beginner、game 的聊天紀錄沒有這個欄位，照原樣逐字比。帶引用的那一發改在「時鐘變慢」下跑（`performance.now()` 每叫一次多走 7.3 毫秒，跑完還原），兩發的耗時一定不同，漏遮在本機就會失敗，不用等到慢的 CI。變異：拿掉遮罩時 standard 那一案失敗；三種模式都套遮罩時 beginner 在「紀錄裡有這個欄位」的斷言失敗 |
| 2 | P3 | 規格 9.2 把 standard「不改寫角色」寫成「不寫關係列」：摘要寫入旗標 `PRACTICE_MEMORY_SUMMARY_WRITE` 開著時，共用流程仍會嘗試把 A 的舊摘要清成 `NULL`。這是既有行為，這張新增的問題是文件承諾過廣 | 跟這份紀錄同一筆 commit：9.2 改成「standard 遇到角色不符時不改寫 `profile_id`，同一場之後每一輪只要仍讀到別位她就都不用；摘要寫入旗標開著時，三種模式都仍會嘗試把這一列的舊摘要清掉（既有行為）」。同一段寫明「只保證讀到角色不符的這一輪」（Eric 接受）、beginner 與 game 下一輪 A 的對話與 B 的引用可能同時進到模型、整場的處理在 issue #171，以及讀不到時維持照用（Eric 決定）。修訂四十八補上這一輪的結果；runbook 補「只保證當輪，開旗標後看 `practice_relationship_thread_profile_mismatch` 的次數再決定」 |

### 殘餘風險（沒有在這張處理）

- beginner、game 的下一輪可能混用 A 的對話與 B 的引用：既有的關係列改寫行為，也是規格寫明的單輪邊界。Eric 接受，整場的處理在 issue #171。主審建議若要整場隔離，驗收要包含同一個對話 ID 連送兩輪、第二輪仍保留 A 的歷史與 B 的引用。
- 即使第一輪已擋引用，模型仍可能知道那則貼文：原本的七天貼文記憶照請求選的 B 查，剛好是同一則時聊天與分類器看得到記憶版本；使用者自己貼進逐字稿的文字也會保留。帶不帶引用在這兩條路上的結果相同。
- 關係列讀不到時仍可能放錯場（Eric 決定維持）；App 續玩時送錯對話 ID、或另一個請求在讀取之後才建立或改寫關係列，這一輪只知道讀取當時的狀態。

### 修正之後的驗證

- 合併 main：`0ec7407d` 把 main `a389d41d`（#181 squash 合併）合進來。main 跟 #181 的 head `b651afdb` 逐位元組相同，規格與 runbook 的七處衝突全部照這張的版本解，合併後的檔案樹跟 `ad66ef87` 完全相同。
- `circle_dm_quote_handler_test.ts` 與 `circle_dm_quote_test.ts`：108 過、0 失敗（條數不變，只改了現有的那一條）。`deno fmt --check` 與 `deno lint` 乾淨。
- 整份 Edge 契約清單（`tools/ci/edge-contract-tests.sh`，Deno 2.9.8，跟 CI 同版）：在 `f65a03cc` 跑 5028 過、0 失敗、1 略過。之後只有文件。
- 沒有跑：PGlite 的 migration 測試（沒改 migration，CI 會跑）、Flutter（沒改 App）、真模型（沒有授權花費）。
