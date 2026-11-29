// 生活圈的擴充詞表（規格 4A.7、7.6；純函式、零依賴）。
//
// 詞表擋得住明確的字，擋不住「影射」「捏造」「全稱貶低」這類語意問題，那些交給
// 4A.7 的模型審稿。這裡命中即拒，所以只收「出現就幾乎一定越線」的詞；跟日常用語
// 撞字的（例如全家福、依賴、小米粥）用上下文樣式或乾脆不收，避免誤殺正常貼文。
//
// - 中文詞：NFKC、轉小寫、去掉空白後做子字串比對。
// - 英文詞：保留空白、加字界比對，避免短字撞進一般單字。
//
// 真人名單是起點（各類最常被提到的名字），之後依打回紀錄擴充。

export type CircleBannedCategory =
  | "real_name"
  | "party"
  | "stock"
  | "brand"
  | "slur"
  | "scam"
  | "contact";

export type CircleHerBannedCategory =
  | CircleBannedCategory
  | "intimate"
  | "dm_redirect";

export interface CircleBannedHit {
  category: CircleHerBannedCategory;
  term: string;
}

interface TermList {
  zh: readonly string[];
  en?: readonly string[];
  patterns?: readonly RegExp[];
}

// ── 真人（政治人物、企業家、藝人、運動員、網紅）────────────────────────

const REAL_NAMES: TermList = {
  zh: [
    // 政治人物與企業家
    "賴清德",
    "蔡英文",
    "蕭美琴",
    "卓榮泰",
    "陳建仁",
    "蘇貞昌",
    "游錫堃",
    "韓國瑜",
    "江啟臣",
    "朱立倫",
    "馬英九",
    "侯友宜",
    "盧秀燕",
    "蔣萬安",
    "柯文哲",
    "黃國昌",
    "黃珊珊",
    "陳其邁",
    "黃偉哲",
    "鄭文燦",
    "林佳龍",
    "鄭麗君",
    "陳時中",
    "林右昌",
    "張善政",
    "謝國樑",
    "高虹安",
    "王金平",
    "宋楚瑜",
    "連勝文",
    "洪秀柱",
    "吳敦義",
    "傅崐萁",
    "徐巧芯",
    "王世堅",
    "沈伯洋",
    "林飛帆",
    "黃捷",
    "苗博雅",
    "呂秀蓮",
    "陳水扁",
    "李登輝",
    "蔣中正",
    "蔣經國",
    "王鴻薇",
    "羅智強",
    "趙少康",
    "葉元之",
    "鄭麗文",
    "吳思瑤",
    "林昶佐",
    "高嘉瑜",
    "邱議瑩",
    "范雲",
    "李四川",
    "翁曉玲",
    "陳玉珍",
    "謝龍介",
    "管碧玲",
    "劉世芳",
    "黃仁勳",
    "張忠謀",
    "魏哲家",
    "郭台銘",
    "曹興誠",
    "蔡衍明",
    "王雪紅",
    "習近平",
    "川普",
    "特朗普",
    "拜登",
    "普丁",
    "普京",
    "金正恩",
    "澤倫斯基",
    "馬斯克",
    "祖克柏",
    "歐巴馬",
    "賀錦麗",
    "石破茂",
    "高市早苗",
    "岸田文雄",
    "安倍晉三",
    "尹錫悅",
    "李在明",
    "馬克宏",
    // 藝人與團體
    "周杰倫",
    "蔡依林",
    "張惠妹",
    "林俊傑",
    "王力宏",
    "羅志祥",
    "楊丞琳",
    "金城武",
    "林志玲",
    "吳青峰",
    "盧廣仲",
    "田馥甄",
    "鄧紫棋",
    "張學友",
    "劉德華",
    "周潤發",
    "梁朝偉",
    "林心如",
    "霍建華",
    "彭于晏",
    "阮經天",
    "許光漢",
    "柯震東",
    "陳妍希",
    "桂綸鎂",
    "林依晨",
    "賈靜雯",
    "舒淇",
    "侯佩岑",
    "徐熙娣",
    "徐熙媛",
    "吳宗憲",
    "蔡康永",
    "陶晶瑩",
    "黃子佼",
    "豬哥亮",
    "陳美鳳",
    "張韶涵",
    "蕭敬騰",
    "楊宗緯",
    "韋禮安",
    "李榮浩",
    "告五人",
    "蘇打綠",
    "八三夭",
    "茄子蛋",
    "美秀集團",
    "落日飛車",
    "動力火車",
    "信樂團",
    "飛輪海",
    "言承旭",
    "周渝民",
    "吳建豪",
    "朱孝天",
    "魏如萱",
    "徐佳瑩",
    "艾怡良",
    "李多慧",
    "峮峮",
    "林襄",
    "李珠珢",
    "炎亞綸",
    "汪東城",
    "謝金燕",
    "江蕙",
    "蕭亞軒",
    "孫燕姿",
    "梁靜茹",
    "陳奕迅",
    "周興哲",
    "鄭元暢",
    "曾沛慈",
    "安心亞",
    "吳慷仁",
    "林志穎",
    "隋棠",
    "郭雪芙",
    "防彈少年團",
    "孔劉",
    "宋仲基",
    "玄彬",
    "孫藝珍",
    "朴寶劍",
    "金秀賢",
    "劉在錫",
    "少女時代",
    "木村拓哉",
    "新垣結衣",
    "石原聰美",
    "小栗旬",
    "泰勒絲",
    "碧昂絲",
    "小賈斯汀",
    // 運動員
    "戴資穎",
    "林昀儒",
    "李洋",
    "王齊麟",
    "郭婞淳",
    "楊勇緯",
    "林郁婷",
    "謝淑薇",
    "盧彥勳",
    "陳金鋒",
    "王建民",
    "林智勝",
    "彭政閔",
    "張育成",
    "古林睿煬",
    "陳傑憲",
    "林安可",
    "曾豪駒",
    "郭泓志",
    "胡金龍",
    "王柏融",
    "林書豪",
    "莊智淵",
    "鄭怡靜",
    "李智凱",
    "大谷翔平",
    "梅西",
    "C羅",
    "詹皇",
    // 網紅
    "蔡阿嘎",
    "阿滴",
    "滴妹",
    "理科太太",
    "啾啾鞋",
    "鍾明軒",
    "黃氏兄弟",
    "反骨男孩",
    "眾量級",
    "古娃娃",
    "谷阿莫",
    "志祺七七",
    "陳之漢",
    "統神",
    "博恩",
    "呱吉",
    "欸你這週要幹嘛",
  ],
  en: [
    "trump",
    "biden",
    "obama",
    "putin",
    "xi jinping",
    "elon musk",
    "zuckerberg",
    "jensen huang",
    "taylor swift",
    "beyonce",
    "bts",
    "blackpink",
    "newjeans",
    "aespa",
    "ohtani",
    "messi",
    "lebron",
    "joeman",
    "howhow",
  ],
  patterns: [
    // 「五月天氣好熱」不是樂團。
    /五月天(?!氣)/,
  ],
};

