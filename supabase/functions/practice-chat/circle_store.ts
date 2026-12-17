// 生活圈 M1 RPC 的型別包裝（PR-4b）。
//
// 只做「參數照 migration 的名字排好、回傳整理成型別」，不做決策。錯誤一律回傳
// `{ kind: "error" }` 或 null，不丟例外：生成流程逐則接住，一則壞掉不拖垮整頁
// （#132 主審給 PR-4 的提醒 2）。RPC 的名字、參數名與回傳欄位由
// `circle_store_test.ts` 對 M1 migration 原文比對。
import {
  CIRCLE_DAILY_LEDGER_CAPS,
  CIRCLE_LIST_POSTS_MAX_LIMIT,
  CIRCLE_LIST_THREADS_MAX_KEYS,
  CIRCLE_MAX_ATTEMPTS,
  CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS,
  type CircleStoredComment,
} from "./circle_db_contract.ts";
import {
  type CirclePlannedPost,
  circlePostKey,
  type CircleRecentPost,
} from "./circle_schedule.ts";

export interface CircleRpcResult {
  data: unknown;
  error: { message: string } | null;
}

export interface CircleSupabaseClient {
  rpc(
    fn: string,
    params: Record<string, unknown>,
  ): PromiseLike<CircleRpcResult>;
}

type Row = Record<string, unknown>;

/** PostgREST 的 RETURNS TABLE 回陣列；保險起見也接受單一物件。 */
function rowsOf(data: unknown): Row[] {
  if (Array.isArray(data)) {
    return data.filter((row): row is Row =>
      row !== null && typeof row === "object"
    );
  }
  return data !== null && typeof data === "object" ? [data as Row] : [];
}

function firstRow(data: unknown): Row | null {
  return rowsOf(data)[0] ?? null;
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
    // 給了 signal 就接上：呼叫端的期限到了會真的取消這個請求（#228 主審第 1 輪 P1）。
    return await (signal && typeof query.abortSignal === "function"
      ? query.abortSignal(signal)
      : query);
  } catch (e) {
    return {
      data: null,
      error: { message: e instanceof Error ? e.message : String(e) },
    };
  }
}

/** 台北日的字串（DB 的 DATE 欄回 `YYYY-MM-DD`）。 */
function isoDateOf(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? value.slice(0, 10)
    : null;
}

// ── 認領的共用結果 ─────────────────────────────────────────────────────────

export type CircleReserveResult =
  | { kind: "claimed"; token: string; attemptCount: number }
  | { kind: "unclaimed"; capReached: boolean }
  | { kind: "error"; message: string };

function reserveResultOf(
  result: CircleRpcResult,
  sentToken: string,
): CircleReserveResult {
  if (result.error) return { kind: "error", message: result.error.message };
  const row = firstRow(result.data);
  if (!row) return { kind: "error", message: "empty_reserve_result" };
  if (row.claimed !== true) {
    return { kind: "unclaimed", capReached: row.cap_reached === true };
  }
  return {
    kind: "claimed",
    token: typeof row.token === "string" ? row.token : sentToken,
    attemptCount: typeof row.attempt_count === "number" ? row.attempt_count : 1,
  };
}

// ── 貼文 ───────────────────────────────────────────────────────────────────

export interface CircleSlotState {
  status: string;
  claimable: boolean;
}

/** 一段台北日（含頭尾）裡既有貼文列的狀態，鍵是 `circlePostKey`。讀不到回 null。 */
export async function listCirclePostStates(
  supabase: CircleSupabaseClient,
  since: string,
  until: string,
): Promise<Map<string, CircleSlotState> | null> {
  const result = await call(supabase, "list_practice_circle_post_states", {
    p_since: since,
    p_until: until,
    p_max_attempts: CIRCLE_MAX_ATTEMPTS,
    p_lease_seconds: CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS,
  });
  if (result.error) return null;
  const states = new Map<string, CircleSlotState>();
  for (const row of rowsOf(result.data)) {
    const postDate = isoDateOf(row.post_date);
    if (
      typeof row.author_id !== "string" || postDate === null ||
      typeof row.slot !== "number" || typeof row.status !== "string"
    ) {
      continue;
    }
    states.set(
      circlePostKey({ authorId: row.author_id, postDate, slot: row.slot }),
      { status: row.status, claimable: row.claimable === true },
    );
  }
  return states;
}

/**
 * 某段期間已發（ready）的貼文，給選題冷卻用（`circleDailyPlan` 的 `recentPosts`）。
 * `list_practice_circle_posts` 一頁最多 100 則，用 keyset 游標翻頁；翻超過
 * `maxPages` 或任何一頁讀不到就回 null，呼叫端不拿殘缺的資料算計畫。
 */
