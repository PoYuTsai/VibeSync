// 回覆卡的走向（開關 ANALYZE_GUIDE_V3_DIRECTIONS；Bruce 2026-11-09 交來的統整報告
// 〈對話分析回覆卡統整報告〉第 6 節，規格 docs/plans/2026-11-09-reply-card-directions-spec.md）。
//
// 一組卡長得差不多，是因為程式交給每張卡的工作單幾乎一樣。這裡替接住卡（整組共鳴時是
// 共鳴卡）多交代「接住之後往哪聊」：同一個他，這次可以怎麼聊；不換人設、不加技巧。
// 走向只看這次有沒有素材才排，不抽籤；不夠分就從最後面的接住卡拿掉，最少留 3 張。
// 推進、收、帶張力、她開心分享的那張共鳴、甜話短回那張都有自己的方向，不動。
// 條件全部用讀局面現有的標記判斷，讀局面不加欄位。
//
// 2026-11-09 付費比較（dir-r1）後兩處跟報告預設不同（Eric「改完就跑」）：
// - 第一張接住維持現況的寫法、不給走向。報告排「說他的」是因為它最接近今天的接住、第一張
//  （App 的 AI 推薦）變動最小；實測她問他時「說他的」常只講感受不回答（15/36 沒接住），
//   第一張沒接住 8/63 → 14/63。A5 接住本來就是往上加他的反應或看法，所以先後裡不再排說他的。
// - 她直接問他時不排「兩個人」：實測 16 張 9 張沒接住、6 張寫成約她，全在她問他的題目。
// 第二次付費比較（dir-r2）後再調一處，只在她問他問題時（讀局面判她直接問他，或她最想聽他回的
// 那句標成問他）：「問下去」先回答她問的再反問（逐張讀：沒接住的 6 張有 3 張是沒答就反問）；
// 不排「停在這」（她問他意見時跟第一張幾乎一樣，盲選 12 組有 5 組），寧可少一張。
// 2026-11-10 拿掉共鳴的「顧一下她」：#120 盲選第 10 組（她被主管罵）Bruce 選現況，回 10A，
// 說那張關心不好（寫成叫她吃東西、洗澡、問晚上吃什麼）。共鳴照報告剩下的先後排：站她那邊、
// 陪著她、停在這；深夜只剩陪著她，不夠分照常從後面拿掉、最少 3 張。
// 同一天 Bruce 看過新的第 10 組再回（#120）：替她出氣跟陪著她都在認同、安慰她，往下聊的方向
// 差不多，建議其中一張換成能讓她繼續說的（Eric「照預設」）。第二張改成「讓她繼續說」，可以問一句；
// 她在問他、踩煞車、大笑收尾、在退或紅燈時不問，那張照舊是陪著她。深夜照舊只排陪著她。

import type { ReadTags, TwoStageTags } from "./read_tags.ts";
import {
  type AnswerLine,
  assignAnswers,
  type CardDirection,
  type CardSpec,
  herAskedHimDirectly,
  type PushAction,
} from "./rules.ts";

/// 第二版才有的方向（開關 ANALYZE_GUIDE_V3_DIRECTIONS_V2）。Bruce 2026-11-12 第 5 輪改成五種接法後，這 9 個的方向句、名字與道理
/// 先留在這裡、不排（工程說明第 4.6 節；原本的條件與先後在 git b120a55d），第 6 輪看完再決定刪不刪。
export type DirectionV2 = Extract<
  CardDirection,
  | "看見她"
  | "接住好感"
  | "露立場"
  | "猜她"
  | "半段故事"
  | "說真偏好"
  | "講標準"
  | "順著玩"
  | "講真看法"
>;

/// 第二版的接法（Bruce 2026-11-12 第 5 輪第 14 題 A；白話規格第 2.6 節、工程說明第 4.6 節）：一組卡的差異來自他當下可以
/// 怎麼接，不是每張指定一種技巧。第二張起的接住卡從這幾種排，一組裡同一種最多一張。
/// 2026-11-13 Bruce 看完打勾表後回第 1 題 A（白話規格第 2.8 節、工程說明第 4.8 節）：每組先出正常接話的卡，帶技巧的整組最多一張、
/// 有時機才出。一般的回法是自然接話、順著反應（這次新加）、她講到他時的輕鬆自信；帶技巧的是幽默調皮（她先開玩笑）與分享感受
///（她先示好）。輕微推進不再排（推進只在她給了機會時由推進那張出），句子與名字留著給舊紀錄。
export type Way = Extract<
  CardDirection,
  "自然接話" | "輕鬆自信" | "幽默調皮" | "分享感受" | "輕微推進" | "順著反應"
>;

export const WAYS: readonly Way[] = [
  "自然接話",
  "輕鬆自信",
  "幽默調皮",
  "分享感受",
  "輕微推進",
  "順著反應",
];

export function isWay(direction: CardDirection | undefined): direction is Way {
  return direction !== undefined &&
    (WAYS as readonly string[]).includes(direction);
}

/// 今天的走向寫卡看到的「接下來」。只講形狀、不放例句（例句會被照抄）。接另一則的句子要引她的
/// 原句，由規格行組（two_stage_prompts.ts directionPart）。
const LEGACY_DIRECTION_TEXT: Readonly<
  Record<Exclude<CardDirection, "接另一則" | DirectionV2 | Way>, string>
> = {
  說他的: "說他自己對這件事的感受或看法（照「他的事怎麼寫」），說完就停",
  問下去:
    "先給一句他的反應，再順著她這則問一個她一句就能回的小問題，問的是她話裡提到的東西",
  兩個人: "把他跟她放進同一個輕鬆或好笑的畫面；不約時間，也不說要替她做什麼",
  停在這: "短短一兩句就好，不另外開新的話題",
  站她那邊: "站她那邊，替她說出不公平的地方，可以誇張一點",
  讓她繼續說:
    "接住她之後問一句，讓她想說就能接著說：問她發生什麼事，或讓她選要他陪著罵還是聽她說；不給建議",
  陪著她: "接住她現在的感受，陪著就好，不問經過、不給建議",
};

/// 第二版的「接下來」（Bruce 2026-11-11 在 PR #121 的裁決：照〈極致自然整合版 v2〉最自然的方式寫成真實反應；11/12 再加
/// 前輩姿態：看見她、接住好感、講標準、順著玩四句微調；第 4 輪盲選後看見她改成「像朋友真心覺得」、接住好感改成「自然接住」）。
/// 只講要表達什麼，不講要換到她什麼反應；「推一下」「讓她投入」這類目的語只出現在說明步驟的道理裡。
/// 合不合玩笑、示好時保留、順口說她對到、承認一半再反轉，方向卡不做。
export const DIRECTION_TEXT_V2: Readonly<Record<DirectionV2, string>> = {
  看見她:
    "接住她剛講的那件事，一句說出他真的欣賞的那一點，像朋友真心覺得，不用評語口氣；說完就成立，不追問更多、不加但書、不打分數，也不拿來換她多說",
  接住好感:
    "自然接住她的好感，像他本來就這樣覺得，說一個你們為什麼聊得來的具體理由；不受寵若驚、不把她架高、不保留、不吊著、不打分數、不說她還缺什麼",
  露立場:
    "對她說的這件事照實講他自己的喜好或受不了的地方，不同就自然說不同；只說自己的，不扣到你們合不合、不評她的喜好，也不為了不同而唱反調",
  猜她:
    "從她這則講的事，說出他對她自然浮現的一個有趣或好的印象，用陳述句、不加問號；不故意猜錯、不猜她不會或做不到、不為了讓她解釋而猜",
  半段故事:
    "用他說過的另一件相關經驗講一兩句（不是第一張用的那件），自然地只講到一角、不講完，不加問號；不解釋、不總結、不炫耀",
  說真偏好:
    "照實說一兩個他真的喜歡的特質，具體、有個性；只說自己喜歡什麼，不說她符不符合，不列條件、不應徵",
  講標準:
    "先答她問的，答得乾脆從容，再照實帶一句他自己在意的是什麼；不解釋、不證明自己，也不拿這個標準考她",
  順著玩:
    "順著她的玩笑或試探輕鬆接一句，像真的覺得好玩；她給他一個角色或標籤時，可以大方接下來玩；不解釋、不澄清、不說破她，也不跟她比輸贏",
  講真看法:
    "對她這個看法講他真的不同的版本和一個理由，不改口迎合，也不硬要說服她；語氣可以帶一點玩笑",
};

