// 說明書 v3.7 的改法（guide_v37.ts；Bruce 2026-11-13 回對齊九題，PR #121 issuecomment-6840742555 第 1、6、7 題）：改出來的字逐字
// 鎖住、線上的 v3.6 沒被動到；第二版開時寫卡與說明都看這一份；輸出格式範例只留一格；五種接法的規格寫「接法」；標到 B29 不留
// 空格。排卡不排帶張力與兩個人的新句子在 card_directions_v2_test.ts，從正式入口走的在 card_directions_v2_handler_test.ts。
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { GUIDE_V3_ENTRIES } from "./entries.ts";
import {
  a5Bullet,
  EXPLAIN_V2_SECTION,
  EXPLAIN_V2_SENTINELS,
  explainSystemPrompt,
  explainUserPrompt,
} from "./explain.ts";
import { GUIDE_V3_SECTION_IDS, GUIDE_V3_SECTIONS } from "./guide_text.ts";
import {
  GUIDE_V37_A5_EDITS,
  GUIDE_V37_ENTRIES,
  GUIDE_V37_ENTRY_WRITING,
  GUIDE_V37_GENERAL_HEADER,
  GUIDE_V37_SECTIONS,
  guideV37Entries,
  guideV37Sections,
} from "./guide_v37.ts";
import {
  BLANK_METHOD_TEXT_WHY_SINGLE,
  cardMethodText,
  WRITE_OUTPUT_FORMAT,
} from "./prompts.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  arrangeCards,
  type CardSpec,
  DIRECTIONS_V2_MAX_CARDS,
} from "./rules.ts";
import {
  cardSpecLineTwoStage,
  HAPPY_SHARE_TASK,
  LIGHT_PRAISE_TEXT_NO_EXAMPLE,
  NATURAL_FIRST_V2_WRITER_RULES,
  POSTURE_V2_WRITER_RULES,
  PRAISE_TEXT,
  praiseSection,
  twoStageWriterSections,
  WRITE_OUTPUT_FORMAT_ONE_THING,
  writeSystemPromptTwoStage,
} from "./two_stage_prompts.ts";
import { WAY_TEXT } from "./card_directions.ts";

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/// 五處改完的整行（Bruce 第 6 題第 3、4、5 條與第 1 題）。
const NEW_A5_LINES = [
  "- **接住**：先接受她給的話題和設定；接住就夠，有真的反應再加，不硬加。認真問的直接答；被問意見先表態，再尊重她決定，只反問會讓她覺得他沒想法。",
  "**寫的時候注意**",
  "- 一則一個重點，說完就停，不補多餘的尾巴。一件事盡量只回一則；她講了不同的事才分開回，一則回一件，總量還是跟她相當。",
  "- 講他自己時（卡片允許的話），說狀態加感受，不寫成行程報告。她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過；不憑空造兩人的場景。",
  "- 讓她也投入：跟當下話題自然吻合時，才丟一個她會想回應的小觀點，不是每張都要；是邀她參與，不是考她。適時帶回她前面講過的事。她自己多說、解釋自己時一定要接住；她給了沒得到回應，下次就不給了。",
];

/// 改掉之後不該再出現在 A5 的舊句子。
const OLD_A5_PARTS = [
  "再往上加他的反應或看法",
  "**每張卡都要做到**",
  "也可以拆成 2–3 則短訊息",
  "聊開後可以把兩人放進同一個好笑的場景",
  "小挑戰",
];

