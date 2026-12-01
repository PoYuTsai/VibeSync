// 生活圈全域生成的 mock 測試（零網路、零真 DB）：用記憶體版的 M1 假 DB 與假 DeepSeek
// 驗證生成流程的決策：先扣審稿帳本、保險絲、每次認領用新 token、逐則接住錯誤、只發文字。
// 死線一律看假時鐘（`deps.now`），測試不等真實時間，機器快慢不影響結果（#135 主審 P2）。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { addDaysToIsoDate } from "./circle_calendar.ts";
import { deepseekCostUsd } from "./circle_cost.ts";
import {
  circleCanonicalPlan,
  type CircleGenerationConfig,
  type CircleGenerationDeps,
  circlePostedAt,
  type CircleThreadTarget,
  fillCirclePosts,
  fillCircleThreads,
  newCircleStop,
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
import { commitCirclePost, commitCircleThread } from "./circle_store.ts";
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
  /** 每支 RPC 處理前先呼叫：測試用來推進假時鐘（模擬慢的 DB）。 */
  beforeRpc: (fn: string, params: Params) => void = () => {};
  /** 讀花費帳本時回這個錯誤（測 fail-open）。 */
  costReadError: string | null = null;
  /**
   * 讀花費帳本時先等它（測讀取與記帳交錯）。值在呼叫當下就取好，等完才回：模擬讀到
   * 舊值。
   */
  costReadGate: (() => Promise<void>) | null = null;
  /** 某支 RPC 回應前先等它回傳的 promise（模擬卡住的 DB）；null＝照常回。 */
  rpcGate: (fn: string) => Promise<void> | null = () => null;
  reserveErrorFor: (key: string) => string | null = () => null;

  calls(fn: string): Params[] {
    return this.log.filter((entry) => entry.fn === fn).map((e) => e.params);
  }

  client(): CircleGenerationDeps["supabase"] {
    // deno-lint-ignore no-this-alias
    const db = this;
    return {
      rpc(fn: string, params: Params) {
        db.log.push({ fn, params });
        db.beforeRpc(fn, params);
        const respond = () => {
          const failure = db.failRpc.get(fn);
          if (failure) return { data: null, error: { message: failure } };
          return { data: db.handle(fn, params), error: null };
        };
        const gate = db.rpcGate(fn);
        if (gate) return gate.then(respond);
        try {
          return Promise.resolve(respond());
        } catch (e) {
          return Promise.reject(e);
        }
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
                const reply = db.costReadError !== null
                  ? { data: null, error: { message: db.costReadError } }
                  : {
                    data: db.cost.has(day)
                      ? { spent_usd: db.cost.get(day) }
                      : null,
                    error: null,
                  };
                const gate = db.costReadGate;
                return gate ? gate().then(() => reply) : Promise.resolve(reply);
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

/** 假時鐘（毫秒）：生成流程的死線與記帳的呼叫時刻都看它（`deps.now`）。 */
interface FakeClock {
  t: number;
}

interface FakeDeepSeekOptions {
  /** 貼文呼叫一律丟「截斷」（DeepSeek 照樣計費，錯誤上帶用量）。 */
  postThrows?: boolean;
  /** 貼文呼叫要花多久（毫秒）；比這次給的 timeoutMs 長，就在 timeoutMs 時丟逾時。 */
  postLatencyMs?: number;
  /** 留言串呼叫要花多久（同上）。 */
  threadLatencyMs?: number;
  /** 審稿呼叫要花多久（同上）。 */
  reviewLatencyMs?: number;
  threadDraft?: () => string;
  postDraft?: (min: number, max: number) => string;
  commentText?: (ref: string, index: number) => string;
  reviewOk?: boolean;
  /** 審稿的原始回覆（測格式不對的回覆）。 */
  reviewText?: () => string;
  /** 生成呼叫回應之前先跑（模擬同一時間別的 worker 在做事）。 */
  beforeGenerationReply?: (kind: "post" | "thread") => Promise<void> | void;
}

function fakeDeepSeek(clock: FakeClock, opts: FakeDeepSeekOptions = {}) {
  const calls: Array<{ kind: string; args: DeepSeekArgs }> = [];
  /**
   * 模擬呼叫花的時間（同 `callDeepSeek`）：在這次的 timeoutMs 內完成，時鐘推到
   * 開始＋latency；否則推到開始＋timeoutMs 並丟逾時。平行的呼叫各自從開始算。
   */
  const elapse = async (args: DeepSeekArgs, latencyMs?: number) => {
    if (latencyMs === undefined) return;
    const startedAt = clock.t;
    await Promise.resolve();
    if (latencyMs > args.timeoutMs) {
      clock.t = Math.max(clock.t, startedAt + args.timeoutMs);
      throw new Error("deepseek_timeout");
    }
    clock.t = Math.max(clock.t, startedAt + latencyMs);
  };
  const call = async (args: DeepSeekArgs): Promise<DeepSeekResult> => {
    const system = args.messages[0].content;
    const user = args.messages[1].content;
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則路人")) {
      calls.push({ kind: "post", args });
      await elapse(args, opts.postLatencyMs);
      await opts.beforeGenerationReply?.("post");
      if (opts.postThrows) {
        throw new DeepSeekCallError("deepseek_max_tokens", USAGE);
      }
      const [, min, max] = /長度：(\d+)–(\d+) 字/.exec(user)!.map(Number);
      const text = opts.postDraft ? opts.postDraft(min, max) : JSON.stringify({
        text: [...SAMPLE].slice(0, Math.min(max, min + 6)).join(""),
      });
      return { text, usage: USAGE };
    }
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則貼文底下")) {
      calls.push({ kind: "thread", args });
      await elapse(args, opts.threadLatencyMs);
      await opts.beforeGenerationReply?.("thread");
      if (opts.threadDraft) return { text: opts.threadDraft(), usage: USAGE };
      const skeleton = user.slice(user.indexOf("【留言骨架】"));
      const refs = [...skeleton.matchAll(/^(c\d+)｜/gm)].map((m) => m[1]);
      const comments = refs.map((ref, index) => ({
        ref,
        text: opts.commentText?.(ref, index) ?? "這個我懂，之前也遇過一樣的事",
      }));
      return { text: JSON.stringify({ comments }), usage: USAGE };
    }
    if (system.startsWith("你是台灣模擬社群「生活圈」的審稿員")) {
      calls.push({ kind: "review", args });
      await elapse(args, opts.reviewLatencyMs);
      if (opts.reviewText) return { text: opts.reviewText(), usage: USAGE };
      const ok = opts.reviewOk ?? true;
      return {
        text: JSON.stringify({ ok, violations: ok ? [] : ["slur"] }),
        usage: USAGE,
      };
    }
    throw new Error("fake deepseek: unknown prompt");
  };
  return { call, calls };
}

// ── 共用設定 ───────────────────────────────────────────────────────────────

const TODAY = "2026-12-10";
/** 台北 2026-12-10 23:50。假時鐘也從這一刻開始。 */
const NOW = new Date("2026-12-10T15:50:00Z");
/** 假時鐘走不到的死線。 */
const FAR = () => NOW.getTime() + 60_000;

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
  /** 測試可以在跑到一半時改它（假模型每次呼叫都重新讀）。 */
  deepseek?: FakeDeepSeekOptions;
  timeBudget?: CircleGenerationDeps["timeBudget"];
} = {}) {
  const db = new FakeCircleDb();
  const clock: FakeClock = { t: NOW.getTime() };
  const model = fakeDeepSeek(clock, opts.deepseek);
  let tokenCount = 0;
  const deps: CircleGenerationDeps = {
    supabase: db.client(),
    callDeepSeek: model.call,
    apiKey: "test-key",
    config: config(opts.config),
    randomToken: () => `token-${++tokenCount}`,
    timeBudget: opts.timeBudget,
    now: () => clock.t,
  };
  return { db, model, deps, clock, tokensIssued: () => tokenCount };
}

