// 生活圈每日計畫（規格 4A.6、6.1、4A.9；純函式、零 DB、零模型）。
//
// 照 life_schedule.ts／moments_schedule.ts 的範式：隨機性由種子決定，模型只負責把
// 既定題材寫成人話。同一天、同一組輸入重算得到同一份計畫，生成失敗可以安全重試。
//
// 一天：路人 40 則（D3，含爆文 2 則）＋城市帳號 4 則。每人每天最多 1 則。

import {
  authorFitsType,
  CIRCLE_DOMAIN_DAILY_MAX,
  CIRCLE_DOMAINS,
  CIRCLE_ENTERTAINMENT_WEIGHT,
  circleDomain,
  type CircleDomainCode,
  circleFormat,
  type CircleFormatCode,
  type CirclePostType,
  circlePostTypesIn,
  type CircleRiskTier,
  type CircleTone,
  isCompatibleCombo,
} from "./circle_content_types.ts";
import {
  CIRCLE_CITY_ACCOUNTS,
  CIRCLE_PASSERSBY,
  type CirclePasserby,
} from "./circle_roster.ts";
import {
  CIRCLE_VIRAL_POSTS,
  CIRCLE_VIRAL_POSTS_PER_DAY,
  type CircleViralPost,
  circleViralPost,
  type CircleViralThreadRule,
} from "./circle_viral_posts.ts";

export type { CircleViralThreadRule };
import {
  addDaysToIsoDate,
  circleEventsOn,
  circleImageSeasonsOn,
  circleSeasonsOn,
  daysBetweenIsoDates,
} from "./circle_calendar.ts";
import { circleStoryEpisodesOn } from "./circle_world.ts";
import {
  circleHash,
  pickFrom,
  pickWeighted,
  shuffleSeeded,
} from "./circle_random.ts";
import type { TaipeiDayPart } from "./time_context.ts";

/** 路人每天幾則（D3），爆文佔其中的格子。 */
export const CIRCLE_PASSERBY_POSTS_PER_DAY = 40;
/** 城市帳號每天幾則（6.1）。 */
export const CIRCLE_CITY_POSTS_PER_DAY = 4;
/** 同一形式每天最多佔幾成、同一語氣每天最多佔幾成（4A.6）。 */
export const CIRCLE_FORMAT_DAILY_SHARE_MAX = 0.15;
export const CIRCLE_TONE_DAILY_SHARE_MAX = 0.25;
/** 同一類型同一作者 7 天內最多幾則（4A.6）。 */
export const CIRCLE_TYPE_AUTHOR_WEEKLY_MAX = 2;
/** 事件當天相關領域配額加倍（4A.2）；季節只輕微加權。 */
const EVENT_DOMAIN_MULTIPLIER = 2;
const SEASON_DOMAIN_MULTIPLIER = 1.25;

const DAY_PARTS: readonly TaipeiDayPart[] = [
  "morning",
  "noon",
  "afternoon",
  "early_evening",
  "evening",
  "late_night",
];
/** 生活圈貼文可用的時段（清晨不發）；M1 的 day_part CHECK 跟它雙向比對。 */
export const CIRCLE_DAY_PARTS: readonly TaipeiDayPart[] = DAY_PARTS;

export type CirclePlannedPostKind = "passerby" | "city" | "viral";

export interface CirclePlannedPost {
  kind: CirclePlannedPostKind;
  authorId: string;
  postDate: string;
  slot: number;
  dayPart: TaipeiDayPart;
  topicTag: CircleDomainCode;
  /** 附錄 C 的類型代碼，爆文是 V01–V20。 */
  postTypeId: string;
  format: CircleFormatCode | "viral";
  tone: CircleTone | "viral";
  riskTier: CircleRiskTier;
  storyId: string | null;
  storyEpisode: number | null;
  eventId: string | null;
  viralId: string | null;
}

export interface CircleRecentPost {
  authorId: string;
  postTypeId: string;
  postDate: string;
}

export interface CirclePlanOptions {
  /** `MOMENT_CIRCLE_CONDITIONAL_DOMAINS`：開哪些有條件領域；沒列的配額歸零。預設全不開。 */
  enabledConditionalDomains?: readonly CircleDomainCode[];
  /** 最近 7 天已發的貼文（DB 讀來），給作者類型冷卻與全站類型冷卻用。 */
  recentPosts?: readonly CircleRecentPost[];
  /** 生活圈上線日（`CIRCLE_LAUNCH_DATE`）。沒給就不排爆文。 */
  viralLaunchDate?: string;
  /** `CIRCLE_VIRAL_DISABLED`：排到的那天跳過，不往後遞補。 */
  disabledViralIds?: readonly string[];
}

