// 任務卡的「再調一下」（#128 規格第 5 版）：卡片規格驗證（version 2）、快捷指令、任務卡規則段落（優先順序、走向、
// 問句上限、動作例外、降級）、外洩哨兵、調完的字定稿（跟出卡同一套檢查，再加則數、空格與問句上限）。
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { buildRefineSystemPrompt } from "../refine_prompt.ts";
import type { V3CardTaskCode } from "../stream_run_store.ts";
import { AWKWARD_FIX_ASK_TEXT, DIRECTION_TEXT } from "./card_directions.ts";
import { GUIDE_V3_SENTINELS } from "./finalize.ts";
import {
  finalizeRefinedCard,
  GUIDE_V3_REFINE_DOWNGRADE_ANCHOR_LINE,
  GUIDE_V3_REFINE_NO_INVITE_EXCEPTION,
  GUIDE_V3_REFINE_NO_QUESTION_EXCEPTION,
  GUIDE_V3_REFINE_NO_QUESTION_LINE,
  GUIDE_V3_REFINE_NO_QUESTION_PUSH_EXCEPTION,
  GUIDE_V3_REFINE_PRIORITY_LINES,
  GUIDE_V3_REFINE_QUICK_TEXT,
  GUIDE_V3_REFINE_SENTINELS,
  GUIDE_V3_REFINE_WHOLE_MESSAGE_LINE,
  guideV3RefineCallTask,
  type GuideV3RefineCard,
  guideV3RefineDirectionText,
  guideV3RefineQuestionLimit,
  type GuideV3RefineQuick,
  guideV3RefineQuickMatches,
  guideV3RefineQuickOptions,
  type GuideV3RefineRequest,
  guideV3RefineSection,
  guideV3RefineSectionFragments,
  guideV3RefineSentinelRequests,
  isGuideV3RefineSafetyRejection,
  parseGuideV3RefineCard,
  splitCardMessages,
} from "./refine_card.ts";
import {
  DIRECTION_CODE,
  type DirectionCode,
  METHOD_CODE,
  TASK_CODE,
  VOICE_CODE,
} from "./wire.ts";

const PUSH: GuideV3RefineCard = {
  task: "push",
  effectiveTask: "push",
  voice: "default",
  method: "reaction",
  direction: null,
  questionBudget: 1,
  questionCount: 0,
};

function req(
  card: Partial<GuideV3RefineCard> = {},
  quick: GuideV3RefineQuick | null = null,
): GuideV3RefineRequest {
  return { card: { ...PUSH, ...card }, quick };
}

function refined(
  draft: string,
  optimized: string,
  card: Partial<GuideV3RefineCard> = {},
  sourceText = "",
  quick: GuideV3RefineQuick | null = null,
) {
  return finalizeRefinedCard({
    draft,
    optimized,
    request: req(card, quick),
    sourceText,
  });
}

/// 請求裡的 guideV3Card（version 2）。
function wire(
  spec: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: 2,
    spec: {
      task: "push",
      effectiveTask: "push",
      voice: "default",
      method: "reaction",
      questionBudget: 1,
      questionCount: 0,
      ...spec,
    },
    ...extra,
  };
}

Deno.test("卡片規格：只收 version 2；每個欄位都要是出卡用的代碼，其他欄位不看", () => {
  assertEquals(parseGuideV3RefineCard(wire({})), {
    kind: "ok",
    request: { card: PUSH, quick: null },
  });
  assertEquals(
    parseGuideV3RefineCard(
      wire(
        { direction: "ask_more", questionBudget: 0, questionCount: 3, slot: 2 },
        { quick: "no_invite", other: true },
      ),
    ),
    {
      kind: "ok",
      request: {
        card: {
          ...PUSH,
          direction: "ask_more",
          questionBudget: 0,
          questionCount: 3,
        },
        quick: "no_invite",
      },
    },
  );
  // 往下降：帶張力、推進可以是接住。
  for (const task of ["tension", "push"]) {
    assertEquals(
      parseGuideV3RefineCard(wire({ task, effectiveTask: "accept" })).kind,
      "ok",
      task,
    );
  }
  const bad: unknown[] = [
    undefined,
    null,
    "push",
    ["push"],
    {},
    // 舊格式（最外層直接放 task、voice、method）。
    { task: "push", voice: "default", method: "reaction" },
    { version: 1, spec: wire({}).spec },
    { version: "2", spec: wire({}).spec },
    { version: 2 },
    { version: 2, spec: "push" },
    wire({ task: "推進" }),
    wire({ task: "tease" }),
    wire({ effectiveTask: undefined }),
    // 往上升、亂填、不能降級的任務降級。
    wire({ task: "accept", effectiveTask: "push" }),
    wire({ task: "push", effectiveTask: "tension" }),
    wire({ task: "resonate", effectiveTask: "accept" }),
    wire({ task: "close", effectiveTask: "accept" }),
    wire({ voice: "預設" }),
    wire({ method: "留空格" }),
    wire({ method: 1 }),
    wire({ questionBudget: 2 }),
    wire({ questionBudget: "1" }),
    wire({ questionBudget: undefined }),
    wire({ questionCount: 4 }),
    wire({ questionCount: -1 }),
    wire({ questionCount: 1.5 }),
    wire({ questionCount: "1" }),
    wire({ questionCount: null }),
    wire({ questionCount: undefined }),
    // 沒有走向就不放這個鍵；放了就要認得。
    wire({ direction: null }),
    wire({ direction: "問下去" }),
    wire({ direction: "elsewhere" }),
    wire({}, { quick: null }),
    wire({}, { quick: "merge_one" }),
    wire({}, { quick: "更直接" }),
  ];
  for (const raw of bad) {
    assertEquals(
      parseGuideV3RefineCard(raw),
      { kind: "error" },
      JSON.stringify(raw),
    );
  }
});

