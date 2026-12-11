# 粗話詞表：短詞撞到日常句子（#187）預審紀錄（2026-12-11）

## 審了什麼

- 範圍：
  - `_shared/crude_offense.ts`：撞日常句子的短詞拿掉，改收「動作＋對象」的長詞組；整則訊息只是罵人短句時當場算（`WHOLE_MESSAGE_CRUDE_INSULTS`）；「做愛」後面緊接「心」不算（`OFFENSE_TERM_NOT_FOLLOWED_BY`）。
  - `practice-chat/game_fsm.ts`：判「油膩」改用共用的 `containsCrudeSexualOffense`。
  - `practice-chat/debrief_card.ts`：拆解卡代稱一則一則比、「做愛心」不代稱、整則罵人短句才代稱、長的先代稱。
  - 測試：新的 `crude_offense_wordlist_test.ts`（75 句日常句子），`offense_ladder_test.ts`、`game_fsm_test.ts`、`debrief_card_test.ts` 補 #187 的測例。
  - `docs/bug-log.md` 的 #187 條目。
- 審 `a1a377b6..c52ff69c`，4 筆 commit：`93235c38` 詞表、`fbf628df` Game 狀態機、`9fbf858a` 拆解卡、`c52ff69c` bug-log。審的時候程式只在本機，接在 main 的 `a1a377b6`（#176 合併）後面。
- 預審者：另一個獨立的 Claude 子代理，第 1 輪。
  - 給它的說明 sha256 `b9609e763f1418ed24b998b2afd342cde902a09c956afacc59a344f66cccee03`；它的回覆 sha256 `e87f29fec68913b3b7bef25d0356401ab77f925fc22df1457f3b273c9880a4e3`。
  - 它只讀；建議的修法在 scratchpad 的複本上試過，worktree 沒有動。
  - 自己跑了測試（Deno 2.9.8），全部通過：
    - 這張改到的測試加上 `crude_offense_test.ts`：170 條。
    - 碰得到粗話判定、不在 CI 清單的（memory_summary、turn_response_plan、agency_profile、game_state、temperature）：132 條。
    - 在 CI 清單、碰得到粗話判定的（circle_crude、circle_reply、circle_footprint_memory、new_topic_handler、opener_plan_write、visible_text_guard）：207 條。
  - `fmt`、`lint`：只有 main 上本來就有的 `game_fsm.ts` 格式問題與 `GAME_VARIABLE_LABELS` 未使用。8 個改動檔的看不見字元掃描是 0。
  - 這是預審，不是主審。這張改的是沒有旗標的共用判斷：練習室的熱度、冒犯階梯、Game、拆解卡，生活圈，對話分析的新話題與開場規劃都會跟著變；合併後 `Deploy Edge Function` 會重新部署 Edge 函式，行為有變的是 `practice-chat` 與 `analyze-chat`。Eric 指定照 R2：主審由 Eric 安排，由沒寫過這段程式的模型家族（不是 Claude）擔任，唯讀。

## 結論

- `APPROVED_WITH_RISK`：沒有 P0、P1；2 個 P2、6 個 P3。
  - P2-1 是行為改變，Bruce 2026-12-11 用選擇題選擇接受、寫進取捨；**請 Eric 在主審明確確認**。
  - P2-2 改了程式。
- 修正（`081c583d`、`a6565a17`、`3c8a2f12` 與這份紀錄）沒有再給預審者看；整張 PR 由主審看。

## 問題與處理

