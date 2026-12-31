import type { InviteStage } from "./invite_maturity.ts";
import { scrubRawImageFilenames } from "./prompt_sanitizer.ts";
import type { PracticeLearningMode } from "./quota_decision.ts";
import type { PartnerMood, PartnerState } from "./temperature.ts";
import {
  parseReplyStyleState,
  REPLY_STYLE_STATE_KEY,
  type ReplyStyleState,
} from "./reply_style_state.ts";
import {
  type AgencyMode,
  CONVERSATION_AGENCY_STATE_KEY,
  type ConversationAgencyState,
  parseConversationAgencyState,
} from "./conversation_agency.ts";

const PARTNER_MOODS: readonly PartnerMood[] = [
  "neutral",
  "curious",
  "amused",
  "comfortable",
  "guarded",
  "annoyed",
];

const INVITE_STAGES: readonly InviteStage[] = [
  "not_ready",
  "soft_invite_ready",
  "direct_invite_ready",
  "partner_window",
  "high_intimacy",
];

/**
 * heat-response-v1：她說過以後也不要約她（`recent_facts.inviteStopped`）。整段關係都算，
 * 不分哪一場、不分模式；換了角色就不是同一列。
 */
export const INVITE_STOPPED_KEY = "inviteStopped";

/**
 * heat-response-v1：讀那一格。只在開關開著時由 handler 呼叫（`parseRelationshipThreadRow`
 * 不讀它，開關關著時讀到的東西跟以前一樣）。只認 `true`，其餘都當作沒有。
 */
export function storedInviteStopped(recentFacts: unknown): boolean {
  return isRecord(recentFacts) && recentFacts[INVITE_STOPPED_KEY] === true;
}

/**
 * heat-response-v1：他在這段對話說過不要這樣考他（`recent_facts.probeStopped`）。只會從沒有
 * 變成有；換了角色就不是同一列。
 */
export const PROBE_STOPPED_KEY = "probeStopped";

/**
 * heat-response-v1：讀那一格。跟 `storedInviteStopped` 一樣只在開關開著時由 handler 呼叫，
 * 只認 `true`，其餘都當作沒有。
 */
export function storedProbeStopped(recentFacts: unknown): boolean {
  return isRecord(recentFacts) && recentFacts[PROBE_STOPPED_KEY] === true;
}

/**
 * heat-scoring-v1「小失誤補得快」：換場時接著上一場的待補（`recent_facts.heatRefill`）。
 * 一場裡面的待補記在那一場的帳本列上、跟分數同一筆寫入；這一格只給**新的一場**第一句當
 * 起點，跟分數從這一列接過來是同一件事。
 *
 * 跟分數同一次存檔寫進來，並記下當時一起寫的溫度、熟悉度、輪數：之後只要有別的存檔改了
 * 分數卻沒有更新這一格（開關關著的那幾輪、存檔的未知欄位被原樣帶回），對不上就當作沒有。
 */
export const HEAT_REFILL_KEY = "heatRefill";

export interface StoredHeatRefill {
  /** 還沒補回來的分數，1 到 8。 */
  readonly n: number;
  /** 一起寫進這一列的溫度、熟悉度、輪數。 */
  readonly t: number;
  readonly f: number;
  readonly a: number;
}

/**
 * 讀那一格：新的一場可以接著用幾分。只在計分開關開著時由 handler 呼叫。模式不同、跟這一列
 * 現在的分數或輪數對不上、數字不合法，都是 0。換了角色時 handler 傳進來的是 null，也是 0。
 */
export function storedHeatRefillSeed(
  thread: PracticeRelationshipThreadState | null,
  practiceMode: PracticeLearningMode,
): number {
  const stored = thread?.recentFacts?.[HEAT_REFILL_KEY];
  if (!thread || !isRecord(stored) || thread.practiceMode !== practiceMode) {
    return 0;
  }
  const { n, t, f, a } = stored;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 8 &&
      t === thread.temperatureScore && f === thread.familiarityScore &&
      typeof a === "number" && a === thread.recentFacts?.aiTurnCount
    ? n
    : 0;
}

const PRACTICE_MODES: readonly PracticeLearningMode[] = [
  "standard",
  "beginner",
  "game",
];

