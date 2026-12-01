// 生活圈留言串的結構（PR-4b，規格 4A.5、6.3、4A.9）：熱度、每波則數、演員表、
// 骨架（誰回誰、第幾則、什麼時候）。純函式，全部由貼文鍵當種子決定，重算一定一樣。
// 模型只負責照骨架寫每一則的文字，結構不讓模型決定。
//
// 她的貼文底下的串（kind 是 `her`）在 PR-4c 加入（修訂十五）：熱度 0–1、最多兩波，
// 留言者對她友善，她本人回其中 1–2 則（6.3、3.3 第 3 條）。
import type {
  CircleDomainCode,
  CircleFormatCode,
} from "./circle_content_types.ts";
import {
  CIRCLE_COMMENT_OFFSET_MAX_MINUTES,
  CIRCLE_HER_THREAD_MAX_WAVE,
  CIRCLE_THREAD_MAX_COMMENTS_PER_WAVE,
  CIRCLE_THREAD_MAX_HEAT,
  CIRCLE_THREAD_MAX_WAVE,
  type CircleStoredComment,
} from "./circle_db_contract.ts";
import {
  intBetween,
  pickWeighted,
  rollUnit,
  shuffleSeeded,
} from "./circle_random.ts";
import {
  CIRCLE_CITY_ACCOUNTS,
  CIRCLE_PASSERSBY,
  type CirclePasserby,
} from "./circle_roster.ts";
import type { CircleViralThreadRule } from "./circle_schedule.ts";

export type CircleThreadPostKind = "passerby" | "city" | "viral" | "her";

/** 她的貼文沒有領域代碼；挑留言者時用「人生與心情」當預設。 */
export const CIRCLE_HER_POST_TOPIC: CircleDomainCode = "D23";

/** 產生串所需的貼文資訊（feed 或生成流程從貼文列組出來）。 */
export interface CircleThreadPostInfo {
  postKey: string;
  kind: CircleThreadPostKind;
  authorId: string;
  topicTag: CircleDomainCode;
  /** 爆文是 `"viral"`，她的貼文是 `"her"`。 */
  format: CircleFormatCode | "viral" | "her";
  /** 爆文的演員規則（V11、V16 套 D02；V01、V14、V20 套 D05），其他是空陣列。 */
  threadRules: readonly CircleViralThreadRule[];
}

// ── 熱度（4A.5）──────────────────────────────────────────────────────────

/** 熱度 0 常見的形式：感謝文、求推薦、開箱。 */
const CALM_FORMATS: ReadonlySet<string> = new Set(["F04", "F15", "F19"]);
/** 熱度 2 常見的形式：靠北文、戰文、反串。 */
const FIGHT_FORMATS: ReadonlySet<string> = new Set(["F02", "F06", "F07"]);
/** 熱度 3（大戰）以這三個領域為主。 */
const BATTLE_DOMAINS: ReadonlySet<string> = new Set(["D02", "D05", "D06"]);

type HeatWeights = readonly [number, number, number, number];

function heatWeights(post: CircleThreadPostInfo): HeatWeights {
  // 她的貼文串熱度 0–1（6.3：她不會被捲進吵架串）。
  if (post.kind === "her") return [0.6, 0.4, 0, 0];
  if (CALM_FORMATS.has(post.format)) return [0.7, 0.3, 0, 0];
  if (FIGHT_FORMATS.has(post.format)) {
    return BATTLE_DOMAINS.has(post.topicTag)
      ? [0.05, 0.3, 0.4, 0.25]
      : [0.1, 0.35, 0.5, 0.05];
  }
  return [0.45, 0.45, 0.1, 0];
}

/** 串的熱度 0–3。爆文固定 3（4A.9）。第二波以後沿用第一波存下來的熱度，不重算。 */
export function circleThreadHeat(post: CircleThreadPostInfo): number {
  if (post.kind === "viral") return CIRCLE_THREAD_MAX_HEAT;
  const weights = heatWeights(post);
  return pickWeighted(
    [0, 1, 2, 3],
    (heat) => weights[heat],
    `${post.postKey}|circle|heat`,
  ) ?? 0;
}

