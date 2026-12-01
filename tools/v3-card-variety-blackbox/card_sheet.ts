// 逐張標的盲選表（規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 2 節量 1、量 2、量 4）。不呼叫模型。
// 每一題把兩版的卡全部混在一起、打亂（一字不差的只列一次），同一題跑的每一次各出現一次、分在不同份；每一份混入幾張以前標過的卡、不標
// 示。表裡沒有分組、不寫哪一版、哪一種卡，也不放任何數字。對照表（key.json）分開存，不進表。每一份有一個代碼，Bruce 的回覆要帶著它，
// 算分時才對得上是哪一張表。
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/card_sheet.ts --tag=<輸出 tag> --from=<跑出來的 tag> --seed=<整數> --parts=<份數> \
//     [--old=<以前標過的卡 JSON> --old-per-part=4] [--drop=<題#次,…>]
// 兩版是哪兩臂看來源的 manifest（run.ts --round 的 --arms 先寫現在的、再寫新的）。有一題沒出卡、沒寫完、被切斷、少一版就不出表，列出是哪
// 幾個；真的要拿掉的用 --drop 明講（兩版一起拿掉，寫進對照表與報告）。
import { tagDir } from "./out_dir.ts";
import {
  MIN_CARDS,
  parseQuestionSet,
  QUESTION_SET_URL,
  questionCases,
  roundRoles,
} from "./question_set.ts";

type Msg = { readonly isFromMe: boolean; readonly content: string };

export interface SheetQuestion {
  readonly id: string;
  readonly messages: readonly Msg[];
}

interface SheetCard {
  readonly slot: number;
  readonly messages: readonly string[];
  readonly hasInventedDetail?: boolean;
}

export interface SheetRecord {
  readonly caseId: string;
  readonly arm: string;
  readonly repeat: number;
  readonly status: number | string;
  readonly decision: string | null;
  readonly errorCode: string | null;
  readonly cardsPlanned?: number | null;
  /// 寫了但被定稿拿掉的張數。
  readonly removed?: number;
  readonly cards: readonly SheetCard[];
  readonly specs: readonly {
    readonly task?: string;
    readonly direction?: string;
  }[];
}

export const LABELS = ["打勾", "普通", "尷尬"] as const;
export type Label = typeof LABELS[number];

/// 以前標過的一張卡：哪一張表的第幾張、當時標什麼。
export interface OldCard {
  readonly sheet: string;
  readonly n: number;
  readonly caseId: string;
  readonly messages: readonly string[];
  readonly hasInventedDetail?: boolean;
  readonly label: Label;
}

/// 一行卡來自哪一版的第幾張（兩版一字不差、同一組有兩張一樣的，就有好幾個）。
export interface SheetSource {
  readonly arm: string;
  readonly slot: number;
  readonly task: string | null;
  readonly direction: string | null;
}

export interface SheetKeyRow {
  readonly part: number;
  /// 這一份裡的編號（每一份從 1 起）。
  readonly n: number;
  /// 這一份裡的第幾題。
  readonly question: number;
  readonly caseId: string;
  readonly repeat: number;
  /// 混入的舊卡是空的。
  readonly sources: readonly SheetSource[];
  readonly messages: readonly string[];
  readonly old:
    | { readonly sheet: string; readonly n: number; readonly label: Label }
    | null;
}

/// App 上編出來的細節會提醒用戶改；表裡照實註明，免得被當成 AI 亂編。
export const INVENTED_NOTE = "（這張有 AI 編的細節，App 會提醒用戶改成自己的）";

/// 一張卡在表上佔一行：訊息之間用「⏎」（訊息裡不會有，字原樣印，看得出是幾則），訊息裡的換行收成一格，有編的細節就註明。
export function lineOf(
  messages: readonly string[],
  hasInventedDetail: boolean | undefined,
): string {
  return messages.map((m) => m.replace(/\s*\n\s*/g, " ")).join(" ⏎ ") +
    (hasInventedDetail === true ? INVENTED_NOTE : "");
}

