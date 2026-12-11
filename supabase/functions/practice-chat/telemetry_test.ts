import {
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  buildPracticeAiLogRow,
  buildPracticeGenerationTelemetry,
  classifyPracticeGenerationFailure,
  countPromptChars,
  practiceGenerationRetryAdvice,
  sanitizePracticeFailureCode,
} from "./telemetry.ts";

Deno.test("practice generation telemetry emits the fixed queryable shape", () => {
  const telemetry = buildPracticeGenerationTelemetry({
    mode: "hint",
    practiceMode: "game",
    attempt: 2,
    attemptDurationMs: 1234.9,
    failureClass: "schema_invalid",
    fallbackUsed: true,
    failoverUsed: true,
    salvageUsed: false,
    semanticProviderCalls: 3.9,
    totalDurationMs: 4567.8,
    promptChars: 9012.7,
  });

  assertEquals(telemetry, {
    mode: "hint",
    practiceMode: "game",
    attempt: 2,
    attemptDurationMs: 1234,
    failureClass: "schema_invalid",
    fallbackUsed: true,
    failoverUsed: true,
    salvageUsed: false,
    semanticProviderCalls: 3,
    totalDurationMs: 4567,
    promptChars: 9012,
  });
});

Deno.test("practice generation telemetry keeps absent attempt metrics explicit", () => {
  assertEquals(
    buildPracticeGenerationTelemetry({
      mode: "debrief",
      practiceMode: "beginner",
      promptChars: 2500,
    }),
    {
      mode: "debrief",
      practiceMode: "beginner",
      attempt: null,
      attemptDurationMs: null,
      failureClass: null,
      fallbackUsed: false,
      failoverUsed: false,
      salvageUsed: false,
      semanticProviderCalls: null,
      totalDurationMs: null,
      promptChars: 2500,
    },
  );
});

Deno.test("practice generation telemetry drops extra transcript and response fields", () => {
  const secretTranscript = "SECRET_TRANSCRIPT_不要寫進log";
  const secretResponse = "SECRET_MODEL_REPLY_不要寫進log";
  const unsafeInput = {
    mode: "hint",
    practiceMode: "beginner",
    attempt: 1,
    attemptDurationMs: 9000,
    failureClass: "timeout",
    fallbackUsed: true,
    failoverUsed: true,
    salvageUsed: false,
    semanticProviderCalls: 4,
    totalDurationMs: 9001,
    promptChars: 3000,
    transcript: secretTranscript,
    response: secretResponse,
  } as const;

  const telemetry = buildPracticeGenerationTelemetry(unsafeInput);
  const serialized = JSON.stringify(telemetry);

  assertEquals(Object.keys(telemetry).sort(), [
    "attempt",
    "attemptDurationMs",
    "failoverUsed",
    "failureClass",
    "fallbackUsed",
    "mode",
    "practiceMode",
    "promptChars",
    "salvageUsed",
    "semanticProviderCalls",
    "totalDurationMs",
  ]);
  assertFalse(serialized.includes(secretTranscript));
  assertFalse(serialized.includes(secretResponse));
});

Deno.test("practice generation telemetry normalizes invalid values without echoing them", () => {
  const secret = "SECRET_UNTRUSTED_VALUE";
  const telemetry = buildPracticeGenerationTelemetry({
    mode: secret,
    practiceMode: secret,
    attempt: -1,
    attemptDurationMs: Number.NaN,
    failureClass: secret,
    fallbackUsed: "yes",
    failoverUsed: "yes",
    totalDurationMs: Number.POSITIVE_INFINITY,
    promptChars: -5,
  } as never);

  assertEquals(telemetry, {
    mode: "unknown",
    practiceMode: "unknown",
    attempt: null,
    attemptDurationMs: null,
    failureClass: "unknown",
    fallbackUsed: false,
    failoverUsed: false,
    salvageUsed: false,
    semanticProviderCalls: null,
    totalDurationMs: null,
    promptChars: 0,
  });
  assertFalse(JSON.stringify(telemetry).includes(secret));
});

Deno.test("countPromptChars returns only the aggregate character count", () => {
  const messages = [
    { role: "system", content: "規則ABC" },
    { role: "user", content: "她說嗨" },
  ];

  assertEquals(countPromptChars(messages), 8);
});

