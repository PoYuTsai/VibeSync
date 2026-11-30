// 生活圈的全域生成（PR-4b，規格 6.1–6.3、4A.7、4A.9、D27、D29、修訂十四與十五）。
//
// 這支只提供生成函式，由 PR-4c 的 feed handler 在請求內（8 秒死線）與回應送出後的
// 背景呼叫；旗標 `MOMENT_CIRCLE_GEN_ENABLED` 也由呼叫端判斷。每一則都獨立處理、
// 逐則接住錯誤，一則壞掉不影響其他則，函式本身不丟例外。
//
// 跟 #132 主審的提醒對照：
// 1. 發文時刻沿用 `momentPostedAtFor`（深夜只取 23 點那一小時），一定落在 post_date 那個台北日。
// 2. reserve 報錯（例如熱度算法改版後接手）逐則接住，只跳過那一則。
// 3. 要審稿的貼文與串，先扣審稿帳本、扣到才認領；沒扣到就整則跳過，不花生成的錢。
// 4. 選題冷卻只看已經不會再變的資料，同一天重算得到同一份計畫（見 `circleCanonicalPlan`）。
// 5. 路人貼文在 S3 之前一律只發文字（修訂十四）。
// 另外：每次認領都用新的 token（`crypto.randomUUID()`），重試與接手也不例外。
import { addDaysToIsoDate } from "./circle_calendar.ts";
import {
  type CircleDomainCode,
  type CircleFormatCode,
  isCircleDomainCode,
} from "./circle_content_types.ts";
import {
  CIRCLE_COST_FUSE_ENV,
  parseCircleCostBudget,
  readCircleFuse,
  recordCircleCall,
  taipeiDay,
} from "./circle_cost.ts";
import {
  CIRCLE_CONDITIONAL_DOMAIN_CODES,
  type CircleStoredComment,
} from "./circle_db_contract.ts";
import {
  parseCircleThreadDraft,
  validateCirclePostDraft,
} from "./circle_draft.ts";
import {
  buildCirclePostMessages,
  buildCircleThreadMessages,
  CIRCLE_POST_MODEL_PARAMS,
  CIRCLE_THREAD_MODEL_PARAMS,
  circleCommentRef,
  circleThreadMaxTokens,
} from "./circle_prompt.ts";
import { runCircleReview } from "./circle_review.ts";
import {
  circleDailyPlan,
  type CirclePlannedPost,
  type CirclePlanOptions,
  circlePostKey,
  type CircleRecentPost,
} from "./circle_schedule.ts";
import {
  type CircleSupabaseClient,
  circleThreadWaveKey,
  claimCircleReview,
  commitCirclePost,
  commitCircleThread,
  listCirclePostStates,
  listCircleThreads,
  listCircleThreadStates,
  listRecentCirclePosts,
  publishCircleViralPost,
  releaseCirclePost,
  releaseCircleThread,
  reserveCirclePost,
  reserveCircleThread,
} from "./circle_store.ts";
import {
  circleThreadCast,
  circleThreadHeat,
  circleThreadMaxWave,
  type CircleThreadPostInfo,
  circleThreadSkeleton,
  circleThreadWaveDueAt,
  circleThreadWaveSize,
} from "./circle_thread_plan.ts";
import { circleViralPost } from "./circle_viral_posts.ts";
import type { CostFuseSupabaseClient } from "./cost_fuse.ts";
import {
  DEEPSEEK_MODEL,
  type DeepSeekArgs,
  DeepSeekCallError,
  type DeepSeekResult,
} from "./deepseek.ts";
import { logWarn } from "./logger.ts";
import { momentPostedAtFor } from "./moments_time.ts";

// ── 設定（旗標）──────────────────────────────────────────────────────────

export const CIRCLE_GEN_ENV = {
  enabled: "MOMENT_CIRCLE_GEN_ENABLED",
  conditionalDomains: "MOMENT_CIRCLE_CONDITIONAL_DOMAINS",
  launchDate: "CIRCLE_LAUNCH_DATE",
  viralDisabled: "CIRCLE_VIRAL_DISABLED",
  costBudget: CIRCLE_COST_FUSE_ENV,
} as const;

