// 生活圈 M2（per-user 層）RPC 的型別包裝（PR-7）。
//
// 只做「參數照 migration 的名字排好、回傳整理成型別」，不做決策。錯誤一律回傳
// `{ kind: "error" }` 或 null，不丟例外（同 circle_store.ts）。RPC 的名字、參數名與回傳欄位
// 由 circle_user_store_test.ts 對 M2 migration 原文比對。
//
// 這裡讀寫的是使用者自己的資料（按讚、回覆、分支、靜音、回報），給讀取 mode、按讚、回覆與回報的
// mode，以及 per-user 的 AI 回覆生成（circle_reply_gen.ts，PR-7c）用。全域生成的模組（circle_generate.ts、
// circle_prompt.ts 與它們 import 的每一支）不准 import 這支（12.3 的牆）。
import {
  buildModelRateLimitedPayload,
  classifyModelRateLimitError,
  type ModelRateLimitReason,
} from "../_shared/model_rate_limit.ts";
import {
  CIRCLE_AI_REPLY_ACTIONS,
  CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  CIRCLE_AI_REPLY_MAX_ATTEMPTS,
  CIRCLE_AI_REPLY_MAX_DEPTH,
  CIRCLE_BRANCH_LIST_MAX_KEYS,
  CIRCLE_LIKES_LIST_MAX_KEYS,
  CIRCLE_REPLY_AUTHOR_KINDS,
  CIRCLE_REPLY_RATE_LIMITS,
  type CircleAiReplyAction,
  type CircleLikeTargetKind,
  type CircleMuteKind,
  type CircleReportReason,
} from "./circle_user_db_contract.ts";
import type { CircleBranchRow } from "./circle_reply.ts";
import type { CircleMuteState } from "./circle_report.ts";
import type { CircleRpcResult, CircleSupabaseClient } from "./circle_store.ts";

/**
 * 按讚與取消讚的 per-user 限流（M2 預審 P3：每日 500 個讚數的是今天按下、還在的讚，
 * 來回切換本身 DB 不設限）。按讚不叫模型，擋的是濫用的寫入；共用 increment_model_usage
 * 的計數表（scope 是自由字串，不必加 migration），日窗跟其他 scope 一樣是 UTC 日。
 */
export const CIRCLE_LIKE_RATE_SCOPE = "practice_circle_like";
export const CIRCLE_LIKE_RATE_LIMITS = { perMinute: 30, perDay: 1000 } as const;
/**
 * 回報、靜音與取消靜音的 per-user 限流（PR-7d）：同按讚，不叫模型，擋的是濫用的寫入（靜音來回
 * 切換 DB 不設限；回報每天 50 則由 M2 擋）。帳號最多靜音 200 個，每天 300 次夠用。
 */
export const CIRCLE_REPORT_RATE_SCOPE = "practice_circle_report";
export const CIRCLE_REPORT_RATE_LIMITS = { perMinute: 30, perDay: 300 } as const;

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

// ── 靜音與回報（D14、D24，PR-7d）─────────────────────────────────────────────

function stringListOf(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? value as string[]
    : null;
}

/** 使用者狀態（`get_practice_circle_user_state` 的一列）。 */
export interface CircleUserState {
  mute: CircleMuteState;
  /**
   * 活動頁看到哪裡（PR-7e；`circleExactTimestamp`，精確到微秒）；沒有列、沒標過或形狀不對是 null。
   */
  activitySeenAt: string | null;
  /** 活動頁的未讀數（不算靜音的帳號，M2 數）；形狀不對是 null。 */
  unreadActivity: number | null;
  /** 今天（台北日）已經送出幾則留言；形狀不對是 null。 */
  repliesToday: number | null;
}

function countOf(value: unknown): number | null {
  return Number.isInteger(value) && (value as number) >= 0
    ? value as number
    : null;
}

