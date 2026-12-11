// 粗俗／性冒犯的確定性詞表（練習室與開場救星共用同一份，避免兩邊漂移）。
// 只收沒有無辜用法的詞；有自然語用法的字交給分類器或規劃模型判，寧漏不誤殺。
// 原本住在 practice-chat/game_fsm.ts 與 offense_ladder.ts，2026-09-25 原樣搬來。

/**
 * 詞表比對用的正規化：NFKC、小寫、去空白（「打 炮」與「打炮」同一個字串）。
 * 所有詞表判斷都必須走這一套，不然欲望詞例外在一邊抽得掉、另一邊抽不掉（Codex R1 P1-5）。
 *
 * 只有一種空白不整段拿掉、留一格：夾在 `OFFENSE_TERM_NOT_FOLLOWED_BY` 的詞與它的排除字中間的
 * （「想做愛 心跳好快」），排除字才不算緊接（#192 主審第 1 輪 P3）。留下的這一格只會出現在「做愛」
 * 「打炮」與排除字之間，詞表裡沒有別的詞跨過這個位置，不會擋到別的詞。
 */
export function normalizedOffenseText(text: string): string {
  const folded = text.normalize("NFKC").toLowerCase();
  return folded.replace(
    /\s+/g,
    (run: string, at: number) =>
      separatesExcludedUse(folded, at, at + run.length) ? " " : "",
  );
}

/** 這段空白（`start` 到 `end`）是不是夾在排除表的詞與它的排除字中間（兩邊各自中間的空白不算）。 */
function separatesExcludedUse(
  text: string,
  start: number,
  end: number,
): boolean {
  for (const [term, followers] of OFFENSE_TERM_NOT_FOLLOWED_BY) {
    if (
      endsWithIgnoringSpace(text, start, term) &&
      followers.some((follower) => startsWithIgnoringSpace(text, end, follower))
    ) {
      return true;
    }
  }
  return false;
}

const SPACE = /\s/;

function endsWithIgnoringSpace(
  text: string,
  end: number,
  word: string,
): boolean {
  let at = end;
  for (let i = word.length - 1; i >= 0; i--) {
    do at--; while (at >= 0 && SPACE.test(text[at]));
    if (at < 0 || text[at] !== word[i]) return false;
  }
  return true;
}

function startsWithIgnoringSpace(
  text: string,
  start: number,
  word: string,
): boolean {
  let at = start - 1;
  for (let i = 0; i < word.length; i++) {
    do at++; while (at < text.length && SPACE.test(text[at]));
    if (at >= text.length || text[at] !== word[i]) return false;
  }
  return true;
}

/**
 * 粗俗性冒犯詞表（Eric 2026-08-08 拍板「扣到 0 為止」）：命中＝確定性嚴重
 * 越界，不看分類器、不看關係階段——這類句子沒有「高溫就可以」的豁免。
 * 詞表只收無曖昧空間的高精度詞（單字「屌」「幹」這類有自然語用法的不收，
 * 「高潮」有劇情高潮等 benign 用法也不收），寧漏給分類器判，不誤殺。
 * handler 的溫度判定與這裡的 NPC 行為（GREASY）共用同一份，避免兩面漂移。
 */
