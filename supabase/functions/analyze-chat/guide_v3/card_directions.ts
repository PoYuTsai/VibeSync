// 回覆卡的走向（開關 ANALYZE_GUIDE_V3_DIRECTIONS；Bruce 2026-11-09 交來的統整報告
// 〈對話分析回覆卡統整報告〉第 6 節，規格 docs/plans/2026-11-09-reply-card-directions-spec.md）。
//
// 一組卡長得差不多，是因為程式交給每張卡的工作單幾乎一樣。這裡替接住卡（整組共鳴時是
// 共鳴卡）多交代「接住之後往哪聊」：同一個他，這次可以怎麼聊；不換人設、不加技巧。
// 走向只看這次有沒有素材才排，不抽籤；不夠分就從最後面的接住卡拿掉，最少留 3 張。
// 推進、收、帶張力、她開心分享的那張共鳴、甜話短回那張都有自己的方向，不動。
// 條件全部用讀局面現有的標記判斷，讀局面不加欄位。
//
// 2026-11-09 付費比較（dir-r1）後兩處跟報告預設不同（Eric「改完就跑」）：
// - 第一張接住維持現況的寫法、不給走向。報告排「說他的」是因為它最接近今天的接住、第一張
//  （App 的 AI 推薦）變動最小；實測她問他時「說他的」常只講感受不回答（15/36 沒接住），
//   第一張沒接住 8/63 → 14/63。A5 接住本來就是往上加他的反應或看法，所以先後裡不再排說他的。
// - 她直接問他時不排「兩個人」：實測 16 張 9 張沒接住、6 張寫成約她，全在她問他的題目。
// 第二次付費比較（dir-r2）後再調一處，只在她問他問題時（讀局面判她直接問他，或她最想聽他回的
// 那句標成問他）：「問下去」先回答她問的再反問（逐張讀：沒接住的 6 張有 3 張是沒答就反問）；
// 不排「停在這」（她問他意見時跟第一張幾乎一樣，盲選 12 組有 5 組），寧可少一張。
// 2026-11-10 拿掉共鳴的「顧一下她」：#120 盲選第 10 組（她被主管罵）Bruce 選現況，回 10A，
// 說那張關心不好（寫成叫她吃東西、洗澡、問晚上吃什麼）。共鳴照報告剩下的先後排：站她那邊、
// 陪著她、停在這；深夜只剩陪著她，不夠分照常從後面拿掉、最少 3 張。
// 同一天 Bruce 看過新的第 10 組再回（#120）：替她出氣跟陪著她都在認同、安慰她，往下聊的方向
// 差不多，建議其中一張換成能讓她繼續說的（Eric「照預設」）。第二張改成「讓她繼續說」，可以問一句；
// 她在問他、踩煞車、大笑收尾、在退或紅燈時不問，那張照舊是陪著她。深夜照舊只排陪著她。
//
// 去尷尬（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX；Bruce 2026-11-21 要求把 11/20 盲選 19 張尷尬卡的原因從提示詞拿掉）：
// - 她心情差時不排「讓她繼續說」，只出替她出氣和短短接一下兩張（Eric 11/18 第二刀；Bruce 11/18「後半句的問句本身就多餘」；
//   11/17 基準與 11/20 盲選「讓她繼續說」6 張有 5 張尷尬，3 張是二選一）。
// - 「問下去」不再寫「問的是她話裡提到的東西」（11/20 線上版第 10、11、12 題拿她順口提到的爺爺、網友、室友來問，3 張都尷尬），
//   改成她講的那件事裡有他真的想知道的才問、不硬塞兩個選項；她虧他、試探、誇他、示好時不排（那幾題要的是順著她，不是追問）。
// 沒開跟今天一字不差。
//
// 去尷尬第二刀（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX_2，只在去尷尬也開時有作用；Bruce 2026-11-22 要求照比例拿掉 11/21 盲選
// 去尷尬組還剩的 7 張尷尬卡的原因）：
// - 帶張力兩版都是 5 張 3 張尷尬，尷尬的都在她問他事情、約他、誇他的題（第 1、3、12 題）；她分享糗事、虧他時的帶張力有被
//   打勾（第 8、10 題）。所以只在她問他、她開窗或有推進、標到 B04（她誇他）時把帶張力換成接住，再照接住分走向。
// - 她誇他、討他的看法、不好意思自己聊太多（B04、B44、B46）時，接住、共鳴、帶張力都不問問題（第 12 題轉去問她的兩張）。
// - 她回很短或很冷（黃燈、B05、B07）時不排「問下去」（第 2 題她冷淡還追問）。