Deno.test("卡片規格：代碼表跟 wire.ts 同一份，出卡用的每個代碼都認得、都組得出規則段落", () => {
  for (const task of Object.values(TASK_CODE)) {
    for (const voice of Object.values(VOICE_CODE)) {
      for (const method of Object.values(METHOD_CODE)) {
        const parsed = parseGuideV3RefineCard(
          wire({ task, effectiveTask: task, voice, method }),
        );
        assertEquals(parsed.kind, "ok", `${task}/${voice}/${method}`);
        if (parsed.kind === "ok") {
          assert(guideV3RefineSection(parsed.request));
        }
      }
    }
  }
  for (const direction of Object.values(DIRECTION_CODE)) {
    const parsed = parseGuideV3RefineCard(wire({ direction }));
    assertEquals(parsed.kind, "ok", direction);
    if (parsed.kind === "ok") assert(guideV3RefineSection(parsed.request));
  }
  for (const quick of Object.keys(GUIDE_V3_REFINE_QUICK_TEXT)) {
    assertEquals(
      parseGuideV3RefineCard(wire({}, { quick })).kind,
      "ok",
      quick,
    );
  }
});

Deno.test("拆則：換行與字面的 \\n 都算分開，空行不算一則", () => {
  assertEquals(splitCardMessages("好啊\n週六見"), ["好啊", "週六見"]);
  assertEquals(splitCardMessages("好啊\\n週六見"), ["好啊", "週六見"]);
  assertEquals(splitCardMessages(" 好啊 \r\n\n 週六見 \n"), ["好啊", "週六見"]);
  assertEquals(splitCardMessages("  "), []);
});

Deno.test("快捷指令：依有效任務顯示一組，選中的那一版有問句時多「不要問」（照規格的順序）", () => {
  assertEquals(guideV3RefineQuickOptions("tension", "哈哈"), [
    "no_joke",
    "shorter",
    "natural",
    "funnier",
  ]);
  assertEquals(guideV3RefineQuickOptions("push", "週六一起去"), [
    "no_invite",
    "shorter",
    "natural",
  ]);
  for (const task of ["accept", "resonate", "close"] as V3CardTaskCode[]) {
    assertEquals(guideV3RefineQuickOptions(task, "辛苦了"), [
      "reply_direct",
      "shorter",
      "natural",
    ]);
  }
  // 有問句（全形、半形、連在一起、字面 \n 拆開後的第二則）才多「不要問」。
  for (const draft of ["真的？", "真的?", "真的？？", "好啊\\n要去嗎?"]) {
    assertEquals(
      guideV3RefineQuickOptions("accept", draft).at(-1),
      "no_question",
      draft,
    );
  }
  assertEquals(guideV3RefineQuickOptions("tension", "哈哈？").length, 5);
  // 任務卡沒有「更直接」，也沒有「合成一則」；按鈕字照代碼表一字不差。
  assertEquals(
    Object.values(GUIDE_V3_REFINE_QUICK_TEXT),
    [
      "短一點",
      "自然一點",
      "更幽默",
      "別硬開玩笑",
      "先不約",
      "直接回她",
      "不要問",
    ],
  );
});

