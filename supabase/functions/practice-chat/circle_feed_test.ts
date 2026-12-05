// 生活圈 feed 純函式的自測（零網路、零 DB）。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import type { CircleDomainCode } from "./circle_content_types.ts";
import type { CircleStoredComment } from "./circle_db_contract.ts";
import {
  CIRCLE_CURSOR_KEY_MAX,
  CIRCLE_FEED_BRANCH_WEIGHT,
  CIRCLE_FEED_CONDITIONAL_PER_PAGE,
  CIRCLE_FEED_HER_WEIGHT,
  CIRCLE_FEED_TOPIC_LOOKUPS_MAX,
  CIRCLE_FEED_TOPIC_WEIGHT,
  CIRCLE_FEED_TOPIC_WINDOW_DAYS,
  CIRCLE_NO_PERSONAL,
  circleAuthorOfKey,
  circleAuthorView,
  circleCommentViews,
  type CircleCommentView,
  type CircleFeedCandidate,
  circleFeedWindow,
  circleForYouWeight,
  circleInteractionTopicPlan,
  circleThreadPreview,
  circleTrending,
  circleVisibleComments,
  compareNewestFirst,
  decodeCircleCursor,
  encodeCircleCursor,
  isAfterCursor,
  isCalendarDate,
  parseCircleTopic,
  rankCircleForYou,
} from "./circle_feed.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";
import { CIRCLE_INTERACTIONS_MAX_WINDOW_DAYS } from "./circle_user_db_contract.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";

const NOW = new Date("2026-12-10T12:00:00Z");
const CONDITIONAL = new Set(["D02", "D05", "D06", "D08", "D18", "D22"]);

function candidates(count: number): CircleFeedCandidate[] {
  const topics: CircleDomainCode[] = [
    "D02",
    "D06",
    "D05",
    "D12",
    "D13",
    "D08",
    "D01",
  ];
  const result: CircleFeedCandidate[] = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 7 === 0 ? "her" : i % 5 === 0 ? "city" : "passerby";
    const authorId = kind === "her"
      ? GIRL_PROFILES[i % 3].profileId
      : kind === "city"
      ? CIRCLE_CITY_ACCOUNTS[i % 2].id
      : CIRCLE_PASSERSBY[i % 6].id;
    result.push({
      key: `${kind === "her" ? "g" : "c"}:${authorId}:2026-12-10:${i % 2}#${i}`,
      authorKind: kind,
      authorId,
      postedAt: new Date(NOW.getTime() - i * 20 * 60_000).toISOString(),
      topic: kind === "her" ? null : topics[i % topics.length],
      viral: false,
    });
  }
  return result;
}

Deno.test("游標：來回編碼一致、URL 安全；讀不懂的一律當成沒給", () => {
  const cursor = {
    postedAt: "2026-12-10T04:12:00.000Z",
    key: "c:pb_002:2026-12-10:1",
  };
  const encoded = encodeCircleCursor(cursor);
  assert(/^[A-Za-z0-9_-]+$/.test(encoded));
  assertEquals(decodeCircleCursor(encoded), cursor);
  for (
    const raw of [
      undefined,
      42,
      "",
      "!!!",
      "x".repeat(600),
      btoa('{"p":"nope","k":"a"}'),
      // DB 的 p_before_post_key 最長 80 字：超過就當成沒給，不讓 RPC 丟錯。
      encodeCircleCursor({
        postedAt: cursor.postedAt,
        key: "k".repeat(CIRCLE_CURSOR_KEY_MAX + 1),
      }),
      encodeCircleCursor({ postedAt: cursor.postedAt, key: "" }),
    ]
  ) {
    assertEquals(decodeCircleCursor(raw), null, String(raw));
  }
  const longest = { postedAt: cursor.postedAt, key: "k".repeat(80) };
  assertEquals(decodeCircleCursor(encodeCircleCursor(longest)), longest);
  assertEquals(
    decodeCircleCursor(
      encodeCircleCursor({ postedAt: cursor.postedAt, key: "k".repeat(81) }),
    ),
    null,
  );
});

