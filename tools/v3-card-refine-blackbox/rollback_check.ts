// 伺服器退回舊版的驗證（#128 規格第 7 節，設計審第 3 輪 P1-2 與新發現）：從 git worktree 載入指定 SHA 的
// analyze-chat handler，自己注入假依賴——今天的免費次數已用完、授權一律拒絕、則數也已用完（不用舊版 harness 的
// 預設值：舊 harness 回空投影與成功授權，照用驗不到「已用完」的前提）——送一次新 App 的 version 2 任務卡請求：
// 要回 400 INVALID_GUIDE_V3_CARD，授權 RPC、模型、結算、加扣則數的呼叫都是 0。帶 --ocr 時另外送兩次截圖辨識
// （本月則數用完、今天則數用完各一次）：都要被額度守門擋下——回 429、對應的 error 與剩餘 0，不呼叫模型、不進 OCR
// 計次（退回目標要保有現行的截圖辨識額度守門；44022609 沒有，所以它只拿來驗舊解析器、不能部署）。其他錯誤（400、
// 401、500）不算擋下（程式主審第 1 輪 P2-3）。
//
//   git worktree add /tmp/vs-44022609 44022609
//   deno run --no-prompt --allow-read --allow-env \
//     tools/v3-card-refine-blackbox/rollback_check.ts --worktree=/tmp/vs-44022609
//   git worktree add /tmp/vs-target <退回目標 SHA>
//   deno run --no-prompt --allow-read --allow-env \
//     tools/v3-card-refine-blackbox/rollback_check.ts --worktree=/tmp/vs-target --ocr
//
// 不連網、不花錢、不讀金鑰。
export const ROLLBACK_USER_ID = "00000000-0000-4000-8000-0000000000aa";

/// 授權、結算、加扣則數：退回的伺服器擋下新格式時，這幾個 RPC 一次都不能有。
export const FORBIDDEN_RPCS = [
  "consume_refine_free_allowance",
  "settle_optimize_message_request",
  "increment_usage",
] as const;

export interface RollbackRpc {
  readonly fn: string;
  readonly args: Record<string, unknown>;
}

export interface RollbackRun {
  readonly status: number;
  readonly code: string | null;
  readonly modelCalls: number;
  readonly rpcs: readonly RollbackRpc[];
  /// 回應的 JSON（截圖辨識要看 error 與剩餘次數）。
  readonly body?: Record<string, unknown>;
}

/// 注入哪一種則數用完：任務卡兩種都用完；截圖辨識分開驗本月、今天。
export type QuotaExhausted = "both" | "monthly" | "daily";

// deno-lint-ignore no-explicit-any
export type HandlerFactory = (deps: { createSupabaseClient: () => any }) => (
  request: Request,
) => Promise<Response>;

/// 新 App 會送的 version 2 任務卡請求。
export function taskCardRequestBody(): Record<string, unknown> {
  return {
    messages: [
      { isFromMe: true, content: "那家拉麵妳吃過嗎" },
      { isFromMe: false, content: "還沒耶 一直想去" },
    ],
    userDraft: "那就週六\n我來訂位",
    refineInstruction: "短一點",
    guideV3Card: {
      version: 2,
      spec: {
        task: "push",
        effectiveTask: "push",
        voice: "default",
        method: "reaction",
        questionBudget: 0,
        questionCount: 0,
      },
      quick: "shorter",
    },
    expectedUserId: ROLLBACK_USER_ID,
    requestId: crypto.randomUUID(),
    billingProtocolVersion: 3,
  };
}

/// 截圖辨識的請求（一張很小的假圖）。
export function ocrRequestBody(): Record<string, unknown> {
  return {
    messages: [],
    images: [{ data: "iVBORw0KGgo=", mediaType: "image/jpeg", order: 1 }],
    recognizeOnly: true,
    billingProtocolVersion: 3,
  };
}

