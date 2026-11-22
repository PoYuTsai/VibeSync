// 去尷尬第二刀（開關 ANALYZE_GUIDE_V3_AWKWARD_FIX_2，只在去尷尬也開時有作用；Bruce 2026-11-22）的純函式測試：帶張力在她問他、
// 開窗、誇他時換成接住；她誇他、討看法、不好意思時不問問題；她冷淡時不排問下去；「這一步只寫訊息」改兩處、新句子的哨兵。
// 沒開時跟只開去尷尬一字不差。從正式入口走的在 awkward_fix_2_handler_test.ts。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { containsPromptLeak } from "../../_shared/prompt_leak_guard.ts";
import { arrangeDirections } from "./card_directions.ts";
import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  answerableLineCount,
  arrangeCards,
  assignAnswers,
  type CardSpec,
  type PushAction,
} from "./rules.ts";
import {
  AWKWARD_FIX_2_JUDGE_PHRASE,
  AWKWARD_FIX_2_PRAISE_SENTENCE,
  AWKWARD_FIX_2_WRITER_SENTINELS,
  AWKWARD_FIX_PRAISE_LINE,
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
  { line: 3, label: "被念", kind: "情感" },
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

type Level = "fix" | "fix2" | "fix2_only";

/// 跟 plan.ts 一樣的順序：排卡、指定回哪則，再排走向。fix2_only＝只給第二刀、沒給去尷尬（應該不作用）。
function run(
  t: ReadTags,
  level: Level,
  two: TwoStageTags = stage(),
  push: PushAction | null = null,
) {
  const specs = arrangeCards(
    { kind: "send" },
    push,
    t,
    two,
    answerableLineCount(two.worthyLines, HER),
  );
  const answers = assignAnswers(specs.length, two.worthyLines, HER);
  const base = specs.map((s, i) => {
    const answer = answers[i];
    return answer ? { ...s, answer } : s;
  });
  const options = level === "fix"
    ? { awkwardFix: true }
    : level === "fix2"
    ? { awkwardFix: true, awkwardFix2: true }
    : { awkwardFix2: true };
  return arrangeDirections(base, t, push, two, HER, options);
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) => `${s.task}:${s.direction ?? "-"}`);
const hasTension = (specs: readonly CardSpec[]) =>
  specs.some((s) => s.task === "帶張力");

// ── 排卡 ────────────────────────────────────────────────────────────────────

Deno.test("第二刀只給、去尷尬沒開：不作用（排卡跟都沒開一樣）", () => {
  for (
    const [t, two] of [
      [tags(), stage(ASK_LINES)],
      [tags({ herMove: "開窗" }), stage()],
      [tags({ matchedEntries: ["B04"] }), stage()],
      [tags({ light: "yellow" }), stage()],
    ] as const
  ) {
    const specs = arrangeCards(
      { kind: "send" },
      null,
      t,
      two,
      answerableLineCount(two.worthyLines, HER),
    );
    assertEquals(
      run(t, "fix2_only", two),
      arrangeDirections(
        specs.map((s, i) => {
          const answer = assignAnswers(specs.length, two.worthyLines, HER)[i];
          return answer ? { ...s, answer } : s;
        }),
        t,
        null,
        two,
        HER,
      ),
      JSON.stringify(t),
    );
  }
});

Deno.test("第二刀：她問他時帶張力換成接住；只開去尷尬照舊有帶張力", () => {
  const t = tags();
  assert(hasTension(run(t, "fix", stage(ASK_LINES)).specs));
  const on = run(t, "fix2", stage(ASK_LINES)).specs;
  assertEquals(hasTension(on), false, JSON.stringify(shape(on)));
  // 換成的接住照接住分走向（第一張接住不動）。
  assertEquals(on[0].direction, undefined);
});

Deno.test("第二刀：她開窗、有推進時帶張力換成接住", () => {
  const t = tags({ herMove: "開窗", inviteReadiness: "她自己提見面" });
  assert(hasTension(run(t, "fix").specs));
  assertEquals(hasTension(run(t, "fix2").specs), false);
  const pushed = tags({ inviteReadiness: "含糊答應" });
  const fixPush = run(pushed, "fix", stage(), "具體邀約").specs;
  const fix2Push = run(pushed, "fix2", stage(), "具體邀約").specs;
  if (hasTension(fixPush)) assertEquals(hasTension(fix2Push), false);
  assert(fix2Push.some((s) => s.task === "推進"));
});

Deno.test("第二刀：她誇他（B04）時帶張力換成接住；她鬧他（B25）、分享糗事、虧他時跟只開去尷尬一樣", () => {
  assertEquals(
    hasTension(run(tags({ matchedEntries: ["B04"] }), "fix2").specs),
    false,
  );
  for (
    const t of [
      tags({ matchedEntries: ["B25"] }),
      tags({ matchedEntries: ["B19"] }),
      tags({ matchedEntries: ["B24"] }),
      tags(),
      tags({ herMove: "調侃" }),
    ]
  ) {
    assertEquals(run(t, "fix2"), run(t, "fix"), JSON.stringify(t));
  }
  // 她鬧他、撩他的條目程式也算她直接問他，但照舊有帶張力。
  assert(hasTension(run(tags({ matchedEntries: ["B25"] }), "fix2").specs));
  // 她分享糗事、虧他時照舊有帶張力（11/21 盲選第 8、10 題被打勾的那種）。
  assert(hasTension(run(tags(), "fix2").specs));
  assert(hasTension(run(tags({ herMove: "調侃" }), "fix2").specs));
});