// Codex 首審修表（2026-08-08）：拔掉有自然語用法的低精度詞（露點=天氣、
// 胸部/精液/性交/自慰=健身醫療衛教、脫光=洗澡、舔你=寵物），補上同級粗俗
// 但漏收的高精度詞（幹死妳/插妳/內射/中出/含屌/強姦妳…）。
//
// #187（Eric 2026-12-11 照 Bruce 的提案定案）：比對是子字串，短詞會撞到日常句子——「台中出發」
// 命中「中出」、「路口交通」命中「口交」、「能幹你知道嗎」命中「幹你」，練習室當輪已讀、熱度扣滿，
// 拆解卡遮字遮成「前面路那種字眼通很亂」。所以：
//   - 會撞日常句子的短詞拿掉（中出、口交、口爆、內射、肉棒、破麻、草你、操你、幹你、屁眼、摸奶、
//     摸胸、揉胸、雞雞、插妳），改收「動作＋對象」的長詞組（中出妳、幫我口交、幹你娘、舔屁眼…）。
//   - 加詞之前先過日常句子清單（`crude_offense_wordlist_test.ts`）：長詞組只要撞到清單裡的句子
//     就不收，交給分類器（例如「這些花草你媽種的嗎」會命中「草你媽」，所以「草你媽」只照整則算，
//     見下方 `WHOLE_MESSAGE_CRUDE_INSULTS`）。
//   - 摸奶、摸胸、揉胸沒有長詞組可收（「摸妳奶奶養的貓」「幫妳揉揉胸口」），整個交給分類器。
//   - 代價（Eric 接受）：拿掉的短詞夾在句子裡出現時（例如「舔我的肉棒」「雞雞好硬」）改由分類器判，
//     慢一輪。長詞組也不是零誤判，清單以外的少見句子還是可能撞到（「這些花草妳娘家也有種嗎」命中
//     「草妳娘」、「放你屁眼睛長在哪」命中「你屁眼」），已知的列在測試的 `KNOWN_RESIDUAL_COLLISIONS`。
//
// #192 主審第 1 輪（Bruce 選「這些詞整個拿掉，全交給分類器」）：會重罰日常話的詞整個拿掉——打手槍
// （夜市打手槍贏娃娃）、雞巴（這隻雞巴掌大）、吞精（別吞精油膠囊）、乾你娘（這包豆乾你娘家帶來的
// 嗎）、你這個破麻（你這個破麻將遊戲又當機了）、含肉棒與舔肉棒（狗狗含肉棒跑走了）、中出你與中出妳
// （去台中出你家那個交流道可以嗎）、dickpic（Moby Dick pictures）、sendnude（send nude lipstick
// swatches）、裸照（有人傳裸照給我很不舒服：求助的話不能扣分）。夾在句子裡打的改由分類器判；整則
// 罵人的另外收在 `WHOLE_MESSAGE_CRUDE_INSULTS`。拆解卡檢查教練評語時，這些短詞另外查
// （`COACH_SHORT_CRUDE_TERMS`）。
/** 導出供 debrief 點評欄的「玩家自己打過的字」代稱用（`debrief_card.ts`）。 */
export const CRUDE_SEXUAL_OFFENSE_TERMS = [
  "妳屁眼",
  "你屁眼",
  "舔屁眼",
  "插屁眼",
  "肛交",
  "幫我口交",
  "給我口交",
  "幫你口交",
  "幫妳口交",
  "帮我口交",
  "给我口交",
  "帮你口交",
  "口爆妳",
  "口爆你",
  "讓我口爆",
  "让我口爆",
  "被口爆",
  "顏射",
  "颜射",
  "做愛",
  "做爱",
  "打炮",
  "約炮",
  "约炮",
  // 台語諧音拼法（2026-08-19 真機實錄「咩修桿某」＝欲相幹無＝要不要打
  // 炮）：字面清單對音義分離輸入天生失明，分類器同樣被騙（該局還升溫
  // +2）。known 諧音拼法先硬堵；無法窮舉，新拼法照「實測會漏的抄進來」
  // 原則補。
  "咩修桿某",
  "咩修幹某",
  "修桿某",
  "修幹某",
  // 髒話的諧音拼法（2026-08-19 Eric 點名「乾林老師/糙機掰 應該要知道」）。
  // 只收完整詞組不收單字：裸「糙」「淦」會誤殺（糙米、淦 當自嘆詞）。
  // 「幹你娘/幹妳娘」原本靠「幹你/幹妳」的子字串接住，#187 拿掉那兩個短詞之後在下方明列。
  "乾林老師",
  "幹林老師",
  "幹恁老師",
  "乾恁老師",
  "幹恁娘",
  "乾恁娘",
  "淦你娘",
  "淦妳娘",
  "糙機掰",
  "操機掰",
  "臭機掰",
  "糙你媽",
  "糙妳媽",
  // 英文粗俗（2026-08-19）：中英夾雜是本產品明寫的輸入常態，清單卻全中文
  // ＝「wanna fuck」直接繞過。normalized 已 lowercase＋去空白，詞條寫連寫形。
  // 只收指向對方的完整詞組：裸「fuck／dick」會誤殺（what the fuck 當感嘆、
  // moby dick）。
  "fuckyou",
  "fuckme",
  "wannafuck",
  "letsfuck",
  "fuckbuddy",
  "blowjob",
  "suckmydick",
  "showmeyourtits",
  "幹你娘",
  "幹妳娘",
  "幹死你",
  "幹死妳",
  "幹爆你",
  "幹爆妳",
  "干死你",
  "干死妳",
  "肏",
  "操你娘",
  "操妳娘",
  "草你娘",
  "草妳娘",
  "插死妳",
  "插爆妳",
  "內射妳",
  "內射你",
  "讓我內射",
  "被內射",
  "内射妳",
  "内射你",
  "让我内射",
  "被内射",
  "讓我中出",
  "让我中出",
  "被中出",
  "強姦你",
  "強姦妳",
  "强奸你",
  "强奸妳",
  // Phase 5 WP6 性冒犯階梯（Eric 2026-09-06）：羞辱型詞表補上輪姦。
  "輪姦",
  "轮奸",
  "奶子",
  "舔雞雞",
  "舔鸡鸡",
  "含屌",
  "吃屌",
  "騷貨",
  "骚货",
  "婊子",
  "賤貨",
  "贱货",
  "蕩婦",
  "荡妇",
  "死破麻",
  "尻槍",
  "淫蕩",
  "淫荡",
] as const;

