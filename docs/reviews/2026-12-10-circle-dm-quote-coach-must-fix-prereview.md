# 私訊引用：開旗標前的兩項必修（#168 主審第 2 輪）預審紀錄（2026-12-10）

## 審了什麼

- 範圍：#168 主審第 2 輪剩下的兩個 P2。Eric 合併 #168 時接受這兩項，issue #171 列為開私訊引用旗標前的必修。
  - 剛好剩 3 秒、帶了用不上的引用時，提示與拆解卡不再回 503（`handler.ts` 的 `settleCoachQuotedMoment`）。
  - 引用列還掛著（fresh）時，system 後面另起一則「這一輪例外」，指定這一輪回那則貼文。原本那則 system 一字不改，當快取前綴跟一般提示共用（`circle_dm_quote.ts`、`hint.ts`、`single_shot.ts`、`handler.ts`）。
  - 規格修訂四十七、runbook、#168 主審紀錄的第 2 輪。
- 審 `95caa2bd..f92ecce6`，4 筆 commit：
  - `c5edd457`：第 1 項。
  - `c6c02b76`：第 2 項。
  - `6eb70379`：規格修訂四十七與 runbook。
  - `f92ecce6`：#168 主審紀錄補第 2 輪。
  - 審的時候都只在本機，接在 main（`95caa2bd`）後面。
- 預審者：另一個獨立的 Claude 子代理。
  - 它只讀，worktree 沒有改動（`git status` 乾淨，HEAD 仍是 `f92ecce6`）。實驗用 `deno eval`。沒有叫任何模型 API，沒有讀金鑰；只用 `gh api` 唯讀確認 #171、#173、#168 的狀態。
  - 跑了 5 支相關測試，全過：`single_shot_test.ts` 12 條、`circle_dm_quote_test.ts` 41 條、`claude_test.ts` 20 條、`circle_dm_quote_handler_test.ts` 64 條、`hint_test.ts` 191 條。整份 Edge 清單它沒跑，因為同一時間另一個程序在跑：`f92ecce6` 上 5025 過、0 失敗、1 略過。
  - 給它的說明 sha256 `c7e23af7e1e0044ce1534d30622492f5d3fd998779588d785020615695f3993c`；它的回覆 sha256 `de4192cbc8daf22b23823bf64595e0017814b744333f6b2455aaf226eb2394ad`。
  - 這是預審，不是主審。這張改了教練提示的 prompt 與 token 成本，算 R2。主審由 Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。

## 結論

- `APPROVED`：沒有 P0、P1、P2；4 個 P3，都不擋合併。
- 修正（`0b37e38e`、`802c5733`，以及這份紀錄與 runbook 那一項）沒有再給預審者看；整張 PR 由主審看。

## 問題與處理

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P3 | `claude.ts` 的 `systemCachePrefix` 註解還寫「hint／debrief 不傳」，fresh 提示現在會傳。`onUsage` 註解的「hint／debrief 都不傳」原本就過時：成本保險絲設了預算時，兩邊都會傳。 | 修（`0b37e38e`）：兩段註解改成現在的呼叫端，只改註解。 |
| 2 | P3 | 測試相關檔沒跑 `deno fmt`。預審者列了 `handler_test_fake.ts`、`circle_dm_quote_test.ts`、`circle_dm_quote_handler_test.ts`；修的時候發現 `hint_test.ts` 也是。這幾支在 base 都排好版。CI 沒對 practice-chat 跑 fmt，所以不擋。 | 修（`802c5733`）：四支跑 `deno fmt`，只動換行、縮排與一個多行 import 結尾的逗號。這張改過的 10 支檔案都通過 `deno fmt --check`。 |
| 3 | P3（選做） | 「這一輪例外」只點名角色規則那兩句。原本那則 system 的共用評分準則（`coaching_rubric.ts`）還有「讀她最新素材」「可貼句用她最新具體詞」，只有末尾的任務蓋過它們。貼文跟她最新一句不同題、她最新一句又不是在問他時，模型可能把她最新一句的字混進回貼文的句子。 | 不改，預審者也建議現在不用改。runbook 已經把「貼文跟她最新一句不同題」列進開旗標前的真模型抽檢。抽檢若看到被拉回去，再把「可貼句用她最新具體詞」加進例外點名的字句；原本那則 system 照樣不動，快取不受影響。 |
| 4 | P3（範圍外，原本就有） | 11A.4 (b) 的單發成本沿用 Phase 5 D14 的假設：輸入約 9k tokens，其中 8.1k 走快取。但提示請求的快取只到第一個 system block，Game 的 user 訊息光固定段落就約 4.6k tokens，不吃快取。Haiku 4.5 的快取下限是 4,096 tokens，Haiku 那一發大概從來沒吃到快取。所以 (b) 可能偏低。預審者沒有實測 token 數。 | 數字不改：(b) 的算法 Eric 2026-12-09 接受過，這張只多算例外那則。runbook 的真模型抽檢加一項：記下提示與拆解卡每一發的 usage，拿來核對 (b)，數字給 Eric 看（跟這份紀錄同一筆 commit）。PR 說明的成本段也寫明。 |

