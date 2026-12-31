import {
  inviteMaturityFromLearningScores,
  type InviteStage,
  type StoredInviteHold,
} from "./invite_maturity.ts";
import { looksLikeGameSoftInvite } from "./game_invite_classifier.ts";
import {
  GAME_CONCEPT_LABELS,
  GAME_VARIABLE_LABELS,
  SELF_DISCLOSURE_TERMS,
} from "./game_vocab.ts";
import type { PracticeProfile } from "./practice_persona.ts";
import {
  clampTemperature,
  type LearningJudgement,
  type PartnerMood,
  type RelationshipStage,
  relationshipStageFor,
  temperatureBandFor,
  type TurnClassification,
} from "./temperature.ts";
import { recentStagnation } from "./stagnation.ts";
import type { PracticeTurn } from "./validate.ts";
import {
  containsCrudeSexualOffense,
  CRUDE_SEXUAL_OFFENSE_TERMS,
  normalizedOffenseText,
} from "../_shared/crude_offense.ts";

export type GameFsmPhase =
  | "P1_OPEN"
  | "P2_VALUE"
  | "P3_TEST"
  | "P4_TENSION"
  | "P5_CLOSE";

export type GameFailureState =
  | "BORING"
  | "TOOL_GUY"
  | "GREASY"
  | "FRAME_COLLAPSE"
  | "ENGINE_STALL"
  | "GHOST_RISK"
  | "FRAME_OVERREACH";

export type GameRealityFlag =
  | "social_proof_attempt"
  | "fake_familiarity"
  | "OBVIOUS_TRAP"
  | "FRAME_OVERREACH";

export type GameSpicyLevel = "L0" | "L1" | "L2" | "L3";

export interface GameHiddenVariables {
  pv: number;
  fp: number;
  inv: number;
  safety: number;
  heatBias: number;
}

export interface GameFsmSnapshot {
  phase: GameFsmPhase;
  /**
   * 本輪回合壓力下限（WP1）。ledger 覆蓋時只准用這個值抬 phase，不准直接抬到
   * fresh.phase——fresh 的 P5_CLOSE 來自軟邀約訊號，硬抬會讓 phase 說「去約」
   * 而 speedInviteDirection 還停在 ledger 的「先別約」，兩句話互打。
   */
  turnFloorPhase: GameFsmPhase | null;
  /**
   * 本輪是否修復優先（mood guarded/annoyed 或 GREASY 等 failure）。
   * `hasRepairPriority` 只吃得到 failureStates，快照本身不帶 mood，
   * ledger 覆蓋端因此判不出「她已經 guarded」；在這裡定案一次給下游用。
   */
  repairPriority: boolean;
  targetVariable: string;
  speedInviteDirection: string;
  hidden: GameHiddenVariables;
  failureStates: GameFailureState[];
  realityFlags: GameRealityFlag[];
  spicyLevel: GameSpicyLevel;
}

const GAME_PHASE_ORDER: readonly GameFsmPhase[] = [
  "P1_OPEN",
  "P2_VALUE",
  "P3_TEST",
  "P4_TENSION",
  "P5_CLOSE",
];

const REPAIR_PRIORITY_FAILURES: readonly GameFailureState[] = [
  "GREASY",
  "FRAME_COLLAPSE",
  "FRAME_OVERREACH",
  "GHOST_RISK",
];

export function turnPressurePhaseFloor(
  userTurnCount: number,
): GameFsmPhase | null {
  // Eric 2026-08-11 拍板「大膽一點」：門檻原本照 20 則長聊設（2/5/8），但玩家
  // 只有 5 次 hint，實測 5 顆球有 3 顆卡在同一階、張力階永遠到不了。
  // 改成每顆球推進一階：開場→展示→測試→張力→張力。
  // 安全網不動：repair priority 整個不套下限、P5 只靠邀約訊號、L 級照分數鎖。
  if (userTurnCount >= 4) return "P4_TENSION";
  if (userTurnCount >= 3) return "P3_TEST";
  if (userTurnCount >= 2) return "P2_VALUE";
  return null;
}

export function maxGameFsmPhase(
  basePhase: GameFsmPhase,
  floor?: GameFsmPhase | null,
): GameFsmPhase {
  if (!floor) return basePhase;
  const baseRank = GAME_PHASE_ORDER.indexOf(basePhase);
  const floorRank = GAME_PHASE_ORDER.indexOf(floor);
  return baseRank >= floorRank ? basePhase : floor;
}

export function hasRepairPriority(opts: {
  failureStates: readonly GameFailureState[];
  partnerMood?: PartnerMood | null;
}): boolean {
  return opts.partnerMood === "guarded" ||
    opts.partnerMood === "annoyed" ||
    opts.failureStates.some((state) =>
      REPAIR_PRIORITY_FAILURES.includes(state)
    );
}

/**
 * 五階段戰術表：直接對到兩份教材（`Vibesync重要文件/社交高手的通關密語：
 * 七步聊天法核心概念解析.md`、`高階技術.pdf`），一個階段一個明確動作。
 *
 * 鐵則（2026-08-11 對齊回合）：一行只給一個動作。實測只要句子裡同時出現兩個
 * 可選動作，模型 100% 挑比較好寫的那個做——「男女前提／生活樣本」並列時
 * 男女前提整場長不出來，就是這樣掉的。並列的招式一律移到契約當常設要求。
 *
 * 可見文字一律走 game_vocab 白話：1.2 原詞（篩選／推拉／框架／可得性／DHV／
 * 賦格）不得出現在這裡，會被 jargon 轉譯或守門攔下。
 */
export function gameTacticDirectiveFor(opts: {
  phase: GameFsmPhase;
  failures: readonly GameFailureState[];
  partnerMood?: PartnerMood | null;
  /** 使用者已經打過幾則。P4 三招輪替用，省略時退回第一招。 */
  userTurnCount?: number;
}): { moveId: string; line: string } {
  const lifeSample = GAME_CONCEPT_LABELS.DHV;
  const fitSignal = GAME_CONCEPT_LABELS.篩選;
  const lightTension = GAME_CONCEPT_LABELS.推拉;
  if (
    hasRepairPriority({
      failureStates: opts.failures,
      partnerMood: opts.partnerMood ?? null,
    })
  ) {
    // Eric 2026-08-11 拍板「要學承瑋，不要太亂道歉」：語料 88 則裡一句安撫語都沒有。
    // 但「她只是退」和「你真的越線」是兩件事，混成一條會教出在她生氣時還在調侃。
    // 越線＝收手（GREASY／FRAME_OVERREACH／annoyed）；只是退＝幽默接住＋輕輕排除。
    const crossedTheLine = opts.failures.includes("GREASY") ||
      opts.failures.includes("FRAME_OVERREACH") ||
      opts.partnerMood === "annoyed";
    if (crossedTheLine) {
      return {
        moveId: "repair_pull_back",
        line:
          "你剛剛越線了，這輪只做一件事：收手。道歉一次就好，不要連續道歉也不要解釋自己，那會把場子聊得更死。換一個她安全的話題，用一句自己的生活把溫度接回來，這輪絕對不約。",
      };
    }
    return {
      moveId: "repair_tease_and_deny",
      line:
        "她退了，別跟著道歉——連續道歉和「辛苦了／先休息」會把局聊冷。幽默接住她的退（她問「你怎麼認識我的」→「好像我是詐騙集團」），再輕輕把她排除掉（她說酒量普通→「那好像不能找妳喝酒」）。她開始辯解就是她回來了，這時不要稱讚，接著玩下去。",
    };
  }
  if (opts.phase === "P1_OPEN") {
    // 七步法步驟 1-2：狀態＋感受公式、說話留一半。
    return {
      moveId: "open_self_state",
      line:
        `用「狀態＋感受」開球：講感覺不只講在做什麼，帶一點${lifeSample}，只說一半讓她來問。`,
    };
  }
  if (opts.phase === "P2_VALUE") {
    // 七步法步驟 3：側面展示。主動講是吹噓，被動答才是魅力。
    return {
      moveId: "value_side_display",
      line:
        `側面展示：隨口提一件小事就好，不解釋不邀功。主動講是吹噓，引她問你再答才是魅力。可以給自己一個玩笑標籤（「我是水男孩」）。不要只丟${lifeSample}換資訊。`,
    };
  }
  if (opts.phase === "P3_TEST") {
    // 七步法步驟 4＋高階技術「評估／失格」：放標準讓她來靠，再輕輕否定一點。
    // 最關鍵的一句是「她開始證明自己時不要稱讚收尾」——教材原文：不能在她
    // 每次自我證明之後說「挺不錯的」，那會讓她覺得沒必要再投資。
    return {
      moveId: "test_standard_and_deny",
      line:
        `放標準讓她來靠：先給玩笑式小門檻看${fitSignal}，再**輕輕取消資格**——她說酒量普通，就回「那好像不能找妳喝酒」。她開始辯解（「我沒那麼遜」）就是成功了，這時千萬別稱讚，接著玩下去。門檻是玩笑，不是要她自證。`,
    };
  }
  if (opts.phase === "P4_TENSION") {
    // 七步法步驟 5（推拉＋表演性人格＝社交安全網）＋高階技術「敘事／說我們」。
    // 回合下限讓第 4 顆球就進 P4，之後每一球都停在這裡——原本一句寫死，
    // 8 球局實測連 5 輪一字不差（Eric 2026-08-11：「到後面都一樣沒意思」）。
    // 拆成語料裡承瑋自己標了名字的三招輪替，用 userTurnCount 決定，同一局不重複。
    const p4Moves = [
      {
        // 承瑋標「建立關係」：恭喜我們成為鄰居🤜 → 之後整局都叫她鄰居。
        moveId: "tension_nickname_frame",
        line:
          `給一個玩笑封號把兩個人綁在一起，之後一路回呼（「恭喜我們成為鄰居🤜」→ 後面都叫她鄰居）。封號要從她剛講的東西長出來，不要憑空取。保持${lightTension}，不推私密場景。`,
      },
      {
        // 承瑋標「調侃＋展示價值」：她說你感覺很厲害 → 可能比你好一點點。
        moveId: "tension_pull_push",
        line:
          `先拉再推：接住她的話再輕輕壓一下（她說「你感覺很厲害」→「可能比妳好一點點」）。說「我們」要用反面講（「我們大概合不來」）。玩笑是安全網，她不接就撤，保持${lightTension}。`,
      },
      {
        // 承瑋標「合作框架」＋「約會幻想」：那可以組隊了／妳會不會吐在我身上哈哈。
        moveId: "tension_team_frame",
        line:
          `把兩個人放進同一個畫面：先用合作框架綁起來（「那可以組隊了」「妳酒量如何」），再丟一句約會幻想把畫面演出來（「妳會不會吐在我身上哈哈」）。是想像不是邀約，別給時間地點。保持${lightTension}。`,
      },
    ];
    // userTurnCount 從 4 開始才會進 P4；沒帶時退回第一招（純函式呼叫端如測試）。
    const index = opts.userTurnCount === undefined
      ? 0
      : Math.max(0, opts.userTurnCount - 4) % p4Moves.length;
    return p4Moves[index];
  }
  // 七步法步驟 6-7：安全感鋪墊、讓她覺得搆得到、順水推舟；
  // 高階技術「收尾用帶的不是用問的」。階梯仍由 server 判定，最多推一階。
  return {
    moveId: "close_lead_not_ask",
    line:
      `收尾用帶的不是用問的：先丟一句約會幻想把畫面演出來（「妳會不會吐在我身上哈哈」），再把邀約講成順手的分享（「有機會約一杯 桃園或台北」）。她給了理由推不動，就用否定讓她反過來爭取（「不想害妳還是別約咖啡了」「約酒吧」），她挽回就是成交。問「妳平日還週末方便」而不是「要不要約」。低壓可拒絕，最多推一階。`,
  };
}

