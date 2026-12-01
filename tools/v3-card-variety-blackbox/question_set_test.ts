import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "jsr:@std/assert@1";
import {
  loadQuestionSet,
  parseQuestionSet,
  type Question,
  QUESTION_SET_R4_SHA256,
  QUESTION_SET_R4_URL,
  QUESTION_SET_SHA256,
  QUESTION_SET_URL,
  questionCases,
  questionSetFor,
  ROUND_ARMS,
  roundRoles,
} from "./question_set.ts";
import { CORPUS } from "../analyze-v2-blackbox/corpus.ts";
import { armEnv, armProblem, loadRunCases, requestBodyFor } from "./run.ts";
import { toTurns } from "../../supabase/functions/analyze-chat/guide_v3/turns.ts";
import { decidePush } from "../../supabase/functions/analyze-chat/guide_v3/rules.ts";

const text = await Deno.readTextFile(QUESTION_SET_URL);
const set = parseQuestionSet(JSON.parse(text));

/// 綠燈、一般分享、她沒給機會：只看對話長度決定排不排種子。
type Tags = Parameters<typeof decidePush>[1];
const GREEN = {
  light: "green",
  herMove: "生活",
  herMoodBad: false,
  drunkOrLateNight: false,
  inviteReadiness: "沒機會",
  cancelHasAlternative: false,
  retreating: false,
  declinedOrBoundary: false,
  explicitRejection: false,
  blocked: false,
  risk: false,
  matchedEntries: [],
} as unknown as Tags;

Deno.test("題庫：20 題，第 1、3 輪 16 題、第 2 輪 20 題；舊題 12、長對話 6、自拍或討稱讚 2", () => {
  assertEquals(
    [1, 2, 3].map((round) => questionCases(set, round).length),
    [16, 20, 16],
  );
  const count = (kind: Question["kind"], round: number) =>
    set.questions.filter((q) => q.kind === kind && q.rounds.includes(round))
      .length;
  assertEquals([1, 2, 3].map((r) => count("base", r)), [12, 12, 12]);
  assertEquals([1, 2, 3].map((r) => count("long", r)), [4, 6, 4]);
  assertEquals([1, 2, 3].map((r) => count("praise", r)), [0, 2, 0]);
  assertEquals(
    questionCases(set, 1).map((c) => c.id),
    questionCases(set, 3).map((c) => c.id),
  );
});

Deno.test("題庫凍結：檔案內容跟鎖住的 sha256 一樣；要換題另開版本", async () => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  const hash = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  assertEquals(hash, QUESTION_SET_SHA256);
});

Deno.test("內建語料裡的那兩題跟語料逐字一樣", () => {
  for (const id of ["she_invites_first", "user_over_investing"]) {
    assertEquals(
      set.questions.find((q) => q.id === id)!.messages,
      CORPUS.find((c) => c.id === id)!.messages,
    );
  }
});

Deno.test("照片寫成正式環境辨識出來的樣子；每一則前後沒有空白", () => {
  const all = set.questions.flatMap((q) => q.messages.map((m) => m.content));
  assertEquals(all.every((t) => t === t.trim()), true);
  assertEquals(all.filter((t) => t.includes("照片")), [
    "[照片：穿淺藍色長裙的自拍]",
  ]);
});

Deno.test("長對話：照正式的排法現在會自動排種子，不自動排種子開了就不排", () => {
  const long = set.questions.filter((q) => q.kind === "long");
  assertEquals(long.length, 6);
  for (const q of long) {
    const turns = toTurns(q.messages);
    assertEquals(decidePush(turns, GREEN), "種子", q.id);
    assertEquals(decidePush(turns, GREEN, { noAutoSeed: true }), null, q.id);
  }
});

Deno.test("題庫的題目帶 App 沒設對象卡時的預設背景，送出去的請求也有；沒有背景的舊案例請求照舊", () => {
  const background = {
    meetingContext: "交友軟體",
    duration: "剛認識",
    goal: "約出來",
  };
  for (const c of questionCases(set, 2)) {
    assertEquals(c.background, background, c.id);
    const body = requestBodyFor({
      id: "x",
      case: c,
      arm: "awkward_fix",
      repeat: 1,
    });
    assertEquals(body.sessionContext, background, c.id);
  }
  const plain = requestBodyFor({
    id: "x",
    case: {
      id: "x",
      source: "targeted",
      messages: [{ isFromMe: false, content: "嗨" }],
    },
    arm: "awkward_fix",
    repeat: 1,
  });
  assertEquals("sessionContext" in plain, false);
});

