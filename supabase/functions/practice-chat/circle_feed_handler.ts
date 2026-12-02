// 生活圈的 mode（PR-4c、PR-7，規格 7.1、8.1–8.5）：讀取的 `practice_circle_feed`、
// `practice_circle_thread`、`practice_circle_profile`，與按讚的 `practice_circle_like`。
//
// - 唯讀＋有界補生成：她的貼文沿用 `practice_moments` 的流程（補位與配圖不變）；生活圈
//   貼文與留言串由 `circle_generate.ts` 補（全域生成的旗標關時完全不補）。
// - 只顯示已抽到的她（D10）：她的貼文只取抽到的；未抽到的她的貼文與個人頁一律 404。
// - 有條件領域沒開的貼文不顯示（爆文除外，D40）；停用的爆文從 feed 隱藏（4A.9）。
// - 缺內容時照樣回已有的，不塞罐頭、不報錯（8.2）。
// - 按讚（PR-7）：`MOMENT_CIRCLE_LIKES_ENABLED` 是 "true" 才讀 `likedByMe`、收按讚、帶
//   `canLike`；關著時回應跟 PR-4c 一樣、完全不碰 M2。按讚只收 7 天內、他看得到的對象（M3 的
//   要求），取消讚不看對象。
// - 分支、靜音、互動話題加權等 PR-7 之後；`myBranchCount` 一律預設值。
// - 不把任何使用者資料送進模型：生成的輸入只有計畫、名冊與全站共用的貼文內容。
import { addDaysToIsoDate } from "./circle_calendar.ts";
import {
  CIRCLE_CONDITIONAL_RULES,
  type CircleDomainCode,
  circleDomainLabel,
  type CircleFormatCode,
  isCircleDomainCode,
} from "./circle_content_types.ts";
import { taipeiDay } from "./circle_cost.ts";
import { circleFollowerCount } from "./circle_counts.ts";
import { CIRCLE_LIST_THREADS_MAX_KEYS } from "./circle_db_contract.ts";
import {
  CIRCLE_FEED_CANDIDATES,
  CIRCLE_FEED_PAGE_SIZE,
  CIRCLE_FEED_WINDOW_DAYS,
  circleAuthorOfKey,
  type CircleAuthorView,
  circleAuthorView,
  type CircleCommentView,
  circleCommentViews,
  type CircleCursor,
  type CircleFeedCandidate,
  type CircleFeedTab,
  circleFeedWindow,
  circlePostLikes,
  circleThreadPreview,
  circleTrending,
  compareNewestFirst,
  decodeCircleCursor,
  encodeCircleCursor,
  isAfterCursor,
  parseCircleTopic,
  rankCircleForYou,
} from "./circle_feed.ts";
import {
  type CircleGenerationConfig,
  type CircleGenerationDeps,
  type CircleStop,
  type CircleThreadTarget,
  fillCirclePosts,
  fillCircleThreads,
  newCircleStop,
} from "./circle_generate.ts";
import { circleCityAccount, circlePasserby } from "./circle_roster.ts";
import { circleScheduledViralThreadRules } from "./circle_schedule.ts";
import {
  type CircleSlotState,
  type CircleSupabaseClient,
  type CircleThreadWave,
  circleThreadWaveKey,
  listCircleThreads,
  listCircleThreadStates,
} from "./circle_store.ts";
import {
  CIRCLE_HER_POST_TOPIC,
  circleThreadHeat,
  circleThreadWaveSize,
} from "./circle_thread_plan.ts";
import type { CostFuseSupabaseClient } from "./cost_fuse.ts";
import { logWarn } from "./logger.ts";
import {
  handlePracticeMoments,
  type MomentFeedPost,
  type MomentsHandlerDeps,
  type MomentsSupabaseClient,
} from "./moments_handler.ts";
import { FEED_WINDOW_DAYS } from "./moments_constants.ts";
import { momentPostedAtFor } from "./moments_time.ts";
import { getPracticeGirlProfile } from "./practice_persona.ts";
import type { TaipeiDayPart } from "./time_context.ts";
import type { CircleLikeTargetKind } from "./circle_user_db_contract.ts";
import {
  countCircleLikeToggle,
  listCircleLikedKeys,
  listVisibleAiReplyIds,
  setCircleLike,
} from "./circle_user_store.ts";

export const CIRCLE_MODES = [
  "practice_circle_feed",
  "practice_circle_thread",
  "practice_circle_profile",
  "practice_circle_like",
] as const;
export type CircleMode = (typeof CIRCLE_MODES)[number];

export function isCircleMode(value: unknown): value is CircleMode {
  return typeof value === "string" &&
    (CIRCLE_MODES as readonly string[]).includes(value);
}

/** 請求內的死線（8.2：總死線 8 秒）；背景補生成另給一段。 */
export const CIRCLE_REQUEST_DEADLINE_MS = 8_000;
export const CIRCLE_BACKGROUND_DEADLINE_MS = 25_000;
/**
 * 讀 likedByMe 的期限（#148 主審 P2）：動態、串詳情、個人頁都要等它；查詢變慢或連線停住時，
 * 過了就取消、記一筆、照預設值回，已經組好的那一頁不被它拖住。正常一次查詢遠低於這個數。
 */
export const CIRCLE_LIKES_READ_DEADLINE_MS = 1_500;
/** 回覆分頁一次讀 100 則貼文，最多讀 10 次（7 天最多 924 則，讀得完）。 */
const CIRCLE_REPLIES_PAGE_LIMIT = 100;
const CIRCLE_REPLIES_MAX_PAGES = 10;

export type CircleHandlerSupabase =
  & CircleSupabaseClient
  & CostFuseSupabaseClient
  & MomentsSupabaseClient;