/// 兩張卡算不算一字不差：每一則與註明都一樣。不比表上印的那一行——拆成幾則不一樣的卡印出來可能很像（主審第 2 輪 P1）。
const sameCardKey = (card: Pick<SheetCard, "messages" | "hasInventedDetail">) =>
  JSON.stringify([card.messages, card.hasInventedDetail === true]);

interface Instance {
  readonly question: SheetQuestion;
  readonly repeat: number;
  readonly records: readonly SheetRecord[];
}

const placeOf = (caseId: string, repeat: number) => `${caseId}#${repeat}`;

/// 這一筆能不能進表；不能就回為什麼。沒寫完：規劃的張數比「送出的＋被定稿拿掉的」多——模型少寫了、那一行格式不對，handler 照樣結案、
/// 沒有錯誤代碼（主審第 1 輪 P1）。被定稿拿掉的、收尾（close）的卡照樣算。
function problemOf(r: SheetRecord): string | null {
  if (r.errorCode) return r.errorCode;
  if (r.status !== 200) return `HTTP ${r.status}`;
  if (r.cards.length === 0) return `沒出卡（${r.decision ?? "沒有決定"}）`;
  if (typeof r.cardsPlanned !== "number") return "沒有記規劃幾張";
  return r.cards.length + (r.removed ?? 0) < r.cardsPlanned
    ? `沒寫完：規劃 ${r.cardsPlanned} 張、送出 ${r.cards.length} 張`
    : null;
}

/// 每一題每一次、每一版都要有寫完的一筆紀錄；有缺就丟錯、列出是哪幾個。drop 裡的那一次兩版一起不要。
export function completeInstances(args: {
  readonly questions: readonly SheetQuestion[];
  readonly records: readonly SheetRecord[];
  readonly arms: readonly string[];
  readonly repeats: number;
  readonly drop: readonly string[];
}): Instance[] {
  const places = args.questions.flatMap((question) =>
    Array.from({ length: args.repeats }, (_, i) => ({
      question,
      repeat: i + 1,
      place: placeOf(question.id, i + 1),
    }))
  );
  const unknown = args.drop.filter((d) => !places.some((p) => p.place === d));
  if (unknown.length > 0) {
    throw new Error(`--drop 裡有不認得的：${unknown.join("、")}`);
  }
  const problems: string[] = [];
  const out: Instance[] = [];
  for (const { question, repeat, place } of places) {
    if (args.drop.includes(place)) continue;
    const records: SheetRecord[] = [];
    for (const arm of args.arms) {
      const found = args.records.filter((r) =>
        r.caseId === question.id && r.repeat === repeat && r.arm === arm
      );
      const problem = found.length === 0
        ? "沒有紀錄"
        : found.length > 1
        ? `有 ${found.length} 筆紀錄`
        : problemOf(found[0]);
      if (problem) problems.push(`${place} ${arm} ${problem}`);
      else records.push(found[0]);
    }
    out.push({ question, repeat, records });
  }
  if (problems.length > 0) {
    throw new Error(
      `這幾個不能進表（重跑，或用 --drop 兩版一起拿掉）：\n${
        problems.join("\n")
      }`,
    );
  }
  return out;
}

/// 固定的亂數：同一個種子每次一樣。
export function randomFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/// 分份：第 i 題第 r 次放在第 (i + r) 份，同一題的兩次一定不同份；每一份再打亂。
function arrange(
  instances: readonly Instance[],
  parts: number,
  next: () => number,
): Instance[][] {
  const order = shuffled(
    [...new Set(instances.map((i) => i.question.id))],
    next,
  );
  const placed = Array.from({ length: parts }, (): Instance[] => []);
  for (const instance of instances) {
    const i = order.indexOf(instance.question.id);
    placed[(i + instance.repeat) % parts].push(instance);
  }
  return placed.map((part) => shuffled(part, next));
}

