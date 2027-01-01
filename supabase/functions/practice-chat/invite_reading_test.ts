// heat-response-v1（升溫改版 PR 5）：他這句是不是在約她、她怎麼回那個約。
// 期待值是人先寫好的（Bruce 的參考測試與規格的例句），不是跑出來抄的。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  changesToPrivatePlan,
  HER_NEGATION_RE,
  herAnswerToHim,
  herInviteAnswer,
  HIS_INVITE_READ_MAX_CHARS,
  INVITE_READING_MAX_CHARS,
  type InviteAnswer,
  inviteLevelInContext,
  inviteStoppedAfterGuardedReply,
  inviteStoppedAfterReply,
  readableReply,
  sheInvites,
  sheInvitesForSure,
  sheOpensUp,
  sheOpensUpForSure,
  SOMEONE_SAID_RE,
  TIME_AND_PLAN_RE,
} from "./invite_reading.ts";
import { practiceInviteLevelFor } from "./practice_invite.ts";
import type { PracticeTurn } from "./validate.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });

Deno.test("認得出他在約：沒說「一起」、寫成「要不要一起」也算", () => {
  for (
    const line of [
      "這禮拜六下午，去喝妳說的那家咖啡？",
      "這禮拜六下午去喝咖啡？",
      "這週六下午一起喝咖啡？",
      "要不要一起去喝咖啡",
      "那改天一起喝咖啡",
      "週末去看展？",
      "那明天晚上去吃拉麵好不好",
      "妳要不要跟我一起去看電影",
      "要不要出來喝咖啡",
      "哪天一起去爬山吧",
      "我跟朋友週末去唱歌 妳要不要一起",
    ]
  ) assertEquals(inviteLevelInContext(line) !== "none", true, line);
});

Deno.test("規格的三句約法都認得；「妳週末都去喝咖啡嗎」不算；共用的 practiceInviteLevelFor 沒有被放寬", () => {
  const THREE = [
    "這禮拜六下午，去喝妳說的那家咖啡？",
    "要不要一起去喝咖啡",
    "那改天一起喝咖啡",
  ];
  for (const line of THREE) {
    assert(inviteLevelInContext(line) !== "none", line);
  }
  assertEquals(inviteLevelInContext("妳週末都去喝咖啡嗎"), "none");
  assertEquals(inviteLevelInContext("妳週末都去喝咖啡嗎？"), "none");
  // 共用的那一支（提示與拆解卡守門也在用）照舊：第一句它今天認不出，這一張沒有去改它。
  assertEquals(practiceInviteLevelFor(THREE[0]), "none");
  // 「妳週末都去喝咖啡嗎」共用的那一支今天會當成在約；只有她這一輪怎麼回改用新的讀法。
  assertEquals(practiceInviteLevelFor("妳週末都去喝咖啡嗎"), "direct");
  // 共用的認得的，這裡一律照它的等級。
  for (
    const line of ["改天一起吃飯？", "週末一起去看展吧", "找一天出來喝咖啡吧"]
  ) {
    assertEquals(inviteLevelInContext(line), practiceInviteLevelFor(line));
  }
});

Deno.test("不是在約：講自己的行程、問她平常、過去的事、別人的約、單純喜歡", () => {
  for (
    const line of [
      "我禮拜六去喝咖啡",
      "妳昨天晚上去看電影？",
      "晚上去看電影了？",
      "我也喜歡咖啡",
      "改天再看看",
      "明天我也想喝咖啡",
      "妳週末都去喝咖啡嗎？",
      "妳平常週末去哪",
      "不要一起去喝咖啡啦",
      "在想要不要一起去",
      "妳明天要上班嗎",
      "我們公司禮拜五去唱歌",
      "我跟朋友週末去看展",
      "昨天一起喝咖啡的是誰",
      "妳跟妳姐一起去的喔",
      "阿福還在吐嗎",
    ]
  ) assertEquals(inviteLevelInContext(line), "none", line);
  // 她剛說的行程，他跟著唸一次。
  const plan = "我禮拜六要去看展";
  assertEquals(inviteLevelInContext("禮拜六去看展？", plan), "none");
  assertEquals(inviteLevelInContext("禮拜六一起去看展？", plan), "direct");
});

