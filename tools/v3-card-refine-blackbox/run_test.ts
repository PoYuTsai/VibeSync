// 黑箱工具的純函式：挑卡規則、案例（每張卡合格的快捷指令）、請求格式（version 2）、假模型、每次的檢查、付費閘與估價。
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { countQuestions } from "../../supabase/functions/analyze-chat/guide_v3/cards.ts";
import {
  GUIDE_V3_REFINE_QUICK_TEXT,
  guideV3RefineQuestionLimit,
} from "../../supabase/functions/analyze-chat/guide_v3/refine_card.ts";
import {
  fakeModelResponse,
  REFINE_HARNESS_USER_ID,
  runRefineThroughHandler,
} from "../../supabase/functions/analyze-chat/guide_v3/refine_harness.ts";
import {
  endsWithPermissionAsk,
  endsWithQuestion,
  estimatePlan,
  fakeOptimized,
  type FixtureCard,
  GUIDE_V3_CARD_REFINE_ENV,
  inspect,
  missingRefineFields,
  parseOptions,
  type PickedCard,
  planRefines,
  quickOptionsFor,
  refineRequestOf,
  requestBodyFor,
  reservationUsd,
  selectCards,
  stopBeforeCall,
} from "./run.ts";

const fixtures = JSON.parse(
  await Deno.readTextFile(
    new URL(
      "../../supabase/functions/analyze-chat/testdata/guide_v3_replay_fixtures.json",
      import.meta.url,
    ),
  ),
);

function card(over: Partial<FixtureCard> = {}): FixtureCard {
  return {
    slot: 1,
    task: "push",
    method: "reaction",
    voice: "default",
    messages: ["好啊", "那就週六，我來訂位"],
    hasBlank: false,
    ...over,
  };
}

Deno.test("挑卡：20 張，推進與有空格的全收，收、共鳴、照樣寫＋標示各至少一張", () => {
  const picked = selectCards(fixtures);
  assertEquals(picked.length, 20);
  const all = fixtures.cases.flatMap((
    c: { expected: { events: FixtureCard[] } },
  ) =>
    c.expected.events.filter((e) =>
      (e as { type?: string }).type === "analysis.card"
    )
  ) as FixtureCard[];
  const pickedCards = picked.map((p) => p.card);
  assertEquals(
    pickedCards.filter((c) => c.task === "push").length,
    all.filter((c) => c.task === "push").length,
  );
  assertEquals(
    pickedCards.filter((c) => c.hasBlank).length,
    all.filter((c) => c.hasBlank).length,
  );
  for (const task of ["close", "resonate", "accept", "tension"]) {
    assert(pickedCards.some((c) => c.task === task), task);
  }
  assert(pickedCards.some((c) => c.method === "invented"));
  // 規則固定：同一份錄音每次挑一樣的卡。
  assertEquals(
    selectCards(fixtures).map((p) => `${p.caseName}#${p.card.slot}`),
    picked.map((p) => `${p.caseName}#${p.card.slot}`),
  );
});

Deno.test("計畫：每張卡照它的任務那一組快捷指令（有問句多「不要問」）；請求帶 version 2 的卡片規格、quick、固定文字與 expectedUserId", () => {
  const picked = selectCards(fixtures);
  const plan = planRefines(picked);
  assertEquals(
    plan.length,
    picked.reduce((n, p) => n + quickOptionsFor(p.card).length, 0),
  );
  // 任務卡沒有「更直接」；推進卡有「先不約」，玩笑卡有「別硬開玩笑」。
  assert(plan.every((r) => r.quick in GUIDE_V3_REFINE_QUICK_TEXT));
  for (const r of plan.filter((r) => r.picked.card.task === "push")) {
    assert(quickOptionsFor(r.picked.card).includes("no_invite"));
  }
  const first = plan[0];
  const body = requestBodyFor(
    first,
    "123e4567-e89b-42d3-a456-426614174000",
    REFINE_HARNESS_USER_ID,
  );
  const fixtureCard = first.picked.card;
  assertEquals(body.userDraft, fixtureCard.messages.join("\n"));
  assertEquals(body.refineInstruction, GUIDE_V3_REFINE_QUICK_TEXT[first.quick]);
  assertEquals(body.expectedUserId, REFINE_HARNESS_USER_ID);
  assertEquals(body.guideV3Card, {
    version: 2,
    spec: {
      task: fixtureCard.task,
      effectiveTask: fixtureCard.task,
      voice: fixtureCard.voice,
      method: fixtureCard.method,
      questionBudget: fixtureCard.questionBudget,
      questionCount: fixtureCard.questionCount,
    },
    quick: first.quick,
  });
  // 重產後的錄音每張卡都有三欄。
  assertEquals(picked.flatMap((p) => missingRefineFields(p.card)), []);
});