Deno.test("游標鍵長上限跟 M1 的 list_practice_circle_posts 一致", async () => {
  const sql = await Deno.readTextFile(
    new URL(
      "../../migrations/20261130140000_practice_circle_global.sql",
      import.meta.url,
    ),
  );
  const match = /char_length\(p_before_post_key\) > (\d+)/.exec(sql);
  assertEquals(Number(match?.[1]), CIRCLE_CURSOR_KEY_MAX);
  assertEquals(CIRCLE_CURSOR_KEY_MAX, 80);
});

Deno.test("一頁的視窗：跳過看不到的、拿滿就停；游標在看過的最後一則，沒有更多就不給", () => {
  const items = Array.from({ length: 7 }, (_, i) => ({
    postedAt: new Date(NOW.getTime() - i * 60_000).toISOString(),
    key: `k${i}`,
    hidden: i === 1 || i === 2,
  }));
  type Item = { postedAt: string; key: string; hidden: boolean };
  const position = (item: Item) => item;
  const visible = (item: Item) => !item.hidden;
  const page = circleFeedWindow(items, position, visible, 3, true);
  assertEquals(page.window.map((i) => i.key), ["k0", "k3", "k4"]);
  assertEquals(page.nextCursor?.key, "k4");
  // 剩下的都看過了而且是完整的：不給游標。
  const all = circleFeedWindow(items, position, visible, 10, true);
  assertEquals(all.window.length, 5);
  assertEquals(all.nextCursor, null);
  // 撈到上限（不完整）：就算這一頁沒拿滿，也從看過的最後一則接著讀。
  const partial = circleFeedWindow(items, position, visible, 10, false);
  assertEquals(partial.nextCursor?.key, "k6");
  // 最後幾則都看不到：游標照樣往後移，下一頁不會重看。
  const tail = circleFeedWindow(
    items.map((i) => ({ ...i, hidden: i.key !== "k0" })),
    position,
    visible,
    1,
    true,
  );
  assertEquals(tail.window.map((i) => i.key), ["k0"]);
  assertEquals(tail.nextCursor?.key, "k0");
  assertEquals(
    circleFeedWindow([], position, visible, 3, false).nextCursor,
    null,
  );
});

Deno.test("排序與游標：新到舊，同時間比鍵；游標之後的才屬於下一頁", () => {
  const a = {
    postedAt: "2026-12-10T10:00:00.000Z",
    key: "c:pb_001:2026-12-10:0",
  };
  const b = {
    postedAt: "2026-12-10T09:00:00.000Z",
    key: "c:pb_002:2026-12-10:0",
  };
  const c = {
    postedAt: "2026-12-10T09:00:00.000Z",
    key: "c:pb_003:2026-12-10:0",
  };
  assertEquals([b, a, c].sort(compareNewestFirst), [a, c, b]);
  assert(isAfterCursor(b, a));
  assert(!isAfterCursor(a, a));
  assert(isAfterCursor(a, null));
});

Deno.test("為你推薦：一頁 20 則；同一作者不連續、同類型帳號不連三則；有條件領域最多 3 則、吵的題材最多 1 則", () => {
  const page = rankCircleForYou(candidates(40), NOW, 20, CONDITIONAL);
  assertEquals(page.length, 20);
  for (let i = 1; i < page.length; i++) {
    assert(page[i].authorId !== page[i - 1].authorId, `第 ${i} 則作者重複`);
    if (i >= 2) {
      assert(
        !(page[i].authorKind === page[i - 1].authorKind &&
          page[i].authorKind === page[i - 2].authorKind),
        `第 ${i} 則連三則同類型`,
      );
    }
  }
  const conditional = page.filter((c) => c.topic && CONDITIONAL.has(c.topic));
  assert(conditional.length <= CIRCLE_FEED_CONDITIONAL_PER_PAGE);
  assert(
    page.filter((c) => c.topic === "D02" || c.topic === "D06").length <= 1,
  );
  // 有條件領域沒開時，題材節奏不限制開放領域。
  const open = rankCircleForYou(candidates(40), NOW, 20, new Set());
  assertEquals(open.length, 20);
});

