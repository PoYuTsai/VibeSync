// 逐張標的盲選表（規格 docs/plans/2026-11-24-reply-card-phase2-spec.md 第 2 節量 1、量 2、量 4）。不呼叫模型。
// 每一題把兩版的卡全部混在一起、打亂（一字不差的只列一次），同一題跑的每一次各出現一次、分在不同份；每一份混入幾張以前標過的卡、不標
// 示。表裡沒有分組、不寫哪一版、哪一種卡，也不放任何數字。對照表（key.json）分開存，不進表。每一份有一個代碼，Bruce 的回覆要帶著它，
// 算分時才對得上是哪一張表。
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/card_sheet.ts --tag=<輸出 tag> --from=<跑出來的 tag> --seed=<整數> --parts=<份數> \
//     [--old=<以前標過的卡 JSON> --old-per-part=4] [--drop=<題#次,…>]
// 兩版是哪兩臂看來源的 manifest（run.ts --round 的 --arms 先寫現在的、再寫新的）。有一題沒出卡、沒寫完、被切斷、少一版就不出表，列出是哪
// 幾個；真的要拿掉的用 --drop 明講（兩版一起拿掉，寫進對照表與報告）。
// 第 4 輪（#127 規格第 8 節；Bruce 2026-12-01 看過主審第 1 輪「一組一組出表看得出版本」後決定照這種逐張混排）：題目都是新的，沒有同一題的
// 舊卡可混，改混第 2、3 輪整題的一塊（那一題那一次兩版的卡，Bruce 當時逐張標過），不標示；題目自己的背景印在題目開頭；出表前先量第一張卡。
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/card_sheet.ts --tag=<輸出 tag> --from=<第 4 輪跑出來的 tag> --seed=<整數> --parts=<份數> \
//     [--old-blocks=<第 2、3 輪出表的 tag，逗號分開> --old-replies=<Bruce 回的標記檔> --old-blocks-per-part=1] [--drop=<題#次,…>]
import { tagDir } from "./out_dir.ts";
import { readReplies, type Reply } from "./card_score.ts";
import { median, percentile } from "./run.ts";
import {
  loadQuestionSet,
  MIN_CARDS,
  questionCases,
  roundRoles,
  type SessionBackground,
} from "./question_set.ts";

type Msg = { readonly isFromMe: boolean; readonly content: string };

