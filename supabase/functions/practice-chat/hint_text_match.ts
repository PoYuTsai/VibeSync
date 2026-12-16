// 「原封照貼」判定（Hint 品質規格 S0-3，2026-12-16）。
//
// 即時計分（handler.ts 的照貼保護）和拆解卡（validate.ts 的 appliedHintTurns）
// 原本各寫一套：即時計分忽略空白、標點、符號、表情、全半形和大小寫，拆解卡只
// 去頭尾空白。同一句刪了一個句號，聊天當照貼保護、拆解卡卻說是玩家自己改的。
// 兩邊改用這一份，之後要變嚴或變寬（D9）也只改這裡。

/**
 * - `exact`：去頭尾空白、NFC 後完全相同。
 * - `symbol_only`：只差空白、標點、符號、表情、全半形或大小寫。
 * - `small_edit`：小改，最長共同子序列比例達門檻（沿用即時計分既有條件）。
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

export function hintTextMatch(original: string, sent: string): HintTextMatch {
  if (original.trim().normalize("NFC") === sent.trim().normalize("NFC")) {
    return "exact";
  }
  const normalizedOriginal = normalizedHintText(original);
  const normalizedSent = normalizedHintText(sent);
  // 兩邊都只剩空字串（例如只有表情）也算相同，跟即時計分原本的判法一致。
  if (normalizedOriginal === normalizedSent) return "symbol_only";
  if (!normalizedOriginal || !normalizedSent) return "edited";
  return commonSubsequenceRatio(normalizedOriginal, normalizedSent) >=
      HINT_SMALL_EDIT_MIN_RATIO
    ? "small_edit"
    : "edited";
}

/** 照貼保護和拆解卡歸因都認的「原封」：完全相同，或只差符號。 */
export function isUnchangedHintPaste(match: HintTextMatch): boolean {
  return match === "exact" || match === "symbol_only";
}
