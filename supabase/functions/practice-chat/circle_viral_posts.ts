// 生活圈爆文庫（規格 4A.9、D34–D39；純資料、零依賴）。
//
// Bruce 提供的 20 則虛構爆文，原文原圖、每則全站只發一次，由指定的路人發出。
// 這是「路人貼文一律由模型生成」唯一的例外：只能被每日排程讀，生成失敗時不拿來補位
// （circle_viral_source_test.ts 守住）。文字、發文者與時段的來源：
// docs/plans/2026-11-29-circle-viral-posts.md。

import type { CircleDomainCode } from "./circle_content_types.ts";
import type { TaipeiDayPart } from "./time_context.ts";

/** 留言串要套的額外規則：D02 的演員規則（男女都有、批評行為不貶低性別）或 D05 的專屬規則。 */
export type CircleViralThreadRule = "d02_actor_rules" | "d05_rules";

export type CircleViralSeason = "all" | "summer";

export interface CircleViralPost {
  id: string;
  /** 只給人看的標題，不顯示、不進 prompt。 */
  title: string;
  /** 原文；行與行之間空一行，App 照原樣分行顯示。 */
  text: string;
  authorId: string;
  /** 主要領域，使用者靜音看這個。 */
  topicTag: CircleDomainCode;
  extraTags: readonly CircleDomainCode[];
  dayParts: readonly TaipeiDayPart[];
  /** summer＝只在 5–9 月。 */
  season: CircleViralSeason;
  /** Storage `practice-moment-images/stock/v1/{imageId}.webp`，3:2 整張顯示。 */
  imageId: string;
  threadRules: readonly CircleViralThreadRule[];
}

/** 每天固定幾則（D39）。 */
export const CIRCLE_VIRAL_POSTS_PER_DAY = 2;

