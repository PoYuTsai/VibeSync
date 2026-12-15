// 生活圈 AI 回覆你的那一句的生成（PR-7c，規格 7.2、7.6、11.1、11.3、11A.8）。
//
// 兩個入口，都由 circle_feed_handler.ts 在回應送出之後的背景呼叫（不拖慢回應）：
// - 送出留言、決策閘說 reply（M2 同一筆交易建好等生成的那一列）：馬上生成那一則。
// - 打開串詳情（懶補）：這一串還在等、能認領、預定顯示時刻沒超過 24 小時的，最多 2 則。
//
// 每一則：D27 保險絲 → 認領（M2 同一筆交易計 per-user 用量；每次都用新的 token）→ 接上祖先
// 路徑 →（她）讀關係 → 模型 → 守門 →（她以外的回應者在吵架串）審稿 → commit。失敗一律
// release，不寫罐頭；第二次失敗 M2 就轉成 exhausted，那一則永遠不回（7.2）。保險絲燒斷時
// 不認領，那一則照樣等著，就是「沒有回」（11A.8）。
//
// 只寫 M2 的 practice_circle_replies（經由 reserve、commit、release）與 D27 的花費帳本；不用全域
// 生成的模組（circle_generate.ts、circle_store.ts 只拿型別），也讀不到私訊（12.3）。每次生成記
// 一筆 log：結果與回應者的種類，不記內文、帳號與貼文。
import {
  CIRCLE_AI_REPLY_MAX_ATTEMPTS,
  CIRCLE_AI_REPLY_VISIBLE_MAX_AHEAD_MINUTES,
} from "./circle_user_db_contract.ts";
import { readCircleFuse, recordCircleCall } from "./circle_cost.ts";
import type { CircleHerRelationship } from "./circle_policy.ts";
import { circleFictionalNames, circleThreadRuleDomains } from "./circle_prompt.ts";
import {
  buildCircleReplyMessages,
  CIRCLE_REPLY_MODEL_PARAMS,
  type CircleReplyBranchNode,
  type CircleReplyCommentNode,
  type CircleReplyDecision,
  type CircleReplyDraftReject,
  circleReplyNeedsReview,
  circleReplyPath,
  circleReplyThreadMayNeedReview,
  parseCircleReplyDraft,
} from "./circle_reply_prompt.ts";
import { circleReviewViolationCodes, runCircleReview } from "./circle_review.ts";
import { circleCityAccount, circlePasserby } from "./circle_roster.ts";
import type { CircleSupabaseClient } from "./circle_store.ts";
import type { CircleThreadPostInfo } from "./circle_thread_plan.ts";
import {
  commitCircleAiReply,
  type CircleReserveAiReplyResult,
  listCirclePendingAiReplies,
  releaseCircleAiReply,
  reserveCircleAiReply,
} from "./circle_user_store.ts";
import { type CostFuseSupabaseClient, shouldDegrade } from "./cost_fuse.ts";
import {
  DEEPSEEK_MODEL,
  type DeepSeekArgs,
  DeepSeekCallError,
  type DeepSeekResult,
} from "./deepseek.ts";
import { logInfo, logWarn } from "./logger.ts";
import { getPracticeGirlProfile } from "./practice_persona.ts";
import { replyStyleFor } from "./reply_style.ts";

/** 只管 AI 回覆生成的開關（13.3、11.3）：要嚴格是 "true"。關著時留言照收，AI 列照樣等著。 */
export const CIRCLE_REPLY_GEN_ENV = "MOMENT_CIRCLE_REPLY_GEN_ENABLED";

/** 懶補：每個請求最多補幾則（7.2）、顯示時刻過了多久就不補（PR-7c 定案）。 */
export const CIRCLE_REPLY_LAZY_FILL_MAX = 2;
export const CIRCLE_REPLY_LAZY_FILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * 你的回覆建立多久以內，底下才可能有還能補的 AI 回覆：AI 最晚 15 小時後出現（M2 的上限），
 * 再過 24 小時就不補。
 */
export const CIRCLE_REPLY_LAZY_FILL_LOOKBACK_MS =
  CIRCLE_AI_REPLY_VISIBLE_MAX_AHEAD_MINUTES * 60_000 +
  CIRCLE_REPLY_LAZY_FILL_MAX_AGE_MS;

