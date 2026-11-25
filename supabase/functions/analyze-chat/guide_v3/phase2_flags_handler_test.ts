// 修改規格第 2 版（Bruce 2026-11-24；docs/plans/2026-11-24-reply-card-phase2-spec.md）的開關，從正式入口走（guide_v3/
// v3_stream_harness.ts：假 Supabase、假模型）：env 每次請求設定。每個開關都測——開著時送給模型的請求哪裡變了；沒設、off、test 但
// 不是測試帳號、打錯、兩段式沒開時，每一個請求都跟沒設一字不差。對話全部新寫，事件照種類找。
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
  DIRECTION_TEXT,
  WRITER_TIDY_TWO_PEOPLE_TEXT,
} from "./card_directions.ts";
import {
  AWKWARD_FIX_ENTRY_SENTINELS,
  AWKWARD_FIX_ENTRY_WRITING,
  PRAISE_TEXT,
  WRITER_SCOPED_BALL_TITLE,
  WRITER_SCOPED_POINTER,
  WRITER_SCOPED_SECTION_TITLE,
  WRITER_SCOPED_WRITER_SENTINELS,
  WRITER_TIDY_ENTRY_WRITING,
  WRITER_TIDY_EXPLAIN_SENTINELS,
  WRITER_TIDY_LIGHT_PRAISE_TEXT,
  WRITER_TIDY_WRITER_SENTINELS,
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

type Msg = { isFromMe: boolean; content: string };
type Rec = Record<string, unknown>;

/// 還沒交往、他只傳過一則：她講部門聚餐，三句都值得接（句子全新）。
const MESSAGES: readonly Msg[] = [
  { isFromMe: true, content: "你們部門聚餐辦在哪" },
  { isFromMe: false, content: "在公司附近那家熱炒" },
  { isFromMe: false, content: "結果主管唱歌唱到停不下來" },
  { isFromMe: false, content: "我們笑到肚子痛" },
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
  readForUser: "她聊得很開心，一口氣講了三件事。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [
    { line: 3, label: "笑到肚子痛", kind: "情感" },
    { line: 1, label: "熱炒", kind: "其他" },
    { line: 2, label: "主管唱歌", kind: "其他" },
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

/// 線上的組合（tools/v3-card-variety-blackbox/run.ts LIVE_ENV，加走向與去尷尬；對象記憶、上一輪、關係訊號、口吻與斷句、
/// 改字這幾個跟這裡要測的無關，關著）。這一版的新開關預設都不設。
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
  ANALYZE_GUIDE_V3_ASK_BUDGET: undefined,
  ANALYZE_GUIDE_V3_NO_AUTO_SEED: undefined,
  ANALYZE_GUIDE_V3_WRITER_TIDY: undefined,
  ANALYZE_GUIDE_V3_WRITER_SCOPED: undefined,
  ANALYZE_GUIDE_V3_WRITER_EFFORT: undefined,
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
  /// 寫卡被輸出上限切斷：寫完前幾張之後（cards），再寫到一半的 tail（沒給就沒有），然後 max_tokens。沒給就照常寫完。
  readonly cutOff?: { readonly cards: number; readonly tail?: string };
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
          const lines = Array.from({ length: n }, (_, i) =>
            JSON.stringify({
              card: i + 1,
              messages: [
                args.cardText?.(i + 1) ?? `也太好笑了吧 第 ${i + 1} 張`,
              ],
              hasInventedDetail: false,
            }));
          return Promise.resolve(
            args.cutOff
              ? fakeWriteResponse(lines.slice(0, args.cutOff.cards), {
                stopReason: "max_tokens",
                tail: args.cutOff.tail,
              })
              : fakeWriteResponse(lines),
          );
        }
        case "explain": {
          const slots = [...userText(body).matchAll(/### 第 (\d+) 張/g)].map((
            m,
          ) => Number(m[1]));
          return Promise.resolve(
            fakeExplainResponse(
              slots.map((card) => ({
                card,
                text: args.explainText?.(card) ?? `第 ${card} 張的道理。`,
              })),
            ),
          );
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
const sameBody = (a: V3HarnessOutcome, b: V3HarnessOutcome, stage: string) =>
  JSON.stringify(bodyOf(a, stage)) === JSON.stringify(bodyOf(b, stage));
const STAGES = ["read", "write", "explain"] as const;

/// 一個開關的共通檢查：off、test 但不是測試帳號、打錯（true）都跟沒設一字不差；兩段式沒開時開了也沒作用。
/// env：要這個開關有作用得先開的其他開關（不自動排種子要寫卡除雷也開），沒給就是線上的組合。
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

/// 規格行印的問句額度（後面可能還接「切入點要跟前面同規格的卡不同」）。
const budgetOf = (line: string) =>
  line.includes("｜不問問題") ? 0 : line.includes("｜問句最多 1 個") ? 1 : -1;

// ── 刀 1：問句額度（ANALYZE_GUIDE_V3_ASK_BUDGET）──────────────────────────────

Deno.test("從正式入口：ANALYZE_GUIDE_V3_ASK_BUDGET=on：讀局面、寫卡的系統提示詞、說明的請求一字不差；規格只有第一張接住與帶張力從「問句最多 1 個」變成「不問問題」，張數與其他字不變", async () => {
  const on = await analyze({ env: { ANALYZE_GUIDE_V3_ASK_BUDGET: "on" } });
  const off = await analyze({ env: {} });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, off, "read"));
  assert(sameBody(on, off, "explain"));
  assertEquals(
    systemOf(bodyOf(on, "write")!),
    systemOf(bodyOf(off, "write")!),
  );
  // 接住、帶張力、問下去、接另一則、兩個人。
  assertEquals(specLines(off).map(budgetOf), [1, 1, 1, 1, 0]);
  assertEquals(specLines(on).map(budgetOf), [0, 0, 1, 1, 0]);
  const strip = (lines: string[]) =>
    lines.map((l) => l.replace(/｜(不問問題|問句最多 1 個)/, ""));
  assertEquals(strip(specLines(on)), strip(specLines(off)));
  // 規格以外的使用者訊息一字不差。
  const rest = (out: V3HarnessOutcome) =>
    userText(bodyOf(out, "write")!).split("\n").filter((l) =>
      !/^\d\. 任務：/.test(l)
    );
  assertEquals(rest(on), rest(off));
  const cards = (out: V3HarnessOutcome) =>
    out.events.filter((e) => e.type === "analysis.card").length;
  assertEquals(cards(on), 5);
  assertEquals(cards(off), 5);
});