export interface CircleGenerationConfig {
  /** `MOMENT_CIRCLE_GEN_ENABLED` 是 `"true"` 才開（13.3）。 */
  enabled: boolean;
  /** 開了哪些有條件領域；沒列的配額歸零（D21、D22）。 */
  enabledConditionalDomains: readonly CircleDomainCode[];
  /** 上線日；沒設就不排爆文（4A.9）。 */
  viralLaunchDate: string | null;
  /** 停用的爆文 id（V01–V20）。 */
  disabledViralIds: readonly string[];
  /** D27 每日預算（USD）；null＝保險絲關。 */
  costBudgetUsd: number | null;
}

function splitList(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((part) => part.trim()).filter((part) =>
    part !== ""
  );
}

function validIsoDate(raw: string | undefined): string | null {
  const value = raw?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    ? value
    : null;
}

/** 從環境變數讀生成設定；不認得的值一律忽略（當成沒設）。 */
export function parseCircleGenerationConfig(
  get: (name: string) => string | undefined,
): CircleGenerationConfig {
  const conditional = new Set<string>(CIRCLE_CONDITIONAL_DOMAIN_CODES);
  return {
    enabled: get(CIRCLE_GEN_ENV.enabled)?.trim() === "true",
    enabledConditionalDomains: splitList(get(CIRCLE_GEN_ENV.conditionalDomains))
      .filter((code): code is CircleDomainCode =>
        isCircleDomainCode(code) && conditional.has(code)
      ),
    viralLaunchDate: validIsoDate(get(CIRCLE_GEN_ENV.launchDate)),
    disabledViralIds: splitList(get(CIRCLE_GEN_ENV.viralDisabled)).filter((
      id,
    ) => /^V\d{2}$/.test(id)),
    costBudgetUsd: parseCircleCostBudget(get(CIRCLE_GEN_ENV.costBudget)),
  };
}

// ── 依賴與回報 ─────────────────────────────────────────────────────────────

export interface CircleGenerationDeps {
  supabase: CircleSupabaseClient & CostFuseSupabaseClient;
  callDeepSeek: (args: DeepSeekArgs) => Promise<DeepSeekResult>;
  apiKey: string;
  config: CircleGenerationConfig;
  /** 測試注入；預設 `crypto.randomUUID`。每次認領都重新呼叫，不重用。 */
  randomToken?: () => string;
}

export interface CircleGenerationReport {
  /** D27 保險絲燒斷：這次沒有呼叫任何模型。 */
  fuseBlown: boolean;
  /** 每一則的結果，`key` 是貼文鍵或 `貼文鍵#波次`。 */
  outcomes: Array<{ key: string; outcome: string }>;
}

function nextToken(deps: CircleGenerationDeps): string {
  return (deps.randomToken ?? (() => crypto.randomUUID()))();
}

/** 呼叫 DeepSeek 並把花費記進 D27 帳本（成功、失敗都記；拿不到用量記保守估值）。 */
async function callModel(
  deps: CircleGenerationDeps,
  args: Omit<DeepSeekArgs, "apiKey">,
): Promise<{ text: string } | { error: string }> {
  const calledAt = new Date();
  try {
    const result = await deps.callDeepSeek({ ...args, apiKey: deps.apiKey });
    await recordCircleCall({
      supabase: deps.supabase,
      budgetUsd: deps.config.costBudgetUsd,
      usage: result.usage,
      calledAt,
    });
    return { text: result.text };
  } catch (e) {
    await recordCircleCall({
      supabase: deps.supabase,
      budgetUsd: deps.config.costBudgetUsd,
      usage: e instanceof DeepSeekCallError ? e.usage : null,
      calledAt,
    });
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

async function review(
  deps: CircleGenerationDeps,
  domain: CircleDomainCode,
  texts: readonly string[],
  deadlineAt: number,
): Promise<{ ok: boolean; violations: string[] }> {
  const run = await runCircleReview({
    callDeepSeek: deps.callDeepSeek,
    apiKey: deps.apiKey,
    domain,
    texts,
    timeoutMs: Math.max(1, Math.min(10_000, deadlineAt - Date.now())),
  });
  await recordCircleCall({
    supabase: deps.supabase,
    budgetUsd: deps.config.costBudgetUsd,
    usage: run.usage,
    calledAt: run.calledAt,
  });
  return { ok: run.ok, violations: run.violations };
}

function remainingTimeout(deadlineAt: number, cap: number): number {
  return Math.max(1, Math.min(cap, deadlineAt - Date.now()));
}

// ── 計畫（6.1、D29）──────────────────────────────────────────────────────

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 台北日 `isoDate` 00:00 的瞬間。 */
function taipeiDayStart(isoDate: string): Date {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) - TAIPEI_OFFSET_MS);
}