Deno.test("classifyPracticeGenerationFailure maps errors to stable buckets", () => {
  const cases: Array<[unknown, string]> = [
    [new Error("deepseek_timeout"), "timeout"],
    [
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_repair_unverified:semantic_adjudication_deadline_exceeded",
      ),
      "timeout",
    ],
    [new Error("practice_debrief_deadline_exceeded"), "timeout"],
    [new Error("hint_l4_unsafe"), "visible_text_guard"],
    [new Error("debrief_internal_label_leak"), "visible_text_guard"],
    [new Error("hint_canned_visible_text"), "visible_text_guard"],
    [new SyntaxError("Unexpected token '<'"), "invalid_json"],
    // #175 主審第 2 輪 P1：供應商回了不是 JSON 的內容改丟固定代碼。原本的 SyntaxError 照舊
    // 是 invalid_json；單發管線（hint／debrief）攤平成一般 Error 之後也一樣，不落到
    // provider_error（那會被當成傳輸問題引導重試）。
    [new SyntaxError("claude_invalid_json"), "invalid_json"],
    [new SyntaxError("deepseek_invalid_json"), "invalid_json"],
    [new Error("claude_invalid_json"), "invalid_json"],
    [new Error("deepseek_invalid_json"), "invalid_json"],
    // #175 主審第 3 輪第 1 件：這兩個供應商代碼要完整相等才算 invalid_json；夾在別的代碼裡、
    // 或後面多接了字的，照各自的規則分。
    [new Error("hint_invalid_claude_invalid_json"), "schema_invalid"],
    [new Error("claude_invalid_json_retry"), "provider_error"],
    [new Error("deepseek_invalid_json_retry"), "provider_error"],
    // 規格修訂四十九：供應商回了 HTTP 200、內容卻是空的，是供應商這次什麼都沒送，算傳輸類。丟出來
    // 的是 SyntaxError，攤平成一般 Error 之後也一樣，都不算 invalid_json。
    [new SyntaxError("claude_empty_body"), "provider_error"],
    [new SyntaxError("deepseek_empty_body"), "provider_error"],
    [new Error("claude_empty_body"), "provider_error"],
    [new Error("deepseek_empty_body"), "provider_error"],
    // 也是完整相等：合成的代碼照各自的規則分（攤平之後只看訊息字串）。
    [new Error("hint_invalid_claude_empty_body"), "schema_invalid"],
    [new Error("hint_invalid_deepseek_empty_body"), "schema_invalid"],
    [
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_invalid_json",
      ),
      "invalid_json",
    ],
    [new Error("hint_missing_warmUp"), "schema_invalid"],
    [new Error("debrief_not_object"), "schema_invalid"],
    [new Error("debrief_game_breakdown_missing_fields"), "schema_invalid"],
    [new Error("debrief_quality_invalid_not_grounded"), "schema_invalid"],
    [new Error("debrief_hint_assessment_evidence_invalid"), "schema_invalid"],
    [
      new Error(
        "semantic_adjudication_failed:semantic_hint_active_reply_question",
      ),
      "semantic_rejected",
    ],
    [
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_candidate_unverified:semantic_fact_verification_rejected:suggestedline:user_fact_unsupported",
      ),
      "semantic_rejected",
    ],
    [
      new Error("semantic_adjudication_failed:semantic_adjudication_rejected"),
      "semantic_rejected",
    ],
    [
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_rejected_not_repaired",
      ),
      "semantic_rejected",
    ],
    [
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_rejected_cosmetic_repair",
      ),
      "semantic_rejected",
    ],
    [
      new Error(
        "semantic_hint_reject:strategy_mismatch:active_consistency_test:" +
          "noncompliant:compliant " +
          "semantic_adjudication_failed:semantic_adjudication_repair_unverified:" +
          "semantic_adjudication_rejected",
      ),
      "semantic_rejected",
    ],
    [
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_fact_rejection_field_unchanged",
      ),
      "semantic_rejected",
    ],
    [
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_invalid_schema",
      ),
      "schema_invalid",
    ],
    [new Error("deepseek_http_503"), "provider_error"],
    [new Error("claude_http_529"), "provider_error"],
    [new Error("network connection reset"), "provider_error"],
    [new Error("unclassified SECRET_UPSTREAM_DETAIL"), "unknown"],
  ];

  for (const [error, expected] of cases) {
    const failureClass = classifyPracticeGenerationFailure(error);
    assertEquals(failureClass, expected);
    assertFalse(failureClass.includes("SECRET_UPSTREAM_DETAIL"));
  }
});