function postKeyOf(params: Params): string {
  return `c:${params.p_author_id}:${params.p_post_date}:${params.p_slot}`;
}

/** 某支 RPC 一被呼叫，假時鐘就往前跳（模擬慢的 DB：認領完就過了死線）。 */
function stallOn(db: FakeCircleDb, clock: FakeClock, fn: string, ms = 150) {
  db.beforeRpc = (name) => {
    if (name === fn) clock.t += ms;
  };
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

Deno.test("每次認領都用新的 token：第一次與 release 後重試都不一樣（#132 主審的條件）", async () => {
  const { db, deps, tokensIssued } = setup({
    deepseek: { postDraft: () => "壞掉的 JSON" },
  });
  // 第一輪：草稿全壞 → 全部 release。
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  // 第二輪：同一批又可以認領（重試）。
  await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });

  const reserves = db.calls("reserve_practice_circle_post");
  const tokens = reserves.map((r) => String(r.p_generation_token));
  assertEquals(tokens.length, 8);
  assertEquals(new Set(tokens).size, tokens.length, "token 不得重複");
  assertEquals(tokensIssued(), tokens.length, "每次認領各叫一次 randomToken");
  // 重試確實發生在同一列上：第二輪認領的就是第一輪 release 的那四則。
  const keys = reserves.map(postKeyOf);
  assertEquals(keys.slice(4), keys.slice(0, 4));
  for (const key of keys.slice(0, 4)) {
    assertEquals(db.posts.get(key)!.attempts, 2);
  }
  // release 用的是那次認領拿到的 token。
  const released = db.calls("release_practice_circle_post").map((r) =>
    String(r.p_generation_token)
  );
  assertEquals(released.sort(), [...tokens].sort());
});