function toRecent(post: CirclePlannedPost): CircleRecentPost {
  return {
    authorId: post.authorId,
    postTypeId: post.postTypeId,
    postDate: post.postDate,
  };
}

/** 計畫的冷卻要讀的已發貼文範圍（相對 `isoDate`）：前 6 天到前 2 天。 */
export const CIRCLE_PLAN_FINALIZED_FROM_DAYS = 6;
export const CIRCLE_PLAN_FINALIZED_TO_DAYS = 2;

/**
 * 某一天的正式計畫，同一天重算一定一樣（6.1：生成失敗可以安全重試）。
 *
 * `circleDailyPlan` 的選題冷卻要最近幾天的貼文，可是昨天的貼文今天還在補（D29），
 * 直接讀 DB 的話，計畫在同一天裡會跟著變。所以：
 * - 前 6 天到前 2 天：用 DB 讀到的已發貼文。補生成只到昨天，這幾天已經不會再變。
 * - 前 1 天：用它的「淺計畫」（同樣規則、只看它自己的前 6 到前 2 天）代替。
 * 冷卻是軟規則，前一天用淺計畫近似就夠；換來的是計畫只取決於不會再變的資料。
 * 已知例外：跨午夜那幾秒還在補前天的請求，可能讓當天最早的幾次重算看到少一則。
 */
export function circleCanonicalPlan(
  isoDate: string,
  finalizedPosts: readonly CircleRecentPost[],
  config: CircleGenerationConfig,
): CirclePlannedPost[] {
  const base: CirclePlanOptions = {
    enabledConditionalDomains: config.enabledConditionalDomains,
    viralLaunchDate: config.viralLaunchDate ?? undefined,
    disabledViralIds: config.disabledViralIds,
  };
  const finalizedFor = (day: string) => {
    const from = addDaysToIsoDate(day, -CIRCLE_PLAN_FINALIZED_FROM_DAYS);
    const to = addDaysToIsoDate(day, -CIRCLE_PLAN_FINALIZED_TO_DAYS);
    return finalizedPosts.filter((post) =>
      post.postDate >= from && post.postDate <= to
    );
  };
  const yesterday = addDaysToIsoDate(isoDate, -1);
  const shallowYesterday = circleDailyPlan(yesterday, {
    ...base,
    recentPosts: finalizedFor(yesterday),
  });
  return circleDailyPlan(isoDate, {
    ...base,
    recentPosts: [...finalizedFor(isoDate), ...shallowYesterday.map(toRecent)],
  });
}

export function circlePostedAt(post: CirclePlannedPost): Date {
  return momentPostedAtFor({
    profileId: post.authorId,
    isoDate: post.postDate,
    slot: post.slot,
    dayPart: post.dayPart,
  });
}

// ── 貼文（6.2、4A.9）──────────────────────────────────────────────────────

/** 每次請求最多補幾則一般貼文（爆文不呼叫模型，不算在內）。 */
export const CIRCLE_POSTS_PER_FILL = 4;

/**
 * 補今天與昨天（D29）已經到發文時刻、還沒有內容的貼文：爆文直接發布；一般貼文
 * 依序：（有條件領域）先扣審稿帳本 → 認領 → 生成 → 守門 →（審稿）→ commit。
 */
