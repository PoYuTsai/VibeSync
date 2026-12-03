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
import { dayPartFor, type TaipeiDayPart } from "./time_context.ts";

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

Deno.test("歧視貶稱：所有回應者 ignore 並記 public_hostile；粗俗詞：ignore，對她記 boundary；兩個都命中兩個都記", () => {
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
    // 兩個都命中：兩個都記（對她的 boundary 不因為有貶稱就不記）。
    const both = circleReplyGate({
      ...BASE,
      responderKind,
      crude: true,
      hostile: true,
    });
    assertEquals([both.decision, both.publicHostile, both.boundary], [
      "ignore",
      true,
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

Deno.test("她上班或輪班中：延到這一段安靜時段結束再加 0–120 分鐘；結束時已經是深夜就照深夜那一欄；照分鐘算", () => {
  const her = (
    taipeiHour: number,
    taipeiMinute: number,
    herQuietDayParts: TaipeiDayPart[],
    replyId: string,
    nightOwl = false,
  ) =>
    circleReplyDelayMinutes({
      userId: "u",
      replyId,
      responderKind: "her",
      dayPart: dayPartFor(taipeiHour),
      taipeiHour,
      taipeiMinute,
      nightOwl,
      herQuietDayParts,
    });
  const within = (minutes: number, min: number, max: number, label: string) =>
    assert(minutes >= min && minutes <= max, `${label}: ${minutes}`);
  const DAY_JOB: TaipeiDayPart[] = ["morning", "afternoon"];
  const SALON: TaipeiDayPart[] = ["afternoon", "early_evening"];
  const TUTOR: TaipeiDayPart[] = ["early_evening", "evening"];
  const BAR: TaipeiDayPart[] = ["evening", "late_night"];
  const seen = new Set<number>();
  for (let index = 0; index < 300; index++) {
    const id = `r${index}`;
    // 日班 09:30：中午不安靜，午休才回（11:00–13:00）。
    within(her(9, 30, DAY_JOB, id), 90, 210, "日班早上");
    // 日班 15:00：17 點下班後（17:00–19:00）。
    within(her(15, 0, DAY_JOB, id), 120, 240, "日班下午");
    // 日班 10:59：一分鐘後就午休，也不會比沒上班時回得快（至少 10 分鐘）。
    within(her(10, 59, DAY_JOB, id), 10, 121, "日班 10:59");
    // 日班 12:00 午休：不算上班，10–90 分鐘。
    within(her(12, 0, DAY_JOB, id), 10, 90, "日班午休");
    // 髮型師 17:30、18:05：19 點下班後（19:00–21:00）。之前一律 14 小時。
    within(her(17, 30, SALON, id), 90, 210, "髮型師 17:30");
    within(her(18, 5, SALON, id), 55, 175, "髮型師 18:05");
    seen.add(her(18, 5, SALON, id));
    // 家教 20:00：23 點下課已經是深夜。作息規律延到隔天早上 8–10 點；夜貓型下課後 5–30 分鐘。
    within(her(20, 0, TUTOR, id), 12 * 60, 14 * 60, "家教 20:00");
    within(her(20, 0, TUTOR, id, true), 185, 210, "夜貓家教 20:00");
    // 22:30：隔天 8:00–10:00（照分鐘算，不會晚到 10:30）。
    within(her(22, 30, TUTOR, id), 570, 690, "家教 22:30");
    // 17:30：到隔天 8 點超過 14 小時，照上限（隔天 07:30）。
    assertEquals(
      her(17, 30, TUTOR, id),
      CIRCLE_REPLY_DELAY_MAX_MINUTES,
      "家教 17:30",
    );
    // 調酒師（夜貓）22:00：23 點起照深夜那一欄（23:05–23:30），跟 23:30 送出的一樣快。
    within(her(22, 0, BAR, id, true), 65, 90, "調酒師 22:00");
    within(
      circleReplyDelayMinutes({
        userId: "u",
        replyId: id,
        responderKind: "her",
        dayPart: "late_night",
        taipeiHour: 23,
        taipeiMinute: 30,
        nightOwl: true,
        herQuietDayParts: BAR,
      }),
      5,
      30,
      "調酒師 23:30",
    );
    // 深夜作息規律照分鐘算：23:45 送出，隔天 8:00–10:00。
    within(
      circleReplyDelayMinutes({
        userId: "u",
        replyId: id,
        responderKind: "her",
        dayPart: "late_night",
        taipeiHour: 23,
        taipeiMinute: 45,
        herQuietDayParts: DAY_JOB,
      }),
      495,
      615,
      "深夜 23:45",
    );
  }
  assert(seen.size > 50, `延遲隨種子變化（${seen.size} 種）`);
});
