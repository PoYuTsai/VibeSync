// 去尷尬第二刀（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX_2，只在去尷尬也開時有作用；Bruce 2026-11-22）從正式入口走
//（guide_v3/v3_stream_harness.ts：假 Supabase、假模型）：env 每次請求設定。去尷尬也開時寫卡的「這一步只寫訊息」多兩處、她誇他時
// 卡片不問問題、卡片照抄新句子就拿掉；讀局面的請求一字不差。只開第二刀、沒設、off、test 但不是測試帳號、打錯時跟只開去尷尬
//（或都沒開）一字不差。對話全部新寫，事件照種類找。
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
  AWKWARD_FIX_2_PRAISE_SENTENCE,
  AWKWARD_FIX_2_WRITER_SENTINELS,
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

/// 還沒交往：他教她泡冷萃，她照做之後說同事都來討、誇他很會（句子全新）。他傳過兩則。
const MESSAGES = [
  { isFromMe: true, content: "冷萃就是咖啡粉泡冷水 放冰箱一晚" },
  { isFromMe: false, content: "比例呢" },
  { isFromMe: true, content: "一比十 我是用中焙的豆子" },
  { isFromMe: false, content: "我照你說的泡了 同事都跑來跟我討" },
  { isFromMe: false, content: "你也太懂了吧" },
];

/// 讀局面：她誇他（B04），綠燈。
const READ = {
  light: "green",
  herMove: "高點",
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
  matchedEntries: ["B04"],
  readForUser: "她照你的方法泡成功了，同事都來討，她在誇你。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [
    { line: 2, label: "誇他很懂", kind: "其他" },
    { line: 1, label: "同事來討", kind: "其他" },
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
      ANALYZE_GUIDE_V3_AWKWARD_FIX: "on",
      ANALYZE_GUIDE_V3_AWKWARD_FIX_2: undefined,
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
                  args.cardText?.(i + 1) ?? `哈哈 第 ${i + 1} 張`,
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

const questionLines = (out: V3HarnessOutcome) =>
  specLines(userText(bodyOf(out, "write")!)).filter((l) =>
    l.endsWith("問句最多 1 個")
  );

Deno.test("從正式入口：去尷尬開＋ANALYZE_GUIDE_V3_AWKWARD_FIX_2=on（她誇他）：讀局面的請求一字不差；寫卡的系統提示詞多那一句，每張卡都不問問題", async () => {
  const on = await analyze({ env: { ANALYZE_GUIDE_V3_AWKWARD_FIX_2: "on" } });
  const fixOnly = await analyze({ env: {} });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, fixOnly, "read"));
  assert(
    systemOf(bodyOf(on, "write")!).includes(AWKWARD_FIX_2_PRAISE_SENTENCE),
  );
  assertEquals(
    systemOf(bodyOf(fixOnly, "write")!).includes(AWKWARD_FIX_2_PRAISE_SENTENCE),
    false,
  );
  assert(questionLines(fixOnly).length > 0);
  assertEquals(questionLines(on), []);
});

Deno.test("從正式入口：第二刀沒設、off、test 但不是測試帳號、打錯（true）：每一個請求都跟只開去尷尬一字不差；test 加測試帳號就開", async () => {
  const unset = await analyze({ env: {} });
  for (const flag of ["off", "test", "true"]) {
    const out = await analyze({
      env: { ANALYZE_GUIDE_V3_AWKWARD_FIX_2: flag },
    });
    assertEquals(out.status, 200, flag);
    for (const stage of ["read", "write", "explain"]) {
      assert(sameBody(out, unset, stage), `${flag}/${stage}`);
    }
  }
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_AWKWARD_FIX_2: "test" },
    email: TEST_EMAILS[0],
  });
  assert(
    systemOf(bodyOf(testAccount, "write")!).includes(
      AWKWARD_FIX_2_PRAISE_SENTENCE,
    ),
  );
});

Deno.test("從正式入口：只開第二刀、去尷尬沒開：不作用，每一個請求都跟都沒開一字不差", async () => {
  const fixOff = { ANALYZE_GUIDE_V3_AWKWARD_FIX: undefined };
  const on = await analyze({
    env: { ...fixOff, ANALYZE_GUIDE_V3_AWKWARD_FIX_2: "on" },
  });
  const off = await analyze({ env: fixOff });
  assertEquals(on.status, 200);
  for (const stage of ["read", "write", "explain"]) {
    assert(sameBody(on, off, stage), stage);
  }
});

Deno.test("從正式入口：第二刀開：卡片照抄新加的句子就拿掉那張（只開去尷尬不比）", async () => {
  const leaky = (card: number) =>
    card === 2 ? `好啦 ${AWKWARD_FIX_2_WRITER_SENTINELS[2]}` : undefined;
  const on = await analyze({
    env: { ANALYZE_GUIDE_V3_AWKWARD_FIX_2: "on" },
    cardText: leaky,
  });
  assertEquals(
    traceOf(on).removed.map((r) => [r.slot, r.reason]),
    [[2, "prompt_leak"]],
  );
  const fixOnly = await analyze({ env: {}, cardText: leaky });
  assertEquals(traceOf(fixOnly).removed, []);
});