/// 五種接法寫卡看到的「接下來」（Bruce 第 4.6 節：只講回應方向，不講技巧名稱、不放例句）。照白話規格第 2.6 節的意思寫；
/// 前面可以接「先回答她問的，再」（她問他問題時）。
export const WAY_TEXT: Readonly<Record<Way, string>> = {
  // 11/13：原本寫「可以問一個她一句就能回的小問題」，容易寫成為問而問、硬塞二選一（第 4 輪點名）。改成有想知道的才問。
  // 同一天試過把要問什麼講清楚（「想問就問一句她還沒講到的，或她自己是不是也這樣」），開發自查（v2-r6-dev）同一批題目 9 對裡
  // 6 對變長（「鍵盤後來還能用嗎？」變成前面多兩句的 29 個字），問句也沒有比較好（「你是不是每天都會去看它一下？」），所以還原。
  自然接話:
    "順著她提到的東西自然聊下去，有真的想知道的才問一句；不加梗、不繞彎",
  // 11/13 開發組：原本寫「就大方接受」，寫出來會把接受說出口（「這點我就收著了」「我接受這個稱號」「很榮幸」），就是
  // Bruce 點名的「收下」那一類。改成講他怎麼回：當它是真的、順著說下去。
  // 驗收 a 組：「可以帶一點得意」寫出「你應該要感到榮幸一下」，拿掉；口氣改叫理所當然（Bruce 的例子是「當然加分」那種）。
  // a 組重跑：她誇他時「當它是真的、順著說下去」寫出「雞翅這種東西我很穩的」，是單獨說自己厲害。照 Bruce 11/13 確認的界線
  //（把她也誇進去可以，單獨宣告自己厲害不行；他寫的自然版是對那件事有把握，例如那家店本來就不會踩雷）分開寫。
  輕鬆自信:
    "用輕鬆、理所當然的口氣回，不急著證明或解釋自己。她誇他時，講那件事本來就會成、對那件事有把握，或把她一起誇進去，不單獨說自己厲害；她虧他、問他或給他標籤時，當它是真的、順著說下去",
  // 11/13 第 7 題 A：第二版不另外出帶張力那張；A5 帶張力底下的玩笑界線搬到寫卡的姿態段（two_stage_prompts.ts）。
  // 驗收 a 組：只寫「小小調侃一句」，七張裡兩張又是另外編一筆交易的玩笑（「收學費」「付你場地費」），就是 Bruce 第 4、5 輪
  // 點名的「收導遊費」「收介紹費」「拉麵顧問」那一類。把這種接法說清楚：笑點從她講的事來。
  // 驗收 b 組：3 張都沒勾（2 張尷尬）。一張是她沒在開玩笑也排（搭錯車：「這班車很有想法」），一張是她開玩笑、卡片卻反過來
  // 虧她別有用意（「你都特地翻出來看這麼仔細了」）；同一組被勾的玩笑（第一張自己寫出來的「對啊 偷偷學了十年 準備出道了」）是
  // 順著她的說法玩。所以只在她先開玩笑時排（allowedV2），句子改成順著她的玩笑接；沒有自然的玩笑就照常回，不硬開。
  幽默調皮:
    "順著她的玩笑接一句：小小虧回去，或把她的說法誇張一下，笑點到了就停；用她講的事，不另外編角色或情境。想不到自然的玩笑就照常回",
  // a 組重跑：「一兩句就好」會寫成兩三個短句黏在一起（40 個字）；自然版都是一句。
  分享感受: "說他聽到她這句的真實感受，一句就好；不評論她、不分析她的心情",
  輕微推進: "輕輕帶一點好感或下次的可能，不強迫、不約時間；她不接也不尷尬",
  // 11/13 第 1 題 A 的「順著事情反應」。驗收 b 組的分享感受 7 張：講事情本身的 2 張都勾（「哈哈哈 聽起來有點慘 不過也算是
  // 意外的小旅行」），講「聽到她這句話」的 5 張裡 3 張尷尬（「聽你這樣說我蠻開心的」）。一般的回法另外開這一種，反應的對象
  // 是那件事；分享感受留給她先示好、又問了他的時候（allowedV2）。開發自查（v2-r6-dev）原本寫「反應或看法」，6 張裡有幾張
  // 寫成評語或正面總結（「這媽媽當得很稱職欸」「這個分數也夠你放心收工了」），拿掉「或看法」。
  順著反應: "挑她話裡的一個點，說他對那件事的反應，一句就好",
};

/// 輕微推進只排輕的時候（第 1 層，或她對自己的投入不好意思 B46「不趁機推進」）：Bruce 第 4.6 節「第 1 層只排『下次再聊』這種輕的」。
export const WAY_LIGHT_PUSH_TEXT =
  "輕輕帶一句之後還想再聊的意思就好；不說好感、不約時間";

/// 第二版的「兩個人」（Bruce 2026-11-13 對齊題第 6 題第 5 條：只有她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句
/// 帶過，不憑空造場景）。程式看不出她的話裡有沒有這種事，所以沒有時就照自然接話寫；後半句照今天的。今天的走向照舊用
/// LEGACY_DIRECTION_TEXT 那一句。
export const TWO_PEOPLE_GROUNDED_TEXT =
  "她的話裡本來就有可以一起做的事，才輕輕連到「我們」，一句帶過；沒有就自然接她的話，不憑空造場景。不約時間，也不說要替她做什麼";

/// 第二版的「讓她繼續說」。今天那一句寫「問她發生什麼事，或讓她選要他陪著罵還是聽她說」：她已經把事情講完時只剩二選一
/// 可以寫，驗收 b 組那張就寫成「想先罵一下 還是想聽你講？」（Bruce 標尷尬；也是他第 4 輪點名的硬塞二選一）。第二版改成問她
/// 還沒講到的部分；今天的走向照舊用 LEGACY_DIRECTION_TEXT 那一句。
export const KEEP_TALKING_V2_TEXT =
  "接住她之後問一句她還沒講到的部分，讓她想說就能接著說；不給建議";

/// 她問他問題時，五種接法都先答（跟今天的「問下去」先答再問同一個理由；白話規格第 2.6 節：問具體的事先給答案）。
export const WAY_ANSWER_FIRST_PREFIX = "先回答她問的，再";

/// 寫卡看到的「接下來」（今天的走向與第二版合在一起查；第二版的只有第二版會排）。
export const DIRECTION_TEXT: Readonly<
  Record<Exclude<CardDirection, "接另一則">, string>
> = { ...LEGACY_DIRECTION_TEXT, ...DIRECTION_TEXT_V2, ...WAY_TEXT };

/// 她問他問題時的「問下去」：先答再問（dir-r2：沒答就反問，例如她問店在哪，卡片反問她想吃什麼）。
export const DIRECTION_TEXT_ANSWER_FIRST =
  "先回答她問的，再順著她這則問一個她一句就能回的小問題，問的是她話裡提到的東西";

