// 生活圈保留期（migration M3：20261201130000_practice_circle_retention.sql）的 TS 側常數。
//
// migration 裡的每一個天數、排程與 job 名稱都從這裡來。兩邊由
// circle_retention_migration_source_test.ts 雙向比對：SQL 的數字要等於這裡的常數，
// 這裡的常數也都要在 SQL 找得到，任何一邊改了另一邊沒跟上就會紅。
// 純資料，不碰 DB。

/**
 * 生活圈貼文與每則貼文的全域留言串：依貼文的台北日期，比今天早超過這麼多天就刪（5.4）。
 * feed 與個人頁只看 7 天。爆文不刪（「每則全站一次」要靠那一列）。
 */
export const CIRCLE_GLOBAL_RETENTION_DAYS = 30;

/**
 * 使用者的分支與按讚（D9、12.1）：不會留超過這麼多天。分支以「一位使用者在一則貼文底下」為
 * 單位，最早的一列快到期就整個分支一起刪。
 */
export const CIRCLE_USER_DATA_RETENTION_DAYS = 30;

/** 回報（D14）：每週人工看一次，不會留超過這麼多天（5.4）。 */
export const CIRCLE_REPORT_RETENTION_DAYS = 180;

/**
 * 排程每小時一次，所以提前這麼多分鐘刪：兩次排程之間到期的，也不會留超過保留期。
 * 只用在使用者的資料與回報（看 created_at）；貼文與留言串看日期，不需要。
 */
export const CIRCLE_RETENTION_MARGIN_MINUTES = 60;

/** pg_cron 的 job 名稱。重跑 migration 時先 unschedule 同名的，不會排出兩個。 */
export const CIRCLE_RETENTION_JOB_NAME = "purge-practice-circle-expired";

/**
 * 排程：每小時的 :53。某一次失敗，下一小時會再刪一次。這一分鐘沒有其他 pg_cron job 用
 * （原始碼測試掃過所有 migration 的排程）。
 */
export const CIRCLE_RETENTION_CRON = "53 * * * *";