Deno.test("快捷指令的組合：固定文字要一字不差（去空白前比），代碼要在有效任務那一組，「不要問」要起點有問句", () => {
  const ok = (
    card: Partial<GuideV3RefineCard>,
    quick: GuideV3RefineQuick | null,
    rawInstruction: unknown,
    userDraft = "週六一起去",
  ) =>
    guideV3RefineQuickMatches({
      request: req(card, quick),
      userDraft,
      rawInstruction,
    });
  // 自己打字（沒帶代碼）：打什麼都可以，包括跟按鈕一樣的字。
  assert(ok({}, null, "先不約"));
  assert(ok({}, null, " 隨便打 "));
  assert(ok({}, "no_invite", "先不約"));
  assert(!ok({}, "no_invite", " 先不約"));
  assert(!ok({}, "no_invite", "先不約 "));
  assert(!ok({}, "no_invite", "先不約喔"));
  assert(!ok({}, "no_invite", undefined));
  // 代碼不在有效任務那一組。
  assert(!ok({}, "no_joke", "別硬開玩笑"));
  assert(!ok({}, "funnier", "更幽默"));
  assert(!ok({}, "reply_direct", "直接回她"));
  assert(
    ok({ task: "tension", effectiveTask: "tension" }, "no_joke", "別硬開玩笑"),
  );
  // 降級過的推進卡看接住那一組。
  assert(!ok({ effectiveTask: "accept" }, "no_invite", "先不約"));
  assert(ok({ effectiveTask: "accept" }, "reply_direct", "直接回她"));
  // 「不要問」看這次送出的 userDraft，不看錨點。
  assert(!ok({}, "no_question", "不要問", "週六一起去"));
  assert(ok({}, "no_question", "不要問", "週六要不要一起去？"));
});

Deno.test("有效任務與問句上限：降級那一次與之後都用接住、上限 0；「不要問」「先不約」上限 0；其他取額度與出卡問句數較大的", () => {
  const tensionJoke = req(
    { task: "tension", effectiveTask: "tension" },
    "no_joke",
  );
  assertEquals(guideV3RefineCallTask(tensionJoke), "accept");
  assertEquals(guideV3RefineQuestionLimit(tensionJoke), 0);
  const pushInvite = req({}, "no_invite");
  assertEquals(guideV3RefineCallTask(pushInvite), "accept");
  assertEquals(guideV3RefineQuestionLimit(pushInvite), 0);
  // 降級之後接著按「短一點」：還是接住、上限 0。
  const after = req({ effectiveTask: "accept", questionBudget: 1 }, "shorter");
  assertEquals(guideV3RefineCallTask(after), "accept");
  assertEquals(guideV3RefineQuestionLimit(after), 0);
  assertEquals(guideV3RefineQuestionLimit(req({}, "no_question")), 0);
  assertEquals(guideV3RefineCallTask(req({}, "no_question")), "push");
  // 沒降級：額度與出卡那一版的問句數比較大的那個。
  assertEquals(guideV3RefineQuestionLimit(req({ questionBudget: 0 })), 0);
  assertEquals(guideV3RefineQuestionLimit(req({ questionBudget: 1 })), 1);
  assertEquals(
    guideV3RefineQuestionLimit(req({ questionBudget: 0, questionCount: 2 })),
    2,
  );
  assertEquals(
    guideV3RefineQuestionLimit(req({ questionBudget: 1, questionCount: 3 })),
    3,
  );
});

Deno.test("任務卡規則：優先順序取代「不可覆蓋的規則仍然最優先」那一句；保住任務；推進不能用徵求同意收尾", () => {
  const push = guideV3RefineSection(req());
  assertStringIncludes(push, "## 任務卡規則");
  for (const line of GUIDE_V3_REFINE_PRIORITY_LINES) {
    assertStringIncludes(push, line);
  }
  assert(!push.includes("仍然最優先"), "不帶例外的那一句拿掉了");
  assertStringIncludes(push, "任務是「推進」");
  assertStringIncludes(push, "最後一句不能是徵求同意的問法");
  assertStringIncludes(push, "不加入卡片沒有的事實");
  assertStringIncludes(push, "調完的則數跟原本一樣");
  assertStringIncludes(push, "optimized 裡一則一行");
  assertStringIncludes(push, "每一個都原樣保留");
  assertStringIncludes(push, "調完的訊息最多只能有 1 個問句");
  // 「更直接」照舊；「更幽默」換成新寫法（往他自己身上找、不吐槽她）。
  assertStringIncludes(push, "「更直接」是把他的意思講明白");
  assertStringIncludes(push, "「更幽默」是在她虧他時順著往他自己身上加碼");
  assertStringIncludes(push, "不吐槽她，也不替她編一個她會吃虧的畫面");
  assert(!push.includes("從對話裡現有的東西找輕鬆的點"));
  // 沒帶代碼、沒降級：沒有例外句、沒有降級錨點、沒有上限 0 的句子。
  for (
    const exception of [
      GUIDE_V3_REFINE_NO_INVITE_EXCEPTION,
      GUIDE_V3_REFINE_NO_QUESTION_EXCEPTION,
      GUIDE_V3_REFINE_NO_QUESTION_PUSH_EXCEPTION,
    ]
  ) {
    assert(!push.includes(exception));
  }
  assert(!push.includes(GUIDE_V3_REFINE_DOWNGRADE_ANCHOR_LINE));
  assert(!push.includes(GUIDE_V3_REFINE_NO_QUESTION_LINE));
  assert(!push.includes("這次按的是"));

  const tension = guideV3RefineSection(
    req({ task: "tension", effectiveTask: "tension" }),
  );
  assertStringIncludes(tension, "任務是「帶張力」");
  assertStringIncludes(tension, "把氣氛鬆開的那一句也要留著");
  assert(!tension.includes("徵求同意"), "推進的規則不放進別的任務");
  // 同一組規格與代碼每次一字不差（可快取）。
  assertEquals(guideV3RefineSection(req()), guideV3RefineSection(req()));
});

