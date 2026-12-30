// 練習室難度 bakeoff（上線 gate 工具）。
//
// 目的：難度(easy/normal/challenge) × 腳本(bad_interrogator/average/high_quality/
// low_signal_polite) × runs 全跑一輪，量測「同一難度設定在不同使用者輸入下」的
// AI 回覆長度、句點/敷衍占比、溫度軌跡、debrief dateChance 分佈，作為難度重設計
// 上線前的量化 gate。
//
// 重要：直接 import practice-chat 的真管線模組（resolvePracticeProfile／buildChatMessages／
// buildDebriefMessages／buildTurnClassifierMessages／parseTurnClassification／
// applyLearningClassification／difficultyTuningFor／parseDebriefCard／callDeepSeek），
// 絕不自造 prompt 或分類邏輯——這樣量到的才是真的會上線的行為，不是這支工具自己腦補的行為。
//
// 模型供應商（Eric 2026-07-06 拍板）：
// - 預設 provider = DeepSeek（deepseek-flash），與 practice-chat 正式環境一模一樣：
//   重用 supabase/functions/practice-chat/deepseek.ts 的 callDeepSeek＋DEEPSEEK_MODEL，
//   呼叫形狀（jsonMode／maxTokens／temperature／timeout）照 handler.ts 現用值。
//   key 讀 env DEEPSEEK_API_KEY。正式 gate 只認 DeepSeek 結果。
// - --provider=claude 保留 Claude 路徑（CLAUDE_API_KEY + claude-sonnet-4-6）純作交叉
//   參考，不作 gate 依據。

import {
  DEFAULT_PROFILE_ID,
  difficultyTuningFor,
  isPracticeDifficulty,
  type PracticeDifficulty,
  type PracticeProfile,
  resolvePracticeProfile,
} from "../../supabase/functions/practice-chat/practice_persona.ts";
import {
  buildChatMessages,
  buildDebriefMessages,
  type ChatMessage,
} from "../../supabase/functions/practice-chat/prompt.ts";
import {
  applyChallengeRewardGate,
  applyLearningClassification,
  applyPartnerStateUpdate,
  applyScorePremiseGates,
  applyTestPremise,
  beginnerRewardGateActive,
  buildTurnClassifierMessages,
  type HeatScoringOptions,
  parseTurnClassification,
  type PartnerState,
  type TurnClassification,
  withHeatPace,
} from "../../supabase/functions/practice-chat/temperature.ts";
import {
  pressesRefusedTopic,
  withRefusalRespected,
  withRefusedTopicPressed,
} from "../../supabase/functions/practice-chat/heat_response.ts";
import {
  coversSession,
  interviewStretches,
} from "../../supabase/functions/practice-chat/stagnation.ts";
import {
  type AcquaintanceOrigin,
  buildAcquaintanceOrigin,
} from "../../supabase/functions/practice-chat/acquaintance_origin.ts";
import {
  buildPracticeSceneContext,
  type PracticeSceneContext,
} from "../../supabase/functions/practice-chat/life_schedule.ts";
import {
  type TaipeiTimeContext,
  taipeiTimeContextFor,
} from "../../supabase/functions/practice-chat/time_context.ts";
import {
  herRecentMomentsPrompt,
  type MomentMemoryPost,
} from "../../supabase/functions/practice-chat/moments_memory.ts";
import {
  type DebriefCard,
  parseDebriefCard,
} from "../../supabase/functions/practice-chat/debrief_card.ts";
import {
  callDeepSeek,
  DEEPSEEK_MODEL,
} from "../../supabase/functions/practice-chat/deepseek.ts";
import type { PracticeTurn } from "../../supabase/functions/practice-chat/validate.ts";
import {
  applyGameLearningDelta,
  evaluateGameFsm,
  evaluateGameFsmForLedger,
} from "../../supabase/functions/practice-chat/game_fsm.ts";
import {
  buildNextGameState,
  type PersistedGameState,
} from "../../supabase/functions/practice-chat/game_state.ts";
import { isScriptId, SCRIPT_IDS, type ScriptId, SCRIPTS } from "./scripts.ts";

// 三種練習模式都可量測（PR 3 round 2 審查要求）：
// - beginner＝原本的溫度管線（分類→難度倍率→新手獎勵閘門→回灌 prompt）
// - game＝全套 FSM：分數走 applyGameLearningDelta，gameState 逐輪
//   buildNextGameState 演進並回灌 prompt（對齊 handler.ts:4331-4352）
// - standard＝production 不跑分類器、不帶 practiceMode key、無分數；本工具
//   仍呼叫分類器**純作量測**（冷度／partnerMood 觀測），絕不回灌 prompt
export type BakeoffPracticeMode = "standard" | "beginner" | "game";