Deno.test("為你推薦：她的貼文加權，稍舊一點也排得比路人前面", () => {
  const girl = GIRL_PROFILES[0].profileId;
  const page = rankCircleForYou([
    {
      key: "c:pb_001:2026-12-10:0",
      authorKind: "passerby",
      authorId: "pb_001",
      postedAt: "2026-12-10T11:00:00.000Z",
      topic: "D12",
      viral: false,
    },
    {
      key: `g:${girl}:2026-12-10:0`,
      authorKind: "her",
      authorId: girl,
      postedAt: "2026-12-10T05:00:00.000Z",
      topic: null,
      viral: false,
    },
  ], NOW);
  assertEquals(page[0].authorKind, "her");
});

Deno.test("熱門話題：最近 24 小時貼文最多的領域，附顯示名稱", () => {
  const trending = circleTrending(candidates(40), NOW);
  assert(trending.length > 0 && trending.length <= 5);
  for (const t of trending) assert(t.label.length > 0);
  assertEquals(parseCircleTopic("D12"), "D12");
  assertEquals(parseCircleTopic("D99"), null);
  assertEquals(parseCircleTopic(12), null);
});

Deno.test("作者卡：路人、城市帳號、她；不在名冊回 null；只有她可以私訊", () => {
  const p = circleAuthorView("passerby", CIRCLE_PASSERSBY[0].id)!;
  assertEquals([p.canDm, p.avatar?.assetId, p.simulated], [
    false,
    CIRCLE_PASSERSBY[0].avatar.assetId,
    true,
  ]);
  const c = circleAuthorView("city", CIRCLE_CITY_ACCOUNTS[0].id)!;
  assertEquals([c.canDm, c.avatar?.assetId], [false, null]);
  const g = circleAuthorView("her", GIRL_PROFILES[0].profileId)!;
  assertEquals([g.canDm, g.displayName], [true, GIRL_PROFILES[0].displayName]);
  assertEquals(circleAuthorView("passerby", "pb_999"), null);
  assertEquals(circleAuthorView("her", "practice_girl_999"), null);
  assertEquals(circleAuthorOfKey("c:pb_017:2026-12-10:1"), {
    kind: "passerby",
    id: "pb_017",
  });
  assertEquals(circleAuthorOfKey("c:city_taipei:2026-12-10:0"), {
    kind: "city",
    id: "city_taipei",
  });
  assertEquals(
    circleAuthorOfKey(`g:${GIRL_PROFILES[0].profileId}:2026-12-10:0`)?.kind,
    "her",
  );
  for (
    const bad of [
      "x:pb_1:2026-12-10:0",
      "c:pb_017:2026-12-10:2",
      "c:PB_017:2026-12-10:0",
      "c:pb_017:2026-99-99:0",
      "c:pb_017:2026-02-30:0",
      "c:pb_017:2026-13-01:0",
    ]
  ) {
    assertEquals(circleAuthorOfKey(bad), null, bad);
  }
  assert(isCalendarDate("2028-02-29"));
  assert(!isCalendarDate("2026-02-29"));
  assert(!isCalendarDate("2026-1-01"));
});

const COMMENTS: CircleStoredComment[] = [
  {
    n: 1,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_001",
    body: "一",
    offset_min: 10,
  },
  {
    n: 2,
    parent_n: 1,
    author_kind: "passerby",
    author_id: "pb_002",
    body: "二",
    offset_min: 30,
  },
  {
    n: 3,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_999",
    body: "不在名冊",
    offset_min: 40,
  },
  {
    n: 4,
    parent_n: 3,
    author_kind: "passerby",
    author_id: "pb_003",
    body: "回不在名冊的",
    offset_min: 50,
  },
  {
    n: 5,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_004",
    body: "還沒到時間",
    offset_min: 600,
  },
];