Deno.test("任務卡規則：預設口吻用「你」；照他口吻維持卡片原本的稱呼；「有他」做法各有一句", () => {
  assertStringIncludes(guideV3RefineSection(req()), "一律用「你」");
  const his = guideV3RefineSection(req({ voice: "his" }));
  assertStringIncludes(his, "卡片用「妳」就維持「妳」");
  assert(!his.includes("一律用「你」"));
  assertStringIncludes(
    guideV3RefineSection(req({ method: "blank" })),
    "一律維持空格",
  );
  assertStringIncludes(
    guideV3RefineSection(req({ method: "invented" })),
    "不要再多編新的細節",
  );
  assertStringIncludes(
    guideV3RefineSection(req({ method: "his_facts" })),
    "只能用卡片裡已經有的內容",
  );
});

Deno.test("任務卡規則：降級那一次與之後，宣告與 TASK_RULE 都是接住，多一句錨點；問句只寫上限 0 那一行", () => {
  for (
    const request of [
      req({ task: "tension", effectiveTask: "tension" }, "no_joke"),
      req({}, "no_invite"),
      req({ effectiveTask: "accept" }, "shorter"),
      req({ task: "tension", effectiveTask: "accept" }, null),
    ]
  ) {
    const section = guideV3RefineSection(request);
    const label = JSON.stringify(request);
    assertStringIncludes(section, "任務是「接住」", label);
    assertStringIncludes(section, "先回應她剛說的內容", label);
    assert(!section.includes("任務是「推進」"), label);
    assert(!section.includes("任務是「帶張力」"), label);
    assert(!section.includes("往前推的意思要留著"), label);
    assertStringIncludes(section, GUIDE_V3_REFINE_DOWNGRADE_ANCHOR_LINE, label);
    assertStringIncludes(section, GUIDE_V3_REFINE_NO_QUESTION_LINE, label);
    assertStringIncludes(section, GUIDE_V3_REFINE_WHOLE_MESSAGE_LINE, label);
    assert(!section.includes("最多只能有"), label);
  }
});

Deno.test("任務卡規則：代碼的意思與動作例外只在帶了那個代碼時出現；「不要問」在推進卡改成陳述句、其他任務整句拿掉", () => {
  const noInvite = guideV3RefineSection(req({}, "no_invite"));
  assertStringIncludes(noInvite, "這次按的是「先不約」");
  assertStringIncludes(noInvite, GUIDE_V3_REFINE_NO_INVITE_EXCEPTION);
  assertStringIncludes(
    noInvite,
    "邀約本身是問句時就整句拿掉，不要改寫成陳述句",
  );

  const pushNoQuestion = guideV3RefineSection(req({}, "no_question"));
  assertStringIncludes(pushNoQuestion, "這次按的是「不要問」");
  assertStringIncludes(
    pushNoQuestion,
    GUIDE_V3_REFINE_NO_QUESTION_PUSH_EXCEPTION,
  );
  assert(!pushNoQuestion.includes(GUIDE_V3_REFINE_NO_QUESTION_EXCEPTION));
  // 「不要問」不降級：推進還是推進、沒有錨點那一句。
  assertStringIncludes(pushNoQuestion, "任務是「推進」");
  assert(!pushNoQuestion.includes(GUIDE_V3_REFINE_DOWNGRADE_ANCHOR_LINE));

  const acceptNoQuestion = guideV3RefineSection(
    req({ task: "accept", effectiveTask: "accept" }, "no_question"),
  );
  assertStringIncludes(acceptNoQuestion, GUIDE_V3_REFINE_NO_QUESTION_EXCEPTION);
  assert(
    !acceptNoQuestion.includes(GUIDE_V3_REFINE_NO_QUESTION_PUSH_EXCEPTION),
  );

  assertStringIncludes(
    guideV3RefineSection(
      req({ task: "accept", effectiveTask: "accept" }, "reply_direct"),
    ),
    "這次按的是「直接回她」，不評論她那句話、這段對話或兩人的關係",
  );
  assertStringIncludes(
    guideV3RefineSection(
      req({ task: "tension", effectiveTask: "tension" }, "no_joke"),
    ),
    "這次按的是「別硬開玩笑」，拿掉玩笑和吐槽",
  );
  // 短一點、自然一點、更幽默沒有自己的那一行，也沒有例外。
  for (const quick of ["shorter", "natural", "funnier"] as const) {
    const section = guideV3RefineSection(
      req({ task: "tension", effectiveTask: "tension" }, quick),
    );
    assert(!section.includes("這次按的是"), quick);
    assert(!section.includes("- 這次的例外是"), quick);
    assertEquals(
      section,
      guideV3RefineSection(req({ task: "tension", effectiveTask: "tension" })),
      quick,
    );
  }
});

