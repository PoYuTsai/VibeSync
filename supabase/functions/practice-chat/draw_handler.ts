// practice-chat draw_profile handler（自包含、可用 mock supabase client 測 RPC 行為）。
//
// 與 chat/debrief 完全隔離：不碰 practice_chat_sessions ledger、不需要 DEEPSEEK_API_KEY、
// 不呼叫 DeepSeek。流程：DB row lock 內 reset/讀訂閱 → 算 tier 額度/限額 →
// 查全歷史已抽 profile（永久去重；池抽滿降級回本窗排除）→ server 選候選 →
// 呼叫 claim_practice_profile_draw RPC（原子扣費 +
// idempotent）→ 映射 402/409/429/200（409＝能加抽但這次沒帶使用者同意；429 另含
// practice_draw_used_up＝今天的翻牌都用完了）。
//
// 回傳 { body, status }（不碰 HTTP/CORS）由 index.ts 包成 Response，藉此：
//   1. 避免與 index.ts 循環 import。
//   2. 整個 handler 可用 mock client 單元測試（無需起 HTTP / 真 Supabase）。
//
// 為何 self-contained 讀訂閱（而非沿用 index.ts 的 sub）：保持 chat/debrief 路徑 byte-
// for-byte 不動（純加法 dispatch），且讓 RPC 鎖內讀到 reset 後的權威計數。

import {
  buildQuotaExceededPayload,
  normalizeTier,
  resolveLimits,
  type SubscriptionRow,
  TEST_EMAILS,
} from "../_shared/quota.ts";
import {
  drawAllowanceForTier,
  drawExtraPolicyForTier,
  PRACTICE_DRAW_RPC_EXTRA_COST_FALLBACK,
  type PracticeDrawExtraPolicy,
  taipeiNoonResetWindow,
} from "./draw_decision.ts";
import {
  getPracticeGirlProfile,
  hasEligibleDrawCandidate,
  type PracticeGirlProfile,
  selectPracticeDrawProfile,
} from "./practice_persona.ts";
import type { PracticeDrawRequest } from "./validate.ts";
import { logError, logWarn, summarizeUser } from "./logger.ts";

// 撞號（同窗同 profile）時換一張重抽的上限。理論上不會用到（每窗抽數 << catalog 總數）。
const MAX_DRAW_SELECT_ATTEMPTS = 3;

// ── 最小 supabase client 介面（真 client 結構上即滿足；test 注入 mock）──────────
type Row = Record<string, unknown>;
export interface PostgrestResult<T> {
  data: T | null;
  error: { message: string } | null;
}
export interface DrawFilterBuilder extends PromiseLike<PostgrestResult<Row[]>> {
  eq(column: string, value: unknown): DrawFilterBuilder;
  maybeSingle(): PromiseLike<PostgrestResult<Row>>;
}
export interface DrawSupabaseClient {
  from(table: string): {
    select(columns: string): DrawFilterBuilder;
    update(values: Row): DrawFilterBuilder;
  };
  rpc(fn: string, params: Row): PromiseLike<PostgrestResult<unknown>>;
}

// claim_practice_profile_draw RPC 回傳（jsonb）形狀。
interface DrawReceipt {
  profile_id: string;
  cost_messages: number;
  free_allowance: number;
  free_used: number;
  free_remaining: number;
  daily_messages_used: number;
  monthly_messages_used: number;
  /** 本窗已扣費加抽幾次（20261103160000 起每條回傳路徑都帶）。 */
  paid_extra_used?: number;
  idempotent_replay?: boolean;
}

export interface DrawHandlerArgs {
  supabase: DrawSupabaseClient;
  userId: string;
  userEmail: string | null;
  request: PracticeDrawRequest;
  now: Date;
}

export interface DrawHandlerResult {
  body: unknown;
  status: number;
}

