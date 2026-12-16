// practice-chat 請求驗證測試。
// 跑法：deno test supabase/functions/practice-chat/validate_test.ts

import {
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  countAiTurns,
  validateDrawRequest,
  validateRequest,
} from "./validate.ts";
import {
  hintTextMatch,
  isUnchangedHintText,
  normalizedHintText,
} from "./hint_text_match.ts";

function chatReq(turns: Array<{ role: string; text: string }>) {
  return { mode: "chat", sessionId: "s1", turns };
}

function hintReq(turns: Array<{ role: string; text: string }>) {
  return { mode: "hint", sessionId: "s1", turns };
}

function debriefReq(turns: Array<{ role: string; text: string }>) {
  return {
    mode: "debrief",
    sessionId: "s1",
    requestId: "debrief-request-1",
    turns,
  };
}

// ── happy path ───────────────────────────────────────────────────────

Deno.test("chat：合法第一則請求通過", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "嗨" }]));
  assertEquals(r.mode, "chat");
  assertEquals(r.turns.length, 1);
});

Deno.test("chat：多輪一來一回、最後一則是 user → 通過", () => {
  const r = validateRequest(
    chatReq([
      { role: "user", text: "嗨" },
      { role: "ai", text: "嗯？" },
      { role: "user", text: "在幹嘛" },
    ]),
  );
  assertEquals(countAiTurns(r.turns), 1);
});

Deno.test("debrief：有一來一回 → 通過", () => {
  const r = validateRequest({
    mode: "debrief",
    sessionId: "s1",
    requestId: "debrief-request-happy-path",
    turns: [
      { role: "user", text: "嗨" },
      { role: "ai", text: "嗯？" },
    ],
  });
  assertEquals(r.mode, "debrief");
});

Deno.test("chat without practiceMode defaults to standard", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "hi" }]));
  assertEquals(r.practiceMode, "standard");
});

Deno.test("chat without practiceMode leaves temperatureScore undefined", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "hi" }]));
  assertEquals(r.practiceMode, "standard");
  assertEquals(r.temperatureScore, undefined);
});

Deno.test("practiceMode standard is accepted", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "hi" }]),
    practiceMode: "standard",
  });
  assertEquals(r.practiceMode, "standard");
});

Deno.test("practiceMode beginner is accepted", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "hi" }]),
    practiceMode: "beginner",
  });
  assertEquals(r.practiceMode, "beginner");
});

Deno.test("practiceMode game is accepted", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "hi" }]),
    practiceMode: "game",
  });
  assertEquals(r.practiceMode, "game");
});

Deno.test("semantic quality capability is optional for legacy clients", () => {
  const r = validateRequest(hintReq([
    { role: "user", text: "hi" },
    { role: "ai", text: "hello" },
  ]));
  assertEquals(r.acceptedQualitySchemaVersion, undefined);
});

Deno.test("semantic quality capability accepts only semantic-quality-v2", () => {
  const r = validateRequest({
    ...hintReq([
      { role: "user", text: "hi" },
      { role: "ai", text: "hello" },
    ]),
    acceptedQualitySchemaVersion: "semantic-quality-v2",
  });
  assertEquals(r.acceptedQualitySchemaVersion, "semantic-quality-v2");

  for (const value of ["typed-facts-v1", "semantic-quality-v3", "", 2, null]) {
    assertThrows(
      () =>
        validateRequest({
          ...hintReq([
            { role: "user", text: "hi" },
            { role: "ai", text: "hello" },
          ]),
          acceptedQualitySchemaVersion: value,
        }),
      Error,
      "invalid_acceptedQualitySchemaVersion",
    );
  }
});

Deno.test("invalid practiceMode throws invalid_practiceMode", () => {
  assertThrows(
    () =>
      validateRequest({
        ...chatReq([{ role: "user", text: "hi" }]),
        practiceMode: "expert",
      }),
    Error,
    "invalid_practiceMode",
  );
});

Deno.test("temperatureScore accepts integers from 0 to 100", () => {
  for (const temperatureScore of [0, 1, 30, 100]) {
    const r = validateRequest({
      ...chatReq([{ role: "user", text: "hi" }]),
      practiceMode: "beginner",
      temperatureScore,
    });
    assertEquals(r.temperatureScore, temperatureScore);
  }
});

Deno.test("missing beginner temperatureScore stays undefined", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "hi" }]),
    practiceMode: "beginner",
  });
  assertEquals(r.temperatureScore, undefined);
});

Deno.test("invalid temperatureScore throws invalid_temperatureScore", () => {
  for (const temperatureScore of [-1, 101, 1.5, "30", null]) {
    assertThrows(
      () =>
        validateRequest({
          ...chatReq([{ role: "user", text: "hi" }]),
          practiceMode: "beginner",
          temperatureScore,
        }),
      Error,
      "invalid_temperatureScore",
    );
  }
});

Deno.test("familiarityScore accepts integers from 0 to 100 and stays undefined when missing", () => {
  const missing = validateRequest({
    ...chatReq([{ role: "user", text: "hi" }]),
    practiceMode: "beginner",
  });
  assertEquals(
    (missing as { familiarityScore?: unknown }).familiarityScore,
    undefined,
  );

  for (const familiarityScore of [0, 1, 40, 100]) {
    const r = validateRequest({
      ...chatReq([{ role: "user", text: "hi" }]),
      practiceMode: "beginner",
      familiarityScore,
    });
    assertEquals(
      (r as { familiarityScore?: unknown }).familiarityScore,
      familiarityScore,
    );
  }
});

Deno.test("invalid familiarityScore throws invalid_familiarityScore", () => {
  for (const familiarityScore of [-1, 101, 1.5, "30", null]) {
    assertThrows(
      () =>
        validateRequest({
          ...chatReq([{ role: "user", text: "hi" }]),
          practiceMode: "beginner",
          familiarityScore,
        }),
      Error,
      "invalid_familiarityScore",
    );
  }
});

Deno.test("chat accepts appliedHintType for exact applied beginner hints", () => {
  for (const appliedHintType of ["warm_up", "steady"]) {
    const r = validateRequest({
      ...chatReq([{ role: "user", text: "hint reply" }]),
      practiceMode: "beginner",
      appliedHintType,
    });
    assertEquals(
      (r as { appliedHintType?: unknown }).appliedHintType,
      appliedHintType,
    );
  }
});

