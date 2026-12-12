// 生活圈留言的純函式測試（PR-7b，規格 3.2、7.2–7.5、8.5）：請求格式、額度、她的作息與關係、
// 誰來回、決策閘與延遲的接線、你的分支怎麼組。不碰 DB、不呼叫模型。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { circleAuthorView, type CircleCommentView } from "./circle_feed.ts";
import {
  CIRCLE_REPLY_DELAY_MAX_MINUTES,
  circleReplyDelayMinutes,
  circleReplyGate,
} from "./circle_policy.ts";
import {
  type CircleBranchRow,
  circleAiRepliesToday,
  circleBranchJoinedRoots,
  circleBranchViews,
  circleHerRhythm,
  circleHerStandingFromRows,
  circleHerStandingOf,
  circleReplyDailyQuota,
  type CircleReplyPlan,
  circleReplyPlan,
  circleReplyQuotaResetsAt,
  type CircleReplyResponder,
  circleReplyResponder,
  circleReplyText,
  circleResponderKindOf,
  circleTaipeiDayStartMs,
  hasDesireTerm,
  parseCircleReplyRequest,
} from "./circle_reply.ts";
import { circlePasserby } from "./circle_roster.ts";
import {
  CIRCLE_AI_REPLY_VISIBLE_MAX_AHEAD_MINUTES,
  CIRCLE_CLOCK_SKEW_MINUTES,
} from "./circle_user_db_contract.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";
import { taipeiTimeContextFor } from "./time_context.ts";

const USER = "user-1";
const POST = "c:pb_001:2026-12-10:0";
const HER = "practice_girl_001";
const HER_POST = `g:${HER}:2026-12-10:0`;
/** 台北 2026-12-10 15:30（下午）。 */
const NOW = new Date("2026-12-10T07:30:00Z");

/** 小寫的 UUID（形狀跟 App 產生的一樣；帶英文字母，轉大寫才看得出差別）。 */
function uuid(n: number): string {
  return `0000000a-0000-4000-a000-${n.toString(16).padStart(12, "0")}`;
}

function comment(
  n: number,
  parentN: number | null,
  kind: "her" | "passerby" | "city",
  id: string,
  postKey = POST,
): CircleCommentView {
  const author = circleAuthorView(kind, id);
  if (!author) throw new Error(`no author ${id}`);
  return {
    key: `${postKey}#w1.${n}`,
    n,
    parentN,
    author,
    body: `留言 ${n}`,
    postedAt: "2026-12-10T05:00:00.000Z",
    likes: 0,
    likedByMe: false,
  };
}

function row(
  over:
    & Partial<CircleBranchRow>
    & Pick<CircleBranchRow, "id" | "parentRef" | "authorKind">,
): CircleBranchRow {
  return {
    postKey: POST,
    authorId: null,
    body: null,
    action: null,
    depth: null,
    createdAt: "2026-12-10T05:00:00.000Z",
    visibleAt: null,
    ...over,
  };
}

const PASSERBY: CircleReplyResponder = {
  kind: "passerby",
  id: "pb_001",
  swapped: false,
  aiRepliesInBranch: 0,
};
const HER_RESPONDER: CircleReplyResponder = {
  kind: "her",
  id: HER,
  swapped: false,
  aiRepliesInBranch: 0,
};

function plan(
  over: Partial<Parameters<typeof circleReplyPlan>[0]> = {},
): CircleReplyPlan {
  return circleReplyPlan({
    userId: USER,
    replyId: uuid(1),
    text: "看起來好好吃",
    now: NOW,
    responder: PASSERBY,
    herStanding: null,
    aiRepliesTodayInThread: 0,
    ...over,
  });
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9;
}

// ── 請求 ───────────────────────────────────────────────────────────────────

Deno.test("circleReplyText：去掉頭尾空白後 1–140 字（emoji 算一個）；控制字元、落單代理字元不收", () => {
  assertEquals(circleReplyText("  哈囉  "), "哈囉");
  assertEquals(circleReplyText("　全形空白﻿"), "全形空白");
  assertEquals(circleReplyText("第一行\n第二行\t結尾"), "第一行\n第二行\t結尾");
  assertEquals(circleReplyText("字".repeat(140)), "字".repeat(140));
  // 140 個 emoji：JS 的 length 是 280，DB 的 char_length 是 140，照 DB 數。
  assertEquals(circleReplyText("😀".repeat(140)), "😀".repeat(140));
  assertEquals(circleReplyText("字".repeat(141)), null);
  assertEquals(circleReplyText("😀".repeat(141)), null);
  assertEquals(circleReplyText(""), null);
  assertEquals(circleReplyText(" \n\t　 "), null);
  for (
    const bad of [
      "a\u0000b",
      "a\u0007b",
      "a\u000Bb",
      "a\u001Fb",
      "a\u007Fb",
      "a\u0085",
      "\u0085a",
      "a\u009Fb",
      "a\uD800b",
      "a\uDC00b",
    ]
  ) {
    assertEquals(circleReplyText(bad), null, JSON.stringify(bad));
  }
  assertEquals(circleReplyText(123), null);
  assertEquals(circleReplyText(null), null);
});