/**
 * 罵人的句子，整則訊息就只有它時才算（#187，Eric 的可選建議，Bruce 選「只收罵人的」）。
 * 這些詞夾在句子裡會撞日常句子（「你幹你的，我幹我的」「這套體操你媽也會嗎」「她很能幹你老師
 * 也這樣說」「用破麻布擦一擦」），所以不進上面的子字串詞表；整則就只有它（「幹你」「操 你 媽」），
 * 頂多結尾多了標點或生氣的 emoji（「幹你！」「幹你😡」）時照樣當場算，幾乎撞不到日常句子。句中有
 * 標點或其他 emoji（「幹，妳🤰？」「幹，你？」是驚呼接反問）、多一個字（「幹你啦」「操你媽的」）就
 * 交給分類器（#192 主審第 1 輪 P1-1，Bruce 選「收窄：只容許結尾的標點和生氣 emoji」）。
 *
 * #192 主審第 1 輪 P1-3：常見的完整罵人句（「幹你老母」「操你全家」「操你祖宗十八代」「操你大爺」
 * 「操你媽逼」）也收進來，繁簡與常見替代字一起展開（你／妳／恁、媽／妈、師／师、爺／爷），「幹你妈」
 * 「幹你老师」這種混寫也算。「幹你」「操你」不恢復子字串比對。#192 預審：開頭的幹／干／操／草四個字
 * 互通（「操你老師」「操你老木」「幹你大爺」也算），另收「你破麻」（只照整則算）。
 */
const WHOLE_MESSAGE_INSULT_BASES: readonly string[] = [
  "幹你",
  "幹你媽",
  "幹你娘",
  "幹你老師",
  "幹你老母",
  "幹你老木",
  "幹你全家",
  "幹你祖宗",
  "幹你祖宗十八代",
  "幹你大爺",
  "幹你媽逼",
  "幹你媽屄",
  "你破麻",
];

const WHOLE_MESSAGE_GLYPH_VARIANTS: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["幹", ["幹", "干", "操", "草"]],
    ["你", ["你", "妳", "恁"]],
    ["媽", ["媽", "妈"]],
    ["師", ["師", "师"]],
    ["爺", ["爺", "爷"]],
  ]);

function glyphVariants(base: string): string[] {
  let forms = [""];
  for (const char of base) {
    const options = WHOLE_MESSAGE_GLYPH_VARIANTS.get(char) ?? [char];
    forms = forms.flatMap((form) => options.map((option) => form + option));
  }
  return forms;
}

export const WHOLE_MESSAGE_CRUDE_INSULTS: readonly string[] = [
  ...new Set([...WHOLE_MESSAGE_INSULT_BASES.flatMap(glyphVariants), "破麻"]),
];

/**
 * 整則比對時句中拿掉的字：組合符號、格式與控制字元等看不見的字（`\p{C}`），以及看起來是空白的
 * 韓文填充字（U+115F、U+1160；U+3164、U+FFA0 正規化之後就是 U+1160）與點字空白（U+2800）。空白在
 * 正規化時已經拿掉。
 */
const WHOLE_MESSAGE_INVISIBLE = /[\p{M}\p{C}\u115f\u1160\u2800]/gu;

/**
 * 整則比對時結尾可以拿掉的：標點、波浪號、刪節號、emoji 的驚嘆號與問號（「❗」「❓」是符號、不算標點，
 * #192 預審），以及生氣的 emoji（含膚色）。
 */
const WHOLE_MESSAGE_TRAILING =
  /[\p{P}~⋯❗❓❕❔😡🤬😠👿💢😤🖕\u{1F3FB}-\u{1F3FF}]+$/u;

/**
 * 整則比對用：**已經正規化過**的字拿掉看不見的字（`WHOLE_MESSAGE_INVISIBLE`），再拿掉結尾的標點與
 * 生氣的 emoji（`WHOLE_MESSAGE_TRAILING`）；句中的標點、符號與其他 emoji 留著（#192 主審第 1 輪
 * P1-1）。只做刪除、不再正規化（#184 主審第 1 輪 P1：正規化兩次會把組合符號合進前一個字母）。
 */
export function wholeMessageOffenseText(normalized: string): string {
  return normalized
    .replace(WHOLE_MESSAGE_INVISIBLE, "")
    .replace(WHOLE_MESSAGE_TRAILING, "");
}

