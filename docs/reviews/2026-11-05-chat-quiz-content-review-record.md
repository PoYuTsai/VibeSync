# 審查紀錄：聊天新手村內容修正（PR #117，ADR #61）

- 日期：2026-11-05
- 範圍：base `6f5f1460` 到 head `a326740e`，Squash Merge 成 `f8a5b101`。合併後確認改動跟審過的版本逐行相同。
- 風險等級：R2（動到免費與付費內容界線，影響全部 225 題）。
- 撰寫：Claude（Bruce 的 session）；主審：Codex（OpenAI，唯讀，reasoning high）。

## 主審

| 輪次 | head | 封包綁定 sha256 | 回覆 sha256 | 結論 | 回覆全文 |
|---:|---|---|---|---|---|
| 1（全範圍） | `463c6cb5` | `75080c65d90c5adb0786d647445ff2c8880a196f63bbfd4d1c07034c51148c9c` | `8f0a49271ca09f97b09ed36aa541bcdfe16bef0aa38067d2dd1a69b072b49fb9` | `APPROVED_WITH_RISK` | [round1-reply.md](2026-11-05-chat-quiz-content/round1-reply.md) |
| 2（差異） | `347971c6` | `9cbad3cd90e0a68c307b89f951fb327ac618021a783477f7671f9ea2f8d385a2` | `71e0fdbe13de9e9fac4455597b082b93acf99181402d8d6162c4545578ef4fcd` | `APPROVED_WITH_RISK` | [round2-reply.md](2026-11-05-chat-quiz-content/round2-reply.md) |
| 3（例外，只看 2 個 commit） | `a326740e` | `2f188379dfdea8161cff7306179eb278c603545097d07ff6863c292dc3d87b5b` | `7a0c3fcc34bc2a5178323e5df1110f5358e046d678c5ccfa823e47208824873c` | `APPROVED_WITH_RISK` | [round3-reply.md](2026-11-05-chat-quiz-content/round3-reply.md) |

封包綁定 sha256 是對 `packet_binding.txt` 取的雜湊，該檔記錄送審提示、證據清單、Git tree 與檔案樹的雜湊。主審回覆一字未改，裡面的暫存區路徑是當時的封包位置。

第 3 輪是例外：Eric 原話「好吧 開第3倫」；範圍只有 `347971c6` 之後的 2 個 commit，確認第 2 輪 3 項殘餘問題後結束。

## 決定

- 3-1 拿掉同意與見面安全的 7 題（推翻 2026-08-07「三條底線不鎖付費牆」）：Eric 交給 Bruce 決定（「問一下bruce 請他決定」），Bruce 在 PR 回「拿掉」。
- 3-1 可以取材第 1–7 冊（推翻 ADR #38 決定 3）：Eric 回「這預設」接受。
- 風險接受：Eric 對第 3 輪結論回「接受 🈴」。

## 接受的殘餘風險（P3）

1. ADR #61 的修復過程沒有標出第 3 輪 head，第 2 輪部分修的項目也沒交代清楚。本紀錄補上這段：第 2 輪 q-3-1-06、q-4-1-12 判定部分修，由 `c8c8b865`、`a326740e` 修完，第 3 輪確認。
2. q-4-1-12 正解的回饋有「主動講了你沒問的」，題幹沒有這層意思。這是基準版就有的句子。

## 沒做的事

- 合併時沒有 GitHub 正式 Approve 紀錄：Eric 回「接受 🈴」時 GitHub 上沒有 review，用擁有者略過權限 Squash Merge，`--match-head-commit` 綁 `a326740e`。必要 CI 全部通過。
- 主審沒有跑 Flutter，也沒有逐句比對全部 225 題和電子書原文。測試結果以 CI 為準。
- iPhone 實機驗收還沒做。
