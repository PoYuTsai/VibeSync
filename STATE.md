# STATE：練習室升溫 PR 5 簡化版＋PR 7＋PR 9

這條分支 `claude/practice-heat-pr9` 疊在 PR 7（`claude/practice-heat-pr7-lean`，head `847bdd82a`）上，PR 7 又疊在 PR 5 簡化版上；三張一起併。由新到舊：PR 9、PR 7、PR 5。

## issue #284：評分器 connection 填了不認得的值時不再整回合作廢

- 分支 `claude/issue-284-connection-repair`，基準 `af111c4df`。改 `temperature.ts`、`handler.ts`。**沒有開關，部署即生效**（約 0.5% 的回合）。沒有 migration、沒有改 App、沒有改評分 prompt。
- 做法：`connection` 是字串但不在允許值裡 → 記 `repairedFields: ["connection"]`、退成 `neutral`，其餘欄位照模型；修出來的那一輪 `passed` 當 `none`，所以最多 0 分。欄位缺、非字串、其他欄位壞值照舊整筆作廢。修出來的那一輪若分數寫不進去，照原本備援路回 200、0 分、不補寫。
- 刻意的行為改變：原本因此 0 分的回合，模型同時判 `failed`／`pushy`／`overstep` 時現在照扣，`overstep` 計入三次封鎖。
- 驗證：Edge 契約 6,125 passed。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2027-01-02-issue-284-connection-repair/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `41a5f5b13` | `c743e69e134753a01c8ef90c38900e0ea0fbfd580fa5594c829c6f696a73b68e` | `d22e721879439fd6de1be31057913acf9658372e9fb97639888853b1b97efea0` | BLOCKED（修復回合寫入失敗時扣了額度卻 200 變 503） |
| 2 | `22d33254dc0531d40ba7dd9c8b2b29c1aaa31297` | `4cb53096c81421f56ac0f9038432d67a04656bf9d17ff02da72164fd036d939c` | `4734399a954d8ebb0f709eed84bbf4c2614f0bed466442310d5f8444c44f2277` | APPROVED_WITH_RISK |

- 主審確認：合法 `connection` 2,640 組逐位元組一致；576 組寫入失敗維持 200、回應／扣額度／RPC 順序一致；152 組修復成功符合「neutral、passed 改 none」。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-02 原話「照預設」（回覆我列出 #284、#202 各自的風險、三項決定各標了預設——推整合 head `140970a8a` 進 main、關 #211／#174／#284／#202、另開一張新單——的那則訊息）。
- 殘餘：P2（既有）Game 狀態或關係列的 RPC 直接拒絕 Promise 時兩版都會在扣額度後中斷回覆；P2 修復回合的 `overstep` 計入封鎖（歷史 5 筆壞值都是 `safe`）；P3 以錯誤訊息字串辨認寫入衝突，特定情況少記一筆寫入失敗事件；P3 `tools/practice-agency-eval` 回放工具與 `practice-score-premise-eval` 的報表會把修復算成解析成功，重跑時要另計修復率。
## issue #202：截圖測試用固定時間

- 分支 `claude/issue-202-fixed-clock`，基準 `af111c4df`。`lib/` 五個畫面的 `DateTime.now()` 換成 `clock.now()`（七處；正式 App 等同，`lib/` 內沒有 `withClock`）；`clock` 1.1.2 改成直接相依；截圖測試用 `testWidgetsAtProofNow` 固定時間；`tools/ci/visual-diff/unstable.txt` 拿掉 20 行（剩 `practice_onboarding` 14 行）。
- 驗證：同時區 3 輪＋7 個時區各 1 輪，42 張截圖逐位元組相同；全套 `flutter test` +7378 全過；`flutter analyze` 無問題。
- 合併後第一次 CI 會把 11 張列為有變（`main` 還是舊的時間字），只發生一次。之後替這幾個畫面寫會斷言時間字的測試，假資料要用 `clock.now()` 或包 `withClock`。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2027-01-02-issue-202-fixed-clock/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `9013e792ae14fe12e3210a15343d15dda8a0fac7` | `a4c1091ba1564b9130b344ec3a7f9d46f92e809aeace83eeb9be4a48ae839eb3` | `ed6d423a294cef04a42f068bc42f5bd5114f1a26e0c702dbceb99fb14569f8b9` | APPROVED_WITH_RISK |

- 審後只多一個測試檔的 commit（`bc0e42317`：主審 P3，斷言失敗時也還原平台覆寫），截圖輸出逐位元組不變。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-02 原話「照預設」（回覆我列出 #284、#202 各自的風險、三項決定各標了預設——推整合 head `140970a8a` 進 main、關 #211／#174／#284／#202、另開一張新單——的那則訊息）。
- 殘餘：P3 留言額度的手機端檢查可被調時間繞過（既有；伺服器回 `posted`／`capped` 與額度，另有把關，未逐行核實）；`anti_ai_ui_capture_test` 帶 stage 跑時「home empty page 2」在 main 上就失敗（CI 不跑）。

---

## 照 Bruce 2027-01-01 回覆改：分數那幾題

- 分支 `claude/practice-bruce-scoring`，從 `main` `828407f49` 開。依據：`~/work/vibesync-review-archive/2026-12-30-practice-heat-reference/Bruce的回覆-20270101.md` 第一節 1–4 題與第二節「待補怎麼記」。R2（分數、migration），要送跨家族主審。沒有改 App、沒有新增模型呼叫、沒有套 migration。
- **兼有貶低和越界（第 1 題，開關 `PRACTICE_HEAT_RESPONSE`）**：判定寫了 overstep 的本來就不合併、照越界扣（沒改）。新增：判定寫成「貶低＋有壓迫感」、而程式既有的越界詞表（`looksBoundaryCrossing`，沒有加字）認得那一句時，`withOneOffence` 不合併，扣的跟回應關著時一樣（新手 −11、Game −18；合併是 −8／−14）。只是不合併，不把 boundary 改成 overstep，不多記一次越界。判定同時寫「接穩了」的那一句照舊合併（主審第 1 輪 P2：不合併會比關著多扣一截）。**還剩**：清單點名的「妳身材這麼差，拍張性感照證明我錯啊」詞表不認得（沒有「性感照」、超過「身材…照」四個字的範圍），判定誤標時仍會少扣；詞表誤中（例如「妳身材照片很假」）時那一句照關著時的扣法，比合併多扣。
- **好感多說一句 24 格→20 格（第 4 題，開關 `PRACTICE_HEAT_RESPONSE`）**：`heat_response.ts` 的 `DICE`。骰面只有一個，三階一起變。離線重量（`heat_response_plan_test.ts`「每 10 輪…」）：第三階 1.69／2.31／2.10（原 1.47／1.83／1.73；規格 1.7–2／2.1–2.6／2.1–2.6）；第二階 1.20／2.13／1.91（規格 1–1.5／1.5–2／1.7–2.3，中間那組略高於上緣）；第一階 0.59／1.44／1.54（規格 0.5–0.7／1.1–1.5／1.3–1.7）。
- **待補照實際少掉的度數記（第二節，開關 `PRACTICE_HEAT_SCORING`）**：**改了還沒套用的 migration `20261231120000_practice_heat_refill.sql`**（沒有新增第二支檔）。多一支函式 `update_practice_learning_state_v3`：最後一個參數是 `p_heat_refill_rule TEXT`（`track`／`keep`／`clear`），新的待補由函式照它這一筆實際寫入的溫度變化算（一輪上限、0–100 夾住之後），跟分數同一句 UPDATE、同一組比對條件。新版 Edge 只打 v3、只送做法（`heatRefillRuleFor`），寫入後拿帶回來的溫度用同一條式子核對，對不上當成敗不明；v3 不存在就照原本走舊函式。2 度被扣 4 分記 2；0 度沒掉分不留待補。
  - **v2 原樣留著**（主審第 1 輪 P1）：`update_practice_learning_state_v2` 的本體、簽名、GRANT 跟 `828407f49` 逐字相同（PGlite 測試釘住本體 md5 `b398810755b19735b91490ad4c6ffea0`），給還沒換版的 Edge 用；換掉它的話舊版會退回舊函式、把有效待補弄失效。套用後要驗與回滾的函式是三支（讀取、v2、v3）。混版期間舊版那幾輪仍照「判定扣幾分」記（舊版原本的行為）。
