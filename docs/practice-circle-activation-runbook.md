# 生活圈（她們的動態新版）：開啟與關閉 runbook

一句話：**生活圈的伺服器與 App 程式都已合併；伺服器已部署，M1 已套用到 production。開關都還沒設，所以目前完全不會呼叫模型。這份 runbook 寫給 Eric：怎麼分兩步打開、手機上看哪裡、怎麼關掉。production 的 secret 由 Eric 自己設；agent 沒有 Eric 當次明確同意，不改 secret。**

- 對應規格：`docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md`（旗標見 13.3，每日花費保險絲見 D27 與 11A，App 的相容與退回見 14.5）
- 寫於 2026-12-01，當時 `main` 在 `e05ee10`（#144）

---

## 1. 目前狀態（2026-12-01）

| 項目 | 狀態 |
| --- | --- |
| 伺服器程式（PR-2～PR-4c、#139）合併並部署 | ✅ 合併時自動觸發的 `Deploy Edge Function` 都成功了（#137 `eb5b78d`、#139 `90fa95a`） |
| M1（全域表與 RPC，含每日花費帳本 `practice_circle_daily_cost`） | ✅ Eric 已套用到 production |
| App（PR-5 兩張：#138、#141；另有 #143、#144） | ✅ 已合併。手機要裝 `e05ee10` 之後出的 TestFlight 版本 |
| `DEEPSEEK_API_KEY` | ✅ 舊的動態功能本來就在用（只確認名稱存在，不輸出值） |
| `MOMENT_CIRCLE_ENABLED`、`MOMENT_CIRCLE_GEN_ENABLED`、`CIRCLE_DEEPSEEK_DAILY_USD` | ⬜ 都還沒設 |

---

## 2. 開啟（建議分兩步）

開關是 `practice-chat` Edge Function 讀的環境變數。值必須是**全小寫的 `true`**，程式用 `=== "true"` 嚴格比對。設完**不用重新部署** Edge Function：新的執行實例會讀到新的 secret。

### 第 1 步：只開新畫面（不會多花 AI 費用）

```
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_ENABLED=true --project-ref fcmwrmwdoqiqdnbisdpg
```

新畫面會出來，但還沒有路人貼文，只有她們的貼文。她們的貼文本來就在生成，費用跟舊畫面一樣。先看版面、點貼文、點頭像。

### 第 2 步：開始生成路人貼文與留言

先設每日花費上限，再開生成。**`CIRCLE_DEEPSEEK_DAILY_USD` 沒設、是空的或不是正數時，保險絲是關的，花費沒有上限，所以一定要先設。**

```
npx.cmd --yes supabase secrets set CIRCLE_DEEPSEEK_DAILY_USD=3 --project-ref fcmwrmwdoqiqdnbisdpg
npx.cmd --yes supabase secrets set MOMENT_CIRCLE_GEN_ENABLED=true --project-ref fcmwrmwdoqiqdnbisdpg
```

- 有人打開動態頁時才會生成。每天最多 40 則路人貼文，另有 4 則城市帳號的貼文（D3）；補生成只補今天和昨天（D29）。第一次打開可能只有幾則，過一下下拉重整就會變多。
- 規格估的花費約每天 0.4 美元（D27）。某個台北日超過上限時，那天只停止新的生成，已經有的內容照樣看得到，也不會報錯。

### 選填

| 變數 | 作用 | 建議 |
| --- | --- | --- |
| `CIRCLE_LAUNCH_DATE` | 上線日（台北日期 `YYYY-MM-DD`），爆文從這天開始排；沒設就不排爆文 | 想看爆文再設 |
| `MOMENT_CIRCLE_CONDITIONAL_DOMAINS` | 要開的有條件題材，逗號分隔：D02 性別觀點、D05 錢與投資、D06 公共議題與生活政治、D08 娛樂圈（虛構世界觀）、D18 健康與身體、D22 奇聞與荒謬。留空就是全部不開 | 先留空 |
| `CIRCLE_VIRAL_DISABLED` | 停用其中幾則爆文（V01–V20，逗號分隔） | 有需要再設 |

確認（只列名稱，不印值）：

```
npx.cmd --yes supabase secrets list --project-ref fcmwrmwdoqiqdnbisdpg
```

---

## 3. 手機上看哪裡

- 先裝 `e05ee10` 之後出的 TestFlight 版本。
- 練習室 → 角色圖鑑 →「她們的動態」：上方有「追蹤中／為你推薦」兩個分頁和一張說明卡。
- 點貼文看整串留言；點頭像或名字進個人頁（路人的頁面會標「AI 模擬帳號」）；抽到的她的貼文有私訊按鈕。
- 現在只能看，還不能按讚、留言（PR-7、PR-8 才做）。
- App 一旦問到「生活圈沒開」，會記住 10 分鐘（14.5）。所以開關打開後，最晚 10 分鐘、或把 App 完全關掉重開，就會看到新畫面。

---

## 4. 觀測

- 當天花了多少：看 Supabase 的 `practice_circle_daily_cost` 表，`cost_date`（台北日）那一列的 `spent_usd`。
- 在 `practice-chat` 的 Edge Function logs 搜 `practice_circle_`：
  - `practice_circle_cost_read_failed`、`practice_circle_cost_write_failed`：花費帳本讀寫失敗。照規格會照常生成（fail-open）。
  - `practice_circle_cost_usage_missing`：DeepSeek 沒回傳用量，這次改記保守估值。

---

## 5. 關閉

| 想要 | 做法 | 結果 |
| --- | --- | --- |
| 只停止花錢 | `npx.cmd --yes supabase secrets unset MOMENT_CIRCLE_GEN_ENABLED --project-ref fcmwrmwdoqiqdnbisdpg`（或設成 `false`） | 不再生成，已經有的內容照樣看得到 |
| 整個收起來 | `npx.cmd --yes supabase secrets unset MOMENT_CIRCLE_ENABLED --project-ref fcmwrmwdoqiqdnbisdpg`（或設成 `false`） | App 回到原本的「她們的動態」（最晚 10 分鐘，或重開 App） |
