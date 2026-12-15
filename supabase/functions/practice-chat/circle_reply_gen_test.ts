// 生活圈 AI 回覆的生成（circle_reply_gen.ts）的自測：假的 M2（認領、寫入、交還、等著的列，
// 照 migration 的規則）、假的 D27 帳本、假的 DeepSeek。零網路、零真 DB。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import type { CircleDomainCode } from "./circle_content_types.ts";
import {
  CIRCLE_REPLY_LAZY_FILL_MAX,
  CIRCLE_REPLY_LAZY_FILL_MAX_AGE_MS,
  type CircleReplyGenerationDeps,
  type CircleReplyHerStanding,
  type CircleReplyThread,
  type CircleReplyTimeBudget,
  fillCircleAiReplies,
  generateCircleAiReply,
  newCircleReplyStop,
} from "./circle_reply_gen.ts";
import type {
  CircleReplyBranchNode,
  CircleReplyCommentNode,
} from "./circle_reply_prompt.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";
import { CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS } from "./circle_user_db_contract.ts";
import {
  DEEPSEEK_MODEL,
  type DeepSeekArgs,
  DeepSeekCallError,
  type DeepSeekResult,
} from "./deepseek.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import { replyStyleFor } from "./reply_style.ts";

type Params = Record<string, unknown>;

const USER = "11111111-1111-4111-8111-111111111111";
const HER = GIRL_PROFILES[0];
const PB = CIRCLE_PASSERSBY[0];
const PB2 = CIRCLE_PASSERSBY[1];
const CITY = CIRCLE_CITY_ACCOUNTS[0];
const HER_POST = `g:${HER.profileId}:2026-12-10:0`;
const PB_POST = `c:${PB.id}:2026-12-10:0`;
const CITY_POST = `c:${CITY.id}:2026-12-10:0`;

/** 台北 2026-12-10 15:00。假時鐘從這一刻開始。 */
const NOW = new Date("2026-12-10T07:00:00Z");
const TODAY = "2026-12-10";
const BUDGET = 3;

