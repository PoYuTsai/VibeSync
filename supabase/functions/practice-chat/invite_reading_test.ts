// heat-response-v1（升溫改版 PR 5）：他這句是不是在約她、她怎麼回那個約。
// 期待值是人先寫好的（Bruce 的參考測試與規格的例句），不是跑出來抄的。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  changesToPrivatePlan,
  herInviteAnswer,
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
  assert(sheOpensUp(chatting, "我改變主意了"));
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
  for (
    const [turns, reply] of [
      [chatting, "不然禮拜六一起去吃？"],
      [chatting, "那你要不要一起來"],
      [chatting, "其實見面也可以啦"],
      [chatting, "我改變主意了"],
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

Deno.test("已知還擋不住的六句明確拒絕（留給 Bruce）：`herInviteAnswer` 判成看不出來，所以仍被當成她開口約、會解除前面的不要", () => {
  // 這一條記的是**現況**，不是想要的行為：規則補上之後這一條會紅，請把那一句搬到上面那一條。
  const asked = [a("嗨"), u("週六下午一起喝咖啡？")];
  for (
    const reply of [
      "我才不要跟你出去",
      "誰要跟你一起去",
      "我不想跟你一起吃飯",
      "我們不適合見面",
      "我們一起吃飯不太好吧",
      "我們沒有要一起去吧",
    ]
  ) {
    assertEquals(herInviteAnswer(reply), "none", reply);
    assertEquals(sheInvitesForSure(reply), true, reply);
    assertEquals(sheOpensUpForSure(asked, reply), true, reply);
    assertEquals(
      inviteStoppedAfterGuardedReply(true, asked, reply),
      false,
      reply,
    );
  }
});
