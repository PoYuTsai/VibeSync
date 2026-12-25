// 把每日摘要存下來的日帳（ops_daily_snapshots.payload）整理成「今日」頁要顯示的
// 樣子。純函式，不連資料庫。
//
// 規則跟 Discord 的每日摘要一樣：拿不到的數字是 null（畫面顯示「未取得」），
// 絕不當成 0。日帳的格式由 supabase/migrations 的 ops_build_daily_snapshot 決定。

export interface DailySnapshotRow {
  day: string;
  payload: unknown;
  delivered_at: string | null;
}

type Num = number | null;

export interface DailyView {
  day: string;
  delivered: boolean;
  /**
   * 日帳內容讀得出來：是這一天的，而且至少有一個區塊有內容，或有說明哪些區塊
   * 未取得。false 代表這一列壞了，數字不可信。
   */
  readable: boolean;
  /** 當天算不出來的區塊名稱（英文鍵）。 */
  unavailable: string[];
  users: { total: Num; fresh: Num; active: Num };
  paid: {
    total: Num;
    starter: Num;
    essential: Num;
    cancelledNotExpired: Num;
    expiredNotDowngraded: Num;
    notProduction: Num;
    internalAccounts: Num;
  };
  revenue: {
    grossUsd: Num;
    monthToDateUsd: Num;
    purchases: Num;
    renewals: Num;
    cancellations: Num;
    refunds: Num;
    billingIssues: Num;
  };
  webhook: { received: Num; lastReceivedAt: string | null };
  ai: { calls: Num; failed: Num; filtered: Num; costUsd: Num };
  cost: { practiceUsd: Num; circleUsd: Num };
  feedback: { total: Num; negative: Num; circleReports: Num };
  cron: { runs: Num; failed: Num };
}

function section(source: unknown, key: string): Record<string, unknown> | null {
  if (typeof source !== "object" || source === null || Array.isArray(source)) {
    return null;
  }
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function num(source: Record<string, unknown> | null, key: string): Num {
  if (!source) return null;
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 一列日帳整理成畫面用的樣子。payload 壞掉時每個數字都是 null。 */
export function toDailyView(row: DailySnapshotRow): DailyView {
  const payload = row.payload;
  const users = section(payload, "users");
  const subs = section(payload, "subscriptions");
  const revenue = section(payload, "revenue");
  const webhook = section(payload, "webhook");
  const ai = section(payload, "ai");
  const cost = section(payload, "cost");
  const feedback = section(payload, "feedback");
  const cron = section(payload, "cron");
  const rawUnavailable =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).unavailable
      : null;
  const lastReceived = webhook?.last_received_at;
  const payloadDay =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).day
      : null;

  return {
    day: row.day,
    delivered: typeof row.delivered_at === "string",
    // 只有日期、八個區塊全空、也沒說哪些未取得：正常流程寫不出這種內容，當成壞的。
    readable: payloadDay === row.day &&
      ([users, subs, revenue, webhook, ai, cost, feedback, cron].some((part) =>
        part !== null
      ) ||
        (Array.isArray(rawUnavailable) && rawUnavailable.length > 0)),
    unavailable: Array.isArray(rawUnavailable)
      ? rawUnavailable.filter((v): v is string => typeof v === "string")
      : [],
    users: {
      total: num(users, "total"),
      fresh: num(users, "new"),
      active: num(users, "active"),
    },
    paid: {
      total: num(subs, "paid_production"),
      starter: num(subs, "paid_production_starter"),
      essential: num(subs, "paid_production_essential"),
      cancelledNotExpired: num(subs, "cancelled_not_yet_expired"),
      expiredNotDowngraded: num(subs, "paid_tier_but_expired"),
      notProduction: num(subs, "paid_tier_not_production"),
      internalAccounts: num(subs, "paid_tier_test_account"),
    },
    revenue: {
      grossUsd: num(revenue, "gross_usd"),
      monthToDateUsd: num(revenue, "month_to_date_gross_usd"),
      purchases: num(revenue, "purchases"),
      renewals: num(revenue, "renewals"),
      cancellations: num(revenue, "cancellations"),
      refunds: num(revenue, "refunds"),
      billingIssues: num(revenue, "billing_issues"),
    },
    webhook: {
      received: num(webhook, "received"),
      lastReceivedAt: typeof lastReceived === "string" ? lastReceived : null,
    },
    ai: {
      calls: num(ai, "calls"),
      failed: num(ai, "failed"),
      filtered: num(ai, "filtered"),
      costUsd: num(ai, "cost_usd"),
    },
    cost: {
      practiceUsd: num(cost, "practice_usd"),
      circleUsd: num(cost, "circle_usd"),
    },
    feedback: {
      total: num(feedback, "feedback"),
      negative: num(feedback, "feedback_negative"),
      circleReports: num(feedback, "circle_reports"),
    },
    cron: { runs: num(cron, "runs"), failed: num(cron, "failed") },
  };
}

const SECTION_LABELS: Record<string, string> = {
  users: "用戶",
  subscriptions: "訂閱",
  revenue: "收入",
  webhook: "付款通知",
  ai: "AI",
  cost: "花費",
  feedback: "回饋",
  cron: "排程",
};

