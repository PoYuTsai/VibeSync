// 生活圈全域生成的 mock 測試（零網路、零真 DB）：用記憶體版的 M1 假 DB 與假 DeepSeek
// 驗證生成流程的決策：先扣審稿帳本、保險絲、每次認領用新 token、逐則接住錯誤、只發文字。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { addDaysToIsoDate } from "./circle_calendar.ts";
import {
  circleCanonicalPlan,
  type CircleGenerationConfig,
  type CircleGenerationDeps,
  circlePostedAt,
  type CircleThreadTarget,
  fillCirclePosts,
  fillCircleThreads,
  parseCircleGenerationConfig,
} from "./circle_generate.ts";
import { circlePasserby, isCircleAuthorId } from "./circle_roster.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import { circleDailyPlan, circlePostKey } from "./circle_schedule.ts";
import {
  circleThreadCast,
  circleThreadHeat,
  circleThreadSkeleton,
} from "./circle_thread_plan.ts";
import { circleViralPost } from "./circle_viral_posts.ts";
import type { CircleStoredComment } from "./circle_db_contract.ts";
import {
  type DeepSeekArgs,
  DeepSeekCallError,
  type DeepSeekResult,
} from "./deepseek.ts";

type Params = Record<string, unknown>;

// ── 假 DB：只模擬生成流程會碰到的 M1 行為 ─────────────────────────────────

interface FakeRow {
  status: "reserved" | "ready" | "exhausted";
  token: string | null;
  attempts: number;
  /** 租約還在（沒 release、沒逾時）。 */
  active: boolean;
  heat?: number;
  comments?: CircleStoredComment[];
  postTypeId?: string;
  authorId?: string;
  postDate?: string;
}

class FakeCircleDb {
  posts = new Map<string, FakeRow>();
  threads = new Map<string, FakeRow>();
  finalized: Params[] = [];
  reviewClaims = 0;
  reviewCap = 200;
  postClaims = 0;
  postCap = 132;
  cost = new Map<string, number>();
  costReads = 0;
  log: Array<{ fn: string; params: Params }> = [];
  failRpc = new Map<string, string>();
  /** 某支 RPC 回應前先等幾毫秒（模擬慢的 DB，測死線）。 */
  rpcDelayMs = new Map<string, number>();
  reserveErrorFor: (key: string) => string | null = () => null;

  calls(fn: string): Params[] {
    return this.log.filter((entry) => entry.fn === fn).map((e) => e.params);
  }

  client(): CircleGenerationDeps["supabase"] {
    // deno-lint-ignore no-this-alias
    const db = this;
    return {
      async rpc(fn: string, params: Params) {
        db.log.push({ fn, params });
        const delay = db.rpcDelayMs.get(fn);
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        const failure = db.failRpc.get(fn);
        if (failure) return { data: null, error: { message: failure } };
        return { data: db.handle(fn, params), error: null };
      },
      from(table: string) {
        return {
          select(_columns: string) {
            let day = "";
            const builder = {
              eq(_column: string, value: unknown) {
                day = String(value);
                return builder;
              },
              maybeSingle() {
                db.costReads++;
                assertEquals(table, "practice_circle_daily_cost");
                return Promise.resolve({
                  data: db.cost.has(day)
                    ? { spent_usd: db.cost.get(day) }
                    : null,
                  error: null,
                });
              },
            };
            return builder;
          },
        };
      },
    };
  }

  private reserve(
    rows: Map<string, FakeRow>,
    key: string,
    params: Params,
    extra: Partial<FakeRow>,
    capped: () => boolean,
  ): Params[] {
    const error = this.reserveErrorFor(key);
    if (error) throw new Error(error);
    const row = rows.get(key);
    const token = String(params.p_generation_token);
    if (!row) {
      if (capped()) {
        return [{
          claimed: false,
          token: null,
          attempt_count: 0,
          cap_reached: true,
        }];
      }
      rows.set(key, {
        status: "reserved",
        token,
        attempts: 1,
        active: true,
        ...extra,
      });
      return [{ claimed: true, token, attempt_count: 1, cap_reached: false }];
    }
    if (row.status === "reserved" && !row.active && row.attempts < 3) {
      row.attempts++;
      row.token = token;
      row.active = true;
      return [{
        claimed: true,
        token,
        attempt_count: row.attempts,
        cap_reached: false,
      }];
    }
    return [{
      claimed: false,
      token: null,
      attempt_count: row.attempts,
      cap_reached: false,
    }];
  }

  private release(row: FakeRow | undefined, token: unknown): Params[] {
    if (!row || row.token !== token || !row.active) {
      return [{ released: false }];
    }
    row.active = false;
    if (row.attempts >= 3) row.status = "exhausted";
    return [{ released: true }];
  }

  private commit(row: FakeRow | undefined, token: unknown): boolean {
    if (
      !row || row.status !== "reserved" || !row.active || row.token !== token
    ) {
      return false;
    }
    row.status = "ready";
    row.active = false;
    return true;
  }