export const CIRCLE_VIRAL_POSTS: readonly CircleViralPost[] = [
  {
    id: "V01",
    title: "月薪 3 萬的男友有財富自由計畫",
    text:
      "男友說不想被資本主義綁架，所以辭職在家研究投資，目前生活費都是我出的。\n\n昨天他跟我說，我上班的思維太窮人了。",
    authorId: "pb_026",
    topicTag: "D01",
    extraTags: ["D05"],
    dayParts: ["early_evening", "evening", "late_night"],
    season: "all",
    imageId: "viral_01",
    threadRules: ["d05_rules"],
  },
  {
    id: "V02",
    title: "早餐店阿姨的情報網",
    text:
      "今天早餐店阿姨問我怎麼沒有跟之前那個女生一起來。\n\n我老婆轉頭看我。\n\n阿姨接著說：「啊這個比較漂亮啦。」\n\n我真的謝謝妳。",
    authorId: "pb_095",
    topicTag: "D01",
    extraTags: ["D12"],
    dayParts: ["morning", "noon"],
    season: "all",
    imageId: "viral_02",
    threadRules: [],
  },
  {
    id: "V03",
    title: "面試遇到玄學主管",
    text:
      "今天去面試，主管看完我的履歷後問我出生時辰。\n\n他說上一個員工屬虎，跟公司財運相沖。\n\n難怪你們公司在徵人。",
    authorId: "pb_080",
    topicTag: "D03",
    extraTags: ["D04"],
    dayParts: ["afternoon", "early_evening", "evening"],
    season: "all",
    imageId: "viral_03",
    threadRules: [],
  },
  {
    id: "V04",
    title: "媽祖不同意分手",
    text:
      "朋友想跟男友分手，結果去廟裡擲筊，連續三次沒聖筊。\n\n現在她覺得不是男友不放過她，是媽祖不放過她。",
    authorId: "pb_007",
    topicTag: "D01",
    extraTags: ["D22"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_04",
    threadRules: [],
  },
  {
    id: "V05",
    title: "交友軟體遇到房仲",
    text:
      "跟交友軟體認識的男生聊了三個禮拜。\n\n昨天終於約出來見面。\n\n他問我喜歡兩房還是三房。\n\n我以為他在暗示我們的未來。\n\n結果他真的開始介紹預售屋。",
    authorId: "pb_024",
    topicTag: "D01",
    extraTags: ["D14"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_05",
    threadRules: [],
  },
  {
    id: "V06",
    title: "媽媽的 AI 技術",
    text:
      "我媽最近學會用 AI 修圖。\n\n她把全家福裡的爸爸修成偶像劇男主角。\n\n我爸現在拒絕跟她講話。",
    authorId: "pb_031",
    topicTag: "D15",
    extraTags: ["D11"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_06",
    threadRules: [],
  },
  {
    id: "V07",
    title: "公司的免費福利",
    text:
      "公司宣布新增員工福利：\n\n每天下午三點可以自由閉眼休息五分鐘。\n\n但不能趴下，也不能離開座位。\n\n我們公司是幼兒園還是監獄？",
    authorId: "pb_044",
    topicTag: "D03",
    extraTags: [],
    dayParts: ["noon", "afternoon"],
    season: "all",
    imageId: "viral_07",
    threadRules: [],
  },
  {
    id: "V08",
    title: "健身房的神秘阿伯",
    text:
      "健身房有個阿伯每天穿牛仔褲、皮帶、拖鞋來練。\n\n昨天看他硬舉 180 公斤。\n\n練完接電話說等等要去收房租。\n\n突然覺得自己沒有任何贏他的地方。",
    authorId: "pb_003",
    topicTag: "D07",
    extraTags: ["D22"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_08",
    threadRules: [],
  },
  {
    id: "V09",
    title: "台灣人的颱風哲學",
    text:
      "我爸說颱風天很危險，叫全家不要出門。\n\n五分鐘後他拿著機車鑰匙說要去看海浪有多大。",
    authorId: "pb_048",
    topicTag: "D21",
    extraTags: ["D15"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "summer",
    imageId: "viral_09",
    threadRules: [],
  },
  {
    id: "V10",
    title: "婚禮上的前任",
    text:
      "昨天參加朋友婚禮，發現新郎的前女友坐在主桌附近。\n\n大家都以為有瓜。\n\n結果她是新娘找來的婚禮攝影師。\n\n她還負責拍新郎哭的特寫。",
    authorId: "pb_070",
    topicTag: "D01",
    extraTags: ["D22"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_10",
    threadRules: [],
  },
  {
    id: "V11",
    title: "叫車司機的人生指導",
    text:
      "剛剛叫車，司機問我幾歲、薪水多少、有沒有男朋友。\n\n下車前他說：「妳這個條件不要太挑。」\n\n我花了 285 元被陌生男性檢討人生。",
    authorId: "pb_004",
    topicTag: "D13",
    extraTags: ["D01"],
    dayParts: ["early_evening", "evening", "late_night"],
    season: "all",
    imageId: "viral_11",
    threadRules: ["d02_actor_rules"],
  },
  {
    id: "V12",
    title: "爸爸的退休生活",
    text:
      "我爸退休後開始經營影音頻道。\n\n每天拍自己去市場買菜、回家煮飯。\n\n現在訂閱破五萬。\n\n昨天我請他幫忙拿包裹，他說下午有拍攝行程。",
    authorId: "pb_089",
    topicTag: "D15",
    extraTags: ["D20"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_12",
    threadRules: [],
  },
  {
    id: "V13",
    title: "夜市老闆的情緒勒索",
    text:
      "夜市玩射氣球，一百塊十發。\n\n我九發都沒中。\n\n老闆看不下去，直接送我一隻娃娃。\n\n他說：「妹妹妳不要再玩了，我看了壓力很大。」",
    authorId: "pb_016",
    topicTag: "D22",
    extraTags: ["D12"],
    dayParts: ["early_evening", "evening", "late_night"],
    season: "all",
    imageId: "viral_13",
    threadRules: [],
  },
  {
    id: "V14",
    title: "前男友的募資計畫",
    text:
      "分手三年的前男友突然傳訊息給我。\n\n「最近好嗎？其實一直很想妳。」\n\n我差點心軟。\n\n下一句是他的創業募資連結。",
    authorId: "pb_038",
    topicTag: "D01",
    extraTags: ["D05"],
    dayParts: ["early_evening", "evening", "late_night"],
    season: "all",
    imageId: "viral_14",
    threadRules: ["d05_rules"],
  },
  {
    id: "V15",
    title: "鄰居家的狗比我有錢",
    text:
      "鄰居家的狗每個月洗澡美容 4000 元、吃鮮食 6000 元，每年還有健康檢查。\n\n我昨天剪頭髮 350 元，嫌太貴。\n\n投胎果然比努力重要。",
    authorId: "pb_013",
    topicTag: "D16",
    extraTags: ["D05"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_15",
    threadRules: [],
  },
  {
    id: "V16",
    title: "相親市場的奇葩條件",
    text:
      "親戚介紹一個男生給我，說他有車有房，不菸不酒，沒有不良嗜好。\n\n見面後發現車是他爸的，房是他媽的。\n\n不菸不酒是因為媽媽不准。\n\n今年 38 歲。",
    authorId: "pb_097",
    topicTag: "D01",
    extraTags: ["D15"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_16",
    threadRules: ["d02_actor_rules"],
  },
  {
    id: "V17",
    title: "阿嬤的戀愛價值觀",
    text:
      "跟阿嬤說我被男生已讀不回。\n\n阿嬤說：「以前我們寫信，等一個月都沒差。」\n\n我說現在手機很方便欸。\n\n阿嬤：「啊妳就再找一個啊，手機不是很方便？」",
    authorId: "pb_033",
    topicTag: "D15",
    extraTags: ["D01"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_17",
    threadRules: [],
  },
  {
    id: "V18",
    title: "便利商店的社會性死亡",
    text:
      "剛剛去超商買保險套、衛生紙跟香蕉。\n\n店員看了我一眼。\n\n問我要不要加購巧克力。\n\n不知道為什麼，我覺得他比我還期待今晚。",
    authorId: "pb_058",
    topicTag: "D22",
    extraTags: ["D24"],
    dayParts: ["early_evening", "evening", "late_night"],
    season: "all",
    imageId: "viral_18",
    threadRules: [],
  },
  {
    id: "V19",
    title: "主管發現員工的 Threads",
    text:
      "昨天在脆上抱怨主管很愛開沒意義的會議。\n\n今天主管開了一場會。\n\n討論員工為什麼覺得會議沒有意義。\n\n開了兩個小時。",
    authorId: "pb_088",
    topicTag: "D03",
    extraTags: ["D20"],
    dayParts: ["afternoon", "early_evening", "evening"],
    season: "all",
    imageId: "viral_19",
    threadRules: [],
  },
  {
    id: "V20",
    title: "台灣媽媽的通膨觀念",
    text:
      "我媽一直說現在年輕人存不到錢，是因為太愛喝咖啡。\n\n我問她當年買房多少錢。\n\n她說 180 萬。\n\n我問她現在那間值多少。\n\n她說 2300 萬。\n\n然後叫我不要轉移話題。",
    authorId: "pb_008",
    topicTag: "D15",
    extraTags: ["D05", "D14"],
    dayParts: [
      "morning",
      "noon",
      "afternoon",
      "early_evening",
      "evening",
      "late_night",
    ],
    season: "all",
    imageId: "viral_20",
    threadRules: ["d05_rules"],
  },
];

const VIRAL_BY_ID = new Map(CIRCLE_VIRAL_POSTS.map((post) => [post.id, post]));

export function circleViralPost(id: string): CircleViralPost | undefined {
  return VIRAL_BY_ID.get(id);
}

/** 爆文的 post_type_id 都是 V 開頭（M1 的部分唯一索引靠這個）。 */
export function isCircleViralPostTypeId(id: string): boolean {
  return /^V\d{2}$/.test(id);
}
