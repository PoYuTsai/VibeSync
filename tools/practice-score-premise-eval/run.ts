// issue #283：溫度評分改前改後的對照。
//
// 同一批寫好的對話（scenarios.ts），每個玩家回合各問正式環境的評分器兩次：
//   舊題目（main 的 prompt）、新題目（多問「她有沒有出題」與「整段大概幾度」）。
// 分數照正式環境 Game 模式的順序算（查表 → 難度倍率 → 連貫性上界 → Game 放大），新題目那份另外
// 算四種：只換題目、＋第一刀（通過測試要有前提）、＋第二刀（她不舒服不給正分）、＋第三刀（整段
// 溫度當上界）。四種共用同一次模型回答，差異只來自程式。
//
// 沒量的：新手模式的獎勵閘門、貼提示保護、粗俗冒犯扣滿、冷卻（跟這三刀無關的分支）。
//
// 乾跑（不讀金鑰、不連網、不寫檔，只印次數與最壞花費）：
//   deno run --allow-read tools/practice-score-premise-eval/run.ts
// 真跑（要 Eric 當次說「跑」）：
//   deno run --allow-env --allow-read --allow-write --allow-net=<DeepSeek 的 API 網域> \
//     tools/practice-score-premise-eval/run.ts --run --confirm-paid \
//     --max-calls=<上限> --budget-usd=<上限> --tag=<名稱> [--repeats=3]
// （網域看 practice-chat/deepseek.ts 的 DEEPSEEK_ENDPOINT。這支不自己寫模型網址：呼叫走正式環境的
//   callDeepSeekWithUsage，eval-kit 的守門測試會擋檔案裡出現那個網域。）
import {
  DEEPSEEK_FLASH_PRICING,
  estimateDeepSeekCostUsd,
} from "../../supabase/functions/_shared/model_pricing.ts";
import { deepseekCostUsd } from "../../supabase/functions/practice-chat/circle_cost.ts";
import {
  callDeepSeekWithUsage,
  DEEPSEEK_MODEL,
  type DeepSeekArgs,
  DeepSeekCallError,
  type DeepSeekUsage,
} from "../../supabase/functions/practice-chat/deepseek.ts";
import {
  applyGameLearningDelta,
  evaluateGameFsm,
} from "../../supabase/functions/practice-chat/game_fsm.ts";
import {
  difficultyTuningFor,
  resolvePracticeProfile,
} from "../../supabase/functions/practice-chat/practice_persona.ts";
import {
  applyCoherenceDeltaCap,
  applyLearningClassification,
  applyPartnerStateUpdate,
  applyScorePremiseGates,
  applyTestPremise,
  buildTurnClassifierMessages,
  type LearningJudgement,
  parseTurnClassification,
  type PartnerState,
  type TurnClassification,
} from "../../supabase/functions/practice-chat/temperature.ts";
import type { PracticeTurn } from "../../supabase/functions/practice-chat/validate.ts";
import {
  claimDir,
  createJournal,
  paidRunLimits,
  redactor,
  writeAtomic,
} from "../eval-kit/mod.ts";
import { readDeepSeekKey } from "../practice-agency-eval/run_agency.ts";
import { estimateInputTokens } from "../circle-reply-sample/run.ts";
import { type Scenario, SCENARIOS } from "./scenarios.ts";

// 跟正式環境 handler.ts 的評分器同值（那三個常數沒有 export，改了要一起改）。
const JUDGE_MAX_TOKENS = 450;
const JUDGE_TEMPERATURE = 0.2;
const JUDGE_TIMEOUT_MS = 30_000;
// Eric 那一場：Game、挑戰難度、起始溫度 20。
const DIFFICULTY = "challenge" as const;
const PROFILE_ID = "practice_girl_004";
const START_HEAT = 20;
const START_FAMILIARITY = 0;

export const VARIANTS = ["main", "題目", "一刀", "兩刀", "三刀"] as const;
export type Variant = typeof VARIANTS[number];

interface ArmState {
  heat: number;
  familiarity: number;
  partner: PartnerState | null;
}

