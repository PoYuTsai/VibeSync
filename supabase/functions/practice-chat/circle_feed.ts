// 生活圈 feed 的純函式（PR-4c，規格 8.1、8.3、8.4）：游標、「為你推薦」的同頁輕排序
// 與多樣性、題材節奏、熱門話題、作者卡、可見留言與串預覽。不碰 DB、不呼叫模型。
//
// 個人化的資料（你按過的讚、你的分支、你近 14 天互動過的話題）由 handler 從 M2 讀好再交進來：
// 「為你推薦」的分支與話題加權、串預覽優先放你參與的子串都在 PR-7e（留言的旗標開著才給）；沒給
// 時照 PR-4c 排，回傳的 `likedByMe` 一律是預設值。靜音（PR-7d）由呼叫端給名單。
import {
  type CircleDomainCode,
  circleDomainLabel,
  isCircleDomainCode,
} from "./circle_content_types.ts";
import {
  circleCommentLikeCount,
  circlePostLikeCount,
} from "./circle_counts.ts";
import type { CircleStoredComment } from "./circle_db_contract.ts";
import { circleCityAccount, circlePasserby } from "./circle_roster.ts";
import { getPracticeGirlProfile } from "./practice_persona.ts";

export type CircleFeedTab = "following" | "for_you";

/** feed 只看最近 7 天（D29），不做滑不完。 */
export const CIRCLE_FEED_WINDOW_DAYS = 7;
export const CIRCLE_FEED_PAGE_SIZE = 20;
/**
 * 每頁最多撈 40 則生活圈貼文，好略過看不到的（有條件領域沒開、停用的爆文），湊滿
 * 20 則看得到的；排序只在這 20 則裡做（8.1，修訂十六）。
 */
export const CIRCLE_FEED_CANDIDATES = 40;
/** 游標裡的鍵最長 80 字，跟 `list_practice_circle_posts` 的 `p_before_post_key` 一致。 */
export const CIRCLE_CURSOR_KEY_MAX = 80;
/** 每頁裡有條件領域最多 3 則；性別觀點與公共議題合計最多 1 則（8.1 題材節奏）。 */
export const CIRCLE_FEED_CONDITIONAL_PER_PAGE = 3;
export const CIRCLE_FEED_HEATED_PER_PAGE = 1;
const HEATED_TOPICS: ReadonlySet<string> = new Set(["D02", "D06"]);
/** 她的貼文在「為你推薦」裡的加權（8.1）。 */
export const CIRCLE_FEED_HER_WEIGHT = 2.0;
/** 你有分支（你在那一串留過言）的串（8.1，PR-7e）。 */
export const CIRCLE_FEED_BRANCH_WEIGHT = 1.5;
/** 你近 14 天按讚或留言過的話題（8.1，PR-7e）。 */
export const CIRCLE_FEED_TOPIC_WEIGHT = 1.3;
/** 互動話題看近幾天（8.1；M2 的互動清單容許到 15 天）。 */
export const CIRCLE_FEED_TOPIC_WINDOW_DAYS = 14;
/**
 * 互動過的貼文不在這次讀到的候選裡時，另外查它的話題；最多查最近互動過的幾則（Bruce 選定：不加
 * migration，每頁最多多 10 次小查詢）。
 */
export const CIRCLE_FEED_TOPIC_LOOKUPS_MAX = 10;
/** 串預覽最多幾則（14 節）。 */
export const CIRCLE_THREAD_PREVIEW_SIZE = 2;

export type CircleFeedAuthorKind = "her" | "passerby" | "city";

/** feed 裡的一則貼文（排序前的候選）。 */
export interface CircleFeedCandidate {
  /** `c:…`（生活圈）或 `g:…`（她的貼文）。 */
  key: string;
  authorKind: CircleFeedAuthorKind;
  authorId: string;
  /** ISO 時間。 */
  postedAt: string;
  /** 她的貼文沒有領域代碼。 */
  topic: CircleDomainCode | null;
  viral: boolean;
}

// ── 游標（keyset：posted_at、key，新到舊）────────────────────────────────

export interface CircleCursor {
  postedAt: string;
  key: string;
}

