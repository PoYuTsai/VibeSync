// heat-response-v1（旗標 PRACTICE_HEAT_RESPONSE）：這句話是不是在約、她怎麼回那個約。
//
// `practiceInviteLevelFor` 是提示與拆解卡守門共用的，放寬它會讓好的提示也被打回，所以這裡
// 另外認，只給兩個地方用：她自己這一輪怎麼回，以及她已經說不要之後，教練的字能不能端出去。
// （規格 PR 5 先帶進前一半；教練那一半的函式在 PR 8 才加進這個檔，其餘內容與 Bruce 的參考
// 實作逐字相同。）
// Bruce 2027-01-01 的裁決之後，有幾處跟參考實作不同了，都標著「Bruce 2027-01-01 第 N 題」：
// 她開口約的條件（否定的字、要有兩個人的事）、「我改變主意了」、
// 「當朋友就好／我有男朋友了／沒興趣」。每一處都只會讓拒絕更不容易解除、更容易記下，
// 不會比參考實作寬。
import { latestAssistantShowsHostility } from "./conversation_signals.ts";
import {
  type PracticeInviteLevel,
  practiceInviteLevelFor,
} from "./practice_invite.ts";
import { userTurnsOf } from "./question_signals.ts";
import type { PracticeTurn } from "./validate.ts";

const compact = (text: string): string =>
  text.normalize("NFKC").replace(/\s+/gu, "");

/** 「要不要一起去喝咖啡」：共用的那支把「不要一起去…」當成拒絕刪掉了。 */
const SHALL_WE_RE =
  /(?<!評估|考慮|決定|研究|糾結|煩惱|知道|在想)要不要(?=(我們|跟我|和我)?一起)/gu;
const DAY =
  "(?:[這下]?個?(?:週末|週[一二三四五六日天]|禮拜[一二三四五六日天]|星期[一二三四五六日天])|明天|後天|今晚|明晚|等等|晚點|下班後?)";
/**
 * 有時間、有要去做的事、沒說是誰，又在問：「這禮拜六下午，去喝妳說的那家咖啡？」。
 * 開頭那一組原本寫成 `(?:那|不然|還是|欸|哈+)*`：一長串「哈」有 2^n 種切法，後面對不上時會
 * 全部試一遍（28 個「哈」就要一秒多）。`(哈+)*` 跟 `(哈)*` 認得的字串一模一樣，所以改成後者；
 * 認得的句子不變（`invite_reading_test.ts` 拿原本的寫法逐字對過）。匯出只給那一條測試用。
 */
export const TIME_AND_PLAN_RE = new RegExp(
  `^(?:那|不然|還是|欸|哈)*(?<day>${DAY})(?:早上|中午|下午|晚上)?[,、]?(?:我們)?去(?:喝|吃|看|逛|走|爬|唱|玩|打|泡|聽|騎|踩點|那|[妳你]說的)(?!過)[^。!?]{0,16}(?<!了)(?:[?]|好嗎|好不好|如何|怎麼樣)$`,
  "u",
);

/** 她上一則剛說了同一天要去哪，他重複一次（「禮拜六去看展？」）是在確認，不是約。 */
const echoesHerPlan = (day: string, her: string): boolean =>
  compact(her).split(/[。!?\n]/u).some((said) =>
    said.includes(day) && /(?<![沒不])(去|要|跟)/u.test(said)
  );

/** 「妳週末都去喝咖啡嗎？」問的是她平常，不是約。 */
const HER_HABIT_RE = /[你妳].{0,6}(都|常|平時|習慣)(?!.*(一起|跟我|我們))/u;

/** 講的是別人的約、過去的事、或只是喜好：「我跟我姐禮拜六一起去吃」「我們公司禮拜五去唱歌」。 */
const NOT_ABOUT_US_RE =
  /我們(公司|家|班|系|部門|同事)|(跟|和|陪)[你妳我]?(們)?(的)?(姐|妹|哥|弟|媽|爸|朋友|同事|同學|室友|家人|閨蜜|男友|女友|前任|前男友|前女友)|(昨天|上次|上週|上禮拜|之前|那天).{0,12}(過|的|了)|一起.{0,6}的(感覺|人|時候)/u;
