// 說明書 v3.7 的改法（Bruce 2026-11-13 回對齊九題，PR #121 issuecomment-6840742555 第 1、6 題：不另寫短版指南，直接改說明書
// 原文，只留一份）。Eric 2026-11-13「照預設」：先放在走向第二版開關（ANALYZE_GUIDE_V3_DIRECTIONS_V2）後面測，線上的 v3.6
//（guide_text.ts、entries.ts）一字不動、sha256 鎖照舊；這裡改出來的字另外鎖（guide_v37_test.ts）。第二版全開時把這裡併回原文、
// 版本改成 v3.7，再刪掉這個檔。
//
// 第二版開時，寫卡與說明兩步都看這一份（stream_flow.ts）：寫卡在這之上照舊套兩段式、帶張力、寫卡瘦身的改法
//（two_stage_prompts.ts twoStageWriterSections），說明的節錄與條目也用這一份，兩邊同一把尺。讀局面只看條目的觸發，觸發沒改。
import { GUIDE_V3_ENTRIES, type GuideV3Entry } from "./entries.ts";
import { GUIDE_V3_SECTIONS, type GuideV3SectionId } from "./guide_text.ts";
import { applyLineEdits, type LineEdit } from "./two_stage_prompts.ts";

/// 那一行裡的 from 要剛好出現一次，換成 to（原文改了就丟錯，測試會先失敗）。
function swap(line: string, from: string, to: string): string {
  if (line.split(from).length !== 2) {
    throw new Error(`guide_v37: expected one "${from}" in: ${line}`);
  }
  return line.replace(from, to);
}

/// 第二版開著的分析在紀錄裡的記號（wire.ts GuideV3Trace.guideVariant）。
export const GUIDE_V37_VARIANT = "v3.7" as const;

/// A5「每張卡都要做到」的新標題（第 6 題第 4 條：標題不再是「每張都要」）。說明步驟照這個名字找那一段（explain.ts）。
export const GUIDE_V37_GENERAL_HEADER = "寫的時候注意";

/// A5 的五處（第 6 題第 3、4、5 條；第 1 題：不限則數，一件事盡量只回一則，她講了不同的事才分開回）。
export const GUIDE_V37_A5_EDITS: readonly LineEdit[] = [
  // 第 3 條：接住不再要求往上加。
  {
    startsWith: "- **接住**：",
    edit: (l) =>
      swap(
        l,
        "先接受她給的話題和設定，再往上加他的反應或看法。",
        "先接受她給的話題和設定；接住就夠，有真的反應再加，不硬加。",
      ),
  },
  // 第 4 條：標題。
  {
    startsWith: "**每張卡都要做到**",
    edit: () => `**${GUIDE_V37_GENERAL_HEADER}**`,
  },
  // 第 3 條與第 1 題：則數。
  {
    startsWith: "- 一則一個重點",
    edit: (l) =>
      swap(
        l,
        "每張卡可以只有一則，也可以拆成 2–3 則短訊息，每則講一件事，總量還是跟她相當。",
        "一件事盡量只回一則；她講了不同的事才分開回，一則回一件，總量還是跟她相當。",
      ),
  },
  // 第 5 條：兩人的畫面要有契機。
  {
    startsWith: "- 講他自己時",
    edit: (l) =>
      swap(
        l,
        "聊開後可以把兩人放進同一個好笑的場景。",
        "她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過；不憑空造兩人的場景。",
      ),
  },
  // 第 4 條：讓她也投入不是每張都要；他只留「小觀點」，「小挑戰」連同它的定義那一句一起拿掉。
  {
    startsWith: "- 讓她也投入：",
    edit: (l) =>
      swap(
        swap(
          l,
          "丟一個她會想回應的小觀點或小挑戰；",
          "跟當下話題自然吻合時，才丟一個她會想回應的小觀點，不是每張都要；",
        ),
        "「小挑戰」是好玩、她接得住的，不是她要過的關；不對她的能力下負面定論。",
        "",
      ),
  },
];

/// 三條條目的新寫法（第 6 題第 1、2、7 條）。觸發不改。
/// - B04：他的字是「大方接受、不推辭，不用說出『收下』；可以自然把同樣的感受回給她」，拿掉「不急著回誇」。原文尾巴「一兩個字的
///   簡短自信就夠，不收下再撩」他沒提：跟「把同樣的感受回給她」對不上的「一兩個字」拿掉。開發組兩次付費跑都看到條目寫「接受」
///   時，卡片會把接受說出口（「這點我就收著了」「這個我接受」），正好是他不要的那一類；所以落字時不寫「接受」「收下」，改成講
///   他怎麼回（不推辭、不解釋，順著她的話說下去），其他照他的字。規格第 2.7 節有列給他看。
/// - B29：前半句照原文，「他沒說過原因就留空格」換成他的字。排卡也跟著不排留空格（rules.ts arrangeCards）。
/// - B44：整條換成他的字（原本「給一個具體、有根據的欣賞…例如…」就是第 5 輪點名的評分理由）。觸發還包含「你覺得我是
///   怎樣的人」，他 11/13 看完打勾表補了第二句（PR #121 issuecomment-6846276140）。
export const GUIDE_V37_ENTRY_WRITING: Readonly<Record<string, string>> = {
  B04:
    "好訊號；不推辭、不解釋，順著她的話說下去；可以自然把同樣的感受回給她。簡短自信就夠，不接著撩",
  B29:
    "給一句真實又輕鬆的答案，留一個她好接的點；不訴苦、不數落前任、不自貶。他沒說過原因時，用「還沒遇到適合的」這類誰都能說的回答，不留空格，也不編具體原因",
  B44:
    "她問有沒有加分，多半是開玩笑或撒嬌，順著玩就好；不給評分理由，不說「我很欣賞」。她問「你覺得我是怎樣的人」時，照實講一個印象，不列優缺點、不評分",
};

export function guideV37Sections(
  sections: Readonly<Record<GuideV3SectionId, string>> = GUIDE_V3_SECTIONS,
): Readonly<Record<GuideV3SectionId, string>> {
  return { ...sections, A5: applyLineEdits(sections.A5, GUIDE_V37_A5_EDITS) };
}

export function guideV37Entries(
  entries: readonly GuideV3Entry[] = GUIDE_V3_ENTRIES,
): readonly GuideV3Entry[] {
  const ids = new Set(entries.map((e) => e.id));
  for (const id of Object.keys(GUIDE_V37_ENTRY_WRITING)) {
    if (!ids.has(id)) throw new Error(`guide_v37: entry missing: ${id}`);
  }
  return entries.map((e) =>
    e.id in GUIDE_V37_ENTRY_WRITING
      ? { ...e, writing: GUIDE_V37_ENTRY_WRITING[e.id] }
      : e
  );
}

/// 第二版開時整條分析用的說明書（A 段只有 A5 不同；B 段只有三條的寫法不同）。
export const GUIDE_V37_SECTIONS = guideV37Sections();
export const GUIDE_V37_ENTRIES = guideV37Entries();
