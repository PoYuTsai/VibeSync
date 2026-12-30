// heat-response-v1（PRACTICE_HEAT_RESPONSE）PR 8 重做：她不談邀約時，提示與拆解卡在「組回應」
// 那一刻濾掉教他約、把她的「不」說成心動的句子。
//
// 先前那一版五輪主審被擋四輪，都是同一類：模型寫完以後新增的處理，在極端情況讓原本成功的
// 請求變失敗、或讓舊版 App 拿到空提示。所以這裡只有兩支純函式，守四件事：
// 1. 只決定「這一次請求看到什麼」。輸入是已經決定要送出的那一份（存檔裡的原稿），不寫回去、
//    不打回重寫、不多叫模型。
// 2. 不丟例外：任何內部錯誤都退回原稿照送（回傳同一個物件）。
// 3. 沒送 `acceptsGuidanceOnlyHint: true` 的請求（＝所有現有 App）提示完全不過濾：原稿整份
//    照送，回應跟開關關著逐位元組相同。
// 4. 每段文字只掃一次，規則都是線性的（見 `invite_reading.ts` 的說明）；不讀逐字稿、不讀她
//    最後一則。
import { HOLD_GUIDANCE } from "./hint.ts";
import type { InviteHold } from "./invite_maturity.ts";
import {
  tellsHimToInvite,
  twistsHerNo,
  withoutHeldAdvice,
} from "./invite_reading.ts";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 伺服器寫這張卡時自己標的邀約強度（`buildHintDecision` 照這一句實際的字標的，跟著卡一起存）：
 * 這四個值＝這一句本身就是在約。只讀欄位，不重跑認字。
 */
const INVITING_ROUTES: ReadonlySet<unknown> = new Set([
  "soft",
  "direct",
  "soft_invite_ready",
  "direct_invite_ready",
]);

/** 這張回覆卡照著貼會是在約她、或在扭曲她的拒絕。 */
function cardBreaksHold(reply: Json): boolean {
  const text = reply.text as string;
  return (isObject(reply.decision) &&
    INVITING_ROUTES.has(reply.decision.inviteRoute)) ||
    text.split(/[。！？!?；;\n，,、：:]/u).some((clause) =>
      tellsHimToInvite(clause.trim())
    ) ||
    twistsHerNo(text);
}

/**
 * Game 講評的兩個固定標籤：畫面與守門都靠它們（「Game 心法：」開頭、一定要有「速約任務」）。
 * 帶著標籤的那一句不管寫什麼都留著，所以講評的格式跟基準一樣；其餘的句子照規則拿掉。
 */
const COACHING_MARKERS = ["Game 心法：", "速約任務"];
const carriesMarker = (sentence: string): boolean =>
  COACHING_MARKERS.some((marker) => sentence.includes(marker));

/** 講評：拿掉那幾句；會被拿光就保留原講評。 */
function coachingForHold(coaching: string): string {
  const rest = withoutHeldAdvice(coaching, carriesMarker);
  return rest === "" ? coaching : rest;
}

/**
 * 看不見的字：空白、Unicode 格式字元（零寬空白 U+200B–U+200D、U+2060、U+FEFF…）、控制字元、
 * 組合用記號與變體選擇符（單獨存在時畫面上什麼都沒有）、Unicode 預設可忽略字元（含韓文填充字元
 * U+115F、U+1160、U+3164、U+FFA0）、盲文空白 U+2800。單一字元類別，線性。
 *
 * 這份名單列不完，所以只用在「送了 `acceptsGuidanceOnlyHint: true` 的請求」那條路——認錯的後果
 * 只是新版請求拿到一張空白卡、或多拿一句方向。沒送的請求不靠它（見 `hintForHold` 開頭）。
 */
