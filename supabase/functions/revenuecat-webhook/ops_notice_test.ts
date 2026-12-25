import { assertEquals } from "jsr:@std/assert@1";
import {
  buildRevenueNotice,
  buildRevenueWriteFailureAlarm,
  isProductionEvent,
} from "./ops_notice.ts";

const prod = (extra: Record<string, unknown> = {}) => ({
  environment: "PRODUCTION",
  ...extra,
});

Deno.test("只有正式環境的事件會通知；沙盒與沒寫環境的都不通知", () => {
  assertEquals(isProductionEvent({ environment: " PRODUCTION " }), true);
  for (
    const event of [
      { environment: "SANDBOX" },
      {},
      { environment: 1 },
      { environment: "production" },
    ]
  ) {
    assertEquals(
      buildRevenueNotice({
        event,
        type: "INITIAL_PURCHASE",
        productId: "essential_monthly",
      }),
      null,
    );
  }
});

Deno.test("購買與續訂帶商品與金額", () => {
  assertEquals(
    buildRevenueNotice({
      event: prod({ price: 39.99 }),
      type: "INITIAL_PURCHASE",
      productId: "essential_monthly",
    }),
    "💰 新購買（正式環境）｜商品 essential_monthly｜US$39.99",
  );
  assertEquals(
    buildRevenueNotice({
      event: prod({ price: 19.5 }),
      type: "RENEWAL",
      productId: "starter_monthly",
    }),
    "🔁 續訂（正式環境）｜商品 starter_monthly｜US$19.50",
  );
  assertEquals(
    buildRevenueNotice({
      event: prod({ price: "39.99" }),
      type: "RENEWAL",
      productId: "",
    }),
    "🔁 續訂（正式環境）",
  );
});

Deno.test("取消分成退款與關掉自動續訂", () => {
  assertEquals(
    buildRevenueNotice({
      event: prod({ cancel_reason: "CUSTOMER_SUPPORT", price: 39.99 }),
      type: "CANCELLATION",
      productId: "essential_monthly",
    }),
    "↩️ 退款（正式環境）｜商品 essential_monthly",
  );
  assertEquals(
    buildRevenueNotice({
      event: prod({ cancel_reason: "UNSUBSCRIBE" }),
      type: "CANCELLATION",
      productId: "essential_monthly",
    }),
    "🚪 取消續訂（到期前仍有效）（正式環境）｜商品 essential_monthly",
  );
});

Deno.test("扣款失敗、更換方案會通知；其他種類不通知", () => {
  assertEquals(
    buildRevenueNotice({
      event: prod(),
      type: "BILLING_ISSUE",
      productId: "starter_monthly",
    }),
    "⚠️ 扣款失敗（正式環境）｜商品 starter_monthly",
  );
  assertEquals(
    buildRevenueNotice({
      event: prod(),
      type: "PRODUCT_CHANGE",
      productId: "essential_monthly",
    }),
    "🔀 更換方案（正式環境）｜商品 essential_monthly",
  );
  for (const type of ["EXPIRATION", "TRANSFER", "TEST", "toString", ""]) {
    assertEquals(
      buildRevenueNotice({ event: prod(), type, productId: "x" }),
      null,
    );
  }
});

Deno.test("匿名購買會加註；商品代號裡的怪字元被換掉", () => {
  assertEquals(
    buildRevenueNotice({
      event: prod({ price: 39.99 }),
      type: "INITIAL_PURCHASE",
      productId: "essential_monthly @everyone",
      anonymous: true,
    }),
    "💰 新購買（正式環境）｜商品 essential_monthly__everyone｜US$39.99｜⚠️ 掛在匿名 id 底下，沒有對到帳號，方案不會自動生效",
  );
});

Deno.test("寫入失敗的告警只帶事件種類與錯誤碼", () => {
  assertEquals(
    buildRevenueWriteFailureAlarm({ type: "RENEWAL", errorCode: "42501" }),
    [
      "🚨 revenuecat-webhook：收入事件寫入失敗，這筆交易沒有進 revenue_events",
      "事件 RENEWAL｜錯誤碼 42501",
      "訂閱狀態照常更新；收入紀錄要到 RevenueCat 後台核對後補。",
    ].join("\n"),
  );
  assertEquals(
    buildRevenueWriteFailureAlarm({ type: "", errorCode: null }).split("\n")[1],
    "事件 unknown｜錯誤碼 unknown",
  );
});
