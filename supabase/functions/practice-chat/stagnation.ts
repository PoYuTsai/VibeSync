// heat-scoring-v1（旗標 PRACTICE_HEAT_SCORING）：Game 的「只問不聊」「急著幫忙」「回太短」。
//
// 舊版數整場的字：講到「工作」「收入」就算在問她，沒打問號的「嗎」不算，兩句「我幫你」
// 不同種才算，回答她的短句也算敷衍。這裡改成三件事：
// 1. 先看這一則是不是真的在問她、有沒有講到自己；
// 2. 只看最近六則；
// 3. 這一則自己也是，才算。回答她、講自己、接她的話，當句就恢復加分。
//
// 只有「跟她要資料」才累計：查基本資料，或沒接她的話、換一題問她平常怎樣。順著她剛說的事
// 一直問（「阿福還在吐嗎」「有送急診嗎」）不管問幾句都不算；分不清楚時當作不是。
import { aiAskedQuestion } from "./conversation_agency.ts";
import {
  asksInClause,
  asksSomething,
  clausesOf,
  type UserTurn,
  userTurnsOf,
} from "./question_signals.ts";
import type { PracticeTurn } from "./validate.ts";

export const STAGNATION_WINDOW = 6;
/** 查基本資料算 2，問她平常怎樣算 1；接著她的話問少算 1，講到自己再扣 1。加到 4 就是只問不聊。 */
const INTERVIEW_THRESHOLD = 4;
const OFFER_THRESHOLD = 3;

export interface RecentStagnation {
  /** 最近六則跟她要資料的份量；講自己會扣掉。 */
  readonly pressure: number;
  readonly interviewing: boolean;
  readonly overHelping: boolean;
  readonly stalling: boolean;
}

/** 查基本資料：這種問題她聽起來就是在填表。 */
const BASIC_DATA_RE =
  /(?<![牠他她它])幾歲|住哪|哪裡人|做什麼的|做什麼工作|什麼工作|在哪上班|在哪工作|哪裡上班|哪間公司|收入|薪水|賺多少|交過|談過幾|下班都去哪|今天在哪/u;
/** 問她這個人平常怎樣：吃不吃、養不養、都去哪、有沒有。 */
const ABOUT_HER_RE =
  /平常|平時|通常|假日|週末都|休假|興趣|星座|身高|幾公分|哪個學校|讀什麼|一個人住|兄弟姊妹|家裡有(誰|幾)|(有|沒)(男|女)(朋)?友|單身|理想型|喜歡(什麼|哪|吃|喝|看|聽|去|運動)|[你妳](都|會|有|有沒有|常|也)?(喜歡|愛|吃|喝|養|抽|玩|聽|看|追|騎|運動|開車|煮|下廚)|^(那|有)?(養|抽|喜歡|愛|吃|喝)[^了沒]{1,5}(嗎|[?？])$/u;
const LOVE_LIFE_RE = /單身|理想型|[你妳](有|沒有|有沒有)(男|女)(朋)?友/u;
/** 問的是現在這件事：關心她、接著聊，不是在填表。 */
const RIGHT_NOW_RE =
  /今天|今晚|昨天|現在|剛|還(在|有|會|好|要|是|沒)|了(嗎|沒|[?？])|好(點|一點|多)|後來|結果|然後|[你妳牠他她]?有(去|看|吃|喝|跟|送|找|睡|到|先)|會不會(冷|痛|累|怕|很)|要不要/u;
/** 「我剛問妳」的「剛」是在催她答，不是在聊現在的事。 */
// 重複的那一格只放單一個「剛」（外面已經有 *），跟「剛剛?」認得的字串一樣，但不會
// 在一長串「剛」上反覆回頭試（主審第 1 輪 P1）。
const I_ASKED_RE = /我(剛|不是|之前|上次)*問(過)?(了)?[你妳]?/gu;
/** 催她回答：「怎麼沒講」「幹嘛不說」。 */
const WHY_NO_ANSWER_RE =
  /(怎麼|幹嘛|為什麼|為何)(都|還|又)?(沒|不)(回答|回我|講|說|回)(?!話)/u;