Deno.test("說明書 v3.7：A 段只有 A5 的五行不同、逐字鎖住；線上的 v3.6 原文一個字都沒動", async () => {
  for (const id of GUIDE_V3_SECTION_IDS) {
    if (id !== "A5") {
      assertEquals(GUIDE_V37_SECTIONS[id], GUIDE_V3_SECTIONS[id]);
    }
  }
  const before = GUIDE_V3_SECTIONS.A5.split("\n");
  const after = GUIDE_V37_SECTIONS.A5.split("\n");
  assertEquals(after.length, before.length);
  assertEquals(after.filter((line, i) => line !== before[i]), NEW_A5_LINES);
  assertEquals(GUIDE_V37_A5_EDITS.length, NEW_A5_LINES.length);
  for (const part of OLD_A5_PARTS) {
    assert(GUIDE_V3_SECTIONS.A5.includes(part), part);
    assertEquals(GUIDE_V37_SECTIONS.A5.includes(part), false, part);
  }
  assertEquals(GUIDE_V37_GENERAL_HEADER, "寫的時候注意");
  const joined = GUIDE_V3_SECTION_IDS.map((id) => GUIDE_V37_SECTIONS[id]).join(
    "\n\n",
  );
  assertEquals(joined.length, 5274);
  assertEquals(
    await sha256Hex(joined),
    "c2191c268ee878d74cdaac5a173ef0fa954450f0114ed51fe74ee2d7d5099af7",
  );
  // v3.5 的規則照舊：A 段每次都送給模型，不出現「加分」（Bruce 10/17）。
  for (const id of GUIDE_V3_SECTION_IDS) {
    assertEquals(GUIDE_V37_SECTIONS[id].includes("加分"), false, id);
  }
  // 原文沒被動到（guide_text_test.ts 另外鎖 sha256）；重算一次得到同一份。
  assertEquals(guideV37Sections(), GUIDE_V37_SECTIONS);
  assert(GUIDE_V3_SECTIONS.A5.includes("**每張卡都要做到**"));
});

Deno.test("說明書 v3.7：B 段只有 B04、B29、B44 的寫法不同，觸發、編號、啟用都照舊；新寫法逐字鎖住，舊的例句與留空格都不在", async () => {
  assertEquals(GUIDE_V37_ENTRIES.length, GUIDE_V3_ENTRIES.length);
  const changed: string[] = [];
  GUIDE_V37_ENTRIES.forEach((entry, i) => {
    const original = GUIDE_V3_ENTRIES[i];
    assertEquals(entry.id, original.id);
    assertEquals(entry.trigger, original.trigger, entry.id);
    assertEquals(entry.enabled, original.enabled, entry.id);
    if (entry.writing !== original.writing) changed.push(entry.id);
  });
  assertEquals(changed, ["B04", "B29", "B44"]);
  assertEquals(Object.keys(GUIDE_V37_ENTRY_WRITING).sort(), changed);
  const writing = (id: string) =>
    GUIDE_V37_ENTRIES.find((e) => e.id === id)!.writing;
  assertEquals(
    writing("B04"),
    "好訊號；不推辭、不解釋，順著她的話說下去；可以自然把同樣的感受回給她。簡短自信就夠，不接著撩",
  );
  assertEquals(
    writing("B29"),
    "給一句真實又輕鬆的答案，留一個她好接的點；不訴苦、不數落前任、不自貶。他沒說過原因時，用「還沒遇到適合的」這類誰都能說的回答，不留空格，也不編具體原因",
  );
  assertEquals(
    writing("B44"),
    "她問有沒有加分，多半是開玩笑或撒嬌，順著玩就好；不給評分理由，不說「我很欣賞」。她問「你覺得我是怎樣的人」時，照實講一個印象，不列優缺點、不評分",
  );
  // B04 的新寫法不寫「接受」「收下」：條目寫了，卡片就會把接受說出口（開發組兩次都看到）。
  for (const word of ["接受", "收下"]) {
    assertEquals(writing("B04").includes(word), false, word);
  }
  for (
    const gone of [
      "短短收下",
      "不急著回誇",
      "不收下再撩",
      "他沒說過原因就留空格",
      "有啊，願意踩雷這點我很欣賞",
      "給一個具體、有根據的欣賞",
    ]
  ) {
    assert(GUIDE_V3_ENTRIES.some((e) => e.writing.includes(gone)), gone);
    assertEquals(
      GUIDE_V37_ENTRIES.some((e) => e.writing.includes(gone)),
      false,
      gone,
    );
  }
  const canonical = GUIDE_V37_ENTRIES.map((e) =>
    [e.id, e.trigger, e.writing, String(e.enabled)].join("\t")
  ).join("\n");
  assertEquals(
    await sha256Hex(canonical),
    "51564b350f850b53eb0dc97b4a92b51ec9a6c0dc997853a5ea4d41cdf8ba6518",
  );
  // 要改的條目不在給進來的那一份裡就丟錯，不會悄悄沒改。
  assertThrows(() =>
    guideV37Entries(GUIDE_V3_ENTRIES.filter((e) => e.id !== "B29"))
  );
});

