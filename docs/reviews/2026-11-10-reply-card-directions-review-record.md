# 回覆卡走向：審查紀錄

Bruce 2026-11-09 交來統整報告；Eric 2026-11-10「好 你接續處理」（#120 盲選後的三項決定都照預設）。R2（正式 Edge Function 的 AI 提示與排卡、存下來的紀錄、AI 成本）。寫程式：Claude。主審：Codex（gpt-6-astra，effort high，唯讀）。規格見 `docs/plans/2026-11-09-reply-card-directions-spec.md`。

| 輪 | 審查 head | 封包 SHA256SUMS | 回覆 sha256 | 判定 |
|---|---|---|---|---|
| 1 | `faa53dd7` | `db1bc539b0fa71aa3383d899cead1e1fcdf507b02925b5f8f5b31649a5d3af42` | `7695d6eb37965e4bb6f10045814e223b9592dcc91dd032baf87792b38dc522e2` | VERDICT: BLOCKED（2 P2、1 P3） |
| 2 | `62e8bdaf` | `4f902d4c811c1e1a17666734696b91d2704492a2f3a58417870af6e8fb32fa22` | `de30885e43dd59fa8c904f8bd31251f45d9ceb5d3729af6422e7e92608a5faa1` | VERDICT: APPROVED |

回覆原文在 `docs/reviews/2026-11-10-reply-card-directions/`，沒有改動。

- 第 1 輪審整條分支（`b9103763..faa53dd7`），第 2 輪只審修正的差異（`faa53dd7..62e8bdaf`）。兩輪主審都沒有重跑測試，依據的是封包裡我們實跑的輸出：最後的 head Edge 契約測試 3602 過、0 敗、1 略過，比較工具測試 20 過。
- 正式程式的 P2：她撒嬌又說了別的事（例如工作很煩）、心情差時，只回甜話的那張卡被排到「站她那邊」。修正後回甜話的共鳴卡不排走向，也不算進「共鳴卡兩張以上才排」；她只傳了甜話時，只有接住的短回照 D5 分走向。這是正式程式唯一的修正（`card_directions.ts` 的 `isWarmCard`）。
- 比較工具的 P2：各臂沒有先清掉這次要比的兩個開關，外面的環境已經設了就會比錯。改成每一臂都明確設好或清掉（`run.ts` 的 `armEnv`）。
- 比較工具的 P3：報表與盲選表的資料夾名沒有檢查，`../` 可以寫到 `out/` 外面。改成只接受 `out/` 底下的一層資料夾（`out_dir.ts`）。
- 已經跑的四次付費比較與給 Bruce 的盲選表不受這三條影響：現況臂 63 筆沒有一筆帶走向，啟動的環境沒有任何 `ANALYZE_` 變數；315 筆紀錄沒有任何一組排出「回甜話而且是共鳴」的卡；重產的盲選表跟實際給他的那一份逐位元組相同。
- 主審接受的既有限制：`out/` 底下的符號連結不檢查；報表與盲選表重用同一個資料夾名會覆寫同名的衍生檔，不會動付費紀錄。
- 兩個新開關 `ANALYZE_GUIDE_V3_DIRECTIONS`、`ANALYZE_GUIDE_V3_DIRECTIONS_NOTE` 預設關；沒設時線上行為跟現在一字不差。

## 開關現況怎麼查

- 兩個開關是這次新加的名字，沒設就是關。上線的下一步只把 `ANALYZE_GUIDE_V3_DIRECTIONS` 設成 `test`：只有測試帳號（`_shared/quota.ts` 的 `TEST_EMAILS`）走新版，其他帳號照舊；`ANALYZE_GUIDE_V3_DIRECTIONS_NOTE` 不設。設成 `test` 與之後要不要全開，都要 Eric 當次核准。
- 這份紀錄不會跟著開關更新。要知道線上現在的值，用 Management API 唯讀查 secrets、比對 digest；不要拿這份文件或規格推論。