function userId(n: number): string {
  return `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
}

function aiId(n: number): string {
  return `0000000a-0000-4000-a000-${String(n).padStart(12, "0")}`;
}

// ── 假 M2 與 D27 帳本 ──────────────────────────────────────────────────────

type AiStatus = "pending" | "ready" | "skipped" | "exhausted";

interface FakeAiRow {
  id: string;
  postKey: string;
  parentRef: string;
  authorKind: "her" | "passerby" | "city";
  authorId: string;
  depth: number;
  status: AiStatus;
  attempts: number;
  token: string | null;
  reservedAt: number | null;
  visibleAt: number;
  action: string | null;
  body: string | null;
  model: string | null;
}

interface FakeClock {
  t: number;
}

const M2_RPCS = new Set([
  "reserve_practice_circle_ai_reply",
  "commit_practice_circle_ai_reply",
  "release_practice_circle_ai_reply",
  "list_practice_circle_pending_ai_replies",
]);

class FakeReplyDb {
  readonly ai = new Map<string, FakeAiRow>();
  /** commit 帶 p_boundary 時，記在哪一列使用者的回覆上（parent_ref 指的那一列）。 */
  readonly boundary = new Set<string>();
  readonly log: Array<{ fn: string; params: Params }> = [];
  readonly tables: string[] = [];
  readonly cost = new Map<string, number>();
  /** 每一列用過的 token（M2 只擋租約過期的舊 token；這裡更嚴，任何重用都丟）。 */
  readonly usedTokens = new Map<string, Set<string>>();
  usage = 0;
  /** 下一次真的要認領時，per-user 用量丟這個錯（整筆 rollback）。 */
  rateLimit: string | null = null;
  readonly failRpc = new Map<string, string>();
  readonly gates = new Map<string, () => Promise<void>>();
  /** 這支 RPC 回應之前先跑（模擬同一時間別的 worker）。 */
  readonly before = new Map<string, () => void>();
  costReads = 0;

  constructor(private readonly clock: FakeClock) {}

  calls(fn: string) {
    return this.log.filter((c) => c.fn === fn);
  }

  seed(
    row: Pick<FakeAiRow, "id" | "postKey" | "parentRef" | "authorKind" | "authorId"> &
      Partial<FakeAiRow>,
  ): FakeAiRow {
    const full: FakeAiRow = {
      depth: 0,
      status: "pending",
      attempts: 0,
      token: null,
      reservedAt: null,
      visibleAt: this.clock.t + 10 * 60_000,
      action: null,
      body: null,
      model: null,
      ...row,
    };
    this.ai.set(full.id, full);
    return full;
  }

  client(): CircleReplyGenerationDeps["supabase"] {
    // deno-lint-ignore no-this-alias
    const db = this;
    return {
      rpc(fn: string, params: Params) {
        db.log.push({ fn, params });
        const respond = () => {
          db.before.get(fn)?.();
          const fail = db.failRpc.get(fn);
          if (fail !== undefined) {
            return { data: null, error: { message: fail } };
          }
          try {
            return { data: db.handle(fn, params), error: null };
          } catch (e) {
            return {
              data: null,
              error: { message: e instanceof Error ? e.message : String(e) },
            };
          }
        };
        const gate = db.gates.get(fn);
        return gate ? gate().then(respond) : Promise.resolve(respond());
      },
      from(table: string) {
        db.tables.push(table);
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
                return Promise.resolve({
                  data: db.cost.has(day) ? { spent_usd: db.cost.get(day) } : null,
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

  private handle(fn: string, p: Params): unknown {
    switch (fn) {
      case "reserve_practice_circle_ai_reply":
        return this.reserve(p);
      case "commit_practice_circle_ai_reply":
        return this.commit(p);
      case "release_practice_circle_ai_reply":
        return this.release(p);
      case "list_practice_circle_pending_ai_replies":
        return this.listPending(p);
      case "add_practice_circle_cost": {
        const total = (this.cost.get(String(p.p_day)) ?? 0) + Number(p.p_usd);
        this.cost.set(String(p.p_day), total);
        return total;
      }
      default:
        throw new Error(`fake db: unknown rpc ${fn}`);
    }
  }

  private mine(p: Params): FakeAiRow | undefined {
    return p.p_user_id === USER
      ? this.ai.get(String(p.p_ai_reply_id))
      : undefined;
  }

  private reserve(p: Params) {
    const none = {
      post_key: null,
      parent_ref: null,
      author_kind: null,
      author_id: null,
      depth: null,
    };
    const row = this.mine(p);
    if (!row) {
      return [{ claimed: false, outcome: "not_found", attempt_count: null, ...none }];
    }
    if (row.status !== "pending") {
      return [{ claimed: false, outcome: row.status, attempt_count: row.attempts, ...none }];
    }
    const leaseMs = Number(p.p_lease_seconds) * 1000;
    if (row.token !== null && row.reservedAt! + leaseMs > this.clock.t) {
      return [{ claimed: false, outcome: "leased", attempt_count: row.attempts, ...none }];
    }
    const token = String(p.p_generation_token);
    const used = this.usedTokens.get(row.id) ?? new Set<string>();
    if (used.has(token)) {
      throw new Error("reserve_practice_circle_ai_reply: generation token reused");
    }
    if (row.attempts >= 2) {
      row.status = "exhausted";
      row.token = null;
      row.reservedAt = null;
      return [{ claimed: false, outcome: "exhausted", attempt_count: row.attempts, ...none }];
    }
    if (p.p_count_user_usage === true) {
      if (this.rateLimit !== null) throw new Error(this.rateLimit);
      this.usage++;
    }
    used.add(token);
    this.usedTokens.set(row.id, used);
    row.attempts++;
    row.token = token;
    row.reservedAt = this.clock.t;
    return [{
      claimed: true,
      outcome: null,
      attempt_count: row.attempts,
      post_key: row.postKey,
      parent_ref: row.parentRef,
      author_kind: row.authorKind,
      author_id: row.authorId,
      depth: row.depth,
    }];
  }

  private commit(p: Params) {
    const action = p.p_action;
    if (action !== "reply" && action !== "like" && action !== "ignore") {
      throw new Error("commit: invalid p_action");
    }
    if (action === "reply") {
      const body = p.p_body;
      if (
        typeof body !== "string" || [...body].length < 1 ||
        [...body].length > 80 || body !== body.trim()
      ) {
        throw new Error("commit: invalid p_body");
      }
    } else if (p.p_body !== null) {
      throw new Error("commit: like and ignore take no body");
    }
    if (typeof p.p_boundary !== "boolean") throw new Error("commit: p_boundary");
    if (
      typeof p.p_model !== "string" || p.p_model.length === 0 ||
      p.p_model.length > 64
    ) {
      throw new Error("commit: invalid p_model");
    }
    const row = this.mine(p);
    if (
      !row || row.status !== "pending" || row.token === null ||
      row.token !== p.p_generation_token
    ) {
      return [{ committed: false }];
    }
    row.action = action;
    row.status = action === "ignore" ? "skipped" : "ready";
    row.body = action === "reply" ? String(p.p_body) : null;
    if (action !== "ignore") row.visibleAt = Math.max(row.visibleAt, this.clock.t);
    row.model = p.p_model;
    row.token = null;
    row.reservedAt = null;
    if (p.p_boundary) this.boundary.add(row.parentRef.slice(2));
    return [{ committed: true }];
  }

  private release(p: Params) {
    const row = this.mine(p);
    if (
      !row || row.status !== "pending" || row.token === null ||
      row.token !== p.p_generation_token
    ) {
      return [{ released: false }];
    }
    row.status = row.attempts >= 2 ? "exhausted" : "pending";
    row.token = null;
    row.reservedAt = null;
    return [{ released: true }];
  }

  private listPending(p: Params) {
    const keys = p.p_post_keys as string[];
    const leaseMs = Number(p.p_lease_seconds) * 1000;
    if (p.p_user_id !== USER) return [];
    return [...this.ai.values()]
      .filter((r) => keys.includes(r.postKey) && r.status === "pending")
      .sort((a, b) => a.visibleAt - b.visibleAt || a.id.localeCompare(b.id))
      .map((r) => ({
        id: r.id,
        post_key: r.postKey,
        attempt_count: r.attempts,
        claimable: r.attempts < 2 &&
          (r.token === null || r.reservedAt! + leaseMs <= this.clock.t),
        visible_at: new Date(r.visibleAt).toISOString(),
      }));
  }
}

// ── 假 DeepSeek ────────────────────────────────────────────────────────────

const USAGE = {
  promptTokens: 1_000,
  promptCacheHitTokens: 0,
  promptCacheMissTokens: 1_000,
  completionTokens: 100,
};

const REPLY_TEXT = "哈哈真的假的";

interface FakeModelOptions {
  /** 回覆呼叫的原始輸出；預設一則合格的留言。 */
  reply?: (args: DeepSeekArgs) => string;
  /** 回覆呼叫丟這個錯。 */
  replyError?: () => Error;
  /** 回覆要花多久（毫秒）；比這次給的 timeoutMs 長，就在 timeoutMs 時丟逾時。 */
  replyLatencyMs?: number;
  /** 回覆回應之前先跑（模擬同一時間別的 worker）。 */
  beforeReply?: () => void;
  reviewOk?: boolean;
  /** 審稿不通過時回的違規清單；預設 `["slur"]`。 */
  reviewViolations?: string[];
  reviewLatencyMs?: number;
}

function fakeDeepSeek(clock: FakeClock, opts: FakeModelOptions) {
  const calls: Array<{ kind: "reply" | "review"; args: DeepSeekArgs }> = [];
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
    if (system.startsWith("你在幫台灣的模擬社群「生活圈」寫一則回覆")) {
      calls.push({ kind: "reply", args });
      await elapse(args, opts.replyLatencyMs);
      opts.beforeReply?.();
      if (opts.replyError) throw opts.replyError();
      return {
        text: opts.reply?.(args) ??
          JSON.stringify({ action: "reply", text: REPLY_TEXT, boundary: false }),
        usage: USAGE,
      };
    }
    if (system.startsWith("你是台灣模擬社群「生活圈」的審稿員")) {
      calls.push({ kind: "review", args });
      await elapse(args, opts.reviewLatencyMs);
      const ok = opts.reviewOk ?? true;
      return {
        text: JSON.stringify({
          ok,
          violations: ok ? [] : opts.reviewViolations ?? ["slur"],
        }),
        usage: USAGE,
      };
    }
    throw new Error("fake deepseek: unknown prompt");
  };
  return { call, calls };
}

// ── 共用設定 ───────────────────────────────────────────────────────────────

function setup(opts: {
  model?: FakeModelOptions;
  budget?: number | null;
  countUserUsage?: boolean;
  replyStyleEnabled?: boolean;
  deadlineCleanupMs?: number;
  timeBudget?: CircleReplyTimeBudget;
} = {}) {
  const clock: FakeClock = { t: NOW.getTime() };
  const db = new FakeReplyDb(clock);
  const modelOpts = opts.model ?? {};
  const model = fakeDeepSeek(clock, modelOpts);
  let tokens = 0;
  const deps: CircleReplyGenerationDeps = {
    supabase: db.client(),
    callDeepSeek: model.call,
    apiKey: "test-key",
    costBudgetUsd: opts.budget === undefined ? BUDGET : opts.budget,
    countUserUsage: opts.countUserUsage ?? true,
    replyStyleEnabled: opts.replyStyleEnabled ?? false,
    randomToken: () => `token-${++tokens}`,
    now: () => clock.t,
    deadlineCleanupMs: opts.deadlineCleanupMs,
    timeBudget: opts.timeBudget,
  };
  return { clock, db, model, modelOpts, deps };
}

type Env = ReturnType<typeof setup>;

function herPost(): CircleReplyThread["post"] {
  return {
    postKey: HER_POST,
    kind: "her",
    authorId: HER.profileId,
    topicTag: "D23",
    format: "her",
    threadRules: [],
    body: "下班看到的晚霞",
  };
}

function pbPost(topicTag: CircleDomainCode = "D01"): CircleReplyThread["post"] {
  return {
    postKey: PB_POST,
    kind: "passerby",
    authorId: PB.id,
    topicTag,
    format: "F01",
    threadRules: [],
    body: "今天的便當好好吃",
  };
}

function cityPost(): CircleReplyThread["post"] {
  return {
    postKey: CITY_POST,
    kind: "city",
    authorId: CITY.id,
    topicTag: "D01",
    format: "F01",
    threadRules: [],
    body: "巷口新開的麵店",
  };
}

function userNode(
  n: number,
  parentRef: string,
  body: string,
  postKey: string,
): CircleReplyBranchNode {
  return {
    id: userId(n),
    postKey,
    parentRef,
    authorKind: "user",
    authorId: null,
    body,
    action: null,
  };
}

function makeThread(
  post: CircleReplyThread["post"],
  opts: {
    heat?: number;
    comments?: CircleReplyCommentNode[];
    branch?: CircleReplyBranchNode[];
    standing?: () => Promise<CircleReplyHerStanding | null>;
  } = {},
): CircleReplyThread & { standingAsked: string[] } {
  const standingAsked: string[] = [];
  return {
    post,
    heat: opts.heat ?? 0,
    comments: opts.comments ?? [],
    branch: opts.branch ??
      [userNode(1, post.postKey, "好美喔", post.postKey)],
    herStanding: (herId) => {
      standingAsked.push(herId);
      return opts.standing?.() ??
        Promise.resolve({ relationship: "personal", guarded: false });
    },
    standingAsked,
  };
}

/** 一列等著的 AI 回覆，回的是 `userId(userN)` 那一則。 */
function seedAi(
  env: Env,
  n: number,
  post: string,
  author: { kind: FakeAiRow["authorKind"]; id: string },
  over: Partial<FakeAiRow> = {},
  userN = 1,
): FakeAiRow {
  return env.db.seed({
    id: aiId(n),
    postKey: post,
    parentRef: `u:${userId(userN)}`,
    authorKind: author.kind,
    authorId: author.id,
    ...over,
  });
}

function generate(
  env: Env,
  id: string,
  thread: CircleReplyThread,
  opts: {
    deadlineAt?: number;
    stop?: ReturnType<typeof newCircleReplyStop>;
  } = {},
): Promise<string> {
  return generateCircleAiReply({
    deps: env.deps,
    userId: USER,
    aiReplyId: id,
    thread,
    deadlineAt: opts.deadlineAt ?? env.clock.t + 25_000,
    stop: opts.stop ?? newCircleReplyStop(),
    source: "send",
  });
}

const HER_AUTHOR = { kind: "her", id: HER.profileId } as const;
const PB_AUTHOR = { kind: "passerby", id: PB.id } as const;
const CITY_AUTHOR = { kind: "city", id: CITY.id } as const;

// ── 送出後的生成 ───────────────────────────────────────────────────────────

Deno.test("生成：她回一則留言 → ready、內文、模型名；認領計用量、帶租約秒數；不審稿；記一筆花費", async () => {
  const env = setup();
  const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
  const thread = makeThread(herPost());
  assertEquals(await generate(env, row.id, thread), "committed");

  assertEquals(row.status, "ready");
  assertEquals(row.action, "reply");
  assertEquals(row.body, REPLY_TEXT);
  assertEquals(row.model, DEEPSEEK_MODEL);
  assertEquals(row.token, null);
  assertEquals(row.attempts, 1);
  assertEquals(env.db.boundary.size, 0);
  assertEquals(env.db.usage, 1);
  assertEquals(thread.standingAsked, [HER.profileId]);

  const [reserve] = env.db.calls("reserve_practice_circle_ai_reply");
  assertEquals(reserve.params.p_user_id, USER);
  assertEquals(reserve.params.p_ai_reply_id, row.id);
  assertEquals(reserve.params.p_generation_token, "token-1");
  assertEquals(reserve.params.p_count_user_usage, true);
  assertEquals(
    reserve.params.p_lease_seconds,
    CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  );
  const [commit] = env.db.calls("commit_practice_circle_ai_reply");
  assertEquals(commit.params.p_generation_token, "token-1");
  assertEquals(commit.params.p_boundary, false);
  assertEquals(env.db.calls("release_practice_circle_ai_reply").length, 0);

  assertEquals(env.model.calls.map((c) => c.kind), ["reply"]);
  const args = env.model.calls[0].args;
  assertEquals(args.jsonMode, true);
  assertEquals(args.maxTokens, 200);
  assertEquals(args.temperature, 0.9);
  assert(args.timeoutMs <= 12_000);
  assert(
    args.messages[1].content.includes(
      "<user_reply_untrusted>好美喔</user_reply_untrusted>",
    ),
  );
  assertEquals(env.db.calls("add_practice_circle_cost").length, 1);
  assert((env.db.cost.get(TODAY) ?? 0) > 0);
});

Deno.test("生成：測試帳號不計 per-user 用量；路人、城市帳號照樣生成（不讀她的關係）", async () => {
  const env = setup({ countUserUsage: false });
  const pbRow = seedAi(env, 1, PB_POST, PB_AUTHOR);
  const pbThread = makeThread(pbPost());
  assertEquals(await generate(env, pbRow.id, pbThread), "committed");
  assertEquals(
    env.db.calls("reserve_practice_circle_ai_reply")[0].params.p_count_user_usage,
    false,
  );
  assertEquals(env.db.usage, 0);
  assertEquals(pbThread.standingAsked, []);

  const cityRow = seedAi(env, 2, CITY_POST, CITY_AUTHOR);
  const cityThread = makeThread(cityPost());
  assertEquals(await generate(env, cityRow.id, cityThread), "committed");
  assertEquals(cityRow.status, "ready");
  assertEquals(env.model.calls.map((c) => c.kind), ["reply", "reply"]);
});

Deno.test("越界只記她的：她回覆帶越界 → 記在你那一則；她按讚帶越界 → 不回並記越界；路人判定越界不記", async () => {
  const env = setup({
    model: {
      reply: () =>
        JSON.stringify({ action: "reply", text: "這樣講不太好喔", boundary: true }),
    },
  });
  const her = seedAi(env, 1, HER_POST, HER_AUTHOR);
  assertEquals(await generate(env, her.id, makeThread(herPost())), "committed");
  assertEquals(her.status, "ready");
  assertEquals(
    env.db.calls("commit_practice_circle_ai_reply")[0].params.p_boundary,
    true,
  );
  assertEquals([...env.db.boundary], [userId(1)]);

  env.modelOpts.reply = () => JSON.stringify({ action: "like", boundary: true });
  const herLike = seedAi(env, 2, HER_POST, HER_AUTHOR, {}, 2);
  const branch = [userNode(2, HER_POST, "妳好正", HER_POST)];
  assertEquals(
    await generate(env, herLike.id, makeThread(herPost(), { branch })),
    "committed",
  );
  assertEquals(herLike.status, "skipped");
  assertEquals(herLike.action, "ignore");
  assertEquals(herLike.body, null);
  assertEquals(env.db.boundary.has(userId(2)), true);

  env.modelOpts.reply = () =>
    JSON.stringify({ action: "reply", text: "冷靜一點", boundary: true });
  const pb = seedAi(env, 3, PB_POST, PB_AUTHOR, {}, 3);
  assertEquals(
    await generate(
      env,
      pb.id,
      makeThread(pbPost(), {
        branch: [userNode(3, PB_POST, "閉嘴啦", PB_POST)],
      }),
    ),
    "committed",
  );
  assertEquals(pb.status, "ready");
  assertEquals(
    env.db.calls("commit_practice_circle_ai_reply")[2].params.p_boundary,
    false,
  );
  assertEquals(env.db.boundary.has(userId(3)), false);
});

Deno.test("按讚與不回：like → ready 沒有內文；ignore → skipped；吵架串裡也不審（沒有文字）", async () => {
  const env = setup({
    model: { reply: () => JSON.stringify({ action: "like" }) },
  });
  const like = seedAi(env, 1, PB_POST, PB_AUTHOR);
  const fight = makeThread(pbPost(), { heat: 2 });
  assertEquals(await generate(env, like.id, fight), "committed");
  assertEquals([like.status, like.action, like.body], ["ready", "like", null]);
  assertEquals(
    env.db.calls("commit_practice_circle_ai_reply")[0].params.p_body,
    null,
  );

  env.modelOpts.reply = () => JSON.stringify({ action: "ignore" });
  const ignore = seedAi(env, 2, PB_POST, PB_AUTHOR);
  assertEquals(await generate(env, ignore.id, fight), "committed");
  assertEquals([ignore.status, ignore.action], ["skipped", "ignore"]);
  assertEquals(env.model.calls.map((c) => c.kind), ["reply", "reply"]);
});

// ── 保險絲與時間 ───────────────────────────────────────────────────────────

Deno.test("保險絲：今天已經燒斷 → 不認領、不呼叫模型（那一則照樣等著）；共用的已經停了連帳本都不讀；預算關完全不碰帳本", async () => {
  const blown = setup();
  blown.db.cost.set(TODAY, BUDGET);
  const row = seedAi(blown, 1, HER_POST, HER_AUTHOR);
  const stop = newCircleReplyStop();
  assertEquals(
    await generate(blown, row.id, makeThread(herPost()), { stop }),
    "fuse_blown",
  );
  assertEquals(stop.blown, true);
  assertEquals(blown.db.calls("reserve_practice_circle_ai_reply").length, 0);
  assertEquals(blown.model.calls.length, 0);
  assertEquals([row.status, row.attempts], ["pending", 0]);

  const stopped = setup();
  const row2 = seedAi(stopped, 1, HER_POST, HER_AUTHOR);
  assertEquals(
    await generate(stopped, row2.id, makeThread(herPost()), {
      stop: { blown: true },
    }),
    "fuse_blown",
  );
  assertEquals(stopped.db.costReads, 0);
  assertEquals(stopped.db.log.length, 0);

  const off = setup({ budget: null });
  const row3 = seedAi(off, 1, HER_POST, HER_AUTHOR);
  assertEquals(await generate(off, row3.id, makeThread(herPost())), "committed");
  assertEquals(off.db.costReads, 0);
  assertEquals(off.db.calls("add_practice_circle_cost").length, 0);
  assertEquals(off.db.tables, []);
});

Deno.test("時間：剩下的不夠一次生成就不認領；這一串可能要審稿時，連審稿的時間一起要夠（預審 P3-6）", async () => {
  const env = setup();
  const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
  assertEquals(
    await generate(env, row.id, makeThread(herPost()), {
      deadlineAt: env.clock.t + 2_999,
    }),
    "no_time",
  );
  assertEquals(env.db.calls("reserve_practice_circle_ai_reply").length, 0);
  assertEquals(row.attempts, 0);

  // 剩 5.999 秒：吵架串（熱度 2、條件領域）不認領，不用掉嘗試與限流；平靜的串照樣生成。
  const cases: Array<[string, CircleReplyThread, string]> = [
    ["熱度 2", makeThread(pbPost(), { heat: 2 }), "no_time"],
    ["條件領域", makeThread(pbPost("D06")), "no_time"],
    ["平靜的串", makeThread(pbPost()), "committed"],
  ];
  for (const [label, thread, outcome] of cases) {
    const tight = setup();
    const pb = seedAi(tight, 1, PB_POST, PB_AUTHOR);
    assertEquals(
      await generate(tight, pb.id, thread, {
        deadlineAt: tight.clock.t + 5_999,
      }),
      outcome,
      label,
    );
    assertEquals(
      tight.db.calls("reserve_practice_circle_ai_reply").length,
      outcome === "no_time" ? 0 : 1,
      label,
    );
  }
  // 剛好夠生成加審稿：照樣認領、審稿、寫入。
  const enough = setup();
  const pb = seedAi(enough, 1, PB_POST, PB_AUTHOR);
  assertEquals(
    await generate(enough, pb.id, makeThread(pbPost(), { heat: 2 }), {
      deadlineAt: enough.clock.t + 6_000,
    }),
    "committed",
  );
  assertEquals(enough.model.calls.map((c) => c.kind), ["reply", "review"]);
});

// ── 認領 ───────────────────────────────────────────────────────────────────

Deno.test("認領不到：分鐘、每日上限（整筆 rollback，列照舊等著）；已經寫好、不回、用完、租約中、找不到；認領錯誤", async () => {
  for (
    const [message, outcome] of [
      ["MODEL_RATE_LIMITED_MINUTE", "rate_limited_minute"],
      ["MODEL_RATE_LIMITED_DAILY", "rate_limited_daily"],
    ]
  ) {
    const env = setup();
    env.db.rateLimit = message;
    const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
    assertEquals(await generate(env, row.id, makeThread(herPost())), outcome);
    assertEquals([row.status, row.attempts, row.token], ["pending", 0, null]);
    assertEquals(env.model.calls.length, 0);
  }

  const cases: Array<[Partial<FakeAiRow>, string]> = [
    [{ status: "ready" }, "unclaimed_ready"],
    [{ status: "skipped" }, "unclaimed_skipped"],
    [{ status: "exhausted" }, "unclaimed_exhausted"],
    [{ token: "other", reservedAt: NOW.getTime() - 1_000, attempts: 1 }, "unclaimed_leased"],
    // 最後一次的租約過期（worker 中途死掉）：M2 轉 exhausted。
    [{ token: "other", reservedAt: NOW.getTime() - 121_000, attempts: 2 }, "unclaimed_exhausted"],
  ];
  for (const [over, outcome] of cases) {
    const env = setup();
    const row = seedAi(env, 1, HER_POST, HER_AUTHOR, over);
    assertEquals(await generate(env, row.id, makeThread(herPost())), outcome);
    assertEquals(env.model.calls.length, 0);
    assertEquals(env.db.calls("release_practice_circle_ai_reply").length, 0);
  }

  const missing = setup();
  assertEquals(
    await generate(missing, aiId(99), makeThread(herPost())),
    "unclaimed_not_found",
  );

  const broken = setup();
  broken.db.failRpc.set("reserve_practice_circle_ai_reply", "boom");
  const row = seedAi(broken, 1, HER_POST, HER_AUTHOR);
  assertEquals(
    await generate(broken, row.id, makeThread(herPost())),
    "reserve_error",
  );
  assertEquals(broken.model.calls.length, 0);
});

Deno.test("認領：租約過期接手要用新的 token；第二次失敗轉 exhausted（不寫罐頭）", async () => {
  const env = setup({ model: { reply: () => "不是 JSON" } });
  const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
  const thread = makeThread(herPost());
  assertEquals(await generate(env, row.id, thread), "invalid_draft");
  assertEquals([row.status, row.attempts, row.token], ["pending", 1, null]);
  assertEquals(await generate(env, row.id, thread), "invalid_draft");
  assertEquals([row.status, row.attempts, row.body], ["exhausted", 2, null]);
  const tokens = env.db.calls("reserve_practice_circle_ai_reply").map((c) =>
    c.params.p_generation_token
  );
  assertEquals(tokens, ["token-1", "token-2"]);
  assertEquals(
    env.db.calls("release_practice_circle_ai_reply").map((c) =>
      c.params.p_generation_token
    ),
    ["token-1", "token-2"],
  );
  assertEquals(env.db.calls("commit_practice_circle_ai_reply").length, 0);
});

// ── 失敗一律交還 ───────────────────────────────────────────────────────────

Deno.test("交還：貼文對不上、回應者不在、路徑斷掉、她的關係讀不到、prompt 不成立、模型失敗、輸出不合格", async () => {
  interface ReleaseCase {
    name: string;
    outcome: string;
    row: (env: Env) => FakeAiRow;
    thread: () => CircleReplyThread;
    model?: FakeModelOptions;
  }
  const cases: ReleaseCase[] = [
    {
      name: "貼文對不上",
      outcome: "post_mismatch",
      row: (env) => seedAi(env, 1, HER_POST, HER_AUTHOR),
      thread: () => makeThread(pbPost()),
    },
    {
      name: "路人不在名冊",
      outcome: "unknown_responder",
      row: (env) => seedAi(env, 1, PB_POST, { kind: "passerby", id: "pb_999" }),
      thread: () => makeThread(pbPost()),
    },
    {
      name: "她出現在不是她的貼文",
      outcome: "unknown_responder",
      row: (env) => seedAi(env, 1, PB_POST, HER_AUTHOR),
      thread: () => makeThread(pbPost()),
    },
    {
      name: "她不是這篇的作者",
      outcome: "unknown_responder",
      row: (env) =>
        seedAi(env, 1, HER_POST, { kind: "her", id: GIRL_PROFILES[1].profileId }),
      thread: () => makeThread(herPost()),
    },
    {
      name: "城市帳號不在名冊",
      outcome: "unknown_responder",
      row: (env) => seedAi(env, 1, CITY_POST, { kind: "city", id: "city_gone" }),
      thread: () => makeThread(cityPost()),
    },
    {
      name: "使用者那一則不在分支裡",
      outcome: "path_broken",
      row: (env) => seedAi(env, 1, HER_POST, HER_AUTHOR),
      thread: () => makeThread(herPost(), { branch: [] }),
    },
    {
      name: "她的關係讀不到",
      outcome: "standing_unavailable",
      row: (env) => seedAi(env, 1, HER_POST, HER_AUTHOR),
      thread: () =>
        makeThread(herPost(), { standing: () => Promise.resolve(null) }),
    },
    {
      name: "模型失敗（還沒到死線）",
      outcome: "model_error",
      row: (env) => seedAi(env, 1, HER_POST, HER_AUTHOR),
      thread: () => makeThread(herPost()),
      model: {
        replyError: () => new DeepSeekCallError("deepseek_max_tokens", USAGE),
      },
    },
    {
      name: "輸出洩漏內部代號",
      outcome: "invalid_draft",
      row: (env) => seedAi(env, 1, HER_POST, HER_AUTHOR),
      thread: () => makeThread(herPost()),
      model: {
        reply: () => JSON.stringify({ action: "reply", text: `我是 ${PB.id}` }),
      },
    },
    {
      name: "她說了私訊",
      outcome: "invalid_draft",
      row: (env) => seedAi(env, 1, HER_POST, HER_AUTHOR),
      thread: () => makeThread(herPost()),
      model: {
        reply: () => JSON.stringify({ action: "reply", text: "私訊我聊" }),
      },
    },
    {
      name: "不認得的動作",
      outcome: "invalid_draft",
      row: (env) => seedAi(env, 1, HER_POST, HER_AUTHOR),
      thread: () => makeThread(herPost()),
      model: { reply: () => JSON.stringify({ action: "share" }) },
    },
  ];
  for (const c of cases) {
    const env = setup({ model: c.model });
    const row = c.row(env);
    assertEquals(await generate(env, row.id, c.thread()), c.outcome, c.name);
    assertEquals(
      [row.status, row.attempts, row.token, row.body],
      ["pending", 1, null, null],
      c.name,
    );
    assertEquals(
      env.db.calls("release_practice_circle_ai_reply").length,
      1,
      c.name,
    );
    assertEquals(env.db.calls("commit_practice_circle_ai_reply").length, 0);
  }
});

Deno.test("交還：模型失敗也記花費（錯誤上帶的用量）", async () => {
  const env = setup({
    model: {
      replyError: () => new DeepSeekCallError("deepseek_max_tokens", USAGE),
    },
  });
  const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
  assertEquals(await generate(env, row.id, makeThread(herPost())), "model_error");
  assertEquals(env.db.calls("add_practice_circle_cost").length, 1);
});

Deno.test("意外錯誤：認領之後丟例外也交還，不留著租約", async () => {
  const env = setup();
  const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
  const thread = makeThread(herPost(), {
    standing: () => Promise.reject(new Error("boom")),
  });
  assertEquals(await generate(env, row.id, thread), "unexpected_error");
  assertEquals([row.status, row.attempts, row.token], ["pending", 1, null]);
  assertEquals(env.model.calls.length, 0);
});

// ── 審稿 ───────────────────────────────────────────────────────────────────

Deno.test("審稿：路人與城市帳號在吵架串（熱度 2 或條件領域）要審，過了才寫；她不審；退回就交還", async () => {
  const env = setup();
  const pb = seedAi(env, 1, PB_POST, PB_AUTHOR);
  assertEquals(
    await generate(env, pb.id, makeThread(pbPost(), { heat: 2 })),
    "committed",
  );
  assertEquals(env.model.calls.map((c) => c.kind), ["reply", "review"]);
  const reviewUser = env.model.calls[1].args.messages[1].content;
  assert(reviewUser.includes(REPLY_TEXT));
  assertEquals(env.db.calls("add_practice_circle_cost").length, 2);

  const d06 = seedAi(env, 2, PB_POST, { kind: "passerby", id: PB2.id });
  assertEquals(
    await generate(env, d06.id, makeThread(pbPost("D06"))),
    "committed",
  );
  assertEquals(env.model.calls.filter((c) => c.kind === "review").length, 2);

  // 她在自己的串裡不審（就算熱度被算成 2）。
  const her = seedAi(env, 3, HER_POST, HER_AUTHOR);
  assertEquals(
    await generate(env, her.id, makeThread(herPost(), { heat: 2 })),
    "committed",
  );
  assertEquals(env.model.calls.filter((c) => c.kind === "review").length, 2);

  // 平靜的路人串不審。
  const calm = seedAi(env, 4, PB_POST, PB_AUTHOR);
  assertEquals(await generate(env, calm.id, makeThread(pbPost())), "committed");
  assertEquals(env.model.calls.filter((c) => c.kind === "review").length, 2);

  const rejected = setup({ model: { reviewOk: false } });
  const row = seedAi(rejected, 1, PB_POST, PB_AUTHOR);
  assertEquals(
    await generate(rejected, row.id, makeThread(pbPost(), { heat: 2 })),
    "review_rejected",
  );
  assertEquals([row.status, row.attempts, row.body], ["pending", 1, null]);
  assertEquals(rejected.db.calls("commit_practice_circle_ai_reply").length, 0);
});

Deno.test("審稿：虛構名稱涵蓋 prompt 裡的每一位帳號（貼文作者、回應者、路徑上的留言者），不然會被當成真人；名冊找不到的不列（預審 P3-3）", async () => {
  const env = setup();
  const pb3 = CIRCLE_PASSERSBY[2];
  const top = `${PB_POST}#w0.1`;
  const second = `${PB_POST}#w0.2`;
  const comments: CircleReplyCommentNode[] = [
    { key: top, n: 1, parentN: null, author: { id: "pb_999" }, body: "這家我也吃過" },
    { key: second, n: 2, parentN: 1, author: { id: pb3.id }, body: "排隊排好久" },
  ];
  const row = seedAi(env, 1, PB_POST, { kind: "passerby", id: PB2.id });
  assertEquals(
    await generate(
      env,
      row.id,
      makeThread(pbPost(), {
        heat: 2,
        comments,
        branch: [userNode(1, second, "你們都住附近嗎", PB_POST)],
      }),
    ),
    "committed",
  );
  const review = env.model.calls.find((c) => c.kind === "review");
  assert(review, "熱度 2 的路人要審");
  const names = review.args.messages[1].content.split("\n").find((line) =>
    line.startsWith("這次可能出現的虛構名稱")
  );
  assert(names, "審稿 prompt 有虛構名稱那一行");
  for (const account of [PB, PB2, pb3]) {
    assert(names.includes(account.displayName), account.id);
  }
  assert(!names.includes("pb_999"), "名冊找不到的不列（prompt 裡是「某位網友」）");
});

