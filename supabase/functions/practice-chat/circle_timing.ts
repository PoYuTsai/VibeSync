// 生活圈讀取的分段計時（「她們的動態」載入優化規格 v1.1 的 PR-2，第 8.1 節第 4 點）。
//
// - 動態（`practice_circle_feed`）與串詳情（`practice_circle_thread`）每個請求記一行
//   `practice_circle_timing`：各段毫秒、這一頁的筆數、生成結果的代碼與次數、這是 isolate 的第幾個
//   請求（1＝冷啟動後第一個）、伺服器自己產生的請求碼。回應送出後的背景補串完成時另記一行
//   `practice_circle_background_timing`，用同一個請求碼對得起來。
// - 新版讀取（載入優化 PR-3）：兩個純讀取的 mode 也記一行（`feed_read`、`thread_read`）；帶版本的
//   請求多記 `readVersion` 與有沒有帶補查的等待。正式開啟排進背景的生成做完時記一行
//   `practice_circle_background_timing`（帶 `readVersion`），角色補文、生活圈貼文與兩段補串分開記；
//   第一段寫進了新貼文、重讀了這一頁時，另記重讀的毫秒與多了幾串（#219 第 2 項）。
// - 只是旁觀：不改回應，也不改任何讀寫的順序、期限與停止狀態。讀時鐘失敗就不記那一段，寫 log
//   失敗就略過（試著記一行警告），原本工作的結果與例外原封不動（主審第 1 輪 P2-1）。
// - 不記原文、帳號 ID、貼文鍵、網址與權杖：段名與欄位都是這裡固定的字，生成結果只記代碼與次數
//   （不在白名單上的代碼一律記成 `other`）。
// - 平行跑的段各自計時，不能直接相加；`totalMs` 才是整個請求在生活圈裡的時間。isolate 啟動
//   （載入模組）的時間發生在第一個請求進來之前，不在這些數字裡。
// - 首頁載入優化規格 v2 第 4.3 節（載入優化 PR-9）：每一行多記 Edge 執行的區域（`region`，環境變數
//   `SB_REGION`，固定的區域代碼，格式不對就不記）；新版讀取的動態走平行讀取時記 `parallelRead: true`，
//   這時 `threads` 只有讀留言串，串的狀態另記 `threadStates`（跟按讚一起讀）。
import type { CircleGenerationReport } from "./circle_generate.ts";
import { logInfo, logWarn } from "./logger.ts";

/** handler 在進生活圈之前量的（`handler.ts`）。 */
export interface CircleRequestTiming {
  /** 這個 isolate 收到的第幾個請求（1＝冷啟動後第一個）。 */
  isolateRequest: number;
  /** 身分驗證（`auth.getUser`）的毫秒。 */
  authMs: number;
  /** 從收到請求到進生活圈的毫秒（含身分驗證與讀 body）。 */
  preMs: number;
  /**
   * Edge 執行的區域（`SB_REGION`，載入優化 PR-9）：先過 `circleRegionOf`，格式不對或沒設是 null，
   * 不記。
   */
  region?: string | null;
}

/**
 * Edge 的區域代碼（`SB_REGION`，例如 `ap-northeast-1`）：只收小寫英文、數字與連字號、最多 32 字，
 * 其他（含沒設、空字串）回 null，不記進 log。
 */
export function circleRegionOf(value: string | undefined): string | null {
  return typeof value === "string" && /^[a-z0-9-]{1,32}$/.test(value)
    ? value
    : null;
}

/** 記得到的段名：都是這裡固定的字。 */
export type CircleTimingSegment =
  // 動態第一段（平行）：她的貼文、生活圈貼文的補生成、使用者狀態、互動清單，與整段。
  | "herPosts"
  | "postFill"
  | "userState"
  | "interactions"
  | "phase1"
  // 動態之後依序：撈候選、個人化、請求內補串、讀串、組裝、按讚。平行讀取（PR-9）時讀串跟個人化一起讀，
  // 串的狀態（`threadStates`）跟按讚一起讀；純讀取與沒有生成的正式開啟撈候選也跟第一段一起開始。多讀的
  // 那批串整批讀不到、用這一頁的鍵重讀時另記 `threadsRetry`（#227）。
  | "candidates"
  | "personal"
  | "threadFill"
  | "threads"
  | "threadsRetry"
  | "threadStates"
  | "assemble"
  | "likes"
  // 串詳情：找貼文、（請求內補串）、一起讀的串、分支、使用者狀態、方案，與整段。
  | "findPost"
  | "branch"
  | "tier"
  | "reads"
  // 新版讀取排進背景的生成（PR-3）：角色補文、重讀這一頁、第二段補串（生活圈貼文與第一段補串沿用
  // 上面的名字）。
  | "herFill"
  | "reread"
  | "threadFill2";