Deno.test("寫卡：說明書 v3.7 之上照舊套兩段式、帶張力改寫法、寫卡瘦身的改法都對得上；第二版看得到五處新句子、看不到帶張力那一條", () => {
  for (
    const options of [
      {},
      { tensionStyle: true },
      { writerTrim: true },
      { tensionStyle: true, writerTrim: true },
    ]
  ) {
    // 第二版沒開時就算拿 v3.7 來組也不會丟錯（改法的每一行都還對得上）。
    twoStageWriterSections(GUIDE_V37_SECTIONS, options);
    const v2 = twoStageWriterSections(GUIDE_V37_SECTIONS, {
      ...options,
      directionsV2: true,
    });
    for (const line of NEW_A5_LINES.slice(0, 4)) {
      assert(v2.A5.split("\n").includes(line), line);
    }
    for (const part of [...OLD_A5_PARTS, "**帶張力**", "手法輪流用"]) {
      assertEquals(v2.A5.includes(part), false, part);
    }
    // 帶張力那一條拿掉之後，它底下的玩笑界線還在寫卡的系統提示詞裡（搬到姿態段；Codex 主審第 1 輪 P2）。
    const system = writeSystemPromptTwoStage(
      GUIDE_V37_SECTIONS,
      undefined,
      undefined,
      { ...options, directionsV2: true },
    );
    for (
      const guard of [
        "虧她做的事，不虧她這個人",
        "不評外表、身材、照片",
        "不碰她在意或受過傷的事",
        "不替她打分、不說她別有用意、不把自己擺得比較厲害",
      ]
    ) {
      assert(system.includes(guard), `${JSON.stringify(options)}：${guard}`);
    }
    // 寫卡瘦身照舊拿掉「讓她也投入」那一行裡的一句；沒開時那一句還在。
    const invest = v2.A5.split("\n").find((l) =>
      l.startsWith("- 讓她也投入：")
    )!;
    assert(
      invest.includes(
        "跟當下話題自然吻合時，才丟一個她會想回應的小觀點，不是每張都要；",
      ),
    );
    assertEquals(
      invest.includes("她自己多說、解釋自己時一定要接住"),
      options.writerTrim !== true,
      JSON.stringify(options),
    );
    // 任務只剩接住、共鳴、推進、收。
    assertEquals(
      v2.A5.split("\n").filter((l) => /^- \*\*.+\*\*：/.test(l)).slice(0, 4)
        .map((l) => l.slice(4, 6)),
      ["接住", "共鳴", "推進", "收*"],
    );
  }
});

