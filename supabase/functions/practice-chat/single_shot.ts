// 單發生成引擎：Sonnet 5 一發 → 敗了立即補發 Haiku 4.5，不 repair 不重試同模型。
// 只負責 failover 與死線夾擠；產品守門全在呼叫端注入的 validate 裡。
import type { ChatMessage } from "./prompt.ts";
import type { ClaudeArgs, ClaudeUsage } from "./claude.ts";

export type SingleShotClaudeCaller = (args: ClaudeArgs) => Promise<string>;

export interface SingleShotAttemptFailure {
  model: string;
  code: string; // "claude_timeout" | "claude_http_5xx" | "gate:<reason>" | "deadline_exhausted" | ...
  durationMs: number;
  /**
   * gate 打回的候選原文（截斷），供 ai_logs.response_body 診斷 TP/FP
   * （2026-07-23 真機 gh6 觀測缺口）。只有 gate 失敗帶；transport 失敗
   * 沒有候選。錯誤 message 仍只准機器碼，raw 絕不進 message/stack。
   */
  raw?: string;
}

const REJECTED_RAW_MAX_LENGTH = 4000;

export interface SingleShotArgs<T> {
  callClaude: SingleShotClaudeCaller;
  apiKey: string;
  messages: ChatMessage[];
  forcedTool: {
    name: string;
    description?: string;
    inputSchema: Record<string, unknown>;
  };
  maxTokens: number;
  /** 沿用各產品線既有溫度（hint 0.45／debrief 0.5）；Sonnet 5 路徑由 callClaude 自行忽略。 */
  temperature: number;
  perCallTimeoutMs: number;
  /** 請求絕對死線（epoch ms）。 */
  deadlineAtMs: number;
  /** 注入時鐘（測死線夾擠用）。 */
  now: () => number;
  /** [第一發, 第二發] = [Sonnet, Haiku]。 */
  models: [string, string];
  /** 丟 Error = gate 不過（含 parser／守門）。錯誤 message 只能是代碼，不得含候選原文。 */
  validate: (raw: string, model: string) => T;
  /**
   * Phase 5 WP2 成本保險絲：每一次 provider 真的回報 usage 時響一次（含
   * 之後被 gate 打回的那一發——那些 token 也真的付了）。`model` 帶回去讓
   * 呼叫端挑對單價（Sonnet 5 ／ Haiku 4.5）。
   *
   * **省略時完全不掛**：`callClaude` 收到的參數物件連 `onUsage` 這個 key 都
   * 不會有，所以保險絲旗標未設時這條路徑逐位元組與接線前相同。
   */
  onUsage?: (usage: ClaudeUsage, model: string) => void;
  /**
   * system 的快取前綴，原樣交給每一發的 `callClaude`（#168 主審第 2 輪必修 2）。提示放了
   * fresh 的私訊引用時，system 最後多一則「這一輪例外」；帶這一格，前面那段照舊掛快取、
   * 跟一般提示共用，例外那則不進快取。
   *
   * **省略時完全不掛**：`callClaude` 收到的參數物件連 `systemCachePrefix` 這個 key 都不會
   * 有，request 逐位元組與接線前相同。
   */
  systemCachePrefix?: string;
}

export interface SingleShotOutcome<T> {
  result: T;
  model: string;
  /** 成功那一發的耗時（telemetry 用）。 */
  durationMs: number;
  attemptFailures: SingleShotAttemptFailure[];
}

export class SingleShotExhaustedError extends Error {
  attemptFailures: SingleShotAttemptFailure[];
  constructor(attemptFailures: SingleShotAttemptFailure[]) {
    super("single_shot_exhausted");
    this.name = "SingleShotExhaustedError";
    this.attemptFailures = attemptFailures;
  }
}

/** 單發逾時要比剩餘時間少留多少（回傳與落帳的緩衝）。聊天的重寫那一發也用這一個。 */
export const DEADLINE_SAFETY_MARGIN_MS = 1_000;
/** 剩不到這麼多就不再打一發。聊天的重寫那一發也用這一個。 */
export const MIN_ATTEMPT_BUDGET_MS = 3_000;

/**
 * 叫模型之前，還能再等選配的資料（例如生活圈私訊引用）多久（PR-9b 主審第 1 輪 P2）：
 * 每一發都留滿 `perCallTimeoutMs`，再加上 runSingleShot 自己留的安全邊際，多出來的
 * 才可以等。所以等完再叫模型，就算每一發都用滿逾時才失敗，每一發仍拿得到完整的單發
 * 逾時（不算發與發之間幾毫秒的處理時間）。回 0 代表一刻都不能等；已經查完的結果還是
 * 可以用（不用等）。
 */
export function spareWaitBeforeSingleShotMs(opts: {
  deadlineAtMs: number;
  nowMs: number;
  perCallTimeoutMs: number;
  /** 最多幾發（`models` 的長度）。 */
  attempts: number;
}): number {
  return Math.max(
    0,
    opts.deadlineAtMs - opts.nowMs -
      opts.attempts * opts.perCallTimeoutMs - DEADLINE_SAFETY_MARGIN_MS,
  );
}

export async function runSingleShot<T>(
  args: SingleShotArgs<T>,
): Promise<SingleShotOutcome<T>> {
  const attemptFailures: SingleShotAttemptFailure[] = [];

  for (const model of args.models) {
    const startedAt = args.now();
    const remainingMs = args.deadlineAtMs - startedAt;
    if (remainingMs < MIN_ATTEMPT_BUDGET_MS) {
      attemptFailures.push({
        model,
        code: "deadline_exhausted",
        durationMs: 0,
      });
      continue;
    }
    const timeoutMs = Math.min(
      args.perCallTimeoutMs,
      remainingMs - DEADLINE_SAFETY_MARGIN_MS,
    );
    try {
      const raw = await args.callClaude({
        apiKey: args.apiKey,
        model,
        messages: args.messages,
        maxTokens: args.maxTokens,
        temperature: args.temperature,
        timeoutMs,
        forcedTool: args.forcedTool,
        ...(args.onUsage
          ? { onUsage: (usage: ClaudeUsage) => args.onUsage!(usage, model) }
          : {}),
        ...(args.systemCachePrefix !== undefined
          ? { systemCachePrefix: args.systemCachePrefix }
          : {}),
      });
      let result: T;
      try {
        result = args.validate(raw, model);
      } catch (gateError) {
        // gate 不過＝該發判敗。代碼照舊；候選原文截斷保留在 raw 欄
        // 供失敗觀測（不再一律丟棄——2026-07-23 拍板）。
        attemptFailures.push({
          model,
          code: gateError instanceof Error && gateError.message
            ? gateError.message
            : "gate:unknown",
          durationMs: args.now() - startedAt,
          raw: raw.slice(0, REJECTED_RAW_MAX_LENGTH),
        });
        continue;
      }
      return {
        result,
        model,
        durationMs: args.now() - startedAt,
        attemptFailures,
      };
    } catch (error) {
      attemptFailures.push({
        model,
        code: error instanceof Error && error.message
          ? error.message
          : "claude_unknown_error",
        durationMs: args.now() - startedAt,
      });
    }
  }

  throw new SingleShotExhaustedError(attemptFailures);
}
