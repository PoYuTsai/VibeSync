#!/usr/bin/env bash
# Edge 契約測試的唯一清單：PR CI（.github/workflows/flutter-ci.yml）與
# 部署前關卡（.github/workflows/deploy-edge-function.yml）共用，兩邊不另列。
#
# - 對話分析（analyze-chat）與共用模組（_shared）整個目錄都跑（2026-10-03 健檢
#   F21，Eric 2026-10-12 核准）。之前逐檔白名單漏掉 reframer、post_process、
#   stream_prompt、兩支 prompt 雜湊鎖等 42 支；新增測試檔不必再改這份清單。
# - keyboard-assist 整個目錄也跑：它不走通用部署，只有手動部署時才會跑測試，
#   改動上 main 時要先擋下來（2026-11-06）。
# - submit-feedback 整個目錄也跑：漏斗購買事件的帳號比對要在部署前守住（Eric 2026-10-18）。
# - revenuecat-webhook 整個目錄也跑：付費 webhook 寫進 webhook_logs／revenue_events
#   的欄位（含取消原因）與訂閱判斷要在部署前守住（Onboarding 第 7 步）。在那之前
#   subscription_update_test.ts、tiers_test.ts 不在清單裡，付費 webhook 在 CI 沒有守門。
# - tools/gen-moment-stock-images/stock_assets_test.ts 守動態配圖圖庫的素材（張數、尺寸、大小、
#   編號、每個配圖題材在每個時段都有候選）。它放在 tools/，不在 supabase/functions/，
#   所以素材 PR 合併時不會觸發 Edge 部署。
# - 其他函式維持逐檔列出，範圍跟改版前相同。其中 practice-chat 的
#   index_test.ts 與 prompt_test.ts 是 1:1 記憶接線（PR D）動到聊天主路徑時的
#   迴歸證據；在那之前這兩支不在清單裡，聊天主路徑在 PR CI 完全沒有守門。
# - practice-chat 的 circle_*_test.ts 是生活圈 PR-2 的純函式與資料測試（不碰 DB、不連網）；
#   名冊與爆文測試會讀 assets/ 與 supabase/storage/ 底下的圖檔確認存在。
# - circle_global_migration_source_test.ts 守生活圈 M1 migration 的權限樣板與常數雙向比對；
#   它的 PGlite 版（circle_global_migration_postgres_test.ts）在 CI 的 Postgres 步驟跑。
# - circle_user_layer_migration_source_test.ts 守生活圈 M2（per-user 表與 RPC，PR-6a）的權限樣板、
#   隱私牆與常數雙向比對；它的 PGlite 版（circle_user_layer_migration_postgres_test.ts）在 CI 的
#   Postgres 步驟跑。
# - circle_retention_migration_source_test.ts 守生活圈 M3（保留期，PR-6b）的權限樣板、排程、刪除範圍
#   與常數雙向比對；它的 PGlite 版（circle_retention_migration_postgres_test.ts）在 CI 的 Postgres 步驟跑。
# - circle_cost_test.ts 守生活圈 D27 花費保險絲：單價、尖峰時段與成本表照抄規格 11A.1／11A.2
#   釘死（這份清單也是部署前關卡，所以測試不讀 docs/），帳本與 RPC 的名字對 M1 migration，
#   旗標關＝零 DB 讀寫、DB 壞掉 fail-open。deepseek_test.ts 守 DeepSeek 呼叫與用量解析
#   （stub fetch，不連網）。兩支在生活圈 PR-4a 加入；在那之前 deepseek.ts 在 CI 沒有守門。
# - 生活圈 PR-4b 的生成測試：circle_store_test.ts 把 RPC 名稱、參數與回傳欄位對 M1 migration；
#   circle_generate_test.ts 用記憶體版的假 DB 與假 DeepSeek 驗生成流程（先扣審稿帳本、保險絲、
#   每次認領用新 token）；其他四支是留言串結構、prompt、審稿與草稿守門。都不讀 docs/、不連網。
#   它的真 Postgres 版（circle_generate_postgres_test.ts，套上 M1 實際呼叫 RPC）在 CI 的 Postgres 步驟跑。
# - 生活圈 PR-7 的按讚：circle_user_store_test.ts 把 M2 RPC 的名稱、參數與回傳欄位對 M2 migration；
#   按讚 mode 與 likedByMe 的行為在 circle_feed_handler_test.ts。
# - 生活圈 PR-7b 的留言：circle_reply_test.ts 是送出留言的純函式（內文規則與 M2 CHECK 的空白字元比對、
#   額度、誰回、決策閘與延遲、你的分支怎麼接在串裡）；留言 mode 與單串的分支在 circle_feed_handler_test.ts。
#   circle_crude_test.ts 是送出時與足跡共用的粗話判斷（零寬字元拆開的也算、正規化只做一次，#184 主審第 1 輪）。
# - 生活圈 PR-7c 的 AI 回覆：circle_reply_prompt_test.ts 是祖先路徑、prompt（信封、她的語氣、路人的立場）、
#   要不要審稿與輸出守門；circle_reply_gen_test.ts 用照 M2 規則的假 DB 與假 DeepSeek 驗生成流程（保險絲、
#   每次認領用新 token、失敗交還、死線、審稿、懶補只補 24 小時內的、只寫 M2 與花費帳本）。送出後的背景生成、
#   懶補的接線、生成專用的開關與不碰私訊的隱私牆在 circle_feed_handler_test.ts。都不讀 docs/、不連網。
# - 生活圈 PR-7d 的回報與靜音：circle_report_test.ts 是請求格式、回報對象的分類與靜音的規則，並把鍵與值的
#   正規式對 M2 的 CHECK；包裝在 circle_user_store_test.ts；回報 mode、靜音怎麼套在動態、串、個人頁與送出，
#   以及旗標關時逐位元組不變在 circle_feed_handler_test.ts。
# - 生活圈 PR-7e 的活動頁與個人化：circle_activity_test.ts 是活動頁的游標、請求、每一筆的格式與已讀標到
#   哪裡；分支筆數、串預覽、「為你推薦」加權的純函式在 circle_feed_test.ts 與 circle_reply_test.ts；
#   活動頁 mode、未讀數、額度、讀不到照預設值回與旗標關時不變在 circle_feed_handler_test.ts。
# - 生活圈 PR-7f 的已靜音清單：請求與排法（最近的在前、帶話題名）在 circle_report_test.ts；清單的回應、
#   不算限流、讀不到回 500 與旗標關時不變在 circle_feed_handler_test.ts。
# - 生活圈 PR-9a 的私訊引用（伺服器聊天）：circle_dm_quote_test.ts 是引用鍵的解析、14 天窗、挑那一則、
#   herCircleOpening 段落與分類器清單；circle_dm_quote_handler_test.ts 從 HTTP 請求驗到 system prompt 與
#   逐輪分類器（旗標關時帶不帶引用逐位元組一樣、查不到照常聊天、1.5 秒逾時）。請求欄位的驗證在
#   practice-chat/validate_test.ts，這支從這張起也進清單（之前 practice-chat 的請求驗證在 CI 沒有守門）。
# - 生活圈 PR-9b 的私訊引用（教練提示與拆解卡）：上面兩支多了提示與拆解卡的段落，以及從 HTTP 請求驗到
#   提示與拆解卡的 prompt、事實證據與 grounding（旗標關時逐位元組一樣、重播不查、限流、逾時）。提示 prompt
#   的段落位置、事實證據與 grounding 的純函式測試在 practice-chat/hint_test.ts，這支從這張起也進清單
#   （之前教練提示的 prompt 與品質門在 CI 沒有守門）。
# - #168 主審第 1 輪的修正：叫模型之前還能等引用多久（practice-chat/single_shot_test.ts）與放了貼文的那一發
#   失敗時不存候選原文（practice-chat/telemetry_test.ts），這兩支從這張起也進清單（之前單發的時間預算與
#   ai_logs 失敗列的格式在 CI 沒有守門）。
# - 生活圈 PR-10 的足跡記憶（私訊端）：circle_footprint_memory_test.ts 是 7 天窗、只算對她的互動、每則貼文
#   留一筆、優先序、按讚彙總、每行 60 字與整段上限、信封封口與查詢的 fail-open；circle_footprint_handler_test.ts
#   從 HTTP 請求驗到 system prompt（足跡接在穩定前綴最後面、旗標關或沒帶同意時逐位元組一樣、查不到或 1.5 秒逾時
#   只放常駐的那條、守門的標籤只在注入時才攔）。prompt 這一層的形狀在 prompt_test.ts，同意欄位在 validate_test.ts。
#   circle_footprint_flag_off_golden_test.ts 是旗標關、沒帶同意、關係列是別位她、教練提示與拆解卡時的固定答案：
#   資料庫、RPC、模型、log 與回應照發生順序排成一串，跟足跡接線前的 main（d1fe303b）實際跑出來的比（#175 主審第 1 輪 P3）。
# - 生活圈 PR-4c 的讀取 mode：circle_feed_test.ts 是 feed 的純函式；circle_feed_handler_test.ts 用假 DB
#   驗只顯示抽到的她、有條件領域與停用爆文的過濾、分頁、單串與個人頁，以及旗標關時既有路徑不變。
# - tools/v3-card-check-eval/check_test.ts 守回覆卡三項檢查的離線驗證工具（#127 規格 6.2）：資料、送給模型的只有對話與
#   卡片文字、付費閘門（沿用 #126 的規則）、一張接一張送的流程、合併與報表。假的 fetch 與假的檔案，不連網、不寫檔；
#   它放在 tools/，合併時不會觸發 Edge 部署。
# - tools/v3-card-variety-blackbox 的六支測試守回覆卡盲選工具（#125、#127 規格第 8 節）：真跑的付費閘門與兩臂開關、寫卡串流
#   的旁聽、題庫、逐張標的盲選表（含第 4 輪的舊題與第一張卡）、算分。假的 fetch 與記憶體裡的資料，不連網、不寫檔；也放在 tools/，
#   不會觸發 Edge 部署。
# - tools/circle-reply-sample/run_test.ts 守生活圈 AI 回覆的離線抽檢工具（PR-7c，規格 16）：200 則情境接得上、
#   組得出 prompt、不含決策閘會擋的字；真跑的付費閘門與預算守門；dry-run 不連網、整條走 production 的生成。
#   不寫檔；也放在 tools/，不會觸發 Edge 部署。
# - tools/eval-kit/mod_test.ts 守評測工具的共用呼叫程式：每一筆都留下原文、停止原因與用量；呼叫失敗記固定代碼、整批停，
#   不會安靜變成空值；請求的 thinking、effort、max_tokens 跟正式環境用同一份設定。最後一支會掃 tools/：新的檔案自己寫了
#   模型網址就失敗（清單只列 2026-12-12 以前的舊工具，只能變短）。假的 fetch 與記憶體裡的流水，不連網、不寫檔。
# - practice-chat 的 log：logger_test.ts 驗 error、message、failureClass 這三個放錯誤字串的欄位，記之前
#   先把網址與 uuid 換掉、最多 160 字；其他欄位（例如 sessionId）與沒有要換的 log 逐位元組不變。
# - practice-chat/claude_test.ts 守 Claude 呼叫（stub fetch，不連網）：Messages API 的形狀、prompt 快取，以及
#   HTTP 200 但內容是空的（`claude_empty_body`）或不是 JSON（`claude_invalid_json`）時只丟固定代碼。規格修訂
#   四十九加入；這支之前不在清單裡，請求形狀、快取、讀內容時逾時這幾條（含修訂四十六加的兩條）之前只在本機
#   跑。`claude_invalid_json` 本來就有清單裡的 circle_footprint_handler_test.ts 用真的 callClaude 驗。
# - practice-chat 的資料庫替身 handler_test_fake.ts 開始記下 select 的 `.eq()`／`.not()` 條件（#179）。用到它的
#   cost_fuse_handler_test.ts（Phase 5 WP2 成本保險絲在 handler 裡的接線）與 memory_summary_test.ts（WP3 拆解卡
#   寫回記憶摘要）從這張起也進清單；之前這兩支不在清單裡，只在本機跑。
# - 共用粗話詞表（_shared/crude_offense.ts）的呼叫端：game_fsm_test.ts（Game 的「油膩」）、offense_ladder_test.ts
#   （冒犯階梯）、debrief_card_test.ts（拆解卡的代稱與教練教唆檢查）從 #192 主審第 1 輪起也進清單。之前詞表的
#   日常句子與判法在 CI 只由 _shared 的測試守，這三支呼叫端只在本機跑。
# - practice-chat/practice_guide_test.ts 守首局引導的帳號進度 mode：開關關時照舊回 400 invalid_mode、帳號只取自
#   登入身分、多的欄位一律退回、讀不到回 503 不給空白快照、不叫模型也不扣額度，RPC 參數名對 migration 原文。
#   資料庫規則的 PGlite 版（practice_guide_migration_postgres_test.ts）在 CI 的 Postgres 步驟跑。
# - PGlite（WASM Postgres）測試由 CI 的 Postgres 步驟另外跑，這裡用 --ignore
#   排除 analyze-chat 目錄裡的那幾支。
# - 權限只給 --allow-env --allow-read：測試不得寫檔、不得連網。npm／遠端模組
#   下載屬模組解析，不歸 --allow-net 管。
# - ops-digest 整個目錄也跑（維運每日摘要，2026-12-25）：哪一天、密鑰、摘要文字、請求流程，以及
#   排程 workflow 的固定條件（workflow_source_test.ts 讀 .github/workflows/ops-daily-digest.yml）。
#   它的日帳 migration 真 Postgres 版（ops_daily_snapshots_migration_postgres_test.ts）在 CI 的
#   Postgres 步驟跑。共用的 Discord 發送工具在 _shared/ops_notify_test.ts；webhook 的通知文字在
#   revenuecat-webhook/ops_notice_test.ts，兩個目錄本來就整個跑。
# - 練習室升溫改版 PR 1（PRACTICE_HEAT_SCORING，預設關）：practice-chat/stagnation_test.ts 守「只問不聊／急著
#   幫忙／回太短」只看最近六則的算法；heat_scoring_handler_test.ts 從 handler 進，守開關三種狀態、Game 連問
#   那一句不加分與原因、落帳記段數、新手沒有這個鎖，以及同一份選項有傳到提示與拆解卡。
# - 練習室升溫改版 PR 3（同一個開關）：practice-chat/heat_rules_test.ts 守規則本身——沒接住最多 0 分、四種合理
#   的拒答不加不減、她不想講又問的三種認法與保底扣分、提示不教他又問、整段上限是 100 時直接放行，以及
#   認字規則遇到一長串重複的字不會卡住；heat_rules_handler_test.ts 從 handler 進，守八步表的數字、開關三種
#   狀態、跟 PRACTICE_SCORE_PREMISE_GATE 開著關著一起跑、紀錄的 heatPressed、存過的提示再端出來。這張改到
#   temperature.ts，所以它原有的三支測試（temperature_test.ts、learning_state_test.ts、score_premise_test.ts）
#   一起進清單。
# - 練習室升溫改版 PR 6（同一個開關）：practice-chat/heat_pace_test.ts 守算法本身——越熱越難升的四段折數與
#   落點、起點越高落點不會越低、Game 熟悉度的三段折數、原因最後才定、開口約的五種寫法、多久聊得到曖昧與
#   邀約；heat_pace_handler_test.ts 從 handler 進，守開關三種狀態與一關一開、換場、換人、存檔讀不到、撞到
#   別的請求、跟 PRACTICE_SCORE_PREMISE_GATE 開著關著一起跑。這張改到 game_state.ts，所以它原有的測試
#   （game_state_test.ts）一起進清單；評測工具多的兩個選項由
#   tools/practice-difficulty-bakeoff/bakeoff_test.ts 守（假的模型，不連網）。
# - 練習室升溫改版 PR 6 的另一張「小失誤補得快」（同一個開關；要先套 20261231120000_practice_heat_refill.sql）：
#   practice-chat/heat_refill_test.ts 守規則本身——規格的例子（70 度 −4、+4、+1）、最多記 8、0 分與不計分的
#   那一句不動、越界與貶低不記；heat_refill_handler_test.ts 從 handler 一輪接一輪跑——兩個請求同時進來、
#   同一則重送、寫入成敗不明就不再寫、函式不存在才走舊的、讀寫永遠不回來也在期限內回 200、同一場換角色
#   不帶、每一場從 0 開始；
#   heat_refill_unapplied_golden_test.ts 守「計分開著、migration 還沒套」四面逐位元組等於基準（只多一次
#   讀不到的待補）。資料庫那一支的 PGlite 版（heat_refill_migration_postgres_test.ts）在 CI 的 Postgres 步驟跑。
# - 練習室升溫改版 PR 4（PRACTICE_HEAT_RESPONSE，預設關）：practice-chat/heat_response_test.ts 守規則本身——
#   三種難度的溫度階、骰子表、0 到 100 度她讀到的好感、升溫紀錄怎麼寫與讀回、認字遇到一長串重複的字不會
#   卡住；heat_response_plan_test.ts 守接進她這一輪指令的部分——100 位角色則數不變、「都成立才擲」逐項、
#   每 10 輪的次數、要緊的事先顧、溫度不改邀約、她說不想講他又問；heat_response_handler_test.ts 從 handler
#   進，守開關三種狀態與三支開關各自獨立、她講出標題或分數會被擋下重寫、存檔讀寫、同一則重送、兩個請求
#   同時進來、落帳失敗、開關一關一開。
# - 練習室升溫改版 PR 5（同一個開關）：practice-chat/invite_reading_test.ts 守認字——他是不是在約、她怎麼回
#   （改期、先保留、不要、明說不想見面、以後也不要）、做某件事的「以後別約」不記、很長的字不會卡住；
#   heat_invite_test.ts 守規則本身與她讀到的字——邀約只有一句而且跟本輪回應方式同一個判斷、Game 只剩一套
#   階段、17 分時他開口約不算夠熟、回暖一輪一階、畫面上的階段字、存檔的壞值；heat_invite_handler_test.ts
#   從 handler 一輪接一輪跑——還在意時畫面寫「先聊原本的話題」、拒絕記在哪一場、「以後也不要約」換場換模式
#   都記得而換人不帶、同一則重送、兩個請求同時讀、較舊的請求晚寫入、存檔寫失敗、開關關著一個位元都不動。
# - 練習室升溫改版 PR 7（同一個開關，提醒另有 PRACTICE_PROBE_REMINDER，預設關）：practice-chat/heat_probe_test.ts
#   守規則本身與她讀到的字——100 位角色換成「你對他好奇的時候」、20 句舊指令一句不剩、提醒的時機與各難度
#   間隔、不提醒的情況逐項、他回答的那一輪、沒探過就沒有接穩或沒接穩、接穩跟平常接住同分、「我說過」那
#   一條改寫前後逐句相同而且不會卡住；heat_probe_handler_test.ts 從 handler 進，守三支開關每一種組合、只開
#   提醒什麼都不變、一般模式不動、不扣分的四種話、「不要再考我」截短換場都記得、換角色不帶、同一則重送、
#   兩個請求同時讀、存檔寫失敗、判定壞掉、守門與模型呼叫次數。
# - 練習室升溫改版 PR 9（同一個開關）：practice-chat/heat_offence_test.ts 守規則本身——判斷器多讀的三級說明與
#   一般模式那一段跟規格一字不差、只在回應打開時出現一次而且接在 boundary 那行後面、貼提示的那一句拿掉、
#   貶低她只算一項、分數表雜湊跟基準相同、冷回那一行、saysTheSameAsHint 跟參考寫法逐句相同而且不會卡住；
#   heat_offence_handler_test.ts 從 handler 進，守三支開關每一種組合、一般模式只在三次封鎖也開著時多那一段、
#   原封貼提示被判有壓迫感照扣、三次封鎖的節奏、判定壞掉、同一則重送、帳本與請求模式不一致、模型呼叫
#   次數與扣點之後的時間。
# - 練習室升溫改版 PR 8（同一個開關；送給模型的指令＋送了新欄位的提示請求在組回應那一刻的過濾；拆解卡不過濾）：practice-chat/heat_coach_test.ts
#   守指令的規則——她不談邀約（還在意、明確拒絕過）時提示與拆解卡指令多的那幾行、換掉的每一句剛好命中
#   一次；invite_hold_serving_test.ts 守組回應的那支純函式——五條規則跟規格逐字相同、每一個分支、誤判
#   範例、線性時間；heat_coach_handler_test.ts 從 handler 進，守開關每一種組合、只讀這位角色自己的存檔、
#   拆解卡看帳本的模式，以及模型回來以後只差允許的那幾樣（每一筆 RPC 含存檔、發數、狀態碼跟關著相同；
#   沒送新欄位的請求提示不過濾、拆解卡不過濾，回應跟關著逐位元組相同；只給一句方向的那一顆不扣聊天額度）——提示七條路、拆解卡九種模式
#   組合、扣點矩陣、換角色、主審各輪抓到的案例（含期限邊界：她最後一則 500 個「傳」）都在裡面。
# - 提示：App 一定拒收的那一份不扣點（不掛開關）：practice-chat/hint_app_contract_test.ts 守「App 收不收得下」那支
#   純函式——空白的定義是 JS trim() 與 Dart trim() 兩個集合的聯集（多的那一個是 U+0085）、每一個拒收條件，
#   以及樣本檔 test/fixtures/practice_hint_app_contract.json 就是它算的（Flutter 那一支拿同一份樣本跑 App
#   真正的解析）；hint_app_unreadable_handler_test.ts 從 handler 進，守要扣點的那兩刻（現寫落帳前、
#   領走結算前）：App 拒收又會扣點的不落帳、不扣點；選哪一發、預先寫存什麼、不扣點的路都照舊。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# 部署後版本核對腳本的離線測試（不連網、不用權杖）；也比對部署清單與核對清單一致。
bash tools/ci/edge-deploy-verify.test.sh

