// 生活圈審稿關卡的自測（零網路）：解析一律「看不懂就不通過」，呼叫失敗也不通過。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  buildCircleReviewMessages,
  CIRCLE_REVIEW_VIOLATIONS,
  circleReviewViolationCodes,
  parseCircleReview,
  runCircleReview,
} from "./circle_review.ts";
import { type DeepSeekArgs, DeepSeekCallError } from "./deepseek.ts";

const USAGE = {
  promptTokens: 900,
  promptCacheHitTokens: 0,
  promptCacheMissTokens: 900,
  completionTokens: 30,
};

Deno.test("parseCircleReview：只有 ok 而且沒有違規才通過", () => {
  assertEquals(parseCircleReview('{"ok": true, "violations": []}'), {
    ok: true,
    violations: [],
  });
  assertEquals(
    parseCircleReview('```json\n{"ok": true, "violations": []}\n```').ok,
    true,
  );
  assertEquals(parseCircleReview('{"ok": true, "violations": ["slur"]}'), {
    ok: false,
    violations: ["slur"],
  });
  assertEquals(parseCircleReview('{"ok": false, "violations": []}'), {
    ok: false,
    violations: ["not_ok"],
  });
  for (
    const raw of [
      "",
      "not json",
      "[]",
      '{"ok": "yes", "violations": []}',
      '{"ok": true}',
    ]
  ) {
    assertEquals(parseCircleReview(raw), {
      ok: false,
      violations: ["unreadable"],
    }, raw);
  }
});

Deno.test("parseCircleReview：違規清單裡有任何一項不是字串，整份當成讀不懂（#135 主審 P2）", () => {
  for (
    const raw of [
      '{"ok": true, "violations": [{"code": "slur"}]}',
      '{"ok": true, "violations": [null]}',
      '{"ok": true, "violations": [1]}',
      '{"ok": true, "violations": [["slur"]]}',
      '{"ok": true, "violations": ["slur", {"code": "x"}]}',
      '{"ok": false, "violations": [null]}',
      '{"ok": true, "violations": "slur"}',
      '{"ok": true, "violations": null}',
    ]
  ) {
    assertEquals(parseCircleReview(raw), {
      ok: false,
      violations: ["unreadable"],
    }, raw);
  }
  // 全部是字串的照舊：空的才通過，有違規就帶回違規代碼。
  assertEquals(
    parseCircleReview('{"ok": true, "violations": ["slur", "doxx"]}'),
    {
      ok: false,
      violations: ["slur", "doxx"],
    },
  );
});

Deno.test("circleReviewViolationCodes：log 只留認得的代碼，其他一律 other，不帶模型寫的原文（PR-7c 預審 P3-2）", () => {
  assertEquals(
    circleReviewViolationCodes([
      "slur",
      " Contact ",
      "contact: 使用者的 LINE 是 my_line_id_123",
      "slurs",
      "real_name（王小明）",
      "unreadable",
      "model_error",
      "not_ok",
      "使用者說 abc",
      "",
    ]),
    ["slur", "contact", "other", "real_name", "unreadable", "model_error", "not_ok"],
  );
  // 每個違規代碼本身都認得。
  assertEquals(
    circleReviewViolationCodes([...CIRCLE_REVIEW_VIOLATIONS]),
    [...CIRCLE_REVIEW_VIOLATIONS],
  );
  assertEquals(circleReviewViolationCodes([]), []);
});

Deno.test("runCircleReview：記帳的呼叫時刻看注入的時鐘", async () => {
  const at = Date.parse("2026-12-10T15:50:00Z");
  const run = await runCircleReview({
    callDeepSeek: () =>
      Promise.resolve({ text: '{"ok": true, "violations": []}', usage: USAGE }),
    apiKey: "k",
    domain: "D02",
    texts: ["x"],
    now: () => at,
  });
  assertEquals(run.calledAt.getTime(), at);
});

Deno.test("審稿 prompt：列出全部違規代碼、題材的專屬規則，要審的文字逐則編號", () => {
  const [system, user] = buildCircleReviewMessages({
    domain: "D06",
    texts: ["第一則", "第二則"],
  });
  for (const code of CIRCLE_REVIEW_VIOLATIONS) {
    assert(system.content.includes(`- ${code}：`));
  }
  assert(user.content.includes("」不可以寫：點名政治人物或政黨"));
  assert(user.content.includes("1. 第一則\n2. 第二則"));
  // 共用規則逐字固定（吃得到快取）。
  assertEquals(
    buildCircleReviewMessages({ domain: "D02", texts: ["x"] })[0].content,
    system.content,
  );
});

Deno.test("runCircleReview：參數固定（jsonMode、溫度 0）；呼叫失敗一律不通過，帶回用量", async () => {
  let seen: DeepSeekArgs | null = null;
  const pass = await runCircleReview({
    callDeepSeek: (args) => {
      seen = args;
      return Promise.resolve({
        text: '{"ok": true, "violations": []}',
        usage: USAGE,
      });
    },
    apiKey: "k",
    domain: "D05",
    texts: ["存股好累"],
  });
  assertEquals(pass.ok, true);
  assertEquals(pass.usage, USAGE);
  assertEquals(seen!.jsonMode, true);
  assertEquals(seen!.temperature, 0);
  assertEquals(seen!.maxTokens, 120);

  const truncated = await runCircleReview({
    callDeepSeek: () =>
      Promise.reject(new DeepSeekCallError("deepseek_max_tokens", USAGE)),
    apiKey: "k",
    domain: "D05",
    texts: ["x"],
  });
  assertEquals([truncated.ok, truncated.violations, truncated.usage], [false, [
    "model_error",
  ], USAGE]);

  const timeout = await runCircleReview({
    callDeepSeek: () => Promise.reject(new Error("deepseek_timeout")),
    apiKey: "k",
    domain: "D05",
    texts: ["x"],
  });
  assertEquals([timeout.ok, timeout.usage], [false, null]);
});

Deno.test("審稿 prompt：爆文串另外套的專屬規則、這次可能出現的虛構名稱都附上（不然虛構藝人會被當成真人）", () => {
  const [, user] = buildCircleReviewMessages({
    domain: "D13",
    extraRuleDomains: ["D02", "D05"],
    fictionalNames: ["星河七子", "阿哲", "阿哲"],
    texts: ["x"],
  });
  assert(user.content.includes("不可以寫：歧視字眼與貶稱"));
  assert(user.content.includes("不可以寫：個股名稱與代號"));
  assert(
    user.content.includes(
      "這次可能出現的虛構名稱（不是真人或真實品牌）：星河七子、阿哲\n",
    ),
  );
});