  private handle(fn: string, p: Params): unknown {
    const postKey = `c:${p.p_author_id}:${p.p_post_date}:${p.p_slot}`;
    const waveKey = `${p.p_post_key}#${p.p_wave}`;
    switch (fn) {
      case "list_practice_circle_post_states":
        return [...this.posts.entries()]
          .filter(([, row]) =>
            row.postDate! >= String(p.p_since) &&
            row.postDate! <= String(p.p_until)
          )
          .map(([key, row]) => {
            const [, author, date, slot] = key.split(":");
            return {
              author_id: author,
              post_date: date,
              slot: Number(slot),
              status: row.status,
              claimable: row.status === "reserved" && !row.active &&
                row.attempts < 3,
            };
          });
      case "list_practice_circle_posts": {
        const rows = this.finalized
          .filter((row) =>
            String(row.post_date) >= String(p.p_since) &&
            String(row.posted_at) <= String(p.p_until)
          )
          .filter((row) =>
            p.p_before_posted_at === null ||
            String(row.posted_at) < String(p.p_before_posted_at) ||
            (row.posted_at === p.p_before_posted_at &&
              String(row.post_key) < String(p.p_before_post_key))
          )
          .sort((a, b) =>
            String(b.posted_at).localeCompare(String(a.posted_at)) ||
            String(b.post_key).localeCompare(String(a.post_key))
          );
        return rows.slice(0, Number(p.p_limit));
      }
      case "reserve_practice_circle_post":
        return this.reserve(this.posts, postKey, p, {
          postTypeId: String(p.p_post_type_id),
          authorId: String(p.p_author_id),
          postDate: String(p.p_post_date),
        }, () => this.postClaims++ >= this.postCap);
      case "commit_practice_circle_post":
        return [{
          committed: this.commit(this.posts.get(postKey), p.p_generation_token),
        }];
      case "release_practice_circle_post":
        return this.release(this.posts.get(postKey), p.p_generation_token);
      case "publish_practice_circle_viral_post": {
        if (
          [...this.posts.values()].some((r) =>
            r.postTypeId === p.p_post_type_id
          )
        ) {
          return [{ published: false, reason: "already_published" }];
        }
        if (this.posts.has(postKey)) {
          return [{ published: false, reason: "slot_taken" }];
        }
        this.posts.set(postKey, {
          status: "ready",
          token: null,
          attempts: 0,
          active: false,
          postTypeId: String(p.p_post_type_id),
          authorId: String(p.p_author_id),
          postDate: String(p.p_post_date),
        });
        return [{ published: true, reason: null }];
      }
      case "claim_practice_circle_review":
        if (this.reviewClaims >= this.reviewCap) {
          return [{ claimed: false, claimed_count: this.reviewClaims }];
        }
        this.reviewClaims++;
        return [{ claimed: true, claimed_count: this.reviewClaims }];
      case "list_practice_circle_thread_states":
        return [...this.threads.entries()]
          .filter(([key]) =>
            (p.p_post_keys as string[]).includes(key.split("#")[0])
          )
          .map(([key, row]) => ({
            post_key: key.split("#")[0],
            wave: Number(key.split("#")[1]),
            status: row.status,
            claimable: row.status === "reserved" && !row.active &&
              row.attempts < 3,
          }));
      case "list_practice_circle_threads":
        return [...this.threads.entries()]
          .filter(([key, row]) =>
            row.status === "ready" &&
            (p.p_post_keys as string[]).includes(key.split("#")[0])
          )
          .map(([key, row]) => ({
            post_key: key.split("#")[0],
            wave: Number(key.split("#")[1]),
            heat: row.heat,
            comments: row.comments,
            updated_at: "2026-12-10T00:00:00Z",
          }));
      case "reserve_practice_circle_thread":
        return this.reserve(this.threads, waveKey, p, {
          heat: Number(p.p_heat),
        }, () => false);
      case "commit_practice_circle_thread": {
        const row = this.threads.get(waveKey);
        const ok = this.commit(row, p.p_generation_token);
        if (ok && row) row.comments = p.p_comments as CircleStoredComment[];
        return [{ committed: ok }];
      }
      case "release_practice_circle_thread":
        return this.release(this.threads.get(waveKey), p.p_generation_token);
      case "add_practice_circle_cost": {
        const total = (this.cost.get(String(p.p_day)) ?? 0) + Number(p.p_usd);
        this.cost.set(String(p.p_day), total);
        return total;
      }
      default:
        throw new Error(`fake db: unknown rpc ${fn}`);
    }
  }
}

// ── 假 DeepSeek ────────────────────────────────────────────────────────────

const USAGE = {
  promptTokens: 1_000,
  promptCacheHitTokens: 0,
  promptCacheMissTokens: 1_000,
  completionTokens: 100,
};

const SAMPLE =
  "今天下班的路上突然下雨只好躲在騎樓等雨停順便滑手機看大家都在聊什麼結果越看越餓決定回家煮泡麵配蛋人生就是這麼簡單又樸實明天還要早起上班真的好想請假在家睡一整天";

