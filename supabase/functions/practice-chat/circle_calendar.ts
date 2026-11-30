// 生活圈的台灣日曆事件（規格 4.5；純函式、零依賴）。
//
// 只用固定日曆（D12），不指涉特定天氣事件，政治性紀念日不列入。事件當天相關領域
// 配額加倍（4A.2），城市帳號一定發一則事件題材（6.1）。
//
// 農曆節日與節氣的日期寫死在表裡，circle_calendar_test.ts 釘住。表外的年份只回
// 國曆固定的節日；要延長就加一列並對人事行政總處、中央氣象署的公告覆核。
//
// `circleImageSeasonsOn` 給動態配圖圖庫與爆文的季節判斷共用（配圖規劃 3.4）。

import type { CircleDomainCode } from "./circle_content_types.ts";

export type CircleEventId =
  | "new_year"
  | "new_years_eve"
  | "lunar_new_year"
  | "valentines"
  | "qingming"
  | "mothers_day"
  | "dragon_boat"
  | "qixi"
  | "fathers_day"
  | "mid_autumn"
  | "halloween"
  | "winter_solstice"
  | "christmas";

export interface CircleCalendarEvent {
  id: CircleEventId;
  name: string;
  /** 當天配額加倍的領域。 */
  domains: readonly CircleDomainCode[];
}

const EVENT_DEFS: Readonly<
  Record<CircleEventId, Omit<CircleCalendarEvent, "id">>
> = {
  new_year: { name: "元旦", domains: ["D23", "D24"] },
  new_years_eve: { name: "跨年", domains: ["D23", "D01"] },
  lunar_new_year: { name: "農曆新年", domains: ["D15", "D12"] },
  valentines: { name: "情人節", domains: ["D01", "D02"] },
  qingming: { name: "清明連假", domains: ["D15", "D13"] },
  mothers_day: { name: "母親節", domains: ["D15"] },
  dragon_boat: { name: "端午節", domains: ["D12", "D15"] },
  qixi: { name: "七夕", domains: ["D01", "D02"] },
  fathers_day: { name: "父親節", domains: ["D15"] },
  mid_autumn: { name: "中秋節", domains: ["D12", "D15"] },
  halloween: { name: "萬聖節", domains: ["D20", "D22"] },
  winter_solstice: { name: "冬至", domains: ["D12", "D21"] },
  christmas: { name: "聖誕節", domains: ["D23", "D24", "D01"] },
};

interface LunarYear {
  /** 除夕。 */
  lunarNewYearsEve: string;
  /** 農曆初一。 */
  lunarNewYear: string;
  /** 元宵。 */
  lantern: string;
  qingming: string;
  dragonBoat: string;
  qixi: string;
  midAutumn: string;
  winterSolstice: string;
}

/** 依規格 4.5 的表；除夕與元宵由初一推算（前一天、第 15 天）。 */
const LUNAR_TABLE: Readonly<Record<number, LunarYear>> = {
  2026: {
    lunarNewYearsEve: "2026-02-16",
    lunarNewYear: "2026-02-17",
    lantern: "2026-03-03",
    qingming: "2026-04-05",
    dragonBoat: "2026-06-19",
    qixi: "2026-08-19",
    midAutumn: "2026-09-25",
    winterSolstice: "2026-12-22",
  },
  2027: {
    lunarNewYearsEve: "2027-02-05",
    lunarNewYear: "2027-02-06",
    lantern: "2027-02-20",
    qingming: "2027-04-05",
    dragonBoat: "2027-06-09",
    qixi: "2027-08-08",
    midAutumn: "2027-09-15",
    winterSolstice: "2027-12-22",
  },
  2028: {
    lunarNewYearsEve: "2028-01-25",
    lunarNewYear: "2028-01-26",
    lantern: "2028-02-09",
    qingming: "2028-04-04",
    dragonBoat: "2028-05-28",
    qixi: "2028-08-26",
    midAutumn: "2028-10-03",
    winterSolstice: "2028-12-21",
  },
};

