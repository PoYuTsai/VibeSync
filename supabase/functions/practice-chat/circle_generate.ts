// 生活圈的全域生成（PR-4b，規格 6.1–6.3、4A.7、4A.9、D27、D29、修訂十四與十五）。
//
// 這支只提供生成函式，由 PR-4c 的 feed handler 在請求內（8 秒死線）與回應送出後的
// 背景呼叫；旗標 `MOMENT_CIRCLE_GEN_ENABLED` 也由呼叫端判斷。每一則都獨立處理、
// 逐則接住錯誤，一則壞掉不影響其他則，函式本身不丟例外。
//
// 跟 #132 主審的提醒對照：
// 1. 發文時刻沿用 `momentPostedAtFor`（深夜只取 23 點那一小時），一定落在 post_date 那個台北日。
// 2. reserve 報錯（例如熱度算法改版後接手）逐則接住，只跳過那一則。這種列不會自己
//    變成 exhausted：改熱度算法前，要先處理卡在 reserved 的串（規格修訂十五）。
// 3. 要審稿的貼文與串，先扣審稿帳本、扣到才認領；沒扣到就改挑不用審稿的，不花生成的錢。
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
  CIRCLE_MAX_ATTEMPTS,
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
  circleFictionalNames,
  circleThreadMaxTokens,
  circleThreadRuleDomains,
} from "./circle_prompt.ts";
import { runCircleReview } from "./circle_review.ts";
import {
  circleDailyPlan,
  type CirclePlannedPost,
  type CirclePlanOptions,
  circlePostKey,
  type CircleRecentPost,
  circleScheduledViral,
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
import { type CostFuseSupabaseClient, shouldDegrade } from "./cost_fuse.ts";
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

/**
 * 時間預算：剩下的時間不夠就不認領，免得付了生成的錢卻來不及審稿或 commit。
 * 數字是保守的估計；4c 接上 feed 時用真實延遲校正（請求內 8 秒、背景另計）。
 */
export interface CircleTimeBudget {
  /** 認領前至少要剩多少毫秒給生成。 */
  generationMinMs: number;
  /** 要審稿的項目，另外預留給審稿的毫秒數（生成的逾時也會扣掉這段）。 */
  reviewMs: number;
  /** 留言串每則多預留的毫秒數（長串寫得久）。 */
  perCommentMs: number;
}

export const CIRCLE_TIME_BUDGET: CircleTimeBudget = {
  generationMinMs: 3_000,
  reviewMs: 3_000,
  perCommentMs: 300,
};

/**
 * 認領之前至少要剩多少毫秒（`fillCirclePosts`、`fillCircleThreads` 挑選時的判斷）：生成，留言串每則
 * 多預留，要審稿的再加審稿。新版讀取的補查等待（`refreshAfterMs`，載入優化 PR-3）也用這個算，兩邊
 * 不會各算各的。
 */
export function circleRequiredMs(
  budget: CircleTimeBudget,
  opts: { comments?: number; needsReview: boolean },
): number {
  return budget.generationMinMs + budget.perCommentMs * (opts.comments ?? 0) +
    (opts.needsReview ? budget.reviewMs : 0);
}

/** 熱度 2 以上的串要審稿（6.3）。 */
export function circleThreadNeedsReview(heat: number): boolean {
  return heat >= 2;
}

export interface CircleGenerationDeps {
  supabase: CircleSupabaseClient & CostFuseSupabaseClient;
  callDeepSeek: (args: DeepSeekArgs) => Promise<DeepSeekResult>;
  apiKey: string;
  config: CircleGenerationConfig;
  /** 測試注入；預設 `crypto.randomUUID`。每次認領都重新呼叫，不重用。 */
  randomToken?: () => string;
  /** 測試注入；預設 `CIRCLE_TIME_BUDGET`。 */
  timeBudget?: CircleTimeBudget;
  /**
   * 測試注入的時鐘（毫秒）；預設 `Date.now`。死線、時間預算與記帳的呼叫時刻都看它，
   * 測試不必靠真實時間（#135 主審 P2）。
   */
  now?: () => number;
  /** 測試注入；預設 `CIRCLE_DEADLINE_CLEANUP_MS`。 */
  deadlineCleanupMs?: number;
}

/**
 * 最後一次嘗試碰到死線時，release（讓 M1 把那一列轉成 exhausted）最多等這麼久。
 * RPC 本身沒有逾時，DB 卡住時不能拖住整批與使用者的回應（#135、#137 主審 P2）。
 */
export const CIRCLE_DEADLINE_CLEANUP_MS = 1_000;

/** 認領連續報錯這麼多次就整批停：DB 出狀況時不要把到時間的候選一則一則試完。 */
export const CIRCLE_MAX_CONSECUTIVE_RESERVE_ERRORS = 3;

export interface CircleGenerationReport {
  /** D27 保險絲燒斷：這次沒有呼叫任何模型。 */
  fuseBlown: boolean;
  /** 每一則的結果，`key` 是貼文鍵或 `貼文鍵#波次`。 */
  outcomes: Array<{ key: string; outcome: string }>;
}

function nextToken(deps: CircleGenerationDeps): string {
  return (deps.randomToken ?? (() => crypto.randomUUID()))();
}

function budgetOf(deps: CircleGenerationDeps): CircleTimeBudget {
  return deps.timeBudget ?? CIRCLE_TIME_BUDGET;
}

function clockMs(deps: CircleGenerationDeps): number {
  return (deps.now ?? Date.now)();
}

/**
 * 停止狀態：任何一筆記帳讓今天到達預算、或 DB 上讀到已經燒斷，共用這個狀態的批次都
 * 不再呼叫模型（#135 主審 P2）。呼叫端可以讓同一個請求的各批與它排的背景共用同一個
 * （`newCircleStop`，#137 主審 P2）；沒有超支的證據時，各批照舊讀 DB、讀不到就
 * fail-open。一批之內，生成在同一刻平行開始（最多 4 則），所以被停掉的是之後的審稿。
 */
export interface CircleStop {
  blown: boolean;
}

export function newCircleStop(): CircleStop {
  return { blown: false };
}

type CircleBatch = CircleStop;

/**
 * 死線之後的清理最多等 `deadlineCleanupMs`；等不到（DB 卡住）或報錯就回
 * `deadline_cleanup_pending`：沒確認成功，不當成那一列已經用完。
 */
async function withinCleanupBudget(
  deps: CircleGenerationDeps,
  cleanup: () => Promise<string | null>,
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(
      () => resolve("timeout"),
      deps.deadlineCleanupMs ?? CIRCLE_DEADLINE_CLEANUP_MS,
    );
  });
  try {
    const result = await Promise.race([
      cleanup().then((error) => ({ error })),
      timeout,
    ]);
    return result === "timeout" || result.error !== null
      ? "deadline_cleanup_pending"
      : "deadline";
  } finally {
    clearTimeout(timer);
  }
}

