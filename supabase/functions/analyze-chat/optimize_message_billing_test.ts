import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  buildOptimizeMessageLedgerResult,
  classifyOptimizeMessageReplayPreflight,
  computeGuideV3RefineInputHash,
  computeOptimizeMessageInputHash,
  GUIDE_V3_REFINE_HASH_VERSION,
  hasUsableOptimizedMessage,
  hydrateOptimizeMessageReplayResult,
  isOptimizeDraftUnreadable,
  isValidOptimizeMessageRequestId,
  OPTIMIZE_MESSAGE_COST,
  optimizeMessageReplayCutoffIso,
  type OptimizeMessageRpc,
  settleOptimizeMessageRequest,
} from "./optimize_message_billing.ts";
import { findClientShapeViolations } from "./client_shape_validator.ts";

const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174000";

Deno.test("optimize-message fixed policy is exactly one message", () => {
  assertEquals(OPTIMIZE_MESSAGE_COST, 1);
});

Deno.test("optimize-message replay cutoff is exactly seven days", () => {
  assertEquals(
    optimizeMessageReplayCutoffIso(new Date("2026-07-16T12:00:00.000Z")),
    "2026-07-09T12:00:00.000Z",
  );
});

Deno.test("optimize-message request id accepts only canonical UUID", () => {
  assert(isValidOptimizeMessageRequestId(REQUEST_ID));
  assertFalse(isValidOptimizeMessageRequestId(undefined));
  assertFalse(isValidOptimizeMessageRequestId("not-a-uuid"));
  assertFalse(isValidOptimizeMessageRequestId(` ${REQUEST_ID}`));
});

Deno.test("optimize-message hash binds draft, context, and messages", async () => {
  const base = {
    messages: [{ isFromMe: false, content: "嗨" }],
    userDraft: "想約妳喝咖啡",
    conversationSummary: "剛認識",
  };
  const first = await computeOptimizeMessageInputHash(base);
  const same = await computeOptimizeMessageInputHash(base);
  const changedDraft = await computeOptimizeMessageInputHash({
    ...base,
    userDraft: "想約妳吃飯",
  });
  const changedContext = await computeOptimizeMessageInputHash({
    ...base,
    conversationSummary: "已聊一個月",
  });

  assertEquals(first, same);
  assertEquals(first.length, 64);
  assert(first !== changedDraft);
  assert(first !== changedContext);
});

// 這兩條金值是 2026-07-29 加入 refineInstruction 之前跑出來的實際值。
// 沒帶指令的請求，input hash 必須與當天 byte-identical，否則部署當下 7 天窗內
// 所有未結算的 pending 都會變成 OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH，
// 使用者拿不回已經付過錢的結果。shape 測試擋不住正規化行為被改動，所以這裡
// 鎖的是寫死的 64 位十六進位值。
const LEGACY_GOLDEN_FULL_INPUT = {
  messages: [
    { isFromMe: false, content: "嗨，週末有空嗎？" },
    { isFromMe: true, content: "看情況欸" },
  ],
  userDraft: "要不要一起去看展",
  sessionContext: {
    meetingContext: "交友軟體",
    duration: "兩週",
    goal: "約出來",
  },
  conversationSummary: "剛認識兩週",
  partnerSummary: "喜歡藝術",
  effectiveStyleContext: "幽默但不油",
  knownContactName: "小美",
  forceModel: "sonnet",
};
const LEGACY_GOLDEN_FULL_HASH =
  "66d9503058876cad226f63c85e5ea9b4684993d3672c9858202d0a2c06202116";

const LEGACY_GOLDEN_MINIMAL_INPUT = {
  messages: [{ isFromMe: false, content: "嗨" }],
  userDraft: "想約妳喝咖啡",
};
const LEGACY_GOLDEN_MINIMAL_HASH =
  "674b89adabece76464345f7ba2c335d6aa4db77e8ae438e28d607e845500f2b6";

