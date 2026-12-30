# STATE：練習室「她要認得自己說過的話」第 1 個 PR（她剛問過就不硬塞問題）

分支 `claude/practice-no-forced-ask`（從 `main` 的 `0da36794c` 開；worktree `~/worktrees/vibesync-practice-no-forced-ask`）。

## 依據

- Bruce 2026-12-30 在 LINE 傳兩份規格給 Eric（Eric 桌面 `練習室：她要認得自己說過的話（白話規格）.md`、`練習室升溫：完整規格.md`、`1練習室升溫改版：給 Eric 的規格.pdf`），說他 token 快用完。
- Eric 2026-12-30：「照預設」（對我列的三項預設：第 1 個 PR 現在開工、十個題目照 Bruce 的表、做完停在本機 commit 推送前再問；20 題決定全部照 Bruce 的建議）；「他沒token 我們處理 他規格可以參考」。
- 升溫規格提到的參考補丁 `practice-heat-reference.patch` 沒有拿到（桌面與下載資料夾都沒有）。

## 排程（Eric 同意的順序）

1. 這個分支：講話邏輯規格的 PR 1。
2. 升溫規格九個 PR（1、3、6、2、4、5、7、9、8）。
3. 講話邏輯規格的 PR 2、PR 3：等升溫合併後做；PR 3 要照升溫後的計分流程重寫「跳過兩道計分規則」那一段。

## 做了什麼

- `63507cdc0`：新開關 `PRACTICE_SELF_CONSISTENCY`（預設關，只在 agency on 生效）。她上一則已在問就不塞；這場她自己問過他的事就整場不再塞；塞的時候題目改讀 `askFocus`（十題照 Bruce 的表）。
- 跟規格不同的兩處（我的判斷）：
  - 沒有升 `PRACTICE_PROMPT_POLICY_VERSION`。升了會動到開關關著的 telemetry，跟規格自己寫的「關著逐位元組不變」衝突；前兩支同類開關也沒升。改用生效時才有的 telemetry key `selfConsistency`。
  - 「她問過他的事」要求問句和你／妳在同一個泡泡（規格只寫整則）。比較嚴，少塞得更少。
- 規格說評測裡有用關鍵字比對舊題目：程式裡找不到（只在 `tools/practice-agency-eval/README.md` 的歷史紀錄裡），沒有東西要改。

## 驗證

- `deno test -A supabase/functions/practice-chat`：3,183 過、0 失敗。
- `bash tools/ci/edge-contract-tests.sh`：5,496 過、0 失敗。
- 9 月正常聊天存檔（`tools/practice-agency-eval/out` 裡 A28 共 480 場）重算：原本會塞 469 場，開著少塞 31 場（6.5%；其中 5 場是「她上一則在問」擋的、26 場是「這場問過了」擋的）。規格的門檻是不超過一成。重算腳本沒有進 repo，每一輪的 agency 狀態用空值近似。
- 沒有叫任何模型，沒有花錢。

## 主審

主審座位：Codex（`gpt-6.3-astra`，唯讀，effort high）；程式由 Claude 家族寫。封存：`~/work/vibesync-review-archive/2026-12-30-practice-no-forced-ask/`。

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `63507cdc0e101101039b8ac5b8f8b69930677574` | `8b57743d4628808512e30edc9921c59b002b1d52a69125d82ee90c6589219117` | `dab9fe00e9ed1f76823a0cc97d901ca397f65f0db174333de2569f4a012aa629` | APPROVED_WITH_RISK（三個 P2） |
| 2 | `50844b0630c9bd3b881079b5d00670aee56e99bf` | `463a0b9475ed3c28ce5fa3b6248f6703f8fe7fe7de34ba7ec2b7fb913b09e86f` | `573d585f6736ac73565a5f21f79db9f44f3962a5fbab64640cd7b42620fa40de` | APPROVED_WITH_RISK（只剩 P3） |

- 第 1 輪 P2「跨輪延後補塞」：`50844b063` 修掉，第 2 輪確認已修好、開著時強制提問輪次是 main 的子集。
- 第 1 輪兩個測試 P2：第 2 輪認可處理方式。
- 第 2 輪殘餘（P3，不擋）：(1) handler 測試只驗「讓掉那一輪有寫進狀態」，沒驗下一輪從 thread 讀回（讀回接線被拔掉測試不會紅；planner 層有驗）；(2) `self_consistency_test.ts` 抓題目的正規表示式遇到含全形逗號的題目（`hobby_class` 那題）會抓不完整。我在第 2 輪封包寫「十個新題目都沒有逗號」是錯的，主審已指正。
- 兩輪用完，不再送審。APPROVED_WITH_RISK 需要 Eric 明說接受風險：**尚未取得**。

## 還沒做

- 沒推、沒併 main、開關沒開。
- 正式環境各開關現在的值還沒查。
- 手機驗收要等併入 main、部署、開關開給測試帳號之後。
