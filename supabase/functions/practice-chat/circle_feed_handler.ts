// 生活圈的 mode（PR-4c、PR-7，規格 7.1–7.5、8.1–8.5）：讀取的 `practice_circle_feed`、
// `practice_circle_thread`、`practice_circle_profile`，按讚的 `practice_circle_like`，送出
// 留言的 `practice_circle_reply`，回報、靜音的 `practice_circle_report`，與活動頁的
// `practice_circle_activity`。
//
// - 唯讀＋有界補生成：她的貼文沿用 `practice_moments` 的流程（補位與配圖不變）；生活圈
//   貼文與留言串由 `circle_generate.ts` 補（全域生成的旗標關時完全不補）。
// - 只顯示已抽到的她（D10）：她的貼文只取抽到的；未抽到的她的貼文與個人頁一律 404。
// - 有條件領域沒開的貼文不顯示（爆文除外，D40）；停用的爆文從 feed 隱藏（4A.9）。
// - 缺內容時照樣回已有的，不塞罐頭、不報錯（8.2）。
// - 按讚（PR-7）：`MOMENT_CIRCLE_LIKES_ENABLED` 是 "true" 才讀 `likedByMe`、收按讚、帶
//   `canLike`；關著時回應跟 PR-4c 一樣、完全不碰 M2。按讚只收 7 天內、他看得到的對象（M3 的
//   要求），取消讚不看對象。
// - 留言（PR-7b）：`MOMENT_CIRCLE_REPLIES_ENABLED` 是 "true" 才收 `practice_circle_reply`、
//   單串才帶你的分支（`myBranch`）、貼文才帶 `canReply`；關著時回應跟之前一樣、完全不碰分支。
//   送出時 Edge 決定誰回、回不回、什麼時候出現，跟你的回覆一起交給 M2 同一筆交易寫入。
// - AI 回覆的生成（PR-7c，`circle_reply_gen.ts`）：另有自己的開關
//   `MOMENT_CIRCLE_REPLY_GEN_ENABLED`（留言的旗標也要開，也要設 D27 的每日預算）。開著時，
//   送出後在背景生成那一則、打開串詳情時在背景懶補；回應的內容不變。關著時 AI 列照樣等著（沒有回）。
// - 回報與靜音（PR-7d，`circle_report.ts`）：`MOMENT_CIRCLE_REPORTS_ENABLED` 是 "true"（所有人）或
//   "test"（測試帳號，#260）才收 `practice_circle_report`、讀靜音名單；動態拿掉被靜音帳號與話題的
//   貼文，串裡拿掉被靜音帳號的留言與它給你的回覆，個人頁回 `muted`。關著時回應跟之前一樣：不收回報、
//   不拿靜音名單來過濾（留言開著時為了未讀數與今天的則數還是會讀使用者狀態，見 `readUserState`）。
//   同一個 mode 也讀已靜音清單（PR-7f），App 的「已靜音」頁在那裡一個個取消。
// - 活動頁與個人化（PR-7e，`circle_activity.ts`）：也看留言的旗標。開著時收
//   `practice_circle_activity`（AI 回你、AI 按你讚、已讀）；動態與個人頁的貼文帶你的分支筆數、
//   串預覽優先放你參與的子串，「為你推薦」照你的分支與近 14 天互動過的話題加權；動態第一頁帶活動頁
//   的未讀數，串詳情帶今天的留言額度。這些都是個人化：讀不到或過了 1.5 秒照預設值回，不擋整頁（同
//   讀讚）。關著時回應跟之前一樣、完全不碰這些讀取。
// - 全域生成的輸入只有計畫、名冊與全站共用的貼文內容。AI 回覆你的那一則另外帶你在這一串的
//   回覆路徑（包在不可信的信封裡），她回的時候帶關係階段與 mood；不讀私訊的記憶與逐字稿（12.3）。
// - 新版讀取（「她們的動態」載入優化 PR-3，規格 4.1–4.4）：`MOMENT_CIRCLE_FAST_READ_ENABLED` 開著時，
//   動態與串詳情帶 `readVersion: 2` 就先回已經寫好的內容，補位與補生成改到回應之後在背景做（同樣的
//   工作、上限與順序）；另收兩個純讀取的 mode（`practice_circle_feed_read`、
//   `practice_circle_thread_read`），只讀不生成、不排背景。沒帶版本（舊 App）或開關關著時照舊流程，
//   回應逐位元組不變；開關關著時純讀取的 mode 跟不存在的 mode 一樣回 400 `invalid_mode`。
// - 平行讀取（首頁載入優化規格 v2 第 4.3 節 S1，載入優化 PR-9）：`MOMENT_CIRCLE_PARALLEL_READ_ENABLED`
//   開著時，新版讀取的動態（正式開啟與純讀取先讀已經寫好的那一段）把能一起送的查詢一起送，依序的資料庫
//   往返從 7 輪降到 4 輪；正式開啟有生成時，背景照這一頁補串，生活圈貼文照依序讀的時間點撈，是 5 輪
//   （#226 主審第 1 輪 P1）。讀的查詢、結果與錯誤的判斷順序都跟依序讀一樣；多讀的那批串整批讀不到時，用
//   這一頁的鍵重讀一次（依序讀的那一個查詢，有期限；#227、#228 主審第 1 輪 P1）。讀到一半才寫進去的資料，
//   這一次可能讀不到，重新整理同一頁才看得到（可接受的新鮮度見開啟手冊）。背景重讀、舊流程與串詳情不變。
import {
  CIRCLE_ACTIVITY_PAGE_SIZE,
  circleActivityItems,
  circleActivityNextCursor,
  circleActivitySeenAt,
  encodeCircleActivityCursor,
  parseCircleActivityRequest,
} from "./circle_activity.ts";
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
  CIRCLE_FEED_TOPIC_WINDOW_DAYS,
  CIRCLE_FEED_WINDOW_DAYS,
  CIRCLE_NO_PERSONAL,
  circleAuthorOfKey,
  type CircleAuthorView,
  circleAuthorView,
  type CircleCommentView,
  circleCommentViews,
  type CircleCursor,
  type CircleFeedAuthorKind,
  type CircleFeedCandidate,
  type CircleFeedPersonal,
  type CircleFeedTab,
  circleFeedWindow,
  circleInteractionTopicPlan,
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
  CIRCLE_TIME_BUDGET,
  type CircleGenerationConfig,
  type CircleGenerationDeps,
  type CircleGenerationReport,
  circleRequiredMs,
  type CircleStop,
  circleThreadNeedsReview,
  type CircleThreadTarget,
  fillCirclePosts,
  fillCircleThreads,
  newCircleStop,
} from "./circle_generate.ts";
import {
  CIRCLE_NO_MUTE,
  circleMuteList,
  type CircleMuteState,
  circlePostMuted,
  type CircleReportRequest,
  type CircleReportTarget,
  parseCircleReportRequest,
} from "./circle_report.ts";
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
import {
  type CircleReplyGenerationDeps,
  circleReplyMayNeedFill,
  type CircleReplyThread,
  fillCircleAiReplies,
  generateCircleAiReply,
  newCircleReplyStop,
} from "./circle_reply_gen.ts";
import {
  type CircleHerFillCounts,
  circleOutcomeCounts,
  type CircleRequestTiming,
  type CircleTimedMode,
  type CircleTimer,
  logCircleBackgroundTiming,
  logCircleJobTiming,
  logCircleTiming,
  newCircleTimer,
} from "./circle_timing.ts";
import type { CostFuseSupabaseClient } from "./cost_fuse.ts";
import { logInfo, logWarn } from "./logger.ts";
import {
  handlePracticeMoments,
  type MomentFeedPost,
  type MomentsHandlerDeps,
  type MomentsSupabaseClient,
} from "./moments_handler.ts";
import {
  FEED_WINDOW_DAYS,
  MOMENT_FILL_DEADLINE_MS,
} from "./moments_constants.ts";
import { momentPostedAtFor } from "./moments_time.ts";
import { getPracticeGirlProfile } from "./practice_persona.ts";
import type { TaipeiDayPart } from "./time_context.ts";
import type { CircleLikeTargetKind } from "./circle_user_db_contract.ts";
import {
  type CircleInsertReplyResult,
  type CircleInteraction,
  countCircleLikeToggle,
  countCircleReportAction,
  getCircleUserState,
  insertCircleReport,
  insertCircleUserReply,
  listCircleActivity,
  listCircleBranch,
  listCircleInteractions,
  listCircleLikedKeys,
  listVisibleAiReplyIds,
  markCircleActivitySeen,
  setCircleLike,
  setCircleMute,
} from "./circle_user_store.ts";
import {
  CIRCLE_COMMENT_SUFFIX_RE,
  CIRCLE_HER_THREAD_COLUMNS,
  CIRCLE_NODE_REF_RE,
  circleAiRepliesToday,
  circleBranchJoinedRoots,
  type CircleBranchNodeView,
  type CircleBranchRow,
  circleBranchViews,
  type CircleHerStanding,
  circleHerStandingFromRows,
  circleReplyDailyQuota,
  type CircleReplyPlan,
  circleReplyPlan,
  circleReplyQuotaResetsAt,
  circleReplyResponder,
  type CircleReplyTarget,
  isCirclePostKey,
  parseCircleReplyRequest,
} from "./circle_reply.ts";
import { normalizeTier, type TierName } from "../_shared/quota.ts";

export const CIRCLE_MODES = [
  "practice_circle_feed",
  "practice_circle_thread",
  "practice_circle_profile",
  "practice_circle_like",
  "practice_circle_reply",
  "practice_circle_report",
  "practice_circle_activity",
  // 純讀取（載入優化 PR-3）：只讀已經寫好的，一律不生成、不排背景。新版讀取的開關關著時 handler 不
  // 送進來（走原本的驗證，回 400 invalid_mode）。
  "practice_circle_feed_read",
  "practice_circle_thread_read",
] as const;
export type CircleMode = (typeof CIRCLE_MODES)[number];

export function isCircleMode(value: unknown): value is CircleMode {
  return typeof value === "string" &&
    (CIRCLE_MODES as readonly string[]).includes(value);
}

export type CircleReadMode =
  | "practice_circle_feed_read"
  | "practice_circle_thread_read";

/** 兩個純讀取的 mode（PR-3）：用不同的 mode 名稱，舊版後端只會回錯誤，不會觸發生成（規格 4.1）。 */
export function isCircleReadMode(value: unknown): value is CircleReadMode {
  return value === "practice_circle_feed_read" ||
    value === "practice_circle_thread_read";
}

/** 新版讀取的版本（請求與回應的 `readVersion`）：只認整數 2。 */
export const CIRCLE_READ_VERSION = 2;

/**
 * 補查的等待（回應的 `refreshAfterMs`，規格 4.1）：預估的生成時間多留 1 秒，結果限制在 App 收的
 * 3–12 秒之間。
 */
export const CIRCLE_REFRESH_MARGIN_MS = 1_000;
export const CIRCLE_REFRESH_MIN_MS = 3_000;
export const CIRCLE_REFRESH_MAX_MS = 12_000;

/** 請求內的死線（8.2：總死線 8 秒）；背景補生成另給一段。 */
export const CIRCLE_REQUEST_DEADLINE_MS = 8_000;
export const CIRCLE_BACKGROUND_DEADLINE_MS = 25_000;
/**
 * 讀 likedByMe 的期限（#148 主審 P2）：動態、串詳情、個人頁都要等它；查詢變慢或連線停住時，
 * 過了就取消、記一筆、照預設值回，已經組好的那一頁不被它拖住。正常一次查詢遠低於這個數。
 */
export const CIRCLE_LIKES_READ_DEADLINE_MS = 1_500;
/**
 * 讀靜音名單的期限（PR-7d，同上的先例）：動態、串詳情、個人頁、送出留言與已靜音清單（PR-7f）都要
 * 等它。查詢變慢或連線
 * 停住時，過了就取消、記一筆，回錯誤讓 App 重試（跟讀不到一樣，不回含有被靜音內容的一頁）。
 * `get_practice_circle_user_state` 除了讀那一列，也數活動頁的未讀與今天送了幾則（PR-7e；兩個 COUNT
 * 都在這位使用者 30 天內的留言裡數，未讀那個每一筆 AI 列另外比對靜音名單），正常遠低於這個數。只要
 * 這兩個數、不要靜音名單時（回報與靜音的旗標關著）也用這個期限，過了照預設值回。
 */
export const CIRCLE_MUTE_READ_DEADLINE_MS = 1_500;
/**
 * 個人化讀取的期限（PR-7e，同讀讚的先例）：動態與個人頁的分支筆數、互動話題、活動頁要帶的你的
 * 回覆、串詳情的留言額度要的方案。過了就取消、記一筆、照預設值回（不加權、筆數照 0、不帶額度），
 * 不擋整頁。
 */
export const CIRCLE_PERSONAL_READ_DEADLINE_MS = 1_500;
/**
 * 平行讀取重讀這一頁留言串的期限（#228 主審第 1 輪 P1）：多讀的那批整批讀不到、用這一頁的鍵重讀時，查詢
 * 變慢或連線停住，過了就取消、記一筆、照讀不到回（串當成還沒有），不讓整頁一直等。同讀讚、靜音名單與
 * 個人化的期限。第一次讀留言串（依序讀與平行讀都是）沒有期限，同 main。
 */
export const CIRCLE_THREADS_RETRY_DEADLINE_MS = 1_500;
/**
 * 背景重讀這一頁的整體期限（#219 第 2 項主審第 1 輪 P1）：重讀裡抽卡紀錄、她的貼文與生活圈貼文的查詢
 * 自己沒有期限，卡住時兩段補串都會一直等。過了就取消還沒完成的查詢、記一筆，兩段照原本那一頁補（同
 * main）。正常一次重讀遠低於這個數；有期限的那幾項（靜音、互動、分支與話題）各自最多 1.5 秒。
 */