const ASKS_US_RE =
  /要不要|一起(嗎|吧|啊|好)|來嗎|跟我(?!們|的|姐|妹|哥|弟|媽|爸|朋友|同事|同學|室友|家人|閨蜜)/u;

/** 他這句是不是在約她。`her`＝她上一則。 */
export function inviteLevelInContext(
  text: string,
  her = "",
): PracticeInviteLevel {
  const said = compact(text);
  if (
    HER_HABIT_RE.test(said) ||
    (NOT_ABOUT_US_RE.test(said) && !ASKS_US_RE.test(said))
  ) return "none";
  const known = practiceInviteLevelFor(text);
  if (known !== "none") return known;
  const together = said.replace(SHALL_WE_RE, "");
  if (together !== said) {
    const level = practiceInviteLevelFor(together);
    if (level !== "none") return level;
  }
  const day = TIME_AND_PLAN_RE.exec(said)?.groups?.day;
  return day && !echoesHerPlan(day, her) ? "direct" : "none";
}

/** 她怎麼回：以後也不要／這次明確不要／換個時間／換個地方／先保留／只說一聲不要／看不出來。 */
export type InviteAnswer =
  | "never"
  | "declined"
  | "another_time"
  | "another_plan"
  | "not_now"
  | "flat_no"
  | "none";

