// 回覆卡的走向走完整條串流。沒開時鎖住的整份結果由 flag_matrix_test.ts 把關，這裡確認開著的行為。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleGuideV3Stream } from "./stream_flow.ts";
import {
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
  DIRECTIONS_CARDS_NOTE,
} from "./card_directions.ts";
import {
  flagMatrixCards,
  flagMatrixReadText,
  runFlagMatrix,
} from "./flag_matrix_harness.ts";
import type { GuideV3PreviousRound } from "./previous_round.ts";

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

const traceOf = (o: Outcome) =>
  o.markDone.guideV3Trace as Record<string, unknown>;

/// 帶了上一輪的那次，存的紀錄改走不留字的白名單（previous_round.ts traceWithoutText）。
const PREVIOUS_ROUND: GuideV3PreviousRound = {
  decision: "send",
  light: "green",
  messages: [{ isFromMe: false, content: "今天要去聚餐" }],
};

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

Deno.test("帶了上一輪：存的紀錄不留字，走向那三個數字照樣在", async () => {
  const plain = traceOf(await run({ directions: true }));
  const withPrevious = traceOf(
    await run({ directions: true }, { previousRound: PREVIOUS_ROUND }),
  );
  assert(plain.directions !== undefined, JSON.stringify(plain));
  assertEquals(withPrevious.directions, plain.directions);
  assertEquals(plain.worthyLineCount, 3);
  assertEquals(withPrevious.worthyLineCount, 3);
  // 真的走了不留字那條：帶了上一輪的筆數，讀局面列的「哪幾則值得接」不留。
  assertEquals(withPrevious.previousRound, {
    messages: 1,
    chars: 6,
    judgment: false,
  });
  const tags = (t: Record<string, unknown>) =>
    t.tags as Record<string, unknown>;
  assertEquals("worthyLines" in tags(plain), true);
  assertEquals("worthyLines" in tags(withPrevious), false);
});

// 這段對話她傳了五則，有字的是第 1、4、5 則（另外兩則是照片與貼圖），讀局面回的球數也是 3。
const readWithBalls = (combo: Record<string, boolean>, balls: number) =>
  JSON.stringify({
    ...JSON.parse(flagMatrixReadText({ ...PRODUCTION, ...combo })),
    worthyBallCount: balls,
  });

const specCount = (o: Outcome) => (traceOf(o).specs as unknown[]).length;

Deno.test("開關開：存的紀錄多一個程式算的句數，讀局面回的球數照留；沒開沒有這個 key", async () => {
  const on = traceOf(await run({ directions: true }));
  assertEquals(on.worthyLineCount, 3);
  assertEquals((on.tags as Record<string, unknown>).worthyBallCount, 3);
  assertEquals("worthyLineCount" in traceOf(await run({})), false);
});

Deno.test("讀局面回的球數跟它列的句子對不上：開著時張數照句子算，寫卡拿到的規格一字不差；沒開照舊看球數", async () => {
  const on = { directions: true };
  const same = await run(on);
  const fewer = await run(on, { readText: readWithBalls(on, 1) });
  assertEquals(fewer.requests.write.user, same.requests.write.user);
  assertEquals(traceOf(fewer).specs, traceOf(same).specs);
  assertEquals(traceOf(fewer).worthyLineCount, 3);
  assertEquals(
    (traceOf(fewer).tags as Record<string, unknown>).worthyBallCount,
    1,
  );
  // 沒開：球數 3 是 5 張、球數 1 是 4 張（今天的排法）。
  assertEquals(specCount(await run({})), 5);
  assertEquals(specCount(await run({}, { readText: readWithBalls({}, 1) })), 4);
});