/** 生成結果：結果代碼 → 次數。 */
export type CircleOutcomeCounts = Record<string, number>;

/** 這個請求的情境；只有這幾個欄位，都不是使用者的內容。 */
export interface CircleTimingNote {
  tab?: "for_you" | "following";
  page?: "first" | "more";
  /** 有沒有篩話題（不記是哪一個）。 */
  topic?: boolean;
  /** 回了幾則貼文（動態）。 */
  items?: number;
  /** 回了幾則看得到的留言（串詳情）。 */
  comments?: number;
  /** 請求內生活圈貼文的補生成結果。 */
  postGen?: CircleOutcomeCounts;
  /** 請求內補串的結果。 */
  threadGen?: CircleOutcomeCounts;
  /** 這個請求的生成有沒有碰到 D27 保險絲。 */
  fuseBlown?: boolean;
  /** 有沒有排背景補串。 */
  background?: boolean;
  /** 有沒有排 AI 回覆的懶補（串詳情）。 */
  replyFill?: boolean;
  /** 新版讀取（PR-3）：帶了 `readVersion: 2`（正式開啟與純讀取）。舊流程沒有這個欄位。 */
  readVersion?: 2;
  /** 回應帶的補查等待（毫秒）；沒帶就沒有這個欄位。 */
  refreshAfterMs?: number;
  /** 新版讀取的動態走了平行讀取（載入優化 PR-9）；依序讀沒有這個欄位。 */
  parallelRead?: true;
}

export interface CircleTimer {
  /** 伺服器自己產生的請求碼（隨機，跟帳號無關）。 */
  readonly rid: string;
  /**
   * 量一段非同步工作：先讀開始時間，再呼叫 `work` 啟動它，量到它結束（丟例外也記）。平行的段在
   * 外層再包一層（`time("phase1", () => Promise.all([...]))`），外層就從建立各項工作之前開始算，
   * 建立工作時的同步耗時也在裡面，所以至少跟裡面每一段一樣長（主審第 1 輪 P2-2）。`work` 在
   * 這次呼叫裡同步啟動，同步丟的例外照原樣同步丟出。同一段量兩次，以後面那次為準。
   */
  time<T>(segment: CircleTimingSegment, work: () => Promise<T>): Promise<T>;
  /** 量一段同步工作；結果與例外原封不動。 */
  timeSync<T>(segment: CircleTimingSegment, work: () => T): T;
  /** 記這個請求的情境；後記的蓋過先記的同名欄位。 */
  note(fields: CircleTimingNote): void;
  /** 從開始到現在的毫秒（整數）；時鐘讀不到時是 null。 */
  elapsedMs(): number | null;
  /** 量好的各段（整數毫秒）。 */
  segments(): Partial<Record<CircleTimingSegment, number>>;
  notes(): CircleTimingNote;
}

/** 請求碼：12 個十六進位字元，只用來對同一個請求的幾行 log。 */
export function newCircleRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function wholeMs(ms: number): number {
  return Math.max(0, Math.round(ms));
}