/** 這種貼文最多幾波（wave 從 0 起算）：爆文 3 波（0–2），她的貼文與其他 2 波（0–1）。 */
export function circleThreadMaxWave(post: CircleThreadPostInfo): number {
  if (post.kind === "viral") return CIRCLE_THREAD_MAX_WAVE;
  return post.kind === "her" ? CIRCLE_HER_THREAD_MAX_WAVE : 1;
}

const FIRST_WAVE_RANGE: Readonly<Record<number, readonly [number, number]>> = {
  0: [0, 4],
  1: [2, 6],
  2: [4, 10],
  3: [8, 12],
};

/** 她的貼文串第一波的則數：至少 2 則，她才有別人的留言可以回（6.3）。 */
const HER_FIRST_WAVE_RANGE: Readonly<
  Record<number, readonly [number, number]>
> = {
  0: [2, 4],
  1: [2, 6],
};
/** 她本人在自己的串裡，兩波合計回幾則（6.3、修訂十六）。 */
export const CIRCLE_HER_REPLIES_MIN = 1;
export const CIRCLE_HER_REPLIES_MAX = 2;

/**
 * 某一波有幾則留言；0＝這一波（以及之後）不生成。
 * - 第一波：熱度 0 是 0–4、1 是 2–6、2 是 4–10、3 是 8–12；爆文 10–16。她的貼文
 *   至少 2 則（熱度 0 是 2–4、1 是 2–6），她才回得到別人。
 * - 第二波：熱度 1 有一半機率長 0–2 則，熱度 2–3 一定長 2–5 則；爆文 2–5 則。
 * - 第三波只給爆文，2–5 則。
 */
export function circleThreadWaveSize(
  post: CircleThreadPostInfo,
  heat: number,
  wave: number,
): number {
  const seed = `${post.postKey}|circle|wave${wave}|size`;
  if (wave < 0 || wave > circleThreadMaxWave(post)) return 0;
  if (post.kind === "viral") {
    return wave === 0 ? intBetween(seed, 10, 16) : intBetween(seed, 2, 5);
  }
  if (wave === 0) {
    const [min, max] = (post.kind === "her"
      ? HER_FIRST_WAVE_RANGE[heat]
      : FIRST_WAVE_RANGE[heat]) ?? [0, 0];
    return intBetween(seed, min, max);
  }
  if (heat === 0) return 0;
  if (heat === 1) {
    return rollUnit(`${seed}|chance`) < 0.5 ? intBetween(seed, 0, 2) : 0;
  }
  return intBetween(seed, 2, 5);
}

/**
 * 最多幾層（1＝全部直接留在貼文底下）：熱度 0 一層、1–2 兩層、3 與爆文三層。她的
 * 貼文一律兩層：她要回別人的留言，熱度 0 也一樣。
 */
export function circleThreadMaxLayers(
  post: CircleThreadPostInfo,
  heat: number,
): number {
  if (post.kind === "viral" || heat >= 3) return 3;
  if (post.kind === "her") return 2;
  return heat === 0 ? 1 : 2;
}

// ── 演員表（6.3、4A.5、4A.9）──────────────────────────────────────────────

export type CircleThreadRole =
  | "fan"
  | "snark"
  | "asker"
  | "sharer"
  | "pro"
  | "con"
  | "peacemaker"
  | "derailer"
  | "spectator"
  | "sequel";

export const CIRCLE_THREAD_ROLE_DESCRIPTIONS: Readonly<
  Record<CircleThreadRole, string>
> = {
  fan: "同好：附和、補充自己也有同感",
  snark: "吐槽：用玩笑或酸一下的方式唱反調，針對內容不針對人",
  asker: "問問題：好奇追問細節",
  sharer: "分享經驗：講自己類似的經歷",
  pro: "正方：支持貼文的立場，講自己的理由",
  con: "反方：不同意貼文的立場，講自己的理由",
  peacemaker: "理性勸架仔：試著讓兩邊各退一步",
  derailer: "歪樓仔：把話題帶到完全無關的地方，是喜劇擔當",
  spectator: "看戲仔：在旁邊起鬨、搬板凳",
  sequel: "求後續：想知道後來怎麼了",
};

