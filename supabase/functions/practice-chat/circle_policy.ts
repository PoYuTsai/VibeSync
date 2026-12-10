// 生活圈的回應者選擇、決策閘、深度遞減與延遲（規格 3.2、7.3–7.5；純函式）。
//
// 每個決策都由 `(userId, replyId)` 的子種子擲骰，同一則重試結果不變。閘說 reply，
// 模型仍可以回 like 或 ignore（7.4）；這裡只決定要不要叫模型。

import { intBetween, pickFrom, rollUnit } from "./circle_random.ts";
import { dayPartFor, type TaipeiDayPart } from "./time_context.ts";

export type CircleResponderKind = "her" | "passerby" | "city";

/** 她跟這位使用者目前的關係（讀最近一條 practice_relationship_threads；沒有就當陌生）。 */
export type CircleHerRelationship = "stranger" | "personal" | "flirt";

export type CircleGateDecision = "reply" | "like" | "ignore";

/** 3.2 的表：她回你的基礎機率與不回時改按讚的機率。 */
export const CIRCLE_HER_REPLY_TABLE: Readonly<
  Record<
    CircleHerRelationship | "guarded",
    { reply: number; likeIfNot: number }
  >
> = {
  stranger: { reply: 0.35, likeIfNot: 0.30 },
  personal: { reply: 0.60, likeIfNot: 0.45 },
  flirt: { reply: 0.75, likeIfNot: 0.55 },
  guarded: { reply: 0.10, likeIfNot: 0.10 },
};

/** 路人與城市帳號不回時改按讚的機率。 */
const LIKE_IF_NOT: Readonly<
  Record<Exclude<CircleResponderKind, "her">, number>
> = {
  passerby: 0.30,
  city: 0.20,
};

/** 城市帳號的基礎回覆機率（7.4）。 */
export const CIRCLE_CITY_REPLY_RATE = 0.2;

/** 同一串、同一使用者、同一天，AI 最多回幾次（7.4）。 */
export const CIRCLE_AI_REPLIES_PER_THREAD_PER_DAY = 6;

/** 這條分支 AI 已回幾次：0→1.0、1→0.8、2→0.6、3→0.45、4 以上→0.3。 */
export function circleDepthFactor(aiRepliesInBranch: number): number {
  const factors = [1.0, 0.8, 0.6, 0.45];
  return aiRepliesInBranch < factors.length
    ? factors[Math.max(0, aiRepliesInBranch)]
    : 0.3;
}

const LATE_PARTS: ReadonlySet<TaipeiDayPart> = new Set(["late_night", "dawn"]);

/**
 * 時段係數：她上班或輪班中降低；路人深夜時，夜貓型照常，其他人降低。
 */
export function circleTimeFactor(input: {
  responderKind: CircleResponderKind;
  dayPart: TaipeiDayPart;
  nightOwl?: boolean;
  herWorking?: boolean;
}): number {
  if (input.responderKind === "her") return input.herWorking ? 0.6 : 1;
  if (LATE_PARTS.has(input.dayPart)) return input.nightOwl ? 1 : 0.5;
  return 1;
}

export interface CircleGateInput {
  userId: string;
  replyId: string;
  responderKind: CircleResponderKind;
  /** 路人用名冊的 replyRate；她與城市帳號忽略這個值。 */
  passerbyReplyRate?: number;
  herRelationship?: CircleHerRelationship;
  /** partner_mood 是 guarded／annoyed 時，她的機率降到最低列。 */
  herGuarded?: boolean;
  herWorking?: boolean;
  nightOwl?: boolean;
  dayPart: TaipeiDayPart;
  /** 這條分支 AI 已經回了幾次。 */
  aiRepliesInBranch: number;
  /** 今天這一串 AI 已經回這位使用者幾次。 */
  aiRepliesTodayInThread: number;
  /** 使用者的回覆命中粗俗詞（circle_crude.ts 的 circleCrudeInsult：欲望詞先抽掉、零寬字元拆開的也算，足跡重判同一個）。 */
  crude: boolean;
  /** 使用者的回覆命中歧視貶稱（circle_validate.ts）。 */
  hostile: boolean;
}

