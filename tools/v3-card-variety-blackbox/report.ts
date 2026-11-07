// 把幾個 tag 的紀錄併成一份總表（不呼叫模型）：
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/report.ts <輸出 tag> <tag1> <tag2> ...
import { summarize } from "./run.ts";

const OUT_ROOT = new URL("out/", import.meta.url);

const [outTag, ...tags] = Deno.args;
if (!outTag || tags.length === 0) {
  console.error("usage: report.ts <輸出 tag> <tag1> <tag2> ...");
  Deno.exit(2);
}

const records = [];
let spent = 0;
let calls = 0;
for (const tag of tags) {
  records.push(
    ...JSON.parse(
      await Deno.readTextFile(new URL(`${tag}/records.json`, OUT_ROOT)),
    ),
  );
  const manifest = JSON.parse(
    await Deno.readTextFile(new URL(`${tag}/manifest.json`, OUT_ROOT)),
  );
  spent += manifest.spentUsd ?? 0;
  calls += manifest.calls ?? 0;
}
const outDir = new URL(`${outTag}/`, OUT_ROOT);
await Deno.mkdir(outDir, { recursive: true });
await Deno.writeTextFile(
  new URL("summary.md", outDir),
  summarize(records, [], spent, calls),
);
console.log(`完成：out/${outTag}/summary.md`);