export const CIRCLE_REREAD_DEADLINE_MS = 5_000;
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
  /**
   * `MOMENT_CIRCLE_REPLIES_ENABLED` 是 "true"：收 `practice_circle_reply`、單串帶你的分支、
   * 貼文帶 `canReply`、`features.replies` 是 true（PR-7b）；也收 `practice_circle_activity`、
   * 動態與個人頁帶你的分支筆數、「為你推薦」加權、動態帶未讀數、串詳情帶額度（PR-7e）。沒給或
   * false 時完全不碰分支、互動清單與活動頁。
   */
  repliesEnabled?: boolean;
  /**
   * `MOMENT_CIRCLE_REPORTS_ENABLED` 是 "true"（所有人）或 "test"（測試帳號，#260）：收
   * `practice_circle_report`（回報、靜音與取消靜音，PR-7f 起也讀已靜音清單）、讀靜音名單來過濾
   * 動態、串與個人頁，`features.reports` 是 true（PR-7d）。沒給或 false 時不收回報、不拿靜音名單
   * 來過濾，回應跟之前一樣（留言開著時還是會讀使用者狀態，見 `readUserState`）。
   */
  reportsEnabled?: boolean;
  /**
   * `MOMENT_CIRCLE_DM_QUOTE_ENABLED` 是 "true"：聊天收 `quotedMomentRef`（PR-9a，handler.ts
   * 的聊天路徑自己查），`features.dmQuote` 是 true，App 才從她的貼文帶引用私訊她。沒給或
   * false 時 `features.dmQuote` 照舊是 false。
   */
  dmQuoteEnabled?: boolean;
  /**
   * AI 回覆的生成（PR-7c）：`MOMENT_CIRCLE_REPLY_GEN_ENABLED` 是 "true"、留言的旗標開著、有
   * DeepSeek、設了 `CIRCLE_DEEPSEEK_DAILY_USD` 才給。null 或沒給：送出照收、AI 列照樣等著，打開
   * 串詳情也不懶補（完全不碰模型與等著的列）。
   */
  replyGeneration?: CircleReplyGenerationDeps | null;
  /**
   * 新版讀取（載入優化 PR-3）：`MOMENT_CIRCLE_FAST_READ_ENABLED` 是 "true"（所有人）或 "test"（測試
   * 帳號）。開著時收兩個純讀取的 mode；動態與串詳情帶 `readVersion: 2` 時先回已經寫好的，補生成改到
   * 回應之後在背景做。沒給或 false 時純讀取的 mode 回 400 `invalid_mode`，帶版本的請求照舊流程，
   * 回應逐位元組不變。
   */
  fastReadEnabled?: boolean;
  /**
   * 新版回應的 `features.feedCache`、`features.feedPrefetch`（App 的短期快取與圖鑑預讀，C 階段）：
   * `MOMENT_CIRCLE_FEED_CACHE`、`MOMENT_CIRCLE_FEED_PREFETCH` 是 "true" 或 "test"（測試帳號）。只出現在
   * 新版讀取的回應裡。
   */
  feedCacheEnabled?: boolean;
  feedPrefetchEnabled?: boolean;
  /**
   * 平行讀取（首頁載入優化規格 v2 第 4.3 節 S1，載入優化 PR-9）：`MOMENT_CIRCLE_PARALLEL_READ_ENABLED` 是
   * "true"（所有人）或 "test"（測試帳號）。只影響新版讀取的動態在前景讀已經寫好的那一段（正式開啟與純讀取）：
   * 能一起送的查詢一起送。同一份資料、讀取途中沒有寫入、每個查詢都讀得到時，回應跟依序讀一模一樣
   * （#228 主審第 1 輪）。正式開啟有生成時，生活圈貼文照依序讀的時間點撈（背景照這一頁補串，#226 主審
   * 第 1 輪 P1）。沒給或 false 時照依序讀；背景重讀、舊流程、串詳情與其他 mode 都不看它。
   */
  parallelReadEnabled?: boolean;
  waitUntil?: (task: Promise<void>) => void;
  /** Storage public URL 前綴（…/object/public/<bucket>），爆文梗圖用。 */
  storagePublicUrlBase?: string;
  /** 測試注入：縮短死線。 */
  requestDeadlineMs?: number;
  backgroundDeadlineMs?: number;
  likesReadDeadlineMs?: number;
  muteReadDeadlineMs?: number;
  personalReadDeadlineMs?: number;
  rereadDeadlineMs?: number;
  threadsRetryDeadlineMs?: number;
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

/**
 * 這位使用者抽到過的她（D10）。讀不到回 null。給了 `signal` 就接到查詢上（背景重讀的整體期限，#219 第 2 項
 * 主審第 1 輪 P1）。
 */
