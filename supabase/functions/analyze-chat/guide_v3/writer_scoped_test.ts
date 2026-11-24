// 只帶這一輪用得到的段落（開關 ANALYZE_GUIDE_V3_WRITER_SCOPED；Bruce 2026-11-24 修改規格第 2 版字 7、字 8）的純函式測試：寫卡
// 系統提示詞 A5 的任務定義與「她丟來的球」搬到使用者訊息，只列這一輪排到的任務與讀局面判的那一種球；字一個都不另外改、一行都
// 不漏；說明書多了不認得的行就丟錯；新加那兩處的外洩哨兵。沒開時一字不差。對話全部新寫。從正式入口走的在
// phase2_flags_handler_test.ts。
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { containsPromptLeak } from "../../_shared/prompt_leak_guard.ts";
import { GUIDE_V3_SECTIONS } from "./guide_text.ts";
import { planTurn } from "./plan.ts";
import { HER_MOVES, type ReadTags, type TwoStageTags } from "./read_tags.ts";
import type { CardSpec, Task } from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";
import {
  AWKWARD_FIX_TENSION_SENTENCE,
  TENSION_STYLE_LINE,
  twoStageWriterSections,
  WRITER_SCOPED_BALL_LINE,
  WRITER_SCOPED_BALL_TITLE,
  WRITER_SCOPED_MANY_LINES,
  WRITER_SCOPED_MANY_LINES_MIN,
  WRITER_SCOPED_POINTER,
  WRITER_SCOPED_SECTION_TITLE,
  WRITER_SCOPED_TASK_TITLE,
  WRITER_SCOPED_WRITER_SENTINELS,
  writerScopedA5,
  writerScopedSection,
  writeSystemPromptTwoStage,
  writeUserPromptTwoStage,
} from "./two_stage_prompts.ts";

type WriterOptions = NonNullable<
  Parameters<typeof writeSystemPromptTwoStage>[3]
>;

/// 線上的組合加這一版的寫卡除雷，也測其他組合：每一種都要搬得乾淨。
const COMBOS: WriterOptions[] = [
  { tensionStyle: true, writerTrim: true, awkwardFix: true, writerTidy: true },
  { tensionStyle: true, writerTrim: true, awkwardFix: true },
  { tensionStyle: true, writerTrim: true },
  { tensionStyle: false, writerTrim: false },
  { tensionStyle: false, writerTrim: false, writerTidy: true },
  { tensionStyle: false, writerTrim: true, awkwardFix: true },
];

const system = (options: WriterOptions) =>
  writeSystemPromptTwoStage(undefined, undefined, undefined, options);
const writerA5 = (options: WriterOptions = COMBOS[0]) =>
  twoStageWriterSections(undefined, options).A5;

const TASKS: readonly Task[] = ["接住", "共鳴", "帶張力", "推進", "收"];

function card(task: Task, overrides: Partial<CardSpec> = {}): CardSpec {
  return {
    task,
    method: "只用反應",
    voice: "預設",
    questionBudget: 0,
    push: task === "推進" ? "具體邀約" : null,
    angle: 0,
    ...overrides,
  };
}

function section(
  cards: readonly CardSpec[],
  herMove: ReadTags["herMove"] = "認真問",
  herLatestCount = 1,
  options: WriterOptions = COMBOS[0],
) {
  return writerScopedSection({
    a5: writerA5(options),
    cards,
    herMove,
    herLatestCount,
  });
}

/// 那一段標題以下的行。
const body = (text: string) => text.split("\n").slice(1);

// ── 系統提示詞 ──────────────────────────────────────────────────────────────

Deno.test("只帶這一輪用得到的段落沒開（沒給或 false）：寫卡的系統提示詞一字不差", () => {
  for (const combo of COMBOS) {
    assertEquals(system({ ...combo, writerScoped: false }), system(combo));
  }
});