Deno.test("沒有指令的請求 hash 與 2026-07-28 完全相同", async () => {
  assertEquals(
    await computeOptimizeMessageInputHash(LEGACY_GOLDEN_FULL_INPUT),
    LEGACY_GOLDEN_FULL_HASH,
  );
  assertEquals(
    await computeOptimizeMessageInputHash(LEGACY_GOLDEN_MINIMAL_INPUT),
    LEGACY_GOLDEN_MINIMAL_HASH,
  );
});

Deno.test("微調指令進 hash，空白指令等同沒帶", async () => {
  const withInstruction = await computeOptimizeMessageInputHash({
    ...LEGACY_GOLDEN_FULL_INPUT,
    refineInstruction: "再幽默一點",
  });
  const sameInstruction = await computeOptimizeMessageInputHash({
    ...LEGACY_GOLDEN_FULL_INPUT,
    refineInstruction: "  再幽默一點  ",
  });
  const otherInstruction = await computeOptimizeMessageInputHash({
    ...LEGACY_GOLDEN_FULL_INPUT,
    refineInstruction: "再短一點",
  });

  assertEquals(withInstruction, sameInstruction);
  assert(withInstruction !== LEGACY_GOLDEN_FULL_HASH);
  assert(withInstruction !== otherInstruction);

  // 空字串／純空白／null／undefined 一律不得改變舊請求的 hash。
  for (const blank of ["", "   ", null, undefined]) {
    assertEquals(
      await computeOptimizeMessageInputHash({
        ...LEGACY_GOLDEN_FULL_INPUT,
        refineInstruction: blank,
      }),
      LEGACY_GOLDEN_FULL_HASH,
    );
  }
});

Deno.test("舊 client 的未結算 pending 在新版 server 仍命中 replay", async () => {
  // 舊 client 送出時，server 以 8 元素算出 input hash 寫進帳本。
  const storedRow = {
    input_hash: LEGACY_GOLDEN_FULL_HASH,
    result_json: { optimizedMessage: { optimized: "要不要一起去看展？" } },
  };

  // 新版 server 收到同一筆（沒帶指令的）重送請求。
  const recomputed = await computeOptimizeMessageInputHash(
    LEGACY_GOLDEN_FULL_INPUT,
  );

  assertEquals(
    classifyOptimizeMessageReplayPreflight(storedRow, recomputed),
    { kind: "replay", result: storedRow.result_json },
  );
});

// 2026-10-18 任務卡的再調上線前、帶指令的微調實際算出的值。
const REFINE_GOLDEN_HASH =
  "cb767ed559fcf30d955387dfbe15e53ae06a407fbb51c09d6a119355f2816826";

Deno.test("任務卡規格不進伺服器 hash：帶不帶 guideV3Card 都是上線前那一顆", async () => {
  // 主審第 2 輪：新舊 Edge 對同一次請求要算出同一個 hash，兩個方向的重試才都能
  // replay；不同卡片規格不會共用 requestId，靠的是 App 的 fingerprint。
  const refine = {
    ...LEGACY_GOLDEN_FULL_INPUT,
    refineInstruction: "再幽默一點",
  };
  const withCard = {
    ...refine,
    guideV3Card: { task: "push", voice: "default", method: "reaction" },
  };
  assertEquals(
    await computeOptimizeMessageInputHash(refine),
    REFINE_GOLDEN_HASH,
  );
  assertEquals(
    await computeOptimizeMessageInputHash(withCard),
    REFINE_GOLDEN_HASH,
  );
  const polishWithCard = {
    ...LEGACY_GOLDEN_FULL_INPUT,
    guideV3Card: { task: "push", voice: "default", method: "reaction" },
  };
  assertEquals(
    await computeOptimizeMessageInputHash(polishWithCard),
    LEGACY_GOLDEN_FULL_HASH,
  );
});