Deno.test("留言：只回到時間的；回覆對象被拿掉時整個子樹一起拿掉（8.3）；鍵是 postKey#w波次.編號", () => {
  const postedAt = new Date(NOW.getTime() - 60 * 60_000);
  assertEquals(circleVisibleComments(COMMENTS, postedAt, NOW).map((c) => c.n), [
    1,
    2,
    3,
    4,
  ]);
  const views = circleCommentViews({
    postKey: "c:pb_010:2026-12-10:0",
    waves: [{ wave: 0, comments: COMMENTS.slice(0, 3) }, {
      wave: 1,
      comments: COMMENTS.slice(3),
    }],
    postedAt,
    now: NOW,
    isViral: false,
  });
  assertEquals(views.map((v) => v.key), [
    "c:pb_010:2026-12-10:0#w0.1",
    "c:pb_010:2026-12-10:0#w0.2",
  ]);
  assertEquals(views[1].parentN, 1);
  assert(views.every((v) => v.likedByMe === false && v.likes >= 0));
  assertEquals(circleThreadPreview(views).map((v) => v.n), [1, 2]);
});

Deno.test("留言的靜音（PR-7d）：被靜音帳號的留言連同接在底下的回覆略過；別則的讚數照全部的排位算、不變；空的名單跟沒給一樣", () => {
  const postedAt = new Date(NOW.getTime() - 60 * 60_000);
  const top = (n: number, authorId: string): CircleStoredComment => ({
    n,
    parent_n: null,
    author_kind: "passerby",
    author_id: authorId,
    body: `第 ${n} 則`,
    offset_min: n,
  });
  const opts = {
    postKey: "c:pb_010:2026-12-10:0",
    waves: [{
      wave: 0,
      comments: [
        top(1, "pb_001"),
        top(2, "pb_002"),
        { ...top(3, "pb_003"), parent_n: 2 },
        top(4, "pb_004"),
        top(5, "pb_005"),
      ],
    }],
    postedAt,
    now: NOW,
    // 爆文的讚數大，排位一變讚數就變（一般貼文的讚數小，取整之後可能看不出來）。
    isViral: true,
  };
  const all = circleCommentViews(opts);
  assertEquals(all.map((v) => v.n), [1, 2, 3, 4, 5]);
  assertEquals(circleCommentViews({ ...opts, mutedAuthors: new Set() }), all);
  // 拿掉 pb_002：它回的那則（pb_003）跟著拿掉；後面幾則跟沒靜音時一模一樣（讚數不重排）。
  assertEquals(
    circleCommentViews({ ...opts, mutedAuthors: new Set(["pb_002"]) }),
    [all[0], all[3], all[4]],
  );
  // 只拿掉回覆的那一則：它回的那則照常。
  assertEquals(
    circleCommentViews({ ...opts, mutedAuthors: new Set(["pb_003"]) }),
    [all[0], all[1], all[3], all[4]],
  );
  // 讚數照排位遞減：靜音之後重排的話，上面的「不變」就會抓到。
  assert(all.every((v) => v.likes > 0), JSON.stringify(all.map((v) => v.likes)));
});

Deno.test("為你推薦：候選很少、排不開時放寬錯開規則，不讓內容消失；題材節奏照樣守", () => {
  const few: CircleFeedCandidate[] = ["pb_001", "pb_002", "pb_003", "pb_004"]
    .map((id, i) => ({
      key: `c:${id}:2026-12-10:0`,
      authorKind: "passerby",
      authorId: id,
      postedAt: new Date(NOW.getTime() - i * 3_600_000).toISOString(),
      topic: i === 3 ? "D06" : "D12",
      viral: false,
    }));
  assertEquals(rankCircleForYou(few, NOW, 20, new Set()).length, 4);
  const paced = rankCircleForYou(
    [...few, {
      ...few[3],
      key: "c:pb_005:2026-12-10:0",
      authorId: "pb_005",
      topic: "D02",
    }],
    NOW,
    20,
    CONDITIONAL,
  );
  assertEquals(
    paced.filter((c) => c.topic === "D02" || c.topic === "D06").length,
    1,
  );
});

