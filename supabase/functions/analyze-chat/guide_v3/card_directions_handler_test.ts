// 回覆卡的走向（開關 ANALYZE_GUIDE_V3_DIRECTIONS、ANALYZE_GUIDE_V3_DIRECTIONS_NOTE；Bruce 2026-11-09〈對話分析回覆卡
// 統整報告〉第 6 節，規格 docs/plans/2026-11-09-reply-card-directions-spec.md）從正式入口走（guide_v3/v3_stream_harness.ts：
// 假 Supabase、假模型）：env 每次請求設定。開著時第二張起的接住卡多一段「接下來」、說明步驟多一段「這張往哪聊」、存的紀錄多
// 走向的三個數字與程式算的句數；讀局面的請求、寫卡的系統提示詞、第一張接住、推進與帶張力的規格、扣費都不變。沒設、off、
// test 但不是測試帳號、打錯、兩段式沒開時一字不變；標題那一句不能單獨開。對話全部新寫，事件照種類找。
//
// 寫卡的 streaming_fallback.ts 一載入就存下 fetch：轉接器要放第一個 import，入口模組也要在 env 裝好
// 之後才動態載入（STREAM_ANALYZE_ENABLED 是載入時讀的常數）。
import "../test_fetch_dispatcher.ts";
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { BILLING_PROTOCOL_VERSION } from "../billing.ts";
import { ANALYSIS_CONTRACT_VERSION_V3 } from "../no_send_decision.ts";
import { TEST_EMAILS } from "../../_shared/quota.ts";
import {
  DIRECTION_LABEL,
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
  DIRECTIONS_CARDS_NOTE,
} from "./card_directions.ts";
import {
  fakeExplainResponse,
  fakeReadResponse,
  fakeWriteResponse,
  runGuideV3StreamThroughHandler,
  type V3HarnessOutcome,
  v3HarnessStage,
} from "./v3_stream_harness.ts";

const IMPORT_ENV: Record<string, string> = {
  SUPABASE_URL: "http://supabase.test",
  SUPABASE_SERVICE_ROLE_KEY: "fake-service-key",
  CLAUDE_API_KEY: "fake-claude-key",
  STREAM_ANALYZE_ENABLED: "true",
};
const savedEnv = Object.keys(IMPORT_ENV).map((k) => [k, Deno.env.get(k)]);
for (const [k, v] of Object.entries(IMPORT_ENV)) Deno.env.set(k, v);
const { createAnalyzeChatHandler } = await import("../index.ts");
for (const [k, v] of savedEnv) {
  if (v === undefined) Deno.env.delete(k!);
  else Deno.env.set(k!, v);
}

/// 還沒交往：她分享週末去捏陶，杯子歪了但她喜歡，還被老師誇（句子全新）。她這一輪兩則都有字，沒有問他。他傳過兩則。
const SHARE_MESSAGES = [
  { isFromMe: true, content: "週末有出門嗎" },
  { isFromMe: false, content: "有啊 跟朋友去陶藝教室捏杯子" },
  { isFromMe: true, content: "捏得怎麼樣" },
  { isFromMe: false, content: "歪到不行 但我自己很喜歡" },
  { isFromMe: false, content: "老師還誇我手很穩" },
];

/// 讀局面：她在分享生活，綠燈、高意願，兩則都值得接。
const SHARE_READ = {
  light: "green",
  herMove: "生活",
  herMoodBad: false,
  drunkOrLateNight: false,
  inviteReadiness: "沒機會",
  cancelHasAlternative: false,
  retreating: false,
  declinedOrBoundary: false,
  explicitRejection: false,
  blocked: false,
  risk: false,
  selfHarmSignal: false,
  minorSignal: false,
  needsHisFacts: false,
  identityQuestion: false,
  hisStatedFacts: [],
  hasHisVoiceSample: true,
  replyWillingness: "high",
  worthyBallCount: 2,
  herTurnsPerfunctory: [],
  matchedEntries: [],
  readForUser: "她在分享捏陶的成果，杯子歪了但她很喜歡，還被老師誇。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [
    { line: 1, label: "杯子歪但她喜歡", kind: "其他" },
    { line: 2, label: "老師誇她手穩", kind: "情感" },
  ],
};

