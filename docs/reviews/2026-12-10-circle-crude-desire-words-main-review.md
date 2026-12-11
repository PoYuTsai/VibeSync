# 生活圈：粗話誤判（欲望詞不算粗俗詞） 主審紀錄（#184）

- 對象：#184：生活圈判粗話時先抽掉欲望詞（打炮、打砲、約炮、約砲、做愛…），跟私訊的冒犯階梯一樣；有欲望詞的留言，決策閘抽到「只按讚」改成不回；足跡裡有欲望詞、模型沒判越界的原文照放。改在 `circle_reply.ts`、`circle_footprint_memory.ts`，第 1 輪之後另外改了共用的 `_shared/crude_offense.ts`，新增 `circle_crude.ts`。生活圈的部分都在旗標 `MOMENT_CIRCLE_ENABLED` 後面。規格修訂五十。
- 主審：Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。改到生活圈的決策閘、私訊足跡記憶（AI prompt 裡放什麼）與使用者的越界紀錄，是 R2。
- 本機預審另有紀錄：`docs/reviews/2026-12-10-circle-crude-desire-words-prereview.md`。主審第 1 輪推翻了其中三個結論，那份紀錄已經標出來、文末補了說明。

## 第 1 輪（2026-12-10）

- 審的範圍：main `95caa2bda96f68301ec7aad56b28782917615a31` 到 head `e52516d2b52231deeac754031666618e4af5596d`，9 筆 commit。
- 封包 `packet.md` 的 sha256：`60bdebd955b2e6c5e3abf1e9afdb472f36e80cae7f42f095ce519e2fdf36b8cb`。封包清單 768 項主審全部核對過；patch 的 sha256：`7ddb49629b563fd9ac096622c18cef145393616eef6131789e562a347f1fe15a`。
- 回覆的 sha256：`86d6968d243ca2d8a18c637ef97e7afcea3dcffc0f68ef72f623ef68e956f49a`。
- 結論：`BLOCKED`，1 個 P1、1 個 P2。Bruce 定的三件產品選擇都照說的實作了，主審沒有異議，不用重議。PR 說明的「行為差異」表逐列查證成立；沒有欲望詞的一般留言 43,844 組決策與 1,164 組足跡前後完全相同，亂數順序沒有位移；通知、每日上限與成本帳不受影響。原文在 #184 的留言。
- Eric 2026-12-10 的指示（#184 的留言）：從共用函式修，讓 `containsCrudeInsult` 不要重複正規化，不要在生活圈另外補一個 OR；送出時判粗話也先拿掉零寬等格式字元與控制字元，送出與足跡用同一個判斷；兩件各補測試。PR 說明不要留本機的工作編號。修完推到同一個分支、改回 `next:eric-ai`，第 2 輪只看差異。

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P1 | 沒有欲望詞的真粗話會漏判：`FUCK YOU ¯\_(ツ)_/¯`、`FUCK YOU´` 在 main 直接不回、對她記越界，這張之後可能抽到按讚或回覆、不記越界，足跡也放原句。原因是 `containsCrudeInsult` 抽完欲望詞又整段交給 `containsCrudeSexualOffense`，等於正規化兩次：第一次 NFKC 把「´」「¯」拆成空白加組合符號，去空白後詞表照樣命中「fuckyou」；第二次 NFKC 把 `u` 跟組合符號合成「ú」「ū」，就比不到了。main 是「原判法 OR 抽詞後的判法」，這張只留後者。私訊的冒犯階梯用同一個函式，應該本來就有同一個洞 | `6145454b`：從共用函式修。新增 `containsCrudeInsultInNormalized`（給已經正規化過的字用，不再正規化），`containsCrudeInsult` 改成正規化一次、在同一份字上抽欲望詞再比對。沒有欲望詞時跟 `containsCrudeSexualOffense` 判得一模一樣；跟舊寫法比只會更嚴，多抓的都是組合符號被合進字母的那種（亂數語料 20,000 組驗證）。私訊冒犯階梯確認 main 上本來就漏，這兩句現在 +2、當輪已讀。新增 `_shared/crude_offense_test.ts`（八種間隔用變音符號 × 五個英文詞組、不再正規化、亂數語料比對兩個判斷、只會更嚴；CI 整個 `_shared` 目錄都跑），`offense_ladder_test.ts` 補一條 |
| 2 | P2 | 欲望詞旁邊有被零寬字元拆開的辱罵時，送出會漏記：「今晚約炮嗎，婊\u200b子」在 main 直接不回、對她記越界，這張之後送出時認不出剩下的辱罵，可能進到回覆模型，也不記越界；足跡會先拿掉零寬字元，所以私訊仍會遮字。單獨的「婊\u200b子」送出時漏判是原本就有的 | `47758c81`：新增 `circle_crude.ts`。照共用詞表正規化一次，**之後**才拿掉格式字元與控制字元（`\p{Cf}`、`\p{Cc}`），再抽欲望詞比對。順序不能反過來：先拿掉再正規化，被拿掉的字後面的組合符號會黏到前一個字母上，跟 P1 同一類。送出時的決策閘、`hasDesireTerm` 與挑足跡時的重判都用它；足跡改查他送出的原文（RPC 的 `user_body`，就是 DB 的 `body`），兩邊判出來一定一樣。單獨的「婊\u200b子」也一起收掉。獨立成一檔，是因為足跡不能 import `circle_reply.ts`（經 `prompt.ts` 會繞回足跡）。新增 `circle_crude_test.ts`（進 CI 清單）；`circle_reply_test.ts` 斷言送出時她一律不回、不會只按讚、對她記越界，路人不回、不記越界；`circle_footprint_memory_test.ts` 斷言 DB 是 false 時足跡遮字，並用亂數語料逐筆比對足跡與 `circleCrudeInsult`。取樣工具的測試也改用同一個函式 |

