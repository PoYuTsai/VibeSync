# 審查紀錄：抽卡額度改版第一刀（Bruce 2026-11-03 規格 1a＋1b）

- 日期：2026-11-03
- 範圍：origin/main `4743f0b4` 之後的 commit：`beeb4655`（規格）、`b067447c`（1a：扣額度一定要使用者同意）、`4e01b626`（1b：每天免費翻牌 Starter 1、Essential 2，Starter 取消加抽，文案）、`a02e0c64`（文件）、`21976f05`（主審 1 修正）、`ec8cb5db`（主審 2 殘餘修正）與本紀錄。owner lane 不開 PR；規格建議的兩個 PR 改成兩組 commit（1a 不建議單獨 revert）。
- 風險等級：R2（訂閱權益、額度、付費頁、Edge 請求與回應欄位）。沒有資料庫 migration；Edge 只動 `practice-chat`。
- 撰寫：Claude（Anthropic）；主審：Codex（OpenAI，唯讀，reasoning high）。Bruce 的規格也是 Claude 寫的，主審家族沒有寫過這批程式。

## 決定依據

- Bruce〈抽卡額度改版實作規格：讓每一次翻牌更珍貴〉（`docs/plans/2026-11-03-draw-quota-scarcity-spec.md`）。
- Eric 2026-11-03「我們處理」；三題回「照預設」：D1–D13 照規格、1.0.2 等這批、第二刀（migration）第一刀上線後另外核准。
- Eric 2026-11-03 稍後改上線方式：「做到1.0.1也吃得到改動 UI改動放在1.0.2 萬一之後夥伴又有東西要改 我後續累積再一次審1.0.2」「所以我的意思是 等等假如出新build 就要吃到所有改動」→ 伺服器與 App 一起進 main，伺服器推上去就對 1.0.1 生效。

## 改了什麼（白話）

| 情境 | 改版前 | 改版後 |
|---|---|---|
| Starter 每天免費翻牌 | 3 位 | 1 位 |
| Essential 每天免費翻牌 | 5 位 | 2 位 |
| Starter 免費用完 | 可以扣 5 則加抽 | 不能加抽，進付費頁 |
| Essential 免費用完 | 扣 5 則加抽（App 確認窗） | 一樣扣 5 則，但伺服器要看到「使用者按了確認」才扣，沒看到回 409 |
| 圖鑑還沒翻牌、今天免費已用完（例如重開 App） | 不問就扣 5 則、沒看到機率 | 先跳「要扣額度翻牌嗎？」附這一次的機率 |
| 重開 App 後 Essential 免費用完按換一位 | 被錯送付費頁 | 扣額度確認窗 |
| 付費頁 | 每日 3／5 次、「升級後每天翻 3 位」 | 每日 1／2 次、方案卡「陪練每天中午翻 N 位」、免費版標題「升級後每天中午都有新的她」 |
| 圖鑑額度列（用完） | 今日免費翻牌 剩 0 / 3 | Starter「今天的翻牌用完了・下一位{今天｜明天}中午 12:00」；Essential「今日免費翻牌 剩 0 / 2・{今天｜明天}中午 12:00 恢復」 |

## 主審（R2）

### 第 1 輪（全範圍）

- base `4743f0b455d5d3d3aaa7b9c2b4415c926e75088a` → head `a02e0c64696afb01bb02f6c773023f6fb11d468c`（tree `e8c78680950acb387439149f4aa3f5bfdfb20e6a`）。
- 封包 SHA256SUMS.txt sha256 `22dad9f7eab0b9731f6bc42b27b12799a9e045ff2fcb7703c1c38e5b4edfece4`；changes.patch sha256 `061de41c662b43a18bf7e9adfb54d363af647ce97043f484c9110c7a20df499d`；送審提示 sha256 `63996f935923faf177943abbfb86960af03db642ea6a63578f7e57deb21fa0b6`。封包附不變式與失敗矩陣。
- 回覆 sha256 `4e0c787e1df49db7bc0eed24028bb912630902be3c5939ee761e3a8a821473a2`，`VERDICT: APPROVED_WITH_RISK`：沒有 P0／P1；P2-1 停在圖鑑跨過台北中午，舊窗的「剩 0 次」會把 Starter 送進付費頁；P2-2 加抽已扣費但回應遺失、重開後額度不夠付新的一次時，新加的未翻牌預判會擋住同一個 requestId 的回放。兩條都對照程式核實成立，選擇修掉，不請 Eric 接受風險。
- 處理 `21976f05`：額度過了重置點先補抓、補不回來不拿舊數字擋人（送出、不帶同意，由伺服器裁決）；上一次一般翻牌沒拿到結果、同一個目前對象、30 分鐘內，就直接用同一個 requestId 重送，不做付費前判斷、不帶同意；ADR #60 補 1.0.1 的 Starter 跨中午落差。拿掉任一修正，對應的新測試會失敗。

