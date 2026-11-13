// 走向第二版（開關 ANALYZE_GUIDE_V3_DIRECTIONS_V2；Bruce 2026-11-11 在 PR #121 裁決；規格
// docs/plans/2026-11-11-reply-card-natural-directions-spec.md）從正式入口走（guide_v3/v3_stream_harness.ts：假 Supabase、
// 假模型）：env 每次請求設定。只在兩段式與走向都開時有作用。開著時第二張起的接住卡換成第二版的方向句、說明步驟的系統提示詞
// 多「照方向說明」與名詞表、使用者訊息多兩個判斷與這輪用到的方向、存的紀錄多兩個判斷與用了哪些方向；讀局面的請求、第一張
// 接住與推進的規格、扣費都不變。Bruce 2026-11-13 對齊題之後，第二版開時寫卡與說明改看說明書 v3.7（guide_v37.ts）、不排帶張力、
// 輸出格式範例只留一格。沒設、off、test 但不是測試帳號、打錯、走向沒開時，跟只開走向（或都沒開）一字不差。對話全部新寫，事件
// 照種類找。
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
  DIRECTION_TEACHING_V2,
  DIRECTION_TEXT_V2,
  GAME_TERMS,
  WAY_TEXT,
} from "./card_directions.ts";
import { GUIDE_V3_ENTRIES } from "./entries.ts";
import { EXPLAIN_V2_SECTION, explainSystemPrompt } from "./explain.ts";
import { GUIDE_V3_SECTIONS } from "./guide_text.ts";
import {
  GUIDE_V37_ENTRY_WRITING,
  GUIDE_V37_GENERAL_HEADER,
  GUIDE_V37_SECTIONS,
} from "./guide_v37.ts";
import {
  LIGHT_PRAISE_EXAMPLE_PART,
  LIGHT_PRAISE_TEXT_NO_EXAMPLE,
  NATURAL_FIRST_V2_WRITER_RULES,
  NATURAL_INVITE_LINE,
  POSTURE_V2_WRITER_RULES,
  POSTURE_V2_WRITER_SENTINELS,
  WRITE_NATURAL_RULES,
  WRITE_OUTPUT_FORMAT_ONE_THING,
  writeSystemPromptTwoStage,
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

/// 還沒交往：她分享最近在家煮飯、研究滷肉（句子全新）。她這一輪兩則都有字，沒有問他。他傳過兩則；她回了 2 輪（第 1 層）。
const SHARE_MESSAGES = [
  { isFromMe: true, content: "週末都在忙什麼" },
  { isFromMe: false, content: "在家煮飯啊" },
  { isFromMe: true, content: "會煮什麼" },
  { isFromMe: false, content: "最近在研究滷肉" },
  { isFromMe: false, content: "還買了一個新的鑄鐵鍋" },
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
  readForUser: "她在分享最近在家研究滷肉，還買了新鍋。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [
    { line: 1, label: "研究滷肉", kind: "其他" },
    { line: 2, label: "買新鍋", kind: "其他" },
  ],
};