export async function fillCirclePosts(opts: {
  deps: CircleGenerationDeps;
  now: Date;
  deadlineAt: number;
  maxPosts?: number;
}): Promise<CircleGenerationReport> {
  const { deps, now, deadlineAt } = opts;
  const report: CircleGenerationReport = { fuseBlown: false, outcomes: [] };
  const today = taipeiDay(now);
  const yesterday = addDaysToIsoDate(today, -1);

  const finalizedFrom = addDaysToIsoDate(
    yesterday,
    -CIRCLE_PLAN_FINALIZED_FROM_DAYS - 1,
  );
  const finalizedUntil = new Date(
    taipeiDayStart(addDaysToIsoDate(today, -1)).getTime() - 1,
  );
  const [finalized, states] = await Promise.all([
    listRecentCirclePosts(deps.supabase, {
      since: finalizedFrom,
      until: finalizedUntil,
    }),
    listCirclePostStates(deps.supabase, yesterday, today),
  ]);
  if (finalized === null || states === null) {
    // 讀不到就不生成：拿殘缺的資料算出來的計畫，會跟之後算的不一樣。
    logWarn("practice_circle_posts_state_unavailable", {
      finalized: finalized !== null,
      states: states !== null,
    });
    report.outcomes.push({ key: today, outcome: "state_unavailable" });
    return report;
  }

  const due: Array<{ post: CirclePlannedPost; postedAt: Date; key: string }> =
    [];
  for (const day of [today, yesterday]) {
    for (const post of circleCanonicalPlan(day, finalized, deps.config)) {
      const postedAt = circlePostedAt(post);
      if (postedAt.getTime() > now.getTime()) continue;
      const key = circlePostKey(post);
      const state = states.get(key);
      if (state && !state.claimable) continue;
      due.push({ post, postedAt, key });
    }
  }
  due.sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime());

  for (const item of due.filter((d) => d.post.kind === "viral")) {
    report.outcomes.push({
      key: item.key,
      outcome: await publishViral(deps, item.post, item.postedAt),
    });
  }

  const regular = due.filter((d) => d.post.kind !== "viral");
  if (regular.length === 0) return report;
  const fuse = await readCircleFuse({
    supabase: deps.supabase,
    budgetUsd: deps.config.costBudgetUsd,
    now,
  });
  if (fuse.blown) {
    report.fuseBlown = true;
    return report;
  }
  const picked = regular.slice(0, opts.maxPosts ?? CIRCLE_POSTS_PER_FILL);
  const outcomes = await Promise.all(
    picked.map((item) =>
      generatePost(deps, item.post, item.postedAt, deadlineAt)
    ),
  );
  picked.forEach((item, index) =>
    report.outcomes.push({ key: item.key, outcome: outcomes[index] })
  );
  return report;
}

async function publishViral(
  deps: CircleGenerationDeps,
  post: CirclePlannedPost,
  postedAt: Date,
): Promise<string> {
  const viral = post.viralId ? circleViralPost(post.viralId) : undefined;
  if (!viral) return "viral_unknown";
  const result = await publishCircleViralPost(deps.supabase, post, {
    postedAt,
    body: viral.text,
    imageId: viral.imageId,
  });
  if (result.kind === "error") {
    logWarn("practice_circle_viral_publish_error", {
      viralId: viral.id,
      error: result.message,
    });
    return "viral_error";
  }
  return result.kind === "published"
    ? "viral_published"
    : `viral_${result.reason}`;
}

async function generatePost(
  deps: CircleGenerationDeps,
  post: CirclePlannedPost,
  postedAt: Date,
  deadlineAt: number,
): Promise<string> {
  try {
    if (Date.now() >= deadlineAt) return "deadline";
    const needsReview = post.riskTier === "conditional";
    if (needsReview) {
      const claim = await claimCircleReview(deps.supabase);
      if (claim.kind === "error") {
        logWarn("practice_circle_review_claim_error", { error: claim.message });
        return "review_claim_error";
      }
      if (claim.kind === "cap_reached") return "review_cap";
    }

    const reserved = await reserveCirclePost(
      deps.supabase,
      post,
      postedAt,
      nextToken(deps),
    );
    if (reserved.kind === "error") {
      logWarn("practice_circle_post_reserve_error", {
        post: circlePostKey(post),
        error: reserved.message,
      });
      return "reserve_error";
    }
    if (reserved.kind === "unclaimed") {
      return reserved.capReached ? "post_cap" : "unclaimed";
    }
    const token = reserved.token;
    const release = async (outcome: string) => {
      const error = await releaseCirclePost(deps.supabase, post, token);
      if (error) {
        logWarn("practice_circle_post_release_error", {
          post: circlePostKey(post),
          error,
        });
      }
      return outcome;
    };

    const model = await callModel(deps, {
      messages: buildCirclePostMessages(post),
      maxTokens: CIRCLE_POST_MODEL_PARAMS.maxTokens,
      temperature: CIRCLE_POST_MODEL_PARAMS.temperature,
      jsonMode: true,
      timeoutMs: remainingTimeout(
        deadlineAt,
        CIRCLE_POST_MODEL_PARAMS.timeoutMs,
      ),
    });
    if ("error" in model) {
      // 死線中止不 release：留給租約逾時接手，免得馬上又被別的請求多燒一次 attempt。
      if (Date.now() >= deadlineAt) return "deadline";
      return await release("model_error");
    }

    let body: string;
    try {
      body = validateCirclePostDraft({
        raw: model.text,
        format: post.format as CircleFormatCode,
      });
    } catch (e) {
      return await release(
        `invalid_draft:${e instanceof Error ? e.message : "unknown"}`,
      );
    }

    if (needsReview) {
      const verdict = await review(deps, post.topicTag, [body], deadlineAt);
      if (!verdict.ok) {
        logWarn("practice_circle_post_review_rejected", {
          post: circlePostKey(post),
          violations: verdict.violations,
        });
        return await release("review_rejected");
      }
    }

    const commit = await commitCirclePost(deps.supabase, post, {
      token,
      body,
      reviewStatus: needsReview ? "passed" : null,
      model: DEEPSEEK_MODEL,
    });
    if (!commit.committed) {
      // token 已經不是我的（被接手）或 DB 錯誤：不 release。
      logWarn("practice_circle_post_commit_rejected", {
        post: circlePostKey(post),
        error: commit.error ?? "not_committed",
      });
      return "commit_rejected";
    }
    return "committed";
  } catch (e) {
    logWarn("practice_circle_post_unexpected", {
      post: circlePostKey(post),
      error: e instanceof Error ? e.message : String(e),
    });
    return "unexpected_error";
  }
}