Deno.test("輸出格式：第二版範例只留一格、則數那一行換成一件事盡量只回一則，沒有上限；其他行與沒開時的那一份一字不差", () => {
  const before = WRITE_OUTPUT_FORMAT.split("\n");
  const after = WRITE_OUTPUT_FORMAT_ONE_THING.split("\n");
  assertEquals(after.length, before.length);
  assertEquals(after.filter((line, i) => line !== before[i]), [
    '{"card": <卡片編號>, "messages": ["<訊息>"], "hasInventedDetail": <true 或 false>}',
    "- messages：一件事盡量只回一則；她講了不同的事才分開回，一則回一件。需要他填的地方用「＿＿」。",
  ]);
  for (const gone of ["第 1 則", "第 2 則", "可省略", "1–3 則"]) {
    assert(WRITE_OUTPUT_FORMAT.includes(gone), gone);
    assertEquals(WRITE_OUTPUT_FORMAT_ONE_THING.includes(gone), false, gone);
  }
  const today = writeSystemPromptTwoStage();
  const v2 = writeSystemPromptTwoStage(
    GUIDE_V37_SECTIONS,
    undefined,
    undefined,
    {
      directionsV2: true,
    },
  );
  assert(today.includes(WRITE_OUTPUT_FORMAT));
  assertEquals(today.includes(WRITE_OUTPUT_FORMAT_ONE_THING), false);
  assert(v2.includes(WRITE_OUTPUT_FORMAT_ONE_THING));
  assertEquals(v2.includes(WRITE_OUTPUT_FORMAT), false);
});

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
    readForUser: "",
    waitFor: "",
    ...overrides,
  } as ReadTags;
}

const TWO_STAGE: TwoStageTags = {
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: [{ line: 1, label: "問他", kind: "問他" }],
};

Deno.test("排卡：第二版不排帶張力、原本那張改排接住，一組最多 3 張（Bruce 11/13 第 2 題 A）；沒給第二版照舊", () => {
  assertEquals(DIRECTIONS_V2_MAX_CARDS, 3);
  for (
    const [t, want] of [
      [tags(), ["接住", "接住", "接住"]],
      [tags({ worthyBallCount: 2 }), ["接住", "接住", "接住"]],
      [tags({ herMove: "調侃" }), ["接住", "接住", "接住"]],
      [tags({ herMove: "大笑收尾" }), ["收", "接住", "接住"]],
      [tags({ herMove: "開窗" }), ["接住", "接住", "接住"]],
    ] as const
  ) {
    const today = arrangeCards({ kind: "send" }, null, t, TWO_STAGE);
    const v2 = arrangeCards({ kind: "send" }, null, t, TWO_STAGE, undefined, {
      directionsV2: true,
    });
    const label = JSON.stringify([t.herMove, t.worthyBallCount]);
    assert(today.some((s) => s.task === "帶張力"), label);
    assert(today.length > 3, label);
    assertEquals(v2.map((s) => s.task), [...want], label);
    // 沒給、給空的都跟今天一樣。
    assertEquals(
      arrangeCards({ kind: "send" }, null, t, TWO_STAGE, undefined, {}),
      today,
    );
  }
  // 她給了機會（具體邀約）：今天 5 張裡兩張推進，第二版 3 張裡一張。
  const open = tags({ herMove: "開窗" });
  assertEquals(
    arrangeCards({ kind: "send" }, "具體邀約", open, TWO_STAGE)
      .filter((s) => s.task === "推進").length,
    2,
  );
  assertEquals(
    arrangeCards({ kind: "send" }, "具體邀約", open, TWO_STAGE, undefined, {
      directionsV2: true,
    }).map((s) => s.task),
    ["推進", "接住", "接住"],
  );
  // 本來就 3 張以內的不變：心情差、黃燈、換地方的固定三張。
  for (
    const [t, push] of [
      [tags({ herMoodBad: true }), null],
      [tags({ light: "yellow" }), null],
      [tags({ matchedEntries: ["B47"] }), "換地方"],
    ] as const
  ) {
    assertEquals(
      arrangeCards({ kind: "send" }, push, t, TWO_STAGE, undefined, {
        directionsV2: true,
      }).map((s) => s.task),
      arrangeCards({ kind: "send" }, push, t, TWO_STAGE).map((s) => s.task),
    );
  }
});

