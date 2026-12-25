import {
  createClient,
  type SupabaseClient,
} from "https://esm.sh/@supabase/supabase-js@2";
import { withOperationalErrorMonitoring } from "../_shared/operational_error_monitor.ts";
import {
  createAlarmCooldown,
  sendOpsNotification,
} from "../_shared/ops_notify.ts";
import { getTierFromProductId } from "./tiers.ts";
import {
  buildRevenueNotice,
  buildRevenueWriteFailureAlarm,
  WEBHOOK_AUTH_FAILURE_ALARM,
  WEBHOOK_SECRET_MISSING_ALARM,
} from "./ops_notice.ts";
import {
  buildSubscriptionProductMetadata,
  resolveSubscriptionUpdateForWebhookEvent,
} from "./subscription_update.ts";
import {
  buildRevenueEventPayload,
  buildWebhookLogPayload,
  DEPLOY_VERSION,
  extractValidUuidList,
  isValidUuid,
  normalizeNumber,
  optionalString,
} from "./payload.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const REVENUE_EVENT_TYPES = new Set([
  "INITIAL_PURCHASE",
  "RENEWAL",
  "CANCELLATION",
  "BILLING_ISSUE",
  "PRODUCT_CHANGE",
]);

// 維運通知：送不出去只留 log，絕不影響 webhook 的回應。逾時壓在 2.5 秒內，
// RevenueCat 等回應的時間遠比這長。
const OPS_NOTIFY_TIMEOUT_MS = 2500;
// 驗證失敗與密鑰沒設是外面任何人都觸發得了的，同類 30 分鐘只發一次。
const allowWebhookAlarm = createAlarmCooldown(30 * 60 * 1000);