export interface CircleGateResult {
  decision: CircleGateDecision;
  /** 粗俗詞命中而且回應者是她：記一筆 boundary 足跡。 */
  boundary: boolean;
  /** 歧視貶稱命中：這筆回覆記 public_hostile（第二期給 D25 用）。 */
  publicHostile: boolean;
  /** 實際用來擲骰的回覆機率，方便監控與測試。 */
  replyProbability: number;
}

export function circleReplyGate(input: CircleGateInput): CircleGateResult {
  if (input.hostile) {
    return {
      decision: "ignore",
      // 兩件事分開記（3.2、7.4）：同時有粗俗詞時，對她照樣記 boundary。
      boundary: input.crude && input.responderKind === "her",
      publicHostile: true,
      replyProbability: 0,
    };
  }
  if (input.crude) {
    return {
      decision: "ignore",
      boundary: input.responderKind === "her",
      publicHostile: false,
      replyProbability: 0,
    };
  }
  if (input.aiRepliesTodayInThread >= CIRCLE_AI_REPLIES_PER_THREAD_PER_DAY) {
    return {
      decision: "ignore",
      boundary: false,
      publicHostile: false,
      replyProbability: 0,
    };
  }
  let base: number;
  let likeIfNot: number;
  if (input.responderKind === "her") {
    const row = CIRCLE_HER_REPLY_TABLE[
      input.herGuarded ? "guarded" : input.herRelationship ?? "stranger"
    ];
    base = row.reply;
    likeIfNot = row.likeIfNot;
  } else if (input.responderKind === "passerby") {
    base = Math.min(0.8, Math.max(0.3, input.passerbyReplyRate ?? 0.5));
    likeIfNot = LIKE_IF_NOT.passerby;
  } else {
    base = CIRCLE_CITY_REPLY_RATE;
    likeIfNot = LIKE_IF_NOT.city;
  }
  const probability = base * circleDepthFactor(input.aiRepliesInBranch) *
    circleTimeFactor(input);
  const seed = `${input.userId}|${input.replyId}|gate`;
  if (rollUnit(seed) < probability) {
    return {
      decision: "reply",
      boundary: false,
      publicHostile: false,
      replyProbability: probability,
    };
  }
  const decision: CircleGateDecision = rollUnit(`${seed}|like`) < likeIfNot
    ? "like"
    : "ignore";
  return {
    decision,
    boundary: false,
    publicHostile: false,
    replyProbability: probability,
  };
}

// ── 誰來回（7.3）────────────────────────────────────────────────────────

export type CircleReplyTargetKind =
  | "her_post"
  | "passerby_post"
  | "city_post"
  | "comment"
  | "ai_reply"
  | "own_reply";

export interface CircleResponderInput {
  userId: string;
  replyId: string;
  targetKind: CircleReplyTargetKind;
  /** 被回覆的那則貼文或留言的作者。 */
  targetAuthorId: string;
  /** 同串（回貼文時）或同一子串（回留言時）的其他留言者，可能被換上來插話。 */
  otherParticipants: readonly string[];
}

/** 插話機率：回路人貼文或留言時，15% 換成同串另一位。 */
export const CIRCLE_RESPONDER_SWAP_RATE = 0.15;

/** 回應者 id；回覆自己的回覆不允許（App 端不出現按鈕），回 null。 */
export function circlePickResponder(
  input: CircleResponderInput,
): { responderId: string; swapped: boolean } | null {
  if (input.targetKind === "own_reply") return null;
  const swappable = input.targetKind === "passerby_post" ||
    input.targetKind === "comment";
  const others = input.otherParticipants.filter((id) =>
    id !== input.targetAuthorId
  );
  if (swappable && others.length > 0) {
    const seed = `${input.userId}|${input.replyId}|responder`;
    if (rollUnit(seed) < CIRCLE_RESPONDER_SWAP_RATE) {
      return { responderId: pickFrom(others, `${seed}|who`), swapped: true };
    }
  }
  return { responderId: input.targetAuthorId, swapped: false };
}

// ── 延遲（7.5）──────────────────────────────────────────────────────────