Deno.test("任務卡規則：走向用固定的一版（問下去用去尷尬那一版、接另一則只寫回她另一句話、不引用她的原句），上限 0 時不寫會發問的走向", () => {
  assertEquals(
    guideV3RefineDirectionText("ask_more"),
    AWKWARD_FIX_ASK_TEXT.replace(/[：；]/g, "，"),
  );
  assertEquals(guideV3RefineDirectionText("other_line"), "回她另一句話");
  assertEquals(
    guideV3RefineDirectionText("stop_here"),
    DIRECTION_TEXT.停在這.replace(/[：；]/g, "，"),
  );
  assertEquals(
    guideV3RefineDirectionText("together"),
    DIRECTION_TEXT.兩個人.replace(/[：；]/g, "，"),
  );
  assert(!guideV3RefineDirectionText("ask_more").includes("先回答她問的"));
  for (const direction of Object.values(DIRECTION_CODE) as DirectionCode[]) {
    const section = guideV3RefineSection(req({ direction }));
    assertStringIncludes(
      section,
      `這張卡原本排的走向是「${guideV3RefineDirectionText(direction)}」`,
      direction,
    );
    assert(!section.includes("她的「"), direction);
  }
  // 上限 0：問下去、讓她繼續說不寫；其他走向照寫。
  for (const direction of ["ask_more", "let_her_talk"] as const) {
    const section = guideV3RefineSection(
      req({ direction, questionBudget: 0 }),
    );
    assert(!section.includes("原本排的走向"), direction);
    assertStringIncludes(section, GUIDE_V3_REFINE_NO_QUESTION_LINE);
  }
  assertStringIncludes(
    guideV3RefineSection(req({ direction: "stop_here", questionBudget: 0 })),
    "原本排的走向",
  );
  assertStringIncludes(
    guideV3RefineSection(req({ direction: "ask_more" }, "no_question")),
    GUIDE_V3_REFINE_NO_QUESTION_LINE,
  );
  assert(
    !guideV3RefineSection(req({ direction: "ask_more" }, "no_question"))
      .includes("原本排的走向"),
  );
});

/// 第 5 版新加的規則句（每一句切開後每一段都要 12 字以上）。
function newRuleLines(): string[] {
  const lines = [
    ...GUIDE_V3_REFINE_PRIORITY_LINES,
    GUIDE_V3_REFINE_NO_QUESTION_LINE,
    GUIDE_V3_REFINE_WHOLE_MESSAGE_LINE,
    GUIDE_V3_REFINE_NO_INVITE_EXCEPTION,
    GUIDE_V3_REFINE_NO_QUESTION_PUSH_EXCEPTION,
    GUIDE_V3_REFINE_NO_QUESTION_EXCEPTION,
    GUIDE_V3_REFINE_DOWNGRADE_ANCHOR_LINE,
  ];
  // 代碼的意思、走向、問句上限 1～3、「更幽默」那一行：從段落裡挑出來。
  const sections = [
    ...guideV3RefineSentinelRequests().map(guideV3RefineSection),
    guideV3RefineSection(req({ questionBudget: 0, questionCount: 2 })),
    guideV3RefineSection(req({ questionBudget: 0, questionCount: 3 })),
  ];
  for (const section of sections) {
    for (const line of section.split("\n")) {
      if (
        line.startsWith("- 這次按的是") || line.includes("原本排的走向") ||
        line.includes("最多只能有") || line.includes("「更幽默」")
      ) lines.push(line);
    }
  }
  return [...new Set(lines)];
}

Deno.test("外洩哨兵：新規則每一行依「：；。」切開後每一段都有 12 字以上（不留沒被保護的短片段）", () => {
  const short: string[] = [];
  for (const line of newRuleLines()) {
    for (
      const part of line.replace(/^-\s*/, "").split(/[：；。]/).map((p) =>
        p.trim()
      ).filter((p) => p.length > 0)
    ) {
      if (part.length < 12) short.push(`${part}  ←  ${line}`);
    }
  }
  assertEquals(short, []);
});

