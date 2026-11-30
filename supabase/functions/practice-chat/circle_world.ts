// 生活圈的虛構在地世界觀（規格 4A.4；純資料＋純函式）。
//
// 真人真名不能用，但娛樂圈、遊戲、品牌沒有名字就不像真的。做法跟 GTA 一樣：建一套
// 虛構的在地世界，路人只能用這裡的名字。真實的遊戲、劇、球隊名可以當身分標籤
// （D26），要寫劇情、八卦、改版、戰績或評價時，仍然用這套虛構世界。
//
// 命名規則：不得與真實人物、團體、作品、品牌同名或近似，也不做明顯諧音與影射。
// 2026-11-29 已逐一上網搜尋：換掉 4 個撞名、6 個近似的名稱，紀錄在
// docs/reviews/2026-11-29-circle-fictional-name-check.md。新增名稱時照同一流程。

import type { CircleDomainCode } from "./circle_content_types.ts";
import {
  addDaysToIsoDate,
  daysBetweenIsoDates,
  weekStartOfIsoDate,
} from "./circle_calendar.ts";
import { circleHash, shuffleSeeded } from "./circle_random.ts";

export type CircleWorldKind =
  | "artist"
  | "show"
  | "game"
  | "influencer"
  | "brand";

export interface CircleWorldEntity {
  id: string;
  kind: CircleWorldKind;
  name: string;
  /** 例如「七人男團」「抽卡手遊」「手搖飲」。 */
  category: string;
  /** 固定人設與最近在幹嘛，給生成 prompt 當背景。 */
  persona: string;
  domains: readonly CircleDomainCode[];
}