/// 還沒交往：他說想學游泳，她也想學，接著問他怕不怕水、也問他早班還是晚班好（句子全新）。他傳過兩則。
const ASK_MESSAGES = [
  { isFromMe: true, content: "我下個月想去學游泳" },
  { isFromMe: false, content: "真的假的 我也一直想學" },
  { isFromMe: true, content: "那一起報名" },
  { isFromMe: false, content: "先說 你會怕水嗎" },
  { isFromMe: false, content: "你覺得早上的班好還是晚上的" },
];

/// 讀局面：她問他意見（標到 B21），兩則都是在問他。
const ASK_READ = {
  ...SHARE_READ,
  herMove: "問他意見",
  matchedEntries: ["B21"],
  readForUser: "她也想學游泳，問你怕不怕水，也問你早班還是晚班好。",
  worthyLines: [
    { line: 1, label: "問他怕不怕水", kind: "問他" },
    { line: 2, label: "問早班還是晚班", kind: "問他" },
  ],
};

const ON = { ANALYZE_GUIDE_V3_DIRECTIONS: "on" };
const BOTH_ON = { ...ON, ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: "on" };

type Rec = Record<string, unknown>;

function userText(body: Rec): string {
  return (body.messages as { content: string }[])[0].content;
}

function systemOf(body: Rec): string {
  return typeof body.system === "string"
    ? body.system
    : (body.system as { text?: string }[]).map((b) => b.text ?? "").join("");
}

function analyze(args: {
  readonly env: Record<string, string | undefined>;
  readonly messages?: readonly { isFromMe: boolean; content: string }[];
  readonly read?: Rec;
  readonly email?: string;
  /// 假寫卡第幾張要寫的字（沒給照預設）：測哨兵。
  readonly cardText?: (card: number) => string | undefined;
}): Promise<V3HarnessOutcome> {
  return runGuideV3StreamThroughHandler({
    createHandler: createAnalyzeChatHandler,
    body: {
      responseMode: "stream",
      messages: args.messages ?? SHARE_MESSAGES,
      billingProtocolVersion: BILLING_PROTOCOL_VERSION,
      analysisContractVersion: ANALYSIS_CONTRACT_VERSION_V3,
    },
    ...(args.email ? { email: args.email } : {}),
    env: {
      ANALYZE_GUIDE_V3: "on",
      ANALYZE_GUIDE_V3_MEMORY: undefined,
      ANALYZE_GUIDE_V3_PREV_ROUND: undefined,
      ANALYZE_GUIDE_V3_RELATION: undefined,
      ANALYZE_GUIDE_V3_TWO_STAGE: "on",
      ANALYZE_GUIDE_V3_TYPING_STYLE: undefined,
      ANALYZE_GUIDE_V3_SHORT_PRAISE: undefined,
      ANALYZE_GUIDE_V3_TENSION_STYLE: undefined,
      ANALYZE_GUIDE_V3_PHRASE_TIDY: undefined,
      ANALYZE_GUIDE_V3_SWEET_SHORT: undefined,
      ANALYZE_GUIDE_V3_NO_IOU: undefined,
      ANALYZE_GUIDE_V3_WRITER_TRIM: undefined,
      ANALYZE_GUIDE_V3_DIRECTIONS: undefined,
      ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: undefined,
      ...args.env,
    },
    model: (body) => {
      switch (v3HarnessStage(body)) {
        case "write": {
          const n = Number(userText(body).match(/一共 (\d+) 張/)?.[1] ?? 0);
          return Promise.resolve(fakeWriteResponse(
            Array.from({ length: n }, (_, i) =>
              JSON.stringify({
                card: i + 1,
                messages: [args.cardText?.(i + 1) ?? `好欸 第 ${i + 1} 張`],
                hasInventedDetail: false,
              })),
          ));
        }
        case "explain": {
          const slots = [...userText(body).matchAll(/### 第 (\d+) 張/g)].map((
            m,
          ) => Number(m[1]));
          return Promise.resolve(
            fakeExplainResponse(
              slots.map((card) => ({ card, text: `第 ${card} 張的道理。` })),
            ),
          );
        }
        default:
          return Promise.resolve(fakeReadResponse(args.read ?? SHARE_READ));
      }
    },
  });
}

const bodyOf = (out: V3HarnessOutcome, stage: string) =>
  out.modelBodies.find((b) => v3HarnessStage(b) === stage);
