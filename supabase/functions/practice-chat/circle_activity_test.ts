// 生活圈活動頁的純函式測試（PR-7e，規格 8.5）：游標、請求、每一筆的對外格式、已讀標到哪裡、
// 下一頁。不碰 DB、不呼叫模型。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CIRCLE_ACTIVITY_PAGE_SIZE,
  circleActivityItems,
  circleActivityNextCursor,
  circleActivitySeenAt,
  decodeCircleActivityCursor,
  encodeCircleActivityCursor,
  parseCircleActivityRequest,
} from "./circle_activity.ts";
import { circleAuthorView } from "./circle_feed.ts";
import { CIRCLE_ACTIVITY_PAGE_MAX } from "./circle_user_db_contract.ts";
import type { CircleActivityRow } from "./circle_user_store.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";

const ID_A = "0b9f6a2e-4c1d-4e8a-9f3b-5d6c7e8f9a0b";
const ID_B = "1c0a7b3f-5d2e-4f9b-8a4c-6e7d8f9a0b1c";
const MINE = "2d1b8c4a-6e3f-4a0c-9b5d-7f8e9a0b1c2d";
const POST = "c:pb_001:2026-12-10:0";
const HER = GIRL_PROFILES[0].profileId;

function activityRow(over: Partial<CircleActivityRow> = {}): CircleActivityRow {
  return {
    id: ID_A,
    postKey: POST,
    parentRef: `u:${MINE}`,
    authorKind: "passerby",
    authorId: "pb_002",
    action: "reply",
    body: "哈哈對啊",
    visibleAt: "2026-12-10T15:30:00.000Z",
    ...over,
  };
}

Deno.test("活動頁的游標：來回編碼一致、URL 安全；帶著第一頁的已讀時刻（從沒看過是 null、不知道就不帶）；讀不懂的一律當成沒給（從最新的開始）", () => {
  // 時刻都留著微秒（預審 P2）。
  const before = { visibleAt: "2026-12-10T15:30:00.123456Z", id: ID_A };
  for (
    const cursor of [
      { before },
      { before, seenAt: null },
      { before, seenAt: "2026-12-10T15:10:00.000001Z" },
    ]
  ) {
    const encoded = encodeCircleActivityCursor(cursor);
    assert(/^[A-Za-z0-9_-]+$/.test(encoded), encoded);
    assert(encoded.length <= 256, encoded);
    assertEquals(decodeCircleActivityCursor(encoded), cursor);
  }
  // 時刻正規化成 UTC、6 位小數（同一個時刻的別種寫法；微秒不丟）。
  const offset = btoa(
    JSON.stringify({
      v: "2026-12-10T23:30:00.123456+08:00",
      i: ID_A,
      s: "2026-12-10T23:10:00+08:00",
    }),
  ).replaceAll("=", "");
  assertEquals(decodeCircleActivityCursor(offset), {
    before,
    seenAt: "2026-12-10T15:10:00.000000Z",
  });
  const bad = (value: unknown) => btoa(JSON.stringify(value));
  for (
    const raw of [
      undefined,
      null,
      42,
      "",
      "%%%",
      "x".repeat(257),
      btoa("not json"),
      bad({ v: "not a date", i: ID_A }),
      bad({ v: before.visibleAt, i: "not-a-uuid" }),
      bad({ v: before.visibleAt, i: ID_A.toUpperCase() }),
      bad({ v: before.visibleAt }),
      bad({ i: ID_A }),
      bad({ v: before.visibleAt, i: ID_A, s: "not a date" }),
      bad({ v: before.visibleAt, i: ID_A, s: 42 }),
      bad(null),
    ]
  ) {
    assertEquals(decodeCircleActivityCursor(raw), null, String(raw));
  }
});

Deno.test("活動頁的請求：markSeen 要嚴格是 true 才標；游標讀不懂當成第一頁", () => {
  assertEquals(parseCircleActivityRequest({}), { cursor: null, markSeen: false });
  assertEquals(parseCircleActivityRequest({ markSeen: true }), {
    cursor: null,
    markSeen: true,
  });
  for (const markSeen of ["true", 1, "yes", null, false]) {
    assertEquals(
      parseCircleActivityRequest({ markSeen }).markSeen,
      false,
      String(markSeen),
    );
  }
  const cursor = {
    before: { visibleAt: "2026-12-10T15:30:00.000000Z", id: ID_B },
    seenAt: null,
  };
  assertEquals(
    parseCircleActivityRequest({
      cursor: encodeCircleActivityCursor(cursor),
      markSeen: true,
    }),
    { cursor, markSeen: true },
  );
  assertEquals(parseCircleActivityRequest({ cursor: "壞掉" }).cursor, null);
});

