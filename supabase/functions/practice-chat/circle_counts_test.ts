// 生活圈模擬數字的測試（規格 6.4、4A.9）。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_VIRAL_LIKES_MAX,
  CIRCLE_VIRAL_LIKES_MIN,
  circleCommentLikeCount,
  circleFollowerCount,
  circleLikeGrowth,
  circlePostLikeCount,
} from "./circle_counts.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";

const HOUR = 3_600_000;
const POSTED = Date.UTC(2026, 11, 1, 2, 0, 0);

Deno.test("讚數成長：前 6 小時最快、48 小時後趨平", () => {
  assertEquals(circleLikeGrowth(0), 0);
  assertEquals(circleLikeGrowth(-3), 0);
  assert(circleLikeGrowth(6) > 0.6 && circleLikeGrowth(6) < 0.65);
  assertEquals(circleLikeGrowth(48), 1);
  assertEquals(circleLikeGrowth(500), 1);
  let previous = 0;
  for (let hour = 1; hour <= 48; hour++) {
    const value = circleLikeGrowth(hour);
    assert(value >= previous, `not monotonic at ${hour}`);
    previous = value;
  }
});

Deno.test("追蹤數：路人 30–5,000、城市帳號 1 萬–8 萬、她 300–3,000，可重現", () => {
  for (const passerby of CIRCLE_PASSERSBY) {
    const followers = circleFollowerCount(passerby.id, "passerby");
    assert(
      followers >= 30 && followers <= 5_000,
      `${passerby.id} ${followers}`,
    );
    assertEquals(circleFollowerCount(passerby.id, "passerby"), followers);
  }
  for (const account of CIRCLE_CITY_ACCOUNTS) {
    const followers = circleFollowerCount(account.id, "city");
    assert(
      followers >= 10_000 && followers <= 80_000,
      `${account.id} ${followers}`,
    );
  }
  const her = circleFollowerCount("practice_girl_001", "her");
  assert(her >= 300 && her <= 3_000);
});

Deno.test("爆文 48 小時內的讚數落在 8,000–30,000", () => {
  for (let index = 1; index <= 20; index++) {
    const likes = circlePostLikeCount({
      postKey: `c:pb_0${10 + index}:2026-12-01:0`,
      authorId: "pb_026",
      authorKind: "passerby",
      isViral: true,
      postedAtMs: POSTED,
      nowMs: POSTED + 48 * HOUR,
    });
    assert(
      likes >= CIRCLE_VIRAL_LIKES_MIN && likes <= CIRCLE_VIRAL_LIKES_MAX,
      `viral ${likes}`,
    );
  }
});

Deno.test("一般貼文的讚數隨時間只增不減，發文前是 0", () => {
  const input = {
    postKey: "c:pb_042:2026-12-01:0",
    authorId: "pb_042",
    authorKind: "passerby" as const,
    isViral: false,
    postedAtMs: POSTED,
  };
  assertEquals(circlePostLikeCount({ ...input, nowMs: POSTED - HOUR }), 0);
  let previous = 0;
  for (let hour = 0; hour <= 72; hour += 3) {
    const likes = circlePostLikeCount({
      ...input,
      nowMs: POSTED + hour * HOUR,
    });
    assert(likes >= previous, `drops at ${hour}h`);
    previous = likes;
  }
  assert(previous <= 5_000 * 0.12 * 3, `too many likes ${previous}`);
});

Deno.test("留言的讚數：越前面越多，爆文串的留言讚比較多", () => {
  const base = {
    commentKey: "c:pb_042:2026-12-01:0#w0.1",
    postedAtMs: POSTED,
    nowMs: POSTED + 48 * HOUR,
  };
  const first = circleCommentLikeCount({
    ...base,
    position: 0,
    postIsViral: true,
  });
  const later = circleCommentLikeCount({
    ...base,
    position: 8,
    postIsViral: true,
  });
  assert(first >= later, `${first} < ${later}`);
  assert(first >= 20 && first <= 2_000, `viral comment ${first}`);
  const ordinary = circleCommentLikeCount({
    ...base,
    position: 0,
    postIsViral: false,
  });
  assert(ordinary >= 0 && ordinary <= 40, `ordinary comment ${ordinary}`);
});
