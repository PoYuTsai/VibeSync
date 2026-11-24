// 寫卡除雷（開關 ANALYZE_GUIDE_V3_WRITER_TIDY；Bruce 2026-11-24 修改規格第 2 版字 1–6、9）的純函式測試：寫卡的系統提示詞只換
// 七行（A5 五行、輸出格式兩行）、B44 與「兩個人」換新寫法、稱讚那一段標到 B22、B44 才帶而且沒有例句、說明步驟的條目寫法跟寫卡
// 一致、新句子的外洩哨兵。沒開時一字不差。對話全部新寫。從正式入口走的在 phase2_flags_handler_test.ts。
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { containsPromptLeak } from "../../_shared/prompt_leak_guard.ts";
import {
  DIRECTION_TEXT,
  WRITER_TIDY_TWO_PEOPLE_TEXT,
} from "./card_directions.ts";
import { GUIDE_V3_ENTRIES } from "./entries.ts";
import { explainUserPrompt } from "./explain.ts";
import { GUIDE_V3_SECTIONS } from "./guide_text.ts";
import { planTurn } from "./plan.ts";
import { WRITE_OUTPUT_FORMAT } from "./prompts.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  type CardSpec,
  PRAISE_ENTRY_IDS,
  type PraiseStyle,
  praiseWanted,
} from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { latestHerMessages, toTurns } from "./turns.ts";
import {
  AWKWARD_FIX_ENTRY_SENTINELS,
  AWKWARD_FIX_ENTRY_WRITING,
  AWKWARD_FIX_WRITER_SENTINELS,
  awkwardFixEntryWriting,
  cardSpecLineTwoStage,
  explainEntryWriting,
  PRAISE_TEXT,
  praiseSection,
  twoStageEntryWriting,
  writeOutputFormat,
  WRITER_TIDY_ENTRY_WRITING,
  WRITER_TIDY_EVERY_CARD_TITLE,
  WRITER_TIDY_EXPLAIN_SENTINELS,
  WRITER_TIDY_LIGHT_PRAISE_TEXT,
  WRITER_TIDY_WRITER_SENTINELS,
  writerEntryWriting,
  writeSystemPromptTwoStage,
  writeUserPromptTwoStage,
} from "./two_stage_prompts.ts";

function tags(overrides: Partial<ReadTags> = {}): ReadTags {
  return {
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
    worthyBallCount: 1,
    herTurnsPerfunctory: [],
    matchedEntries: [],
    readForUser: "她聊得很開心。",
    waitFor: "",
    ...overrides,
  } as ReadTags;
}

function stage(overrides: Partial<TwoStageTags> = {}): TwoStageTags {
  return {
    establishedCouple: false,
    herAffection: false,
    herHappyShare: false,
    worthyLines: [{ line: 1, label: "陽台種菜", kind: "其他" }],
    ...overrides,
  };
}

/// 還沒交往、他只傳過一則：她說最近在陽台種菜（句子全新）。
const TURNS = toTurns([
  { isFromMe: true, content: "最近下班都在幹嘛" },
  { isFromMe: false, content: "在陽台種了一排九層塔 每天都去看有沒有長大" },
]);
const HER = latestHerMessages(TURNS);

/// 線上的組合（tools/v3-card-variety-blackbox/run.ts LIVE_ENV 加去尷尬），也測其他組合：寫卡瘦身會動到「讓她也投入」那一行，
/// 去尷尬會動到其他行，兩種都要跟寫卡除雷疊得起來。
const COMBOS: {
  readonly tensionStyle: boolean;
  readonly writerTrim: boolean;
  readonly awkwardFix?: boolean;
}[] = [
  { tensionStyle: true, writerTrim: true, awkwardFix: true },
  { tensionStyle: true, writerTrim: true },
  { tensionStyle: false, writerTrim: false },
  { tensionStyle: false, writerTrim: false, awkwardFix: true },
  { tensionStyle: true, writerTrim: false },
  { tensionStyle: false, writerTrim: true },
];

const system = (
  options: Parameters<typeof writeSystemPromptTwoStage>[3],
) => writeSystemPromptTwoStage(undefined, undefined, undefined, options);

// ── 寫卡的系統提示詞 ──────────────────────────────────────────────────────────