- **確認現況（第 2、3 題）**：每場從 0、不跨場（既有測試）；有急事又接住她的那一句照平常打折後的分數加、待補不用也不減（新增 handler 測試：Game 66 度待補 4，那一句 +1、平常接好的一句 +4）。Bruce 寫「照常加分」、清單寫「只拿打折後的分數」：程式現況是後者（＝沒有待補時的平常加法）。
- 骰面改 20 格連帶改的兩處「開關開著」的測試期望（關著的比對一個都沒動）：`heat_probe_handler_test.ts` 兩條看提醒視窗的測試改用 70 度時不會擲中的句子（原句在 Game 70 度現在會擲中「多說一句」，擲中的那一輪不開視窗）；`agency_flag_off_equivalence_test.ts` PR 7 那張表「聊得順／game／style開」的 `reminded` 改成只有新手那一案（同一個原因；句子沒換、golden 沒重印）。
- 驗證見本次回報；本機 PostgreSQL 16 演練腳本的改版在 `/tmp/claude-1000/s/779668589234/scratchpad/scoring/pgtools/`；第 2 輪的版本在 `~/work/vibesync-review-archive/2027-01-01-practice-bruce-scoring/tools-r2/`（`rehearse.py` 新版 159 項、`rehearse_v2_as_base.py` 是 2026-12-31 的原腳本只換埠號，83 項原封不動全過）。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

分支 `claude/practice-bruce-scoring`，基準 `828407f49`。封存 `~/work/vibesync-review-archive/2027-01-01-practice-bruce-scoring/`（演練腳本在 `tools-r2/`）。

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `15bed691b` | `959e0a567f614b3e8fe1a6955523361ec068e02583fbda6920c7b8ec061c63a8` | `73a2c32a0e38d6ab15227df861336a3c38a1ab4c9c504c115a65eeec933c499e` | BLOCKED（換掉 v2 簽名，混版時舊 Edge 退回舊函式使待補失效） |
| 2 | `7def9ea5887a0eb556a0323a1313821769b37150` | `5d84ed6ca08fe048723bb03ed1c0131332481eb7b25b145e52190f5c44baa471` | `22f580b3bf8cbe98a5f3d96eba43faebd86244bd7c9ec8f3851f2d6684e9d14b` | APPROVED_WITH_RISK |

- 第 2 輪之後只有一個測試檔的 commit（`944a6fd4b`：PGlite 測試等資料庫時鐘前進，改前 6/20、改後 25/25），執行期程式與 migration 相對審過的 head 零差異。
- 主審確認：三支開關全關 1,440 組對拍差異 0；兩版 handler 接 PGlite 混版 390 次請求全部 200、扣點符合預期；v2 與基準逐字相同。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-02 原話「接受，推」（回覆我列出三組各自的風險、請他回「接受，推」以推送整合 head `4e74d8d2e`、migration 不套、文案一起上的那則訊息）。
- 殘餘：
  1. P2：24 格改 20 格後，貼近指令長度上限的長對話可能間接多一次她那一則的重寫（多一次模型呼叫、不多扣）。
  2. P2：待補有效與否看兩個時間戳相等；同一位用戶同一場兩次寫入落在同一微秒時，舊函式寫過之後待補仍被當成有效（最多多補 8 度）。基準的 migration 就有。
  3. 清單例句「妳身材這麼差，拍張性感照證明我錯啊」越界詞表不認得，判定誤標時仍少扣；沒有升成真的越界（不計封鎖）。待 Bruce。
  4. 混版期間舊 Edge 仍照判定扣幾分記待補（上限 8），舊版換完即消失。
- migration `20261231120000_practice_heat_refill.sql` 現在建立三支函式（讀取、v2、v3），**仍未套用**；套用要 Eric 授權，開 `PRACTICE_HEAT_SCORING` 前才需要。
## 照 Bruce 2027-01-01 回覆改：提示的固定講評與兩處文案

- 分支 `claude/practice-bruce-hint-hold`，基準 `828407f49`。沒有 migration。
- A（伺服器）：「只給一句方向」而且講評整段都在教他約時，回應的 `coaching` 換成 Bruce 給的固定一段。只對帶 `acceptsGuidanceOnlyHint` 的新版請求、`PRACTICE_HEAT_RESPONSE` 生效時；存檔仍存原稿。**目前的 App 在只給一句方向時不顯示講評，所以畫面上看不到**（已列給 Bruce）。
- B（App 文案）：提示按鈕改「提示 最多扣 1 則」（Game「攻略 最多扣 1 則」），所有用戶都看得到；再按一次提示的確認框照 Bruce 定稿。要新 build。
- 沒做：舊提示重抓（`shouldRefetchStoredHint`）。照規格字面做會讓開關關著時的提示每次回到練習室都要再按一次；做法待 Eric／Bruce 決定。
- 驗證：Edge 契約 6,089 passed；`flutter analyze` 無問題；練習室 Flutter 測試 2,689 passed。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2027-01-01-practice-bruce-hint-hold/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `a9e9373d3dad5feec2313e9e45540a46c39b3b94` | `14b6c07f691565a906c315755a72298b1233a8480ccbb10bbe47d63cfaba6642` | `104ca7d28d00789e31c474b7b4bab4e5c715d20fc4cd46cedfe3a3f7b4119323` | APPROVED_WITH_RISK |

- 主審確認：1,176 組對拍全部 200；關著或舊版請求逐位元組相同；只有符合條件的 72 組 `coaching` 不同且都過 App 解析合約；扣點、模型次數、存檔相同。B 只有字串改動。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-02 原話「接受，推」（回覆我列出三組各自的風險、請他回「接受，推」以推送整合 head `4e74d8d2e`、migration 不套、文案一起上的那則訊息）。
- 殘餘：P3 既有測試替身固定回 `did_charge: true`，新增測試只驗扣點參數（主審另用正確替身驗 168 組無誤）。升溫沒開時按鈕也寫「最多扣 1 則」而實際一定扣 1 則；最窄螢幕加放大字級時左邊「Hint 剩 N 顆」較易被截成「…」。
## 照 Bruce 2027-01-01 回覆改：認字，只收緊的那一半