export function encodeCircleCursor(cursor: CircleCursor): string {
  return btoa(
    String.fromCharCode(
      ...new TextEncoder().encode(
        JSON.stringify({ p: cursor.postedAt, k: cursor.key }),
      ),
    ),
  ).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** 讀不懂的游標一律當成沒給（從頭開始），不報錯。 */
export function decodeCircleCursor(raw: unknown): CircleCursor | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) {
    return null;
  }
  try {
    const padded = raw.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (
      typeof parsed?.p !== "string" || typeof parsed?.k !== "string" ||
      !Number.isFinite(Date.parse(parsed.p)) || parsed.k.length === 0 ||
      parsed.k.length > CIRCLE_CURSOR_KEY_MAX
    ) {
      return null;
    }
    return { postedAt: new Date(parsed.p).toISOString(), key: parsed.k };
  } catch {
    return null;
  }
}

/** (postedAt, key) 新到舊的比較：a 排在 b 前面回負數。 */
export function compareNewestFirst(
  a: { postedAt: string; key: string },
  b: { postedAt: string; key: string },
): number {
  const diff = Date.parse(b.postedAt) - Date.parse(a.postedAt);
  if (diff !== 0) return diff;
  return a.key < b.key ? 1 : a.key > b.key ? -1 : 0;
}

/** 這則在游標之後（比游標舊）才屬於下一頁。 */
export function isAfterCursor(
  item: { postedAt: string; key: string },
  cursor: CircleCursor | null,
): boolean {
  return cursor === null || compareNewestFirst(cursor, item) < 0;
}

/**
 * 一頁的視窗（修訂十六，Bruce 選定）：`pool` 已經新到舊排好，從頭依序看，跳過看不到
 * 的，拿滿 `pageSize` 則看得到的就停。游標設在看過的最後一則，所以比游標新的每一則
 * 不是在這一頁，就是刻意不顯示（看不到、或被題材節奏刷掉）；翻頁不會跳漏，也不會重複。
 * `complete` 表示 `pool` 已經包含游標之後全部的內容（撈到上限時是 false）。
 */
export function circleFeedWindow<T>(
  pool: readonly T[],
  positionOf: (item: T) => CircleCursor,
  visible: (item: T) => boolean,
  pageSize: number,
  complete: boolean,
): { window: T[]; nextCursor: CircleCursor | null } {
  const window: T[] = [];
  let seen = 0;
  while (seen < pool.length && window.length < pageSize) {
    const item = pool[seen++];
    if (visible(item)) window.push(item);
  }
  const more = seen < pool.length || !complete;
  if (!more || seen === 0) return { window, nextCursor: null };
  const last = positionOf(pool[seen - 1]);
  return {
    window,
    nextCursor: { postedAt: last.postedAt, key: last.key },
  };
}

// ── 為你推薦的同頁輕排序（8.1）────────────────────────────────────────────

/** 時間衰減：一天後剩一半左右。 */
export function circleTimeDecay(hoursAgo: number): number {
  return Math.exp(-Math.max(0, hoursAgo) / 36);
}

function accountType(candidate: CircleFeedCandidate): CircleFeedAuthorKind {
  return candidate.authorKind;
}

/** 「為你推薦」的個人化加權（PR-7e；留言的旗標開著、讀得到才給）。 */
export interface CircleFeedPersonal {
  /** 你在這一串留過言的貼文鍵（×1.5）。 */
  branchKeys: ReadonlySet<string>;
  /** 你近 14 天按讚或留言過的話題（領域代碼，×1.3）。 */
  topics: ReadonlySet<string>;
}

export const CIRCLE_NO_PERSONAL: CircleFeedPersonal = {
  branchKeys: new Set(),
  topics: new Set(),
};

/**
 * 一則候選的加權（8.1）：她的貼文 ×2.0、你有分支的串 ×1.5、你互動過的話題 ×1.3，同時符合就相乘。
 * 她的貼文沒有領域代碼，不會再乘話題。
 */
export function circleForYouWeight(
  candidate: CircleFeedCandidate,
  personal: CircleFeedPersonal = CIRCLE_NO_PERSONAL,
): number {
  return (candidate.authorKind === "her" ? CIRCLE_FEED_HER_WEIGHT : 1) *
    (personal.branchKeys.has(candidate.key) ? CIRCLE_FEED_BRANCH_WEIGHT : 1) *
    (candidate.topic !== null && personal.topics.has(candidate.topic)
      ? CIRCLE_FEED_TOPIC_WEIGHT
      : 1);
}