Deno.test("從正式入口：問句額度沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_ASK_BUDGET");
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_ASK_BUDGET: "test" },
    email: TEST_EMAILS[0],
  });
  assertEquals(testAccount.status, 200);
  assertEquals(specLines(testAccount).map(budgetOf), [0, 0, 1, 1, 0]);
});

Deno.test("從正式入口：問句額度開、她冷冷回一句（黃燈）：沒開排「問下去」，開了不排，三張都不問", async () => {
  const messages = [
    { isFromMe: true, content: "面試結果出來了嗎" },
    { isFromMe: false, content: "還沒 再等等吧" },
  ];
  const read = {
    ...READ,
    light: "yellow",
    replyWillingness: "low",
    worthyBallCount: 1,
    matchedEntries: ["B05"],
    readForUser: "她回得短，還在觀望。",
    worthyLines: [{ line: 1, label: "還沒", kind: "其他" }],
  };
  const off = await analyze({ env: {}, messages, read });
  const on = await analyze({
    env: { ANALYZE_GUIDE_V3_ASK_BUDGET: "on" },
    messages,
    read,
  });
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  assertEquals(specLines(off).map(budgetOf), [1, 1, 0]);
  assert(specLines(off)[1].includes("才順著問一個她一句就能回的小問題"));
  assertEquals(specLines(on).map(budgetOf), [0, 0, 0]);
  assertEquals(
    specLines(on).some((l) => l.includes("才順著問一個她一句就能回的小問題")),
    false,
  );
});

Deno.test("從正式入口：問句額度開、走向沒開：排卡照舊（沒有走向），只有問句額度換新的", async () => {
  const noDirections = { ANALYZE_GUIDE_V3_DIRECTIONS: undefined };
  const on = await analyze({
    env: { ...noDirections, ANALYZE_GUIDE_V3_ASK_BUDGET: "on" },
  });
  const off = await analyze({ env: noDirections });
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  assertEquals(specLines(off).map(budgetOf), [1, 1, 1, 1, 1]);
  assertEquals(specLines(on).map(budgetOf), [0, 0, 0, 0, 0]);
  assertEquals(specLines(on).some((l) => l.includes("接下來：")), false);
});

// ── 刀 4：聊開了不自動排種子（ANALYZE_GUIDE_V3_NO_AUTO_SEED）──────────────────
// 同一個請求寫卡除雷也生效才有作用（stream_flow.ts）：種子拿掉之後會多排「兩個人」，它的新寫法在寫卡除雷。

const TIDY_ON = { ANALYZE_GUIDE_V3_WRITER_TIDY: "on" };
const NO_AUTO_SEED_ON = { ANALYZE_GUIDE_V3_NO_AUTO_SEED: "on" };

/// 兩邊各講過兩輪的日常：她說假日去市集擺攤（句子全新）。
const LONG_MESSAGES: readonly Msg[] = [
  { isFromMe: true, content: "假日都在忙什麼" },
  { isFromMe: false, content: "最近假日都去市集擺攤" },
  { isFromMe: true, content: "賣什麼啊" },
  { isFromMe: false, content: "賣自己做的手工皂 上週差點賣完" },
];
const LONG_READ: Rec = {
  ...READ,
  worthyBallCount: 1,
  readForUser: "她聊到自己在做的事，講得很起勁。",
  worthyLines: [{ line: 1, label: "手工皂", kind: "其他" }],
};
const taskOf = (line: string) => line.match(/^\d\. 任務：([^｜]+)/)?.[1];

