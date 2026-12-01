// 兩段式「正常回覆」實驗（開關 ANALYZE_GUIDE_V3_TWO_STAGE，Eric 2026-10-19 兩段式實驗）的提示詞：
// 照 Bruce 10/19「先生成回覆，再用說明書的內容來教」。這裡放開關開了才用的字，開關沒開的
// 提示詞（prompts.ts）一字不動。說明書原文仍只在 guide_text.ts、entries.ts。
import { PROMPT_LEAK_DEFENSE_DIRECTIVE } from "../../_shared/prompt_leak_guard.ts";
import { normalizeOutgoingScript } from "../outgoing_message_text.ts";
import {
  ANOTHER_LINE_PREFIX,
  AWKWARD_FIX_ASK_TEXT,
  AWKWARD_FIX_ASK_TEXT_ANSWER_FIRST,
  DIRECTION_REPEAT_NOTE,
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
  DIRECTIONS_CARDS_NOTE,
  WRITER_TIDY_TWO_PEOPLE_TEXT,
} from "./card_directions.ts";
import { GUIDE_V3_ENTRIES, type GuideV3Entry } from "./entries.ts";
import { GUIDE_V3_SECTIONS, type GuideV3SectionId } from "./guide_text.ts";
import type { GuideV3PreviousRound } from "./previous_round.ts";
import {
  cardMethodText,
  cardTaskText,
  type GuideV3Background,
  readSystemPrompt,
  readUserPrompt,
  WRITE_OUTPUT_FORMAT,
  WRITE_SAFETY_FLOOR,
  writeUserPrompt,
} from "./prompts.ts";
import {
  READ_TAGS_SCHEMA_TWO_STAGE,
  READ_TAGS_SCHEMA_TWO_STAGE_SWEET,
  type ReadTags,
} from "./read_tags.ts";
import { RELATION_FIELD_NOTES, withRelationFields } from "./relation.ts";
import {
  type AnswerLine,
  type CardAnswer,
  type CardSpec,
  herLineText,
  type PraiseStyle,
  type Task,
} from "./rules.ts";
import { latestHerMessages, type Turn } from "./turns.ts";

/// 讀局面多輸出的四欄，以及作戰板標籤靠不住時怎麼判（研究報告 §5.3、§7.2：v3 把 App 預設的
/// 「交友軟體／剛認識」當事實，真的情侶被當成剛認識、親暱稱呼被標成風險）。
export const READ_TWO_STAGE_NOTES = `## 兩段式多輸出的欄位
- establishedCouple：兩人已經在交往。作戰板寫「已是伴侶」，或對話看得很清楚（她叫他男朋友或老公、聊到住在一起、提到交往多久）才算；還在曖昧不算。
- herAffection：她這一輪在撒嬌或示愛，例如說想他、要抱抱、說愛他、傳愛心或親親。
- herHappyShare：她這一輪在分享開心或得意的事，例如好消息、自己做的料理、剛經歷的一個好時刻。
- worthyLines：她最新這一輪值得接的訊息，一則一項。line 填對話稿上那一則前面的編號；label 用幾個字寫那則在講什麼；kind 填「問他」（她直接問他、要他的看法，或想聽他說好不好看、厲不厲害）、「情感」（撒嬌、示愛，或帶著開心、難過、生氣的情緒）、「照片或貼圖」（照片、貼圖或只有表情符號），其他都填「其他」；一則同時算問他和情感時填「問他」。單純附和、語助詞，或跟前一則講同一件事的，可以不列。

## 作戰板標籤跟對話對不上時
- 作戰板上的認識方式、認識多久，有可能只是 App 的預設值，不一定是他自己選的。跟對話內容對不上時，照對話判斷。
- 已經在交往的兩人互用親暱的稱呼、撒嬌，是感情好，不是風險。`;

/// 上面那一段的外洩哨兵（主審第 1 輪 P2，Eric 2026-10-20）：兩段式開時，判讀與要等她做什麼照抄這段就
/// 不給，跟照抄說明書、關係訊號那段一樣。照關係訊號的做法（82d379c2）：每句都照抄自上面那段，而且都帶
/// 只有提示詞才會寫的記號（欄位名、line／label／kind 的填法、種類名後面接它的定義、「兩段式…欄位」
///「作戰板標籤」「App 的預設值」）；一般判讀自己也會講的話（「她在撒嬌或示愛」「是感情好，不是風險」）
/// 不當哨兵，不然好好的判讀會被清掉（測試會檢查）。
export const TWO_STAGE_READ_SENTINELS: readonly string[] = [
  "兩段式多輸出的欄位",
  "establishedCouple：兩人已經在交往",
  "herAffection：她這一輪在撒嬌或示愛",
  "herHappyShare：她這一輪在分享開心或得意的事",
  "worthyLines：她最新這一輪值得接的訊息",
  "line 填對話稿上那一則前面的編號",
  "label 用幾個字寫那則在講什麼",
  "kind 填「問他」（她直接問他、要他的看法",
  "「情感」（撒嬌、示愛，或帶著開心、難過、生氣的情緒）",
  "「照片或貼圖」（照片、貼圖或只有表情符號）",
  "一則同時算問他和情感時填「問他」",
  "作戰板標籤跟對話對不上時",
  "有可能只是 App 的預設值，不一定是他自己選的",
];

/// 跟說明書、關係訊號的哨兵一樣再做一份簡轉繁整理過的（判讀整理後才比的那一次要用）。
export const TWO_STAGE_READ_SENTINELS_NORMALIZED: readonly string[] =
  TWO_STAGE_READ_SENTINELS.map((s) => normalizeOutgoingScript(s) ?? s);

/// 兩段式開時交給 vetPlanText 多比的哨兵（原樣與整理過的，去掉重複）。
export const TWO_STAGE_READ_LEAK_SENTINELS: readonly string[] = [
  ...new Set([
    ...TWO_STAGE_READ_SENTINELS,
    ...TWO_STAGE_READ_SENTINELS_NORMALIZED,
  ]),
];

/// 讀局面兩段式的欄位說明：甜話短回開時 worthyLines 那一條換成多「撒嬌」的寫法、不記帳不承諾開時 herAffection 下面多 herTired
/// 那一行、她說想去不算約開時最後多「開窗」的定義（readTwoStageNotes），都沒開跟今天一字不差。
export function readSystemPromptTwoStage(
  sections: Readonly<Record<GuideV3SectionId, string>> = GUIDE_V3_SECTIONS,
  entries: readonly GuideV3Entry[] = GUIDE_V3_ENTRIES,
  leakDirective: string = PROMPT_LEAK_DEFENSE_DIRECTIVE,
  options: ReadTwoStageNoteOptions = {},
): string {
  return readSystemPrompt(
    sections,
    entries,
    leakDirective,
    readTwoStageNotes(options),
  );
}

/// 關係訊號（relation.ts，開關 ANALYZE_GUIDE_V3_RELATION）也開時：兩段式的欄位說明之後接關係那段，
/// schema 在兩段式的四欄之後再接關係三欄，關係的欄位照它自己的設計排在最後（Eric 2026-10-20 兩邊都上線）。
export function readSystemPromptTwoStageWithRelation(
  sections: Readonly<Record<GuideV3SectionId, string>> = GUIDE_V3_SECTIONS,
  entries: readonly GuideV3Entry[] = GUIDE_V3_ENTRIES,
  leakDirective: string = PROMPT_LEAK_DEFENSE_DIRECTIVE,
  options: ReadTwoStageNoteOptions = {},
): string {
  return readSystemPrompt(
    sections,
    entries,
    leakDirective,
    `${readTwoStageNotes(options)}\n\n${RELATION_FIELD_NOTES}`,
  );
}

export const READ_TAGS_SCHEMA_TWO_STAGE_WITH_RELATION = withRelationFields(
  READ_TAGS_SCHEMA_TWO_STAGE,
);

/// 甜話短回開時（關係訊號也開）：schema 照兩段式甜話短回那一份，關係三欄一樣接在最後。
export const READ_TAGS_SCHEMA_TWO_STAGE_SWEET_WITH_RELATION =
  withRelationFields(READ_TAGS_SCHEMA_TWO_STAGE_SWEET);

/// 她最新這一輪逐則編號，worthyLines 才填得出編號。
export function readUserPromptTwoStage(
  turns: readonly Turn[],
  background?: GuideV3Background,
  previousRound?: GuideV3PreviousRound,
): string {
  return readUserPrompt(turns, background, previousRound, true);
}

// ── 寫卡（第 1 段）：只寫正常的回覆 ──────────────────────────────────────────
// 研究 §7.1 的結構刀：寫卡不帶 A1、不帶「每張卡都要有他的態度」與快檢「有他」，帶張力不講「先繃緊
// 再鬆開」、不取封號，推拉不講「推在前、拉收尾」，「「有他」做法」改叫「他的事怎麼寫」。拿掉的段落
// 移到說明步驟（explain.ts）。
// A2、A3、A5 其餘、A6 其餘、條目、安全底線、輸出格式照舊。

/// 寫卡看到的「他的事」標籤（Bruce 原文叫「「有他」做法」，名稱本身會讓模型每張都表態）。
export const TWO_STAGE_METHOD_LABEL = "他的事怎麼寫";

/// 一行一行改說明書原文：startsWith 要在那一節剛好對上一行，edit 回新的一行（null＝刪掉）。
/// 只寫每行開頭幾個字，不在這裡另抄一份原文；對不上就丟錯：Bruce 改了說明書、這裡沒跟著改時，
/// 測試會先失敗，不會悄悄沒拿掉。
export interface LineEdit {
  readonly startsWith: string;
  readonly edit: (line: string) => string | null;
}

export function applyLineEdits(
  section: string,
  edits: readonly LineEdit[],
): string {
  let lines = section.split("\n");
  for (const { startsWith, edit } of edits) {
    const at = lines.flatMap((l, i) => (l.startsWith(startsWith) ? [i] : []));
    if (at.length !== 1) {
      throw new Error(
        `two_stage_prompts: expected one line, found ${at.length}: ${startsWith}`,
      );
    }
    const next = edit(lines[at[0]]);
    lines = next === null
      ? lines.filter((_, i) => i !== at[0])
      : lines.map((l, i) => (i === at[0] ? next : l));
  }
  return lines.join("\n");
}

/// 那一行裡的 from 要剛好出現一次，換成 to。
function replaceOnce(line: string, from: string, to: string): string {
  if (line.split(from).length !== 2) {
    throw new Error(`two_stage_prompts: expected one "${from}" in: ${line}`);
  }
  return line.replace(from, to);
}