/// 這一份要混哪幾張以前標過的卡：同一題的卡、不是這一輪任何一次出過的卡（Bruce 會認出剛標過的字句，主審第 2 輪 P2）、整輪不重複、一題
/// 最多一張，標記輪流拿。
function pickOld(
  part: readonly Instance[],
  old: readonly OldCard[],
  count: number,
  shown: ReadonlySet<string>,
  used: Set<string>,
  next: () => number,
): Map<number, OldCard> {
  const textOf = (c: OldCard) => lineOf(c.messages, c.hasInventedDetail);
  const candidates = shuffled(
    part.flatMap((instance, index) =>
      old.filter((o) =>
        o.caseId === instance.question.id && !shown.has(textOf(o))
      ).map((card) => ({ index, card }))
    ),
    next,
  );
  const picked = new Map<number, OldCard>();
  for (let k = 0; picked.size < count; k++) {
    const take = (want: Label | null) =>
      candidates.find(({ index, card }) =>
        !picked.has(index) && !used.has(textOf(card)) &&
        (want === null || card.label === want)
      );
    const found = take(LABELS[k % LABELS.length]) ?? take(null);
    if (!found) throw new Error(`以前標過的卡不夠：這一份要 ${count} 張`);
    picked.set(found.index, found.card);
    used.add(textOf(found.card));
  }
  return picked;
}