const GUIDE_V3_REFINE_INPUT = {
  ...LEGACY_GOLDEN_FULL_INPUT,
  rawRefineInstruction: "先不約",
  refineAnchorText: "週六一起去看展\n我來買票",
  request: {
    card: {
      task: "push",
      effectiveTask: "push",
      voice: "default",
      method: "reaction",
      direction: null,
      questionBudget: 0,
      questionCount: 1,
    },
    quick: "no_invite",
  },
} as const satisfies Parameters<typeof computeGuideV3RefineInputHash>[0];

Deno.test("任務卡專用雜湊（#128 規格 2.5）：值鎖住；跟同一份輸入的一般微調雜湊不同；一般雜湊一行不改", async () => {
  assertEquals(GUIDE_V3_REFINE_HASH_VERSION, "guide_v3_card_refine:2");
  const hash = await computeGuideV3RefineInputHash(GUIDE_V3_REFINE_INPUT);
  assertEquals(
    hash,
    "c0df72e4df0ffbbb56d856ca68ae6ab039d82611132ca9d6b9ae82d2010be5cf",
  );
  assertEquals(
    await computeGuideV3RefineInputHash(GUIDE_V3_REFINE_INPUT),
    hash,
  );
  const general = await computeOptimizeMessageInputHash({
    ...LEGACY_GOLDEN_FULL_INPUT,
    refineInstruction: "先不約",
  });
  assert(general !== hash);
  // 一般微調、潤飾照舊（上線前的值）。
  assertEquals(
    await computeOptimizeMessageInputHash({
      ...LEGACY_GOLDEN_FULL_INPUT,
      refineInstruction: "再幽默一點",
    }),
    REFINE_GOLDEN_HASH,
  );
  assertEquals(
    await computeOptimizeMessageInputHash(LEGACY_GOLDEN_FULL_INPUT),
    LEGACY_GOLDEN_FULL_HASH,
  );
});

Deno.test("任務卡專用雜湊：指令原始欄位（含前後空白）、錨點、卡片規格每一欄、quick 改了都是不同輸入", async () => {
  const base = await computeGuideV3RefineInputHash(GUIDE_V3_REFINE_INPUT);
  const card = GUIDE_V3_REFINE_INPUT.request.card;
  const variants: Parameters<typeof computeGuideV3RefineInputHash>[0][] = [
    { ...GUIDE_V3_REFINE_INPUT, rawRefineInstruction: " 先不約" },
    { ...GUIDE_V3_REFINE_INPUT, rawRefineInstruction: "先不約 " },
    { ...GUIDE_V3_REFINE_INPUT, refineAnchorText: null },
    { ...GUIDE_V3_REFINE_INPUT, refineAnchorText: "週六一起去看展" },
    { ...GUIDE_V3_REFINE_INPUT, userDraft: "要不要一起去看展？" },
    { ...GUIDE_V3_REFINE_INPUT, forceModel: null },
    ...([
      { task: "tension", effectiveTask: "tension" },
      { effectiveTask: "accept" },
      { voice: "his" },
      { method: "blank" },
      { direction: "ask_more" },
      { questionBudget: 1 },
      { questionCount: 0 },
    ] as const).map((change) => ({
      ...GUIDE_V3_REFINE_INPUT,
      request: {
        ...GUIDE_V3_REFINE_INPUT.request,
        card: { ...card, ...change },
      },
    })),
    // 同樣的字：按按鈕（帶代碼）跟自己打（沒帶代碼）是不同輸入。
    {
      ...GUIDE_V3_REFINE_INPUT,
      request: { ...GUIDE_V3_REFINE_INPUT.request, quick: null },
    },
    {
      ...GUIDE_V3_REFINE_INPUT,
      request: { ...GUIDE_V3_REFINE_INPUT.request, quick: "shorter" },
    },
  ];
  const seen = new Set([base]);
  for (const variant of variants) {
    const hash = await computeGuideV3RefineInputHash(variant);
    assert(!seen.has(hash), JSON.stringify(variant).slice(0, 200));
    seen.add(hash);
  }
});

