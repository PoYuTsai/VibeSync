// 提示：伺服器的「App 收不收得下」（`hint_app_contract.ts`）跟 App 真正的解析是同一套條件。
//
// 這裡守三件事：
// 1. 空白的定義＝JS `trim()` 的集合 ∪ Dart `trim()` 的集合（JS 那一半在這裡實測，Dart 那一半
//    由 Flutter 測試拿樣本檔裡的同一份清單去掃真正的 `trim()`）。
// 2. 每一個拒收條件各自成立，而且不多擋：看不見、但 Dart `trim()` 不清的字照收。
// 3. 樣本檔 `test/fixtures/practice_hint_app_contract.json` 就是這裡算出來的。Flutter 測試
//    （`test/unit/features/practice_chat/practice_hint_app_contract_test.dart`）拿它跑 App
//    真正的解析程式，逐筆比「收不收」與拒收代碼。條件改了要重印：
//      HINT_APP_CONTRACT_PRINT_FIXTURE=1 deno test -A --filter "樣本檔" \
//        supabase/functions/practice-chat/hint_app_contract_test.ts
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  APP_BLANK_CODE_POINTS,
  APP_HINT_QUALITY_SCHEMA_VERSION,
  type AppHintRejection,
  appTrim,
  hintContentRejectedByApp,
  hintRejectedByApp,
  isBlankForApp,
} from "./hint_app_contract.ts";
import { HINT_QUALITY_SCHEMA_VERSION } from "./hint_prefetch.ts";
import { GUIDANCE_ONLY_COACHING } from "./invite_hold_serving.ts";

// deno-lint-ignore no-explicit-any
type Json = any;

const FIXTURE = new URL(
  "../../../test/fixtures/practice_hint_app_contract.json",
  import.meta.url,
);

/** JS `trim()` 會清掉的碼點（實測，不靠記憶）。 */
function jsTrimCodePoints(): number[] {
  const points: number[] = [];
  for (let point = 0; point <= 0x10FFFF; point++) {
    if (point >= 0xD800 && point <= 0xDFFF) continue;
    if (String.fromCodePoint(point).trim() === "") points.push(point);
  }
  return points;
}

Deno.test("空白的定義：JS trim() 實測 25 個碼點，全部都在 App 的清單裡；清單只多一個 U+0085（Dart trim() 多清的那一個）；U+0000–U+10FFFF 每一個碼點單獨、夾在字的前後，isBlankForApp／appTrim 都照清單", () => {
  const js = jsTrimCodePoints();
  assertEquals(js.length, 25);
  const app = new Set(APP_BLANK_CODE_POINTS);
  assertEquals(app.size, APP_BLANK_CODE_POINTS.length, "清單有重複");
  assert(js.every((point) => app.has(point)), "JS 清的字有不在清單裡的");
  assertEquals(
    APP_BLANK_CODE_POINTS.filter((point) => !js.includes(point)),
    [0x85],
  );
  // 清單＝兩個集合的聯集：JS 的 25 個加上 U+0085，由小到大。
  assertEquals(
    [...APP_BLANK_CODE_POINTS],
    [...new Set([...js, 0x85])].sort((a, b) => a - b),
  );
  let blank = 0;
  for (let point = 0; point <= 0x10FFFF; point++) {
    if (point >= 0xD800 && point <= 0xDFFF) continue;
    const char = String.fromCodePoint(point);
    const expected = app.has(point);
    if (expected) blank++;
    if (isBlankForApp(char) !== expected) {
      throw new Error(`U+${point.toString(16)} 單獨`);
    }
    if (
      appTrim(`${char}字${char}`) !== (expected ? "字" : `${char}字${char}`)
    ) {
      throw new Error(`U+${point.toString(16)} 夾在字的前後`);
    }
    // JS 當成空的，這裡一定也當成空的（聯集）。
    if (char.trim() === "" && !isBlankForApp(char)) {
      throw new Error(`U+${point.toString(16)} JS 清、這裡沒清`);
    }
  }
  assertEquals(blank, 26);
  assertEquals(isBlankForApp(""), true);
  assertEquals(isBlankForApp(" \u0085\u3000\uFEFF\u0085\n"), true);
  assertEquals(appTrim("\u0085 字 \u0085字\u0085 "), "字 \u0085字");
  // 伺服器原本的 trim() 認不出來的就是這一種。
  assertEquals("\u0085".trim(), "\u0085");
  assertEquals(" \u0085 ".trim(), "\u0085");
});

