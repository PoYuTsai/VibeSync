// 生活圈 prompt 的自測：共用規則逐字固定（吃得到快取）、該給的資訊都在、骨架逐則列出。
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { PROMPT_LEAK_DEFENSE_DIRECTIVE } from "../_shared/prompt_leak_guard.ts";
import { circleFormat, circlePostType } from "./circle_content_types.ts";
import {
  buildCirclePostMessages,
  buildCircleThreadMessages,
  CIRCLE_PROMPT_SENTINELS,
  circleCommentRef,
  circleThreadMaxTokens,
} from "./circle_prompt.ts";
import { circlePasserby } from "./circle_roster.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import { circleDailyPlan } from "./circle_schedule.ts";
import {
  circleThreadCast,
  type CircleThreadPostInfo,
  circleThreadSkeleton,
} from "./circle_thread_plan.ts";

const PLAN = circleDailyPlan("2026-12-10", {
  enabledConditionalDomains: ["D02", "D05", "D06", "D08", "D18", "D22"],
  viralLaunchDate: "2026-12-09",
});

Deno.test("貼文 prompt：system 逐字固定、帶 sentinel 與防外洩指令；user 有名冊卡、角度、字數", () => {
  const regular = PLAN.filter((p) => p.kind !== "viral");
  const [first, second] = regular;
  const a = buildCirclePostMessages(first);
  const b = buildCirclePostMessages(second);
  assertEquals(a[0].content, b[0].content, "共用規則逐字固定");
  for (const sentinel of CIRCLE_PROMPT_SENTINELS) {
    assert(a[0].content.includes(sentinel));
  }
  assert(a[0].content.includes(PROMPT_LEAK_DEFENSE_DIRECTIVE.trim()));
  // 開放領域不審稿，prompt 是唯一的語意防線：3.3 的邊界都要寫進共用規則。
  for (
    const rule of ["政黨", "PUA", "信仰對錯", "陰謀論", "危險行為", "私訊"]
  ) {
    assert(a[0].content.includes(rule), rule);
  }
  for (const post of regular) {
    const [, user] = buildCirclePostMessages(post);
    const format = circleFormat(post.format as never);
    assert(
      user.content.includes(`長度：${format.minChars}–${format.maxChars} 字`),
    );
    assert(user.content.includes(circlePostType(post.postTypeId)!.angle));
    const author = circlePasserby(post.authorId);
    if (author) assert(user.content.includes(`暱稱：${author.displayName}`));
    if (post.riskTier === "conditional") {
      assert(user.content.includes("這個題材的專屬規則"));
    } else assert(!user.content.includes("這個題材的專屬規則"));
  }
});

Deno.test("爆文不呼叫模型：拿爆文去組 prompt 直接丟錯", () => {
  const viral = PLAN.find((p) => p.kind === "viral")!;
  assertThrows(
    () => buildCirclePostMessages(viral),
    Error,
    "circle_viral_is_curated",
  );
});

Deno.test("留言串 prompt：骨架逐則列出、前幾波的留言照編號列出；吵架串與爆文另有說明", () => {
  const post: CircleThreadPostInfo = {
    postKey: "c:pb_010:2026-12-10:0",
    kind: "viral",
    authorId: "pb_010",
    topicTag: "D05",
    format: "viral",
    threadRules: ["d05_rules"],
  };
  const cast = circleThreadCast(post, 3);
  const existing = [{
    n: 1,
    parent_n: null,
    author_kind: "passerby" as const,
    author_id: cast[0].id,
    body: "搬板凳",
    offset_min: 10,
  }];
  const skeleton = circleThreadSkeleton({
    post,
    heat: 3,
    wave: 1,
    cast,
    existing,
  });
  const [system, user] = buildCircleThreadMessages({
    post,
    body: "爆文內容",
    heat: 3,
    wave: 1,
    cast,
    skeleton,
    existing,
  });
  for (const sentinel of CIRCLE_PROMPT_SENTINELS) {
    assert(system.content.includes(sentinel));
  }
  const section = user.content.slice(user.content.indexOf("【留言骨架】"));
  assertEquals(
    [...section.matchAll(/^(c\d+)｜/gm)].map((m) => m[1]),
    skeleton.map((item) => circleCommentRef(item.n)),
  );
  assert(user.content.includes("c1｜"));
  assert(user.content.includes("【這串會吵起來】"));
  assert(user.content.includes("【這是一則爆文】"));
  assert(user.content.includes("【這是隔天才長出來的留言】"));
  assert(user.content.includes("不可以寫個股名稱與代號"));
});

Deno.test("留言串的 maxTokens 依則數，有上限", () => {
  assertEquals(circleThreadMaxTokens(4), 400);
  assertEquals(circleThreadMaxTokens(16), 1_360);
  assertEquals(circleThreadMaxTokens(40), 1_400);
});

Deno.test("她的貼文串 prompt：附上她的公開邊界與說話的樣子，留言者要友善", () => {
  const girl = GIRL_PROFILES[0];
  const post: CircleThreadPostInfo = {
    postKey: `g:${girl.profileId}:2026-12-10:0`,
    kind: "her",
    authorId: girl.profileId,
    topicTag: "D23",
    format: "her",
    threadRules: [],
  };
  const cast = circleThreadCast(post, 1);
  const skeleton = circleThreadSkeleton({
    post,
    heat: 1,
    wave: 0,
    cast,
    existing: [],
  });
  const [, user] = buildCircleThreadMessages({
    post,
    body: "今天下班看到很美的晚霞",
    heat: 1,
    wave: 0,
    cast,
    skeleton,
    existing: [],
  });
  assert(user.content.includes(`作者：${girl.displayName}`));
  assert(user.content.includes("說話的樣子："));
  assert(user.content.includes("【作者是她】"));
  for (
    const rule of [
      "不提私訊內容",
      "不叫任何人私訊她",
      "不用暱稱或親密稱呼",
      "不碰政治",
    ]
  ) {
    assert(user.content.includes(rule), rule);
  }
  assert(user.content.includes("留言者對她要友善"));
});
