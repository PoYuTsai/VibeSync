import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  callClaudeAPI,
  type ClaudeCallArgs,
  CoachChatQuotaExceededError,
  deriveEvidenceQuality,
  runCoachChat,
} from "./generation.ts";
import type { CoachChatRequest } from "./schemas.ts";
import { normalizeAboutMeSuggestion } from "./about_me_suggestion.ts";

const request: CoachChatRequest = {
  conversationId: "c1",
  userQuestion: "她這句話是真的有興趣嗎？",
  activeSessionTurns: [],
  forceAnswer: false,
  recentMessages: [{ sender: "partner", text: "你感覺是個很有故事的人" }],
  dataQualityFlagged: false,
};

function validClaudeCard(overrides: Record<string, unknown> = {}) {
  return {
    content: [{
      text: JSON.stringify({
        mode: "replyCraft",
        responseType: "coachAnswer",
        headline: "承認一半再反問",
        answer:
          "她是在丟一個觀察，不一定是要你證明自己。接住一半，再補一個有畫面的反問就好。",
        userTruth: "你想接住她的好奇，但不想裝深沉。",
        userState: "你可能想抓住她的興趣，但不用急著解釋自己。",
        frictionType: "overPolishing",
        nextStep: "用一句輕鬆反問把球丟回去。",
        suggestedLine: "被妳發現了，我會在飲料櫃前思考人生。妳也是亂逛派嗎？",
        rewriteDecision: "light_edit",
        rewriteReason: "保留你的輕鬆感，只補一個畫面和反問。",
        boundaryReminder: "不要把一句觀察放大成承諾或壓力。",
        needsReflection: false,
        reflectionQuestion: null,
        costDeducted: 1,
        ...overrides,
      }),
    }],
  };
}

function malformedClaudeCard() {
  return {
    content: [{
      text: "這不是 JSON",
    }],
  };
}

function semanticCriticVerdict(
  verdict: "pass" | "rewrite" = "pass",
  violations: string[] = [],
) {
  return {
    content: [{
      text: JSON.stringify({ verdict, violations }),
    }],
  };
}

function partialClaudeAnswer(overrides: Record<string, unknown> = {}) {
  return {
    content: [{
      text: JSON.stringify({
        responseType: "coachAnswer",
        mode: "moveForward",
        headline: "先小幅推進",
        answer:
          "這題可以推，但不要一次推太滿。先用低壓方式確認她願不願意給時間。",
        nextStep: "先丟一個低壓邀約。",
        boundaryReminder: "邀約是給選擇，不是給壓力。",
        extraField: "Claude 偶爾會多吐欄位",
        ...overrides,
      }),
    }],
  };
}

function deps(opts: {
  callClaude?: (args: ClaudeCallArgs) => Promise<unknown>;
  callSemanticCritic?: (args: ClaudeCallArgs) => Promise<unknown>;
  deductCredit?: () => Promise<void>;
  settleResult?: (args: {
    body: Record<string, unknown>;
    charge: boolean;
  }) => Promise<{ charged: boolean; body: Record<string, unknown> }>;
  onProgress?: (update: {
    stage: string;
    attempt?: number;
    maxAttempts?: number;
  }) => void;
  onWarn?: (event: string, data: Record<string, unknown>) => void;
  onInfo?: (event: string, data: Record<string, unknown>) => void;
  now?: () => number;
}) {
  const events: string[] = [];
  let deductCalls = 0;
  const settleCalls: Array<{ charge: boolean; bodyKeys: string[] }> = [];
  return {
    events,
    settleCalls,
    get deductCalls() {
      return deductCalls;
    },
    deps: {
      callClaude: opts.callClaude ?? (() => Promise.resolve(validClaudeCard())),
      callSemanticCritic: opts.callSemanticCritic ??
        (() => Promise.resolve(semanticCriticVerdict())),
      deductCredit: async () => {
        deductCalls++;
        if (opts.deductCredit) await opts.deductCredit();
      },
      // 未注入 settleResult＝舊路徑；有注入才掛（Task 5 注入縫）。
      ...(opts.settleResult
        ? {
          settleResult: (args: {
            body: Record<string, unknown>;
            charge: boolean;
          }) => {
            settleCalls.push({
              charge: args.charge,
              bodyKeys: Object.keys(args.body).sort(),
            });
            return opts.settleResult!(args);
          },
        }
        : {}),
      logger: {
        info: (event: string, data: Record<string, unknown> = {}) => {
          events.push(event);
          opts.onInfo?.(event, data);
        },
        warn: (event: string, data: Record<string, unknown> = {}) => {
          events.push(event);
          opts.onWarn?.(event, data);
        },
      },
      onProgress: opts.onProgress,
      now: opts.now ?? (() => 1_700_000_000_000),
    },
  };
}

Deno.test("runCoachChat returns card and deducts one credit on success", async () => {
  const harness = deps({});
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).mode,
    "replyCraft",
  );
  assertEquals(
    (result.body.card as Record<string, unknown>).frictionType,
    "overPolishing",
  );
  assertEquals(harness.events.includes("coach_chat_succeeded"), true);
});

Deno.test("runCoachChat routes paid and Free to Sonnet 5", async () => {
  const models: string[] = [];

  for (const tier of ["starter", "free"] as const) {
    const harness = deps({
      callClaude: (args) => {
        models.push(args.model);
        return Promise.resolve(validClaudeCard());
      },
    });
    const result = await runCoachChat(
      {
        userId: `u-${tier}`,
        request,
        tier,
        accountIsTest: true,
        apiKey: "key",
      },
      harness.deps,
    );
    assertEquals(result.status, 200);
  }

  assertEquals(models, [
    "claude-sonnet-5",
    "claude-sonnet-5",
  ]);
});

Deno.test("runCoachChat reports truthful retry stages without model content", async () => {
  const progress: Array<{
    stage: string;
    attempt?: number;
    maxAttempts?: number;
  }> = [];
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(
        calls === 1 ? malformedClaudeCard() : validClaudeCard(),
      );
    },
    onProgress: (update) => progress.push(update),
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 1);
  assertEquals(progress, [
    { stage: "request" },
    { stage: "generating", attempt: 1, maxAttempts: 3 },
    { stage: "validating", attempt: 1, maxAttempts: 3 },
    { stage: "retrying", attempt: 1, maxAttempts: 3 },
    { stage: "generating", attempt: 2, maxAttempts: 3 },
    { stage: "validating", attempt: 2, maxAttempts: 3 },
    { stage: "finalizing" },
  ]);
});

Deno.test("runCoachChat returns clarification without deducting credit", async () => {
  let criticCalls = 0;
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        responseType: "clarifyingQuestion",
        mode: "clarifyIntent",
        headline: "先問清楚你的真實想法",
        answer: "我先接住你：你不是沒有答案，而是怕一回就失去分寸。",
        userTruth: null,
        userState: "你可能想推進，但還沒說清楚自己真實想回什麼。",
        nextStep: "先補一句你心裡原本想怎麼回。",
        suggestedLine: null,
        rewriteDecision: null,
        rewriteReason: null,
        boundaryReminder: "補充釐清不扣額度；正式建議才扣 1 則。",
        needsReflection: true,
        reflectionQuestion: "你聽到她這句話後，心裡第一個想回的是什麼？",
        costDeducted: 0,
      })),
    callSemanticCritic: () => {
      criticCalls++;
      throw new Error("clarification_must_skip_critic");
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 0);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "clarifyingQuestion",
  );
  assertEquals((result.body.card as Record<string, unknown>).costDeducted, 0);
  assertEquals(criticCalls, 0);
});