/// 只留第一個「；」之前的那半句（後半句要拿掉）。
function keepBeforeSemicolon(line: string): string {
  const cut = line.indexOf("；");
  if (cut === -1) throw new Error(`two_stage_prompts: no "；" in: ${line}`);
  return `${line.slice(0, cut)}。`;
}

/// 項目符號後只留最後一句（前面幾句要拿掉）。
function keepLastSentence(line: string): string {
  const bullet = line.match(/^(\s*- )/)?.[1] ?? "";
  const sentences = line.slice(bullet.length).split("。").filter((x) => x);
  if (sentences.length < 2) {
    throw new Error(`two_stage_prompts: need two sentences in: ${line}`);
  }
  return `${bullet}${sentences.at(-1)}。`;
}

/// 拿掉一條之後，編號重排成 1、2、3…（A6 只有一組編號）。
function renumber(section: string): string {
  let n = 0;
  return section.split("\n").map((l) =>
    /^\d+\. /.test(l) ? l.replace(/^\d+/, String(++n)) : l
  ).join("\n");
}

/// 帶張力的新說法（照 v2「安全的誤讀、反差或輕推拉，保留退路」的精神）：手法與界線沿用 A5
/// 下面原本的幾條（誇張解讀、反差、好笑的類比…；虧事不虧人；她越喜歡他，玩笑越少）。
export const TWO_STAGE_TENSION_LINE =
  "- **帶張力**：開一個輕的玩笑，讓聊天多一點來回；用下面的手法，留好退路，她接了就一起玩，沒接也不尷尬。";

export const TWO_STAGE_A5_EDITS: readonly LineEdit[] = [
  {
    startsWith: "程式會指定每張卡的",
    edit: (l) => replaceOnce(l, "「有他」做法", TWO_STAGE_METHOD_LABEL),
  },
  // 「先繃緊再鬆開」的定義換成上面的新說法；底下的手法與界線照留。
  { startsWith: "- **帶張力**：", edit: () => TWO_STAGE_TENSION_LINE },
  // 取封號那半句拿掉（研究 §3.3：替她定性的來源）。
  { startsWith: "  - 材料從她話裡", edit: keepBeforeSemicolon },
  // 推拉那一條拿掉「用來製造張力」和「推在前、拉收尾…」那一句：跟先繃緊再鬆開是同一個形狀
  //（研究 §3.3、§7.1；Eric 2026-10-19 兩段式實驗），具體手法與界線照留。說明步驟照原文。
  // 兩段字都要剛好出現一次，原文改了就丟錯。
  {
    startsWith: "  - 推拉用來製造張力：",
    edit: (l) =>
      replaceOnce(
        replaceOnce(l, "推拉用來製造張力：", "推拉："),
        "推在前、拉收尾，最後一句決定她讀到的是好感。",
        "",
      ),
  },
  {
    startsWith: "**「有他」做法**",
    edit: () => `**${TWO_STAGE_METHOD_LABEL}**`,
  },
  // 「每張卡都要有他的態度…換誰講都成立」拿掉；最後一句講具體、不講類別，跟表態無關，留著。
  { startsWith: "- 每張卡都要有他的態度", edit: keepLastSentence },
];

export const TWO_STAGE_A6_EDITS: readonly LineEdit[] = [
  {
    startsWith: "2. **照規格**",
    edit: (l) => replaceOnce(l, "「有他」做法", TWO_STAGE_METHOD_LABEL),
  },
  // 快檢「有他：換誰講都成立嗎？」拿掉，後面的編號往前補。
  { startsWith: "3. **有他**", edit: () => null },
];

/// 寫卡看到的 A5、A6（從說明書原文改出來）。
// ── 帶張力改寫法 v2（開關 ANALYZE_GUIDE_V3_TENSION_STYLE，Bruce 2026-10-21「改」）──────────────────────
// 第 4 輪換掉帶張力的定義、材料與手法（玩笑只對事情本身），Bruce 盲選 3:6 輸（PR #97 issuecomment-6295195588）：
// 他留下的舊版是輕輕虧她、拐個彎誇她，那一版連這種也拿掉了。v2 照兩段式原本的寫法，推拉那一條拿掉，換成三條
// 不要：不打分、不說她別有用意、不擺自己比較厲害（Bruce 2026-10-21「改」，issuecomment-6306094638）。開關開時
// 在兩段式的 A5 之上只改這一行；排卡不變。

/// 推拉那一條的位置（虧事不虧人之後、力道看她之前）換成這一行。
export const TENSION_STYLE_LINE =
  "  - 不替她打分、不說她別有用意、不把自己擺得比較厲害。";

export const TENSION_STYLE_A5_EDITS: readonly LineEdit[] = [
  { startsWith: "  - 推拉：", edit: () => TENSION_STYLE_LINE },
];

/// 卡片多比的外洩哨兵（上面那一行裡只有提示詞才寫的說法）：抄進卡片就拿掉那張。
export const TENSION_STYLE_WRITER_SENTINELS: readonly string[] = [
  "不替她打分、不說她別有用意",
  "不把自己擺得比較厲害",
];

// ── 寫卡瘦身（開關 ANALYZE_GUIDE_V3_WRITER_TRIM，Eric 2026-10-27「照預設」）──────────────────────────────────
// Bruce 2026-10-26「看B43-B47感覺可以從寫卡prompt 移除 他們對自然度會有影響」：B43、B45、B46、B47 從寫卡的使用者訊息拿掉（rules.ts
// pickWriterEntries）；B44 留給寫卡（Bruce 2026-10-27 盲選：B44 舊版 4 比 1；Eric 同日「照預設」）。同一份規格也拿掉 A5「讓她也
// 投入」那一行裡的一句（WRITER_TRIM_A5_SENTENCE），寫卡不再看到。前後照留：「是邀她參與，不是考她」與「小挑戰」那一句都在。說明書
// 原文（guide_text.ts）與說明步驟（explain.ts）不改。開關開時在兩段式（與帶張力改寫法）的 A5 之上只改這一行；這一行只拿掉字、沒有
// 新加的字，所以不另加外洩哨兵（B47 收卡的固定說明另有自己的哨兵，見下面 WRITER_TRIM_VENUE_CLOSE_SENTINELS）。

/// 寫卡瘦身拿掉的那一句（照抄說明書 A5 原文；原文改了 replaceOnce 就丟錯，測試會先失敗，不會悄悄沒拿掉）。
export const WRITER_TRIM_A5_SENTENCE =
  "她自己多說、解釋自己時一定要接住；她給了沒得到回應，下次就不給了。";

export const WRITER_TRIM_A5_EDITS: readonly LineEdit[] = [
  {
    startsWith: "- 讓她也投入：",
    edit: (l) => replaceOnce(l, WRITER_TRIM_A5_SENTENCE, ""),
  },
];

/// 寫卡瘦身開著、標到 B47（她堅持去她指定的店；排卡是推進換地方、收、推進）時，中間那張收卡的任務字換成這一句（Eric
/// 2026-10-27「照預設，跑」）：「這次先不約」「不出答應去那家的卡」原本只寫在 B47 的條目裡，寫卡看不到條目後，兩張推進卡還有
/// prompts.ts PUSH_NOTE.換地方，收卡只剩「收」（收的寫法是「一句中性收尾，門留著」，可能寫成之後再去那家）。說法照
/// PUSH_NOTE.換地方。沒開、沒標到 B47 時不出現。
export const WRITER_TRIM_VENUE_CLOSE_TASK =
  "收（她堅持要去她指定的店：這次先不約，不答應去那家，也不答應之後再去那家）";

/// 上面那一句的外洩哨兵（排到時只比卡片；說明看不到寫卡的規格，不比）：給她的訊息不會用「不答應…」這樣講。
/// PUSH_NOTE.換地方 也有這一段，抄進卡片一樣拿掉。
export const WRITER_TRIM_VENUE_CLOSE_SENTINELS: readonly string[] = [
  "不答應去那家，也不答應之後再去那家",
];

export function twoStageWriterSections(
  sections: Readonly<Record<GuideV3SectionId, string>> = GUIDE_V3_SECTIONS,
  /// 帶張力改寫法開時，A5 在兩段式的改法之上再改帶張力那幾行（TENSION_STYLE_A5_EDITS）；寫卡瘦身開時，再拿掉
  /// 「讓她也投入」那一句（WRITER_TRIM_A5_EDITS）；去尷尬開時，再改帶張力、具體邀約與問句那三行（AWKWARD_FIX_A5_EDITS）；
  /// 寫卡除雷開時，最後再改接住、標題、一則一個重點、講他自己時、讓她也投入那五行（WRITER_TIDY_A5_EDITS）。
  /// 都沒開跟今天一字不差。
  options: {
    readonly tensionStyle?: boolean;
    readonly writerTrim?: boolean;
    readonly awkwardFix?: boolean;
    readonly writerTidy?: boolean;
    /// 寫卡提示詞第二批（開關 ANALYZE_GUIDE_V3_WRITER_TIDY2，#127 字 10、12、13）：最後再改接住、帶張力的材料與手法、份量相當
    /// 那四行（WRITER_TIDY2_A5_EDITS）。
    readonly writerTidy2?: boolean;
  } = {},
): { readonly A5: string; readonly A6: string } {
  const a5 = applyLineEdits(sections.A5, TWO_STAGE_A5_EDITS);
  const tensioned = options.tensionStyle
    ? applyLineEdits(a5, TENSION_STYLE_A5_EDITS)
    : a5;
  const trimmed = options.writerTrim
    ? applyLineEdits(tensioned, WRITER_TRIM_A5_EDITS)
    : tensioned;
  const fixed = options.awkwardFix
    ? applyLineEdits(trimmed, AWKWARD_FIX_A5_EDITS)
    : trimmed;
  const tidied = options.writerTidy
    ? applyLineEdits(fixed, WRITER_TIDY_A5_EDITS)
    : fixed;
  return {
    A5: options.writerTidy2
      ? applyLineEdits(tidied, WRITER_TIDY2_A5_EDITS)
      : tidied,
    A6: renumber(applyLineEdits(sections.A6, TWO_STAGE_A6_EDITS)),
  };
}

