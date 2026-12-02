// 回覆卡第三階段（#127，docs/plans/2026-11-27-reply-card-phase3-spec.md；Bruce 2026-12-01「照規格的預設」）的開關，從正式入口走
//（guide_v3/v3_stream_harness.ts：假 Supabase、假模型）：env 每次請求設定。每個開關都測——開著時送給模型的請求哪裡變了；沒設、off、
// test 但不是測試帳號、打錯、兩段式沒開時，每一個請求都跟沒設一字不差。對話全部新寫，事件照種類找。
//
// 寫卡的 streaming_fallback.ts 一載入就存下 fetch：轉接器要放第一個 import，入口模組也要在 env 裝好之後才動態載入
//（STREAM_ANALYZE_ENABLED 是載入時讀的常數）。
import "../test_fetch_dispatcher.ts";
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { BILLING_PROTOCOL_VERSION } from "../billing.ts";
import { ANALYSIS_CONTRACT_VERSION_V3 } from "../no_send_decision.ts";
import { TEST_EMAILS } from "../../_shared/quota.ts";
import {
  OPEN_WINDOW_READ_SENTINELS,
  OPEN_WINDOW_STRICT_B13_TRIGGER,
  OPEN_WINDOW_STRICT_NOTE,
  OPEN_WINDOW_STRICT_TRIGGER_SENTINELS,
  SWEET_SHORT_CARD_PART,
  SWEET_TWO_NEXT_TEXT,
  WRITER_TIDY2_AMOUNT_FROM,
  WRITER_TIDY2_AMOUNT_TO,
  WRITER_TIDY2_ASK_TO,
  WRITER_TIDY2_B28_CARD_PART,
  WRITER_TIDY2_DROPPED_METHODS,
  WRITER_TIDY2_ENTRY_WRITING,
  WRITER_TIDY2_MATERIAL_LINE,
  WRITER_TIDY2_TEASE_LINE,
  WRITER_TIDY2_WRITER_SENTINELS,
} from "./two_stage_prompts.ts";
import {
  fakeExplainResponse,
  fakeReadResponse,
  fakeWriteResponse,
  runGuideV3StreamThroughHandler,
  type V3HarnessOutcome,
  v3HarnessStage,
} from "./v3_stream_harness.ts";
import { DIRECTION_TEXT } from "./card_directions.ts";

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

type Msg = { isFromMe: boolean; content: string };
type Rec = Record<string, unknown>;

/// 還沒交往、他只傳過一則：她講週末去陶藝課，三句都值得接（句子全新）。
const MESSAGES: readonly Msg[] = [
  { isFromMe: true, content: "週末過得怎樣" },
  { isFromMe: false, content: "去上陶藝課了" },
  { isFromMe: false, content: "第一次捏杯子 結果捏成碗" },
  { isFromMe: false, content: "老師笑到不行" },
];

/// 讀局面：綠燈、她在分享生活，沒有標到條目。
const READ: Rec = {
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
  worthyBallCount: 3,
  herTurnsPerfunctory: [],
  matchedEntries: [],
  readForUser: "她玩得很開心，一口氣講了三件事。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [
    { line: 2, label: "捏成碗", kind: "情感" },
    { line: 1, label: "陶藝課", kind: "其他" },
    { line: 3, label: "老師笑到不行", kind: "其他" },
  ],
};

function userText(body: Rec): string {
  return (body.messages as { content: string }[])[0].content;
}

function systemOf(body: Rec): string {
  return typeof body.system === "string"
    ? body.system
    : (body.system as { text?: string }[]).map((b) => b.text ?? "").join("");
}

/// 線上的組合（tools/v3-card-variety-blackbox/run.ts LIVE_ENV，加走向與去尷尬；對象記憶、上一輪、關係訊號、口吻與斷句、改字
/// 這幾個跟這裡要測的無關，關著）。第二階段的開關照線上（刀 4＋字 1–9 已上線、寫卡思考量沒上）；這一版的新開關預設都不設。
const BASE_ENV: Record<string, string | undefined> = {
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
  ANALYZE_GUIDE_V3_ASK_BUDGET: "on",
  ANALYZE_GUIDE_V3_NO_AUTO_SEED: "on",
  ANALYZE_GUIDE_V3_WRITER_TIDY: "on",
  ANALYZE_GUIDE_V3_WRITER_SCOPED: "on",
  ANALYZE_GUIDE_V3_WRITER_EFFORT: undefined,
  ANALYZE_GUIDE_V3_JOKE_GATE: undefined,
  ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT: undefined,
  ANALYZE_GUIDE_V3_SWEET_TWO: undefined,
  ANALYZE_GUIDE_V3_WRITER_TIDY2: undefined,
};