function insistentClarificationCard() {
  return validClaudeCard({
    responseType: "clarifyingQuestion",
    mode: "clarifyIntent",
    headline: "我先問清楚一點",
    answer: "我還需要再確認你的意思。",
    userTruth: null,
    userState: "你還在釐清。",
    nextStep: "再補一點想法。",
    suggestedLine: null,
    rewriteDecision: null,
    rewriteReason: null,
    boundaryReminder: "正式建議才扣額度。",
    needsReflection: true,
    reflectionQuestion: "你現在最怕的是什麼？",
    costDeducted: 0,
  });
}

const threeClarificationTurns = [
  { role: "coach", kind: "clarification", content: "q1" },
  { role: "coach", kind: "clarification", content: "q2" },
  { role: "coach", kind: "clarification", content: "q3" },
] as const;

Deno.test("runCoachChat regenerates a real paid answer when limit-hit clarification is rejected", async () => {
  const prompts: string[] = [];
  let calls = 0;
  const harness = deps({
    callClaude: (args) => {
      prompts.push(args.prompt);
      calls++;
      return Promise.resolve(
        calls === 1 ? insistentClarificationCard() : validClaudeCard(),
      );
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        activeSessionTurns: [...threeClarificationTurns],
      },
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "coachAnswer");
  // 扣 1 則 ⇔ AI 真正生成的回覆：重生成功的真卡才扣費
  assertEquals(card.costDeducted, 1);
  assertEquals(harness.deductCalls, 1);
  assertEquals(card.headline, "承認一半再反問");
  assertEquals(calls, 2);
  assertEquals(prompts[1].includes("禁止再輸出 clarifyingQuestion"), true);
});

Deno.test("runCoachChat falls back without deducting when model insists on clarification past limit", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(insistentClarificationCard());
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        activeSessionTurns: [...threeClarificationTurns],
      },
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "coachAnswer");
  // 重生 3 次全失敗 → 保守 fallback 不是 AI 真生成，不得扣費
  assertEquals(card.costDeducted, 0);
  assertEquals(harness.deductCalls, 0);
  assertEquals(calls, 3);
  assertEquals(harness.events.includes("coach_chat_fallback_used"), true);
});

Deno.test("runCoachChat accepts clarification when Claude omits cost", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        responseType: "clarifyingQuestion",
        mode: "clarifyIntent",
        headline: "先問清楚你的推進目標",
        answer: "我先接住你：你不是不能推，而是還沒說清楚想推到哪一步。",
        userTruth: null,
        userState: "你可能想往前，但還沒釐清目的與成本。",
        nextStep: "先補一句你心裡真正想推進到哪裡。",
        suggestedLine: null,
        rewriteDecision: null,
        rewriteReason: null,
        boundaryReminder: "釐清不扣額度；正式建議才扣 1 則。",
        needsReflection: true,
        reflectionQuestion: "你說推進，是想邀約、升溫，還是確認她意願？",
        costDeducted: undefined,
      })),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, userQuestion: "我該推進嗎？" },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 0);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "clarifyingQuestion",
  );
  assertEquals((result.body.card as Record<string, unknown>).costDeducted, 0);
});

Deno.test("runCoachChat repairs common coach answer schema drift", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(partialClaudeAnswer()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, userQuestion: "我該推進嗎？" },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "coachAnswer");
  assertEquals(card.rewriteDecision, "light_edit");
  assertEquals(card.userState, "你正在找一個穩而不過度的下一步。");
  assertEquals("extraField" in card, false);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat downgrades answer without answer text to a free clarification", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(partialClaudeAnswer({
        answer: undefined,
      })),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, userQuestion: "我該推進嗎？" },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "clarifyingQuestion");
  assertEquals(card.costDeducted, 0);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat retries malformed cards before surfacing failure", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(
        calls < 3 ? malformedClaudeCard() : validClaudeCard(),
      );
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, userQuestion: "我該推進嗎？" },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 1);
  assertEquals(harness.events.includes("coach_chat_retry_succeeded"), true);
});

Deno.test("runCoachChat retries an unsourced suggestedLine time range", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "這陣子真的辛苦妳了，週末好好休息。"
          : "這週真的辛苦妳了，週末好好休息。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        recentMessages: [{
          sender: "partner",
          text: "這週一直加班，週末只想睡覺。",
        }],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).suggestedLine,
    "這週真的辛苦妳了，週末好好休息。",
  );
  assertEquals(
    prompts[1].includes("上一次 suggestedLine 擴寫了來源沒有的時間範圍"),
    true,
  );
});

Deno.test("runCoachChat accepts a suggestedLine time range present in source", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "這陣子真的辛苦妳了，先好好休息。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        recentMessages: [{
          sender: "partner",
          text: "這陣子一直加班，真的有點累。",
        }],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat retries an unsourced negative motive label", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "哈哈你這人真的很會裝欸。"
          : "哈哈是喔，那就好。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        recentMessages: [{ sender: "partner", text: "還好啦哈哈" }],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).suggestedLine,
    "哈哈是喔，那就好。",
  );
  assertEquals(prompts[1].includes("來源沒有的負面動機標籤"), true);
});

Deno.test("runCoachChat honors an explicit no-question request", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1 ? "哈哈還好是多好？" : "哈哈是喔，那就好。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "直接給一句，輕一點，不要逼她解釋或安撫我。",
        forceAnswer: true,
        recentMessages: [{ sender: "partner", text: "還好啦哈哈" }],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).suggestedLine,
    "哈哈是喔，那就好。",
  );
  assertEquals(prompts[1].includes("不要追問／不要逼對方解釋"), true);
});

Deno.test("runCoachChat does not deduct when grounding fails every attempt", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "這陣子妳真的很會裝欸？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "直接給一句，不要逼她解釋。",
        forceAnswer: true,
        recentMessages: [{ sender: "partner", text: "還好啦哈哈" }],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 0);
  const strippedCard = result.body.card as Record<string, unknown>;
  assertEquals(strippedCard.costDeducted, 0);
  // Batch A：守門三連敗改剝句不砍卡——模型答案保留、建議句收掉。
  assertEquals(strippedCard.suggestedLine, null);
  assertEquals(strippedCard.rewriteDecision, "do_not_send");
  assertEquals(harness.events.includes("coach_chat_line_stripped"), true);
});

Deno.test("runCoachChat falls back to a free clarification when all card attempts are malformed", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(malformedClaudeCard());
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, userQuestion: "我該推進嗎？" },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 0);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "clarifyingQuestion",
  );
  assertEquals((result.body.card as Record<string, unknown>).costDeducted, 0);
  assertEquals(
    (result.body.card as Record<string, unknown>).reflectionQuestion,
    "你說推進，是想邀約、升溫，還是確認她意願？",
  );
  assertEquals(harness.events.includes("coach_chat_fallback_used"), true);
});

