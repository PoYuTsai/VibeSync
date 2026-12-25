# 維運每日摘要與即時通知

> 2026-12-25 建立。回答三件事：每天早上怎麼知道昨天的狀況、有人付錢或付款出事時怎麼當下知道、摘要自己壞掉時怎麼知道。

## 整體長相

```
每天 09:00（台北）
GitHub 排程 ──呼叫──→ Edge 函式 ops-digest ──→ 算昨天的數字、存一筆日帳
     │                                        └─→ Discord「每日」頻道
     └─ 呼叫失敗 ──→ GitHub 自己的 Discord webhook 告警（不經過 Supabase）

RevenueCat ──→ revenuecat-webhook ──┬─ 正式環境的購買、續訂、取消、退款、扣款失敗 ──→「每日」頻道（即時）
                                    └─ 驗證失敗、密鑰沒設、收入事件寫入失敗 ────────→「告警」頻道（即時）

delete-account ── 帳號刪了但有資料清理失敗 ──→「告警」頻道（即時）
```

## 每個節點為什麼存在

| 節點 | 檔案 | 為什麼要有 | 沒有會怎樣 |
| --- | --- | --- | --- |
| GitHub 排程 | `.github/workflows/ops-daily-digest.yml` | 當鬧鐘，也當看門狗。它在 Supabase 外面。 | Supabase 整個掛掉時沒有任何東西會叫。 |
| `ops-digest` 函式 | `supabase/functions/ops-digest/` | 數字在伺服器端算，GitHub 只知道成功與否。 | 要把資料庫權限交給 GitHub 才算得出來。 |
| 日帳表 | `ops_daily_snapshots`（migration `20261225120000`） | 一天一列的彙總數字。`ai_logs` 只留 30 天、刪帳號會刪掉那個人的收入事件。 | 月底無法重算；手機版後台要另外算。 |
| 彙總函式 | `ops_build_daily_snapshot(day)` | 一個區塊算不出來就標「未取得」，其他照算。 | 一張表出問題整份摘要就沒了，或把算不出來顯示成 0。 |
| webhook 即時通知 | `revenuecat-webhook/ops_notice.ts` | 第一個真的付費用戶出現時當下知道。 | 要等隔天摘要。 |
| 共用發送工具 | `_shared/ops_notify.ts` | 一個地方管頻道、逾時、@ 誰。 | 每支函式各寫一份，設定對不上（刪帳告警之前就是這樣送不出去）。 |

## 每日摘要的每一行

一天＝台北 00:00 到隔天 00:00。兩個例外是既有的花費帳本：練習室用 UTC 日，生活圈用台北日。

| 行 | 怎麼算 |
| --- | --- |
| 用戶 | 總數、當天新註冊、當天有動作的人（`ai_logs`、練習室、漏斗事件三個來源取聯集）。 |
| 訂閱：付費人數 | 方案是付費、RevenueCat 環境是 `PRODUCTION`、還沒過期、不在 `test_users`。 |
| 訂閱：⚠️ 那一行 | 方案是付費但不算付費用戶、而且不是內部測試帳號的兩種：過期沒降級、非正式環境（沙盒或手動設的）。有才顯示，出現就代表有外部帳號拿著不該有的付費額度。 |
| 訂閱：內部測試帳號那一行 | `test_users` 裡掛著付費方案的帳號數。這是刻意保留的，只說明、不算警告。 |
| 收入 | 只算正式環境。金額＝`INITIAL_PURCHASE`＋`RENEWAL` 的 `price_usd`。退款＝`CANCELLATION` 且 `cancel_reason` 是 `CUSTOMER_SUPPORT`，同時也算在取消裡。 |
| Webhook | 當天收到幾筆、最後一筆的時間。很久沒來會寫幾天前。 |
| AI | 只涵蓋有寫 `ai_logs` 的功能。Coach、鍵盤、練習室聊天、生圖沒有寫，所以另外註明。 |
| 花費帳本 | 練習室與生活圈兩本既有的每日帳。 |
| 回饋、排程 | 當天的回饋與負評數、生活圈檢舉數；資料庫排程跑了幾次、失敗幾次。 |

拿不到的數字一律寫「未取得」，不寫 0。Sentry 的崩潰數不在摘要裡（函式查不到 Sentry），崩潰告警由 Sentry 自己的規則發。

這裡的金額是營運觀察用的。公司實收以 Apple 財務報表與銀行入帳為準。

## 什麼時候會被即時通知

| 事件 | 頻道 | 條件 |
| --- | --- | --- |
| 新購買、續訂、取消續訂、退款、扣款失敗、更換方案 | 每日 | 正式環境，而且是第一次收到（RevenueCat 重送不重複通知）。沙盒不通知。 |
| 匿名 id 的購買 | 每日 | 正式環境。錢收了但沒對到帳號，方案不會自動生效。 |
| webhook 驗證失敗、密鑰沒設 | 告警 | 同類 30 分鐘只發一次（記在執行個體的記憶體裡，重啟會重算）。 |
| 收入事件寫入失敗 | 告警 | 每次。訂閱狀態照常更新，收入紀錄要人工補。 |
| 刪帳後資料清理失敗 | 告警 | 每次。 |
| 每日摘要沒發出來 | GitHub 的 webhook 頻道 | 排程試 3 次都失敗。 |

通知送不出去只留 log，不會改變原本的回應。

## 設定

Edge 的 secret（都沒設也不會壞，只是通知不發或發到回饋頻道）：