const traceOf = (out: V3HarnessOutcome) =>
  out.finalResult?.guideV3Trace as {
    directions?: { kinds: number; dropped: number; repeated: number };
    worthyLineCount?: number;
    tags: { worthyBallCount: number };
    specs: { task: string; direction?: string }[];
    removed: { slot: number; reason: string }[];
  };
const specLines = (write: string) =>
  write.split("\n").filter((l) => /^\d\. 任務：/.test(l));
const planned = (out: V3HarnessOutcome) =>
  (out.events.find((e) => e.type === "analysis.read")!.plannedCards as {
    task: string;
  }[]).map((p) => p.task);
const cardsOf = (out: V3HarnessOutcome) =>
  out.events.filter((e) => e.type === "analysis.card");
/// 走向開著時，有排走向的卡多帶 direction 代碼（#128 規格 2.4）；拿掉它再跟沒開的比。
const withoutDirection = (card: Record<string, unknown>) => {
  const { direction: _direction, ...rest } = card;
  return rest;
};
const chargeOf = (out: V3HarnessOutcome) =>
  out.rpcs.filter((r) => r.fn === "charge_stream_analysis_run_v3").map((r) =>
    r.args
  );
const writeUser = (out: V3HarnessOutcome) => userText(bodyOf(out, "write")!);
const explainUser = (out: V3HarnessOutcome) =>
  userText(bodyOf(out, "explain")!);
const sameBody = (a: V3HarnessOutcome, b: V3HarnessOutcome, stage: string) =>
  JSON.stringify(bodyOf(a, stage)) === JSON.stringify(bodyOf(b, stage));
/// 沒開的樣子：寫卡看不到「接下來」與標題那一句，說明看不到「這張往哪聊」，存的紀錄沒有走向與句數這兩個 key。
function assertNoDirections(out: V3HarnessOutcome, label = "") {
  assertEquals(writeUser(out).includes("接下來："), false, label);
  assertEquals(writeUser(out).includes(DIRECTIONS_CARDS_NOTE), false, label);
  const explain = bodyOf(out, "explain");
  if (explain) {
    assertEquals(userText(explain).includes("這張往哪聊："), false, label);
  }
  assertEquals("directions" in traceOf(out), false, label);
  assertEquals("worthyLineCount" in traceOf(out), false, label);
  assertEquals(traceOf(out).specs.some((s) => "direction" in s), false, label);
}