Deno.test("runCoachChat shares one 75 second generation budget across retries", async () => {
  let nowMs = 1_700_000_000_000;
  const timeouts: number[] = [];
  const harness = deps({
    now: () => nowMs,
    callClaude: (args) => {
      timeouts.push(args.timeoutMs);
      nowMs += args.timeoutMs;
      return Promise.resolve(malformedClaudeCard());
    },
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(timeouts, [60_000, 15_000]);
  assertEquals(harness.deductCalls, 0);
  assertEquals(
    (result.body.card as Record<string, unknown>).costDeducted,
    0,
  );
  assertEquals(harness.events.includes("coach_chat_fallback_used"), true);
});

Deno.test("runCoachChat forceAnswer fallback returns no-charge conservative answer", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "她最近很累，我要不要直接約？",
        forceAnswer: true,
        activeSessionTurns: [
          {
            role: "user",
            kind: "question",
            content: "她最近很累，我要不要直接約？",
          },
          {
            role: "coach",
            kind: "clarification",
            content: "你聽到她這句話後，心裡第一個反應是什麼？",
          },
          {
            role: "user",
            kind: "supplement",
            content: "我覺得她在暗示我太黏，但我還是想知道方向。",
          },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "coachAnswer");
  assertEquals(card.costDeducted, 0);
  assertEquals(card.needsReflection, false);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat does not treat resolved clarifications as no-charge answer fallback", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "那我下一句要不要幽默一點？",
        forceAnswer: false,
        activeSessionTurns: [
          {
            role: "user",
            kind: "question",
            content: "她最近很累，我要不要直接約？",
          },
          {
            role: "coach",
            kind: "clarification",
            content: "你聽到她這句話後，心裡第一個反應是什麼？",
          },
          {
            role: "coach",
            kind: "answer",
            content: "先降壓，用一句短訊息接住她的累，再留一個小球。",
          },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "clarifyingQuestion");
  assertEquals(card.costDeducted, 0);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat clarification follow-up fallback remains a no-charge conservative answer", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "我補充一下，我其實怕太急但又想推進。",
        forceAnswer: false,
        activeSessionTurns: [
          {
            role: "user",
            kind: "question",
            content: "她最近很累，我要不要直接約？",
          },
          {
            role: "coach",
            kind: "clarification",
            content: "你聽到她這句話後，心裡第一個反應是什麼？",
          },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "coachAnswer");
  assertEquals(card.costDeducted, 0);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat clarification continuation fallback does not ask again", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "她剛剛說最近很累，我是不是太急？",
        activeSessionTurns: [
          {
            role: "user",
            kind: "question",
            content: "她剛剛說最近很累，我是不是太急？",
          },
          {
            role: "coach",
            kind: "clarification",
            content: "你聽到她這句話後，心裡第一個反應是什麼？",
          },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "coachAnswer");
  assertEquals(card.costDeducted, 0);
  assertEquals(card.needsReflection, false);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat skips deduction for test account", async () => {
  const harness = deps({});
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "essential",
      accountIsTest: true,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat falls back without deducting on repeated banned tokens", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(validClaudeCard({ headline: "PUA" })),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "clarifyingQuestion",
  );
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat does not return card when deduction fails", async () => {
  const harness = deps({
    deductCredit: () => Promise.reject(new Error("db")),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 500);
  assertEquals(result.body.error, "credit_deduct_failed");
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat returns quota error when formal answer cannot deduct", async () => {
  const harness = deps({
    deductCredit: () =>
      Promise.reject(
        new CoachChatQuotaExceededError("daily_limit_exceeded", 15, 15),
      ),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 429);
  assertEquals(result.body.error, "Daily limit exceeded");
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat does not deduct on Claude failure", async () => {
  const harness = deps({
    callClaude: () => Promise.reject(new Error("timeout")),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 500);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat repairs forced empty-answer card into no-charge conservative answer", async () => {
  // D2 Codex P3 顯式覆蓋：釐清上限已到（forced coachAnswer）且模型吐出
  // answer 為空的 coachAnswer——repair 直接落保守 no-charge 答案，不再釐清、
  // 不重試、絕不扣費（扣 1 則 ⇔ AI 真生成）。
  let calls = 0;
  let criticCalls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(partialClaudeAnswer({ answer: "" }));
    },
    callSemanticCritic: () => {
      criticCalls++;
      throw new Error("no_charge_repair_must_skip_critic");
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        activeSessionTurns: [...threeClarificationTurns],
      },
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(card.responseType, "coachAnswer");
  assertEquals(card.costDeducted, 0);
  assertEquals(harness.deductCalls, 0);
  assertEquals(calls, 1);
  assertEquals(criticCalls, 0);
});

Deno.test("runCoachChat reads JSON from a visible text block after Sonnet 5 thinking", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      const visible = validClaudeCard() as {
        content: Array<{ text: string }>;
      };
      return Promise.resolve({
        stop_reason: "end_turn",
        content: [
          { type: "thinking", thinking: "hidden reasoning" },
          { type: "text", text: visible.content[0].text },
        ],
      });
    },
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "essential",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "coachAnswer",
  );
});

Deno.test("runCoachChat accepts a complete valid card even when stop_reason=max_tokens", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve({
        ...validClaudeCard(),
        stop_reason: "max_tokens",
      });
    },
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "essential",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).costDeducted,
    1,
  );
});

Deno.test("runCoachChat rejects a truncated max_tokens response without deducting", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve({
        stop_reason: "max_tokens",
        content: [{ type: "text", text: '{"responseType":"coachAnswer"' }],
      });
    },
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "essential",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 0);
  assertEquals(
    (result.body.card as Record<string, unknown>).costDeducted,
    0,
  );
});

Deno.test("runCoachChat rejects a schema-shaped refusal without returning a card or deducting", async () => {
  const warnings: Array<{
    event: string;
    data: Record<string, unknown>;
  }> = [];
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve({
        ...validClaudeCard(),
        stop_reason: "refusal",
      });
    },
    onWarn: (event, data) => warnings.push({ event, data }),
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "essential",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 500);
  assertEquals(result.body.error, "refusal");
  assertEquals("card" in result.body, false);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 0);
  const invalid = warnings.find((log) =>
    log.event === "coach_chat_card_invalid"
  );
  assertEquals(invalid?.data.errorClass, "refusal");
  const failed = warnings.find((log) => log.event === "coach_chat_failed");
  assertEquals(failed?.data.errorClass, "refusal");
});

