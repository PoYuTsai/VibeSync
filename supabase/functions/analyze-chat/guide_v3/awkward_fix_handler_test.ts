// 去尷尬（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX；Bruce 2026-11-21）從正式入口走（guide_v3/v3_stream_harness.ts：假 Supabase、
// 假模型）：env 每次請求設定。開著時寫卡的系統提示詞換四行、走向也開時她心情差只出兩張、卡片照抄新句子就拿掉；讀局面的
// 請求一字不差。沒設、off、test 但不是測試帳號、打錯、兩段式沒開時一字不變。對話全部新寫，事件照種類找。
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
import { DIRECTION_TEXT } from "./card_directions.ts";
import {
  AWKWARD_FIX_PRAISE_LINE,
  AWKWARD_FIX_WRITER_SENTINELS,
} from "./two_stage_prompts.ts";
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

/// 還沒交往：他問她今天怎樣，她說客戶臨時取消、白跑一趟，還被主管怪沒先確認（句子全新）。他傳過一則。
const MESSAGES = [
  { isFromMe: true, content: "今天跑客戶還順嗎" },
  { isFromMe: false, content: "超衰 客戶臨時說不見了 我白跑一趟" },
  { isFromMe: false, content: "回公司還被主管說我沒先確認" },
];

/// 讀局面：她心情差（整組共鳴）。
const READ = {
  light: "green",
  herMove: "情緒",
  herMoodBad: true,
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
  readForUser: "她白跑一趟又被主管怪，現在很委屈。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [
    { line: 2, label: "被主管怪", kind: "情感" },
    { line: 1, label: "白跑一趟", kind: "情感" },
  ],
};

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
  readonly email?: string;
  /// 假寫卡第幾張要寫的字（沒給照預設）：測哨兵。
  readonly cardText?: (card: number) => string | undefined;
}): Promise<V3HarnessOutcome> {
  return runGuideV3StreamThroughHandler({
    createHandler: createAnalyzeChatHandler,
    body: {
      responseMode: "stream",
      messages: MESSAGES,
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
      ANALYZE_GUIDE_V3_TENSION_STYLE: "on",
      ANALYZE_GUIDE_V3_PHRASE_TIDY: undefined,
      ANALYZE_GUIDE_V3_SWEET_SHORT: undefined,
      ANALYZE_GUIDE_V3_NO_IOU: undefined,
      ANALYZE_GUIDE_V3_WRITER_TRIM: "on",
      ANALYZE_GUIDE_V3_DIRECTIONS: "on",
      ANALYZE_GUIDE_V3_DIRECTIONS_NOTE: undefined,
      ANALYZE_GUIDE_V3_AWKWARD_FIX: undefined,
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
                messages: [
                  args.cardText?.(i + 1) ?? `這也太扯了 第 ${i + 1} 張`,
                ],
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
          return Promise.resolve(fakeReadResponse(READ));
      }
    },
  });
}

const bodyOf = (out: V3HarnessOutcome, stage: string) =>
  out.modelBodies.find((b) => v3HarnessStage(b) === stage);
const traceOf = (out: V3HarnessOutcome) =>
  out.finalResult?.guideV3Trace as {
    removed: { slot: number; reason: string }[];
  };
const specLines = (write: string) =>
  write.split("\n").filter((l) => /^\d\. 任務：/.test(l));
const sameBody = (a: V3HarnessOutcome, b: V3HarnessOutcome, stage: string) =>
  JSON.stringify(bodyOf(a, stage)) === JSON.stringify(bodyOf(b, stage));

/// 開著的寫卡請求跟沒開比：系統提示詞換了被誇那一行；她心情差只排兩張、沒有讓她繼續說。
function assertFixedWrite(on: V3HarnessOutcome, off: V3HarnessOutcome) {
  const onWrite = bodyOf(on, "write")!;
  const offWrite = bodyOf(off, "write")!;
  assert(systemOf(onWrite).includes(AWKWARD_FIX_PRAISE_LINE));
  assertEquals(systemOf(onWrite).includes("還好啦"), false);
  assert(systemOf(offWrite).includes("例如「還好啦」"));
  assertEquals(systemOf(offWrite).includes(AWKWARD_FIX_PRAISE_LINE), false);
  assertEquals(specLines(userText(offWrite)).length, 3);
  assert(userText(offWrite).includes(DIRECTION_TEXT.讓她繼續說));
  const onLines = specLines(userText(onWrite));
  assertEquals(onLines.length, 2);
  assert(onLines[0].includes(DIRECTION_TEXT.站她那邊), onLines[0]);
  assert(onLines[1].includes(DIRECTION_TEXT.停在這), onLines[1]);
  assertEquals(userText(onWrite).includes(DIRECTION_TEXT.讓她繼續說), false);
}

