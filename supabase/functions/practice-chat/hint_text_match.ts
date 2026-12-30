// 即時計分的「原封照貼／小改」判定（Hint 品質規格 S0-3，2026-12-16）。
//
// 從 handler.ts 原樣搬出來，判法不變：照貼保護忽略空白、標點、符號、表情、
// 全半形和大小寫；小改看最長共同子序列比例。拆解卡（validate.ts 的
// appliedHintTurns）刻意不用這一份，維持去頭尾空白後完全相同——只差符號也可能
// 改到意思（>／<、1.5／15、☕／🧋），要不要對齊等 D9 另開 PR（主審第 1 輪 P2）。

/**
 * - `exact`：去頭尾空白、NFC 後完全相同。
 * - `symbol_only`：只差空白、標點、符號、表情、全半形或大小寫。
 * - `small_edit`：小改，最長共同子序列比例達門檻。
 * - `edited`：其他。
 */
export type HintTextMatch = "exact" | "symbol_only" | "small_edit" | "edited";

/** 即時計分既有的小改門檻（PR #88 起沿用）。 */
export const HINT_SMALL_EDIT_MIN_RATIO = 0.58;

/** NFKC、轉小寫，去掉所有空白、標點和符號（表情屬於符號）。 */
export function normalizedHintText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * 照貼保護用的「原封」：`exact` 或 `symbol_only`。只做相等比對、不算相似度，
 * 成本跟搬出來之前一樣。兩邊都只剩空字串（例如只有表情）也算相同。
 */
export function isUnchangedHintText(original: string, sent: string): boolean {
  return normalizedHintText(original) === normalizedHintText(sent);
}

function commonSubsequenceRatio(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const maxLength = Math.max(a.length, b.length);
  if (maxLength === 0) return 0;
  let previous = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const current = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      current[j] = a[i - 1] === b[j - 1]
        ? previous[j - 1] + 1
        : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[b.length] / maxLength;
}

/**
 * 完整分類。相似度只在不相等時才算，呼叫端只需要「是不是原封」時請用
 * isUnchangedHintText。
 */
export function hintTextMatch(original: string, sent: string): HintTextMatch {
  if (original.trim().normalize("NFC") === sent.trim().normalize("NFC")) {
    return "exact";
  }
  const normalizedOriginal = normalizedHintText(original);
  const normalizedSent = normalizedHintText(sent);
  if (normalizedOriginal === normalizedSent) return "symbol_only";
  if (!normalizedOriginal || !normalizedSent) return "edited";
  return commonSubsequenceRatio(normalizedOriginal, normalizedSent) >=
      HINT_SMALL_EDIT_MIN_RATIO
    ? "small_edit"
    : "edited";
}

/**
 * 換掉也不改意思的字：你妳、語氣字。「不、別、再、先、也、要」會改意思，不在裡面。
 * 單一個字元集合，沒有重複或巢狀，掃一遍就完。
 */
const TONE_CHARS_RE = /[你妳您啦喔哦啊呀欸耶嘛呢吧囉那就了]/gu;

/**
 * heat-response-v1（PR 9）：去掉標點、你妳和語氣字以後一樣，才算「說的就是提示那一句」。
 * 只拿來決定判斷器的說明要不要放三級冒犯那一段；分數保護仍看上面兩支，不看這一支。
 * 兩邊去掉以後都不剩字（例如「啦」對「喔」）不算一樣。
 */
export function saysTheSameAsHint(original: string, sent: string): boolean {
  if (isUnchangedHintText(original, sent)) return true;
  const bare = (text: string) =>
    normalizedHintText(text).replace(TONE_CHARS_RE, "");
  const bareOriginal = bare(original);
  return bareOriginal !== "" && bareOriginal === bare(sent);
}
