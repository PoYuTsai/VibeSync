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

interface Judges {
  readonly [name: string]: Judge;
}

/** 檔案不在、或裡面沒有這個函式（base 還沒有的新判斷）就不比那一項，其他照比。 */
async function loadJudge(
  root: string,
  path: string,
  name: string,
): Promise<Judge | undefined> {
  try {
    const module = await import(moduleUrl(root, path));
    const judge = module[name];
    return typeof judge === "function" ? (text) => judge(text) : undefined;
  } catch {
    return undefined;
  }
}

const JUDGE_SOURCES: readonly (readonly [string, string, string])[] = [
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
];

async function loadJudges(root: string): Promise<Judges> {
  const judges: Record<string, Judge> = {};
  for (const [label, path, name] of JUDGE_SOURCES) {
    const judge = await loadJudge(root, path, name);
    if (judge) judges[label] = judge;
  }
  return judges;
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
  const changes = diffJudges(
    await loadJudges(mainRoot),
    await loadJudges(headRoot),
    sentences,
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
