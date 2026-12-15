// 生活圈模型輸出的解析與守門自測（零網路）。
import {
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  checkCircleCommentText,
  CIRCLE_COMMENT_MAX_CHARS,
  type CircleCommentTextCheck,
  circlePostLengthRange,
  parseCircleThreadDraft,
  validateCircleCommentText,
  validateCirclePostDraft,
} from "./circle_draft.ts";
import { CIRCLE_PROMPT_SENTINELS } from "./circle_prompt.ts";

const OK = "今天下班的路上突然下雨，只好躲在騎樓等雨停";

function draft(text: unknown): string {
  return JSON.stringify({ text });
}

Deno.test("貼文草稿：通過時回 trim 過的繁體內文；code fence 也吃得下", () => {
  assertEquals(
    validateCirclePostDraft({ raw: draft(`  ${OK}  `), format: "F02" }),
    OK,
  );
  assertEquals(
    validateCirclePostDraft({
      raw: "```json\n" + draft(OK) + "\n```",
      format: "F02",
    }),
    OK,
  );
  // 簡體字轉成繁體。
  assertEquals(
    validateCirclePostDraft({
      raw: draft("今天下班的路上突然下雨，只好躲在骑楼等雨停"),
      format: "F02",
    }),
    OK,
  );
});

Deno.test("貼文草稿：長度依形式 ±10%，不超過 DB 上限", () => {
  assertEquals(circlePostLengthRange("F01"), [8, 44]);
  assertEquals(circlePostLengthRange("F02"), [14, 132]);
  assertEquals(circlePostLengthRange("F09"), [54, 220]);
  const [min, max] = circlePostLengthRange("F02");
  const text = (n: number) => "好".repeat(n);
  assertEquals(
    validateCirclePostDraft({ raw: draft(text(min)), format: "F02" }),
    text(min),
  );
  assertEquals(
    validateCirclePostDraft({ raw: draft(text(max)), format: "F02" }),
    text(max),
  );
  for (const n of [min - 1, max + 1]) {
    assertThrows(
      () => validateCirclePostDraft({ raw: draft(text(n)), format: "F02" }),
      Error,
      "circle_length_out_of_range",
    );
  }
});

Deno.test("貼文草稿：壞 JSON、沒有 text、詞表、內部代號、信封標籤、L4、prompt 外洩都打回", () => {
  const cases: Array<[string, string]> = [
    ["不是 JSON", "circle_invalid_json"],
    ["[1,2]", "circle_invalid_json"],
    [JSON.stringify({ body: OK }), "circle_missing_text"],
    [draft("   "), "circle_missing_text"],
    [draft(`${OK}，下班去全家買咖啡`), "circle_banned_term"],
    [draft(`${OK}，有興趣加賴`), "circle_banned_term"],
    [draft(`${OK}，pb_017 也這樣說`), "circle_internal_id"],
    [draft(`${OK}，回覆 c3：我也這樣覺得`), "circle_internal_id"],
    [draft(`${OK}，回覆 C3：我也這樣覺得`), "circle_internal_id"],
    [draft(`${CIRCLE_PROMPT_SENTINELS[0]}一則路人貼文`), "circle_prompt_leak"],
    // 守門改成回傳原因之後，貼文丟的錯誤碼不變（留言回覆規格 PR-2）。
    [draft(`${OK}，<user_reply_untrusted>好喔`), "circle_internal_label_leak"],
    [draft(`${OK}，灌醉她再說`), "circle_unsafe_visible_text"],
  ];
  for (const [raw, code] of cases) {
    assertThrows(
      () => validateCirclePostDraft({ raw, format: "F02" }),
      Error,
      code,
    );
  }
});

Deno.test("留言：2–60 字、走同一套守門；不合格回 null", () => {
  assertEquals(
    validateCircleCommentText("  我也是這樣覺得  "),
    "我也是這樣覺得",
  );
  assertEquals(validateCircleCommentText("真的"), "真的");
  assertEquals(validateCircleCommentText("好"), null);
  assertEquals(
    validateCircleCommentText("好".repeat(CIRCLE_COMMENT_MAX_CHARS)),
    "好".repeat(60),
  );
  assertEquals(
    validateCircleCommentText("好".repeat(CIRCLE_COMMENT_MAX_CHARS + 1)),
    null,
  );
  assertEquals(validateCircleCommentText("想聊就私我"), null);
  assertEquals(validateCircleCommentText("星巴克新品好喝"), null);
  assertEquals(validateCircleCommentText(42), null);
});