Deno.test("租約逾時後接手（貼文）：租約有效時不接手；過期後換新 token、attempts 加一，舊 token 的 commit／release 被拒（#135 主審 P2）", async () => {
  const deepseek: FakeDeepSeekOptions = {};
  const { db, model, deps, clock } = setup({
    deepseek,
    timeBudget: ZERO_BUDGET,
  });
  // 第一輪：認領到第一則就過了死線 → 不打模型、不 release，那一列握著舊 token。
  stallOn(db, clock, "reserve_practice_circle_post");
  const first = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: clock.t + 100,
  });
  const [held] = db.calls("reserve_practice_circle_post");
  const key = postKeyOf(held);
  const oldToken = String(held.p_generation_token);
  assertEquals(db.calls("reserve_practice_circle_post").length, 1);
  assertEquals(first.outcomes.find((o) => o.key === key)?.outcome, "deadline");
  assertEquals(db.calls("release_practice_circle_post").length, 0);
  assertEquals(model.calls.length, 0);
  const row = db.posts.get(key)!;
  assertEquals([row.status, row.token, row.attempts, row.active], [
    "reserved",
    oldToken,
    1,
    true,
  ]);

  // 第二輪：租約還有效 → 這一則不接手（其他的照補）。
  db.beforeRpc = () => {};
  db.log = [];
  await fillCirclePosts({ deps, now: NOW, deadlineAt: clock.t + 60_000 });
  const second = db.calls("reserve_practice_circle_post").map(postKeyOf);
  assert(second.length > 0);
  assert(!second.includes(key), "租約有效時不能接手");
  assertEquals([row.status, row.token, row.attempts], [
    "reserved",
    oldToken,
    1,
  ]);

  // 租約過期（M1：reserved_at 超過租約秒數）。第三輪接手；新的 worker 生成到一半，
  // 舊的 worker 才回來想 commit／release，兩個都要被拒。
  row.active = false;
  db.log = [];
  const post = circleCanonicalPlan(String(held.p_post_date), [], config())
    .find((p) => circlePostKey(p) === key)!;
  const stale: unknown[] = [];
  let staleWorkerRan = false;
  deepseek.beforeGenerationReply = async () => {
    // 四則平行生成，舊 worker 只回來一次（旗標要在第一個 await 之前立起來）。
    if (staleWorkerRan) return;
    staleWorkerRan = true;
    stale.push(
      await commitCirclePost(deps.supabase, post, {
        token: oldToken,
        body: "舊的 worker 晚到的稿子",
        reviewStatus: null,
        model: "deepseek-flash",
      }),
    );
    const released = await deps.supabase.rpc("release_practice_circle_post", {
      p_author_id: held.p_author_id,
      p_post_date: held.p_post_date,
      p_slot: held.p_slot,
      p_generation_token: oldToken,
      p_max_attempts: 3,
    });
    stale.push(released.data);
    stale.push({
      token: row.token,
      attempts: row.attempts,
      status: row.status,
    });
  };
  const third = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: clock.t + 60_000,
  });
  const retake = db.calls("reserve_practice_circle_post").find((r) =>
    postKeyOf(r) === key
  )!;
  const newToken = String(retake.p_generation_token);
  assert(newToken !== oldToken, "接手要換新 token");
  assertEquals(stale, [
    { committed: false, error: null },
    [{ released: false }],
    { token: newToken, attempts: 2, status: "reserved" },
  ]);
  assertEquals(third.outcomes.find((o) => o.key === key)?.outcome, "committed");
  assertEquals(
    db.calls("commit_practice_circle_post").filter((c) => postKeyOf(c) === key)
      .map((c) => c.p_generation_token),
    [oldToken, newToken],
  );
  assertEquals([row.status, row.attempts], ["ready", 2]);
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
  // 記帳的台北日看呼叫開始的時刻（注入的時鐘），生成與審稿都一樣。
  assert(adds.every((a) => a.p_day === TODAY && Number(a.p_usd) > 0));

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
    deadlineAt: late.clock.t - 1,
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

