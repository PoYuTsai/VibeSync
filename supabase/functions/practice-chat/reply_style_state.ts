// reply-style-v1：跨回合的 style 狀態（存在 practice_relationship_threads.recent_facts）。
//
// 只存結構化代碼：她自己前幾輪 plan 的 primaryAct、以及「她已明確拒絕過邀約」（和是哪一場）。
// 不存文字、不存分數。舊 thread 沒有這個 key＝初始狀態；壞資料一律當初始狀態。

import {
  heatTurnKeys,
  parseProbeState,
  type ProbeState,
} from "./heat_response.ts";
import {
  herInviteAnswer,
  inviteStoppedAfterGuardedReply,
  readableReply,
  sheOpensUpForSure,
} from "./invite_reading.ts";
import type { RelationshipStage } from "./temperature.ts";
import {
  REPLY_ACTS,
  type ReplyAct,
  type TurnResponsePlan,
} from "./turn_response_plan.ts";
import type { PracticeTurn } from "./validate.ts";

export const REPLY_STYLE_STATE_KEY = "replyStyle";
const RECENT_ACTS_MAX = 3;

/**
 * heat-response-v1：寫這一份存檔的那一輪「開始以前」的階段與在不在意，和是他哪一則寫的。
 * 同一則重送時，存檔已經是這一則判完之後的樣子；認得出來就從這裡算，回暖不會因為重送多走
 * 一階，也不會因為重送就當作她不在意了。
 */
export interface HeatBefore {
  /** `heatTurnKeys(turns).now`（指紋，不是文字）。 */
  readonly at: string;
  /** `heatSessionKey(sessionId)`。 */
  readonly session: string;
  readonly stage?: RelationshipStage;
  readonly repairing?: true;
}

/**
 * heat-response-v1：這一場聊到一半，這一列才換成現在這位角色（handler 的
 * `threadProfileMismatch`）。記下是他哪一則開始的：那一則以前她的回覆、和場次帳本裡的心情都是
 * 別位角色的，這一場接下來都不拿來算。
 */
export interface HeatFrom {
  /** `heatTurnKeys(turns).now`（指紋，不是文字）。 */
  readonly at: string;
  /** `heatSessionKey(sessionId)`。 */
  readonly session: string;
}

export interface ReplyStyleState {
  readonly version: 1;
  readonly priorDecline: boolean;
  /**
   * heat-response-v1：上面那一格是哪一場記下的（場次 id 的指紋，`heatSessionKey`）。
   * 沒拒絕過，或開關打開以前記的，就不存在。
   */
  readonly declinedIn?: string;
  readonly recentActs: readonly ReplyAct[];
  /** heat-response-v1（新手）：上一輪寫進她指令的關係階段；沒有就不存在。 */
  readonly stage?: RelationshipStage;
  /**
   * heat-response-v1（PRACTICE_HEAT_RESPONSE）：最近的升溫與上一輪有沒有多說。
   * `parseReplyStyleState` 不讀這一格（開關關著時讀寫都跟以前逐字相同）；開關開著時由
   * `storedProbeState` 另外讀、`nextReplyStyleState` 的第三個參數寫。
   */
  readonly probe?: ProbeState;
  /** heat-response-v1：她還在意剛剛那件事（`nextRepairing`）；沒有就不存在。 */
  readonly repairing?: true;
  /** heat-response-v1：見 `HeatBefore`；沒有就不存在。 */
  readonly heatBefore?: HeatBefore;
  /** heat-response-v1：見 `HeatFrom`；沒有就不存在。 */
  readonly from?: HeatFrom;
}

const STAGES: readonly RelationshipStage[] = [
  "building_familiarity",
  "personal_allowed",
  "flirt_allowed",
];
/** `heatTurnKeys`／`heatSessionKey` 產生的指紋長這樣；不是這個樣子的當作沒有。 */
const KEY_RE = /^[0-9a-z]{1,8}$/u;
const isKey = (value: unknown): value is string =>
  typeof value === "string" && KEY_RE.test(value);