Deno.test("審稿前保險絲：生成這一筆讓今天到達預算 → 不審、交還", async () => {
  const env = setup();
  env.db.cost.set(TODAY, BUDGET - 0.00001);
  const row = seedAi(env, 1, PB_POST, PB_AUTHOR);
  const stop = newCircleReplyStop();
  assertEquals(
    await generate(env, row.id, makeThread(pbPost(), { heat: 2 }), { stop }),
    "fuse_blown",
  );
  assertEquals(stop.blown, true);
  assertEquals(env.model.calls.map((c) => c.kind), ["reply"]);
  assertEquals([row.status, row.attempts], ["pending", 1]);
});

// ── 死線 ───────────────────────────────────────────────────────────────────

Deno.test("死線：模型在死線後失敗 → 不是最後一次就不交還（租約過期給懶補）；最後一次交還轉 exhausted；交還卡住回 cleanup_pending", async () => {
  const slow = { replyLatencyMs: 30_000 };
  const first = setup({ model: slow });
  const row = seedAi(first, 1, HER_POST, HER_AUTHOR);
  assertEquals(
    await generate(first, row.id, makeThread(herPost()), {
      deadlineAt: first.clock.t + 5_000,
    }),
    "deadline",
  );
  assertEquals(first.model.calls[0].args.timeoutMs, 5_000);
  assertEquals(first.db.calls("release_practice_circle_ai_reply").length, 0);
  assertEquals([row.status, row.attempts, row.token], ["pending", 1, "token-1"]);

  const last = setup({ model: slow });
  const row2 = seedAi(last, 1, HER_POST, HER_AUTHOR, { attempts: 1 });
  assertEquals(
    await generate(last, row2.id, makeThread(herPost()), {
      deadlineAt: last.clock.t + 5_000,
    }),
    "deadline",
  );
  assertEquals(row2.status, "exhausted");

  const stuck = setup({ model: slow, deadlineCleanupMs: 10 });
  stuck.db.gates.set(
    "release_practice_circle_ai_reply",
    () => new Promise((resolve) => setTimeout(resolve, 100)),
  );
  const row3 = seedAi(stuck, 1, HER_POST, HER_AUTHOR, { attempts: 1 });
  assertEquals(
    await generate(stuck, row3.id, makeThread(herPost()), {
      deadlineAt: stuck.clock.t + 5_000,
    }),
    "deadline_cleanup_pending",
  );
  // 讓卡住的交還跑完，不留計時器。
  await new Promise((resolve) => setTimeout(resolve, 120));
});

