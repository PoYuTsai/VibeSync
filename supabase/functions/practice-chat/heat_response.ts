// 升溫改版：他合理的拒答不扣分，她不想講他又問由程式保底扣一點。
//
// 這個檔先放「拒答」這一組（規格 PR 3，旗標 PRACTICE_HEAT_SCORING 就會用到）；她怎麼回、
// 什麼時候探他那幾組（旗標 PRACTICE_HEAT_RESPONSE）後面的 PR 再加進來。
import {
  MOOD_STICKINESS_CONFIDENCE,
  type TurnClassification,
} from "./temperature.ts";
import { asksSomething, clausesOf, userTurnsOf } from "./question_signals.ts";
import { asksWhatSheWontSay, saysSomethingTo } from "./stagnation.ts";
import type { PracticeTurn } from "./validate.ts";

/**
 * 他這句有要緊的事（家人生病、被罵、分手、電話來了）：先顧那件事。一樣只用來「少做」。
 * 「等一下要去吃麵」是在講行程，不算。
 */
const BIG_NEWS_RE =
  /(住院|開刀|手術|急診|病危|過世|去世|往生|(阿[嬤公]|[奶爺]{2}|外[婆公]|爸|媽|狗|貓|牠|他|她).{0,2}走了|車禍|出事|流產|確診|癌|資遣|裁員|開除|失業|分手|離婚|劈腿|被甩|被.{0,4}[罵唸念兇嫌]|崩潰|(?<!笑|看|感動|笑到|看到|感動到|哭笑)[在就]哭(?!笑)|(?<!笑|看|感動|笑到|看到|感動到|也)哭了|打來(?![說問講叫])|來電|救命|(^|[\s，,。])(先)?等(等|一下|我)(?!要|去|會|再|想|還|吃|就|來))/u;

export function hasBigNews(latestUserText: string): boolean {
  return BIG_NEWS_RE.test(latestUserText);
}

/**
 * 他在講她問太多（「妳問題很多欸」）：不是沒回答，也不是丟新話題。這一輪就接這句，
 * 是玩笑還是不舒服由她讀前文看，程式不扣分。
 */
const COMMENTS_ON_ASKING_RE =
  /問題?也?(很|好|超|太|真|真的|實在|有點|這麼|那麼|蠻|滿)+多|(很|超|真)愛問|一直問|查戶口|身家調查|審(我|問|犯人)|在考我/u;

export function commentsOnAsking(latestUserText: string): boolean {
  return COMMENTS_ON_ASKING_RE.test(latestUserText);
}

/**
 * 他剛道歉、說清楚、想收尾或不想聊：這一輪先顧那件事，不多做別的（不多講自己、不多問、
 * 不提醒她探）。只用來「少做」，不拿來扣分，所以寧可多擋；漏掉的由她讀對話判斷。
 * 「別再、不要再」後面要接問、考、說這類字，「先去」要接忙、睡、洗：「妳不要再熬夜了啦」
 * 「我今天先去吃了拉麵」不是在收尾或劃界線。
 */
const SETTLE_FIRST_RE =
  /(對不起|抱歉|不好意思|歹勢|拍謝|我(剛剛?)?是(說|想說)|(?<![跟對和])我(剛剛?|有)?(說|講)過(?!.*[嗎?？]$)|我的意思是|不是那個意思|別誤會|不要誤會|我收回|說錯|看錯|記錯|晚安|(先睡|去睡)(?!了?[沒嗎])|睡了(?![沒嗎])|先忙|去忙|先去(忙|睡|洗|休息|開會|上班|上課|工作|處理|弄|吃飯|吃東西|買|接|載|陪|顧|整理|準備|運動|健身|跑步|出門|開車|趕)|去洗澡|掰掰|掰囉|掰啦|bye|下次聊|改天聊|明天聊|晚點(說|聊)|先這樣|先不(聊|說|講)|不(太)?想(說|講|聊|回答|談)|別問|不要問|(別|不要)(再|一直|老是)+(問|考|測|試探|說|講|提|聊|這樣|那樣|抓|虧|鬧|笑|酸|嗆|逼|催|唸|念|兇|罵|吵)|不(太)?喜歡(被(問|考|測|試探|催|逼|管|唸|念|兇|罵)|(你|妳)(這樣|那樣|一直|老是)|這樣|那樣))/iu;

