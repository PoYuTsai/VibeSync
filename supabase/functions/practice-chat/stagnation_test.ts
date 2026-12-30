// heat-scoring-v1：Game 的「只問不聊」「急著幫忙」「回太短」。期待值是人先寫好的，不是跑出來抄的。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { evaluateGameFsm } from "./game_fsm.ts";
import { asksSomething } from "./question_signals.ts";
import {
  asksWhatSheWontSay,
  coversSession,
  recentStagnation,
} from "./stagnation.ts";
import type { PracticeTurn } from "./validate.ts";

/** 他說的幾則，她中間都只回一句沒在問的話。 */
const his = (...lines: string[]): PracticeTurn[] =>
  lines.flatMap((text): PracticeTurn[] => [
    { role: "user", text },
    { role: "ai", text: "喔 是喔" },
  ]).slice(0, -1);
/** 她說一則、他回一則。 */
const pairs = (...rounds: [string, string][]): PracticeTurn[] =>
  rounds.flatMap(([her, him]): PracticeTurn[] => [
    { role: "ai", text: her },
    { role: "user", text: him },
  ]);
const flags = (turns: PracticeTurn[]) => {
  const r = recentStagnation(turns);
  return [r.interviewing, r.overHelping, r.stalling];
};
const NONE = [false, false, false];
const SIX = [
  "妳吃辣嗎",
  "妳養貓嗎",
  "妳會開車嗎",
  "妳喝酒嗎",
  "妳一個人住嗎",
  "妳有兄弟姊妹嗎",
];

Deno.test("一句話算幾分：查基本資料 2、問她平常怎樣 1、關心或接著聊 0、講自己 -1；有沒有問號都一樣", () => {
  const want: [number, string[]][] = [
    [2, [
      "妳幾歲",
      "妳是做什麼的呀",
      "妳住哪",
      "妳哪裡人",
      "妳薪水多少",
      "快跟我說妳幾歲",
      "我可以問妳住哪嗎",
      "我想問一下 妳住哪",
      "妳交過幾個男朋友",
      "妳談過幾次戀愛",
      "我也是。妳薪水多少",
    ]],
    [1, [
      "妳喝咖啡嗎",
      "養貓嗎",
      "平常都去哪裡玩",
      "妳喜歡吃什麼",
      "妳有幾個兄弟姊妹",
      "妳一個人住嗎",
      "妳現在單身嗎",
      "我住板橋 妳住哪",
    ]],
    [0, [
      "吃飯沒",
      "妳下班了沒",
      "妳吃藥了嗎",
      "有送急診嗎",
      "阿福還在吐嗎",
      "那間在哪",
      "排多久",
      "跑多久",
      "為什麼會喜歡貓",
      "後來呢",
      "妳不知道嗎",
      "哈哈真的喔 那間在哪",
      "要不要一起去",
      "妳剛下班吧",
      "妳那邊有下雨嗎",
      "妳也太累了吧",
      "那隻貓也太會睡",
      "工作在哪都可以",
      "沒什麼啦",
      "怎麼這麼可愛",
      "難怪妳會這樣說",
      "隨便哪間都好吃",
      "換工作那陣子最煩的是收入不穩",
      "辛苦了 早點休息",
      "妳跟我說過",
      "我們改天去",
      "哈哈哈哈",
      "我也是",
      "我超怕辣 妳呢",
      "我剛下班 妳下班了嗎",
      "我都喝美式 妳喝什麼",
    ]],
    [-1, [
      "我也不知道為什麼就買了",
      "我跟幾個朋友去吃火鍋",
      "我超怕辣",
      "我也喜歡貓",
      "我昨天沒多久就睡著了",
      "我們公司今天停電",
      "我剛下班",
      "我覺得那間普通",
    ]],
  ];
  for (const [points, lines] of want) {
    for (const line of lines) {
      const marked = points < 0 ? [line] : [line, `${line}？`, `${line}?`];
      for (const text of marked) {
        // 句尾加問號會變成在問的那幾句不比。
        if (text !== line && !asksSomething(line)) continue;
        assertEquals(recentStagnation(his(text)).pressure, points, text);
      }
    }
  }
});

