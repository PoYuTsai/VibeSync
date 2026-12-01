// 算逐張標的盲選表（規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 2 節量 1、量 2、量 4）。不呼叫模型。
//   deno run --allow-read tools/v3-card-variety-blackbox/card_score.ts --tag=<表的 tag> <回覆檔> …
// 回覆檔只能放標記那幾行：每一行非空白的內容都要是這一批表的「代碼 打勾 … 尷尬 …」，整行照格式就採用，不然工具停下來報錯（#142 主審
// 第 3 輪：沒有先整理再解析，也沒有看不懂就不看）。Bruce 在留言裡的說明、引用、表上的範例行都不要放進回覆檔；幾個檔、幾份放一起都可以。
// 表的檔案要跟出表時的雜湊一樣。混入的舊卡不算進任何一版，另外算同一張卡兩次標得一樣的比例。樣本不足就只列數字、不判定。
// 第 4 輪（card_sheet.ts 逐張混排出的表）另外列整組的兩個數字（#127 規格第 8 節的副指標）與各局面的數字。
import { tagDir } from "./out_dir.ts";
import type { Label, SheetInfo, SheetKeyRow } from "./card_sheet.ts";
import {
  loadQuestionSet,
  MIN_CARDS,
  MIN_REPEATS,
  type Question,
  QUESTION_SET_R4_SHA256,
} from "./question_set.ts";

export interface Reply {
  readonly ticked: readonly number[];
  readonly awkward: readonly number[];
}

const NUMBERS = String.raw`(?:無|\d+(?:[\s、，,]+\d+)*)`;
const LINE = new RegExp(
  String.raw`^打勾\s*(${NUMBERS})\s*尷尬\s*(${NUMBERS})$`,
);

/// 一行回覆：代碼後面整行照「打勾 … 尷尬 …」，沒有就寫「無」。括號裡只有編號的照樣算（表上的編號印成 (8)，照著寫很自然；主審第
/// 2 輪 P1）。代碼那一行只收編號：括號裡只要不是純編號（說明、圈號、羅馬數字、中文數字、範圍、斜線……）整行不認，要補充說明請另起
/// 一行。「括號裡可以放說明」這個判斷前後五次被找到會悄悄漏算（(8)、（８）、（８－１０）、圈號、中文數字），所以整個拿掉，不再補規則
///（#142 主審第 2 輪 P1）。不符合回 null。
function parseLine(rest: string): Reply | null {
  const m = rest
    // 全形數字先轉半形（主審第 3 輪 P1）。
    .replace(
      /[０-９]/g,
      (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0),
    )
    .replace(/[（(]\s*(\d[\d\s、，,]*)[）)]/g, " $1 ")
    .trim().match(LINE);
  if (!m) return null;
  const numbers = (s: string) =>
    s === "無" ? [] : s.split(/[\s、，,]+/).filter(Boolean).map(Number);
  return { ticked: numbers(m[1].trim()), awkward: numbers(m[2].trim()) };
}