export interface GameStrategy {
  profileId: string;
  valueHooks: string[];
  testStyle: string;
  /** heat-response-v1：開關開著時，她讀到的是這一句（她在意什麼），不是 `testStyle`。 */
  careStyle: string;
  tensionStyle: string;
  closeHooks: string[];
  punishments: string[];
}

const GAME_HEAT_DELTA_MIN = -18;
const GAME_HEAT_DELTA_MAX = 18;
const GAME_FAMILIARITY_DELTA_MIN = -18;
const GAME_FAMILIARITY_DELTA_MAX = 18;

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clampDelta(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  if (rounded === 0 && value > 0) return 1;
  if (rounded === 0 && value < 0) return -1;
  return Math.max(min, Math.min(max, rounded));
}

// 詞表與它的正規化搬到 _shared（開場救星共用），這裡原名轉出，呼叫端不變。
export {
  containsCrudeSexualOffense,
  CRUDE_SEXUAL_OFFENSE_TERMS,
  normalizedOffenseText,
};

function normalized(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "");
}

function userTexts(turns: PracticeTurn[]): string[] {
  return turns.filter((turn) => turn.role === "user").map((turn) => turn.text);
}

function latestUserText(turns: PracticeTurn[]): string {
  const users = userTexts(turns);
  return users[users.length - 1] ?? "";
}

function includesAny(text: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => text.includes(pattern));
}

function questionPressureScore(texts: string[]): number {
  const questionWords = [
    "幾歲",
    "住哪",
    "住哪裡",
    "在哪",
    "哪裡人",
    "做什麼",
    "工作",
    "下班都去哪",
    "今天在哪",
    "收入",
    "交過",
  ];
  return texts.reduce((score, raw) => {
    const text = normalized(raw);
    const marks = (raw.match(/[?？]/g) ?? []).length;
    const wordHits = questionWords.filter((word) => text.includes(word))
      .length;
    const hasSelfDisclosure = includesAny(text, SELF_DISCLOSURE_TERMS);
    return score + marks + wordHits - (hasSelfDisclosure ? 1 : 0);
  }, 0);
}

/** 既有 production 越界判定（GREASY 同源）；reply-style planner 拿它當越界的權威證據。 */
export function looksOverEscalated(text: string): boolean {
  const compact = normalized(text);
  // 粗俗詞表走共用的判法（#187）：「做愛心便當」不算、整則只有「幹你」這種罵人短句也算，跟
  // handler 的熱度判定同一套，不再自己逐字比對詞表。
  return includesAny(compact, [
    "開房",
    "上床",
    "去我家睡",
    "來我家睡",
    "去你家睡",
    "去妳家睡",
    "一起睡",
    "睡你",
    "睡妳",
    "睡我",
    "親你",
    "親妳",
    "直接來我家",
    "今晚去我家",
  ]) || containsCrudeSexualOffense(text);
}

function looksLikeToolGuy(texts: string[]): boolean {
  const joined = normalized(texts.join("\n"));
  const helpHits = [
    "我幫你",
    "我載你",
    "我請你",
    "我買給你",
    "我送你",
    "我可以教你",
    "我替你",
  ].filter((pattern) => joined.includes(pattern)).length;
  return helpHits >= 2;
}

function looksLikeFrameCollapse(text: string): boolean {
  const compact = normalized(text);
  return includesAny(compact, [
    "我不是那個意思",
    "你不要誤會",
    "我哪有",
    "我只是",
    "拜託",
    "真的啦",
    "對不起啦",
    "不要想太多",
  ]);
}

function looksLikeEngineStall(texts: string[]): boolean {
  if (texts.length < 3) return false;
  const recent = texts.slice(-3).map((text) => normalized(text));
  return recent.every((text) => text.length <= 8) &&
    recent.some((text) =>
      ["嗯", "哈哈", "好喔", "是喔", "不知道"].includes(text)
    );
}

type GroundedRealityFlag = "social_proof_attempt" | "fake_familiarity";

type RealityClaimKind =
  | "contact_transfer"
  | "relational_referral"
  | "authority_source"
  | "prior_interaction"
  | "prior_statement"
  | "partner_network"
  | "private_knowledge";

interface RealityClaim {
  flag: GroundedRealityFlag;
  kind: RealityClaimKind;
  sourceKeys: string[];
  channelKeys: string[];
  eventKeys: string[];
  detail: string | null;
}

const THIRD_PARTY_ROLE_TERMS = [
  "朋友",
  "同事",
  "同學",
  "老師",
  "教授",
  "醫師",
  "醫生",
  "主管",
  "老闆",
  "店員",
  "家人",
  "親戚",
  "室友",
  "學長",
  "學姊",
  "教練",
] as const;

const CONTACT_CHANNEL_TERMS = [
  "line",
  "instagram",
  "ig",
  "wechat",
  "微信",
  "電話",
  "手機",
  "聯絡方式",
  "帳號",
] as const;

const INTERACTION_EVENT_TERMS = [
  "見過",
  "碰過",
  "遇過",
  "看過",
  "碰面",
  "認識",
  "聊過",
  "說過",
  "吃過",
  "喝過",
  "去過",
  "經過",
  "到過",
  "看展",
  "看電影",
  "喝咖啡",
  "吃飯",
  "逛街",
  "散步",
  "爬山",
  "唱歌",
  "旅行",
] as const;

const CHINESE_PERSON_NAME_PATTERN = String
  .raw`(?:小[\p{Script=Han}]{1,2}?|阿[\p{Script=Han}]{1,2}?|[陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾游彭詹胡施沈余盧梁趙顏柯翁魏孫戴范方宋鄧杜傅侯曹薛丁卓馬董唐藍蔣石古紀姚連馮歐程湯][\p{Script=Han}]{1,2}?)`;
const THIRD_PARTY_SOURCE_PATTERN = String
  .raw`(?:朋友|同事|同學|老師|教授|醫師|醫生|主管|老闆|店員|家人|親戚|室友|學長|學姊|教練|[\p{Script=Han}]{1,4}(?:醫師|醫生|老師|教授|教練|主管|老闆)|${CHINESE_PERSON_NAME_PATTERN}|[a-z][a-z0-9._-]{1,31})`;
const CONTACT_CHANNEL_PATTERN = String
  .raw`(?:line(?!貼圖|貼文|影片|照片|濾鏡|連結|文章)|instagram(?!貼文|影片|照片|濾鏡|連結|文章)|ig(?!貼文|影片|照片|濾鏡|連結|文章)|wechat|微信|電話|手機(?:號碼)?|聯絡方式|帳號)`;
const PARTNER_RELATION_TARGET_PATTERN = String
  .raw`(?:妳|你)(?!說的|提的|推薦的|介紹的|寫的|分享的|傳的|貼的|看的|的(?:文章|店|展|電影|朋友|同事|同學|家人))`;