Deno.test("durable ai_logs row keeps only aggregate generation metrics", () => {
  const row = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "deepseek-v4-flash",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 2,
      attemptDurationMs: null,
      failureClass: "timeout",
      fallbackUsed: true,
      failoverUsed: true,
      totalDurationMs: 9012,
      promptChars: 4300,
      transcript: "SECRET_TRANSCRIPT",
    } as never,
    attemptDurationsMs: [9001, Number.NaN],
    failureClasses: ["timeout", "SECRET_ERROR"],
  });

  assertEquals(row.request_type, "practice_hint_game");
  assertEquals(row.status, "failed");
  assertEquals(row.error_code, "timeout");
  assertEquals(row.retry_count, 1);
  assertEquals(row.input_tokens, 0);
  assertEquals(row.output_tokens, 0);
  assertEquals(row.request_body.attemptDurationsMs, [9001]);
  assertEquals(row.request_body.failureClasses, ["timeout", "unknown"]);
  assertEquals(row.response_body, null);
  // 失敗列沒帶 failureCodes 時，error_message 退回 error_code 分類，仍非空。
  assertEquals(row.error_message, "timeout");
  assertFalse(JSON.stringify(row).includes("SECRET_TRANSCRIPT"));
  assertFalse(JSON.stringify(row).includes("SECRET_ERROR"));
});

Deno.test("failed ai_logs row writes sanitized failure detail into error_message", () => {
  const row = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "deepseek-v4-flash",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 2,
      attemptDurationMs: null,
      failureClass: "schema_invalid",
      fallbackUsed: true,
      failoverUsed: true,
      totalDurationMs: 9012,
      promptChars: 4300,
    },
    attemptDurationsMs: [9001],
    failureClasses: ["schema_invalid", "semantic_rejected"],
    failureCodes: [
      "hint_missing_field_x",
      "semantic_adjudication_failed:semantic_adjudication_repair_unverified",
      "她說今天想去河堤散步 SECRET_TRANSCRIPT",
    ],
  });
  // 只落已通過 sanitizePracticeFailureCode 白名單的內部 marker。
  assertEquals(
    row.error_message,
    "hint_missing_field_x; " +
      "semantic_adjudication_failed:semantic_adjudication_repair_unverified",
  );
  assertFalse(JSON.stringify(row).includes("SECRET_TRANSCRIPT"));
  assertFalse(JSON.stringify(row).includes("河堤"));
});

Deno.test("ai_logs error_message stays null on success and is capped at 300 chars", () => {
  const successRow = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "deepseek-v4-flash",
    telemetry: {
      mode: "hint",
      practiceMode: "standard",
      attempt: 1,
      attemptDurationMs: null,
      failureClass: null,
      fallbackUsed: false,
      failoverUsed: false,
      totalDurationMs: 1200,
      promptChars: 100,
    },
    attemptDurationsMs: [1200],
    failureClasses: [],
    failureCodes: [],
  });
  assertEquals(successRow.status, "success");
  assertEquals(successRow.error_message, null);

  const longCode = (prefix: string) => `${prefix}${"x".repeat(118)}`;
  const cappedRow = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "deepseek-v4-flash",
    telemetry: {
      mode: "debrief",
      practiceMode: "game",
      attempt: 3,
      attemptDurationMs: null,
      failureClass: "schema_invalid",
      fallbackUsed: true,
      failoverUsed: false,
      totalDurationMs: 30000,
      promptChars: 4300,
    },
    attemptDurationsMs: [10000, 10000, 10000],
    failureClasses: ["schema_invalid", "schema_invalid", "schema_invalid"],
    failureCodes: [longCode("hint_a"), longCode("hint_b"), longCode("hint_c")],
  });
  assertEquals(cappedRow.error_message?.length, 300);
});