Deno.test("runCoachChat rejects a context-window partial response without deducting", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve({
        ...validClaudeCard(),
        stop_reason: "model_context_window_exceeded",
      });
    },
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "essential",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 500);
  assertEquals(result.body.error, "model_context_window_exceeded");
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("coach callClaudeAPI disables thinking only for Sonnet 5", async () => {
  const originalFetch = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = ((_input: Request | URL | string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(
      new Response(JSON.stringify({ content: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  }) as typeof fetch;

  try {
    await callClaudeAPI({
      model: "claude-sonnet-5",
      prompt: "test",
      maxTokens: 1200,
      timeoutMs: 1000,
      apiKey: "key",
    });
    await callClaudeAPI({
      model: "claude-haiku-4-5-20251001",
      prompt: "test",
      maxTokens: 1200,
      timeoutMs: 1000,
      apiKey: "key",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assertEquals(bodies[0].thinking, { type: "disabled" });
  assertEquals("thinking" in bodies[1], false);
});

// ---- Phase C：settleResult 結算縫（未注入＝舊路徑） ----

const settleInput = {
  userId: "u1",
  request,
  tier: "starter" as const,
  accountIsTest: false,
  apiKey: "key",
};

Deno.test("runCoachChat settles instead of deducting when settleResult injected", async () => {
  const harness = deps({
    settleResult: (args) => Promise.resolve({ charged: true, body: args.body }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(harness.settleCalls.length, 1);
  assertEquals(harness.settleCalls[0].charge, true);
  assertEquals(harness.settleCalls[0].bodyKeys, [
    "card",
    "generatedAt",
    "model",
    "provider",
    "sessionId",
  ]);
  assertEquals(harness.deductCalls, 0);
  assertEquals((result.body.card as Record<string, unknown>).costDeducted, 1);
});

Deno.test("runCoachChat returns ledger-authoritative body on settle replay", async () => {
  // F1：stale lease takeover 後晚到的 settle 拿到先入帳者的卡——
  // 回應必須逐 byte 等於 ledger result，本地生成丟棄。
  const ledgerBody = {
    card: {
      responseType: "coachAnswer",
      costDeducted: 1,
      headline: "先入帳者的卡",
    },
    sessionId: null,
    provider: "claude",
    model: "claude-sonnet-5",
    generatedAt: "2026-07-21T10:00:00.000Z",
  };
  const harness = deps({
    settleResult: () => Promise.resolve({ charged: false, body: ledgerBody }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 0);
  assertEquals(result.body, ledgerBody);
});

Deno.test("runCoachChat settles clarifyingQuestion with charge=false", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        responseType: "clarifyingQuestion",
        needsReflection: true,
        reflectionQuestion: "你想要的是安心感，還是想確認她的興趣？",
        rewriteDecision: null,
      })),
    settleResult: (args) =>
      Promise.resolve({ charged: false, body: args.body }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(harness.settleCalls.length, 1);
  assertEquals(harness.settleCalls[0].charge, false);
  assertEquals(harness.deductCalls, 0);
  assertEquals((result.body.card as Record<string, unknown>).costDeducted, 0);
});

Deno.test("runCoachChat settles test account with charge=false", async () => {
  const harness = deps({
    settleResult: (args) =>
      Promise.resolve({ charged: false, body: args.body }),
  });
  const result = await runCoachChat(
    { ...settleInput, accountIsTest: true },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.settleCalls.length, 1);
  assertEquals(harness.settleCalls[0].charge, false);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat settles no-charge fallback card with charge=false", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
    settleResult: (args) =>
      Promise.resolve({ charged: false, body: args.body }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(harness.settleCalls.length, 1);
  assertEquals(harness.settleCalls[0].charge, false);
  assertEquals(harness.deductCalls, 0);
  assertEquals((result.body.card as Record<string, unknown>).costDeducted, 0);
});

Deno.test("runCoachChat never settles nor deducts when Claude call fails", async () => {
  const harness = deps({
    callClaude: () => Promise.reject(new Error("upstream down")),
    settleResult: (args) => Promise.resolve({ charged: true, body: args.body }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 500);
  assertEquals(harness.settleCalls.length, 0);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat maps settle quota error to deduct-time 429 shape", async () => {
  const harness = deps({
    settleResult: () =>
      Promise.reject(
        new CoachChatQuotaExceededError("monthly_limit_exceeded", 200, 200),
      ),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 429);
  assertEquals(result.body, {
    error: "Monthly limit exceeded",
    message: "本月額度已用完，升級方案可取得更多分析與教練額度。",
    quotaNeeded: 1,
    used: 200,
    limit: 200,
  });
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat keeps legacy deduct path when settleResult absent", async () => {
  const harness = deps({});
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(harness.settleCalls.length, 0);
  assertEquals(harness.deductCalls, 1);
  assertEquals((result.body.card as Record<string, unknown>).costDeducted, 1);
});

// ── 語言守門（2026-08-31「欸你today過得怎樣」案）────────────────────────

Deno.test("runCoachChat retries a suggestedLine with unsourced English", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "欸妳today過得怎樣，有沒有什麼好笑的事？"
          : "欸妳今天過得怎樣，有沒有什麼好笑的事？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, forceAnswer: true },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).suggestedLine,
    "欸妳今天過得怎樣，有沒有什麼好笑的事？",
  );
  assertEquals(prompts[1].includes("沒有來源支持的英文詞"), true);
});

Deno.test("runCoachChat rejects unsourced English in explanation fields too", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        answer: calls === 1
          ? "她的 vibe 還不錯，接住她的話題就好，不用急著證明自己。"
          : "她的氛圍還不錯，接住她的話題就好，不用急著證明自己。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, forceAnswer: true },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat accepts whitelisted brand names without retry", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "要不要改用 LINE 聊？打字比較方便。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, forceAnswer: true },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat accepts English words present in user-authored source", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "F1 看完要不要順便去吃點東西？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        recentMessages: [{ sender: "partner", text: "我週日要看 F1 決賽" }],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat does not treat prior coach output as English source", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "欸妳today過得怎樣？"
          : "欸妳今天過得怎樣？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        activeSessionTurns: [
          {
            role: "coach",
            kind: "answer",
            content: "當時建議這樣說：欸妳today過得怎樣？",
          },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat allows an English suggestedLine when user explicitly asks", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "Hey, how was your day?",
        answer: "開場先輕鬆問候就好，不用急著寫長句，先讓她好接話。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "幫我用英文回她，輕鬆一點",
        forceAnswer: true,
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat falls back without deducting when English persists every attempt", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "欸妳today過得怎樣？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, forceAnswer: true },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 0);
  // language_drift 可能污染任何可見欄位，剝句治不了——維持整卡 fallback。
  assertEquals(
    (result.body.card as Record<string, unknown>).costDeducted,
    0,
  );
  assertEquals(harness.events.includes("coach_chat_fallback_used"), true);
});

// ── 全域首輪固定決策閘門（2026-08-31 決策分岔案）──────────────────────

const globalFirstRoundRequest: CoachChatRequest = {
  conversationId: "global:me",
  userQuestion: "不知道怎麼開啟話題，給我一點方向？",
  activeSessionTurns: [],
  forceAnswer: false,
  recentMessages: [],
  dataQualityFlagged: false,
  scope: { type: "global" },
};

function firstRoundClarificationCard() {
  return validClaudeCard({
    responseType: "clarifyingQuestion",
    mode: "clarifyIntent",
    headline: "先弄清楚你的處境",
    answer: "我先接住你：先知道你現在的局面，建議才不會空泛。",
    userTruth: null,
    userState: "你想要方向，但還沒說目前是哪種局面。",
    nextStep: "先選一個最接近的狀況。",
    suggestedLine: null,
    rewriteDecision: null,
    rewriteReason: null,
    boundaryReminder: "補充釐清不扣額度；正式建議才扣 1 則。",
    needsReflection: true,
    reflectionQuestion: "這是全新對象、斷掉想重接，還是正在聊但沒話題？",
    costDeducted: 0,
  });
}

Deno.test("runCoachChat forces clarification on a contextless global first round", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(
        calls === 1 ? validClaudeCard() : firstRoundClarificationCard(),
      );
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: globalFirstRoundRequest,
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 0);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.responseType, "clarifyingQuestion");
  assertEquals(card.costDeducted, 0);
  assertEquals(
    prompts[0].includes('必須輸出 responseType="clarifyingQuestion"'),
    true,
  );
  assertEquals(prompts[1].includes("上一次輸出違反首輪規則"), true);
});

Deno.test("runCoachChat accepts a first-attempt clarification on gated first round", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(firstRoundClarificationCard());
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: globalFirstRoundRequest,
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 0);
});

Deno.test("runCoachChat forceAnswer bypasses the first-round gate", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard());
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...globalFirstRoundRequest, forceAnswer: true },
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "coachAnswer",
  );
});