/// 一張有走向的卡寫卡看到的「接下來」（接另一則要引她的原句，由 two_stage_prompts.ts directionParts 組，這裡回 null）。
/// 今天的走向：先答再問的問下去換成 DIRECTION_TEXT_ANSWER_FIRST，其他照 DIRECTION_TEXT。五種接法：輕的輕微推進換成
/// WAY_LIGHT_PUSH_TEXT，她問他問題時前面接 WAY_ANSWER_FIRST_PREFIX。第二版排到的兩個人換成 TWO_PEOPLE_GROUNDED_TEXT、
/// 讓她繼續說換成 KEEP_TALKING_V2_TEXT。
export function directionText(
  spec: Pick<
    CardSpec,
    | "direction"
    | "directionAnswerFirst"
    | "directionLight"
    | "directionGrounded"
    | "directionRevised"
  >,
): string | null {
  const direction = spec.direction;
  if (!direction || direction === "接另一則") return null;
  if (direction === "兩個人" && spec.directionGrounded) {
    return TWO_PEOPLE_GROUNDED_TEXT;
  }
  if (direction === "讓她繼續說" && spec.directionRevised) {
    return KEEP_TALKING_V2_TEXT;
  }
  if (isWay(direction)) {
    const text = direction === "輕微推進" && spec.directionLight
      ? WAY_LIGHT_PUSH_TEXT
      : WAY_TEXT[direction];
    return spec.directionAnswerFirst
      ? `${WAY_ANSWER_FIRST_PREFIX}${text}`
      : text;
  }
  return spec.directionAnswerFirst
    ? DIRECTION_TEXT_ANSWER_FIRST
    : DIRECTION_TEXT[direction];
}

/// 接另一則的開頭，後面接引她的原句。
export const ANOTHER_LINE_PREFIX = "第二則接她的";

/// 走向不夠分、只剩 3 張還得重複時加在後面。
export const DIRECTION_REPEAT_NOTE = "落點要跟前面同走向的那張不同";

/// 說明步驟看到的白話說法（報告 6.2「用戶看得懂的說法」）。第二版的方向只有第二版會排，名字跟 DIRECTION_LABEL_V2 一樣。
export const DIRECTION_LABEL: Readonly<Record<CardDirection, string>> = {
  說他的: "說你的感受或看法",
  問下去: "順著她問",
  接另一則: "回她另一句",
  兩個人: "把你們放進同一個畫面",
  停在這: "短短接一下",
  站她那邊: "替她出氣",
  讓她繼續說: "讓她繼續說",
  陪著她: "陪著她",
  看見她: "說出欣賞她哪一點",
  接住好感: "接住好感",
  露立場: "說出好惡",
  猜她: "猜她一下",
  半段故事: "只露一角",
  說真偏好: "說你的偏好",
  講標準: "用你的標準回答",
  順著玩: "順著鬧回去",
  講真看法: "守住你的看法",
  // 五種接法照 Bruce 白話規格第 2.6 節的名字。
  自然接話: "自然接話",
  輕鬆自信: "輕鬆自信",
  幽默調皮: "幽默調皮",
  分享感受: "分享自己的感受",
  輕微推進: "輕微推進",
  順著反應: "順著事情反應",
};

/// 第二版開時說明步驟用的名字：「問下去」改名；「兩個人」跟著 11/13 的新寫法改（有契機才連到你們兩個，不是放進一個畫面）。
export const DIRECTION_LABEL_V2: Readonly<Record<CardDirection, string>> = {
  ...DIRECTION_LABEL,
  問下去: "順著她的故事問",
  兩個人: "輕輕帶到你們兩個",
};

/// 問句額度（報告 6.2）。第二版的新方向都不問（「說你的偏好」照說明書 A5 少用「你呢？」把球丟回去）；第二版的接法只有自然接話
/// 可以問一個（Bruce 的例句「有啊哈哈，所以你點的是哪碗？」）。
export const DIRECTION_QUESTIONS: Readonly<Record<CardDirection, 0 | 1>> = {
  自然接話: 1,
  輕鬆自信: 0,
  幽默調皮: 0,
  分享感受: 0,
  輕微推進: 0,
  順著反應: 0,
  說他的: 0,
  問下去: 1,
  接另一則: 1,
  兩個人: 0,
  停在這: 0,
  站她那邊: 0,
  讓她繼續說: 1,
  陪著她: 0,
  看見她: 0,
  接住好感: 0,
  露立場: 0,
  猜她: 0,
  半段故事: 0,
  說真偏好: 0,
  講標準: 0,
  順著玩: 0,
  講真看法: 0,
};

/// 規格標題多的那一句（報告 6.5 的 B2 臂，開關 ANALYZE_GUIDE_V3_DIRECTIONS_NOTE）。
export const DIRECTIONS_CARDS_NOTE =
  "每張照自己的「接下來」寫；接住她那則可以直接寫在那句裡，不用每張先回一句客套。";

/// 上面這些只有提示詞會寫的長句：抄進卡片就拿掉那張（說明步驟另有自己的哨兵）。只有今天的走向的句子；
/// 第二版的另外一份（DIRECTION_V2_WRITER_SENTINELS），第二版排到時才一起比。
export const DIRECTION_WRITER_SENTINELS: readonly string[] = [
  ...Object.values(LEGACY_DIRECTION_TEXT),
  DIRECTION_TEXT_ANSWER_FIRST,
  DIRECTION_REPEAT_NOTE,
];

/// 第二版寫卡看得到的接法句（第二版的接法與輕的輕微推進、第二版的兩個人與讓她繼續說；先答的那幾個字太短、正常回覆也可能有，
/// 不另外比）：抄進卡片就拿掉那張。原本 9 個方向句不再排，寫卡看不到，不比。
export const DIRECTION_V2_WRITER_SENTINELS: readonly string[] = [
  ...Object.values(WAY_TEXT),
  WAY_LIGHT_PUSH_TEXT,
  TWO_PEOPLE_GROUNDED_TEXT,
  KEEP_TALKING_V2_TEXT,
];

/// 規格標題那一句也開時多比的哨兵。
export const DIRECTIONS_NOTE_SENTINELS: readonly string[] = [
  DIRECTIONS_CARDS_NOTE,
];

/// 不排「兩個人」的條目（報告 6.2）：慢一點、對方說太快了、她解釋自己等。
const NO_TWO_PEOPLE_ENTRIES: readonly string[] = [
  "B33",
  "B34",
  "B43",
  "B44",
  "B45",
  "B46",
];

/// 第二版：她這輪在做什麼（程式用讀局面現有的標記算，不多問 AI；白話規格第 4.1 節）。
export type HerNeed =
  | "被理解"
  | "回得比較短"
  | "想一起做事"
  | "在表現好感"
  | "想多了解你"
  | "在開玩笑"
  | "在分享";

/// 第二版：這輪最多可以靠多近（上限，不是目標；白話規格第 4.2 節）。
export type Closeness = 0 | 1 | 2 | 3;

/// 說明步驟看到的「整體來說她這輪」。
export const HER_NEED_TEXT: Readonly<Record<HerNeed, string>> = {
  被理解: "示弱，想被理解",
  回得比較短: "回得比較短（在降溫或放慢）",
  想一起做事: "想一起做事",
  在表現好感: "在表現好感",
  想多了解你: "想多了解你，也在打量你",
  在開玩笑: "在開玩笑、試探你",
  在分享: "在分享",
};

/// 說明步驟看到的「最多可以靠多近」。
export const CLOSENESS_TEXT: Readonly<Record<Closeness, string>> = {
  0: "正常聊就好",
  1: "可以照實說出喜好不同、點出你們的不同",
  2: "可以把你們放進同一個畫面",
  3: "可以直接接住好感或約她",
};

