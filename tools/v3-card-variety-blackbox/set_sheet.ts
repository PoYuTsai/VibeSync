// 第 4 輪照 App 的樣子出的盲選表（#127 規格 docs/plans/2026-11-27-reply-card-phase3-spec.md 第 8 節）。不呼叫模型。
// 一組是一次分析給的整組卡，照 App 上的順序，附上那一段對話；同一題的幾組（兩版 × 次數）輪流分到不同份，每一份裡的組打亂、不標
// 版本，同一題的兩組不相鄰。每一份另外混幾組第 2、3 輪 Bruce 逐張標過的舊組（不標示），量前後標得一不一致：第 4 輪都是新題，沒有
// 同一題的舊卡可混（Bruce 2026-12-01）。卡在一份裡從 1 連號，回覆跟前兩輪一樣「代碼 打勾 … 尷尬 …」；整組有沒有會直接傳、有沒有
// 尷尬從逐張的標記算（Bruce 2026-12-01）。對照表（key.json）跟逐張標的表同一種格式（question 是組號），card_score.ts 直接拿來算。
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/set_sheet.ts --tag=<輸出 tag> --from=<第 4 輪跑出來的 tag> --seed=<整數> --parts=<份數> \
//     [--old=<第 2、3 輪出表的 tag，逗號分開> --old-replies=<Bruce 回的標記檔> --old-per-part=2] [--drop=<題#次,…>]
// 舊組的標記從 --old-replies 讀（docs/reviews/2026-12-01-reply-card-phase3-records-check.md 的附錄就可以），卡片從那一輪的
// records.json 讀（照當時的順序與「AI 編的細節」註明）。
import { tagDir } from "./out_dir.ts";
import {
  cardCounts,
  checkSource,
  completeInstances,
  type Label,
  lineOf,
  randomFrom,
  sha256,
  type SheetInfo,
  type SheetKeyRow,
  type SheetRecord,
  shuffled,
} from "./card_sheet.ts";
import { readReplies } from "./card_score.ts";
import { median, percentile } from "./run.ts";
import {
  loadQuestionSet,
  MIN_CARDS,
  questionCases,
  type SessionBackground,
} from "./question_set.ts";

type Msg = { readonly isFromMe: boolean; readonly content: string };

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

export interface SetQuestion {
  readonly id: string;
  readonly messages: readonly Msg[];
  /// 這一題自己的背景（題庫裡有寫的才有）：印在那一組的開頭，標的人才知道兩個人是什麼關係。
  readonly background?: SessionBackground;
}

/// 第 2、3 輪 Bruce 逐張標過的一整組（一題一次一版）：卡片照當時的順序，帶當時那一份的代碼、編號與標記。
export interface OldSet {
  /// 跑出來的 tag（例 r2-r1）。
  readonly from: string;
  readonly round: number;
  readonly caseId: string;
  readonly repeat: number;
  readonly arm: string;
  readonly messages: readonly Msg[];
  readonly cards: readonly {
    readonly sheet: string;
    readonly n: number;
    readonly messages: readonly string[];
    readonly hasInventedDetail?: boolean;
    readonly label: Label;
  }[];
}

const placeKey = (
  caseId: string,
  repeat: number,
  arm: string,
  slot: number,
) => JSON.stringify([caseId, repeat, arm, slot]);

