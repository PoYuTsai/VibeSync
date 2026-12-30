# STATE：練習室升溫 PR 5「邀約只留一句」簡化版＋PR 7「有由頭，她才輕輕探他」

這條分支 `claude/practice-heat-pr7-lean` 疊在 PR 5 簡化版（`claude/practice-heat-pr5-lean`，head `af50658f5`）上，兩張一起併。先是 PR 7，再是 PR 5 的原紀錄。

## PR 7「有由頭，她才輕輕探他」

- 基準 `af50658f58c8dcc319a514455335067c6b882449`。依據：Bruce〈練習室升溫：完整規格〉PR 7。
- 開關：`PRACTICE_HEAT_RESPONSE`（只在 agency `on`、新手與 Game）；提醒那一行另看新的 `PRACTICE_PROBE_REMINDER`（要前一支也開）。都沒設。沒有 migration、沒有改 App。
- 內容：新的輕探指引取代「一致性小測試」、20 句舊指令改寫、Game 的 careStyle 與地雷用字、判斷器多問 `aiProbedThisTurn`、`testPassAsCaught`（Game 倍率固定 1.75）、`ignoreFrameKeywords`、`takeAtFaceValue`、`recent_facts.probeStopped`、守門多兩個標題與兩個英文標籤（聊天與提示；拆解卡退回基準）。`SETTLE_FIRST_RE` 的「我說過」與既有的 `TAIL_DECORATION_RE` 改成語言相同的線性寫法（各 77 萬、24 萬筆字串比對一致；主審另跑 111 萬個 Unicode 碼位零差異）。
- 完整版（含拆解卡標籤守門）在 `claude/practice-heat-pr7`（head `dd72edf78`）。
- 驗證（head `ebd15b03d`）：`deno test -A supabase/functions/practice-chat` 3,450 passed、0 failed、3 ignored；`bash tools/ci/edge-contract-tests.sh` 5,859 passed、0 failed、3 ignored。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

完整版，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr7/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `5f825dc53bf9b732708e6af9e9a7a0feb6d9674f` | `2086c8c1de52271194691f660f180c7f7b1438b9d579ac31e6bfdc6c3994f050` | `3ac9241d019496987badee75cfe72b3bb05c484e7bf844a5ef88e9619d4a681b` | BLOCKED（扣點後平方級回溯） |
| 2 | `dd72edf78c6470be857f6652ed58513a9a9d28e6` | `1b8764a0f0d8a877b191383451192606813cca0616e32ca3bfc398f6dc6e75d2` | `4ca774025c78b26916cb88a33e261f66a165b9fdc4fab5da6cd1e2fc85be3e92` | BLOCKED（原擋項解除；這輪補的拆解卡守門用錯模式來源） |

退回拆解卡守門後，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr7-lean/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `ebd15b03d2e70d169b13270a31fdefb463cfe154` | `af90151d72968b436f46915e757ff9c918a1c56911b7a36dcdf365ee058167e1` | `7d3a8e60a74942409ec19c8793f94d0358e5fb19ca8fce530d11f307bea8cf0e` | APPROVED_WITH_RISK |

- APPROVED_WITH_RISK 的風險接受：**尚未取得 Eric 明說**。

### 開開關前要處理（PR 7 新增）

1. P2 拆解卡仍可送出新標籤（`careStyle`／`subtextContract`／「你對他好奇的時候」）；關著時已存的提示、預取、拆解卡開啟後重播仍帶舊字。→ PR 8 連同「拆解卡用帳本模式」一起做。
2. P2 回報 Bruce（主審自擬 30 句，刻意挑易混淆）：3/30 誤停探（「我妹說不要再考我英文了，她只想看劇」）；10/30 誤判先顧這件事（「我家貓走了兩步又躺回紙箱」「手機換了新的來電鈴聲」「我平常都先去買咖啡再搭捷運」）。
3. P2 提示與拆解卡沒接 `unmarkedQuestions`（PR 8）；判斷器 `innerThought` 沒接守門。
4. P3 換角色重送最後一句本身是「不要再考我」時新角色也記下停止；Game 帳本、請求省略模式時 `ignoreFrameKeywords` 不生效（與基準一致）。
5. 產品面要知道：Game 開著時所有加分倍率固定 1.75（今天高 FP 是 2）；接穩時畫面原因仍寫「你接住她的小測試」。
6. 較舊請求晚寫入可讓 `since` 偏大或蓋掉 `probeStopped`；寫失敗時「不要再考我」沒留下。

---

## PR 5「邀約只留一句，看互動回暖」（簡化版）