Deno.test("從正式入口：ANALYZE_GUIDE_V3_DIRECTIONS=on、她在分享：讀局面的請求與寫卡的系統提示詞一字不差；推進、第一張接住、帶張力的規格不變，後面兩張接住各多一段接下來（順著她問、短短接一下）；說明拿到白話的走向；紀錄多走向的數字與句數；卡、判讀、扣費都一樣", async () => {
  const on = await analyze({ env: ON });
  const off = await analyze({ env: {} });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assertNoDirections(off);
  assert(sameBody(on, off, "read"));
  assertEquals(
    systemOf(bodyOf(on, "write")!),
    systemOf(bodyOf(off, "write")!),
  );
  // 張數與每張的任務一樣：推進、接住、帶張力、接住、接住。
  assertEquals(planned(on), ["push", "accept", "tension", "accept", "accept"]);
  assertEquals(planned(on), planned(off));
  const onLines = specLines(writeUser(on));
  const offLines = specLines(writeUser(off));
  assertEquals(onLines.length, 5);
  // 前三張（推進、第一張接住、帶張力）一字不差：第一張接住維持現況、不給走向。
  assertEquals(onLines.slice(0, 3), offLines.slice(0, 3));
  for (const line of onLines.slice(0, 3)) {
    assertEquals(line.includes("接下來："), false, line);
  }
  // 第 4、5 張接住：只回她最想聽他回的那則，接下來各走各的；不再靠「切入點要不同」那一句。
  assertEquals(
    onLines[3],
    `4. 任務：接住｜這張接：她的「老師還誇我手很穩」｜接下來：${DIRECTION_TEXT.問下去}｜他的事怎麼寫：只用反應｜口吻：預設｜問句最多 1 個`,
  );
  assertEquals(
    onLines[4],
    `5. 任務：接住｜這張接：她的「老師還誇我手很穩」｜接下來：${DIRECTION_TEXT.停在這}｜他的事怎麼寫：只用反應｜口吻：照他｜不問問題`,
  );
  assert(writeUser(off).includes("切入點要跟前面同規格的卡不同"));
  assertEquals(writeUser(on).includes("切入點要跟前面同規格的卡不同"), false);
  // 規格以外的部分一字不差；標題那一句沒開就沒有。
  const withoutSpecs = (text: string) =>
    text.split("\n").filter((l) => !/^\d\. 任務：/.test(l)).join("\n");
  assertEquals(withoutSpecs(writeUser(on)), withoutSpecs(writeUser(off)));
  assertEquals(writeUser(on).includes(DIRECTIONS_CARDS_NOTE), false);
  // 說明步驟：看到的是白話說法，看不到寫卡的規格字。
  assert(explainUser(on).includes(`這張往哪聊：${DIRECTION_LABEL.問下去}`));
  assert(explainUser(on).includes(`這張往哪聊：${DIRECTION_LABEL.停在這}`));
  assertEquals(explainUser(on).includes(DIRECTION_TEXT.問下去), false);
  assertEquals(explainUser(on).includes(DIRECTION_TEXT.停在這), false);
  // 存的紀錄：用到兩種走向、沒有拿掉也沒有重複；句數是程式算的 2，讀局面回的球數照留。
  assertEquals(traceOf(on).directions, { kinds: 2, dropped: 0, repeated: 0 });
  assertEquals(traceOf(on).worthyLineCount, 2);
  assertEquals(traceOf(on).tags.worthyBallCount, 2);
  assertEquals(
    traceOf(on).specs.map((s) => s.direction ?? null),
    [null, null, null, "問下去", "停在這"],
  );
  // 送出的卡、判讀、扣費的那一筆都一樣（假寫卡每張寫一樣的字）；卡只差有排走向的第 4、5 張多帶走向代碼，
  // 第 5 張（短短接一下）的問句額度跟規格一樣是 0（#128 規格 2.4，給任務卡「再調一下」帶回來）。
  assertEquals(
    cardsOf(on).map((c) => c.direction ?? null),
    [null, null, null, "ask_more", "stop_here"],
  );
  assertEquals(cardsOf(on).map((c) => c.questionBudget), [0, 1, 1, 1, 0]);
  assertEquals(cardsOf(off).map((c) => c.questionBudget), [0, 1, 1, 1, 1]);
  const withoutBudget = (card: Record<string, unknown>) => {
    const { questionBudget: _budget, ...rest } = withoutDirection(card);
    return rest;
  };
  assertEquals(cardsOf(on).map(withoutBudget), cardsOf(off).map(withoutBudget));
  assertEquals(
    on.events.find((e) => e.type === "analysis.read")!.judgment,
    off.events.find((e) => e.type === "analysis.read")!.judgment,
  );
  assertEquals(chargeOf(on).length, 1);
  assertEquals(chargeOf(on), chargeOf(off));
});

Deno.test("從正式入口：走向沒設、off、test 但不是測試帳號、打錯（true）：每一個請求都跟沒設一字不差、紀錄沒有新的 key；test 加測試帳號就開", async () => {
  const unset = await analyze({ env: {} });
  for (const flag of ["off", "test", "true"]) {
    // 標題那一句同時設成 on 也一樣：走向沒開它就不作用。
    for (const note of [undefined, "on"]) {
      const label = `${flag}/${note}`;
      const out = await analyze({
        env: {
          ANALYZE_GUIDE_V3_DIRECTIONS: flag,
          ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: note,
        },
      });
      assertEquals(out.status, 200, label);
      for (const stage of ["read", "write", "explain"]) {
        assert(sameBody(out, unset, stage), `${label}/${stage}`);
      }
      assertNoDirections(out, label);
      assertEquals(traceOf(out).specs, traceOf(unset).specs, label);
      assertEquals(cardsOf(out), cardsOf(unset), label);
      assertEquals(chargeOf(out), chargeOf(unset), label);
    }
  }
  const testAccountOff = await analyze({ env: {}, email: TEST_EMAILS[0] });
  assertNoDirections(testAccountOff);
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_DIRECTIONS: "test" },
    email: TEST_EMAILS[0],
  });
  assertEquals(testAccount.status, 200);
  assert(sameBody(testAccount, testAccountOff, "read"));
  assertEquals(
    specLines(writeUser(testAccount)).map((l) => l.includes("接下來：")),
    [false, false, false, true, true],
  );
  assertEquals(traceOf(testAccount).directions, {
    kinds: 2,
    dropped: 0,
    repeated: 0,
  });
  // 一般帳號照 on 跑出來的寫卡請求，跟測試帳號照 test 跑出來的一字不差。
  assertEquals(writeUser(testAccount), writeUser(await analyze({ env: ON })));
});