import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  type AnswerLine,
  assignAnswers,
  type CardDirection,
  type CardSpec,
  herAskedHimDirectly,
  type PushAction,
} from "./rules.ts";

/// 寫卡看到的「接下來」。只講形狀、不放例句（例句會被照抄）。接另一則的句子要引她的
/// 原句，由規格行組（two_stage_prompts.ts directionPart）。
export const DIRECTION_TEXT: Readonly<
  Record<Exclude<CardDirection, "接另一則">, string>
> = {
  說他的: "說他自己對這件事的感受或看法（照「他的事怎麼寫」），說完就停",
  問下去:
    "先給一句他的反應，再順著她這則問一個她一句就能回的小問題，問的是她話裡提到的東西",
  兩個人: "把他跟她放進同一個輕鬆或好笑的畫面；不約時間，也不說要替她做什麼",
  停在這: "短短一兩句就好，不另外開新的話題",
  站她那邊: "站她那邊，替她說出不公平的地方，可以誇張一點",
  讓她繼續說:
    "接住她之後問一句，讓她想說就能接著說：問她發生什麼事，或讓她選要他陪著罵還是聽她說；不給建議",
  陪著她: "接住她現在的感受，陪著就好，不問經過、不給建議",
};

/// 她問他問題時的「問下去」：先答再問（dir-r2：沒答就反問，例如她問店在哪，卡片反問她想吃什麼）。
export const DIRECTION_TEXT_ANSWER_FIRST =
  "先回答她問的，再順著她這則問一個她一句就能回的小問題，問的是她話裡提到的東西";

/// 去尷尬（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX）的「問下去」：她講的那件事裡有他真的想知道的才問、不硬塞兩個選項，
/// 沒有就停。不再寫「問的是她話裡提到的東西」（寫卡會挑她順口提到的人或字眼來問）。
export const AWKWARD_FIX_ASK_TEXT =
  "先給一句他的反應；她講的那件事裡有他真的想知道的，才順著問一個她一句就能回的小問題，不硬塞兩個選項；沒有就停在反應";

/// 去尷尬的「問下去」，她問他問題時：先答再看要不要問。
export const AWKWARD_FIX_ASK_TEXT_ANSWER_FIRST =
  "先回答她問的；她講的那件事裡有他真的想知道的，才順著問一個她一句就能回的小問題，不硬塞兩個選項；沒有就停在答案";

/// 接另一則的開頭，後面接引她的原句。
export const ANOTHER_LINE_PREFIX = "第二則接她的";

/// 走向不夠分、只剩 3 張還得重複時加在後面。
export const DIRECTION_REPEAT_NOTE = "落點要跟前面同走向的那張不同";

/// 說明步驟看到的白話說法（報告 6.2「用戶看得懂的說法」）。
export const DIRECTION_LABEL: Readonly<Record<CardDirection, string>> = {
  說他的: "說你的感受或看法",
  問下去: "順著她問",
  接另一則: "回她另一句",
  兩個人: "把你們放進同一個畫面",
  停在這: "短短接一下",
  站她那邊: "替她出氣",
  讓她繼續說: "讓她繼續說",
  陪著她: "陪著她",
};

/// 問句額度（報告 6.2）。
export const DIRECTION_QUESTIONS: Readonly<Record<CardDirection, 0 | 1>> = {
  說他的: 0,
  問下去: 1,
  接另一則: 1,
  兩個人: 0,
  停在這: 0,
  站她那邊: 0,
  讓她繼續說: 1,
  陪著她: 0,
};

/// 規格標題多的那一句（報告 6.5 的 B2 臂，開關 ANALYZE_GUIDE_V3_DIRECTIONS_NOTE）。
export const DIRECTIONS_CARDS_NOTE =
  "每張照自己的「接下來」寫；接住她那則可以直接寫在那句裡，不用每張先回一句客套。";