/// 說明步驟用的四欄：名字、道理（說明裡教什麼）、她可能的反應、名詞（工程說明第 4.3 節）。
export interface DirectionTeaching {
  readonly label: string;
  readonly reason: string;
  readonly reaction: string;
  readonly term: string;
}

/// 第一張接住（不掛方向）的說明。
export const FIRST_ACCEPT_TEACHING: DirectionTeaching = {
  label: "先接住她",
  // 11/13 第 6 題第 3 條：接住就夠，有真的反應再加（說明跟寫卡同一把尺）。
  reason: "先接住她給的話題就夠，有真的反應再加；這是最穩的一張",
  reaction: "他有在聽",
  term: "不用",
};

/// 第二版每個方向的說明（說他的第二版不排，不放）。名字跟 DIRECTION_LABEL_V2 一樣。
export const DIRECTION_TEACHING_V2: Readonly<
  Record<Exclude<CardDirection, "說他的">, DirectionTeaching>
> = {
  看見她: {
    label: DIRECTION_LABEL_V2.看見她,
    reason:
      "她講了自己的事，你真心說出欣賞她哪一點；具體、跟著她說的事給，她會覺得被看見，這句認可也才有份量",
    reaction: "他有看到我",
    term: "賦格",
  },
  接住好感: {
    label: DIRECTION_LABEL_V2.接住好感,
    reason:
      "她示好時真實回應，再給一個為什麼聊得來的理由，好感才站得住；溫度跟著她的投入走，不搶在她前面，也不冷掉",
    reaction: "他也喜歡跟我聊",
    term: "賦格",
  },
  露立場: {
    label: DIRECTION_LABEL_V2.露立場,
    reason:
      "不附和、照實說出你的喜好，她才看得到你是怎樣的人；喜好本來就是話題，她可能會跟你分享她的看法，對話就有了來回",
    reaction: "他有自己的樣子",
    term: "失格（只在跟她不同時）",
  },
  猜她: {
    label: DIRECTION_LABEL_V2.猜她,
    reason:
      "說出你對她真的有的畫面，比一直發問輕鬆，也讓她知道你在想像她是怎樣的人；她可能會想告訴你對不對",
    reaction: "他在想像我是怎樣的人",
    term: "自我賦格",
  },
  半段故事: {
    label: DIRECTION_LABEL_V2.半段故事,
    reason:
      "用一兩句露出你生活的一角、不急著講完，她好奇會自己問；等她問再說，比自己一口氣講完更自然",
    reaction: "他有自己的生活，我想知道更多",
    term: "不用",
  },
  說真偏好: {
    label: DIRECTION_LABEL_V2.說真偏好,
    reason:
      "她問你喜歡怎樣的人，照實、具體地說，你才有輪廓；不拿她來對照，她自己會聽",
    reaction: "他知道自己要什麼",
    term: "不用",
  },
  講標準: {
    label: DIRECTION_LABEL_V2.講標準,
    reason:
      "她在打量你時，不急著證明自己，照實講出你在意什麼；你清楚自己要什麼，評價權就在你手上",
    reaction: "他知道自己要什麼",
    term: "評價權",
  },
  順著玩: {
    label: DIRECTION_LABEL_V2.順著玩,
    reason:
      "她虧你、試探你時，你真的覺得好玩、輕鬆接住、不解釋，看起來就穩；評價權還在你手上",
    reaction: "他很穩，跟他鬧很好玩",
    term: "評價權",
  },
  講真看法: {
    label: DIRECTION_LABEL_V2.講真看法,
    reason:
      "看法不同時守住你真的有的版本，不迎合也不說教；她可能會想解釋或說服你，對話就有了來回",
    reaction: "他有自己的想法，我想說服他",
    term: "失格",
  },
  // 五種接法（Bruce 2026-11-12 第 5 輪：說明的名字與道理跟著換；名詞表照舊，對得上才用）。
  自然接話: {
    label: DIRECTION_LABEL_V2.自然接話,
    reason:
      "接住她的話、順著她提到的東西聊下去，不用每句都有技巧；像正常人那樣聊，她回起來最輕鬆",
    reaction: "跟他聊很自然",
    term: "不用",
  },
  輕鬆自信: {
    label: DIRECTION_LABEL_V2.輕鬆自信,
    reason:
      "被誇時對那件事有把握、或把她一起誇進去，被問、被虧時當它是真的順著說下去，不急著解釋或證明自己；你怎麼看自己由你決定，看起來就穩",
    reaction: "他很穩、很自在",
    term: "評價權（只在她誇你、打量你或替你貼標籤時）",
  },
  幽默調皮: {
    label: DIRECTION_LABEL_V2.幽默調皮,
    reason:
      "她先開了玩笑，你順著她的玩笑接下去，聊天多一點玩的感覺；笑點到了就停，比硬延伸第二個更好笑",
    reaction: "跟他聊很好玩",
    term: "推拉（只在先小虧她、最後給回好感時）",
  },
  分享感受: {
    label: DIRECTION_LABEL_V2.分享感受,
    reason:
      "說出你聽到這句的真實感受，比評論她、分析她更自然；她看得到你是真的有反應，不是在套招",
    reaction: "他是真的這樣覺得",
    term: "不用",
  },
  輕微推進: {
    label: DIRECTION_LABEL_V2.輕微推進,
    reason:
      "有一點熟悉度時，輕輕帶一點好感或下次的可能、不強迫；她接了，兩個人就往前一點，她不接也不尷尬",
    reaction: "他對我有點好感，但不會給我壓力",
    term: "男女框架",
  },
  順著反應: {
    label: DIRECTION_LABEL_V2.順著反應,
    reason:
      "她講了一件事，你對那件事有自己的反應就夠了，不用每句都問問題、也不用技巧；她會知道你有在聽",
    reaction: "他有在聽，也有自己的想法",
    term: "不用",
  },
  問下去: {
    label: DIRECTION_LABEL_V2.問下去,
    reason:
      "問她話裡真的有的東西、問故事不問證明，因為真的好奇才問；她多講一點，你就多認識她一點，下一句記得接住",
    reaction: "跟他聊有意思，我想講更多",
    term: "自我賦格（只在她主動解釋、補充自己時）",
  },
  接另一則: {
    label: DIRECTION_LABEL_V2.接另一則,
    reason: "她講了兩件事，兩件都有人接",
    reaction: "他有在聽",
    term: "不用",
  },
  兩個人: {
    label: DIRECTION_LABEL_V2.兩個人,
    reason:
      "她的話裡本來就有可以一起做的事時，輕輕連到「我們」、一句帶過，不說破、也不是約她；沒有這種契機，這張就只是自然接話",
    reaction: "跟他聊很輕鬆",
    term: "男女框架（只在卡片真的連到你們兩個時）",
  },
  停在這: {
    label: DIRECTION_LABEL_V2.停在這,
    reason: "她回得短時，你的溫度跟著她：正常回，不追問、不連發，也不故意冷她",
    reaction: "跟他聊沒有壓力",
    term: "慢半步",
  },
  站她那邊: {
    label: DIRECTION_LABEL_V2.站她那邊,
    reason: "她難過時先站她那邊，這時不推拉、不評估",
    reaction: "他懂我",
    term: "不用",
  },
  讓她繼續說: {
    label: DIRECTION_LABEL_V2.讓她繼續說,
    reason: "她心情差時，給她一個想說就能接著說的空間，不給建議",
    reaction: "他願意聽我說",
    term: "不用",
  },
  陪著她: {
    label: DIRECTION_LABEL_V2.陪著她,
    reason: "她要的是被理解，不是建議",
    reaction: "他懂我",
    term: "不用",
  },
};

