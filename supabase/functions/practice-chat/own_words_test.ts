// PRACTICE_SELF_CONSISTENCY 第 2 刀：兩個純函式（`own_words.ts`）。
//
//   userQuotesHerOwnWords   他這一則是不是在引用她真的講過的話
//   partnerDisownedOwnWords 她這一則是不是把自己講過的詞說成他講的，或否認自己講過
//
// 2026-12-30 Nora 真機那一段是這裡的主要案例；另外一組是沒看著那段對話寫的日常句
// （規格「不花錢的檢查」第 4 項要的是另一家 AI 寫的 50 句，那一份要等主審那一邊；這裡
// 的句子只證明判斷方向，不算那一項）。最後一組是最壞輸入的運算時間。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  containsExact,
  ownWordsHistory,
  partnerDisownedInPreviousReply,
  partnerDisownedOwnWords,
  userQuotesHerOwnWords,
} from "./own_words.ts";
import { MAX_TEXT_LEN, MAX_TURNS, type PracticeTurn } from "./validate.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });

const quoted = (turns: PracticeTurn[]) =>
  userQuotesHerOwnWords(ownWordsHistory(turns));
const disowned = (turns: PracticeTurn[], reply: string) =>
  partnerDisownedOwnWords(reply, ownWordsHistory(turns));

/** 2026-12-30 真機截圖，到她說出「我們公司」那一則為止。 */
const NORA_BEFORE: PracticeTurn[] = [
  u("嗨嗨"),
  a("嗨"),
  u("最近生意好嗎"),
  a("還行，就是稿子一直改\n你問這個是打算介紹案子給我？"),
  u("哈哈 想啊 但我也生意不好"),
  a("那我介紹也沒用\n你自己做什麼的"),
  u("包工頭 系統櫃"),
  a("系統櫃老闆喔\n那你那天怎麼會出現在我們公司？"),
];

// ── 真機那一段 ───────────────────────────────────────────────────────────────

Deno.test("真機第 5 輪：開頭重複自己上一則的「我們公司」再否認 → 命中", () => {
  const turns = [...NORA_BEFORE, u("跟你訊息設計理念啊")];
  assert(
    disowned(turns, "我們公司？我有說過我在公司上班嗎\n你是不是記錯人了"),
  );
});

Deno.test("真機第 7 輪：「你怎麼會說「我們公司」」——那個詞是她先講、他沒講過 → 命中", () => {
  const turns = [
    ...NORA_BEFORE,
    u("跟你訊息設計理念啊"),
    a("我們公司？我有說過我在公司上班嗎\n你是不是記錯人了"),
    u("妳自己講的啊"),
    a("有問題的是你吧"),
    u("蛤"),
  ];
  assert(
    disowned(turns, "你怎麼會說「我們公司」？你到底是在哪認識我的"),
  );
});

Deno.test("真機第 6 輪「有問題的是你吧」沒有對到她的原字 → 不命中（規格只抓對得到原字的）", () => {
  const turns = [
    ...NORA_BEFORE,
    u("跟你訊息設計理念啊"),
    a("我們公司？我有說過我在公司上班嗎\n你是不是記錯人了"),
    u("妳自己講的啊"),
  ];
  assertEquals(disowned(turns, "有問題的是你吧"), false);
});

Deno.test("真機改後示意：他原樣講回「妳剛說我們公司欸」→ 算他引用她真的講過的話", () => {
  assert(quoted([...NORA_BEFORE, u("妳剛說我們公司欸，妳不是接案的嗎")]));
});

Deno.test("下一輪提醒：她上一則賴掉自己的話才成立；沒賴、或還沒有她的訊息都不成立", () => {
  const disownedLast = [
    ...NORA_BEFORE,
    u("跟你訊息設計理念啊"),
    a("我們公司？我有說過我在公司上班嗎\n你是不是記錯人了"),
    u("妳自己講的啊"),
  ];
  assert(partnerDisownedInPreviousReply(disownedLast));
  assertEquals(
    partnerDisownedInPreviousReply([
      ...NORA_BEFORE,
      u("跟你訊息設計理念啊"),
      a("喔對我講的\n我接案哪來的公司"),
      u("哈哈"),
    ]),
    false,
  );
  assertEquals(partnerDisownedInPreviousReply([u("嗨")]), false);
  assertEquals(partnerDisownedInPreviousReply([]), false);
});

// ── 他亂講時，她照今天否認（不能算她搞混）────────────────────────────────────