export interface CircleHandlerDeps {
  supabase: CircleHandlerSupabase;
  /** 她的貼文沿用 `practice_moments` 的流程（補位、配圖、使用量限制都不變）。 */
  moments: { deps: MomentsHandlerDeps; isTestAccount: boolean };
  /** null＝全域生成關（`MOMENT_CIRCLE_GEN_ENABLED` 不是 "true"）：只讀不補。 */
  generation: CircleGenerationDeps | null;
  /** 有條件領域與停用的爆文（生成關的時候也要用來過濾）。 */
  config: CircleGenerationConfig;
  /**
   * `MOMENT_CIRCLE_LIKES_ENABLED` 是 "true"：讀 `likedByMe`、收 `practice_circle_like`
   * （PR-7）。沒給或 false 時完全不碰 M2，回應跟 PR-4c 一樣（`features.likes` 是 false）。
   */
  likesEnabled?: boolean;
  waitUntil?: (task: Promise<void>) => void;
  /** Storage public URL 前綴（…/object/public/<bucket>），爆文梗圖用。 */
  storagePublicUrlBase?: string;
  /** 測試注入：縮短死線。 */
  requestDeadlineMs?: number;
  backgroundDeadlineMs?: number;
  likesReadDeadlineMs?: number;
}

export interface CircleHandlerResult {
  body: unknown;
  status: number;
}

type Row = Record<string, unknown>;

function rowsOf(data: unknown): Row[] {
  return Array.isArray(data)
    ? data.filter((r): r is Row => r !== null && typeof r === "object")
    : [];
}

function isoDateOf(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? value.slice(0, 10)
    : null;
}

// ── 讀取：生活圈貼文、她的貼文、抽到誰 ─────────────────────────────────────

interface FeedPost {
  candidate: CircleFeedCandidate;
  /** 台北日（`YYYY-MM-DD`）；7 天的範圍看它，不看 UTC 的 posted_at。 */
  postDate: string;
  body: string;
  imageId: string | null;
  imageUrl: string | null;
  topicCode: CircleDomainCode | null;
  eventId: string | null;
  postTypeId: string | null;
  format: CircleFormatCode | "viral" | "her";
}

function circlePostFromRow(
  row: Row,
  base: string | undefined,
): FeedPost | null {
  const key = row.post_key;
  const authorId = row.author_id;
  const postedAt = row.posted_at;
  const body = row.body;
  const topic = row.topic_tag;
  const postTypeId = row.post_type_id;
  const postDate = isoDateOf(row.post_date);
  if (
    typeof key !== "string" || typeof authorId !== "string" ||
    typeof postedAt !== "string" || typeof body !== "string" ||
    typeof topic !== "string" || !isCircleDomainCode(topic) ||
    typeof postTypeId !== "string" || postDate === null
  ) {
    return null;
  }
  const author = circleAuthorOfKey(key);
  if (!author || author.id !== authorId) return null;
  const viral = postTypeId.startsWith("V");
  const imageId = typeof row.image_id === "string" ? row.image_id : null;
  return {
    candidate: {
      key,
      authorKind: author.kind,
      authorId,
      postedAt: new Date(postedAt).toISOString(),
      topic,
      viral,
    },
    postDate,
    body,
    imageId,
    imageUrl: viral && imageId && base
      ? `${base}/stock/v1/${imageId}.webp`
      : null,
    topicCode: topic,
    eventId: typeof row.event_id === "string" ? row.event_id : null,
    postTypeId,
    format: viral
      ? "viral"
      : typeof row.format === "string"
      ? row.format as CircleFormatCode
      : "F01",
  };
}

function herPostFromMoment(post: MomentFeedPost): FeedPost {
  return {
    candidate: {
      key: `g:${post.profileId}:${post.postDate}:${post.slot}`,
      authorKind: "her",
      authorId: post.profileId,
      postedAt: post.postedAt,
      topic: null,
      viral: false,
    },
    postDate: post.postDate,
    body: post.body,
    imageId: post.imageId,
    imageUrl: post.imageUrl,
    topicCode: null,
    eventId: null,
    postTypeId: null,
    format: "her",
  };
}

function herPostFromRow(row: Row, base: string | undefined): FeedPost | null {
  const profileId = row.profile_id;
  const postDate = isoDateOf(row.post_date);
  const slot = Number(row.slot);
  const dayPart = row.day_part;
  const body = row.body;
  if (
    typeof profileId !== "string" || postDate === null ||
    !Number.isInteger(slot) || typeof dayPart !== "string" ||
    typeof body !== "string" || body.length === 0 ||
    !getPracticeGirlProfile(profileId)
  ) {
    return null;
  }
  const imagePath = typeof row.image_path === "string" ? row.image_path : null;
  let postedAt: string;
  try {
    // 壞掉的 day_part 會讓時刻算不出來：跳過這一則，不讓整頁 500（同 moments）。
    postedAt = momentPostedAtFor({
      profileId,
      isoDate: postDate,
      slot,
      dayPart: dayPart as TaipeiDayPart,
    }).toISOString();
  } catch {
    return null;
  }
  return herPostFromMoment({
    profileId,
    postDate,
    slot,
    dayPart: dayPart as TaipeiDayPart,
    postedAt,
    body,
    imageId: typeof row.image_id === "string" ? row.image_id : null,
    imageUrl: row.image_status === "ready" && imagePath !== null && base
      ? `${base}/${imagePath}`
      : null,
  });
}

/** 這位使用者抽到過的她（D10）。讀不到回 null。 */
async function drawnProfileIds(
  supabase: CircleHandlerSupabase,
  userId: string,
): Promise<Set<string> | null> {
  try {
    const { data, error } = await supabase
      .from("practice_profile_draw_events")
      .select("profile_id")
      .eq("user_id", userId);
    if (error) return null;
    const ids = new Set<string>();
    for (const row of data ?? []) {
      if (
        typeof row.profile_id === "string" &&
        getPracticeGirlProfile(row.profile_id)
      ) {
        ids.add(row.profile_id);
      }
    }
    return ids;
  } catch {
    return null;
  }
}