/** 這一天需要人看一眼的事。沒有就是空陣列。 */
export function dailyWarnings(view: DailyView): string[] {
  const warnings: string[] = [];
  // 整列壞掉時每個數字都是「未取得」，沒有任何一條數字警告會成立；一定要明講，
  // 不能讓畫面顯示成「沒有需要處理的事」。
  if (!view.readable) {
    warnings.push("這一天的日帳內容讀不出來，下面的數字不可信");
  }
  if (view.unavailable.length > 0) {
    const names = view.unavailable.map((key) =>
      Object.hasOwn(SECTION_LABELS, key) ? SECTION_LABELS[key] : key
    );
    warnings.push(`有數字未取得：${names.join("、")}`);
  }
  const positive = (value: Num) => value !== null && value > 0;
  if (positive(view.revenue.refunds)) {
    warnings.push(`退款 ${view.revenue.refunds} 筆`);
  }
  if (positive(view.revenue.billingIssues)) {
    warnings.push(`扣款失敗 ${view.revenue.billingIssues} 筆`);
  }
  if (positive(view.paid.expiredNotDowngraded)) {
    warnings.push(`付費方案過期沒降級 ${view.paid.expiredNotDowngraded} 個帳號`);
  }
  if (positive(view.paid.notProduction)) {
    warnings.push(`付費方案但不是正式購買 ${view.paid.notProduction} 個帳號`);
  }
  if (positive(view.ai.failed)) {
    warnings.push(`AI 失敗 ${view.ai.failed} 次`);
  }
  const anthropic = anthropicEstimateUsd(view);
  if (anthropic !== null && anthropic > ANTHROPIC_DAILY_WARN_USD) {
    warnings.push(
      `Anthropic 估計花費 US$${anthropic.toFixed(2)}，比平常高`,
    );
  }
  if (positive(view.cron.failed)) {
    warnings.push(`排程失敗 ${view.cron.failed} 次`);
  }
  if (positive(view.feedback.negative)) {
    warnings.push(`負評 ${view.feedback.negative} 則`);
  }
  if (positive(view.feedback.circleReports)) {
    warnings.push(`生活圈檢舉 ${view.feedback.circleReports} 則`);
  }
  if (!view.delivered) {
    warnings.push("這一天的摘要沒有送到 Discord");
  }
  return warnings;
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
/** 每日摘要台北 09:00 跑；過了這個鐘點還沒有昨天的日帳才算過期。 */
const DIGEST_EXPECTED_BY_TAIPEI_HOUR = 10;

/**
 * 最新一筆日帳是不是太舊了。排程沒跑的時候，頁面會一直停在舊的那一天、還顯示
 * 「沒有需要處理的事」，所以要另外講。
 *
 * 台北 10 點以後，最新日帳應該是昨天；10 點以前摘要可能還沒跑，前天的也算正常。
 * 回傳要顯示的警告，沒過期回 null。
 */
export function staleSnapshotWarning(
  latestDay: string | null,
  nowMs: number,
): string | null {
  if (!Number.isFinite(nowMs)) return null;
  const taipeiNow = new Date(nowMs + TAIPEI_OFFSET_MS);
  const todayMs = Date.UTC(
    taipeiNow.getUTCFullYear(),
    taipeiNow.getUTCMonth(),
    taipeiNow.getUTCDate(),
  );
  const daysBack = taipeiNow.getUTCHours() >= DIGEST_EXPECTED_BY_TAIPEI_HOUR
    ? 1
    : 2;
  const expected = new Date(todayMs - daysBack * 86_400_000)
    .toISOString()
    .slice(0, 10);
  if (latestDay === null) {
    return "還沒有任何一天的日帳，每日摘要可能沒有在跑";
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(latestDay)) {
    return "最新一筆日帳的日期讀不出來";
  }
  // 日期是 YYYY-MM-DD，字串比大小就是日期先後。
  if (latestDay >= expected) return null;
  return `最新的日帳停在 ${latestDay}，之後的每日摘要沒有產生`;
}

/** 數字或「未取得」。 */
export function showCount(value: Num): string {
  return value === null ? "未取得" : value.toLocaleString("en-US");
}

/** 美元金額或「未取得」。小於 1 分錢但不是 0 的顯示成「<$0.01」。 */
export function showUsd(value: Num): string {
  if (value === null) return "未取得";
  if (value > 0 && value < 0.005) return "<$0.01";
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Anthropic 一天估計花費超過這個數字（美元）就提醒。目前常態約 0.2～0.3。 */
export const ANTHROPIC_DAILY_WARN_USD = 1;

/**
 * Anthropic（Eric 付）當天的估計花費：有逐筆記帳的功能（分析、問教練）加上練習室
 * 那本每日帳。少任何一邊就是 null。鍵盤功能還沒記帳，不在裡面。
 */
export function anthropicEstimateUsd(view: DailyView): Num {
  const logged = view.ai.costUsd;
  const practice = view.cost.practiceUsd;
  if (logged === null || practice === null) return null;
  return logged + practice;
}

/** 今天台北 0 點是什麼時候（ISO）。 */
export function taipeiDayStartIso(nowMs: number): string {
  const shifted = new Date(nowMs + TAIPEI_OFFSET_MS);
  const midnightUtcMs = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  ) - TAIPEI_OFFSET_MS;
  return new Date(midnightUtcMs).toISOString();
}

/** 兩本既有花費帳的合計；少任何一本就是 null（不把缺的那本當 0）。 */
export function totalTrackedCostUsd(view: DailyView): Num {
  const { practiceUsd, circleUsd } = view.cost;
  if (practiceUsd === null || circleUsd === null) return null;
  return practiceUsd + circleUsd;
}