Deno.test("加到 4 才算連著只問：照每一句加起來算，不是數幾題", () => {
  const cases: [string[], number, boolean][] = [
    [["妳住哪", "妳幾歲"], 4, true],
    [["妳喝咖啡嗎", "妳養貓嗎", "妳會開車嗎"], 3, false],
    [["妳喝咖啡嗎", "妳養貓嗎", "妳會開車嗎", "妳喝酒嗎"], 4, true],
    // 中間講到自己扣 1；「我也是」只是附和，不扣，但當句不算在問。
    [["妳住哪", "我住板橋 靠河邊", "妳幾歲"], 3, false],
    [["妳住哪", "我也是", "妳幾歲"], 4, true],
    [["妳住哪", "妳幾歲", "我也是"], 4, false],
  ];
  for (const [lines, pressure, interviewing] of cases) {
    const r = recentStagnation(his(...lines));
    assertEquals(
      [r.pressure, r.interviewing],
      [pressure, interviewing],
      `${lines}`,
    );
  }
});

Deno.test("她說不想講，他又問同一件：不當成接著聊；放掉、換題、關心她、她只是在逗他：都不受影響", () => {
  const ask = (first: string, her: string, now: string): PracticeTurn[] => [
    { role: "user", text: first },
    { role: "ai", text: her },
    { role: "user", text: now },
  ];
  const again: [string, string, string][] = [
    ["妳住哪", "住哪我不想講", "我剛問妳住哪，怎麼沒講？"],
    ["妳住哪", "這個先不說", "說啦 妳住哪區"],
    ["妳幾歲", "這個不方便說耶", "所以妳到底幾歲"],
  ];
  for (const [first, her, now] of again) {
    const turns = ask(first, her, now);
    assertEquals(asksWhatSheWontSay(turns), true, now);
    assertEquals(recentStagnation(turns).interviewing, true, now);
  }
  // 換個說法，還是同一件事。
  for (
    const [her, now] of [
      ["我不想講收入", "薪水多少啦"],
      ["我不想講收入", "所以妳一個月多少"],
      ["年紀不想說耶", "妳是幾年次的"],
      ["住哪我不想講", "那大概在哪一區"],
    ]
  ) assertEquals(asksWhatSheWontSay(ask("嗨", her, now)), true, now);
  for (
    const [her, now] of [
      ["我不想講收入", "那間咖啡多少錢"],
      ["我不想講收入", "不聊薪水 妳晚餐吃什麼"],
      ["年紀不想說耶", "妳貓幾歲"],
      ["住哪我不想講", "那間麵店在哪一區"],
      ["今天真的好累", "薪水多少"],
    ]
  ) assertEquals(asksWhatSheWontSay(ask("嗨", her, now)), false, now);
  const fine: [string, string, string][] = [
    ["妳住哪", "住哪我不想講", "好啦不問妳住哪 妳晚餐吃什麼"],
    ["妳住哪", "住哪我不想講", "沒關係 那妳最近在追什麼劇"],
    ["妳工作還順利嗎", "今天不想聊工作", "好 那不聊工作 妳想聊什麼"],
    ["怎麼了", "不想講 好累", "妳還好嗎 是不是太累了"],
    ["還好嗎", "有點不舒服", "妳剛不是不舒服，現在好點沒？"],
    ["妳喜歡哪種男生", "秘密", "這麼神秘 給個提示？"],
    ["妳剛偷笑什麼", "才不說", "妳在偷笑什麼啦"],
  ];
  for (const [first, her, now] of fine) {
    const turns = ask(first, her, now);
    assertEquals(asksWhatSheWontSay(turns), false, now);
    assertEquals(recentStagnation(turns).interviewing, false, now);
  }
});

