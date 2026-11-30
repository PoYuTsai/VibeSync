// 任務卡專用編號（#128 規格 2.1）：同一個 requestId 永遠推出同一個 UUID 版本 8，跟原本的 requestId 不同。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { isValidOptimizeMessageRequestId } from "../optimize_message_billing.ts";
import {
  GUIDE_V3_REFINE_REQUEST_ID_PREFIX,
  guideV3RefineRequestId,
} from "./refine_request_id.ts";

const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174abc";

Deno.test("任務卡專用編號：推法鎖住（上線後不能改，否則上線前後的重試對不上帳本與授權紀錄）", async () => {
  assertEquals(GUIDE_V3_REFINE_REQUEST_ID_PREFIX, "guide_v3_card_refine:v1:");
  assertEquals(
    await guideV3RefineRequestId(REQUEST_ID),
    "4882db25-2ba3-8809-84ee-6c69a8f7d984",
  );
  // 大小寫不同的同一個 requestId 推出同一個編號。
  assertEquals(
    await guideV3RefineRequestId(REQUEST_ID.toUpperCase()),
    await guideV3RefineRequestId(REQUEST_ID),
  );
});

Deno.test("任務卡專用編號：UUID 版本 8、RFC 9562 變體，資料庫與伺服器都認得是 UUID；跟原本的 requestId 不同、不互撞", async () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const requestId = crypto.randomUUID();
    const derived = await guideV3RefineRequestId(requestId);
    assert(isValidOptimizeMessageRequestId(derived), derived);
    assertEquals(derived[14], "8", derived);
    assert("89ab".includes(derived[19]), derived);
    assertNotEquals(derived, requestId);
    // App 的 requestId 是版本 4，推出來的是版本 8：不會等於任何一個 App 的 requestId。
    assertEquals(requestId[14], "4");
    // 同一個 requestId 再推一次一樣。
    assertEquals(await guideV3RefineRequestId(requestId), derived);
    assert(!seen.has(derived), derived);
    seen.add(derived);
  }
});
