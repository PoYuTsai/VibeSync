// 去尷尬（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX；Bruce 2026-11-21：把 11/20 盲選 19 張尷尬卡的原因從提示詞拿掉）的純函式測試：
// 寫卡的系統提示詞只換四行、B04 換新寫法、她心情差只出兩張、問下去少排幾種局面與新的接下來、新句子的外洩哨兵。
// 沒開時一字不差。從正式入口走的在 awkward_fix_handler_test.ts。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { containsPromptLeak } from "../../_shared/prompt_leak_guard.ts";
import {
  arrangeDirections,
  AWKWARD_FIX_ASK_TEXT,
  AWKWARD_FIX_ASK_TEXT_ANSWER_FIRST,
  AWKWARD_FIX_DIRECTION_SENTINELS,
  DIRECTION_TEXT,
  DIRECTION_TEXT_ANSWER_FIRST,
} from "./card_directions.ts";
import { GUIDE_V3_ENTRIES } from "./entries.ts";
import { planTurn } from "./plan.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  answerableLineCount,
  arrangeCards,
  assignAnswers,
  type CardSpec,
} from "./rules.ts";
import {
  AWKWARD_FIX_ENTRY_WRITING,
  AWKWARD_FIX_PRAISE_LINE,
  AWKWARD_FIX_TENSION_SENTENCE,
  AWKWARD_FIX_WRITER_SENTINELS,
  awkwardFixEntryWriting,
  cardSpecLineTwoStage,
  twoStageEntryWriting,
  WRITE_NATURAL_RULES,
  writeNaturalRules,
  writeSystemPromptTwoStage,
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
    worthyBallCount: 2,
    herTurnsPerfunctory: [],
    matchedEntries: [],
    readForUser: "",
    waitFor: "",
    ...overrides,
  } as ReadTags;
}

const HER = ["今天在捷運上睡過站", "多坐了五站才醒", "結果遲到被念"];
const LINES: TwoStageTags["worthyLines"] = [
  { line: 2, label: "睡過站", kind: "其他" },
  { line: 1, label: "捷運", kind: "其他" },
  { line: 3, label: "被念", kind: "情感" },
];
/// 她最想聽他回的那句是在問他（第 2 則）。
const ASK_LINES: TwoStageTags["worthyLines"] = [
  { line: 2, label: "問他", kind: "問他" },
  { line: 1, label: "捷運", kind: "其他" },
];

function stage(
  worthyLines: TwoStageTags["worthyLines"] = LINES,
): TwoStageTags {
  return {
    establishedCouple: false,
    herAffection: false,
    herHappyShare: false,
    worthyLines,
  };
}

/// 跟 plan.ts 一樣的順序：排卡、指定回哪則，再排走向。
function run(t: ReadTags, awkwardFix: boolean, two: TwoStageTags = stage()) {
  const specs = arrangeCards(
    { kind: "send" },
    null,
    t,
    two,
    answerableLineCount(two.worthyLines, HER),
  );
  const answers = assignAnswers(specs.length, two.worthyLines, HER);
  const base = specs.map((s, i) => {
    const answer = answers[i];
    return answer ? { ...s, answer } : s;
  });
  return arrangeDirections(
    base,
    t,
    null,
    two,
    HER,
    awkwardFix ? { awkwardFix: true } : {},
  );
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) => `${s.task}:${s.direction ?? "-"}`);

// ── 寫卡的系統提示詞 ──────────────────────────────────────────────────────────

/// 線上的組合（tools/v3-card-variety-blackbox/run.ts LIVE_ENV：帶張力改寫法、寫卡瘦身都開），也測其他組合。
const COMBOS = [
  { tensionStyle: true, writerTrim: true },
  { tensionStyle: false, writerTrim: false },
  { tensionStyle: true, writerTrim: false },
  { tensionStyle: false, writerTrim: true },
];

Deno.test("去尷尬沒開：這一步只寫訊息、寫卡的系統提示詞一字不差", () => {
  assertEquals(writeNaturalRules(), WRITE_NATURAL_RULES);
  assertEquals(writeNaturalRules({ awkwardFix: false }), WRITE_NATURAL_RULES);
  for (const combo of COMBOS) {
    assertEquals(
      writeSystemPromptTwoStage(undefined, undefined, undefined, {
        ...combo,
        awkwardFix: false,
      }),
      writeSystemPromptTwoStage(undefined, undefined, undefined, combo),
    );
  }
});