// ── 爆文排程（4A.9、D39）─────────────────────────────────────────────────

/**
 * 從上線日起每天固定 2 則，照一個固定順序發；季節不符的順延（V09 只在 5–9 月）。
 * 停用的那則在排到的那天直接跳過，不重排歷史，已經發過的不會因為停用而錯位。
 * 爆文是 Bruce 提供、逐則看過的固定原文（D40，Eric 2026-11-30 確認），不受 `MOMENT_CIRCLE_CONDITIONAL_DOMAINS` 影響；
 * 要下架用 `CIRCLE_VIRAL_DISABLED`。
 */
export function circleViralPostsOn(
  isoDate: string,
  launchDate: string,
  disabledIds: readonly string[] = [],
): CircleViralPost[] {
  const daysSinceLaunch = daysBetweenIsoDates(launchDate, isoDate);
  if (daysSinceLaunch < 0) return [];
  const order = shuffleSeeded(
    CIRCLE_VIRAL_POSTS,
    `${launchDate}|circle|viral_order`,
  );
  const published = new Set<string>();
  let today: CircleViralPost[] = [];
  for (let offset = 0; offset <= daysSinceLaunch; offset++) {
    const day = addDaysToIsoDate(launchDate, offset);
    const summer = circleImageSeasonsOn(day).has("summer");
    const picks = order
      .filter((post) =>
        !published.has(post.id) && (post.season === "all" || summer)
      )
      .slice(0, CIRCLE_VIRAL_POSTS_PER_DAY);
    for (const post of picks) published.add(post.id);
    if (offset === daysSinceLaunch) today = picks;
    else if (published.size === order.length) break;
  }
  return today.filter((post) => !disabledIds.includes(post.id));
}

// ── 領域配額（4A.2）──────────────────────────────────────────────────────

function domainShares(
  isoDate: string,
  enabledConditional: ReadonlySet<CircleDomainCode>,
): Map<CircleDomainCode, number> {
  const eventDomains = new Set(
    circleEventsOn(isoDate).flatMap((event) => event.domains),
  );
  const seasonDomains = new Set(
    circleSeasonsOn(isoDate).flatMap((season) => season.domains),
  );
  const weights = new Map<CircleDomainCode, number>();
  for (const domain of CIRCLE_DOMAINS) {
    if (domain.tier === "conditional" && !enabledConditional.has(domain.code)) {
      continue;
    }
    let weight = domain.dailyShare;
    if (eventDomains.has(domain.code)) weight *= EVENT_DOMAIN_MULTIPLIER;
    else if (seasonDomains.has(domain.code)) weight *= SEASON_DOMAIN_MULTIPLIER;
    weights.set(domain.code, weight);
  }
  // 正規化後，標「≤」的領域不超過原本的上限，多出來的按比例分給其他領域。
  const shares = normalize(weights);
  const capped = new Set<CircleDomainCode>();
  for (let round = 0; round < CIRCLE_DOMAINS.length; round++) {
    let excess = 0;
    for (const [code, share] of shares) {
      const domain = circleDomain(code);
      if (domain.shareIsCap && share > domain.dailyShare + 1e-12) {
        excess += share - domain.dailyShare;
        shares.set(code, domain.dailyShare);
        capped.add(code);
      }
    }
    if (excess <= 0) break;
    const free = [...shares.keys()].filter((code) => !capped.has(code));
    const freeTotal = free.reduce(
      (sum, code) => sum + (shares.get(code) ?? 0),
      0,
    );
    if (freeTotal <= 0) break;
    for (const code of free) {
      shares.set(code, (shares.get(code) ?? 0) * (1 + excess / freeTotal));
    }
  }
  return shares;
}

function normalize(
  weights: Map<CircleDomainCode, number>,
): Map<CircleDomainCode, number> {
  const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  return new Map(
    [...weights].map((
      [code, weight],
    ) => [code, total > 0 ? weight / total : 0]),
  );
}

