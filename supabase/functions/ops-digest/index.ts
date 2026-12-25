// 維運每日摘要：算出昨天（台北日）的彙總數字、存成日帳、發到 Discord。
//
// 誰會呼叫：只有 GitHub 的排程（.github/workflows/ops-daily-digest.yml），帶
// x-ops-digest-secret。這支函式部署時不驗 JWT，密鑰就是唯一的門。
// 邏輯都在 digest.ts；這裡只接環境變數、資料庫與 Discord。
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { withOperationalErrorMonitoring } from "../_shared/operational_error_monitor.ts";
import { sendOpsNotification } from "../_shared/ops_notify.ts";
import {
  type DeepseekBalance,
  type DigestStore,
  handleDigestRequest,
  parseDeepseekBalance,
} from "./digest.ts";

/** 查 DeepSeek 帳戶餘額（唯讀）。沒有金鑰、逾時、格式不對都回 null。 */
async function fetchDeepseekBalance(): Promise<DeepseekBalance | null> {
  const key = Deno.env.get("DEEPSEEK_API_KEY")?.trim();
  if (!key) return null;
  try {
    const response = await fetch("https://api.deepseek.com/user/balance", {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    return parseDeepseekBalance(await response.json());
  } catch {
    return null;
  }
}

function createStore(): DigestStore {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );
  return {
    async loadSnapshot(day) {
      const { data, error } = await supabase
        .from("ops_daily_snapshots")
        .select("payload, delivered_at")
        .eq("day", day)
        .maybeSingle();
      if (error) throw new Error(`read_snapshot: ${error.message}`);
      if (!data) return null;
      const payload = data.payload;
      if (
        typeof payload !== "object" || payload === null ||
        Array.isArray(payload)
      ) {
        throw new Error("read_snapshot: unexpected_shape");
      }
      return {
        payload: payload as Record<string, unknown>,
        delivered: typeof data.delivered_at === "string",
      };
    },
    async buildSnapshot(day) {
      const { data, error } = await supabase.rpc("ops_build_daily_snapshot", {
        p_day: day,
      });
      if (error) throw new Error(`build_snapshot: ${error.message}`);
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new Error("build_snapshot: unexpected_shape");
      }
      return data as Record<string, unknown>;
    },
    async insertSnapshotIfAbsent(day, payload) {
      // ON CONFLICT DO NOTHING：那一天已經有日帳就不動它。
      const { error } = await supabase
        .from("ops_daily_snapshots")
        .upsert(
          { day, payload },
          { onConflict: "day", ignoreDuplicates: true },
        );
      if (error) throw new Error(`save_snapshot: ${error.message}`);
    },
    async markDelivered(day) {
      const { error } = await supabase
        .from("ops_daily_snapshots")
        .update({ delivered_at: new Date().toISOString() })
        .eq("day", day);
      if (error) throw new Error(`mark_delivered: ${error.message}`);
    },
  };
}

Deno.serve(
  withOperationalErrorMonitoring(
    "ops-digest",
    (request) =>
      handleDigestRequest(request, {
        secret: Deno.env.get("OPS_DIGEST_SECRET"),
        now: () => new Date(),
        store: createStore(),
        notify: (content) =>
          sendOpsNotification({ channel: "daily", content, timeoutMs: 8000 }),
        deepseekBalance: fetchDeepseekBalance,
      }),
  ),
);
