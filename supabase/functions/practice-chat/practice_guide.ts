// 練習室首局引導的帳號進度：mode "practice_guide"。
//
// 只讀寫呼叫者自己那一列（user id 一律取自驗過的登入身分），不叫模型、不扣額度、不算試玩場次。
// 規則與併發保證都在 migration 20261222120000_practice_guide_progress.sql，這裡只驗輸入、呼叫 RPC、
// 核對回傳的形狀。開關 PRACTICE_GUIDE_ENABLED 沒開時 handler 不會送進來，照舊回 400 invalid_mode，
// App 把那個答案當成「伺服器還沒有這個功能」。
import { isPlainObject } from "../_shared/quota.ts";
import { logWarn, summarizeUser } from "./logger.ts";

export const PRACTICE_GUIDE_VERSION = 1;
/** 顯示權多久沒確認就讓別台接手：夠一次畫面確認來回，又不會讓另一台等太久。 */
export const PRACTICE_GUIDE_CUE_LEASE_SECONDS = 30;
/**
 * 聊天等帳號進度那一列建好的上限：從開始建算起 1.5 秒，而且她的回覆好了之後最多再等 0.3 秒，先到的算。
 *
 * 建那一列跟模型同時開始，正常時早就好了，不用等。0.3 秒是取捨：再長，進度服務單獨出問題時，每一場的第一則都要陪著等；
 * 再短，模型回得快、資料庫剛好慢一點就放棄，新帳號會被記成老用戶、改不回來。模型超過 1.5 秒才回的，已經等夠了，不再多等。
 */
export const PRACTICE_GUIDE_ENSURE_BUDGET_MS = 1500;
export const PRACTICE_GUIDE_ENSURE_EXTRA_MS = 300;

/** 開始建之後過了 [elapsedMs]，她的回覆才好：還能再等多久。 */
export function practiceGuideEnsureWaitMs(elapsedMs: number): number {
  return Math.min(
    PRACTICE_GUIDE_ENSURE_EXTRA_MS,
    Math.max(0, PRACTICE_GUIDE_ENSURE_BUDGET_MS - elapsedMs),
  );
}

const COHORTS = ["new", "legacy"] as const;
const SETUP_STEPS = ["setup", "start", "done"] as const;
const ADVANCE_STEPS = ["start", "done"] as const;
const CUES = ["avatar", "temperature", "hint"] as const;
const DIFFICULTIES = ["easy", "normal", "challenge", "random"] as const;
const PRACTICE_MODES = ["standard", "beginner", "game"] as const;

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 每個動作除了 mode、action、guideVersion 以外收哪些欄位；多一個就退回。 */
const ACTION_FIELDS = {
  sync: [],
  advance: ["step"],
  preference: ["expectedRevision", "difficulty", "practiceMode"],
  claim: ["cue", "requestId"],
  ack: ["cue", "claimToken"],
  release: ["cue", "claimToken"],
} as const satisfies Record<string, readonly string[]>;

type PracticeGuideAction = keyof typeof ACTION_FIELDS;

export interface PracticeGuideSnapshot {
  guideVersion: number;
  revision: number;
  cohort: typeof COHORTS[number];
  setupStep: typeof SETUP_STEPS[number];
  hasSuccessfulChat: boolean;
  hasUsedHint: boolean;
  avatarSeen: boolean;
  temperatureSeen: boolean;
  hintSeen: boolean;
  lastDifficulty: typeof DIFFICULTIES[number] | null;
  lastMode: typeof PRACTICE_MODES[number] | null;
}

interface PracticeGuideCall {
  action: PracticeGuideAction;
  fn: string;
  params: Record<string, unknown>;
}

export type PracticeGuideSupabase = {
  rpc(fn: string, params: Record<string, unknown>): PromiseLike<{
    data: unknown;
    error: { message?: string } | null;
  }>;
};

/** 值是 "true" 才開，打錯字時維持關閉（App 照原本的方式開局）。 */
export function isPracticeGuideEnabled(value: string | undefined): boolean {
  return value === "true";
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): value is T {
  return typeof value === "string" &&
    (allowed as readonly string[]).includes(value);
}