/**
 * 把 N 則分到各領域：先取整數部分，剩下的依小數部分加權抽，讓小配額的領域輪流出現。
 * 每個領域不超過當天上限，也不超過還沒用掉的類型數（同一類型每天最多 1 則）。
 */
function domainCounts(
  isoDate: string,
  total: number,
  shares: Map<CircleDomainCode, number>,
  maxFor: (code: CircleDomainCode) => number,
): Map<CircleDomainCode, number> {
  const counts = new Map<CircleDomainCode, number>();
  const fractions = new Map<CircleDomainCode, number>();
  let assigned = 0;
  for (const [code, share] of shares) {
    const expected = share * total;
    const base = Math.min(Math.floor(expected), maxFor(code));
    counts.set(code, base);
    fractions.set(code, expected - Math.floor(expected));
    assigned += base;
  }
  for (let index = 0; assigned < total && index < total * 4; index++) {
    const open = [...shares.keys()].filter((code) =>
      (counts.get(code) ?? 0) < maxFor(code)
    );
    if (open.length === 0) break;
    const pick = pickWeighted(
      open,
      (code) => (fractions.get(code) ?? 0) + 0.01,
      `${isoDate}|circle|quota|${index}`,
    );
    if (!pick) break;
    counts.set(pick, (counts.get(pick) ?? 0) + 1);
    fractions.set(pick, Math.max(0, (fractions.get(pick) ?? 0) - 1));
    assigned++;
  }
  return counts;
}

// ── 選作者與類型（4A.6）──────────────────────────────────────────────────

interface PlanState {
  isoDate: string;
  usedAuthors: Set<string>;
  usedTypes: Set<string>;
  formatCounts: Map<string, number>;
  toneCounts: Map<string, number>;
  formatMax: number;
  toneMax: number;
  authorTypeRecent: Map<string, number>;
  typeLastSeen: Map<string, number>;
}

function recentIndexes(
  isoDate: string,
  recentPosts: readonly CircleRecentPost[],
) {
  const authorTypeRecent = new Map<string, number>();
  const typeLastSeen = new Map<string, number>();
  for (const post of recentPosts) {
    const age = daysBetweenIsoDates(post.postDate, isoDate);
    if (age < 1 || age > 6) continue;
    const key = `${post.authorId}|${post.postTypeId}`;
    authorTypeRecent.set(key, (authorTypeRecent.get(key) ?? 0) + 1);
    const last = typeLastSeen.get(post.postTypeId);
    if (last === undefined || age < last) {
      typeLastSeen.set(post.postTypeId, age);
    }
  }
  return { authorTypeRecent, typeLastSeen };
}

function cooldownFactor(state: PlanState, typeId: string): number {
  const age = state.typeLastSeen.get(typeId);
  if (age === undefined) return 1;
  if (age <= 1) return 0.25;
  if (age <= 3) return 0.5;
  return 1;
}

function typeCandidates(
  state: PlanState,
  author: { id: string; archetype: string; traits: readonly string[] },
  domain: CircleDomainCode,
  strictCaps: boolean,
): CirclePostType[] {
  return circlePostTypesIn(domain).filter((type) => {
    if (state.usedTypes.has(type.id)) return false;
    if (!authorFitsType(author, type)) return false;
    if (!isCompatibleCombo(type.domain, type.format, type.tone)) return false;
    if (
      (state.authorTypeRecent.get(`${author.id}|${type.id}`) ?? 0) >=
        CIRCLE_TYPE_AUTHOR_WEEKLY_MAX
    ) return false;
    if (strictCaps) {
      if ((state.formatCounts.get(type.format) ?? 0) >= state.formatMax) {
        return false;
      }
      if ((state.toneCounts.get(type.tone) ?? 0) >= state.toneMax) return false;
    }
    return true;
  });
}

function pickType(
  state: PlanState,
  author: { id: string; archetype: string; traits: readonly string[] },
  domain: CircleDomainCode,
  seed: string,
): CirclePostType | null {
  for (const strictCaps of [true, false]) {
    const candidates = typeCandidates(state, author, domain, strictCaps);
    const picked = pickWeighted(
      candidates,
      (type) =>
        CIRCLE_ENTERTAINMENT_WEIGHT[circleFormat(type.format).entertainment] *
        cooldownFactor(state, type.id),
      seed,
    );
    if (picked) return picked;
  }
  return null;
}