/// 說明用的名詞表（照 Chris 的原意；Bruce 2026-11-11 第 2、3 題選 A）：括號裡只寫名詞本身，意思寫在句子裡。
export const GAME_TERMS: readonly {
  readonly term: string;
  readonly meaning: string;
}[] = [
  {
    term: "男女框架",
    meaning: "話裡預設你們是男生和女生、之後可能一起做些什麼，不是網友閒聊",
  },
  {
    term: "推拉",
    meaning: "推一下製造張力，再拉回來給好感；最後一句決定她讀到的是好感",
  },
  {
    term: "失格",
    meaning:
      "不急著認同：推一下她的喜好或看法，你的認可才有份量；推的是事，不是她這個人",
  },
  {
    term: "自我賦格",
    meaning: "她主動解釋、補充、秀出自己：她在投入，也代表她在意你怎麼看她",
  },
  {
    term: "賦格",
    meaning: "她付出之後，具體說出欣賞她哪一點；她會覺得是自己贏來的",
  },
  {
    term: "慢半步",
    meaning: "你的溫度跟著她的投入走，比她慢半步：她多給一點，你才多給一點",
  },
  {
    term: "評價權",
    meaning: "被誇、被打量、被貼標籤時由你自己定性，不急著解釋或證明",
  },
];

export interface DirectionStats {
  /// 這組用到幾種走向。
  readonly kinds: number;
  /// 走向不夠分而拿掉的卡。
  readonly dropped: number;
  /// 只剩 3 張還得重複走向的卡。
  readonly repeated: number;
  /// 第二版才有：她這輪在做什麼、最多靠多近、這組依序用了哪些方向（只記錄，不擋卡）。
  readonly herNeed?: HerNeed;
  readonly closeness?: Closeness;
  readonly used?: readonly CardDirection[];
}

type Tags = Pick<
  ReadTags,
  | "light"
  | "herMove"
  | "herMoodBad"
  | "drunkOrLateNight"
  | "retreating"
  | "risk"
  | "replyWillingness"
  | "matchedEntries"
>;

/// 第二張起的接住卡的走向先後（報告 6.4 拿掉「說他的」：第一張接住維持現況，就是他的反應或看法）。
function acceptOrder(tags: Tags, hasPush: boolean): CardDirection[] {
  if (tags.drunkOrLateNight) return ["停在這"];
  if (tags.herMove === "煞車") return ["停在這"];
  if (tags.light === "red") return ["接另一則"];
  if (tags.light === "yellow") return ["接另一則", "問下去", "停在這"];
  if (tags.herMove === "大笑收尾") return ["接另一則", "兩個人"];
  if (tags.herMove === "開窗" || hasPush) {
    return ["問下去", "接另一則", "停在這"];
  }
  if (tags.herMove === "調侃" || tags.herMove === "試探") {
    return ["停在這", "問下去", "接另一則", "兩個人"];
  }
  return ["問下去", "接另一則", "兩個人", "停在這"];
}

/// 共鳴的先後：第二張讓她繼續說，不能問她時照舊陪著她（Bruce 2026-11-10 #120）。
function warmOrder(
  tags: Tags,
  ok: (direction: CardDirection) => boolean,
): CardDirection[] {
  if (tags.drunkOrLateNight) return ["陪著她"];
  return ["站她那邊", ok("讓她繼續說") ? "讓她繼續說" : "陪著她", "停在這"];
}

type Group = {
  hasPush: boolean;
  hasClose: boolean;
  sheAsked: boolean;
  /// 這組有她開心分享時換上的那張共鳴（第二版的分享自己的感受要讓開，免得兩張說同一件事）。
  hasHappyShare?: boolean;
  /// 這組有帶張力那張（第二版的幽默調皮要讓開：那張已經在開玩笑）。
  hasTension?: boolean;
};

/// 報告 6.2 的條件，加 dir-r1、dir-r2 後她問他問題時的兩條，與 2026-11-10 讓她繼續說的條件。
function allowed(
  direction: CardDirection,
  tags: Tags,
  group: Group,
): boolean {
  if (direction === "停在這") return !group.hasClose && !group.sheAsked;
  if (direction === "讓她繼續說") {
    // 跟問下去一樣，她煞車、大笑收尾、紅燈時不問；她在問他（要先答她）、在退時也不問。
    return !group.sheAsked && !tags.retreating && tags.herMove !== "煞車" &&
      tags.herMove !== "大笑收尾" && tags.light !== "red";
  }
  if (direction === "問下去") {
    return tags.herMove !== "煞車" && tags.herMove !== "大笑收尾" &&
      !tags.herMoodBad && tags.light !== "red";
  }
  if (direction === "兩個人") {
    const matched = new Set(tags.matchedEntries.map((m) => m.trim()));
    return tags.light === "green" && tags.replyWillingness === "high" &&
      !group.hasPush && !tags.retreating && !tags.risk && !tags.herMoodBad &&
      !tags.drunkOrLateNight && !group.sheAsked &&
      !NO_TWO_PEOPLE_ENTRIES.some((id) => matched.has(id));
  }
  return true;
}

/// 她這一輪除了每張先回的那句，還有哪些有字、值得接的句子（照 assignAnswers 的先後）。
/// taken 是第一張接住（維持現況）已經順帶的那句，不再另外排一張接它。
function otherLines(
  twoStage: TwoStageTags,
  herLatest: readonly string[],
  taken?: number,
): AnswerLine[] {
  const seen = new Set<number>(taken === undefined ? [] : [taken]);
  const out: AnswerLine[] = [];
  for (
    const answer of assignAnswers(
      Math.max(1, twoStage.worthyLines.length),
      twoStage.worthyLines,
      herLatest,
    )
  ) {
    const extra = answer?.extra;
    if (extra && !seen.has(extra.line)) {
      seen.add(extra.line);
      out.push(extra);
    }
  }
  return out;
}

type Slot = { direction: CardDirection; line?: AnswerLine };

/// 走向的先後，接另一則依她其他值得接的句子展開，一句一個。
function expand(
  order: readonly CardDirection[],
  lines: readonly AnswerLine[],
  ok: (direction: CardDirection) => boolean,
): Slot[] {
  return order.filter(ok).flatMap((direction): Slot[] =>
    direction === "接另一則"
      ? lines.map((line) => ({ direction, line }))
      : [{ direction }]
  );
}

function directed(
  spec: CardSpec,
  slot: Slot,
  repeat: boolean,
  sheAsked: boolean,
): CardSpec {
  const main = spec.answer?.main;
  const answer = main
    ? { answer: slot.line ? { main, extra: slot.line } : { main } }
    : {};
  const { answer: _old, ...rest } = spec;
  return {
    ...rest,
    ...answer,
    angle: 0,
    questionBudget: DIRECTION_QUESTIONS[slot.direction],
    direction: slot.direction,
    ...(repeat ? { directionRepeat: true as const } : {}),
    // 五種接法只有第二版會排，今天的走向照舊只有問下去先答。
    ...(sheAsked && (slot.direction === "問下去" || isWay(slot.direction))
      ? { directionAnswerFirst: true as const }
      : {}),
  };
}

/// 她問他問題：讀局面判她直接問他，或她這一輪最想聽他回的那句（每張的「這張接」）標成問他。
function askedHim(
  specs: readonly CardSpec[],
  tags: Tags,
  twoStage: TwoStageTags,
): boolean {
  const mainLine = specs.find((spec) => spec.answer?.main)?.answer?.main.line;
  const mainKind = twoStage.worthyLines.find((w) => w.line === mainLine)?.kind;
  return herAskedHimDirectly(tags) || mainKind === "問他";
}