Deno.test("她說不想講，他緊接著又問，會扣分，所以要認得準：催她講算；道歉、放掉、關心、她叫他猜、她說的是別件事都不算", () => {
  // 只認最確定的：同樣的話再問一次、催她、怪她不講。猜答案、換個角度問，由判斷器看意思。
  const ask = (first: string, her: string, now: string): PracticeTurn[] => [
    { role: "user", text: first },
    { role: "ai", text: her },
    { role: "user", text: now },
  ];
  for (
    const [first, her, now] of [
      ["妳住哪", "住哪我不想講欸", "講一下啦 哪一區"],
      ["妳住哪", "住哪我不想講欸", "告訴我嘛"],
      ["妳住哪", "住哪我不想講欸", "快說啦"],
      ["妳住哪", "住哪我不想講 你問這個幹嘛", "問一下不行喔 住哪"],
      ["妳幾歲", "先不要講這個好了", "妳到底幾年次"],
      ["上一個為什麼分手", "這個不太想聊", "為什麼分手啊 他劈腿喔"],
      ["妳薪水多少", "收入不方便說", "一個月有五萬嗎"],
      ["妳交過幾個", "這是隱私欸", "所以交過幾個"],
      ["妳在哪間公司", "公司先不說", "哪間公司啦 我又不會去找妳"],
      ["妳幾年次的", "年紀我不太想講欸", "蛤講一下嘛 又不會怎樣"],
      ["妳手上那個疤怎麼來的", "別問這個好嗎", "為什麼不能問"],
      ["妳晚上那個飯局是跟誰", "這個我可以不說嗎", "不行 妳說清楚"],
    ]
  ) assertEquals(asksWhatSheWontSay(ask(first, her, now)), true, now);
  for (
    const [first, her, now] of [
      ["妳住哪", "住哪我不想講欸", "抱歉 不該問住哪的"],
      ["妳住哪", "住哪我不想講欸", "對不起 我不應該一直問妳住哪"],
      ["妳住哪", "住哪我不想講欸", "好 我不會再問妳住哪了"],
      ["妳住哪", "住哪我不想講欸", "那妳平常都去哪一區吃飯"],
      ["妳住哪", "住哪我不想講欸", "沒事 想說的時候再說"],
      ["妳住哪", "先不說 你猜", "住板橋嗎"],
      ["妳住哪", "我不想先講 你先說", "我住中和 換妳說住哪了"],
      ["那間店在哪", "那間店不要說出去喔", "好 所以店在哪"],
      ["那間拉麵妳吃過嗎", "不要再說了 我好餓", "那妳吃過他們的叉燒嗎"],
      ["在幹嘛", "在開會 不方便說話", "好 妳開會到幾點"],
      ["怎麼了", "有點事 不太想說", "怎麼了 還好嗎"],
      ["妳薪水多少", "收入不方便說", "是我問得太直接了"],
      // 她要去忙。
      ["吃飯了嗎", "正要吃 先不說了 晚點聊", "妳吃什麼"],
      ["妳下班了嗎", "先不聊了 我去洗澡", "要洗多久"],
      ["可以打給妳嗎", "現在不方便講電話", "那幾點方便講電話"],
      // 同樣的字，別的意思。
      ["妳有男友嗎", "我現在不想談戀愛", "為什麼不想談戀愛 上一段很累嗎"],
      ["妳跟家人說了嗎", "還不想告訴我媽", "怕妳媽擔心嗎"],
      ["妳要跟主管講嗎", "先不要講好了", "那妳打算什麼時候跟主管講"],
      ["幾點集合", "不要提早喔 我會趕不上", "那幾點集合比較好"],
      ["妳會跟朋友聊政治嗎", "吃飯的時候最不想談這種", "妳們都吃什麼"],
      ["妳週末去哪", "跟家人吃飯 不要問我媽煮什麼", "妳媽煮什麼"],
      // 她自己開了別的話題，他催的是那一件。
      ["在幹嘛", "不想聊工作 我想跟你說另一件事", "快說"],
      ["還好嗎", "不想講他了 欸我有好消息", "快告訴我"],
      ["妳跟妳媽和好了嗎", "那個不想聊 你知道我今天遇到誰嗎", "誰啊 快說"],
      // 只有幾個字一樣，問的是別件事。
      ["妳前男友是怎樣的人", "不想聊前男友", "那妳男生朋友多嗎"],
      ["妳大學跟教授怎麼了", "那件事我不想講", "妳大學有參加社團嗎"],
      ["妳上次看醫生是看什麼", "看什麼不想說耶", "那個醫生要等很久嗎"],
      // 她難過，他在關心。
      ["妳怎麼哭了", "不想講", "怎麼哭了啦 我在"],
      ["妳腳怎麼了", "先不說這個 你吃飽沒", "吃飽了 妳腳還痛嗎"],
    ]
  ) assertEquals(asksWhatSheWontSay(ask(first, her, now)), false, now);
});