/** 記帳的回傳（保險絲關或寫入失敗是 null）到達預算，就讓這一批停下。 */
function markIfBlown(
  deps: CircleGenerationDeps,
  batch: CircleBatch,
  record: { after: number } | null,
): void {
  const budget = deps.config.costBudgetUsd;
  if (
    record !== null && budget !== null && shouldDegrade(record.after, budget)
  ) {
    batch.blown = true;
  }
}

/** 呼叫 DeepSeek 並把花費記進 D27 帳本（成功、失敗都記；拿不到用量記保守估值）。 */
async function callModel(
  deps: CircleGenerationDeps,
  batch: CircleBatch,
  args: Omit<DeepSeekArgs, "apiKey">,
): Promise<{ text: string } | { error: string }> {
  const calledAt = new Date(clockMs(deps));
  try {
    const result = await deps.callDeepSeek({ ...args, apiKey: deps.apiKey });
    markIfBlown(
      deps,
      batch,
      await recordCircleCall({
        supabase: deps.supabase,
        budgetUsd: deps.config.costBudgetUsd,
        usage: result.usage,
        calledAt,
      }),
    );
    return { text: result.text };
  } catch (e) {
    markIfBlown(
      deps,
      batch,
      await recordCircleCall({
        supabase: deps.supabase,
        budgetUsd: deps.config.costBudgetUsd,
        usage: e instanceof DeepSeekCallError ? e.usage : null,
        calledAt,
      }),
    );
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

type ReviewOutcome =
  | { ok: true }
  | { ok: false; violations: string[] }
  | { ok: false; deadline: true }
  | { ok: false; fuse: true };

/**
 * 審稿並記帳。死線已過就不呼叫；審稿因為死線中止（呼叫失敗而且已經過了死線）回
 * `deadline`，不當成審稿不通過。
 */
async function review(
  deps: CircleGenerationDeps,
  batch: CircleBatch,
  opts: {
    domain: CircleDomainCode;
    extraRuleDomains: readonly CircleDomainCode[];
    fictionalNames: readonly string[];
    texts: readonly string[];
  },
  deadlineAt: number,
): Promise<ReviewOutcome> {
  // 審稿前再看一次保險絲：這一批前面的記帳已經到達預算，或 DB 上今天已經燒斷，
  // 就不再呼叫模型（讀不到 DB 照舊 fail-open）。
  if (batch.blown) return { ok: false, fuse: true };
  const fuse = await readCircleFuse({
    supabase: deps.supabase,
    budgetUsd: deps.config.costBudgetUsd,
    now: new Date(clockMs(deps)),
  });
  // 等 DB 的這段時間，別的分支可能已經確認超支：讀回來的是舊值、或讀不到（fail-open）
  // 都還要再看一次共用的狀態（#135、#137 主審 P2）。
  if (fuse.blown || batch.blown) {
    batch.blown = true;
    return { ok: false, fuse: true };
  }
  if (deadlineAt - clockMs(deps) <= 0) return { ok: false, deadline: true };
  const run = await runCircleReview({
    callDeepSeek: deps.callDeepSeek,
    apiKey: deps.apiKey,
    ...opts,
    timeoutMs: remainingTimeout(deps, deadlineAt, 10_000),
    now: deps.now,
  });
  markIfBlown(
    deps,
    batch,
    await recordCircleCall({
      supabase: deps.supabase,
      budgetUsd: deps.config.costBudgetUsd,
      usage: run.usage,
      calledAt: run.calledAt,
    }),
  );
  if (run.ok) return { ok: true };
  if (
    run.violations.includes("model_error") && clockMs(deps) >= deadlineAt
  ) {
    return { ok: false, deadline: true };
  }
  return { ok: false, violations: run.violations };
}

function remainingTimeout(
  deps: CircleGenerationDeps,
  deadlineAt: number,
  cap: number,
): number {
  return Math.max(1, Math.min(cap, deadlineAt - clockMs(deps)));
}

/** 把第一個符合條件的項目移到最前面，其他照原順序（拿它先探路）。 */
function probeFirst<T>(
  items: readonly T[],
  isProbe: (item: T) => boolean,
): T[] {
  const index = items.findIndex(isProbe);
  if (index <= 0) return [...items];
  return [items[index], ...items.slice(0, index), ...items.slice(index + 1)];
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

interface DuePost {
  post: CirclePlannedPost;
  postedAt: Date;
  key: string;
}

interface ReservedPost extends DuePost {
  token: string;
  /** 這次是第幾次嘗試（最後一次碰到死線也要 release，才會轉 exhausted）。 */
  attemptCount: number;
  needsReview: boolean;
}

/**
 * 補今天與昨天（D29）已經到發文時刻、還沒有內容的貼文。爆文直接發布、不呼叫模型；
 * 但同一個請求的停止狀態一進來就已經燒斷時整批不做（不讀任何 DB），爆文留給下一個請求。
 *
 * 一般貼文分兩段，免得審稿帳本被白扣、也免得排在前面的項目卡住後面的：
 * 1. 依序挑選並認領（便宜的 RPC，一則一則來）：
 *    - 先拿一則不用審稿的探路：貼文帳本滿了（`post_cap`）就整批停，不先扣任何審稿。
 *    - 有條件領域先扣審稿帳本、扣到才認領（#132 主審的條件）；扣不到（用完或出錯）
 *      就不再挑要審稿的，改挑不用審稿的補滿名額。
 *    - 剩下的時間不夠生成（要審稿的再加審稿時間）就不認領。
 * 2. 平行生成：生成 → 守門 →（審稿）→ commit。
 */
export async function fillCirclePosts(opts: {
  deps: CircleGenerationDeps;
  now: Date;
  deadlineAt: number;
  maxPosts?: number;
  /** 同一個請求共用的停止狀態（`newCircleStop`）；沒給就這一批自己用。 */
  stop?: CircleStop;
}): Promise<CircleGenerationReport> {
  const { deps, now, deadlineAt } = opts;
  const report: CircleGenerationReport = { fuseBlown: false, outcomes: [] };
  // 同一個請求前面的批次已經確認超支：一進來就停，任何 DB 都不讀（#137 主審第 2 輪
  // P2）。DB 卡住時，已經不必生成的工作才不會拖住 feed。
  if (opts.stop?.blown) {
    report.fuseBlown = true;
    return report;
  }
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

  const due: DuePost[] = [];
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
  const batch: CircleBatch = opts.stop ?? newCircleStop();
  // 同一個請求前面的批次已經確認超支：不必再讀 DB，直接停。
  if (batch.blown) {
    report.fuseBlown = true;
    return report;
  }
  const fuse = await readCircleFuse({
    supabase: deps.supabase,
    budgetUsd: deps.config.costBudgetUsd,
    now,
  });
  if (fuse.blown) {
    batch.blown = true;
    report.fuseBlown = true;
    return report;
  }

  const budget = budgetOf(deps);
  const maxPosts = opts.maxPosts ?? CIRCLE_POSTS_PER_FILL;
  const selected: ReservedPost[] = [];
  let reviewBlocked = false;
  let reserveErrors = 0;
  for (
    const item of probeFirst(regular, (d) => d.post.riskTier !== "conditional")
  ) {
    if (selected.length >= maxPosts) break;
    const needsReview = item.post.riskTier === "conditional";
    if (needsReview && reviewBlocked) continue;
    const required = circleRequiredMs(budget, { needsReview });
    if (deadlineAt - clockMs(deps) < required) {
      // 要審稿的需要比較多時間；不用審稿的都放不下，就整批停。
      if (needsReview) continue;
      report.outcomes.push({ key: item.key, outcome: "deadline" });
      break;
    }
    if (needsReview) {
      const claim = await claimCircleReview(deps.supabase);
      if (claim.kind !== "claimed") {
        reviewBlocked = true;
        if (claim.kind === "error") {
          logWarn("practice_circle_review_claim_error", {
            error: claim.message,
          });
        }
        report.outcomes.push({
          key: item.key,
          outcome: claim.kind === "cap_reached"
            ? "review_cap"
            : "review_claim_error",
        });
        continue;
      }
    }
    const reserved = await reserveCirclePost(
      deps.supabase,
      item.post,
      item.postedAt,
      nextToken(deps),
    );
    if (reserved.kind === "error") {
      logWarn("practice_circle_post_reserve_error", {
        post: item.key,
        error: reserved.message,
      });
      report.outcomes.push({ key: item.key, outcome: "reserve_error" });
      if (++reserveErrors >= CIRCLE_MAX_CONSECUTIVE_RESERVE_ERRORS) break;
      continue;
    }
    reserveErrors = 0;
    if (reserved.kind === "unclaimed") {
      report.outcomes.push({
        key: item.key,
        outcome: reserved.capReached ? "post_cap" : "unclaimed",
      });
      if (reserved.capReached) break;
      continue;
    }
    selected.push({
      ...item,
      token: reserved.token,
      attemptCount: reserved.attemptCount,
      needsReview,
    });
  }

  const outcomes = await Promise.all(
    selected.map((item) =>
      generateReservedPost(deps, batch, item, deadlineAt, budget)
    ),
  );
  selected.forEach((item, index) =>
    report.outcomes.push({ key: item.key, outcome: outcomes[index] })
  );
  if (batch.blown) report.fuseBlown = true;
  return report;
}

async function publishViral(
  deps: CircleGenerationDeps,
  post: CirclePlannedPost,
  postedAt: Date,
): Promise<string> {
  const viral = circleScheduledViral(post);
  if (!viral) return "viral_unknown";
  const result = await publishCircleViralPost(deps.supabase, post, {
    postedAt,
    body: viral.body,
    imageId: viral.imageId,
  });
  if (result.kind === "error") {
    logWarn("practice_circle_viral_publish_error", {
      viralId: post.viralId,
      error: result.message,
    });
    return "viral_error";
  }
  return result.kind === "published"
    ? "viral_published"
    : `viral_${result.reason}`;
}

/** 已經認領到的一則：生成 → 守門 →（審稿）→ commit。不丟例外。 */
async function generateReservedPost(
  deps: CircleGenerationDeps,
  batch: CircleBatch,
  item: ReservedPost,
  deadlineAt: number,
  budget: CircleTimeBudget,
): Promise<string> {
  const { post, token, needsReview, key, attemptCount } = item;
  const release = async (outcome: string) => {
    const error = await releaseCirclePost(deps.supabase, post, token);
    if (error) {
      logWarn("practice_circle_post_release_error", { post: key, error });
    }
    return outcome;
  };
  // 死線中止一般不 release（留給租約逾時接手，免得馬上又被別的請求多燒一次 attempt；
  // 同 moments_handler）。最後一次嘗試例外：不 release 的話那一列永遠停在 reserved，
  // 走不到轉 exhausted 的那一段（#135 主審 P3）；這個清理有等待上限。
  const deadline = () =>
    attemptCount >= CIRCLE_MAX_ATTEMPTS
      ? withinCleanupBudget(deps, async () => {
        const error = await releaseCirclePost(deps.supabase, post, token);
        if (error) {
          logWarn("practice_circle_post_release_error", { post: key, error });
        }
        return error;
      })
      : Promise.resolve("deadline");
  try {
    // 要審稿的，生成要把審稿的時間留下來。
    const generationDeadline = deadlineAt - (needsReview ? budget.reviewMs : 0);
    // 認領之後也可能已經過了死線：不打模型。
    if (generationDeadline - clockMs(deps) <= 0) return await deadline();
    const model = await callModel(deps, batch, {
      messages: buildCirclePostMessages(post),
      maxTokens: CIRCLE_POST_MODEL_PARAMS.maxTokens,
      temperature: CIRCLE_POST_MODEL_PARAMS.temperature,
      jsonMode: true,
      timeoutMs: remainingTimeout(
        deps,
        generationDeadline,
        CIRCLE_POST_MODEL_PARAMS.timeoutMs,
      ),
    });
    if ("error" in model) {
      if (clockMs(deps) >= generationDeadline) return await deadline();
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
      const verdict = await review(deps, batch, {
        domain: post.topicTag,
        extraRuleDomains: [],
        fictionalNames: circleFictionalNames([post.topicTag], [post.authorId]),
        texts: [body],
      }, deadlineAt);
      if (!verdict.ok) {
        if ("deadline" in verdict) return await deadline();
        if ("fuse" in verdict) return await release("fuse_blown");
        logWarn("practice_circle_post_review_rejected", {
          post: key,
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
        post: key,
        error: commit.error ?? "not_committed",
      });
      return "commit_rejected";
    }
    return "committed";
  } catch (e) {
    logWarn("practice_circle_post_unexpected", {
      post: key,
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

interface ThreadJob {
  target: CircleThreadTarget;
  wave: number;
  heat: number;
  size: number;
  needsReview: boolean;
  existing: CircleStoredComment[];
}

interface ReservedWave extends ThreadJob {
  token: string;
  attemptCount: number;
}

/**
 * 替這些貼文補「下一波」留言（每則貼文一次最多一波）。第一波在發文時刻之後，之後
 * 每波晚一天；第二波以後沿用第一波存下來的熱度（#132 主審提醒 2）。挑選與認領跟
 * 貼文一樣分兩段：先拿一串不用審稿的探路、留言串帳本滿了就停、審稿帳本扣不到就
 * 改挑不用審稿的；長串需要的時間比較多，時間不夠的跳過、改挑短的。
 */
export async function fillCircleThreads(opts: {
  deps: CircleGenerationDeps;
  targets: readonly CircleThreadTarget[];
  now: Date;
  deadlineAt: number;
  maxThreads?: number;
  /** 同一個請求共用的停止狀態（`newCircleStop`）；沒給就這一批自己用。 */
  stop?: CircleStop;
}): Promise<CircleGenerationReport> {
  const { deps, targets, now, deadlineAt } = opts;
  const report: CircleGenerationReport = { fuseBlown: false, outcomes: [] };
  // 同 fillCirclePosts：已經確認超支就在讀串的狀態之前停（#137 主審第 2 輪 P2）。
  if (opts.stop?.blown) {
    report.fuseBlown = true;
    return report;
  }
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

  const jobs: ThreadJob[] = [];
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
    const size = circleThreadWaveSize(target, heat, wave);
    if (size === 0) continue;
    const state = states.get(circleThreadWaveKey(target.postKey, wave));
    if (state && !state.claimable) continue;
    const existing = waves.flatMap((w) => w.comments).sort((a, b) => a.n - b.n);
    jobs.push({
      target,
      wave,
      heat,
      size,
      needsReview: circleThreadNeedsReview(heat),
      existing,
    });
  }
  if (jobs.length === 0) return report;

  const batch: CircleBatch = opts.stop ?? newCircleStop();
  if (batch.blown) {
    report.fuseBlown = true;
    return report;
  }
  const fuse = await readCircleFuse({
    supabase: deps.supabase,
    budgetUsd: deps.config.costBudgetUsd,
    now,
  });
  if (fuse.blown) {
    batch.blown = true;
    report.fuseBlown = true;
    return report;
  }

  const budget = budgetOf(deps);
  const maxThreads = opts.maxThreads ?? CIRCLE_THREADS_PER_FILL;
  const selected: ReservedWave[] = [];
  let reviewBlocked = false;
  let reserveErrors = 0;
  for (const job of probeFirst(jobs, (j) => !j.needsReview)) {
    if (selected.length >= maxThreads) break;
    const key = circleThreadWaveKey(job.target.postKey, job.wave);
    if (job.needsReview && reviewBlocked) continue;
    const required = circleRequiredMs(budget, {
      comments: job.size,
      needsReview: job.needsReview,
    });
    if (deadlineAt - clockMs(deps) < required) {
      // 長串放不下，短的可能放得下：跳過這一串，繼續挑。
      report.outcomes.push({ key, outcome: "deadline" });
      continue;
    }
    if (job.needsReview) {
      const claim = await claimCircleReview(deps.supabase);
      if (claim.kind !== "claimed") {
        reviewBlocked = true;
        if (claim.kind === "error") {
          logWarn("practice_circle_review_claim_error", {
            error: claim.message,
          });
        }
        report.outcomes.push({
          key,
          outcome: claim.kind === "cap_reached"
            ? "review_cap"
            : "review_claim_error",
        });
        continue;
      }
    }
    const reserved = await reserveCircleThread(deps.supabase, {
      postKey: job.target.postKey,
      wave: job.wave,
      heat: job.heat,
      token: nextToken(deps),
    });
    if (reserved.kind === "error") {
      // 例如熱度算法改版後接手：DB 拒絕不同的熱度。只跳過這一串。
      logWarn("practice_circle_thread_reserve_error", {
        thread: key,
        error: reserved.message,
      });
      report.outcomes.push({ key, outcome: "reserve_error" });
      if (++reserveErrors >= CIRCLE_MAX_CONSECUTIVE_RESERVE_ERRORS) break;
      continue;
    }
    reserveErrors = 0;
    if (reserved.kind === "unclaimed") {
      report.outcomes.push({
        key,
        outcome: reserved.capReached ? "thread_cap" : "unclaimed",
      });
      if (reserved.capReached) break;
      continue;
    }
    selected.push({
      ...job,
      token: reserved.token,
      attemptCount: reserved.attemptCount,
    });
  }

  const outcomes = await Promise.all(
    selected.map((job) =>
      generateReservedWave(deps, batch, job, deadlineAt, budget)
    ),
  );
  selected.forEach((job, index) =>
    report.outcomes.push({
      key: circleThreadWaveKey(job.target.postKey, job.wave),
      outcome: outcomes[index],
    })
  );
  if (batch.blown) report.fuseBlown = true;
  return report;
}

/** 已經認領到的一波：照骨架生成 → 守門 →（審稿）→ commit。不丟例外。 */
async function generateReservedWave(
  deps: CircleGenerationDeps,
  batch: CircleBatch,
  job: ReservedWave,
  deadlineAt: number,
  budget: CircleTimeBudget,
): Promise<string> {
  const { target, wave, heat, existing, token, needsReview, attemptCount } =
    job;
  const key = circleThreadWaveKey(target.postKey, wave);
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
  const deadline = () =>
    attemptCount >= CIRCLE_MAX_ATTEMPTS
      ? withinCleanupBudget(deps, async () => {
        const error = await releaseCircleThread(deps.supabase, {
          postKey: target.postKey,
          wave,
          token,
        });
        if (error) {
          logWarn("practice_circle_thread_release_error", {
            thread: key,
            error,
          });
        }
        return error;
      })
      : Promise.resolve("deadline");
  try {
    const generationDeadline = deadlineAt - (needsReview ? budget.reviewMs : 0);
    if (generationDeadline - clockMs(deps) <= 0) return await deadline();

    const cast = circleThreadCast(target, heat);
    const skeleton = circleThreadSkeleton({
      post: target,
      heat,
      wave,
      cast,
      existing,
    });
    if (skeleton.length === 0) return await release("empty_skeleton");

    const model = await callModel(deps, batch, {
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
        deps,
        generationDeadline,
        CIRCLE_THREAD_MODEL_PARAMS.timeoutMs,
      ),
    });
    if ("error" in model) {
      if (clockMs(deps) >= generationDeadline) return await deadline();
      return await release("model_error");
    }

    const bodies = parseCircleThreadDraft(
      model.text,
      skeleton.map((item) => circleCommentRef(item.n)),
      new Set(
        skeleton.filter((item) => item.authorKind === "her").map((item) =>
          circleCommentRef(item.n)
        ),
      ),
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
      const ruleDomains = circleThreadRuleDomains(target);
      const verdict = await review(deps, batch, {
        domain: target.topicTag,
        extraRuleDomains: ruleDomains.filter((d) => d !== target.topicTag),
        fictionalNames: circleFictionalNames(
          [target.topicTag, ...ruleDomains],
          [target.authorId, ...cast.map((actor) => actor.id)],
        ),
        texts: kept.map((c) => c.body),
      }, deadlineAt);
      if (!verdict.ok) {
        if ("deadline" in verdict) return await deadline();
        if ("fuse" in verdict) return await release("fuse_blown");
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
