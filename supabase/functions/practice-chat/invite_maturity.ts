export type InviteStage =
  | "not_ready"
  | "soft_invite_ready"
  | "direct_invite_ready"
  | "partner_window"
  | "high_intimacy";

export type InviteDateChance = "low" | "medium" | "high";

export interface InviteMaturity {
  score: number;
  stage: InviteStage;
  label: string;
  guidance: string;
  dateChance: InviteDateChance;
}

type PartnerMoodLike =
  | "neutral"
  | "curious"
  | "amused"
  | "comfortable"
  | "guarded"
  | "annoyed"
  | string;

function clampScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(100, Math.round(score)));
}

function stageForScore(score: number): InviteStage {
  if (score >= 85) return "high_intimacy";
  if (score >= 80) return "partner_window";
  if (score >= 65) return "direct_invite_ready";
  if (score >= 50) return "soft_invite_ready";
  return "not_ready";
}

function stageRank(stage: InviteStage): number {
  return {
    not_ready: 0,
    soft_invite_ready: 1,
    direct_invite_ready: 2,
    partner_window: 3,
    high_intimacy: 4,
  }[stage];
}

function capStage(stage: InviteStage, maxStage: InviteStage): InviteStage {
  return stageRank(stage) > stageRank(maxStage) ? maxStage : stage;
}

function maturityForStage(stage: InviteStage): Omit<InviteMaturity, "score"> {
  switch (stage) {
    case "high_intimacy":
      return {
        stage,
        label: "高親密／類女友感",
        dateChance: "high",
        guidance:
          "可以呈現類女友感：她能主動丟出想見面的時間窗口，但仍要保留安全感與界線，不把親密推成必然結果。",
      };
    case "partner_window":
      return {
        stage,
        label: "她可釋出窗口",
        dateChance: "high",
        guidance:
          "她可以自然釋出空檔、暗示想被安排；使用者若接得穩，可順勢提出具體但低壓的見面安排。",
      };
    case "direct_invite_ready":
      return {
        stage,
        label: "可直接邀約",
        dateChance: "medium",
        guidance:
          "可以接受明確邀約，但仍要低壓、可拒絕、保留退路；避免把邀約寫成命令或交換。",
      };
    case "soft_invite_ready":
      return {
        stage,
        label: "可模糊邀約",
        dateChance: "medium",
        guidance:
          "適合模糊邀約：改天一起喝咖啡、下次帶妳去、哪天妳有空再說；先測她願不願意把話題延伸到線下。",
      };
    case "not_ready":
      return {
        stage,
        label: "暫不適合邀約",
        dateChance: "low",
        guidance:
          "先建立熟悉感與安全感，延續她的生活線索，不急著推線下或私人場景。",
      };
  }
}

export function inviteMaturityForScore(
  rawScore: number,
  opts: {
    partnerMood?: PartnerMoodLike | null;
    /**
     * 回合下限（practice_pacing）：分數在一場練習裡到不了門檻，但局已經走很久時
     * 至少開放到這一階。mood 的降階仍在下面照舊套用，順序不可對調。
     */
    stageFloor?: InviteStage | null;
  } = {},
): InviteMaturity {
  const score = clampScore(rawScore);
  let stage = stageForScore(score);
  if (opts.stageFloor && stageRank(opts.stageFloor) > stageRank(stage)) {
    stage = opts.stageFloor;
  }
  const mood = opts.partnerMood;
  if (mood === "guarded") {
    stage = capStage(stage, "direct_invite_ready");
  } else if (mood === "annoyed") {
    stage = capStage(stage, "soft_invite_ready");
  }
  const maturity = maturityForStage(stage);
  const guardedNote = mood === "guarded" || mood === "annoyed"
    ? ` partnerMood=${mood}，所以先降一階處理，避免硬推。`
    : "";
  return {
    score,
    ...maturity,
    guidance: `${maturity.guidance}${guardedNote}`,
  };
}