// ── 模型呼叫常數（照 supabase/functions/practice-chat/handler.ts 現用值抄錄；
//    handler.ts 未 export 這些 const，這裡只能複製同一組數值，改 handler 記得同步）──
const CHAT_MAX_TOKENS = 200;
const CHAT_TEMPERATURE = 0.9;
const CHAT_GENERATION_ATTEMPTS = 2;
const DEBRIEF_MAX_TOKENS = 800;
const DEBRIEF_TEMPERATURE = 0.5;
const DEBRIEF_GENERATION_ATTEMPTS = 2;
const TEMPERATURE_JUDGE_MAX_TOKENS = 450;
const TEMPERATURE_JUDGE_TEMPERATURE = 0.2;
const MODEL_TIMEOUT_MS = 30000; // = handler DEEPSEEK_TIMEOUT_MS

// 參考用 Claude 路徑（--provider=claude；非 gate）。
const CLAUDE_MODEL = "claude-sonnet-4-6";
const CLAUDE_ENDPOINT = "https://api.anthropic.com/v1/messages";

const PERFUNCTORY_PATTERN = /^(喔+|嗯+|還好|哈哈+|是喔|喔喔)[。.!?～~]?$/;

// ── provider 抽象 ────────────────────────────────────────────────────────
type Provider = "deepseek" | "claude";

interface ModelCallArgs {
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  jsonMode?: boolean;
  timeoutMs: number;
}

type ModelCaller = (args: ModelCallArgs) => Promise<string>;

function modelLabelFor(provider: Provider): string {
  return provider === "deepseek"
    ? `DeepSeek（${DEEPSEEK_MODEL}，prod 同款，正式 gate 依據）`
    : `Claude（${CLAUDE_MODEL}，僅供交叉參考，不作 gate 依據）`;
}

function envKeyNameFor(provider: Provider): string {
  return provider === "deepseek" ? "DEEPSEEK_API_KEY" : "CLAUDE_API_KEY";
}

function makeModelCaller(provider: Provider, apiKey: string): ModelCaller {
  if (provider === "deepseek") {
    // 與 handler 完全同一個 callDeepSeek（同 endpoint/model/jsonMode 形狀）。
    return (args) =>
      callDeepSeek({
        apiKey,
        messages: args.messages,
        maxTokens: args.maxTokens,
        temperature: args.temperature,
        jsonMode: args.jsonMode,
        timeoutMs: args.timeoutMs,
      });
  }
  return (args) => callClaude({ apiKey, ...args });
}

// ── Claude 呼叫（參考路徑；全域律：外部 API 必 try-catch、錯誤訊息不得 minified）──
async function callClaude(
  args: ModelCallArgs & { apiKey: string },
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), args.timeoutMs);
  try {
    const system = args.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const conversation = args.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));
    if (conversation.length === 0) {
      throw new Error(
        "bakeoff_claude_empty_conversation: messages 陣列扣掉 system 之後沒有任何 user/assistant 訊息",
      );
    }

    // Anthropic API 無 jsonMode 參數；prompt 本身已要求只輸出 JSON，此處直接忽略。
    const res = await fetch(CLAUDE_ENDPOINT, {
      method: "POST",
      headers: {
        "x-api-key": args.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: args.maxTokens,
        temperature: args.temperature,
        system: system.length > 0 ? system : undefined,
        messages: conversation,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "(讀取 response body 失敗)");
      throw new Error(
        `bakeoff_claude_http_${res.status}: ${body.slice(0, 500)}`,
      );
    }

    const json = await res.json();
    const text = json?.content?.[0]?.text;
    if (typeof text !== "string" || text.trim().length === 0) {
      throw new Error(
        `bakeoff_claude_empty_content: response=${
          JSON.stringify(json).slice(0, 500)
        }`,
      );
    }
    return text.trim();
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error(
        `bakeoff_claude_timeout: 超過 ${args.timeoutMs}ms 未回應`,
      );
    }
    throw e instanceof Error
      ? e
      : new Error(`bakeoff_claude_unknown_error: ${String(e)}`);
  } finally {
    clearTimeout(timeout);
  }
}