/**
 * 她認真說這件事不想講。同樣有這幾個字、意思卻是別件事的都不算：先忙（「先不說了」）、講電話、
 * 談戀愛、提早、沒告訴別人（「還不想告訴我媽」）。「不告訴你」「秘密」多半是在逗他，也不算。
 */
const SHE_WONT_SAY_RE =
  /(?<!最)(不(太|是很)?想(再|多)?|不(太)?方便(再|多)?|可以不(要)?(再)?)(說|講|聊|回答|提|分享|透露|交代|公布|談(?=這|那|他|她|我|$))(?![話天謊早醒前供升高]|電話|[英中日台韓]|.{0,4}題)|先不(要)?(說|講|聊|提)(?!了|[話天早醒前]|電話|好了)|不要(再)?(聊|提)(?![天早醒前])|不要(再)?(說|講)(這|那)個|(這|很|有點|算是?|太|蠻|滿|個人)(是)?隱私|隱私[欸耶啦吧]|別(再)?問|不要(再)?問(?!我[媽爸姊姐妹哥弟])/u;
/** 她留了門：叫他猜，或要他先講；或說忘了、不知道。他接著猜、接著回，不是在逼她。 */
const SHE_LEFT_IT_OPEN_RE =
  /猜|[你妳]先(說|講)|不知道|不曉得|不確定|忘了|不記得/u;
/** 放掉、道歉、答應不問，或在關心她：整則都不當成又在問。「好 那妳晚餐吃什麼」也是放掉。 */
const LETS_GO_RE =
  /(^|[\s，,。])(好+[的啊喔哦啦吧]*|嗯+|o+k+(ok)*|行|可以|懂|收到|了解|理解|沒問題)([\s，,。]|$)|不(應?該|會|再|敢|用)*(再|一直|亂)*(問|聊|提|說|講)(妳|你|了|這|那|啦|喔|[\s，,。]|$)|別說|沒關係|不勉強|隨便問|還好|沒事|抱歉|對不起|不好意思|拍謝|話說|對了|換(個|一個)?話題|怎麼(了|哭)|好(一)?點|不舒服|難過|痛|陪|我在|[很太好超]累/u;
/** 這半句只是在催她講、怪她不講：「講一下啦」「又不會怎樣」「為什麼不能說」。 */
const URGES_RE =
  /^(蛤|欸|拜託|快(點)?|就|那|不行|[你妳])*(((告訴我|透露)(一下)?|(說|講|問)一下)([嘛啦吧欸]|又不|不行|是會|會怎|喔)*|(說|講)[嘛啦吧]+|(說|講)清楚)$|^(拜託|快(點)?)+(說|講)?[嘛啦吧]*$|^(蛤|不行|又不會怎.{0,3}|是會怎樣.?|(為什麼|為啥|幹嘛|怎麼)不(能|可以|敢|肯)?(說|講|問).?)$/u;
/**
 * 她拒絕的說法很多種（「這題pass」「我不打算說」「不要跟我聊他」）。這一條放得比較寬，所以只在他把同一個
 * 問題照原來的字再問一次、或整則只是在催她時才拿來用。動詞後面還接著別的事（「不要跟我說你還沒吃」），
 * 或她是在笑著逗他，都不算。
 */
const REFUSING_RE =
  /(?<![他她它牠先才還是])(?:不(?:太|是很|再|多|想|要|打算|方便|能|可以|願意|給|跟[你妳我])*|別(?:再|跟我|一直)*|拒絕?)(?:說明|解釋|回答|交代|透露|分享|說|講|聊|談|提|問|答|回)(.*)$/u;