function preparedSubscriptionFromRpc(value: unknown): SubscriptionRow | null {
  const row = Array.isArray(value) ? value[0] : value;
  if (typeof row !== "object" || row === null || Array.isArray(row)) {
    return null;
  }
  const data = row as Record<string, unknown>;
  const tier = data.tier;
  const monthlyUsed = data.monthly_messages_used;
  const dailyUsed = data.daily_messages_used;
  const dailyResetAt = data.daily_reset_at;
  const monthlyResetAt = data.monthly_reset_at;
  if (
    (typeof tier !== "string" && tier !== null) ||
    typeof monthlyUsed !== "number" ||
    !Number.isInteger(monthlyUsed) ||
    monthlyUsed < 0 ||
    typeof dailyUsed !== "number" ||
    !Number.isInteger(dailyUsed) ||
    dailyUsed < 0 ||
    (typeof dailyResetAt !== "string" && dailyResetAt !== null) ||
    (typeof monthlyResetAt !== "string" && monthlyResetAt !== null)
  ) {
    return null;
  }
  return {
    tier,
    monthly_messages_used: monthlyUsed,
    daily_messages_used: dailyUsed,
    daily_reset_at: dailyResetAt,
    monthly_reset_at: monthlyResetAt,
  };
}

export async function handleDrawProfile(
  args: DrawHandlerArgs,
): Promise<DrawHandlerResult> {
  const { supabase, userId, userEmail, request, now } = args;

  // ── 1. DB row lock 內 reset 並讀權威訂閱計數 ───────────────────────────
  const { data: preparedSubData, error: subError } = await supabase.rpc(
    "prepare_practice_subscription_usage",
    { p_user_id: userId },
  );
  if (subError) {
    logWarn("practice_draw_sub_fetch_error", {
      user: summarizeUser(userId),
      error: subError.message,
    });
    if (subError.message.includes("PRACTICE_SUBSCRIPTION_NOT_FOUND")) {
      return { body: { error: "No subscription found" }, status: 403 };
    }
    return { body: { error: "subscription_fetch_failed" }, status: 500 };
  }
  const sub = preparedSubscriptionFromRpc(preparedSubData);
  if (!sub) {
    logWarn("practice_draw_sub_fetch_error", {
      user: summarizeUser(userId),
      error: "invalid prepare_practice_subscription_usage response",
    });
    return { body: { error: "subscription_fetch_failed" }, status: 500 };
  }

  // ── 2. tier → 免費額度 / 是否可付費額外 / 限額 / 測試帳號 / reset window ─────
  const tier = normalizeTier(sub.tier);
  const accountIsTest = TEST_EMAILS.includes(userEmail ?? "");
  const limits = resolveLimits(tier);
  // 起步贈抽的判定與消耗全在 claim RPC 交易內（20260802120000，Codex P1 審修：
  // Edge 先讀後傳會在跨窗邊界雙花）。這裡只傳純 tier 額度；回應的 free_allowance
  // 以 RPC receipt 為準（含贈抽）。
  const freeAllowance = drawAllowanceForTier(tier);
  // 加抽規則（抽卡額度改版第二刀：只有 Essential，每窗 1 次、每次 20 則）。
  const extraPolicy = drawExtraPolicyForTier(tier);
  const window = taipeiNoonResetWindow(now);

  // ── 3. 查已抽 profiles：全歷史（永久去重）＋本窗（池抽滿降級用）──────────
  // 表是 per-user 抽卡事件（每窗抽數個位數），全撈無效能疑慮。reset_window_start_at
  // 以 Date 解析比對，不做字串比對（PostgREST timestamptz 格式與 toISOString 不同）。
  const { data: drawnRows, error: drawnError } = await supabase
    .from("practice_profile_draw_events")
    .select("profile_id, reset_window_start_at, cost_messages")
    .eq("user_id", userId);
  if (drawnError) {
    logWarn("practice_draw_events_fetch_error", {
      user: summarizeUser(userId),
      error: drawnError.message,
    });
    return { body: { error: "draw_failed" }, status: 500 };
  }
  const windowStartMs = new Date(window.resetWindowStartAt).getTime();
  const permanentExcluded = new Set<string>();
  const windowExcluded = new Set<string>();
  // 本窗已扣費加抽幾次（cost > 0 的事件）：沒帶同意時分辨「先問」與「用完」。
  let paidUsedInWindow = 0;
  for (const r of drawnRows ?? []) {
    const id = String(r.profile_id);
    permanentExcluded.add(id);
    if (new Date(String(r.reset_window_start_at)).getTime() === windowStartMs) {
      windowExcluded.add(id);
      if (Number(r.cost_messages) > 0) paidUsedInWindow++;
    }
  }

  // ── SR 限定翻牌券（訂閱一次性權益）：獨立於每日額度的旁路 ────────────────
  // 不佔免費額度、不扣一般 quota、不驗當下 tier（授權在 DB 券列，退訂不回收）。
  // 券消耗與事件寫入在 claim_practice_sr_ticket_draw 交易內原子完成。
  if (request.srTicket === true) {
    return await handleSrTicketDraw({
      supabase,
      userId,
      request,
      window,
      tier,
      sub,
      limits,
      permanentExcluded,
      windowExcluded,
    });
  }

  // 永久去重把切池抽滿 → 降級回現行「當日視窗排除」（允許跨窗重複收藏過的角色），
  // 絕不讓抽卡因無候選而失敗。降級與否都用同一個 excluded 集合走選牌＋撞號重抽。
  let excluded = permanentExcluded;
  let dedupFallbackUsed = false;
  if (
    !hasEligibleDrawCandidate({
      currentProfileId: request.currentProfileId,
      excludedProfileIds: permanentExcluded,
      catalogSize: request.catalogSize,
    })
  ) {
    logWarn("practice_draw_dedup_fallback", {
      user: summarizeUser(userId),
      drawnCount: permanentExcluded.size,
    });
    dedupFallbackUsed = true;
    excluded = windowExcluded;
  }

  // 方案有沒有扣額度加抽，跟「這一次能不能扣」分開（抽卡額度改版 D12，2026-11-03）：
  // 扣額度一定要使用者在 App 的扣額度確認窗按下確認（請求帶 confirmPaidExtra）。沒帶
  // 就不讓 RPC 扣，免費用完時 RPC 回 upgrade，下面轉成 409 請 App 先問——以前 App 有
  // 路徑會不問就送出、伺服器直接扣。圖鑑集滿（池抽滿降級）不開放付費加抽（D5：
  // 20 則換一張重複的人不划算），免費翻牌照舊可以抽重複。
  const tierAllowsPaidExtra = extraPolicy !== null && !dedupFallbackUsed;
  // 同意要綁價格（預審 P2-2、主審第 1 輪 P1）：App 帶確認窗上寫的價格，跟現價不同就當
  // 沒同意——免費用完時下面轉成 409 附新價格，App 重問。舊 App 只帶同意、沒帶價格：不知道
  // 它的確認窗寫幾則（第一刀寫 5 則），一律不准新的加抽，回 429 請他更新 App。同一個
  // requestId 的回放在 RPC 裡先於扣費判斷，照舊拿得回已經扣過的那一張。
  const legacyConsent = request.confirmPaidExtra === true &&
    request.confirmPaidExtraCost === undefined;
  const allowPaidExtra = tierAllowsPaidExtra &&
    request.confirmPaidExtra === true &&
    request.confirmPaidExtraCost === extraPolicy?.costMessages;

  // ── 4. 選候選 + 呼叫 RPC（撞號重抽，最多 3 次）─────────────────────────
  // catalogSize（client 宣告的 catalog 人數）只影響「新抽」的候選切池，刻意不進
  // 冪等識別：RPC 以 (user, requestId) 去重，replay 一律回 ledger 上原本抽到的
  // profile_id（下方 getPracticeGirlProfile 反查全 catalog），與本地候選無關。
  // 因此部署邊界上舊 client 的 in-flight retry（同 requestId、無 catalogSize）
  // 仍命中原 receipt，不會因新欄位缺席而失效或換人。
  for (let attempt = 0; attempt < MAX_DRAW_SELECT_ATTEMPTS; attempt++) {
    const candidate = selectPracticeDrawProfile({
      currentProfileId: request.currentProfileId,
      excludedProfileIds: excluded,
      seed:
        `${userId}:${request.requestId}:${window.resetWindowStartAt}:${attempt}`,
      catalogSize: request.catalogSize,
    });
    // 集滿不開放付費加抽（D5）的競態：圖鑑只差一張、另一台裝置同時翻走那一張，撞號重抽會
    // 退到收藏過的角色。這一抽不准扣額度：還有免費次數就照舊免費抽重複，沒有就回用完
    // （第二刀預審 P3-5）。
    const duplicateRetry = !dedupFallbackUsed &&
      permanentExcluded.has(candidate.profileId);

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "claim_practice_profile_draw",
      {
        p_user_id: userId,
        p_request_id: request.requestId,
        p_profile_id: candidate.profileId,
        p_reset_window_start_at: window.resetWindowStartAt,
        p_tier: tier,
        p_free_allowance: freeAllowance,
        p_extra_cost: extraPolicy?.costMessages ??
          PRACTICE_DRAW_RPC_EXTRA_COST_FALLBACK,
        p_allow_paid_extra: allowPaidExtra && !duplicateRetry,
        p_daily_limit: limits.daily,
        p_monthly_limit: limits.monthly,
        p_charge_quota: !accountIsTest,
        p_extra_limit: extraPolicy?.perWindow ?? null,
      },
    );

    if (rpcError) {
      const msg = rpcError.message ?? "";
      if (msg.includes("PRACTICE_DRAW_PROFILE_CONFLICT")) {
        excluded.add(candidate.profileId); // 換一張重抽
        continue;
      }
      return mapDrawRpcError(msg, {
        tier,
        freeAllowance,
        extraPolicy,
        dedupFallbackUsed: dedupFallbackUsed || duplicateRetry,
        paidUsedInWindow,
        legacyConsent,
        sub,
        limits,
        nextResetAt: window.nextResetAt,
        userId,
      });
    }

    const receipt = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | DrawReceipt
      | null;
    if (!receipt || typeof receipt.profile_id !== "string") {
      logError("practice_draw_empty_receipt", { user: summarizeUser(userId) });
      return { body: { error: "draw_failed" }, status: 500 };
    }

    // 正常的新卡不得出現在全歷史排除集合，也不得等於目前角色。唯二合法例外：
    // 1) 同 requestId 的冪等 replay；2) 池滿後明確走 dedup fallback，允許跨窗重複。
    // RPC 已原子完成時只做 telemetry，不得把成功改成 500、讓 client 重試再生風險。
    const idempotentReplay = receipt.idempotent_replay === true;
    const historicalDuplicate = permanentExcluded.has(receipt.profile_id);
    const currentProfileDuplicate =
      request.currentProfileId === receipt.profile_id;
    if (
      !idempotentReplay &&
      ((historicalDuplicate && !dedupFallbackUsed) || currentProfileDuplicate)
    ) {
      logWarn("practice_draw_unexpected_duplicate", {
        user: summarizeUser(userId),
        profileId: receipt.profile_id,
        historicalDuplicate,
        currentProfileDuplicate,
        dedupFallbackUsed,
        drawnCount: permanentExcluded.size,
        catalogSize: request.catalogSize ?? "legacy",
      });
    }

    // idempotent replay 時 RPC 回的是「原本抽到的」profile_id；一律以它反查同一位，
    // 不可用本地重選的 candidate（否則 replay 會回到別人）。
    const girl = getPracticeGirlProfile(receipt.profile_id) ?? candidate;
    return {
      body: buildDrawResponseBody(
        girl,
        receipt,
        window.nextResetAt,
        limits,
        extraPolicy,
        tierAllowsPaidExtra,
        receipt.paid_extra_used ?? paidUsedInWindow,
      ),
      status: 200,
    };
  }

  // 連續撞號耗盡（理論上不可達）。
  logError("practice_draw_profile_conflict_exhausted", {
    user: summarizeUser(userId),
  });
  return { body: { error: "draw_failed" }, status: 500 };
}