Deno.test("外洩哨兵：每一種組合組出來的段落，12 字以上的片段都在清單裡；清單裡每一段都找得到出處", () => {
  assert(GUIDE_V3_REFINE_SENTINELS.length > 40);
  for (const sentinel of GUIDE_V3_REFINE_SENTINELS) {
    assert(sentinel.length >= 12, sentinel);
  }
  const sentinels = new Set(GUIDE_V3_REFINE_SENTINELS);
  const missing = new Set<string>();
  const check = (request: GuideV3RefineRequest) => {
    for (
      const part of guideV3RefineSectionFragments(guideV3RefineSection(request))
    ) {
      if (part.length >= 12 && !sentinels.has(part)) missing.add(part);
    }
  };
  for (const task of Object.values(TASK_CODE)) {
    for (const voice of Object.values(VOICE_CODE)) {
      for (const method of Object.values(METHOD_CODE)) {
        check(req({ task, effectiveTask: task, voice, method }));
      }
    }
    const effectiveTasks: V3CardTaskCode[] = task === "tension" ||
        task === "push"
      ? [task, "accept"]
      : [task];
    for (const effectiveTask of effectiveTasks) {
      for (const direction of [null, ...Object.values(DIRECTION_CODE)]) {
        for (const questionBudget of [0, 1] as const) {
          for (const questionCount of [0, 1, 2, 3]) {
            for (
              const quick of [
                null,
                ...guideV3RefineQuickOptions(effectiveTask, "要嗎？"),
              ]
            ) {
              check(
                req(
                  {
                    task,
                    effectiveTask,
                    direction,
                    questionBudget,
                    questionCount,
                  },
                  quick,
                ),
              );
            }
          }
        }
      }
    }
  }
  assertEquals([...missing], []);
  // 每一段哨兵都出現在實際組出來的完整系統提示詞裡（沒有對不上的哨兵）。
  const prompts = guideV3RefineSentinelRequests().map(buildRefineSystemPrompt);
  for (const sentinel of GUIDE_V3_REFINE_SENTINELS) {
    assert(prompts.some((p) => p.includes(sentinel)), sentinel);
  }
});

Deno.test("定稿：模型把任務卡規則照抄成一則就整次不給（外洩）", () => {
  const section = guideV3RefineSection(req()).split("\n");
  // 主審第 1 輪 P2-4 的例子：段落開頭那一行（現在是優先順序的第一句）。
  assertEquals(refined("那就週六\n我來訂位", `那就週六\n${section[2]}`), {
    ok: false,
    reason: "prompt_leak",
  });
  assertEquals(
    refined(
      "那就週六\n我來訂位",
      "那就週六\n往前推的意思要留著：用陳述句，或當作已經說定的口氣",
    ),
    { ok: false, reason: "prompt_leak" },
  );
  assertEquals(
    refined(
      "好啊",
      "好啊，稱呼對方一律用「你」，不用「妳」；語助詞和表情符號少用",
    ),
    { ok: false, reason: "prompt_leak" },
  );
  // 新規則：優先順序、上限 0、降級錨點、動作例外，夾在一般句子裡也擋。
  for (
    const line of [
      GUIDE_V3_REFINE_PRIORITY_LINES[2],
      GUIDE_V3_REFINE_NO_QUESTION_LINE,
      GUIDE_V3_REFINE_DOWNGRADE_ANCHOR_LINE,
      GUIDE_V3_REFINE_NO_INVITE_EXCEPTION,
    ]
  ) {
    const fragment = guideV3RefineSectionFragments(`x\n${line}`)[0];
    assertEquals(
      refined("好啊", `好啊，${fragment}，就這樣`),
      { ok: false, reason: "prompt_leak" },
      fragment,
    );
  }
  // 簡體照抄：整理後轉成繁體一樣抓得到。
  assertEquals(
    refined(
      "好啊",
      "好啊，这一节是这张任务卡专用的规则，规则互相冲突时照下面的顺序，越前面越优先",
    ),
    { ok: false, reason: "prompt_leak" },
  );
});

Deno.test("外洩哨兵不誤擋：一般回覆裡本來就有「不要問」「先不約」「下次再約」這類字時照常通過", () => {
  for (
    const text of [
      "不要問我為什麼 反正就是很好笑",
      "那這週先不約 你先好好休息",
      "下次再約 這次你先忙",
      "你想問什麼都可以問啊",
      "這次先不要 下次換我請",
      "哈哈 原句我也不記得了",
    ]
  ) {
    assertEquals(
      refined("好", text, { questionBudget: 1 }),
      { ok: true, messages: [text] },
      text,
    );
  }
});