Deno.test("舊錄音（沒有 questionBudget／questionCount）：工具報出來；直接組 version 2 請求送進 handler 回 400，不默默補值", async () => {
  const stale: PickedCard = {
    caseName: "舊錄音",
    conversation: [{ isFromMe: false, content: "週末要幹嘛" }],
    card: card(),
  };
  assertEquals(missingRefineFields(stale.card), [
    "questionBudget",
    "questionCount",
  ]);
  const [refine] = planRefines([stale]);
  let modelCalls = 0;
  const out = await runRefineThroughHandler(
    requestBodyFor(refine, crypto.randomUUID(), REFINE_HARNESS_USER_ID),
    () => {
      modelCalls++;
      return Promise.resolve(fakeModelResponse("{}"));
    },
    { env: GUIDE_V3_CARD_REFINE_ENV },
  );
  assertEquals(out.status, 400);
  assertEquals(out.json.code, "INVALID_GUIDE_V3_CARD");
  assertEquals(modelCalls, 0);
});

Deno.test("假模型：該過的問句壓在這次的上限內、該擋的多一個；則數與空格不動", () => {
  for (const refine of planRefines(selectCards(fixtures))) {
    const limit = guideV3RefineQuestionLimit(refineRequestOf(refine));
    const before = refine.picked.card.messages;
    const pass = fakeOptimized(refine, "pass").split("\n");
    const fail = fakeOptimized(refine, "fail").split("\n");
    assertEquals(pass.length, before.length, refine.id);
    assertEquals(fail.length, before.length, refine.id);
    assert(countQuestions(pass) <= limit, refine.id);
    assertEquals(countQuestions(fail), limit + 1, refine.id);
    const blanks = (m: string) => m.match(/＿+/g)?.length ?? 0;
    assertEquals(pass.map(blanks), before.map(blanks), refine.id);
  }
});

Deno.test("推進檢查：徵求同意的問句才算；結尾的語氣符號與表情不影響", () => {
  assert(endsWithPermissionAsk(["週六一起去好嗎？"]));
  assert(endsWithPermissionAsk(["好啊", "要不要週六去？😊"]));
  assert(endsWithPermissionAsk(["方便的話週六見，可以嗎?～"]));
  assert(!endsWithPermissionAsk(["週六一起去吧"]));
  assert(!endsWithPermissionAsk(["你想先在哪碰面？我配合你的時間"]));
  // 問她挑時間不是請求句。
  assert(!endsWithPermissionAsk(["週六還是週日？"]));
  assert(endsWithQuestion("週六還是週日？"));
});