/// 從第 2、3 輪的對照表、那一輪的紀錄與 Bruce 的回覆，拼回當時每一組（一題一次一版）的卡與標記。沒有整組上表的（拿掉、沒寫完）
/// 不收；卡片跟對照表的字不一樣就丟錯，不拿對不上的資料量一致性。
export function oldSetsFrom(args: {
  readonly key: {
    readonly from: string;
    readonly round: number;
    readonly sheets: readonly SheetInfo[];
    readonly rows: readonly SheetKeyRow[];
  };
  readonly records: readonly SheetRecord[];
  /// 第 1–3 輪題庫的對話（caseId → 訊息）。
  readonly questions: ReadonlyMap<string, readonly Msg[]>;
  readonly replies: readonly string[];
}): OldSet[] {
  const codes = args.key.sheets.map((s) => s.code);
  const found = readReplies(codes, args.replies);
  const at = new Map<
    string,
    {
      readonly sheet: string;
      readonly n: number;
      readonly label: Label;
      readonly messages: readonly string[];
    }
  >();
  for (const [i, code] of codes.entries()) {
    const reply = found.get(code)!;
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
      const label: Label = reply.ticked.includes(row.n)
        ? "打勾"
        : reply.awkward.includes(row.n)
        ? "尷尬"
        : "普通";
      // 當時混進去的舊卡（沒有來源）不算這一輪的組。
      for (const s of row.sources) {
        at.set(placeKey(row.caseId, row.repeat, s.arm, s.slot), {
          sheet: code,
          n: row.n,
          label,
          messages: row.messages,
        });
      }
    }
  }
  const out: OldSet[] = [];
  for (const r of args.records) {
    if (r.cards.length === 0) continue;
    const cards = [...r.cards].sort((a, b) => a.slot - b.slot).map((card) => ({
      card,
      place: at.get(placeKey(r.caseId, r.repeat, r.arm, card.slot)),
    }));
    if (cards.some(({ place }) => !place)) continue;
    for (const { card, place } of cards) {
      if (JSON.stringify(card.messages) !== JSON.stringify(place!.messages)) {
        throw new Error(
          `${args.key.from} ${r.caseId}#${r.repeat} ${r.arm} 第 ${card.slot} 張跟對照表的字不一樣`,
        );
      }
    }
    const messages = args.questions.get(r.caseId);
    if (!messages) throw new Error(`找不到 ${r.caseId} 的對話`);
    out.push({
      from: args.key.from,
      round: args.key.round,
      caseId: r.caseId,
      repeat: r.repeat,
      arm: r.arm,
      messages,
      cards: cards.map(({ card, place }) => ({
        sheet: place!.sheet,
        n: place!.n,
        messages: card.messages,
        ...(card.hasInventedDetail === true ? { hasInventedDetail: true } : {}),
        label: place!.label,
      })),
    });
  }
  return out;
}

/// 表上的一組。arm 是 null 的是混進去的舊組。
interface Group {
  readonly caseId: string;
  readonly repeat: number;
  readonly arm: string | null;
  readonly messages: readonly Msg[];
  readonly background?: SessionBackground;
  readonly cards: readonly {
    readonly slot: number;
    readonly messages: readonly string[];
    readonly hasInventedDetail?: boolean;
    readonly task: string | null;
    readonly direction: string | null;
    readonly old: SheetKeyRow["old"];
  }[];
}

/// 這一輪的每一組：一題一次一版是一組，卡照 App 上的順序（slot）。
function newGroups(
  questions: readonly SetQuestion[],
  instances: ReturnType<typeof completeInstances>,
): Group[] {
  return instances.flatMap((instance) =>
    instance.records.map((r): Group => {
      const question = questions.find((q) => q.id === instance.question.id)!;
      return {
        caseId: r.caseId,
        repeat: r.repeat,
        arm: r.arm,
        messages: question.messages,
        ...(question.background ? { background: question.background } : {}),
        cards: [...r.cards].sort((a, b) => a.slot - b.slot).map((card) => ({
          slot: card.slot,
          messages: card.messages,
          ...(card.hasInventedDetail === true
            ? { hasInventedDetail: true }
            : {}),
          task: r.specs[card.slot - 1]?.task ?? null,
          direction: r.specs[card.slot - 1]?.direction ?? null,
          old: null,
        })),
      };
    })
  );
}