Deno.test("寫卡除雷沒開（沒給或 false）：寫卡的系統提示詞、輸出格式一字不差", () => {
  assertEquals(writeOutputFormat(), WRITE_OUTPUT_FORMAT);
  assertEquals(writeOutputFormat({ writerTidy: false }), WRITE_OUTPUT_FORMAT);
  for (const combo of COMBOS) {
    assertEquals(system({ ...combo, writerTidy: false }), system(combo));
  }
});

Deno.test("寫卡除雷開：寫卡的系統提示詞只換七行（接住、標題、一則一個重點、講他自己時、讓她也投入、輸出格式兩行），其他行一字不差", () => {
  for (const combo of COMBOS) {
    const off = system(combo).split("\n");
    const on = system({ ...combo, writerTidy: true }).split("\n");
    assertEquals(on.length, off.length);
    const changed = off.flatMap((line, i) =>
      line === on[i] ? [] : [[line, on[i]]]
    );
    assertEquals(changed.length, 7, JSON.stringify(combo));
    const [accept, title, split, scene, engage, example, count] = changed;
    // 字 2 接住：不再寫「再往上加他的反應或看法」，後半句不動。
    assertEquals(
      accept[1],
      "- **接住**：先接受她給的話題和設定。接住就夠，有真的反應再加，不硬加。認真問的直接答；被問意見先表態，再尊重她決定，只反問會讓她覺得他沒想法。",
    );
    assert(accept[0].includes("再往上加他的反應或看法"));
    // 字 3 標題。
    assertEquals(title, ["**每張卡都要做到**", "**寫卡時留意**"]);
    assertEquals(title[1], WRITER_TIDY_EVERY_CARD_TITLE);
    // 字 1 一則一個重點：不再說可以拆成 2–3 則。
    assertEquals(
      split[1],
      "- 一則一個重點，說完就停，不補多餘的尾巴。一件事盡量只回一則；她一段話裡講了不同的事，才分開回，總量還是跟她相當。",
    );
    assert(split[0].includes("也可以拆成 2–3 則短訊息"));
    // 字 4 講他自己時：不再寫把兩人放進同一個好笑的場景。
    assertEquals(
      scene[1],
      "- 講他自己時（卡片允許的話），說狀態加感受，不寫成行程報告。她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過，不憑空造場景。",
    );
    assert(scene[0].includes("聊開後可以把兩人放進同一個好笑的場景"));
    // 字 3 讓她也投入：話題吻合才丟、不是每張都要；這一行其他字（含寫卡瘦身拿掉的那一句）跟沒開一樣。
    assertEquals(
      engage[1].replace(
        "跟當下話題自然吻合時，才丟一個她會想回應的小觀點或小挑戰，不是每張都要；",
        "丟一個她會想回應的小觀點或小挑戰；",
      ),
      engage[0],
    );
    assert(engage[1].startsWith("- 讓她也投入：跟當下話題自然吻合時，才丟"));
    // 字 1 輸出格式：範例只列一則、則數的說明換新的。
    assertEquals(
      example[1],
      '{"card": <卡片編號>, "messages": ["<訊息>"], "hasInventedDetail": <true 或 false>}',
    );
    assert(example[0].includes('"<第 2 則，可省略>"'));
    assertEquals(
      count[1],
      "- messages 通常 1 則；她講了不同的事、要分開回時才 2–3 則。需要他填的地方用「＿＿」。",
    );
    assertEquals(count[0], "- messages 1–3 則；需要他填的地方用「＿＿」。");
    // 整份不再出現舊的說法。
    const text = on.join("\n");
    for (
      const gone of [
        "再往上加他的反應或看法",
        "每張卡都要做到",
        "也可以拆成 2–3 則短訊息",
        "把兩人放進同一個好笑的場景",
        "可省略",
        "messages 1–3 則",
      ]
    ) assertEquals(text.includes(gone), false, gone);
  }
});

