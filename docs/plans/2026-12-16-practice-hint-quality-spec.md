# 練習室 Hint 品質修正規格

版本 1.0 ｜ 2026-12-16 ｜ 適用 Supabase Edge Functions（`practice-chat`）、App 練習室畫面與 `tools/`

**Hint 寫得差、照貼還會扣分，主因不是模型不夠強，而是四件事疊在一起。第一，寫提示的模型和打分數的分類器用兩套標準，新手版提示甚至沒教「她在測你時怎麼接」。第二，「升溫／穩住」沒有定義，模型自己把升溫寫成反嗆、把穩住寫成認輸加解釋，剛好都是分類器會扣分的方向。第三，模型先寫兩句回覆、最後才寫心法，心法看對了也來不及用上，還會跟回覆打臉。第四，提示送出前沒有人用打分數那套標準檢查過，離線評測也只量速度和外洩。照貼會扣分的直接原因是：分類器把那句判成「有壓迫感」或「越界」時，照貼保護不生效（ADR #50 決定 2），新手挑戰難度一句就是 −4 到 −12。主要修法：提示與分類器共用同一份判準、把兩句定義清楚、改成先判讀再寫、送出前先用分類器試算、App 面板不再把她最新一句擠出畫面，以及先建一套「照貼後會不會扣分」的評測當驗收。**

