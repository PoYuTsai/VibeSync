// 回報與靜音（circle_report.ts，PR-7d）的純函式測試：請求格式、回報對象的分類、靜音套在貼文上
// 的規則，以及跟 M2 的 CHECK 一致（Edge 收的鍵與值 M2 一定收，不會變成寫入失敗的 500；M2 不收
// 的 Edge 先擋成 400）。已靜音清單（PR-7f）的請求與排法也在這裡。零網路、零真 DB。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { CIRCLE_DOMAINS, isCircleDomainCode } from "./circle_content_types.ts";
import {
  CIRCLE_COMMENT_SUFFIX_RE,
  CIRCLE_NODE_REF_RE,
  CIRCLE_POST_KEY_RE,
} from "./circle_reply.ts";
import {
  CIRCLE_ACCOUNT_ID_RE,
  CIRCLE_NO_MUTE,
  circleMuteList,
  type CircleMuteState,
  circlePostMuted,
  circleReportTargetOf,
  parseCircleReportRequest,
} from "./circle_report.ts";
import {
  CIRCLE_MUTED_TOPICS_MAX,
  CIRCLE_REPORT_REASONS,
} from "./circle_user_db_contract.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";

const userLayer = await Deno.readTextFile(
  new URL(
    "../../migrations/20261201120000_practice_circle_user_layer.sql",
    import.meta.url,
  ),
);

/** M2 某支函式的原文（從 CREATE OR REPLACE FUNCTION 到結尾的 $$;）。 */
function functionSource(name: string): string {
  const start = userLayer.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert(start >= 0, `M2 裡沒有 ${name}`);
  const end = userLayer.indexOf("$$;", start);
  assert(end > start, name);
  return userLayer.slice(start, end);
}

/** 原文裡 `~ '...'`（或 `!~ '...'`）的正規式，照出現的順序。 */
function patternsIn(source: string, operator: "~" | "!~"): string[] {
  const op = operator === "~" ? "(?<![!])~" : "!~";
  return [...source.matchAll(new RegExp(`${op}\\s*'([^']+)'`, "g"))].map((m) =>
    m[1]
  );
}

const REPORT_PATTERNS = patternsIn(
  functionSource("insert_practice_circle_report"),
  "~",
);
const MUTE_PATTERNS = patternsIn(functionSource("set_practice_circle_mute"), "!~");

const POST = "c:pb_001:2026-12-10:0";
const NODE = "0b9f6a2e-4c1d-4e8a-9f3b-5d6c7e8f9a0b";

Deno.test("跟 M2 的 CHECK 一致：帳號、分支節點、貼文與留言的鍵的正規式逐字相同", () => {
  assertEquals(REPORT_PATTERNS.length, 3, JSON.stringify(REPORT_PATTERNS));
  assertEquals(MUTE_PATTERNS.length, 2, JSON.stringify(MUTE_PATTERNS));
  const [postOrComment, node, account] = REPORT_PATTERNS;
  const [muteAuthor, muteTopic] = MUTE_PATTERNS;
  assertEquals(CIRCLE_ACCOUNT_ID_RE.source, account);
  assertEquals(CIRCLE_ACCOUNT_ID_RE.source, muteAuthor);
  assertEquals(CIRCLE_NODE_REF_RE.source, node);
  // 貼文鍵後面可以接一段留言的尾巴：`{貼文鍵}(#w波次.編號)?`。
  assertEquals(
    postOrComment,
    `${CIRCLE_POST_KEY_RE.source.slice(0, -1)}(${
      CIRCLE_COMMENT_SUFFIX_RE.source.slice(1, -1)
    })?$`,
  );
  assertEquals(muteTopic, "^D(0[1-9]|1[0-9]|2[0-4])$");
});