export const CIRCLE_WORLD: readonly CircleWorldEntity[] = [
  // 歌手、演員、偶像團體（12）
  {
    id: "w_artist_01",
    kind: "artist",
    name: "北緯七號",
    category: "七人男團",
    persona: "出道三年的男團，舞台整齊、私下很搞笑；最近傳出要辦第一次巡演。",
    domains: ["D08"],
  },
  {
    id: "w_artist_02",
    kind: "artist",
    name: "霓虹企鵝",
    category: "五人女團",
    persona: "以俏皮概念出名的女團，粉絲叫小企鵝；每次回歸都換一種髮色。",
    domains: ["D08"],
  },
  {
    id: "w_artist_03",
    kind: "artist",
    name: "鹽漬銀河",
    category: "獨立樂團",
    persona: "四人獨立樂團，歌詞很厭世但現場很熱血，常在小場地加演。",
    domains: ["D08"],
  },
  {
    id: "w_artist_04",
    kind: "artist",
    name: "午夜便利貼",
    category: "雙人組合",
    persona: "一男一女的創作組合，擅長寫失戀歌，訪談時常互相吐槽。",
    domains: ["D08", "D01"],
  },
  {
    id: "w_artist_05",
    kind: "artist",
    name: "季然",
    category: "創作歌手",
    persona: "嗓音溫柔的創作歌手，演唱會必定清唱一首沒發行的新歌。",
    domains: ["D08"],
  },
  {
    id: "w_artist_06",
    kind: "artist",
    name: "裴予安",
    category: "演員",
    persona: "演技派演員，最近在虛構台劇裡演反派，反而圈粉。",
    domains: ["D08", "D09"],
  },
  {
    id: "w_artist_07",
    kind: "artist",
    name: "周以澄",
    category: "演員",
    persona: "偶像劇男主角專業戶，私下是遊戲宅，常被粉絲抓到熬夜打排位。",
    domains: ["D08", "D10"],
  },
  {
    id: "w_artist_08",
    kind: "artist",
    name: "溫子芮",
    category: "演員兼歌手",
    persona: "綜藝感很強的演員，主持選秀節目時的反應常變成迷因。",
    domains: ["D08"],
  },
  {
    id: "w_artist_09",
    kind: "artist",
    name: "三點零五分",
    category: "三人樂團",
    persona: "下午茶系樂團，歌很適合通勤聽，粉絲多是上班族。",
    domains: ["D08", "D13"],
  },
  {
    id: "w_artist_10",
    kind: "artist",
    name: "白鷺鷥合唱團",
    category: "復古樂團",
    persona: "走懷舊路線的樂團，長輩和年輕人都愛，跨年場常爆滿。",
    domains: ["D08", "D15"],
  },
  {
    id: "w_artist_11",
    kind: "artist",
    name: "小滿",
    category: "饒舌歌手",
    persona: "用台語饒舌講在地生活，歌詞常提到夜市和機車。",
    domains: ["D08", "D12"],
  },
  {
    id: "w_artist_12",
    kind: "artist",
    name: "Lumen Nine",
    category: "九人選秀團",
    persona: "選秀節目誕生的限定團體，合約只有兩年，粉絲每天在倒數。",
    domains: ["D08"],
  },
  // 戲劇、綜藝、選秀節目（10）
  {
    id: "w_show_01",
    kind: "show",
    name: "晚安，南方小鎮",
    category: "台劇",
    persona: "小鎮家庭劇，每集都有一場吃飯吵架戲，結局評價兩極。",
    domains: ["D09"],
  },
  {
    id: "w_show_02",
    kind: "show",
    name: "心動延長賽",
    category: "韓式愛情劇",
    persona: "男女主角錯過好幾次才在一起的愛情劇，大家都在等延長賽的結局。",
    domains: ["D09", "D01"],
  },
  {
    id: "w_show_03",
    kind: "show",
    name: "出道倒數一百天",
    category: "選秀節目",
    persona: "練習生選秀，每週公布排名，評審的毒舌評語常上熱搜。",
    domains: ["D08", "D09"],
  },
  {
    id: "w_show_04",
    kind: "show",
    name: "週末去哪鬼混",
    category: "旅遊綜藝",
    persona: "藝人兩天一夜亂玩的綜藝，常常迷路比旅遊還多。",
    domains: ["D09", "D17"],
  },
  {
    id: "w_show_05",
    kind: "show",
    name: "辦公室生存戰",
    category: "職場喜劇",
    persona: "上班族喜劇，主管角色的台詞被大家拿來吐槽自己的主管。",
    domains: ["D09", "D03"],
  },
  {
    id: "w_show_06",
    kind: "show",
    name: "鑑識室的晚餐",
    category: "懸疑劇",
    persona: "一邊辦案一邊做菜的懸疑劇，真兇每集都在餐桌上。",
    domains: ["D09"],
  },
  {
    id: "w_show_07",
    kind: "show",
    name: "阿嬤的料理教室",
    category: "美食綜藝",
    persona: "阿嬤教年輕藝人做家常菜，藝人常被罵到懷疑人生。",
    domains: ["D09", "D12", "D15"],
  },
  {
    id: "w_show_08",
    kind: "show",
    name: "深夜電台不打烊",
    category: "談話節目",
    persona: "深夜談話節目，來賓常講到哭，片段常被剪成迷因。",
    domains: ["D09", "D23"],
  },
  {
    id: "w_show_09",
    kind: "show",
    name: "雙人跳水大挑戰",
    category: "競技綜藝",
    persona: "藝人兩兩一組學跳水的競技綜藝，水花比成績重要。",
    domains: ["D09", "D07"],
  },
  {
    id: "w_show_10",
    kind: "show",
    name: "我的鄰居是外星人",
    category: "奇幻喜劇",
    persona: "外星人假扮成鄰居的奇幻喜劇，梗很冷但很紅。",
    domains: ["D09", "D22"],
  },
  // 遊戲（8）
  {
    id: "w_game_01",
    kind: "game",
    name: "幻境召喚錄",
    category: "抽卡手遊",
    persona: "以美術出名的抽卡手遊，限定池機率被玩家戲稱玄學。",
    domains: ["D10"],
  },
  {
    id: "w_game_02",
    kind: "game",
    name: "峽灣之戰",
    category: "五對五對戰",
    persona: "節奏很快的團隊對戰遊戲，排位雷隊友是永恆話題。",
    domains: ["D10"],
  },
  {
    id: "w_game_03",
    kind: "game",
    name: "黎明封鎖線",
    category: "射擊遊戲",
    persona: "戰術射擊遊戲，每次改版都有槍枝平衡性爭議。",
    domains: ["D10"],
  },
  {
    id: "w_game_04",
    kind: "game",
    name: "浮島紀行",
    category: "開放世界",
    persona: "地圖超大的開放世界遊戲，玩家迷路的截圖比破關的多。",
    domains: ["D10", "D17"],
  },
  {
    id: "w_game_05",
    kind: "game",
    name: "田園小日子",
    category: "農場經營",
    persona: "療癒系農場遊戲，玩家常為了收成半夜定鬧鐘。",
    domains: ["D10", "D23"],
  },
  {
    id: "w_game_06",
    kind: "game",
    name: "點點島歷險",
    category: "懷舊遊戲",
    persona: "像素風的懷舊冒險遊戲重製版，老玩家一邊玩一邊回憶童年。",
    domains: ["D10", "D15"],
  },
  {
    id: "w_game_07",
    kind: "game",
    name: "肉球跑腿團",
    category: "休閒手遊",
    persona: "操控貓咪送貨的休閒遊戲，貓奴玩家特別多。",
    domains: ["D10", "D16"],
  },
  {
    id: "w_game_08",
    kind: "game",
    name: "鍋氣大亂鬥",
    category: "料理對戰",
    persona: "料理對戰遊戲，黑暗料理的組合常被做成迷因。",
    domains: ["D10", "D12"],
  },
  // 網紅（6）
  {
    id: "w_influencer_01",
    kind: "influencer",
    name: "吃飽沒阿德",
    category: "美食網紅",
    persona: "專拍小吃的美食網紅，業配和真心推薦常被網友拿來比對。",
    domains: ["D12", "D20"],
  },
  {
    id: "w_influencer_02",
    kind: "influencer",
    name: "肌肉教練小虎",
    category: "健身網紅",
    persona: "健身網紅，口頭禪很多，常被做成迷因。",
    domains: ["D07", "D20"],
  },
  {
    id: "w_influencer_03",
    kind: "influencer",
    name: "背包旅人小葉",
    category: "旅遊網紅",
    persona: "窮遊網紅，照片和現場的落差常被討論。",
    domains: ["D17", "D20"],
  },
  {
    id: "w_influencer_04",
    kind: "influencer",
    name: "開箱魔人阿凱文",
    category: "開箱網紅",
    persona: "什麼都開箱的網紅，開到後來連紙箱都要評分。",
    domains: ["D24", "D20"],
  },
  {
    id: "w_influencer_05",
    kind: "influencer",
    name: "廢片製造機",
    category: "搞笑網紅",
    persona: "專拍無厘頭短片的雙人組，梗常被大家接龍。",
    domains: ["D20", "D22"],
  },
  {
    id: "w_influencer_06",
    kind: "influencer",
    name: "財富自由哥",
    category: "理財網紅",
    persona: "整天喊財富自由的理財網紅，只當被吐槽的對象，不給任何建議。",
    domains: ["D05", "D20"],
  },
  // 連鎖店與品牌（10）
  {
    id: "w_brand_01",
    kind: "brand",
    name: "厝邊超商",
    category: "便利商店",
    persona: "巷口一定有一家的便利商店，集點活動永遠集不滿。",
    domains: ["D24", "D12"],
  },
  {
    id: "w_brand_02",
    kind: "brand",
    name: "日日好茶",
    category: "手搖飲",
    persona: "手搖飲連鎖，每季推出的新品評價兩極。",
    domains: ["D12"],
  },
  {
    id: "w_brand_03",
    kind: "brand",
    name: "飯到了外送",
    category: "外送平台",
    persona: "外送平台，送餐速度跟天氣成反比。",
    domains: ["D12", "D13"],
  },
  {
    id: "w_brand_04",
    kind: "brand",
    name: "全網購",
    category: "電商",
    persona: "什麼都賣的電商，購物節的倒數計時讓人心跳加速。",
    domains: ["D24"],
  },
  {
    id: "w_brand_05",
    kind: "brand",
    name: "轉角豆子",
    category: "咖啡連鎖",
    persona: "到處都有的咖啡連鎖，大家都在那裡開會和寫報告。",
    domains: ["D12", "D03"],
  },
  {
    id: "w_brand_06",
    kind: "brand",
    name: "咕嚕堡",
    category: "速食",
    persona: "速食店，期間限定的口味常讓人想試又怕踩雷。",
    domains: ["D12"],
  },
  {
    id: "w_brand_07",
    kind: "brand",
    name: "大倉庫量販",
    category: "量販店",
    persona: "量販店，週末停車場比賣場還難逛。",
    domains: ["D24", "D15"],
  },
  {
    id: "w_brand_08",
    kind: "brand",
    name: "紙上散步書店",
    category: "書店",
    persona: "文青書店，比起買書更多人來拍照。",
    domains: ["D09", "D24"],
  },
  {
    id: "w_brand_09",
    kind: "brand",
    name: "雲朵電信",
    category: "電信",
    persona: "電信公司，訊號在捷運地下段的表現常被吐槽。",
    domains: ["D11", "D13"],
  },
  {
    id: "w_brand_10",
    kind: "brand",
    name: "暖窩家居",
    category: "家居賣場",
    persona: "家居賣場，組裝家具的說明書是永遠的謎。",
    domains: ["D14", "D24"],
  },
];