/** 會唱反調的角色，分給吐槽程度高的路人。 */
const CONFRONTATIONAL_ROLES: ReadonlySet<CircleThreadRole> = new Set([
  "con",
  "snark",
  "pro",
  "derailer",
]);

export interface CircleThreadActor {
  id: string;
  kind: "passerby" | "city";
  role: CircleThreadRole;
}

const CAST_SIZE_RANGE: Readonly<Record<number, readonly [number, number]>> = {
  0: [1, 3],
  1: [2, 4],
  2: [3, 6],
  3: [5, 8],
};

/** 城市帳號到別人的貼文底下「海巡」的機率（6.3：低機率）。 */
export const CIRCLE_CITY_PATROL_RATE = 0.1;

function rolesFor(
  post: CircleThreadPostInfo,
  heat: number,
  size: number,
  seed: string,
): CircleThreadRole[] {
  const required: CircleThreadRole[] = [];
  let pool: CircleThreadRole[];
  if (post.kind === "her") {
    // 對她的留言要友善、不性化、不追求（3.3 第 3 條）：只有同好、問問題、分享經驗。
    pool = ["fan", "asker", "sharer"];
    const roles: CircleThreadRole[] = [];
    for (let index = 0; index < size; index++) {
      roles.push(pool[intBetween(`${seed}|role|${index}`, 0, pool.length - 1)]);
    }
    return roles;
  }
  if (post.kind === "viral") {
    // 爆文是熱度 3 的吵架串，另外加看戲仔與求後續（4A.9）。
    required.push("pro", "con", "spectator", "sequel");
    pool = ["snark", "fan", "sharer", "asker", "spectator"];
  } else if (heat >= 2) {
    required.push("pro", "con");
    pool = ["pro", "con", "snark", "fan"];
  } else if (heat === 1) {
    required.push(rollUnit(`${seed}|dissent`) < 0.5 ? "snark" : "con");
    pool = ["fan", "asker", "sharer"];
  } else {
    pool = ["fan", "asker", "sharer"];
  }
  if (heat >= 2 && rollUnit(`${seed}|wildcard`) < 0.6) {
    required.push(
      rollUnit(`${seed}|wildcard_kind`) < 0.5 ? "peacemaker" : "derailer",
    );
  }
  const roles = required.slice(0, size);
  for (let index = roles.length; index < size; index++) {
    roles.push(pool[intBetween(`${seed}|role|${index}`, 0, pool.length - 1)]);
  }
  return roles;
}

/**
 * 這串的留言者（不含作者本人）：依熱度 1–8 位，從興趣跟貼文領域相符的路人裡挑，
 * 不夠再從其他路人補；兩位以上一定男女都有。城市帳號以低機率加一位海巡。
 * 人數不超過第一波的則數。吵架串一定有正反兩方。
 */
export function circleThreadCast(
  post: CircleThreadPostInfo,
  heat: number,
): CircleThreadActor[] {
  const seed = `${post.postKey}|circle|cast`;
  const firstWave = Math.max(1, circleThreadWaveSize(post, heat, 0));
  const [min, max] = post.kind === "viral"
    ? [6, 8]
    : CAST_SIZE_RANGE[heat] ?? [1, 3];
  const size = Math.min(intBetween(`${seed}|size`, min, max), firstWave);

  const others = CIRCLE_PASSERSBY.filter((p) => p.id !== post.authorId);
  const matching = shuffleSeeded(
    others.filter((p) => p.interests.includes(post.topicTag)),
    `${seed}|matching`,
  );
  const rest = shuffleSeeded(
    others.filter((p) => !p.interests.includes(post.topicTag)),
    `${seed}|rest`,
  );
  const ordered = [...matching, ...rest];
  const chosen: CirclePasserby[] = ordered.slice(0, size);
  // 兩位以上要男女都有（D02 的串一定兩位以上，所以一定男女都有）。
  if (chosen.length >= 2) {
    for (const gender of ["male", "female"] as const) {
      if (chosen.some((p) => p.gender === gender)) continue;
      const swapIn = ordered.slice(size).find((p) => p.gender === gender);
      if (swapIn) chosen[chosen.length - 1] = swapIn;
    }
  }

  // 唱反調的角色分給吐槽程度高的人；同分照洗牌後的順序。
  const roles = rolesFor(post, heat, chosen.length, seed);
  const bySnark = [...chosen].sort((a, b) => b.snark - a.snark);
  const confrontational = roles.filter((r) => CONFRONTATIONAL_ROLES.has(r));
  const gentle = roles.filter((r) => !CONFRONTATIONAL_ROLES.has(r));
  const cast: CircleThreadActor[] = bySnark.map((p, index) => ({
    id: p.id,
    kind: "passerby",
    role: index < confrontational.length
      ? confrontational[index]
      : gentle[index - confrontational.length],
  }));

  const patrols = CIRCLE_CITY_ACCOUNTS.filter((c) => c.id !== post.authorId);
  if (
    patrols.length > 0 &&
    rollUnit(`${seed}|city_patrol`) < CIRCLE_CITY_PATROL_RATE
  ) {
    const focused = patrols.filter((c) => c.focus.includes(post.topicTag));
    const pool = focused.length > 0 ? focused : patrols;
    const city = pool[intBetween(`${seed}|city`, 0, pool.length - 1)];
    cast.push({ id: city.id, kind: "city", role: "fan" });
  }
  return cast;
}

