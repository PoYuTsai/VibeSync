// 生活圈的回覆（PR-7b，規格 7.2–7.5、8.5）：請求格式、額度、誰來回、決策閘的輸入、延遲，
// 以及串詳情裡「你的分支」的對外格式。純函式，不碰 DB、不呼叫模型。
//
// 送出回覆時 Edge 先算好決策閘的結果，跟使用者的回覆一起交給 M2 的
// insert_practice_circle_user_reply，同一筆交易建 AI 的列（5.3）。AI 的回覆內容在 PR-7c
// 生成；這裡只決定誰回、回不回、什麼時候出現。

import { DESIRE_NOT_INSULT_TERMS } from "../_shared/crude_offense.ts";
import type { TierName } from "../_shared/quota.ts";
import { addDaysToIsoDate } from "./circle_calendar.ts";
import { taipeiDay } from "./circle_cost.ts";
import { circleCrudeInsult, circleOffenseText } from "./circle_crude.ts";
import {
  circleAuthorOfKey,
  type CircleAuthorView,
  circleAuthorView,
  type CircleCommentView,
} from "./circle_feed.ts";
import {
  type CircleGateDecision,
  type CircleHerRelationship,
  circlePickResponder,
  circleReplyDelayMinutes,
  circleReplyGate,
  type CircleReplyTargetKind,
  type CircleResponderKind,
} from "./circle_policy.ts";
import { circlePasserby } from "./circle_roster.ts";
import {
  CIRCLE_REPLY_TIER_DAILY_QUOTAS,
  CIRCLE_USER_REPLY_DAILY_HARD_CAP,
  CIRCLE_USER_REPLY_MAX_CHARS,
} from "./circle_user_db_contract.ts";
import { containsCircleSlur } from "./circle_validate.ts";
import { momentQuietDayPartsFor } from "./moments_schedule.ts";
import { getPracticeGirlProfile } from "./practice_persona.ts";
import { type PartnerMood, relationshipStageFor } from "./temperature.ts";
import { taipeiTimeContextFor } from "./time_context.ts";

// ── 鍵的格式（跟 M2 的 CHECK 同一個形）──────────────────────────────────────

/** 貼文鍵、留言的後綴（編號 1–999、不補 0）、分支節點的鍵。 */
export const CIRCLE_POST_KEY_RE =
  /^(g:practice_girl_[0-9]{3}|c:(pb_[0-9]{3}|city_[a-z_]{1,32})):[0-9]{4}-[0-9]{2}-[0-9]{2}:[01]$/;
export const CIRCLE_COMMENT_SUFFIX_RE = /^#w[0-2]\.[1-9][0-9]{0,2}$/;
export const CIRCLE_NODE_REF_RE =
  /^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 回覆的 id：小寫的 UUID（App 產生，重送用同一個）。 */
export const CIRCLE_REPLY_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 貼文鍵：格式對、日期是真的日期。 */
export function isCirclePostKey(key: unknown): key is string {
  return typeof key === "string" && CIRCLE_POST_KEY_RE.test(key) &&
    circleAuthorOfKey(key) !== null;
}

// ── 請求（7.2）──────────────────────────────────────────────────────────────

/** 回覆的對象：貼文本身、全域留言，或你的分支裡 AI 給你的回覆。 */
export type CircleReplyParent =
  | { kind: "post" }
  | { kind: "comment"; key: string }
  | { kind: "node"; id: string };

export interface CircleReplyRequest {
  replyId: string;
  postKey: string;
  /** 原樣存進 parent_ref：貼文鍵、`{postKey}#w{wave}.{n}` 或 `u:{uuid}`。 */
  parentRef: string;
  parent: CircleReplyParent;
  /** 去掉頭尾空白之後的內文，1–140 字。 */
  text: string;
}

// 頭尾空白之外不收的字元：NUL（Postgres 的 TEXT 存不了）、其他控制字元（換行與 tab 可以）、
// C1 控制字元（U+0085 在某些資料庫設定算空白，JS 的 trim 卻不去掉，頭尾有它會被 M2 的 CHECK
// 擋成 500）、落單的代理字元（JSON 送到 DB 會壞掉）。
const CONTROL_CHARS_RE =
  // deno-lint-ignore no-control-regex -- 就是要找出控制字元。
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * 回覆的內文：去掉頭尾空白（JS 的 trim，跟 M2 的 CHECK 同一套字元），1–140 字（照 DB 的
 * char_length 數字元，emoji 算一個）。格式不對回 null。
 */
