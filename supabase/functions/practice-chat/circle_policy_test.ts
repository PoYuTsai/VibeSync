// 生活圈回應者、決策閘與延遲的測試（規格 3.2、7.3–7.5）。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_AI_REPLIES_PER_THREAD_PER_DAY,
  CIRCLE_REPLY_DELAY_MAX_MINUTES,
  circleDepthFactor,
  type CircleGateInput,
  circlePickResponder,
  circleReplyDelayMinutes,
  circleReplyGate,
} from "./circle_policy.ts";

const BASE: CircleGateInput = {
  userId: "user-1",
  replyId: "reply-1",
  responderKind: "her",
  dayPart: "afternoon",
  aiRepliesInBranch: 0,
  aiRepliesTodayInThread: 0,
  crude: false,
  hostile: false,
};

function replyRate(input: Partial<CircleGateInput>, samples = 4000): number {
  let replies = 0;
  for (let index = 0; index < samples; index++) {
    if (
      circleReplyGate({ ...BASE, ...input, replyId: `reply-${index}` })
        .decision === "reply"
    ) replies++;
  }
  return replies / samples;
}

Deno.test("深度係數：0→1.0、1→0.8、2→0.6、3→0.45、4 以上→0.3", () => {
  assertEquals([0, 1, 2, 3, 4, 9].map(circleDepthFactor), [
    1.0,
    0.8,
    0.6,
    0.45,
    0.3,
    0.3,
  ]);
});

Deno.test("歧視貶稱：所有回應者 ignore 並記 public_hostile；粗俗詞：ignore，對她記 boundary", () => {
  for (const responderKind of ["her", "passerby", "city"] as const) {
    const hostile = circleReplyGate({ ...BASE, responderKind, hostile: true });
    assertEquals([hostile.decision, hostile.publicHostile, hostile.boundary], [
      "ignore",
      true,
      false,
    ]);
    const crude = circleReplyGate({ ...BASE, responderKind, crude: true });
    assertEquals([crude.decision, crude.boundary], [
      "ignore",
      responderKind === "her",
    ]);
  }
});

Deno.test("同一串、同一使用者、同一天，AI 最多回 6 次", () => {
  const result = circleReplyGate({
    ...BASE,
    aiRepliesTodayInThread: CIRCLE_AI_REPLIES_PER_THREAD_PER_DAY,
  });
  assertEquals(result.decision, "ignore");
});

Deno.test("同一則重試結果不變", () => {
  assertEquals(circleReplyGate(BASE), circleReplyGate(BASE));
});

Deno.test("她的回覆機率照 3.2 的表，深度與上班時段會降低", () => {
  const close = (actual: number, expected: number) =>
    assert(Math.abs(actual - expected) < 0.04, `${actual} vs ${expected}`);
  close(replyRate({ herRelationship: "stranger" }), 0.35);
  close(replyRate({ herRelationship: "personal" }), 0.60);
  close(replyRate({ herRelationship: "flirt" }), 0.75);
  close(replyRate({ herRelationship: "flirt", herGuarded: true }), 0.10);
  close(replyRate({ herRelationship: "flirt", aiRepliesInBranch: 2 }), 0.45);
  close(replyRate({ herRelationship: "flirt", herWorking: true }), 0.45);
});

Deno.test("路人用名冊的 replyRate；深夜非夜貓型減半；城市帳號 0.2", () => {
  const close = (actual: number, expected: number) =>
    assert(Math.abs(actual - expected) < 0.04, `${actual} vs ${expected}`);
  close(replyRate({ responderKind: "passerby", passerbyReplyRate: 0.6 }), 0.6);
  close(
    replyRate({
      responderKind: "passerby",
      passerbyReplyRate: 0.6,
      dayPart: "late_night",
    }),
    0.3,
  );
  close(
    replyRate({
      responderKind: "passerby",
      passerbyReplyRate: 0.6,
      dayPart: "late_night",
      nightOwl: true,
    }),
    0.6,
  );
  close(replyRate({ responderKind: "city" }), 0.2);
});

Deno.test("誰來回：自己的回覆不允許；她的貼文一定是她；路人貼文 15% 換人插話", () => {
  const base = {
    userId: "u",
    replyId: "r",
    targetAuthorId: "pb_001",
    otherParticipants: ["pb_002", "pb_003"],
  };
  assertEquals(circlePickResponder({ ...base, targetKind: "own_reply" }), null);
  let swaps = 0;
  for (let index = 0; index < 4000; index++) {
    const her = circlePickResponder({
      ...base,
      replyId: `r${index}`,
      targetKind: "her_post",
      targetAuthorId: "practice_girl_001",
    });
    assertEquals(her, { responderId: "practice_girl_001", swapped: false });
    const ai = circlePickResponder({
      ...base,
      replyId: `r${index}`,
      targetKind: "ai_reply",
    });
    assertEquals(ai?.swapped, false);
    const passerby = circlePickResponder({
      ...base,
      replyId: `r${index}`,
      targetKind: "passerby_post",
    })!;
    if (passerby.swapped) {
      swaps++;
      assert(["pb_002", "pb_003"].includes(passerby.responderId));
    }
  }
  assert(Math.abs(swaps / 4000 - 0.15) < 0.03, `swap rate ${swaps / 4000}`);
});

Deno.test("延遲照 7.5 的表，最長 14 小時", () => {
  for (let index = 0; index < 500; index++) {
    const base = { userId: "u", replyId: `r${index}` };
    const day = circleReplyDelayMinutes({
      ...base,
      responderKind: "passerby",
      dayPart: "afternoon",
      taipeiHour: 15,
    });
    assert(day >= 1 && day <= 30, `passerby day ${day}`);
    const owl = circleReplyDelayMinutes({
      ...base,
      responderKind: "passerby",
      dayPart: "late_night",
      taipeiHour: 1,
      nightOwl: true,
    });
    assert(owl >= 1 && owl <= 20, `night owl ${owl}`);
    const sleepy = circleReplyDelayMinutes({
      ...base,
      responderKind: "passerby",
      dayPart: "late_night",
      taipeiHour: 1,
    });
    assert(sleepy >= 30 && sleepy <= 180, `passerby late ${sleepy}`);
    const her = circleReplyDelayMinutes({
      ...base,
      responderKind: "her",
      dayPart: "afternoon",
      taipeiHour: 15,
    });
    assert(her >= 10 && her <= 90, `her day ${her}`);
    const herLate = circleReplyDelayMinutes({
      ...base,
      responderKind: "her",
      dayPart: "late_night",
      taipeiHour: 23,
    });
    assert(herLate >= 9 * 60 && herLate <= 11 * 60, `her late ${herLate}`);
    const city = circleReplyDelayMinutes({
      ...base,
      responderKind: "city",
      dayPart: "late_night",
      taipeiHour: 23,
    });
    assert(
      city >= 10 * 60 && city <= CIRCLE_REPLY_DELAY_MAX_MINUTES,
      `city late ${city}`,
    );
  }
});