function viralTarget(id = "V11"): CircleThreadTarget {
  const viral = circleViralPost(id)!;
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

Deno.test("租約逾時後接手（留言串）：租約有效時不接手；過期後換新 token、attempts 加一，舊 token 的 commit／release 被拒（#135 主審 P2）", async () => {
  const deepseek: FakeDeepSeekOptions = {};
  const { db, model, deps, clock } = setup({
    deepseek,
    timeBudget: ZERO_BUDGET,
  });
  const target = viralTarget();
  const waveKey = `${target.postKey}#0`;
  // 第一輪：認領之後就過了死線 → 不打模型、不 release。
  stallOn(db, clock, "reserve_practice_circle_thread");
  const first = await fillCircleThreads({
    deps,
    targets: [target],
    now: NOW,
    deadlineAt: clock.t + 100,
  });
  assertEquals(first.outcomes, [{ key: waveKey, outcome: "deadline" }]);
  const [held] = db.calls("reserve_practice_circle_thread");
  const oldToken = String(held.p_generation_token);
  assertEquals(db.calls("release_practice_circle_thread").length, 0);
  assertEquals(model.calls.length, 0);
  const row = db.threads.get(waveKey)!;
  assertEquals([row.status, row.token, row.attempts, row.active], [
    "reserved",
    oldToken,
    1,
    true,
  ]);

  // 第二輪：租約還有效 → 不接手、也不扣審稿。
  db.beforeRpc = () => {};
  db.log = [];
  const claimsBefore = db.reviewClaims;
  const second = await fillCircleThreads({
    deps,
    targets: [target],
    now: NOW,
    deadlineAt: clock.t + 60_000,
  });
  assertEquals(second.outcomes, []);
  assertEquals(db.calls("reserve_practice_circle_thread").length, 0);
  assertEquals(db.reviewClaims, claimsBefore);
  assertEquals([row.status, row.token, row.attempts], [
    "reserved",
    oldToken,
    1,
  ]);

  // 租約過期：接手；舊 worker 晚到的 commit／release 都被拒。
  row.active = false;
  db.log = [];
  const stale: unknown[] = [];
  let staleWorkerRan = false;
  deepseek.beforeGenerationReply = async () => {
    if (staleWorkerRan) return;
    staleWorkerRan = true;
    stale.push(
      await commitCircleThread(deps.supabase, {
        postKey: target.postKey,
        wave: 0,
        token: oldToken,
        comments: [{
          n: 1,
          parent_n: null,
          author_kind: "passerby",
          author_id: "pb_002",
          body: "舊的 worker 晚到的留言",
          offset_min: 30,
        }],
        reviewStatus: "passed",
        model: "deepseek-flash",
      }),
    );
    const released = await deps.supabase.rpc("release_practice_circle_thread", {
      p_post_key: target.postKey,
      p_wave: 0,
      p_generation_token: oldToken,
      p_max_attempts: 3,
    });
    stale.push(released.data);
    stale.push({
      token: row.token,
      attempts: row.attempts,
      status: row.status,
    });
  };
  const third = await fillCircleThreads({
    deps,
    targets: [target],
    now: NOW,
    deadlineAt: clock.t + 60_000,
  });
  const [retake] = db.calls("reserve_practice_circle_thread");
  const newToken = String(retake.p_generation_token);
  assert(newToken !== oldToken, "接手要換新 token");
  assertEquals(stale, [
    { committed: false, error: null },
    [{ released: false }],
    { token: newToken, attempts: 2, status: "reserved" },
  ]);
  assertEquals(third.outcomes, [{ key: waveKey, outcome: "committed" }]);
  assertEquals(
    db.calls("commit_practice_circle_thread").map((c) => c.p_generation_token),
    [oldToken, newToken],
  );
  assertEquals([row.status, row.attempts], ["ready", 2]);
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
  const { db, deps, clock } = setup({
    timeBudget: { generationMinMs: 3_000, reviewMs: 3_000, perCommentMs: 0 },
  });
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: clock.t + 5_000,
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
  const { db, model, deps, clock } = setup({ timeBudget: ZERO_BUDGET });
  stallOn(db, clock, "reserve_practice_circle_post");
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: clock.t + 100,
  });
  // 確實認領到了（死線是在認領之後才過的），而且只認領了那一則。
  const reserves = db.calls("reserve_practice_circle_post");
  assertEquals(reserves.length, 1);
  const key = postKeyOf(reserves[0]);
  assertEquals(report.outcomes.find((o) => o.key === key)?.outcome, "deadline");
  assertEquals(model.calls.length, 0);
  assertEquals(db.calls("release_practice_circle_post").length, 0);
  // 租約還握著，等逾時再由別人接手。
  assertEquals(db.posts.get(key)!.active, true);
});

Deno.test("模型拖過死線：模型確實有被呼叫，逾時回 deadline、不 release", async () => {
  const { db, model, deps, clock } = setup({
    timeBudget: ZERO_BUDGET,
    deepseek: { postLatencyMs: 250 },
  });
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: clock.t + 200,
  });
  const regular = report.outcomes.filter((o) => !o.outcome.startsWith("viral"));
  assertEquals(regular.length, 4);
  assert(
    regular.every((o) => o.outcome === "deadline"),
    JSON.stringify(regular),
  );
  const posts = model.calls.filter((c) => c.kind === "post");
  assertEquals(posts.length, 4, "四則都真的打了模型");
  // 給模型的逾時是「離死線還剩多少」，看的是注入的時鐘。
  assert(posts.every((c) => c.args.timeoutMs === 200));
  assertEquals(db.calls("release_practice_circle_post").length, 0);
});

