// 生活圈留言串結構的自測：規格 4A.5、6.3、4A.9 的範圍，以及大量貼文鍵下的不變式。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import type { CircleDomainCode } from "./circle_content_types.ts";
import type { CircleStoredComment } from "./circle_db_contract.ts";
import {
  CIRCLE_PASSERSBY,
  circlePasserby,
  isCircleAuthorId,
} from "./circle_roster.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import {
  CIRCLE_HER_POST_TOPIC,
  circleThreadCast,
  circleThreadHeat,
  circleThreadMaxLayers,
  circleThreadMaxWave,
  type CircleThreadPostInfo,
  circleThreadSkeleton,
  circleThreadWaveDueAt,
  circleThreadWaveSize,
} from "./circle_thread_plan.ts";

const DOMAINS: CircleDomainCode[] = ["D02", "D05", "D06", "D12", "D13", "D01"];
const FORMATS = [
  "F06",
  "F04",
  "F01",
  "F02",
  "F09",
  "F19",
  "F07",
  "F22",
] as const;

function posts(count: number): CircleThreadPostInfo[] {
  const result: CircleThreadPostInfo[] = [];
  for (let i = 0; i < count; i++) {
    const author = CIRCLE_PASSERSBY[i % CIRCLE_PASSERSBY.length].id;
    const date = `2026-12-${String(1 + (i % 28)).padStart(2, "0")}`;
    result.push({
      postKey: `c:${author}:${date}:${i % 2}`,
      kind: "passerby",
      authorId: author,
      topicTag: DOMAINS[i % DOMAINS.length],
      format: FORMATS[i % FORMATS.length],
      threadRules: [],
    });
    result.push({
      postKey: `c:city_taipei:${date}:${i % 2}`,
      kind: "city",
      authorId: "city_taipei",
      topicTag: DOMAINS[(i + 1) % DOMAINS.length],
      format: FORMATS[(i + 3) % FORMATS.length],
      threadRules: [],
    });
    const girl = GIRL_PROFILES[i % GIRL_PROFILES.length].profileId;
    result.push({
      postKey: `g:${girl}:${date}:${i % 2}`,
      kind: "her",
      authorId: girl,
      topicTag: CIRCLE_HER_POST_TOPIC,
      format: "her",
      threadRules: [],
    });
    result.push({
      postKey: `c:${author}:${date}:${(i + 1) % 2}`,
      kind: "viral",
      authorId: author,
      topicTag: DOMAINS[(i + 2) % DOMAINS.length],
      format: "viral",
      threadRules: i % 3 === 0 ? ["d02_actor_rules"] : [],
    });
  }
  return result;
}

const SAMPLE = posts(300);

Deno.test("同一則貼文重算一定得到同一份結構", () => {
  for (const post of SAMPLE.slice(0, 60)) {
    const heat = circleThreadHeat(post);
    assertEquals(circleThreadHeat(post), heat);
    const cast = circleThreadCast(post, heat);
    assertEquals(circleThreadCast(post, heat), cast);
    assertEquals(
      circleThreadSkeleton({ post, heat, wave: 0, cast, existing: [] }),
      circleThreadSkeleton({ post, heat, wave: 0, cast, existing: [] }),
    );
  }
});

Deno.test("熱度：爆文固定 3；感謝文、求推薦、開箱不會吵起來；大戰只出現在戰文類", () => {
  const counts = { fight: 0, fightHot: 0 };
  for (const post of SAMPLE) {
    const heat = circleThreadHeat(post);
    assert(heat >= 0 && heat <= 3);
    if (post.kind === "viral") assertEquals(heat, 3);
    else if (["F04", "F15", "F19"].includes(post.format)) assert(heat <= 1);
    else if (!["F02", "F06", "F07"].includes(post.format)) assert(heat <= 2);
    if (post.kind !== "viral" && ["F02", "F06", "F07"].includes(post.format)) {
      counts.fight++;
      if (heat >= 2) counts.fightHot++;
    }
  }
  assert(counts.fightHot / counts.fight > 0.3, JSON.stringify(counts));
});

