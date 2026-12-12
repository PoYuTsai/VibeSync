import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { diffJudges, formatChange, unaccepted } from "./diff.ts";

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
