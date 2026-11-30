// 生活圈的讀取 mode（PR-4c，規格 8.1–8.5）：`practice_circle_feed`、
// `practice_circle_thread`、`practice_circle_profile`。
//
// - 唯讀＋有界補生成：她的貼文沿用 `practice_moments` 的流程（補位與配圖不變）；生活圈
//   貼文與留言串由 `circle_generate.ts` 補（全域生成的旗標關時完全不補）。
// - 只顯示已抽到的她（D10）：她的貼文只取抽到的；未抽到的她的貼文與個人頁一律 404。
// - 有條件領域沒開的貼文不顯示（爆文除外，D40）；停用的爆文從 feed 隱藏（4A.9）。
// - 缺內容時照樣回已有的，不塞罐頭、不報錯（8.2）。
// - 個人化（按讚、分支、靜音）等 M2（PR-6），`likedByMe`、`myBranchCount` 一律預設值。
// - 不把任何使用者資料送進模型：生成的輸入只有計畫、名冊與全站共用的貼文內容。
import { addDaysToIsoDate } from "./circle_calendar.ts";
import {
  CIRCLE_CONDITIONAL_RULES,
  circleDomain,
  type CircleDomainCode,
  type CircleFormatCode,
  isCircleDomainCode,
} from "./circle_content_types.ts";
import { taipeiDay } from "./circle_cost.ts";
import { circleFollowerCount } from "./circle_counts.ts";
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
  type CircleThreadTarget,
  fillCirclePosts,
  fillCircleThreads,
} from "./circle_generate.ts";
import { circleCityAccount, circlePasserby } from "./circle_roster.ts";
import { circleScheduledViralThreadRules } from "./circle_schedule.ts";
import {
  type CircleSupabaseClient,
  type CircleThreadWave,
  listCircleThreads,
} from "./circle_store.ts";
import { CIRCLE_HER_POST_TOPIC } from "./circle_thread_plan.ts";
import type { CostFuseSupabaseClient } from "./cost_fuse.ts";
import { logWarn } from "./logger.ts";
import {
  handlePracticeMoments,
  type MomentFeedPost,
  type MomentsHandlerDeps,
  type MomentsSupabaseClient,
} from "./moments_handler.ts";
import { momentPostedAtFor } from "./moments_time.ts";
import { getPracticeGirlProfile } from "./practice_persona.ts";
import type { TaipeiDayPart } from "./time_context.ts";

export const CIRCLE_MODES = [
  "practice_circle_feed",
  "practice_circle_thread",
  "practice_circle_profile",
] as const;
export type CircleMode = (typeof CIRCLE_MODES)[number];

export function isCircleMode(value: unknown): value is CircleMode {
  return typeof value === "string" &&
    (CIRCLE_MODES as readonly string[]).includes(value);
}

