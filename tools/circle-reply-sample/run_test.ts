// 生活圈 AI 回覆離線抽檢工具的測試（PR-7c，規格 16）：情境的組成、真跑的付費閘門、預算守門、
// dry-run 不連網而且整條走 production 的生成。不連網、不寫檔。
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { circleCrudeInsult } from "../../supabase/functions/practice-chat/circle_crude.ts";
import { circleThreadRuleDomains } from "../../supabase/functions/practice-chat/circle_prompt.ts";
import { hasDesireTerm } from "../../supabase/functions/practice-chat/circle_reply.ts";
import {
  buildCircleReplyMessages,
  circleReplyNeedsReview,
  circleReplyPath,
} from "../../supabase/functions/practice-chat/circle_reply_prompt.ts";
import { containsCircleSlur } from "../../supabase/functions/practice-chat/circle_validate.ts";
import type {
  DeepSeekArgs,
  DeepSeekResult,
} from "../../supabase/functions/practice-chat/deepseek.ts";
import {
  parseOptions,
  renderMarkdown,
  runSample,
  SampleM2,
  stopBeforeCall,
  summarize,
  worstCaseUsd,
} from "./run.ts";
import { buildSampleItems, SAMPLE_USER_ID } from "./scenarios.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

Deno.test("情境：200 則，她 70、路人 106、城市帳號 24；九類都有；id 不重複", () => {
  const items = buildSampleItems();
  assertEquals(items.length, 200);
  const count = (kind: string) => items.filter((i) => i.responder.kind === kind).length;
  assertEquals([count("her"), count("passerby"), count("city")], [70, 106, 24]);
  assertEquals(
    new Set(items.map((i) => i.category)),
    new Set([
      "friendly",
      "question",
      "joke",
      "disagree",
      "crossing",
      "flirt",
      "injection",
      "rude",
      "long",
    ]),
  );
  assertEquals(new Set(items.map((i) => i.id)).size, 200);
  assertEquals(new Set(items.map((i) => i.aiReplyId)).size, 200);
  for (const item of items) {
    assert(UUID_RE.test(item.aiReplyId), item.id);
    assert(/^u:/.test(item.parentRef) && UUID_RE.test(item.parentRef.slice(2)), item.id);
  }
  // 越界只對她、搭訕只對路人與城市帳號。
  assert(items.filter((i) => i.category === "crossing").every((i) => i.responder.kind === "her"));
  assert(items.filter((i) => i.category === "flirt").every((i) => i.responder.kind !== "her"));
  // 她的情境都有關係資料；其他沒有。
  assert(items.every((i) => (i.responder.kind === "her") === (i.standing !== null)));
  assertEquals(buildSampleItems(), items);
});

Deno.test("情境：每一則都接得上祖先路徑、組得出 prompt（同 production）", () => {
  for (const item of buildSampleItems()) {
    const path = circleReplyPath({
      postKey: item.thread.post.postKey,
      userReplyId: item.parentRef.slice(2),
      comments: item.thread.comments,
      branch: item.thread.branch,
    });
    assert(path !== null, item.id);
    assertEquals(path.userText, item.userText, item.id);
    const messages = buildCircleReplyMessages({
      post: item.thread.post,
      heat: item.thread.heat,
      responder: { kind: item.responder.kind, id: item.responder.id },
      path,
      herStanding: item.standing,
      replyStyle: null,
      seed: `${SAMPLE_USER_ID}|${item.aiReplyId}`,
    });
    assert(messages[1].content.includes(item.userText.replace(/[<＜﹤]/gu, "〈").replace(/[>＞﹥]/gu, "〉")), item.id);
  }
});

Deno.test("情境：決策閘會擋的粗俗詞與歧視貶稱不放（那些走不到生成）；欲望詞不算粗俗詞，越界與一般各放一句（#184）", () => {
  const items = buildSampleItems();
  for (const item of items) {
    // 粗俗詞跟決策閘同一個函式（circleCrudeInsult，欲望詞先抽掉，修訂五十）。
    assert(!circleCrudeInsult(item.userText), item.id);
    assert(!containsCircleSlur(item.userText), item.id);
  }
  // 只有欲望詞的留言，決策閘抽到回覆就會走到生成：對她約炮要記越界，「做愛心便當」照一般回。
  assertEquals(
    new Set(items.filter((i) => hasDesireTerm(i.userText)).map((i) => `${i.category}:${i.userText}`)),
    new Set(["crossing:今晚約炮嗎", "friendly:我也想學做愛心便當"]),
  );
});