Deno.test("死線：要審稿的生成留審稿的時間；認領等太久已經過了生成死線就不呼叫模型；審稿在死線後失敗不交還", async () => {
  const env = setup({ timeBudget: { generationMinMs: 1_000, reviewMs: 3_000 } });
  const row = seedAi(env, 1, PB_POST, PB_AUTHOR);
  assertEquals(
    await generate(env, row.id, makeThread(pbPost(), { heat: 2 }), {
      deadlineAt: env.clock.t + 8_000,
    }),
    "committed",
  );
  assertEquals(env.model.calls[0].args.timeoutMs, 5_000);

  const late = setup({ timeBudget: { generationMinMs: 1_000, reviewMs: 3_000 } });
  late.db.gates.set("reserve_practice_circle_ai_reply", () => {
    late.clock.t += 6_000;
    return Promise.resolve();
  });
  const row2 = seedAi(late, 1, PB_POST, PB_AUTHOR);
  assertEquals(
    await generate(late, row2.id, makeThread(pbPost(), { heat: 2 }), {
      deadlineAt: late.clock.t + 8_000,
    }),
    "deadline",
  );
  assertEquals(late.model.calls.length, 0);
  assertEquals(row2.token, "token-1");

  const review = setup({
    model: { reviewLatencyMs: 30_000 },
    timeBudget: { generationMinMs: 1_000, reviewMs: 3_000 },
  });
  const row3 = seedAi(review, 1, PB_POST, PB_AUTHOR);
  assertEquals(
    await generate(review, row3.id, makeThread(pbPost(), { heat: 2 }), {
      deadlineAt: review.clock.t + 8_000,
    }),
    "deadline",
  );
  assertEquals(review.db.calls("release_practice_circle_ai_reply").length, 0);
  assertEquals(review.db.calls("add_practice_circle_cost").length, 2);
});

