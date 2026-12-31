// practice-chat 請求驗證（純函式、零依賴、可 deno test）。
// 手寫驗證：schema 很小（mode + turns），不引第三方以保持測試零依賴。
// 失敗一律 throw Error("invalid_*")，由 handler 轉 400。

import {
  MAX_AI_REPLIES,
  type PracticeLearningMode,
  type PracticeMode,
} from "./quota_decision.ts";
import {
  isProfileId,
  type PracticeProfile,
  resolvePracticeProfile,
} from "./practice_persona.ts";
import { containsRawImageFilename } from "./prompt_sanitizer.ts";
import type { PartnerMood, PartnerState } from "./temperature.ts";

// 單次 prompt payload 上限。長 visible thread 由 client 送近期逐字稿 + memorySummary，
// 不再把 3 輪當產品上限；這裡只防止一次 request 塞爆 prompt。
export const MAX_TURNS = 130;
export const MAX_TEXT_LEN = 500; // 單則訊息字數上限
export const MAX_MEMORY_SUMMARY_LEN = 1000;
export const MAX_SESSION_ID_LEN = 64;
export const MAX_VISIBLE_THREAD_ID_LEN = 128;
/** 生活圈私訊引用的鍵最長幾個字（正常的鍵不到 40 字）；超過就當作沒帶。 */
export const MAX_QUOTED_MOMENT_REF_LEN = 80;
export const SEMANTIC_QUALITY_SCHEMA_VERSION = "semantic-quality-v2";

export type TurnRole = "user" | "ai";

export interface PracticeTurn {
  role: TurnRole;
  text: string;
}

export type AppliedHintType = "warm_up" | "steady";

export interface AppliedHintDecision {
  phase: string;
  targetVariable: string;
  move: string;
  inviteRoute: string;
  rationale: string;
}

export interface AppliedHintTurn {
  turnIndex: number;
  type: AppliedHintType;
  originalHintText: string;
  sentText: string;
  exact: boolean;
  hintRequestId?: string;
  /** Server-hydrated from the authoritative Hint snapshot; never trusted from client. */
  decision?: AppliedHintDecision;
}