export const INITIAL_REPLY_STYLE_STATE: ReplyStyleState = {
  version: 1,
  priorDecline: false,
  recentActs: [],
};

/**
 * 從 thread 的 recent_facts（任意 JSON）讀出狀態。缺 key＝null（舊 thread）；
 * 任何欄位缺、型別錯、act 不在 allowlist＝整份 null（Codex：壞資料不得靜默轉成
 * 有效狀態）。多於 3 筆的 recentActs 只留最後 3 筆（寫入端本來就截 3）。
 */
export function parseReplyStyleState(
  recentFacts: unknown,
): ReplyStyleState | null {
  if (typeof recentFacts !== "object" || recentFacts === null) return null;
  const raw = (recentFacts as Record<string, unknown>)[REPLY_STYLE_STATE_KEY];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (r.version !== 1) return null;
  if (typeof r.priorDecline !== "boolean") return null;
  if (!Array.isArray(r.recentActs)) return null;
  if (
    !r.recentActs.every((a): a is ReplyAct =>
      typeof a === "string" && (REPLY_ACTS as readonly string[]).includes(a)
    )
  ) return null;
  return {
    version: 1,
    priorDecline: r.priorDecline,
    recentActs: r.recentActs.slice(-RECENT_ACTS_MAX),
  };
}

/**
 * heat-response-v1：讀 `recent_facts.replyStyle.probe`。只在開關開著時由 handler 呼叫；
 * 沒有這一格、整份 replyStyle 讀不懂、或這一格是壞值，都當作沒有（不丟例外）。
 */
export function storedProbeState(recentFacts: unknown): ProbeState | null {
  if (parseReplyStyleState(recentFacts) === null) return null;
  const raw = (recentFacts as Record<string, unknown>)[REPLY_STYLE_STATE_KEY];
  return parseProbeState((raw as Record<string, unknown>).probe);
}

function parseHeatBefore(raw: unknown): HeatBefore | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (!isKey(r.at) || !isKey(r.session)) return null;
  return {
    at: r.at,
    session: r.session,
    ...((STAGES as readonly unknown[]).includes(r.stage)
      ? { stage: r.stage as RelationshipStage }
      : {}),
    ...(r.repairing === true ? { repairing: true as const } : {}),
  };
}

function parseHeatFrom(raw: unknown): HeatFrom | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  return isKey(r.at) && isKey(r.session)
    ? { at: r.at, session: r.session }
    : null;
}

/**
 * heat-response-v1：讀 `recent_facts.replyStyle`，連同邀約與回暖那幾格（`declinedIn`、
 * `stage`、`repairing`、`heatBefore`）。只在開關開著時由 handler 呼叫；`parseReplyStyleState`
 * 不讀這幾格，開關關著時讀寫都跟以前逐字相同。
 * 整份 replyStyle 讀不懂＝null；選填的幾格各自看，壞的那一格當作沒有（不丟例外）。
 * `probe` 不在這裡（`storedProbeState` 另外讀）。
 */
export function storedHeatStyleState(
  recentFacts: unknown,
): ReplyStyleState | null {
  const base = parseReplyStyleState(recentFacts);
  if (base === null) return null;
  const r = (recentFacts as Record<string, unknown>)[
    REPLY_STYLE_STATE_KEY
  ] as Record<string, unknown>;
  const before = parseHeatBefore(r.heatBefore);
  const from = parseHeatFrom(r.from);
  return {
    version: 1,
    priorDecline: base.priorDecline,
    ...(base.priorDecline && isKey(r.declinedIn)
      ? { declinedIn: r.declinedIn }
      : {}),
    recentActs: base.recentActs,
    ...((STAGES as readonly unknown[]).includes(r.stage)
      ? { stage: r.stage as RelationshipStage }
      : {}),
    ...(r.repairing === true ? { repairing: true as const } : {}),
    ...(before ? { heatBefore: before } : {}),
    ...(from ? { from } : {}),
  };
}

