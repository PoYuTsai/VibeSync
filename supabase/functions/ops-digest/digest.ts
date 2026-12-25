// 維運每日摘要的純邏輯：哪一天、誰能呼叫、摘要長什麼樣、整個請求怎麼走。
// 不讀環境變數、不連網；外部依賴都從參數進來，index.ts 只負責接線。

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 最多回補多久以前的日帳（ai_logs 只留 30 天，再早的數字本來就不完整）。 */
const MAX_BACKFILL_DAYS = 35;
/** 呼叫密鑰的最短長度；比這短就當成沒設定。 */
const MIN_SECRET_LENGTH = 24;

function taipeiDateString(ms: number): string {
  return new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 決定要算哪一天（台北日）。沒指定就是昨天。
 * 指定的日期必須是真實日期、不晚於昨天（今天還沒過完）、不早於回補上限。
 */
export function resolveDigestDay(
  now: Date,
  requested?: unknown,
): { ok: true; day: string } | { ok: false; error: string } {
  const yesterday = taipeiDateString(now.getTime() - DAY_MS);
  if (requested === undefined || requested === null) {
    return { ok: true, day: yesterday };
  }
  if (typeof requested !== "string" || !ISO_DATE.test(requested)) {
    return { ok: false, error: "invalid_day" };
  }
  const parsed = new Date(`${requested}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== requested
  ) {
    return { ok: false, error: "invalid_day" };
  }
  if (requested > yesterday) return { ok: false, error: "day_not_finished" };
  const oldest = taipeiDateString(
    now.getTime() - MAX_BACKFILL_DAYS * DAY_MS,
  );
  if (requested < oldest) return { ok: false, error: "day_too_old" };
  return { ok: true, day: requested };
}

/** 密鑰比對：長度不夠視為沒設定；比對時間不隨內容變。 */
export function isAuthorizedDigestCall(
  provided: string | null,
  expected: string | undefined,
): "ok" | "unauthorized" | "misconfigured" {
  const secret = expected?.trim() ?? "";
  if (secret.length < MIN_SECRET_LENGTH) return "misconfigured";
  const a = new TextEncoder().encode(provided?.trim() ?? "");
  const b = new TextEncoder().encode(secret);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i += 1) {
    diff |= (a[i % Math.max(a.length, 1)] ?? 0) ^ b[i];
  }
  return diff === 0 ? "ok" : "unauthorized";
}

type Section = Record<string, unknown> | null | undefined;

function num(section: Section, key: string): number | null {
  const value = section?.[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** 數字照原樣顯示；拿不到就寫「未取得」，絕不寫成 0。 */
function count(section: Section, key: string): string {
  const value = num(section, key);
  return value === null ? "未取得" : String(value);
}

function usd(section: Section, key: string): string {
  const value = num(section, key);
  return value === null ? "未取得" : `US$${value.toFixed(2)}`;
}

function isSection(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function section(snapshot: Record<string, unknown>, key: string): Section {
  const value = snapshot[key];
  return isSection(value) ? value : null;
}

function formatLastWebhook(webhook: Section, windowEnd: unknown): string {
  const last = webhook?.last_received_at;
  if (typeof last !== "string") return "從未收到";
  const lastMs = Date.parse(last);
  const endMs = typeof windowEnd === "string" ? Date.parse(windowEnd) : NaN;
  if (Number.isNaN(lastMs)) return "未取得";
  const label = new Date(lastMs + TAIPEI_OFFSET_MS).toISOString()
    .slice(5, 16).replace("-", "/").replace("T", " ");
  if (Number.isNaN(endMs)) return label;
  const days = Math.max(0, Math.floor((endMs - lastMs) / DAY_MS));
  return days === 0 ? label : `${label}（${days} 天前）`;
}

const SECTION_LABELS: Record<string, string> = {
  users: "用戶",
  subscriptions: "訂閱",
  revenue: "收入",
  webhook: "Webhook",
  ai: "AI",
  cost: "花費",
  feedback: "回饋",
  cron: "排程",
};

/** DeepSeek 帳戶餘額（發摘要當下查的，不存進日帳）。 */
export interface DeepseekBalance {
  /** 帳戶還能不能用（餘額夠不夠呼叫）。 */
  available: boolean;
  balances: Array<{ currency: string; total: number }>;
}

export interface DigestExtras {
  /** undefined＝這次沒有查；null＝查了但沒查到。 */
  deepseek?: DeepseekBalance | null;
}

/** 餘額低於這個數就提醒儲值。用量很小（一個月不到 1 美元），留幾個月的量。 */
const DEEPSEEK_LOW_BALANCE: Record<string, number> = { USD: 3, CNY: 20 };

/** 把 DeepSeek 的餘額回應整理成我們要的樣子；格式不對回 null。 */
export function parseDeepseekBalance(body: unknown): DeepseekBalance | null {
  if (!isSection(body) || typeof body.is_available !== "boolean") return null;
  const infos = Array.isArray(body.balance_infos) ? body.balance_infos : null;
  // 明講「不能用」比金額重要：清單缺了也要把停用狀態帶出去。
  if (!infos) {
    return body.is_available ? null : { available: false, balances: [] };
  }
  const balances: DeepseekBalance["balances"] = [];
  for (const info of infos) {
    if (!isSection(info)) continue;
    const currency = typeof info.currency === "string"
      ? info.currency.trim().toUpperCase()
      : "";
    const total = num(info, "total_balance");
    if (!/^[A-Z]{3}$/.test(currency) || total === null) continue;
    balances.push({ currency, total });
  }
  return { available: body.is_available, balances };
}

const DEEPSEEK_LABEL = "【DeepSeek 餘額・發送時查詢】";

function formatDeepseekBalance(
  balance: DeepseekBalance | null | undefined,
): string | null {
  if (balance === undefined) return null;
  if (balance === null) return `${DEEPSEEK_LABEL}未取得`;
  const shown = balance.balances.length > 0
    ? balance.balances.map((b) => `${b.currency} ${b.total.toFixed(2)}`).join(
      "、",
    )
    : "金額未取得";
  if (!balance.available) {
    return `${DEEPSEEK_LABEL}🚨 ${shown}｜帳戶目前不能呼叫，生活圈會停，請儲值`;
  }
  // 可以用但讀不到金額：不知道就說不知道，不叫人儲值。
  if (balance.balances.length === 0) return `${DEEPSEEK_LABEL}未取得`;
  // 只拿有設門檻的幣別判斷；全部都低於門檻才提醒（有一個幣別還夠就還能用）。
  const known = balance.balances.filter((b) =>
    Object.hasOwn(DEEPSEEK_LOW_BALANCE, b.currency)
  );
  const low = known.length > 0 &&
    known.every((b) => b.total < DEEPSEEK_LOW_BALANCE[b.currency]) &&
    // 沒設門檻的幣別有錢的話，不確定夠不夠，不提醒。
    balance.balances.every((b) =>
      Object.hasOwn(DEEPSEEK_LOW_BALANCE, b.currency) || b.total <= 0
    );
  return low
    ? `${DEEPSEEK_LABEL}⚠️ ${shown}｜快用完了，請儲值`
    : `${DEEPSEEK_LABEL}${shown}`;
}

/**
 * 過期會讓 App 或網站直接停擺的東西。日期是手動查來的（Eric 2026-12-26），
 * 續約之後要回來改這裡。
 */
export const EXPIRY_ITEMS: ReadonlyArray<{ label: string; date: string }> = [
  { label: "Apple 開發者年費", date: "2027-03-01" },
  { label: "簽章憑證（Distribution）", date: "2027-03-06" },
  { label: "網域 vibesyncai.app", date: "2027-03-12" },
];

const EXPIRY_REMIND_DAYS = 30;

/** 摘要是隔天早上發的，所以「今天」是日帳那一天的隔天。30 天內才出現。 */
export function formatExpiryReminders(
  snapshotDay: string,
  items: ReadonlyArray<{ label: string; date: string }> = EXPIRY_ITEMS,
): string[] {
  const dayMs = Date.parse(`${snapshotDay}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDay) || Number.isNaN(dayMs)) {
    return [];
  }
  const todayMs = dayMs + 86_400_000;
  const lines: string[] = [];
  for (const item of items) {
    const dueMs = Date.parse(`${item.date}T00:00:00Z`);
    if (Number.isNaN(dueMs)) continue;
    const left = Math.round((dueMs - todayMs) / 86_400_000);
    if (left > EXPIRY_REMIND_DAYS) continue;
    lines.push(
      left < 0
        ? `🚨 ${item.label}已在 ${item.date} 過期，請立刻處理`
        : left === 0
        ? `🚨 ${item.label}今天到期（${item.date}）`
        : `⏰ ${item.label} ${item.date} 到期，還有 ${left} 天`,
    );
  }
  return lines;
}