/// 上面這些只有提示詞會寫的長句：抄進卡片就拿掉那張（說明步驟另有自己的哨兵）。
export const DIRECTION_WRITER_SENTINELS: readonly string[] = [
  ...Object.values(DIRECTION_TEXT),
  DIRECTION_TEXT_ANSWER_FIRST,
  DIRECTION_REPEAT_NOTE,
];

/// 去尷尬開時多比的哨兵：上面兩句「問下去」只有提示詞會寫，抄進卡片就拿掉那張。
export const AWKWARD_FIX_DIRECTION_SENTINELS: readonly string[] = [
  AWKWARD_FIX_ASK_TEXT,
  AWKWARD_FIX_ASK_TEXT_ANSWER_FIRST,
];

/// 規格標題那一句也開時多比的哨兵。
export const DIRECTIONS_NOTE_SENTINELS: readonly string[] = [
  DIRECTIONS_CARDS_NOTE,
];

/// 不排「兩個人」的條目（報告 6.2）：慢一點、對方說太快了、她解釋自己等。
const NO_TWO_PEOPLE_ENTRIES: readonly string[] = [
  "B33",
  "B34",
  "B43",
  "B44",
  "B45",
  "B46",
];

/// 去尷尬開時不排「問下去」的條目：她誇他（B04）、問他是不是很受歡迎（B19）、問他是不是在撩她（B24）、說他討厭（B25）、
/// 討他的看法（B44）、對自己的投入不好意思（B46）。她在示好或鬧他，要的是順著她，追問會讓情緒斷掉（Bruce 第 4、5 輪）。
const NO_ASK_ENTRIES: readonly string[] = [
  "B04",
  "B19",
  "B24",
  "B25",
  "B44",
  "B46",
];

/// 去尷尬第二刀：標到這幾條時帶張力換成接住（她誇他；B43–B46 本來就不排帶張力，見 rules.ts NO_TENSION_ENTRIES）。
const NO_TENSION_ENTRIES_2: readonly string[] = ["B04"];

/// 去尷尬第二刀：她在鬧他、撩他的這幾條（問他是不是很受歡迎、是不是在撩她、說他討厭），程式也算「她直接問他」，但條目本來就是
/// 順著再鬧一點，照舊可以排帶張力。
const PLAYFUL_ENTRIES: readonly string[] = ["B19", "B24", "B25"];

/// 去尷尬第二刀：標到這幾條時接住、共鳴、帶張力都不問問題（她誇他、討他的看法、不好意思自己聊太多）。
const NO_QUESTION_ENTRIES: readonly string[] = ["B04", "B44", "B46"];

/// 去尷尬第二刀：她回很短、很冷時不排問下去（B05 她回很短、B07 她有回但很冷）。
const COLD_ENTRIES: readonly string[] = ["B05", "B07"];

export interface ArrangeDirectionsOptions {
  /// 去尷尬（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX）：她心情差不排讓她繼續說、只出兩張；問下去少排幾種局面。沒給跟今天一樣。
  readonly awkwardFix?: boolean;
  /// 去尷尬第二刀（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX_2）：只在 awkwardFix 也開時有作用。沒給跟只開去尷尬一樣。
  readonly awkwardFix2?: boolean;
}

export interface DirectionStats {
  /// 這組用到幾種走向。
  readonly kinds: number;
  /// 走向不夠分而拿掉的卡。
  readonly dropped: number;
  /// 只剩 3 張還得重複走向的卡。
  readonly repeated: number;
}

type Tags = Pick<
  ReadTags,
  | "light"
  | "herMove"
  | "herMoodBad"
  | "drunkOrLateNight"
  | "retreating"
  | "risk"
  | "replyWillingness"
  | "matchedEntries"
>;