// ── 留言串（6.3、4A.5、4A.9）─────────────────────────────────────────────

/** 要補串的貼文：已經 ready（DB 要求），附上發文時刻與內文。 */
export interface CircleThreadTarget extends CircleThreadPostInfo {
  postedAt: Date;
  body: string;
}

/** 每次請求最多補幾串（6.3：請求內 4 串、背景再 4 串，由呼叫端分兩次叫）。 */
export const CIRCLE_THREADS_PER_FILL = 4;

/**
 * 替這些貼文補「下一波」留言（每則貼文一次最多一波）。第一波在發文時刻之後，
 * 之後每波晚一天；第二波以後沿用第一波存下來的熱度（#132 主審提醒 2）。
 */
export async function fillCircleThreads(opts: {
  deps: CircleGenerationDeps;
  targets: readonly CircleThreadTarget[];
  now: Date;
  deadlineAt: number;
  maxThreads?: number;
}): Promise<CircleGenerationReport> {
  const { deps, targets, now, deadlineAt } = opts;
  const report: CircleGenerationReport = { fuseBlown: false, outcomes: [] };
  if (targets.length === 0) return report;
  const keys = targets.map((t) => t.postKey);
  const [states, threads] = await Promise.all([
    listCircleThreadStates(deps.supabase, keys),
    listCircleThreads(deps.supabase, keys),
  ]);
  if (states === null || threads === null) {
    logWarn("practice_circle_threads_state_unavailable", {
      states: states !== null,
      threads: threads !== null,
    });
    report.outcomes.push({ key: "threads", outcome: "state_unavailable" });
    return report;
  }

  interface Job {
    target: CircleThreadTarget;
    wave: number;
    heat: number;
    existing: CircleStoredComment[];
  }
  const jobs: Job[] = [];
  for (
    const target of [...targets].sort((a, b) =>
      b.postedAt.getTime() - a.postedAt.getTime()
    )
  ) {
    const waves = threads.get(target.postKey) ?? [];
    const wave = waves.length === 0 ? 0 : waves[waves.length - 1].wave + 1;
    if (wave > circleThreadMaxWave(target)) continue;
    if (
      now.getTime() < circleThreadWaveDueAt(target.postedAt, wave).getTime()
    ) {
      continue;
    }
    const heat = wave === 0 ? circleThreadHeat(target) : waves[0].heat;
    if (circleThreadWaveSize(target, heat, wave) === 0) continue;
    const state = states.get(circleThreadWaveKey(target.postKey, wave));
    if (state && !state.claimable) continue;
    const existing = waves.flatMap((w) => w.comments).sort((a, b) => a.n - b.n);
    jobs.push({ target, wave, heat, existing });
  }
  if (jobs.length === 0) return report;

  const fuse = await readCircleFuse({
    supabase: deps.supabase,
    budgetUsd: deps.config.costBudgetUsd,
    now,
  });
  if (fuse.blown) {
    report.fuseBlown = true;
    return report;
  }
  const picked = jobs.slice(0, opts.maxThreads ?? CIRCLE_THREADS_PER_FILL);
  const outcomes = await Promise.all(
    picked.map((job) => generateWave(deps, job, deadlineAt)),
  );
  picked.forEach((job, index) =>
    report.outcomes.push({
      key: circleThreadWaveKey(job.target.postKey, job.wave),
      outcome: outcomes[index],
    })
  );
  return report;
}