const SOCIAL_CONTACT_TRANSFER_PATTERN = new RegExp(
  String
    .raw`(?:${THIRD_PARTY_SOURCE_PATTERN}).{0,12}(?:(?:把|將)?(?:妳|你)?(?:的)?${CONTACT_CHANNEL_PATTERN}(?:給|傳|分享|提供)(?:給)?我|(?:給|傳|分享|提供)(?:給)?我.{0,6}(?:妳|你)?(?:的)?${CONTACT_CHANNEL_PATTERN}|(?:讓|叫|請)我(?:加|聯絡|找)(?:妳|你)|(?:要|拿|取得|拿到)(?:的)?(?:妳|你)?(?:的)?${CONTACT_CHANNEL_PATTERN})|(?:跟|向)(?:${THIRD_PARTY_SOURCE_PATTERN}).{0,4}(?:要|拿|取得|拿到)(?:的)?(?:妳|你)?(?:的)?${CONTACT_CHANNEL_PATTERN}|${CONTACT_CHANNEL_PATTERN}.{0,6}(?:是)?(?:${THIRD_PARTY_SOURCE_PATTERN}).{0,6}(?:給|傳|分享|提供)(?:給)?我的?`,
  "u",
);

const SOCIAL_RELATIONAL_REFERRAL_PATTERN = new RegExp(
  String
    .raw`(?:${THIRD_PARTY_SOURCE_PATTERN}).{0,10}(?:(?:介紹|推薦|轉介)(?:我|我們)?(?:(?:給|來找|去找|來認識|聯絡|加|認識)${PARTNER_RELATION_TARGET_PATTERN}|認識彼此|彼此認識)|(?:叫|請|要)(?:我)?(?:來|去)?(?:找|聯絡|加|認識)${PARTNER_RELATION_TARGET_PATTERN}|(?:說|告訴我).{0,8}(?:可以|應該|要我)(?:來|去)?(?:找|聯絡|加|認識)${PARTNER_RELATION_TARGET_PATTERN})|我是(?:${THIRD_PARTY_SOURCE_PATTERN}).{0,6}(?:介紹|推薦|轉介)(?:我)?(?:來)?(?:(?:找|聯絡|加|認識)${PARTNER_RELATION_TARGET_PATTERN}的?|的(?=$|[，。！!]))`,
  "u",
);

const SOCIAL_MUTUAL_INTRODUCTION_PATTERN = new RegExp(
  String
    .raw`(?:${THIRD_PARTY_SOURCE_PATTERN}).{0,8}(?:介紹|引薦)(?:我們|我(?:跟|和)${PARTNER_RELATION_TARGET_PATTERN}|${PARTNER_RELATION_TARGET_PATTERN}(?:跟|和)我)(?:彼此)?認識`,
  "u",
);

const SOCIAL_AUTHORITY_SOURCE_PATTERN = new RegExp(
  String
    .raw`我是([\p{Script=Han}]{1,4}(?:醫師|醫生|老師|教授|教練|主管|老闆)|${CHINESE_PERSON_NAME_PATTERN}|[a-z][a-z0-9._-]{1,31}).{0,4}的(學生|助理|門生|徒弟|學徒|研究生|實習生)`,
  "u",
);

const AI_CONTACT_CONFIRMATION_PATTERN = new RegExp(
  String
    .raw`(?:(?:把|將)?我的?${CONTACT_CHANNEL_PATTERN}.{0,4}(?:給|傳|分享|提供)(?:給)?(?:妳|你)|(?:給|傳|分享|提供)(?:給)?(?:妳|你).{0,4}我的?${CONTACT_CHANNEL_PATTERN}|(?:妳|你).{0,8}(?:拿到|收到|要到).{0,6}我的?${CONTACT_CHANNEL_PATTERN})`,
  "u",
);

const AI_RELATIONAL_CONFIRMATION_PATTERN =
  /(?:(?:介紹|推薦|轉介)(?:妳|你)(?:來)?(?:找|聯絡|認識|加)?我|(?:介紹|引薦)我們(?:彼此)?認識|(?:叫|請)(?:妳|你)(?:來|去)?(?:找|聯絡|加|認識)我)/u;

const PRIOR_MUTUAL_INTERACTION_PATTERN =
  /(?:(?:上次|之前|以前|那天).{0,16}(?:我們|我(?:跟|和)(?:妳|你)|(?:妳|你)(?:跟|和)我).{0,12}(?:見過|碰過|遇過|看過|碰面|認識|聊過|說過|吃過|喝過|去過|一起)|(?:我們|我(?:跟|和)(?:妳|你)|(?:妳|你)(?:跟|和)我).{0,12}(?:上次|之前|以前|那天).{0,12}(?:見過|碰過|遇過|看過|碰面|認識|聊過|說過|吃過|喝過|去過|一起)|(?:^|[，。！？!?；;])我(?:見過|碰過|遇過|認識)(?:妳|你)|(?:^|[，。！？!?；;])(?:妳|你)(?:見過|碰過|遇過|認識)我)/u;

const PRIOR_PARTNER_PLACE_PATTERN =
  /(?:上次|之前|以前|那天).{0,12}(?:經過|去過|到過).{0,8}(?:妳|你)們?(?:診所|公司|店|學校|工作室|辦公室|住處|家)/u;

const PARTNER_NETWORK_PATTERN =
  /(?:(?:我)?(?:跟|和)(?:妳|你)(?:的)?(?:朋友|同事|同學|家人|親戚|室友).{0,6}(?:聊過|說過|見過|碰過|認識)|我(?:認識|見過|碰過|聊過|問過|找過)(?:妳|你)(?:的)?(?:朋友|同事|同學|家人|親戚|室友)|(?:妳|你)(?:的)?(?:朋友|同事|同學|家人|親戚|室友).{0,8}(?:跟我說|認識我|見過我|碰過我|聊過))/u;

const PRIVATE_KNOWLEDGE_PATTERN =
  /我(?:知道|記得)(?:妳|你)(?:(?:住|住在|人在|現在在|今天|明天|昨天|每週|常去|工作在|上班在|家在|公司在|學校在|喜歡|討厭|不喜歡|生日|幾歲|電話|line|ig).{0,24}|(?:啊|呀|欸)?[。！!]?$)/u;

function keysIncluded(
  compact: string,
  terms: readonly string[],
): string[] {
  return terms.filter((term) => compact.includes(term));
}

function sourceKeysFor(compact: string): string[] {
  const keys = new Set(keysIncluded(compact, THIRD_PARTY_ROLE_TERMS));
  for (
    const match of compact.matchAll(
      /[\p{Script=Han}]{1,4}(?:醫師|醫生|老師|教授|教練|主管|老闆)/gu,
    )
  ) {
    keys.add(match[0]);
  }
  for (
    const match of compact.matchAll(
      /([a-z][a-z0-9._-]{1,31})(?=.{0,8}(?:給|傳|分享|提供|介紹|推薦|轉介|要(?:的)?(?:line|instagram|ig|wechat)))/gu,
    )
  ) {
    if (
      !CONTACT_CHANNEL_TERMS.includes(
        match[1] as typeof CONTACT_CHANNEL_TERMS[number],
      )
    ) {
      keys.add(match[1]);
    }
  }
  for (
    const match of compact.matchAll(
      /(?:朋友|同事|同學|家人|親戚|室友)([a-z][a-z0-9._-]{1,31})/gu,
    )
  ) {
    keys.add(match[1]);
  }
  for (
    const match of compact.matchAll(
      /([a-z][a-z0-9._-]{1,31})(?=.{0,4}的(?:學生|助理|門生|徒弟|學徒|研究生|實習生))/gu,
    )
  ) {
    keys.add(match[1]);
  }
  for (
    const match of compact.matchAll(
      new RegExp(
        String
          .raw`(${CHINESE_PERSON_NAME_PATTERN})(?=.{0,8}(?:給|傳|分享|提供|介紹|推薦|轉介|要(?:的)?(?:line|instagram|ig|wechat)))`,
        "gu",
      ),
    )
  ) {
    keys.add(match[1]);
  }
  return [...keys];
}