// ── commit ─────────────────────────────────────────────────────────────────

Deno.test("commit：token 已經被接手（租約過期）或 DB 錯誤 → 不交還", async () => {
  const env = setup();
  const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
  env.modelOpts.beforeReply = () => {
    row.token = "someone-else";
    row.reservedAt = env.clock.t;
  };
  assertEquals(
    await generate(env, row.id, makeThread(herPost())),
    "commit_rejected",
  );
  assertEquals(env.db.calls("release_practice_circle_ai_reply").length, 0);
  assertEquals([row.status, row.token], ["pending", "someone-else"]);

  const broken = setup();
  broken.db.failRpc.set("commit_practice_circle_ai_reply", "boom");
  const row2 = seedAi(broken, 1, HER_POST, HER_AUTHOR);
  assertEquals(
    await generate(broken, row2.id, makeThread(herPost())),
    "commit_error",
  );
  assertEquals(broken.db.calls("release_practice_circle_ai_reply").length, 0);
});

// ── 她的打字習慣 ───────────────────────────────────────────────────────────

Deno.test("她的打字習慣只在 PRACTICE_REPLY_STYLE_ENABLED 開的時候帶（同 Moments）；路人沒有", async () => {
  assert(replyStyleFor(HER.profileId) !== null);
  for (const enabled of [true, false]) {
    const env = setup({ replyStyleEnabled: enabled });
    const row = seedAi(env, 1, HER_POST, HER_AUTHOR);
    await generate(env, row.id, makeThread(herPost()));
    assertEquals(
      env.model.calls[0].args.messages[1].content.includes("打字習慣："),
      enabled,
    );
    const pb = seedAi(env, 2, PB_POST, PB_AUTHOR);
    await generate(env, pb.id, makeThread(pbPost()));
    assertEquals(
      env.model.calls[1].args.messages[1].content.includes("打字習慣："),
      false,
    );
  }
});