Deno.test("chat accepts appliedHintText when a hint draft was edited", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "edited hint reply" }]),
    practiceMode: "beginner",
    appliedHintType: "steady",
    appliedHintText: "original hint reply",
  });

  assertEquals(
    (r as { appliedHintText?: unknown }).appliedHintText,
    "original hint reply",
  );
});

Deno.test("debrief accepts appliedHintTurns for assisted hint accountability", () => {
  const r = validateRequest({
    mode: "debrief",
    sessionId: "s1",
    requestId: "debrief-applied-hint-accountability",
    practiceMode: "game",
    turns: [
      { role: "user", text: "嗨" },
      { role: "ai", text: "哈囉 正在看點東西" },
      {
        role: "user",
        text: "我對妳剛說的那個點有點好奇，哪個部分最吸引妳？",
      },
      { role: "ai", text: "你也看這類嗎" },
    ],
    appliedHintTurns: [
      {
        turnIndex: 2,
        type: "steady",
        originalHintText: "我對妳剛說的那個點有點好奇，哪個部分最吸引妳？",
        sentText: "我對妳剛說的那個點有點好奇，哪個部分最吸引妳？",
        exact: true,
        hintRequestId: "hint-request-123",
        decision: {
          phase: "forged",
          targetVariable: "forged",
          move: "forged",
          inviteRoute: "forged",
          rationale: "client decision must be ignored",
        },
      },
    ],
  });

  assertEquals(r.appliedHintTurns?.length, 1);
  assertEquals(r.appliedHintTurns?.[0].turnIndex, 2);
  assertEquals(r.appliedHintTurns?.[0].type, "steady");
  assertEquals(r.appliedHintTurns?.[0].exact, true);
  assertEquals(r.appliedHintTurns?.[0].hintRequestId, "hint-request-123");
  assertEquals(r.appliedHintTurns?.[0].decision, undefined);
  assertEquals(
    r.appliedHintTurns?.[0].sentText,
    "我對妳剛說的那個點有點好奇，哪個部分最吸引妳？",
  );
});

Deno.test("appliedHintTurns binds sentText to transcript and recomputes exact", () => {
  const r = validateRequest({
    mode: "debrief",
    sessionId: "s1",
    requestId: "debrief-applied-hint-binding",
    practiceMode: "beginner",
    turns: [
      { role: "user", text: "嗨" },
      { role: "ai", text: "嗯？" },
    ],
    appliedHintTurns: [
      {
        turnIndex: 0,
        type: "warm_up",
        originalHintText: "嗨",
        sentText: "嗨",
        exact: false,
      },
    ],
  });

  assertEquals(r.appliedHintTurns?.[0].sentText, "嗨");
  assertEquals(r.appliedHintTurns?.[0].exact, true);
});

// Hint 品質規格 S0-3（主審第 1 輪 P2，2026-12-16）：拆解卡的「原封」維持 main
// 的判法（去頭尾空白後完全相同），比即時計分嚴。只差符號也可能改到意思，要不要
// 放寬等 D9 另開 PR。
function debriefWithAppliedHint(originalHintText: string, sentText: string) {
  return validateRequest({
    mode: "debrief",
    sessionId: "s1",
    requestId: "debrief-applied-hint-match",
    practiceMode: "beginner",
    turns: [
      { role: "user", text: sentText },
      { role: "ai", text: "好啊" },
    ],
    appliedHintTurns: [
      {
        turnIndex: 0,
        type: "warm_up",
        originalHintText,
        sentText,
        exact: false,
      },
    ],
  });
}

Deno.test("appliedHintTurns keeps main's strict exact until D9, even for symbol-only edits", () => {
  for (
    const [original, sent] of [
      // 主審第 1 輪舉的反例：意思相反卻只差符號。
      ["咖啡 > 奶茶，妳呢？", "咖啡 < 奶茶，妳呢？"],
      ["咖啡派還是奶茶派？我選☕", "咖啡派還是奶茶派？我選🧋"],
      ["那咖啡我等妳 1.5 小時也可以。", "那咖啡我等妳 15 小時也可以。"],
      // 只刪標點、表情或改全半形，拆解卡也照 main 不算原封。
      ["週末要不要一起去看展？", "週末要不要一起去看展"],
      ["OK！那就這樣說定了。", "ok!那就這樣說定了"],
      ["哈哈好啊 😂", "哈哈好啊"],
    ]
  ) {
    const r = debriefWithAppliedHint(original, sent);
    assertEquals(r.appliedHintTurns?.[0].exact, false, `${original} → ${sent}`);
    assertEquals(r.appliedHintTurns?.[0].originalHintText, original);
    assertEquals(r.appliedHintTurns?.[0].sentText, sent);
  }
  // 只差頭尾空白仍算原封（main 原本就是這樣）。
  const trimmed = debriefWithAppliedHint(
    "  週末要不要一起去看展？\n",
    "週末要不要一起去看展？",
  );
  assertEquals(trimmed.appliedHintTurns?.[0].exact, true);
});

Deno.test("appliedHintTurns keeps a real rewrite as not exact", () => {
  const r = debriefWithAppliedHint(
    "週末要不要一起去看展？",
    "週末要不要一起去吃飯？",
  );
  assertEquals(r.appliedHintTurns?.[0].exact, false);
});

Deno.test("hintTextMatch sorts a sent line into exact, symbol_only, small_edit or edited", () => {
  assertEquals(hintTextMatch("今天好累喔", "  今天好累喔\n"), "exact");
  assertEquals(hintTextMatch("今天好累喔！", "今天好累喔"), "symbol_only");
  assertEquals(hintTextMatch("ＯＫ啦", "ok啦"), "symbol_only");
  assertEquals(hintTextMatch("😂", "👍"), "symbol_only");
  assertEquals(
    hintTextMatch(
      "妳剛說想去看海，是想放空還是想拍照？",
      "妳剛說想去看海，是想放空還是拍照？",
    ),
    "small_edit",
  );
  assertEquals(hintTextMatch("妳剛說想去看海？", "今天晚餐吃什麼"), "edited");
  assertEquals(hintTextMatch("哈哈", "😂"), "edited");
});