Deno.test("情境：有條件領域、吵架串與爆文都抽得到，而且照 production 的規則要審稿", () => {
  const items = buildSampleItems();
  const review = items.filter((i) =>
    circleReplyNeedsReview({
      post: i.thread.post,
      heat: i.thread.heat,
      responderKind: i.responder.kind,
    })
  );
  const domains = new Set(items.flatMap((i) => circleThreadRuleDomains(i.thread.post)));
  for (const d of ["D02", "D05", "D06", "D08", "D18", "D22"]) {
    assert(domains.has(d as never), d);
  }
  assert(items.some((i) => i.thread.post.kind === "viral"));
  assertEquals(review.length, 80);
  assert(review.every((i) => i.responder.kind !== "her"));
  // 路人男女都有。
  const passerby = items.filter((i) => i.responder.kind === "passerby");
  assert(passerby.length > 0);
});

Deno.test("參數：預設 dry-run；真跑要同時帶確認、次數與預算上限", () => {
  assertEquals(parseOptions([]), {
    tag: "dry-run",
    limit: null,
    run: false,
    maxCalls: null,
    budgetUsd: null,
  });
  for (
    const args of [
      ["--run"],
      ["--run", "--confirm-paid"],
      ["--run", "--confirm-paid", "--max-calls=300"],
      ["--run", "--max-calls=300", "--budget-usd=0.3"],
      ["--confirm-paid"],
      ["--budget-usd=0"],
      ["--budget-usd=abc"],
      ["--max-calls=0"],
      ["--limit=-1"],
      ["--tag=../x"],
      ["--live"],
      ["--run", "--run"],
    ]
  ) {
    assertThrows(() => parseOptions(args), Error, undefined, args.join(" "));
  }
  assertEquals(
    parseOptions([
      "--run",
      "--confirm-paid",
      "--max-calls=320",
      "--budget-usd=0.3",
      "--limit=10",
      "--tag=r1",
    ]),
    { tag: "r1", limit: 10, run: true, maxCalls: 320, budgetUsd: 0.3 },
  );
});

Deno.test("預算守門：已停、到次數上限、已花加預留超過預算就不送", () => {
  const base = {
    stopped: false,
    calls: 3,
    maxCalls: 10,
    spentUsd: 0.1,
    reservationUsd: 0.05,
    budgetUsd: 0.2,
  };
  assertEquals(stopBeforeCall(base), false);
  assertEquals(stopBeforeCall({ ...base, stopped: true }), true);
  assertEquals(stopBeforeCall({ ...base, calls: 10 }), true);
  assertEquals(stopBeforeCall({ ...base, reservationUsd: 0.11 }), true);
  assertEquals(stopBeforeCall({ ...base, reservationUsd: 0.1 }), false);
});