Deno.test("排卡：第二版標到 B29（你為什麼單身）時，編細節的那張改成只用反應；留空格的卡照舊留空格、只註明單身的原因不留空格（同一輪她還問工作年紀時，身分資料仍然只能留空格）；沒標到 B29、今天的排法都不變", () => {
  const whySingle = tags({
    herMove: "問他的事",
    identityQuestion: true,
    needsHisFacts: true,
    matchedEntries: ["B29"],
  });
  const methods = (specs: readonly CardSpec[]) => specs.map((s) => s.method);
  const v2 = (t: ReadTags) =>
    arrangeCards({ kind: "send" }, null, t, TWO_STAGE, undefined, {
      directionsV2: true,
    });
  const today = arrangeCards({ kind: "send" }, null, whySingle, TWO_STAGE);
  assert(methods(today).includes("留空格"));
  assertEquals(today.some((s) => s.whySingleNoBlank), false);
  // 身分題（她可能同時問了工作、年紀）：做法跟今天一樣都是留空格，每張留空格的卡多一個記號。
  const identity = v2(whySingle);
  assertEquals(methods(identity), methods(today));
  for (const spec of identity) {
    assertEquals(
      spec.whySingleNoBlank,
      spec.method === "留空格" ? true : undefined,
    );
  }
  // 規格的做法字：單身的原因不留空格，其他身分資料照舊只能留空格。
  const blank = identity.find((s) => s.method === "留空格")!;
  assertEquals(cardMethodText(blank), BLANK_METHOD_TEXT_WHY_SINGLE);
  for (
    const part of [
      "工作、年紀、身高、住哪這些他沒說過的資料用＿＿，只能留空格",
      "單身的原因不留空格，照這一輪的情境做法寫",
      "空格以外編出來的細節要標示",
    ]
  ) {
    assert(BLANK_METHOD_TEXT_WHY_SINGLE.includes(part), part);
  }
  assert(
    cardSpecLineTwoStage(blank, 2, []).includes(
      `他的事怎麼寫：${BLANK_METHOD_TEXT_WHY_SINGLE}`,
    ),
  );
  // 今天的那一句不變。
  assertEquals(
    cardMethodText(today.find((s) => s.method === "留空格")!),
    "留空格（需要他的事實用＿＿；工作、年紀、身高、感情狀態、住哪只能留空格；空格以外編出來的細節要標示）",
  );
  // 他在對話裡講過自己的事：第一張照舊用他說過的。
  const withFacts = { ...whySingle, hisStatedFacts: ["常被叫去當伴郎"] };
  assertEquals(methods(v2(withFacts))[0], "用他說過的");
  // 不是身分題、但需要他的事：今天會排一張照樣寫＋標示，第二版標到 B29 時不編具體原因（那張不再是照樣寫＋標示）。
  // B29 是她直接問他的條目，所以要先回答的接住卡都是留空格（見下一個測試），每張都註明單身的原因不留空格。
  const needsFacts = tags({
    needsHisFacts: true,
    worthyBallCount: 2,
    matchedEntries: ["B29"],
  });
  const loose = arrangeCards({ kind: "send" }, null, needsFacts, TWO_STAGE);
  assert(methods(loose).includes("照樣寫＋標示"));
  const looseV2 = v2(needsFacts);
  assertEquals(methods(looseV2).includes("照樣寫＋標示"), false);
  for (const spec of looseV2.filter((s) => s.task === "接住")) {
    assertEquals(spec.method, "留空格");
    assertEquals(spec.whySingleNoBlank, true);
  }
  // 沒標到 B29 的身分題（問工作、年紀）：做法跟今天一樣都是留空格，沒有記號。
  const job = { ...whySingle, matchedEntries: [] };
  assertEquals(
    methods(v2(job)),
    methods(arrangeCards({ kind: "send" }, null, job, TWO_STAGE)),
  );
  assert(methods(v2(job)).includes("留空格"));
  assertEquals(v2(job).some((s) => s.whySingleNoBlank), false);
});