const ENTITY_BY_ID = new Map(CIRCLE_WORLD.map((entity) => [entity.id, entity]));

export function circleWorldEntity(id: string): CircleWorldEntity | undefined {
  return ENTITY_BY_ID.get(id);
}

/** 生成 prompt 只給相關的幾個，不給整份名冊（6.2）。 */
export function circleWorldEntitiesFor(
  domain: CircleDomainCode,
): CircleWorldEntity[] {
  return CIRCLE_WORLD.filter((entity) => entity.domains.includes(domain));
}

// ── 世界觀週更劇情（4A.4）────────────────────────────────────────────────

export interface CircleStoryEpisode {
  /** 這一集在講什麼（給 prompt 當背景，不是貼文內容）。 */
  beat: string;
}

export interface CircleStory {
  id: string;
  entityId: string;
  domain: CircleDomainCode;
  episodes: readonly CircleStoryEpisode[];
}

export const CIRCLE_STORIES: readonly CircleStory[] = [
  {
    id: "story_idol_tour",
    entityId: "w_artist_01",
    domain: "D08",
    episodes: [
      { beat: "北緯七號的成員集體換髮色，粉絲在猜是不是要宣布大事。" },
      { beat: "北緯七號宣布第一次巡演，粉絲開始存錢和排休假。" },
      { beat: "巡演開賣，搶票網站塞爆，有人搶到有人崩潰。" },
      { beat: "巡演首場結束，去的人分享現場，沒去的人看影片哭。" },
    ],
  },
  {
    id: "story_gacha_patch",
    entityId: "w_game_01",
    domain: "D10",
    episodes: [
      { beat: "幻境召喚錄公布改版預告，新角色的美術圖被大家瘋傳。" },
      { beat: "限定池開放，玩家分享抽卡結果，非洲人和歐洲人兩極。" },
      { beat: "改版後角色平衡性被抱怨，論壇吵成一團。" },
      { beat: "官方發補償，玩家一邊領一邊吐槽補償太少。" },
    ],
  },
  {
    id: "story_drama_finale",
    entityId: "w_show_01",
    domain: "D09",
    episodes: [
      { beat: "晚安，南方小鎮進入最後三集，大家開始猜結局。" },
      { beat: "結局播出，評價兩極，有人感動有人想退訂。" },
      { beat: "主演裴予安在虛構訪談裡談角色，反派人氣反而更高。" },
    ],
  },
  {
    id: "story_audition",
    entityId: "w_show_03",
    domain: "D08",
    episodes: [
      { beat: "出道倒數一百天公布晉級名單，有人爆冷落榜。" },
      { beat: "評審的毒舌評語被剪成片段，網友吵評審公不公平。" },
      { beat: "決賽前的淘汰賽，粉絲瘋狂投票拉票。" },
      { beat: "冠軍出爐，限定團 Lumen Nine 確定成員，大家開始倒數合約。" },
      { beat: "限定團第一次合體表演，粉絲分析每個人的分量。" },
    ],
  },
  {
    id: "story_new_drink",
    entityId: "w_brand_02",
    domain: "D12",
    episodes: [
      { beat: "日日好茶推出期間限定的新口味，門口開始排隊。" },
      { beat: "新口味評價兩極，有人說神作有人說像喝香水。" },
      { beat: "限量新品賣完，沒喝到的人在網路上哀嚎。" },
    ],
  },
  {
    id: "story_open_world_launch",
    entityId: "w_game_04",
    domain: "D10",
    episodes: [
      { beat: "浮島紀行正式上市，伺服器一開就塞爆。" },
      { beat: "玩家分享在超大地圖迷路的截圖，迷路變成新梗。" },
      { beat: "有人發現隱藏地點，大家開始組團探險。" },
    ],
  },
  {
    id: "story_finance_influencer",
    entityId: "w_influencer_06",
    domain: "D20",
    episodes: [
      { beat: "財富自由哥推出新課程，宣傳語被網友吐槽太誇張。" },
      { beat: "財富自由哥發影片道歉，道歉內容又被做成迷因。" },
      { beat: "網友開始二創財富自由哥的口頭禪，越玩越荒謬。" },
    ],
  },
];

