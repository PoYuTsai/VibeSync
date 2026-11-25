import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  parseQuestionSet,
  type Question,
  QUESTION_SET_SHA256,
  QUESTION_SET_URL,
  questionCases,
  roundRoles,
} from "./question_set.ts";
import { CORPUS } from "../analyze-v2-blackbox/corpus.ts";
import { requestBodyFor } from "./run.ts";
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
      d.questions[0].rounds = [4];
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
  assertThrows(() => questionCases(set, 4), Error, "輪");
});

Deno.test("新舊角色：--arms 先寫現在的、再寫新的；新版要剛好是對照再疊這一輪的開關，寫反、疊錯、少一臂都丟錯（主審第 1 輪 P1）", () => {
  const ok: [number, string, string][] = [
    [1, "awkward_fix", "awkward_fix+ask_budget"],
    [
      2,
      "awkward_fix+ask_budget",
      "awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped",
    ],
    // 第 2 輪變差要拆開測：單獨看字、單獨看刀 4（兩臂都疊寫卡除雷）。
    [2, "awkward_fix", "awkward_fix+writer_tidy+writer_scoped"],
    [2, "awkward_fix+writer_tidy", "awkward_fix+writer_tidy+no_auto_seed"],
    [3, "awkward_fix+ask_budget", "awkward_fix+ask_budget+writer_effort"],
  ];
  for (const [round, base, next] of ok) {
    assertEquals(roundRoles(round, [base, next]), { base, next });
    // 寫反。
    assertThrows(() => roundRoles(round, [next, base]), Error, "先寫現在的");
  }
  const bad: [string, number, string[]][] = [
    ["兩臂", 1, ["awkward_fix"]],
    ["兩臂", 1, ["awkward_fix", "awkward_fix+ask_budget", "baseline"]],
    ["現在線上", 1, ["baseline", "baseline+ask_budget"]],
    ["第 1 輪", 1, ["awkward_fix", "awkward_fix+writer_effort"]],
    ["第 1 輪", 1, ["awkward_fix", "awkward_fix+ask_budget+writer_tidy"]],
    ["第 1 輪", 1, ["awkward_fix", "awkward_fix"]],
    ["第 3 輪", 3, ["awkward_fix", "awkward_fix+ask_budget"]],
    ["先寫現在的", 1, ["awkward_fix+writer_tidy", "awkward_fix+ask_budget"]],
  ];
  for (const [why, round, arms] of bad) {
    assertThrows(() => roundRoles(round, arms), Error, why, arms.join(","));
  }
});
