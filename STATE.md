# STATE：練習室升溫 PR 3「沒接住，最多 0 分」＋ PR 6「越熱越難升」（拆分版）

- 這條分支 `claude/practice-heat-pr6-pace` 疊在 PR 3 的分支 `claude/practice-heat-pr3`（head `04e12bb9f`）上，兩張一起併。下面先是 PR 3 的紀錄，再是 PR 6。
- PR 3 分支 `claude/practice-heat-pr3`，基準 main `8ae8a99e1a009acef479fa65cf11166292737b3d`（已含 PR 1）。
- 依據：Bruce〈練習室升溫：完整規格〉PR 3。由 Eric 這邊實作（Eric 2026-12-30「沒關係 不急 慢慢一張一張做 我們最後再真機」）。
- 開關：沿用 `PRACTICE_HEAT_SCORING`，沒設。沒有 migration、沒有改 App。

## 做了什麼

- `temperature.ts`：沒接住的那一則最多 0 分、原因跟著改；`setAside`；`QUIET_TURN_REASON`。
- 新檔 `heat_response.ts`：這張只放拒答那一組（`withRefusalRespected`、`pressesRefusedTopic`、`withRefusedTopicPressed`、`PRESSED_WITHOUT_VERDICT` 等）。認字規則字面值照規格附錄四。
- `hint.ts`／`handler.ts`：提示不教他又問（新寫的打回重寫、最後補救留一張；存過的端出去前再看一次）。
- 測試：`heat_rules_test.ts`（21）、`heat_rules_handler_test.ts`（22）、等價測試補 15 個案例；CI 清單加入兩支新測試與 `temperature_test.ts`、`learning_state_test.ts`、`score_premise_test.ts`。

## 開關關著也會生效的一處（規格寫明）

`applyScorePremiseGates` 在整段上限是 100 時直接放行。只在 `PRACTICE_SCORE_PREMISE_GATE` 開著、整段 warm／hot、這句加分會衝過 100 時有差：回應的 `temperature.reason`、telemetry 的 `scorePremiseGateApplied`、送進落帳的 `p_temperature_delta`。存進資料庫的分數不變（主審列舉 31,310 組確認）。Game 在 90 度（+11）就會碰到，不只 99、100。

## 跟參考或規格不同的地方

- 沒有 `"guidance"`（只給一句方向）：屬於 PR 8，現在的 App 也畫不出來。每一句都在又問時整份照給。
- 預先準備的提示每一句都在又問時不丟掉重寫（參考會重寫）：主審第 1 輪 P1，丟掉會跳過輪次檢查多扣一點。
- 規格測試清單有三項靠 PR 6 的功能（記進待補、上限接在打折後面、被擋下的那一句不算升溫），目前測的是最接近的版本；八步表「只開計分」Game 的「接住」「接住，接穩」兩格熟悉度還多 2 分，等 PR 6 打折。

## 驗證（head `0367e6a49`）

- `deno test -A supabase/functions/practice-chat`：3,260 passed、0 failed、1 ignored。
- `bash tools/ci/edge-contract-tests.sh`：5,647 passed、0 failed、1 ignored。

## 主審

主審座位：Codex（`gpt-6.3-astra`，唯讀，effort high）。封存：`~/work/vibesync-review-archive/2026-12-30-practice-heat-pr3/`。

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `4371e14ad8d0a46d1e5ddbc91230fed283d9387e` | `8b1581f47bdb07120c21b6ced4bc998efaf3674c2b2dd4683e86e2816e5c57f0` | `adde077979cd4a2b6428b50f5a47159c0c998d1b8de6f41eb658607f8e6f9a2f` | BLOCKED（兩個 P1：預載提示丟掉重寫可能多扣 1 點、200 變 503） |
| 2 | `0367e6a4959556c660013e147bf0bfb01042ee85` | `23ae20b660a5ef86152c4a61b80515de4283751951b9a5ad7d35d7c8155765e8` | `fb8968d8bc07b9f37e6941d5931809b36a9cab23a65e373fb45292a58d8657cd` | APPROVED_WITH_RISK（兩個 P1 已排除） |

- 規格要求的量測（主審自寫 50 句好話）：被歸零或保底扣分 0/50；被誤認成拒答／急事而少加分 0/50。
- **開開關前要處理／回報 Bruce**（認字規則是他定的，沒有自己加字）：
  1. P2 她說不想講之後他換說法又問，程式漏認 11/20（「那月薪大概幾萬」「所以今年多大」「那妳家靠近哪站」「那妳有幾任前男友」）。判定器仍會判，但同一條規則也會漏濾提示。
  2. P2「我爸住院了，我得先去醫院」因 `saysMore` 提早返回沒標 `setAside`，判成重複時仍可能扣。
  3. P3 新寫的提示：模型回覆超過 4,000 單位又含追問、另一次呼叫逾時時，main 回 200、開著回 503（未扣點）。
  4. 每一句都在又問的提示目前整份照給，要等 PR 8 的「只給方向」。