Deno.test("排卡：第二版她直接問他、要回好又需要他本人的事時，接住卡的只用反應改成留空格（要先回答她，答案的位置留給他填，不用空話帶過、也不沒標示就編）；她沒問他、不需要他的事、推進與收的卡、今天的排法都不變", () => {
  const methods = (specs: readonly CardSpec[]) =>
    specs.map((s) => `${s.task}:${s.method}`);
  const v2 = (t: ReadTags) =>
    arrangeCards({ kind: "send" }, null, t, TWO_STAGE, undefined, {
      directionsV2: true,
    });
  // 「你去的那個營地叫什麼」：他講過去露營，但沒講營地的名字。
  const asksFact = tags({
    herMove: "問他的事",
    needsHisFacts: true,
    hisStatedFacts: ["上週末去露營"],
    worthyBallCount: 2,
  });
  const today = arrangeCards({ kind: "send" }, null, asksFact, TWO_STAGE);
  assert(methods(today).includes("接住:只用反應"));
  const fixed = v2(asksFact);
  assertEquals(methods(fixed).includes("接住:只用反應"), false);
  // 第二版一組最多 3 張：今天前三張的做法，只用反應換成留空格。
  assertEquals(
    fixed.map((s) => s.method),
    today.slice(0, 3).map((s) => s.method === "只用反應" ? "留空格" : s.method),
  );
  assertEquals(fixed.map((s) => s.method), [
    "用他說過的",
    "照樣寫＋標示",
    "留空格",
  ]);
  assert(fixed.some((s) => s.method === "用他說過的"));
  assert(fixed.some((s) => s.method === "照樣寫＋標示"));
  assertEquals(fixed.some((s) => s.whySingleNoBlank), false);
  // 「你放假都在幹嘛」：他什麼都沒講過。
  const noFacts = v2(tags({ herMove: "問他的事", needsHisFacts: true }));
  assertEquals(methods(noFacts).includes("接住:只用反應"), false);
  // 她沒有直接問他、或不需要他本人的事：照今天。
  for (
    const t of [
      tags({ needsHisFacts: true, worthyBallCount: 2 }),
      tags({ herMove: "問他的事", worthyBallCount: 2, hisStatedFacts: ["x"] }),
    ]
  ) {
    assertEquals(
      v2(t).map((s) => s.method),
      arrangeCards({ kind: "send" }, null, t, TWO_STAGE).slice(0, 3)
        .map((s) => s.method),
    );
  }
  // 推進卡不動（只改接住卡）。（第二版不自動排種子，plan.ts；這裡用她給了機會的具體邀約。）
  const withPush = tags({
    herMove: "問他的事",
    inviteReadiness: "含糊答應",
    needsHisFacts: true,
    hisStatedFacts: ["上週末去露營"],
  });
  const pushed = arrangeCards(
    { kind: "send" },
    "具體邀約",
    withPush,
    TWO_STAGE,
    undefined,
    { directionsV2: true },
  );
  const pushedToday = arrangeCards(
    { kind: "send" },
    "具體邀約",
    withPush,
    TWO_STAGE,
  );
  assertEquals(pushed.map((s) => s.task), ["接住", "推進", "接住"]);
  pushed.forEach((spec, i) => {
    if (spec.task === "推進") assertEquals(spec.method, pushedToday[i].method);
    else assert(spec.method !== "只用反應", JSON.stringify(methods(pushed)));
  });
});

Deno.test("卡片規格：五種接法寫「接法」（這一則怎麼接，不是第二步）；今天的走向照舊寫「接下來」", () => {
  const base: CardSpec = {
    task: "接住",
    method: "只用反應",
    voice: "預設",
    questionBudget: 0,
    push: null,
    angle: 0,
    answer: { main: { line: 1, with: [] } },
  };
  const her = ["那我有加分嗎"];
  const way = cardSpecLineTwoStage({ ...base, direction: "幽默調皮" }, 2, her);
  assertEquals(
    way,
    `2. 任務：接住｜這張接：她的「那我有加分嗎」｜接法：${WAY_TEXT.幽默調皮}｜他的事怎麼寫：只用反應｜口吻：預設｜不問問題`,
  );
  assertEquals(way.includes("接下來"), false);
  const first = cardSpecLineTwoStage(
    { ...base, direction: "輕鬆自信", directionAnswerFirst: true },
    2,
    her,
  );
  assert(
    first.includes(`｜接法：先回答她問的，再${WAY_TEXT.輕鬆自信}｜`),
    first,
  );
  const legacy = cardSpecLineTwoStage({ ...base, direction: "停在這" }, 3, her);
  assert(legacy.includes("｜接下來：短短一兩句就好"), legacy);
  assertEquals(legacy.includes("接法："), false);
});