/// 第二張起的接住卡的走向先後（報告 6.4 拿掉「說他的」：第一張接住維持現況，就是他的反應或看法）。
function acceptOrder(tags: Tags, hasPush: boolean): CardDirection[] {
  if (tags.drunkOrLateNight) return ["停在這"];
  if (tags.herMove === "煞車") return ["停在這"];
  if (tags.light === "red") return ["接另一則"];
  if (tags.light === "yellow") return ["接另一則", "問下去", "停在這"];
  if (tags.herMove === "大笑收尾") return ["接另一則", "兩個人"];
  if (tags.herMove === "開窗" || hasPush) {
    return ["問下去", "接另一則", "停在這"];
  }
  if (tags.herMove === "調侃" || tags.herMove === "試探") {
    return ["停在這", "問下去", "接另一則", "兩個人"];
  }
  return ["問下去", "接另一則", "兩個人", "停在這"];
}

/// 共鳴的先後：第二張讓她繼續說，不能問她時照舊陪著她（Bruce 2026-11-10 #120）。
/// 去尷尬開時（Eric 11/18 第二刀）：只有替她出氣和短短接一下兩張；不能排短短接一下時換陪著她。
function warmOrder(
  tags: Tags,
  ok: (direction: CardDirection) => boolean,
  awkwardFix: boolean,
): CardDirection[] {
  if (tags.drunkOrLateNight) return ["陪著她"];
  if (awkwardFix) return ["站她那邊", ok("停在這") ? "停在這" : "陪著她"];
  return ["站她那邊", ok("讓她繼續說") ? "讓她繼續說" : "陪著她", "停在這"];
}

type Group = {
  hasPush: boolean;
  hasClose: boolean;
  sheAsked: boolean;
  awkwardFix: boolean;
  awkwardFix2: boolean;
};

/// 報告 6.2 的條件，加 dir-r1、dir-r2 後她問他問題時的兩條，與 2026-11-10 讓她繼續說的條件。
function allowed(
  direction: CardDirection,
  tags: Tags,
  group: Group,
): boolean {
  if (direction === "停在這") return !group.hasClose && !group.sheAsked;
  if (direction === "讓她繼續說") {
    // 去尷尬開時不排（warmOrder 本來就不列，這裡再擋一次）。
    if (group.awkwardFix) return false;
    // 跟問下去一樣，她煞車、大笑收尾、紅燈時不問；她在問他（要先答她）、在退時也不問。
    return !group.sheAsked && !tags.retreating && tags.herMove !== "煞車" &&
      tags.herMove !== "大笑收尾" && tags.light !== "red";
  }
  if (direction === "問下去") {
    const base = tags.herMove !== "煞車" && tags.herMove !== "大笑收尾" &&
      !tags.herMoodBad && tags.light !== "red";
    if (!group.awkwardFix) return base;
    // 去尷尬：她虧他、試探他、誇他或示好時不排（11/20 盲選第 10、11、12 題）。
    const matched = new Set(tags.matchedEntries.map((m) => m.trim()));
    const fixed = base && tags.herMove !== "調侃" &&
      tags.herMove !== "試探" &&
      !NO_ASK_ENTRIES.some((id) => matched.has(id));
    if (!group.awkwardFix2) return fixed;
    // 去尷尬第二刀：她回很短、很冷時也不排（11/21 盲選第 2 題）。
    return fixed && tags.light !== "yellow" &&
      !COLD_ENTRIES.some((id) => matched.has(id));
  }
  if (direction === "兩個人") {
    const matched = new Set(tags.matchedEntries.map((m) => m.trim()));
    return tags.light === "green" && tags.replyWillingness === "high" &&
      !group.hasPush && !tags.retreating && !tags.risk && !tags.herMoodBad &&
      !tags.drunkOrLateNight && !group.sheAsked &&
      !NO_TWO_PEOPLE_ENTRIES.some((id) => matched.has(id));
  }
  return true;
}

/// 她這一輪除了每張先回的那句，還有哪些有字、值得接的句子（照 assignAnswers 的先後）。
/// taken 是第一張接住（維持現況）已經順帶的那句，不再另外排一張接它。
function otherLines(
  twoStage: TwoStageTags,
  herLatest: readonly string[],
  taken?: number,
): AnswerLine[] {
  const seen = new Set<number>(taken === undefined ? [] : [taken]);
  const out: AnswerLine[] = [];
  for (
    const answer of assignAnswers(
      Math.max(1, twoStage.worthyLines.length),
      twoStage.worthyLines,
      herLatest,
    )
  ) {
    const extra = answer?.extra;
    if (extra && !seen.has(extra.line)) {
      seen.add(extra.line);
      out.push(extra);
    }
  }
  return out;
}