export function newCircleTimer(opts: {
  /** 毫秒、單調遞增；預設 `performance.now`。 */
  clock?: () => number;
  rid?: string;
} = {}): CircleTimer {
  const clock = opts.clock ?? (() => performance.now());
  /** 讀時鐘；丟例外或讀到的不是有限的數字就當作沒讀到，不往外丟（P2-1）。 */
  const read = (): number | null => {
    try {
      const at = clock();
      return Number.isFinite(at) ? at : null;
    } catch {
      return null;
    }
  };
  const rid = opts.rid ?? newCircleRequestId();
  const startedAt = read();
  const segments: Partial<Record<CircleTimingSegment, number>> = {};
  let notes: CircleTimingNote = {};
  /** 記一段；開始或結束有一邊沒讀到就不記。不丟例外，所以蓋不掉工作的結果或例外。 */
  const record = (segment: CircleTimingSegment, at: number | null) => {
    const end = read();
    if (at !== null && end !== null) segments[segment] = wholeMs(end - at);
  };
  return {
    rid,
    time<T>(
      segment: CircleTimingSegment,
      work: () => Promise<T>,
    ): Promise<T> {
      const at = read();
      let pending: Promise<T>;
      try {
        pending = work();
      } catch (e) {
        record(segment, at);
        throw e;
      }
      // 成功與失敗都接住再原樣交回：工作 reject 時不會多出沒人接的 promise。
      return Promise.resolve(pending).then(
        (value) => {
          record(segment, at);
          return value;
        },
        (error) => {
          record(segment, at);
          throw error;
        },
      );
    },
    timeSync(segment, work) {
      const at = read();
      try {
        return work();
      } finally {
        record(segment, at);
      }
    },
    note(fields) {
      notes = { ...notes, ...fields };
    },
    elapsedMs() {
      const end = read();
      return startedAt !== null && end !== null
        ? wholeMs(end - startedAt)
        : null;
    },
    segments: () => ({ ...segments }),
    notes: () => ({ ...notes }),
  };
}

/**
 * 記得到的生成結果代碼（#208 主審第 1 輪建議改成白名單）：都是 `circle_generate.ts` 固定的字。
 * 爆文的原因來自資料庫函式 `publish_practice_circle_viral_post`，只有 published、
 * already_published、slot_taken 三種。生成那邊新增代碼時要一起加進來，沒加的會記成 `other`。
 */
export const CIRCLE_OUTCOME_CODES: ReadonlySet<string> = new Set([
  // 挑選與認領
  "state_unavailable",
  "deadline",
  "deadline_cleanup_pending",
  "review_cap",
  "review_claim_error",
  "reserve_error",
  "post_cap",
  "thread_cap",
  "unclaimed",
  // 生成、守門、審稿與寫入
  "model_error",
  "invalid_draft",
  "invalid_json",
  "empty_skeleton",
  "too_many_dropped",
  "fuse_blown",
  "review_rejected",
  "commit_rejected",
  "committed",
  "unexpected_error",
  // 爆文
  "viral_published",
  "viral_already_published",
  "viral_slot_taken",
  "viral_unknown",
  "viral_error",
]);

/**
 * 生成結果只留代碼與次數；貼文鍵（`key`）不記。代碼只看冒號前面那段（`invalid_draft:…` 後面的
 * 細節不記），不在白名單上的記成 `other`。不是字串的也記成 `other`，不會在 `split` 丟例外
 * （這在請求的路上算）。
 */