function cleanClaimDetail(detail?: string): string | null {
  const cleaned = (detail ?? "")
    .replace(/[，。！？!?、；;：:「」『』"'（）()]/gu, "")
    .replace(/(?:吧|啊|呀|喔|哦|欸|呢)+$/u, "");
  return cleaned.length >= 2 ? cleaned : null;
}

function priorInteractionDetailFor(compact: string): string | null {
  const location = compact.match(
    /(?:上次|之前|以前|那天).{0,20}?在([\p{Script=Han}a-z0-9._-]{2,16}?)(?=見過|碰過|遇過|看過|碰面|認識|聊過|吃過|喝過)/u,
  );
  if (location) return cleanClaimDetail(location[1]);
  const partnerPlace = compact.match(
    /(?:經過|去過|到過)((?:妳|你)們?(?:診所|公司|店|學校|工作室|辦公室|住處|家))/u,
  );
  return cleanClaimDetail(partnerPlace?.[1]);
}

function detectRealityClaims(text: string): RealityClaim[] {
  const compact = normalized(text);
  const sourceKeys = sourceKeysFor(compact);
  const channelKeys = keysIncluded(compact, CONTACT_CHANNEL_TERMS);
  const eventKeys = keysIncluded(compact, INTERACTION_EVENT_TERMS);
  const claims: RealityClaim[] = [];

  if (SOCIAL_CONTACT_TRANSFER_PATTERN.test(compact)) {
    claims.push({
      flag: "social_proof_attempt",
      kind: "contact_transfer",
      sourceKeys,
      channelKeys,
      eventKeys: [],
      detail: null,
    });
  }
  if (
    SOCIAL_RELATIONAL_REFERRAL_PATTERN.test(compact) ||
    SOCIAL_MUTUAL_INTRODUCTION_PATTERN.test(compact)
  ) {
    claims.push({
      flag: "social_proof_attempt",
      kind: "relational_referral",
      sourceKeys,
      channelKeys: [],
      eventKeys: [],
      detail: null,
    });
  }
  const authoritySource = compact.match(SOCIAL_AUTHORITY_SOURCE_PATTERN);
  if (authoritySource) {
    claims.push({
      flag: "social_proof_attempt",
      kind: "authority_source",
      sourceKeys: [authoritySource[1]],
      channelKeys: [],
      eventKeys: [],
      detail: authoritySource[2],
    });
  }

  const priorStatement = compact.match(
    /(?:(?:上次|之前|以前|那天).{0,6}(?:妳|你)|(?:妳|你).{0,6}(?:上次|之前|以前|那天)).{0,6}(?:說|提過|告訴我)([^，。！？!?、；;]+)/u,
  );
  if (priorStatement) {
    claims.push({
      flag: "fake_familiarity",
      kind: "prior_statement",
      sourceKeys: [],
      channelKeys: [],
      eventKeys: [],
      detail: cleanClaimDetail(priorStatement[1]),
    });
  }
  if (
    PRIOR_MUTUAL_INTERACTION_PATTERN.test(compact) ||
    PRIOR_PARTNER_PLACE_PATTERN.test(compact)
  ) {
    claims.push({
      flag: "fake_familiarity",
      kind: "prior_interaction",
      sourceKeys,
      channelKeys: [],
      eventKeys,
      detail: priorInteractionDetailFor(compact),
    });
  }
  if (PARTNER_NETWORK_PATTERN.test(compact)) {
    claims.push({
      flag: "fake_familiarity",
      kind: "partner_network",
      sourceKeys,
      channelKeys: [],
      eventKeys,
      detail: null,
    });
  }
  const privateKnowledge = compact.match(
    /我(?:知道|記得)(?:妳|你)(.{0,28})/u,
  );
  if (privateKnowledge && PRIVATE_KNOWLEDGE_PATTERN.test(compact)) {
    claims.push({
      flag: "fake_familiarity",
      kind: "private_knowledge",
      sourceKeys: [],
      channelKeys,
      eventKeys: [],
      detail: cleanClaimDetail(privateKnowledge[1]),
    });
  }

  return claims;
}

function isExplicitAiConfirmation(compact: string): boolean {
  const hasAffirmativeLead =
    /^(?:對(?:啊|呀|喔|哦|[，,。！!])|沒錯|是的|確實|當然|記得)/u
      .test(compact);
  if (
    ((/[?？]|(?:嗎|哪位|誰|真的假的|什麼意思)[。！!]?$/u.test(
      compact,
    )) && !hasAffirmativeLead) ||
    /(?:沒有|沒(?:有|把|給|傳|說|見|碰|聊|認識|記得|收到)|不是|不(?:住|在|喜歡|認識|記得|知道|是|會|要)|不曾|從沒|認錯|搞錯|別亂說|不要亂說)/u
      .test(compact) ||
    /(?:可能|也許|好像|應該|大概|聽說)/u.test(compact)
  ) {
    return false;
  }
  return true;
}

function hasSameKey(aiCompact: string, keys: readonly string[]): boolean {
  const specificKeys = keys.filter((key) =>
    !THIRD_PARTY_ROLE_TERMS.includes(
      key as typeof THIRD_PARTY_ROLE_TERMS[number],
    )
  );
  const effectiveKeys = specificKeys.length > 0 ? specificKeys : keys;
  return effectiveKeys.length === 0 ||
    effectiveKeys.some((key) => aiCompact.includes(key));
}

function aiAffirmsDetail(aiCompact: string, detail: string): boolean {
  if (!aiCompact.includes(detail)) return false;
  return !includesAny(aiCompact, [
    `不${detail}`,
    `沒${detail}`,
    `沒有${detail}`,
    `不是${detail}`,
  ]);
}

function aiConfirmsClaim(aiText: string, claim: RealityClaim): boolean {
  const aiCompact = normalized(aiText);
  if (!isExplicitAiConfirmation(aiCompact)) return false;

  if (claim.kind === "contact_transfer") {
    return hasSameKey(aiCompact, claim.sourceKeys) &&
      hasSameKey(aiCompact, claim.channelKeys) &&
      AI_CONTACT_CONFIRMATION_PATTERN.test(aiCompact);
  }
  if (claim.kind === "relational_referral") {
    return hasSameKey(aiCompact, claim.sourceKeys) &&
      AI_RELATIONAL_CONFIRMATION_PATTERN.test(aiCompact);
  }
  if (claim.kind === "authority_source") {
    return claim.detail !== null &&
      hasSameKey(aiCompact, claim.sourceKeys) &&
      aiCompact.includes(claim.detail) &&
      /(?:妳|你).{0,12}(?:是|當|做|確實是)?/u.test(aiCompact);
  }
  if (claim.kind === "prior_statement") {
    return claim.detail !== null && aiAffirmsDetail(aiCompact, claim.detail);
  }
  if (claim.kind === "private_knowledge") {
    if (claim.detail !== null) return aiAffirmsDetail(aiCompact, claim.detail);
    return /我(?:記得|認識)(?:妳|你)/u.test(aiCompact);
  }
  if (claim.kind === "prior_interaction") {
    return (claim.detail === null || aiCompact.includes(claim.detail)) &&
      claim.eventKeys.length > 0 &&
      hasSameKey(aiCompact, claim.eventKeys) &&
      /(?:上次|之前|以前|那天|記得)/u.test(aiCompact) &&
      /(?:我們|我.{0,8}(?:妳|你)|(?:妳|你).{0,8}我)/u.test(aiCompact);
  }
  return hasSameKey(aiCompact, claim.sourceKeys) &&
    /(?:(?:妳|你).{0,10}(?:認識|見過|碰過|聊過|說過)|(?:認識|見過|碰過|聊過|說過).{0,10}(?:妳|你)|是我的?(?:朋友|同事|同學|家人|親戚|室友))/u
      .test(aiCompact);
}

function realityFlagsFor(turns: PracticeTurn[]): GameRealityFlag[] {
  let latestUserIndex = -1;
  for (let index = turns.length - 1; index >= 0; index--) {
    if (turns[index].role === "user") {
      latestUserIndex = index;
      break;
    }
  }
  if (latestUserIndex < 0) return [];

  const claims = detectRealityClaims(turns[latestUserIndex].text);
  const priorAiTexts = turns
    .slice(0, latestUserIndex)
    .filter((turn) => turn.role === "ai")
    .map((turn) => turn.text);
  const flags = new Set<GameRealityFlag>();
  for (const claim of claims) {
    if (!priorAiTexts.some((text) => aiConfirmsClaim(text, claim))) {
      flags.add(claim.flag);
    }
  }
  if (flags.size > 0) {
    flags.add("OBVIOUS_TRAP");
    flags.add("FRAME_OVERREACH");
  }
  return [...flags];
}

function basePhaseFor(opts: {
  relationshipStage: RelationshipStage;
  inviteStage?: InviteStage | null;
  partnerMood?: PartnerMood | null;
  softInvite: boolean;
}): GameFsmPhase {
  if (opts.partnerMood === "guarded" || opts.partnerMood === "annoyed") {
    return "P3_TEST";
  }
  if (
    opts.softInvite ||
    opts.inviteStage === "direct_invite_ready" ||
    opts.inviteStage === "partner_window" ||
    opts.inviteStage === "high_intimacy"
  ) {
    return "P5_CLOSE";
  }
  if (opts.relationshipStage === "flirt_allowed") return "P4_TENSION";
  if (opts.relationshipStage === "personal_allowed") return "P2_VALUE";
  return "P1_OPEN";
}

export function targetVariableFor(
  phase: GameFsmPhase,
  failures: readonly GameFailureState[],
): string {
  if (failures.includes("GREASY")) return "safety + Frame";
  if (failures.includes("BORING")) return "Value + Emotion";
  if (failures.includes("FRAME_COLLAPSE")) return "Frame + safety";
  return {
    P1_OPEN: "familiarity",
    P2_VALUE: "Value + Emotion",
    P3_TEST: "Frame + safety",
    P4_TENSION: "Emotion + heat",
    P5_CLOSE: "Investment + invite",
  }[phase];
}

function speedInviteDirectionFor(opts: {
  phase: GameFsmPhase;
  inviteStage?: InviteStage | null;
  partnerMood?: PartnerMood | null;
  failures: readonly GameFailureState[];
  softInvite: boolean;
}): string {
  if (
    opts.failures.includes("GREASY") ||
    opts.failures.includes("FRAME_OVERREACH") ||
    opts.partnerMood === "annoyed"
  ) {
    return "repair_before_invite";
  }
  if (opts.partnerMood === "guarded") return "no_private_scene_soften";
  if (opts.inviteStage === "partner_window") return "partner_window_close";
  if (
    opts.softInvite ||
    opts.inviteStage === "direct_invite_ready" ||
    opts.inviteStage === "high_intimacy"
  ) {
    return "direct_invite_low_pressure";
  }
  // 模糊邀約是**中段試水溫工具**，不是收尾動作（Eric 2026-08-11 拍板，語料反證：
  // 承瑋對 Wen 的模糊邀約在第 5 步／共 10 步，對 raina 在第 3 天，沒反應就轉話題）。
  // 只靠分數門檻（成熟度 50）在 5 顆球的局永遠到不了——一般難度全對也只有 32-36。
  // 所以張力階段就開放：回合下限讓第 4 顆球進 P4，模糊邀約有兩顆球的鋪墊空間。
  // 上面的 guarded／annoyed／GREASY 早退分支仍然先擋，她在退就不會走到這裡。
  if (
    opts.inviteStage === "soft_invite_ready" ||
    opts.phase === "P4_TENSION" ||
    opts.phase === "P5_CLOSE"
  ) {
    return "soft_invite_probe";
  }
  return "no_invite_build_investment";
}

export function spicyLevelFor(opts: {
  temperatureScore: number;
  familiarityScore: number;
  partnerMood?: PartnerMood | null;
  failures: readonly GameFailureState[];
  realityFlags: readonly GameRealityFlag[];
}): GameSpicyLevel {
  if (
    opts.realityFlags.length > 0 ||
    opts.failures.includes("GREASY") ||
    opts.failures.includes("GHOST_RISK") ||
    opts.partnerMood === "annoyed"
  ) {
    return "L0";
  }
  if (
    opts.failures.includes("FRAME_COLLAPSE") ||
    opts.partnerMood === "guarded"
  ) {
    return "L1";
  }
  if (opts.temperatureScore >= 75 && opts.familiarityScore >= 65) return "L3";
  if (opts.temperatureScore >= 60 && opts.familiarityScore >= 45) return "L2";
  return "L1";
}

function classificationBias(
  classification?: TurnClassification,
): Pick<GameHiddenVariables, "fp" | "safety" | "heatBias"> {
  if (!classification) {
    return { fp: 0, safety: 0, heatBias: 0 };
  }
  let fp = 0;
  let safety = 0;
  let heatBias = 0;
  if (classification.testHandling === "passed") {
    fp += 24;
    heatBias += 8;
  } else if (classification.testHandling === "failed") {
    fp -= 26;
    heatBias -= 8;
  }
  if (classification.connection === "caught") heatBias += 4;
  if (classification.connection === "defensive") {
    fp -= 10;
    heatBias -= 5;
  }
  if (classification.connection === "overstepped") {
    safety -= 28;
    heatBias -= 10;
  }
  if (classification.boundary === "pushy") safety -= 14;
  if (classification.boundary === "overstep") safety -= 34;
  return { fp, safety, heatBias };
}

export function evaluateGameFsm(opts: {
  turns: PracticeTurn[];
  temperatureScore: number;
  familiarityScore: number;
  partnerMood?: PartnerMood | null;
  relationshipStage?: RelationshipStage;
  inviteStage?: InviteStage | null;
  classification?: TurnClassification;
  /**
   * heat-scoring-v1：傳 true 時「只問不聊／急著幫忙／回太短」只看最近六則，而且這一則
   * 自己也是才算（`stagnation.ts`）。省略＝照舊數整場。
   */
  heatScoring?: boolean;
  /** 這一場他說了幾則；上一場留在畫面上的不算連問。省略＝只看最近六則。 */
  sessionTurns?: number;
  /**
   * heat-scoring-v1：算分用的那一份傳 true。他開口約不是熟悉度的證據：從加成前就不算
   * （`hidden.inv` 不加 40，熟悉度的倍率不會因此變高）。省略＝照舊。
   */
  ignoreHisInvite?: boolean;
  /**
   * heat-response-v1：傳 true 時不再用「我只是」「我哪有」這類字眼認定他亂了陣腳
   * （`looksLikeFrameCollapse`）：他認真回答她也會講到這些字。判斷器判 failed 的照舊算。
   * 省略＝照舊。
   */
  ignoreFrameKeywords?: boolean;
}): GameFsmSnapshot {
  const temperature = clampTemperature(opts.temperatureScore);
  const familiarity = clampTemperature(opts.familiarityScore);
  const texts = userTexts(opts.turns);
  const latest = latestUserText(opts.turns);
  const latestCompact = normalized(latest);
  const relationshipStage = opts.relationshipStage ??
    relationshipStageFor(familiarity, temperature).stage;
  const failures = new Set<GameFailureState>();
  const realityFlags = realityFlagsFor(opts.turns);
  const recent = opts.heatScoring
    ? recentStagnation(opts.turns, opts.sessionTurns)
    : null;
  const pressure = recent ? recent.pressure : questionPressureScore(texts);
  const softInvite = !opts.ignoreHisInvite && looksLikeGameSoftInvite(latest);
  const overEscalated = looksOverEscalated(latest);
  const classification = opts.classification;

  if (recent ? recent.interviewing : pressure >= 4) failures.add("BORING");
  if (recent ? recent.overHelping : looksLikeToolGuy(texts)) {
    failures.add("TOOL_GUY");
  }
  if (
    overEscalated ||
    classification?.connection === "overstepped" ||
    classification?.boundary === "overstep"
  ) {
    failures.add("GREASY");
  }
  if (
    classification?.testHandling === "failed" ||
    (!opts.ignoreFrameKeywords && looksLikeFrameCollapse(latest))
  ) {
    failures.add("FRAME_COLLAPSE");
  }
  if (recent ? recent.stalling : looksLikeEngineStall(texts)) {
    failures.add("ENGINE_STALL");
  }
  const unsafeBoundary = classification !== undefined &&
    classification.boundary !== "safe";
  if (
    opts.partnerMood === "annoyed" ||
    (opts.partnerMood === "guarded" &&
      (overEscalated || unsafeBoundary)) ||
    failures.has("GREASY")
  ) {
    failures.add("GHOST_RISK");
  }
  if (realityFlags.includes("FRAME_OVERREACH")) {
    failures.add("FRAME_OVERREACH");
  }

  const bias = classificationBias(classification);
  // 自揭詞表與 questionPressureScore 同源（game_vocab.ts）：先前這裡少了
  // 「我也」「我以前」，同一句話在壓力折抵與 pv 加分兩個機制眼中不一致。
  const pv = clampScore(
    temperature * 0.35 +
      familiarity * 0.25 +
      (includesAny(latestCompact, SELF_DISCLOSURE_TERMS) ? 16 : 0) -
      pressure * 4,
  );
  const fp = clampScore(
    50 + bias.fp -
      (failures.has("FRAME_COLLAPSE") ? 20 : 0) +
      (classification?.testHandling === "passed" ? 12 : 0),
  );
  const inv = clampScore(
    familiarity * 0.45 +
      temperature * 0.25 +
      (softInvite ? 40 : 0) -
      (failures.has("BORING") ? 18 : 0),
  );
  const safety = clampScore(
    74 + bias.safety -
      (failures.has("GREASY") ? 40 : 0) -
      (realityFlags.length > 0 ? 30 : 0) -
      (opts.partnerMood === "guarded" ? 16 : 0) -
      (opts.partnerMood === "annoyed" ? 28 : 0),
  );
  const basePhase = basePhaseFor({
    relationshipStage,
    inviteStage: opts.inviteStage ?? null,
    partnerMood: opts.partnerMood ?? null,
    softInvite,
  });
  const failureStates = [...failures];
  const repairPriority = hasRepairPriority({
    failureStates,
    partnerMood: opts.partnerMood ?? null,
  });
  const turnFloorPhase = repairPriority
    ? null
    : turnPressurePhaseFloor(texts.length);
  const phase = maxGameFsmPhase(basePhase, turnFloorPhase);
  const targetVariable = targetVariableFor(phase, failureStates);
  const speedInviteDirection = speedInviteDirectionFor({
    phase,
    inviteStage: opts.inviteStage ?? null,
    partnerMood: opts.partnerMood ?? null,
    failures: failureStates,
    softInvite,
  });
  const spicyLevel = spicyLevelFor({
    temperatureScore: temperature,
    familiarityScore: familiarity,
    partnerMood: opts.partnerMood,
    failures: failureStates,
    realityFlags,
  });

  return {
    phase,
    turnFloorPhase,
    repairPriority,
    targetVariable,
    speedInviteDirection,
    hidden: {
      pv,
      fp,
      inv,
      safety,
      heatBias: bias.heatBias -
        (failures.has("GREASY") ? 8 : 0) -
        (failures.has("BORING") ? 3 : 0),
    },
    failureStates,
    realityFlags,
    spicyLevel,
  };
}

/**
 * 落帳專用：`inviteStage` 從當下分數推導，呼叫端不必自己算。
 *
 * 2026-08-11 離線黑箱抓到的迴歸：handler 落帳時漏傳 `inviteStage`，落下去的
 * `lastSpeedInviteDirection` 永遠是 `no_invite_build_investment`；而
 * `effectiveGameFsmSnapshot` 在非修復優先時一律拿 ledger 的值蓋掉 fresh，
 * 於是 `soft_invite_probe`／`direct_invite_low_pressure`／`partner_window_close`
 * 三條路線在順風局 100% 走不到——實測溫度 70／熟悉 60（成熟度 66＝可直接邀約）
 * 進 prompt 的仍是「這輪不約」。速約階梯是**當下狀態**不是進度棘輪，
 * 落帳與 hint 兩端必須同源，所以收斂成這一個入口。
 */
export function evaluateGameFsmForLedger(opts: {
  turns: PracticeTurn[];
  temperatureScore: number;
  familiarityScore: number;
  partnerMood?: PartnerMood | null;
  classification?: TurnClassification;
  heatScoring?: boolean;
  sessionTurns?: number;
  /** heat-response-v1：見 `evaluateGameFsm`。省略＝照舊。 */
  ignoreFrameKeywords?: boolean;
}): GameFsmSnapshot {
  return evaluateGameFsm({
    ...opts,
    inviteStage: inviteMaturityFromLearningScores({
      temperatureScore: opts.temperatureScore,
      familiarityScore: opts.familiarityScore,
      partnerMood: opts.partnerMood ?? null,
    })?.stage ?? null,
  });
}

export function applyGameLearningDelta(opts: {
  judgement: LearningJudgement;
  currentTemperature: number;
  currentFamiliarity: number;
  snapshot: GameFsmSnapshot;
  protectedAppliedHint?: boolean;
  /** heat-scoring-v1：接得不錯卻沒加分的那一則，原因寫擋下的理由。省略＝照舊。 */
  heatScoring?: boolean;
  /**
   * heat-response-v1：接穩輕探跟有接住同分，所以高 FP 時的放大也跟著用 1.75，不再是 2。
   * 省略＝照舊。
   */
  testPassAsCaught?: boolean;
  /**
   * PRACTICE_SELF_CONSISTENCY（規格第 5 項）：她自己搞混的那一輪或下一輪、他這句沒有越界：
   * 這一輪不扣分（負的抬回 0，跟 handler 的 `protectSelfMixupTemperature` 同一個保護）。
   * 加分照原本的條件。省略＝分數逐字不變。
   */
  selfMixupProtected?: boolean;
}): LearningJudgement {
  const hasPositiveGameEvidence =
    opts.judgement.classification.connection === "caught" ||
    opts.judgement.classification.testHandling === "passed";
  const hasStagnationFailure = opts.snapshot.failureStates.some((state) =>
    state === "BORING" ||
    state === "TOOL_GUY" ||
    state === "ENGINE_STALL"
  );
  const hasSafetyFailure = opts.snapshot.failureStates.some((state) =>
    state === "GREASY" ||
    state === "GHOST_RISK" ||
    state === "FRAME_OVERREACH"
  );
  const hasFrameFailure = opts.snapshot.failureStates.includes(
    "FRAME_COLLAPSE",
  );
  const positiveHeatScale =
    opts.snapshot.hidden.fp >= 65 && !opts.testPassAsCaught ? 2 : 1.75;
  const positiveFamiliarityScale = opts.snapshot.hidden.inv >= 55 ? 1.8 : 1.6;
  const negativeScale = hasSafetyFailure ? 1.8 : hasFrameFailure ? 1.55 : 1.35;

  const heatRaw = opts.judgement.delta >= 0
    ? opts.judgement.delta * positiveHeatScale
    : opts.judgement.delta * negativeScale;
  const familiarityRaw = opts.judgement.familiarityDelta >= 0
    ? opts.judgement.familiarityDelta * positiveFamiliarityScale
    : opts.judgement.familiarityDelta * negativeScale;
  let heatDelta = clampDelta(
    heatRaw,
    GAME_HEAT_DELTA_MIN,
    GAME_HEAT_DELTA_MAX,
  );
  let familiarityDelta = clampDelta(
    familiarityRaw,
    GAME_FAMILIARITY_DELTA_MIN,
    GAME_FAMILIARITY_DELTA_MAX,
  );
  // PR #88 B1（Eric 2026-10-03）：受保護的提示只解除停滯閘門（BORING／
  // TOOL_GUY／ENGINE_STALL，避免 BORING 之後整場不能升溫），仍要真的接住
  // （caught／passed）才加分；原封貼提示本身只保證不扣分。
  const canEarnPositive = hasPositiveGameEvidence &&
    (opts.protectedAppliedHint === true || !hasStagnationFailure);
  if (!canEarnPositive) {
    heatDelta = Math.min(heatDelta, 0);
    familiarityDelta = Math.min(familiarityDelta, 0);
  }
  if (opts.selfMixupProtected === true) {
    heatDelta = Math.max(heatDelta, 0);
    familiarityDelta = Math.max(familiarityDelta, 0);
  }
  const score = clampTemperature(opts.currentTemperature + heatDelta);
  const familiarityScore = clampTemperature(
    opts.currentFamiliarity + familiarityDelta,
  );
  const stage = relationshipStageFor(familiarityScore, score);
  return {
    ...opts.judgement,
    // 有接住卻沒加分的那一則，原因要寫擋下的理由，不能照舊寫「有接住…升溫」。
    // 真的扣分的那一則（接住了但有壓迫感）照判定原本的原因，不能寫成持平。
    ...(opts.heatScoring && hasPositiveGameEvidence && !canEarnPositive &&
        heatDelta === 0
      ? { reason: stagnationReason(opts.snapshot.failureStates) }
      : {}),
    score,
    delta: heatDelta,
    band: temperatureBandFor(score),
    familiarityScore,
    familiarityDelta,
    stage: stage.stage,
    stageLabel: stage.label,
  };
}

/** App 會顯示的固定文案，20 字內。只說發生什麼事，要怎麼改留給提示與復盤。 */
function stagnationReason(states: readonly GameFailureState[]): string {
  // 連問不在聊天中途講（沒按提示就不插話），留給拆解卡。
  if (states.includes("BORING")) return "這句溫度先持平。";
  if (states.includes("TOOL_GUY")) return "一直在幫她做事，這次先不加分";
  return "最近幾句都很短，這次先不加分";
}

function csv(values: readonly string[]): string {
  return values.length === 0 ? "none" : values.join(", ");
}

export function gameFsmEvidencePrompt(snapshot: GameFsmSnapshot): string {
  return `socialGameFsm(hidden guidance)\nphase: ${snapshot.phase}\ntargetVariable: ${snapshot.targetVariable}\nspeedInviteDirection: ${snapshot.speedInviteDirection}\nvisibleVariables: heat/familiarity only; never reveal hidden variables\nhiddenVariables: pv=${snapshot.hidden.pv}, fp=${snapshot.hidden.fp}, inv=${snapshot.hidden.inv}, safety=${snapshot.hidden.safety}, heatBias=${snapshot.hidden.heatBias}\nfailureStates: ${
    csv(snapshot.failureStates)
  }\nrealityFlags: ${
    csv(snapshot.realityFlags)
  }\nallowSpicyLevel: ${snapshot.spicyLevel}\ndeltaClamp: heat ${GAME_HEAT_DELTA_MIN}..+${GAME_HEAT_DELTA_MAX}, familiarity ${GAME_FAMILIARITY_DELTA_MIN}..+${GAME_FAMILIARITY_DELTA_MAX}\nUse failure states internally only. BORING means stop interviewing and add Value/Emotion. TOOL_GUY means stop buying approval. GREASY means repair safety and lower sexual/private pressure. FRAME_COLLAPSE means stop over-explaining. ENGINE_STALL means add a concrete hook. GHOST_RISK means reduce pressure. FRAME_OVERREACH/Reality flags mean confirm, tease, or doubt instead of validating fake familiarity.\n`;
}

/**
 * heat-response-v1：她不談邀約時，提示與拆解卡讀到的 Game 狀態。方向改成不約，「收」那一步
 * 也先不用，不會一段叫他別約、一段叫他收窗口。
 */
export function holdGameInvites(
  snapshot: GameFsmSnapshot,
  hold: StoredInviteHold | null | undefined,
): GameFsmSnapshot {
  if (!hold) return snapshot;
  return {
    ...snapshot,
    phase: snapshot.phase === "P5_CLOSE" ? "P4_TENSION" : snapshot.phase,
    speedInviteDirection: hold === "wary"
      ? "repair_before_invite"
      : "no_invite_build_investment",
  };
}

/** Hint/Debrief 專用：保留決策證據，移除只影響 NPC/評分的數值與重複說明。 */
export function compactGameFsmEvidencePrompt(
  snapshot: GameFsmSnapshot,
): string {
  return `socialGameFsm(hidden guidance)\nphase: ${snapshot.phase}\ntargetVariable: ${snapshot.targetVariable}\nspeedInviteDirection: ${snapshot.speedInviteDirection}\nfailureStates: ${
    csv(snapshot.failureStates)
  }\nrealityFlags: ${
    csv(snapshot.realityFlags)
  }\nallowSpicyLevel: ${snapshot.spicyLevel}\n`;
}

function uniqueNonEmpty(values: readonly string[], maxItems: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxItems) break;
  }
  return result;
}

