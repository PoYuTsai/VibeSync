# STATE：練習室升溫 PR 1「問太多，不再鎖一整場」

- 分支 `claude/practice-heat-pr1`，基準 main `a888234da0047aeddb16ff96565e44d96ad8216c`。
- 依據：Bruce〈練習室升溫：完整規格〉PR 1。Bruce 沒 token，Eric 2026-12-30 決定由 Eric 這邊實作、規格當參考（「他沒token 我們處理 他規格可以參考」「你參考看看吧」）。
- 開關：`PRACTICE_HEAT_SCORING`（`true`／`test`／其他＝關），這一張開始讀。預設關；規格要九張都合併、付費測試之後才逐一打開。
- 沒有 migration、沒有改 App。

## 做了什麼

- 新檔 `question_signals.ts`、`stagnation.ts`、`stagnation_test.ts`：從 Bruce 的參考實作還原（Eric 貼的是 PDF 複製的文字版，逐檔還原後 git blob 與參考補丁 `index` 行一致：`b67a8e6`、`7093c7f`、`dd66308`）。
- `game_fsm.ts`、`game_state.ts`、`handler.ts`、`prompt.ts`、`hint.ts`：接線。只取「只問不聊看最近六則」這一塊；參考裡屬於後面 PR 的（越熱越難升、沒接住最多 0、回應開關等）都沒加。
- 測試：`heat_scoring_handler_test.ts`（17 條）、等價測試新增一條、兩個新測試檔加進 CI 清單。

## 跟參考不同的地方

- `gameFsmOptions` 的 `sessionTurns` 只在計分開關開著時帶（參考是計分或回應任一開著；回應開關還沒做）。
- `hint.ts` 的 `buildFallbackHintResult` 也往下傳選項（參考沒傳；正式程式沒有人呼叫它）。
- `prompt.ts`、`game_fsm.ts` 各有一處純排版變動（main 上本來沒過 `deno fmt --check`）。

## 驗證（head `ac957ea6d`）

- `deno check handler.ts` 過；三個相關測試檔 49 passed。
- `deno test -A supabase/functions/practice-chat`：3,217 passed、0 failed、1 ignored。
- `bash tools/ci/edge-contract-tests.sh`：5,530 passed、0 failed、1 ignored。
- 等價測試：開關 `true` 時 179 案中 Game chat 54 案的 messages／rpc／telemetry 會變、新手 chat 55 案只有 telemetry 多一個 key、其餘 70 案零差異；關著全部等於 golden。

## 主審

主審座位：Codex（`gpt-6.3-astra`，唯讀，effort high）。封存：`~/work/vibesync-review-archive/2026-12-30-practice-heat-pr1/`。

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `0ec2e211853a2cb0f3faccafa6ebd624c1f9e126` | `efae3a3042b689b79e0d987a611fa21a3a4657d6dd265cbed6e3b13fe3a26d5c` | `a03b038cc99988d6b6439979894d0b6e726644838efaec8cf50ca38a84a0331b` | APPROVED_WITH_RISK（P1 一個、P2 四個，都只在開關開著時） |
| 2 | `ac957ea6d995e13d3cf4f4e0ecac002680802fd7` | `00a1f38a9614f77ab5fe397152f16d14393295d159c8c7cdf0d695983ad63b09` | `4400f9faefe5c51272ead690c2bad729a77387dc0f83b0cd02d3b61683589fa1` | APPROVED_WITH_RISK（「本次可合併，開關維持關閉」） |

- 已修（`ac957ea6d`）：兩條認字規則的指數回溯；真的扣分時原因不寫成持平；等價測試加嚴。跟 Bruce 參考實作的差異多這兩處（`stagnation.ts` 的 blob 不再等於參考）。
- **開 `PRACTICE_HEAT_SCORING` 之前要處理**（主審 P2；Bruce 參考實作同樣寫法）：
  1. 續聊首句已落帳後重送，`sessionTurns` 多算上一場最後一則（+4 變 0、段數 0 變 1）。
  2. 開關在一場中途打開時，舊帳的 BORING 句數被 `Math.max` 當成段數。
  3. 補測試：`ai_count` 前進後的重送、跨場的提示與拆解卡、`prompt.ts`／`hint.ts` 的 `sessionTurns` 傳遞（現在拔掉測試不會紅）。
- 殘餘（P3）：`stagnation.ts:62` 有二次回溯（500 字上限內可接受）；長字串測試沒有真的走到 `I_ASKED_RE`，改寫等價測試用的是複製的規則。
- 兩輪用完。APPROVED_WITH_RISK 需要 Eric 明說接受風險：**尚未取得**。

## 還沒做

- 沒推、沒併 main、開關沒開。
- 升溫其餘八張（順序 3、6、2、4、5、7、9、8）。
- 付費測試、手機驗收要等九張都合併。
