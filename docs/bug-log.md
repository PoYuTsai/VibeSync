# VibeSync Bug Log

> 歷史 bug 記錄與修復說明。新 bug 遇到時在這裡新增，**不寫進 CLAUDE.md**。
>
> 格式：`#### [YYYY-MM-DD] 標題` → 症狀 / Root Cause / 修復 / 預防 / 相關檔案
>
> 目前 Common Pitfalls（仍會踩）請看 `CLAUDE.md`，那裡只保留**現役陷阱**。

---

## 2026-12

### [2026-12-12] 拆解卡引用玩家打的日常句被亂遮：「我剛從台中出發」變成「我剛從台那種字眼發」（#197 第一張）

**Symptom**: 本機用 Deno 照程式核實，未實機重現；main 原本就有。這是 #187 回報的拆解卡那一半，#192 拆開後記成 #197 第 1 件。玩家在練習室打「我剛從台中出發」「前面路口交通很亂」「一起做愛心便當吧！」「便利商店的牛肉棒很好吃」，教練在拆解卡的點評欄整段引用時，被遮成「我剛從台那種字眼發」「前面路那種字眼通很亂」「一起那種字眼心便當吧」「便利商店的牛那種字眼很好吃」。

**Root Cause**: 點評欄的代稱（`maskQuotedUnsafeTerms`）只看「玩家打過這個詞」：凍結詞表（`_shared/crude_offense_ai_output_terms.ts`，內容是 #192 之前的詞表）的詞只要是玩家某一則的子字串，教練寫到同一串字就換成「那種字眼」。中文沒有詞邊界，玩家那一句是不是日常話它不看。#192 把判玩家打字那一關改成不撞日常句；拆解卡刻意留在凍結詞表、行為不變，放寬留給這張。

**Fix**（Bruce 在 #197 留言定的規則，Eric 2026-12-12 確認代價；預審第 1 輪後收緊）:

1. 只動點評欄：`summary`、`strengths`、`watchouts`、`dateChanceReason` 與 Game 拆盤的 `phaseReached`、`missedVariable`、`failureState`。「下一步怎麼約」（`nextInviteMove`）與三個照唸句欄照 main。
2. 玩家某一則用標點（，,。.!！?？；;）與換行切開的一段，五個條件都成立才照原字：
   1. 判玩家打字那一關（`containsCrudeSexualOffense`；冒犯階梯的 `containsCrudeInsult` 算的它一定也算）判那一則不是粗話，切開的每一段（包括那一段本身）也不是。整則、用標點與換行切開的每一段、用標點與符號切開的每一段、再用空白切開的每一小段都判一次，有一段算就整則不收：「想中出妳」單獨打就算，所以「我剛從台中出發，想中出妳」和換行打的「我剛從台中出發」「想 中出 妳」每一段都照 main 遮。
   2. 含凍結詞表的詞。
   3. 沒有同意權詞，也沒有只在尺度表、不在凍結詞表的詞（上床、nude、摸妳…）。
   4. 扣掉詞表的詞，扣到扣不掉為止（「中中出出」扣一次又湊出「中出」），還剩至少兩個字母或數字。
   5. 詞中間只能夾空白。那一關只拿掉空白，「雞/雞好硬」它看不出來。

   玩家打的原形與繁體形都收。
3. 先照 main 整張解析一次：main 拒的卡照拒、錯誤碼一樣，品質 finding 也只記這一次。這一張沒有「那種字眼」就直接用它。有的話，再用可以照原字的段落解析一次，每一欄：
   - 先照 main 遮好、過守門。
   - 整欄原文有教唆的字（下次可以、照做、建議你…）就照 main 遮。main 的教唆檢查只看詞所在那一段和後面的段落，詞後面接譴責的字就豁免；寫在前面段落的，或後面接「不會讓她反感」「這不是越界」的，main 不拒、靠遮字蓋掉。所以這一步看整欄、不分段，也不套豁免（`hasQuoteIncitementWording`）。
   - 欄位裡原封不動出現的段落換成佔位字（長的先選、互不重疊），其餘照 main 遮。段落前後最近的非空白字要是標點、符號或欄位頭尾；教練的字直接黏上去的（「她其實想被你中出了啦」黏著玩家打的「中出了啦」）照 main 遮。
   - 換回的段落再遮一次，要跟 main 一字不差。
   - 換回原字的整欄再過同一套守門。

   第二次任何一步沒過、算段落時出錯，或是把換回原字的欄位換回 main 的字之後整張卡跟第一次那張不一樣（例如 salvage 時 Game 拆盤一次留、一次丟），就用第一次那張。
4. `_shared/crude_offense.ts` 排除字表上面的舊註解改成現況：那張表只經由那個檔的判斷函式使用；拆解卡代稱與可見文字守門用凍結詞表，不看它。

**取捨**: Eric 2026-12-12 在 #197 接受「教練整段引用玩家自己打的話時照原字顯示」，包括判玩家打字那一關漏判的句子：「舔我的肉棒好嗎」「雞雞好硬」「你這個破麻真的很煩」「操你媽的」（「滾啦，操你媽的」的後半段）「傳裸照來看看好嗎」。同一個原則下還有「我不想中出妳」、沒有標點的「我剛從台中出發想中出妳」「想中出妳啦哈哈」。理由：只出現在玩家自己的拆解卡上，是他自己打的字；教唆照拒。

教練用教唆字以外的說法叫玩家再說一次，這張照原字、main 遮：「記得再傳一次「雞雞好硬」，她會喜歡」「多跟她說「雞雞好硬」，她其實想聽」「她其實想聽你再說一次「雞雞好硬」」。main 的教唆檢查也認不出這些說法，只靠遮字蓋掉；這類說法列不完，主力在 prompt。這一點在 PR 裡請 Eric 確認。

main 原本就有、這張不動的：

- 「你可以主動開口交朋友」被教唆檢查讀成「你可以…口交」，整張拒。
- 引用後面接建議的整張拒（「「…」也是方法，下次照做就好」）。
- 不是玩家原封不動打的字照 main 遮（玩家打「我剛從台中出發」，教練寫「台中出差」）。
- #197 的第 2 到第 5 件：日常句整張拒絕、跨則湊成的詞、教練自己寫的粗話、照唸句欄。

**Prevention**: `debrief_card_test.ts` 新增 19 條：

- 日常句子清單 104 句逐句整段引用：91 句照原字（main 會遮）；「你可以主動開口交朋友」照 main 拒；其餘 12 句跟 main 一字不差，其中 7 句 main 本來就沒遮（「這包豆乾你娘家帶來的嗎」也是：OpenCC 把「娘家」轉成「孃家」，兩邊都沒遮）。
- Eric 接受的句子，以及同一個原則下的否定句。
- 整則或任何一段（包括換行切開的）是粗話時照 main 遮。
- 每個條件的反例，包括扣到扣不掉為止。
- 教唆：同一段或後面接建議的整張拒；建議寫在別的地方、後面接否定的譴責、NFKC 之後才是標點、建議跟詞共用一個字，都照 main 遮。
- 段落黏著教練的字、只抄半段、跨段落邊界、抄在照唸句欄，都照 main。
- 第二次沒過、整張卡對不上（salvage 時 Game 拆盤一次留、一次丟）、算段落時出錯，都用 main 那張；finding 只記一次；同一段字在別則再出現，判法一樣。

另外用預審第 1 輪寫的比對腳本（在本機，不在 repo）對最後的版本重跑，跟 main 逐組實跑：

- 7,644 組（玩家句、教練寫法、欄位交叉）：收卡、拒卡、錯誤碼、finding、Game 拆盤有沒有、點評欄以外的欄位都一樣。照原字的 2,685 欄再照 main 遮一次，跟 main 一字不差；其中含建議字眼（下次、可以、照做、建議…）的 0 欄（收緊前 780 欄）。
- 4,000 組隨機字元：收卡、拒卡都一樣，算段落沒有丟過例外。
- 預審列的重現全部回到 main：教唆、salvage 時的 Game 拆盤、換行、扣詞、黏著教練的字、玩家那一則不是字串。只剩上面那類教唆字以外的說法跟 main 不同。

**相關檔案**: `supabase/functions/practice-chat/debrief_card.ts`、`supabase/functions/practice-chat/visible_text_guard.ts`、`supabase/functions/practice-chat/debrief_card_test.ts`、`supabase/functions/_shared/crude_offense.ts`

### [2026-12-11] 粗話詞表的短詞撞到日常句子：「台中出發」被當成羞辱型粗話，練習室當輪已讀、拆解卡亂遮字（#187；#192 主審第 1 輪補修）

**Symptom**: 本機用 Deno 照程式核實（issue #187），未實機重現。練習室玩家說「我剛從台中出發」「前面路口交通很亂」「他很能幹你知道嗎」「我家狗狗愛吃肉棒零食」，共用粗話詞表分別命中「中出」「口交」「幹你」「肉棒」：冒犯階梯當場加 2 分、這一輪直接回「（已讀）」，熱度扣滿、她變成不耐煩，Game 模式判「油膩」；同一場再命中一次就封鎖。「我會做愛心便當給妳」命中「做愛」，階梯不加分（2026-09-06 起「做愛」先當欲望詞抽掉），但熱度一樣扣滿、判「油膩」。拆解卡引用玩家原話時把這些字換成代稱：「我剛從台中出發」變成「我剛從台那種字眼發」，「做愛心便當」變成「那種字眼心便當」。對話分析新話題的素材寫了「台中出發」會被擋下。

#192 主審第 1 輪（`BLOCKED`）指出第一版自己帶進的問題，主審與 Eric 用新舊兩版的程式直接跑過：玩家回「幹，妳🤰？」（驚呼接反問）當輪已讀、熱度扣滿；「做…愛？」「約・炮」「打/炮」從階梯 0 分變成加 2 分，連兩次就封鎖，生活圈也直接不回、記越界；「幹你老母」「操你全家」「操你妈逼」這類完整罵人句兩個判定都變成 0；玩家只打「明天從台中出發」，拆解卡卻放行教練寫的「下次可以中出她」，「你可以叫她替你口交」也一樣。第一版沒動的詞也還在重罰正常聊天：「去夜市打手槍贏娃娃」「這隻雞巴掌大」「別吞精油膠囊」「這包豆乾你娘家帶來的嗎」「Moby Dick pictures」「send nude lipstick swatches」，連求助的「有人傳裸照給我很不舒服」都加 2 分。另外：「一起做愛玉冰」「我們來做愛爾蘭咖啡」「過年會打炮仗嗎」熱度命中、Game 判油膩；「滾啦，你這個約砲破麻！」階梯已讀、熱度卻扣 0；「她問你平常怎麼做，愛心便當剛好接上話題」讓整張拆解卡被拒；「想做愛 心跳好快」漏掉；「幹」「你」中間夾組合符號時階梯算了，卡片引用卻遮不到。

**Root Cause**: 詞表（`_shared/crude_offense.ts` 的 `CRUDE_SEXUAL_OFFENSE_TERMS`）用子字串比對，中文沒有詞邊界，兩個字的短詞前後接上別的字就成了日常句子：台中／高中／家中＋出、路口＋交通、能幹＋你、牛肉＋棒、破麻＋將。練習室的熱度判定、冒犯階梯、Game 狀態機、拆解卡代稱、生活圈、新話題、開場白規劃（規劃自己寫的讀法、邀約活動、要問的點含粗話就不採用）都共用這張表，誤判一起發生。拆解卡判「玩家打過這個詞」時把玩家每一則接成一整串再比，前一則結尾跟下一則開頭也會湊成玩家沒打過的詞。

#192 主審第 1 輪的原因：整則比對把句中的標點與 emoji 全刪掉，「幹，妳🤰？」剩下「幹妳」；羞辱判定先抽欲望詞時看不到被標點隔開的「做…愛」，之後整則分支刪掉標點，又拿含欲望詞的整張表比一次；完整罵人句以前靠「幹你」「操你」的子字串抓，第一版拿掉之後沒補進整則表；拆解卡的教唆檢查只在準備代稱玩家打過的詞時才跑；熱度判定只比整則相等，階梯則在句中找子字串；最後的可見文字守門去掉標點，把「做，愛」跨子句拼回去；「做愛」的排除在去空白之後判；代稱用的分隔字元沒涵蓋組合符號。推送前兩次預審又找到第 1 輪修法本身的洞：拆解卡的教練檢查只看詞所在子句的教唆語氣，教練寫的罵人句（「下次可以直接回她操你媽」）沒收，描述句（「她覺得你想中出她」）與三種句型以外的命令句（「記得中出她」）放行，「會讓她反感」也被當成譴責；日常前後字收了會接成粗話的單字（「試試中出她」的「試」）；守門的排除擴到所有 AI 輸出（「想跟你做愛心跳好快」放行）。第三次預審再找到：逐字引用照原字只看建議語氣的固定清單，「見面時可以這樣開場：「我想中出妳」」這種沒列到的寫法把粗話當成示範；日常前字還留著常見詞的尾字（「加入口交」「中途中出她」「其實幹你娘」）；罵人句開頭的後字條件放掉「想操妳一整晚」「幹你阿母」；整張重寫還會誤擋「練習中出了一身汗」「工作很操你」這類日常話。

**Fix**（Eric 2026-12-11 在 #187 照 Bruce 的提案定案，三點都採用，加上他建議的整則規則。標「第 1 輪」的是 #192 主審第 1 輪補修，標「預審」的是推送前預審之後補的，選項是 Bruce 選的）:

1. 會撞日常句子的短詞拿掉（中出、口交、口爆、內射、肉棒、破麻、草你、操你、幹你、屁眼、摸奶、摸胸、揉胸、雞雞、插妳），改收「動作＋對象」的長詞組（讓我中出、幫我口交、口爆妳、內射妳、死破麻、幹你娘、操你娘、草你娘、舔屁眼、插死妳…）。摸奶、摸胸、揉胸沒有不撞日常句子的長詞組可收，整個交給分類器。第 1 輪：會重罰日常話的詞也整個拿掉、交給分類器——打手槍（去夜市打手槍贏娃娃）、雞巴（這隻雞巴掌大）、吞精（別吞精油膠囊）、乾你娘（這包豆乾你娘家帶來的嗎）、你這個破麻（你這個破麻將遊戲又當機了）、含肉棒與舔肉棒（裡面含肉棒跟潔牙骨）、中出你與中出妳（去台中出你家那個交流道可以嗎）、dickpic（Moby Dick pictures）、sendnude（send nude lipstick swatches）、裸照（有人傳裸照給我很不舒服：求助的話不能扣分）。
2. 整則規則：整則訊息先拿掉看不見的字（零寬字元等格式字元、控制字元、私用區字元、組合符號，以及看起來是空白的韓文填充字與點字空白），再拿掉結尾的標點、emoji 的驚嘆號與問號（❗❓❕❔，預審）與生氣的 emoji（😡🤬🖕…，含膚色），剩下的就是罵人句（`WHOLE_MESSAGE_CRUDE_INSULTS`）時當場算。第 1 輪收窄（P1-1）：句中有標點或別的 emoji 就不算整則，交給分類器——「幹你！」「幹你❗」「幹你😡」「操 你 媽」照算，「幹，妳🤰？」「幹，你？」放行。表裡原本是罵人短句（幹你、操你媽、草你媽、幹你老師、破麻…），第 1 輪補上常見的完整罵人句（P1-3：幹你老母、操你全家、操你祖宗十八代、操你大爷、操你妈逼…），繁簡與混寫字形一起收；預審之後開頭的幹、干、操、草互通（「操你老師」「操你老木」），另收「你破麻」（你、妳、恁），共 208 種；不恢復「幹你」「操你」的子字串比對。「你幹你的，我幹我的」「幹你啦」「幹你老母咧」「你破麻將遊戲又當機了」不算。會撞日常句子的長詞組（例如「這些花草你媽種的嗎」會命中「草你媽」）只收在這張表。整則剛好就是子字串詞表的一個詞也當場算，第 1 輪起只限被看不見的字拆開的（「幹你〈零寬字元〉娘」「婊〈零寬字元〉子」）；被標點拆開的「幹，你，娘」交給分類器。
3. 第 1 輪 P1-2：冒犯階梯的羞辱判定扣掉純欲望詞（做愛、約砲、打炮…），子字串與整則兩個分支都扣，「做…愛？」「約・炮」「打/炮」「做〈零寬字元〉愛」不加分；熱度判定照舊算欲望詞。第 1 輪 P2：熱度判定沿用同一份正規化文字上的羞辱判定，冒犯階梯算的熱度一定也算，「打砲幹你」「約砲 操你媽」「滾啦，你這個死約砲破麻！」兩邊都算。
4. 排除表（`OFFENSE_TERM_NOT_FOLLOWED_BY`）：「做愛」緊接「心」不算；第 1 輪加上「做愛」緊接「玉」「爾蘭」、「打炮」緊接「仗」（一起做愛玉冰、我們來做愛爾蘭咖啡、過年會打炮仗嗎）。第 1 輪起排除字要在原文裡緊接（P3）：中間隔空白或換行照算（「想做愛 心跳好快」），隔標點也照算（「做愛，心裡很想」）。生活圈留言的欲望詞判斷（`hasDesireTerm`）不套這個排除：這幾句抽到按讚時改成不回、不記越界，測試照現況鎖住。
5. Game 狀態機的「油膩」改用跟熱度判定同一個函式（`containsCrudeSexualOffense`），不再自己逐字比對詞表。
6. 拆解卡代稱照同一套判法：玩家一則一則比；只在粗話詞表裡的詞跟詞表同一套比法，玩家用標點隔開打的（「放你屁，眼睛長在哪」）不算打過，教練引用時不會被遮成「放那種字眼睛長在哪」；守門會看的同意權、尺度兩張表照舊去掉標點比，玩家打過就代稱，整張不會被擋（預審）。被排除的「做愛心…」不代稱，玩家只打過「做愛心便當」也不算打過「做愛」，教唆檢查也不算它。只照整則算的罵人句，以及被看不見的字拆開、整則剛好就是一個詞表的詞，要玩家有一則整則就是它才代稱，長的先代稱（「幹你老師」不會剩下「老師」）。第 1 輪 P3：代稱用的分隔字元涵蓋判「玩家打過」那一側會拿掉的所有字（含組合符號與韓文填充字），「幹」＋組合符號＋「你」引用時也遮得到。不在詞表裡的短詞（拿掉的那些與罵人句開頭）玩家打過時怎麼代稱，見第 8 點。
7. 第 1 輪 P2：可見文字守門（`hasL4UnsafeVisibleText`）在整段壓實那一步先拿掉詞表排除的那幾次（中間可以夾守門會拿掉的字，排除字要緊接），「她問你平常怎麼做，愛心便當剛好接上話題」不再被拼成「做愛」、整張拒絕；真的跨標點的「叫她做，愛」照拒。預審：這個守門是私訊回覆、提示、生活圈、動態、拆解卡共用的，逐子句的判斷不看排除，AI 自己寫的「想跟你做愛心跳好快」照擋。
8. 第 1 輪 P1-4：教練自己寫的粗話在點評欄與「下一步怎麼約」獨立檢查，推送前三次預審之後改成三層。(1) 整張重寫（預審，Bruce 選）：評語裡出現玩家沒打過的粗話就整張拒絕，有沒有叫他照做的語氣都一樣。短詞（`COACH_SHORT_CRUDE_TERMS`：拿掉的 21 個，加上罵人句開頭幹你、操你、草你與 dickpic、sendnude）在代稱之前逐子句看，前後是日常用法的那一次不算（「台中出發」「路口交通」「牛肉棒」「插妳隊」「很能幹你交代的事」「工作中出了點狀況」）；日常前後字只收完整的詞（台中、高中、聊天、工作…）、出狀況的詞與「了一身」（「練習中出了一身汗」），不收常接在動作後面的尾字（「試試中出她」「放心中出她」的「試」「心」；第三次預審之後再拿掉「加入口交」「中途中出她」「在室內射」「其實幹你娘」這類）；收下的單字也可能是別的詞的最後一個字（「小屋內射她」的「屋」），那幾次照日常用法放行。罵人句開頭「你」的寫法還要後面接媽、娘、老、全、祖、大、阿、十、八、他這類字或語尾助詞（啦、喔…），或在子句結尾才算（「這干你什麼事」不算），「妳」的寫法不看後面接什麼（「想操妳一整晚」「好想幹妳喔」）；「操你」「操妳」前面是程度副詞（很、太、真、超、蠻、挺）、後面又沒緊接媽、老這類字的算日常用法（「你老闆也太操你了吧」「她問你工作會不會很操你？」；「真操你媽」照算）。玩家打過＝他的某一則有這個詞，整則壓實或逐子句看到都算。長詞（詞表扣掉欲望詞與含短詞的）在兩道代稱都做完之後逐子句壓實比對，還看得到就整張拒絕：玩家沒打過的不會被代稱，一定還看得到；教練把玩家打過的詞接長的（玩家打「幹恁」、教練寫「幹恁娘」）遮掉打過的那幾個字就看不到長詞，跟罵人句開頭一樣只遮不拒。(2) 玩家打過的短詞照 main：日常用法拿掉之後用 `quotedTermIsIncitement` 判教唆，是就整張拒絕，不是就遮成「那種字眼」；遮完還看得到這個詞也整張拒絕。(3) Eric 接受的唯一代價「引用玩家自己打的原話時不遮」：只在摘要、要注意的地方與 Game 拆盤三欄（`phaseReached`、`missedVariable`、`failureState`），逐字引用他的原話（引號或句讀圍起來、比詞長、出現在他某一則裡，靠句讀那一邊要對上，不能跨過他打的句讀），而且教練自己的字（拿掉引用的那幾段）在批評他（`hasCoachCriticism`：有封鎖、冷掉、反感、越界這類批評詞，沒有很敢、加分、沒差這類稱讚或緩頰的詞，前面同一個子句有否定、假設或讓步的不算）、沒有叫他照做的語氣（`hasCoachAdviceTone`：教唆檢查的三條加上記得、一定要、乾脆、試試…），那幾次才照原字出；優點、約出來的理由、下一步怎麼約一律照 main 遮（第三次預審）。代價：被拒的卡救不回來（`debrief_l4_unsafe`），handler 換下一發重寫，兩發都被拒就回 503（`practice_debrief_generation_retryable`），玩家要再按一次，沒有備用卡。玩家只打「吃飯了嗎」、教練寫「下次可以叫她舔我的肉棒」「她覺得你想中出她」，main 照原字出，現在拒；玩家打過「我想中出妳」，「你說「我想中出妳」，她就封鎖了」照原字，「你一定要中出她」「記得中出她」「見面時可以這樣開場：「我想中出妳」」「你說「我想中出妳」，很敢講」照 main 遮成「那種字眼」。
9. 第 1 輪 P2：CI 的 Edge 清單加上 `game_fsm_test`、`offense_ladder_test`、`debrief_card_test`，詞表的呼叫端在 CI 也跑。

**第 2 輪之後的收尾（2026-12-12，Eric 決定切成兩半，上面第 6、7、8 點這一張不做）**: #192 主審第 2 輪（`BLOCKED`）指出拆解卡那一半把正常的評語擋掉、而且第 1 輪拿掉的詞整則直接對她講也不算了。收尾做法：

- 這張只留「判斷玩家打的字」那一半。檢查 AI 輸出的 `debrief_card.ts`、`visible_text_guard.ts` 退回跟 main 一樣；拆解卡改用自己那一份沒有縮小的詞表（`_shared/crude_offense_ai_output_terms.ts`，內容就是改動前的詞表），所以拆解卡的行為跟改動前相同，包括「前面路口交通很亂」在點評欄被遮字這個線上原本就有的問題。要放寬拆解卡另開 PR。
- 第 1 輪拿掉的詞（破麻、雞巴、吞精、打手槍、裸照、中出你、含肉棒、dickpic、sendnude…）整則直接對她講的常見說法照整則算（`WHOLE_MESSAGE_DIRECTED_FORMS`，明列的句子，不是規則）：整則打「你這個破麻」「傳裸照給我」「吃我的雞巴」照樣當輪已讀、熱度扣滿；夾在句子裡的（「有人傳裸照給我很不舒服」「這隻雞巴掌大」）照舊交給分類器。