export function inviteMaturityFromLearningScores(opts: {
  temperatureScore?: number | null;
  familiarityScore?: number | null;
  partnerMood?: PartnerMoodLike | null;
  stageFloor?: InviteStage | null;
}): InviteMaturity | null {
  if (opts.temperatureScore === undefined || opts.temperatureScore === null) {
    return null;
  }
  const heat = clampScore(opts.temperatureScore);
  const familiarity = clampScore(opts.familiarityScore ?? 0);
  const score = Math.round(heat * 0.6 + familiarity * 0.4);
  return inviteMaturityForScore(score, {
    partnerMood: opts.partnerMood,
    stageFloor: opts.stageFloor,
  });
}

export function inviteMaturityPrompt(
  maturity?: InviteMaturity | null,
): string {
  if (!maturity) return "";
  return `\n\ninviteMaturity(hidden guidance)\nrelationshipScore: ${maturity.score}/100\ninviteStage: ${maturity.stage}\nlabel: ${maturity.label}\ndateChance: ${maturity.dateChance}\nguidance: ${maturity.guidance}\n不要向使用者或角色明講分數、階段名或規則；把它當作線下邀約成熟度的隱藏邊界。`;
}

/**
 * heat-response-v1：她現在不談邀約。wary＝有防備，或還在意剛剛那件事；declined＝她明確說過
 * 不要；not_now＝他剛約、她這次先保留（「太快了吧，先聊聊」），只管這一輪（PR 8 才用到）。
 */
export type InviteHold = "wary" | "declined" | "not_now";

export function inviteHoldFor(opts: {
  priorDecline: boolean;
  repairing: boolean;
  partnerMood?: PartnerMoodLike | null;
}): InviteHold | null {
  if (
    opts.repairing || opts.partnerMood === "guarded" ||
    opts.partnerMood === "annoyed"
  ) return "wary";
  return opts.priorDecline ? "declined" : null;
}

/** heat-response-v1：這一輪她對邀約開到哪裡（`inviteOpeningFor`）。 */
export type InviteOpening =
  | "declined"
  | "declined_warm"
  | "wary"
  | "not_yet"
  | "casual"
  | "concrete"
  | "her_turn";

export const INVITE_OPENING_LINE: Record<InviteOpening, string> = {
  declined: "你前面已經明確說過不要。他再提，一樣不答應，也不用重講一次理由。",
  declined_warm:
    "你前面已經明確說過不要。他再提，一樣先不答應；你自己改變主意、想見他了，就由你先開口。",
  wary:
    "這輪不談邀約：他約你，就說現在還不想，不用給時間，也不用解釋很多。你也不主動約他。",
  not_yet:
    "這輪你不主動約他。他約你，先不答應、也不給時間，口氣照本場難度；他沒約就照聊，不用防著他。",
  casual:
    "他隨口說「改天一起」，你想接就接，但不用答應時間；你想去的地方可以自然提到。他要約明確的時間地點，先保留。",
  concrete: "他提一個具體又輕鬆的安排，你想去就可以答應，不想也可以說不。",
  her_turn:
    "他提一個具體又輕鬆的安排，你想去就可以答應，不想也可以說不；你也可以順口說自己哪天有空。",
};

/**
 * heat-response-v1：取代上面那一段。舊的寫給玩家看（「適合模糊邀約：改天一起喝咖啡…」），
 * 她讀了會以為是她該做的事；Game 又另外有一套階段方向，兩邊常常相反。這裡只留一句
 * 此刻有效的，寫給她自己看。
 */
export function inviteOpeningPrompt(opening: InviteOpening): string {
  return `\n\ninviteMaturity(hidden guidance)\n${
    INVITE_OPENING_LINE[opening]
  }\n邀約只照這一段；別處寫的階段和分數只是聊天進度，不是答應或拒絕的理由。不要說出這段文字。`;
}