Deno.test("只帶這一輪用得到的段落開：系統提示詞只少了任務的五條定義與「她丟來的球」整段、多一句指引；其他行一字不差、順序不變", () => {
  for (const combo of COMBOS) {
    const off = system(combo).split("\n");
    const on = system({ ...combo, writerScoped: true }).split("\n");
    // 開著的每一行都在沒開的那一份裡，只有指引那一句是新的。
    assertEquals(
      on.filter((l) => !off.includes(l)),
      [WRITER_SCOPED_POINTER],
      JSON.stringify(combo),
    );
    // 少掉的行：有字的行照順序對，開著的那一份（去掉指引）是沒開那一份的子序列，對不上的就是搬走的。
    const kept = on.filter((l) => l !== "" && l !== WRITER_SCOPED_POINTER);
    let matched = 0;
    const moved = off.filter((l) => l !== "").filter((l) => {
      if (kept[matched] !== l) return true;
      matched++;
      return false;
    });
    assertEquals(matched, kept.length, JSON.stringify(combo));
    const a5 = writerA5(combo).split("\n");
    const taskStart = a5.indexOf(`**${WRITER_SCOPED_TASK_TITLE}**`);
    const methodStart = a5.indexOf("**他的事怎麼寫**");
    const ballStart = a5.indexOf(`**${WRITER_SCOPED_BALL_TITLE}**`);
    const flirtStart = a5.indexOf("**曖昧**");
    assertEquals(
      moved,
      [
        ...a5.slice(taskStart + 1, methodStart),
        ...a5.slice(ballStart, flirtStart),
      ].filter((l) => l !== ""),
      JSON.stringify(combo),
    );
    const text = on.join("\n");
    // 小標「任務」還在，下面是指引；「她丟來的球」的小標也拿掉。
    assert(
      text.includes(`**任務**\n\n${WRITER_SCOPED_POINTER}\n\n**他的事怎麼寫**`),
    );
    assertEquals(text.includes(WRITER_SCOPED_BALL_TITLE), false);
    for (const task of TASKS) {
      assertEquals(text.includes(`- **${task}**：`), false, task);
    }
    assertEquals(text.includes("手法輪流用"), false);
    // 留在系統提示詞的段落：他的事怎麼寫、口吻、曖昧（含上限那一條）、最後那一段、快檢與輸出格式。
    for (
      const stays of [
        "- **只用反應**：",
        "- **照他**：",
        "- 上限：點破她在想他、說喜歡、說想見她。",
        "不帶性行為的暗示。",
        "- 份量相當：",
        "### A6 送出前快檢",
        "## 輸出格式",
        "## 安全底線",
      ]
    ) assert(text.includes(stays), stays);
  }
});

Deno.test("只帶這一輪用得到的段落開：線上的組合系統提示詞少一千字以上", () => {
  const off = [...system(COMBOS[0])].length;
  const on = [...system({ ...COMBOS[0], writerScoped: true })].length;
  assert(off - on > 1000, `${off} → ${on}`);
});

// ── 使用者訊息多的那一段 ──────────────────────────────────────────────────────

Deno.test("那一段：五種任務都排到時，五條定義整條照列（連同子項目），先後照說明書；字跟寫卡看到的 A5 一模一樣", () => {
  for (const combo of COMBOS) {
    const a5 = writerA5(combo).split("\n");
    const taskStart = a5.indexOf(`**${WRITER_SCOPED_TASK_TITLE}**`);
    const methodStart = a5.indexOf("**他的事怎麼寫**");
    const all = a5.slice(taskStart + 1, methodStart).filter((l) => l !== "");
    // 卡片的先後不影響：倒過來排也照說明書的先後列。
    const text = section(
      [...TASKS].reverse().map((t) => card(t)),
      "認真問",
      1,
      combo,
    );
    assertEquals(text.split("\n")[0], WRITER_SCOPED_SECTION_TITLE);
    assertEquals(body(text), all, JSON.stringify(combo));
  }
});

