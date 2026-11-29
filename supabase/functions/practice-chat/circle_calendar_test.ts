// 生活圈日曆的測試（規格 4.5）：把農曆節日與節氣的日期釘住。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  addDaysToIsoDate,
  CIRCLE_CALENDAR_YEARS,
  circleEventsOn,
  circleImageSeasonsOn,
  circleSeasonsOn,
  daysBetweenIsoDates,
  weekdayOfIsoDate,
  weekStartOfIsoDate,
} from "./circle_calendar.ts";

function eventIds(isoDate: string): string[] {
  return circleEventsOn(isoDate).map((event) => event.id);
}

Deno.test("農曆節日與節氣：2026–2028 依規格 4.5 的表", () => {
  assertEquals(CIRCLE_CALENDAR_YEARS, [2026, 2027, 2028]);
  const pinned: Record<string, string[]> = {
    "2026-02-16": ["lunar_new_year"],
    "2026-02-17": ["lunar_new_year"],
    "2026-04-05": ["qingming"],
    "2026-06-19": ["dragon_boat"],
    "2026-08-19": ["qixi"],
    "2026-09-25": ["mid_autumn"],
    "2026-12-22": ["winter_solstice"],
    "2027-02-06": ["lunar_new_year"],
    "2027-04-05": ["qingming"],
    "2027-06-09": ["dragon_boat"],
    "2027-08-08": ["fathers_day", "qixi"],
    "2027-09-15": ["mid_autumn"],
    "2027-12-22": ["winter_solstice"],
    "2028-01-26": ["lunar_new_year"],
    "2028-04-04": ["qingming"],
    "2028-05-28": ["dragon_boat"],
    "2028-08-26": ["qixi"],
    "2028-10-03": ["mid_autumn"],
    "2028-12-21": ["winter_solstice"],
  };
  for (const [date, ids] of Object.entries(pinned)) {
    assertEquals(eventIds(date), ids, date);
  }
});

Deno.test("國曆固定節日與母親節（五月第二個週日）", () => {
  assertEquals(eventIds("2026-01-01"), ["new_year"]);
  assertEquals(eventIds("2026-02-14"), ["valentines"]);
  assertEquals(eventIds("2026-10-31"), ["halloween"]);
  assertEquals(eventIds("2026-12-25"), ["christmas"]);
  assertEquals(eventIds("2026-12-31"), ["new_years_eve"]);
  assertEquals(eventIds("2026-05-10"), ["mothers_day"]);
  assertEquals(eventIds("2027-05-09"), ["mothers_day"]);
  assertEquals(eventIds("2028-05-14"), ["mothers_day"]);
  assertEquals(eventIds("2026-11-27"), []);
  // 表外的年份只剩國曆固定節日。
  assertEquals(eventIds("2030-12-25"), ["christmas"]);
});

Deno.test("事件帶的領域都是合法代碼；情人節加權感情與性別觀點", () => {
  const valentines = circleEventsOn("2026-02-14")[0];
  assertEquals(valentines.domains, ["D01", "D02"]);
});

Deno.test("季節：梅雨 5–6 月、颱風 7–9 月、期末 1 與 6 月、畢業 6 月、開學 9 月", () => {
  const ids = (date: string) =>
    circleSeasonsOn(date).map((season) => season.id);
  assertEquals(ids("2026-06-10"), ["plum_rain", "finals", "graduation"]);
  assertEquals(ids("2026-08-01"), ["typhoon"]);
  assertEquals(ids("2026-09-01"), ["typhoon", "school_start"]);
  assertEquals(ids("2026-01-15"), ["finals"]);
  assertEquals(ids("2026-11-27"), []);
});

Deno.test("配圖季節窗：農曆年＝除夕前 7 天到元宵，端午與中秋＝前 7 天到當天，聖誕 12/15–12/26", () => {
  const has = (date: string, season: string) =>
    circleImageSeasonsOn(date).has(season as never);
  assert(!has("2026-02-08", "lunar_new_year"));
  assert(has("2026-02-09", "lunar_new_year"));
  assert(has("2026-03-03", "lunar_new_year"));
  assert(!has("2026-03-04", "lunar_new_year"));
  assert(!has("2026-06-11", "dragon_boat"));
  assert(has("2026-06-12", "dragon_boat") && has("2026-06-19", "dragon_boat"));
  assert(!has("2026-06-20", "dragon_boat"));
  assert(has("2026-09-18", "mid_autumn") && !has("2026-09-26", "mid_autumn"));
  assert(
    has("2026-12-15", "christmas") && has("2026-12-26", "christmas") &&
      !has("2026-12-27", "christmas"),
  );
  assert(
    has("2026-07-01", "summer") && has("2026-02-01", "winter") &&
      has("2026-02-01", "spring"),
  );
  assert(has("2026-10-01", "autumn") && !has("2026-10-01", "summer"));
});

Deno.test("日期工具：跨月跨年、星期、週一", () => {
  assertEquals(addDaysToIsoDate("2026-12-31", 1), "2027-01-01");
  assertEquals(addDaysToIsoDate("2028-03-01", -1), "2028-02-29");
  assertEquals(weekdayOfIsoDate("2026-11-29"), 0);
  assertEquals(weekStartOfIsoDate("2026-11-29"), "2026-11-23");
  assertEquals(weekStartOfIsoDate("2026-11-23"), "2026-11-23");
  assertEquals(daysBetweenIsoDates("2026-11-23", "2026-11-29"), 6);
});