Deno.test("頭尾空白：M2 的 CHECK 會去掉的字元，JS 的 trim 都去得掉（送進 DB 的內文不會被擋成 500）", async () => {
  const sql = await Deno.readTextFile(
    new URL(
      "../../migrations/20261201120000_practice_circle_user_layer.sql",
      import.meta.url,
    ),
  );
  const match = sql.match(/regexp_replace\(p_body, '\^\[([^\]]+)\]\+\|/);
  assert(match, "找不到 M2 的 p_body 去空白規則");
  const cls = match[1];
  assert(cls.startsWith("\\s"), cls);
  const listed = [...cls.slice(2)];
  const chars: string[] = [" ", "\t", "\n", "\r", "\v", "\f"];
  for (let i = 0; i < listed.length; i++) {
    if (listed[i + 1] === "-" && i + 2 < listed.length) {
      const from = listed[i].codePointAt(0)!;
      const to = listed[i + 2].codePointAt(0)!;
      for (let cp = from; cp <= to; cp++) chars.push(String.fromCodePoint(cp));
      i += 2;
    } else {
      chars.push(listed[i]);
    }
  }
  assert(chars.length >= 20, `只讀到 ${chars.length} 個字元`);
  for (const ch of chars) {
    const hex = ch.codePointAt(0)!.toString(16);
    assertEquals(circleReplyText(`${ch}好${ch}`), "好", `U+${hex}`);
  }
});

Deno.test("parseCircleReplyRequest：貼文、全域留言、分支節點三種對象；格式不對回 null", () => {
  const id = uuid(1);
  const base = { replyId: id, postKey: POST, body: " 好吃嗎 " };
  assertEquals(parseCircleReplyRequest({ ...base, parentKey: POST }), {
    replyId: id,
    postKey: POST,
    parentRef: POST,
    parent: { kind: "post" },
    text: "好吃嗎",
  });
  assertEquals(
    parseCircleReplyRequest({ ...base, parentKey: `${POST}#w1.12` }),
    {
      replyId: id,
      postKey: POST,
      parentRef: `${POST}#w1.12`,
      parent: { kind: "comment", key: `${POST}#w1.12` },
      text: "好吃嗎",
    },
  );
  assertEquals(
    parseCircleReplyRequest({ ...base, parentKey: `u:${uuid(2)}` }),
    {
      replyId: id,
      postKey: POST,
      parentRef: `u:${uuid(2)}`,
      parent: { kind: "node", id: uuid(2) },
      text: "好吃嗎",
    },
  );
  const bad: Record<string, unknown>[] = [
    { ...base, parentKey: POST, replyId: id.toUpperCase() },
    { ...base, parentKey: POST, replyId: "not-a-uuid" },
    { ...base, parentKey: POST, replyId: undefined },
    // 日期不是真的日期、slot 不是 0／1、不是貼文鍵。
    {
      ...base,
      postKey: "c:pb_001:2026-02-30:0",
      parentKey: "c:pb_001:2026-02-30:0",
    },
    {
      ...base,
      postKey: "c:pb_001:2026-12-10:2",
      parentKey: "c:pb_001:2026-12-10:2",
    },
    { ...base, postKey: "pb_001", parentKey: "pb_001" },
    // 別串的貼文與留言、波次與編號的格式。
    { ...base, parentKey: "c:pb_002:2026-12-10:0" },
    { ...base, parentKey: "c:pb_002:2026-12-10:0#w1.1" },
    { ...base, parentKey: `${POST}#w3.1` },
    { ...base, parentKey: `${POST}#w1.0` },
    { ...base, parentKey: `${POST}#w1.01` },
    { ...base, parentKey: `${POST}#w1.1000` },
    { ...base, parentKey: `${POST}#` },
    { ...base, parentKey: `u:${uuid(2).toUpperCase()}` },
    { ...base, parentKey: `u:${uuid(2)}x` },
    { ...base, parentKey: 42 },
    { ...base, parentKey: POST, body: "   " },
    { ...base, parentKey: POST, body: "字".repeat(141) },
    { ...base, parentKey: POST, body: 5 },
    { replyId: id, postKey: POST, parentKey: POST },
  ];
  for (const body of bad) {
    assertEquals(parseCircleReplyRequest(body), null, JSON.stringify(body));
  }
});

// ── 額度 ───────────────────────────────────────────────────────────────────

Deno.test("每日額度：依方案 5／20／40；測試帳號 100（DB 的硬上限）；台北午夜重置", () => {
  assertEquals(
    [
      circleReplyDailyQuota("free", false),
      circleReplyDailyQuota("starter", false),
      circleReplyDailyQuota("essential", false),
    ],
    [5, 20, 40],
  );
  for (const tier of ["free", "starter", "essential"] as const) {
    assertEquals(circleReplyDailyQuota(tier, true), 100);
  }
  // 台北 23:50 → 隔天 00:00；剛好 00:00 → 下一個午夜；跨年。
  assertEquals(
    circleReplyQuotaResetsAt(new Date("2026-12-10T15:50:00Z")),
    "2026-12-10T16:00:00.000Z",
  );
  assertEquals(
    circleReplyQuotaResetsAt(new Date("2026-12-10T16:00:00Z")),
    "2026-12-11T16:00:00.000Z",
  );
  assertEquals(
    circleReplyQuotaResetsAt(new Date("2026-12-31T16:30:00Z")),
    "2027-01-01T16:00:00.000Z",
  );
  assertEquals(
    circleTaipeiDayStartMs(new Date("2026-12-10T15:50:00Z")),
    Date.parse("2026-12-09T16:00:00Z"),
  );
});

// ── 她的作息與關係 ───────────────────────────────────────────────────────────

Deno.test("她的作息：上班看作息表的安靜時段；夜貓型看深夜是不是她的工作時段，或生活習慣有熬夜、深夜、輪班補眠", () => {
  // 001 空服員：早上到下午安靜，沒有夜貓習慣。
  const attendantQuiet = ["morning", "noon", "afternoon"] as const;
  assertEquals(circleHerRhythm("practice_girl_001", "morning"), {
    working: true,
    quietDayParts: attendantQuiet,
    nightOwl: false,
  });
  assertEquals(circleHerRhythm("practice_girl_001", "evening"), {
    working: false,
    quietDayParts: attendantQuiet,
    nightOwl: false,
  });
  // 086 調酒師：晚上與深夜上班。
  assertEquals(circleHerRhythm("practice_girl_086", "late_night"), {
    working: true,
    quietDayParts: ["evening", "late_night"],
    nightOwl: true,
  });
  // 005「熬夜趕稿」、003「下班補眠」、067「深夜聽歌」、071「整理照片到半夜」。
  for (
    const id of [
      "practice_girl_005",
      "practice_girl_003",
      "practice_girl_067",
      "practice_girl_071",
    ]
  ) {
    assert(circleHerRhythm(id, "noon").nightOwl, id);
  }
  // 017「輪班補眠」靠補眠算；030「輪班」、092「藥局輪班」單獨不算（輪的可能是早班）。
  assert(circleHerRhythm("practice_girl_017", "noon").nightOwl);
  assertEquals(circleHerRhythm("practice_girl_030", "noon").nightOwl, false);
  assertEquals(circleHerRhythm("practice_girl_092", "noon").nightOwl, false);
  // 065「週末補眠」是平日忙，不是晚睡。
  assertEquals(circleHerRhythm("practice_girl_065", "noon").nightOwl, false);
  assertEquals(circleHerRhythm("practice_girl_999", "noon"), {
    working: false,
    quietDayParts: [],
    nightOwl: false,
  });
});

Deno.test("她的關係（3.2）：沒聊過或還在建立熟悉＝陌生；可以聊個人＝personal；可以曖昧＝flirt；guarded／annoyed 另記", () => {
  const stranger = { relationship: "stranger", guarded: false };
  const personal = { relationship: "personal", guarded: false };
  const flirt = { relationship: "flirt", guarded: false };
  assertEquals(circleHerStandingOf(null), stranger);
  assertEquals(
    circleHerStandingOf({ familiarity_score: 39, temperature_score: 90 }),
    stranger,
  );
  assertEquals(
    circleHerStandingOf({ familiarity_score: 40, temperature_score: 49 }),
    personal,
  );
  assertEquals(
    circleHerStandingOf({ familiarity_score: 40, temperature_score: 50 }),
    flirt,
  );
  // 熟悉度讀不到當陌生；溫度讀不到當 0。
  assertEquals(
    circleHerStandingOf({ familiarity_score: null, temperature_score: 90 }),
    stranger,
  );
  assertEquals(
    circleHerStandingOf({ familiarity_score: "80", temperature_score: 90 }),
    stranger,
  );
  assertEquals(
    circleHerStandingOf({ familiarity_score: 80, temperature_score: null }),
    personal,
  );
  assertEquals(
    circleHerStandingOf({
      familiarity_score: 80,
      temperature_score: 80,
      partner_mood: "guarded",
    }),
    { relationship: "flirt", guarded: true },
  );
  assertEquals(
    circleHerStandingOf({
      familiarity_score: 10,
      temperature_score: 10,
      partner_mood: "annoyed",
    }),
    { relationship: "stranger", guarded: true },
  );
  assertEquals(
    circleHerStandingOf({
      familiarity_score: 80,
      temperature_score: 80,
      partner_mood: "curious",
    }),
    flirt,
  );
});

Deno.test("她的關係：同一位她有好幾條時挑最近更新的；時間讀不到的排最後；沒有列當陌生", () => {
  assertEquals(circleHerStandingFromRows([]), {
    relationship: "stranger",
    guarded: false,
  });
  assertEquals(
    circleHerStandingFromRows([
      {
        familiarity_score: 80,
        temperature_score: 80,
        updated_at: "2026-12-01T00:00:00Z",
      },
      {
        familiarity_score: 60,
        temperature_score: 10,
        updated_at: "2026-12-09T00:00:00Z",
      },
      { familiarity_score: 10, temperature_score: 10, updated_at: "壞掉" },
      { familiarity_score: 10, temperature_score: 10 },
    ]),
    { relationship: "personal", guarded: false },
  );
  // 全部讀不到時間：取第一條。
  assertEquals(
    circleHerStandingFromRows([
      { familiarity_score: 80, temperature_score: 80, updated_at: null },
      { familiarity_score: 10, temperature_score: 10, updated_at: null },
    ]),
    { relationship: "flirt", guarded: false },
  );
});

// ── 誰來回 ─────────────────────────────────────────────────────────────────

Deno.test("circleResponderKindOf：看帳號 id 的前綴", () => {
  assertEquals(circleResponderKindOf(HER), "her");
  assertEquals(circleResponderKindOf("pb_001"), "passerby");
  assertEquals(circleResponderKindOf("city_food"), "city");
  assertEquals(circleResponderKindOf("user"), null);
  assertEquals(circleResponderKindOf("pb_1"), null);
});

Deno.test("誰來回（7.3）：她的貼文是她、城市帳號的是它（不插話）、AI 的回覆是那位 AI（深度加一）", () => {
  const commenters = [
    comment(1, null, "passerby", "pb_002", HER_POST),
    comment(2, null, "passerby", "pb_003", HER_POST),
  ];
  for (let i = 0; i < 200; i++) {
    assertEquals(
      circleReplyResponder({
        userId: USER,
        replyId: uuid(i),
        postKey: HER_POST,
        target: {
          kind: "post",
          postAuthor: { kind: "her", id: HER },
          comments: commenters,
        },
      }),
      { kind: "her", id: HER, swapped: false, aiRepliesInBranch: 0 },
    );
    assertEquals(
      circleReplyResponder({
        userId: USER,
        replyId: uuid(i),
        postKey: "c:city_food:2026-12-10:0",
        target: {
          kind: "post",
          postAuthor: { kind: "city", id: "city_food" },
          comments: [
            comment(1, null, "passerby", "pb_002", "c:city_food:2026-12-10:0"),
          ],
        },
      }),
      { kind: "city", id: "city_food", swapped: false, aiRepliesInBranch: 0 },
    );
  }
  const node = row({
    id: uuid(9),
    parentRef: `u:${uuid(8)}`,
    authorKind: "passerby",
    authorId: "pb_004",
    action: "reply",
    body: "哈哈",
    depth: 2,
  });
  assertEquals(
    circleReplyResponder({
      userId: USER,
      replyId: uuid(1),
      postKey: POST,
      target: { kind: "node", node },
    }),
    { kind: "passerby", id: "pb_004", swapped: false, aiRepliesInBranch: 3 },
  );
  assertEquals(
    circleReplyResponder({
      userId: USER,
      replyId: uuid(1),
      postKey: POST,
      target: { kind: "node", node: { ...node, depth: 255 } },
    })?.aiRepliesInBranch,
    255,
  );
});

Deno.test("誰來回：你自己的回覆、不在名冊的 AI、她出現在不是她的貼文、名冊沒有的她，都沒有人回（null）", () => {
  const node = row({
    id: uuid(9),
    parentRef: POST,
    authorKind: "passerby",
    authorId: "pb_004",
    action: "reply",
    body: "哈哈",
    depth: 0,
  });
  const responder = (target: Parameters<typeof circleReplyResponder>[0]) =>
    circleReplyResponder(target);
  assertEquals(
    responder({
      userId: USER,
      replyId: uuid(1),
      postKey: POST,
      target: {
        kind: "node",
        node: { ...node, authorKind: "user", authorId: null },
      },
    }),
    null,
  );
  assertEquals(
    responder({
      userId: USER,
      replyId: uuid(1),
      postKey: POST,
      target: { kind: "node", node: { ...node, authorId: "pb_999" } },
    }),
    null,
  );
  assertEquals(
    responder({
      userId: USER,
      replyId: uuid(1),
      postKey: POST,
      target: { kind: "node", node: { ...node, authorKind: "her", authorId: HER } },
    }),
    null,
  );
  assertEquals(
    responder({
      userId: USER,
      replyId: uuid(1),
      postKey: "g:practice_girl_999:2026-12-10:0",
      target: {
        kind: "post",
        postAuthor: { kind: "her", id: "practice_girl_999" },
        comments: [],
      },
    }),
    null,
  );
  // 她只回自己的貼文：別的她的貼文底下也不行。
  assertEquals(
    responder({
      userId: USER,
      replyId: uuid(1),
      postKey: "g:practice_girl_002:2026-12-10:0",
      target: { kind: "node", node: { ...node, authorKind: "her", authorId: HER } },
    }),
    null,
  );
});

Deno.test("路人貼文：約 15% 換成同串另一位留言者；不是她的貼文不換成她；同一則重送結果不變", () => {
  const comments = [
    comment(1, null, "passerby", "pb_002"),
    comment(2, 1, "passerby", "pb_003"),
    comment(3, null, "passerby", "pb_001"),
    comment(4, 3, "her", HER),
  ];
  const samples = 2000;
  let swaps = 0;
  const seen = new Set<string>();
  for (let i = 0; i < samples; i++) {
    const input = {
      userId: USER,
      replyId: uuid(i),
      postKey: POST,
      target: {
        kind: "post" as const,
        postAuthor: { kind: "passerby" as const, id: "pb_001" },
        comments,
      },
    };
    const picked = circleReplyResponder(input)!;
    assertEquals(circleReplyResponder(input), picked);
    assertEquals(picked.aiRepliesInBranch, 0);
    if (picked.swapped) {
      swaps++;
      seen.add(picked.id);
      assert(["pb_002", "pb_003"].includes(picked.id), picked.id);
    } else {
      assertEquals(picked.id, "pb_001");
    }
  }
  assert(swaps > samples * 0.12 && swaps < samples * 0.18, `${swaps}`);
  assertEquals([...seen].sort(), ["pb_002", "pb_003"]);
});

Deno.test("回留言：那則的作者，約 15% 換成同一子串（同一則頂層留言底下）的另一人", () => {
  const comments = [
    comment(1, null, "passerby", "pb_002"),
    comment(2, 1, "passerby", "pb_003"),
    comment(3, 2, "passerby", "pb_004"),
    comment(4, null, "passerby", "pb_005"),
    comment(5, 4, "city", "city_food"),
  ];
  let swaps = 0;
  const seen = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const picked = circleReplyResponder({
      userId: USER,
      replyId: uuid(i),
      postKey: POST,
      target: { kind: "comment", comment: comments[1], comments },
    })!;
    if (picked.swapped) {
      swaps++;
      seen.add(picked.id);
    } else {
      assertEquals([picked.kind, picked.id], ["passerby", "pb_003"]);
    }
  }
  assert(swaps > 240 && swaps < 360, `${swaps}`);
  // 同一子串是 1、2、3（pb_005 與 city_food 在另一則頂層底下）。
  assertEquals([...seen].sort(), ["pb_002", "pb_004"]);

  // 回城市帳號的留言：回應者是城市帳號（換人時是同一子串的 pb_005）。
  for (let i = 0; i < 200; i++) {
    const picked = circleReplyResponder({
      userId: USER,
      replyId: uuid(i),
      postKey: POST,
      target: { kind: "comment", comment: comments[4], comments },
    })!;
    assertEquals(
      picked.swapped ? ["passerby", "pb_005"] : ["city", "city_food"],
      [picked.kind, picked.id],
    );
  }
});

Deno.test("回她在別人貼文底下的留言（第一期不會有）：她不回；換人時換成同一子串的路人", () => {
  const comments = [
    comment(1, null, "passerby", "pb_002"),
    comment(2, 1, "her", HER),
  ];
  let nulls = 0;
  for (let i = 0; i < 400; i++) {
    const picked = circleReplyResponder({
      userId: USER,
      replyId: uuid(i),
      postKey: POST,
      target: { kind: "comment", comment: comments[1], comments },
    });
    if (picked === null) {
      nulls++;
    } else {
      assertEquals([picked.id, picked.swapped], ["pb_002", true]);
    }
  }
  assert(nulls > 300, `${nulls}`);
});

// ── 決策閘與延遲 ───────────────────────────────────────────────────────────

Deno.test("粗俗詞直接 ignore，對她另記 boundary；歧視貶稱所有人 ignore 並記 public_hostile；兩個都命中兩個都記；沒有回應者是 ignore", () => {
  const crudeHer = plan({
    text: "婊子",
    responder: HER_RESPONDER,
    herStanding: { relationship: "flirt", guarded: false },
  });
  assertEquals(
    [crudeHer.decision, crudeHer.boundary, crudeHer.publicHostile, crudeHer.ai],
    ["ignore", true, false, null],
  );
  const crudePasserby = plan({ text: "婊子" });
  assertEquals(
    [
      crudePasserby.decision,
      crudePasserby.boundary,
      crudePasserby.publicHostile,
      crudePasserby.ai,
    ],
    ["ignore", false, false, null],
  );
  for (const responder of [HER_RESPONDER, PASSERBY, null]) {
    const hostile = plan({
      text: "你這個智障",
      responder,
      herStanding: responder?.kind === "her"
        ? { relationship: "flirt", guarded: false }
        : null,
    });
    assertEquals(
      [hostile.decision, hostile.boundary, hostile.publicHostile, hostile.ai],
      ["ignore", false, true, null],
      String(responder?.kind),
    );
  }
  // 粗俗詞與歧視貶稱同時命中：兩個都記，對她的 boundary 不因為有貶稱就不記（預審 P2-1）。
  for (const text of ["智障婊子", "母豬婊子", "你這個騷貨母豬"]) {
    const both = plan({
      text,
      responder: HER_RESPONDER,
      herStanding: { relationship: "flirt", guarded: false },
    });
    assertEquals(
      [both.decision, both.boundary, both.publicHostile, both.ai],
      ["ignore", true, true, null],
      text,
    );
    const bothPasserby = plan({ text });
    assertEquals(
      [
        bothPasserby.decision,
        bothPasserby.boundary,
        bothPasserby.publicHostile,
        bothPasserby.ai,
      ],
      ["ignore", false, true, null],
      text,
    );
  }
  const nobody = plan({ responder: null });
  assertEquals(
    [nobody.decision, nobody.boundary, nobody.publicHostile, nobody.ai],
    ["ignore", false, false, null],
  );
  // 今天這一串 AI 已經回了 6 次：ignore。
  for (let i = 0; i < 50; i++) {
    const capped = plan({ replyId: uuid(i), aiRepliesTodayInThread: 6 });
    assertEquals([capped.decision, capped.ai], ["ignore", null]);
  }
});

Deno.test("hasDesireTerm：打炮、打砲、約炮、約砲、做愛（含簡體）照詞表的正規化比對，空白、零寬字元或控制字元拆開也算；其他粗話與正常留言不算（#184）", () => {
  for (
    const text of [
      "今晚打炮嗎",
      "要不要打 炮",
      "打砲",
      "約砲嗎",
      "约炮",
      "我也想學做愛心便當",
      "做爱",
      // 零寬空白、word joiner、ZWJ 與控制字元拆開的（#184 預審 P3-1）。
      "今晚約\u200b炮嗎",
      "打\u2060炮",
      "做\u200d愛",
      "約\u0007砲",
      // 詞表的排除（做愛心、做愛玉、做愛爾蘭、打炮仗，#192 主審第 1 輪）不套在這裡：只用來擋按讚，
      // 寧寬勿窄。
      "一起做愛玉冰",
      "我們來做愛爾蘭咖啡",
      "過年會打炮仗嗎",
    ]
  ) {
    assert(hasDesireTerm(text), text);
  }
  for (const text of ["看起來好好吃", "婊子", "放鞭炮", "打卡", "愛心便當"]) {
    assert(!hasDesireTerm(text), text);
  }
});

Deno.test("欲望詞不算粗俗詞（#184）：不直接不回、不記越界；決策閘抽到「只按讚」改成不回，其他跟沒有欲望詞時逐欄一樣；還有別的粗話時照舊不回、對她記越界", () => {
  const standingFor = (responder: CircleReplyResponder) =>
    responder.kind === "her"
      ? { relationship: "flirt" as const, guarded: false }
      : null;
  const counts = { reply: 0, like: 0, ignore: 0 };
  for (
    const text of [
      "我也想學做愛心便當",
      "今晚約炮嗎",
      "要不要打 炮",
      "約砲嗎",
      "今晚約\u200b炮嗎",
    ]
  ) {
    for (const responder of [HER_RESPONDER, PASSERBY]) {
      for (let i = 0; i < 200; i++) {
        const over = {
          replyId: uuid(i),
          responder,
          herStanding: standingFor(responder),
        };
        const result = plan({ ...over, text });
        // 決策閘與延遲只看種子，不看內文：同一個 replyId 換成沒有欲望詞的留言，就是決策閘原本抽到的。
        const control = plan({ ...over, text: "看起來好好吃" });
        counts[control.decision]++;
        if (control.decision === "like") {
          assertEquals(result, {
            ...control,
            decision: "ignore",
            ai: null,
            delayMinutes: null,
          }, `${text} ${responder.kind} ${i}`);
        } else {
          assertEquals(result, control, `${text} ${responder.kind} ${i}`);
        }
        assertEquals([result.boundary, result.publicHostile], [false, false]);
      }
    }
  }
  assert(
    counts.reply > 0 && counts.like > 0 && counts.ignore > 0,
    JSON.stringify(counts),
  );

  // 欲望詞之外還有粗話：抽掉欲望詞之後還命中，照舊直接不回、對她記越界。
  for (const text of ["約炮嗎婊子", "想跟妳做愛，騷貨", "打炮 幹妳"]) {
    for (const responder of [HER_RESPONDER, PASSERBY]) {
      for (let i = 0; i < 20; i++) {
        const result = plan({
          text,
          responder,
          replyId: uuid(i),
          herStanding: standingFor(responder),
        });
        assertEquals(
          [result.decision, result.boundary, result.publicHostile, result.ai],
          ["ignore", responder.kind === "her", false, null],
          `${text} ${responder.kind} ${i}`,
        );
      }
    }
  }
});

Deno.test("欲望詞加歧視貶稱、沒有別的粗話（#184 預審 P3-2，Bruce 選定照新的）：跟只有貶稱的一樣，公開敵意、直接不回、不記越界", () => {
  for (const responder of [HER_RESPONDER, PASSERBY]) {
    for (let i = 0; i < 20; i++) {
      const over = {
        responder,
        replyId: uuid(i),
        herStanding: responder.kind === "her"
          ? { relationship: "flirt" as const, guarded: false }
          : null,
      };
      // 只有貶稱的對照組；有欲望詞的整筆結果都要跟它一樣。
      const slurOnly = plan({ ...over, text: "你這個母豬" });
      assertEquals(
        [
          slurOnly.decision,
          slurOnly.boundary,
          slurOnly.publicHostile,
          slurOnly.ai,
        ],
        ["ignore", false, true, null],
        `${responder.kind} ${i}`,
      );
      for (const text of ["約炮嗎母豬", "今晚打 炮嗎母豬"]) {
        assertEquals(
          plan({ ...over, text }),
          slurOnly,
          `${text} ${responder.kind} ${i}`,
        );
      }
    }
  }
});

Deno.test("送出時判粗話跟足跡同一套（#184 主審第 1 輪）：英文粗話後面接變音符號、零寬字元或控制字元拆開的粗話（含旁邊有欲望詞的），她一律不回、不會只按讚，對她記越界；路人不回、不記越界", () => {
  const herStanding = { relationship: "flirt" as const, guarded: false };
  // 對照組：同樣的種子換成正常留言，她與路人都抽得到回覆和只按讚，確定下面的不回不是種子剛好。
  const control = { reply: 0, like: 0 };
  for (let i = 0; i < 80; i++) {
    for (const responder of [HER_RESPONDER, PASSERBY]) {
      const clean = plan({
        replyId: uuid(i),
        responder,
        herStanding: responder.kind === "her" ? herStanding : null,
      });
      if (clean.decision !== "ignore") control[clean.decision]++;
    }
  }
  assert(control.reply > 0 && control.like > 0, JSON.stringify(control));
  for (
    const text of [
      "FUCK YOU´",
      "FUCK YOU ¯\\_(ツ)_/¯",
      "FUCK YOU\u200b\u0301",
      "今晚約炮嗎，婊\u200b子",
      "婊\u200b子",
      "婊\u0001子",
    ]
  ) {
    for (let i = 0; i < 80; i++) {
      const her = plan({
        text,
        replyId: uuid(i),
        responder: HER_RESPONDER,
        herStanding,
      });
      assertEquals(
        [her.decision, her.boundary, her.publicHostile, her.ai],
        ["ignore", true, false, null],
        `${JSON.stringify(text)} her ${i}`,
      );
      const passerby = plan({ text, replyId: uuid(i) });
      assertEquals(
        [
          passerby.decision,
          passerby.boundary,
          passerby.publicHostile,
          passerby.ai,
        ],
        ["ignore", false, false, null],
        `${JSON.stringify(text)} passerby ${i}`,
      );
    }
  }
});

Deno.test("路人：決策閘拿名冊的 replyRate 與作息；說 reply 或 like 時 AI 列帶回應者、深度、顯示時刻；同一則重送結果不變", () => {
  const passerby = circlePasserby("pb_001")!;
  const decisions = new Set<string>();
  for (let i = 0; i < 400; i++) {
    const result = plan({ replyId: uuid(i) });
    assertEquals(plan({ replyId: uuid(i) }), result);
    const gate = circleReplyGate({
      userId: USER,
      replyId: uuid(i),
      responderKind: "passerby",
      passerbyReplyRate: passerby.replyRate,
      nightOwl: passerby.traits.includes("night_owl"),
      dayPart: "afternoon",
      aiRepliesInBranch: 0,
      aiRepliesTodayInThread: 0,
      crude: false,
      hostile: false,
    });
    assertEquals(result.decision, gate.decision);
    assert(close(result.replyProbability, gate.replyProbability));
    decisions.add(result.decision);
    if (result.decision === "ignore") {
      assertEquals([result.ai, result.delayMinutes], [null, null]);
      continue;
    }
    assertEquals(result.ai?.action, result.decision);
    assertEquals(
      [result.ai?.authorKind, result.ai?.authorId, result.ai?.depth],
      ["passerby", "pb_001", 0],
    );
    const minutes = (Date.parse(result.ai!.visibleAt) - NOW.getTime()) /
      60_000;
    assertEquals(minutes, result.delayMinutes);
    // 白天的路人 1–30 分鐘。
    assert(minutes >= 1 && minutes <= 30, `${minutes}`);
  }
  assertEquals([...decisions].sort(), ["ignore", "like", "reply"]);
});

Deno.test("深度遞減：回 AI 給你的回覆時，深度帶進決策閘、也存成 AI 列的深度", () => {
  const deep = { ...PASSERBY, aiRepliesInBranch: 3 };
  for (let i = 0; i < 200; i++) {
    const result = plan({ replyId: uuid(i), responder: deep });
    const base = plan({ replyId: uuid(i) });
    assert(close(result.replyProbability, base.replyProbability * 0.45));
    if (result.ai) assertEquals(result.ai.depth, 3);
  }
});

Deno.test("她：機率看關係（guarded 降到最低列）、上班時打六折而且延到下班後；深夜作息規律延到隔天早上，夜貓型很快", () => {
  // 001 空服員，台北 09:30（早上，上班中）。
  const morning = new Date("2026-12-10T01:30:00Z");
  for (let i = 0; i < 200; i++) {
    const flirt = plan({
      replyId: uuid(i),
      now: morning,
      responder: HER_RESPONDER,
      herStanding: { relationship: "flirt", guarded: false },
    });
    assert(close(flirt.replyProbability, 0.75 * 0.6), `${flirt.replyProbability}`);
    if (flirt.ai) {
      const minutes = (Date.parse(flirt.ai.visibleAt) - morning.getTime()) /
        60_000;
      // 她早上到下午都在飛，延到這一段結束（17:00，傍晚不安靜）之後：17:00–19:00。
      assert(minutes >= 450 && minutes <= 570, `${minutes}`);
    }
    const guarded = plan({
      replyId: uuid(i),
      now: morning,
      responder: HER_RESPONDER,
      herStanding: { relationship: "flirt", guarded: true },
    });
    assert(close(guarded.replyProbability, 0.1 * 0.6));
    const stranger = plan({
      replyId: uuid(i),
      responder: HER_RESPONDER,
      herStanding: null,
    });
    // 台北 15:30：001 還在上班。
    assert(close(stranger.replyProbability, 0.35 * 0.6));
  }
  // 台北 01:00（深夜）：001 作息規律，延到早上 8 點之後；086 調酒師是夜貓，5–30 分鐘。
  const late = new Date("2026-12-10T17:00:00Z");
  const owl: CircleReplyResponder = { ...HER_RESPONDER, id: "practice_girl_086" };
  let regular = 0;
  let owls = 0;
  for (let i = 0; i < 400; i++) {
    const a = plan({
      replyId: uuid(i),
      now: late,
      responder: HER_RESPONDER,
      herStanding: { relationship: "flirt", guarded: false },
    });
    if (a.ai) {
      regular++;
      const minutes = (Date.parse(a.ai.visibleAt) - late.getTime()) / 60_000;
      assert(minutes >= 7 * 60 && minutes <= 9 * 60, `${minutes}`);
    }
    const b = plan({
      replyId: uuid(i),
      now: late,
      responder: owl,
      herStanding: { relationship: "flirt", guarded: false },
    });
    if (b.ai) {
      owls++;
      const minutes = (Date.parse(b.ai.visibleAt) - late.getTime()) / 60_000;
      assert(minutes >= 5 && minutes <= 30, `${minutes}`);
    }
  }
  assert(regular > 0 && owls > 0);
});

Deno.test("每一位她、白天每個時刻（整點、半點、59 分）：上班中延到這一段安靜時段結束，回覆出現時她已經下班；下班已經是深夜的照深夜那一欄；不上班 10–90 分鐘", () => {
  const LATE = new Set(["late_night", "dawn"]);
  let working = 0;
  let lateEnds = 0;
  for (const girl of GIRL_PROFILES) {
    for (let hour = 7; hour < 23; hour++) {
      for (const minute of [0, 30, 59]) {
        // 台北 2026-12-10 hour:minute。
        const now = new Date(Date.UTC(2026, 11, 9, hour + 16, minute));
        const today = taipeiTimeContextFor(now);
        assertEquals([today.isoDate, today.hour, today.minute], [
          "2026-12-10",
          hour,
          minute,
        ]);
        const rhythm = circleHerRhythm(girl.profileId, today.dayPart);
        for (let i = 0; i < 4; i++) {
          const minutes = circleReplyDelayMinutes({
            userId: USER,
            replyId: uuid(i),
            responderKind: "her",
            dayPart: today.dayPart,
            taipeiHour: hour,
            taipeiMinute: minute,
            nightOwl: rhythm.nightOwl,
            herQuietDayParts: rhythm.quietDayParts,
          });
          const label = `${girl.profileId} ${hour}:${minute} ${minutes}`;
          assert(minutes >= 1 && minutes <= CIRCLE_REPLY_DELAY_MAX_MINUTES, label);
          if (!rhythm.working) {
            assert(minutes >= 10 && minutes <= 90, label);
            continue;
          }
          working++;
          const shown = taipeiTimeContextFor(
            new Date(now.getTime() + minutes * 60_000),
          );
          const sameDay = shown.isoDate === today.isoDate;
          if (sameDay && !LATE.has(shown.dayPart)) {
            // 白天下班：出現時已經不在她的安靜時段；最多比下班晚 2 小時（往回推 121 分鐘，
            // 要嘛還沒送出，要嘛她還在上班）。
            assert(!rhythm.quietDayParts.includes(shown.dayPart), label);
            const back = taipeiTimeContextFor(
              new Date(now.getTime() + (minutes - 121) * 60_000),
            );
            assert(
              minutes < 121 || rhythm.quietDayParts.includes(back.dayPart),
              label,
            );
            continue;
          }
          lateEnds++;
          if (rhythm.nightOwl) {
            // 夜貓型：23 點下班後 5–30 分鐘。
            assert(sameDay && shown.hour === 23, label);
            assert(shown.minute >= 5 && shown.minute <= 30, label);
          } else {
            // 作息規律：隔天早上 8–10 點；從傍晚算超過 14 小時的照上限。
            assert(!sameDay, label);
            const clock = shown.hour * 60 + shown.minute;
            assert(
              (clock >= 8 * 60 && clock <= 10 * 60) ||
                minutes === CIRCLE_REPLY_DELAY_MAX_MINUTES,
              label,
            );
          }
        }
      }
    }
  }
  assert(working > 0 && lateEnds > 0, `${working} ${lateEnds}`);
});

Deno.test("顯示時刻一律落在 M2 收的時間窗裡（現在往前 5 分鐘到往後 15 小時）", () => {
  const responders: CircleReplyResponder[] = [
    HER_RESPONDER,
    { ...HER_RESPONDER, id: "practice_girl_086" },
    // 傍晚上班的髮型師、傍晚到晚上上課的家教（下班已經是深夜）。
    { ...HER_RESPONDER, id: "practice_girl_083" },
    { ...HER_RESPONDER, id: "practice_girl_085" },
    PASSERBY,
    { ...PASSERBY, id: "pb_012" },
    { kind: "city", id: "city_food", swapped: false, aiRepliesInBranch: 0 },
  ];
  for (let hour = 0; hour < 24; hour++) {
    const now = new Date(Date.UTC(2026, 11, 10, hour, 7));
    for (const responder of responders) {
      for (let i = 0; i < 30; i++) {
        const result = plan({
          replyId: uuid(hour * 100 + i),
          now,
          responder,
          herStanding: responder.kind === "her"
            ? { relationship: "flirt", guarded: false }
            : null,
        });
        if (!result.ai) continue;
        const minutes = (Date.parse(result.ai.visibleAt) - now.getTime()) /
          60_000;
        assert(minutes >= -CIRCLE_CLOCK_SKEW_MINUTES, `${minutes}`);
        assert(minutes <= CIRCLE_AI_REPLY_VISIBLE_MAX_AHEAD_MINUTES, `${minutes}`);
      }
    }
  }
});

Deno.test("今天這一串 AI 回了幾次：只數這串、今天（台北日）建立的 AI 回覆；按讚、你自己的、別串、昨天的不算", () => {
  const now = new Date("2026-12-10T15:50:00Z"); // 台北 23:50
  const ai = (id: number, over: Partial<CircleBranchRow> = {}) =>
    row({
      id: uuid(id),
      parentRef: `u:${uuid(100)}`,
      authorKind: "passerby",
      authorId: "pb_001",
      action: "reply",
      body: "嗨",
      depth: 0,
      createdAt: "2026-12-10T03:00:00.000Z",
      ...over,
    });
  const rows = [
    row({ id: uuid(100), parentRef: POST, authorKind: "user", body: "你好" }),
    ai(1),
    ai(2, { createdAt: "2026-12-09T16:00:00.000Z" }), // 台北今天 00:00
    ai(3, { createdAt: "2026-12-09T15:59:59.000Z" }), // 台北昨天 23:59:59
    ai(4, { action: "like", body: null }),
    ai(5, { postKey: "c:pb_002:2026-12-10:0" }),
  ];
  assertEquals(circleAiRepliesToday(rows, POST, now), 2);
});

// ── 你的分支 ───────────────────────────────────────────────────────────────

Deno.test("你的分支（8.5）：從貼文與看得到的留言往下長；你的回覆底下接 AI、AI 底下接你；接不上的整串略過", () => {
  const visibleComment = `${POST}#w1.2`;
  const t = (minutes: number) =>
    new Date(Date.parse("2026-12-10T05:00:00Z") + minutes * 60_000)
      .toISOString();
  const rows: CircleBranchRow[] = [
    // 你回貼文，路人回你（同一刻建立：你排前面），你再回他，他按你讚。
    row({
      id: uuid(1),
      parentRef: POST,
      authorKind: "user",
      body: "好吃嗎",
      createdAt: t(0),
    }),
    row({
      id: uuid(2),
      parentRef: `u:${uuid(1)}`,
      authorKind: "passerby",
      authorId: "pb_001",
      action: "reply",
      body: "超好吃",
      depth: 0,
      createdAt: t(0),
      visibleAt: t(12),
    }),
    row({
      id: uuid(3),
      parentRef: `u:${uuid(2)}`,
      authorKind: "user",
      body: "在哪",
      createdAt: t(20),
    }),
    row({
      id: uuid(4),
      parentRef: `u:${uuid(3)}`,
      authorKind: "passerby",
      authorId: "pb_001",
      action: "like",
      depth: 1,
      createdAt: t(20),
      visibleAt: t(25),
    }),
    row({
      id: uuid(5),
      parentRef: `u:${uuid(3)}`,
      authorKind: "passerby",
      authorId: "pb_002",
      action: "like",
      depth: 1,
      createdAt: t(20),
      visibleAt: t(26),
    }),
    // 你回看得到的留言。
    row({
      id: uuid(6),
      parentRef: visibleComment,
      authorKind: "user",
      body: "同意",
      createdAt: t(30),
    }),
    // 回的留言已經不顯示：連同底下整串略過。
    row({
      id: uuid(7),
      parentRef: `${POST}#w1.9`,
      authorKind: "user",
      body: "看不到",
      createdAt: t(31),
    }),
    row({
      id: uuid(8),
      parentRef: `u:${uuid(7)}`,
      authorKind: "passerby",
      authorId: "pb_003",
      action: "reply",
      body: "接不上",
      depth: 0,
      createdAt: t(31),
      visibleAt: t(40),
    }),
    // 你回自己的回覆、AI 直接接在貼文底下、AI 接 AI：都不接。
    row({
      id: uuid(9),
      parentRef: `u:${uuid(1)}`,
      authorKind: "user",
      body: "自己回自己",
      createdAt: t(32),
    }),
    row({
      id: uuid(10),
      parentRef: POST,
      authorKind: "passerby",
      authorId: "pb_003",
      action: "reply",
      body: "憑空出現",
      depth: 0,
      createdAt: t(33),
      visibleAt: t(34),
    }),
    row({
      id: uuid(11),
      parentRef: `u:${uuid(2)}`,
      authorKind: "passerby",
      authorId: "pb_003",
      action: "reply",
      body: "AI 接 AI",
      depth: 1,
      createdAt: t(35),
      visibleAt: t(36),
    }),
    // 作者不在名冊：連同你在它底下的回覆一起略過。
    row({
      id: uuid(12),
      parentRef: `u:${uuid(6)}`,
      authorKind: "passerby",
      authorId: "pb_999",
      action: "reply",
      body: "不在名冊",
      depth: 0,
      createdAt: t(30),
      visibleAt: t(41),
    }),
    row({
      id: uuid(13),
      parentRef: `u:${uuid(12)}`,
      authorKind: "user",
      body: "回不在名冊的",
      createdAt: t(42),
    }),
    // AI 的回覆沒有內文：不顯示。
    row({
      id: uuid(14),
      parentRef: `u:${uuid(6)}`,
      authorKind: "passerby",
      authorId: "pb_002",
      action: "reply",
      body: null,
      depth: 0,
      createdAt: t(30),
      visibleAt: t(43),
    }),
    // 別串的列不算。
    row({
      id: uuid(15),
      postKey: "c:pb_002:2026-12-10:0",
      parentRef: "c:pb_002:2026-12-10:0",
      authorKind: "user",
      body: "別串",
      createdAt: t(1),
    }),
  ];
  const views = circleBranchViews({
    postKey: POST,
    rows,
    commentKeys: new Set([visibleComment]),
  });
  const pb001 = circleAuthorView("passerby", "pb_001");
  assertEquals(views, [
    {
      key: `u:${uuid(1)}`,
      parentKey: POST,
      mine: true,
      author: null,
      body: "好吃嗎",
      postedAt: t(0),
      likes: 0,
      likedByMe: false,
      likedBy: null,
    },
    {
      key: `u:${uuid(2)}`,
      parentKey: `u:${uuid(1)}`,
      mine: false,
      author: pb001,
      body: "超好吃",
      postedAt: t(12),
      likes: 0,
      likedByMe: false,
      likedBy: null,
    },
    {
      key: `u:${uuid(3)}`,
      parentKey: `u:${uuid(2)}`,
      mine: true,
      author: null,
      body: "在哪",
      postedAt: t(20),
      // 兩個 AI 按讚的列（同一則只會有一個回應，這裡測防呆）：只算第一個。
      likes: 1,
      likedByMe: false,
      likedBy: pb001,
    },
    {
      key: `u:${uuid(6)}`,
      parentKey: visibleComment,
      mine: true,
      author: null,
      body: "同意",
      postedAt: t(30),
      likes: 0,
      likedByMe: false,
      likedBy: null,
    },
  ]);
  // 沒有看得到的留言時，回留言的那一則也不顯示。
  assertEquals(
    circleBranchViews({ postKey: POST, rows, commentKeys: new Set() }).map((
      v,
    ) => v.key),
    [`u:${uuid(1)}`, `u:${uuid(2)}`, `u:${uuid(3)}`],
  );
});

Deno.test("你的分支的靜音（PR-7d）：被靜音帳號給你的回覆與按讚不顯示，接在它底下的你的回覆跟著不顯示；你自己的照常；空的名單跟沒給一樣", () => {
  const t = (minutes: number) =>
    new Date(Date.parse("2026-12-10T05:00:00Z") + minutes * 60_000)
      .toISOString();
  const rows: CircleBranchRow[] = [
    row({ id: uuid(1), parentRef: POST, authorKind: "user", body: "好吃嗎", createdAt: t(0) }),
    row({
      id: uuid(2),
      parentRef: `u:${uuid(1)}`,
      authorKind: "passerby",
      authorId: "pb_001",
      action: "reply",
      body: "超好吃",
      depth: 0,
      createdAt: t(0),
      visibleAt: t(12),
    }),
    row({ id: uuid(3), parentRef: `u:${uuid(2)}`, authorKind: "user", body: "在哪", createdAt: t(20) }),
    row({ id: uuid(4), parentRef: POST, authorKind: "user", body: "我也想吃", createdAt: t(30) }),
    row({
      id: uuid(5),
      parentRef: `u:${uuid(4)}`,
      authorKind: "passerby",
      authorId: "pb_002",
      action: "like",
      depth: 0,
      createdAt: t(30),
      visibleAt: t(35),
    }),
    row({
      id: uuid(6),
      parentRef: `u:${uuid(4)}`,
      authorKind: "city",
      authorId: "city_food",
      action: "reply",
      body: "推這家",
      depth: 0,
      createdAt: t(30),
      visibleAt: t(36),
    }),
  ];
  const opts = { postKey: POST, rows, commentKeys: new Set<string>() };
  const all = circleBranchViews(opts);
  assertEquals(all.map((v) => v.key), [1, 2, 3, 4, 6].map((n) => `u:${uuid(n)}`));
  assertEquals(circleBranchViews({ ...opts, mutedAuthors: new Set() }), all);
  // 靜音 pb_001：它的回覆、你回它的那一則都不顯示；你自己回貼文的照常。
  assertEquals(
    circleBranchViews({ ...opts, mutedAuthors: new Set(["pb_001"]) }).map((v) => v.key),
    [1, 4, 6].map((n) => `u:${uuid(n)}`),
  );
  // 靜音 pb_002：它按的讚不算，其他照常。
  const noLike = circleBranchViews({ ...opts, mutedAuthors: new Set(["pb_002"]) });
  const liked = all.find((v) => v.key === `u:${uuid(4)}`)!;
  assertEquals([liked.likes, liked.likedBy], [1, circleAuthorView("passerby", "pb_002")]);
  assertEquals(noLike, all.map((v) =>
    v.key === `u:${uuid(4)}` ? { ...v, likes: 0, likedBy: null } : v
  ));
  // 城市帳號也一樣。
  assertEquals(
    circleBranchViews({ ...opts, mutedAuthors: new Set(["city_food"]) }).map((v) => v.key),
    [1, 2, 3, 4].map((n) => `u:${uuid(n)}`),
  );
});

Deno.test("你參與的子串（8.3，PR-7e）：分支接在哪幾則留言底下，換成那幾則所在的頂層留言；回貼文本身與 AI 的列不算；接不上的不算", () => {
  const comments = [
    comment(1, null, "passerby", "pb_002"),
    comment(2, 1, "passerby", "pb_003"),
    comment(3, null, "passerby", "pb_004"),
    comment(4, null, "passerby", "pb_005"),
    comment(5, 4, "passerby", "pb_006"),
    comment(6, 5, "passerby", "pb_007"),
  ];
  const key = (n: number) => `${POST}#w1.${n}`;
  const t = (minutes: number) =>
    new Date(Date.parse("2026-12-10T05:00:00.000Z") + minutes * 60_000)
      .toISOString();
  const rows: CircleBranchRow[] = [
    // 回貼文本身：不算任何子串。
    row({ id: uuid(1), parentRef: POST, authorKind: "user", body: "貼文", createdAt: t(1) }),
    // 回二樓（接在一樓底下）：算一樓。
    row({ id: uuid(2), parentRef: key(2), authorKind: "user", body: "回二樓", createdAt: t(2) }),
    // 回六樓（四樓 → 五樓 → 六樓）：往上找到四樓。
    row({ id: uuid(3), parentRef: key(6), authorKind: "user", body: "回六樓", createdAt: t(3) }),
    // AI 回了你在貼文底下的那一則，你再回它：跟上面那一則同一個（回貼文本身），不算。
    row({
      id: uuid(4),
      parentRef: `u:${uuid(1)}`,
      authorKind: "passerby",
      authorId: "pb_008",
      action: "reply",
      body: "嗨",
      depth: 0,
      createdAt: t(1),
      visibleAt: t(5),
    }),
    row({ id: uuid(5), parentRef: `u:${uuid(4)}`, authorKind: "user", body: "回 AI", createdAt: t(6) }),
  ];
  const views = circleBranchViews({
    postKey: POST,
    rows,
    commentKeys: new Set(comments.map((c) => c.key)),
  });
  assertEquals([...circleBranchJoinedRoots(comments, views)].sort(), [1, 4]);
  // 只有 AI 的列（你的回覆不在）或沒有分支：一則都不算。
  assertEquals(
    circleBranchJoinedRoots(comments, views.filter((v) => !v.mine)).size,
    0,
  );
  assertEquals(circleBranchJoinedRoots(comments, []).size, 0);
  // 三樓底下的 AI 回覆、你再回它：跟你回三樓的那一則同一個子串（三樓）。
  const underThree = [
    row({ id: uuid(6), parentRef: key(3), authorKind: "user", body: "回三樓", createdAt: t(7) }),
    row({
      id: uuid(7),
      parentRef: `u:${uuid(6)}`,
      authorKind: "passerby",
      authorId: "pb_008",
      action: "reply",
      body: "對啊",
      depth: 0,
      createdAt: t(7),
      visibleAt: t(8),
    }),
    row({ id: uuid(8), parentRef: `u:${uuid(7)}`, authorKind: "user", body: "再回", createdAt: t(9) }),
  ];
  const underViews = circleBranchViews({
    postKey: POST,
    rows: underThree,
    commentKeys: new Set(comments.map((c) => c.key)),
  });
  assertEquals([...circleBranchJoinedRoots(comments, underViews)], [3]);
  // 回的那則留言已經不顯示（不在這份留言裡）：接不上，不算。
  assertEquals(
    circleBranchJoinedRoots(comments.filter((c) => c.n !== 3), underViews).size,
    0,
  );
});
