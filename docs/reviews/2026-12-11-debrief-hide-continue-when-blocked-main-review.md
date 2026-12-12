# 被她封鎖的那一場拆解卡不給「續聊同一位」 主審紀錄（#194）

- 對象：#194：被她封鎖收尾的那一場，拆解卡不給「續聊同一位」和下面那行說明，付費與 Free 都一樣；`continueWithSamePartner` 遇到封鎖什麼都不做。只改 App，不碰伺服器、資料庫、Edge Function。
- 主審：Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。改到付費牆的入口，照 R2。
- 本機預審另有紀錄：`docs/reviews/2026-12-11-debrief-hide-continue-when-blocked-prereview.md`。主審第 1 輪改了其中第 2 項的結論，那份紀錄已經補上更正。

## 第 1 輪（2026-12-12）

- 審的範圍：main `b6a813d9e29608d264e95142ee08c8535cea26de` 到 head `569729c046cf63130e34f99fcba63b1ef3ac043d`，5 筆 commit。
- 封包 `packet.md` 的 sha256：`c6b2ead278d91381db85ad660c4ec901c8cf072e9bfa74b669b28471b2ad4864`；回覆的 sha256：`18dd0c03191608367716def70694aae9d39574813e4e9a7fd623bf4a52097b85`（第一行是這一輪的 nonce `pr194r1-d473f385c6a59136`）。
- 結論：`APPROVED`，沒有 P0 到 P2，兩個 P3（不擋，方便的話順手改）。卡死的路修好了；被封鎖的拆解卡在付費與 Free、Game 與新手模式都固定有兩個按鈕；沒被封鎖的一般場次、`partnerBlocked` 的判斷、#173 的 ✈︎ 行為都沒變；提早返回不扣額度、不計場。原文在 #194 的留言。
- GitHub CI 在這個 head 沒有執行（Actions 預算），要等預算恢復重跑、全綠後由 Eric 合併。真機沒有核實。
- Bruce 2026-12-12 選「順手改」：兩個 P3 都改，推送前再問 Bruce。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P3 | bug-log 寫 Free 用完 6 場、看完拆解後回貼文再按 ✈︎「會開新的一場」。實際上要試玩檢查放行才開；用完會顯示試玩用完的說明，可以按「查看方案」 | `cff22fee`：bug-log 那句改成「試玩檢查放行才開新的一場（付費、開關沒開的 Free 會放行）；6 場用完的 Free 會看到試玩用完的說明（可以按「查看方案」），不開新場」。PR 內文「沒做的」同一句一起改 |
| 2 | P3 | 付費的畫面測試同時給了伺服器回 `blocked` 和最後一句「（已封鎖）」，預審引用的既有單元測試也一樣，所以沒有單獨鎖住只靠伺服器狀態那條判斷；預審紀錄說兩條判斷已各自鎖住，不對 | `cae31330`：付費那條測試她最後一句改成普通的話（「那先這樣吧」），只給 `partnerStatus: 'blocked'`；Free 那條照舊只靠最後一句。故意改壞：拿掉 `partnerBlocked` 看伺服器狀態那條，改之前兩條測試照過，改之後付費那條失敗；拿掉看最後一句那條，Free 那條失敗。預審紀錄第 2 項補上更正 |

### 驗證（修正之後）

- `flutter analyze` 乾淨（Flutter 3.47.0，跟 CI 同版）；改過的測試檔 `dart format` 沒有差異。
- 練習室的單元與畫面測試，加上訂閱畫面測試（`test/unit/features/practice_chat`、`test/widget/features/practice_chat`、`test/widget/features/subscription`）：1298 條全過（`cae31330`）。
- 只改一條測試和文件，沒有重跑完整測試（上一次完整測試在 `fffe5687`：6272 過、13 略過、0 失敗）。`flutter test` 只讀 `docs/plans`、`docs/decisions.md` 這類文件，不讀 bug-log 和 `docs/reviews`。