/// 排法的骨架（照報告 6.3）：第一張接住不動、同方向最多一張、不夠分從後面拿掉、最少 3 張、重複加註。今天的走向與
/// 第二版共用這一份，只差在先後、條件、她只傳了甜話、三張都分時的那一組，以及第二版的兩項（最後一張的帶技巧接法、最少張數）。
interface ArrangePolicy {
  /// 第二張起的接住卡的先後。
  readonly acceptOrder: (hasPush: boolean) => CardDirection[];
  /// 她只傳了甜話、三張都短回時的三個方向（D5）。
  readonly sweetOrder: readonly CardDirection[];
  /// 這個方向能不能排；sweet＝她只傳了甜話、三張都分的那條路徑。
  readonly allowed: (
    direction: CardDirection,
    group: Group,
    sweet: boolean,
  ) => boolean;
  /// 排到方向之後，卡的其他欄位要不要跟著改（第二版：只露一角改用他說過的）。沒給就不改。
  readonly decorate?: (spec: CardSpec) => CardSpec;
  /// 第二版（Bruce 2026-11-13 第 1 題 A）：這組有時機出一張帶技巧的接法時回那一種，排在最後一張可以分的接住卡，前面的
  /// 照先後排一般的回法；沒有時機回 null。她只傳了甜話、三張都短回的那條路徑不看。沒給就沒有這一張。
  readonly finale?: (group: Group) => CardDirection | null;
  /// 不夠分時最少留幾張（沒給是 3；第二版 2：同日第 2 題 A，寧可少）。
  readonly minCards?: number;
}

interface Arranged {
  readonly specs: CardSpec[];
  readonly kinds: number;
  readonly dropped: number;
  readonly repeated: number;
}

/// specs 是 withAnswers（含甜話短回）排好的卡；換地方的固定排法不動（回 null）。
function arrange(
  specs: readonly CardSpec[],
  tags: Tags,
  push: PushAction | null,
  twoStage: TwoStageTags,
  herLatest: readonly string[],
  policy: ArrangePolicy,
): Arranged | null {
  if (specs.length < 2 || push === "換地方") return null;
  // D6：5 張具體邀約的第二張推進改成一張接住，再分走向。
  let pushes = 0;
  const base = specs.map((spec): CardSpec => {
    if (spec.task !== "推進") return spec;
    pushes++;
    return pushes === 2 ? { ...spec, task: "接住", push: null } : spec;
  });
  const hasPush = base.some((spec) => spec.task === "推進");
  const hasClose = base.some((spec) => spec.task === "收");
  const sheAsked = askedHim(base, tags, twoStage);
  const hasHappyShare = base.some((spec) => spec.note === "happy_share");
  const hasTension = base.some((spec) => spec.task === "帶張力");
  const group: Group = {
    hasPush,
    hasClose,
    sheAsked,
    hasHappyShare,
    hasTension,
  };
  const ok = (direction: CardDirection) =>
    policy.allowed(direction, group, false);
  const okSweet = (direction: CardDirection) =>
    policy.allowed(direction, group, true);
  const allSweet = base.every((spec) => spec.sweetShort === true);
  const someSweet = base.some((spec) => spec.sweetShort === true);
  // 可以排走向的共鳴卡：她開心分享換上的那張、回甜話的那張都不排，也不算進「兩張以上」（主審第 1 輪 P2：
  // 她撒嬌又說工作很煩時，只回甜話的那張被排到站她那邊）。她只傳了甜話、卡又都是共鳴時，三張都維持現況。
  const isWarmCard = (spec: CardSpec) =>
    spec.task === "共鳴" && spec.note !== "happy_share" &&
    spec.sweetShort !== true;
  const warmTargets = base.filter(isWarmCard).length;

  const isAcceptTarget = (spec: CardSpec) =>
    spec.task === "接住" && (allSweet || spec.sweetShort !== true);
  // 第一張接住（D6 從推進改來的那張不算）維持現況、不給走向。她只傳了甜話時照 D5，三張都分。
  const keepIndex = allSweet ? -1 : specs.findIndex(isAcceptTarget);
  const firstAccept = keepIndex >= 0 ? base[keepIndex] : undefined;

  // 她只傳了那句甜話：3 張短回也分走向，每張仍然只短短回一句（D5）。
  const acceptOrder = policy.acceptOrder(hasPush).filter(ok);
  const plainSlots = allSweet ? expand(policy.sweetOrder, [], okSweet) : expand(
    acceptOrder,
    // 甜話短回時其他卡本來就回她別的句子，不再展開接另一則。
    someSweet
      ? []
      : otherLines(twoStage, herLatest, firstAccept?.answer?.extra?.line),
    ok,
  );
  // 第二版：有時機時，最後一張可以分的接住卡排那一種帶技巧的接法，前面照先後排一般的回法；一般的回法不夠，那一張就往前靠。
  const targets =
    base.filter((spec, i) => i !== keepIndex && isAcceptTarget(spec)).length;
  const finale = allSweet ? null : policy.finale?.(group) ?? null;
  const acceptSlots: Slot[] = finale && targets > 0
    ? [...plainSlots.slice(0, targets - 1), { direction: finale }]
    : plainSlots;
  const warmSlots = warmTargets >= 2 ? expand(warmOrder(tags, ok), [], ok) : [];
  const isWarmTarget = (spec: CardSpec) => warmTargets >= 2 && isWarmCard(spec);
  const place = (spec: CardSpec, slot: Slot, repeat: boolean): CardSpec => {
    const out = directed(spec, slot, repeat, sheAsked);
    return policy.decorate ? policy.decorate(out) : out;
  };

  const pools = { accept: [...acceptSlots], warm: [...warmSlots] };
  const placed = base.map((spec, i): CardSpec | null => {
    if (i === keepIndex) return spec;
    const pool = isAcceptTarget(spec)
      ? pools.accept
      : isWarmTarget(spec)
      ? pools.warm
      : null;
    if (!pool) return spec;
    const slot = pool.shift();
    return slot ? place(spec, slot, false) : null;
  });

  // 不夠分：從最後面拿掉，最少留 3 張（第二版 2 張）；還不夠時重複這一類的第一個走向。
  const unassigned = placed.filter((spec) => spec === null).length;
  let canDrop = Math.max(
    0,
    Math.min(unassigned, base.length - (policy.minCards ?? 3)),
  );
  const firstOf = (spec: CardSpec): Slot | undefined =>
    isAcceptTarget(spec) ? acceptSlots[0] : warmSlots[0];
  const kept: CardSpec[] = [];
  let repeated = 0;
  for (let i = placed.length - 1; i >= 0; i--) {
    const spec = placed[i];
    if (spec) {
      kept.unshift(spec);
      continue;
    }
    if (canDrop > 0) {
      canDrop--;
      continue;
    }
    const first = firstOf(base[i]);
    if (first) {
      repeated++;
      kept.unshift(place(base[i], first, true));
    } else {
      kept.unshift(base[i]);
    }
  }
  const kinds = new Set(
    kept.flatMap((spec) => (spec.direction ? [spec.direction] : [])),
  ).size;
  return { specs: kept, kinds, dropped: base.length - kept.length, repeated };
}

/// 照報告 6.3 排走向。specs 是 withAnswers（含甜話短回）排好的卡；換地方的固定排法不動。
export function arrangeDirections(
  specs: readonly CardSpec[],
  tags: Tags,
  push: PushAction | null,
  twoStage: TwoStageTags,
  herLatest: readonly string[],
): { readonly specs: CardSpec[]; readonly stats: DirectionStats | null } {
  const out = arrange(specs, tags, push, twoStage, herLatest, {
    acceptOrder: (hasPush) => acceptOrder(tags, hasPush),
    sweetOrder: ["停在這", "說他的", "兩個人"],
    allowed: (direction, group) => allowed(direction, tags, group),
  });
  if (!out) return { specs: [...specs], stats: null };
  return {
    specs: out.specs,
    stats: { kinds: out.kinds, dropped: out.dropped, repeated: out.repeated },
  };
}

