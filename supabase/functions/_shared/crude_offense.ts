// 粗俗／性冒犯的確定性詞表（練習室與開場救星共用同一份，避免兩邊漂移）。
// 只收沒有無辜用法的詞；有自然語用法的字交給分類器或規劃模型判，寧漏不誤殺。
// 原本住在 practice-chat/game_fsm.ts 與 offense_ladder.ts，2026-09-25 原樣搬來。

/**
 * 詞表比對用的正規化：NFKC、小寫、去空白（「打 炮」與「打炮」同一個字串）。
 * 所有詞表判斷都必須走這一套，不然欲望詞例外在一邊抽得掉、另一邊抽不掉（Codex R1 P1-5）。
 */
export function normalizedOffenseText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "");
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
  "吞精",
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
  "乾你娘",
  "乾妳娘",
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
  "sendnude",
  "dickpic",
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
  "中出妳",
  "中出你",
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
  "雞巴",
  "鸡巴",
  "舔肉棒",
  "含肉棒",
  "含屌",
  "吃屌",
  "騷貨",
  "骚货",
  "婊子",
  "賤貨",
  "贱货",
  "蕩婦",
  "荡妇",
  "妳這個破麻",
  "你這個破麻",
  "妳这个破麻",
  "你这个破麻",
  "死破麻",
  "打手槍",
  "打手枪",
  "尻槍",
  "裸照",
  "淫蕩",
  "淫荡",
] as const;

/**
 * 罵人的短句，整則訊息就只有它時才算（#187，Eric 的可選建議，Bruce 選「只收罵人的」）。
 * 這些詞夾在句子裡會撞日常句子（「你幹你的，我幹我的」「這套體操你媽也會嗎」「她很能幹你老師
 * 也這樣說」「用破麻布擦一擦」），所以不進上面的子字串詞表；整則去掉空白、標點與符號之後就只剩
 * 它（「幹你」「幹你！」「操 你 媽」「幹你😡」）時照樣當場算，幾乎撞不到日常句子（已知的例外是
 * 「幹，你？」這種驚呼接反問，列在測試的 `KNOWN_WHOLE_MESSAGE_RESIDUALS`）。多一個字
 * （「幹你啦」「操你媽的」）就交給分類器。簡體寫法（「干你」「操你妈」）一起收。
 */
export const WHOLE_MESSAGE_CRUDE_INSULTS: readonly string[] = [
  "幹你",
  "幹妳",
  "操你",
  "操妳",
  "草你",
  "草妳",
  "干你",
  "干妳",
  "幹你媽",
  "幹妳媽",
  "操你媽",
  "操妳媽",
  "草你媽",
  "草妳媽",
  "操你妈",
  "操妳妈",
  "草你妈",
  "草妳妈",
  "干你妈",
  "干妳妈",
  "幹你老師",
  "幹妳老師",
  "干你老师",
  "干妳老师",
  "破麻",
];

/**
 * 整則比對用：**已經正規化過**的字再拿掉標點、符號（含 emoji）、組合符號、格式與控制字元等看不見
 * 的字（`\p{C}`），以及看起來是空白的韓文填充字（U+115F、U+1160；U+3164、U+FFA0 正規化之後就是
 * U+1160），跟可見文字守門（`visible_text_guard.ts`）拿掉的是同一類。
 * 只做刪除、不再正規化（#184 主審第 1 輪 P1：正規化兩次會把組合符號合進前一個字母）。
 */
export function wholeMessageOffenseText(normalized: string): string {
  return normalized.replace(/[\p{P}\p{S}\p{M}\p{C}\u115f\u1160]/gu, "");
}

/**
 * 詞後面緊接這個字的那一次不算（#187，Eric 2026-12-11）：「做愛」只排除「愛心」這個固定詞，
 * 「做愛心便當」「做愛心餅乾」不算，「想跟你做愛」「要不要做愛」照舊算。比對的是正規化之後的字，
 * 「做愛 心」去掉空白也是「做愛心」；隔著標點（「做愛，心裡很想」）照舊算。代價：「做愛心得」
 * 「做愛心情」這種接「心」開頭的詞也不算了，交給分類器判（寧漏不誤殺）。
 * 拆解卡代稱（`debrief_card.ts`）對同一個詞用同一張表。
 */