export interface PracticeChatRequest {
  mode: PracticeMode;
  practiceMode: PracticeLearningMode;
  /**
   * Response capability only. Missing identifies legacy clients that require
   * the typed-facts-v1 compatibility marker; it never changes server-side
   * generation, validation, or the stored snapshot certification.
   */
  acceptedQualitySchemaVersion?: typeof SEMANTIC_QUALITY_SCHEMA_VERSION;
  /**
   * client 攜帶的溫度三元組分數（續聊同一位保溫用）。選填：缺值時 server 以
   * ledger 權威值→難度起始值 fallback；ledger 建檔後 client 值一律被忽略。
   */
  temperatureScore?: number;
  familiarityScore?: number;
  sessionId: string;
  turns: PracticeTurn[];
  profile: PracticeProfile;
  /** 本輪是第幾輪；舊 client 缺值 fallback 1。 */
  roundIndex: number;
  /** Earlier local-thread summary. Evidence only; never sent to classifier. */
  memorySummary?: string;
  /** local 顯示用 thread id；僅供 log，絕不當作授權身份。 */
  visiblePracticeThreadId?: string;
  /** Last local AI partner state. Seed only; server ledger wins when present. */
  continuationPartnerState?: PartnerState;
  /** 使用者原封不動套用的新手 Hint 類型；只作學習評分保護，不作授權。 */
  appliedHintType?: AppliedHintType;
  appliedHintText?: string;
  /** Debrief 專用：本場哪些 user turn 是由 Hint 建議而來，用於提示責任拆解。 */
  appliedHintTurns?: AppliedHintTurn[];
  /**
   * hint/debrief 模式的冪等 key（client 產 uuid；失敗重試沿用同 id）。選填：舊
   * client 缺值走現行為（無冪等），向後相容。格式比照翻牌 requestId。
   */
  /** Optional for legacy Hint; required for every Debrief request. */
  requestId?: string;
  /**
   * Hint-only local turn version. New clients send the full session AI count
   * even when the prompt transcript is truncated; the claim RPC compares it
   * under the session row lock before binding a fresh generation.
   */
  expectedAiCount?: number;
  /**
   * Hint-only transport intent. Missing means legacy client; explicit false is
   * a formal request from a prefetch-aware client; true is background prefetch.
   */
  prefetch?: boolean;
  /**
   * client 能力宣告：這個 build 認得「本輪沒有可貼句」的回應形狀
   * （空 replies ＋ noPasteableReason）。缺席／非法一律靜默視為 false，
   * 走舊契約——絕不 throw 400，那會鎖死已裝機的舊 client（比照 catalogSize）。
   */
  acceptsNoPasteableHint?: boolean;
  /**
   * heat-response-v1（PR 8 重做）：這個 build 分得出「先照她的話聊」和「她要求停止聯絡」兩種
   * 空提示（回應的 `noPasteableKind`）。上面那一格只代表收得下空提示，畫面會勸他收手。
   * 只認布林 `true`；沒帶、`false`、字串或其他型別一律當作沒帶（連 key 都不放），不回 400。
   */
  acceptsGuidanceOnlyHint?: true;
  /**
   * heat-response-v1（PR 8 收尾）：這個 build 收得下「她不談邀約時，教他約的句子被拿掉」的
   * 拆解卡（同樣的欄位，只是幾個文字欄位少了幾句）。只在拆解卡請求認、只認布林 `true`；沒帶、
   * `false`、字串或其他型別一律當作沒帶（連 key 都不放），不回 400。開關關著時送了也沒有作用。
   */
  acceptsHeldDebrief?: true;
  /**
   * 生活圈私訊引用（規格 9.2）：他回的那則她的貼文的鍵。chat（PR-9a）、hint 與
   * debrief（PR-9b）都收；不是字串、空字串或太長一律當作沒帶，不回 400（新 client
   * 打到舊行為也不會壞）。作者、抽卡、貼文與時間由 handler 在旗標開著時自己查
   * （circle_dm_quote.ts），旗標關著時完全不用。
   */
  quotedMomentRef?: string;
  /**
   * chat：這一則就是回貼文的那則。hint：他接下來要送的那則就是回貼文的那則（引用列
   * 還掛著、還沒送）。只在帶了 `quotedMomentRef`、值是 true、而且不是 debrief 時才有；
   * 沒帶或其他值都當作「稍早回過」。
   */
  quotedMomentFresh?: true;
  /**
   * 生活圈足跡記憶（PR-10，規格第 10 節）：App 確認他同意了新版生活圈條款（他的留言與
   * 按讚會進私訊她的 prompt）才帶 true。只收 chat、只收嚴格的 true，其他一律當作沒帶
   * （不回 400）。沒帶時伺服器不查、不放他的足跡；旗標關著時這個欄位完全不用。
   */
  circleFootprintConsent?: true;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPartnerMood(value: unknown): value is PartnerMood {
  return value === "neutral" ||
    value === "curious" ||
    value === "amused" ||
    value === "comfortable" ||
    value === "guarded" ||
    value === "annoyed";
}

/** 計算陣列中 role === "ai" 的數量。 */
export function countAiTurns(turns: PracticeTurn[]): number {
  return turns.filter((t) => t.role === "ai").length;
}

export function validateRequest(raw: unknown): PracticeChatRequest {
  if (!isRecord(raw)) throw new Error("invalid_request_body");

  const mode = raw.mode;
  if (mode !== "chat" && mode !== "debrief" && mode !== "hint") {
    throw new Error("invalid_mode");
  }

  let acceptedQualitySchemaVersion:
    | typeof SEMANTIC_QUALITY_SCHEMA_VERSION
    | undefined;
  if (raw.acceptedQualitySchemaVersion !== undefined) {
    if (
      raw.acceptedQualitySchemaVersion !== SEMANTIC_QUALITY_SCHEMA_VERSION
    ) {
      throw new Error("invalid_acceptedQualitySchemaVersion");
    }
    acceptedQualitySchemaVersion = SEMANTIC_QUALITY_SCHEMA_VERSION;
  }

  let practiceMode: PracticeLearningMode = "standard";
  if (raw.practiceMode !== undefined) {
    if (
      raw.practiceMode !== "standard" &&
      raw.practiceMode !== "beginner" &&
      raw.practiceMode !== "game"
    ) {
      throw new Error("invalid_practiceMode");
    }
    practiceMode = raw.practiceMode;
  }

  let temperatureScore: number | undefined;
  if (raw.temperatureScore !== undefined) {
    if (
      typeof raw.temperatureScore !== "number" ||
      !Number.isInteger(raw.temperatureScore) ||
      raw.temperatureScore < 0 ||
      raw.temperatureScore > 100
    ) {
      throw new Error("invalid_temperatureScore");
    }
    temperatureScore = raw.temperatureScore;
  }

  let familiarityScore: number | undefined;
  if (raw.familiarityScore !== undefined) {
    if (
      typeof raw.familiarityScore !== "number" ||
      !Number.isInteger(raw.familiarityScore) ||
      raw.familiarityScore < 0 ||
      raw.familiarityScore > 100
    ) {
      throw new Error("invalid_familiarityScore");
    }
    familiarityScore = raw.familiarityScore;
  }

  let appliedHintType: AppliedHintType | undefined;
  if (raw.appliedHintType !== undefined) {
    if (raw.appliedHintType !== "warm_up" && raw.appliedHintType !== "steady") {
      throw new Error("invalid_appliedHintType");
    }
    appliedHintType = raw.appliedHintType;
  }

  let appliedHintText: string | undefined;
  if (raw.appliedHintText !== undefined) {
    if (
      appliedHintType === undefined ||
      typeof raw.appliedHintText !== "string" ||
      raw.appliedHintText.trim().length === 0 ||
      raw.appliedHintText.length > MAX_TEXT_LEN ||
      containsRawImageFilename(raw.appliedHintText)
    ) {
      throw new Error("invalid_appliedHintText");
    }
    appliedHintText = raw.appliedHintText.trim();
  }

  const sessionId = raw.sessionId;
  if (
    typeof sessionId !== "string" ||
    sessionId.length === 0 ||
    sessionId.length > MAX_SESSION_ID_LEN
  ) {
    throw new Error("invalid_sessionId");
  }

  const rawTurns = raw.turns;
  if (!Array.isArray(rawTurns)) throw new Error("invalid_turns");
  if (rawTurns.length === 0) throw new Error("invalid_turns_empty");
  if (rawTurns.length > MAX_TURNS) throw new Error("invalid_turns_too_many");

  const turns: PracticeTurn[] = rawTurns.map((t, i) => {
    if (!isRecord(t)) throw new Error(`invalid_turn_${i}`);
    const role = t.role;
    if (role !== "user" && role !== "ai") {
      throw new Error(`invalid_turn_role_${i}`);
    }
    const text = t.text;
    if (typeof text !== "string" || text.trim().length === 0) {
      throw new Error(`invalid_turn_text_${i}`);
    }
    if (text.length > MAX_TEXT_LEN) {
      throw new Error(`invalid_turn_text_len_${i}`);
    }
    return { role, text };
  });

  const aiCount = countAiTurns(turns);

  let appliedHintTurns: AppliedHintTurn[] | undefined;
  if (raw.appliedHintTurns !== undefined) {
    if (
      mode !== "debrief" ||
      (practiceMode !== "beginner" && practiceMode !== "game") ||
      !Array.isArray(raw.appliedHintTurns) ||
      raw.appliedHintTurns.length === 0 ||
      raw.appliedHintTurns.length > 5
    ) {
      throw new Error("invalid_appliedHintTurns");
    }
    const seenAppliedHintTurnIndexes = new Set<number>();
    appliedHintTurns = raw.appliedHintTurns.map((item) => {
      if (!isRecord(item)) throw new Error("invalid_appliedHintTurns");
      const turnIndex = item.turnIndex;
      const type = item.type;
      const originalHintText = item.originalHintText;
      const sentText = item.sentText;
      const exact = item.exact;
      const hintRequestId = item.hintRequestId;
      const transcriptSentText = typeof turnIndex === "number" &&
          Number.isInteger(turnIndex) &&
          turnIndex >= 0 &&
          turnIndex < turns.length
        ? turns[turnIndex]?.text
        : undefined;
      const normalizedOriginalHintText = typeof originalHintText === "string"
        ? originalHintText.trim()
        : "";
      const normalizedSentText = typeof sentText === "string"
        ? sentText.trim()
        : "";
      const normalizedTranscriptSentText =
        typeof transcriptSentText === "string" ? transcriptSentText.trim() : "";
      if (
        typeof turnIndex !== "number" ||
        !Number.isInteger(turnIndex) ||
        turnIndex < 0 ||
        turnIndex >= turns.length ||
        turns[turnIndex]?.role !== "user" ||
        (type !== "warm_up" && type !== "steady") ||
        typeof originalHintText !== "string" ||
        normalizedOriginalHintText.length === 0 ||
        originalHintText.length > MAX_TEXT_LEN ||
        containsRawImageFilename(originalHintText) ||
        typeof sentText !== "string" ||
        normalizedSentText.length === 0 ||
        sentText.length > MAX_TEXT_LEN ||
        containsRawImageFilename(sentText) ||
        normalizedSentText !== normalizedTranscriptSentText ||
        typeof exact !== "boolean" ||
        (hintRequestId !== undefined &&
          (typeof hintRequestId !== "string" ||
            !REQUEST_ID_RE.test(hintRequestId)))
      ) {
        throw new Error("invalid_appliedHintTurns");
      }
      if (seenAppliedHintTurnIndexes.has(turnIndex)) {
        throw new Error("invalid_appliedHintTurns");
      }
      seenAppliedHintTurnIndexes.add(turnIndex);
      return {
        turnIndex,
        type,
        originalHintText: normalizedOriginalHintText,
        sentText: normalizedTranscriptSentText,
        // 拆解卡的「原封」刻意比即時計分嚴：去頭尾空白後完全相同才算。只差符號
        // 也可能改到意思（>／<、1.5／15、☕／🧋），要不要放寬等 D9 另開 PR
        //（Hint 品質規格 S0-3，主審第 1 輪 P2）。
        exact: normalizedOriginalHintText === normalizedTranscriptSentText,
        ...(typeof hintRequestId === "string" ? { hintRequestId } : {}),
      };
    });
  }

  if (mode === "chat") {
    // chat：在回覆一則 user 訊息，故最後一則必須是 user。
    if (turns[turns.length - 1].role !== "user") {
      throw new Error("invalid_chat_last_turn_must_be_user");
    }
    // 注意：20 則上限「不」在此用 client count 把關——client 可少報 ai turns
    // 繞過。上限改由 server ledger（practice_chat_sessions.ai_count）在 handler
    // preflight 與 commit RPC 內以權威狀態強制。
  } else if (mode === "debrief") {
    // debrief：client payload 至少要有一來一回才有逐字稿可拆解（形狀檢查）；
    // 「是否真為已扣費 session」由 server ledger 在 handler 內把關。
    if (aiCount === 0) throw new Error("invalid_debrief_no_ai_turns");
  } else {
    if (aiCount === 0) throw new Error("invalid_hint_no_ai_turns");
    if (turns[turns.length - 1].role !== "ai") {
      throw new Error("invalid_hint_last_turn_must_be_ai");
    }
  }

  const profile = resolvePracticeProfile({
    personaId: raw.personaId,
    difficulty: raw.difficulty,
    profileId: raw.profileId,
    nameId: raw.nameId,
    professionId: raw.professionId,
    photoId: raw.photoId,
  });

  // requestId：hint/debrief 模式的冪等 key（選填；缺值＝舊 client，走無冪等
  // 現行為）。格式檢查比照翻牌 requestId；chat 模式一律忽略。
  // Debrief cannot safely reserve/refund its bounded count without a stable
  // logical identity. Hint keeps the legacy optional path for old clients.
  let requestId: string | undefined;
  if (mode === "debrief" && raw.requestId === undefined) {
    throw new Error("invalid_requestId");
  }
  if ((mode === "hint" || mode === "debrief") && raw.requestId !== undefined) {
    if (
      typeof raw.requestId !== "string" ||
      !REQUEST_ID_RE.test(raw.requestId)
    ) {
      throw new Error("invalid_requestId");
    }
    requestId = raw.requestId;
  }

  const acceptsNoPasteableHint = raw.acceptsNoPasteableHint === true;
  const acceptsGuidanceOnlyHint = raw.acceptsGuidanceOnlyHint === true;
  const acceptsHeldDebrief = mode === "debrief" &&
    raw.acceptsHeldDebrief === true;

  // 生活圈私訊引用（chat 是 PR-9a，hint 與 debrief 是 PR-9b）：三種 mode 都收，格式
  // 不對一律當作沒帶（不回 400）。鍵本身對不對、是不是抽過的她，由 handler 在旗標開著
  // 時查。debrief 不收 fresh（拆解時每一則都已經送出，只有「稍早回過」）。
  const quotedMomentRef = typeof raw.quotedMomentRef === "string" &&
      raw.quotedMomentRef.length > 0 &&
      raw.quotedMomentRef.length <= MAX_QUOTED_MOMENT_REF_LEN
    ? raw.quotedMomentRef
    : undefined;
  const quotedMomentFresh = quotedMomentRef !== undefined &&
    mode !== "debrief" && raw.quotedMomentFresh === true;
  // 生活圈足跡記憶（PR-10）：這版只有 chat 讀足跡（教練提示與拆解卡是 PR-12）。
  const circleFootprintConsent = mode === "chat" &&
    raw.circleFootprintConsent === true;

  let prefetch: boolean | undefined;
  if (raw.prefetch !== undefined) {
    if (typeof raw.prefetch !== "boolean") {
      throw new Error("invalid_prefetch");
    }
    if (raw.prefetch === true && (mode !== "hint" || requestId === undefined)) {
      throw new Error("invalid_prefetch");
    }
    if (mode === "hint") {
      prefetch = raw.prefetch;
    }
  }

  let expectedAiCount: number | undefined;
  if (raw.expectedAiCount !== undefined) {
    if (
      mode !== "hint" ||
      typeof raw.expectedAiCount !== "number" ||
      !Number.isInteger(raw.expectedAiCount) ||
      raw.expectedAiCount < 1 ||
      raw.expectedAiCount > MAX_AI_REPLIES
    ) {
      throw new Error("invalid_expectedAiCount");
    }
    expectedAiCount = raw.expectedAiCount;
  }

  // roundIndex：缺值 fallback 1；續聊不再由 client cap 3 輪，只收正整數。
  let roundIndex = 1;
  if (raw.roundIndex !== undefined) {
    if (
      typeof raw.roundIndex !== "number" ||
      !Number.isInteger(raw.roundIndex) ||
      raw.roundIndex < 1
    ) {
      throw new Error("invalid_roundIndex");
    }
    roundIndex = raw.roundIndex;
  }

  // visiblePracticeThreadId：選填字串，長度上限；僅供 log，不當授權身份。
  let visiblePracticeThreadId: string | undefined;
  let memorySummary: string | undefined;
  if (raw.memorySummary !== undefined) {
    if (
      typeof raw.memorySummary !== "string" ||
      raw.memorySummary.trim().length === 0 ||
      raw.memorySummary.length > MAX_MEMORY_SUMMARY_LEN ||
      containsRawImageFilename(raw.memorySummary)
    ) {
      throw new Error("invalid_memorySummary");
    }
    memorySummary = raw.memorySummary.trim();
  }

  if (raw.visiblePracticeThreadId !== undefined) {
    if (
      typeof raw.visiblePracticeThreadId !== "string" ||
      raw.visiblePracticeThreadId.length === 0 ||
      raw.visiblePracticeThreadId.length > MAX_VISIBLE_THREAD_ID_LEN
    ) {
      throw new Error("invalid_visiblePracticeThreadId");
    }
    visiblePracticeThreadId = raw.visiblePracticeThreadId;
  }

  let continuationPartnerState: PartnerState | undefined;
  if (raw.continuationPartnerState !== undefined) {
    if (!isRecord(raw.continuationPartnerState)) {
      throw new Error("invalid_continuationPartnerState");
    }
    const mood = raw.continuationPartnerState.mood;
    const innerThought = raw.continuationPartnerState.innerThought;
    if (
      !isPartnerMood(mood) ||
      typeof innerThought !== "string" ||
      innerThought.length > 160 ||
      containsRawImageFilename(innerThought)
    ) {
      throw new Error("invalid_continuationPartnerState");
    }
    continuationPartnerState = {
      mood,
      innerThought: innerThought.trim().replace(/\s+/g, " ").slice(0, 80),
    };
  }

  return {
    mode,
    practiceMode,
    acceptedQualitySchemaVersion,
    temperatureScore,
    familiarityScore,
    sessionId,
    turns,
    profile,
    roundIndex,
    memorySummary,
    visiblePracticeThreadId,
    continuationPartnerState,
    appliedHintType,
    appliedHintText,
    appliedHintTurns,
    requestId,
    expectedAiCount,
    prefetch,
    acceptsNoPasteableHint,
    ...(acceptsGuidanceOnlyHint
      ? { acceptsGuidanceOnlyHint: true as const }
      : {}),
    ...(acceptsHeldDebrief ? { acceptsHeldDebrief: true as const } : {}),
    // 沒帶就不放這兩個欄位（連 undefined 都不放），舊的請求形狀一個 key 都不變。
    ...(quotedMomentRef !== undefined
      ? {
        quotedMomentRef,
        ...(quotedMomentFresh ? { quotedMomentFresh: true as const } : {}),
      }
      : {}),
    // 同上：沒帶就連 key 都不放。
    ...(circleFootprintConsent
      ? { circleFootprintConsent: true as const }
      : {}),
  };
}

// ── draw_profile：獨立 request shape ───────────────────────────────────────
// 翻牌不需要 turns / sessionId / profile（server 選牌）。client 只送 requestId（冪等
// key）、選填 currentProfileId（要排除的當前 profile）、選填 visiblePracticeThreadId
// 與選填 catalogSize（client 宣告自己 catalog 的人數上限，server 據此切抽卡池）。
export interface PracticeDrawRequest {
  mode: "draw_profile";
  requestId: string;
  currentProfileId?: string;
  visiblePracticeThreadId?: string;
  catalogSize?: number;
  /** SR 限定翻牌券抽（訂閱一次性權益）：true＝走券路徑（保底 SR、不佔額度）。 */
  srTicket?: boolean;
  /**
   * 使用者在扣額度確認窗按了確認（抽卡額度改版 D12，2026-11-03）：true 才允許這一次
   * 扣額度加抽；沒帶就算方案能加抽也不扣，回 409 請 App 先問。
   */
  confirmPaidExtra?: boolean;
  /**
   * 確認窗上寫的加抽價（抽卡額度改版第二刀預審 P2-2）：同意要綁價格，跟現價不同就當沒
   * 同意（回 409 附新價格，App 重問）。舊 App 沒帶，照舊只看 [confirmPaidExtra]。
   */
  confirmPaidExtraCost?: number;
}

// requestId：UUID 或安全 id 字串（client 產，server idempotency key）。長度 1..64
// 與 ledger request_id CHECK 一致；字元集限制避免奇異輸入。翻牌與 hint 冪等共用。
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

export function validateDrawRequest(raw: unknown): PracticeDrawRequest {
  if (!isRecord(raw)) throw new Error("invalid_request_body");
  if (raw.mode !== "draw_profile") throw new Error("invalid_mode");

  const requestId = raw.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) {
    throw new Error("invalid_requestId");
  }