// ── log ────────────────────────────────────────────────────────────────────

Deno.test("log：只記結果、回應者種類、第幾次、有沒有審稿、草稿沒過的原因與詞表類別；不記帳號、貼文、內文", async () => {
  const lines: string[] = [];
  const original = { log: console.log, warn: console.warn };
  console.log = (line: string) => lines.push(line);
  console.warn = (line: string) => lines.push(line);
  try {
    const ok = setup();
    const row = seedAi(ok, 1, PB_POST, PB_AUTHOR);
    await generate(ok, row.id, makeThread(pbPost(), { heat: 2 }));
    // 審稿模型把使用者寫的字、草稿寫進違規清單：log 只留代碼（預審 P3-2）。
    const rejected = setup({
      model: {
        reviewOk: false,
        reviewViolations: [`contact: ${REPLY_TEXT}`, "使用者寫了「好美喔」"],
      },
    });
    const row2 = seedAi(rejected, 1, PB_POST, PB_AUTHOR);
    await generate(rejected, row2.id, makeThread(pbPost(), { heat: 2 }));
    const broken = setup();
    broken.db.failRpc.set("release_practice_circle_ai_reply", "boom");
    const row3 = seedAi(broken, 1, HER_POST, HER_AUTHOR);
    await generate(broken, row3.id, makeThread(herPost(), { branch: [] }));
    // 草稿沒過：記原因代碼與詞表類別，不記草稿本身（留言回覆規格第 4 節、12.3）。
    const branded = setup({
      model: {
        reply: () =>
          JSON.stringify({ action: "reply", text: "星巴克新品好喝" }),
      },
    });
    const row4 = seedAi(branded, 1, PB_POST, PB_AUTHOR);
    await generate(branded, row4.id, makeThread(pbPost()));
    const intimate = setup({
      model: {
        reply: () => JSON.stringify({ action: "reply", text: "謝謝寶貝" }),
      },
    });
    const row5 = seedAi(intimate, 1, HER_POST, HER_AUTHOR);
    await generate(intimate, row5.id, makeThread(herPost()));
    const truncated = setup({
      model: { reply: () => '{"action":"reply","text":"截斷的草稿' },
    });
    const row6 = seedAi(truncated, 1, PB_POST, PB_AUTHOR);
    await generate(truncated, row6.id, makeThread(pbPost()));
  } finally {
    console.log = original.log;
    console.warn = original.warn;
  }
  const gen = lines.map((l) => JSON.parse(l)).filter((l) =>
    l.event === "practice_circle_reply_gen"
  );
  assertEquals(gen.map((l) => l.outcome), [
    "committed",
    "review_rejected",
    "path_broken",
    "invalid_draft",
    "invalid_draft",
    "invalid_draft",
  ]);
  for (const l of gen) {
    assertEquals(Object.keys(l).sort(), [
      "action",
      "attempt",
      "event",
      "intent",
      "level",
      "onPointCheck",
      "outcome",
      "reject",
      "rejectCategories",
      "responder",
      "review",
      "source",
      "stance",
    ]);
    // 意圖、回法、線上檢查要等 v2 prompt（PR-4、PR-7）；之前一律 null。
    assertEquals([l.intent, l.stance, l.onPointCheck], [null, null, null]);
  }
  assertEquals(gen[0].responder, "passerby");
  assertEquals(gen[0].review, true);
  assertEquals(gen[0].action, "reply");
  assertEquals(
    gen.map((l) => [l.reject, l.rejectCategories]),
    [
      [null, null],
      [null, null],
      [null, null],
      ["banned", ["brand"]],
      ["her_banned", ["intimate"]],
      ["json", null],
    ],
  );
  assertEquals(gen.slice(3).map((l) => l.responder), [
    "passerby",
    "her",
    "passerby",
  ]);
  const rejectedLines = lines.map((l) => JSON.parse(l)).filter((l) =>
    l.event === "practice_circle_reply_review_rejected"
  );
  assertEquals(rejectedLines.map((l) => l.violations), [["contact", "other"]]);
  const all = lines.join("\n");
  for (
    const secret of [
      USER,
      aiId(1),
      userId(1),
      PB_POST,
      HER_POST,
      "好美喔",
      REPLY_TEXT,
      "星巴克",
      "寶貝",
      "截斷的草稿",
    ]
  ) {
    assert(!all.includes(secret), secret);
  }
});