async function notifyOps(
  channel: "alarm" | "daily",
  content: string | null,
): Promise<void> {
  if (!content) return;
  const delivered = await sendOpsNotification({
    channel,
    content,
    timeoutMs: OPS_NOTIFY_TIMEOUT_MS,
  });
  if (!delivered) console.warn(`Ops notification not delivered (${channel})`);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function stripBearer(value: string): string {
  return value.trim().replace(/^Bearer\s+/i, "");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeExpirationAt(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return new Date(value).toISOString();
}

function normalizeTimestampMs(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return new Date(value).toISOString();
}

async function recordRevenueEvent(
  supabase: SupabaseClient,
  event: Record<string, unknown>,
  eventType: string,
  userId: string,
  productId: string,
): Promise<
  | { outcome: "skipped" | "inserted" | "duplicate" }
  | { outcome: "failed"; errorCode: string | null }
> {
  if (!REVENUE_EVENT_TYPES.has(eventType) || !productId) {
    return { outcome: "skipped" };
  }

  const eventTimestamp = normalizeTimestampMs(event.event_timestamp_ms) ??
    normalizeTimestampMs(event.purchased_at_ms) ??
    new Date().toISOString();

  const { error } = await supabase.from("revenue_events").insert({
    user_id: userId,
    event_type: eventType,
    product_id: productId,
    price_usd: normalizeNumber(event.price) ?? 0,
    currency: optionalString(event.currency),
    transaction_id: optionalString(event.transaction_id),
    event_timestamp: eventTimestamp,
    revenuecat_event_id: optionalString(event.id),
    raw_payload: buildRevenueEventPayload(event),
  });

  if (!error) {
    return { outcome: "inserted" };
  }

  if (error.code === "23505") {
    console.log(
      `Skipped duplicate revenue event ${
        optionalString(event.id) ?? eventType
      }`,
    );
    return { outcome: "duplicate" };
  }

  console.error("Failed to record revenue event (non-fatal):", error);
  return {
    outcome: "failed",
    errorCode: typeof error.code === "string" ? error.code : null,
  };
}

async function sha256Prefix(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}

Deno.serve(withOperationalErrorMonitoring("revenuecat-webhook", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      name: "revenuecat-webhook",
      version: DEPLOY_VERSION,
    });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  // 收入事件的通知先記在這裡，等這次請求的資料庫寫入全部做完、要回應之前才發。
  // 不能在收入寫入與訂閱更新之間等 Discord：那段等待會讓同一個帳號的下一個事件
  // 先寫完訂閱，這個事件再回頭把較舊的到期日蓋上去（主審第 1 輪 P1）。
  let pendingNotice:
    | { channel: "alarm" | "daily"; content: string | null }
    | null = null;
  const flushPendingNotice = async () => {
    const notice = pendingNotice;
    pendingNotice = null;
    if (notice) await notifyOps(notice.channel, notice.content);
  };

  try {
    const webhookSecret = Deno.env.get("REVENUECAT_WEBHOOK_SECRET");
    if (!webhookSecret) {
      console.error("REVENUECAT_WEBHOOK_SECRET is not configured");
      if (allowWebhookAlarm("secret_missing")) {
        await notifyOps("alarm", WEBHOOK_SECRET_MISSING_ALARM);
      }
      return jsonResponse({ error: "Server misconfigured" }, 500);
    }

    const authHeaderRaw = req.headers.get("Authorization") || "";
    const authHeader = authHeaderRaw.trim();
    const receivedToken = stripBearer(authHeader);
    const expectedToken = stripBearer(webhookSecret);

    if (!receivedToken || receivedToken !== expectedToken) {
      const debug = {
        version: DEPLOY_VERSION,
        hasAuth: authHeader.length > 0,
        startsWithBearer: /^Bearer\s+/i.test(authHeader),
        authHeaderLength: authHeader.length,
        receivedTokenLength: receivedToken.length,
        expectedTokenLength: expectedToken.length,
        receivedTokenHash12: receivedToken
          ? await sha256Prefix(receivedToken)
          : null,
        expectedTokenHash12: expectedToken
          ? await sha256Prefix(expectedToken)
          : null,
      };

      console.error(`Invalid webhook authorization: ${JSON.stringify(debug)}`);
      if (allowWebhookAlarm("auth_failed")) {
        await notifyOps("alarm", WEBHOOK_AUTH_FAILURE_ALARM);
      }
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    if (!isPlainObject(body)) {
      return jsonResponse({ error: "Request body must be a JSON object" }, 400);
    }

    const { event } = body;

    if (!isPlainObject(event)) {
      console.error(
        "No event in body",
        JSON.stringify({
          bodyType: typeof body,
          bodyKeys: body && typeof body === "object" ? Object.keys(body) : null,
        }),
      );
      return jsonResponse({ error: "No event in body" }, 400);
    }

    const type = typeof event.type === "string" ? event.type.trim() : "";
    const app_user_id = typeof event.app_user_id === "string"
      ? event.app_user_id.trim()
      : "";
    const product_id = typeof event.product_id === "string"
      ? event.product_id.trim()
      : "";
    const new_product_id = typeof event.new_product_id === "string"
      ? event.new_product_id.trim()
      : "";
    const expiration_at_ms = event.expiration_at_ms;

    if (!type) {
      return jsonResponse({ error: "Invalid event type" }, 400);
    }

    const effectiveProductId =
      type === "PRODUCT_CHANGE" && typeof new_product_id === "string" &&
        new_product_id
        ? new_product_id
        : product_id;
    const expiresAt = normalizeExpirationAt(expiration_at_ms);

    console.log(
      `Event type: ${type}, User: ${app_user_id}, product_id: ${product_id}, new_product_id: ${new_product_id}`,
    );

    if (!app_user_id) {
      return jsonResponse({ error: "Missing app_user_id" }, 400);
    }

    if (app_user_id.startsWith("$RCAnonymousID")) {
      console.log("Skipping anonymous user event");
      // 匿名 id 的事件不改任何帳號，也不進 revenue_events。正式環境的要讓人知道：
      // 錢收了，卻沒有對到帳號。
      await notifyOps(
        "daily",
        buildRevenueNotice({
          event,
          type,
          productId: effectiveProductId,
          anonymous: true,
        }),
      );
      return jsonResponse({ success: true, message: "Skipped anonymous user" });
    }

    if (!isValidUuid(app_user_id)) {
      console.error(`Invalid app_user_id format: ${app_user_id}`);
      return jsonResponse({ error: "Invalid app_user_id" }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("Supabase env vars are missing");
      return jsonResponse({ error: "Server misconfigured" }, 500);
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);
    const { data: existingUser, error: userLookupError } = await supabase
      .from("users")
      .select("id")
      .eq("id", app_user_id)
      .maybeSingle();

    if (userLookupError) {
      console.error("Failed to verify webhook user:", userLookupError);
      return jsonResponse({ error: "Database error" }, 500);
    }

    if (!existingUser) {
      console.log(`Ignoring RevenueCat event for deleted user ${app_user_id}`);

      const { error: ignoredLogError } = await supabase.from("webhook_logs")
        .insert({
          source: "revenuecat",
          event_type: type,
          user_id: app_user_id,
          payload: buildWebhookLogPayload(event, {
            ignoredReason: "user_not_found",
          }),
          created_at: new Date().toISOString(),
        });

      if (ignoredLogError) {
        console.error("Failed to log ignored webhook:", ignoredLogError);
      }

      return jsonResponse({
        success: true,
        ignored: true,
        reason: "user_not_found",
      });
    }

    const { data: existingSubscription, error: subscriptionLookupError } =
      await supabase
        .from("subscriptions")
        .select("tier, expires_at")
        .eq("user_id", app_user_id)
        .maybeSingle();

    if (subscriptionLookupError) {
      console.error(
        "Failed to verify webhook subscription row:",
        subscriptionLookupError,
      );
      return jsonResponse({ error: "Database error" }, 500);
    }

    let newTier = "free";
    let shouldUpdate = false;
    let subscriptionUpdate: Record<string, unknown> | null = null;
    const nowIso = new Date().toISOString();
    const currentTier = typeof existingSubscription?.tier === "string"
      ? existingSubscription.tier
      : "free";
    const currentExpiresAt =
      typeof existingSubscription?.expires_at === "string"
        ? existingSubscription.expires_at
        : null;

    switch (type) {
      case "INITIAL_PURCHASE":
      case "RENEWAL":
      case "UNCANCELLATION":
      case "SUBSCRIPTION_EXTENDED": {
        const decision = resolveSubscriptionUpdateForWebhookEvent({
          type,
          effectiveProductId,
          currentTier,
          expiresAt,
          nowIso,
          event,
        });
        if (decision.kind === "unsupported_product") {
          console.error(
            `Unsupported product_id for ${type}: "${effectiveProductId}"`,
          );
          return jsonResponse({ error: "Unsupported product_id" }, 400);
        }

        newTier = decision.newTier;
        shouldUpdate = decision.kind === "update";
        subscriptionUpdate = decision.subscriptionUpdate ?? null;
        console.log(`Upgrading user ${app_user_id} to ${newTier}`);
        break;
      }

      case "PRODUCT_CHANGE": {
        const decision = resolveSubscriptionUpdateForWebhookEvent({
          type,
          effectiveProductId,
          currentTier,
          expiresAt,
          nowIso,
          event,
        });
        if (decision.kind === "unsupported_product") {
          console.error(
            `Unsupported product_id for PRODUCT_CHANGE: "${effectiveProductId}"`,
          );
          return jsonResponse({ error: "Unsupported product_id" }, 400);
        }

        newTier = decision.newTier;
        shouldUpdate = decision.kind === "update";
        subscriptionUpdate = decision.subscriptionUpdate ?? null;
        if (shouldUpdate) {
          console.log(
            `Applying PRODUCT_CHANGE upgrade for user ${app_user_id}: ${currentTier} -> ${newTier}`,
          );
        } else {
          console.log(
            `Ignoring PRODUCT_CHANGE downgrade until renewal for user ${app_user_id}: ${currentTier} -> ${newTier}`,
          );
        }
        break;
      }

      case "EXPIRATION":
        {
          const decision = resolveSubscriptionUpdateForWebhookEvent({
            type,
            effectiveProductId,
            currentTier,
            currentExpiresAt,
            expiresAt,
            nowIso,
            event,
          });
          newTier = decision.newTier;
          shouldUpdate = decision.kind === "update";
          subscriptionUpdate = decision.subscriptionUpdate ?? null;
          if (shouldUpdate) {
            console.log(`Downgrading user ${app_user_id} to free`);
          } else {
            console.log(
              `Ignoring stale EXPIRATION for user ${app_user_id}: DB expiry ${currentExpiresAt} is newer than event expiry ${expiresAt}`,
            );
          }
        }
        break;

      case "BILLING_ISSUE": {
        const decision = resolveSubscriptionUpdateForWebhookEvent({
          type,
          effectiveProductId,
          currentTier,
          expiresAt,
          nowIso,
          event,
        });

        newTier = decision.newTier;
        shouldUpdate = decision.kind === "update";
        subscriptionUpdate = decision.subscriptionUpdate ?? null;
        if (!shouldUpdate) {
          console.warn(
            `Ignoring BILLING_ISSUE for user ${app_user_id}: no paid tier in DB or product_id`,
          );
          break;
        }

        console.log(
          `Billing issue for user ${app_user_id}; preserving ${newTier} quota usage until expiration`,
        );
        break;
      }

      case "CANCELLATION": {
        const decision = resolveSubscriptionUpdateForWebhookEvent({
          type,
          effectiveProductId,
          currentTier,
          expiresAt,
          nowIso,
          event,
        });
        newTier = decision.newTier;
        shouldUpdate = decision.kind === "update";
        subscriptionUpdate = decision.subscriptionUpdate ?? null;
        console.log(
          `User ${app_user_id} cancelled, will expire at ${expiration_at_ms}`,
        );
        break;
      }

      case "NON_RENEWING_PURCHASE":
      case "SUBSCRIBER_ALIAS":
        console.log(`Event ${type} logged but no action taken`);
        shouldUpdate = false;
        break;

      case "TRANSFER": {
        const nowIso = new Date().toISOString();
        const transferTier = getTierFromProductId(effectiveProductId) ??
          currentTier;
        const transferredFrom = extractValidUuidList(event.transferred_from);
        const transferredTo = Array.from(
          new Set([
            ...extractValidUuidList(event.transferred_to),
            app_user_id,
          ]),
        );
        const transferredFromOnly = transferredFrom.filter((id) =>
          !transferredTo.includes(id)
        );

        if (transferredTo.length > 0) {
          const { data: existingRows, error: existingRowsError } =
            await supabase
              .from("subscriptions")
              .select("user_id")
              .in("user_id", transferredTo);

          if (existingRowsError) {
            console.error(
              "Failed to load transfer recipients:",
              existingRowsError,
            );
            return jsonResponse({ error: "Database error" }, 500);
          }

          const existingUserIds = new Set(
            (existingRows ?? [])
              .map((row) => typeof row.user_id === "string" ? row.user_id : "")
              .filter((userId) => userId.length > 0),
          );
          const missingUserIds = transferredTo.filter((userId) =>
            !existingUserIds.has(userId)
          );

          const { error: updateRecipientsError } = await supabase
            .from("subscriptions")
            .update({
              tier: transferTier,
              status: "active",
              expires_at: expiresAt,
              ...buildSubscriptionProductMetadata(effectiveProductId, event),
            })
            .in("user_id", transferredTo);

          if (updateRecipientsError) {
            console.error(
              "Failed to update transfer recipients:",
              updateRecipientsError,
            );
            return jsonResponse({ error: "Database error" }, 500);
          }

          if (missingUserIds.length > 0) {
            const inserts = missingUserIds.map((userId) => ({
              user_id: userId,
              tier: transferTier,
              status: "active",
              expires_at: expiresAt,
              ...buildSubscriptionProductMetadata(effectiveProductId, event),
              monthly_messages_used: 0,
              daily_messages_used: 0,
              daily_reset_at: nowIso,
              monthly_reset_at: nowIso,
              started_at: nowIso,
            }));

            const { error: insertRecipientsError } = await supabase
              .from("subscriptions")
              .insert(inserts);

            if (insertRecipientsError) {
              console.error(
                "Failed to insert transfer recipients:",
                insertRecipientsError,
              );
              return jsonResponse({ error: "Database error" }, 500);
            }
          }
        }

        if (transferredFromOnly.length > 0) {
          const { error: downgradeError } = await supabase
            .from("subscriptions")
            .update({
              tier: "free",
              status: "expired",
              expires_at: expiresAt ?? nowIso,
              ...buildSubscriptionProductMetadata(effectiveProductId, event),
              monthly_messages_used: 0,
              daily_messages_used: 0,
              monthly_reset_at: nowIso,
              daily_reset_at: nowIso,
            })
            .in("user_id", transferredFromOnly);

          if (downgradeError) {
            console.error(
              "Failed to downgrade transfer source users:",
              downgradeError,
            );
            return jsonResponse({ error: "Database error" }, 500);
          }
        }

        console.log(
          `Processed transfer: tier=${transferTier}, to=${
            transferredTo.join(",")
          }, from=${transferredFromOnly.join(",")}`,
        );
        shouldUpdate = false;
        break;
      }

      default:
        console.log(`Unknown event type: ${type}`);
        shouldUpdate = false;
        break;
    }

    const revenueRecord = await recordRevenueEvent(
      supabase,
      event,
      type,
      app_user_id,
      effectiveProductId,
    );
    // 只在第一次寫進去時通知：RevenueCat 重送同一個事件會是 duplicate，不重複通知。
    // 這裡只記下來，不等 Discord；每一條回應路徑（含訂閱更新失敗）在回應前才發，
    // 所以更新失敗、靠重送才成功的事件也通知得到。
    if (revenueRecord.outcome === "inserted") {
      pendingNotice = {
        channel: "daily",
        content: buildRevenueNotice({
          event,
          type,
          productId: effectiveProductId,
        }),
      };
    } else if (revenueRecord.outcome === "failed") {
      pendingNotice = {
        channel: "alarm",
        content: buildRevenueWriteFailureAlarm({
          type,
          errorCode: revenueRecord.errorCode,
        }),
      };
    }

    if (shouldUpdate) {
      // The pre-read stale-EXPIRATION guard (see EXPIRATION case) is not enough
      // on its own: a RENEWAL can commit a newer expiry between our read and
      // this write. Re-check expires_at atomically at write time so a stale
      // EXPIRATION can never clobber a concurrently-renewed paid period. Only
      // rows whose stored expiry is null/absent or <= this event's expiry are
      // downgraded; a newer expiry means the row already reflects a live renewal.
      const isExpiration = type === "EXPIRATION";

      let updateQuery = supabase
        .from("subscriptions")
        .update(subscriptionUpdate ?? { tier: newTier })
        .eq("user_id", app_user_id);
      if (isExpiration) {
        if (expiresAt) {
          updateQuery = updateQuery.or(
            `expires_at.is.null,expires_at.lte.${expiresAt}`,
          );
        } else {
          // Malformed EXPIRATION with no authoritative expiry: we cannot prove
          // it supersedes any live period, so only downgrade a row that has no
          // active expiry recorded. Never clobber a non-null (paid) expiry.
          updateQuery = updateQuery.is("expires_at", null);
        }
      }

      const { data: updatedRows, error: updateError } = await updateQuery
        .select("user_id")
        .limit(1);

      if (updateError) {
        console.error("Failed to update subscription:", updateError);
        await flushPendingNotice();
        return jsonResponse({ error: "Database error" }, 500);
      }

      if (!updatedRows || updatedRows.length === 0) {
        if (isExpiration) {
          // No row matched: either the user has no subscription row (nothing to
          // expire) or a newer paid period now guards it. Never insert a fresh
          // free/expired row here — that would fabricate state and zero usage.
          console.log(
            `Skipped EXPIRATION write for user ${app_user_id}: no stale paid row matched (expiry guard)`,
          );
        } else {
          const { error: insertError } = await supabase
            .from("subscriptions")
            .insert({
              user_id: app_user_id,
              ...(subscriptionUpdate ?? { tier: newTier }),
              monthly_messages_used: 0,
              daily_messages_used: 0,
              daily_reset_at: nowIso,
              monthly_reset_at: nowIso,
              started_at: nowIso,
            });

          if (insertError) {
            console.error("Failed to insert subscription:", insertError);
            await flushPendingNotice();
            return jsonResponse({ error: "Database error" }, 500);
          }

          console.log(`Inserted subscription record for user ${app_user_id}`);
        }
      }

      console.log(
        `Successfully updated user ${app_user_id} to tier: ${newTier}`,
      );
    }

    const { error: logError } = await supabase.from("webhook_logs").insert({
      source: "revenuecat",
      event_type: type,
      user_id: app_user_id,
      payload: buildWebhookLogPayload(event, {
        processedTier: shouldUpdate ? newTier : undefined,
      }),
      created_at: new Date().toISOString(),
    });

    if (logError) {
      console.log("Failed to log webhook event (non-fatal):", logError);
    }

    await flushPendingNotice();
    return jsonResponse({
      success: true,
      event_type: type,
      user_id: app_user_id,
      new_tier: shouldUpdate ? newTier : undefined,
    });
  } catch (error) {
    console.error("Webhook error:", error);
    await flushPendingNotice();
    return jsonResponse({ error: (error as Error).message }, 500);
  }
}));
