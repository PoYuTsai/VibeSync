import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  buildOpsMessageBody,
  createAlarmCooldown,
  resolveOpsNotifyConfig,
  sendOpsNotification,
} from "./ops_notify.ts";

function env(values: Record<string, string>) {
  return (name: string) => values[name];
}

Deno.test("設定：專用頻道優先，沒設就退回回饋頻道", () => {
  assertEquals(
    resolveOpsNotifyConfig(
      "daily",
      env({
        DISCORD_BOT_TOKEN: "Bot abc",
        DISCORD_OPS_DAILY_CHANNEL_ID: "111111111111",
        DISCORD_FEEDBACK_CHANNEL_ID: "222222222222",
      }),
    ),
    { botToken: "abc", channelId: "111111111111", mentionUserId: null },
  );
  assertEquals(
    resolveOpsNotifyConfig(
      "alarm",
      env({
        DISCORD_BOT_TOKEN: "abc",
        DISCORD_FEEDBACK_CHANNEL_ID: "222222222222",
      }),
    )?.channelId,
    "222222222222",
  );
});

Deno.test("設定：缺 token、缺頻道、頻道不是數字都回 null", () => {
  assertEquals(
    resolveOpsNotifyConfig(
      "alarm",
      env({ DISCORD_OPS_ALARM_CHANNEL_ID: "111111111111" }),
    ),
    null,
  );
  assertEquals(
    resolveOpsNotifyConfig("alarm", env({ DISCORD_BOT_TOKEN: "abc" })),
    null,
  );
  assertEquals(
    resolveOpsNotifyConfig(
      "alarm",
      env({
        DISCORD_BOT_TOKEN: "abc",
        DISCORD_OPS_ALARM_CHANNEL_ID: "../webhooks/1",
      }),
    ),
    null,
  );
});

Deno.test("設定：只有 alarm 頻道會帶提醒對象，daily 不帶", () => {
  const values = {
    DISCORD_BOT_TOKEN: "abc",
    DISCORD_OPS_ALARM_CHANNEL_ID: "111111111111",
    DISCORD_OPS_DAILY_CHANNEL_ID: "333333333333",
    DISCORD_OPS_ALARM_MENTION_USER_ID: "999999999999",
  };
  assertEquals(
    resolveOpsNotifyConfig("alarm", env(values))?.mentionUserId,
    "999999999999",
  );
  assertEquals(
    resolveOpsNotifyConfig("daily", env(values))?.mentionUserId,
    null,
  );
});

Deno.test("訊息：內容裡的 @ 不生效，只放行設定的那一位", () => {
  assertEquals(buildOpsMessageBody("@everyone 出事了", null), {
    content: "@everyone 出事了",
    allowed_mentions: { parse: [] },
  });
  assertEquals(buildOpsMessageBody("出事了", "999999999999"), {
    content: "<@999999999999> 出事了",
    allowed_mentions: { parse: [], users: ["999999999999"] },
  });
});

Deno.test("訊息：超過 Discord 上限會截斷", () => {
  const body = buildOpsMessageBody("字".repeat(5000), "999999999999");
  assertEquals(body.content.length, 2000);
  assert(body.content.endsWith("…"));
});

Deno.test("發送：打對網址、帶 Bot token，2xx 回 true", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const ok = await sendOpsNotification({
    channel: "daily",
    content: "每日摘要",
    readEnv: env({
      DISCORD_BOT_TOKEN: "abc",
      DISCORD_OPS_DAILY_CHANNEL_ID: "111111111111",
    }),
    fetchImpl: ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch,
  });
  assertEquals(ok, true);
  assertEquals(
    calls[0].url,
    "https://discord.com/api/v10/channels/111111111111/messages",
  );
  assertEquals(
    (calls[0].init.headers as Record<string, string>).Authorization,
    "Bot abc",
  );
  assertEquals(JSON.parse(String(calls[0].init.body)).content, "每日摘要");
});

Deno.test("發送：沒設定、非 2xx、丟例外、空內容都回 false，而且不拋出", async () => {
  const configured = env({
    DISCORD_BOT_TOKEN: "abc",
    DISCORD_OPS_ALARM_CHANNEL_ID: "111111111111",
  });
  let called = 0;
  assertEquals(
    await sendOpsNotification({
      channel: "alarm",
      content: "x",
      readEnv: env({}),
      fetchImpl: (() => {
        called += 1;
        return Promise.resolve(new Response("{}"));
      }) as unknown as typeof fetch,
    }),
    false,
  );
  assertEquals(called, 0);
  assertEquals(
    await sendOpsNotification({
      channel: "alarm",
      content: "x",
      readEnv: configured,
      fetchImpl: (() =>
        Promise.resolve(
          new Response("no", { status: 403 }),
        )) as unknown as typeof fetch,
    }),
    false,
  );
  assertEquals(
    await sendOpsNotification({
      channel: "alarm",
      content: "x",
      readEnv: configured,
      fetchImpl: (() =>
        Promise.reject(new TypeError("down"))) as unknown as typeof fetch,
    }),
    false,
  );
  assertEquals(
    await sendOpsNotification({
      channel: "alarm",
      content: "   ",
      readEnv: configured,
    }),
    false,
  );
});

Deno.test("發送：逾時會中止並回 false", async () => {
  const ok = await sendOpsNotification({
    channel: "alarm",
    content: "x",
    timeoutMs: 10,
    readEnv: env({
      DISCORD_BOT_TOKEN: "abc",
      DISCORD_OPS_ALARM_CHANNEL_ID: "111111111111",
    }),
    fetchImpl: ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener(
          "abort",
          () =>
            reject(new DOMException("aborted", "AbortError")),
        );
      })) as unknown as typeof fetch,
  });
  assertEquals(ok, false);
});

Deno.test("冷卻：同一種告警在時間內只放行一次，不同種互不影響", () => {
  let now = 1_000;
  const allow = createAlarmCooldown(60_000, () => now);
  assertEquals(allow("auth"), true);
  assertEquals(allow("auth"), false);
  assertEquals(allow("other"), true);
  now += 59_999;
  assertEquals(allow("auth"), false);
  now += 1;
  assertEquals(allow("auth"), true);
});