function fakeDeepSeek(opts: {
  /** 貼文呼叫一律丟「截斷」（DeepSeek 照樣計費，錯誤上帶用量）。 */
  postThrows?: boolean;
  /** 貼文呼叫等這麼久之後丟逾時（模擬模型拖過死線）。 */
  postTimeoutAfterMs?: number;
  /** 審稿呼叫等這麼久之後丟逾時。 */
  reviewTimeoutAfterMs?: number;
  threadDraft?: () => string;
  postDraft?: (min: number, max: number) => string;
  commentText?: (ref: string, index: number) => string;
  reviewOk?: boolean;
} = {}) {
  const calls: Array<{ kind: string; args: DeepSeekArgs }> = [];
  const call = (args: DeepSeekArgs): Promise<DeepSeekResult> => {
    const system = args.messages[0].content;
    const user = args.messages[1].content;
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則路人")) {
      calls.push({ kind: "post", args });
      if (opts.postTimeoutAfterMs !== undefined) {
        return new Promise((_resolve, reject) =>
          setTimeout(
            () => reject(new Error("deepseek_timeout")),
            opts.postTimeoutAfterMs,
          )
        );
      }
      if (opts.postThrows) {
        return Promise.reject(
          new DeepSeekCallError("deepseek_max_tokens", USAGE),
        );
      }
      const [, min, max] = /長度：(\d+)–(\d+) 字/.exec(user)!.map(Number);
      const text = opts.postDraft ? opts.postDraft(min, max) : JSON.stringify({
        text: [...SAMPLE].slice(0, Math.min(max, min + 6)).join(""),
      });
      return Promise.resolve({ text, usage: USAGE });
    }
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則貼文底下")) {
      calls.push({ kind: "thread", args });
      if (opts.threadDraft) {
        return Promise.resolve({ text: opts.threadDraft(), usage: USAGE });
      }
      const skeleton = user.slice(user.indexOf("【留言骨架】"));
      const refs = [...skeleton.matchAll(/^(c\d+)｜/gm)].map((m) => m[1]);
      const comments = refs.map((ref, index) => ({
        ref,
        text: opts.commentText?.(ref, index) ?? "這個我懂，之前也遇過一樣的事",
      }));
      return Promise.resolve({
        text: JSON.stringify({ comments }),
        usage: USAGE,
      });
    }
    if (system.startsWith("你是台灣模擬社群「生活圈」的審稿員")) {
      calls.push({ kind: "review", args });
      if (opts.reviewTimeoutAfterMs !== undefined) {
        return new Promise((_resolve, reject) =>
          setTimeout(
            () => reject(new Error("deepseek_timeout")),
            opts.reviewTimeoutAfterMs,
          )
        );
      }
      const ok = opts.reviewOk ?? true;
      return Promise.resolve({
        text: JSON.stringify({ ok, violations: ok ? [] : ["slur"] }),
        usage: USAGE,
      });
    }
    throw new Error("fake deepseek: unknown prompt");
  };
  return { call, calls };
}

// ── 共用設定 ───────────────────────────────────────────────────────────────

const TODAY = "2026-12-10";
/** 台北 2026-12-10 23:50。 */
const NOW = new Date("2026-12-10T15:50:00Z");
const FAR = () => Date.now() + 60_000;

function config(
  overrides: Partial<CircleGenerationConfig> = {},
): CircleGenerationConfig {
  return {
    enabled: true,
    enabledConditionalDomains: ["D02", "D05", "D06", "D08", "D18", "D22"],
    viralLaunchDate: "2026-12-09",
    disabledViralIds: [],
    costBudgetUsd: 3,
    ...overrides,
  };
}

function setup(opts: {
  config?: Partial<CircleGenerationConfig>;
  deepseek?: Parameters<typeof fakeDeepSeek>[0];
  timeBudget?: CircleGenerationDeps["timeBudget"];
} = {}) {
  const db = new FakeCircleDb();
  const model = fakeDeepSeek(opts.deepseek);
  let tokenCount = 0;
  const deps: CircleGenerationDeps = {
    supabase: db.client(),
    callDeepSeek: model.call,
    apiKey: "test-key",
    config: config(opts.config),
    randomToken: () => `token-${++tokenCount}`,
    timeBudget: opts.timeBudget,
  };
  return { db, model, deps, tokensIssued: () => tokenCount };
}

// ── 設定與計畫 ─────────────────────────────────────────────────────────────

Deno.test("設定：旗標解析；不認得的值一律當成沒設", () => {
  const env: Record<string, string> = {
    MOMENT_CIRCLE_GEN_ENABLED: "true",
    MOMENT_CIRCLE_CONDITIONAL_DOMAINS: " D02, D12 ,D99,D06 ",
    CIRCLE_LAUNCH_DATE: "2026-12-09",
    CIRCLE_VIRAL_DISABLED: "V03, x, V18",
    CIRCLE_DEEPSEEK_DAILY_USD: "3",
  };
  assertEquals(parseCircleGenerationConfig((name) => env[name]), {
    enabled: true,
    enabledConditionalDomains: ["D02", "D06"],
    viralLaunchDate: "2026-12-09",
    disabledViralIds: ["V03", "V18"],
    costBudgetUsd: 3,
  });
  assertEquals(parseCircleGenerationConfig(() => undefined), {
    enabled: false,
    enabledConditionalDomains: [],
    viralLaunchDate: null,
    disabledViralIds: [],
    costBudgetUsd: null,
  });
  for (const value of ["TRUE", "1", "yes"]) {
    assertEquals(
      parseCircleGenerationConfig((n) =>
        n === "MOMENT_CIRCLE_GEN_ENABLED" ? value : undefined
      )
        .enabled,
      false,
    );
  }
  assertEquals(
    parseCircleGenerationConfig((n) =>
      n === "CIRCLE_LAUNCH_DATE" ? "2026-02-30" : undefined
    )
      .viralLaunchDate,
    null,
  );
});

function recentRowsFor(day: string) {
  return circleDailyPlan(day).map((post) => ({
    authorId: post.authorId,
    postTypeId: post.postTypeId,
    postDate: post.postDate,
  }));
}

Deno.test("計畫只取決於已經不會再變的資料：昨天、今天、更早的貼文不影響今天的計畫", () => {
  const finalized = [-7, -6, -5, -4, -3, -2].flatMap((d) =>
    recentRowsFor(addDaysToIsoDate(TODAY, d))
  );
  const baseline = circleCanonicalPlan(TODAY, finalized, config());
  const noisy = [
    ...finalized,
    ...recentRowsFor(addDaysToIsoDate(TODAY, -1)),
    ...recentRowsFor(TODAY),
    ...recentRowsFor(addDaysToIsoDate(TODAY, -9)),
  ];
  assertEquals(circleCanonicalPlan(TODAY, noisy, config()), baseline);
  // 冷卻有作用：給不給已發貼文，計畫會不一樣。
  assert(
    JSON.stringify(circleCanonicalPlan(TODAY, [], config())) !==
      JSON.stringify(baseline),
  );
});