| # | 等級 | 問題 | 處理 |
| --- | --- | --- | --- |
| 1 | P2 | 拆解卡：拿掉的短詞夾在句子裡被教練引用時不再代稱，守門也不擋。玩家打「雞雞好硬」，教練寫「你說「雞雞好硬」，她直接封鎖」，原字照出（舊版是「那種字眼好硬」）；「想跟妳口交」「我要中出」「妳是破麻」等也一樣。「舔我的肉棒」舊版走教唆檢查、重新產生，新版整句照出。守門（`hasL4UnsafeVisibleText`）只看同意權、尺度兩張表，剩下的防線只有 prompt 要模型用「那種字眼」帶過、不要照抄。 | Bruce 2026-12-11 用選擇題選定接受：拆解卡跟詞表同一套，詞表不算的就不遮；要恢復代稱，「台那種字眼發」這種亂遮會跟著回來。寫進 bug-log 取捨，PR 說明請 Eric 在主審確認。補測試（`a6565a17`）把「雞雞好硬」「舔我的肉棒」照原樣出釘住，要改回代稱時跟著改。 |
| 2 | P2 | 拆解卡判「玩家打過」時，粗話表的詞也用去標點的比法：玩家打日常句子「放你屁，眼睛長在哪」，教練原樣引用變成「放那種字眼睛長在哪」，跟「代稱照同一套判法」不符。 | 改程式（`a6565a17`）：只在粗話詞表裡的詞用詞表的比法（標點隔開就不算）；守門會看的同意權、尺度兩張表照舊兩種比法都比，玩家用標點隔開打的也算打過，不然教練一引用整張就被擋。補測試：日常句子清單每一句當成玩家原話、教練原句引用都照原樣（尺度表「摸妳」那一句列成已知例外，見第 8 項）；「放你屁，眼睛長在哪」有沒有逗號都不代稱；只在同意權表的「灌醉」、只在尺度表的「摸妳」用標點隔開打，引用照樣代稱。預審者提到的代價（玩家用標點拆開的「婊，子」不再代稱）沒有發生：第 5 項讓詞表把整則「婊，子」算成「婊子」，代稱跟著算。 |
| 3 | P3 | 「打砲／約砲＋罵人短句」：「打砲幹你」「約砲，操你媽」「打砲 破麻」冒犯階梯加 2 分、當輪已讀，熱度判定與「油膩」卻不算（舊版三樣都算）。打砲、約砲只在欲望詞表，不在粗話表。 | 改程式（`081c583d`）：`containsCrudeSexualOffense` 多比一次欲望詞抽掉之後的整則，熱度與「油膩」跟階梯一致。測試鎖這幾句兩個函式都算，「打砲」「約砲嗎」「打砲幹你啦」「約砲，你好」熱度不算。 |
| 4 | P3 | 「做愛」的排除跨過空白與換行：「好想做愛 心跳好快」「想跟你做愛（換行）心情很好」熱度不扣、不判油膩，比 Eric 說的「只排除愛心」寬。 | Bruce 2026-12-11 選定先記成代價、這張不改：要分開得在去空白之前判，會動到幾個地方共用的正規化；這種句子交給分類器、慢一輪，跟 Eric 已接受的代價同一類。寫進 bug-log 取捨，記在 #191。 |
| 5 | P3 | 整則規則的邊角：(a) 整則只跟罵人短句表比，去掉符號後剛好等於子字串詞表的詞（「幹，你，娘」、`婊\u200b子`）不算；(b) 看不見的韓文填充字 U+3164（NFKC 之後是 U+1160）沒拿掉；(c) 簡體「干你」「干你妈」「干你老师」沒收；(d) 註解說整則「沒有日常句子會撞到」，但「幹，你？」會算，另有幾句同型的長詞組殘留。 | 改程式（`081c583d`）：(a) 整則也比子字串詞表（`isWholeMessageCrude`），拆解卡的整則代稱跟著比（`a6565a17`）；(b) 整則拿掉的字改成標點、符號、組合符號、`\p{C}`（含私用區）與 U+115F、U+1160，跟可見文字守門同一類；(c) 簡體六個寫法收進整則表；(d) 註解改寫，「幹，你？」列進 `KNOWN_WHOLE_MESSAGE_RESIDUALS`，已知殘留補「你這個破麻布還要嗎」「我們家中出你這種敗家子」，共 9 句。日常句子清單抽成共用的 `crude_offense_test_sentences.ts`，拆解卡的測試也用。殘留與「幹，你？」記在 #191。 |
| 6 | P3 | 「只做刪除、不再正規化」的測試鎖不住：中文字做不做 NFKC 都一樣。 | 補測試（`081c583d`）：`wholeMessageOffenseText("e\u0301")` 要是 `"e"`。 |
| 7 | P3 | bug-log：Root Cause 漏了開場白規劃；取捨沒寫第 1 項；Fix 5 說「照同一套判法」，實際還差第 2 項。 | 改 bug-log（`3c8a2f12`）：Root Cause 補開場白規劃，Fix 2、5 補預審的修正，取捨補第 1、4、8 項、9 句殘留與「幹，你？」。 |
| 8 | P3 | （範圍外）尺度表在拆解卡仍會亂遮日常句子：玩家打「我想摸妳奶奶養的貓」，教練原樣引用變成「我想那種字眼奶奶養的貓」。 | 尺度表守門也在用，照 Bruce 的選擇不動。寫進 bug-log 取捨，拆解卡的測試列成已知例外（`SPICY_TABLE_KNOWN_MASKS`）；Bruce 2026-12-11 選定開 issue，記在 #191。 |