Deno.test("每波則數照規格：第一波依熱度（她的貼文至少 2 則）、第二波依熱度、第三波只給爆文", () => {
  const ranges: Record<number, [number, number]> = {
    0: [0, 4],
    1: [2, 6],
    2: [4, 10],
    3: [8, 12],
  };
  for (const post of SAMPLE) {
    for (let heat = 0; heat <= 3; heat++) {
      const first = circleThreadWaveSize(post, heat, 0);
      const second = circleThreadWaveSize(post, heat, 1);
      const third = circleThreadWaveSize(post, heat, 2);
      if (post.kind === "viral") {
        assert(first >= 10 && first <= 16);
        assert(second >= 2 && second <= 5);
        assert(third >= 2 && third <= 5);
        continue;
      }
      if (post.kind === "her") {
        // 她的串熱度只有 0–1；第一波至少 2 則，她才回得到別人。
        const her = ({ 0: [2, 4], 1: [2, 6] } as Record<number, number[]>)[
          heat
        ];
        if (her) assert(first >= her[0] && first <= her[1], post.postKey);
      } else {
        assert(first >= ranges[heat][0] && first <= ranges[heat][1]);
      }
      if (heat === 0) assertEquals(second, 0);
      if (heat === 1) assert(second >= 0 && second <= 2);
      if (heat >= 2) assert(second >= 2 && second <= 5);
      assertEquals(third, 0);
      assertEquals(circleThreadMaxWave(post), 1);
    }
  }
});

Deno.test("演員表：不含作者、都在名冊、兩位以上男女都有；吵架串一定有正反兩方，爆文另有看戲仔與求後續", () => {
  let patrols = 0;
  let total = 0;
  for (const post of SAMPLE) {
    const heat = circleThreadHeat(post);
    const cast = circleThreadCast(post, heat);
    total++;
    const passersby = cast.filter((a) => a.kind === "passerby");
    assert(passersby.length >= 1);
    assert(
      passersby.length <= Math.max(1, circleThreadWaveSize(post, heat, 0)),
      "人數不超過第一波的則數",
    );
    assert(cast.every((a) => a.id !== post.authorId && isCircleAuthorId(a.id)));
    assertEquals(new Set(cast.map((a) => a.id)).size, cast.length);
    if (passersby.length >= 2) {
      const genders = new Set(
        passersby.map((a) => circlePasserby(a.id)!.gender),
      );
      assertEquals(genders.size, 2, post.postKey);
    }
    const roles = new Set(cast.map((a) => a.role));
    if (heat >= 2) assert(roles.has("pro") && roles.has("con"), post.postKey);
    if (post.kind === "viral") {
      assert(roles.has("spectator") && roles.has("sequel"));
    }
    if (cast.some((a) => a.kind === "city")) patrols++;
  }
  assert(patrols / total < 0.2, `城市帳號海巡太頻繁：${patrols}/${total}`);
});

Deno.test("骨架：編號跨波接續、回覆對象存在、層數不超過上限、作者只回別人、不自己回自己、時間遞增", () => {
  let checked = 0;
  for (const post of SAMPLE) {
    const heat = circleThreadHeat(post);
    const cast = circleThreadCast(post, heat);
    let existing: CircleStoredComment[] = [];
    for (let wave = 0; wave <= circleThreadMaxWave(post); wave++) {
      const skeleton = circleThreadSkeleton({
        post,
        heat,
        wave,
        cast,
        existing,
      });
      assertEquals(
        skeleton.length,
        Math.min(circleThreadWaveSize(post, heat, wave), 16),
      );
      if (skeleton.length === 0) break;
      const byN = new Map(existing.map((c) => [c.n, c]));
      const depth = new Map<number, number>();
      for (const c of existing) {
        depth.set(
          c.n,
          c.parent_n === null ? 0 : (depth.get(c.parent_n) ?? 0) + 1,
        );
      }
      let lastN = Math.max(0, ...existing.map((c) => c.n));
      let lastOffset = -1;
      for (const item of skeleton) {
        checked++;
        assert(item.n > lastN);
        lastN = item.n;
        const d = item.parentN === null
          ? 0
          : (depth.get(item.parentN) ?? -99) + 1;
        if (item.parentN !== null) {
          const parent = byN.get(item.parentN);
          assert(parent, "回覆對象要存在");
          assert(parent.author_id !== item.authorId, "不自己回自己");
        }
        assert(d >= 0 && d <= circleThreadMaxLayers(post, heat) - 1);
        if (item.role === "author") {
          assertEquals(item.authorId, post.authorId);
          assert(item.parentN !== null, "作者只回覆別人");
        } else {
          assert(cast.some((a) => a.id === item.authorId));
        }
        assertEquals(
          item.authorKind === "city",
          item.authorId.startsWith("city_"),
        );
        assert(item.offsetMin >= lastOffset);
        assert(item.offsetMin >= wave * 1440 + 5);
        assert(item.offsetMin <= wave * 1440 + 18 * 60);
        lastOffset = item.offsetMin;
        depth.set(item.n, d);
        const stored: CircleStoredComment = {
          n: item.n,
          parent_n: item.parentN,
          author_kind: item.authorKind,
          author_id: item.authorId,
          body: "x",
          offset_min: item.offsetMin,
        };
        byN.set(item.n, stored);
        existing = [...existing, stored];
      }
    }
  }
  assert(checked > 3_000, `只檢查了 ${checked} 則`);
});