/** 把日帳變成一則 Discord 訊息。只有數字與固定文字，沒有任何逐筆資料。 */
export function formatDigest(
  snapshot: Record<string, unknown>,
  extras?: DigestExtras,
): string {
  const day = typeof snapshot.day === "string" ? snapshot.day : "未知日期";
  const users = section(snapshot, "users");
  const subs = section(snapshot, "subscriptions");
  const revenue = section(snapshot, "revenue");
  const webhook = section(snapshot, "webhook");
  const ai = section(snapshot, "ai");
  const cost = section(snapshot, "cost");
  const feedback = section(snapshot, "feedback");
  const cron = section(snapshot, "cron");

  const lines: string[] = [`📊 VibeSync 每日摘要｜${day}（台北）`, ""];

  lines.push(
    users
      ? `【用戶】總數 ${count(users, "total")}｜新註冊 ${
        count(users, "new")
      }｜有使用 ${count(users, "active")}`
      : "【用戶】未取得",
  );

  if (subs) {
    lines.push(
      `【訂閱】付費 ${count(subs, "paid_production")} 人（Starter ${
        count(subs, "paid_production_starter")
      }、Essential ${
        count(subs, "paid_production_essential")
      }）｜已取消未到期 ${count(subs, "cancelled_not_yet_expired")}`,
    );
    const oddities: string[] = [];
    if ((num(subs, "paid_tier_but_expired") ?? 0) > 0) {
      oddities.push(`過期沒降級 ${count(subs, "paid_tier_but_expired")}`);
    }
    if ((num(subs, "paid_tier_not_production") ?? 0) > 0) {
      oddities.push(`非正式環境 ${count(subs, "paid_tier_not_production")}`);
    }
    if (oddities.length > 0) {
      lines.push(`　⚠️ 方案是付費但不算付費用戶：${oddities.join("｜")}`);
    }
    // 內部測試帳號掛付費方案是刻意的，只說明、不當警告。
    if ((num(subs, "paid_tier_test_account") ?? 0) > 0) {
      lines.push(
        `　另有內部測試帳號 ${
          count(subs, "paid_tier_test_account")
        } 個掛付費方案（不算付費用戶）`,
      );
    }
  } else {
    lines.push("【訂閱】未取得");
  }

  if (revenue) {
    lines.push(
      `【收入・正式環境】購買 ${count(revenue, "purchases")}｜續訂 ${
        count(revenue, "renewals")
      }｜取消 ${count(revenue, "cancellations")}（其中退款 ${
        count(revenue, "refunds")
      }）｜扣款失敗 ${count(revenue, "billing_issues")}`,
      `　當日 ${usd(revenue, "gross_usd")}｜本月累計 ${
        usd(revenue, "month_to_date_gross_usd")
      }｜沙盒事件 ${count(revenue, "sandbox_events")}`,
    );
  } else {
    lines.push("【收入・正式環境】未取得");
  }

  lines.push(
    webhook
      ? `【Webhook】當日 ${count(webhook, "received")} 筆｜最後一筆 ${
        formatLastWebhook(webhook, snapshot.window_end)
      }`
      : "【Webhook】未取得",
  );

  if (ai) {
    const failed = num(ai, "failed") ?? 0;
    lines.push(
      `【AI】呼叫 ${count(ai, "calls")} 次｜${failed > 0 ? "⚠️ " : ""}失敗 ${
        count(ai, "failed")
      }`,
    );
  } else {
    lines.push("【AI】未取得");
  }

  // 估計花費，照付錢的帳戶分兩行：Anthropic（Eric 儲值）與 DeepSeek（生活圈）。
  // 少任何一本帳就寫未取得，不把缺的當成 0 加進去。
  // 先各自進位到分再相加，畫面上三個數字才對得起來。
  const cents = (value: number | null) =>
    value === null ? null : Math.round(value * 100);
  const analyzeCents = cents(num(ai, "cost_usd"));
  const practiceCents = cents(num(cost, "practice_usd"));
  const anthropicUsd = analyzeCents === null || practiceCents === null
    ? null
    : (analyzeCents + practiceCents) / 100;
  lines.push(
    `【當日估計花費・僅供參考】Anthropic ${
      anthropicUsd === null ? "未取得" : `US$${anthropicUsd.toFixed(2)}`
    }（分析與問教練 ${usd(ai, "cost_usd")}＋練習室 ${
      usd(cost, "practice_usd")
    }）｜DeepSeek 生活圈 ${usd(cost, "circle_usd")}`,
    "　未計入：鍵盤、生圖；實際金額以兩家的帳單為準",
  );
  const balanceLine = formatDeepseekBalance(extras?.deepseek);
  if (balanceLine) lines.push(balanceLine);

  lines.push(
    feedback
      ? `【回饋】${count(feedback, "feedback")} 則（負評 ${
        count(feedback, "feedback_negative")
      }）｜檢舉 ${count(feedback, "circle_reports")}`
      : "【回饋】未取得",
  );

  if (cron) {
    const failed = num(cron, "failed") ?? 0;
    lines.push(
      `【排程】${count(cron, "runs")} 次｜${failed > 0 ? "⚠️ " : ""}失敗 ${
        count(cron, "failed")
      }`,
    );
  } else {
    lines.push("【排程】未取得");
  }

  const unavailable = Array.isArray(snapshot.unavailable)
    ? snapshot.unavailable.filter((v): v is string => typeof v === "string")
    : [];
  if (unavailable.length > 0) {
    lines.push(
      "",
      `⚠️ 未取得的區塊：${
        unavailable.map((key) => SECTION_LABELS[key] ?? key).join("、")
      }`,
    );
  }

  const expiry = formatExpiryReminders(day);
  if (expiry.length > 0) lines.push("", "【到期提醒】", ...expiry);

  return lines.join("\n");
}