// ── 個人化（PR-7e）──────────────────────────────────────────────────────────

function passerbyCandidate(
  id: string,
  hoursAgo: number,
  topic: CircleDomainCode = "D12",
): CircleFeedCandidate {
  return {
    key: `c:${id}:2026-12-10:0`,
    authorKind: "passerby",
    authorId: id,
    postedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    topic,
    viral: false,
  };
}

Deno.test("為你推薦的加權（8.1，PR-7e）：她 ×2.0、你有分支的串 ×1.5、你互動過的話題 ×1.3，同時符合就相乘；沒給個人化只有她", () => {
  const girl = GIRL_PROFILES[0].profileId;
  const her: CircleFeedCandidate = {
    key: `g:${girl}:2026-12-10:0`,
    authorKind: "her",
    authorId: girl,
    postedAt: NOW.toISOString(),
    topic: null,
    viral: false,
  };
  const passerby = passerbyCandidate("pb_001", 1, "D12");
  assertEquals(
    [CIRCLE_FEED_HER_WEIGHT, CIRCLE_FEED_BRANCH_WEIGHT, CIRCLE_FEED_TOPIC_WEIGHT],
    [2.0, 1.5, 1.3],
  );
  assertEquals(circleForYouWeight(her), 2.0);
  assertEquals(circleForYouWeight(passerby), 1);
  assertEquals(circleForYouWeight(passerby, CIRCLE_NO_PERSONAL), 1);
  const personal = {
    branchKeys: new Set([passerby.key, her.key]),
    topics: new Set(["D12"]),
  };
  assertEquals(circleForYouWeight(passerby, personal), 1.5 * 1.3);
  // 她的貼文沒有領域代碼：不會再乘話題。
  assertEquals(circleForYouWeight(her, personal), 2.0 * 1.5);
  assertEquals(
    circleForYouWeight(passerby, { branchKeys: new Set(), topics: new Set(["D13"]) }),
    1,
  );
});

Deno.test("為你推薦（PR-7e）：你有分支的串、你互動過的話題排得比稍新一點的前面；沒給個人化時跟之前一樣", () => {
  const newer = passerbyCandidate("pb_002", 1, "D13");
  const older = passerbyCandidate("pb_001", 2, "D12");
  assertEquals(
    rankCircleForYou([newer, older], NOW).map((c) => c.key),
    [newer.key, older.key],
  );
  assertEquals(
    rankCircleForYou([newer, older], NOW, undefined, undefined, CIRCLE_NO_PERSONAL)
      .map((c) => c.key),
    [newer.key, older.key],
  );
  const byBranch = rankCircleForYou([newer, older], NOW, undefined, undefined, {
    branchKeys: new Set([older.key]),
    topics: new Set(),
  });
  assertEquals(byBranch.map((c) => c.key), [older.key, newer.key]);
  const byTopic = rankCircleForYou([newer, older], NOW, undefined, undefined, {
    branchKeys: new Set(),
    topics: new Set(["D12"]),
  });
  assertEquals(byTopic.map((c) => c.key), [older.key, newer.key]);
  // 太舊的加權也追不上（時間衰減為主）。
  const old = passerbyCandidate("pb_003", 30, "D12");
  assertEquals(
    rankCircleForYou([newer, old], NOW, undefined, undefined, {
      branchKeys: new Set([old.key]),
      topics: new Set(["D12"]),
    })[0].key,
    newer.key,
  );
});

function previewView(n: number, parentN: number | null): CircleCommentView {
  return {
    key: `c:pb_010:2026-12-10:0#w0.${n}`,
    n,
    parentN,
    author: circleAuthorView("passerby", "pb_002")!,
    body: `第 ${n} 則`,
    postedAt: NOW.toISOString(),
    likes: 0,
    likedByMe: false,
  };
}