Deno.test("她怎麼回：改期、先保留、不要、明說不想見面，以後也不要，都分開；整則一起看", () => {
  const want: [InviteAnswer, string[]][] = [
    ["another_time", [
      "這週剛好要值班，下週呢",
      "這週要值班，下週呢",
      "禮拜六不行欸 禮拜天可以",
    ]],
    ["not_now", [
      "改天啦 這禮拜好累",
      "先聊聊再說",
      "也太快了吧",
      "也太快了吧 先聊聊",
      "我們才剛認識欸",
      "再看看",
      "下次吧",
    ]],
    ["flat_no", ["不要", "不行啦", "才不要勒 哈哈", "不要啦我怕胖"]],
    ["declined", [
      "我還不想見面，就聊天吧",
      "我不跟網友見面",
      "今天別再約我了",
      "別一直問我要不要出去",
      "目前沒有想見面 先這樣聊就好",
      "我不想約會 只想認識朋友",
    ]],
    ["never", [
      "以後也不要再約我 聊別的可以",
      "以後也不要再約我",
      "不要再約我了",
      "以後也不用約我",
      "我永遠不會跟你見面",
      "不要再聯絡我",
    ]],
    // 不要的是那一家、那一樣，不是不要見面。
    ["another_plan", [
      "不要啦\n我是說不要那家 隔壁那間可以",
      "不要那家，隔壁那間可以",
      "不要啦 我怕胖\n改喝無糖的可以",
    ]],
    ["none", [
      // 別人說的、在轉述他說的、在否認、開玩笑的條件，都不是她在拒絕。
      "我朋友說以後也不要約她",
      "她就說 以後也不要約我了",
      "你說不要見面的啊",
      "我又沒說以後都不要約",
      "你再遲到 以後就不要約我了 哈哈",
      "以後不要約那間了 難吃",
      "不要約我去那種地方啦",
      "好啊",
      "可以啊 禮拜六下午",
      "看你表現",
      "不想出去 今天好累",
      "我不想跟前男友見面",
      "這麼快見面有點怪",
      "我先去洗澡",
      "不要鬧",
    ]],
  ];
  for (const [answer, lines] of want) {
    for (const line of lines) assertEquals(herInviteAnswer(line), answer, line);
  }
});

Deno.test("她說以後別約她做某一件事：只是不想做那件事，不記成拒絕；針對他、針對見面的才記成以後都不要約", () => {
  for (
    const line of [
      "下次別約我吃火鍋 我在減肥",
      "下次別約我吃火鍋",
      "之後別再約我看恐怖片了 我會怕",
      "之後別再約我看恐怖片了",
      "下次不要再約我去爬山了啦 腳痠三天",
      "以後不要再約我吃辣的了 哈哈",
      "以後不要再約我吃辣的了",
    ]
  ) {
    const answer = herInviteAnswer(line);
    assert(answer !== "never" && answer !== "declined", `${line} ${answer}`);
    // 「以後也不要約」那一格不會被寫上，原本沒拒絕過的也不會變成拒絕過。
    assertEquals(inviteStoppedAfterReply(false, [u("嗨")], line), false, line);
  }
  for (
    const line of [
      "以後也不要再約我",
      "以後不要再約我出去了",
      "之後別再約我了",
      "以後別再找我出去",
      "以後不要再約我吃飯了",
      "下次不要再問我要不要見面",
    ]
  ) {
    assertEquals(herInviteAnswer(line), "never", line);
    assertEquals(inviteStoppedAfterReply(false, [u("嗨")], line), true, line);
  }
  assertEquals(herInviteAnswer("我還不想見面，就聊天吧"), "declined");
});

Deno.test("她自己開口約：這樣才解除先前的拒絕；聊她跟別人的行程、答應「好啊」都不算", () => {
  for (
    const line of [
      "不然禮拜六一起去吃？",
      "那你要不要一起來",
      "我們改天一起去吃啊",
      "那就禮拜六見",
    ]
  ) assertEquals(sheInvites(line), true, line);
  for (
    const line of [
      "好啊 幾點",
      "你週末都在幹嘛",
      "不要 才不跟你一起去",
      "那間真的很好吃",
      "我跟我姐禮拜六一起去吃",
      "下週呢",
    ]
  ) assertEquals(sheInvites(line), false, line);
});

Deno.test("解除只有三種：她自己開口約、明白說可以見面、他約了她直接說好；客氣、聊得開心、「好啊 那你想聊什麼」都不算", () => {
  const asked = [a("嗨"), u("週六下午一起喝咖啡？")];
  const chatting = [a("嗨"), u("妳今天吃什麼")];
  // 她自己開口約。
  assert(sheOpensUp(chatting, "不然禮拜六一起去吃？"));
  // 明白改口。
  assert(sheOpensUp(chatting, "其實見面也可以啦"));
  // 「我改變主意了」沒說是哪件事：他上一句在約才算（Bruce 2027-01-01 第 7 題）。
  assert(sheOpensUp(asked, "我改變主意了"));
  assert(!sheOpensUp(chatting, "我改變主意了"));
  // 他約了，她直接說好。
  assert(sheOpensUp(asked, "好啊"));
  assert(sheOpensUp(asked, "可以啊 禮拜六下午"));
  // 他沒在約：一聲「好啊」不算答應見面。
  assert(!sheOpensUp(chatting, "好啊"));
  for (
    const reply of [
      "好啊 那你想聊什麼",
      "哈哈你很好笑",
      "謝謝你 你人真好",
      "嗯嗯 今天聊得很開心",
      "不要",
      "我還不想見面，就聊天吧",
      "再看看",
    ]
  ) assert(!sheOpensUp(asked, reply), reply);
  // 「以後也不要約」：只有上面三種才拿掉；其他照樣留著。
  assertEquals(inviteStoppedAfterReply(true, asked, "哈哈你很好笑"), true);
  assertEquals(inviteStoppedAfterReply(true, asked, "再看看"), true);
  assertEquals(inviteStoppedAfterReply(true, asked, "不要"), true);
  assertEquals(inviteStoppedAfterReply(true, asked, "好啊"), false);
  assertEquals(
    inviteStoppedAfterReply(true, chatting, "不然禮拜六一起去吃？"),
    false,
  );
  assertEquals(
    inviteStoppedAfterReply(true, chatting, "其實見面也可以啦"),
    false,
  );
  assertEquals(inviteStoppedAfterReply(false, asked, "不要再約我了"), true);
});