const DIRECTIONS = { ANALYZE_GUIDE_V3_DIRECTIONS: "on" };
const V2 = { ...DIRECTIONS, ANALYZE_GUIDE_V3_DIRECTIONS_V2: "on" };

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
  /// 讀局面回的標記（沒給照 SHARE_READ）。
  readonly read?: Record<string, unknown>;
  /// 假寫卡第幾張要寫的字（沒給照預設）：測哨兵。
  readonly cardText?: (card: number) => string | undefined;
  /// 假說明第幾張要寫的字（沒給照預設）：測哨兵。
  readonly explainText?: (card: number) => string | undefined;
}): Promise<V3HarnessOutcome> {
  return runGuideV3StreamThroughHandler({
    createHandler: createAnalyzeChatHandler,
    body: {
      responseMode: "stream",
      messages: SHARE_MESSAGES,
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
      ANALYZE_GUIDE_V3_DIRECTIONS_V2: undefined,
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
              slots.map((card) => ({
                card,
                text: args.explainText?.(card) ?? `第 ${card} 張的道理。`,
              })),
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
    directions?: Rec;
    guideVariant?: string;
    specs: { task: string; direction?: string; method: string }[];
    removed: { slot: number; reason: string }[];
    twoStage?: { explain: { removed: { card: number; reason: string }[] } };
  };
const specLines = (write: string) =>
  write.split("\n").filter((l) => /^\d\. 任務：/.test(l));
const cardsOf = (out: V3HarnessOutcome) =>
  out.events.filter((e) => e.type === "analysis.card");
const chargeOf = (out: V3HarnessOutcome) =>
  out.rpcs.filter((r) => r.fn === "charge_stream_analysis_run_v3").map((r) =>
    r.args
  );
const writeUser = (out: V3HarnessOutcome) => userText(bodyOf(out, "write")!);
const explainUser = (out: V3HarnessOutcome) =>
  userText(bodyOf(out, "explain")!);
const explainSystem = (out: V3HarnessOutcome) =>
  systemOf(bodyOf(out, "explain")!);
const sameBody = (a: V3HarnessOutcome, b: V3HarnessOutcome, stage: string) =>
  JSON.stringify(bodyOf(a, stage)) === JSON.stringify(bodyOf(b, stage));

/// 說明書 A5 推進的「具體邀約」原文那一行（第二版開時寫卡與說明換成 NATURAL_INVITE_LINE）。
const ORIGINAL_INVITE_LINE = GUIDE_V3_SECTIONS.A5.split("\n").find((l) =>
  l.startsWith("  - 具體邀約：")
)!;

Deno.test("從正式入口：走向與第二版都開、她在分享：讀局面的請求一字不差；寫卡的系統提示詞換成他的姿態與先像正常人聊天兩段、說明書 v3.7 的 A5（不帶帶張力那一條）、只有一格的輸出格式；今天 5 張（種子、接住、帶張力…），第二版 3 張：不自動排種子、不排帶張力，第一張接住、再來是自然接話與順著事情反應，規格寫「接法」；說明用說明書 v3.7 的節錄，多照方向說明、名詞表、兩個判斷、這輪用到的接法；紀錄多兩個判斷與用了哪些方向；送出與扣費的都是這 3 張", async () => {
  const v2 = await analyze({ env: V2 });
  const today = await analyze({ env: DIRECTIONS });
  assertEquals(v2.status, 200);
  assertEquals(v2.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(v2, today, "read"));
  // 寫卡的系統提示詞（Bruce 2026-11-12 姿態、第 4 輪「先像正常人聊天」、第 5 輪約她的那張；11/13 說明書 v3.7、不帶帶張力、
  // 輸出格式只留一格）：就是拿說明書 v3.7 組出來的那一份。
  const modestLine = WRITE_NATURAL_RULES.split("\n").find((l) =>
    l.includes("還好啦")
  )!;
  const todayWrite = systemOf(bodyOf(today, "write")!);
  const v2Write = systemOf(bodyOf(v2, "write")!);
  assertEquals(todayWrite, writeSystemPromptTwoStage());
  assertEquals(
    v2Write,
    writeSystemPromptTwoStage(GUIDE_V37_SECTIONS, undefined, undefined, {
      directionsV2: true,
    }),
  );
  assert(todayWrite.includes(modestLine));
  assertEquals(v2Write.includes(modestLine), false);
  assert(v2Write.includes(POSTURE_V2_WRITER_RULES));
  assert(v2Write.includes(NATURAL_FIRST_V2_WRITER_RULES));
  assert(todayWrite.includes(ORIGINAL_INVITE_LINE));
  assertEquals(v2Write.includes(ORIGINAL_INVITE_LINE), false);
  assert(v2Write.includes(NATURAL_INVITE_LINE));
  // 說明書 v3.7：接住就夠、一件事盡量只回一則、標題改名、兩人要有契機、讓她也投入不是每張都要；舊的那幾句都不在。
  for (
    const part of [
      "接住就夠，有真的反應再加，不硬加。",
      "一件事盡量只回一則；她講了不同的事才分開回，一則回一件，總量還是跟她相當。",
      `**${GUIDE_V37_GENERAL_HEADER}**`,
      "才輕輕連到「我們」，一句帶過；不憑空造兩人的場景。",
      "跟當下話題自然吻合時，才丟一個她會想回應的小觀點，不是每張都要；",
      WRITE_OUTPUT_FORMAT_ONE_THING,
    ]
  ) {
    assert(v2Write.includes(part), part);
    assertEquals(todayWrite.includes(part), false, part);
  }
  for (
    const part of [
      "再往上加他的反應或看法",
      "也可以拆成 2–3 則短訊息",
      "**每張卡都要做到**",
      "放進同一個好笑的場景",
      "小挑戰",
      "<第 2 則，可省略>",
      "messages 1–3 則",
      "**帶張力**",
      "手法輪流用",
    ]
  ) {
    assert(todayWrite.includes(part), part);
    assertEquals(v2Write.includes(part), false, part);
  }
  const v2Lines = specLines(writeUser(v2));
  const todayLines = specLines(writeUser(today));
  // 今天：聊開了自動排一張種子，加上帶張力，共 5 張。第二版（Bruce 2026-11-13）：一組最多 3 張、不自動排種子、不排帶張力。
  assertEquals(todayLines.length, 5);
  assert(todayLines[0].startsWith("1. 任務：推進"), todayLines[0]);
  assert(todayLines[2].startsWith("3. 任務：帶張力｜"), todayLines[2]);
  assertEquals(v2Lines.length, 3);
  assertEquals(v2Lines.some((l) => l.includes("任務：推進")), false);
  assertEquals(v2Lines.some((l) => l.includes("帶張力")), false);
  // 第一張接住不掛接法：跟今天第一張接住一樣先接她那一則。
  assert(v2Lines[0].startsWith("1. 任務：接住｜這張接："), v2Lines[0]);
  assertEquals(v2Lines[0].includes("接法："), false, v2Lines[0]);
  assert(todayLines[1].startsWith("2. 任務：接住｜這張接："), todayLines[1]);
  assertEquals(
    v2Lines[0].split("｜")[1],
    todayLines[1].split("｜")[1],
  );
  for (
    const [i, way, budget] of [
      [1, WAY_TEXT.自然接話, "問句最多 1 個"],
      [2, WAY_TEXT.順著反應, "不問問題"],
    ] as const
  ) {
    assert(v2Lines[i].startsWith(`${i + 1}. 任務：接住｜`), v2Lines[i]);
    assert(v2Lines[i].includes(`｜接法：${way}｜`), v2Lines[i]);
    assertEquals(v2Lines[i].includes("接下來："), false, v2Lines[i]);
    assert(v2Lines[i].endsWith(budget), v2Lines[i]);
  }
  // 規格以外的部分只差稱讚那一段不帶例句（11/13 第 5 題：會影響語氣的範例移到規格）；說明看到的也一樣不帶。
  const withoutSpecs = (text: string) =>
    text.split("\n").filter((l) => !/^\d\. 任務：/.test(l)).join("\n");
  assert(writeUser(today).includes(LIGHT_PRAISE_EXAMPLE_PART));
  assertEquals(writeUser(v2).includes("已戀愛"), false);
  assert(writeUser(v2).includes(`## 稱讚\n${LIGHT_PRAISE_TEXT_NO_EXAMPLE}\n`));
  assertEquals(
    withoutSpecs(writeUser(v2)),
    withoutSpecs(writeUser(today)).replace(LIGHT_PRAISE_EXAMPLE_PART, "。")
      .replace("一共 5 張", "一共 3 張"),
  );
  assert(explainUser(today).includes(LIGHT_PRAISE_EXAMPLE_PART));
  assertEquals(explainUser(v2).includes("已戀愛"), false);
  assert(explainUser(v2).includes(LIGHT_PRAISE_TEXT_NO_EXAMPLE));
  // 說明的系統提示詞：照方向說明與名詞表那一段，加上說明書 v3.7 的節錄（最後一段的小標改了名字）。
  assert(explainSystem(v2).includes(EXPLAIN_V2_SECTION));
  assertEquals(explainSystem(today).includes("## 照方向說明"), false);
  assertEquals(
    explainSystem(v2),
    explainSystemPrompt(GUIDE_V37_SECTIONS, undefined, { directionsV2: true }),
  );
  assertEquals(explainSystem(today), explainSystemPrompt());
  assert(explainSystem(v2).includes(`**${GUIDE_V37_GENERAL_HEADER}**`));
  assertEquals(explainSystem(v2).includes("**每張卡都要做到**"), false);
  assert(explainSystem(today).includes("**每張卡都要做到**"));
  for (const { term, meaning } of GAME_TERMS) {
    assert(explainSystem(v2).includes(`- ${term}：${meaning}`), term);
  }
  // 說明的使用者訊息：兩個判斷、第一張先接住她、五種接法的名字、這輪用到的接法與道理；推進那一條的具體邀約換成新的那一行，
  // 接住那一條用說明書 v3.7 的；看不到寫卡的接法句。
  const user = explainUser(v2);
  assert(user.includes("- 整體來說她這輪：在分享"), user);
  assert(user.includes("- 這輪最多可以靠多近：第 1 層，"), user);
  assert(user.includes("這張：先接住她"), user);
  assert(user.includes("這張的方向：自然接話"), user);
  assert(user.includes("這張的方向：順著事情反應"), user);
  assertEquals(user.includes("這張的方向：幽默調皮"), false, user);
  assertEquals(user.includes("這張的方向：分享自己的感受"), false, user);
  assert(user.includes("## 這一輪用到的方向"), user);
  assert(
    user.includes(
      `- 順著事情反應：${DIRECTION_TEACHING_V2.順著反應.reason}｜她可能的反應：${DIRECTION_TEACHING_V2.順著反應.reaction}｜名詞：不用`,
    ),
    user,
  );
  assert(user.includes(`- 自然接話：${DIRECTION_TEACHING_V2.自然接話.reason}`));
  assertEquals(user.includes("這張往哪聊："), false);
  // 這組沒有推進那張（第二版不自動排種子），說明不帶推進那一條；今天有種子，帶的是原文。她給了機會的那一組另外看（下面）。
  assertEquals(user.includes(NATURAL_INVITE_LINE), false);
  assertEquals(user.includes(ORIGINAL_INVITE_LINE), false);
  assert(explainUser(today).includes(ORIGINAL_INVITE_LINE));
  assert(user.includes("接住就夠，有真的反應再加，不硬加。"), user);
  assertEquals(user.includes("再往上加他的反應或看法"), false);
  assert(explainUser(today).includes("再往上加他的反應或看法"));
  assertEquals(user.includes("**帶張力**"), false);
  for (
    const text of [
      ...Object.values(WAY_TEXT),
      ...Object.values(DIRECTION_TEXT_V2),
    ]
  ) {
    assertEquals(user.includes(text), false, text);
  }
  // 存的紀錄：今天的三個數字照舊，多兩個判斷與用了哪些方向。
  assertEquals(traceOf(v2).directions, {
    kinds: 2,
    dropped: 0,
    repeated: 0,
    herNeed: "在分享",
    closeness: 1,
    used: ["自然接話", "順著反應"],
  });
  assertEquals(
    traceOf(v2).specs.map((s) => [s.task, s.direction ?? null]),
    [
      ["接住", null],
      ["接住", "自然接話"],
      ["接住", "順著反應"],
    ],
  );
  assertEquals(traceOf(today).specs.map((s) => s.task), [
    "推進",
    "接住",
    "帶張力",
    "接住",
    "接住",
  ]);
  // 第二版開著的分析在紀錄裡有記號（不靠有沒有排到方向分辨；Codex 主審第 1 輪 P3）；沒開沒有這一欄。
  assertEquals(traceOf(v2).guideVariant, "v3.7");
  assertEquals("guideVariant" in traceOf(today), false);
  // 送出的卡、扣費的那一筆：今天 5 張（有種子與帶張力），第二版 3 張、都是接住；各扣一次。
  const tasksIn = (value: unknown) =>
    [...JSON.stringify(value).matchAll(/"task":"([a-z_]+)"/g)].map((m) => m[1]);
  assertEquals(cardsOf(today).length, 5);
  assert(tasksIn(cardsOf(today)).includes("tension"));
  assertEquals(cardsOf(v2).length, 3);
  assertEquals(tasksIn(cardsOf(v2)), ["accept", "accept", "accept"]);
  assertEquals(chargeOf(today).length, 1);
  assertEquals(chargeOf(v2).length, 1);
  assertEquals(tasksIn(chargeOf(v2)).includes("tension"), false);
  assertEquals(
    new Set(tasksIn(chargeOf(v2))),
    new Set(["accept"]),
  );
  // 扣費的金額、協定欄位不因為張數變：拿掉跟卡有關的欄位後兩邊一樣。
  const withoutCards = (args: unknown) => {
    const { p_trace: _trace, p_cards: _cards, ...rest } = args as Rec;
    return rest;
  };
  assertEquals(
    Object.keys(withoutCards(chargeOf(v2)[0])).sort(),
    Object.keys(withoutCards(chargeOf(today)[0])).sort(),
  );

  // 她給了機會（開窗 → 具體邀約）：推進那張照排，這組不另外排帶技巧的接法；寫卡與說明看到的具體邀約是第二版那一行。
  const openRead = { ...SHARE_READ, herMove: "開窗" };
  const v2Open = await analyze({ env: V2, read: openRead });
  const todayOpen = await analyze({ env: DIRECTIONS, read: openRead });
  assertEquals(
    traceOf(v2Open).specs.map((s) => [s.task, s.direction ?? null]),
    [
      ["推進", null],
      ["接住", null],
      ["接住", "自然接話"],
    ],
  );
  assertEquals(
    traceOf(todayOpen).specs.filter((s) => s.task === "推進").length,
    1,
  );
  assertEquals(traceOf(todayOpen).specs.length, 5);
  assert(explainUser(v2Open).includes(NATURAL_INVITE_LINE));
  assertEquals(explainUser(v2Open).includes(ORIGINAL_INVITE_LINE), false);
  assert(explainUser(todayOpen).includes(ORIGINAL_INVITE_LINE));
});

Deno.test("從正式入口：第二版沒設、off、test 但不是測試帳號、打錯（true）：跟只開走向一字不差、紀錄沒有新的欄位；test 加測試帳號就開；走向沒開時第二版設 on 也不作用", async () => {
  const today = await analyze({ env: DIRECTIONS });
  for (const flag of [undefined, "off", "test", "true"]) {
    const out = await analyze({
      env: { ...DIRECTIONS, ANALYZE_GUIDE_V3_DIRECTIONS_V2: flag },
    });
    const label = String(flag);
    assertEquals(out.status, 200, label);
    for (const stage of ["read", "write", "explain"]) {
      assert(sameBody(out, today, stage), `${label}/${stage}`);
    }
    assertEquals(traceOf(out).directions, traceOf(today).directions, label);
    assertEquals(cardsOf(out), cardsOf(today), label);
    assertEquals(chargeOf(out), chargeOf(today), label);
  }
  // 走向沒開：第二版設 on、test 都跟都沒開一字不差。
  const unset = await analyze({ env: {} });
  for (const flag of ["on", "test"]) {
    const out = await analyze({
      env: { ANALYZE_GUIDE_V3_DIRECTIONS_V2: flag },
      email: TEST_EMAILS[0],
    });
    const plain = await analyze({ env: {}, email: TEST_EMAILS[0] });
    for (const stage of ["read", "write", "explain"]) {
      assert(sameBody(out, plain, stage), `${flag}/${stage}`);
    }
    assertEquals("directions" in traceOf(out), false, flag);
  }
  assertEquals("directions" in traceOf(unset), false);
  // 測試帳號：走向與第二版都設 test 就開，寫卡的請求跟一般帳號都設 on 一字不差。
  const testAccount = await analyze({
    env: {
      ANALYZE_GUIDE_V3_DIRECTIONS: "test",
      ANALYZE_GUIDE_V3_DIRECTIONS_V2: "test",
    },
    email: TEST_EMAILS[0],
  });
  assertEquals(writeUser(testAccount), writeUser(await analyze({ env: V2 })));
  assertEquals(traceOf(testAccount).directions?.herNeed, "在分享");
});

Deno.test("從正式入口：卡片照抄第二版接法句就拿掉那張（只開走向不比）；說明照抄名詞表的意思就拿掉那段（沒開不比）；正常的卡與說明照送", async () => {
  const removed = (out: V3HarnessOutcome) =>
    traceOf(out).removed.map((r) => [r.slot, r.reason]);
  // 第二版這組 3 張：第 2 張自然接話、第 3 張順著事情反應（今天同一個局面 5 張）。
  for (
    const [slot, way] of [[2, WAY_TEXT.自然接話], [
      3,
      WAY_TEXT.順著反應,
    ]] as const
  ) {
    const leakCard = (card: number) =>
      card === slot ? `哈哈 ${way}` : undefined;
    assertEquals(
      removed(await analyze({ env: V2, cardText: leakCard })),
      [[slot, "prompt_leak"]],
    );
    assertEquals(
      removed(await analyze({ env: DIRECTIONS, cardText: leakCard })),
      [],
    );
  }
  const natural = (card: number) =>
    card === 3 ? "你應該是一鍋可以吃三天的人" : undefined;
  assertEquals(removed(await analyze({ env: V2, cardText: natural })), []);
  // 寫卡的姿態段：整組都看得到，所以第一張照抄也拿掉；只開走向時寫卡看不到，不比。
  const leakPosture = (card: number) =>
    card === 1 ? POSTURE_V2_WRITER_SENTINELS[1] : undefined;
  assertEquals(
    removed(await analyze({ env: V2, cardText: leakPosture })),
    [[1, "prompt_leak"]],
  );
  assertEquals(
    removed(await analyze({ env: DIRECTIONS, cardText: leakPosture })),
    [],
  );

  const explainRemoved = (out: V3HarnessOutcome) =>
    (traceOf(out).twoStage?.explain.removed ?? []).map((r) => [
      r.card,
      r.reason,
    ]);
  const meaning = GAME_TERMS.find((t) => t.term === "自我賦格")!.meaning;
  const leakExplain = (card: number) =>
    card === 3 ? `用猜的代替問的（自我賦格）。${meaning}` : undefined;
  assertEquals(
    explainRemoved(await analyze({ env: V2, explainText: leakExplain })),
    [[3, "blocked"]],
  );
  assertEquals(
    explainRemoved(
      await analyze({ env: DIRECTIONS, explainText: leakExplain }),
    ),
    [],
  );
  // 整句照抄「照方向說明」的任何一條也拿掉（原本只比第一條；Codex 主審第 1 輪 P2）。
  const rule = EXPLAIN_V2_SECTION.split("\n").find((l) =>
    l.startsWith("- 名詞放在括號裡")
  )!.slice(2);
  const leakRule = (card: number) => (card === 2 ? rule : undefined);
  assertEquals(
    explainRemoved(await analyze({ env: V2, explainText: leakRule })),
    [[2, "blocked"]],
  );
  assertEquals(
    explainRemoved(await analyze({ env: DIRECTIONS, explainText: leakRule })),
    [],
  );
  // 正常的說明（括號帶名詞、講她可能的反應）照送。
  const goodExplain = (card: number) =>
    card === 3
      ? "她在分享最近研究的滷肉，你說出聽到時真的有的反應，她看得到你有在聽。"
      : card === 2
      ? "你順著她的新鍋聊下去、問一個好回的小問題，她回起來很輕鬆。"
      : undefined;
  assertEquals(
    explainRemoved(await analyze({ env: V2, explainText: goodExplain })),
    [],
  );
});

Deno.test("從正式入口：她問有沒有加分（B44）、寫卡瘦身開著：第二版開時寫卡與說明看到的都是 B44 的新寫法（順著玩、不給評分理由），舊寫法與例句都不在；只開走向時照舊是原本的寫法", async () => {
  const b44 = GUIDE_V3_ENTRIES.find((e) => e.id === "B44")!;
  const read = {
    ...SHARE_READ,
    herMove: "問他的事",
    matchedEntries: ["B44"],
    readForUser: "她問他有沒有加分，在開玩笑。",
    worthyLines: [
      { line: 2, label: "加分", kind: "問他" },
      { line: 1, label: "研究滷肉", kind: "其他" },
    ],
  };
  const trim = { ANALYZE_GUIDE_V3_WRITER_TRIM: "on" };
  const v2 = await analyze({ env: { ...V2, ...trim }, read });
  const today = await analyze({ env: { ...DIRECTIONS, ...trim }, read });
  assertEquals(v2.status, 200);
  const next = GUIDE_V37_ENTRY_WRITING.B44;
  assert(b44.writing.includes("這點我很欣賞"));
  assertEquals(next.includes("例如"), false);
  assert(writeUser(today).includes(b44.writing), writeUser(today));
  assert(explainUser(today).includes(b44.writing));
  assertEquals(writeUser(today).includes(next), false);
  assert(
    writeUser(v2).includes(`- B44（${b44.trigger}）：${next}`),
    writeUser(v2),
  );
  assertEquals(writeUser(v2).includes(b44.writing), false);
  assert(explainUser(v2).includes(`- ${b44.trigger}：${next}`));
  assertEquals(explainUser(v2).includes(b44.writing), false);
  assertEquals(traceOf(v2).directions?.herNeed, "在表現好感");
});