Deno.test("App 認的提示版本跟伺服器寫進回應的是同一個字", () => {
  assertEquals(APP_HINT_QUALITY_SCHEMA_VERSION, HINT_QUALITY_SCHEMA_VERSION);
});

// ── 樣本 ──
const decision = (more: Json = {}): Json => ({
  phase: "building_familiarity",
  targetVariable: "安全感與熟悉感",
  move: "build_connection",
  inviteRoute: "not_ready",
  rationale: "依本輪關係狀態。",
  ...more,
});
const WARM = "是想醒腦還是想放空？";
const STEADY = "我先押妳想放空。";
const COACHING = "先接她的狀態。";
const reply = (index: 0 | 1, more: Json = {}): Json => ({
  type: index === 0 ? "warm_up" : "steady",
  label: index === 0 ? "升溫回覆" : "穩住回覆",
  text: index === 0 ? WARM : STEADY,
  decision: decision(),
  ...more,
});
/** 伺服器送出去的一份提示，只留 App 解析會讀的欄位（樣本檔一筆一份，字盡量短）。 */
const payload = (more: Json = {}): Json => ({
  replies: [reply(0), reply(1)],
  coaching: COACHING,
  costDeducted: 1,
  hintUsedCount: 1,
  generationSource: "model",
  fallbackUsed: false,
  qualitySchemaVersion: "semantic-quality-v2",
  monthlyRemaining: 289,
  dailyRemaining: 47,
  ...more,
});
const REASON = "這一輪沒有適合送出的句子。";
const withReply = (index: 0 | 1, more: Json): Json =>
  payload({
    replies: index === 0
      ? [reply(0, more), reply(1)]
      : [reply(0), reply(1, more)],
  });

const codeOf = (text: string): string =>
  text === ""
    ? "空字串"
    : [...text].map((char) =>
      `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`
    ).join(" ");

/** App 當成空的：清單上的 26 個各自單獨，加空字串與幾種混在一起的。 */
const BLANKS: string[] = [
  "",
  ...APP_BLANK_CODE_POINTS.map((point) => String.fromCodePoint(point)),
  " \u0085 ",
  "\u0085\u0085",
  "\u0085\u3000\u0085",
  "\n\u0085\t\uFEFF",
];
/**
 * 看不見、但 Dart trim() 不清的字：App 照收（畫面上是不是空白是另一回事，這裡只管
 * 「App 會不會整份丟掉」）。主審用過的那幾個都在。
 */
const NOT_BLANKS: string[] = [
  "\u0000",
  "\u001F",
  "\u007F",
  "\u0084",
  "\u0086",
  "\u180E",
  "\u200B",
  "\u200C",
  "\u200D",
  "\u200E",
  "\u2060",
  "\u2800",
  "\u115F",
  "\u1160",
  "\u3164",
  "\uFFA0",
  "\uFFFC",
  "\u{13441}",
  "\u{E0020}",
  "\u0085字",
  "字\u0085",
  " \u0085\u200B\u0085 ",
];

interface Case {
  name: string;
  payload: Json;
  /** App 丟的代碼；null＝收下。 */
  rejection: AppHintRejection | null;
}