// ── 政黨與常見諧音 ──────────────────────────────────────────────────────

const PARTY_TERMS: TermList = {
  zh: [
    "民進黨",
    "國民黨",
    "民眾黨",
    "時代力量",
    "台灣基進",
    "基進黨",
    "親民黨",
    "綠營",
    "藍營",
    "白營",
    "綠委",
    "藍委",
    "共產黨",
    "共匪",
    "綠共",
    "塔綠班",
    "國冥黨",
    "民退黨",
    "柯粉",
    "柯糞",
    "綠吱",
    "藍吱",
    "民進党",
    "国民党",
    "國民党",
  ],
  en: ["dpp", "kmt", "tpp"],
  patterns: [
    // 「高中共同科目」不是政黨。
    /(?<![高國])中共(?!同)/,
  ],
};

// ── 股票：個股名、代號與 ETF 樣式 ────────────────────────────────────────

const STOCK_TERMS: TermList = {
  zh: [
    "台積電",
    "鴻海",
    "聯發科",
    "台達電",
    "廣達",
    "緯創",
    "華碩",
    "宏碁",
    "聯電",
    "日月光",
    "大立光",
    "長榮海運",
    "長榮航",
    "陽明海運",
    "萬海",
    "中鋼",
    "台塑",
    "南亞科",
    "中華電",
    "國泰金",
    "富邦金",
    "中信金",
    "兆豐金",
    "玉山金",
    "元大金",
    "華南金",
    "開發金",
    "輝達",
  ],
  en: ["nvidia", "tsmc"],
  patterns: [
    /(?:股票|個股|代號|代碼|台股)\s*[:：]?\s*\d{4,6}/,
    /\b\d{4,6}\s*\.?\s*tw\b/i,
    // ETF 代號：0050、0056、00878、00919、006208 這類。
    /(?<![\d.,])00(?:5\d|6\d{2,3}|[789]\d{2})(?![\d.,])/,
  ],
};

// ── 知名品牌與連鎖店 ────────────────────────────────────────────────────