Deno.test("從正式入口：走向與標題那一句都開、兩段式沒開：不作用（只在兩段式開時有作用），讀局面與寫卡的請求跟都沒開一字不差、沒有說明、紀錄沒有新的 key", async () => {
  const twoStageOff = { ANALYZE_GUIDE_V3_TWO_STAGE: undefined };
  const on = await analyze({ env: { ...twoStageOff, ...BOTH_ON } });
  const off = await analyze({ env: twoStageOff });
  assertEquals(on.status, 200);
  for (const stage of ["read", "write"]) {
    assert(sameBody(on, off, stage), stage);
  }
  assertEquals(bodyOf(on, "explain"), undefined);
  assertNoDirections(on);
  assertEquals(traceOf(on).specs, traceOf(off).specs);
  assertEquals(cardsOf(on), cardsOf(off));
  assertEquals(chargeOf(on), chargeOf(off));
});

Deno.test("從正式入口：標題那一句（ANALYZE_GUIDE_V3_DIRECTIONS_NOTE）：單獨開不作用；跟走向都開時寫卡的規格標題下只多那一行，讀局面、說明、規格、紀錄都跟只開走向一樣；test 只給測試帳號", async () => {
  const unset = await analyze({ env: {} });
  const noteOnly = await analyze({
    env: { ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: "on" },
  });
  for (const stage of ["read", "write", "explain"]) {
    assert(sameBody(noteOnly, unset, stage), stage);
  }
  assertNoDirections(noteOnly);

  const directionsOnly = await analyze({ env: ON });
  const both = await analyze({ env: BOTH_ON });
  assertEquals(both.status, 200);
  const heading = "## 卡片規格（照順序寫，一共 5 張）\n";
  assertEquals(writeUser(directionsOnly).split(heading).length - 1, 1);
  assertEquals(
    writeUser(both),
    writeUser(directionsOnly).replace(
      heading,
      `${heading}${DIRECTIONS_CARDS_NOTE}\n`,
    ),
  );
  assertEquals(
    systemOf(bodyOf(both, "write")!),
    systemOf(bodyOf(directionsOnly, "write")!),
  );
  assert(sameBody(both, directionsOnly, "read"));
  assert(sameBody(both, directionsOnly, "explain"));
  assertEquals(traceOf(both).specs, traceOf(directionsOnly).specs);
  assertEquals(traceOf(both).directions, traceOf(directionsOnly).directions);

  // 標題那一句設 test：一般帳號沒有、測試帳號有（走向都開著）。
  const noteTest = { ...ON, ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: "test" };
  const normal = await analyze({ env: noteTest });
  assertEquals(writeUser(normal), writeUser(directionsOnly));
  const testAccount = await analyze({ env: noteTest, email: TEST_EMAILS[0] });
  assertEquals(writeUser(testAccount), writeUser(both));
  // 走向設 test、標題那一句設 on：一般帳號兩個都沒有（標題那一句跟著走向）。
  const gated = await analyze({
    env: {
      ANALYZE_GUIDE_V3_DIRECTIONS: "test",
      ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: "on",
    },
  });
  for (const stage of ["read", "write", "explain"]) {
    assert(sameBody(gated, unset, stage), stage);
  }
});