export async function listRecentCirclePosts(
  supabase: CircleSupabaseClient,
  opts: { since: string; until: Date; maxPages?: number },
): Promise<CircleRecentPost[] | null> {
  const maxPages = opts.maxPages ?? 6;
  const posts: CircleRecentPost[] = [];
  let beforePostedAt: string | null = null;
  let beforePostKey: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const result = await call(supabase, "list_practice_circle_posts", {
      p_since: opts.since,
      p_until: opts.until.toISOString(),
      p_topic: null,
      p_author_id: null,
      p_before_posted_at: beforePostedAt,
      p_before_post_key: beforePostKey,
      p_limit: CIRCLE_LIST_POSTS_MAX_LIMIT,
    });
    if (result.error) return null;
    const rows = rowsOf(result.data);
    for (const row of rows) {
      const postDate = isoDateOf(row.post_date);
      if (
        typeof row.author_id === "string" &&
        typeof row.post_type_id === "string" && postDate !== null
      ) {
        posts.push({
          authorId: row.author_id,
          postTypeId: row.post_type_id,
          postDate,
        });
      }
    }
    if (rows.length < CIRCLE_LIST_POSTS_MAX_LIMIT) return posts;
    const last = rows[rows.length - 1];
    if (
      typeof last.posted_at !== "string" || typeof last.post_key !== "string"
    ) {
      return null;
    }
    beforePostedAt = last.posted_at;
    beforePostKey = last.post_key;
  }
  return null;
}

function postKeyParams(post: CirclePlannedPost): Record<string, unknown> {
  return {
    p_author_id: post.authorId,
    p_post_date: post.postDate,
    p_slot: post.slot,
  };
}

export async function reserveCirclePost(
  supabase: CircleSupabaseClient,
  post: CirclePlannedPost,
  postedAt: Date,
  token: string,
): Promise<CircleReserveResult> {
  const result = await call(supabase, "reserve_practice_circle_post", {
    ...postKeyParams(post),
    p_posted_at: postedAt.toISOString(),
    p_day_part: post.dayPart,
    p_topic_tag: post.topicTag,
    p_post_type_id: post.postTypeId,
    p_format: post.format,
    p_tone: post.tone,
    p_risk_tier: post.riskTier,
    p_story_id: post.storyId,
    p_event_id: post.eventId,
    p_generation_token: token,
    p_daily_cap: CIRCLE_DAILY_LEDGER_CAPS.post,
    p_max_attempts: CIRCLE_MAX_ATTEMPTS,
    p_lease_seconds: CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS,
  });
  return reserveResultOf(result, token);
}

/** 持 token 寫成 ready。路人貼文在 S3 之前一律只發文字，所以不收圖（修訂十四）。 */
export async function commitCirclePost(
  supabase: CircleSupabaseClient,
  post: CirclePlannedPost,
  opts: {
    token: string;
    body: string;
    reviewStatus: "passed" | null;
    model: string;
  },
): Promise<{ committed: boolean; error: string | null }> {
  const result = await call(supabase, "commit_practice_circle_post", {
    ...postKeyParams(post),
    p_generation_token: opts.token,
    p_body: opts.body,
    p_image_id: null,
    p_review_status: opts.reviewStatus,
    p_model: opts.model,
  });
  if (result.error) return { committed: false, error: result.error.message };
  return {
    committed: firstRow(result.data)?.committed === true,
    error: null,
  };
}

export async function releaseCirclePost(
  supabase: CircleSupabaseClient,
  post: CirclePlannedPost,
  token: string,
): Promise<string | null> {
  const result = await call(supabase, "release_practice_circle_post", {
    ...postKeyParams(post),
    p_generation_token: token,
    p_max_attempts: CIRCLE_MAX_ATTEMPTS,
  });
  return result.error?.message ?? null;
}

export type CircleViralPublishResult =
  | { kind: "published" }
  | { kind: "skipped"; reason: string }
  | { kind: "error"; message: string };

/** 爆文原文原圖直接 ready（不呼叫模型、不扣帳本）。 */
export async function publishCircleViralPost(
  supabase: CircleSupabaseClient,
  post: CirclePlannedPost,
  opts: { postedAt: Date; body: string; imageId: string },
): Promise<CircleViralPublishResult> {
  const result = await call(supabase, "publish_practice_circle_viral_post", {
    ...postKeyParams(post),
    p_posted_at: opts.postedAt.toISOString(),
    p_day_part: post.dayPart,
    p_topic_tag: post.topicTag,
    p_post_type_id: post.postTypeId,
    p_risk_tier: post.riskTier,
    p_body: opts.body,
    p_image_id: opts.imageId,
  });
  if (result.error) return { kind: "error", message: result.error.message };
  const row = firstRow(result.data);
  if (row?.published === true) return { kind: "published" };
  return {
    kind: "skipped",
    reason: typeof row?.reason === "string" ? row.reason : "unknown",
  };
}

/** 每次審稿前扣審稿帳本；沒扣到（當天用完）回 claimed=false。 */
export async function claimCircleReview(
  supabase: CircleSupabaseClient,
): Promise<
  { kind: "claimed" | "cap_reached" } | { kind: "error"; message: string }
