# 回覆卡走向第二版：審查紀錄

Bruce 2026-11-11 起在 PR #121 裁決規格；2026-11-13 回對齊九題（`issuecomment-6840742555`），Eric 同日決定說明書的修改先放在第二版開關後面。R2（正式 Edge Function 的 AI 提示與排卡、存下來的紀錄；沒有 migration、沒有 App 改動）。寫程式：Claude。主審：Codex（gpt-6-astra，effort high，唯讀）。規格見 `docs/plans/2026-11-11-reply-card-natural-directions-spec.md`（第 2.4–2.7 節）與同名的 `-engineering.md`（第 4.4–4.7 節）。

| 輪 | 範圍 | 審查 head | 封包 SHA256SUMS | 回覆 sha256 | 判定 |
|---|---|---|---|---|---|
| 1 | 整條分支 `3e868152..fbeb4575`（20 個 commit） | `fbeb4575` | `e2c06b20f3d5ebb7121463c268ae3e8978eae838f10f978f0a7c365205b5c24f` | `4e7d78285ad510f983335cdc75c233af323099cd14c819e3c87ccef9e7bd4d98` | VERDICT: APPROVED_WITH_RISK（4 個 P2、1 個 P3） |
| 2 | 第 1 輪修正的差異 `fbeb4575..cffd57a7`（2 個 commit） | `cffd57a7` | `f97708ed158d7550276ec4cfb53cfa2750fc5a976ea6b652baef7deb7babf66a` | `bd8ee60d25ec06a3f5b938133c97ecc3d95dcf488aa2c103e69086f365b4bc92` | VERDICT: APPROVED |

回覆原文在 `docs/reviews/2026-11-13-reply-card-v2/`，沒有改動。

- 兩輪主審都沒有重跑測試，依據的是封包裡我們實跑的輸出：第 2 輪的 head 上 analyze-chat 全套 2169 過、0 敗，比較工具 29 過。封包裡的檔案樹是範圍內的路徑（`supabase/functions/analyze-chat`、`_shared`、比較工具、兩份規格），不是整個 repo；App 與資料庫不在審查範圍。
- 第 1 輪沒有 P0／P1，也沒有找到開關關著時跟 main 不同的路徑（提示詞、排卡、扣費）。
- 第 1 輪的五條與修法（`da084c43`、`cffd57a7`）：
  - P2：第二版寫卡不帶 A5「帶張力」那一條時，把它底下的玩笑界線（不評外表、身材、照片，不碰她在意或受過傷的事等）一起拿掉了。改成照原文搬到寫卡的姿態段，整組每張卡都看得到。
  - P2：標到 B29「你為什麼單身」時整組改成只用反應，同一輪她還問工作、年紀就沒有可以填的做法。改成留空格的卡做法不換，只註明單身的原因不留空格。
  - P2：說明的外洩哨兵只收了「照方向說明」第一條。改成十條整句都收。
  - P2：比較工具重評驗收組時，乾跑印的指令漏了 `--cases`。已補。
  - P3：沒排到方向的第二版分析在紀錄裡認不出來。trace 多 `guideVariant: "v3.7"`。
- 主審提醒、仍然成立的兩件事：
  - 開發組第一次付費跑有一組（cafe_where）整組沒出卡，原因不知道（當時沒存模型寫的字）。11/13 三次付費跑合計 94 組，只有這一組：第一次其餘 42 組、第二次 43 組（含重跑的 cafe_where）、驗收 a 組 8 組都正常出卡。比較工具已經會存寫卡的原文，再發生查得到。
  - B29 修正後的寫法還沒有用真的模型驗證過。
- 第 2 輪之後如果再改正式程式（例如照 Bruce 的打勾結果調整），要再做一輪差異審才能進 main；預設只有兩輪，多的一輪要 Eric 同意。

## 開關現況怎麼查

- `ANALYZE_GUIDE_V3_DIRECTIONS_V2` 是這條分支新加的名字，沒設就是關；只在兩段式與走向都開著時才有作用。上線的下一步只會設成 `test`（只有 `_shared/quota.ts` 的 `TEST_EMAILS` 走新版），設之前要 Bruce 的打勾驗收過關、Eric 當次核准。
- 這份紀錄不會跟著開關更新。要知道線上現在的值，用 Management API 唯讀查 secrets、比對 digest；不要拿這份文件或規格推論。
