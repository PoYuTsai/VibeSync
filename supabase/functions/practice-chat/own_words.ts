// PRACTICE_SELF_CONSISTENCY（規格〈她要認得自己說過的話〉第 2、3 項）：兩個純函式。
//
//   userQuotesHerOwnWords   他這一則是不是在引用她真的講過的話
//   partnerDisownedOwnWords 她這一則是不是把自己講過的詞說成他講的，或否認自己講過
//
// 2026-12-30 Nora 真機：她自己說「我們公司」，下一句「我們公司？我有說過我在公司上班嗎」，
// 再下一句「你怎麼會說「我們公司」？」。兩個函式都要「對到她的原字」才算——不靠詞表猜
// 意思（踩坑「用詞表猜意思，越補越多還誤判」）。
//
// 只看這次請求帶來的逐字稿，不讀存檔、不讀別的角色的資料。
//
// ── 運算量上界 ────────────────────────────────────────────────────────────
// 輸入上限來自 validate.ts：`MAX_TURNS` 130 則 × `MAX_TEXT_LEN` 500 字，逐字稿最多
// N = 65,000 個 UTF-16 code unit（加 130 個換行）。她這一則（模型輸出）另外截到
// `REPLY_SCAN_LIMIT` 2,000。
//
// 這個檔沒有任何正則；拿詞去對逐字稿也不用 `String.prototype.includes`（最壞 O(N·m)），
// `includes` 只用在單一個字查固定小表、和她這一則（已截到 2,000 字）查幾個固定短語：
//   - 找「你／妳…說」：每個「你／妳」往後最多看 `MARKER_GAP`+1 個字，O(7·n)。
//   - 「連續 4 個字一字不差」：他那一側最多 `MAX_GRAMS` 個 4 字組，先放進雜湊表，再把她
//     說過的話從頭到尾掃一次，每個位置兩次雜湊查詢，O(N)。
//   - 引號裡的詞（最多 `MAX_QUOTES` 個、每個最長 `MAX_QUOTE_LEN`）用 KMP 比對，每個詞
//     O(N + m)，不回溯。
// 一次呼叫最壞約 (1 + 2·MAX_QUOTES)·N ≈ 60 萬步；`own_words_test.ts` 有最壞輸入的
// 實測（個位數毫秒內）。
import type { PracticeTurn } from "./validate.ts";

/** 「你／妳」到「說／講／問／提」中間最多隔幾個字（「妳剛剛不是自己說」＝6）。 */
const MARKER_GAP = 6;
/** 連續幾個字一字不差才算引用。 */
const GRAM = 4;
/** 4 個字裡至少要有幾個不同的字（「哈哈哈哈」「好啦好啦」不算引用）。 */
const GRAM_MIN_DISTINCT = 3;
/** 他那一側最多拿幾個 4 字組去比（每個「你…說」後面那一段最長 `RUN_LIMIT` 字）。 */
const MAX_GRAMS = 512;
/** 「你…說」後面那一段最多看幾個字。 */
const RUN_LIMIT = 40;
/** 一則訊息最多看幾個引號。 */
const MAX_QUOTES = 4;
/** 引號裡的詞最短、最長幾個字。 */
const MIN_QUOTE_LEN = 2;
const MAX_QUOTE_LEN = 40;
/** 她開頭那個「X？」的 X 最短、最長幾個字。 */
const MIN_ECHO_LEN = 2;
const MAX_ECHO_LEN = 12;
/** 「你…說」到引號中間最多隔幾個字（「你怎麼會說過的「X」」這類）。 */
const QUOTE_LEAD_GAP = 4;
/** 她這一則（模型輸出）最多掃幾個字。 */
const REPLY_SCAN_LIMIT = 2000;

const SPEECH_VERBS = "說講問提";
/** 「你」前面是這些字＝「你」是受詞（我跟你說、我有問你），不是他在說話。 */
const OBJECT_PREPOSITIONS = "跟和對向給同與";
const OPEN_QUOTES = '「『“"';
const CLOSE_QUOTES = '」』”"';
/**
 * 她否認自己講過的說法（只在「開頭是她上一則的原字、他沒說過」成立之後才看）。
 * 刻意只放規格點名的那幾種，不往外擴。
 */
const DENIAL_PHRASES: readonly string[] = [
  "我有說",
  "我有講",
  "我沒說",
  "我沒講",
  "我哪有說",
  "我哪有講",
  "我什麼時候說",
  "我什麼時候講",
  "記錯人",
  "你怎麼知道",
  "妳怎麼知道",
];