const REFUSING_PHRASE_RE =
  /無可奉告|^(這題)?(pass|跳過)$|選擇沉默|知道就好|說不出口|不說的權利|隱私/iu;
const PLAYFUL_RE = /哈|嘻|嘿|呵|笑|[~～]|xd|\p{Extended_Pictographic}/iu;
/** 接在「不想說」後面、不帶別的意思的字。 */
const AFTER_REFUSING_RE =
  /[了的這那個些題種件事問欸耶啦喔啊吧嘛我你妳他她什麼]/gu;
/** 再問一次時，前後多加的字。 */
const REASKING_RE = /所以|到底|究竟|[那啊阿啦嘛呢喔欸耶吧嗎了你妳是]/gu;
/** 整則都是催她的字，而且真的叫她說。 */
const ONLY_URGING_RE =
  /^[說講回答告訴我你妳快點啦嘛吧吼唷喲齁欸啊呀了拜託求就現在給老實一下直接趕緊少來不行准拒繼續]*$/u;
const NOT_URGING_RE =
  /(不|別|沒|不要|不用)(說|講|回答|告訴)|(?<![給跟訴])我[^說講]{0,2}(說|講)/u;
/** 換個說法還是同一件事：收入、年紀、住哪、交過幾個。只在她說過不想講之後拿來比。 */
const SAME_THING_RES = [
  /收入|薪水|薪資|[月年]薪|賺(多少|很多|不少)|一個月(大概)?(領|賺)?(多少|有?[幾\d一二兩三四五六七八九十]+萬)|領多少|有[幾\d一二兩三四五六七八九十]+萬/u,
  /(?<![牠他她它貓狗咪弟妹姊姐哥爸媽孩])幾歲|年紀|年齡|幾年次|(哪|幾)一?年(生|次)|屬什麼|生肖/u,
  /住(哪|址|在哪|的地方|的那邊)|地址|(?<!(公司|學校|店|餐廳|那間|那家).{0,3})哪一?(區|帶)(?!.?[玩逛吃喝])|住附近|是不是住/u,
  /(交|談)過(幾|多少)|幾個(男|女)(朋)?友/u,
];
/** 「說、講、聊、問」本身不是話題。 */
const SAYING_CHARS_RE = /[說講聊問答提談告訴方便隱私]/gu;
/** 比對「是不是在聊同一件事」時不看的字：到處都有，對上了也不代表有接到。 */
const COMMON_CHARS = new Set(
  "你妳我他她它牠們的了嗎呢吧啊喔欸耶啦是有沒不會都去來在要想哪什甚麼多少幾誰怎樣平常通時也就很真那這個一些點最比較還跟和到過得上下大小好人天說做用給讓被把對超太可以能為因所覺知道哈嗯今年昨明",
);
/** 講到自己。「跟我說」「我們改天去」「我想問」都不是在講自己。 */
const SELF_RE =
  /(?<![跟訴給陪教問約帶讓叫找對])[我咱](?!們)|我們(公司|家|學校|部門|店|班|老闆|主管|這邊|那邊)/u;
const ABOUT_TO_ASK_RE = /我.{0,4}(問|好奇|想知道)/u;
const OFFER_RE =
  /我(?:來|去|可以|能|直接|都)?(?:幫|載|請|送|替|教)(?:你|妳)|我買給(?:你|妳)/u;
/** 她剛剛自己開口要人幫忙。 */
const ASKED_FOR_HELP_RE =
  /幫我|教我|載我|借我|救我|可以幫|能幫|會不會修|求救|怎麼辦|誰可以|誰來/u;
/** 「我也是」「我也喜歡」只是附和，沒有給她東西聊。 */
// 兩個重複的格子裡都只放單一個「哈」（外面已經有 *）：認得的字串跟「哈+」一樣，
// 但一長串「哈」後面接別的字時不會指數回頭試（主審第 1 輪 P1）。
const JUST_AGREEING_RE =
  /^(哈|喔|嗯|對啊?|真的)*我也(是|一樣|有|對|愛|會|想|喜歡|覺得|不會|不喜歡|這樣(覺得|想)?)?(欸|啊|耶|喔|啦|哈)*$/u;
