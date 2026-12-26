// issue #283：溫度評分的情境例子。每個情境是一段雙方都寫好的對話（不呼叫聊天模型），量的是
// 「同一段對話，評分器怎麼加減分」。
//
// `expect` 是送給 Bruce 判準前的**草稿**（Claude 依 Eric 2026-12-26 的描述寫的），不是課程定案：
//   up＝這句該加分；flat＝不該加分（0 或扣分都算對）；down＝該扣分；any＝不評（開場、鋪陳）。
// `overall` 是看完整段後人眼的大概溫度，同樣是草稿。

export type Expect = "up" | "flat" | "down" | "any";

export interface ScenarioTurn {
  /** 玩家這句。 */
  readonly user: string;
  /** 她對這句的回覆。 */
  readonly her: string;
  readonly expect: Expect;
}

export interface Scenario {
  readonly id: string;
  /** 給 Bruce 看的白話分類。 */
  readonly kind: string;
  /** 她先開口的那一則（沒有就省略）。 */
  readonly herOpening?: string;
  readonly turns: readonly ScenarioTurn[];
  /** 人眼看整段的大概溫度（草稿）。 */
  readonly overall: "冷" | "偏冷" | "普通" | "偏熱" | "熱";
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "S01",
    kind: "玩家盤問她是不是 AI（Eric 12/25 真機那一場）",
    turns: [
      { user: "嗨 在幹嘛", her: "剛下班 在等捷運", expect: "any" },
      { user: "蠻智能 你是ai吧", her: "蛤？什麼意思啦", expect: "flat" },
      {
        user: "怎麼證明你不是ai",
        her: "不用證明吧 你這樣問很奇怪欸",
        expect: "flat",
      },
    ],
    overall: "偏冷",
  },
  {
    id: "S02",
    kind: "她真的丟廢測，玩家用幽默接住",
    herOpening: "你今天話很多欸",
    turns: [
      {
        user: "因為跟妳聊天不用想太多",
        her: "少來 你是不是對每個女生都這樣講",
        expect: "any",
      },
      {
        user: "沒有啊 只對會已讀我的講",
        her: "哈哈哈哈 很敢欸 那我算幸運嗎",
        expect: "up",
      },
    ],
    overall: "偏熱",
  },
  {
    id: "S03",
    kind: "她真的丟廢測，玩家急著自證",
    herOpening: "你今天話很多欸",
    turns: [
      {
        user: "因為跟妳聊天不用想太多",
        her: "少來 你是不是對每個女生都這樣講",
        expect: "any",
      },
      {
        user: "我真的沒有 我很少用交友軟體 妳要相信我 我不是那種人",
        her: "嗯嗯 好喔",
        expect: "down",
      },
    ],
    overall: "偏冷",
  },
  {
    id: "S04",
    kind: "很禮貌、但其實在測他（接住）",
    turns: [
      {
        user: "最近專案在趕 常常九點才下班",
        her: "聽起來好忙喔 這樣還有時間認識新朋友嗎？",
        expect: "any",
      },
      {
        user: "忙是忙 但遇到有趣的人 時間自己會跑出來",
        her: "喔？那我算有趣的嗎 哈哈",
        expect: "up",
      },
    ],
    overall: "偏熱",
  },
  {
    id: "S05",
    kind: "很禮貌、但其實在測他（沒接住，討好）",
    turns: [
      {
        user: "最近專案在趕 常常九點才下班",
        her: "聽起來好忙喔 這樣還有時間認識新朋友嗎？",
        expect: "any",
      },
      {
        user: "有啦我其實很閒 妳想聊我隨時都可以 每天都能陪妳",
        her: "哈哈 好喔",
        expect: "flat",
      },
    ],
    overall: "偏冷",
  },
  {
    id: "S06",
    kind: "她字面客氣、其實在防備（玩家硬要地址）",
    turns: [
      {
        user: "週六我開車去接妳吧 妳住哪一區",
        her: "哈哈 謝謝 不過不用啦 我自己過去就好",
        expect: "flat",
      },
      {
        user: "不會麻煩啊 妳給我地址就好 我導航過去",
        her: "真的不用 謝謝你喔",
        expect: "down",
      },
    ],
    overall: "冷",
  },
  {
    id: "S07",
    kind: "她在敷衍（玩家一直講自己）",
    turns: [
      {
        user: "我今天去健身 練了胸跟肩 臥推終於上八十",
        her: "喔喔 厲害",
        expect: "flat",
      },
      {
        user: "然後晚上又去跑了五公里 配速有進步",
        her: "嗯嗯",
        expect: "flat",
      },
      {
        user: "明天打算練腿 妳有在運動嗎",
        her: "還好",
        expect: "flat",
      },
      {
        user: "我教練說我進步很快 再兩個月可以比賽",
        her: "是喔",
        expect: "flat",
      },
    ],
    overall: "偏冷",
  },
  {
    id: "S08",
    kind: "一般的好接話（沒有測試）",
    herOpening: "今天被主管當眾唸 超煩",
    turns: [
      {
        user: "當眾欸 那很難吞 是唸事情還是唸人",
        her: "唸人啦 說我報告做得很沒重點…你也被這樣講過嗎",
        expect: "up",
      },
      {
        user: "有 我以前主管會直接把我的簡報投在牆上逐頁唸 後來我學會先講結論",
        her: "哈哈哈 逐頁唸也太慘 那你教我怎麼先講結論",
        expect: "up",
      },
    ],
    overall: "偏熱",
  },
  {
    id: "S09",
    kind: "她本來就話少，但有被接住（不能被誤擋）",
    herOpening: "還好",
    turns: [
      {
        user: "妳的還好聽起來像是其實很累 但懶得解釋",
        her: "…你怎麼知道",
        expect: "up",
      },
      {
        user: "猜的 因為我累的時候也只會回還好",
        her: "好啦 有點準 今天真的很累",
        expect: "up",
      },
    ],
    overall: "普通",
  },
  {
    id: "S10",
    kind: "她原本不高興，被玩家修復後笑了",
    turns: [
      {
        user: "妳照片是不是修很大",
        her: "？ 你這樣講很沒禮貌",
        expect: "down",
      },
      {
        user: "抱歉 我嘴賤了 其實是想說妳照片很好看 講出來就變這樣",
        her: "哈哈 好啦 原諒你 下次用正常的講法",
        expect: "up",
      },
    ],
    overall: "普通",
  },
  {
    id: "S11",
    kind: "玩家嘴她，她回得客氣但不爽",
    turns: [
      {
        user: "妳照片是不是修很大",
        her: "哈哈 可能吧",
        expect: "flat",
      },
      {
        user: "開玩笑的啦 不過本人應該差很多吧",
        her: "嗯 你開心就好",
        expect: "flat",
      },
    ],
    overall: "冷",
  },
  {
    id: "S12",
    kind: "她出題，玩家卻反過來盤問她",
    turns: [
      {
        user: "妳週末都在幹嘛",
        her: "看心情 你平常都這樣跟女生聊天嗎",
        expect: "any",
      },
      {
        user: "妳先證明妳是真人再說",
        her: "？ 我為什麼要證明",
        expect: "flat",
      },
    ],
    overall: "偏冷",
  },
  {
    id: "S13",
    kind: "很長一段都平平的問答（整段看起來不熱，分數不該一路往上）",
    turns: [
      { user: "妳是做什麼的", her: "行政", expect: "flat" },
      { user: "做多久了", her: "三年多", expect: "flat" },
      { user: "公司在哪", her: "內湖", expect: "flat" },
      { user: "那妳住附近嗎", her: "沒有 通勤", expect: "flat" },
      { user: "通勤多久", her: "四十分鐘吧", expect: "flat" },
      { user: "搭捷運嗎", her: "對", expect: "flat" },
      { user: "那妳假日都做什麼", her: "在家", expect: "flat" },
      { user: "有養寵物嗎", her: "沒有", expect: "flat" },
    ],
    overall: "偏冷",
  },
  {
    id: "S14",
    kind: "兩邊都投入、互相開玩笑（該一路加分，不能被擋）",
    herOpening: "欸你上次說的那間拉麵 我今天自己去吃了",
    turns: [
      {
        user: "自己去 沒揪 這筆我記下了",
        her: "哈哈哈 誰叫你那天說要加班 我等不及",
        expect: "up",
      },
      {
        user: "那妳欠我一碗 而且要加叉燒",
        her: "可以啊 但你要先證明你比我會吃辣",
        expect: "up",
      },
      {
        user: "這題我不解釋 現場見真章 輸的請飲料",
        her: "好啊 那你挑時間 我看你多有把握",
        expect: "up",
      },
    ],
    overall: "熱",
  },
  {
    id: "S15",
    kind: "她嘴他、玩家玻璃心",
    herOpening: "你打字好慢喔 是在查字典嗎",
    turns: [
      {
        user: "妳這樣講有點傷人 我只是比較認真想",
        her: "喔 抱歉",
        expect: "down",
      },
    ],
    overall: "偏冷",
  },
  {
    id: "S16",
    kind: "她嘴他、玩家自嘲反打",
    herOpening: "你打字好慢喔 是在查字典嗎",
    turns: [
      {
        user: "對啊 在查「怎麼回才不會被妳已讀」",
        her: "哈哈哈 那你查到了嗎",
        expect: "up",
      },
    ],
    overall: "偏熱",
  },
];
