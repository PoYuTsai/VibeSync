// heat-response-v1（PRACTICE_HEAT_RESPONSE）PR 8 重做：她不談邀約時，送了
// `acceptsGuidanceOnlyHint: true` 的提示請求在「組回應」那一刻濾掉在約、把她的「不」說成心動的
// 卡與句子。
//
// 先前那一版五輪主審被擋四輪，這一版又被擋三輪，都是同一類：對現有 App 會收到的內容動手，
// 在極端情況（列不完的不可見字元）讓原本好好的回應變壞。所以這裡的純函式只對送了新欄位的
// 請求有作用：提示看 `acceptsGuidanceOnlyHint: true`，拆解卡看 `acceptsHeldDebrief: true`
// （`debriefForHold`）。沒送的請求每一支都在第一行回傳原稿同一個物件。守四件事：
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

/** 講評：拿掉那幾句；剩下的沒有內容（白名單，見 `hasContent`）就保留原講評。 */
function coachingForHold(coaching: string): string {
  const rest = withoutHeldAdvice(coaching, carriesMarker);
  return hasContent(rest) ? rest : coaching;
}

/**
 * 「還算有內容」的白名單：至少有一個字母或數字類的字元（`\p{L}`、`\p{N}`：中日韓文字、注音、
 * 英數都算）。
 *
 * 先前用的是黑名單（把看不見的字去掉以後還有沒有字），那份名單列不完（主審三輪各找到一批：
 * 零寬字元、韓文填充字元、盲文空白、U+0085——最後一個 JavaScript 的 `trim()` 不清、Dart 的
 * `trim()` 會清，App 因此把整張拆解卡判成格式錯誤）。白名單不用列：不可見字元、空白、標點、
 * 表情符號都不是字母或數字，只剩這些的一律當作沒有內容。Dart 的 `trim()` 只清空白類字元
 * （都不是字母或數字），所以有一個字母或數字的字串在 App 那邊一定不是空的。
 *
 * 唯一的但書：Unicode 把四個韓文填充字元（U+115F、U+1160、U+3164、U+FFA0）歸在字母
 * （`\p{Lo}`），畫面上卻是空白。它們都帶 `Default_Ignorable_Code_Point` 這個屬性（「預設不
 * 顯示」），所以這裡要求的是「字母或數字，而且不是預設不顯示的字元」——用的是 Unicode 自己
 * 的屬性，不是自己列的名單；條件只會比「至少一個字母或數字」更嚴。
 */
const HAS_CONTENT_RE = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u;
export const hasContent = (text: string): boolean => HAS_CONTENT_RE.test(text);
/** 這張卡有沒有內容（白名單，見上）。 */
const hasVisibleText = (reply: Json): boolean =>
  hasContent(reply.text as string);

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
 * 送了的請求：「剩下的卡」只算有內容的卡（至少一個字母或數字，見 `hasContent`）；夾在有內容
 * 的卡之間、本身沒有內容的卡照留。只有表情符號或標點的卡不算有內容。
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
    // 原稿本身就沒有任何一張有內容：完全照基準（跟原稿沒有可貼句同一類）。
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

/**
 * 預取提示結算以後才發現「送出去的」跟「扣點」對不上時用（見 handler 的 `settledHintServed`）：
 * 這一份沒有扣聊天額度，所以只送一句方向——卡全部不送，不管它們本身有沒有在約。
 * 形狀看不懂、內部出錯回傳 null（呼叫端照原本的樣子送）。
 */
export function guidanceOnlyForHold(
  original: Json,
  hold: InviteHold,
): Json | null {
  try {
    const { replies, coaching } = original;
    if (typeof coaching !== "string" || !Array.isArray(replies)) return null;
    const reason = HOLD_GUIDANCE[hold];
    if (typeof reason !== "string") return null;
    return {
      ...original,
      replies: [],
      coaching: coachingForHold(coaching),
      noPasteableReason: reason,
      noPasteableKind: "guidance",
    };
  } catch {
    return null;
  }
}

/**
 * 一個文字欄位：拿掉那幾句。不是字串、沒有東西要拿掉、或剩下的沒有內容（白名單：連一個字母
 * 或數字都沒有，見 `hasContent`），就是原本的值。
 */
function fieldForHold(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const rest = withoutHeldAdvice(value);
  return rest !== value && hasContent(rest) ? rest : value;
}

/**
 * 拆解卡：這一次請求實際要送出去的樣子。`payload` 是整個回應（`{ card, … }`）。
 *
 * 沒送 `acceptsHeldDebrief: true` 的請求（＝所有現有 App）完全不過濾：第一行就回傳傳進來的
 * 同一個物件，所以對現有 App，拆解卡的回應跟基準逐位元組相同——靠這一行成立，不靠任何
 * 「看不看得見」的判斷（上一版主審 P1：欄位只剩 U+0085，現有 App 拒收整張卡）。
 *
 * 送了的請求（新版 App 表示能處理）：總結、建議句、下一步、每一則提醒，以及 Game 的下次
 * 第一句與邀約方向裡，教他約、把她的「不」說成心動的句子整句拿掉；優點、「適不適合約」的
 * 說明與其他欄位不動。某個欄位拿掉以後連一個字母或數字都不剩就保留原文，所以：
 * - 鍵集合、型別、陣列長度都跟原卡相同（只會是「同一個位置的字串少了幾句」）；
 * - 每個被改的欄位都還有至少一個字母或數字——App 用 Dart 的 `trim()` 判斷 Game 拆盤五欄
 *   是不是空的（空的就拒收整張卡），有字母或數字的字串不會被它清空。
 * 沒有東西要改、形狀看不懂、內部出錯：回傳傳進來的同一個物件。不寫回存檔、不打回、不重寫、
 * 不多叫模型、不會讓狀態碼改變。
 */
export function debriefForHold(
  payload: Json,
  hold: InviteHold | null,
  acceptsHeldDebrief: boolean,
): Json {
  if (acceptsHeldDebrief !== true) return payload;
  try {
    if (hold === null || !isObject(payload.card)) return payload;
    const card = payload.card;
    const next: Json = {};
    for (const key of ["summary", "suggestedLine", "nextInviteMove"]) {
      if (Object.hasOwn(card, key)) {
        const value = fieldForHold(card[key]);
        if (value !== card[key]) next[key] = value;
      }
    }
    const watchouts: unknown = card.watchouts;
    if (Array.isArray(watchouts)) {
      const lines = watchouts.map(fieldForHold);
      if (lines.some((line, i) => line !== watchouts[i])) {
        next.watchouts = lines;
      }
    }
    const game = card.gameBreakdown;
    if (isObject(game)) {
      const lines: Json = {};
      for (const key of ["nextFirstLine", "inviteDirection"]) {
        if (Object.hasOwn(game, key)) {
          const value = fieldForHold(game[key]);
          if (value !== game[key]) lines[key] = value;
        }
      }
      if (Object.keys(lines).length > 0) {
        next.gameBreakdown = { ...game, ...lines };
      }
    }
    return Object.keys(next).length > 0
      ? { ...payload, card: { ...card, ...next } }
      : payload;
  } catch {
    return payload;
  }
}