function claimType(state: PlanState, type: CirclePostType): void {
  state.usedTypes.add(type.id);
  state.formatCounts.set(
    type.format,
    (state.formatCounts.get(type.format) ?? 0) + 1,
  );
  state.toneCounts.set(type.tone, (state.toneCounts.get(type.tone) ?? 0) + 1);
}

// ── 時段（6.1）──────────────────────────────────────────────────────────

/** 少數類型本身就有時間感。 */
const TYPE_DAY_PARTS: Readonly<Record<string, readonly TaipeiDayPart[]>> = {
  C041: ["evening", "late_night"],
  C057: ["morning", "noon"],
  C072: ["evening", "late_night"],
  C078: ["evening", "late_night"],
  C100: ["late_night"],
  C124: ["late_night"],
};

function dayPartWeights(author: CirclePasserby): number[] {
  const weights = [2, 2, 2, 2, 2, 1];
  const boost = (part: TaipeiDayPart, factor: number) => {
    weights[DAY_PARTS.indexOf(part)] *= factor;
  };
  if (author.archetype === "commuter") {
    boost("morning", 2);
    boost("early_evening", 2);
  }
  if (author.traits.includes("night_owl")) {
    boost("late_night", 4);
    boost("evening", 1.5);
  }
  if (author.traits.includes("student")) {
    boost("afternoon", 1.5);
    boost("late_night", 2);
  }
  if (
    author.traits.includes("early_bird") ||
    author.archetype === "dividend_investor" ||
    author.archetype === "day_trader"
  ) {
    boost("morning", 3);
  }
  if (author.archetype === "elder_vibe") {
    boost("morning", 2);
    boost("late_night", 0.3);
  }
  return weights;
}

function pickDayPart(
  author: CirclePasserby,
  typeId: string,
  seed: string,
): TaipeiDayPart {
  const fixed = TYPE_DAY_PARTS[typeId];
  if (fixed) return pickFrom(fixed, seed);
  const weights = dayPartWeights(author);
  return pickWeighted(
    DAY_PARTS,
    (part) => weights[DAY_PARTS.indexOf(part)],
    seed,
  ) ?? "evening";
}

// ── 主函式 ───────────────────────────────────────────────────────────────