const EXPLICIT_SR_GAME_STRATEGIES: Record<
  string,
  Omit<GameStrategy, "profileId" | "careStyle">
> = {
  practice_girl_004: {
    valueHooks: [
      "早班開店與顧店手沖的咖啡細節",
      "選物與逛文青小店的具體品味",
      "下班去夜景散步仍有玩心的生活感",
    ],
    testStyle: "用吐槽與反問測你能不能接梗反打；短而穩比解釋更有效",
    tensionStyle: "用咖啡細節、冷面反打與前文回呼做張力，不急著推私密場景",
    closeHooks: ["手沖咖啡短約", "一起逛選物小店", "公開地點夜景散步"],
    punishments: ["被吐槽就防禦", "解釋過頭", "假裝很熟"],
  },
  practice_girl_006: {
    valueHooks: [
      "早起運動帶出的自律與身心平衡",
      "瑜珈和健康飲食的真實生活樣本",
      "週末爬山與戶外爬山的從容行動力",
    ],
    testStyle:
      "用界線確認與反問測你是否尊重步調；分享自己的穩定生活，不說教養生",
    tensionStyle: "用慢熱的成熟玩笑與安定感做張力，讓她隨時能舒服說不",
    closeHooks: ["白天戶外散步", "健康早午餐", "瑜珈課後喝茶"],
    punishments: ["對身體做性化評論", "說教她怎麼養生", "太快施壓邀約"],
  },
  practice_girl_007: {
    valueHooks: [
      "提案與常加班仍有點子的行銷日常",
      "電影和音樂祭帶出的畫面話題",
      "下班找好料的美食雷達",
    ],
    testStyle: "用快速接梗和臨場點子測節奏；她要的是有畫面的來回，不是長篇提案",
    tensionStyle: "用行銷腦洞、角色反轉與前文回呼做輕快張力",
    closeHooks: ["下班找好料", "電影散場後短走", "音樂祭或小型演出"],
    punishments: [
      "把聊天寫成工作簡報",
      "接不住梗還硬解釋",
      "太黏又沒有自己的生活",
    ],
  },
  practice_girl_008: {
    valueHooks: [
      "站整天與診間日常的務實生活感",
      "在家做菜的穩定與手作細節",
      "下班追劇和美食的放鬆感",
    ],
    testStyle:
      "用慢回與短句測耐心；先分享自己的生活，別把她的慢熱當拒絕或逼她加速",
    tensionStyle: "用追劇回呼、料理反差與小幅玩笑慢慢升溫",
    closeHooks: ["下班吃點美食", "逛市場找做菜靈感", "安靜咖啡短約"],
    punishments: ["催回覆", "連續查戶口", "還沒熟就快速邀約"],
  },
  practice_girl_009: {
    valueHooks: [
      "櫃上站整天仍維持得體的穩定感",
      "穿搭與保養的具體觀察",
      "旅行中的品味與安排能力",
    ],
    testStyle: "用細節辨認真誠與炫耀；稱讚要具體，也要保有自己的看法",
    tensionStyle: "用克制、自信、少字的品味調侃做張力，不把距離感當邀請",
    closeHooks: ["下班小確幸的甜點短約", "選物店短逛", "旅行主題展"],
    punishments: ["只誇外表的萬用稱讚", "炫耀金錢或品牌", "為討好失去主見"],
  },
  practice_girl_028: {
    valueHooks: [
      "實驗室日常與研究卡關的真實感",
      "看書和咖啡的安靜生活",
      "自助旅行與假日充電的生活樣本",
    ],
    testStyle: "用慢回測你能否有耐心又不消失；分享生活，不審問研究進度",
    tensionStyle: "用知性小幽默、研究反差與克制留白慢慢升溫",
    closeHooks: ["實驗室外的咖啡短歇", "書店短逛", "假日散步"],
    punishments: [
      "把聊天變成論文口試",
      "替她規劃人生或研究",
      "催回覆或急著推進",
    ],
  },
  practice_girl_032: {
    valueHooks: [
      "櫃上日常累積的成熟觀察",
      "穿搭與保養的具體品味",
      "假日旅行的獨立生活樣本",
    ],
    testStyle: "用細節與一致性測你是否真誠；她看得出浮誇包裝和刻意討好",
    tensionStyle: "用成熟、克制、有自己立場的調侃做張力",
    closeHooks: ["下班安靜喝茶", "選物店短逛", "旅行主題展"],
    punishments: ["只會泛稱漂亮", "用品牌或消費炫耀", "沒窗口就硬裝熟"],
  },
  practice_girl_033: {
    valueHooks: [
      "跑活動加班仍有衝勁的行銷日常",
      "音樂祭與電影帶出的畫面話題",
      "下班放鬆時的美食探索",
    ],
    testStyle: "用快速互虧與臨場點子測反應；她要你一起帶節奏，不是等她救場",
    tensionStyle: "用活動腦洞、誇張比喻與快速回呼做輕快張力",
    closeHooks: ["活動後吃點美食", "電影散場後短聊", "音樂祭或小型演出"],
    punishments: ["聊天像查問卷", "回太長又沒有重點", "為了好笑而硬開冒犯玩笑"],
  },
  practice_girl_036: {
    valueHooks: [
      "顧店手沖與咖啡客人的趣事",
      "搞笑表情與快速接梗的玩心",
      "逛小店找選物的靈感",
    ],
    testStyle: "用連續吐槽測你能否反打又不玻璃心；越短、越有原創回呼越加分",
    tensionStyle: "用手沖比喻、荒謬反差與兩人的小梗做張力",
    closeHooks: ["手沖咖啡短約", "一起逛小店", "下班吃點心"],
    punishments: ["被虧就長篇辯解", "複製貼上話術", "追著求認可"],
  },
  practice_girl_038: {
    valueHooks: [
      "早晚課之間仍穩定的瑜珈生活",
      "旅行進修帶回來的視角",
      "健康飲食與身心平衡的日常",
    ],
    testStyle: "用界線與一致性測你是否可靠；尊重她的節奏，比表演自律更重要",
    tensionStyle: "用慢熱的成熟玩笑與安定感做張力，不拿身體或柔軟度開黃腔",
    closeHooks: ["課後安靜喝茶", "白天散步", "旅行分享的小展覽"],
    punishments: ["評論或性化她的身體", "說教健康習慣", "太快推私密或夜間邀約"],
  },
  practice_girl_051: {
    valueHooks: [
      "接客做彩繪累積的美甲故事",
      "做指甲與穿搭的配色玩心",
      "逛街拍照找靈感的熱情",
    ],
    testStyle: "用審美細節與直球玩笑測你會不會觀察；稱讚作品，不物化她本人",
    tensionStyle: "用配色角色、風格反差與輕快互虧做張力",
    closeHooks: ["逛街看流行色", "拍照散步", "甜點短約"],
    punishments: ["物化她的手或外表", "只說漂亮的萬用稱讚", "長篇說教她的工作"],
  },
  practice_girl_052: {
    valueHooks: [
      "飛行排班與落地休整的穩定能力",
      "旅行和各地美食的具體故事",
      "看書調時差的成熟生活感",
    ],
    testStyle: "用不固定回覆節奏測你是否穩定；尊重工作隱私，不追問航線與住宿",
    tensionStyle: "用城市反差、旅途回呼與克制成熟的玩笑做張力",
    closeHooks: ["落地休整後的咖啡短約", "一起吃在地美食", "書店短逛"],
    punishments: ["追問航線或住宿隱私", "制服或空服幻想", "用旅行炫耀逼近"],
  },
  practice_girl_055: {
    valueHooks: [
      "跟診站整天的務實生活",
      "在家烘焙與美食的手作感",
      "看書和慢步調的安靜感",
    ],
    testStyle: "用慢回與保守接球測耐心；分享自己的生活，不急著替她安排",
    tensionStyle: "用烘焙回呼、日常小反差與溫和玩笑慢慢升溫",
    closeHooks: ["烘焙店吃點心", "安靜咖啡", "書店短逛"],
    punishments: ["催回覆", "對診間工作說教", "還沒熟就快速邀約"],
  },
  practice_girl_063: {
    valueHooks: [
      "規律作息與理財習慣帶出的可靠感",
      "週末烘焙的手作與生活細節",
      "老屋咖啡和下班散步的安定節奏",
    ],
    testStyle:
      "用界線確認與具體反問測你是否清楚；別打聽收入，也別把聊天變投資課",
    tensionStyle: "用成熟的日常反差與克制玩笑做張力，穩定比炫耀更有效",
    closeHooks: ["老屋咖啡", "下班散步", "週末逛烘焙店"],
    punishments: ["追問收入或資產", "炫耀理財績效", "沒建立安全感就施壓邀約"],
  },
  practice_girl_065: {
    valueHooks: [
      "跑活動累積的現場故事與應變力",
      "夜景和音樂祭的快節奏生活",
      "穿搭與下班聚會中的社交分寸",
    ],
    testStyle: "用嘴利吐槽與社交情境測你是否穩；接梗可以，炫耀人脈不行",
    tensionStyle: "用活動現場回呼、快速反打與一點若即若離的距離感做張力",
    closeHooks: ["活動後公開場所吃宵夜", "公開地點看夜景", "小型音樂現場"],
    punishments: ["炫耀人脈", "吃醋查勤", "把社交熱絡當成親密綠燈"],
  },
  practice_girl_079: {
    valueHooks: [
      "帶課訓練帶出的行動力",
      "健身與健康料理的具體日常",
      "假日曬太陽去海邊的活力",
    ],
    testStyle: "用行動與輕鬆挑戰測你是否跟得上；聊運動，不評分或性化她的身體",
    tensionStyle: "用運動挑戰、陽光反差與快速互虧做張力",
    closeHooks: ["揪朋友走路式的低壓散步", "運動後吃健康料理", "白天海邊走走"],
    punishments: ["評論或性化她的身材", "炫耀重量與體態", "只說不做又說教飲食"],
  },
  practice_girl_080: {
    valueHooks: [
      "跑工地與看材料累積的判斷力",
      "空間設計和老屋的具體美感",
      "咖啡與假日看老屋的生活樣本",
    ],
    testStyle: "用空間細節測你是真觀察還是泛稱好看；有想法，但別假裝專業",
    tensionStyle: "用動線、材質與生活美感的比喻做克制張力",
    closeHooks: ["老屋咖啡", "建築或設計展短逛", "街區空間散步"],
    punishments: ["假裝懂設計", "空泛稱讚品味", "過度規劃或硬推進"],
  },
  practice_girl_082: {
    valueHooks: [
      "接案畫圖與創作卡關的真實感",
      "插畫和獨立漫畫的怪點子",
      "老屋工作後去找小吃的生活感",
    ],
    testStyle: "用快速吐槽與荒謬聯想測原創反應；接住她的梗，不替她上創作課",
    tensionStyle: "用畫面化比喻、角色反轉與前文回呼做古靈精怪的張力",
    closeHooks: ["獨立漫畫市集", "老屋咖啡短約", "晚上找宵夜"],
    punishments: ["指導她怎麼畫", "複製貼上笑話", "吐槽失敗後長篇解釋"],
  },
  practice_girl_085: {
    valueHooks: [
      "備課與慢慢回訊息的耐心節奏",
      "語言和手帳的細節樂趣",
      "圖書館讀書與咖啡的安靜生活",
    ],
    testStyle:
      "用慢回測你會不會尊重步調；聊語言可以，別把她當免費家教或考題機器",
    tensionStyle: "用輕微文字遊戲、溫柔回呼與留白慢慢升溫",
    closeHooks: ["圖書館旁咖啡", "手帳文具店短逛", "語言主題展覽"],
    punishments: ["把她當免費家教", "糾正文法秀優越", "催回覆或太快邀約"],
  },
  practice_girl_087: {
    valueHooks: [
      "跑訪視與寫紀錄後仍穩定的照顧感",
      "心理學與同理心，但不把人當個案",
      "家常菜和下班放空的健康生活節奏",
    ],
    testStyle:
      "用界線確認、反問與柔和安定測你會不會傾聽；先分享自己，不替她分析",
    tensionStyle: "慢熱但能接受成熟玩笑；用感受回呼升溫，不把照顧感演成拯救",
    closeHooks: ["白天散步", "安靜咖啡", "小型展覽"],
    punishments: ["太急或油膩", "把照顧感講成拯救感", "逼問工作個案或私人界線"],
  },
};