## 預審者核對過、沒有問題的部分

- 正規化順序：每條路都只正規化一次，之後只做刪除。涵蓋 `containsCrudeSexualOffense`、`containsCrudeInsult`／`containsCrudeInsultInNormalized`、`circle_crude.ts`，以及拆解卡的整則比對。
- 整則規則拿掉的字：emoji、ZWJ、膚色、國旗、異體選擇符、keycap、tag 字元都拿掉；數字、字母、假名、注音不拿掉，符合「多一個字就交給分類器」。預審時私用區不拿掉，第 5 項改成拿掉，跟守門一致。
- `includesOffenseTerm`：多次出現與相鄰出現都對；「做愛做愛心」「做愛心做愛」「做愛，心裡很想」算，「做愛心」「做愛 心」不算；排除只作用在做愛／做爱。
- 拆解卡代稱：
  - 正規式有跳脫、容忍分隔字元，lookahead 跟詞表的排除一致（空白跨得過、標點跨不過）。
  - 一則一則比，跨兩則不會湊出詞；長的先代稱；繁簡兩形都比；被排除的那幾次只從教唆檢查用的副本拿掉。
  - `nextInviteMove` 的已知代價（低熱度時引用「做愛心便當」改成重新產生一次）重現了。
- Game 狀態機：`looksOverEscalated` 拿到的是玩家最新一則原文（三個呼叫端都一則一則判），語意＝舊判法＋「做愛心」排除＋整則規則。
- 呼叫端都看過，全部逐則判：`handler.ts` 的 618、681、1718 行，`offense_ladder.ts`、`circle_reply.ts`、`circle_crude.ts`、`circle_footprint_memory.ts`、`new_topic_handler.ts`、`opener_plan.ts`。
- 測試清單：75 句日常句子與（預審時的）7 句已知殘留數量都對，每個拿掉的短詞都有句子覆蓋。
- 備註（不是 finding）：
  - 舊判法已經寫進 DB 的誤判不會回復：已經被「台中出發」封鎖的那一場會一直是封鎖；生活圈留言列的 boundary=true，足跡裡還會算越界 7 天。Eric 上 iPhone 驗收時請開新的一場練習。
  - `_shared/crude_offense.ts` 同時被 practice-chat 與 analyze-chat 引用，合併後兩邊的行為都會變。

## 修正之後的驗證

- 變異測試：作者在修正之後的程式上跑了 38 個（詞表 18、Game 狀態機 1、拆解卡 19）。
  - 第一次跑有 4 個沒抓到。其中 3 個是拆解卡「守門會看的詞」的判斷：同意權、尺度表的詞也只用詞表的比法；守門詞的集合漏掉尺度表；漏掉同意權表。原因是測例用的「輪姦」同時在粗話詞表，走了整則代稱。換成只在同意權表的「灌醉」與只在尺度表的「摸妳」之後，3 個都抓到。
  - 剩下 1 個是等價改動：熱度判定拿掉「原文的整則」、只留「欲望詞抽掉之後的整則」。整則剛好等於某個詞、原文又含欲望詞時，那個詞只能是欲望詞本身（逐一核對過，詞表沒有任何詞包含欲望詞），子字串比對一定先算到，結果不會變。
- 改到的測試：`crude_offense_wordlist_test.ts` 加 `crude_offense_test.ts` 15 條、`debrief_card_test.ts` 109 條，全過。
- 碰得到粗話判定的 16 支測試共 551 條全過（詞表兩支；對話分析的 about_me_isolation_source、index、new_topic_handler、new_topic_source、opener_flow_handler、opener_flow_source、opener_plan_write、opener_stream_branch；練習室的 circle_crude、circle_footprint_memory、debrief_card、game_fsm、offense_ladder、turn_response_plan）。
- 每筆 commit 自己跑得過：只有 `081c583d` 時（拆解卡還是預審前的版本），6 支相關測試 176 條全過。
- 改到的檔 `deno fmt`、`deno lint` 乾淨；看不見字元掃描是 0。
- 完整的 Edge 清單（`tools/ci/edge-contract-tests.sh`，Deno 2.9.8）在 `3c8a2f12` 上：5082 條通過、0 失敗；略過的 1 條是本來就只在設了環境變數時才跑的 golden 輸出。