const STORY_BY_ID = new Map(CIRCLE_STORIES.map((story) => [story.id, story]));

export function circleStory(id: string): CircleStory | undefined {
  return STORY_BY_ID.get(id);
}

interface StoryRun {
  story: CircleStory;
  /** 這條劇情第一集的日期。 */
  startDate: string;
}

/** 劇情輪播的起點（週一）。 */
const STORY_EPOCH = "2026-01-05";

/**
 * 某一週要跑的 1–2 條劇情。由種子決定、可重現。
 *
 * 劇情先用固定種子排成一圈，第 w 週取第 2w、2w+1 個；劇情至少 4 條，所以連續兩週
 * 不會選到同一條。每條劇情的起始日落在週內，整條在這週內播完（3–7 天）。
 */
export function circleStoryRunsForWeek(weekStart: string): StoryRun[] {
  const order = shuffleSeeded(CIRCLE_STORIES, "circle|story_order");
  const week = Math.floor(daysBetweenIsoDates(STORY_EPOCH, weekStart) / 7);
  const size = order.length;
  const base = ((2 * week) % size + size) % size;
  const count = 1 + (circleHash(`${weekStart}|circle|story_count`) % 2);
  const chosen = [order[base], order[(base + 1) % size]].slice(0, count);
  return chosen.map((story) => {
    const latestStart = 7 - story.episodes.length;
    const offset = circleHash(`${weekStart}|circle|story_start|${story.id}`) %
      (latestStart + 1);
    return { story, startDate: addDaysToIsoDate(weekStart, offset) };
  });
}

export interface CircleStoryEpisodeOnDate {
  storyId: string;
  entityId: string;
  domain: CircleDomainCode;
  /** 從 0 起算。 */
  episodeIndex: number;
  beat: string;
}

/** 這一天在播哪些劇情的哪一集。 */
export function circleStoryEpisodesOn(
  isoDate: string,
): CircleStoryEpisodeOnDate[] {
  const runs = circleStoryRunsForWeek(weekStartOfIsoDate(isoDate));
  const episodes: CircleStoryEpisodeOnDate[] = [];
  for (const { story, startDate } of runs) {
    const index = daysBetweenIsoDates(startDate, isoDate);
    if (index < 0 || index >= story.episodes.length) continue;
    episodes.push({
      storyId: story.id,
      entityId: story.entityId,
      domain: story.domain,
      episodeIndex: index,
      beat: story.episodes[index].beat,
    });
  }
  return episodes;
}