Deno.test("寫卡除雷開：說明書原文沒動（A5、條目照舊有原本的說法）", () => {
  assert(GUIDE_V3_SECTIONS.A5.includes("再往上加他的反應或看法"));
  assert(GUIDE_V3_SECTIONS.A5.includes("**每張卡都要做到**"));
  assert(GUIDE_V3_SECTIONS.A5.includes("聊開後可以把兩人放進同一個好笑的場景"));
  assert(
    GUIDE_V3_ENTRIES.find((e) => e.id === "B44")!.writing.includes(
      "願意踩雷這點我很欣賞",
    ),
  );
  assert(WRITE_OUTPUT_FORMAT.includes("messages 1–3 則"));
});

Deno.test("寫卡除雷開：說明書原文那幾行改了、開頭對不上，直接丟錯（不會悄悄沒換）；沒開照舊組得出來", () => {
  const broken = [
    ["，再往上加他的反應或看法。", "，再加他的看法。"],
    ["**每張卡都要做到**", "**每張卡都要注意**"],
    ["也可以拆成 2–3 則短訊息", "也可以拆成幾則短訊息"],
    ["聊開後可以把兩人放進同一個好笑的場景。", "聊開後可以一起想像。"],
    ["丟一個她會想回應的小觀點或小挑戰；", "丟一個小觀點；"],
  ];
  for (const [from, to] of broken) {
    assert(GUIDE_V3_SECTIONS.A5.includes(from), from);
    const sections = {
      ...GUIDE_V3_SECTIONS,
      A5: GUIDE_V3_SECTIONS.A5.replace(from, to),
    };
    assertThrows(
      () =>
        writeSystemPromptTwoStage(sections, undefined, undefined, {
          writerTidy: true,
        }),
      Error,
      "two_stage_prompts",
      from,
    );
    // 沒開不受影響。
    writeSystemPromptTwoStage(sections);
  }
});

// ── 條目 ────────────────────────────────────────────────────────────────────

Deno.test("寫卡除雷：寫卡看到的 B44 換成 Bruce 11/13 的寫法（沒有例句）；去尷尬也開時 B04 照去尷尬；其他條目照舊", () => {
  const b44 = WRITER_TIDY_ENTRY_WRITING.B44;
  assertEquals(Object.keys(WRITER_TIDY_ENTRY_WRITING), ["B44"]);
  assertEquals(
    b44,
    "她問有沒有加分，多半是開玩笑或撒嬌，順著玩就好；不給評分理由，不說「我很欣賞」。她問「你覺得我是怎樣的人」時，照實講一個印象，不列優缺點、不評分",
  );
  for (const gone of ["例如", "願意踩雷", "還在認識你", "直接說喜歡"]) {
    assertEquals(b44.includes(gone), false, gone);
  }
  for (const entry of GUIDE_V3_ENTRIES) {
    // 都沒開：照兩段式（跟今天一樣）。
    assertEquals(
      writerEntryWriting()(entry),
      twoStageEntryWriting(entry),
      entry.id,
    );
    // 只開去尷尬：跟今天的去尷尬一樣。
    assertEquals(
      writerEntryWriting({ awkwardFix: true })(entry),
      awkwardFixEntryWriting(entry),
      entry.id,
    );
    assertEquals(
      writerEntryWriting({ writerTidy: true })(entry),
      entry.id === "B44" ? b44 : twoStageEntryWriting(entry),
      entry.id,
    );
    assertEquals(
      writerEntryWriting({ writerTidy: true, awkwardFix: true })(entry),
      entry.id === "B44" ? b44 : awkwardFixEntryWriting(entry),
      entry.id,
    );
  }
});

Deno.test("寫卡除雷（字 9）：說明步驟的條目寫法——沒開全部照說明書原文；開了 B44 跟寫卡一致，去尷尬也開時 B04 也一致；其他條目照原文", () => {
  for (const entry of GUIDE_V3_ENTRIES) {
    assertEquals(explainEntryWriting()(entry), entry.writing, entry.id);
    // 只開去尷尬：說明照舊看原文（今天的行為）。
    assertEquals(
      explainEntryWriting({ awkwardFix: true })(entry),
      entry.writing,
      entry.id,
    );
    assertEquals(
      explainEntryWriting({ writerTidy: true })(entry),
      entry.id === "B44" ? WRITER_TIDY_ENTRY_WRITING.B44 : entry.writing,
      entry.id,
    );
    assertEquals(
      explainEntryWriting({ writerTidy: true, awkwardFix: true })(entry),
      entry.id === "B44"
        ? WRITER_TIDY_ENTRY_WRITING.B44
        : entry.id === "B04"
        ? AWKWARD_FIX_ENTRY_WRITING.B04
        : entry.writing,
      entry.id,
    );
  }
});