Deno.test("practice failure codes keep machine codes and reject free text", () => {
  assertEquals(
    sanitizePracticeFailureCode(
      new Error(
        "hint_quality_invalid_unsupported_detail:world:venue:located_at",
      ),
    ),
    "hint_quality_invalid_unsupported_detail:world:venue:located_at",
  );
  assertEquals(
    sanitizePracticeFailureCode(new Error("deepseek_max_tokens")),
    "deepseek_max_tokens",
  );
  assertEquals(
    sanitizePracticeFailureCode(
      new Error(
        "semantic_adjudication_failed:semantic_adjudication_invalid_schema",
      ),
    ),
    "semantic_adjudication_failed:semantic_adjudication_invalid_schema",
  );
  assertEquals(
    sanitizePracticeFailureCode(
      new Error(
        "semantic_hint_reject:strategy_mismatch:active_consistency_test:" +
          "noncompliant:compliant " +
          "semantic_adjudication_failed:semantic_adjudication_repair_unverified:" +
          "semantic_adjudication_rejected",
      ),
    ),
    "semantic_hint_reject:strategy_mismatch:active_consistency_test:" +
      "noncompliant:compliant",
  );
  // 只取第一段機器碼，後續自由文字不落盤。
  assertEquals(
    sanitizePracticeFailureCode(
      new Error("claude_http_500: Internal Server Error"),
    ),
    "claude_http_500:",
  );
  // 含中文（可能夾用戶內容）→ 整筆拒收。
  assertEquals(sanitizePracticeFailureCode(new Error("練習室生成失敗")), null);
  assertEquals(
    sanitizePracticeFailureCode(new Error("被拒絕 hint_quality_invalid")),
    null,
  );
  assertEquals(sanitizePracticeFailureCode(new Error("   ")), null);
  assertEquals(sanitizePracticeFailureCode(undefined), null);
  // 超長截斷，且截斷後仍須通過字元白名單與已知前綴。
  const longCode = sanitizePracticeFailureCode(
    new Error(`hint_${"x".repeat(300)}`),
  );
  assertEquals(longCode, `hint_${"x".repeat(115)}`);
});

// P2 對抗審：sanitizePracticeFailureCode 先前只過 charset，靠呼叫點恰好安全；
// 收斂成「必須以已知前綴開頭才收」，未知/自訂機器碼一律丟棄不落盤。
Deno.test("practice failure codes require a known machine-code prefix", () => {
  // 已知前綴（claude.ts / deepseek.ts / hint.ts / debrief_card.ts /
  // practice_persona.ts / validate.ts / telemetry.ts classifyPracticeGenerationFailure
  // 掃出的實際 throw 前綴）一律保留。
  for (
    const code of [
      "hint_quality_invalid_unsupported_detail:third_party:name:is_named",
      "hint_not_object",
      "hint_l4_unsafe",
      "debrief_quality_invalid_unsupported_detail",
      "debrief_l4_unsafe",
      "claude_timeout",
      "claude_http_500",
      "claude_invalid_json",
      "deepseek_invalid_json",
      "claude_empty_body",
      "deepseek_empty_body",
      "deepseek_max_tokens",
      "deepseek_timeout",
      "invalid_personaid",
      "practice_hint_lineage_resolution_failed",
      "schema_invalid_x",
      "timeout",
      "timeout_provider_x",
      "provider_error_x",
      "visible_text_guard_x",
      "unsupported_detail_x",
      "semantic_adjudication_failed:semantic_adjudication_invalid_schema",
      "semantic_hint_reject:generic:other:not_applicable:not_applicable",
    ]
  ) {
    assertEquals(sanitizePracticeFailureCode(new Error(code)), code, code);
  }

  // 未知/自訂機器碼（非已知前綴開頭）一律丟棄，即使 charset 合法。
  for (
    const code of [
      "foo_bar",
      "custom_error_code",
      "my_own_failure",
      "timeoutsecret",
      "timeout:secret",
      "x_unrecognized",
    ]
  ) {
    assertEquals(sanitizePracticeFailureCode(new Error(code)), null, code);
  }
});

