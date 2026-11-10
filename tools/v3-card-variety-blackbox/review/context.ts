// 把每題最後 6 則對話寫成 out/cases_ctx.json，給 flagged.py 附上下文。不呼叫模型。
//   deno run --no-prompt --allow-read --allow-write=tools/v3-card-variety-blackbox/out tools/v3-card-variety-blackbox/review/context.ts
import { CORPUS } from "../../analyze-v2-blackbox/corpus.ts";
const targeted = JSON.parse(
  await Deno.readTextFile(new URL("../cases.json", import.meta.url)),
).cases as { id: string; messages: { isFromMe: boolean; content: string }[] }[];
const all: Record<string, string[]> = {};
for (const c of [...CORPUS, ...targeted]) {
  all[c.id] = c.messages.slice(-6).map((m) =>
    `${m.isFromMe ? "他" : "她"}：${m.content}`
  );
}
await Deno.writeTextFile(
  new URL("../out/cases_ctx.json", import.meta.url),
  JSON.stringify(all, null, 1),
);
console.log(Object.keys(all).length);