Deno.test("串預覽（8.3，PR-7e）：你參與的子串的頂層留言排最前面，其餘照原本的順序補滿；沒有時跟之前一樣", () => {
  const views = [
    previewView(1, null),
    previewView(2, 1),
    previewView(3, null),
    previewView(4, null),
    previewView(5, 4),
  ];
  const ns = (list: CircleCommentView[]) => list.map((v) => v.n);
  assertEquals(ns(circleThreadPreview(views)), [1, 3]);
  assertEquals(ns(circleThreadPreview(views, undefined, new Set())), [1, 3]);
  assertEquals(ns(circleThreadPreview(views, undefined, new Set([4]))), [4, 1]);
  assertEquals(ns(circleThreadPreview(views, undefined, new Set([3]))), [3, 1]);
  assertEquals(ns(circleThreadPreview(views, undefined, new Set([4, 3]))), [3, 4]);
  // 只認頂層留言的編號；不是頂層的（或不存在的）不影響。
  assertEquals(ns(circleThreadPreview(views, undefined, new Set([2, 9]))), [1, 3]);
  // 頂層不夠兩則時照原本補上接在底下的回覆。
  const few = [previewView(1, null), previewView(2, 1)];
  assertEquals(ns(circleThreadPreview(few)), [1, 2]);
  assertEquals(ns(circleThreadPreview(few, undefined, new Set([1]))), [1, 2]);
});

Deno.test("互動話題（8.1，PR-7e）：最近互動的先、同一則只算一次；她的貼文與看不懂的鍵不算；讀到的貼文直接用它的話題，其餘最多查 10 則", () => {
  assertEquals(CIRCLE_FEED_TOPIC_LOOKUPS_MAX, 10);
  // 看近 14 天；M2 的互動清單最早只收到 15 天前（差一天容許兩邊的時鐘不同）。
  assertEquals(CIRCLE_FEED_TOPIC_WINDOW_DAYS, 14);
  assert(CIRCLE_FEED_TOPIC_WINDOW_DAYS < CIRCLE_INTERACTIONS_MAX_WINDOW_DAYS);
  const girl = GIRL_PROFILES[0].profileId;
  const at = (hoursAgo: number) =>
    new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
  const interactions = [
    { postKey: "c:pb_001:2026-12-09:0", occurredAt: at(5) },
    { postKey: `g:${girl}:2026-12-10:0`, occurredAt: at(1) },
    { postKey: "c:pb_002:2026-12-10:1", occurredAt: at(2) },
    { postKey: "c:pb_001:2026-12-09:0", occurredAt: at(3) },
    { postKey: "c:pb_003:2026-12-08:0", occurredAt: at(4) },
    { postKey: "not-a-key", occurredAt: at(0) },
    { postKey: "c:pb_004:2026-12-07:0", occurredAt: at(6) },
  ];
  const known = new Map<string, CircleDomainCode | null>([
    ["c:pb_002:2026-12-10:1", "D13"],
    ["c:pb_004:2026-12-07:0", null],
  ]);
  const plan = circleInteractionTopicPlan(interactions, known);
  assertEquals([...plan.topics], ["D13"]);
  assertEquals(plan.lookups, [
    "c:pb_001:2026-12-09:0",
    "c:pb_003:2026-12-08:0",
  ]);
  const capped = circleInteractionTopicPlan(interactions, known, 1);
  assertEquals(capped.lookups, ["c:pb_001:2026-12-09:0"]);
  const many = Array.from({ length: 15 }, (_, i) => ({
    postKey: `c:pb_0${String(i + 10).padStart(2, "0")}:2026-12-10:0`,
    occurredAt: at(i),
  }));
  const fromMany = circleInteractionTopicPlan(many, new Map());
  assertEquals(fromMany.lookups.length, 10);
  assertEquals(fromMany.lookups[0], many[0].postKey);
  assertEquals(circleInteractionTopicPlan([], new Map()), {
    topics: new Set<CircleDomainCode>(),
    lookups: [],
  });
});
