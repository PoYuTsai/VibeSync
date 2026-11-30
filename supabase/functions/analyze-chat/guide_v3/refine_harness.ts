// 任務卡「再調一下」的整條路徑工具：用假 Supabase 跑正式 handler，模型呼叫交給呼叫端決定——測試給假回覆，
// 黑箱工具在付費閘內放行真的 API。其他對外連線（ai_logs）一律回成功、不連網。
//
// 假資料庫有狀態，照正式函式的規則走（#128 第 5 版）：
// - refine_free_allowance：一列，day_utc 換日歸零；consume_refine_free_allowance 照 migration 20260729000000
//   的規則：同一個 request_id 的授權紀錄找得到就照原本的結果回，沒有就看今天用了幾次、授權或拒絕並記一筆。
// - refine_free_claims：照「帳號＋request_id」存（一般微調和任務卡用同一個 requestId 時，任務卡用專用編號，
//   是不同的兩列）。
// - optimize_message_requests：照「帳號＋request_id」存；settle 時雜湊一樣就回那一列、不扣，不一樣就是不一致。
// 每一次資料表查詢與 RPC 都記下來，測試可以斷言「沒讀訂閱、帳本、免費次數」「沒有授權 RPC」。
// 給 refine_guide_v3_handler_test.ts 與 tools/v3-card-refine-blackbox 共用；入口不載入，不隨函式部署。
import { createAnalyzeChatHandler } from "../index.ts";

export const REFINE_HARNESS_USER_ID = "00000000-0000-4000-8000-0000000000aa";
export const REFINE_HARNESS_DAILY_LIMIT = 10;

export interface RefineHarnessRpc {
  readonly fn: string;
  readonly args: Record<string, unknown>;
}

export interface RefineHarnessQuery {
  readonly table: string;
  readonly filters: Readonly<Record<string, unknown>>;
}

export interface RefineHarnessOutcome {
  readonly status: number;
  readonly json: Record<string, unknown>;
  readonly rpcs: readonly RefineHarnessRpc[];
  readonly queries: readonly RefineHarnessQuery[];
  readonly state: RefineHarnessState;
}

/// 模型那一跳：收到 fallback.ts 送出的 body（與原本的 init，真跑時原樣轉送），回 Anthropic 的 Response。
export type RefineHarnessModel = (
  body: Record<string, unknown>,
  init: RequestInit | undefined,
) => Promise<Response>;

/// 今天的免費次數：還有（預設，今天還沒用過）、已經用完（今天用了 10 次）、或今天已經用了幾次。
export type RefineHarnessFreeAllowance = "available" | "exhausted" | number;

export interface RefineHarnessClaim {
  readonly requestId: string;
  readonly granted: boolean;
  readonly dayUtc?: string;
  /// 授權的時間（ISO）；沒給就是現在。
  readonly createdAt?: string;
}

export interface RefineHarnessLedgerRow {
  /// 帳本列的 request_id（任務卡要傳專用編號）；沒給就配任何編號（舊測試的寫法）。
  readonly requestId?: string;
  readonly inputHash: string;
  readonly result: Record<string, unknown>;
  /// true＝重播預檢讀不到、結算時才在（並行重試）。
  readonly appearsAtSettle?: boolean;
}

export interface RefineHarnessState {
  allowance: { day_utc: string; used_count: number } | null;
  readonly claims: Map<
    string,
    { granted: boolean; day_utc: string; created_at: string }
  >;
  readonly ledger: Map<
    string,
    {
      input_hash: string;
      result_json: Record<string, unknown>;
      created_at: string;
    }
  >;
  /// 每張表被讀了幾次（給 onRead 判斷時機）。
  readonly reads: Map<string, number>;
}

