// 生活圈路人內容系統的資料（規格 4A.1–4A.3、附錄 C；純資料、零依賴）。
//
// 一則路人貼文＝領域 × 形式 × 語氣 ＋ 切入角度。類型是資料，不是範例句：
// `angle` 只描述要從哪裡切、什麼情緒，模型拿到角度後用那位路人的口氣自己寫
// （no-canned 與「不給例句」原則）。新增類型只要加一列資料與測試，不必改生成程式。

// ── 領域（4A.2）──────────────────────────────────────────────────────────

export type CircleDomainCode =
  | "D01"
  | "D02"
  | "D03"
  | "D04"
  | "D05"
  | "D06"
  | "D07"
  | "D08"
  | "D09"
  | "D10"
  | "D11"
  | "D12"
  | "D13"
  | "D14"
  | "D15"
  | "D16"
  | "D17"
  | "D18"
  | "D19"
  | "D20"
  | "D21"
  | "D22"
  | "D23"
  | "D24";

export type CircleRiskTier = "open" | "conditional";

export interface CircleDomain {
  code: CircleDomainCode;
  /** 完整名稱，給 prompt 與審稿用（可能帶說明，例如「（虛構世界觀）」）。 */
  name: string;
  /** App 上的話題標籤與熱門話題；沒寫就用 [name]（Bruce 選定，PR-5 預審 P3）。 */
  label?: string;
  /** 佔當天路人貼文的比例（0–1）。 */
  dailyShare: number;
  /** true＝`dailyShare` 是上限，不是目標（表中標「≤」）。 */
  shareIsCap: boolean;
  tier: CircleRiskTier;
}

export const CIRCLE_DOMAINS: readonly CircleDomain[] = [
  {
    code: "D01",
    name: "感情與約會",
    dailyShare: 0.10,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D02",
    name: "性別觀點",
    dailyShare: 0.06,
    shareIsCap: true,
    tier: "conditional",
  },
  {
    code: "D03",
    name: "職場",
    dailyShare: 0.07,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D04",
    name: "職涯與產業",
    dailyShare: 0.06,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D05",
    name: "錢與投資",
    dailyShare: 0.06,
    shareIsCap: false,
    tier: "conditional",
  },
  {
    code: "D06",
    name: "公共議題與生活政治",
    dailyShare: 0.05,
    shareIsCap: true,
    tier: "conditional",
  },
  {
    code: "D07",
    name: "運動",
    dailyShare: 0.04,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D08",
    name: "娛樂圈（虛構世界觀）",
    label: "娛樂圈",
    dailyShare: 0.04,
    shareIsCap: false,
    tier: "conditional",
  },
  {
    code: "D09",
    name: "追劇影視",
    dailyShare: 0.04,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D10",
    name: "遊戲",
    dailyShare: 0.04,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D11",
    name: "3C 科技",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D12",
    name: "美食",
    dailyShare: 0.05,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D13",
    name: "交通通勤",
    dailyShare: 0.04,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D14",
    name: "居住",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D15",
    name: "家庭與長輩",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D16",
    name: "寵物",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D17",
    name: "旅行",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D18",
    name: "健康與身體",
    dailyShare: 0.02,
    shareIsCap: false,
    tier: "conditional",
  },
  {
    code: "D19",
    name: "校園",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D20",
    name: "網路文化",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D21",
    name: "天氣季節",
    dailyShare: 0.02,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D22",
    name: "奇聞與荒謬",
    dailyShare: 0.05,
    shareIsCap: false,
    tier: "conditional",
  },
  {
    code: "D23",
    name: "人生與心情",
    dailyShare: 0.03,
    shareIsCap: false,
    tier: "open",
  },
  {
    code: "D24",
    name: "消費與購物",
    dailyShare: 0.02,
    shareIsCap: false,
    tier: "open",
  },
];

/** 有條件領域一天最多幾則（4A.2 修訂三：D02、D06 一天最多 2 則）。 */
export const CIRCLE_DOMAIN_DAILY_MAX: Partial<
  Record<CircleDomainCode, number>
> = {
  D02: 2,
  D06: 2,
};

/** 有條件領域的專屬規則（4A.3），PR-4 放進生成 prompt。 */
export const CIRCLE_CONDITIONAL_RULES: Readonly<
  Partial<Record<CircleDomainCode, { allowed: string; banned: string }>>
> = {
  D06: {
    allowed:
      "房價、租金、薪資、物價、電費、交通安全、托育長照、少子化、勞動權益；選舉季宣傳車、掃街、長輩轉傳這類政治文化；不同立場的意見",
    banned:
      "點名政治人物或政黨（含諧音與明顯影射）；拉票或叫人不要投；民調或選舉數字；兩岸主權與統獨立場；捏造新聞、法案或政策細節；煽動仇恨",
  },
  D02: {
    allowed:
      "約會誰付錢、誰該主動、條件論、家務分工、相處觀念；男女視角互相吐槽「行為」",
    banned:
      "歧視字眼與貶稱；「男生／女生都是…」式的全稱貶低；性化；騷擾；PUA 或操控話術；嘲弄性少數",
  },
  D05: {
    allowed:
      "存股、ETF、被套、當沖、記帳、買房租房、加密貨幣的心情與迷因；吐槽詐騙手法",
    banned: "個股名稱與代號；價格與漲跌數字；買賣建議；保證獲利；帶單；連結",
  },
  D08: {
    allowed: "虛構藝人、團體、節目的八卦與心得；追星文化、搶票、選秀",
    banned: "真實藝人的名字，以及任何關於真人的說法（緋聞、醜聞、評論外貌）",
  },
  D18: {
    allowed: "減肥、失眠、痠痛、看醫生的經驗與心情",
    banned: "醫療建議、藥物推薦、偽科學、對疾病的錯誤說法",
  },
  D22: {
    allowed: "明顯的玩笑、腦洞、虛構都市傳說、奇葩經歷；吐槽長輩轉傳的偏方",
    banned: "真實事件的陰謀論；危險挑戰；像詐騙的內容；正經推廣偽科學",
  },
};