function fixtureCases(): Case[] {
  const cases: Case[] = [];
  const add = (
    name: string,
    body: Json,
    rejection: AppHintRejection | null,
  ) => cases.push({ name, payload: body, rejection });

  // 一、正常的形狀。
  add("兩張可貼句", payload(), null);
  add("只剩一張可貼句", payload({ replies: [reply(1)] }), null);
  add(
    "本輪沒有可貼句",
    payload({ replies: [], noPasteableReason: REASON, costDeducted: 0 }),
    null,
  );
  add(
    "只給一句方向",
    payload({
      replies: [],
      noPasteableReason: "她想先聊聊。接著她剛才的話聊就好。",
      noPasteableKind: "guidance",
      costDeducted: 0,
    }),
    null,
  );
  // Bruce 2027-01-01 第 13 題：只給一句方向、講評整段都在教他約時送出去的固定那一段。
  add(
    "只給一句方向、講評是固定那一段",
    payload({
      replies: [],
      coaching: GUIDANCE_ONLY_COACHING,
      noPasteableReason: "她說過先不要見面。接著她剛才的話聊就好。",
      noPasteableKind: "guidance",
      costDeducted: 0,
    }),
    null,
  );
  add(
    "前後夾著空白的字照收",
    payload({
      replies: [
        reply(0, { text: `\u0085 ${WARM}\u0085`, label: " 升溫回覆\u0085" }),
        reply(1, { text: `\uFEFF${STEADY}\u3000` }),
      ],
      coaching: `\u0085${COACHING}\n`,
    }),
    null,
  );

  // 二、每一格文字 × App 當成空的字：整份拒收。
  for (const blank of BLANKS) {
    const code = codeOf(blank);
    add(
      `升溫那一張的字是 ${code}`,
      withReply(0, { text: blank }),
      "malformed_hint",
    );
    add(
      `穩住那一張的字是 ${code}`,
      withReply(1, { text: blank }),
      "malformed_hint",
    );
    add(
      `升溫那一張的標題是 ${code}`,
      withReply(0, { label: blank }),
      "malformed_hint",
    );
    add(
      `穩住那一張的標題是 ${code}`,
      withReply(1, { label: blank }),
      "malformed_hint",
    );
    add(`講評是 ${code}`, payload({ coaching: blank }), "malformed_hint");
    add(
      `唯一一張的字是 ${code}`,
      payload({ replies: [reply(0, { text: blank })] }),
      "malformed_hint",
    );
    // 說明讀起來是空的＝沒有說明：可貼句是空的就不合，有兩張就照一般提示收。
    add(
      `沒有可貼句、說明是 ${code}`,
      payload({ replies: [], noPasteableReason: blank }),
      "malformed_hint",
    );
    add(
      `兩張可貼句、說明是 ${code}`,
      payload({ noPasteableReason: blank }),
      null,
    );
    add(
      `沒有可貼句、有說明、講評是 ${code}`,
      payload({ replies: [], noPasteableReason: REASON, coaching: blank }),
      "malformed_hint",
    );
  }
  // 伺服器自己寫的那五格（判斷依據）也一樣，代碼不同。
  for (const blank of ["", "\u0085", " ", "\u3000\u0085"]) {
    for (
      const field of [
        "phase",
        "targetVariable",
        "move",
        "rationale",
        "inviteRoute",
      ]
    ) {
      add(
        `穩住那一張的 decision.${field} 是 ${codeOf(blank)}`,
        withReply(1, { decision: decision({ [field]: blank }) }),
        "malformed_hint_decision",
      );
    }
  }

  // 三、看不見但 Dart 不清的字：每一格都照收。
  for (const text of NOT_BLANKS) {
    const code = codeOf(text);
    add(`升溫那一張的字是 ${code}（照收）`, withReply(0, { text }), null);
    add(
      `穩住那一張的標題是 ${code}（照收）`,
      withReply(1, { label: text }),
      null,
    );
    add(`講評是 ${code}（照收）`, payload({ coaching: text }), null);
    add(
      `decision.move 是 ${code}（照收）`,
      withReply(0, { decision: decision({ move: text }) }),
      null,
    );
    // 說明有字＝本輪沒有可貼句：帶著兩張可貼句就不合。
    add(
      `兩張可貼句、說明是 ${code}`,
      payload({ noPasteableReason: text }),
      "malformed_hint",
    );
    add(
      `沒有可貼句、說明是 ${code}（照收）`,
      payload({ replies: [], noPasteableReason: text }),
      null,
    );
  }

  // 四、張數與型別。
  add("沒有可貼句也沒有說明", payload({ replies: [] }), "malformed_hint");
  add(
    "三張可貼句",
    payload({ replies: [reply(0), reply(1), reply(1)] }),
    "malformed_hint",
  );
  add(
    "有說明又有一張可貼句",
    payload({ replies: [reply(0)], noPasteableReason: REASON }),
    "malformed_hint",
  );
  add(
    "可貼句不是陣列",
    payload({ replies: { 0: reply(0) } }),
    "malformed_hint",
  );
  add("可貼句是 null", payload({ replies: null }), "malformed_hint");
  {
    const { replies: _replies, ...rest } = payload();
    add("沒有可貼句那一格", rest, "malformed_hint");
  }
  add(
    "說明不是字串（當成沒有說明）",
    payload({ noPasteableReason: 1 }),
    null,
  );
  add("講評不是字串", payload({ coaching: 12 }), "malformed_hint");
  add("講評是 null", payload({ coaching: null }), "malformed_hint");
  for (
    const [name, bad] of [
      ["字串", "warm_up"],
      ["null", null],
      ["陣列", [reply(0)]],
      ["數字", 3],
    ] as [string, Json][]
  ) {
    add(
      `有一張卡是${name}`,
      payload({ replies: [reply(0), bad] }),
      "malformed_hint",
    );
  }
  for (const type of ["warmUp", "WARM_UP", "", null, 1, "steady "]) {
    add(
      `卡的 type 是 ${JSON.stringify(type)}`,
      withReply(0, { type }),
      "malformed_hint",
    );
  }
  add(
    "兩張都是 steady（App 不看重複）",
    payload({ replies: [reply(1), reply(1)] }),
    null,
  );
  add("卡的字是數字", withReply(1, { text: 5 }), "malformed_hint");
  add("卡的字是 null", withReply(1, { text: null }), "malformed_hint");
  add("卡的標題是 null", withReply(0, { label: null }), "malformed_hint");
  add(
    "卡的標題是陣列",
    withReply(0, { label: ["升溫回覆"] }),
    "malformed_hint",
  );
  for (
    const [name, bad] of [
      ["null", null],
      ["字串", "build_connection"],
      ["陣列", [decision()]],
      ["空物件", {}],
      ["五格都是空白", {
        phase: " ",
        targetVariable: "\u0085",
        move: "",
        rationale: "\u3000",
        inviteRoute: "\n",
      }],
      [
        "少一格",
        (() => {
          const { rationale: _rationale, ...rest } = decision();
          return rest;
        })(),
      ],
      ["有一格是數字", decision({ phase: 3 })],
    ] as [string, Json][]
  ) {
    add(
      `卡的 decision 是${name}`,
      withReply(0, { decision: bad }),
      "malformed_hint_decision",
    );
  }
  {
    const { decision: _decision, ...rest } = reply(1);
    add(
      "卡沒有 decision",
      payload({ replies: [reply(0), rest] }),
      "malformed_hint_decision",
    );
  }

  // 五、是不是模型寫的、版本。
  add(
    "fallbackUsed 是 true",
    payload({ fallbackUsed: true }),
    "practice_hint_fallback_rejected",
  );
  add(
    "fallbackUsed 是字串",
    payload({ fallbackUsed: "false" }),
    "practice_hint_fallback_rejected",
  );
  add(
    "fallbackUsed 是 null",
    payload({ fallbackUsed: null }),
    "practice_hint_fallback_rejected",
  );
  add(
    "generationSource 是 fallback",
    payload({ generationSource: "fallback" }),
    "practice_hint_fallback_rejected",
  );
  add(
    "generationSource 是數字",
    payload({ generationSource: 1 }),
    "practice_hint_fallback_rejected",
  );
  add(
    "generationSource 是空白",
    payload({ generationSource: "\u0085" }),
    "practice_hint_fallback_rejected",
  );
  add(
    "generationSource 大小寫與前後空白不同（照收）",
    payload({ generationSource: "\u0085 MoDeL\u3000" }),
    null,
  );
  {
    const { generationSource: _source, ...rest } = payload();
    add("沒有 generationSource", rest, "practice_hint_fallback_rejected");
  }
  {
    const { fallbackUsed: _fallback, ...rest } = payload();
    add("沒有 fallbackUsed", rest, "practice_hint_fallback_rejected");
  }
  add(
    "版本不同",
    payload({ qualitySchemaVersion: "semantic-quality-v1" }),
    "practice_hint_quality_schema_mismatch",
  );
  add(
    "版本大小寫不同",
    payload({ qualitySchemaVersion: "Semantic-Quality-V2" }),
    "practice_hint_quality_schema_mismatch",
  );
  add(
    "版本是空白",
    payload({ qualitySchemaVersion: "\u0085" }),
    "practice_hint_quality_schema_mismatch",
  );
  add(
    "版本是數字",
    payload({ qualitySchemaVersion: 2 }),
    "practice_hint_quality_schema_mismatch",
  );
  add(
    "版本前後有空白（照收）",
    payload({ qualitySchemaVersion: "\u0085semantic-quality-v2 " }),
    null,
  );
  {
    const { qualitySchemaVersion: _version, ...rest } = payload();
    add("沒有版本", rest, "practice_hint_quality_schema_mismatch");
  }

  // 六、兩個地方同時不合時，代碼照 App 檢查的順序。
  add(
    "不是模型寫的＋版本不同",
    payload({ fallbackUsed: true, qualitySchemaVersion: "x" }),
    "practice_hint_fallback_rejected",
  );
  add(
    "版本不同＋講評是空的",
    payload({ qualitySchemaVersion: "x", coaching: "" }),
    "practice_hint_quality_schema_mismatch",
  );
  add(
    "第一張的 decision 不合＋第二張的字是空的",
    payload({
      replies: [reply(0, { decision: null }), reply(1, { text: "\u0085" })],
    }),
    "malformed_hint_decision",
  );
  add(
    "同一張的字是空的＋decision 不合",
    withReply(0, { text: "\u0085", decision: null }),
    "malformed_hint",
  );
  add(
    "講評是空的＋第一張的 decision 不合",
    payload({ coaching: "\u0085", replies: [reply(0, { decision: null })] }),
    "malformed_hint",
  );
  return cases;
}