export interface RefineHarnessOptions {
  readonly freeAllowance?: RefineHarnessFreeAllowance;
  /// 直接給 refine_free_allowance 那一列（例如昨天的）；給了就不看 freeAllowance。
  readonly allowanceRow?: { day_utc: string; used_count: number } | null;
  /// 授權函式：照規則走（預設）、故障、或不管投影一律回已用完（兩筆同時搶最後一次輸了）。
  readonly consume?: "normal" | "unavailable" | "exhausted";
  readonly claims?: readonly RefineHarnessClaim[];
  /// 讀不到：免費次數那一列、授權紀錄、帳本。
  readonly unavailable?: readonly (
    | "refine_free_allowance"
    | "refine_free_claims"
    | "optimize_message_requests"
  )[];
  readonly ledgerRow?: RefineHarnessLedgerRow;
  /// 訂閱那一列的覆寫（例如則數已用完）。
  readonly subscription?: Record<string, unknown>;
  /// 登入的 email（測試帳號用 _shared/quota.ts 的 TEST_EMAILS）。
  readonly userEmail?: string;
  /// 跑這一次時暫時設定的環境變數（例如 ANALYZE_GUIDE_V3_CARD_REFINE=on）；跑完還原。
  readonly env?: Readonly<Record<string, string | undefined>>;
  /// 每次讀一張表之前呼叫（readCount 從 1 起算），可以改假資料庫的狀態（例如第二次讀授權紀錄時才出現）。
  readonly onRead?: (
    table: string,
    readCount: number,
    state: RefineHarnessState,
  ) => void;
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function key(userId: unknown, requestId: unknown): string {
  return `${String(userId)}:${String(requestId).toLowerCase()}`;
}

export function initialRefineHarnessState(
  options: RefineHarnessOptions,
  now = new Date(),
): RefineHarnessState {
  const today = utcDay(now);
  const allowance = options.allowanceRow !== undefined
    ? options.allowanceRow
    : options.freeAllowance === "exhausted"
    ? { day_utc: today, used_count: REFINE_HARNESS_DAILY_LIMIT }
    : typeof options.freeAllowance === "number"
    ? { day_utc: today, used_count: options.freeAllowance }
    : null;
  const claims = new Map<
    string,
    { granted: boolean; day_utc: string; created_at: string }
  >();
  for (const claim of options.claims ?? []) {
    claims.set(key(REFINE_HARNESS_USER_ID, claim.requestId), {
      granted: claim.granted,
      day_utc: claim.dayUtc ?? today,
      created_at: claim.createdAt ?? now.toISOString(),
    });
  }
  return {
    allowance: allowance ? { ...allowance } : null,
    claims,
    ledger: new Map(),
    reads: new Map(),
  };
}

function fakeSupabase(
  rpcs: RefineHarnessRpc[],
  queries: RefineHarnessQuery[],
  state: RefineHarnessState,
  options: RefineHarnessOptions,
) {
  const nowIso = new Date().toISOString();
  const subscription = {
    tier: "free",
    monthly_messages_used: 0,
    daily_messages_used: 0,
    daily_reset_at: nowIso,
    monthly_reset_at: nowIso,
    ...(options.subscription ?? {}),
  };
  const unavailable = new Set<string>(options.unavailable ?? []);
  const ledgerRow = options.ledgerRow;
  const ledgerRowMatches = (requestId: unknown) =>
    ledgerRow !== undefined &&
    (ledgerRow.requestId === undefined ||
      ledgerRow.requestId.toLowerCase() === String(requestId).toLowerCase());

  const read = (
    table: string,
    filters: Record<string, unknown>,
  ): { data: unknown; error: unknown } => {
    const count = (state.reads.get(table) ?? 0) + 1;
    state.reads.set(table, count);
    options.onRead?.(table, count, state);
    if (unavailable.has(table)) {
      return { data: null, error: { message: `${table} read failed` } };
    }
    if (table === "subscriptions") return { data: subscription, error: null };
    if (table === "refine_free_allowance") {
      return {
        data: state.allowance ? { ...state.allowance } : null,
        error: null,
      };
    }
    if (table === "refine_free_claims") {
      const claim = state.claims.get(key(filters.user_id, filters.request_id));
      const cutoff = filters["created_at>="];
      if (
        !claim ||
        (typeof cutoff === "string" && claim.created_at < cutoff)
      ) return { data: null, error: null };
      return {
        data: { granted: claim.granted, created_at: claim.created_at },
        error: null,
      };
    }
    if (table === "optimize_message_requests") {
      const stored = state.ledger.get(key(filters.user_id, filters.request_id));
      if (stored) return { data: { ...stored }, error: null };
      if (ledgerRowMatches(filters.request_id) && !ledgerRow!.appearsAtSettle) {
        return {
          data: {
            input_hash: ledgerRow!.inputHash,
            result_json: ledgerRow!.result,
            created_at: nowIso,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    }
    return { data: null, error: null };
  };

  const query = (table: string) => {
    const filters: Record<string, unknown> = {};
    let writing = false;
    const resolve = () => {
      // 寫入（訂閱換日重設之類）不算查詢；訂閱照舊回那一列，跟原本的假資料庫一樣。
      if (writing) {
        return {
          data: table === "subscriptions" ? subscription : null,
          error: null,
        };
      }
      queries.push({ table, filters: { ...filters } });
      return read(table, filters);
    };
    // deno-lint-ignore no-explicit-any
    const builder: any = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters[column] = value;
        return builder;
      },
      gte: (column: string, value: unknown) => {
        filters[`${column}>=`] = value;
        return builder;
      },
      is: () => builder,
      update: () => {
        writing = true;
        return builder;
      },
      insert: () => {
        writing = true;
        return builder;
      },
      maybeSingle: () => Promise.resolve(resolve()),
      single: () => Promise.resolve(resolve()),
      then: (onFulfilled: (value: unknown) => unknown) =>
        onFulfilled(resolve()),
    };
    return builder;
  };

  const consume = (args: Record<string, unknown>) => {
    if (options.consume === "unavailable") {
      return { data: null, error: { message: "consume failed" } };
    }
    const limit = Number(args.p_daily_limit);
    const today = utcDay(new Date());
    if (!state.allowance || state.allowance.day_utc !== today) {
      state.allowance = { day_utc: today, used_count: 0 };
    }
    // 跟正式授權函式一樣：先刪掉這個帳號 7 天前的授權紀錄（`20260729000000_refine_free_allowance.sql` 的 DELETE），
    // 再找同一個編號。過期的舊授權不能沿用（程式主審第 1 輪 P2-4）。
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const userPrefix = `${String(args.p_user_id)}:`;
    for (const [storedKey, claim] of state.claims) {
      if (
        storedKey.startsWith(userPrefix) &&
        Date.parse(claim.created_at) < cutoff
      ) {
        state.claims.delete(storedKey);
      }
    }
    const claimKey = key(args.p_user_id, args.p_request_id);
    const existing = state.claims.get(claimKey);
    const used = state.allowance.used_count;
    if (existing) {
      return {
        data: {
          granted: existing.granted,
          used,
          remaining: Math.max(0, limit - used),
        },
        error: null,
      };
    }
    if (options.consume === "exhausted" || used >= limit) {
      state.claims.set(claimKey, {
        granted: false,
        day_utc: today,
        created_at: new Date().toISOString(),
      });
      return { data: { granted: false, used, remaining: 0 }, error: null };
    }
    state.allowance.used_count = used + 1;
    state.claims.set(claimKey, {
      granted: true,
      day_utc: today,
      created_at: new Date().toISOString(),
    });
    return {
      data: { granted: true, used: used + 1, remaining: limit - used - 1 },
      error: null,
    };
  };

  const settle = (args: Record<string, unknown>) => {
    const ledgerKey = key(args.p_user_id, args.p_request_id);
    const stored = state.ledger.get(ledgerKey) ??
      (ledgerRowMatches(args.p_request_id)
        ? {
          input_hash: ledgerRow!.inputHash,
          result_json: ledgerRow!.result,
          created_at: nowIso,
        }
        : undefined);
    if (stored) {
      return stored.input_hash === args.p_input_hash
        ? {
          data: {
            result: stored.result_json,
            charged: false,
            monthlyUsed: 0,
            dailyUsed: 0,
          },
          error: null,
        }
        : {
          data: null,
          error: {
            message: "OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH",
            code: "P0001",
          },
        };
    }
    // 帳本照呼叫端要求扣或不扣（p_charge_quota），跟正式函式一樣。
    const charged = args.p_charge_quota === true;
    state.ledger.set(ledgerKey, {
      input_hash: String(args.p_input_hash),
      result_json: args.p_result_json as Record<string, unknown>,
      created_at: new Date().toISOString(),
    });
    return {
      data: {
        result: args.p_result_json,
        charged,
        monthlyUsed: charged ? 1 : 0,
        dailyUsed: charged ? 1 : 0,
      },
      error: null,
    };
  };

  return {
    auth: {
      getUser: () =>
        Promise.resolve({
          data: {
            user: {
              id: REFINE_HARNESS_USER_ID,
              email: options.userEmail ?? "refine@example.com",
            },
          },
          error: null,
        }),
    },
    from: query,
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "consume_refine_free_allowance") {
        return Promise.resolve(consume(args));
      }
      if (fn === "settle_optimize_message_request") {
        return Promise.resolve(settle(args));
      }
      return Promise.resolve({ data: null, error: null });
    },
    // deno-lint-ignore no-explicit-any
  } as any;
}