Deno.test("活動頁的一筆：AI 的作者卡、內文、哪一串與貼文作者、回應的是你的哪一則；按讚沒有內文；作者不在名冊的整筆略過", () => {
  const rows = [
    activityRow(),
    activityRow({
      id: ID_B,
      postKey: `g:${HER}:2026-12-09:1`,
      authorKind: "her",
      authorId: HER,
      action: "like",
      body: null,
      visibleAt: "2026-12-10T15:00:00.000Z",
    }),
    activityRow({ id: MINE, authorId: "pb_999" }),
  ];
  const items = circleActivityItems({
    rows,
    ownReplies: new Map([[MINE, "我的留言"]]),
    seenAt: null,
  });
  assertEquals(items, [
    {
      key: `u:${ID_A}`,
      kind: "reply",
      author: circleAuthorView("passerby", "pb_002")!,
      body: "哈哈對啊",
      postKey: POST,
      postAuthor: circleAuthorView("passerby", "pb_001")!,
      target: { key: `u:${MINE}`, body: "我的留言" },
      at: "2026-12-10T15:30:00.000Z",
      unread: true,
    },
    {
      key: `u:${ID_B}`,
      kind: "like",
      author: circleAuthorView("her", HER)!,
      body: null,
      postKey: `g:${HER}:2026-12-09:1`,
      postAuthor: circleAuthorView("her", HER)!,
      target: { key: `u:${MINE}`, body: "我的留言" },
      at: "2026-12-10T15:00:00.000Z",
      unread: true,
    },
  ]);
  // 讀不到你的回覆（或那一則已經不在）：照樣回，target 是 null。
  assert(
    circleActivityItems({ rows, ownReplies: null, seenAt: null }).every((i) =>
      i.target === null
    ),
  );
  assertEquals(
    circleActivityItems({ rows, ownReplies: new Map(), seenAt: null })[0]
      .target,
    null,
  );
  // 城市帳號的貼文、不在名冊的貼文作者。
  const city = circleActivityItems({
    rows: [
      activityRow({ postKey: "c:city_weather:2026-12-10:0" }),
      activityRow({ id: ID_B, postKey: "c:pb_999:2026-12-10:0" }),
    ],
    ownReplies: null,
    seenAt: null,
  });
  assertEquals(city[0].postAuthor?.kind, "city");
  assertEquals(city[1].postAuthor, null);
});

Deno.test("活動頁的未讀：比上次看到的時刻新的才是；從沒看過全部未讀；不知道時全部當已讀（不亂標）", () => {
  const rows = [
    activityRow({ visibleAt: "2026-12-10T15:30:00.000Z" }),
    activityRow({ id: ID_B, visibleAt: "2026-12-10T15:00:00.000Z" }),
  ];
  const unread = (seenAt: string | null | "unknown") =>
    circleActivityItems({ rows, ownReplies: null, seenAt }).map((i) =>
      i.unread
    );
  assertEquals(unread(null), [true, true]);
  assertEquals(unread("unknown"), [false, false]);
  assertEquals(unread("2026-12-10T15:00:00.000Z"), [true, false]);
  assertEquals(unread("2026-12-10T15:30:00.000Z"), [false, false]);
  assertEquals(unread("2026-12-10T14:00:00.000Z"), [true, true]);
});