export interface PracticeRelationshipThreadState {
  memorySummary?: string | null;
  /**
   * Phase 4.5b：`relationship_score` 也要讀回來。RPC 的 `ON CONFLICT DO UPDATE`
   * 對這一欄是 `= EXCLUDED`（不是 COALESCE），所以 standard 那條新的寫入路徑
   * 不把既有值原樣帶回就等於把 beginner 累積的分數清成 NULL。
   */
  relationshipScore?: number | null;
  partnerState?: PartnerState | null;
  temperatureScore?: number | null;
  familiarityScore?: number | null;
  profileId?: string | null;
  practiceMode?: PracticeLearningMode | null;
  inviteStage?: InviteStage | null;
  /** reply-style-v1 跨回合狀態（recent_facts.replyStyle）；沒有＝null。 */
  styleState?: ReplyStyleState | null;
  /** conversation-agency-v1 跨回合狀態（recent_facts.conversationAgency）。 */
  agencyState?: ConversationAgencyState | null;
  /**
   * 讀回來的整份 `recent_facts`（Codex round-2 P1-4）。RPC 是整包覆寫，
   * 舊版從零重建這個物件，任何本檔不認識的 key（別的功能寫的、未來版本寫的、
   * 另一個 client 寫的）都會在下一次 upsert 靜默消失。這裡原樣留著，
   * `buildRelationshipThreadRpcParams` 以它為底再覆寫自己負責的欄位。
   */
  recentFacts?: Record<string, unknown> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = scrubRawImageFilenames(value).trim().replace(/\s+/g, " ");
  return trimmed ? trimmed.slice(0, max) : null;
}

