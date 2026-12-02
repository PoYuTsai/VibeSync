// 生活圈 per-user 層（migration M2：20261201120000_practice_circle_user_layer.sql）的 TS 側常數。
//
// migration 裡的每一個上限都從這裡來，PR-7 的 Edge 也讀同一份。兩邊由
// circle_user_layer_migration_source_test.ts 雙向比對：SQL 的數字要等於這裡的常數，
// 這裡的常數也都要在 SQL 找得到，任何一邊改了另一邊沒跟上就會紅。
// 純資料，不碰 DB、不呼叫模型。

/** 使用者回覆的長度上限（7.2：1–140 字）。 */
export const CIRCLE_USER_REPLY_MAX_CHARS = 140;

/** AI 回覆的 DB 上限（縱深防禦；產品守門是 2–60 字，7.6）。 */
export const CIRCLE_AI_REPLY_MAX_CHARS = 80;

/** 每則 AI 回覆最多幾次模型呼叫（7.2：2 次都失敗就 exhausted，那一則就不回）。 */
export const CIRCLE_AI_REPLY_MAX_ATTEMPTS = 2;

/**
 * 每位使用者每個台北日最多存幾則回覆（5.3 的每日存放上限）。方案額度由 Edge 傳進
 * `insert_practice_circle_user_reply` 的 p_daily_quota，超過這個硬上限 DB 直接拒絕。
 */
export const CIRCLE_USER_REPLY_DAILY_HARD_CAP = 100;

/**
 * 方案的每日留言額度（D7）。Bruce 選定（2026-12-01）：算「送出的留言」，每送一則就扣
 * 一次，不管 AI 最後有沒有回；台北午夜重置（11.4）。Edge 依方案傳給 DB，DB 只鎖硬上限。
 */
export const CIRCLE_REPLY_TIER_DAILY_QUOTAS = {
  free: 5,
  starter: 20,
  essential: 40,
} as const;

/** AI 回覆的 per-user 限流（11.1）：increment_model_usage 的 scope 與硬上限。 */
export const CIRCLE_REPLY_RATE_SCOPE = "practice_circle_reply";
export const CIRCLE_REPLY_RATE_LIMITS = { perMinute: 6, perDay: 60 } as const;

/** 按讚、回報的每日上限（台北日），靜音帳號的上限（5.3）。 */
export const CIRCLE_LIKE_DAILY_CAP = 500;
export const CIRCLE_REPORT_DAILY_CAP = 50;
export const CIRCLE_MUTED_AUTHORS_MAX = 200;
/** 領域 D01–D24，全部靜音也就 24 個。 */
export const CIRCLE_MUTED_TOPICS_MAX = 24;

/** AI 回覆的深度（這條分支裡 AI 已經回過幾次）上限。 */
export const CIRCLE_AI_REPLY_MAX_DEPTH = 255;

/**
 * 同一串、同一位使用者、同一個台北日，走模型的 AI 回覆最多幾次（7.4）。DB 在寫入時數，
 * 滿了照樣存使用者的回覆、不建 AI 列（outcome ai_capped）。決策閘直接給的按讚不算。
 */
export const CIRCLE_THREAD_DAILY_AI_REPLY_CAP = 6;

/**
 * AI 回覆的 visible_at 最多比現在晚幾分鐘：延遲最長 14 小時（7.5），多留 1 小時緩衝。
 * 也容許比現在早一點（兩邊時鐘差）。
 */
export const CIRCLE_AI_REPLY_VISIBLE_MAX_AHEAD_MINUTES = 15 * 60;
export const CIRCLE_CLOCK_SKEW_MINUTES = 5;

/** 讀取 RPC 的上限：一次最多 100 串的分支、活動頁一頁最多 50 筆、足跡最多 30 筆。 */
export const CIRCLE_BRANCH_LIST_MAX_KEYS = 100;
export const CIRCLE_ACTIVITY_PAGE_MAX = 50;
export const CIRCLE_FOOTPRINT_MAX_ROWS = 30;
/** 足跡記憶讀近 7 天（10.1），DB 容許到 8 天。 */
export const CIRCLE_FOOTPRINT_MAX_WINDOW_DAYS = 8;

/** likedByMe 一次最多查幾個鍵（一頁貼文加上一串的留言與分支節點都放得下）。 */
export const CIRCLE_LIKES_LIST_MAX_KEYS = 500;

/** 互動話題加權（8.1）讀近 14 天，DB 容許到 15 天；最多 500 筆。 */
export const CIRCLE_INTERACTIONS_MAX_WINDOW_DAYS = 15;
export const CIRCLE_INTERACTIONS_MAX_ROWS = 500;

/** AI 回覆認領的租約（秒）：預設 120、最長 3600，同 M1。 */
export const CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS = 120;
export const CIRCLE_AI_REPLY_LEASE_MAX_SECONDS = 3600;

/**
 * 回報的固定原因（D14；Bruce 選定，2026-12-01）：不舒服或冒犯、色情或騷擾、頭像像真實
 * 人物、假消息或誤導、其他。
 */
export const CIRCLE_REPORT_REASONS = [
  "offensive",
  "sexual_or_harassment",
  "avatar_real_person",
  "misinformation",
  "other",
] as const;
export type CircleReportReason = (typeof CIRCLE_REPORT_REASONS)[number];

/** 按讚的對象：貼文、全域留言、分支節點（AI 給你的回覆）。 */
export const CIRCLE_LIKE_TARGET_KINDS = ["post", "comment", "reply"] as const;
export type CircleLikeTargetKind = (typeof CIRCLE_LIKE_TARGET_KINDS)[number];

/** 分支裡的作者：使用者自己，或回他的 AI（她的種類跟 M1 一致叫 her）。 */
export const CIRCLE_REPLY_AUTHOR_KINDS = [
  "user",
  "her",
  "passerby",
  "city",
] as const;
export type CircleReplyAuthorKind = (typeof CIRCLE_REPLY_AUTHOR_KINDS)[number];

/** AI 的決定（7.4）：閘說 reply，模型仍可以改成 like 或 ignore。 */
export const CIRCLE_AI_REPLY_ACTIONS = ["reply", "like", "ignore"] as const;
export type CircleAiReplyAction = (typeof CIRCLE_AI_REPLY_ACTIONS)[number];

/** 列的狀態：使用者 posted；AI pending、ready、skipped（ignore）、exhausted。 */
export const CIRCLE_REPLY_STATUSES = [
  "posted",
  "pending",
  "ready",
  "skipped",
  "exhausted",
] as const;
export type CircleReplyStatus = (typeof CIRCLE_REPLY_STATUSES)[number];

/** 靜音的種類：帳號（作者 id）或話題（領域代碼）。 */
export const CIRCLE_MUTE_KINDS = ["author", "topic"] as const;
export type CircleMuteKind = (typeof CIRCLE_MUTE_KINDS)[number];

/** 分支節點的鍵：`u:{uuid}`（5.1；uuid 一律小寫）。 */
export function circleBranchNodeRef(id: string): string {
  return `u:${id.toLowerCase()}`;
}