Deno.test("第二刀：她誇他、討他的看法、不好意思（B04、B44、B46）時，接住、共鳴、帶張力都不問問題", () => {
  for (const id of ["B04", "B44", "B46"]) {
    const t = tags({ matchedEntries: [id] });
    const fix = run(t, "fix").specs;
    assert(fix.some((s) => s.questionBudget > 0), `${id} fix`);
    const on = run(t, "fix2").specs;
    assertEquals(
      on.filter((s) => s.task !== "推進" && s.task !== "收")
        .map((s) => s.questionBudget),
      on.filter((s) => s.task !== "推進" && s.task !== "收").map(() => 0),
      id,
    );
  }
  // 其他條目（例如 B25 她說他討厭）照舊可以問。
  const other = run(tags({ matchedEntries: ["B25"] }), "fix2").specs;
  assertEquals(
    other.map((s) => s.questionBudget),
    run(tags({ matchedEntries: ["B25"] }), "fix").specs.map((s) =>
      s.questionBudget
    ),
  );
});

Deno.test("第二刀：她回很短或很冷（黃燈、B05、B07）時不排問下去；只開去尷尬照舊排", () => {
  for (
    const t of [
      tags({ light: "yellow" }),
      tags({ matchedEntries: ["B05"] }),
      tags({ matchedEntries: ["B07"] }),
    ]
  ) {
    assert(
      shape(run(t, "fix").specs).some((s) => s.endsWith(":問下去")),
      `${JSON.stringify(t)} fix`,
    );
    assertEquals(
      shape(run(t, "fix2").specs).some((s) => s.endsWith(":問下去")),
      false,
      JSON.stringify(t),
    );
  }
});

Deno.test("第二刀：她在分享自己的事（綠燈、沒問他、沒誇他）時，排卡跟只開去尷尬一樣", () => {
  for (
    const t of [
      tags(),
      tags({ herMove: "高點" }),
      tags({ matchedEntries: ["B22"] }),
      tags({ herMoodBad: true }),
      tags({ herMove: "調侃" }),
    ]
  ) {
    assertEquals(run(t, "fix2"), run(t, "fix"), JSON.stringify(t));
  }
});

// ── 寫卡的系統提示詞 ──────────────────────────────────────────────────────────

Deno.test("第二刀：這一步只寫訊息只改兩處（對她的評價多三種、被誇那一行後面多一句）；去尷尬沒開時第二刀不作用", () => {
  const fix = writeNaturalRules({ awkwardFix: true });
  const fix2 = writeNaturalRules({ awkwardFix: true, awkwardFix2: true });
  const fixLines = fix.split("\n");
  const fix2Lines = fix2.split("\n");
  assertEquals(fix2Lines.length, fixLines.length);
  const changed = fixLines.flatMap((l, i) =>
    l === fix2Lines[i] ? [] : [[l, fix2Lines[i]]]
  );
  assertEquals(changed.length, 2);
  assertEquals(
    changed[0][1],
    changed[0][0].replace(
      "對她的評價（包括評她的語氣和用字）",
      AWKWARD_FIX_2_JUDGE_PHRASE,
    ),
  );
  assertEquals(changed[1][0], AWKWARD_FIX_PRAISE_LINE);
  assertEquals(
    changed[1][1],
    `${AWKWARD_FIX_PRAISE_LINE}${AWKWARD_FIX_2_PRAISE_SENTENCE}`,
  );
  // 只給第二刀：跟都沒開一樣。
  assertEquals(writeNaturalRules({ awkwardFix2: true }), writeNaturalRules());
  // 整份系統提示詞也只差這兩行。
  const live = { tensionStyle: true, writerTrim: true, awkwardFix: true };
  const a = writeSystemPromptTwoStage(undefined, undefined, undefined, live)
    .split("\n");
  const b = writeSystemPromptTwoStage(undefined, undefined, undefined, {
    ...live,
    awkwardFix2: true,
  }).split("\n");
  assertEquals(a.filter((l, i) => l !== b[i]).length, 2);
});

// ── 外洩哨兵 ────────────────────────────────────────────────────────────────

Deno.test("第二刀的哨兵：每一句都出自開著時的提示詞、夠長會被比對；正常的卡不擋", () => {
  const prompt = writeNaturalRules({ awkwardFix: true, awkwardFix2: true });
  for (const s of AWKWARD_FIX_2_WRITER_SENTINELS) {
    assert(prompt.includes(s), s);
    assert(containsPromptLeak(`好啊 ${s}`, [s]), s);
  }
  // 11/21 盲選 Bruce 打勾的卡。
  const ticked = [
    "當然有 這種機會哪能放掉 ／ 週五晚上我空出來 我們到時候先約個地方碰面 一起過去",
    "對 專屬的 我不外借",
    "每次都陪還被說只顧自己 這根本是陪了全套還被扣分 ／ 換我我也會委屈到不行",
    "原來是機場住宿達人 這個我服 ／ 前一天才訂房 膽子也太大",
    "那我下一句是不是要說 年輕人要早睡早起身體好 ／ 晚點還會問你吃飽沒",
    "那就繼續破例吧 我也聊得很開心",
    "哈哈 你照著做就成功 也很厲害啊",
  ];
  for (const card of ticked) {
    assertEquals(
      containsPromptLeak(card, AWKWARD_FIX_2_WRITER_SENTINELS),
      false,
      card,
    );
  }
});