function score(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function mode(value: unknown): PracticeLearningMode | null {
  return typeof value === "string" &&
      PRACTICE_MODES.includes(value as PracticeLearningMode)
    ? value as PracticeLearningMode
    : null;
}

function mood(value: unknown): PartnerMood | null {
  return typeof value === "string" &&
      PARTNER_MOODS.includes(value as PartnerMood)
    ? value as PartnerMood
    : null;
}

function inviteStage(value: unknown): InviteStage | null {
  return typeof value === "string" &&
      INVITE_STAGES.includes(value as InviteStage)
    ? value as InviteStage
    : null;
}

export function parseRelationshipThreadRow(
  row: unknown,
): PracticeRelationshipThreadState | null {
  if (!isRecord(row)) return null;
  const partnerMood = mood(row.partner_mood);
  const innerThought = str(row.partner_inner_thought, 80) ?? "";
  return {
    memorySummary: str(row.memory_summary, 1000),
    partnerState: partnerMood ? { mood: partnerMood, innerThought } : null,
    relationshipScore: score(row.relationship_score),
    temperatureScore: score(row.temperature_score),
    familiarityScore: score(row.familiarity_score),
    profileId: str(row.profile_id, 80),
    practiceMode: mode(row.practice_mode),
    inviteStage: inviteStage(row.invite_stage),
    styleState: parseReplyStyleState(row.recent_facts),
    agencyState: parseConversationAgencyState(row.recent_facts),
    recentFacts: isRecord(row.recent_facts) ? row.recent_facts : null,
  };
}

export function threadIdForPracticeRequest(opts: {
  sessionId: string;
  visiblePracticeThreadId?: string | null;
}): string {
  return opts.visiblePracticeThreadId?.trim() || opts.sessionId;
}

export function buildRelationshipThreadRpcParams(opts: {
  userId: string;
  visibleThreadId: string;
  profileId?: string | null;
  practiceMode: PracticeLearningMode;
  /**
   * Phase 4.5b：standard 那條路徑沒有邀約成熟度可算，只能把既有 row 的值
   * 原樣帶回（沒有既有 row 時是 `null`＝建立一列分數留空的 thread）。
   */
  relationshipScore: number | null;
  temperatureScore?: number | null;
  familiarityScore?: number | null;
  partnerState?: PartnerState | null;
  /** 同上：standard 沒有階梯可算，`null`＝不覆寫（RPC 對這一欄是 COALESCE）。 */
  inviteStage: InviteStage | null;
  memorySummary?: string | null;
  aiTurnCount: number;
  /** reply-style-v1：只有 style 層真的跑了才帶；省略＝recent_facts 與舊版逐字相同。 */
  replyStyleState?: ReplyStyleState | null;
  /** conversation-agency-v1：同上；旗標 off／shadow 一律省略或原樣帶回既有值。 */
  conversationAgencyState?: ConversationAgencyState | null;
  /**
   * heat-response-v1：true＝寫上去；false＝她改口了，拿掉。省略＝不動（開關關著時一律省略：
   * 已經有的那一格跟其他不認識的 key 一樣，agency `on` 時原樣留著）。
   */
  inviteStopped?: boolean;
  /**
   * heat-response-v1：true＝寫上去。沒有「拿掉」：省略或 false＝不動（開關關著時一律省略：
   * 已經有的那一格跟其他不認識的 key 一樣，agency `on` 時原樣留著）。
   */
  probeStopped?: boolean;
  /**
   * heat-scoring-v1：這一輪判完、跟分數一起確定寫進帳本的待補。`null`＝拿掉那一格（沒有
   * 待補，或這一輪沒有確定寫進去）。省略＝不動（開關關著時一律省略）。
   */
  heatRefill?: StoredHeatRefill | null;
  /**
   * 這個 thread 上一次讀回來的整份 `recent_facts`（Codex round-2 P1-4）。
   * 以它為底，只覆寫下面這幾個由本檔擁有的 key；不認識的 key 原樣留著。
   * 省略／null＝新 thread，payload 與舊版逐字相同（golden）。
   *
   * **只有 `agencyMode === "on"` 時才會被採用**——見下面那個欄位。
   */
  existingRecentFacts?: Record<string, unknown> | null;
  /**
   * conversation-agency-v1 Phase 2.6（Codex round-1 P1-a）：保留未知 key 是
   * agency 分支帶進來的行為改動，不是既有行為。旗標 off 的 thread 必須跟
   * main 逐字相同——main 是**從零重建** `recent_facts`，未知 key 會被丟掉。
   * 舊版無條件 spread `existingRecentFacts`，等於旗標關著也偷偷改了 payload。
   * 省略＝off＝從零重建（其餘呼叫端逐字不變）。
   *
   * Codex round-2 P0-3：`shadow` 也算「不改 payload」——shadow 的契約是
   * 只算證據與 telemetry，thread payload 必須與 off 逐位元組相同，所以這裡
   * 認的是 `=== "on"`，不是 `!== "off"`。
   */
  agencyMode?: AgencyMode;
}) {
  const memorySummary = str(opts.memorySummary, 1000);
  // 旗標 off（或省略）：從零重建，跟 main 逐字相同。
  const existingRecentFacts: Record<string, unknown> = opts.agencyMode === "on"
    ? opts.existingRecentFacts ?? {}
    : {};
  // 她改口了：拿掉那一格（複製一份再拿，不動呼叫端傳進來的物件）。省略或 true 時不複製。
  const withoutInviteStopped = opts.inviteStopped === false
    ? Object.fromEntries(
      Object.entries(existingRecentFacts).filter(([key]) =>
        key !== INVITE_STOPPED_KEY
      ),
    )
    : existingRecentFacts;
  // 待補有傳就以這一輪的為準：舊的那一格先拿掉，有分數再寫新的。
  const preservedRecentFacts =
    opts.heatRefill !== undefined && HEAT_REFILL_KEY in withoutInviteStopped
      ? Object.fromEntries(
        Object.entries(withoutInviteStopped).filter(([key]) =>
          key !== HEAT_REFILL_KEY
        ),
      )
      : withoutInviteStopped;
  return {
    p_user_id: opts.userId,
    p_visible_thread_id: opts.visibleThreadId,
    p_profile_id: opts.profileId ?? null,
    p_practice_mode: opts.practiceMode,
    p_relationship_score: opts.relationshipScore === null
      ? null
      : Math.max(0, Math.min(100, Math.round(opts.relationshipScore))),
    p_temperature_score: opts.temperatureScore ?? null,
    p_familiarity_score: opts.familiarityScore ?? null,
    p_partner_mood: opts.partnerState?.mood ?? null,
    p_partner_inner_thought: str(opts.partnerState?.innerThought, 80),
    p_invite_stage: opts.inviteStage,
    p_memory_summary: memorySummary,
    p_recent_facts: {
      ...preservedRecentFacts,
      source: "practice_chat",
      aiTurnCount: opts.aiTurnCount,
      // `null`（Phase 4.5b 的 standard 路徑）＝不覆寫既有的 key；既有呼叫端
      // 一律傳非 null，payload 逐位元組不變。
      ...(opts.inviteStage ? { inviteStage: opts.inviteStage } : {}),
      ...(opts.replyStyleState
        ? { [REPLY_STYLE_STATE_KEY]: opts.replyStyleState }
        : {}),
      ...(opts.conversationAgencyState
        ? { [CONVERSATION_AGENCY_STATE_KEY]: opts.conversationAgencyState }
        : {}),
      ...(opts.inviteStopped === true ? { [INVITE_STOPPED_KEY]: true } : {}),
      ...(opts.probeStopped === true ? { [PROBE_STOPPED_KEY]: true } : {}),
      ...(opts.heatRefill ? { [HEAT_REFILL_KEY]: opts.heatRefill } : {}),
    },
  };
}