/**
 * `get_practice_circle_user_state`：靜音的兩欄，加上活動頁的已讀時刻、未讀數與今天送了幾則
 * （PR-7e）。沒有列時 M2 回預設值的一列。讀不到、或靜音的形狀不對（不是剛好一列、靜音的欄位不是
 * 字串陣列）回 null：呼叫端分得出「沒有靜音」與「讀不到」（讀不到就回錯誤，不回含有被靜音內容的
 * 一頁）。另外三欄形狀不對只把那一欄當成不知道（null），不讓整次讀取失敗：它們只管鈴鐺與額度的
 * 顯示，靜音照 PR-7d 的規則。給了 signal 就接到查詢上，呼叫端的期限到了會真的取消（同
 * `listCircleLikedKeys`）。
 */
export async function getCircleUserState(
  supabase: CircleSupabaseClient,
  userId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<CircleUserState | null> {
  const result = await call(supabase, "get_practice_circle_user_state", {
    p_user_id: userId,
  }, opts.signal);
  if (result.error || !Array.isArray(result.data)) return null;
  const rows = rowsOf(result.data);
  if (rows.length !== 1 || result.data.length !== 1) return null;
  const row = rows[0];
  const authors = stringListOf(row.muted_authors);
  const topics = stringListOf(row.muted_topics);
  if (authors === null || topics === null) return null;
  return {
    mute: { authors: new Set(authors), topics: new Set(topics) },
    activitySeenAt: circleExactTimestamp(row.activity_seen_at),
    unreadActivity: countOf(row.unread_activity),
    repliesToday: countOf(row.replies_today),
  };
}

/** 只要靜音的兩欄（`getCircleUserState` 的 `mute`；讀不到一樣回 null）。 */
export async function getCircleMuteState(
  supabase: CircleSupabaseClient,
  userId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<CircleMuteState | null> {
  return (await getCircleUserState(supabase, userId, opts))?.mute ?? null;
}

export type CircleSetMuteResult =
  | { kind: "ok"; muted: boolean; changed: boolean }
  | { kind: "cap_reached" }
  | { kind: "error"; message: string };

/**
 * `set_practice_circle_mute`：靜音或取消靜音一個帳號（作者 id）或話題（領域代碼），冪等。帳號
 * 最多 200 個，滿了回 cap_reached（取消靜音不受影響）。
 */
export async function setCircleMute(
  supabase: CircleSupabaseClient,
  opts: {
    userId: string;
    kind: CircleMuteKind;
    value: string;
    muted: boolean;
  },
): Promise<CircleSetMuteResult> {
  const result = await call(supabase, "set_practice_circle_mute", {
    p_user_id: opts.userId,
    p_kind: opts.kind,
    p_value: opts.value,
    p_muted: opts.muted,
  });
  if (result.error) return { kind: "error", message: result.error.message };
  const row = rowsOf(result.data)[0];
  if (!row) return { kind: "error", message: "set_practice_circle_mute: no row" };
  if (row.outcome === "cap_reached") return { kind: "cap_reached" };
  if (row.outcome !== null && row.outcome !== undefined) {
    return { kind: "error", message: `unknown outcome ${String(row.outcome)}` };
  }
  if (typeof row.muted !== "boolean" || typeof row.changed !== "boolean") {
    return { kind: "error", message: "set_practice_circle_mute: bad row" };
  }
  return { kind: "ok", muted: row.muted, changed: row.changed };
}

export type CircleReportResult =
  | { kind: "reported" }
  | { kind: "duplicate" }
  | { kind: "target_not_found" }
  | { kind: "cap_reached" }
  | { kind: "error"; message: string };

/**
 * `insert_practice_circle_report`：記一筆回報（帳號、對象的鍵、原因與時間；不存原文）。同一個
 * 對象、同一個原因只記一次（duplicate）；每個台北日最多 50 則（cap_reached）。分支節點（`u:`）
 * 要是自己看得到的 AI 回覆，不是回 target_not_found；貼文、留言與帳號 M2 只驗格式，看不看得到
 * 由 Edge 判斷。
 */
export async function insertCircleReport(
  supabase: CircleSupabaseClient,
  opts: { userId: string; targetKey: string; reason: CircleReportReason },
): Promise<CircleReportResult> {
  const result = await call(supabase, "insert_practice_circle_report", {
    p_user_id: opts.userId,
    p_target_key: opts.targetKey,
    p_reason: opts.reason,
  });
  if (result.error) return { kind: "error", message: result.error.message };
  const row = rowsOf(result.data)[0];
  if (!row) {
    return { kind: "error", message: "insert_practice_circle_report: no row" };
  }
  const noOutcome = row.outcome === null || row.outcome === undefined;
  if (row.reported === true && noOutcome) return { kind: "reported" };
  if (row.reported === false) {
    if (row.outcome === "duplicate") return { kind: "duplicate" };
    if (row.outcome === "target_not_found") return { kind: "target_not_found" };
    if (row.outcome === "cap_reached") return { kind: "cap_reached" };
  }
  return { kind: "error", message: "insert_practice_circle_report: bad row" };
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

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isoOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * 精確到微秒的時刻：UTC、小數點後固定 6 位，例如 `2026-12-10T15:30:54.123456Z`。M2 的 timestamptz
 * 有微秒（AI 回覆晚到時用 `clock_timestamp()`），JS 的 `Date` 只到毫秒（多的位數直接捨去）；活動頁的
 * 已讀與游標要跟 M2 用同一個精度比，所以照原字串留下微秒（PR-7e 預審 P2）。都是這個寫法的字串可以
 * 直接比大小。讀不懂回 null；超過 6 位的小數捨去（Postgres 不會給）。
 */
export function circleExactTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const fraction = /:\d{2}\.(\d+)/.exec(value);
  const digits = fraction?.[1] ?? "";
  const ms = Date.parse(
    fraction
      ? value.replace(fraction[0], fraction[0].slice(0, 4 + Math.min(3, digits.length)))
      : value,
  );
  if (!Number.isFinite(ms)) return null;
  const micros = digits.padEnd(6, "0").slice(3, 6);
  return `${new Date(ms).toISOString().slice(0, -1)}${micros}Z`;
}

/** 一列分支；形狀不對回 null（整次讀取就當成讀不到，不當成「沒有這一列」）。 */
function branchRowOf(row: unknown): CircleBranchRow | null {
  if (row === null || typeof row !== "object") return null;
  const r = row as Row;
  const id = typeof r.id === "string" ? r.id.toLowerCase() : null;
  const createdAt = isoOf(r.created_at);
  if (
    id === null || !UUID_RE.test(id) || typeof r.post_key !== "string" ||
    typeof r.parent_ref !== "string" || createdAt === null ||
    !(CIRCLE_REPLY_AUTHOR_KINDS as readonly unknown[]).includes(r.author_kind)
  ) {
    return null;
  }
  if (r.author_id !== null && typeof r.author_id !== "string") return null;
  if (r.body !== null && typeof r.body !== "string") return null;
  if (
    r.action !== null &&
    !(CIRCLE_AI_REPLY_ACTIONS as readonly unknown[]).includes(r.action)
  ) {
    return null;
  }
  if (r.depth !== null && !Number.isInteger(r.depth)) return null;
  const visibleAt = r.visible_at === null ? null : isoOf(r.visible_at);
  if (r.visible_at !== null && visibleAt === null) return null;
  return {
    id,
    postKey: r.post_key,
    parentRef: r.parent_ref,
    authorKind: r.author_kind as CircleBranchRow["authorKind"],
    authorId: r.author_id as string | null,
    body: r.body as string | null,
    action: r.action as CircleBranchRow["action"],
    depth: r.depth as number | null,
    createdAt,
    visibleAt,
  };
}

/**
 * `list_practice_circle_branch`：這位使用者在這幾串的分支（自己的回覆全部；AI 只回 ready、
 * 到了顯示時刻的回覆與按讚）。鍵去重後每 100 個一批；任何一批讀不到、或有一列形狀不對就回
 * null（串詳情與送出回覆都要它，讀不到就回錯誤讓 App 重試，不回少了自己回覆的串）。給了
 * `signal` 就在取消時停下來（動態與個人頁的分支筆數有期限，PR-7e）。
 */
export async function listCircleBranch(
  supabase: CircleSupabaseClient,
  userId: string,
  postKeys: readonly string[],
  opts: { signal?: AbortSignal } = {},
): Promise<CircleBranchRow[] | null> {
  const unique = [...new Set(postKeys)];
  const rows: CircleBranchRow[] = [];
  for (let i = 0; i < unique.length; i += CIRCLE_BRANCH_LIST_MAX_KEYS) {
    if (opts.signal?.aborted) return null;
    const result = await call(supabase, "list_practice_circle_branch", {
      p_user_id: userId,
      p_post_keys: unique.slice(i, i + CIRCLE_BRANCH_LIST_MAX_KEYS),
    }, opts.signal);
    if (result.error || !Array.isArray(result.data)) return null;
    for (const raw of result.data as unknown[]) {
      const row = branchRowOf(raw);
      if (!row) return null;
      rows.push(row);
    }
  }
  return rows;
}

// ── 活動頁與互動話題（PR-7e）────────────────────────────────────────────────

/** 活動頁的一列：AI 回你、AI 按你讚（M2 只回 ready、到了顯示時刻、不是靜音帳號的）。 */
export interface CircleActivityRow {
  id: string;
  postKey: string;
  /** AI 回應的是你的哪一則：`u:{uuid}`。 */
  parentRef: string;
  authorKind: CircleAiAuthorKind;
  authorId: string;
  action: "reply" | "like";
  /** reply 的內文；like 是 null。 */
  body: string | null;
  /** 出現的時刻，精確到微秒（`circleExactTimestamp`）：標已讀與游標都要跟 M2 一樣精確。 */
  visibleAt: string;
}

/** 活動頁的游標：`(visible_at, id)`，新到舊；`visibleAt` 精確到微秒（同上）。 */
export interface CircleActivityCursor {
  visibleAt: string;
  id: string;
}

function activityRowOf(row: unknown): CircleActivityRow | null {
  if (row === null || typeof row !== "object") return null;
  const r = row as Row;
  const id = typeof r.id === "string" ? r.id.toLowerCase() : null;
  const parentRef = typeof r.parent_ref === "string"
    ? r.parent_ref.toLowerCase()
    : null;
  const visibleAt = circleExactTimestamp(r.visible_at);
  if (
    id === null || !UUID_RE.test(id) || typeof r.post_key !== "string" ||
    parentRef === null || !NODE_REF_RE.test(parentRef) ||
    !(AI_AUTHOR_KINDS as readonly unknown[]).includes(r.author_kind) ||
    typeof r.author_id !== "string" || r.author_id === "" ||
    visibleAt === null
  ) {
    return null;
  }
  if (r.action === "reply") {
    if (typeof r.body !== "string" || r.body === "") return null;
  } else if (r.action !== "like") {
    return null;
  }
  return {
    id,
    postKey: r.post_key,
    parentRef,
    authorKind: r.author_kind as CircleAiAuthorKind,
    authorId: r.author_id,
    action: r.action,
    body: r.action === "reply" ? r.body as string : null,
    visibleAt,
  };
}

/**
 * `list_practice_circle_activity`：活動頁的一頁，新到舊（`(visible_at, id)` 游標）。`limit` 是
 * 1–50（M2）。讀不到、回應不是陣列、或有一列形狀不對就回 null（App 顯示重試，不回少了列的一頁）。
 */
export async function listCircleActivity(
  supabase: CircleSupabaseClient,
  userId: string,
  opts: { before: CircleActivityCursor | null; limit: number },
): Promise<CircleActivityRow[] | null> {
  const result = await call(supabase, "list_practice_circle_activity", {
    p_user_id: userId,
    p_before_visible_at: opts.before?.visibleAt ?? null,
    p_before_id: opts.before?.id ?? null,
    p_limit: opts.limit,
  });
  if (result.error || !Array.isArray(result.data)) return null;
  const rows: CircleActivityRow[] = [];
  for (const raw of result.data as unknown[]) {
    const row = activityRowOf(raw);
    if (!row) return null;
    rows.push(row);
  }
  return rows;
}

/**
 * `mark_practice_circle_seen`：活動頁看到 `seenAt`。M2 只往後推、最多記到現在；說明卡看過沒有
 * 存在手機，這裡一律不標（`p_intro_seen` false）。寫進去回 true，讀寫失敗或形狀不對回 false。
 */
export async function markCircleActivitySeen(
  supabase: CircleSupabaseClient,
  userId: string,
  seenAt: string,
): Promise<boolean> {
  const result = await call(supabase, "mark_practice_circle_seen", {
    p_user_id: userId,
    p_activity_seen_at: seenAt,
    p_intro_seen: false,
  });
  if (result.error) return false;
  return rowsOf(result.data)[0]?.updated === true;
}

/** 互動清單的一列：你按讚或留言過的那則貼文（留言與分支節點的讚，M2 換成它所在的貼文）。 */
export interface CircleInteraction {
  kind: "reply" | "like";
  postKey: string;
  occurredAt: string;
}

/**
 * `list_practice_circle_interactions`：`since` 之後你按讚與留言過的貼文，新的在前、最多 500 筆
 * （M2；`since` 最早到 15 天前）。給 8.1 的互動話題加權。讀不到、回應不是陣列、或有一列形狀
 * 不對就回 null（這次不加權）。給了 `signal` 就接到查詢上。
 */
export async function listCircleInteractions(
  supabase: CircleSupabaseClient,
  userId: string,
  since: string,
  opts: { signal?: AbortSignal } = {},
): Promise<CircleInteraction[] | null> {
  const result = await call(supabase, "list_practice_circle_interactions", {
    p_user_id: userId,
    p_since: since,
  }, opts.signal);
  if (result.error || !Array.isArray(result.data)) return null;
  const rows: CircleInteraction[] = [];
  for (const raw of result.data as unknown[]) {
    if (raw === null || typeof raw !== "object") return null;
    const r = raw as Row;
    const occurredAt = isoOf(r.occurred_at);
    if (
      (r.kind !== "reply" && r.kind !== "like") ||
      typeof r.post_key !== "string" || occurredAt === null
    ) {
      return null;
    }
    rows.push({ kind: r.kind, postKey: r.post_key, occurredAt });
  }
  return rows;
}

// ── 送出回覆 ───────────────────────────────────────────────────────────────

export type CircleInsertReplyResult =
  /**
   * 寫進去了。`aiCapped`：這一串今天 AI 已經回滿 6 次，沒建 AI 列。`aiReplyId`：這次建的 AI 列
   * （閘說 reply 是等生成的列、說 like 是 AI 的按讚；沒建是 null）。只給 Edge 排背景生成用，
   * 不往 App 交（PR-7c）。
   */
  | {
    kind: "posted";
    aiCapped: boolean;
    repliesToday: number;
    aiReplyId: string | null;
  }
  /** 同一個 id 重送：原本那筆已經在，不再寫、不再扣額度。 */
  | { kind: "duplicate"; repliesToday: number }
  | { kind: "quota_exceeded"; repliesToday: number }
  | { kind: "post_not_found" }
  | { kind: "parent_not_found" }
  | { kind: "error"; message: string };

/**
 * `insert_practice_circle_user_reply`：寫使用者的回覆，同一筆交易依決策閘的結果建 AI 的列
 * （reply 建 pending、like 建 ready 的按讚、ignore 不建）。額度與同一串每天 6 次由 DB 在同一把
 * 鎖底下數（5.3）。AI 列的 id 不往外交：App 不該知道對方會不會回。
 */
export async function insertCircleUserReply(
  supabase: CircleSupabaseClient,
  opts: {
    userId: string;
    replyId: string;
    postKey: string;
    parentRef: string;
    body: string;
    dailyQuota: number;
    boundary: boolean;
    publicHostile: boolean;
    ai: {
      action: "reply" | "like";
      authorKind: "her" | "passerby" | "city";
      authorId: string;
      visibleAt: string;
      depth: number;
    } | null;
  },
): Promise<CircleInsertReplyResult> {
  const result = await call(supabase, "insert_practice_circle_user_reply", {
    p_user_id: opts.userId,
    p_reply_id: opts.replyId,
    p_post_key: opts.postKey,
    p_parent_ref: opts.parentRef,
    p_body: opts.body,
    p_daily_quota: opts.dailyQuota,
    p_boundary: opts.boundary,
    p_public_hostile: opts.publicHostile,
    p_ai_action: opts.ai?.action ?? "ignore",
    p_ai_author_kind: opts.ai?.authorKind ?? null,
    p_ai_author_id: opts.ai?.authorId ?? null,
    p_ai_visible_at: opts.ai?.visibleAt ?? null,
    p_ai_depth: opts.ai?.depth ?? null,
  });
  if (result.error) return { kind: "error", message: result.error.message };
  const row = rowsOf(result.data)[0];
  if (!row) {
    return { kind: "error", message: "insert_practice_circle_user_reply: no row" };
  }
  if (row.outcome === "post_not_found") return { kind: "post_not_found" };
  if (row.outcome === "parent_not_found") return { kind: "parent_not_found" };
  const repliesToday = row.replies_today;
  if (
    typeof row.inserted !== "boolean" || !Number.isInteger(repliesToday) ||
    (repliesToday as number) < 0
  ) {
    return { kind: "error", message: "insert_practice_circle_user_reply: bad row" };
  }
  const today = repliesToday as number;
  if (row.inserted) {
    // AI 列的 id 形狀不對就當成沒有：留言已經寫進去了，不能回錯讓 App 以為沒送出；那一則
    // 要是在等生成，下次打開這一串時懶補（PR-7c）。
    const aiReplyId = typeof row.ai_reply_id === "string" &&
        UUID_RE.test(row.ai_reply_id.toLowerCase())
      ? row.ai_reply_id.toLowerCase()
      : null;
    if (row.outcome === null || row.outcome === undefined) {
      return { kind: "posted", aiCapped: false, repliesToday: today, aiReplyId };
    }
    if (row.outcome === "ai_capped") {
      return { kind: "posted", aiCapped: true, repliesToday: today, aiReplyId };
    }
  } else {
    if (row.outcome === "duplicate") {
      return { kind: "duplicate", repliesToday: today };
    }
    if (row.outcome === "quota_exceeded") {
      return { kind: "quota_exceeded", repliesToday: today };
    }
  }
  return {
    kind: "error",
    message: `unknown outcome ${String(row.outcome)} (inserted ${String(row.inserted)})`,
  };
}

// ── AI 回覆的生成（PR-7c）──────────────────────────────────────────────────

const AI_AUTHOR_KINDS = ["her", "passerby", "city"] as const;
/** 分支裡回使用者的 AI 作者（CIRCLE_REPLY_AUTHOR_KINDS 去掉 user）。 */
export type CircleAiAuthorKind = (typeof AI_AUTHOR_KINDS)[number];
const NODE_REF_RE =
  /^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CircleReserveAiReplyResult =
  /** 認領到了：一併回生成要用的欄位（M2 在同一筆交易計了 per-user 用量）。 */
  | {
    kind: "claimed";
    attemptCount: number;
    postKey: string;
    /** 回的是使用者的哪一則：`u:{uuid}`。 */
    parentRef: string;
    authorKind: CircleAiAuthorKind;
    authorId: string;
    depth: number;
  }
  /**
   * 沒認領到：`not_found`、`leased`（別的請求正在生成）、`exhausted`（次數用完，包括這次才轉的），
   * 或已經不是 pending（`ready`、`skipped`）。
   */
  | { kind: "unclaimed"; outcome: string }
  /** per-user 的模型呼叫限流（每分鐘 6、每天 60）：整筆 rollback，那一列照樣 pending。 */
  | { kind: "rate_limited"; reason: ModelRateLimitReason }
  | { kind: "error"; message: string };

/**
 * `reserve_practice_circle_ai_reply`：認領一則等生成的 AI 回覆。每次認領都要用新的 token（M2 拿
 * 舊 token 接手會 RAISE）。測試帳號不計 per-user 用量（`countUserUsage` false，伺服器依登入的
 * 帳號判斷）。
 */
export async function reserveCircleAiReply(
  supabase: CircleSupabaseClient,
  opts: {
    userId: string;
    aiReplyId: string;
    token: string;
    countUserUsage: boolean;
  },
): Promise<CircleReserveAiReplyResult> {
  const result = await call(supabase, "reserve_practice_circle_ai_reply", {
    p_user_id: opts.userId,
    p_ai_reply_id: opts.aiReplyId,
    p_generation_token: opts.token,
    p_minute_limit: CIRCLE_REPLY_RATE_LIMITS.perMinute,
    p_daily_limit: CIRCLE_REPLY_RATE_LIMITS.perDay,
    p_count_user_usage: opts.countUserUsage,
    p_lease_seconds: CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  });
  if (result.error) {
    const reason = classifyModelRateLimitError(result.error.message);
    return reason
      ? { kind: "rate_limited", reason }
      : { kind: "error", message: result.error.message };
  }
  const row = rowsOf(result.data)[0];
  if (!row || typeof row.claimed !== "boolean") {
    return { kind: "error", message: "reserve_practice_circle_ai_reply: bad row" };
  }
  if (!row.claimed) {
    return typeof row.outcome === "string" && row.outcome !== ""
      ? { kind: "unclaimed", outcome: row.outcome }
      : {
        kind: "error",
        message: "reserve_practice_circle_ai_reply: unclaimed without outcome",
      };
  }
  const attempt = row.attempt_count;
  const depth = row.depth;
  const parentRef = typeof row.parent_ref === "string"
    ? row.parent_ref.toLowerCase()
    : null;
  if (
    !Number.isInteger(attempt) || (attempt as number) < 1 ||
    (attempt as number) > CIRCLE_AI_REPLY_MAX_ATTEMPTS ||
    typeof row.post_key !== "string" || parentRef === null ||
    !NODE_REF_RE.test(parentRef) ||
    !(AI_AUTHOR_KINDS as readonly unknown[]).includes(row.author_kind) ||
    typeof row.author_id !== "string" || row.author_id === "" ||
    !Number.isInteger(depth) || (depth as number) < 0 ||
    (depth as number) > CIRCLE_AI_REPLY_MAX_DEPTH
  ) {
    return { kind: "error", message: "reserve_practice_circle_ai_reply: bad claimed row" };
  }
  return {
    kind: "claimed",
    attemptCount: attempt as number,
    postKey: row.post_key,
    parentRef,
    authorKind: row.author_kind as CircleAiAuthorKind,
    authorId: row.author_id,
    depth: depth as number,
  };
}

export type CircleAiReplyWriteResult =
  | { kind: "done" }
  /** token 對不上或那一列已經不是 pending（例如租約過期、被別的請求接手）：什麼都沒寫。 */
  | { kind: "rejected" }
  | { kind: "error"; message: string };

function writeResultOf(
  result: CircleRpcResult,
  fn: string,
  column: "committed" | "released",
): CircleAiReplyWriteResult {
  if (result.error) return { kind: "error", message: result.error.message };
  const row = rowsOf(result.data)[0];
  if (!row || typeof row[column] !== "boolean") {
    return { kind: "error", message: `${fn}: bad row` };
  }
  return row[column] ? { kind: "done" } : { kind: "rejected" };
}

/**
 * `commit_practice_circle_ai_reply`：寫入模型的決定。reply 帶內文（1–80 字，產品守門 2–60 字），
 * like 與 ignore 不帶內文。`boundary`：模型判定使用者那一則越界（記在使用者的列，足跡用）。
 */
export async function commitCircleAiReply(
  supabase: CircleSupabaseClient,
  opts: {
    userId: string;
    aiReplyId: string;
    token: string;
    action: CircleAiReplyAction;
    body: string | null;
    boundary: boolean;
    model: string;
  },
): Promise<CircleAiReplyWriteResult> {
  const fn = "commit_practice_circle_ai_reply";
  const result = await call(supabase, fn, {
    p_user_id: opts.userId,
    p_ai_reply_id: opts.aiReplyId,
    p_generation_token: opts.token,
    p_action: opts.action,
    p_body: opts.action === "reply" ? opts.body : null,
    p_boundary: opts.boundary,
    p_model: opts.model,
  });
  return writeResultOf(result, fn, "committed");
}

/**
 * `release_practice_circle_ai_reply`：生成或驗證失敗時交還。不寫內文、不退次數與用量；第二次
 * 失敗 M2 就轉成 exhausted，那一則永遠不回（不寫罐頭）。
 */
export async function releaseCircleAiReply(
  supabase: CircleSupabaseClient,
  opts: { userId: string; aiReplyId: string; token: string },
): Promise<CircleAiReplyWriteResult> {
  const fn = "release_practice_circle_ai_reply";
  const result = await call(supabase, fn, {
    p_user_id: opts.userId,
    p_ai_reply_id: opts.aiReplyId,
    p_generation_token: opts.token,
  });
  return writeResultOf(result, fn, "released");
}

/** 懶補的候選：這幾串裡還在等生成的 AI 回覆。 */
export interface CirclePendingAiReply {
  id: string;
  postKey: string;
  attemptCount: number;
  /** 現在能不能認領（次數還沒用完，而且沒有人拿著租約）。 */
  claimable: boolean;
  /** 預定的顯示時刻。 */
  visibleAt: string;
}

/**
 * `list_practice_circle_pending_ai_replies`：唯讀，最早該出現的排前面。鍵去重後每 100 個一批；
 * 任何一批讀不到、或有一列形狀不對就回 null（懶補這次就不做）。
 */
export async function listCirclePendingAiReplies(
  supabase: CircleSupabaseClient,
  userId: string,
  postKeys: readonly string[],
): Promise<CirclePendingAiReply[] | null> {
  const unique = [...new Set(postKeys)];
  const rows: CirclePendingAiReply[] = [];
  for (let i = 0; i < unique.length; i += CIRCLE_BRANCH_LIST_MAX_KEYS) {
    const result = await call(
      supabase,
      "list_practice_circle_pending_ai_replies",
      {
        p_user_id: userId,
        p_post_keys: unique.slice(i, i + CIRCLE_BRANCH_LIST_MAX_KEYS),
        p_lease_seconds: CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
      },
    );
    if (result.error || !Array.isArray(result.data)) return null;
    for (const raw of result.data as unknown[]) {
      if (raw === null || typeof raw !== "object") return null;
      const r = raw as Row;
      const id = typeof r.id === "string" ? r.id.toLowerCase() : null;
      const visibleAt = isoOf(r.visible_at);
      if (
        id === null || !UUID_RE.test(id) || typeof r.post_key !== "string" ||
        !Number.isInteger(r.attempt_count) || (r.attempt_count as number) < 0 ||
        typeof r.claimable !== "boolean" || visibleAt === null
      ) {
        return null;
      }
      rows.push({
        id,
        postKey: r.post_key,
        attemptCount: r.attempt_count as number,
        claimable: r.claimable,
        visibleAt,
      });
    }
  }
  return rows;
}

// ── 限流 ───────────────────────────────────────────────────────────────────

export type CircleActionRateResult =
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
export function countCircleLikeToggle(
  supabase: CircleSupabaseClient,
  userId: string,
): Promise<CircleActionRateResult> {
  return countCircleAction(
    supabase,
    userId,
    CIRCLE_LIKE_RATE_SCOPE,
    CIRCLE_LIKE_RATE_LIMITS,
  );
}

/** 每次回報、靜音或取消靜音計一次（不分成功失敗）；同按讚，計數表壞掉就放行（PR-7d）。 */
export function countCircleReportAction(
  supabase: CircleSupabaseClient,
  userId: string,
): Promise<CircleActionRateResult> {
  return countCircleAction(
    supabase,
    userId,
    CIRCLE_REPORT_RATE_SCOPE,
    CIRCLE_REPORT_RATE_LIMITS,
  );
}

async function countCircleAction(
  supabase: CircleSupabaseClient,
  userId: string,
  scope: string,
  limits: { perMinute: number; perDay: number },
): Promise<CircleActionRateResult> {
  const result = await call(supabase, "increment_model_usage", {
    p_user_id: userId,
    p_scope: scope,
    p_minute_limit: limits.perMinute,
    p_daily_limit: limits.perDay,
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