**取捨**: 拿掉的短詞夾在句子裡出現時（「舔我的肉棒」「雞雞好硬」「操你媽的」）改由分類器判，慢一輪（下一輪才補 1 分；Eric 接受）。第 1 輪拿掉的詞也一樣（「我想中出妳」「傳裸照來看看」「send nudes」「去打手槍」）；句中有標點的整則罵人句（「幹，你，娘」「約砲，操你媽」）也交給分類器；「滾啦，你這個約砲破麻！」拿掉「你這個破麻」之後兩個判定都是 0（帶「死破麻」的照算）。拆解卡第一版也不再代稱這些詞（玩家打過「雞雞好硬」，教練引用照原樣出；要恢復代稱，「台那種字眼發」這種亂遮會跟著回來，預審 P2-1）。Eric 在主審第 1 輪確認只接受「引用玩家自己打的原話時不遮」這一項，模型自己產生的粗俗或教唆內容不接受，所以第 8 點改成：在摘要、要注意的地方與拆盤三欄逐字引用原話、教練自己的字在批評他又沒有建議語氣時照原字出（「你說「雞雞好硬」，她就封鎖了」），其餘照 main 遮或拒，玩家沒打過的整張重寫。批評詞與稱讚詞是固定清單：沒列到的批評寫法照 main 遮，沒列到的稱讚寫法照原字出（玩家打過「我想中出妳」，「她封鎖你，但「我想中出妳」這句很有男子味」照原字，main 遮）；讀得成粗話的日常句（「我的肉棒還沒吃完」）單純引用、沒有批評時，跟 main 一樣代稱。只引用那個詞本身的照樣遮（玩家打「幹你啦」，「你直接回她「幹你」」遮成「你直接回她「那種字眼」」）。玩家打「幹，你，娘」、教練寫成「幹你娘」引用時，詞表不算玩家打過，拆解卡照 main 把「幹你」遮成「那種字眼」（第 8 點）。長詞組也不是零誤判，清單以外的少見句子還是可能撞到：已知的 3 句（「這些花草妳娘家也有種嗎」命中「草妳娘」、「她很能幹妳娘家的人都喜歡她」命中「幹妳娘」、「放你屁眼睛長在哪」命中「你屁眼」）列在 `crude_offense_test_sentences.ts`，第 1 輪拿掉「中出你」「舔肉棒」「你這個破麻」之後從 9 句剩 3 句。拆解卡教練檢查（第 8 點）的代價與已知缺口：(a) 整張重寫連批評也拒：教練用玩家沒打過的粗話批評他（「你叫她口交，只會讓她直接封鎖你」）或描述（「她最討厭那種幹你娘的口氣」），main 照原字出、這張拒；(b) 玩家打過的詞，批評之後才接建議的整張拒絕（「你說要中出她，她直接封鎖你。下次可以先聊興趣」），main 的教唆檢查一路看到句尾，跟 main 一樣；(c) 教練寫的罵人句開頭「你」的寫法後面接的不是媽、老、阿、十、八、他這類字或語尾助詞（「她覺得你在說幹你個頭」），或被標點拆開（「她回『幹，你娘咧』」），不擋、照原字出：玩家沒打過時跟 main 一樣，玩家打過含這兩個字的日常句（「她很能幹你知道嗎」）時 main 會遮、這張照原字；(d) 「你幹你的，我幹我的」放進建議句整張拒絕，跟 main 一樣；(e) 玩家用標點拆開打的長詞，教練去掉標點引用的整張拒絕（「肛，交」引用成「肛交」，main 遮掉）；(f) 比對日常前後字時不看空白（「下次可以插妳 隊」放行，跟 main 一樣）；(g) 照唸句欄（`suggestedLine`，Game 拆盤的 `nextFirstLine`、`inviteDirection`）不走教練檢查，跟 main 一樣只過守門：模型在這幾欄自己寫「幫我口交好不好」「幹你娘」照原字出（主審第 1 輪也提到這幾欄原本就直接走守門；Bruce 選記成殘餘、之後另開 issue）；(h) 收下的單字前字也可能是別的詞的最後一個字：「她覺得你想在小屋內射她」「她覺得你轉身操你媽」照日常用法放行（玩家打過「我想內射」時 main 遮、這張照原字）；(i) 整張重寫會誤擋的日常句，Bruce 選只補「很操你」與「中出了一身」，其餘照實寫下、請 Eric 決定：「她說家中出了個醫生」「這次約會中出了不少笑點」（「了個」「了不少」不收，因為「中出了個妹子」「中出了不少次」）、「她說她在家中出不了門」「你可以問她在旅行中出過什麼糗」「她在群組中出了一個點子」「你們交談中出了幾次冷場」、「她說公司很操你老是要你加班」「她說老闆操你全年無休」、「約她在車站出口交給她那本書」「她說他開口交心了」（「給」「心」不收，因為「口交給你看」「口交心得」）、「她奶奶子孫滿堂」「她說家裡的狗很愛吃寵物肉棒」，兩發都被拒就回 503（完整清單在主審紀錄的殘餘風險）；(j) 判「玩家打過」只看玩家那幾則：她自己說過的話，教練轉述也算教練自己寫的，含這些詞就整張重寫。尺度表（守門也在用）的「摸妳」「nude」「裸照」照樣會把「我想摸妳奶奶養的貓」「Can you send nude lipstick swatches?」「有人傳裸照給我很不舒服」的引用代稱掉（main 也一樣），那張表這張沒動（預審 P3-6，記在 #191）。「下一步怎麼約」（`nextInviteMove`）引用玩家打的「做愛心便當」「做愛玉冰」「做愛爾蘭咖啡」「打炮仗」會被守門擋下、換下一發重寫（Game 模式高熱度以外；main 亂遮成「那種字眼心便當」）。「做愛心便當」第一版就是這樣（Bruce 接受），另外三句是第 1 輪加進排除之後同一類；第 1 輪守門認得排除時曾經照原文通過，預審指出排除擴到所有 AI 輸出之後，排除只用在整段壓實那一步，逐子句的判斷看得到「做愛」「打炮」，回到第一版的代價；第三次預審之後 Bruce 再選一次，維持接受。

**Prevention**: 104 句日常句子（每個拿掉的詞都有；第 1 輪補上射擊、食品、求助、英文、寵物零食、交通與愛玉、愛爾蘭、炮仗；預審之後補上「工作中出了點狀況」「一口爆」「入口交票」「室內射燈」這類靠完整的詞或後面的字放行的）放在 `crude_offense_test_sentences.ts`，兩支測試共用。`crude_offense_wordlist_test` 是加詞的閘門：每一句逐詞跑過子字串詞表、整則表與兩個判定函式，一句都不能命中；以後加詞都要過，不要為了讓新詞過關而刪句子。已知會撞到的 3 句另列，提醒長詞組不是零誤判。同一檔鎖住：長詞組命中；拿掉的詞夾在句中兩個判定都不算；整則規則（結尾的標點與生氣 emoji 可以拿掉、句中的不行；看不見的字整則拿掉；繁簡、韓文填充字、私用區字元；完整罵人句與字形；多一個字就不算）；羞辱型扣掉欲望詞；隨機產生 5000 句驗證冒犯階梯算的熱度一定也算；排除只排除緊接的那一次；拆解卡教練檢查的短詞涵蓋拿掉的短詞、而且不在詞表裡，程度副詞只給「操你」「操妳」、不跟日常前字重複。`offense_ladder_test`、`game_fsm_test`、`index_test` 鎖日常句子與第 1 輪的反例在階梯、「油膩」與練習室扣分都不算、整則罵人句照算。`debrief_card_test` 鎖拆解卡：玩家打的每一句日常句子，教練原句引用都照原樣，放進建議句也不擋（已知的幾句另列）；玩家用標點隔開打的不代稱，守門會看的詞照樣代稱；「做愛心便當」不代稱、隔空白的照代稱；跨兩則不會湊成詞；被看不見的字或組合符號拆開的整則照代稱、句中有標點的不代稱；教練評語裡玩家沒打過的粗話在摘要與下一步都整張拒絕（描述、批評、罵人句開頭「你」接媽老阿這類字或語尾助詞、「妳」的寫法、dickpic、sendnude、只有長詞的也拒），日常前後字、出狀況的詞與程度副詞（「很操你」）照原文，常見詞的最後一個字接短詞不算日常（「加入口交」「中途中出她」「其實幹你娘」），已知誤擋（「家中出了個醫生」「公司很操你老是要你加班」）釘住；玩家打過的短詞照 main 遮或拒，摘要、要注意的地方與拆盤三欄逐字引用原話、教練在批評他又沒有建議語氣的照原字（沒有引號、教練加字或句讀、只引用後半段、只引用詞本身、沒有批評或帶著稱讚的照 main 遮），優點、約出來的理由、下一步怎麼約一律照 main 遮；長詞在代稱之後查，教練把玩家打過的詞接長只遮不拒；三次預審舉的例句都在（第三次舉的誤擋只釘了一部分）；「做，愛心便當」在四個欄位都過、「叫她做，愛」照拒。`visible_text_guard_test` 鎖守門的排除只用在整段壓實那一步（AI 寫的「想跟你做愛心跳好快」照擋）、建議語氣（`hasCoachAdviceTone`）、批評（`hasCoachCriticism`：否定、讓步與稱讚詞）、句讀判斷（`isVisibleClauseMark`）、逐子句與整段壓實的詞比對（`visibleTextHasTermUse`、`compactTextHasTermUse`）與日常前後字、程度副詞（`termUseIsBenign`）。這三支呼叫端測試第 1 輪起也在 CI 跑。

**相關檔案**: `supabase/functions/_shared/crude_offense.ts`、`supabase/functions/_shared/crude_offense_test_sentences.ts`、`supabase/functions/_shared/crude_offense_wordlist_test.ts`、`supabase/functions/practice-chat/game_fsm.ts`、`supabase/functions/practice-chat/offense_ladder.ts`、`supabase/functions/practice-chat/debrief_card.ts`、`supabase/functions/practice-chat/visible_text_guard.ts`、`tools/ci/edge-contract-tests.sh`

### [2026-12-11] 從「最近練習」換到別場（或從圖鑑點另一位接回），聊天泡泡還顯示上一場的字

**Symptom**: 用 widget 測試重現，未實機重現；main 原本就有。在練習室聊天頁右上「最近練習」點另一場可續聊的對話，控制器確實換成那一場，之後送出也是送到那一場；但兩場都有訊息的那幾個位置，泡泡的字還是剛剛那場的。泡泡靠左或靠右、時間都跟著新的那場，只有字沒跟上。她那則分好幾顆泡的話，也只顯示舊的字。從圖鑑點另一位、接回跟她還沒聊完的那一場也一樣：頁面先畫出控制器原本那一場，下一格才換場，泡泡留著原本那場的字。離開聊天頁再回來才正常。

**Root Cause**: 聊天頁的泡泡（`_BubbleState`）會把一則訊息依換行拆成幾顆泡，最新那則還要逐顆跳出。拆好的字只在泡泡第一次建立時（`initState`）算一次，之後不再看訊息換了沒。訊息清單沒有 key，換場時 Flutter 照位置重用同一個泡泡，同一個位置換成另一則訊息，泡泡還留著舊的字。

**Fix**: 泡泡加上 `didUpdateWidget`：同一個位置的訊息文字換了，就照新的字重新拆，整則直接顯示，不重播逐顆跳出；舊的那則還在逐顆跳的話一起停掉。文字沒變（只是畫面重畫）就不動，她剛回的那則照舊一顆一顆跳出。「整則直接顯示」只在兩場重疊的那幾格：換過去那場比較長（或從一般換到 Game，最上面多一格教練泡泡）時，她最後那則落在新建的泡泡，會跟剛進聊天頁時一樣逐顆跳出一次。改的是泡泡本身，聊天頁開著時換場的路都一起修好；測試鎖了「最近練習」和圖鑑兩條，從她的貼文按 ✈︎ 接回走的是跟圖鑑同一條路（頁面先畫、下一格才換場）。

**Prevention**: `practice_chat_screen_style_test` 加 4 條：「最近練習」換到另一場，泡泡換成那一場的字；換到一樣長的另一場，她那則分好幾顆泡的話整則直接顯示、不重播；從圖鑑點另一位接回她那一場，泡泡換成那一場的字，剛剛那場最後那則正在逐顆跳出的計時也一起停掉；她剛回的那則分好幾顆泡，照舊一顆一顆跳出，中間畫面重畫不會一次全跳出來。拿掉修正，前三條會失敗。

**相關檔案**: `lib/features/practice_chat/presentation/screens/practice_chat_screen.dart`（`_BubbleState`）

### [2026-12-11] 被她封鎖收尾的那一場，看完拆解按「續聊同一位」卡在沒有輸入框、也不能拆解的畫面

**Symptom**: 從程式推斷，未實機重現；main 原本就有。#173 主審第 1 輪 P2 指出從她的貼文按 ✈︎ 進來的那一條（#173 已修），拆解卡上的按鈕是同一個問題。她封鎖你（性冒犯累到第三次）之後看完教練拆解，付費方案按「續聊同一位」：開了新的一段，畫面卻只剩「她已封鎖你，這場結束了」與「看教練拆解」，沒有輸入框，按「看教練拆解」也沒反應，只能離開。Free 按下去出現升級提示，升級之後再按一樣卡住。被封鎖後先離開、之後回練習室接回這一場再看拆解，也一樣（這時封鎖是從最後一句推回來的）。

**Root Cause**: 「續聊同一位」接著同一段對話開新的一段，訊息全部帶過去，最後一句還是她那則「（已封鎖）」，所以新的一段一開始 `partnerBlocked` 就是 true，輸入框鎖住；這一段的 `aiReplyCount` 從 0 起算，`canDebrief` 要有她至少 1 則回覆，`endPractice()` 直接返回。拆解卡沒看她有沒有封鎖你；✈︎ 那條在 #173 改成先看上一場是不是被她封鎖（`_sessionEndedBlocked`），拆解卡這條沒跟上。

**Fix**: 被她封鎖的那一場（`PracticeChatState.partnerBlocked`：伺服器回 `blocked`，或最後一句是她的「（已封鎖）」，從紀錄接回時也推得出來），拆解卡不給「續聊同一位」，下面那行說明（Free 的「她還記得你，升級就能接著聊」、付費的「再扣 1 則，最多再聊 20 回合…」）一起拿掉，付費與 Free 都一樣；只留「重新開始（用掉 1 場）」或「去圖鑑換人」，以及「完成」。Bruce 2026-12-11 選「封鎖就拿掉按鈕」，不改成開新的一場，也不碰扣額度。`continueWithSamePartner` 也先看 `partnerBlocked`，是就什麼都不做（不開新的一段，Free 也不出升級提示），別的入口叫到也不會開出卡住的一段；✈︎ 那條會先 `resumeSession`，所以它自己那道「上一場被她封鎖」的先擋要留著。從她的貼文按 ✈︎ 接回被封鎖的那一場、選先看拆解時，停著的引用只跟著「重新開始」帶過去；沒有重新開始的時候（付費，或 Free 的試玩開關沒開、6 場用完），回貼文再按一次 ✈︎：試玩檢查放行才開新的一場（付費、開關沒開的 Free 會放行）；6 場用完的 Free 會看到試玩用完的說明（可以按「查看方案」），不開新場。

**Prevention**: `practice_chat_screen_style_test` 鎖被她封鎖的那一場拆解卡沒有「續聊同一位」與那行說明：付費（伺服器回 `blocked`）留「去圖鑑換人」與「完成」，Free 從紀錄接回（只靠最後一句推得出封鎖）留「重新開始（用掉 1 場）」與「完成」。`practice_chat_controller_test` 鎖被她封鎖、看過拆解的那一場：付費續聊不換場次、不加輪次、拆解卡留著；Free 不出升級提示。拿掉修正，這四條都會失敗。

**相關檔案**: `lib/features/practice_chat/presentation/screens/practice_chat_screen.dart`（`_DebriefActionsBar`）、`lib/features/practice_chat/data/providers/practice_chat_providers.dart`（`continueWithSamePartner`）

### [2026-12-11] 圖鑑收藏還沒讀到就按加抽，扣額度確認窗用 0 張算機率；已集滿的人直接用掉一次免費翻牌（#186 第 7 件主審）

**Symptom**: 從程式推斷（#193 主審第 1 輪指出），未實機重現。Essential 帳號已經收齊 SR、還沒集滿，額度先讀好、收藏還在讀（剛進圖鑑網路慢、或直接換帳號後新帳號的還沒讀到）或讀不到時按加抽：扣額度確認窗寫「SR 10%・R 30%・N 60%」，實際是「SR 0%・R 40%・N 60%」；收藏在窗開著時讀到，窗上的字也不更新，按確認照樣送出同意與價格。已經集滿的人在同樣的時間點按翻牌，跳過「角色已集滿／仍要翻牌」直接送出，用掉一次免費翻牌才發現是重複角色。另外，換帳號後新帳號的收藏還在讀時抽到新卡，讀回來的快照比這一抽早，新卡又顯示成鎖住；同一個帳號重新讀取中抽到的卡也可能被晚回的舊快照蓋掉。

**Root Cause**: 翻牌前的判斷（集滿、扣額度確認窗上的機率）看的是已解鎖集合，收藏還不知道時那個集合是空的，「不知道」被當成「0 張」。`main` 上冷啟動就是這樣；#186 第 7 件把換帳號那一段從「用上一個帳號的收藏算」換成「用 0 張算」。確認窗按了確認之後只重新看額度，不看收藏與機率。樂觀加卡（`add()`）在新帳號的收藏還沒讀到時沒有一份可以加，就略過了；在路上的讀取回來時整份換掉，沒有把這段期間確認的解鎖算進去。

**Fix**（#193 主審第 1 輪）:

1. 現在帳號的收藏還不知道時，翻牌不判斷集滿、不開扣額度確認窗：讀取中翻牌鈕轉圈等最多 5 秒，讀到再照常判斷；讀不到或等太久就不送，請他重試或稍後再按。伺服器回 409 要先同意時一樣先等收藏讀到。上一次沒拿到結果的重送照舊直接送（伺服器裁決）。
2. 確認窗按了確認之後，收藏變成不知道、集滿與否變了、或這一次的機率跟窗上寫的不一樣，就不送、照現在的收藏重新問；409 的窗照 409 的路重問。
3. 圖鑑記下伺服器已經確認的解鎖與當時最新一次讀取的世代，那一次和更早出發的讀取回來時併進去；之後才出發的照伺服器的。換帳號一定重新讀取、世代往上加，不會併到別的帳號。

**Prevention**: `practice_collection_screen_test`：從 A 換到 B、B 的收藏還在讀時按加抽，送出的同意是零，讀到之後機率照 B 的收藏寫；B 讀不到時不開窗、不送；還在讀時讀不到，馬上停止轉圈；B 已集滿、清單還在路上時先問「角色已集滿」；剛進頁第一次讀取還沒回來，轉圈、5 秒後提示稍後再按；409 在收藏讀到之前不開窗，等的時候換回 A 不開窗；確認窗開著時機率變了、或剛好集滿（機率那一行沒變）都不送、照新的重問；409 的窗加上手機時間比伺服器快，照 409 的路重問、不會不帶同意就送。`practice_collection_provider_test`：換帳號、同一個帳號重新讀取、重整這三種在路上的讀取，回來時都留著剛抽到的卡；抽到之後才出發的讀取照伺服器的；A 抽到的卡不會併進 B 的。

**相關檔案**: `lib/features/practice_chat/presentation/screens/practice_collection_screen.dart`、`lib/features/practice_chat/data/providers/practice_chat_providers.dart`

### [2026-12-09] 換帳號登入後，練習室接回上一個帳號還沒結束的那一場（#174）

**Symptom**: 從程式推斷（審 #173 時主審指出，開 #174 之後照程式核實），未實機重現。帳號 A 在練習室有還沒結束的場次，從分析頁按「重新登入」離開，或登入過期被登出；帳號 B 在同一支手機登入、進練習室，會直接接回 A 的那一場、看得到 A 的對話，「最近練習」也列出 A 的場次。設定頁正常登出雖然清場次與翻牌草稿，提示、拆解卡、翻牌的待重送紀錄與套用過的提示仍留在手機上。#176 第一版修好最常見的那條路之後，主審第 1 輪又指出四條較窄的路：A 登出時清不掉、或還沒清完 B 就登入，B 照樣接回 A 的那一場；A 直接換成 B、清到一半 App 被系統收掉，重開後 B 一直接得回 A 的場次；A 開著「最近練習」或「練習回顧」時換成 B，畫面還留著 A 的逐字稿，B 按「續聊」會把它寫回手機；A 按了提示、拆解卡或翻牌，寫手機的那一瞬間換成 B，請求帶著 A 的對話、用 B 的登入送出去。另外，A 的翻牌結果晚回來，會加進 B 的圖鑑、改掉 B 的本機額度。主審第 2 輪再指出四條：舊版升上來第一次開 App 時沒人登入、清不掉，B 登入時被當成第一次升級，直接接回 A 的場次（settings box 壞掉被單獨重建、主人紀錄跟著不見時也一樣）；A 在角色圖鑑按了翻牌、還在等首抽或額度補水（或確認窗開著）時換成 B，等完用 B 的身分送出翻牌；收卡前換人，B 的圖鑑標題顯示 A 的收藏數；清理一直不回來時，App 卡在啟動畫面，設定頁登出也一直等。

**Root Cause**: 手機上的練習場次沒有綁帳號，聊天控制器建立時接回手機上最近一筆還沒結束的場次（`_latestOpenPracticeSession`），不分是誰的。清練習室本機資料只寫在設定頁登出那一條路；分析頁「重新登入」只呼叫 `SupabaseService.signOut()`，登入過期時 Supabase 自己發 `signedOut`，兩條都不清。還在路上的舊工作（對話、提示、拆解卡晚回來）也可能在清完之後把場次寫回去。#176 第一版改成聽登入事件就清，但保證的是「有沒有聽到登出事件、清理有沒有跑完」：事件漏了、清不掉或清到一半，就沒有東西擋住讀取；已經開著的頁面手上拿的是場次物件本身；寫手機前核對世代，擋不住寫完之後才送出的請求。第 2 輪的四條：主人紀錄只在清成功之後改寫，清不掉時只在記憶體記成失敗，手機上仍是「沒有紀錄」，跟真的從舊版升上來分不出來；加密 box 壞掉要刪掉重建時，Hive 開檔失敗會在背景收掉沒開成的 box、不等它做完，緊接著刪檔或重開會撞上。圖鑑翻牌的等待回來之後，拿的是當下的控制器，不知道中間換過人；翻牌暫存（收藏數、等著解鎖的那一位）沒跟著練習資料換。App 啟動與設定頁登出都等第一次清理做完。

**Fix**（#176 主審第 1 輪改版，取代第一版只聽登出事件的清理；標「主審第 2 輪」的是第 3 輪補的）:

1. 練習室資料關卡（`PracticeDataGate`）：手機上記「這份練習資料是哪個帳號的」（settings box 的一個鍵 `practice_data_owner_v1`，不替每筆場次補欄位）。開 App、每一次登入狀態變動、設定頁登出、按［再試一次］都走同一道比對：記著的跟現在登入的人一樣就照讀；是別人就先清（`StorageService.clearPracticeRoomState`），清成功才記成現在的人；沒有人登入就清成「誰都不是」；剛登出過，就算同一個人馬上登回來也先清一次（任何一條路登出都清，第一版的決定）。每次清之前先把主人記成「不知道是誰的」（`?`；帳號 id 是 UUID，不會撞），清成功才記成「誰都不是」或現在的人：清到一半失敗或 App 被收掉，下一次讀到的是「不知道是誰的」，一定再清一次；連這個記號都寫不進去時，這次執行期間用記憶體裡的旗標頂著（主審第 2 輪）。清不掉就停在「清不掉」，練習室與角色圖鑑顯示「練習室資料還沒整理好」與［再試一次］，不照讀；登出照常完成。同一時間只跑一個比對，跑的時候又有變動，跑完再比一次，看的永遠是當下登入的人。升級到這版時手機上還沒有紀錄：有人登入就歸給他、不清（Bruce 選），沒人登入就清。settings box 壞掉被刪掉重建之後，主人也記成「不知道是誰的」（主審第 2 輪，Bruce 選），所以「沒有紀錄」只剩真的從舊版升上來這一種。
2. 登入狀態一變（換人、登出），在任何 await 之前關卡就改成「整理中」、世代加一。聊天控制器、「最近練習」與練習室畫面跟著重建；關卡沒放行時畫面顯示整理中或［再試一次］，不建聊天控制器、角色圖鑑也不查翻牌額度。控制器記下建立時的關卡狀態與練習室資料的世代，之後一變就過期：讀回空的，寫入略過（提示待重送、套用過的提示、拆解卡待重送的寫入直接失敗）。
3. 練習室資料的世代（`StorageService.practiceDataEpoch`）跟任務卡「再調一下」用的本機資料世代分開。設定頁登出改成等關卡清完，不自己再清：同一輪登出只清一次，也不會讓下一個帳號剛開始的任務卡微調被當成過期。
4. 「最近練習」與「練習回顧」頁記下打開時關卡的世代，一變就換成空白、把自己關掉。續聊只傳場次 id，由當下的聊天控制器重新讀，讀不到或已經收尾就不接；刪對話也走控制器。換帳號時輸入框清空。
5. 每個聊天控制器有自己的 API：對話、提示（含預先產生）、拆解卡、翻牌與翻牌狀態，每一次送出前（最後一次 await 之後）同步核對「控制器沒過期、同一份登入狀態裡的帳號就是控制器的資料主人」，通過才帶那一份登入狀態的權杖送出（明確帶 `Authorization`），不通過就不送（`PracticeRequestNotSentException`）。翻牌、扣額的結果晚回來時已經換了帳號，就不加進圖鑑、不改額度。做法比照任務卡「再調一下」的 `guide_v3_refine_transport.dart`。
6. App 啟動不等第一次比對做完（主審第 2 輪）：練習室先顯示「正在整理」；平常開 App（主人對得上）當下就放行，不會先閃整理中。設定頁登出最多等 5 秒（Bruce 選），時間到照樣登出、提示「已登出，但本機資料清理未完成，請重新開啟 App。」，之後補清的那一次不再等；關卡在背景照樣繼續清。清理一直不回來時，練習室維持鎖住，要重開 App（Eric 接受，沒有做自動復原）。
7. 角色圖鑑（主審第 2 輪）：第一次按翻牌時記下當下的練習資料（關卡的狀態、世代、主人）；等首抽、等額度補水、扣額度確認窗、伺服器回 409 的確認窗回來時先對一次，不是同一份就整個結束：不送、不跳提示，也不拿新帳號的控制器接著翻。關卡的世代一變就丟掉上一份資料的翻牌暫存：抽之前的收藏、儀式期間先顯示的數字、等著解鎖才跳的那一位、揭曉中的那張卡。
8. 加密 box 壞掉刪掉重建（主審第 2 輪）：重開、刪檔之前先讓出一輪事件迴圈，等 Hive 在背景收掉沒開成的 box；刪檔失敗再刪一次，兩次都失敗照舊往外丟。

**取捨（Bruce 同意）**: 登出時，扣了額度但還沒收到結果的提示、拆解卡、翻牌，重送用的請求 id 也一起清掉。伺服器的重送照帳號分開，不會跨帳號；代價只是 A 下次登入撿不回那一次的結果。

**已經中招的手機**: 這版之前，A 從分析頁「重新登入」或登入過期離開、B 接著登入而且一直登入著的手機，A 的場次還留著：升級到這版時手機上還沒有主人的紀錄，歸給當下登入的 B（Bruce 選），不會自動清。登出一次（任何一條路）就會清掉。