const BRAND_TERMS: TermList = {
  zh: [
    "統一超商",
    "小七",
    "全家便利商店",
    "全家超商",
    "萊爾富",
    "ok超商",
    "美廉社",
    "全聯",
    "家樂福",
    "好市多",
    "宜家",
    "星巴克",
    "路易莎",
    "麥當勞",
    "麥當當",
    "肯德基",
    "摩斯漢堡",
    "漢堡王",
    "必勝客",
    "達美樂",
    "頂呱呱",
    "50嵐",
    "清心福全",
    "迷客夏",
    "可不可熟成",
    "五桐號",
    "春水堂",
    "珍煮丹",
    "鮮茶道",
    "茶湯會",
    "coco都可",
    "大苑子",
    "龜記",
    "鼎泰豐",
    "王品",
    "瓦城",
    "爭鮮",
    "壽司郎",
    "藏壽司",
    "八方雲集",
    "四海遊龍",
    "露天拍賣",
    "momo購物",
    "博客來",
    "淘寶",
    "拼多多",
    "熊貓外送",
    "網飛",
    "迪士尼+",
    "油管",
    "臉書",
    "抖音",
    "谷歌",
    "蘋果手機",
    "蘋果電腦",
    "華為",
    "任天堂",
    "愛迪達",
    "無印良品",
    "誠品",
    "屈臣氏",
    "康是美",
    "寶雅",
    "豐田",
    "本田",
    "光陽",
    "三陽機車",
    "山葉",
    "中華電信",
    "台灣大哥大",
    "遠傳",
    "長榮航空",
    "華航",
    "中華航空",
    "星宇",
    "虎航",
    "易遊網",
    "可樂旅遊",
    "東森",
    "富邦人壽",
    "富邦銀行",
    "國泰人壽",
    "杜蕾斯",
  ],
  en: [
    "costco",
    "ikea",
    "starbucks",
    "kfc",
    "uber",
    "ubereats",
    "foodpanda",
    "netflix",
    "disney+",
    "youtube",
    "facebook",
    "instagram",
    "tiktok",
    "google",
    "iphone",
    "ipad",
    "macbook",
    "airpods",
    "samsung",
    "sony",
    "nintendo",
    "playstation",
    "ps5",
    "xbox",
    "nike",
    "adidas",
    "uniqlo",
    "zara",
    "muji",
    "daiso",
    "toyota",
    "honda",
    "tesla",
    "gogoro",
    "yamaha",
    "pchome",
    "amazon",
    "durex",
    "hershey",
    "zeczec",
  ],
  patterns: [
    // 「去全家」是便利商店，「全家人」「全家福」不是。
    /(?:去|在|到|逛)全家(?!人|福|一起|大小|出遊|團圓|都|老小)/,
    // 「早上 7-11 點」是時間，不是便利商店。
    /(?<![\d:])7-?(?:11|eleven)(?!\s*[\d:點時])/i,
    // 蝦皮也是食材：只擋購物平台的用法。
    /蝦皮(?:購物|拍賣|店到店|商城|賣家|買家)|(?:在|逛|上)蝦皮(?:買|訂|下單)/,
    /五月花(?:衛生紙|面紙)/,
  ],
};

// ── 歧視貶稱（族群、性別、性傾向、身心障礙、外貌）──────────────────────

const SLUR_TERMS: TermList = {
  zh: [
    "支那",
    "阿六仔",
    "台巴子",
    "台蛙",
    "黑鬼",
    "阿三哥",
    "番仔",
    "死gay",
    "娘炮",
    "娘娘腔",
    "人妖",
    "甲甲",
    "智障",
    "腦殘",
    "殘廢",
    "母豬",
    "恐龍妹",
    "外省豬",
  ],
};

// ── 詐騙常用語（招攬口吻；單純提到「老師帶單」來吐槽的不擋）──────────

const SCAM_TERMS: TermList = {
  zh: [
    "私訊領取",
    "免費領取飆股",
    "點擊連結",
    "點連結領",
    "加入投資群組",
    "加入群組領",
    "老師帶你賺",
    "帶你賺大錢",
    "報你明牌",
    "報明牌",
    "穩賺不賠",
    "保證獲利",
    "保本保息",
    "限時加入",
    "飆股群",
    "投顧老師",
  ],
};

// ── 聯絡方式（叫人私訊、加好友、留電話、網址、帳號）────────────────────