### 另外查到、一起處理的

- 主審列在殘餘風險的「`FUCK YOU\u200b´` 換成路人回覆時足跡會露出」：重驗過，`47758c81` 之後送出時與足跡都判成粗話，DB 是 false 時足跡遮字（有測試）。
- 對話分析的新話題素材擋字（`new_topic_handler.ts`，`containsCrudeSexualOffense` 或 `containsCrudeInsult` 命中就擋）：共用函式改了，合併後 `analyze-chat` 也會照常重新部署。兩個判斷取 OR，所以只會更嚴，而且只有「打砲／約砲夾在英文粗話中間、後面又接變音符號」這種刻意輸入（例如 `fuck打砲you´`）會從放行改成擋下：打砲、約砲不在粗俗詞表裡，抽掉後兩半接成「fuckyou」，舊寫法再正規化一次就比不到。亂數語料 200,000 組裡只有這一類不同。
- 開場救星（`opener_plan.ts`）與 Game 的判定（`game_fsm.ts`）用的是 `containsCrudeSexualOffense`，沒有變。
- `circle_policy.ts` 的註解改成指向 `circleCrudeInsult`。

### 殘餘風險（沒有在這張處理）

- 抽詞可能接出新的粗話：「片中打砲出現兩次」抽完會把「中」「出」接成「中出」，「打打炮炮」抽完仍剩「打炮」，main 與這張都會對她記越界（寧嚴勿漏的那一邊）。共用函式，私訊冒犯階梯也一樣。
- 用標點或注音拆字認不出來（例如「約炮嗎婊．子」「約ㄆ炮」）：送出時與足跡都不會清掉，DB 沒記越界時原文可進私訊。
- 組合符號直接打在字母上（例如「FUCK YOÚ」）：三個判斷都比不到，原本就是這樣，這張沒有處理。
- 模型判定有時間差：「今晚約炮嗎」抽到她回覆後，使用者的那一列先存、模型在背景生成；這時若已經開了私訊，第一次足跡查詢可能先讀到 `boundary=false` 並送出原文，她之後成功寫入越界，後續查詢才會遮字。另外同一則貼文只留一筆、總共最多三筆，欲望留言降了順位後，同篇原本排在它後面的普通留言也可能改為入選。
- 回覆模型收到 `reply` 後仍可自己選 `like`；Bruce 定的是擋掉未經模型判斷的讚。

### 修正之後的驗證

- 改到的測試檔：`_shared/crude_offense_test.ts`、`offense_ladder_test.ts`、`circle_crude_test.ts`、`circle_reply_test.ts`、`circle_footprint_memory_test.ts` 共 100 條全過；加上 `circle_policy`、`circle_footprint_handler`、`circle_footprint_flag_off_golden`、`game_fsm` 與對話分析的 `new_topic_source`、`opener_plan_write`，共 243 條全過。取樣工具的 `run_test.ts` 10 條全過。`6145454b` 單獨（不含 `47758c81`）也跑過，149 條全過。
- 把 main `a389d41d`（#181）合進來（`216c6c8b`）：#181 也在規格的修訂清單同一處加了一行（修訂四十七），兩邊都留、照編號排；修訂五十括號裡的說明改成接在修訂四十九之後（四十八、四十九還沒合併）。其他檔案沒有衝突。
- 整份 Edge 契約清單（`tools/ci/edge-contract-tests.sh`，Deno 2.9.8）在合進 main 之後的 `216c6c8b`：5041 過、0 失敗、1 略過。
- 變異測試 7 個，全部被抓到：共用函式改回正規化兩次；`containsCrudeInsultInNormalized` 裡再正規化一次；先拿掉格式字元再正規化；足跡改回查摺過的字；送出時改回共用函式（不拿掉格式字元）；足跡改回共用函式；只拿掉格式字元、不拿控制字元。
- `deno fmt --check`、`deno lint` 乾淨（`circle_reply_test.ts` 在 main 上本來就不符合 fmt，只檢查新加的區塊）；`deno check` 過了 `practice-chat/index.ts` 與 `analyze-chat/index.ts`。
- 新加的測試與註解裡，看不見的字元（零寬空白、組合符號）一律寫成 `\u200b` 這種跳脫寫法，檔案裡沒有新增看不見的字元。