async function drawnProfileIds(
  supabase: CircleHandlerSupabase,
  userId: string,
  signal?: AbortSignal,
): Promise<Set<string> | null> {
  try {
    const query = supabase
      .from("practice_profile_draw_events")
      .select("profile_id")
      .eq("user_id", userId) as unknown as PromiseLike<RpcReply> & {
        abortSignal?: (signal: AbortSignal) => PromiseLike<RpcReply>;
      };
    const { data, error } = await (signal &&
        typeof query.abortSignal === "function"
      ? query.abortSignal(signal)
      : query);
    if (error) return null;
    const ids = new Set<string>();
    for (const row of rowsOf(data)) {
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

/** 給了 `signal` 就接到查詢上（同 `drawnProfileIds`）。 */
async function listHerPosts(
  supabase: CircleHandlerSupabase,
  profileIds: readonly string[],
  since: string,
  base: string | undefined,
  signal?: AbortSignal,
): Promise<FeedPost[] | null> {
  if (profileIds.length === 0) return [];
  const query = supabase.rpc("list_practice_moment_posts", {
    p_profile_ids: [...profileIds],
    p_since: since,
  }) as PromiseLike<RpcReply> & {
    abortSignal?: (signal: AbortSignal) => PromiseLike<RpcReply>;
  };
  const { data, error } = await (signal &&
      typeof query.abortSignal === "function"
    ? query.abortSignal(signal)
    : query);
  if (error) return null;
  return rowsOf(data).map((row) => herPostFromRow(row, base)).filter((
    p,
  ): p is FeedPost => p !== null);
}

type RpcReply = { data: unknown; error: unknown };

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
    /** 給了就接到查詢上（supabase-js 的 `.abortSignal()`），期限到了真的取消（互動話題，PR-7e）。 */
    signal?: AbortSignal;
  },
): Promise<FeedPost[] | null> {
  const query = supabase.rpc("list_practice_circle_posts", {
    p_since: opts.since,
    p_until: opts.until.toISOString(),
    p_topic: opts.topic,
    p_author_id: opts.authorId,
    p_before_posted_at: opts.cursor?.postedAt ?? null,
    p_before_post_key: opts.cursor?.key ?? null,
    p_limit: opts.limit,
  }) as PromiseLike<RpcReply> & {
    abortSignal?: (signal: AbortSignal) => PromiseLike<RpcReply>;
  };
  const { data, error } = await (opts.signal &&
      typeof query.abortSignal === "function"
    ? query.abortSignal(opts.signal)
    : query);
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
  /**
   * 留言的旗標開著才有：這則現在收不收留言（同 `canLike` 的 7 天內；作者被你靜音時是 false）。
   * 關著時沒有這個鍵。
   */
  canReply?: boolean;
  thread: {
    status: "ready" | "pending";
    preview: CircleCommentView[];
    /**
     * 你在這串的分支看得到幾則（你的回覆與 AI 給你的回覆；留言的旗標開著、讀得到才算，動態與個人頁
     * 在 PR-7e 才有）。`counts.replies` 已經加上它。
     */
    myBranchCount: number;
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

/**
 * 一則貼文的對外格式。`branchRows` 是你的分支（留言的旗標開著、讀得到才給；可以是好幾串的列，這裡
 * 只取這一串）：回覆數加上你的分支看得到的筆數，串預覽優先放你參與的子串（8.3）。沒給時跟 PR-7d
 * 一樣（`myBranchCount` 是 0）。
 */
function feedItem(
  post: FeedPost,
  thread: PageThreads,
  now: Date,
  flags: Pick<CircleHandlerDeps, "likesEnabled" | "repliesEnabled">,
  mute: CircleMuteState = CIRCLE_NO_MUTE,
  branchRows: readonly CircleBranchRow[] | null = null,
): FeedItem | null {
  const inWindow = post.postDate >= windowStart(now);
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
    mutedAuthors: mute.authors,
  });
  // 跟串詳情的 `myBranch` 同一套規則：接得上看得到的留言、被靜音帳號給你的不算。
  const myBranch = branchRows && branchRows.length > 0
    ? circleBranchViews({
      postKey: post.candidate.key,
      rows: branchRows,
      commentKeys: new Set(comments.map((c) => c.key)),
      mutedAuthors: mute.authors,
    })
    : [];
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
      replies: comments.length + myBranch.length,
    },
    likedByMe: false,
    ...(flags.likesEnabled === true ? { canLike: inWindow } : {}),
    // 被你靜音的帳號的貼文整串不收留言（PR-7d：它回你也看不到）；取消靜音才能留言。
    ...(flags.repliesEnabled === true
      ? { canReply: inWindow && !mute.authors.has(post.candidate.authorId) }
      : {}),
    thread: {
      status: threadStatusOf(post, waves, thread.states),
      preview: circleThreadPreview(
        comments,
        undefined,
        circleBranchJoinedRoots(comments, myBranch),
      ),
      myBranchCount: myBranch.length,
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
  signal?: AbortSignal,
): Promise<{ waves: Map<string, CircleThreadWave[]>; complete: boolean }> {
  const waves = new Map<string, CircleThreadWave[]>();
  const results = await Promise.all(
    chunksOf(keys, CIRCLE_LIST_THREADS_MAX_KEYS).map((chunk) =>
      listCircleThreads(supabase, chunk, { signal })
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

/**
 * 平行讀取時多讀的那批留言串整批讀不到（#227 第 2 項）：用這一頁的鍵重讀一次，就是依序讀的那一個查詢。
 * 有期限（`CIRCLE_THREADS_RETRY_DEADLINE_MS`，#228 主審第 1 輪 P1）：過了就取消查詢、記一筆、照讀不到回
 * （串當成還沒有），底層不理取消也不再等。只重讀這一次。
 */
async function retryPageThreads(
  deps: CircleHandlerDeps,
  page: readonly FeedPost[],
): Promise<Map<string, CircleThreadWave[]>> {
  const deadlineMs = deps.threadsRetryDeadlineMs ??
    CIRCLE_THREADS_RETRY_DEADLINE_MS;
  const read = await readWithin(
    deadlineMs,
    (signal) =>
      threadsFor(deps.supabase, page.map((p) => p.candidate.key), signal),
  );
  if (read !== "timeout") return read.waves;
  logWarn("practice_circle_threads_retry_timeout", {
    keys: page.length,
    deadlineMs,
  });
  return new Map();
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
  return { waves, states: await threadStatesFor(supabase, posts, waves) };
}

/**
 * 這幾則裡還沒有留言、第一波又該有留言的貼文的串狀態（判斷是不是已經放棄）。讀不到的當成還在等
 * （回 pending）。`waves` 是已經讀到的留言串：依序讀時正好是這幾則；平行讀取（載入優化 PR-9）時是排序前
 * 那最多 20 則一起讀的，比這幾則多，這裡只看這幾則。
 */
async function threadStatesFor(
  supabase: CircleHandlerSupabase,
  posts: readonly FeedPost[],
  waves: ReadonlyMap<string, CircleThreadWave[]>,
): Promise<Map<string, CircleSlotState>> {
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
  return states;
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
 * 回傳有沒有排進背景；補完時記一行計時（同一個請求碼，載入優化 PR-2）。
 */
function scheduleBackgroundThreads(
  deps: CircleHandlerDeps,
  targets: readonly CircleThreadTarget[],
  now: Date,
  stop: CircleStop,
  trace: { rid: string; mode: CircleTimedMode },
): boolean {
  if (!deps.generation || targets.length === 0 || stop.blown) return false;
  const schedule = backgroundScheduler(deps);
  if (!schedule) return false;
  // 補完時那一行的計時（跟請求同一個請求碼）；讀時鐘或寫 log 失敗都不影響補串（P2-1）。
  const timer = newCircleTimer({ rid: trace.rid });
  const task = fillCircleThreads({
    deps: deps.generation,
    targets,
    now,
    deadlineAt: Date.now() +
      (deps.backgroundDeadlineMs ?? CIRCLE_BACKGROUND_DEADLINE_MS),
    stop,
  }).then((report) => {
    logCircleBackgroundTiming({
      timer,
      mode: trace.mode,
      targets: targets.length,
      report,
    });
  }).catch((e) => {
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
    return false;
  }
  return true;
}

/** AI 回覆的懶補（`fillCircleAiReplies`）：排的時候才給生成的依賴與死線。 */
type CircleReplyRun = (
  gen: CircleReplyGenerationDeps,
  deadlineAt: number,
) => Promise<unknown>;

/**
 * AI 回覆的背景生成（7.2）：送出後生成那一則、打開串詳情時懶補，都在回應送出之後做（25 秒）。
 * 生成關著、或沒有排程器（本機測試）就不做；那一則照樣等著，下次打開串詳情再補。回傳有沒有
 * 排進背景（串詳情的計時 log 用）。
 */
function scheduleReplyGeneration(
  deps: CircleHandlerDeps,
  run: (gen: CircleReplyGenerationDeps, deadlineAt: number) => Promise<unknown>,
): boolean {
  const gen = deps.replyGeneration;
  if (!gen) return false;
  const schedule = backgroundScheduler(deps);
  if (!schedule) return false;
  const deadlineAt = (gen.now ?? Date.now)() +
    (deps.backgroundDeadlineMs ?? CIRCLE_BACKGROUND_DEADLINE_MS);
  const task = run(gen, deadlineAt).then(() => undefined).catch((e) => {
    logWarn("practice_circle_reply_gen_failed", {
      error: e instanceof Error ? e.message : String(e),
    });
  });
  try {
    schedule(task);
  } catch (e) {
    logWarn("practice_circle_background_schedule_failed", {
      error: e instanceof Error ? e.message : String(e),
    });
    return false;
  }
  return true;
}

/**
 * 生成 AI 回覆要用的這一串：貼文、熱度（第一波存的，還沒有留言時照算）、看得到的留言、你的
 * 分支。她回的時候才讀關係；送出時已經讀過的同一位就不再讀。
 */
function replyThreadOf(opts: {
  deps: CircleHandlerDeps;
  userId: string;
  post: FeedPost;
  waves: readonly CircleThreadWave[] | undefined;
  comments: readonly CircleCommentView[];
  branch: readonly CircleBranchRow[];
  known?: { herId: string; standing: CircleHerStanding };
}): CircleReplyThread {
  const target = threadTarget(opts.post);
  const known = opts.known;
  return {
    post: target,
    heat: opts.waves?.[0]?.heat ?? circleThreadHeat(target),
    comments: opts.comments,
    branch: opts.branch,
    herStanding: (herId) =>
      known && known.herId === herId
        ? Promise.resolve(known.standing)
        : readHerStanding(opts.deps.supabase, opts.userId, herId),
  };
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

/**
 * 新版讀取（PR-3，規格 4.2 第 2 點）：第一頁也只讀抽到的她近 7 個台北日的貼文、不補位（補位改到背景）。
 * 另外回抽到過幾位，判斷要不要排角色補文。讀不到回 null（同翻頁）。給了 `signal` 就接到兩個查詢上（背景
 * 重讀，#219 第 2 項主審第 1 輪 P1）。
 */
async function herPostsForRead(
  deps: CircleHandlerDeps,
  userId: string,
  since: string,
  signal?: AbortSignal,
): Promise<{ posts: FeedPost[]; drawn: number } | null> {
  const drawn = await drawnProfileIds(deps.supabase, userId, signal);
  const posts = drawn === null ? null : await listHerPosts(
    deps.supabase,
    [...drawn],
    since,
    deps.storagePublicUrlBase,
    signal,
  );
  if (drawn === null || posts === null) {
    // 重讀過了期限被取消的不算讀不到（那一筆記在 `practice_circle_reread_timeout`）。
    if (!signal?.aborted) logWarn("practice_circle_her_posts_unavailable", {});
    return null;
  }
  return { posts, drawn: drawn.size };
}

// ── 主進入點 ───────────────────────────────────────────────────────────────

export interface CircleRequest {
  mode: CircleMode;
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
  /**
   * 計時 log 用（載入優化 PR-2）：handler 在進生活圈之前量的。沒給（直接叫的測試）就只記
   * 生活圈裡的段。
   */
  timing?: CircleRequestTiming;
}

export async function handlePracticeCircle(
  args: CircleRequest,
): Promise<CircleHandlerResult> {
  const timer = newCircleTimer();
  const result = await dispatchCircle(args, timer);
  // 動態與串詳情（含兩個純讀取的 mode）每個請求記一行計時（錯誤與提早回的也記）；其他 mode 不記。
  // 寫不出來不影響回應（logCircleTiming 自己接住，P2-1）。
  const timed = timedModeOf(args.mode);
  if (timed !== null) {
    logCircleTiming({
      timer,
      mode: timed,
      status: result.status,
      timing: args.timing,
    });
  }
  return result;
}

function timedModeOf(mode: CircleMode): CircleTimedMode | null {
  switch (mode) {
    case "practice_circle_feed":
      return "feed";
    case "practice_circle_thread":
      return "thread";
    case "practice_circle_feed_read":
      return "feed_read";
    case "practice_circle_thread_read":
      return "thread_read";
    default:
      return null;
  }
}

async function dispatchCircle(
  args: CircleRequest,
  timer: CircleTimer,
): Promise<CircleHandlerResult> {
  try {
    // 動態與串詳情：先看這次怎麼讀（舊流程、帶版本的正式開啟、純讀取）。純讀取的 mode 在這裡明確
    // 處理，不會落到最後的個人頁（規格 4.1）。
    if (
      args.mode === "practice_circle_feed" ||
      args.mode === "practice_circle_feed_read"
    ) {
      const plan = readPlanOf(args);
      return typeof plan === "string"
        ? await feedEntry({ ...args, timer }, plan)
        : plan;
    }
    if (
      args.mode === "practice_circle_thread" ||
      args.mode === "practice_circle_thread_read"
    ) {
      const plan = readPlanOf(args);
      return typeof plan === "string"
        ? await threadEntry({ ...args, timer }, plan)
        : plan;
    }
    if (args.mode === "practice_circle_like") return await like(args);
    if (args.mode === "practice_circle_reply") return await reply(args);
    if (args.mode === "practice_circle_report") return await report(args);
    if (args.mode === "practice_circle_activity") return await activity(args);
    return await profile(args);
  } catch (e) {
    logWarn("practice_circle_unexpected", {
      mode: args.mode,
      error: e instanceof Error ? e.message : String(e),
    });
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
}

/**
 * 旗標關著時跟 PR-4c 逐位元組一樣（13.3）：`replies` 是 false、不多出 `likes`、`reports` 這兩個鍵。
 * 留言的旗標開著時 `replies` 是 true（鍵的位置不變）；按讚的開著才加 `likes: true`，回報與靜音的
 * 開著才加 `reports: true`。
 */
function featuresOf(deps: CircleHandlerDeps) {
  const base = {
    circle: true,
    replies: deps.repliesEnabled === true,
    dmQuote: deps.dmQuoteEnabled === true,
  };
  const withLikes = deps.likesEnabled === true ? { ...base, likes: true } : base;
  return deps.reportsEnabled === true
    ? { ...withLikes, reports: true }
    : withLikes;
}

// ── 新版讀取（「她們的動態」載入優化 PR-3，規格 4.1–4.4）──────────────────────

/** 這個請求怎麼讀：舊流程（沒帶版本）、帶版本的正式開啟、純讀取。 */
type CircleReadPlan = "legacy" | "open" | "pure";

/**
 * - 純讀取的 mode：新版讀取的開關關著時回 400 `invalid_mode`（第二道防線：handler 在開關關著時不會送
 *   進來，走原本的驗證，回一樣的錯誤）；`readVersion` 不是整數 2 時回 400 `invalid_read_version`，不改走
 *   會生成內容的一般開啟（規格 4.1、9）。
 * - 動態與串詳情：開關開著、帶 `readVersion: 2` 才是新版；沒帶版本（舊 App）、帶別的值或開關關著都照
 *   舊流程，回應逐位元組不變。
 */
function readPlanOf(args: {
  mode: CircleMode;
  body: Record<string, unknown>;
  deps: CircleHandlerDeps;
}): CircleReadPlan | CircleHandlerResult {
  const versioned = args.body.readVersion === CIRCLE_READ_VERSION;
  if (isCircleReadMode(args.mode)) {
    if (args.deps.fastReadEnabled !== true) {
      return { body: { error: "invalid_mode" }, status: 400 };
    }
    return versioned
      ? "pure"
      : { body: { error: "invalid_read_version" }, status: 400 };
  }
  return args.deps.fastReadEnabled === true && versioned ? "open" : "legacy";
}

/** 讀的路上用不到她的貼文補位：沒有金鑰、配圖、清理與排程器，走錯分支也不會補、不會生圖。 */
const CIRCLE_READ_ONLY_MOMENTS: MomentsHandlerDeps = {
  apiKey: "",
  callDeepSeek: () => Promise.reject(new Error("practice_circle_read_only")),
};

/**
 * 新版讀取的「讀」只拿查詢要的依賴（規格 4.2 第 5 點、4.4 最後一點）。每個欄位都在這裡明寫要不要（新增
 * 欄位時這裡不寫就編譯不過）：全域生成、她的貼文補位（連同配圖、清理與它們的排程）一律拿掉；AI 回覆
 * 的懶補只有正式開啟單篇時留著（`replyFill`，同舊流程在回應之後的背景做）。補生成由呼叫端讀完之後
 * 另外排進背景（`scheduleFeedJob`、`scheduleThreadJob`）。
 */
function readDepsOf(
  deps: CircleHandlerDeps,
  opts: { replyFill: boolean },
): CircleHandlerDeps {
  const read: {
    [K in keyof Required<CircleHandlerDeps>]: CircleHandlerDeps[K];
  } = {
    supabase: deps.supabase,
    moments: {
      deps: CIRCLE_READ_ONLY_MOMENTS,
      isTestAccount: deps.moments.isTestAccount,
    },
    generation: null,
    config: deps.config,
    likesEnabled: deps.likesEnabled,
    repliesEnabled: deps.repliesEnabled,
    reportsEnabled: deps.reportsEnabled,
    dmQuoteEnabled: deps.dmQuoteEnabled,
    replyGeneration: opts.replyFill ? deps.replyGeneration : null,
    fastReadEnabled: deps.fastReadEnabled,
    feedCacheEnabled: deps.feedCacheEnabled,
    feedPrefetchEnabled: deps.feedPrefetchEnabled,
    // 只有前景那一次讀看它（`feed` 裡排除背景重讀）。
    parallelReadEnabled: deps.parallelReadEnabled,
    waitUntil: opts.replyFill ? deps.waitUntil : undefined,
    storagePublicUrlBase: deps.storagePublicUrlBase,
    requestDeadlineMs: undefined,
    backgroundDeadlineMs: opts.replyFill
      ? deps.backgroundDeadlineMs
      : undefined,
    likesReadDeadlineMs: deps.likesReadDeadlineMs,
    muteReadDeadlineMs: deps.muteReadDeadlineMs,
    personalReadDeadlineMs: deps.personalReadDeadlineMs,
    // 重讀的期限由排背景的那一份依賴決定（`rereadThreadTargets`），讀的路上用不到。
    rereadDeadlineMs: undefined,
    // 平行讀取重讀這一頁留言串的期限：只有讀的路上用得到（#228 主審第 1 輪 P1）。
    threadsRetryDeadlineMs: deps.threadsRetryDeadlineMs,
  };
  return read;
}

/**
 * 新版讀取的回應（規格 4.1）：原本的格式不變，`features` 多 `feedCache`、`feedPrefetch` 兩個開關，最外層
 * 多 `readVersion` 與（有排背景補文時才有的）`refreshAfterMs`。只包 200；錯誤照原樣回。
 */
function v2Result(
  deps: CircleHandlerDeps,
  result: CircleHandlerResult,
  refreshAfterMs: number | null,
): CircleHandlerResult {
  if (result.status !== 200) {
    return { body: result.body, status: result.status };
  }
  const body = result.body as Record<string, unknown>;
  return {
    body: {
      ...body,
      features: {
        ...(body.features as Record<string, unknown>),
        feedCache: deps.feedCacheEnabled === true,
        feedPrefetch: deps.feedPrefetchEnabled === true,
      },
      readVersion: CIRCLE_READ_VERSION,
      ...(refreshAfterMs !== null ? { refreshAfterMs } : {}),
    },
    status: 200,
  };
}

function clampRefresh(ms: number): number {
  return Math.min(
    CIRCLE_REFRESH_MAX_MS,
    Math.max(CIRCLE_REFRESH_MIN_MS, Math.round(ms)),
  );
}

/**
 * 單篇還在等第一波留言（`pending`）、已經排進背景補串時，大約多久補完（規格 4.1）：認領那一串前要剩的
 * 時間（生成＋每則＋要審稿的再加審稿，同 `fillCircleThreads`）多留 1 秒。熱度 0、2 則是 4,600；熱度 2、
 * 6 則是 8,800；爆文 16 則是 11,800。只用記憶體裡有的資料，不多查資料庫。
 */
export function circleThreadRefreshAfterMs(target: CircleThreadTarget): number {
  const heat = circleThreadHeat(target);
  return clampRefresh(
    circleRequiredMs(CIRCLE_TIME_BUDGET, {
      comments: circleThreadWaveSize(target, heat, 0),
      needsReview: circleThreadNeedsReview(heat),
    }) + CIRCLE_REFRESH_MARGIN_MS,
  );
}

/**
 * 動態第一頁是空的、已經排進背景補文時（規格 4.1）：生活圈貼文（以要審稿的算）是 3,000＋3,000＋1,000＝
 * 7,000，角色補文是她的補位死線 8,000＋1,000＝9,000，兩種都排取大的。都沒排回 null。
 */
export function circleFeedRefreshAfterMs(
  opts: { posts: boolean; her: boolean },
): number | null {
  const waits = [
    ...(opts.posts
      ? [circleRequiredMs(CIRCLE_TIME_BUDGET, { needsReview: true })]
      : []),
    ...(opts.her ? [MOMENT_FILL_DEADLINE_MS] : []),
  ];
  return waits.length > 0
    ? clampRefresh(Math.max(...waits) + CIRCLE_REFRESH_MARGIN_MS)
    : null;
}

/**
 * 新版讀取的背景工作（規格 4.4）：先確定排得進背景（有排程器、排進去沒有丟例外）才開始做；排不進就不
 * 做、記一筆，不退回請求內同步等。工作自己接住錯誤：背景失敗不改已經送出的回應。回傳有沒有排進去。
 */
function scheduleCircleJob(
  deps: CircleHandlerDeps,
  job: "feed" | "thread",
  work: () => Promise<void>,
): boolean {
  const schedule = backgroundScheduler(deps);
  if (!schedule) {
    logWarn("practice_circle_background_unavailable", { job });
    return false;
  }
  let done: () => void = () => {};
  const task = new Promise<void>((resolve) => {
    done = resolve;
  });
  try {
    schedule(task);
  } catch (e) {
    logWarn("practice_circle_background_schedule_failed", {
      error: e instanceof Error ? e.message : String(e),
    });
    return false;
  }
  // 排進去了才開始做（下一個 microtask）。
  Promise.resolve().then(work).catch((e) => {
    warnInBackground("practice_circle_background_job_failed", {
      job,
      error: e instanceof Error ? e.message : String(e),
    });
  }).finally(done);
  return true;
}

/**
 * 背景工作裡記一筆警告：寫不出來（`console.warn` 丟例外）就算了，不讓背景工作留下沒接住的拒絕
 * （#214 主審第 1 輪 P2，同 `circle_timing.ts` 的 `timingLogFailed`）。
 */
function warnInBackground(event: string, data: Record<string, unknown>): void {
  try {
    logWarn(event, data);
  } catch {
    // 只是記錄：寫不出來也不影響背景工作。
  }
}

/** 背景裡的一步：丟例外只記一筆、回 undefined，不擋同一個工作裡的其他步。 */
async function jobStep<T>(
  step: "herFill" | "postFill" | "threadFill" | "reread" | "threadFill2",
  work: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await work();
  } catch (e) {
    warnInBackground("practice_circle_background_step_failed", {
      step,
      error: e instanceof Error ? e.message : String(e),
    });
    return undefined;
  }
}

/**
 * `work` 在 `at` 之前做完就回它的結果，沒做完回 undefined。不取消它，之後照樣可以等它。已經做完的一定回
 * 結果，`at` 已經過了也一樣。`work` 不能丟例外（背景裡傳 `jobStep` 的結果）。
 */
async function settledBy<T>(
  work: Promise<T>,
  at: number,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), Math.max(0, at - Date.now()));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 角色補文：沿用 `practice_moments`（時段、保底、使用量限制、配圖接手、清理與測試帳號的判斷都不變；
 * 配圖與清理也在它自己的背景排程裡），回的貼文不用，下一次讀取才看得到。
 */
async function herFill(
  deps: CircleHandlerDeps,
  userId: string,
  now: Date,
): Promise<CircleHerFillCounts> {
  const result = await handlePracticeMoments({
    supabase: deps.supabase,
    userId,
    now,
    isTestAccount: deps.moments.isTestAccount,
    deps: deps.moments.deps,
  });
  if (result.status !== 200) {
    logWarn("practice_circle_moments_unavailable", { status: result.status });
  }
  const body = result.body as
    | { generatedCount?: unknown; pendingCount?: unknown }
    | null;
  const count = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0
      ? value
      : 0;
  return {
    status: result.status,
    generated: count(body?.generatedCount),
    pending: count(body?.pendingCount),
  };
}

/** 正式開啟動態要排進背景的工作。 */
interface CircleFeedJob {
  /** 她的貼文補位：沒有篩話題的第一頁、抽到過她（同舊流程第一頁的 `herPostsWithFill`）。 */
  herFill: boolean;
  /** 生活圈貼文的補生成：「為你推薦」（同舊流程，翻頁也補）。全域生成關著時不補。 */
  postFill: boolean;
  /** 這一頁的串。全域生成關著時不補。 */
  targets: readonly CircleThreadTarget[];
  /**
   * 重讀這一頁、拿這一頁的串（同純讀取，只有查詢的依賴）；讀不到或過了 `rereadDeadlineMs` 回 null（#219
   * 第 2 項主審第 1 輪 P1）。只有沒有游標的第一頁才給：
   * 新貼文多半比游標新，不在翻頁的那一頁（少數補得晚、時刻比游標早的，下一次正式開啟讀到它那一頁時
   * 再補）。沒給時兩段都照 `targets`。
   */
  reread: (() => Promise<readonly CircleThreadTarget[] | null>) | null;
}

/** 這次寫進了幾則新貼文：她的補文、生成好的生活圈貼文與發出去的爆文。 */
function newPostCount(
  her: CircleHerFillCounts | undefined,
  posts: CircleGenerationReport | undefined,
): number {
  const circle =
    posts?.outcomes.filter((o) =>
      o.outcome === "committed" || o.outcome === "viral_published"
    ).length ?? 0;
  return (her?.generated ?? 0) + circle;
}

/**
 * 正式開啟動態的背景工作（規格 4.4）：工作與上限都跟舊流程一樣，只是改到回應之後。三批生成共用一個停止
 * 狀態；做完記一行計時（跟請求同一個請求碼）。回傳有沒有排進背景。
 * - 角色補文與生活圈貼文平行（第一段的期限 `requestDeadlineMs`，8 秒）。
 * - 第一段補這一頁的串，最多 4 串。補串的期限從生活圈貼文做完那一刻起算，等角色補文與重讀的時間都往後延：
 *   補串可用的時間跟 main 一樣（main 在生活圈貼文做完就補串；#219 第 2 項主審第 1 輪 P2）。角色補文最多
 *   等到第一段原本的期限，還沒好就先不算她的新貼文，她晚寫進的貼文下一次打開再補（同 main）。
 * - 第二段（`backgroundDeadlineMs`，25 秒）等角色補文也做完，再補最多 4 串，同舊流程的背景補串，沒有超支
 *   才做。
 *
 * 寫進了新貼文時先重讀這一頁（`reread`），兩段的串都從重讀的這一頁挑，跟舊流程一樣：舊流程先補貼文、
 * 再讀這一頁才挑串，新貼文的第一波在同一次打開補，第一段放不下的長串留給第二段（#219 第 2 項）。只用回應
 * 前讀的那一頁，新貼文要等下一次正式開啟才補；只有第二段改用重讀的這一頁，新貼文會佔掉第二段、把長串
 * 擠到下一次（預審 P2-1）。重讀最多等 `rereadDeadlineMs`；讀不到、出錯或過了期限就照原本那一頁（主審第 1 輪
 * P1）。被新貼文擠出第一頁的舊貼文這次不補，跟舊流程一樣（舊流程補完貼文才讀這一頁，它們在第二頁），之後
 * 讀到它們那一頁的正式開啟再補。
 */
function scheduleFeedJob(
  deps: CircleHandlerDeps,
  opts: { userId: string; now: Date; job: CircleFeedJob; rid: string },
): boolean {
  const { userId, now, job } = opts;
  const generation = deps.generation;
  const postFill = job.postFill && generation !== null;
  const targets = generation !== null ? job.targets : [];
  if (!job.herFill && !postFill && targets.length === 0) return false;
  const timer = newCircleTimer({ rid: opts.rid });
  return scheduleCircleJob(deps, "feed", async () => {
    const stop = newCircleStop();
    const deadlineAt = Date.now() +
      (deps.requestDeadlineMs ?? CIRCLE_REQUEST_DEADLINE_MS);
    const herWork: Promise<CircleHerFillCounts | undefined> = job.herFill
      ? jobStep(
        "herFill",
        () => timer.time("herFill", () => herFill(deps, userId, now)),
      )
      : Promise.resolve(undefined);
    const posts = postFill && generation
      ? await jobStep("postFill", () =>
        timer.time(
          "postFill",
          () => fillCirclePosts({ deps: generation, now, deadlineAt, stop }),
        ))
      : undefined;
    // main 在這一刻開始補第一段的串。
    const postsDoneAt = Date.now();
    // 角色補文最多等到第一段原本的期限（#219 第 2 項主審第 1 輪 P2）；還沒好就先不算她的新貼文。
    const herEarly = await settledBy(herWork, deadlineAt);
    const reread = job.reread;
    const fresh = generation && reread && !stop.blown &&
        newPostCount(herEarly, posts) > 0
      ? await jobStep("reread", () => timer.time("reread", reread))
      : undefined;
    // 等角色補文與重讀的時間都不算在第一段的 8 秒裡（主審第 1 輪 P2、預審第 2 輪 P2）：期限從生活圈貼文
    // 做完那一刻起算，第一段補串可用的時間跟 main 一樣，上限照舊每段 4 串。不延的話，她的補文或重讀慢時
    // 第一段放不下串，同一次打開補得比 main 少。
    const threadsDeadlineAt = deadlineAt + (Date.now() - postsDoneAt);
    const page = fresh ?? targets;
    const threads = generation && page.length > 0
      ? await jobStep(
        "threadFill",
        () =>
          timer.time("threadFill", () =>
            fillCircleThreads({
              deps: generation,
              targets: page,
              now,
              deadlineAt: threadsDeadlineAt,
              stop,
            })),
      )
      : undefined;
    // 第二段照 main 等角色補文做完。她過了第一段期限才寫進的貼文不重讀，下一次打開再補（同 main）。
    const her = await herWork;
    const threads2 = generation && page.length > 0 && !stop.blown
      ? await jobStep(
        "threadFill2",
        () =>
          timer.time("threadFill2", () =>
            fillCircleThreads({
              deps: generation,
              targets: page,
              now,
              deadlineAt: Date.now() +
                (deps.backgroundDeadlineMs ?? CIRCLE_BACKGROUND_DEADLINE_MS),
              stop,
            })),
      )
      : undefined;
    logCircleJobTiming({
      timer,
      mode: "feed",
      targets: targets.length,
      ...(fresh
        ? {
          newTargets: fresh.filter((t) =>
            !targets.some((o) => o.postKey === t.postKey)
          ).length,
        }
        : {}),
      her,
      posts,
      threads,
      threads2,
      fuseBlown: stop.blown || anyFuseBlown(posts, threads, threads2),
    });
  });
}

/**
 * 正式開啟單篇的背景補串（規格 4.4）：只傳這一篇，自然最多 1 串，直接給 25 秒（`backgroundDeadlineMs`）。
 * 有 AI 回覆要懶補時排在同一個工作裡、補串做完之後（`replyFill`，#214 主審第 1 輪 P1）：兩邊查的是同一份
 * 每日帳本，同時跑會一起看到「還有預算」而多叫一次模型；舊流程也是請求內補完串、記了帳才排懶補。
 * 懶補自己再給 25 秒。補串那一步出錯就不補回覆（帳不一定記到了），下次打開再補。回傳有沒有排進背景。
 */
function scheduleThreadJob(
  deps: CircleHandlerDeps,
  opts: {
    target: CircleThreadTarget;
    now: Date;
    rid: string;
    replyFill: CircleReplyRun | null;
  },
): boolean {
  const generation = deps.generation;
  if (!generation) return false;
  const timer = newCircleTimer({ rid: opts.rid });
  return scheduleCircleJob(deps, "thread", async () => {
    const stop = newCircleStop();
    const threads = await jobStep(
      "threadFill",
      () =>
        timer.time("threadFill", () =>
          fillCircleThreads({
            deps: generation,
            targets: [opts.target],
            now: opts.now,
            deadlineAt: Date.now() +
              (deps.backgroundDeadlineMs ?? CIRCLE_BACKGROUND_DEADLINE_MS),
            stop,
          })),
    );
    logCircleJobTiming({
      timer,
      mode: "thread",
      targets: 1,
      threads,
      fuseBlown: stop.blown || anyFuseBlown(threads),
    });
    const gen = deps.replyGeneration;
    if (opts.replyFill === null || !gen || threads === undefined) return;
    try {
      const deadlineAt = (gen.now ?? Date.now)() +
        (deps.backgroundDeadlineMs ?? CIRCLE_BACKGROUND_DEADLINE_MS);
      await opts.replyFill(gen, deadlineAt);
    } catch (e) {
      warnInBackground("practice_circle_reply_gen_failed", {
        error: e instanceof Error ? e.message : String(e),
      });
    }
  });
}

function anyFuseBlown(
  ...reports: ReadonlyArray<CircleGenerationReport | undefined>
): boolean {
  return reports.some((report) => report?.fuseBlown === true);
}

type CircleReadArgs = CircleRequest & { timer: CircleTimer };

/**
 * 背景重讀這一頁（`CircleFeedJob.reread`）：跟純讀取用同一份只有查詢的依賴、同一段讀的程式與同一個
 * `now`，拿這一頁的串；讀不到回 null。這次讀的各段不記 log（另建一個計時器），背景那一行記重讀的毫秒。
 * 排好這一頁就回，串預覽與按讚不讀（`pageOnly`）。整次最多等 `rereadDeadlineMs`（#219 第 2 項主審第 1 輪
 * P1）：過了就取消還沒完成的查詢、記一筆、回 null，兩段照原本那一頁補；之後才回來的結果沒有人用。
 */
async function rereadThreadTargets(
  args: CircleReadArgs,
): Promise<CircleThreadTarget[] | null> {
  const deadlineMs = args.deps.rereadDeadlineMs ?? CIRCLE_REREAD_DEADLINE_MS;
  const outcome = await readWithin(deadlineMs, (signal) =>
    feed({
      ...args,
      deps: readDepsOf(args.deps, { replyFill: false }),
      timer: newCircleTimer({ rid: args.timer.rid }),
      readOnly: true,
      pageOnly: true,
      signal,
    }));
  if (outcome === "timeout") {
    warnInBackground("practice_circle_reread_timeout", { deadlineMs });
    return null;
  }
  return outcome.status === 200 && outcome.read
    ? outcome.read.page.map(threadTarget)
    : null;
}

/**
 * 動態（規格 4.2）：舊流程照舊。新版先用只有查詢的依賴讀已經寫好的內容（她的貼文第一頁也不補位）；
 * 正式開啟再把同樣的工作排進背景，第一頁確實是空的、排了補文時帶補查的等待。純讀取只讀。
 */
async function feedEntry(
  args: CircleReadArgs,
  plan: CircleReadPlan,
): Promise<CircleHandlerResult> {
  if (plan === "legacy") {
    const legacy = await feed(args);
    return { body: legacy.body, status: legacy.status };
  }
  const { deps, timer } = args;
  timer.note({ readVersion: CIRCLE_READ_VERSION });
  const outcome = await feed({
    ...args,
    deps: readDepsOf(deps, { replyFill: false }),
    readOnly: true,
    // 平行讀取時生活圈貼文要不要提早撈（#226 主審第 1 輪 P1）：正式開啟有生成時，背景照這一頁補串（會叫
    // 模型，見下面的 `targets`），這一頁要跟依序讀同一個時間點撈，不提早。純讀取不排背景、沒有生成的正式
    // 開啟不補串，照樣提早。
    earlyCandidates: plan === "pure" || !deps.generation,
  });
  if (outcome.status !== 200 || !outcome.read || plan === "pure") {
    return v2Result(deps, outcome, null);
  }
  const { tab, cursor, topic } = parseFeedRequest(args.body);
  const generation = deps.generation;
  const job: CircleFeedJob = {
    herFill: topic === null && cursor === null && (outcome.read.drawn ?? 0) > 0,
    postFill: tab === "for_you" && generation !== null,
    targets: generation ? outcome.read.page.map(threadTarget) : [],
    reread: generation && cursor === null
      ? () => rereadThreadTargets(args)
      : null,
  };
  const background = scheduleFeedJob(deps, {
    userId: args.userId,
    now: args.now,
    job,
    rid: timer.rid,
  });
  timer.note({ background });
  // 第 5 節：第一頁確實沒有內容（沒有可顯示的、沒有下一頁、也不是全部被靜音）而且排了補文，才帶補查
  // 的等待。篩了話題或「追蹤中」還沒抽到她（沒排角色補文）時不帶。
  const page = outcome.body as { items: unknown[]; nextCursor: unknown };
  const refreshAfterMs = background && cursor === null && topic === null &&
      page.items.length === 0 && page.nextCursor === null &&
      !outcome.read.anyVisible
    ? circleFeedRefreshAfterMs({ posts: job.postFill, her: job.herFill })
    : null;
  if (refreshAfterMs !== null) timer.note({ refreshAfterMs });
  return v2Result(deps, outcome, refreshAfterMs);
}

/**
 * 串詳情（規格 4.3）：舊流程照舊。新版先用只有查詢的依賴讀；正式開啟再把這一篇的補串排進背景（只限
 * 7 天內，同舊流程），還在等第一波留言時帶補查的等待。AI 回覆的懶補只在正式開啟時排（同舊流程）。純讀取
 * 只讀，連 AI 回覆的懶補都不排。
 */
async function threadEntry(
  args: CircleReadArgs,
  plan: CircleReadPlan,
): Promise<CircleHandlerResult> {
  if (plan === "legacy") {
    const legacy = await thread(args);
    return { body: legacy.body, status: legacy.status };
  }
  const { deps, timer, now } = args;
  timer.note({ readVersion: CIRCLE_READ_VERSION });
  const outcome = await thread({
    ...args,
    deps: readDepsOf(deps, { replyFill: plan === "open" }),
    deferReplyFill: true,
  });
  if (outcome.status !== 200 || !outcome.post || plan === "pure") {
    return v2Result(deps, outcome, null);
  }
  const post = outcome.post;
  const target = threadTarget(post);
  const replyFill = outcome.replyFill ?? null;
  let background = false;
  if (deps.generation && post.postDate >= windowStart(now)) {
    // AI 回覆的懶補排在同一個背景工作裡、這一篇的補串之後（#214 主審第 1 輪 P1）。
    background = scheduleThreadJob(deps, {
      target,
      now,
      rid: timer.rid,
      replyFill,
    });
    if (replyFill !== null) timer.note({ replyFill: background });
  } else if (replyFill !== null) {
    // 全域生成關著：沒有補串，懶補照舊流程自己排。
    timer.note({ replyFill: scheduleReplyGeneration(deps, replyFill) });
  }
  timer.note({ background });
  const item = (outcome.body as { post: FeedItem }).post;
  const refreshAfterMs = background && item.thread.status === "pending"
    ? circleThreadRefreshAfterMs(target)
    : null;
  if (refreshAfterMs !== null) timer.note({ refreshAfterMs });
  return v2Result(deps, outcome, refreshAfterMs);
}

/** 使用者狀態裡這次要用的部分（`readUserState`）。 */
interface CircleUserView {
  /** 靜音名單；回報與靜音的旗標關著時是空的。 */
  mute: CircleMuteState;
  /** 活動頁的未讀數（不算被靜音的帳號）；沒要、留言的旗標關著或讀不到時是 null。 */
  unreadActivity: number | null;
  /** 今天（台北日）已經送了幾則；同上。 */
  repliesToday: number | null;
}

const CIRCLE_NO_USER_VIEW: CircleUserView = {
  mute: CIRCLE_NO_MUTE,
  unreadActivity: null,
  repliesToday: null,
};

/**
 * 使用者狀態（M2 的 `get_practice_circle_user_state`，一次讀）：靜音名單（8.3，PR-7d，回報與靜音的
 * 旗標開著才要）與活動頁的未讀數、今天送了幾則（PR-7e，`counts` 而且留言的旗標開著才要）。都不要
 * 時不讀、完全不碰 M2。
 * - 要靜音名單時讀不到或過了期限（`CIRCLE_MUTE_READ_DEADLINE_MS`）回 null：呼叫端回錯誤讓 App 重試，
 *   不回含有被靜音內容的一頁（使用者明確說過不想看）。
 * - 只要那兩個數時讀不到照預設值回（null＝不知道，回應就不帶），不擋整頁（個人化，同讀讚）。
 */
async function readUserState(
  deps: CircleHandlerDeps,
  userId: string,
  opts: { counts: boolean } = { counts: false },
): Promise<CircleUserView | null> {
  const needMute = deps.reportsEnabled === true;
  const needCounts = opts.counts && deps.repliesEnabled === true;
  if (!needMute && !needCounts) return CIRCLE_NO_USER_VIEW;
  const deadlineMs = deps.muteReadDeadlineMs ?? CIRCLE_MUTE_READ_DEADLINE_MS;
  const state = await readWithin(
    deadlineMs,
    (signal) => getCircleUserState(deps.supabase, userId, { signal }),
  );
  if (state === "timeout" || state === null) {
    const timedOut = state === "timeout";
    if (needMute) {
      if (timedOut) logWarn("practice_circle_mute_timeout", { deadlineMs });
      else logWarn("practice_circle_mute_unavailable", {});
      return null;
    }
    if (timedOut) {
      logWarn("practice_circle_user_state_timeout", { deadlineMs });
    } else logWarn("practice_circle_user_state_unavailable", {});
    return CIRCLE_NO_USER_VIEW;
  }
  return {
    mute: needMute ? state.mute : CIRCLE_NO_MUTE,
    unreadActivity: needCounts ? state.unreadActivity : null,
    repliesToday: needCounts ? state.repliesToday : null,
  };
}

/** 只要靜音名單（個人頁、送出留言、已靜音清單）：同 `readUserState`，讀不到回 null。 */
async function readMute(
  deps: CircleHandlerDeps,
  userId: string,
): Promise<CircleMuteState | null> {
  return (await readUserState(deps, userId))?.mute ?? null;
}

/**
 * 個人化讀取（PR-7e）：在 `CIRCLE_PERSONAL_READ_DEADLINE_MS` 內等它，過了就取消。讀不到或過了期限
 * 記一筆（`{event}_unavailable`／`{event}_timeout`）、回 null，呼叫端照預設值回。讀取丟例外也當成
 * 讀不到（不讓個人化把整頁變成 500）。
 */
async function readPersonal<T>(
  deps: CircleHandlerDeps,
  event: string,
  read: (signal: AbortSignal) => Promise<T | null>,
): Promise<T | null> {
  const deadlineMs = deps.personalReadDeadlineMs ??
    CIRCLE_PERSONAL_READ_DEADLINE_MS;
  let result: T | null | "timeout";
  try {
    result = await readWithin(deadlineMs, read);
  } catch {
    result = null;
  }
  if (result === "timeout") {
    logWarn(`${event}_timeout`, { deadlineMs });
    return null;
  }
  if (result === null) logWarn(`${event}_unavailable`, {});
  return result;
}

/** 你在這幾串的分支（動態與個人頁的分支筆數、加權）；讀不到回 null，照沒有分支回。 */
function readPageBranches(
  deps: CircleHandlerDeps,
  userId: string,
  posts: readonly FeedPost[],
): Promise<CircleBranchRow[] | null> {
  if (deps.repliesEnabled !== true || posts.length === 0) {
    return Promise.resolve(null);
  }
  return readPersonal(
    deps,
    "practice_circle_branch_counts",
    (signal) =>
      listCircleBranch(
        deps.supabase,
        userId,
        posts.map((p) => p.candidate.key),
        { signal },
      ),
  );
}

/**
 * 在期限內等一個讀取；過了期限就取消它（supabase-js 會中斷請求），回 "timeout"。讀取先回來時
 * 清掉計時器，不留下掛著的 timer。
 */
async function readWithin<T>(
  deadlineMs: number,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T | "timeout"> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, Math.max(1, deadlineMs));
  });
  try {
    return await Promise.race([read(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 按讚的旗標開著時，把這位使用者按過讚的貼文與留言（含分支裡 AI 給他的回覆）標上
 * `likedByMe`，讚數加上他自己那一個（模擬的讚數不含他；不加的話他按讚之後重整，數字會倒退
 * 一格）。讀不到就照預設值回，不擋整頁（按讚是個人化，不是內容）。
 */
async function markLiked(
  deps: CircleHandlerDeps,
  userId: string,
  posts: LikeablePosts,
  comments: LikeableComments,
): Promise<void> {
  const liked = await readLikedKeys(deps, userId, likeKeysOf(posts, comments));
  if (liked !== null) applyLiked(posts, comments, liked);
}

type LikeablePosts = ReadonlyArray<
  { key: string; likedByMe: boolean; counts: { likes: number } }
>;
type LikeableComments = ReadonlyArray<
  { key: string; likedByMe: boolean; likes: number }
>;

/** 要讀按讚的鍵：貼文在前、留言在後（同 `markLiked`）。 */
function likeKeysOf(
  posts: LikeablePosts,
  comments: LikeableComments,
): string[] {
  return [...posts.map((p) => p.key), ...comments.map((c) => c.key)];
}

/**
 * `markLiked` 的讀（平行讀取時先讀、組裝完再標，載入優化 PR-9）：旗標關著或沒有鍵時不讀；讀不到或過了期限
 * 記一筆。這三種都回 null，照預設值回。
 */
async function readLikedKeys(
  deps: CircleHandlerDeps,
  userId: string,
  keys: readonly string[],
): Promise<ReadonlySet<string> | null> {
  if (!deps.likesEnabled) return null;
  if (keys.length === 0) return null;
  const deadlineMs = deps.likesReadDeadlineMs ?? CIRCLE_LIKES_READ_DEADLINE_MS;
  const liked = await readWithin(
    deadlineMs,
    (signal) => listCircleLikedKeys(deps.supabase, userId, keys, { signal }),
  );
  if (liked === "timeout") {
    logWarn("practice_circle_likes_timeout", { keys: keys.length, deadlineMs });
    return null;
  }
  if (liked === null) {
    logWarn("practice_circle_likes_unavailable", { keys: keys.length });
    return null;
  }
  return liked;
}

/** `markLiked` 的標：按過讚的標上 `likedByMe`，讚數加上他自己那一個。 */
function applyLiked(
  posts: LikeablePosts,
  comments: LikeableComments,
  liked: ReadonlySet<string>,
): void {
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

/** 動態請求的分頁、游標與話題（話題只在「為你推薦」有用）。 */
function parseFeedRequest(body: Record<string, unknown>): {
  tab: CircleFeedTab;
  cursor: CircleCursor | null;
  topic: CircleDomainCode | null;
} {
  const tab: CircleFeedTab = body.tab === "following" ? "following" : "for_you";
  const cursor = decodeCircleCursor(body.cursor);
  const topic = tab === "for_you" ? parseCircleTopic(body.topic) : null;
  return { tab, cursor, topic };
}

/**
 * 平行讀取（載入優化 PR-9）先撈的「為你推薦」生活圈貼文：跟依序讀撈的一樣（同一個查詢、同樣的
 * 參數），多接一個自己的取消（第一段讀不到、用被靜音的話題篩選時用不到）。只在這一頁不會拿去排生成時
 * 用（`earlyCandidates`，#226 主審第 1 輪 P1）。`result` 先接住，沒人
 * `await` 時例外不會變成沒人接的 rejection；`await` 的人照樣拿到例外。
 */
function startCandidates(
  deps: CircleHandlerDeps,
  timer: CircleTimer,
  opts: {
    since: string;
    until: Date;
    topic: CircleDomainCode | null;
    cursor: CircleCursor | null;
  },
): { result: Promise<FeedPost[] | null>; cancel: () => void } {
  const controller = new AbortController();
  const result = timer.time(
    "candidates",
    () =>
      listCirclePage(deps.supabase, {
        since: opts.since,
        until: opts.until,
        topic: opts.topic,
        authorId: null,
        cursor: opts.cursor,
        limit: CIRCLE_FEED_CANDIDATES,
        base: deps.storagePublicUrlBase,
        signal: controller.signal,
      }),
  );
  result.catch(() => {});
  return { result, cancel: () => controller.abort() };
}

/**
 * 動態的結果。`read` 只有新版讀取（`readOnly`）才有，是排背景與判斷補查要用的，不在回應裡：這一頁的
 * 貼文、抽到過幾位她（篩了話題、沒讀時是 null），以及範圍內有沒有看得到的貼文（不算靜音；分辨「真的
 * 沒有內容」與「全部靜音了」）。
 */
interface CircleFeedOutcome extends CircleHandlerResult {
  read?: {
    page: readonly FeedPost[];
    drawn: number | null;
    anyVisible: boolean;
  };
}

async function feed(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
  timer: CircleTimer;
  /**
   * 新版讀取（PR-3）：她的貼文第一頁也只讀、不補位，並回 `read`。呼叫端給的 `deps` 是只有查詢的那一份
   * （`readDepsOf`），補生成由呼叫端讀完之後另外排進背景。
   */
  readOnly?: boolean;
  /**
   * 背景重讀（`rereadThreadTargets`，#219 第 2 項主審第 1 輪 P1）：`signal` 接到自己沒有期限的查詢上（抽卡
   * 紀錄、她的貼文、生活圈貼文），整體期限到了就取消；`pageOnly` 排好這一頁就回（只回 `read`），不讀只給
   * 畫面用的串預覽與按讚。兩個都只跟 `readOnly` 一起給。
   */
  signal?: AbortSignal;
  pageOnly?: boolean;
  /**
   * 平行讀取時，「為你推薦」的生活圈貼文要不要跟第一段一起撈（#226 主審第 1 輪 P1）。只有呼叫端確定這一頁
   * 不會拿去排生成時才給 true（純讀取，或沒有生成的正式開啟）。正式開啟有生成時，背景照這一頁補串（會叫
   * 模型）：提早撈的那一頁可能比依序讀舊，剛好有別的請求補進較早的貼文時，會替已經被擠到下一頁的貼文補串。
   * 沒給就照依序讀的時間點（第一段做完）撈，這一頁跟 main 同一個時間點的資料。
   */
  earlyCandidates?: boolean;
}): Promise<CircleFeedOutcome> {
  const { body, userId, now, deps, timer } = args;
  const readOnly = args.readOnly === true;
  const { tab, cursor, topic } = parseFeedRequest(body);
  timer.note({
    tab,
    page: cursor === null ? "first" : "more",
    topic: topic !== null,
  });
  const deadlineAt = Date.now() +
    (deps.requestDeadlineMs ?? CIRCLE_REQUEST_DEADLINE_MS);
  const since = windowStart(now);
  const base = deps.storagePublicUrlBase;
  // 這個請求的各批生成（貼文、請求內的串、背景的串）共用一個停止狀態。
  const stop = newCircleStop();

  // 互動話題只在「為你推薦」沒有篩話題時有用（篩了話題，整頁都是同一個話題）。
  const weighTopics = deps.repliesEnabled === true && tab === "for_you" &&
    topic === null;

  // 她的貼文：話題篩選不含她；第一頁走 practice_moments（補位照舊），翻頁只讀。
  // 生活圈貼文的補生成同時跑，共用請求內的死線。使用者狀態（靜音名單；第一頁另外要活動頁的未讀數）
  // 與互動清單也一起讀（旗標關著時不讀）。
  // 計時器收的是工作函式（先讀開始時間再啟動；載入優化 PR-2 主審第 1 輪 P2-2）：閉包裡用 const
  // 才留得住「有生成」的判斷。
  const generation = deps.generation;
  // 平行讀取（首頁載入優化規格 v2 第 4.3 節 S1，載入優化 PR-9）：只有新版讀取前景的那一次（背景重讀
  // 照舊依序）、旗標開著才走。讀的路上沒有生成（`readDepsOf`），不會先讀了串才補。查詢提早開始、一起
  // 等。同一份資料、讀取途中沒有寫入、每個查詢都讀得到時，回應跟依序讀逐欄相同；讀不到、過了期限時錯誤
  // 的先後一樣，只有留言串讀不到時會重讀，可能比依序讀多讀到（#227、#228 主審第 1 輪）。
  const parallel = readOnly && args.pageOnly !== true &&
    args.signal === undefined && !generation &&
    deps.parallelReadEnabled === true;
  if (parallel) timer.note({ parallelRead: true });
  // 「為你推薦」的生活圈貼文不靠第一段的結果：呼叫端確定這一頁不拿去排生成時（`earlyCandidates`）跟第一段
  // 一起撈，用不到時取消；其他時候照依序讀的時間點撈（#226 主審第 1 輪 P1）。
  const early = parallel && tab === "for_you" && args.earlyCandidates === true
    ? startCandidates(deps, timer, { since, until: now, topic, cursor })
    : null;
  // 新版讀取：抽到過幾位她（`herPostsForRead` 讀到才有）。
  const her = { drawn: null as number | null };
  const phase1 = timer.time(
    "phase1",
    () =>
      Promise.all([
        topic !== null ? Promise.resolve([] as FeedPost[]) : timer.time(
          "herPosts",
          () =>
            readOnly
              ? herPostsForRead(deps, userId, since, args.signal).then(
                (read) => {
                  her.drawn = read?.drawn ?? null;
                  return read?.posts ?? null;
                },
              )
              : cursor === null
              ? herPostsWithFill(deps, userId, now)
              : herPostsReadOnly(deps, userId, since),
        ),
        tab === "for_you" && generation
          ? timer.time(
            "postFill",
            () => fillCirclePosts({ deps: generation, now, deadlineAt, stop }),
          )
          : Promise.resolve(null),
        timer.time(
          "userState",
          () => readUserState(deps, userId, { counts: cursor === null }),
        ),
        weighTopics
          ? timer.time(
            "interactions",
            () => readInteractions(deps, userId, now),
          )
          : Promise.resolve(null),
      ]),
  );
  // 第一段丟例外時照樣丟出（依序讀時生活圈貼文還沒開始撈）：先取消先撈的查詢。
  if (early) phase1.catch(() => early.cancel());
  const [herSource, postFill, state, interactions] = await phase1;
  if (postFill !== null) timer.note({ postGen: circleOutcomeCounts(postFill) });
  if (herSource === null || state === null) {
    // 需要她的貼文卻讀不到：回錯誤讓 App 顯示重試，不回殘缺的一頁（追蹤中會變成「沒有
    // 動態」，為你推薦會提早出現結束提示；Bruce 選定，PR-5 預審 P2）。靜音名單讀不到也一樣，
    // 不回含有被靜音內容的一頁。這個錯誤先回，先撈的生活圈貼文不看、取消。
    early?.cancel();
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const mute = state.mute;
  // 右上角鈴鐺的未讀數（PR-7e）：第一頁、留言的旗標開著、讀得到才帶。
  const activity = state.unreadActivity !== null
    ? { activity: { unread: state.unreadActivity } }
    : {};
  if (topic !== null && mute.topics.has(topic)) {
    // 用被靜音的話題篩選：整頁都不會顯示，直接回空的一頁（不一頁一頁翻到底）。先撈的生活圈貼文取消。
    early?.cancel();
    return {
      body: {
        items: [],
        nextCursor: null,
        trending: [],
        features: featuresOf(deps),
        ...activity,
        serverNow: now.toISOString(),
      },
      status: 200,
      ...(readOnly
        ? { read: { page: [], drawn: her.drawn, anyVisible: false } }
        : {}),
    };
  }
  const herPosts = herSource.filter((p) =>
    p.postDate >= since &&
    Date.parse(p.candidate.postedAt) <= now.getTime() &&
    isAfterCursor(p.candidate, cursor)
  );

  const fetched = early
    ? await early.result
    : tab === "for_you"
    ? await timer.time(
      "candidates",
      () =>
        listCirclePage(deps.supabase, {
          since,
          until: now,
          topic,
          authorId: null,
          cursor,
          limit: CIRCLE_FEED_CANDIDATES,
          base,
          signal: args.signal,
        }),
    )
    : [];
  if (fetched === null) {
    // 同上：生活圈貼文讀不到就回錯誤，不回只有她的貼文的殘缺一頁。重讀過了期限被取消的不算讀不到。
    if (!args.signal?.aborted) logWarn("practice_circle_posts_unavailable", {});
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
  // 被你靜音的帳號與話題的貼文也算看不到（8.3）：游標照樣往後走，熱門話題也不列。
  const visible = (p: FeedPost) =>
    isVisiblePost(p, deps.config) && !circlePostMuted(p.candidate, mute);
  // 只在最新的 20 則看得到的裡排序，游標設在看過的最後一則（修訂十六，Bruce 選定）。
  const { window, nextCursor } = circleFeedWindow(
    pool,
    (p) => p.candidate,
    visible,
    CIRCLE_FEED_PAGE_SIZE,
    !truncated,
  );
  const byKey = new Map(window.map((p) => [p.candidate.key, p]));
  // 平行讀取：留言串不靠個人化排出的這一頁，照這最多 20 則（排序可能拿掉幾則，比這一頁多）跟個人化一起
  // 讀，組裝時只取這一頁的；整批讀不到時用這一頁的鍵重讀（下面的 `threadsRetry`）。依序讀時排好這一頁
  // 才讀（`pageThreads`）。
  const windowThreads = parallel
    ? timer.time(
      "threads",
      () => threadsFor(deps.supabase, window.map((p) => p.candidate.key)),
    )
    : null;
  // 個人化丟例外時不等它（同依序讀，往外丟）：先接住，不留沒人接的 rejection。
  windowThreads?.catch(() => {});
  // 個人化（PR-7e，留言的旗標開著才讀）：你在這一頁的分支（筆數、串預覽、有分支的串 ×1.5）與互動
  // 話題（×1.3）。一起讀，各自有期限；讀不到就照沒有分支、不加權回。
  const [branchRows, topics] = await timer.time(
    "personal",
    () =>
      Promise.all([
        readPageBranches(deps, userId, window),
        interactions !== null
          ? interactionTopics(
            deps,
            interactions,
            new Map(circlePosts.map((p) => [p.candidate.key, p.topicCode])),
            now,
          )
          : Promise.resolve(null),
      ]),
  );
  const personal: CircleFeedPersonal = branchRows === null && topics === null
    ? CIRCLE_NO_PERSONAL
    : {
      branchKeys: new Set(
        (branchRows ?? []).filter((r) => r.authorKind === "user").map((r) =>
          r.postKey
        ),
      ),
      topics: topics ?? new Set(),
    };
  const ordered = tab === "for_you"
    ? rankCircleForYou(
      window.map((p) => p.candidate),
      now,
      CIRCLE_FEED_PAGE_SIZE,
      new Set(deps.config.enabledConditionalDomains),
      personal,
    )
    : window.map((p) => p.candidate);
  const page = ordered.map((c) => byKey.get(c.key)).filter((
    p,
  ): p is FeedPost => p !== undefined);
  if (readOnly && args.pageOnly === true) {
    // 背景重讀只要這一頁（挑串用）：排好就回，串預覽與按讚不讀（#219 第 2 項主審第 1 輪 P1）。
    return {
      body: null,
      status: 200,
      read: {
        page,
        drawn: her.drawn,
        anyVisible: pool.some((p) => isVisiblePost(p, deps.config)),
      },
    };
  }

  // 這一頁的串：請求內補一點（短的、不用審稿的優先），其餘交給背景。
  const targets = page.map(threadTarget);
  if (generation && targets.length > 0) {
    const threadFill = await timer.time(
      "threadFill",
      () =>
        fillCircleThreads({
          deps: generation,
          targets,
          now,
          deadlineAt,
          stop,
        }),
    );
    timer.note({ threadGen: circleOutcomeCounts(threadFill) });
  }
  let threads: PageThreads;
  // 平行讀取先讀好的按讚；null 是沒讀（依序讀、旗標關著、沒有鍵）或讀不到。
  let liked: ReadonlySet<string> | null = null;
  if (windowThreads) {
    const windowRead = await windowThreads;
    // 多讀的那批整批讀不到（#227 第 2 項）：可能只是被排序拿掉的那幾則出問題。用這一頁的鍵再讀一次，
    // 跟依序讀同一個查詢，有期限（#228 主審第 1 輪 P1）；還是讀不到或過了期限，就照依序讀的做法當成
    // 還沒有串。
    const waves = windowRead.complete
      ? windowRead.waves
      : await timer.time("threadsRetry", () => retryPageThreads(deps, page));
    // 按讚要讀的鍵（貼文與串預覽的留言）只看留言串與分支、不看串的狀態：先照組裝的規則排出來，跟串的
    // 狀態一起讀。依序讀時組裝完才讀（`markLiked`）。
    const draft = page.map((p) =>
      feedItem(p, { waves, states: new Map() }, now, deps, mute, branchRows)
    ).filter((item): item is FeedItem => item !== null);
    const [states, likedKeys] = await Promise.all([
      timer.time(
        "threadStates",
        () => threadStatesFor(deps.supabase, page, waves),
      ),
      timer.time(
        "likes",
        () =>
          readLikedKeys(
            deps,
            userId,
            likeKeysOf(draft, draft.flatMap((i) => i.thread.preview)),
          ),
      ),
    ]);
    threads = { waves, states };
    liked = likedKeys;
  } else {
    threads = await timer.time(
      "threads",
      () => pageThreads(deps.supabase, page),
    );
  }
  const background = scheduleBackgroundThreads(deps, targets, now, stop, {
    rid: timer.rid,
    mode: "feed",
  });
  timer.note({
    background,
    ...(deps.generation ? { fuseBlown: stop.blown } : {}),
  });

  const items = timer.timeSync(
    "assemble",
    () =>
      page.map((p) => feedItem(p, threads, now, deps, mute, branchRows))
        .filter((item): item is FeedItem => item !== null),
  );
  timer.note({ items: items.length });
  if (windowThreads) {
    if (liked !== null) {
      applyLiked(items, items.flatMap((i) => i.thread.preview), liked);
    }
  } else {
    await timer.time(
      "likes",
      () =>
        markLiked(deps, userId, items, items.flatMap((i) => i.thread.preview)),
    );
  }
  return {
    body: {
      items,
      nextCursor: nextCursor ? encodeCircleCursor(nextCursor) : null,
      trending: tab === "for_you"
        ? circleTrending(pool.filter(visible).map((p) => p.candidate), now)
        : [],
      features: featuresOf(deps),
      ...activity,
      serverNow: now.toISOString(),
    },
    status: 200,
    ...(readOnly
      ? {
        read: {
          page,
          drawn: her.drawn,
          anyVisible: pool.some((p) => isVisiblePost(p, deps.config)),
        },
      }
      : {}),
  };
}

/**
 * 你近 14 天按讚與留言過的貼文（M2 的 `list_practice_circle_interactions`；8.1 的互動話題，PR-7e）。
 * 跟她的貼文、使用者狀態一起讀，不多等。讀不到或過了期限回 null：這次不加話題權重。
 */
function readInteractions(
  deps: CircleHandlerDeps,
  userId: string,
  now: Date,
): Promise<CircleInteraction[] | null> {
  const since = new Date(
    now.getTime() - CIRCLE_FEED_TOPIC_WINDOW_DAYS * 24 * 3_600_000,
  ).toISOString();
  return readPersonal(
    deps,
    "practice_circle_interactions",
    (signal) =>
      listCircleInteractions(deps.supabase, userId, since, { signal }),
  );
}

/**
 * 互動過的話題（8.1，PR-7e）：這次讀到的貼文直接用它的話題；不在裡面的，最近互動過的最多 10 則各查
 * 一次那位作者那一天的貼文（同 `findPost`；Bruce 選定：不加 migration）。任何一則查不到或過了期限，
 * 這次就不加話題權重（回 null）。查得到但已經刪了的貼文不算。
 */
async function interactionTopics(
  deps: CircleHandlerDeps,
  interactions: readonly CircleInteraction[],
  known: ReadonlyMap<string, CircleDomainCode | null>,
  now: Date,
): Promise<Set<string> | null> {
  const plan = circleInteractionTopicPlan(interactions, known);
  const topics = new Set<string>(plan.topics);
  if (plan.lookups.length === 0) return topics;
  const found = await readPersonal(
    deps,
    "practice_circle_topic_lookups",
    async (signal) => {
      const results = await Promise.all(
        plan.lookups.map((key) => lookupPostTopic(deps, key, now, signal)),
      );
      return results.includes("error") ? null : results;
    },
  );
  if (found === null) return null;
  for (const topic of found) {
    if (topic !== null && topic !== "error") topics.add(topic);
  }
  return topics;
}

/** 一則生活圈貼文的話題（找不到是 null，讀不到是 "error"）。 */
async function lookupPostTopic(
  deps: CircleHandlerDeps,
  key: string,
  now: Date,
  signal: AbortSignal,
): Promise<CircleDomainCode | null | "error"> {
  const author = circleAuthorOfKey(key);
  if (!author || author.kind === "her") return null;
  const posts = await listCircleDayPosts(
    deps,
    author.id,
    key.split(":")[2],
    now,
    signal,
  );
  if (posts === null) return "error";
  return posts.find((p) => p.candidate.key === key)?.topicCode ?? null;
}

/**
 * 這位作者在那一個台北日、而且已經到時間的生活圈貼文（一天最多兩格）。讀不到回 null。
 */
function listCircleDayPosts(
  deps: CircleHandlerDeps,
  authorId: string,
  postDate: string,
  now: Date,
  signal?: AbortSignal,
): Promise<FeedPost[] | null> {
  const dayEnd = Date.parse(`${addDaysToIsoDate(postDate, 1)}T00:00:00+08:00`) -
    1;
  return listCirclePage(deps.supabase, {
    since: postDate,
    until: new Date(Math.min(now.getTime(), dayEnd)),
    topic: null,
    authorId,
    cursor: null,
    limit: 2,
    base: deps.storagePublicUrlBase,
    signal,
  });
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
  const posts = await listCircleDayPosts(deps, author.id, postDate, now);
  if (posts === null) return "error";
  const post = posts.find((p) => p.candidate.key === key) ?? null;
  return post && isVisiblePost(post, deps.config) ? post : null;
}

/**
 * 串詳情的結果。`post` 是找到的那一篇，`replyFill` 是交回呼叫端的 AI 回覆懶補（`deferReplyFill` 時才有）；
 * 都是新版讀取排背景要用的，不在回應裡。
 */
interface CircleThreadOutcome extends CircleHandlerResult {
  post?: FeedPost;
  replyFill?: CircleReplyRun;
}

async function thread(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
  timer: CircleTimer;
  /**
   * 新版正式開啟（PR-3）：AI 回覆的懶補不在這裡排，交回呼叫端（`replyFill`），排在這一篇的補串之後
   * （#214 主審第 1 輪 P1）。
   */
  deferReplyFill?: boolean;
}): Promise<CircleThreadOutcome> {
  const { body, userId, now, deps, timer } = args;
  if (typeof body.postKey !== "string" || !circleAuthorOfKey(body.postKey)) {
    return { body: { error: "invalid_post_key" }, status: 400 };
  }
  // 計時器收的是工作函式（P2-2）：閉包裡用 const 才留得住「是字串」的判斷。
  const postKey = body.postKey;
  const post = await timer.time(
    "findPost",
    () => findPost(deps, userId, postKey, now),
  );
  if (post === "error") {
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  if (post === null) return { body: { error: "post_not_found" }, status: 404 };

  // 打開串詳情時，缺的那一波同步補（自己的 8 秒死線，6.3）；只補 7 天內的貼文。
  // 放不進這 8 秒的長串（爆文、熱度 3）交給背景。
  if (deps.generation && post.postDate >= windowStart(now)) {
    const generation = deps.generation;
    const target = threadTarget(post);
    const stop = newCircleStop();
    const report = await timer.time(
      "threadFill",
      () =>
        fillCircleThreads({
          deps: generation,
          targets: [target],
          now,
          deadlineAt: Date.now() +
            (deps.requestDeadlineMs ?? CIRCLE_REQUEST_DEADLINE_MS),
          maxThreads: 1,
          stop,
        }),
    );
    const background = report.outcomes.some((o) => o.outcome === "deadline")
      ? scheduleBackgroundThreads(deps, [target], now, stop, {
        rid: timer.rid,
        mode: "thread",
      })
      : false;
    timer.note({
      threadGen: circleOutcomeCounts(report),
      fuseBlown: report.fuseBlown,
      background,
    });
  }
  // 你的分支跟串一起讀；留言的旗標關著時不讀（完全不碰 M2），這時是 null。使用者狀態（靜音名單；
  // 留言的旗標開著時另外要今天送了幾則）與方案也一起讀（旗標關著時不讀）。
  const repliesOn = deps.repliesEnabled === true;
  const [threads, branchRows, state, tier] = await timer.time(
    "reads",
    () =>
      Promise.all([
        timer.time("threads", () => pageThreads(deps.supabase, [post])),
        repliesOn
          ? timer.time(
            "branch",
            () => listCircleBranch(deps.supabase, userId, [post.candidate.key]),
          )
          : null,
        timer.time(
          "userState",
          () => readUserState(deps, userId, { counts: true }),
        ),
        repliesOn
          ? timer.time(
            "tier",
            () =>
              readPersonal(
                deps,
                "practice_circle_tier",
                (signal) => readCircleTier(deps.supabase, userId, signal),
              ),
          )
          : Promise.resolve(null),
      ]),
  );
  if (repliesOn && branchRows === null) {
    // 讀不到你的分支就回錯誤讓 App 重試，不回少了你自己留言的串（少了你會以為沒送出，
    // 再送一次）。
    logWarn("practice_circle_branch_unavailable", {});
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  if (state === null) {
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const mute = state.mute;
  const waves = threads.waves.get(post.candidate.key);
  // 你自己點進來的串：貼文照常顯示（作者被靜音也是），串裡拿掉被靜音帳號的留言（8.3）。回覆數與
  // `myBranchCount` 已經算上你的分支（同動態）。
  const item = feedItem(post, threads, now, deps, mute, branchRows);
  if (!item) return { body: { error: "post_not_found" }, status: 404 };
  const commentsOf = (mutedAuthors: ReadonlySet<string>) =>
    circleCommentViews({
      postKey: post.candidate.key,
      waves: waves ?? [],
      postedAt: new Date(post.candidate.postedAt),
      now,
      isViral: post.candidate.viral,
      mutedAuthors,
    });
  // AI 回覆的懶補用沒過濾的留言：靜音只管顯示，上文要接得上（不然那一則會因為接不上被放棄），
  // 取消靜音就看得到。
  const allComments = commentsOf(CIRCLE_NO_MUTE.authors);
  const comments = mute.authors.size > 0 ? commentsOf(mute.authors) : allComments;
  timer.note({ comments: comments.length });
  // 8.3、8.5：分支接在貼文與看得到的留言底下（跟 `feedItem` 算筆數的是同一份）。被靜音帳號給你的
  // 回覆與按讚不顯示。
  const myBranch: CircleBranchNodeView[] | null = branchRows
    ? circleBranchViews({
      postKey: post.candidate.key,
      rows: branchRows,
      commentKeys: new Set(comments.map((c) => c.key)),
      mutedAuthors: mute.authors,
    })
    : null;
  // 懶補（7.2）：這一串還在等的 AI 回覆，回應送出之後在背景補；下次打開才看得到。只補 7 天內的
  // 貼文（M3：快到期的分支不會再有寫入，預審 P3-1）；過了的照樣讀得到，那一則就是沒有回。
  let deferredReplyFill: CircleReplyRun | undefined;
  if (
    deps.replyGeneration && branchRows &&
    post.postDate >= windowStart(now) &&
    circleReplyMayNeedFill(branchRows, post.candidate.key, now)
  ) {
    const replyThread = replyThreadOf({
      deps,
      userId,
      post,
      waves,
      comments: allComments,
      branch: branchRows,
    });
    const run: CircleReplyRun = (gen, deadlineAt) =>
      fillCircleAiReplies({
        deps: gen,
        userId,
        thread: replyThread,
        deadlineAt,
      });
    if (args.deferReplyFill === true) {
      deferredReplyFill = run;
    } else {
      const replyFill = scheduleReplyGeneration(deps, run);
      timer.note({ replyFill });
    }
  }
  await timer.time(
    "likes",
    () =>
      markLiked(deps, userId, [item], [
        ...comments,
        ...item.thread.preview,
        // AI 給你的回覆可以按讚；你自己的回覆不行（它的讚數是 AI 按的那一個）。
        ...(myBranch ?? []).filter((node) => !node.mine),
      ]),
  );
  // 今天的留言額度（PR-7e）：App 送出前就能顯示用完了。方案或則數讀不到就不帶（送出時照樣由 M2
  // 擋，回應也會帶額度）。
  const quota = tier !== null && state.repliesToday !== null
    ? {
      quota: {
        used: state.repliesToday,
        limit: circleReplyDailyQuota(tier, deps.moments.isTestAccount),
        resetsAt: circleReplyQuotaResetsAt(now),
      },
    }
    : {};
  return {
    body: {
      post: item,
      comments,
      ...(myBranch ? { myBranch } : {}),
      ...quota,
      features: featuresOf(deps),
      serverNow: now.toISOString(),
    },
    status: 200,
    post,
    ...(deferredReplyFill ? { replyFill: deferredReplyFill } : {}),
  };
}

/** 帳號 id 是名冊裡的誰：路人、城市帳號或她；都不是回 null。 */
function circleAuthorKindOf(authorId: string): CircleFeedAuthorKind | null {
  if (circlePasserby(authorId)) return "passerby";
  if (circleCityAccount(authorId)) return "city";
  if (getPracticeGirlProfile(authorId)) return "her";
  return null;
}

async function profile(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  const authorId = typeof body.authorId === "string" ? body.authorId : "";
  const kind = circleAuthorKindOf(authorId);
  if (kind === null) {
    return { body: { error: "author_not_found" }, status: 404 };
  }
  const [drawn, mute] = await Promise.all([
    drawnProfileIds(deps.supabase, userId),
    readMute(deps, userId),
  ]);
  if (drawn === null || mute === null) {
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
    // 回報與靜音的旗標開著才有（PR-7d）：被靜音的帳號照樣打得開，App 在這裡取消靜音。
    ...(deps.reportsEnabled === true
      ? { muted: mute.authors.has(authorId) }
      : {}),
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
    // 你在這幾串的分支（PR-7e，留言的旗標開著才讀）：筆數與串預覽同動態，讀不到照 0 回。
    const [threads, branchRows] = await Promise.all([
      pageThreads(deps.supabase, page),
      readPageBranches(deps, userId, page),
    ]);
    const last = page[page.length - 1]?.candidate;
    // 個人頁的貼文照常列（話題靜音只管動態）；預覽一樣拿掉被靜音帳號的留言。
    const items = page.map((p) =>
      feedItem(p, threads, now, deps, mute, branchRows)
    ).filter((item): item is FeedItem => item !== null);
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
  // 被你靜音的帳號的貼文不列（8.3，PR-7d 預審 P2）：每一筆都帶著貼文的作者與內文，你點進來的是這位
  // 的頁面，不是被靜音的那一位。話題靜音只管動態，這裡不看。
  const posts = [...circlePosts, ...herPosts].filter((p) =>
    isVisiblePost(p, deps.config) &&
    (kind === "her" || p.candidate.authorId !== authorId) &&
    !mute.authors.has(p.candidate.authorId)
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
    // 跟串詳情一樣拿掉被靜音帳號的留言與接在底下的回覆：被靜音帳號自己的回覆分頁是空的。
    for (
      const comment of circleCommentViews({
        postKey: post.candidate.key,
        waves,
        postedAt: new Date(post.candidate.postedAt),
        now,
        isViral: post.candidate.viral,
        mutedAuthors: mute.authors,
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
// 貼文鍵、留言的後綴、分支節點的鍵跟 M2 的 CHECK 同一個形，在 `circle_reply.ts`（留言共用）。

interface CircleLikeRequest {
  targetKey: string;
  targetKind: CircleLikeTargetKind;
  liked: boolean;
  /** 對象所在的貼文：貼文與留言從鍵就看得出來；分支節點要 App 帶（取消讚可以不帶）。 */
  postKey: string | null;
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

// ── 回報與靜音（D14、D24、8.5，PR-7d）─────────────────────────────────────

/** 帳號在名冊裡（她要抽到）。讀不到回 "error"。 */
async function accountVisible(
  deps: CircleHandlerDeps,
  userId: string,
  authorId: string,
): Promise<boolean | "error"> {
  if (circlePasserby(authorId) || circleCityAccount(authorId)) return true;
  if (!getPracticeGirlProfile(authorId)) return false;
  const drawn = await drawnProfileIds(deps.supabase, userId);
  if (drawn === null) return "error";
  return drawn.has(authorId);
}

/**
 * 回報的對象現在看得到（不限 7 天，修訂二十五）：貼文要找得到（抽到的她、作者在名冊裡、沒被篩掉、
 * 到了發文時刻）；留言要在那一串看得到（不看靜音：靜音之前看到的也能回報）；帳號要在名冊裡（她要
 * 抽到）。分支節點由 M2 確認是他自己看得到的 AI 回覆。讀不到回 "error"（App 可以重試）。
 */
async function reportTargetVisible(
  deps: CircleHandlerDeps,
  userId: string,
  targetKey: string,
  target: CircleReportTarget,
  now: Date,
): Promise<boolean | "error"> {
  if (target.kind === "node") return true;
  if (target.kind === "account") {
    return await accountVisible(deps, userId, target.authorId);
  }
  const post = await findPost(deps, userId, target.postKey, now);
  if (post === "error") return "error";
  if (
    post === null ||
    !circleAuthorView(post.candidate.authorKind, post.candidate.authorId)
  ) {
    return false;
  }
  if (target.kind === "post") return true;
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
  }).some((comment) => comment.key === targetKey);
}

/**
 * `practice_circle_report`（8.5）：回報 AI 內容，或靜音、取消靜音一個帳號或話題。
 *
 * - 回報 `{action: "report", targetKey, reason}`：對象是貼文、全域留言、你的分支裡 AI 給你的回覆
 *   （`u:{uuid}`），或帳號本身；原因是固定的五個。回 200 `{reported, duplicate, capped}`：同一個
 *   對象、同一個原因已經回報過也算回報了（`duplicate: true`）；每天 50 則滿了回
 *   `{reported: false, capped: true}`。看不到的對象回 404 `target_not_found`。只存帳號、對象的鍵、
 *   原因與時間，不存原文（5.4），每週人工看一次（12.2）。
 * - 靜音 `{action: "mute", authorId | topic, muted}`：冪等，回 200 `{muted, changed, capped}`；帳號
 *   最多 200 個，滿了回 `{muted: false, changed: false, capped: true}`。靜音帳號要看得到（名冊裡、
 *   她要抽到），取消靜音不看對象（不在名冊了也能取消）。
 * - 已靜音清單 `{action: "list_mutes"}`（PR-7f）：見 `listMutes`。只是讀，不計限流。
 * - 上限不用 429：App 的 practice-chat 把 `MODEL_RATE_LIMITED` 以外的 429 都當成訂閱額度用完（同
 *   按讚）。回報、靜音與取消靜音每次請求計 per-user 限流，太快回 429 `MODEL_RATE_LIMITED`，App 會
 *   顯示稍等。
 */
async function report(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  // 第二道防線：handler 在回報與靜音的旗標關著時不會送進來（走原本的驗證、回 400 invalid_mode）。
  if (!deps.reportsEnabled) {
    return {
      body: { error: "practice_circle_reports_unavailable" },
      status: 404,
    };
  }
  const request = parseCircleReportRequest(body);
  if (!request) {
    // 格式不對（回報或靜音）：只記事件名，App 送錯格式時查得到（PR-7d 預審 P3）。
    logInfo("practice_circle_report_invalid", {});
    return { body: { error: "invalid_report_request" }, status: 400 };
  }
  // 讀清單不計限流（同動態與個人頁的讀取），也不用回報的限流額度。
  if (request.action === "list_mutes") return await listMutes(deps, userId);

  const rate = await countCircleReportAction(deps.supabase, userId);
  if (rate.kind === "limited") {
    if (request.action === "report") logReport(request, "rate_limited");
    return { body: rate.payload, status: 429 };
  }
  if (rate.kind === "failOpen") {
    logWarn("practice_circle_report_rate_unavailable", {
      error: rate.errorMessage,
    });
  }
  return request.action === "report"
    ? await fileReport(deps, userId, request, now)
    : await setMute(deps, userId, request);
}

/**
 * 每一則回報記一筆 `practice_circle_report`，看不到、太快、讀不到也記（PR-7d 預審 P3：App 送錯
 * 對象時查得到）。監控回報量用：只記結果、對象的種類與原因，不記帳號與對象的鍵。
 */
function logReport(
  request: Extract<CircleReportRequest, { action: "report" }>,
  outcome: string,
): void {
  logInfo("practice_circle_report", {
    outcome,
    target: request.target.kind,
    reason: request.reason,
  });
}

async function fileReport(
  deps: CircleHandlerDeps,
  userId: string,
  request: Extract<CircleReportRequest, { action: "report" }>,
  now: Date,
): Promise<CircleHandlerResult> {
  const visible = await reportTargetVisible(
    deps,
    userId,
    request.targetKey,
    request.target,
    now,
  );
  if (visible === "error") {
    logReport(request, "error");
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  if (!visible) {
    logReport(request, "target_not_found");
    return { body: { error: "target_not_found" }, status: 404 };
  }
  const result = await insertCircleReport(deps.supabase, {
    userId,
    targetKey: request.targetKey,
    reason: request.reason,
  });
  logReport(request, result.kind);
  switch (result.kind) {
    case "reported":
    case "duplicate":
      return {
        body: {
          reported: true,
          duplicate: result.kind === "duplicate",
          capped: false,
        },
        status: 200,
      };
    case "cap_reached":
      return {
        body: { reported: false, duplicate: false, capped: true },
        status: 200,
      };
    case "target_not_found":
      return { body: { error: "target_not_found" }, status: 404 };
    case "error":
      logWarn("practice_circle_report_failed", { error: result.message });
      return { body: { error: "practice_circle_failed" }, status: 500 };
  }
}

async function setMute(
  deps: CircleHandlerDeps,
  userId: string,
  request: Extract<CircleReportRequest, { action: "mute" }>,
): Promise<CircleHandlerResult> {
  if (request.muted && request.muteKind === "author") {
    const visible = await accountVisible(deps, userId, request.value);
    if (visible === "error") {
      return { body: { error: "practice_circle_failed" }, status: 500 };
    }
    if (!visible) return { body: { error: "target_not_found" }, status: 404 };
  }
  const result = await setCircleMute(deps.supabase, {
    userId,
    kind: request.muteKind,
    value: request.value,
    muted: request.muted,
  });
  if (result.kind === "ok") {
    return {
      body: { muted: result.muted, changed: result.changed, capped: false },
      status: 200,
    };
  }
  if (result.kind === "cap_reached") {
    return {
      body: { muted: false, changed: false, capped: true },
      status: 200,
    };
  }
  logWarn("practice_circle_mute_failed", { error: result.message });
  return { body: { error: "practice_circle_failed" }, status: 500 };
}

/**
 * 已靜音清單（PR-7f，修訂三十五）：App 的「已靜音」頁讀它，可以一個個取消（取消照舊送
 * `{action: "mute", …, muted: false}`）。回 200 `{authors, topics}`，最近靜音的在前：
 * - `authors` 是作者卡（同動態的 `author`）。不在名冊的帳號不列：名冊拿掉的帳號也不會再出現在
 *   生活圈，只是照樣算在 200 個的上限裡。她要抽到才列（D10，同個人頁）；靜音她的時候一定抽到了，
 *   抽到的紀錄也只增不減，正常都會列。
 * - `topics` 是 `{topic, label}`（同熱門話題）。
 * - 讀不到名單（讀不到、形狀不對或過了期限，同動態，記 `practice_circle_mute_*`）回 500，App 可以
 *   重試。名單裡有她而讀不到抽到哪幾位時也回 500，記 `practice_circle_mute_list_drawn_unavailable`
 *   （這一筆讀取沒有另外的期限，同個人頁）。
 * - 只是讀：不計限流、不寫任何東西、不記回報的 log。
 */
async function listMutes(
  deps: CircleHandlerDeps,
  userId: string,
): Promise<CircleHandlerResult> {
  const mute = await readMute(deps, userId);
  if (mute === null) {
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const hasHer = [...mute.authors].some((authorId) =>
    circleAuthorKindOf(authorId) === "her"
  );
  const drawn = hasHer
    ? await drawnProfileIds(deps.supabase, userId)
    : new Set<string>();
  if (drawn === null) {
    logWarn("practice_circle_mute_list_drawn_unavailable", {});
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const list = circleMuteList(mute, (authorId) => {
    const kind = circleAuthorKindOf(authorId);
    if (kind === null || (kind === "her" && !drawn.has(authorId))) return null;
    return circleAuthorView(kind, authorId);
  });
  return { body: list, status: 200 };
}

// ── 留言（7.2–7.5，PR-7b）─────────────────────────────────────────────────

/**
 * 方案：伺服器讀 `subscriptions.tier`（不信 App，同 `ensure_subscription_sr_ticket`）；沒有列
 * 當 free。讀不到回 null。給了 `signal` 就接到查詢上（串詳情帶額度時有期限，PR-7e）。
 */
async function readCircleTier(
  supabase: CircleHandlerSupabase,
  userId: string,
  signal?: AbortSignal,
): Promise<TierName | null> {
  try {
    const query = supabase
      .from("subscriptions")
      .select("tier")
      .eq("user_id", userId) as unknown as PromiseLike<RpcReply> & {
        abortSignal?: (signal: AbortSignal) => PromiseLike<RpcReply>;
      };
    const { data, error } = await (signal &&
        typeof query.abortSignal === "function"
      ? query.abortSignal(signal)
      : query);
    if (error || !Array.isArray(data)) return null;
    return normalizeTier(data[0]?.tier);
  } catch {
    return null;
  }
}

/**
 * 她跟這位使用者目前的關係（3.2）：只讀 `CIRCLE_HER_THREAD_COLUMNS` 那四欄，記憶摘要、近況、
 * 逐字稿都不讀（12.3）。沒有列當陌生；讀不到回 null。
 */
async function readHerStanding(
  supabase: CircleHandlerSupabase,
  userId: string,
  profileId: string,
): Promise<CircleHerStanding | null> {
  try {
    const { data, error } = await supabase
      .from("practice_relationship_threads")
      .select(CIRCLE_HER_THREAD_COLUMNS)
      .eq("user_id", userId)
      .eq("profile_id", profileId);
    if (error || !Array.isArray(data)) return null;
    return circleHerStandingFromRows(data);
  } catch {
    return null;
  }
}

/**
 * `practice_circle_reply`（7.2）：送出一則留言。請求 `{replyId, postKey, parentKey, body}`：
 * `replyId` 是 App 產生的小寫 UUID，重送用同一個；`parentKey` 是貼文鍵、全域留言鍵，或你的
 * 分支裡 AI 給你的回覆（`u:{uuid}`）；`body` 去掉頭尾空白後 1–140 字。回 200
 * `{posted, capped, replyKey, quota: {used, limit, resetsAt}}`。
 *
 * - 只收看得到、7 天內的對象（同按讚）：貼文要抽到（她的）、作者在名冊裡、沒被篩掉、到了
 *   發文時刻；留言要已經到時間；分支節點要是你這一串看得到、接得上的 AI 回覆（不能回自己
 *   的回覆，7.3）。看不到回 404 `post_not_found`／`parent_not_found`。
 * - Edge 決定誰回、回不回、什麼時候出現（7.3–7.5），跟你的回覆一起交給 M2 同一筆交易寫入。
 *   回應不帶這些（App 不該知道對方會不會回）。
 * - 每日額度（方案；測試帳號 100）用完回 200 `{posted: false, capped: true}`，不用 429：App
 *   的 practice-chat 把 `MODEL_RATE_LIMITED` 以外的 429 都當成訂閱額度用完，這裡不是付費牆
 *   （D8）。
 * - 同一個 `replyId` 重送（上一次的回應掉了）：原本那筆已經在，就回「送出了」，不再看貼文與
 *   對象、不再扣額度（剛好跨過 7 天邊界時也不會讓 App 以為沒送出）。
 * - 靜音（PR-7d，回報與靜音的旗標開著才看）：貼文的作者被你靜音回 409 `author_muted`；被靜音
 *   帳號的留言與它給你的回覆看不到，回它們是 404 `parent_not_found`，也不會被換來回你。
 */
async function reply(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  // 第二道防線：handler 在留言的旗標關著時不會送進來（走原本的驗證、回 400 invalid_mode）。
  if (!deps.repliesEnabled) {
    return {
      body: { error: "practice_circle_replies_unavailable" },
      status: 404,
    };
  }
  const request = parseCircleReplyRequest(body);
  if (!request) return { body: { error: "invalid_reply_request" }, status: 400 };

  const [branch, tier, post, mute] = await Promise.all([
    listCircleBranch(deps.supabase, userId, [request.postKey]),
    readCircleTier(deps.supabase, userId),
    findPost(deps, userId, request.postKey, now),
    readMute(deps, userId),
  ]);
  if (branch === null || tier === null) {
    logWarn("practice_circle_reply_read_failed", {
      branch: branch === null,
      tier: tier === null,
    });
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const limit = circleReplyDailyQuota(tier, deps.moments.isTestAccount);
  const insert = (
    plan: Pick<CircleReplyPlan, "boundary" | "publicHostile" | "ai">,
  ) =>
    insertCircleUserReply(deps.supabase, {
      userId,
      replyId: request.replyId,
      postKey: request.postKey,
      parentRef: request.parentRef,
      body: request.text,
      dailyQuota: limit,
      boundary: plan.boundary,
      publicHostile: plan.publicHostile,
      ai: plan.ai,
    });

  const alreadyPosted = (rows: readonly CircleBranchRow[]) =>
    rows.some((r) => r.id === request.replyId && r.authorKind === "user");
  const resend = async (raced: boolean): Promise<CircleHandlerResult> => {
    // M2 先判重：回原本那筆的結果與今天的則數，不再寫。
    const result = await insert({
      boundary: false,
      publicHostile: false,
      ai: null,
    });
    logInfo("practice_circle_reply", {
      outcome: result.kind,
      resend: true,
      raced,
    });
    return replyResult(result, request.replyId, limit, now);
  };
  if (alreadyPosted(branch)) return await resend(false);
  // 同時重送：上一次的請求可能還在 M2 的交易裡，上面讀分支時還沒寫進去。這次要是剛好跨過
  // 7 天、名冊變了或串讀不完整，就會回 404／500，App 卻已經送出了。回錯之前再看一次分支，
  // 那一筆已經在就當重送。窗口縮小了，沒有完全關掉（第一筆還沒 commit 時照樣回錯）。
  const failed = async (
    failure: CircleHandlerResult,
  ): Promise<CircleHandlerResult> => {
    const again = await listCircleBranch(deps.supabase, userId, [
      request.postKey,
    ]);
    return again !== null && alreadyPosted(again)
      ? await resend(true)
      : failure;
  };

  if (post === "error") {
    return await failed({
      body: { error: "practice_circle_failed" },
      status: 500,
    });
  }
  if (
    post === null || post.postDate < windowStart(now) ||
    !circleAuthorView(post.candidate.authorKind, post.candidate.authorId)
  ) {
    return await failed({ body: { error: "post_not_found" }, status: 404 });
  }
  if (mute === null) {
    return await failed({
      body: { error: "practice_circle_failed" },
      status: 500,
    });
  }
  if (mute.authors.has(post.candidate.authorId)) {
    // 被你靜音的帳號的貼文整串不收留言（`canReply` 是 false）：它回你也看不到。取消靜音才能留言。
    return await failed({ body: { error: "author_muted" }, status: 409 });
  }

  // 全域留言：回留言、回分支節點（確認它接得上看得到的串）、路人貼文的插話人選都要；回她或
  // 城市帳號的貼文本身用不到，不讀。讀不完整就回錯誤（App 用同一個 id 重試）。
  // 被靜音帳號的留言看不到，也不能回、不會被換來回你（8.3）。AI 回覆的生成跟串詳情的懶補一樣用
  // 沒過濾的留言：送出時整條上文都看得到（看不到的回不了），兩份結果一樣，用同一份是為了一致。
  const parent = request.parent;
  let comments: CircleCommentView[] = [];
  let allComments: CircleCommentView[] = [];
  let postWaves: CircleThreadWave[] | undefined;
  if (parent.kind !== "post" || post.candidate.authorKind === "passerby") {
    const { waves, complete } = await threadsFor(deps.supabase, [
      post.candidate.key,
    ]);
    if (!complete) {
      logWarn("practice_circle_reply_thread_unavailable", {});
      return await failed({
        body: { error: "practice_circle_failed" },
        status: 500,
      });
    }
    postWaves = waves.get(post.candidate.key);
    const commentsOf = (mutedAuthors: ReadonlySet<string>) =>
      circleCommentViews({
        postKey: post.candidate.key,
        waves: postWaves ?? [],
        postedAt: new Date(post.candidate.postedAt),
        now,
        isViral: post.candidate.viral,
        mutedAuthors,
      });
    allComments = commentsOf(CIRCLE_NO_MUTE.authors);
    comments = mute.authors.size > 0 ? commentsOf(mute.authors) : allComments;
  }

  let target: CircleReplyTarget;
  if (parent.kind === "post") {
    target = {
      kind: "post",
      postAuthor: {
        kind: post.candidate.authorKind,
        id: post.candidate.authorId,
      },
      comments,
    };
  } else if (parent.kind === "comment") {
    const comment = comments.find((c) => c.key === parent.key);
    if (!comment) {
      return await failed({ body: { error: "parent_not_found" }, status: 404 });
    }
    target = { kind: "comment", comment, comments };
  } else {
    // 要是串詳情裡看得到的 AI 回覆：接得上貼文或看得到的留言、作者還在名冊裡（接不上的，
    // 你回了也看不到）。
    const node = branch.find((r) => r.id === parent.id);
    const visible = circleBranchViews({
      postKey: post.candidate.key,
      rows: branch,
      commentKeys: new Set(comments.map((c) => c.key)),
      mutedAuthors: mute.authors,
    }).some((view) => !view.mine && view.key === request.parentRef);
    if (!node || !visible) {
      return await failed({ body: { error: "parent_not_found" }, status: 404 });
    }
    target = { kind: "node", node };
  }

  const responder = circleReplyResponder({
    userId,
    replyId: request.replyId,
    postKey: post.candidate.key,
    target,
  });
  let herStanding: CircleHerStanding | null = null;
  if (responder?.kind === "her") {
    herStanding = await readHerStanding(deps.supabase, userId, responder.id);
    if (herStanding === null) {
      logWarn("practice_circle_reply_standing_unavailable", {});
      return await failed({
        body: { error: "practice_circle_failed" },
        status: 500,
      });
    }
  }
  const plan = circleReplyPlan({
    userId,
    replyId: request.replyId,
    text: request.text,
    now,
    responder,
    herStanding,
    aiRepliesTodayInThread: circleAiRepliesToday(
      branch,
      post.candidate.key,
      now,
    ),
  });
  const result = await insert(plan);
  // 監控回覆率用（PR-7c 的離線抽樣也看它）：只記決定與回應者的種類，不記內文與帳號。
  logInfo("practice_circle_reply", {
    outcome: result.kind === "posted" && result.aiCapped
      ? "ai_capped"
      : result.kind,
    responder: responder?.kind ?? null,
    swapped: responder?.swapped ?? false,
    decision: plan.decision,
  });
  // 決策閘說 reply、M2 建好了等生成的那一列：回應送出之後在背景生成（7.2）。重送與按讚不用；
  // 生成關著時連這一串都不組。
  if (
    deps.replyGeneration && result.kind === "posted" &&
    result.aiReplyId !== null && plan.ai?.action === "reply"
  ) {
    const aiReplyId = result.aiReplyId;
    const replyThread = replyThreadOf({
      deps,
      userId,
      post,
      waves: postWaves,
      comments: allComments,
      // 剛寫進去的這一則不在先前讀的分支裡，補上（AI 回的就是它）。
      branch: [...branch, {
        id: request.replyId,
        postKey: request.postKey,
        parentRef: request.parentRef,
        authorKind: "user",
        authorId: null,
        body: request.text,
        action: null,
        depth: null,
        createdAt: now.toISOString(),
        visibleAt: null,
      }],
      known: responder?.kind === "her" && herStanding
        ? { herId: responder.id, standing: herStanding }
        : undefined,
    });
    scheduleReplyGeneration(deps, (gen, deadlineAt) =>
      generateCircleAiReply({
        deps: gen,
        userId,
        aiReplyId,
        thread: replyThread,
        deadlineAt,
        stop: newCircleReplyStop(),
        source: "send",
      }));
  }
  return replyResult(result, request.replyId, limit, now);
}

/** M2 的結果換成回應；AI 有沒有要回、哪一位、什麼時候都不往外交。 */
function replyResult(
  result: CircleInsertReplyResult,
  replyId: string,
  limit: number,
  now: Date,
): CircleHandlerResult {
  const quota = (used: number) => ({
    used,
    limit,
    resetsAt: circleReplyQuotaResetsAt(now),
  });
  switch (result.kind) {
    case "posted":
    case "duplicate":
      return {
        body: {
          posted: true,
          capped: false,
          replyKey: `u:${replyId}`,
          quota: quota(result.repliesToday),
        },
        status: 200,
      };
    case "quota_exceeded":
      return {
        body: {
          posted: false,
          capped: true,
          replyKey: null,
          quota: quota(result.repliesToday),
        },
        status: 200,
      };
    case "post_not_found":
      return { body: { error: "post_not_found" }, status: 404 };
    case "parent_not_found":
      return { body: { error: "parent_not_found" }, status: 404 };
    case "error":
      logWarn("practice_circle_reply_failed", { error: result.message });
      return { body: { error: "practice_circle_failed" }, status: 500 };
  }
}

// ── 活動頁（8.5，PR-7e）────────────────────────────────────────────────────

/**
 * `practice_circle_activity`（8.5）：活動頁，AI 回你、AI 按你讚，新的在前（一頁 20 筆）。請求
 * `{cursor?, markSeen?}`；回 200 `{items, nextCursor, features, serverNow}`，第一頁帶 `markSeen` 時
 * 多一個 `seen`（已讀有沒有記下來）。
 *
 * - 只列 M2 給的：ready、到了顯示時刻、不是你靜音的帳號（靜音在 SQL 裡就排掉，跟未讀數一樣）。
 *   作者不在名冊了的整筆略過。
 * - 每一筆帶 AI 回應的是你的哪一則（`target`）：讀你在這幾串的分支，讀不到或過了期限照樣回，
 *   `target` 是 null。
 * - 未讀照讀這一頁之前的已讀時刻；讀不到時全部當已讀（不亂標未讀）。翻頁照第一頁的時刻（游標帶著），
 *   不受第一頁標已讀影響。
 * - 已讀（`markSeen`，只看第一頁）：標到這一頁最新那一筆的出現時刻（M2 只往後推、最多記到現在，
 *   精確到微秒），之後才出現的照樣是未讀。App 預先載入時不帶，打開活動頁才帶。一筆都沒有時不用標，
 *   `seen` 是 true；讀不到已讀時刻（這一頁全部當已讀顯示）時不標，`seen` 是 false，下次打開再標。
 *   已讀只改這位使用者自己的一列，不另計限流。
 * - 讀不到清單回 500 讓 App 重試。留言的旗標關著時 handler 不會送進來（照舊回 400
 *   `invalid_mode`）；這裡直接呼叫回 404。
 */
async function activity(args: {
  body: Record<string, unknown>;
  userId: string;
  now: Date;
  deps: CircleHandlerDeps;
}): Promise<CircleHandlerResult> {
  const { body, userId, now, deps } = args;
  if (!deps.repliesEnabled) {
    return {
      body: { error: "practice_circle_activity_unavailable" },
      status: 404,
    };
  }
  const request = parseCircleActivityRequest(body);
  const markSeen = request.markSeen && request.cursor === null;
  // 翻頁照第一頁的已讀時刻算未讀（游標帶著）；第一頁、或第一頁也不知道時才讀。
  const carried = request.cursor?.seenAt;
  const [rows, state] = await Promise.all([
    listCircleActivity(deps.supabase, userId, {
      before: request.cursor?.before ?? null,
      limit: CIRCLE_ACTIVITY_PAGE_SIZE,
    }),
    carried !== undefined ? Promise.resolve(null) : readPersonal(
      deps,
      "practice_circle_activity_state",
      (signal) => getCircleUserState(deps.supabase, userId, { signal }),
    ),
  ]);
  if (rows === null) {
    logWarn("practice_circle_activity_unavailable", {});
    return { body: { error: "practice_circle_failed" }, status: 500 };
  }
  const branch = rows.length === 0 ? [] : await readPersonal(
    deps,
    "practice_circle_activity_targets",
    (signal) =>
      listCircleBranch(
        deps.supabase,
        userId,
        rows.map((r) => r.postKey),
        { signal },
      ),
  );
  const ownReplies = branch === null ? null : new Map(
    branch.flatMap((r) =>
      r.authorKind === "user" && r.body !== null
        ? [[r.id, r.body] as [string, string]]
        : []
    ),
  );
  const seenAt: string | null | "unknown" = carried !== undefined
    ? carried
    : state === null
    ? "unknown"
    : state.activitySeenAt;
  const items = circleActivityItems({ rows, ownReplies, seenAt });
  let seen: boolean | null = null;
  if (markSeen) {
    const newest = circleActivitySeenAt(rows);
    if (newest === null) {
      seen = true;
    } else if (seenAt === "unknown") {
      // 讀不到已讀時刻：這一頁全部當已讀顯示，你沒看到哪幾筆是新的；不標，下次打開再標（未讀不會
      // 沒看到就被清掉）。讀不到已經記了 `practice_circle_activity_state_*`。
      seen = false;
    } else {
      seen = await markCircleActivitySeen(deps.supabase, userId, newest);
      if (!seen) logWarn("practice_circle_activity_seen_failed", {});
    }
  }
  const next = circleActivityNextCursor(
    rows,
    CIRCLE_ACTIVITY_PAGE_SIZE,
    seenAt,
  );
  return {
    body: {
      items,
      nextCursor: next ? encodeCircleActivityCursor(next) : null,
      ...(seen !== null ? { seen } : {}),
      features: featuresOf(deps),
      serverNow: now.toISOString(),
    },
    status: 200,
  };
}