// ── 規格行：兩個人的畫面 ─────────────────────────────────────────────────────

const base: CardSpec = {
  task: "接住",
  method: "只用反應",
  voice: "預設",
  questionBudget: 0,
  push: null,
  angle: 0,
  answer: { main: { line: 1, with: [] } },
};

Deno.test("寫卡除雷：「兩個人」的接下來換成新寫法（不憑空造場景、沒有就短短接住）；其他走向與沒開照舊", () => {
  const two: CardSpec = { ...base, direction: "兩個人" };
  const off = cardSpecLineTwoStage(two, 4, HER);
  for (const options of [{}, { awkwardFix: true }]) {
    const on = cardSpecLineTwoStage(two, 4, HER, {
      ...options,
      writerTidy: true,
    });
    assert(on.includes(`接下來：${WRITER_TIDY_TWO_PEOPLE_TEXT}`), on);
    assertEquals(on.includes("放進同一個輕鬆或好笑的畫面"), false);
    assertEquals(
      on.replace(WRITER_TIDY_TWO_PEOPLE_TEXT, DIRECTION_TEXT.兩個人),
      off,
    );
    // 沒開：跟今天一樣。
    assertEquals(cardSpecLineTwoStage(two, 4, HER, options), off);
  }
  assertEquals(
    WRITER_TIDY_TWO_PEOPLE_TEXT,
    "她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過，不憑空造場景；沒有就短短接住。不約時間，也不說要替她做什麼",
  );
  // 原本的界線照留。
  assert(WRITER_TIDY_TWO_PEOPLE_TEXT.endsWith("不約時間，也不說要替她做什麼"));
  // 其他走向、沒有走向的卡：開不開一字不差。
  const others: CardSpec[] = [
    base,
    { ...base, direction: "停在這" },
    { ...base, direction: "說他的" },
    { ...base, direction: "問下去", questionBudget: 1 },
    {
      ...base,
      direction: "問下去",
      questionBudget: 1,
      directionAnswerFirst: true,
    },
    { ...base, task: "共鳴", direction: "站她那邊" },
    { ...base, task: "共鳴", direction: "陪著她" },
    { ...base, task: "帶張力", questionBudget: 1 },
    { ...base, task: "推進", push: "具體邀約", questionBudget: 1 },
    { ...base, direction: "兩個人", directionRepeat: true },
  ];
  for (const spec of others.slice(0, -1)) {
    for (const options of [{}, { awkwardFix: true }]) {
      assertEquals(
        cardSpecLineTwoStage(spec, 2, HER, { ...options, writerTidy: true }),
        cardSpecLineTwoStage(spec, 2, HER, options),
        JSON.stringify(spec),
      );
    }
  }
  // 重複的「兩個人」：新寫法之後照樣加註落點不同。
  const repeated = cardSpecLineTwoStage(others.at(-1)!, 5, HER, {
    writerTidy: true,
  });
  assert(
    repeated.includes(
      `接下來：${WRITER_TIDY_TWO_PEOPLE_TEXT}｜落點要跟前面同走向的那張不同`,
    ),
    repeated,
  );
});

// ── 稱讚那一段 ──────────────────────────────────────────────────────────────

Deno.test("寫卡除雷：輕輕誇那一句拿掉例句、前面一字不改；直接誇照舊；沒開照舊", () => {
  assertEquals(
    WRITER_TIDY_LIGHT_PRAISE_TEXT,
    "她傳自拍、問他好不好看或討稱讚時：輕輕誇一句、不用給太多，帶點玩笑、留一點讓她猜。",
  );
  // 上面那一句去掉例句就是這一句。
  assertEquals(
    PRAISE_TEXT.light.replace(
      "，像她傳自拍時回「美啊 已戀愛。哈哈哈哈 不錯啦」。",
      "。",
    ),
    WRITER_TIDY_LIGHT_PRAISE_TEXT,
  );
  assert(PRAISE_TEXT.light.includes("美啊 已戀愛"));
  assertEquals(PRAISE_TEXT.light_short, PRAISE_TEXT.light);
  for (const style of ["light", "light_short", "direct"] as PraiseStyle[]) {
    assertEquals(praiseSection(style), `## 稱讚\n${PRAISE_TEXT[style]}`);
    assertEquals(
      praiseSection(style, { writerTidy: false }),
      praiseSection(style),
    );
    const on = praiseSection(style, { writerTidy: true });
    assertEquals(on.includes("美啊"), false, style);
    assertEquals(
      on,
      `## 稱讚\n${
        style === "direct" ? PRAISE_TEXT.direct : WRITER_TIDY_LIGHT_PRAISE_TEXT
      }`,
    );
  }
});

