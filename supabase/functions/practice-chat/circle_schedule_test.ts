// 生活圈每日計畫的測試（規格 4A.6、6.1、4A.9；純函式、零 DB）。

import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { addDaysToIsoDate } from "./circle_calendar.ts";
import {
  authorFitsType,
  circleDomain,
  type CircleDomainCode,
  circlePostType,
} from "./circle_content_types.ts";
import { circleCityAccount, circlePasserby } from "./circle_roster.ts";
import {
  CIRCLE_CITY_POSTS_PER_DAY,
  CIRCLE_PASSERBY_POSTS_PER_DAY,
  circleDailyPlan,
  type CirclePlannedPost,
  circlePostKey,
  circleScheduledViral,
  circleViralPostsOn,
  highEntertainmentShare,
} from "./circle_schedule.ts";

const ALL_CONDITIONAL: CircleDomainCode[] = [
  "D02",
  "D05",
  "D06",
  "D08",
  "D18",
  "D22",
];
const START = "2026-12-01";
const DAYS = 45;

function days(count = DAYS): string[] {
  return Array.from(
    { length: count },
    (_, index) => addDaysToIsoDate(START, index),
  );
}

function regular(plan: CirclePlannedPost[]): CirclePlannedPost[] {
  return plan.filter((post) => post.kind !== "viral");
}

Deno.test("同一天、同一組輸入重算得到同一份計畫；不同天不一樣", () => {
  const options = {
    enabledConditionalDomains: ALL_CONDITIONAL,
    viralLaunchDate: START,
  };
  assertEquals(
    circleDailyPlan("2026-12-03", options),
    circleDailyPlan("2026-12-03", options),
  );
  assertNotEquals(
    circleDailyPlan("2026-12-03", options),
    circleDailyPlan("2026-12-04", options),
  );
});

Deno.test("每天路人 40 則（含爆文）＋城市帳號 4 則，每人最多 1 則", () => {
  for (const conditional of [ALL_CONDITIONAL, []]) {
    for (const date of days()) {
      const plan = circleDailyPlan(date, {
        enabledConditionalDomains: conditional,
        viralLaunchDate: START,
      });
      const passerby = plan.filter((post) => post.kind !== "city");
      assertEquals(
        passerby.length,
        CIRCLE_PASSERBY_POSTS_PER_DAY,
        `${date} passerby`,
      );
      assertEquals(
        plan.filter((post) => post.kind === "city").length,
        CIRCLE_CITY_POSTS_PER_DAY,
        `${date} city`,
      );
      assertEquals(
        new Set(plan.map((post) => post.authorId)).size,
        plan.length,
        `${date} authors`,
      );
      assertEquals(
        new Set(plan.map(circlePostKey)).size,
        plan.length,
        `${date} keys`,
      );
    }
  }
});

Deno.test("有條件領域沒開就不排；開了 D02、D06 一天最多 2 則", () => {
  for (const date of days()) {
    const closed = regular(circleDailyPlan(date));
    assert(
      closed.every((post) => circleDomain(post.topicTag).tier === "open"),
      `${date} closed`,
    );
    const open = regular(
      circleDailyPlan(date, { enabledConditionalDomains: ALL_CONDITIONAL }),
    );
    for (const code of ["D02", "D06"] as const) {
      assert(
        open.filter((post) => post.topicTag === code).length <= 2,
        `${date} ${code}`,
      );
    }
  }
});

Deno.test("同一類型每天最多 1 則；形式 ≤ 15%、語氣 ≤ 25%", () => {
  for (const date of days()) {
    const posts = regular(
      circleDailyPlan(date, { enabledConditionalDomains: ALL_CONDITIONAL }),
    );
    assertEquals(
      new Set(posts.map((post) => post.postTypeId)).size,
      posts.length,
      `${date} types`,
    );
    const formats = new Map<string, number>();
    const tones = new Map<string, number>();
    for (const post of posts) {
      formats.set(post.format, (formats.get(post.format) ?? 0) + 1);
      tones.set(post.tone, (tones.get(post.tone) ?? 0) + 1);
    }
    for (const [format, count] of formats) {
      assert(count <= 6, `${date} ${format} ${count}`);
    }
    for (const [tone, count] of tones) {
      assert(count <= 10, `${date} ${tone} ${count}`);
    }
  }
});

Deno.test("路人寫的是自己常發的領域、而且符合類型的作者限制；城市帳號只寫開放領域", () => {
  for (const date of days(20)) {
    for (
      const post of circleDailyPlan(date, {
        enabledConditionalDomains: ALL_CONDITIONAL,
      })
    ) {
      if (post.kind === "passerby") {
        const author = circlePasserby(post.authorId)!;
        const type = circlePostType(post.postTypeId)!;
        assert(
          author.interests.includes(post.topicTag),
          `${date} ${post.authorId} ${post.topicTag}`,
        );
        assertEquals(type.domain, post.topicTag);
        assert(
          authorFitsType(author, type),
          `${date} ${post.authorId} ${post.postTypeId}`,
        );
      }
      if (post.kind === "city") {
        assert(circleCityAccount(post.authorId), post.authorId);
        assertEquals(post.riskTier, "open");
      }
    }
  }
});

