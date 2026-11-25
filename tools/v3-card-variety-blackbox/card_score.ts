// 算逐張標的盲選表（規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 2 節量 1、量 2、量 4）。不呼叫模型。
//   deno run --allow-read tools/v3-card-variety-blackbox/card_score.ts --tag=<表的 tag> 1=<第 1 份的回覆檔> 2=<第 2 份的回覆檔> …
// 回覆檔是 Bruce 回的那一則原文；只認「打勾 … 尷尬 …」兩串編號。混入的舊卡不算進任何一版，另外算同一張卡兩次標得一樣的比例。
import { tagDir } from "./out_dir.ts";
import type { Label, SheetKeyRow } from "./card_sheet.ts";

export interface Reply {
  readonly ticked: readonly number[];
  readonly awkward: readonly number[];
}

const PART = /第\s*(\d+)\s*份/g;

/// 「第1份 打勾 1 2 尷尬 4（說法比較女性化） 6」：括號裡的說明不算，沒有就寫「無」。有反引號只看反引號裡那一組；引用的那幾行（> 開頭，
/// 多半是我們自己的例子）不看。看不懂就丟錯，不猜。
export function parseReply(text: string): Reply & { part: number | null } {
  const own = text.split("\n").filter((l) => !l.trimStart().startsWith(">"))
    .join("\n");
  const spans = [...own.matchAll(/`([^`]*打勾[^`]*尷尬[^`]*)`/g)]
    .map((m) => m[1]);
  const sources = spans.length > 0 ? spans : [own];
  if (sources.length > 1) {
    throw new Error("回覆裡有兩組打勾、尷尬，分不出是哪一組");
  }
  const clean = sources[0].replace(/（[^（）]*）|\([^()]*\)/g, " ");
  const pairs = [...clean.matchAll(/打勾([^尷]*)尷尬([^\n]*)/g)];
  if (pairs.length !== 1) {
    throw new Error("回覆裡要剛好有一組「打勾 … 尷尬 …」");
  }
  const numbers = (s: string): number[] => {
    const body = s.trim();
    if (body === "無") return [];
    if (!/^\d+(?:[\s、，,]+\d+)*$/.test(body)) {
      throw new Error(`看不懂的編號：${body || "（空的）"}`);
    }
    return body.split(/[\s、，,]+/).map(Number);
  };
  const parts = new Set([...own.matchAll(PART)].map((m) => Number(m[1])));
  if (parts.size > 1) throw new Error("回覆裡寫了不只一個第幾份");
  return {
    ticked: numbers(pairs[0][1]),
    awkward: numbers(pairs[0][2]),
    part: [...parts][0] ?? null,
  };
}

/// 哪一份的回覆對哪一張表一律明寫（指令上的 1=檔、2=檔）；回覆裡自己有寫第幾份的要對得上。
export function repliesByPart(
  entries: readonly (readonly [
    string,
    Reply & { readonly part: number | null },
  ])[],
): Map<number, Reply> {
  const out = new Map<number, Reply>();
  for (const [name, reply] of entries) {
    const part = Number(name);
    if (!(Number.isInteger(part) && part >= 1)) {
      throw new Error(`第幾份要是正整數，收到 ${name || "空的"}`);
    }
    if (out.has(part)) throw new Error(`第 ${part} 份給了兩次`);
    if (reply.part !== null && reply.part !== part) {
      throw new Error(
        `指令說是第 ${part} 份，回覆裡寫的是第 ${reply.part} 份`,
      );
    }
    out.set(part, reply);
  }
  return out;
}

interface ArmScore {
  cards: number;
  ticked: number;
  awkward: number;
  plain: number;
  /// 幾組（一題一次一版是一組）、過關幾組：至少 2 張打勾、沒有尷尬。只當參考。
  groups: number;
  passed: number;
}

export interface Score {
  readonly arms: Readonly<Record<string, ArmScore>>;
  /// 新版尷尬率減舊版（百分點）；負的是變好。
  readonly awkwardDiffPp: number;
  readonly verdict: string;
  /// 「版｜走向或任務」的張數、打勾、尷尬。
  readonly byKind: Readonly<
    Record<string, { cards: number; ticked: number; awkward: number }>
  >;
  /// 同一張舊卡兩次標得一樣的比例（量 4）。
  readonly repeatability: {
    readonly total: number;
    readonly same: number;
    readonly rows: readonly {
      readonly sheet: string;
      readonly n: number;
      readonly before: Label;
      readonly now: Label;
    }[];
  };
}

/// 規格第 2 節「怎麼判」：低 12 個百分點以上明顯變好、高 6 以上變差、中間分不出來。離門檻 2 個百分點以內另外註明。
export function verdict(diffPp: number): string {
  const word = diffPp <= -12 ? "明顯變好" : diffPp >= 6 ? "變差" : "分不出來";
  const near = Math.min(Math.abs(diffPp + 12), Math.abs(diffPp - 6)) < 2;
  return near ? `${word}（剛好在門檻附近，不要硬判）` : word;
}

export function scoreSheets(args: {
  readonly key: readonly SheetKeyRow[];
  readonly replies: ReadonlyMap<number, Reply>;
  readonly base: string;
  readonly next: string;
}): Score {
  const labelOf = new Map<SheetKeyRow, Label>();
  const partsInKey = [...new Set(args.key.map((k) => k.part))];
  for (const part of args.replies.keys()) {
    if (!partsInKey.includes(part)) throw new Error(`沒有第 ${part} 份的表`);
  }
  for (const part of partsInKey) {
    const reply = args.replies.get(part);
    if (!reply) throw new Error(`第 ${part} 份還沒有回覆`);
    const rows = args.key.filter((k) => k.part === part);
    const known = new Set(rows.map((r) => r.n));
    for (
      const [name, list] of [["打勾", reply.ticked], [
        "尷尬",
        reply.awkward,
      ]] as const
    ) {
      const strange = list.filter((n) => !known.has(n));
      if (strange.length > 0) {
        throw new Error(`第 ${part} 份的表沒有 (${strange.join("、")})`);
      }
      if (new Set(list).size !== list.length) {
        throw new Error(`第 ${part} 份的${name}有編號寫了兩次`);
      }
    }
    const both = reply.ticked.filter((n) => reply.awkward.includes(n));
    if (both.length > 0) {
      throw new Error(`第 ${part} 份同一張又打勾又尷尬：${both.join("、")}`);
    }
    for (const row of rows) {
      labelOf.set(
        row,
        reply.ticked.includes(row.n)
          ? "打勾"
          : reply.awkward.includes(row.n)
          ? "尷尬"
          : "普通",
      );
    }
  }

  const arms: Record<string, ArmScore> = {};
  const byKind: Record<
    string,
    { cards: number; ticked: number; awkward: number }
  > = {};
  for (const arm of [args.base, args.next]) {
    const rows = args.key.filter((k) => k.arm === arm);
    const count = (list: readonly SheetKeyRow[], label: Label) =>
      list.filter((r) => labelOf.get(r) === label).length;
    const groups = Map.groupBy(rows, (r) => `${r.part}-${r.question}`);
    arms[arm] = {
      cards: rows.length,
      ticked: count(rows, "打勾"),
      awkward: count(rows, "尷尬"),
      plain: count(rows, "普通"),
      groups: groups.size,
      passed: [...groups.values()].filter((g) =>
        count(g, "打勾") >= 2 && count(g, "尷尬") === 0
      ).length,
    };
    for (const row of rows) {
      const kind = `${arm}｜${row.direction ?? row.task ?? "—"}`;
      const cell = byKind[kind] ??= { cards: 0, ticked: 0, awkward: 0 };
      cell.cards++;
      if (labelOf.get(row) === "打勾") {
        cell.ticked++;
      }
      if (labelOf.get(row) === "尷尬") {
        cell.awkward++;
      }
    }
  }
  const rate = (arm: string) =>
    arms[arm].cards === 0 ? 0 : (arms[arm].awkward / arms[arm].cards) * 100;
  const awkwardDiffPp = Number((rate(args.next) - rate(args.base)).toFixed(6));
  const old = args.key.filter((k) => k.old).map((k) => ({
    sheet: k.old!.sheet,
    n: k.old!.n,
    before: k.old!.label,
    now: labelOf.get(k)!,
  }));
  return {
    arms,
    awkwardDiffPp,
    verdict: verdict(awkwardDiffPp),
    byKind,
    repeatability: {
      total: old.length,
      same: old.filter((o) => o.before === o.now).length,
      rows: old,
    },
  };
}

export function report(score: Score, base: string, next: string): string {
  const pct = (n: number, of: number) =>
    of === 0 ? "—" : `${((n / of) * 100).toFixed(0)}%`;
  const line = (name: string, arm: string) => {
    const a = score.arms[arm];
    return `| ${name}（${arm}） | ${a.cards} | ${a.awkward}（${
      pct(a.awkward, a.cards)
    }） | ${a.ticked}（${
      pct(a.ticked, a.cards)
    }） | ${a.plain} | ${a.passed}／${a.groups} |`;
  };
  const kinds = [
    ...new Set(Object.keys(score.byKind).map((k) => k.split("｜")[1])),
  ].sort();
  const cell = (arm: string, kind: string) => {
    const c = score.byKind[`${arm}｜${kind}`];
    return c ? `${c.cards}／${c.ticked}／${c.awkward}` : "—";
  };
  const r = score.repeatability;
  return [
    "| | 張數 | 尷尬 | 打勾 | 普通 | 過關組（參考） |",
    "|---|---|---|---|---|---|",
    line("現在", base),
    line("新版", next),
    "",
    `尷尬率差（新減舊）：${
      score.awkwardDiffPp.toFixed(1)
    } 個百分點 → ${score.verdict}`,
    "",
    "| 走向或任務（張／勾／尷尬） | 現在 | 新版 |",
    "|---|---|---|",
    ...kinds.map((k) => `| ${k} | ${cell(base, k)} | ${cell(next, k)} |`),
    "",
    `同一張舊卡兩次標得一樣：${r.same}／${r.total}`,
    ...r.rows.map((o) =>
      `- ${o.sheet} (${o.n})：${o.before} → ${o.now}${
        o.before === o.now ? "" : "（不一樣）"
      }`
    ),
  ].join("\n");
}

if (import.meta.main) {
  const tag = Deno.args.find((a) => a.startsWith("--tag="))?.slice(6);
  const files = Deno.args.filter((a) => !a.startsWith("--"));
  if (!tag || files.length === 0) {
    console.error(
      "usage: card_score.ts --tag=<表的 tag> 1=<第 1 份的回覆檔> …",
    );
    Deno.exit(2);
  }
  const dir = tagDir(tag);
  const key = JSON.parse(
    await Deno.readTextFile(new URL("key.json", dir)),
  ) as { base: string; new: string; rows: SheetKeyRow[] };
  const entries: [string, ReturnType<typeof parseReply>][] = [];
  for (const file of files) {
    const m = file.match(/^(\d+)=(.+)$/);
    if (!m) throw new Error(`回覆檔要寫成「第幾份=檔」，收到 ${file}`);
    entries.push([m[1], parseReply(await Deno.readTextFile(m[2]))]);
  }
  const score = scoreSheets({
    key: key.rows,
    replies: repliesByPart(entries),
    base: key.base,
    next: key.new,
  });
  console.log(report(score, key.base, key.new));
}
