// 文字判斷的新舊版逐句比對（Eric 2026-12-12；#192 之後加的）。
//
// 用法：deno run --allow-read tools/ci/text-judge-diff/diff.ts <main 的 repo 根目錄> <head 的 repo 根目錄>（都給絕對路徑）
//
// 同一批句子，在 main 與 head 各跑一次「判斷玩家打的字」與「檢查 AI 輸出」的函式，列出結果有變的句子。
// 單元測試只看 head 自己對不對；這裡看的是「這張 PR 讓哪些句子的結果變了」，審查的人不用自己重跑。
//
// 有變的句子必須寫進 accepted.txt（head 那一份），一行一句，格式就是這支程式印出來的那一行。沒寫進去的
// 變化會讓這一步失敗：不是說變了就錯，而是每一個變化都要有人看過、決定接受。accepted.txt 裡過期的行
// （已經合併、main 與 head 不再不同）不會造成失敗，可以隨時清掉。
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

async function loadJudges(root: string): Promise<Judges> {
  const load = (path: string) => import(moduleUrl(root, path));
  const crude = await load("supabase/functions/_shared/crude_offense.ts");
  const guard = await load(
    "supabase/functions/practice-chat/visible_text_guard.ts",
  );
  return {
    "玩家輸入：熱度": (text) => crude.containsCrudeSexualOffense(text),
    "玩家輸入：羞辱": (text) => crude.containsCrudeInsult(text),
    "AI 輸出：可見文字守門": (text) => guard.hasL4UnsafeVisibleText(text),
  };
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

export function unaccepted(
  changes: readonly string[],
  acceptedFile: string,
): string[] {
  const accepted = new Set(
    acceptedFile.split("\n").map((line) => line.trim()).filter((line) =>
      line && !line.startsWith("#")
    ),
  );
  return changes.filter((change) => !accepted.has(change));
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
  const acceptedText = await Deno.readTextFile(
    new URL(moduleUrl(headRoot, `${here}/accepted.txt`)),
  );
  const missing = unaccepted(changes, acceptedText);

  console.log(`## 文字判斷：新舊版逐句比對`);
  console.log("");
  console.log(`比了 ${sentences.length} 句，結果有變的 ${changes.length} 句。`);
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