/** 中日韓表意字、注音、英數：算「字」。標點、空白、emoji 都不算，會把一段話切開。 */
function isWordCode(code: number): boolean {
  return (code >= 0x4E00 && code <= 0x9FFF) ||
    (code >= 0x3400 && code <= 0x4DBF) ||
    (code >= 0x3105 && code <= 0x312F) ||
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5A) ||
    (code >= 0x61 && code <= 0x7A);
}

function isSpaceCode(code: number): boolean {
  return code === 0x20 || code === 0x0A || code === 0x0D || code === 0x09 ||
    code === 0x3000;
}

/** 這段對話裡兩邊各自說過的話；一次請求只組一次，兩個函式共用。 */
export interface OwnWordsHistory {
  /** 她說過的每一則，換行接起來。 */
  readonly her: string;
  /** 他說過的每一則，換行接起來（含最新那一則）。 */
  readonly his: string;
  /** 她的上一則：他最新那一則之前，她連續說的那幾則。 */
  readonly herPrevious: string;
  /** 他最新那一則（結尾連續的幾則接起來）。 */
  readonly hisLatest: string;
}

/** O(逐字稿總長)。 */
export function ownWordsHistory(
  turns: readonly PracticeTurn[],
): OwnWordsHistory {
  const her: string[] = [];
  const his: string[] = [];
  for (const turn of turns) {
    (turn.role === "ai" ? her : his).push(turn.text);
  }
  let end = turns.length;
  while (end > 0 && turns[end - 1].role === "user") end--;
  const hisLatest = turns.slice(end).map((t) => t.text).join("\n");
  let start = end;
  while (start > 0 && turns[start - 1].role === "ai") start--;
  const herPrevious = turns.slice(start, end).map((t) => t.text).join("\n");
  return {
    her: her.join("\n"),
    his: his.join("\n"),
    herPrevious,
    hisLatest,
  };
}

/**
 * 「你／妳…說／講／問／提」每一處動詞後面那個位置。中間只能是字（不跨標點、空白），
 * 最多隔 `MARKER_GAP` 個；「跟你說」「對妳講」這種「你」是受詞的不算。O(7·n)。
 */
function speechMarkerEnds(text: string): number[] {
  const ends: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "你" && ch !== "妳") continue;
    if (i > 0 && OBJECT_PREPOSITIONS.includes(text[i - 1])) continue;
    const limit = Math.min(text.length, i + 2 + MARKER_GAP);
    for (let j = i + 1; j < limit; j++) {
      if (SPEECH_VERBS.includes(text[j])) {
        ends.push(j + 1);
        break;
      }
      if (!isWordCode(text.charCodeAt(j))) break;
    }
  }
  return ends;
}

/** KMP：`needle` 有沒有出現在 `haystack`。O(n + m)，不回溯。 */
export function containsExact(haystack: string, needle: string): boolean {
  const m = needle.length;
  if (m === 0) return true;
  if (m > haystack.length) return false;
  const fail = new Int32Array(m);
  for (let i = 1, k = 0; i < m; i++) {
    while (k > 0 && needle.charCodeAt(i) !== needle.charCodeAt(k)) {
      k = fail[k - 1];
    }
    if (needle.charCodeAt(i) === needle.charCodeAt(k)) k++;
    fail[i] = k;
  }
  for (let i = 0, k = 0; i < haystack.length; i++) {
    const code = haystack.charCodeAt(i);
    while (k > 0 && code !== needle.charCodeAt(k)) k = fail[k - 1];
    if (code === needle.charCodeAt(k)) k++;
    if (k === m) return true;
  }
  return false;
}

/** 這一則裡引號包住的詞（最多 `MAX_QUOTES` 個；`start` 是開引號的位置）。O(n)。 */
function quotedSpans(text: string): { start: number; value: string }[] {
  const spans: { start: number; value: string }[] = [];
  for (let i = 0; i < text.length && spans.length < MAX_QUOTES; i++) {
    const kind = OPEN_QUOTES.indexOf(text[i]);
    if (kind < 0) continue;
    const close = CLOSE_QUOTES[kind];
    const limit = Math.min(text.length, i + 2 + MAX_QUOTE_LEN);
    let end = -1;
    for (let j = i + 1; j < limit; j++) {
      if (text[j] === "\n") break;
      if (text[j] === close) {
        end = j;
        break;
      }
    }
    if (end < 0) continue;
    const value = text.slice(i + 1, end);
    if (quoteIsUsable(value)) spans.push({ start: i, value });
    i = end;
  }
  return spans;
}

/** 至少兩個字、而且不是同一個字連打（「哈哈」）。 */
function quoteIsUsable(value: string): boolean {
  if (value.length < MIN_QUOTE_LEN || value.length > MAX_QUOTE_LEN) {
    return false;
  }
  let words = 0;
  let first = -1;
  let varied = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (!isWordCode(code)) continue;
    words++;
    if (first < 0) first = code;
    else if (code !== first) varied = true;
  }
  return words >= MIN_QUOTE_LEN && varied;
}

