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

Deno.test("排程是每天 01:00 UTC（台北 09:00），也能手動觸發", () => {
  assertEquals(workflow.match(/- cron: '([^']+)'/g), ["- cron: '0 1 * * *'"]);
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
