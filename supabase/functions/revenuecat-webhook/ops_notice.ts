// RevenueCat webhook 的維運通知文字。純函式，不連網。
//
// 只通知正式環境（environment 是 PRODUCTION）的事件：TestFlight 的沙盒購買每天
// 都有，通知了只會洗版。訊息只帶事件種類、商品代號與金額，不帶 user id。

const NOTICE_LABELS: Record<string, string> = {
  INITIAL_PURCHASE: "💰 新購買",
  RENEWAL: "🔁 續訂",
  BILLING_ISSUE: "⚠️ 扣款失敗",
  PRODUCT_CHANGE: "🔀 更換方案",
};

function cleanToken(value: unknown): string {
  return typeof value === "string"
    ? value.trim().replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 64)
    : "";
}

export function isProductionEvent(event: Record<string, unknown>): boolean {
  return typeof event.environment === "string" &&
    event.environment.trim() === "PRODUCTION";
}

/** 這個事件要不要發到每日頻道；不用發就回 null。 */
export function buildRevenueNotice(input: {
  event: Record<string, unknown>;
  type: string;
  productId: string;
  /** 事件掛在匿名 id 底下：錢收了，但對不到任何帳號。 */
  anonymous?: boolean;
}): string | null {
  if (!isProductionEvent(input.event)) return null;

  let label: string | undefined = Object.hasOwn(NOTICE_LABELS, input.type)
    ? NOTICE_LABELS[input.type]
    : undefined;
  if (input.type === "CANCELLATION") {
    label = cleanToken(input.event.cancel_reason) === "CUSTOMER_SUPPORT"
      ? "↩️ 退款"
      : "🚪 取消續訂（到期前仍有效）";
  }
  if (!label) return null;

  const parts = [`${label}（正式環境）`];
  const product = cleanToken(input.productId);
  if (product) parts.push(`商品 ${product}`);
  const price = input.event.price;
  if (
    (input.type === "INITIAL_PURCHASE" || input.type === "RENEWAL") &&
    typeof price === "number" && Number.isFinite(price)
  ) {
    parts.push(`US$${price.toFixed(2)}`);
  }
  if (input.anonymous) {
    parts.push("⚠️ 掛在匿名 id 底下，沒有對到帳號，方案不會自動生效");
  }
  return parts.join("｜");
}

/** 收入事件寫不進資料庫時的告警。 */
export function buildRevenueWriteFailureAlarm(input: {
  type: string;
  errorCode: string | null;
}): string {
  return [
    "🚨 revenuecat-webhook：收入事件寫入失敗，這筆交易沒有進 revenue_events",
    `事件 ${cleanToken(input.type) || "unknown"}｜錯誤碼 ${
      cleanToken(input.errorCode) || "unknown"
    }`,
    "訂閱狀態照常更新；收入紀錄要到 RevenueCat 後台核對後補。",
  ].join("\n");
}

export const WEBHOOK_AUTH_FAILURE_ALARM =
  "🚨 revenuecat-webhook：收到驗證失敗的請求。如果 RevenueCat 後台同時顯示 webhook 送不進來，代表密鑰對不上，訂閱事件正在漏接。（同類告警 30 分鐘內只發一次）";

export const WEBHOOK_SECRET_MISSING_ALARM =
  "🚨 revenuecat-webhook：REVENUECAT_WEBHOOK_SECRET 沒有設定，所有訂閱事件都被拒收。（同類告警 30 分鐘內只發一次）";