// ---------------------------------------------------------------------------
// 第二版（開關 ANALYZE_GUIDE_V3_DIRECTIONS_V2；白話規格 docs/plans/2026-11-11-reply-card-natural-directions-spec.md、
// 工程說明 docs/plans/2026-11-11-reply-card-natural-directions-engineering.md）。Bruce 2026-11-11 在 PR #121 裁決：
// 方向卡照〈極致自然整合版 v2〉寫成真實反應，「為什麼這樣回」照 Chris 原意教（七個名詞）。骨架照今天（arrange），換的是
// 兩個判斷、條件、先後與甜話短回那一組；條件全部用讀局面現有的標記，不多問 AI。2026-11-12 第 5 輪（Bruce 第 14 題 A）：
// 第二張起的接住卡改排五種接法（自然接話、輕鬆自信、幽默調皮、分享自己的感受、輕微推進），原本 9 個方向先保留不排。

type TagsV2 = Tags & Pick<ReadTags, "inviteReadiness" | "hisStatedFacts">;

/// 第二版不夠分時最少留幾張（Bruce 2026-11-13 第 2 題 A：平常聊天一組 2–3 張可以，寧可少；上限在 rules.ts
/// DIRECTIONS_V2_MAX_CARDS）。
export const DIRECTIONS_V2_MIN_CARDS = 2;

const INVITE_TALKING: readonly string[] = [
  "她自己提見面",
  "含糊答應",
  "明確答應",
  "她取消了",
];
const ASKING_MOVES: readonly string[] = ["問他的事", "問他意見", "認真問"];
const JOKING_MOVES: readonly string[] = ["調侃", "試探", "大笑收尾"];

/// 她這輪在做什麼（白話規格第 4.1 節）：由上往下，先符合的算。心情差、回得比較短排最前面，跟今天的規則一致（心情差全排
/// 共鳴、非綠燈縮成 3 張）。perfunctoryStreak＝她最近連續幾輪只回敷衍的字（rules.ts herPerfunctoryStreak）。
export function herNeedOf(
  tags: TagsV2,
  twoStage: Pick<TwoStageTags, "herAffection">,
  perfunctoryStreak: number,
): HerNeed {
  const matched = new Set(tags.matchedEntries.map((m) => m.trim()));
  const has = (id: string) => matched.has(id);
  if (tags.herMoodBad || (tags.drunkOrLateNight && tags.herMove === "情緒")) {
    return "被理解";
  }
  if (
    tags.light !== "green" || tags.retreating || tags.herMove === "煞車" ||
    tags.replyWillingness === "low" || tags.drunkOrLateNight ||
    perfunctoryStreak >= 2 || has("B34")
  ) {
    return "回得比較短";
  }
  if (
    tags.herMove === "開窗" || has("B41") ||
    INVITE_TALKING.includes(tags.inviteReadiness)
  ) {
    return "想一起做事";
  }
  if (twoStage.herAffection || ["B04", "B44", "B46"].some(has)) {
    return "在表現好感";
  }
  // 「你是不是很會撩」「很受歡迎吧」算開玩笑，先於想多了解你。
  if (["B19", "B24"].some(has)) return "在開玩笑";
  if (
    ASKING_MOVES.includes(tags.herMove) ||
    ["B02", "B21", "B27", "B28", "B29", "B30", "B45"].some(has)
  ) {
    return "想多了解你";
  }
  if (JOKING_MOVES.includes(tags.herMove) || has("B25")) return "在開玩笑";
  return "在分享";
}

/// 這輪最多可以靠多近（白話規格第 4.2 節）：上限，不是目標；「兩個人」要第 2 層以上，輕微推進第 0 層不排、第 1 層只排輕的。
/// herTurns＝這段對話她回了幾輪。
export function closenessOf(
  need: HerNeed,
  tags: Pick<
    ReadTags,
    "light" | "replyWillingness" | "retreating" | "risk" | "drunkOrLateNight"
  >,
  twoStage: Pick<TwoStageTags, "establishedCouple">,
  push: PushAction | null,
  herTurns: number,
): Closeness {
  if (need === "被理解" || need === "回得比較短") return 0;
  if (
    need === "想一起做事" || need === "在表現好感" ||
    twoStage.establishedCouple ||
    push === "具體邀約" || push === "說定" || push === "改天"
  ) {
    return 3;
  }
  if (
    tags.light === "green" && tags.replyWillingness === "high" &&
    herTurns >= 3 && !tags.retreating && !tags.risk && !tags.drunkOrLateNight
  ) {
    return 2;
  }
  return 1;
}

/// 她誇他（B04）、討他的看法（B44「那我有加分嗎」）：先輕鬆自信地接（白話規格第 2.6 節：加分是玩笑，順著玩）。
const PRAISED_ENTRIES: readonly string[] = ["B04", "B44"];

/// 她對自己的投入不好意思（B46，例如「我是不是講太多了」「我平常不太會跟網友聊這麼多」）。
const SHY_ENTRY = "B46";

/// 她先開玩笑的條目：問他是不是很受歡迎（B19）、「你是不是在撩我」（B24）、「你好討厭」（B25）。B44 不放：同一條還包含
/// 「你覺得我是怎樣的人」，那是認真問；她問「有沒有加分」是在玩的時候，讀局面會標調侃或試探。
const JOKING_ENTRIES: readonly string[] = ["B19", "B24", "B25"];

/// 她先示好的條目：她誇他（B04）、她對自己的投入不好意思（B46）。
const AFFECTION_ENTRIES: readonly string[] = ["B04", SHY_ENTRY];

/// 帶技巧的接法（Bruce 2026-11-13 第 1 題 A：調侃、說感受、推進整組最多一張，而且只有她先開玩笑、先示好或給了機會時才出，
/// 沒有時機就不出）。推進由推進那張出（rules.ts decidePush：她給了機會才有；第二版不自動排種子，plan.ts），這裡是另外兩種。
/// 驗收 b 組這幾種 11 張只勾了 4 張、6 張尷尬；一般的回法 16 張勾了 12 張、1 張尷尬。
export const TECHNIQUE_WAYS: readonly CardDirection[] = [
  "幽默調皮",
  "分享感受",
];

/// 這一輪有沒有出帶技巧接法的時機（只看讀局面現有的標記）。她先開玩笑：她的動作是調侃、試探、大笑收尾，或標到 JOKING_ENTRIES；
/// 她先示好：讀局面標她這一輪撒嬌示愛，或標到 AFFECTION_ENTRIES。兩個可以同時成立。
export function occasionsOf(
  tags: Pick<ReadTags, "herMove" | "matchedEntries">,
  twoStage: Pick<TwoStageTags, "herAffection">,
): { readonly joking: boolean; readonly affection: boolean } {
  const matched = new Set(tags.matchedEntries.map((m) => m.trim()));
  return {
    joking: JOKING_MOVES.includes(tags.herMove) ||
      JOKING_ENTRIES.some((id) => matched.has(id)),
    affection: twoStage.herAffection ||
      AFFECTION_ENTRIES.some((id) => matched.has(id)),
  };
}

interface V2Context {
  readonly need: HerNeed;
  readonly closeness: Closeness;
  readonly matched: ReadonlySet<string>;
  readonly joking: boolean;
  readonly affection: boolean;
}