// ── 骨架（6.3）───────────────────────────────────────────────────────────

export interface CircleSkeletonComment {
  /** 留言編號，跨波接續（M1：嚴格遞增）。 */
  n: number;
  /** 回覆哪一則（可以是前幾波的留言）；null＝直接留在貼文底下。 */
  parentN: number | null;
  /** `her` 只會出現在她自己的貼文串（M1 由 DB 檢查）。 */
  authorKind: "passerby" | "city" | "her";
  authorId: string;
  /** 作者本人回覆時是 `"author"`。 */
  role: CircleThreadRole | "author";
  offsetMin: number;
}

/** 回覆別人（而不是直接留言）的機率，依熱度。 */
const REPLY_RATE: Readonly<Record<number, number>> = {
  0: 0,
  1: 0.35,
  2: 0.5,
  3: 0.6,
};

/**
 * 作者本人在這一波回幾則。`existing` 是作者在前幾波已經回的則數：她的貼文兩波合計
 * 回 1–2 則（第一波至少 2 則，所以第一波一定回得到）。
 */
function authorReplyCount(
  post: CircleThreadPostInfo,
  heat: number,
  wave: number,
  size: number,
  existing: number,
): number {
  const seed = `${post.postKey}|circle|wave${wave}|author_replies`;
  // 作者只回覆別人，所以至少要留一則給別人；第二波以後最多 1 則。
  const cap = wave === 0 ? Math.max(0, size - 1) : Math.min(1, size - 1);
  if (post.kind === "her") {
    const remaining = Math.max(0, CIRCLE_HER_REPLIES_MAX - existing);
    const min = wave === 0 ? CIRCLE_HER_REPLIES_MIN : 0;
    return Math.min(intBetween(seed, Math.min(min, remaining), remaining), cap);
  }
  const [min, max] = post.kind === "viral"
    ? [1, 3]
    : heat === 0
    ? [0, 1]
    : heat === 3
    ? [1, 3]
    : [1, 2];
  return Math.min(intBetween(seed, min, max), cap);
}

/** 每一波的時間窗：第一波在貼文後 5 分鐘到 18 小時，之後每波往後一天。 */
export const CIRCLE_THREAD_WAVE_WINDOW_MINUTES = 18 * 60;
export const CIRCLE_THREAD_WAVE_GAP_MINUTES = 24 * 60;

/**
 * 這一波的骨架。`existing` 是前幾波已經 ready 的留言（依編號排序），新的編號接在後面，
 * 回覆對象可以是前幾波的留言（延續既有子串）。作者本人只回覆別人的留言，留言者
 * 不回覆自己。時間單調遞增，回覆一定晚於被回覆的那則。
 */