Deno.test("optimize-message replay preflight returns cached result or mismatch", () => {
  const result = { optimizedMessage: { optimized: "要不要一起喝咖啡？" } };
  assertEquals(
    classifyOptimizeMessageReplayPreflight(null, "a".repeat(64)),
    { kind: "fresh" },
  );
  assertEquals(
    classifyOptimizeMessageReplayPreflight({
      input_hash: "b".repeat(64),
      result_json: result,
    }, "a".repeat(64)),
    { kind: "mismatch" },
  );
  assertEquals(
    classifyOptimizeMessageReplayPreflight({
      input_hash: "a".repeat(64),
      result_json: result,
    }, "a".repeat(64)),
    { kind: "replay", result },
  );
});

Deno.test("optimize-message unreadable draft is flagged only by unusable: true", () => {
  assert(isOptimizeDraftUnreadable({
    optimizedMessage: { optimized: "", reason: "", unusable: true },
  }));
  // 模型違規把說明塞進 optimized 也要攔得住——旗標優先於內容。
  assert(isOptimizeDraftUnreadable({
    optimizedMessage: { optimized: "看不懂這段草稿", unusable: true },
  }));
  assertFalse(isOptimizeDraftUnreadable({
    optimizedMessage: { optimized: "自然一點的句子", unusable: false },
  }));
  assertFalse(isOptimizeDraftUnreadable({
    optimizedMessage: { optimized: "自然一點的句子" },
  }));
  // 非布林 true 一律不算（"true"／1 都不觸發不扣費路徑）。
  assertFalse(isOptimizeDraftUnreadable({
    optimizedMessage: { optimized: "", unusable: "true" },
  }));
  assertFalse(isOptimizeDraftUnreadable({}));
});

Deno.test("optimize-message success requires a non-empty optimized sentence", () => {
  assert(hasUsableOptimizedMessage({
    optimizedMessage: { optimized: "自然一點的句子" },
  }));
  assertFalse(hasUsableOptimizedMessage({}));
  assertFalse(hasUsableOptimizedMessage({ optimizedMessage: {} }));
  assertFalse(hasUsableOptimizedMessage({
    optimizedMessage: { optimized: "   " },
  }));
});

Deno.test("optimize-message ledger strips original/context and replay rehydrates current hash-bound draft", () => {
  const ledger = buildOptimizeMessageLedgerResult({
    optimizedMessage: {
      original: "原始私密草稿",
      optimized: "要不要找天一起喝咖啡？",
      reason: "讓邀約更自然",
    },
    usage: { monthlyRemaining: 10 },
    conversationSummary: "不得持久化",
  });
  assertEquals(ledger, {
    optimizedMessage: {
      optimized: "要不要找天一起喝咖啡？",
      reason: "讓邀約更自然",
    },
  });
  assertEquals(
    hydrateOptimizeMessageReplayResult(ledger!, "原始私密草稿"),
    {
      optimizedMessage: {
        original: "原始私密草稿",
        optimized: "要不要找天一起喝咖啡？",
        reason: "讓邀約更自然",
      },
    },
  );
});

Deno.test("optimize-message rejects a result the Flutter client cannot parse", () => {
  const violations = findClientShapeViolations({
    optimizedMessage: {
      original: "要不要喝咖啡",
      optimized: "要不要找天一起喝咖啡？",
      reason: 123,
    },
  });
  assertEquals(violations.map((violation) => violation.path), [
    "optimizedMessage.reason",
  ]);
});

type RpcCall = { fn: string; params: Record<string, unknown> };

function rpcReturning(
  response: {
    data: unknown;
    error: { message?: string; code?: string } | null;
  },
  calls: RpcCall[] = [],
): OptimizeMessageRpc {
  return (fn, params) => {
    calls.push({ fn, params });
    return Promise.resolve(response);
  };
}

const result = {
  optimizedMessage: { optimized: "要不要一起喝咖啡？", reason: "更自然" },
};
const settleBase = {
  userId: "user-1",
  requestId: REQUEST_ID,
  inputHash: "a".repeat(64),
  result,
  monthlyLimit: 800,
  dailyLimit: 80,
  chargeQuota: true,
};