Deno.test("發文時刻一定落在 post_date 那個台北日（M1 的 CHECK）", () => {
  for (let d = 0; d < 14; d++) {
    const day = addDaysToIsoDate(TODAY, d);
    for (const post of circleCanonicalPlan(day, [], config())) {
      const taipei = new Date(circlePostedAt(post).getTime() + 8 * 3_600_000);
      assertEquals(taipei.toISOString().slice(0, 10), post.postDate);
    }
  }
});

// ── 貼文 ───────────────────────────────────────────────────────────────────

Deno.test("fillCirclePosts：補到發文時刻的貼文最多 4 則，只發文字；爆文直接發布", async () => {
  const { db, model, deps } = setup();
  const report = await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  const regular = report.outcomes.filter((o) => !o.outcome.startsWith("viral"));
  assertEquals(regular.length, 4);
  assert(
    regular.every((o) => o.outcome === "committed"),
    JSON.stringify(regular),
  );
  for (const commit of db.calls("commit_practice_circle_post")) {
    assertEquals(commit.p_image_id, null);
    assertEquals(commit.p_model, "deepseek-flash");
  }
  assertEquals(model.calls.filter((c) => c.kind === "post").length, 4);
  for (const call of model.calls.filter((c) => c.kind === "post")) {
    assertEquals(call.args.maxTokens, 360);
    assertEquals(call.args.temperature, 0.95);
    assertEquals(call.args.jsonMode, true);
  }
  // 上線日是昨天：昨天與今天各 2 則爆文，到時間的都發布了，用的是原文與專屬梗圖。
  const published = db.calls("publish_practice_circle_viral_post");
  assert(published.length >= 1 && published.length <= 4);
  for (const call of published) {
    const viral = circleViralPost(String(call.p_post_type_id))!;
    assertEquals(call.p_body, viral.text);
    assertEquals(call.p_image_id, viral.imageId);
  }
  assertEquals(report.fuseBlown, false);
});

Deno.test("fillCirclePosts：第二次跑不重發爆文；已經 ready 的貼文不再認領", async () => {
  const { db, deps } = setup();
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  const committed = new Set(
    db.calls("commit_practice_circle_post").map((c) =>
      `c:${c.p_author_id}:${c.p_post_date}:${c.p_slot}`
    ),
  );
  const viralBefore = db.calls("publish_practice_circle_viral_post").length;
  db.log = [];
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  for (const reserve of db.calls("reserve_practice_circle_post")) {
    assert(
      !committed.has(
        `c:${reserve.p_author_id}:${reserve.p_post_date}:${reserve.p_slot}`,
      ),
    );
  }
  assertEquals(db.calls("publish_practice_circle_viral_post").length, 0);
  assert(viralBefore > 0);
});

Deno.test("有條件領域的貼文：先扣審稿帳本才認領；扣不到就整則跳過、不花生成的錢", async () => {
  const { db, model, deps } = setup();
  db.reviewCap = 0;
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: FAR(),
    maxPosts: 50,
  });
  assert(report.outcomes.some((o) => o.outcome === "review_cap"));
  for (const reserve of db.calls("reserve_practice_circle_post")) {
    assertEquals(
      reserve.p_risk_tier,
      "open",
      "有條件的貼文沒扣到審稿就不能認領",
    );
  }
  assertEquals(model.calls.filter((c) => c.kind === "review").length, 0);
});

Deno.test("有條件領域的貼文：審稿通過才 commit，review_status 是 passed；不通過就 release", async () => {
  const pass = setup();
  await fillCirclePosts({
    deps: pass.deps,
    now: NOW,
    deadlineAt: FAR(),
    maxPosts: 50,
  });
  const conditional = pass.db.calls("reserve_practice_circle_post").filter((
    r,
  ) => r.p_risk_tier === "conditional");
  assert(conditional.length > 0);
  assertEquals(pass.db.reviewClaims, conditional.length);
  assertEquals(
    pass.model.calls.filter((c) => c.kind === "review").length,
    conditional.length,
  );
  const reviewed = pass.db.calls("commit_practice_circle_post").filter((c) =>
    c.p_review_status === "passed"
  );
  assertEquals(reviewed.length, conditional.length);

  const fail = setup({ deepseek: { reviewOk: false } });
  const report = await fillCirclePosts({
    deps: fail.deps,
    now: NOW,
    deadlineAt: FAR(),
    maxPosts: 50,
  });
  assert(report.outcomes.some((o) => o.outcome === "review_rejected"));
  assertEquals(
    fail.db.calls("commit_practice_circle_post").filter((c) =>
      c.p_review_status === "passed"
    )
      .length,
    0,
  );
});

Deno.test("保險絲燒斷：不呼叫模型、不認領；爆文照發（不花錢）", async () => {
  const { db, model, deps } = setup();
  db.cost.set(TODAY, 5);
  const report = await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  assertEquals(report.fuseBlown, true);
  assertEquals(model.calls.length, 0);
  assertEquals(db.calls("reserve_practice_circle_post").length, 0);
  assert(db.calls("publish_practice_circle_viral_post").length > 0);
});

Deno.test("讀不到已發貼文或狀態：整批不生成（殘缺的資料算出來的計畫會不一樣）", async () => {
  for (
    const fn of [
      "list_practice_circle_posts",
      "list_practice_circle_post_states",
    ]
  ) {
    const { db, model, deps } = setup();
    db.failRpc.set(fn, "boom");
    const report = await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
    assertEquals(report.outcomes, [{
      key: TODAY,
      outcome: "state_unavailable",
    }]);
    assertEquals(model.calls.length, 0);
    assertEquals(db.calls("reserve_practice_circle_post").length, 0);
  }
});