Deno.test("去尷尬開：寫卡的系統提示詞只換四行（被誇、帶張力、具體邀約、問句），其他行一字不差", () => {
  for (const combo of COMBOS) {
    const off = writeSystemPromptTwoStage(
      undefined,
      undefined,
      undefined,
      combo,
    ).split("\n");
    const on = writeSystemPromptTwoStage(undefined, undefined, undefined, {
      ...combo,
      awkwardFix: true,
    }).split("\n");
    assertEquals(on.length, off.length);
    const changed = off.flatMap((line, i) =>
      line === on[i] ? [] : [[line, on[i]]]
    );
    assertEquals(changed.length, 4, JSON.stringify(combo));
    const [praise, tension, invite, question] = changed;
    // 被誇：拿掉例句「還好啦」，換成新的一行。
    assert(praise[0].includes("「還好啦」"));
    assertEquals(praise[1], AWKWARD_FIX_PRAISE_LINE);
    // 帶張力：兩段式的新說法照留，後面接先答、不設條件、不交代她。
    assertEquals(tension[1], `${tension[0]}${AWKWARD_FIX_TENSION_SENTENCE}`);
    // 具體邀約：她問具體的事先給答案、不替她決定要點什麼；其他字照留。
    assert(
      invite[1].startsWith(
        "  - 具體邀約：她問的是具體的事（在哪、怎麼去），先給答案；由他帶，",
      ),
    );
    assert(invite[1].includes("把安排攬下來，但不替她決定要點什麼、吃什麼；"));
    assertEquals(
      invite[1]
        .replace("她問的是具體的事（在哪、怎麼去），先給答案；", "")
        .replace("，但不替她決定要點什麼、吃什麼", ""),
      invite[0],
    );
    // 問句：只問她正在講的事、不硬塞兩個選項。
    assertEquals(
      question[1].replace(
        "；只問她正在講的那件事，不硬塞兩個選項讓她挑，沒有真的想知道的就不問。",
        "。",
      ),
      question[0],
    );
    // 整份不再出現「還好啦」。
    assertEquals(on.join("\n").includes("還好啦"), false);
  }
});

// ── 條目 ────────────────────────────────────────────────────────────────────

Deno.test("去尷尬：寫卡看到的 B04 換成新寫法（不寫收下、接受），其他條目照兩段式", () => {
  const b04 = AWKWARD_FIX_ENTRY_WRITING.B04;
  assertEquals(b04.includes("收下"), false);
  assertEquals(b04.includes("接受"), false);
  assertEquals(Object.keys(AWKWARD_FIX_ENTRY_WRITING), ["B04"]);
  for (const entry of GUIDE_V3_ENTRIES) {
    assertEquals(
      awkwardFixEntryWriting(entry),
      entry.id === "B04" ? b04 : twoStageEntryWriting(entry),
      entry.id,
    );
  }
  // 原文的 B04 還在說明書裡（讀局面與說明照用）。
  assert(
    GUIDE_V3_ENTRIES.find((e) => e.id === "B04")!.writing.includes("收下"),
  );
});

// ── 排卡 ────────────────────────────────────────────────────────────────────

Deno.test("去尷尬：她心情差只出兩張（替她出氣、短短接一下），不排讓她繼續說；沒開照舊三張", () => {
  const t = tags({ herMoodBad: true });
  const off = run(t, false);
  assertEquals(shape(off.specs), [
    "共鳴:站她那邊",
    "共鳴:讓她繼續說",
    "共鳴:停在這",
  ]);
  const on = run(t, true);
  assertEquals(shape(on.specs), ["共鳴:站她那邊", "共鳴:停在這"]);
  assertEquals(on.specs.map((s) => s.questionBudget), [0, 0]);
  assertEquals(on.stats, { kinds: 2, dropped: 1, repeated: 0 });
});

Deno.test("去尷尬：她心情差、本來就不能問她（煞車、大笑收尾、在退、紅燈）時也只出兩張，不另外出陪著她", () => {
  for (
    const t of [
      tags({ herMoodBad: true, herMove: "煞車" }),
      tags({ herMoodBad: true, herMove: "大笑收尾" }),
      tags({ herMoodBad: true, retreating: true }),
      tags({ herMoodBad: true, light: "red" }),
    ]
  ) {
    assertEquals(
      shape(run(t, true).specs),
      ["共鳴:站她那邊", "共鳴:停在這"],
      JSON.stringify(t),
    );
  }
});