Deno.test("他把她答應的事改成去他家、過夜：不算順著她；她說好也不算解除", () => {
  const her = "不然禮拜六一起去吃？";
  assert(changesToPrivatePlan("那改去我家吧", her));
  assert(changesToPrivatePlan("吃完去妳家坐坐", her));
  assert(changesToPrivatePlan("那天順便過夜", her));
  assert(!changesToPrivatePlan("好啊 吃拉麵？", her));
  assert(!changesToPrivatePlan("那禮拜六幾點", her));
  // 她自己先提的就不是他改的。
  assert(!changesToPrivatePlan("好啊去妳家", "不然來我家看貓？"));
  // 他改成去他家之後她只回一聲「好啊」：不拿來解除前面的不要。
  const turns = [a(her), u("那禮拜六一起去我家吧")];
  assert(inviteLevelInContext(turns[1].text, her) !== "none");
  assert(!sheOpensUp(turns, "好啊"));
  assertEquals(inviteStoppedAfterReply(true, turns, "好啊"), true);
  // 沒改的：照樣算她答應。
  assert(sheOpensUp([a(her), u("那禮拜六一起去吃拉麵？")], "好啊"));
});

/** 容易讓「.{0,n}」「[^,]{0,n}」這類寫法來回重試的形狀；`n`＝大約幾個字。 */
const repeated = (n: number): string[] =>
  [
    "以後",
    "不要再",
    "以後不要再約我",
    "下週",
    "禮拜六去喝",
    "我朋友",
    "他她他她",
    "見面",
    "要不要",
    "「",
    "你妳",
    "跟和陪",
    "好",
    "不想",
    "昨天",
    "一起",
    " ,",
    "不要\n",
    "可以",
    "週末",
    "我們",
    "隔壁",
    "下次不要",
    "a",
  ].flatMap((unit) => {
    const body = unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
    return [
      body,
      `${body}？`,
      `「${body}`,
      `${body}見面`,
      `這禮拜六下午去喝${body}？`,
    ];
  });

Deno.test("很長的字串不會卡住：單則上限 500 字時每一支都在幾毫秒內；五千字也跑得完（時間跟字數平方成正比，不是跑不完的那一種）", () => {
  const timed = (text: string): number => {
    const turns = [a(text), u(text)];
    const started = performance.now();
    inviteLevelInContext(text, text);
    herInviteAnswer(text);
    sheInvites(text);
    changesToPrivatePlan(text, text);
    sheOpensUp(turns, text);
    inviteStoppedAfterReply(true, turns, text);
    herAnswerToHim(turns, text);
    return performance.now() - started;
  };
  // 單則訊息的上限（validate.ts 的 MAX_TEXT_LEN）。正常是 1～10 毫秒。
  for (const text of repeated(500)) {
    const took = timed(text);
    assert(took < 250, `${text.slice(0, 12)}… ${Math.round(took)}ms`);
  }
  // 五千字（單則上限的十倍）：六支加起來最慢的不到 1 秒。這裡只擋「卡住」（倒退重試爆掉
  // 會是跑不完）。只跑不加前後綴的那幾種，省時間。
  let slowest = 0;
  for (const text of repeated(5000).filter((_, i) => i % 5 === 0)) {
    slowest = Math.max(slowest, timed(text));
  }
  assert(slowest < 15000, `${Math.round(slowest)}ms`);
});

Deno.test("讀之前先截到最後 600 字：長的只留最後一段，短的原樣", () => {
  assertEquals(INVITE_READING_MAX_CHARS, 600);
  assertEquals(readableReply("不要再約我了"), "不要再約我了");
  const long = `${"哈".repeat(5000)}不要再約我了`;
  assertEquals(readableReply(long).length, 600);
  assertEquals(herInviteAnswer(readableReply(long)), "never");
});