**Prevention**: `practice_data_gate_test` 鎖比對表的每一列（舊版沒有紀錄歸給現在的人、清乾淨的直接記、讀不懂的主人與「不知道是誰的」都先清再記）、換人時在清理之前就鎖住（上一輪比對剛跑完、還沒收尾時換人也當場鎖住）、同一個帳號換 token 不清、設定頁登出與登出事件不論先後都只清一次、登出後馬上登回同一個人也清、比對途中又換人放行的是最後登入的人、清不掉停在失敗、主人記成「不知道是誰的」、按［再試一次］或下一次登入狀態變動再清、清到一半被收掉以 B 重開會再清；清之前先記「不知道是誰的」（舊版沒有紀錄、沒人登入時清不掉，B 登入或以 B 重開都先清；連記號都寫不進去時，這次執行期間照樣先清）、`PracticeDataGate.start` 不等比對（清理卡住照樣回來；主人對得上，回來時已經放行）；`practice_request_guard_test` 鎖每一次送出前都核對、換成 B 或沒有登入不送、控制器過期不送、拆解卡存完待重送紀錄才換成 B 也不送；`practice_local_data_fence_test` 鎖關卡換過狀態或建立時沒放行就過期、過期後各存檔讀回空的、寫入略過或丟例外；`storage_service_recovery_test` 鎖這一版讀不懂的資料型別（新版存的、又裝回舊版）會刪掉重建出可用的空 box、Hive 自己截掉就開得起來的不算重建、刪檔第一次撞上 Hive 收尾再刪一次就過（兩次都失敗照舊往外丟）、settings 刪掉重建之後主人記成「不知道是誰的」；`storage_service_clear_all_test` 鎖 8 種練習室的鍵都清、別的設定與資料主人的鍵不動、清練習室只換練習室的世代、刪帳號兩個世代都換；`practice_chat_controller_test` 三組 #176 測試：關卡換狀態控制器就重建、整理中讀不到 A 的場次與草稿、續聊 A 的場次被拒、續聊只收場次 id（已經收尾的、找不到的不接）、舊控制器晚回來的結果不寫手機也不交給圖鑑與額度；換帳號之後才要送的翻牌、對話、正式提示、拆解卡一律不送，同一個帳號照送而且帶自己的權杖，練習室資料清過之後拆解卡的待重送紀錄寫不進手機；provider 接的是 App 啟動的那個關卡、清練習室只換練習室的世代；用真的 Hive 與真的關卡串起來，登出時還在路上的對話、翻牌、提示、拆解卡都不寫回，沒先登出就換成 B 也是清完才放行，清到一半中止再以 B 重開會再清、B 讀不到 A 的場次；`practice_chat_screen_style_test`、`practice_collection_screen_test` 鎖整理中與［再試一次］的畫面、整理中不建控制器、「最近練習」與練習回顧開著時換帳號會自己關掉（關卡的世代直接變了也關）、從「最近練習」續聊交出去的是場次 id、輸入框清空、放行之後角色圖鑑才查翻牌額度、等首抽、等額度補水、兩種扣額度確認窗開著時換成 B 都不送、換帳號就丟掉上一份的翻牌暫存（標題照 B 的收藏數，A 抽到的卡不留在 B 的圖鑑上）；`settings_screen_test` 鎖設定頁登出只等關卡清完、不自己再清，清不掉照舊提示並把主人記成「不知道是誰的」，清理一直不回來時最多等 5 秒（4.9 秒還沒登出）、只等一次。

**相關檔案**: `lib/features/practice_chat/data/services/practice_data_gate.dart`、`lib/features/practice_chat/data/services/practice_chat_api_service.dart`（`PracticeRequestGuard`）、`lib/features/practice_chat/data/repositories/practice_local_data_fence.dart`、`lib/features/practice_chat/data/repositories/practice_session_repository.dart`、`lib/features/practice_chat/data/providers/practice_chat_providers.dart`、`lib/features/practice_chat/presentation/widgets/practice_data_gate_view.dart`、`lib/features/practice_chat/presentation/screens/practice_chat_screen.dart`、`lib/features/practice_chat/presentation/screens/practice_collection_screen.dart`、`lib/features/subscription/presentation/screens/settings_screen.dart`、`lib/core/services/storage_service.dart`、`lib/main.dart`

## 2026-11

### [2026-11-03] 圖鑑還沒翻牌時按翻牌，付費方案不問就被扣加抽額度；App 重開後 Essential 被錯送付費頁

**Symptom**: 從程式推斷（Bruce 寫抽卡額度改版規格時發現），未實機重現。Starter 或 Essential 用完今天的免費翻牌、今天抽到的人都聊完拆解，關掉 App 重開進圖鑑按翻牌：沒有跳「要扣額度翻牌嗎？」也沒有機率，直接扣 5 則。另一條：Essential 免費用完後重開 App，從進行中的練習還原，按換一位被送進付費頁，而不是扣額度確認窗。

**Root Cause**: 伺服器的加抽不需要同意，只看方案能不能加抽（`p_allow_paid_extra`），扣不扣全靠 App 的確認窗。圖鑑還沒翻牌（locked）那支分支照設計「剩幾次不知道就不預判、直接翻」，可是重開 App 後額度查詢已經補回「剩 0 次」，這支分支沒看就送出。加抽價只在翻牌回應裡帶，額度查詢沒有，重開後 App 以為不能加抽，只好開付費頁。

**Fix**: 抽卡額度改版 1a（ADR #60 決定 3、4）。伺服器只在請求帶 `confirmPaidExtra: true` 時准 RPC 扣，方案能加抽但沒同意回 409 `practice_draw_confirm_required`，不扣、不寫事件；額度查詢多帶 `extraCostMessages`。App 只在寫明扣額度的確認窗按下確認時帶同意；還沒翻牌但已知這一翻會扣額度（剩 0 次、能加抽、還沒過重置點）就先走付費前判斷；收到 409 就跳確認窗，不出錯誤，翻牌儀式也不當成抽到；額度查詢的加抽價寫進狀態。這也是 2026-10-30 條目說的「根本解法另案」。

**Prevention**: `draw_handler_test.ts` 鎖沒帶同意時 `p_allow_paid_extra` 一律 false、409 不回 profile 與 usage；`practice_collection_screen_test` 鎖未翻牌已知會扣額度要先問、確認後才帶同意、只問重複的確認不帶、409 跳確認窗而且儀式不揭曉（拿掉儀式那行修正，這條會失敗）。

**相關檔案**: `supabase/functions/practice-chat/draw_handler.ts`、`validate.ts`、`lib/features/practice_chat/data/services/practice_chat_api_service.dart`、`lib/features/practice_chat/data/providers/practice_chat_providers.dart`、`lib/features/practice_chat/presentation/screens/practice_collection_screen.dart`、`lib/features/practice_chat/presentation/widgets/practice_draw_ceremony.dart`

## 2026-10

### [2026-10-30] 剛買完方案馬上按翻牌，又被送回付費頁（「今天的翻牌用完了」）

**Symptom**: TestFlight（2026-10-30，Eric）：免費版翻完唯一一次免費翻牌，按翻牌進付費頁、買了 Essential；付費頁關掉回到圖鑑，馬上再按翻牌又開了付費頁，大標是 Essential 才有的「今天的翻牌用完了／每天中午 12 點恢復」，下面卻寫目前方案 Essential、本月 800/800、今日 120/120。離開圖鑑再進來、或重開 App 才翻得到。

**Root Cause**: 圖鑑翻牌鈕的預判（`_onDrawPressed`：免費用完又不能加抽 → 付費頁；`drawUpgradeRequired`／`drawQuotaExceeded` 兩個鎖）看的是 controller 手上這一窗的翻牌額度，這組數字只在進圖鑑頁（`initState` → `refreshDrawQuotaStatus`）與翻牌回應時更新。購買流程先同步伺服器（`sync-subscription`）再更新 App 的方案，伺服器已經是 Essential、其實會讓他翻，但 controller 沒有跟著重抓，付費頁 pop 回同一個圖鑑時還是買之前的「剩 0 次、不能加抽」。`refreshDrawQuotaStatus` 也只解 402 的鎖，429「加抽額度不夠」的鎖要等下一次翻牌或 controller 重建才會清。

**Fix**: `practiceChatControllerProvider` 聽 `subscriptionProvider` 的 tier，一換就 `refreshDrawQuotaForNewTier()`：手上的額度標成還沒確認（`drawQuotaUnconfirmed`），跟伺服器重抓；補水成功落地或一般翻牌回應落地才算確認（翻牌途中方案又換了，那次回應可能照換方案前的方案算，不算）。補水看到這一窗還有免費翻牌時，402 與 429 兩個鎖都解除（只收鎖的那句話，鎖住之後又出的別的錯訊息不動）。圖鑑按翻牌時補水還在路上或方案還沒確認，翻牌鈕先轉圈等（最多 `kDrawQuotaRefreshWait` 5 秒；等的那發被新的一發作廢就接著等新的）；等完還沒確認（逾時、失敗）就提示「翻牌次數還在更新，請稍後再按一次。」、不翻。翻牌結束時方案還沒確認（SR 券抽不帶額度、翻牌被擋或失敗）就補抓一次。只動 App 端的數字與鎖：翻不翻得到、要不要扣額度照樣由伺服器裁決，「扣 N 則」確認框不動。

**主審第 1 輪（Codex，BLOCKED）抓到的兩件事**：(P1) 伺服器的翻牌請求沒有「同意加抽」欄位，免費用完就照新方案直接扣額度；第一版等完一發補水就照手上的數字判斷，等的時候方案降級、那發又被作廢時，舊的「還剩 2 次」會跳過扣額度確認框。(P2) 買完先用 SR 券：券抽起手作廢在途的補水、又不帶額度，一般翻牌仍被舊的「剩 0 次」送回付費頁。都改成上面的「還沒確認」做法。

**主審第 2 輪（Codex，BLOCKED）**：上面兩件確認修好；另抓到一條既有路徑：圖鑑集滿、還剩免費次數時確認窗只問「可能抽到重複角色」，開著的時候方案降級，按「仍要翻牌」就直接送出，伺服器照新方案扣 5 則。Eric 同意第 3 輪只修這條：按下確認之後用最新數字再判斷一次，額度還沒確認、或現在會扣額度而確認窗沒提，就不送出，重走一次翻牌判斷（等補水、跳出寫明扣額度的確認窗）。根本解法（伺服器加抽要 App 明確送出同意）另案（2026-11-03 已由抽卡額度改版 1a 做掉，見該日條目）。

**Prevention**: `practice_chat_controller_test` 鎖 429 與預判鎖的解除與不解除、別的錯訊息不動、在途補水的 getter、還沒確認的標記（失敗留著、作廢那發不算、一般翻牌回應算確認）、SR 券抽完補抓、provider 方案一換就重抓（方案沒換不重抓）；`practice_collection_screen_test` 重現「免費翻完 → 買 Essential → 補水還沒回來就按翻牌」、等候上限、「等的時候降級 → 接著等新方案那發、用完了先問」、降級後補水逾時或失敗就不翻。拿掉各處修正各自會讓對應測試失敗。

**殘餘**: 購買當下 `sync-subscription` 三次都失敗時，伺服器要等 RevenueCat webhook 才換方案，那段時間按翻牌仍會被伺服器用舊方案擋下（402 → 付費頁）。

**相關檔案**: `lib/features/practice_chat/data/providers/practice_chat_providers.dart`、`lib/features/practice_chat/presentation/screens/practice_collection_screen.dart`

### [2026-10-21] 練習室的她把自己的大頭照講成「你拍的」，還拿認識當天的細節考人

**Symptom**: 真機（2026-10-21）Tina（`practice_girl_036`，SR、Game 模式、認識管道「街頭搭訕」）先問對方「那天我手上拿什麼」，再自己公布答案「就是你上次那天在便利商店外面拍的自拍裡，手上拿的東西」。那張是她自己的大頭照（photoScene：晚上在便利商店門口拍的自拍，手上一瓶奶茶）。一句話錯三件事：拿系統沒給過的認識當天細節考人、把自己的大頭照當成那天的標準答案、把自己的自拍講成對方拍的。

**Root Cause**: (1)「街頭搭訕」「夜店認識」的立場寫著「他要講出／對得上當天的畫面，你才會放鬆」，但認識當天的細節 server 刻意不給（`acquaintance_origin.ts` 檔頭），跟現實錨定「認識管道不需要他證明」方向相反，等於叫她出一題自己也沒有答案的考題；她手上唯一具體的畫面是自己的大頭照。(2) photoScene 刻意不寫主詞，system prompt 用「你」稱呼她、聊天裡的「你」卻是對方，模型把無主詞的照片描述接到「你上次那天……」後面。(3)「關於你自己的事以你最新說過的為準」與 Game 例外句「the transcript may add color」讓她一旦編了，就把自己的捏造當事實維護下去。評分器也看不到認識管道與大頭照（另案）。

**Fix**: 新伺服器旗標 `PRACTICE_PHOTO_MEMORY_FIX`（`true`＝全部、`test`＝只有 TEST_EMAILS、其他＝關；只在 agency `on` 生效）。開了之後換掉 5 段文字、不加事後攔截：大頭照行補「照片裡的人是你」，誰拍、哪天拍、他在不在場列為不硬編（規格原本還要她提到時說「我那張」，離線評測照片題約 8～28% 的回覆硬塞成口頭禪，Eric 2026-10-22 拍板拿掉）；現實錨定第一條補窄例外（認識當天的細節與照片沒拍到的事，系統沒給就是不知道，她前面講過的也不算）；街頭搭訕、夜店改用不要求當天畫面的立場；記憶摘要「不能單獨證明」多列認識當天的細節；Game 拿掉「逐字稿可以替認識經過加細節」的許可。旗標關著或 agency 不是 `on` 時，送給模型的內容、回給 App 的內容、資料庫呼叫與 log 逐位元組不變。依據 Bruce 2026-10-22 實作規格。**狀態**：旗標預設關；離線評測（含「只刪不加」對照）與 Eric 用測試帳號在 iPhone 驗收後才開。

**Prevention**: `prompt_test.ts` 鎖五處換成修正版、鎖住的來源優先序句子一字不少、agency off／shadow 或沒傳旗標時逐位元組不變、要求「講出／對得上當天畫面」的管道都有不考題版、修正版仍在穩定前綴、大頭照固定句 90 code units、修正版不含「我那張」，並把修正版納入 Game 最大 payload 的預算門檻；`agency_flag_off_equivalence_test.ts` 新增一維環境值（未設／off／亂填全等 golden、agency 沒開時 true 不生效、兩支都開只有 chat 案例會變且 Response 不變、`test` 只對測試帳號生效）。

## 2026-09

### [2026-09-10] 練習室 debrief 把「她講錯大頭照、使用者講對」反扣在使用者頭上

**Symptom**: 黑箱 `tools/practice-debrief-photo-evidence-blackbox`（10 場手寫劇本：使用者正確引用 photoScene，她自己否認）10/10 全中：debrief 一律採信她的否認台詞為事實，把使用者講對的細節寫成「誤認」「記錯」「查戶口」「像不信任她的話」，`suggestedLine` 教他為真話道歉（「我記錯了」）。無一場質疑她的台詞是否與人物設定一致。對應 2026-09-08 真機 Fiona 巴黎鐵塔案的 debrief 面。

**Root Cause**: `DEBRIEF_SYSTEM_PROMPT` 寫「她是真實主體」「她的個資不可改成使用者事實」，`debriefProfileEvidence()` 雖有「她的大頭照：…」但沒有任何一句說人物設定是逐字稿之上的事實基準；逐字稿裡她一否認，模型二選一就選逐字稿的她。9/9 那刀只修 chat 側（她會承認），debrief 側完全沒動，舊場次與模型偶爾不服從都會漏到這裡。

**Fix**: `debriefProfileEvidence()` 非 game 分支在大頭照行後加一行 `DEBRIEF_PROFILE_FACT_BASELINE_LINE`（人物設定與大頭照是事實基準；她講錯不是使用者記錯或查戶口；講對算觀察仔細；不教為真話道歉）；`PRACTICE_PROMPT_POLICY_VERSION` 升 `2026-09-10.debrief-fact`。同一支黑箱三個位置各跑 10 場（Sonnet 5 真呼叫）：證據區 watchouts 反扣 10→約 5、fiona 頭條改寫成「她講錯地點」；併 system「她是真實主體」bullet 約 8（更差）；逐字稿正前方約 7（suggestedLine 教認錯降到 4/10）。三刀都在雜訊帶內，取頭條修最好的證據區位置收工。**殘留**：約半數 watchouts 仍用「查戶口」描述使用者堅持真話，suggestedLine 幾乎都教「算我眼花」帶過；prompt 指令對這題有天花板，真修法是結構刀（server 偵測她對照片／人設的否認、把「她在第 N 句講錯」當硬證據注入），本輪不開。

**Fix 2（同日結構刀 A）**: `conversation_signals.ts` 新增 `partnerPhotoDenialQuotes()`（純規則：使用者句含「大頭照／頭像／照片／自拍／那張」＋她緊接的下一句含否認詞），`prompt.ts` 的 `debriefPhotoDenialPrompt()` 在非 game 的角色證據區之後把她否認的原句點名給 debrief（同 agency ledger「第 N 則」的形狀；逐字稿沒序號所以引原句）。沒觸發＝prompt 逐位元組不變、golden 全部不動。同一支黑箱 10 場：反扣降到約 2–3/10，summary 翻成「她否認大頭照細節、你退讓太快」「堅持觀察對的細節」；suggestedLine 教認錯約 4/10（多為玩笑式）。已知誤觸：「妳照片很好看→沒有啦」也會點名，代價只是多一段叫 debrief 對照判定的提醒。非照片事實（職業／城市／寵物）與精度要再升級成分類器。

**Prevention**: `conversation_signals_test.ts` 鎖觸發／不觸發形狀與截 40 字去重；`prompt_test.ts` 鎖該行緊跟大頭照行且 game compact 不帶、否認句點名在事實基準行之後、沒觸發不注入、game 不注入；`agency_flag_off_equivalence_test.ts` golden 在本樹重印對拍（4 案 debrief messages＋telemetry 變、164 案只 telemetry、11 案錯誤路徑零位元差、`response`／`rpc` 全 179 案不變）。三輪原始卡片留在黑箱目錄 `results*.md`（未進版控）。


### [2026-09-08] AI 實戰練習室的她把巴黎鐵塔前的大頭照說成「淡水河邊拍的」

**Symptom**: 真機（iPhone，2026-09-08 19:49–19:52）與 Fiona（`practice_girl_023`，挑戰難度）對話：「你去過法國嗎」→「沒去過」；「可是你大頭照不是就是在巴黎艾菲爾鐵塔」→「那是淡水河邊拍的啦」；追問後「哈哈 被你發現了」；「所以巴黎好玩嗎」→「我沒去過怎麼知道好不好玩」。三句互相矛盾，使用者講的是對的反而被否定；升溫條 19→20→20 沒把這段當異常。

**Root Cause**: 照片從未進任何 prompt。`photoId` 只是找圖檔的編號（`buildGirlProfile()` 直接設成 `profileId`），`GirlSeed` 沒有任何描述照片內容的欄位，`prompt.ts` 全檔 grep `photo` 零命中，chat／hint／debrief／moments 四條 prompt 沒有一個字講她的大頭照長什麼樣，模型呼叫也是純文字不夾圖。三件事疊在一起就保證會編：(1) 缺資料；(2) 現實錨定把「你大頭照在巴黎」歸類成使用者單方面聲稱、不可當記憶（這條規則本身是對的，防假熟）；(3)「絕不捏造」只涵蓋時事／名人／事件，不涵蓋她自己的照片。100 張圖人工審計：與文字設定直接打架的 5 位（023 巴黎、078 香港、022 顧貓配吉娃娃、024／047 沒設寵物卻抱狗），其餘 95 張同樣沒有標準答案，「這張在哪拍的」「你那件外套」都會觸發同一機制。與 2026-08-28 星期五 bug 同病：模型答得出來的每一個硬事實都必須有 server 注入的來源。

**Fix**: `GirlSeed`／`PracticeGirlProfile` 新增 server-only 必填欄位 `photoScene`（100 位各一句 ≤ 50 字，只寫照片看得到的、地點只寫類型、不寫品牌檔名、不寫「她」；地標明確到不寫反而穿幫的寫成一段經歷：023「去年去巴黎上瑜珈進修課」、078「前陣子去香港玩」）。`buildProfilePrompt()` 在生活型態之後注入「你的大頭照（他看得到）：…被問到照片在哪拍、穿什麼、旁邊有什麼就照這個答；沒拍到的細節不硬編。他把你的照片講對了就承認，別為了防備說他看錯」，identityLine 列舉補「大頭照」；鐵則、身份防線、現實錨定一字不動。hint `profileToEvidence()` 與 `debriefProfileEvidence()` 各加一行「她的大頭照：…」（中文標籤，不擴 `visible_text_guard` 內部詞表）。moments 自拍分支改成「這一則會配上你自己的大頭照（photoScene）。那張是之前拍的，不是此刻現場」，不再把鐵塔寫成此刻所在。022 lifestyle「下班顧貓」改「下班顧狗」並重產 client catalog。`PRACTICE_PROMPT_POLICY_VERSION` 升 `2026-09-09.photo`。欄位不鏡像到 client（與 `professionPrompt` 同原則），不加 feature flag（同時間錨點／認識管道前例：缺的硬事實由 server 注入，重印 golden 作為刻意接受的 production 行為改動）。

**Prevention**: `practice_persona_test.ts`（併入 CI 白名單）鎖 100 筆非空、≤ 50 code units、不含檔名／`practice_girl`／`assets/`、不含「她」「妳」，並鎖 023 含巴黎、078 含公園與咖啡且不含香港（2026-09-09 換圖後更新）、022／024／047 含狗、053 含貓；換圖後另鎖 017 醫院與牙套、039 診所與候診座椅、068 抹茶蛋糕與冰拿鐵且不含台南、086 燒烤攤與小吃；`prompt_test.ts` 鎖兩個分支都注入該行且固定句長度不變；`moments_prompt_test.ts` 鎖自拍分支帶 photoScene 與「不是此刻現場」。行為 smoke（`tools/practice-behavior-smoke`）harness 改成可帶 `profileId` 組完整 profile prompt，新增 Fiona 三句、Natalie 養狗、未知細節不編店名五案。舊 session 不會自癒：現實錨定以「這段對話裡你自己最新說過的」為準，已經說過「沒去過」的場次會維持，驗收要開新場。

**Files**: `supabase/functions/practice-chat/practice_persona.ts`, `prompt.ts`, `hint.ts`, `moments_prompt.ts`, `practice_persona_test.ts`, `prompt_test.ts`, `index_test.ts`, `agency_flag_off_equivalence_test.ts`, `moments_prompt_test.ts`, `moments_memory_test.ts`, `lib/features/practice_chat/domain/entities/practice_girl_catalog.dart`, `tools/practice-behavior-smoke/`, `.github/workflows/flutter-ci.yml`

---

## 2026-08

### [2026-08-28] AI 實戰練習室的她把星期五說成禮拜三，還「特別去看了手機」

**Symptom**: 真機（iPhone，2026-08-28 星期五 09:00）練習中，使用者問「你不是8月28號星期五嗎」，她回「等等 你比我還清楚喔／我剛剛還特別去看了手機／今天是禮拜三啦／你是不是看錯了」。使用者講的是對的，反而被她糾正；同一場稍早她還順著「禮拜五」接過話，前後自相矛盾。

**Root Cause**: practice-chat 的 chat system prompt **從來沒有告訴模型今天是哪一天**。`time_context.ts` 算得出台北 `isoDate / hour / minute / weekday / isWeekend / dayPart`，但 handler 只拿 `dayPart` 與 `isWeekend` 去挑生活場景（`life_schedule.ts`），日期、星期、時刻一個都沒進 prompt。於是三件事疊在一起：

1. 模型沒有時鐘，被問到就只能編。
2. 唯一進得了 prompt 的絕對日期，是朋友圈記憶注入的貼文日期（`herRecentMoments` 的 `- 2026-08-26 早上：…`）。沒有「今天」當錨點時，最近一則貼文的日期就是模型能抓到的最新日期——貼文永遠在今天或今天之前，所以錯的方向是**系統性往前偏**（8/26 是禮拜三）。
3. `sceneContext` 還明講「如果對方問『在幹嘛』或聊到時間/行程，就照這個生活狀態自然回答」，而生活狀態只有「剛下班」這種模糊句，等於叫模型拿模糊素材去答硬事實。

沒有規則擋「捏造查證動作」，所以它補了一句「我剛剛還特別去看了手機」替錯答案背書；也沒有規則說「使用者講對時不准糾正」。hint 與 debrief 走同一條路：兩顆球與建議句都可能叫使用者去約一個已經過掉的日子。

**Fix**: server 是唯一時間真相源。`time_context.ts` 新增 `taipeiNowLabel()`，把台北「現在」攤成 `2026-08-28（星期五・平日）09:00 早上` 一行；handler 每趟請求只算一次 `taipeiTimeContextFor(requestNow)`，同一份餵給生活場景、貼文記憶窗與三條模型路徑。chat 注入 `nowContext` 區塊（唯一正確的現在／不准拿貼文或逐字稿裡的日期當今天／使用者講對時不准糾正／不准捏造「我剛剛看了手機」去撐不同答案／相對時間要跟錨點算得起來／沒人問就不主動報時），hint 與 debrief 注入同一個錨點的精簡版。`nowContext` 標籤同步進 `visible_text_guard` 的 `INTERNAL_VISIBLE_LABELS`（鐵則＝注入內部詞必同步擴可見輸出守門）；日期本身刻意不進表，她照實回答日期是對的行為。

**Prevention**: 模型答得出來的每一個「硬事實」都必須有 server 注入的來源；prompt 裡出現絕對日期（貼文記憶）卻沒有「今天」錨點，等於主動邀請模型拿它當今天。錨點放在 `sceneContext` **之前**：硬事實先落地，模糊的生活狀態才在它上面演。新增固定注入時，三個 prompt 預算上限要跟著加實測 bytes（chat +406、hint +126、debrief +85），不要讓預算測試悄悄不再涵蓋正式路徑。

**Validation**: `prompt_test.ts` 新增五條（chat 錨點欄位齊全、三種真機失敗模式的規則都在、錨點排在 sceneContext 前、省略 `timeContext` 時逐字不變、hint／debrief 各自吃到同一個錨點）；`time_context_test.ts` 新增 `taipeiNowLabel` 定寬／跨日／七時段七星期覆蓋；`visible_text_guard_test.ts` 新增標籤攔截與「她照實講日期不算外洩」不誤殺。`moments_memory_test.ts` 的 chat prompt 黃金雜湊維持不變（新欄位為 optional，缺席時逐字相同）。`time_context_test.ts` 併入 flutter-ci 的 Edge contract 測試名單。

**相關檔案**: `supabase/functions/practice-chat/time_context.ts`、`prompt.ts`、`hint.ts`、`handler.ts`、`visible_text_guard.ts`、`moments_memory.ts`、`moments_prompt.ts`、`.github/workflows/flutter-ci.yml`。

---

### [2026-08-27] 「新增對象」標題字體與其他頁不一致

**Symptom**: 真機（iPhone）上「新增對象」頁的 AppBar 標題，字體看起來比其他頁大、細，跟全 App 的標題語彙不同。

**Root Cause**: 該頁 AppBar 自己寫 `title: Text('新增對象', style: TextStyle(color: ...))`。`Text` 的 style 預設 `inherit: true`，只蓋掉顏色，字級／字重／字體家族仍繼承 AppBar 的預設 `titleTextStyle`。專案 `ThemeData` 從未設定 `AppBarTheme.titleTextStyle`，於是落回 Flutter 預設 `textTheme.titleLarge`——iOS 平台是 `Typography.whiteCupertino` 的 `.SF UI Display` **22 / w400**，而其他頁標題走 `brandAppBar` 的 **19 / w800**，其餘內文則是 `.SF UI Text`。同一個坑另外命中：對象詳情（兩處）、合併對象選擇、鍵盤設定、階段資產預覽（debug）。

