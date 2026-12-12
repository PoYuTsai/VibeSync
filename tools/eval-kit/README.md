# eval-kit：評測工具的共用呼叫程式

會花錢呼叫模型的評測工具（黑箱、評審、是非題檢查）一律從這裡呼叫，不要自己再寫一次
`fetch`。

## 為什麼

同一類事故在各自手寫呼叫的工具裡重複發生過：

- **跟正式環境對不上**：模型名沒跟著換、沒關 thinking 把 `max_tokens` 吃光、拿
  `content[0]` 當文字。整串結論作廢。
- **沒存原文**：模型有回、但工具解析不出來，只留下一個
  `null`。付過錢的那一次查不出原因，只能重跑。
- **評審失敗安靜變成空值**：畫面上只是少幾筆，其實一筆都沒跑。

## 它替你做的事

`createEvalCaller` 的一次 `call()` 只有一條路：

1. 等前一筆的回覆落盤。
2. 照最壞情況預留費用；超過 `--budget-usd`、到
   `--max-calls`、或前一筆還沒結算，就整批停、不送。
3. 先在 `requests.jsonl` 記「要送了」。
4. 送出。
5. 有可信的用量就照實結算；沒有就保留預留額、整批停。
6. 模型原文、`stop_reason`、用量、耗時寫進 `responses.jsonl`。
7. 你解析完原文後叫 `finish()`：記成 `done` 或 `failed`；連續 3
   筆內容不合格就整批停。

呼叫失敗只回固定代碼（`CONNECTION_FAILED`、`HTTP_ERROR`、`INVALID_REPLY`），不會變成
`null` 混過去；寫進檔案前一律遮掉金鑰。

## 怎麼用

```ts
import {
  anthropicRequestBody,
  callAnthropic,
  claimDir,
  cleanApiKey,
  createEvalCaller,
  createJournal,
  createPaidGate,
  paidRunLimits,
  promptChars,
  redactor,
} from "../eval-kit/mod.ts";
import { SONNET_5_PRICING } from "../../supabase/functions/_shared/model_pricing.ts";
import { SONNET_5_MODEL } from "../../supabase/functions/_shared/model_request_params.ts";

// 1. 真跑的四個旗標缺一個就拒絕；沒帶 --run 回 null，走乾跑（不讀金鑰、不連網、不寫檔）。
const limits = paidRunLimits({ run, confirmPaid, maxCalls, budgetUsd });
if (limits === null) return dryRun();

// 2. 金鑰、輸出資料夾（同一個 tag 不覆寫）、兩份流水。
const apiKey = cleanApiKey(
  await Deno.readTextFile(`${home}/.config/anthropic/key`),
);
await claimDir(OUT_ROOT, outDir);
const gate = createPaidGate({
  maxCalls: limits.maxCalls,
  budgetUsd: limits.budgetUsd,
  pricingFor: () => SONNET_5_PRICING,
});
const redact = redactor(apiKey);
const journal = (name: string) =>
  createJournal(new URL(name, outDir), () => gate.stop(), Deno, redact);
const nativeFetch = globalThis.fetch;
const caller = createEvalCaller({
  gate,
  requests: journal("requests.jsonl"),
  responses: journal("responses.jsonl"),
  send: (body) => callAnthropic(nativeFetch, apiKey, body),
});

// 3. 一筆一筆送。
for (const item of items) {
  const body = anthropicRequestBody({
    model: SONNET_5_MODEL,
    visibleMaxTokens: 800,
    system: SYSTEM,
    user: promptFor(item),
  });
  const chars = promptChars(body);
  const sent = await caller.call({
    id: item.id,
    model: SONNET_5_MODEL,
    body,
    chars: chars.system + chars.user,
    maxTokens: body.max_tokens as number,
  });
  if (!sent) continue; // 閘門沒放行：整批已經停了
  const parsed = sent.reply.raw === null ? null : parse(sent.reply.raw);
  await sent.finish({
    usable: parsed !== null,
    invalidCode: "INVALID_CONTENT",
  });
}
```

完整的例子：`tools/v3-card-check-eval/check.ts`（含接著跑、報表、乾跑估價）。

## 規矩

- **模型與參數讀正式環境的**：模型名用 `_shared/model_request_params.ts`
  或該功能自己 export 的常數，thinking／effort／`max_tokens` 用
  `anthropicRequestBody`（裡面呼叫正式環境的 `modelRequestParams` 與
  `maxTokensFor`），單價用
  `_shared/model_pricing.ts`。不要在工具裡寫死字串或數字。
- **要量正式環境的行為，就呼叫正式環境的程式**：黑箱要走 handler
  或生成函式本身（例如
  `tools/v3-card-variety-blackbox`、`tools/circle-reply-sample`），閘門與流水照樣用這裡的。
- **DeepSeek**：呼叫用正式環境的
  `supabase/functions/practice-chat/deepseek.ts`（`callDeepSeekWithUsage`）。這裡的
  `createPaidGate` 目前只會算 Anthropic 的四格單價，DeepSeek 的預留與結算先照
  `tools/circle-reply-sample/run.ts`
  的做法；流水、輸出資料夾、金鑰遮蔽可以直接用這裡的。
- **付費真跑要 Eric 當次說「跑」**：旗標齊了不等於授權。
- **結論要寫模型名**；先量同一份輸入重跑的雜訊，再談差異。

## 守門

`mod_test.ts` 最後一支測試會掃 `tools/`：新的檔案自己寫了模型網址就失敗（測試檔
`*_test.ts` 不掃：測試可以斷言假請求的網址）。清單只列 2026-12-12
以前的舊工具，只能變短——舊工具下次要重跑時改走這裡，再把它從清單拿掉。