### 第 2 輪（差異）

- base `a02e0c64` → head `21976f05cd0ca62728b7b6cc484016edcc3e0461`（tree `2a9ae81176fca719ab5106a4e60c3e4f01d4cfd5`）。
- 封包 SHA256SUMS.txt sha256 `36885562ae6eef53f98c59c7e9d5ed9c4b008b7b4431f6d29c73b5a6abf9c6f3`；changes-delta.patch sha256 `38d6f8807d085b62b5a5295598310ad7694b24f012e2463cf485e1460ed251fb`；送審提示 sha256 `0480974614293957ba2aa670bf49c9cd4287facccab468c08bc3556fac333c99`。
- 回覆 sha256 `526fb2a6c4810ec1a195dd9bc359ca700d41cbd186e7dec532207b1c0f8ceccd`，`VERDICT: APPROVED_WITH_RISK`：第 1 輪兩條確認修好；新 P2（依第 2 輪規則列為殘餘、不擋）：手機時間比伺服器快時，409 回的重置點會被當成已過期，付費前判斷不問就再送，伺服器又回 409，一直重送（不扣費）。核實成立。
- 處理 `ec8cb5db`（第 2 輪之後，沒有再給主審看）：收到 409 改走專用處理，照伺服器這次的要求跳寫明扣額度的確認窗，訊息額度不夠付就上鎖提示，絕不自動再送。改回一般判斷時，「重置點早於手機時間」那支測試會失敗。預設兩輪已用完；要第 3 輪需 Eric 一句例外。

## 殘餘風險

- **主審結論是「有風險但可放行」**，需要 Eric 明確接受；`ec8cb5db` 沒有經過主審。
- **1.0.1 的落差**（ADR #60「代價」）：1.0.2 上架前，1.0.1 付費頁還寫舊次數（每天翻 3／5 位）；1.0.1 的 Essential 免費用完後加抽會看到「翻牌失敗了，再試一次。」、不扣費；1.0.1 的 Starter 翻完停在圖鑑跨過中午會被送進付費頁，離開圖鑑再進來就好。
- 第二刀前 Essential 加抽仍是每次 5 則、每天不限次數。
- 測試字型下，320 寬配字級 1.3 時圖鑑「已收集 0 / 100」那一列本來就會撐破（base 既有，真字型與真機未驗證）；額度列的版面測試改用 500 寬量。
- CI 的 Edge 契約清單（`tools/ci/edge-contract-tests.sh`）沒有 `draw_handler_test.ts`、`draw_decision_test.ts`、`validate_test.ts`，這三支只在本機整個 `practice-chat` 目錄跑過；要加進清單是改 CI 設定，另外問 Eric。
- 真機與 TestFlight 都還沒測（驗收步驟見規格 §4.5）。

## 上線步驟

1. Eric 核准把分支併進 main 並推送：會觸發 `Build & Distribute`、`Deploy Web`、`Deploy Edge Function`（整組 8 個函式依序重新部署，只有 `practice-chat` 的程式跟上次成功部署 `4743f0b4` 不同）。
2. 推上去、Edge 部署完成後，伺服器規則立刻對所有版本生效（包含 1.0.1）。
3. Eric 手動跑 `Release to App Stores` 出新的 1.0.2 build，TestFlight 照規格 §4.5 驗收；1.0.2 送審時間由 Eric 決定。

## 測試證據

