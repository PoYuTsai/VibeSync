// 逐張打勾表（Bruce 2026-11-13 對齊題第 4 題 B）：只看新版，每個情境列出對話和那一組卡，卡片從 1 連號到最後一張。
// 表裡不寫哪一版、哪一種卡，也不放任何數字。不呼叫模型。對照表（哪個編號是哪個情境的第幾張、任務與接法）分開存，不進打勾表。
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/tick_sheet.ts <tag> [臂，預設 directions_v2] [第幾次，預設 1]
// 輸出 out/<tag>/tick-sheet.md 與 tick-key.json。
//
// 過關的算法（Bruce 選 B）：一組至少 2 張他會直接傳，而且沒有任何一張讓人尷尬；8 組裡 7 組過關就開給測試帳號。
// 他回來的格式是「打勾 1 2 5…」加「尷尬 7…」，用 tickVerdict 對回每一組。
import { tagDir } from "./out_dir.ts";

type Msg = { readonly isFromMe: boolean; readonly content: string };

export interface TickCase {
  readonly id: string;
  readonly messages: readonly Msg[];
}

export interface TickRecord {
  readonly caseId: string;
  readonly arm?: string;
  readonly repeat: number;
  readonly decision?: string;
  readonly cards: readonly {
    readonly slot: number;
    readonly messages: readonly string[];
    readonly hasInventedDetail?: boolean;
  }[];
  readonly specs?: readonly {
    readonly task?: string;
    readonly direction?: string;
    readonly method?: string;
  }[];
}

export interface TickKeyRow {
  /// 打勾表上的編號（整張表連號）。
  readonly n: number;
  /// 第幾組（1 起算）。
  readonly set: number;
  readonly caseId: string;
  readonly slot: number;
  readonly task: string | null;
  readonly direction: string | null;
  readonly method: string | null;
  readonly messages: number;
}

/// App 上編出來的細節會提醒用戶改；打勾表照實註明，免得被當成 AI 亂編。
export const INVENTED_NOTE = "（這張有 AI 編的細節，App 會提醒用戶改成自己的）";

export function tickSheet(
  cases: readonly TickCase[],
  records: readonly TickRecord[],
  arm: string,
  repeat = 1,
): { readonly markdown: string; readonly key: TickKeyRow[] } {
  const lines: string[] = [];
  const key: TickKeyRow[] = [];
  let n = 0;
  cases.forEach((c, i) => {
    const record = records.find((r) =>
      r.caseId === c.id && r.repeat === repeat &&
      (r.arm === undefined || r.arm === arm)
    );
    if (!record) throw new Error(`缺 ${c.id}（${arm} 第 ${repeat} 次）`);
    if (record.cards.length === 0) throw new Error(`${c.id} 沒有卡`);
    lines.push(`**第 ${i + 1} 組**`, "");
    for (const m of c.messages) {
      lines.push(`- ${m.isFromMe ? "他" : "她"}：${m.content}`);
    }
    lines.push("");
    for (const card of record.cards) {
      n++;
      const spec = record.specs?.[card.slot - 1];
      key.push({
        n,
        set: i + 1,
        caseId: c.id,
        slot: card.slot,
        task: spec?.task ?? null,
        direction: spec?.direction ?? null,
        method: spec?.method ?? null,
        messages: card.messages.length,
      });
      lines.push(
        `(${n}) ${card.messages.join(" ／ ")}${
          card.hasInventedDetail === true ? INVENTED_NOTE : ""
        }`,
      );
    }
    lines.push("");
  });
  return { markdown: lines.join("\n"), key };
}

export interface TickVerdict {
  readonly sets: readonly {
    readonly set: number;
    readonly caseId: string;
    readonly cards: number;
    readonly sendable: number;
    readonly awkward: number;
    readonly pass: boolean;
  }[];
  readonly passed: number;
  /// 8 組裡 7 組（或同樣的比例）過關。
  readonly accepted: boolean;
}

/// ticked＝他會直接傳的編號，awkward＝讓人尷尬的編號。同一張不能兩邊都有；編號要在表裡。
export function tickVerdict(
  key: readonly TickKeyRow[],
  ticked: readonly number[],
  awkward: readonly number[],
): TickVerdict {
  const known = new Set(key.map((row) => row.n));
  for (const n of [...ticked, ...awkward]) {
    if (!known.has(n)) throw new Error(`打勾表沒有 (${n})`);
  }
  const both = ticked.filter((n) => awkward.includes(n));
  if (both.length > 0) {
    throw new Error(`同一張又打勾又尷尬：${both.join("、")}`);
  }
  const setIds = [...new Set(key.map((row) => row.set))].sort((a, b) => a - b);
  const sets = setIds.map((set) => {
    const rows = key.filter((row) => row.set === set);
    const sendable = rows.filter((row) => ticked.includes(row.n)).length;
    const bad = rows.filter((row) => awkward.includes(row.n)).length;
    return {
      set,
      caseId: rows[0].caseId,
      cards: rows.length,
      sendable,
      awkward: bad,
      pass: sendable >= 2 && bad === 0,
    };
  });
  const passed = sets.filter((s) => s.pass).length;
  return { sets, passed, accepted: passed * 8 >= sets.length * 7 };
}

if (import.meta.main) {
  const [tag, arm = "directions_v2", repeatArg = "1"] = Deno.args;
  if (!tag) {
    console.error("usage: tick_sheet.ts <tag> [臂] [第幾次]");
    Deno.exit(2);
  }
  const repeat = Number(repeatArg);
  if (!Number.isInteger(repeat) || repeat < 1) {
    throw new Error(`第幾次要是正整數，收到 ${repeatArg}`);
  }
  const dir = tagDir(tag);
  const records: TickRecord[] = JSON.parse(
    await Deno.readTextFile(new URL("records.json", dir)),
  );
  const manifest: { cases: string[] } = JSON.parse(
    await Deno.readTextFile(new URL("manifest.json", dir)),
  );
  const here = (name: string) => new URL(name, import.meta.url);
  const { CORPUS } = await import("../analyze-v2-blackbox/corpus.ts");
  const targeted = JSON.parse(await Deno.readTextFile(here("cases.json")))
    .cases as TickCase[];
  const acceptance = Object.values(
    JSON.parse(await Deno.readTextFile(here("acceptance.json"))).sets as Record<
      string,
      TickCase[]
    >,
  ).flat();
  // 照這次跑的順序列（manifest 的 cases）。
  const cases = manifest.cases.map((id): TickCase => {
    const messages = acceptance.find((c) => c.id === id)?.messages ??
      targeted.find((c) => c.id === id)?.messages ??
      CORPUS.find((c) => c.id === id)?.messages;
    if (!messages) throw new Error(`找不到 ${id}`);
    return { id, messages };
  });
  const { markdown, key } = tickSheet(cases, records, arm, repeat);
  await Deno.writeTextFile(new URL("tick-sheet.md", dir), markdown);
  await Deno.writeTextFile(
    new URL("tick-key.json", dir),
    JSON.stringify({ tag, arm, repeat, key }, null, 1),
  );
  console.log(
    `完成：out/${tag}/tick-sheet.md（${cases.length} 組、${key.length} 張）`,
  );
}