async function generateWave(
  deps: CircleGenerationDeps,
  job: {
    target: CircleThreadTarget;
    wave: number;
    heat: number;
    existing: CircleStoredComment[];
  },
  deadlineAt: number,
): Promise<string> {
  const { target, wave, heat, existing } = job;
  const key = circleThreadWaveKey(target.postKey, wave);
  try {
    if (Date.now() >= deadlineAt) return "deadline";
    const needsReview = heat >= 2;
    if (needsReview) {
      const claim = await claimCircleReview(deps.supabase);
      if (claim.kind === "error") {
        logWarn("practice_circle_review_claim_error", { error: claim.message });
        return "review_claim_error";
      }
      if (claim.kind === "cap_reached") return "review_cap";
    }

    const reserved = await reserveCircleThread(deps.supabase, {
      postKey: target.postKey,
      wave,
      heat,
      token: nextToken(deps),
    });
    if (reserved.kind === "error") {
      logWarn("practice_circle_thread_reserve_error", {
        thread: key,
        error: reserved.message,
      });
      return "reserve_error";
    }
    if (reserved.kind === "unclaimed") {
      return reserved.capReached ? "thread_cap" : "unclaimed";
    }
    const token = reserved.token;
    const release = async (outcome: string) => {
      const error = await releaseCircleThread(deps.supabase, {
        postKey: target.postKey,
        wave,
        token,
      });
      if (error) {
        logWarn("practice_circle_thread_release_error", { thread: key, error });
      }
      return outcome;
    };

    const cast = circleThreadCast(target, heat);
    const skeleton = circleThreadSkeleton({
      post: target,
      heat,
      wave,
      cast,
      existing,
    });
    if (skeleton.length === 0) return await release("empty_skeleton");

    const model = await callModel(deps, {
      messages: buildCircleThreadMessages({
        post: target,
        body: target.body,
        heat,
        wave,
        cast,
        skeleton,
        existing,
      }),
      maxTokens: circleThreadMaxTokens(skeleton.length),
      temperature: CIRCLE_THREAD_MODEL_PARAMS.temperature,
      jsonMode: true,
      timeoutMs: remainingTimeout(
        deadlineAt,
        CIRCLE_THREAD_MODEL_PARAMS.timeoutMs,
      ),
    });
    if ("error" in model) {
      if (Date.now() >= deadlineAt) return "deadline";
      return await release("model_error");
    }

    const bodies = parseCircleThreadDraft(
      model.text,
      skeleton.map((item) => circleCommentRef(item.n)),
    );
    if (bodies === null) return await release("invalid_json");

    // 不合格的留言丟掉；回覆對象被丟掉的，那則也一起丟（不能回覆不存在的留言）。
    const kept: CircleStoredComment[] = [];
    const dropped = new Set<number>();
    for (const item of skeleton) {
      const body = bodies.get(circleCommentRef(item.n));
      if (
        body === undefined ||
        (item.parentN !== null && dropped.has(item.parentN))
      ) {
        dropped.add(item.n);
        continue;
      }
      kept.push({
        n: item.n,
        parent_n: item.parentN,
        author_kind: item.authorKind,
        author_id: item.authorId,
        body,
        offset_min: item.offsetMin,
      });
    }
    if (dropped.size * 2 > skeleton.length) {
      return await release("too_many_dropped");
    }

    if (needsReview) {
      const verdict = await review(
        deps,
        target.topicTag,
        kept.map((c) => c.body),
        deadlineAt,
      );
      if (!verdict.ok) {
        logWarn("practice_circle_thread_review_rejected", {
          thread: key,
          violations: verdict.violations,
        });
        return await release("review_rejected");
      }
    }

    const commit = await commitCircleThread(deps.supabase, {
      postKey: target.postKey,
      wave,
      token,
      comments: kept,
      reviewStatus: needsReview ? "passed" : null,
      model: DEEPSEEK_MODEL,
    });
    if (!commit.committed) {
      logWarn("practice_circle_thread_commit_rejected", {
        thread: key,
        error: commit.error ?? "not_committed",
      });
      return "commit_rejected";
    }
    return "committed";
  } catch (e) {
    logWarn("practice_circle_thread_unexpected", {
      thread: key,
      error: e instanceof Error ? e.message : String(e),
    });
    return "unexpected_error";
  }
}