Deno.test("熱度 0 的串全部直接留在貼文底下；作者在熱度 1 以上才會出來回（她的貼文例外，見下）", () => {
  for (
    const post of SAMPLE.filter((p) => p.kind !== "viral" && p.kind !== "her")
  ) {
    const cast = circleThreadCast(post, 0);
    const skeleton = circleThreadSkeleton({
      post,
      heat: 0,
      wave: 0,
      cast,
      existing: [],
    });
    assert(skeleton.every((c) => c.parentN === null && c.role !== "author"));
  }
});

Deno.test("波次到期時間：第一波在發文時刻，之後每波晚一天", () => {
  const postedAt = new Date("2026-12-10T01:00:00Z");
  assertEquals(circleThreadWaveDueAt(postedAt, 0), postedAt);
  assertEquals(
    circleThreadWaveDueAt(postedAt, 1).toISOString(),
    "2026-12-11T01:00:00.000Z",
  );
  assertEquals(
    circleThreadWaveDueAt(postedAt, 2).toISOString(),
    "2026-12-12T01:00:00.000Z",
  );
});

Deno.test("串會有人回覆別人，爆文的第一波一定有作者本人出來回", () => {
  let replies = 0;
  let authorReplies = 0;
  for (const post of SAMPLE) {
    const heat = circleThreadHeat(post);
    const cast = circleThreadCast(post, heat);
    const skeleton = circleThreadSkeleton({
      post,
      heat,
      wave: 0,
      cast,
      existing: [],
    });
    replies += skeleton.filter((c) => c.parentN !== null).length;
    authorReplies += skeleton.filter((c) => c.role === "author").length;
    if (post.kind === "viral") {
      assert(skeleton.some((c) => c.role === "author"), post.postKey);
    }
  }
  assert(replies > SAMPLE.length, `回覆太少：${replies}`);
  assert(authorReplies > SAMPLE.length / 2, `作者回覆太少：${authorReplies}`);
});

Deno.test("她的貼文串：熱度 0–1、最多兩波、留言者都友善；每一串她本人都回 1–2 則（第一波就回），只回別人的頂層留言", () => {
  const herPosts = SAMPLE.filter((p) => p.kind === "her");
  assert(herPosts.length >= 300);
  for (const post of herPosts) {
    const heat = circleThreadHeat(post);
    assert(heat <= 1, post.postKey);
    assertEquals(circleThreadMaxWave(post), 1);
    const cast = circleThreadCast(post, heat);
    assert(
      cast.every((a) => ["fan", "asker", "sharer"].includes(a.role)),
      post.postKey,
    );
    const first = circleThreadSkeleton({
      post,
      heat,
      wave: 0,
      cast,
      existing: [],
    });
    assert(first.length >= 2, `${post.postKey} 第一波只有 ${first.length} 則`);
    const stored: CircleStoredComment[] = first.map((c) => ({
      n: c.n,
      parent_n: c.parentN,
      author_kind: c.authorKind,
      author_id: c.authorId,
      body: "這個我懂",
      offset_min: c.offsetMin,
    }));
    const second = circleThreadSkeleton({
      post,
      heat,
      wave: 1,
      cast,
      existing: stored,
    });
    if (heat === 0) assertEquals(second.length, 0, "熱度 0 只有一波");
    const all = [...first, ...second];
    const own = all.filter((c) => c.authorKind === "her");
    assert(
      own.length >= 1 && own.length <= 2,
      `${post.postKey} 她回了 ${own.length} 則`,
    );
    assert(first.some((c) => c.authorKind === "her"), "第一波就要回");
    const byN = new Map(all.map((c) => [c.n, c]));
    for (const c of own) {
      assertEquals(c.authorId, post.authorId);
      const parent = c.parentN === null ? undefined : byN.get(c.parentN);
      assert(
        parent !== undefined && parent.authorKind !== "her" &&
          parent.parentN === null,
        `${post.postKey} 她只回別人的頂層留言`,
      );
    }
  }
  for (const post of SAMPLE.filter((p) => p.kind !== "her")) {
    const heat = circleThreadHeat(post);
    const skeleton = circleThreadSkeleton({
      post,
      heat,
      wave: 0,
      cast: circleThreadCast(post, heat),
      existing: [],
    });
    assert(skeleton.every((c) => c.authorKind !== "her"));
  }
});
