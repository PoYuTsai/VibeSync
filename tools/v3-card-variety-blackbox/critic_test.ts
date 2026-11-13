import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  CRITIC_MODELS,
  CRITIC_REPEAT,
  CRITIC_SYSTEM_V0,
  CRITIC_V1_EXTRA,
  CRITIC_VERSIONS,
  type CriticRecord,
  criticRequestBody,
  criticSystem,
  criticUserPrompt,
  estimateCritic,
  flagged,
  formatScore,
  type LabeledItem,
  parseCriticOptions,
  parseVerdict,
  planCalls,
  scoreCritic,
} from "./critic.ts";

const labels = JSON.parse(
  await Deno.readTextFile(new URL("critic_labels.json", import.meta.url)),
) as { items: LabeledItem[] };

Deno.test("題庫：43 張，對齊題 13 句（勾 12、沒勾 1）加驗收 b 組 30 張（打勾 17、普通 5、尷尬 8）；id 不重複、每張都有對話與回覆", () => {
  const items = labels.items;
  assertEquals(items.length, 43);
  const count = (source: string, label: string) =>
    items.filter((i) => i.source === source && i.label === label).length;
  assertEquals(
    [
      count("align", "打勾"),
      count("align", "沒勾"),
      count("acc-b", "打勾"),
      count("acc-b", "普通"),
      count("acc-b", "尷尬"),
    ],
    [12, 1, 17, 5, 8],
  );
  assertEquals(new Set(items.map((i) => i.id)).size, 43);
  for (const item of items) {
    assert(item.messages.length > 0 && item.reply.length > 0, item.id);
    assertEquals(item.messages.at(-1)?.isFromMe, false, item.id);
  }
});

Deno.test("找問題的提示詞：v0 不含 b 組歸納的兩條，v1 只多那兩條；兩版都不含題庫裡任何一句回覆（不能把答案寫進提示詞）", () => {
  assertEquals(criticSystem("v0"), CRITIC_SYSTEM_V0);
  const v1 = criticSystem("v1");
  for (const extra of CRITIC_V1_EXTRA) {
    assert(v1.includes(extra));
    assertEquals(CRITIC_SYSTEM_V0.includes(extra), false);
  }
  assertEquals(
    v1.replace(`\n${CRITIC_V1_EXTRA.join("\n")}`, ""),
    CRITIC_SYSTEM_V0,
  );
  // v1 的兩條排在第 11 條之後、「怎麼看」之前。
  assert(v1.indexOf("12. ") > v1.indexOf("11. "));
  assert(v1.indexOf("13. ") < v1.indexOf("## 怎麼看"));
  for (const item of labels.items) {
    for (const line of item.reply) {
      assertEquals(v1.includes(line), false, item.id);
    }
  }
});

Deno.test("找問題看得到的只有對話、回覆與編細節的備註；標記與卡的種類不給它看", () => {
  const item = labels.items.find((i) => i.id === "acc-b-14")!;
  assertEquals(item.label, "尷尬");
  const prompt = criticUserPrompt(item);
  assert(prompt.startsWith("## 對話\n她：欸我發現一件事\n他：什麼\n"));
  assert(prompt.includes(`## 他打算傳的回覆（一行一則）\n${item.reply[0]}`));
  assert(prompt.includes("這句有 AI 編的細節"));
  for (const hidden of ["尷尬", "打勾", "幽默調皮", item.kind ?? "x"]) {
    assertEquals(prompt.includes(hidden), false, hidden);
  }
  const plain = criticUserPrompt({
    messages: [{ isFromMe: false, content: "嗨" }],
    reply: ["一", "二"],
    hasInventedDetail: false,
  });
  assertEquals(
    plain,
    "## 對話\n她：嗨\n\n## 他打算傳的回覆（一行一則）\n一\n二",
  );
});

Deno.test("請求：兩個模型各照自己的參數（Sonnet 5.5 開思考要多給 token），都要求固定格式的輸出", () => {
  const item = labels.items[0];
  const haiku = criticRequestBody("claude-haiku-5-5", "v0", item);
  const sonnet = criticRequestBody("claude-sonnet-5-5", "v0", item);
  assertEquals(haiku.model, "claude-haiku-5-5");
  assertEquals(haiku.max_tokens, 200);
  assertEquals("thinking" in haiku, false);
  assertEquals(sonnet.max_tokens, 4200);
  assertEquals(sonnet.thinking, { type: "adaptive", display: "omitted" });
  for (const body of [haiku, sonnet]) {
    const format = (body.output_config as { format?: { type?: string } })
      .format;
    assertEquals(format?.type, "json_schema");
    assertEquals(
      (body.system as { text: string }[])[0].text,
      CRITIC_SYSTEM_V0,
    );
  }
});