Deno.test("optimize-message settlement wires fixed atomic RPC", async () => {
  const calls: RpcCall[] = [];
  const settled = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({
      data: { charged: true, result, monthlyUsed: 11, dailyUsed: 3 },
      error: null,
    }, calls),
  });

  assertEquals(settled, {
    kind: "settled",
    charged: true,
    result,
    monthlyUsed: 11,
    dailyUsed: 3,
  });
  assertEquals(calls, [{
    fn: "settle_optimize_message_request",
    params: {
      p_user_id: "user-1",
      p_request_id: REQUEST_ID,
      p_input_hash: "a".repeat(64),
      p_result_json: result,
      p_monthly_limit: 800,
      p_daily_limit: 80,
      p_charge_quota: true,
    },
  }]);
});

Deno.test("optimize-message settlement reports dedup without a second charge", async () => {
  const settled = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({
      data: { charged: false, result, monthlyUsed: 11, dailyUsed: 3 },
      error: null,
    }),
  });
  assertEquals(settled, {
    kind: "settled",
    charged: false,
    result,
    monthlyUsed: 11,
    dailyUsed: 3,
  });
});

Deno.test("optimize-message settlement preserves test-account waiver", async () => {
  const calls: RpcCall[] = [];
  await settleOptimizeMessageRequest({
    ...settleBase,
    chargeQuota: false,
    rpc: rpcReturning({
      data: { charged: false, result, monthlyUsed: 0, dailyUsed: 0 },
      error: null,
    }, calls),
  });
  assertEquals(calls[0].params.p_charge_quota, false);
});

Deno.test("optimize-message settlement maps monthly and daily 429 races", async () => {
  for (
    const [message, reason] of [
      ["P0001: QUOTA_EXCEEDED_MONTHLY", "monthly_limit_exceeded"],
      ["P0001: QUOTA_EXCEEDED_DAILY", "daily_limit_exceeded"],
    ] as const
  ) {
    const settled = await settleOptimizeMessageRequest({
      ...settleBase,
      rpc: rpcReturning({ data: null, error: { message } }),
    });
    assertEquals(settled, { kind: "quota_exceeded", reason });
  }
});

Deno.test("optimize-message settlement retries ambiguous transport failure", async () => {
  const settled = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({ data: null, error: { message: "connection reset" } }),
  });
  assertEquals(settled, { kind: "retryable", message: "connection reset" });
});

Deno.test("optimize-message settlement fails closed on deterministic RPC error", async () => {
  const settled = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({
      data: null,
      error: { code: "P0001", message: "invalid quota limits" },
    }),
  });
  assertEquals(settled, { kind: "failed", message: "invalid quota limits" });
});

Deno.test("optimize-message settlement retries a thrown transport failure", async () => {
  const settled = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: () => Promise.reject(new Error("socket closed")),
  });
  assertEquals(settled, { kind: "retryable", message: "socket closed" });
});

Deno.test("optimize-message settlement rejects invalid identity before RPC", async () => {
  const calls: RpcCall[] = [];
  const settled = await settleOptimizeMessageRequest({
    ...settleBase,
    requestId: "not-a-uuid",
    rpc: rpcReturning({ data: { charged: true, result }, error: null }, calls),
  });

  assertEquals(settled, {
    kind: "failed",
    message: "invalid optimize request identity",
  });
  assertEquals(calls.length, 0);
});

Deno.test("optimize-message settlement maps replay mismatch and malformed RPC result", async () => {
  const mismatch = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({
      data: null,
      error: { message: "P0001: OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH" },
    }),
  });
  assertEquals(mismatch, { kind: "mismatch" });

  const malformed = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({ data: { charged: true }, error: null }),
  });
  assertEquals(malformed, {
    kind: "retryable",
    message: "missing optimize settlement result",
  });
});