// 即時計分不能因為搬到共用檔而變：照貼保護＝舊的正規化後相同；小改保護＝
// 兩邊都非空、比例 ≥0.58（舊 isLikelySmallHintEdit 在照貼判定之後才會走到）。
// hint_text_match 的單元測試放在這支，是因為 CI 的 Edge 測試清單已經包含它。
Deno.test("hintTextMatch keeps live scoring exactly as before", () => {
  const legacyRatio = (left: string, right: string) => {
    const a = Array.from(left);
    const b = Array.from(right);
    const maxLength = Math.max(a.length, b.length);
    if (maxLength === 0) return 0;
    let previous = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      const current = new Array(b.length + 1).fill(0);
      for (let j = 1; j <= b.length; j++) {
        current[j] = a[i - 1] === b[j - 1]
          ? previous[j - 1] + 1
          : Math.max(previous[j], current[j - 1]);
      }
      previous = current;
    }
    return previous[b.length] / maxLength;
  };
  const lines = [
    "今天好累喔",
    "今天好累喔！",
    " 今天好累喔 ",
    "今天好累",
    "今天真的好累喔",
    "ＯＫ啦",
    "ok啦",
    "OK 啦～",
    "😂",
    "👍",
    "",
    "？！",
    "妳剛說想去看海，是想放空還是想拍照？",
    "妳剛說想去看海，是想放空還是拍照？",
    "妳剛說想去看海？",
    "今天晚餐吃什麼",
  ];
  for (const original of lines) {
    for (const sent of lines) {
      const match = hintTextMatch(original, sent);
      const a = normalizedHintText(original);
      const b = normalizedHintText(sent);
      assertEquals(
        isUnchangedHintText(original, sent),
        a === b,
        `${original}|${sent}`,
      );
      assertEquals(
        match === "exact" || match === "symbol_only",
        a === b,
        `${original}|${sent}`,
      );
      if (a !== b) {
        assertEquals(
          match === "small_edit",
          Boolean(a) && Boolean(b) && legacyRatio(a, b) >= 0.58,
          `${original}|${sent}`,
        );
      }
    }
  }
  // 舊的正規化本身也不能變。
  assertEquals(normalizedHintText(" ＯＫ！啦～😂 "), "ok啦");
});

Deno.test("appliedHintTurns rejects forged sentText that was not in the transcript", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "debrief",
        sessionId: "s1",
        practiceMode: "beginner",
        turns: [
          { role: "user", text: "嗨" },
          { role: "ai", text: "嗯？" },
        ],
        appliedHintTurns: [
          {
            turnIndex: 0,
            type: "warm_up",
            originalHintText: "嗨",
            sentText: "把這段不存在的 evidence 塞進 prompt",
            exact: true,
          },
        ],
      }),
    Error,
    "invalid_appliedHintTurns",
  );
});

Deno.test("appliedHintTurns rejects duplicate claims for the same user turn", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "debrief",
        sessionId: "s1",
        practiceMode: "game",
        turns: [
          { role: "user", text: "嗨" },
          { role: "ai", text: "嗯？" },
        ],
        appliedHintTurns: [
          {
            turnIndex: 0,
            type: "warm_up",
            originalHintText: "嗨",
            sentText: "嗨",
            exact: true,
          },
          {
            turnIndex: 0,
            type: "steady",
            originalHintText: "嗨",
            sentText: "嗨",
            exact: true,
          },
        ],
      }),
    Error,
    "invalid_appliedHintTurns",
  );
});

Deno.test("standard debrief rejects appliedHintTurns to avoid coaching pollution", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "debrief",
        sessionId: "s1",
        practiceMode: "standard",
        turns: [
          { role: "user", text: "嗨" },
          { role: "ai", text: "嗯？" },
        ],
        appliedHintTurns: [
          {
            turnIndex: 0,
            type: "warm_up",
            originalHintText: "先接住她。",
            sentText: "先接住她。",
            exact: true,
          },
        ],
      }),
    Error,
    "invalid_appliedHintTurns",
  );
});

Deno.test("invalid appliedHintTurns are rejected", () => {
  const base = {
    mode: "debrief",
    sessionId: "s1",
    practiceMode: "beginner",
    turns: [
      { role: "user", text: "嗨" },
      { role: "ai", text: "嗯？" },
    ],
  };
  for (
    const appliedHintTurns of [
      "hint",
      [],
      [{
        turnIndex: -1,
        type: "warm_up",
        originalHintText: "x",
        sentText: "x",
      }],
      [{
        turnIndex: 10,
        type: "warm_up",
        originalHintText: "x",
        sentText: "x",
      }],
      [{ turnIndex: 0, type: "hot", originalHintText: "x", sentText: "x" }],
      [{ turnIndex: 0, type: "warm_up", originalHintText: "", sentText: "x" }],
      [{
        turnIndex: 0,
        type: "warm_up",
        originalHintText: "嗨",
        sentText: "嗨",
        exact: true,
        hintRequestId: "bad request id",
      }],
      [{
        turnIndex: 0,
        type: "warm_up",
        originalHintText: "S__42795075.jpg",
        sentText: "x",
      }],
    ]
  ) {
    assertThrows(
      () => validateRequest({ ...base, appliedHintTurns }),
      Error,
      "invalid_appliedHintTurns",
    );
  }
});

Deno.test("appliedHintText without appliedHintType throws invalid_appliedHintText", () => {
  assertThrows(
    () =>
      validateRequest({
        ...chatReq([{ role: "user", text: "edited hint reply" }]),
        practiceMode: "beginner",
        appliedHintText: "original hint reply",
      }),
    Error,
    "invalid_appliedHintText",
  );
});

Deno.test("invalid appliedHintType throws invalid_appliedHintType", () => {
  for (const appliedHintType of ["warmUp", "hot", "", null, 1]) {
    assertThrows(
      () =>
        validateRequest({
          ...chatReq([{ role: "user", text: "hint reply" }]),
          practiceMode: "beginner",
          appliedHintType,
        }),
      Error,
      "invalid_appliedHintType",
    );
  }
});

Deno.test("invalid appliedHintText throws invalid_appliedHintText", () => {
  for (
    const appliedHintText of [
      "",
      "   ",
      "x".repeat(501),
      "S__42795075.jpg",
      null,
      1,
    ]
  ) {
    assertThrows(
      () =>
        validateRequest({
          ...chatReq([{ role: "user", text: "hint reply" }]),
          practiceMode: "beginner",
          appliedHintType: "warm_up",
          appliedHintText,
        }),
      Error,
      "invalid_appliedHintText",
    );
  }
});

Deno.test("mode hint is accepted when latest turn is AI", () => {
  const r = validateRequest(
    hintReq([
      { role: "user", text: "hi" },
      { role: "ai", text: "hello" },
    ]),
  );
  assertEquals(r.mode, "hint");
});

