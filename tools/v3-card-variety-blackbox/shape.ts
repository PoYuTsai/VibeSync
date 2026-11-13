// 卡片的形狀與回歸表：不呼叫模型，只讀 out/<tag>/records.json。
//   deno run --allow-read tools/v3-card-variety-blackbox/shape.ts <tag> [臂]
//
// 形狀（Bruce 2026-11-13 對齊題第 1 題：一件事盡量只回一則）：他寫的自然版 39 句全部一則、多半 13–17 字、最長 22 字；第 5 輪那次
// 付費比較的卡有八成是兩則、一半在 28 字以上、四分之三比她這一輪講的還長。每次跑完先看這幾個數字，再送給人看。
//
// 回歸表：Bruce 第 4、5 輪點名過的說法每次跑完自動數。這些詞不放進提示詞當禁用詞（點名一個、旁邊的近義詞就冒出來）；數到了
// 回頭找是提示詞哪一句造成的。

/// 字數：空白與標點不算（跟 2026-11-13 量自然版時同一個算法）。
export function charCount(text: string): number {
  return [...text.replace(/[\s，。！？、～!?,.／/]/g, "")].length;
}

/// Bruce 點名過的說法（白話規格第 2.5、2.6 節的例子）。只收夠特定、正常句子不太會剛好用到的。
export const NAMED_PHRASES: readonly string[] = [
  "欣賞",
  "收下",
  "賺到",
  "榮幸",
  "值得了",
  "認證",
  "有感",
  "顧問",
  "導遊費",
  "天生的",
  "專業的",
  "行動力",
  "很對",
  "聊得來",
  "節奏",
  "記下了",
  "收到",
];

export interface ShapeRecord {
  readonly caseId: string;
  readonly arm?: string;
  readonly repeat?: number;
  readonly cards: readonly {
    readonly slot?: number;
    readonly messages: readonly string[];
    readonly hasInventedDetail?: boolean;
  }[];
  readonly specs?: readonly {
    readonly task?: string;
    readonly direction?: string;
  }[];
}

export interface ShapeStats {
  readonly sets: number;
  readonly cards: number;
  /// 一組幾張 → 幾組。
  readonly cardsPerSet: Readonly<Record<string, number>>;
  readonly oneMessage: number;
  readonly twoMessages: number;
  readonly threeOrMore: number;
  /// 整張卡的字數（每則加起來）。
  readonly chars: {
    readonly median: number;
    readonly q1: number;
    readonly q3: number;
    readonly max: number;
  };
  /// 比 Bruce 最長的自然版（22 字）還長的卡。
  readonly longerThanNatural: number;
  /// 比她這一輪講的還長的卡（給了她這一輪字數的情境才算）；comparable 是算得出來的卡數。
  readonly longerThanHerTurn: number;
  readonly comparable: number;
  readonly withBlank: number;
  readonly invented: number;
  readonly haha: number;
  readonly withQuestion: number;
  /// 點名過的說法 → 出現在幾張卡。
  readonly phrases: Readonly<Record<string, number>>;
  /// 方向或任務 → [卡數, 只有一則的卡數]。
  readonly byKind: Readonly<Record<string, readonly [number, number]>>;
}

/// Bruce 自然版最長的一句（2026-11-13 量的）。
export const NATURAL_MAX_CHARS = 22;