Deno.test("從正式入口：ANALYZE_GUIDE_V3_NO_AUTO_SEED=on（寫卡除雷也開、兩邊各講過兩輪）：讀局面與寫卡的系統提示詞跟只開寫卡除雷一字不差；沒開第一張是推進（種子），開了第一張是接住、整組沒有推進；這一題走向夠分，張數不變", async () => {
  const long = { messages: LONG_MESSAGES, read: LONG_READ };
  const off = await analyze({ env: TIDY_ON, ...long });
  const on = await analyze({
    env: { ...TIDY_ON, ...NO_AUTO_SEED_ON },
    ...long,
  });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, off, "read"));
  assertEquals(
    systemOf(bodyOf(on, "write")!),
    systemOf(bodyOf(off, "write")!),
  );
  assertEquals(specLines(off).map(taskOf), [
    "推進（種子）",
    "接住",
    "帶張力",
    "接住",
  ]);
  assertEquals(specLines(on).map(taskOf), ["接住", "帶張力", "接住", "接住"]);
  assertEquals(userText(bodyOf(on, "write")!).includes("種子"), false);
  const cards = (out: V3HarnessOutcome) =>
    out.events.filter((e) => e.type === "analysis.card").length;
  assertEquals(cards(on), cards(off));
});

Deno.test("從正式入口：不自動排種子（寫卡除雷也開）沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  const long = { messages: LONG_MESSAGES, read: LONG_READ };
  await assertFlagGated("ANALYZE_GUIDE_V3_NO_AUTO_SEED", {
    env: TIDY_ON,
    ...long,
  });
  const testAccount = await analyze({
    env: { ...TIDY_ON, ANALYZE_GUIDE_V3_NO_AUTO_SEED: "test" },
    email: TEST_EMAILS[0],
    ...long,
  });
  assertEquals(testAccount.status, 200);
  assertEquals(specLines(testAccount).map(taskOf)[0], "接住");
});

Deno.test("從正式入口：不自動排種子與寫卡除雷各種混合設定（各自沒設、off、test、on；一般帳號與測試帳號）：兩個在同一個請求都生效才拿掉種子，這時「兩個人」一定是新寫法；寫卡除雷沒生效時，不自動排種子設成什麼都跟沒設一字不差", async () => {
  const long = { messages: LONG_MESSAGES, read: LONG_READ };
  const VALUES = [undefined, "off", "test", "on"] as const;
  for (const email of [undefined, TEST_EMAILS[0]]) {
    const account = email ? { email } : {};
    const effective = (value: string | undefined) =>
      value === "on" || (value === "test" && email !== undefined);
    for (const tidy of VALUES) {
      const without = await analyze({
        env: { ANALYZE_GUIDE_V3_WRITER_TIDY: tidy },
        ...account,
        ...long,
      });
      assertEquals(without.status, 200);
      assertEquals(specLines(without).map(taskOf)[0], "推進（種子）");
      for (const seed of VALUES) {
        const label = `${
          email ? "測試帳號" : "一般帳號"
        }：不自動排種子=${seed}、寫卡除雷=${tidy}`;
        const out = await analyze({
          env: {
            ANALYZE_GUIDE_V3_WRITER_TIDY: tidy,
            ANALYZE_GUIDE_V3_NO_AUTO_SEED: seed,
          },
          ...account,
          ...long,
        });
        assertEquals(out.status, 200, label);
        if (!(effective(seed) && effective(tidy))) {
          for (const stage of STAGES) {
            assert(sameBody(out, without, stage), `${label}／${stage}`);
          }
          continue;
        }
        assertEquals(
          specLines(out).map(taskOf),
          ["接住", "帶張力", "接住", "接住"],
          label,
        );
        const user = userText(bodyOf(out, "write")!);
        assert(user.includes(`接下來：${WRITER_TIDY_TWO_PEOPLE_TEXT}`), label);
        assertEquals(user.includes(DIRECTION_TEXT.兩個人), false, label);
        assertEquals(user.includes("種子"), false, label);
      }
    }
  }
});

Deno.test("從正式入口：不自動排種子開（寫卡除雷也開）、她開窗：推進（具體邀約）照排第一張，每一個請求都跟只開寫卡除雷一字不差", async () => {
  const open = {
    messages: LONG_MESSAGES,
    read: { ...LONG_READ, herMove: "開窗", matchedEntries: ["B13"] },
  };
  const off = await analyze({ env: TIDY_ON, ...open });
  const on = await analyze({
    env: { ...TIDY_ON, ...NO_AUTO_SEED_ON },
    ...open,
  });
  assertEquals(specLines(on).map(taskOf)[0], "推進（具體邀約）");
  for (const stage of STAGES) assert(sameBody(on, off, stage), stage);
});

