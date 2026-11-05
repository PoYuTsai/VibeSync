發現三項 P2，尚不符合「文案只在內容為真的狀態顯示」。皆是本次沿用的既有問題，並非新增扣費行為：

- **P2 — `practice_chat_screen.dart:2014`**：僅依 `aiReplyCount > 0` 顯示「開聊已扣 1 則」，但測試帳號不扣款（`handler.ts:5431`）。應依實際扣費狀態顯示，提示與續聊價格也需處理此例外。
- **P2 — `practice_chat_screen.dart:2558`**：恢復已付費的舊提示時，仍可顯示「提示 扣 1 則」。Provider `:682–703` 保留原請求供替換，而 `hint_prefetch.ts:103` 在 `quotaAlreadyPaid=true` 時不再扣款。此狀態應使用替換提示的文案。
- **P2 — `practice_chat_screen.dart:1998`**：恢復已停用的舊拆解時，即使只有一回合，也會顯示「已聊滿 20 回合」。Provider `:1390–1428` 會設定 `debrief=null`、`sessionComplete=true`；現有測試 `practice_chat_screen_style_test.dart:816` 即包含一回合的案例。應區分已結束與真正達到上限。

核准表格九項均已套用，未見額外行為變更。`Text.rich` 保留停用顏色繼承、語義文字與原有分支。守門測試目前非空集合通過，能抓到舊文案，但只涵蓋單引號單行字串。

封包 SHA256 全數驗證通過；未重跑 Flutter，1009 項通過屬封包提供的證據。已於工具紀錄綁定快照與結構化審查回覆 SHA256。未修改檔案。

VERDICT: BLOCKED