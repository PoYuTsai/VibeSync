// 供應商（Claude、DeepSeek）HTTP 200 回應內容的外層 JSON 解析，`claude.ts`、`deepseek.ts` 共用。
//
// 原生 `SyntaxError` 的訊息會摘錄回應原文（可能夾到這一輪送出去的對話、生活圈內容），往上傳就被重試、
// 降級、最終失敗的 warn 原樣記進 log，所以解析失敗一律改丟固定代碼（#175 主審第 2 輪 P1，Eric
// 2026-12-09：從來源修，所有聊天都修，規格修訂四十六）。型別仍是 `SyntaxError`，分類器的 `parse`、
// 監控的錯誤類型不變。
//
// 空的跟壞掉的分開（#175 主審第 3 輪第 1 件，規格修訂四十九）：
// - 內容是空的（或只有空白）→ `*_empty_body`：供應商這次什麼都沒送，算傳輸類（telemetry 的
//   `provider_error`）。教練提示與拆解卡兩發都這樣時，503 的 `failureReason` 是 `transport`，App 叫他
//   等一下再試，跟修訂四十六之前一樣。
// - 有內容但不是 JSON → `*_invalid_json`：算內容類（telemetry 的 `invalid_json`），同修訂四十六。

const PROVIDER_BODY_CODES = {
  claude: { empty: "claude_empty_body", invalid: "claude_invalid_json" },
  deepseek: { empty: "deepseek_empty_body", invalid: "deepseek_invalid_json" },
} as const;

/** 解析 HTTP 200 的回應內容；空的或不是 JSON 時丟 `SyntaxError`，訊息只有固定代碼。 */
export function parseProviderJsonBody(
  bodyText: string,
  provider: keyof typeof PROVIDER_BODY_CODES,
) {
  const codes = PROVIDER_BODY_CODES[provider];
  if (bodyText.trim().length === 0) throw new SyntaxError(codes.empty);
  try {
    return JSON.parse(bodyText);
  } catch (error) {
    throw error instanceof SyntaxError ? new SyntaxError(codes.invalid) : error;
  }
}