function analyze(args: {
  readonly env: Record<string, string | undefined>;
  readonly email?: string;
  readonly messages?: readonly Msg[];
  readonly read?: Rec;
  /// 假寫卡第幾張要寫的字（沒給照預設）：測哨兵。
  readonly cardText?: (card: number) => string | undefined;
  /// 假說明第幾張要寫的字（沒給照預設）：測說明的哨兵。
  readonly explainText?: (card: number) => string | undefined;
}): Promise<V3HarnessOutcome> {
  return runGuideV3StreamThroughHandler({
    createHandler: createAnalyzeChatHandler,
    body: {
      responseMode: "stream",
      messages: args.messages ?? MESSAGES,
      billingProtocolVersion: BILLING_PROTOCOL_VERSION,
      analysisContractVersion: ANALYSIS_CONTRACT_VERSION_V3,
    },
    ...(args.email ? { email: args.email } : {}),
    env: { ...BASE_ENV, ...args.env },
    model: (body) => {
      switch (v3HarnessStage(body)) {
        case "write": {
          const n = Number(userText(body).match(/一共 (\d+) 張/)?.[1] ?? 0);
          return Promise.resolve(fakeWriteResponse(
            Array.from({ length: n }, (_, i) =>
              JSON.stringify({
                card: i + 1,
                messages: [args.cardText?.(i + 1) ?? `真的假的 第 ${i + 1} 張`],
                hasInventedDetail: false,
              })),
          ));
        }
        case "explain": {
          const slots = [...userText(body).matchAll(/### 第 (\d+) 張/g)].map((
            m,
          ) => Number(m[1]));
          return Promise.resolve(fakeExplainResponse(
            slots.map((card) => ({
              card,
              text: args.explainText?.(card) ?? `第 ${card} 張的道理。`,
            })),
          ));
        }
        default:
          return Promise.resolve(fakeReadResponse(args.read ?? READ));
      }
    },
  });
}

const bodyOf = (out: V3HarnessOutcome, stage: string) =>
  out.modelBodies.find((b) => v3HarnessStage(b) === stage);
const specLines = (out: V3HarnessOutcome) =>
  userText(bodyOf(out, "write")!).split("\n").filter((l) =>
    /^\d\. 任務：/.test(l)
  );
const taskOf = (line: string) => line.match(/^\d\. 任務：([^｜]+)/)?.[1];
/// 兩邊那一步的請求一字不差。有一邊根本沒送那一步（例如讀局面解析失敗、流程在排卡之前就結束）時不算一樣，免得兩個
/// undefined 比成功（Codex 主審第 1 輪 P3）。
const sameBody = (a: V3HarnessOutcome, b: V3HarnessOutcome, stage: string) => {
  const [left, right] = [bodyOf(a, stage), bodyOf(b, stage)];
  return left !== undefined && right !== undefined &&
    JSON.stringify(left) === JSON.stringify(right);
};
const STAGES = ["read", "write", "explain"] as const;
const cardEvents = (out: V3HarnessOutcome) =>
  out.events.filter((e) => e.type === "analysis.card");