  // currentProfileId：選填，但若送必須是 allowlisted profileId（堵自由文字人設）。
  let currentProfileId: string | undefined;
  if (raw.currentProfileId !== undefined) {
    if (!isProfileId(raw.currentProfileId)) {
      throw new Error("invalid_currentProfileId");
    }
    currentProfileId = raw.currentProfileId as string;
  }

  // visiblePracticeThreadId：選填字串，長度上限；僅供 log，不當授權身份。
  let visiblePracticeThreadId: string | undefined;
  if (raw.visiblePracticeThreadId !== undefined) {
    if (
      typeof raw.visiblePracticeThreadId !== "string" ||
      raw.visiblePracticeThreadId.length === 0 ||
      raw.visiblePracticeThreadId.length > MAX_VISIBLE_THREAD_ID_LEN
    ) {
      throw new Error("invalid_visiblePracticeThreadId");
    }
    visiblePracticeThreadId = raw.visiblePracticeThreadId;
  }

  // catalogSize：選填，client 宣告自己 catalog 的人數上限（選牌切池用）。非法值
  // 一律靜默降級成 undefined（→ 切池層 fail-closed 回舊池 60），絕不 throw 400——
  // 400 會鎖死已裝機的舊 client（Edge 收緊必配 client clamp；這裡直接不收緊）。
  let catalogSize: number | undefined;
  if (
    typeof raw.catalogSize === "number" &&
    Number.isInteger(raw.catalogSize) &&
    raw.catalogSize > 0
  ) {
    catalogSize = raw.catalogSize;
  }

  // srTicket：選填，只認 boolean true；其他值一律靜默忽略（比照 catalogSize
  // 寬容原則，絕不 throw 400 鎖死舊 client）。
  const srTicket = raw.srTicket === true ? true : undefined;

  // confirmPaidExtra：選填，只認 boolean true；其他值一律靜默忽略（同 srTicket，不 400
  // 鎖死舊 client）。不進冪等識別：requestId 照舊，同一個 requestId 重送照樣回放。
  const confirmPaidExtra = raw.confirmPaidExtra === true ? true : undefined;

  // confirmPaidExtraCost：選填，只認 1..1000 的整數；其他值一律靜默忽略（同上，不 400）。
  // 也不進冪等識別。
  const confirmPaidExtraCost = typeof raw.confirmPaidExtraCost === "number" &&
      Number.isInteger(raw.confirmPaidExtraCost) &&
      raw.confirmPaidExtraCost >= 1 &&
      raw.confirmPaidExtraCost <= 1000
    ? raw.confirmPaidExtraCost
    : undefined;

  return {
    mode: "draw_profile",
    requestId,
    currentProfileId,
    visiblePracticeThreadId,
    catalogSize,
    srTicket,
    confirmPaidExtra,
    confirmPaidExtraCost,
  };
}
