// 文字判斷的新舊版逐句比對（Eric 2026-12-12；#192 之後加的）。
//
// 用法：deno run --allow-read tools/ci/text-judge-diff/diff.ts <main 的 repo 根目錄> <head 的 repo 根目錄>（都給絕對路徑）
//
// 同一批句子，在 main 與 head 各跑一次「判斷玩家打的字」與「檢查 AI 輸出」的函式，列出結果有變的句子。
// 單元測試只看 head 自己對不對；這裡看的是「這張 PR 讓哪些句子的結果變了」，審查的人不用自己重跑。
//
// 有變的句子必須寫進 accepted.txt（head 那一份），一行一句，格式就是這支程式印出來的那一行。沒寫進去的
// 變化會讓這一步失敗：不是說變了就錯，而是每一個變化都要有人看過、決定接受。只有這張 PR 新加的行才算
// 接受；base 已經有的行是以前的 PR 留下的，不會造成失敗、也不能放行新的變化，可以隨時清掉。
//
// 句子來源：head 的 `crude_offense_test_sentences.ts`（日常句子）加上 corpus.ts（直接對她講的、夾在句子裡
// 的、求助與轉述的）。要加句子就加在 corpus.ts。

/** repo 根目錄（絕對路徑）底下的檔案，轉成可以 import 的網址。 */
function moduleUrl(root: string, path: string): string {
  return new URL(path, `file://${root.replace(/\/+$/, "")}/`).href;
}

type Judge = (text: string) => boolean;

/** 函式不是「給一句字、回算不算」的樣子時（要多給參數、回的不是布林），用這個轉成 Judge。 */
type JudgeAdapter = (fn: (...args: unknown[]) => unknown) => Judge;

interface Judges {
  readonly [name: string]: Judge;
}

/** 讀得到的判斷，與讀不到的那幾項各自的原因。 */
export interface LoadedJudges {
  judges: Judges;
  missing: Readonly<Record<string, string>>;
}

