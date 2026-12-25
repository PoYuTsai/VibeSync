// RevenueCat 訂閱層級對帳：client 期望層級高於 DB、或額度不足時，向
// RevenueCat 查詢實際訂閱並向上修正 DB tier（只升不降；essential 不再查）。
//
// Refresher 是工廠：一次請求內共用 candidates 與身分，呼叫端以 readState
// 提供當下的 sub/effectiveTier 視圖，applied 時經 applyRefreshedSub 回寫
// （持久化失敗仍回 applied，但 telemetry 標 persisted:false——歷史行為）。

import { isPlainObject } from "../_shared/quota.ts";
import {
  getErrorMessage,
  logError,
  logInfo,
  logWarn,
  summarizeUser,
} from "./logger.ts";
import {
  finalizeTierSyncRefreshStatus,
  normalizeSubscriptionTier,
  type SubscriptionTier,
  subscriptionTierRank,
  type TierSyncRefreshStatus,
} from "./tier_sync_contract.ts";

export function tierFromProductId(productId: unknown): SubscriptionTier {
  if (typeof productId !== "string") return "free";
  const normalized = productId.trim().toLowerCase();
  if (normalized.includes("essential")) return "essential";
  if (normalized.includes("starter")) return "starter";
  return "free";
}

export function highestTier(
  tiers: Iterable<SubscriptionTier>,
): SubscriptionTier {
  const all = Array.from(tiers);
  if (all.includes("essential")) return "essential";
  if (all.includes("starter")) return "starter";
  return "free";
}

function parseRevenueCatDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isActiveAt(expiresDate: unknown): boolean {
  const parsed = parseRevenueCatDate(expiresDate);
  if (parsed == null) return true;
  return parsed.getTime() > Date.now();
}

export function collectTiersFromRevenueCatPayload(
  subscriber: Record<string, unknown>,
): SubscriptionTier {
  const activeTiers: SubscriptionTier[] = [];

  const entitlements = isPlainObject(subscriber.entitlements)
    ? subscriber.entitlements
    : {};
  for (const value of Object.values(entitlements)) {
    if (!isPlainObject(value)) continue;
    if (!isActiveAt(value.expires_date)) continue;
    activeTiers.push(tierFromProductId(value.product_identifier));
  }

  const subscriptions = isPlainObject(subscriber.subscriptions)
    ? subscriber.subscriptions
    : {};
  for (const [productId, value] of Object.entries(subscriptions)) {
    if (!isPlainObject(value)) continue;
    if (!isActiveAt(value.expires_date)) continue;
    activeTiers.push(tierFromProductId(productId));
  }

  return highestTier(activeTiers);
}

export function collectLatestExpirationFromRevenueCatPayload(
  subscriber: Record<string, unknown>,
): string | null {
  let latestTimestamp: number | null = null;
  let latestIso: string | null = null;

  const considerExpiration = (rawValue: unknown) => {
    const parsed = parseRevenueCatDate(rawValue);
    if (parsed == null) return;
    const timestamp = parsed.getTime();
    if (latestTimestamp == null || timestamp > latestTimestamp) {
      latestTimestamp = timestamp;
      latestIso = parsed.toISOString();
    }
  };

  const entitlements = isPlainObject(subscriber.entitlements)
    ? subscriber.entitlements
    : {};
  for (const value of Object.values(entitlements)) {
    if (!isPlainObject(value)) continue;
    if (!isActiveAt(value.expires_date)) continue;
    considerExpiration(value.expires_date);
  }

  const subscriptions = isPlainObject(subscriber.subscriptions)
    ? subscriber.subscriptions
    : {};
  for (const value of Object.values(subscriptions)) {
    if (!isPlainObject(value)) continue;
    if (!isActiveAt(value.expires_date)) continue;
    considerExpiration(value.expires_date);
  }

  return latestIso;
}

// RevenueCat 在登入前於裝置上產生的匿名 id（"$RCAnonymousID:<uuid>"）：
// 猜不到，也只存在產生它的那支手機上。
function isAnonymousRevenueCatAppUserId(value: string): boolean {
  return value.startsWith("$RCAnonymousID");
}

/// 補查訂閱時要問 RevenueCat 的 id：自己的帳號一定查；App 傳來的 id 只有匿名
/// id 才收，其餘丟掉。
///
/// 補查到的方案會寫回「當前帳號」的 subscriptions。App 傳來的 id 如果照單全收，
/// 傳一個付費用戶的 Supabase user id 就能把對方的方案併到自己身上。用真實帳號
/// 買的方案，RevenueCat 的別名機制本來就會讓它在查自己帳號時出現。
///
/// 順序維持「App 給的匿名 id 在前、自己的帳號在後」：下面的補查迴圈查到第一個
/// 比現在高的方案就寫回並結束，丟例外也整個結束，所以順序會影響結果。合法用戶
/// 要跟改之前一模一樣，就不能動順序。
///
/// 收哪些 id 的規則跟 `sync-subscription/revenuecat_identity.ts` 一致（兩支函式
/// 各自打包部署，所以各留一份；`revenuecat_reconciliation_test.ts` 逐例比對）。
export function buildRevenueCatUserIdCandidates(input: {
  revenueCatAppUserId: string;
  userId: string;
}): string[] {
  const hint = typeof input.revenueCatAppUserId === "string"
    ? input.revenueCatAppUserId.trim()
    : "";
  const candidates = hint.length > 0 && isAnonymousRevenueCatAppUserId(hint)
    ? [hint, input.userId]
    : [input.userId];
  return Array.from(new Set(candidates));
}