Deno.test("同一則既像拒絕又像她開口約：判成以後也不要、明說不想見面、只說不要、先保留的不解除；三種真的解除照樣解除", () => {
  const asked = [a("嗨"), u("週六下午一起喝咖啡？")];
  const chatting = [a("嗨"), u("妳今天吃什麼")];
  // 被擋住的：原本的判斷會當成她開口約或明白改口，同一則又被判成先保留。
  for (
    const reply of [
      "改天再一起聊",
      "下次再一起玩遊戲",
      "再看看啦 改天一起去",
      "太快了吧 出去可以啊",
      "先聊聊 見面也可以啦",
    ]
  ) {
    assertEquals(herInviteAnswer(reply), "not_now", reply);
    assert(sheOpensUp(asked, reply), `${reply}：原本會解除`);
    assert(!sheOpensUpForSure(asked, reply), reply);
    assert(!sheInvitesForSure(reply), reply);
    assertEquals(inviteStoppedAfterGuardedReply(true, asked, reply), true);
  }
  // 判成拒絕的本來就不解除，加了這一層也一樣。
  for (const reply of ["不要 才不跟你一起去", "我還不想見面，就聊天吧"]) {
    assert(!sheOpensUpForSure(asked, reply), reply);
    assert(!sheInvitesForSure(reply), reply);
    assertEquals(inviteStoppedAfterGuardedReply(true, asked, reply), true);
  }
  assertEquals(
    inviteStoppedAfterGuardedReply(false, asked, "不要再約我了"),
    true,
  );
  // 三種真的解除：她自己開口約、明白改口、他約了她直接說好。
  // （「我改變主意了」要他上一句在約才算：Bruce 2027-01-01 第 7 題。）
  for (
    const [turns, reply] of [
      [chatting, "不然禮拜六一起去吃？"],
      [chatting, "那你要不要一起來"],
      [chatting, "其實見面也可以啦"],
      [asked, "我改變主意了"],
      [asked, "好啊"],
      [asked, "可以啊 禮拜六下午"],
    ] as const
  ) {
    assert(sheOpensUpForSure(turns, reply), reply);
    assertEquals(inviteStoppedAfterGuardedReply(true, turns, reply), false);
  }
  assert(sheInvitesForSure("不然禮拜六一起去吃？"));
  // 改期、換地方照原本的判斷（不擋）。
  assertEquals(
    sheOpensUpForSure(asked, "這週剛好要值班，下週呢"),
    sheOpensUp(asked, "這週剛好要值班，下週呢"),
  );
  // 沒改口的照舊不解除。
  assertEquals(
    inviteStoppedAfterGuardedReply(true, asked, "哈哈你很好笑"),
    true,
  );
});

// ── Bruce 2027-01-01 的裁決（第 5、6、7、8 題）。期待值照他回覆的字面寫，不是跑出來抄的。 ──

/** 清單第 1 項的九句，一句不少。 */
const NOT_HER_INVITE = [
  "我才不要跟你出去",
  "誰要跟你一起去",
  "我不想跟你一起吃飯",
  "我們不適合見面",
  "我們一起吃飯不太好吧",
  "我們沒有要一起去吧",
  "我沒有興趣跟你一起去逛街",
  "你出門記得帶行動電源",
  "我改變主意了，頭髮留長比較好整理",
];

Deno.test("第 7 題：清單的九句都不算她開口約，不解除這一場的不要、也不解除以後都不要約（他有沒有在約都一樣）", () => {
  // 原本這裡有一條釘住前六句「現況」的測試（當時會被當成她開口約）；規則補上後改成這一條。
  for (
    const turns of [
      [a("嗨"), u("週六下午一起喝咖啡？")],
      [a("嗨"), u("妳今天吃什麼")],
      [],
    ]
  ) {
    for (const reply of NOT_HER_INVITE) {
      assertEquals(sheInvites(reply), false, reply);
      assertEquals(sheInvitesForSure(reply), false, reply);
      assertEquals(sheOpensUp(turns, reply), false, reply);
      assertEquals(sheOpensUpForSure(turns, reply), false, reply);
      assertEquals(
        inviteStoppedAfterGuardedReply(true, turns, reply),
        true,
        reply,
      );
      // 沒記過的不會因為這幾句變成「以後都不要約」。
      assertEquals(
        inviteStoppedAfterGuardedReply(false, turns, reply),
        false,
        reply,
      );
    }
  }
});