/**
 * heat-response-v1：看她真的送出去的那一則，她算不算明確拒絕過。
 * - 程式這輪請她直接講界線，她卻說「這週剛好要值班，下週呢」「先聊聊再說」：是改期、是先保留，
 *   不記；說「不要」「不行」才記。
 * - 她明說「還不想見面」：不管這輪原本請她怎麼回都記。
 * - 記下之後，這一場都記得；她願意見面了（`sheOpensUp`），或換新的一場
 *   （`styleStateForSession`），才解除。
 * 「以後也不要再約我」另外記在整段關係上（`inviteStoppedAfterReply`），換場、換模式都還在。
 */
function declinedAfterReply(
  before: boolean,
  plannedNo: boolean,
  reply: string,
  turns: readonly PracticeTurn[],
): boolean {
  if (sheOpensUpForSure(turns, reply)) return false;
  const answer = herInviteAnswer(reply);
  return before || answer === "declined" || answer === "never" ||
    (plannedNo && answer === "flat_no");
}

/**
 * heat-response-v1：換新的一場，上一場的「明確拒絕過」重新算。其他的（她還在意、升溫紀錄）
 * 照樣接著上一場。
 * 看的是哪一場記下的，不是這場聊到第幾句：第一句的存檔沒寫成，第二句讀到上一場的，也不會認錯。
 * 開關打開以前記的沒有場次：她在這一場回過了，就當作這一場的。
 * `session.id` 是場次 id 的指紋（`heatSessionKey`），跟存進去的同一種。
 */
export function styleStateForSession(
  state: ReplyStyleState | null,
  session: { readonly id: string; readonly herReplies: number },
): ReplyStyleState | null {
  if (!state?.priorDecline) return state;
  const { declinedIn, ...rest } = state;
  const thisSession = declinedIn === undefined
    ? session.herReplies > 0
    : declinedIn === session.id;
  return thisSession ? state : { ...rest, priorDecline: false };
}

/**
 * heat-response-v1：這一場她已經送出去的回覆（App 帶上來的對話），照順序重看一次。
 * 存檔是「先讀後寫」的：那一輪的存檔沒寫成、或被較舊的請求晚一步蓋掉時，存檔會忘記她說過
 * 不要。對話裡還看得到那一則，就照樣算她說過（跟存檔取聯集，只會多記、不會少記）。
 * 用的是存檔那一輪同一支判斷，所以沒出錯時兩邊一樣；只差「程式請她講界線、她只說不要」那一種
 * 要靠存檔（這裡不知道當時的計畫）。
 * `herReplies`＝這一場她回過幾次：只看最後這幾組，上一場留在畫面上的不算。
 */
export function inviteMemoryInSession(
  turns: readonly PracticeTurn[],
  herReplies: number,
  /**
   * 這一場聊到一半才換成現在這位角色時（`HeatFrom.at`）：他那一則以前她的回覆是別位角色說的，
   * 不看。對話裡找不到那一則（被截短）就一組都不看。省略＝整場都是她。
   */
  fromAt?: string,
): { readonly declined: boolean; readonly stopped: boolean } {
  let first = 0;
  if (fromAt !== undefined) {
    first = turns.length;
    for (let i = turns.length - 1; i >= 0; i--) {
      if (
        turns[i].role === "user" &&
        heatTurnKeys(turns.slice(0, i + 1)).now === fromAt
      ) {
        first = i;
        break;
      }
    }
  }
  const rounds: { readonly upTo: number; readonly reply: string }[] = [];
  for (let i = first; i < turns.length; i++) {
    if (turns[i].role !== "user") continue;
    const said: string[] = [];
    for (let j = i + 1; j < turns.length && turns[j].role === "ai"; j++) {
      said.push(turns[j].text);
    }
    if (said.length > 0) {
      rounds.push({ upTo: i + 1, reply: readableReply(said.join("\n")) });
    }
  }
  let declined = false;
  let stopped = false;
  const count = Number.isInteger(herReplies) ? herReplies : 0;
  for (const round of count > 0 ? rounds.slice(-count) : []) {
    const before = turns.slice(0, round.upTo);
    declined = declinedAfterReply(declined, false, round.reply, before);
    stopped = inviteStoppedAfterGuardedReply(stopped, before, round.reply);
  }
  return { declined, stopped };
}