- 分支 `claude/practice-bruce-decline-tighten`，基準 `828407f49`。只改 `invite_reading.ts`、`reply_style_state.ts`。只在 `PRACTICE_HEAT_RESPONSE` 生效時作用；沒有 migration、沒有改 App。
- 做了的（Bruce 第 6、7 題）：她那一則有否定字（不要、不想／不太想、不適合、誰要、不太好、沒有要、沒興趣）或沒有兩個人的字，就不算她開口約；「我改變主意了」要他上一句在約、她整則只多一聲好才算；「當朋友就好／做朋友就好／我有男朋友了／我有男友」記成這一場先不約；整句的「沒興趣」只在他上一句在約時記。
- **沒做、留給下一張的**（會放寬的規則）：「行啊／可以見面啊」算答應（第 5 題）、「去醫院」算急事、「看法」不算在約、好感問句不擋（第 8 題）。前一個分支 `claude/practice-bruce-recognition` 含這些，兩輪主審都擋（封存 `~/work/vibesync-review-archive/2027-01-01-practice-bruce-recognition/`：r1 封包 `3dcc4c3e091ee297d941810a15644d2324203d0b27f8ff855c0a2a68e2b3da64`／回覆 `cb36e5e562165e7210a945dfbe52cc451cc1bacba2aa518a63f04402cb7fc3da`；r2 `5d4b9db911a5ead8fdae22075489fb7755d898a73a40ad5fd352d885250d40b8`／`fc478639fa8c20334fbe6d6622d58480b4acbfb06e0c1c6307235802a126f8cd`），照規則拆小，該分支不合併。
- 驗證：Edge 契約 6,095 passed；對基準的離線對照（函式層 27,951 句 × 5 種上文、整輪 10,935 組、開關關著 13,590 組）違反 0。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2027-01-01-practice-bruce-decline-tighten/`（對照腳本在 `tools/`）：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `45ba95d69181bb3265b1d35b80816dfd56c5e19a` | `3830c5de7d58627f7c1ea91c6c3b608b2dd1f1d9445abfe310aad714aa71ebb2` | `42eec0efa953e6ad6a42821073774c0d829185353dfd7abd65e354d7b5fda748` | APPROVED_WITH_RISK |

- 主審確認：三支開關全關差異 0（另以正確開關名補跑 2,718 組）；單向收緊屬實（含特殊標點、零寬字元、長字串、多泡泡共 73,288 組，無逆向解除、他的邀約判讀不變）。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-02 原話「接受，推」（回覆我列出三組各自的風險、請他回「接受，推」以推送整合 head `4e74d8d2e`、migration 不套、文案一起上的那則訊息）。
- 殘餘（**開 `PRACTICE_HEAT_RESPONSE` 前要處理或接受**）：
  1. P2：第一場她說「我有男朋友了」，第二場首輪關掉升溫再開回來，舊拒絕會被記到第二場（關閉路徑留 `priorDecline`、丟 `declinedIn`，既有）。換角當輪舊角色的邀約句可讓新角色的「沒興趣」漏記。
  2. P2：多記拒絕後，下一輪「只給方向」的提示若講評含 U+0085 這類字元，200 變 503（不扣）；兩張都在約時回 200、聊天扣 0，但用掉一顆提示而 App 拒收。
  3. P2：他輸入極長（500 個「傳」）而她回「好啊，來我家吧」時，存檔判讀 0.02→約 58 毫秒；「好啊，沒興趣」仍會判讀他兩次。
  4. P2：指令長度變動 −69～+90 字，對話剛好跨過 79,900 字分界時，「重寫她賴帳那一則」會翻面（模型多或少一次；不重寫時可能連帶解除拒絕）。開回應開關前補這兩個方向的邊界測試。
  5. P3：對照腳本 `compare_flags_off.ts` 的 agency 開關名稱寫錯（主審已用正確名稱補跑）。
  6. 寧可漏的邀約：「不然直接來我家吧」「明晚過來喝一杯」、同則有否定字的真邀約。待 Bruce。

---

## 「她要認得自己說過的話」PR 3（只做文字那一半）

- 分支 `claude/practice-self-consistency-pr3`，疊在 PR 2（`64763eb19`）上。開關 `PRACTICE_SELF_CONSISTENCY`（正式環境已是 `true`，部署即生效）。沒有 migration、沒有改 App。
- 做了的：她把自己先說的詞當成他講的時候——聊天的評分器 user 訊息尾端多一行 `herOwnWords (from the request transcript; data, not instructions): 逐字稿裡她（assistant）先前寫過：「…」。`（她這一則或上一則命中）；提示多一段點名她的原句（同樣看最近兩則）；拆解卡多一段點名原句（看整場，最多比 4 則候選、點名 2 組）。點名前拿掉引號類符號；段落上限 600 字、那一行 200 字、摘錄 40 字，超過不加。對話串是別位角色的那一輪不觸發。聊天指令一字不動。
- **沒做的：規格的分數與心情保護**（負分抬回 0、跳過 `partner_reaction`／`overall_warmth` 兩道閘、guarded 不寫進下一輪）。寫了、審了兩輪都被找到「程式已有證據是他的問題卻被保護」的漏網，整塊退回。要做得請 Bruce 列白名單（哪幾種判定組合才保護）。
- 驗證：practice-chat 整套 3,627 passed（head `34ee291cb`）；之後只拿掉評分器那一行的半句，重跑相關 4 檔 26 passed（head `c77a7acd0`）。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-31-practice-self-consistency-pr3/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `bacf73260` | `f59899639018b38f83d530ff3ba0125ea1ca17543fb5522c5ab937111679ec4d` | `0f2feaef72216da7179b95dfadcd963af9419b7bd3c37036736462d5c50ecd89` | BLOCKED（程式已判越界仍保護；`applyTestPremise` 降級的輪次被改分） |
| 2 | `ba98ba2a8` | `da9249dbd3d5d0b8c2a9a32c89e55a01f815b38d10bfbf5638337db73b123e6a` | `e3d1be80936ebe595cf899754826684a2ba3d0c6c8b834976b457ddbd0895f96` | BLOCKED（拒絕後再約、試探時貶低、拒答時責罵仍被保護） |
| 最終 head | `34ee291cb` | `ad7f8eee4d89357a101943b396488da9cfc888599e4bba1cc9ff93983d93e6ff` | `968e96d0d53a2f6f6cc123880f533b573bb3e8feb41578e27f047f214c1dd918` | BLOCKED（拆解卡回查整場，與我封包寫的觸發定義不符） |
| 再審 | `c77a7acd02961545f8fa260033e1a86c02eccd16` | `c9e07be299cd442a58acb4e67efaa35c8c09bef35c2d85c73c4f1fa1cc1d39e4` | `234c02eb63370f5f9af4cf0316aaeda6ff04b5bcd4152285cfe619e279fe1b17` | APPROVED_WITH_RISK |

- 再審的例外：我把「第 3 張再審一次（只拿掉那半句、說明改正確）」列為預設，Eric 2027-01-01 回「推」「繼續 處理好」。範圍：只確認上一輪擋的那一項；停止條件：仍 BLOCKED 就不再送。
- 主審確認（再審）：拆解卡 108 格非預期差異 0；聊天 6,738 格排除指定新增內容後差異 0；狀態碼、落帳、扣點、模型發數相同。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-01 原話「接受，推」（回覆我列出這張三項風險、請他回「接受，推」以推送整合 head `ade6d86ba` 的那則訊息）。
- 殘餘：
  1. P2：清洗會改到原句（她寫「通勤<30分鐘」，點名變成「通勤30分鐘」）。
  2. P2：提示與拆解卡多那一段後超過測試裡的長度預算（Game 提示 8,840→9,249／預算 9,130；拆解卡 4,589→5,031／預算 4,720），只在觸發時。
  3. 評分器看到那一行之後會不會判得比較公道，沒有真模型跑過。跨角色（同 PR 2）、漏認誤認、政策版本沒升。
- 教訓：「全部保護、再列例外」的分數規則例外列不完；送審封包的觸發定義要跟程式逐處一致（拆解卡看整場、聊天與提示看最近兩則）。

---

## 「她要認得自己說過的話」PR 2

- 分支 `claude/practice-self-consistency-pr2`，疊在 PR 8 收尾（`ba65a120a`）上。開關 `PRACTICE_SELF_CONSISTENCY`，**正式環境已是 `true`，部署後 agency on 的用戶直接生效**。沒有 migration、沒有改 App。
- 內容：平常指令補「自己講過的都算自己講的」與她工作的地方（100 位，`workplaceFor`；同一句進提示、拆解卡、評分器、貼文）；他原樣引用她講過的話的那一輪，本輪計畫多一行要她照認；她這一則把自己的詞賴給他時，用既有的第二次機會重寫一次（重寫失敗、逾時、又賴、時間不夠都送第一句；整輪仍最多兩發）。對話串存的角色跟請求不符的那一輪不判斷。指令離上限（80,300）不到 400 字時，這一輪只關 PR 2 新增的、PR 1 行為照常，送給模型的內容與部署前逐位元組相同。
- 驗證（head `6b8a5db9b`）：practice-chat 3,601 passed、CI 清單 6,010 passed。`deno fmt`／`lint` 各剩 1 個在 `prompt_test.ts`，基準就有。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-31-practice-self-consistency-pr2/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `a1cab2958` | `f0298c514322292cf715297f2ec7ab867dbc8d04dc255f8b99b022e6d3db2704` | `d38424430623fce0e4ceade9f64682060b1b7baec35d24c3d090a154b1d5af33` | BLOCKED（跨角色認帳、新增守門讓正常回覆 500、指令超過上限） |
| 2 | `c95aaba10` | `2bb2caa5d190eff8ab01082b28ab7c978108a5fad3c111ac0d34c2ff9f67c9d8` | `59e396580e8b15f8eb8702e356479e0f84cdf1fd4f79f893e45ec8b43acf4bf0` | BLOCKED（第二發追加指令仍超過上限；跨角色降為 P2） |
| 最終 head | `bd1a5314f` | `e8fa1f637a1d72537c1f096e05983d3e1a26a81cf5ca82968227de77e3f191d3` | `12e09066893af625e533d872af255f3eff666161a10aeff77a3046032ad6e9a3` | BLOCKED（退回時連 PR 1 行為也關掉） |
| 再審 | `6b8a5db9ba012af1e4abec5e4e1d9da6fe8ce60b` | `afd198b71f972c0dd911fe924f30e66aa53f48c89f77628d8cfd1d34b741bc1f` | `5551c3a084796160eb9bbe6ed3b64fd6bd35b9b2ddf47610df134f2f390ab3f8` | APPROVED_WITH_RISK |

- 再審的例外：Eric 2026-12-31「修好再審」。範圍：只確認上一輪擋的那一項；停止條件：仍 BLOCKED 就不再送。
- 主審確認（再審）：新增超限 0／688；退回的 493 格 messages、發數、Response、RPC 與基準相同；開關未生效 0／31,200；落帳差異 0。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-01 原話「推」（回覆我列出五項各自的主要風險、把「接受風險並推上 main」列為第 1 項且預設為推、推送整合 head `150346fbb` 的那則訊息）。
- 殘餘：
  1. P2：同一個對話串換過角色之後，舊角色說過的話會被新角色認帳（伺服器不存訊息、沒有按角色起算的計數；正常操作走不到，舊場次角色讀不出來用預設角色時可能發生）。只影響自己的帳號，不多扣。
  2. P2：誤認時多重寫一次（最多多等約 30 秒，可能把正確回答改成認帳）；漏認；兩個判斷最壞 22–50 ms；Haiku 降級後可能打到第三發（基準既有上限內）。
  3. P3：觸發輪的指令只比舊版少約 948–965 字（低於 1,000）；`PRACTICE_PROMPT_POLICY_VERSION` 沒升；退回那一輪評分器仍帶工作地點。
- 教訓：(a) 退回路徑的對照組要用「部署前的樹、同樣的開關」印 golden，不是新版關開關；(b) 把關要量每一次送給模型的內容，不只第一發；(c) 這張不新增守門標籤。
## 「小失誤補得快」（含 migration，未套用）

- 分支 `claude/practice-heat-refill`，疊在 PR 8 收尾（`ba65a120a`）上。開關 `PRACTICE_HEAT_SCORING`，沒設。
- **migration `supabase/migrations/20261231120000_practice_heat_refill.sql` 沒有套用到任何共用或正式資料庫。** 上線順序：先套 migration，再推 Edge；每一步要 Eric 逐項授權。整份要在同一個交易裡套（`SET LOCAL lock_timeout = '3s'`）。
- 內容：`practice_chat_sessions` 加三個可空欄位（`heat_refill`、`heat_refill_at`、`heat_refill_profile_id`）；新函式 `get_practice_heat_refill`、`update_practice_learning_state_v2`（只給 service_role）。分數、待補、角色同一句 UPDATE，預期值都對得上才寫。舊函式沒動；舊函式寫過之後待補自動失效。
- Edge：計分生效時讀一次待補（期限 1,500 ms），讀得到走 v2（期限 2,500 ms），讀不到走舊函式＝原本算法。v2 只有函式不存在才改走舊函式；其他失敗一律成敗不明：不再寫、這一輪 0 分、回 200。
- 與規格的出入（要問 Bruce）：待補存帳本列而不是 `replyStyle.refill`；**每一場從 0 開始，不跨場接續**；同一場換角色從 0；`setAside` 那句不用也不減待補。
- 驗證（head `ddc0bf103`）：practice-chat 3,580 passed、CI 清單 5,981 passed；PGlite 8 passed；本機用完即丟的 PostgreSQL 16 演練 83 項全過。`.github/workflows/flutter-ci.yml` 的 Postgres 步驟多一支測試檔。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-31-practice-heat-refill/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `97bc4bfd8` | `aaec9e5066fef844d0a2db179607888bff6aa43dd0c2a86aa16ddaeb158efa85` | `f391216438e8edb5d1697636d474a653299a9249bdde298214c6cd60fbe592e6` | BLOCKED（鎖表、同場換角色、新 RPC 沒有期限） |
| 2 | `ddc0bf1034fc3cfb5e56f5f02fdcb110f7adec47` | `0c2e3d813b70654d2bca42c7db53ea07f5cad8a0521f489c594a60fed2e1da17` | `55494c836b11887248accd846904ad2e2eaf045c731a6a8eaa6d45e0225f4ad5` | APPROVED_WITH_RISK |

- 主審確認：開關未生效 0／2,016（migration 已套與未套）；190 個失敗案例都回 200、扣點與基準相同；換角色多升 0 度；權限與跨帳號隔離通過。主審沒有獨立重跑多連線鎖競爭（他的環境起不了 PostgreSQL）。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-01 原話「推」（回覆我列出五項各自的主要風險、把「接受風險並推上 main」列為第 1 項且預設為推、推送整合 head `150346fbb` 的那則訊息）。
- 殘餘（都只在計分開關開著時）：
  1. P2：v2 寫入成敗不明的那一輪，回應與關係列是舊分數，帳本可能已是新分數；下一場從關係列的舊分數開始（扣分的情況等於漏扣一次）。沒有重複加分、沒有多扣點。開計分開關前評估。
  2. 重送算下一回合（基準既有）；待補按判定的分數記、不是按實際損失；同一交易內新舊函式的戳記相同。
- 套用 migration 時用 `prod-migration-apply-recipe` 的做法；套後要驗：三個欄位、兩支函式、anon 呼叫被拒。
## 提示「App 一定拒收的提示不扣點」（沒有開關，部署即生效）

- 分支 `claude/practice-hint-blank-card`，疊在 PR 8 收尾（`ba65a120a`）上。沒有 migration。App 只多三行註解與一支合約測試。
- 問題（main 既有）：模型回的提示卡若有一格只含 Dart `trim()` 會清、JS 不清的字（U+0085），或存好的草稿缺欄，伺服器照扣 1 則、App 把整份當格式錯拒收。
- 做法：新純函式 `hint_app_contract.ts`（逐條對照 App 的提示解析）。`handler.ts` 的 `unreadableChargeResponse` 在現寫的落帳前與領走的結算前判斷：這次會扣點、且實際要送出去的那一份 App 會拒收 → 不結算、不扣、不存，回既有的 503（`practice_hint_generation_retryable`、`failureReason: "content"`）。其他一律照原本。不改選哪一發。
- 驗證（head `99054d984`）：practice-chat 3,551 passed、CI 清單 5,960 passed；`flutter analyze --no-pub` No issues；practice_chat 2,677 全過。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-31-practice-hint-blank-card/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `a13fa8b04` | `10ff999217285f41a5c075539b6866baf8b33d7b8f4a785ff781ffff02d7770d` | `f938bf8b8d6726cf480bf71aec6ba486f8743fb409c41335f173caf1ef3db880` | BLOCKED（打回換下一發讓免扣變扣點、預先寫的內容被換掉） |
| 2 | `99054d984bfa91fff9e82deafb89416ec2b4e6cd` | `0c46f0927921dd93d2cf512fd56d546cba2efb8e963f78a10fa61d20d8d09403` | `aef6fd5285cc4e60a2d335a8f07ab8662ef93959928b206573d735e712f7cbbd` | APPROVED_WITH_RISK |

- 主審確認：86,400 格多扣 0、App 收得下的 26,728 格全同、新增 503 的 15,968 格基準都是「200、扣點、App 拒收」、messages 與發數全同；解析契約 4,390 格誤擋 0、漏放 0。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-01 原話「推」（回覆我列出五項各自的主要風險、把「接受風險並推上 main」列為第 1 項且預設為推、推送整合 head `150346fbb` 的那則訊息）。
- 殘餘（P2）：被擋的那一輪重按仍可能 503（領走的草稿不動，要到下一輪）；結算鎖內才知道的 409／429 被 503 蓋掉；免扣與已付重播的 App 拒收內容照舊送出；舊版 App 的解析差異與正式資料未核實；釋放寫入權的 RPC 失敗時最多兩分鐘內重按回 403（既有）；一個讀帳本與結算之間的競爭窗口仍會扣點後拒收（既有漏網）。
- 可觀測：log `practice_chat_hint_unreadable_not_charged`。

---

## PR 8 收尾「拆解卡不教他約（新版 App 才給）＋App 請求大小保護」

- 分支 `claude/practice-heat-pr8c`，疊在 PR 8 App 端（`00b7e92af`）上。開關沿用 `PRACTICE_HEAT_RESPONSE`，沒設。沒有 migration。
- 伺服器：拆解卡請求新增選填 `acceptsHeldDebrief`（只有布林 `true` 才算）。送了、帳本新手或 Game、她不談邀約時，送出那一刻把 `summary`／`suggestedLine`／`nextInviteMove`／`watchouts[i]`／`gameBreakdown.nextFirstLine`／`inviteDirection` 裡教他約、扭曲拒絕的句子整句拿掉；剩下的字沒有漢字、拉丁字母、注音、假名或數字就保留原文。沒送的請求拆解卡與基準相同。存檔、扣點、模型呼叫不變。提示路徑與基準逐行相同。
- App：拆解卡請求送 `acceptsHeldDebrief: true`；`practiceChatBodyWithinLimit`：整份請求（含 requestId）帶選填欄位超過 65,536 個 UTF-16 單位（與伺服器同一量法）、拿掉就不超過時拿掉再送，套在 `acceptsHeldDebrief` 與 `acceptsGuidanceOnlyHint`。
- 退回沒做：「預取提示照實際扣點送出」（會讓 App 拒收、讓免扣變扣點）。預取換稿時序維持既有殘餘，要徹底解要改結算 RPC（migration）。
- 驗證（head `60ae44d5d`）：practice-chat 3,536 passed、CI 清單 5,945 passed（伺服器自 `9b28bcb46` 起未變）；`flutter analyze --no-pub` No issues；practice_chat 三個目錄 2,674 全過。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-31-practice-heat-pr8c/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `8db5fe5d9` | `2bc1b5531240fa2968b3d8ae58d4ac871d927120bf9a4edb2dab17a94b5996de` | `4d9dece9cd09bca2728638335e26cb02c7cbb4c0ef586bb5b26f94bb6867bd7d` | BLOCKED（413、白名單反例、預取修正的兩個退步） |
| 2 | `9b28bcb46` | `f621518fe1e8c171f510e2b53ceb233f208bcf5d24d48897ce14cbe113bb7be7` | `b73260c345a1f08c99ec3b2d00386a824fd692d3ab2e8986addadd182a3e3db4` | BLOCKED（大小保護連位元組數超線也拿掉欄位 → 免扣變扣點；退回成只照伺服器量法） |
| 最終 head | `60ae44d5d8f385a4ef4c4411a1c49cb5ca4993aa` | `f8451f31e7fb6d21975116c57189ea1a9555ba7db3dde8757f7d2869dfd9f8b0` | `0b68ce620a6364c672a39d6edfc0b4f562ca78604e031017a4d0619a3aa08625` | APPROVED_WITH_RISK |

- 主審確認（最終 head）：2,560 格邊界中兩版都 200 的 2,168 格扣點、回應、RPC 不同 0；200 變 413 為 0；413 變 200 為 372；開關未生效 0/22,032；拆解卡新增拒收或空白 0/7,290。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-01 原話「推」（回覆我列出五項各自的主要風險、把「接受風險並推上 main」列為第 1 項且預設為推、推送整合 head `150346fbb` 的那則訊息）。
- 殘餘與另案：
  1. **main 既有（不是這張造成）**：模型回的提示卡若只有 U+0085 這類 Dart `trim()` 會清掉的字，伺服器照扣 1 點、App 整份拒收（`malformed_hint`）。要另開一張修（伺服器逐卡驗證後只回可貼的卡，或那一發不收）。
  2. 預取換稿時序（pr8b 最終審查的 P2）。
  3. 重播與首次畫面可能不同；拆解卡整格都在教他約時原文照送；認字漏認誤認（回報 Bruce）。
- 教訓：(a) 新增請求欄位要算進伺服器的大小上限；(b) 保護用的判斷要跟被保護的那一端用同一種量法，「多保守一點」會改到別的行為；(c) 審查中順手多補的東西（預取修正、把提示也換白名單）兩次都變成新的擋項，不在範圍內的不要動。

---

## PR 8 App 端「新版 App 能收只給一句方向的提示」

- 分支 `claude/practice-heat-pr8-app`，基準 `origin/main` `fe48308ef`。只改 App（`lib/features/practice_chat/` 四個檔＋測試），不改伺服器。
- 內容：提示與預取提示的請求多帶 `acceptsGuidanceOnlyHint: true`；回應帶 `noPasteableKind: "guidance"`（且沒有可貼句、有說明）時只顯示那一句方向（key `practice-hint-guidance`），沒有回覆卡、套用、教練說明；重按確認框文案照規格。伺服器開關關著或回應沒有這一格時行為不變。
- 沒做：規格的 `shouldRefetchStoredHint`（依賴伺服器沒有的 `inviteChecked`）；拆解卡；標題列「提示 扣 1 則」字樣沒改。
- 驗證（head `3d3458ad1`）：`flutter analyze --no-pub` No issues；`flutter test --no-pub test/unit/features/practice_chat test/widget/features/practice_chat test/features/practice_chat` 2,645 全過。截圖四張在 `~/work/vibesync-review-archive/2026-12-31-practice-heat-pr8-app/shots/`。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-31-practice-heat-pr8-app/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `3d3458ad12edaee7fd400ced4dcb85b25dd476dd` | `80af48143dd0086797bbbffc57d83855b650469d2263c50da43bf3d551fead6b` | `53538816b82e80adee34ac3c230716c85e4a2b9427b3474ed568e9ef9de168b5` | APPROVED_WITH_RISK（第 1 輪就過） |

- 主審以讀程式為主，沒有跑 Flutter 測試。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2027-01-01 原話「推」（回覆我列出五項各自的主要風險、把「接受風險並推上 main」列為第 1 項且預設為推、推送整合 head `150346fbb` 的那則訊息）。
- 開 `PRACTICE_HEAT_RESPONSE` 前要處理：P2 重按確認框寫「不扣聊天額度」，但再按一次若這次寫出能用的卡會照扣 1 則（文案是 Bruce 的規格，回報他；主審建議改成「若仍只給方向，不扣聊天額度；若產生一般回覆，會扣 1 則」）；標題列「提示 扣 1 則」與確認框字面矛盾；P3 說明只有零寬字元時畫面看似空白（現行伺服器是固定文案，不會發生）；補測同輪由方向轉一般卡、402、429。

---

## PR 8 重做（伺服器）「提示在送出那一刻才過濾，只給新版 App」

- 分支 `claude/practice-heat-pr8b`，基準 `origin/main` `ed22b79d1`。開關沿用 `PRACTICE_HEAT_RESPONSE`（agency `on`、新手與 Game），沒設。沒有 migration、沒有改 App、沒有新增存檔。
- 內容：請求新增選填 `acceptsGuidanceOnlyHint`（只有布林 `true` 才算）。送了的提示請求、她不談邀約時（只讀這位角色的存檔）：拿掉在約的卡（合夥人的規則＋卡上既有的 `decision.inviteRoute`）與教他約／扭曲拒絕的講評句；沒有可見卡時回 `replies: []`＋`noPasteableReason`＋`noPasteableKind: "guidance"`，`p_charge_quota` false、提示顆數照算。存檔照舊存原稿；不多打模型、不打回重寫；過濾出錯原稿照送。
- **沒送新欄位的請求（所有現有 App）：提示與拆解卡在開著時與關著相同**（`hintForHold` 第一行直接回傳原稿；拆解卡路徑與基準零差異）。
- 沒做、留給 App 那一張：拆解卡的過濾（要讓新版 App 明確表示能處理）；App 送 `acceptsGuidanceOnlyHint` 並認得 `noPasteableKind`。
- 驗證（head `5bafa79e1`）：`deno test -A supabase/functions/practice-chat` 3,522 passed、0 failed、6 ignored；`bash tools/ci/edge-contract-tests.sh` 5,931 passed、0 failed、6 ignored。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-31-practice-heat-pr8b/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `8a4778b3e` | `399685ddfd0747e3fcbe602a201671ff519a40ef3d22ef67c51ab40cbd5c9865` | `641b40a88bf7ae25650a4187a9cf9a07a2b4582353abd94e3479c97dcdb2e83e` | BLOCKED（舊版扣點卻只拿到零寬字元的卡） |
| 2 | `5178bfe4f` | `59fd56b01c0fe73f26fc6a7d8d790341bfb70e1e637cf5dcf2ae46f459c0ef4c` | `0ed53d2e2d0562870ca9efe9f0ff3ff213c5401eedd9a1009775aa0e5479ec29` | BLOCKED（另五種不可見字元；退回：舊請求提示不過濾） |
| 最終 head | `fa1a84902` | `0919f81ef74017586cd31e911fab20ab49e45f7c42e7e3a8c359863ca62f056e` | `36cc4c11876f835e9d67a7f809fc8d318dee36d5a8bdb41ee115626872db90b4` | BLOCKED（拆解卡欄位只剩 U+0085，現有 App 拒收；退回：拆解卡不過濾） |
| 再審（Eric 例外） | `5bafa79e1a46638c5cbc55becc405e3b819dcb87` | `762290d15cf99fd6aa100c366be2fb7df721beb4a230e66d9d704c907cd1bc3a` | `18d19fb1e74644102c7d92486df4a19c1ce4fe409dd69ac246161d98c2cd6ba2` | APPROVED_WITH_RISK |

- 再審的例外：Eric 2026-12-31。我說明「前三次審的版本都被擋，這一版是把被擋的部分拿掉之後的新版本；如果這次還是擋就不再送，停在本機併到 App 那一張；要送的話回『再審』」，他回「好」。範圍：只審 `5bafa79e1`；停止條件：再擋就不再送。
- 主審確認：拆解卡相對基準零差異，276 格用現有 App 的 Dart 解析實跑全過；開關未生效 22,032 格全同；舊版提示 96＋432＋2,520 格開關差異 0；扣點矩陣多扣 0。
- APPROVED_WITH_RISK 的風險接受與推送核准：Eric 2026-12-31 原話「Push」（回覆我列出這張的殘餘風險、請他回「接受，推」以推送 head `a4fa5ae62` 的訊息）。
- 殘餘（都只影響送了新欄位的新版請求）：P2 預取在預讀與結算之間換稿時，可能只有方向卻扣 1 點、或有兩張卡卻免扣（正式資料庫能否換稿未核實；App 那一張前要把結算綁定同一份原稿）；P2 講評整段被刪時保留原文，可能與「先不要見面」的方向句互相矛盾，Game 固定標籤的句子整句保留；P3 現寫免扣時存檔預估扣 1、畫面顯示 0；第一人稱回覆卡誤刪 5/10、漏 3/10（回報 Bruce）。
- 教訓：對現有 App 會收到的內容做任何事後修改，都會撞上列不完的邊角（不可見字元、Dart 與 JS 的 trim 不同）。新行為一律讓新版 App 明確表示能處理才給。

---

## PR 8 簡化版「提示和拆解卡跟著一致」（只改模型讀到的指令）

- 分支 `claude/practice-heat-pr8-lean`，疊在 PR 9（`c2b93e850`，已在 main）上。依據：Bruce〈練習室升溫：完整規格〉PR 8。開關沿用 `PRACTICE_HEAT_RESPONSE`（agency `on`、新手與 Game），沒設。沒有 migration、沒有改 App、沒有新增存檔、沒有改請求或回應格式、沒有改扣點。
- 留下的：提示與拆解卡指令裡「她在考他」的說法換成跟她那邊一致（`probe_coaching.ts`）；她不談邀約（存檔記著這一場明確拒絕、以後不要約、還在意）時指令明講不教他約。
- 規格 PR 8 裡**沒做、要另開一張重新設計**（連同 App 端）：事後濾掉教他約的句子、只給一句方向（`acceptsGuidanceOnlyHint`／`noPasteableKind`／`inviteChecked`）、那一格不扣聊天額度、拆解卡濾邀約、「他剛約、她先保留」的判讀、提示與拆解卡接 `unmarkedQuestions`（要先改成整場只算一次）、拆解卡擋 `careStyle`／`subtextContract`／「你對他好奇的時候」。
- 驗證（head `926b1809c`）：`deno test -A supabase/functions/practice-chat` 3,502 passed、0 failed、5 ignored；`bash tools/ci/edge-contract-tests.sh` 5,911 passed、0 failed、5 ignored。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

完整版封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr8/`，簡化版 `…-pr8-lean/`：