/// 送一次請求（App 的 body 原樣），跑完整個 handler；跑的時候暫時換掉 fetch 與環境變數。可以傳進上一次的
/// state，接著跑（例如同一個 requestId 重送、或一般微調與任務卡共用同一個假資料庫）。
export async function runRefineThroughHandler(
  body: Record<string, unknown>,
  model: RefineHarnessModel,
  options: RefineHarnessOptions = {},
  state: RefineHarnessState = initialRefineHarnessState(options),
): Promise<RefineHarnessOutcome> {
  const rpcs: RefineHarnessRpc[] = [];
  const queries: RefineHarnessQuery[] = [];
  const handler = createAnalyzeChatHandler({
    createSupabaseClient: () => fakeSupabase(rpcs, queries, state, options),
  });
  const originalFetch = globalThis.fetch;
  const savedEnv = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(options.env ?? {})) {
    savedEnv.set(name, Deno.env.get(name));
    if (value === undefined) Deno.env.delete(name);
    else Deno.env.set(name, value);
  }
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    if (url.startsWith("https://api.anthropic.com/")) {
      return model(JSON.parse(String(init?.body)), init);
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
    return {
      status: response.status,
      json: await response.json(),
      rpcs,
      queries,
      state,
    };
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of savedEnv) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

/// 假模型的回覆：Anthropic messages API 的形狀，內容是一段文字。
export function fakeModelResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      id: "msg_refine_harness",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 120, output_tokens: 30 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}