Deno.test("去尷尬：她心情差又在問他（不排短短接一下）：第二張陪著她，兩張", () => {
  const t = tags({ herMoodBad: true });
  const on = run(t, true, stage(ASK_LINES));
  assertEquals(shape(on.specs), ["共鳴:站她那邊", "共鳴:陪著她"]);
  assertEquals(on.stats, { kinds: 2, dropped: 1, repeated: 0 });
});

Deno.test("去尷尬：她心情差又撒嬌（甜話短回開著）時照舊三張：回甜話那張不動，另外兩張替她出氣、短短接一下（Bruce 11/23 裁決，主審第 1 輪 P2-2）", () => {
  const t = tags({ herMoodBad: true });
  const two: TwoStageTags = {
    establishedCouple: true,
    herAffection: true,
    herHappyShare: false,
    worthyLines: [
      { line: 2, label: "工作", kind: "情感" },
      { line: 1, label: "想你", kind: "撒嬌" },
    ],
  };
  const turns = toTurns([
    { isFromMe: true, content: "下班了嗎" },
    { isFromMe: false, content: "想你" },
    { isFromMe: false, content: "今天工作真的好煩" },
  ]);
  const plan = (awkwardFix: boolean) =>
    planTurn(turns, t, NO_SAFETY_HITS, undefined, two, {
      sweetShort: true,
      directions: true,
      ...(awkwardFix ? { awkwardFix: true } : {}),
    });
  const on = plan(true);
  assertEquals(shape(on.specs), [
    "共鳴:-",
    "共鳴:站她那邊",
    "共鳴:停在這",
  ]);
  assertEquals(on.specs.map((s) => s.sweetShort === true), [
    true,
    false,
    false,
  ]);
  // 回甜話那張跟沒開一模一樣；沒開時第二張是讓她繼續說。
  const off = plan(false);
  assertEquals(on.specs[0], off.specs[0]);
  assertEquals(shape(off.specs)[2], "共鳴:讓她繼續說");
});

Deno.test("去尷尬：深夜她心情差照舊（只排陪著她、三張）", () => {
  const t = tags({ herMoodBad: true, drunkOrLateNight: true });
  assertEquals(run(t, true), run(t, false));
});

Deno.test("去尷尬：她虧他、試探他時不排問下去；沒開照舊排", () => {
  for (const herMove of ["調侃", "試探"] as const) {
    const t = tags({ herMove });
    assert(
      shape(run(t, false).specs).includes("接住:問下去"),
      `${herMove} off`,
    );
    assertEquals(
      shape(run(t, true).specs).includes("接住:問下去"),
      false,
      herMove,
    );
  }
});

Deno.test("去尷尬：她誇他、示好、鬧他、討他的看法（B04、B19、B24、B25、B44、B46）時不排問下去", () => {
  for (const id of ["B04", "B19", "B24", "B25", "B44", "B46"]) {
    const t = tags({ matchedEntries: [id] });
    assert(shape(run(t, false).specs).includes("接住:問下去"), `${id} off`);
    assertEquals(
      shape(run(t, true).specs).includes("接住:問下去"),
      false,
      id,
    );
  }
});

Deno.test("去尷尬：她在分享自己的事（沒有虧他、誇他）時，排卡跟沒開一樣", () => {
  for (
    const t of [
      tags(),
      tags({ matchedEntries: ["B22"] }),
      tags({ herMove: "高點" }),
      tags({ light: "yellow" }),
    ]
  ) {
    assertEquals(
      shape(run(t, true).specs),
      shape(run(t, false).specs),
      JSON.stringify(t),
    );
  }
});

// ── 規格行 ──────────────────────────────────────────────────────────────────

Deno.test("去尷尬：問下去的接下來換新的（不再寫「問的是她話裡提到的東西」）；其他走向與沒開照舊", () => {
  const t = tags();
  const { specs } = run(t, true);
  const ask = specs.find((s) => s.direction === "問下去")!;
  const on = cardSpecLineTwoStage(ask, 3, HER, { awkwardFix: true });
  const off = cardSpecLineTwoStage(ask, 3, HER);
  assert(on.includes(`接下來：${AWKWARD_FIX_ASK_TEXT}`), on);
  assertEquals(on.includes("問的是她話裡提到的東西"), false);
  assert(off.includes(`接下來：${DIRECTION_TEXT.問下去}`), off);
  assertEquals(
    on.replace(AWKWARD_FIX_ASK_TEXT, DIRECTION_TEXT.問下去),
    off,
  );
  // 她問他：先答的那一句也換新的。
  const first = { ...ask, directionAnswerFirst: true as const };
  assert(
    cardSpecLineTwoStage(first, 3, HER, { awkwardFix: true }).includes(
      `接下來：${AWKWARD_FIX_ASK_TEXT_ANSWER_FIRST}`,
    ),
  );
  assert(
    cardSpecLineTwoStage(first, 3, HER).includes(
      `接下來：${DIRECTION_TEXT_ANSWER_FIRST}`,
    ),
  );
  // 其他走向的規格行開不開一樣。
  for (const spec of specs.filter((s) => s.direction !== "問下去")) {
    assertEquals(
      cardSpecLineTwoStage(spec, 1, HER, { awkwardFix: true }),
      cardSpecLineTwoStage(spec, 1, HER),
    );
  }
});