Deno.test("說明：拿說明書 v3.7 時節錄照新的小標找、接住那一條是新的；拿原文時照舊", () => {
  const today = explainSystemPrompt();
  const v2 = explainSystemPrompt(GUIDE_V37_SECTIONS, undefined, {
    directionsV2: true,
  });
  assert(today.includes("**每張卡都要做到**"));
  assertEquals(today.includes(`**${GUIDE_V37_GENERAL_HEADER}**`), false);
  assert(v2.includes(`**${GUIDE_V37_GENERAL_HEADER}**`));
  assertEquals(v2.includes("**每張卡都要做到**"), false);
  assert(v2.includes(NEW_A5_LINES[2]));
  assert(v2.includes(NEW_A5_LINES[3]));
  // 說明看的是原文那一行（寫卡瘦身只動寫卡）：新句子在，後面那一句照留。
  assert(v2.includes(NEW_A5_LINES[4]));
  assertEquals(a5Bullet("接住", GUIDE_V37_SECTIONS.A5), NEW_A5_LINES[0]);
  const user = explainUserPrompt({
    a5: GUIDE_V37_SECTIONS.A5,
    tags: { light: "green", herMove: "生活", readForUser: "" },
    herLatest: ["那我有加分嗎"],
    entries: GUIDE_V37_ENTRIES.filter((e) => e.id === "B44"),
    cards: [{
      slot: 1,
      spec: {
        task: "接住",
        method: "只用反應",
        voice: "預設",
        questionBudget: 0,
        push: null,
        angle: 0,
      },
      messages: ["有啊哈哈"],
    }],
  });
  assert(user.includes(NEW_A5_LINES[0]), user);
  assert(user.includes(GUIDE_V37_ENTRY_WRITING.B44), user);
  assertEquals(user.includes("這點我很欣賞」；"), false);
});

Deno.test("稱讚那一段：第二版的輕輕誇不帶例句（提示詞裡會影響語氣的範例移到規格），形狀照舊；直接誇本來就沒有例句；沒給照舊", () => {
  assert(PRAISE_TEXT.light.includes("「美啊 已戀愛。哈哈哈哈 不錯啦」"));
  assertEquals(
    LIGHT_PRAISE_TEXT_NO_EXAMPLE,
    "她傳自拍、問他好不好看或討稱讚時：輕輕誇一句、不用給太多，帶點玩笑、留一點讓她猜。",
  );
  for (const style of ["light", "light_short"] as const) {
    assertEquals(praiseSection(style), `## 稱讚\n${PRAISE_TEXT[style]}`);
    assertEquals(
      praiseSection(style, { noExample: true }),
      `## 稱讚\n${LIGHT_PRAISE_TEXT_NO_EXAMPLE}`,
    );
  }
  assertEquals(
    praiseSection("direct", { noExample: true }),
    praiseSection("direct"),
  );
  assertEquals(PRAISE_TEXT.direct.includes("「"), false);
});