Deno.test("hint with no AI turns throws invalid_hint_no_ai_turns", () => {
  assertThrows(
    () => validateRequest(hintReq([{ role: "user", text: "hi" }])),
    Error,
    "invalid_hint_no_ai_turns",
  );
});

Deno.test("hint whose latest turn is not AI throws invalid_hint_last_turn_must_be_ai", () => {
  assertThrows(
    () =>
      validateRequest(
        hintReq([
          { role: "user", text: "hi" },
          { role: "ai", text: "hello" },
          { role: "user", text: "one more" },
        ]),
      ),
    Error,
    "invalid_hint_last_turn_must_be_ai",
  );
});

// ── hint/debrief requestId（冪等 key，選填）──────────────────────────

function validHintTurns(): Array<{ role: string; text: string }> {
  return [
    { role: "user", text: "hi" },
    { role: "ai", text: "hello" },
  ];
}

Deno.test("hint：缺 requestId → 通過（向後相容，requestId undefined）", () => {
  const r = validateRequest(hintReq(validHintTurns()));
  assertEquals(r.requestId, undefined);
  assertEquals(r.prefetch, undefined);
});

Deno.test("hint prefetch：explicit false 保留為正式新 client 訊號", () => {
  const r = validateRequest({
    ...hintReq(validHintTurns()),
    requestId: "hint-formal-1",
    prefetch: false,
  });
  assertEquals(r.prefetch, false);
});

Deno.test("hint prefetch：true 需搭配合法 requestId", () => {
  const r = validateRequest({
    ...hintReq(validHintTurns()),
    requestId: "hint-prefetch-1",
    prefetch: true,
  });
  assertEquals(r.prefetch, true);

  assertThrows(
    () =>
      validateRequest({
        ...hintReq(validHintTurns()),
        prefetch: true,
      }),
    Error,
    "invalid_prefetch",
  );
});

Deno.test("hint prefetch：非 boolean（含 null）一律拒絕", () => {
  for (const prefetch of ["true", 1, null]) {
    assertThrows(
      () =>
        validateRequest({
          ...hintReq(validHintTurns()),
          requestId: "hint-prefetch-invalid",
          prefetch,
        }),
      Error,
      "invalid_prefetch",
    );
  }
});

Deno.test("hint prefetch：chat/debrief 不得送 true；false 向後相容地忽略", () => {
  assertThrows(
    () =>
      validateRequest({
        ...chatReq([{ role: "user", text: "hi" }]),
        prefetch: true,
      }),
    Error,
    "invalid_prefetch",
  );
  assertThrows(
    () =>
      validateRequest({
        ...debriefReq(validHintTurns()),
        requestId: "debrief-prefetch-invalid",
        prefetch: true,
      }),
    Error,
    "invalid_prefetch",
  );

  const chat = validateRequest({
    ...chatReq([{ role: "user", text: "hi" }]),
    prefetch: false,
  });
  assertEquals(chat.prefetch, undefined);
});

Deno.test("hint expectedAiCount binds a new client to one full session turn", () => {
  const request = validateRequest({
    ...hintReq(validHintTurns()),
    expectedAiCount: 7,
  });
  assertEquals(request.expectedAiCount, 7);
  assertEquals(
    validateRequest(hintReq(validHintTurns())).expectedAiCount,
    undefined,
  );
});

Deno.test("hint expectedAiCount rejects invalid ranges, types, and other modes", () => {
  for (const expectedAiCount of [0, 21, 1.5, "1", null]) {
    assertThrows(
      () =>
        validateRequest({
          ...hintReq(validHintTurns()),
          expectedAiCount,
        }),
      Error,
      "invalid_expectedAiCount",
    );
  }

  for (
    const request of [
      { ...chatReq([{ role: "user", text: "hi" }]), expectedAiCount: 1 },
      { ...debriefReq(validHintTurns()), expectedAiCount: 1 },
    ]
  ) {
    assertThrows(
      () => validateRequest(request),
      Error,
      "invalid_expectedAiCount",
    );
  }
});

Deno.test("hint：合法 requestId（uuid）被解析", () => {
  const r = validateRequest({
    ...hintReq(validHintTurns()),
    requestId: "11111111-2222-3333-4444-555555555555",
  });
  assertEquals(r.requestId, "11111111-2222-3333-4444-555555555555");
});

Deno.test("debrief：合法 requestId（uuid）被解析", () => {
  const r = validateRequest({
    ...debriefReq(validHintTurns()),
    requestId: "22222222-3333-4444-5555-666666666666",
  });
  assertEquals(r.requestId, "22222222-3333-4444-5555-666666666666");
});