Deno.test("預設背景跟 App 的程式一樣：三個預設值與送出的字（App 改了這條會紅）", async () => {
  const read = (path: string) =>
    Deno.readTextFile(new URL(`../../lib/features/${path}`, import.meta.url));
  const labels = await read(
    "conversation/domain/entities/session_context.dart",
  );
  for (
    const [member, label] of [
      ["datingApp", set.background.meetingContext],
      ["justMet", set.background.duration],
      ["dateInvite", set.background.goal],
    ]
  ) {
    assert(
      labels.includes(`case ${member}:\n        return '${label}';`),
      `${member} 不是「${label}」`,
    );
  }
  const defaults = await read(
    "analysis/domain/services/screenshot_session_context_defaults.dart",
  );
  for (
    const value of [
      "MeetingContext.datingApp",
      "AcquaintanceDuration.justMet",
      "UserGoal.dateInvite",
    ]
  ) {
    assert(defaults.includes(value), value);
  }
});

Deno.test("題庫檔不合格就丟錯", () => {
  type Doc = {
    background: Record<string, string>;
    questions: {
      id: string;
      kind: string;
      rounds: number[];
      messages: { isFromMe: boolean; content: string }[];
    }[];
  };
  const broken: [string, (d: Doc) => void][] = [
    ["id 重複", (d) => {
      d.questions[1].id = d.questions[0].id;
    }],
    ["id 只能用", (d) => {
      d.questions[0].id = "有中文";
    }],
    ["最後一則要是她", (d) => {
      d.questions[0].messages.push({ isFromMe: true, content: "嗯" });
    }],
    ["沒有訊息", (d) => {
      d.questions[0].messages = [];
    }],
    ["空的訊息", (d) => {
      d.questions[0].messages[0].content = " ";
    }],
    ["輪次", (d) => {
      d.questions[0].rounds = [5];
    }],
    ["輪次", (d) => {
      d.questions[0].rounds = [];
    }],
    ["kind", (d) => {
      d.questions[0].kind = "other";
    }],
    ["背景", (d) => {
      d.background.goal = "";
    }],
    ["自己的背景", (d) => {
      Object.assign(d.questions[0], {
        background: {
          meetingContext: "已是伴侶",
          duration: "",
          goal: "維持熱度",
        },
      });
    }],
    ["沒有題目", (d) => {
      d.questions = [];
    }],
  ];
  for (const [why, breakIt] of broken) {
    const doc = JSON.parse(text) as Doc;
    breakIt(doc);
    assertThrows(() => parseQuestionSet(doc), Error, why, why);
  }
  assertThrows(() => parseQuestionSet(null), Error, "題庫");
  assertThrows(() => questionCases(set, 5), Error, "沒有第 5 輪");
  // 第 4 輪是另一份題庫：拿第 1–3 輪那一份會一題都沒有，丟錯而不是默默跑零題。
  assertThrows(() => questionCases(set, 4), Error, "這份題庫沒有第 4 輪的題");
});