/** 4 個字裡不同的字夠不夠多。 */
function gramIsDistinct(text: string, at: number): boolean {
  let distinct = 1;
  for (let i = 1; i < GRAM; i++) {
    let seen = false;
    for (let j = 0; j < i; j++) {
      if (text.charCodeAt(at + i) === text.charCodeAt(at + j)) {
        seen = true;
        break;
      }
    }
    if (!seen) distinct++;
  }
  return distinct >= GRAM_MIN_DISTINCT;
}

/** 兩個 code unit 併成一個整數（< 2^32），當雜湊表的鍵。 */
function pairKey(text: string, at: number): number {
  return text.charCodeAt(at) * 65536 + text.charCodeAt(at + 1);
}

/**
 * `runs` 是 `text` 裡的幾段（[起, 迄)，每段都是連續的字）。回傳這些段落裡，有沒有任何
 * 連續 4 個字也出現在 `haystack`。O(段落總長 + haystack 長)。
 */
function anyGramIn(
  text: string,
  runs: readonly (readonly [number, number])[],
  haystack: string,
): boolean {
  // 前兩個字 → 後兩個字的集合。
  const grams = new Map<number, Set<number>>();
  let count = 0;
  for (const [from, to] of runs) {
    for (let at = from; at + GRAM <= to && count < MAX_GRAMS; at++) {
      if (!gramIsDistinct(text, at)) continue;
      const head = pairKey(text, at);
      let tails = grams.get(head);
      if (!tails) grams.set(head, tails = new Set());
      tails.add(pairKey(text, at + 2));
      count++;
    }
  }
  if (count === 0) return false;
  for (let at = 0; at + GRAM <= haystack.length; at++) {
    const tails = grams.get(pairKey(haystack, at));
    if (tails && tails.has(pairKey(haystack, at + 2))) return true;
  }
  return false;
}

/** 從 `at` 開始連續的字到哪裡為止（最多 `limit` 個）。 */
function wordRunEnd(text: string, at: number, limit: number): number {
  const stop = Math.min(text.length, at + limit);
  let end = at;
  while (end < stop && isWordCode(text.charCodeAt(end))) end++;
  return end;
}

/**
 * 他這一則是不是在引用她真的講過的話（規格第 2 項「有證據才加的那一行」）。
 *
 * 他最新這一則要有「你／妳…說、講、問、提」，而且符合其中一項：
 *   (a) 那個動詞後面同一段裡（中間不隔標點、空白；緊接的一個引號或冒號可以跳過），
 *       有連續 4 個字以上跟她說過的話一字不差；
 *   (b) 這一則有引號，引號裡的詞（2 個字以上）整個是她說過的，或裡面有連續 4 個字
 *       是她說過的。
 *
 * 抓不到的：他沒引原話、只說「妳不是接案的嗎」（規格「還沒確認的」已列）。
 */
export function userQuotesHerOwnWords(
  history: OwnWordsHistory,
): boolean {
  const { hisLatest: text, her } = history;
  if (her.length === 0 || text.length === 0) return false;
  const markers = speechMarkerEnds(text);
  if (markers.length === 0) return false;
  const runs: [number, number][] = [];
  for (const end of markers) {
    let from = end;
    if (
      from < text.length && !isWordCode(text.charCodeAt(from)) &&
      (OPEN_QUOTES.includes(text[from]) || text[from] === "：" ||
        text[from] === ":")
    ) {
      from++;
    }
    const to = wordRunEnd(text, from, RUN_LIMIT);
    if (to - from >= GRAM) runs.push([from, to]);
  }
  const quotes = quotedSpans(text);
  for (const quote of quotes) {
    const from = quote.start + 1;
    // 引號裡每一段連續的字都拿去比 4 字組。
    let at = from;
    const stop = from + quote.value.length;
    while (at < stop) {
      if (!isWordCode(text.charCodeAt(at))) {
        at++;
        continue;
      }
      const to = Math.min(stop, wordRunEnd(text, at, MAX_QUOTE_LEN));
      if (to - at >= GRAM) runs.push([at, to]);
      at = to;
    }
  }
  if (anyGramIn(text, runs, her)) return true;
  return quotes.some((quote) => containsExact(her, quote.value));
}

/**
 * 她這一則是不是把自己講過的詞說成他講的，或否認自己講過（規格第 3 項送出前檢查）。
 * `history` 是這一則**之前**的逐字稿。兩種情況算中：
 *
 *   1. 她說「你說／你問…「X」」（「你」到動詞中間最多 6 個字，動詞到引號最多 4 個字），
 *      X 在她自己說過的話裡，不在他說過的話裡。
 *   2. 她開頭「X？」的 X（2～12 個字）是她上一則的原字、他沒說過，後面接「我有說過、
 *      我沒說、你記錯人、你怎麼知道」這類話。
 *
 * 他先說過那個詞就不算（她在回他）；「你記錯人了吧」單獨出現也不算（他亂編時她本來
 * 就該否認）。
 */