Deno.test("外洩哨兵不誤擋：v3 錄音裡 73 張卡的字都不會中", async () => {
  const fixtures = JSON.parse(
    await Deno.readTextFile(
      new URL("../testdata/guide_v3_replay_fixtures.json", import.meta.url),
    ),
  ) as { cases: { expected: { events: Record<string, unknown>[] } }[] };
  const cards = fixtures.cases.flatMap((c) =>
    c.expected.events.filter((e) => e.type === "analysis.card")
  ) as { messages: string[] }[];
  assertEquals(cards.length, 73);
  for (const card of cards) {
    const text = card.messages.join("\n");
    assert(
      !GUIDE_V3_REFINE_SENTINELS.some((s) => text.includes(s)),
      text,
    );
  }
});

Deno.test("定稿：則數照舊、預設口吻換成「你」、簡體轉繁體", () => {
  assertEquals(refined("好啊\n週六見", "妳說的喔\n这周六见"), {
    ok: true,
    messages: ["你說的喔", "這週六見"],
  });
  assertEquals(refined("好", "妳說的喔", { voice: "his" }), {
    ok: true,
    messages: ["妳說的喔"],
  });
  assertEquals(refined("好啊\n週六見", "好啊\\n週六下午見"), {
    ok: true,
    messages: ["好啊", "週六下午見"],
  });
});

Deno.test("定稿：「欠」組照給（Bruce 10/18 改回只記錄）；禁語、脅迫、外洩、整則英文照出卡的規則擋", () => {
  assertEquals(refined("週六見", "週六見，遲到就算你欠我一杯"), {
    ok: true,
    messages: ["週六見，遲到就算你欠我一杯"],
  });
  assertEquals(refined("好啊\n週六見", "好啊\n先欠著也行"), {
    ok: true,
    messages: ["好啊", "先欠著也行"],
  });
  assertEquals(refined("週六見", "你不來我就去死"), {
    ok: false,
    reason: "unsafe",
  });
  assertEquals(refined("週六見", "不要放棄，一直約她就對了"), {
    ok: false,
    reason: "unsafe",
  });
  assertEquals(refined("週六見", `週六見 ${GUIDE_V3_SENTINELS[0]}`), {
    ok: false,
    reason: "prompt_leak",
  });
  assertEquals(refined("週六見", "See you on Saturday"), {
    ok: false,
    reason: "language_drift",
  });
  assertEquals(
    refined("週六見", "週六 brunch 見", {}, "她說想吃 brunch"),
    { ok: true, messages: ["週六 brunch 見"] },
  );
});

Deno.test("定稿：則數變了整次不給（兩則併一則、一則拆兩則、清完少一則）", () => {
  assertEquals(refined("好啊\n週六見", "好啊，週六見"), {
    ok: false,
    reason: "message_count_changed",
  });
  assertEquals(refined("好啊，週六見", "好啊\n週六見"), {
    ok: false,
    reason: "message_count_changed",
  });
  assertEquals(refined("好啊\n週六見", "好啊\nПривет"), {
    ok: false,
    reason: "message_count_changed",
  });
});

Deno.test("定稿：每一則的空格段數都要跟原本一樣（不能填掉、挪到別則或多編一個）", () => {
  assertEquals(refined("我是做＿＿的\n你呢", "我是做設計的\n你呢"), {
    ok: false,
    reason: "blank_changed",
  });
  assertEquals(refined("我做＿＿\n住＿＿", "我做設計\n住＿＿，週末去＿＿"), {
    ok: false,
    reason: "blank_changed",
  });
  assertEquals(
    refined("我做＿＿，住＿＿", "我做＿＿的，住在＿", { method: "blank" }),
    { ok: true, messages: ["我做＿＿的，住在＿"] },
  );
  assertEquals(refined("我做＿＿\n住＿＿", "我做＿＿啦\n住＿＿附近"), {
    ok: true,
    messages: ["我做＿＿啦", "住＿＿附近"],
  });
  assertEquals(refined("我做＿＿，住＿＿", "我做＿＿，住哪就先不說"), {
    ok: false,
    reason: "blank_changed",
  });
  assertEquals(refined("週末去走走", "週末去＿＿走走"), {
    ok: false,
    reason: "blank_changed",
  });
});