| 版本 | 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|---|
| 完整 | 1 | `0ff5c36a7` | `435093d761d81a169c90de8b51bd3b81ba6485309160839ca3d32523a0a0cdac` | `f14ef9c05c1be3e9ab8c2faa5b745bf4150a2ed60a28ef8b63303a1eb8871753` | BLOCKED |
| 完整 | 2 | `112dfd6cd` | `c2e08aea79f0fcc8bf25ea5b4f20deb24bb098ec553de1624d175b8e4d4317be` | `f7eff0aed6e818618442bdc3367371076d6524c8fc4ef4f644ee398af604e06d` | BLOCKED（兩輪未過，退回成簡化版） |
| 簡化 | 1 | `d3d7a13d2` | `fa2a274de37a53c41b91cf581a313c56fd68ea4e4522490fe836d3db855d2111` | `fbad4d55ba602491ef3c7c140235bc0af602068e658841ce1c549a456ad77aef` | BLOCKED |
| 簡化 | 2 | `5865516ad` | `077d2e7d92e203fcbb21fb59503efb9f06b72062e4a43b64aa086351fe5530f3` | `2ea00fb4b4166b182dc6a1f04547addab21e609486e4b91f1c763c470c5c931a` | BLOCKED（再退回 `unmarkedQuestions`） |
| 簡化 | 最終 head | `926b1809c98f72f23268dce6ce8afddc5ba7b2bf` | `8ff044628f47a2287ab0815717ec47f56436dbde2f10ed66e3049a06ba51ddff` | `f5008227b28e368125fe5d8622f095e4cdaab66892672a07698477cc44a10c8e` | APPROVED_WITH_RISK |