/** 請求內的死線（8.2：總死線 8 秒）；背景補生成另給一段。 */
export const CIRCLE_REQUEST_DEADLINE_MS = 8_000;
export const CIRCLE_BACKGROUND_DEADLINE_MS = 25_000;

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
  waitUntil?: (task: Promise<void>) => void;
  /** Storage public URL 前綴（…/object/public/<bucket>），爆文梗圖用。 */
  storagePublicUrlBase?: string;
  /** 測試注入：縮短死線。 */
  requestDeadlineMs?: number;
  backgroundDeadlineMs?: number;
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
  if (
    typeof key !== "string" || typeof authorId !== "string" ||
    typeof postedAt !== "string" || typeof body !== "string" ||
    typeof topic !== "string" || !isCircleDomainCode(topic) ||
    typeof postTypeId !== "string"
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
  return herPostFromMoment({
    profileId,
    postDate,
    slot,
    dayPart: dayPart as TaipeiDayPart,
    postedAt: momentPostedAtFor({
      profileId,
      isoDate: postDate,
      slot,
      dayPart: dayPart as TaipeiDayPart,
    }).toISOString(),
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
  likedByMe: false;
  thread: {
    status: "ready" | "pending";
    preview: CircleCommentView[];
    myBranchCount: 0;
  };
}

function feedItem(
  post: FeedPost,
  waves: readonly CircleThreadWave[] | undefined,
  now: Date,
): FeedItem | null {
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
    topicTag: post.topicCode ? circleDomain(post.topicCode).name : null,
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
    thread: {
      status: waves && waves.length > 0 ? "ready" : "pending",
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

async function threadsFor(
  supabase: CircleHandlerSupabase,
  keys: readonly string[],
): Promise<Map<string, CircleThreadWave[]>> {
  const all = new Map<string, CircleThreadWave[]>();
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = await listCircleThreads(supabase, keys.slice(i, i + 100));
    if (chunk === null) continue; // 讀不到就當成還沒有串，照樣回貼文。
    for (const [key, waves] of chunk) all.set(key, waves);
  }
  return all;
}

/** 回應送出後背景再補（8.2、6.3）：熱度 2 以上與爆文的長串通常在這裡完成。 */
function scheduleBackgroundThreads(
  deps: CircleHandlerDeps,
  targets: readonly CircleThreadTarget[],
  now: Date,
): void {
  if (!deps.generation || !deps.waitUntil || targets.length === 0) return;
  const generation = deps.generation;
  deps.waitUntil(
    fillCircleThreads({
      deps: generation,
      targets,
      now,
      deadlineAt: Date.now() +
        (deps.backgroundDeadlineMs ?? CIRCLE_BACKGROUND_DEADLINE_MS),
    }).then(() => undefined).catch((e) => {
      logWarn("practice_circle_background_threads_failed", {
        error: e instanceof Error ? e.message : String(e),
      });
    }),
  );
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
    return await profile(args);
  } catch (e) {
    logWarn("practice_circle_unexpected", {
      mode: args.mode,
      error: e instanceof Error ? e.message : String(e),
    });
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
}

const FEATURES = { circle: true, replies: false, dmQuote: false } as const;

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
  const since = addDaysToIsoDate(
    taipeiDay(now),
    -(CIRCLE_FEED_WINDOW_DAYS - 1),
  );
  const base = deps.storagePublicUrlBase;

  // 她的貼文（補位照舊）與生活圈貼文的補生成同時跑，共用請求內的死線。
  const [momentsResult] = await Promise.all([
    handlePracticeMoments({
      supabase: deps.supabase,
      userId,
      now,
      isTestAccount: deps.moments.isTestAccount,
      deps: deps.moments.deps,
    }),
    tab === "for_you" && deps.generation
      ? fillCirclePosts({ deps: deps.generation, now, deadlineAt })
      : Promise.resolve(null),
  ]);
  const momentPosts = momentsResult.status === 200 &&
      Array.isArray((momentsResult.body as { posts?: unknown })?.posts)
    ? (momentsResult.body as { posts: MomentFeedPost[] }).posts
    : [];
  if (momentsResult.status !== 200) {
    logWarn("practice_circle_moments_unavailable", {
      status: momentsResult.status,
    });
  }
  const herPosts = topic
    ? []
    : momentPosts.map(herPostFromMoment).filter((p) =>
      p.candidate.postedAt.slice(0, 10) >= since.slice(0, 10) &&
      Date.parse(p.candidate.postedAt) <= now.getTime() &&
      isAfterCursor(p.candidate, cursor)
    );

  const circlePosts = tab === "for_you"
    ? await listCirclePage(deps.supabase, {
      since,
      until: now,
      topic,
      authorId: null,
      cursor,
      limit: CIRCLE_FEED_CANDIDATES,
      base,
    }) ?? []
    : [];

  const pool = [...circlePosts, ...herPosts].sort((a, b) =>
    compareNewestFirst(a.candidate, b.candidate)
  );
  const candidates = pool.slice(0, CIRCLE_FEED_CANDIDATES);
  const hasMore = pool.length > CIRCLE_FEED_CANDIDATES ||
    circlePosts.length >= CIRCLE_FEED_CANDIDATES;
  const visible = candidates.filter((p) => isVisiblePost(p, deps.config));
  const byKey = new Map(visible.map((p) => [p.candidate.key, p]));
  const ordered = tab === "for_you"
    ? rankCircleForYou(
      visible.map((p) => p.candidate),
      now,
      CIRCLE_FEED_PAGE_SIZE,
      new Set(deps.config.enabledConditionalDomains),
    )
    : visible.map((p) => p.candidate).slice(0, CIRCLE_FEED_PAGE_SIZE);
  const page = ordered.map((c) => byKey.get(c.key)!).filter(Boolean);

  // 這一頁的串：請求內補一點（短的、不用審稿的優先），其餘交給背景。
  const targets = page.map(threadTarget);
  if (deps.generation && targets.length > 0) {
    await fillCircleThreads({
      deps: deps.generation,
      targets,
      now,
      deadlineAt,
    });
  }
  const threads = await threadsFor(
    deps.supabase,
    page.map((p) => p.candidate.key),
  );
  scheduleBackgroundThreads(deps, targets, now);

  const oldest = candidates[candidates.length - 1]?.candidate;
  return {
    body: {
      items: page.map((p) => feedItem(p, threads.get(p.candidate.key), now))
        .filter((item): item is FeedItem => item !== null),
      nextCursor: hasMore && oldest
        ? encodeCircleCursor({ postedAt: oldest.postedAt, key: oldest.key })
        : null,
      trending: tab === "for_you"
        ? circleTrending(visible.map((p) => p.candidate), now)
        : [],
      features: FEATURES,
      serverNow: now.toISOString(),
    },
    status: 200,
  };
}

/** 從貼文鍵找到那一則（生活圈或已抽到的她）；看不到回 null。 */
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
    const posts = await listHerPosts(
      deps.supabase,
      [author.id],
      postDate,
      deps.storagePublicUrlBase,
    );
    if (posts === null) return "error";
    return posts.find((p) => p.candidate.key === key) ?? null;
  }
  const posts = await listCirclePage(deps.supabase, {
    since: postDate,
    until: now,
    topic: null,
    authorId: author.id,
    cursor: null,
    limit: 100,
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

  // 打開串詳情時，缺的那一波同步補（自己的 8 秒死線，6.3）。
  if (deps.generation) {
    await fillCircleThreads({
      deps: deps.generation,
      targets: [threadTarget(post)],
      now,
      deadlineAt: Date.now() +
        (deps.requestDeadlineMs ?? CIRCLE_REQUEST_DEADLINE_MS),
      maxThreads: 1,
    });
  }
  const waves = (await threadsFor(deps.supabase, [post.candidate.key])).get(
    post.candidate.key,
  );
  const item = feedItem(post, waves, now);
  if (!item) return { body: { error: "post_not_found" }, status: 404 };
  return {
    body: {
      post: item,
      comments: circleCommentViews({
        postKey: post.candidate.key,
        waves: waves ?? [],
        postedAt: new Date(post.candidate.postedAt),
        now,
        isViral: post.candidate.viral,
      }),
      features: FEATURES,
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
  const since = addDaysToIsoDate(
    taipeiDay(now),
    -(CIRCLE_FEED_WINDOW_DAYS - 1),
  );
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
    const threads = await threadsFor(
      deps.supabase,
      page.map((p) => p.candidate.key),
    );
    const last = page[page.length - 1]?.candidate;
    return {
      body: {
        profile: card,
        tab,
        items: page.map((p) => feedItem(p, threads.get(p.candidate.key), now))
          .filter((item): item is FeedItem => item !== null),
        nextCursor: visible.length > page.length && last
          ? encodeCircleCursor({ postedAt: last.postedAt, key: last.key })
          : null,
        serverNow: now.toISOString(),
      },
      status: 200,
    };
  }

  // 回覆分頁（不加 migration，Bruce 選定）：讀最近 7 天的串，挑出這位的留言。
  // 她的留言只在她自己的貼文串，所以她的頁面只讀她自己的貼文。
  const herPosts = await listHerPosts(
    deps.supabase,
    kind === "her" ? [authorId] : [...drawn],
    since,
    base,
  );
  const circlePosts: FeedPost[] = [];
  if (kind !== "her") {
    let pageCursor: CircleCursor | null = null;
    for (let page = 0; page < 6; page++) {
      const batch = await listCirclePage(deps.supabase, {
        since,
        until: now,
        topic: null,
        authorId: null,
        cursor: pageCursor,
        limit: 100,
        base,
      });
      if (batch === null) break;
      circlePosts.push(...batch);
      if (batch.length < 100) break;
      const last = batch[batch.length - 1].candidate;
      pageCursor = { postedAt: last.postedAt, key: last.key };
    }
  }
  const posts = [...circlePosts, ...(herPosts ?? [])].filter((p) =>
    isVisiblePost(p, deps.config)
  );
  const threads = await threadsFor(
    deps.supabase,
    posts.map((p) => p.candidate.key),
  );
  const replies: Array<{ comment: CircleCommentView; post: FeedPost }> = [];
  for (const post of posts) {
    const waves = threads.get(post.candidate.key);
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
