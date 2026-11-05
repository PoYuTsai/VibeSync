# Free 練習室試玩（伺服器端）：審查紀錄

風險：R3（額度、付費、schema migration）。寫程式：Claude。主審：Codex（gpt-6-astra，effort high，唯讀）。規格見 `docs/plans/2026-11-05-free-practice-trial-spec.md`，決定見 ADR #62。

| 輪 | 審查 head | 封包 SHA256SUMS | 回覆 sha256 | 判定 |
|---|---|---|---|---|
| 1 | `44f091cb` | `372915cd997182f8d4a11b200e619550191eda82a69ceb399cf05edb7568fa88` | `b6b31e1c35bb46fc04bbfc5d86e79d18e5a0b7f83a72c95fa78d5276c07aa095` | APPROVED_WITH_RISK（2 P2） |
| 2 | `2ff2ed4c` | `17847200c3740f8c229a64735e761e0e81b728e4f47f7d8e6b253403e27ecdb6` | `10f688b0f95997af29c0716f22c80713b55137d9a3c5694f471261273f542595` | APPROVED |
| 3 | `e7178d6a` | `22e0dc6bfe792aa0c89716a288c5ba86ae7d86cc90ed77a3357fb96838793a83` | `b557db20d156c1e63357e81ce6440761f37696c10e781e3487aca0b7d2c88587` | APPROVED |

- 第 1 輪兩項 P2 都修掉：同一場重送被誤擋（擋下前重讀 `charged`）、正式表建索引阻塞寫入（拿掉索引）。
- 第 3 輪是 Eric 的例外：「同意第 3 輪，只審 NOTIFY」，範圍只有 migration 結尾那一行。
- 對抗式預審由獨立 Claude 子代理執行，只出發現清單。沒有 P0–P2。真 Postgres 16 並行測試：同時開 12 場只過 3 場、同一場 6 次重送只扣 1 次、沒有死結。正式 PostgREST、真實 `increment_usage` 與 Flutter 畫面未涵蓋。P3 取捨記在規格。

## 上線

- Eric 2026-11-05：「套 migration，推 17bdef9c」。
- 正式 migration 已套用（sha256 `a23891471614be7822f3c43dd6aed13fe589151b66c0da590f24d69c1867033d`），欄位、RPC 簽名、ACL（postgres、service_role）與帳本版本 `20261105120000` 已唯讀核對。
- main `17bdef9c` 已推，Deploy Edge Function run 42049613347 成功，`practice-chat` 第 483 版 ACTIVE。`PRACTICE_FREE_TRIAL_ENFORCED` 未設，等同關閉。
- 未跑正式環境真實聊天；限制尚未對任何用戶生效。

## App 端

主審 Codex（gpt-6-astra，effort high，唯讀）。R2。

| 輪 | 審查 head | 封包 SHA256SUMS | 回覆 sha256 | 判定 |
|---|---|---|---|---|
| 1 | `730148b1` | `da8849735a0a2ff6a21270cfd6677c08a4121eaae1592b603e6ed757152c4eaa` | `84848774d340a7d211571cca4389fd5d788fc14278b45b50c1c09d2e9bdcb187` | BLOCKED（5 P2） |
| 2 | `50982706` | `8d2e7815f74c55d839eeb815b8dad79ec424364919488a8e1d013103fdda8612` | `5fef5fe31aa6f2c782b1e07b75b1b5fd1035c4d506a59a9ae69c19fb8a7ac242` | APPROVED |

- 第 1 輪修掉：續聊入口跟提示、拆解的 402 分開；升級後清試玩錯誤；首次回覆與被擋時重查場次；重新開始一定開新場。翻牌失敗還原舊旗標的路徑靠升級清除解決。
- 版面：「重新開始（用掉 1 場）」在半寬按鈕 320pt 會溢出，改成獨佔一行並補測試。
- 另外發現未處理：拆解卡 `practice_debrief_card.dart:48` 在 320pt、1.3 倍字級右側溢出 16px，改動前就存在。