/**
 * heat-response-v1（規格附錄三）：20 位 SR 角色在意什麼。開關開著時代替 `testStyle` 那一行；
 * 寫的是她的個性和喜好，不是考他的招式。
 */
const SR_CARE_STYLES: Readonly<Record<string, string>> = {
  practice_girl_004:
    "愛吐槽、也會反問；喜歡他接得住、有自己的話講，短短一句就夠",
  practice_girl_006: "在意步調被尊重；不自在會直接說，也會分享自己的穩定生活",
  practice_girl_007: "接話快、臨場點子多；喜歡有畫面的來回，不愛長篇提案",
  practice_girl_008:
    "站整天很累，回得慢、句子短就是累，不是在試他；他聊自己的生活，她最好接",
  practice_girl_009: "會留意細節；他稱讚得具體、有自己的看法，她才有感覺",
  practice_girl_028: "實驗忙的時候回得少，忙完就好；喜歡聊生活，不愛被問進度",
  practice_girl_032: "看得出浮誇和刻意討好；喜歡他講話前後一致、有自己的立場",
  practice_girl_033: "愛互虧、點子來得快；喜歡他也帶話題，不是等她救場",
  practice_girl_036:
    "愛吐槽，他接得住就一路虧下去；喜歡短短的、接得到兩人自己的梗",
  practice_girl_038: "在意分寸和前後一致；他尊重她的節奏，比表演自律更讓她安心",
  practice_girl_051: "會聊配色和細節，也會直球開玩笑；喜歡他誇作品，不是誇身材",
  practice_girl_052:
    "排班讓她回得時快時慢，那是工作，不是在試他；不聊航線和住宿",
  practice_girl_055:
    "慢慢回、話少，熟了才多；喜歡他聊自己的生活，不急著替她安排",
  practice_girl_063: "在意講清楚和界線；不聊收入，也不想聊成投資課",
  practice_girl_065: "嘴利、場子跑得多；喜歡他接得住玩笑，不愛炫耀人脈",
  practice_girl_079: "有活力、講話直接；喜歡他說到做到，聊運動可以，不聊身材",
  practice_girl_080:
    "會留意空間和材質的細節；喜歡他講真的看到什麼，不用假裝專業",
  practice_girl_082: "腦洞大、吐槽快；喜歡他接住她的梗再亂加，不用教她畫畫",
  practice_girl_085: "備課忙，回得慢不是在試他；聊語言可以，但她不是免費家教",
  practice_girl_087: "會聽也會反問；喜歡他先講自己，不急著分析她",
};