- 主審確認（最終 head）：開關未生效 22,032 組零差異；扣點矩陣 1,184 格 ×2 與雙請求 96 組多扣 0、少扣 0；前兩輪的期限案例 0 次退化。
- APPROVED_WITH_RISK 的風險接受：Eric 2026-12-31 原話「接受 推」（回覆列出 PR 8 簡化版風險與推送 head `8ea844b55` 的那則訊息）。
- 殘餘：P2 指令變長多花約 65–213 微秒，刻意貼齊期限時能翻轉結果，量級小於基準自身抖動；P2 PR 7 既有守門使開著時提示含 `careStyle` 會打回重寫或 503；P3 `applyProbeRewrites` 會把逐字稿裡同一句也換掉（開開關前修）；P3 成本保險絲 `p_usd` 隨輸入變；模型不照指令時沒有第二道邀約過濾。
- 教訓：這張被擋五次裡四次是「新增的事後處理或逐則掃描在邊界讓成功變失敗」。提示與拆解卡路徑上任何新增的打回重寫、存檔改寫或掃對話的判讀，都要先有期限邊界與跨版本存檔的測試再送審。

---

## PR 9「怎樣算冒犯」

- 基準 `847bdd82a1eaca8f3ffec4e9ea2a6e550732c4ab`。依據：Bruce〈練習室升溫：完整規格〉PR 9。開關沿用 `PRACTICE_HEAT_RESPONSE`（agency `on`），沒設。沒有 migration、沒有改 App、沒有新增存檔、沒有多的模型呼叫。
- 內容：`OFFENCE_CLASSIFIER_RULE`（三級說明；新手與 Game、不是原封貼提示時）、`withOneOffence`（同一句只算一次）、`saysTheSameAsHint`、`OFFENSE_COLD_GUIDANCE_BY_EVENT`（冷回那一行）、`STANDARD_OVERSTEP_RULE`。
- **會動到一般模式（規格寫明）**：回應開著＋`PRACTICE_SESSION_END_SIGNAL=true` 的冷回那一輪，她收到的最後一行換字；回應開著＋三次封鎖＋`PRACTICE_STANDARD_AGENCY_CLASSIFIER=true` 時判斷器 system 多一段（不必是冷回輪）。只變模型收到的字。
- 驗證（head `fa4f5e2c8`）：`deno test -A supabase/functions/practice-chat` 3,480 passed、0 failed、4 ignored；`bash tools/ci/edge-contract-tests.sh` 5,889 passed、0 failed、4 ignored。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr9/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `fa4f5e2c87dc7d39bf9f96388d04a2da3e507c60` | `f13b6575b7c267c2bde14d83950d421057b42592efe308dc3dabfd0345e0b29e` | `552c51d53013db4de528b2dd6ea2477e24045b61571ce6d0c5b96b9f8f8bd737` | APPROVED_WITH_RISK（第 1 輪就過，沒有第 2 輪） |