Deno.test("debrief requires requestId before any count can be claimed", () => {
  assertThrows(
    () =>
      validateRequest({
        ...debriefReq(validHintTurns()),
        requestId: undefined,
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("debrief：非法 requestId → invalid_requestId", () => {
  assertThrows(
    () =>
      validateRequest({
        ...debriefReq(validHintTurns()),
        requestId: "bad id with space",
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("hint：requestId 非字串 → invalid_requestId", () => {
  assertThrows(
    () =>
      validateRequest({
        ...hintReq(validHintTurns()),
        requestId: 123,
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("hint：requestId 空字串 → invalid_requestId", () => {
  assertThrows(
    () =>
      validateRequest({
        ...hintReq(validHintTurns()),
        requestId: "",
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("hint：requestId 含非法字元 → invalid_requestId", () => {
  assertThrows(
    () =>
      validateRequest({
        ...hintReq(validHintTurns()),
        requestId: "bad id with space",
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("hint：requestId 過長（>64）→ invalid_requestId", () => {
  assertThrows(
    () =>
      validateRequest({
        ...hintReq(validHintTurns()),
        requestId: "a".repeat(65),
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("chat：requestId 只屬於 hint/debrief，chat 模式一律忽略", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "hi" }]),
    requestId: "bad id with space",
  });
  assertEquals(r.requestId, undefined);
});

Deno.test("chat still requires latest turn to be user", () => {
  assertThrows(
    () =>
      validateRequest(
        chatReq([
          { role: "user", text: "hi" },
          { role: "ai", text: "hello" },
        ]),
      ),
    Error,
    "invalid_chat_last_turn_must_be_user",
  );
});

// ── mode / sessionId ─────────────────────────────────────────────────

Deno.test("非物件 body → invalid_request_body", () => {
  assertThrows(() => validateRequest(null), Error, "invalid_request_body");
  assertThrows(() => validateRequest("x"), Error, "invalid_request_body");
});

Deno.test("未知 mode → invalid_mode", () => {
  assertThrows(
    () => validateRequest({ mode: "coach", sessionId: "s", turns: [] }),
    Error,
    "invalid_mode",
  );
});

Deno.test("缺 / 空 sessionId → invalid_sessionId", () => {
  assertThrows(
    () => validateRequest({ mode: "chat", sessionId: "", turns: [] }),
    Error,
    "invalid_sessionId",
  );
});

// ── turns 形狀 ───────────────────────────────────────────────────────

Deno.test("turns 非陣列 → invalid_turns", () => {
  assertThrows(
    () => validateRequest({ mode: "chat", sessionId: "s", turns: {} }),
    Error,
    "invalid_turns",
  );
});

Deno.test("turns 空陣列 → invalid_turns_empty", () => {
  assertThrows(
    () => validateRequest(chatReq([])),
    Error,
    "invalid_turns_empty",
  );
});

Deno.test("turns 過多 → invalid_turns_too_many", () => {
  // MAX_TURNS=130；131 才超量。長 thread 由 memorySummary + 近期 turns 承接。
  const many = Array.from({ length: 131 }, () => ({ role: "user", text: "x" }));
  assertThrows(
    () => validateRequest(chatReq(many)),
    Error,
    "invalid_turns_too_many",
  );
});

Deno.test("turns 120（大型近期 payload）→ 通過", () => {
  const turns: Array<{ role: string; text: string }> = [];
  for (let i = 0; i < 60; i++) {
    turns.push({ role: "user", text: `u${i}` });
    turns.push({ role: "ai", text: `a${i}` });
  }
  turns.push({ role: "user", text: "再一句" });
  const r = validateRequest(chatReq(turns.slice(0, 119)));
  assertEquals(r.mode, "chat");
});

Deno.test("turn role 非法 → invalid_turn_role", () => {
  assertThrows(
    () => validateRequest(chatReq([{ role: "system", text: "x" }])),
    Error,
    "invalid_turn_role_0",
  );
});

Deno.test("turn text 空白 → invalid_turn_text", () => {
  assertThrows(
    () => validateRequest(chatReq([{ role: "user", text: "   " }])),
    Error,
    "invalid_turn_text_0",
  );
});

Deno.test("turn text 過長 → invalid_turn_text_len", () => {
  const long = "x".repeat(501);
  assertThrows(
    () => validateRequest(chatReq([{ role: "user", text: long }])),
    Error,
    "invalid_turn_text_len_0",
  );
});

// ── chat 專屬規則 ────────────────────────────────────────────────────

Deno.test("chat 最後一則是 ai → invalid_chat_last_turn_must_be_user", () => {
  assertThrows(
    () =>
      validateRequest(
        chatReq([
          { role: "user", text: "嗨" },
          { role: "ai", text: "嗯" },
        ]),
      ),
    Error,
    "invalid_chat_last_turn_must_be_user",
  );
});

Deno.test("chat 10 則上限不再由 client count 把關（改 server ledger 權威）", () => {
  // client 可少報 ai turns 繞過上限，故 validate 不得再用 client count 當閘。
  // 形狀合法即通過；真正的 10 則上限由 server preflight（ledger.ai_count）強制。
  const turns: Array<{ role: string; text: string }> = [];
  for (let i = 0; i < 10; i++) {
    turns.push({ role: "user", text: `u${i}` });
    turns.push({ role: "ai", text: `a${i}` });
  }
  turns.push({ role: "user", text: "再一句" });
  const r = validateRequest(chatReq(turns));
  assertEquals(r.mode, "chat");
  assertEquals(countAiTurns(r.turns), 10);
});

// ── debrief 專屬規則 ─────────────────────────────────────────────────

Deno.test("debrief 沒有任何 AI 回覆 → invalid_debrief_no_ai_turns", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "debrief",
        sessionId: "s",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_debrief_no_ai_turns",
  );
});

// ── persona / difficulty profile ─────────────────────────────────────

Deno.test("profile：缺 persona/difficulty → fallback slow_worker + normal", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "嗨" }]));
  assertEquals(r.profile.personaId, "slow_worker");
  assertEquals(r.profile.personaLabel, "慢熱上班族");
  assertEquals(r.profile.difficulty, "normal");
  assertEquals(r.profile.difficultyLabel, "一般");
});

Deno.test("profile：合法 persona/difficulty 通過並解析 label", () => {
  const r = validateRequest({
    mode: "chat",
    sessionId: "s1",
    personaId: "teasing_humor",
    difficulty: "challenge",
    turns: [{ role: "user", text: "今天好無聊" }],
  });

  assertEquals(r.profile.personaId, "teasing_humor");
  assertEquals(r.profile.personaLabel, "幽默吐槽型");
  assertEquals(r.profile.difficulty, "challenge");
  assertEquals(r.profile.difficultyLabel, "挑戰");
});

Deno.test("profile：非法 personaId → invalid_personaId", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        personaId: "write_your_own_prompt",
        difficulty: "normal",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_personaId",
  );
});

Deno.test("profile：非法 difficulty → invalid_difficulty", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        personaId: "slow_worker",
        difficulty: "nightmare",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_difficulty",
  );
});

// ── 陪練女孩 profile / profession / photo / name metadata ──────────────

Deno.test("profile：缺 profileId → fallback 預設陪練女孩 practice_girl_001", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "嗨" }]));
  assertEquals(r.profile.girl.profileId, "practice_girl_001");
  assertEquals(r.profile.girl.displayName, "Alice");
  assertEquals(r.profile.girl.professionId, "flight_attendant");
  // 帶 profileId 時 persona 綁定該 profile（alice = slow_worker）。
  assertEquals(r.profile.personaId, "slow_worker");
});

Deno.test("profile：合法 profileId → 解析出對應 girl，persona 綁定 profile", () => {
  const r = validateRequest({
    mode: "chat",
    sessionId: "s1",
    profileId: "practice_girl_004",
    turns: [{ role: "user", text: "嗨" }],
  });
  assertEquals(r.profile.girl.profileId, "practice_girl_004");
  assertEquals(r.profile.girl.displayName, "Mia");
  assertEquals(r.profile.girl.professionId, "barista");
  assertEquals(r.profile.personaId, "teasing_humor");
  // reaction model 與 signal style 有被組出來。
  assertEquals(r.profile.girl.reactionModel.likes.length > 0, true);
  assertEquals(r.profile.girl.signalStyle.length > 0, true);
});

Deno.test("profile：非法 profileId → invalid_profileId", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        profileId: "practice_girl_999",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_profileId",
  );
});

Deno.test("profile：非法 professionId → invalid_professionId", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        professionId: "ceo_billionaire",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_professionId",
  );
});

Deno.test("profile：非法 photoId → invalid_photoId", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        photoId: "totally_made_up_photo",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_photoId",
  );
});

Deno.test("profile：非法 nameId → invalid_nameId", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        nameId: "definitely_not_a_name",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_nameId",
  );
});