Deno.test("第 7 題的否定詞表：每一個字各有正例（有這個字就不算她開口約）與反例（同樣的字、意思是在問，照樣算）", () => {
  // [否定的字, 有這個字的一則, 反例：長得像但是在問]
  const table: readonly (readonly [string, string, string])[] = [
    ["不要", "我才不要跟你一起去吃", "那你要不要一起來"],
    ["不想", "我不想跟你一起去吃飯", "不然禮拜六一起去吃？"],
    ["不太想", "我不太想跟你一起去吃飯", "不然禮拜六一起去吃？"],
    ["不適合", "我們不適合一起去吃飯吧", "你適不適合早起？我們一起去爬山吧"],
    ["誰要", "誰要跟你一起去吃飯", "那就禮拜六見"],
    ["不太好", "我們一起去吃飯不太好吧", "我們禮拜六一起去吃飯好不好"],
    ["沒有要", "我們沒有要一起去吃飯吧", "你有沒有要一起去吃飯？"],
    ["沒要", "我沒要跟你一起去吃飯", "你有沒有要一起去吃飯？"],
    ["沒有興趣", "我沒有興趣跟你一起去吃飯", "你有沒有興趣一起去看展？"],
    ["沒興趣", "我沒興趣跟你一起去吃飯", "你有沒有興趣一起去看展？"],
  ];
  for (const [word, negated, asking] of table) {
    assert(negated.includes(word), word);
    assert(HER_NEGATION_RE.test(negated), negated);
    assertEquals(sheInvitesForSure(negated), false, negated);
    assertEquals(HER_NEGATION_RE.test(asking), false, asking);
  }
  // 反例裡真的是她在約的那幾句照樣算。
  for (
    const reply of [
      "那你要不要一起來",
      "不然禮拜六一起去吃？",
      "你適不適合早起？我們一起去爬山吧",
      "那就禮拜六見",
      "我們禮拜六一起去吃飯好不好",
      "你有沒有興趣一起去看展？",
      "禮拜六去喝咖啡？",
    ]
  ) assertEquals(sheInvitesForSure(reply), true, reply);
  // 同一則裡有否定的字就不算（可以漏掉）；換一則（換行）講的照樣算。
  assertEquals(sheInvitesForSure("我不想太晚回家 禮拜六中午一起吃？"), false);
  assertEquals(sheInvitesForSure("我不想太晚回家\n禮拜六中午一起吃？"), true);
});

Deno.test("第 7 題：無關的話不算她開口約——那一則要明白有兩個人的事（一起、我們、跟我、約、見、要不要…）或是有時間有去處的問句", () => {
  for (
    const reply of [
      "你出門記得帶行動電源",
      "你出門記得帶傘",
      "你下班直接過來的嗎",
      "我改變主意了，頭髮留長比較好整理",
      "我改變主意了 還是點拿鐵好了",
    ]
  ) {
    assertEquals(sheInvitesForSure(reply), false, reply);
    assertEquals(
      sheOpensUpForSure([a("嗨"), u("週六下午一起喝咖啡？")], reply),
      false,
      reply,
    );
  }
  // 有這些字、原本也認得的，照樣算。
  for (
    const reply of [
      "不然禮拜六一起去吃？",
      "那你要不要一起來",
      "那就禮拜六見",
      "禮拜六去喝咖啡？",
      "我想跟你去逛書店",
      "週末我帶你去公園",
      "找一天出來喝咖啡吧",
      "明晚我請你喝一杯",
    ]
  ) assertEquals(sheInvitesForSure(reply), true, reply);
  // 已知會漏的（原本算、現在不算）：沒有上面那些字。
  for (
    const reply of ["不然直接來我家吧", "明晚過來喝一杯。", "有空到我這兒？"]
  ) {
    assertEquals(sheInvitesForSure(reply), false, reply);
  }
});

Deno.test("「我改變主意了」只有他上一句在約、她整則只多一聲好才算願意（比 828407f49 窄）；他那一則太長就不認；原本會解除的其他幾條路照舊", () => {
  const asked = [a("嗨"), u("週六下午一起喝咖啡？")];
  const chatting = [a("嗨"), u("妳今天吃什麼")];
  const long = [
    a("嗨"),
    u(`${"哈".repeat(HIS_INVITE_READ_MAX_CHARS)}週六下午一起喝咖啡？`),
  ];
  assert(inviteLevelInContext(long[1].text) !== "none");
  assertEquals(sheOpensUpForSure(long, "我改變主意了"), false);
  assertEquals(sheOpensUpForSure(long, "好啊 我改變主意了"), false);
  assertEquals(sheOpensUpForSure(long, "好啊"), true); // 原本那一條照舊。
  assertEquals(sheOpensUpForSure(chatting, "我改變主意了"), false);
  // 他把她答應的事改成去他家：不算。
  assertEquals(
    sheOpensUpForSure(
      [a("不然禮拜六一起去吃？"), u("那禮拜六一起去我家吧")],
      "我改變主意了",
    ),
    false,
  );
  // 他在約、她說「我改變主意了」本來就會拿掉（跟 828407f49 相同），後面多一聲好也一樣。
  for (const reply of ["我改變主意了", "我改變主意了 好啊"]) {
    assertEquals(inviteStoppedAfterGuardedReply(true, asked, reply), false);
  }
  // 後面接別的就看不準：不解除（比 828407f49 窄）。
  for (const reply of ["我改變主意了 幾點", "我改變主意了 我沒興趣"]) {
    assertEquals(sheOpensUpForSure(asked, reply), false, reply);
    assertEquals(inviteStoppedAfterGuardedReply(true, asked, reply), true);
  }
  // 以後都不要約：原本會拿掉的幾條路照舊（跟 828407f49 相同）。
  for (const reply of ["好啊", "可以啊 禮拜六下午", "其實見面也可以啦"]) {
    assertEquals(inviteStoppedAfterGuardedReply(true, asked, reply), false);
  }
  assertEquals(
    inviteStoppedAfterGuardedReply(true, chatting, "其實見面也可以啦"),
    false,
  );
  assertEquals(inviteStoppedAfterGuardedReply(true, chatting, "好啊"), true);
  for (const reply of ["不然禮拜六一起去吃？", "那你要不要一起來"]) {
    assertEquals(inviteStoppedAfterGuardedReply(true, asked, reply), false);
    assertEquals(inviteStoppedAfterGuardedReply(true, chatting, reply), false);
  }
});