Deno.test("每次認領都用新的 token：第一次、release 後重試、租約逾時後接手都不一樣（#132 主審的條件）", async () => {
  const { db, deps, tokensIssued } = setup({
    deepseek: { postDraft: () => "壞掉的 JSON" },
  });
  // 第一輪：草稿全壞 → 全部 release。
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  // 第二輪：同一批又可以認領（重試）。
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  // 第三輪：模擬租約逾時（沒 release 的列被接手）。
  for (const row of db.posts.values()) {
    if (row.status === "reserved") row.active = false;
  }
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });

  const tokens = db.calls("reserve_practice_circle_post").map((r) =>
    String(r.p_generation_token)
  );
  assert(tokens.length >= 12, `只認領了 ${tokens.length} 次`);
  assertEquals(new Set(tokens).size, tokens.length, "token 不得重複");
  assertEquals(tokensIssued(), tokens.length, "每次認領各叫一次 randomToken");
  // 重試與接手確實發生在同一列上。
  const perKey = new Map<string, number>();
  for (const r of db.calls("reserve_practice_circle_post")) {
    const key = `c:${r.p_author_id}:${r.p_post_date}:${r.p_slot}`;
    perKey.set(key, (perKey.get(key) ?? 0) + 1);
  }
  assert([...perKey.values()].some((count) => count >= 3));
  // release 用的是那次認領拿到的 token。
  const released = db.calls("release_practice_circle_post").map((r) =>
    r.p_generation_token
  );
  assert(released.every((token) => tokens.includes(String(token))));
});

Deno.test("一則 reserve 報錯，只跳過那一則（#132 主審提醒 2）", async () => {
  const { db, deps } = setup();
  let first: string | null = null;
  db.reserveErrorFor = (key) => {
    first ??= key;
    return key === first ? "reserve_practice_circle_post: heat mismatch" : null;
  };
  const report = await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  const regular = report.outcomes.filter((o) => !o.outcome.startsWith("viral"));
  assertEquals(regular.filter((o) => o.outcome === "reserve_error").length, 1);
  // 報錯的那則跳過，繼續挑下一則補滿名額。
  assertEquals(regular.filter((o) => o.outcome === "committed").length, 4);
});

Deno.test("草稿不合格：release、不 commit，那一則之後還能再認領", async () => {
  const { db, deps } = setup({
    deepseek: { postDraft: () => JSON.stringify({ text: "短" }) },
  });
  const report = await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  const regular = report.outcomes.filter((o) => !o.outcome.startsWith("viral"));
  assert(
    regular.every((o) =>
      o.outcome === "invalid_draft:circle_length_out_of_range"
    ),
  );
  assertEquals(db.calls("commit_practice_circle_post").length, 0);
  assertEquals(db.calls("release_practice_circle_post").length, regular.length);
});

Deno.test("每次模型呼叫都記進花費帳本（台北日）；保險絲關就完全不碰帳本", async () => {
  const on = setup();
  await fillCirclePosts({
    deps: on.deps,
    now: NOW,
    deadlineAt: FAR(),
    maxPosts: 50,
  });
  const adds = on.db.calls("add_practice_circle_cost");
  assertEquals(adds.length, on.model.calls.length);
  assert(adds.every((a) => typeof a.p_day === "string" && Number(a.p_usd) > 0));

  // 截斷（照樣計費）也要記帳，而且 release、不 commit。
  const failed = setup({ deepseek: { postThrows: true } });
  const failedReport = await fillCirclePosts({
    deps: failed.deps,
    now: NOW,
    deadlineAt: FAR(),
  });
  assert(failedReport.outcomes.some((o) => o.outcome === "model_error"));
  assertEquals(
    failed.db.calls("add_practice_circle_cost").length,
    failed.model.calls.length,
  );
  assertEquals(failed.db.calls("commit_practice_circle_post").length, 0);

  const off = setup({ config: { costBudgetUsd: null } });
  await fillCirclePosts({ deps: off.deps, now: NOW, deadlineAt: FAR() });
  assertEquals(off.db.calls("add_practice_circle_cost").length, 0);
  assertEquals(off.db.costReads, 0);
});

Deno.test("沒到發文時刻的貼文不生成；死線過了就不再認領", async () => {
  const { db, deps } = setup();
  // 台北 12/10 06:30：今天只有昨天的貼文可以補（清晨不發文，今天還沒有到時間的）。
  await fillCirclePosts({
    deps,
    now: new Date("2026-12-09T22:30:00Z"),
    deadlineAt: FAR(),
  });
  for (const r of db.calls("reserve_practice_circle_post")) {
    assertEquals(r.p_post_date, "2026-12-09");
  }
  const late = setup();
  const report = await fillCirclePosts({
    deps: late.deps,
    now: NOW,
    deadlineAt: Date.now() - 1,
  });
  assert(
    report.outcomes.filter((o) => !o.outcome.startsWith("viral")).every((o) =>
      o.outcome === "deadline"
    ),
  );
  assertEquals(late.db.calls("reserve_practice_circle_post").length, 0);
});

// ── 留言串 ─────────────────────────────────────────────────────────────────

function readyTargets(db: FakeCircleDb, count: number): CircleThreadTarget[] {
  const plan = circleCanonicalPlan(TODAY, [], config()).filter((p) =>
    p.kind !== "viral"
  ).slice(0, count);
  return plan.map((post) => {
    db.posts.set(circlePostKey(post), {
      status: "ready",
      token: null,
      attempts: 1,
      active: false,
      postDate: post.postDate,
    });
    return {
      postKey: circlePostKey(post),
      kind: post.kind as "passerby" | "city",
      authorId: post.authorId,
      topicTag: post.topicTag,
      format: post.format,
      threadRules: [],
      postedAt: new Date("2026-12-10T01:00:00Z"),
      body: "今天下班路上突然下雨，只好躲在騎樓等雨停",
    };
  });
}