/// 一個開關的共通檢查：off、test 但不是測試帳號、打錯（true）都跟沒設一字不差；兩段式沒開時開了也沒作用。
async function assertFlagGated(
  flag: string,
  { env = {}, ...args }: {
    readonly env?: Record<string, string | undefined>;
    readonly messages?: readonly Msg[];
    readonly read?: Rec;
  } = {},
) {
  const unset = await analyze({ env, ...args });
  assertEquals(unset.status, 200);
  for (const value of ["off", "test", "true"]) {
    const out = await analyze({ env: { ...env, [flag]: value }, ...args });
    assertEquals(out.status, 200, `${flag}=${value}`);
    for (const stage of STAGES) {
      assert(sameBody(out, unset, stage), `${flag}=${value}/${stage}`);
    }
  }
  const twoStageOff = { ...env, ANALYZE_GUIDE_V3_TWO_STAGE: undefined };
  const on = await analyze({ env: { ...twoStageOff, [flag]: "on" }, ...args });
  const off = await analyze({ env: twoStageOff, ...args });
  assertEquals(on.status, 200);
  for (const stage of ["read", "write"]) {
    assert(sameBody(on, off, stage), `${flag}：兩段式沒開/${stage}`);
  }
}

// ── 刀 2：玩笑卡看時機（ANALYZE_GUIDE_V3_JOKE_GATE）────────────────────────────

const JOKE_GATE_ON = { ANALYZE_GUIDE_V3_JOKE_GATE: "on" };

Deno.test("從正式入口：ANALYZE_GUIDE_V3_JOKE_GATE=on、她在分享生活：讀局面與寫卡的系統提示詞一字不差；沒開有一張帶張力，開了沒有、少一張，送出的卡跟排的張數一樣", async () => {
  const off = await analyze({ env: {} });
  const on = await analyze({ env: JOKE_GATE_ON });
  assertEquals(off.status, 200);
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  assertEquals(
    systemOf(bodyOf(on, "write")!),
    systemOf(bodyOf(off, "write")!),
  );
  const offTasks = specLines(off).map(taskOf);
  const onTasks = specLines(on).map(taskOf);
  assertEquals(offTasks.filter((t) => t === "帶張力").length, 1);
  assertEquals(onTasks.includes("帶張力"), false);
  assertEquals(onTasks.length, offTasks.length - 1);
  assertEquals(cardEvents(on).length, onTasks.length);
  assertEquals(cardEvents(off).length, offTasks.length);
});

Deno.test("從正式入口：玩笑卡看時機沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_JOKE_GATE");
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_JOKE_GATE: "test" },
    email: TEST_EMAILS[0],
  });
  assertEquals(testAccount.status, 200);
  assertEquals(specLines(testAccount).map(taskOf).includes("帶張力"), false);
});

Deno.test("從正式入口：玩笑卡看時機開、她在虧他（調侃）或標到 B24：每一個請求都跟沒開一字不差，帶張力照排", async () => {
  for (
    const read of [
      { ...READ, herMove: "調侃" },
      { ...READ, herMove: "認真問", matchedEntries: ["B24"] },
    ]
  ) {
    const off = await analyze({ env: {}, read });
    const on = await analyze({ env: JOKE_GATE_ON, read });
    for (const stage of STAGES) {
      assert(sameBody(on, off, stage), `${read.herMove}/${stage}`);
    }
    assertEquals(specLines(on).map(taskOf).includes("帶張力"), true);
  }
});

// ── 刀 5：她說想去不算約（ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT）─────────────────

const OPEN_WINDOW_ON = { ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT: "on" };
/// 說明書原文的 B13（不動）。
const ORIGINAL_B13 = "她開窗（想去、說有空、問他時間）";
const judgmentOf = (out: V3HarnessOutcome) =>
  out.events.find((e) => e.type === "analysis.read")?.judgment;

Deno.test("從正式入口：ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT=on：讀局面的系統提示詞只差 B13 那一行與最後多的「開窗」那一段，使用者訊息與 schema 一字不差；沒標到 B13 時寫卡與說明一字不差", async () => {
  const off = await analyze({ env: {} });
  const on = await analyze({ env: OPEN_WINDOW_ON });
  assertEquals(on.status, 200);
  const offSystem = systemOf(bodyOf(off, "read")!);
  const onSystem = systemOf(bodyOf(on, "read")!);
  assert(offSystem.includes(`- B13：${ORIGINAL_B13}`));
  assert(onSystem.includes(`- B13：${OPEN_WINDOW_STRICT_B13_TRIGGER}`));
  assert(onSystem.includes(OPEN_WINDOW_STRICT_NOTE));
  assertEquals(
    onSystem
      .replace(`\n\n${OPEN_WINDOW_STRICT_NOTE}`, "")
      .replace(
        `- B13：${OPEN_WINDOW_STRICT_B13_TRIGGER}`,
        `- B13：${ORIGINAL_B13}`,
      ),
    offSystem,
  );
  const readBody = (out: V3HarnessOutcome) => {
    const { system: _system, ...rest } = bodyOf(out, "read")!;
    return JSON.stringify(rest);
  };
  assertEquals(readBody(on), readBody(off));
  assert(sameBody(on, off, "write"));
  assert(sameBody(on, off, "explain"));
});