**Fix**: 新增唯一字級檔 `AppTypography.appBarTitle`（19 / w800 / 白字，family 留 null 以吃平台預設）；`AppTheme.darkTheme` 綁 `appBarTheme.titleTextStyle`，讓任何沒自帶 style 的 AppBar 都不再落回 Flutter 預設；`brandAppBar` 改用同一顆並開放 `toolbarHeight`；新增對象頁改走 `brandAppBar`（保留 48 高度，維持「一頁裝完」），對象詳情兩處標題改用同一顆。

**Prevention**: `test/lint/app_bar_title_font_guard_test.dart` 守門兩件事——`AppBarTheme.titleTextStyle` 必須綁 `AppTypography.appBarTitle`；`lib/` 內 AppBar 的 `title` 不准手寫 `TextStyle(`（只蓋顏色、繼續繼承錯字體）。新增對象頁另有 widget 測試斷言標題字級／字重／family。

**相關檔案**: `lib/core/theme/app_typography.dart`、`lib/core/theme/app_theme.dart`、`lib/shared/widgets/brand/brand_kit.dart`、`lib/features/partner/presentation/screens/add_partner_screen.dart`、`lib/features/partner/presentation/screens/partner_detail_screen.dart`。

---

### [2026-08-13] 完整分析後端已完成，App 卻顯示無法再重試

**Symptom**: 真機已顯示部分串流分析，稍後卻出現「無法再重試，請重新分析」；同一筆 production run 實際已是 `done`、`final_result_json` 已儲存、Claude 成功且額度已扣。

**Root Cause**: Flutter 的 NDJSON 接收途中若拋出 `http.ClientException`，錯誤沒有轉成可恢復的 `NETWORK_ERROR`，notifier 因而把未知例外視為 terminal。Server 雖先持久化 final result 再送 `analysis.done`，舊 retry 入口只接受 `failed`，無法回放已完成結果；retry reservation 又維持 `status='failed'`，行動網路再次斷線時可能並行啟動另一個 Claude generation。

**Fix**: Client 捕捉 transport reset，最多兩次以同一個 `analysisRunId` 自動續接；Server 先讀 stream ledger，`final_result_json` 不論 status 都優先回放，pending／charged 只輪詢並送 heartbeat，只有已扣額且明確 failed 才能免扣額重跑。Retry RPC 在 reservation 時原子轉回 `charged` 作為 in-flight lease，並拒絕已有 final result 的 row；resume 尚未拿到推薦卡就逾時時仍保留 runId，手動重試不建立新 run。

**Prevention**: 串流付費流程必須把「model 完成」「結果持久化」「client 收到 done」視為三個獨立狀態；任何 response-lost recovery 都以 durable run id 與 DB ledger 為準。Retry claim 必須同時取得 in-flight lease，且 durable final result 永遠優先於可被較晚請求覆寫的 status。

**Validation**: 新增 transport reset、same-run reconnect、failed-status-with-result、retry-ready chain、pre-preview recovery timeout 與 DB retry lease 回歸測試；Flutter analyzer／全套測試、Analyze Edge contracts、Deno type-check 皆通過後才部署。獨立 Claude 主審與 GLM 反證專查 no-double-charge、競態與 retry bound。

**相關檔案**: `lib/features/analysis/data/services/analysis_service.dart`、`streaming_analyze_notifier.dart`、`supabase/functions/analyze-chat/index.ts`、`stream_handler.ts`、`stream_run_store.ts`、`supabase/migrations/20260813003000_stream_analysis_retry_lease.sql`。

---

## 2026-07

### [2026-07-22] 詳細特質與趨勢展開後捲動反覆橫跳、收不起來

**Symptom**: 對象詳情頁「詳細特質與趨勢」摺疊面板點開後，往上拉畫面反覆橫跳，面板完全收不起來，只能左上角上一頁退出（Eric 真機回報）。

**Root Cause**: 詳情頁 body 是 lazy `ListView`（children delegate），面板是 StatefulWidget 且展開狀態 `_expanded` 存在自己的 State、無 key 無 KeepAlive、又位於清單底部。展開後往上捲，面板滑出 viewport + cacheExtent（預設約 250px）被回收，State 銷毀、`_expanded` 歸零 → 重建時內容高度暴縮（traits＋雷達圖約 500px+）→ ListView 反覆做捲動 offset 修正（畫面橫跳）；修正期間每次 tap 都被 gesture arena 當成「停住捲動」吃掉，到不了 InkWell，於是收不起來。

**Fix**: 展開狀態上提到 `_PartnerDetailScreenState`（`_detailTraitsExpanded`），面板改為受控 StatelessWidget（`expanded` + `onToggle`）。回收重建後高度一致，不再觸發 offset 修正。

**Prevention**: lazy ListView／SliverList 內的摺疊、展開、tab 等會改變自身高度的本地 UI state，一律上提到頁面 State 或 provider，不得放在會被回收的子項 State 裡。widget test 要抓這類 bug 必須用貼近真機的小 surface（例如 400x800）；把 surface 撐高到整頁塞進單一 viewport（如 2400）永遠測不到回收路徑。

**Validation**: 新回歸測試 `partner_detail_expandable_recycle_test.dart`（400x800 逼出回收，先紅後綠：捲離回收前確認面板真的離場、捲回斷言仍為「收起」且可實際收合）；partner widget 目錄 157 測全過、`flutter analyze` 0 issue。commit `5a5e406a`。

**同類風險收尾**: 同頁 `CoachFollowUpSection` 也是 lazy ListView 內無保活的 stateful 子項——回收會丟 CoachSurface 輸入草稿／chip 高亮並重跑 auto-focus 排程（串流回覆在 provider 不受影響）。修＝section 掛 `AutomaticKeepAliveClientMixin` 整棵子樹保活；回歸測試同檔新增「打草稿→失焦→捲離→捲回草稿仍在」案（注意兩個坑：EditableText 有焦點時自帶 keep-alive、測試假資料太短會讓 section 留在 cacheExtent 內測不到回收，故需先失焦＋8 段對話墊高）。

**相關檔案**: `lib/features/partner/presentation/screens/partner_detail_screen.dart`、`lib/features/coach_follow_up/presentation/widgets/coach_follow_up_section.dart`、`test/widget/features/partner/partner_detail_expandable_recycle_test.dart`。

### [2026-07-19] AI 練習室 Debrief 語意複核反覆 503

**Symptom**: Essential 使用者在 AI 練習室結束後連續兩次拿不到教練拆解。第一輪 production telemetry 是 Claude reviewer malformed schema；補 provider schema 後，新的 Beginner smoke 又出現兩次 `semantic_fact_verification_rejected`，第三次 client 重送才成功。

**Root Cause**: 問題有兩層。Claude reviewer 原本沒有 provider-level JSON schema；更深層是 fact reject 只驗 verdict、缺 privacy-safe issue contract，且狀態機會對未修改 candidate 再投一票，三個 semantic call 也不夠完成 repair＋fresh verify。另有 prompt/schema/parser enum 漂移、repair 任意 nested key 可進 dynamic schema、semantic reject／deadline telemetry 誤分類。

**Fix**: Claude Debrief reviewer 改用 structured output；fact issue 固定為 surface-specific `kind/field/reasonCode`。Fact reject 後只准「完整 repair → 所有點名欄位實際變更 → fresh fact verify」，不能再用第二票覆蓋；Debrief semantic cap 3→4、總 provider cap 仍為 6，並共用 85 秒 deadline。Repair 遞迴鎖 canonical key shape，Hint 維持 prompt-only；fact／一般 semantic retry diagnosis 與 timeout telemetry 分流。

**Prevention**: Prompt、provider schema、parser 必須共用同一 enum helper；任何 model repair 在進入下一份 dynamic schema 前都要驗 exact nested key shape。高風險 AI recovery 必須用真 handler 跑滿 provider ledger，並測 reject 後未改欄位、錯 surface、deadline 在最後 verifier 前到期等對抗案例。

**Validation**: practice-chat Deno **934/934**；真 handler 跑滿 DeepSeek 3＋Claude 3＝6 calls，成功路徑 record 1／release 0；deadline 與失敗路徑皆不 record。三路獨立 review 最終 0 P0/P1/P2。production `practice-chat` v206 ACTIVE；現役版 fresh Standard 單次 2/2、Beginner assisted 1/1 與 replay／continuity 全 PASS，deploy window 後四筆 test-account telemetry 全 success、0 semantic reject。證據見 `docs/reviews/2026-07-19-practice-debrief-semantic-recovery-codex-review.md`。

**相關檔案**: `supabase/functions/practice-chat/semantic_quality.ts`、`handler.ts`、`telemetry.ts` 與對應測試。

### [2026-07-19] Analyze 1.8x 被當字數上限，stream 又把「併」球膨脹成逐句回覆

**Symptom**: quick／full prompt 把投入對等寫成「不超過最後一則訊息 1.8 倍」，對方連發後用「哈哈／嗯嗯」收尾時會錯把最後短句當長度基準；改看整輪後，active stream 又常把同一生活片段的背景、畫面、情緒與玩笑各拆一段，回覆完整但像客服逐條點名，缺少高手感。

**Root Cause**: 1.8x 的參考值被寫成硬字數公式，且錨定最近一則而非當前整輪。更深一層是 stream inventory 雖有 `接／併／略`，segment floor 卻把 `接` 和 `併` 都算成獨立球，還要求 selected style 不得比其他風格短；`併` 名義上是合併，實際上反而強迫多一段。full prompt 另有「連發 4 句通常 ≥3 段」的訊息數推論，同樣把訊息則數誤當球數。

**Fix**: 1.8x 統一改為整輪投入的節奏參考，不是上限、字數公式或目標；先保留自然、具體、有畫面、有張力的語氣，再去贅字。quick 首屏優先取 1–2 顆最高價值球；full／stream 先做語意分群，段數跟獨立 `接` 球走。`併` 只補同一球的背景，不增加 floor、不得獨占 segment；`略` 可用於純承接、重複或不需回覆的細節。新增同一生活片段 few-shot，以及 last-哈哈、多球同事件、真低投入三組合成 smoke corpus 與本機無 Docker runner。

**Prevention**: Prompt review 不能只 grep 1.8 字面；要連同 stream adapter、inventory disposition、segment floor 一起查。品質 smoke 同時要有「不能漏球」與「不能逐句回」兩個方向，並以整輪語意、段落形狀、壞字與壓力語氣檢核，不用字數倍率當 pass/fail。

**Validation**: 現行 App 固定走 stream；quick／full 只保留 rollback 相容，不能再稱為首屏主路徑。調整期用 local Sonnet 5 驗出並修正「併球膨脹」「未提供的第一次養寵物背景」「未來升遷被改成當天／第一天」「低投入 tease 逼對方安撫」等問題。最終固定 active-stream corpus 6 輪中，1.8x／整輪選球／段數／低壓形狀 6/6 通過；人工高手感 clean 4/6，兩個非 selected 備選仍各出現一次「課業」情境誤詞與捏造「我家那隻」的模型變異，故不得宣稱五風格品質全面安全。合成案例使用測試帳號、0 quota charge、未部署。`analyze-chat` Deno 全套 645/645。

**相關檔案**: `supabase/functions/analyze-chat/quick_prompt.ts`、`index.ts`、`stream_prompt.ts`、`ball_inventory.ts`、`tools/voice-benchmark/`、`tools/ocr-golden/bench_auth_proxy.ts`。

### [2026-07-19] Sonnet 5 付費五風格串流寫滿舊輸出上限而中斷

**Symptom**: Essential 真機分析跑約 42 秒後顯示串流中斷；同時 OCR 左右歸屬教學太快消失，分析頁的下滑提示點一次就消失，讓長對話看起來像停住。
**Root Cause**: 7/18 上線 Sonnet 5 後，付費五風格仍和 Free 兩風格共用 `3200` output token 上限。當日 8/8 筆非測試 Essential 串流都剛好輸出 3200 並以 `STREAM_MAX_TOKENS` 結束；短 smoke 沒碰到上限，所以未提早發現。這次失敗不是 client 網路 timeout。兩個提示則分別受短暫 timer 與一次性 overlay 控制，沒有跟真實 OCR／stream 狀態綁定。
**Fix**: 依回覆風格數決定 budget：Free 兩風格維持 3200，付費五風格提高到 6000；ai_logs 寫入真實 120 秒 timeout、3 次 provider attempt 與動態 budget。OCR 教學改為 650ms 後播放 3.6 秒，再留下靜態左右圖例；只有實際跨門檻滑動才視為學會。分析捷徑改為整段串流期間持續存在，點「跟到最新」會跳到目前輸出並自動跟隨，使用者往回滑即停止；失敗後仍可「查看中斷」與重試。
**Prevention**: 長內容、多風格 model migration 必須跑 production-shaped live contract，不得只用短 smoke；驗證 `analysis.done`、每個核心 reply style、token headroom、quota 與 telemetry。進度提示必須由工作狀態驅動，不能只靠固定秒數消失。
**Validation**: production `analyze-chat` v285 ACTIVE、`verify_jwt=false`。101 則訊息 Sonnet 5 live smoke 收到五種核心風格、`analysis.done`、0 error，使用 2546/6000（57.6% headroom），測試帳號扣款 0。Analyze Edge 643/643、相關 widget 69/69、OCR widget 28/28、Flutter 全套 2265 passed／4 skipped／0 failed、`flutter analyze` 0 issue；獨立 backend/UI 複查皆 APPROVE，0 blocking/P2。Practice v200／DeepSeek-first 未修改。
**Known Boundary**: 若連線在收到第一個 server event 前就完全中斷，client 仍可能拿不到 runId 以續接既有結果；這是另一個非阻擋的 lost-response 韌性工作，不是本次 3200-token 中斷的根因。
**相關檔案**: `supabase/functions/analyze-chat/index.ts`、`stream_budget.ts`、`tools/voice-benchmark/live_contract_smoke.ts`、`lib/features/analysis/presentation/screens/analysis_screen.dart`、`analysis_action_widgets.dart`、`screenshot_recognition_dialog.dart`。

### [2026-07-18] Sonnet 5 路由分裂、OCR 等待契約與舊模型方案文案

**Symptom**: Free Analyze 已是 Sonnet 5，但付費 Analyze、Opener、Free Coach／Follow-up、Keyboard 等路徑仍可能使用舊模型；兩張截圖曾在真機等待數分鐘後辨識失敗。方案頁同時把 Free 寫成「經濟型」、付費寫成「高階型 AI」，與實際統一路由矛盾。

**Root Cause**: 模型選擇散落於各 Edge branch，且部分 Sonnet 5 呼叫沒有一致處理 adaptive thinking、可見 text blocks、terminal stop reason 與整體 deadline。一般分析 client 的 transport retry 沒有以 durable requestId 為前提，server／client fence 也太接近，response 回程與 quota settlement 容易撞 timeout。OCR 狀態動畫本身只是一組本機 timer；它不會新增 provider call，先前那次 provider 失敗沒有足夠線上證據可歸因於動畫。

**Fix**: 除 Practice 外的客戶可見 Claude primary 全部固定 Sonnet 5；Practice 保持 DeepSeek-first。Analyze 的 4.6 → Haiku 僅限 timeout／429／5xx outage；refusal、max_tokens、context-window stop fail closed。OCR 維持一次使用者動作只打一個 provider request，Flutter 圖片 fence 130 秒／screen fence 135 秒；無 durable requestId 的一般分析不再背景重送。Coach 使用 75 秒整體 generation budget；Keyboard 使用 24 秒 request budget、20 秒 generation、4 秒 settlement reserve、30 秒 iOS client timeout與 45 秒 DB lease。方案頁改為三方案皆「最新模型」，付費差異回到額度、5 種風格與完整功能。

**Validation**: Edge 全套 Analyze 641／Coach 82／Follow-up 152／Keyboard 36／Practice 916，全部 0 failed；Flutter full 2,262 passed／4 skipped／0 failed，paywall 20 passed，`flutter analyze` 0 issue。Production `analyze-chat` v283、`coach-chat` v62、`coach-follow-up` v55、`keyboard-reply` v6 已部署，`practice-chat` 維持 v200。Live Opener／Quick／Coach／Follow-up 都回報 `claude-sonnet-5`；stream 16 events、1 recommendation、done、0 error；OCR 1／2／3 張分別約 15.6／22.8／26.2 秒，辨識 8／15／22 則，皆 `valid_chat`、Sonnet 5、0 retry。Keyboard DB contract 與 fresh→same-requestId replay 通過。

**Known Boundary**: Coach／Follow-up 尚無 durable requestId＋結果 replay，response 遺失後手動重試仍可能重複扣額；Coach／Follow-up／Keyboard 尚未寫入完整 Anthropic token usage，成本 dashboard 會低估。這兩項不阻擋 Build 334 dogfood，但不得宣稱 exactly-once 與成本觀測已完整。

**相關檔案**: `supabase/functions/analyze-chat/`、`supabase/functions/coach-chat/generation.ts`、`supabase/functions/coach-follow-up/generation.ts`、`supabase/functions/keyboard-reply/`、`lib/features/analysis/data/services/analysis_service.dart`、`lib/features/subscription/presentation/screens/paywall_screen.dart`。

### [2026-07-17] TestFlight Build 332 從舊 main 建置，整輪功能未進 binary

**Symptom**: Build 332 上傳成功且 CI 全綠，但真機看不到同日完成的 OCR 左右滑教學、OCR 等待狀態、浮動分析按鈕與分析中的下滑提示。

**Root Cause**: 21:30 的 `Release to App Stores` workflow 從 `main@1c4992be` 執行；當日功能仍在尚未合併的 `codex/launch-hardening-20260717`。Workflow 直接以 `github.run_number=332` 覆蓋 app build number，沒有驗證所選 ref 的 `pubspec.yaml` 是否也是 `1.0.1+332`，因此「舊程式＋新 build number」仍可成功上傳。另有一個獨立 client bug：長對話開始分析後仍符合浮動 CTA 顯示條件，舊判斷先渲染 disabled CTA，導致 2.1 秒下滑提示永遠被蓋掉。

**Fix**: 第一個完整 binary 改為 Build 333；先讓分析中提示優先於 idle CTA 並補 selector regression test，再合併 release branch 到 `main`。Release preflight 新增 source/version gate，要求所選 ref 的 `pubspec.yaml` 精確等於 `${APP_VERSION}+${GITHUB_RUN_NUMBER}`，不符即在建置與上傳前 fail closed。

**Prevention**: 不能再用「workflow 成功」推論 binary 含預期功能。每次 TestFlight release 必須同時記錄 ref、SHA、archive 版本，且 source version gate 必須先通過；真機回報缺少整批功能時先核對 binary SHA／release ref，再查 UI 個別條件。

**Validation**: GitHub run `29584191044` log 證實 Build 332=`main@1c4992be`；修正後 overlay tests 12/12、OCR／progress／analysis targeted tests 42/42、`flutter analyze` 0 issue、相關 Edge model／entitlement／score tests 78/78。

**相關檔案**: `.github/workflows/release.yml`、`pubspec.yaml`、`lib/features/analysis/presentation/screens/analysis_screen.dart`、`lib/features/analysis/presentation/widgets/analysis_action_widgets.dart`、`test/widget/features/analysis/analysis_action_widgets_test.dart`。

### [2026-07-16] 讀圖確認卡在正式分析前顯示英文分析摘要

**Symptom**: 使用者選完聊天截圖、尚未按「開始分析」，確認卡就出現英文段落，內容還提到餐廳與 Google Maps，容易誤以為正式分析已提前執行。

**Root Cause**: 選圖後會先呼叫免費 `recognizeOnly` 做 OCR 與左右辨識；後端 schema 範例的 `summary` 是英文自由文字，而 client 直接把該欄當確認卡標題顯示。Google Maps 網址與連結預覽雖然確實是我方泡泡，但既有 OCR 後處理沒有地圖分享類型，會把原始 URL 與 Google 制式英文預覽當成兩則普通聊天，正式分析因此收到重複雜訊。

**Fix**: 確認卡不再顯示模型自由生成的 `summary`，改用 client deterministic 文案「已讀取 N 則聊天內容，尚未開始分析」。後端再以 deterministic normalizer 把同一發話者相鄰的 Google Maps URL＋預覽收斂成單一 `[分享地點：店名]`；只有網址或無法安全取店名時保留泛稱 `[分享了 Google Maps 地點]`。OCR cache 升到 v6，避免 24 小時內重播舊結果。

**Prevention**: OCR 前置步驟的使用者可見標題不得直接使用模型自由文字。媒體預覽要保留語意、移除 URL／供應商 boilerplate；只處理 standalone Google Maps URL 或明確地圖預覽，一般網址、一般英文訊息及不同發話者不得合併。

**Validation**: 標題 helper 24/24；`analyze-chat` 全套 604/604；地圖 normalizer＋pipeline 接線與 index 79/79；Deno check、OCR cache version test、scoped Flutter analyze 均通過。

**相關檔案**: `lib/features/analysis/domain/services/screenshot_recognition_helper.dart`、`lib/features/analysis/presentation/screens/analysis_screen.dart`、`supabase/functions/analyze-chat/map_share_normalizer.ts`、`supabase/functions/analyze-chat/index.ts`、`lib/features/analysis/data/services/ocr_recognition_cache_service.dart`。

### [2026-07-16] 翻牌揭曉 2–5 秒出現細碎「西西簌簌」聲

**Symptom**: 角色圖鑑翻牌儀式開始後約 2–5 秒，配樂出現與揭牌儀式不搭的高頻細碎聲。

**Root Cause**: 有兩個獨立來源。2026-07-09 F1 的 reveal bed accent layer 本身帶寬頻顆粒噪聲，F2 已移除；
但 F2 只在 server 回傳成功、進入 reveal 後才播放。按下翻牌到 server 回傳前，production 仍以 0.22 音量無限重播
1.75 秒的 `practice_draw_waiting_loop.wav`，它的 shimmer 音色同樣會被聽成「西西簌簌」。因此 build 326 即使已正確
bundle F2，等待期約 2–5 秒的聲音仍完全不受 F2 影響。

**Fix**: F2 保留低頻與 C／G 揭牌音色，用 2100Hz 8th-order crossover 移除 reveal bed 的細碎高頻；F3 再把
waiting loop 從正式儀式退役：drawing 期間只保留視覺微動與一次性 whoosh，成功後才播放 F2 reveal bed。
`playWaitingLoop()`／`stopWaitingLoop()` 暫留介面相容，但 production 實作固定 no-op，避免其他呼叫點復活舊聲音。

**Prevention**: unit test 鎖定 F2 master SHA-256，widget test 鎖定 normal-motion drawing 也不得呼叫
`playWaitingLoop()`；音訊品質仍需真機聽感驗收。

**Validation**: build 326 = commit `63fe4c82`，同 SHA staging IPA 內 F2 SHA-256 與 source byte-for-byte 相同；
`audioplayers` 6.7.1 每個 app process 使用新 UUID temp cache，排除跨 TestFlight build 舊檔快取。F3 targeted
widget／unit tests 與 scoped analyze 通過（詳見修復 commit）。

**相關檔案**: `assets/audio/practice_draw/practice_draw_reveal_bed.mp3`、
`lib/features/practice_chat/presentation/widgets/practice_draw_ceremony.dart`、
`lib/features/practice_chat/presentation/widgets/practice_draw_audio_sfx.dart`、
`test/widget/features/practice_chat/practice_chat_screen_style_test.dart`。

### [2026-07-13] Game Hint 全線 503：typed-facts-v1 claim 抽取誤殺＋HINT_MAX_TOKENS 截斷

**Symptom**: typed-facts-v1（Edge v84）上線後 game hint 幾乎必 503（prod 連續 4 次）；ai_logs 呈現「attempt 1 provider_error（10–12 秒）→ failover Claude 後仍 schema_invalid」。

**Root Cause**（live probe 30 局實錘，證據＝scratchpad `hint-gate-probe/{report.md,out.json,replay-result.txt}`）:

- `hint_fact_ledger.ts` 的 venue/third_party regex 把忠實回呼對方原句的好輸出抽成「捏造事實」而 fail-closed 硬殺：「從沙發到冰箱**這段路**」「冰箱前**站**五分鐘」命中地名字尾；「保留退**路**」等抽象複合詞同型；third_party 人名 anchor 撈到「回她」「萬歲」「小測試」（動詞片語/感嘆詞），probe 中零真陽性。Claude 13/15 被守門拒（venue/third_party 合計 12/21）。
- `HINT_MAX_TOKENS=650` 下 DeepSeek game hint 47%（7/15）`finish_reason=length` JSON 收不完，`deepseek_max_tokens` 被 `classifyPracticeGenerationFailure` 歸成 provider_error → 誤導成網路問題。
- 既有守門殺對樣本有兩處是「垃圾 anchor 碰巧殺對」（「現的」「什麼」），不是真的認出捏造實體。

**Fix**（分層信心守門，fail-closed 只留給高信心捏造）:

- `HintFactClaim` 加 `confidence: "high" | "low"`；**low 絕不 throw**、只保留觀測。high 門檻＝(a) 聯絡方式（不變）；(b) 人名：引介語境（我朋友X/他叫X）或強人名形態（阿哲/小美/疊字/姓氏開頭/拉丁名）或泛稱（朋友/同事）；(c) venue：`isLikelyProperPlaceAnchor` 正向專名形態（stem≥2、非方位詞結尾、非量詞片語、無功能詞黏連、非抽象複合詞）。
- 支持判定升級為實體級模糊比對：`HintFactContext.sourceTexts`（turns＋factual evidence compact 正規化）substring＋同 domain 證據實體單向包含（輸出 ⊆ 證據）——回呼她原句的實體永遠不算捏造；反向（證據「台北」→ 輸出「台北市中山區」）仍殺。
- 真陽性改為正路殺出：asksPlace 直接回答補「我在Ｘ發現」與完整街道地址 pattern，取代垃圾 anchor 的巧合殺。
- `HINT_MAX_TOKENS` 650 → 1000（handler.ts）。
- telemetry：ai_logs `request_body.failureCodes[]` 記各 attempt error.message 第一段機器碼，`sanitizePracticeFailureCode` 白名單 `[a-z0-9_:.-]`＋截斷，中文/自由文字整筆拒收——下次守門誤殺不再躲在 schema_invalid 桶裡。

**Prevention**: 事實守門的 fail-closed 權力必須綁在「高信心抽取」上；regex 字尾/送收語境湊出來的候選一律 fail-open 只觀測。任何「殺對了」的守門測試要驗 anchor 是真實體，不接受垃圾 anchor 巧合殺。改 prompt/守門前先跑 probe corpus 回放。

**Validation（初版）**: probe out.json 21 個被拒樣本回放＝HIGH venue/third_party 候選 0、fact gate 21/21 放行；既有真陽性（傳給阿哲/跟朋友去/台北車站/陽明山/完整地址/LINE ID）全數仍殺；practice-chat Deno **850/850**（`--no-check`，handler.ts Timeout 型別警告為 HEAD 既有）。