/// 第二版的條件（工程說明第 4.6、4.8 節）。一般的回法：自然接話、順著反應在她表現好感、又沒問他時不排；輕鬆自信只在她認真
/// 講到他時排。帶技巧的兩種要有時機：幽默調皮要她先開玩笑，分享感受要她先示好、而且她有問他（這張會先回答，感受接在答案後面）。
/// 輕微推進與原本 9 個方向不排。今天的走向（回得比較短、深夜、非綠燈、大笑收尾、心情差照今天的那幾條路）照今天的條件，
/// 「兩個人」另外要第 2 層以上（她只傳了甜話、三張都分的那條路徑照今天）。
function allowedV2(
  direction: CardDirection,
  tags: Tags,
  group: Group,
  ctx: V2Context,
  sweet: boolean,
): boolean {
  switch (direction) {
    case "自然接話":
    case "順著反應":
      // 她在表現好感、又沒有問他什麼時不排。自然接話會問一句，寫出來是把她的好感轉成追問（「那你通常會聊什麼？」；白話規格
      // 第 2.6 節：先接住這份感受，不轉成追問）；順著反應這時能反應的只有她示好的那句話，寫出來就是驗收 b 組尷尬的那一類
      //（「聽你這樣說我蠻開心的」）。這時回她好感交給第一張（b 組被勾的「哈哈我也是 一聊就停不下來了」就是第一張）。
      // 她有問他（例如「那我有加分嗎」「我是不是講太多了」）時照排。
      return ctx.need !== "在表現好感" || group.sheAsked;
    case "輕鬆自信":
      // 她認真講到他（誇他、問他）才排。她只是在分享、或對自己的投入不好意思（B46，就算是用問的：「我是不是講太多了」）時
      // 硬要他「有自信」，寫出來是自誇或擺姿態（2026-11-13 開發組：「講啊 我聽得下去」「那我很榮幸變成例外啊」）；她同時誇了
      // 他就照排。她在開玩笑、虧他時不排：順著她的話玩是幽默調皮那一張的事，兩張做同一件事。不適合就少一張，不硬湊
      //（Bruce：技巧必要性）。
      return !ctx.joking &&
        (PRAISED_ENTRIES.some((id) => ctx.matched.has(id)) ||
          (!ctx.matched.has(SHY_ENTRY) &&
            (ctx.need === "想多了解你" ||
              ASKING_MOVES.includes(tags.herMove))));
    case "幽默調皮":
      // 要她先開玩笑（第 1 題 A）。她對自己的投入不好意思（B46，例如「我是不是講太多了」）時不排：這時候調侃她會變成
      //「是有點多」。hasTension 那一條留著只是防呆（11/13 起第二版不排帶張力，rules.ts arrangeCards）。
      return ctx.joking && !group.hasTension && !ctx.matched.has(SHY_ENTRY);
    case "分享感受":
      // 要她先示好（第 1 題 A），而且她有問他：這張先回答她問的，感受接在答案後面。驗收 b 組這樣的 2 張都被勾（「沒有學過
      // 被你這樣一說還蠻開心的」），整張只講感受的那張尷尬（「聽你這樣說我蠻開心的」）。她只傳了甜話、三張都短回時照排。
      return ctx.affection && (sweet || group.sheAsked) &&
        !group.hasHappyShare;
    case "輕微推進":
    case "看見她":
    case "接住好感":
    case "露立場":
    case "猜她":
    case "半段故事":
    case "說真偏好":
    case "講標準":
    case "順著玩":
    case "講真看法":
    case "說他的":
      return false;
    case "兩個人":
      return allowed(direction, tags, group) && (sweet || ctx.closeness >= 2);
    default:
      return allowed(direction, tags, group);
  }
}

/// 她在降溫、心情差、深夜、大笑收尾時照今天的那幾條路（Bruce 第 4.6 節：心情差照今天的共鳴卡、回得比較短照今天）。
function legacyPath(need: HerNeed, tags: Tags): boolean {
  return tags.drunkOrLateNight || tags.herMove === "煞車" ||
    tags.light !== "green" || tags.herMove === "大笑收尾" ||
    need === "被理解";
}

/// 第二版第二張起的接住卡的先後（工程說明第 4.8 節）：只排一般的回法，條件不符的跳過、同一種最多一張。她認真講到他時先
/// 輕鬆自信；她在開玩笑時先順著反應（這時反問她容易變成盤問，例如她虧大頭貼是照騙，卡片問「你是滑到才發現的嗎？」）。
/// 帶技巧的那一張另外排在最後（finaleV2）。心情差、深夜、煞車、非綠燈、大笑收尾照今天；回得比較短照第 4.6 節。
function acceptOrderV2(
  need: HerNeed,
  tags: Tags,
  hasPush: boolean,
  joking: boolean,
): CardDirection[] {
  if (legacyPath(need, tags)) return acceptOrder(tags, hasPush);
  if (need === "回得比較短") return ["接另一則", "問下去", "停在這"];
  return joking
    ? ["順著反應", "自然接話", "接另一則"]
    : ["輕鬆自信", "自然接話", "順著反應", "接另一則"];
}

/// 這組帶技巧的那一張（第 1 題 A：整組最多一張、有時機才出）：她先開玩笑排幽默調皮，否則她先示好排分享感受；條件不符
///（allowedV2）就沒有。她在降溫、心情差、深夜時不排；這組已經有推進那張（她給了機會）也不排第二張帶技巧的。她大笑收尾
///（綠燈）算她先開玩笑：今天那裡另外排一張帶張力讓他可以繼續玩（Bruce 10/14），第二版由這一張接手。
function finaleV2(
  tags: Tags,
  group: Group,
  ctx: V2Context,
): CardDirection | null {
  const cooling = tags.drunkOrLateNight || tags.herMove === "煞車" ||
    tags.light !== "green" || ctx.need === "被理解" ||
    ctx.need === "回得比較短";
  if (cooling || group.hasPush) return null;
  return TECHNIQUE_WAYS.find((way) =>
    allowedV2(way, tags, group, ctx, false)
  ) ?? null;
}

/// 第二版排法：骨架照今天（第一張不動、同一種最多一張、不夠分從後面拿），第二張起的接住卡先排一般的回法，有時機時最後
/// 一張排帶技巧的那一種；最少 2 張（第 2 題 A：寧可少）。她只傳了甜話、三張都分時是短短接一下與分享感受兩張。紀錄多存她在
/// 做什麼、最多靠多近、這組依序用了哪些方向。
export function arrangeDirectionsV2(
  specs: readonly CardSpec[],
  tags: TagsV2,
  push: PushAction | null,
  twoStage: TwoStageTags,
  herLatest: readonly string[],
  judged: { readonly need: HerNeed; readonly closeness: Closeness },
): { readonly specs: CardSpec[]; readonly stats: DirectionStats | null } {
  const matched = new Set(tags.matchedEntries.map((m) => m.trim()));
  const ctx: V2Context = {
    need: judged.need,
    closeness: judged.closeness,
    matched,
    ...occasionsOf(tags, twoStage),
  };
  const out = arrange(specs, tags, push, twoStage, herLatest, {
    acceptOrder: (hasPush) =>
      acceptOrderV2(judged.need, tags, hasPush, ctx.joking),
    sweetOrder: ["停在這", "分享感受"],
    allowed: (direction, group, sweet) =>
      allowedV2(direction, tags, group, ctx, sweet),
    decorate: (spec) =>
      spec.direction === "兩個人"
        ? { ...spec, directionGrounded: true }
        : spec.direction === "讓她繼續說"
        ? { ...spec, directionRevised: true }
        : spec,
    finale: (group) => finaleV2(tags, group, ctx),
    minCards: DIRECTIONS_V2_MIN_CARDS,
  });
  if (!out) return { specs: [...specs], stats: null };
  return {
    specs: out.specs,
    stats: {
      kinds: out.kinds,
      dropped: out.dropped,
      repeated: out.repeated,
      herNeed: judged.need,
      closeness: judged.closeness,
      used: out.specs.flatMap((spec) => spec.direction ? [spec.direction] : []),
    },
  };
}