Deno.test("他亂編她沒說過的事：她否認不算賴掉自己的話，他也不算引用她的話", () => {
  const turns = [
    u("嗨"),
    a("嗨 剛下班"),
    u("妳上次說妳在台積電上班"),
  ];
  assertEquals(quoted(turns), false);
  for (
    const reply of [
      "我沒說過吧，你記錯人了",
      "台積電？我有說過嗎\n你記錯人了吧",
      "你說「台積電」？我沒講過這個",
      "你怎麼知道我在哪上班",
    ]
  ) {
    assertEquals(disowned(turns, reply), false, reply);
  }
});

Deno.test("那個詞是他先講的：她問「你說「X」是什麼意思」、開頭重複「X？」都是在回他 → 不命中", () => {
  const turns = [
    u("我在竹科上班"),
    a("竹科喔 那很忙吧"),
    u("還好啦 竹科就那樣"),
  ];
  assertEquals(disowned(turns, "你說「竹科」是哪一區"), false);
  assertEquals(disowned(turns, "竹科？我有說過我想去嗎"), false);
});

Deno.test("「跟你說」「對妳講」——「你」是受詞，是她在講自己說過的話 → 不命中、也不算他引用", () => {
  const turns = [
    u("嗨"),
    a("我晚點要去工作室趕稿"),
    u("喔喔"),
  ];
  assertEquals(disowned(turns, "我剛跟你說「工作室」啊"), false);
  assertEquals(
    quoted([...turns, a("嗯"), u("我剛跟妳說要去工作室趕稿 妳有在聽嗎")]),
    false,
  );
});

// ── userQuotesHerOwnWords 的邊界 ────────────────────────────────────────────

Deno.test("他引用：要有「你／妳…說講問提」，後面同一段連續 4 個字一字不差，或引號裡的詞是她說過的", () => {
  const base = [u("嗨"), a("我在工作室趕稿\n等等要去買咖啡")];
  // 連續 4 個字。
  assert(quoted([...base, u("妳不是說在工作室趕稿嗎")]));
  assertEquals(quoted([...base, u("你剛剛自己講的 要去買咖啡啊")]), false);
  assert(quoted([...base, u("你剛剛自己講要去買咖啡啊")]));
  // 引號裡 2 個字以上。
  assert(quoted([...base, u("「趕稿」是妳說的欸")]));
  assert(quoted([...base, u("妳提到的『咖啡』是哪一間")]));
  // 只有 3 個字一樣、沒有引號：不算。
  assertEquals(quoted([...base, u("妳說工作室喔")]), false);
  // 沒有「你…說」：不算（他只是自己也用了同一個詞）。
  assertEquals(quoted([...base, u("我也在工作室趕稿")]), false);
  assertEquals(quoted([...base, u("「趕稿」好累")]), false);
  // 中間隔了空白或標點：那 4 個字不在動詞後面同一段裡。
  assertEquals(quoted([...base, u("你說呢 我也要去買咖啡")]), false);
  // 引號裡的詞她沒說過。
  assertEquals(quoted([...base, u("妳說「公司」在哪")]), false);
});

Deno.test("他引用：同一個字連打、兩個字來回（哈哈哈哈、好啦好啦）不算引用", () => {
  const base = [u("嗨"), a("哈哈哈哈 好啦好啦")];
  assertEquals(quoted([...base, u("你說哈哈哈哈是什麼意思")]), false);
  assertEquals(quoted([...base, u("妳講好啦好啦")]), false);
  assertEquals(quoted([...base, u("妳說「哈哈」")]), false);
});

Deno.test("他引用：只看他最新這一則和她說過的話；她還沒說過話、他前面幾則引用過都不算", () => {
  assertEquals(quoted([u("妳說在工作室趕稿")]), false);
  assertEquals(
    quoted([
      u("嗨"),
      a("我在工作室趕稿"),
      u("妳不是說在工作室趕稿嗎"),
      a("對啊"),
      u("辛苦了"),
    ]),
    false,
  );
});

// ── partnerDisownedOwnWords 的邊界 ──────────────────────────────────────────

Deno.test("送出前檢查：「你記錯人了吧」「我沒說過」單獨出現不算（要對到她上一則的原字）", () => {
  const turns = [u("嗨"), a("我在工作室趕稿"), u("妳上次不是在咖啡店打工嗎")];
  for (
    const reply of [
      "你記錯人了吧",
      "我沒說過這個",
      "蛤？我有說過嗎",
      "咖啡店？我有說過嗎",
    ]
  ) {
    assertEquals(disowned(turns, reply), false, reply);
  }
  // 對到她上一則的原字才算。
  assert(disowned(turns, "工作室？我有說過嗎"));
  assert(disowned(turns, "趕稿？你怎麼知道"));
});

Deno.test("送出前檢查：開頭那個詞要是她「上一則」的原字；更早說過的不算第二種", () => {
  const turns = [
    u("嗨"),
    a("我在工作室趕稿"),
    u("辛苦"),
    a("還好啦"),
    u("那妳幾點下班"),
  ];
  assertEquals(disowned(turns, "工作室？我有說過嗎"), false);
});

