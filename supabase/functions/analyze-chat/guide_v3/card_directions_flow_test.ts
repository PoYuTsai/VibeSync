// 回覆卡的走向走完整條串流。沒開時鎖住的整份結果由 flag_matrix_test.ts 把關，這裡確認開著的行為。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleGuideV3Stream } from "./stream_flow.ts";
import {
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
  DIRECTIONS_CARDS_NOTE,
} from "./card_directions.ts";
import { flagMatrixCards, runFlagMatrix } from "./flag_matrix_harness.ts";

type Outcome = {
  events: { type: string; [key: string]: unknown }[];
  requests: Record<string, { system: string; user: string }>;
  markDone: Record<string, unknown>;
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

Deno.test("開關沒開：寫卡看不到接下來", async () => {
  const out = await run({});
  assertEquals(out.requests.write.user.includes("接下來："), false);
  assertEquals(out.requests.write.user.includes(DIRECTIONS_CARDS_NOTE), false);
});

Deno.test("開關開：第一張接住維持現況，其他接住都有接下來，切入點那句不見，說明拿到走向", async () => {
  const out = await run({ directions: true });
  const user = out.requests.write.user;
  const lines = user.split("\n").filter((l) => /^\d+\. 任務：接住/.test(l));
  assert(lines.length >= 2, user);
  assertEquals(lines[0].includes("接下來："), false, lines[0]);
  for (const line of lines.slice(1)) assert(line.includes("接下來："), line);
  // 這組她問他意見：不排兩個人（dir-r1）、不排停在這、問下去先答再問（dir-r2）。
  assertEquals(user.includes(DIRECTION_TEXT.兩個人), false);
  assertEquals(user.includes(DIRECTION_TEXT.停在這), false);
  assert(user.includes(DIRECTION_TEXT_ANSWER_FIRST), user);
  assertEquals(user.includes("切入點要跟前面同規格的卡不同"), false);
  assertEquals(user.includes(DIRECTIONS_CARDS_NOTE), false);
  assert(out.requests.explain.user.includes("這張往哪聊："));
  assert(cards(out).length >= 3);
  assert(JSON.stringify(out.markDone).includes('"directions":{"kinds"'));
});

Deno.test("標題那一句只在兩個開關都開時出現", async () => {
  const onlyNote = await run({ directionsNote: true });
  assertEquals(
    onlyNote.requests.write.user.includes(DIRECTIONS_CARDS_NOTE),
    false,
  );
  const both = await run({ directions: true, directionsNote: true });
  assert(both.requests.write.user.includes(DIRECTIONS_CARDS_NOTE));
});

Deno.test("走向的規格字抄進卡片就拿掉那張", async () => {
  const leaked = DIRECTION_TEXT.停在這;
  const out = await run({ directions: true }, {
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