| 名稱 | 用途 | 沒設時 |
| --- | --- | --- |
| `OPS_DIGEST_SECRET` | 排程呼叫 `ops-digest` 的密鑰，至少 24 個字元 | 函式回 401（`not_configured`），排程會告警 |
| `DISCORD_OPS_DAILY_CHANNEL_ID` | 「每日」頻道 | 發到 `DISCORD_FEEDBACK_CHANNEL_ID` |
| `DISCORD_OPS_ALARM_CHANNEL_ID` | 「告警」頻道 | 發到 `DISCORD_FEEDBACK_CHANNEL_ID` |
| `DISCORD_OPS_ALARM_MENTION_USER_ID` | 告警時 @ 誰（Discord 使用者 ID） | 不 @ |
| `DISCORD_BOT_TOKEN` | 既有的機器人；要被加進上面兩個頻道 | 通知全部不發 |

GitHub：`secrets.OPS_DIGEST_SECRET`（同一個值）、既有的 `secrets.SUPABASE_PROD_URL`、`secrets.DISCORD_WEBHOOK_URL`、`vars.DISCORD_ERIC_USER_ID`。

`OPS_DIGEST_SECRET` 刻意沒有放進部署前的必要 secret 檢查：沒設只會讓摘要不發（而且會告警），不該擋住其他函式的部署。

## 上線順序

1. 套用 migration `20261225120000_ops_daily_snapshots.sql`（照 `docs/shared-agent-rules.md` 的定向流程）。
2. 設 Edge 與 GitHub 的 `OPS_DIGEST_SECRET`；開好頻道後設兩個頻道 ID。
3. 推 `main`：部署 `ops-digest`、`revenuecat-webhook`、`delete-account`。
4. 在 Actions 手動跑一次 `Ops Daily Digest`，確認 Discord 收到昨天的摘要。

順序 1 一定要在 3 之前：函式要呼叫 migration 建的函式與表。

## 常用操作

- 回補某一天：Actions → `Ops Daily Digest` → Run workflow，`day` 填台北日。最多回補 35 天。
- 重發已經發過的那一天：同上，勾 `force`。發的是當初存下來的那一份，不重算。
- 日帳只寫一次。某一天存下來之後不會被重試、重發或回補覆寫，因為來源資料之後只會變少（刪帳號會刪掉收入事件、`ai_logs` 只留 30 天）。真的要重算某一天，要人工在資料庫處理那一列，這支函式不提供。
- 看存下來的日帳：`select day, delivered_at, payload from ops_daily_snapshots order by day desc`。

## 收到告警怎麼辦

| 告警 | 先看 |
| --- | --- |
| 每日摘要沒有發出來 | 告警裡的 Actions 連結。`not_configured`＝密鑰沒設或太短；`unauthorized`＝兩邊密鑰不同；`snapshot_failed`＝資料庫，看 `ops-digest` 的 log；`discord_delivery_failed`＝機器人不在頻道或 token 失效；連不上＝看 Supabase 狀態。 |
| webhook 驗證失敗 | RevenueCat 後台的 webhook 送達紀錄。那邊也在失敗就是密鑰對不上；那邊正常就是有人在亂打網址，可以不理。 |
| 收入事件寫入失敗 | 錯誤碼。到 RevenueCat 後台找那筆交易，確認後補進 `revenue_events`。 |
| 摘要裡出現「未取得」 | `ops-digest` 的 log 與那個區塊讀的表。 |

## 已知限制

- GitHub 的排程可能晚幾分鐘到半小時。
- 付費人數用的是「算的當下」的訂閱狀態，不是那一天結束時的；隔很多天才回補的話會混進之後的變化。本月累計每天重新加總，付款人刪帳號後會變少（當天的日帳不受影響）。
- 某一天第一次算的時候有區塊「未取得」，那一天的日帳就停在未取得。
- Discord 送達後、記「已送出」之前如果剛好出錯，下一次呼叫會重發一則。
- AI 成本只有部分功能有記；補齊是另一項工作。
- 內部與親友試用帳號標在 `test_users`（2026-12-25 標了 9 個）。新增內部帳號時要補標，否則它的沙盒購買過期後會出現在 ⚠️ 那一行。
- 存著的日帳內容如果不是那一天的（被人工改壞），函式不發、回 `snapshot_failed`，排程會告警。重試與 `force` 都不會修好它（日帳只寫一次），要人工查那一列：`select day, payload->>'day' from ops_daily_snapshots where day = 'YYYY-MM-DD'`，確認後由人處理那一列再重跑。

## 手機上看：後台的「今日」頁

後台（Vercel 上的 `admin-dashboard`，推 `main` 會自動部署）的 `/today` 是手機版的每日總覽：最新一天的收入、付費用戶、用戶、系統與花費，下面列最近 31 天。它讀的就是 `ops_daily_snapshots`，所以數字跟 Discord 那一則一模一樣，存下後不會變。手機上側欄會收成最上面一排可以左右滑的連結。

管理員能讀日帳靠 migration `20261227120000`：登入的管理員（`admin_users` 白名單）只能讀，一般用戶讀到 0 列，沒登入的碰不到表。

## 後台的數字用同一套規則

後台（`admin-dashboard`）的總覽、收入、成本、訂閱四頁跟每日摘要同一套判斷，寫在 `admin-dashboard/lib/operations/real-numbers.ts`：收入只算正式環境的購買與續訂；付費用戶＝方案付費、正式環境、還沒過期。收入頁的「本月」「上月」照日曆算。