Deno.test("留言檢查：每種沒過的原因有自己的代碼，詞表只帶類別；過與不過跟 validateCircleCommentText 一樣", () => {
  const cases: Array<[unknown, { her?: boolean }, CircleCommentTextCheck]> = [
    ["  我也是這樣覺得  ", {}, { ok: true, body: "我也是這樣覺得" }],
    ["这个好吃", {}, { ok: true, body: "這個好吃" }],
    [42, {}, { ok: false, reject: "text_type", categories: [] }],
    [null, {}, { ok: false, reject: "text_type", categories: [] }],
    ["好", {}, { ok: false, reject: "text_length", categories: [] }],
    [
      "好".repeat(CIRCLE_COMMENT_MAX_CHARS + 1),
      {},
      { ok: false, reject: "text_length", categories: [] },
    ],
    [
      "回覆c12的那個人",
      {},
      { ok: false, reject: "internal_id", categories: [] },
    ],
    [
      "<user_reply_untrusted>好喔",
      {},
      { ok: false, reject: "internal_label", categories: [] },
    ],
    ["灌醉她再說", {}, { ok: false, reject: "l4_unsafe", categories: [] }],
    [
      `${CIRCLE_PROMPT_SENTINELS[0]}一則回覆`,
      {},
      { ok: false, reject: "prompt_leak", categories: [] },
    ],
    [
      "星巴克新品好喝",
      {},
      { ok: false, reject: "banned", categories: ["brand"] },
    ],
    // 同類只記一次、類別照字母排；不記命中的詞。
    [
      "星巴克跟全家都好喝",
      {},
      { ok: false, reject: "banned", categories: ["brand"] },
    ],
    [
      "星巴克新品好喝，加line聊聊",
      {},
      { ok: false, reject: "banned", categories: ["brand", "contact"] },
    ],
    // 順序固定：內部代號先於詞表；共用詞表先於她的公開回覆詞表。
    [
      "pb_001 說加line聊聊",
      {},
      { ok: false, reject: "internal_id", categories: [] },
    ],
    [
      "想聊就私我",
      { her: true },
      { ok: false, reject: "banned", categories: ["contact"] },
    ],
    ["謝謝寶貝", {}, { ok: true, body: "謝謝寶貝" }],
    [
      "謝謝寶貝",
      { her: true },
      { ok: false, reject: "her_banned", categories: ["intimate"] },
    ],
    [
      "謝謝寶貝，私訊跟你說",
      { her: true },
      {
        ok: false,
        reject: "her_banned",
        categories: ["dm_redirect", "intimate"],
      },
    ],
  ];
  for (const [text, opts, expected] of cases) {
    const label = String(text);
    assertEquals(checkCircleCommentText(text, opts), expected, label);
    assertEquals(
      validateCircleCommentText(text, opts),
      expected.ok ? expected.body : null,
      label,
    );
  }
});

Deno.test("留言串草稿：只收骨架裡的 ref、同一個 ref 只看第一次、不合格的丟掉；整份讀不懂回 null", () => {
  const raw = JSON.stringify({
    comments: [
      { ref: "c1", text: "我也是這樣覺得" },
      { ref: "c2", text: "好" },
      { ref: "c9", text: "不在骨架裡" },
      { ref: "c1", text: "重複的 ref" },
      { ref: "c3", text: "去 7-11 繳費" },
      { ref: "c4", text: "這個我懂" },
      "壞掉的項目",
    ],
  });
  assertEquals(
    [...parseCircleThreadDraft(raw, ["c1", "c2", "c3", "c4"])!.entries()],
    [["c1", "我也是這樣覺得"], ["c4", "這個我懂"]],
  );
  assertEquals(parseCircleThreadDraft("not json", ["c1"]), null);
  assertEquals(
    parseCircleThreadDraft(JSON.stringify({ comments: "x" }), ["c1"]),
    null,
  );
});