Deno.test("我們自己的來源也改掉：第二版不另外換上她開心分享的那張共鳴（今天照舊換、任務字不變）；自然接話講清楚要問什麼；輕鬆自信與姿態段不再寫「接受」「收下」", () => {
  const share = tags({ worthyBallCount: 2 });
  const happy: TwoStageTags = { ...TWO_STAGE, herHappyShare: true };
  const today = arrangeCards({ kind: "send" }, null, share, happy);
  const v2 = arrangeCards({ kind: "send" }, null, share, happy, undefined, {
    directionsV2: true,
  });
  assertEquals(today[1].note, "happy_share");
  assertEquals(today[1].task, "共鳴");
  assertEquals(v2.some((s) => s.note === "happy_share"), false);
  assertEquals(v2.some((s) => s.task === "共鳴"), false);
  assertEquals(today.length, 5);
  assertEquals(v2.length, 3);
  // 今天那張的任務字不動。
  assert(HAPPY_SHARE_TASK.includes("說那件事好在哪"));
  assert(
    cardSpecLineTwoStage(today[1], 2, []).startsWith(
      `2. 任務：${HAPPY_SHARE_TASK}｜`,
    ),
  );
  assertEquals(
    WAY_TEXT.自然接話,
    "順著她提到的東西自然聊下去；想問就問一句她還沒講到的，或她自己是不是也這樣；不加梗、不繞彎",
  );
  // 把接受說出口（「我就收著了」「我接受這個稱號」「很榮幸」）的來源：講他怎麼回，不寫接受、收下。
  assertEquals(
    WAY_TEXT.輕鬆自信,
    "用輕鬆、理所當然的口氣回，不急著證明或解釋自己。她誇他時，講那件事本來就會成、對那件事有把握，或把她一起誇進去，不單獨說自己厲害；她虧他、問他或給他標籤時，當它是真的、順著說下去",
  );
  for (
    const line of [
      "- 被她誇、被她說是例外時，不推辭、不解釋，順著她的話說下去，可以把同樣的感受回給她；不順勢誇自己。",
      "- 她給他一個角色或標籤時，可以直接用那個角色的口氣回她，不急著澄清。",
    ]
  ) {
    assert(POSTURE_V2_WRITER_RULES.split("\n").includes(line), line);
  }
  assertEquals(
    WAY_TEXT.分享感受,
    "說他聽到她這句的真實感受，一句就好；不評論她、不分析她的心情",
  );
  // 種子那張的任務字是「推進（種子）」：先像正常人那一段的例外要寫「推進」，它才敢帶到以後。
  assert(
    NATURAL_FIRST_V2_WRITER_RULES.includes(
      "- 她沒說要一起去時，除了任務是推進的那張，不預設你們會一起去，也不替她決定要點什麼、什麼時候去。",
    ),
  );
  for (const word of ["接受", "收下", "接下來玩", "得意"]) {
    assertEquals(POSTURE_V2_WRITER_RULES.includes(word), false, word);
    assertEquals(
      Object.values(WAY_TEXT).some((t) => t.includes(word)),
      false,
      word,
    );
  }
});

Deno.test("說明的外洩哨兵：「照方向說明」的每一條整句都在（照抄任何一條都會被拿掉）；正常的說明不會整句對上", () => {
  const rules = EXPLAIN_V2_SECTION.split("\n").filter((l) => l.startsWith("- "))
    .slice(0, 10);
  assertEquals(rules.length, 10);
  // 第一段到名詞表之前的十條規則，每一條去掉項目符號後都是哨兵。
  const beforeTerms = EXPLAIN_V2_SECTION.split("### 名詞表")[0].split("\n")
    .filter((l) => l.startsWith("- "));
  assertEquals(beforeTerms.length, 10);
  for (const rule of beforeTerms) {
    assert(EXPLAIN_V2_SENTINELS.includes(rule.slice(2)), rule);
    assert([...rule].length > 20, rule);
  }
  // 正常的說明（括號帶名詞、講她可能的反應）不含任何一條哨兵。
  for (
    const normal of [
      "她在分享最近研究的滷肉，你說出聽到時真的有的反應，她看得到你有在聽。",
      "她在虧你，你順著玩回去、不解釋（評價權），她多半會覺得跟你鬧很好玩。",
      "名詞不用。她在問你問題，先回答就夠。",
    ]
  ) {
    assertEquals(
      EXPLAIN_V2_SENTINELS.some((sentinel) => normal.includes(sentinel)),
      false,
      normal,
    );
  }
});