function viralTarget(): CircleThreadTarget {
  const viral = circleViralPost("V11")!;
  return {
    postKey: `c:${viral.authorId}:${TODAY}:0`,
    kind: "viral",
    authorId: viral.authorId,
    topicTag: viral.topicTag,
    format: "viral",
    threadRules: viral.threadRules,
    postedAt: new Date("2026-12-10T01:00:00Z"),
    body: viral.text,
  };
}

Deno.test("fillCircleThreads：第一波照骨架寫進 DB；編號遞增、回覆對象存在、作者都在名冊", async () => {
  const { db, deps } = setup();
  const targets = readyTargets(db, 12);
  const report = await fillCircleThreads({
    deps,
    targets,
    now: NOW,
    deadlineAt: FAR(),
    maxThreads: 12,
  });
  const commits = db.calls("commit_practice_circle_thread");
  assert(commits.length > 0, JSON.stringify(report.outcomes));
  for (const commit of commits) {
    assertEquals(commit.p_wave, 0);
    const comments = commit.p_comments as CircleStoredComment[];
    const seen = new Set<number>();
    let last = 0;
    for (const c of comments) {
      assert(c.n > last);
      last = c.n;
      if (c.parent_n !== null) assert(seen.has(c.parent_n), "回覆對象要在前面");
      seen.add(c.n);
      assert(isCircleAuthorId(c.author_id));
      assert(c.author_kind === "passerby" || c.author_kind === "city");
      assert(c.offset_min >= 5 && c.offset_min <= 18 * 60);
    }
  }
  // 沒到期的波次、0 則的串都不呼叫模型。
  for (const o of report.outcomes) assertEquals(o.outcome, "committed");
});