/// 寫卡新加的兩段（我們自己的話；參考 v2 快照 :62-67、:253-257、:553、:566 與 :342-351）。
/// 第 2 輪照 Bruce 10/19 盲選理由補進原本的句子裡，不另開一串「不要」：你我少用、不自己報收到、
/// 不評她的語氣用字、被誇時謙虛（他的例句「還好啦」）、貼圖表情不拿出來講。
export const WRITE_NATURAL_RULES = `## 這一步只寫訊息
- 每則訊息都是他可以原封不動傳出去的自然句子，像他平常跟朋友聊天那樣說話；主詞能省就省，「你」「我」不用每句都帶。
- 直接回她說的事。判斷、策略、招式的名稱、對她的評價（包括評她的語氣和用字），以及替自己說明心態、原則或反應的話（例如「我收到了」「我收下了」「記下了」），都不寫進訊息；為什麼這樣回，下一步會另外說明給用戶。
- 被她誇的時候，謙虛一點帶過，例如「還好啦」，不順勢誇自己。
- 不是每一句都要表態或用上技巧。沒有適合的時機，就像朋友一樣正常聊。`;

// ── 去尷尬（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX，Bruce 2026-11-21）──────────────────────────────────────────────
// Bruce 要求把 11/20 盲選 19 張尷尬卡的原因從提示詞拿掉（PR #121 issuecomment-7035668736 的標記、7039570795 的解盲）。只改寫卡看到的
// 那一份，說明書原文（guide_text.ts、entries.ts）、讀局面與說明步驟都不改：
// - 被誇的那一行拿掉例句「還好啦」（線上版第 12 題 5 張有 4 張照抄開頭，一張只剩「還好啦」三個字被標尷尬），也不說自己收到、
//   收下、賺到什麼（第 10、11 題的「這評價我收得很複雜」「收下這份特別待遇」「我賺到了」）。
// - 帶張力：她問他事情或約他時先答，不先設條件、不反過來交代她（第 1 題「你負責準時就好」、第 3 題沒給地點的「甜點我是有評分權的」）。
// - 具體邀約：她問具體的事先給答案，不替她決定要點什麼（第 3 題「甜點我來點」；Bruce 第 5 輪第 15 題 A）。
// - 問句：只問她正在講的事、不硬塞兩個選項（第 3、5、6、7、10 題的二選一）。
// - B04：換成 Bruce 11/13 第 9 題核准、PR #121 開發組實跑過的寫法（不寫「收下」「接受」，卡片才不會把它說出口）。
// 排卡的兩處（她心情差只出兩張、問下去少排幾種局面）在 card_directions.ts。

/// 去尷尬開時「被她誇的時候」那一行換成這一行。
export const AWKWARD_FIX_PRAISE_LINE =
  "- 她誇他、虧他，或說跟他聊得很舒服時，大方地順著她的話回，可以把同樣的感受回給她；不推辭、不順勢誇自己，也不說自己收到、收下、賺到了什麼，或把她的話當成評語來回應。";

export const AWKWARD_FIX_NATURAL_EDITS: readonly LineEdit[] = [
  { startsWith: "- 被她誇的時候，", edit: () => AWKWARD_FIX_PRAISE_LINE },
];

/// 帶張力那一行後面接的一句（接在兩段式的新說法之後）。
export const AWKWARD_FIX_TENSION_SENTENCE =
  "她問他事情（在哪、要不要、有沒有空）或約他時，先把答案講清楚，玩笑接在答案後面；不先設條件，也不反過來交代她要做什麼。";

export const AWKWARD_FIX_A5_EDITS: readonly LineEdit[] = [
  {
    startsWith: "- **帶張力**：",
    edit: (l) => `${l}${AWKWARD_FIX_TENSION_SENTENCE}`,
  },
  {
    startsWith: "  - 具體邀約：",
    edit: (l) =>
      replaceOnce(
        replaceOnce(
          l,
          "由他帶，",
          "她問的是具體的事（在哪、怎麼去），先給答案；由他帶，",
        ),
        "把安排攬下來；",
        "把安排攬下來，但不替她決定要點什麼、吃什麼；",
      ),
  },
  {
    startsWith: "- 問句最多一個",
    edit: (l) =>
      replaceOnce(
        l,
        "再問一個她好回答的。",
        "再問一個她好回答的；只問她正在講的那件事，不硬塞兩個選項讓她挑，沒有真的想知道的就不問。",
      ),
  },
];

/// 去尷尬開時 B04 的寫法（Bruce 11/13 第 9 題第 6-2 條；PR #121 guide_v37.ts 同一句）。觸發不改。
export const AWKWARD_FIX_ENTRY_WRITING: Readonly<Record<string, string>> = {
  B04:
    "好訊號；不推辭、不解釋，順著她的話說下去；可以自然把同樣的感受回給她。簡短自信就夠，不接著撩",
};

/// 去尷尬開時寫卡看到的條目寫法：B04 換新的，其他照兩段式。
export function awkwardFixEntryWriting(entry: GuideV3Entry): string {
  return AWKWARD_FIX_ENTRY_WRITING[entry.id] ?? twoStageEntryWriting(entry);
}

/// 去尷尬開時卡片多比的外洩哨兵：上面新加的句子裡只有提示詞才會寫的長片段（帶「他」「她」與規格語境，給她的訊息不會這樣寫）。
/// 主審第 1 輪 P3：原本「玩笑接在答案後面」這類通用短句會誤擋正常的卡（例如兩人聊訪談稿），具體邀約新加的那句也沒有對應片段；
/// 改成每一處新加的字各一個長片段。
export const AWKWARD_FIX_WRITER_SENTINELS: readonly string[] = [
  "她誇他、虧他，或說跟他聊得很舒服時，大方地順著她的話回",
  "也不說自己收到、收下、賺到了什麼，或把她的話當成評語來回應",
  "她問他事情（在哪、要不要、有沒有空）或約他時",
  "先把答案講清楚，玩笑接在答案後面；不先設條件",
  "不先設條件，也不反過來交代她要做什麼",
  "她問的是具體的事（在哪、怎麼去），先給答案",
  "把安排攬下來，但不替她決定要點什麼、吃什麼",
  "只問她正在講的那件事，不硬塞兩個選項讓她挑",
  "不推辭、不解釋，順著她的話說下去；可以自然把同樣的感受回給她",
];

/// 寫卡看到的「這一步只寫訊息」：去尷尬開時換掉被誇那一行。
export function writeNaturalRules(
  options: { readonly awkwardFix?: boolean } = {},
): string {
  return options.awkwardFix
    ? applyLineEdits(WRITE_NATURAL_RULES, AWKWARD_FIX_NATURAL_EDITS)
    : WRITE_NATURAL_RULES;
}

// ── 寫卡除雷（開關 ANALYZE_GUIDE_V3_WRITER_TIDY，Bruce 2026-11-24 修改規格第 2 版「字 1–6、9」）──────────────────────────
// 規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 4 節。只改寫卡看到的那一份，說明書原文（guide_text.ts、entries.ts）不動：
// - 字 1 一張卡幾則：輸出格式的範例只列一則、「1–3 則」改成「通常 1 則」；A5「一則一個重點」那一行不再說可以拆成 2–3 則
//   （Bruce 11/13「不限則數。一件事盡量只回一則；她一段話裡可能講了不同的事，那就分開回」）。
// - 字 2 接住：不再寫「再往上加他的反應或看法」（Bruce 11/13）。
// - 字 3：「每張卡都要做到」的標題換成「寫卡時留意」；「讓她也投入」改成話題吻合才丟、不是每張都要（Bruce 11/13）。
// - 字 4 兩個人的畫面：A5 那一句與走向的「接下來」都換成 Bruce 11/13 的寫法（她的話裡本來就有才連到「我們」，不憑空造場景）。
// - 字 5 B44：換成 Bruce 11/13 的寫法（PR #121 issuecomment-6840742555、6846276140），原本的例句沒有了。
// - 字 6 稱讚：讀局面標到 B22、B44 才帶「## 稱讚」那一段與短版的誇法（plan.ts）；輕輕誇那一句的例句拿掉（Bruce 2026-11-24
//   「例句不留」）。
// - 字 9：說明步驟看到的條目寫法跟寫卡一致（去尷尬的 B04、這裡的 B44；explain.ts）。
// 讀局面與排卡不變（稱讚那一段帶不帶除外）。沒開跟今天一字不差。

/// 字 2：A5「接住」那一行裡換掉的半句（照抄說明書原文；原文改了 replaceOnce 就丟錯，測試會先失敗）。
export const WRITER_TIDY_ACCEPT_FROM = "，再往上加他的反應或看法。";
export const WRITER_TIDY_ACCEPT_TO = "。接住就夠，有真的反應再加，不硬加。";

/// 字 1：A5「一則一個重點」那一行裡換掉的那一句。
export const WRITER_TIDY_SPLIT_FROM =
  "每張卡可以只有一則，也可以拆成 2–3 則短訊息，每則講一件事，總量還是跟她相當。";
export const WRITER_TIDY_SPLIT_TO =
  "一件事盡量只回一則；她一段話裡講了不同的事，才分開回，總量還是跟她相當。";

/// 字 3：「每張卡都要做到」的新標題（我們擬的；Bruce 11/13 只說這個標題要改）。
export const WRITER_TIDY_EVERY_CARD_TITLE = "**寫卡時留意**";

/// 字 3：「讓她也投入」那一行裡換掉的半句。
export const WRITER_TIDY_ENGAGE_FROM = "丟一個她會想回應的小觀點或小挑戰；";
export const WRITER_TIDY_ENGAGE_TO =
  "跟當下話題自然吻合時，才丟一個她會想回應的小觀點或小挑戰，不是每張都要；";

/// 字 4：「講他自己時」那一行裡換掉的那一句（走向「兩個人」的接下來另見 card_directions.ts WRITER_TIDY_TWO_PEOPLE_TEXT）。
export const WRITER_TIDY_SCENE_FROM = "聊開後可以把兩人放進同一個好笑的場景。";
export const WRITER_TIDY_SCENE_TO =
  "她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過，不憑空造場景。";

