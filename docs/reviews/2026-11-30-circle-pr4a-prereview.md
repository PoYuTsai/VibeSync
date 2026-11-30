# 生活圈 PR-4a 預審紀錄（2026-11-30）

- 對象：DeepSeek 單價（`_shared/model_pricing.ts`）、用量（`practice-chat/deepseek.ts`）、D27 花費保險絲（`practice-chat/circle_cost.ts`），以及 `circle_cost_test.ts`、`deepseek_test.ts`、Edge 測試清單與規格修訂十四。預審時的 head 是 `83908c5`（程式）加上規格修訂十四。
- 預審者：另一個獨立的 Claude 子代理。
  - 它只讀，沒看過撰寫者的結論，在 repo 外的副本做了 20 個突變。
  - 這是預審，不是 R2 的主審。主審要找沒寫過這段程式的模型家族（不是 Claude）。
- 結論：**APPROVED_WITH_RISK**，沒有 P0、P1，有 1 個 P2、5 個 P3。每一條都對照原始碼核對過，處理方式如下。修正在 `c956b3d`。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P2 | `circle_cost_test.ts` 在執行期讀 `docs/plans` 的規格，用 regex 比對 11A.1、11A.2。這份清單也是部署前關卡（`deploy-edge-function.yml`）；只改規格、直推 main 時不會跑 Edge 測試，要等下一次 Edge 部署才紅，通用函式會一起卡住。核對過：清單裡其他測試只在註解裡提到 docs/，沒有一支在執行期讀 | 修：單價、尖峰時段與 11A.2 成本表照抄成字面常數逐格釘死，測試不再讀 docs/。改單價時三處一起改，`model_pricing.ts` 的註解寫明 |
| 2 | P3 | 寫入端的台北日與計價時間沒有測試釘住：把 `p_day` 改成 UTC 日、或把計價時間改成 `new Date()`，測試都還是綠的 | 修：補一個跨台北午夜的離峰案例（UTC 11/30 16:30 → `p_day` 是 12/01、用離峰價），跟原本的尖峰案例合起來，兩種突變都會紅 |
| 2b | P3 | 帳本、欄位與 RPC 的名字沒有跟 M1 比對；名字一漂移，保險絲就永遠 fail-open，只留 warn | 修：欄位名改成匯出常數，測試讀 M1 migration 原文，比對表、兩個欄位、RPC 簽名與兩條 GRANT |
| 3 | P3 | 鐵則 1、3 只在預算是 null 時成立。呼叫端傳 0 或負數會讀 DB，而且 `0 >= 0` 會判成燒斷，生成永遠停掉；傳 NaN 也會讀寫 DB；時間無效時 `taipeiDay` 會丟 `RangeError`，而且在 try 外面 | 修：預算不是有限的正數一律當成關；時間無效時不碰 DB、不丟錯，讀端當成沒燒斷，寫端回 null，各記一行 warn |
| 4 | P3 | 用量缺漏時會少算：`usage` 整個不見記 $0；只有輸出數時輸入記 0；有未命中、沒有命中時 `prompt − 未命中` 那段沒算 | 修：讀不出可靠的數字（缺輸出數、算不出 prompt 總數）時 `parseDeepSeekUsage` 回 null，保險絲改記保守估值 $0.0014（11A.2 最貴一列的全尖峰成本）；缺命中數時用 `prompt − 未命中` 補上 |
| 5 | P3 | 週末尖峰不確定：規格的來源欄只寫 UTC 時段，「平日」可能是推論；如果每天都算尖峰，週末會少估一半 | 不改程式：2026-11 網路搜尋的多個第三方價格頁都寫週一到週五、週末全天離峰，跟規格一致；有一處另外寫中國國定假日也算離峰，那幾天只會估高。官方價格頁仍然打不開，Eric 上線前在主控台核對 |
| 5b | P3 | 預審者注意到：PR-4a 說對過官方 API 文件，價格頁卻說在白名單外 | 更正說法：兩者都打不開，用量欄位是透過網路搜尋對過官方文件的內容。`deepseek.ts` 註解、規格 11A.8 與 PR 說明都改成這個說法 |
| 6 | P3 | 文件：`model_pricing.ts` 檔頭還寫「Anthropic 模型」；`tools/practice-agency-eval/pricing.ts` 寫「Edge 端不估 DeepSeek 成本」；合併後重新部署的是全部通用函式，不只 practice-chat | 修：前兩處更新；第三點寫進 PR 說明（其他函式只多了 `_shared` 裡沒人用的常數，行為不變） |

## 修正後的驗證

- `circle_cost_test.ts` 21 項、`deepseek_test.ts` 8 項、`cost_fuse_test.ts` 16 項全過。
- CI 清單裡 practice-chat 的 39 支測試檔：1052 passed、0 failed（1 項原本就 ignored）。
- 突變測試（repo 外的副本）16/16 抓到：寫端日期改 UTC 日、計價時間改 `new Date()`、預算只擋 null、不檢查時間、沒用量記 0、欄位名與 RPC 名漂移、週末也算尖峰、台北時差錯一小時、尖峰判斷右閉、保守估值調低、剛好等於預算不算跨過，以及用量解析的四種缺值估法。

## 預審確認沒問題的地方

- **既有呼叫端**：`callDeepSeek` 只在兩種錯誤的 `name`、`String()`、`JSON.stringify` 結果與 stack 首行不同。全 repo 的消費端都只讀 `.message`，監看工具用封閉清單分類，觀察不到差別。
- **用量解析不會丟錯**。
- **數字**：單價單位、尖峰 ×2、11A.2 七列全部重算吻合；台北日與尖峰的邊界正確。
- **DB**：fail-open、死線、RPC 三種回傳形狀，都跟 M1 的 SQL 與 GRANT 一致。