export const CIRCLE_CALENDAR_YEARS: readonly number[] = Object.keys(LUNAR_TABLE)
  .map(Number);

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDate(
  isoDate: string,
): { year: number; month: number; day: number } {
  const match = ISO_DATE_RE.exec(isoDate);
  if (!match) throw new RangeError(`not an ISO date: ${isoDate}`);
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/** 台北日曆日的序號（UTC 天數），只用來比先後與算差距。 */
function dayNumber(isoDate: string): number {
  const { year, month, day } = parseIsoDate(isoDate);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

function isoFromDayNumber(value: number): string {
  return new Date(value * 86_400_000).toISOString().slice(0, 10);
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  return isoFromDayNumber(dayNumber(isoDate) + days);
}

/** 星期：0＝週日。 */
export function weekdayOfIsoDate(isoDate: string): number {
  return new Date(dayNumber(isoDate) * 86_400_000).getUTCDay();
}

/** 五月第二個週日。 */
function mothersDay(year: number): string {
  const mayFirst = `${year}-05-01`;
  const offset = (7 - weekdayOfIsoDate(mayFirst)) % 7;
  return addDaysToIsoDate(mayFirst, offset + 7);
}

function event(id: CircleEventId): CircleCalendarEvent {
  return { id, ...EVENT_DEFS[id] };
}

export function circleEventsOn(isoDate: string): CircleCalendarEvent[] {
  const { year, month, day } = parseIsoDate(isoDate);
  const md = `${String(month).padStart(2, "0")}-${
    String(day).padStart(2, "0")
  }`;
  const events: CircleCalendarEvent[] = [];
  if (md === "01-01") events.push(event("new_year"));
  if (md === "02-14") events.push(event("valentines"));
  if (md === "08-08") events.push(event("fathers_day"));
  if (md === "10-31") events.push(event("halloween"));
  if (md === "12-25") events.push(event("christmas"));
  if (md === "12-31") events.push(event("new_years_eve"));
  if (isoDate === mothersDay(year)) events.push(event("mothers_day"));
  const lunar = LUNAR_TABLE[year];
  if (lunar) {
    // 除夕與初一都算農曆新年：年夜飯在除夕。
    if (isoDate === lunar.lunarNewYearsEve || isoDate === lunar.lunarNewYear) {
      events.push(event("lunar_new_year"));
    }
    if (isoDate === lunar.qingming) events.push(event("qingming"));
    if (isoDate === lunar.dragonBoat) events.push(event("dragon_boat"));
    if (isoDate === lunar.qixi) events.push(event("qixi"));
    if (isoDate === lunar.midAutumn) events.push(event("mid_autumn"));
    if (isoDate === lunar.winterSolstice) events.push(event("winter_solstice"));
  }
  return events;
}

// ── 季節（不指涉特定天氣事件）────────────────────────────────────────────

export type CircleSeasonId =
  | "plum_rain"
  | "typhoon"
  | "finals"
  | "graduation"
  | "school_start";

export interface CircleSeason {
  id: CircleSeasonId;
  name: string;
  domains: readonly CircleDomainCode[];
}

const SEASON_DEFS: readonly (CircleSeason & { months: readonly number[] })[] = [
  { id: "plum_rain", name: "梅雨季", domains: ["D21"], months: [5, 6] },
  { id: "typhoon", name: "颱風季", domains: ["D21", "D13"], months: [7, 8, 9] },
  { id: "finals", name: "期末考", domains: ["D19"], months: [1, 6] },
  { id: "graduation", name: "畢業季", domains: ["D19", "D23"], months: [6] },
  { id: "school_start", name: "開學", domains: ["D19"], months: [9] },
];

export function circleSeasonsOn(isoDate: string): CircleSeason[] {
  const { month } = parseIsoDate(isoDate);
  return SEASON_DEFS.filter((season) => season.months.includes(month)).map((
    { id, name, domains },
  ) => ({
    id,
    name,
    domains,
  }));
}

// ── 配圖與爆文的季節窗 ────────────────────────────────────────────────────

export type CircleImageSeason =
  | "spring"
  | "summer"
  | "autumn"
  | "winter"
  | "lunar_new_year"
  | "dragon_boat"
  | "mid_autumn"
  | "christmas";

function within(isoDate: string, start: string, end: string): boolean {
  const value = dayNumber(isoDate);
  return value >= dayNumber(start) && value <= dayNumber(end);
}

/**
 * 這一天符合哪些季節窗（配圖生成指令的「季節」欄）：
 * 春 2–4 月、夏 5–9 月、秋 10–11 月、冬 12–2 月；農曆年＝除夕前 7 天到元宵；
 * 端午、中秋＝前 7 天到當天；聖誕＝12/15–12/26。
 */
export function circleImageSeasonsOn(isoDate: string): Set<CircleImageSeason> {
  const { year, month, day } = parseIsoDate(isoDate);
  const seasons = new Set<CircleImageSeason>();
  if (month >= 2 && month <= 4) seasons.add("spring");
  if (month >= 5 && month <= 9) seasons.add("summer");
  if (month >= 10 && month <= 11) seasons.add("autumn");
  if (month === 12 || month <= 2) seasons.add("winter");
  if (month === 12 && day >= 15 && day <= 26) seasons.add("christmas");
  const lunar = LUNAR_TABLE[year];
  if (lunar) {
    if (
      within(
        isoDate,
        addDaysToIsoDate(lunar.lunarNewYearsEve, -7),
        lunar.lantern,
      )
    ) seasons.add("lunar_new_year");
    if (
      within(isoDate, addDaysToIsoDate(lunar.dragonBoat, -7), lunar.dragonBoat)
    ) seasons.add("dragon_boat");
    if (
      within(isoDate, addDaysToIsoDate(lunar.midAutumn, -7), lunar.midAutumn)
    ) seasons.add("mid_autumn");
  }
  return seasons;
}

/** ISO 週的週一（台北日曆日），世界觀週更劇情用。 */
export function weekStartOfIsoDate(isoDate: string): string {
  const weekday = weekdayOfIsoDate(isoDate);
  const back = (weekday + 6) % 7;
  return addDaysToIsoDate(isoDate, -back);
}

export function daysBetweenIsoDates(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}