Deno.test("審稿因為死線中止：審稿確實有被呼叫，回 deadline，不算審稿不通過、不 release", async () => {
  const { db, model, deps, clock } = setup({
    timeBudget: { generationMinMs: 0, reviewMs: 100, perCommentMs: 0 },
    deepseek: { reviewLatencyMs: 400 },
  });
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: clock.t + 300,
    maxPosts: 50,
  });
  const conditional = new Set(
    db.calls("reserve_practice_circle_post").filter((r) =>
      r.p_risk_tier === "conditional"
    ).map(postKeyOf),
  );
  assert(conditional.size > 0);
  const reviews = model.calls.filter((c) => c.kind === "review");
  assert(reviews.length > 0, "審稿真的打了模型");
  assertEquals(reviews[0].args.timeoutMs, 300);
  for (const o of report.outcomes.filter((o) => conditional.has(o.key))) {
    assertEquals(o.outcome, "deadline");
  }
  assert(!report.outcomes.some((o) => o.outcome === "review_rejected"));
  for (const release of db.calls("release_practice_circle_post")) {
    assert(!conditional.has(postKeyOf(release)));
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

Deno.test("她的回覆另外過她的公開回覆詞表：親密稱呼的那幾則丟掉，路人的照收", async () => {
  const girl = GIRL_PROFILES[0];
  const { db, deps } = setup({
    deepseek: { commentText: () => "謝謝寶貝，今天也辛苦了" },
  });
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
  await fillCircleThreads({
    deps,
    targets,
    now: NOW,
    deadlineAt: FAR(),
    maxThreads: 6,
  });
  const commits = db.calls("commit_practice_circle_thread");
  assert(commits.length > 0, "路人的留言照收，至少有串 commit");
  for (const commit of commits) {
    const comments = commit.p_comments as CircleStoredComment[];
    assert(comments.length > 0);
    assert(
      comments.every((c) => c.author_kind !== "her"),
      "她說「寶貝」的回覆要丟掉",
    );
  }
});

// ── 保險絲：同一批跨過預算就停（#135 主審 P2）──────────────────────────────

/** 今天已經花到只差一點點：開工時保險絲還沒燒斷，一次生成就會跨過預算 3。 */
const ALMOST_SPENT = 3 - 0.00001;

Deno.test("生成那一筆把今天的預算用完：這一批不再審稿（審稿呼叫數 0），release、不 commit", async () => {
  const { db, model, deps } = setup();
  db.cost.set(TODAY, ALMOST_SPENT);
  const report = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(model.calls.map((c) => c.kind), ["thread"]);
  assertEquals(report.outcomes.map((o) => o.outcome), ["fuse_blown"]);
  assertEquals(report.fuseBlown, true);
  assertEquals(db.calls("release_practice_circle_thread").length, 1);
  assertEquals(db.calls("commit_practice_circle_thread").length, 0);
  assert(db.cost.get(TODAY)! >= 3, "生成那一筆確實跨過預算");
});

Deno.test("貼文：生成那幾筆把預算用完，有條件的不審稿、release；不用審稿的已經生成好，照常 commit", async () => {
  const { db, model, deps } = setup();
  db.cost.set(TODAY, ALMOST_SPENT);
  const report = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: FAR(),
    maxPosts: 50,
  });
  const reserved = db.calls("reserve_practice_circle_post");
  const conditional = new Set(
    reserved.filter((r) => r.p_risk_tier === "conditional").map(postKeyOf),
  );
  assert(conditional.size > 0 && conditional.size < reserved.length);
  assertEquals(model.calls.filter((c) => c.kind === "review").length, 0);
  const released = new Set(
    db.calls("release_practice_circle_post").map(postKeyOf),
  );
  for (
    const o of report.outcomes.filter((o) => !o.outcome.startsWith("viral"))
  ) {
    if (conditional.has(o.key)) {
      assertEquals(o.outcome, "fuse_blown");
      assert(released.has(o.key), o.key);
    } else {
      assertEquals(o.outcome, "committed");
    }
  }
  assertEquals(
    db.calls("commit_practice_circle_post").filter((c) =>
      c.p_review_status === "passed"
    ).length,
    0,
  );
  assertEquals(report.fuseBlown, true);
});

Deno.test("審稿前也看一次 DB 上的保險絲：這一筆沒記到帳，但別的請求已經把今天用完，就不審稿", async () => {
  const deepseek: FakeDeepSeekOptions = {};
  const { db, model, deps } = setup({ deepseek });
  db.failRpc.set("add_practice_circle_cost", "boom");
  deepseek.beforeGenerationReply = () => {
    db.cost.set(TODAY, 5);
  };
  const report = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(model.calls.map((c) => c.kind), ["thread"]);
  assertEquals(report.outcomes.map((o) => o.outcome), ["fuse_blown"]);
  assertEquals(report.fuseBlown, true);
  assertEquals(db.calls("release_practice_circle_thread").length, 1);
  assertEquals(db.calls("commit_practice_circle_thread").length, 0);
});

Deno.test("讀不到保險絲、但記帳的回傳已經跨過預算：照樣停（看的是記帳的回傳）", async () => {
  const { db, model, deps } = setup();
  db.cost.set(TODAY, ALMOST_SPENT);
  db.costReadError = "boom";
  const report = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(model.calls.map((c) => c.kind), ["thread"]);
  assertEquals(report.outcomes.map((o) => o.outcome), ["fuse_blown"]);
  assertEquals(db.calls("commit_practice_circle_thread").length, 0);
});

Deno.test("審稿前讀不到保險絲：照舊 fail-open，照樣審稿、commit", async () => {
  const { db, model, deps } = setup();
  db.costReadError = "boom";
  const report = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assertEquals(model.calls.map((c) => c.kind), ["thread", "review"]);
  assertEquals(report.outcomes.map((o) => o.outcome), ["committed"]);
  assertEquals(report.fuseBlown, false);
  assertEquals(
    db.calls("commit_practice_circle_thread")[0].p_review_status,
    "passed",
  );
  assertEquals(db.costReads, 2, "開工與審稿前各讀一次");
});

// ── 審稿回覆格式不對（#135 主審 P2）────────────────────────────────────────