- Deno：`deno test -A supabase/functions/practice-chat/` 2109 passed、0 failed、1 ignored；`bash tools/ci/edge-contract-tests.sh` 3454 passed、0 failed、1 ignored。
- 等價測試 golden：照檔頭程序在 `7f1d6d6c` 的樹上套 1a 與 1b 重跑 printer，`draw_status` 那一行跟本樹印出來的逐位元組相同，其餘 178 案不動。
- Flutter：`flutter analyze` 無問題；第 1 輪 head 全套 5317 passed、13 skipped、0 failed；最終程式 `ec8cb5db` 全套 `flutter test --concurrency=3` 5324 passed、13 skipped、0 failed。
- 反向驗證：409 時儀式不揭曉、額度列換行、可重送的翻牌直接重送、額度過了重置點先補抓、409 一定先問，拿掉各自的修正，對應測試都會失敗。

### 主審 1 回覆全文

本輪發現 **2 項 P2，未發現 P0／P1**。可在 Eric 明確接受以下風險後放行；建議先補修。

審查範圍：`4743f0b4..a02e0c64`。全程唯讀，封包雜湊通過；`SHA256SUMS.txt` 的 SHA-256：
`22dad9f7eab0b9731f6bc42b27b12799a9e045ff2fcb7703c1c38e5b4edfece4`

1. **P2：Starter 跨過重置點後，仍可能被舊額度送進付費頁。**

   位置：[practice_collection_screen.dart:530](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review_draw_r1/packet/evidence/source/lib/features/practice_chat/presentation/screens/practice_collection_screen.dart:530)，以及 [draw_decision.ts:34](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review_draw_r1/packet/evidence/source/supabase/functions/practice-chat/draw_decision.ts:34)。

   Starter 翻完後保持已揭曉狀態，留在圖鑑跨過台北中午，再按翻牌：`_drawWithPaidChecks` 仍以舊的 `freeRemaining == 0`、`drawExtraCost == 0` 開付費頁，沒有檢查 `drawNextResetAt`，也沒有先重新查詢。關閉付費頁再按仍可能重複，須離開圖鑑重新進場補水。

   這次取消 Starter 加抽，讓正常 Starter 成功翻牌後也會進入此阻擋條件；此前加抽價為 5、訊息額度足夠時，仍能送到伺服器取得新窗免費抽。這也不只是規格接受的「額度列不自動更新」。

   **建議：**按翻牌時先處理過期快照，重新查詢額度，或不帶同意交給伺服器裁決；補「已揭曉 Starter 跨中午」測試。舊版相同預判路徑也受新伺服器影響，應補入 ADR #60 的相容代價。實機重現**未核實**。

2. **P2：新增未揭曉預判會阻擋已扣費、回應遺失的冪等重送。**

   位置：[practice_collection_screen.dart:470](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review_draw_r1/packet/evidence/source/lib/features/practice_chat/presentation/screens/practice_collection_screen.dart:470)、同檔第 548 行；原 requestId 到 [practice_chat_providers.dart:1664](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review_draw_r1/packet/evidence/source/lib/features/practice_chat/data/providers/practice_chat_providers.dart:1664) 才讀取。

   具體情境：Essential 沒有可還原的練習／草稿，以最後 5 則額度確認加抽；伺服器成功扣費，但回應遺失。30 分鐘內重開 App，pending requestId 仍有效，訂閱同步後剩餘額度為 0，翻牌查詢回免費剩 0、加抽價 5。新預判先走「額度不足」並上鎖，根本進不了 controller 的同 requestId 回放。

   結果是無法從重試取回已付費收據並完成揭曉；伺服器收藏紀錄仍在，並非角色被刪除。base 的未揭曉分支原本會直接送出，能走回放。

   **建議：**將有效 pending 請求的收據恢復與新抽預判分開；恢復時沿用原 requestId，且不得因此授權新的扣費。補「扣費成功但丟回應、重開後餘額不足」測試。實機重現**未核實**。

其餘核對結果：