/** 最長 14 小時。 */
export const CIRCLE_REPLY_DELAY_MAX_MINUTES = 14 * 60;

export interface CircleDelayInput {
  userId: string;
  replyId: string;
  responderKind: CircleResponderKind;
  dayPart: TaipeiDayPart;
  /** 台北時間的時與分，算「延到下班後」「延到隔天早上」用；分鐘沒給當 0。 */
  taipeiHour: number;
  taipeiMinute?: number;
  nightOwl?: boolean;
  /**
   * 她的安靜時段（`moments_schedule.ts` 的作息表，跟她什麼時候發文同一份；路人與城市帳號
   * 不看）。現在的時段在裡面，就是上班或輪班中。
   */
  herQuietDayParts?: readonly TaipeiDayPart[];
}

const DAY_MINUTES = 24 * 60;

/** 從 時:分 到下一個 targetHour 整點還有幾分鐘；剛好整點時算到隔天。 */
function minutesUntilHour(
  fromHour: number,
  fromMinute: number,
  targetHour: number,
): number {
  const diff = (targetHour * 60 - (fromHour * 60 + fromMinute) + DAY_MINUTES) %
    DAY_MINUTES;
  return diff === 0 ? DAY_MINUTES : diff;
}

/**
 * 她這一段上班在幾點結束：從現在往後一個整點一個整點看，第一個不在她安靜時段裡、或已經是
 * 深夜的整點。深夜一律照深夜那一欄（7.5），所以一路上班到深夜的，下班算深夜開始的 23 點。
 * 只在白天呼叫；往後最多 23 個整點一定碰到深夜，迴圈一定會停。
 */
function herWorkEndHour(
  taipeiHour: number,
  quiet: ReadonlySet<TaipeiDayPart>,
): number {
  let hour = taipeiHour;
  let part: TaipeiDayPart;
  do {
    hour = (hour + 1) % 24;
    part = dayPartFor(hour);
  } while (quiet.has(part) && !LATE_PARTS.has(part));
  return hour;
}

/** 回覆要等幾分鐘才出現。由種子決定，最長 14 小時。 */
export function circleReplyDelayMinutes(input: CircleDelayInput): number {
  const seed = `${input.userId}|${input.replyId}|delay`;
  const late = LATE_PARTS.has(input.dayPart);
  const untilHour = (target: number) =>
    minutesUntilHour(input.taipeiHour, input.taipeiMinute ?? 0, target);
  let minutes: number;
  if (input.responderKind === "her") {
    const quiet = new Set(input.herQuietDayParts ?? []);
    if (late) {
      minutes = input.nightOwl
        ? intBetween(seed, 5, 30)
        : untilHour(8) + intBetween(seed, 0, 120);
    } else if (quiet.has(input.dayPart)) {
      // 上班或輪班中：延到這一段安靜時段結束（作息表下一個不安靜的時段開始）。
      const endHour = herWorkEndHour(input.taipeiHour, quiet);
      const untilEnd = untilHour(endHour);
      if (LATE_PARTS.has(dayPartFor(endHour))) {
        // 下班已經是深夜：照深夜那一欄，從下班那一刻算。夜貓型下班後 5–30 分鐘；作息規律的
        // 延到隔天早上 8–10 點（從傍晚算會超過 14 小時，照下面的上限）。
        minutes = input.nightOwl
          ? untilEnd + intBetween(seed, 5, 30)
          : untilEnd + minutesUntilHour(endHour, 0, 8) +
            intBetween(seed, 0, 120);
      } else {
        minutes = Math.max(
          intBetween(seed, 10, 90),
          untilEnd + intBetween(seed, 0, 120),
        );
      }
    } else {
      minutes = intBetween(seed, 10, 90);
    }
  } else if (input.responderKind === "passerby") {
    minutes = late
      ? (input.nightOwl ? intBetween(seed, 1, 20) : intBetween(seed, 30, 180))
      : intBetween(seed, 1, 30);
  } else {
    minutes = late
      ? untilHour(9) + intBetween(seed, 0, 180)
      : intBetween(seed, 30, 240);
  }
  return Math.min(CIRCLE_REPLY_DELAY_MAX_MINUTES, Math.max(1, minutes));
}