export function circleReplyText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  const length = [...text].length;
  if (length < 1 || length > CIRCLE_USER_REPLY_MAX_CHARS) return null;
  if (CONTROL_CHARS_RE.test(text) || LONE_SURROGATE_RE.test(text)) return null;
  return text;
}

/** `{replyId, postKey, parentKey, body}`；格式不對回 null（400）。 */
export function parseCircleReplyRequest(
  body: Record<string, unknown>,
): CircleReplyRequest | null {
  const { replyId, postKey, parentKey } = body;
  if (typeof replyId !== "string" || !CIRCLE_REPLY_ID_RE.test(replyId)) {
    return null;
  }
  if (!isCirclePostKey(postKey) || typeof parentKey !== "string") return null;
  const text = circleReplyText(body.body);
  if (text === null) return null;
  let parent: CircleReplyParent;
  if (parentKey === postKey) {
    parent = { kind: "post" };
  } else if (
    parentKey.startsWith(`${postKey}#`) &&
    CIRCLE_COMMENT_SUFFIX_RE.test(parentKey.slice(postKey.length))
  ) {
    parent = { kind: "comment", key: parentKey };
  } else if (CIRCLE_NODE_REF_RE.test(parentKey)) {
    parent = { kind: "node", id: parentKey.slice(2) };
  } else {
    return null;
  }
  return { replyId, postKey, parentRef: parentKey, parent, text };
}

// ── 額度（D7、D8、11.4）──────────────────────────────────────────────────────

/**
 * 每日留言額度：依方案（伺服器讀的 subscriptions.tier，不信 App）；測試帳號給 DB 的硬上限
 * 100（同練習室其他功能的豁免，DB 仍鎖住每天最多存 100 則）。
 */
export function circleReplyDailyQuota(
  tier: TierName,
  isTestAccount: boolean,
): number {
  return isTestAccount
    ? CIRCLE_USER_REPLY_DAILY_HARD_CAP
    : CIRCLE_REPLY_TIER_DAILY_QUOTAS[tier];
}

/** 額度在台北午夜重置：下一個台北午夜的時刻（D8：用完時只顯示恢復時間）。 */
export function circleReplyQuotaResetsAt(now: Date): string {
  return new Date(`${addDaysToIsoDate(taipeiDay(now), 1)}T00:00:00+08:00`)
    .toISOString();
}

/** 今天（台北日）開始的時刻，毫秒。 */
export function circleTaipeiDayStartMs(now: Date): number {
  return Date.parse(`${taipeiDay(now)}T00:00:00+08:00`);
}

// ── 她的作息與關係（3.2、7.4、7.5）────────────────────────────────────────

/**
 * 夜貓型的生活習慣（7.5）：熬夜、深夜、半夜、晚班、夜班、夜貓，或補眠（「週末補眠」除外）。
 * 只看她自己的 `lifestyleTags`；「晚上散步」「晚上早睡」這類不算，「週末補眠」是平日忙、
 * 不是晚睡，也不算。「輪班」不算：輪的可能是早班，看不出晚睡。
 */
const HER_NIGHT_OWL_LIFESTYLE = /熬夜|深夜|半夜|晚班|夜班|夜貓|(?<!週末)補眠/;

type DayPart = ReturnType<typeof taipeiTimeContextFor>["dayPart"];

/**
 * 她現在是不是在上班（時段係數用）、她的安靜時段（延遲算到這一段結束）、是不是夜貓型。
 * 上班看她的作息表（`moments_schedule.ts` 的安靜時段，跟她什麼時候發文同一份）；夜貓型是
 * 深夜也是她的工作時段（例如調酒師），或生活習慣有熬夜、晚班。找不到她：不上班、沒有
 * 安靜時段、不是夜貓型。
 */