async function listHerPosts(
  supabase: CircleHandlerSupabase,
  profileIds: readonly string[],
  since: string,
  base: string | undefined,
): Promise<FeedPost[] | null> {
  if (profileIds.length === 0) return [];
  const { data, error } = await supabase.rpc("list_practice_moment_posts", {
    p_profile_ids: [...profileIds],
    p_since: since,
  });
  if (error) return null;
  return rowsOf(data).map((row) => herPostFromRow(row, base)).filter((
    p,
  ): p is FeedPost => p !== null);
}

async function listCirclePage(
  supabase: CircleHandlerSupabase,
  opts: {
    since: string;
    until: Date;
    topic: CircleDomainCode | null;
    authorId: string | null;
    cursor: CircleCursor | null;
    limit: number;
    base: string | undefined;
  },
): Promise<FeedPost[] | null> {
  const { data, error } = await supabase.rpc("list_practice_circle_posts", {
    p_since: opts.since,
    p_until: opts.until.toISOString(),
    p_topic: opts.topic,
    p_author_id: opts.authorId,
    p_before_posted_at: opts.cursor?.postedAt ?? null,
    p_before_post_key: opts.cursor?.key ?? null,
    p_limit: opts.limit,
  });
  if (error) return null;
  return rowsOf(data).map((row) => circlePostFromRow(row, opts.base)).filter((
    p,
  ): p is FeedPost => p !== null);
}

/** 有條件領域沒開的貼文、停用的爆文都不顯示（爆文不受有條件領域影響，D40）。 */
function isVisiblePost(
  post: FeedPost,
  config: CircleGenerationConfig,
): boolean {
  if (post.candidate.viral) {
    return !(post.postTypeId &&
      config.disabledViralIds.includes(post.postTypeId));
  }
  const topic = post.topicCode;
  if (topic && CIRCLE_CONDITIONAL_RULES[topic]) {
    return config.enabledConditionalDomains.includes(topic);
  }
  return true;
}

// ── 對外格式（8.4）─────────────────────────────────────────────────────────

interface FeedItem {
  kind: "post";
  key: string;
  author: CircleAuthorView;
  postedAt: string;
  body: string;
  imageUrl: string | null;
  imageId: string | null;
  topicCode: CircleDomainCode | null;
  topicTag: string | null;
  eventId: string | null;
  counts: { likes: number; replies: number };
  likedByMe: boolean;
  /** 按讚的旗標開著才有：這則現在收不收按讚（feed 的 7 天內）。關著時沒有這個鍵。 */
  canLike?: boolean;
  thread: {
    status: "ready" | "pending";
    preview: CircleCommentView[];
    myBranchCount: 0;
  };
}

/**
 * 串的狀態：已經有留言、這一串本來就沒有留言（第一波 0 則），或第一波已經放棄
 * （exhausted），都算 ready；只有還在等生成的是 pending，App 才不會一直轉圈。
 */
function threadStatusOf(
  post: FeedPost,
  waves: readonly CircleThreadWave[] | undefined,
  states: ReadonlyMap<string, CircleSlotState>,
): "ready" | "pending" {
  if (waves && waves.length > 0) return "ready";
  const target = threadTarget(post);
  if (circleThreadWaveSize(target, circleThreadHeat(target), 0) === 0) {
    return "ready";
  }
  return states.get(circleThreadWaveKey(post.candidate.key, 0))?.status ===
      "exhausted"
    ? "ready"
    : "pending";
}

function feedItem(
  post: FeedPost,
  thread: PageThreads,
  now: Date,
  likesEnabled = false,
): FeedItem | null {
  const waves = thread.waves.get(post.candidate.key);
  const author = circleAuthorView(
    post.candidate.authorKind,
    post.candidate.authorId,
  );
  if (!author) return null;
  const postedAt = new Date(post.candidate.postedAt);
  const comments = circleCommentViews({
    postKey: post.candidate.key,
    waves: waves ?? [],
    postedAt,
    now,
    isViral: post.candidate.viral,
  });
  return {
    kind: "post",
    key: post.candidate.key,
    author,
    postedAt: post.candidate.postedAt,
    body: post.body,
    imageUrl: post.imageUrl,
    imageId: post.imageId,
    topicCode: post.topicCode,
    topicTag: post.topicCode ? circleDomainLabel(post.topicCode) : null,
    eventId: post.eventId,
    counts: {
      likes: circlePostLikes({
        key: post.candidate.key,
        author: {
          kind: post.candidate.authorKind,
          id: post.candidate.authorId,
        },
        postedAt,
        now,
        isViral: post.candidate.viral,
      }),
      replies: comments.length,
    },
    likedByMe: false,
    ...(likesEnabled ? { canLike: post.postDate >= windowStart(now) } : {}),
    thread: {
      status: threadStatusOf(post, waves, thread.states),
      preview: circleThreadPreview(comments),
      myBranchCount: 0,
    },
  };
}

function threadTarget(post: FeedPost): CircleThreadTarget {
  return {
    postKey: post.candidate.key,
    kind: post.candidate.authorKind === "her"
      ? "her"
      : post.candidate.viral
      ? "viral"
      : post.candidate.authorKind,
    authorId: post.candidate.authorId,
    topicTag: post.topicCode ?? CIRCLE_HER_POST_TOPIC,
    format: post.format,
    threadRules: post.candidate.viral && post.postTypeId
      ? circleScheduledViralThreadRules(post.postTypeId)
      : [],
    postedAt: new Date(post.candidate.postedAt),
    body: post.body,
  };
}

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * 各貼文已經 ready 的波次。`complete` 是每一塊都讀到了：回覆分頁讀不完整就回錯誤；feed 與
 * 單串照樣回貼文，讀不到的當成還沒有串。
 */
async function threadsFor(
  supabase: CircleHandlerSupabase,
  keys: readonly string[],
): Promise<{ waves: Map<string, CircleThreadWave[]>; complete: boolean }> {
  const waves = new Map<string, CircleThreadWave[]>();
  const results = await Promise.all(
    chunksOf(keys, CIRCLE_LIST_THREADS_MAX_KEYS).map((chunk) =>
      listCircleThreads(supabase, chunk)
    ),
  );
  let complete = true;
  for (const chunk of results) {
    if (chunk === null) {
      complete = false; // feed 與單串照樣回貼文，當成還沒有串。
      continue;
    }
    for (const [key, list] of chunk) waves.set(key, list);
  }
  return { waves, complete };
}