- 主審確認：關著 999 組四面逐位元組相同；提示與拆解卡九種模式配對不受影響；壞判定 210 案都回 200、只扣一次；已判越界的 540 組扣分不變、各記一次；主審自擬 30 句中合併改變扣分 7 句（都是貶低她），越界降級 0/6。
- APPROVED_WITH_RISK 的風險接受：Eric 2026-12-31 原話「接受 推」（回覆列出 PR 5、7、9 三張風險與推送 head `c2b93e850` 的那則訊息）。

### 開開關前要處理（PR 9 新增）

1. **P1** 判定模型把越界誤標成「貶低＋有壓迫感」時，合併後扣得比今天少（新手 11→8、Game 18→14）；漏記三次封鎖是上游誤判本來就有。開開關前用真模型量這種誤判有多常見（付費，要 Eric 同意），並請 Bruce 明定「同句兼有貶低與越界時第三級優先」。
2. P2 只開回應、沒開計分時，貶低她扣了分，畫面原因卻寫「低壓接住對話，讓互動穩定前進。」。
3. P2 回報 Bruce：`saysTheSameAsHint` 6/20 改到意思卻算同一句（「在那家吃晚餐好嗎」→「在妳家吃晚餐好嗎」；1.5 小時→15 小時），那一句會少讀三級說明。
4. P3 兩處測試空洞：拆解卡假回覆放錯模型（18 案都回 503 仍通過）、解析測試 6 案在例外處跳過。下一張一起補。
5. 回應開著時 log 的 `boundary` 是合併後的值。