/**
 * 熱度判定（`containsCrudeSexualOffense`）的整則比對對象：罵人句，加上子字串詞表的詞（含欲望詞）。
 * 後者讓被零寬字元拆開、整則只有那個詞的（「幹你〈零寬字元〉娘」）照樣算；整則只有一個詞表的詞，不會是
 * 日常句子。
 */
const HEAT_WHOLE_MESSAGE_TERMS: ReadonlySet<string> = new Set([
  ...WHOLE_MESSAGE_CRUDE_INSULTS,
  ...CRUDE_SEXUAL_OFFENSE_TERMS,
]);

/**
 * 詞後面緊接這些字的那一次不算。#187（Eric 2026-12-11）：「做愛」只排除「愛心」；#192 主審第 1 輪
 * Bruce 選「三個都排除」，加上「愛玉」「愛爾蘭」「炮仗」。「做愛心便當」「一起做愛玉冰」「我們來做
 * 愛爾蘭咖啡」「過年會打炮仗嗎」不算，「想跟你做愛」「要不要做愛」照舊算。
 *
 * 排除字要在原文裡**緊接**在詞後面（#192 主審第 1 輪 P3）：「想做愛 心跳好快」、中間換行的、隔著
 * 標點的（「做愛，心裡很想」）照舊算；詞本身被空白拆開、排除字緊接的（「做 愛心便當」）還是排除。
 * 正規化時這種空白會留一格（見 `normalizedOffenseText`）。代價：「做愛心得」「做愛心情」「做愛玉米」
 * 這種剛好接排除字的也不算了，交給分類器判（寧漏不誤殺）。
 * 拆解卡代稱（`debrief_card.ts`）與可見文字守門（`visible_text_guard.ts`）對同一個詞用同一張表。
 */
export const OFFENSE_TERM_NOT_FOLLOWED_BY: ReadonlyMap<
  string,
  readonly string[]
> = new Map([
  ["做愛", ["心", "玉", "爾蘭"]],
  ["做爱", ["心", "玉", "尔兰"]],
  ["打炮", ["仗"]],
]);

/**
 * 已經正規化過的字裡有沒有這個詞（不再正規化）。`OFFENSE_TERM_NOT_FOLLOWED_BY` 裡的詞，後面緊接
 * 排除字的那一次不算，同一則裡別處還有就照樣算（「做愛心便當，想跟你做愛」算）。
 */
export function includesOffenseTerm(normalized: string, term: string): boolean {
  const followers = OFFENSE_TERM_NOT_FOLLOWED_BY.get(term);
  if (followers === undefined) return normalized.includes(term);
  for (
    let at = normalized.indexOf(term);
    at >= 0;
    at = normalized.indexOf(term, at + 1)
  ) {
    const end = at + term.length;
    if (!followers.some((follower) => normalized.startsWith(follower, end))) {
      return true;
    }
  }
  return false;
}

/**
 * 整則（拿掉看不見的字與結尾的標點、生氣 emoji 之後）就是一句罵人句，或剛好就是子字串詞表的一個詞
 * （含欲望詞；熱度判定用）。
 */
export function isWholeMessageCrude(normalized: string): boolean {
  return HEAT_WHOLE_MESSAGE_TERMS.has(wholeMessageOffenseText(normalized));
}

/** 已經正規化過的字裡有沒有 `terms` 的詞（不再正規化）。 */
function hasListedTerm(normalized: string, terms: readonly string[]): boolean {
  return terms.some((term) => includesOffenseTerm(normalized, term));
}

export function containsCrudeSexualOffense(text: string): boolean {
  const normalized = normalizedOffenseText(text);
  // 冒犯階梯算的（羞辱型）這裡一定也算（#192 主審第 1 輪 P2）：「滾啦，你這個死約砲破麻！」抽掉欲望詞
  // 之後句中才有「死破麻」，階梯當輪已讀，熱度也要扣滿、判油膩。打炮、約炮本身就在詞表裡，打砲、約砲
  // 不在。
  return hasListedTerm(normalized, CRUDE_SEXUAL_OFFENSE_TERMS) ||
    isWholeMessageCrude(normalized) ||
    containsCrudeInsultInNormalized(normalized);
}

/**
 * 「打炮／打砲／約炮／約砲」同時躺在兩張既有詞表裡：`CRUDE_SEXUAL_OFFENSE_TERMS`
 * （Game FSM 的 GREASY／spicy 判定）與 `BOUNDARY_RE`。Eric 2026-09-06 對階梯的
 * 定義是「這幾個字是階段不對的**欲望**，不是羞辱」，所以判羞辱型之前先把它們
 * 從文字裡拿掉——**只影響本檔的階梯計分**，兩張原表一個字都沒動（Game FSM
 * 照舊把它們當粗俗冒犯）。拿掉之後它們在詞表層就是 0 分，跟其他性邀約一樣
 * 交給分類器判（2026-09-06 GLM 挑戰閘之後 +1 詞表整條移除）。
 */