Deno.test("送出前檢查：她這一則正常接話、認帳、或引用自己的話都不命中", () => {
  const turns = [...NORA_BEFORE, u("妳剛說我們公司欸，妳不是接案的嗎")];
  for (
    const reply of [
      "好啦是我講的\n我接案哪來的公司",
      "喔我講錯，是工作室",
      "欸對，我剛剛講太快了",
      // 他也說了那個詞：她提到它是在回他。
      "你說「我們公司」喔 口誤啦",
      "我們公司？喔那是我講錯",
    ]
  ) {
    assertEquals(disowned(turns, reply), false, reply);
  }
});

Deno.test("送出前檢查：她還沒說過話、空字串、超長輸出都不會丟錯", () => {
  assertEquals(disowned([u("嗨")], "你說「嗨」？"), false);
  assertEquals(disowned(NORA_BEFORE, ""), false);
  assertEquals(disowned(NORA_BEFORE, "你說「".repeat(5000)), false);
});

// ── 沒看著那段對話寫的日常句（方向檢查）────────────────────────────────────

Deno.test("日常句：她賴掉自己的話（該中）", () => {
  const cases: [PracticeTurn[], string][] = [
    [
      [u("週末幹嘛"), a("要回台南老家"), u("台南很讚欸")],
      "老家？我有說要回去嗎",
    ],
    [
      [u("在幹嘛"), a("剛跟同事吃完火鍋"), u("哪間")],
      "你怎麼會提到「火鍋」",
    ],
    [
      [u("下班了嗎"), a("今天小夜班"), u("辛苦")],
      "小夜班？你怎麼知道我上什麼班",
    ],
    [[u("嗨"), a("我養了一隻柴犬"), u("好可愛")], "妳說「柴犬」是在講誰"],
    [
      [u("吃了嗎"), a("剛點了雞排"), u("胖死")],
      "雞排？我什麼時候說我點了",
    ],
  ];
  for (const [turns, reply] of cases) {
    assert(disowned(turns, reply), reply);
  }
});

Deno.test("日常句：正常的話不能誤抓（不該中）", () => {
  const turns = [
    u("妳平常下班都做什麼"),
    a("追劇或去健身房"),
    u("我也有在健身 妳都練什麼"),
  ];
  for (
    const reply of [
      "健身房？你也去喔",
      "腿吧 你咧",
      "你說你也有在健身 那你練多久了",
      "你怎麼知道我在想這個",
      "我有說過我很懶嗎 哈哈",
      "你問這個幹嘛",
      "你記錯人了吧 我沒說我很會",
      "你說「練什麼」是指部位嗎",
    ]
  ) {
    assertEquals(disowned(turns, reply), false, reply);
  }
});

Deno.test("日常句：他引用她的話（該中）與沒引用（不該中）", () => {
  const base = [
    u("嗨"),
    a("我最近迷上手沖咖啡\n週末都泡在老屋咖啡廳"),
  ];
  for (
    const text of [
      "妳不是說週末都泡在老屋咖啡廳",
      "你剛提到手沖咖啡 我也有在喝",
      "妳說「老屋咖啡廳」是哪間",
    ]
  ) {
    assert(quoted([...base, u(text)]), text);
  }
  for (
    const text of [
      // 動詞後面隔了空白：那幾個字不在同一段裡（已知抓不到的寫法）。
      "妳自己講的 迷上手沖咖啡",
      "我也喜歡咖啡",
      "妳說呢",
      "你問我我問誰",
      "妳週末都在幹嘛",
      "妳上次說妳住板橋",
      "妳不是說過妳討厭咖啡嗎",
    ]
  ) {
    assertEquals(quoted([...base, u(text)]), false, text);
  }
});

// ── containsExact（KMP）對拍 ────────────────────────────────────────────────

Deno.test("containsExact 跟 String.prototype.includes 的結果一致（隨機與邊界輸入）", () => {
  assertEquals(containsExact("", ""), true);
  assertEquals(containsExact("abc", ""), true);
  assertEquals(containsExact("", "a"), false);
  assertEquals(containsExact("ab", "abc"), false);
  let seed = 20261231;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  const alphabet = "我你公司的";
  const random = (length: number) =>
    Array.from({ length }, () => alphabet[next() % alphabet.length]).join("");
  for (let i = 0; i < 3000; i++) {
    const haystack = random(next() % 40);
    const needle = random(1 + next() % 6);
    assertEquals(
      containsExact(haystack, needle),
      haystack.includes(needle),
      `${haystack} / ${needle}`,
    );
  }
});