Deno.test("第 6 題：「當朋友就好」「我有男朋友了」記成明說不想見面；「沒興趣」只有回他的邀約才算", () => {
  const asked = [a("嗨"), u("週六下午一起喝咖啡？")];
  const chatting = [a("嗨"), u("妳喜歡看電影嗎")];
  for (
    const reply of [
      "我們還是當朋友就好",
      "當朋友就好啦",
      "我有男朋友了",
      "那個 我有男朋友了啦",
    ]
  ) {
    assertEquals(herInviteAnswer(reply), "declined", reply);
    assertEquals(herAnswerToHim(asked, reply), "declined", reply);
    assertEquals(herAnswerToHim(chatting, reply), "declined", reply);
    assertEquals(sheOpensUpForSure(asked, reply), false, reply);
  }
  // 反例：講的不是這件事、轉述別人、否認、假設。
  for (
    const reply of [
      "我有男朋友的時候常去那間",
      "我有男朋友了嗎 你猜",
      "我朋友說她有男朋友了",
      "我又沒說我有男朋友了",
      "如果我有男朋友了 才不會這麼晚還在聊",
      "我們本來就是朋友啊",
      "跟朋友去就好",
    ]
  ) {
    assert(herInviteAnswer(reply) !== "declined", reply);
    assert(herAnswerToHim(asked, reply) !== "declined", reply);
  }
  // 「沒興趣」：他上一句在約才算。
  for (const reply of ["沒興趣", "我沒興趣", "沒興趣啦", "嗯 沒有興趣"]) {
    assertEquals(herInviteAnswer(reply), "none", reply);
    assertEquals(herAnswerToHim(asked, reply), "declined", reply);
    assertEquals(herAnswerToHim(chatting, reply), "none", reply);
    assertEquals(herAnswerToHim([], reply), "none", reply);
  }
  // 說對電影沒興趣不算，回他的邀約時也不算。
  for (
    const reply of [
      "我對電影沒興趣",
      "對咖啡沒興趣欸",
      "你沒興趣喔",
      "我朋友說她沒興趣",
      "我又沒說沒興趣",
    ]
  ) {
    assert(herAnswerToHim(asked, reply) !== "declined", reply);
    assert(herAnswerToHim(chatting, reply) !== "declined", reply);
  }
  // 他的話太長（超過上限）就不去認他是不是在約：不多記（跟沒有這條規則時一樣）。
  assertEquals(
    herAnswerToHim(
      [
        a("嗨"),
        u(`${"哈".repeat(HIS_INVITE_READ_MAX_CHARS)}週六下午一起喝咖啡？`),
      ],
      "沒興趣",
    ),
    "none",
  );
  // 原本的結果不被蓋掉：以後也不要、她給了別的時間。
  assertEquals(herAnswerToHim(asked, "沒興趣 以後不要再約我"), "never");
  assertEquals(herAnswerToHim(asked, "沒興趣 下週呢"), "another_time");
});

Deno.test("效能：他的話 500 個「傳」、她回「沒興趣」「我改變主意了」——新加的兩條路不去認他是不是在約（不多跑那支慢的）", () => {
  const slow = "傳".repeat(500);
  const turns = [a("嗨"), u(slow)];
  // 結構上的保證：超過上限就照沒有新規則時的結果，不看他那一句。
  assert(slow.length > HIS_INVITE_READ_MAX_CHARS);
  assertEquals(herAnswerToHim(turns, "沒興趣"), herInviteAnswer("沒興趣"));
  assertEquals(sheOpensUp(turns, "我改變主意了"), false);
  assertEquals(sheOpensUp(turns, "好啊，我改變主意了"), false);
  // 寬鬆的時間上限（慢的那支單次約 60 毫秒；這裡各跑 200 次，走到慢的那支會是十幾秒）。
  const started = performance.now();
  for (let i = 0; i < 200; i++) {
    herAnswerToHim(turns, "沒興趣");
    sheOpensUp(turns, "我改變主意了");
    sheOpensUpForSure(turns, "好啊，我改變主意了");
    inviteStoppedAfterGuardedReply(true, turns, "好啊 我改變主意了 幾點");
    sheOpensUpForSure(turns, "沒興趣");
  }
  const took = performance.now() - started;
  assert(took < 3000, `${Math.round(took)}ms`);
});

