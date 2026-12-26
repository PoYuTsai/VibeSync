// 排程 workflow（.github/workflows/ops-daily-digest.yml）的固定條件。
// 這份 workflow 是每日摘要的鬧鐘兼看門狗，下面每一條被改掉都會讓它安靜地失效
// 或多拿到不該拿的東西，所以用原始碼比對釘住。
import { assert, assertEquals } from "jsr:@std/assert@1";

const workflow = await Deno.readTextFile(
  new URL(
    "../../../.github/workflows/ops-daily-digest.yml",
    import.meta.url,
  ),
);
const deploy = await Deno.readTextFile(
  new URL(
    "../../../.github/workflows/deploy-edge-function.yml",
    import.meta.url,
  ),
);

Deno.test("排程是每天 00:47 UTC（台北 08:47）加 02:17 UTC（台北 10:17）備援，也能手動觸發", () => {
  // 兩個都避開整點；備援比第一次晚，而且是同一個台北日。
  assertEquals(workflow.match(/- cron: '([^']+)'/g), [
    "- cron: '47 0 * * *'",
    "- cron: '17 2 * * *'",
  ]);
  assert(workflow.includes("workflow_dispatch:"));
});

Deno.test("不拿任何 repo 權限、不 checkout、不執行 repo 裡的程式", () => {
  assert(/^permissions: \{\}$/m.test(workflow));
  assert(!workflow.includes("actions/checkout"));
  assert(!/^\s+uses:/m.test(workflow));
});

Deno.test("手動輸入只經由環境變數進指令，不直接插進 run", () => {
  const runBlocks = workflow.split(/^\s+run: \|$/m).slice(1);
  assertEquals(runBlocks.length, 2);
  for (const block of runBlocks) {
    // run 區塊到下一個步驟或檔尾為止，裡面不能有 ${{ … }}。
    const body = block.split(/^\s{6}- name:/m)[0];
    assert(!body.includes("${{"), "run 區塊裡不能有 ${{ }}");
  }
});

Deno.test("呼叫正式環境的 ops-digest，帶密鑰；成功的定義是 200 且已送達", () => {
  assert(workflow.includes("secrets.SUPABASE_PROD_URL"));
  assert(workflow.includes("secrets.OPS_DIGEST_SECRET"));
  assert(workflow.includes("/functions/v1/ops-digest"));
  assert(workflow.includes("x-ops-digest-secret: ${OPS_DIGEST_SECRET}"));
  assert(
    workflow.includes(
      `[ "$code" = "200" ] && jq -e '.ok == true and .delivered == true'`,
    ),
  );
});

Deno.test("備援那一次失敗時不說「沒有發出來」，只說無法確認", () => {
  assert(workflow.includes("EVENT_SCHEDULE: ${{ github.event.schedule }}"));
  assert(
    workflow.includes(`if [ "\${EVENT_SCHEDULE:-}" = "17 2 * * *" ]; then`),
  );
  assert(
    workflow.includes("備援檢查沒有成功，無法確認今天的每日摘要有沒有發出"),
  );
});

Deno.test("失敗時走 GitHub 自己的 Discord webhook 告警，只提醒設定的那一位", () => {
  assert(workflow.includes("if: failure()"));
  assert(workflow.includes("secrets.DISCORD_WEBHOOK_URL"));
  assert(workflow.includes("allowed_mentions: {parse: [], users: $users}"));
});

Deno.test("部署清單有 ops-digest，而且不驗 JWT（它沒有使用者 JWT，靠密鑰）", () => {
  assert(
    deploy.includes("supabase functions deploy ops-digest --no-verify-jwt"),
  );
});

// 主審第 1 輪 P1：在收入寫入與訂閱更新之間等 Discord，會讓同一個帳號的下一個事件
// 先寫完訂閱，較舊的到期日再蓋回去。webhook 的主流程沒有可注入的進入點，所以用
// 原始碼位置釘住：收入寫入之後，到 webhook_logs 寫完之前，只能出現「回應前才發」
// 的 flushPendingNotice，而且每一次都緊接著 return。
Deno.test("revenuecat-webhook：收入寫入後到資料庫寫完之前不等 Discord", async () => {
  const source = await Deno.readTextFile(
    new URL("../revenuecat-webhook/index.ts", import.meta.url),
  );
  const start = source.indexOf("await recordRevenueEvent(");
  const logInsert = source.indexOf('from("webhook_logs").insert', start);
  assert(start > 0 && logInsert > start);
  const dbSection = source.slice(start, logInsert);
  assert(!dbSection.includes("notifyOps("));
  assert(!dbSection.includes("sendOpsNotification("));
  const flushes = dbSection.match(
    /await flushPendingNotice\(\);\s+return jsonResponse\(\{ error: "Database error" \}, 500\);/g,
  );
  assertEquals(flushes?.length, 2);
  assertEquals(dbSection.match(/flushPendingNotice\(/g)?.length, 2);

  // 成功與例外兩條路徑也都在回應前發。
  const tail = source.slice(logInsert);
  assertEquals(
    tail.match(/await flushPendingNotice\(\);\s+return jsonResponse\(/g)
      ?.length,
    2,
  );
});