Deno.test("審稿回覆的違規清單格式不對：不算通過、release、不 commit", async () => {
  for (
    const raw of [
      '{"ok":true,"violations":[{"code":"slur"}]}',
      '{"ok":true,"violations":[null]}',
    ]
  ) {
    const posts = setup({ deepseek: { reviewText: () => raw } });
    const report = await fillCirclePosts({
      deps: posts.deps,
      now: NOW,
      deadlineAt: FAR(),
      maxPosts: 50,
    });
    const conditional = new Set(
      posts.db.calls("reserve_practice_circle_post").filter((r) =>
        r.p_risk_tier === "conditional"
      ).map(postKeyOf),
    );
    assert(conditional.size > 0, raw);
    const released = new Set(
      posts.db.calls("release_practice_circle_post").map(postKeyOf),
    );
    for (const o of report.outcomes.filter((o) => conditional.has(o.key))) {
      assertEquals(o.outcome, "review_rejected", raw);
      assert(released.has(o.key), raw);
    }
    assertEquals(
      posts.db.calls("commit_practice_circle_post").filter((c) =>
        c.p_review_status === "passed"
      ).length,
      0,
      raw,
    );

    const threads = setup({ deepseek: { reviewText: () => raw } });
    const result = await fillCircleThreads({
      deps: threads.deps,
      targets: [viralTarget()],
      now: NOW,
      deadlineAt: FAR(),
    });
    assertEquals(result.outcomes.map((o) => o.outcome), [
      "review_rejected",
    ], raw);
    assertEquals(threads.db.calls("commit_practice_circle_thread").length, 0);
    assertEquals(threads.db.calls("release_practice_circle_thread").length, 1);
  }
});

// ── 最後一次嘗試碰到死線（#135 主審 P3）────────────────────────────────────

interface LastAttemptCase {
  name: string;
  deepseek?: FakeDeepSeekOptions;
  timeBudget: CircleGenerationDeps["timeBudget"];
  deadlineMs: number;
  stall?: boolean;
  maxPosts?: number;
  /** 這個情境下模型被呼叫到的種類（逾時的案例要真的打到模型）。 */
  modelKinds: (calls: ReturnType<typeof fakeDeepSeek>["calls"]) => void;
}

const LAST_ATTEMPT_POST_CASES: LastAttemptCase[] = [
  {
    name: "認領之後才過死線",
    timeBudget: ZERO_BUDGET,
    deadlineMs: 100,
    stall: true,
    modelKinds: (calls) => assertEquals(calls.length, 0),
  },
  {
    name: "模型拖過死線",
    timeBudget: ZERO_BUDGET,
    deadlineMs: 200,
    deepseek: { postLatencyMs: 1_000 },
    modelKinds: (calls) => {
      assert(calls.length > 0 && calls.every((c) => c.kind === "post"));
    },
  },
  {
    name: "審稿因為死線中止",
    timeBudget: { generationMinMs: 0, reviewMs: 100, perCommentMs: 0 },
    deadlineMs: 300,
    deepseek: { reviewLatencyMs: 1_000 },
    maxPosts: 50,
    modelKinds: (calls) => assert(calls.some((c) => c.kind === "review")),
  },
];

/** NOW 這一刻到時間的一般貼文，全部預先放成「已經試過 2 次、租約過期、可以接手」。 */
function seedSecondAttempts(db: FakeCircleDb): void {
  for (const day of [TODAY, addDaysToIsoDate(TODAY, -1)]) {
    for (const post of circleCanonicalPlan(day, [], config())) {
      if (post.kind === "viral") continue;
      if (circlePostedAt(post).getTime() > NOW.getTime()) continue;
      db.posts.set(circlePostKey(post), {
        status: "reserved",
        token: "stale-token",
        attempts: 2,
        active: false,
        postTypeId: post.postTypeId,
        authorId: post.authorId,
        postDate: post.postDate,
      });
    }
  }
}

Deno.test("第三次嘗試碰到死線（認領後、模型逾時、審稿逾時）：release，那一則轉成 exhausted", async () => {
  for (const c of LAST_ATTEMPT_POST_CASES) {
    const { db, model, deps, clock } = setup({
      deepseek: c.deepseek,
      timeBudget: c.timeBudget,
    });
    seedSecondAttempts(db);
    if (c.stall) stallOn(db, clock, "reserve_practice_circle_post");
    const report = await fillCirclePosts({
      deps,
      now: NOW,
      deadlineAt: clock.t + c.deadlineMs,
      maxPosts: c.maxPosts,
    });
    c.modelKinds(model.calls);
    const reserves = db.calls("reserve_practice_circle_post");
    assert(reserves.length > 0, c.name);
    const releases = new Map(
      db.calls("release_practice_circle_post").map((r) => [
        postKeyOf(r),
        String(r.p_generation_token),
      ]),
    );
    let exhausted = 0;
    for (const reserve of reserves) {
      const key = postKeyOf(reserve);
      const row = db.posts.get(key)!;
      assertEquals(row.attempts, 3, `${c.name} ${key}`);
      const outcome = report.outcomes.find((o) => o.key === key)?.outcome;
      if (outcome === "deadline") {
        // 不 release 的話，attempts 已滿的列之後不會再被認領，永遠停在 reserved。
        assertEquals(row.status, "exhausted", `${c.name} ${key}`);
        assertEquals(releases.get(key), String(reserve.p_generation_token));
        exhausted++;
      } else {
        assertEquals(outcome, "committed", `${c.name} ${key}`);
      }
    }
    assert(exhausted > 0, c.name);
  }
});