/// 讀回覆檔。每一行只去頭尾空白：空白行略過；其他每一行都要以這一批表的代碼開頭（大小寫不拘），後面整行照「打勾 … 尷尬 …」，
/// 才採用；不然就停下來報錯，印出那一行。不刪反引號、不去清單符號，引用、表上的範例行、別批的代碼也不跳過——回覆檔裡只能放標記
/// 那幾行（#142 主審第 3 輪：之前每補一種「先整理再解析」或「看不懂就不看」，就會再被找到另一種會悄悄改號或漏行的寫法）。每一份
/// 要剛好有一種標記：一樣的行貼兩次可以，內容不一樣就丟錯（主審第 1 輪 P1）。
export function readReplies(
  codes: readonly string[],
  texts: readonly string[],
): Map<string, Reply> {
  if (new Set(codes).size !== codes.length) {
    throw new Error("兩份表的代碼重複，一行會套給兩份");
  }
  const found = new Map(codes.map((code) => [code, new Map<string, Reply>()]));
  for (const raw of texts.flatMap((t) => t.split("\n"))) {
    const line = raw.trim();
    if (line === "") continue;
    const code = codes.find((c) => line.slice(0, c.length).toUpperCase() === c);
    const reply = code === undefined
      ? null
      : parseLine(line.slice(code.length).trim());
    if (code === undefined || reply === null) {
      throw new Error(
        `回覆檔有一行${
          code === undefined ? "不是這一批表的代碼開頭" : "看不懂"
        }：${line}（回覆檔只放標記那幾行，每一行都是「代碼 打勾 … 尷尬 …」，代碼那一行只寫編號；說明不要放進回覆檔）`,
      );
    }
    found.get(code)!.set(JSON.stringify(reply), reply);
  }
  const out = new Map<string, Reply>();
  for (const code of codes) {
    const replies = found.get(code)!;
    if (replies.size !== 1) {
      throw new Error(
        replies.size === 0
          ? `找不到 ${code} 的那一行「${code} 打勾 … 尷尬 …」`
          : `${code} 有 ${replies.size} 行不一樣的標記`,
      );
    }
    out.set(code, [...replies.values()][0]);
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
  /// 整組裡有一張會直接傳（打勾）的組數、有一張尷尬的組數（#127 規格第 8 節的副指標，從逐張的標記算，Bruce 2026-12-01）。
  withTicked: number;
  withAwkward: number;
}

export interface Score {
  readonly round: number;
  /// 表上真的有的題數、配對數（一題一次、兩版都在）。
  readonly questions: number;
  readonly pairs: number;
  readonly drop: readonly string[];
  readonly arms: Readonly<Record<string, ArmScore>>;
  /// 新版尷尬率減舊版（百分點）；負的是變好。
  readonly awkwardDiffPp: number;
  readonly verdict: string;
  /// 「版｜走向或任務」的張數、打勾、尷尬。
  readonly byKind: Readonly<
    Record<string, { cards: number; ticked: number; awkward: number }>
  >;
  /// 「版｜局面」（第 4 輪題庫的 kind）的張數、尷尬，與組數、有尷尬的組數；沒給局面就是空的。
  readonly bySituation: Readonly<
    Record<
      string,
      { cards: number; awkward: number; groups: number; withAwkward: number }
    >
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

/// 規格第 2 節「怎麼判」：低 12 個百分點以上明顯變好、高 6 以上變差、中間分不出來。離門檻 2 個百分點以內（含）另外註明。
export function verdict(diffPp: number): string {
  const word = diffPp <= -12 ? "明顯變好" : diffPp >= 6 ? "變差" : "分不出來";
  const near = Math.min(Math.abs(diffPp + 12), Math.abs(diffPp - 6)) <= 2;
  return near ? `${word}（剛好在門檻附近，不要硬判）` : word;
}

/// 題目要跑滿（規格第 2 節「題庫怎麼補」）。
const ROUND_QUESTIONS: Readonly<Record<number, number>> = {
  1: 16,
  2: 20,
  3: 16,
  4: 19,
};

/// 差在哪裡才不判定。每一題的次數從表上數、兩版都在才算一次，不信跑的時候設的次數：--drop 拿掉一次之後題數沒變
///（主審第 2 輪 P1）。
function shortage(
  round: number,
  arms: Readonly<Record<string, ArmScore>>,
  pairsByQuestion: ReadonlyMap<string, number>,
): string[] {
  const out: string[] = [];
  for (const [arm, a] of Object.entries(arms)) {
    if (a.cards < MIN_CARDS) {
      out.push(`${arm} 只有 ${a.cards} 張（要 ${MIN_CARDS} 張）`);
    }
  }
  for (const [id, n] of pairsByQuestion) {
    if (n < MIN_REPEATS) out.push(`${id} 只有 ${n} 次（要 ${MIN_REPEATS} 次）`);
  }
  const want = ROUND_QUESTIONS[round];
  if (pairsByQuestion.size !== want) {
    out.push(`${pairsByQuestion.size} 題（第 ${round} 輪要 ${want} 題）`);
  }
  return out;
}

/// 差值印兩位小數；進位會跨到門檻另一邊時改印六位（每版三百張以內，離門檻最近的差至少 0.00001 個百分點）。
function pp(diff: number): string {
  const crossing = [-12, 6].some((edge) =>
    diff !== edge && Math.abs(diff - edge) < 0.01
  );
  return diff.toFixed(crossing ? 6 : 2);
}

export function scoreSheets(args: {
  readonly key: readonly SheetKeyRow[];
  readonly replies: ReadonlyMap<number, Reply>;
  readonly base: string;
  readonly next: string;
  readonly round: number;
  readonly drop: readonly string[];
  /// 題目 → 局面（第 4 輪題庫的 kind）；給了才分局面算。
  readonly situationOf?: ReadonlyMap<string, string>;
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
      const [name, list] of [
        ["打勾", reply.ticked],
        ["尷尬", reply.awkward],
      ] as const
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
  const bySituation: Record<
    string,
    { cards: number; awkward: number; groups: number; withAwkward: number }
  > = {};
  for (const arm of [args.base, args.next]) {
    // 一行是兩版一字不差的、或同一組有兩張一樣的：每一張都算，標記一樣。
    const cards = args.key.flatMap((row) =>
      row.sources.filter((s) => s.arm === arm).map((s) => ({
        source: s,
        caseId: row.caseId,
        place: `${row.caseId}#${row.repeat}`,
        label: labelOf.get(row)!,
      }))
    );
    const count = (list: typeof cards, label: Label) =>
      list.filter((c) => c.label === label).length;
    const groups = [...Map.groupBy(cards, (c) => c.place).values()];
    arms[arm] = {
      cards: cards.length,
      ticked: count(cards, "打勾"),
      awkward: count(cards, "尷尬"),
      plain: count(cards, "普通"),
      groups: groups.length,
      passed: groups.filter((g) =>
        count(g, "打勾") >= 2 && count(g, "尷尬") === 0
      ).length,
      withTicked: groups.filter((g) => count(g, "打勾") > 0).length,
      withAwkward: groups.filter((g) => count(g, "尷尬") > 0).length,
    };
    if (args.situationOf) {
      for (const g of groups) {
        const situation = args.situationOf.get(g[0].caseId) ?? "—";
        const cell = bySituation[`${arm}｜${situation}`] ??= {
          cards: 0,
          awkward: 0,
          groups: 0,
          withAwkward: 0,
        };
        cell.cards += g.length;
        cell.awkward += count(g, "尷尬");
        cell.groups++;
        if (count(g, "尷尬") > 0) cell.withAwkward++;
      }
    }
    for (const card of cards) {
      const kind = `${arm}｜${
        card.source.direction ?? card.source.task ?? "—"
      }`;
      const cell = byKind[kind] ??= { cards: 0, ticked: 0, awkward: 0 };
      cell.cards++;
      if (card.label === "打勾") cell.ticked++;
      if (card.label === "尷尬") cell.awkward++;
    }
  }
  const rate = (arm: string) =>
    arms[arm].cards === 0 ? 0 : (arms[arm].awkward / arms[arm].cards) * 100;
  // 去掉浮點數的尾巴（剛好 −12 不要變成 −11.999999），不進位到門檻另一邊。
  const awkwardDiffPp = Number((rate(args.next) - rate(args.base)).toFixed(9));
  const old = args.key.filter((k) => k.old).map((k) => ({
    sheet: k.old!.sheet,
    n: k.old!.n,
    before: k.old!.label,
    now: labelOf.get(k)!,
  }));
  // 每一題有幾次是兩版都在的。
  const pairsByQuestion = new Map<string, number>();
  const byPlace = Map.groupBy(
    args.key.filter((k) => k.sources.length > 0),
    (k) => JSON.stringify([k.caseId, k.repeat]),
  );
  for (const rows of byPlace.values()) {
    const id = rows[0].caseId;
    const both = [args.base, args.next].every((arm) =>
      rows.some((r) => r.sources.some((s) => s.arm === arm))
    );
    pairsByQuestion.set(id, (pairsByQuestion.get(id) ?? 0) + (both ? 1 : 0));
  }
  const missing = shortage(args.round, arms, pairsByQuestion);
  return {
    round: args.round,
    arms,
    questions: pairsByQuestion.size,
    pairs: [...pairsByQuestion.values()].reduce((a, b) => a + b, 0),
    drop: args.drop,
    awkwardDiffPp,
    verdict: missing.length > 0
      ? `樣本不足，不判定（${missing.join("；")}）`
      : verdict(awkwardDiffPp),
    byKind,
    bySituation,
    repeatability: {
      total: old.length,
      same: old.filter((o) => o.before === o.now).length,
      rows: old,
    },
  };
}

/// 規格第 2 節：第 1、2 輪沒有變差就上，第 3 輪（思考量）要明顯變好才上。
const ROUND_RULE: Readonly<Record<number, string>> = {
  1: "沒有變差就上",
  2: "沒有變差就上；變差再把刀 4 和字拆開各測一次",
  3: "要明顯變好才上；分不出來就不值得",
  4: "#127 規格 9.2：過門檻才由 Eric 把四個開關改成 on",
};

/// 第 4 輪題庫的局面（question_set.ts 的 kind）在報表上的名字。
export const SITUATIONS: Readonly<Record<string, string>> = {
  ask: "她問他事情",
  sweet: "她撒嬌示好",
  share: "她分享生活小事",
  control: "對照（已經解決的局面）",
  invite: "她真的約他",
};

/// 第 4 輪：題目 → 局面。
export function situationsOf(
  questions: readonly Pick<Question, "id" | "kind">[],
): Map<string, string> {
  return new Map(questions.map((q) => [q.id, SITUATIONS[q.kind] ?? q.kind]));
}

/// 算分時的局面：只有第 4 輪有。題庫先核對鎖住的雜湊，再跟出表時 key.json 記的題庫雜湊比——出表之後本機題庫改了（例如 kind），
/// 各局面的數字就不是那一批卡的，不算（#142 主審第 1 輪 P2）。
export async function situationsFor(
  key: { readonly round: number; readonly casesSha256?: unknown },
  readText: (url: URL) => Promise<string> = Deno.readTextFile,
): Promise<Map<string, string> | undefined> {
  if (key.round !== 4) return undefined;
  const { set } = await loadQuestionSet(4, readText);
  if (key.casesSha256 !== QUESTION_SET_R4_SHA256) {
    throw new Error(
      "key.json 記的題庫雜湊跟第 4 輪鎖住的題庫不一樣：這份表不是用這份題庫出的",
    );
  }
  return situationsOf(set.questions);
}

/// 第 4 輪多列的：整組的兩個副指標，與各局面的尷尬率。
function setLines(score: Score, base: string, next: string): string[] {
  const pct = (n: number, of: number) =>
    of === 0 ? "—" : `${((n / of) * 100).toFixed(1)}%`;
  const row = (name: string, arm: string) => {
    const a = score.arms[arm];
    return `| ${name} | ${a.groups} | ${a.withTicked}（${
      pct(a.withTicked, a.groups)
    }） | ${a.withAwkward}（${pct(a.withAwkward, a.groups)}） |`;
  };
  // 照題庫的局面順序列（SITUATIONS），不認得的排最後。
  const rank = (s: string) => {
    const i = Object.values(SITUATIONS).indexOf(s);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  const situations = [
    ...new Set(
      Object.keys(score.bySituation).map((k) => k.split("｜")[1]),
    ),
  ].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const cell = (arm: string, situation: string) => {
    const c = score.bySituation[`${arm}｜${situation}`];
    return c
      ? `${c.awkward}／${c.cards}（${
        pct(c.awkward, c.cards)
      }）；${c.withAwkward}／${c.groups} 組`
      : "—";
  };
  return [
    "| 整組（副指標） | 組數 | 有會直接傳的卡 | 有尷尬的卡 |",
    "|---|---|---|---|",
    row("現在", base),
    row("新版", next),
    "",
    ...(situations.length === 0 ? [] : [
      "| 局面（尷尬／張；有尷尬的組） | 現在 | 新版 |",
      "|---|---|---|",
      ...situations.map((s) =>
        `| ${s} | ${cell(base, s)} | ${cell(next, s)} |`
      ),
      "",
    ]),
  ];
}

export function report(score: Score, base: string, next: string): string {
  const pct = (n: number, of: number) =>
    of === 0 ? "—" : `${((n / of) * 100).toFixed(1)}%`;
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
    `第 ${score.round} 輪：${
      ROUND_RULE[score.round]
    }。${score.questions} 題，配對 ${score.pairs} 個${
      score.drop.length > 0 ? `（拿掉：${score.drop.join("、")}）` : ""
    }。`,
    "",
    "| | 張數 | 尷尬 | 打勾 | 普通 | 過關組（參考） |",
    "|---|---|---|---|---|---|",
    line("現在", base),
    line("新版", next),
    "",
    `尷尬率差（新減舊）：${
      pp(score.awkwardDiffPp)
    } 個百分點 → ${score.verdict}`,
    "",
    "| 走向或任務（張／勾／尷尬） | 現在 | 新版 |",
    "|---|---|---|",
    ...kinds.map((k) => `| ${k} | ${cell(base, k)} | ${cell(next, k)} |`),
    "",
    ...(score.round >= 4 ? setLines(score, base, next) : []),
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
    console.error("usage: card_score.ts --tag=<表的 tag> <回覆檔> …");
    Deno.exit(2);
  }
  const dir = tagDir(tag);
  const key = JSON.parse(
    await Deno.readTextFile(new URL("key.json", dir)),
  ) as {
    base: string;
    next: string;
    round: number;
    drop: string[];
    casesSha256?: string;
    sheets: SheetInfo[];
    rows: SheetKeyRow[];
  };
  for (const [i, sheet] of key.sheets.entries()) {
    const bytes = await Deno.readFile(new URL(`sheet-${i + 1}.md`, dir));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hash = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hash !== sheet.sha256) {
      throw new Error(`第 ${i + 1} 份的表跟出表時不一樣`);
    }
  }
  const codes = key.sheets.map((s) => s.code);
  const found = readReplies(
    codes,
    await Promise.all(files.map((file) => Deno.readTextFile(file))),
  );
  const situationOf = await situationsFor(key);
  const score = scoreSheets({
    key: key.rows,
    replies: new Map(codes.map((code, i) => [i + 1, found.get(code)!])),
    base: key.base,
    next: key.next,
    round: key.round,
    drop: key.drop,
    ...(situationOf ? { situationOf } : {}),
  });
  console.log(report(score, key.base, key.next));
}