Deno.test("解析：只收三種判斷；兩次都判尷尬才算抓到", () => {
  assertEquals(parseVerdict('{"verdict":"尷尬","problem":"硬湊笑點"}'), {
    verdict: "尷尬",
    problem: "硬湊笑點",
  });
  assertEquals(parseVerdict('{"verdict":"會傳"}'), {
    verdict: "會傳",
    problem: "",
  });
  assertEquals(parseVerdict('{"verdict":"不錯"}'), null);
  assertEquals(parseVerdict("不是 JSON"), null);
  assert(flagged({ verdicts: ["尷尬", "尷尬"] }));
  assertEquals(flagged({ verdicts: ["尷尬", "普通"] }), false);
  assertEquals(flagged({ verdicts: ["尷尬", null] }), false);
  assertEquals(flagged({ verdicts: [] }), false);
});

function record(
  itemId: string,
  verdicts: CriticRecord["verdicts"],
): CriticRecord {
  return {
    itemId,
    model: "claude-haiku-5-5",
    version: "v0",
    verdicts,
    problems: [],
  };
}

Deno.test("算分：尷尬抓到幾張、打勾的誤殺幾張；標準是抓到 6 張以上、誤殺不超過 2 張，而且每張都有完整兩次判斷", () => {
  const items = labels.items;
  const awkward = items.filter((i) => i.label === "尷尬").map((i) => i.id);
  const sendable = items.filter((i) =>
    i.source === "acc-b" && i.label === "打勾"
  ).map((i) => i.id);
  const all = (flaggedIds: readonly string[]) =>
    items.map((i) =>
      record(
        i.id,
        flaggedIds.includes(i.id) ? ["尷尬", "尷尬"] : ["會傳", "會傳"],
      )
    );
  // 抓到 6 張、誤殺 2 張：剛好過。
  const ok = scoreCritic(
    items,
    all([
      ...awkward.slice(0, 6),
      ...sendable.slice(0, 2),
    ]),
  );
  assertEquals(ok.awkwardCaught.length, 6);
  assertEquals(ok.awkwardMissed, awkward.slice(6));
  assertEquals(ok.sendableFlagged, sendable.slice(0, 2));
  assertEquals(ok.passes, true);
  // 只抓到 5 張，或誤殺 3 張：不過。
  assertEquals(scoreCritic(items, all(awkward.slice(0, 5))).passes, false);
  assertEquals(
    scoreCritic(items, all([...awkward, ...sendable.slice(0, 3)])).passes,
    false,
  );
  // 有一張只判了一次：就算其他都對也不算過，並列出是哪一張。
  const partial = all(awkward).map((r) =>
    r.itemId === "align-01" ? record("align-01", ["會傳"]) : r
  );
  const incomplete = scoreCritic(items, partial);
  assertEquals(incomplete.incomplete, ["align-01"]);
  assertEquals(incomplete.passes, false);
  // 對齊題：打勾的被判尷尬、沒勾的那句被判尷尬，分開列。
  const align = scoreCritic(items, all(["align-03", "align-05"]));
  assertEquals(align.alignUntickedFlagged, ["align-03"]);
  assertEquals(align.alignSendableFlagged, ["align-05"]);
  const text = formatScore("claude-haiku-5-5", "v0", ok, {
    awkward: 8,
    sendable: 17,
    plain: 5,
  });
  assert(text.includes("b 組尷尬 8 張抓到 6"));
  assert(
    text.includes("照事先講好的標準（抓到 6 張以上、誤殺不超過 2 張）：過"),
  );
  assert(
    formatScore("claude-haiku-5-5", "v1", ok, {
      awkward: 8,
      sendable: 17,
      plain: 5,
    }).includes("只當上限"),
  );
});

Deno.test("跑法與付費閘：43 張 × 2 個模型 × 2 版 × 2 次；真跑少一個旗標就拒絕；tag 只能是 out/ 底下一層", () => {
  const calls = planCalls(labels.items);
  assertEquals(
    calls.length,
    43 * CRITIC_MODELS.length * CRITIC_VERSIONS.length * CRITIC_REPEAT,
  );
  const estimate = estimateCritic(calls);
  assert(estimate.typicalUsd > 0 && estimate.typicalUsd < 5);
  assert(estimate.upperBoundUsd >= estimate.typicalUsd);
  assert(estimate.suggestedBudgetUsd >= 1);
  assertEquals(parseCriticOptions(["--tag=x"]).run, false);
  assertThrows(() => parseCriticOptions([]));
  assertThrows(() => parseCriticOptions(["--tag=../x"]));
  assertThrows(() => parseCriticOptions(["--tag=x", "--run"]));
  assertThrows(() =>
    parseCriticOptions(["--tag=x", "--run", "--confirm-paid", "--max-calls=10"])
  );
  assertThrows(() => parseCriticOptions(["--tag=x", "--models=all"]));
  assertEquals(
    parseCriticOptions([
      "--tag=x",
      "--run",
      "--confirm-paid",
      "--max-calls=10",
      "--budget-usd=2",
    ]),
    { tag: "x", run: true, maxCalls: 10, budgetUsd: 2 },
  );
});