Deno.test("從正式入口：她說想去不算約開、讀局面標到開窗與 B13：寫卡與說明看到的 B13 是新的觸發；推進照排（排卡規則不變）", async () => {
  const read = { ...READ, herMove: "開窗", matchedEntries: ["B13"] };
  const off = await analyze({ env: {}, read });
  const on = await analyze({ env: OPEN_WINDOW_ON, read });
  const writeOff = userText(bodyOf(off, "write")!);
  const writeOn = userText(bodyOf(on, "write")!);
  assert(writeOff.includes(`B13（${ORIGINAL_B13}）`));
  assert(writeOn.includes(`B13（${OPEN_WINDOW_STRICT_B13_TRIGGER}）`));
  assertEquals(
    writeOn.replace(OPEN_WINDOW_STRICT_B13_TRIGGER, ORIGINAL_B13),
    writeOff,
  );
  const explainOn = userText(bodyOf(on, "explain")!);
  assert(explainOn.includes(OPEN_WINDOW_STRICT_B13_TRIGGER));
  assert(!explainOn.includes(ORIGINAL_B13));
  assertEquals(specLines(on).map(taskOf), specLines(off).map(taskOf));
  assert(specLines(on).some((line) => taskOf(line)?.startsWith("推進")));
});

Deno.test("從正式入口：她說想去不算約沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT");
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT: "test" },
    email: TEST_EMAILS[0],
  });
  assertEquals(testAccount.status, 200);
  assert(
    systemOf(bodyOf(testAccount, "read")!).includes(OPEN_WINDOW_STRICT_NOTE),
  );
});

Deno.test("從正式入口：她說想去不算約開：判讀照抄「開窗」那一段就不給（沒開照給）；一般判讀照給", async () => {
  const copied = `她在問你。${OPEN_WINDOW_READ_SENTINELS[2]}。`;
  const read = { ...READ, readForUser: copied };
  assertEquals(judgmentOf(await analyze({ env: {}, read })), copied);
  assertEquals(judgmentOf(await analyze({ env: OPEN_WINDOW_ON, read })), "");
  const ordinary = "她只是說自己想去那家甜點店，還沒有在約你。";
  assertEquals(
    judgmentOf(
      await analyze({
        env: OPEN_WINDOW_ON,
        read: { ...READ, readForUser: ordinary },
      }),
    ),
    ordinary,
  );
});

/// 只開兩段式（線上其他開關都不設）：測只開這一個開關時哨兵照樣擋，不靠同時開別的開關（Codex 主審第 1 輪 P2）。
const TWO_STAGE_ONLY: Record<string, string | undefined> = {
  ...Object.fromEntries(Object.keys(BASE_ENV).map((k) => [k, undefined])),
  ANALYZE_GUIDE_V3: "on",
  ANALYZE_GUIDE_V3_TWO_STAGE: "on",
};
const slotsOf = (out: V3HarnessOutcome) =>
  cardEvents(out).map((e) => e.slot as number);
const explainedOf = (out: V3HarnessOutcome) =>
  out.events.filter((e) => e.type === "analysis.card_explain").map((e) =>
    e.card as number
  );