export function circleHerRhythm(
  profileId: string,
  dayPart: DayPart,
): { working: boolean; quietDayParts: readonly DayPart[]; nightOwl: boolean } {
  const girl = getPracticeGirlProfile(profileId);
  if (!girl) return { working: false, quietDayParts: [], nightOwl: false };
  const quiet = momentQuietDayPartsFor(girl.professionId);
  return {
    working: quiet.includes(dayPart),
    quietDayParts: quiet,
    nightOwl: quiet.includes("late_night") ||
      girl.lifestyleTags.some((tag) => HER_NIGHT_OWL_LIFESTYLE.test(tag)),
  };
}

/**
 * 她跟這位使用者的一條 practice_relationship_threads：只讀熟悉度、溫度、partner_mood 與挑
 * 最近一條用的 updated_at（記憶摘要、近況都不讀，12.3）。
 */
export interface CircleHerThreadRow {
  familiarity_score?: unknown;
  temperature_score?: unknown;
  partner_mood?: unknown;
  updated_at?: unknown;
}

/** 讀 practice_relationship_threads 的欄位（只有這四欄）。 */
export const CIRCLE_HER_THREAD_COLUMNS =
  "familiarity_score, temperature_score, partner_mood, updated_at";

export interface CircleHerStanding {
  relationship: CircleHerRelationship;
  /** partner_mood 是 guarded／annoyed：她的機率降到最低列（3.2）。 */
  guarded: boolean;
}

const GUARDED_MOODS: ReadonlySet<PartnerMood> = new Set(["guarded", "annoyed"]);

/**
 * 3.2 的表：沒聊過或還在建立熟悉＝陌生；可以聊個人＝personal；可以輕推曖昧＝flirt。
 * 階段照私訊用的同一條算法（熟悉度、溫度）；熟悉度讀不到當陌生，溫度讀不到當 0。
 */
export function circleHerStandingOf(
  row: CircleHerThreadRow | null,
): CircleHerStanding {
  if (!row) return { relationship: "stranger", guarded: false };
  const score = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const familiarity = score(row.familiarity_score);
  const heat = score(row.temperature_score) ?? 0;
  const stage = familiarity === null
    ? "building_familiarity"
    : relationshipStageFor(familiarity, heat).stage;
  return {
    relationship: stage === "flirt_allowed"
      ? "flirt"
      : stage === "personal_allowed"
      ? "personal"
      : "stranger",
    guarded: typeof row.partner_mood === "string" &&
      GUARDED_MOODS.has(row.partner_mood as PartnerMood),
  };
}

/**
 * 同一位她可能有好幾條（重開聊天）：照 3.2 挑最近更新的那一條（updated_at 讀不到的排最後，
 * 同時刻取先讀到的）。沒有列＝沒聊過，當陌生。
 */
export function circleHerStandingFromRows(
  rows: readonly CircleHerThreadRow[],
): CircleHerStanding {
  let latest: CircleHerThreadRow | null = null;
  let latestAt = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    const at = typeof row.updated_at === "string"
      ? Date.parse(row.updated_at)
      : Number.NaN;
    const rank = Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
    if (latest === null || rank > latestAt) {
      latest = row;
      latestAt = rank;
    }
  }
  return circleHerStandingOf(latest);
}

// ── 你的分支（M2 的 list_practice_circle_branch）──────────────────────────────

export type CircleBranchAuthorKind = "user" | CircleResponderKind;

/** list_practice_circle_branch 的一列（驗過形狀；AI 只會有 ready、到了顯示時刻的）。 */
export interface CircleBranchRow {
  id: string;
  postKey: string;
  parentRef: string;
  authorKind: CircleBranchAuthorKind;
  authorId: string | null;
  body: string | null;
  action: "reply" | "like" | "ignore" | null;
  depth: number | null;
  createdAt: string;
  visibleAt: string | null;
}

/** 帳號 id 的種類（看前綴）。 */
export function circleResponderKindOf(id: string): CircleResponderKind | null {
  if (/^practice_girl_[0-9]{3}$/.test(id)) return "her";
  if (/^pb_[0-9]{3}$/.test(id)) return "passerby";
  if (/^city_[a-z_]{1,32}$/.test(id)) return "city";
  return null;
}

/** 這位 AI 現在還能出現：名冊裡有、她有這個 profile（她的貼文本來就要抽到才看得到）。 */
function responderAuthor(
  kind: CircleResponderKind,
  id: string,
): CircleAuthorView | null {
  return circleAuthorView(kind, id);
}