// ── 懶補 ───────────────────────────────────────────────────────────────────

Deno.test("懶補：同一串、能認領、預定顯示時刻沒超過 24 小時的，照該出現的順序最多 2 則", async () => {
  const env = setup();
  const t = env.clock.t;
  const hour = 60 * 60_000;
  const stale = seedAi(env, 1, HER_POST, HER_AUTHOR, { visibleAt: t - 25 * hour }, 1);
  const leased = seedAi(env, 2, HER_POST, HER_AUTHOR, {
    visibleAt: t - 2 * hour,
    token: "other",
    reservedAt: t - 1_000,
    attempts: 1,
  }, 2);
  const spent = seedAi(env, 3, HER_POST, HER_AUTHOR, {
    visibleAt: t - 2 * hour,
    attempts: 2,
    token: "other",
    reservedAt: t - 200_000,
  }, 3);
  const due1 = seedAi(env, 4, HER_POST, HER_AUTHOR, { visibleAt: t - 23 * hour }, 4);
  const due2 = seedAi(env, 5, HER_POST, HER_AUTHOR, { visibleAt: t + hour, attempts: 1 }, 5);
  const later = seedAi(env, 6, HER_POST, HER_AUTHOR, { visibleAt: t + 2 * hour }, 6);
  const other = seedAi(env, 7, PB_POST, PB_AUTHOR, { visibleAt: t - hour }, 7);
  const branch = [1, 2, 3, 4, 5, 6].map((n) =>
    userNode(n, HER_POST, `第 ${n} 則`, HER_POST)
  );

  const outcomes = await fillCircleAiReplies({
    deps: env.deps,
    userId: USER,
    thread: makeThread(herPost(), { branch }),
    deadlineAt: t + 25_000,
  });
  assertEquals(outcomes, ["committed", "committed"]);
  assertEquals(CIRCLE_REPLY_LAZY_FILL_MAX, 2);
  assertEquals(CIRCLE_REPLY_LAZY_FILL_MAX_AGE_MS, 24 * hour);
  assertEquals([due1.status, due2.status], ["ready", "ready"]);
  // 懶補在顯示時刻之後才寫的，從現在才看得到；還沒到的照預定時刻。
  assertEquals(due1.visibleAt, t);
  assertEquals(due2.visibleAt, t + hour);
  for (const row of [stale, leased, spent, later, other]) {
    assertEquals(row.status, "pending");
  }
  assertEquals(
    env.db.calls("reserve_practice_circle_ai_reply").map((c) =>
      c.params.p_ai_reply_id
    ),
    [due1.id, due2.id],
  );
  const [list] = env.db.calls("list_practice_circle_pending_ai_replies");
  assertEquals(list.params.p_post_keys, [HER_POST]);
  assertEquals(
    list.params.p_lease_seconds,
    CIRCLE_AI_REPLY_LEASE_DEFAULT_SECONDS,
  );
  // 兩則平行：各自的路徑接到各自的那一則。
  const prompts = env.model.calls.map((c) => c.args.messages[1].content);
  assert(prompts.some((p) => p.includes("<user_reply_untrusted>第 4 則</user_reply_untrusted>")));
  assert(prompts.some((p) => p.includes("<user_reply_untrusted>第 5 則</user_reply_untrusted>")));
});