const FILLER_RE =
  /^(?:嗯+|恩+|哈+|呵+|喔+|噢+|哦+|好|好喔|好啊|好的|是喔|是哦|真的喔|對啊|不知道|還好)$/u;

const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "");

/** 她上一則有沒有等他回答；寧可多算，多算只會少扣他。 */
const sheAsked = (turn: UserTurn): boolean =>
  asksSomething(turn.her) || aiAskedQuestion(turn.her);

/**
 * 除了問她，有沒有給她東西聊：講到自己，或先回答了她剛問的事（「在家 妳呢」）。
 * 「我可以問妳住哪嗎」整句都是在問，不算。
 */
function givesHerSomething(turn: UserTurn): boolean {
  const said = clausesOf(turn.text).filter((clause) => !asksInClause(clause));
  return said.some((clause) =>
    SELF_RE.test(clause) && !ABOUT_TO_ASK_RE.test(clause) &&
    !OFFER_RE.test(clause) && !JUST_AGREEING_RE.test(lettersOf(clause))
  ) ||
    (sheAsked(turn) &&
      said.some((clause) => !FILLER_RE.test(lettersOf(clause))));
}

const topicChars = (text: string): Set<string> =>
  new Set([...lettersOf(text)].filter((char) => !COMMON_CHARS.has(char)));

/** 有沒有接著聊：接到她剛說的，或順著他自己上一句往下問。同一題再問一次不算。 */
function staysOnTopic(turn: UserTurn, before: UserTurn | undefined): boolean {
  const now = [...topicChars(turn.text)];
  const hers = topicChars(turn.her);
  const his = topicChars(before?.text ?? "");
  return now.some((char) => hers.has(char)) ||
    (now.some((char) => his.has(char)) && now.some((char) => !his.has(char)));
}

const sheWontSay = (her: string): boolean =>
  SHE_WONT_SAY_RE.test(her) && !SHE_LEFT_IT_OPEN_RE.test(her);

/** 她說不想講的那一件：不想講的那半句，加上他上一則問的。 */
function refusedThing(turn: UserTurn, before: UserTurn | undefined): string {
  return [
    ...clausesOf(turn.her).filter((clause) => SHE_WONT_SAY_RE.test(clause)),
    ...clausesOf(before?.text ?? "").filter(asksInClause),
  ].join(",");
}

/** 半句裡的字都在她不想講的那一件裡，或是換個說法問收入、年紀、住哪。 */
function asksThatAgain(clause: string, refusedText: string): boolean {
  if (!asksInClause(clause)) return false;
  if (SAME_THING_RES.some((re) => re.test(refusedText) && re.test(clause))) {
    return true;
  }
  const refused = topicChars(refusedText.replace(SAYING_CHARS_RE, ""));
  const now = [...topicChars(clause.replace(SAYING_CHARS_RE, ""))];
  return now.length >= 2 && now.every((char) => refused.has(char));
}

/** 她說不想講，他又問同一件；或催她「我剛問妳住哪，怎麼沒講」。字對得上也不算在接她的話。 */
function asksAgain(turn: UserTurn, before: UserTurn | undefined): boolean {
  if (WHY_NO_ANSWER_RE.test(turn.text)) return true;
  if (!sheWontSay(turn.her) || LETS_GO_RE.test(turn.text)) return false;
  const refusedText = refusedThing(turn, before);
  return clausesOf(turn.text).some((clause) =>
    asksThatAgain(clause, refusedText)
  );
}

