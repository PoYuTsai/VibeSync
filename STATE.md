# STATE：練習室升溫 PR 4「溫度真的影響她怎麼回」

- 分支 `claude/practice-heat-pr4`，基準 main `450d13cc0aca6ecabbf028909ac6ed0b2dd3f6cb`。
- 依據：Bruce〈練習室升溫：完整規格〉PR 4（複本在 `~/work/vibesync-review-archive/2026-12-30-practice-heat-reference/spec/`）。Eric 2026-12-30「繼續做」。
- 新 server-only 開關 `PRACTICE_HEAT_RESPONSE`（`true`／`test` 只給 TEST_EMAILS／其他＝關；只在 agency `on`、新手與 Game 生效），沒設。沒有 migration、沒有改 App。

## 做了什麼

- `heat_response.ts`：溫度階、24 格骰子、擲中後的指令、她讀到的好感、優先順序例外、升溫紀錄（`replyStyle.probe`，帶 `at`／`session`／`before`／`move`）。
- `turn_response_plan.ts`：`inContext`、結果多選填的 `heat`、她說不想講他又問改排 `direct_boundary`／`soft_deflect`、要緊的事先顧。
- `prompt.ts`、`reply_style_state.ts`、`handler.ts`、`visible_text_guard.ts`：接線、存檔、好感標題守門（文字修補完再檢查一次）。
- 測試：`heat_response_test.ts`（15）、`heat_response_plan_test.ts`（16）、`heat_response_handler_test.ts`（21）、等價測試新增；三支進 CI 清單。

## 驗證（head `3d0bf6219`）

- `deno test -A supabase/functions/practice-chat`：3,342 passed、0 failed、1 ignored。
- `bash tools/ci/edge-contract-tests.sh`：5,751 passed、0 failed、1 ignored。

## 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存：`~/work/vibesync-review-archive/2026-12-30-practice-heat-pr4/`。

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `459fedf6735bf7fe7a31a5688c406fe6464d326a` | `9a6077feab3f238e4bc0e906e2ad9e478193b50d15d0d4930a7b5be79e7298ec` | `cf752cc302d08df4a0e839f9af6720ff38a83b31aa7cd8fd421e81a5f241c693` | BLOCKED |
| 2 | `3d0bf62198eab8fd1ace4bf925bd65050245fb29` | `c213a6d65c9a1e7bae30f02ebc37e3ef74382c82ea3afb666b2531a159ac5ecc` | `0a59fcc1c3db701e94e8e319a8ac5bc19d468c7ece6ecafad8993ec5550f45b4` | APPROVED_WITH_RISK |

- 第 1 輪封包把「開著時併發不得比依序多說」列為擋，比 `AGENTS.md` PR Review Tiers 第 1 點嚴（關著的功能只擋關著也到得了的、多扣點、錯帳號、別人的資料、資料遺失等）；第 2 輪封包明寫更正，主審照更正後的標準判。
- 主審確認：關著（含一般模式開著、agency off／shadow、壞存檔）688 組四面逐位元組相同；好感標題兩次命中的失敗路徑不扣點、不寫 `probe`。
- APPROVED_WITH_RISK 的風險接受：Eric 2026-12-30「接受 推」。

## 開 `PRACTICE_HEAT_RESPONSE` 前要處理

1. P2 兩個不同的下一句同讀一份存檔時各多說一次；較舊請求晚寫入蓋掉新紀錄後可連兩輪多說。要存檔版本號或改 RPC（migration）。
2. P2 第一次存檔失敗、溫度跨階後重送，會從沒多說變成多說；重送重新判分會改變下一輪資格。
3. P2 回報 Bruce（認字規則是他定的）：「剛買了幾杯咖啡」被 `plainlyAsks` 當成問句，新手與 Game 開 `truncate` 時一則變兩則；「聊到現在，你對他的好感有增加嗎？」會被誤擋重寫。
4. P3 `stagnation.ts:62` 平方級回溯（PR 1 既有）。
5. 規格「每 10 輪次數表」第三階實測 1.47／1.83／1.73，低於規格 1.7–2／2.1–2.6／2.1–2.6（原因：那幾輪本來就排了第二件事）；回報 Bruce 決定要不要把 24 格改 16 格。
6. 她說不想講他又問時換動作，則數跟著該動作的最少則數規則變（規格的直接結果，保留）。
7. 基準既有（不是這張造成）：開記憶摘要且同一對話換角色時，生成前清掉舊角色摘要，回 500 也不復原。

## 還沒做

- 升溫剩 PR 5、7、9、8 與「小失誤補得快」。

---

# STATE：練習室升溫 PR 2「溫度計看得懂」（App）

- 分支 `claude/practice-heat-pr2`，基準 main `450d13cc0aca6ecabbf028909ac6ed0b2dd3f6cb`（已含升溫 PR 1、3、6 拆分版）。
- 依據：Bruce〈練習室升溫：完整規格〉PR 2（複本在 `~/work/vibesync-review-archive/2026-12-30-practice-heat-reference/spec/`）。Eric 2026-12-30「繼續做」。
- 沒有開關，跟著下一版 App。不改伺服器、不改請求或回應格式、不改資料模型。

## 做了什麼

- 新檔 `practice_temperature_copy.dart`：17 句原因對照（只在分數方向對得上時顯示，否則退回「這輪有升溫／持平／降溫，先放慢」）、滿 100 又接住寫「這次有接到，已經滿了」、三段熟悉度（還不太熟／慢慢變熟／快混熟了，滿 40 照伺服器的字）。
- `practice_chat_screen.dart`：溫度計改 StatefulWidget；泡泡用 `ValueNotifier<int>` 回報還有幾則在跳，歸零溫度計才換成這一輪；中途再送、換場、重來直接顯示當下狀態；原因最多兩行；±0 灰色。
- 測試：`practice_temperature_copy_test.dart`（12）、`practice_chat_screen_style_test.dart` 新增 15 條並改舊的一條。17 句伺服器原文都讀 `.ts` 檔比對，目前全部已在伺服器；「先聊原本的話題」伺服器還沒有，測試會在它加上那天提醒。

## 驗證

- `flutter analyze --no-pub`：No issues found。
- practice_chat 三個測試目錄：2,614 passed。
- 改前改後截圖 36 張：`~/work/vibesync-review-archive/2026-12-30-practice-heat-pr2/shots/`。

## 審查層級

不屬 R2/R3（App 畫面邏輯）：CI 綠＋執行證據，接手的 session 讀差異給結論。本 session 讀完差異與截圖：APPROVED。CI 要等推上去才有。

## 跟規格的出入（待 Eric／Bruce 看）

- 切背景再回來：她的泡泡若在背景沒跳完，回來後溫度計跟著泡泡跳完才換（分數不會錯）。
- 320 寬配 1.4 倍字、最長那句會排成兩行，溫度計那一輪高一行。
- Bruce 參考補丁裡進度條 600 毫秒漸變動畫，規格 PR 2 沒寫，沒加。

## 還沒做

- 沒推、沒併 main。併了之後要出新 build 才看得到。