/// 舊組：每一題最多拿一組（同一段對話不出現兩次），每一份 perPart 組，整輪不重複。
function pickOldGroups(
  pool: readonly OldSet[],
  parts: number,
  perPart: number,
  next: () => number,
): Group[][] {
  const oneEach = [
    ...Map.groupBy(shuffled(pool, next), (s) => s.caseId)
      .values(),
  ].map((sets) => sets[0]);
  const want = parts * perPart;
  if (oneEach.length < want) {
    throw new Error(
      `舊組不夠：要 ${want} 組（每一題最多一組），只有 ${oneEach.length} 題有整組標過的`,
    );
  }
  const picked = shuffled(oneEach, next).slice(0, want).map((s): Group => ({
    caseId: s.caseId,
    repeat: 0,
    arm: null,
    messages: s.messages,
    cards: s.cards.map((card, i) => ({
      slot: i + 1,
      messages: card.messages,
      ...(card.hasInventedDetail === true ? { hasInventedDetail: true } : {}),
      task: null,
      direction: null,
      old: { sheet: card.sheet, n: card.n, label: card.label },
    })),
  }));
  return Array.from(
    { length: parts },
    (_, p) => picked.slice(p * perPart, (p + 1) * perPart),
  );
}

/// 分份：題目的順序打亂，第 i 題的第 k 組放第 (i + k) 份，所以份數不少於一題的組數時，同一題的組一定在不同份。每一份再打亂，
/// 同一題（或同一段對話）的兩組不相鄰；試不出來就丟錯。
function arrangeGroups(
  groups: readonly Group[],
  old: readonly Group[][],
  parts: number,
  next: () => number,
): Group[][] {
  const order = shuffled([...new Set(groups.map((g) => g.caseId))], next);
  const placed = Array.from({ length: parts }, (): Group[] => []);
  for (const [i, caseId] of order.entries()) {
    const mine = shuffled(groups.filter((g) => g.caseId === caseId), next);
    mine.forEach((g, k) => placed[(i + k) % parts].push(g));
  }
  return placed.map((part, p) => {
    const all = [...part, ...(old[p] ?? [])];
    for (let tries = 0; tries < 500; tries++) {
      const out = shuffled(all, next);
      if (out.every((g, i) => i === 0 || out[i - 1].caseId !== g.caseId)) {
        return out;
      }
    }
    throw new Error(`第 ${p + 1} 份排不開同一題的組；多分幾份`);
  });
}

const backgroundLine = (b: SessionBackground) =>
  `（背景：${b.meetingContext}、${b.duration}、${b.goal}）`;

