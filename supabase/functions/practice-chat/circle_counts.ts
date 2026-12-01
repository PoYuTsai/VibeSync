// 生活圈的模擬數字（規格 6.4、4A.9；純函式、零成本）。
//
// 讚數＝f(作者熱度, 貼文經過時間, 種子)：前 6 小時成長最快，48 小時後趨平。
// 使用者自己按的讚由 App 在畫面上 +1；別的使用者的讚不計入（per-user 層不互通）。

import { circlePasserby } from "./circle_roster.ts";
import { intBetween, rollUnit } from "./circle_random.ts";

export type CircleCountAuthorKind = "passerby" | "city" | "her";

/** 讚數成長到 48 小時後趨平。 */
export const CIRCLE_LIKE_GROWTH_HOURS = 48;
/** 成長的時間常數（小時）：約 6 小時長到六成多。 */
const GROWTH_TAU_HOURS = 6;
/** 爆文 48 小時內的讚數範圍（4A.9）。 */
export const CIRCLE_VIRAL_LIKES_MIN = 8_000;
export const CIRCLE_VIRAL_LIKES_MAX = 30_000;

const FOLLOWER_RANGE: Readonly<
  Record<CircleCountAuthorKind, readonly [number, number]>
> = {
  passerby: [30, 5_000],
  city: [10_000, 80_000],
  her: [300, 3_000],
};

/** 0–1：從貼文發出到現在，讚數長到最終值的幾成。 */
export function circleLikeGrowth(hoursSincePost: number): number {
  if (!(hoursSincePost > 0)) return 0;
  const hours = Math.min(hoursSincePost, CIRCLE_LIKE_GROWTH_HOURS);
  const full = 1 - Math.exp(-CIRCLE_LIKE_GROWTH_HOURS / GROWTH_TAU_HOURS);
  return (1 - Math.exp(-hours / GROWTH_TAU_HOURS)) / full;
}

function logInterpolate(min: number, max: number, unit: number): number {
  return min * Math.pow(max / min, Math.min(1, Math.max(0, unit)));
}

/**
 * 追蹤數：路人 30–5,000、城市帳號 1 萬–8 萬、她 300–3,000。
 * 路人依名冊的發文頻率調整：越常發文，追蹤數越偏高；整體偏向小帳號。
 */
export function circleFollowerCount(
  authorId: string,
  kind: CircleCountAuthorKind,
): number {
  const [min, max] = FOLLOWER_RANGE[kind];
  let unit = rollUnit(`${authorId}|circle|followers`);
  if (kind === "passerby") {
    const activity = (circlePasserby(authorId)?.postRate ?? 2.5) / 5;
    unit = Math.pow(0.7 * unit + 0.3 * activity, 1.4);
  }
  return Math.round(logInterpolate(min, max, unit));
}

export interface CirclePostLikeInput {
  postKey: string;
  authorId: string;
  authorKind: CircleCountAuthorKind;
  isViral: boolean;
  postedAtMs: number;
  nowMs: number;
}

/** 一則貼文目前的讚數。 */
export function circlePostLikeCount(input: CirclePostLikeInput): number {
  const growth = circleLikeGrowth((input.nowMs - input.postedAtMs) / 3_600_000);
  let target: number;
  if (input.isViral) {
    target = intBetween(
      `${input.postKey}|circle|viral_likes`,
      CIRCLE_VIRAL_LIKES_MIN,
      CIRCLE_VIRAL_LIKES_MAX,
    );
  } else {
    const followers = circleFollowerCount(input.authorId, input.authorKind);
    // 互動率 1%–12%，少數貼文意外小爆（×3）。
    const rate = 0.01 + 0.11 * rollUnit(`${input.postKey}|circle|like_rate`);
    const spike = rollUnit(`${input.postKey}|circle|like_spike`) < 0.05 ? 3 : 1;
    target = Math.max(1, Math.round(followers * rate * spike));
  }
  return Math.floor(target * growth);
}

export interface CircleCommentLikeInput {
  commentKey: string;
  /** 在串裡的位置，0＝第一則。越前面的留言讚越多。 */
  position: number;
  postIsViral: boolean;
  postedAtMs: number;
  nowMs: number;
}

/** 一則留言目前的讚數。 */
export function circleCommentLikeCount(input: CircleCommentLikeInput): number {
  const growth = circleLikeGrowth((input.nowMs - input.postedAtMs) / 3_600_000);
  const [min, max] = input.postIsViral ? [20, 2_000] : [0, 40];
  const base = logInterpolate(
    Math.max(1, min),
    max,
    rollUnit(`${input.commentKey}|circle|comment_likes`),
  );
  const decay = 1 / (1 + 0.35 * Math.max(0, input.position));
  return Math.floor((min === 0 ? base - 1 : base) * decay * growth);
}