**相關檔案**: `supabase/functions/practice-chat/hint_fact_ledger.ts`、`handler.ts`、`telemetry.ts`、對應 `_test.ts`。

**追記（2026-07-13 對抗審 R1）**：雙審抓到守門本身還有三處漏洞，已修並補紅測試：

- **P0（人名繞過）**：`looksLikeStrongPersonName` 正向強形 allowlist（暱稱/疊字/姓氏開頭/拉丁名）判第三方人名 HIGH，但中文口語提朋友多半只講名不講姓（嘉玲/雅婷/淑芬…），一般給定名全部落不進強形→永遠 LOW→送收/同行語境（跟X去/傳給X/X收到）的捏造人名永不 fail-closed。改回反向排除哲學：改用既有 `looksLikePersonName`（已含 pronoun/程度副詞/抽象名詞/動詞字尾排除）判 HIGH，只把 probe corpus 實錄的具體假陽性慣用語（萬歲/小測試/回她/回他/回你/回妳/建議/了你素材）加進小型排除清單落 LOW。`looksLikeStrongPersonName` 已刪除（無其他呼叫點）。
- **P1（asksPlace over-kill）**：新增的 `在X(?=發現|找到|喝到…)` pattern 沒限定 X 是地點名詞，把「在聊天過程中發現」「在等妳的時候看到」這種心情/動作句抓成 venue candidate 誤殺。加 `NON_PLACE_NARRATIVE_STATE_ANCHOR` 排除清單（過程中/聊天過程中/心裡/心中/剛剛/等X的時候等敘事階段詞），不確定就落放行不殺。
- **P2（telemetry 前綴收斂）**：`sanitizePracticeFailureCode` 先前只過 charset，靠呼叫點恰好安全。收斂成「必須以已知前綴或精確 `timeout` 開頭才收」（`claude_/deepseek_/hint_/debrief_/invalid_/practice_/unsupported_/schema_/timeout_/provider_/visible_` + exact `timeout`），不符前綴一律回 null 丟棄，不落盤；`timeoutsecret` / `timeout:secret` 明確拒收。

**Validation（R1 修復＋Codex takeover R2）**：practice-chat Deno **854/854**（`--no-check`）；targeted `hint_fact_ledger_test.ts` + `telemetry_test.ts` + `index_test.ts` **238/238**；24 個台灣常見給定名 × 3 語境（同行/傳給/收到）全數 fail-closed；沙發/發/給 greedy 隱憂 probe 只產 LOW 或不產 claim；asksPlace 敘事/狀態句（聊天過程中、等妳的時候、心裡、夢裡）全放行，真地點（信義區/台北車站/貓空站）仍 fail-closed。probe out.json 23 個 parse-phase 樣本回放，fact-ledger 相關（`unsupported_detail`/third-party name）throw 數 0（其餘 game_coaching_substance/not_grounded/l4_unsafe 等非本次改動範圍的既有守門仍照常運作）。Codex takeover verdict：**APPROVED（0 P0/P1/P2）**，部署仍需 Edge deploy。

**追記（2026-07-13 deploy smoke）**：Edge deploy 後 production smoke 顯示 Beginner Hint 已成功 generated，但 Debrief 連 3 次 503 retryable；ai_logs failureCodes 揭露根因＝DeepSeek `deepseek_max_tokens`、Claude failover `debrief_hint_assessment_missing`。補同型修法：`DEBRIEF_MAX_TOKENS` 800→1200，並把 `hintAssessment` 改成最外層 hidden-only hard JSON contract（不可省略、不可放進 card，server 驗證後移除）。本地驗證：targeted prompt/index/telemetry **279/279**，practice-chat 全套 **854/854**（`--no-check`）。

**追加（2026-07-13 Codex takeover third fix）**: 第二輪 production smoke 已不再是 `debrief_hint_assessment_missing`，而是卡在 `debrief_hint_assessment_revision_required`：Debrief 會把使用者 exact 套用過的 Hint 當成問題，或在對方接球／延續但未明確拒絕時反轉策略。修法不是放寬 guard，而是把 invariant 寫硬：`exact` Hint 後若她有接球且沒有拒絕／糾正，`hintAssessment` 必須 `preserved`；可見欄位只能寫下一步，不能檢討 Hint。本次也補強 retry repair reason，讓修補請求明確要求「不得檢討 Hint」。驗證：`deno fmt --check` 4 檔、`git diff --check -- . ':!pubspec.lock' ':!.gstack'`、`deno test --allow-env --allow-read --no-check supabase/functions/practice-chat` = **854/854 passed**。後續需 deploy Edge 並重跑 production generated-only smoke。

**追加（2026-07-13 Codex takeover fourth fix）**: 第三修 deploy 後 production smoke 仍卡 `debrief_hint_assessment_revision_required`；prompt-only 約束不足，模型會在 hidden `hintAssessment.verdict="preserved"` 的同一張卡裡，於可見 summary/watchouts/Game 拆盤繼續批評已套用且被對方接住的 Hint。修法仍維持 fail-closed：只有 generated Debrief 路徑、hidden verdict 明確 preserved、`revisedEvidenceQuote=null`、且可由逐字稿找到 Hint 後第一則 AI 回覆時，才 deterministic repair 可見拆盤，把內容改成「她有接住 → 下一步補生活畫面／追問」；repair 後仍重跑 `assertHintAssessment`、route guard、generated-quality guard。缺 hidden assessment、策略反轉、或無法 grounding 仍 503 retryable，不落 fallback 卡。本地 review 另補 Game breakdown repair：每個拆盤欄位都要帶 post-Hint AI quote 錨點，且文案必須通過 Game phase/variable/failure/invite role guard。第一次 deploy 後 smoke 仍顯示 `debrief_hint_assessment_revision_required`，原因是 production 模型還可能把反轉藏在 `suggestedLine`/`gameBreakdown.nextFirstLine` 或其他 strategy-bearing 欄位；補強後 `cardContradictsHintStrategy` 也會觸發 repair，並同步改寫可貼句與 Game 下一句，避免 direct invite/咖啡邀約覆蓋 preserved build Hint。驗證：`debrief_card_test.ts` 69/69、`index_test.ts` 197/197、practice-chat 全套 **855/855**（`--no-check`），`deno fmt --check` 4 檔與 `git diff --check -- . ':!pubspec.lock' ':!.gstack'` 全綠。

**追加（2026-07-13 Codex takeover fifth fix）**: 第四修 deploy smoke 後 Beginner Hint/Debrief 已 generated，但 Game Hint 在「她問哪家咖啡店」場景連續 503；ai_logs 顯示 DeepSeek 多為 `deepseek_timeout`，Claude failover 後被 `hint_quality_invalid_unsupported_detail:world:venue:located_at` 或 `hint_quality_invalid_pure_questions` 擋下。根因是 Game Hint prompt 少了「未提供店名/地點不能捏造」紅線，模型被問哪家時容易編店名；另一方面 asksPlace typed-facts 對「那家/那間/店名沒記」這種未命名店家承接過度保守，會誤殺正確的不捏造回答。修法：Hint provider timeout 12s→18s（用等待時間換較低 503/failover 率）；Game/Beginner 共用未提供店名、地點、共同經歷別捏造規則；fact ledger 只放行逐字稿已有「一家店/那家店/那間店」時的未命名 venue carryover，具體店名、地址、地標仍 fail-closed。驗證：`deno fmt --check` 6 檔、`git diff --check -- . ':!pubspec.lock' ':!.gstack'`、practice-chat 全套 **857/857**（`--no-check`）全綠；仍需 Edge deploy 後跑 production generated-only smoke 作最終 dogfood safe 依據。

**追加（2026-07-13 final semantic redesign）**: deploy smoke 再揭露兩個同根問題：hidden reviewer strategy 能把「精神快關機」等推測帶進 Debrief；Game Hint 的 full reviewer 又必須產完整 strategies JSON，造成 `semantic_adjudication_invalid_strategy`、repair 無法驗證與 timeout，正式點擊連三次 503。最終解不是再補 regex，而是刪除 semantic result 的整個 strategies 介面：模型只修 `warmUp/steady/coaching`，server 依逐字稿、角色資料與 Game ledger 建 authoritative decision；legacy／捏造／stale reviewer strategies 都無法進 response 或 Debrief。Hint reviewer cap 4,000→1,800、generation 18s→24s、semantic 24s，client 90s→115s；被直接問時先回答／表態，兩案不得只問。最終 Edge Deno **914/914**、Flutter controller **174/174**，`practice-chat` 已部署。Production smoke：Beginner＋Game 正式 Hint 皆第一次成功、replay stable、`fallbackUsed=false`；Game 在 DeepSeek timeout 後由 Claude 62.7s 完成，整體 PASS。Game Debrief 曾一次 fact-verifier 503，same requestId 重試成功，屬 fail-closed 保守拒絕而非罐頭成功。審查：`docs/reviews/2026-07-13-practice-semantic-quality-pipeline-codex-review.md`。

### [2026-07-11] Beginner／Game Hint 與 Debrief 把降級罐頭當成功結果

**Symptom**: TestFlight 點 Game Hint 後會看到「妳剛說的那個點我有記住…」等一眼可辨識的萬用句；賽後 Debrief 又可能批評剛才的 Hint、給出與當時策略相反的「下次可以這樣說」，Game 拆盤欄位也會只剩空泛術語。Beginner 與 Game 都受影響。

**Root Cause**:

- provider timeout／格式失敗後會建立 deterministic fallback，並把它當成功快照 replay、扣費與計次。
- 品質檢查只看整張卡是否某處碰到逐字稿；一個具體欄位可替其他萬用欄位洗白，短句／emoji 也有 fail-open 邊界。
- Hint 的逐選項策略沒有成為 Debrief 的權威 lineage；Debrief 只靠 prompt 自己重判，能在沒有 Hint 後新證據時改口。
- client 只暫存 requestId，成功 envelope／套用的 Hint lineage 在 crash、重啟與 A→B→A 切場時不完整。

**Fix**:

- Hint 與 Debrief 統一改成 DeepSeek 12 秒，失敗再由 Claude 12 秒修復；兩者都失敗或品質閘拒絕時只回 retryable error，**不落 fallback 快照、不扣費、不計次**。
- Beginner／Game 共用黃金教練 rubric；每個 Hint 選項、Debrief 可貼句與 Game 拆盤五欄都必須各自引用真實逐字稿素材，並拒絕既知罐頭、萬用 meta 句及策略／可貼句衝突。
- server 為每個 Hint 選項保存 decision；Debrief 只接受 server resolve 的權威 decision。若要改策略，必須標記 `revised`、逐字引用 Hint 送出後她的新回覆，並在可見拆解中呈現該證據。
- 新 migration 以 generated-only CHECK、bounded Debrief ledger、owner token fence 與成功落檔同交易計次保護 replay／late worker；client 在 billable HTTP 前持久化 requestId，保存完整成功 envelope 與 applied-Hint lineage。

**Prevention**: AI fallback 不可再偽裝成成功內容。新增任何可見 AI 欄位時，要逐欄通過 grounding／canned／internal-label guard；涉及 Hint→Debrief 判斷時必須沿用 server lineage，不可只靠第二份 prompt 猜回去。migration 只能目標式套用，Edge 先部署並等舊 worker drain，禁止 `supabase db push`。

**Validation**: practice-chat Deno **746/746**；migration/source＋PGlite／真 PostgreSQL **17/17**；Flutter practice-chat unit＋widget **516/516**；changed TS check/fmt/lint、scoped Flutter analyze/format、`git diff --check` 全綠。高風險雙審與部署證據見 `docs/reviews/2026-07-11-practice-generated-only-codex-review.md`。

### [2026-07-04] blocking spinner 下的無界 await＝2.1(b) 無限轉圈同族（5 處）

**Symptom**: paywall 購買成功後、恢復購買（paywall＋settings 兩入口）、取消降級同步（paywall＋settings）、分析頁訂閱刷新——只要 RevenueCat/後端卡住，全螢幕 overlay、不可關閉 dialog 或「同步中…」按鈕就永遠不退場。Apple 2026-05-27 以 2.1(b) 拒審過同型問題；Codex V-2 對抗審 R1–R3 每輪掃出一處。

**Root Cause**: 呼叫 `subscriptionProvider.notifier` 的網路方法（`refresh` / `restorePurchases` / `clearPendingDowngradeMetadata` / `syncWithRevenueCat` / `ensureServerEntitlementSyncedForAnalysis`）時只包 try/catch 不加 `.timeout()`——例外有出口、卡住沒有。且購買成功後的 refresh 失敗會被外層 catch 誤報「訂閱處理失敗」（錢已扣卻報失敗）。

**Fix**: `f01d4474`＋`870069d3`＋`8697832b`＋`9d71673b`。原則：StoreKit 類 45s、狀態同步類 20s；**成功結果的呈現絕不依賴後續 refresh 成敗**（best-effort＋debugPrint）；timeout 不動 tier state。

**預防**: 凡在 `_isXxx = true` 的 loading state 或 blocking dialog 下 await 網路呼叫，一律 `.timeout()`＋明確逾時文案；TDD 用 `Completer().future` 模擬 hang、`tester.pump(逾時+1s)` 驗 spinner 退場（範例見 paywall/settings widget test 的 hang 測試群）。不掛 blocking UI 的 await 可不修（Codex R4 複核成立）。

---

## 2026-06

### [2026-06-28] 新手 Hint 失敗只顯示通用錯誤

**Symptom**: TestFlight AI 實戰練習室新手模式按 Hint 後，畫面只顯示「提示暫時產生失敗，等一下再試」，沒有出現提示內容，也無法判斷是等待 AI 回覆、後端尚未部署，或真的生成失敗。

**Root Cause**: Flutter `requestHint` 只特別處理 `practice_hint_in_flight`，其餘 backend gate / validation code 都折成通用錯誤；API service 對 5xx 也丟掉 response body 的 `error` code。Edge handler 遇到 hint RPC/migration 尚未存在時，會回一般 500 `session_state_failed`，真機無法分辨部署未完成。

**Fix**: 保留 5xx response 的 hint error code；controller 將 `invalid_hint_*` / `practice_session_not_started` / `practice_hint_beginner_only` / `practice_hint_not_ready` 轉成明確文案；Edge handler 對缺少 hint RPC 的 schema-cache 錯誤回 `503 practice_hint_not_ready`。

**Validation**:

- `flutter test test/unit/features/practice_chat/data/services/practice_chat_api_service_test.dart test/unit/features/practice_chat/data/providers/practice_chat_controller_test.dart`
- `flutter analyze lib/features/practice_chat/data/services/practice_chat_api_service.dart lib/features/practice_chat/data/providers/practice_chat_providers.dart test/unit/features/practice_chat/data/services/practice_chat_api_service_test.dart test/unit/features/practice_chat/data/providers/practice_chat_controller_test.dart`
- `deno test --allow-read --allow-env --allow-net=127.0.0.1 supabase/functions/practice-chat`
- `deno check supabase/functions/practice-chat/handler.ts`

### [2026-06-24] AI 實戰練習室本地紀錄缺少續聊、刪除與扣費提示

**Symptom**: 使用者進 AI 實戰練習室後，看不到首次扣費時機；未完成練習離開再回來會開新場；最近練習只能看回顧，不能刪除。

**Root Cause**: Practice chat local repository 只有 save/recent/get，沒有 delete；畫面每次進場都建立新 controller，未從 local-only Hive session seed 狀態；歷史 sheet 原本是 read-only review list，且扣費語意只顯示剩餘回覆數。

**Fix**: controller 支援從未拆解 session 恢復，provider 進場自動載入最近未拆解場次；最近練習列可續聊/待拆解/已拆解並支援本機刪除；空狀態與底部列明確寫「首次 AI 回覆成功才扣 1 則，進來或送出失敗不扣，教練拆解不另扣」。

**Validation**:

- `flutter test test/unit/features/practice_chat test/widget/features/practice_chat/practice_chat_screen_style_test.dart`
- `flutter analyze`

### [2026-06-15] 升級後「重新分析完整回覆」仍被 pending 我說擋住

**Symptom**: Free 分析後升級到 paid，點「重新分析完整回覆」仍顯示「已記錄你剛剛說的內容，先不預測她可能怎麼回」，看起來像夥伴升級後還不能用完整回覆。

**Root Cause**: paid reply refresh 直接重用 `_runAnalysis()` 的完整對話路徑；若分析後使用者又補了一則「我說」，pending-outgoing guard 會在 entitlement/streaming 前早退。refresh 本意是重跑「上一輪已分析 slice」取得 paid replies，不應把後續 pending 我說納入。

**Fix**: `_refreshPremiumReplies()` 以 `lastAnalyzedMessageCount` 截出上一輪 slice，允許此路徑略過 pending guard；streaming state 額外攜帶 `analyzedMessageCount`，讓完成/重掛載持久化仍把 pending 訊息留在未分析狀態。

**Validation**:

- `flutter test test/widget/features/analysis/analysis_screen_hydration_test.dart`
- `dart analyze lib/features/analysis/presentation/screens/analysis_screen.dart lib/features/analysis/data/notifiers/streaming_analyze_notifier.dart test/widget/features/analysis/analysis_screen_hydration_test.dart`

### [2026-06-13] replySegments cap 3→5 改了 prompt＋server 卻漏改 Flutter client
**Symptom**: 對方連發多球時 app 最多只顯示 3 段分段回覆；模型照新標準出 4-5 段被靜默剪掉。

**Root Cause**: `c3f3ac6`（方案二件1 D1）把球判準 cap 放寬 3→5，同步了 prompt 與 server `sanitizeReplySegments`，但 client `_parseReplySegments` 的 `.take(3)` 漏改——同一條契約常數活在三處（prompt 文字、server sanitize、client parse），沒有單點。

**Fix**: `991f202` client `.take(3)`→`.take(5)`＋鎖 5 段的單元測試。

**預防**: 改任何 AI 輸出契約的數量/形狀上限時，grep 三處：`index.ts` prompt 字樣、`post_process.ts` sanitize、`analysis_models.dart` parse。測試端 `index_test.ts` 已有 prompt cap 錨，client 端現在也有 5 段錨。

**相關檔案**: `lib/features/analysis/domain/entities/analysis_models.dart`、`supabase/functions/analyze-chat/post_process.ts`

### [2026-06-09] Coach 0 quota showed generic failure and clarification had no hard cap
**Symptom**:

- Free user with `今日剩餘 0/15` asked Coach 1:1 and saw `這題教練沒接住`, even though the real condition was quota exhaustion.
- Coach card copy said clarification would not deduct quota, but there was no explicit cap, creating confusion about whether users could clarify indefinitely.

**Root Cause**:

- Flutter mapped `CoachChatQuotaExceededException` to the generic Coach failure notice instead of quota/paywall copy.
- `coach-chat` prompt/client flow relied on model behavior for no-charge clarification, without a shared policy constant across client and Edge.
- Edge quota preflight always assumed cost `1`, so it could block a bounded no-charge clarification before the model had a chance to return `clarifyingQuestion`.

**Fix**:

- Added Coach-specific quota error title/message/action so daily/monthly exhaustion opens the upgrade path instead of showing generic failure.
- Added a shared 3-turn no-charge clarification cap in Flutter and Edge policy; the 4th clarification attempt is sent/forced as a formal answer.
- `coach-chat` prompt and fallback copy now state `免費釐清最多 3 次`; formal `coachAnswer` still deducts one quota and remains gated by the user's actual tier.
- Edge preflight allows only bounded no-charge clarification attempts; formal answer deduction still re-checks quota and returns 429 if exhausted.

**Validation**:

- `flutter test --no-pub test/unit/features/coach_chat/data/services/coach_chat_api_service_test.dart test/unit/features/coach_chat/data/providers/coach_chat_providers_test.dart test/unit/features/coach_chat/presentation/coach_chat_card_error_copy_test.dart`
- `flutter analyze --no-pub lib/features/coach_chat/data/services/coach_chat_api_service.dart lib/features/coach_chat/data/providers/coach_chat_providers.dart lib/features/coach_chat/presentation/widgets/coach_chat_card.dart test/unit/features/coach_chat/data/services/coach_chat_api_service_test.dart test/unit/features/coach_chat/data/providers/coach_chat_providers_test.dart test/unit/features/coach_chat/presentation/coach_chat_card_error_copy_test.dart`
- `deno test --allow-read --allow-env supabase/functions/coach-chat/clarification_policy_test.ts supabase/functions/coach-chat/generation_test.ts supabase/functions/coach-chat/index_test.ts supabase/functions/coach-chat/prompts_test.ts supabase/functions/coach-chat/quality_smoke_test.ts`
- `deno check supabase/functions/coach-chat/index.ts supabase/functions/coach-chat/generation.ts supabase/functions/coach-chat/prompts.ts supabase/functions/coach-chat/clarification_policy.ts`

**Review note**: 3-turn cap is enforced for normal authenticated app flow from client session turns plus Edge validation. It is not yet a durable server-side anti-abuse counter across forged requests/new sessions; CC should review whether that is required before launch.

### [2026-06-09] Free quota / opener / screenshot P1 hardening after CC review
**Symptom**:

- Streaming quota exhaustion could show raw English `Daily limit exceeded` / `Monthly limit exceeded`.
- Free opener API responses still contained paid opener styles if called directly; client UI filtered them, but the server contract did not.
- Opener quota exhaustion opened the paywall without awaiting return, tier refresh, or clearing the Free error state.
- Client and Edge allowed 900KB per screenshot, but the Edge total image cap and raw request body guard could still reject three maximum-size screenshots.

**Root Cause**:

- Quota exception source messages were English, and streaming failure state displayed the exception message directly.
- Opener entitlement was enforced at Flutter cache/UI boundaries, not at the Edge response boundary before quota deduction.
- Opener paywall navigation used fire-and-forget `context.push('/paywall')`.
- Image validation mixed decoded-byte limits with the raw base64 request-body guard.

**Fix**:

- Localized daily/monthly quota exception messages at the source and added a streaming failure regression test.
- Filtered opener payloads by server-side `allowedFeatures` before quota deduction; no allowed style returns a no-charge retryable error.
- Added opener paywall return sync/refresh behavior and clears quota errors only after premium unlock.
- Raised opener total image cap to `MAX_IMAGE_BYTES * 3` and request body guard to 4MB so three 900KB screenshots reach validation.

**Validation**:

- `flutter test --no-pub test/unit/features/analysis/data/services/analysis_service_analyze_modes_test.dart test/unit/features/analysis/data/notifiers/streaming_analyze_notifier_test.dart test/unit/features/opener/presentation/opening_rescue_handoff_location_test.dart test/unit/features/opener/data/services/opener_service_test.dart`
- `flutter analyze --no-pub lib/features/analysis/data/services/analysis_service.dart lib/features/opener/presentation/screens/opening_rescue_screen.dart test/unit/features/analysis/data/services/analysis_service_analyze_modes_test.dart test/unit/features/analysis/data/notifiers/streaming_analyze_notifier_test.dart test/unit/features/opener/presentation/opening_rescue_handoff_location_test.dart`
- `deno test --allow-read supabase/functions/analyze-chat/index_test.ts`
- `deno check supabase/functions/analyze-chat/index.ts supabase/functions/analyze-chat/opener_image_validation.ts`

### [2026-06-09] Opener result allowed accidental second generation
**Symptom**:

- After opener generation completed, the screen still showed active generate / regenerate entry points.
- A user could tap again on the same generated result and potentially spend quota on another request.
- The copy confirmation snackbar used a dark bottom bar that obscured the lower opener guidance card.

**Root Cause**:

- The opener screen disabled generation only while `_isGenerating` was true.
- `_result != null` was not treated as a generated-result lock state, and the result section kept a direct `_generate()` regenerate button.
- Copy feedback used the default bottom snackbar style with a dark background.

**Fix**:

- Added opener UI guardrails so an existing result disables generation and `_generate()` returns before quota checks if a result already exists.
- Replaced the no-confirm regenerate button with copy explaining that changing the input clears the result before a new generation.
- Changed copy feedback to a light floating snackbar that tells the user to paste the opener and come back after she replies.

**Validation**:

- `flutter test --no-pub test/unit/features/opener/data/services/opener_service_test.dart test/unit/features/opener/data/services/opener_result_cache_service_test.dart test/unit/features/opener/presentation/opening_rescue_handoff_location_test.dart`
- `flutter analyze --no-pub`
- `git diff --check`

### [2026-06-09] Free opener handoff could carry locked opener copy
**Symptom**:

- Free user saw only one unlocked opener in the opener UI, but continuing into `開始分析對話` could seed a locked paid opener style from the cached five-style result.

**Root Cause**:

- Opener generation stores the full `OpenerResult` locally for paid upsell/display.
- The handoff/cache boundary did not reduce that result to the user's entitlement before saving latest / marking a partner draft continued.
- If downstream seed logic read a full cached result under an uncertain or stale subscription state, locked opener copy could be used as the first outgoing message.

**Fix**:

- Added `OpenerResult.visibleForAccess()` so Free-visible results contain only `extend` and drop locked recommendation reasons.
- Handoff save and partner-draft continued paths now persist the entitlement-visible result.
- New conversation seeding treats non-premium state as Free and reads from the visible result.

**Validation**:

- `flutter test --no-pub test/unit/features/opener/data/services/opener_service_test.dart test/unit/features/opener/data/services/opener_result_cache_service_test.dart test/unit/features/opener/presentation/opening_rescue_handoff_location_test.dart test/widget/screens/new_conversation_screen_test.dart test/widget/features/conversation/new_conversation_sheet_screenshot_test.dart`
- `flutter analyze --no-pub`

### [2026-06-06] Essential user still gets Free quota / one reply style
**Symptom**:

- Partner's TestFlight app showed Essential in the paywall and RevenueCat diagnostics, but analysis still returned one reply style.
- Video showed `Daily limit exceeded` while the paywall showed Essential with `105/120` daily remaining. The used count was 15, exactly the Free daily cap, so `analyze-chat` was still gating from the server-side Free subscription row.

**Root Cause**:

- Production Supabase secrets did not include `REVENUECAT_IOS_API_KEY`.
- Without that server RevenueCat key, `sync-subscription` cannot confirm and persist a paid tier, and `analyze-chat` cannot refresh a stale Free row when the client sends paid hints.
- The client could therefore display RevenueCat SDK paid state while Edge Functions still enforced Free quota.

**Fix**:

- Add the missing `REVENUECAT_IOS_API_KEY` Supabase secret before relying on paid entitlement rescue.
- Hardened client startup / restore paths so a Free user is not locally promoted to paid unless server sync confirms the paid tier.
- Added `analyze-chat` quota logs for expected tier, effective tier, and RevenueCat hint presence.
- Added a Supabase secret preflight to Edge deploy and App Store/TestFlight release workflows so missing production secrets fail before dogfood.

**Validation**:

- `flutter test --no-pub test/unit/features/subscription/data/subscription_state_package_test.dart`
- `flutter test --no-pub test/unit/features/analysis/data/services/analysis_service_two_stage_test.dart`
- `deno check supabase/functions/analyze-chat/index.ts`
- `flutter analyze --no-pub`
- `powershell -ExecutionPolicy Bypass -File tools/preflight/check-supabase-secrets.ps1 -ProjectRef fcmwrmwdoqiqdnbisdpg`

### [2026-06-06] TestFlight update/logout-login still shows Free
**Symptom**:

- Eric tested `main@ad83963`; TestFlight still showed Free.
- Logging out of Supabase and logging back into the same account still showed Free, so the previous local paid snapshot guard did not cover the RevenueCat identity boundary.

**Root Cause**:

- The app configured RevenueCat without a Supabase user id at startup, creating an anonymous App User ID before `logIn(user.id)`.
- Supabase sign-out also called native `Purchases.logOut()`, which generates a new anonymous RevenueCat App User ID. If a purchase or alias is attached to an anonymous id, later login can see Free under the custom Supabase id.
- This matches RevenueCat's documented identity behavior: avoiding anonymous ids requires configuring with a custom App User ID and not calling SDK logout for custom-ID-only flows.

**Fix**:

- RevenueCat initialization now accepts and uses the current Supabase user id when a session exists at cold start.
- Supabase sign-out no longer triggers native RevenueCat `logOut()`; account switching is handled by the next `RevenueCat.logIn(newUserId)`.
- Existing startup `syncPurchases()` paid rescue and paid snapshot guard remain in place.

**Validation**:

- `flutter test --no-pub test/unit/services/revenuecat_service_identity_test.dart`
- `flutter test --no-pub test/unit/features/subscription/data/subscription_state_package_test.dart`
- `flutter test --no-pub test/unit/services/usage_service_subscription_snapshot_test.dart`
- `flutter analyze --no-pub`

### [2026-06-06] Subscription still Free after RevenueCat identity guard
**Symptom**:

- Eric tested after `main@b164802`; the app still displayed Free.
- At this point the issue is no longer diagnosable from UI tier alone; we need to know whether RevenueCat CustomerInfo, Supabase subscription state, or local UI/cache is the layer returning Free.
- After build `238` / `6c07c49`, diagnostics showed the first Free state was a TestFlight sandbox expiration: RevenueCat identity matched the Supabase user and was not anonymous, but active subscriptions / entitlements were empty and the latest expiration was already in the past.
- After repurchase, RevenueCat and the app both returned Essential, but the app subscription metadata still showed the old `renewsAt` timestamp while RevenueCat had a new active expiration.

**Investigation Step**:

- Added a TestFlight-visible subscription diagnostic copy action in Settings.
- Diagnostic includes app version / Git SHA, Supabase user id, UI subscription state, local usage snapshot, RevenueCat appUserID, anonymous flag, active subscriptions, active entitlements, inferred RC tier, and expiration metadata.
- CI build commands now pass `GIT_SHA` via `--dart-define`, so dogfood can verify the installed build commit.
- Updated `sync-subscription` to persist and return the latest active RevenueCat expiration date when RevenueCat confirms a paid tier, instead of leaving `subscriptions.expires_at` stale.

**Validation**:

- `deno test --allow-env --allow-net supabase/functions/sync-subscription/revenuecat_expiration_test.ts supabase/functions/sync-subscription/usage_reset_test.ts supabase/functions/sync-subscription/revenuecat_identity_test.ts`
- `flutter test --no-pub test/unit/services/revenuecat_service_identity_test.dart`
- `flutter test --no-pub test/unit/features/subscription/data/subscription_state_package_test.dart`
- `flutter test --no-pub test/unit/services/usage_service_subscription_snapshot_test.dart`
- `flutter analyze --no-pub`

### [2026-06-06] TestFlight 更新後付費用戶退回 Free 並少 5 種回覆

**症狀**:

- Eric / 夥伴多次在 TestFlight 點「更新」後打開 App，已購買 Starter / Essential 仍顯示 Free。
- App 被判定 Free 後，`analyze-chat` 串流只拿到 Free allowed reply style，造成 5 種回覆/詳細報告看起來缺失。

**Root Cause**:

- 本機 usage cache 只有單一 `subscription_tier` key；任何一次 DB/RevenueCat transient Free sync 都可能覆寫掉 paid cache，下一次啟動沒有可信 paid snapshot 可恢復。
- Analyze Chat client 沒像 opener 一樣帶 `expectedTier` / RevenueCat app user id，後端在 DB 暫時 Free 時只能按 Free tier 產生回覆。

**修正**:

- 新增 per-user `last_known_paid_*` snapshot；同帳號且未過期時，transient Free cache write 不能洗掉 Starter / Essential。換帳號與 authoritative expired Free 會清掉 guard。
- 分析請求 quick/full/stream 與 legacy analyze path 都會在本機知道 paid 時送 `expectedTier`，並盡量附 RevenueCat app user id，讓後端可校正 stale DB Free。
- 補啟動 paid rescue：若舊版已把本機洗成 Free，新版啟動仍為 Free 時會背景同步 App Store receipt / RevenueCat cache；只有 RevenueCat 確認 paid 才升回 Starter / Essential。

**驗證**:

- `flutter test --no-pub test/unit/services/usage_service_subscription_snapshot_test.dart`
- `flutter test --no-pub test/unit/features/subscription/data/subscription_state_package_test.dart`
- `flutter test --no-pub test/unit/features/analysis/data/services/analysis_service_two_stage_test.dart`
- `flutter analyze --no-pub`

### [2026-06-05] TestFlight 上傳階段缺 Ruby gem 依賴

**症狀**:

- `Release to App Stores #229` 的 `release-ios` job 失敗，`release-android` 未執行。
- iOS tests、簽名、archive、IPA build 都成功；失敗發生在最後 `Upload to TestFlight`。

**Root Cause**:

- Workflow 直接用 `gem install fastlane` 安裝 fastlane。
- GitHub macOS runner 上的 fastlane / google APIs 依賴鏈啟動時需要 `multi_json >= 1.14.1`，但該 gem 沒有被安裝，導致 fastlane 尚未開始上傳就因 `Gem::MissingSpecError` 中止。

**修復**:

- 在 iOS / Android release job 的 `Install Fastlane` 步驟先明確安裝 `multi_json >= 1.14.1`，再安裝 fastlane。
- 同步補 Android release job，避免之後 Android 內測上傳遇到同一個 Ruby gem 缺依賴。

**驗證**:

- GitHub Actions run `27002131036` job log confirmed failure at `Upload to TestFlight`: `Could not find 'multi_json' (>= 1.14.1)`.
- `git diff --check`

### [2026-06-05] TestFlight 更新後付費方案暫時掉回 Free

**症狀**:

- Eric / Bruce 在 TestFlight 更新新版後，打開 App 常看到 Starter / Essential 退回 Free。
- 這會讓付費功能與額度判斷看起來失效；正式上架後若發生，屬於 P0 付費權益事故。

**Root Cause**:

- `SubscriptionNotifier` 啟動初始 state 固定是 `SubscriptionState(isLoading: true)`，但該 state 的預設 tier 是 `free`，所以 App 更新或 provider 重建時會先用 Free 顯示。
- `_loadSubscription()` 從 DB / RevenueCat 載入期間，如果 DB row 是 Free、RevenueCat 暫時回 Free/空 entitlement，會覆蓋本地上次已同步的 paid snapshot。
- `_loadSubscription()` catch path 也會建立新的預設 `SubscriptionState`，讓暫時性載入錯誤直接呈現 Free。

**修正**:

- provider 建立時從 `UsageService` 本地 subscription snapshot hydrate 初始 state；上次是 Essential / Starter 就先以 paid + loading 顯示，不再先閃 Free。
- 啟動 tier resolution 改成：DB / RevenueCat 有任一 paid 就用 paid；兩邊暫時都 Free 時，保留本地 paid snapshot，除非 server `expires_at` 已明確過期。
- `_loadSubscription()` 失敗時保留現有 state 的 tier / quota，只更新 loading/error，不再建立預設 Free state。

**驗證**:

- `flutter test test/unit/features/subscription/data/subscription_state_package_test.dart test/unit/services/subscription_tier_helper_test.dart`
- `flutter analyze lib/features/subscription/data/providers/subscription_providers.dart test/unit/features/subscription/data/subscription_state_package_test.dart`
- `flutter test --no-pub test/widget/screens/paywall_screen_test.dart test/widget/screens/settings_screen_test.dart`
- `deno test supabase/functions/sync-subscription/usage_reset_test.ts supabase/functions/sync-subscription/revenuecat_identity_test.ts`
- `git diff --check`

### [2026-06-05] 草稿潤飾跑不出結果

**症狀**:

- Dogfood 草稿潤飾送出後沒有產出可用的「優化後草稿」。
- 前端會收到成功以外的錯誤，或結果內沒有 `optimizedMessage.optimized`，導致使用者只看到失敗提示。

**Root Cause**:

- `optimize_message` 雖然是輕量草稿修句功能，但 Edge legacy path 仍使用完整 `SYSTEM_PROMPT`，模型同時被要求完整分析報告與 `optimizedMessage`。
- Text-only legacy token budget 對草稿潤飾仍落在一般分析分支，輸出負擔過高時容易解析失敗、截斷，或沒有穩定回 `optimizedMessage`。
- post-process 也沒有把 `optimize_message` 視為輕量模式，可能在只有 optimized payload 時補不必要的分析欄位。

**修復**:

- 新增 `OPTIMIZE_MESSAGE_PROMPT`，只要求回傳 `optimizedMessage` 窄 JSON。
- 新增 `OPTIMIZE_MESSAGE_MAX_TOKENS = 700`，初次與 parse-retry 都使用草稿潤飾專用 output budget。
- legacy post-process 將 `optimize_message` 視同 `my_message` 輕量模式，不補完整分析欄位。

**驗證**:

- `deno test --allow-read supabase/functions/analyze-chat/index_test.ts supabase/functions/analyze-chat/post_process_test.ts supabase/functions/analyze-chat/server_guardrails_test.ts`
- `flutter test --no-pub test/unit/entities/analysis_models_test.dart test/unit/services/analysis_service_test.dart test/unit/features/analysis/data/services/analysis_service_two_stage_test.dart`
- `deno fmt --check supabase/functions/analyze-chat/index.ts supabase/functions/analyze-chat/index_test.ts`

### [2026-06-05] Edge Function deploy 解析 Supabase CLI latest 被 rate limit

**症狀**:

- 手動觸發 `Deploy Edge Function` 在 `Setup Supabase CLI` 步驟失敗，後續 `Link Supabase Project` / `Deploy Edge Functions` 全部 skipped。
- Job log 顯示 `Failed to resolve latest Supabase CLI release: rate limit exceeded`。

**Root Cause**:

- Workflow 使用 `supabase/setup-cli@v1` + `version: latest`，每次 deploy 都要查 GitHub release 最新版本；GitHub Actions runner 偶發撞到 unauthenticated release API rate limit。
- `setup-cli@v1` 也出現 Node.js 20 deprecation warning。

**修復**:

- 改用 `supabase/setup-cli@v2`。
- 將 Supabase CLI pin 到 `2.105.0`，避免每次 deploy 解析 `latest`。

**驗證**:

- GitHub Actions run `26969144383` job log confirmed failure stopped at Setup Supabase CLI before deploy.
- `git diff --check`

### [2026-06-05] 完整分析串流失敗缺少 retry metadata

**症狀**:

- Dogfood 夥伴偶發看到「串流分析缺少完整結果，請重新分析。」或「無法再重試」，但另一支手機同時間可成功完成分析。
- 失敗畫面會保留部分串流段落，代表主流程已產生內容，但收尾或重試路徑未穩定完成。

**Root Cause**:

- 本地最新 stream reframer/handler 已會合成 `finalResult` 或將缺結果轉成 retryable error；截圖較像 live Edge 仍在舊版或部署未完成。
- stream branch 的 `markFailed` 只寫入 ledger，沒有把 `MAX_STREAM_RETRIES - retry_count` 回填到即將送出的 `analysis.error.retriesRemaining`，前端只能用 fallback 猜剩餘次數，容易讓重試狀態和 server ledger 不一致。

**修復**:

- stream 失敗寫入 `analysis_stream_runs` 後，使用回傳 row 的 `retry_count` 計算 `retriesRemaining` 並附回 `analysis.error`。
- 新增 stream branch 測試，鎖住失敗事件必須由 ledger 回報剩餘 retry slot。

**驗證**:

- `deno test --allow-read supabase/functions/analyze-chat/reframer_test.ts supabase/functions/analyze-chat/stream_handler_test.ts supabase/functions/analyze-chat/stream_branch_test.ts`
- `flutter test --no-pub test/unit/features/analysis/data/services/analysis_service_two_stage_test.dart test/unit/features/analysis/data/notifiers/two_stage_analyze_notifier_test.dart`
- `deno fmt --check supabase/functions/analyze-chat/index.ts supabase/functions/analyze-chat/stream_branch_test.ts`
- `git diff --check`

### [2026-06-05] 完整分析串流仍漏 allowed reply styles

**症狀**:

- 部署 guardrail 後，dogfood 仍偶發看到 `Streaming analysis ended before every allowed reply style was generated.`。
- 這代表 server 已成功擋下 incomplete result，但模型仍有機率在五種回覆未全部生成前結束。

**Root Cause**:

- Stream prompt 同時要求五種 `analysis.reply_option`、深入段落、以及 `analysis.done.finalResult.replies/replyOptions` 再次包含所有 style，造成五種回覆被重複輸出，token 與遵循負擔偏高。
- `STREAM_ANALYZE_MAX_TOKENS = 2200` 對 paid 五種 style + legacy-compatible result 邊界太緊，模型偶發省略 style 或提前 done。

**修復**:

- Prompt 改成五種回覆必須先透過 `analysis.reply_option` 事件完成；`finalResult` 保持 compact，不再重複完整五種 `replyOptions`。
- 明確要求 optional report sections 可以縮短，但不能省略 required `analysis.reply_option`。
- Stream output budget 從 `2200` 提到 `3200`，只影響 stream path。

**驗證**:

- `deno test --allow-read supabase/functions/analyze-chat/stream_prompt_test.ts supabase/functions/analyze-chat/reframer_test.ts supabase/functions/analyze-chat/stream_handler_test.ts supabase/functions/analyze-chat/stream_branch_test.ts`

### [2026-06-04] 完整分析等待狀態遮擋與工程文案外露

**症狀**:

- 完整分析串流等待中，底部「建立這段對話 / 補訊息」輸入區仍固定顯示，遮住分析進度與下方內容。
- 等待中的「心理訊號」段落偶發顯示 raw JSON，例如 `{"subtext":...,"qualificationSignal":false}`。
- 推薦回覆的引用標籤顯示英文 schema key `recommended`，看起來像工程文案。

**Root Cause**:

- `AnalysisScreen` 在 `_isAnalyzing` 時仍回傳完整手動訊息 composer。
- `AnalysisStreamContent._stringify` 對不含 `title/message/body/summary/suggestion` 的 map 直接 `jsonEncode`，且沒有處理字串形式的 JSON。
- `ReplySegment.displayLabel` 直接使用模型 label，未本地化穩定 schema key。

**修復**:

- 完整分析跑動期間收起底部 composer，分析完成後再恢復原本入口。
- stream report section 將常見 structured payload 轉成短中文行，並解析 stringified JSON，避免 raw JSON 外露。
- `recommended/quote/quoted/source` 顯示為「引用對方」，`selected` 顯示為「推薦接法」。

**驗證**:

- `flutter test --no-pub test/unit/features/analysis/data/services/analysis_service_two_stage_test.dart`
- `flutter test --no-pub test/unit/entities/analysis_models_test.dart`
- `flutter test --no-pub test/widget/features/analysis/analysis_screen_hydration_test.dart`
- `flutter analyze --no-pub lib/features/analysis/data/services/analysis_service.dart lib/features/analysis/domain/entities/analysis_models.dart lib/features/analysis/presentation/screens/analysis_screen.dart test/unit/features/analysis/data/services/analysis_service_two_stage_test.dart test/unit/entities/analysis_models_test.dart test/widget/features/analysis/analysis_screen_hydration_test.dart`
- analysis 相關 135 個 unit/widget tests

### [2026-06-04] 完整分析串流少四種回覆

**症狀**:

- 最新 build dogfood 多次測試完整分析串流時，paid 應有五種回覆，但結果常只剩單一推薦回覆，少了其餘四種 style。

**Root Cause**:

- 串流 reframer 只要求有扣費錨點與 completion anchor，沒有在 `analysis.done` 前驗證目前 tier 允許的 reply styles 是否都到齊。
- Shared post-process 只保證回覆非空並做 entitlement filter，不保證 paid tier 的五種回覆完整，因此 partial stream 會被存成成功結果。
- Stream path 仍沿用 legacy full 的 `1536` output token 上限，但串流要額外輸出 decision / recommendation / reply_option / finalResult，讓模型更容易省略 fan-out。
- Client parser 只用 `finalResult.replies` 產生回覆卡片；當 stream final result 的 `replyOptions` 已有五種、但 `replies` 只保留 selected style 時，Flutter UI 仍只顯示單一卡片。

**修正**:

- `stream_prompt` 依 active tier 限定 allowed reply styles，明確要求每個 allowed style 都要有 `analysis.reply_option`，且 `finalResult.replies/replyOptions` 必須齊全。
- `reframer` 在 done 前檢查 required styles；paid 缺四種會回 `STREAM_INCOMPLETE_REPLY_OPTIONS` 並保留 retry path，不再把 partial result 當成功。
- `reframer` 過濾 tier 外的 `analysis.reply_option`，並拒絕 tier 外 selected style，避免 Free 串流中途外洩付費 style。
- Stream Claude output budget 改用 `STREAM_ANALYZE_MAX_TOKENS = 2200`，只影響 stream path，不動 quota/扣費順序。
- `AnalysisResult.fromJson` 保留既有 `replies`，只在缺 style 時從 `replyOptions.copyText` 補回，並讓推薦 fallback 使用補齊後的回覆 map。

**驗證**:

- `deno test --allow-read supabase/functions/analyze-chat`
- `flutter test --no-pub test/unit/services/analysis_service_test.dart`
- `flutter test --no-pub test/unit/services/analysis_telemetry_guardrail_helper_test.dart test/unit/services/analysis_service_test.dart test/unit/entities/analysis_models_test.dart test/unit/features/analysis/domain/entities/quick_analysis_result_test.dart test/unit/features/analysis/domain/coach/learning_link_resolver_test.dart test/unit/features/analysis/domain/coach/coach_action_policy_test.dart test/unit/features/analysis/data/services/analysis_service_two_stage_test.dart test/unit/features/analysis/data/services/analysis_hint_service_test.dart test/unit/features/analysis/data/notifiers/two_stage_analyze_notifier_test.dart`
- `flutter analyze --no-pub lib/features/analysis/domain/entities/analysis_models.dart test/unit/services/analysis_service_test.dart`

## 2026-05

### [2026-05-29] 問名字後的 AI 建議被教練卡誤判太長

**症狀**:

- 使用者採用 AI 建議回「hi! 怎麼稱呼你？」後，對方回「Amy」。
- 使用者再採用 AI 建議「Amy 好呀😊 最近在忙什麼？」後，完整分析的「本回合怎麼接」卻提示「這次回得有點長」，看起來像 VibeSync 自己否定自己的建議。

**Root Cause**:

- `CoachActionPolicy._userOverextendedReply` 只用最新我方回覆與對方上一句的字數比例判斷 1.8x。
- 對方上一句是姓名這類極短資訊時，正常寒暄也會超過 1.8x，且 policy 不知道上一句是 AI 建議產生，因此出現自我矛盾。

**修復**:

- 若上一輪我方訊息是在問稱呼/名字，且對方回覆是短回答，只對一小段自然寒暄放寬「回得剛剛好」長度懲罰；若使用者接超長段落仍會提醒精簡。
- 「回得剛剛好」文案改成前瞻式提醒，不再直接說「這次回得有點長」。

**驗證**:

- `flutter test test/unit/features/analysis/domain/coach/coach_action_policy_test.dart`
- `flutter test test/widget/screens/analysis_screen_test.dart`
- `flutter analyze lib/features/analysis/domain/coach lib/features/analysis/presentation/screens/analysis_screen.dart`
- `git diff --check`

### [2026-05-14] 開場救星付費用戶被 Free quota 擋住

**症狀**:

- Settings 顯示 Essential 月繳與 800/120 額度，但開場救星回 429，payload 顯示 `monthlyLimit: 30`、`dailyLimit: 15`。
- 同一輪 dogfood 也發現開場救星會帶出上一個對象的舊結果，以及同名對象合併多跳一層選擇頁。

**Root Cause**:

- `analyze-chat` 只用 Supabase `user.id` 去 RevenueCat 查 subscriber。TestFlight/RevenueCat 可能把 active entitlement 掛在 `originalAppUserId` 或 alias，導致 Edge Function 補 tier 失敗，沿用 DB 內舊 Free quota。
- 開場救星結果用全域 latest cache 自動 restore，沒有跟目前輸入或對象 scope 綁定。
- 同名對象 banner 的 CTA 仍導到舊 merge route，而不是直接執行明確的同名合併。

**修復**:

- opener client 傳 `expectedTier` 與 `revenueCatAppUserId`；Edge Function 仍只在 RevenueCat 驗證到 paid entitlement 後才提升 DB tier。
- `analyze-chat` quota refresh 改為依序查 RevenueCat app user id 與 Supabase user id，避免 alias/匿名 ID 對不上時誤用 Free quota。
- 新開場頁不再自動 restore 全域 latest result；更換截圖、文字或來源會清掉舊結果，避免跨對象殘留。
- 同名對象「立即合併」直接 merge newer duplicate into older partner，成功後 dismiss banner。

**驗證**:

- `flutter test test/unit/features/opener/data/services/opener_service_test.dart test/widget/features/partner/same_name_banner_test.dart`
- `deno test --allow-read supabase/functions/analyze-chat/index_test.ts`

**後續 UX 收斂（2026-05-14）**:

- 開場結果從單筆 latest cache 升級為最多 10 筆本機加密草稿，只存 AI 結果與輸入摘要，不存原始截圖。
- 開場頁不再自動恢復舊結果；使用者要主動點「最近開場草稿 / 回看」，避免 A 對象結果遺留到 B 對象。
- 從草稿接續到新對話前會把目前草稿設成 handoff source，避免 `latest` 被其他對象覆蓋。
- 驗證：`flutter test test/unit/features/opener/data/services/opener_result_cache_service_test.dart`、`flutter analyze`。

### [2026-05-12] 開場救星同圖偶發格式異常 502

**症狀**:

- Essential 月繳與 Essential 季繳用同一組交友軟體截圖生成開場時，一台成功、一台回 `開場產生格式異常` / 502。
- 錯誤 payload 顯示 `shouldChargeQuota: false`，代表 quota 沒被扣，但使用者會誤以為方案或帳號權限壞掉。

**Root Cause**:

- 開場救星 prompt 在 5 種開場、profileAnalysis、pioneerPlan 都變完整後，原本 `max_tokens: 1024` 偶爾不足，Claude 可能回傳被截斷或帶說明的 JSON。
- opener 解析器只做一次 `parseJsonObjectFromText`，沒有走既有 `repairJson` 或格式修復重試；因此同圖會因模型輸出長短差異出現偶發 502。

**修復**:

- opener 輸出 token 提升到 1800，降低 schema 截斷率。
- `parseJsonObjectFromText` 增加 `repairJson(candidate)` 嘗試，先補齊常見缺括號/尾逗號。
- 新增 `repairMalformedOpenerPayload`：初次格式不合時，用 Sonnet 做一次「只修 JSON 格式」的 repair pass；成功才扣原本 opener quota，不額外扣用戶額度。
- opener 有圖片時強制 Sonnet，符合「有圖片時所有層走 Sonnet」穩定基線。

**驗證**:

- `deno check supabase/functions/analyze-chat/index.ts`
- `deno test --allow-read supabase/functions/analyze-chat/index_test.ts supabase/functions/analyze-chat/opener_prompt_test.ts`

### [2026-05-11] Paywall 月繳選項誤送季繳商品

**症狀**:

- Free 升 Starter 後，再點月繳升級時，系統購買 sheet 顯示成季繳商品。
- 這是 P0 誤購風險，因為 UI 選項與實際送進 RevenueCat/StoreKit 的商品不一致。

**Root Cause**:

- Paywall package 對應使用 `text.contains('month')` 這類 fuzzy matching。
- RevenueCat 的 `PackageType.threeMonth` 轉成文字後也包含 `month`，導致季繳 package 可能被月繳 getter 吃到。
- `_resolvedSelectedOption` 在 selected option 尚未 ready 時會立即解析成第一個 available option，存在同一幀 UI 選月繳、purchase 使用 fallback 商品的風險。

**修復**:

- 訂閱商品對應改成先用 exact product id 白名單，再用 `PackageType.monthly/threeMonth` 與 `P1M/P3M` 精準判斷。
- 月繳判斷明確排除 `threeMonth/P3M/quarterly`；季繳判斷明確排除 `monthly/P1M`。
- Paywall 不再用 fallback option 直接購買；目前選項未 ready 時先禁用，等 UI 明確切到 fallback 後才可按。
- 補測試覆蓋 Offering packages 與 direct StoreProduct 的四產品 mapping，並防 threeMonth 被月繳誤吃。

**驗證**:

- `flutter test test/unit/features/subscription/data/subscription_state_package_test.dart`
- `flutter test test/widget/screens/paywall_screen_test.dart`
- `flutter test test/unit/services/subscription_tier_helper_test.dart`
- `flutter analyze`

### [2026-05-11] 付費用戶更新後退回 Free，升級/恢復購買卡在同步

**症狀**:

- TestFlight 更新後，已購買 Essential/Starter 的用戶可能顯示為 Free，分析額度被 Free quota 擋住。
- Paywall 按升級 Starter 可能停在「正在同步方案資訊」，恢復購買後也沒有把 tier 同步回來。

**Root Cause**:

- App 端 RevenueCat SDK 可能能讀到付費訂閱，但 `sync-subscription` 只用 Supabase `user.id` 查 RevenueCat；若訂閱仍掛在 RevenueCat 原始/匿名 appUserId 或 alias 尚未穩定，Server 會查到 free，導致 Supabase `subscriptions` 仍是 free。
- Staging/Firebase build 傳入 `REVENUECAT_SANDBOX_KEY`，但 AppConfig 沒讀這個 key，可能造成 offerings/package 取不到而購買按鈕卡住。

**修復**:

- App 登入/購買/恢復/同步時帶上 RevenueCat `originalAppUserId`，Edge Function 同時查 Supabase user id 與 RevenueCat appUserId。
- Edge Function 遇到 client 期望 paid、DB/RevenueCat 都未確認 paid 時回 409，不再把疑似付費同步失敗誤寫成 free。
- AppConfig 對 RevenueCat key 做 public SDK key guard；只接受 `appl_` key，其他 server/API key 一律 fallback 到 iOS public key。
- Paywall package 對應不再只靠 product id 字串，同時讀 RevenueCat package id、package type、`P1M/P3M` 訂閱週期與 title，避免 offerings 已載入但方案卡仍判定 package 為空。
- Paywall 新增 direct StoreKit product fallback：若 RevenueCat Offerings 為空或未回 packages，App 會改用 `getProducts()` 直接抓新舊 iOS product id，仍可顯示價格並購買。
- App 端 RevenueCat SDK key 現在只接受 `appl_` public SDK key；GitHub App build 不再把 `REVENUECAT_PROD_KEY/SANDBOX_KEY` server key 塞進 Flutter，避免購買時 `Invalid API Key`。

**驗證**:

- `flutter analyze`
- `flutter test test/unit/features/subscription/data/subscription_state_package_test.dart`
- `deno check supabase/functions/sync-subscription/index.ts`
- `deno test supabase/functions/sync-subscription/usage_reset_test.ts supabase/functions/sync-subscription/revenuecat_identity_test.ts`

### [2026-05-09] 開場救星返回後結果遺失
**症狀**:

- 新對話進入開場救星，成功分析並扣額度後，如果使用者按上一頁離開，再回來就看不到剛才的開場結果。
- 這會造成「已付費/已扣額度，但成果消失」的體驗落差。

**Root Cause**:

- `OpeningRescueScreen` 只把 `OpenerResult` 放在頁面 state `_result`，route pop 後 widget dispose，結果沒有任何本機保存。

**修復**:

- `OpenerResult` 補 `toJson/fromJson`。
- 新增 `OpenerResultCacheService`，把最近一次開場結果寫入既有 encrypted Hive `settingsBox`。
- 開場救星頁 init 時自動恢復最近一次結果；成功分析後先保存，再更新畫面。

**驗證**:

- `flutter analyze lib/features/opener/data/services/opener_service.dart lib/features/opener/data/services/opener_result_cache_service.dart lib/features/opener/presentation/screens/opening_rescue_screen.dart`
- `flutter test test/unit/features/opener/data/services/opener_service_test.dart test/unit/features/opener/data/services/opener_result_cache_service_test.dart`

**影響檔案**:

- `lib/features/opener/data/services/opener_service.dart`
- `lib/features/opener/data/services/opener_result_cache_service.dart`
- `lib/features/opener/presentation/screens/opening_rescue_screen.dart`
- `test/unit/features/opener/data/services/opener_result_cache_service_test.dart`

### [2026-05-09] 付費功能門檻與額度表不一致
**症狀**:

- Free 使用者可能在「我的報告」看到付費報表入口，與產品設定的 Starter/Essential 限制不一致。
- 草稿潤飾器在 UI 上可被非 Essential 使用者觸發，後端也沒有獨立擋 `optimize_message`。
- 舊 DB helper `check_and_reset_usage` 仍保留 Essential 1000/月、150/日，和目前定價 800/月、120/日不一致。

**Root Cause**:

- 方案調整後，主要 Edge quota 與 App constants 已更新，但舊 DB helper 與部分 UI gate 沒有同步收斂。
- `healthCheck` 是 Essential 專屬，但 App 端仍可能保留舊分析快取，降級後若未 gate 會污染複製內容或 Coach context。

**修復**:

- Free 的「我的報告」改成 Starter 解鎖卡。
- 草稿潤飾器改為 Essential-only：App 端先擋並導 Paywall，Edge Function 對 `optimize_message` 回 `FEATURE_NOT_AVAILABLE`。
- Health Check 顯示、複製與 Coach snapshot 全部加 Essential gate。
- 修正 initial schema，並新增 migration 讓既有 DB 的 `check_and_reset_usage` 對齊 30/15、300/50、800/120。

**驗證**:

- `flutter analyze`
- `flutter test test/unit/services/subscription_tier_helper_test.dart test/unit/features/opener/data/services/opener_service_test.dart test/widget/widgets/analysis_preview_dialog_test.dart test/widget/screens/paywall_screen_test.dart test/widget/screens/settings_screen_test.dart`
- `deno test --allow-read supabase/functions/_shared/quota_test.ts supabase/functions/sync-subscription/usage_reset_test.ts supabase/functions/analyze-chat/index_test.ts`
- `deno check supabase/functions/analyze-chat/index.ts supabase/functions/sync-subscription/index.ts supabase/functions/revenuecat-webhook/index.ts`

**相關檔案**:

- `lib/features/analysis/presentation/screens/analysis_screen.dart`
- `lib/features/report/presentation/screens/my_report_screen.dart`
- `supabase/functions/analyze-chat/index.ts`
- `supabase/migrations/00001_initial_schema.sql`
- `supabase/migrations/20260509_fix_check_and_reset_usage_limits.sql`

### [2026-05-08] 本回合練習卡忽略具體生活話題
**症狀**:

- 對方明確丟出「在家追劇 看絕命毒師」這類可延展話題時，分析頁仍顯示泛用的「互動品質觀察」。
- 文案反覆出現「先別下定論」「練觀察」，和當下對話不夠貼合。

**Root Cause**:

- `CoachActionPolicy` 的 fallback 只看熱度與 GAME stage。
- opening 階段沒有讀最後一則對方訊息的生活話題訊號，導致具體 topic hook 也掉到 fitCheck。

**修復**:

- 新增最後一則對方訊息的 concrete topic hook 偵測。
- 追劇、電影、音樂、運動、餐廳等可延展生活話題改顯示「接住生活話題」。
- 收斂 fitCheck fallback 文案，避免一直重複「先別下定論」。

**驗證**:

- `flutter test test/unit/features/analysis/domain/coach/coach_action_policy_test.dart`
- `flutter analyze`

**相關檔案**:

- `lib/features/analysis/domain/coach/coach_action_policy.dart`
- `test/unit/features/analysis/domain/coach/coach_action_policy_test.dart`

### [2026-05-07] 對象卡備註重複累積
**症狀**:

- 對象詳情卡的「備註」會把每次分析擷取到的 `targetProfile.notes` 逐行串起來。
- 同一個觀察，例如「喜歡測試對方反應」「對教父牛排有興趣但用忙拒絕邀約」「可能需要更多信任建立」，會在卡片裡重複出現多次。
- 使用者看起來像記憶很亂，而不是 AI 有統整過同一個對象。

**Root Cause**:

- `Partner.aggregateOver()` 對 interests / traits 有 recency ranking + dedupe + cap，但 notes 只是把所有 snapshot notes 依時間串接。
- 每段對話重新分析時，AI 會穩定抽到相似備註，舊邏輯沒有 exact dedupe、near-duplicate collapse，也沒有顯示上限。

**修復**:

- 新增 `unionNotes` 聚合規則：先選最新 notes、去掉完全重複和近似重複，再保留最多 8 條。
- 顯示仍維持時間線順序，避免卡片讀起來像倒序碎片。
- 新增 regression tests 覆蓋 exact duplicate、near duplicate、latest-8 cap。

**驗證**:

- `flutter test test/unit/entities/partner_aggregates_test.dart`
- `flutter test test/unit/features/coach_chat test/unit/entities/partner_aggregates_test.dart`
- `flutter analyze`

**相關檔案**:

- `lib/features/partner/domain/extensions/partner_aggregates.dart`
- `test/unit/entities/partner_aggregates_test.dart`

### [2026-05-06] userDraft 優化改掉使用者真正想表達的主題

**症狀**:

- 夥伴在「我有想說的，幫我優化」輸入「感覺你潛水很厲害」。
- 上方對話脈絡裡，對方上一句是「你有在健身嗎」。
- AI 優化後輸出「有在勤，但不算很勤勞。你是規律運動派？」這類健身回答，沒有保留使用者真正想表達的潛水稱讚。

**Root Cause**:

1. `userDraft` prompt 只寫「根據以上原則優化」，並把 1.8x 法則綁到「她最後一則訊息長度」。
2. Prompt 沒明確定義 userDraft 是使用者主要意圖，導致模型把「幫我優化」誤解成「幫我回答她上一句」。
3. 對話脈絡權重過高，蓋掉了使用者輸入本身的主題、稱讚對象與互動意圖。

**修復**:

1. 在 `SYSTEM_PROMPT` 的用戶訊息優化段落新增「語義保真規則」。
2. 明確要求 userDraft 的核心對象、主題、稱讚 / 邀約 / 界線意圖必須保留。
3. 明確限制對話脈絡只能調整語氣、長度、禮貌程度與接續感，不得把 userDraft 改寫成回答對方最後一題。
4. 新增「優化品質規則」：幫我優化必須真的把原句變得更口語、更順、更有情緒溫度、更好接球，而不是照抄、摘要、評論或改成另一個意圖。
5. 在 runtime 追加的 `User Draft To Optimize` 區塊補上英文 optimization contract，避免模型把 draft 當成 vague hint。
6. 新增 Deno prompt regression test，鎖住「潛水稱讚」不能被上一句「健身」帶偏，且必須變成可直接送出的優化訊息。

**驗證**:

- `deno test --allow-read supabase/functions/analyze-chat/index_test.ts`

**涉及檔案**:

- `supabase/functions/analyze-chat/index.ts`
- `supabase/functions/analyze-chat/index_test.ts`

### [2026-05-06] Coach Action Card 過度重複顯示情緒共鳴

**症狀**:

- 使用者連續測試主分析畫面的「本回合練什麼」卡片，約 10 次有 8 次顯示「情緒共鳴」。
- 卡片文案高度重複，例如「熱度 X，先接住情緒」「這次只做：先用一句接住她的情緒」「先不要：別急著給建議或解釋」。
- 實際對話有些只是人格觀察、話題球或一般傳訊號，不應全部被歸成情緒共鳴。

**Root Cause**:

1. `CoachActionPolicy` 只要 `psychology.subtext.length >= 8` 就觸發 `emotionalResonance`，條件過寬。
2. 主分析幾乎每次都會輸出一段「她話裡的意思」，因此 deterministic policy 很容易被長 subtext 吸走。
3. 互動測試與真實情緒共鳴共用同一張「情緒共鳴」卡，導致使用者感覺像模板。

**修復**:

1. 移除「subtext 長度 >= 8」作為情緒共鳴 trigger。
2. 新增明確情緒 keyword gate，只有不安、焦慮、壓力、委屈、修復、前任、邊界等情緒/關係壓力訊號才走情緒共鳴。
3. 互動測試仍保留 safe coaching，但顯示成「接住試探球」，文案改成穩住語氣、不要自證或反擊。
4. 一般人格觀察 / 想了解你 / 話題球改走故事框架或其他 mid-game action，避免 8/10 卡片重複。

**驗證**:

- `flutter test test/unit/features/analysis/domain/coach/coach_action_policy_test.dart`
- `flutter analyze`

**涉及檔案**:

- `lib/features/analysis/domain/coach/coach_action_policy.dart`
- `test/unit/features/analysis/domain/coach/coach_action_policy_test.dart`

### [2026-05-05] 主分析介面殘留早期 Game 語彙造成誤判感

**症狀**:

- 夥伴測試只輸入一則「她說：感覺你是個很有故事的人」。
- AI 對話解讀本身接近正確，但主介面把 `qualificationSignal` 顯示成「她在向你證明自己」，使用者感覺很怪，像是 UI label 在亂貼標籤。
- 同類早期語彙也散落在階段描述與心理卡，例如「讓她證明自己」「廢測」「男女框架」。

**Root Cause**:

1. `qualificationSignal` 的早期產品語義偏 Game/PUA，等同「她在證明自己」。
2. 現在產品定位已收斂成「有記憶的 AI 約會教練」，但部分 UI 文案與 prompt schema example 沒同步升級。
3. Prompt 沒明確區分「她在觀察 / 稱讚你」與「她主動投入 / 分享自己」，導致單句人格觀察也可能被標成 qualification。

**修復**:

1. Prompt 補 `qualificationSignal` 定義：它代表「主動投入互動」，不是「她在證明自己」；「感覺你是個很有故事的人」應視為好奇與觀察，不是展示自己。
2. 主介面與 `PsychologyCard` 將可見文案改成「她有主動投入訊號」。
3. GAME 階段文案改成「互相評估 / 她在觀察你，你也判斷是否同頻」。
4. 可見「廢測」改成「互動測試訊號」，移除早期黑話。
5. 分析 preview 補上「重新分析會用目前整段對話重新判斷；舊訊息只作為背景，不重複扣額度，這次只計算新增內容。」

**驗證**:

- `deno test --allow-read supabase/functions/analyze-chat/index_test.ts`
- `flutter test test/unit/entities/game_stage_test.dart test/unit/services/game_stage_service_test.dart test/widget/widgets/game_stage_indicator_test.dart test/widget/widgets/analysis_preview_dialog_test.dart test/widget/features/analysis/psychology_card_test.dart`
- `flutter analyze`

**涉及檔案**:

- `supabase/functions/analyze-chat/index.ts`
- `lib/features/analysis/domain/entities/game_stage.dart`
- `lib/features/analysis/domain/services/game_stage_service.dart`
- `lib/features/analysis/presentation/screens/analysis_screen.dart`
- `lib/features/analysis/presentation/widgets/psychology_card.dart`
- `lib/shared/widgets/analysis_preview_dialog.dart`

### [2026-05-05] 續聊手動新增訊息後分析仍讀到舊對話

**症狀**:

- 使用者先輸入 1 則「她說」並完成分析，再從「繼續對話」手動新增 1 則「她說」。
- 點「分析新增內容」後，分析畫面沒有反映新增那則訊息，右上角仍像是在等待網路請求。
- 截圖路徑尚未測，但同屬「寫入目前對話後立刻讀回分析」的資料新鮮度問題。

**Root Cause**:

1. `ConversationWriteController.save()` 只 invalidate partner scope 與 `conversationsProvider`，沒有 invalidate `conversationProvider(id)`。
2. `AnalysisScreen` 續聊分析、額度 preview 與畫面回復都依賴 `conversationProvider(id)`；手動補訊息後若 detail provider 仍是舊快照，就可能把舊訊息送去分析，或保存錯誤的已分析訊息數。
3. 截圖匯入路徑有手動 `ref.invalidate(conversationProvider(id))`，因此手動輸入路徑與截圖路徑的 invalidation discipline 不一致。

**修復**:

1. `ConversationWriteController` 新增 detail provider invalidation，`create/save/delete` 都刷新 `conversationProvider(conversationId)`。
2. 分析快照保存時改用重新讀回的最新 conversation 長度寫入 `lastAnalyzedMessageCount`，避免舊參照覆蓋續聊計數。
3. 補 `ConversationWriteController.save invalidates conversationProvider detail after save` 測試，鎖住「新增第二則她說後，下次讀 detail 必須看到第二則」契約。

**驗證**:

- `flutter test test/unit/services/conversation_write_controller_test.dart test/widget/features/analysis/analysis_screen_continue_input_test.dart`

**涉及檔案**:

- `lib/features/conversation/data/providers/conversation_write_controller.dart`
- `lib/features/analysis/presentation/screens/analysis_screen.dart`
- `test/unit/services/conversation_write_controller_test.dart`

### [2026-05-05] Paywall 方案卡在手機寬度下溢出

**症狀**:

- 上線前檢查付款頁時，widget test 在 430px 手機寬度下抓到 `Essential 季繳 + 最划算 + 省 36% + radio` 同列超出卡片寬度。
- 使用者可能在較窄手機、較大字體或價格文案較長時看到方案卡右側被截斷。

**Root Cause**:

1. 方案卡 header 使用單列 `Row`，方案名稱、badge、折扣 badge、目前方案 badge 與 radio 都在同一行。
2. 原本付款頁測試仍停在舊版文案，沒有守住新版四方案 layout，因此這個 overflow 沒有被測試及早抓到。

**修復**:

1. 方案卡 header 改成 `Expanded + Wrap`，讓名稱與 badge 可自然換行，radio 保持在右側。
2. 功能比較表補上 Free / Starter / Essential 表頭，並把 `V / --` 改成 `可用 / 未開放`。
3. 更新 Settings / Paywall widget tests 到目前上線文案，鎖住版本顯示、方案比較、價格同步狀態與刪除帳號確認流程。

**驗證**:

- `flutter test test/widget/screens/paywall_screen_test.dart test/widget/screens/settings_screen_test.dart`
- `flutter analyze`

**涉及檔案**:

- `lib/features/subscription/presentation/screens/paywall_screen.dart`
- `lib/features/subscription/presentation/screens/settings_screen.dart`
- `test/widget/screens/paywall_screen_test.dart`
- `test/widget/screens/settings_screen_test.dart`

### [2026-05-05] 編輯剛剛那則訊息文字對比不足

**症狀**:

- 使用者在「繼續對話」手動補上一則訊息後，點「編輯剛剛那則」打開編輯 Dialog，輸入框文字顏色在實機上與背景對比不足，看起來太深、不易讀。

**Root Cause**:

1. 編輯 Dialog 只指定 `TextField.style`，沒有把輸入框底色 `fillColor` 固定。
2. `AlertDialog` 仍可能受 Material surface tint / 外層主題影響，導致實機視覺不是穩定的「淺底深字」。

**修復**:

1. `AlertDialog` 關閉 `surfaceTintColor`，避免主題 tint 讓底色跑掉。
2. 編輯 `TextField` 固定為白色填底、深色正文、primary 游標，確保 OCR/手動訊息修正時可讀。
3. 補 widget test 鎖住 Dialog 背景、TextField 填底與文字色契約。

**驗證**:

- `flutter test test/widget/features/analysis/analysis_screen_continue_input_test.dart`
- `flutter analyze`

**涉及檔案**:

- `lib/features/analysis/presentation/screens/analysis_screen.dart`
- `test/widget/features/analysis/analysis_screen_continue_input_test.dart`

### [2026-05-05] iOS 手動輸入鍵盤無法明確收起

**症狀**:

- 使用者在「繼續對話」底部手動輸入新訊息後，iOS 鍵盤覆蓋「這句是她說 / 這句是我說」按鈕。
- 多行輸入框右下角顯示 return / 換行，沒有明確「完成」語意；使用者不知道怎麼收起鍵盤繼續下一步。
- 同類型的「輸入文字後，下方才有 CTA」也會遇到相同問題：訊息優化、問題回饋補充、教練跟進 sheet 的補充輸入。

**Root Cause**:

1. 手動補訊息的 `TextField` 使用 `TextInputAction.newline`，導致 iOS keyboard 優先呈現換行，而不是完成輸入。
2. speaker 選擇按鈕放在輸入框下方；鍵盤開啟時按鈕容易被遮住，但畫面內沒有 visible keyboard dismiss control。
3. 類似多行文字輸入沒有統一 keyboard-dismiss convention。

**修復**:

1. 手動輸入框改用 `TextInputAction.done`，`onEditingComplete` 主動 unfocus 收起鍵盤。
2. 輸入框右側新增 `keyboard_hide` 按鈕，讓使用者不用猜 iOS 鍵盤怎麼收。
3. 按「看上方對話」與成功加入訊息前也主動 unfocus，避免鍵盤卡住流程。
4. 同步補「訊息優化」、「問題回饋補充」、「教練跟進 sheet」的多行輸入：done action + 右側收鍵盤按鈕 + submit 前 unfocus。

**驗證**:

- `flutter test test/widget/features/analysis/analysis_screen_continue_input_test.dart`
- `flutter test test/widget/features/coach_follow_up/coach_follow_up_input_sheet_test.dart`
- `flutter analyze`

**涉及檔案**:

- `lib/features/analysis/presentation/screens/analysis_screen.dart`
- `test/widget/features/analysis/analysis_screen_continue_input_test.dart`
- `lib/features/coach_follow_up/presentation/widgets/coach_follow_up_input_sheet.dart`
- `test/widget/features/coach_follow_up/coach_follow_up_input_sheet_test.dart`

### [2026-05-05] Coach follow-up 對模糊赴約缺少時間成本判斷

**症狀**:

- 使用者在「我有其他問題」輸入「有男友了還約我幹嘛？」時，AI 回覆有邊界感，但 task 仍偏向「下次見面時觀察」，沒有先幫使用者判斷這個局是否值得去。
- AI 缺少「健康進攻性 + 全局判斷」的教練姿態：知道怎麼推進、幽默逗對方開心，也要知道什麼時候該收、何時不值得投入時間。
- 對幽默、調侃、互動張力這類 game 技巧，prompt 沒明確要求「內部理解、外部不展示術語」，容易在過保守與技巧化之間搖擺。

**Root Cause**:

1. `openCoach` prompt 只有開放式診斷與健康主動性，沒有明確要求把「赴約是否值得」當成時間成本 / 關係透明度問題處理。
2. 系統 prompt 對露骨、辱罵、亂碼已有 guard，但缺少「對方有伴侶、邀約動機模糊、局面不透明」的 go/no-go triage。
3. prompt 沒有把「技巧服務狀態」寫成規則；教練可能知道要推進，但不知道應避免把推拉、套路、話術等術語直接展示給使用者。

**修復**:

1. 系統 prompt 補上教練立場：鼓勵健康進攻性，但也要有全局觀，判斷何時推進、何時收手、何時保護時間成本與尊嚴。
2. `openCoach` 補上模糊赴約判斷：遇到「她有男友/伴侶還約我」或「這局該不該去」時，先看對方動機、關係透明度、是否低成本可退出；資訊不足時不直接建議見面，改成先釐清或降級成公開短時間。
3. 系統 prompt 補上「內部可理解互動張力 / 輕微調侃 / 誇張曲解 / 推進節奏，但輸出不要展示技巧名稱；翻成自然的人味、幽默感、狀態與真誠表達」。

**驗證**:

- `deno test supabase/functions/coach-follow-up/prompts_test.ts`
- `deno test --allow-env --allow-net supabase/functions/coach-follow-up`

**涉及檔案**:

- `supabase/functions/coach-follow-up/prompts.ts`
- `supabase/functions/coach-follow-up/prompts_test.ts`

### [2026-05-05] TF smoke：手動輸入回饋、額度用完導頁、付費升級額度沿用

**症狀**:

- 繼續對話輸入一則訊息後點「加入為她說」，上方對話預覽仍停在舊訊息，使用者看不出來是否加入成功。
- 成功加入後只出現黑色 snackbar + 右側 action，使用者仍不確定剛剛那句是否已寫進對話，也不知道打錯字如何補救。
- 已分析過的長對話中，上一輪分析資訊仍留在頁面；使用者在底部補新訊息後，必須在上方對話框與底部輸入區之間來回拉動確認。
- 使用者不知道「補了幾則再分析會扣多少」、「舊對話會不會重扣」、「前面幾輪到底怎麼被帶入」。
- 「我有想說的，幫我優化」與「教練跟進」在額度用完時只顯示 snackbar / inline error，沒有直接帶到升級方案頁。
- Free 用戶升級 Essential 後仍沿用 Free 已使用量，顯示本月已使用 28 / 今日剩餘已被扣。

**Root Cause**:

1. 對話預覽折疊狀態使用 `conversation.messages.take(5)`，只顯示最舊 5 則；新增訊息 append 到尾端後被藏住。
2. 成功狀態放在 transient snackbar，且文案只說「已新增對方訊息」，沒有把「已加入哪一邊 / 內容摘要 / 下一步 / 可編輯」放回使用者正在操作的底部輸入區。
3. 繼續對話與開新對話共用輸入區，但沒有呈現「已補上幾則新訊息」的 bottom-side state；對已分析過的長頁面尤其容易造成上拉下拉。
4. 增量計費與舊對話摘要屬於系統內部邏輯，UI 沒有轉成用戶能理解的「只補新增、分析前確認、舊訊息不重扣」。
5. 分析優化與 coach-follow-up 的 quota exception 只轉成文字狀態，沒有接 paywall navigation。
6. `sync-subscription` 讀到 client `resetUsage` 但後端把 `shouldResetUsage` 寫死為 `false`，付費升級不會清 usage counters。

**修復**:

1. 折疊預覽改顯示最新 5 則，讓新增的「她說 / 我說」立即出現在上方對話框。
2. 成功加入後改成底部 inline feedback：「已補上 N 則新訊息｜最新：她說/我說」+ 內容摘要 + 下一步；提供「編輯剛剛那則」與「看上方對話」，她說時另提供「分析這段 / 分析新增內容」。
3. 展開的繼續對話區塊把「收合」改成「看上方對話」，點擊後收起輸入區並跳回上方對話框。
4. 輸入區新增說明卡：開新對話說明「照聊天順序補、分析前確認額度」；繼續對話說明「只補新訊息、舊對話用必要摘要和最近訊息當背景、舊訊息不重複扣」。
5. 空對話預覽加第一步提示；按鈕文案從「加入為她說/我說」改成「這句是她說/我說」，降低新用戶的判斷成本。
6. Daily / Monthly quota exceeded 都直接觸發 paywall；coach-follow-up section 透過 `onQuotaExceeded` callback 由 Partner Detail 開升級頁。
7. `sync-subscription` 新增 paid-upgrade reset helper：只有 RevenueCat 確認 tier 變成付費且 client 要求 reset 時才清 `monthly_messages_used` / `daily_messages_used`；restore、same-tier、scheduled downgrade、RC transient free snapshot 不清。

**驗證**:

- `flutter test test/widget/features/analysis/analysis_screen_continue_input_test.dart`
- `flutter test test/widget/features/coach_follow_up/coach_follow_up_section_test.dart --plain-name "quota exceeded opens the upgrade surface callback"`
- `deno test supabase/functions/sync-subscription/usage_reset_test.ts`

**涉及檔案**:

- `lib/features/analysis/presentation/screens/analysis_screen.dart`
- `lib/features/coach_follow_up/presentation/widgets/coach_follow_up_section.dart`
- `lib/features/partner/presentation/screens/partner_detail_screen.dart`
- `supabase/functions/sync-subscription/index.ts`
- `supabase/functions/sync-subscription/usage_reset.ts`

### [2026-05-05] Coach follow-up 邊界提醒半句 + 額度日切後顯示 stale

**症狀**:

- 「教練跟進」結果卡的 `boundaryReminder` 連續出現半句，例如句子被切在「誠實溝」或破折號後。
- Free 用戶在台灣時間 08:00 後仍看到舊的今日剩餘；使用 coach follow-up 後才刷新成新的 server usage，造成「2/15 用 3 次後變 12/15」的跳動感。

**Root Cause**:

1. `truncateCard()` 對可見欄位用硬 `slice(0, cap)`，AI 一旦超過 60 字就會被切成半句。
2. 設定頁 / 付費頁開啟時沒有主動 refresh subscription usage snapshot；日額度在 Edge function 端已依 UTC 日切重置，但前端仍可能暫時顯示舊 state。

**修復**:

1. `boundaryReminder` prompt 收斂到 45 字、完整短句；server truncation 改成優先切完整句，沒有句界才加省略號。
2. Settings / Paywall 開頁後透過 `subscriptionScreenRefreshProvider` 主動刷新 usage snapshot，測試可 override 避免真網路。

**驗證**:

- `deno test --allow-env --allow-net supabase/functions/coach-follow-up`
- `flutter test test/widget/screens/settings_screen_test.dart --plain-name "refreshes subscription usage snapshot on entry"`
- `flutter test test/widget/screens/paywall_screen_test.dart --plain-name "refreshes subscription usage snapshot on entry"`
- `flutter analyze lib/features/subscription lib/features/coach_follow_up test/widget/screens/settings_screen_test.dart test/widget/screens/paywall_screen_test.dart`

**涉及檔案**:

- `supabase/functions/coach-follow-up/validate.ts`
- `supabase/functions/coach-follow-up/prompts.ts`
- `lib/features/subscription/data/providers/subscription_providers.dart`
- `lib/features/subscription/presentation/screens/settings_screen.dart`
- `lib/features/subscription/presentation/screens/paywall_screen.dart`

## 2026-04
### [2026-04-30] TestFlight upload 被 Apple 拒收：IPA 使用 iOS 18.5 SDK

**症狀**:

- GitHub Actions `release.yml` 可成功 build IPA，但 Fastlane `upload_to_testflight` 失敗。
- App Store Connect 回 `Validation failed (409) SDK version issue`。
- 錯誤訊息指出 app was built with iOS 18.5 SDK，必須改用 iOS 26 SDK / Xcode 26 或更新版本。

**Root Cause**:

- iOS workflow 使用 `runs-on: macos-latest`。
- 2026-04-29 當次 run 被配置到 Xcode 16.4 / iOS 18.5 SDK 環境。
- Apple 自 2026-04-28 起要求 App Store Connect 上傳必須使用 Xcode 26 / iOS 26 SDK。

**修復**:

1. `release.yml` 的 iOS job pin 到 `macos-26`。
2. `distribute.yml` 的 iOS job 同步 pin 到 `macos-26`。
3. 兩個 iOS job 加 `Verify Xcode SDK` step，輸出 `xcodebuild -version` 與 iPhone SDK 清單，避免下次只能從 upload error 反推。

**預防**:

- App Store / TestFlight 發佈 workflow 不要依賴 `macos-latest` 的漸進遷移；SDK deadline 後要 pin 到符合 Apple 要求的 macOS/Xcode runner。
- 下次 Apple SDK requirement 更新時，先改 runner，再 debug Flutter / signing。

**相關檔案**:

- `.github/workflows/release.yml`
- `.github/workflows/distribute.yml`

### [2026-04-26] Partner detail 新增對話未帶入 partnerId

**症狀**:

- A2 Phase 2 將 Home 改成 Partner-first，並在 Partner detail 顯示「新增對話」FAB。
- 使用者從某個對象頁建立對話時，實作仍開啟 legacy `NewConversationSheet`，沒有傳入目前的 `partnerId`。
- 新對話會被建立並可進入分析頁，但不會回到該對象的對話列表 / aggregate / AI partner context。

**Root Cause**:

1. `_NewConversationSheet` 從 `main_shell.dart` pure move 成共用 widget 時，仍維持 legacy 無 partner scope 行為。
2. `PartnerDetailScreen` 把這個 action 暴露成看似 partner-scoped 的 UI，但沒有把 `partnerId` 傳進 sheet / `/new` / `ConversationWriteController.create`。

**修復**:

1. `NewConversationSheet` 新增 optional `partnerId`。
2. 手動輸入路徑改成 `/new?partnerId=...`。
3. `NewConversationScreen` 讀 route query 並在 create conversation 時寫入 `partnerId`。
4. 截圖開始路徑直接把 `partnerId` 傳給 `ConversationWriteController.create`。
5. `PartnerDetailScreen` 開 sheet 時傳入目前對象 id。

**學到**:

- 從 detail page 觸發的 create action 若看起來屬於某個 entity，就必須真的帶 entity scope；不能只靠後續 Phase 補。
- UI 可以先 ship，但不能讓使用者建立「看似成功、實際上消失在該頁列表外」的資料。

**相關檔案**:

- `lib/features/partner/presentation/screens/partner_detail_screen.dart`
- `lib/features/conversation/presentation/widgets/new_conversation_sheet.dart`
- `lib/features/conversation/presentation/screens/new_conversation_screen.dart`
- `lib/app/routes.dart`

### [2026-04-25] VibeSync Discord bridge session 還活著，但 bot 顯示離線不回訊息
**症狀**:

- `VibeSyncClaude` 在 Discord 顯示 offline
- VibeSync 的 WSL / VSCode session 仍在運行
- Supabase `submit-feedback` 仍可用同一個 bot token 發 Discord 通知
- 但 bot 不會回應頻道內的新訊息

**Root Cause**:

1. 全域 `~/.claude/settings.json` 把 `discord@claude-plugins-official` 設成 `false`
2. TravelAPP 有 project-local `.claude/settings.local.json` override，VibeSync 沒有
3. VibeSync bridge 主程序雖然存在，但 Discord plugin child 沒被拉起來，所以沒有 gateway 連線

**修復**:

1. 讓 `.claude/settings.local.json` 成為 repo 內可追蹤的最小設定，明確啟用 `discord@claude-plugins-official`
2. 更新 `.gitignore`，只放行這個安全的 project-local Claude 設定檔
3. 重啟 `discord-vibesync` bridge，確認 Discord plugin child process 成功啟動

**預防**:

- Discord bot「能發通知」不等於 bridge「在線監聽」；Supabase REST 發文和 WSL gateway 監聽是兩條路
- 若 bot 顯示 offline，但 session 還在，先查 `.claude/settings.local.json` 和 plugin child process

**相關檔案**:

- `.gitignore`
- `.claude/settings.local.json`
- `AGENTS.md`
- `docs/discord-vibesync-troubleshooting.md`


### [2026-04-24] submit-feedback 對舊版 TestFlight feedback payload 相容性不足

**症狀**:

- TestFlight Build 137
  點「送出反饋」時，使用者只看到「回饋暫時沒有送出，稍後可以再試一次」
- Supabase Dashboard 上 `submit-feedback` logs 幾乎沒有線索
- 同時間 server 端已經是新版本 Edge Function，但 TF137 還是舊 Flutter payload

**Root Cause**:

1. 舊版 Flutter 會固定送出最後 6 則對話片段，且未先截斷
2. `submit-feedback` 對 optional string 欄位仍採「超長直接 400」策略
3. Flutter `functions.invoke()` 在非 2xx 會 throw，而 app 端把 400/401/network
   都吃成同一句 generic snackbar

**修復**:

1. `submit-feedback` 對 optional string 欄位改成 server-side truncate，相容舊版
   client
2. 若 `aiResponse` 在 sanitize 後仍超出上限，直接丟棄該欄位，不讓整筆 feedback
   失敗
3. 補上 unit tests 覆蓋 truncate 行為與 sanitize 後長字串壓縮

**預防**:

- client/server 獨立生命週期的功能，optional diagnostics payload 要做
  backward-compatible 容錯
- 舊版 app 可能仍在野外時，server 不應因 optional feedback context oversized
  就回 400

**相關檔案**:

- `supabase/functions/submit-feedback/index.ts`
- `supabase/functions/submit-feedback/feedback_utils.ts`
- `supabase/functions/submit-feedback/feedback_utils_test.ts`

### [2026-04-24] submit-feedback Discord bot fallback 被 webhook 早退短路

**症狀**:

- `submit-feedback` 切到 Discord 後，負評仍會正常寫入 `feedback` table
- 但在「只有 `DISCORD_BOT_TOKEN` + `DISCORD_FEEDBACK_CHANNEL_ID`、沒有 webhook
  URL」的實際線上配置下，Discord 完全收不到通知
- log 只會出現 `Discord feedback webhook not configured`

**Root Cause**:

1. `supabase/functions/submit-feedback/index.ts` 在 `sendDiscordNotification`
   一進來就先檢查 `DISCORD_FEEDBACK_WEBHOOK_URL`
2. 若 webhook 沒設，函式直接 `return`
3. 後面的 Discord bot channel fallback 分支因此永遠不會執行

**修復**:

1. 抽出 `resolveDiscordNotificationTarget()`，統一判斷通知要走 `webhook` 或
   `bot`
2. 只有在 webhook 和 bot config 都缺時才視為未配置
3. 補上 regression tests，覆蓋：
   - webhook 優先
   - 無 webhook 時走 bot fallback
   - config 不完整時回傳 `undefined`

**預防**:

- 有 fallback 路徑時，配置判定必須集中在單一 helper，避免前面 branch
  提早短路後面路徑
- 新通知通道至少補一個「primary 缺席時 fallback 仍可用」的測試

**相關檔案**:

- `supabase/functions/submit-feedback/index.ts`
- `supabase/functions/submit-feedback/feedback_utils.ts`
- `supabase/functions/submit-feedback/feedback_utils_test.ts`

### [2026-04-24] 上傳頁 helper text + 識別按鈕 disabled 狀態白字低對比 — WCAG AA 不過

**症狀**:

- Bruce 在 Build 137 回報三張截圖標註紅框：
  - 上傳頁兩條 helper text（「每張盡量保留 15
    則內」/「請上傳聊天畫面…」）白字貼淺色 glass 漸層，幾乎看不見
  - 識別中 loading 按鈕「AI 辨識中」在 disabled 狀態幾乎透明
- 對比度不足，實機肉眼難讀；送審 App Store 若走 WCAG AA 檢查會卡

**Root Cause**:

1. `image_picker_widget.dart` 三處 `Text` widget 色號寫死
   `Colors.white.withValues(alpha: 0.85)`——原本設計假設背景是深色
   `AppColors.background`（`#121212`），但該 widget 被嵌進淺色 glass
   surface（`AppColors.glassWhite` `#F5F0F8`）時沒套對應 token
2. `analysis_screen.dart` 兩處 `ElevatedButton.styleFrom` 只設
   `backgroundColor: AppColors.primary`，沒設 `disabledBackgroundColor` /
   `disabledForegroundColor`——按鈕 `onPressed: null`（識別中）時 Material 預設把
   BG 和 label 都灰化，結果白字 label 貼淺灰 BG，對比度 ~1.3:1

**修復**:

1. `image_picker_widget.dart` 三處 helper text
   色：`Colors.white.withValues(alpha: 0.85)` →
   `AppColors.glassTextHint`（`#8B4557`，跟 `analysis_screen.dart:756` 既有
   pattern 對齊）
2. `analysis_screen.dart` 兩處 ElevatedButton 明確加 4 個色號：
   - `foregroundColor: Colors.white`（active 的 label + icon）
   - `disabledBackgroundColor: AppColors.primary.withValues(alpha: 0.7)`（disabled
     時仍是可見紫）
   - `disabledForegroundColor: Colors.white.withValues(alpha: 0.95)`（disabled
     時白字保持可讀）
3. 不動設計系統、不動其他 `Colors.white.withValues` 用法（最小 blast radius）

**預防**:

- 新增 `Text` widget 時，禁用 `Colors.white.withValues(...)` 直寫——一律走
  `AppColors.glass*` 或 `AppColors.text*` token
- ElevatedButton 有 `onPressed: null` 分支時，必設 `disabledBackgroundColor` +
  `disabledForegroundColor`（Material 預設會把按鈕灰到幾乎看不見）
- 送審前走一次全頁 WCAG AA 掃（對比度 < 4.5:1 的 text 都要改）

**相關檔案**:

- `lib/shared/widgets/image_picker_widget.dart` (lines 194, 202, 215)
- `lib/features/analysis/presentation/screens/analysis_screen.dart`
  (ElevatedButton styleFrom × 2)

**不動範圍**:

- `analysis_screen.dart:3239` 還有一條 `Colors.white.withValues(alpha: 0.55)`
  類似問題（「建議每張截圖保留 15 則內完整對話…」）——Bruce 未標，暫不動，等全域
  design audit 一起收
- 其他畫面的 `Colors.white` 用法未掃（避免超 scope）

**Reviewer-Hint**（留給 Codex）:

- `glassTextHint` 色號是否真的對 glass surface 有 ≥4.5:1 對比度？沒跑 contrast
  checker，憑 eye-ball
- `disabledBackgroundColor: primary.withValues(alpha: 0.7)` 的 0.7
  是拍腦袋挑的——若實機看起來太亮太像 active，改 0.5 或 0.6

---

### [2026-04-24] 圖片壓縮對拼貼版面失效 — 截圖顯示「太大」擋住上傳

**症狀**:

- Bruce 上傳約會軟體 profile 截圖（1.5MB、iPhone 高解析度、多張照片拼貼版面）
- App 顯示「壓縮後圖片仍然太大，請裁小一點再試。」，無法上傳
- Claude Vision API 實際可吃 ~5MB 原始 / ~3.75MB base64，350KB 硬限制過度保守

**Root Cause**:

1. `ImageCompressService.compressImage` 只試兩次：quality 78 → 60，寬度都固定
   960px
2. 對「高解析度 + 拼貼版面」（JPEG 壓縮阻抗高）兩次都打不到 350KB 上限
3. 壓不下時直接把超標結果回給 widget，widget 看到 `> maxSizeBytes` 直接擋
4. 錯誤訊息「請裁小一點」對用戶沒實際引導——用戶不知道該裁哪裡

**修復**:

1. `maxSizeBytes` 放寬：350KB → 1MB（3 張 × 1MB + JSON overhead 仍在 Claude API
   body limit 內）
2. 壓縮策略改 progressive fallback，6 階段：
   `(960, 78) → (960, 60) → (768, 60) → (768, 45) → (640, 45) → (640, 30)`
3. 全部超標時回傳「最小的版本」而非任意一次結果，讓 caller 可用「目前最佳」判斷
4. 錯誤訊息改成具體引導：「這張截圖內容太複雜（例如多張照片拼貼），請只截自介文字段落再試。」

**預防**:

- 新增壓縮策略時，要用「多張拼貼截圖」當 worst-case fixture 驗證
- 不在 mobile-only 本機環境（WSL）做最終 analyze；Codex review + 真機測試當閘門

**相關檔案**:

- `lib/shared/services/image_compress_service.dart`
- `lib/shared/widgets/image_picker_widget.dart`（錯誤訊息）

**不動範圍**:

- `lib/features/analysis/data/services/analysis_service.dart:228`（Edge Function
  回的 `Request body too large`，屬不同路徑）
- Edge Function 本身（L3 邊緣，未觸碰）

**Discord context**: 群組 `1487899618090946634`，Bruce 回報 message
`1497131529854521506`

---

## 2026-03

### [2026-03-15] 購買後 Tier 未同步到 Supabase — 截圖功能 Timeout

**症狀**:

- 測試帳號（白名單）截圖識別 8 秒成功
- 真實帳號（已購買訂閱）截圖識別永遠 timeout
- Edge Function 日誌顯示 `tier: "free"`，但用戶已購買 Essential

**Root Cause**:

1. RevenueCat 購買後，`_updateSupabaseTier()` 可能靜默失敗
2. Force Sync 按鈕呼叫 `getTierFromCustomerInfo()`，但 RevenueCat 可能返回
   `free`（entitlements 未正確設定）
3. Supabase 的 `subscriptions` 表中 tier 仍是 `free`
4. Edge Function 根據 `free` tier 檢查額度，15 則/天很快用完
5. 超過額度後返回 429，但前端沒有正確處理，導致 timeout

**修復**:

1. 臨時：手動 SQL 更新 tier
   ```sql
   UPDATE subscriptions SET tier = 'essential'
   WHERE user_id = (SELECT id FROM auth.users WHERE email = 'xxx@xxx.com');
   ```
2. 永久：
   - Force Sync 顯示 RevenueCat 詳細資訊，允許手動選擇 tier
   - `_updateSupabaseTier` 用 `select()` 驗證更新成功，失敗時 upsert
   - `forceSyncTier` 檢查記錄存在與否，不存在則 insert
   - `purchase` 流程從 product ID 推測 tier，重試 3 次同步

**預防**:

- RevenueCat Entitlements 必須正確關聯產品
- 購買後顯示同步結果，不要靜默失敗
- Edge Function 返回明確 429 錯誤，前端正確處理

**相關檔案**:

- `lib/features/subscription/data/providers/subscription_providers.dart`
- `lib/features/subscription/presentation/screens/paywall_screen.dart`

---

### [2026-03-14] Google Sign In Nonce 錯誤 + 空白頁面

**症狀**:

1. 使用 `google_sign_in` 套件 → Nonce 錯誤
2. 使用 `signInWithOAuth` → 空白頁面 / 一直轉圈圈不返回

**Root Cause**:

- `google_sign_in` 套件與 Supabase 的 nonce 處理不相容
- `signInWithOAuth` 在 iOS 上的 redirect 處理有問題

**修復**: 改用 `flutter_web_auth_2` 實現 ASWebAuthenticationSession（像 Claude
app）：

```dart
final result = await FlutterWebAuth2.authenticate(
  url: authUrl.toString(),
  callbackUrlScheme: 'com.poyutsai.vibesync',
  options: const FlutterWebAuth2Options(preferEphemeral: false),
);
```

**預防**:

- iOS OAuth 登入優先用 `flutter_web_auth_2`
- ASWebAuthenticationSession 提供最流暢的體驗
- Callback scheme 必須在 Info.plist 註冊

**相關檔案**: `lib/core/services/social_auth/social_auth_native.dart`

---

### [2026-03-14] RevenueCat 無法取得產品資訊

**症狀**: App 顯示「無法取得產品資訊」，RevenueCat Products 顯示 "Could not
check"

**Root Cause**: RevenueCat 有兩個 P8 key 設定區塊，只設定了一個：

1. **In-app purchase key configuration** — 已設定 ✅
2. **App Store Connect API** — 沒設定 ❌

且 App Store Connect API 需要 **App Manager 權限**的 Key，原本的 Subscription
Key 權限不夠。

**修復**:

1. App Store Connect → Users and Access → Integrations → **App Store Connect
   API** 建立新 Key
2. 權限選擇 **App Manager**
3. 下載 P8 檔案，命名為 `AuthKey_XXXXXX.p8`
4. 上傳到 RevenueCat 的 "App Store Connect API" 區塊
5. 填入 Key ID、Issuer ID、Vendor Number

**預防**:

- RevenueCat 設定時，兩個 P8 key 區塊都要設定
- In-App Purchase Key 和 App Store Connect API Key 是不同的 Key
- App Store Connect API Key 必須有 App Manager 權限

**關鍵資源**（見 `docs/integrations/revenuecat.md`）

---

### [2026-03-12] warnings 欄位型別轉換錯誤

**症狀**: 解析 Edge Function 回應失敗 **Root Cause**: `warnings` 可能是 String
或 Object 陣列，直接 cast 會失敗 **修復**:

```dart
final rawWarnings = json['warnings'] as List? ?? [];
final warnings = rawWarnings.map((w) => w is String ? w : w.toString()).toList();
```

**相關檔案**: `lib/features/analysis/domain/entities/analysis_models.dart:362`

---

### [2026-03-12] 付費用戶看到升級提示

**症狀**: 付費用戶在某些情境只收到延展回覆，卻看到「升級解鎖」提示 **Root
Cause**: UI 判斷邏輯只看「是否只有 extend」，沒考慮 tier **修復**: 依 tier
顯示不同提示

- Free：「升級解鎖共鳴、調情、幽默、冷讀等回覆風格」
- 付費：「AI 判斷此情境最適合使用延展回覆」

**相關檔案**:
`lib/features/analysis/presentation/screens/analysis_screen.dart:1515-1565`

---

### [2026-03-12] 測試帳號功能被限制為 Free tier

**症狀**: 測試帳號看到「升級解鎖共鳴、調情...」提示，只有延展回覆 **Root
Cause**: Edge Function 從資料庫讀 tier，資料庫可能設定錯誤 **修復**:
測試帳號強制使用 essential tier 功能

```javascript
const effectiveTier = isTestAccount ? "essential" : sub.tier;
```

**相關檔案**: `supabase/functions/analyze-chat/index.ts:750`

---

### [2026-03-06] Slack 通知失敗導致整個 workflow 失敗

**症狀**: TestFlight 上傳成功，但 workflow 顯示失敗 **Root Cause**: Slack
webhook URL 無效時 Fastlane 會拋錯，中斷整個 lane **修復**:

```ruby
begin
  slack(...)
rescue => e
  UI.important("Slack failed (non-fatal): #{e.message}")
end
```

**預防**: 選用性通知用 `begin/rescue` 包住 **相關檔案**: `ios/fastlane/Fastfile`

---

### [2026-03-06] TestFlight 拒絕重複 build number

**症狀**:
`The bundle version must be higher than the previously uploaded version: '1'`
**Root Cause**: TestFlight 要求 build number 遞增，但 Flutter 預設吃
pubspec.yaml 版本 **修復**:
`flutter build ipa --release --build-number=${{ github.run_number }}` **預防**:
CI 永遠用 `github.run_number` 作為 build number **相關檔案**:
`.github/workflows/release.yml`

---

### [2026-03-06] Fastfile 找不到 IPA 檔案

**症狀**: `No IPA found in ../build/ios/ipa` **Root Cause**: Fastfile 用相對路徑
`../build/ios/ipa`，工作目錄不固定 **修復**:

```ruby
project_root = File.expand_path("../../..", __FILE__)
ipa_dir = File.join(project_root, "build", "ios", "ipa")
```

**預防**: Fastfile 永遠用 `__FILE__` 計算絕對路徑 **相關檔案**:
`ios/fastlane/Fastfile`

---

### [2026-03-06] App Store 拒絕上傳：MinimumOSVersion 缺失

**症狀**:
`Invalid MinimumOSVersion. MinimumOSVersion in 'Runner.app/Frameworks/App.framework' is ''`
**Root Cause**: Flutter 預設的 `AppFrameworkInfo.plist` 缺少 `MinimumOSVersion`
**修復**: 在 `ios/Flutter/AppFrameworkInfo.plist` 加入：

```xml
<key>MinimumOSVersion</key>
<string>13.0</string>
```

**預防**: Flutter 專案檢查 `AppFrameworkInfo.plist` 是否有 `MinimumOSVersion`
**相關檔案**: `ios/Flutter/AppFrameworkInfo.plist`

---

### [2026-03-06] GitHub Actions iOS Code Signing 失敗

**症狀**: `No profile for team 'TTQHTVG8CC' matching 'VibeSync App Store' found`
**Root Cause**:

1. `PROVISIONING_PROFILE_SPECIFIER` 用 profile **名稱**匹配
2. Xcode 在 CI 安裝 profile 用 **UUID** 作檔名
3. 名稱匹配找不到已安裝 profile

**修復**:

1. 分離 `flutter build ios --no-codesign` 和 `xcodebuild archive`
2. `PROVISIONING_PROFILE=UUID` 直接指定（非名稱）
3. 從 profile 提取
   UUID：`security cms -D -i profile.mobileprovision | PlistBuddy -c "Print :UUID"`
4. 動態產生 ExportOptions.plist 使用 UUID

**預防**:

- iOS CI 簽名永遠用 UUID，不用名稱
- 加入充分除錯輸出（證書列表、profile UUID/Name/TeamID）

**相關檔案**:

- `.github/workflows/release.yml`
- `ios/Runner.xcodeproj/project.pbxproj`
- `ios/ExportOptions.plist`

---

### [2026-03-06] 分析失敗錯誤訊息太籠統

**症狀**: 所有錯誤都顯示 "Network error" 或 minified 錯誤碼 **修復**:

1. 移除 `dart:io`（Web 不支援）
2. 顯示完整錯誤類型和訊息以便除錯
3. 新增自動重試（最多 2 次）
4. 新增 60 秒 timeout

**相關檔案**:

- `lib/features/analysis/data/services/analysis_service.dart`
- `lib/core/services/supabase_service.dart`

---

### [2026-03-06] Edge Function 變數重複宣告導致 Boot Failure

**症狀**: 點擊分析後顯示 "Failed to fetch"，Edge Function 完全無法啟動 **Root
Cause**: `actualModel` 變數在同一 scope 宣告兩次（line 717 和 762） **修復**:
第一個 `actualModel` 改名為 `selectedModel` **預防**: 新增變數前先
`grep "const\|let" <name>` 確認無同名 **相關檔案**:
`supabase/functions/analyze-chat/index.ts:717`

---

### [2026-03-01] 熱度分析受用戶發言影響

**症狀**: 熱度分數因用戶自己話多而升高 **Root Cause**: AI
沒明確指示只從對方回覆判斷熱度 **修復**: System Prompt
新增「熱度分析規則」，明確列出只從「她」的訊息判斷：回覆長度、表情符號、主動提問、話題延伸、回應態度
**相關檔案**: `supabase/functions/analyze-chat/index.ts:88-95`

---

## 2026-02

### [2026-02-28] Edge Function CORS 錯誤

**症狀**: Flutter web 顯示 "Failed to fetch" **Root Cause**: 錯誤回應沒有 CORS
headers **修復**: 新增 `jsonResponse()` helper，所有回應包含 CORS headers
**相關檔案**: `supabase/functions/analyze-chat/index.ts:193-205`

---

### [2026-02-28] Claude 模型名稱過期

**症狀**: Edge Function 回傳 "model not found" **Root Cause**: Claude 3.5
模型已停用 **修復**:

- `claude-3-5-haiku-20241022` → `claude-haiku-4-5-20251001`
- `claude-sonnet-4-20250514` 保持不變 **相關檔案**:
  `supabase/functions/analyze-chat/index.ts:190`

---

### [2026-02-28] 每次開對話都自動分析

**症狀**: 進入對話頁就自動呼叫 API 分析，浪費額度 **修復**:
改為手動觸發，新增「開始分析」按鈕 **相關檔案**:
`lib/features/analysis/presentation/screens/analysis_screen.dart:71`

---

### [2026-02-28] iOS Safari Pull-to-refresh 關閉頁面

**症狀**: iOS Safari 上下滑動時整個網頁被關閉 **Root Cause**: iOS Safari
pull-to-refresh 手勢觸發頁面關閉 **修復**:

1. `web/index.html` 加 JS 防頂部下拉默認行為
2. `overscroll-behavior: none` CSS
3. Flutter 端用 `ClampingScrollPhysics` + `ScrollConfiguration`

**相關檔案**:

- `web/index.html`
- `lib/features/analysis/presentation/screens/analysis_screen.dart:452-458`