Deno.test("Edge 收的回報對象 M2 一定收；M2 不收的 Edge 先擋（400，不會寫到一半才 500）", () => {
  const m2 = REPORT_PATTERNS.map((p) => new RegExp(p));
  const m2Accepts = (key: string) => m2.some((re) => re.test(key));
  const accepted = [
    POST,
    "c:pb_100:2026-12-10:1",
    "c:city_food:2026-01-31:0",
    `g:${GIRL_PROFILES[0].profileId}:2028-02-29:0`,
    `${POST}#w0.1`,
    `${POST}#w1.9`,
    `${POST}#w2.10`,
    `${POST}#w2.999`,
    `u:${NODE}`,
    ...CIRCLE_PASSERSBY.map((p) => p.id),
    ...CIRCLE_CITY_ACCOUNTS.map((c) => c.id),
    ...GIRL_PROFILES.map((g) => g.profileId),
    // 格式對、名冊沒有：Edge 收進來再判斷看不看得到（404），M2 也收。
    "pb_999",
    "city_nowhere",
    "practice_girl_999",
  ];
  for (const key of accepted) {
    assert(circleReportTargetOf(key) !== null, `Edge 要收 ${key}`);
    assert(m2Accepts(key), `M2 要收 ${key}`);
  }
  const rejected = [
    "",
    "nope",
    `${POST} `,
    ` ${POST}`,
    "c:pb_001:2026-02-30:0",
    "c:pb_001:2026-12-10:2",
    "c:PB_001:2026-12-10:0",
    "x:pb_001:2026-12-10:0",
    `${POST}#w0.0`,
    `${POST}#w0.01`,
    `${POST}#w0.1000`,
    `${POST}#w3.1`,
    `${POST}#w0.1#w0.1`,
    `${POST}#`,
    "#w0.1",
    `u:${NODE.toUpperCase()}`,
    `u:${NODE}x`,
    NODE,
    "PB_001",
    "pb_1",
    "pb_0001",
    "city_",
    "city_Food",
    `city_${"a".repeat(33)}`,
    "practice_girl_01",
  ];
  for (const key of rejected) {
    assertEquals(circleReportTargetOf(key), null, `Edge 要擋 ${key}`);
  }
  // M2 只驗格式、不驗日期：Edge 擋的不存在的日期 M2 會收，但 Edge 收的一定是 M2 收的子集。
  assert(m2Accepts("c:pb_001:2026-02-30:0"));
});

Deno.test("話題只收 D01–D24：Edge 認得的領域代碼剛好是 M2 收的那 24 個", () => {
  const m2 = new RegExp(MUTE_PATTERNS[1]);
  const codes = CIRCLE_DOMAINS.map((d) => d.code);
  assertEquals(codes.length, CIRCLE_MUTED_TOPICS_MAX);
  for (const code of codes) {
    assert(isCircleDomainCode(code) && m2.test(code), code);
  }
  for (const code of ["D00", "D25", "D6", "d12", "D012", "V03", ""]) {
    assert(!isCircleDomainCode(code), code);
    assert(!m2.test(code), code);
  }
});

Deno.test("circleReportTargetOf：貼文、留言、分支節點與帳號分得開；留言帶回它的貼文鍵", () => {
  assertEquals(circleReportTargetOf(POST), { kind: "post", postKey: POST });
  assertEquals(circleReportTargetOf(`${POST}#w1.12`), {
    kind: "comment",
    postKey: POST,
  });
  assertEquals(circleReportTargetOf(`u:${NODE}`), { kind: "node" });
  assertEquals(circleReportTargetOf("pb_002"), {
    kind: "account",
    authorId: "pb_002",
  });
  assertEquals(circleReportTargetOf("city_food"), {
    kind: "account",
    authorId: "city_food",
  });
  const her = GIRL_PROFILES[0].profileId;
  assertEquals(circleReportTargetOf(`g:${her}:2026-12-10:0`), {
    kind: "post",
    postKey: `g:${her}:2026-12-10:0`,
  });
  assertEquals(circleReportTargetOf(her), { kind: "account", authorId: her });
});

Deno.test("parseCircleReportRequest：回報要有固定的五個原因之一與認得的對象", () => {
  for (const reason of CIRCLE_REPORT_REASONS) {
    assertEquals(
      parseCircleReportRequest({ action: "report", targetKey: POST, reason }),
      {
        action: "report",
        targetKey: POST,
        reason,
        target: { kind: "post", postKey: POST },
      },
      reason,
    );
  }
  assertEquals(
    parseCircleReportRequest({
      action: "report",
      targetKey: `u:${NODE}`,
      reason: "other",
      extra: "ignored",
    }),
    { action: "report", targetKey: `u:${NODE}`, reason: "other", target: { kind: "node" } },
  );
  const bad: Array<Record<string, unknown>> = [
    {},
    { action: "report" },
    { action: "report", targetKey: POST },
    { action: "report", reason: "offensive" },
    { action: "report", targetKey: POST, reason: "spam" },
    { action: "report", targetKey: POST, reason: "Offensive" },
    { action: "report", targetKey: POST, reason: null },
    { action: "report", targetKey: 7, reason: "offensive" },
    { action: "report", targetKey: "nope", reason: "offensive" },
    { action: "Report", targetKey: POST, reason: "offensive" },
    { action: "delete", targetKey: POST, reason: "offensive" },
    { targetKey: POST, reason: "offensive" },
  ];
  for (const body of bad) {
    assertEquals(parseCircleReportRequest(body), null, JSON.stringify(body));
  }
});