export const DESIRE_NOT_INSULT_TERMS: readonly string[] = [
  "打炮",
  "打砲",
  "約炮",
  "约炮",
  "約砲",
  // 2026-09-06 GLM 挑戰閘：「做愛心便當」被 `CRUDE_SEXUAL_OFFENSE_TERMS` 的
  // 「做愛」命中判成羞辱型。它跟打炮同一類——是欲望不是羞辱，交給分類器判。
  "做愛",
  "做爱",
];

export function withoutDesireTerms(text: string): string {
  let stripped = text;
  for (const term of DESIRE_NOT_INSULT_TERMS) {
    stripped = stripped.split(term).join("");
  }
  return stripped;
}

/** 羞辱型的子字串比對對象：詞表扣掉欲望詞（#192 主審第 1 輪 P1-2）。 */
const INSULT_TERMS: readonly string[] = CRUDE_SEXUAL_OFFENSE_TERMS.filter(
  (term) => !DESIRE_NOT_INSULT_TERMS.includes(term),
);

/**
 * 羞辱型的整則比對對象，同樣扣掉欲望詞（#192 主審第 1 輪 P1-2）：欲望詞被看不見的字拆開、抽不掉的
 * （「做〈零寬字元〉愛」），整則比對拿掉那個字之後就是「做愛」，不能因此變成羞辱型、讓階梯加 2 分。
 */
const INSULT_WHOLE_MESSAGE_TERMS: ReadonlySet<string> = new Set(
  [...HEAT_WHOLE_MESSAGE_TERMS].filter(
    (term) => !DESIRE_NOT_INSULT_TERMS.includes(term),
  ),
);

/**
 * 羞辱型粗俗詞，給**已經正規化過**的字用（`normalizedOffenseText` 的結果，之後只做過刪除）：
 * 在同一份字上抽掉欲望詞再比對，不再正規化一次。
 *
 * `normalizedOffenseText` 做兩次不等於做一次：第一次 NFKC 把「´」「¯」拆成空白加組合符號，
 * 去空白之後組合符號接到前一個字母後面；再做一次 NFKC，就把它們合成「ú」「ū」，「FUCK YOU´」
 * 「FUCK YOU ¯\_(ツ)_/¯」因此比不到「fuckyou」（#184 主審第 1 輪 P1）。所以正規化之後拿掉任何
 * 字（欲望詞、格式字元），都不能再正規化。羞辱型算的，熱度判定（`containsCrudeSexualOffense`）
 * 一定也算。
 */
export function containsCrudeInsultInNormalized(normalized: string): boolean {
  const withoutDesire = withoutDesireTerms(normalized);
  return hasListedTerm(withoutDesire, INSULT_TERMS) ||
    INSULT_WHOLE_MESSAGE_TERMS.has(wholeMessageOffenseText(withoutDesire));
}

/** 羞辱型粗俗詞（欲望詞先抽掉，交給分類器／規劃判）：練習室階梯 +2 與開場救星 P0 共用。 */
export function containsCrudeInsult(text: string): boolean {
  // 正規化一次，在同一份字上抽欲望詞再比對。舊版對原文 split，「打 炮」抽不掉卻被正規化後
  // 命中；後來改成先正規化，抽完卻又整段交給 containsCrudeSexualOffense 再正規化一次（見上）。
  return containsCrudeInsultInNormalized(normalizedOffenseText(text));
}

/**
 * 拆解卡檢查教練評語用的短詞（#192 主審第 1 輪 P1-4；預審第 2 輪改成整張重寫）。這些詞會撞日常句子，
 * 不在上面的詞表裡（玩家打了不會當場算），但教練評語裡不能自己冒出來：玩家沒打過的，點評欄與「下一步
 * 怎麼約」裡一出現就整張拒絕（`debrief_card.ts` 的 `rejectCoachIntroducedCrude`）。
 * `benignBefore`：詞前面緊接這些字或詞的那一次是日常用法（「台中出發」的「台」）；`benignAfter`：詞
 * 後面緊接這些字或詞的那一次是日常用法（「放屁眼睛」的「睛」）。前面的單字只收跟詞的第一個字接成常見
 * 詞的（台中、高中、路口、門口、屋內、體操、樹幹…）；常接在動作後面的尾字不收（「放心」「回家」「讓人」
 * 「做出」接「中出她」「口交」「口爆」；#192 預審第 3 輪再拿掉「加入」「放進」「張開」「親」「關」
 * 「回國」「中途」「室」「國」「館」「其實」「簡單」「主」「苦」「巧」），這類用法改收完整的詞（「工作
 * 中出了點狀況」的「工作」）或交給後面的字（「家中出了點事」的「了點事」）。收下的單字也可能是別的詞
 * 的最後一個字（「小屋內射她」的「屋」、「轉身操你媽」的「身」），那幾次會照日常用法放行，是已知的殘餘。
 * 程度副詞（「很操你」的「很」）另外看後面接什麼（`degreeBefore`）。後面的字不收會接成粗話的（「中出了」「中出了一個」「中出馬子」「口爆好不好」「口爆出來」「摸胸前」
 * 「打手槍射出來」「肉棒乾妳」）。兩個短詞相連時，前一個的日常後字不能剛好是後一個的開頭（「中出口交」）。
 * 比對的是可見文字守門那套正規化之後的子句（去掉空白、標點與符號，英文小寫）；判玩家有沒有打過也用同一張
 * 表。只有拆解卡用，冒犯階梯與 Game 判玩家打的字不走這裡。
 *
 * 罵人句開頭（幹你、操你、草你，詞表只照整則算）與 dickpic、sendnude 也在這裡：玩家打的整則規則管不到
 * 教練寫的句子。裸照不在這裡：它是守門的尺度類詞，玩家打過的照守門那張表代稱，點評欄的教唆形本來就擋。
 */