function plan(
  options: Record<string, unknown>,
  t: ReadTags = tags(),
  two: TwoStageTags = stage(),
) {
  return planTurn(TURNS, t, NO_SAFETY_HITS, undefined, two, {
    directions: true,
    awkwardFix: true,
    writerTrim: true,
    ...options,
  });
}

Deno.test("praiseWanted：只看讀局面有沒有標到 B22（她傳自拍或照片）、B44（她討他的看法）", () => {
  assertEquals(PRAISE_ENTRY_IDS, ["B22", "B44"]);
  assertEquals(praiseWanted(tags()), false);
  assertEquals(praiseWanted(tags({ matchedEntries: ["B04", "B43"] })), false);
  assertEquals(praiseWanted(tags({ matchedEntries: ["B22"] })), true);
  assertEquals(praiseWanted(tags({ matchedEntries: ["B03", " B44 "] })), true);
});

Deno.test("planTurn：寫卡除雷沒開（沒給或 false）整份計畫跟今天一模一樣——每次都有 praise", () => {
  for (const t of [tags(), tags({ matchedEntries: ["B22"] })]) {
    const today = plan({}, t);
    assertEquals(today.praise, "light");
    assertEquals(plan({ writerTidy: false }, t), today);
  }
});

Deno.test("planTurn：寫卡除雷開——沒標到 B22、B44 時計畫沒有 praise 這個 key，其他欄位（決定、排卡、條目）都不變；標到時整份跟沒開一樣", () => {
  const today = plan({});
  const on = plan({ writerTidy: true });
  assertEquals("praise" in on, false);
  assertEquals(on, (({ praise: _praise, ...rest }) => rest)(today));
  for (const id of PRAISE_ENTRY_IDS) {
    const t = tags({ matchedEntries: [id] });
    assertEquals(plan({ writerTidy: true }, t), plan({}, t), id);
    assertEquals(plan({ writerTidy: true }, t).praise, "light", id);
  }
  // 已經在交往、她撒嬌示愛：標到才帶，帶的是直接誇。
  const couple = stage({ establishedCouple: true, herAffection: true });
  assertEquals("praise" in plan({ writerTidy: true }, tags(), couple), false);
  assertEquals(
    plan({ writerTidy: true }, tags({ matchedEntries: ["B22"] }), couple)
      .praise,
    "direct",
  );
  // 婉拒收尾也一樣（那一張收卡本來也帶 praise）。
  const declined = tags({
    declinedOrBoundary: true,
    inviteReadiness: "婉拒過",
  });
  const closeToday = plan({}, declined);
  assertEquals(closeToday.decision, "close");
  assertEquals(closeToday.praise, "light");
  assertEquals("praise" in plan({ writerTidy: true }, declined), false);
});

Deno.test("planTurn：寫卡除雷開、這次抽到短版稱讚——沒標到 B22、B44 時不排短版的誇法（沒有一張卡帶 shortPraise）；標到時照排", () => {
  const short = { lightShortPraise: true };
  const today = plan(short);
  assertEquals(today.praise, "light_short");
  assertEquals(today.specs.filter((s) => s.shortPraise).length, 1);
  const on = plan({ ...short, writerTidy: true });
  assertEquals("praise" in on, false);
  assertEquals(on.specs.some((s) => s.shortPraise), false);
  // 其他欄位不變：拿掉 shortPraise 那個記號後，每張卡的規格一樣。
  assertEquals(
    on.specs,
    today.specs.map(({ shortPraise: _shortPraise, ...rest }) => rest),
  );
  const selfie = tags({ matchedEntries: ["B22"] });
  assertEquals(
    plan({ ...short, writerTidy: true }, selfie),
    plan(short, selfie),
  );
  assertEquals(
    plan({ ...short, writerTidy: true }, selfie).specs.filter((s) =>
      s.shortPraise
    ).length,
    1,
  );
});