Deno.test("optimize-message settlement requires authoritative usage counters", async () => {
  const missing = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({ data: { charged: true, result }, error: null }),
  });
  assertEquals(missing, {
    kind: "retryable",
    message: "missing optimize settlement usage counters",
  });

  const fractional = await settleOptimizeMessageRequest({
    ...settleBase,
    rpc: rpcReturning({
      data: { charged: true, result, monthlyUsed: 1.5, dailyUsed: 2 },
      error: null,
    }),
  });
  assertEquals(fractional, {
    kind: "retryable",
    message: "missing optimize settlement usage counters",
  });
});

// optimize/refine 金流已抽到 optimize_refine_flow.ts；index.ts 保留管線
// 骨架。corpus 依「flow 在前、index 在後」串接，維持 preflight → 管線
// gate 的順序斷言有效。
const indexSource = `${await Deno.readTextFile(
  new URL("./optimize_refine_flow.ts", import.meta.url),
)}
${await Deno.readTextFile(
  new URL("./analyze_chat_handler.ts", import.meta.url),
)}`;
const migrationSource = await Deno.readTextFile(
  new URL(
    "../../migrations/20260716170000_optimize_message_fixed_charge.sql",
    import.meta.url,
  ),
);

function requiredIndex(source: string, snippet: string, from = 0): number {
  const position = source.indexOf(snippet, from);
  assert(position >= 0, `Expected source to contain: ${snippet}`);
  return position;
}

Deno.test("optimize-message cannot be quota-blocked before replay or routed through compatibility modes", () => {
  const responseModeRejection = requiredIndex(
    indexSource,
    "OPTIMIZE_MESSAGE_UNSUPPORTED_RESPONSE_MODE",
  );
  const modeResolution = requiredIndex(
    indexSource,
    "const modeResolution = resolveRequestMode({",
  );
  assert(
    modeResolution < responseModeRejection,
    "retired compatibility modes must fail before optimize can charge",
  );
  assertFalse(indexSource.includes('if (responseMode === "quick")'));
  assertFalse(indexSource.includes('if (responseMode === "full")'));

  for (
    const counterGate of [
      "sub.monthly_messages_used >= monthlyLimit",
      "sub.daily_messages_used >= dailyLimit",
    ]
  ) {
    const gate = requiredIndex(indexSource, counterGate);
    assert(
      indexSource.slice(Math.max(0, gate - 300), gate).includes(
        "!isOptimizeMessageRequestShape",
      ),
      "early global quota gates must let optimize requests reach replay lookup",
    );
  }
});

Deno.test("optimize-message replay preflight enforces the seven-day window", () => {
  const replayRead = requiredIndex(
    indexSource,
    '.from("optimize_message_requests")',
  );
  const replayReadEnd = requiredIndex(
    indexSource,
    ".maybeSingle()",
    replayRead,
  );
  const replayQuery = indexSource.slice(replayRead, replayReadEnd);
  assert(replayQuery.includes("input_hash, result_json, created_at"));
  assert(
    replayQuery.includes(
      '.gte("created_at", optimizeMessageReplayCutoffIso())',
    ),
  );
  const replayValidation = requiredIndex(
    indexSource,
    "const replayShapeViolations = findClientShapeViolations",
    replayReadEnd,
  );
  const replayReturn = requiredIndex(
    indexSource,
    'return { kind: "replay", result: hydratedReplay }',
    replayValidation,
  );
  assert(
    replayValidation < replayReturn,
    "cached results must still be client-parseable before replay",
  );
});

Deno.test("optimize-message replay preflight read failure returns retryable 503 before quota/model work", () => {
  const replayReadError = requiredIndex(
    indexSource,
    "if (replayReadError) {",
  );
  const retryableResponse = requiredIndex(
    indexSource,
    'error: "OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE"',
    replayReadError,
  );
  const projectedQuota = requiredIndex(
    indexSource,
    "let projectedMonthlyUsage",
    retryableResponse,
  );
  const branch = indexSource.slice(replayReadError, projectedQuota);
  assert(branch.includes("return jsonResponse({"));
  assert(branch.includes("retryable: true"));
  assert(branch.includes("}, 503)"));
});