/// 寫卡除雷開時，A5 在其他開關的改法之後再改這五行。
export const WRITER_TIDY_A5_EDITS: readonly LineEdit[] = [
  {
    startsWith: "- **接住**：",
    edit: (l) => replaceOnce(l, WRITER_TIDY_ACCEPT_FROM, WRITER_TIDY_ACCEPT_TO),
  },
  {
    startsWith: "**每張卡都要做到**",
    edit: () => WRITER_TIDY_EVERY_CARD_TITLE,
  },
  {
    startsWith: "- 一則一個重點",
    edit: (l) => replaceOnce(l, WRITER_TIDY_SPLIT_FROM, WRITER_TIDY_SPLIT_TO),
  },
  {
    startsWith: "- 講他自己時",
    edit: (l) => replaceOnce(l, WRITER_TIDY_SCENE_FROM, WRITER_TIDY_SCENE_TO),
  },
  {
    startsWith: "- 讓她也投入：",
    edit: (l) => replaceOnce(l, WRITER_TIDY_ENGAGE_FROM, WRITER_TIDY_ENGAGE_TO),
  },
];

/// 字 1：輸出格式改兩行——範例只列一則、則數的說明換新的。
export const WRITER_TIDY_OUTPUT_FORMAT_EDITS: readonly LineEdit[] = [
  {
    startsWith: '{"card": <卡片編號>',
    edit: (l) =>
      replaceOnce(l, '["<第 1 則>", "<第 2 則，可省略>"]', '["<訊息>"]'),
  },
  {
    startsWith: "- messages 1–3 則；",
    edit: (l) =>
      replaceOnce(
        l,
        "messages 1–3 則；",
        "messages 通常 1 則；她講了不同的事、要分開回時才 2–3 則。",
      ),
  },
];

/// 寫卡看到的輸出格式：寫卡除雷開時換掉上面兩行，沒開就是 WRITE_OUTPUT_FORMAT 原文。
export function writeOutputFormat(
  options: { readonly writerTidy?: boolean } = {},
): string {
  return options.writerTidy
    ? applyLineEdits(WRITE_OUTPUT_FORMAT, WRITER_TIDY_OUTPUT_FORMAT_EDITS)
    : WRITE_OUTPUT_FORMAT;
}

/// 字 5：寫卡除雷開時 B44 的寫法（Bruce 11/13 原文兩句；「不說『我很欣賞』」是一句不要說，不是給他照著講的例句）。觸發不改。
export const WRITER_TIDY_ENTRY_WRITING: Readonly<Record<string, string>> = {
  B44:
    "她問有沒有加分，多半是開玩笑或撒嬌，順著玩就好；不給評分理由，不說「我很欣賞」。她問「你覺得我是怎樣的人」時，照實講一個印象，不列優缺點、不評分",
};

/// 寫卡看到的條目寫法：寫卡提示詞第二批開時 B28 換新的；寫卡除雷開時 B44 換新的；去尷尬開時 B04 換新的；其他照兩段式。都沒開跟
/// 今天一樣。
export function writerEntryWriting(
  options: {
    readonly awkwardFix?: boolean;
    readonly writerTidy?: boolean;
    readonly writerTidy2?: boolean;
  } = {},
): (entry: GuideV3Entry) => string {
  return (entry) =>
    (options.writerTidy2 ? WRITER_TIDY2_ENTRY_WRITING[entry.id] : undefined) ??
      (options.writerTidy ? WRITER_TIDY_ENTRY_WRITING[entry.id] : undefined) ??
      (options.awkwardFix
        ? awkwardFixEntryWriting(entry)
        : twoStageEntryWriting(entry));
}

/// 字 9：說明步驟看到的條目寫法。寫卡除雷開時跟寫卡用同一份改過的寫法（B44；去尷尬也開時還有 B04），卡片照新寫法寫、說明手上
/// 就不會還是舊的道理（例如卡片回誇了她，說明卻讀到「不急著回誇」）。其他條目照說明書原文（說明步驟的 A6 也是原文的名稱）。
/// 沒開跟今天一樣：全部照說明書原文。
export function explainEntryWriting(
  options: {
    readonly awkwardFix?: boolean;
    readonly writerTidy?: boolean;
    /// 寫卡提示詞第二批（#127 字 11）：B28 跟寫卡看到的一致（跟字 9 同一個原則），不另外綁寫卡除雷。
    readonly writerTidy2?: boolean;
  } = {},
): (entry: GuideV3Entry) => string {
  return (entry) =>
    (options.writerTidy2 ? WRITER_TIDY2_ENTRY_WRITING[entry.id] : undefined) ??
      (options.writerTidy
        ? WRITER_TIDY_ENTRY_WRITING[entry.id] ??
          (options.awkwardFix ? AWKWARD_FIX_ENTRY_WRITING[entry.id] : undefined)
        : undefined) ??
      entry.writing;
}

/// 寫卡除雷開時卡片多比的外洩哨兵：上面每一處新加的字各一個只有提示詞才會寫的長片段（帶「她」「他」或規格語境，給她的訊息
/// 不會這樣寫）。走向「兩個人」新的接下來（card_directions.ts WRITER_TIDY_TWO_PEOPLE_TEXT）前半句跟 A5 那一句相同，後半句另列。
/// 「一句帶過，不憑空造場景」單獨這一段不列：兩個人聊改劇本時是講得通的話，列了會把正常的卡整張拿掉（主審第 1 輪 P3）；
/// 照抄整句時，前面「她的話裡本來就有…」或後面「沒有就短短接住」那一段照樣比得到。
export const WRITER_TIDY_WRITER_SENTINELS: readonly string[] = [
  "接住就夠，有真的反應再加，不硬加",
  "一件事盡量只回一則；她一段話裡講了不同的事，才分開回",
  "跟當下話題自然吻合時，才丟一個她會想回應的小觀點或小挑戰",
  "她的話裡本來就有可以一起做的事，才輕輕連到「我們」",
  "不憑空造場景；沒有就短短接住",
  "messages 通常 1 則；她講了不同的事、要分開回時才 2–3 則",
  "她問有沒有加分，多半是開玩笑或撒嬌，順著玩就好",
  "不給評分理由，不說「我很欣賞」",
  "照實講一個印象，不列優缺點、不評分",
];

/// 寫卡除雷開時說明多比的外洩哨兵：說明這時看得到 B44 的新寫法（字 9）。B44 這兩句本身就是白話，說明講道理時借其中半句
///（「照實講一個印象，不列優缺點」）是正常的，擋掉會讓那一張沒有說明；所以只比整句——整句照抄才算把提示詞搬出來
///（說明的規則本來就寫「不整句照抄說明書」）。卡片那邊照舊比短片段（給她的訊息不會這樣寫）。去尷尬也開時再比 B04 那一句
///（AWKWARD_FIX_ENTRY_SENTINELS）。
export const WRITER_TIDY_EXPLAIN_SENTINELS: readonly string[] = [
  "她問有沒有加分，多半是開玩笑或撒嬌，順著玩就好；不給評分理由，不說「我很欣賞」",
  "她問「你覺得我是怎樣的人」時，照實講一個印象，不列優缺點、不評分",
];

// ── 寫卡提示詞第二批（開關 ANALYZE_GUIDE_V3_WRITER_TIDY2，#127 規格第 5 節「字 10–13」；Bruce 2026-12-01「照規格的預設」）─────────
// 依 docs/reviews/2026-11-27-reply-card-residual-awkwardness-research.md。只改寫卡看到的那一份，說明書原文（guide_text.ts、entries.ts）
// 不動；說明步驟看到的 B28 跟寫卡一致（字 9 的原則）。新加的句子都有外洩哨兵。這一版不加新的「不要說某某」：紀錄上會被換成近義詞。
// - 字 10：帶張力的材料只從她話裡誇張、好笑的地方來；拿掉「刻意誤解（偶爾）」「荒謬的假設」「生活化的角色扮演」三種手法；手法那一行
//   下面加一行她虧他、試探時怎麼接（吐槽她 54%／56% 尷尬、加料哏 49%／56%）。只在排到帶張力時看得到（只帶這一輪用得到的段落開著時），
//   跟刀 2 一起開才有意義。
// - 字 11：B28「你在找什麼」的寫法改成只講清楚想找什麼；「可以帶一句想見面聊聊看（不給時間）」改成只寫在第一張接住的規格上（那一題
//   幾乎每張都是「想認識聊得來的人＋見面聊聊」）。
// - 字 12：「份量相當」那一行的「她認真加碼，他也要接得住」換成連發好幾則時挑一個接（一次回好幾件事 44%／50% 尷尬）。
// - 字 13：接住那一行在「認真問的直接答」後面加她問地點或資訊時先給答案、再加一個小提醒（咖啡廳那題打勾的都是答案加小提醒）。
//   走向「問下去」的卡也是接住，一樣看得到。具體邀約那一行（去尷尬改過的）不動。

/// 字 13：接住那一行換掉的半句（照抄寫卡看到的那一份；原文改了 replaceOnce 就丟錯，測試會先失敗）。
export const WRITER_TIDY2_ASK_FROM = "認真問的直接答；";
export const WRITER_TIDY2_ASK_TO =
  "認真問的直接答；她問地點或資訊時，先給答案，再加一個她用得上的小提醒（人多不多、怎麼點、要不要訂位）；";

/// 字 10：帶張力的材料那一行換成這一行。
export const WRITER_TIDY2_MATERIAL_LINE =
  "  - 材料只從她話裡誇張、好笑的地方長出來。";

/// 字 10：手法那一行拿掉的三段（照抄說明書原文）。角色扮演後面的括號只講它自己的條件，一起拿掉。
export const WRITER_TIDY2_DROPPED_METHODS: readonly string[] = [
  "、刻意誤解（偶爾）",
  "、荒謬的假設",
  "、生活化的角色扮演（她最近幾輪自己撒嬌、半開玩笑提到你們兩個，或接了他的曖昧梗，才帶一點曖昧暗示）",
];

/// 字 10：手法那一行下面多的一行。
export const WRITER_TIDY2_TEASE_LINE =
  "  - 她虧他時順著加碼、往自己身上；她試探時穩住、用好笑帶過。";

/// 字 12：「份量相當」那一行換掉的半句。
export const WRITER_TIDY2_AMOUNT_FROM = "她認真加碼，他也要接得住。";
export const WRITER_TIDY2_AMOUNT_TO =
  "她連發好幾則時，挑一個最有畫面的接，不用每件都回。";

export const WRITER_TIDY2_A5_EDITS: readonly LineEdit[] = [
  {
    startsWith: "- **接住**：",
    edit: (l) => replaceOnce(l, WRITER_TIDY2_ASK_FROM, WRITER_TIDY2_ASK_TO),
  },
  { startsWith: "  - 材料從她話裡", edit: () => WRITER_TIDY2_MATERIAL_LINE },
  {
    startsWith: "  - 手法輪流用：",
    edit: (l) =>
      `${
        WRITER_TIDY2_DROPPED_METHODS.reduce(
          (line, dropped) => replaceOnce(line, dropped, ""),
          l,
        )
      }\n${WRITER_TIDY2_TEASE_LINE}`,
  },
  {
    startsWith: "- 份量相當：",
    edit: (l) =>
      replaceOnce(l, WRITER_TIDY2_AMOUNT_FROM, WRITER_TIDY2_AMOUNT_TO),
  },
];