// ── 誰來回（7.3）────────────────────────────────────────────────────────────

/** 被回覆的那一則：貼文、全域留言，或分支裡 AI 給你的回覆（帶它在分支裡的深度）。 */
export type CircleReplyTarget =
  | {
    kind: "post";
    postAuthor: { kind: CircleResponderKind; id: string };
    /** 這串看得到的全域留言（路人貼文的插話人選；她與城市帳號的貼文用不到）。 */
    comments: readonly CircleCommentView[];
  }
  | {
    kind: "comment";
    comment: CircleCommentView;
    comments: readonly CircleCommentView[];
  }
  | { kind: "node"; node: CircleBranchRow };

export interface CircleReplyResponder {
  kind: CircleResponderKind;
  id: string;
  /** 換成同串另一位插話（7.3 的 15%）。 */
  swapped: boolean;
  /** 這條分支 AI 已經回了幾次（深度遞減；建 AI 列時存成它的 depth）。 */
  aiRepliesInBranch: number;
}

/** 回留言時的「同一子串」：跟它同一則頂層留言底下的所有留言（含頂層那則）。 */
function subThreadOf(
  comment: CircleCommentView,
  comments: readonly CircleCommentView[],
): CircleCommentView[] {
  const byN = new Map(comments.map((c) => [c.n, c]));
  const rootOf = (c: CircleCommentView): number => {
    let current = c;
    const seen = new Set<number>();
    while (current.parentN !== null && !seen.has(current.n)) {
      seen.add(current.n);
      const parent = byN.get(current.parentN);
      if (!parent) break;
      current = parent;
    }
    return current.n;
  };
  const root = rootOf(comment);
  return comments.filter((c) => rootOf(c) === root);
}

/** 同串的留言者（依第一次出現的順序，去重）；不是她的貼文時不含她（她只在自己的串裡回）。 */
function participantsOf(
  comments: readonly CircleCommentView[],
  herPost: boolean,
): string[] {
  const ids: string[] = [];
  for (const c of comments) {
    if (c.author.kind === "her" && !herPost) continue;
    if (!ids.includes(c.author.id)) ids.push(c.author.id);
  }
  return ids;
}

/**
 * 誰來回（7.3）：她的貼文是她；路人的貼文是作者，15% 換成同串另一位留言者；城市帳號的貼文
 * 是它；某則留言是那則的作者，15% 換成同一子串的另一人；AI 給你的回覆是那位 AI。回 null 表示
 * 沒有人能回（例如那位 AI 已經不在名冊、她出現在不是她的貼文底下），當成沉默。
 */
export function circleReplyResponder(opts: {
  userId: string;
  replyId: string;
  postKey: string;
  target: CircleReplyTarget;
}): CircleReplyResponder | null {
  const herPost = opts.postKey.startsWith("g:");
  const allowed = (kind: CircleResponderKind, id: string): boolean =>
    (kind !== "her" || (herPost && opts.postKey.startsWith(`g:${id}:`))) &&
    responderAuthor(kind, id) !== null;
  const target = opts.target;
  if (target.kind === "node") {
    const node = target.node;
    if (node.authorKind === "user" || node.authorId === null) return null;
    if (!allowed(node.authorKind, node.authorId)) return null;
    return {
      kind: node.authorKind,
      id: node.authorId,
      swapped: false,
      aiRepliesInBranch: Math.min(255, Math.max(0, node.depth ?? 0) + 1),
    };
  }
  let targetKind: CircleReplyTargetKind;
  let targetAuthorId: string;
  let others: string[];
  if (target.kind === "post") {
    targetKind = target.postAuthor.kind === "her"
      ? "her_post"
      : target.postAuthor.kind === "city"
      ? "city_post"
      : "passerby_post";
    targetAuthorId = target.postAuthor.id;
    others = participantsOf(target.comments, herPost);
  } else {
    targetKind = "comment";
    targetAuthorId = target.comment.author.id;
    others = participantsOf(
      subThreadOf(target.comment, target.comments),
      herPost,
    );
  }
  const picked = circlePickResponder({
    userId: opts.userId,
    replyId: opts.replyId,
    targetKind,
    targetAuthorId,
    otherParticipants: others,
  });
  if (!picked) return null;
  const kind = circleResponderKindOf(picked.responderId);
  if (!kind || !allowed(kind, picked.responderId)) return null;
  return {
    kind,
    id: picked.responderId,
    swapped: picked.swapped,
    aiRepliesInBranch: 0,
  };
}