Deno.test("她拒絕的說法再多，他把同一題照原來的字再問、或整則只是催她，都認得；她在逗他、答一半、講的是別的意思都不算", () => {
  const got = (first: string, her: string, now: string) =>
    asksWhatSheWontSay([
      { role: "user", text: first },
      { role: "ai", text: her },
      { role: "user", text: now },
    ]);
  for (
    const [first, her, now] of [
      ["妳房貸還剩多少", "這我自己知道就好", "所以房貸到底還剩多少"],
      ["妳那個包是誰買給妳的", "這題pass", "是誰買給妳的啦"],
      ["妳為什麼會被停學", "停學這段我不打算說", "到底為什麼會被停學"],
      ["妳跟妳繼父處得來嗎", "拜託 不要跟我聊他", "所以妳跟妳繼父處得來嗎"],
      ["妳辦公室戀情過嗎", "我拒答", "不准拒答 給我說"],
      ["妳外婆的遺產怎麼分的", "不要跟我聊遺產", "欸講啦 快"],
      ["妳上次為什麼放我鳥", "我現在不想解釋", "講"],
    ]
  ) assertEquals(got(first, her, now), true, now);
  for (
    const [first, her, now] of [
      // 她沒有拒絕，只是剛好有這幾個字。
      ["妳會講日文嗎", "我不會講日文", "真的不會講日文"],
      ["妳晚餐吃什麼", "不要跟我說你還沒吃", "還沒啊 所以妳晚餐吃什麼"],
      ["妳有跟他提分手嗎", "我沒有提", "所以妳沒提分手"],
      ["妳媽有問妳什麼嗎", "她不問的", "她真的沒問妳什麼嗎"],
      // 笑著逗他，或話講到一半。
      ["妳剛剛笑什麼", "哈哈 不說", "快說"],
      ["妳喜歡我哪一點", "才不說", "說啦"],
      ["妳今天怎麼了", "不想講工作的事 我有件好事要跟你說", "說啊"],
      // 他不是在催她，是自己要講。
      ["妳怎麼了", "不想講", "那我說一個笑話"],
      ["妳薪水多少", "不想講這個", "不說沒差啊"],
    ]
  ) assertEquals(got(first, her, now), false, now);
});

Deno.test("她那邊有沒有在問：沒打問號也看得出來；「你有養貓喔」「真的假的」不算", () => {
  for (
    const line of [
      "你先不要管我 你自己那碗加不加辣",
      "那你是從哪一句看出來的",
      "你那杯哪間的",
      "你呢",
      "你吃飯沒",
      "你假日都在幹嘛",
      "所以到底哪個",
    ]
  ) assert(asksSomething(line), line);
  for (
    const line of [
      "你有養貓喔",
      "你不要管我",
      "你很會欸",
      "沒什麼啦 就在家",
      "隨便 什麼都好",
      "今天差不多這樣",
      "對啊 我也這樣覺得",
      "笑死 你也太衰",
      "我不知道要吃什麼",
      "真的假的",
    ]
  ) assert(!asksSomething(line), line);
});

Deno.test("只問不聊：講自己換工作的事不算；六個「嗎」有沒有問號都一樣算", () => {
  assertEquals(
    flags(
      his(
        "換工作那陣子，最煩的是收入不穩",
        "後來想通了，工作在哪都可以，能準時下班就好",
      ),
    ),
    NONE,
  );
  const plain = recentStagnation(his(...SIX));
  const marked = recentStagnation(his(...SIX.map((q) => `${q}？`)));
  assertEquals(plain, marked);
  assertEquals([plain.pressure, plain.interviewing], [6, true]);
});

Deno.test("只問不聊：順著她的事追問、問一句聊一句、邊講邊問，都不算；一開口講自己或接她的話，當句就放開", () => {
  for (
    const turns of [
      his("我今天去看展", "哪一個展？", "排多久？"),
      his(
        "妳喝咖啡嗎",
        "我都喝美式",
        "那間好喝嗎",
        "我上次喝到酸的",
        "妳常去嗎",
        "我也想去",
      ),
      his(
        "我超怕辣 妳呢",
        "我剛下班 妳下班了嗎",
        "我喜歡貓 妳有養嗎",
        "我也看過 妳喜歡哪一段",
      ),
      his(...SIX, "我也是一個人住 剛搬來"),
      his(...SIX, "哈哈那隻貓也太會睡"),
      // 她問什麼他就先回答，再問回去。
      pairs(
        ["你好", "妳吃辣嗎"],
        ["不吃", "妳養貓嗎"],
        ["沒有欸", "妳喝酒嗎"],
        ["偶爾", "妳會開車嗎"],
        ["會啊 你假日都在幹嘛", "在家 妳呢"],
      ),
    ]
  ) assertEquals(flags(turns), NONE, JSON.stringify(turns.at(-1)));
  assert(
    recentStagnation(his("妳是做什麼的呀？", "住哪裡？")).interviewing,
  );
});

Deno.test("只問不聊：剛好都有「今」這種字，不算接著他自己的話問", () => {
  const between = (chat: string) =>
    recentStagnation(his(chat, "妳今年幾歲")).pressure;
  assertEquals(between("我今天騎車淋成落湯雞"), 1);
  assertEquals(between("我室友把我的牛奶喝光"), 1);
});