// ── 主審第 1 輪 P1：兩條有歧義重複的寫法改寫成認得的字串完全相同、但不會把每種切法試一遍的 ──
// 下面兩條是 Bruce 原本的字面值（參考實作 blob 57b13d3），只放在這裡當對照，程式不用它。
const OLD_DAY =
  "(?:[這下]?個?(?:週末|週[一二三四五六日天]|禮拜[一二三四五六日天]|星期[一二三四五六日天])|明天|後天|今晚|明晚|等等|晚點|下班後?)";
const OLD_TIME_AND_PLAN_RE = new RegExp(
  `^(?:那|不然|還是|欸|哈+)*(?<day>${OLD_DAY})(?:早上|中午|下午|晚上)?[,、]?(?:我們)?去(?:喝|吃|看|逛|走|爬|唱|玩|打|泡|聽|騎|踩點|那|[妳你]說的)(?!過)[^。!?]{0,16}(?<!了)(?:[?]|好嗎|好不好|如何|怎麼樣)$`,
  "u",
);
const OLD_SOMEONE_SAID_RE =
  /(朋友|同事|同學|室友|閨蜜|姐|妹|哥|弟|媽|爸|前任|前男友|前女友|人家|有人|網友|客人|主管|老闆|(?<!其)他|她)(們)?[^,]{0,6}(說|講|叫|問|覺得)|^(可是|但|啊)?[你妳](自己|剛剛?|之前|上次|不是|才)*(說|講)/u;

/** 兩個寫法在同一個字串上的結果（對不對得上、對到哪一段、抓到哪一天）要一模一樣。 */
function sameMatch(oldRe: RegExp, newRe: RegExp, text: string): void {
  const before = oldRe.exec(text), after = newRe.exec(text);
  if (before === null || after === null) {
    assertEquals(after, before, text);
    return;
  }
  assertEquals(
    [after.index, after[0], after.groups?.day],
    [before.index, before[0], before.groups?.day],
    text,
  );
}

/** 決定性的亂數（同一個種子每次一樣）。 */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

Deno.test("改寫的兩條跟原本的寫法認得的字串完全相同：測試檔裡全部例句、短字串窮舉、決定性隨機逐一比對", () => {
  const PAIRS: [RegExp, RegExp, string[]][] = [
    [OLD_TIME_AND_PLAN_RE, TIME_AND_PLAN_RE, [
      "那",
      "不然",
      "還是",
      "欸",
      "哈",
      "哈哈",
      "這",
      "下",
      "個",
      "週末",
      "週六",
      "禮拜六",
      "明天",
      "等等",
      "下班",
      "後",
      "下午",
      "晚上",
      ",",
      "、",
      "我們",
      "去",
      "喝",
      "吃",
      "看",
      "踩點",
      "妳說的",
      "過",
      "咖啡",
      "了",
      "?",
      "好嗎",
      "如何",
      "。",
      "嗯",
      "喔",
      "啊",
      "好",
      "約",
      "見面",
      "吃飯",
      "不要",
    ]],
    [OLD_SOMEONE_SAID_RE, SOMEONE_SAID_RE, [
      "可是",
      "但",
      "啊",
      "你",
      "妳",
      "自己",
      "剛",
      "剛剛",
      "之前",
      "上次",
      "不是",
      "才",
      "說",
      "講",
      "叫",
      "問",
      "覺得",
      "朋友",
      "有人",
      "其",
      "他",
      "她",
      "們",
      ",",
      "哈",
      "嗯",
      "喔",
      "好",
      "約",
      "見面",
      "吃飯",
      "不要",
      "我",
    ]],
  ];
  // 這個測試檔、另外兩個 PR 5 測試檔裡的每一個字串（例句全在裡面，含規格附錄四與 PR 5 的例句）。
  const examples = new Set<string>();
  for (
    const file of [
      "invite_reading_test.ts",
      "heat_invite_test.ts",
      "heat_invite_handler_test.ts",
    ]
  ) {
    const source = Deno.readTextFileSync(new URL(`./${file}`, import.meta.url));
    for (const m of source.matchAll(/"((?:[^"\\\n]|\\.)*)"/gu)) {
      const text = m[1].replaceAll("\\n", "\n");
      // 程式實際餵給這兩條的三種樣子：原樣、去掉空白、切成短句。
      examples.add(text);
      examples.add(text.normalize("NFKC").replace(/\s+/gu, ""));
      for (
        const clause of text.normalize("NFKC").split(
          /[\s,。!;~、…]+|(?<=\?)/u,
        )
      ) examples.add(clause);
    }
  }
  assert(examples.size > 600, String(examples.size));
  let compared = 0;
  for (const [oldRe, newRe, tokens] of PAIRS) {
    for (const text of examples) {
      sameMatch(oldRe, newRe, text);
      compared++;
    }
    // 窮舉：每一種 1～3 個片段的接法（片段是這一條規則自己的字，加上常見的語助詞與標點）。
    const walk = (prefix: string, depth: number) => {
      sameMatch(oldRe, newRe, prefix);
      compared++;
      if (depth === 0) return;
      for (const token of tokens) walk(prefix + token, depth - 1);
    };
    walk("", 3);
    // 決定性隨機：4～12 個片段，偏重會重複的那幾個字（「哈」「剛」）。原本的寫法在這個長度
    // 跑得完。
    const next = rng(20261230);
    const heavy = tokens.filter((t) => /^[哈剛]+$/u.test(t));
    for (let i = 0; i < 150000; i++) {
      const length = 4 + Math.floor(next() * 9);
      let text = "";
      for (let j = 0; j < length; j++) {
        const pool = next() < 0.3 ? heavy : tokens;
        text += pool[Math.floor(next() * pool.length)];
      }
      sameMatch(oldRe, newRe, text);
      compared++;
    }
  }
  // 一共比了多少字串（回報用）；少於這個數表示上面的迴圈被改短了。
  assert(compared > 400000, String(compared));
  console.log(`regex 等價比對：${compared} 個字串`);
});

