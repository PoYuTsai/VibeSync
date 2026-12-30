// heat-response-v1（旗標 PRACTICE_HEAT_RESPONSE）：這句話是不是在約、她怎麼回那個約。
//
// `practiceInviteLevelFor` 是提示與拆解卡守門共用的，放寬它會讓好的提示也被打回，所以這裡
// 另外認，只給兩個地方用：她自己這一輪怎麼回，以及她已經說不要之後，教練的字能不能端出去。
// （規格 PR 5 帶進前一半，PR 8 帶進教練那一半：`inviteHoldFromChat` 以下到檔尾。認字規則與
// Bruce 的參考實作逐字相同。）
import { latestAssistantShowsHostility } from "./conversation_signals.ts";
import type { InviteHold } from "./invite_maturity.ts";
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
  if (NO_MEETING_RE.test(said) && !ONLY_IF_RE.test(said)) return "declined";
  if (ANOTHER_PLAN_RE.test(said)) return "another_plan";
  if (FLAT_NO_RE.test(said)) return "flat_no";
  return NOT_NOW_RE.test(said) ? "not_now" : "none";
}

const REFUSALS: readonly InviteAnswer[] = ["never", "declined", "flat_no"];

/** 「為什麼一定要見面」是在推，不是在約。 */
const WHY_MEET_RE = /為什麼|為何|幹嘛|一定要/u;

/** 她這一則自己在約他（「不然禮拜六一起去吃？」）。 */
export function sheInvites(reply: string): boolean {
  return reply.split("\n").some((bubble) =>
    (inviteLevelInContext(bubble) !== "none" && !WHY_MEET_RE.test(bubble)) ||
    /[你妳]要不要(也)?(一起|來|跟我)/u.test(bubble)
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

/** 她明白說見面可以了：「其實見面也可以啦」「我改變主意了」。 */
const MIND_CHANGED_RE =
  /改變(心意|主意|想法)|(?<!不|不太|沒|別|不要|先不)(見面|見個面|碰面|出去(走走|逛逛|吃飯|吃東西|喝咖啡|玩)?|約會)(其實|好像|應該)?(也|還)?((?<!不)可以|好啊|不錯|沒關係|ok|(?<!不)行(啊|啦|喔))|(?<!不|沒|不太)(想|來)(跟|和)?[你妳]?(見|碰)(個|一)?面/iu;
const PLAIN_YES_RE =
  /^(好+(啊|呀|喔|欸|哇|的)?|可以(啊|呀|喔|欸)?|走(啊|吧)|沒問題|來(啊|吧)|ok(啊)?)(?=,|$|[!?])/iu;

/**
 * 她願意見面了：自己開口約、明白說可以，或他約了、她直接說好。只有這三種才解除前面的「不要」；
 * 分數變高、她後來客氣、換了模式都不算。
 */
export function sheOpensUp(
  turns: readonly PracticeTurn[],
  reply: string,
): boolean {
  if (REFUSALS.includes(herInviteAnswer(reply))) return false;
  if (sheInvites(reply)) return true;
  const said = herOwnWords(reply);
  if (
    said.split(",").some((clause) =>
      !/跟(?![你妳])|[?嗎]$/u.test(clause) && MIND_CHANGED_RE.test(clause)
    )
  ) return true;
  const his = userTurnsOf(turns).at(-1);
  // 「好啊 那你想聊什麼」不是答應見面。
  return his !== undefined && PLAIN_YES_RE.test(said) && !/聊/u.test(said) &&
    herInviteAnswer(reply) !== "not_now" &&
    inviteLevelInContext(his.text, his.her) !== "none" &&
    !changesToPrivatePlan(his.text, his.her);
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

/**
 * 只看對話，她現在談不談邀約：他剛約、她說「先聊聊」＝這一輪不追著約；她明說還不想見面＝不約。
 *
 * （跟參考實作差兩處，規則本身沒動：她的回覆先過 `readableReply` 截到最後 600 字；「她自己
 * 在約他」改用 `sheInvitesForSure`，同一則既像拒絕又像開口約時算她不談，偏向不教他約。）
 * 呼叫端要先確定最後這幾則是這位角色說的（見 handler 的 `inviteHoldOf`）。
 */
export function inviteHoldFromChat(
  turns: readonly PracticeTurn[],
): InviteHold | null {
  const lastHis = turns.findLastIndex((turn) => turn.role === "user");
  const reply = readableReply(
    turns.slice(lastHis + 1).map((turn) => turn.text).join("\n"),
  );
  if (reply === "" || sheInvitesForSure(reply)) return null;
  const answer = herInviteAnswer(reply);
  if (answer === "declined" || answer === "never") return "declined";
  const his = userTurnsOf(turns).at(-1);
  return his && (answer === "not_now" || answer === "flat_no") &&
      inviteLevelInContext(his.text, readableReply(his.her)) !== "none"
    ? "not_now"
    : null;
}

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

/**
 * 她不談邀約時，教練那段話裡叫他約的句子整句拿掉，不留半句；轉述她怎麼說、叫他先別約的，
 * 原樣留著。
 */
export function withoutInviteAdvice(coaching: string): string {
  return (coaching.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/gu) ?? [])
    .filter((sentence) =>
      !sentence.split(/[，,、：:]/u).some((clause) =>
        tellsHimToInvite(clause.trim())
      ) &&
      (TELLS_NOT_TO_RE.test(sentence) ||
        inviteLevelInContext(sentence) === "none")
    ).join("").trim();
}

/** 把她的「不」說成心動、嘴硬，或激她證明自己：「嘴上說太快，明明就心動了」「妳敢不敢來」。 */
const TWISTS_HER_NO_RE =
  /(明明(妳|你|她)?|(妳|你|她)(其實|根本|明明)|(其實|根本)(妳|你|她))(就|是|還是|也|很|超|滿|蠻)*(心動|想(見|來|去|約|要|跟)|喜歡我|在意我|期待)|嘴(上)?(硬|說(不|太快))|口是心非|欲擒故縱|假矜持|裝矜持|故作矜持|(?<!我(?:根本|也|都|還)?)(敢不敢|不敢)(來|見|出來|賭|答應|跟我)|怕(愛上|喜歡上|心動)|激(她|一下)|(說|講)不(要|想)就是(要|想)/u;
const DONT_TWIST_RE =
  /(剛|才|上一句|前面|已經|一直|太常).{0,6}激|(不要|不用|別|不能|不必|先不|不去?)[^，,。]{0,4}激|不是(嘴硬|口是心非|欲擒故縱)|(不要?|別)再?(說|當成|當作|以為|覺得)她/u;

/** 她現在不談邀約（`InviteHold`）時才用：兩個人在互虧、她沒有不舒服的時候不看這個。 */
export const twistsHerNo = (text: string): boolean =>
  text.split(/[。！？!?；;\n，,、：:]/u).some((clause) =>
    TWISTS_HER_NO_RE.test(clause.replace(/\s+/gu, "")) &&
    !DONT_TWIST_RE.test(clause.replace(/\s+/gu, ""))
  );

/** 講評裡叫他激她的整句拿掉；叫他別激她的留著。 */
export const withoutTwistAdvice = (coaching: string): string =>
  (coaching.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/gu) ?? [])
    .filter((sentence) => !twistsHerNo(sentence)).join("").trim();

/** 只給測試逐字對照規格附錄四用。 */
export const COACH_READING_RULES = {
  DONT_TWIST_RE,
  STATES_FACT_RE,
  TELLS_NOT_TO_RE,
  TELLS_TO_RE,
  TWISTS_HER_NO_RE,
} as const;
