// 逐張標的盲選表（規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 2 節量 1、量 2、量 4）。不呼叫模型。
// 每一題兩版各一組卡（A、B），同一題跑的每一次各出現一次、分在不同份；每一份混入幾張以前標過的卡、不標示。表裡不寫哪一版、哪一種
// 卡，也不放任何數字；對照表（key.json）分開存，不進表。
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/card_sheet.ts --tag=<輸出 tag> --from=<跑出來的 tag> --base=<現在的臂> --new=<新的臂> \
//     --seed=<整數> --parts=<份數> [--old=<以前標過的卡 JSON> --old-per-part=4] [--drop=<題#次,…>]
// 有一題沒出卡、被切斷、少一版就不出表，列出是哪幾個；真的要拿掉的用 --drop 明講（兩版一起拿掉，寫進對照表）。
import { tagDir } from "./out_dir.ts";
import {
  parseQuestionSet,
  QUESTION_SET_URL,
  questionCases,
} from "./question_set.ts";

type Msg = { readonly isFromMe: boolean; readonly content: string };

export interface SheetQuestion {
  readonly id: string;
  readonly messages: readonly Msg[];
}

export interface SheetRecord {
  readonly caseId: string;
  readonly arm: string;
  readonly repeat: number;
  readonly decision: string | null;
  readonly errorCode: string | null;
  readonly cards: readonly {
    readonly slot: number;
    readonly messages: readonly string[];
    readonly hasInventedDetail?: boolean;
  }[];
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

export interface SheetKeyRow {
  readonly part: number;
  /// 這一份裡的編號（每一份從 1 起）。
  readonly n: number;
  /// 這一份裡的第幾題。
  readonly question: number;
  readonly group: "A" | "B";
  readonly caseId: string;
  readonly repeat: number;
  /// 哪一版；混入的舊卡是 null。
  readonly arm: string | null;
  readonly slot: number | null;
  readonly task: string | null;
  readonly direction: string | null;
  readonly messages: readonly string[];
  readonly old:
    | { readonly sheet: string; readonly n: number; readonly label: Label }
    | null;
}

/// App 上編出來的細節會提醒用戶改；表裡照實註明，免得被當成 AI 亂編。
export const INVENTED_NOTE = "（這張有 AI 編的細節，App 會提醒用戶改成自己的）";

interface Instance {
  readonly question: SheetQuestion;
  readonly repeat: number;
  readonly byArm: ReadonlyMap<string, SheetRecord>;
}

const placeOf = (caseId: string, repeat: number) => `${caseId}#${repeat}`;

/// 每一題每一次、每一版都要有出卡而且寫完的紀錄；有缺就丟錯、列出是哪幾個。drop 裡的那一次兩版一起不要。
export function completeInstances(args: {
  readonly questions: readonly SheetQuestion[];
  readonly records: readonly SheetRecord[];
  readonly arms: readonly string[];
  readonly repeats: number;
  readonly drop: readonly string[];
}): Instance[] {
  const known = new Set(
    args.questions.flatMap((q) =>
      Array.from({ length: args.repeats }, (_, i) => placeOf(q.id, i + 1))
    ),
  );
  const unknown = args.drop.filter((d) => !known.has(d));
  if (unknown.length > 0) {
    throw new Error(`--drop 裡有不認得的：${unknown.join("、")}`);
  }
  const problems: string[] = [];
  const out: Instance[] = [];
  for (const question of args.questions) {
    for (let repeat = 1; repeat <= args.repeats; repeat++) {
      const place = placeOf(question.id, repeat);
      if (args.drop.includes(place)) continue;
      const byArm = new Map<string, SheetRecord>();
      for (const arm of args.arms) {
        const found = args.records.filter((r) =>
          r.caseId === question.id && r.repeat === repeat && r.arm === arm
        );
        const problem = found.length === 0
          ? "沒有紀錄"
          : found.length > 1
          ? `有 ${found.length} 筆紀錄`
          : found[0].errorCode
          ? found[0].errorCode
          : found[0].decision !== "send" || found[0].cards.length === 0
          ? "沒出卡"
          : null;
        if (problem) problems.push(`${place} ${arm} ${problem}`);
        else byArm.set(arm, found[0]);
      }
      out.push({ question, repeat, byArm });
    }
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

/// 一張卡在表上佔一行：訊息之間用「／」，訊息裡的換行收成一格。
const shown = (messages: readonly string[]) =>
  messages.map((m) => m.replace(/\s*\n\s*/g, " ")).join(" ／ ");

/// 固定的亂數：同一個種子每次一樣。
function randomFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/// 一份裡新版在哪一邊：A、B 差不超過 1、同一邊最多連續 2 題。
function balanced(sides: readonly boolean[]): boolean {
  const inA = sides.filter((s) => s).length;
  if (Math.abs(inA - (sides.length - inA)) > 1) return false;
  return sides.every((s, i) =>
    i < 2 || s !== sides[i - 1] || s !== sides[i - 2]
  );
}

/// 分份與左右：第 i 題第 r 次放在第 (i + r) 份，同一題的兩次一定不同份；每一份再打亂。同一題的各次左右輪流，所以各題新舊各半。
function arrange(
  instances: readonly Instance[],
  parts: number,
  next: () => number,
): { instance: Instance; newInA: boolean }[][] {
  const order = shuffled(
    [...new Set(instances.map((i) => i.question.id))],
    next,
  );
  for (let attempt = 0; attempt < 10000; attempt++) {
    const first = new Map(order.map((id) => [id, next() < 0.5]));
    const placed = Array.from(
      { length: parts },
      (): { instance: Instance; newInA: boolean }[] => [],
    );
    for (const instance of instances) {
      const i = order.indexOf(instance.question.id);
      placed[(i + instance.repeat) % parts].push({
        instance,
        newInA: first.get(instance.question.id)! ===
          (instance.repeat % 2 === 1),
      });
    }
    const out = placed.map((part) => shuffled(part, next));
    if (out.every((part) => balanced(part.map((p) => p.newInA)))) return out;
  }
  throw new Error("排不出新舊各半、同一邊最多連續 2 題的順序；換一個種子");
}

/// 這一份要混哪幾張以前標過的卡：同一題的卡、跟這一題的新卡不重複、整輪不重複、一題最多一張，標記輪流拿。
function pickOld(
  part: readonly { instance: Instance }[],
  old: readonly OldCard[],
  count: number,
  used: Set<string>,
  next: () => number,
): Map<number, OldCard> {
  const picked = new Map<number, OldCard>();
  const textOf = (messages: readonly string[]) => messages.join("\n");
  const candidates = shuffled(
    part.flatMap(({ instance }, index) => {
      const mine = new Set(
        [...instance.byArm.values()].flatMap((r) =>
          r.cards.map((c) => textOf(c.messages))
        ),
      );
      return old.filter((o) =>
        o.caseId === instance.question.id && !mine.has(textOf(o.messages))
      ).map((card) => ({ index, card }));
    }),
    next,
  );
  for (let k = 0; picked.size < count; k++) {
    const label = LABELS[k % LABELS.length];
    const take = (want: Label | null) =>
      candidates.find(({ index, card }) =>
        !picked.has(index) && !used.has(textOf(card.messages)) &&
        (want === null || card.label === want)
      );
    const found = take(label) ?? take(null);
    if (!found) {
      throw new Error(`以前標過的卡不夠：這一份要 ${count} 張`);
    }
    picked.set(found.index, found.card);
    used.add(textOf(found.card.messages));
  }
  return picked;
}

export function buildSheets(args: {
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
}): { readonly parts: string[]; readonly key: SheetKeyRow[] } {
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
  const key: SheetKeyRow[] = [];
  const parts = arrange(instances, args.parts, next).map((part, p) => {
    const old = pickOld(part, args.old, args.oldPerPart, used, next);
    const lines: string[] = [];
    let n = 0;
    part.forEach(({ instance, newInA }, q) => {
      lines.push(`**第 ${q + 1} 題**`, "");
      for (const m of instance.question.messages) {
        lines.push(`- ${m.isFromMe ? "他" : "她"}：${m.content}`);
      }
      lines.push("");
      const mixed = old.get(q);
      const mixInA = mixed !== undefined && next() < 0.5;
      for (const group of ["A", "B"] as const) {
        const arm = (group === "A") === newInA ? args.next : args.base;
        const record = instance.byArm.get(arm)!;
        const rows = record.cards.map((card) => ({
          messages: card.messages,
          invented: card.hasInventedDetail === true,
          arm: arm as string | null,
          slot: card.slot as number | null,
          task: record.specs[card.slot - 1]?.task ?? null,
          direction: record.specs[card.slot - 1]?.direction ?? null,
          old: null as SheetKeyRow["old"],
        }));
        if (mixed && mixInA === (group === "A")) {
          rows.splice(Math.floor(next() * (rows.length + 1)), 0, {
            messages: mixed.messages,
            invented: mixed.hasInventedDetail === true,
            arm: null,
            slot: null,
            task: null,
            direction: null,
            old: { sheet: mixed.sheet, n: mixed.n, label: mixed.label },
          });
        }
        lines.push(`${group} 組`);
        for (const row of rows) {
          n++;
          lines.push(
            `(${n}) ${shown(row.messages)}${row.invented ? INVENTED_NOTE : ""}`,
          );
          key.push({
            part: p + 1,
            n,
            question: q + 1,
            group,
            caseId: instance.question.id,
            repeat: instance.repeat,
            arm: row.arm,
            slot: row.slot,
            task: row.task,
            direction: row.direction,
            messages: row.messages,
            old: row.old,
          });
        }
        lines.push("");
      }
    });
    return lines.join("\n");
  });
  return { parts, key };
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

/// 來源：要是用 --round 真跑出來的，題庫檔跟跑的時候同一份（換過題庫的話，表上的對話跟跑的不一樣）。
export function checkSource(
  manifest: Readonly<Record<string, unknown>>,
  questionSetSha256: string,
): void {
  if (manifest.mode !== "paid" || typeof manifest.round !== "number") {
    throw new Error("來源要是用 --round 真跑出來的（乾跑的卡不能拿來盲選）");
  }
  if (manifest.casesSha256 !== questionSetSha256) {
    throw new Error("題庫跟跑的時候不是同一份");
  }
  if (!Number.isInteger(manifest.repeat)) {
    throw new Error("來源沒有記同一題跑幾次的次數");
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parseArgs(args: readonly string[]): Map<string, string> {
  const known = [
    "tag",
    "from",
    "base",
    "new",
    "seed",
    "parts",
    "old",
    "old-per-part",
    "drop",
  ];
  const out = new Map<string, string>();
  for (const arg of args) {
    const m = arg.match(/^--([a-z-]+)=(.*)$/);
    if (!m || !known.includes(m[1])) throw new Error(`看不懂的參數：${arg}`);
    out.set(m[1], m[2]);
  }
  for (const name of ["tag", "from", "base", "new", "seed", "parts"]) {
    if (!out.get(name)) throw new Error(`--${name} 必填`);
  }
  return out;
}

async function main(): Promise<void> {
  const options = parseArgs(Deno.args);
  const outDir = tagDir(options.get("tag")!);
  const from = tagDir(options.get("from")!);
  const read = (name: string) => Deno.readTextFile(new URL(name, from));
  const manifest = JSON.parse(await read("manifest.json")) as {
    mode: string;
    round: number;
    repeat: number;
    casesSha256: string;
    head: string | null;
  };
  const questionSet = await Deno.readTextFile(QUESTION_SET_URL);
  checkSource(manifest, await sha256(questionSet));
  const set = parseQuestionSet(JSON.parse(questionSet));
  const oldPath = options.get("old");
  const { parts, key } = buildSheets({
    questions: questionCases(set, manifest.round),
    records: JSON.parse(await read("records.json")),
    base: options.get("base")!,
    next: options.get("new")!,
    repeats: manifest.repeat,
    parts: Number(options.get("parts")),
    seed: Number(options.get("seed")),
    old: oldPath ? parseOldCards(await Deno.readTextFile(oldPath)) : [],
    oldPerPart: Number(options.get("old-per-part") ?? (oldPath ? 4 : 0)),
    drop: options.get("drop")?.split(",") ?? [],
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
        round: manifest.round,
        head: manifest.head,
        casesSha256: manifest.casesSha256,
        base: options.get("base"),
        new: options.get("new"),
        seed: Number(options.get("seed")),
        drop: options.get("drop")?.split(",") ?? [],
        // 貼出去的表要跟這裡的雜湊一樣，對照才算數。
        sheetSha256: await Promise.all(parts.map(sha256)),
        rows: key,
      },
      null,
      1,
    ),
  );
  console.log(
    parts.map((_, i) =>
      `第 ${i + 1} 份：${
        key.filter((k) => k.part === i + 1).length
      } 張（其中混入 ${
        key.filter((k) => k.part === i + 1 && k.old).length
      } 張以前標過的）`
    ).join("\n"),
  );
}

if (import.meta.main) await main();