function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function median(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/// herTurnChars：這個情境她最新這一輪的字數（charCount 的算法）；查不到回 null，那幾張就不算進「比她這一輪還長」。
export function shapeStats(
  records: readonly ShapeRecord[],
  herTurnChars: (caseId: string) => number | null = () => null,
): ShapeStats {
  const cardsPerSet: Record<string, number> = {};
  const phrases: Record<string, number> = Object.fromEntries(
    NAMED_PHRASES.map((p) => [p, 0]),
  );
  const byKind: Record<string, [number, number]> = {};
  const totals: number[] = [];
  let oneMessage = 0;
  let twoMessages = 0;
  let threeOrMore = 0;
  let longerThanHerTurn = 0;
  let comparable = 0;
  let withBlank = 0;
  let invented = 0;
  let haha = 0;
  let withQuestion = 0;
  for (const record of records) {
    const size = String(record.cards.length);
    cardsPerSet[size] = (cardsPerSet[size] ?? 0) + 1;
    const her = herTurnChars(record.caseId);
    for (const card of record.cards) {
      const text = card.messages.join("\n");
      const total = card.messages.reduce((sum, m) => sum + charCount(m), 0);
      totals.push(total);
      const single = card.messages.length === 1;
      if (single) oneMessage++;
      else if (card.messages.length === 2) twoMessages++;
      else threeOrMore++;
      if (her !== null) {
        comparable++;
        if (total > her) longerThanHerTurn++;
      }
      if (text.includes("＿＿")) withBlank++;
      if (card.hasInventedDetail === true) invented++;
      if (text.includes("哈哈")) haha++;
      if (/[？?]|嗎/.test(text)) withQuestion++;
      for (const phrase of NAMED_PHRASES) {
        if (text.includes(phrase)) phrases[phrase]++;
      }
      const spec = card.slot === undefined
        ? undefined
        : record.specs?.[card.slot - 1];
      const kind = spec?.direction ?? spec?.task ?? "（不明）";
      const [count, ones] = byKind[kind] ?? [0, 0];
      byKind[kind] = [count + 1, ones + (single ? 1 : 0)];
    }
  }
  const sorted = [...totals].sort((a, b) => a - b);
  return {
    sets: records.length,
    cards: totals.length,
    cardsPerSet,
    oneMessage,
    twoMessages,
    threeOrMore,
    chars: {
      median: median(sorted),
      q1: quantile(sorted, 0.25),
      q3: quantile(sorted, 0.75),
      max: sorted.at(-1) ?? 0,
    },
    longerThanNatural: totals.filter((t) => t > NATURAL_MAX_CHARS).length,
    longerThanHerTurn,
    comparable,
    withBlank,
    invented,
    haha,
    withQuestion,
    phrases,
    byKind,
  };
}

const pct = (n: number, d: number) =>
  d === 0 ? "—" : `${Math.round((n / d) * 100)}%`;

export function formatShape(stats: ShapeStats): string {
  const named = Object.entries(stats.phrases).filter(([, n]) => n > 0);
  return [
    `${stats.sets} 組、${stats.cards} 張卡；一組幾張：${
      Object.entries(stats.cardsPerSet).sort(([a], [b]) =>
        Number(a) - Number(b)
      ).map(([size, n]) => `${size} 張 ${n} 組`).join("、")
    }`,
    `只有一則 ${stats.oneMessage}（${
      pct(stats.oneMessage, stats.cards)
    }）、兩則 ${stats.twoMessages}（${
      pct(stats.twoMessages, stats.cards)
    }）、三則以上 ${stats.threeOrMore}`,
    `整張卡字數：中位 ${stats.chars.median}、四分位 ${stats.chars.q1}–${stats.chars.q3}、最長 ${stats.chars.max}；比自然版最長的 ${NATURAL_MAX_CHARS} 字還長 ${stats.longerThanNatural}（${
      pct(stats.longerThanNatural, stats.cards)
    }）`,
    `比她這一輪還長：${stats.longerThanHerTurn}/${stats.comparable}（${
      pct(stats.longerThanHerTurn, stats.comparable)
    }）`,
    `有空格 ${stats.withBlank}、標成編的 ${stats.invented}、有「哈哈」${stats.haha}（${
      pct(stats.haha, stats.cards)
    }）、有問句 ${stats.withQuestion}（${
      pct(stats.withQuestion, stats.cards)
    }）`,
    `點名過的說法：${
      named.length === 0
        ? "沒有出現"
        : named.map(([p, n]) => `「${p}」${n} 張`).join("、")
    }`,
    `各種卡只有一則的比例：${
      Object.entries(stats.byKind).map(([kind, [n, ones]]) =>
        `${kind} ${ones}/${n}`
      ).join("、")
    }`,
  ].join("\n");
}

type Msg = { readonly isFromMe: boolean; readonly content: string };

/// 她最新這一輪（最後一則他的訊息之後她傳的）加起來幾個字。
export function herLastTurnChars(messages: readonly Msg[]): number {
  let total = 0;
  for (let i = messages.length - 1; i >= 0 && !messages[i].isFromMe; i--) {
    total += charCount(messages[i].content);
  }
  return total;
}

if (import.meta.main) {
  const [tag, arm] = Deno.args;
  if (!tag) {
    console.error("usage: shape.ts <tag> [臂]");
    Deno.exit(2);
  }
  const { tagDir } = await import("./out_dir.ts");
  const { CORPUS } = await import("../analyze-v2-blackbox/corpus.ts");
  const records: (ShapeRecord & { status?: number })[] = JSON.parse(
    await Deno.readTextFile(new URL("records.json", tagDir(tag))),
  );
  const here = (name: string) => new URL(name, import.meta.url);
  const targeted = JSON.parse(await Deno.readTextFile(here("cases.json")))
    .cases as { id: string; messages: Msg[] }[];
  const acceptance = Object.values(
    JSON.parse(await Deno.readTextFile(here("acceptance.json"))).sets as Record<
      string,
      { id: string; messages: Msg[] }[]
    >,
  ).flat();
  const messagesOf = (id: string): readonly Msg[] | undefined =>
    targeted.find((c) => c.id === id)?.messages ??
      acceptance.find((c) => c.id === id)?.messages ??
      CORPUS.find((c) => c.id === id)?.messages;
  const arms = arm
    ? [arm]
    : [...new Set(records.map((r) => r.arm ?? "（單臂）"))];
  for (const name of arms) {
    const mine = records.filter((r) => (r.arm ?? "（單臂）") === name);
    console.log(`\n== ${tag}／${name}`);
    console.log(
      formatShape(shapeStats(mine, (id) => {
        const messages = messagesOf(id);
        return messages ? herLastTurnChars(messages) : null;
      })),
    );
  }
}