/// 字 11：寫卡（與說明）看到的 B28 寫法。觸發不改。
export const WRITER_TIDY2_ENTRY_WRITING: Readonly<Record<string, string>> = {
  B28: "誠實、不承諾，一句講清楚想找什麼",
};

/// 字 11：標到 B28 時，第一張接住的規格多這一段（plan 給寫卡的條目有 B28 時，writeUserPromptTwoStage 排）。
export const WRITER_TIDY2_B28_CARD_PART = "可以帶一句想見面聊聊看（不給時間）";

/// 寫卡提示詞第二批開時卡片多比的外洩哨兵：每一處新加的字各一個只有提示詞才會寫的長片段（帶「她」「他」或規格語境，給她的訊息
/// 不會這樣寫）。小提醒的例子（人多不多、要不要訂位）本來就是要寫進卡片的話，不當哨兵；「想見面聊聊看」也是，只比「可以帶一句」那段。
export const WRITER_TIDY2_WRITER_SENTINELS: readonly string[] = [
  "她問地點或資訊時，先給答案",
  "再加一個她用得上的小提醒",
  "材料只從她話裡誇張、好笑的地方長出來",
  "她虧他時順著加碼、往自己身上",
  "她試探時穩住、用好笑帶過",
  "她連發好幾則時，挑一個最有畫面的接",
  "誠實、不承諾，一句講清楚想找什麼",
  "可以帶一句想見面聊聊看",
];

/// 寫卡提示詞第二批開時說明多比的外洩哨兵：說明這時看得到 B28 的新寫法。跟 WRITER_TIDY_EXPLAIN_SENTINELS 一樣只比整句（說明借半句
/// 講道理是正常的）。
export const WRITER_TIDY2_EXPLAIN_SENTINELS: readonly string[] = [
  "誠實、不承諾，一句講清楚想找什麼",
];

/// 去尷尬的 B04 新寫法裡只有提示詞才會寫的那一段（也在 AWKWARD_FIX_WRITER_SENTINELS 裡）：寫卡除雷也開時說明看得到這一條，
/// 照抄進說明就不給那一張的說明。
export const AWKWARD_FIX_ENTRY_SENTINELS: readonly string[] = [
  "不推辭、不解釋，順著她的話說下去；可以自然把同樣的感受回給她",
];

// ── 只帶這一輪用得到的段落（開關 ANALYZE_GUIDE_V3_WRITER_SCOPED，Bruce 2026-11-24 修改規格第 2 版「字 7、字 8」）────────────────
// 規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 4 節。寫卡的系統提示詞原本每一輪都帶五種任務的定義（接住、共鳴、帶張力、
// 推進、收）和六種球的接法，不管這一輪排了什麼：她心情差、只排兩張共鳴時，寫卡照樣讀到推進七行、帶張力六行。開了之後這兩段從
// 系統提示詞搬到使用者訊息，放在卡片規格前面，只列這一輪用得到的：
// - 任務：只列這一輪排到的任務，整條照列（連同底下縮排的子項目）。她開心分享時換上的那張共鳴，任務字自己就講完了，不另外帶共鳴的
//   定義。帶張力的手法清單因此只在這一輪有排帶張力時才出現（字 7）。
// - 她丟來的球：只列讀局面判的那一種（生活、高點、調侃、試探、煞車各對一行）；她這一輪傳了三則以上，再加「一輪連發多句」那一行；
//   其他類別（情緒、大笑收尾、認真問、問他的事、問他意見、開窗）原文沒有對應的行，不列。
// 字是寫卡當下看到的那一份（其他開關改過之後的），一個字都不另外改。曖昧、他的事怎麼寫、口吻、寫卡時留意照舊留在系統提示詞
//（曖昧裡有「不帶性行為的暗示」這條上限，每一輪都要看到）。讀局面、排卡、說明步驟都不變。沒開跟今天一字不差。

/// 搬走的兩段在 A5 裡的小標。
export const WRITER_SCOPED_TASK_TITLE = "任務";
export const WRITER_SCOPED_BALL_TITLE = "她丟來的球，接法和理由";

/// 系統提示詞「任務」小標下面原本是五條定義，搬走之後留這一句，告訴寫卡定義在哪裡。
export const WRITER_SCOPED_POINTER =
  "這一輪用得到的任務怎麼寫、她丟來的球怎麼接，列在使用者訊息的「這一輪會用到的任務與接法」。";

/// 使用者訊息多的那一段的標題。
export const WRITER_SCOPED_SECTION_TITLE = "## 這一輪會用到的任務與接法";

/// 任務照說明書的先後列。
const WRITER_SCOPED_TASK_ORDER: readonly Task[] = [
  "接住",
  "共鳴",
  "帶張力",
  "推進",
  "收",
];

/// 讀局面判她這一輪在做什麼 → 「她丟來的球」那一段裡對應的那一行（只寫每行開頭幾個字，對不上就丟錯）。
export const WRITER_SCOPED_BALL_LINE: Readonly<
  Partial<Record<ReadTags["herMove"], string>>
> = {
  生活: "- 生活、事情：",
  高點: "- 高點（",
  調侃: "- 調侃他：",
  試探: "- 試探（",
  煞車: "- 煞車（",
};

/// 她這一輪傳了幾則以上，才加「一輪連發多句」那一行。
export const WRITER_SCOPED_MANY_LINES_MIN = 3;
export const WRITER_SCOPED_MANY_LINES = "- 一輪連發多句：";

/// A5 以單獨一行的粗體小標（**…**）分段：回那一段從第幾行開始、到哪一行之前結束（下一個小標，或最後）。
function a5BlockRange(
  lines: readonly string[],
  title: string,
): readonly [number, number] {
  const starts = lines.flatMap((l, i) => (l === `**${title}**` ? [i] : []));
  if (starts.length !== 1) {
    throw new Error(
      `two_stage_prompts: expected one A5 block, found ${starts.length}: ${title}`,
    );
  }
  const next = lines.findIndex((l, i) =>
    i > starts[0] && /^\*\*.+\*\*$/.test(l)
  );
  return [starts[0], next === -1 ? lines.length : next];
}

/// 那一段小標以下有字的行（去掉小標與空行）。
function a5BlockBody(lines: readonly string[], title: string): string[] {
  const [start, end] = a5BlockRange(lines, title);
  return lines.slice(start + 1, end).filter((l) => l !== "");
}

/// 「任務」那一段裡以「- **名稱**：」開頭的那一條，連同底下縮排的子項目。
function taskBulletLines(body: readonly string[], task: Task): string[] {
  const at = body.flatMap((
    l,
    i,
  ) => (l.startsWith(`- **${task}**：`) ? [i] : []));
  if (at.length !== 1) {
    throw new Error(
      `two_stage_prompts: expected one task bullet, found ${at.length}: ${task}`,
    );
  }
  const out = [body[at[0]]];
  for (let i = at[0] + 1; i < body.length && body[i].startsWith("  - "); i++) {
    out.push(body[i]);
  }
  return out;
}

/// 搬走之前先對一次：「任務」那一段剛好是五種任務的定義、「她丟來的球」那一段剛好是認得的那六行。說明書多了一條這裡不認得的，
/// 搬走之後寫卡就永遠看不到它，所以直接丟錯（測試會先失敗），不悄悄漏掉。
function scopedBlocks(a5: string): {
  readonly lines: string[];
  readonly taskBody: string[];
  readonly ballBody: string[];
} {
  const lines = a5.split("\n");
  const taskBody = a5BlockBody(lines, WRITER_SCOPED_TASK_TITLE);
  const known = WRITER_SCOPED_TASK_ORDER.flatMap((task) =>
    taskBulletLines(taskBody, task)
  );
  if (known.length !== taskBody.length) {
    throw new Error(
      "two_stage_prompts: A5 task block has lines outside the five tasks",
    );
  }
  const ballBody = a5BlockBody(lines, WRITER_SCOPED_BALL_TITLE);
  const prefixes = [
    ...Object.values(WRITER_SCOPED_BALL_LINE),
    WRITER_SCOPED_MANY_LINES,
  ];
  if (
    ballBody.length !== prefixes.length ||
    !prefixes.every((p) => ballBody.filter((l) => l.startsWith(p)).length === 1)
  ) {
    throw new Error(
      "two_stage_prompts: A5 ball block does not match the known lines",
    );
  }
  return { lines, taskBody, ballBody };
}

/// 只帶這一輪用得到的段落開時寫卡系統提示詞的 A5：「她丟來的球」整段拿掉，「任務」小標下面的五條定義換成一句指到使用者訊息。
/// a5＝寫卡看到的 A5（twoStageWriterSections 改完的那一份）。
export function writerScopedA5(a5: string): string {
  const { lines } = scopedBlocks(a5);
  const [ballStart, ballEnd] = a5BlockRange(lines, WRITER_SCOPED_BALL_TITLE);
  const kept = [...lines.slice(0, ballStart), ...lines.slice(ballEnd)];
  const [taskStart, taskEnd] = a5BlockRange(kept, WRITER_SCOPED_TASK_TITLE);
  return [
    ...kept.slice(0, taskStart + 1),
    "",
    WRITER_SCOPED_POINTER,
    "",
    ...kept.slice(taskEnd),
  ].join("\n");
}