/**
 * 從一頁的候選裡挑出要顯示的，依分數排好：
 * - 分數＝時間衰減 × 加權（`circleForYouWeight`；沒給個人化時只有她的貼文 2.0）。
 * - 同一作者不連續出現；同類型帳號不連三則（軟規則：排不開時放寬）。
 * - 有條件領域每頁最多 3 則，其中性別觀點與公共議題合計最多 1 則（硬規則）。
 * 呼叫端只給一頁的視窗（`circleFeedWindow`），超過題材節奏的就不顯示、也不回頭補。加權只在這一頁
 * 的視窗裡排先後（題材節奏刷掉哪幾則也照這個順序），不改視窗本身，游標照時間走。
 */
export function rankCircleForYou(
  candidates: readonly CircleFeedCandidate[],
  now: Date,
  pageSize: number = CIRCLE_FEED_PAGE_SIZE,
  conditionalDomains: ReadonlySet<string> = new Set(),
  personal: CircleFeedPersonal = CIRCLE_NO_PERSONAL,
): CircleFeedCandidate[] {
  const scored = candidates.map((candidate) => ({
    candidate,
    score: circleTimeDecay(
      (now.getTime() - Date.parse(candidate.postedAt)) / 3_600_000,
    ) * circleForYouWeight(candidate, personal),
  })).sort((a, b) =>
    b.score - a.score || compareNewestFirst(a.candidate, b.candidate)
  );

  const page: CircleFeedCandidate[] = [];
  let conditional = 0;
  let heated = 0;
  const remaining = [...scored];
  // 題材節奏是硬規則；作者與帳號類型的錯開是軟規則：排不開時放寬，照分數補上，
  // 不讓候選少的時候整批內容消失（8.2：缺內容時照樣回已有的）。
  const pacingAllows = (candidate: CircleFeedCandidate) => {
    const topic = candidate.topic;
    if (!topic || !conditionalDomains.has(topic)) return true;
    if (conditional >= CIRCLE_FEED_CONDITIONAL_PER_PAGE) return false;
    return !(HEATED_TOPICS.has(topic) && heated >= CIRCLE_FEED_HEATED_PER_PAGE);
  };
  const diverse = (candidate: CircleFeedCandidate) => {
    const last = page[page.length - 1];
    const secondLast = page[page.length - 2];
    if (last && last.authorId === candidate.authorId) return false;
    return !(
      last && secondLast &&
      accountType(last) === accountType(candidate) &&
      accountType(secondLast) === accountType(candidate)
    );
  };
  while (page.length < pageSize && remaining.length > 0) {
    let index = remaining.findIndex(({ candidate }) =>
      pacingAllows(candidate) && diverse(candidate)
    );
    if (index < 0) {
      index = remaining.findIndex(({ candidate }) => pacingAllows(candidate));
    }
    if (index < 0) break;
    const [{ candidate }] = remaining.splice(index, 1);
    if (candidate.topic && conditionalDomains.has(candidate.topic)) {
      conditional++;
      if (HEATED_TOPICS.has(candidate.topic)) heated++;
    }
    page.push(candidate);
  }
  return page;
}