Deno.test("留言串第三次嘗試碰到死線（認領後、模型逾時、審稿逾時）：release，那一波轉成 exhausted", async () => {
  const cases: LastAttemptCase[] = [
    LAST_ATTEMPT_POST_CASES[0],
    {
      ...LAST_ATTEMPT_POST_CASES[1],
      deepseek: { threadLatencyMs: 1_000 },
      modelKinds: (calls) => assertEquals(calls.map((m) => m.kind), ["thread"]),
    },
    {
      ...LAST_ATTEMPT_POST_CASES[2],
      modelKinds: (calls) =>
        assertEquals(calls.map((m) => m.kind), ["thread", "review"]),
    },
  ];
  for (const c of cases) {
    const { db, model, deps, clock } = setup({
      deepseek: c.deepseek,
      timeBudget: c.timeBudget,
    });
    const target = viralTarget();
    const waveKey = `${target.postKey}#0`;
    db.threads.set(waveKey, {
      status: "reserved",
      token: "stale-token",
      attempts: 2,
      active: false,
      heat: 3,
    });
    if (c.stall) stallOn(db, clock, "reserve_practice_circle_thread");
    const report = await fillCircleThreads({
      deps,
      targets: [target],
      now: NOW,
      deadlineAt: clock.t + c.deadlineMs,
    });
    assertEquals(report.outcomes, [{ key: waveKey, outcome: "deadline" }]);
    c.modelKinds(model.calls);
    const [reserve] = db.calls("reserve_practice_circle_thread");
    const [release] = db.calls("release_practice_circle_thread");
    assertEquals(release?.p_generation_token, reserve.p_generation_token);
    const row = db.threads.get(waveKey)!;
    assertEquals([row.status, row.attempts], ["exhausted", 3], c.name);
  }
});

// ── #137 主審（含 #135 第 2 輪留下的）─────────────────────────────────────

Deno.test("等保險絲重讀的時候，別的分支已經確認超支：讀回舊值或讀不到，都不再打審稿", async () => {
  const callCost = deepseekCostUsd(USAGE, NOW);
  for (const readFails of [false, true]) {
    const deepseek: FakeDeepSeekOptions = {};
    const { db, model, deps } = setup({ deepseek });
    // 第一筆生成記帳還沒到預算，第二筆才跨過。
    db.cost.set(TODAY, 3 - callCost * 1.5);
    if (readFails) db.costReadError = "boom";
    let releaseSecond!: () => void;
    const secondHeld = new Promise<void>((resolve) => releaseSecond = resolve);
    let openRead!: () => void;
    const readHeld = new Promise<void>((resolve) => openRead = resolve);
    let generations = 0;
    deepseek.beforeGenerationReply = async () => {
      if (++generations === 1) {
        // A 生成完、審稿前讀保險絲時卡住；這時才放 B 回來。
        db.costReadGate = () => {
          db.costReadGate = null;
          releaseSecond();
          return readHeld;
        };
        return;
      }
      await secondHeld;
    };
    // B 記帳跨過預算、把自己 release 掉之後，A 的讀取才回來（舊值或失敗）。
    db.beforeRpc = (fn) => {
      if (fn === "release_practice_circle_thread") openRead();
    };
    const report = await fillCircleThreads({
      deps,
      targets: [viralTarget("V11"), viralTarget("V16")],
      now: NOW,
      deadlineAt: FAR(),
      maxThreads: 2,
    });
    const label = readFails ? "讀不到" : "讀到舊值";
    assertEquals(model.calls.filter((c) => c.kind === "thread").length, 2);
    assertEquals(
      model.calls.filter((c) => c.kind === "review").length,
      0,
      label,
    );
    assertEquals(
      report.outcomes.map((o) => o.outcome),
      ["fuse_blown", "fuse_blown"],
      label,
    );
    assertEquals(db.calls("commit_practice_circle_thread").length, 0, label);
  }
});

Deno.test("已經確認超支：生成函式一進來就停，任何 DB 都不讀（#137 主審第 2 輪 P2）", async () => {
  const { db, model, deps } = setup();
  const stop = newCircleStop();
  stop.blown = true;
  // 停止之後的前置 RPC 一被呼叫就失敗；另外也數所有 DB 呼叫。
  db.beforeRpc = (fn) => {
    throw new Error(`停止之後不該呼叫 ${fn}`);
  };
  const posts = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: FAR(),
    stop,
  });
  const threads = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
    stop,
  });
  assertEquals(posts.fuseBlown, true);
  assertEquals(threads.fuseBlown, true);
  assertEquals(posts.outcomes, [], "不是 state_unavailable，是已知的停止");
  assertEquals(threads.outcomes, []);
  assertEquals(db.log.length, 0, "沒有呼叫任何 RPC");
  assertEquals(db.costReads, 0, "也沒讀花費帳本");
  assertEquals(model.calls.length, 0);
});