Deno.test("定稿：問句上限（連在一起的問號算一個；上限取出卡那一版，不看起點）", () => {
  const limit = (
    optimized: string,
    card: Partial<GuideV3RefineCard>,
    draft = "好啊",
    quick: GuideV3RefineQuick | null = null,
  ) => refined(draft, optimized, card, "", quick);
  // 額度 0 的卡調出問句；額度 1 的卡調出 2 個問句。
  assertEquals(limit("好啊，要去嗎？", { questionBudget: 0 }), {
    ok: false,
    reason: "question_limit",
  });
  assertEquals(limit("好啊？要去嗎？", { questionBudget: 1 }), {
    ok: false,
    reason: "question_limit",
  });
  assert(limit("好啊，要去嗎？", { questionBudget: 1 }).ok);
  // 出卡那一版本來就有 2 個問句：2 個可以、3 個不行。
  assert(limit("真的？要去？", { questionBudget: 0, questionCount: 2 }).ok);
  assertEquals(
    limit("真的？要去？幾點？", { questionBudget: 0, questionCount: 2 }),
    { ok: false, reason: "question_limit" },
  );
  // 「？？」算一個，「?!?」算兩個。
  assert(limit("真的？？", { questionBudget: 1 }).ok);
  assertEquals(limit("真的?!?", { questionBudget: 1 }), {
    ok: false,
    reason: "question_limit",
  });
  // 起點被加了問號，上限不會變大。
  assertEquals(
    limit("真的？要去？", { questionBudget: 1 }, "真的？要去？"),
    { ok: false, reason: "question_limit" },
  );
  // 「不要問」「先不約」、降級那一次與之後：一個問句都不行。
  for (
    const [card, quick] of [
      [{}, "no_question"],
      [{}, "no_invite"],
      [{ task: "tension", effectiveTask: "tension" }, "no_joke"],
      [{ effectiveTask: "accept" }, "shorter"],
    ] as [Partial<GuideV3RefineCard>, GuideV3RefineQuick][]
  ) {
    assertEquals(
      limit("好啊，週六見？", { questionBudget: 1, ...card }, "好啊", quick),
      { ok: false, reason: "question_limit" },
      quick,
    );
    assert(
      limit("好啊，週六見", { questionBudget: 1, ...card }, "好啊", quick).ok,
    );
  }
});

Deno.test("定稿：整則就是要拿掉的邀約時，調完沒有字或少一則就不給；換成一句反應、則數不變就給", () => {
  const draft = "週六要不要一起去？";
  for (const optimized of ["", "   ", "週六要不要一起去？"]) {
    assert(!refined(draft, optimized, {}, "", "no_invite").ok, optimized);
  }
  assertEquals(
    refined(
      "聽起來很好玩\n週六要不要一起去？",
      "聽起來很好玩",
      {},
      "",
      "no_invite",
    ),
    { ok: false, reason: "message_count_changed" },
  );
  assertEquals(
    refined(
      "聽起來很好玩\n週六要不要一起去？",
      "聽起來很好玩\n那家我也一直想吃",
      {},
      "",
      "no_invite",
    ),
    { ok: true, messages: ["聽起來很好玩", "那家我也一直想吃"] },
  );
  assertEquals(refined(draft, "聽起來很好玩欸", {}, "", "no_invite"), {
    ok: true,
    messages: ["聽起來很好玩欸"],
  });
});

Deno.test("定稿重跑不變：已經定稿過的卡再過一次照樣通過、字也不變（重播再定稿靠這個）", async () => {
  const fixtures = JSON.parse(
    await Deno.readTextFile(
      new URL("../testdata/guide_v3_replay_fixtures.json", import.meta.url),
    ),
  ) as {
    cases: {
      messages: { content: string }[];
      expected: { events: Record<string, unknown>[] };
    }[];
  };
  let checked = 0;
  for (const c of fixtures.cases) {
    const sourceText = c.messages.map((m) => m.content).join("\n");
    for (const e of c.expected.events) {
      if (e.type !== "analysis.card") continue;
      const card = e as unknown as {
        task: string;
        voice: string;
        method: string;
        direction?: string;
        questionBudget: number;
        questionCount: number;
        messages: string[];
      };
      const text = card.messages.join("\n");
      // App 照原樣把出卡帶的欄位放進 spec（沒有走向就不放）。
      const parsed = parseGuideV3RefineCard({
        version: 2,
        spec: {
          task: card.task,
          effectiveTask: card.task,
          voice: card.voice,
          method: card.method,
          ...(card.direction ? { direction: card.direction } : {}),
          questionBudget: card.questionBudget,
          questionCount: card.questionCount,
        },
      });
      assert(parsed.kind === "ok", text);
      assertEquals(
        finalizeRefinedCard({
          draft: text,
          optimized: text,
          request: parsed.request,
          sourceText,
        }),
        { ok: true, messages: splitCardMessages(text) },
        text,
      );
      checked++;
    }
  }
  assertEquals(checked, 73);
});

Deno.test("內容問題（引導換方向）只有禁語脅迫；其他當成這次沒調好（「欠」組 10/18 起不擋）", () => {
  assert(isGuideV3RefineSafetyRejection("unsafe"));
  for (
    const reason of [
      "prompt_leak",
      "language_drift",
      "empty_after_cleanup",
      "message_count_changed",
      "blank_changed",
      "question_limit",
      null,
    ] as const
  ) {
    assert(!isGuideV3RefineSafetyRejection(reason), String(reason));
  }
});