Deno.test("profile：profileId 與 professionId 不符 → invalid_profile_metadata", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        profileId: "practice_girl_004", // barista
        professionId: "flight_attendant",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_profile_metadata",
  );
});

Deno.test("profile：profileId 與 photoId 不符 → invalid_profile_metadata", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        profileId: "practice_girl_004",
        photoId: "practice_girl_001",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_profile_metadata",
  );
});

Deno.test("profile：profileId 與 nameId 不符 → invalid_profile_metadata", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        profileId: "practice_girl_004", // mia
        nameId: "alice",
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_profile_metadata",
  );
});

Deno.test("profile：profileId + 相符的 profession/photo/name → 通過", () => {
  const r = validateRequest({
    mode: "chat",
    sessionId: "s1",
    profileId: "practice_girl_001",
    professionId: "flight_attendant",
    photoId: "practice_girl_001",
    nameId: "alice",
    turns: [{ role: "user", text: "嗨" }],
  });
  assertEquals(r.profile.girl.profileId, "practice_girl_001");
});

// ── roundIndex / visiblePracticeThreadId ──────────────────────────────

Deno.test("roundIndex：缺值 → fallback 1", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "嗨" }]));
  assertEquals(r.roundIndex, 1);
});

Deno.test("roundIndex：合法正整數可超過 3 → 通過", () => {
  for (const idx of [1, 2, 3, 4, 40]) {
    const r = validateRequest({
      mode: "chat",
      sessionId: "s1",
      roundIndex: idx,
      turns: [{ role: "user", text: "嗨" }],
    });
    assertEquals(r.roundIndex, idx);
  }
});

Deno.test("roundIndex：0 → invalid_roundIndex", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        roundIndex: 0,
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_roundIndex",
  );
});

Deno.test("roundIndex：非整數 → invalid_roundIndex", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        roundIndex: 1.5,
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_roundIndex",
  );
});

Deno.test("visiblePracticeThreadId：合法字串 → 通過並保留", () => {
  const r = validateRequest({
    mode: "chat",
    sessionId: "s1",
    visiblePracticeThreadId: "local-thread-abc",
    turns: [{ role: "user", text: "嗨" }],
  });
  assertEquals(r.visiblePracticeThreadId, "local-thread-abc");
});

Deno.test("visiblePracticeThreadId：過長 → invalid_visiblePracticeThreadId", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        visiblePracticeThreadId: "x".repeat(129),
        turns: [{ role: "user", text: "嗨" }],
      }),
    Error,
    "invalid_visiblePracticeThreadId",
  );
});

Deno.test("memorySummary：合法字串 → trim 後保留", () => {
  const r = validateRequest({
    mode: "chat",
    sessionId: "s1",
    turns: [{ role: "user", text: "嗨" }],
    memorySummary: "  更早她說喜歡咖啡，也聊過論文壓力  ",
  });
  assertEquals(r.memorySummary, "更早她說喜歡咖啡，也聊過論文壓力");
});

Deno.test("memorySummary：過長或 raw image filename → invalid_memorySummary", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        turns: [{ role: "user", text: "嗨" }],
        memorySummary: "x".repeat(1001),
      }),
    Error,
    "invalid_memorySummary",
  );
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "s1",
        turns: [{ role: "user", text: "嗨" }],
        memorySummary: "更早傳過 S__42795075.jpg",
      }),
    Error,
    "invalid_memorySummary",
  );
});

// ── draw_profile 驗證 ──────────────────────────────────────────────────

Deno.test("draw：合法請求（只有 requestId）→ 通過，不需要 turns", () => {
  const r = validateDrawRequest({
    mode: "draw_profile",
    requestId: "11111111-2222-3333-4444-555555555555",
  });
  assertEquals(r.mode, "draw_profile");
  assertEquals(r.requestId, "11111111-2222-3333-4444-555555555555");
  assertEquals(r.currentProfileId, undefined);
});

Deno.test("draw：帶合法 currentProfileId / visiblePracticeThreadId → 保留", () => {
  const r = validateDrawRequest({
    mode: "draw_profile",
    requestId: "req_abc-123",
    currentProfileId: "practice_girl_001",
    visiblePracticeThreadId: "local-thread-9",
  });
  assertEquals(r.currentProfileId, "practice_girl_001");
  assertEquals(r.visiblePracticeThreadId, "local-thread-9");
});

Deno.test("draw：confirmPaidExtraCost 只認 1..1000 的整數，其他值當沒帶、也不回 400（第二刀預審 P2-2）", () => {
  for (const value of [1, 20, 1000]) {
    const r = validateDrawRequest({
      mode: "draw_profile",
      requestId: "req-1",
      confirmPaidExtra: true,
      confirmPaidExtraCost: value,
    });
    assertEquals(r.confirmPaidExtraCost, value);
  }
  for (const value of [0, -5, 1001, 20.5, "20", null, true]) {
    const r = validateDrawRequest({
      mode: "draw_profile",
      requestId: "req-1",
      confirmPaidExtra: true,
      confirmPaidExtraCost: value,
    });
    assertEquals(r.confirmPaidExtraCost, undefined, String(value));
    assertEquals(r.confirmPaidExtra, true);
  }
});

Deno.test("draw：confirmPaidExtra 只認 true，其他值當沒帶、也不回 400（抽卡額度改版 D12）", () => {
  const yes = validateDrawRequest({
    mode: "draw_profile",
    requestId: "req-1",
    confirmPaidExtra: true,
  });
  assertEquals(yes.confirmPaidExtra, true);
  for (const value of ["true", 1, false, null, {}]) {
    const r = validateDrawRequest({
      mode: "draw_profile",
      requestId: "req-1",
      confirmPaidExtra: value,
    });
    assertEquals(r.confirmPaidExtra, undefined, String(value));
    assertEquals(r.requestId, "req-1");
  }
  assertEquals(
    validateDrawRequest({ mode: "draw_profile", requestId: "req-1" })
      .confirmPaidExtra,
    undefined,
  );
});