pglite_tests=(
  supabase/functions/analyze-chat/opener_two_stage_migration_postgres_test.ts
  supabase/functions/analyze-chat/retention_cleanup_migration_postgres_test.ts
  supabase/functions/analyze-chat/stream_runs_decision_kind_migration_postgres_test.ts
  supabase/functions/analyze-chat/opener_flow_handler_test.ts
  supabase/functions/ops-digest/ops_daily_snapshots_migration_postgres_test.ts
  supabase/functions/ops-digest/ops_daily_snapshots_admin_read_postgres_test.ts
)
ignore_list="$(IFS=,; echo "${pglite_tests[*]}")"

deno test --allow-env --allow-read \
  --ignore="${ignore_list}" \
  supabase/functions/analyze-chat \
  supabase/functions/_shared \
  supabase/functions/keyboard-reply \
  supabase/functions/keyboard-assist \
  supabase/functions/submit-feedback \
  supabase/functions/revenuecat-webhook \
  supabase/functions/ops-digest \
  supabase/functions/coach-chat/prompts_test.ts \
  supabase/functions/coach-chat/generation_test.ts \
  supabase/functions/coach-chat/validate_test.ts \
  supabase/functions/coach-chat/clarification_policy_test.ts \
  supabase/functions/coach-chat/semantic_critic_test.ts \
  supabase/functions/practice-chat/moments_schedule_test.ts \
  supabase/functions/practice-chat/moments_migration_source_test.ts \
  supabase/functions/practice-chat/moments_slot_states_migration_source_test.ts \
  supabase/functions/practice-chat/moments_images_migration_source_test.ts \
  supabase/functions/practice-chat/moments_constants_test.ts \
  supabase/functions/practice-chat/moments_image_gate_test.ts \
  supabase/functions/practice-chat/moments_time_test.ts \
  supabase/functions/practice-chat/moments_prompt_test.ts \
  supabase/functions/practice-chat/moments_validate_test.ts \
  supabase/functions/practice-chat/moments_handler_test.ts \
  supabase/functions/practice-chat/moments_edge_contract_test.ts \
  supabase/functions/practice-chat/moments_generated_only_source_test.ts \
  supabase/functions/practice-chat/moments_dispatch_test.ts \
  supabase/functions/practice-chat/moments_image_gen_test.ts \
  supabase/functions/practice-chat/moments_image_flow_test.ts \
  supabase/functions/practice-chat/moments_image_sweep_test.ts \
  supabase/functions/practice-chat/visible_text_guard_test.ts \
  supabase/functions/practice-chat/moments_memory_test.ts \
  supabase/functions/practice-chat/time_context_test.ts \
  supabase/functions/practice-chat/logger_test.ts \
  supabase/functions/practice-chat/index_test.ts \
  supabase/functions/practice-chat/free_trial_test.ts \
  supabase/functions/practice-chat/practice_guide_test.ts \
  supabase/functions/practice-chat/agency_flag_off_equivalence_test.ts \
  supabase/functions/practice-chat/chat_model_routing_test.ts \
  supabase/functions/practice-chat/standard_agency_classifier_test.ts \
  supabase/functions/practice-chat/prompt_test.ts \
  supabase/functions/practice-chat/practice_persona_test.ts \
  supabase/functions/practice-chat/validate_test.ts \
  supabase/functions/practice-chat/hint_test.ts \
  supabase/functions/practice-chat/circle_content_types_test.ts \
  supabase/functions/practice-chat/circle_roster_test.ts \
  supabase/functions/practice-chat/circle_viral_posts_test.ts \
  supabase/functions/practice-chat/circle_viral_source_test.ts \
  supabase/functions/practice-chat/circle_calendar_test.ts \
  supabase/functions/practice-chat/circle_world_test.ts \
  supabase/functions/practice-chat/circle_schedule_test.ts \
  supabase/functions/practice-chat/circle_counts_test.ts \
  supabase/functions/practice-chat/circle_policy_test.ts \
  supabase/functions/practice-chat/circle_validate_test.ts \
  supabase/functions/practice-chat/circle_global_migration_source_test.ts \
  supabase/functions/practice-chat/circle_user_layer_migration_source_test.ts \
  supabase/functions/practice-chat/circle_retention_migration_source_test.ts \
  supabase/functions/practice-chat/circle_cost_test.ts \
  supabase/functions/practice-chat/claude_test.ts \
  supabase/functions/practice-chat/deepseek_test.ts \
  supabase/functions/practice-chat/circle_store_test.ts \
  supabase/functions/practice-chat/circle_thread_plan_test.ts \
  supabase/functions/practice-chat/circle_prompt_test.ts \
  supabase/functions/practice-chat/circle_review_test.ts \
  supabase/functions/practice-chat/circle_draft_test.ts \
  supabase/functions/practice-chat/circle_generate_test.ts \
  supabase/functions/practice-chat/circle_feed_test.ts \
  supabase/functions/practice-chat/circle_feed_handler_test.ts \
  supabase/functions/practice-chat/circle_user_store_test.ts \
  supabase/functions/practice-chat/circle_reply_test.ts \
  supabase/functions/practice-chat/circle_crude_test.ts \
  supabase/functions/practice-chat/circle_reply_prompt_test.ts \
  supabase/functions/practice-chat/circle_reply_gen_test.ts \
  supabase/functions/practice-chat/circle_report_test.ts \
  supabase/functions/practice-chat/circle_activity_test.ts \
  supabase/functions/practice-chat/circle_dm_quote_test.ts \
  supabase/functions/practice-chat/circle_dm_quote_handler_test.ts \
  supabase/functions/practice-chat/single_shot_test.ts \
  supabase/functions/practice-chat/telemetry_test.ts \
  supabase/functions/practice-chat/circle_footprint_memory_test.ts \
  supabase/functions/practice-chat/circle_footprint_handler_test.ts \
  supabase/functions/practice-chat/circle_footprint_flag_off_golden_test.ts \
  supabase/functions/practice-chat/cost_fuse_handler_test.ts \
  supabase/functions/practice-chat/memory_summary_test.ts \
  supabase/functions/practice-chat/game_fsm_test.ts \
  supabase/functions/practice-chat/offense_ladder_test.ts \
  supabase/functions/practice-chat/debrief_card_test.ts \
  supabase/functions/practice-chat/stagnation_test.ts \
  supabase/functions/practice-chat/heat_scoring_handler_test.ts \
  supabase/functions/practice-chat/heat_rules_test.ts \
  supabase/functions/practice-chat/heat_rules_handler_test.ts \
  supabase/functions/practice-chat/heat_pace_test.ts \
  supabase/functions/practice-chat/heat_pace_handler_test.ts \
  supabase/functions/practice-chat/heat_refill_test.ts \
  supabase/functions/practice-chat/heat_refill_handler_test.ts \
  supabase/functions/practice-chat/heat_refill_unapplied_golden_test.ts \
  supabase/functions/practice-chat/heat_response_test.ts \
  supabase/functions/practice-chat/heat_response_plan_test.ts \
  supabase/functions/practice-chat/heat_response_handler_test.ts \
  supabase/functions/practice-chat/invite_reading_test.ts \
  supabase/functions/practice-chat/heat_invite_test.ts \
  supabase/functions/practice-chat/heat_invite_handler_test.ts \
  supabase/functions/practice-chat/heat_probe_test.ts \
  supabase/functions/practice-chat/heat_probe_handler_test.ts \
  supabase/functions/practice-chat/heat_offence_test.ts \
  supabase/functions/practice-chat/heat_offence_handler_test.ts \
  supabase/functions/practice-chat/heat_coach_test.ts \
  supabase/functions/practice-chat/heat_coach_handler_test.ts \
  supabase/functions/practice-chat/invite_hold_serving_test.ts \
  supabase/functions/practice-chat/hint_app_contract_test.ts \
  supabase/functions/practice-chat/hint_app_unreadable_handler_test.ts \
  supabase/functions/practice-chat/game_state_test.ts \
  supabase/functions/practice-chat/temperature_test.ts \
  supabase/functions/practice-chat/learning_state_test.ts \
  supabase/functions/practice-chat/score_premise_test.ts \
  supabase/functions/practice-chat/self_consistency_test.ts \
  supabase/functions/practice-chat/own_words_test.ts \
  supabase/functions/practice-chat/self_consistency_own_words_test.ts \
  supabase/functions/practice-chat/self_consistency_rewrite_handler_test.ts \
  supabase/functions/practice-chat/self_consistency_prompt_limit_baseline_test.ts \
  supabase/functions/practice-chat/self_mixup_test.ts \
  supabase/functions/practice-chat/self_mixup_trigger_handler_test.ts \
  supabase/functions/practice-chat/self_mixup_baseline_test.ts \
  supabase/functions/practice-chat/self_mixup_trigger_baseline_test.ts \
  supabase/functions/delete-account/cleanup_alert_test.ts \
  tools/gen-moment-stock-images/stock_assets_test.ts \
  tools/practice-agency-eval/cache_probe_test.ts \
  tools/practice-difficulty-bakeoff/bakeoff_test.ts \
  tools/new-topic-two-stage-eval/run_test.ts \
  tools/eval-kit/mod_test.ts \
  tools/v3-card-check-eval/check_test.ts \
  tools/v3-card-variety-blackbox/run_test.ts \
  tools/v3-card-variety-blackbox/out_dir_test.ts \
  tools/v3-card-variety-blackbox/question_set_test.ts \
  tools/v3-card-variety-blackbox/card_sheet_test.ts \
  tools/v3-card-variety-blackbox/card_sheet_r4_test.ts \
  tools/v3-card-variety-blackbox/card_score_test.ts \
  tools/circle-reply-sample/run_test.ts