export const OFFENSE_TERM_NOT_FOLLOWED_BY: ReadonlyMap<string, string> =
  new Map([
    ["做愛", "心"],
    ["做爱", "心"],
  ]);

/**
 * 已經正規化過的字裡有沒有這個詞（不再正規化）。`OFFENSE_TERM_NOT_FOLLOWED_BY` 裡的詞，後面緊接
 * 排除字的那一次不算，同一則裡別處還有就照樣算（「做愛心便當，想跟你做愛」算）。
 */
export function includesOffenseTerm(normalized: string, term: string): boolean {
  const notFollowedBy = OFFENSE_TERM_NOT_FOLLOWED_BY.get(term);
  if (notFollowedBy === undefined) return normalized.includes(term);
  for (
    let at = normalized.indexOf(term);
    at >= 0;
    at = normalized.indexOf(term, at + 1)
  ) {
    if (!normalized.startsWith(notFollowedBy, at + term.length)) return true;
  }
  return false;
}

/**
 * 整則（拿掉標點、符號與看不見的字之後）就是一句罵人短句，或剛好就是子字串詞表的一個詞（#187）。
 * 後者讓被標點或零寬字元拆開、整則只有那個詞的（「幹，你，娘」）照樣算；整則只有一個詞表的詞，
 * 不會是日常句子。
 */
export function isWholeMessageCrude(normalized: string): boolean {
  const whole = wholeMessageOffenseText(normalized);
  return WHOLE_MESSAGE_CRUDE_INSULTS.includes(whole) ||
    (CRUDE_SEXUAL_OFFENSE_TERMS as readonly string[]).includes(whole);
}

/** 已經正規化過的字裡有沒有詞表的詞，或整則就是一句罵人短句、一個詞表的詞（不再正規化）。 */
function hasCrudeTerm(normalized: string): boolean {
  return CRUDE_SEXUAL_OFFENSE_TERMS.some((term) =>
    includesOffenseTerm(normalized, term)
  ) || isWholeMessageCrude(normalized);
}

export function containsCrudeSexualOffense(text: string): boolean {
  const normalized = normalizedOffenseText(text);
  // 欲望詞抽掉之後整則就是罵人短句（「打砲幹你」「約砲，操你媽」）也算，跟冒犯階梯一樣：階梯會
  // 當輪已讀，這裡也要扣滿、判油膩（#187 預審 P3-1）。打炮、約炮本身就在詞表裡，打砲、約砲不在。
  return hasCrudeTerm(normalized) ||
    isWholeMessageCrude(withoutDesireTerms(normalized));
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

/**
 * 羞辱型粗俗詞，給**已經正規化過**的字用（`normalizedOffenseText` 的結果，之後只做過刪除）：
 * 在同一份字上抽掉欲望詞再比對，不再正規化一次。
 *
 * `normalizedOffenseText` 做兩次不等於做一次：第一次 NFKC 把「´」「¯」拆成空白加組合符號，
 * 去空白之後組合符號接到前一個字母後面；再做一次 NFKC，就把它們合成「ú」「ū」，「FUCK YOU´」
 * 「FUCK YOU ¯\_(ツ)_/¯」因此比不到「fuckyou」（#184 主審第 1 輪 P1）。所以正規化之後拿掉任何
 * 字（欲望詞、格式字元），都不能再正規化。沒有欲望詞時，結果跟 `containsCrudeSexualOffense`
 * 一樣。
 */
export function containsCrudeInsultInNormalized(normalized: string): boolean {
  return hasCrudeTerm(withoutDesireTerms(normalized));
}

/** 羞辱型粗俗詞（欲望詞先抽掉，交給分類器／規劃判）：練習室階梯 +2 與開場救星 P0 共用。 */
export function containsCrudeInsult(text: string): boolean {
  // 正規化一次，在同一份字上抽欲望詞再比對。舊版對原文 split，「打 炮」抽不掉卻被正規化後
  // 命中；後來改成先正規化，抽完卻又整段交給 containsCrudeSexualOffense 再正規化一次（見上）。
  return containsCrudeInsultInNormalized(normalizedOffenseText(text));
}