export async function buildSetSheets(args: {
  readonly questions: readonly SetQuestion[];
  readonly records: readonly SheetRecord[];
  readonly base: string;
  readonly next: string;
  readonly repeats: number;
  readonly parts: number;
  readonly seed: number;
  readonly old: readonly OldSet[];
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
    throw new Error("每一份混入的組數要是零或正整數");
  }
  const instances = completeInstances({
    questions: args.questions,
    records: args.records,
    arms: [args.base, args.next],
    repeats: args.repeats,
    drop: args.drop ?? [],
  });
  const next = randomFrom(args.seed);
  // 舊組不能是這一輪的題（第 4 輪都是新題；拿錯資料時擋下來，不讓同一段對話出現兩次）。
  const ids = new Set(args.questions.map((q) => q.id));
  const old = pickOldGroups(
    args.old.filter((s) => !ids.has(s.caseId)),
    args.parts,
    args.oldPerPart,
    next,
  );
  const key: SheetKeyRow[] = [];
  const parts: string[] = [];
  const sheets: SheetInfo[] = [];
  const arranged = arrangeGroups(
    newGroups(args.questions, instances),
    old,
    args.parts,
    next,
  );
  for (const [p, part] of arranged.entries()) {
    const body: string[] = [];
    let n = 0;
    part.forEach((group, g) => {
      body.push(`**第 ${g + 1} 組**`, "");
      if (group.background) body.push(backgroundLine(group.background), "");
      for (const m of group.messages) {
        body.push(`- ${m.isFromMe ? "他" : "她"}：${m.content}`);
      }
      body.push("");
      for (const card of group.cards) {
        n++;
        body.push(`(${n}) ${lineOf(card.messages, card.hasInventedDetail)}`);
        key.push({
          part: p + 1,
          n,
          question: g + 1,
          caseId: group.caseId,
          repeat: group.repeat,
          sources: group.arm === null ? [] : [{
            arm: group.arm,
            slot: card.slot,
            task: card.task,
            direction: card.direction,
          }],
          messages: card.messages,
          old: card.old,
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
      "每一組是一段對話，和 App 那一次給的整組回覆卡（照 App 上的順序）；一張卡有好幾則時，「⏎」是換下一則。卡在這一份裡從 1 連號。請逐張標：會直接傳的打勾、讓人尷尬的標尷尬，其他不用寫。",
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

function parseArgs(args: readonly string[]): Map<string, string> {
  const required = ["tag", "from", "seed", "parts"];
  const known = [...required, "old", "old-replies", "old-per-part", "drop"];
  const out = new Map<string, string>();
  for (const arg of args) {
    const m = arg.match(/^--([a-z-]+)=(.*)$/);
    if (!m || !known.includes(m[1])) throw new Error(`看不懂的參數：${arg}`);
    out.set(m[1], m[2]);
  }
  for (const name of required) {
    if (!out.get(name)) throw new Error(`--${name} 必填`);
  }
  if (out.has("old") !== out.has("old-replies")) {
    throw new Error("--old 與 --old-replies 要一起給");
  }
  return out;
}

async function main(): Promise<void> {
  const options = parseArgs(Deno.args);
  const outDir = tagDir(options.get("tag")!);
  const read = (dir: URL, name: string) =>
    Deno.readTextFile(new URL(name, dir));
  const from = tagDir(options.get("from")!);
  const manifest = JSON.parse(await read(from, "manifest.json"));
  if (manifest.round !== 4) {
    throw new Error("set_sheet.ts 只出第 4 輪；第 1–3 輪用 card_sheet.ts");
  }
  // 題庫先核對鎖住的雜湊（loadQuestionSet），再跟跑的時候記下的比。
  const { text: questionSetText, set } = await loadQuestionSet(4);
  const { base, next } = checkSource(manifest, await sha256(questionSetText));
  const records = JSON.parse(await read(from, "records.json"));
  const wait = firstCardCheck(records, base, next);
  const seconds = (ms: number | null) =>
    ms === null ? "—" : (ms / 1000).toFixed(1);
  for (
    const [name, arm, st] of [["現在", base, wait.base], [
      "新版",
      next,
      wait.next,
    ]] as const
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
  const questions: SetQuestion[] = questionCases(set, 4).map((c) => {
    const own = set.questions.find((q) => q.id === c.id)!.background;
    return {
      id: c.id,
      messages: c.messages,
      ...(own ? { background: own } : {}),
    };
  });
  const oldTags = options.get("old")?.split(",").filter(Boolean) ?? [];
  const pool: OldSet[] = [];
  if (oldTags.length > 0) {
    const oldQuestions = new Map(
      (await loadQuestionSet(1)).set.questions.map((q) => [q.id, q.messages]),
    );
    const replies = [await Deno.readTextFile(options.get("old-replies")!)];
    for (const tag of oldTags) {
      const oldKey = JSON.parse(await read(tagDir(tag), "key.json"));
      pool.push(...oldSetsFrom({
        key: oldKey,
        records: JSON.parse(await read(tagDir(oldKey.from), "records.json")),
        questions: oldQuestions,
        replies,
      }));
    }
  }
  const drop = options.get("drop")?.split(",") ?? [];
  const seed = Number(options.get("seed"));
  const oldPerPart = Number(
    options.get("old-per-part") ?? (oldTags.length > 0 ? 2 : 0),
  );
  const { parts, sheets, key } = await buildSetSheets({
    questions,
    records,
    base,
    next,
    repeats: manifest.repeat,
    parts: Number(options.get("parts")),
    seed,
    old: pool,
    oldPerPart,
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
        format: "sets",
        from: options.get("from"),
        head: manifest.head,
        casesSha256: manifest.casesSha256,
        round: manifest.round,
        base,
        next,
        seed,
        drop,
        old: oldTags,
        oldPerPart,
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
      const groups = new Set(rows.map((k) => k.question)).size;
      const oldGroups = new Set(
        rows.filter((k) => k.old).map((k) => k.question),
      )
        .size;
      return `第 ${
        i + 1
      } 份（${sheet.code}）：${groups} 組、${rows.length} 張，其中混入 ${oldGroups} 組以前標過的`;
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