/**
 * heat-response-v1：這一輪開始以前，她這一側的狀態（她讀到的指令、和這一輪存檔的起點都用
 * 這一份）。四件事都往保守那一邊靠：
 * - 上一場的「明確拒絕過」不帶過來（`styleStateForSession`）；這一場對話裡看得到她說過不要，
 *   存檔沒有也算（`inviteMemoryInSession`）。
 * - 她的心情還是防備或被惹到（`wary`，心情另外存在場次帳本裡）：就算「還在意」那一格沒寫成，
 *   也當作還在意。
 * - 同一則重送：階段退回這一則開始以前的那一階；開始以前還在意，就照樣還在意。
 * - 「以後也不要約」：存檔有、或這一場對話裡她說過，都算。
 * `before`＝這一輪存檔時要一起寫下的 `heatBefore`。
 *
 * 換了角色（`otherCharacter`）：存檔、對話、帳本的心情都是別位角色的，一律當作沒有；這一輪
 * 寫給新角色的只會是這一輪自己產生的。之後同一場繼續聊，那一則以前的對話與帳本的心情也不算
 * （`from`）。`ledgerMoodTrusted`＝這一輪可不可以拿帳本裡的心情來補。
 */
export function heatStyleBeforeTurn(opts: {
  /** `storedHeatStyleState(recentFacts)`。 */
  stored: ReplyStyleState | null;
  /** `storedInviteStopped(recentFacts)`。 */
  inviteStopped: boolean;
  turns: readonly PracticeTurn[];
  /** `heatSessionKey(sessionId)`。 */
  session: string;
  /** 這一場她已經回過幾次（場次帳本的輪數）。 */
  herReplies: number;
  /** `heatTurnKeys(turns).now`。 */
  at: string | null;
  wary: boolean;
  /**
   * handler 的 `threadProfileMismatch`：這一列是別位角色的（已經當作沒有列）。只有這一個
   * 判斷來源；傳 true 時上面幾項都不看。
   */
  otherCharacter?: boolean;
}): {
  readonly state: ReplyStyleState;
  readonly inviteStopped: boolean;
  readonly before: HeatBefore | null;
  readonly from: HeatFrom | null;
  readonly ledgerMoodTrusted: boolean;
} {
  if (opts.otherCharacter) {
    const mark = opts.at === null
      ? null
      : { at: opts.at, session: opts.session };
    return {
      state: INITIAL_REPLY_STYLE_STATE,
      inviteStopped: false,
      before: mark,
      from: mark,
      ledgerMoodTrusted: false,
    };
  }
  // 這一場聊到一半才換成她的：照樣記著，那一則以前的不算。換了新的一場就不用記了。
  const from = opts.stored?.from?.session === opts.session
    ? opts.stored.from
    : null;
  const wary = from === null && opts.wary;
  const stored = styleStateForSession(opts.stored, {
    id: opts.session,
    herReplies: opts.herReplies,
  }) ?? INITIAL_REPLY_STYLE_STATE;
  const earlier = stored.heatBefore;
  const resend = earlier !== undefined && opts.at !== null &&
    earlier.at === opts.at && earlier.session === opts.session;
  // 重送時帳本已經多算了這一則她的回覆，而對話裡還沒有：少看一組，才不會看到上一場去。
  const chat = inviteMemoryInSession(
    opts.turns,
    opts.herReplies - (resend ? 1 : 0),
    from?.at,
  );
  const stage = resend ? earlier.stage : stored.stage;
  const repairing = stored.repairing === true || wary ||
    (resend && earlier.repairing === true);
  const priorDecline = stored.priorDecline || chat.declined;
  return {
    state: {
      version: 1,
      priorDecline,
      ...(priorDecline && stored.declinedIn !== undefined
        ? { declinedIn: stored.declinedIn }
        : {}),
      recentActs: stored.recentActs,
      ...(stage ? { stage } : {}),
      ...(repairing ? { repairing: true as const } : {}),
    },
    inviteStopped: opts.inviteStopped || chat.stopped,
    before: opts.at === null ? null : {
      at: opts.at,
      session: opts.session,
      ...(stage ? { stage } : {}),
      ...(repairing ? { repairing: true as const } : {}),
    },
    from,
    ledgerMoodTrusted: from === null,
  };
}

