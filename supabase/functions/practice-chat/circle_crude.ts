// 生活圈判「他寫的字」的詞表比對（規格 7.4 決策閘的粗俗詞與欲望詞、10.4 足跡的越界重判）。
//
// 送出時（circle_reply.ts 的 `circleReplyPlan`、`hasDesireTerm`）與挑足跡時（circle_footprint_memory.ts）
// 都用這裡，而且傳的都是他送出的原文（DB 的 `body` 就是送出時的 `request.text`），同一段字兩邊
// 判出來一定一樣（#184 主審第 1 輪 P2）。獨立成一檔，是因為足跡那支不能 import circle_reply.ts：
// circle_reply.ts 經 prompt.ts 會繞回足跡，形成循環。

import {
  containsCrudeInsultInNormalized,
  normalizedOffenseText,
} from "../_shared/crude_offense.ts";

/**
 * 比對詞表用的字：照 `_shared/crude_offense.ts` 正規化一次（NFKC、小寫、去空白），**之後**再拿掉
 * 格式字元與控制字元（`\p{Cf}`、`\p{Cc}`：零寬字元拆開的「約\u200b炮」「婊\u200b子」也算）。順序
 * 不能反過來：先拿掉再 NFKC，被拿掉的字後面的組合符號會黏到前一個字母上（「FUCK YOU\u200b\u0301」
 * 變成「…yoú」），跟 #184 主審第 1 輪 P1 同一類。
 */
export function circleOffenseText(text: string): string {
  return normalizedOffenseText(text).replace(/[\p{Cf}\p{Cc}]/gu, "");
}

/**
 * 他寫的字算不算粗俗詞（決策閘的 `crude`：直接不回，回應者是她時另記 boundary；足跡重判越界）。
 * 欲望詞（打炮、約炮、做愛…）先抽掉再判，跟私訊的冒犯階梯一樣（`containsCrudeInsult`）；沒有欲望詞
 * 時，就是在 `circleOffenseText` 這份字上直接比對粗俗詞表。
 */
export function circleCrudeInsult(text: string): boolean {
  return containsCrudeInsultInNormalized(circleOffenseText(text));
}