Deno.test("從正式入口：問句額度與不自動排種子的四種組合（不自動排種子一律跟寫卡除雷一起開）——聊開了、綠燈、標到 B05、她直接問他、這一輪三則都值得接：都沒開 5 張、單開各 4 張、一起開 3 張，排了幾張就送出幾張", async () => {
  const cold = {
    messages: [
      { isFromMe: true, content: "今天起得來嗎" },
      { isFromMe: false, content: "起得來啊 六點就去游泳了" },
      { isFromMe: true, content: "六點也太早" },
      { isFromMe: false, content: "習慣了" },
      { isFromMe: false, content: "下午還有課" },
      { isFromMe: false, content: "你呢" },
    ],
    read: {
      ...READ,
      matchedEntries: ["B05"],
      readForUser: "她回得短，但有反問你。",
      worthyLines: [
        { line: 3, label: "反問", kind: "問他" },
        { line: 1, label: "習慣了", kind: "其他" },
        { line: 2, label: "下午有課", kind: "其他" },
      ],
    },
  };
  const ASK = { ANALYZE_GUIDE_V3_ASK_BUDGET: "on" };
  const combos: [string, Record<string, string>, string[]][] = [
    ["都沒開", {}, ["推進（種子）", "接住", "帶張力", "接住", "接住"]],
    ["只開問句額度", ASK, ["推進（種子）", "接住", "帶張力", "接住"]],
    ["只開不自動排種子", { ...TIDY_ON, ...NO_AUTO_SEED_ON }, [
      "接住",
      "帶張力",
      "接住",
      "接住",
    ]],
    ["兩個都開", { ...ASK, ...TIDY_ON, ...NO_AUTO_SEED_ON }, [
      "接住",
      "帶張力",
      "接住",
    ]],
  ];
  for (const [label, env, tasks] of combos) {
    const out = await analyze({ env, ...cold });
    assertEquals(out.status, 200, label);
    assertEquals(specLines(out).map(taskOf), tasks, label);
    assertEquals(
      out.events.filter((e) => e.type === "analysis.card").length,
      tasks.length,
      label,
    );
    assertEquals(out.finalResult?.partial, false, label);
  }
});

// ── 字 1–6、9：寫卡除雷（ANALYZE_GUIDE_V3_WRITER_TIDY）────────────────────────

const traceOf = (out: V3HarnessOutcome) =>
  out.finalResult?.guideV3Trace as {
    removed: { slot: number; reason: string }[];
    twoStage: { explain: { removed: { card: number; reason: string }[] } };
  };

Deno.test("從正式入口：ANALYZE_GUIDE_V3_WRITER_TIDY=on：讀局面的請求一字不差；寫卡的系統提示詞只換七行；使用者訊息少了整段「## 稱讚」、「兩個人」的接下來換新的，其他字不變", async () => {
  const on = await analyze({ env: TIDY_ON });
  const off = await analyze({ env: {} });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, off, "read"));
  const onSystem = systemOf(bodyOf(on, "write")!).split("\n");
  const offSystem = systemOf(bodyOf(off, "write")!).split("\n");
  assertEquals(onSystem.length, offSystem.length);
  const changed = offSystem.flatMap((line, i) =>
    line === onSystem[i] ? [] : [onSystem[i]]
  );
  assertEquals(changed.length, 7);
  assertEquals(changed[1], "**寫卡時留意**");
  assert(changed[0].includes("接住就夠，有真的反應再加，不硬加。"));
  assert(changed[6].startsWith("- messages 通常 1 則；"));
  const onUser = userText(bodyOf(on, "write")!);
  const offUser = userText(bodyOf(off, "write")!);
  assert(offUser.includes(`## 稱讚\n${PRAISE_TEXT.light}\n\n`));
  assertEquals(onUser.includes("## 稱讚"), false);
  assert(offUser.includes(`接下來：${DIRECTION_TEXT.兩個人}`));
  assertEquals(
    onUser,
    offUser.replace(`## 稱讚\n${PRAISE_TEXT.light}\n\n`, "").replace(
      DIRECTION_TEXT.兩個人,
      WRITER_TIDY_TWO_PEOPLE_TEXT,
    ),
  );
  // 說明：她沒傳自拍也沒討看法，稱讚那一段同樣不帶；其他字不變。
  const onExplain = userText(bodyOf(on, "explain")!);
  const offExplain = userText(bodyOf(off, "explain")!);
  assertEquals(
    onExplain,
    offExplain.replace(`## 稱讚\n${PRAISE_TEXT.light}\n\n`, ""),
  );
  assertEquals(
    systemOf(bodyOf(on, "explain")!),
    systemOf(bodyOf(off, "explain")!),
  );
  const cards = (out: V3HarnessOutcome) =>
    out.events.filter((e) => e.type === "analysis.card").length;
  assertEquals(cards(on), cards(off));
});

Deno.test("從正式入口：寫卡除雷沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_WRITER_TIDY");
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_WRITER_TIDY: "test" },
    email: TEST_EMAILS[0],
  });
  assertEquals(testAccount.status, 200);
  assert(
    systemOf(bodyOf(testAccount, "write")!).includes("**寫卡時留意**"),
  );
});

/// 她傳自拍、問他有沒有加分，也誇了他（讀局面標到 B04、B22、B44）。
const SELFIE_MESSAGES: readonly Msg[] = [
  { isFromMe: true, content: "新髮型照片呢" },
  { isFromMe: false, content: "[照片：她在髮廊鏡子前的自拍]" },
  { isFromMe: false, content: "你上次說適合短髮 真的被你說中" },
  { isFromMe: false, content: "那我這樣有加分嗎" },
];
const SELFIE_READ: Rec = {
  ...READ,
  herMove: "問他意見",
  worthyBallCount: 2,
  matchedEntries: ["B04", "B22", "B44"],
  readForUser: "她剪了新髮型，想聽你怎麼說。",
  worthyLines: [
    { line: 3, label: "有加分嗎", kind: "問他" },
    { line: 2, label: "被你說中", kind: "其他" },
    { line: 1, label: "自拍", kind: "照片或貼圖" },
  ],
};