interface PageThreads {
  waves: Map<string, CircleThreadWave[]>;
  /** 只有還沒有留言、第一波又該有留言的貼文才讀（判斷是不是已經放棄）。 */
  states: Map<string, CircleSlotState>;
}

async function pageThreads(
  supabase: CircleHandlerSupabase,
  posts: readonly FeedPost[],
): Promise<PageThreads> {
  const { waves } = await threadsFor(
    supabase,
    posts.map((p) => p.candidate.key),
  );
  const waiting = posts.filter((p) => {
    if (waves.has(p.candidate.key)) return false;
    const target = threadTarget(p);
    return circleThreadWaveSize(target, circleThreadHeat(target), 0) > 0;
  }).map((p) => p.candidate.key);
  const states = new Map<string, CircleSlotState>();
  const results = await Promise.all(
    chunksOf(waiting, CIRCLE_LIST_THREADS_MAX_KEYS).map((chunk) =>
      listCircleThreadStates(supabase, chunk)
    ),
  );
  for (const chunk of results) {
    if (chunk === null) continue; // 讀不到就當成還在等，回 pending。
    for (const [key, state] of chunk) states.set(key, state);
  }
  return { waves, states };
}

/**
 * 背景排程器：注入的優先；production 用 `EdgeRuntime.waitUntil`（同 moments 的
 * `scheduleBackground`）。都沒有（本機測試）就不排。
 */
function backgroundScheduler(
  deps: CircleHandlerDeps,
): ((task: Promise<void>) => void) | null {
  if (deps.waitUntil) return deps.waitUntil;
  try {
    const edgeRuntime = (globalThis as unknown as {
      EdgeRuntime?: { waitUntil(task: Promise<void>): void };
    }).EdgeRuntime;
    if (edgeRuntime?.waitUntil) {
      return (task) => edgeRuntime.waitUntil(task);
    }
  } catch {
    // 排程器壞掉不影響回應。
  }
  return null;
}

/**
 * 回應送出後背景再補（8.2、6.3）：熱度 2 以上與爆文的長串放不進請求內的 8 秒，
 * 在這裡完成（25 秒）。跟請求共用停止狀態：請求內已經確認超支就不排（#137 主審 P2）。
 */