Deno.test("新舊角色：那一輪比哪兩臂寫死在程式裡，--arms 要一字不差、先現在的再新的；第 2、3 輪的對照要等前一輪定下來才寫（主審第 1、2 輪 P1）", () => {
  const base = "awkward_fix";
  const next = "awkward_fix+ask_budget";
  assertEquals(roundRoles(1, [base, next]), { base, next });
  const round2 = {
    base: "awkward_fix+ask_budget",
    next: "awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped",
  };
  assertEquals(roundRoles(2, [round2.base, round2.next]), round2);
  const round3 = {
    base: round2.next,
    next: `${round2.next}+writer_effort`,
  };
  assertEquals(roundRoles(3, [round3.base, round3.next]), round3);
  const bad: [string, number, string[]][] = [
    ["第 1 輪要 --arms=awkward_fix,awkward_fix+ask_budget", 1, [next, base]],
    // 兩臂一起多帶一個開關：那不是相對線上版的結果。
    [
      "第 1 輪要",
      1,
      ["awkward_fix+writer_tidy", "awkward_fix+writer_tidy+ask_budget"],
    ],
    ["第 1 輪要", 1, ["awkward_fix"]],
    ["第 1 輪要", 1, [base, next, "baseline"]],
    ["第 1 輪要", 1, ["baseline", "baseline+ask_budget"]],
    ["第 1 輪要", 1, [base, "awkward_fix+writer_effort"]],
    ["第 1 輪要", 1, [base, "ask_budget+awkward_fix"]],
    // 第 2 輪的對照是第 1 輪定下來的版本（問句額度 2026-11-26 上線）。
    ["第 2 輪要", 2, [base, next]],
    ["第 2 輪要", 2, [`${next}+no_auto_seed+writer_tidy+writer_scoped`, next]],
    // 第 3 輪的對照是第 2 輪定下來的版本（刀 4＋字 1–9 2026-11-26 上線）。
    ["第 3 輪要", 3, [base, "awkward_fix+writer_effort"]],
    ["第 3 輪要", 3, [next, `${next}+writer_effort`]],
    [
      "第 3 輪要",
      3,
      [
        `${next}+no_auto_seed+writer_tidy+writer_scoped+writer_effort`,
        `${next}+no_auto_seed+writer_tidy+writer_scoped`,
      ],
    ],
  ];
  for (const [why, round, arms] of bad) {
    assertThrows(() => roundRoles(round, arms), Error, why, arms.join(","));
  }
});

// ---------------------------------------------------------------------------
// 第 4 輪（#127 規格第 8 節；題目見 docs/plans/2026-12-01-reply-card-round4-draft.md）
// ---------------------------------------------------------------------------

const r4Text = await Deno.readTextFile(QUESTION_SET_R4_URL);
const r4 = parseQuestionSet(JSON.parse(r4Text));

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("第 4 輪題庫：19 題，她問他事情、撒嬌示好、分享生活小事各 5 題，對照 3 題、她真的約他 1 題；只用在第 4 輪", () => {
  assertEquals(questionCases(r4, 4).length, 19);
  const count = (kind: Question["kind"]) =>
    r4.questions.filter((q) => q.kind === kind).length;
  assertEquals(
    (["ask", "sweet", "share", "control", "invite"] as const).map(count),
    [5, 5, 5, 3, 1],
  );
  for (const q of r4.questions) {
    assertEquals(q.rounds, [4], q.id);
    assert(q.id.startsWith("r4_"), q.id);
  }
  for (const round of [1, 2, 3]) {
    assertThrows(
      () => questionCases(r4, round),
      Error,
      `這份題庫沒有第 ${round} 輪的題`,
    );
  }
});

Deno.test("第 4 輪題庫凍結：內容跟鎖住的 sha256 一樣；questionSetFor 照輪次給對的那一份", async () => {
  assertEquals(await sha256Hex(r4Text), QUESTION_SET_R4_SHA256);
  assertEquals(questionSetFor(4), {
    url: QUESTION_SET_R4_URL,
    sha256: QUESTION_SET_R4_SHA256,
  });
  for (const round of [1, 2, 3]) {
    assertEquals(questionSetFor(round), {
      url: QUESTION_SET_URL,
      sha256: QUESTION_SET_SHA256,
    });
  }
  assertThrows(() => questionSetFor(5), Error, "沒有第 5 輪");
});

Deno.test("第 4 輪題庫：跟第 1–3 輪那一份沒有同一題；一字不差的句子只有常見的問候「今天還好嗎」", () => {
  const oldIds = new Set(set.questions.map((q) => q.id));
  const oldLines = new Set(
    set.questions.flatMap((q) => q.messages.map((m) => m.content)),
  );
  for (const q of r4.questions) assert(!oldIds.has(q.id), q.id);
  const repeated = r4.questions.flatMap((q) =>
    q.messages.map((m) => m.content).filter((line) => oldLines.has(line))
  );
  // 對照題 r4_ctrl_bad_mood 跟第 1 輪一題同一種局面（他問候、她工作受挫），字句不同；草稿有寫。
  assertEquals(repeated, ["今天還好嗎"]);
  const all = r4.questions.flatMap((q) => q.messages.map((m) => m.content));
  assertEquals(all.every((t) => t === t.trim()), true);
});