type Slot = { direction: CardDirection; line?: AnswerLine };

/// 走向的先後，接另一則依她其他值得接的句子展開，一句一個。
function expand(
  order: readonly CardDirection[],
  lines: readonly AnswerLine[],
  ok: (direction: CardDirection) => boolean,
): Slot[] {
  return order.filter(ok).flatMap((direction): Slot[] =>
    direction === "接另一則"
      ? lines.map((line) => ({ direction, line }))
      : [{ direction }]
  );
}

function directed(
  spec: CardSpec,
  slot: Slot,
  repeat: boolean,
  sheAsked: boolean,
): CardSpec {
  const main = spec.answer?.main;
  const answer = main
    ? { answer: slot.line ? { main, extra: slot.line } : { main } }
    : {};
  const { answer: _old, ...rest } = spec;
  return {
    ...rest,
    ...answer,
    angle: 0,
    questionBudget: DIRECTION_QUESTIONS[slot.direction],
    direction: slot.direction,
    ...(repeat ? { directionRepeat: true as const } : {}),
    ...(sheAsked && slot.direction === "問下去"
      ? { directionAnswerFirst: true as const }
      : {}),
  };
}

/// 她問他問題：讀局面判她直接問他，或她這一輪最想聽他回的那句（每張的「這張接」）標成問他。
function askedHim(
  specs: readonly CardSpec[],
  tags: Tags,
  twoStage: TwoStageTags,
): boolean {
  const mainLine = specs.find((spec) => spec.answer?.main)?.answer?.main.line;
  const mainKind = twoStage.worthyLines.find((w) => w.line === mainLine)?.kind;
  return herAskedHimDirectly(tags) || mainKind === "問他";
}