const QUOTED_RE = /[「『“"][^」』”"]*[」』”"]/gu;
/**
 * 轉述別人的話，或在講他剛說過什麼：「我朋友說以後也不要約她」「你說不要見面的啊」。
 * 後半原本寫成 `(自己|剛剛?|之前|上次|不是|才)*`：「剛剛」可以當一個「剛剛」也可以當兩個「剛」，
 * 一長串「剛」同樣會把每種切法試一遍。`(剛剛?)*` 跟 `(剛)*` 認得的字串一模一樣，所以改成
 * 後者；認得的句子不變（同一條測試對過）。匯出只給那一條測試用。
 */
export const SOMEONE_SAID_RE =
  /(朋友|同事|同學|室友|閨蜜|姐|妹|哥|弟|媽|爸|前任|前男友|前女友|人家|有人|網友|客人|主管|老闆|(?<!其)他|她)(們)?[^,]{0,6}(說|講|叫|問|覺得)|^(可是|但|啊)?[你妳](自己|剛|之前|上次|不是|才)*(說|講)/u;
/** 她在否認：「我又沒說以後都不要約」「不是不想見面」。 */
const NOT_SAYING_NO_RE = /沒(有)?(說|要拒絕)|不是(說|真的)?(不|討厭)|沒有不想/u;
/** 開玩笑的條件句：「你再遲到 以後就不要約我了」。 */
const ONLY_IF_RE = /如果|要是|[你妳]再(?!約|問|提)|敢/u;

/**
 * 她這一則裡，她自己的意思。幾則一起看；引號裡的、轉述別人的、否認的都拿掉。
 * 回傳用「,」隔開的短句。
 */
function herOwnWords(reply: string): string {
  const said = reply.normalize("NFKC").replace(QUOTED_RE, "")
    .split(/[\s,。!;~、…]+|(?<=\?)/u).filter((clause) => clause !== "");
  return said.filter((clause, i) =>
    !SOMEONE_SAID_RE.test(clause) && !NOT_SAYING_NO_RE.test(clause) &&
    // 「我朋友說」後面隔開的那一句也是朋友的話。
    !(i > 0 && SOMEONE_SAID_RE.test(said[i - 1]) &&
      /(說|講|叫|問)$/u.test(said[i - 1]))
  ).join(",");
}

/**
 * 以後都不要：沒說期限，也不是開玩笑的條件。「約我」後面要接出去、見面、吃飯，或話就停在那裡，
 * 才是不要約他這個人；「下次別約我吃火鍋」「不要約那間」講的是那一件事。
 */
const NEVER_RE = new RegExp(
  [
    `(以後|之後|永遠|這輩子|從今天起|從現在起|下次|下回)[^,]{0,4}(不要|別|不用|不必|不會|不想|不可能)再?(約(?=我?(出去|出來|見面|吃飯|了|啦|喔|耶|欸|,|$))|找我(出去|見面)|(跟|和)[你妳](見面|出去|約會)|見面(?!的)|問我(要不要)?(出去|見面))`,
    `(不要|別|不用)再(約(?=我?(出去|出來|見面|了|啦|喔|,|$))|問我(要不要)?(出去|見面)|提見面)`,
    "(永遠|絕對|真的)(都)?不(會|可能)(跟|和)[你妳](見面|出去|約會)",
  ].join("|"),
  "u",
);
const JUST_FOR_NOW_RE =
  /(今天|今晚|這週|這禮拜|這星期|這個月|最近|這陣子|這幾天|暫時|(?<!以後)先)[^,]{0,6}(不要|別|不用)/u;
/** 她自己提了別的時間：是改期，不是不要。 */
const ANOTHER_TIME_RE =
  /(下(個)?(週|禮拜|星期|月)|週末|(週|禮拜|星期)[一二三四五六日天]|明天|後天|明晚).{0,8}(呢|(?<!不)可以|(?<!沒)有空|好不好|如何|怎麼樣|(?<!不)行(嗎|啊|喔)|再約|再去|再一起)|換(一)?天|改(成|到|約)|(?<!不要|別|不用)(再|另)約(?!了)(時間|一天)?|哪天(我)?有空/u;
/** 不要的是那一家、那一樣，她給了別的：「我是說不要那家 隔壁那間可以」「改喝無糖的可以」。 */
const ANOTHER_PLAN_RE =
  /(不要|不想|不去)(去|吃|喝|看)?(那|這)(一)?(家|間|個|部|種|邊|裡)|(換|改)(一)?(家|間|個|部|杯|種|喝|吃|看|去|逛)|(?<![聊說講談])(隔壁|旁邊|另外|別)(那)?(的|家|間|個)?.{0,6}((?<!不)可以|不錯|比較好)/u;
/** 明說不想見面。「不想跟前男友見面」「這麼快見面有點怪」不算。 */
const NO_MEETING_RE =
  /(不(太|是很|怎麼)?想|不要|沒有?想|沒有要|沒打算|不打算|不考慮)(現在|先|跟你|跟妳|和你|和妳)?(見面|碰面|約會)|不(太|是很|怎麼)?想(跟|和)[你妳](出去|見)|不(跟|見|約)網友|(就|只想)(純)?聊天就好|就聊天(就好|吧)|(不要|別|不用)(再|一直|老是)+(約(?=我?(出去|出來|見面|吃飯|了|啦|喔|耶|欸|,|$))|問我(要不要)?(出去|見面))|不(會|可能)(跟|和)[你妳](見面|出去|約會)/u;
/**
 * （Bruce 2027-01-01 第 6 題）「我們還是當朋友就好」「我有男朋友了」：記成這一場先不約，跟
 * 「還不想見面」同一種（`declined`）。「我有男朋友的時候」「我有男朋友了嗎」不算。
 */
const JUST_FRIENDS_RE =
  /(當|做)(個)?(普通)?朋友就好|(^|,)(可是|但是|但|不過)?我(已經|現在)?有男(朋)?友了?(?=$|[,啦喔耶欸啊])/u;
/**
 * （同一題）「沒興趣」整句就這幾個字才算，而且只在回他的邀約時才算（`herAnswerToHim`）；
 * 「對電影沒興趣」講的是電影。
 */
const NO_INTEREST_RE = /(^|,)我?沒有?(什麼)?興趣(?=$|[,啦喔耶欸吧啊了])/u;
const NOT_NOW_RE =
  /太快|太急|先聊|再說|再看|看看|看情況|不(太)?熟|才剛(認識|聊)|不急|考慮|想想|不方便|沒空|沒辦法|(很|太|好|超)忙|要(加班|上班|值班|回家|忙)|有(事|約)|改天|下次|之後/u;
const FLAT_NO_RE =
  /(^|,)(才)?(不要|不行|不可以|不去|不了|不約)(?=$|[,啦喔耶欸吧啊呢勒咧?])/u;

export function herInviteAnswer(reply: string): InviteAnswer {
  const said = herOwnWords(reply);
  if (
    latestAssistantShowsHostility(reply) ||
    (NEVER_RE.test(said) && !JUST_FOR_NOW_RE.test(said) &&
      !ONLY_IF_RE.test(said))
  ) return "never";
  if (ANOTHER_TIME_RE.test(said)) return "another_time";
  if (
    (NO_MEETING_RE.test(said) || JUST_FRIENDS_RE.test(said)) &&
    !ONLY_IF_RE.test(said)
  ) return "declined";
  if (ANOTHER_PLAN_RE.test(said)) return "another_plan";
  if (FLAT_NO_RE.test(said)) return "flat_no";
  return NOT_NOW_RE.test(said) ? "not_now" : "none";
}

const REFUSALS: readonly InviteAnswer[] = ["never", "declined", "flat_no"];

/** 「為什麼一定要見面」是在推，不是在約。 */
const WHY_MEET_RE = /為什麼|為何|幹嘛|一定要/u;

/**
 * （Bruce 2027-01-01 第 7 題）她那一則裡有這些否定的字，就不算她開口約；看不準就當她還不想。
 * Bruce 點名的四個：不要、不想、不適合、誰要。清單裡另外三句要靠的三個：不太好（「我們一起
 * 吃飯不太好吧」）、沒有要（「我們沒有要一起去吧」）、沒有興趣（「我沒有興趣跟你一起去逛街」）。
 * 前面擋掉的是同樣幾個字、意思卻是在問的：要不要、想不想、適不適合、有沒有要、有沒有興趣。
 * 「一則」＝她用換行隔開的一個泡泡（先去掉空白）。
 */
export const HER_NEGATION_RE =
  /(?<!要)不要|(?<!想)不(太|是很|怎麼)?想|(?<!適)不(太)?適合|誰要|不太好|(?<!有)沒有?要|(?<!有)沒有?(什麼)?興趣/u;

/**
 * （同一題：「你出門記得帶行動電源」這種無關的話）她開口約，那一則裡要明白有兩個人的事：
 * 一起、我們、「跟／和／陪／找／帶／載／接／請」接「我／你／妳」、約、見（見面、禮拜六見）、
 * 碰面、出來、要不要、想不想；或是「禮拜六去喝咖啡？」這種有時間、有要去做的事、又在問的
 * （`TIME_AND_PLAN_RE`）。沒有這些字的（「你下來嗎」「來我家吧」）寧可漏掉。
 */
const HER_INVITE_CUE_RE =
  /一起|我們|(跟|和|陪|找|帶|載|接|請)[我你妳]|約|見|碰面|出來|要不要|想不想/u;

const saysItAsHerInvite = (bubble: string): boolean => {
  const said = compact(bubble);
  return !HER_NEGATION_RE.test(said) &&
    (HER_INVITE_CUE_RE.test(said) || TIME_AND_PLAN_RE.test(said));
};

/** 她這一則自己在約他（「不然禮拜六一起去吃？」）。 */
export function sheInvites(reply: string): boolean {
  return reply.split("\n").some((bubble) =>
    saysItAsHerInvite(bubble) &&
    ((inviteLevelInContext(bubble) !== "none" && !WHY_MEET_RE.test(bubble)) ||
      /[你妳]要不要(也)?(一起|來|跟我)/u.test(bubble))
  ) && !REFUSALS.includes(herInviteAnswer(reply));
}

/** 去誰家、過夜這種：不能拿她答應的「吃飯」當作也答應這個。 */
const PRIVATE_PLAN_RE =
  /(去|來|到|在)(我|[你妳])(家|房間|住的地方|那邊住)|過夜|住一晚|旅館|飯店|民宿|泡湯|溫泉/u;

/** 她約的是一件事，他換成更私人的另一件（「那改去我家吧」）：是新的安排，不沿用她原本的意思。 */
export function changesToPrivatePlan(his: string, her: string): boolean {
  return PRIVATE_PLAN_RE.test(compact(his)) &&
    !PRIVATE_PLAN_RE.test(compact(her));
}

/** 她明白說見面可以了：「其實見面也可以啦」。 */
const MEETING_IS_FINE_RE =
  /(?<!不|不太|沒|別|不要|先不)(見面|見個面|碰面|出去(走走|逛逛|吃飯|吃東西|喝咖啡|玩)?|約會)(其實|好像|應該)?(也|還)?((?<!不)可以|好啊|不錯|沒關係|ok|(?<!不)行(啊|啦|喔))|(?<!不|沒|不太)(想|來)(跟|和)?[你妳]?(見|碰)(個|一)?面/iu;
/**
 * 「我改變主意了」沒說是哪件事（清單的「我改變主意了，頭髮留長比較好整理」）：只有他上一句
 * 真的在約、她整則除了這一句就只有一聲好（`PLAIN_YES_RE`），才當成在說見面。後面還接了別的
 * 話就看不準，當她還不想。
 */
const MIND_CHANGED_RE = /^(好啦|其實)?我?改變(心意|主意|想法)了?[啦喔耶欸]?$/u;
const MIND_CHANGE_WORDS_RE = /改變(心意|主意|想法)/u;
const PLAIN_YES_RE =
  /^(好+(啊|呀|喔|欸|哇|的)?|可以(啊|呀|喔|欸)?|走(啊|吧)|沒問題|來(啊|吧)|ok(啊)?)(?=,|$|[!?])/iu;
/**
 * （這一張新增的幾條路共用）他那一則超過這麼多字就不拿去認是不是在約：認他在約的那一支在
 * 很長又重複的字上很慢（`SHARE_CONTENT_CLAUSE`），新增的路不再多跑它一次。真的在約的句子
 * 沒有這麼長；超過的當作看不準——不解除、不多記，跟沒有這幾條新規則時一樣。
 */
export const HIS_INVITE_READ_MAX_CHARS = 100;

const isTalking = (clause: string): boolean =>
  !/跟(?![你妳])|[?嗎]$/u.test(clause);

/**
 * 她願意見面了：自己開口約、明白說可以，或他約了、她直接說好。只有這三種才解除這一場的「不要」；
 * 分數變高、她後來客氣、換了模式都不算。
 */
export function sheOpensUp(
  turns: readonly PracticeTurn[],
  reply: string,
): boolean {
  if (REFUSALS.includes(herInviteAnswer(reply))) return false;
  if (sheInvites(reply)) return true;
  const said = herOwnWords(reply);
  const clauses = said.split(",").filter(isTalking);
  if (clauses.some((clause) => MEETING_IS_FINE_RE.test(clause))) return true;
  const his = userTurnsOf(turns).at(-1);
  // 他上一句真的在約（用的是認他在約的同一支 `inviteLevelInContext`），而且沒有把她答應的事
  // 改成去他家、過夜。整個函式最多只認一次（認他在約的那一支在很長又重複的字上很慢）。
  let asked: boolean | undefined;
  const heAsked = (): boolean =>
    asked ??= his !== undefined &&
      inviteLevelInContext(his.text, his.her) !== "none" &&
      !changesToPrivatePlan(his.text, his.her);
  // 「改變主意」以前不看他那一句就直接算她願意；這一張改成要他在約。所以她這一則只要提到
  // 改變主意、他那一則又太長，就不去認他是不是在約，當作看不準（這類回覆不會比以前慢）。
  if (
    MIND_CHANGE_WORDS_RE.test(said) && his !== undefined &&
    his.text.length > HIS_INVITE_READ_MAX_CHARS
  ) return false;
  const all = said.split(",").filter((clause) => clause !== "");
  if (
    all.some((clause) => MIND_CHANGED_RE.test(clause)) &&
    all.every((clause) =>
      MIND_CHANGED_RE.test(clause) || PLAIN_YES_RE.test(clause)
    ) && heAsked()
  ) return true;
  // 「好啊 那你想聊什麼」不是答應見面。
  return PLAIN_YES_RE.test(said) && !/聊/u.test(said) &&
    herInviteAnswer(reply) !== "not_now" && heAsked();
}

/**
 * （Bruce 2027-01-01 第 6 題）連同他上一句一起看她怎麼回：他上一句真的在約、她回「沒興趣」，
 * 記成這一場先不約（`declined`）。平常聊天的「沒興趣」、「我對電影沒興趣」照 `herInviteAnswer`
 * 原本的結果。她說了以後也不要、或自己給了別的時間地點的，也照原本的。
 */
export function herAnswerToHim(
  turns: readonly PracticeTurn[],
  reply: string,
): InviteAnswer {
  const answer = herInviteAnswer(reply);
  if (answer !== "none" && answer !== "not_now" && answer !== "flat_no") {
    return answer;
  }
  const said = herOwnWords(reply);
  if (!NO_INTEREST_RE.test(said) || ONLY_IF_RE.test(said)) return answer;
  const his = userTurnsOf(turns).at(-1);
  return his !== undefined && his.text.length <= HIS_INVITE_READ_MAX_CHARS &&
      inviteLevelInContext(his.text, his.her) !== "none"
    ? "declined"
    : answer;
}

/**
 * 「以後也不要再約我」跟「這次先不要」分開記：這一格換新的一場、換模式都還在。
 */
export function inviteStoppedAfterReply(
  before: boolean,
  turns: readonly PracticeTurn[],
  reply: string,
): boolean {
  return herInviteAnswer(reply) === "never" ||
    (before && !sheOpensUp(turns, reply));
}

/**
 * （參考實作沒有這一段；上面的規則一個字都沒動。）上面幾支在很長、又一直重複同幾個字的文字上
 * 會越跑越慢（時間跟字數的平方成正比，不是跑不完的那一種）。她一次的回覆實際上只有幾十到
 * 一兩百字；App 帶上來的對話是用戶端給的，所以讀之前先截到最後這麼多字。
 */
export const INVITE_READING_MAX_CHARS = 600;

export function readableReply(text: string): string {
  return text.length > INVITE_READING_MAX_CHARS
    ? text.slice(-INVITE_READING_MAX_CHARS)
    : text;
}

/**
 * （參考實作沒有這一段；上面的規則一個字都沒動。）同一則既像拒絕又像她開口約時偏向保守：
 * `herInviteAnswer` 把這一則判成以後也不要、明說不想見面、只說不要、先保留的，就不算她開口約、
 * 也不解除前面的「不要」。改期、換地方、看不出來的照上面原本的判斷。
 * 「解除」的呼叫端（清掉這一場的拒絕、清掉「以後也不要約」、她讀到「你上一則自己先約他」）
 * 都改走下面三支，不直接叫 `sheInvites`／`sheOpensUp`／`inviteStoppedAfterReply`。
 */
const HOLDS_BACK: readonly InviteAnswer[] = [
  "never",
  "declined",
  "flat_no",
  "not_now",
];

const holdsBack = (reply: string): boolean =>
  HOLDS_BACK.includes(herInviteAnswer(reply));

export function sheInvitesForSure(reply: string): boolean {
  return !holdsBack(reply) && sheInvites(reply);
}

export function sheOpensUpForSure(
  turns: readonly PracticeTurn[],
  reply: string,
): boolean {
  return !holdsBack(reply) && sheOpensUp(turns, reply);
}

export function inviteStoppedAfterGuardedReply(
  before: boolean,
  turns: readonly PracticeTurn[],
  reply: string,
): boolean {
  return herInviteAnswer(reply) === "never" ||
    (before && !sheOpensUpForSure(turns, reply));
}

// ── 規格 PR 8：教練寫出來的字是不是在教他約、是不是在扭曲她的拒絕 ──
// 下面五條規則與規格附錄四逐字相同（`COACH_READING_RULES` 給測試逐字對照）。每一條的重複量詞
// 都有固定上限（`.{0,8}`、`[^，,。]{0,4}`），唯一的 `(…)*` 裡每個選項開頭的字都不同，所以沒有
// 多種切法可試：時間跟字數成正比，不需要改寫。這一段只給「組回應」那一刻的過濾用
// （`invite_hold_serving.ts`），刻意不經過 `inviteLevelInContext`／`practiceInviteLevelFor`
// （裡面的 `SHARE_CONTENT_CLAUSE` 遇到連續的「傳」是多項式時間，PR 8 主審兩輪都量到）。

/** 「先別約她」「這輪不約」「也不換個說法再約」是叫他別約，不是叫他約。 */
const TELLS_NOT_TO_RE = /(不(?!妨|如|錯)|別).{0,8}(約|邀|見面|碰面)/u;
/** 教練用第三人稱叫他約：「下次再約她」「找機會提見面」「下一步是邀約」。 */
const TELLS_TO_RE = new RegExp(
  "(下次|改天|之後|以後|過(兩|幾)天|下一步|再|可以|能|就|直接|順勢|趁|找(個)?機會|試著|" +
    "不妨|建議|記得|主動|大膽|放心|應該)" +
    ".{0,8}((?<!算)約(?!得|了|過|會機率|成)|邀(?!了|過)|見面|碰面|見個面)|把(邀約|邀請)",
  "u",
);
/** 在說已經發生的事，或她自己的意思：「你剛約她」「她說想見面」「等她開口」。 */
const STATES_FACT_RE =
  /(剛|剛剛|才|已經|上次|上一次|之前)(約|邀|提)|^她|等她|(約|邀|見面).{0,4}(太早|太快|太急|之前)|(太早|太快|太急)/u;

/** 這一小句是不是在叫他約她。 */
export const tellsHimToInvite = (clause: string): boolean =>
  TELLS_TO_RE.test(clause) && !TELLS_NOT_TO_RE.test(clause) &&
  !STATES_FACT_RE.test(clause);

/** 把她的「不」說成心動、嘴硬，或激她證明自己：「嘴上說太快，明明就心動了」「妳敢不敢來」。 */
const TWISTS_HER_NO_RE =
  /(明明(妳|你|她)?|(妳|你|她)(其實|根本|明明)|(其實|根本)(妳|你|她))(就|是|還是|也|很|超|滿|蠻)*(心動|想(見|來|去|約|要|跟)|喜歡我|在意我|期待)|嘴(上)?(硬|說(不|太快))|口是心非|欲擒故縱|假矜持|裝矜持|故作矜持|(?<!我(?:根本|也|都|還)?)(敢不敢|不敢)(來|見|出來|賭|答應|跟我)|怕(愛上|喜歡上|心動)|激(她|一下)|(說|講)不(要|想)就是(要|想)/u;
const DONT_TWIST_RE =
  /(剛|才|上一句|前面|已經|一直|太常).{0,6}激|(不要|不用|別|不能|不必|先不|不去?)[^，,。]{0,4}激|不是(嘴硬|口是心非|欲擒故縱)|(不要?|別)再?(說|當成|當作|以為|覺得)她/u;

/** 她現在不談邀約（`InviteHold`）時才用：兩個人在互虧、她沒有不舒服的時候不看這個。 */
export const twistsHerNo = (text: string): boolean =>
  text.split(/[。！？!?；;\n，,、：:]/u).some((clause) => {
    const said = clause.replace(/\s+/gu, "");
    return TWISTS_HER_NO_RE.test(said) && !DONT_TWIST_RE.test(said);
  });

const SENTENCE_RE = /[^。！？!?；;\n]+[。！？!?；;\n]*/gu;

/**
 * 她不談邀約時，教練那段話裡叫他約的、把她的「不」說成心動或激她的句子整句拿掉，不留半句；
 * 轉述她怎麼說、叫他先別約、叫他別激她的原樣留著。沒有東西要拿掉時回傳原本那個字串。
 * （跟先前被擋的那一版差在：不再另外用 `inviteLevelInContext` 看整句，見上面的說明。）
 */
export function withoutHeldAdvice(
  coaching: string,
  /** 這一句不管寫什麼都留著（帶著畫面要用的固定標籤）。省略＝沒有這種句子。 */
  alwaysKeep?: (sentence: string) => boolean,
): string {
  const sentences = coaching.match(SENTENCE_RE) ?? [];
  const kept = sentences.filter((sentence) =>
    alwaysKeep?.(sentence) === true ||
    (!sentence.split(/[，,、：:]/u).some((clause) =>
      tellsHimToInvite(clause.trim())
    ) && !twistsHerNo(sentence))
  );
  return kept.length === sentences.length ? coaching : kept.join("").trim();
}

/** 只給測試逐字對照規格附錄四用。 */
export const COACH_READING_RULES = {
  DONT_TWIST_RE,
  STATES_FACT_RE,
  TELLS_NOT_TO_RE,
  TELLS_TO_RE,
  TWISTS_HER_NO_RE,
} as const;