/** index.ts 接到資料庫與 Discord 的那一層；測試用假的。 */
export interface StoredSnapshot {
  payload: Record<string, unknown>;
  delivered: boolean;
}

export interface DigestStore {
  /** 讀那一天已存的日帳。沒有那一列回 null；查詢失敗丟例外。 */
  loadSnapshot(day: string): Promise<StoredSnapshot | null>;
  /** 算出那一天的日帳（只讀）。 */
  buildSnapshot(day: string): Promise<Record<string, unknown>>;
  /** 那一天還沒有日帳才寫入；已經有就什麼都不改。 */
  insertSnapshotIfAbsent(
    day: string,
    payload: Record<string, unknown>,
  ): Promise<void>;
  markDelivered(day: string): Promise<void>;
}

export interface DigestDeps {
  secret: string | undefined;
  now: () => Date;
  store: DigestStore;
  notify: (content: string) => Promise<boolean>;
  /** 查 DeepSeek 餘額；沒接就不顯示那一行。查不到回 null，不可以拋。 */
  deepseekBalance?: () => Promise<DeepseekBalance | null>;
}

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 每日摘要的整個請求。
 *
 * 回應只有成功與否、哪一天、哪些區塊未取得，沒有任何數字：呼叫端（GitHub 排程）
 * 只需要知道要不要告警。
 *
 * 狀態碼給排程判斷用：200＝這一天的摘要已經在 Discord 上；其餘都算失敗，
 * 排程會改走它自己的管道告警。重複呼叫同一天不會重發（除非帶 force）。
 *
 * 日帳只寫一次：某一天存下來之後，重試與 force 重發都是把存好的那一份再發一次，
 * 不重算、不覆寫。來源資料之後會變少（刪帳號會刪收入事件、ai_logs 只留 30 天），
 * 重算會把當天存下的數字蓋成比較小的（主審第 1 輪 P2）。
 *
 * 密鑰沒設定回 401 而不是 5xx：這支函式不驗 JWT，任何人都打得到；5xx 會讓監控
 * 每一次都送一筆到 Sentry，等於讓外人灌爆告警額度（主審第 1 輪 P2）。排程收到
 * 非 200 一樣會告警。
 */