Deno.test("熱度 2 以上（爆文固定 3）：先扣審稿帳本才認領；審稿不過就 release", async () => {
  const capped = setup();
  capped.db.reviewCap = 0;
  const report = await fillCircleThreads({
    deps: capped.deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(report.outcomes[0].outcome, "review_cap");
  assertEquals(capped.db.calls("reserve_practice_circle_thread").length, 0);
  assertEquals(capped.model.calls.length, 0);

  const rejected = setup({ deepseek: { reviewOk: false } });
  const result = await fillCircleThreads({
    deps: rejected.deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(result.outcomes[0].outcome, "review_rejected");
  assertEquals(rejected.db.calls("release_practice_circle_thread").length, 1);
  assertEquals(rejected.db.calls("commit_practice_circle_thread").length, 0);

  const passed = setup();
  await fillCircleThreads({
    deps: passed.deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  const [commit] = passed.db.calls("commit_practice_circle_thread");
  assertEquals(commit.p_review_status, "passed");
  assertEquals(passed.db.calls("reserve_practice_circle_thread")[0].p_heat, 3);
});

Deno.test("留言被丟超過一半就整串 release；少數不合格只丟那幾則（連同回覆它們的留言）", async () => {
  const bad = setup({
    deepseek: {
      commentText: (_ref, i) => i === 0 ? "這個我懂，之前也遇過一樣的事" : "短",
    },
  });
  const report = await fillCircleThreads({
    deps: bad.deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(report.outcomes[0].outcome, "too_many_dropped");
  assertEquals(bad.db.calls("commit_practice_circle_thread").length, 0);

  const some = setup({
    deepseek: {
      commentText: (_ref, i) => i === 2 ? "短" : "這個我懂，之前也遇過一樣的事",
    },
  });
  await fillCircleThreads({
    deps: some.deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  const [commit] = some.db.calls("commit_practice_circle_thread");
  const comments = commit.p_comments as CircleStoredComment[];
  const kept = new Set(comments.map((c) => c.n));
  for (const c of comments) {
    if (c.parent_n !== null) {
      assert(kept.has(c.parent_n), "不能回覆被丟掉的留言");
    }
  }
});

Deno.test("第二波：隔天才生成，沿用第一波存下來的熱度；每波都用新的 token", async () => {
  const { db, deps } = setup();
  const [target] = readyTargets(db, 1);
  const author = circlePasserby("pb_001") ? "pb_001" : target.authorId;
  db.threads.set(`${target.postKey}#0`, {
    status: "ready",
    token: null,
    attempts: 1,
    active: false,
    heat: 2,
    comments: [{
      n: 1,
      parent_n: null,
      author_kind: "passerby",
      author_id: author === target.authorId ? "pb_002" : author,
      body: "我也是這樣覺得",
      offset_min: 12,
    }],
  });
  // 還沒滿一天：不生成第二波。
  const early = await fillCircleThreads({
    deps,
    targets: [target],
    now: new Date(target.postedAt.getTime() + 23 * 3_600_000),
    deadlineAt: FAR(),
  });
  assertEquals(early.outcomes.length, 0);
  // 滿一天：生成第二波，熱度是存下來的 2（不是重算）。
  await fillCircleThreads({
    deps,
    targets: [target],
    now: new Date(target.postedAt.getTime() + 25 * 3_600_000),
    deadlineAt: FAR(),
  });
  const [reserve] = db.calls("reserve_practice_circle_thread");
  assertEquals(reserve.p_wave, 1);
  assertEquals(reserve.p_heat, 2);
  const [commit] = db.calls("commit_practice_circle_thread");
  assertEquals(commit.p_review_status, "passed", "熱度 2 的串也要審稿");
  assertEquals(db.reviewClaims, 1);
  for (const c of commit.p_comments as CircleStoredComment[]) {
    assert(c.n > 1, "編號接在前一波後面");
    assert(c.offset_min >= 24 * 60, "第二波在隔天");
  }
});

Deno.test("回覆對象被丟掉時，回覆它的留言也一起丟掉", async () => {
  const target = viralTarget();
  const cast = circleThreadCast(target, 3);
  const skeleton = circleThreadSkeleton({
    post: target,
    heat: 3,
    wave: 0,
    cast,
    existing: [],
  });
  const parentN =
    skeleton.find((item) => skeleton.some((child) => child.parentN === item.n))!
      .n;
  const { db, deps } = setup({
    deepseek: {
      commentText: (ref) =>
        ref === `c${parentN}` ? "短" : "這個我懂，之前也遇過一樣的事",
    },
  });
  await fillCircleThreads({
    deps,
    targets: [target],
    now: NOW,
    deadlineAt: FAR(),
  });
  const [commit] = db.calls("commit_practice_circle_thread");
  const comments = commit.p_comments as CircleStoredComment[];
  assert(!comments.some((c) => c.n === parentN));
  assert(!comments.some((c) => c.parent_n === parentN), "不能回覆被丟掉的留言");
  assert(comments.length > 0);
});

Deno.test("留言串每次認領也都用新的 token：release 後重試、隔天的第二波都不一樣", async () => {
  let valid = false;
  const { db, deps, tokensIssued } = setup({
    deepseek: {
      commentText: () => valid ? "這個我懂，之前也遇過一樣的事" : "短",
    },
  });
  const target = viralTarget();
  await fillCircleThreads({
    deps,
    targets: [target],
    now: NOW,
    deadlineAt: FAR(),
  });
  await fillCircleThreads({
    deps,
    targets: [target],
    now: NOW,
    deadlineAt: FAR(),
  });
  valid = true;
  await fillCircleThreads({
    deps,
    targets: [target],
    now: NOW,
    deadlineAt: FAR(),
  });
  await fillCircleThreads({
    deps,
    targets: [target],
    now: new Date(target.postedAt.getTime() + 25 * 3_600_000),
    deadlineAt: FAR(),
  });
  const reserves = db.calls("reserve_practice_circle_thread");
  assertEquals(reserves.map((r) => r.p_wave), [0, 0, 0, 1]);
  const tokens = reserves.map((r) => String(r.p_generation_token));
  assertEquals(new Set(tokens).size, tokens.length, "token 不得重複");
  assertEquals(tokensIssued(), tokens.length);
});

// ── 挑選與認領（預審 P2：審稿帳本不白扣、不卡住後面的）──────────────────────

const ZERO_BUDGET = { generationMinMs: 0, reviewMs: 0, perCommentMs: 0 };

Deno.test("審稿帳本用完：有條件的貼文不認領，改挑不用審稿的補滿名額；連跑好幾次都不會卡住", async () => {
  const { db, deps } = setup();
  db.reviewCap = 0;
  for (let round = 0; round < 8; round++) {
    const report = await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
    const committed = report.outcomes.filter((o) => o.outcome === "committed");
    assertEquals(
      committed.length,
      4,
      `第 ${round + 1} 次只補了 ${committed.length} 則`,
    );
    assert(
      report.outcomes.filter((o) => o.outcome === "review_cap").length <= 1,
    );
  }
  for (const reserve of db.calls("reserve_practice_circle_post")) {
    assertEquals(reserve.p_risk_tier, "open");
  }
});

Deno.test("貼文帳本滿了：先拿不用審稿的探路，一則審稿都不扣、不呼叫模型", async () => {
  // 讓一則有條件的貼文排在最前面（時間剛好到它的發文時刻），才看得出有沒有先探路。
  const conditional = circleCanonicalPlan(TODAY, [], config()).find((p) =>
    p.riskTier === "conditional"
  )!;
  const now = circlePostedAt(conditional);
  const { db, model, deps } = setup();
  db.postCap = 0;
  for (let round = 0; round < 5; round++) {
    const report = await fillCirclePosts({ deps, now, deadlineAt: FAR() });
    assertEquals(
      report.outcomes.filter((o) => !o.outcome.startsWith("viral")).map((o) =>
        o.outcome
      ),
      ["post_cap"],
    );
  }
  assertEquals(db.reviewClaims, 0);
  assertEquals(model.calls.length, 0);
});

Deno.test("時間不夠審稿：有條件的貼文不認領，不用審稿的照補", async () => {
  const { db, deps } = setup({
    timeBudget: { generationMinMs: 3_000, reviewMs: 3_000, perCommentMs: 0 },
  });
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: Date.now() + 5_000,
  });
  assertEquals(db.reviewClaims, 0);
  assertEquals(
    report.outcomes.filter((o) => o.outcome === "committed").length,
    4,
  );
  for (const reserve of db.calls("reserve_practice_circle_post")) {
    assertEquals(reserve.p_risk_tier, "open");
  }
});

Deno.test("認領之後才過死線：不打模型、不 release（留給租約逾時）", async () => {
  const { db, model, deps } = setup({ timeBudget: ZERO_BUDGET });
  db.rpcDelayMs.set("reserve_practice_circle_post", 150);
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: Date.now() + 100,
  });
  assert(report.outcomes.some((o) => o.outcome === "deadline"));
  assertEquals(model.calls.length, 0);
  assertEquals(db.calls("release_practice_circle_post").length, 0);
});

Deno.test("模型拖過死線：回 deadline、不 release", async () => {
  const { db, deps } = setup({
    timeBudget: ZERO_BUDGET,
    deepseek: { postTimeoutAfterMs: 250 },
  });
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: Date.now() + 200,
  });
  const regular = report.outcomes.filter((o) => !o.outcome.startsWith("viral"));
  assert(
    regular.length > 0 && regular.every((o) => o.outcome === "deadline"),
    JSON.stringify(regular),
  );
  assertEquals(db.calls("release_practice_circle_post").length, 0);
});

Deno.test("審稿因為死線中止：回 deadline，不算審稿不通過、不 release", async () => {
  const { db, deps } = setup({
    timeBudget: { generationMinMs: 0, reviewMs: 100, perCommentMs: 0 },
    deepseek: { reviewTimeoutAfterMs: 400 },
  });
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: Date.now() + 300,
    maxPosts: 50,
  });
  const conditional = new Set(
    db.calls("reserve_practice_circle_post").filter((r) =>
      r.p_risk_tier === "conditional"
    ).map((
      r,
    ) => `c:${r.p_author_id}:${r.p_post_date}:${r.p_slot}`),
  );
  assert(conditional.size > 0);
  for (const o of report.outcomes.filter((o) => conditional.has(o.key))) {
    assertEquals(o.outcome, "deadline");
  }
  assert(!report.outcomes.some((o) => o.outcome === "review_rejected"));
  for (const release of db.calls("release_practice_circle_post")) {
    assert(
      !conditional.has(
        `c:${release.p_author_id}:${release.p_post_date}:${release.p_slot}`,
      ),
    );
  }
});

Deno.test("審稿不通過一定 release", async () => {
  const { db, deps } = setup({ deepseek: { reviewOk: false } });
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: FAR(),
    maxPosts: 50,
  });
  const rejected = report.outcomes.filter((o) =>
    o.outcome === "review_rejected"
  );
  assert(rejected.length > 0);
  const released = new Set(
    db.calls("release_practice_circle_post").map((r) =>
      `c:${r.p_author_id}:${r.p_post_date}:${r.p_slot}`
    ),
  );
  for (const o of rejected) assert(released.has(o.key), o.key);
});