/** 唯讀翻牌額度狀態（圖鑑額度列 v2）。不 reset、不鎖列、不寫任何東西：
 * tier 讀 subscriptions 現值（無列＝normalizeTier→free）；窗用與 claim 呼叫
 * 同一個 taipeiNoonResetWindow（全系統窗實作單一份）；本窗 free_used 由唯讀
 * RPC get_practice_draw_status 在 SQL 數（謂詞與 claim 同語意，含未消耗
 * 起步贈抽 +1）。任何失敗回 500，client 端 fail-quiet 隱藏額度列。 */
export async function handleDrawStatus(args: {
  supabase: DrawSupabaseClient;
  userId: string;
  now: Date;
}): Promise<DrawHandlerResult> {
  const { supabase, userId, now } = args;

  const { data: subRow, error: subError } = await supabase
    .from("subscriptions")
    .select("tier")
    .eq("user_id", userId)
    .maybeSingle();
  if (subError) {
    logWarn("practice_draw_status_sub_error", {
      user: summarizeUser(userId),
      error: subError.message,
    });
    return { body: { error: "draw_status_failed" }, status: 500 };
  }
  if (!subRow) {
    // claim 同語意 fail-closed：無訂閱列時真 draw 必 403（NO_SUBSCRIPTION），
    // status 不得憑贈抽顯示「還能抽」（Codex 雙審 blocking 1）。
    return { body: { error: "No subscription found" }, status: 403 };
  }
  const tier = normalizeTier(
    typeof subRow.tier === "string" ? subRow.tier : null,
  );
  const window = taipeiNoonResetWindow(now);
  const extraPolicy = drawExtraPolicyForTier(tier);

  // 能加抽的方案：本窗已扣費加抽幾次（cost > 0 的事件），算今天還能加抽幾次（第二刀）。
  // 窗用 Date 比對（同 handleDrawProfile）。不能加抽的方案不查，一律 0。
  let paidUsedInWindow = 0;
  if (extraPolicy !== null) {
    // 只撈本窗（預審 P3-6：整個撈會撞 PostgREST 一次最多回的列數，重度使用者的本窗紀錄
    // 可能被截掉）；下面照舊用 Date 比對當保險。
    const { data: eventRows, error: eventError } = await supabase
      .from("practice_profile_draw_events")
      .select("cost_messages, reset_window_start_at")
      .eq("user_id", userId)
      .eq("reset_window_start_at", window.resetWindowStartAt);
    if (eventError) {
      logWarn("practice_draw_status_events_error", {
        user: summarizeUser(userId),
        error: eventError.message,
      });
      return { body: { error: "draw_status_failed" }, status: 500 };
    }
    const windowStartMs = new Date(window.resetWindowStartAt).getTime();
    for (const r of eventRows ?? []) {
      if (
        Number(r.cost_messages) > 0 &&
        new Date(String(r.reset_window_start_at)).getTime() === windowStartMs
      ) {
        paidUsedInWindow++;
      }
    }
  }

  const { data: rpcData, error: rpcError } = await supabase.rpc(
    "get_practice_draw_status",
    {
      p_user_id: userId,
      p_reset_window_start_at: window.resetWindowStartAt,
      p_free_allowance: drawAllowanceForTier(tier),
    },
  );
  if (rpcError) {
    logWarn("practice_draw_status_rpc_error", {
      user: summarizeUser(userId),
      error: rpcError.message,
    });
    return { body: { error: "draw_status_failed" }, status: 500 };
  }
  const row = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
    | Record<string, unknown>
    | null;
  const allowance = row?.free_allowance;
  const used = row?.free_used;
  const remaining = row?.free_remaining;
  if (
    typeof allowance !== "number" || typeof used !== "number" ||
    typeof remaining !== "number"
  ) {
    logError("practice_draw_status_malformed", { user: summarizeUser(userId) });
    return { body: { error: "draw_status_failed" }, status: 500 };
  }
  return {
    status: 200,
    body: {
      draw: {
        freeAllowance: allowance,
        freeUsed: used,
        freeRemaining: remaining,
        // 加抽價與今天還能加抽幾次（D13、第二刀）：App 重開後也知道免費用完時是扣額度
        // 確認窗、用完提示還是付費頁。
        extraCostMessages: extraCostForPayload(extraPolicy),
        extraRemaining: extraRemainingForPayload(extraPolicy, paidUsedInWindow),
        nextResetAt: window.nextResetAt,
      },
    },
  };
}