Deno.test("從正式入口：只開兩段式與她說想去不算約（其他開關都沒設）、標到開窗與 B13：判讀、卡片、說明照抄 B13 的新觸發句都不給；同樣只開兩段式、這個開關沒開時照給", async () => {
  const read = {
    ...READ,
    herMove: "開窗",
    matchedEntries: ["B13"],
    readForUser: `她在約你。${OPEN_WINDOW_STRICT_B13_TRIGGER}。`,
  };
  const args = {
    read,
    cardText: (card: number) =>
      card === 1 ? `${OPEN_WINDOW_STRICT_B13_TRIGGER} 那就這週末` : undefined,
    explainText: (card: number) =>
      card === 2
        ? `她${OPEN_WINDOW_STRICT_TRIGGER_SENTINELS[1]}，所以可以直接約。`
        : undefined,
  };
  const off = await analyze({ env: TWO_STAGE_ONLY, ...args });
  const on = await analyze({
    env: { ...TWO_STAGE_ONLY, ...OPEN_WINDOW_ON },
    ...args,
  });
  assertEquals(off.status, 200);
  assertEquals(on.status, 200);
  // 這個開關有作用：寫卡與說明看到的是新的觸發句（真的走到了寫卡與說明）。
  assert(
    userText(bodyOf(on, "write")!).includes(OPEN_WINDOW_STRICT_B13_TRIGGER),
  );
  assert(
    userText(bodyOf(on, "explain")!).includes(OPEN_WINDOW_STRICT_B13_TRIGGER),
  );
  // 沒開：照抄的字不在檢查裡，照給。
  assertEquals(judgmentOf(off), read.readForUser);
  assert(slotsOf(off).includes(1), JSON.stringify(slotsOf(off)));
  assert(explainedOf(off).includes(2), JSON.stringify(explainedOf(off)));
  // 開了：判讀不給、第 1 張拿掉、第 2 張的說明不給；其他照送。
  assertEquals(judgmentOf(on), "");
  assertEquals(slotsOf(on), slotsOf(off).filter((slot) => slot !== 1));
  assertEquals(
    explainedOf(on),
    explainedOf(off).filter((card) => card !== 1 && card !== 2),
  );
});

// ── 刀 3a：撒嬌只出兩張（ANALYZE_GUIDE_V3_SWEET_TWO）──────────────────────────

const SWEET_ON = { ANALYZE_GUIDE_V3_SWEET_SHORT: "on" };
const SWEET_TWO_ON = { ...SWEET_ON, ANALYZE_GUIDE_V3_SWEET_TWO: "on" };
/// 已經在交往、他只傳過一則：她先撒嬌一句很短的甜話，再說加班加到很晚（句子全新）。
const SWEET_MESSAGES: readonly Msg[] = [
  { isFromMe: true, content: "還在公司嗎" },
  { isFromMe: false, content: "想你🥺" },
  { isFromMe: false, content: "今天加班加到好晚" },
];
const SWEET_READ: Rec = {
  ...READ,
  worthyBallCount: 2,
  readForUser: "你們在交往，她跟你撒嬌說想你，也說加班加到很晚。",
  establishedCouple: true,
  herAffection: true,
  worthyLines: [
    { line: 1, label: "想他", kind: "撒嬌" },
    { line: 2, label: "加班", kind: "其他" },
  ],
};
const sweetArgs = { messages: SWEET_MESSAGES, read: SWEET_READ } as const;
const cardCountOf = (out: V3HarnessOutcome) =>
  Number(userText(bodyOf(out, "write")!).match(/一共 (\d+) 張/)?.[1] ?? 0);

Deno.test("從正式入口：ANALYZE_GUIDE_V3_SWEET_TWO=on（甜話短回也開）、她撒嬌又說了別的：讀局面與寫卡的系統提示詞一字不差；沒開排三張以上，開了只排兩張——甜話短回，加一張接住、接下來是回她同樣的感受", async () => {
  const off = await analyze({ env: SWEET_ON, ...sweetArgs });
  const on = await analyze({ env: SWEET_TWO_ON, ...sweetArgs });
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  assertEquals(
    systemOf(bodyOf(on, "write")!),
    systemOf(bodyOf(off, "write")!),
  );
  assert(cardCountOf(off) > 2);
  assertEquals(cardCountOf(on), 2);
  const [first, second] = specLines(on);
  assert(first.includes(SWEET_SHORT_CARD_PART), first);
  assert(second.includes(`接下來：${SWEET_TWO_NEXT_TEXT}`), second);
  assert(second.includes("不問問題"), second);
  assert(!second.includes(SWEET_SHORT_CARD_PART), second);
  assertEquals(cardEvents(on).length, 2);
});