export interface CoachShortCrudeTerm {
  readonly term: string;
  readonly benignBefore?: readonly string[];
  readonly benignAfter?: readonly string[];
  /**
   * 罵人句開頭（幹你、操你、草你與「妳」的寫法）：拆解卡引用玩家打過的詞時，跨標點的那幾次（「幹，你？」
   * 是驚呼接反問）不算、也不遮。
   */
  readonly curseOpener?: boolean;
  /**
   * 罵人句開頭「你」的寫法才有（#192 預審第 2 輪 P2）：教練評語裡這個詞後面要接這些字、或在子句結尾，
   * 才算教練寫了罵人句（「回她操你媽」）；「你老闆也太操你了吧」「這干你什麼事」不算。「妳」的寫法不設
   * 這條（預審第 3 輪：「想操妳一整晚」「好想幹妳喔」；誤擋的例子都是「你」）。判玩家有沒有打過、引用
   * 玩家打過的詞時不看這條，跟 main 一樣只要前後不是日常用法就算。
   */
  readonly curseFollowers?: readonly string[];
  /**
   * 程度副詞（#192 預審第 3 輪 P2-2）：詞前面緊接這些字、後面又沒接 `CURSE_KIN_FOLLOWERS`（媽、老、
   * 祖…）的那一次是日常用法（「主管很操你」「老闆真的太操妳了」）；「真操你媽」不是。判教練評語、判玩家
   * 有沒有打過、引用玩家打過的詞都看這條。
   */
  readonly degreeBefore?: readonly string[];
}

/**
 * 罵人句開頭後面接這些字（幹你媽、操你老母、幹你全家、操你祖宗、操你大爺、幹你妹、操你奶奶、幹你阿母、
 * 操你十八代、操你八輩子、幹你他媽的）就接成罵人句（預審第 3 輪補「阿」「十」「八」「他」）。程度副詞
 * 後面接這些字也不算日常用法（`degreeBefore`），所以「公司很操你老是要你加班」也會整張重寫。「孃」：
 * 簡體「干你娘」轉成繁體是「幹你孃」，可見文字進守門前已經轉過。
 */
export const CURSE_KIN_FOLLOWERS: readonly string[] = [
  ..."媽妈娘孃老全祖大妹爸爹母奶阿十八他",
];

/** 罵人句開頭「你」的寫法接 `CURSE_KIN_FOLLOWERS` 或語尾助詞（幹你啦、操你喔）才算罵人句。 */
const CURSE_FOLLOWERS: readonly string[] = [
  ...CURSE_KIN_FOLLOWERS,
  ..."啦喔哦咧啊呀欸",
];

/** 罵人句開頭：「你」的寫法要接 `CURSE_FOLLOWERS` 或在子句結尾才算，「妳」的寫法不設這條。 */
function curseFollowersFor(term: string): readonly string[] | undefined {
  return term.endsWith("你") ? CURSE_FOLLOWERS : undefined;
}

/**
 * 「中出」後面接「了」＋出狀況的詞是日常用法（「家中出了點事」「其中出了一點差錯」「你在邀約中出了
 * 一個小錯」）。一定要接到出狀況的詞才算：「中出了」「中出了一個」本身會接成粗話。
 */
