// 評測的共用呼叫程式：一次付費呼叫從頭到尾只有一條路——
//   等前一筆落盤 → 預留費用（過不了就整批停）→ 先記「要送了」→ 送出 → 照實際用量結算（沒有可信用量就留著預留額、整批停）
//   → 模型原文、停止原因、用量、耗時寫進 responses 流水 → 呼叫端解析完再記「done／failed」。
// 新的評測工具一律走這裡，不要自己再組一次：沒存原文、沒記停止原因、評審失敗安靜變成 null，這三件事各踩過不只一次
// （Dev Brain〈付費黑箱工具每次呼叫都要存模型原文與停下來的原因〉）。
import type { ModelReply } from "./anthropic.ts";
import {
  orStop,
  type PaidGate,
  permitCall,
  type SettledCall,
  unusableBreaker,
  type Usage,
} from "./paid_gate.ts";

type Append = (entry: Record<string, unknown>) => Promise<void>;

/// 一次呼叫在閘門與流水裡的紀錄。
export interface EvalCall extends SettledCall {
  model: string;
  /// HTTP 狀態；送出之後連線就失敗的停在 BLOCKED。
  status: number | "BLOCKED";
  sent: boolean;
  reservationUsd: number;
  actualUsd: number | null;
  usage: Usage | null;
  stopReason?: string | null;
}

export interface SentCall {
  readonly seq: number;
  readonly reply: ModelReply;
  readonly call: EvalCall;
  readonly ms: number;
  /// 解析完模型原文之後一定要叫：把這一筆記成 done 或 failed。usable＝原文解析得出可以用的結果；連續幾次不能用就整批停。
  /// invalidCode 是「模型有回、但內容不合格」時要記進流水的代碼。
  readonly finish: (
    outcome: { readonly usable: boolean; readonly invalidCode?: string },
  ) => Promise<void>;
}

export interface EvalCallerDeps {
  readonly gate: PaidGate;
  /// 送出紀錄的流水（requests.jsonl）。
  readonly requests: { append: Append };
  /// 回覆原文的流水（responses.jsonl）。
  readonly responses: { append: Append; flush: () => Promise<void> };
  /// 真的送出去的那一步（正式跑用 callAnthropic，測試換假的）。
  readonly send: (body: Record<string, unknown>) => Promise<ModelReply>;
  readonly now?: () => number;
  /// 連續幾次不能用就整批停；預設 3。
  readonly unusableLimit?: number;
}

export function createEvalCaller(deps: EvalCallerDeps) {
  const now = deps.now ?? (() => performance.now());
  const breaker = unusableBreaker(deps.unusableLimit);
  return {
    stopped: () => deps.gate.stopped(),
    /// 送一次。閘門不放行（到上限、已經整批停、流水寫不進去）回 null，什麼都沒送。
    call: async (args: {
      /// 這一筆在流水裡的名字（卡片編號、題號）。
      readonly id: string;
      readonly model: string;
      readonly body: Record<string, unknown>;
      /// 提示詞字數（預留費用用）。
      readonly chars: number;
      /// 這次請求的 max_tokens（預留費用用）。
      readonly maxTokens: number;
      /// 要跟著「要送了」那一筆一起記的欄位（例如請求的雜湊）。
      readonly entry?: Readonly<Record<string, unknown>>;
    }): Promise<SentCall | null> => {
      const held = await permitCall(deps.gate, {
        requests: deps.requests,
        responses: deps.responses,
      }, {
        chars: args.chars,
        maxTokens: args.maxTokens,
        entry: { id: args.id, ...args.entry },
      });
      if (!held) return null;
      const call: EvalCall = {
        model: args.model,
        status: "BLOCKED",
        sent: true,
        reservationUsd: held.reservation,
        actualUsd: null,
        usage: null,
      };
      const started = now();
      // send 本身不該丟錯；萬一丟了，整批停、記下 failed，再往外丟。
      const reply = await orStop(
        deps.gate,
        deps.requests,
        { seq: held.seq, id: args.id },
        () => deps.send(args.body),
      );
      const ms = now() - started;
      call.status = reply.status;
      call.stopReason = reply.stopReason;
      // 有可信的用量就照實結算，沒有就保留預留額、整批停。
      deps.gate.settle(call, held.reservation, args.chars, reply.usage);
      if (reply.error !== null) deps.gate.stop();
      await deps.responses.append({
        seq: held.seq,
        id: args.id,
        model: args.model,
        status: reply.status,
        stopReason: reply.stopReason,
        usage: reply.usage,
        ms,
        text: reply.raw,
      });
      return {
        seq: held.seq,
        reply,
        call,
        ms,
        finish: async ({ usable, invalidCode }) => {
          await deps.requests.append({
            seq: held.seq,
            id: args.id,
            phase: reply.error === null ? "done" : "failed",
            status: reply.status,
            ...(reply.error === null ? {} : { error: reply.error }),
            ...(reply.error === null && !usable && invalidCode
              ? { check: invalidCode }
              : {}),
            actualUsd: call.actualUsd,
          });
          if (reply.error === null && breaker(usable)) deps.gate.stop();
        },
      };
    },
  };
}

export type EvalCaller = ReturnType<typeof createEvalCaller>;