/** 唯讀角色圖鑑：這個帳號翻到過誰。`practice_profile_draw_events` 是抽卡鏈路
 * 的權威紀錄，圖鑑直接讀它——client 不再自己存一份（裝置本機那份跨帳號、
 * 刪帳號清不掉 RAM 快取，必然跟 server 對不上）。無訂閱列不擋：圖鑑是唯讀
 * 收藏頁，沒有計費語意，空清單就是空圖鑑。失敗回 500 讓 client 顯示重試。 */
export async function handlePracticeCollection(args: {
  supabase: DrawSupabaseClient;
  userId: string;
}): Promise<DrawHandlerResult> {
  const { supabase, userId } = args;
  const { data, error } = await supabase
    .from("practice_profile_draw_events")
    .select("profile_id")
    .eq("user_id", userId);
  if (error) {
    logWarn("practice_collection_fetch_error", {
      user: summarizeUser(userId),
      error: error.message,
    });
    return { body: { error: "practice_collection_failed" }, status: 500 };
  }
  const profileIds = [
    ...new Set(
      (data ?? [])
        .map((row) => row.profile_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ].sort();
  return { status: 200, body: { profileIds } };
}

/** SR 限定翻牌券抽（訂閱一次性權益）。與每日額度完全隔離：不佔免費額度、
 * 不扣一般 quota；券的存在與消耗由 claim_practice_sr_ticket_draw 交易內原子
 * 判定（無券/已用 → 409）。選牌鎖 SR 層；SR 全收藏 → 降級回當日視窗排除
 * （允許跨窗重複），比照一般抽的 dedup fallback，絕不因無候選而失敗。 */
async function handleSrTicketDraw(args: {
  supabase: DrawSupabaseClient;
  userId: string;
  request: PracticeDrawRequest;
  window: { resetWindowStartAt: string; nextResetAt: string };
  tier: string;
  sub: SubscriptionRow;
  limits: { monthly: number; daily: number };
  permanentExcluded: Set<string>;
  windowExcluded: Set<string>;
}): Promise<DrawHandlerResult> {
  const { supabase, userId, request, window, tier, sub, limits } = args;

  let excluded = args.permanentExcluded;
  if (
    !hasEligibleDrawCandidate({
      currentProfileId: request.currentProfileId,
      excludedProfileIds: args.permanentExcluded,
      catalogSize: request.catalogSize,
      rarityFilter: "sr",
    })
  ) {
    logWarn("practice_sr_ticket_dedup_fallback", {
      user: summarizeUser(userId),
      drawnCount: args.permanentExcluded.size,
    });
    excluded = args.windowExcluded;
  }

  for (let attempt = 0; attempt < MAX_DRAW_SELECT_ATTEMPTS; attempt++) {
    const candidate = selectPracticeDrawProfile({
      currentProfileId: request.currentProfileId,
      excludedProfileIds: excluded,
      seed:
        `${userId}:${request.requestId}:${window.resetWindowStartAt}:${attempt}`,
      catalogSize: request.catalogSize,
      rarityFilter: "sr",
    });

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "claim_practice_sr_ticket_draw",
      {
        p_user_id: userId,
        p_request_id: request.requestId,
        p_profile_id: candidate.profileId,
        p_reset_window_start_at: window.resetWindowStartAt,
        p_tier: tier,
      },
    );

    if (rpcError) {
      const msg = rpcError.message ?? "";
      if (msg.includes("PRACTICE_DRAW_PROFILE_CONFLICT")) {
        excluded.add(candidate.profileId); // 換一張重抽
        continue;
      }
      if (msg.includes("PRACTICE_SR_TICKET_NOT_AVAILABLE")) {
        return { status: 409, body: { error: "sr_ticket_not_available" } };
      }
      logWarn("practice_sr_ticket_rpc_error", {
        user: summarizeUser(userId),
        message: msg,
      });
      return { body: { error: "draw_failed" }, status: 500 };
    }

    const receipt = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { profile_id?: unknown; idempotent_replay?: unknown }
      | null;
    if (!receipt || typeof receipt.profile_id !== "string") {
      logError("practice_sr_ticket_empty_receipt", {
        user: summarizeUser(userId),
      });
      return { body: { error: "draw_failed" }, status: 500 };
    }

    // replay 一律以 ledger 上的 profile_id 反查同一位（不可用本地重選 candidate）。
    const girl = getPracticeGirlProfile(receipt.profile_id) ?? candidate;
    return {
      status: 200,
      body: {
        profile: {
          profileId: girl.profileId,
          nameId: girl.nameId,
          professionId: girl.professionId,
          photoId: girl.photoId,
          personaId: girl.personaId,
        },
        draw: {
          costMessages: 0,
          srTicket: true,
          // 券抽不動每日免費額度。以下三欄僅為 payload 形狀相容（tier 靜態值，
          // 非本窗即時計數）：client 券路徑不得拿來覆寫每日翻牌 UI 狀態。
          freeAllowance: drawAllowanceForTier(tier),
          freeUsed: 0,
          freeRemaining: 0,
          extraCostMessages: 0,
          nextResetAt: window.nextResetAt,
        },
        usage: {
          monthlyUsed: sub.monthly_messages_used,
          monthlyLimit: limits.monthly,
          dailyUsed: sub.daily_messages_used,
          dailyLimit: limits.daily,
        },
      },
    };
  }

  // 連續撞號耗盡（理論上不可達）。
  logError("practice_sr_ticket_conflict_exhausted", {
    user: summarizeUser(userId),
  });
  return { body: { error: "draw_failed" }, status: 500 };
}

/**
 * 付費額外抽但一般額度不夠（429）時給使用者看的話（Onboarding 第 2 步，2026-10-27）。
 * 這時今天的免費翻牌已經用完，講翻牌什麼時候恢復（台北中午 12 點換窗，見
 * draw_decision.ts）；不沿用一般額度那句——那句講早上 8 點與「升級方案可取得更多
 * 分析與教練額度」，Essential 還會被叫去升級。Starter 可以再升級；Essential 只講
 * 恢復時間。App 的 quota_copy.dart practiceDrawUsedUpMessage 講同一句。
 */
export function drawQuotaExceededMessage(tier: string): string {
  return normalizeTier(tier) === "essential"
    ? "今天的翻牌用完了，每天中午 12 點恢復。"
    : "今天的翻牌用完了，每天中午 12 點恢復；也可以升級。";
}

function mapDrawRpcError(
  message: string,
  ctx: {
    tier: string;
    freeAllowance: number;
    /** 方案的加抽規則；null＝不能加抽（Free、Starter）。 */
    extraPolicy: PracticeDrawExtraPolicy | null;
    /** 圖鑑集滿（池抽滿降級）：不開放付費加抽。 */
    dedupFallbackUsed: boolean;
    /** 本窗已扣費加抽幾次。 */
    paidUsedInWindow: number;
    /** 舊 App 帶了同意、沒帶確認窗上的價格。 */
    legacyConsent: boolean;
    sub: SubscriptionRow;
    limits: { monthly: number; daily: number };
    nextResetAt: string;
    userId: string;
  },
): DrawHandlerResult {
  if (message.includes("PRACTICE_DRAW_UPGRADE_REQUIRED")) {
    // RPC 沒寫事件、沒扣費。依序判斷（規格 §5.2）：
    // 1. 方案不能加抽（Free、Starter）且免費用完 → 402 導付費牆。
    const policy = ctx.extraPolicy;
    if (policy === null) {
      return {
        status: 402,
        body: {
          error: "practice_draw_upgrade_required",
          message: "升級後每天可以翻更多陪練女孩。",
          draw: {
            freeAllowance: ctx.freeAllowance,
            freeUsed: ctx.freeAllowance,
            freeRemaining: 0,
            extraCostMessages: 0,
            nextResetAt: ctx.nextResetAt,
          },
        },
      };
    }
    // 2. 圖鑑集滿，或今天的加抽已經用完 → 用完回應（不是 409，App 不會再問）。
    if (ctx.dedupFallbackUsed || ctx.paidUsedInWindow >= policy.perWindow) {
      return drawUsedUpResult(ctx);
    }
    // 3. 舊 App 帶了同意、沒帶價格：它的確認窗可能寫舊價（第一刀寫 5 則），不能照 20 則扣，
    //    也不回 409（舊 App 收到 409 會再問一次、又不帶價格，繞不出來）。回 429 請他更新；
    //    舊 App 收到 429 只顯示這句、不開付費頁、不重送。
    if (ctx.legacyConsent) {
      return {
        status: 429,
        body: {
          error: "practice_draw_update_required",
          message: "要多翻一位，請先更新到最新版 App。",
          draw: {
            freeAllowance: ctx.freeAllowance,
            freeUsed: ctx.freeAllowance,
            freeRemaining: 0,
            nextResetAt: ctx.nextResetAt,
          },
        },
      };
    }
    // 4. 能加抽、但這次沒帶同意（App 不知道剩幾次）或價格不對 → 409 帶加抽價與剩幾次，App
    //    收到就跳扣額度確認窗；舊 App 會顯示一般的翻牌失敗（D12）。
    return {
      status: 409,
      body: {
        error: "practice_draw_confirm_required",
        message: "這一次會扣額度，請先確認。",
        draw: {
          freeAllowance: ctx.freeAllowance,
          freeUsed: ctx.freeAllowance,
          freeRemaining: 0,
          extraCostMessages: policy.costMessages,
          extraRemaining: extraRemainingForPayload(
            policy,
            ctx.paidUsedInWindow,
          ),
          nextResetAt: ctx.nextResetAt,
        },
      },
    };
  }
  // 加抽次數到上限（RPC 鎖內數到的；同一人併發的後到者會走到這）→ 用完回應。
  if (message.includes("PRACTICE_DRAW_EXTRA_LIMIT_REACHED")) {
    return drawUsedUpResult(ctx);
  }
  // 付費額外抽但 quota 不足 → 沿用既有 429 quota payload（不回 profile、不扣費），
  // 只把 message 換成翻牌的說法（App 直接顯示這句）。
  if (message.includes("PRACTICE_DRAW_QUOTA_EXCEEDED_MONTHLY")) {
    return {
      status: 429,
      body: {
        ...buildQuotaExceededPayload({
          sub: ctx.sub,
          cost: ctx.extraPolicy?.costMessages ??
            PRACTICE_DRAW_RPC_EXTRA_COST_FALLBACK,
          reason: "monthly_limit_exceeded",
          monthlyLimit: ctx.limits.monthly,
          dailyLimit: ctx.limits.daily,
        }),
        message: drawQuotaExceededMessage(ctx.tier),
      },
    };
  }
  if (message.includes("PRACTICE_DRAW_QUOTA_EXCEEDED_DAILY")) {
    return {
      status: 429,
      body: {
        ...buildQuotaExceededPayload({
          sub: ctx.sub,
          cost: ctx.extraPolicy?.costMessages ??
            PRACTICE_DRAW_RPC_EXTRA_COST_FALLBACK,
          reason: "daily_limit_exceeded",
          monthlyLimit: ctx.limits.monthly,
          dailyLimit: ctx.limits.daily,
        }),
        message: drawQuotaExceededMessage(ctx.tier),
      },
    };
  }
  // PRACTICE_DRAW_NO_SUBSCRIPTION / 其他未預期 → 500 fail-closed。
  logWarn("practice_draw_rpc_error", {
    user: summarizeUser(ctx.userId),
    message,
  });
  return { body: { error: "draw_failed" }, status: 500 };
}

/** 今天的翻牌都用完了（抽卡額度改版 D11）：Essential 的加抽也用完、或圖鑑集滿不開放
 * 加抽。HTTP 429、error `practice_draw_used_up`，不帶訊息額度欄位（跟「訊息額度不足」
 * 的 429 分開）；舊 App 收到 429 也會照 message 顯示同一句。 */
function drawUsedUpResult(ctx: {
  tier: string;
  freeAllowance: number;
  nextResetAt: string;
}): DrawHandlerResult {
  return {
    status: 429,
    body: {
      error: "practice_draw_used_up",
      message: drawQuotaExceededMessage(ctx.tier),
      draw: {
        freeAllowance: ctx.freeAllowance,
        freeUsed: ctx.freeAllowance,
        freeRemaining: 0,
        extraCostMessages: 0,
        extraRemaining: 0,
        nextResetAt: ctx.nextResetAt,
      },
    },
  };
}

/** draw payload 的加抽宣傳成本：看這一窗能不能加抽（不看這一次有沒有同意）；不能加抽
 * （Free、Starter、圖鑑集滿）一律 0，絕不出價。 */
function extraCostForPayload(policy: PracticeDrawExtraPolicy | null): number {
  return policy?.costMessages ?? 0;
}

/** 今天還能加抽幾次；不能加抽一律 0。 */
function extraRemainingForPayload(
  policy: PracticeDrawExtraPolicy | null,
  paidUsedInWindow: number,
): number {
  return policy === null ? 0 : Math.max(0, policy.perWindow - paidUsedInWindow);
}

function buildDrawResponseBody(
  girl: PracticeGirlProfile,
  receipt: DrawReceipt,
  nextResetAt: string,
  limits: { monthly: number; daily: number },
  /** 方案的加抽規則（價格照方案宣傳，跟額度查詢一致）。 */
  extraPolicy: PracticeDrawExtraPolicy | null,
  /** 這一窗現在能不能加抽（圖鑑集滿時 false：剩 0 次）。 */
  canBuyExtra: boolean,
  paidExtraUsed: number,
) {
  return {
    profile: {
      profileId: girl.profileId,
      nameId: girl.nameId,
      professionId: girl.professionId,
      photoId: girl.photoId,
      personaId: girl.personaId,
    },
    draw: {
      costMessages: receipt.cost_messages,
      freeAllowance: receipt.free_allowance,
      freeUsed: receipt.free_used,
      freeRemaining: receipt.free_remaining,
      // 集滿時價格照方案給、剩 0 次（預審 P3-2）：給 0 的話，App 分不出 Essential 而誤開
      // 付費頁（第一刀的 App 也是）。
      extraCostMessages: extraCostForPayload(extraPolicy),
      extraRemaining: canBuyExtra
        ? extraRemainingForPayload(extraPolicy, paidExtraUsed)
        : 0,
      nextResetAt,
    },
    usage: {
      monthlyUsed: receipt.monthly_messages_used,
      monthlyLimit: limits.monthly,
      dailyUsed: receipt.daily_messages_used,
      dailyLimit: limits.daily,
    },
  };
}
