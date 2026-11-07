// 回覆卡差異化走完整條串流：開關開時寫卡看到往哪聊、抄進卡片會被拿掉；沒開時鎖住的
// 整份結果由 flag_matrix_test.ts 把關，這裡只確認開著的行為。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleGuideV3Stream } from "./stream_flow.ts";
import { CARD_ROUTE_TEXT } from "./card_routes.ts";
import { flagMatrixCards, runFlagMatrix } from "./flag_matrix_harness.ts";

type Outcome = {
  events: { type: string; [key: string]: unknown }[];
  requests: Record<string, { system: string; user: string }>;
  markDone: { final_result_json?: { guideV3Trace?: { specs?: unknown[] } } };
};

const PRODUCTION = {
  twoStage: true,
  relation: true,
  typingStyle: true,
  shortPraise: true,
  tensionStyle: true,
  phraseTidy: true,
  sweetShort: true,
  noIou: true,
  writerTrim: true,
};

const run = async (
  combo: Record<string, boolean>,
  options: Record<string, unknown> = {},
) =>
  await runFlagMatrix(
    handleGuideV3Stream,
    { ...PRODUCTION, ...combo },
    options,
  ) as unknown as Outcome;

const cards = (o: Outcome) =>
  o.events.filter((e) => e.type === "analysis.card");

Deno.test("開關沒開：寫卡看不到往哪聊", async () => {
  const out = await run({});
  for (const text of Object.values(CARD_ROUTE_TEXT)) {
    assertEquals(out.requests.write.user.includes(text), false);
  }
});

Deno.test("開關開：寫卡看到往哪聊，切入點那句不見了", async () => {
  const out = await run({ cardRoutes: true });
  const user = out.requests.write.user;
  assert(
    Object.values(CARD_ROUTE_TEXT).some((text) => user.includes(text)),
    user,
  );
  assertEquals(user.includes("切入點要跟前面同規格的卡不同"), false);
  assert(cards(out).length >= 3);
});

Deno.test("往哪聊的句子抄進卡片就拿掉那張", async () => {
  const leaked = CARD_ROUTE_TEXT.短短接;
  const out = await run({ cardRoutes: true }, {
    writeParts: (user: string) => {
      const [first, ...rest] = flagMatrixCards(user);
      return [
        first,
        JSON.stringify({
          card: 2,
          messages: [leaked],
          hasInventedDetail: false,
        }) + "\n",
        ...rest.slice(1),
      ];
    },
  });
  const texts = cards(out).flatMap((c) => c.messages as string[]);
  assertEquals(texts.some((t) => t.includes(leaked)), false);
});

Deno.test("單一口吻：寫卡除了帶張力都照他", async () => {
  const out = await run({ cardRoutes: true, oneVoice: true });
  const lines = out.requests.write.user.split("\n").filter((l) =>
    /^\d+\. 任務：/.test(l)
  );
  assert(lines.length >= 3);
  for (const line of lines) {
    assertEquals(
      line.includes("口吻：預設"),
      line.includes("任務：帶張力"),
      line,
    );
  }
});