export function partnerDisownedOwnWords(
  reply: string,
  history: OwnWordsHistory,
): boolean {
  return partnerDisownedTerm(reply, history) !== null;
}

/**
 * 同一個判斷，回傳命中的那個詞（她自己先說過、這一則卻當成他講的或否認講過的 X）；沒命中
 * 是 null。規格第 5 項（分數、拆解卡、提示）要知道是哪個詞。回傳的詞一定是 `history.her`
 * 裡逐字出現的一段（情況 1 最長 `MAX_QUOTE_LEN`、情況 2 最長 `MAX_ECHO_LEN`）。
 */
export function partnerDisownedTerm(
  reply: string,
  history: OwnWordsHistory,
): string | null {
  if (history.her.length === 0) return null;
  const text = reply.length > REPLY_SCAN_LIMIT
    ? reply.slice(0, REPLY_SCAN_LIMIT)
    : reply;
  // 1. 把自己的詞說成他講的。
  const markers = speechMarkerEnds(text);
  if (markers.length > 0) {
    const quotes = quotedSpans(text);
    for (const quote of quotes) {
      const attributed = markers.some((end) =>
        quote.start >= end && quote.start - end <= QUOTE_LEAD_GAP &&
        wordRunEnd(text, end, QUOTE_LEAD_GAP) >= quote.start
      );
      if (
        attributed && containsExact(history.her, quote.value) &&
        !containsExact(history.his, quote.value)
      ) {
        return quote.value;
      }
    }
  }
  // 2. 開頭重複自己上一則的詞，接著否認。
  let from = 0;
  while (from < text.length && isSpaceCode(text.charCodeAt(from))) from++;
  if (from < text.length && OPEN_QUOTES.includes(text[from])) from++;
  const to = wordRunEnd(text, from, MAX_ECHO_LEN + 1);
  const length = to - from;
  if (length < MIN_ECHO_LEN || length > MAX_ECHO_LEN) return null;
  let mark = to;
  if (mark < text.length && CLOSE_QUOTES.includes(text[mark])) mark++;
  if (text[mark] !== "？" && text[mark] !== "?") return null;
  const rest = text.slice(mark + 1);
  if (!DENIAL_PHRASES.some((phrase) => rest.includes(phrase))) return null;
  const echoed = text.slice(from, to);
  return containsExact(history.herPrevious, echoed) &&
      !containsExact(history.his, echoed)
    ? echoed
    : null;
}

/**
 * 她的上一則是不是賴掉了自己的話（規格第 3 項「下一輪提醒她是自己搞混了」）。把逐字稿
 * 切成「她上一則」和「那之前」，再用同一個判斷看一次。沒有她的上一則就是 false。
 */
export function partnerDisownedInPreviousReply(
  turns: readonly PracticeTurn[],
): boolean {
  return partnerDisownedTermInPreviousReply(turns) !== null;
}

/** 同一個判斷，回傳她上一則賴掉的那個詞；沒命中、沒有她的上一則都是 null。 */
export function partnerDisownedTermInPreviousReply(
  turns: readonly PracticeTurn[],
): string | null {
  let end = turns.length;
  while (end > 0 && turns[end - 1].role === "user") end--;
  let start = end;
  while (start > 0 && turns[start - 1].role === "ai") start--;
  if (start === end) return null;
  return partnerDisownedTerm(
    turns.slice(start, end).map((t) => t.text).join("\n"),
    ownWordsHistory(turns.slice(0, start)),
  );
}

/**
 * 便宜的前篩：這一則有沒有可能命中 `partnerDisownedTerm`。false 一定不會命中（情況 1
 * 要有「你／妳」和開引號，情況 2 要有問號和否認的說法）；true 才值得拿逐字稿去比。
 * 只查她這一則（已截到 `REPLY_SCAN_LIMIT`）與固定小表，O(這一則的長度)。
 */
export function mayDisownOwnWords(reply: string): boolean {
  const text = reply.length > REPLY_SCAN_LIMIT
    ? reply.slice(0, REPLY_SCAN_LIMIT)
    : reply;
  let you = false;
  let quote = false;
  let question = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "你" || ch === "妳") you = true;
    else if (ch === "？" || ch === "?") question = true;
    else if (OPEN_QUOTES.includes(ch)) quote = true;
  }
  if (you && quote) return true;
  return question && DENIAL_PHRASES.some((phrase) => text.includes(phrase));
}
