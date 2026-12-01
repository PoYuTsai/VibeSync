// 生活圈虛構世界觀的測試（規格 4A.4）。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { addDaysToIsoDate, weekStartOfIsoDate } from "./circle_calendar.ts";
import {
  CIRCLE_STORIES,
  CIRCLE_WORLD,
  circleStoryEpisodesOn,
  circleStoryRunsForWeek,
  circleWorldEntitiesFor,
  circleWorldEntity,
} from "./circle_world.ts";

Deno.test("數量照規格：歌手演員團體 12、節目 10、遊戲 8、網紅 6、品牌 10", () => {
  const count = (kind: string) =>
    CIRCLE_WORLD.filter((entity) => entity.kind === kind).length;
  assertEquals(count("artist"), 12);
  assertEquals(count("show"), 10);
  assertEquals(count("game"), 8);
  assertEquals(count("influencer"), 6);
  assertEquals(count("brand"), 10);
});

Deno.test("id 與名字不重複，人設不空", () => {
  assertEquals(
    new Set(CIRCLE_WORLD.map((entity) => entity.id)).size,
    CIRCLE_WORLD.length,
  );
  assertEquals(
    new Set(CIRCLE_WORLD.map((entity) => entity.name)).size,
    CIRCLE_WORLD.length,
  );
  for (const entity of CIRCLE_WORLD) {
    assert(entity.persona.length > 0 && entity.domains.length > 0, entity.id);
  }
  assert(circleWorldEntitiesFor("D08").length >= 12);
});

Deno.test("理財網紅只當被吐槽的對象", () => {
  const finance = CIRCLE_WORLD.find((entity) => entity.category === "理財網紅");
  assert(finance?.persona.includes("不給任何建議"));
});

Deno.test("劇情：主角存在、3–7 集、至少 4 條", () => {
  assert(CIRCLE_STORIES.length >= 4);
  for (const story of CIRCLE_STORIES) {
    assert(circleWorldEntity(story.entityId), story.id);
    assert(story.episodes.length >= 3 && story.episodes.length <= 7, story.id);
  }
});

Deno.test("每週 1–2 條，連續兩週不重複，整條在週內播完", () => {
  let week = "2026-11-23";
  let previous: string[] = [];
  for (let index = 0; index < 104; index++) {
    const runs = circleStoryRunsForWeek(week);
    assert(runs.length >= 1 && runs.length <= 2, week);
    const ids = runs.map((run) => run.story.id);
    for (const id of ids) {
      assert(!previous.includes(id), `${id} repeats in ${week}`);
    }
    for (const run of runs) {
      const last = addDaysToIsoDate(
        run.startDate,
        run.story.episodes.length - 1,
      );
      assertEquals(weekStartOfIsoDate(run.startDate), week);
      assertEquals(weekStartOfIsoDate(last), week);
    }
    previous = ids;
    week = addDaysToIsoDate(week, 7);
  }
});

Deno.test("某一天的集數由種子決定、可重現", () => {
  const first = circleStoryEpisodesOn("2026-12-02");
  assertEquals(circleStoryEpisodesOn("2026-12-02"), first);
  for (const episode of first) {
    assert(episode.episodeIndex >= 0 && episode.beat.length > 0);
  }
  let total = 0;
  for (let day = 0; day < 7; day++) {
    total += circleStoryEpisodesOn(addDaysToIsoDate("2026-11-30", day)).length;
  }
  assert(total >= 3, `episodes in a week: ${total}`);
});