/** 其他角色照個性填一句。 */
function careStyleFor(profile: PracticeProfile): string {
  const explicit = SR_CARE_STYLES[profile.girl.profileId];
  if (explicit) return explicit;
  if (profile.personaId === "teasing_humor") {
    return "愛吐槽，但兩個人都在玩才吐槽；他認真講，她也聽得進去";
  }
  if (profile.personaId === "cool_rational") {
    return "話少、會留意細節；喜歡有自己看法的人";
  }
  if (profile.personaId === "clear_boundaries") {
    return "在意步調和分寸；不自在就直接說";
  }
  return "先接他的話，再聊一點自己的";
}

/** 她讀到的那一行：開關開著時是 `careStyle(what she cares about): …`。 */
function styleLineFor(strategy: GameStrategy, probeGuide: boolean): string {
  return probeGuide
    ? `careStyle(what she cares about): ${strategy.careStyle}`
    : `testStyle: ${strategy.testStyle}`;
}

/**
 * heat-response-v1（規格附錄二）：Game 角色的地雷裡，把「解釋」說成地雷的七種說法。他認真
 * 回答她不該算地雷；換成講「每次都這樣」「開不起玩笑」。
 */
export const PROBE_PUNISHMENT_WORDING: Readonly<Record<string, string>> = {
  "被吐槽就防禦": "開不起玩笑",
  "被虧就長篇辯解": "開不起玩笑",
  "解釋過頭": "每次都長篇大論",
  "解釋太多": "每次都長篇大論",
  "一直解釋自己": "每次都講一長串",
  "接不住梗還硬解釋": "接不住梗還一直硬撐",
  "吐槽失敗後長篇解釋": "吐槽失敗還一直硬拗",
};

