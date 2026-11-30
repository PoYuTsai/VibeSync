// 生活圈全域表（migration M1：20261130140000_practice_circle_global.sql）的 TS 側常數。
//
// migration 裡的每一個上限都從這裡來，PR-4 的 Edge 也讀同一份。兩邊由
// circle_global_migration_source_test.ts 雙向比對：SQL 的數字要等於這裡的常數，
// 這裡的常數也都要在 SQL 找得到，任何一邊改了另一邊沒跟上就會紅。
// 純資料，不碰 DB、不呼叫模型。
import {
  CIRCLE_CITY_POSTS_PER_DAY,
  CIRCLE_PASSERBY_POSTS_PER_DAY,
} from "./circle_schedule.ts";

/** 每列最多幾次模型呼叫（認領就 +1，同 practice_moment_posts）。 */
export const CIRCLE_MAX_ATTEMPTS = 3;

/** 每位作者每天的 slot 數（slot 0–1）。 */
export const CIRCLE_SLOT_COUNT = 2;

/**
 * 全站每日帳本的硬上限（規格 11.1）。DB 用 CHECK 鎖死，Edge 傳的每日上限不能超過它。
 * - 貼文：每天 44 則（路人 40、城市帳號 4）× 每則最多 3 次＝132 次認領。
 * - 留言串：每天 400 次認領。
 * - 審稿：每天 200 次（4A.7）。
 */
export const CIRCLE_DAILY_LEDGER_CAPS = {
  post: (CIRCLE_PASSERBY_POSTS_PER_DAY + CIRCLE_CITY_POSTS_PER_DAY) *
    CIRCLE_MAX_ATTEMPTS,
  thread: 400,
  review: 200,
} as const;

export type CircleLedgerKind = keyof typeof CIRCLE_DAILY_LEDGER_CAPS;

/** 貼文內文的 DB 上限（縱深防禦；產品長度依形式，最長 200 字加 10% 容差）。 */
export const CIRCLE_POST_BODY_DB_MAX_CHARS = 300;

/** 一波留言最多幾則（爆文串最多 16 則，一般熱度 3 最多 12 則）。 */
export const CIRCLE_THREAD_MAX_COMMENTS_PER_WAVE = 16;

/** 單則留言的 DB 上限（縱深防禦；產品守門是 2–60 字）。 */
export const CIRCLE_COMMENT_BODY_DB_MAX_CHARS = 80;

/** 留言相對貼文的分鐘數上限：第三波在第三天，取 4 天當天花板。 */
export const CIRCLE_COMMENT_OFFSET_MAX_MINUTES = 4 * 24 * 60;

/** 一波留言裡留言編號的上限（跨波連號，三波合計也遠小於這個數）。 */
export const CIRCLE_COMMENT_NUMBER_MAX = 999;

/** 熱度 0–3（4A.5）；她的貼文只會是 0–1（6.3）。 */
export const CIRCLE_THREAD_MAX_HEAT = 3;
export const CIRCLE_HER_THREAD_MAX_HEAT = 1;

/** 波數：0 初始、1 第二波、2 只給爆文的第三波（4A.9）。她的貼文最多到第二波。 */
export const CIRCLE_THREAD_MAX_WAVE = 2;
export const CIRCLE_HER_THREAD_MAX_WAVE = 1;

/** 讀取 RPC 的上限：一頁貼文最多 100 則、一次最多拿 100 串。 */
export const CIRCLE_LIST_POSTS_MAX_LIMIT = 100;
export const CIRCLE_LIST_THREADS_MAX_KEYS = 100;

/** 認領租約的上限（秒）；預設 120 秒，同 practice_moment_posts。 */
export const CIRCLE_RESERVE_LEASE_DEFAULT_SECONDS = 120;
export const CIRCLE_RESERVE_LEASE_MAX_SECONDS = 3600;

/** 貼文狀態查詢一次最多跨幾天（p_until − p_since），跟 feed 的 7 天一致。 */
export const CIRCLE_STATE_LIST_MAX_DAY_SPAN = 7;

/**
 * DB 去頭尾空白用的樣式，字元集跟 JS 的 `String.prototype.trim` 相同
 * （PG 的 btrim 只去 ASCII 空格，換行與全形空白會被當成內容）。
 * 用法：`regexp_replace(x, CIRCLE_DB_TRIM_PATTERN, '', 'g')`。
 */
export const CIRCLE_DB_TRIM_PATTERN = String
  .raw`^[\s   -     　﻿]+|[\s   -     　﻿]+$`;

/** 有條件領域（4A.3）；M1 的 risk_tier CHECK 跟它雙向比對。 */
export const CIRCLE_CONDITIONAL_DOMAIN_CODES = [
  "D02",
  "D05",
  "D06",
  "D08",
  "D18",
  "D22",
] as const;

/** 爆文寫進 DB 的固定值（4A.9）：不呼叫模型、人工選定。 */
export const CIRCLE_VIRAL_FORMAT = "viral";
export const CIRCLE_VIRAL_TONE = "viral";
export const CIRCLE_VIRAL_MODEL = "curated";
export const CIRCLE_VIRAL_REVIEW_STATUS = "curated";

/** 留言作者的種類：路人、城市帳號、她（只在她自己的貼文串裡）。 */
export const CIRCLE_COMMENT_AUTHOR_KINDS = ["passerby", "city", "her"] as const;
export type CircleCommentAuthorKind =
  (typeof CIRCLE_COMMENT_AUTHOR_KINDS)[number];

/** 存進 `practice_circle_threads.comments` 的一則留言（5.2）。 */
export interface CircleStoredComment {
  /** 留言編號，跨波連號、嚴格遞增。 */
  n: number;
  /** 回覆哪一則（可以是前一波的）；頂層留言是 null。 */
  parent_n: number | null;
  author_kind: CircleCommentAuthorKind;
  author_id: string;
  body: string;
  /** 相對貼文的分鐘數，由 Edge 依種子算好。 */
  offset_min: number;
}