/// 只帶這一輪用得到的段落開時使用者訊息多的那一段（放在卡片規格前面）：這一輪排到的任務的定義，加讀局面判的那一種球的接法。
/// a5＝寫卡看到的 A5（還沒搬走那兩段的那一份），字照它一個都不改。
export function writerScopedSection(args: {
  readonly a5: string;
  readonly cards: readonly CardSpec[];
  readonly herMove: ReadTags["herMove"];
  /// 她最新這一輪傳了幾則。
  readonly herLatestCount: number;
}): string {
  const { taskBody, ballBody } = scopedBlocks(args.a5);
  // 她開心分享時換上的那張共鳴（HAPPY_SHARE_TASK）任務字自己講完了，不算用到共鳴的定義。
  const used = new Set(
    args.cards.filter((c) => c.note !== "happy_share").map((c) => c.task),
  );
  const ballPrefixes = [
    ...(WRITER_SCOPED_BALL_LINE[args.herMove]
      ? [WRITER_SCOPED_BALL_LINE[args.herMove]!]
      : []),
    ...(args.herLatestCount >= WRITER_SCOPED_MANY_LINES_MIN
      ? [WRITER_SCOPED_MANY_LINES]
      : []),
  ];
  return [
    WRITER_SCOPED_SECTION_TITLE,
    ...WRITER_SCOPED_TASK_ORDER.filter((task) => used.has(task)).flatMap((
      task,
    ) => taskBulletLines(taskBody, task)),
    ...ballPrefixes.map((p) => ballBody.find((l) => l.startsWith(p))!),
  ].join("\n");
}

/// 只帶這一輪用得到的段落開時卡片多比的外洩哨兵：新加的只有那一句指引與那一段的標題（搬過去的定義是原本就有的字）。
export const WRITER_SCOPED_WRITER_SENTINELS: readonly string[] = [
  "這一輪用得到的任務怎麼寫、她丟來的球怎麼接",
  "列在使用者訊息的「這一輪會用到的任務與接法」",
  "這一輪會用到的任務與接法",
];

export const WRITE_MEDIA_RULES = `## 照片和貼圖
- 她傳照片，是想跟他分享：接她分享的這件事。
- 方括號裡的字是辨識程式寫的照片描述，不是她說的話：不照搬描述裡的用字，也不假裝看到描述以外的東西。
- 貼圖和表情符號是她的語氣：跟旁邊那句話一起讀，用來抓她的心情，不拿出來講。`;

/// 新加段落的外洩哨兵（只在兩段式寫出來的卡上檢查）：正常的回覆不會出現這些說法。
export const TWO_STAGE_WRITER_SENTINELS: readonly string[] = [
  "原封不動傳出去的自然句子",
  "下一步會另外說明給用戶",
  "辨識程式寫的照片描述",
];

export function writeSystemPromptTwoStage(
  sections: Readonly<Record<GuideV3SectionId, string>> = GUIDE_V3_SECTIONS,
  safetyRules: string = WRITE_SAFETY_FLOOR,
  leakDirective: string = PROMPT_LEAK_DEFENSE_DIRECTIVE,
  /// 帶張力改寫法開時，A5 的帶張力那幾行換成新的寫法（TENSION_STYLE_A5_EDITS）；寫卡瘦身開時，A5「讓她也投入」少一句
  ///（WRITER_TRIM_A5_EDITS）；去尷尬開時，被誇那一行（AWKWARD_FIX_NATURAL_EDITS）與 A5 三行（AWKWARD_FIX_A5_EDITS）換新的；
  /// 寫卡除雷開時，A5 再改五行（WRITER_TIDY_A5_EDITS）、輸出格式改兩行（WRITER_TIDY_OUTPUT_FORMAT_EDITS）；只帶這一輪用得到的
  /// 段落開時，A5 的任務定義與「她丟來的球」搬到使用者訊息（writerScopedA5）。
  options: {
    readonly tensionStyle?: boolean;
    readonly writerTrim?: boolean;
    readonly awkwardFix?: boolean;
    readonly writerTidy?: boolean;
    readonly writerScoped?: boolean;
    /// 寫卡提示詞第二批（#127 字 10、12、13）：A5 最後再改四行（WRITER_TIDY2_A5_EDITS）。
    readonly writerTidy2?: boolean;
  } = {},
): string {
  const writer = twoStageWriterSections(sections, options);
  return [
    "你是 VibeSync 對話分析的「寫句子」步驟：照使用者訊息裡每張卡的規格，寫他可以直接傳給她的訊息。",
    writeNaturalRules(options),
    sections.A2,
    sections.A3,
    WRITE_MEDIA_RULES,
    options.writerScoped ? writerScopedA5(writer.A5) : writer.A5,
    writer.A6,
    writeOutputFormat(options),
    safetyRules.trim(),
    leakDirective.trim(),
  ].join("\n\n");
}

/// 條目寫法裡提到「「有他」做法」的（B23），寫卡看到的也換成新名稱。
export function twoStageEntryWriting(entry: GuideV3Entry): string {
  return entry.writing.replaceAll(
    "「有他」做法",
    `「${TWO_STAGE_METHOD_LABEL}」`,
  );
}

/// 她開心分享時換上的那張共鳴：說明書的共鳴是寫她氣頭上或難過時，這張另外講清楚是陪她開心。
/// 第 2 輪改成講那件事本身（Bruce 10/19：「你整個人都亮亮的」不自然；第 1 輪這張常在形容她的樣子）。
export const HAPPY_SHARE_TASK =
  "共鳴（她在分享開心或得意的事：跟她一起為那件事高興，說那件事好在哪）";

const QUOTE_MAX_CHARS = 30;

/// 規格裡引她的那一則：去掉引用前綴與表情、空白收成一格，太長就截短。表情不引（第 2 輪，Bruce
/// 10/19：特別挑她的語氣去評價很不自然）：規格裡少了表情，寫卡就不會把它當成要回的東西；
/// 對話稿裡照樣看得到。跟排卡判斷「有沒有字可以引」用同一份（rules.ts herLineText）。
export function quoteHerLine(content: string): string {
  const text = herLineText(content);
  const chars = [...text];
  return chars.length > QUOTE_MAX_CHARS
    ? `${chars.slice(0, QUOTE_MAX_CHARS - 1).join("")}…`
    : text;
}

/// 規格裡的一則：「她的「…」」；併進來的照片、貼圖（rules.ts assignAnswers 的 with）註明第幾則，
/// 對話稿上她最新這一輪有逐則編號，寫卡看得到那幾則是什麼，規格裡不重抄辨識描述。
function answerQuote(at: AnswerLine, herLatest: readonly string[]): string {
  const folded = at.with.filter((line) =>
    line >= 1 && line <= herLatest.length
  );
  const note = folded.length > 0 ? `（連同第 ${folded.join("、")} 則）` : "";
  return `她的「${quoteHerLine(herLatest[at.line - 1])}」${note}`;
}

/// 第 2 輪（Bruce 10/19 盲選理由）：「這張接」是每張都要先回的那則，「可以順帶」是這張可以多接的
/// 一則。編號不在她最新這一輪、或那一則沒有字可以引，就不寫（不會出現「她的「」」）。說明步驟
///（explain.ts）也用同一份。
export function answerParts(
  answer: CardAnswer | undefined,
  herLatest: readonly string[],
): string[] {
  const inRange = (at: AnswerLine) =>
    at.line >= 1 && at.line <= herLatest.length &&
    quoteHerLine(herLatest[at.line - 1]) !== "";
  if (!answer || !inRange(answer.main)) return [];
  return [
    `這張接：${answerQuote(answer.main, herLatest)}`,
    ...(answer.extra && inRange(answer.extra)
      ? [`可以順帶：${answerQuote(answer.extra, herLatest)}`]
      : []),
  ];
}

/// 規格裡回她哪一則的那幾段（answerParts），抽到短版的那一張在「這張接」後面多寫短版的誇法
///（LIGHT_SHORT_CARD_PART），回她很短甜話的卡在同一個位置多寫短回的指示（SWEET_SHORT_CARD_PART）。寫卡與說明都用這一份。
/// 兩個不會在同一張（她撒嬌時直接誇，不抽短版）；萬一都有，短回在前。
export function specAnswerParts(
  spec: CardSpec,
  herLatest: readonly string[],
): string[] {
  const parts = answerParts(spec.answer, herLatest);
  if (parts.length === 0) return parts;
  const notes = [
    ...(spec.sweetShort ? [SWEET_SHORT_CARD_PART] : []),
    ...(spec.shortPraise ? [LIGHT_SHORT_CARD_PART] : []),
  ];
  return notes.length === 0 ? parts : [parts[0], ...notes, ...parts.slice(1)];
}

/// 有走向的卡（開關 ANALYZE_GUIDE_V3_DIRECTIONS）：先接她那則，再寫「接下來」；不印「可以順帶」，
/// 接另一則要回的那句直接寫進「接下來」。
function directionParts(
  spec: CardSpec,
  herLatest: readonly string[],
  awkwardFix: boolean,
  writerTidy: boolean,
): string[] {
  const main = spec.answer?.main;
  const head = main
    ? specAnswerParts({ ...spec, answer: { main } }, herLatest)
    : [];
  const next = spec.direction === "接另一則"
    ? spec.answer?.extra &&
        spec.answer.extra.line >= 1 &&
        spec.answer.extra.line <= herLatest.length
      ? `${ANOTHER_LINE_PREFIX}${
        answerQuote(spec.answer.extra, herLatest).replace(/^她的/, "")
      }`
      : null
    : spec.directionAnswerFirst
    ? awkwardFix
      ? AWKWARD_FIX_ASK_TEXT_ANSWER_FIRST
      : DIRECTION_TEXT_ANSWER_FIRST
    : awkwardFix && spec.direction === "問下去"
    ? AWKWARD_FIX_ASK_TEXT
    : writerTidy && spec.direction === "兩個人"
    ? WRITER_TIDY_TWO_PEOPLE_TEXT
    : spec.sameFeeling && spec.direction === "停在這"
    ? SWEET_TWO_NEXT_TEXT
    : spec.direction
    ? DIRECTION_TEXT[spec.direction]
    : null;
  return [
    ...head,
    ...(next ? [`接下來：${next}`] : []),
    ...(spec.directionRepeat ? [DIRECTION_REPEAT_NOTE] : []),
  ];
}