Deno.test("從正式入口：撒嬌只出兩張開、她撒嬌又說了帶情緒的話：排三張——第三張接住她那句、接下來是「停在這」原本的寫法、不問問題；讀局面與寫卡的系統提示詞一字不差", async () => {
  // 她先撒嬌一句很短的甜話，再說累到頭痛（句子全新；讀局面標情感）。Bruce 2026-12-02：兩張比較自然，但會忽略她當下的狀態。
  const messages: readonly Msg[] = [
    { isFromMe: true, content: "還在公司嗎" },
    { isFromMe: false, content: "想你🥺" },
    { isFromMe: false, content: "今天累到頭好痛" },
  ];
  const read: Rec = {
    ...SWEET_READ,
    readForUser: "你們在交往，她跟你撒嬌說想你，也說累到頭痛。",
    worthyLines: [
      { line: 1, label: "想他", kind: "撒嬌" },
      { line: 2, label: "累到頭痛", kind: "情感" },
    ],
  };
  const off = await analyze({ env: SWEET_ON, messages, read });
  const on = await analyze({ env: SWEET_TWO_ON, messages, read });
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  assertEquals(
    systemOf(bodyOf(on, "write")!),
    systemOf(bodyOf(off, "write")!),
  );
  assertEquals(cardCountOf(on), 3);
  const [first, second, third] = specLines(on);
  assert(first.includes(SWEET_SHORT_CARD_PART), first);
  assert(second.includes(`接下來：${SWEET_TWO_NEXT_TEXT}`), second);
  assert(third.includes("今天累到頭好痛"), third);
  assert(third.includes(`接下來：${DIRECTION_TEXT["停在這"]}`), third);
  assert(third.includes("不問問題"), third);
  assert(!third.includes(SWEET_TWO_NEXT_TEXT), third);
  assert(!third.includes(SWEET_SHORT_CARD_PART), third);
  assertEquals(cardEvents(on).length, 3);
});

Deno.test("從正式入口：撒嬌只出兩張沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開；甜話短回沒開時開了也沒作用", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_SWEET_TWO", {
    env: SWEET_ON,
    ...sweetArgs,
  });
  const testAccount = await analyze({
    env: { ...SWEET_ON, ANALYZE_GUIDE_V3_SWEET_TWO: "test" },
    email: TEST_EMAILS[0],
    ...sweetArgs,
  });
  assertEquals(cardCountOf(testAccount), 2);
  // 甜話短回沒開：撒嬌只出兩張設成 on 也跟都沒設一字不差。這時讀局面的 kind 沒有「撒嬌」，假讀局面要回那時合法的
  //（想他那句標「情感」），不然解析失敗、流程在排卡之前就結束，比的是兩邊都沒有的請求（Codex 主審第 1 輪 P3）。
  const plainRead = {
    ...SWEET_READ,
    worthyLines: [
      { line: 1, label: "想他", kind: "情感" },
      { line: 2, label: "加班", kind: "其他" },
    ],
  };
  const sweetOff = await analyze({
    env: {},
    messages: SWEET_MESSAGES,
    read: plainRead,
  });
  const onlyTwo = await analyze({
    env: { ANALYZE_GUIDE_V3_SWEET_TWO: "on" },
    messages: SWEET_MESSAGES,
    read: plainRead,
  });
  for (
    const [label, out] of [["沒設", sweetOff], ["只開這個", onlyTwo]] as const
  ) {
    assertEquals(out.status, 200, label);
    assertEquals(
      out.events.some((e) => e.type === "analysis.error"),
      false,
      label,
    );
    assert(cardEvents(out).length > 0, `${label}：沒有出卡`);
    for (const stage of STAGES) {
      assert(bodyOf(out, stage) !== undefined, `${label}：沒有送 ${stage}`);
    }
  }
  assertEquals(cardEvents(onlyTwo).length, cardEvents(sweetOff).length);
  for (const stage of STAGES) {
    assert(sameBody(onlyTwo, sweetOff, stage), `甜話短回沒開/${stage}`);
  }
});