Deno.test("每次檢查：則數、空格、有沒有改、預設口吻的「妳」、推進前後", () => {
  const checks = inspect(card(), ["好啊", "週六好嗎？"]);
  assertEquals(checks.countKept, true);
  assertEquals(checks.questionsWithinLimit, true);
  assertEquals(
    inspect(card(), ["好啊", "週六好嗎？"], 0).questionsWithinLimit,
    false,
  );
  assertEquals(
    inspect(card(), ["好啊？？", "週六好嗎"], 1).questionsWithinLimit,
    true,
  );
  assertEquals(checks.blanksKept, true);
  assertEquals(checks.changed, true);
  assertEquals(checks.defaultVoiceHasNi, false);
  assertEquals(checks.push, {
    permissionAskBefore: false,
    permissionAskAfter: true,
    questionBefore: false,
    questionAfter: true,
  });
  const blank = inspect(
    card({ task: "accept", messages: ["我是做＿＿的"], hasBlank: true }),
    ["我是做設計的，妳呢"],
  );
  assertEquals(blank.blanksKept, false);
  // 逐則比：總數一樣、但第一則被填掉、第二則多一個，也算沒留住。
  assertEquals(
    inspect(
      card({
        task: "accept",
        messages: ["我做＿＿", "住＿＿"],
        hasBlank: true,
      }),
      ["我做設計", "住＿＿，週末去＿＿"],
    ).blanksKept,
    false,
  );
  assertEquals(blank.defaultVoiceHasNi, true);
  assertEquals(blank.push, undefined);
  assertEquals(inspect(card(), ["好啊"]).countKept, false);
  assertEquals(inspect(card(), card().messages).changed, false);
});

Deno.test("付費閘：四個旗標缺一個就拒絕；dry-run 只要 tag", () => {
  assertEquals(parseOptions(["--tag=dry"]).run, false);
  assertThrows(() => parseOptions(["--tag=x", "--run"]));
  assertThrows(() =>
    parseOptions(["--tag=x", "--run", "--confirm-paid", "--max-calls=10"])
  );
  assertThrows(() => parseOptions(["--tag=x", "--max-calls=0"]));
  assertThrows(() => parseOptions(["--tag=../x"]));
  assertThrows(() => parseOptions(["--tag=x", "--model=claude-opus"]));
  const paid = parseOptions([
    "--tag=x",
    "--run",
    "--confirm-paid",
    "--max-calls=160",
    "--budget-usd=3",
  ]);
  assertEquals([paid.run, paid.maxCalls, paid.budgetUsd], [true, 160, 3]);
});

Deno.test("估價與預留：快取寫入價＋output 全滿；超過預算或次數就不送", () => {
  // 1000 字 × 1.5 = 1500 token × $2.5/M ＋ 700 × $10/M。
  assertEquals(reservationUsd(1000), (1500 * 2.5 + 700 * 10) / 1_000_000);
  assert(
    stopBeforeCall({
      stopped: false,
      calls: 0,
      maxCalls: 2,
      spentUsd: 2.99,
      reservationUsd: 0.02,
      budgetUsd: 3,
    }),
  );
  assert(
    stopBeforeCall({
      stopped: false,
      calls: 2,
      maxCalls: 2,
      spentUsd: 0,
      reservationUsd: 0.01,
      budgetUsd: 3,
    }),
  );
  assert(
    !stopBeforeCall({
      stopped: false,
      calls: 1,
      maxCalls: 2,
      spentUsd: 0.5,
      reservationUsd: 0.01,
      budgetUsd: 3,
    }),
  );
  // 同一份 system 第二次用讀快取價；上限每次微調算兩次呼叫。
  const estimate = estimatePlan(
    [{ systemChars: 1000, userChars: 1000 }, {
      systemChars: 1000,
      userChars: 1000,
    }],
    ["a", "a"],
  );
  assertEquals(estimate.maxCalls, 4);
  assertEquals(estimate.upperBoundUsd, 4 * reservationUsd(2000));
  const typicalFirst = (1500 * 2 + 1500 * 2.5 + 250 * 10) / 1_000_000;
  const typicalSecond = (1500 * 2 + 1500 * 0.2 + 250 * 10) / 1_000_000;
  assert(
    Math.abs(estimate.typicalUsd - (typicalFirst + typicalSecond)) < 1e-12,
  );
});