/// 兩段式的規格行：任務之後先講這張接她哪一則、可以順帶哪一則，「有他」做法改叫「他的事怎麼寫」。
export function cardSpecLineTwoStage(
  spec: CardSpec,
  n: number,
  herLatest: readonly string[],
  /// 寫卡瘦身開著、標到 B47 時：收卡的任務字換成 WRITER_TRIM_VENUE_CLOSE_TASK。去尷尬開時「問下去」的接下來換新的
  ///（AWKWARD_FIX_ASK_TEXT）；寫卡除雷開時「兩個人」的接下來換新的（WRITER_TIDY_TWO_PEOPLE_TEXT）。沒給跟今天一樣。
  options: {
    readonly venueClose?: boolean;
    readonly awkwardFix?: boolean;
    readonly writerTidy?: boolean;
    /// 寫卡提示詞第二批（#127 字 11）：標到 B28 時第一張接住多 WRITER_TIDY2_B28_CARD_PART。沒給跟今天一樣。
    readonly b28Seed?: boolean;
  } = {},
): string {
  const parts = [
    `${n}. 任務：${
      spec.note === "happy_share"
        ? HAPPY_SHARE_TASK
        : options.venueClose === true && spec.task === "收" && !spec.push
        ? WRITER_TRIM_VENUE_CLOSE_TASK
        : cardTaskText(spec)
    }`,
    ...(spec.direction
      ? directionParts(
        spec,
        herLatest,
        options.awkwardFix === true,
        options.writerTidy === true,
      )
      : specAnswerParts(spec, herLatest)),
    ...(options.b28Seed === true ? [WRITER_TIDY2_B28_CARD_PART] : []),
    `${TWO_STAGE_METHOD_LABEL}：${cardMethodText(spec)}`,
    `口吻：${spec.voice}`,
    spec.questionBudget === 0 ? "不問問題" : "問句最多 1 個",
  ];
  if (spec.angle > 0) parts.push("切入點要跟前面同規格的卡不同");
  return parts.join("｜");
}

/// 第 2 輪（Bruce 10/19 盲選理由，他的例句照用）：誇她的方式由程式照 praiseStyle 挑一句放進
/// 使用者訊息，不讓寫卡自己判斷兩人到哪一步，也不把兩種寫法同時擺給它挑。
const LIGHT_PRAISE_TEXT =
  "她傳自拍、問他好不好看或討稱讚時：輕輕誇一句、不用給太多，帶點玩笑、留一點讓她猜，像她傳自拍時回「美啊 已戀愛。哈哈哈哈 不錯啦」。";

/// 寫卡除雷（開關 ANALYZE_GUIDE_V3_WRITER_TIDY，字 6；Bruce 2026-11-24「例句不留」）：輕輕誇那一句拿掉最後的例句，前面一字不改
///（測試會對：上面那一句去掉例句就是這一句）。直接誇那一句本來就沒有例句。
export const WRITER_TIDY_LIGHT_PRAISE_TEXT =
  "她傳自拍、問他好不好看或討稱讚時：輕輕誇一句、不用給太多，帶點玩笑、留一點讓她猜。";

export const PRAISE_TEXT: Readonly<Record<PraiseStyle, string>> = {
  direct:
    "她傳自拍、問他好不好看或討稱讚時：直接誇、講明白，不賣關子、不吊著她。",
  light: LIGHT_PRAISE_TEXT,
  // 短版稱讚（開關 ANALYZE_GUIDE_V3_SHORT_PRAISE）：短版不寫在這一段（第 3 輪真跑寫在這裡時，寫出來還是
  // 一般的回法），改寫在那一張卡的規格（LIGHT_SHORT_CARD_PART）；這一段跟輕輕誇一樣。
  light_short: LIGHT_PRAISE_TEXT,
};

/// 短版稱讚（Bruce 2026-10-20「可以」：還沒交往時偶爾用，要短，太長會油）：抽到短版時，plan.ts 挑的那一張卡
/// 在「這張接」後面多這一段。只講形狀、不放例句（他提醒例句會被照抄）；她沒在討稱讚就照一般寫。
export const LIGHT_SHORT_CARD_PART =
  "誇法（她傳自拍、問好不好看或討稱讚時）：這張只回很短的一句，誇張到一看就知道在開玩笑，用正面的說法，不解釋";

/// 短版稱讚開時，卡片多比的外洩哨兵（上面那段裡只有提示詞才寫的說法）：抄進卡片就拿掉那張。
export const SHORT_PRAISE_WRITER_SENTINELS: readonly string[] = [
  "這張只回很短的一句",
  "誇張到一看就知道在開玩笑",
];

/// 甜話短回（開關 ANALYZE_GUIDE_V3_SWEET_SHORT，Eric 2026-10-22「照預設」，指示照他核准的「短短回她一句就好」）：她最新那句
/// 是很短的甜話時，回那句的卡在「這張接」後面多這一段（rules.ts arrangeSweetShort 排）。不放例句（例句會被照抄），也不替她
/// 下標籤（寫「撒嬌」「甜話」，卡片容易變成評她「又在撒嬌」）；她說了什麼，寫卡從「這張接」與對話稿看得到。
export const SWEET_SHORT_CARD_PART = "短短回她一句就好";

/// 甜話短回排到時，卡片多比的外洩哨兵：上面那段整句（8 個字，共用比對最短收 8 個字）。給她的訊息不會用「她」稱呼她，
/// 正常的卡不會有這一句。只比卡片、不比說明：說明講這張「短短回她一句就好」是自然的白話，拿掉反而少了那張的說明；照抄
/// 規格的結構仍由說明自己的哨兵（explain.ts EXPLAIN_SENTINELS）擋。
export const SWEET_SHORT_WRITER_SENTINELS: readonly string[] = [
  SWEET_SHORT_CARD_PART,
];

/// 撒嬌只出兩張（開關 ANALYZE_GUIDE_V3_SWEET_TWO，#127 規格第 4 節「刀 3a」）的第二張的接下來：照規格「短短一兩句、不開新話題，回她
/// 同樣的感受」——「停在這」原本的寫法（DIRECTION_TEXT）多「回她同樣的感受」。研究：「跟你聊天好舒服喔」那題，打勾的 5 張裡 4 張是
/// 回同樣的感受（「我也是 跟你聊天很放鬆…」）。不放例句（例句會被照抄）。
export const SWEET_TWO_NEXT_TEXT =
  "短短一兩句就好，回她同樣的感受，不另外開新的話題";

/// 撒嬌只出兩張排到時，卡片多比的外洩哨兵：上面那一句裡新加的說法（給她的訊息不會用「她」稱呼她，正常的卡不會有）。只比卡片。
export const SWEET_TWO_WRITER_SENTINELS: readonly string[] = [
  "短短一兩句就好，回她同樣的感受",
  "回她同樣的感受，不另外開新的話題",
];

/// 甜話短回開時讀局面 worthyLines 那一條（Codex 主審第 1 輪 P2：「情感」也包含難過、生氣、痛，「腿好痛」「想你」都標情感時
/// 分不出哪句是甜話）：kind 多一種「撒嬌」，由讀局面逐則標她對他撒嬌或示愛的那一則；情感拿掉撒嬌、示愛，只剩帶著情緒的；一則
/// 算好幾種時照問他、撒嬌、情感的順序。例句是我們寫的類型，不是哪一段真實對話。其他欄位、其他文字照 READ_TWO_STAGE_NOTES。
export const SWEET_WORTHY_LINES_NOTE =
  "- worthyLines：她最新這一輪值得接的訊息，一則一項。line 填對話稿上那一則前面的編號；label 用幾個字寫那則在講什麼；kind 填「問他」（她直接問他、要他的看法，或想聽他說好不好看、厲不厲害）、「撒嬌」（這一則本身在對他撒嬌或示愛，例如說想他、要他抱抱、說愛他或喜歡他、跟他討親親；只是說累、痛或心情不好，填「情感」）、「情感」（帶著開心、難過、生氣的情緒）、「照片或貼圖」（照片、貼圖或只有表情符號），其他都填「其他」；一則同時算好幾種時，照問他、撒嬌、情感的順序填前面那種。單純附和、語助詞，或跟前一則講同一件事的，可以不列。";

/// 不記帳不承諾（開關 ANALYZE_GUIDE_V3_NO_IOU，Bruce 2026-10-22）開時讀局面多的一行，接在 herAffection 那一行下面（readTwoStageNotes）：
/// 排卡在交往中她撒嬌示愛或喊累時不排推進（種子）。例子是我們寫的類型，不是哪一段真實對話。
export const HER_TIRED_NOTE =
  "- herTired：她這一輪在喊累，或說身體痠痛、不舒服，例如說好累、腳很痠、頭痛、沒睡飽。";

/// 上面那一行的外洩哨兵（開關開時，判讀與要等她做什麼照抄就不給，比的位置跟 SWEET_READ_LEAK_SENTINELS 一樣）：照抄自那一行，
/// 而且帶只有提示詞才會寫的記號（欄位名接它的定義、「例如說」接一串例子）；一般判讀自己也會講的話（「她說好累、腳很痠」）不當哨兵。
export const NO_IOU_READ_SENTINELS: readonly string[] = [
  "herTired：她這一輪在喊累",
  "或說身體痠痛、不舒服，例如說好累",
];

/// 不記帳不承諾開時交給 vetPlanText 多比的哨兵（原樣與簡轉繁整理過的，去掉重複）。
export const NO_IOU_READ_LEAK_SENTINELS: readonly string[] = [
  ...new Set([
    ...NO_IOU_READ_SENTINELS,
    ...NO_IOU_READ_SENTINELS.map((s) => normalizeOutgoingScript(s) ?? s),
  ]),
];

/// 讀局面兩段式的欄位說明：甜話短回開時 worthyLines 那一條換成 SWEET_WORTHY_LINES_NOTE、不記帳不承諾開時 herAffection 那一行
/// 下面多 HER_TIRED_NOTE（兩個各自獨立，都開就兩處都改；原文那一行對不上就丟錯，測試會先失敗）；都沒開就是 READ_TWO_STAGE_NOTES
/// 原文。
export interface ReadTwoStageNoteOptions {
  readonly sweetShort?: boolean;
  readonly noIou?: boolean;
  /// 她說想去不算約（開關 ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT，#127 刀 5）：最後多一段「開窗」的定義（OPEN_WINDOW_STRICT_NOTE）。
  readonly openWindowStrict?: boolean;
}

export function readTwoStageNotes(
  options: ReadTwoStageNoteOptions = {},
): string {
  const edits: LineEdit[] = [
    // 回兩行＝那一行照留、下面插一行。
    ...(options.noIou
      ? [{
        startsWith: "- herAffection：",
        edit: (line: string) => `${line}\n${HER_TIRED_NOTE}`,
      }]
      : []),
    ...(options.sweetShort
      ? [{ startsWith: "- worthyLines：", edit: () => SWEET_WORTHY_LINES_NOTE }]
      : []),
  ];
  const notes = edits.length > 0
    ? applyLineEdits(READ_TWO_STAGE_NOTES, edits)
    : READ_TWO_STAGE_NOTES;
  return options.openWindowStrict
    ? `${notes}\n\n${OPEN_WINDOW_STRICT_NOTE}`
    : notes;
}