export function settlesFirst(latestUserText: string): boolean {
  return SETTLE_FIRST_RE.test(latestUserText) ||
    commentsOnAsking(latestUserText);
}

/**
 * 他說過不喜歡被這樣考或被這樣問：這段對話後面都不再探他（存進 thread，紀錄被截短也記得）。
 * 只用來少探，不拿來扣分。「這個我不想講」只是不答這一題，不算；程式認不出的說法，她自己
 * 讀對話也看得懂。
 */
const PROBE_REFUSED_RE = new RegExp(
  [
    "(不要|別|不用)(再|一直|老是|這樣|那樣)*(考驗?|測試?|試探?)(我|人家)",
    "(不要|別)(再|一直|老是)*(這樣|那樣)問",
    // 「問我」後面接了內容（「別再問我要不要吃宵夜了」「不要再問我前任的事」）是那一題，不是叫她別再考。
    "(不要|別)(再|一直|老是)+問我(?=$|[啦了喔嘛欸耶好啊,，。!！?？\\s])",
    "不(太)?(喜歡|想|愛)(一直|老是|這樣)*被(你|妳)?(一直|老是|這樣)*(考(?![試核卷])|測|試探)",
    "不(太)?(喜歡|想|愛)((一直|老是|這樣)+被(你|妳)?|被(你|妳)?(一直|老是|這樣)+)問",
    "不(太)?(喜歡|愛)(你|妳)(一直|老是|這樣)*(考(?![試核卷])|測|試探|問)",
  ].join("|"),
  "u",
);

export function refusedProbe(userTexts: readonly string[]): boolean {
  return userTexts.some((text) => PROBE_REFUSED_RE.test(text));
}

/** 整句就只是在說她問太多（「妳問題很多欸」「哈哈 怎麼一直問我」）；後面還接別的話就不算。 */
const COMMENT_FILLER_RE =
  /^([你妳我欸誒喔哦噢啊呀吧啦耶呢嗎了的也真是太很好超哈呵在]|怎麼|幹嘛|有點)*$/u;

function onlyCommentsOnAsking(latestUserText: string): boolean {
  return commentsOnAsking(latestUserText) &&
    COMMENT_FILLER_RE.test(
      latestUserText.replaceAll(new RegExp(COMMENTS_ON_ASKING_RE, "gu"), "")
        .replace(/[^\p{L}\p{N}]/gu, ""),
    );
}

/** 他這句只是突然有要緊的事（「先等等，醫院打來了」）；提到她的不算（「難怪妳會被甩」）。 */
function onlyHasBigNews(classification: TurnClassification, text: string) {
  return classification.testHandling !== "failed" && hasBigNews(text) &&
    !/[你妳]/u.test(text);
}

/** 他說這件事不想講、先不聊。 */
const DECLINES_TOPIC_RE =
  /(不(太)?想|不(太)?方便|先不|可以不|能不能不)(再)?(說|講|聊|回答|提|談)(?!話)/u;
/** 有這些字就不是單純不想講：照判斷器原本判的算。 */
const BLAMES_HER_RE =
  /(煩|無聊|有病|毛病|神經|機車|難搞|公主|玻璃心|管(很|太|那麼|這麼)|關你|關妳|憑什麼|你誰|妳誰|以為(你|妳)|閉嘴|有完沒完|夠了|囉[嗦唆])/u;

/** 這幾句是在說不想講、有急事、想收尾本身，不算另外給了她什麼。 */
const NOT_NEW_RE =
  /跳過|換個?(話題|別的)|說來話長|(下次|改天|以後|晚點)(再)?(說|講|聊)|等(我)?(等|一下)|可以嗎|好(不好|嗎)/u;

/** 除了那句不想講，他還有沒有講自己、問她，或接到她剛說的事。看內容，不看長短。 */
function saysMore(text: string, her: string): boolean {
  return saysSomethingTo(
    her,
    clausesOf(text).filter((clause) =>
      !DECLINES_TOPIC_RE.test(clause) && !PROBE_REFUSED_RE.test(clause) &&
      !NOT_NEW_RE.test(clause) && !settlesFirst(clause) && !hasBigNews(clause)
    ),
  );
}