Deno.test("從正式入口：撒嬌只出兩張開、她心情差又撒嬌：每一個請求都跟沒開一字不差（照今天三張）", async () => {
  const read = { ...SWEET_READ, herMoodBad: true };
  const off = await analyze({ env: SWEET_ON, ...sweetArgs, read });
  const on = await analyze({ env: SWEET_TWO_ON, ...sweetArgs, read });
  for (const stage of STAGES) assert(sameBody(on, off, stage), stage);
});

Deno.test("從正式入口：撒嬌只出兩張開：卡片照抄「回她同樣的感受」那一句就拿掉那張（沒開不比）；正常的卡照送", async () => {
  const copied = (card: number) =>
    card === 2 ? `我也是 ${SWEET_TWO_NEXT_TEXT}` : undefined;
  const on = await analyze({
    env: SWEET_TWO_ON,
    ...sweetArgs,
    cardText: copied,
  });
  assertEquals(cardEvents(on).length, 1);
  const normal = await analyze({ env: SWEET_TWO_ON, ...sweetArgs });
  assertEquals(cardEvents(normal).length, 2);
});

// ── 字 10–13：寫卡提示詞第二批（ANALYZE_GUIDE_V3_WRITER_TIDY2）────────────────

const TIDY2_ON = { ANALYZE_GUIDE_V3_WRITER_TIDY2: "on" };
const explainEvents = (out: V3HarnessOutcome) =>
  out.events.filter((e) => e.type === "analysis.card_explain");
/// 她問他在這裡找什麼（標到 B28）；他只傳過一則（句子全新）。
const B28_MESSAGES: readonly Msg[] = [
  { isFromMe: true, content: "你的狗好可愛" },
  { isFromMe: false, content: "謝謝" },
  { isFromMe: false, content: "你在這裡是想找什麼樣的人" },
];
const B28_READ: Rec = {
  ...READ,
  herMove: "認真問",
  worthyBallCount: 1,
  matchedEntries: ["B28"],
  readForUser: "她直接問你想找什麼樣的人。",
  worthyLines: [{ line: 2, label: "想找什麼", kind: "問他" }],
};
const b28Args = { messages: B28_MESSAGES, read: B28_READ } as const;

Deno.test("從正式入口：ANALYZE_GUIDE_V3_WRITER_TIDY2=on、她在分享生活（有排帶張力）：讀局面與說明的請求一字不差；寫卡系統提示詞只差「份量相當」那一行；使用者訊息那一段的接住、帶張力的材料與手法是新的寫法", async () => {
  const off = await analyze({ env: {} });
  const on = await analyze({ env: TIDY2_ON });
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  assert(sameBody(on, off, "explain"));
  assert(systemOf(bodyOf(on, "write")!).includes(WRITER_TIDY2_AMOUNT_TO));
  assert(!systemOf(bodyOf(off, "write")!).includes(WRITER_TIDY2_AMOUNT_TO));
  assertEquals(
    systemOf(bodyOf(on, "write")!).replace(
      WRITER_TIDY2_AMOUNT_TO,
      WRITER_TIDY2_AMOUNT_FROM,
    ),
    systemOf(bodyOf(off, "write")!),
  );
  const userOn = userText(bodyOf(on, "write")!);
  const userOff = userText(bodyOf(off, "write")!);
  assert(specLines(on).map(taskOf).includes("帶張力"));
  for (
    const text of [
      WRITER_TIDY2_ASK_TO,
      WRITER_TIDY2_MATERIAL_LINE,
      WRITER_TIDY2_TEASE_LINE,
    ]
  ) {
    assert(userOn.includes(text), text);
    assert(!userOff.includes(text), text);
  }
  for (const dropped of WRITER_TIDY2_DROPPED_METHODS) {
    assert(!userOn.includes(dropped), dropped);
    assert(userOff.includes(dropped), dropped);
  }
  assertEquals(specLines(on), specLines(off));
});