Deno.test("runCoachChat allows a direct answer once the global session has context", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard());
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...globalFirstRoundRequest,
        activeSessionTurns: [
          {
            role: "coach",
            kind: "clarification",
            content: "這是全新對象、斷掉想重接，還是正在聊但沒話題？",
          },
          { role: "user", kind: "supplement", content: "全新對象，還沒開過口" },
        ],
      },
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat falls back to a free situation question when gate rejects every attempt", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard());
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: globalFirstRoundRequest,
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 0);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.responseType, "clarifyingQuestion");
  assertEquals(card.costDeducted, 0);
  assertEquals(
    card.reflectionQuestion,
    "這是全新對象、聊到一半斷掉想重新接上，還是正在聊但沒話題？",
  );
});

// ── R1 審查修正的回歸鎖（2026-08-31 Codex 獨立審查）────────────────────

Deno.test("runCoachChat keeps explanation fields Chinese even in English mode", async () => {
  // P1-3：英文建議句不得替解釋欄位背書——answer 整句英文必須重試。
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "Hey, how was your day?",
        answer: calls === 1
          ? "Just say hey, how was your day, and keep it light."
          : "開場先輕鬆問候就好，不用急著寫長句。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "幫我用英文回她，輕鬆一點",
        forceAnswer: true,
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat does not treat AI-derived partner traits as English source", async () => {
  // traits 來自 AI 分析快照，不是使用者親手寫的——不得背書。
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "妳這麼 chill，週末要不要出來？"
          : "妳這麼隨性，週末要不要出來？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        partnerHint: { name: "小美", traits: ["chill", "愛旅行"] },
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat keeps an English request alive across clarification turns", async () => {
  // R2 審查：首輪英文要求被釐清閘門攔下後，補充回合不得遺失該要求。
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "Hey, how was your day?",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        userQuestion: "全新對象，還沒開過口",
        activeSessionTurns: [
          {
            role: "user",
            kind: "question",
            content: "幫我用英文回她，輕鬆一點",
          },
          {
            role: "coach",
            kind: "clarification",
            content: "這是全新對象、斷掉想重接，還是正在聊但沒話題？",
          },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("runCoachChat guards rewriteReason through the full pipeline", async () => {
  // R2 審查：證明 VISIBLE_FIELDS 迭代真的蓋到非核心欄位。
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        rewriteReason: calls === 1
          ? "保留你的 tone，只收穩語氣。"
          : "保留你的語氣，只收穩節奏。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, forceAnswer: true },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
});

// ── Batch A golden regression（2026-08-31 截圖病灶）────────────────────
// 對應 docs/plans/2026-08-31-coach-knowledge-integration-verified-plan.md：
// 驗 invariants（守門行為），不驗 exact sentence。確定性守門可鎖的病灶＝
// G-01（partner 零證據）、G-02（自貶）、G-04/G-05（placeholder）、
// G-07（無限配合／同卡矛盾）；G-03（空鉤子）與 G-06（實體無來源）不是
// Batch A 確定性守門的範圍，只有 prompt 層規則，留給 Batch B/D
//（semantic critic 與 evidence grounding）——不在此宣稱已擋。

const partnerFirstRoundRequest: CoachChatRequest = {
  conversationId: "partner:p1",
  partnerId: "p1",
  userQuestion: "對方回得很短，我該怎麼判斷？",
  activeSessionTurns: [],
  forceAnswer: false,
  recentMessages: [],
  dataQualityFlagged: false,
  partnerHint: { name: "Sydney", traits: ["活潑"] },
  scope: { type: "partner", partnerId: "p1" },
};

function partnerFirstRoundClarificationCard() {
  return validClaudeCard({
    responseType: "clarifyingQuestion",
    mode: "clarifyIntent",
    headline: "先讓我看到你們的對話",
    answer: "我現在看不到你和她的實際對話，先幫我補上內容。",
    userTruth: null,
    userState: "你想要個案建議，但教練還沒看到任何實際對話。",
    nextStep: "切到對話視窗，或貼上她最近幾則原話。",
    suggestedLine: null,
    rewriteDecision: null,
    rewriteReason: null,
    boundaryReminder: "補充釐清不扣額度；正式建議才扣 1 則。",
    needsReflection: true,
    reflectionQuestion:
      "要切到對話視窗、貼她最近三五則原話，還是先聽通用原則？",
    costDeducted: 0,
  });
}

Deno.test("Batch A G-01: partner 首輪零證據強制免費釐清", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(
        calls === 1 ? validClaudeCard() : partnerFirstRoundClarificationCard(),
      );
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: partnerFirstRoundRequest,
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 0);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.responseType, "clarifyingQuestion");
  assertEquals(card.costDeducted, 0);
  assertEquals(prompts[0].includes("看不到任何和她的實際對話"), true);
});

Deno.test("Batch A G-01b: partner 首輪 forceAnswer 逃生門保留", async () => {
  const harness = deps({});
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...partnerFirstRoundRequest, forceAnswer: true },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "coachAnswer",
  );
});

Deno.test("Batch A G-01c: partner 首輪全滅時 fallback 是引導補證據的免費釐清卡", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: partnerFirstRoundRequest,
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 0);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.responseType, "clarifyingQuestion");
  assertEquals(card.costDeducted, 0);
  assertEquals(
    String(card.reflectionQuestion).includes("對話視窗"),
    true,
  );
});

Deno.test("Batch A G-04/G-05: placeholder 建議句擋下並在重試後修好", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "欸我週末想去吃你之前提到的（店名），要不要一起？"
          : "被妳發現了，我會在飲料櫃前思考人生。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
  assertEquals(prompts[1].includes("模板佔位符"), true);
});

Deno.test("Batch A G-04b: placeholder 三連敗改剝句、答案保留、不扣費", async () => {
  const variants = [
    "你這張照片背景看起來像在＿＿，那是你自己找的嗎？",
    "看你這張照片是在ＯＯ拍的嗎？",
    "週六去 [地點] 走走？",
  ];
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      const line = variants[calls] ?? variants[0];
      calls++;
      return Promise.resolve(validClaudeCard({ suggestedLine: line }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 0);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, null);
  assertEquals(card.rewriteDecision, "do_not_send");
  assertEquals(card.costDeducted, 0);
  assertEquals(card.headline, "承認一半再反問");
  // B2：剝句路徑繞過 schema transform，messageDecision 必須被重推成
  // hold_off（不得殘留剝句前的 send）。
  assertEquals(card.messageDecision, "hold_off");
  assertEquals(harness.events.includes("coach_chat_line_stripped"), true);
});

Deno.test("Batch A G-02: 自貶求接住（可憐）擋下重試", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "改天真的要約一下，不然我自己去吃會很可憐哈哈"
          : "那家我也想吃很久了，這禮拜六下午一起去？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
  assertEquals(prompts[1].includes("自貶求接住"), true);
});