// ── 外洩哨兵 ────────────────────────────────────────────────────────────────

Deno.test("去尷尬的哨兵：每一句都出自開著時的提示詞、夠長會被比對；照抄就擋", () => {
  const prompt = [
    writeSystemPromptTwoStage(undefined, undefined, undefined, {
      tensionStyle: true,
      writerTrim: true,
      awkwardFix: true,
    }),
    AWKWARD_FIX_ENTRY_WRITING.B04,
  ].join("\n");
  for (const s of AWKWARD_FIX_WRITER_SENTINELS) {
    assert(prompt.includes(s), s);
    assert(containsPromptLeak(`好啊 ${s}`, [s]), s);
  }
  for (const s of AWKWARD_FIX_DIRECTION_SENTINELS) {
    assert(containsPromptLeak(`好啊 ${s}`, [s]), s);
  }
  // 主審第 1 輪 P3：每一處新加的字，單獨照抄都擋得到（新加的四行、B04 的新寫法各至少一個片段）。
  const live = { tensionStyle: true, writerTrim: true };
  const off = writeSystemPromptTwoStage(undefined, undefined, undefined, live)
    .split("\n");
  const on = writeSystemPromptTwoStage(undefined, undefined, undefined, {
    ...live,
    awkwardFix: true,
  }).split("\n");
  const added = on.flatMap((line, i) =>
    line === off[i] ? [] : [line.replace(off[i].replace(/。$/, ""), "")]
  );
  assertEquals(added.length, 4);
  for (const text of [...added, AWKWARD_FIX_ENTRY_WRITING.B04]) {
    assert(
      containsPromptLeak(text, AWKWARD_FIX_WRITER_SENTINELS),
      text,
    );
  }
  assert(
    containsPromptLeak(
      "她問的是具體的事（在哪、怎麼去），先給答案",
      AWKWARD_FIX_WRITER_SENTINELS,
    ),
  );
});

Deno.test("去尷尬的哨兵不擋正常的卡（11/20 盲選 Bruce 打勾的卡）", () => {
  const ticked = [
    "當然有 這個一定去 ／ 週五那天我空出來 我們晚點再約碰面的時間跟地點",
    "有興趣啊 而且你還記得我說過喜歡他們 ／ 你朋友是臨時去不了嗎？",
    "在＿＿ 甜點那間我覺得很值得去 ／ 週末我帶你去 順便幫你點我上次吃的那個 週六下午還是週日下午比較適合你？",
    "兩個禮拜的心血被人拿去改一改就變他的 這根本是明搶 ／ 換我我也想翻 翻完還想順便把他的椅子藏起來",
    "每次都陪還說妳只顧自己 這也太不公平了吧 ／ 換我是妳也會委屈欸",
    "發燒還要進公司報告也太狠了吧 ／ 身體都燒成這樣了 還要硬撐上場 這根本不是報告是在渡劫",
    "機場睡一晚也太猛了吧 ／ 是航班延誤還是故意的？",
    "被看穿了哈哈 爺爺本人上線",
    "哈哈那我有點榮幸欸 ／ 我也覺得跟你聊天很自在",
    "還好啦 是你做得好 ／ 室友都停不下來了 看來這次很成功",
    // 主審第 1 輪 P3：兩人在聊訪談稿、行程時的正常句子。
    "我覺得可以把玩笑接在答案後面 聽起來比較順",
    "你先問清楚她要不要去 再決定要點什麼吃什麼",
    "不想選的話也沒關係 不硬塞兩個選項給你",
  ];
  const sentinels = [
    ...AWKWARD_FIX_WRITER_SENTINELS,
    ...AWKWARD_FIX_DIRECTION_SENTINELS,
  ];
  for (const card of ticked) {
    assertEquals(containsPromptLeak(card, sentinels), false, card);
  }
});