/**
 * 這回合的 plan 決定下一個狀態。「明確拒絕過」只認結構化來源：stance 已是 decline，
 * 或邀約輪她用 direct_boundary 回（soft_deflect 是帶開，不算明確拒絕）。
 * heat-response-v1 開著時（有傳 `heat.reply`）再對照她真的說了什麼（`declinedAfterReply`）。
 */
export function nextReplyStyleState(
  prev: ReplyStyleState | null,
  /**
   * 這一輪的計畫。heat-response-v1 開著、而這一輪沒有計畫（說話習慣那一層沒開、或角色沒有
   * 對照表）時傳 null：`recentActs` 原樣，只推進邀約與回暖那幾格。開關關著時一律有計畫。
   */
  plan: TurnResponsePlan | null,
  /**
   * heat-response-v1：旗標關時整份不傳，寫回去的 JSON 逐字不變（`prev` 裡就算帶著 `probe`
   * 等幾格也不會被寫回去）。
   */
  heat: {
    /** 這一輪判完之後的升溫紀錄。 */
    readonly probe?: ProbeState;
    /** 這一輪寫進她指令的關係階段（新手）；Game 傳存檔裡原本那一階，不讓它不見。 */
    readonly stage?: RelationshipStage;
    /** 這一輪判完之後她還在不在意（`nextRepairing`）。 */
    readonly repairing?: boolean;
    /** 她這一輪真的送出去的整則回覆。有傳，才改看她真的說了什麼。 */
    readonly reply?: string;
    /** 這一輪以前的對話（最後一則是他說的）。 */
    readonly turns?: readonly PracticeTurn[];
    /** 這一場的場次指紋（`heatSessionKey`）：拒絕要記在哪一場。 */
    readonly session?: string;
    /** `heatStyleBeforeTurn` 回傳的 `before`。 */
    readonly before?: HeatBefore | null;
    /** `heatStyleBeforeTurn` 回傳的 `from`。 */
    readonly from?: HeatFrom | null;
  } = {},
): ReplyStyleState {
  const base = prev ?? INITIAL_REPLY_STYLE_STATE;
  const declinedNow = plan !== null && (plan.policyStance === "decline" ||
    (plan.situation === "early_invite" &&
      plan.primaryAct === "direct_boundary"));
  const priorDecline = heat.reply === undefined
    ? base.priorDecline || declinedNow
    : declinedAfterReply(
      base.priorDecline,
      declinedNow,
      heat.reply,
      heat.turns ?? [],
    );
  return {
    version: 1,
    priorDecline,
    ...(priorDecline && heat.session ? { declinedIn: heat.session } : {}),
    recentActs: plan === null
      ? base.recentActs
      : [...base.recentActs, plan.primaryAct].slice(-RECENT_ACTS_MAX),
    ...(heat.stage ? { stage: heat.stage } : {}),
    ...(heat.probe ? { probe: heat.probe } : {}),
    ...(heat.repairing ? { repairing: true as const } : {}),
    ...(heat.before ? { heatBefore: heat.before } : {}),
    ...(heat.from ? { from: heat.from } : {}),
  };
}