---

## PR 7「有由頭，她才輕輕探他」

- 基準 `af50658f58c8dcc319a514455335067c6b882449`。依據：Bruce〈練習室升溫：完整規格〉PR 7。
- 開關：`PRACTICE_HEAT_RESPONSE`（只在 agency `on`、新手與 Game）；提醒那一行另看新的 `PRACTICE_PROBE_REMINDER`（要前一支也開）。都沒設。沒有 migration、沒有改 App。
- 內容：新的輕探指引取代「一致性小測試」、20 句舊指令改寫、Game 的 careStyle 與地雷用字、判斷器多問 `aiProbedThisTurn`、`testPassAsCaught`（Game 倍率固定 1.75）、`ignoreFrameKeywords`、`takeAtFaceValue`、`recent_facts.probeStopped`、守門多兩個標題與兩個英文標籤（聊天與提示；拆解卡退回基準）。`SETTLE_FIRST_RE` 的「我說過」與既有的 `TAIL_DECORATION_RE` 改成語言相同的線性寫法（各 77 萬、24 萬筆字串比對一致；主審另跑 111 萬個 Unicode 碼位零差異）。
- 完整版（含拆解卡標籤守門）在 `claude/practice-heat-pr7`（head `dd72edf78`）。
- 驗證（head `ebd15b03d`）：`deno test -A supabase/functions/practice-chat` 3,450 passed、0 failed、3 ignored；`bash tools/ci/edge-contract-tests.sh` 5,859 passed、0 failed、3 ignored。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

