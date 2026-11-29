// 原始碼守門：爆文庫只能被每日排程讀（規格 4A.9、D34）。
//
// 爆文是「路人貼文一律由模型生成」唯一的例外。為了不讓它變成生成失敗時的補位，
// practice-chat 裡除了 circle_schedule.ts（和測試）之外，誰都不能 import 它。

import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";

const DIR = new URL("./", import.meta.url);
const IMPORT_RE = /from\s+["']\.\/circle_viral_posts\.ts["']/;

Deno.test("circle_viral_posts.ts 只被 circle_schedule.ts 匯入", async () => {
  const importers: string[] = [];
  for await (const entry of Deno.readDir(DIR)) {
    if (
      !entry.isFile || !entry.name.endsWith(".ts") ||
      entry.name.endsWith("_test.ts")
    ) continue;
    const source = await Deno.readTextFile(new URL(entry.name, DIR));
    if (IMPORT_RE.test(source)) importers.push(entry.name);
  }
  assertEquals(importers.sort(), ["circle_schedule.ts"]);
});