/** 她這半句是在拒絕他剛問的那一題。 */
function refusesClause(clause: string, asked: string): boolean {
  const said = lettersOf(clause);
  if (REFUSING_PHRASE_RE.test(said)) return true;
  const rest = REFUSING_RE.exec(said)?.[1];
  if (rest === undefined || /^[話天]/u.test(rest)) return false;
  return [...rest.replace(AFTER_REFUSING_RE, "")].every((char) =>
    asked.includes(char)
  );
}

/** 他把上一題照原來的字再問一次：「所以房貸到底還剩多少」。 */
function repeatsQuestion(text: string, asked: string): boolean {
  return clausesOf(text).some((clause) => {
    if (!asksInClause(clause)) return false;
    const now = lettersOf(clause).replace(REASKING_RE, "");
    return now.length >= 3 && [...now].every((char) => asked.includes(char));
  });
}

const onlyUrges = (text: string): boolean => {
  const said = lettersOf(text);
  return (ONLY_URGING_RE.test(said) && /說|講|回答|告訴/u.test(said) &&
    !NOT_URGING_RE.test(said)) ||
    clausesOf(text).every((clause) => URGES_RE.test(clause));
};

/**
 * 她剛說不想講，他緊接著同一題再問一次，或整則就只是在催她講。這一條會直接扣分，所以只認這兩種；
 * 猜答案、換個角度逼她、隔幾句才又問，都要看意思，交給判斷器（字面認不準：同樣的字常常是別件事）。
 */
export function asksWhatSheWontSay(turns: readonly PracticeTurn[]): boolean {
  const rounds = roundsOf(turns);
  const latest = rounds.at(-1), before = rounds.at(-2);
  if (
    latest === undefined || SHE_LEFT_IT_OPEN_RE.test(latest.her) ||
    LETS_GO_RE.test(latest.text)
  ) return false;
  const asked = lettersOf(before?.text ?? "");
  const hers = clausesOf(latest.her);
  const refuses = (clause: string) =>
    SHE_WONT_SAY_RE.test(clause) ||
    (!PLAYFUL_RE.test(latest.her) && refusesClause(clause, asked));
  if (!hers.some(refuses)) return false;
  if (repeatsQuestion(latest.text, asked)) return true;
  // 除了不想講，她沒有另外講別的事，他催的才是這一件；反問他、一兩個字的語氣不算別的事。
  if (
    onlyUrges(latest.text) && !/[你妳]知道/u.test(latest.her) &&
    hers.every((clause) =>
      refuses(clause) || asksInClause(clause) || /你問/u.test(clause) ||
      lettersOf(clause).length <= 3
    )
  ) return true;
  if (!sheWontSay(latest.her)) return false;
  const refusedText = refusedThing(latest, before);
  return clausesOf(latest.text).some((clause) =>
    (WHY_NO_ANSWER_RE.test(clause) && !/[他她它]/u.test(clause)) ||
    asksThatAgain(clause, refusedText)
  );
}

/** 這幾句裡，有沒有在講自己、問她，或接到她剛說的事。 */
export function saysSomethingTo(her: string, clauses: string[]): boolean {
  const hers = topicChars(her);
  return clauses.some((clause) =>
    asksInClause(clause) ||
    (SELF_RE.test(clause) && !JUST_AGREEING_RE.test(lettersOf(clause))) ||
    [...topicChars(clause)].some((char) => hers.has(char))
  );
}

function interviewPoints(
  turn: UserTurn,
  before: UserTurn | undefined,
): number {
  const gives = givesHerSomething(turn);
  if (!asksSomething(turn.text)) return gives ? -1 : 0;
  // 她開口要人幫忙，他問清楚才幫得上。
  if (ASKED_FOR_HELP_RE.test(turn.her)) return 0;
  const basic = BASIC_DATA_RE.test(turn.text);
  const again = asksAgain(turn, before);
  if (
    !basic && !LOVE_LIFE_RE.test(turn.text) &&
    (!ABOUT_HER_RE.test(turn.text) ||
      (!again && RIGHT_NOW_RE.test(turn.text.replace(I_ASKED_RE, ""))))
  ) {
    return 0;
  }
  return Math.max(
    0,
    (basic ? 2 : 1) - (gives ? 1 : 0) -
      (!again && staysOnTopic(turn, before) ? 1 : 0),
  );
}