/// 一題的每一行：兩版的卡混在一起打亂，一字不差的合成一行，再加上混進去的那一張舊卡。
function linesOf(
  instance: Instance,
  mixed: OldCard | undefined,
  next: () => number,
) {
  const lines = new Map<
    string,
    {
      line: string;
      messages: readonly string[];
      sources: SheetSource[];
      old: SheetKeyRow["old"];
    }
  >();
  for (const r of instance.records) {
    for (const card of r.cards) {
      const entry = lines.get(sameCardKey(card)) ?? {
        line: lineOf(card.messages, card.hasInventedDetail),
        messages: card.messages,
        sources: [],
        old: null,
      };
      entry.sources.push({
        arm: r.arm,
        slot: card.slot,
        task: r.specs[card.slot - 1]?.task ?? null,
        direction: r.specs[card.slot - 1]?.direction ?? null,
      });
      lines.set(sameCardKey(card), entry);
    }
  }
  if (mixed) {
    lines.set(`舊卡 ${sameCardKey(mixed)}`, {
      line: lineOf(mixed.messages, mixed.hasInventedDetail),
      messages: mixed.messages,
      sources: [],
      old: { sheet: mixed.sheet, n: mixed.n, label: mixed.label },
    });
  }
  return shuffled([...lines.values()], next);
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface SheetInfo {
  /// 這一份的代碼（出表批次、份號、內文一起雜湊的前 8 碼）：回覆要帶著它。
  readonly code: string;
  /// 整份檔案的雜湊：貼出去的、算分用的都要跟它一樣。
  readonly sha256: string;
}

export async function buildSheets(args: {
  readonly questions: readonly SheetQuestion[];
  readonly records: readonly SheetRecord[];
  readonly base: string;
  readonly next: string;
  readonly repeats: number;
  readonly parts: number;
  readonly seed: number;
  readonly old: readonly OldCard[];
  readonly oldPerPart: number;
  readonly drop?: readonly string[];
  /// 出表批次（輸出 tag、來源、commit）：不同批次、不同份的代碼一定不同。
  readonly batch?: string;
}): Promise<
  {
    readonly parts: string[];
    readonly sheets: SheetInfo[];
    readonly key: SheetKeyRow[];
  }
> {
  if (!(Number.isInteger(args.parts) && args.parts >= args.repeats)) {
    throw new Error("份數要是整數、不能少於同一題的次數");
  }
  if (args.base === args.next) throw new Error("兩版不能是同一臂");
  if (!Number.isInteger(args.seed)) throw new Error("種子要是整數");
  if (!(Number.isInteger(args.oldPerPart) && args.oldPerPart >= 0)) {
    throw new Error("每一份混入的張數要是零或正整數");
  }
  const instances = completeInstances({
    questions: args.questions,
    records: args.records,
    arms: [args.base, args.next],
    repeats: args.repeats,
    drop: args.drop ?? [],
  });
  const next = randomFrom(args.seed);
  const used = new Set<string>();
  const shown = new Set(
    instances.flatMap((i) =>
      i.records.flatMap((r) =>
        r.cards.map((c) => lineOf(c.messages, c.hasInventedDetail))
      )
    ),
  );
  const key: SheetKeyRow[] = [];
  const parts: string[] = [];
  const sheets: SheetInfo[] = [];
  for (const [p, part] of arrange(instances, args.parts, next).entries()) {
    const old = pickOld(part, args.old, args.oldPerPart, shown, used, next);
    const body: string[] = [];
    let n = 0;
    part.forEach((instance, q) => {
      body.push(`**第 ${q + 1} 題**`, "");
      for (const m of instance.question.messages) {
        body.push(`- ${m.isFromMe ? "他" : "她"}：${m.content}`);
      }
      body.push("");
      for (const entry of linesOf(instance, old.get(q), next)) {
        n++;
        body.push(`(${n}) ${entry.line}`);
        key.push({
          part: p + 1,
          n,
          question: q + 1,
          caseId: instance.question.id,
          repeat: instance.repeat,
          sources: entry.sources,
          messages: entry.messages,
          old: entry.old,
        });
      }
      body.push("");
    });
    const code = (await sha256(
      JSON.stringify([args.batch ?? "", args.seed, p + 1, body]),
    )).slice(0, 8).toUpperCase();
    const markdown = [
      `# 第 ${p + 1} 份（共 ${args.parts} 份）`,
      "",
      "每題是一段對話和幾張回覆卡，全部混在一起；一張卡有好幾則時，「⏎」是換下一則。請逐張標：會直接傳的打勾、讓人尷尬的標尷尬，其他不用寫。",
      "回這一行就好：代碼留著，把「…」換成編號；沒有就寫「無」，要補充說明放在括號裡。",
      "",
      `${code} 打勾 … 尷尬 …`,
      "",
      ...body,
    ].join("\n");
    parts.push(markdown);
    sheets.push({ code, sha256: await sha256(markdown) });
  }
  if (new Set(sheets.map((s) => s.code)).size !== sheets.length) {
    throw new Error("兩份表的代碼一樣；換一個種子");
  }
  return { parts, sheets, key };
}

export function parseOldCards(text: string): OldCard[] {
  const raw = JSON.parse(text) as unknown;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("以前標過的卡要是一個陣列，不能是空的");
  }
  for (const c of raw as Partial<OldCard>[]) {
    const ok = typeof c.sheet === "string" && c.sheet !== "" &&
      Number.isInteger(c.n) && c.n! >= 1 &&
      typeof c.caseId === "string" && c.caseId !== "" &&
      Array.isArray(c.messages) && c.messages.length > 0 &&
      c.messages.every((m) => typeof m === "string" && m !== "") &&
      LABELS.includes(c.label as Label);
    if (!ok) {
      throw new Error(`以前標過的卡有一張格式不對：${JSON.stringify(c)}`);
    }
  }
  const cards = raw as OldCard[];
  const places = cards.map((c) => `${c.sheet}#${c.n}`);
  if (new Set(places).size !== places.length) {
    throw new Error("以前標過的卡有重複的編號");
  }
  return cards;
}

/// 各版在表上有幾張（算分的分母）；不到規格要的張數，算分時不會判定，給 Bruce 標之前就要知道。
export function cardCounts(
  key: readonly SheetKeyRow[],
  arms: readonly string[],
): {
  readonly arm: string;
  readonly cards: number;
  readonly enough: boolean;
}[] {
  return arms.map((arm) => {
    const cards = key.flatMap((k) => k.sources).filter((s) => s.arm === arm)
      .length;
    return { arm, cards, enough: cards >= MIN_CARDS };
  });
}