/// 她說想去不算約（開關 ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT，#127 規格第 3 節「刀 5」；Bruce 2026-12-01「照規格的預設」）：讀局面看到的
/// 「開窗」加一句定義，接在兩段式欄位說明的最後（readTwoStageNotes）。只改讀局面那一份，說明書原文（guide_text.ts）不動。研究：她說
/// 「我這週末想去」容易被標成開窗、排出「週末我帶你去 時間我來排」，自己攬下安排的卡兩批都是 75–79% 尷尬。
export const OPEN_WINDOW_STRICT_NOTE = `## herMove 的「開窗」
開窗：她問他什麼時候有空、說她哪天有空、問他要不要一起，或主動提可以一起去。她只是說自己想去某個地方、問地點或怎麼去，不算開窗，算問他的事。`;

/// 上面那一段的外洩哨兵（開關開時，判讀與要等她做什麼照抄就不給，比的位置跟 SWEET_READ_LEAK_SENTINELS 一樣）：照抄自那一段，
/// 而且帶只有提示詞才會寫的記號（欄位名、「不算開窗，算問他的事」這種判法）；一般判讀自己也會講的話（「她只是說自己想去那家店」）
/// 不當哨兵。
export const OPEN_WINDOW_READ_SENTINELS: readonly string[] = [
  "herMove 的「開窗」",
  "說她哪天有空、問他要不要一起，或主動提可以一起去",
  "問地點或怎麼去，不算開窗，算問他的事",
];

/// 她說想去不算約開時交給 vetPlanText 多比的哨兵（原樣與簡轉繁整理過的，去掉重複）。
export const OPEN_WINDOW_READ_LEAK_SENTINELS: readonly string[] = [
  ...new Set([
    ...OPEN_WINDOW_READ_SENTINELS,
    ...OPEN_WINDOW_READ_SENTINELS.map((s) => normalizeOutgoingScript(s) ?? s),
  ]),
];

/// 刀 5 的 B13 觸發（讀局面與寫卡看到的那份；說明書 entries.ts 原文不動）：跟「開窗」的定義同一個說法。
export const OPEN_WINDOW_STRICT_B13_TRIGGER =
  "她開窗（問他時間、說她有空、問他要不要一起）";

/// 上面那一句的外洩哨兵（Codex 主審第 1 輪 P2）：開關開時這一句進讀局面的條目，選中 B13 時也進寫卡與說明；模型照抄、又沒帶
/// 「B13」編號時，原本的檢查擋不住。開頭與括號裡那一串各一條（模型可能只抄括號裡的），都帶只有提示詞才會寫的記號（「她開窗（」
/// 這種條目寫法、用「他」「她」並列三種開窗的說法）；判讀、卡片、說明都是對著「你」講，不會這樣寫。
export const OPEN_WINDOW_STRICT_TRIGGER_SENTINELS: readonly string[] = [
  "她開窗（問他時間",
  "問他時間、說她有空、問他要不要一起",
];

/// 她說想去不算約開時讀局面、寫卡、說明都多比的那一份（原樣與簡轉繁整理過的，去掉重複）。
export const OPEN_WINDOW_STRICT_TRIGGER_LEAK_SENTINELS: readonly string[] = [
  ...new Set([
    ...OPEN_WINDOW_STRICT_TRIGGER_SENTINELS,
    ...OPEN_WINDOW_STRICT_TRIGGER_SENTINELS.map((s) =>
      normalizeOutgoingScript(s) ?? s
    ),
  ]),
];

/// 開關開時讀局面與計畫用的條目：只把 B13 的觸發換成 OPEN_WINDOW_STRICT_B13_TRIGGER，其他一字不動。說明書的 B13 不是「她開窗（」
/// 開頭、或不是剛好一條時丟錯：Bruce 改了說明書、這裡沒跟著改時，測試會先失敗，不會悄悄換錯。
export function openWindowStrictEntries(
  entries: readonly GuideV3Entry[] = GUIDE_V3_ENTRIES,
): GuideV3Entry[] {
  const b13 = entries.filter((e) => e.id === "B13");
  if (b13.length !== 1 || !b13[0].trigger.startsWith("她開窗（")) {
    throw new Error(
      "two_stage_prompts: expected one B13 starting with 她開窗（",
    );
  }
  return entries.map((e) =>
    e.id === "B13" ? { ...e, trigger: OPEN_WINDOW_STRICT_B13_TRIGGER } : e
  );
}

/// 上面那一條新加的說法的外洩哨兵（甜話短回開時，判讀與要等她做什麼照抄就不給，跟 TWO_STAGE_READ_SENTINELS 同一套）：每句都
/// 照抄自 SWEET_WORTHY_LINES_NOTE，而且帶只有提示詞才會寫的記號（種類名接它的定義、「填「情感」」、種類的先後）；一般判讀自己
/// 也會講的話（「她在跟你撒嬌」）不當哨兵。沿用的那幾段已經在 TWO_STAGE_READ_SENTINELS。
export const SWEET_READ_SENTINELS: readonly string[] = [
  "「撒嬌」（這一則本身在對他撒嬌或示愛",
  "只是說累、痛或心情不好，填「情感」",
  "「情感」（帶著開心、難過、生氣的情緒）",
  "一則同時算好幾種時，照問他、撒嬌、情感的順序",
];

/// 甜話短回開時交給 vetPlanText 多比的哨兵（原樣與簡轉繁整理過的，去掉重複）。
export const SWEET_READ_LEAK_SENTINELS: readonly string[] = [
  ...new Set([
    ...SWEET_READ_SENTINELS,
    ...SWEET_READ_SENTINELS.map((s) => normalizeOutgoingScript(s) ?? s),
  ]),
];

/// 寫卡除雷開時輕輕誇（含短版那一次）換成沒有例句的那一句；直接誇照舊。寫卡與說明用同一份。
export function praiseSection(
  style: PraiseStyle,
  options: { readonly writerTidy?: boolean } = {},
): string {
  return `## 稱讚\n${
    options.writerTidy && style !== "direct"
      ? WRITER_TIDY_LIGHT_PRAISE_TEXT
      : PRAISE_TEXT[style]
  }`;
}

export function writeUserPromptTwoStage(args: {
  readonly turns: readonly Turn[];
  readonly tags: ReadTags;
  readonly entries: readonly GuideV3Entry[];
  readonly cards: readonly CardSpec[];
  readonly background?: GuideV3Background;
  readonly previousRound?: GuideV3PreviousRound;
  /// 出卡、收尾的計畫才有（plan.ts）；沒給就不放稱讚那段。
  readonly praise?: PraiseStyle;
  /// 寫卡瘦身開著、標到 B47 時（stream_flow.ts）：收卡的任務字換成 WRITER_TRIM_VENUE_CLOSE_TASK。沒給跟今天一樣。
  readonly venueClose?: boolean;
  /// 走向的規格標題那一句（開關 ANALYZE_GUIDE_V3_DIRECTIONS_NOTE）。沒給跟今天一樣。
  readonly directionsNote?: boolean;
  /// 去尷尬（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX）：B04 的寫法與「問下去」的接下來換新的。沒給跟今天一樣。
  readonly awkwardFix?: boolean;
  /// 寫卡除雷（開關 ANALYZE_GUIDE_V3_WRITER_TIDY）：B44 的寫法、「兩個人」的接下來、輕輕誇那一句（拿掉例句）換新的。稱讚那一段
  /// 帶不帶由計畫決定（plan.ts：開了之後標到 B22、B44 才有 praise）。沒給跟今天一樣。
  readonly writerTidy?: boolean;
  /// 只帶這一輪用得到的段落（開關 ANALYZE_GUIDE_V3_WRITER_SCOPED）：給了就在卡片規格前面（稱讚那一段之前）多「## 這一輪會用到的
  /// 任務與接法」。字從寫卡看到的 A5 取，所以要給跟系統提示詞同一組開關（帶張力改寫法、寫卡瘦身放這裡；去尷尬、寫卡除雷用上面
  /// 那兩欄）。沒給跟今天一樣。
  readonly writerScoped?: {
    readonly tensionStyle?: boolean;
    readonly writerTrim?: boolean;
  };
  /// 寫卡提示詞第二批（開關 ANALYZE_GUIDE_V3_WRITER_TIDY2，#127 字 10–13）：B28 的寫法換新的、標到 B28 時第一張接住多
  /// WRITER_TIDY2_B28_CARD_PART；只帶這一輪用得到的段落開時，那一段的字也是改過的 A5。沒給跟今天一樣。
  readonly writerTidy2?: boolean;
}): string {
  const herLatest = latestHerMessages(args.turns);
  const {
    praise,
    venueClose,
    directionsNote,
    awkwardFix,
    writerTidy,
    writerScoped,
    writerTidy2,
    ...rest
  } = args;
  // 字 11：給寫卡的條目有 B28 時，第一張接住多「可以帶一句想見面聊聊看」。
  const b28SeedAt = writerTidy2 && args.entries.some((e) => e.id === "B28")
    ? args.cards.findIndex((c) => c.task === "接住")
    : -1;
  const scoped = writerScoped
    ? [writerScopedSection({
      a5: twoStageWriterSections(undefined, {
        ...writerScoped,
        ...(awkwardFix ? { awkwardFix: true } : {}),
        ...(writerTidy ? { writerTidy: true } : {}),
        ...(writerTidy2 ? { writerTidy2: true } : {}),
      }).A5,
      cards: args.cards,
      herMove: args.tags.herMove,
      herLatestCount: herLatest.length,
    })]
    : [];
  return writeUserPrompt({
    ...rest,
    variant: {
      numberLatestHerTurn: true,
      entryWriting: writerEntryWriting({
        ...(awkwardFix ? { awkwardFix: true } : {}),
        ...(writerTidy ? { writerTidy: true } : {}),
        ...(writerTidy2 ? { writerTidy2: true } : {}),
      }),
      specLine: (spec, n) =>
        cardSpecLineTwoStage(spec, n, herLatest, {
          venueClose,
          ...(awkwardFix ? { awkwardFix: true } : {}),
          ...(writerTidy ? { writerTidy: true } : {}),
          ...(n - 1 === b28SeedAt ? { b28Seed: true } : {}),
        }),
      beforeCards: [
        ...scoped,
        ...(praise
          ? [praiseSection(praise, writerTidy ? { writerTidy: true } : {})]
          : []),
      ],
      ...(directionsNote ? { cardsNote: DIRECTIONS_CARDS_NOTE } : {}),
    },
  });
}