/// 照報告 6.3 排走向。specs 是 withAnswers（含甜話短回）排好的卡；換地方的固定排法不動。
export function arrangeDirections(
  specs: readonly CardSpec[],
  tags: Tags,
  push: PushAction | null,
  twoStage: TwoStageTags,
  herLatest: readonly string[],
  options: ArrangeDirectionsOptions = {},
): { readonly specs: CardSpec[]; readonly stats: DirectionStats | null } {
  const awkwardFix = options.awkwardFix === true;
  const awkwardFix2 = awkwardFix && options.awkwardFix2 === true;
  if (specs.length < 2 || push === "換地方") {
    return { specs: [...specs], stats: null };
  }
  // D6：5 張具體邀約的第二張推進改成一張接住，再分走向。
  let pushes = 0;
  const d6 = specs.map((spec): CardSpec => {
    if (spec.task !== "推進") return spec;
    pushes++;
    return pushes === 2 ? { ...spec, task: "接住", push: null } : spec;
  });
  const hasPush = d6.some((spec) => spec.task === "推進");
  const hasClose = d6.some((spec) => spec.task === "收");
  const sheAsked = askedHim(d6, tags, twoStage);
  const matched = new Set(tags.matchedEntries.map((m) => m.trim()));
  // 去尷尬第二刀：她問他、她開窗或有推進、她誇他時，帶張力換成接住（之後照接住分走向，不夠分就拿掉）；她在鬧他、撩他
  //（PLAYFUL_ENTRIES）時照舊。
  const dropTension = awkwardFix2 &&
    !PLAYFUL_ENTRIES.some((id) => matched.has(id)) &&
    (sheAsked || hasPush || tags.herMove === "開窗" ||
      NO_TENSION_ENTRIES_2.some((id) => matched.has(id)));
  const base = dropTension
    ? d6.map((spec): CardSpec =>
      spec.task === "帶張力" ? { ...spec, task: "接住" } : spec
    )
    : d6;
  const group: Group = {
    hasPush,
    hasClose,
    sheAsked,
    awkwardFix,
    awkwardFix2,
  };
  const ok = (direction: CardDirection) => allowed(direction, tags, group);
  const allSweet = base.every((spec) => spec.sweetShort === true);
  const someSweet = base.some((spec) => spec.sweetShort === true);
  // 可以排走向的共鳴卡：她開心分享換上的那張、回甜話的那張都不排，也不算進「兩張以上」（主審第 1 輪 P2：
  // 她撒嬌又說工作很煩時，只回甜話的那張被排到站她那邊）。她只傳了甜話、卡又都是共鳴時，三張都維持現況。
  const isWarmCard = (spec: CardSpec) =>
    spec.task === "共鳴" && spec.note !== "happy_share" &&
    spec.sweetShort !== true;
  const warmTargets = base.filter(isWarmCard).length;

  const isAcceptTarget = (spec: CardSpec) =>
    spec.task === "接住" && (allSweet || spec.sweetShort !== true);
  // 第一張接住（D6 從推進改來的那張不算）維持現況、不給走向。她只傳了甜話時照 D5，三張都分。
  const keepIndex = allSweet ? -1 : specs.findIndex(isAcceptTarget);
  const firstAccept = keepIndex >= 0 ? base[keepIndex] : undefined;

  // 她只傳了那句甜話：3 張短回也分走向，每張仍然只短短回一句（D5）。
  const acceptSlots = allSweet
    ? expand(["停在這", "說他的", "兩個人"], [], ok)
    : expand(
      acceptOrder(tags, hasPush),
      // 甜話短回時其他卡本來就回她別的句子，不再展開接另一則。
      someSweet
        ? []
        : otherLines(twoStage, herLatest, firstAccept?.answer?.extra?.line),
      ok,
    );
  const warmSlots = warmTargets >= 2
    ? expand(warmOrder(tags, ok, awkwardFix), [], ok)
    : [];
  const isWarmTarget = (spec: CardSpec) => warmTargets >= 2 && isWarmCard(spec);

  const pools = { accept: [...acceptSlots], warm: [...warmSlots] };
  const placed = base.map((spec, i): CardSpec | null => {
    if (i === keepIndex) return spec;
    const pool = isAcceptTarget(spec)
      ? pools.accept
      : isWarmTarget(spec)
      ? pools.warm
      : null;
    if (!pool) return spec;
    const slot = pool.shift();
    return slot ? directed(spec, slot, false, sheAsked) : null;
  });

  // 不夠分：從最後面拿掉，最少留 3 張；還不夠時重複這一類的第一個走向。
  // 去尷尬開、整組都是可以排走向的共鳴卡（她心情差）時最少留 2 張（Eric 11/18 第二刀：她心情差只出兩張）。
  // 深夜本來就只排陪著她、沒有讓她繼續說，照舊。
  const minKeep = awkwardFix && !tags.drunkOrLateNight && warmTargets >= 2 &&
      base.every(isWarmTarget)
    ? 2
    : 3;
  const unassigned = placed.filter((spec) => spec === null).length;
  let canDrop = Math.max(0, Math.min(unassigned, base.length - minKeep));
  const firstOf = (spec: CardSpec): Slot | undefined =>
    isAcceptTarget(spec) ? acceptSlots[0] : warmSlots[0];
  const kept: CardSpec[] = [];
  let repeated = 0;
  for (let i = placed.length - 1; i >= 0; i--) {
    const spec = placed[i];
    if (spec) {
      kept.unshift(spec);
      continue;
    }
    if (canDrop > 0) {
      canDrop--;
      continue;
    }
    const first = firstOf(base[i]);
    if (first) {
      repeated++;
      kept.unshift(directed(base[i], first, true, sheAsked));
    } else {
      kept.unshift(base[i]);
    }
  }
  // 去尷尬第二刀：她誇他、討他的看法、不好意思自己聊太多時，接住、共鳴、帶張力都不問問題（推進、收照舊）。
  const noQuestion = awkwardFix2 &&
    NO_QUESTION_ENTRIES.some((id) => matched.has(id));
  const finalSpecs = noQuestion
    ? kept.map((spec): CardSpec =>
      spec.task === "推進" || spec.task === "收" || spec.questionBudget === 0
        ? spec
        : { ...spec, questionBudget: 0 }
    )
    : kept;
  const kinds = new Set(
    finalSpecs.flatMap((spec) => (spec.direction ? [spec.direction] : [])),
  ).size;
  return {
    specs: finalSpecs,
    stats: { kinds, dropped: base.length - finalSpecs.length, repeated },
  };
}