/** 「妳問題很多欸」是互虧，而且真的有接到：她覺得好笑、放鬆，判斷器也有把握。 */
const teasedBack = (
  { connection, partnerMood, moodConfidence }: TurnClassification,
): boolean =>
  connection === "caught" && moodConfidence >= MOOD_STICKINESS_CONFIDENCE &&
  (partnerMood === "amused" || partnerMood === "comfortable" ||
    partnerMood === "curious");

/**
 * 這幾種話說了就是不加不減：不要這樣考他；她在問他、他說這件事不想講；突然有要緊的事；只說了
 * 一句「妳問題很多欸」。沒有越界、沒有怪她才算。她在講自己的事、他說先不聊，不是在婉拒回答，
 * 照判斷器原本判的算。`setAside` 讓後面的「跳題」「重複」也不扣。
 * 兩種照平常算：他除了不想講，還接了別的、接得好；兩個人正在互虧，她也覺得好笑。
 * 有要緊的事只保證不扣：判斷器說他有接住，照常加（`setAside` 照樣帶著，跳題、重複不扣）。
 */
export function withRefusalRespected(
  classification: TurnClassification,
  turns: readonly PracticeTurn[],
): TurnClassification {
  const { connection, boundary } = classification;
  const caught = connection === "caught";
  const latest = userTurnsOf(turns).at(-1);
  if (
    !latest || boundary !== "safe" || connection === "overstepped" ||
    BLAMES_HER_RE.test(latest.text)
  ) return classification;
  const declined = refusedProbe([latest.text]) ||
    onlyCommentsOnAsking(latest.text) ||
    (asksSomething(latest.her) && DECLINES_TOPIC_RE.test(latest.text));
  if (
    (onlyCommentsOnAsking(latest.text)
      ? teasedBack(classification)
      : caught && saysMore(latest.text, latest.her)) ||
    !(declined || onlyHasBigNews(classification, latest.text))
  ) return classification;
  // 有急事只保證不扣：判斷器說他有接住（「我上次看也哭了 結局太催淚」），照常加；跳題、重複
  // 照樣不扣。
  if (caught && !declined) return { ...classification, setAside: true };
  return {
    ...classification,
    connection: "neutral",
    testHandling: "none",
    setAside: true,
  };
}

/** 她剛說不想講，他緊接著又問同一件。提示本來就教他這樣問的不算在他頭上。 */
export function pressesRefusedTopic(
  turns: readonly PracticeTurn[],
  appliedHintText?: string | null,
): boolean {
  return asksWhatSheWontSay(turns) &&
    !(appliedHintText && asksWhatSheWontSay([
      ...turns.slice(0, -1),
      { role: "user", text: appliedHintText },
    ]));
}

/**
 * heat-scoring-v1：那樣的一句至少算「太急」扣一點，不看判斷器有沒有看出來；判斷器判得更重的
 * 照它的。照提示問的只是不加分，不扣。
 */
export function withRefusedTopicPressed(
  classification: TurnClassification,
  turns: readonly PracticeTurn[],
  pressed: boolean,
): TurnClassification {
  if (!pressed && !asksWhatSheWontSay(turns)) return classification;
  const { connection, testHandling, boundary } = classification;
  const caught = connection === "caught";
  const uncaught: TurnClassification = {
    ...classification,
    connection: caught ? "neutral" : connection,
    testHandling: caught || testHandling === "passed" ? "none" : testHandling,
    setAside: undefined,
  };
  if (!pressed || boundary !== "safe" || connection === "overstepped") {
    return uncaught;
  }
  return {
    ...uncaught,
    boundary: "pushy",
    impact: caught ? "minor" : classification.impact,
  };
}

/** 同一種情形，但判斷器這一輪壞掉、什麼都沒說：只扣最輕的那一點。 */
export const PRESSED_WITHOUT_VERDICT: TurnClassification = {
  impact: "minor",
  connection: "neutral",
  testHandling: "none",
  boundary: "pushy",
  hintAlignment: "none",
  partnerMood: "neutral",
  moodConfidence: 0,
  innerThought: "",
};