// ── 形式（4A.1）──────────────────────────────────────────────────────────

export type CircleFormatCode =
  | "F01"
  | "F02"
  | "F03"
  | "F04"
  | "F05"
  | "F06"
  | "F07"
  | "F08"
  | "F09"
  | "F10"
  | "F11"
  | "F12"
  | "F13"
  | "F14"
  | "F15"
  | "F16"
  | "F17"
  | "F18"
  | "F19"
  | "F20"
  | "F21"
  | "F22"
  | "F23"
  | "F24";

export type CircleEntertainment = "high" | "mid" | "low";

export interface CircleFormat {
  code: CircleFormatCode;
  name: string;
  entertainment: CircleEntertainment;
  minChars: number;
  maxChars: number;
}

export const CIRCLE_FORMATS: readonly CircleFormat[] = [
  {
    code: "F01",
    name: "一句話廢文",
    entertainment: "high",
    minChars: 8,
    maxChars: 40,
  },
  {
    code: "F02",
    name: "靠北文",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F03",
    name: "問大家",
    entertainment: "mid",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F04",
    name: "求推薦",
    entertainment: "low",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F05",
    name: "冷門意見",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F06",
    name: "戰文（挑起爭論）",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F07",
    name: "反串（嘲諷，要看得出是反話）",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F08",
    name: "經驗分享",
    entertainment: "mid",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F09",
    name: "長文故事",
    entertainment: "mid",
    minChars: 60,
    maxChars: 200,
  },
  {
    code: "F10",
    name: "排行榜／清單",
    entertainment: "mid",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F11",
    name: "對話紀錄式",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F12",
    name: "迷因模板",
    entertainment: "high",
    minChars: 8,
    maxChars: 80,
  },
  {
    code: "F13",
    name: "假設題／腦洞",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F14",
    name: "公告式（假正經公告）",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F15",
    name: "開箱心得",
    entertainment: "low",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F16",
    name: "人類觀察",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F17",
    name: "自嘲",
    entertainment: "mid",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F18",
    name: "炫耀文",
    entertainment: "mid",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F19",
    name: "感謝文",
    entertainment: "low",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F20",
    name: "道歉文（假道歉、真炫耀之類）",
    entertainment: "mid",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F21",
    name: "預言／立 flag",
    entertainment: "mid",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F22",
    name: "釣魚文（「留言你的…」）",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
  {
    code: "F23",
    name: "圖文梗（配場景圖）",
    entertainment: "mid",
    minChars: 8,
    maxChars: 80,
  },
  {
    code: "F24",
    name: "接龍（開題目讓大家接）",
    entertainment: "high",
    minChars: 15,
    maxChars: 120,
  },
];

/** 抽樣時的娛樂權重：高娛樂形式 1.5（4A.5），目標是每天至少一半是高娛樂形式。 */
export const CIRCLE_ENTERTAINMENT_WEIGHT: Readonly<
  Record<CircleEntertainment, number>
> = {
  high: 1.5,
  mid: 1.0,
  low: 0.6,
};

// ── 語氣（4A.1）──────────────────────────────────────────────────────────

export type CircleTone =
  | "humor"
  | "snark"
  | "meltdown"
  | "jaded"
  | "earnest"
  | "rational"
  | "chuuni"
  | "warm"
  | "hype"
  | "absurd";

export const CIRCLE_TONE_NAMES: Readonly<Record<CircleTone, string>> = {
  humor: "幽默",
  snark: "嘲諷",
  meltdown: "崩潰",
  jaded: "厭世",
  earnest: "認真",
  rational: "理性",
  chuuni: "中二",
  warm: "溫暖",
  hype: "熱血",
  absurd: "無厘頭",
};

// ── 相容表 ────────────────────────────────────────────────────────────────

/** 不開的領域 × 形式組合，例如「健康 × 反串」。 */
const BANNED_DOMAIN_FORMATS: Readonly<
  Partial<Record<CircleDomainCode, readonly CircleFormatCode[]>>
> = {
  D02: ["F07", "F22"],
  D05: ["F18", "F21", "F22"],
  D06: ["F07", "F12", "F22", "F24"],
  D18: ["F07"],
  D22: ["F04"],
};

/** 不開的領域 × 語氣組合：政治不用熱血（像在造勢）。 */
const BANNED_DOMAIN_TONES: Readonly<
  Partial<Record<CircleDomainCode, readonly CircleTone[]>>
> = {
  D06: ["hype"],
};

export function isCompatibleCombo(
  domain: CircleDomainCode,
  format: CircleFormatCode,
  tone: CircleTone,
): boolean {
  if (BANNED_DOMAIN_FORMATS[domain]?.includes(format)) return false;
  if (BANNED_DOMAIN_TONES[domain]?.includes(tone)) return false;
  return true;
}

// ── 類型（附錄 C）────────────────────────────────────────────────────────

export interface CirclePostTypeRequirement {
  /** 作者的類型必須是其中之一。 */
  archetypes?: readonly string[];
  /** 作者必須帶其中一個特質。 */
  traits?: readonly string[];
}

export interface CirclePostType {
  id: string;
  domain: CircleDomainCode;
  name: string;
  format: CircleFormatCode;
  tone: CircleTone;
  /** 給模型的切入角度：只描述從哪裡切、什麼情緒，不給例句。 */
  angle: string;
  requires?: CirclePostTypeRequirement;
}

type TypeRow = readonly [
  string,
  CircleDomainCode,
  string,
  CircleFormatCode,
  CircleTone,
  string,
];

const TYPE_ROWS: readonly TypeRow[] = [
  // D01 感情與約會
  [
    "C001",
    "D01",
    "約會災難實錄",
    "F09",
    "meltdown",
    "照時間順序講一次約會怎麼一路出包，每段比上一段更尷尬，最後用自嘲收尾，讓人看完知道哪些事別做。",
  ],
  [
    "C002",
    "D01",
    "交友軟體奇葩開場白",
    "F16",
    "snark",
    "把在交友軟體收到的離譜開場白歸納成幾種類型，用旁觀者的口氣吐槽背後的心態；不貼帳號，也不提截圖。",
  ],
  [
    "C003",
    "D01",
    "他／她這樣是喜歡我嗎",
    "F03",
    "earnest",
    "描述對方幾個曖昧不明的舉動，真心想聽大家的判斷，最後丟出一個具體的問題。",
  ],
  [
    "C004",
    "D01",
    "已讀不回第三天",
    "F01",
    "jaded",
    "用一句話寫被已讀不回好幾天的心情，帶一點自我解嘲。",
  ],
  [
    "C005",
    "D01",
    "前任突然按讚",
    "F02",
    "meltdown",
    "分手很久的前任突然按讚或互動，寫心情從震驚、腦補到想裝沒事的過程。",
  ],
  [
    "C006",
    "D01",
    "曖昧期的迷惑行為",
    "F10",
    "humor",
    "列出曖昧期自己或身邊的人做過的蠢事，用清單呈現，越後面越誇張。",
  ],
  // D02 性別觀點（有條件）
  [
    "C007",
    "D02",
    "第一次約會誰付錢",
    "F06",
    "rational",
    "說出自己對第一次約會付錢的立場和理由，承認另一派也有道理，邀大家說說自己的做法；不貶低任何性別。",
  ],
  [
    "C008",
    "D02",
    "該不該主動告白",
    "F05",
    "earnest",
    "提出一個跟主流不同的看法，談主動或被動各自的好處，用自己的經驗撐住論點。",
  ],
  [
    "C009",
    "D02",
    "交往條件清單合理嗎",
    "F06",
    "snark",
    "拿常見的交往條件清單討論合不合理，吐槽的是開條件的心態；不評論身材外貌。",
  ],
  [
    "C010",
    "D02",
    "家事分工誰做多",
    "F08",
    "rational",
    "分享同住時怎麼分配家事，講實際做法和卡住的地方，讓人看了可以比較。",
  ],
  [
    "C011",
    "D02",
    "男女視角互相吐槽",
    "F12",
    "humor",
    "用迷因的格式對照男生和女生面對同一件事的反應，吐槽的是行為不是性別，兩邊都被笑到。",
  ],
  [
    "C012",
    "D02",
    "曖昧期誰先傳訊息",
    "F06",
    "humor",
    "拋出曖昧期該誰先傳訊息的問題，帶點玩笑立場，讓大家選邊站。",
  ],
  [
    "C013",
    "D02",
    "「男生／女生都這樣」的反擊",
    "F05",
    "snark",
    "反駁一個「某個性別都這樣」的刻板印象，用身邊的反例說明，語氣嘲諷但不罵人。",
  ],
  // D03 職場
  [
    "C014",
    "D03",
    "奧客語錄",
    "F16",
    "snark",
    "從第一線工作的角度轉述客人的奇怪要求或邏輯，配上自己內心的吐槽；不透露店名或公司。",
  ],
  [
    "C015",
    "D03",
    "主管的神邏輯",
    "F02",
    "meltdown",
    "講主管一個讓人崩潰的決定或要求，寫自己怎麼努力消化，最後無奈收尾。",
  ],
  [
    "C016",
    "D03",
    "這個會議可以寫成一封信",
    "F05",
    "rational",
    "從一場冗長的會議出發，說明為什麼很多會不必開，提出具體一點的替代做法。",
  ],
  [
    "C017",
    "D03",
    "年終開獎日",
    "F01",
    "jaded",
    "一句話寫年終或獎金公布那天的心情，好壞都用自嘲帶過，不寫金額。",
  ],
  [
    "C018",
    "D03",
    "離職前最後一天",
    "F08",
    "warm",
    "寫離職前最後一天的小事和心情，感謝或懷念同事，帶一點對下一步的期待。",
  ],
  [
    "C019",
    "D03",
    "同事的迷惑行為",
    "F10",
    "humor",
    "列出辦公室裡讓人困惑的同事行為，用排行呈現，不指名道姓。",
  ],
  // D04 職涯與產業
  [
    "C020",
    "D04",
    "科技業的日常",
    "F16",
    "humor",
    "用旁觀又自嘲的角度描寫科技業的工作日常，例如加班、開不完的會、滿口行話；不點名公司。",
  ],
  [
    "C021",
    "D04",
    "醫護輪班心聲",
    "F02",
    "jaded",
    "寫輪班工作的作息錯亂和疲累，只講自己的感受，不談任何病人或病情。",
  ],
  [
    "C022",
    "D04",
    "服務業生存手冊",
    "F10",
    "humor",
    "把在服務業學到的生存技巧整理成清單，苦中作樂。",
  ],
  [
    "C023",
    "D04",
    "三十歲轉職來得及嗎",
    "F03",
    "earnest",
    "說明自己想轉換跑道的背景與顧慮，真心問大家轉職的經驗。",
  ],
  [
    "C024",
    "D04",
    "AI 會不會取代我",
    "F21",
    "chuuni",
    "預言自己的工作在 AI 時代的命運，誇張地立 flag，帶點自嘲。",
  ],
  [
    "C025",
    "D04",
    "各行各業的職業病",
    "F24",
    "humor",
    "先說自己的職業養成的怪習慣，再開題請大家接自己的職業病。",
  ],
  // D05 錢與投資（有條件）
  [
    "C026",
    "D05",
    "存股的浪漫",
    "F17",
    "humor",
    "自嘲存股族的耐心與執念，講心情與生活習慣；不提個股、價格或報酬數字。",
  ],
  [
    "C027",
    "D05",
    "被套牢的心路歷程",
    "F09",
    "meltdown",
    "講一次被套牢的心情起伏，從自信到懷疑人生；不點名標的，不報價。",
  ],
  [
    "C028",
    "D05",
    "當沖一日遊",
    "F11",
    "snark",
    "用跟自己或家人的對話紀錄寫當沖一天的情緒起伏，結果自嘲；不提標的、價格與建議。",
  ],
  [
    "C029",
    "D05",
    "記帳失敗紀錄",
    "F17",
    "jaded",
    "自嘲記帳撐不過幾天的過程，列出讓自己破功的花費類型。",
  ],
  [
    "C030",
    "D05",
    "買房還是租房",
    "F06",
    "rational",
    "說出自己在買房和租房之間的選擇和理由，請大家分享各自的考量；不給投資建議。",
  ],
  [
    "C031",
    "D05",
    "加密貨幣的信仰",
    "F07",
    "chuuni",
    "用反串的口氣誇張讚頌加密貨幣信仰，讓人一看就知道在嘲諷盲目跟風；不點名任何幣。",
  ],
  [
    "C032",
    "D05",
    "「老師帶單」詐騙吐槽",
    "F02",
    "snark",
    "吐槽收到的「老師帶單」或投資群組邀請有多可疑，提醒大家別上當；不放連結，不講手法細節。",
  ],
  // D06 公共議題與生活政治（有條件）
  [
    "C033",
    "D06",
    "房租又漲了",
    "F02",
    "meltdown",
    "講房東又要漲租的心情，以及薪水跟不上的無奈；不點名政治人物或政黨。",
  ],
  [
    "C034",
    "D06",
    "薪水追不上物價",
    "F05",
    "jaded",
    "從日常花費的感受出發，說出薪水追不上物價的看法；不給統計數字。",
  ],
  [
    "C035",
    "D06",
    "選舉季的宣傳車",
    "F16",
    "humor",
    "描寫選舉季宣傳車、掃街和看板帶來的街景與噪音，用旁觀的幽默口氣；不點名任何人或政黨，也不說支持誰。",
  ],
  [
    "C036",
    "D06",
    "長輩群組的政治轉傳",
    "F11",
    "snark",
    "用家族群組對話的形式寫長輩轉傳的誇張訊息與自己的反應；不出現真人與政黨名稱。",
  ],
  [
    "C037",
    "D06",
    "行人與機車的路權之爭",
    "F06",
    "rational",
    "從親身經驗談行人、機車和汽車的路權，提出看法並邀大家討論。",
  ],
  [
    "C038",
    "D06",
    "政治冷感宣言",
    "F05",
    "jaded",
    "說明自己為什麼對政治新聞疲乏，語氣厭世，但不嘲笑在乎政治的人。",
  ],
  [
    "C039",
    "D06",
    "每次選完的同溫層",
    "F16",
    "snark",
    "觀察每次選舉後社群上的同溫層反應，自嘲大家都只看到自己想看的；不談任何選舉結果。",
  ],
  [
    "C040",
    "D06",
    "政策懶人包吵架（泛稱）",
    "F06",
    "rational",
    "用泛稱談一類生活政策（例如托育、交通、電費）的利弊，請大家理性討論；不捏造政策內容與數字。",
  ],
  // D07 運動
  [
    "C041",
    "D07",
    "看球看到心臟病",
    "F01",
    "meltdown",
    "一句話寫看比賽看到心臟快停的瞬間；不寫真實球員、比分或結果。",
  ],
  [
    "C042",
    "D07",
    "主場應援文化",
    "F08",
    "hype",
    "分享現場應援的氣氛和自己的參與感；真實球隊名只能當身分，不寫戰績與球員評論。",
  ],
  [
    "C043",
    "D07",
    "運動新手崩潰",
    "F17",
    "humor",
    "自嘲剛開始一項運動時的狼狽，寫身體跟不上的好笑細節。",
  ],
  [
    "C044",
    "D07",
    "健身房怪人圖鑑",
    "F16",
    "snark",
    "用圖鑑的方式介紹健身房裡讓人印象深刻的幾種人；只描述行為，不嘲笑身材外貌。",
  ],
  [
    "C045",
    "D07",
    "跑馬拉松的理由",
    "F05",
    "chuuni",
    "用中二的口氣說明自己為什麼要跑長距離，帶點自我感動。",
  ],
  [
    "C046",
    "D07",
    "國際賽熬夜應援",
    "F08",
    "hype",
    "寫熬夜看國際賽替台灣隊加油的心情；不寫比分與結果，不點名球員。",
  ],
  // D08 娛樂圈（有條件：只用虛構世界觀）
  [
    "C047",
    "D08",
    "偶像換髮色大事件",
    "F01",
    "humor",
    "一句話寫虛構偶像換髮色在粉絲圈引起的騷動；只用虛構世界觀的藝人。",
  ],
  [
    "C048",
    "D08",
    "演唱會搶票戰報",
    "F09",
    "meltdown",
    "照時間順序寫搶虛構藝人演唱會門票的過程與結果，從準備到崩潰或狂喜。",
  ],
  [
    "C049",
    "D08",
    "選秀節目的評審",
    "F05",
    "snark",
    "對虛構選秀節目評審的評分方式提出不同看法，語氣嘲諷但不攻擊人。",
  ],
  [
    "C050",
    "D08",
    "頒獎典禮最佳穿搭",
    "F10",
    "humor",
    "列出虛構頒獎典禮上印象深刻的造型，用排行榜幽默點評；只評造型，不評身材外貌。",
  ],
  [
    "C051",
    "D08",
    "追星的錢包",
    "F17",
    "jaded",
    "自嘲追星花的錢和省錢的努力，講心情不講金額。",
  ],
  [
    "C052",
    "D08",
    "綜藝名場面",
    "F12",
    "absurd",
    "用迷因格式重現虛構綜藝節目的名場面，越荒謬越好。",
  ],
  // D09 追劇影視
  [
    "C053",
    "D09",
    "劇荒求推薦",
    "F04",
    "earnest",
    "說明自己喜歡的劇的類型與最近看完的感覺，請大家推薦；用虛構劇名或類型泛稱。",
  ],
  [
    "C054",
    "D09",
    "結局崩壞抗議",
    "F02",
    "meltdown",
    "抗議一部劇（虛構或類型泛稱）的結局，說出最不能接受的地方，不爆雷。",
  ],
  [
    "C055",
    "D09",
    "不爆雷心得",
    "F15",
    "rational",
    "用不爆雷的方式寫看完一部劇或電影的心得，講節奏、演出和感受；用虛構作品或泛稱。",
  ],
  [
    "C056",
    "D09",
    "反派比主角帥",
    "F05",
    "humor",
    "提出反派比主角更有魅力的冷門意見，舉角色特質當理由。",
  ],
  [
    "C057",
    "D09",
    "熬夜追完的代價",
    "F01",
    "jaded",
    "一句話寫熬夜追完劇隔天的慘狀。",
  ],
  // D10 遊戲
  [
    "C058",
    "D10",
    "抽卡非洲人",
    "F02",
    "meltdown",
    "寫在虛構抽卡手遊連抽不中的崩潰，最後自嘲。",
  ],
  [
    "C059",
    "D10",
    "排位遇到雷隊友",
    "F02",
    "snark",
    "吐槽排位賽遇到的隊友行為；只描述行為，不罵人。",
  ],
  [
    "C060",
    "D10",
    "懷舊遊戲回憶",
    "F08",
    "warm",
    "回憶小時候玩遊戲的場景與一起玩的人，帶出懷念的心情；用類型泛稱或虛構作品。",
  ],
  [
    "C061",
    "D10",
    "課金的理由",
    "F20",
    "humor",
    "用假道歉的口氣替自己又課金找一堆理由。",
  ],
  [
    "C062",
    "D10",
    "開放世界迷路",
    "F01",
    "absurd",
    "一句話寫在開放世界遊戲裡迷路或亂逛的荒謬經歷。",
  ],
  [
    "C063",
    "D10",
    "遊戲又改版了",
    "F02",
    "meltdown",
    "抱怨虛構遊戲改版後的變化，講自己的玩法被打亂。",
  ],
  // D11 3C 科技
  [
    "C064",
    "D11",
    "換手機的理由",
    "F05",
    "rational",
    "說出自己換或不換手機的理由，跟主流的換機節奏不同；不點名品牌型號。",
  ],
  [
    "C065",
    "D11",
    "AI 工具使用心得",
    "F15",
    "chuuni",
    "用有點誇張的口氣分享用 AI 工具的心得，好用和翻車的地方都講；不點名產品。",
  ],
  [
    "C066",
    "D11",
    "爸媽的科技問題",
    "F11",
    "humor",
    "用對話紀錄寫教爸媽用手機或 App 的過程，好笑但溫柔。",
  ],
  ["C067", "D11", "電量焦慮", "F01", "jaded", "一句話寫手機電量快沒時的焦慮。"],
  [
    "C068",
    "D11",
    "智慧家電叛變",
    "F09",
    "absurd",
    "寫家裡智慧家電不聽話的荒謬故事，越講越像科幻片；不點名品牌。",
  ],
  // D12 美食
  [
    "C069",
    "D12",
    "排隊美食值不值得",
    "F06",
    "rational",
    "談排隊美食值不值得等，說出自己的標準，邀大家分享；不點名店家。",
  ],
  [
    "C070",
    "D12",
    "料理失敗現場",
    "F23",
    "humor",
    "配一張場景圖，用一兩句話自嘲自己的料理翻車。",
  ],
  [
    "C071",
    "D12",
    "手搖飲點法之爭",
    "F05",
    "snark",
    "提出一個手搖飲點法的冷門意見（甜度、冰塊、配料），嘲諷另一派但不罵人；不點名店家。",
  ],
  [
    "C072",
    "D12",
    "宵夜的罪惡感",
    "F01",
    "jaded",
    "一句話寫半夜吃宵夜的罪惡感與滿足。",
  ],
  [
    "C073",
    "D12",
    "地雷餐廳經驗",
    "F02",
    "meltdown",
    "講一次踩雷的用餐經驗，描述哪裡出問題；不點名店家或地址。",
  ],
  // D13 交通通勤
  [
    "C074",
    "D13",
    "捷運怪人觀察",
    "F16",
    "humor",
    "觀察捷運或公車上的有趣行為，用旁觀者的口氣寫；只描述行為。",
  ],
  [
    "C075",
    "D13",
    "機車族的日常",
    "F02",
    "meltdown",
    "寫騎機車通勤遇到的天氣、塞車或停車問題，講自己的崩潰。",
  ],
  [
    "C076",
    "D13",
    "塞車哲學",
    "F05",
    "chuuni",
    "把塞車講成人生哲理，用中二的口氣分享悟出來的道理。",
  ],
  [
    "C077",
    "D13",
    "停車位爭奪戰",
    "F08",
    "snark",
    "分享找停車位或車位被占的經驗，帶點嘲諷。",
  ],
  [
    "C078",
    "D13",
    "末班車衝刺",
    "F01",
    "absurd",
    "一句話寫為了趕末班車狂奔的荒謬畫面。",
  ],
  // D14 居住
  [
    "C079",
    "D14",
    "房東的神操作",
    "F02",
    "meltdown",
    "講房東一個讓人傻眼的決定或要求，寫自己的反應；不透露地址。",
  ],
  [
    "C080",
    "D14",
    "室友公約",
    "F14",
    "snark",
    "用假正經公告的格式，寫出跟室友相處後被迫定下的規則。",
  ],
  [
    "C081",
    "D14",
    "鄰居的聲音",
    "F16",
    "humor",
    "描寫住處聽得到的各種鄰居聲音，腦補背後的故事。",
  ],
  [
    "C082",
    "D14",
    "搬家後才發現",
    "F08",
    "warm",
    "分享搬到新住處後才發現的小事，好的壞的都有，帶點對新生活的期待。",
  ],
  [
    "C083",
    "D14",
    "裝潢預算爆炸",
    "F17",
    "jaded",
    "自嘲裝潢或修繕預算一路暴增的過程，不寫金額細節。",
  ],
  // D15 家庭與長輩
  [
    "C084",
    "D15",
    "過年被問三連",
    "F11",
    "jaded",
    "用對話紀錄寫過年被親戚追問工作、感情、薪水的場面，自己的回應很厭世。",
  ],
  [
    "C085",
    "D15",
    "家族群組早安圖",
    "F16",
    "humor",
    "觀察家族群組每天的早安圖和轉傳，寫成溫柔的吐槽。",
  ],
  [
    "C086",
    "D15",
    "爸媽的愛的方式",
    "F08",
    "warm",
    "分享爸媽用很不直接的方式表達關心的小事。",
  ],
  [
    "C087",
    "D15",
    "兄弟姊妹的戰爭",
    "F02",
    "humor",
    "吐槽兄弟姊妹之間的日常爭執或互相出賣，好笑不傷人。",
  ],
  [
    "C088",
    "D15",
    "新手爸媽崩潰",
    "F09",
    "meltdown",
    "寫照顧小孩一天裡的崩潰時刻和小小的成就感；不描寫小孩的外貌細節。",
  ],
  // D16 寵物
  [
    "C089",
    "D16",
    "貓主子的統治",
    "F16",
    "humor",
    "用被統治的角度描寫家裡貓的日常行為。",
  ],
  [
    "C090",
    "D16",
    "狗狗的蠢事",
    "F08",
    "warm",
    "分享家裡狗狗做的蠢事，語氣寵溺。",
  ],
  [
    "C091",
    "D16",
    "貓派狗派之爭",
    "F06",
    "snark",
    "站在貓派或狗派發起論戰，嘲諷另一派但保持友善。",
  ],
  [
    "C092",
    "D16",
    "領養代替購買",
    "F05",
    "earnest",
    "分享自己對領養的看法和經驗，不說教。",
  ],
  [
    "C093",
    "D16",
    "寵物的奇怪癖好",
    "F01",
    "absurd",
    "一句話寫寵物的奇怪癖好。",
  ],
  // D17 旅行
  [
    "C094",
    "D17",
    "旅伴雷",
    "F02",
    "meltdown",
    "講出遊時遇到的雷旅伴行為，描述哪裡受不了；不指名。",
  ],
  [
    "C095",
    "D17",
    "機票價格玄學",
    "F05",
    "chuuni",
    "用玄學的口氣分析機票價格怎麼漲跌，誇張又自嘲；不點名航空公司或旅行社。",
  ],
  [
    "C096",
    "D17",
    "國旅的小確幸",
    "F08",
    "warm",
    "分享在台灣旅行時遇到的小確幸，描寫風景或人情；不點名店家。",
  ],
  [
    "C097",
    "D17",
    "出國必帶清單",
    "F10",
    "rational",
    "整理自己出國一定帶的東西，附簡單理由。",
  ],
  [
    "C098",
    "D17",
    "迷路成就解鎖",
    "F17",
    "humor",
    "自嘲旅行時迷路的經過與意外收穫。",
  ],
  // D18 健康與身體（有條件）
  [
    "C099",
    "D18",
    "減肥第 N 天",
    "F17",
    "jaded",
    "自嘲減肥計畫的進度和破功，講心情不講體重數字；不給飲食或醫療建議。",
  ],
  [
    "C100",
    "D18",
    "失眠夜貓",
    "F01",
    "jaded",
    "一句話寫半夜睡不著的心情；不談藥物。",
  ],
  [
    "C101",
    "D18",
    "看醫生的奇遇",
    "F08",
    "humor",
    "分享看診時遇到的好笑小插曲；不談診斷與用藥。",
  ],
  [
    "C102",
    "D18",
    "健康檢查報告恐懼",
    "F02",
    "meltdown",
    "寫等健康檢查報告時的焦慮與腦補；不談具體數值或病名。",
  ],
  [
    "C103",
    "D18",
    "久坐族的痠痛",
    "F17",
    "humor",
    "自嘲久坐造成的腰痠背痛，講好笑的姿勢與習慣；不給醫療建議。",
  ],
  // D19 校園
  [
    "C104",
    "D19",
    "期末報告崩潰",
    "F02",
    "meltdown",
    "寫期末報告或考試週的崩潰狀態。",
  ],
  [
    "C105",
    "D19",
    "分組報告雷組員",
    "F16",
    "snark",
    "觀察分組報告裡讓人崩潰的組員行為，不指名。",
  ],
  [
    "C106",
    "D19",
    "教授名言",
    "F11",
    "humor",
    "用對話紀錄轉述老師上課的神句和同學的反應；不指名學校與老師。",
  ],
  [
    "C107",
    "D19",
    "社團人生",
    "F08",
    "warm",
    "分享參加社團的回憶或日常，帶點感謝。",
  ],
  [
    "C108",
    "D19",
    "學餐評比",
    "F10",
    "humor",
    "用排行榜幽默評比學餐或學校附近的餐點；不點名店家。",
  ],
  // D20 網路文化
  [
    "C109",
    "D20",
    "被演算法看穿",
    "F01",
    "absurd",
    "一句話寫被推薦內容看穿心事的荒謬感。",
  ],
  [
    "C110",
    "D20",
    "業配文辨識指南",
    "F10",
    "snark",
    "整理業配文常見的特徵，嘲諷但不點名任何人或品牌。",
  ],
  [
    "C111",
    "D20",
    "網紅濾鏡與現實",
    "F05",
    "snark",
    "對網紅照片和現實的落差提出看法；只用虛構網紅或泛稱，不評論外貌身材。",
  ],
  [
    "C112",
    "D20",
    "留言你的生日月份",
    "F22",
    "humor",
    "發起一個依生日月份對號入座的趣味設定，讓大家留言接話；只問月份這類無害的設定。",
  ],
  [
    "C113",
    "D20",
    "迷因接龍",
    "F24",
    "absurd",
    "開一個迷因格式的題目，請大家接下去。",
  ],
  // D21 天氣季節
  [
    "C114",
    "D21",
    "梅雨季的濕度",
    "F02",
    "jaded",
    "抱怨梅雨季的潮濕，衣服、頭髮、心情都受影響；不預報特定天氣事件。",
  ],
  [
    "C115",
    "D21",
    "夏天的熱",
    "F01",
    "meltdown",
    "一句話寫夏天熱到崩潰的感受。",
  ],
  [
    "C116",
    "D21",
    "冬天的被窩",
    "F05",
    "warm",
    "用溫暖的口氣提出冬天賴床的冷門意見。",
  ],
  [
    "C117",
    "D21",
    "換季衣櫃",
    "F17",
    "humor",
    "自嘲換季整理衣櫃的混亂，發現衣服永遠少一件。",
  ],
  // D22 奇聞與荒謬（有條件）
  [
    "C118",
    "D22",
    "荒謬言論宣言",
    "F14",
    "absurd",
    "用假正經公告的格式，宣布一個明顯是玩笑的荒謬主張。",
  ],
  [
    "C119",
    "D22",
    "虛構都市傳說",
    "F09",
    "chuuni",
    "用說故事的口氣編一個明顯虛構的都市傳說，結尾點破是玩笑；不影射真實事件。",
  ],
  [
    "C120",
    "D22",
    "腦洞假設題",
    "F13",
    "absurd",
    "丟出一個荒謬的假設題請大家回答，例如超能力或平行世界的選擇。",
  ],
  [
    "C121",
    "D22",
    "朋友的朋友說",
    "F11",
    "snark",
    "用對話紀錄轉述「朋友的朋友」講的離譜說法，自己在旁邊吐槽；不影射真實事件或人物。",
  ],
  [
    "C122",
    "D22",
    "奇葩經歷",
    "F08",
    "meltdown",
    "分享一次自己遇到的奇葩經歷，越講越離譜，最後自嘲。",
  ],
  [
    "C123",
    "D22",
    "吐槽長輩轉傳的偏方",
    "F07",
    "snark",
    "用反串的口氣誇張推崇長輩轉傳的偏方，讓人一看就知道在吐槽；不提供任何真的健康建議。",
  ],
  // D23 人生與心情
  ["C124", "D23", "深夜 emo", "F01", "jaded", "一句話寫深夜突然湧上的情緒。"],
  ["C125", "D23", "小確幸", "F08", "warm", "分享今天一件讓自己開心的小事。"],
  [
    "C126",
    "D23",
    "生日感言",
    "F19",
    "warm",
    "寫生日當天的感謝與對新一歲的期許，語氣真誠。",
  ],
  [
    "C127",
    "D23",
    "立 flag",
    "F21",
    "chuuni",
    "立一個自己的目標或宣言，誇張又自嘲，讓大家見證。",
  ],
  // D24 消費與購物
  [
    "C128",
    "D24",
    "開箱心得",
    "F15",
    "rational",
    "分享最近買的一樣東西的使用心得，優缺點都講；不點名品牌與電商。",
  ],
  [
    "C129",
    "D24",
    "後悔購物",
    "F17",
    "meltdown",
    "自嘲一次衝動購物後的後悔，講買的理由和現實的落差。",
  ],
  [
    "C130",
    "D24",
    "雙 11 戰報",
    "F18",
    "humor",
    "用炫耀的口氣分享購物節搶到的東西，其實在自嘲；不點名電商。",
  ],
];

/** 只適合特定作者的類型；其他類型只看作者的興趣領域。 */
const TYPE_REQUIREMENTS: Readonly<Record<string, CirclePostTypeRequirement>> = {
  C020: { archetypes: ["tech_engineer"] },
  C021: { archetypes: ["medical_shift"] },
  C022: { archetypes: ["service_frontline"] },
  C026: { archetypes: ["dividend_investor"] },
  C028: { archetypes: ["day_trader"] },
  C088: { archetypes: ["new_parent"] },
  C089: { archetypes: ["pet_lover"] },
  C090: { archetypes: ["pet_lover"] },
  C104: { traits: ["student"] },
  C105: { traits: ["student"] },
  C106: { traits: ["student"] },
  C107: { traits: ["student"] },
  C108: { traits: ["student"] },
};

export const CIRCLE_POST_TYPES: readonly CirclePostType[] = TYPE_ROWS.map(
  ([id, domain, name, format, tone, angle]) => {
    const requires = TYPE_REQUIREMENTS[id];
    return requires
      ? { id, domain, name, format, tone, angle, requires }
      : { id, domain, name, format, tone, angle };
  },
);

const DOMAIN_BY_CODE = new Map(
  CIRCLE_DOMAINS.map((domain) => [domain.code, domain]),
);
const FORMAT_BY_CODE = new Map(
  CIRCLE_FORMATS.map((format) => [format.code, format]),
);
const TYPE_BY_ID = new Map(CIRCLE_POST_TYPES.map((type) => [type.id, type]));

export function circleDomain(code: CircleDomainCode): CircleDomain {
  const domain = DOMAIN_BY_CODE.get(code);
  if (!domain) throw new RangeError(`unknown circle domain ${code}`);
  return domain;
}

/** App 上顯示的話題名（話題標籤、熱門話題）。 */
export function circleDomainLabel(code: CircleDomainCode): string {
  const domain = circleDomain(code);
  return domain.label ?? domain.name;
}

export function circleFormat(code: CircleFormatCode): CircleFormat {
  const format = FORMAT_BY_CODE.get(code);
  if (!format) throw new RangeError(`unknown circle format ${code}`);
  return format;
}

export function circlePostType(id: string): CirclePostType | undefined {
  return TYPE_BY_ID.get(id);
}

export function circlePostTypesIn(domain: CircleDomainCode): CirclePostType[] {
  return CIRCLE_POST_TYPES.filter((type) => type.domain === domain);
}

export function isCircleDomainCode(value: string): value is CircleDomainCode {
  return DOMAIN_BY_CODE.has(value as CircleDomainCode);
}

/** 作者符不符合類型的限制（類型沒有限制時一律符合）。 */
export function authorFitsType(
  author: { archetype: string; traits: readonly string[] },
  type: CirclePostType,
): boolean {
  const requires = type.requires;
  if (!requires) return true;
  if (requires.archetypes && !requires.archetypes.includes(author.archetype)) {
    return false;
  }
  if (
    requires.traits &&
    !requires.traits.some((trait) => author.traits.includes(trait))
  ) return false;
  return true;
}
