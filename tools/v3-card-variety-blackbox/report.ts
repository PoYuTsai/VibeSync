// 把幾個 tag 的紀錄併成一份總表（不呼叫模型）：
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/report.ts <輸出 tag> <tag1> <tag2> ...
import { tagDir } from "./out_dir.ts";
import { summarize } from "./run.ts";

const [outTag, ...tags] = Deno.args;
if (!outTag || tags.length === 0) {
  console.error("usage: report.ts <輸出 tag> <tag1> <tag2> ...");
  Deno.exit(2);
}

// 每個 tag 都先換成 out/ 底下的位置；有一個不合格就在讀寫之前停下。
const outDir = tagDir(outTag);
const sources = tags.map((tag) => tagDir(tag));

const records = [];
let spent = 0;
let calls = 0;
for (const source of sources) {
  records.push(
    ...JSON.parse(
      await Deno.readTextFile(new URL("records.json", source)),
    ),
  );
  const manifest = JSON.parse(
    await Deno.readTextFile(new URL("manifest.json", source)),
  );
  spent += manifest.spentUsd ?? 0;
  calls += manifest.calls ?? 0;
}
await Deno.mkdir(outDir, { recursive: true });
await Deno.writeTextFile(
  new URL("summary.md", outDir),
  summarize(records, [], spent, calls),
);
console.log(`完成：out/${outTag}/summary.md`);