Deno.test("從正式入口：ANALYZE_GUIDE_V3_AWKWARD_FIX=on（走向開、她心情差）：讀局面的請求一字不差；寫卡的系統提示詞換被誇那一行，只排替她出氣、短短接一下兩張，送出兩張", async () => {
  const on = await analyze({ env: { ANALYZE_GUIDE_V3_AWKWARD_FIX: "on" } });
  const off = await analyze({ env: {} });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, off, "read"));
  assertFixedWrite(on, off);
  const cards = (out: V3HarnessOutcome) =>
    out.events.filter((e) => e.type === "analysis.card").length;
  assertEquals(cards(on), 2);
  assertEquals(cards(off), 3);
});

Deno.test("從正式入口：去尷尬沒設、off、test 但不是測試帳號、打錯（true）：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  const unset = await analyze({ env: {} });
  for (const flag of ["off", "test", "true"]) {
    const out = await analyze({ env: { ANALYZE_GUIDE_V3_AWKWARD_FIX: flag } });
    assertEquals(out.status, 200, flag);
    for (const stage of ["read", "write", "explain"]) {
      assert(sameBody(out, unset, stage), `${flag}/${stage}`);
    }
  }
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_AWKWARD_FIX: "test" },
    email: TEST_EMAILS[0],
  });
  const testAccountOff = await analyze({ env: {}, email: TEST_EMAILS[0] });
  assertEquals(testAccount.status, 200);
  assert(sameBody(testAccount, testAccountOff, "read"));
  assertFixedWrite(testAccount, testAccountOff);
});

Deno.test("從正式入口：去尷尬開、兩段式沒開：不作用，讀局面與寫卡的請求跟都沒開一字不差", async () => {
  const twoStageOff = { ANALYZE_GUIDE_V3_TWO_STAGE: undefined };
  const on = await analyze({
    env: { ...twoStageOff, ANALYZE_GUIDE_V3_AWKWARD_FIX: "on" },
  });
  const off = await analyze({ env: twoStageOff });
  assertEquals(on.status, 200);
  for (const stage of ["read", "write"]) {
    assert(sameBody(on, off, stage), stage);
  }
});

Deno.test("從正式入口：去尷尬開、走向沒開：排卡照舊三張，寫卡的系統提示詞照樣換新的", async () => {
  const noDirections = { ANALYZE_GUIDE_V3_DIRECTIONS: undefined };
  const on = await analyze({
    env: { ...noDirections, ANALYZE_GUIDE_V3_AWKWARD_FIX: "on" },
  });
  const off = await analyze({ env: noDirections });
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  const onWrite = bodyOf(on, "write")!;
  const offWrite = bodyOf(off, "write")!;
  assertEquals(specLines(userText(onWrite)), specLines(userText(offWrite)));
  assertEquals(specLines(userText(onWrite)).length, 3);
  assert(systemOf(onWrite).includes(AWKWARD_FIX_PRAISE_LINE));
});

Deno.test("從正式入口：去尷尬開：卡片照抄新加的句子就拿掉那張（沒開不比）；正常的卡照送", async () => {
  const leaky = (card: number) =>
    card === 2 ? `好啦 ${AWKWARD_FIX_WRITER_SENTINELS[5]}` : undefined;
  const on = await analyze({
    env: { ANALYZE_GUIDE_V3_AWKWARD_FIX: "on" },
    cardText: leaky,
  });
  assertEquals(
    traceOf(on).removed.map((r) => [r.slot, r.reason]),
    [[2, "prompt_leak"]],
  );
  const off = await analyze({ env: {}, cardText: leaky });
  assertEquals(traceOf(off).removed, []);
  const natural = await analyze({
    env: { ANALYZE_GUIDE_V3_AWKWARD_FIX: "on" },
    cardText: (card) =>
      card === 1 ? "白跑一趟還被怪 這主管也太會甩鍋" : "今天真的辛苦你了",
  });
  assertEquals(traceOf(natural).removed, []);
});