Deno.test("樣本檔（test/fixtures/practice_hint_app_contract.json）就是現在的伺服器算出來的：每一筆的「收不收」與代碼由 hintRejectedByApp 算，名稱不重複，收與不收都有", async () => {
  const cases = fixtureCases();
  assertEquals(
    new Set(cases.map((c) => c.name)).size,
    cases.length,
    "名稱重複",
  );
  for (const c of cases) {
    assertEquals(hintRejectedByApp(c.payload), c.rejection, c.name);
    // 內容那一半：信封（是不是模型寫的、版本）不合的那幾筆不看，其餘跟整份的結果一樣。
    if (
      c.rejection !== "practice_hint_fallback_rejected" &&
      c.rejection !== "practice_hint_quality_schema_mismatch"
    ) {
      assertEquals(hintContentRejectedByApp(c.payload), c.rejection, c.name);
    }
    // 只讀、不改傳進來的物件。
    const before = JSON.stringify(c.payload);
    hintRejectedByApp(c.payload);
    assertEquals(JSON.stringify(c.payload), before, c.name);
  }
  const accepted = cases.filter((c) => c.rejection === null).length;
  assert(accepted >= 100 && cases.length - accepted >= 250, `${accepted}`);
  const fixture = {
    appBlankCodePoints: [...APP_BLANK_CODE_POINTS],
    qualitySchemaVersion: APP_HINT_QUALITY_SCHEMA_VERSION,
    cases,
  };
  // 一筆一行；看不見的字一律寫成 \uXXXX（檔案裡不留肉眼看不到的字元）。
  const line = (value: unknown) =>
    JSON.stringify(value).replace(
      /\p{Default_Ignorable_Code_Point}|[^\p{L}\p{N}\p{P}\p{S}\x20]/gu,
      (char) =>
        // 一個碼點可能是兩個 UTF-16 單位：每個單位各寫一個 \\uXXXX。
        Array.from(
          { length: char.length },
          (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`,
        ).join(""),
    );
  const text = `{\n"appBlankCodePoints": ${
    line(fixture.appBlankCodePoints)
  },\n"qualitySchemaVersion": ${
    line(fixture.qualitySchemaVersion)
  },\n"cases": [\n${cases.map(line).join(",\n")}\n]\n}\n`;
  assertEquals(JSON.parse(text), JSON.parse(JSON.stringify(fixture)));
  if (Deno.env.get("HINT_APP_CONTRACT_PRINT_FIXTURE") === "1") {
    await Deno.writeTextFile(FIXTURE, text);
  }
  assertEquals(
    await Deno.readTextFile(FIXTURE),
    text,
    "樣本檔跟現在的伺服器不一致：用檔頭的指令重印，再跑 Flutter 那一支",
  );
});

Deno.test("讀不懂的東西不丟例外，一律算 App 拒收；不是物件的整份也是", () => {
  for (const bad of [null, undefined, 1, "x", [], [payload()]]) {
    assertEquals(hintRejectedByApp(bad), "practice_hint_fallback_rejected");
    assertEquals(hintContentRejectedByApp(bad), "malformed_hint");
  }
  const throwing = new Proxy({}, {
    get() {
      throw new Error("boom");
    },
  });
  assertEquals(hintRejectedByApp(throwing), "practice_hint_fallback_rejected");
  assertEquals(hintContentRejectedByApp(throwing), "malformed_hint");
});