function scheduleBackgroundThreads(
  deps: CircleHandlerDeps,
  targets: readonly CircleThreadTarget[],
  now: Date,
  stop: CircleStop,
): void {
  if (!deps.generation || targets.length === 0 || stop.blown) return;
  const schedule = backgroundScheduler(deps);
  if (!schedule) return;
  const task = fillCircleThreads({
    deps: deps.generation,
    targets,
    now,
    deadlineAt: Date.now() +
      (deps.backgroundDeadlineMs ?? CIRCLE_BACKGROUND_DEADLINE_MS),
    stop,
  }).then(() => undefined).catch((e) => {
    logWarn("practice_circle_background_threads_failed", {
      error: e instanceof Error ? e.message : String(e),
    });
  });
  try {
    schedule(task);
  } catch (e) {
    logWarn("practice_circle_background_schedule_failed", {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

/** 7 天範圍的第一天（台北日）。 */
function windowStart(now: Date): string {
  return addDaysToIsoDate(taipeiDay(now), -(CIRCLE_FEED_WINDOW_DAYS - 1));
}

/** 第一頁：走 practice_moments（補位、配圖、使用量限制都不變）。讀不到回 null。 */
async function herPostsWithFill(
  deps: CircleHandlerDeps,
  userId: string,
  now: Date,
): Promise<FeedPost[] | null> {
  const result = await handlePracticeMoments({
    supabase: deps.supabase,
    userId,
    now,
    isTestAccount: deps.moments.isTestAccount,
    deps: deps.moments.deps,
  });
  const posts = (result.body as { posts?: unknown } | null)?.posts;
  if (result.status !== 200 || !Array.isArray(posts)) {
    logWarn("practice_circle_moments_unavailable", { status: result.status });
    return null;
  }
  return (posts as MomentFeedPost[]).map(herPostFromMoment);
}

/** 翻頁：只讀抽到的她的貼文，不再補位（第一頁已經補過）。讀不到回 null。 */
async function herPostsReadOnly(
  deps: CircleHandlerDeps,
  userId: string,
  since: string,
): Promise<FeedPost[] | null> {
  const drawn = await drawnProfileIds(deps.supabase, userId);
  const posts = drawn === null ? null : await listHerPosts(
    deps.supabase,
    [...drawn],
    since,
    deps.storagePublicUrlBase,
  );
  if (posts === null) logWarn("practice_circle_her_posts_unavailable", {});
  return posts;
}

// ── 主進入點 ───────────────────────────────────────────────────────────────

export async function handlePracticeCircle(args: {
  mode: CircleMode;
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  try {
    if (args.mode === "practice_circle_feed") return await feed(args);
    if (args.mode === "practice_circle_thread") return await thread(args);
    if (args.mode === "practice_circle_like") return await like(args);
    return await profile(args);
  } catch (e) {
    logWarn("practice_circle_unexpected", {
      mode: args.mode,
      error: e instanceof Error ? e.message : String(e),
    });
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
}

/** 旗標關著時跟 PR-4c 逐位元組一樣（13.3），不多出 `likes` 這個鍵；開著才加 `likes: true`。 */
function featuresOf(deps: CircleHandlerDeps) {
  const base = { circle: true, replies: false, dmQuote: false };
  return deps.likesEnabled === true ? { ...base, likes: true } : base;
}

/**
 * 在期限內讀按過讚的鍵；過了期限就取消這次讀取（supabase-js 會中斷請求），回 "timeout"。
 * 讀取先回來時清掉計時器，不留下掛著的 timer。
 */
async function readLikedKeysWithin(
  deps: CircleHandlerDeps,
  userId: string,
  keys: readonly string[],
  deadlineMs: number,
): Promise<Set<string> | null | "timeout"> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, Math.max(1, deadlineMs));
  });
  try {
    return await Promise.race([
      listCircleLikedKeys(deps.supabase, userId, keys, {
        signal: controller.signal,
      }),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 按讚的旗標開著時，把這位使用者按過讚的貼文與留言標上 `likedByMe`，讚數加上他自己那一個
 * （模擬的讚數不含他；不加的話他按讚之後重整，數字會倒退一格）。讀不到就照預設值回，
 * 不擋整頁（按讚是個人化，不是內容）。
 */
async function markLiked(
  deps: CircleHandlerDeps,
  userId: string,
  posts: ReadonlyArray<
    { key: string; likedByMe: boolean; counts: { likes: number } }
  >,
  comments: readonly CircleCommentView[],
): Promise<void> {
  if (!deps.likesEnabled) return;
  const keys = [...posts.map((p) => p.key), ...comments.map((c) => c.key)];
  if (keys.length === 0) return;
  const deadlineMs = deps.likesReadDeadlineMs ?? CIRCLE_LIKES_READ_DEADLINE_MS;
  const liked = await readLikedKeysWithin(deps, userId, keys, deadlineMs);
  if (liked === "timeout") {
    logWarn("practice_circle_likes_timeout", { keys: keys.length, deadlineMs });
    return;
  }
  if (liked === null) {
    logWarn("practice_circle_likes_unavailable", { keys: keys.length });
    return;
  }
  for (const post of posts) {
    if (!post.likedByMe && liked.has(post.key)) {
      post.likedByMe = true;
      post.counts.likes += 1;
    }
  }
  for (const comment of comments) {
    if (!comment.likedByMe && liked.has(comment.key)) {
      comment.likedByMe = true;
      comment.likes += 1;
    }
  }
}

async function feed(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  const tab: CircleFeedTab = body.tab === "following" ? "following" : "for_you";
  const cursor = decodeCircleCursor(body.cursor);
  const topic = tab === "for_you" ? parseCircleTopic(body.topic) : null;
  const deadlineAt = Date.now() +
    (deps.requestDeadlineMs ?? CIRCLE_REQUEST_DEADLINE_MS);
  const since = windowStart(now);
  const base = deps.storagePublicUrlBase;
  // 這個請求的各批生成（貼文、請求內的串、背景的串）共用一個停止狀態。
  const stop = newCircleStop();

  // 她的貼文：話題篩選不含她；第一頁走 practice_moments（補位照舊），翻頁只讀。
  // 生活圈貼文的補生成同時跑，共用請求內的死線。
  const [herSource] = await Promise.all([
    topic !== null
      ? Promise.resolve([] as FeedPost[])
      : cursor === null
      ? herPostsWithFill(deps, userId, now)
      : herPostsReadOnly(deps, userId, since),
    tab === "for_you" && deps.generation
      ? fillCirclePosts({ deps: deps.generation, now, deadlineAt, stop })
      : Promise.resolve(null),
  ]);
  if (herSource === null) {
    // 需要她的貼文卻讀不到：回錯誤讓 App 顯示重試，不回殘缺的一頁（追蹤中會變成「沒有
    // 動態」，為你推薦會提早出現結束提示；Bruce 選定，PR-5 預審 P2）。
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const herPosts = herSource.filter((p) =>
    p.postDate >= since &&
    Date.parse(p.candidate.postedAt) <= now.getTime() &&
    isAfterCursor(p.candidate, cursor)
  );

  const fetched = tab === "for_you"
    ? await listCirclePage(deps.supabase, {
      since,
      until: now,
      topic,
      authorId: null,
      cursor,
      limit: CIRCLE_FEED_CANDIDATES,
      base,
    })
    : [];
  if (fetched === null) {
    // 同上：生活圈貼文讀不到就回錯誤，不回只有她的貼文的殘缺一頁。
    logWarn("practice_circle_posts_unavailable", {});
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const circlePosts = fetched;
  // 生活圈貼文撈到上限時，比撈到的最舊那則還舊的部分不完整（可能還有沒撈到的），
  // 先不放進這一頁。
  const truncated = circlePosts.length >= CIRCLE_FEED_CANDIDATES;
  const oldestFetched = truncated
    ? circlePosts.reduce((oldest, p) =>
      compareNewestFirst(p.candidate, oldest.candidate) > 0 ? p : oldest
    ).candidate
    : null;
  const pool = [...circlePosts, ...herPosts]
    .filter((p) =>
      oldestFetched === null ||
      compareNewestFirst(p.candidate, oldestFetched) <= 0
    )
    .sort((a, b) => compareNewestFirst(a.candidate, b.candidate));
  const visible = (p: FeedPost) => isVisiblePost(p, deps.config);
  // 只在最新的 20 則看得到的裡排序，游標設在看過的最後一則（修訂十六，Bruce 選定）。
  const { window, nextCursor } = circleFeedWindow(
    pool,
    (p) => p.candidate,
    visible,
    CIRCLE_FEED_PAGE_SIZE,
    !truncated,
  );
  const byKey = new Map(window.map((p) => [p.candidate.key, p]));
  const ordered = tab === "for_you"
    ? rankCircleForYou(
      window.map((p) => p.candidate),
      now,
      CIRCLE_FEED_PAGE_SIZE,
      new Set(deps.config.enabledConditionalDomains),
    )
    : window.map((p) => p.candidate);
  const page = ordered.map((c) => byKey.get(c.key)).filter((
    p,
  ): p is FeedPost => p !== undefined);

  // 這一頁的串：請求內補一點（短的、不用審稿的優先），其餘交給背景。
  const targets = page.map(threadTarget);
  if (deps.generation && targets.length > 0) {
    await fillCircleThreads({
      deps: deps.generation,
      targets,
      now,
      deadlineAt,
      stop,
    });
  }
  const threads = await pageThreads(deps.supabase, page);
  scheduleBackgroundThreads(deps, targets, now, stop);

  const items = page.map((p) => feedItem(p, threads, now, deps.likesEnabled))
    .filter((item): item is FeedItem => item !== null);
  await markLiked(deps, userId, items, items.flatMap((i) => i.thread.preview));
  return {
    body: {
      items,
      nextCursor: nextCursor ? encodeCircleCursor(nextCursor) : null,
      trending: tab === "for_you"
        ? circleTrending(pool.filter(visible).map((p) => p.candidate), now)
        : [],
      features: featuresOf(deps),
      serverNow: now.toISOString(),
    },
    status: 200,
  };
}

/**
 * 從貼文鍵找到那一則（生活圈或已抽到的她）；看不到回 null。只讀那一天（#137 主審
 * P2）：
 * - 生活圈：這位作者在那一個台北日、而且已經到時間的貼文（最多兩格）。
 * - 她：先確認抽到；moments 的 RPC 只能從某天往後讀，所以只接受 moments 自己 14 天
 *   範圍內的鍵（更早的直接當成找不到、不讀），範圍內再照鍵找，還沒到時間的不給看。
 */
async function findPost(
  deps: CircleHandlerDeps,
  userId: string,
  key: string,
  now: Date,
): Promise<FeedPost | null | "error"> {
  const author = circleAuthorOfKey(key);
  if (!author) return null;
  const postDate = key.split(":")[2];
  if (author.kind === "her") {
    const drawn = await drawnProfileIds(deps.supabase, userId);
    if (drawn === null) return "error";
    if (!drawn.has(author.id)) return null;
    if (postDate < addDaysToIsoDate(taipeiDay(now), -(FEED_WINDOW_DAYS - 1))) {
      return null;
    }
    const posts = await listHerPosts(
      deps.supabase,
      [author.id],
      postDate,
      deps.storagePublicUrlBase,
    );
    if (posts === null) return "error";
    const post = posts.find((p) => p.candidate.key === key) ?? null;
    return post && Date.parse(post.candidate.postedAt) <= now.getTime()
      ? post
      : null;
  }
  const dayEnd = Date.parse(`${addDaysToIsoDate(postDate, 1)}T00:00:00+08:00`) -
    1;
  const posts = await listCirclePage(deps.supabase, {
    since: postDate,
    until: new Date(Math.min(now.getTime(), dayEnd)),
    topic: null,
    authorId: author.id,
    cursor: null,
    limit: 2,
    base: deps.storagePublicUrlBase,
  });
  if (posts === null) return "error";
  const post = posts.find((p) => p.candidate.key === key) ?? null;
  return post && isVisiblePost(post, deps.config) ? post : null;
}

async function thread(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  if (typeof body.postKey !== "string" || !circleAuthorOfKey(body.postKey)) {
    return { body: { error: "invalid_post_key" }, status: 400 };
  }
  const post = await findPost(deps, userId, body.postKey, now);
  if (post === "error") {
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  if (post === null) return { body: { error: "post_not_found" }, status: 404 };

  // 打開串詳情時，缺的那一波同步補（自己的 8 秒死線，6.3）；只補 7 天內的貼文。
  // 放不進這 8 秒的長串（爆文、熱度 3）交給背景。
  if (deps.generation && post.postDate >= windowStart(now)) {
    const target = threadTarget(post);
    const stop = newCircleStop();
    const report = await fillCircleThreads({
      deps: deps.generation,
      targets: [target],
      now,
      deadlineAt: Date.now() +
        (deps.requestDeadlineMs ?? CIRCLE_REQUEST_DEADLINE_MS),
      maxThreads: 1,
      stop,
    });
    if (report.outcomes.some((o) => o.outcome === "deadline")) {
      scheduleBackgroundThreads(deps, [target], now, stop);
    }
  }
  const threads = await pageThreads(deps.supabase, [post]);
  const waves = threads.waves.get(post.candidate.key);
  const item = feedItem(post, threads, now, deps.likesEnabled);
  if (!item) return { body: { error: "post_not_found" }, status: 404 };
  const comments = circleCommentViews({
    postKey: post.candidate.key,
    waves: waves ?? [],
    postedAt: new Date(post.candidate.postedAt),
    now,
    isViral: post.candidate.viral,
  });
  await markLiked(deps, userId, [item], [...comments, ...item.thread.preview]);
  return {
    body: {
      post: item,
      comments,
      features: featuresOf(deps),
      serverNow: now.toISOString(),
    },
    status: 200,
  };
}

async function profile(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  const authorId = typeof body.authorId === "string" ? body.authorId : "";
  const kind = circlePasserby(authorId)
    ? "passerby"
    : circleCityAccount(authorId)
    ? "city"
    : getPracticeGirlProfile(authorId)
    ? "her"
    : null;
  if (kind === null) {
    return { body: { error: "author_not_found" }, status: 404 };
  }
  const drawn = await drawnProfileIds(deps.supabase, userId);
  if (drawn === null) {
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  if (kind === "her" && !drawn.has(authorId)) {
    return { body: { error: "author_not_found" }, status: 404 };
  }
  const view = circleAuthorView(kind, authorId)!;
  const tab = body.tab === "replies" ? "replies" : "posts";
  const cursor = decodeCircleCursor(body.cursor);
  const since = windowStart(now);
  const base = deps.storagePublicUrlBase;
  const card = {
    author: view,
    bio: kind === "passerby"
      ? circlePasserby(authorId)!.bio
      : kind === "city"
      ? circleCityAccount(authorId)!.bio
      : getPracticeGirlProfile(authorId)!.selfIntro,
    followers: circleFollowerCount(authorId, kind),
  };

  if (tab === "posts") {
    const posts = kind === "her"
      ? await listHerPosts(deps.supabase, [authorId], since, base)
      : await listCirclePage(deps.supabase, {
        since,
        until: now,
        topic: null,
        authorId,
        cursor,
        limit: CIRCLE_FEED_PAGE_SIZE + 1,
        base,
      });
    if (posts === null) {
      return { body: { error: "practice_circle_failed" }, status: 500 };
    }
    const visible = posts.filter((p) =>
      isVisiblePost(p, deps.config) &&
      Date.parse(p.candidate.postedAt) <= now.getTime() &&
      isAfterCursor(p.candidate, cursor)
    ).sort((a, b) => compareNewestFirst(a.candidate, b.candidate));
    const page = visible.slice(0, CIRCLE_FEED_PAGE_SIZE);
    const threads = await pageThreads(deps.supabase, page);
    const last = page[page.length - 1]?.candidate;
    const items = page.map((p) => feedItem(p, threads, now, deps.likesEnabled))
      .filter((item): item is FeedItem => item !== null);
    await markLiked(
      deps,
      userId,
      items,
      items.flatMap((i) => i.thread.preview),
    );
    return {
      body: {
        profile: card,
        tab,
        items,
        nextCursor: visible.length > page.length && last
          ? encodeCircleCursor({ postedAt: last.postedAt, key: last.key })
          : null,
        serverNow: now.toISOString(),
      },
      status: 200,
    };
  }

  // 回覆分頁（不加 migration，Bruce 選定）：讀最近 7 天的串，挑出這位在別人串裡的
  // 留言（規格 5.2）。她第一期只在自己的貼文串裡回（3.3），所以她的頁面只讀她自己
  // 的貼文、列她在自己串裡的回覆。
  const herPosts = await listHerPosts(
    deps.supabase,
    kind === "her" ? [authorId] : [...drawn],
    since,
    base,
  );
  // 任何一塊讀不到（她的貼文、某一頁生活圈貼文、某一塊串）就回錯誤：殘缺的清單會讓
  // App 以為看完了，沒讀到的那些留言也翻不到（#137 主審 P2；Bruce 選定回錯誤，PR-5
  // 預審 P2）。一讀不到就停，不再讀後面的。
  const failed = { body: { error: "practice_circle_failed" }, status: 500 };
  if (herPosts === null) return failed;
  const circlePosts: FeedPost[] = [];
  if (kind !== "her") {
    let pageCursor: CircleCursor | null = null;
    let complete = false;
    for (let page = 0; page < CIRCLE_REPLIES_MAX_PAGES; page++) {
      const batch = await listCirclePage(deps.supabase, {
        since,
        until: now,
        topic: null,
        authorId: null,
        cursor: pageCursor,
        limit: CIRCLE_REPLIES_PAGE_LIMIT,
        base,
      });
      if (batch === null) break;
      circlePosts.push(...batch);
      if (batch.length < CIRCLE_REPLIES_PAGE_LIMIT) {
        complete = true;
        break;
      }
      const last = batch[batch.length - 1].candidate;
      pageCursor = { postedAt: last.postedAt, key: last.key };
    }
    if (!complete) {
      // 7 天最多 924 則（帳本每天 132），1000 則讀得完；讀不完或讀到一半失敗才會到這裡。
      logWarn("practice_circle_replies_incomplete", {
        posts: circlePosts.length,
      });
      return failed;
    }
  }
  const posts = [...circlePosts, ...herPosts].filter((p) =>
    isVisiblePost(p, deps.config) &&
    (kind === "her" || p.candidate.authorId !== authorId)
  );
  const threads = await threadsFor(
    deps.supabase,
    posts.map((p) => p.candidate.key),
  );
  if (!threads.complete) return failed;
  const replies: Array<{ comment: CircleCommentView; post: FeedPost }> = [];
  for (const post of posts) {
    const waves = threads.waves.get(post.candidate.key);
    if (!waves) continue;
    for (
      const comment of circleCommentViews({
        postKey: post.candidate.key,
        waves,
        postedAt: new Date(post.candidate.postedAt),
        now,
        isViral: post.candidate.viral,
      })
    ) {
      if (comment.author.id === authorId) replies.push({ comment, post });
    }
  }
  const sorted = replies.map((r) => ({
    ...r,
    order: { postedAt: r.comment.postedAt, key: r.comment.key },
  })).filter((r) => isAfterCursor(r.order, cursor))
    .sort((a, b) => compareNewestFirst(a.order, b.order));
  const page = sorted.slice(0, CIRCLE_FEED_PAGE_SIZE);
  const last = page[page.length - 1]?.order;
  await markLiked(deps, userId, [], page.map((r) => r.comment));
  return {
    body: {
      profile: card,
      tab,
      items: page.map(({ comment, post }) => ({
        kind: "reply",
        comment,
        post: {
          key: post.candidate.key,
          author: circleAuthorView(
            post.candidate.authorKind,
            post.candidate.authorId,
          ),
          body: post.body,
          postedAt: post.candidate.postedAt,
        },
      })),
      nextCursor: sorted.length > page.length && last
        ? encodeCircleCursor(last)
        : null,
      serverNow: now.toISOString(),
    },
    status: 200,
  };
}

// ── 按讚（7.1，PR-7）──────────────────────────────────────────────────────

/** 貼文鍵、留言的後綴、分支節點的鍵：跟 M2 的 CHECK 同一個形（留言編號 1–999、不補 0）。 */
const CIRCLE_POST_KEY_RE =
  /^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$/;
const CIRCLE_COMMENT_SUFFIX_RE = /^#w[0-2]\.[1-9][0-9]{0,2}$/;
const CIRCLE_NODE_REF_RE =
  /^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface CircleLikeRequest {
  targetKey: string;
  targetKind: CircleLikeTargetKind;
  liked: boolean;
  /** 對象所在的貼文：貼文與留言從鍵就看得出來；分支節點要 App 帶（取消讚可以不帶）。 */
  postKey: string | null;
}

function isCirclePostKey(key: unknown): key is string {
  return typeof key === "string" && CIRCLE_POST_KEY_RE.test(key) &&
    circleAuthorOfKey(key) !== null;
}

/** `{targetKey, targetKind, liked, postKey?}`；格式不對回 null（400）。 */
function parseLikeRequest(body: Record<string, unknown>): CircleLikeRequest | null {
  const { targetKey, targetKind, liked } = body;
  if (typeof targetKey !== "string" || typeof liked !== "boolean") return null;
  if (targetKind === "post") {
    return isCirclePostKey(targetKey)
      ? { targetKey, targetKind, liked, postKey: targetKey }
      : null;
  }
  if (targetKind === "comment") {
    const hash = targetKey.indexOf("#");
    const postKey = hash > 0 ? targetKey.slice(0, hash) : "";
    return isCirclePostKey(postKey) &&
        CIRCLE_COMMENT_SUFFIX_RE.test(targetKey.slice(hash))
      ? { targetKey, targetKind, liked, postKey }
      : null;
  }
  if (targetKind === "reply") {
    if (!CIRCLE_NODE_REF_RE.test(targetKey)) return null;
    const postKey = body.postKey;
    if (postKey === undefined || postKey === null) {
      return liked ? null : { targetKey, targetKind, liked, postKey: null };
    }
    return isCirclePostKey(postKey)
      ? { targetKey, targetKind, liked, postKey }
      : null;
  }
  return null;
}

/**
 * 按讚的對象現在看得到，而且所在的貼文在 feed 的 7 天內（M3 的要求：快到期的分支不再收
 * 寫入）：貼文要抽到、沒被篩掉、到了發文時刻；留言要已經到時間；分支節點要是他這一串
 * 看得到的 AI 回覆。讀不到回 "error"（App 可以重試）。
 */
async function likeTargetVisible(
  deps: CircleHandlerDeps,
  userId: string,
  request: CircleLikeRequest & { postKey: string },
  now: Date,
): Promise<boolean | "error"> {
  const post = await findPost(deps, userId, request.postKey, now);
  if (post === "error") return "error";
  if (post === null || post.postDate < windowStart(now)) return false;
  // 作者要在名冊裡（feed 與單串對不在名冊的作者也是整則不顯示）。
  if (!circleAuthorView(post.candidate.authorKind, post.candidate.authorId)) {
    return false;
  }
  if (request.targetKind === "post") return true;
  if (request.targetKind === "comment") {
    const { waves, complete } = await threadsFor(deps.supabase, [
      post.candidate.key,
    ]);
    if (!complete) return "error";
    return circleCommentViews({
      postKey: post.candidate.key,
      waves: waves.get(post.candidate.key) ?? [],
      postedAt: new Date(post.candidate.postedAt),
      now,
      isViral: post.candidate.viral,
    }).some((comment) => comment.key === request.targetKey);
  }
  const ids = await listVisibleAiReplyIds(
    deps.supabase,
    userId,
    post.candidate.key,
  );
  if (ids === null) return "error";
  return ids.has(request.targetKey.slice(2));
}

/**
 * `practice_circle_like`：按讚或取消讚，冪等（App 樂觀更新，失敗回滾）。回
 * `{liked, changed, capped}`。按讚不叫模型；每次切換都計 per-user 限流。
 *
 * 每日 500 個讚滿了（M2 的 cap_reached）回 200 `{liked: false, changed: false, capped: true}`，
 * 不用 429：App 的 practice-chat 把 `MODEL_RATE_LIMITED` 以外的 429 都當成訂閱額度用完
 * （PR-7a 預審 P2），上限不是付費牆。來回切換太快仍回 429 `MODEL_RATE_LIMITED`，App 會顯示
 * 稍等。
 */
async function like(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  // 第二道防線：handler 在按讚的旗標關著時不會送進來（走原本的驗證、回 400 invalid_mode）。
  if (!deps.likesEnabled) {
    return { body: { error: "practice_circle_likes_unavailable" }, status: 404 };
  }
  const request = parseLikeRequest(body);
  if (!request) return { body: { error: "invalid_like_request" }, status: 400 };

  const rate = await countCircleLikeToggle(deps.supabase, userId);
  if (rate.kind === "limited") return { body: rate.payload, status: 429 };
  if (rate.kind === "failOpen") {
    logWarn("practice_circle_like_rate_unavailable", {
      error: rate.errorMessage,
    });
  }

  if (request.liked) {
    const visible = await likeTargetVisible(
      deps,
      userId,
      { ...request, postKey: request.postKey! },
      now,
    );
    if (visible === "error") {
      return { body: { error: "practice_circle_failed" }, status: 500 };
    }
    if (!visible) {
      // 已經按過的照樣回「按過了」：剛好跨過 7 天邊界時重送（上一次的回應掉了），不會
      // 讓 App 以為沒按到（PR-7a 預審 P3）。只回他自己的狀態，不洩漏看不到的內容。
      const already = await listCircleLikedKeys(deps.supabase, userId, [
        request.targetKey,
      ]);
      if (already === null) {
        // 讀不到他按過沒有：不能回「對象不存在」，資料庫裡可能真的有這個讚，App 會回滾成
        // 沒按。照一般的失敗回 500（#148 主審 P2）。
        logWarn("practice_circle_like_replay_check_failed", {});
        return { body: { error: "practice_circle_failed" }, status: 500 };
      }
      if (already.has(request.targetKey)) {
        return {
          body: { liked: true, changed: false, capped: false },
          status: 200,
        };
      }
      return { body: { error: "target_not_found" }, status: 404 };
    }
  }

  const result = await setCircleLike(deps.supabase, {
    userId,
    targetKey: request.targetKey,
    targetKind: request.targetKind,
    liked: request.liked,
  });
  if (result.kind === "ok") {
    return {
      body: { liked: result.liked, changed: result.changed, capped: false },
      status: 200,
    };
  }
  if (result.kind === "target_not_found") {
    return { body: { error: "target_not_found" }, status: 404 };
  }
  if (result.kind === "cap_reached") {
    return {
      body: { liked: false, changed: false, capped: true },
      status: 200,
    };
  }
  logWarn("practice_circle_like_failed", { error: result.message });
  return { body: { error: "practice_circle_failed" }, status: 500 };
}