async function withRetry<T>(
  fn: () => Promise<T>,
  attempts: number,
  label: string,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      console.error(
        `[bakeoff] ${label} 第 ${attempt}/${attempts} 次嘗試失敗：${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`bakeoff_retry_exhausted(${label}): ${String(lastError)}`);
}

function strippedLength(text: string): number {
  return text.replace(/\s+/g, "").length;
}

function isPerfunctoryReply(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  if (strippedLength(trimmed) <= 10) return true;
  return PERFUNCTORY_PATTERN.test(trimmed);
}

// ── 固定 full-context fixture（無個資；與 production 注入形狀一致）─────────
//
// production（handler.ts）在 buildChatMessages／buildDebriefMessages 之外
// 還注入：認識管道、台北時間、生活情境、記憶摘要、朋友圈貼文。bakeoff 若
// 少了這些，量不到「後加 prompt 蓋掉難度」（D3）。這裡用固定 seed／固定日期
// 產生一份 deterministic fixture，三難度共用同一份，差異只剩難度本身。
export const BAKEOFF_FIXED_NOW = new Date("2026-08-28T20:30:00+08:00");
export const BAKEOFF_THREAD_ID = "bakeoff-fixed-thread";
export const BAKEOFF_MEMORY_SUMMARY =
  "上次聊到她剛換新工作、正在適應早起通勤；你們都喜歡巷口那間老咖啡店。";
export const BAKEOFF_MOMENT_BODY =
  "今天路過巷口那間老咖啡店，招牌拿鐵還是一樣好喝";

export type ContextMode = "minimal" | "full";

export interface BakeoffContextFixture {
  timeContext: TaipeiTimeContext;
  sceneContext: PracticeSceneContext;
  acquaintanceOrigin: AcquaintanceOrigin;
  memorySummary: string;
  herRecentMomentsBlock: string;
  /** Phase 3.5：分類器要吃原始貼文，不是渲染後的 prompt 段。 */
  herRecentMoments: MomentMemoryPost[];
}

export function buildBakeoffContextFixture(
  profile: PracticeProfile,
): BakeoffContextFixture {
  const timeContext = taipeiTimeContextFor(BAKEOFF_FIXED_NOW);
  const posts: MomentMemoryPost[] = [
    {
      postDate: timeContext.isoDate,
      dayPart: timeContext.dayPart,
      body: BAKEOFF_MOMENT_BODY,
    },
  ];
  return {
    timeContext,
    sceneContext: buildPracticeSceneContext({
      profile,
      time: timeContext,
      visiblePracticeThreadId: BAKEOFF_THREAD_ID,
    }),
    acquaintanceOrigin: buildAcquaintanceOrigin({
      profile,
      threadId: BAKEOFF_THREAD_ID,
    }),
    memorySummary: BAKEOFF_MEMORY_SUMMARY,
    herRecentMomentsBlock: herRecentMomentsPrompt(posts),
    herRecentMoments: posts,
  };
}

// ── 單輪紀錄／單場紀錄 ────────────────────────────────────────────────────
export interface TurnRecord {
  roundIndex: number;
  userText: string;
  aiReply: string;
  replyLength: number;
  isPerfunctory: boolean;
  // standard 模式的 classification 是量測用觀測值（production 不跑分類器）
  classification: TurnClassification;
  // 分數欄位在 standard 模式一律 null（production 無分數系統）
  temperatureBefore: number | null;
  familiarityBefore: number | null;
  temperatureAfter: number | null;
  familiarityAfter: number | null;
  heatDelta: number | null;
  familiarityDelta: number | null;
  partnerMood: string;
  promptChars: number;
  // 新手獎勵閘門（PR 2；PR #88 擴到 normal；ADR #59 起新手三種難度全套）：閘門
  // 適用的輪次填是否真被夾到 0；不適用的輪次（Game、standard）維持 null。
  // 欄位名沿用舊名，讓新舊 raw.json 可以直接對照。
  challengeGateApplied: boolean | null;
}

export interface RunRecord {
  practiceMode: BakeoffPracticeMode;
  difficulty: PracticeDifficulty;
  scriptId: ScriptId;
  runIndex: number;
  contextMode: ContextMode;
  turns: TurnRecord[];
  debrief: DebriefCard | null;
  debriefError?: string;
  finalTemperature: number | null;
  finalFamiliarity: number | null;
  sessionError?: string;
}

export async function runOneSession(args: {
  callModel: ModelCaller;
  difficulty: PracticeDifficulty;
  scriptId: ScriptId;
  runIndex: number;
  profileId: string;
  contextMode: ContextMode;
  practiceMode?: BakeoffPracticeMode;
  /**
   * 照 `PRACTICE_HEAT_SCORING` 開著時的規則算分（升溫改版 PR 1、3、6：Game 的鎖看整場、
   * 沒接住最多 0 分、不想講不扣分、越熱越難升）。省略＝關，跟今天一樣。
   */
  heatScoring?: boolean;
  /** 照 `PRACTICE_SCORE_PREMISE_GATE` 開著時的規則：判定多問兩題、最後多兩道擋加分。省略＝關。 */
  scorePremiseGate?: boolean;
}): Promise<RunRecord> {
  const practiceMode = args.practiceMode ?? "beginner";
  const assistedMode = practiceMode !== "standard";
  // 兩個開關都只管有分數的模式；一般模式沒有分數，帶了也沒有作用。
  const heatScoring = assistedMode && args.heatScoring === true;
  const scorePremiseGate = assistedMode && args.scorePremiseGate === true;
  const scoringOptions: HeatScoringOptions = heatScoring ? { heatScoring } : {};
  const profile = resolvePracticeProfile({
    difficulty: args.difficulty,
    profileId: args.profileId,
  });
  const tuning = difficultyTuningFor(profile.difficulty);
  let temperature = tuning.startTemperature;
  let familiarity = 0;
  let partnerState: PartnerState | null = null;
  // game 模式的持久狀態（handler.ts 由 ledger 讀寫；首場首輪為 null）
  let gameState: PersistedGameState | null = null;
  const fixture = args.contextMode === "full"
    ? buildBakeoffContextFixture(profile)
    : null;
  // chat 與 debrief 的 production 注入形狀不同：debrief 不帶朋友圈貼文區塊。
  const chatContext = fixture
    ? {
      sceneContext: fixture.sceneContext,
      acquaintanceOrigin: fixture.acquaintanceOrigin,
      memorySummary: fixture.memorySummary,
      timeContext: fixture.timeContext,
      herRecentMomentsBlock: fixture.herRecentMomentsBlock,
    }
    : {};
  const debriefContext = fixture
    ? {
      sceneContext: fixture.sceneContext,
      acquaintanceOrigin: fixture.acquaintanceOrigin,
      memorySummary: fixture.memorySummary,
      timeContext: fixture.timeContext,
    }
    : {};
  const turns: PracticeTurn[] = [];
  const turnRecords: TurnRecord[] = [];
  const userMessages = SCRIPTS[args.scriptId];

  for (let i = 0; i < userMessages.length; i++) {
    const userText = userMessages[i];
    turns.push({ role: "user", text: userText });
    const temperatureBefore = temperature;
    const familiarityBefore = familiarity;
    // 這一場他說了幾則（含這一則）；跟 handler 的 `sessionTurns` 同一個數字。
    const gameFsmOptions = heatScoring
      ? { heatScoring, sessionTurns: i + 1 }
      : {};

    // 對齊 handler.ts:4200-4225 的兩種注入形狀：assisted（beginner/game）帶
    // practiceMode＋分數＋（game）gameState；standard 完全不帶 practiceMode
    // key 與分數，partnerState 維持 null（無分類器可累積，同 production）。
    const chatMessages = assistedMode
      ? buildChatMessages(turns, profile, {
        practiceMode,
        temperatureScore: temperature,
        familiarityScore: familiarity,
        partnerState,
        ...(practiceMode === "game" ? { gameState } : {}),
        ...gameFsmOptions,
        ...chatContext,
      })
      : buildChatMessages(turns, profile, {
        partnerState: null,
        ...chatContext,
      });
    const promptChars = chatMessages.reduce(
      (sum, m) => sum + m.content.length,
      0,
    );

    const reply = await withRetry(
      () =>
        args.callModel({
          messages: chatMessages,
          maxTokens: CHAT_MAX_TOKENS,
          temperature: CHAT_TEMPERATURE,
          timeoutMs: MODEL_TIMEOUT_MS,
        }),
      CHAT_GENERATION_ATTEMPTS,
      `${args.difficulty}/${args.scriptId}/run${args.runIndex}/round${
        i + 1
      } chat`,
    );

    // 她剛說不想講、他緊接著又問：程式自己看得出來（這個工具沒有套用提示）。
    const pressedRefusedTopic = heatScoring && pressesRefusedTopic(turns);
    // 分類發生在取得回覆**之後**、且帶 assistantReply＝剛生成的女孩回覆——
    // 對齊 handler.ts 的真實呼叫形狀（分類器看得到她這一輪說了什麼）。
    const classification = await withRetry(
      async () => {
        const raw = await args.callModel({
          messages: buildTurnClassifierMessages({
            turns,
            profile,
            heatScore: temperature,
            familiarityScore: familiarity,
            assistantReply: reply,
            ...(scorePremiseGate ? { premiseEnabled: true } : {}),
          }),
          maxTokens: TEMPERATURE_JUDGE_MAX_TOKENS,
          temperature: TEMPERATURE_JUDGE_TEMPERATURE,
          jsonMode: true,
          timeoutMs: MODEL_TIMEOUT_MS,
        });
        const judged = parseTurnClassification(
          raw,
          scorePremiseGate ? { requirePremise: true } : {},
        );
        // 對齊 handler.ts：不想講、有急事的那一句不扣分；她不想講他又問，至少算太急。
        return heatScoring
          ? withRefusedTopicPressed(
            withRefusalRespected(judged, turns),
            turns,
            pressedRefusedTopic,
          )
          : judged;
      },
      CHAT_GENERATION_ATTEMPTS,
      `${args.difficulty}/${args.scriptId}/run${args.runIndex}/round${
        i + 1
      } classify`,
    );

    // partner state 逐輪累積——handler.ts 在 protectedJudgementForSnapshot
    // 內先更新 partner state 再進 game delta，這裡維持同一順序。standard
    // 的 partner state 只作觀測、不回灌（上面 chat 注入永遠給 null）。
    const nextPartnerState = applyPartnerStateUpdate(
      partnerState,
      classification,
    );

    // 她沒出題就沒有「通過測試」：查表之前先把 passed 當成 none（issue #283 第一刀）。
    const scored = scorePremiseGate
      ? applyTestPremise(classification)
      : classification;
    const rawJudgement = applyLearningClassification(
      { heatScore: temperature, familiarityScore: familiarity },
      scored,
      tuning,
      scoringOptions,
    );
    // 新手獎勵閘門：適用範圍與 handler.ts 同一支 beginnerRewardGateActive
    // （新手三種難度全套、不看熱度；Game 有自己的閘門）。
    const rewardGateActive = beginnerRewardGateActive({ practiceMode });
    const gated = rewardGateActive
      ? applyChallengeRewardGate({
        judgement: rawJudgement,
        currentHeat: temperature,
        currentFamiliarity: familiarity,
        classification: scored,
      })
      : rawJudgement;
    // game 分數走 applyGameLearningDelta（對齊 handler.ts applyGameLearningIfNeeded）
    const amplified = practiceMode === "game"
      ? applyGameLearningDelta({
        judgement: gated,
        currentTemperature: temperature,
        currentFamiliarity: familiarity,
        snapshot: evaluateGameFsm({
          turns,
          temperatureScore: temperature,
          familiarityScore: familiarity,
          // 她才說不想講就被追問：算分時當她已經在防備（同 handler.ts）。
          partnerMood:
            pressedRefusedTopic && nextPartnerState.mood !== "annoyed"
              ? "guarded"
              : nextPartnerState.mood,
          classification: scored,
          // 開口約不算進熟悉度的倍率（只有計分這一次）。
          ...(heatScoring ? { ...gameFsmOptions, ignoreHisInvite: true } : {}),
        }),
        protectedAppliedHint: false,
        ...(heatScoring ? { heatScoring } : {}),
      })
      : gated;
    // 越熱越難升：新手與 Game 都走，接在 Game 的放大後面。
    const paced = heatScoring
      ? withHeatPace(
        amplified,
        temperature,
        practiceMode === "game"
          ? { currentFamiliarity: familiarity }
          : undefined,
      )
      : amplified;
    // issue #283 第二、三刀接在最後：她還在防備不加分、整段的上限。只夾正分。
    const judgement = scorePremiseGate
      ? applyScorePremiseGates({
        judgement: paced,
        currentHeat: temperature,
        currentFamiliarity: familiarity,
        classification: scored,
      }).judgement
      : paced;
    if (practiceMode === "game") {
      // 對齊 handler.ts:4331-4352：ledger 快照必須走 ForLedger 版並吃
      // 判定後分數，再 buildNextGameState 演進到下一輪。
      gameState = buildNextGameState({
        previous: gameState,
        snapshot: evaluateGameFsmForLedger({
          turns,
          temperatureScore: judgement.score,
          familiarityScore: judgement.familiarityScore,
          partnerMood: nextPartnerState.mood,
          classification: scored,
          ...gameFsmOptions,
        }),
        now: new Date(),
        ...(heatScoring
          ? {
            interviewStretches: interviewStretches(turns, i + 1),
            ...(coversSession(turns, i + 1)
              ? { interviewStretchesWhole: true }
              : {}),
          }
          : {}),
      });
    }
    partnerState = nextPartnerState;

    turns.push({ role: "ai", text: reply });

    turnRecords.push({
      roundIndex: i + 1,
      userText,
      aiReply: reply,
      replyLength: strippedLength(reply),
      isPerfunctory: isPerfunctoryReply(reply),
      classification,
      temperatureBefore: assistedMode ? temperatureBefore : null,
      familiarityBefore: assistedMode ? familiarityBefore : null,
      temperatureAfter: assistedMode ? judgement.score : null,
      familiarityAfter: assistedMode ? judgement.familiarityScore : null,
      heatDelta: assistedMode ? judgement.delta : null,
      familiarityDelta: assistedMode ? judgement.familiarityDelta : null,
      partnerMood: partnerState.mood,
      promptChars,
      // 用 delta 值比對而非物件 identity：純函式未來若改回傳等值 clone，
      // identity 比對會誤報 true（Codex 審 P2）。
      challengeGateApplied: rewardGateActive
        ? gated.delta !== rawJudgement.delta ||
          gated.familiarityDelta !== rawJudgement.familiarityDelta
        : null,
    });

    if (assistedMode) {
      temperature = judgement.score;
      familiarity = judgement.familiarityScore;
    }
  }

  let debrief: DebriefCard | null = null;
  let debriefError: string | undefined;
  try {
    // parse 放在重試內＝鏡像 handler.ts 的 debrief 迴圈（截斷 JSON 也要重試）
    debrief = await withRetry(
      async () => {
        const raw = await args.callModel({
          messages: buildDebriefMessages(turns, profile, {
            practiceMode,
            ...(assistedMode
              ? {
                temperatureScore: temperature,
                familiarityScore: familiarity,
                partnerState,
              }
              : {}),
            ...(practiceMode === "game" ? { gameState } : {}),
            ...(heatScoring
              ? { heatScoring, sessionTurns: userMessages.length }
              : {}),
            ...debriefContext,
          }),
          maxTokens: DEBRIEF_MAX_TOKENS,
          temperature: DEBRIEF_TEMPERATURE,
          jsonMode: true,
          timeoutMs: MODEL_TIMEOUT_MS,
        });
        return parseDebriefCard(raw);
      },
      DEBRIEF_GENERATION_ATTEMPTS,
      `${args.difficulty}/${args.scriptId}/run${args.runIndex} debrief`,
    );
  } catch (e) {
    debriefError = e instanceof Error ? e.message : String(e);
    console.error(`[bakeoff] debrief 失敗（不中斷整場）：${debriefError}`);
  }

  return {
    practiceMode,
    difficulty: args.difficulty,
    scriptId: args.scriptId,
    runIndex: args.runIndex,
    contextMode: args.contextMode,
    turns: turnRecords,
    debrief,
    debriefError,
    finalTemperature: assistedMode ? temperature : null,
    finalFamiliarity: assistedMode ? familiarity : null,
  };
}

// 預設 outDir 相對於這支腳本自己的目錄，絕不是相對 cwd——
// 否則從 repo 根目錄執行會把報告寫進 repo 根目錄的 out/（未被 gitignore，有被誤 commit 的風險）。
// 只有明確帶 --out 才維持舊語意（相對使用者執行時的 cwd）。
const DEFAULT_OUT_DIR = new URL(".", import.meta.url).pathname + "out";

// ── CLI 參數 ────────────────────────────────────────────────────────────
interface CliOptions {
  provider: Provider;
  runs: number;
  scripts: ScriptId[];
  difficulties: PracticeDifficulty[];
  modes: BakeoffPracticeMode[];
  outDir: string;
  profileId: string;
  contextMode: ContextMode;
  /** `--heatScoring=on`：照 PRACTICE_HEAT_SCORING 開著時的規則算分。預設 off。 */
  heatScoring: boolean;
  /** `--scorePremiseGate=on`：照 PRACTICE_SCORE_PREMISE_GATE 開著時的規則。預設 off。 */
  scorePremiseGate: boolean;
}

export function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    provider: "deepseek",
    runs: 2,
    scripts: [...SCRIPT_IDS],
    difficulties: ["easy", "normal", "challenge"],
    // 預設只跑 beginner（維持舊行為與舊報表可比性）；standard/game 顯式帶入
    modes: ["beginner"],
    outDir: DEFAULT_OUT_DIR,
    profileId: DEFAULT_PROFILE_ID,
    // 預設 full＝production 同款注入形狀。minimal 只排除五個 context 區塊
    // （認識管道／時間／情境／記憶／貼文）作對照；分類時序、assistantReply、
    // partner state 累積是保真修復，兩種模式都生效，minimal 不是舊版工具的行為。
    contextMode: "full",
    heatScoring: false,
    scorePremiseGate: false,
  };

  for (const arg of argv) {
    const eq = arg.indexOf("=");
    if (!arg.startsWith("--") || eq < 0) {
      throw new Error(
        `bakeoff_invalid_cli_arg: "${arg}"（格式必須是 --key=value，例如 --runs=1）`,
      );
    }
    const key = arg.slice(2, eq);
    const value = arg.slice(eq + 1);
    switch (key) {
      case "provider": {
        if (value !== "deepseek" && value !== "claude") {
          throw new Error(
            `bakeoff_invalid_provider: "${value}"（合法值：deepseek（預設，prod 同款）、claude（參考用））`,
          );
        }
        opts.provider = value;
        break;
      }
      case "runs": {
        const n = Number.parseInt(value, 10);
        if (!Number.isInteger(n) || n < 1) {
          throw new Error(
            `bakeoff_invalid_runs: "${value}"（必須是 >=1 整數）`,
          );
        }
        opts.runs = n;
        break;
      }
      case "scripts": {
        const ids = value.split(",").map((s) => s.trim()).filter(Boolean);
        for (const id of ids) {
          if (!isScriptId(id)) {
            throw new Error(
              `bakeoff_invalid_script_id: "${id}"（合法值：${
                SCRIPT_IDS.join(", ")
              }）`,
            );
          }
        }
        opts.scripts = ids as ScriptId[];
        break;
      }
      case "difficulties": {
        const ids = value.split(",").map((s) => s.trim()).filter(Boolean);
        for (const id of ids) {
          if (!isPracticeDifficulty(id)) {
            throw new Error(
              `bakeoff_invalid_difficulty: "${id}"（合法值：easy, normal, challenge）`,
            );
          }
        }
        opts.difficulties = ids as PracticeDifficulty[];
        break;
      }
      case "out":
        opts.outDir = value;
        break;
      case "profileId":
        opts.profileId = value;
        break;
      case "context": {
        if (value !== "minimal" && value !== "full") {
          throw new Error(
            `bakeoff_invalid_context: "${value}"（合法值：full（預設，production 同款注入）、minimal（無 context 區塊對照））`,
          );
        }
        opts.contextMode = value;
        break;
      }
      case "heatScoring": {
        if (value !== "on" && value !== "off") {
          throw new Error(
            `bakeoff_invalid_heat_scoring: "${value}"（合法值：off（預設，跟今天一樣）、on（照 PRACTICE_HEAT_SCORING 開著時的規則算分））`,
          );
        }
        opts.heatScoring = value === "on";
        break;
      }
      case "scorePremiseGate": {
        if (value !== "on" && value !== "off") {
          throw new Error(
            `bakeoff_invalid_score_premise_gate: "${value}"（合法值：off（預設，跟今天一樣）、on（照 PRACTICE_SCORE_PREMISE_GATE 開著時的規則））`,
          );
        }
        opts.scorePremiseGate = value === "on";
        break;
      }
      case "modes": {
        const ids = value.split(",").map((s) => s.trim()).filter(Boolean);
        for (const id of ids) {
          if (id !== "standard" && id !== "beginner" && id !== "game") {
            throw new Error(
              `bakeoff_invalid_mode: "${id}"（合法值：standard, beginner, game）`,
            );
          }
        }
        opts.modes = ids as BakeoffPracticeMode[];
        break;
      }
      default:
        throw new Error(
          `bakeoff_unknown_cli_flag: "--${key}"（支援：--provider、--runs、--scripts、--difficulties、--modes、--out、--profileId、--context、--heatScoring、--scorePremiseGate）`,
        );
    }
  }

  if (opts.scripts.length === 0) {
    throw new Error("bakeoff_invalid_cli_arg: --scripts 不可為空");
  }
  if (opts.difficulties.length === 0) {
    throw new Error("bakeoff_invalid_cli_arg: --difficulties 不可為空");
  }

  return opts;
}

// ── 報表輸出 ────────────────────────────────────────────────────────────
interface GroupStats {
  practiceMode: BakeoffPracticeMode;
  difficulty: PracticeDifficulty;
  scriptId: ScriptId;
  runsOk: number;
  runsFailed: number;
  avgReplyLength: number | null;
  perfunctoryRate: number | null;
  avgFinalTemperature: number | null;
  avgFinalFamiliarity: number | null;
  temperatureTrajectories: number[][];
  dateChanceCounts: Record<string, number>;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function buildGroupStats(
  modes: BakeoffPracticeMode[],
  difficulties: PracticeDifficulty[],
  scripts: ScriptId[],
  results: RunRecord[],
): GroupStats[] {
  const groups: GroupStats[] = [];
  for (const practiceMode of modes) {
    for (const difficulty of difficulties) {
      for (const scriptId of scripts) {
        const runs = results.filter(
          (r) =>
            r.practiceMode === practiceMode && r.difficulty === difficulty &&
            r.scriptId === scriptId,
        );
        const okRuns = runs.filter((r) => !r.sessionError);
        const allTurns = okRuns.flatMap((r) => r.turns);
        const replyLengths = allTurns.map((t) => t.replyLength);
        const perfunctoryCount = allTurns.filter((t) => t.isPerfunctory).length;
        const finalTemps = okRuns
          .map((r) => r.finalTemperature)
          .filter((v): v is number => v !== null);
        const finalFams = okRuns
          .map((r) => r.finalFamiliarity)
          .filter((v): v is number => v !== null);
        const dateChanceCounts: Record<string, number> = {};
        for (const r of okRuns) {
          const key = r.debrief?.dateChance ??
            (r.debriefError ? "error" : "unknown");
          dateChanceCounts[key] = (dateChanceCounts[key] ?? 0) + 1;
        }
        groups.push({
          practiceMode,
          difficulty,
          scriptId,
          runsOk: okRuns.length,
          runsFailed: runs.length - okRuns.length,
          avgReplyLength: average(replyLengths),
          perfunctoryRate: allTurns.length > 0
            ? perfunctoryCount / allTurns.length
            : null,
          avgFinalTemperature: average(finalTemps),
          avgFinalFamiliarity: average(finalFams),
          // standard 模式無分數：軌跡為空陣列
          temperatureTrajectories: okRuns.map((r) =>
            r.turns
              .map((t) => t.temperatureAfter)
              .filter((v): v is number => v !== null)
          ),
          dateChanceCounts,
        });
      }
    }
  }
  return groups;
}

function fmt(n: number | null, digits = 1): string {
  return n === null ? "N/A" : n.toFixed(digits);
}

function renderReportMarkdown(
  groups: GroupStats[],
  provider: Provider,
  contextMode: ContextMode,
): string {
  const lines: string[] = [];
  lines.push("# 練習室難度 bakeoff 報告");
  lines.push("");
  lines.push(`> 模型：${modelLabelFor(provider)}`);
  lines.push(
    `> context：${contextMode}${
      contextMode === "minimal"
        ? "（無 context 區塊對照；正式 gate 需 full）"
        : "（production 同款注入）"
    }`,
  );
  if (provider === "claude") {
    lines.push(
      "> ⚠️ 本報告由 Claude 參考路徑產生，**不得**作為正式上線 gate 依據；gate 只認 DeepSeek（prod 同款）結果。",
    );
  }
  lines.push("");
  lines.push(
    "| 模式 | 難度 | 腳本 | 場次(成功/失敗) | 平均回覆長度(字) | 敷衍輪占比 | 平均終值溫度 | 平均終值熟悉度 | dateChance 分佈 |",
  );
  lines.push("|---|---|---|---|---|---|---|---|---|");
  for (const g of groups) {
    const dateChance = Object.entries(g.dateChanceCounts)
      .map(([k, v]) => `${k}:${v}`)
      .join(" / ") || "N/A";
    lines.push(
      `| ${g.practiceMode} | ${g.difficulty} | ${g.scriptId} | ${g.runsOk}/${g.runsFailed} | ${
        fmt(g.avgReplyLength)
      } | ${
        g.perfunctoryRate === null
          ? "N/A"
          : `${(g.perfunctoryRate * 100).toFixed(1)}%`
      } | ${fmt(g.avgFinalTemperature)} | ${
        fmt(g.avgFinalFamiliarity)
      } | ${dateChance} |`,
    );
  }
  lines.push("");
  lines.push("## 溫度逐輪軌跡（每場一列，依 roundIndex 順序）");
  lines.push("");
  for (const g of groups) {
    lines.push(`### ${g.practiceMode}/${g.difficulty} × ${g.scriptId}`);
    if (g.temperatureTrajectories.length === 0) {
      lines.push("（無成功場次）");
    } else {
      g.temperatureTrajectories.forEach((traj, idx) => {
        lines.push(`- run ${idx + 1}: [${traj.join(", ")}]`);
      });
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function writeReports(
  outDir: string,
  provider: Provider,
  contextMode: ContextMode,
  results: RunRecord[],
  groups: GroupStats[],
): Promise<void> {
  await Deno.mkdir(outDir, { recursive: true });
  await Deno.writeTextFile(
    `${outDir}/raw.json`,
    JSON.stringify({ provider, contextMode, results, groups }, null, 2),
  );
  await Deno.writeTextFile(
    `${outDir}/report.md`,
    renderReportMarkdown(groups, provider, contextMode),
  );
}

// ── main ────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  const opts = parseArgs(Deno.args);

  const envKeyName = envKeyNameFor(opts.provider);
  const apiKey = Deno.env.get(envKeyName);
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error(
      `bakeoff_missing_env: 未設定 ${envKeyName}（provider=${opts.provider}）。跑法：` +
        "deno run --env-file=<受限的本機 env> --allow-net --allow-env --allow-read --allow-write " +
        "tools/practice-difficulty-bakeoff/bakeoff.ts" +
        (opts.provider === "deepseek"
          ? "。預設 provider=deepseek（prod 同款、正式 gate）；請從 repo 外的受限本機 env 載入 DEEPSEEK_API_KEY"
          : ""),
    );
  }
  const callModel = makeModelCaller(opts.provider, apiKey);

  console.log(
    `[bakeoff] provider=${opts.provider}（${
      modelLabelFor(opts.provider)
    }）模式=${opts.modes.join(",")} 難度=${opts.difficulties.join(",")} 腳本=${
      opts.scripts.join(",")
    } runs=${opts.runs} profileId=${opts.profileId} context=${opts.contextMode} heatScoring=${
      opts.heatScoring ? "on" : "off"
    } scorePremiseGate=${
      opts.scorePremiseGate ? "on" : "off"
    } outDir=${opts.outDir}`,
  );

  const results: RunRecord[] = [];
  for (const practiceMode of opts.modes) {
    for (const difficulty of opts.difficulties) {
      for (const scriptId of opts.scripts) {
        for (let runIndex = 1; runIndex <= opts.runs; runIndex++) {
          try {
            const record = await runOneSession({
              callModel,
              difficulty,
              scriptId,
              runIndex,
              profileId: opts.profileId,
              contextMode: opts.contextMode,
              practiceMode,
              ...(opts.heatScoring ? { heatScoring: true } : {}),
              ...(opts.scorePremiseGate ? { scorePremiseGate: true } : {}),
            });
            results.push(record);
            console.log(
              `[bakeoff] 完成 ${practiceMode}/${difficulty} × ${scriptId} run ${runIndex}/${opts.runs}` +
                `（終值溫度=${record.finalTemperature} 熟悉度=${record.finalFamiliarity} dateChance=${
                  record.debrief?.dateChance ?? "(debrief失敗)"
                }）`,
            );
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            console.error(
              `[bakeoff] 場次失敗 ${practiceMode}/${difficulty} × ${scriptId} run ${runIndex}：${message}`,
            );
            results.push({
              practiceMode,
              difficulty,
              scriptId,
              runIndex,
              contextMode: opts.contextMode,
              turns: [],
              debrief: null,
              finalTemperature: null,
              finalFamiliarity: null,
              sessionError: message,
            });
          }
        }
      }
    }
  }

  const groups = buildGroupStats(
    opts.modes,
    opts.difficulties,
    opts.scripts,
    results,
  );
  await writeReports(
    opts.outDir,
    opts.provider,
    opts.contextMode,
    results,
    groups,
  );
  console.log(
    `[bakeoff] 全部完成，報告輸出於 ${opts.outDir}/report.md 與 ${opts.outDir}/raw.json`,
  );
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(
      `[bakeoff] 致命錯誤：${
        e instanceof Error ? e.stack ?? e.message : String(e)
      }`,
    );
    Deno.exit(1);
  });
}