- **伺服器：**未見缺少 `confirmPaidExtra: true` 仍新增扣費的路徑。Free／Starter／未知方案不允許加抽；Essential 未同意且免費用完回 409，同意後訊息額度不足回 429。既有成功 requestId 可無同意回放，SQL 回放先於扣費判斷，不再次扣費。
- **App：**正式呼叫點只有寫明扣額度的確認窗確認後才送同意。409 不揭曉、不自動重送；網路失敗還原會清除 `drawConfirmRequired`。首抽發放等待、補水等待與方案未確認保護仍在。
- **Golden：**獨立在記憶體反向套用全部 28 檔 patch 成功；179 案確實只有 `draw_status` 的 response／RPC 兩面改變。歷史 `7f1d6d6c` printer 執行過程僅有作者敘述，**未核實**。
- **1b／文件：**常數、方案文案、台北日期換算與 `Flexible` 一致；方案變動測試仍保留等待新補水及重新取得扣費同意的保護。ADR、bug-log、pricing-final 大致一致，但未記載上述風險。
- **驗證限制：**本輪未重跑 Deno／Flutter／PostgreSQL 測試；`tests.md` 的通過數是作者證據。實際上架 1.0.1 二進位行為**未核實**。既有 Essential 過期快照仍可能要求確認或被額度鎖擋下，屬**範圍外殘餘**，未列為本輪擋路項。

VERDICT: APPROVED_WITH_RISK

### 主審 2 回覆全文

**第 1 輪兩條 P2 已修正；本輪新增 1 項 P2 殘餘風險，依你指定的規則不阻擋。未發現新增未經同意扣費的路徑。**

審查範圍：`a02e0c64 → 21976f05cd0ca62728b7b6cc484016edcc3e0461`。全程唯讀；封包雜湊全部通過，另在記憶體反向套用五檔差異，前後 blob 雜湊均吻合。

兩項修正確認：

- **P2-1 已修正：**Starter 已揭曉後跨過中午，會先補抓額度；補抓失敗且快照過期時，舊的「剩 0 次」不再觸發付費預判，而是送出不帶扣費同意的請求。等待旗標防連點，`skipQuotaRefreshWait` 避免同一次點擊反覆補抓。
- **P2-2 已修正：**`hasResumableDrawRequest` 與 controller 一般抽沿用 requestId 的條件一致：目前角色指紋相同、非券抽、未超過 30 分鐘 TTL。重送略過付費頁、額度鎖及集滿確認，預設不帶 `confirmPaidExtra`；SQL 先回放再檢查扣費資格，不會因本次重送授權新扣費。未處理過的請求若需要扣費，仍回 409。

**新增發現：P2，手機時間超前時，409 可能引發自動重送迴圈。**

- **位置：**[practice_collection_screen.dart:751](/tmp/claude-1000/-home-eric1-work-VibeSync/ee2d0417-65cb-4391-88ce-e3d6a771bdc5/scratchpad/review_draw_r2/packet/evidence/source/lib/features/practice_chat/presentation/screens/practice_collection_screen.dart:751)，同檔第 516、577–586、846–858 行。
- **問題：**新的 `_knownFreeRemaining` 會把過期數字轉成 `null`，也影響剛收到 409 的處理。409 listener 呼叫 `_drawWithPaidChecks` 後，可能跳過確認窗，直接再送一次抽卡。
- **具體情境：**Essential 免費抽已用完、尚未集滿、沒有額度鎖；伺服器為 11:59，手機快兩分鐘、已顯示 12:01。409 回傳的中午重置點被手機判為過期，於是再次無同意送出，伺服器再回 409，直到條件改變。若已集滿，則可能只問重複角色，仍不出現扣費確認。
- **建議修法：**409 使用專屬處理，明確停止自動送出；扣費確認應依這次伺服器要求判斷，不能被本機快照過期邏輯取消。補「409 的 resetAt 早於手機時間」測試，驗證不自動再送、確認前不帶同意。
- **影響與驗證：**這條路徑仍不帶扣費同意，未見新扣費或資料遺失；依本輪規則列為不阻擋殘餘風險。控制流程已靜態核對，實機迴圈**未核實**。

一般未過期的扣費確認與集滿確認仍保留。`tests.md` 的 1068 項通過及反向驗證屬作者證據；本輪未重跑 Flutter／Deno／PostgreSQL，完整測試最終結果與真機行為**未核實**。

封包綁定：`SHA256SUMS.txt` 的 SHA-256 為  
`36885562ae6eef53f98c59c7e9d5ed9c4b008b7b4431f6d29c73b5a6abf9c6f3`

VERDICT: APPROVED_WITH_RISK
