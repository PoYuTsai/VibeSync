// 維運通知：把一段文字發到 Discord 的維運頻道。
//
// 兩個頻道，用途不同：
//   alarm  要馬上有人看的事（webhook 驗證失敗、收入事件寫不進去、刪帳清理失敗）。
//   daily  每天看一次就好的事（每日摘要、正式環境的新購買）。
//
// 規則：
//   1. 永不拋出、有逾時。通知失敗不能改變呼叫端原本的回應。
//   2. 訊息內容由呼叫端負責：只能放彙總數字、事件種類、商品代號這類東西，
//      不放 Email、user id、對話內容。這支不檢查內容，只負責送。
//   3. 沒設定就安靜地回 false。頻道 ID 沒設時退回既有的回饋頻道，所以新頻道
//      還沒開之前通知也送得出去。
//   4. 訊息裡的 @ 一律不生效，只有 alarm 頻道明確設定的那一位會被提醒。

export type OpsChannel = "alarm" | "daily";

export interface OpsNotifyConfig {
  botToken: string;
  channelId: string;
  mentionUserId: string | null;
}

const DISCORD_MESSAGE_LIMIT = 2000;
const SNOWFLAKE = /^\d{5,25}$/;

type EnvReader = (name: string) => string | undefined;

function cleanEnv(read: EnvReader, name: string): string {
  return read(name)?.trim() ?? "";
}

/** 從環境變數組出發送設定；缺 token 或缺頻道就回 null。 */
export function resolveOpsNotifyConfig(
  channel: OpsChannel,
  read: EnvReader = (name) => Deno.env.get(name),
): OpsNotifyConfig | null {
  const botToken = cleanEnv(read, "DISCORD_BOT_TOKEN").replace(/^Bot\s+/i, "");
  const dedicated = cleanEnv(
    read,
    channel === "alarm"
      ? "DISCORD_OPS_ALARM_CHANNEL_ID"
      : "DISCORD_OPS_DAILY_CHANNEL_ID",
  );
  const fallback = cleanEnv(read, "DISCORD_FEEDBACK_CHANNEL_ID") ||
    cleanEnv(read, "DISCORD_CHANNEL_ID");
  const channelId = dedicated || fallback;
  if (!botToken || !SNOWFLAKE.test(channelId)) return null;

  const mention = channel === "alarm"
    ? cleanEnv(read, "DISCORD_OPS_ALARM_MENTION_USER_ID")
    : "";
  return {
    botToken,
    channelId,
    mentionUserId: SNOWFLAKE.test(mention) ? mention : null,
  };
}

/** 組 Discord 的請求內容：超長就截斷，@ 只放行設定好的那一位。 */
export function buildOpsMessageBody(
  content: string,
  mentionUserId: string | null,
): { content: string; allowed_mentions: { parse: []; users?: string[] } } {
  const prefix = mentionUserId ? `<@${mentionUserId}> ` : "";
  const room = DISCORD_MESSAGE_LIMIT - prefix.length;
  const text = content.length > room
    ? `${content.slice(0, room - 1)}…`
    : content;
  return {
    content: `${prefix}${text}`,
    allowed_mentions: mentionUserId
      ? { parse: [], users: [mentionUserId] }
      : { parse: [] },
  };
}

/** 發一則維運通知。送達回 true；沒設定、逾時、網路錯誤、非 2xx 都回 false。 */
export async function sendOpsNotification(input: {
  channel: OpsChannel;
  content: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  readEnv?: EnvReader;
}): Promise<boolean> {
  try {
    const config = resolveOpsNotifyConfig(input.channel, input.readEnv);
    if (!config || input.content.trim().length === 0) return false;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 3000);
    try {
      const response = await (input.fetchImpl ?? fetch)(
        `https://discord.com/api/v10/channels/${config.channelId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bot ${config.botToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(
            buildOpsMessageBody(input.content, config.mentionUserId),
          ),
          signal: controller.signal,
        },
      );
      // 讀掉回應，避免連線資源留著；內容不使用。
      await response.body?.cancel().catch(() => {});
      return response.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/**
 * 同一種告警在冷卻時間內只放行一次（記在這個執行個體的記憶體裡）。
 *
 * 用在「任何人都觸發得了」的告警，例如 webhook 驗證失敗：不擋的話，對著網址
 * 亂打就能洗版。執行個體重啟後會重算，所以這只是把量壓下來，不是精確去重。
 */
export function createAlarmCooldown(
  cooldownMs: number,
  now: () => number = Date.now,
): (key: string) => boolean {
  const lastSent = new Map<string, number>();
  return (key: string): boolean => {
    const current = now();
    const previous = lastSent.get(key);
    if (previous !== undefined && current - previous < cooldownMs) return false;
    lastSent.set(key, current);
    return true;
  };
}