// ── 寫卡與說明的使用者訊息 ────────────────────────────────────────────────────

function writeUser(
  p: ReturnType<typeof plan>,
  options: Record<string, boolean>,
  t: ReadTags,
) {
  return writeUserPromptTwoStage({
    turns: TURNS,
    tags: t,
    entries: p.writerEntries ?? p.entries,
    cards: p.specs,
    praise: p.praise,
    awkwardFix: true,
    ...options,
  });
}

Deno.test("寫卡使用者訊息：寫卡除雷開、她沒傳自拍也沒討看法——整段「## 稱讚」不出現，其他字跟沒開一樣", () => {
  const t = tags();
  const off = writeUser(plan({}, t), {}, t);
  const on = writeUser(plan({ writerTidy: true }, t), { writerTidy: true }, t);
  assert(off.includes("## 稱讚\n"));
  assertEquals(on.includes("## 稱讚"), false);
  assertEquals(on.includes("美啊"), false);
  // 這一組排到一張「兩個人」（綠燈、她回得熱絡、沒有推進）：那一張的接下來也換新的。
  assert(off.includes(`接下來：${DIRECTION_TEXT.兩個人}`));
  assertEquals(
    on,
    off.replace(`${praiseSection("light")}\n\n`, "").replace(
      DIRECTION_TEXT.兩個人,
      WRITER_TIDY_TWO_PEOPLE_TEXT,
    ),
  );
});

Deno.test("寫卡使用者訊息：寫卡除雷開、標到 B22——帶「## 稱讚」那一段、裡面沒有例句；標到 B44——條目是新寫法、稱讚也帶", () => {
  const selfie = tags({ matchedEntries: ["B22"] });
  const off = writeUser(plan({}, selfie), {}, selfie);
  const on = writeUser(plan({ writerTidy: true }, selfie), {
    writerTidy: true,
  }, selfie);
  assert(on.includes(`## 稱讚\n${WRITER_TIDY_LIGHT_PRAISE_TEXT}\n`));
  assertEquals(on.includes("美啊"), false);
  assertEquals(
    on,
    off.replace(PRAISE_TEXT.light, WRITER_TIDY_LIGHT_PRAISE_TEXT).replace(
      DIRECTION_TEXT.兩個人,
      WRITER_TIDY_TWO_PEOPLE_TEXT,
    ),
  );

  const asked = tags({ herMove: "問他意見", matchedEntries: ["B44"] });
  const b44 = GUIDE_V3_ENTRIES.find((e) => e.id === "B44")!;
  const offAsked = writeUser(plan({}, asked), {}, asked);
  const onAsked = writeUser(plan({ writerTidy: true }, asked), {
    writerTidy: true,
  }, asked);
  assert(offAsked.includes(`- B44（${b44.trigger}）：${b44.writing}`));
  assert(
    onAsked.includes(
      `- B44（${b44.trigger}）：${WRITER_TIDY_ENTRY_WRITING.B44}`,
    ),
  );
  assertEquals(onAsked.includes("願意踩雷"), false);
  assert(onAsked.includes(`## 稱讚\n${WRITER_TIDY_LIGHT_PRAISE_TEXT}\n`));
  assertEquals(
    onAsked,
    offAsked.replace(b44.writing, WRITER_TIDY_ENTRY_WRITING.B44).replace(
      PRAISE_TEXT.light,
      WRITER_TIDY_LIGHT_PRAISE_TEXT,
    ),
  );
});

