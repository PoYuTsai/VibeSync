SHA256SUMS.txt sha256: e2c06b20f3d5ebb7121463c268ae3e8978eae838f10f978f0a7c365205b5c24f；head: fbeb4575db2cd3bc3580723a2af2e1ba32f99388

封包雜湊與清單內檔案驗證通過。未發現 P0／P1，也未找到第二版關閉時，相較 base 新增的提示詞、排卡或扣費行為差異。以下風險可在**第二版維持關閉**的前提下接受；正式開啟前建議修正前三項。

1. **P2：移除帶張力段落時，一併刪掉玩笑的具體界線。**  
   位置：`evidence/source/supabase/functions/analyze-chat/guide_v3/two_stage_prompts.ts:378–382`；`card_directions.ts:121–123`。  
   `dropBullet` 刪除整段，包括原本 `guide_text.ts:97` 的「不評外表、身材、照片，不碰她在意或受過傷的事」，新接法只搬回「虧事不虧人」。例如她分享曾被嘲笑穿搭的事，若判成一般分享而排到幽默調皮，寫卡已失去禁止拿傷處開玩笑的明文。說明階段的「不誇這類內容」發生在送卡之後，無法補救。  
   **建議：**把既有界線完整保留在第二版寫卡提示，並測試最終組出的提示詞仍包含它們。

2. **P2：B29 的免填空例外，錯誤套用到同輪其他身分題。**  
   位置：`evidence/source/supabase/functions/analyze-chat/guide_v3/rules.ts:465–470`；同檔 `620–643`。  
   她先問「為什麼單身」，再問「幾歲、做什麼工作」，且 `identityQuestion=true`、`hisStatedFacts=[]`、標到 B29 時，三張卡原本的「留空格」全部變成「只用反應」。最後的工作／年齡問題又成為每張卡的主問題，形成「必須回答身分資料，卻沒有允許填入資料的做法」的衝突。這是已知限制，但仍屬正確性問題；目前證據能確認規格矛盾，不能斷言模型一定編造。  
   **建議：**將例外限於單身原因，保留其他身分題的填空方式；補同輪混合問句測試。

3. **P2：新增說明指令整句照抄，仍可能通過外洩檢查。**  
   位置：`evidence/source/supabase/functions/analyze-chat/guide_v3/explain.ts:82–110`；`stream_flow.ts:1692–1706`。  
   `EXPLAIN_V2_SENTINELS` 只收規則第一條。例如模型輸出完整第三條「名詞放在括號裡、只寫名詞本身，只用下面名詞表的，照名詞表的意思講；一段最多一個。同一組卡盡量用不同的名詞。」時，沒有對應哨兵，也未超過 140 字或包含內部代號，因此這段內部指令可被送作卡片說明。現有測試只注入名詞表意思，未涵蓋此類規則。  
   **建議：**替新增的純指令句補哨兵，逐條驗證照抄會移除，同時保留正常說明的反例測試。

4. **P2：重評驗收組時，乾跑印出的指令遺失 `--cases`。**  
   位置：`evidence/source/tools/v3-card-variety-blackbox/run.ts:672–675`、`1690–1691`。  
   使用 `--rejudge=acc-a --cases=acceptance-a` 乾跑，`dryRunSelection` 提早回傳，印出的真跑指令只有 `--rejudge`。照抄後案例集退回 `default`，遇到驗收案例 ID 就拋出「找不到案例」，無法完成重評。  
   **建議：**重評指令也保留案例集，或從原始 manifest 讀取；補兩選項同時使用的測試。

5. **P3：`v3.6` 加上方向紀錄，不能完整辨識第二版執行紀錄。**  
   位置：`evidence/source/supabase/functions/analyze-chat/guide_v3/card_directions.ts:711`、`1055`；`stream_flow.ts:893–909`。  
   B47 或單張收尾直接略過方向安排，`directionStats=null`，因此沒有工程說明所依賴的 `directions.herNeed`。這些請求可能已使用 v3.7 寫卡／說明，紀錄卻仍只有 `v3.6`，事後難以分辨實驗版本。未見因此破壞扣費。  
   **建議：**在第二版啟用時另記明確版本或開關欄位，不依賴是否排到方向。

其餘核對結果：`test` 值有測試帳號限制；未成年、明確拒絕與 B47 固定排法未見新增回歸。`directionGrounded` 留在內部規格／trace，`plannedCards` 仍使用既有任務代碼，未見新的 App 欄位需求。`--cases` 未繞過付費閘；`writeRaw` 隨紀錄寫入輸出目錄；打勾表未直接露出臂名或種類，正常八組的七組過關算法正確。

提供的測試紀錄顯示 Edge 2168 項、工具 29 項通過；我未重跑測試、未執行 Flutter、未修改檔案。App 與資料庫實作不在封包內，實際整合未核實。`cafe_where` 首次零卡的根因仍待確認，第二次出卡不能證明已修復。

VERDICT: APPROVED_WITH_RISK