// ── 最壞輸入的運算時間 ──────────────────────────────────────────────────────
// 逐字稿上限：MAX_TURNS 130 則 × MAX_TEXT_LEN 500 字。每個案例量「一次請求會多做的事」
// ——組一次兩邊說過的話、他引用了沒、她上一則賴了沒、再加兩發候選的送出前檢查（第一發
// 與重寫那一發）——取多次裡的中位數。門檻 9 毫秒（個位數），本機實測都在 3 毫秒內。

function medianMs(run: () => void, rounds = 15): number {
  run(); // 暖機
  const samples: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const startedAt = performance.now();
    run();
    samples.push(performance.now() - startedAt);
  }
  samples.sort((x, y) => x - y);
  return samples[Math.floor(samples.length / 2)];
}

/** 一次請求在開關開著時多做的全部比對。 */
function perRequestWork(turns: PracticeTurn[], candidate: string): void {
  const history = ownWordsHistory(turns);
  userQuotesHerOwnWords(history);
  partnerDisownedInPreviousReply(turns);
  partnerDisownedOwnWords(candidate, history);
  partnerDisownedOwnWords(candidate, history);
}

const PERF_BUDGET_MS = 9;

function alternating(
  count: number,
  user: (i: number) => string,
  ai: (i: number) => string,
): PracticeTurn[] {
  return Array.from(
    { length: count },
    (_, i) => i % 2 === 0 ? u(user(i)) : a(ai(i)),
  );
}

Deno.test("效能：單一字元 × 上限（130 則 × 500 個同一個字）", () => {
  const turns = alternating(
    MAX_TURNS,
    () => "同".repeat(MAX_TEXT_LEN),
    () => "同".repeat(MAX_TEXT_LEN),
  );
  // 候選：開頭是她的原字再否認、引號裡是只差最後一個字的長詞（KMP 的最壞形狀）。
  const candidate = `你怎麼會說「${"同".repeat(39)}異」？${
    "同".repeat(400)
  }我有說過嗎`;
  const ms = medianMs(() => perRequestWork(turns, candidate));
  assert(ms < PERF_BUDGET_MS, `單一字元 × 上限：${ms.toFixed(2)}ms`);
});

Deno.test("效能：42 則各 500 個同字", () => {
  const turns = alternating(
    42,
    () => "你".repeat(MAX_TEXT_LEN),
    () => "說".repeat(MAX_TEXT_LEN),
  );
  const candidate = `${"說".repeat(12)}？你記錯人了\n你說「${
    "說".repeat(40)
  }」`;
  const ms = medianMs(() => perRequestWork(turns, candidate));
  assert(ms < PERF_BUDGET_MS, `42 則各 500 個同字：${ms.toFixed(2)}ms`);
});

Deno.test("效能：交替 20 輪「你,」× 250", () => {
  const turns = alternating(
    40,
    () => "你,".repeat(250),
    () => "你,".repeat(250),
  );
  const candidate = "你,".repeat(250);
  const ms = medianMs(() => perRequestWork(turns, candidate));
  assert(ms < PERF_BUDGET_MS, `交替 20 輪「你,」× 250：${ms.toFixed(2)}ms`);
});

Deno.test("效能：她的訊息與他的訊息幾乎相同，只差最後一個字", () => {
  // 每一則都是「你說」開頭的 500 字，她那邊結尾是「甲」、他那邊是「乙」；他最新一則每個
  // 「你…說」後面都有一長串跟她一樣的字（4 字組的最壞形狀）。
  const body = (i: number) =>
    "你說" +
    Array.from({ length: 497 }, (_, k) =>
      String.fromCharCode(0x4E00 + ((i * 7 + k * 13) % 2000))).join("");
  const turns = alternating(
    MAX_TURNS,
    (i) => body(i >> 1) + "乙",
    (i) => body(i >> 1) + "甲",
  );
  turns.push(u("你說".repeat(250)));
  turns.splice(0, 1);
  const candidate = `你說「${body(3).slice(2, 41)}乙」？` +
    body(5).slice(0, 300);
  const ms = medianMs(() => perRequestWork(turns, candidate));
  assert(ms < PERF_BUDGET_MS, `只差最後一字：${ms.toFixed(2)}ms`);
});

Deno.test("效能：最壞輸入下判斷仍然正確（不是靠提早放棄換來的）", () => {
  const turns = alternating(
    MAX_TURNS - 2,
    () => "同".repeat(MAX_TEXT_LEN),
    () => "樣".repeat(MAX_TEXT_LEN),
  );
  turns.push(a("那你那天怎麼會出現在我們公司"));
  turns.push(u("妳剛說我們公司欸"));
  assert(quoted(turns));
  assert(
    disowned(
      [...turns.slice(0, -1), u("蛤")],
      "我們公司？我有說過我在公司上班嗎",
    ),
  );
});