Deno.test("durable ai_logs row sanitizes failure codes", () => {
  const row = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "deepseek-v4-flash",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 2,
      attemptDurationMs: null,
      failureClass: "schema_invalid",
      fallbackUsed: false,
      failoverUsed: true,
      totalDurationMs: 9012,
      promptChars: 4300,
    },
    attemptDurationsMs: [9001],
    failureClasses: ["provider_error", "schema_invalid"],
    failureCodes: [
      "deepseek_max_tokens",
      "hint_quality_invalid_unsupported_detail:world:venue:located_at",
      "夾帶用戶內容的訊息",
    ],
  });
  assertEquals(row.request_body.failureCodes, [
    "deepseek_max_tokens",
    "hint_quality_invalid_unsupported_detail:world:venue:located_at",
  ]);
  assertFalse(JSON.stringify(row).includes("夾帶"));

  // 舊呼叫端沒帶 failureCodes 也要有穩定空陣列形狀。
  const legacyRow = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "deepseek-v4-flash",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 1,
      attemptDurationMs: null,
      failureClass: null,
      fallbackUsed: false,
      failoverUsed: false,
      totalDurationMs: 1200,
      promptChars: 100,
    },
    attemptDurationsMs: [1200],
    failureClasses: [],
  });
  assertEquals(legacyRow.request_body.failureCodes, []);
});

Deno.test("buildPracticeAiLogRow stamps the pipeline marker into request_body when provided", () => {
  const base = {
    userId: "11111111-2222-3333-4444-555555555555",
    model: "claude-sonnet-5",
    telemetry: {
      mode: "hint" as const,
      practiceMode: "beginner" as const,
      attempt: 1,
      attemptDurationMs: null,
      failureClass: null,
      fallbackUsed: false,
      failoverUsed: false,
      totalDurationMs: 900,
      promptChars: 100,
    },
    attemptDurationsMs: [900],
    failureClasses: [],
  };
  const marked = buildPracticeAiLogRow({ ...base, pipeline: "single_shot_v2" });
  assertEquals(marked.request_body.pipeline, "single_shot_v2");
  // 沒帶 pipeline 的舊呼叫端維持原形狀（鍵不存在，不是 null）。
  const unmarked = buildPracticeAiLogRow(base);
  assertEquals("pipeline" in unmarked.request_body, false);
});

Deno.test("failed ai_logs row carries truncated rejected candidates in response_body", () => {
  // 真機 gh6 觀測缺口（2026-07-23）：prod 失敗不落被打回候選原文，
  // TP/FP 只能靠使用者截圖回推。failed row 帶 rejectedCandidates 時寫進
  // response_body（model＋消毒後 code＋截斷 raw）；沒帶維持 null。
  const row = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "claude-sonnet-5",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 2,
      attemptDurationMs: null,
      failureClass: "schema_invalid",
      fallbackUsed: true,
      failoverUsed: true,
      totalDurationMs: 9012,
      promptChars: 4300,
    },
    attemptDurationsMs: [9001],
    failureClasses: ["schema_invalid"],
    failureCodes: ["hint_quality_invalid_invite_route"],
    rejectedCandidates: [
      {
        model: "claude-sonnet-5",
        code: "hint_quality_invalid_invite_route",
        raw: `{"warmUp":"改天帶妳去"}`,
      },
      { model: "claude-haiku-4-5", code: "claude_timeout" },
      { model: "x", code: "y", raw: "z".repeat(5000) },
    ],
  });
  const body = row.response_body as {
    rejectedCandidates: Array<{ model: string; code: string; raw?: string }>;
  };
  assertEquals(body.rejectedCandidates.length, 2); // 無 raw 的 transport 失敗不落
  assertEquals(body.rejectedCandidates[0], {
    model: "claude-sonnet-5",
    code: "hint_quality_invalid_invite_route",
    raw: `{"warmUp":"改天帶妳去"}`,
  });
  assertEquals(body.rejectedCandidates[1].raw?.length, 2000); // 截斷
  // error_message 消毒鏈不變。
  assertEquals(row.error_message, "hint_quality_invalid_invite_route");

  // 沒帶候選（或成功列）維持 null。
  const nullRow = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "claude-sonnet-5",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 1,
      attemptDurationMs: 1200,
      failureClass: null,
      fallbackUsed: false,
      failoverUsed: false,
      totalDurationMs: 1200,
      promptChars: 4300,
    },
    attemptDurationsMs: [1200],
    failureClasses: [],
    rejectedCandidates: [],
  });
  assertEquals(nullRow.response_body, null);
  // 成功列即使誤帶候選也不落（只有 failed 需要診斷）。
  const successRow = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "claude-sonnet-5",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 1,
      attemptDurationMs: 1200,
      failureClass: null,
      fallbackUsed: false,
      failoverUsed: false,
      totalDurationMs: 1200,
      promptChars: 4300,
    },
    attemptDurationsMs: [1200],
    failureClasses: [],
    rejectedCandidates: [{ model: "m", code: "c", raw: "leak" }],
  });
  assertEquals(successRow.response_body, null);
});