Deno.test("那一段：只列這一輪排到的任務——她心情差只有共鳴一條；沒排帶張力就沒有手法清單、沒排推進就沒有推進那七行", () => {
  const mood = section([card("共鳴"), card("共鳴")], "情緒");
  assertEquals(body(mood).length, 1);
  assert(body(mood)[0].startsWith("- **共鳴**："));
  for (const gone of ["帶張力", "手法輪流用", "推進", "種子", "具體邀約"]) {
    assertEquals(mood.includes(gone), false, gone);
  }

  const plain = section([card("接住"), card("帶張力"), card("接住")]);
  assertEquals(
    body(plain).filter((l) => l.startsWith("- ")).map((l) => l.slice(0, 9)),
    ["- **接住**：", "- **帶張力**"],
  );
  assert(plain.includes("  - 手法輪流用：誇張解讀"));
  assert(plain.includes(TENSION_STYLE_LINE));
  assertEquals(plain.includes("- **推進**："), false);
  assertEquals(plain.includes("  - 種子："), false);

  const invite = section([card("推進"), card("接住")]);
  const lines = body(invite);
  assert(lines[0].startsWith("- **接住**："));
  assertEquals(lines[1], "- **推進**：照程式給的動作寫。");
  assertEquals(lines.slice(2).every((l) => l.startsWith("  - ")), true);
  assertEquals(lines.length, 2 + 7);
  assertEquals(invite.includes("手法輪流用"), false);

  const close = section([card("收")]);
  assertEquals(body(close).length, 1);
  assert(body(close)[0].startsWith("- **收**："));
});

Deno.test("那一段：她開心分享時換上的那張共鳴不帶共鳴的定義（任務字自己講完了）；同一輪另有一般的共鳴卡才帶", () => {
  const happy = card("共鳴", { note: "happy_share" });
  const text = section([card("接住"), happy, card("帶張力")]);
  assertEquals(text.includes("- **共鳴**："), false);
  assert(text.includes("- **接住**："));
  assert(section([happy, card("共鳴")]).includes("- **共鳴**："));
  // 只有那一張時，那一段只剩標題（實際排卡不會只排這一張）。
  assertEquals(section([happy]), WRITER_SCOPED_SECTION_TITLE);
});

Deno.test("那一段：她丟來的球只列讀局面判的那一種；她這一輪傳了三則以上再加「一輪連發多句」；其他類別不列", () => {
  const a5 = writerA5();
  const ball = (move: ReadTags["herMove"], count = 1) =>
    body(section([card("接住")], move, count)).slice(1);
  const expected: Partial<Record<ReadTags["herMove"], string>> = {
    生活:
      "- 生活、事情：挑他真的有感的細節回應；只回對稱的事實，話題會停在原地。",
    高點:
      "- 高點（她帶著情緒和畫面分享）：用內容接住，一兩句就好，接得住比回得快重要。",
    調侃: "- 調侃他：她在邀他一起玩，順著加碼；一辯解就變成認真了。",
    試探:
      "- 試探（挑戰他的立場或價值）：她在看他穩不穩；穩住，用好笑改變感覺，不講道理、不解釋，也不說破。",
    煞車:
      "- 煞車（忙、累、去洗澡、說自己很無聊、轉話題）：順著她，給台階、換軌或乾脆收；追問只會讓她更想退。",
  };
  assertEquals(
    Object.keys(WRITER_SCOPED_BALL_LINE).sort(),
    Object.keys(expected).sort(),
  );
  for (const move of HER_MOVES) {
    const line = expected[move];
    assertEquals(ball(move), line ? [line] : [], move);
    if (line) assert(a5.includes(line), move);
  }
  const many = "- 一輪連發多句：挑一兩顆最有情緒或畫面的球接，流水帳可略。";
  assert(many.startsWith(WRITER_SCOPED_MANY_LINES));
  assertEquals(WRITER_SCOPED_MANY_LINES_MIN, 3);
  assertEquals(ball("生活", 2), [expected.生活!]);
  assertEquals(ball("生活", 3), [expected.生活!, many]);
  assertEquals(ball("問他意見", 4), [many]);
  assertEquals(ball("情緒", 2), []);
});