Deno.test("從正式入口：寫卡除雷開、她傳自拍又討看法（B04、B22、B44）：寫卡帶「## 稱讚」那一段但沒有例句、B44 是新寫法；說明的條目跟寫卡一致（B44 新寫法、B04 去尷尬版），稱讚也沒有例句", async () => {
  const selfie = { messages: SELFIE_MESSAGES, read: SELFIE_READ };
  const on = await analyze({ env: TIDY_ON, ...selfie });
  const off = await analyze({ env: {}, ...selfie });
  assertEquals(on.status, 200);
  assert(sameBody(on, off, "read"));
  const onUser = userText(bodyOf(on, "write")!);
  const offUser = userText(bodyOf(off, "write")!);
  assert(onUser.includes(`## 稱讚\n${WRITER_TIDY_LIGHT_PRAISE_TEXT}\n`));
  assertEquals(onUser.includes("美啊"), false);
  assert(offUser.includes("美啊 已戀愛"));
  assert(onUser.includes(`：${WRITER_TIDY_ENTRY_WRITING.B44}\n`));
  assertEquals(onUser.includes("願意踩雷"), false);
  assert(offUser.includes("願意踩雷這點我很欣賞"));
  // 寫卡看到的 B04 開不開都是去尷尬版（去尷尬開著）。
  assert(onUser.includes(`：${AWKWARD_FIX_ENTRY_WRITING.B04}\n`));
  assert(offUser.includes(`：${AWKWARD_FIX_ENTRY_WRITING.B04}\n`));
  // 說明：沒開時 B04、B44 是說明書原文、稱讚帶例句；開了跟寫卡一致。
  const onExplain = userText(bodyOf(on, "explain")!);
  const offExplain = userText(bodyOf(off, "explain")!);
  assert(offExplain.includes("不急著回誇"));
  assert(offExplain.includes("願意踩雷這點我很欣賞"));
  assert(offExplain.includes("美啊 已戀愛"));
  assert(onExplain.includes(`：${AWKWARD_FIX_ENTRY_WRITING.B04}\n`));
  assert(onExplain.includes(`：${WRITER_TIDY_ENTRY_WRITING.B44}\n`));
  assert(onExplain.includes(`## 稱讚\n${WRITER_TIDY_LIGHT_PRAISE_TEXT}\n`));
  for (const gone of ["不急著回誇", "願意踩雷", "美啊"]) {
    assertEquals(onExplain.includes(gone), false, gone);
  }
});

Deno.test("從正式入口：寫卡除雷開：卡片照抄新換的句子就拿掉那張（沒開不比）；正常的卡照送", async () => {
  for (const sentinel of WRITER_TIDY_WRITER_SENTINELS) {
    const leaky = (card: number) => card === 2 ? `好啊 ${sentinel}` : undefined;
    const on = await analyze({ env: TIDY_ON, cardText: leaky });
    assertEquals(
      traceOf(on).removed.map((r) => [r.slot, r.reason]),
      [[2, "prompt_leak"]],
      sentinel,
    );
  }
  const leaky = (card: number) =>
    card === 2 ? `好啊 ${WRITER_TIDY_WRITER_SENTINELS[0]}` : undefined;
  assertEquals(
    traceOf(await analyze({ env: {}, cardText: leaky })).removed,
    [],
  );
  // 第 2 張是兩個人在討論改劇本時講得通的話（主審第 1 輪 P3）：不是照抄，照送。
  const natural = await analyze({
    env: TIDY_ON,
    cardText: (card) =>
      card === 1
        ? "主管也太會唱 下次我們一起去聽"
        : card === 2
        ? "那段就一句帶過，不憑空造場景"
        : "笑到肚子痛也太誇張",
  });
  assertEquals(traceOf(natural).removed, []);
  assertEquals(
    natural.events.filter((e) => e.type === "analysis.card").length,
    specLines(natural).length,
  );
});

