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