/** 熱門話題：最近 24 小時貼文最多的 5 個領域（她的貼文沒有領域，不算）。 */
export function circleTrending(
  candidates: readonly CircleFeedCandidate[],
  now: Date,
  size = 5,
): Array<{ topic: CircleDomainCode; label: string }> {
  const counts = new Map<CircleDomainCode, number>();
  for (const candidate of candidates) {
    if (!candidate.topic) continue;
    if (now.getTime() - Date.parse(candidate.postedAt) > 24 * 3_600_000) {
      continue;
    }
    counts.set(candidate.topic, (counts.get(candidate.topic) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, size)
    .map(([topic]) => ({ topic, label: circleDomainLabel(topic) }));
}

/** 請求裡的話題篩選：只收認得的領域代碼。 */
export function parseCircleTopic(raw: unknown): CircleDomainCode | null {
  return typeof raw === "string" && isCircleDomainCode(raw) ? raw : null;
}

// ── 作者卡（8.4）────────────────────────────────────────────────────────────

export interface CircleAuthorView {
  kind: CircleFeedAuthorKind;
  id: string;
  displayName: string;
  handle: string | null;
  /** App 讀打包的頭像；讀不到時用一個字加漸層。她的頭像由 App 依 id 讀既有素材。 */
  avatar:
    | { assetId: string | null; glyph: string; a: string; b: string }
    | null;
  /** 只有已抽到的她可以私訊（D1）。 */
  canDm: boolean;
  /** 路人與城市帳號的個人頁顯示「AI 模擬帳號」（3.5）。 */
  simulated: true;
}

/** 名冊裡找不到就回 null（呼叫端略過那一則，不讓不認得的帳號出現）。 */
export function circleAuthorView(
  kind: CircleFeedAuthorKind,
  id: string,
): CircleAuthorView | null {
  if (kind === "passerby") {
    const p = circlePasserby(id);
    if (!p) return null;
    return {
      kind,
      id,
      displayName: p.displayName,
      handle: p.handle,
      avatar: {
        assetId: p.avatar.assetId,
        glyph: p.avatar.glyph,
        a: p.avatar.colorA,
        b: p.avatar.colorB,
      },
      canDm: false,
      simulated: true,
    };
  }
  if (kind === "city") {
    const c = circleCityAccount(id);
    if (!c) return null;
    return {
      kind,
      id,
      displayName: c.displayName,
      handle: c.handle,
      avatar: { assetId: null, glyph: c.glyph, a: c.colorA, b: c.colorB },
      canDm: false,
      simulated: true,
    };
  }
  const girl = getPracticeGirlProfile(id);
  if (!girl) return null;
  return {
    kind,
    id,
    displayName: girl.displayName,
    handle: null,
    avatar: null,
    canDm: true,
    simulated: true,
  };
}

/** 貼文鍵的作者：`c:{authorId}:…` 或 `g:{profileId}:…`。 */
/** `YYYY-MM-DD` 而且是真的日期（`2026-99-99`、`2026-02-30` 都不算）。 */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

export function circleAuthorOfKey(
  key: string,
): { kind: CircleFeedAuthorKind; id: string } | null {
  const match = /^([cg]):([a-z0-9_]+):(\d{4}-\d{2}-\d{2}):[01]$/.exec(key);
  if (!match || !isCalendarDate(match[3])) return null;
  if (match[1] === "g") return { kind: "her", id: match[2] };
  return {
    kind: match[2].startsWith("city_") ? "city" : "passerby",
    id: match[2],
  };
}

// ── 留言（6.3、8.3）────────────────────────────────────────────────────────

/** 已經到時間的留言（貼文時刻＋offset_min ≤ 現在），依編號排序。串會隨時間長出來。 */
export function circleVisibleComments(
  comments: readonly CircleStoredComment[],
  postedAt: Date,
  now: Date,
): CircleStoredComment[] {
  const nowMs = now.getTime();
  const visible = comments.filter((c) =>
    postedAt.getTime() + c.offset_min * 60_000 <= nowMs
  ).sort((a, b) => a.n - b.n);
  // 回覆對象還沒出現的留言先不顯示（offset 遞增，正常不會發生）。
  const shown = new Set<number>();
  return visible.filter((c) => {
    if (c.parent_n !== null && !shown.has(c.parent_n)) return false;
    shown.add(c.n);
    return true;
  });
}

export interface CircleCommentView {
  key: string;
  n: number;
  parentN: number | null;
  author: CircleAuthorView;
  body: string;
  postedAt: string;
  likes: number;
  /** 這位使用者按過讚沒有；按讚的旗標關著、或讀不到時一律 false（PR-7）。 */
  likedByMe: boolean;
}

/**
 * 留言的對外格式：鍵是 `{postKey}#w{wave}.{n}`（5.1）。作者不在名冊、或被你靜音（8.3，PR-7d）的
 * 整則略過，接在底下的回覆跟著略過。讚數照全部到時間的留言排位算，靜音不會讓別則的讚數變動。
 */
export function circleCommentViews(opts: {
  postKey: string;
  waves: ReadonlyArray<
    { wave: number; comments: readonly CircleStoredComment[] }
  >;
  postedAt: Date;
  now: Date;
  isViral: boolean;
  /** 被你靜音的帳號（回報與靜音的旗標關著時不給）。 */
  mutedAuthors?: ReadonlySet<string>;
}): CircleCommentView[] {
  const waveOf = new Map<number, number>();
  const all: CircleStoredComment[] = [];
  for (const wave of opts.waves) {
    for (const c of wave.comments) {
      waveOf.set(c.n, wave.wave);
      all.push(c);
    }
  }
  const views: CircleCommentView[] = [];
  const dropped = new Set<number>();
  circleVisibleComments(all, opts.postedAt, opts.now).forEach(
    (c, position) => {
      const author = circleAuthorView(c.author_kind, c.author_id);
      if (
        !author || opts.mutedAuthors?.has(c.author_id) ||
        (c.parent_n !== null && dropped.has(c.parent_n))
      ) {
        dropped.add(c.n);
        return;
      }
      const key = `${opts.postKey}#w${waveOf.get(c.n) ?? 0}.${c.n}`;
      views.push({
        key,
        n: c.n,
        parentN: c.parent_n,
        author,
        body: c.body,
        postedAt: new Date(opts.postedAt.getTime() + c.offset_min * 60_000)
          .toISOString(),
        likes: circleCommentLikeCount({
          commentKey: key,
          position,
          postIsViral: opts.isViral,
          postedAtMs: opts.postedAt.getTime(),
          nowMs: opts.now.getTime(),
        }),
        likedByMe: false,
      });
    },
  );
  return views;
}

/**
 * 串預覽：最前面的兩則（優先直接留在貼文底下的）。`joinedRoots` 是你參與的子串（你的分支接在它
 * 底下的頂層留言編號，8.3，PR-7e）：有的話那幾則頂層留言排最前面，其餘照原本的順序補滿；沒有時
 * 跟 PR-4c 一樣。預覽仍只放全域留言，你自己的回覆由 `myBranchCount` 表示。
 */
export function circleThreadPreview(
  views: readonly CircleCommentView[],
  size = CIRCLE_THREAD_PREVIEW_SIZE,
  joinedRoots: ReadonlySet<number> = new Set(),
): CircleCommentView[] {
  const topLevel = views.filter((v) => v.parentN === null);
  const base = topLevel.length >= size ? topLevel : views;
  const joined = topLevel.filter((v) => joinedRoots.has(v.n));
  if (joined.length === 0) return base.slice(0, size);
  return [...joined, ...base.filter((v) => !joined.includes(v))].slice(0, size);
}

/** 互動清單裡的一列（`list_practice_circle_interactions`；同 circle_user_store 的形狀）。 */
export interface CircleInteractionLike {
  postKey: string;
  occurredAt: string;
}

/**
 * 互動話題加權要的話題（8.1，PR-7e）：從你近 14 天按讚與留言過的貼文挑出生活圈的（她的貼文沒有領域
 * 代碼，不算），依最近互動的先後去重。`known` 是這次已經讀到的貼文（鍵 → 領域代碼），它們的話題
 * 直接算；不在裡面的，最近的最多 `maxLookups` 則交給呼叫端去查（Bruce 選定：不加 migration）。
 */
export function circleInteractionTopicPlan(
  interactions: readonly CircleInteractionLike[],
  known: ReadonlyMap<string, CircleDomainCode | null>,
  maxLookups: number = CIRCLE_FEED_TOPIC_LOOKUPS_MAX,
): { topics: Set<CircleDomainCode>; lookups: string[] } {
  const topics = new Set<CircleDomainCode>();
  const lookups: string[] = [];
  const seen = new Set<string>();
  const ordered = [...interactions].sort((a, b) =>
    Date.parse(b.occurredAt) - Date.parse(a.occurredAt)
  );
  for (const { postKey } of ordered) {
    if (seen.has(postKey)) continue;
    seen.add(postKey);
    const author = circleAuthorOfKey(postKey);
    if (!author || author.kind === "her") continue;
    if (known.has(postKey)) {
      const topic = known.get(postKey);
      if (topic) topics.add(topic);
      continue;
    }
    if (lookups.length < maxLookups) lookups.push(postKey);
  }
  return { topics, lookups };
}

/** 貼文的模擬讚數（6.4）。 */
export function circlePostLikes(opts: {
  key: string;
  author: { kind: CircleFeedAuthorKind; id: string };
  postedAt: Date;
  now: Date;
  isViral: boolean;
}): number {
  return circlePostLikeCount({
    postKey: opts.key,
    authorId: opts.author.id,
    authorKind: opts.author.kind,
    isViral: opts.isViral,
    postedAtMs: opts.postedAt.getTime(),
    nowMs: opts.now.getTime(),
  });
}