Deno.test("從正式入口：寫卡除雷開：說明照抄條目的新寫法就不給那一張的說明（沒開不比）；B04 那一句要去尷尬也開才比", async () => {
  const selfie = { messages: SELFIE_MESSAGES, read: SELFIE_READ };
  const copied = (text: string) => (card: number) =>
    card === 1 ? `這張${text}。` : undefined;
  for (const sentinel of WRITER_TIDY_EXPLAIN_SENTINELS) {
    const on = await analyze({
      env: TIDY_ON,
      explainText: copied(sentinel),
      ...selfie,
    });
    assertEquals(
      traceOf(on).twoStage.explain.removed,
      [{ card: 1, reason: "blocked" }],
      sentinel,
    );
    const off = await analyze({
      env: {},
      explainText: copied(sentinel),
      ...selfie,
    });
    assertEquals(traceOf(off).twoStage.explain.removed, [], sentinel);
  }
  const b04 = AWKWARD_FIX_ENTRY_SENTINELS[0];
  const both = await analyze({
    env: TIDY_ON,
    explainText: copied(b04),
    ...selfie,
  });
  assertEquals(traceOf(both).twoStage.explain.removed, [{
    card: 1,
    reason: "blocked",
  }]);
  // 去尷尬沒開時說明看到的 B04 是說明書原文，不比那一句。
  const tidyOnly = await analyze({
    env: { ...TIDY_ON, ANALYZE_GUIDE_V3_AWKWARD_FIX: undefined },
    explainText: copied(b04),
    ...selfie,
  });
  assertEquals(traceOf(tidyOnly).twoStage.explain.removed, []);
});

// ── 字 7、字 8：只帶這一輪用得到的段落（ANALYZE_GUIDE_V3_WRITER_SCOPED）──────────

const SCOPED_ON = { ANALYZE_GUIDE_V3_WRITER_SCOPED: "on" };
/// 使用者訊息裡那一段（標題到下一個「## 」之前）。
const scopedSection = (out: V3HarnessOutcome) => {
  const user = userText(bodyOf(out, "write")!);
  const at = user.indexOf(WRITER_SCOPED_SECTION_TITLE);
  return at === -1 ? null : user.slice(at, user.indexOf("\n\n## ", at));
};

Deno.test("從正式入口：ANALYZE_GUIDE_V3_WRITER_SCOPED=on：讀局面與說明的請求一字不差；寫卡系統提示詞少了任務定義與「她丟來的球」、多一句指引；使用者訊息多一段，只列這一輪排到的接住、帶張力與她這種球的接法，卡片規格不變", async () => {
  const on = await analyze({ env: SCOPED_ON });
  const off = await analyze({ env: {} });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, off, "read"));
  assert(sameBody(on, off, "explain"));
  const onSystem = systemOf(bodyOf(on, "write")!);
  const offSystem = systemOf(bodyOf(off, "write")!);
  assert(offSystem.includes(`**${WRITER_SCOPED_BALL_TITLE}**`));
  assert(offSystem.includes("- **推進**：照程式給的動作寫。"));
  assertEquals(onSystem.includes(WRITER_SCOPED_BALL_TITLE), false);
  assert(onSystem.includes(`**任務**\n\n${WRITER_SCOPED_POINTER}\n\n`));
  for (const gone of ["- **接住**：", "- **推進**：", "手法輪流用", "種子："]) {
    assertEquals(onSystem.includes(gone), false, gone);
  }
  assert([...offSystem].length - [...onSystem].length > 1000);
  // 這一輪排了接住、帶張力（沒有推進、共鳴、收），她在分享生活、傳了三則。
  assertEquals(scopedSection(off), null);
  const section = scopedSection(on)!.split("\n");
  assertEquals(
    section.filter((l) => !l.startsWith("  - ")).map((l) =>
      l.match(/^- (?:\*\*)?([^*：（]+)/)?.[1] ?? l
    ),
    [
      WRITER_SCOPED_SECTION_TITLE,
      "接住",
      "帶張力",
      "生活、事情",
      "一輪連發多句",
    ],
  );
  assert(section.some((l) => l.startsWith("  - 手法輪流用：")));
  // 每一行都是沒開時系統提示詞裡原本就有的字。
  for (const line of section.slice(1)) assert(offSystem.includes(line), line);
  // 其他字不變：拿掉那一段就等於沒開。
  const onUser = userText(bodyOf(on, "write")!);
  assertEquals(
    onUser.replace(`${scopedSection(on)}\n\n`, ""),
    userText(bodyOf(off, "write")!),
  );
  assertEquals(specLines(on), specLines(off));
  const cards = (out: V3HarnessOutcome) =>
    out.events.filter((e) => e.type === "analysis.card").length;
  assertEquals(cards(on), cards(off));
});

Deno.test("從正式入口：只帶這一輪用得到的段落沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_WRITER_SCOPED");
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_WRITER_SCOPED: "test" },
    email: TEST_EMAILS[0],
  });
  assertEquals(testAccount.status, 200);
  assert(scopedSection(testAccount) !== null);
});

Deno.test("從正式入口：只帶這一輪用得到的段落開、她心情差（只排共鳴）：寫卡的兩份提示詞裡都看不到帶張力的手法清單與推進的寫法", async () => {
  const messages = [
    { isFromMe: true, content: "今天還順利嗎" },
    { isFromMe: false, content: "超不順 客戶臨時改需求 整個下午白做" },
  ];
  const read = {
    ...READ,
    herMove: "情緒",
    herMoodBad: true,
    worthyBallCount: 1,
    matchedEntries: ["B01"],
    readForUser: "她今天工作很不順，心情不好。",
    worthyLines: [{ line: 1, label: "白做", kind: "情感" }],
  };
  const off = await analyze({ env: {}, messages, read });
  const on = await analyze({ env: SCOPED_ON, messages, read });
  assertEquals(on.status, 200);
  const offWrite = bodyOf(off, "write")!;
  const onWrite = bodyOf(on, "write")!;
  // 沒開：只排共鳴，系統提示詞照樣帶帶張力與推進的整段。
  assert(systemOf(offWrite).includes("手法輪流用"));
  assert(systemOf(offWrite).includes("  - 種子："));
  const whole = `${systemOf(onWrite)}\n${userText(onWrite)}`;
  for (
    const gone of ["手法輪流用", "  - 種子：", "- **帶張力**：", "- **推進**："]
  ) {
    assertEquals(whole.includes(gone), false, gone);
  }
  const section = scopedSection(on)!.split("\n");
  assertEquals(section.length, 2);
  assert(section[1].startsWith("- **共鳴**："));
  assertEquals(specLines(on), specLines(off));
});