Deno.test("那一段的字照寫卡當下看到的那一份：帶張力改寫法、去尷尬、寫卡除雷開著時各自的新字都在；沒開就是兩段式的原字", () => {
  const cards = [card("接住"), card("帶張力"), card("推進")];
  const all = section(cards, "生活", 1, COMBOS[0]);
  assert(all.includes(TENSION_STYLE_LINE));
  assert(all.includes(AWKWARD_FIX_TENSION_SENTENCE));
  assert(all.includes("接住就夠，有真的反應再加，不硬加。"));
  assert(all.includes("她問的是具體的事（在哪、怎麼去），先給答案；由他帶，"));
  const plain = section(cards, "生活", 1, {
    tensionStyle: false,
    writerTrim: false,
  });
  assertEquals(plain.includes(TENSION_STYLE_LINE), false);
  assertEquals(plain.includes(AWKWARD_FIX_TENSION_SENTENCE), false);
  assert(plain.includes("  - 推拉：推只推觀點、喜好或合不合"));
  assert(plain.includes("先接受她給的話題和設定，再往上加他的反應或看法。"));
});

Deno.test("一行都不漏：搬走的每一行，在排到那個任務、判到那種球（或連發）時都會出現在那一段", () => {
  for (const combo of COMBOS) {
    const off = system(combo).split("\n");
    const on = new Set(system({ ...combo, writerScoped: true }).split("\n"));
    const moved = off.filter((l) =>
      l !== "" && !on.has(l) && l !== `**${WRITER_SCOPED_BALL_TITLE}**`
    );
    const everything = new Set([
      ...body(section(TASKS.map((t) => card(t)), "認真問", 1, combo)),
      ...HER_MOVES.flatMap((move) =>
        body(section([card("接住")], move, 3, combo))
      ),
    ]);
    for (const line of moved) assert(everything.has(line), line);
    assert(moved.length >= 5 + 6);
  }
});

Deno.test("說明書多了這裡不認得的行（任務那一段多一條、球那一段多一行或少一行）：開著時直接丟錯，不會搬走之後悄悄看不到；沒開照舊組得出來", () => {
  const withA5 = (a5: string) => ({ ...GUIDE_V3_SECTIONS, A5: a5 });
  const original = GUIDE_V3_SECTIONS.A5;
  const broken = [
    // 任務那一段多一條不屬於五種任務的說明。
    original.replace(
      "\n\n**「有他」做法**",
      "\n- 新的一條：不屬於任何一種任務。\n\n**「有他」做法**",
    ),
    // 球那一段多一行。
    original.replace(
      "- 一輪連發多句：",
      "- 她只回貼圖：順著她的情緒回。\n- 一輪連發多句：",
    ),
    // 球那一段少一行。
    original.split("\n").filter((l) => !l.startsWith("- 調侃他：")).join("\n"),
    // 小標改名。
    original.replace("**她丟來的球，接法和理由**", "**她丟來的球**"),
  ];
  for (const a5 of broken) {
    assert(a5 !== original);
    assertThrows(
      () =>
        writeSystemPromptTwoStage(withA5(a5), undefined, undefined, {
          writerScoped: true,
        }),
      Error,
      "two_stage_prompts",
    );
    writeSystemPromptTwoStage(withA5(a5));
  }
  assertThrows(
    () =>
      writerScopedSection({
        a5: twoStageWriterSections(withA5(broken[1])).A5,
        cards: [card("接住")],
        herMove: "生活",
        herLatestCount: 1,
      }),
    Error,
    "two_stage_prompts",
  );
});

// ── 寫卡的使用者訊息 ────────────────────────────────────────────────────────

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

const STAGE: TwoStageTags = {
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [{ line: 1, label: "夜市", kind: "其他" }],
};

/// 還沒交往、他只傳過一則：她說昨天去逛夜市（句子全新）。
const TURNS = toTurns([
  { isFromMe: true, content: "昨天有出門嗎" },
  { isFromMe: false, content: "有啊 跟同事去逛夜市 吃到走不動" },
]);

function userPrompt(t: ReadTags, scoped: boolean, two: TwoStageTags = STAGE) {
  const plan = planTurn(TURNS, t, NO_SAFETY_HITS, undefined, two, {
    directions: true,
    awkwardFix: true,
    writerTrim: true,
  });
  return {
    plan,
    text: writeUserPromptTwoStage({
      turns: TURNS,
      tags: t,
      entries: plan.writerEntries ?? plan.entries,
      cards: plan.specs,
      praise: plan.praise,
      awkwardFix: true,
      ...(scoped
        ? { writerScoped: { tensionStyle: true, writerTrim: true } }
        : {}),
    }),
  };
}