/** 請求對應到哪一支 RPC。欄位不對、多了欄位、版本不對都回錯誤代碼。 */
export function parsePracticeGuideRequest(
  body: Record<string, unknown>,
): PracticeGuideCall | { error: string } {
  const invalid = { error: "invalid_practice_guide_request" };
  if (body.guideVersion !== PRACTICE_GUIDE_VERSION) {
    return { error: "unsupported_practice_guide_version" };
  }
  const action = body.action;
  if (typeof action !== "string" || !Object.hasOwn(ACTION_FIELDS, action)) {
    return invalid;
  }
  const name = action as PracticeGuideAction;
  const allowed: readonly string[] = [
    "mode",
    "action",
    "guideVersion",
    ...ACTION_FIELDS[name],
  ];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return invalid;

  switch (name) {
    case "sync":
      return { action: name, fn: "sync_practice_guide", params: {} };
    case "advance":
      if (!oneOf(body.step, ADVANCE_STEPS)) return invalid;
      return {
        action: name,
        fn: "advance_practice_guide",
        params: { p_step: body.step },
      };
    case "preference": {
      const { expectedRevision, difficulty, practiceMode } = body;
      if (
        !Number.isSafeInteger(expectedRevision) ||
        (expectedRevision as number) < 1 ||
        (difficulty === undefined && practiceMode === undefined) ||
        (difficulty !== undefined && !oneOf(difficulty, DIFFICULTIES)) ||
        (practiceMode !== undefined && !oneOf(practiceMode, PRACTICE_MODES))
      ) {
        return invalid;
      }
      return {
        action: name,
        fn: "set_practice_guide_preference",
        params: {
          p_expected_revision: expectedRevision,
          p_difficulty: difficulty ?? null,
          p_mode: practiceMode ?? null,
        },
      };
    }
    case "claim":
      if (
        !oneOf(body.cue, CUES) || typeof body.requestId !== "string" ||
        !REQUEST_ID_PATTERN.test(body.requestId)
      ) {
        return invalid;
      }
      return {
        action: name,
        fn: "claim_practice_guide_cue",
        params: {
          p_cue: body.cue,
          p_request_id: body.requestId,
          p_lease_seconds: PRACTICE_GUIDE_CUE_LEASE_SECONDS,
        },
      };
    case "ack":
    case "release":
      if (
        !oneOf(body.cue, CUES) || typeof body.claimToken !== "string" ||
        !UUID_PATTERN.test(body.claimToken)
      ) {
        return invalid;
      }
      return {
        action: name,
        fn: `${name}_practice_guide_cue`,
        params: { p_cue: body.cue, p_claim_token: body.claimToken },
      };
  }
}

/** 快照每一欄都要齊全而且合理，少一欄就當作讀不到，不補預設值。 */
function parseSnapshot(value: unknown): PracticeGuideSnapshot | null {
  if (!isPlainObject(value)) return null;
  const {
    guideVersion,
    revision,
    cohort,
    setupStep,
    hasSuccessfulChat,
    hasUsedHint,
    avatarSeen,
    temperatureSeen,
    hintSeen,
    lastDifficulty,
    lastMode,
  } = value;
  if (
    guideVersion !== PRACTICE_GUIDE_VERSION ||
    !Number.isSafeInteger(revision) ||
    !oneOf(cohort, COHORTS) ||
    !oneOf(setupStep, SETUP_STEPS) ||
    typeof hasSuccessfulChat !== "boolean" ||
    typeof hasUsedHint !== "boolean" ||
    typeof avatarSeen !== "boolean" ||
    typeof temperatureSeen !== "boolean" ||
    typeof hintSeen !== "boolean" ||
    !(lastDifficulty === null || oneOf(lastDifficulty, DIFFICULTIES)) ||
    !(lastMode === null || oneOf(lastMode, PRACTICE_MODES))
  ) {
    return null;
  }
  return {
    guideVersion,
    revision: revision as number,
    cohort,
    setupStep,
    hasSuccessfulChat,
    hasUsedHint,
    avatarSeen,
    temperatureSeen,
    hintSeen,
    lastDifficulty,
    lastMode,
  };
}