Deno.test("從正式入口：只帶這一輪用得到的段落開：卡片照抄新加的指引或標題就拿掉那張（沒開不比）", async () => {
  for (const sentinel of WRITER_SCOPED_WRITER_SENTINELS) {
    const leaky = (card: number) => card === 3 ? `好啊 ${sentinel}` : undefined;
    assertEquals(
      traceOf(await analyze({ env: SCOPED_ON, cardText: leaky })).removed.map((
        r,
      ) => [r.slot, r.reason]),
      [[3, "prompt_leak"]],
      sentinel,
    );
    assertEquals(
      traceOf(await analyze({ env: {}, cardText: leaky })).removed,
      [],
      sentinel,
    );
  }
});

Deno.test("從正式入口：寫卡除雷與只帶這一輪用得到的段落一起開：那一段的接住是除雷後的寫法，系統提示詞兩種改法都在", async () => {
  const on = await analyze({ env: { ...TIDY_ON, ...SCOPED_ON } });
  assertEquals(on.status, 200);
  const system = systemOf(bodyOf(on, "write")!);
  assert(system.includes("**寫卡時留意**"));
  assert(system.includes(WRITER_SCOPED_POINTER));
  const section = scopedSection(on)!;
  assert(
    section.includes(
      "- **接住**：先接受她給的話題和設定。接住就夠，有真的反應再加，不硬加。",
    ),
  );
  assertEquals(section.includes("再往上加他的反應或看法"), false);
});

// ── 思考量：寫卡提高思考量（ANALYZE_GUIDE_V3_WRITER_EFFORT）──────────────────────

const EFFORT_ON = { ANALYZE_GUIDE_V3_WRITER_EFFORT: "on" };
const effortOf = (body: Rec) =>
  (body.output_config as { effort?: string } | undefined)?.effort;

Deno.test("從正式入口：ANALYZE_GUIDE_V3_WRITER_EFFORT=on：只有寫卡那一次的 effort 從 low 變 medium、max_tokens 從 6500 變 10500；寫卡的提示詞與讀局面、說明的請求一字不差", async () => {
  const on = await analyze({ env: EFFORT_ON });
  const off = await analyze({ env: {} });
  assertEquals(on.status, 200);
  assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(on, off, "read"));
  assert(sameBody(on, off, "explain"));
  const onWrite = bodyOf(on, "write")!;
  const offWrite = bodyOf(off, "write")!;
  assertEquals(effortOf(offWrite), "low");
  assertEquals(offWrite.max_tokens, 6500);
  assertEquals(effortOf(onWrite), "medium");
  assertEquals(onWrite.max_tokens, 10500);
  assertEquals(onWrite.thinking, offWrite.thinking);
  const rest = ({ output_config: _o, max_tokens: _m, ...others }: Rec) =>
    JSON.stringify(others);
  assertEquals(rest(onWrite), rest(offWrite));
  // 讀局面與說明照舊是 low。
  assertEquals(effortOf(bodyOf(on, "read")!), "low");
  assertEquals(effortOf(bodyOf(on, "explain")!), "low");
  const cards = (out: V3HarnessOutcome) =>
    out.events.filter((e) => e.type === "analysis.card").length;
  assertEquals(cards(on), cards(off));
});

Deno.test("從正式入口：寫卡思考量沒設、off、test 但不是測試帳號、打錯、兩段式沒開：每一個請求都跟沒設一字不差；test 加測試帳號就開", async () => {
  await assertFlagGated("ANALYZE_GUIDE_V3_WRITER_EFFORT");
  const testAccount = await analyze({
    env: { ANALYZE_GUIDE_V3_WRITER_EFFORT: "test" },
    email: TEST_EMAILS[0],
  });
  assertEquals(testAccount.status, 200);
  assertEquals(effortOf(bodyOf(testAccount, "write")!), "medium");
});

// 思考和卡片共用同一個輸出上限。被切斷的處理跟這個開關無關（開不開都一樣），但思考量提高之後比較可能碰到，兩條路徑都鎖住
//（主審第 1 輪 P3）。
const HALF_CARD = '{"card": 1, "messages": ["也太好';
const chargesOf = (out: V3HarnessOutcome) =>
  out.rpcs.filter((r) => r.fn === "charge_stream_analysis_run_v3");
const eventTypes = (out: V3HarnessOutcome) => out.events.map((e) => e.type);