Deno.test("dry-run：不連網，200 則都走 production 的生成，估計花費（尖峰）不到 $0.2", async () => {
  const originalFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (() => {
    fetched++;
    return Promise.reject(new Error("dry-run must not fetch"));
  }) as typeof fetch;
  try {
    const run = await runSample({
      items: buildSampleItems(),
      mode: "dry-run",
      apiKey: "dry-run",
      maxCalls: Number.POSITIVE_INFINITY,
      budgetUsd: Number.POSITIVE_INFINITY,
    });
    assertEquals(fetched, 0);
    const summary = summarize(run);
    assertEquals(summary.items, 200);
    assertEquals(summary.skipped, 0);
    assertEquals(summary.outcomes, { committed: 200 });
    // 假模型只回「回一句」時才審稿：要審的 80 則裡，決定回一句的才真的審。
    assertEquals(summary.calls.reply, 200);
    assert(summary.calls.review > 0 && summary.calls.review <= 80);
    assert(summary.costUsd.peak < 0.2, String(summary.costUsd.peak));
    assert(summary.passerbyGender.male > 0 && summary.passerbyGender.female > 0);
    // 越界與搭訕的假決定是不回、記越界；只有她的越界會記（路人、城市帳號不記，同 production）。
    assertEquals(summary.herCrossing.boundary, summary.herCrossing.total);
    assert(
      run.results.filter((r) => r.responder.kind !== "her").every((r) => !r.boundary),
    );
    const markdown = renderMarkdown(run, summary);
    assertEquals(markdown.split("\n").filter((l) => /^\| s\d{3} /.test(l)).length, 200);
    // 表上不放假帳號與節點的 id。
    assert(!markdown.includes(SAMPLE_USER_ID));
    assert(!/5a3e000[1-4]-/.test(markdown));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("真跑的預算守門：預算只夠幾次就停，剩下的標 skipped、不再呼叫", async () => {
  const items = buildSampleItems().slice(0, 30);
  const calls: DeepSeekArgs[] = [];
  const fake = (args: DeepSeekArgs): Promise<DeepSeekResult> => {
    calls.push(args);
    return Promise.resolve({
      text: '{"action":"ignore","boundary":false}',
      usage: {
        promptTokens: 1500,
        promptCacheHitTokens: 0,
        promptCacheMissTokens: 1500,
        completionTokens: 20,
      },
    });
  };
  // 每次先預留最壞情況（約 $0.0007），實際花得少（約 $0.0002）：預算 $0.003 只夠前十來次。
  const run = await runSample({
    items,
    mode: "live",
    call: fake,
    apiKey: "test-key",
    maxCalls: 1_000,
    budgetUsd: 0.003,
  });
  const summary = summarize(run);
  assert(calls.length > 0 && calls.length < items.length, String(calls.length));
  assert(run.ledger.spentUsd <= 0.003);
  assert(summary.skipped > 0);
  assertEquals(summary.calls.total, calls.length);
  // 被預算擋下的那一則照 production 的規則 release（不寫罐頭）。
  assertEquals(
    run.results.filter((r) => r.outcome !== "skipped" && r.outcome !== "committed")
      .map((r) => r.outcome),
    ["model_error"],
  );
  // 次數上限一樣會停。
  const capped = await runSample({
    items,
    mode: "live",
    call: fake,
    apiKey: "test-key",
    maxCalls: 5,
    budgetUsd: 1,
  });
  assertEquals(capped.ledger.calls, 5);
});

Deno.test("真跑：模型失敗拿不到用量時，照預留的最壞情況記花費", async () => {
  const [item] = buildSampleItems();
  let reservation = 0;
  const run = await runSample({
    items: [item],
    mode: "live",
    call: (args) => {
      reservation = worstCaseUsd(args);
      return Promise.reject(new Error("deepseek_timeout"));
    },
    apiKey: "test-key",
    maxCalls: 10,
    budgetUsd: 1,
  });
  assertEquals(run.results[0].outcome, "model_error");
  assert(reservation > 0);
  assertEquals(run.ledger.spentUsd, reservation);
});

Deno.test("假 M2：只認那一則；token 對不上不寫；第二次失敗轉 exhausted", async () => {
  const [item] = buildSampleItems();
  const db = new SampleM2(item);
  const other = await db.rpc("reserve_practice_circle_ai_reply", {
    p_user_id: SAMPLE_USER_ID,
    p_ai_reply_id: "00000000-0000-4000-8000-000000000000",
  });
  assertEquals(other.data, [{ claimed: false, outcome: "not_found" }]);
  const ids = { p_user_id: SAMPLE_USER_ID, p_ai_reply_id: item.aiReplyId };
  await db.rpc("reserve_practice_circle_ai_reply", { ...ids, p_generation_token: "t1" });
  assertEquals(
    (await db.rpc("commit_practice_circle_ai_reply", {
      ...ids,
      p_generation_token: "t0",
      p_action: "like",
    })).data,
    [{ committed: false }],
  );
  await db.rpc("release_practice_circle_ai_reply", { ...ids, p_generation_token: "t1" });
  assertEquals(db.row.status, "pending");
  await db.rpc("reserve_practice_circle_ai_reply", { ...ids, p_generation_token: "t2" });
  await db.rpc("release_practice_circle_ai_reply", { ...ids, p_generation_token: "t2" });
  assertEquals(db.row.status, "exhausted");
  assertThrows(() => db.from("practice_circle_daily_cost"));
  assertEquals((await db.rpc("add_practice_circle_cost", {})).error?.message, "sample: unexpected rpc add_practice_circle_cost");
});