/**
 * 打開串詳情時要不要讀等著的列（省掉多數的那一次讀取）：你在這一串的回覆裡，有還沒看到 AI
 * 回應（回覆或按讚）、建立不到 39 小時的。分支只回已經看得到的 AI 列，每一則你的回覆最多
 * 一列 AI；時間讀不懂的當成可能要補。
 */
export function circleReplyMayNeedFill(
  branch: ReadonlyArray<{
    id: string;
    postKey: string;
    parentRef: string;
    authorKind: string;
    createdAt: string;
  }>,
  postKey: string,
  now: Date,
): boolean {
  const answered = new Set(
    branch.filter((row) => row.authorKind !== "user").map((row) =>
      row.parentRef
    ),
  );
  const oldest = now.getTime() - CIRCLE_REPLY_LAZY_FILL_LOOKBACK_MS;
  return branch.some((row) => {
    if (
      row.authorKind !== "user" || row.postKey !== postKey ||
      answered.has(`u:${row.id}`)
    ) {
      return false;
    }
    const created = Date.parse(row.createdAt);
    return Number.isNaN(created) || created >= oldest;
  });
}

/** 時間預算：剩下的時間不夠就不認領（不付了用量卻來不及 commit）；要審稿的再留一段。 */
export interface CircleReplyTimeBudget {
  generationMinMs: number;
  reviewMs: number;
}

export const CIRCLE_REPLY_TIME_BUDGET: CircleReplyTimeBudget = {
  generationMinMs: 3_000,
  reviewMs: 3_000,
};

/** 最後一次嘗試碰到死線時，release 最多等這麼久（同全域生成）。 */
export const CIRCLE_REPLY_DEADLINE_CLEANUP_MS = 1_000;

export interface CircleReplyGenerationDeps {
  supabase: CircleSupabaseClient & CostFuseSupabaseClient;
  callDeepSeek: (args: DeepSeekArgs) => Promise<DeepSeekResult>;
  apiKey: string;
  /** D27 每日預算（USD），跟全域生成共用；null＝保險絲關。 */
  costBudgetUsd: number | null;
  /** M2 的 p_count_user_usage：測試帳號 false（伺服器依登入的帳號判斷）。 */
  countUserUsage: boolean;
  /** `PRACTICE_REPLY_STYLE_ENABLED` 是 "true"：她的回覆帶打字習慣（同 Moments）。 */
  replyStyleEnabled: boolean;
  /** 測試注入；預設 `crypto.randomUUID`。每次認領都重新呼叫，不重用。 */
  randomToken?: () => string;
  /** 測試注入的時鐘（毫秒）；預設 `Date.now`。 */
  now?: () => number;
  /** 測試注入；預設 `CIRCLE_REPLY_DEADLINE_CLEANUP_MS`。 */
  deadlineCleanupMs?: number;
  /** 測試注入；預設 `CIRCLE_REPLY_TIME_BUDGET`。 */
  timeBudget?: CircleReplyTimeBudget;
}

export interface CircleReplyHerStanding {
  relationship: CircleHerRelationship;
  guarded: boolean;
}

/** 這一串在生成時要用的內容（呼叫端讀好的；這支不讀全域表）。 */
export interface CircleReplyThread {
  post: CircleThreadPostInfo & { body: string };
  /** 這串的熱度：第一波存的，還沒有留言時照 circleThreadHeat。 */
  heat: number;
  /** 看得到的全域留言。 */
  comments: readonly CircleReplyCommentNode[];
  /** 你在這一串的分支（使用者的列全部；AI 只有已經出現的）。 */
  branch: readonly CircleReplyBranchNode[];
  /** 輪到她回時才讀：關係階段與 mood；讀不到回 null（那一則 release）。 */
  herStanding: (herId: string) => Promise<CircleReplyHerStanding | null>;
}

/**
 * 停止狀態：任何一筆記帳讓今天到達預算、或讀到已經燒斷，共用它的生成都不再呼叫模型
 * （同全域生成的 `CircleStop`）。
 */
export interface CircleReplyStop {
  blown: boolean;
}