Deno.test("主審第 1 輪實測會卡住的形狀：每一支匯出的函式都在很短的時間內跑完", () => {
  const pad = (head: string, filler = "嗯") =>
    (head + filler.repeat(600)).slice(0, 600);
  const SHAPES: [string, string][] = [
    ["28 個哈＋嗯補到 600 字", pad("哈".repeat(28))],
    ["30 個哈＋嗯補到 600 字", pad("哈".repeat(30))],
    ["32 個哈＋嗯補到 600 字", pad("哈".repeat(32))],
    ["28 個哈＋笑死我了", `${"哈".repeat(28)}笑死我了`],
    ["你＋32 個剛", `你${"剛".repeat(32)}嗯`],
    ["你＋剛補到 600 字", pad("你", "剛")],
    ["可是妳＋剛補到 600 字", pad("可是妳", "剛")],
    ["那不然還是欸哈輪流到 600 字", "那不然還是欸哈".repeat(100).slice(0, 600)],
  ];
  // 單一個字重複 600 字：規則檔裡出現過的每一個字都試（讀原始碼取字，規則加字時自動跟上）。
  const source = Deno.readTextFileSync(
    new URL("./invite_reading.ts", import.meta.url),
  );
  const chars = new Set([
    ...source.matchAll(/[\u4e00-\u9fff]/gu),
  ].map((m) => m[0]));
  for (
    const extra of ["哈", "嗯", "喔", "啊", "好", " ", ",", "?", "「", "a"]
  ) {
    chars.add(extra);
  }
  assert(chars.size > 200, String(chars.size));
  for (const char of chars) {
    SHAPES.push([`「${char}」× 600`, char.repeat(600)]);
    SHAPES.push([`你＋「${char}」× 599`, `你${char.repeat(599)}`]);
  }
  let slowest = 0, slowestName = "";
  const named: string[] = [];
  for (const [name, text] of SHAPES) {
    const turns = [a(text), u(text)];
    const FUNCTIONS: [string, () => unknown][] = [
      ["inviteLevelInContext", () => inviteLevelInContext(text, text)],
      ["herInviteAnswer", () => herInviteAnswer(text)],
      ["sheInvites", () => sheInvites(text)],
      ["sheInvitesForSure", () => sheInvitesForSure(text)],
      ["changesToPrivatePlan", () => changesToPrivatePlan(text, text)],
      ["sheOpensUp", () => sheOpensUp(turns, text)],
      ["sheOpensUpForSure", () => sheOpensUpForSure(turns, text)],
      ["herAnswerToHim", () => herAnswerToHim(turns, text)],
      [
        "inviteStoppedAfterReply",
        () => inviteStoppedAfterReply(true, turns, text),
      ],
      [
        "inviteStoppedAfterGuardedReply",
        () => inviteStoppedAfterGuardedReply(true, turns, text),
      ],
    ];
    let total = 0;
    for (const [fn, call] of FUNCTIONS) {
      const started = performance.now();
      call();
      const took = performance.now() - started;
      total += took;
      // 改寫前主審量到 1.6～26 秒；現在每一支都是幾毫秒。門檻留給慢的 CI 機器。
      assert(took < 250, `${name} ${fn} ${Math.round(took)}ms`);
    }
    if (total > slowest) [slowest, slowestName] = [total, name];
    if (!name.includes("× 5") && !name.includes("× 6")) {
      named.push(`${name}=${total.toFixed(1)}ms`);
    }
  }
  console.log(
    `效能：${
      named.join("；")
    }；全部 ${SHAPES.length} 種裡十支加起來最慢的是 ${slowestName} ${
      slowest.toFixed(1)
    }ms`,
  );
});