export async function handleDigestRequest(
  request: Request,
  deps: DigestDeps,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  const auth = isAuthorizedDigestCall(
    request.headers.get("x-ops-digest-secret"),
    deps.secret,
  );
  if (auth === "misconfigured") {
    return json({ ok: false, error: "not_configured" }, 401);
  }
  if (auth === "unauthorized") {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let body: unknown = {};
  const raw = await request.text();
  if (raw.trim().length > 0) {
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ ok: false, error: "invalid_json" }, 400);
    }
  }
  if (!isSection(body)) {
    return json({ ok: false, error: "invalid_body" }, 400);
  }

  const resolved = resolveDigestDay(deps.now(), body.day);
  if (!resolved.ok) return json({ ok: false, error: resolved.error }, 400);
  const day = resolved.day;
  const force = body.force === true;

  try {
    let stored = await deps.store.loadSnapshot(day);
    if (stored?.delivered && !force) {
      return json(
        { ok: true, day, delivered: true, alreadyDelivered: true },
        200,
      );
    }

    if (!stored) {
      const built = await deps.store.buildSnapshot(day);
      await deps.store.insertSnapshotIfAbsent(day, built);
      // 讀回存進去的那一份再發：同時有兩個呼叫時，兩邊發的是同一份數字。
      stored = await deps.store.loadSnapshot(day);
      if (!stored) throw new Error("snapshot_missing_after_insert");
    }
    const snapshot = stored.payload;
    // 存著的內容不是這一天的就不發、也不記已送出：寧可讓排程告警，也不把別天或
    // 空的內容當成這一天的摘要（主審第 2 輪殘餘風險 1）。
    if (snapshot.day !== day) throw new Error("stored_snapshot_day_mismatch");

    // 餘額是發送當下的狀態，不屬於那一天的日帳；查不到不影響摘要發送。
    let deepseek: DeepseekBalance | null | undefined;
    if (deps.deepseekBalance) {
      try {
        deepseek = await deps.deepseekBalance();
      } catch {
        deepseek = null;
      }
    }
    const delivered = await deps.notify(formatDigest(snapshot, { deepseek }));
    if (!delivered) {
      // 日帳已經存好，只是沒送到；下次呼叫會把存好的那一份重送。
      return json({ ok: false, day, error: "discord_delivery_failed" }, 502);
    }
    await deps.store.markDelivered(day);

    const unavailable = Array.isArray(snapshot.unavailable)
      ? snapshot.unavailable.filter((v): v is string => typeof v === "string")
      : [];
    return json({ ok: true, day, delivered: true, unavailable }, 200);
  } catch (error) {
    // 不把資料庫錯誤內容回給呼叫端；細節只留在函式的 log。
    console.error(
      "[ops-digest] snapshot_failed",
      error instanceof Error ? error.message : "unknown",
    );
    return json({ ok: false, day, error: "snapshot_failed" }, 500);
  }
}