Deno.test("寫卡使用者訊息：沒給 writerScoped 一字不差；給了就在情境做法之後、稱讚與卡片規格之前多那一段，其他字不變", () => {
  const t = tags();
  const off = userPrompt(t, false).text;
  const { plan, text: on } = userPrompt(t, true);
  const expected = writerScopedSection({
    a5: twoStageWriterSections(undefined, {
      tensionStyle: true,
      writerTrim: true,
      awkwardFix: true,
    }).A5,
    cards: plan.specs,
    herMove: "生活",
    herLatestCount: 1,
  });
  assertEquals(
    on,
    off.replace("\n\n## 稱讚\n", `\n\n${expected}\n\n## 稱讚\n`),
  );
  const order = [
    "## 這一輪的情境做法",
    WRITER_SCOPED_SECTION_TITLE,
    "## 稱讚",
    "## 卡片規格",
  ].map((title) => on.indexOf(title));
  assertEquals(order.every((at) => at !== -1), true);
  assertEquals([...order].sort((a, b) => a - b), order);
  // 這一組排了接住與帶張力、她在分享生活：兩條定義加一行接法。
  const top = expected.split("\n").filter((l) => !l.startsWith("  - "));
  assertEquals(top.length, 4);
  assertEquals(top[0], WRITER_SCOPED_SECTION_TITLE);
  assert(top[1].startsWith("- **接住**："));
  assert(top[2].startsWith("- **帶張力**："));
  assert(top[3].startsWith("- 生活、事情："));
});

Deno.test("寫卡使用者訊息：她心情差（只排共鳴）時，整份看不到帶張力、推進的定義", () => {
  const t = tags({ herMove: "情緒", herMoodBad: true });
  const { plan, text } = userPrompt(t, true);
  assertEquals(plan.specs.every((s) => s.task === "共鳴"), true);
  assert(text.includes(`${WRITER_SCOPED_SECTION_TITLE}\n- **共鳴**：`));
  for (
    const gone of [
      "- **帶張力**：",
      "手法輪流用",
      "- **推進**：",
      "- **接住**：",
    ]
  ) {
    assertEquals(text.includes(gone), false, gone);
  }
});

// ── 外洩哨兵 ────────────────────────────────────────────────────────────────

Deno.test("只帶這一輪用得到的段落的哨兵：都出自新加的那一句指引與標題、夠長會被比對；照抄就擋，正常的卡不擋", () => {
  const prompt = `${WRITER_SCOPED_POINTER}\n${WRITER_SCOPED_SECTION_TITLE}`;
  for (const s of WRITER_SCOPED_WRITER_SENTINELS) {
    assert(prompt.includes(s), s);
    assert(containsPromptLeak(`好啊 ${s}`, [s]), s);
  }
  for (const text of [WRITER_SCOPED_POINTER, WRITER_SCOPED_SECTION_TITLE]) {
    assert(containsPromptLeak(text, WRITER_SCOPED_WRITER_SENTINELS), text);
  }
  for (
    const normal of [
      "夜市吃到走不動也太幸福",
      "這一輪你請 下一輪換我",
      "任務達成 下次換我帶路",
      "她丟來的球我都接得住啦",
    ]
  ) {
    assertEquals(
      containsPromptLeak(normal, WRITER_SCOPED_WRITER_SENTINELS),
      false,
      normal,
    );
  }
});

Deno.test("writerScopedA5 只動 A5 那兩段：對寫卡看到的 A5 做一次之後，小標的先後是任務、他的事怎麼寫、口吻、曖昧、最後那一段", () => {
  for (const combo of COMBOS) {
    const titles = writerScopedA5(writerA5(combo)).split("\n").filter((l) =>
      /^\*\*.+\*\*$/.test(l)
    );
    assertEquals(titles, [
      "**任務**",
      "**他的事怎麼寫**",
      "**口吻**",
      "**曖昧**",
      combo.writerTidy ? "**寫卡時留意**" : "**每張卡都要做到**",
    ]);
  }
});