export interface SheetQuestion {
  readonly id: string;
  readonly messages: readonly Msg[];
  /// 題目自己的背景（題庫裡有寫的才有，例：第 4 輪交往中的題目「已是伴侶」）：印在題目開頭，標的人才知道兩個人是什麼關係。
  readonly ownBackground?: SessionBackground;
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
  /// 第 4 輪：混進去的舊題（第 2、3 輪整題的一塊）與每一份幾塊。沒給就跟第 1–3 輪一字不差。
  readonly oldBlocks?: readonly OldBlock[];
  readonly oldBlocksPerPart?: number;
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
  const oldBlocksPerPart = args.oldBlocksPerPart ?? 0;
  if (!(Number.isInteger(oldBlocksPerPart) && oldBlocksPerPart >= 0)) {
    throw new Error("每一份混入的舊題要是零或正整數");
  }
  const instances = completeInstances({
    questions: args.questions,
    records: args.records,
    arms: [args.base, args.next],
    repeats: args.repeats,
    drop: args.drop ?? [],
  });
  const next = randomFrom(args.seed);
  // 舊題不能是這一輪的題（第 4 輪都是新題；拿錯資料時擋下來，不讓同一段對話出現兩次）。沒有要混就不動亂數，第 1–3 輪一字不差。
  const ids = new Set(args.questions.map((q) => q.id));
  const oldBlocks = pickOldBlocks(
    (args.oldBlocks ?? []).filter((b) => !ids.has(b.caseId)),
    args.parts,
    oldBlocksPerPart,
    next,
  );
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
    // 這一份的每一題：這一輪的題目，加上混進去的舊題（第 4 輪）。有舊題時整份再打亂一次；沒有就照原本的順序。
    const mine = part.map((instance, i): Block => ({
      instance,
      mixed: old.get(i),
    }));
    const blocks = oldBlocks[p].length === 0
      ? mine
      : shuffled([...mine, ...oldBlocks[p].map((block) => ({ block }))], next);
    const body: string[] = [];
    let n = 0;
    blocks.forEach((entryOf, q) => {
      const isNew = "instance" in entryOf;
      body.push(`**第 ${q + 1} 題**`, "");
      const own = isNew ? entryOf.instance.question.ownBackground : undefined;
      if (own) body.push(backgroundLine(own), "");
      const messages = isNew
        ? entryOf.instance.question.messages
        : entryOf.block.messages;
      for (const m of messages) {
        body.push(`- ${m.isFromMe ? "他" : "她"}：${m.content}`);
      }
      body.push("");
      const entries = isNew
        ? linesOf(entryOf.instance, entryOf.mixed, next)
        : oldBlockLines(entryOf.block, next);
      for (const entry of entries) {
        n++;
        body.push(`(${n}) ${entry.line}`);
        key.push({
          part: p + 1,
          n,
          question: q + 1,
          caseId: isNew ? entryOf.instance.question.id : entryOf.block.caseId,
          repeat: isNew ? entryOf.instance.repeat : 0,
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
      "回這一行就好：代碼留著，把「…」換成編號；沒有就寫「無」。代碼那一行只寫編號，要補充說明請另起一行。",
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

/// 第 4 輪混進去的舊題：第 2、3 輪整題的一塊（那一題那一次兩版的卡，一字不差的只算一行，跟當時表上一樣），帶當時那一份的代碼、編號
/// 與 Bruce 的標記。
export interface OldBlock {
  /// 跑出來的 tag（例 r2-r1）。
  readonly from: string;
  readonly round: number;
  readonly caseId: string;
  readonly repeat: number;
  readonly messages: readonly Msg[];
  readonly cards: readonly {
    readonly sheet: string;
    readonly n: number;
    readonly messages: readonly string[];
    readonly hasInventedDetail?: boolean;
    readonly label: Label;
  }[];
}

/// 一份裡的一題：這一輪的題目（可能混一張同一題的舊卡，第 1–3 輪），或混進去的舊題（第 4 輪）。
type Block =
  | { readonly instance: Instance; readonly mixed: OldCard | undefined }
  | { readonly block: OldBlock };

const backgroundLine = (b: SessionBackground) =>
  `（背景：${b.meetingContext}、${b.duration}、${b.goal}）`;

/// 從第 2、3 輪的對照表、那一輪的紀錄與 Bruce 的回覆，拼回當時每一題每一次的那一塊。那一題那一次兩版都要整組上表（每一張卡都有
/// 一行），有缺的不收；卡片跟對照表的字不一樣、回覆少一份或編號不對就丟錯，不拿對不上的資料量一致性。「AI 編的細節」照紀錄註明。
/// 回覆先用 readReplies 一次讀好（舊題的回覆檔只有第 2、3 輪那幾行，用全部舊表的代碼讀；#142 主審第 3 輪），這裡拿讀好的結果。
export function oldBlocksFrom(args: {
  readonly key: {
    readonly from: string;
    readonly round: number;
    readonly sheets: readonly SheetInfo[];
    readonly rows: readonly SheetKeyRow[];
  };
  readonly records: readonly SheetRecord[];
  /// 第 1–3 輪題庫的對話（caseId → 訊息）。
  readonly questions: ReadonlyMap<string, readonly Msg[]>;
  /// 讀好的回覆（代碼 → 標記），要有這一張對照表每一份的那一行。
  readonly replies: ReadonlyMap<string, Reply>;
}): OldBlock[] {
  const codes = args.key.sheets.map((s) => s.code);
  const labelOf = new Map<SheetKeyRow, Label>();
  for (const [i, code] of codes.entries()) {
    const reply = args.replies.get(code);
    if (!reply) {
      throw new Error(
        `沒有 ${code} 的回覆：舊題的回覆檔要有每一份舊表的那一行`,
      );
    }
    const rows = args.key.rows.filter((r) => r.part === i + 1);
    const known = new Set(rows.map((r) => r.n));
    const listed = [...reply.ticked, ...reply.awkward];
    if (listed.some((n) => !known.has(n))) {
      throw new Error(`${code} 的回覆有表上沒有的編號`);
    }
    if (new Set(listed).size !== listed.length) {
      throw new Error(`${code} 的回覆有編號寫了兩次（或同一張又打勾又尷尬）`);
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
  const out: OldBlock[] = [];
  // 當時混進去的舊卡（沒有來源）不算那一輪的題。
  const places = Map.groupBy(
    args.key.rows.filter((r) => r.sources.length > 0),
    (r) => placeOf(r.caseId, r.repeat),
  );
  for (const rows of places.values()) {
    const { caseId, repeat } = rows[0];
    const records = args.records.filter((r) =>
      r.caseId === caseId && r.repeat === repeat && r.cards.length > 0
    );
    const arms = new Set(rows.flatMap((row) => row.sources.map((s) => s.arm)));
    const listedCard = (arm: string, slot: number) =>
      rows.some((row) =>
        row.sources.some((s) => s.arm === arm && s.slot === slot)
      );
    const whole = records.length > 0 &&
      [...arms].every((arm) => records.some((r) => r.arm === arm)) &&
      records.every((r) => r.cards.every((c) => listedCard(r.arm, c.slot)));
    if (!whole) continue;
    const cards = rows.map((row) => {
      const invented = row.sources.map((s) => {
        const card = records.find((r) => r.arm === s.arm)!.cards.find((c) =>
          c.slot === s.slot
        );
        if (
          !card ||
          JSON.stringify(card.messages) !== JSON.stringify(row.messages)
        ) {
          throw new Error(
            `${args.key.from} ${caseId}#${repeat} ${s.arm} 第 ${s.slot} 張跟對照表的字不一樣`,
          );
        }
        return card.hasInventedDetail === true;
      });
      return {
        sheet: codes[row.part - 1],
        n: row.n,
        messages: row.messages,
        ...(invented.some(Boolean) ? { hasInventedDetail: true } : {}),
        label: labelOf.get(row)!,
      };
    });
    const messages = args.questions.get(caseId);
    if (!messages) throw new Error(`找不到 ${caseId} 的對話`);
    out.push({
      from: args.key.from,
      round: args.key.round,
      caseId,
      repeat,
      messages,
      cards,
    });
  }
  return out;
}

/// 舊題：每一題最多拿一塊（同一段對話不出現兩次），每一份 perPart 塊，整輪不重複。不用混時不動亂數。
function pickOldBlocks(
  pool: readonly OldBlock[],
  parts: number,
  perPart: number,
  next: () => number,
): OldBlock[][] {
  if (perPart === 0) return Array.from({ length: parts }, () => []);
  const oneEach = [
    ...Map.groupBy(shuffled(pool, next), (b) => b.caseId).values(),
  ].map((blocks) => blocks[0]);
  const want = parts * perPart;
  if (oneEach.length < want) {
    throw new Error(
      `舊題不夠：要 ${want} 塊（每一題最多一塊），只有 ${oneEach.length} 題有整塊標過的`,
    );
  }
  const picked = shuffled(oneEach, next).slice(0, want);
  return Array.from(
    { length: parts },
    (_, p) => picked.slice(p * perPart, (p + 1) * perPart),
  );
}

/// 舊題那一塊的每一行，打亂（當時表上也是打亂的）。
function oldBlockLines(block: OldBlock, next: () => number) {
  return shuffled(
    block.cards.map((card) => ({
      line: lineOf(card.messages, card.hasInventedDetail),
      messages: card.messages,
      sources: [] as SheetSource[],
      old: { sheet: card.sheet, n: card.n, label: card.label },
    })),
    next,
  );
}

/// 第一張卡的等待（#127 規格第 8 節第 7 點「跟第 3 輪一樣」；第 3 輪的定義在 docs/plans/2026-11-24-reply-card-phase2-spec.md
/// 第 5 節）：新版的中位數與第 90 百分位都比現在多不超過 7 秒，過了才出表。秒數是跑的那台機器連到模型的時間（從開始分析算到第一張卡
/// 送出，含讀局面），只拿來比同一批的兩版。
export const FIRST_CARD_SLOWER_LIMIT_MS = 7000;

export interface FirstCardStats {
  /// 有秒數的次數。
  readonly count: number;
  readonly medianMs: number | null;
  readonly p90Ms: number | null;
}

/// 計時的母體：真跑裡每一筆出了卡、分析有跑完的紀錄（狀態 200、沒有錯誤代碼），不管之後有沒有用 --drop 從表上拿掉——拿掉的只是
/// 表上不放，那一次的等待照樣算。分析中途出錯的沒有完整的計時，本來就進不了表（出表會列出來，要重跑或明講 --drop）。母體裡每一筆
/// 都要有有限、非負的秒數；缺了就不出表，列出是哪一題、哪一次、哪一臂（#142 主審第 1 輪 P2）。
export function firstCardCheck(
  records: readonly (SheetRecord & { readonly firstCardMs?: number | null })[],
  base: string,
  next: string,
): {
  readonly base: FirstCardStats;
  readonly next: FirstCardStats;
  /// 母體裡沒有秒數（或不是有限、非負的數字）的：「題#次 臂」。
  readonly missing: readonly string[];
  readonly ok: boolean;
} {
  const timed = (r: { readonly firstCardMs?: number | null }) =>
    typeof r.firstCardMs === "number" && Number.isFinite(r.firstCardMs) &&
    r.firstCardMs >= 0;
  const counted = (arm: string) =>
    records.filter((r) =>
      r.arm === arm && r.cards.length > 0 && r.status === 200 && !r.errorCode
    );
  const missing = [base, next].flatMap((arm) =>
    counted(arm).filter((r) => !timed(r)).map((r) =>
      `${r.caseId}#${r.repeat} ${arm}`
    )
  );
  const stats = (arm: string): FirstCardStats => {
    const ms = counted(arm).filter(timed).map((r) => r.firstCardMs as number);
    return {
      count: ms.length,
      medianMs: median(ms),
      p90Ms: percentile(ms, 0.9),
    };
  };
  const b = stats(base);
  const n = stats(next);
  // 有缺的、量不到的（任一版一次秒數都沒有）都不算過。
  const ok = missing.length === 0 &&
    b.medianMs !== null && n.medianMs !== null &&
    b.p90Ms !== null && n.p90Ms !== null &&
    n.medianMs - b.medianMs <= FIRST_CARD_SLOWER_LIMIT_MS &&
    n.p90Ms - b.p90Ms <= FIRST_CARD_SLOWER_LIMIT_MS;
  return { base: b, next: n, missing, ok };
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
  const known = [
    ...required,
    "old",
    "old-per-part",
    "old-blocks",
    "old-replies",
    "old-blocks-per-part",
    "drop",
  ];
  const out = new Map<string, string>();
  for (const arg of args) {
    const m = arg.match(/^--([a-z-]+)=(.*)$/);
    if (!m || !known.includes(m[1])) throw new Error(`看不懂的參數：${arg}`);
    out.set(m[1], m[2]);
  }
  for (const name of required) {
    if (!out.get(name)) throw new Error(`--${name} 必填`);
  }
  if (out.has("old-blocks") !== out.has("old-replies")) {
    throw new Error("--old-blocks 與 --old-replies 要一起給");
  }
  return out;
}

async function main(): Promise<void> {
  const options = parseArgs(Deno.args);
  const outDir = tagDir(options.get("tag")!);
  const from = tagDir(options.get("from")!);
  const read = (name: string) => Deno.readTextFile(new URL(name, from));
  const manifest = JSON.parse(await read("manifest.json"));
  const round4 = manifest.round === 4;
  if (round4 && options.has("old")) {
    throw new Error("第 4 輪都是新題，沒有同一題的舊卡；舊題用 --old-blocks");
  }
  if (!round4 && options.has("old-blocks")) {
    throw new Error("--old-blocks 只給第 4 輪；第 1–3 輪用 --old");
  }
  // 題庫先核對鎖住的雜湊（loadQuestionSet），再跟跑的時候記下的比。
  const { text: questionSet, set } = await loadQuestionSet(manifest.round);
  const { base, next } = checkSource(manifest, await sha256(questionSet));
  const records = JSON.parse(await read("records.json"));
  if (round4) {
    const wait = firstCardCheck(records, base, next);
    const seconds = (ms: number | null) =>
      ms === null ? "—" : (ms / 1000).toFixed(1);
    for (
      const [name, arm, st] of [
        ["現在", base, wait.base],
        ["新版", next, wait.next],
      ] as const
    ) {
      console.log(
        `第一張卡（${name}，${arm}）：中位數 ${
          seconds(st.medianMs)
        } 秒、第 90 百分位 ${seconds(st.p90Ms)} 秒（${st.count} 次）`,
      );
    }
    if (wait.missing.length > 0) {
      throw new Error(
        `這幾筆出了卡、分析也跑完了，卻沒有第一張卡的秒數，量不了等待，不出表（重跑）：${
          wait.missing.join("、")
        }`,
      );
    }
    if (!wait.ok) {
      throw new Error(
        "第一張卡新版比現在慢超過 7 秒（或量不到）：照 #127 規格第 8 節不出表",
      );
    }
  }
  const questions: SheetQuestion[] = questionCases(set, manifest.round).map(
    (c) => {
      const own = round4
        ? set.questions.find((q) => q.id === c.id)!.background
        : undefined;
      return {
        id: c.id,
        messages: c.messages,
        ...(own ? { ownBackground: own } : {}),
      };
    },
  );
  const oldBlockTags = options.get("old-blocks")?.split(",").filter(Boolean) ??
    [];
  const oldBlocks: OldBlock[] = [];
  if (oldBlockTags.length > 0) {
    const oldQuestions = new Map(
      (await loadQuestionSet(1)).set.questions.map((q) => [q.id, q.messages]),
    );
    const oldKeys = [];
    for (const tag of oldBlockTags) {
      oldKeys.push(
        JSON.parse(await Deno.readTextFile(new URL("key.json", tagDir(tag)))),
      );
    }
    // 舊題的回覆檔（old_replies_r2_r3.txt）只放第 2、3 輪那幾行，一次用全部舊表的代碼讀：每一行都要是其中一份的標記（#142 主審
    // 第 3 輪）。
    const replies = readReplies(
      oldKeys.flatMap((k) => k.sheets.map((s: SheetInfo) => s.code)),
      [await Deno.readTextFile(options.get("old-replies")!)],
    );
    for (const oldKey of oldKeys) {
      oldBlocks.push(...oldBlocksFrom({
        key: oldKey,
        records: JSON.parse(
          await Deno.readTextFile(new URL("records.json", tagDir(oldKey.from))),
        ),
        questions: oldQuestions,
        replies,
      }));
    }
  }
  const drop = options.get("drop")?.split(",") ?? [];
  const seed = Number(options.get("seed"));
  const oldPath = options.get("old");
  const oldBlocksPerPart = Number(
    options.get("old-blocks-per-part") ?? (oldBlockTags.length > 0 ? 1 : 0),
  );
  const { parts, sheets, key } = await buildSheets({
    questions,
    records,
    base,
    next,
    repeats: manifest.repeat,
    parts: Number(options.get("parts")),
    seed,
    old: oldPath ? parseOldCards(await Deno.readTextFile(oldPath)) : [],
    oldPerPart: Number(options.get("old-per-part") ?? (oldPath ? 4 : 0)),
    oldBlocks,
    oldBlocksPerPart,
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
        ...(round4 ? { oldBlocks: oldBlockTags, oldBlocksPerPart } : {}),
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