Deno.test("第 4 輪題庫：交往中的兩題帶「已是伴侶」的背景，送出去的請求也是；其他題用預設背景", () => {
  const partner = {
    meetingContext: "已是伴侶",
    duration: "一個月+",
    goal: "維持熱度",
  };
  assertEquals(r4.background, set.background);
  for (const c of questionCases(r4, 4)) {
    const want = ["r4_sweet_miss", "r4_sweet_cook"].includes(c.id)
      ? partner
      : r4.background;
    assertEquals(c.background, want, c.id);
    const body = requestBodyFor({
      id: "x",
      case: c,
      arm: "awkward_fix",
      repeat: 1,
    });
    assertEquals(body.sessionContext, want, c.id);
  }
});

Deno.test("「已是伴侶」背景的三個字跟 App 的程式一樣（App 改了這條會紅）", async () => {
  const labels = await Deno.readTextFile(
    new URL(
      "../../lib/features/conversation/domain/entities/session_context.dart",
      import.meta.url,
    ),
  );
  for (
    const [member, label] of [
      ["committedPartner", "已是伴侶"],
      ["monthPlus", "一個月+"],
      ["maintainHeat", "維持熱度"],
    ]
  ) {
    assert(
      labels.includes(`case ${member}:\n        return '${label}';`),
      `${member} 不是「${label}」`,
    );
  }
});

Deno.test("第 4 輪的兩臂：對照照第 3 輪；新的只多開刀 2、刀 5、刀 3a、字 10–13 四個開關，handler 都讀得到；對象記憶兩臂都不開", async () => {
  const { base, next } = ROUND_ARMS[4]!;
  assertEquals(base, ROUND_ARMS[3]!.base);
  assertEquals(roundRoles(4, [base, next]), { base, next });
  const baseEnv = armEnv(base);
  const nextEnv = armEnv(next);
  const changed = Object.keys({ ...baseEnv, ...nextEnv })
    .filter((key) => baseEnv[key] !== nextEnv[key]).sort();
  const four = [
    "ANALYZE_GUIDE_V3_JOKE_GATE",
    "ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT",
    "ANALYZE_GUIDE_V3_SWEET_TWO",
    "ANALYZE_GUIDE_V3_WRITER_TIDY2",
  ];
  assertEquals(changed, four);
  const handler = await Deno.readTextFile(
    new URL(
      "../../supabase/functions/analyze-chat/analyze_chat_handler.ts",
      import.meta.url,
    ),
  );
  for (const key of four) {
    assertEquals(baseEnv[key], undefined, key);
    assertEquals(nextEnv[key], "on", key);
    assert(handler.includes(`Deno.env.get("${key}")`), key);
  }
  assertEquals(baseEnv.ANALYZE_GUIDE_V3_MEMORY, undefined);
  assertEquals(nextEnv.ANALYZE_GUIDE_V3_MEMORY, undefined);
  assertEquals(armProblem(base), null);
  assertEquals(armProblem(next), null);
});

Deno.test("真跑讀題目：第 4 輪讀第 4 輪的題庫（manifest 記的雜湊是那一份），第 1–3 輪讀原本那一份", async () => {
  const four = await loadRunCases(4);
  assertEquals(four.cases.map((c) => c.id), r4.questions.map((q) => q.id));
  assertEquals(await sha256Hex(four.casesText), QUESTION_SET_R4_SHA256);
  for (const [round, n] of [[1, 16], [2, 20], [3, 16]]) {
    const old = await loadRunCases(round);
    assertEquals(old.cases.length, n, String(round));
    assertEquals(await sha256Hex(old.casesText), QUESTION_SET_SHA256);
  }
});

Deno.test("題庫的雜湊鎖貫穿讀題：題庫改過（就算已經提交）在讀題時就擋下，真跑不會等到錢花完才發現（#142 主審第 1 輪 P2）", async () => {
  // 只改一個字（第 4 輪：交往題的背景；第 1–3 輪：預設背景）。
  const tampered = (url: URL) =>
    Deno.readTextFile(url).then((text) => text.replace("約出來", "約出去"));
  for (const round of [1, 2, 3, 4]) {
    await loadQuestionSet(round);
    await assertRejects(
      () => loadQuestionSet(round, tampered),
      Error,
      "跟鎖住的那一份不一樣",
      String(round),
    );
    await assertRejects(
      () => loadRunCases(round, tampered),
      Error,
      "跟鎖住的那一份不一樣",
      String(round),
    );
  }
  // 沒給輪次的原本案例不受影響。
  assert((await loadRunCases(null)).cases.length > 0);
});
