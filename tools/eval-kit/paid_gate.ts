// 付費閘門：每一次會花錢的模型呼叫，送出前先預留最壞情況的費用，到次數或預算上限就整批停。
// 從 tools/v3-card-variety-blackbox（#126）與 tools/v3-prev-round-blackbox 搬出來，規則沒有變；唯一的差別是單價由呼叫端給，
// 不再每換一個模型就抄一份閘門。
import {
  estimateCostUsd,
  type TokenPricing,
} from "../../supabase/functions/_shared/model_pricing.ts";

/// 字數換 token 的保守比例（中文一個字抓 2 個 token）；收到實際用量後只往上校正。
export const TOKENS_PER_CHAR = 2;

/// 模型回的用量（kit 的統一欄位；Anthropic 回覆用 usageFrom 轉）。
export type Usage = Record<string, number>;

/// 保守預留：輸入全用快取寫入單價、輸出用這次請求的 max_tokens 全滿。
export function reservationUsdFor(
  pricing: TokenPricing,
  chars: number,
  maxTokens: number,
  tokensPerChar: number = TOKENS_PER_CHAR,
): number {
  return (Math.ceil(chars * tokensPerChar) * pricing.cacheWritePerMTok +
    maxTokens * pricing.outputPerMTok) / 1_000_000;
}

export function stopBeforeCall(input: {
  stopped: boolean;
  calls: number;
  maxCalls: number;
  spentUsd: number;
  reservationUsd: number;
  budgetUsd: number;
}): boolean {
  return input.stopped || input.calls >= input.maxCalls ||
    input.spentUsd + input.reservationUsd > input.budgetUsd;
}

/// 建議的 --budget-usd：一般估價加上最大一次預留，再留五成，進位到 0.5，至少 1。
export function suggestedBudgetUsd(
  typicalUsd: number,
  largestReservationUsd: number,
): number {
  return Math.max(
    1,
    Math.ceil((typicalUsd + largestReservationUsd) * 1.5 * 2) / 2,
  );
}

/// 閘門結算時會填的兩欄；各工具自己的呼叫紀錄只要有這兩欄就能傳進來。
export interface SettledCall {
  usage: Usage | null;
  actualUsd: number | null;
}

/// 付費閘門：送出前先預留上限，到次數或預算上限就整批停；回來有完整可信的用量才換成實際花費、放掉預留，沒有就保留預留額、整批停。
/// 一次只能有一筆沒結算：呼叫本來就是一筆接一筆，前一筆還沒結算就要送下一筆，代表它的花費不知道（斷線、串流沒讀完就被丟下、等不到就
/// 先結案），不管是哪一條路徑都整批停。
///
/// pricingFor 收這次請求的輸入 token 數、回要用的單價（有長文加價的模型用得到；沒有的回固定那一份）。
export function createPaidGate(
  limits: {
    readonly maxCalls: number;
    readonly budgetUsd: number;
    readonly pricingFor: (inputTokens: number) => TokenPricing;
  },
) {
  let spentUsd = 0;
  let calls = 0;
  let stopped = false;
  let unsettled = false;
  let tokensPerChar = TOKENS_PER_CHAR;
  return {
    stopped: () => stopped,
    stop: () => {
      stopped = true;
    },
    totals: () => ({ calls, spentUsd, tokensPerChar }),
    /// 預留費用：過不了就回 null（整批停），過了回預留額與序號。
    reserve: (chars: number, maxTokens: number) => {
      const reservation = reservationUsdFor(
        limits.pricingFor(Math.ceil(chars * tokensPerChar)),
        chars,
        maxTokens,
        tokensPerChar,
      );
      if (
        unsettled || stopBeforeCall({
          stopped,
          calls,
          maxCalls: limits.maxCalls,
          spentUsd,
          reservationUsd: reservation,
          budgetUsd: limits.budgetUsd,
        })
      ) {
        stopped = true;
        return null;
      }
      calls++;
      spentUsd += reservation;
      unsettled = true;
      return { reservation, seq: calls };
    },
    settle: (
      call: SettledCall,
      reservation: number,
      chars: number,
      usage: Usage | null,
    ) => {
      if (!usage) {
        stopped = true;
        return;
      }
      unsettled = false;
      call.usage = usage;
      const input = usage.inputTokens + usage.cacheReadInputTokens +
        usage.cacheCreationInputTokens;
      call.actualUsd = estimateCostUsd(
        {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadInputTokens: usage.cacheReadInputTokens,
          cacheCreationInputTokens: usage.cacheCreationInputTokens,
        },
        limits.pricingFor(input),
      );
      spentUsd += call.actualUsd - reservation;
      tokensPerChar = Math.max(tokensPerChar, input / Math.max(1, chars));
    },
  };
}