Deno.test("draw：缺 requestId → invalid_requestId", () => {
  assertThrows(
    () => validateDrawRequest({ mode: "draw_profile" }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("draw：requestId 含非法字元 → invalid_requestId", () => {
  assertThrows(
    () =>
      validateDrawRequest({
        mode: "draw_profile",
        requestId: "bad id with space",
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("draw：requestId 過長（>64）→ invalid_requestId", () => {
  assertThrows(
    () =>
      validateDrawRequest({
        mode: "draw_profile",
        requestId: "a".repeat(65),
      }),
    Error,
    "invalid_requestId",
  );
});

Deno.test("draw：currentProfileId 非 allowlist → invalid_currentProfileId", () => {
  assertThrows(
    () =>
      validateDrawRequest({
        mode: "draw_profile",
        requestId: "req-1",
        currentProfileId: "practice_girl_999",
      }),
    Error,
    "invalid_currentProfileId",
  );
});

Deno.test("draw：currentProfileId 自由文字 → invalid_currentProfileId（堵拼裝人設）", () => {
  assertThrows(
    () =>
      validateDrawRequest({
        mode: "draw_profile",
        requestId: "req-1",
        currentProfileId: "; drop table",
      }),
    Error,
    "invalid_currentProfileId",
  );
});

Deno.test("draw：錯 mode → invalid_mode", () => {
  assertThrows(
    () => validateDrawRequest({ mode: "chat", requestId: "req-1" }),
    Error,
    "invalid_mode",
  );
});

Deno.test("draw：catalogSize 缺席 → undefined（legacy client，由切池層降級 60）", () => {
  const r = validateDrawRequest({
    mode: "draw_profile",
    requestId: "req-1",
  });
  assertEquals(r.catalogSize, undefined);
});

Deno.test("draw：catalogSize 合法正整數 → 原值保留", () => {
  const r = validateDrawRequest({
    mode: "draw_profile",
    requestId: "req-1",
    catalogSize: 100,
  });
  assertEquals(r.catalogSize, 100);
});

Deno.test("draw：catalogSize 非法（型別/小數/非正）→ 靜默降級 undefined，絕不 400", () => {
  // 400 會鎖死已裝機的舊 client（Edge 收緊必配 client clamp；這裡直接不收緊）。
  const bads: unknown[] = ["abc", "100", 1.5, 0, -1, Number.NaN, true, {}, []];
  for (const bad of bads) {
    const r = validateDrawRequest({
      mode: "draw_profile",
      requestId: "req-1",
      catalogSize: bad,
    });
    assertEquals(r.catalogSize, undefined, `catalogSize=${String(bad)} 應降級`);
  }
});

Deno.test("draw：srTicket=true → 保留（SR 限定翻牌券抽）", () => {
  const r = validateDrawRequest({
    mode: "draw_profile",
    requestId: "req-1",
    srTicket: true,
  });
  assertEquals(r.srTicket, true);
});

Deno.test("draw：srTicket 缺席/非 true → undefined，絕不 400（比照 catalogSize 寬容）", () => {
  const bads: unknown[] = [false, "true", 1, {}, [], null];
  for (const bad of bads) {
    const r = validateDrawRequest({
      mode: "draw_profile",
      requestId: "req-1",
      srTicket: bad,
    });
    assertEquals(r.srTicket, undefined, `srTicket=${String(bad)} 應忽略`);
  }
  const missing = validateDrawRequest({
    mode: "draw_profile",
    requestId: "req-1",
  });
  assertEquals(missing.srTicket, undefined);
});

Deno.test("draw：visiblePracticeThreadId 過長 → invalid_visiblePracticeThreadId", () => {
  assertThrows(
    () =>
      validateDrawRequest({
        mode: "draw_profile",
        requestId: "req-1",
        visiblePracticeThreadId: "x".repeat(129),
      }),
    Error,
    "invalid_visiblePracticeThreadId",
  );
});

Deno.test("continuationPartnerState：合法 seed → trim 後保留", () => {
  const r = validateRequest({
    mode: "chat",
    sessionId: "session-1",
    turns: [{ role: "user", text: "hi" }],
    continuationPartnerState: {
      mood: "guarded",
      innerThought: "  他剛剛有點急，\n我想先看他穩不穩。  ",
    },
  });

  assertEquals(r.continuationPartnerState, {
    mood: "guarded",
    innerThought: "他剛剛有點急， 我想先看他穩不穩。",
  });
});

Deno.test("continuationPartnerState：非法 mood / raw filename → invalid", () => {
  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "session-1",
        turns: [{ role: "user", text: "hi" }],
        continuationPartnerState: {
          mood: "hot",
          innerThought: "",
        },
      }),
    Error,
    "invalid_continuationPartnerState",
  );

  assertThrows(
    () =>
      validateRequest({
        mode: "chat",
        sessionId: "session-1",
        turns: [{ role: "user", text: "hi" }],
        continuationPartnerState: {
          mood: "guarded",
          innerThought: "看過 S__42795075.jpg",
        },
      }),
    Error,
    "invalid_continuationPartnerState",
  );
});

// ── quotedMomentRef / quotedMomentFresh（生活圈私訊引用，PR-9a／9b）─────────
// chat、hint、debrief 都收（debrief 不收 fresh）；格式不對一律當作沒帶，絕不 400。

const QUOTE_REF = "g:practice_girl_001:2026-06-18:1";

Deno.test("quotedMomentRef：chat 帶合法字串 → 保留；fresh 是 true 才一起帶", () => {
  const fresh = validateRequest({
    ...chatReq([{ role: "user", text: "這杯好喝嗎" }]),
    quotedMomentRef: QUOTE_REF,
    quotedMomentFresh: true,
  });
  assertEquals(fresh.quotedMomentRef, QUOTE_REF);
  assertEquals(fresh.quotedMomentFresh, true);

  const later = validateRequest({
    ...chatReq([{ role: "user", text: "這杯好喝嗎" }]),
    quotedMomentRef: QUOTE_REF,
  });
  assertEquals(later.quotedMomentRef, QUOTE_REF);
  assertEquals(Object.hasOwn(later, "quotedMomentFresh"), false);
});

Deno.test("quotedMomentFresh：不是嚴格的 true（字串、數字、false、null）→ 不帶", () => {
  for (const value of ["true", 1, false, null, {}]) {
    const r = validateRequest({
      ...chatReq([{ role: "user", text: "嗨" }]),
      quotedMomentRef: QUOTE_REF,
      quotedMomentFresh: value,
    });
    assertEquals(r.quotedMomentRef, QUOTE_REF, String(value));
    assertEquals(
      Object.hasOwn(r, "quotedMomentFresh"),
      false,
      JSON.stringify(value),
    );
  }
});

Deno.test("quotedMomentRef：80 字剛好收，81 字當作沒帶", () => {
  const at = validateRequest({
    ...chatReq([{ role: "user", text: "嗨" }]),
    quotedMomentRef: "x".repeat(80),
  });
  assertEquals(at.quotedMomentRef, "x".repeat(80));

  const over = validateRequest({
    ...chatReq([{ role: "user", text: "嗨" }]),
    quotedMomentRef: "x".repeat(81),
    quotedMomentFresh: true,
  });
  assertEquals(Object.hasOwn(over, "quotedMomentRef"), false);
  assertEquals(Object.hasOwn(over, "quotedMomentFresh"), false);
});

Deno.test("quotedMomentRef：不是字串或是空字串 → 當作沒帶（fresh 也丟），絕不 400", () => {
  for (const value of [123, "", null, {}, ["g:x"], true]) {
    const r = validateRequest({
      ...chatReq([{ role: "user", text: "嗨" }]),
      quotedMomentRef: value,
      quotedMomentFresh: true,
    });
    assertEquals(
      Object.hasOwn(r, "quotedMomentRef"),
      false,
      JSON.stringify(value),
    );
    assertEquals(Object.hasOwn(r, "quotedMomentFresh"), false);
  }
});

Deno.test("quotedMomentFresh：沒帶 ref 只帶 fresh → 兩個都不帶", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "嗨" }]),
    quotedMomentFresh: true,
  });
  assertEquals(Object.hasOwn(r, "quotedMomentRef"), false);
  assertEquals(Object.hasOwn(r, "quotedMomentFresh"), false);
});