## 預審者核對過、沒有問題的部分

- 第 1 項（可等時間是 0）用 `deno eval` 驗過：
  - 查詢已經完成時，它排在 race 的第一個，先贏。還沒完成時，「到時了」先贏。
  - 查詢在輸掉 race 之後才失敗，也不會變成沒人接的 rejection（實測 0 次）。
  - `resolveQuotedMoment` 回一般物件，不會多幾拍才完成。`profile_mismatch` 是已經完成的 `Promise.resolve`。只有 `settleCoachQuotedMoment` 記一行，不會重複記。
- 叫模型之前沒有別的讓出點：
  - 提示的 await 依序是限流、等引用、`runSingleShot`；拆解卡相同。`runSingleShot` 一進去就同步讀時鐘。
  - 可等時間大於 0 代表剩餘時間超過 31 秒（提示）或 41 秒（拆解卡），計時器多走幾毫秒也掉不到 3 秒以下，所以只有 0 需要修。
  - 可以接受的小差異：查詢的網路回應跟限流的回應落在同一個巨任務、promise 鏈還沒跑完時，會被當成沒查完，記 `generation_deadline`。這只會在請求已經用掉超過 4 秒時發生，結果只是不帶貼文、照常產生。
- 例外的字句：
  - 兩句角色規則在初學與 Game 都有。
  - 「沒有任何訊息適合送出」只在 `allowNoPasteableReply` 為 true 時才有；handler 給兩邊的值來自同一個請求欄位。
  - 兩種出口都是 212 字。沒碰到 Game 的格式規則，也沒有標籤名。
- 快取前綴：
  - 第一個 block 等於一般提示唯一的那個 block，第二個 block 是 "\n\n" 加上例外。
  - 不是 fresh、旗標關、或查不到引用時，連 `systemCachePrefix` 這個 key 都沒有。
  - Haiku 補發拿到同一個前綴，沒有壞處。拆解卡不傳。
- 沒抓到的那個變異（handler 沒有前綴時也放一個 undefined 的 key）確實等價。日後 `single_shot.ts` 改成看 key 在不在，handler 測試的 `"systemCachePrefix" in claudeCalls[0] === false` 也會抓到。
- 「剛好剩 3 秒」那條換成舊寫法會失敗：兩發都 `deadline_exhausted`，回 503。
- 文件的數字用實際函式輸出重算，跟修訂四十七、9.2、11A.4、13.x、第 16 節、runbook、主審紀錄彼此一致，也跟程式一致：
  - fresh 初學最多 843 字（649 tokens），Game 最多 877 字（675 tokens）。
  - 例外加空行 214 字，約 165 tokens，約 $0.0003。
  - 最壞 (675×5＋322×3)×$3／百萬 = $0.013023，約 NT$0.43。每月 4.5 萬場 × $0.00333，約 $150。
  - 貼文超過 66 字被截斷、加上「…」時，最多多 1 字；正常貼文都在 66 字以內。
- 文件沒有替這個分支編 PR 號碼，也沒有寫主審的模型名稱。

## 沒能驗證的

- 例外實際有沒有讓模型改回貼文：等開旗標前的真模型抽檢。
- 正式環境裡，fresh 提示的第一個 block 是否真的跟一般提示共用快取：開旗標後看 usage 的 `cache_read_input_tokens`。
- 一字約 0.77 token 的換算沒有對過 Sonnet 5 與 Haiku 4.5 的 tokenizer。

## 修正之後的驗證

- 5 支相關測試在 `802c5733` 上 328 過、0 失敗。
- 整份 Edge 契約清單（`tools/ci/edge-contract-tests.sh`，Deno 2.9.8）在 `802c5733` 上 5025 過、0 失敗、1 略過。之後的 commit 只改文件。