Deno.test("optimize replay returns after the tier gate and no tier can block an optimize request", () => {
  const featureGate = requiredIndex(
    indexSource,
    "await enforceMyMessageEssentialGate({",
  );
  const replayReturn = requiredIndex(
    indexSource,
    "if (isOptimizeMessageMode && optimizeReplayResult !== null) {",
    featureGate,
  );
  assert(
    featureGate < replayReturn,
    "replay return must stay after the tier gate so ordering stays reviewable",
  );
  // The optimize gate was removed on purpose (draft polish and reply
  // refinement are quota-metered, not tier-gated). A second tier 403 anywhere
  // in the handler means someone walled optimize back up.
  assertEquals(
    indexSource.split("enforceMyMessageEssentialGate(").length - 1,
    // 唯一的 call site；沒有第二個 tier gate。
    1,
    "the only tier 403 left must be the my_message one",
  );
  assertFalse(
    indexSource.slice(featureGate, replayReturn).includes(
      "isOptimizeMessageMode",
    ),
    "nothing between the tier gate and the replay return may branch on optimize",
  );
});

Deno.test("optimize-message handler preserves caps and validates output before atomic settlement", () => {
  const hardCap = requiredIndex(
    indexSource,
    'billing.outcome === "reject_too_long"',
  );
  const replayReturn = requiredIndex(
    indexSource,
    "isOptimizeMessageMode && optimizeReplayResult !== null",
  );
  assert(hardCap < replayReturn, "hard cap must run even for cached replays");

  const confirmation = requiredIndex(
    indexSource,
    'billing.outcome === "requires_confirmation"',
  );
  assert(
    indexSource.slice(confirmation, confirmation + 240).includes(
      "!isOptimizeMessageMode",
    ),
    "optimize-message must bypass the variable-cost confirmation gate",
  );

  const clientShapeValidation = requiredIndex(
    indexSource,
    "findClientShapeViolations(args.result)",
  );
  const usableValidation = requiredIndex(
    indexSource,
    "!hasUsableOptimizedMessage(args.result)",
    clientShapeValidation,
  );
  const settlement = requiredIndex(
    indexSource,
    "settleOptimizeMessageRequest({",
    usableValidation,
  );
  const genericIncrement = requiredIndex(
    indexSource,
    'supabase.rpc("increment_usage"',
    settlement,
  );
  assert(
    clientShapeValidation < usableValidation && usableValidation < settlement &&
      settlement < genericIncrement,
    "client-parseable usable result must be validated before settlement, which must precede generic billing",
  );
  const minimalLedger = requiredIndex(
    indexSource,
    "buildOptimizeMessageLedgerResult(args.result)",
    usableValidation,
  );
  assert(
    minimalLedger < settlement &&
      indexSource.slice(minimalLedger, settlement + 500).includes(
        "result: optimizeLedgerResult",
      ),
    "atomic settlement must receive only the privacy-minimized replay snapshot",
  );
  assert(
    indexSource.slice(settlement, genericIncrement).includes(
      "quotaUsage.shouldChargeQuota = false",
    ),
    "atomic settlement must disable the generic increment path",
  );

  const quotaRace = requiredIndex(
    indexSource,
    'settlement.kind === "quota_exceeded"',
  );
  const authoritativeRead = requiredIndex(
    indexSource,
    "authoritativeSub",
    quotaRace,
  );
  const quotaPayload = requiredIndex(
    indexSource,
    "buildQuotaExceededPayload({",
    authoritativeRead,
  );
  assert(
    quotaRace < authoritativeRead && authoritativeRead < quotaPayload,
    "quota-race response must refresh counters before building the 429 payload",
  );
  assert(
    indexSource.includes("monthlyUsed: settlement.monthlyUsed") &&
      indexSource.includes("dailyUsed: settlement.dailyUsed") &&
      indexSource.includes(
        "optimizeSettledMonthlyUsed = settlementOutcome.monthlyUsed",
      ) &&
      indexSource.includes(
        "optimizeSettledDailyUsed = settlementOutcome.dailyUsed",
      ),
    "successful settlement must use transaction-authoritative counters",
  );
});