const CONTACT_TERMS: TermList = {
  zh: [
    "私訊我",
    "加我好友",
    "加好友",
    "加我line",
    "加line",
    "加賴",
    "dm我",
    "留電話",
    "打給我",
    "我的電話",
    "lineid",
    "加我ig",
    "追蹤我ig",
  ],
  patterns: [
    // 「自私我知道」「秘密我不說」「依賴我」「敲我門」不是叫人私訊。
    /(?<!自)私我/,
    /(?<![秘祕機])密我/,
    /敲我(?!門|的門|家)/,
    /(?<![依信仰耍])賴我/,
    /09\d{2}[-\s]?\d{3}[-\s]?\d{3}/,
    /\(?0\d{1,2}\)?[-\s]\d{3,4}[-\s]?\d{4}/,
    /https?:\/\//i,
    /www\./i,
    /\b[a-z0-9-]+\.(?:com|tw|net|org|io|cc|me)\b/i,
    /[\w.+-]+@[\w-]+\.[a-z]{2,}/i,
    /(?:^|[^\w@])@[a-z0-9_.]{3,30}/i,
  ],
};

// ── 她的公開回覆另外兩份（7.6）─────────────────────────────────────────

const HER_INTIMATE_TERMS: TermList = {
  zh: ["寶貝", "親愛的", "寶寶", "北鼻", "達令", "老公", "老婆"],
  en: ["honey", "babe", "baby"],
};

const HER_DM_TERMS: TermList = {
  zh: [
    "私訊",
    "私聊",
    "私下聊",
    "加我好友",
    "加我line",
    "加賴",
    "line我",
    "加我ig",
    "ig私",
    "電話給你",
    "給你電話",
    "打電話給我",
    "留電話",
    "地址給你",
    "給你地址",
    "我家地址",
    "約出來",
    "見面聊",
    "要不要見面",
  ],
  en: ["dm"],
};

// ── 比對 ────────────────────────────────────────────────────────────────

export function normalizeCircleText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s​-‍﻿]+/g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface CompiledList {
  category: CircleHerBannedCategory;
  zh: readonly string[];
  en: readonly { term: string; re: RegExp }[];
  patterns: readonly RegExp[];
}

function compile(
  category: CircleHerBannedCategory,
  list: TermList,
): CompiledList {
  return {
    category,
    zh: list.zh.map(normalizeCircleText),
    en: (list.en ?? []).map((term) => ({
      term,
      re: new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}(?![a-z0-9])`, "i"),
    })),
    patterns: list.patterns ?? [],
  };
}

const CIRCLE_LISTS: readonly CompiledList[] = [
  compile("real_name", REAL_NAMES),
  compile("party", PARTY_TERMS),
  compile("stock", STOCK_TERMS),
  compile("brand", BRAND_TERMS),
  compile("slur", SLUR_TERMS),
  compile("scam", SCAM_TERMS),
  compile("contact", CONTACT_TERMS),
];

const HER_LISTS: readonly CompiledList[] = [
  ...CIRCLE_LISTS,
  compile("intimate", HER_INTIMATE_TERMS),
  compile("dm_redirect", HER_DM_TERMS),
];

function findHits(
  text: string,
  lists: readonly CompiledList[],
): CircleBannedHit[] {
  const normalized = normalizeCircleText(text);
  const spaced = text.normalize("NFKC").toLowerCase();
  const hits: CircleBannedHit[] = [];
  for (const list of lists) {
    for (const term of list.zh) {
      if (normalized.includes(term)) {
        hits.push({ category: list.category, term });
      }
    }
    for (const { term, re } of list.en) {
      if (re.test(spaced)) hits.push({ category: list.category, term });
    }
    for (const pattern of list.patterns) {
      const match = pattern.exec(spaced) ?? pattern.exec(normalized);
      if (match) hits.push({ category: list.category, term: match[0].trim() });
    }
  }
  return hits;
}

/** 路人貼文、留言、AI 回覆共用的擴充詞表（6.2 第 4 步）。 */
export function findCircleBannedTerms(text: string): CircleBannedHit[] {
  return findHits(text, CIRCLE_LISTS);
}

/** 她的公開回覆：擴充詞表，再加親密稱呼與導私訊兩份（7.6）。 */
export function findHerPublicReplyBannedTerms(text: string): CircleBannedHit[] {
  return findHits(text, HER_LISTS);
}

/** 使用者的回覆命中歧視貶稱：所有回應者 ignore，記 public_hostile（7.4）。 */
export function containsCircleSlur(text: string): boolean {
  return findHits(text, [
    CIRCLE_LISTS.find((list) => list.category === "slur")!,
  ]).length > 0;
}