const INVISIBLE_RE =
  /[\s\p{Cf}\p{Cc}\p{M}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** 這張卡有沒有可見內容（把看不見的字都去掉以後還有字）。 */
const hasVisibleText = (reply: Json): boolean =>
  (reply.text as string).replace(INVISIBLE_RE, "") !== "";

export interface HintForHold {
  /** 要送出去的那一份；沒有東西要改時就是傳進來的同一個物件。 */
  hint: Json;
  /** 這一次送出去的只有一句方向、沒有可貼的句子（算一顆提示、不扣聊天額度）。 */
  guidanceOnly: boolean;
}

/**
 * 提示：這一次請求實際要送出去的樣子。
 *
 * 沒送 `acceptsGuidanceOnlyHint: true` 的請求（＝所有現有 App）完全不過濾：第一行就回傳原稿
 * 同一個物件，不拿卡、不拿講評句。所以對現有 App，開著時提示的回應在同樣的模型回答下跟關著
 * 逐位元組相同——靠這一行成立，不靠任何「看不看得見」的判斷（主審兩輪 P1）。
 *
 * 送了的請求：「剩下的卡」只算有可見內容的卡；夾在有可見內容的卡之間、本身看不見的卡照留。
 *
 * | 情況 | 送出去的 |
 * | --- | --- |
 * | 請求沒送 `acceptsGuidanceOnlyHint: true` | 原稿（同一個物件） |
 * | `hold` 是 null、形狀看不懂、原稿本來就沒有可貼句（含每一張都看不見） | 原稿（同一個物件） |
 * | 沒有哪一張、哪一句要拿掉 | 原稿（同一個物件） |
 * | 拿掉以後還剩至少一張看得見的 | 剩下的卡＋拿掉那幾句的講評 |
 * | 一張看得見的都不剩 | `replies: []`＋一句方向＋`noPasteableKind: "guidance"` |
 * | 內部出錯 | 原稿（同一個物件） |
 */
export function hintForHold(
  original: Json,
  hold: InviteHold | null,
  acceptsGuidanceOnly: boolean,
): HintForHold {
  const asIs: HintForHold = { hint: original, guidanceOnly: false };
  if (acceptsGuidanceOnly !== true) return asIs;
  try {
    if (hold === null) return asIs;
    const { replies, coaching } = original;
    if (
      typeof coaching !== "string" || !Array.isArray(replies) ||
      replies.length === 0 ||
      !replies.every((reply) =>
        isObject(reply) && typeof reply.text === "string"
      )
    ) return asIs;
    // 原稿本身就沒有任何一張看得見：完全照基準（跟原稿沒有可貼句同一類）。
    if (!(replies as Json[]).some(hasVisibleText)) return asIs;
    const kept = (replies as Json[]).filter((reply) => !cardBreaksHold(reply));
    if (!kept.some(hasVisibleText)) {
      return {
        hint: {
          ...original,
          replies: [],
          coaching: coachingForHold(coaching),
          noPasteableReason: HOLD_GUIDANCE[hold],
          noPasteableKind: "guidance",
        },
        guidanceOnly: true,
      };
    }
    const said = coachingForHold(coaching);
    if (kept.length === replies.length && said === coaching) return asIs;
    return {
      hint: { ...original, replies: kept, coaching: said },
      guidanceOnly: false,
    };
  } catch {
    return asIs;
  }
}

/** 一個文字欄位：拿掉那幾句；不是字串、沒有東西要拿掉、或會變空，就是原本的值。 */
function fieldForHold(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const rest = withoutHeldAdvice(value);
  return rest === "" ? value : rest;
}

/**
 * 拆解卡：這一次請求實際要送出去的樣子。`payload` 是整個回應（`{ card, … }`）。
 *
 * 規格：下一步、建議句、總結和提醒裡，拿掉教他約的整句；優點和「適不適合約」的說明不動。
 * Game 的下次第一句與邀約方向同理。某個欄位會因此變空就保留原文；欄位數、陣列長度、型別
 * 都不變（只會是「同一個位置的字串少了幾句」）。沒有東西要改、形狀看不懂、內部出錯：回傳
 * 傳進來的同一個物件。不打回、不重寫、不會讓狀態碼改變。
 */
export function debriefForHold(payload: Json, hold: InviteHold | null): Json {
  try {
    if (hold === null || !isObject(payload.card)) return payload;
    const card = payload.card;
    const next: Json = {};
    for (const key of ["summary", "suggestedLine", "nextInviteMove"]) {
      if (key in card) next[key] = fieldForHold(card[key]);
    }
    if (Array.isArray(card.watchouts)) {
      next.watchouts = card.watchouts.map(fieldForHold);
    }
    const game = card.gameBreakdown;
    if (isObject(game)) {
      const lines: Json = {};
      for (const key of ["nextFirstLine", "inviteDirection"]) {
        if (key in game) lines[key] = fieldForHold(game[key]);
      }
      if (Object.keys(lines).some((key) => lines[key] !== game[key])) {
        next.gameBreakdown = { ...game, ...lines };
      }
    }
    const changed = Object.keys(next).some((key) =>
      key === "watchouts"
        ? (next.watchouts as unknown[]).some((line, i) =>
          line !== (card.watchouts as unknown[])[i]
        )
        : next[key] !== card[key]
    );
    return changed ? { ...payload, card: { ...card, ...next } } : payload;
  } catch {
    return payload;
  }
}