Deno.test("內部代號只擋名冊 id 與骨架代號：「D12棟」「F15戰機」這種正常文字照收", () => {
  for (const text of [`${OK}，住在D12棟`, `${OK}，航空展看到F15戰機`]) {
    assertEquals(
      validateCirclePostDraft({ raw: draft(text), format: "F02" }),
      text,
    );
  }
  assertEquals(validateCircleCommentText("回覆c12的那個人"), null);
  assertEquals(validateCircleCommentText("我同意 c2"), null);
});

Deno.test("她本人的回覆另外過她的公開回覆詞表（親密稱呼不行）", () => {
  assertEquals(validateCircleCommentText("謝謝寶貝"), "謝謝寶貝");
  assertEquals(validateCircleCommentText("謝謝寶貝", { her: true }), null);
  const raw = JSON.stringify({
    comments: [{ ref: "c1", text: "謝謝寶貝" }, {
      ref: "c2",
      text: "謝謝寶貝",
    }],
  });
  assertEquals(
    [...parseCircleThreadDraft(raw, ["c1", "c2"], new Set(["c2"]))!.keys()],
    ["c1"],
  );
});

Deno.test("骨架代號看語境：後面接出口、棟、教室這類位置用語是正常文字，其他照擋（#135、#137 主審 P3）", () => {
  for (
    const text of [
      "在 C3 出口等你",
      "住在Ｃ１２棟",
      "我在 C12 棟上班",
      "從 c2 出口出來就看到了",
      "車停在 C3 停車場",
      "搭飛機要到 C3 登機門",
      "C1 教室見",
      "C3號出口人超多",
      "在 C3 大樓樓下等",
      "C3 樓梯口見",
      "C3 樓層的廁所在修",
    ]
  ) {
    assertEquals(validateCircleCommentText(text), text, text);
    assertEquals(
      validateCirclePostDraft({ raw: draft(`${OK}，${text}`), format: "F02" }),
      `${OK}，${text}`,
    );
  }
  for (
    const text of [
      "回覆 C3：我也這樣想",
      "c3 說得對",
      "@c12 你好",
      "我同意 C3",
      "回覆 C3 樓上說的",
      // #137 主審第 2 輪 P3：單一個「樓」字是在講留言。
      "回覆 C3 樓的留言，我也同意",
      "C3 樓主",
      "C3樓說得沒錯",
      // 前面是回覆的語境，後面接位置用語也照擋。
      "回覆 C3 出口那位",
      "@C3 棟的鄰居",
      // 預審 P3：「回復」的寫法、回覆與代號之間夾冒號或多個空白也一樣。
      "回復 c3 出口那位",
      "回覆：c3 出口那位",
      "回覆   c3 出口那位",
    ]
  ) {
    assertEquals(validateCircleCommentText(text), null, text);
  }
});

Deno.test("內部代號不分大小寫；比對前先把全形轉半形、拿掉零寬字元（#135 主審 P3）", () => {
  for (
    const text of [
      "回覆 C3：我也這樣想",
      "回覆 ｃ３：我也這樣想",
      "回覆 Ｃ１２ 的那位",
      "回覆 c\u200B3：我也這樣想",
      "回覆 c\u20603 的那位",
      "跟 PB_017 一樣",
      "跟 ｐｂ＿０１７ 一樣",
      "跟 pb\u200D_017 一樣",
      "跟 p\uFEFFb_017 一樣",
      "CITY_TAIPEI 說的",
      "city\u200C_taipei 說的",
    ]
  ) {
    assertEquals(validateCircleCommentText(text), null, text);
    assertThrows(
      () =>
        validateCirclePostDraft({
          raw: draft(`${OK}，${text}`),
          format: "F02",
        }),
      Error,
      "circle_internal_id",
    );
  }
  // 正常文字照收；存下來的是原文，不是正規化之後的版本。
  for (
    const text of [
      "3C產品又漲價了",
      "多吃維他命C比較不會感冒",
      "C2C 平台賣二手",
      "星爆氣流斬 C8763",
      "住在Ｄ１２棟",
    ]
  ) {
    assertEquals(validateCircleCommentText(text), text);
  }
});
