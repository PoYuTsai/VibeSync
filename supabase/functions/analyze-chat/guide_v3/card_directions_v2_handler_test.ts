// 走向第二版（開關 ANALYZE_GUIDE_V3_DIRECTIONS_V2；Bruce 2026-11-11 在 PR #121 裁決；規格
// docs/plans/2026-11-11-reply-card-natural-directions-spec.md）從正式入口走（guide_v3/v3_stream_harness.ts：假 Supabase、
// 假模型）：env 每次請求設定。只在兩段式與走向都開時有作用。開著時第二張起的接住卡換成第二版的方向句、說明步驟的系統提示詞
// 多「照方向說明」與名詞表、使用者訊息多兩個判斷與這輪用到的方向、存的紀錄多兩個判斷與用了哪些方向；讀局面的請求、寫卡的系統
// 提示詞、第一張接住、推進與帶張力的規格、扣費都不變。沒設、off、test 但不是測試帳號、打錯、走向沒開時，跟只開走向（或都沒開）
// 一字不差。對話全部新寫，事件照種類找。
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
import { EXPLAIN_V2_SECTION } from "./explain.ts";
import { GUIDE_V3_SECTIONS } from "./guide_text.ts";
import {
  NATURAL_FIRST_V2_WRITER_RULES,
  NATURAL_INVITE_LINE,
  POSTURE_V2_WRITER_RULES,
  POSTURE_V2_WRITER_SENTINELS,
  WRITE_NATURAL_RULES,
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

Deno.test("從正式入口：走向與第二版都開、她在分享：讀局面的請求一字不差；寫卡的系統提示詞只差「還好啦」那一行換成他的姿態與先像正常人聊天兩段、具體邀約那一行換成先給答案；推進、第一張接住、帶張力的規格不變，後面兩張換成分享自己的感受、自然接話（帶張力已經在開玩笑，不排幽默調皮；有推進，不排輕微推進）；說明多照方向說明、名詞表、兩個判斷、這輪用到的接法，推進那一條用新的具體邀約；紀錄多兩個判斷與用了哪些方向；卡、扣費都一樣", async () => {
  const v2 = await analyze({ env: V2 });
  const today = await analyze({ env: DIRECTIONS });
  assertEquals(v2.status, 200);
  assertEquals(v2.events.some((e) => e.type === "analysis.error"), false);
  assert(sameBody(v2, today, "read"));
  // 寫卡的系統提示詞（Bruce 2026-11-12 姿態、第 4 輪「先像正常人聊天」、第 5 輪約她的那張）：今天那段「這一步只寫訊息」少「還好啦」
  // 一行，後面接他的姿態、先像正常人聊天兩段；A5 推進的具體邀約換成新的那一行；其他一字不差。
  const modestLine = WRITE_NATURAL_RULES.split("\n").find((l) =>
    l.includes("還好啦")
  )!;
  const todayWrite = systemOf(bodyOf(today, "write")!);
  const v2Write = systemOf(bodyOf(v2, "write")!);
  assert(todayWrite.includes(modestLine));
  assertEquals(v2Write.includes(modestLine), false);
  assert(v2Write.includes(POSTURE_V2_WRITER_RULES));
  assert(todayWrite.includes(ORIGINAL_INVITE_LINE));
  assertEquals(v2Write.includes(ORIGINAL_INVITE_LINE), false);
  assertEquals(
    v2Write,
    todayWrite.replace(
      WRITE_NATURAL_RULES,
      `${
        WRITE_NATURAL_RULES.replace(`${modestLine}\n`, "")
      }\n\n${POSTURE_V2_WRITER_RULES}\n\n${NATURAL_FIRST_V2_WRITER_RULES}`,
    ).replace(ORIGINAL_INVITE_LINE, NATURAL_INVITE_LINE),
  );
  const v2Lines = specLines(writeUser(v2));
  const todayLines = specLines(writeUser(today));
  assertEquals(v2Lines.length, 5);
  // 前三張（推進、第一張接住、帶張力）一字不差。
  assertEquals(v2Lines.slice(0, 3), todayLines.slice(0, 3));
  assert(
    v2Lines[3].includes(`接下來：${WAY_TEXT.分享感受}`),
    v2Lines[3],
  );
  assert(v2Lines[3].endsWith("不問問題"), v2Lines[3]);
  assert(v2Lines[4].includes(`接下來：${WAY_TEXT.自然接話}`), v2Lines[4]);
  assert(v2Lines[4].endsWith("問句最多 1 個"), v2Lines[4]);
  // 規格以外的部分一字不差。
  const withoutSpecs = (text: string) =>
    text.split("\n").filter((l) => !/^\d\. 任務：/.test(l)).join("\n");
  assertEquals(withoutSpecs(writeUser(v2)), withoutSpecs(writeUser(today)));
  // 說明的系統提示詞：只多照方向說明與名詞表那一段。
  assert(explainSystem(v2).includes(EXPLAIN_V2_SECTION));
  assertEquals(explainSystem(today).includes("## 照方向說明"), false);
  assertEquals(
    explainSystem(v2).replace(`${EXPLAIN_V2_SECTION}\n\n`, ""),
    explainSystem(today),
  );
  for (const { term, meaning } of GAME_TERMS) {
    assert(explainSystem(v2).includes(`- ${term}：${meaning}`), term);
  }
  // 說明的使用者訊息：兩個判斷、第一張先接住她、五種接法的名字、這輪用到的接法與道理；推進那一條的具體邀約換成新的那一行；
  // 看不到寫卡的接法句。
  const user = explainUser(v2);
  assert(user.includes("- 整體來說她這輪：在分享"), user);
  assert(user.includes("- 這輪最多可以靠多近：第 1 層，"), user);
  assert(user.includes("這張：先接住她"), user);
  assert(user.includes("這張的方向：分享自己的感受"), user);
  assert(user.includes("這張的方向：自然接話"), user);
  assert(user.includes("## 這一輪用到的方向"), user);
  assert(
    user.includes(
      `- 分享自己的感受：${DIRECTION_TEACHING_V2.分享感受.reason}｜她可能的反應：${DIRECTION_TEACHING_V2.分享感受.reaction}｜名詞：不用`,
    ),
    user,
  );
  assert(user.includes(`- 自然接話：${DIRECTION_TEACHING_V2.自然接話.reason}`));
  assertEquals(user.includes("這張往哪聊："), false);
  assert(user.includes(NATURAL_INVITE_LINE), user);
  assertEquals(user.includes(ORIGINAL_INVITE_LINE), false);
  assert(explainUser(today).includes(ORIGINAL_INVITE_LINE));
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
    used: ["分享感受", "自然接話"],
  });
  assertEquals(
    traceOf(v2).specs.map((s) => s.direction ?? null),
    [null, null, null, "分享感受", "自然接話"],
  );
  // 送出的卡、扣費的那一筆都一樣（假寫卡每張寫一樣的字；五種接法不改「他的事怎麼寫」）。
  assertEquals(cardsOf(v2), cardsOf(today));
  assertEquals(chargeOf(v2).length, 1);
  assertEquals(chargeOf(v2), chargeOf(today));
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
  const leakCard = (card: number) =>
    card === 5 ? `哈哈 ${WAY_TEXT.自然接話}` : undefined;
  assertEquals(
    removed(await analyze({ env: V2, cardText: leakCard })),
    [[5, "prompt_leak"]],
  );
  assertEquals(
    removed(await analyze({ env: DIRECTIONS, cardText: leakCard })),
    [],
  );
  const natural = (card: number) =>
    card === 5 ? "你應該是一鍋可以吃三天的人" : undefined;
  assertEquals(removed(await analyze({ env: V2, cardText: natural })), []);
  // 寫卡的姿態段：整組都看得到，所以第一張照抄也拿掉；只開走向時寫卡看不到，不比。
  const leakPosture = (card: number) =>
    card === 2 ? POSTURE_V2_WRITER_SENTINELS[1] : undefined;
  assertEquals(
    removed(await analyze({ env: V2, cardText: leakPosture })),
    [[2, "prompt_leak"]],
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
    card === 5 ? `用猜的代替問的（自我賦格）。${meaning}` : undefined;
  assertEquals(
    explainRemoved(await analyze({ env: V2, explainText: leakExplain })),
    [[5, "blocked"]],
  );
  assertEquals(
    explainRemoved(
      await analyze({ env: DIRECTIONS, explainText: leakExplain }),
    ),
    [],
  );
  // 正常的說明（括號帶名詞、講她可能的反應）照送。
  const goodExplain = (card: number) =>
    card === 4
      ? "她在分享最近研究的滷肉，你說出聽到時真的有的反應，她看得到你有在聽。"
      : card === 5
      ? "你順著她的新鍋聊下去、問一個好回的小問題，她回起來很輕鬆。"
      : undefined;
  assertEquals(
    explainRemoved(await analyze({ env: V2, explainText: goodExplain })),
    [],
  );
});

Deno.test("從正式入口：她問有沒有加分（B44）、寫卡瘦身開著：第二版開時寫卡的條目看不到 B44，說明照舊看得到；只開走向時寫卡照舊看得到", async () => {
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
  assert(writeUser(today).includes(b44.writing), writeUser(today));
  assertEquals(writeUser(v2).includes(b44.writing), false);
  assertEquals(writeUser(v2).includes(b44.trigger), false);
  assert(explainUser(v2).includes(b44.writing));
  assertEquals(traceOf(v2).directions?.herNeed, "在表現好感");
});