export function circleOutcomeCounts(
  report: CircleGenerationReport | null | undefined,
): CircleOutcomeCounts {
  const counts: CircleOutcomeCounts = {};
  for (const { outcome } of report?.outcomes ?? []) {
    const base = typeof outcome === "string" ? outcome.split(":", 1)[0] : "";
    const code = CIRCLE_OUTCOME_CODES.has(base) ? base : "other";
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

/** 動態與串詳情在 log 裡的名字；兩個純讀取的 mode 是 `feed_read`、`thread_read`（PR-3）。 */
export type CircleTimedMode = "feed" | "thread" | "feed_read" | "thread_read";

type CircleTimingLine =
  | "practice_circle_timing"
  | "practice_circle_background_timing";

/** 計時那一行寫不出來：試著記一行警告（只記是哪一種行），連警告也寫不出來就算了（P2-1）。 */
function timingLogFailed(line: CircleTimingLine): void {
  try {
    logWarn("practice_circle_timing_log_failed", { line });
  } catch {
    // 只是旁觀：寫不出來也不影響回應與背景工作。
  }
}

/**
 * 每個請求的那一行（`practice_circle_timing`），錯誤與提早回的也記。寫不出來就略過，不往外丟
 * （P2-1）；時鐘讀不到時不帶 `totalMs`。
 */
export function logCircleTiming(opts: {
  timer: CircleTimer;
  mode: CircleTimedMode;
  status: number;
  timing?: CircleRequestTiming;
}): void {
  try {
    const { timer, timing } = opts;
    const totalMs = timer.elapsedMs();
    logInfo("practice_circle_timing", {
      rid: timer.rid,
      mode: opts.mode,
      status: opts.status,
      ...(timing
        ? {
          isolateRequest: timing.isolateRequest,
          cold: timing.isolateRequest === 1,
          authMs: wholeMs(timing.authMs),
          preMs: wholeMs(timing.preMs),
          ...(typeof timing.region === "string"
            ? { region: timing.region }
            : {}),
        }
        : {}),
      ...(totalMs !== null ? { totalMs } : {}),
      ms: timer.segments(),
      ...timer.notes(),
    });
  } catch {
    timingLogFailed("practice_circle_timing");
  }
}

/**
 * 背景補串完成時的那一行（`practice_circle_background_timing`）。寫不出來就略過，不往外丟，
 * 也不會變成「補串失敗」（P2-1）；時鐘讀不到時不帶 `totalMs`。
 */
export function logCircleBackgroundTiming(opts: {
  /** 排背景時建的計時器（跟請求同一個請求碼）。 */
  timer: CircleTimer;
  mode: CircleTimedMode;
  /** 交給背景的串數。 */
  targets: number;
  report: CircleGenerationReport;
}): void {
  try {
    const totalMs = opts.timer.elapsedMs();
    logInfo("practice_circle_background_timing", {
      rid: opts.timer.rid,
      mode: opts.mode,
      targets: opts.targets,
      ...(totalMs !== null ? { totalMs } : {}),
      threadGen: circleOutcomeCounts(opts.report),
      fuseBlown: opts.report.fuseBlown,
    });
  } catch {
    timingLogFailed("practice_circle_background_timing");
  }
}

/** 角色補文（`handlePracticeMoments`）的結果：只記狀態碼與筆數。 */
export interface CircleHerFillCounts {
  status: number;
  generated: number;
  pending: number;
}

/**
 * 新版讀取排進背景的生成做完時的那一行（PR-3，同 `practice_circle_background_timing`，多帶
 * `readVersion`）：有做的工作各記一段毫秒與結果。角色補文記狀態碼與筆數，生活圈貼文與兩段補串記
 * 生成結果的代碼與次數。重讀了這一頁時多記 `newTargets`（只是串數）。寫不出來就略過，不往外丟，也不
 * 影響背景工作。
 */
export function logCircleJobTiming(opts: {
  timer: CircleTimer;
  mode: "feed" | "thread";
  /** 交給背景的串數。 */
  targets: number;
  /**
   * 重讀了這一頁時：重讀的這一頁有幾串不在原本那一頁（多半是第一段寫進的新貼文，也可能是別的請求剛寫進的）。
   * 沒重讀、重讀讀不到都不給。
   */
  newTargets?: number;
  /** 沒做的工作不給。 */
  her?: CircleHerFillCounts;
  posts?: CircleGenerationReport;
  threads?: CircleGenerationReport;
  threads2?: CircleGenerationReport;
  fuseBlown: boolean;
}): void {
  try {
    const totalMs = opts.timer.elapsedMs();
    logInfo("practice_circle_background_timing", {
      rid: opts.timer.rid,
      mode: opts.mode,
      readVersion: 2,
      targets: opts.targets,
      ...(opts.newTargets !== undefined ? { newTargets: opts.newTargets } : {}),
      ...(totalMs !== null ? { totalMs } : {}),
      ms: opts.timer.segments(),
      ...(opts.her
        ? {
          herGen: {
            status: opts.her.status,
            generated: opts.her.generated,
            pending: opts.her.pending,
          },
        }
        : {}),
      ...(opts.posts ? { postGen: circleOutcomeCounts(opts.posts) } : {}),
      ...(opts.threads ? { threadGen: circleOutcomeCounts(opts.threads) } : {}),
      ...(opts.threads2
        ? { threadGen2: circleOutcomeCounts(opts.threads2) }
        : {}),
      fuseBlown: opts.fuseBlown,
    });
  } catch {
    timingLogFailed("practice_circle_background_timing");
  }
}