// ── 決策閘與延遲（7.4、7.5）──────────────────────────────────────────────────

/**
 * 留言裡有欲望詞（`DESIRE_NOT_INSULT_TERMS`：打炮、打砲、約炮、約砲、做愛…）。跟粗俗詞同一份字
 * 比對（`circleOffenseText`：正規化之後再拿掉格式字元與控制字元），所以「打 炮」、零寬字元拆開的
 * 「約\u200b炮」也算。只用來擋按讚：有沒有冒犯交給模型判。擋的範圍寧寬勿窄，免得足跡把原文寫成
 * 「你只按了讚」（#184 預審 P3-1）。
 */
export function hasDesireTerm(text: string): boolean {
  const compact = circleOffenseText(text);
  return DESIRE_NOT_INSULT_TERMS.some((term) => compact.includes(term));
}

export interface CircleReplyPlan {
  decision: CircleGateDecision;
  /** 粗俗詞命中而且回應者是她：使用者的那一列記 boundary（足跡用）。 */
  boundary: boolean;
  /** 歧視貶稱命中：使用者的那一列記 public_hostile（第一期只記不用）。 */
  publicHostile: boolean;
  /** 沒有回應者、或決定 ignore 時是 null（不建 AI 列）。 */
  ai: {
    action: "reply" | "like";
    authorKind: CircleResponderKind;
    authorId: string;
    visibleAt: string;
    depth: number;
  } | null;
  /** 監控與測試用。 */
  replyProbability: number;
  delayMinutes: number | null;
}

/**
 * 決策閘（7.4）＋延遲（7.5）。粗俗詞（`circle_crude.ts` 的 `circleCrudeInsult`，足跡重判也用它）
 * 直接 ignore，對她另記 boundary；歧視貶稱所有人都 ignore 並記 public_hostile。欲望詞（打炮、約炮、
 * 做愛…）不算粗俗詞，抽到「只按讚」時改成 ignore（`hasDesireTerm`）。都由 `(userId, replyId)`
 * 的種子決定，同一則重送結果不變。沒有回應者就是 ignore（粗俗與貶稱照樣記）。
 */