Deno.test("活動頁的未讀照微秒比（預審 P2，同 M2 數未讀）：同一毫秒裡比已讀時刻晚的才是未讀；對外的時刻照樣是毫秒", () => {
  const rows = [
    activityRow({ visibleAt: "2026-12-10T15:30:00.123456+00:00" }),
    activityRow({ id: ID_B, visibleAt: "2026-12-10T15:30:00.123100+00:00" }),
  ];
  const unread = (seenAt: string) =>
    circleActivityItems({ rows, ownReplies: null, seenAt }).map((i) =>
      i.unread
    );
  assertEquals(unread("2026-12-10T15:30:00.123100Z"), [true, false]);
  assertEquals(unread("2026-12-10T15:30:00.123456Z"), [false, false]);
  assertEquals(unread("2026-12-10T15:30:00.123099Z"), [true, true]);
  // 別種寫法的已讀時刻也照同一個時刻比。
  assertEquals(unread("2026-12-10T23:30:00.1231+08:00"), [true, false]);
  assertEquals(
    circleActivityItems({ rows, ownReplies: null, seenAt: null }).map((i) =>
      i.at
    ),
    ["2026-12-10T15:30:00.123Z", "2026-12-10T15:30:00.123Z"],
  );
});

Deno.test("活動頁的已讀標到哪裡：讀到的列裡最新的出現時刻（略過的列也算）；沒有列不用標", () => {
  assertEquals(circleActivitySeenAt([]), null);
  assertEquals(
    circleActivitySeenAt([
      activityRow({ visibleAt: "2026-12-10T15:00:00.000Z" }),
      activityRow({
        id: ID_B,
        authorId: "pb_999",
        visibleAt: "2026-12-10T15:45:00.000Z",
      }),
      activityRow({ id: MINE, visibleAt: "2026-12-10T15:30:00.000Z" }),
    ]),
    "2026-12-10T15:45:00.000000Z",
  );
  // 同一毫秒裡照微秒挑最晚的（截成毫秒的話，M2 會把晚一點的那一筆一直算成未讀，預審 P2）。
  assertEquals(
    circleActivitySeenAt([
      activityRow({ visibleAt: "2026-12-10T15:45:00.123100+00:00" }),
      activityRow({ id: ID_B, visibleAt: "2026-12-10T15:45:00.123456+00:00" }),
      activityRow({ id: MINE, visibleAt: "2026-12-10T15:45:00.123+00:00" }),
    ]),
    "2026-12-10T15:45:00.123456Z",
  );
});

Deno.test("活動頁的下一頁：讀滿一頁才給，設在讀到的最後一列（略過的列也算，不跳漏）；帶著這一頁算未讀的時刻", () => {
  assertEquals(CIRCLE_ACTIVITY_PAGE_SIZE, 20);
  // M2 的 `list_practice_circle_activity` 一頁最多 50，超過會報錯。
  assert(CIRCLE_ACTIVITY_PAGE_SIZE <= CIRCLE_ACTIVITY_PAGE_MAX);
  const full = Array.from({ length: 3 }, (_, i) =>
    activityRow({
      id: `0b9f6a2e-4c1d-4e8a-9f3b-5d6c7e8f9a0${i}`,
      authorId: i === 2 ? "pb_999" : "pb_002",
      visibleAt: new Date(Date.parse("2026-12-10T15:30:00Z") - i * 60_000)
        .toISOString(),
    }));
  const before = {
    visibleAt: full[2].visibleAt.replace(".000Z", ".000000Z"),
    id: full[2].id,
  };
  assertEquals(circleActivityNextCursor(full, 3), { before });
  assertEquals(circleActivityNextCursor(full, 3, "unknown"), { before });
  assertEquals(circleActivityNextCursor(full, 3, null), {
    before,
    seenAt: null,
  });
  assertEquals(
    circleActivityNextCursor(full, 3, "2026-12-10T15:00:00.000Z"),
    { before, seenAt: "2026-12-10T15:00:00.000Z" },
  );
  assertEquals(circleActivityNextCursor(full, 4), null);
  assertEquals(circleActivityNextCursor([], 3), null);
  // 游標留著最後一列的微秒：截成毫秒的話，同一毫秒裡比較早的列會被下一頁跳過（預審 P2）。
  const sameMs = [
    activityRow({ visibleAt: "2026-12-10T15:30:00.123456+00:00" }),
    activityRow({ id: ID_B, visibleAt: "2026-12-10T15:30:00.123400+00:00" }),
  ];
  assertEquals(circleActivityNextCursor(sameMs, 2), {
    before: { visibleAt: "2026-12-10T15:30:00.123400Z", id: ID_B },
  });
});