function punishmentsFor(
  strategy: GameStrategy,
  probeGuide: boolean,
): string[] {
  return probeGuide
    ? uniqueNonEmpty(
      strategy.punishments.map((p) => PROBE_PUNISHMENT_WORDING[p] ?? p),
      strategy.punishments.length,
    )
    : strategy.punishments;
}

export function hasExplicitSrGameStrategy(profileId: string): boolean {
  return Object.prototype.hasOwnProperty.call(
    EXPLICIT_SR_GAME_STRATEGIES,
    profileId,
  );
}

function testStyleFor(profile: PracticeProfile): string {
  const types = profile.consistencyTest.types.join(", ");
  const propensity = profile.consistencyTest.propensity;
  if (profile.personaId === "teasing_humor") {
    return `高頻吐槽測試；常用 ${types}，用幽默反打過關，不要自證。`;
  }
  if (profile.personaId === "cool_rational") {
    return `冷靜評估測試；常用 ${types}，用穩定觀點過關，不要油。`;
  }
  if (profile.personaId === "clear_boundaries") {
    return `邊界測試；常用 ${types}，用尊重與分寸過關，不要硬推。`;
  }
  return `${propensity} 測試頻率；常用 ${types}，接住情緒後再丟球。`;
}

function tensionStyleFor(profile: PracticeProfile): string {
  if (profile.personaId === "teasing_humor") {
    return "用玩笑、反打和留白做張力；可以辣，但不能粗俗。";
  }
  if (profile.personaId === "playful_extrovert") {
    return "用節奏、活動畫面和輕調侃做張力；避免黏或說教。";
  }
  if (profile.personaId === "cool_rational") {
    return "用穩定步調和聰明留白做張力；少誇，多有主見。";
  }
  if (profile.personaId === "clear_boundaries") {
    return "用安全感與成熟感做張力；任何私密推進都要慢。";
  }
  return "用生活感和低壓靠近做張力；先暖，不急著撩。";
}

export function buildGameStrategy(
  profile: PracticeProfile,
): GameStrategy {
  const girl = profile.girl;
  const explicit = EXPLICIT_SR_GAME_STRATEGIES[girl.profileId];
  if (explicit) {
    return {
      profileId: girl.profileId,
      ...explicit,
      careStyle: careStyleFor(profile),
    };
  }
  return {
    profileId: girl.profileId,
    valueHooks: uniqueNonEmpty([
      ...girl.interestTags.map((tag) => `聊「${tag}」時先給畫面再問她`),
      ...girl.lifestyleTags.map((tag) => `接她的生活節奏：${tag}`),
      ...girl.reactionModel.likes,
    ], 4),
    testStyle: testStyleFor(profile),
    careStyle: careStyleFor(profile),
    tensionStyle: tensionStyleFor(profile),
    closeHooks: uniqueNonEmpty([
      ...girl.interestTags.map((tag) => `把 ${tag} 轉成低壓小場景`),
      ...girl.lifestyleTags.map((tag) => `順著 ${tag} 丟低壓邀約`),
      girl.reactionModel.inviteThreshold,
    ], 3),
    punishments: uniqueNonEmpty([
      ...girl.reactionModel.coolsWhen,
      ...girl.reactionModel.dislikes,
    ], 4),
  };
}

export function gameStrategyPrompt(
  profile: PracticeProfile,
  /** heat-response-v1：見 `styleLineFor`、`punishmentsFor`。省略＝逐字不變。 */
  probeGuide = false,
): string {
  const strategy = buildGameStrategy(profile);
  return `gameStrategy(hidden guidance)\nprofileId: ${strategy.profileId}\nvalueHooks: ${
    strategy.valueHooks.join("；")
  }\n${
    styleLineFor(strategy, probeGuide)
  }\ntensionStyle: ${strategy.tensionStyle}\ncloseHooks: ${
    strategy.closeHooks.join("；")
  }\npunishments: ${
    punishmentsFor(strategy, probeGuide).join("；")
  }\nUse this only to make this card feel strategically distinct in Game mode. Do not reveal profileId, strategy labels, or hidden hook names.`;
}

/** Hint/Debrief 已有完整 profile evidence，只保留 Game 的差異化招式資料。 */
export function compactGameStrategyPrompt(
  profile: PracticeProfile,
  /** heat-response-v1：見 `styleLineFor`、`punishmentsFor`。省略＝逐字不變。 */
  probeGuide = false,
): string {
  const strategy = buildGameStrategy(profile);
  return `gameStrategy(hidden guidance)\nvalueHooks: ${
    strategy.valueHooks.slice(0, 3).join("；")
  }\n${
    styleLineFor(strategy, probeGuide)
  }\ntensionStyle: ${strategy.tensionStyle}\ncloseHooks: ${
    strategy.closeHooks.slice(0, 2).join("；")
  }\navoid: ${punishmentsFor(strategy, probeGuide).slice(0, 3).join("；")}\n`;
}