const offersUnasked = (turn: UserTurn): boolean =>
  OFFER_RE.test(turn.text) && !ASKED_FOR_HELP_RE.test(turn.her);

/** 短、沒問她、也不是在回答她的問題，才算沒內容；「嗯」「哈哈」就算她有問也沒內容。 */
function isThin(turn: UserTurn): boolean {
  const letters = lettersOf(turn.text);
  if (letters.length > 8 || asksSomething(turn.text)) return false;
  return !sheAsked(turn) ||
    (FILLER_RE.test(letters) && letters !== "不知道");
}

/** 她還沒回之前他連發的幾則算同一輪：分段傳、重送都不會多算。 */
function roundsOf(turns: readonly PracticeTurn[]): UserTurn[] {
  const rounds: UserTurn[] = [];
  for (const turn of userTurnsOf(turns)) {
    const last = rounds.at(-1);
    if (last && turn.her === "") {
      rounds[rounds.length - 1] = {
        her: last.her,
        text: last.text === turn.text
          ? turn.text
          : `${last.text}\n${turn.text}`,
      };
    } else rounds.push(turn);
  }
  return rounds;
}

/** `sessionTurns`＝這一場他說了幾則（含這一則）；上一場留在畫面上的不算進來。 */
export function recentStagnation(
  turns: readonly PracticeTurn[],
  sessionTurns = STAGNATION_WINDOW,
): RecentStagnation {
  return stagnationOf(roundsOf(turns).slice(-Math.max(1, sessionTurns)));
}

/**
 * 這一場有幾「段」連問：連著被判成只問不聊的算一段。照對話重數，不是每一則累加，所以重送、
 * 重開畫面都不會多算。
 */
export function interviewStretches(
  turns: readonly PracticeTurn[],
  sessionTurns: number,
): number {
  const rounds = roundsOf(turns).slice(-Math.max(1, sessionTurns));
  let stretches = 0;
  let before = false;
  for (let end = 1; end <= rounds.length; end++) {
    const now = stagnationOf(rounds.slice(0, end)).interviewing;
    if (now && !before) stretches++;
    before = now;
  }
  return stretches;
}

/**
 * 送進來的對話有沒有涵蓋這一場他說的每一則。涵蓋了，`interviewStretches` 數出來的就是整場的
 * 段數；沒涵蓋（對話太長、前面被截掉）只數得到後半場。
 */
export function coversSession(
  turns: readonly PracticeTurn[],
  sessionTurns: number,
): boolean {
  return roundsOf(turns).length >= Math.max(1, sessionTurns);
}

function stagnationOf(rounds: readonly UserTurn[]): RecentStagnation {
  const recent = rounds.slice(-STAGNATION_WINDOW);
  const latest = recent.at(-1);
  if (!latest) {
    return {
      pressure: 0,
      interviewing: false,
      overHelping: false,
      stalling: false,
    };
  }
  const firstIndex = rounds.length - recent.length;
  const points = recent.map((turn, i) =>
    interviewPoints(turn, rounds[firstIndex + i - 1])
  );
  const pressure = points.reduce((sum, point) => sum + point, 0);
  const lastThree = recent.slice(-3);
  return {
    pressure,
    interviewing: pressure >= INTERVIEW_THRESHOLD && points.at(-1)! > 0 &&
      !givesHerSomething(latest),
    overHelping: offersUnasked(latest) &&
      recent.filter(offersUnasked).length >= OFFER_THRESHOLD,
    stalling: lastThree.length === 3 && lastThree.every(isThin) &&
      FILLER_RE.test(lettersOf(latest.text)),
  };
}