本文件是待實作的規格，依據 [main 版本 0cf153b](https://github.com/PoYuTsai/VibeSync/commit/0cf153b3498fafbb37ab7c6c9f700c3b6908461a)，程式位置與行號以這個版本為準。起因是 2026-12-16 本 session 使用者提供的一張 iPhone 截圖（第 1 節），以及「有些照傳甚至會扣分」的回報。這次只做了讀程式、讀文件和離線組 prompt，沒有呼叫任何付費模型，也沒有碰正式資料。新增的函式、欄位、旗標名稱都是建議；第 9 節的六個決定待 Eric 拍板。

**閱讀順序**　第 1 節截圖拆解、第 2 節照貼為什麼會扣分、第 3 節根因。修法在第 4 節，評測與驗收在第 5 節，PR 拆法在第 6 節，真機步驟在第 7 節，待決定事項在第 9 節。

## 1. 截圖拆解

### 1.1 畫面狀態（依程式推定）

| 項目 | 推定 | 依據 |
| --- | --- | --- |
| 模式 | 新手模式 | 面板標題是「Hint」；Game 模式會顯示「Game Hint」（[practice_chat_screen.dart:3022-3023](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/lib/features/practice_chat/presentation/screens/practice_chat_screen.dart#L3022-L3023)） |
| 難度 | 挑戰 | 角色卡顯示「挑戰」 |
| 對話順序 | 她「喔喔 原來」「我以為你住附近還怎樣的」→ 你「住附近感覺更刺激齁」（這句 +4，這輪有升溫）→ 她回「心虛的是你吧」「我又沒怎樣」→ 你按第 5 顆提示 | 見下方說明 |
| 第 5 顆 | 剛在這一輪用掉 | 「剩 0 顆」跟兩張卡同時出現，就是第 5 顆剛用掉的正常狀態，widget test 有這個情境（`test/widget/features/practice_chat/practice_chat_screen_style_test.dart:3055`「hint panel disables request button after fifth hint」） |

她最後那句不在畫面上，是推定出來的。「+4」只會來自剛回來的那一輪，送出時就清掉；提示內容也是送出就清（[practice_chat_providers.dart:2636-2659](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/lib/features/practice_chat/data/providers/practice_chat_providers.dart#L2636-L2659)）；而且只有最後一則是她的訊息時才按得了提示（同檔 422-436 行）。所以「住附近感覺更刺激齁」下面一定還有她的回覆，心法引用的「心虛的是你吧 我又沒怎樣」就是那一句。它不在畫面上，是因為提示一到面板就自動展開（[practice_chat_screen.dart:2927-2942](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/lib/features/practice_chat/presentation/screens/practice_chat_screen.dart#L2927-L2942)），聊天列表卻只在則數、送出中、換場、拆解卡變化時捲到底（同檔 544-549 行）。面板變高時列表不會跟著捲，她最新一句就被擠出畫面。把那一場往下捲就能確認。

### 1.2 逐句問題

| 截圖內容 | 問題 | 根因 |
| --- | --- | --- |
| 升溫回覆「妳才心虛吧 一直解釋」 | 把她的「心虛」原封丟回去，等於反過來定她的罪，「一直解釋」還放大了她的話。分類器把「反打」算過關、「攻擊」算沒過，這句剛好卡在中間，判哪邊看運氣。Game 版提示明文禁止「反過來定她的罪跟她互嗆」，新手版沒有這條 | R1、R2 |
| 穩住回覆「好啦我認了」「單純想跟妳講早安而已」 | 認輸之後再解釋自己的動機，就是自證。人設遇到自證會「自然降溫、變短或吐槽」，分類器的「防禦」定義也包含「自證／過度解釋／討好」 | R1、R2 |
| 心法「…順著玩才接得住梗；直接認輸會顯得弱。」 | 判讀是對的，卻跟穩住那句（認輸）正面打臉 | R3 |
| 面板上方最後一則是自己的「住附近感覺更刺激齁」 | 心法在講一句畫面上看不到的話，看起來像舊提示或答非所問 | R7 |
| 「Hint 剩 0 顆／本場已用完／本場提示已用完，先用自己的話試著回覆。」跟兩張可以套用的卡同時出現 | 文案像在說已經沒有提示，卡片卻還能按 | R7 |

## 2. 照貼為什麼會扣分（現行規則）

「套用」只把那句填進輸入框，不會直接送出。送出時 App 會附上原提示文字（`appliedHintType`／`appliedHintText`），伺服器自己比對：去掉空白、標點、全半形差異後完全相同，才算原封貼（[handler.ts:565-600](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/handler.ts#L565-L600)、1461-1470 行）。保護規則在 [handler.ts:1430-1510](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/handler.ts#L1430-L1510)：

| 情況 | 新手・挑戰難度、影響中等時的結果 | 依據 |
| --- | --- | --- |
| 原封貼，分類器判「安全」 | 扣分抬回 0。要加分仍得判「接住」或「過關」，判「普通」就持平 | [ADR #50](../decisions.md) 決定 2、ADR #59 |
| 原封貼，分類器判「有壓迫感」 | 不保護：熱度 −3×1.3 → −4（同時判防禦時到 −10），熟悉度 −3 | ADR #50 決定 2「分類器判 pushy／overstep 時提示不再受保護，照常扣分」；測試鎖住（`index_test.ts:2374`） |
| 原封貼，判「越界」或命中硬規則（例如還沒到曖昧階段就「來我家睡」） | −10 到下限 −12 | [handler.ts:602-679](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/handler.ts#L602-L679) |
| 改過字（相似度 ≥0.58） | 要分類器判「對齊」，而且不是防禦、越級、測試沒過，才保護。被判防禦又沒過測試時 (−5−4)×1.3 → −12 | handler.ts:1453-1458 |
| 不論哪種 | 她的心情和心裡話照分類器更新，不受保護。她變冷之後，下一輪更容易被扣 | [temperature.ts:990](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/temperature.ts#L990) |
| Game 模式 | 上面的負分再乘 1.35；判到框架崩乘 1.55，判到油膩、冷掉風險或越框乘 1.8（下限 −18） | [game_fsm.ts:1073-1140](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/game_fsm.ts#L1073-L1140) |

分數表在 [temperature.ts:204-222](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/temperature.ts#L204-L222)，挑戰難度扣分乘 1.3、加分乘 0.7（[practice_persona.ts:397-413](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/practice_persona.ts#L397-L413)）。

**所以原封貼還被扣分，只有一條路：分類器把那句判成有壓迫感或越界，或命中硬規則。** 這是 ADR #50（2026-10-03）刻意的設計，測試也鎖住了。問題在於寫提示的模型不知道分類器怎麼判壓迫。提示詞只寫「低壓曖昧，可以輕推但不能油、不能逼近」（[hint.ts:1904](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L1893-L1905)），分類器的定義卻是「有壓迫感、急、油或太靠近」，還會看目前的關係階段（[temperature.ts:1312-1313](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/temperature.ts#L1312-L1313)）。升溫回覆最容易中。

另外兩種情況使用者也會覺得是「照傳扣分」：一是稍微改了字，結果掉進上表第四列，原封貼是 0 分，改兩個字卻 −12；二是這輪沒扣，但她心情變差，下一輪自己打的句子被扣。

目前沒有紀錄能算出這些情況多常發生。轉換紀錄 `practice_chat_succeeded`（[handler.ts:6325](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/handler.ts#L6325)）有分類結果和分數變化，但沒記這輪套用哪一句、是不是原封、保護有沒有生效，只能用 `hintAlignment` 不是 `none` 間接推。資料庫也沒有存任何「套用提示那一輪」的分數（ADR #1 起聊天回合不進資料庫）。第 4.6 節補上紀錄。

## 3. 根因

### R1　寫提示和打分數用兩套標準，新手版連「被測試時怎麼接」都沒寫

打分數的是 DeepSeek 分類器（[temperature.ts:1263-1264](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/temperature.ts#L1263-L1264)）：

> connection：caught=接住她的情緒/玩笑/上下文；neutral=普通但不傷；missed=沒接住或答非所問；defensive=防禦/自證/過度解釋/討好；overstepped=明顯越級或冒犯。
> testHandling：none=沒有小測試；passed=她在測你穩不穩，而 user 用承認、幽默曲解、反打或低壓方式接住；failed=被測到後防禦、玻璃心、硬解釋、攻擊或討好。

人設用的是同一套（[consistency_prompt.ts:59](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/consistency_prompt.ts#L59)）：「如果對方先承認、幽默曲解、反打得輕鬆、或低壓接住，你可以變得更願意聊。如果對方防禦、自證、攻擊、討好或硬推進，你可以自然降溫、變短或吐槽。」挑戰難度還寫了「小測試可以更常、更尖銳」（同檔 36 行）。

出題的人設和改考卷的分類器標準一致，寫參考答案的 Hint 卻拿另一套：

- 「她在測你時別解釋、別互嗆、順著演」只寫在 Game 版（[hint.ts:1488](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L1488)）。新手版的立場選項段落還叫模型「照接住測試的打法走，別認真解釋自己」（[hint.ts:1608](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L1608)），可是新手版根本沒寫那套打法。
- 新手版反而有兩處會把模型推向自證：「被直接問時先回答或表態」（[hint.ts:1797](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L1797)），以及小測試契約的「兩案直答…零問」（[consistency_prompt.ts:28](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/consistency_prompt.ts#L28)）。另外「warmUp、steady、coaching 各自重用 assistant 最新一句的具體詞」（[hint.ts:1850](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L1850)）沒說怎麼重用，「妳才心虛吧」就是把她的詞原封丟回去。
- 分類器的三組標準（接住／普通／沒接住／防禦／越級、過關／沒過、安全／壓迫／越界），提示詞一個都沒提，只有一句「穩住與升溫都不可扣分」。模型不知道怎樣算扣分。
- 心法和拆解卡共用 `PRACTICE_COACHING_RUBRIC`（`coaching_rubric.ts`），但沒跟分類器共用。截圖的心法說「直接認輸會顯得弱」，分類器卻把「承認」算過關，連心法自己都跟分類器不一致。

用正式程式離線組一份新手版提示（不呼叫模型）：system 3,178 字加 user 1,016 字，跟測試有關的只有小測試契約一行，以及角色資料的「評分/標準：用半開玩笑的標準測對方會不會急著自證」。角色資料告訴模型她在測你會不會急著自證，卻沒告訴模型不要自證。

### R2　「升溫／穩住」沒有可執行的定義

提示詞只有「warmUp 是『升溫回覆』，steady 是『穩住回覆』」（[hint.ts:1793](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L1793)）和「穩住與升溫都不可扣分」。原始設計（`docs/superpowers/specs/2026-06-28-practice-beginner-temperature-hint-design.md:92-94、180-181`）寫的是：升溫「較有機會讓互動更有趣或更推進」「不能油、不能壓迫」，穩住「低風險、不扣分」。但「低風險」怎麼做、遇到測試各自怎麼走，都沒寫。

模型就照字面把升溫寫成反擊、把穩住寫成退讓。一般聊天不會出事，遇到測試兩邊都踩雷：反擊會被讀成攻擊，退讓加解釋會被讀成自證。schema 其實已經有 `warmUpLabel`／`steadyLabel`（[hint.ts:257-267](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L257-L267)），可以把卡片標題換成情境字眼，但目前只在「她問你喜好」時要求填。

### R3　先寫答案，最後才想

提示的工具 schema 屬性順序是 warmUp → steady → 兩個標題 → coaching（[hint.ts:242-283](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L242-L283)），模型通常照這個順序寫。Sonnet 5 呼叫時又關掉思考（[claude.ts:137](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/claude.ts#L137)），輸出上限 500 tokens（[handler.ts:291](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/handler.ts#L291)）。等於兩句回覆在心法之前就定了，心法的判讀（「順著玩」「認輸顯弱」）來不及影響回覆，還會跟回覆打臉，截圖就是這樣。

API 沒有保證生成順序一定照屬性順序。這一條是依症狀推斷，S3 要用評測確認。

### R4　沒有人檢查「照貼會不會扣分」

- 生成後只擋紅線（外洩、L4、罐頭句）和結構。其他品質門從 2026-08-07 起只記錄不擋（[hint.ts:170-181](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L170-L181)、2969-3097 行），記錄也只進邊緣函式日誌。
- 沒有任何一道檢查拿提示去問打分數的分類器，程式、文件、工具裡都沒有。
- 離線評測量的是別的東西。`tools/practice_single_shot_eval` 量速度、成功率、503、外洩，最近一次完整跑是 2026-07-23。`tools/practice-difficulty-bakeoff` 有跑分類器，但從不套提示（`bakeoff.ts:488` 固定 `protectedAppliedHint: false`）。`tools/eval-kit` 目前只有卡牌工具在用。
- 之後提示詞改了很多輪（08-11 Game 品質、08-12 語感、08-19 台語、10-03 ADR #50 保護規則、12-15 否認句），沒有一輪留下「照貼後分數」的回歸數字。

### R5　提示詞太長，靠正則補洞

- Game 版提示 system 1,811 字加 user 6,271 字，新手版約 4,200 字。
- `hint.ts` 3,322 行、`hint_fact_ledger.ts` 3,082 行；光是判斷一句算不算問句的 `classifyHintQuestionComposition` 就約 735 行（[hint.ts:2052-2786](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L2052)）。
- 註解自己寫了「被前面十幾條稀釋掉」（hint.ts:1523）、「規則堆太多後面幾條會被模型忽略（踩坑紀錄）」（hint.ts:1874）。
- 個案補丁直接寫進共用提示。例如每一輪、每個角色都會讀到「只說路過香店、她問哪家/多香，只能用『路過』『很香』這些已知內容」（[hint.ts:1792](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L1792)）。
- 2026-07-13 的語意品質設計寫過「『高手感』不再靠 production regex 判斷」（`docs/plans/2026-07-13-practice-semantic-quality-pipeline-design.md:85`），後來又長回來了。

核心判準（怎麼接測試）被淹在裡面，新手版甚至沒寫。

### R6　照貼保護的例外和斷崖

詳見第 2 節：

- 原封貼被判壓迫就照扣，這是設計。
- 被判防禦的提示，原封貼 0 分，改兩個字 −12。
- 照貼只保證不扣分，判「普通」就持平。ADR #59 自己寫明了這個代價。
- 她的心情不受保護。

另外，拆解卡早就規定照提示做的部分不算使用者的錯：「使用者照 Hint 做的部分不得寫成他的缺口…批評的主詞一律是『這輪教練路線』」（[prompt.ts:1580](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/prompt.ts#L1580)）。溫度計卻把同一句算在使用者頭上，兩邊互相矛盾。

### R7　畫面讓提示看起來答非所問

- 面板展開時聊天不會捲到底，她最新一句被擠出畫面（第 1.1 節）。
- 第 5 顆剛用掉時，鎖頭那行「本場提示已用完，先用自己的話試著回覆。」跟這輪的卡片同時出現（[practice_chat_screen.dart:3138-3150](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/lib/features/practice_chat/presentation/screens/practice_chat_screen.dart#L3138-L3150)）。
- 已排除「App 顯示舊提示」：送出就清；晚到的提示會被世代計數器丟掉；從本機還原提示時，要 `aiCount` 等於目前輪數才會顯示。

### R8　次要

- 逐字稿有裁切：最新一句留 68 字，其他近期留 44 字，更早留 28 字（[hint.ts:422-427](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/hint.ts#L422-L427)），長訊息的關鍵字可能被切掉。
- 提示只拿到她的心情標籤，沒拿到分類器寫的她心裡那句（innerThought）。伺服器的 ledger 有存（`partner_inner_thought`）。
- 輸入框只要還綁著提示，App 就會標記「套用」，整句重寫也一樣。伺服器會重算是不是原封，影響小。

## 4. 修改規格

### 4.1　S1：一份判準，三方共用

**目標**　寫提示、人設、打分數用同一套話描述什麼叫接住、過關、壓迫。

**做法**

1. 新增 `turn_rubric.ts`（建議名稱），把 connection／testHandling／boundary 的定義做成資料（標籤加中文說明），產生兩種文字：
   - 給分類器的版本，要跟今天的 prompt 逐字相同。分類器 prompt 有 golden 測試，這一步不得改到任何分數。`BOUNDARY_CLASSIFIER_RULE` 已經是共用常數，照用。
   - 給提示的版本，只用中文，不出現英文標籤，避免心法把判分術語帶出去。示意：「你的兩句會照這個標準算分：接住＝接住她的情緒、玩笑或上下文；防禦＝自證、過度解釋、討好；她在測你時，承認、幽默曲解、輕鬆反打、低壓接住算過關，防禦、玻璃心、硬解釋、攻擊、討好算沒過；有壓迫感、急、油、太靠近，會扣分。」
2. 新手版和 Game 版提示都放這段。Game 版 1488 行那條保留，或併進來。
3. 改寫跟它衝突的句子：
   - 「被直接問時先回答或表態」改成：「她真的在問資訊時先回答；她在虧你、測你、把球丟回來時，不要認真解釋或澄清。」
   - 小測試契約（`consistency_prompt.ts:28`）的「直答」寫清楚是「直接表態，可以大方認或幽默接，不是解釋理由」。這段現在只有 `hint.ts` 在用，註解寫的「語意複核共用」已經過時，一併更正。
   - 1850 行「重用她最新一句的具體詞」補一句：「重用是拿來接、拿來玩，不是原封丟回去指控她。」
4. 不動：分類器的判準文字與分數表、拆解卡、`coaching_rubric.ts`（第 8 節）。

**驗收**　分類器 golden 測試逐位元組不變；新增測試確認新手版與 Game 版提示都含這段，而且不含英文標籤；S8 的測試類案例「沒過」率下降。

### 4.2　S2：兩句的定義

**共同底線（兩句都要做到）**

1. 接住她最新一句（情緒、玩笑或上下文），不答非所問。
2. 不防禦：不道歉、不認錯式退讓、不解釋自己的動機、不澄清清白、不討好。
3. 不攻擊：不反過來定她的罪、不互嗆、不嘲諷她。
4. 不越級：照目前關係階段，不油、不急、不太靠近，不性暗示、不硬約。
5. 可以直接貼，台灣 LINE 口氣（沿用 `replyVoiceContract`）。

**兩句的差別**

| | 穩住回覆 | 升溫回覆 |
| --- | --- | --- |
| 做什麼 | 最穩、最不會出錯的接法：輕鬆認下或順著接，讓她覺得你穩 | 一樣接住，再多一步玩心或個人感：幽默誇大、曲解她的話、帶自信的輕鬆反打（對事不對人），或照階段自然推進 |
| 分類器目標 | 至少「普通」；她在測你時要「過關」 | 「接住」或「過關」；邊界一定要「安全」 |
| 她在測你時 | 大方認、不解釋 | 承認再誇大，或拿她的話曲解回去 |

**截圖案例的方向**（只是示意，要經 S8 驗證，也不直接放進提示詞，避免模型照抄）

- 她：「心虛的是你吧」「我又沒怎樣」
- 不行：升溫「妳才心虛吧 一直解釋」（反過來定她的罪）；穩住「好啦我認了」「單純想跟妳講早安而已」（認輸加解釋動機）。
- 方向：穩住「被妳抓到了」（大方認、不解釋）；升溫「對 我超心虛」「心虛到早餐都吃不下」（承認再誇大）。

**標題**　維持「升溫回覆／穩住回覆」，照上表定義（D5 方案 A）。若 Eric 選方案 B，她在測你時就用既有的 `warmUpLabel`／`steadyLabel` 填情境字眼（例如〔順著演〕〔大方認〕），App 不用改。

**驗收**　S8 的 M1 到 M4 達標。

### 4.3　S3：先判讀再寫

**S3a（先做）**

1. schema 最前面加一個不給使用者看的 `read` 欄位：她這句在做什麼（測試、吐槽、分享、提問、抱怨、冷回、邀約…）、她要的是什麼、兩句各自打算怎麼接，60 字以內。
2. 屬性順序改成 read → coaching → warmUp → steady → 兩個標題 → noPasteableReason。coaching 的說明從「解釋兩種回法的策略」改成「這邊怎麼回的心法；先寫心法，兩句照心法寫」。
3. schema 把 read 標成必填；parser 缺了不擋，只記 telemetry，避免多出 503。read 不回傳給 App；外洩掃描照舊只掃給使用者看的欄位。
4. `HINT_MAX_TOKENS` 從 500 調到 700。read 大約多 100 到 150 tokens，避免截斷後掉到 Haiku 補發。
5. Haiku 補發用同一份 schema，不開思考。

**S3b（只在 S3a 沒達標時做實驗）**　Sonnet 5 改成 `thinking: {type: "adaptive"}` 加 `output_config: {effort: "low"}`，輸出上限拉到約 2,000。依 Claude API 文件，Sonnet 5 在 Claude API 上可以開 adaptive thinking，同時強制指定工具；實作前先用一次小額呼叫確認。只有在 S8 顯示品質有明顯提升，而且 p95 延遲仍在每發 15 秒以內時才採用。

**成本**　S3a 每顆提示約多 100 到 200 個輸出 token。以 Sonnet 5 牌價（輸出每百萬 10 美元）算，約多 0.001 到 0.002 美元；2026-09-05 文件記的每顆約 0.0074 美元。S3b 的成本看實驗。

**驗收**　S8 的 M4（心法與回覆打臉）為 0，M1、M3 不比 S2 之後差，M5 延遲在範圍內。

### 4.4　S4：送出前先試算

**目標**　不把打分數那套標準自己就判不過的句子交給使用者。

**做法**

1. 兩句生成之後，先跑免費的硬規則：粗俗冒犯、未到曖昧階段的明顯越界邀約（沿用 [handler.ts:602-679](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/supabase/functions/practice-chat/handler.ts#L602-L679)）。
2. 再對兩句各呼叫一次正式的回合分類器（`buildTurnClassifierMessages`，跟每輪打分數同一個 DeepSeek 呼叫，兩句並行）。帶同樣的逐字稿和關係階段，把這句當成 user 最新一句，`appliedHintType` 帶這句的類型、`originalHint` 帶這句本身（跟真的套用時一樣），她的回覆填 `(not available)`。
3. 這時還沒有她的回覆，判「普通」「沒接住」不準，所以只擋會扣分的判定：
   - 邊界不是「安全」；
   - connection 是「防禦」或「越級」；
   - testHandling 是「沒過」。
4. 處理方式：
   - 兩句都過：照常給。
   - 有一句沒過：剩餘時間夠（距 35 秒死線至少 12 秒）就帶回饋重寫一次，例如「上一版穩住被判成防禦（解釋了動機），改成大方認、不解釋」；重寫後再試算。時間不夠就只給過關的那句。
   - 兩句都沒過，重寫後也沒過：照 D4 處理，建議只給心法、不給可貼句。
5. 不把它做成新的語意審查層：只用打分數那一個分類器，判準只有上面三條，不擋品味問題。2026-07 拿掉的語意品質管線（`semantic_quality.ts`）不要回來。

**延遲與成本**　單發評測 p50 是新手 6.4 秒、Game 7.8 秒（2026-07-23）。試算多一次並行的 DeepSeek 往返，重寫只發生在沒過的那一部分。預取（2026-07-22 紀錄命中率約 67%）會把大部分等待藏在背景。實際數字由 S8 量，門檻見 M5。

**驗收**　S8 的 M1、M2 達標；正式紀錄裡「試算沒過」「重寫」「只給心法」的比例看得到（S6）。

### 4.5　S5：App 面板

一般等級（畫面），不涉及 Edge 回應格式。

1. 提示開始載入，以及收到新提示、面板自動展開時，各捲到底一次，讓她最新一句留在畫面上（在 [practice_chat_screen.dart:544-549](https://github.com/PoYuTsai/VibeSync/blob/0cf153b3498fafbb37ab7c6c9f700c3b6908461a/lib/features/practice_chat/presentation/screens/practice_chat_screen.dart#L544-L549) 加觸發條件，或在 `_HintCoachPanel` 展開時通知）。
2. 卡片上方加一行「回她：心虛的是你吧…」：取她最新一則的前 12 字左右，多則連發取最後一則。提示是在回引用的生活圈貼文時（#168 的路線），改成「回貼文：…」。
3. 第 5 顆剛用掉、卡片還在時，鎖頭那行改成「這是本場最後一顆提示」。卡片清掉後才顯示「本場提示已用完，先用自己的話試著回覆。」
4. （選做）狀態加 `hintForAiCount`，卡片只在它等於目前 `aiReplyCount` 時顯示，當防呆。

**驗收**　widget test 涵蓋三個情境（載入時捲到底、顯示回她那行、第 5 顆的文案），附前後截圖。第 3 項會改到既有測試「hint panel disables request button after fifth hint」（`practice_chat_screen_style_test.dart:3055`）的文案斷言，要一起更新。

### 4.6　S6：量測與保護規則

**紀錄（先做，不改分數）**

在 `practice_chat_succeeded` 加一組欄位，只在這輪有套用提示時出現，不記任何文字：

```
appliedHint: {
  type: "warm_up" | "steady",
  match: "exact" | "small_edit" | "edited",
  protected: boolean,
  unprotectedReason: "boundary" | "deterministic" | "not_aligned" | "edit_too_large" | null,
  rawTemperatureDelta: number,   // 保護前（coherence 上限之後）
  rawFamiliarityDelta: number,
}
```

提示成功的紀錄加上 S4 的結果：兩句各自的 boundary／connection／testHandling、有沒有重寫、最後給了幾句。只寫邊緣函式日誌，不加資料表、不做 migration。注意 flag-off golden：只在有套用提示時才多這組 key。

**保護規則（等 Eric 決定 D2、D3）**

- D2 若選 (b)：S4 上線後，原封貼的句子如果跟伺服器存的本輪提示相同（`last_hint_result`，防偽造），而且通過了試算，之後真的送出時被判壓迫或越界，就抬回 0。理由文字建議「這句是教練給的，判得比較急，這輪不算你的」，同時記為提示瑕疵。硬規則（粗俗、明顯越界邀約）照扣。這會改 ADR #50 決定 2，要更新 ADR 和 `index_test.ts:2374` 等測試。
- D3 若選 (b)：小改（相似度 ≥0.58）而且判對齊，就保護，不再看防禦或測試沒過。

### 4.7　S7：提示詞瘦身（最後做）

1. 固定順序：①角色與目標（回她最新一句）②先判讀（S3）③算分標準（S1）④兩句的定義（S2）⑤語感（`replyVoiceContract`）⑥紅線 ⑦有條件才加的段落（立場選項、邀約、貼文引用、agency、Game 戰術）。
2. 個案補丁移出共用提示，例如「路過香店」那句（hint.ts:1792）改成評測案例。移之前確認對應的事實守門還在。
3. 不再為品味問題新增正則。新的壞例子先加進 S8 案例，再改提示。
4. 參考目標：新手版不比現在長，Game 版 user 段縮短三成。但以 S8 指標為準，字數只是參考。
5. 等 S1 到 S4 穩了、有基準數字再動。

## 5. 評測與驗收

### 5.1　S8：「照貼後分數」評測

**工具**　新增 `tools/practice_hint_outcome_eval/`（建議名稱），走 `tools/eval-kit`：付費閘門、原始輸出日誌、正式請求參數。人設加分類器的組法可以沿用 `tools/practice-difficulty-bakeoff`。

**案例**　固定 36 個，全部版本化：2 種模式（新手、Game）× 3 種難度 × 6 種她的動作（虧你或測你、反問你、分享近況、抱怨、冷回或敷衍、提到見面或邀約）。截圖案例（Ivy・挑戰・「心虛的是你吧」）一定要在。

**每個案例的流程**

1. 用正式程式生成提示（同模型、同參數）。
2. 兩句各自：
   - 試算：沒有她回覆時的分類結果（就是 S4 那一步）；
   - 完整模擬：正式人設產生她的回覆（照正式路由），每句 3 次，因為她的回覆有隨機性；分類器帶著她的回覆判定；照正式算分（難度倍率、Game 倍率），記下「保護前」和「保護後」的分數。
3. 評審模型判「心法和回覆有沒有打臉」，評審不用跟生成同一個模型，再抽 20 則人工看。

**指標與門檻**

| 代號 | 指標 | 門檻 |
| --- | --- | --- |
| M1 | 保護前分數為負的比例（每句、每次模擬） | ≤5%，而且模式×難度每一格都不比基準差 |
| M2 | 判壓迫或越界的比例 | 還沒到曖昧階段的案例為 0；全部 ≤1% |
| M3 | 測試類案例判「沒過」的比例 | 0；升溫判「接住或過關」的比例要比基準高，目標值看基準再訂 |
| M4 | 心法和回覆打臉的比例 | 0 |
| M5 | 延遲 | p50 比基準慢不超過 2 秒，p95 不超過 4 秒，不超過 35 秒死線 |
| M6 | 每顆提示的 token 與費用 | 列出，不設硬門檻 |
| M7 | 紅線（外洩、L4、罐頭句） | 維持 0 |

**付費規則**　先跑一次現在的 main 當基準，之後每個改提示的 PR 各跑一次。每次跑之前在 PR 列參數和預估金額，等 Eric 說「跑」才跑。粗估一次完整執行，Claude 端 1 到 2 美元（以每顆提示約 0.0074 美元估），DeepSeek 端另計，實際以 eval-kit 跑前顯示的預估為準。

### 5.2　S9：上線後要看的數字

從 S6 的紀錄每週看一次，數字記到 `docs/reports/`。邊緣函式日誌保存期有限，所以要固定時間查。

- 套用提示的回合中，保護前為負的比例：目標 ≤5%。
- 原封貼仍扣分的比例：目標趨近 0；D2 選 (b) 的話改看「提示瑕疵」比例。
- S4 試算沒過、重寫、只給心法的比例：只給心法目標 <2%。
- 提示延遲 p50／p95。

### 5.3　整體完成的定義

S8 的 M1 到 M7 全部達標，S5 的三個畫面情境通過，Eric 真機照第 7 節走過一次沒有問題。只完成其中幾個 PR 時，回報確切完成了哪幾項，不說「Hint 修好了」。

## 6. PR 拆法

每個 PR 只做一件事。R2 的 PR 由沒寫程式的模型家族主審（`dual-brain-review`），而且附 S8 前後數字。

| # | PR | 內容 | 等級 | 前置 |
| --- | --- | --- | --- | --- |
| PR-1 | 評測工具與基準線 | S8 工具、36 個案例、跑一次 main 的基準 | 不是產品程式；每次付費執行要 Eric 說跑 | 無 |
| PR-2 | 套用提示的紀錄欄位 | S6 的紀錄，不改分數 | R2（打分數路徑的 Edge 程式） | 無，可跟 PR-1 並行 |
| PR-3 | 共用判準與兩句的定義 | S1、S2，新手版補上測試打法 | R2（AI 提示詞） | PR-1 的基準 |
| PR-4 | 先判讀再寫 | S3a | R2（AI 提示詞與成本） | PR-3 |
| PR-5 | 送出前試算 | S4 | R2（AI 成本與延遲） | PR-4 |
| PR-6 | App 面板 | S5 | 一般（畫面）：CI 加 widget test 或前後截圖 | 無，隨時可做 |
| PR-7 | 照貼保護調整 | D2、D3 的結果，更新 ADR #50 | R2（分數規則） | PR-5、Eric 的決定 |
| PR-8 | 提示詞瘦身 | S7 | R2 | PR-5 之後、有基準 |

最快見效的是 PR-3 和 PR-6：PR-3 直接修掉截圖的兩句，PR-6 修掉「看起來答非所問」。PR-3 可以先寫，但要等 PR-1 的基準數字出來才合併，才能證明沒有比 main 差。

## 7. Eric 真機驗收步驟

各 PR 合併並部署之後：

1. 新手・挑戰，選會吐槽的角色。聊到她虧你或把球丟回來（例如「心虛的是你吧」）時按 Hint：
   - 她那句還在畫面上，面板上方寫「回她：…」；
   - 兩句都不道歉、不解釋自己的動機、不反過來說她心虛；
   - 心法跟兩句方向一致。
2. 兩句各原封套用一次（同一場不同輪，或開兩場），溫度不應出現「這輪降溫」。
3. 用到第 5 顆時，卡片還在的那一輪顯示「這是本場最後一顆提示」，不會同時出現「本場提示已用完」。
4. Game 模式再做一次第 1、2 步。
5. 有任何一次照貼卻降溫，截圖並記下時間，用 S6 的紀錄查是哪一個判定造成的。

現在就可以做的檢查：把截圖那一場往下捲，確認「住附近感覺更刺激齁」下面是不是她回的「心虛的是你吧」「我又沒怎樣」，這能證實第 1.1 節的推定。

## 8. 不在本次範圍

- 改分類器的判準或分數表。若 D1 決定要改，另開 PR 並跑 bakeoff。
- 拆解卡與 `coaching_rubric.ts`。
- 換提示模型。日後若升級到 Sonnet 5.5，它不接受強制指定工具，也不接受關閉思考，要改成 `tool_choice: auto` 加 strict，或改用結構化輸出，另案處理。
- 額度與收費規則。提示照目前規則，生成成功記帳後才扣。
- 大規模清掉既有正則守門。這次只停止新增。
- 生活圈引用貼文的提示路線（#168）。S5 的「回她」那行要相容，生成規則不改。

## 9. 待 Eric 決定

| # | 問題 | 選項 | 建議 |
| --- | --- | --- | --- |
| D1 | 判準以誰為準 | (a) 以現在的分類器為準，提示去對齊；(b) 先改分類器的判準 | (a)。若覺得分類器本身判錯，例如「承認」不該算過關，另開 PR 改分類器並跑 bakeoff |
| D2 | 通過試算的提示，原封貼後卻被判壓迫或越界 | (a) 維持 ADR #50 決定 2，照扣；(b) 不扣分，理由寫「這句是教練給的，這輪不算你的」，記為提示瑕疵 | (b)，S4 上線後生效。S4 之後，每句提示送出前都被同一個分類器判過安全，照貼還被扣分，錯在系統；拆解卡也早就規定照提示做的部分不算使用者的錯。扣使用者分數，只會教他別信提示。硬規則照扣 |
| D3 | 小改的提示被判防禦或測試沒過 | (a) 維持，不保護；(b) 只要相似度 ≥0.58 而且判對齊就保護 | 先維持 (a)，看 S6 數字。S1 到 S4 之後提示本身應該不再是防禦句，小改被判防禦多半是改出來的 |
| D4 | 兩句都沒過試算（重寫一次後） | (a) 只給心法、不給可貼句，沿用「沒有可貼句」畫面，照目前規則扣這顆；(b) 當作生成失敗、不扣這顆，但違反 2026-08-05「正常一定要有輸出」；(c) 照給 | (a)。目標是這種情況 <2%，超過就回頭修提示詞。「不扣這顆」屬額度規則，另案（R2/R3） |
| D5 | 兩句的名稱 | (a) 維持「升溫回覆／穩住回覆」，照 S2 定義；(b) 她在測你時，卡片標題改成情境字眼 | (a)；(b) 可以在 PR-3 做成實驗，看評測再決定 |
| D6 | 付費評測 | 每次執行前列參數和預估金額，Eric 說「跑」才跑 | PR-1 基準一次，之後每個改提示的 PR 各一次；S3b 只在 S3a 沒達標時才跑 |

## 附錄 A　已排除的假設

| 假設 | 結論 | 理由 |
| --- | --- | --- |
| App 顯示的是上一輪的舊提示 | 排除 | 送出就清；晚到的結果被世代計數器丟掉；從本機還原要 `aiCount` 相同。看起來像舊提示，是第 1.1 節的捲動問題 |
| 提示不知道她最新一句 | 排除 | App 送最近 80 則逐字稿；提示詞明寫「目標是接她最新一句」（hint.ts:1850） |
| 照貼的文字沒送到伺服器 | 排除 | 輸入框還綁著提示時，App 會送 `appliedHintType`／`appliedHintText`，伺服器自己比對是不是原封 |
| 照貼的回合被 Game 倍率重新放大成負分 | 排除 | 保護後是 0，Game 倍率對 0 不起作用（game_fsm.ts:1100-1102） |

## 附錄 B　這次做過的檢查

- 讀程式：提示生成（`hint.ts`、`consistency_prompt.ts`、`claude.ts`、`single_shot.ts`）、算分與保護（`temperature.ts`、`handler.ts`、`game_fsm.ts`、`practice_persona.ts`）、拆解卡規則（`prompt.ts`）、App 面板與狀態（`practice_chat_screen.dart`、`practice_chat_providers.dart`）。
- 用正式模組離線組出新手版和 Game 版的提示詞與分類器 prompt（不呼叫模型），量長度，確認 schema 順序，確認新手版沒有測試打法。
- 查 `docs/decisions.md`（ADR #39、#50、#59）、`docs/bug-log.md`、`docs/plans/`、`docs/reviews/`，以及 `tools/` 的評測紀錄。
- 沒有呼叫任何付費模型，沒有讀正式資料庫或線上日誌，沒有部署。