Deno.test("已發貼文的讀取範圍：前 8 天到前 2 天結束（今天與昨天兩份計畫都要用）", async () => {
  const { db, deps } = setup();
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  const [first] = db.calls("list_practice_circle_posts");
  assertEquals(first.p_since, addDaysToIsoDate(TODAY, -8));
  // 台北 12/09 00:00 的前 1 毫秒，也就是 12/08 結束。
  assertEquals(first.p_until, "2026-12-08T15:59:59.999Z");
});

Deno.test("留言串：保險絲燒斷就不呼叫模型、不認領", async () => {
  const { db, model, deps } = setup();
  db.cost.set(TODAY, 5);
  const report = await fillCircleThreads({
    deps,
    targets: readyTargets(db, 6),
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(report.fuseBlown, true);
  assertEquals(model.calls.length, 0);
  assertEquals(db.calls("reserve_practice_circle_thread").length, 0);
});

Deno.test("留言串：讀不懂的草稿要 release", async () => {
  const { db, deps } = setup({
    deepseek: { threadDraft: () => "壞掉的 JSON" },
  });
  const report = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(report.outcomes[0].outcome, "invalid_json");
  assertEquals(db.calls("release_practice_circle_thread").length, 1);
});

Deno.test("留言串：熱度 0–1 不審稿，review_status 是 null；審稿帳本用完時這些照補", async () => {
  const { db, deps } = setup();
  db.reviewCap = 0;
  const targets = readyTargets(db, 30);
  const calm = targets.filter((t) => circleThreadHeat(t) < 2);
  assert(calm.length >= 4);
  const report = await fillCircleThreads({
    deps,
    targets,
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(
    report.outcomes.filter((o) => o.outcome === "committed").length,
    4,
  );
  for (const commit of db.calls("commit_practice_circle_thread")) {
    assertEquals(commit.p_review_status, null);
  }
});

Deno.test("爆文串審稿時帶上演員規則的專屬規則（V11 套 D02）與這串的虛構名稱", async () => {
  const { model, deps } = setup();
  await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  const reviews = model.calls.filter((c) => c.kind === "review");
  assertEquals(reviews.length, 1);
  const user = reviews[0].args.messages[1].content;
  assert(user.includes("不可以寫：歧視字眼與貶稱"), "D02 的不可以清單");
  assert(user.includes("這次可能出現的虛構名稱"));
  const author = circlePasserby(viralTarget().authorId);
  if (author) assert(user.includes(author.displayName));
});

Deno.test("她的貼文串：她本人的留言是 her、只回別人；熱度 0–1 不審稿", async () => {
  const girl = GIRL_PROFILES[0];
  const { db, deps } = setup();
  const targets: CircleThreadTarget[] = [0, 1, 2, 3, 4, 5].map((slot) => ({
    postKey: `g:${girl.profileId}:2026-12-${
      String(4 + slot).padStart(2, "0")
    }:0`,
    kind: "her",
    authorId: girl.profileId,
    topicTag: "D23",
    format: "her",
    threadRules: [],
    postedAt: new Date("2026-12-10T01:00:00Z"),
    body: "今天下班看到很美的晚霞",
  }));
  const report = await fillCircleThreads({
    deps,
    targets,
    now: NOW,
    deadlineAt: FAR(),
    maxThreads: 6,
  });
  assert(report.outcomes.length > 0);
  assert(
    report.outcomes.every((o) => o.outcome === "committed"),
    JSON.stringify(report.outcomes),
  );
  assertEquals(db.reviewClaims, 0);
  let own = 0;
  for (const commit of db.calls("commit_practice_circle_thread")) {
    assertEquals(commit.p_review_status, null);
    for (const c of commit.p_comments as CircleStoredComment[]) {
      if (c.author_kind === "her") {
        own++;
        assertEquals(c.author_id, girl.profileId);
        assert(c.parent_n !== null);
      } else {
        assert(c.author_kind === "passerby" || c.author_kind === "city");
      }
    }
  }
  assert(own > 0, "她都沒出來回");
});