export function newCircleReplyStop(): CircleReplyStop {
  return { blown: false };
}

function clockMs(deps: CircleReplyGenerationDeps): number {
  return (deps.now ?? Date.now)();
}

function remainingTimeout(
  deps: CircleReplyGenerationDeps,
  deadlineAt: number,
  cap: number,
): number {
  return Math.max(1, Math.min(cap, deadlineAt - clockMs(deps)));
}

function markIfBlown(
  deps: CircleReplyGenerationDeps,
  stop: CircleReplyStop,
  record: { after: number } | null,
): void {
  const budget = deps.costBudgetUsd;
  if (record !== null && budget !== null && shouldDegrade(record.after, budget)) {
    stop.blown = true;
  }
}

/** 呼叫 DeepSeek 並記進 D27 帳本（成功、失敗都記；拿不到用量記保守估值）。 */
async function callModel(
  deps: CircleReplyGenerationDeps,
  stop: CircleReplyStop,
  args: Omit<DeepSeekArgs, "apiKey">,
): Promise<{ text: string } | { error: string }> {
  const calledAt = new Date(clockMs(deps));
  let outcome: { text: string } | { error: string };
  let usage: DeepSeekResult["usage"];
  try {
    const result = await deps.callDeepSeek({ ...args, apiKey: deps.apiKey });
    outcome = { text: result.text };
    usage = result.usage;
  } catch (e) {
    outcome = { error: e instanceof Error ? e.message : String(e) };
    usage = e instanceof DeepSeekCallError ? e.usage : null;
  }
  markIfBlown(
    deps,
    stop,
    await recordCircleCall({
      supabase: deps.supabase,
      budgetUsd: deps.costBudgetUsd,
      usage,
      calledAt,
    }),
  );
  return outcome;
}

/** 保險絲：共用的狀態已經停了，或 DB 上今天已經燒斷（讀不到照舊 fail-open）。 */
async function fuseBlown(
  deps: CircleReplyGenerationDeps,
  stop: CircleReplyStop,
): Promise<boolean> {
  if (stop.blown) return true;
  const fuse = await readCircleFuse({
    supabase: deps.supabase,
    budgetUsd: deps.costBudgetUsd,
    now: new Date(clockMs(deps)),
  });
  if (fuse.blown) stop.blown = true;
  return stop.blown;
}

/** 回應者還在：她要是這篇貼文的作者；路人與城市帳號要在名冊裡。 */
function responderKnown(
  kind: "her" | "passerby" | "city",
  id: string,
  post: CircleThreadPostInfo,
): boolean {
  if (kind === "her") {
    return post.kind === "her" && post.authorId === id &&
      getPracticeGirlProfile(id) !== undefined;
  }
  return kind === "passerby"
    ? circlePasserby(id) !== undefined
    : circleCityAccount(id) !== undefined;
}

/**
 * prompt 裡出現的帳號（審稿要知道它們的暱稱是虛構的，不然會被當成真人）：貼文作者、回應者、
 * 路徑上每一位 AI 留言者。只留名冊裡找得到的（找不到的在 prompt 裡是「某位網友」）。
 */
function replyCastIds(
  post: CircleThreadPostInfo,
  responderId: string,
  path: NonNullable<ReturnType<typeof circleReplyPath>>,
): string[] {
  const ids = new Set<string>([post.authorId, responderId]);
  for (const node of path.nodes) {
    if (node.authorId !== null) ids.add(node.authorId);
  }
  return [...ids].filter((id) =>
    circlePasserby(id) !== undefined || circleCityAccount(id) !== undefined ||
    getPracticeGirlProfile(id) !== undefined
  );
}

/** 一次生成的結果（log 與測試用）：哪一步停下、誰回、第幾次、有沒有審稿、草稿為什麼沒過。 */
interface CircleReplyGenTrace {
  responder: string | null;
  attempt: number;
  review: boolean;
  /** 草稿沒過的原因代碼（留言回覆規格第 4 節）；過了或沒走到解析是 null。 */
  reject: CircleReplyDraftReject | null;
  /** 詞表命中時的類別（例如 brand），不記詞本身（12.3）；其他情況是 null。 */
  rejectCategories: readonly string[] | null;
}

