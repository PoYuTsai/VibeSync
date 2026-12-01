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
 * 使用者的分支與按讚（D9、12.1）：滿這麼多天就刪。分支以「一位使用者在一則貼文底下」為
 * 單位，最早的一列滿了就整個分支一起刪。
 */
export const CIRCLE_USER_DATA_RETENTION_DAYS = 30;

/** 回報（D14）：每週人工看一次，留這麼多天（5.4）。 */
export const CIRCLE_REPORT_RETENTION_DAYS = 180;

/** pg_cron 的 job 名稱。重跑 migration 時先 unschedule 同名的，不會排出兩個。 */
export const CIRCLE_RETENTION_JOB_NAME = "purge-practice-circle-expired";

/**
 * 每天一次的排程（pg_cron 用 UTC）：UTC 20:23＝台北 04:23。避開整點，也不跟既有的
 * cleanup job（每小時 :17、每天 04:10 UTC）撞在同一分鐘。
 */
export const CIRCLE_RETENTION_CRON = "23 20 * * *";
