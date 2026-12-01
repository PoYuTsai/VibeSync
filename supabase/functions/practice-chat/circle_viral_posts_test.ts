// 生活圈爆文庫資料的測試（規格 4A.9、D34–D39；純資料）。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { isCircleDomainCode } from "./circle_content_types.ts";
import { circlePasserby } from "./circle_roster.ts";
import {
  CIRCLE_VIRAL_POSTS,
  CIRCLE_VIRAL_POSTS_PER_DAY,
  circleViralPost,
  isCircleViralPostTypeId,
} from "./circle_viral_posts.ts";

const IMAGE_DIR = new URL(
  "../../storage/practice-moment-images/stock/v1/",
  import.meta.url,
);
const DAY_PARTS = new Set([
  "morning",
  "noon",
  "afternoon",
  "early_evening",
  "evening",
  "late_night",
]);

Deno.test("20 則、編號依序、每天 2 則（D39）", () => {
  assertEquals(CIRCLE_VIRAL_POSTS.length, 20);
  CIRCLE_VIRAL_POSTS.forEach((post, index) => {
    assertEquals(post.id, `V${String(index + 1).padStart(2, "0")}`);
    assert(isCircleViralPostTypeId(post.id));
  });
  assertEquals(CIRCLE_VIRAL_POSTS_PER_DAY, 2);
  assert(!isCircleViralPostTypeId("C001"));
  assertEquals(circleViralPost("V09")?.season, "summer");
});

Deno.test("發文者都在名冊裡而且不重複", () => {
  const authors = CIRCLE_VIRAL_POSTS.map((post) => post.authorId);
  assertEquals(new Set(authors).size, 20);
  for (const post of CIRCLE_VIRAL_POSTS) {
    assert(circlePasserby(post.authorId), `${post.id} ${post.authorId}`);
  }
});

Deno.test("領域、時段、季節都是合法值；只有 V09 限夏天", () => {
  for (const post of CIRCLE_VIRAL_POSTS) {
    assert(isCircleDomainCode(post.topicTag), post.id);
    for (const tag of post.extraTags) {
      assert(isCircleDomainCode(tag), `${post.id} ${tag}`);
    }
    assert(post.dayParts.length > 0, post.id);
    for (const part of post.dayParts) {
      assert(DAY_PARTS.has(part), `${post.id} ${part}`);
    }
  }
  assertEquals(
    CIRCLE_VIRAL_POSTS.filter((post) => post.season === "summer").map((post) =>
      post.id
    ),
    ["V09"],
  );
});

Deno.test("原文：1–300 字（DB 上限）、分段、改掉了真名與品牌（「脆」D26 允許）", () => {
  for (const post of CIRCLE_VIRAL_POSTS) {
    assert(
      post.text.length >= 1 && post.text.length <= 300,
      `${post.id} length ${post.text.length}`,
    );
    assert(post.text.includes("\n\n"), `${post.id} paragraphs`);
    for (const banned of ["金城武", "Uber", "YouTube"]) {
      assert(!post.text.includes(banned), `${post.id} ${banned}`);
    }
  }
  assert(circleViralPost("V11")?.text.startsWith("剛剛叫車，"));
  assert(circleViralPost("V19")?.text.startsWith("昨天在脆上抱怨"));
});

Deno.test("配圖都在 Storage 素材資料夾裡", async () => {
  for (const post of CIRCLE_VIRAL_POSTS) {
    assertEquals(post.imageId, `viral_${post.id.slice(1)}`);
    const stat = await Deno.stat(new URL(`${post.imageId}.webp`, IMAGE_DIR));
    assert(
      stat.isFile && stat.size > 0 && stat.size <= 320 * 1024,
      `${post.imageId}.webp`,
    );
  }
});

Deno.test("容易吵成性別戰的套 D02 演員規則，碰到錢的套 D05", () => {
  const rules = Object.fromEntries(
    CIRCLE_VIRAL_POSTS.filter((post) => post.threadRules.length > 0).map((
      post,
    ) => [post.id, post.threadRules]),
  );
  assertEquals(rules, {
    V01: ["d05_rules"],
    V11: ["d02_actor_rules"],
    V14: ["d05_rules"],
    V16: ["d02_actor_rules"],
    V20: ["d05_rules"],
  });
});