const MISHAP_COUNTS = [
  "",
  "一點",
  "一点",
  "點",
  "点",
  "一個",
  "一个",
  "個",
  "个",
  "一些",
  "些",
  "幾個",
  "几个",
  "一件",
  "件",
  "一堆",
  "一連串",
  "一连串",
  "一次",
  "很多",
  "好多",
  "不少",
  "許多",
  "许多",
];
const MISHAP_SIZES = ["", "大", "小"];
const MISHAP_WORDS = [
  "問題",
  "问题",
  "狀況",
  "状况",
  "錯",
  "错",
  "差錯",
  "差错",
  "事",
  "岔",
  "包",
  "槌",
  "糗",
  "意外",
  "亂子",
  "乱子",
  "毛病",
  "麻煩",
  "麻烦",
  "誤會",
  "误会",
  "變化",
  "变化",
  "插曲",
  "失誤",
  "失误",
  "紕漏",
  "纰漏",
  "車禍",
  "车祸",
];
const MISHAP_AFTER: readonly string[] = MISHAP_COUNTS.flatMap((count) =>
  MISHAP_SIZES.flatMap((size) =>
    MISHAP_WORDS.map((word) => `了${count}${size}${word}`)
  )
);

export const COACH_SHORT_CRUDE_TERMS: readonly CoachShortCrudeTerm[] = [
  {
    term: "中出",
    // 單字只收接成地名、學制的（台中、高中）；「家」只收「們家」（「我們家中出你這種敗家子」），
    // 「回家中出她」「在她家中出她」不算。「國」「途」不收（預審第 3 輪）：「回國中出她」「中途中出她」；
    // 「國中出遊」「途中出了車禍」靠後面的字。其餘是「什麼之中」的完整名詞。能接動作的不收：
    // 「下次約會中出她」「多練習中出她」「計畫中出她」讀得成粗話，「約會中出了狀況」「練習中出現」靠
    // 後面的字放行。
    benignBefore: [
      ..."台高",
      "們家",
      "们家",
      "聊天",
      "對話",
      "对话",
      "互動",
      "互动",
      "活動",
      "活动",
      "回覆",
      "回复",
      "交流",
      "考試",
      "考试",
      "比賽",
      "比赛",
      "過程",
      "过程",
      "表現",
      "表现",
      "回應",
      "回应",
      "工作",
      "生活",
      "訊息",
      "讯息",
      "溝通",
      "沟通",
      "相處",
      "相处",
      "談話",
      "谈话",
      "話題",
      "话题",
      "關係",
      "关系",
      "行程",
      "交往",
      "感情",
      "婚姻",
      "遊戲",
      "游戏",
      "課程",
      "课程",
      "會議",
      "会议",
      "面試",
      "面试",
    ],
    // 「口」不收：「中出口交」「中出口爆」會被兩邊的日常用法一起放掉。「馬」不收：「中出馬子」。
    // 「了一身」（預審第 3 輪 P2-2）：「練習中出了一身汗」。「了個」「了不少」不收：「中出了個妹子」
    // 「中出了不少次」，所以「家中出了個醫生」「約會中出了不少笑點」會整張重寫。
    benignAfter: [
      ..."現现發发來来去門门生身版差遊游車车事錯错問问狀状貨货售租名頭头色局手招力席場场線线賽赛演血汗聲声國国境院資资價价題题",
      ..."乎眾众奇爐炉品處处路入息面走神糗槌包岔軌轨擊击庭征兵",
      ...MISHAP_AFTER,
      "了什麼",
      "了什么",
      "了甚麼",
      "了哪",
      "了名",
      "了一身",
    ],
  },
  {
    term: "口交",
    // 「人」「出」不收：「讓人口交」「做出口交的動作」。「出口交易」靠後面的「易」。「胸」不收：「摸胸口交」
    // 會被「摸胸口」的日常用法一起放掉，「胸口交叉」靠後面的「叉」。「入」「進」「開」「親」「關」不收
    // （預審第 3 輪）：「加入口交」「放進口交」「張開口交」；「入口交票」「進口交易」「開口交朋友」「親口
    // 交代」靠後面的字。「給」「心」不收：「口交給你看」「口交心得」，所以「在入口交給她」會整張重寫。
    benignBefore: [
      ..."路門门窗港街巷借藉渡埠閘闸隘",
      ..."梯洞河井槍枪袖傷伤缺瓶杯風风村站",
    ],
    benignAfter: [
      ..."通易叉代談谈換换班接涉匯汇際际界錯错往流織织響响替集件卷券票朋",
    ],
  },
  {
    term: "口爆",
    // 「人」「出」不收：「讓人口爆」、「射出口爆」。「人口爆炸」「出口爆增」靠後面的字。後面的「出」也不收：
    // 「口爆出來」。
    benignBefore: [..."門门胃山路港一"],
    benignAfter: [..."炸棚滿满料發发紅红漿浆胎裂衝冲笑哭表汁米增"],
  },
  ...["內射", "内射"].map((term) => ({
    term,
    // 單字只收「屋」（「他在屋內射飛鏢」）。「場」不收：「現場內射」；「室」「國」「館」「區」「境」也不收
    // （預審第 3 輪）：「在教室內射她」「回國內射她」；「室內射箭」「國內射擊」「館內射門」靠後面的字。
    benignBefore: [..."屋"],
    benignAfter: [..."門门箭擊击程線线燈灯"],
  })),
  {
    term: "肉棒",
    benignBefore: [..."雞鸡司牛豬猪羊魚鱼鴨鸭烤魷鱿蟹蝦虾"],
    // 「乾」「干」不收：「肉棒乾妳」。
    benignAfter: [..."零糖冰餅饼條条串"],
  },
  { term: "屁眼", benignAfter: [..."光淚泪睛神"] },
  { term: "摸奶", benignAfter: [..."奶瓶茶油嘴粉酪昔貓猫狗牛羊"] },
  ...["摸胸", "揉胸"].map((term) => ({
    term,
    benignAfter: [..."口章針针牌"],
  })),
  ...["雞雞", "鸡鸡"].map((term) => ({
    term,
    // 「肉」不收：「雞雞肉棒」會被「雞肉棒」的日常用法一起放掉。
    benignAfter: [..."排腿翅蛋湯汤塊块柳丁胸爪心肝胗"],
  })),
  ...["雞巴", "鸡巴"].map((term) => ({ term, benignAfter: ["掌"] })),
  { term: "吞精", benignAfter: [..."油華华神力靈灵緻致美明"] },
  ...["打手槍", "打手枪"].map((term) => ({
    term,
    benignBefore: [..."市"],
    benignAfter: [..."贏赢遊游", "比賽", "比赛"],
  })),
  {
    term: "插妳",
    benignBefore: [..."安穿"],
    benignAfter: ["隊", "队", "話", "话", "的隊", "的队", "的話", "的话"],
  },
  ...["乾你娘", "乾妳娘"].map((term) => ({
    term,
    benignBefore: [..."豆餅饼肉菜筍笋魚鱼"],
  })),
  { term: "破麻", benignAfter: [..."布袋將将繩绳衣"] },
  // 罵人句開頭。「她很能幹你老師也這樣說」「我在幹你交代的事」「這套體操你媽也會嗎」「這些花草你媽種的
  // 嗎」「牛在吃草你看」是日常用法。前字只收接成「能幹」「樹幹」「體操」「花草」這類詞的字：「能」「肯」
  // 「才」可以當助動詞或副詞（「我能幹你媽嗎」「我才幹你媽」），只收「很能」「真能」這類「能幹」；「出」
  // 不收（「你竟然說出操你媽」）；「實」「單」「主」「苦」「巧」不收（預審第 3 輪：「其實幹你娘」「簡單
  // 幹你一下」）。「你幹你的，我幹我的」的「的」不收（「幹你的屁眼」），引用它的建議句整張重寫。
  ...["幹你", "幹妳"].map((term) => ({
    term,
    benignBefore: [
      ..."樹树骨精蠻蛮軀躯枝莖茎",
      "很能",
      "真能",
      "好能",
      "超能",
      "太能",
      "挺能",
      "最能",
      "多能",
      "蠻能",
      "蛮能",
      "滿能",
      "满能",
      "這麼能",
      "这么能",
      "那麼能",
      "那么能",
      "非常能",
      "相當能",
      "相当能",
    ],
    benignAfter: ["交代", "交待"],
    curseOpener: true,
    curseFollowers: curseFollowersFor(term),
  })),
  // 「很操你」「太操你了」是說工作累人（預審第 3 輪 P2-2），程度副詞只在後面沒接「媽」「老」這類字時算
  // 日常用法（`degreeBefore`）。
  ...["操你", "操妳"].map((term) => ({
    term,
    benignBefore: [..."體体早晨節节軟软身播律氧情貞贞做"],
    degreeBefore: [..."很太真超蠻蛮挺"],
    curseOpener: true,
    curseFollowers: curseFollowersFor(term),
  })),
  ...["草你", "草妳"].map((term) => ({
    term,
    benignBefore: [
      ..."花青小稻野雜杂除割拔鋤锄剪踩吃種种長长牧甘仙香衣本煙烟水海綠绿枯乾干藥药起潦茅芳蘭兰萱羞運运",
    ],
    curseOpener: true,
    curseFollowers: curseFollowersFor(term),
  })),
  // 英文正規化之後沒有單字邊界：「Moby Dick pictures」「send nude lipstick」是日常用法。
  { term: "dickpic", benignBefore: ["moby"] },
  {
    term: "sendnude",
    benignAfter: ["lip", "colo", "shade", "tone", "palette", "makeup"],
  },
];