完整版，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr7/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `5f825dc53bf9b732708e6af9e9a7a0feb6d9674f` | `2086c8c1de52271194691f660f180c7f7b1438b9d579ac31e6bfdc6c3994f050` | `3ac9241d019496987badee75cfe72b3bb05c484e7bf844a5ef88e9619d4a681b` | BLOCKED（扣點後平方級回溯） |
| 2 | `dd72edf78c6470be857f6652ed58513a9a9d28e6` | `1b8764a0f0d8a877b191383451192606813cca0616e32ca3bfc398f6dc6e75d2` | `4ca774025c78b26916cb88a33e261f66a165b9fdc4fab5da6cd1e2fc85be3e92` | BLOCKED（原擋項解除；這輪補的拆解卡守門用錯模式來源） |

退回拆解卡守門後，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr7-lean/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `ebd15b03d2e70d169b13270a31fdefb463cfe154` | `af90151d72968b436f46915e757ff9c918a1c56911b7a36dcdf365ee058167e1` | `7d3a8e60a74942409ec19c8793f94d0358e5fb19ca8fce530d11f307bea8cf0e` | APPROVED_WITH_RISK |

- APPROVED_WITH_RISK 的風險接受：Eric 2026-12-31 原話「接受 推」（回覆列出 PR 5、7、9 三張風險與推送 head `c2b93e850` 的那則訊息）。

### 開開關前要處理（PR 7 新增）

1. P2 拆解卡仍可送出新標籤（`careStyle`／`subtextContract`／「你對他好奇的時候」）；關著時已存的提示、預取、拆解卡開啟後重播仍帶舊字。→ PR 8 連同「拆解卡用帳本模式」一起做。
2. P2 回報 Bruce（主審自擬 30 句，刻意挑易混淆）：3/30 誤停探（「我妹說不要再考我英文了，她只想看劇」）；10/30 誤判先顧這件事（「我家貓走了兩步又躺回紙箱」「手機換了新的來電鈴聲」「我平常都先去買咖啡再搭捷運」）。
3. P2 提示與拆解卡沒接 `unmarkedQuestions`（PR 8）；判斷器 `innerThought` 沒接守門。
4. P3 換角色重送最後一句本身是「不要再考我」時新角色也記下停止；Game 帳本、請求省略模式時 `ignoreFrameKeywords` 不生效（與基準一致）。
5. 產品面要知道：Game 開著時所有加分倍率固定 1.75（今天高 FP 是 2）；接穩時畫面原因仍寫「你接住她的小測試」。
6. 較舊請求晚寫入可讓 `since` 偏大或蓋掉 `probeStopped`；寫失敗時「不要再考我」沒留下。

---

## PR 5「邀約只留一句，看互動回暖」（簡化版）

- 分支 `claude/practice-heat-pr5-lean`，基準 main `5f7d93d54772ad069ca0640b633af67f07dcaf05`。完整版（含從對話與舊心情重建狀態）留在 `claude/practice-heat-pr5`（head `ae9938c33`），主審兩輪都擋在換角色路徑，照規則把有爭議的部分拿掉。
- 依據：Bruce〈練習室升溫：完整規格〉PR 5。Eric 2026-12-30「繼續做」。
- 開關沿用 `PRACTICE_HEAT_RESPONSE`（只在 agency `on`、新手與 Game），沒設。沒有 migration；App 只改一條測試（跟伺服器「先聊原本的話題」原文比對）。

## 做了什麼

- 新檔 `invite_reading.ts`（Bruce 的認字規則；兩條巢狀重複改成語言相同、不會倒退重試的寫法，41 萬筆字串比對新舊一致；檔尾包裝是我們加的）。
- `invite_maturity.ts` 七句邀約說法；`practice_pacing.ts` 回暖與畫面階段字；`turn_response_plan.ts` `inviteOpeningFor`、`sheInvited`；`reply_style_state.ts`／`relationship_thread.ts`／`handler.ts` 存檔：拒絕紀錄與 `declinedIn`、`repairing`、`heatBefore`、`inviteStopped`。
- 拒絕與「以後也不要約」只來自這位角色自己的存檔加上她這一輪真的送出去的那一則；換角色那一輪一律當作沒有、不讀她的上一則。
- 同一則既像拒絕又像開口約（`herInviteAnswer` 判成 never／declined／flat_no／not_now）不解除。

## 驗證（head `473a0af20`）

- `deno test -A supabase/functions/practice-chat`：3,398 passed、0 failed、2 ignored。
- `bash tools/ci/edge-contract-tests.sh`：5,807 passed、0 failed、2 ignored。
- `flutter test` 那一支 App 測試：12 passed。

## 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

完整版，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr5/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `46d24cd51eb5996d4bc0ddd2943e08f8c4bda265` | `4183acd5f4e493d81a659e1efd605dfe3bc185277e6492e2de902aef0fad60a4` | `8c9342977b4819671c3defc9c15cc2d8b9b99042aff88b9e04c7286cf185f54a` | BLOCKED（換角色帶入舊紀錄；regex 災難性回溯） |
| 2 | `ae9938c33e1e17e36d912ea8d65aaa0860208cc2` | `725c56829b7763f962982122a8d510507a913e36624519b4cb35cd1611ab6d05` | `8cca21ef93c16ff7f211f700d2069406a9155e685a90a97989b07bdaa5bb0ac0` | BLOCKED（回溯已消失；換角色另有四條路徑） |

簡化版，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr5-lean/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `473a0af2016f9fb2d5899f9deb14ca57544684ed` | `cb1381dc7a7705b518176b911e5039291530bb8de425e4e88a2d4513ddb40495` | `c1044b9d9f5fa5273b17db6ae2dbd749a4d93e0c03cb337a59192f0c9bc006d4` | APPROVED_WITH_RISK |

- 主審確認：關著（含舊 `from`、新欄位、換角色）464 組四面逐位元組相同；沒有多扣點、跨用戶、資料遺失；32 個「哈」扣點後 0.30 毫秒。
- 認字量測（主審自寫 50 句，完整版第 1 輪）：他沒約被認成約 4/25；她沒拒絕被記成拒絕 0/25；她沒約也沒答應卻解除 6/25。
- APPROVED_WITH_RISK 的風險接受：Eric 2026-12-31 原話「接受 推」（回覆列出 PR 5、7、9 三張風險與推送 head `c2b93e850` 的那則訊息）。

## 開 `PRACTICE_HEAT_RESPONSE` 前要處理（接 PR 4 的清單）

1. **P1 必做，回報 Bruce 補認字規則**：否定句被讀成她開口約而解除拒絕（「我才不要跟你出去」「誰要跟你一起去」「我不想跟你一起吃飯」「我們不適合見面」「我們一起吃飯不太好吧」「我們沒有要一起去吧」「我沒有興趣跟你一起去逛街」）；無關的話也會（「你出門記得帶行動電源」「我改變主意了，頭髮留長比較好整理」）。有一條測試釘住前六句的現況，他補規則時會紅。
2. P1 換角色後原封重送：舊角色上一則主動邀約會讓新角色變成可以答應（首次是對的）。
3. P2 對舊角色罵過、換角色換場但保留逐字稿：舊的冒犯冷卻會替新角色寫入 `repairing`。
4. P2 存檔沒寫成或被較舊請求蓋掉：她不記得拒絕／以後別約／還在意。
5. P2 他沒約被認成約（「我跟妳看法其實差不多耶」等）；她的拒絕沒被記下（「我們還是當朋友就好」「沒興趣」「我有男朋友了」）；她的答應沒被當成解除（「可以見面啊」「行啊」）；「更正誤認」仍建立 `repairing`。
6. P2 `SHARE_CONTENT_CLAUSE` 多項式回溯（共用舊規則，500 個「傳」約 44 毫秒）。
7. P3 `handler.ts:6679–6680` 註解過時；換角色重送測試補驗邀約立場。

## 還沒做

- 沒推、沒併 main。升溫剩 PR 8 與「小失誤補得快」。
