# 審查紀錄：v3 任務卡「再調一下」重開（三輪都 BLOCKED，停損；只當參考）

- 日期：2026-11-23（2026-11-24 推上 GitHub 當參考）
- 分支：`claude/v3-card-refine-reopen`，底是 `7cdfc93b`，程式 head `9f406174`。**只當參考：不開 PR、不合併，也不要從這條分支直接接著修。**
- 為什麼推上來：Eric 2026-11-24「照預設124」。PR #124 是 Bruce 的新設計（結案看使用者的動作、綁住按下去的帳號），它的設計審和之後的實作要能對著這三輪真正抓到的 P1 看，這裡寫好的測試也可能沿用。
- 風險等級：R2/R3（扣費與免費次數的結案、Edge 請求）。
- 撰寫：Eric 的 Claude Code（Anthropic）；主審：Codex `gpt-6.2-sol`（OpenAI，唯讀，reasoning high）。

## 用之前一定要看

- **截圖辨識回歸只在這條分支上**：`9f406174` 把讀登入權杖移到兩個 await（訂閱資料、App 版本）之後。截圖辨識沒有帶擁有者，等 App 版本時換帳號，會用新帳號的權杖送舊帳號的圖片。main 沒有這個問題。沿用這裡的傳輸層改法時，帳號核對只加在潤飾與「再調一下」，不要改截圖辨識讀權杖的時機。
- **第 3 輪仍有的 P1**：兩個面板的結案只看路由在最上層，結果可能還在可視區外、使用者沒看到就結案；本機草稿 24 小時過期後，再送同一個指令可能再扣。這兩條就是 #124 改設計的原因。
- 入口常數 `kGuideV3CardRefineEnabled` 在這條分支是 `true`；main 仍是 `false`。

## 三輪主審

| 輪 | 範圍 | 封包 SHA256SUMS.txt 的 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `7cdfc93b..87f590ba`（打開入口，加上整條扣費路徑） | `26a2f40c613cb866a76528bf18061b04dab7048a8c092395365c4bc16d69243c` | `8626ab64755af908229e70349e1e7e420960d9842b80bde353802b50bc1b6a3f` | BLOCKED |
| 2 | `87f590ba..d8416f76`（含伺服器 `a535fc52`），加上第 1 輪處理表 | `ec7868bdcea4d385cb21491ef6fe761e58cd32997c74b605ab4214cbb2852e7d` | `52b853230b2ec9ca2b6b505a174dd77c25b4cc84941b1bf57dbb8cfac31dc5a5` | BLOCKED |
| 3（Eric 破例） | `d8416f76..9f406174`，加上第 2 輪處理表 | `4df9badb7c05f27bb89fcd08c4695b87df874a6ad8451d1e6f829d3ea551a4f1` | `06d1d837f27e94daf1bb889d662ae5e6202c50e21680e85a620eee8a46fb63dd` | BLOCKED |

- 回覆原文（一字未改，sha256 同上表）：`2026-11-23-v3-card-refine-reopen/round1-reply.md`、`round2-reply.md`、`round3-reply.md`。
- 第 3 輪破例：Eric 2026-11-23「Ok」。停止條件：第 3 輪還有 P0／P1，「再調一下」就不上、入口維持隱藏、不開第 4 輪。第 3 輪仍有 P1，照條件停損。
- 每一輪改了什麼、怎麼處理發現：分支根目錄 `STATE.md`。

## 驗證（第 3 輪，在 head 實跑）

- Flutter 全套 5405 passed／13 skipped／0 failed；`flutter analyze` 沒有問題；部署前契約測試 3614 passed／0 failed／1 ignored。