Deno.test("quotedMomentRef：hint 也收（PR-9b），fresh 是 true 才一起帶（引用列還掛著）", () => {
  const turns = [
    { role: "user" as const, text: "hi" },
    { role: "ai" as const, text: "hello" },
  ];
  const fresh = validateRequest({
    ...hintReq(turns),
    quotedMomentRef: QUOTE_REF,
    quotedMomentFresh: true,
  });
  assertEquals(fresh.quotedMomentRef, QUOTE_REF);
  assertEquals(fresh.quotedMomentFresh, true);

  const later = validateRequest({
    ...hintReq(turns),
    quotedMomentRef: QUOTE_REF,
    quotedMomentFresh: "true",
  });
  assertEquals(later.quotedMomentRef, QUOTE_REF);
  assertEquals(Object.hasOwn(later, "quotedMomentFresh"), false);
});

Deno.test("quotedMomentRef：hint 的預先準備（prefetch）也收，跟正式請求同一套", () => {
  const r = validateRequest({
    ...hintReq([
      { role: "user", text: "hi" },
      { role: "ai", text: "hello" },
    ]),
    requestId: "hint-prefetch-1",
    prefetch: true,
    quotedMomentRef: QUOTE_REF,
  });
  assertEquals(r.prefetch, true);
  assertEquals(r.quotedMomentRef, QUOTE_REF);
  assertEquals(Object.hasOwn(r, "quotedMomentFresh"), false);
});

Deno.test("quotedMomentRef：debrief 也收（PR-9b），但 fresh 一律丟掉（拆解時都是稍早回過）", () => {
  const debrief = validateRequest({
    ...debriefReq(validHintTurns()),
    quotedMomentRef: QUOTE_REF,
    quotedMomentFresh: true,
  });
  assertEquals(debrief.quotedMomentRef, QUOTE_REF);
  assertEquals(Object.hasOwn(debrief, "quotedMomentFresh"), false);
});

Deno.test("quotedMomentRef：hint、debrief 格式不對一樣當作沒帶，絕不 400", () => {
  const hintTurns = [
    { role: "user" as const, text: "hi" },
    { role: "ai" as const, text: "hello" },
  ];
  for (const value of [123, "", "x".repeat(81), null, ["g:x"]]) {
    const hint = validateRequest({
      ...hintReq(hintTurns),
      quotedMomentRef: value,
      quotedMomentFresh: true,
    });
    assertEquals(Object.hasOwn(hint, "quotedMomentRef"), false);
    assertEquals(Object.hasOwn(hint, "quotedMomentFresh"), false);
    const debrief = validateRequest({
      ...debriefReq(validHintTurns()),
      quotedMomentRef: value,
    });
    assertEquals(Object.hasOwn(debrief, "quotedMomentRef"), false);
  }
});

Deno.test("quotedMomentRef：沒帶時回傳物件沒有這兩個鍵（舊請求的形狀不變）", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "嗨" }]));
  assertEquals(Object.hasOwn(r, "quotedMomentRef"), false);
  assertEquals(Object.hasOwn(r, "quotedMomentFresh"), false);
});

// ── circleFootprintConsent（PR-10：App 確認他同意新版才帶）─────────────

Deno.test("circleFootprintConsent：chat 帶嚴格的 true 才保留", () => {
  const r = validateRequest({
    ...chatReq([{ role: "user", text: "嗨" }]),
    circleFootprintConsent: true,
  });
  assertEquals(r.circleFootprintConsent, true);
});

Deno.test("circleFootprintConsent：不是嚴格的 true 一律當沒帶、回傳沒有這個鍵，絕不 400", () => {
  for (const value of ["true", 1, false, null, {}, [], "yes", 0]) {
    const r = validateRequest({
      ...chatReq([{ role: "user", text: "嗨" }]),
      circleFootprintConsent: value,
    });
    assertEquals(Object.hasOwn(r, "circleFootprintConsent"), false);
  }
});

Deno.test("circleFootprintConsent：hint、debrief 帶了也丟掉（這版只有聊天讀足跡）", () => {
  const hint = validateRequest({
    ...hintReq(validHintTurns()),
    circleFootprintConsent: true,
  });
  assertEquals(Object.hasOwn(hint, "circleFootprintConsent"), false);
  const debrief = validateRequest({
    ...debriefReq(validHintTurns()),
    circleFootprintConsent: true,
  });
  assertEquals(Object.hasOwn(debrief, "circleFootprintConsent"), false);
});

Deno.test("circleFootprintConsent：沒帶時回傳物件沒有這個鍵（舊請求的形狀不變）", () => {
  const r = validateRequest(chatReq([{ role: "user", text: "嗨" }]));
  assertEquals(Object.hasOwn(r, "circleFootprintConsent"), false);
});