export function circleDailyPlan(
  isoDate: string,
  options: CirclePlanOptions = {},
): CirclePlannedPost[] {
  const enabledConditional = new Set(options.enabledConditionalDomains ?? []);
  const { authorTypeRecent, typeLastSeen } = recentIndexes(
    isoDate,
    options.recentPosts ?? [],
  );
  const state: PlanState = {
    isoDate,
    usedAuthors: new Set(),
    usedTypes: new Set(),
    formatCounts: new Map(),
    toneCounts: new Map(),
    formatMax: Math.floor(
      CIRCLE_PASSERBY_POSTS_PER_DAY * CIRCLE_FORMAT_DAILY_SHARE_MAX,
    ),
    toneMax: Math.floor(
      CIRCLE_PASSERBY_POSTS_PER_DAY * CIRCLE_TONE_DAILY_SHARE_MAX,
    ),
    authorTypeRecent,
    typeLastSeen,
  };
  const events = circleEventsOn(isoDate);
  const plan: CirclePlannedPost[] = [];

  // 1. 爆文：每天 2 則，作者當天的一般貼文讓位。
  const viral = options.viralLaunchDate
    ? circleViralPostsOn(
      isoDate,
      options.viralLaunchDate,
      options.disabledViralIds,
    )
    : [];
  for (const [index, post] of viral.entries()) {
    state.usedAuthors.add(post.authorId);
    plan.push({
      kind: "viral",
      authorId: post.authorId,
      postDate: isoDate,
      slot: 0,
      dayPart: pickFrom(
        post.dayParts,
        `${post.authorId}|${isoDate}|circle|viral_part|${index}`,
      ),
      topicTag: post.topicTag,
      postTypeId: post.id,
      format: "viral",
      tone: "viral",
      riskTier: circleDomain(post.topicTag).tier,
      storyId: null,
      storyEpisode: null,
      eventId: null,
      viralId: post.id,
    });
  }

  // 2. 城市帳號每天 4 則，先排；事件日第一則一定是事件題材。
  const cityPosts = cityPlan(
    isoDate,
    state,
    events.length > 0 ? events[0] : null,
  );

  // 3. 剩下的格子分到各領域，再抽作者與類型。
  const maxFor = (code: CircleDomainCode) =>
    Math.min(
      CIRCLE_DOMAIN_DAILY_MAX[code] ?? Infinity,
      circlePostTypesIn(code).filter((type) => !state.usedTypes.has(type.id))
        .length,
    );
  const counts = domainCounts(
    isoDate,
    CIRCLE_PASSERBY_POSTS_PER_DAY - viral.length,
    domainShares(isoDate, enabledConditional),
    maxFor,
  );
  // 事件日相關領域先排，配額加倍才不會被別的領域先用掉形式與語氣的額度。
  const eventDomains = new Set(events.flatMap((event) => event.domains));
  const domainOrder = [
    ...shuffleSeeded(
      [...counts.keys()].filter((code) => eventDomains.has(code)),
      `${isoDate}|circle|domain_order|event`,
    ),
    ...shuffleSeeded(
      [...counts.keys()].filter((code) => !eventDomains.has(code)),
      `${isoDate}|circle|domain_order`,
    ),
  ];
  const passerbyPlan: CirclePlannedPost[] = [];
  const placed = new Map<CircleDomainCode, number>();
  const place = (
    domain: CircleDomainCode,
    seedBase: string,
    strictCaps: boolean,
  ): boolean => {
    const pool = CIRCLE_PASSERSBY.filter((author) =>
      !state.usedAuthors.has(author.id) && author.interests.includes(domain) &&
      typeCandidates(state, author, domain, strictCaps).length > 0
    );
    const author = pickWeighted(
      pool,
      (candidate) => candidate.postRate,
      `${seedBase}|author`,
    );
    if (!author) return false;
    const seed = `${author.id}|${isoDate}|circle|0`;
    const type = pickType(state, author, domain, `${seed}|type`);
    if (!type) return false;
    state.usedAuthors.add(author.id);
    claimType(state, type);
    placed.set(domain, (placed.get(domain) ?? 0) + 1);
    passerbyPlan.push({
      kind: "passerby",
      authorId: author.id,
      postDate: isoDate,
      slot: 0,
      dayPart: pickDayPart(author, type.id, `${seed}|day_part`),
      topicTag: domain,
      postTypeId: type.id,
      format: type.format,
      tone: type.tone,
      riskTier: circleDomain(domain).tier,
      storyId: null,
      storyEpisode: null,
      eventId: events.find((event) => event.domains.includes(domain))?.id ??
        null,
      viralId: null,
    });
    return true;
  };
  // 先照配額排、而且守住形式與語氣上限；守不住的格子先留著。
  let deferred = 0;
  for (const domain of domainOrder) {
    for (let index = 0; index < (counts.get(domain) ?? 0); index++) {
      if (!place(domain, `${isoDate}|circle|${domain}|${index}`, true)) {
        deferred++;
      }
    }
  }
  // 留著的格子挪到還守得住上限的領域；都排不出來才放寬上限。
  for (let index = 0; index < deferred; index++) {
    const seedBase = `${isoDate}|circle|deferred|${index}`;
    const open = domainOrder.filter((domain) =>
      (placed.get(domain) ?? 0) < maxFor(domain)
    );
    if (open.some((domain) => place(domain, seedBase, true))) continue;
    open.some((domain) => place(domain, seedBase, false));
  }

  // 4. 世界觀週更劇情：替相關領域的 1–2 則指定「接哪一集」。
  for (const episode of circleStoryEpisodesOn(isoDate)) {
    const inDomain = passerbyPlan.filter((post) =>
      post.topicTag === episode.domain && post.storyId === null
    );
    const wanted = 1 +
      (circleHash(`${isoDate}|circle|story_posts|${episode.storyId}`) % 2);
    for (
      const post of shuffleSeeded(
        inDomain,
        `${isoDate}|circle|story_assign|${episode.storyId}`,
      ).slice(0, wanted)
    ) {
      post.storyId = episode.storyId;
      post.storyEpisode = episode.episodeIndex;
    }
  }
  plan.push(...passerbyPlan, ...cityPosts);

  return plan.sort(comparePlannedPosts);
}

/** 城市帳號的退路領域：都是開放領域、題材泛用。 */
const CITY_FALLBACK_DOMAINS: readonly CircleDomainCode[] = [
  "D23",
  "D20",
  "D12",
  "D21",
  "D13",
  "D16",
  "D14",
  "D24",
];