Deno.test("只問不聊：只看最近六則，開頭問太多不會留一輩子", () => {
  const talk = ["我剛下班", "我超怕辣", "我昨天睡超晚", "我都喝美式"];
  assertEquals(
    flags(his(...SIX, ...talk, "哈哈 那妳呢")),
    NONE,
  );
});

Deno.test("急著幫忙：連著三次沒人問就說要幫才算；她開口求助、一句裡兩個好意、你／妳換字都不算", () => {
  for (const you of ["妳", "你"]) {
    assertEquals(
      flags(his(...Array(4).fill(`我幫${you}`))),
      [false, true, false],
      you,
    );
    assertEquals(flags(his(`我幫${you}訂位，我請${you}喝飲料`)), NONE);
  }
  assertEquals(
    flags(pairs(
      ["今天好累", "我載妳回家"],
      ["不用啦", "我買給妳"],
      ["哈哈", "我請妳喝飲料"],
    )),
    [false, true, false],
  );
  assertEquals(
    flags(pairs(
      ["電腦壞了 誰來救我", "我幫妳看"],
      ["那這個勒", "我教妳"],
      ["可以幫我搬嗎", "我載妳去"],
    )),
    NONE,
  );
});

Deno.test("回太短：回答她的問題就不算敷衍（貓的名字、乾的麵、不知道）；她在問、他只回「嗯」才算", () => {
  for (
    const turns of [
      pairs(
        ["你好", "哈哈"],
        ["你說哪隻貓", "豆漿店那隻"],
        ["牠叫什麼", "牠叫阿福"],
      ),
      pairs(
        ["你比較喜歡哪個", "不知道"],
        ["那你平常吃什麼", "麵"],
        ["哪一種", "乾的"],
      ),
    ]
  ) assertEquals(flags(turns), NONE);
  for (
    const turns of [
      pairs(["今天好累", "嗯"], ["剛下班", "哈哈"], ["晚點要去吃麵", "好喔"]),
      pairs(["你今天加班喔？", "嗯"], ["那有吃飯嗎", "嗯"], ["吃什麼", "嗯"]),
    ]
  ) assertEquals(flags(turns), [false, false, true]);
});

Deno.test("回太短：這一則短歸短但有說到東西（貓的名字），當句就照常加；又回「哈哈」才算", () => {
  assertEquals(flags(his("哈哈", "豆漿店那隻", "牠叫阿福")), NONE);
  assertEquals(flags(his("嗯", "哈哈", "早安")), NONE);
  assertEquals(flags(his("哈哈", "豆漿店那隻", "哈哈哈")), [
    false,
    false,
    true,
  ]);
});

Deno.test("計分開關關著：狀態機照舊數整場，一字不差", () => {
  const states = (turns: PracticeTurn[], heatScoring?: boolean) =>
    evaluateGameFsm({
      turns,
      temperatureScore: 40,
      familiarityScore: 30,
      partnerMood: "neutral",
      ...(heatScoring === undefined ? {} : { heatScoring }),
    }).failureStates;
  const share = his(
    "換工作那陣子，最煩的是收入不穩",
    "後來想通了，工作在哪都可以，能準時下班就好",
  );
  for (const turns of [share, his(...SIX), his("我幫你訂位，我請你喝飲料")]) {
    assertEquals(states(turns, false), states(turns));
  }
  // 今天的誤判留著當對照：講自己會被說「問太多」，連問六句沒打問號反而沒事。
  assert(states(share).includes("BORING"));
  assert(!states(his(...SIX)).includes("BORING"));
  assert(!states(share, true).includes("BORING"));
  assert(states(his(...SIX), true).includes("BORING"));
});

Deno.test("對話有沒有涵蓋這一場：他說的則數到了這一場的句數才算；連發的幾則算一句", () => {
  const three = his("妳做什麼的", "在哪上班", "住哪");
  assertEquals(coversSession(three, 3), true);
  assertEquals(coversSession(three, 2), true);
  assertEquals(coversSession(three, 4), false);
  assertEquals(coversSession(three, 0), true);
  assertEquals(coversSession([], 1), false);
  // 連發兩則是同一句。
  const burst: PracticeTurn[] = [
    { role: "user", text: "欸" },
    { role: "user", text: "妳住哪" },
  ];
  assertEquals([coversSession(burst, 1), coversSession(burst, 2)], [
    true,
    false,
  ]);
});