Deno.test("Batch A G-07a: 無限配合（時間我可以配合你）擋下", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "欸我週末想去吃那家，時間我可以配合你"
          : "我週六下午有空，妳要不要一起去吃那家？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("Batch A: 來源出現過的詞不算 Beta（都可以有來源支持）", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        suggestedLine: "妳說週六週日都可以，那我們約週六下午吧",
      })),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        recentMessages: [{ sender: "partner", text: "我週六週日都可以喔" }],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    (result.body.card as Record<string, unknown>).suggestedLine,
    "妳說週六週日都可以，那我們約週六下午吧",
  );
});

Deno.test("Batch A G-07b: 邊界說先別約、句子仍在邀＝同卡矛盾擋下", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard(
        calls === 1
          ? {
            suggestedLine: "欸那你到底要不要吃這家，我們就約這禮拜六？",
            boundaryReminder: "先別再約了，降低投入觀察她的下一步。",
          }
          : {
            suggestedLine: null,
            rewriteDecision: "do_not_send",
            rewriteReason: "她還沒接住前兩次邀約，先停一輪。",
            boundaryReminder: "先別再約了，降低投入觀察她的下一步。",
          },
      ));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(prompts[1].includes("自相矛盾"), true);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, null);
});

Deno.test("Batch A: 條件式邊界提醒（如果她…）不算矛盾", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        suggestedLine: "這禮拜六下午一起去吃那家？",
        boundaryReminder:
          "如果她給模糊回應或不給替代時間，先別追問，降低投入。",
      })),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("Batch A: 建議句超過一個問號擋下", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "看你這張照片是在哪拍的？自己去的還是跟朋友？"
          : "看你這張照片的地方感覺很不錯，是自己找到的嗎？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("Batch A: fallback 不再產罐頭救場句", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...request, forceAnswer: true },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.responseType, "coachAnswer");
  assertEquals(card.suggestedLine, null);
  assertEquals(card.rewriteDecision, "do_not_send");
  assertEquals(card.costDeducted, 0);
  assertEquals(String(card.answer).includes("小問題"), false);
});

Deno.test("Batch A: fallback 保留使用者自己的短草稿", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        rawReplyDraft: "哈哈好啊，那就週六",
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, "哈哈好啊，那就週六");
  assertEquals(card.rewriteDecision, "light_edit");
  assertEquals(card.costDeducted, 0);
});

Deno.test("Batch A R2修正: fallback 草稿含 placeholder/多問句不得進複製卡", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        rawReplyDraft: "週六去（店名）吃？",
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, null);
  assertEquals(card.rewriteDecision, "do_not_send");
  assertEquals(card.costDeducted, 0);
});

Deno.test("Batch A R2修正: 無「約」字邀約句型（週六要不要吃飯）也算矛盾", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard(
        calls === 1
          ? {
            suggestedLine: "那週六要不要吃飯？",
            boundaryReminder: "先別再約了，降低投入觀察她的下一步。",
          }
          : {
            suggestedLine: null,
            rewriteDecision: "do_not_send",
            rewriteReason: "先停一輪。",
            boundaryReminder: "先別再約了，降低投入觀察她的下一步。",
          },
      ));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 2);
});

Deno.test("Batch A R2修正: 英文 COOL/BOOK 的 OO 不是 placeholder", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        suggestedLine: "妳說的那本 BOOK 我也覺得超 COOL，改天借我看",
      })),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        recentMessages: [
          { sender: "partner", text: "我最近在看一本 BOOK 超 COOL" },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("Batch A R2修正: fallback 草稿含多個問句也不得進複製卡", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        forceAnswer: true,
        rawReplyDraft: "週六有空嗎？還是週日？",
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, null);
  assertEquals(card.rewriteDecision, "do_not_send");
  assertEquals(card.costDeducted, 0);
});

// ── Batch B2（CoachAnswerV2）───────────────────────────────────────────────

Deno.test("B2: deriveEvidenceQuality 三態（deterministic，非模型自評）", () => {
  const nowMs = Date.parse("2026-08-31T12:00:00.000Z");
  // 零證據＝none（session turns 刻意不算證據）。
  assertEquals(
    deriveEvidenceQuality({
      ...request,
      recentMessages: [],
      activeSessionTurns: [
        { role: "user", kind: "question", content: "怎麼辦" },
      ],
    }, nowMs),
    "none",
  );
  // 只有二手材料（摘要/快照）＝stale_or_partial。
  assertEquals(
    deriveEvidenceQuality(
      { ...request, recentMessages: [], conversationSummary: "聊過爬山" },
      nowMs,
    ),
    "stale_or_partial",
  );
  // conversation scope 有逐字訊息＝fresh。
  assertEquals(deriveEvidenceQuality(request, nowMs), "fresh");
  // partner scope：7 天窗內 fresh、窗外或缺時間戳保守 stale。
  const partnerBase: typeof request = {
    ...request,
    scope: { type: "partner", partnerId: "p1" },
  };
  assertEquals(
    deriveEvidenceQuality({
      ...partnerBase,
      contextProvenance: {
        sourceConversationId: "c1",
        lastMessageAt: "2026-08-30T12:00:00.000Z",
      },
    }, nowMs),
    "fresh",
  );
  assertEquals(
    deriveEvidenceQuality({
      ...partnerBase,
      contextProvenance: {
        sourceConversationId: "c1",
        lastMessageAt: "2026-08-10T12:00:00.000Z",
      },
    }, nowMs),
    "stale_or_partial",
  );
  assertEquals(deriveEvidenceQuality(partnerBase, nowMs), "stale_or_partial");
});

Deno.test("B2: 成功卡帶 deterministic messageDecision 與 evidenceQuality", async () => {
  const harness = deps({
    callClaude: () => Promise.resolve(validClaudeCard()),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.messageDecision, "send");
  assertEquals(card.evidenceQuality, "fresh");
});

// ── Batch B3：兩次未承接 deterministic 禁再邀 ─────────────────────────────

const suppressedRequest: CoachChatRequest = {
  ...request,
  inviteHistory: [
    { summary: "週六要不要一起吃飯？", outcome: "noReply" },
    { summary: "想不想去喝咖啡", outcome: "cold" },
  ],
};

Deno.test("B3: 守門下模型再邀 → retry 改低壓句成功、照常扣費", async () => {
  let calls = 0;
  const prompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      calls++;
      prompts.push(args.prompt);
      return Promise.resolve(validClaudeCard({
        suggestedLine: calls === 1
          ? "那週日要不要一起去看展？"
          : "妳先忙，忙完丟個貼圖給我就好。",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: suppressedRequest,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 2);
  // 第一回合 prompt 就有守門段（不是 retry 才學乖）；retry prompt 帶專屬指令。
  assertEquals(prompts[0].includes("邀約守門"), true);
  assertEquals(prompts[1].includes("本輪禁止再邀"), true);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, "妳先忙，忙完丟個貼圖給我就好。");
  assertEquals(card.costDeducted, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("B3: 守門三連敗 → 剝句不砍卡、messageDecision=hold_off、不扣費", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(validClaudeCard({
        suggestedLine: "改天要不要一起去吃那家新開的？",
      }));
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: suppressedRequest,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(calls, 3);
  assertEquals(harness.deductCalls, 0);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, null);
  assertEquals(card.rewriteDecision, "do_not_send");
  assertEquals(card.messageDecision, "hold_off");
  assertEquals(card.costDeducted, 0);
  assertEquals(harness.events.includes("coach_chat_line_stripped"), true);
});

Deno.test("B3: 未觸發守門（最近一次邀約 engaged）→ 邀約句照常放行", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        suggestedLine: "那週六下午一起去？",
      })),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: {
        ...request,
        inviteHistory: [
          { summary: "週六要不要一起吃飯？", outcome: "noReply" },
          { summary: "想不想去喝咖啡", outcome: "engaged" },
        ],
      },
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.suggestedLine, "那週六下午一起去？");
  assertEquals(card.costDeducted, 1);
});