Deno.test("這一發放了引用的貼文（rejectedRawOmitted）：被打回的候選只留模型、代碼與長度，不存原文；挑法與上限不變（#168 主審第 1 輪 P2）", () => {
  const post = "昨天早上那杯拿鐵苦到我皺眉走出店門。";
  const failedTelemetry = {
    mode: "hint" as const,
    practiceMode: "beginner" as const,
    attempt: 2,
    attemptDurationMs: null,
    failureClass: "schema_invalid" as const,
    fallbackUsed: true,
    failoverUsed: true,
    totalDurationMs: 9012,
    promptChars: 4300,
  };
  const candidates = [
    {
      model: "claude-sonnet-5",
      code: "hint_quality_invalid_invite_route",
      raw: `{"warmUp":"${post}"}`,
    },
    { model: "claude-haiku-4-5", code: "claude_timeout" },
    { model: "x", code: "y", raw: post.repeat(300) },
    { model: "a", code: "b", raw: "" },
    { model: "c", code: "d", raw: post },
    { model: "e", code: "f", raw: post },
    { model: "g", code: "h", raw: post },
  ];
  const row = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "claude-sonnet-5",
    telemetry: failedTelemetry,
    attemptDurationsMs: [9001],
    failureClasses: ["schema_invalid"],
    failureCodes: ["hint_quality_invalid_invite_route"],
    rejectedCandidates: candidates,
    rejectedRawOmitted: "quoted_moment",
  });
  assertEquals(row.response_body, {
    rejectedCandidates: [
      {
        model: "claude-sonnet-5",
        code: "hint_quality_invalid_invite_route",
        rawLength: `{"warmUp":"${post}"}`.length,
        rawOmitted: "quoted_moment",
      },
      // 長度記送進來的長度（runSingleShot 已截過），不是存原文時的 2,000 上限。
      {
        model: "x",
        code: "y",
        rawLength: post.length * 300,
        rawOmitted: "quoted_moment",
      },
      {
        model: "c",
        code: "d",
        rawLength: post.length,
        rawOmitted: "quoted_moment",
      },
      {
        model: "e",
        code: "f",
        rawLength: post.length,
        rawOmitted: "quoted_moment",
      },
    ],
  });
  assertEquals(JSON.stringify(row).includes("拿鐵"), false);
  // 其他欄位跟沒傳時一樣。
  const plain = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "claude-sonnet-5",
    telemetry: failedTelemetry,
    attemptDurationsMs: [9001],
    failureClasses: ["schema_invalid"],
    failureCodes: ["hint_quality_invalid_invite_route"],
    rejectedCandidates: candidates,
  });
  assertEquals({ ...row, response_body: null }, {
    ...plain,
    response_body: null,
  });
  // 沒傳時照舊存原文（同一組候選）。
  assertEquals(
    (plain.response_body?.rejectedCandidates ?? []).map((c) =>
      "raw" in c ? c.raw.length : -1
    ),
    [`{"warmUp":"${post}"}`.length, 2000, post.length, post.length],
  );
  // 成功列一樣不落。
  const successRow = buildPracticeAiLogRow({
    userId: "11111111-2222-3333-4444-555555555555",
    model: "claude-sonnet-5",
    telemetry: { ...failedTelemetry, failureClass: null, fallbackUsed: false },
    attemptDurationsMs: [1200],
    failureClasses: [],
    rejectedCandidates: candidates,
    rejectedRawOmitted: "quoted_moment",
  });
  assertEquals(successRow.response_body, null);
});