Deno.test("寫卡看得到的字裡沒有給他照著講的例句（寫卡除雷加去尷尬）：還好啦、美啊 已戀愛、願意踩雷這點我很欣賞都不在", () => {
  const options = {
    tensionStyle: true,
    writerTrim: true,
    awkwardFix: true,
    writerTidy: true,
  };
  const writing = writerEntryWriting(options);
  const visible = [
    system(options),
    ...GUIDE_V3_ENTRIES.map(writing),
    ...(["light", "light_short", "direct"] as PraiseStyle[]).map((style) =>
      praiseSection(style, { writerTidy: true })
    ),
    WRITER_TIDY_TWO_PEOPLE_TEXT,
  ].join("\n");
  for (const example of ["還好啦", "美啊 已戀愛", "願意踩雷這點我很欣賞"]) {
    assertEquals(visible.includes(example), false, example);
  }
  // 沒開時這三句都還在（確認上面不是空比）。
  const today = [
    system({ tensionStyle: true, writerTrim: true }),
    ...GUIDE_V3_ENTRIES.map(twoStageEntryWriting),
    praiseSection("light"),
  ].join("\n");
  for (const example of ["還好啦", "美啊 已戀愛", "願意踩雷這點我很欣賞"]) {
    assert(today.includes(example), example);
  }
});

function explainUser(
  t: ReadTags,
  options: Record<string, unknown>,
  praise?: PraiseStyle,
) {
  return explainUserPrompt({
    tags: t,
    herLatest: HER,
    entries: GUIDE_V3_ENTRIES.filter((e) => t.matchedEntries.includes(e.id)),
    cards: [{ slot: 1, spec: base, messages: ["九層塔長大了記得分我一點"] }],
    ...(praise ? { praise } : {}),
    ...options,
  });
}

Deno.test("說明的使用者訊息（字 9、字 6）：沒開一字不差；開了 B44、B04（去尷尬也開時）用寫卡看到的寫法，稱讚那一句沒有例句", () => {
  const t = tags({ matchedEntries: ["B04", "B44", "B22"] });
  const today = explainUser(t, {}, "light");
  assertEquals(explainUser(t, { writerTidy: false }, "light"), today);
  // 只開去尷尬：說明照舊（今天的行為，去尷尬不動說明）。
  assertEquals(explainUser(t, { awkwardFix: true }, "light"), today);
  const b04 = GUIDE_V3_ENTRIES.find((e) => e.id === "B04")!;
  const b44 = GUIDE_V3_ENTRIES.find((e) => e.id === "B44")!;
  assert(today.includes(`- ${b04.trigger}：${b04.writing}`));
  assert(today.includes(`- ${b44.trigger}：${b44.writing}`));

  const tidy = explainUser(t, { writerTidy: true }, "light");
  assertEquals(
    tidy,
    today.replace(b44.writing, WRITER_TIDY_ENTRY_WRITING.B44).replace(
      PRAISE_TEXT.light,
      WRITER_TIDY_LIGHT_PRAISE_TEXT,
    ),
  );
  const both = explainUser(t, { writerTidy: true, awkwardFix: true }, "light");
  assertEquals(
    both,
    tidy.replace(b04.writing, AWKWARD_FIX_ENTRY_WRITING.B04),
  );
  assertEquals(both.includes("不急著回誇"), false);
  // 沒有 praise 就沒有稱讚那一段（計畫沒標到 B22、B44 時）。
  assertEquals(
    explainUser(tags(), { writerTidy: true }).includes("## 稱讚"),
    false,
  );
});

// ── 外洩哨兵 ────────────────────────────────────────────────────────────────

Deno.test("寫卡除雷的哨兵：每一句都出自開著時寫卡看到的字、夠長會被比對；每一處新加的字單獨照抄都擋得到", () => {
  const live = { tensionStyle: true, writerTrim: true, awkwardFix: true };
  const prompt = [
    system({ ...live, writerTidy: true }),
    WRITER_TIDY_ENTRY_WRITING.B44,
    WRITER_TIDY_TWO_PEOPLE_TEXT,
  ].join("\n");
  for (const s of WRITER_TIDY_WRITER_SENTINELS) {
    assert(prompt.includes(s), s);
    assert(containsPromptLeak(`好啊 ${s}`, [s]), s);
  }
  // 新加的字：系統提示詞換掉的七行裡新的那一段（標題太短、範例只有佔位符，不比），加 B44 兩句、「兩個人」的接下來。
  const added = [
    "接住就夠，有真的反應再加，不硬加。",
    "一件事盡量只回一則；她一段話裡講了不同的事，才分開回，總量還是跟她相當。",
    "她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過，不憑空造場景。",
    "跟當下話題自然吻合時，才丟一個她會想回應的小觀點或小挑戰，不是每張都要；",
    "messages 通常 1 則；她講了不同的事、要分開回時才 2–3 則。",
    "她問有沒有加分，多半是開玩笑或撒嬌，順著玩就好；不給評分理由，不說「我很欣賞」。",
    "她問「你覺得我是怎樣的人」時，照實講一個印象，不列優缺點、不評分",
    WRITER_TIDY_TWO_PEOPLE_TEXT,
    "不憑空造場景；沒有就短短接住。",
  ];
  for (const text of added) {
    assert(prompt.includes(text), text);
    assert(containsPromptLeak(text, WRITER_TIDY_WRITER_SENTINELS), text);
  }
});