Deno.test("從正式入口：寫卡提示詞第二批開、她問他想找什麼（B28）：寫卡與說明看到的 B28 是新寫法；只有第一張接住的規格多「可以帶一句想見面聊聊看（不給時間）」", async () => {
  const off = await analyze({ env: {}, ...b28Args });
  const on = await analyze({ env: TIDY2_ON, ...b28Args });
  const writeOn = userText(bodyOf(on, "write")!);
  assert(
    writeOn.includes(
      `B28（「你在找什麼」）：${WRITER_TIDY2_ENTRY_WRITING.B28}`,
    ),
  );
  assert(!writeOn.includes("順勢帶一句想見面聊聊看"));
  const lines = specLines(on);
  const firstAccept = lines.findIndex((l) => taskOf(l) === "接住");
  assertEquals(
    lines.map((l) => l.includes(WRITER_TIDY2_B28_CARD_PART)),
    lines.map((_, i) => i === firstAccept),
  );
  assertEquals(
    lines.map((l) => l.replace(`｜${WRITER_TIDY2_B28_CARD_PART}`, "")),
    specLines(off),
  );
  const explainOn = userText(bodyOf(on, "explain")!);
  assert(explainOn.includes(`：${WRITER_TIDY2_ENTRY_WRITING.B28}`));
  assert(
    !userText(bodyOf(off, "explain")!).includes(WRITER_TIDY2_ENTRY_WRITING.B28),
  );
});

Deno.test("從正式入口：寫卡提示詞第二批沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_WRITER_TIDY2");
  await assertFlagGated("ANALYZE_GUIDE_V3_WRITER_TIDY2", b28Args);
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_WRITER_TIDY2: "test" },
    email: TEST_EMAILS[0],
  });
  assert(userText(bodyOf(testAccount, "write")!).includes(WRITER_TIDY2_ASK_TO));
});

Deno.test("從正式入口：寫卡提示詞第二批開：卡片照抄新加的字就拿掉那張（沒開不比）；說明整句照抄 B28 新寫法就不給那張的說明", async () => {
  for (
    const sentinel of [
      WRITER_TIDY2_WRITER_SENTINELS[0],
      WRITER_TIDY2_WRITER_SENTINELS[7],
    ]
  ) {
    const copied = (card: number) => card === 2 ? `嗯 ${sentinel}` : undefined;
    const off = await analyze({ env: {}, cardText: copied });
    const on = await analyze({ env: TIDY2_ON, cardText: copied });
    assertEquals(cardEvents(on).length, cardEvents(off).length - 1, sentinel);
  }
  const explained = (card: number) =>
    card === 1 ? `這張照著寫：${WRITER_TIDY2_ENTRY_WRITING.B28}。` : undefined;
  const off = await analyze({ env: {}, ...b28Args, explainText: explained });
  const on = await analyze({
    env: TIDY2_ON,
    ...b28Args,
    explainText: explained,
  });
  assertEquals(explainEvents(on).length, explainEvents(off).length - 1);
});

// ── 這一版四個開關一起開 ──────────────────────────────────────────────────────

const ALL_PHASE3_ON = {
  ...JOKE_GATE_ON,
  ...OPEN_WINDOW_ON,
  ...SWEET_TWO_ON,
  ...TIDY2_ON,
};

Deno.test("從正式入口：這一版四個開關一起開（加甜話短回，第二階段照線上）——分享生活、撒嬌、她問他想找什麼都照常出卡與說明、沒有錯誤；排了幾張就送出幾張", async () => {
  const scenarios: [string, { messages?: readonly Msg[]; read?: Rec }][] = [
    ["分享生活", {}],
    ["撒嬌", sweetArgs],
    ["她問他想找什麼", b28Args],
  ];
  for (const [label, args] of scenarios) {
    const out = await analyze({ env: ALL_PHASE3_ON, ...args });
    assertEquals(out.status, 200, label);
    assertEquals(
      out.events.filter((e) => e.type === "analysis.error").length,
      0,
      label,
    );
    const planned = specLines(out).length;
    assert(planned >= 2, label);
    assertEquals(cardEvents(out).length, planned, label);
    assertEquals(explainEvents(out).length, planned, label);
  }
  // 撒嬌：兩張；分享生活：沒有帶張力。
  const sweet = await analyze({ env: ALL_PHASE3_ON, ...sweetArgs });
  assertEquals(specLines(sweet).length, 2);
  const daily = await analyze({ env: ALL_PHASE3_ON });
  assertEquals(specLines(daily).map(taskOf).includes("帶張力"), false);
});
