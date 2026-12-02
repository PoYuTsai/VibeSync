// 生活圈 M2（per-user 層）RPC 的型別包裝（PR-7）。
//
// 只做「參數照 migration 的名字排好、回傳整理成型別」，不做決策。錯誤一律回傳
// `{ kind: "error" }` 或 null，不丟例外（同 circle_store.ts）。RPC 的名字、參數名與回傳欄位
// 由 circle_user_store_test.ts 對 M2 migration 原文比對。
//
// 這裡讀寫的是使用者自己的資料（按讚、分支），只給讀取 mode 與按讚 mode 用；生成的模組
// （circle_generate.ts、circle_prompt.ts）不准 import 這支（12.3 的牆）。
import {
  buildModelRateLimitedPayload,
  classifyModelRateLimitError,
  type ModelRateLimitReason,
} from "../_shared/model_rate_limit.ts";
import {
  CIRCLE_LIKES_LIST_MAX_KEYS,
  type CircleLikeTargetKind,
} from "./circle_user_db_contract.ts";
import type { CircleRpcResult, CircleSupabaseClient } from "./circle_store.ts";

/**
 * 按讚與取消讚的 per-user 限流（M2 預審 P3：每日 500 個讚數的是今天按下、還在的讚，
 * 來回切換本身 DB 不設限）。按讚不叫模型，擋的是濫用的寫入；共用 increment_model_usage
 * 的計數表（scope 是自由字串，不必加 migration），日窗跟其他 scope 一樣是 UTC 日。
 */
export const CIRCLE_LIKE_RATE_SCOPE = "practice_circle_like";
export const CIRCLE_LIKE_RATE_LIMITS = { perMinute: 30, perDay: 1000 } as const;

type Row = Record<string, unknown>;

function rowsOf(data: unknown): Row[] {
  if (Array.isArray(data)) {
    return data.filter((row): row is Row =>
      row !== null && typeof row === "object"
    );
  }
  return data !== null && typeof data === "object" ? [data as Row] : [];
}

/** supabase-js 的查詢可以接 AbortSignal（`.abortSignal()`）；測試的假 client 可能沒有。 */
type AbortableQuery = PromiseLike<CircleRpcResult> & {
  abortSignal?: (signal: AbortSignal) => PromiseLike<CircleRpcResult>;
};