// ── 2026-08-05：salvage 端出的結果必須在 ai_logs 可辨識 ──
// 兩發都被 gate 打回、靠 salvage 搶救回來的卡，status 仍是 success（使用者確實
// 拿到輸出），但必須跟「一次過」分得開：salvage 率長期偏高＝守門誤殺仍嚴重，
// 該回頭修 gate 而不是靠搶救掩蓋。
Deno.test("salvage 端出的結果：status 記 success，但 request_body 標記 salvageUsed", () => {
  const row = buildPracticeAiLogRow({
    userId: "00000000-0000-0000-0000-000000000001",
    model: "claude-sonnet-5",
    telemetry: {
      mode: "debrief",
      practiceMode: "standard",
      attempt: 2,
      failureClass: null,
      failoverUsed: true,
      salvageUsed: true,
      totalDurationMs: 18792,
      promptChars: 1802,
    },
    attemptDurationsMs: [8922, 9286],
    failureClasses: ["schema_invalid", "schema_invalid"],
    failureCodes: ["debrief_quality_invalid_suggested_line_not_grounded"],
  });
  assertEquals(row.status, "success");
  assertEquals(row.error_code, null);
  assertEquals(
    (row.request_body as unknown as Record<string, unknown>).salvageUsed,
    true,
  );
  // 搶救原因要留著，才知道是哪道 gate 在誤殺
  assertEquals(
    (row.request_body as unknown as Record<string, unknown>).failureCodes,
    ["debrief_quality_invalid_suggested_line_not_grounded"],
  );
});

Deno.test("一次過的結果：salvageUsed 為 false", () => {
  const row = buildPracticeAiLogRow({
    userId: "00000000-0000-0000-0000-000000000001",
    model: "claude-sonnet-5",
    telemetry: {
      mode: "hint",
      practiceMode: "game",
      attempt: 1,
      failureClass: null,
      promptChars: 900,
    },
    attemptDurationsMs: [1200],
    failureClasses: [],
  });
  assertEquals(row.status, "success");
  assertEquals(
    (row.request_body as unknown as Record<string, unknown>).salvageUsed,
    false,
  );
});

// ── 2026-08-06 W3 Task 3.3：503 文案要講真話 ──
// 傳輸類重按會好；內容類重按多半拿到同一個結果。分類錯要錯在「不勸退」那一邊。
Deno.test("W3 retry advice：只有每一發都是內容類才算 content", () => {
  assertEquals(practiceGenerationRetryAdvice(["schema_invalid"]), "content");
  assertEquals(
    practiceGenerationRetryAdvice(["schema_invalid", "semantic_rejected"]),
    "content",
  );
  assertEquals(
    practiceGenerationRetryAdvice(["visible_text_guard", "invalid_json"]),
    "content",
  );
});

Deno.test("W3 retry advice：任一發是傳輸類就引導重試", () => {
  assertEquals(practiceGenerationRetryAdvice(["timeout"]), "transport");
  assertEquals(practiceGenerationRetryAdvice(["provider_error"]), "transport");
  // 第一發連線掛掉、第二發才被守門擋掉：連線本來就不穩，重試真的會好。
  assertEquals(
    practiceGenerationRetryAdvice(["timeout", "schema_invalid"]),
    "transport",
  );
  // unknown／空陣列＝不知道，寧可讓他多試一次也不要誤勸退。
  assertEquals(practiceGenerationRetryAdvice(["unknown"]), "transport");
  assertEquals(practiceGenerationRetryAdvice([]), "transport");
});

// 規格修訂四十九（#175 主審第 3 輪第 1 件）：單發管線把每一發的錯誤攤平成代碼（new Error(code)）
// 再分類。供應商回了空的內容算傳輸類，所以兩發都空、或其中一發空，都引導重試；兩發都是有內容但
// 不是 JSON 的才算內容類（同修訂四十六）。
Deno.test("空的供應商回應算傳輸類：兩發都空或其中一發空 → transport；兩發都不是 JSON → content", () => {
  const advice = (...codes: string[]) =>
    practiceGenerationRetryAdvice(
      codes.map((code) => classifyPracticeGenerationFailure(new Error(code))),
    );
  for (const provider of ["claude", "deepseek"]) {
    const empty = `${provider}_empty_body`;
    const invalid = `${provider}_invalid_json`;
    assertEquals(advice(empty, empty), "transport", provider);
    assertEquals(advice(empty, invalid), "transport", provider);
    assertEquals(advice(invalid, empty), "transport", provider);
    assertEquals(advice(invalid, invalid), "content", provider);
  }
});