function cityPlan(
  isoDate: string,
  state: PlanState,
  event: { id: string; domains: readonly CircleDomainCode[] } | null,
): CirclePlannedPost[] {
  const accounts = shuffleSeeded(
    CIRCLE_CITY_ACCOUNTS,
    `${isoDate}|circle|city_order`,
  ).slice(0, CIRCLE_CITY_POSTS_PER_DAY);
  const cityDayParts: readonly TaipeiDayPart[] = [
    "morning",
    "noon",
    "afternoon",
    "early_evening",
    "evening",
  ];
  const posts: CirclePlannedPost[] = [];
  for (const [index, account] of accounts.entries()) {
    const seed = `${account.id}|${isoDate}|circle|0`;
    const isEventPost = index === 0 && event !== null;
    const focus = shuffleSeeded(
      account.focus.filter((code) => circleDomain(code).tier === "open"),
      `${seed}|focus`,
    );
    // 事件題材優先挑跟事件相關的關注領域；事件本身由 eventId 帶進 prompt。
    const preferred = isEventPost && event
      ? focus.filter((code) => event.domains.includes(code))
      : [];
    const domains = [
      ...new Set([...preferred, ...focus, ...CITY_FALLBACK_DOMAINS]),
    ];
    const pseudoAuthor = {
      id: account.id,
      archetype: "city_account",
      traits: [] as string[],
    };
    for (const domain of domains) {
      const type = pickType(
        state,
        pseudoAuthor,
        domain,
        `${seed}|type|${domain}`,
      );
      if (!type) continue;
      claimType(state, type);
      posts.push({
        kind: "city",
        authorId: account.id,
        postDate: isoDate,
        slot: 0,
        dayPart: pickFrom(cityDayParts, `${seed}|day_part`),
        topicTag: domain,
        postTypeId: type.id,
        format: type.format,
        tone: type.tone,
        riskTier: "open",
        storyId: null,
        storyEpisode: null,
        eventId: isEventPost && event ? event.id : null,
        viralId: null,
      });
      break;
    }
  }
  return posts;
}

function comparePlannedPosts(
  a: CirclePlannedPost,
  b: CirclePlannedPost,
): number {
  const part = DAY_PARTS.indexOf(a.dayPart) - DAY_PARTS.indexOf(b.dayPart);
  if (part !== 0) return part;
  return a.authorId < b.authorId ? -1 : a.authorId > b.authorId ? 1 : 0;
}

/**
 * 排程排到的爆文要發布的原文、專屬梗圖與串的演員規則（4A.9）。爆文庫只能經過排程讀
 * （`circle_viral_source_test.ts`），生成流程只拿得到計畫裡真的排到的那一格，不能拿
 * 爆文去補生成失敗的位子。不是爆文格子、或作者對不上，回 null。
 */
export function circleScheduledViral(post: CirclePlannedPost): {
  body: string;
  imageId: string;
  threadRules: readonly CircleViralThreadRule[];
} | null {
  if (post.kind !== "viral" || post.viralId === null) return null;
  const viral = circleViralPost(post.viralId);
  if (!viral || viral.authorId !== post.authorId) return null;
  return {
    body: viral.text,
    imageId: viral.imageId,
    threadRules: viral.threadRules,
  };
}

/**
 * 已經發布的爆文（feed 從 DB 讀到 `post_type_id` 是 V01–V20）串要套的演員規則。爆文庫仍只經
 * 排程讀；這裡只回規則，不回原文，也不能拿來發文。
 */
export function circleScheduledViralThreadRules(
  viralId: string,
): readonly CircleViralThreadRule[] {
  return circleViralPost(viralId)?.threadRules ?? [];
}

/** 生活圈貼文的鍵（5.1）：`c:{authorId}:{postDate}:{slot}`。 */
export function circlePostKey(
  post: Pick<CirclePlannedPost, "authorId" | "postDate" | "slot">,
): string {
  return `c:${post.authorId}:${post.postDate}:${post.slot}`;
}

/** 測試與監控用：這份計畫裡高娛樂形式佔幾成（爆文不算）。 */
export function highEntertainmentShare(
  plan: readonly CirclePlannedPost[],
): number {
  const regular = plan.filter((post) => post.format !== "viral");
  if (regular.length === 0) return 0;
  const high =
    regular.filter((post) =>
      circleFormat(post.format as CircleFormatCode).entertainment === "high"
    ).length;
  return high / regular.length;
}