Deno.test("事件日：相關領域配額加倍、城市帳號有一則事件題材", () => {
  const valentines = regular(
    circleDailyPlan("2026-02-14", {
      enabledConditionalDomains: ALL_CONDITIONAL,
    }),
  );
  const ordinary = regular(
    circleDailyPlan("2026-02-24", {
      enabledConditionalDomains: ALL_CONDITIONAL,
    }),
  );
  const count = (posts: CirclePlannedPost[], code: string) =>
    posts.filter((post) => post.topicTag === code).length;
  assert(
    count(valentines, "D01") > count(ordinary, "D01"),
    "D01 should grow on Valentine's Day",
  );
  assert(
    valentines.some((post) =>
      post.kind === "city" && post.eventId === "valentines"
    ),
  );
  const christmas = circleDailyPlan("2026-12-25");
  assert(
    christmas.some((post) =>
      post.kind === "city" && post.eventId === "christmas"
    ),
  );
});

Deno.test("爆文：從上線日起每天 2 則，V09 等到 5 月才發，20 則都只發一次", () => {
  const seen = new Map<string, string>();
  for (let offset = 0; offset < 200; offset++) {
    const date = addDaysToIsoDate(START, offset);
    const posts = circleViralPostsOn(date, START);
    if (offset < 9) assertEquals(posts.length, 2, date);
    for (const post of posts) {
      assert(!seen.has(post.id), `${post.id} twice`);
      seen.set(post.id, date);
    }
  }
  assertEquals(seen.size, 20);
  assertEquals(seen.get("V09"), "2027-05-01");
  assertEquals(circleViralPostsOn("2026-11-30", START), []);
});

Deno.test("爆文停用：排到的那天跳過，不影響其他天", () => {
  const day = (offset: number) => addDaysToIsoDate(START, offset);
  const before = Array.from(
    { length: 10 },
    (_, offset) =>
      circleViralPostsOn(day(offset), START).map((post) => post.id),
  );
  const target = before[3][0];
  const after = Array.from(
    { length: 10 },
    (_, offset) =>
      circleViralPostsOn(day(offset), START, [target]).map((post) => post.id),
  );
  for (let offset = 0; offset < 10; offset++) {
    assertEquals(
      after[offset],
      before[offset].filter((id) => id !== target),
      day(offset),
    );
  }
});

Deno.test("爆文作者當天的一般貼文讓位；爆文用自己的時段", () => {
  const plan = circleDailyPlan(START, { viralLaunchDate: START });
  const viral = plan.filter((post) => post.kind === "viral");
  assertEquals(viral.length, 2);
  for (const post of viral) {
    assertEquals(
      plan.filter((other) => other.authorId === post.authorId).length,
      1,
    );
    assertEquals(post.postTypeId, post.viralId);
  }
});

Deno.test("世界觀劇情：有開的領域會指定 1–2 則接這一集", () => {
  let assigned = 0;
  for (const date of days(28)) {
    const plan = circleDailyPlan(date, {
      enabledConditionalDomains: ALL_CONDITIONAL,
    });
    for (const post of plan.filter((candidate) => candidate.storyId !== null)) {
      assert(
        post.storyEpisode !== null && post.storyEpisode >= 0,
        `${date} ${post.storyId}`,
      );
      assigned++;
    }
  }
  assert(assigned >= 4, `story posts in 4 weeks: ${assigned}`);
});

Deno.test("同一類型同一作者 7 天內最多 2 則", () => {
  const date = "2026-12-10";
  const options = { enabledConditionalDomains: ALL_CONDITIONAL };
  const target = regular(circleDailyPlan(date, options)).find((post) =>
    post.kind === "passerby"
  )!;
  const recentPosts = [1, 2].map((back) => ({
    authorId: target.authorId,
    postTypeId: target.postTypeId,
    postDate: addDaysToIsoDate(date, -back),
  }));
  const plan = circleDailyPlan(date, { ...options, recentPosts });
  assert(
    !plan.some((post) =>
      post.authorId === target.authorId && post.postTypeId === target.postTypeId
    ),
  );
});

Deno.test("平均每天至少一半是高娛樂形式（4A.5）", () => {
  let total = 0;
  for (const date of days()) {
    total += highEntertainmentShare(
      circleDailyPlan(date, { enabledConditionalDomains: ALL_CONDITIONAL }),
    );
  }
  assert(
    total / DAYS >= 0.5,
    `average high-entertainment share ${total / DAYS}`,
  );
});

Deno.test("貼文鍵照 5.1 的格式", () => {
  assertEquals(
    circlePostKey({ authorId: "pb_017", postDate: "2026-11-27", slot: 1 }),
    "c:pb_017:2026-11-27:1",
  );
});

Deno.test("circleScheduledViral：只認排程真的排到的爆文格子，一般貼文與對不上的作者回 null", () => {
  const plan = circleDailyPlan("2026-12-10", { viralLaunchDate: "2026-12-09" });
  const viral = plan.find((post) => post.kind === "viral")!;
  const content = circleScheduledViral(viral);
  assert(content);
  assert(content.body.length > 0);
  assert(content.imageId.startsWith("viral_"));
  const regular = plan.find((post) => post.kind !== "viral")!;
  assertEquals(circleScheduledViral(regular), null);
  assertEquals(
    circleScheduledViral({ ...viral, authorId: regular.authorId }),
    null,
  );
  assertEquals(circleScheduledViral({ ...viral, viralId: null }), null);
});