Deno.test("同一個請求共用停止狀態：前一批已經確認超支，後面的批次讀不到保險絲也不再打模型", async () => {
  const { db, model, deps } = setup();
  db.cost.set(TODAY, ALMOST_SPENT);
  const stop = newCircleStop();
  const posts = await fillCirclePosts({
    deps,
    now: NOW,
    deadlineAt: FAR(),
    stop,
  });
  assertEquals(stop.blown, true, "貼文那一批跨過預算");
  assertEquals(posts.fuseBlown, true);
  const calls = model.calls.length;
  // 下一批讀保險絲剛好失敗（fail-open），但同一個請求已經有超支的證據。
  db.costReadError = "boom";
  const reads = db.costReads;
  const threads = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
    stop,
  });
  assertEquals(threads.fuseBlown, true);
  assertEquals(model.calls.length, calls, "不再打模型");
  assertEquals(db.costReads, reads, "也不必再讀 DB");
  assertEquals(db.calls("reserve_practice_circle_thread").length, 0);
  // 沒有共用（沒有超支的證據）時照舊 fail-open。
  const fresh = await fillCircleThreads({
    deps,
    targets: [viralTarget()],
    now: NOW,
    deadlineAt: FAR(),
  });
  assert(model.calls.length > calls, "讀不到照舊 fail-open，去打模型");
  assert(fresh.outcomes.length > 0);
});

Deno.test("第三次碰到死線的清理最多等一下：release 卡住或報錯都回 deadline_cleanup_pending，不當成已經用完", async () => {
  for (const mode of ["hang", "error"] as const) {
    const { db, deps, clock } = setup({ timeBudget: ZERO_BUDGET });
    seedSecondAttempts(db);
    stallOn(db, clock, "reserve_practice_circle_post");
    if (mode === "hang") {
      db.rpcGate = (fn) =>
        fn === "release_practice_circle_post" ? new Promise(() => {}) : null;
    } else {
      db.failRpc.set("release_practice_circle_post", "boom");
    }
    const report = await fillCirclePosts({
      deps: { ...deps, deadlineCleanupMs: 0 },
      now: NOW,
      deadlineAt: clock.t + 100,
    });
    const [reserve] = db.calls("reserve_practice_circle_post");
    const key = postKeyOf(reserve);
    assertEquals(
      report.outcomes.find((o) => o.key === key)?.outcome,
      "deadline_cleanup_pending",
      mode,
    );
    assertEquals(db.calls("release_practice_circle_post").length, 1, mode);
    assertEquals(db.posts.get(key)!.status, "reserved", "沒確認就不算用完");
  }
  // 留言串也一樣。
  const { db, deps, clock } = setup({ timeBudget: ZERO_BUDGET });
  const target = viralTarget();
  db.threads.set(`${target.postKey}#0`, {
    status: "reserved",
    token: "stale-token",
    attempts: 2,
    active: false,
    heat: 3,
  });
  stallOn(db, clock, "reserve_practice_circle_thread");
  db.rpcGate = (fn) =>
    fn === "release_practice_circle_thread" ? new Promise(() => {}) : null;
  const report = await fillCircleThreads({
    deps: { ...deps, deadlineCleanupMs: 0 },
    targets: [target],
    now: NOW,
    deadlineAt: clock.t + 100,
  });
  assertEquals(report.outcomes, [{
    key: `${target.postKey}#0`,
    outcome: "deadline_cleanup_pending",
  }]);
});

Deno.test("認領連續報錯 3 次就整批停，不把到時間的候選一則一則試完", async () => {
  const posts = setup();
  posts.db.reserveErrorFor = () => "reserve_practice_circle_post: boom";
  const report = await fillCirclePosts({
    deps: posts.deps,
    now: NOW,
    deadlineAt: FAR(),
    maxPosts: 50,
  });
  assertEquals(posts.db.calls("reserve_practice_circle_post").length, 3);
  assertEquals(
    report.outcomes.filter((o) => o.outcome === "reserve_error").length,
    3,
  );
  assertEquals(posts.model.calls.length, 0);

  const threads = setup();
  threads.db.reserveErrorFor = () => "reserve_practice_circle_thread: boom";
  await fillCircleThreads({
    deps: threads.deps,
    targets: readyTargets(threads.db, 12),
    now: NOW,
    deadlineAt: FAR(),
    maxThreads: 12,
  });
  assertEquals(threads.db.calls("reserve_practice_circle_thread").length, 3);
  assertEquals(threads.model.calls.length, 0);
});

Deno.test("認領報錯中間只要有一次成功，就重新計數：隔一則報一次錯，照樣補滿 4 則", async () => {
  const { db, deps } = setup();
  let attempts = 0;
  db.reserveErrorFor = () =>
    attempts++ % 2 === 0 ? "reserve_practice_circle_post: boom" : null;
  const report = await fillCirclePosts({ deps, now: NOW, deadlineAt: FAR() });
  const regular = report.outcomes.filter((o) => !o.outcome.startsWith("viral"));
  assertEquals(regular.filter((o) => o.outcome === "committed").length, 4);
  assert(regular.filter((o) => o.outcome === "reserve_error").length >= 3);
});