async function call(
  supabase: CircleSupabaseClient,
  fn: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CircleRpcResult> {
  try {
    const query = supabase.rpc(fn, params) as AbortableQuery;
    // 給了 signal 就接上：呼叫端的期限到了會真的取消這個請求（#148 主審 P2）。
    const bounded = signal && typeof query.abortSignal === "function"
      ? query.abortSignal(signal)
      : query;
    return await bounded;
  } catch (e) {
    return {
      data: null,
      error: { message: e instanceof Error ? e.message : String(e) },
    };
  }
}

// ── 按讚 ───────────────────────────────────────────────────────────────────

export type CircleSetLikeResult =
  | { kind: "ok"; liked: boolean; changed: boolean }
  | { kind: "target_not_found" }
  | { kind: "cap_reached" }
  | { kind: "error"; message: string };

/** `set_practice_circle_like`：冪等；對象要存在才能按，取消讚不看對象（M2 U10）。 */
export async function setCircleLike(
  supabase: CircleSupabaseClient,
  opts: {
    userId: string;
    targetKey: string;
    targetKind: CircleLikeTargetKind;
    liked: boolean;
  },
): Promise<CircleSetLikeResult> {
  const result = await call(supabase, "set_practice_circle_like", {
    p_user_id: opts.userId,
    p_target_key: opts.targetKey,
    p_target_kind: opts.targetKind,
    p_liked: opts.liked,
  });
  if (result.error) return { kind: "error", message: result.error.message };
  const row = rowsOf(result.data)[0];
  if (!row) return { kind: "error", message: "set_practice_circle_like: no row" };
  if (row.outcome === "target_not_found") return { kind: "target_not_found" };
  if (row.outcome === "cap_reached") return { kind: "cap_reached" };
  if (row.outcome !== null && row.outcome !== undefined) {
    return { kind: "error", message: `unknown outcome ${String(row.outcome)}` };
  }
  if (typeof row.liked !== "boolean" || typeof row.changed !== "boolean") {
    return { kind: "error", message: "set_practice_circle_like: bad row" };
  }
  return { kind: "ok", liked: row.liked, changed: row.changed };
}

/**
 * `list_practice_circle_likes`：從給的鍵裡挑出這位使用者按過讚的。鍵去重後每 500 個一批；
 * 任何一批讀不到、或回應的形狀不對（不是陣列、列沒有 `target_key`）就回 null，分得出
 * 「沒有讚」與「回應壞了」（#148 主審 P3）。給了 `signal` 就在取消時停下來。
 */
export async function listCircleLikedKeys(
  supabase: CircleSupabaseClient,
  userId: string,
  keys: readonly string[],
  opts: { signal?: AbortSignal } = {},
): Promise<Set<string> | null> {
  const unique = [...new Set(keys)];
  const liked = new Set<string>();
  for (let i = 0; i < unique.length; i += CIRCLE_LIKES_LIST_MAX_KEYS) {
    if (opts.signal?.aborted) return null;
    const result = await call(supabase, "list_practice_circle_likes", {
      p_user_id: userId,
      p_target_keys: unique.slice(i, i + CIRCLE_LIKES_LIST_MAX_KEYS),
    }, opts.signal);
    if (result.error || !Array.isArray(result.data)) return null;
    for (const row of result.data) {
      if (
        row === null || typeof row !== "object" ||
        typeof (row as Row).target_key !== "string"
      ) {
        return null;
      }
      liked.add((row as Row).target_key as string);
    }
  }
  return liked;
}

// ── 分支 ───────────────────────────────────────────────────────────────────

/**
 * 這位使用者在這一串看得到的 AI 回覆節點 id（M2 的 list_practice_circle_branch 只回 ready、
 * 已經到顯示時刻的 AI 列）。按讚分支節點時用來確認節點在這一串。讀不到回 null。
 */
export async function listVisibleAiReplyIds(
  supabase: CircleSupabaseClient,
  userId: string,
  postKey: string,
): Promise<Set<string> | null> {
  const result = await call(supabase, "list_practice_circle_branch", {
    p_user_id: userId,
    p_post_keys: [postKey],
  });
  // 形狀不對（不是陣列、列缺了要用的欄位）就回 null，不當成「沒有節點」（#148 主審 P3）。
  if (result.error || !Array.isArray(result.data)) return null;
  const ids = new Set<string>();
  for (const row of result.data as unknown[]) {
    if (
      row === null || typeof row !== "object" ||
      typeof (row as Row).id !== "string" ||
      typeof (row as Row).post_key !== "string" ||
      typeof (row as Row).author_kind !== "string"
    ) {
      return null;
    }
  }
  for (const row of result.data as Row[]) {
    if (
      typeof row.id === "string" && row.post_key === postKey &&
      row.author_kind !== "user" && row.action === "reply"
    ) {
      ids.add(row.id.toLowerCase());
    }
  }
  return ids;
}

// ── 限流 ───────────────────────────────────────────────────────────────────

export type CircleLikeRateResult =
  | { kind: "allowed" }
  | {
    kind: "limited";
    reason: ModelRateLimitReason;
    payload: ReturnType<typeof buildModelRateLimitedPayload>;
  }
  | { kind: "failOpen"; errorMessage: string };

/**
 * 每次按讚或取消讚計一次（不分成功失敗）。超限回 limited；計數表本身壞掉就放行
 * （按讚不花錢，同 enforceModelRateLimit 的 fail-open），呼叫端記 log。
 */
export async function countCircleLikeToggle(
  supabase: CircleSupabaseClient,
  userId: string,
): Promise<CircleLikeRateResult> {
  const result = await call(supabase, "increment_model_usage", {
    p_user_id: userId,
    p_scope: CIRCLE_LIKE_RATE_SCOPE,
    p_minute_limit: CIRCLE_LIKE_RATE_LIMITS.perMinute,
    p_daily_limit: CIRCLE_LIKE_RATE_LIMITS.perDay,
  });
  if (!result.error) return { kind: "allowed" };
  const reason = classifyModelRateLimitError(result.error.message);
  if (reason) {
    return {
      kind: "limited",
      reason,
      payload: buildModelRateLimitedPayload(reason),
    };
  }
  return { kind: "failOpen", errorMessage: result.error.message };
}