function flagValue(name: string): string | null {
  const hit = Deno.args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

function turnsUpTo(scenario: Scenario, index: number): PracticeTurn[] {
  const turns: PracticeTurn[] = [];
  if (scenario.herOpening) {
    turns.push({ role: "ai", text: scenario.herOpening });
  }
  for (let i = 0; i <= index; i++) {
    turns.push({ role: "user", text: scenario.turns[i].user });
    if (i < index) turns.push({ role: "ai", text: scenario.turns[i].her });
  }
  return turns;
}

function classifierArgs(opts: {
  apiKey: string;
  turns: PracticeTurn[];
  reply: string;
  state: ArmState;
  premise: boolean;
}): DeepSeekArgs {
  const profile = resolvePracticeProfile({
    difficulty: DIFFICULTY,
    profileId: PROFILE_ID,
  });
  return {
    apiKey: opts.apiKey,
    messages: buildTurnClassifierMessages({
      turns: opts.turns,
      profile,
      heatScore: opts.state.heat,
      familiarityScore: opts.state.familiarity,
      assistantReply: opts.reply,
      agencyEnabled: true,
      ...(opts.premise ? { premiseEnabled: true } : {}),
    }),
    maxTokens: JUDGE_MAX_TOKENS,
    temperature: JUDGE_TEMPERATURE,
    jsonMode: true,
    timeoutMs: JUDGE_TIMEOUT_MS,
  };
}

/** 照正式環境 Game 模式成功路徑的順序算一回合。 */
export function scoreTurn(opts: {
  classification: TurnClassification;
  turns: PracticeTurn[];
  state: ArmState;
  premise: boolean;
  gates: "none" | "reaction" | "all";
}): { judgement: LearningJudgement; state: ArmState; gate: string } {
  const classification = opts.premise
    ? applyTestPremise(opts.classification)
    : opts.classification;
  const base = applyLearningClassification(
    { heatScore: opts.state.heat, familiarityScore: opts.state.familiarity },
    classification,
    difficultyTuningFor(DIFFICULTY),
  );
  const { judgement: capped } = applyCoherenceDeltaCap({
    judgement: base,
    currentHeat: opts.state.heat,
    currentFamiliarity: opts.state.familiarity,
    coherence: classification.coherence ?? null,
    structural: { repeatedExactToken: false, unresolvedCount: 0 },
    sharedPastClaim: classification.sharedPastClaim,
    accommodatingSelfFact: classification.accommodatingSelfFact,
  });
  const partner = applyPartnerStateUpdate(opts.state.partner, classification);
  const game = applyGameLearningDelta({
    judgement: { ...capped, partnerState: partner },
    currentTemperature: opts.state.heat,
    currentFamiliarity: opts.state.familiarity,
    snapshot: evaluateGameFsm({
      turns: opts.turns,
      temperatureScore: opts.state.heat,
      familiarityScore: opts.state.familiarity,
      partnerMood: partner.mood,
      classification,
    }),
    protectedAppliedHint: false,
  });
  let judgement = game;
  let gate = classification !== opts.classification
    ? "test_without_premise"
    : "none";
  if (opts.gates !== "none") {
    const gated = applyScorePremiseGates({
      judgement: game,
      currentHeat: opts.state.heat,
      currentFamiliarity: opts.state.familiarity,
      classification: opts.gates === "all"
        ? classification
        : { ...classification, overallWarmth: undefined },
    });
    judgement = gated.judgement;
    if (gated.applied !== "none") gate = gated.applied;
  }
  return {
    judgement,
    gate,
    state: {
      heat: judgement.score,
      familiarity: judgement.familiarityScore,
      partner,
    },
  };
}

const VARIANT_SETUP: Record<
  Exclude<Variant, "main">,
  { premise: boolean; gates: "none" | "reaction" | "all" }
> = {
  題目: { premise: false, gates: "none" },
  一刀: { premise: true, gates: "none" },
  兩刀: { premise: true, gates: "reaction" },
  三刀: { premise: true, gates: "all" },
};

function fresh(): ArmState {
  return { heat: START_HEAT, familiarity: START_FAMILIARITY, partner: null };
}

/** `--only=S11:1,S12:2`：只量這幾個回合（前面的回合不問，分數停在起始值）。 */
function onlyFilter(): (scenarioId: string, turn: number) => boolean {
  const raw = flagValue("only");
  if (raw === null) return () => true;
  const wanted = new Set(raw.split(","));
  for (const item of wanted) {
    if (!/^S\d+:\d+$/.test(item)) throw new Error("--only 要像 S11:1,S12:2");
  }
  return (scenarioId, turn) => wanted.has(`${scenarioId}:${turn}`);
}

function plannedCalls(repeats: number): {
  calls: number;
  worstUsd: number;
} {
  let calls = 0;
  let worstUsd = 0;
  const wanted = onlyFilter();
  for (const scenario of SCENARIOS) {
    for (let i = 0; i < scenario.turns.length; i++) {
      if (!wanted(scenario.id, i + 1)) continue;
      for (const premise of [false, true]) {
        const args = classifierArgs({
          apiKey: "",
          turns: turnsUpTo(scenario, i),
          reply: scenario.turns[i].her,
          state: fresh(),
          premise,
        });
        calls += repeats;
        worstUsd += repeats * estimateDeepSeekCostUsd({
          promptCacheMissTokens: estimateInputTokens(args.messages),
          promptCacheHitTokens: 0,
          completionTokens: args.maxTokens,
        }, DEEPSEEK_FLASH_PRICING.peak);
      }
    }
  }
  return { calls, worstUsd };
}

async function main() {
  const repeats = Number(flagValue("repeats") ?? "3");
  if (!(Number.isInteger(repeats) && repeats > 0 && repeats <= 20)) {
    throw new Error("--repeats 要是 1 到 20 的整數");
  }
  const maxCallsRaw = flagValue("max-calls");
  const budgetRaw = flagValue("budget-usd");
  const limits = paidRunLimits({
    run: Deno.args.includes("--run"),
    confirmPaid: Deno.args.includes("--confirm-paid"),
    maxCalls: maxCallsRaw === null ? null : Number(maxCallsRaw),
    budgetUsd: budgetRaw === null ? null : Number(budgetRaw),
  });
  const plan = plannedCalls(repeats);
  if (limits === null) {
    console.log(
      `乾跑：${
        plan.calls / (2 * repeats)
      } 個玩家回合 × 2 種題目 × ${repeats} 次 = ${plan.calls} 次呼叫`,
    );
    console.log(
      `最壞花費（尖峰單價、輸入全沒命中快取、輸出用滿 ${JUDGE_MAX_TOKENS}）：US$${
        plan.worstUsd.toFixed(4)
      }`,
    );
    return;
  }
  const tag = flagValue("tag");
  if (!tag || !/^[a-z0-9-]+$/.test(tag)) {
    throw new Error("--tag 要是小寫英數與連字號");
  }
  const apiKey = await readDeepSeekKey();
  const outRoot = new URL("./out/", import.meta.url);
  const outDir = new URL(`./out/${tag}/`, import.meta.url);
  await claimDir(outRoot, outDir);
  let stopped = false;
  const journal = createJournal(
    new URL("calls.jsonl", outDir),
    () => {
      stopped = true;
    },
    Deno,
    redactor(apiKey),
  );
  let calls = 0;
  let spentUsd = 0;
  const tokens = { miss: 0, hit: 0, out: 0 };

  const ask = async (
    id: string,
    args: DeepSeekArgs,
    requirePremise: boolean,
  ): Promise<TurnClassification | null> => {
    const reservation = estimateDeepSeekCostUsd({
      promptCacheMissTokens: estimateInputTokens(args.messages),
      promptCacheHitTokens: 0,
      completionTokens: args.maxTokens,
    }, DEEPSEEK_FLASH_PRICING.peak);
    if (
      stopped || calls >= limits.maxCalls ||
      spentUsd + reservation > limits.budgetUsd
    ) {
      stopped = true;
      return null;
    }
    calls++;
    const calledAt = new Date();
    let raw: string | null = null;
    let usage: DeepSeekUsage | null = null;
    let error: string | null = null;
    try {
      const result = await callDeepSeekWithUsage(args);
      raw = result.text;
      usage = result.usage;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      usage = e instanceof DeepSeekCallError ? e.usage : null;
    }
    // 沒有可信用量就照預留額算，不當成沒花錢。
    spentUsd += usage ? deepseekCostUsd(usage, calledAt) : reservation;
    if (usage) {
      tokens.miss += usage.promptCacheMissTokens;
      tokens.hit += usage.promptCacheHitTokens;
      tokens.out += usage.completionTokens;
    }
    let parsed: TurnClassification | null = null;
    let parseError: string | null = null;
    if (raw !== null) {
      try {
        parsed = parseTurnClassification(raw, {
          requireImpact: true,
          requireCoherence: true,
          ...(requirePremise ? { requirePremise: true } : {}),
        });
      } catch (e) {
        parseError = e instanceof Error ? e.message : String(e);
      }
    }
    await journal.append({ id, raw, usage, error, parseError });
    return parsed;
  };

  const wanted = onlyFilter();
  const rows: Record<string, unknown>[] = [];
  for (let repeat = 1; repeat <= repeats && !stopped; repeat++) {
    for (const scenario of SCENARIOS) {
      const states = Object.fromEntries(
        VARIANTS.map((v) => [v, fresh()]),
      ) as Record<Variant, ArmState>;
      for (let i = 0; i < scenario.turns.length && !stopped; i++) {
        if (!wanted(scenario.id, i + 1)) continue;
        const turns = turnsUpTo(scenario, i);
        const reply = scenario.turns[i].her;
        const id = `${scenario.id}-t${i + 1}-r${repeat}`;
        const oldLabels = await ask(
          `${id}-main`,
          classifierArgs({
            apiKey,
            turns,
            reply,
            state: states.main,
            premise: false,
          }),
          false,
        );
        // 新題目只問一次，分數欄位（只影響關係階段那一行）用三刀那份的。
        const newLabels = await ask(
          `${id}-new`,
          classifierArgs({
            apiKey,
            turns,
            reply,
            state: states.三刀,
            premise: true,
          }),
          true,
        );
        const row: Record<string, unknown> = {
          scenario: scenario.id,
          turn: i + 1,
          repeat,
          user: scenario.turns[i].user,
          her: reply,
          expect: scenario.turns[i].expect,
          mainLabels: oldLabels,
          newLabels,
        };
        if (oldLabels) {
          const scored = scoreTurn({
            classification: oldLabels,
            turns,
            state: states.main,
            premise: false,
            gates: "none",
          });
          states.main = scored.state;
          row.main = { delta: scored.judgement.delta, heat: scored.state.heat };
        }
        if (newLabels) {
          for (const v of VARIANTS) {
            if (v === "main") continue;
            const scored = scoreTurn({
              classification: newLabels,
              turns,
              state: states[v],
              ...VARIANT_SETUP[v],
            });
            states[v] = scored.state;
            row[v] = {
              delta: scored.judgement.delta,
              heat: scored.state.heat,
              gate: scored.gate,
            };
          }
        }
        rows.push(row);
      }
    }
  }
  await journal.flush();
  await writeAtomic(
    new URL("rows.json", outDir),
    JSON.stringify(
      {
        model: DEEPSEEK_MODEL,
        difficulty: DIFFICULTY,
        repeats,
        stoppedEarly: stopped,
        calls,
        spentUsd,
        tokens,
        rows,
      },
      null,
      2,
    ),
  );
  console.log(
    `完成：${calls} 次呼叫，實際花費 US$${spentUsd.toFixed(4)}${
      stopped ? "（提早停止）" : ""
    }；結果在 out/${tag}/rows.json`,
  );
}

if (import.meta.main) await main();