/// 免費次數已用完、授權一律拒絕、則數也已用完的假 Supabase（照舊版 handler 會讀的表）。[quota] 決定用完的是本月、
/// 今天，還是兩個都用完；重設時間是現在，handler 不會把它歸零。
// deno-lint-ignore no-explicit-any
export function exhaustedSupabase(
  rpcs: RollbackRpc[],
  quota: QuotaExhausted = "both",
  // deno-lint-ignore no-explicit-any
): any {
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const subscription = {
    tier: "free",
    monthly_messages_used: quota === "daily" ? 0 : 100000,
    daily_messages_used: quota === "monthly" ? 0 : 100000,
    daily_reset_at: nowIso,
    monthly_reset_at: nowIso,
  };
  const query = (table: string) => {
    const result = {
      data: table === "subscriptions"
        ? subscription
        : table === "refine_free_allowance"
        ? { day_utc: today, used_count: 10 }
        : null,
      error: null,
    };
    // deno-lint-ignore no-explicit-any
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      gte: () => builder,
      lte: () => builder,
      lt: () => builder,
      is: () => builder,
      order: () => builder,
      limit: () => builder,
      update: () => builder,
      insert: () => builder,
      upsert: () => builder,
      maybeSingle: () => Promise.resolve(result),
      single: () => Promise.resolve(result),
      then: (resolve: (value: unknown) => unknown) => resolve(result),
    };
    return builder;
  };
  return {
    auth: {
      getUser: () =>
        Promise.resolve({
          data: {
            user: { id: ROLLBACK_USER_ID, email: "rollback@example.com" },
          },
          error: null,
        }),
    },
    from: query,
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "consume_refine_free_allowance") {
        return Promise.resolve({
          data: { granted: false, used: 10, remaining: 0 },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
}

export async function runOnce(
  createHandler: HandlerFactory,
  body: Record<string, unknown>,
  quota: QuotaExhausted = "both",
): Promise<RollbackRun> {
  const rpcs: RollbackRpc[] = [];
  let modelCalls = 0;
  const handler = createHandler({
    createSupabaseClient: () => exhaustedSupabase(rpcs, quota),
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    if (url.startsWith("https://api.anthropic.com/")) {
      modelCalls++;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "msg_rollback",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5",
            content: [{
              type: "text",
              text: JSON.stringify({
                optimizedMessage: {
                  original: "x",
                  optimized: "那就週六\n我來訂位",
                  reason: "",
                },
              }),
            }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response("{}", { status: 201 }));
  }) as typeof fetch;
  try {
    const response = await handler(
      new Request("http://localhost/analyze-chat", {
        method: "POST",
        headers: {
          Authorization: "Bearer fake-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
    const json = await response.json().catch(() => ({}));
    return {
      status: response.status,
      code: typeof json?.code === "string" ? json.code : null,
      modelCalls,
      rpcs,
      body: json && typeof json === "object" ? json : {},
    };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/// 任務卡請求的驗收：回 400 INVALID_GUIDE_V3_CARD，授權、模型、結算、加扣則數都是 0。
export function taskCardFailures(run: RollbackRun): string[] {
  const failures: string[] = [];
  if (run.status !== 400 || run.code !== "INVALID_GUIDE_V3_CARD") {
    failures.push(
      `任務卡請求要回 400 INVALID_GUIDE_V3_CARD，實際 ${run.status} ${run.code}`,
    );
  }
  if (run.modelCalls !== 0) {
    failures.push(`任務卡請求呼叫了模型 ${run.modelCalls} 次`);
  }
  for (const fn of FORBIDDEN_RPCS) {
    const n = run.rpcs.filter((r) => r.fn === fn).length;
    if (n > 0) failures.push(`任務卡請求呼叫了 ${fn} ${n} 次`);
  }
  return failures;
}

/// 截圖辨識的額度守門：本月、今天則數用完各自回的 429（基準 `analyze_chat_handler.ts:648–657` 那兩段）。
export const OCR_QUOTA_GATES = {
  monthly: { error: "Monthly limit exceeded", remaining: "monthlyRemaining" },
  daily: { error: "Daily limit exceeded", remaining: "dailyRemaining" },
} as const;

/// 進了 OCR 計次或加扣則數：額度守門擋下時一次都不能有。
export const OCR_FORBIDDEN_RPCS = ["increment_ocr_usage", "increment_usage"];

/// 截圖辨識的驗收：一定要是額度守門擋下（429、對應的 error、剩餘 0），不呼叫模型、不進 OCR 計次。400、401、500
/// 這些別的錯誤不算（程式主審第 1 輪 P2-3）。
export function ocrFailures(
  run: RollbackRun,
  quota: "monthly" | "daily",
): string[] {
  const failures: string[] = [];
  const gate = OCR_QUOTA_GATES[quota];
  const label = quota === "monthly" ? "本月" : "今天";
  if (run.status !== 429) {
    failures.push(
      `${label}則數用完的帳號截圖辨識要被額度守門擋下（429），實際 ${run.status}`,
    );
  }
  if (run.body?.error !== gate.error) {
    failures.push(
      `${label}則數用完要回「${gate.error}」，實際 ${String(run.body?.error)}`,
    );
  }
  if (run.body?.[gate.remaining] !== 0) {
    failures.push(
      `${label}則數用完時 ${gate.remaining} 要是 0，實際 ${
        String(run.body?.[gate.remaining])
      }`,
    );
  }
  if (run.modelCalls !== 0) {
    failures.push(
      `${label}則數用完的帳號截圖辨識呼叫了模型 ${run.modelCalls} 次`,
    );
  }
  for (const fn of OCR_FORBIDDEN_RPCS) {
    const n = run.rpcs.filter((r) => r.fn === fn).length;
    if (n > 0) failures.push(`${label}則數用完的截圖辨識呼叫了 ${fn} ${n} 次`);
  }
  return failures;
}

function parseArgs(
  args: readonly string[],
): { worktree: string; ocr: boolean } {
  let worktree = "";
  let ocr = false;
  for (const arg of args) {
    const m = arg.match(/^--worktree=(.+)$/);
    if (m) worktree = m[1];
    else if (arg === "--ocr") ocr = true;
    else throw new Error(`看不懂的參數：${arg}`);
  }
  if (!worktree) throw new Error("--worktree=<舊版的 git worktree 路徑> 必填");
  return { worktree, ocr };
}

async function main(): Promise<void> {
  const { worktree, ocr } = parseArgs(Deno.args);
  const entry = new URL(
    "supabase/functions/analyze-chat/index.ts",
    `file://${worktree.replace(/\/?$/, "/")}`,
  );
  const { createAnalyzeChatHandler } = await import(entry.href) as {
    createAnalyzeChatHandler: HandlerFactory;
  };
  // handler 會印很多 log；這裡只印結論。
  const print = console.log.bind(console);
  const saved = [console.log, console.info, console.warn, console.error];
  console.log =
    console.info =
    console.warn =
    console.error =
      () => {};
  let card: RollbackRun;
  let ocrMonthly: RollbackRun | null = null;
  let ocrDaily: RollbackRun | null = null;
  try {
    card = await runOnce(createAnalyzeChatHandler, taskCardRequestBody());
    if (ocr) {
      ocrMonthly = await runOnce(
        createAnalyzeChatHandler,
        ocrRequestBody(),
        "monthly",
      );
      ocrDaily = await runOnce(
        createAnalyzeChatHandler,
        ocrRequestBody(),
        "daily",
      );
    }
  } finally {
    [console.log, console.info, console.warn, console.error] = saved;
  }
  const failures = [
    ...taskCardFailures(card),
    ...(ocrMonthly ? ocrFailures(ocrMonthly, "monthly") : []),
    ...(ocrDaily ? ocrFailures(ocrDaily, "daily") : []),
  ];
  const ocrSummary = (run: RollbackRun) => ({
    status: run.status,
    error: run.body?.error ?? null,
    monthlyRemaining: run.body?.monthlyRemaining ?? null,
    dailyRemaining: run.body?.dailyRemaining ?? null,
    modelCalls: run.modelCalls,
    rpcs: run.rpcs.map((r) => r.fn),
  });
  print(JSON.stringify(
    {
      worktree,
      taskCard: {
        status: card.status,
        code: card.code,
        modelCalls: card.modelCalls,
        rpcs: card.rpcs.map((r) => r.fn),
      },
      ...(ocrMonthly && ocrDaily
        ? {
          ocrMonthlyExhausted: ocrSummary(ocrMonthly),
          ocrDailyExhausted: ocrSummary(ocrDaily),
        }
        : {}),
      failures,
    },
    null,
    2,
  ));
  if (failures.length > 0) Deno.exitCode = 1;
}

if (import.meta.main) {
  await main();
}