- 分支 `claude/practice-heat-pr5-lean`，基準 main `5f7d93d54772ad069ca0640b633af67f07dcaf05`。完整版（含從對話與舊心情重建狀態）留在 `claude/practice-heat-pr5`（head `ae9938c33`），主審兩輪都擋在換角色路徑，照規則把有爭議的部分拿掉。
- 依據：Bruce〈練習室升溫：完整規格〉PR 5。Eric 2026-12-30「繼續做」。
- 開關沿用 `PRACTICE_HEAT_RESPONSE`（只在 agency `on`、新手與 Game），沒設。沒有 migration；App 只改一條測試（跟伺服器「先聊原本的話題」原文比對）。

## 做了什麼

- 新檔 `invite_reading.ts`（Bruce 的認字規則；兩條巢狀重複改成語言相同、不會倒退重試的寫法，41 萬筆字串比對新舊一致；檔尾包裝是我們加的）。
- `invite_maturity.ts` 七句邀約說法；`practice_pacing.ts` 回暖與畫面階段字；`turn_response_plan.ts` `inviteOpeningFor`、`sheInvited`；`reply_style_state.ts`／`relationship_thread.ts`／`handler.ts` 存檔：拒絕紀錄與 `declinedIn`、`repairing`、`heatBefore`、`inviteStopped`。
- 拒絕與「以後也不要約」只來自這位角色自己的存檔加上她這一輪真的送出去的那一則；換角色那一輪一律當作沒有、不讀她的上一則。
- 同一則既像拒絕又像開口約（`herInviteAnswer` 判成 never／declined／flat_no／not_now）不解除。

## 驗證（head `473a0af20`）

- `deno test -A supabase/functions/practice-chat`：3,398 passed、0 failed、2 ignored。
- `bash tools/ci/edge-contract-tests.sh`：5,807 passed、0 failed、2 ignored。
- `flutter test` 那一支 App 測試：12 passed。

## 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

完整版，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr5/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `46d24cd51eb5996d4bc0ddd2943e08f8c4bda265` | `4183acd5f4e493d81a659e1efd605dfe3bc185277e6492e2de902aef0fad60a4` | `8c9342977b4819671c3defc9c15cc2d8b9b99042aff88b9e04c7286cf185f54a` | BLOCKED（換角色帶入舊紀錄；regex 災難性回溯） |
| 2 | `ae9938c33e1e17e36d912ea8d65aaa0860208cc2` | `725c56829b7763f962982122a8d510507a913e36624519b4cb35cd1611ab6d05` | `8cca21ef93c16ff7f211f700d2069406a9155e685a90a97989b07bdaa5bb0ac0` | BLOCKED（回溯已消失；換角色另有四條路徑） |

簡化版，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr5-lean/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `473a0af2016f9fb2d5899f9deb14ca57544684ed` | `cb1381dc7a7705b518176b911e5039291530bb8de425e4e88a2d4513ddb40495` | `c1044b9d9f5fa5273b17db6ae2dbd749a4d93e0c03cb337a59192f0c9bc006d4` | APPROVED_WITH_RISK |

- 主審確認：關著（含舊 `from`、新欄位、換角色）464 組四面逐位元組相同；沒有多扣點、跨用戶、資料遺失；32 個「哈」扣點後 0.30 毫秒。
- 認字量測（主審自寫 50 句，完整版第 1 輪）：他沒約被認成約 4/25；她沒拒絕被記成拒絕 0/25；她沒約也沒答應卻解除 6/25。
- APPROVED_WITH_RISK 的風險接受：**尚未取得 Eric 明說**。

## 開 `PRACTICE_HEAT_RESPONSE` 前要處理（接 PR 4 的清單）

1. **P1 必做，回報 Bruce 補認字規則**：否定句被讀成她開口約而解除拒絕（「我才不要跟你出去」「誰要跟你一起去」「我不想跟你一起吃飯」「我們不適合見面」「我們一起吃飯不太好吧」「我們沒有要一起去吧」「我沒有興趣跟你一起去逛街」）；無關的話也會（「你出門記得帶行動電源」「我改變主意了，頭髮留長比較好整理」）。有一條測試釘住前六句的現況，他補規則時會紅。
2. P1 換角色後原封重送：舊角色上一則主動邀約會讓新角色變成可以答應（首次是對的）。
3. P2 對舊角色罵過、換角色換場但保留逐字稿：舊的冒犯冷卻會替新角色寫入 `repairing`。
4. P2 存檔沒寫成或被較舊請求蓋掉：她不記得拒絕／以後別約／還在意。
5. P2 他沒約被認成約（「我跟妳看法其實差不多耶」等）；她的拒絕沒被記下（「我們還是當朋友就好」「沒興趣」「我有男朋友了」）；她的答應沒被當成解除（「可以見面啊」「行啊」）；「更正誤認」仍建立 `repairing`。
6. P2 `SHARE_CONTENT_CLAUSE` 多項式回溯（共用舊規則，500 個「傳」約 44 毫秒）。
7. P3 `handler.ts:6679–6680` 註解過時；換角色重送測試補驗邀約立場。

## 還沒做

- 沒推、沒併 main。升溫剩 PR 9、8 與「小失誤補得快」。