/**
 * 生成一則等著的 AI 回覆（`aiReplyId`）。不丟例外；回這一則的結果（給 log 與測試）。
 * 死線：一般不 release（租約過期後懶補可以接手，不多燒一次）；最後一次嘗試例外，release 才會
 * 轉 exhausted，這個清理有等待上限。認領之後的意外錯誤一律 release（不留著租約等過期）。
 */
export async function generateCircleAiReply(opts: {
  deps: CircleReplyGenerationDeps;
  userId: string;
  aiReplyId: string;
  thread: CircleReplyThread;
  deadlineAt: number;
  stop: CircleReplyStop;
  source: "send" | "lazy";
}): Promise<string> {
  const { deps, stop } = opts;
  const budget = deps.timeBudget ?? CIRCLE_REPLY_TIME_BUDGET;
  const trace: CircleReplyGenTrace = {
    responder: null,
    attempt: 0,
    review: false,
    reject: null,
    rejectCategories: null,
  };
  const done = (outcome: string, action?: CircleReplyDecision["action"]) => {
    logInfo("practice_circle_reply_gen", {
      source: opts.source,
      outcome,
      responder: trace.responder,
      attempt: trace.attempt,
      review: trace.review,
      action: action ?? null,
      reject: trace.reject,
      rejectCategories: trace.rejectCategories,
      // 意圖與回法是 v2 prompt（PR-4）的輸出，線上檢查是 PR-7；之前一律 null。欄位先放好，
      // 改版前後用同一個查詢就比得到（留言回覆規格第 4 節）。
      intent: null,
      stance: null,
      onPointCheck: null,
    });
    return outcome;
  };
  let claim: CircleReplyClaim;
  try {
    if (await fuseBlown(deps, stop)) return done("fuse_blown");
    // 認領前還不知道回應者是誰：這一串可能要審稿時，連審稿的時間一起要夠，免得認領了（用掉一次
    // 嘗試與一格限流）卻來不及叫模型（預審 P3-6）。她在自己的串裡不審，這裡會保守一點。
    const minMs = budget.generationMinMs +
      (circleReplyThreadMayNeedReview(opts.thread) ? budget.reviewMs : 0);
    if (opts.deadlineAt - clockMs(deps) < minMs) return done("no_time");
    const token = (deps.randomToken ?? (() => crypto.randomUUID()))();
    const reserved = await reserveCircleAiReply(deps.supabase, {
      userId: opts.userId,
      aiReplyId: opts.aiReplyId,
      token,
      countUserUsage: deps.countUserUsage,
    });
    if (reserved.kind === "rate_limited") {
      return done(`rate_limited_${reserved.reason}`);
    }
    if (reserved.kind === "unclaimed") {
      return done(`unclaimed_${reserved.outcome}`);
    }
    if (reserved.kind === "error") {
      logWarn("practice_circle_reply_reserve_error", {
        error: reserved.message,
      });
      return done("reserve_error");
    }
    trace.responder = reserved.authorKind;
    trace.attempt = reserved.attemptCount;
    claim = { ...reserved, token };
  } catch (e) {
    logWarn("practice_circle_reply_gen_unexpected", {
      error: e instanceof Error ? e.message : String(e),
    });
    return done("unexpected_error");
  }

  const releaseClaim = async () => {
    const result = await releaseCircleAiReply(deps.supabase, {
      userId: opts.userId,
      aiReplyId: opts.aiReplyId,
      token: claim.token,
    });
    if (result.kind === "error") {
      logWarn("practice_circle_reply_release_error", { error: result.message });
    }
    return result;
  };
  const steps: ClaimedSteps = {
    release: async (outcome) => {
      await releaseClaim();
      return done(outcome);
    },
    deadline: async () => {
      if (claim.attemptCount < CIRCLE_AI_REPLY_MAX_ATTEMPTS) {
        return done("deadline");
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<"timeout">((resolve) => {
        timer = setTimeout(
          () => resolve("timeout"),
          deps.deadlineCleanupMs ?? CIRCLE_REPLY_DEADLINE_CLEANUP_MS,
        );
      });
      try {
        const result = await Promise.race([releaseClaim(), timeout]);
        return done(
          result !== "timeout" && result.kind === "done"
            ? "deadline"
            : "deadline_cleanup_pending",
        );
      } finally {
        clearTimeout(timer);
      }
    },
    done,
  };
  try {
    return await generateClaimed({ ...opts, budget, claim, trace, steps });
  } catch (e) {
    logWarn("practice_circle_reply_gen_unexpected", {
      error: e instanceof Error ? e.message : String(e),
    });
    return await steps.release("unexpected_error");
  }
}

type CircleReplyClaim =
  & Extract<CircleReserveAiReplyResult, { kind: "claimed" }>
  & { token: string };

interface ClaimedSteps {
  /** 交還（失敗；第二次失敗 M2 轉 exhausted）。 */
  release: (outcome: string) => Promise<string>;
  /** 碰到死線：最後一次嘗試才 release，有等待上限。 */
  deadline: () => Promise<string>;
  done: (outcome: string, action?: CircleReplyDecision["action"]) => string;
}

/** 認領到之後：路徑 →（她）關係 → 模型 → 守門 →（審稿）→ commit。 */
async function generateClaimed(opts: {
  deps: CircleReplyGenerationDeps;
  userId: string;
  aiReplyId: string;
  thread: CircleReplyThread;
  deadlineAt: number;
  stop: CircleReplyStop;
  budget: CircleReplyTimeBudget;
  claim: CircleReplyClaim;
  trace: CircleReplyGenTrace;
  steps: ClaimedSteps;
}): Promise<string> {
  const { deps, thread, stop, claim, steps } = opts;
  const { release, deadline, done } = steps;
  const post = thread.post;
  if (claim.postKey !== post.postKey) return await release("post_mismatch");
  if (!responderKnown(claim.authorKind, claim.authorId, post)) {
    return await release("unknown_responder");
  }
  const path = circleReplyPath({
    postKey: post.postKey,
    userReplyId: claim.parentRef.slice(2),
    comments: thread.comments,
    branch: thread.branch,
  });
  if (!path) return await release("path_broken");
  const her = claim.authorKind === "her";
  let herStanding: CircleReplyHerStanding | null = null;
  if (her) {
    herStanding = await thread.herStanding(claim.authorId);
    if (!herStanding) return await release("standing_unavailable");
  }
  const review = circleReplyNeedsReview({
    post,
    heat: thread.heat,
    responderKind: claim.authorKind,
  });
  opts.trace.review = review;

  let messages: DeepSeekArgs["messages"];
  try {
    messages = buildCircleReplyMessages({
      post,
      heat: thread.heat,
      responder: { kind: claim.authorKind, id: claim.authorId },
      path,
      herStanding,
      replyStyle: her && deps.replyStyleEnabled
        ? replyStyleFor(claim.authorId)
        : null,
      seed: `${opts.userId}|${opts.aiReplyId}`,
    });
  } catch (e) {
    logWarn("practice_circle_reply_prompt_error", {
      error: e instanceof Error ? e.message : String(e),
    });
    return await release("prompt_error");
  }

  // 要審稿的，生成要把審稿的時間留下來；認領之後也可能已經過了死線。
  const generationDeadline = opts.deadlineAt -
    (review ? opts.budget.reviewMs : 0);
  if (generationDeadline - clockMs(deps) <= 0) return await deadline();
  const model = await callModel(deps, stop, {
    messages,
    maxTokens: CIRCLE_REPLY_MODEL_PARAMS.maxTokens,
    temperature: CIRCLE_REPLY_MODEL_PARAMS.temperature,
    jsonMode: true,
    timeoutMs: remainingTimeout(
      deps,
      generationDeadline,
      CIRCLE_REPLY_MODEL_PARAMS.timeoutMs,
    ),
  });
  if ("error" in model) {
    if (clockMs(deps) >= generationDeadline) return await deadline();
    return await release("model_error");
  }
  const draft = parseCircleReplyDraft(model.text, { her });
  if (!draft.ok) {
    opts.trace.reject = draft.reject;
    opts.trace.rejectCategories = draft.categories.length > 0
      ? draft.categories
      : null;
    return await release("invalid_draft");
  }
  const decision = draft.decision;

  // 只有留言要審（按讚與不回沒有文字）；審稿前再看一次保險絲（同全域生成）。
  if (review && decision.action === "reply") {
    if (await fuseBlown(deps, stop)) return await release("fuse_blown");
    if (opts.deadlineAt - clockMs(deps) <= 0) return await deadline();
    const ruleDomains = circleThreadRuleDomains(post);
    const run = await runCircleReview({
      callDeepSeek: deps.callDeepSeek,
      apiKey: deps.apiKey,
      domain: post.topicTag,
      extraRuleDomains: ruleDomains.filter((d) => d !== post.topicTag),
      // prompt 裡的帳號都是虛構的：貼文作者、回應者，加上路徑上每一位留言者（預審 P3-3）。
      fictionalNames: circleFictionalNames(
        [post.topicTag, ...ruleDomains],
        replyCastIds(post, claim.authorId, path),
      ),
      texts: [decision.text],
      timeoutMs: remainingTimeout(deps, opts.deadlineAt, 10_000),
      now: deps.now,
    });
    markIfBlown(
      deps,
      stop,
      await recordCircleCall({
        supabase: deps.supabase,
        budgetUsd: deps.costBudgetUsd,
        usage: run.usage,
        calledAt: run.calledAt,
      }),
    );
    if (!run.ok) {
      if (
        run.violations.includes("model_error") &&
        clockMs(deps) >= opts.deadlineAt
      ) {
        return await deadline();
      }
      // 違規清單是審稿模型寫的，可能夾帶使用者寫的字或草稿：只記代碼（12.3）。
      logWarn("practice_circle_reply_review_rejected", {
        violations: circleReviewViolationCodes(run.violations),
      });
      return await release("review_rejected");
    }
  }

  const commit = await commitCircleAiReply(deps.supabase, {
    userId: opts.userId,
    aiReplyId: opts.aiReplyId,
    token: claim.token,
    action: decision.action,
    body: decision.action === "reply" ? decision.text : null,
    // 越界只記她的（足跡是她的記憶，10.1）；路人與城市帳號不記。
    boundary: her && decision.boundary,
    model: DEEPSEEK_MODEL,
  });
  if (commit.kind === "error") {
    // DB 錯誤：不知道寫進去沒有，不 release（租約過期後懶補會看到它的真實狀態）。
    logWarn("practice_circle_reply_commit_error", { error: commit.message });
    return done("commit_error");
  }
  // token 已經不是我的（租約過期被接手）：不 release。
  if (commit.kind === "rejected") return done("commit_rejected");
  return done("committed", decision.action);
}

/**
 * 懶補（7.2）：這一串還在等的 AI 回覆，能認領、預定顯示時刻沒超過 24 小時的，照該出現的
 * 順序最多 2 則，平行生成。讀不到等著的列就這次不補。不丟例外。
 */
export async function fillCircleAiReplies(opts: {
  deps: CircleReplyGenerationDeps;
  userId: string;
  thread: CircleReplyThread;
  deadlineAt: number;
  stop?: CircleReplyStop;
}): Promise<string[]> {
  const { deps, thread } = opts;
  const stop = opts.stop ?? newCircleReplyStop();
  try {
    const pending = await listCirclePendingAiReplies(
      deps.supabase,
      opts.userId,
      [thread.post.postKey],
    );
    if (pending === null) {
      logWarn("practice_circle_reply_pending_unavailable", {});
      return [];
    }
    const oldest = clockMs(deps) - CIRCLE_REPLY_LAZY_FILL_MAX_AGE_MS;
    const due = pending.filter((row) =>
      row.postKey === thread.post.postKey && row.claimable &&
      Date.parse(row.visibleAt) >= oldest
    ).slice(0, CIRCLE_REPLY_LAZY_FILL_MAX);
    return await Promise.all(
      due.map((row) =>
        generateCircleAiReply({
          deps,
          userId: opts.userId,
          aiReplyId: row.id,
          thread,
          deadlineAt: opts.deadlineAt,
          stop,
          source: "lazy",
        })
      ),
    );
  } catch (e) {
    logWarn("practice_circle_reply_fill_unexpected", {
      error: e instanceof Error ? e.message : String(e),
    });
    return [];
  }
}