export function circleReplyPlan(opts: {
  userId: string;
  replyId: string;
  text: string;
  now: Date;
  responder: CircleReplyResponder | null;
  /** 回應者是她時才需要（讀 practice_relationship_threads）。 */
  herStanding: CircleHerStanding | null;
  /** 今天這一串 AI 已經回你幾次（看得到的；DB 另外連還在等的一起數）。 */
  aiRepliesTodayInThread: number;
}): CircleReplyPlan {
  // 欲望詞先抽掉再判，跟私訊的冒犯階梯一樣（offense_ladder.ts）：「我也想學做愛心便當」不再直接
  // 不回、記越界；真的性騷擾粗話照舊（#184，態度規格第 12 節，規格修訂五十）。零寬字元拆開的粗話
  // 也算，跟足跡同一個判斷（#184 主審第 1 輪 P2）。
  const crude = circleCrudeInsult(opts.text);
  const hostile = containsCircleSlur(opts.text);
  const time = taipeiTimeContextFor(opts.now);
  const responder = opts.responder;
  if (!responder) {
    return {
      decision: "ignore",
      boundary: false,
      publicHostile: hostile,
      ai: null,
      replyProbability: 0,
      delayMinutes: null,
    };
  }
  const her = responder.kind === "her"
    ? circleHerRhythm(responder.id, time.dayPart)
    : null;
  const nightOwl = responder.kind === "passerby"
    ? circlePasserby(responder.id)?.traits.includes("night_owl") ?? false
    : her?.nightOwl ?? false;
  const gate = circleReplyGate({
    userId: opts.userId,
    replyId: opts.replyId,
    responderKind: responder.kind,
    passerbyReplyRate: responder.kind === "passerby"
      ? circlePasserby(responder.id)?.replyRate
      : undefined,
    herRelationship: opts.herStanding?.relationship,
    herGuarded: opts.herStanding?.guarded,
    herWorking: her?.working,
    nightOwl,
    dayPart: time.dayPart,
    aiRepliesInBranch: responder.aiRepliesInBranch,
    aiRepliesTodayInThread: opts.aiRepliesTodayInThread,
    crude,
    hostile,
  });
  // 有欲望詞、抽到「只按讚」：按讚不叫模型，分不出是正常留言還是性邀約，改成不回，也不記越界
  // （#184，Bruce 2026-12-10 選定）。抽到回覆照舊交給模型判；粗俗詞已經在決策閘擋掉了。
  if (
    gate.decision === "ignore" ||
    (gate.decision === "like" && hasDesireTerm(opts.text))
  ) {
    return {
      decision: "ignore",
      boundary: gate.boundary,
      publicHostile: gate.publicHostile,
      ai: null,
      replyProbability: gate.replyProbability,
      delayMinutes: null,
    };
  }
  const delayMinutes = circleReplyDelayMinutes({
    userId: opts.userId,
    replyId: opts.replyId,
    responderKind: responder.kind,
    dayPart: time.dayPart,
    taipeiHour: time.hour,
    taipeiMinute: time.minute,
    nightOwl,
    herQuietDayParts: her?.quietDayParts,
  });
  return {
    decision: gate.decision,
    boundary: gate.boundary,
    publicHostile: gate.publicHostile,
    ai: {
      action: gate.decision,
      authorKind: responder.kind,
      authorId: responder.id,
      visibleAt: new Date(opts.now.getTime() + delayMinutes * 60_000)
        .toISOString(),
      depth: responder.aiRepliesInBranch,
    },
    replyProbability: gate.replyProbability,
    delayMinutes,
  };
}

/**
 * 今天（台北日）這一串 AI 已經回你幾次：分支裡看得到的 AI 回覆（不含按讚），照建立的時刻算
 * （同 DB 的數法；DB 另外連還在等、次數用完的一起數，滿了回 ai_capped）。
 */
export function circleAiRepliesToday(
  rows: readonly CircleBranchRow[],
  postKey: string,
  now: Date,
): number {
  const dayStart = circleTaipeiDayStartMs(now);
  return rows.filter((r) =>
    r.postKey === postKey && r.authorKind !== "user" &&
    r.action === "reply" && Date.parse(r.createdAt) >= dayStart
  ).length;
}

// ── 串詳情裡你的分支（8.5）──────────────────────────────────────────────────

/** 分支裡的一則：你的回覆（`mine`），或 AI 給你的回覆。只有你看得到。 */
export interface CircleBranchNodeView {
  /** `u:{uuid}`：按讚與回覆都用這個鍵。 */
  key: string;
  /** 回的是哪一則：貼文鍵、全域留言鍵或 `u:{uuid}`。 */
  parentKey: string;
  mine: boolean;
  /** AI 的作者卡；你的回覆是 null。 */
  author: CircleAuthorView | null;
  body: string;
  /** 你的回覆：送出的時刻；AI 的回覆：出現的時刻。 */
  postedAt: string;
  /** 你的回覆：有 AI 按讚就是 1；AI 的回覆：你按過讚就是 1。 */
  likes: number;
  /** AI 的回覆你按過讚沒有（按讚的旗標關著或讀不到時是 false）。你的回覆一律 false。 */
  likedByMe: boolean;
  /** 你的回覆被誰按讚（AI 的回應是按讚時）；沒有是 null。 */
  likedBy: CircleAuthorView | null;
}