Deno.test("從正式入口：寫卡在第一張卡送出之前就被輸出上限切斷（一個字都還沒寫、或第一張寫到一半）：整次失敗、不扣額度、沒有卡也沒有判讀，不換備援模型也不打說明", async () => {
  for (const env of [{}, EFFORT_ON]) {
    for (
      const cutOff of [{ cards: 0 }, { cards: 0, tail: HALF_CARD }]
    ) {
      const label = JSON.stringify({ env, cutOff });
      const out = await analyze({ env, cutOff });
      assertEquals(out.status, 200, label);
      const last = out.events.at(-1)!;
      assertEquals(last.type, "analysis.error", label);
      assertEquals(last.code, "STREAM_MAX_TOKENS", label);
      assertEquals(last.recoverable, true, label);
      assert(String(last.message).includes("本次不會扣額度"), label);
      for (
        const type of [
          "analysis.read",
          "analysis.card",
          "analysis.card_explain",
          "analysis.done",
        ]
      ) {
        assertEquals(
          eventTypes(out).includes(type),
          false,
          `${label}／${type}`,
        );
      }
      assertEquals(chargesOf(out), [], label);
      assertEquals(out.finalResult, null, label);
      assertEquals(
        out.modelBodies.map((b) => [v3HarnessStage(b), b.model]),
        [["read", "claude-sonnet-5-5"], ["write", "claude-sonnet-5-5"]],
        label,
      );
    }
  }
});

Deno.test("從正式入口：寫卡送出第一張之後才被輸出上限切斷（寫到一半、剛好寫完最後一張）：已送出的卡留著、額度照原本規則扣一次，結果標 partial、記下 STREAM_MAX_TOKENS，說明照送出的那幾張寫", async () => {
  for (const env of [{}, EFFORT_ON]) {
    const full = await analyze({ env });
    const planned = specLines(full).length;
    assertEquals(planned, 5);
    assertEquals(full.finalResult?.partial, false);
    for (
      const cutOff of [
        { cards: 1 },
        { cards: 2, tail: HALF_CARD },
        { cards: planned },
      ]
    ) {
      const label = JSON.stringify({ env, cutOff });
      const out = await analyze({ env, cutOff });
      assertEquals(out.status, 200, label);
      assertEquals(out.events.at(-1)!.type, "analysis.done", label);
      assertEquals(eventTypes(out).includes("analysis.error"), false, label);
      assertEquals(
        out.events.filter((e) => e.type === "analysis.card").map((e) => e.slot),
        Array.from({ length: cutOff.cards }, (_, i) => i + 1),
        label,
      );
      // 扣一次，內容跟照常寫完那一次一模一樣（扣在第一張卡，兩次的第一張相同）。
      assertEquals(chargesOf(out).length, 1, label);
      assertEquals(chargesOf(out), chargesOf(full), label);
      assertEquals(chargesOf(out)[0].args.p_charge_quota, true, label);
      const result = out.finalResult as {
        partial: boolean;
        cards: unknown[];
        telemetry: Record<string, unknown>;
      };
      assertEquals(result.partial, true, label);
      assertEquals(result.cards.length, cutOff.cards, label);
      assertEquals(
        [
          result.telemetry.writeInterruptedCode,
          result.telemetry.cardsPlanned,
          result.telemetry.cardsDelivered,
        ],
        ["STREAM_MAX_TOKENS", planned, cutOff.cards],
        label,
      );
      assertEquals(
        out.events.filter((e) => e.type === "analysis.card_explain").length,
        cutOff.cards,
        label,
      );
      assertEquals(
        out.modelBodies.map(v3HarnessStage),
        ["read", "write", "explain"],
        label,
      );
    }
  }
});

// ── 五個開關一起開 ──────────────────────────────────────────────────────────

Deno.test("從正式入口：這一版五個開關一起開：照常出卡與說明、沒有錯誤；讀局面的請求跟都沒開一字不差", async () => {
  const all = {
    ANALYZE_GUIDE_V3_ASK_BUDGET: "on",
    ...NO_AUTO_SEED_ON,
    ...TIDY_ON,
    ...SCOPED_ON,
    ...EFFORT_ON,
  };
  for (
    const args of [
      {},
      { messages: LONG_MESSAGES, read: LONG_READ },
      { messages: SELFIE_MESSAGES, read: SELFIE_READ },
    ]
  ) {
    const on = await analyze({ env: all, ...args });
    const off = await analyze({ env: {}, ...args });
    assertEquals(on.status, 200);
    assertEquals(on.events.some((e) => e.type === "analysis.error"), false);
    assert(sameBody(on, off, "read"));
    const cards = on.events.filter((e) => e.type === "analysis.card").length;
    assertEquals(cards, specLines(on).length);
    assert(cards >= 3);
    assertEquals(
      on.events.filter((e) => e.type === "analysis.card_explain").length,
      cards,
    );
    assertEquals(traceOf(on).removed, []);
    assertEquals(effortOf(bodyOf(on, "write")!), "medium");
    assertEquals(specLines(on).some((l) => l.includes("種子")), false);
  }
});