/** 例外的第一行，太長就截斷；只放進摘要與測試的失敗訊息。 */
function errorReason(error: unknown): string {
  const text = error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
  const line = text.split("\n")[0];
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

/**
 * 檔案不在、或裡面沒有這個函式（base 還沒有的新判斷）就不比那一項，其他照比；讀不到時回原因。
 * head 這一份讀不到的話 diff_test.ts 會失敗並印出原因，不會默默少比一項。
 */
async function loadJudge(
  root: string,
  path: string,
  name: string,
  adapt?: JudgeAdapter,
): Promise<Judge | string> {
  let module: Record<string, unknown>;
  try {
    module = await import(moduleUrl(root, path));
  } catch (error) {
    return errorReason(error);
  }
  const judge = module[name];
  if (typeof judge !== "function") return `${path} 沒有 ${name}`;
  const fn = judge as (...args: unknown[]) => unknown;
  return adapt ? adapt(fn) : (text) => fn(text) as boolean;
}

/** [摘要裡的名字, 檔案, 函式名, 轉接（可省）]。 */
export const JUDGE_SOURCES: readonly (readonly [
  string,
  string,
  string,
  JudgeAdapter?,
])[] = [
  [
    "玩家輸入：熱度",
    "supabase/functions/_shared/crude_offense.ts",
    "containsCrudeSexualOffense",
  ],
  [
    "玩家輸入：羞辱",
    "supabase/functions/_shared/crude_offense.ts",
    "containsCrudeInsult",
  ],
  [
    "AI 輸出：可見文字守門",
    "supabase/functions/practice-chat/visible_text_guard.ts",
    "hasL4UnsafeVisibleText",
  ],
  // 生活圈留言（路人、城市帳號、她的回覆）整套守門：回通過的字或 null，擋下（null）算。
  [
    "AI 輸出：生活圈留言守門",
    "supabase/functions/practice-chat/circle_draft.ts",
    "validateCircleCommentText",
    (fn) => (text) => fn(text) === null,
  ],
  [
    "AI 輸出：她的公開回覆守門",
    "supabase/functions/practice-chat/circle_draft.ts",
    "validateCircleCommentText",
    (fn) => (text) => fn(text, { her: true }) === null,
  ],
];

export async function loadJudges(root: string): Promise<LoadedJudges> {
  const judges: Record<string, Judge> = {};
  const missing: Record<string, string> = {};
  for (const [label, path, name, adapt] of JUDGE_SOURCES) {
    const judge = await loadJudge(root, path, name, adapt);
    if (typeof judge === "string") missing[label] = judge;
    else judges[label] = judge;
  }
  return { judges, missing };
}

export function formatChange(
  judge: string,
  sentence: string,
  before: boolean,
  after: boolean,
): string {
  const word = (hit: boolean) => (hit ? "算" : "不算");
  return `${judge} | ${sentence} | ${word(before)}→${word(after)}`;
}

export function diffJudges(
  main: Judges,
  head: Judges,
  sentences: readonly string[],
): string[] {
  const changes: string[] = [];
  for (const name of Object.keys(head)) {
    const before = main[name];
    if (!before) continue;
    for (const sentence of sentences) {
      const was = before(sentence);
      const now = head[name](sentence);
      if (was !== now) changes.push(formatChange(name, sentence, was, now));
    }
  }
  return changes;
}

function acceptedLines(file: string): Set<string> {
  return new Set(
    file.split("\n").map((line) => line.trim()).filter((line) =>
      line && !line.startsWith("#")
    ),
  );
}

/**
 * 沒被接受的變化。只有**這張 PR 新加進 accepted.txt 的行**才算接受：base 那一份已經有的行是以前的
 * PR 接受的，不能拿來放行之後又出現的同一個變化（主審第 1 輪）。
 */
export function unaccepted(
  changes: readonly string[],
  headAcceptedFile: string,
  baseAcceptedFile = "",
): string[] {
  const inherited = acceptedLines(baseAcceptedFile);
  const accepted = acceptedLines(headAcceptedFile);
  return changes.filter((change) =>
    !accepted.has(change) || inherited.has(change)
  );
}

async function readTextOrEmpty(url: string): Promise<string> {
  try {
    return await Deno.readTextFile(new URL(url));
  } catch {
    return "";
  }
}

if (import.meta.main) {
  const [mainRoot, headRoot] = Deno.args;
  if (!mainRoot || !headRoot) {
    console.error("用法：diff.ts <main 的 repo 根目錄> <head 的 repo 根目錄>");
    Deno.exit(2);
  }
  const here = "tools/ci/text-judge-diff";
  const daily = await import(
    moduleUrl(
      headRoot,
      "supabase/functions/_shared/crude_offense_test_sentences.ts",
    )
  );
  const corpus = await import(
    moduleUrl(headRoot, `${here}/corpus.ts`)
  );
  const sentences = [
    ...new Set<string>([...daily.DAILY_SENTENCES, ...corpus.SENTENCES]),
  ];
  const main = await loadJudges(mainRoot);
  const head = await loadJudges(headRoot);
  const changes = diffJudges(main.judges, head.judges, sentences);
  const compared = Object.keys(head.judges).filter((name) => main.judges[name]);
  const skipped = JUDGE_SOURCES.map(([label]) => label)
    .filter((label) => !compared.includes(label))
    .map((label) =>
      head.missing[label]
        ? `${label}（head 讀不到：${head.missing[label]}）`
        : `${label}（main：${main.missing[label]}）`
    );
  const missing = unaccepted(
    changes,
    await readTextOrEmpty(moduleUrl(headRoot, `${here}/accepted.txt`)),
    await readTextOrEmpty(moduleUrl(mainRoot, `${here}/accepted.txt`)),
  );

  console.log(`## 文字判斷：新舊版逐句比對`);
  console.log("");
  console.log(
    `比了 ${sentences.length} 句，有 ${changes.length} 項判斷結果變了（同一句在不同判斷各算一項）。`,
  );
  console.log("");
  console.log(`比了這些判斷：${compared.join("、") || "（沒有）"}。`);
  if (skipped.length > 0) {
    console.log(`沒比（main 還沒有，或讀不到）：${skipped.join("、")}。`);
  }
  if (changes.length > 0) {
    console.log("");
    console.log("| 哪一種判斷 | 句子 | main→這張 PR |");
    console.log("| --- | --- | --- |");
    for (const change of changes) {
      console.log(`| ${change} |`);
    }
  }
  if (missing.length > 0) {
    console.log("");
    console.log(
      `**有 ${missing.length} 句的變化沒有寫進 \`${here}/accepted.txt\`。** 確認是要的，就把下面幾行原樣加進去：`,
    );
    console.log("");
    console.log("```");
    for (const line of missing) console.log(line);
    console.log("```");
    Deno.exit(1);
  }
}