> {
  const result = await call(supabase, "claim_practice_circle_review", {
    p_daily_cap: CIRCLE_DAILY_LEDGER_CAPS.review,
  });
  if (result.error) return { kind: "error", message: result.error.message };
  return firstRow(result.data)?.claimed === true
    ? { kind: "claimed" }
    : { kind: "cap_reached" };
}

// ── 留言串 ─────────────────────────────────────────────────────────────────

/** `${postKey}#${wave}` */
export function circleThreadWaveKey(postKey: string, wave: number): string {
  return `${postKey}#${wave}`;
}

export async function listCircleThreadStates(
  supabase: CircleSupabaseClient,
  postKeys: readonly string[],
): Promise<Map<string, CircleSlotState> | null> {
  if (postKeys.length === 0) return new Map();
  if (postKeys.length > CIRCLE_LIST_THREADS_MAX_KEYS) return null;
  const result = await call(supabase, "list_practice_circle_thread_states", {
    p_post_keys: [...postKeys],
    p_max_attempts: CIRCLE_MAX_ATTEMPTS,
    p_lease_seconds: CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS,
  });
  if (result.error) return null;
  const states = new Map<string, CircleSlotState>();
  for (const row of rowsOf(result.data)) {
    if (
      typeof row.post_key !== "string" || typeof row.wave !== "number" ||
      typeof row.status !== "string"
    ) {
      continue;
    }
    states.set(circleThreadWaveKey(row.post_key, row.wave), {
      status: row.status,
      claimable: row.claimable === true,
    });
  }
  return states;
}

export interface CircleThreadWave {
  wave: number;
  heat: number;
  comments: CircleStoredComment[];
}

/**
 * 已經 ready 的各波留言，依貼文分組、波次由小到大。讀不到回 null。給了 `signal` 就接到查詢上，取消時
 * 停下來（平行讀取重讀這一頁有期限，#228 主審第 1 輪 P1）。
 */
export async function listCircleThreads(
  supabase: CircleSupabaseClient,
  postKeys: readonly string[],
  opts: { signal?: AbortSignal } = {},
): Promise<Map<string, CircleThreadWave[]> | null> {
  if (postKeys.length === 0) return new Map();
  if (postKeys.length > CIRCLE_LIST_THREADS_MAX_KEYS) return null;
  const result = await call(supabase, "list_practice_circle_threads", {
    p_post_keys: [...postKeys],
  }, opts.signal);
  if (result.error) return null;
  const threads = new Map<string, CircleThreadWave[]>();
  for (const row of rowsOf(result.data)) {
    if (
      typeof row.post_key !== "string" || typeof row.wave !== "number" ||
      typeof row.heat !== "number" || !Array.isArray(row.comments)
    ) {
      continue;
    }
    const waves = threads.get(row.post_key) ?? [];
    waves.push({
      wave: row.wave,
      heat: row.heat,
      comments: row.comments as CircleStoredComment[],
    });
    threads.set(row.post_key, waves);
  }
  for (const waves of threads.values()) waves.sort((a, b) => a.wave - b.wave);
  return threads;
}

export async function reserveCircleThread(
  supabase: CircleSupabaseClient,
  opts: { postKey: string; wave: number; heat: number; token: string },
): Promise<CircleReserveResult> {
  const result = await call(supabase, "reserve_practice_circle_thread", {
    p_post_key: opts.postKey,
    p_wave: opts.wave,
    p_heat: opts.heat,
    p_generation_token: opts.token,
    p_daily_cap: CIRCLE_DAILY_LEDGER_CAPS.thread,
    p_max_attempts: CIRCLE_MAX_ATTEMPTS,
    p_lease_seconds: CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS,
  });
  return reserveResultOf(result, opts.token);
}

export async function commitCircleThread(
  supabase: CircleSupabaseClient,
  opts: {
    postKey: string;
    wave: number;
    token: string;
    comments: readonly CircleStoredComment[];
    reviewStatus: "passed" | null;
    model: string;
  },
): Promise<{ committed: boolean; error: string | null }> {
  const result = await call(supabase, "commit_practice_circle_thread", {
    p_post_key: opts.postKey,
    p_wave: opts.wave,
    p_generation_token: opts.token,
    p_comments: opts.comments,
    p_review_status: opts.reviewStatus,
    p_model: opts.model,
  });
  if (result.error) return { committed: false, error: result.error.message };
  return {
    committed: firstRow(result.data)?.committed === true,
    error: null,
  };
}

export async function releaseCircleThread(
  supabase: CircleSupabaseClient,
  opts: { postKey: string; wave: number; token: string },
): Promise<string | null> {
  const result = await call(supabase, "release_practice_circle_thread", {
    p_post_key: opts.postKey,
    p_wave: opts.wave,
    p_generation_token: opts.token,
    p_max_attempts: CIRCLE_MAX_ATTEMPTS,
  });
  return result.error?.message ?? null;
}