// ── Batch D：第二層 semantic critic ────────────────────────────────────────

Deno.test("D: model supplied cost 0 cannot bypass critic on a coach answer", async () => {
  let criticCalls = 0;
  const harness = deps({
    callClaude: () => Promise.resolve(validClaudeCard({ costDeducted: 0 })),
    callSemanticCritic: () => {
      criticCalls++;
      return Promise.resolve(semanticCriticVerdict());
    },
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(criticCalls, 1);
  assertEquals(card.costDeducted, 1);
  assertEquals(harness.deductCalls, 1);
});

Deno.test("D: semantic critic 拒兩次後通過，最多兩次 rewrite 且只扣一次", async () => {
  let generationCalls = 0;
  let criticCalls = 0;
  const generationPrompts: string[] = [];
  const harness = deps({
    callClaude: (args) => {
      generationCalls++;
      generationPrompts.push(args.prompt);
      return Promise.resolve(validClaudeCard());
    },
    callSemanticCritic: () => {
      criticCalls++;
      return Promise.resolve(
        criticCalls < 3
          ? semanticCriticVerdict("rewrite", ["generic_hook"])
          : semanticCriticVerdict(),
      );
    },
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  assertEquals(result.status, 200);
  assertEquals(generationCalls, 3);
  assertEquals(criticCalls, 3);
  assertEquals(harness.deductCalls, 1);
  assertEquals(
    generationPrompts.slice(1).every((prompt) =>
      prompt.includes("第二層語意審核要求重寫：generic_hook")
    ),
    true,
  );
});

Deno.test("D: semantic critic 三次拒絕時 fail closed，回 fallback 且不扣費", async () => {
  let generationCalls = 0;
  let criticCalls = 0;
  const harness = deps({
    callClaude: () => {
      generationCalls++;
      return Promise.resolve(validClaudeCard());
    },
    callSemanticCritic: () => {
      criticCalls++;
      return Promise.resolve(
        semanticCriticVerdict("rewrite", ["unsupported_fact"]),
      );
    },
  });

  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );

  const card = result.body.card as Record<string, unknown>;
  assertEquals(result.status, 200);
  assertEquals(generationCalls, 3);
  assertEquals(criticCalls, 3);
  assertEquals(card.costDeducted, 0);
  assertEquals(harness.deductCalls, 0);
  assertEquals(harness.events.includes("coach_chat_fallback_used"), true);
});

Deno.test("可見欄位過繁中正規化：这→這、只不變、証→證（2026-09-07 黑箱）", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({
          answer: "这只是想証明她有接話，不是只看誰先傳。",
          suggestedLine: "你上次說这週末想出門，只是還沒排？",
        }),
      ),
  });
  const result = await runCoachChat(
    {
      userId: "u1",
      request: { ...globalFirstRoundRequest, forceAnswer: true },
      tier: "free",
      accountIsTest: false,
      apiKey: "key",
    },
    harness.deps,
  );
  assertEquals(result.status, 200);
  const card = result.body.card as Record<string, unknown>;
  assertEquals(card.answer, "這只是想證明她有接話，不是只看誰先傳。");
  assertEquals(card.suggestedLine, "你上次說這週末想出門，只是還沒排？");
});

// 規格 PR-9：教練建議更新「關於我」。

Deno.test("normalizeAboutMeSuggestion keeps only field and key of a valid suggestion", () => {
  assertEquals(
    normalizeAboutMeSuggestion({
      field: "stuckPoint",
      key: "overExplains",
      reason: "你說每次都會解釋太多",
    }),
    { kind: "valid", suggestion: { field: "stuckPoint", key: "overExplains" } },
  );
  assertEquals(
    normalizeAboutMeSuggestion({
      field: "practiceGoal",
      key: "softInvite",
      reason: "你說想學會約她出來",
    }),
    { kind: "valid", suggestion: { field: "practiceGoal", key: "softInvite" } },
  );
});

Deno.test("normalizeAboutMeSuggestion treats null or a missing field as absent", () => {
  assertEquals(normalizeAboutMeSuggestion(null), { kind: "absent" });
  assertEquals(normalizeAboutMeSuggestion(undefined), { kind: "absent" });
});

Deno.test("normalizeAboutMeSuggestion rejects anything outside the fixed options", () => {
  const reason = "你自己說的";
  const invalid: unknown[] = [
    "overExplains",
    ["stuckPoint", "overExplains"],
    { field: "stuckPoint", key: "noSuchCode", reason },
    // 代碼要屬於那個欄位：目標的代碼不能當卡點。
    { field: "stuckPoint", key: "softInvite", reason },
    { field: "practiceGoal", key: "overExplains", reason },
    { field: "interactionStyle", key: "humorous", reason },
    { field: "topicSeed", key: "travel", reason },
    // 物件原型上的名字不是代碼。
    { field: "stuckPoint", key: "constructor", reason },
    { field: "stuckPoint", key: "__proto__", reason },
    { field: "stuckPoint", key: "toString", reason },
    // 只允許「加入」：多帶動作或其他欄位整個不收。
    { field: "stuckPoint", key: "overExplains", reason, action: "remove" },
    { field: "stuckPoint", key: "overExplains", reason, label: "自己寫的" },
    { field: "stuckPoint", key: "overExplains" },
    { field: "stuckPoint", key: "overExplains", reason: "   " },
    { field: "stuckPoint", key: "overExplains", reason: 1 },
    { field: "stuckPoint", key: "overExplains", reason: "字".repeat(41) },
  ];
  for (const raw of invalid) {
    assertEquals(
      normalizeAboutMeSuggestion(raw),
      { kind: "invalid" },
      JSON.stringify(raw),
    );
  }
  assertEquals(
    normalizeAboutMeSuggestion({
      field: "stuckPoint",
      key: "overExplains",
      reason: "字".repeat(40),
    }).kind,
    "valid",
  );
});

const overExplainsSuggestion = {
  field: "stuckPoint",
  key: "overExplains",
  reason: "你說自己每次都解釋太多",
};

Deno.test("runCoachChat returns a valid about-me suggestion beside the card, never inside it", async () => {
  const infoData: Array<{ event: string; data: Record<string, unknown> }> = [];
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({ aboutMeSuggestion: overExplainsSuggestion }),
      ),
    onInfo: (event, data) => infoData.push({ event, data }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(result.body.aboutMeSuggestion, {
    field: "stuckPoint",
    key: "overExplains",
  });
  assertEquals(
    "aboutMeSuggestion" in (result.body.card as Record<string, unknown>),
    false,
  );
  // log 只記欄位與代碼，不記 reason。
  const logged = infoData.find((entry) =>
    entry.event === "coach_chat_about_me_suggested"
  );
  assertEquals(logged?.data, {
    tier: "starter",
    field: "stuckPoint",
    key: "overExplains",
  });
});

Deno.test("runCoachChat keeps the about-me suggestion for test accounts", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({ aboutMeSuggestion: overExplainsSuggestion }),
      ),
  });
  const result = await runCoachChat(
    { ...settleInput, accountIsTest: true },
    harness.deps,
  );
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 0);
  assertEquals(result.body.aboutMeSuggestion, {
    field: "stuckPoint",
    key: "overExplains",
  });
});