export function circleThreadSkeleton(opts: {
  post: CircleThreadPostInfo;
  heat: number;
  wave: number;
  cast: readonly CircleThreadActor[];
  existing: readonly CircleStoredComment[];
}): CircleSkeletonComment[] {
  const { post, heat, wave, cast, existing } = opts;
  const size = Math.min(
    circleThreadWaveSize(post, heat, wave),
    CIRCLE_THREAD_MAX_COMMENTS_PER_WAVE,
  );
  if (size === 0 || cast.length === 0) return [];
  const seed = `${post.postKey}|circle|wave${wave}|skeleton`;
  const maxDepth = circleThreadMaxLayers(post, heat) - 1;
  const authorKind = post.kind === "city"
    ? "city"
    : post.kind === "her"
    ? "her"
    : "passerby";

  interface Node {
    n: number;
    depth: number;
    authorId: string;
  }
  const depthOf = new Map<number, number>();
  const nodes: Node[] = [];
  for (const comment of existing) {
    const depth = comment.parent_n === null
      ? 0
      : (depthOf.get(comment.parent_n) ?? 0) + 1;
    depthOf.set(comment.n, depth);
    nodes.push({ n: comment.n, depth, authorId: comment.author_id });
  }
  let nextN = existing.reduce((max, c) => Math.max(max, c.n), 0) + 1;

  // 哪幾則由作者本人回：不能是這一波的第一則（作者只回覆別人）。
  const authorReplies = authorReplyCount(
    post,
    heat,
    wave,
    size,
    existing.filter((c) => c.author_id === post.authorId).length,
  );
  const authorSlots = new Set(
    shuffleSeeded(
      Array.from({ length: Math.max(0, size - 1) }, (_, i) => i + 1),
      `${seed}|author_slots`,
    ).slice(0, authorReplies),
  );
  const speakers = shuffleSeeded(cast, `${seed}|speakers`);

  const base = wave * CIRCLE_THREAD_WAVE_GAP_MINUTES;
  let offset = base + intBetween(`${seed}|first_offset`, 5, 60);
  const cap = Math.min(
    base + CIRCLE_THREAD_WAVE_WINDOW_MINUTES,
    CIRCLE_COMMENT_OFFSET_MAX_MINUTES,
  );

  const skeleton: CircleSkeletonComment[] = [];
  for (let index = 0; index < size; index++) {
    const isAuthor = authorSlots.has(index);
    const speaker = speakers[index % speakers.length];
    const speakerId = isAuthor ? post.authorId : speaker.id;
    const replyable = nodes.filter((node) =>
      node.depth < maxDepth && node.authorId !== speakerId
    );
    const wantsReply = isAuthor ||
      rollUnit(`${seed}|reply|${index}`) < (REPLY_RATE[heat] ?? 0);
    const parent = wantsReply && replyable.length > 0
      ? replyable[
        intBetween(`${seed}|parent|${index}`, 0, replyable.length - 1)
      ]
      : null;
    if (isAuthor && parent === null) {
      // 沒有別人的留言可回：這一則改成一般留言者直接留言。
      skeleton.push(
        comment(nextN, null, speaker, offset),
      );
    } else if (isAuthor && parent !== null) {
      skeleton.push({
        n: nextN,
        parentN: parent.n,
        authorKind,
        authorId: post.authorId,
        role: "author",
        offsetMin: offset,
      });
    } else {
      skeleton.push(comment(nextN, parent?.n ?? null, speaker, offset));
    }
    const added = skeleton[skeleton.length - 1];
    nodes.push({
      n: added.n,
      depth: parent && added.parentN !== null ? parent.depth + 1 : 0,
      authorId: added.authorId,
    });
    nextN++;
    offset = Math.min(cap, offset + intBetween(`${seed}|gap|${index}`, 3, 90));
  }
  return skeleton;
}

function comment(
  n: number,
  parentN: number | null,
  actor: CircleThreadActor,
  offsetMin: number,
): CircleSkeletonComment {
  return {
    n,
    parentN,
    authorKind: actor.kind,
    authorId: actor.id,
    role: actor.role,
    offsetMin,
  };
}

/** 這一波什麼時候可以生成：第一波在發文時刻，之後每波晚一天。 */
export function circleThreadWaveDueAt(postedAt: Date, wave: number): Date {
  return new Date(
    postedAt.getTime() + wave * CIRCLE_THREAD_WAVE_GAP_MINUTES * 60_000,
  );
}