Deno.test("parseCircleReportRequest：靜音要剛好給帳號或話題其中一個（null 當作沒給）與布林的 muted", () => {
  assertEquals(
    parseCircleReportRequest({ action: "mute", authorId: "pb_002", muted: true }),
    { action: "mute", muteKind: "author", value: "pb_002", muted: true },
  );
  assertEquals(
    parseCircleReportRequest({ action: "mute", topic: "D24", muted: false }),
    { action: "mute", muteKind: "topic", value: "D24", muted: false },
  );
  assertEquals(
    parseCircleReportRequest({
      action: "mute",
      authorId: null,
      topic: "D01",
      muted: true,
    }),
    { action: "mute", muteKind: "topic", value: "D01", muted: true },
  );
  assertEquals(
    parseCircleReportRequest({
      action: "mute",
      authorId: "pb_100",
      topic: null,
      muted: false,
    }),
    { action: "mute", muteKind: "author", value: "pb_100", muted: false },
  );
  const bad: Array<Record<string, unknown>> = [
    { action: "mute" },
    { action: "mute", muted: true },
    { action: "mute", authorId: null, topic: null, muted: true },
    { action: "mute", authorId: "pb_002", topic: "D12", muted: true },
    { action: "mute", authorId: "pb_002" },
    { action: "mute", authorId: "pb_002", muted: "true" },
    { action: "mute", authorId: "pb_002", muted: 1 },
    { action: "mute", authorId: "pb_002", muted: null },
    { action: "mute", authorId: "PB_002", muted: true },
    { action: "mute", authorId: "", muted: true },
    { action: "mute", authorId: 2, muted: true },
    { action: "mute", authorId: `c:pb_002:2026-12-10:0`, muted: true },
    { action: "mute", topic: "D25", muted: true },
    { action: "mute", topic: "V03", muted: true },
    { action: "mute", topic: "", muted: true },
    { action: "mute", topic: 12, muted: true },
    { action: "unmute", authorId: "pb_002" },
  ];
  for (const body of bad) {
    assertEquals(parseCircleReportRequest(body), null, JSON.stringify(body));
  }
});

Deno.test("circlePostMuted：作者或話題被靜音就拿掉；她的貼文沒有話題，只看作者；沒有靜音什麼都不拿", () => {
  const mute: CircleMuteState = {
    authors: new Set(["pb_002", GIRL_PROFILES[0].profileId]),
    topics: new Set(["D12"]),
  };
  assert(circlePostMuted({ authorId: "pb_002", topic: "D01" }, mute));
  assert(circlePostMuted({ authorId: "pb_003", topic: "D12" }, mute));
  assert(!circlePostMuted({ authorId: "pb_003", topic: "D13" }, mute));
  assert(circlePostMuted({ authorId: GIRL_PROFILES[0].profileId, topic: null }, mute));
  assert(!circlePostMuted({ authorId: GIRL_PROFILES[1].profileId, topic: null }, mute));
  assertEquals([CIRCLE_NO_MUTE.authors.size, CIRCLE_NO_MUTE.topics.size], [0, 0]);
  assert(!circlePostMuted({ authorId: "pb_002", topic: "D12" }, CIRCLE_NO_MUTE));
});

Deno.test("parseCircleReportRequest：已靜音清單只看 action（PR-7f），其他欄位不看；寫法不一樣不收", () => {
  assertEquals(parseCircleReportRequest({ action: "list_mutes" }), {
    action: "list_mutes",
  });
  assertEquals(
    parseCircleReportRequest({
      action: "list_mutes",
      authorId: "PB_002",
      topic: "D99",
      muted: "yes",
      cursor: 7,
    }),
    { action: "list_mutes" },
  );
  for (
    const action of [
      "List_mutes",
      "list_mute",
      "listMutes",
      "mutes",
      " list_mutes",
      null,
    ]
  ) {
    assertEquals(parseCircleReportRequest({ action }), null, String(action));
  }
});

Deno.test("circleMuteList：最近靜音的在前；作者卡回 null 的不列；話題只列認得的代碼，帶 App 上的話題名", () => {
  const her = GIRL_PROFILES[0].profileId;
  // 照 M2 陣列的順序放：pb_002 最早靜音，她最晚。
  const mute: CircleMuteState = {
    authors: new Set(["pb_002", "pb_999", "city_weather", her]),
    topics: new Set(["D12", "D99", "D08"]),
  };
  const asked: string[] = [];
  const list = circleMuteList(mute, (authorId) => {
    asked.push(authorId);
    return authorId === "pb_999" ? null : { id: authorId };
  });
  assertEquals(list.authors, [
    { id: her },
    { id: "city_weather" },
    { id: "pb_002" },
  ]);
  assertEquals(
    asked,
    [her, "city_weather", "pb_999", "pb_002"],
    "每個帳號問一次",
  );
  // D08 的話題名跟領域名不同：清單用話題名（同熱門話題）；不認得的 D99 不列。
  const d08 = CIRCLE_DOMAINS.find((d) => d.code === "D08")!;
  assert(d08.label !== undefined && d08.label !== d08.name);
  assertEquals(list.topics, [
    { topic: "D08", label: "娛樂圈" },
    { topic: "D12", label: "美食" },
  ]);
  assertEquals(circleMuteList(CIRCLE_NO_MUTE, () => ({})), {
    authors: [],
    topics: [],
  });
});
