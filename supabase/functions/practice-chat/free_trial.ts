// Free 練習室試玩：總共 6 場、一天 3 場（ADR #62）。
//
// 這裡只做預判與回應內容；權威判定在 commit_practice_chat_free_trial_turn。
// 預判讀取失敗時放行，由 RPC 擋下，避免資料庫小故障讓免費用戶開不了場。

import {
  buildQuotaExceededPayload,
  type SubscriptionRow,
} from "../_shared/quota.ts";

export const PRACTICE_FREE_TRIAL_TOTAL = 6;
export const PRACTICE_FREE_TRIAL_DAILY = 3;

export type PracticeFreeTrialBlock = "total" | "daily";

export interface PracticeFreeTrialUsage {
  used: number;
  usedToday: number;
  remaining: number;
  remainingToday: number;
  blocked: PracticeFreeTrialBlock | null;
  nextResetAt: string;
}

/// 值是 "true" 才生效，打錯字時維持現狀（不限場次）。
export function isPracticeFreeTrialEnforced(
  value: string | undefined,
): boolean {
  return value === "true";
}

function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  ));
}

export function evaluatePracticeFreeTrial(
  countedAt: readonly string[],
  now: Date,
): PracticeFreeTrialUsage {
  const nextReset = nextUtcMidnight(now);
  const dayStartMs = nextReset.getTime() - 24 * 60 * 60 * 1000;
  const used = countedAt.length;
  const usedToday =
    countedAt.filter((value) => Date.parse(value) >= dayStartMs).length;
  const remaining = Math.max(0, PRACTICE_FREE_TRIAL_TOTAL - used);
  return {
    used,
    usedToday,
    remaining,
    remainingToday: Math.min(
      remaining,
      Math.max(0, PRACTICE_FREE_TRIAL_DAILY - usedToday),
    ),
    blocked: remaining <= 0
      ? "total"
      : usedToday >= PRACTICE_FREE_TRIAL_DAILY
      ? "daily"
      : null,
    nextResetAt: nextReset.toISOString(),
  };
}

export function practiceFreeTrialBlockFromError(
  message: string,
): PracticeFreeTrialBlock | null {
  if (message.includes("PRACTICE_FREE_TRIAL_TOTAL_USED")) return "total";
  if (message.includes("PRACTICE_FREE_TRIAL_DAILY_USED")) return "daily";
  return null;
}

/// 沿用額度不足的欄位：舊版 App 認不得 code，會走既有的額度付費頁流程。
export function buildPracticeFreeTrialPayload(opts: {
  block: PracticeFreeTrialBlock;
  sub: SubscriptionRow;
  monthlyLimit: number;
  dailyLimit: number;
  nextResetAt: string;
}) {
  const total = opts.block === "total";
  return {
    ...buildQuotaExceededPayload({
      sub: opts.sub,
      cost: 1,
      reason: total ? "monthly_limit_exceeded" : "daily_limit_exceeded",
      monthlyLimit: opts.monthlyLimit,
      dailyLimit: opts.dailyLimit,
    }),
    code: total
      ? "PRACTICE_FREE_TRIAL_TOTAL_USED"
      : "PRACTICE_FREE_TRIAL_DAILY_USED",
    message: total
      ? "免費試玩用完了，升級後她會記得你，每天中午還有新的她。"
      : "今天的 3 場試玩用完了，升級就能現在繼續，或明天再來。",
    used: total ? PRACTICE_FREE_TRIAL_TOTAL : PRACTICE_FREE_TRIAL_DAILY,
    limit: total ? PRACTICE_FREE_TRIAL_TOTAL : PRACTICE_FREE_TRIAL_DAILY,
    nextResetAt: opts.nextResetAt,
  };
}

type TrialReadClient = {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        not(column: string, operator: string, value: null): PromiseLike<{
          data: Array<{ free_trial_counted_at: string }> | null;
          error: { message?: string } | null;
        }>;
      };
    };
  };
};

export async function readPracticeFreeTrialUsage(
  supabase: unknown,
  userId: string,
  now: Date,
): Promise<PracticeFreeTrialUsage | null> {
  const { data, error } = await (supabase as TrialReadClient)
    .from("practice_chat_sessions")
    .select("free_trial_counted_at")
    .eq("user_id", userId)
    .not("free_trial_counted_at", "is", null);
  if (error || !data) return null;
  return evaluatePracticeFreeTrial(
    data.map((row) => row.free_trial_counted_at),
    now,
  );
}

export function practiceFreeTrialStatusBody(
  enforced: boolean,
  usage: PracticeFreeTrialUsage,
) {
  return {
    enforced,
    totalLimit: PRACTICE_FREE_TRIAL_TOTAL,
    dailyLimit: PRACTICE_FREE_TRIAL_DAILY,
    used: usage.used,
    usedToday: usage.usedToday,
    remaining: usage.remaining,
    remainingToday: usage.remainingToday,
    nextResetAt: usage.nextResetAt,
  };
}