- 兩輪用完。APPROVED_WITH_RISK 的風險接受：Eric 2026-12-30「接受」（只是接受風險，不是推送核准）。

## PR 6「越熱越難升」（拆分版，不含「小失誤補得快」）

- 內容：`withHeatPace`（新手與 Game 各一張折數表、`highestLanding` 保證起點高的不落後、Game 熟悉度打折、接穩加 1）；`reasonForChange`／`heldBackBy`／`wary()`；`evaluateGameFsm` 的 `ignoreHisInvite`；`coversSession`／`interviewStretchesWhole`；bakeoff 工具 `--heatScoring`、`--scorePremiseGate`（沒有叫模型）。開關沿用 `PRACTICE_HEAT_SCORING`，沒設。沒有 migration、沒有改 App、存檔沒有新欄位。
- **拆出去的**：規格 PR 6 的「小失誤補得快」（存檔 `replyStyle.refill`）。完整版在分支 `claude/practice-heat-pr6`（head `0053e9649`），主審三輪都擋在待補與併發重算的邊界（一般重試、判定壞掉的保底、`updated:false` 且分數為 null），照規則拆出另開一張，要換成不靠先讀後寫的做法。
- commit：`983ad18c5`（主要改動）、`c66712898`（別的請求先落帳時不直接覆寫連問段數）。
- 驗證（head `c66712898`）：`deno test -A supabase/functions/practice-chat` 3,289 passed、0 failed、1 ignored；`bash tools/ci/edge-contract-tests.sh` 5,698 passed、0 failed、1 ignored；`deno test -A tools/practice-difficulty-bakeoff/` 11 passed。

### 主審（Codex `gpt-6.3-astra`，唯讀，effort high）

完整版（含待補），封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr6/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `44782a750f11c1f5f3c057cb706bf99e5a7d07a6` | `9fc788a12098edb820a816a1c5848df7aad6f5ca1ede1860762f47e55ad9a4d8` | `822e2240ddcbce3aa3fc4a4d8000e96ba53f1aa4c91409e27291a6bbe27c9457` | BLOCKED |
| 2 | `bef97fce9da88a685f9c67dc2b29f0a5dcf0d517` | `1ad134a1fd133b0170012bb8a3b3709d1765fd6ff698180bfffa513474d880f6` | `690176b29af30f3d9d017c029b8acec0533ed704694bf1c9229d415371577b59` | BLOCKED |
| 3（例外） | `0053e9649f6c58bac90edaa99d44d57a9dd62ff2` | `7b7dbf12cbd678bba77935c64bd436987b776cccc57a35a85678534770428db7` | `3977249bf9aec2d95359010ab5793ee625d3b8795533858ba401d81b58222ea5` | BLOCKED，依約停止並拆分 |

第 3 輪的例外：我提的預設選項是「同意第 3 輪：範圍只確認 `0053e9649` 這個修正；再不過就停，把待補分數這一塊拆出去另做」，Eric 2026-12-30 回「照預設」。

拆分版，封存 `~/work/vibesync-review-archive/2026-12-30-practice-heat-pr6-pace/`：

| 輪 | head | 封包 sha256 | 回覆 sha256 | 結論 |
|---|---|---|---|---|
| 1 | `983ad18c5304607d06831844934dca6148412b98` | `544f8c0afde8868a1f0c722cf989c2a6ca750616be811ba075d4e6732f80cb7c` | `97ebeb77c96b548bcd53249761b0027f82c7b0b628b4d702bd89129cd634689b` | BLOCKED（P2：併發時已記的連問段數被蓋成 0） |
| 2 | `c66712898b293d78e5a5b859b63049f36255c305` | `941b07db298a25af7e698c4c8d76c1de005dfb0d0a1b8ee5c592b76acc88336a` | `9c2379bae88f2c1847f536752077976074c9989c6680819e490851bb879bd090` | APPROVED |

- 主審確認：關著時 1,080 組（第 2 輪再 300 組）四面逐位元組相同；折數表列舉溫度 7,474 組、熟悉度 754,874 組無錯；四處改成 +1 的預期值符合規格。
- 不擋、還沒做的建議：換場測試 client 與 thread 給不同溫度；`Promise.all` 並行覆寫 console 改循序；`heat_rules_test.ts:704` 舊測試名稱；滿分原因依賴 App 轉譯。
- 回報 Bruce：`setAside` 且 `caught` 時待補要不要動，規格文字與參考程式不一致（另開那張時要他裁決）。

## 還沒做

- 沒推、沒併 main。
- 「小失誤補得快」另開一張。升溫其餘六張（順序 2、4、5、7、9、8）；PR 1 留下的開開關前待辦（見 main 上一版 STATE 或 Dev Brain）。