Deno.test("runCoachChat drops an invalid about-me suggestion without failing the card", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({
          aboutMeSuggestion: {
            field: "stuckPoint",
            key: "noSuchCode",
            reason: "你自己說的",
          },
        }),
      ),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(harness.deductCalls, 1);
  assertEquals("aboutMeSuggestion" in result.body, false);
  assertEquals(
    (result.body.card as Record<string, unknown>).headline,
    "承認一半再反問",
  );
  assertEquals(
    harness.events.includes("coach_chat_about_me_suggestion_invalid"),
    true,
  );
  assertEquals(harness.events.includes("coach_chat_about_me_suggested"), false);
});

Deno.test("runCoachChat never attaches an about-me suggestion to a clarifying question", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        responseType: "clarifyingQuestion",
        needsReflection: true,
        reflectionQuestion: "你想要的是安心感，還是想確認她的興趣？",
        rewriteDecision: null,
        aboutMeSuggestion: overExplainsSuggestion,
      })),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(
    (result.body.card as Record<string, unknown>).responseType,
    "clarifyingQuestion",
  );
  assertEquals("aboutMeSuggestion" in result.body, false);
});

Deno.test("runCoachChat never attaches an about-me suggestion to a stripped or fallback card", async () => {
  const stripped = deps({
    callClaude: () =>
      Promise.resolve(validClaudeCard({
        suggestedLine: "這陣子妳真的很會裝欸？",
        aboutMeSuggestion: overExplainsSuggestion,
      })),
  });
  const strippedResult = await runCoachChat(
    {
      ...settleInput,
      request: {
        ...request,
        userQuestion: "直接給一句，不要逼她解釋。",
        forceAnswer: true,
        recentMessages: [{ sender: "partner", text: "還好啦哈哈" }],
      },
    },
    stripped.deps,
  );
  assertEquals(strippedResult.status, 200);
  assertEquals(stripped.events.includes("coach_chat_line_stripped"), true);
  assertEquals("aboutMeSuggestion" in strippedResult.body, false);

  const fallback = deps({
    callClaude: () => Promise.resolve(malformedClaudeCard()),
  });
  const fallbackResult = await runCoachChat(settleInput, fallback.deps);
  assertEquals(fallbackResult.status, 200);
  assertEquals(fallback.events.includes("coach_chat_fallback_used"), true);
  assertEquals("aboutMeSuggestion" in fallbackResult.body, false);
});

Deno.test("runCoachChat keeps the about-me suggestion out of the ledger and attaches it only to its own settled body", async () => {
  let settledBody: Record<string, unknown> | null = null;
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({ aboutMeSuggestion: overExplainsSuggestion }),
      ),
    settleResult: (args) => {
      settledBody = args.body;
      // 帳本回的是 jsonb 來回後的副本，不是同一個物件。
      return Promise.resolve({
        charged: true,
        body: JSON.parse(JSON.stringify(args.body)),
      });
    },
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(harness.settleCalls[0].bodyKeys, [
    "card",
    "generatedAt",
    "model",
    "provider",
    "sessionId",
  ]);
  assertEquals(
    "aboutMeSuggestion" in
      ((settledBody as Record<string, unknown> | null)?.card as Record<
        string,
        unknown
      >),
    false,
  );
  assertEquals(result.body.aboutMeSuggestion, {
    field: "stuckPoint",
    key: "overExplains",
  });
});

Deno.test("runCoachChat does not attach a local about-me suggestion to another request's settled card", async () => {
  const ledgerBody = {
    card: {
      responseType: "coachAnswer",
      costDeducted: 1,
      headline: "先入帳者的卡",
    },
    sessionId: null,
    provider: "claude",
    model: "claude-sonnet-5",
    generatedAt: "2026-07-21T10:00:00.000Z",
  };
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({ aboutMeSuggestion: overExplainsSuggestion }),
      ),
    settleResult: () => Promise.resolve({ charged: false, body: ledgerBody }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(result.body, ledgerBody);
  assertEquals(harness.events.includes("coach_chat_about_me_suggested"), false);
});

// PR-9 主審 1 P2：只比時間戳不夠，兩個 worker 可能在同一毫秒組出不同的卡。
Deno.test("runCoachChat does not attach the suggestion to another card settled with the same timestamp", async () => {
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({ aboutMeSuggestion: overExplainsSuggestion }),
      ),
    settleResult: (args) =>
      Promise.resolve({
        charged: false,
        body: {
          ...args.body,
          card: {
            ...(args.body.card as Record<string, unknown>),
            headline: "先入帳者的卡",
          },
        },
      }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(
    (result.body.card as Record<string, unknown>).headline,
    "先入帳者的卡",
  );
  assertEquals("aboutMeSuggestion" in result.body, false);
  assertEquals(harness.events.includes("coach_chat_about_me_suggested"), false);
});

Deno.test("runCoachChat still treats its own result as fresh when the ledger reorders keys", async () => {
  const reorder = (value: unknown): unknown => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .reverse();
    return Object.fromEntries(
      entries.map(([key, inner]) => [key, reorder(inner)]),
    );
  };
  const harness = deps({
    callClaude: () =>
      Promise.resolve(
        validClaudeCard({ aboutMeSuggestion: overExplainsSuggestion }),
      ),
    settleResult: (args) =>
      Promise.resolve({
        charged: true,
        body: reorder(args.body) as Record<string, unknown>,
      }),
  });
  const result = await runCoachChat(settleInput, harness.deps);
  assertEquals(result.status, 200);
  assertEquals(result.body.aboutMeSuggestion, {
    field: "stuckPoint",
    key: "overExplains",
  });
});

// 成本記帳：模型每成功回一次就記一次（重試各算一次），記帳壞掉不影響生成。
Deno.test("runCoachChat reports usage once per model reply, including a rejected attempt", async () => {
  let calls = 0;
  const harness = deps({
    callClaude: () => {
      calls++;
      return Promise.resolve(
        calls === 1 ? malformedClaudeCard() : validClaudeCard(),
      );
    },
  });
  const recorded: Array<{ model: string; latencyMs: number }> = [];
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    {
      ...harness.deps,
      recordUsage: ({ model, latencyMs }) =>
        recorded.push({ model, latencyMs }),
    },
  );
  assertEquals(result.status, 200);
  assertEquals(recorded, [
    { model: "claude-sonnet-5", latencyMs: 0 },
    { model: "claude-sonnet-5", latencyMs: 0 },
  ]);
});

Deno.test("runCoachChat does not report usage when the model call fails, and survives a throwing recorder", async () => {
  let recordedOnFailure = 0;
  const failing = deps({
    callClaude: () => Promise.reject(new Error("timeout: claude api")),
  });
  const failed = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    { ...failing.deps, recordUsage: () => void recordedOnFailure++ },
  );
  assertEquals(failed.status, 500);
  assertEquals(recordedOnFailure, 0);

  const ok = deps({});
  const result = await runCoachChat(
    {
      userId: "u1",
      request,
      tier: "starter",
      accountIsTest: false,
      apiKey: "key",
    },
    {
      ...ok.deps,
      recordUsage: () => {
        throw new Error("ledger down");
      },
    },
  );
  assertEquals(result.status, 200);
  assertEquals(ok.deductCalls, 1);
});