/** RPC 的回傳整理成 HTTP 回應；形狀不對回 null（呼叫端當作讀不到）。 */
function toResponse(
  action: PracticeGuideAction,
  data: unknown,
): { status: number; body: Record<string, unknown> } | null {
  if (!isPlainObject(data)) return null;
  const snapshot = parseSnapshot(data.snapshot);
  if (!snapshot) return null;

  if (action === "preference" && data.outcome === "conflict") {
    return {
      status: 409,
      body: { error: "practice_guide_revision_conflict", ...snapshot },
    };
  }
  if (action === "preference" && data.outcome === "locked") {
    return {
      status: 409,
      body: { error: "practice_guide_preference_locked", ...snapshot },
    };
  }
  if (data.outcome !== "ok") return null;
  if (action !== "claim") return { status: 200, body: { ...snapshot } };

  if (data.granted === false) {
    return { status: 200, body: { ...snapshot, granted: false } };
  }
  if (
    data.granted !== true || typeof data.claimToken !== "string" ||
    typeof data.expiresAt !== "string"
  ) {
    return null;
  }
  return {
    status: 200,
    body: {
      ...snapshot,
      granted: true,
      claimToken: data.claimToken,
      expiresAt: data.expiresAt,
    },
  };
}

/**
 * 一場的第一則回覆入帳之前，先把這個帳號的進度那一列建好。馬上開始建；入帳前呼叫回傳的函式等它，上限見
 * [PRACTICE_GUIDE_ENSURE_BUDGET_MS]。
 *
 * 分組只在建列時判一次（migration 的 G2）：App 的 sync 晚到、或一直沒送到的話，新帳號的第一則先入帳，建列時就會被當成
 * 上線前的老用戶，之後看不到溫度計與提示的講解，也不會自己改回來。建不成只記 log，聊天照常；兩邊都不丟例外。
 */
export function startPracticeGuideProgress(args: {
  supabase: PracticeGuideSupabase;
  userId: string;
}): () => Promise<void> {
  const startedAt = Date.now();
  const attempt = createProgress(args);
  return async () => {
    const waitMs = practiceGuideEnsureWaitMs(Date.now() - startedAt);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const failure = await Promise.race([
      attempt,
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve("timeout"), waitMs);
      }),
    ]);
    clearTimeout(timer);
    if (failure !== null) {
      logWarn("practice_guide_ensure_failed", {
        user: summarizeUser(args.userId),
        error: failure,
      });
    }
  };
}

/** 建好回 null，建不成回原因；不丟例外。 */
async function createProgress(args: {
  supabase: PracticeGuideSupabase;
  userId: string;
}): Promise<string | null> {
  try {
    const { error } = await args.supabase.rpc("sync_practice_guide", {
      p_user_id: args.userId,
    });
    return error ? error.message ?? "rpc_error" : null;
  } catch (error) {
    return error instanceof Error ? error.message : "rpc_threw";
  }
}

export async function handlePracticeGuide(args: {
  supabase: PracticeGuideSupabase;
  userId: string;
  body: Record<string, unknown>;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const call = parsePracticeGuideRequest(args.body);
  if ("error" in call) return { status: 400, body: { error: call.error } };

  let failure: string;
  try {
    const { data, error } = await args.supabase.rpc(call.fn, {
      p_user_id: args.userId,
      ...call.params,
    });
    const response = error ? null : toResponse(call.action, data);
    if (response) return response;
    failure = error ? error.message ?? "rpc_error" : "malformed_rpc_result";
  } catch (error) {
    failure = error instanceof Error ? error.message : "rpc_threw";
  }
  // 讀不到就說讀不到，不回空白快照：App 才不會誤判成首局。
  logWarn("practice_guide_failed", {
    user: summarizeUser(args.userId),
    action: call.action,
    error: failure,
  });
  return {
    status: 503,
    body: { error: "practice_guide_unavailable", retryable: true },
  };
}