function compareRows(a: CircleBranchRow, b: CircleBranchRow): number {
  const at = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (at !== 0) return at;
  // AI 的列跟它回的那則同一筆交易建立、時刻相同：你的回覆排前面。
  const kind = (a.authorKind === "user" ? 0 : 1) -
    (b.authorKind === "user" ? 0 : 1);
  if (kind !== 0) return kind;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 你參與的子串（8.3，PR-7e）：你的分支（`circleBranchViews` 的結果）接在哪幾則全域留言底下，換成
 * 那幾則所在的頂層留言編號。直接回貼文本身的不算任何子串（由 `myBranchCount` 表示）。分支最上面
 * 那一則一定是你的回覆、直接接在全域留言或貼文本身底下；更深的你的回覆（回 AI 給你的回覆）都在它
 * 底下、同一個子串，接不上的整串也不在 `branch` 裡，所以只看直接接在全域留言底下的你的回覆。
 */
export function circleBranchJoinedRoots(
  comments: readonly CircleCommentView[],
  branch: readonly CircleBranchNodeView[],
): Set<number> {
  const commentByKey = new Map(comments.map((c) => [c.key, c]));
  const byN = new Map(comments.map((c) => [c.n, c]));
  const roots = new Set<number>();
  for (const node of branch) {
    if (!node.mine) continue;
    let comment = commentByKey.get(node.parentKey);
    const climbed = new Set<number>();
    while (comment && comment.parentN !== null && !climbed.has(comment.n)) {
      climbed.add(comment.n);
      comment = byN.get(comment.parentN);
    }
    if (comment && comment.parentN === null) roots.add(comment.n);
  }
  return roots;
}

/**
 * 把分支的列組成串詳情要的節點（8.5）：從貼文本身與看得到的全域留言往下長，你的回覆底下
 * 只接 AI 的回應、AI 的回覆底下只接你的回覆。接不上的（回的那則留言已經不顯示、AI 不在
 * 名冊）連同底下整串略過，跟全域留言的規則一樣。AI 的按讚掛在你那一則的 `likedBy`。
 * 依時間排，你的回覆排在同一刻的 AI 回應前面。
 */
export function circleBranchViews(opts: {
  postKey: string;
  rows: readonly CircleBranchRow[];
  /** 這串看得到的全域留言的鍵。 */
  commentKeys: ReadonlySet<string>;
  /**
   * 被你靜音的帳號（8.3，PR-7d）：它給你的回覆與按讚不顯示，接在那則回覆底下的你的回覆跟著不顯示
   * （同作者不在名冊）。回報與靜音的旗標關著時不給。
   */
  mutedAuthors?: ReadonlySet<string>;
}): CircleBranchNodeView[] {
  const rows = opts.rows.filter((r) => r.postKey === opts.postKey)
    .sort(compareRows);
  const children = new Map<string, CircleBranchRow[]>();
  for (const row of rows) {
    const list = children.get(row.parentRef) ?? [];
    list.push(row);
    children.set(row.parentRef, list);
  }
  const out: Array<{ row: CircleBranchRow; view: CircleBranchNodeView }> = [];
  const visit = (parentKey: string, under: "root" | "mine" | "ai") => {
    for (const row of children.get(parentKey) ?? []) {
      const key = `u:${row.id}`;
      if (row.authorKind === "user") {
        // 你的回覆只接在貼文、全域留言或 AI 的回覆底下（不能回自己的回覆）。
        if (under === "mine" || row.body === null) continue;
        const view: CircleBranchNodeView = {
          key,
          parentKey,
          mine: true,
          author: null,
          body: row.body,
          postedAt: row.createdAt,
          likes: 0,
          likedByMe: false,
          likedBy: null,
        };
        out.push({ row, view });
        visit(key, "mine");
        continue;
      }
      if (under !== "mine" || row.authorId === null) continue;
      if (opts.mutedAuthors?.has(row.authorId)) continue;
      const author = responderAuthor(row.authorKind, row.authorId);
      if (!author) continue;
      if (row.action === "like") {
        const parent = out.find((o) => o.view.key === parentKey);
        if (parent && parent.view.likedBy === null) {
          parent.view.likedBy = author;
          parent.view.likes = 1;
        }
        continue;
      }
      if (row.action !== "reply" || row.body === null || row.body === "") {
        continue;
      }
      out.push({
        row,
        view: {
          key,
          parentKey,
          mine: false,
          author,
          body: row.body,
          postedAt: row.visibleAt ?? row.createdAt,
          likes: 0,
          likedByMe: false,
          likedBy: null,
        },
      });
      visit(key, "ai");
    }
  };
  visit(opts.postKey, "root");
  for (const key of opts.commentKeys) visit(key, "root");
  return out.sort((a, b) => compareRows(a.row, b.row)).map((o) => o.view);
}