export interface RevenueCatRefresherDeps {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  apiKey: string | undefined;
  userId: string;
  revenueCatAppUserId: string;
  expectedTier: SubscriptionTier;
  candidates: string[];
  /// 呼叫當下的訂閱視圖（一次請求內 sub 會被多次改寫）。
  // deno-lint-ignore no-explicit-any
  readState: () => { sub: any; effectiveTier: string };
  /// applied 時回寫新 sub；呼叫端負責重算 effectiveTier 與日/月上限。
  // deno-lint-ignore no-explicit-any
  applyRefreshedSub: (nextSub: any) => void;
}

export function createRevenueCatTierRefresher(
  deps: RevenueCatRefresherDeps,
): (reason: string) => Promise<TierSyncRefreshStatus> {
  const {
    supabase,
    apiKey,
    userId,
    revenueCatAppUserId,
    expectedTier,
    candidates,
  } = deps;
  return async (reason: string): Promise<TierSyncRefreshStatus> => {
    const state = deps.readState();
    if (!apiKey) {
      logError("subscription_revenuecat_refresh_unconfigured", {
        user: summarizeUser(userId),
        reason,
        expectedTier,
        effectiveTier: state.effectiveTier,
        currentTier: normalizeSubscriptionTier(state.sub?.tier),
        revenueCatHintPresent: revenueCatAppUserId.length > 0,
        revenueCatUserIdCandidateCount: candidates.length,
      });
      return "not_configured";
    }

    const previousTier = normalizeSubscriptionTier(state.sub?.tier);
    if (previousTier === "essential") {
      return "not_paid";
    }

    try {
      let unavailable = false;
      let sawValidSubscriber = false;
      for (const revenueCatUserId of candidates) {
        const revenueCatResponse = await fetch(
          `https://api.revenuecat.com/v1/subscribers/${
            encodeURIComponent(revenueCatUserId)
          }`,
          {
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
          },
        );

        if (!revenueCatResponse.ok) {
          const detail = await revenueCatResponse.text().catch(() => "");
          logWarn("subscription_revenuecat_refresh_failed", {
            user: summarizeUser(userId),
            revenueCatUser: summarizeUser(revenueCatUserId),
            reason,
            previousTier,
            status: revenueCatResponse.status,
            detail,
          });
          unavailable = true;
          continue;
        }

        const revenueCatPayload = await revenueCatResponse.json().catch(() =>
          null
        );
        if (
          !isPlainObject(revenueCatPayload) ||
          !isPlainObject(revenueCatPayload.subscriber)
        ) {
          logWarn("subscription_revenuecat_refresh_invalid_payload", {
            user: summarizeUser(userId),
            revenueCatUser: summarizeUser(revenueCatUserId),
            reason,
            previousTier,
          });
          unavailable = true;
          continue;
        }

        const subscriber = revenueCatPayload.subscriber;
        sawValidSubscriber = true;
        const refreshedTier = collectTiersFromRevenueCatPayload(subscriber);
        if (
          subscriptionTierRank(refreshedTier) <=
            subscriptionTierRank(previousTier)
        ) {
          continue;
        }

        const refreshedExpiresAt = collectLatestExpirationFromRevenueCatPayload(
          subscriber,
        );
        const updatePayload: Record<string, unknown> = {
          tier: refreshedTier,
          status: "active",
        };
        if (refreshedExpiresAt) {
          updatePayload.expires_at = refreshedExpiresAt;
        }

        const { data: refreshedSub, error: refreshedError } = await supabase
          .from("subscriptions")
          .update(updatePayload)
          .eq("user_id", userId)
          .select(
            "tier, monthly_messages_used, daily_messages_used, daily_reset_at, monthly_reset_at",
          )
          .maybeSingle();

        deps.applyRefreshedSub(
          refreshedSub ?? { ...state.sub, tier: refreshedTier },
        );

        if (refreshedError) {
          logError("subscription_revenuecat_refresh_persist_failed", {
            user: summarizeUser(userId),
            revenueCatUser: summarizeUser(revenueCatUserId),
            reason,
            previousTier,
            refreshedTier,
            error: refreshedError.message,
          });
        }

        logInfo("subscription_revenuecat_refresh_applied", {
          user: summarizeUser(userId),
          revenueCatUser: summarizeUser(revenueCatUserId),
          reason,
          previousTier,
          refreshedTier,
          persisted: !refreshedError,
        });
        return "applied";
      }

      return finalizeTierSyncRefreshStatus({
        sawValidSubscriber,
        sawUnavailableCandidate: unavailable,
      });
    } catch (error) {
      logWarn("subscription_revenuecat_refresh_exception", {
        user: summarizeUser(userId),
        reason,
        previousTier,
        error: getErrorMessage(error),
      });
      return "unavailable";
    }
  };
}