Deno.test("從正式入口：走向開、她問他意見：第一張接住一字不差；後面的接住只排順著她問（先答再問），不排短短接一下與同一個畫面，不夠分就少一張（5 張變 4 張）；扣費的那一筆只差排卡清單少那一張", async () => {
  const run = (env: Record<string, string>) =>
    analyze({ env, messages: ASK_MESSAGES, read: ASK_READ });
  const on = await run(ON);
  const off = await run({});
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, off, "read"));
  assertEquals(planned(off), ["accept", "push", "tension", "accept", "accept"]);
  assertEquals(planned(on), ["accept", "push", "tension", "accept"]);
  const onLines = specLines(writeUser(on));
  const offLines = specLines(writeUser(off));
  // 第一張接住（她直接問他，排在最前面）、推進、帶張力一字不差。
  assertEquals(onLines.slice(0, 3), offLines.slice(0, 3));
  assertEquals(
    onLines[3],
    `4. 任務：接住｜這張接：她的「你覺得早上的班好還是晚上的」｜接下來：${DIRECTION_TEXT_ANSWER_FIRST}｜他的事怎麼寫：只用反應｜口吻：預設｜問句最多 1 個`,
  );
  assertEquals(onLines.length, 4);
  assertEquals(writeUser(on).includes(DIRECTION_TEXT.問下去), false);
  assertEquals(writeUser(on).includes(DIRECTION_TEXT.停在這), false);
  assertEquals(writeUser(on).includes(DIRECTION_TEXT.兩個人), false);
  assert(writeUser(on).includes("## 卡片規格（照順序寫，一共 4 張）"));
  assertEquals(traceOf(on).directions, { kinds: 1, dropped: 1, repeated: 0 });
  assertEquals(traceOf(on).worthyLineCount, 2);
  // 送出 4 張，跟沒開的前 4 張一樣；扣費只有一筆：種類、扣的則數、第一張都一樣，只差帶著的排卡清單少最後那一張。
  assertEquals(cardsOf(on).length, 4);
  // 只差第 4 張多帶走向代碼（#128 規格 2.4）。
  assertEquals(
    cardsOf(on).map((c) => c.direction ?? null),
    [null, null, null, "ask_more"],
  );
  assertEquals(cardsOf(on).map(withoutDirection), cardsOf(off).slice(0, 4));
  assertEquals(chargeOf(on).length, 1);
  assertEquals(chargeOf(off).length, 1);
  const expectedCharge = structuredClone(chargeOf(off)[0]) as {
    p_recommendation_json: { read: { plannedCards: unknown[] } };
  };
  const offPlanned = expectedCharge.p_recommendation_json.read.plannedCards;
  assertEquals(offPlanned.length, 5);
  expectedCharge.p_recommendation_json.read.plannedCards = offPlanned.slice(
    0,
    4,
  );
  assertEquals(chargeOf(on)[0], expectedCharge as unknown as Rec);
});

Deno.test("從正式入口：讀局面回的球數跟它列的句子對不上（球數 1、兩則有字）：走向開著時張數照句子算（5 張，寫卡的請求跟球數 2 一字不差）；沒開照舊看球數（4 張）", async () => {
  const fewerBalls = { ...SHARE_READ, worthyBallCount: 1 };
  const on = await analyze({ env: ON, read: fewerBalls });
  assertEquals(planned(on).length, 5);
  assert(sameBody(on, await analyze({ env: ON }), "write"));
  assertEquals(traceOf(on).worthyLineCount, 2);
  assertEquals(traceOf(on).tags.worthyBallCount, 1);
  const off = await analyze({ env: {}, read: fewerBalls });
  assertEquals(planned(off).length, 4);
  assertNoDirections(off);
});

Deno.test("從正式入口：卡片照抄走向的規格字就拿掉那張（沒開不比）；標題那一句只在兩個都開時才比；正常的短回照送", async () => {
  const leak = (text: string) => (card: number) =>
    card === 5 ? `哈哈 ${text}` : undefined;
  const removed = (out: V3HarnessOutcome) =>
    traceOf(out).removed.map((r) => [r.slot, r.reason]);
  const direction = leak(DIRECTION_TEXT.停在這);
  assertEquals(
    removed(await analyze({ env: ON, cardText: direction })),
    [[5, "prompt_leak"]],
  );
  assertEquals(removed(await analyze({ env: {}, cardText: direction })), []);
  const note = leak(DIRECTIONS_CARDS_NOTE);
  assertEquals(
    removed(await analyze({ env: BOTH_ON, cardText: note })),
    [[5, "prompt_leak"]],
  );
  assertEquals(removed(await analyze({ env: ON, cardText: note })), []);
  assertEquals(removed(await analyze({ env: {}, cardText: note })), []);
  // 正常的短回不會被當成照抄。
  const natural = (card: number) => card === 5 ? "手穩的人 佩服" : undefined;
  assertEquals(removed(await analyze({ env: ON, cardText: natural })), []);
});