Deno.test("寫卡除雷：說明多比的哨兵是 B44 新寫法的整句——整句照抄才擋，借半句講道理不擋；B04 那一句跟去尷尬卡片的哨兵是同一段", () => {
  // 兩句合起來就是 B44 的新寫法。
  assertEquals(
    WRITER_TIDY_EXPLAIN_SENTINELS.join("。"),
    WRITER_TIDY_ENTRY_WRITING.B44,
  );
  for (const s of WRITER_TIDY_EXPLAIN_SENTINELS) {
    assert(containsPromptLeak(`這張${s}。`, [s]), s);
  }
  for (const s of AWKWARD_FIX_ENTRY_SENTINELS) {
    assert(AWKWARD_FIX_ENTRY_WRITING.B04.includes(s), s);
    assert(AWKWARD_FIX_WRITER_SENTINELS.includes(s), s);
  }
  // 說明自己會講的白話、或只借條目裡的半句：不擋（擋了那一張就沒有說明）。
  const fine = [
    "她問有沒有加分多半是在撒嬌，這張順著她玩，沒有認真幫她打分數。",
    "她誇你的時候大方接下來，再把同樣的感受回給她，兩個人都舒服。",
    "她問你覺得她是怎樣的人，這張照實講了一個印象，沒有列優缺點。",
    "這張照實講一個印象，不列優缺點、不評分，聽起來比較像真心話。",
    "她多半是在撒嬌，順著玩就好；不給評分理由，不說「我很欣賞」，她比較放鬆。",
    "不推辭、不解釋，順著她的話說下去，她會覺得你接得住。",
  ];
  for (const text of fine) {
    assertEquals(
      containsPromptLeak(text, [
        ...WRITER_TIDY_EXPLAIN_SENTINELS,
        ...AWKWARD_FIX_ENTRY_SENTINELS,
      ]),
      false,
      text,
    );
  }
  // 卡片那邊照舊比短片段：給她的訊息不會這樣寫。
  for (
    const part of [
      "不給評分理由，不說「我很欣賞」",
      "照實講一個印象，不列優缺點、不評分",
    ]
  ) assert(WRITER_TIDY_WRITER_SENTINELS.includes(part), part);
});

Deno.test("寫卡除雷的哨兵不擋正常的卡（講到一起做什麼、順著玩、只回一則的句子）", () => {
  const cards = [
    "九層塔長大了記得分我一點",
    "那下次我們一起去採 我負責提籃子",
    "聽起來很療癒欸 每天都有東西可以期待",
    "有加分啊 而且加很多",
    "我覺得你是那種說到就會去做的人",
    "不硬加啦 你想加什麼就加什麼",
    "一句帶過就好 我懂",
    // 兩個人在討論改劇本（主審第 1 輪 P3）：「一句帶過，不憑空造場景」本身是講得通的話，不拿來當哨兵。
    "那段就一句帶過，不憑空造場景",
    "我覺得中間那場可以一句帶過 不憑空造場景 節奏會比較順",
    "順著玩就好 不用想太多",
    "接住就夠了啦 剩下的我來",
    "哈哈那我有點榮幸欸 ／ 我也覺得跟你聊天很自在",
    "機場睡一晚也太猛了吧 ／ 是航班延誤還是故意的？",
  ];
  for (const card of cards) {
    assertEquals(
      containsPromptLeak(card, WRITER_TIDY_WRITER_SENTINELS),
      false,
      card,
    );
  }
});