export type PaidGate = ReturnType<typeof createPaidGate>;

/// 連續幾次沒有可用的結果就整批停。單獨一次只是那一次不算、照跑；一直沒有代表模型或解析壞了，再跑下去每一次都白付錢。
export const UNUSABLE_STREAK_LIMIT = 3;

/// 記一次有沒有可用的結果，回「該不該整批停」。
export function unusableBreaker(
  limit: number = UNUSABLE_STREAK_LIMIT,
): (usable: boolean) => boolean {
  let streak = 0;
  return (usable) => {
    streak = usable ? 0 : streak + 1;
    return streak >= limit;
  };
}

/// 送出之前：等前一筆的回覆落盤、預留費用、把這一筆先記進流水，都成才准送；回 null 就不送。寫不進去時紀錄檔會叫停（onError），這裡
/// 再看一次，不然花了錢沒有紀錄。
export async function permitCall(
  gate: Pick<PaidGate, "reserve" | "stopped">,
  { requests, responses }: {
    readonly requests: {
      append: (entry: Record<string, unknown>) => Promise<void>;
    };
    readonly responses: { flush: () => Promise<void> };
  },
  call: {
    readonly chars: number;
    readonly maxTokens: number;
    readonly entry: Readonly<Record<string, unknown>>;
  },
): Promise<{ reservation: number; seq: number } | null> {
  await responses.flush();
  const held = gate.reserve(call.chars, call.maxTokens);
  if (!held) return null;
  await requests.append({
    seq: held.seq,
    ...call.entry,
    phase: "send",
    reservation: held.reservation,
  });
  return gate.stopped() ? null : held;
}

/// 已經送出的請求：拿不到回覆（斷線、逾時、內容讀到一半）就整批停、只記固定代碼，預留額留著；錯誤照原樣往外丟給呼叫端處理。
export async function orStop<T>(
  gate: Pick<PaidGate, "stop">,
  requests: { append: (entry: Record<string, unknown>) => Promise<void> },
  entry: Readonly<Record<string, unknown>>,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    gate.stop();
    await requests.append({
      ...entry,
      phase: "failed",
      error: "CONNECTION_FAILED",
    });
    throw error;
  }
}

/// 真跑的四個旗標缺一個就拒絕：--run --confirm-paid --max-calls=<上限> --budget-usd=<上限>。
/// 各工具自己解析命令列，解析完把值交進來；沒帶 --run 回 null（乾跑）。
export function paidRunLimits(flags: {
  readonly run: boolean;
  readonly confirmPaid: boolean;
  readonly maxCalls: number | null;
  readonly budgetUsd: number | null;
}): { maxCalls: number; budgetUsd: number } | null {
  const { maxCalls, budgetUsd } = flags;
  if (maxCalls !== null && !(Number.isInteger(maxCalls) && maxCalls > 0)) {
    throw new Error("--max-calls 要是正整數");
  }
  if (budgetUsd !== null && !(Number.isFinite(budgetUsd) && budgetUsd > 0)) {
    throw new Error("--budget-usd 要是有限的正數");
  }
  if (!flags.run) {
    if (flags.confirmPaid) throw new Error("--confirm-paid 只跟 --run 一起用");
    return null;
  }
  if (!flags.confirmPaid || maxCalls === null || budgetUsd === null) {
    throw new Error(
      "真跑必須同時帶 --run --confirm-paid --max-calls=<上限> --budget-usd=<上限>（Eric 當次說「跑」才可以）",
    );
  }
  return { maxCalls, budgetUsd };
}
