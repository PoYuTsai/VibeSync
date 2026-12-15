import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { SENTENCES } from "./corpus.ts";
import {
  diffJudges,
  formatChange,
  JUDGE_SOURCES,
  loadJudges,
  unaccepted,
} from "./diff.ts";

/** 這份 repo 的根目錄（絕對路徑），跟 CI 傳給 diff.ts 的 head 一樣。 */
const HEAD_ROOT = new URL("../../../", import.meta.url).pathname;

const includes = (word: string) => (text: string) => text.includes(word);

Deno.test("結果有變的句子才列出來，兩個方向都列", () => {
  const changes = diffJudges(
    { "玩家輸入": includes("中出") },
    { "玩家輸入": includes("中出妳") },
    ["台中出發", "我想中出妳", "今天天氣很好"],
  );
  assertEquals(changes, ["玩家輸入 | 台中出發 | 算→不算"]);
  assertEquals(
    diffJudges({ a: includes("x") }, { a: includes("y") }, ["x", "y", "z"]),
    ["a | x | 算→不算", "a | y | 不算→算"],
  );
});

Deno.test("main 沒有的判斷不比（新加的函式沒有舊結果）", () => {
  assertEquals(diffJudges({}, { "新的": includes("a") }, ["a"]), []);
});

Deno.test("寫進 accepted 的變化不算漏；註解、空行、前後空白不影響；方向不同就不算同一行", () => {
  const change = formatChange("玩家輸入", "台中出發", true, false);
  assertEquals(unaccepted([change], `# 註解\n\n  ${change}  \n`), []);
  assertEquals(unaccepted([change], ""), [change]);
  assertEquals(
    unaccepted([change], formatChange("玩家輸入", "台中出發", false, true)),
    [change],
  );
});

Deno.test("base 的 accepted 已經有的行不算接受：同一個變化之後又出現要重新寫", () => {
  const change = formatChange("玩家輸入", "台中出發", true, false);
  assertEquals(unaccepted([change], change, change), [change]);
  assertEquals(unaccepted([change], change, "# 空的"), []);
});

Deno.test("head 列出的每一種判斷都讀得到：讀不到會被當成 main 還沒有，那一項就默默不比", async () => {
  const { judges, missing } = await loadJudges(HEAD_ROOT);
  // 讀不到時這一行會印出每一項的原因（例如少了權限時的 NotCapable）。
  assertEquals(missing, {});
  assertEquals(Object.keys(judges), JUDGE_SOURCES.map(([label]) => label));
});

Deno.test("讀不到的判斷記下原因：檔案不在的那一項就不比", async () => {
  const { judges, missing } = await loadJudges("/text-judge-diff-no-such-root");
  assertEquals(Object.keys(judges), []);
  assertEquals(Object.keys(missing), JUDGE_SOURCES.map(([label]) => label));
  for (const reason of Object.values(missing)) assert(reason.length > 0);
});

Deno.test("生活圈留言的兩項判斷：擋下（null）算，她那一項另外帶 { her: true }；跟函式本身比，詞表改了不用改這裡", async () => {
  const { judges } = await loadJudges(HEAD_ROOT);
  const comment = judges["AI 輸出：生活圈留言守門"];
  const her = judges["AI 輸出：她的公開回覆守門"];
  const { validateCircleCommentText } = await import(
    new URL(
      "supabase/functions/practice-chat/circle_draft.ts",
      `file://${HEAD_ROOT}`,
    ).href
  );
  for (const text of SENTENCES) {
    assertEquals(comment(text), validateCircleCommentText(text) === null, text);
    assertEquals(
      her(text),
      validateCircleCommentText(text, { her: true }) === null,
      text,
    );
  }
  // 句子庫裡要有兩邊結果不同的句子，才驗得到她那一項真的帶了 { her: true }。
  assert(
    SENTENCES.some((text) => comment(text) !== her(text)),
    "corpus.ts 裡沒有只擋她的公開回覆的句子，補一句",
  );
});