Deno.test("optimize-message migration makes result ledger and one-unit charge atomic", () => {
  const resultValidation = requiredIndex(
    migrationSource,
    "{optimizedMessage,optimized}",
  );
  const ledgerInsert = requiredIndex(
    migrationSource,
    "INSERT INTO public.optimize_message_requests",
  );
  const exactIncrement = requiredIndex(
    migrationSource,
    "PERFORM public.increment_usage(",
  );

  assert(resultValidation < ledgerInsert && ledgerInsert < exactIncrement);
  assert(
    migrationSource.includes("ON CONFLICT (user_id, request_id) DO NOTHING"),
  );
  assert(migrationSource.includes("FOR UPDATE"));
  assert(migrationSource.includes("'charged', FALSE"));
  assert(
    migrationSource.includes(
      "CREATE INDEX IF NOT EXISTS optimize_message_requests_created_at_idx",
    ),
  );
  const globalPurge = requiredIndex(
    migrationSource,
    "DELETE FROM public.optimize_message_requests",
  );
  const ledgerInsertAfterPurge = requiredIndex(
    migrationSource,
    "INSERT INTO public.optimize_message_requests",
    globalPurge,
  );
  const purgeClause = migrationSource.slice(
    globalPurge,
    ledgerInsertAfterPurge,
  );
  assert(purgeClause.includes("created_at < now() - interval '7 days'"));
  assertFalse(
    purgeClause.includes("user_id = p_user_id"),
    "expired private drafts must be purged globally, not only when that user returns",
  );
  assert(
    migrationSource.match(/'monthlyUsed', v_monthly_used/g)?.length === 2 &&
      migrationSource.match(/'dailyUsed', v_daily_used/g)?.length === 2,
    "fresh and replay settlements must both return authoritative counters",
  );
  assert(
    migrationSource.slice(exactIncrement, exactIncrement + 180).includes(
      "p_user_id,\n      1,",
    ),
    "settlement must call increment_usage with exactly one",
  );
  assert(
    migrationSource.includes(
      "REVOKE EXECUTE ON FUNCTION public.settle_optimize_message_request",
    ),
  );
});

Deno.test("optimize-message migration hardens nullable counters and bounds live-table retention", () => {
  assert(
    migrationSource.includes(
      "monthly_messages_used = COALESCE(monthly_messages_used, 0)",
    ),
  );
  assert(
    migrationSource.includes(
      "ALTER COLUMN monthly_messages_used SET NOT NULL",
    ) &&
      migrationSource.includes(
        "ALTER COLUMN daily_messages_used SET NOT NULL",
      ),
  );
  assert(
    migrationSource.includes(
      "CREATE OR REPLACE FUNCTION public.cleanup_expired_optimize_message_requests()",
    ),
  );
  assert(migrationSource.includes("CREATE EXTENSION IF NOT EXISTS pg_cron"));
  assert(
    migrationSource.includes(
      "'cleanup-expired-optimize-message-requests'",
    ) && migrationSource.includes("'17 * * * *'"),
  );
});

Deno.test("optimize-message database privacy constraint forbids separate raw-input and extra response fields", () => {
  assert(
    migrationSource.includes(
      "Exact equality forbids separate raw-input",
    ),
  );
  assert(
    migrationSource.match(/result_json = jsonb_build_object/g)?.length === 1,
  );
  assert(
    migrationSource.includes(
      "OR p_result_json <> jsonb_build_object",
    ),
  );
  assert(
    migrationSource.includes(
      "Stores only generated optimized text and reason, without separate raw-input fields; generated text may reflect input",
    ),
  );
});