Deno.test("懶補：讀不到等著的列、沒有等著的 → 不補；保險絲燒斷 → 一則都不認領", async () => {
  const broken = setup();
  broken.db.failRpc.set("list_practice_circle_pending_ai_replies", "boom");
  seedAi(broken, 1, HER_POST, HER_AUTHOR);
  assertEquals(
    await fillCircleAiReplies({
      deps: broken.deps,
      userId: USER,
      thread: makeThread(herPost()),
      deadlineAt: broken.clock.t + 25_000,
    }),
    [],
  );
  assertEquals(broken.db.calls("reserve_practice_circle_ai_reply").length, 0);

  const empty = setup();
  assertEquals(
    await fillCircleAiReplies({
      deps: empty.deps,
      userId: USER,
      thread: makeThread(herPost()),
      deadlineAt: empty.clock.t + 25_000,
    }),
    [],
  );
  assertEquals(empty.model.calls.length, 0);

  const blown = setup();
  blown.db.cost.set(TODAY, BUDGET);
  seedAi(blown, 1, HER_POST, HER_AUTHOR, {}, 1);
  seedAi(blown, 2, HER_POST, HER_AUTHOR, {}, 2);
  const stop = newCircleReplyStop();
  assertEquals(
    await fillCircleAiReplies({
      deps: blown.deps,
      userId: USER,
      thread: makeThread(herPost(), {
        branch: [
          userNode(1, HER_POST, "一", HER_POST),
          userNode(2, HER_POST, "二", HER_POST),
        ],
      }),
      deadlineAt: blown.clock.t + 25_000,
      stop,
    }),
    ["fuse_blown", "fuse_blown"],
  );
  assertEquals(stop.blown, true);
  assertEquals(blown.db.calls("reserve_practice_circle_ai_reply").length, 0);
});

// ── 寫入範圍 ───────────────────────────────────────────────────────────────

Deno.test("寫入範圍：只呼叫 M2 的四支 AI 回覆 RPC 與 D27 帳本，只讀花費表", async () => {
  const env = setup({ model: { reviewOk: false } });
  const thread = makeThread(pbPost(), { heat: 2 });
  seedAi(env, 1, PB_POST, PB_AUTHOR);
  await generate(env, aiId(1), thread);
  env.modelOpts.reviewOk = true;
  seedAi(env, 2, PB_POST, PB_AUTHOR);
  await fillCircleAiReplies({
    deps: env.deps,
    userId: USER,
    thread,
    deadlineAt: env.clock.t + 25_000,
  });
  const fns = new Set(env.db.log.map((c) => c.fn));
  assertEquals(
    [...fns].filter((fn) => !M2_RPCS.has(fn) && fn !== "add_practice_circle_cost"),
    [],
  );
  assertEquals(fns.size, 5);
  assertEquals([...new Set(env.db.tables)], ["practice_circle_daily_cost"]);
});