/// 來源：要是用 --round 直接真跑出來的（重評沿用別次的卡，不收），題庫檔跟跑的時候同一份，兩臂照那一輪的角色。回對照與新版。
export function checkSource(
  manifest: Readonly<Record<string, unknown>>,
  questionSetSha256: string,
): { readonly base: string; readonly next: string } {
  if (manifest.mode !== "paid" || typeof manifest.round !== "number") {
    throw new Error("來源要是用 --round 真跑出來的（乾跑的卡不能拿來盲選）");
  }
  if (manifest.rejudge !== null) {
    throw new Error("來源是重評，卡不是這一次跑出來的");
  }
  if (manifest.casesSha256 !== questionSetSha256) {
    throw new Error("題庫跟跑的時候不是同一份");
  }
  if (!Number.isInteger(manifest.repeat)) {
    throw new Error("來源沒有記同一題跑幾次的次數");
  }
  return roundRoles(
    manifest.round,
    Array.isArray(manifest.arms) ? manifest.arms.map(String) : [],
  );
}

function parseArgs(args: readonly string[]): Map<string, string> {
  const required = ["tag", "from", "seed", "parts"];
  const known = [...required, "old", "old-per-part", "drop"];
  const out = new Map<string, string>();
  for (const arg of args) {
    const m = arg.match(/^--([a-z-]+)=(.*)$/);
    if (!m || !known.includes(m[1])) throw new Error(`看不懂的參數：${arg}`);
    out.set(m[1], m[2]);
  }
  for (const name of required) {
    if (!out.get(name)) throw new Error(`--${name} 必填`);
  }
  return out;
}

async function main(): Promise<void> {
  const options = parseArgs(Deno.args);
  const outDir = tagDir(options.get("tag")!);
  const from = tagDir(options.get("from")!);
  const read = (name: string) => Deno.readTextFile(new URL(name, from));
  const manifest = JSON.parse(await read("manifest.json"));
  if (manifest.round === 4) {
    throw new Error(
      "第 4 輪照 App 的樣子一組一組出（#127 規格第 8 節），改用 set_sheet.ts",
    );
  }
  const questionSet = await Deno.readTextFile(QUESTION_SET_URL);
  const { base, next } = checkSource(manifest, await sha256(questionSet));
  const questions = questionCases(
    parseQuestionSet(JSON.parse(questionSet)),
    manifest.round,
  );
  const drop = options.get("drop")?.split(",") ?? [];
  const seed = Number(options.get("seed"));
  const oldPath = options.get("old");
  const { parts, sheets, key } = await buildSheets({
    questions,
    records: JSON.parse(await read("records.json")),
    base,
    next,
    repeats: manifest.repeat,
    parts: Number(options.get("parts")),
    seed,
    old: oldPath ? parseOldCards(await Deno.readTextFile(oldPath)) : [],
    oldPerPart: Number(options.get("old-per-part") ?? (oldPath ? 4 : 0)),
    drop,
    batch: [options.get("tag"), options.get("from"), manifest.head].join("|"),
  });
  await Deno.mkdir(outDir);
  for (const [i, markdown] of parts.entries()) {
    await Deno.writeTextFile(new URL(`sheet-${i + 1}.md`, outDir), markdown);
  }
  await Deno.writeTextFile(
    new URL("key.json", outDir),
    JSON.stringify(
      {
        from: options.get("from"),
        head: manifest.head,
        casesSha256: manifest.casesSha256,
        round: manifest.round,
        base,
        next,
        seed,
        drop,
        sheets,
        rows: key,
      },
      null,
      1,
    ),
  );
  console.log(
    sheets.map((sheet, i) => {
      const rows = key.filter((k) => k.part === i + 1);
      return `第 ${i + 1} 份（${sheet.code}）：${rows.length} 行，其中混入 ${
        rows.filter((k) => k.old).length
      } 張以前標過的`;
    }).join("\n"),
  );
  for (const { arm, cards, enough } of cardCounts(key, [base, next])) {
    console.log(
      `${arm}：${cards} 張${
        enough
          ? ""
          : `——不到 ${MIN_CARDS} 張，算分時不會判定；給 Bruce 標之前先補跑一次`
      }`,
    );
  }
}

if (import.meta.main) await main();
