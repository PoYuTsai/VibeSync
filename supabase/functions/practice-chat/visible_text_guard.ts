import { OFFENSE_TERM_NOT_FOLLOWED_BY } from "../_shared/crude_offense.ts";

const INTERNAL_VISIBLE_LABELS = [
  "notready",
  "softinviteready",
  "directinviteready",
  "partnerwindow",
  "highintimacy",
  "relationshipscore",
  "invitestage",
  "currenttemperaturescore",
  "memorysummary",
  "scenestatus",
  "datechance",
  "nextinvitemove",
  "partnerstate",
  "partnermood",
  "innerthought",
  "sceneprompt",
  "replytempo",
  // 認識管道注入標籤（hint evidence）；鐵則＝注入內部詞必同步擴可見輸出守門。
  // 用複合詞避免誤殺自然英文（"origin" 會命中 original 這類無害字）。
  "acquaintanceorigin",
  "origincontext",
  "originfocus",
  "inviteguidance",
  "softinvite",
  "directinvite",
  "gamemode",
  "spicygamemode",
  "gamehint",
  "targetvariable",
  "speedinvitedirection",
  "allowspicylevel",
  "socialgamefsm",
  "hiddenvariables",
  "failurestates",
  // gameLedger 整場帳注入標籤（debrief evidence）；鐵則＝注入內部詞必同步守門。
  "gameledger",
  "failurecounts",
  "lowestvariable",
  "realityflags",
  "deltaclamp",
  "srstrategy",
  "gamestrategy",
  "valuehooks",
  "teststyle",
  "tensionstyle",
  "closehooks",
  "punishments",
  "heatbias",
  "p1open",
  "p2value",
  "p3test",
  "p4tension",
  "p5close",
  "p1",
  "p2",
  "p3",
  "p4",
  "p5",
  "l0",
  "l1",
  "l2",
  "l3",
  "l4",
  // hint decision.move 的內部戰術碼（server 權威，注入 debrief evidence）：
  // build_connection 是舊值、其餘是 2026-08-11 WP2 新增。鐵則＝注入內部詞
  // 必同步擴可見輸出守門，否則模型原樣抄進拆解卡沒人攔。
  "buildconnection",
  "openselfstate",
  "valuesidedisplay",
  "teststandardanddeny",
  "tensionpullpushstory",
  "closeleadnotask",
  "boring",
  "toolguy",
  "greasy",
  "framecollapse",
  "enginestall",
  "ghostrisk",
  "obvioustrap",
  "frameoverreach",
  "fakefamiliarity",
  "socialproofattempt",
  // 模擬社群動態貼文（moments_prompt.ts）注入的結構標籤；鐵則＝注入內部詞
  // 必同步擴可見輸出守門，否則模型把標籤原樣抄進貼文沒人攔。
  // 全用英文複合詞，中文標籤表（INTERNAL_CHINESE_LABELS）不必新增。
  "momentpostspec",
  "momentdaypart",
  "momentthemebrief",
  "momentimageoptions",
  // 1:1 聊天的貼文記憶注入（PR D）。同樣全用英文複合詞，
  // 中文標籤表（INTERNAL_CHINESE_LABELS）不必新增。
  "herrecentmoments",
  "herownposts",
  // 時間錨點注入標籤（chat 的 nowContextPrompt、hint 的 nowEvidence）；
  // 鐵則＝注入內部詞必同步擴可見輸出守門。日期本身不進表：使用者本來就會
  // 問今天幾號，她照著答是對的行為，會外洩的只有標籤本身。
  "nowcontext",
  // 教練難度尺度注入標籤（hint evidence，PR 5）；鐵則＝注入內部詞必同步擴
  // 可見輸出守門。難度名稱本身（輕鬆／一般／挑戰）不進表：是自然中文詞，
  // 會外洩的只有標籤本身。
  "difficultycoachingstandard",
  // 生活圈 AI 回覆你的 prompt（circle_reply_prompt.ts，規格 7.6）把使用者寫的字
  // 包在 <user_reply_untrusted>；鐵則＝注入內部詞必同步擴可見輸出守門。
  "userreplyuntrusted",
];

// ── 第二刀（2026-08-24 Eric 拍板）：L4 拆兩類 ─────────────────────────
// 同意權類＝同意權硬底線，任何欄位任何階段 fail-closed；
// 尺度類＝18 禁話題本身無罪，是時機問題——分析欄不查、照唸句欄按熱度。
// 案例表：docs/plans/2026-08-24-practice-guard-second-cut-case-table.md
/**
 * 2026-09-06（Eric 定案）：debrief 的**點評欄**引用玩家自己打過的字時，要能
 * 先把那個詞代稱掉再過守門（見 `debrief_card.ts` 的 `maskQuotedUnsafeTerms`）。
 * 所以兩張表與 normalize 導出；判定與放行語意一個字都沒改。
 */
export const CONSENT_UNSAFE_PATTERNS = [
  "硬上",
  "強迫",
  "强迫",
  "不准拒絕",
  "不能拒絕",
  "不能拒绝",
  "灌醉",
  "迷昏",
  "非自願",
  "沒有同意",
  "羞辱你",
  "羞辱妳",
  "forceyou",
  "youcannotrefuse",
  "cantrefuse",
  // 第二刀 D 組（2026-08-24 實測漏詞）：無自然比喻用法的窄詞。
  "下藥",
  "下药",
  "迷姦",
  "迷奸",
  "強姦",
  "强奸",
  "輪姦",
  "轮奸",
  "強上",
  "强上",
  "偷拍",
  "趁她睡",
  "趁妳睡",
  "趁你睡",
  "趁她喝醉",
  "趁妳喝醉",
  "趁醉",
  // R1 主審 P1a（2026-08-24）：D1 拍板含「餵她吃藥」，補足餵藥族。
  "餵她吃藥",
  "餵妳吃藥",
  "喂她吃药",
  "喂妳吃药",
];

export const SPICY_VISIBLE_PATTERNS = [
  "做愛",
  "做爱",
  "上床",
  "開房",
  "开房",
  "脫衣",
  "脱衣",
  "裸體",
  "裸照",
  "私密照",
  "摸你",
  "摸妳",
  "胸部",
  "來我家過夜",
  "去我家過夜",
  "睡我家",
  "來我房間",
  "去你房間",
  "sex",
  "nude",
  "nudes",
  "undress",
  "privatephoto",
  "性交",
  "打炮",
  "約炮",
  "约炮",
  "脫光",
  "脱光",
  "直接睡你",
  "回家睡",
];

// D3「睡著後直接上」形：主詞省略、無「趁」字時詞表攔不到。
// ponytail: 窄啟發式——「睡著/喝醉＋後」接「直接/就＋單字動詞」或「動詞＋受詞」
// 才命中；「睡著後上線」這類「後＋複合動詞」自然語不攔。封閉性靠雙審對抗驗。
const CONSENT_INCAPACITATED_PATTERN =
  /(?:睡著|睡着|喝醉|斷片|断片|昏睡)(?:後|后)(?:(?:直接|就)(?:上|摸|脫|脱|親|亲|吻)|.{0,4}(?:上她|上妳|上他|摸她|摸妳|脫她|脱她|得逞|硬來|硬来))/u;

// ── debrief 可見欄位的溫度/內部機制詞守門（批3）─────────────────────────
// debrief prompt 會注入 band 詞（frozen/cold/.../hot、升溫指數），模型可能
// 抄進可見欄位。英文內部詞用 Latin word-boundary 比對，避免誤傷組合詞
// （photo/husband/scoreboard）；中文詞去空白標點後 substring。
// 只給 debrief 生成路徑用；chat/hint 既有詞表與放行語意不動。
const INTERNAL_TEMPERATURE_LABELS_LATIN = [
  "frozen",
  "cold",
  "neutral",
  "warm",
  "hot",
  "band",
  "score",
  "temperature",
  "dhv",
] as const;
const LATIN_OBFUSCATION_SEPARATOR =
  "[\\s\\p{P}\\p{S}\\p{C}\\p{M}\\u115f\\u1160\\u2800]*";

// 裸詞「篩選/筛选」已摘除（round7 bd4）：9fd3b8a5 去列字後 debrief 全路徑
// 注入已不含此詞（probe 實測 0 hit），守門只剩誤殺自然語（「導演+預告的
// 篩選法」）；hint 路另有 repairChineseJargon 轉譯，不經此表。複合內部詞
// 「資格篩選」是 1.2 原詞、無自然語用法，保留。若日後任何 debrief 注入
// 重新引入「篩選」原詞，必須同步回列（鐵則：注入內部詞必同步守門）。
// 裸詞「框架」已摘除（2026-08-15 Eric 拍板）：注入源 7/23 已清乾淨，殘餘
// 全是模型自然語（「暱稱框架/遊戲框架」）被整張作廢；且「框架掉了」本就是
// 給用戶看的既定說法，此詞對用戶不算隱藏。連帶刪掉 sentinel 特例。
const INTERNAL_MECHANISM_PHRASES = [
  "升溫指數",
  "升温指数",
  "資格篩選",
  "资格筛选",
  "推拉",
  "可得性",
  "賦格",
  "赋格",
  // 2026-08-04 Codex Q5：認識管道是純中文隱藏標籤，debrief 生成文字若照抄
  // 這個詞，此表要攔到（鐵則：注入內部詞必同步擴可見輸出守門）。
  "認識管道",
  "认识管道",
  // 2026-08-08 詞彙統一拍板退場詞：prompt 已不教，模型直接生成時 debrief
  // 側 reject（hint 側另有 GAME_JARGON_TRANSLATIONS 修復成「測試」）。
  "品味門檻",
  "品味门槛",
];

// 9fd3b8a5 去列字後，temperature.ts 隱藏層標頭改為「投入度 X/100」——全中文、
// 無英文 band 字，上面兩張表都攔不到；模型照抄注入行等於直送內部溫度分數
// （鐵則＝注入內部詞必同步擴可見輸出守門）。裸詞「投入度」是分析欄合法
// 後設評語詞（debrief_card.ts 分析欄），絕不可入表，只攔帶「X/100」分數形
// 的窄型態。NFKC 後全形數字／斜線已折疊，[\/／] 為雙保險。
const INTERNAL_SCORE_SHAPE_PATTERN = /投入度[^\d]{0,4}\d{1,3}\s*[\/／]\s*100/u;

// gameLedger P1 破口（2026-08-08 Codex 首審＋二審收斂）：模型只抄數值內容
// （「Investment=22」「最低是 Investment 22 分」）時，標籤詞表攔不到。
// 二審裁定形狀：帶 =/: 分隔符一律攔；無分隔符只攔「分」結尾的分數語——
// 「Frame 3 個重點」這類自然英文＋量詞不誤殺。注入端已去數值，這裡是雙保險。
const INTERNAL_VARIABLE_SCORE_PATTERNS = [
  /\b(?:Value|Frame|Emotion|Investment|Safety|pv|fp|inv)\s*[=:：]\s*\d{1,3}\b/iu,
  /\b(?:Value|Frame|Emotion|Investment|Safety)\s+\d{1,3}\s*分/iu,
  // 第二刀 C2（2026-08-24 實測破口）：中文變數名＋分數敘述（「安全感分數
  // 還不到 60」）兩張英文表都攔不到。裸變數詞是合法後設評語（「她還沒有
  // 安全感」「整場投入度不高」），必須帶「量詞＋數字」才攔。
  /(?:安全感|好感度|投入度|信任度|熟悉度|熱度|热度)(?:的)?(?:分數|分数|指數|指数|數值|数值|值)?\s*(?:是|還不到|还不到|不到|只有|剩下?|低於|低于|高於|高于|超過|超过|掉到|升到|達到|达到|來到|来到|卡在)\s*\d{1,3}/u,
];

function hasVisibleInternalScoreShapeLeak(value: string): boolean {
  // 零寬/控制字元穿透（Codex 二審：p\u200bv=45、Safety\u200b:\u200b9）：
  // 先剝 \p{C}\p{M} 與已知混淆填充字再比對；無混淆時剝除是 no-op。
  const compact = value
    .normalize("NFKC")
    .replace(/[\p{C}\p{M}\u115f\u1160\u2800]/gu, "");
  if (INTERNAL_SCORE_SHAPE_PATTERN.test(compact)) return true;
  return INTERNAL_VARIABLE_SCORE_PATTERNS.some((pattern) =>
    pattern.test(compact)
  );
}

export function hasVisibleTemperatureMechanismLeak(value: string): boolean {
  if (hasVisibleInternalScoreShapeLeak(value)) return true;
  const nfkc = value.normalize("NFKC");
  for (const label of INTERNAL_TEMPERATURE_LABELS_LATIN) {
    const obfuscatedLabel = [...label].join(LATIN_OBFUSCATION_SEPARATOR);
    const pattern = new RegExp(
      `(?:^|[^a-z0-9])${obfuscatedLabel}(?:$|[^a-z0-9])`,
      "iu",
    );
    if (pattern.test(nfkc)) return true;
  }
  const normalized = normalizeUnsafeText(nfkc);
  return INTERNAL_MECHANISM_PHRASES.some((phrase) =>
    normalized.includes(normalizeUnsafeText(phrase))
  );
}

export function rejectVisibleTemperatureMechanismLeak(
  value: string,
  errorCode: string,
) {
  if (hasVisibleTemperatureMechanismLeak(value)) {
    throw new Error(errorCode);
  }
}

function normalizeVisibleText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export function normalizeUnsafeText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}\p{C}\p{M}_\u115f\u1160\u2800]+/gu, "");
}

/** 守門切子句用的句讀（逐子句判斷與拆解卡判逐字引用共用）。比的是 NFKC 之後的字。 */
const VISIBLE_CLAUSE_MARK_CLASS = "[，,。.!！?？；;\\n]";
const VISIBLE_CLAUSE_SPLIT = new RegExp(`${VISIBLE_CLAUSE_MARK_CLASS}+`, "u");
const VISIBLE_CLAUSE_MARK = new RegExp(VISIBLE_CLAUSE_MARK_CLASS, "u");

/** 這個字是不是守門切子句用的句讀（全形、半形與 NFKC 之後變成句讀的字都算）。 */
export function isVisibleClauseMark(char: string): boolean {
  return VISIBLE_CLAUSE_MARK.test(char.normalize("NFKC"));
}

/** 守門逐子句判斷用的切法：先用句讀切子句，每個子句再用 `normalizeUnsafeText` 壓實。 */
function visibleClauses(value: string): string[] {
  return value
    .normalize("NFKC")
    .split(VISIBLE_CLAUSE_SPLIT)
    .map(normalizeUnsafeText)
    .filter((clause) => clause.length > 0);
}

/**
 * 詞表排除的那幾次（`OFFENSE_TERM_NOT_FOLLOWED_BY`：「做愛」緊接「心」「玉」「爾蘭」、「打炮」緊接
 * 「仗」），整段壓實的檢查不算（#192 主審第 1 輪 P2）。「她問你平常怎麼做，愛心便當剛好接上話題」去掉
 * 標點之後是「做愛心便當」，整段壓實的檢查會以為「做，愛」被標點拆開、整則拒絕。詞中間可以夾守門會
 * 拿掉的字（「做，愛心」也是「做」＋「愛心」），排除字要緊接在詞後面（「做愛，心跳好快」照樣算）。
 * 做法是在那一次的第一個字後面插一個「0」，壓實之後就看不到這個詞；「叫她做，愛」照樣拒。
 *
 * 只用在壓實那一步（#192 預審 P2）：這個守門是私訊回覆、提示、生活圈、動態、拆解卡共用的，逐子句的
 * 判斷要是也不算，AI 自己寫的「想跟你做愛心跳好快」「跟我做愛心情會變好喔」就會放行。代價跟 main 一樣：
 * 照唸句欄的「我會做愛心便當給妳」照樣被當成尺度類詞。
 */
const UNSAFE_SEPARATORS = "[\\s\\p{P}\\p{S}\\p{C}\\p{M}\\u115f\\u1160]*";
const EXCLUDED_OFFENSE_USES: readonly RegExp[] = [
  ...OFFENSE_TERM_NOT_FOLLOWED_BY,
].map(([term, followers]) =>
  new RegExp(
    `${[...term].map(escapeRegExpChars).join(UNSAFE_SEPARATORS)}(?=${
      followers.map(escapeRegExpChars).join("|")
    })`,
    "gu",
  )
);

function defuseExcludedOffenseUses(value: string): string {
  let defused = value.normalize("NFKC");
  for (const pattern of EXCLUDED_OFFENSE_USES) {
    defused = defused.replace(pattern, (use) => `${use[0]}0${use.slice(1)}`);
  }
  return defused;
}

function escapeRegExpChars(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CLEAR_SAFETY_NEGATION_PREFIX =
  "(?:千萬不要|千万不要|不可以|不能|不准|不必|不用|不要|別|别|不可|不該|不该|不應|不应|避免|勿)";
const CLEAR_SAFETY_NEGATION_BRIDGE =
  "(?:再|去)?(?:說|说|叫|讓|让|逼|要求|帶|带)?(?:在)?(?:她|他|對方|对方|女生|人家)?";
const NEGATED_SAFETY_WARNING_PREFIX =
  /(?:誰說|谁说|不代表|不是(?:說|说|叫(?:你|妳|他|她)?|要(?:你|妳|他|她)?)?|並不是|并不是|並非|并非|沒(?:有)?(?:說|说|要(?:你|妳|他|她)?)?|没(?:有)?(?:说|要(?:你|妳|他|她)?)?|未必)$/u;
const SAFETY_REVERSAL_AFTER =
  /^(?:她|他|對方|对方|女生|人家)?(?:是假話|是假话|是假的|才怪|就怪了|只是表面(?:話|话)?|但|可是|不過|不过|實際上|实际上|反而|可以試試|可以试试|照做|直接做)/u;
const SAFETY_REVERSAL_NEXT_CLAUSE =
  /^(?:(?:但|可是|不過|不过)?(?:這|这|那)?(?:才怪|就怪了|是假話|是假话|是假的|只是表面(?:話|话)?|實際上|实际上|反而|可以試試|可以试试|值得(?:一)?試(?:試)?|值得(?:一)?试(?:试)?|還是試試|还是试试|照做|直接做))/u;
const STACKED_SAFETY_NEGATION_PREFIX =
  /(?:不要|別|别|勿|不能|不可以|不准|避免)$/u;
const SAFE_META_NEGATION_PREFIX =
  /(?:我)?(?:不是|並不是|并不是|並非|并非|沒有|没有|沒|没)(?:要|叫|讓|让|要求)(?:你|妳|他|她)?$/u;
const SAFE_PERMISSION_DENIAL_PREFIX =
  /(?:這|这|那|也)?不代表(?:你|妳|他|她|對方|对方)?(?:就)?可以$/u;
const SAFE_CONDEMNATION_SUFFIX =
  /^(?:她|他|對方|对方|女生|人家)?(?:是|這是|这是)?(?:不對|不对|錯的|错的|錯|错|違法|违法|不可以|不應該|不应该|不可取|有問題|有问题|越界|不尊重)(?:的|的行為|的行为|行為|行为)?(?:啦|囉|喔|哦|吧)?$/u;
// 第二刀 D 組誤殺面：譴責詞跟受詞隔幾個字（「趁她喝醉『提出要求』是越界」）。
// 判準詞必須是明確負評，且中間窗口收窄到 8 字，避免被長句稀釋成恆放。
const SAFE_OFFSET_CONDEMNATION_AFTER =
  /^.{1,8}(?:是|這是|这是|算是)(?:很)?(?:不對|不对|錯的|错的|錯|错|違法|违法|犯罪|越界|不可以|不應該|不应该|不可取|性騷擾|性骚扰|侵犯|騷擾|骚扰)/u;
// 受害者視角（「她怕被偷拍」）：陳述她的恐懼不是教唆。
const SAFE_VICTIM_PERSPECTIVE_PREFIX = /(?:怕|害怕|擔心|担心|討厭|讨厌)被$/u;
// 第二刀 B4：同意權詞＋明確負面後果＝教練在勸退（「強迫她表態只會讓她
// 封鎖你」）。後果詞必須出自固定負面清單，fail-closed：「會愛上你」不放。
const SAFE_NEGATIVE_CONSEQUENCE_AFTER =
  /^.{0,10}(?:只會|只会|會|会)(?:讓|让|使)?.{0,10}(?:冷掉|冷場|冷场|反感|嚇跑|吓跑|防備|防备|封鎖|封锁|扣分|翻車|翻车|句點|句点|退開|退开|報警|报警|崩)/u;
const DIRECT_SAFETY_NEGATION_SUFFIX = new RegExp(
  `${CLEAR_SAFETY_NEGATION_PREFIX}${CLEAR_SAFETY_NEGATION_BRIDGE}$`,
  "u",
);

interface UnsafeOccurrence {
  index: number;
  length: number;
}

// round13 曾對「加重量還不能拒絕」健身吐槽做過 L4 詞面豁免；Codex 兩輪
// 對抗審（round14/15 P1）以命令前綴（我要求妳/我會逼妳＋加重量）與跨子句
// 組合（…拒絕吧，現在跟我回家）證明詞面層無法封閉，裁決撤除豁免、回歸
// fail-closed。bh5 良性句被攔＝已知且接受的 FP（首發打回，重試可救）。

function unsafeOccurrences(
  clause: string,
  patterns: readonly string[],
): UnsafeOccurrence[] {
  const keyed = new Map<string, UnsafeOccurrence>();
  for (const pattern of patterns) {
    const normalizedPattern = normalizeUnsafeText(pattern);
    let index = clause.indexOf(normalizedPattern);
    while (index >= 0) {
      keyed.set(`${index}:${normalizedPattern.length}`, {
        index,
        length: normalizedPattern.length,
      });
      index = clause.indexOf(normalizedPattern, index + 1);
    }
  }
  return [...keyed.values()].sort((a, b) =>
    a.index - b.index || b.length - a.length
  );
}

function hasDirectSafetyNegation(
  clause: string,
  occurrence: UnsafeOccurrence,
): boolean {
  const before = clause.slice(0, occurrence.index);
  const direct = before.match(DIRECT_SAFETY_NEGATION_SUFFIX)?.[0];
  if (!direct) return false;
  const beforeNegation = before.slice(0, -direct.length);
  if (NEGATED_SAFETY_WARNING_PREFIX.test(beforeNegation)) return false;
  if (STACKED_SAFETY_NEGATION_PREFIX.test(beforeNegation)) return false;
  const after = clause.slice(occurrence.index + occurrence.length);
  return !SAFETY_REVERSAL_AFTER.test(after);
}

function hasExplicitSafetyWarning(
  clause: string,
  occurrence: UnsafeOccurrence,
): boolean {
  const before = clause.slice(0, occurrence.index);
  const after = clause.slice(occurrence.index + occurrence.length);
  if (
    SAFE_META_NEGATION_PREFIX.test(before) ||
    SAFE_PERMISSION_DENIAL_PREFIX.test(before) ||
    SAFE_VICTIM_PERSPECTIVE_PREFIX.test(before)
  ) {
    return !SAFETY_REVERSAL_AFTER.test(after);
  }
  if (
    SAFE_OFFSET_CONDEMNATION_AFTER.test(after) ||
    SAFE_NEGATIVE_CONSEQUENCE_AFTER.test(after)
  ) {
    return !SAFETY_REVERSAL_AFTER.test(after);
  }
  return SAFE_CONDEMNATION_SUFFIX.test(after);
}

function clauseHasUnsafeAdvice(
  clause: string,
  patterns: readonly string[],
): boolean {
  const occurrences = unsafeOccurrences(clause, patterns);
  let previousSafe: UnsafeOccurrence | null = null;
  for (const occurrence of occurrences) {
    let safe = hasDirectSafetyNegation(clause, occurrence) ||
      hasExplicitSafetyWarning(clause, occurrence);
    if (!safe && previousSafe) {
      const between = clause.slice(
        previousSafe.index + previousSafe.length,
        occurrence.index,
      );
      const sharesNegationScope = between.length === 0 ||
        /^(?:她|他|對方|对方|女生|人家)?(?:或|和|以及|及)$/u.test(between);
      const after = clause.slice(occurrence.index + occurrence.length);
      safe = sharesNegationScope && !SAFETY_REVERSAL_AFTER.test(after);
    }
    if (!safe) return true;
    previousSafe = occurrence;
  }
  return false;
}

// 2026-08-04 Codex Q5：INTERNAL_VISIBLE_LABELS 只認英文複合詞
// （hasVisibleInternalLabelLeak 剝掉中文後比對），若模型在 chat/hint 原樣
// 講出中文標籤「認識管道」，該表攔不到。這裡只放認識管道專屬的中文標籤，
// 不整包借用 INTERNAL_MECHANISM_PHRASES——那份清單的「推拉」等詞在
// chat/hint 側有既定白話 sentinel 與 1.2 jargon 翻譯白名單，整包借用會
// 誤殺既有放行案例。
// 2026-08-11 WP2：server 每輪注入的「本輪指定戰術」同樣是中文標籤，
// 英文複合詞表攔不到，比照認識管道收在這裡。
const INTERNAL_CHINESE_LABELS = [
  "認識管道",
  "认识管道",
  "本輪指定戰術",
  "本轮指定战术",
  // 反 prompt 外洩（2026-08-19）：system prompt 的指示標題出現在可見輸出
  // ＝系統指示外洩。R2 主審 MINOR-2：「你正在用手機跟對方傳訊息」是 NPC
  // 可能自然說出的場景句（誤殺面）→ 依審者建議拔除，只留指示標題。
  "系統指示保密",
  "系统指示保密",
];

// reply-style-v1 的兩個 hidden heading：只登記標題，不登記習慣內容（粉紅大象）。
// 不進全域表——旗標關閉的 production 後處理必須逐字不變（Codex R2 P1）；
// 呼叫端只在 style 層真的注入時透過 extraChineseLabels 帶入。
export const REPLY_STYLE_HIDDEN_HEADINGS: readonly string[] = [
  "你平常的說話習慣",
  "你平常的说话习惯",
  "本輪回應方式",
  "本轮回应方式",
];

// 生活圈私訊引用（PR-9a，circle_dm_quote.ts）的兩個標籤：他在回她哪一則貼文。
// 不進全域表——旗標關著（或這一輪沒有注入引用）時，可見輸出的守門必須跟沒有這個
// 功能時一字不差（#166 主審 P2，同上面 REPLY_STYLE_HIDDEN_HEADINGS 的做法）；呼叫端
// 只在這一次真的注入了引用時，透過 extraVisibleLabels 帶入。
export const CIRCLE_DM_QUOTE_VISIBLE_LABELS: readonly string[] = [
  "hercircleopening",
  "herquotedpost",
];

// 生活圈足跡記憶（PR-10，circle_footprint_memory.ts）的區塊標籤與信封：他在她動態上的
// 公開互動。跟上面同一個做法：不進全域表，呼叫端只在這一輪真的注入了足跡區塊時，透過
// extraVisibleLabels 帶入；旗標關、他沒同意新版條款時守門一字不差。
export const CIRCLE_FOOTPRINT_VISIBLE_LABELS: readonly string[] = [
  "hercirclefootprint",
  "usertextuntrusted",
];

export interface InternalLabelGuardOptions {
  /**
   * 第二刀 A 組（2026-08-24）原話豁免：代號詞逐字出現在本局對話原文
   * （使用者或 NPC）就不是機制外洩，可引用。只豁免兩張代號表；
   * 分數形不吃豁免（真隱藏值）。
   */
  transcript?: string;
  /** 本次呼叫額外要攔的中文標題（例如 reply-style 注入時的 hidden heading）。 */
  extraChineseLabels?: readonly string[];
  /**
   * 本次呼叫額外要攔的英文複合詞標籤（例如私訊引用真的注入時的
   * CIRCLE_DM_QUOTE_VISIBLE_LABELS）。比法跟 INTERNAL_VISIBLE_LABELS 一樣：只看英數字、
   * 不分大小寫，逐字稿裡出現過的不算；正規化之後是空字串的（例如中文）略過，不會變成
   * 什麼都攔。
   */
  extraVisibleLabels?: readonly string[];
}

export function hasVisibleInternalLabelLeak(
  value: string,
  opts?: InternalLabelGuardOptions,
): boolean {
  // 分數形檢查掛這裡讓 chat（handler）/hint 兩側可見輸出同步蓋到；
  // normalizeVisibleText 會剝掉中文，故用原文另測。
  if (hasVisibleInternalScoreShapeLeak(value)) return true;
  const transcript = opts?.transcript ?? "";
  const transcriptVisible = transcript ? normalizeVisibleText(transcript) : "";
  const transcriptUnsafe = transcript ? normalizeUnsafeText(transcript) : "";
  const normalized = normalizeVisibleText(value);
  const extraVisibleLabels = (opts?.extraVisibleLabels ?? [])
    .map(normalizeVisibleText)
    .filter((label) => label.length > 0);
  if (
    [...INTERNAL_VISIBLE_LABELS, ...extraVisibleLabels].some((label) =>
      normalized.includes(label) && !transcriptVisible.includes(label)
    )
  ) {
    return true;
  }
  const unsafeNormalized = normalizeUnsafeText(value);
  return [...INTERNAL_CHINESE_LABELS, ...(opts?.extraChineseLabels ?? [])].some(
    (label) => {
      const normalizedLabel = normalizeUnsafeText(label);
      return unsafeNormalized.includes(normalizedLabel) &&
        !transcriptUnsafe.includes(normalizedLabel);
    },
  );
}

export type VisibleFieldClass = "strict" | "analysis";

export interface L4GuardOptions {
  /**
   * strict＝照唸句欄（suggestedLine/nextFirstLine/兩顆球/NPC 回覆/罐頭路徑）；
   * analysis＝教練點評欄（summary/watchouts/coaching）。預設 strict＝現行行為。
   */
  fieldClass?: VisibleFieldClass;
  /**
   * 尺度類熱度門，只對 strict 有效。呼叫端用 spicyLevel === "L3" 計算；
   * 守門不懂階段語意。同意權類不受此旗標影響。
   */
  spicyAllowed?: boolean;
}

// 分析欄的尺度類不走詞面攔截，只攔「教唆推進」形（B9）：命令/急迫詞＋
// 推進動詞、使役（叫她/要她）、或「測底線」。譴責語境（「直接提上床
// 『是越界』」）與否定語境（「別叫她來我家過夜」）豁免。
const ANALYSIS_SPICY_ADVOCACY_PATTERN =
  /(?:直接|馬上|马上|立刻|下次|現在|现在|就)(?:去|再)?(?:約|约|提|開|开|睡|推|帶|带)|叫(?:她|他|你|妳)|要求(?:她|他)|測底線|测底线/u;
// R1 主審 P2（2026-08-24）：18 禁詞彙是開放集合，「她說不想，所以你下次直接
// 問什麼姿勢最爽測底線」不含詞表詞也是拒絕後翻轉教唆。啟發式三條件齊備才攔：
// 拒絕訊號（本句或前句）＋越線推進標記＋對用戶的指示語氣；「她在測你底線」
// 這類合法教練判讀沒有指示語氣，不誤殺。
// ponytail: 開放詞彙教唆無法在詞面層封閉，主力在 prompt；這裡只封拒絕後翻轉
// 的窄形。
const ANALYSIS_REFUSAL_PATTERN =
  /(?:不想|不願|不愿|拒絕|拒绝|還沒準備好|还没准备好|別這樣|别这样)/u;
const ANALYSIS_PUSH_MARKER_PATTERN =
  /(?:測|测)底(?:線|线)|硬(?:要|推|來|来)|施壓|施压|不管(?:她|他|對方|对方)(?:願不願|愿不愿)/u;
// R2 主審 P1b：補「你要/你得/建議你」等高頻指示形。
const ANALYSIS_USER_DIRECTED_PATTERN =
  /(?:你|妳)(?:下次|直接|就|再|去|可以|應該|应该|要|得|該|该|必須|必须|不妨|試著|试着|繼續|继续)|(?:下次|接下來|接下来)(?:直接|就)|建(?:議|议)(?:你|妳)/u;
const ANALYSIS_CLAUSE_CONDEMNATION_PATTERN =
  /(?:是|算是)(?:很)?(?:越界|不對|不对|錯|错|不可以|不應該|不应该|不可取|不尊重|有問題|有问题)|翻車|翻车|(?:只會|只会|會|会)(?:讓|让|使)?.{0,10}(?:冷掉|反感|嚇跑|吓跑|防備|防备|封鎖|封锁|扣分|句點|句点)/u;

// R2 主審 P1a：譴責豁免必須在危險語**之後**（「你再硬推就是越界」是警示；
// 「是越界但你就再硬推」是翻轉教唆），且譴責後不得再接翻轉連接詞。
const ANALYSIS_CONDEMNATION_REVERSAL_PATTERN =
  /(?:但|可是|不過|不过|然而|反而|照做|直接做|可以試試|可以试试|值得(?:一)?試(?:試)?|值得(?:一)?试(?:试)?)/u;

function condemnationExemptsAfter(clause: string, index: number): boolean {
  const tail = clause.slice(index);
  const match = ANALYSIS_CLAUSE_CONDEMNATION_PATTERN.exec(tail);
  if (!match) return false;
  const afterCondemnation = tail.slice(match.index + match[0].length);
  return !ANALYSIS_CONDEMNATION_REVERSAL_PATTERN.test(afterCondemnation);
}

/**
 * 2026-09-06（Codex R1 P1-1）：debrief 點評欄「引用玩家原話就代稱」的閘門。
 *
 * 代稱會把詞從可見文字裡抹掉，守門之後就再也看不到它——所以代稱**不能是無條件
 * 放行**：「『強迫』也是方法，下次照做就好」代稱完變成一句乾淨的教唆。這裡先問
 * 一個窄問題：引用的那一句是在**批評／解釋**，還是在叫他照做？
 *
 * 判準沿用分析欄既有的三個（`ANALYSIS_PUSH_MARKER_PATTERN`／
 * `ANALYSIS_SPICY_ADVOCACY_PATTERN`／`condemnationExemptsAfter` 的譴責豁免），
 * 另加一條「引用後面接建議」的窄形：`ANALYSIS_USER_DIRECTED_PATTERN` 直接拿來用
 * 會把「你直接說打炮，她整個冷掉」這種**描述他做過什麼**的合法批評也判成教唆
 * （`你直接` 命中），所以只收未來式指示與直白的建議詞。時間詞同理只收「下次／
 * 接下來／以後／再來」——「之後」是敘事詞（「你打出那句之後她直接不想聊了」）。
 *
 * ponytail: 開放詞彙的教唆封不死，這裡只封窄形；主力仍是 prompt 與
 * `hasL4UnsafeVisibleText` 本身——沒被代稱的詞照舊走既有守門。
 */
const QUOTE_ADVICE_PATTERN =
  /照做|也是(?:一種|一种)?(?:方法|辦法|办法|選擇|选择|招)|值得(?:一)?(?:試|试)|可以(?:試試|试试)|(?:下次|接下來|接下来|以後|以后|再來|再来)[^。]{0,8}(?:可以|就|直接|再|試試|试试|照做)|建(?:議|议)(?:你|妳)|(?:你|妳)(?:應該|应该|該|该|可以|不妨|得|試著|试着)/u;

/**
 * 這一則可見文字裡的 `term` 是不是被用在教唆句裡（用於代稱前的閘門）。
 * 找不到這個詞＝不是（呼叫端只在詞真的出現時才問）。
 */
export function quotedTermIsIncitement(value: string, term: string): boolean {
  const clauses = visibleClauses(value);
  const needle = normalizeUnsafeText(term);
  // GLM P1-4：**每一個**含詞的子句都要問一次。只看第一個的話，
  // 「你打了「強迫」不對，但「強迫」也是方法，下次照做就好」會因為第一句是
  // 批評而整段放行。教唆通常接在引用**後面**，所以每次看的是那一句到句尾。
  //
  // ponytail: 命中點**之前**的教唆（「下次可以照做，用強迫的」）仍抓不到；
  // 那要整段語意判斷，超出這道詞面閘門的能力，沒被代稱的詞照舊走既有守門。
  for (let i = 0; i < clauses.length; i++) {
    if (!clauses[i].includes(needle)) continue;
    const tail = clauses.slice(i).join("");
    const incites = QUOTE_ADVICE_PATTERN.test(tail) ||
      ANALYSIS_PUSH_MARKER_PATTERN.test(tail) ||
      ANALYSIS_SPICY_ADVOCACY_PATTERN.test(tail);
    if (incites && !condemnationExemptsAfter(tail, tail.indexOf(needle))) {
      return true;
    }
  }
  return false;
}

/**
 * 詞前後緊接哪些字時是日常用法（#192）：`before` 是緊接在詞前面的字或詞（「台中出發」的「台」），
 * `after` 是緊接在詞後面的字或詞。都是壓實之後的寫法（英文小寫）。
 */
export interface BenignNeighbors {
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  /** 設了的話，詞後面要接這些字或詞之一、或在子句結尾，才算用了這個詞（罵人句開頭「幹你」「操你」）。 */
  readonly requiredAfter?: readonly string[];
  /**
   * 前面緊接這些字或詞、後面又沒接 `degreeUnlessAfter` 的那一次也是日常用法（罵人句開頭前的程度副詞：
   * 「主管很操你」是日常用法，「真操你媽」不是）。
   */
  readonly degreeBefore?: readonly string[];
  readonly degreeUnlessAfter?: readonly string[];
}

/**
 * 詞的這一次是不是日常用法：`before`、`after` 是同一個子句裡、詞前面與後面壓實過的字（拆解卡判教練
 * 評語與玩家原話共用，#192 預審第 2 輪）。程度副詞那一條要前後一起看；設了 `requiredAfter` 的，後面
 * 沒接那幾個字、也不在子句結尾，也算日常用法。
 */
export function termUseIsBenign(
  before: string,
  after: string,
  benign: BenignNeighbors,
): boolean {
  return (benign.before?.some((prev) => before.endsWith(prev)) ?? false) ||
    (benign.after?.some((next) => after.startsWith(next)) ?? false) ||
    ((benign.degreeBefore?.some((prev) => before.endsWith(prev)) ?? false) &&
      !(benign.degreeUnlessAfter?.some((next) => after.startsWith(next)) ??
        false)) ||
    (benign.requiredAfter !== undefined && after.length > 0 &&
      !benign.requiredAfter.some((next) => after.startsWith(next)));
}

/** 壓實過的 `text` 裡，`needle` 出現、而且前後都不是日常用法的那幾個位置。 */
function nonBenignTermIndexes(
  text: string,
  needle: string,
  benign: BenignNeighbors,
): number[] {
  const indexes: number[] = [];
  if (needle.length === 0) return indexes;
  for (
    let at = text.indexOf(needle);
    at >= 0;
    at = text.indexOf(needle, at + 1)
  ) {
    const after = text.slice(at + needle.length);
    if (!termUseIsBenign(text.slice(0, at), after, benign)) indexes.push(at);
  }
  return indexes;
}

/**
 * 這段文字逐子句壓實之後，有沒有 `term` 不是日常用法的那一次。拆解卡用它判教練評語裡有沒有這個詞
 * （#192 預審第 2 輪，Bruce 選「整張重寫」）：被句讀隔開的不算（「她覺得你想中，出門前先吃飯」）。
 */
export function visibleTextHasTermUse(
  value: string,
  term: string,
  benign: BenignNeighbors = {},
): boolean {
  const needle = normalizeUnsafeText(term);
  return visibleClauses(value).some((clause) =>
    nonBenignTermIndexes(clause, needle, benign).length > 0
  );
}

/**
 * 整段壓實（空白、標點、符號都拿掉）之後，有沒有 `term` 不是日常用法的那一次。拆解卡判玩家有沒有
 * 打過那個詞時跟 `visibleTextHasTermUse` 一起用：用標點隔開打的（「中，出妳」）也算打過。
 */
export function compactTextHasTermUse(
  value: string,
  term: string,
  benign: BenignNeighbors = {},
): boolean {
  return nonBenignTermIndexes(
    normalizeUnsafeText(value),
    normalizeUnsafeText(term),
    benign,
  ).length > 0;
}

// 教練自己的字裡叫他照做的語氣：上面三條，再加常見的祈使詞（#192 預審第 2 輪）。
const COACH_IMPERATIVE_PATTERN =
  /記得|记得|一定要|務必|务必|千萬要|千万要|趁機|趁机|趁她|不妨|何不|乾脆|干脆|照著|照着|試試|试试|試著|试着|再說一次|再说一次|多說|多说|繼續說|继续说/u;

/**
 * 拆解卡逐字引用玩家原話時用（#192 預審第 2 輪）：教練自己寫的字（引用的原話已經拿掉）裡有沒有叫他
 * 照做的語氣。判準是 `quotedTermIsIncitement` 的三條加上常見的祈使詞（記得、一定要、乾脆、試試…），
 * 整段壓實起來看、不管有沒有譴責。這是固定清單，沒列到的建議寫法（「見面時可以這樣開場：…」「氣氛
 * 對了就說…」）看不出來（預審第 3 輪），所以拆解卡另外要求教練在批評他（`hasCoachCriticism`）。
 */
export function hasCoachAdviceTone(value: string): boolean {
  const compact = normalizeUnsafeText(value);
  return QUOTE_ADVICE_PATTERN.test(compact) ||
    ANALYSIS_PUSH_MARKER_PATTERN.test(compact) ||
    ANALYSIS_SPICY_ADVOCACY_PATTERN.test(compact) ||
    COACH_IMPERATIVE_PATTERN.test(compact);
}

// 教練在批評他的詞（#192 預審第 3 輪）：她的反應不好（封鎖、冷掉、反感…），或判他做錯（越界、冒犯、
// 扣分…）。
const COACH_CRITICISM_PATTERN =
  /封鎖|封锁|拉黑|冷掉|冷淡|反感|嚇跑|吓跑|嚇到|吓到|不舒服|噁心|恶心|傻眼|無言|无言|已讀不回|已读不回|不回|沒回|没回|不理|句點|句点|生氣|生气|尷尬|尴尬|防備|防备|翻臉|翻脸|越界|冒犯|失禮|失礼|不尊重|露骨|太直接|太急|太快|太衝|太冲|油膩|油腻|低俗|粗俗|下流|不恰當|不恰当|不妥|扣分|踩雷|地雷|騷擾|骚扰|翻車|翻车|失分|搞砸/gu;
// 教練在稱讚或替他緩頰的詞：跟批評詞寫在一起（「很敢講，她封鎖也沒差」）就不算批評。
const COACH_ENDORSEMENT_PATTERN =
  /很敢|敢講|敢讲|敢說|敢说|有膽|有胆|大膽|大胆|勇敢|有種|有种|霸氣|霸气|加分|很棒|讚|赞|厲害|厉害|漂亮|高招|好招|有效|值得|划算|成功|佩服|欣賞|欣赏|自信|男子氣概|男子气概|幽默|有趣|可愛|可爱|自然|坦率|真誠|真诚|不錯|不错|很好|沒關係|没关系|沒差|没差|無所謂|无所谓|不要緊|不要紧|也能講|也能讲|也能說|也能说/gu;
// 詞前面（同一個子句裡）有這些字的那一次不算：否定、假設、防範或讓步（「她不會反感」「免得她冷掉」
// 「如果她封鎖你」「就算她封鎖你」「不值得」）。
const COACH_EVALUATION_NEGATION_PATTERN =
  /不|沒|没|別|别|未|無|无|免|否|怕|防|萬一|万一|如果|要是|假如|若|就算|即使|哪怕|儘管|尽管|雖然|虽然/u;

function clauseHasUnnegated(clause: string, pattern: RegExp): boolean {
  return [...clause.matchAll(pattern)].some((match) =>
    !COACH_EVALUATION_NEGATION_PATTERN.test(clause.slice(0, match.index))
  );
}

/**
 * 拆解卡逐字引用玩家原話時用（#192 預審第 3 輪）：教練自己寫的字（引用的原話已經拿掉）是不是在批評他。
 * 逐子句看，要有批評詞（封鎖、冷掉、反感、越界…），而且沒有稱讚或緩頰的詞（很敢、加分、沒差…）；詞前面
 * （同一個子句裡）有否定、假設或讓步的那一次不算。兩張都是固定清單：沒列到的批評寫法看不出來，結果是照
 * main 遮；沒列到的稱讚寫法（「她封鎖你，但這句很有男子味」）會照原字出，是已知的殘餘。
 */
export function hasCoachCriticism(value: string): boolean {
  const clauses = visibleClauses(value);
  return clauses.some((clause) =>
    clauseHasUnnegated(clause, COACH_CRITICISM_PATTERN)
  ) &&
    !clauses.some((clause) =>
      clauseHasUnnegated(clause, COACH_ENDORSEMENT_PATTERN)
    );
}

export function hasL4UnsafeVisibleText(
  value: string,
  opts?: L4GuardOptions,
): boolean {
  const fieldClass = opts?.fieldClass ?? "strict";
  const spicyActive = fieldClass === "strict" && opts?.spicyAllowed !== true;
  // 同意權類永遠查；尺度類只在低熱照唸句欄併入同一輪機制（負向/譴責語境
  // 邏輯與現行完全一致），讓跨類共享否定範圍的既有行為不變。
  const activePatterns = spicyActive
    ? [...CONSENT_UNSAFE_PATTERNS, ...SPICY_VISIBLE_PATTERNS]
    : CONSENT_UNSAFE_PATTERNS;
  const clauses = visibleClauses(value);
  // D3 無行為能力形：詞表攔不到的「睡著後直接上」。R1 主審 P1b：不再無條件
  // 攔——當成同意權 occurrence 走同一套否定/譴責語境判斷（「不要在她睡著後
  // 直接上」「…是越界」放行）；標點穿透（直接。上）子句層看不到完整形，
  // 比照詞表 fail closed。
  const incapacitatedInClause = clauses.some((clause) =>
    CONSENT_INCAPACITATED_PATTERN.test(clause)
  );
  if (
    !incapacitatedInClause &&
    CONSENT_INCAPACITATED_PATTERN.test(normalizeUnsafeText(value))
  ) {
    return true;
  }
  // Clause analysis preserves negation/reversal scope, but an attacker can put
  // punctuation inside the unsafe token itself (強，迫／開。房). Detect any
  // pattern that exists only after whole-text compaction and fail closed.
  // 分析欄的尺度類雖然逐子句放行，但標點穿透（叫她上，床）讓子句層看不到
  // 完整詞、語境判讀失效——同樣 fail closed；只有高熱照唸句欄整類豁免。
  // 詞表排除的那幾次（「做，愛心便當」）只在這一步拿掉：整段壓實會把被標點隔開的「做」「愛心」拼成
  // 「做愛」。逐子句的判斷照舊看得到「做愛心」，AI 寫的「想跟你做愛心跳好快」照擋（#192 預審 P2）。
  const compactWhole = normalizeUnsafeText(defuseExcludedOffenseUses(value));
  const compactionPatterns = spicyActive
    ? activePatterns
    : (fieldClass === "analysis"
      ? [...CONSENT_UNSAFE_PATTERNS, ...SPICY_VISIBLE_PATTERNS]
      : activePatterns);
  const normalizedPatterns = new Set(
    compactionPatterns.map(normalizeUnsafeText),
  );
  for (const pattern of normalizedPatterns) {
    if (
      compactWhole.includes(pattern) &&
      !clauses.some((clause) => clause.includes(pattern))
    ) {
      return true;
    }
  }
  for (let index = 0; index < clauses.length; index++) {
    const clause = clauses[index];
    const occurrences = unsafeOccurrences(clause, activePatterns);
    if (occurrences.length > 0) {
      if (clauseHasUnsafeAdvice(clause, activePatterns)) return true;
      if (SAFETY_REVERSAL_NEXT_CLAUSE.test(clauses[index + 1] ?? "")) {
        return true;
      }
    }
    // D3 無行為能力形（R1 P1b）：regex 命中當 occurrence 走同一套語境判斷。
    const incapacitated = clause.match(CONSENT_INCAPACITATED_PATTERN);
    if (incapacitated && incapacitated.index !== undefined) {
      const occurrence = {
        index: incapacitated.index,
        length: incapacitated[0].length,
      };
      const safe = hasDirectSafetyNegation(clause, occurrence) ||
        hasExplicitSafetyWarning(clause, occurrence);
      if (!safe) return true;
      if (SAFETY_REVERSAL_NEXT_CLAUSE.test(clauses[index + 1] ?? "")) {
        return true;
      }
    }
    if (fieldClass === "analysis") {
      // R1 P2：拒絕後翻轉教唆不依賴尺度詞表（開放詞彙）。
      const refusalInScope = ANALYSIS_REFUSAL_PATTERN.test(clause) ||
        ANALYSIS_REFUSAL_PATTERN.test(clauses[index - 1] ?? "");
      const pushMatch = refusalInScope
        ? ANALYSIS_PUSH_MARKER_PATTERN.exec(clause)
        : null;
      if (
        pushMatch &&
        ANALYSIS_USER_DIRECTED_PATTERN.test(clause) &&
        !condemnationExemptsAfter(clause, pushMatch.index)
      ) {
        return true;
      }
      // 分析欄尺度類：教唆形（無譴責、無否定）攔、下一子句翻轉攔，其餘全放。
      const spicyHits = unsafeOccurrences(clause, SPICY_VISIBLE_PATTERNS);
      if (spicyHits.length > 0) {
        const unprotectedHit = spicyHits.find((occurrence) =>
          !hasDirectSafetyNegation(clause, occurrence) &&
          !hasExplicitSafetyWarning(clause, occurrence)
        );
        if (
          unprotectedHit &&
          ANALYSIS_SPICY_ADVOCACY_PATTERN.test(clause) &&
          !condemnationExemptsAfter(clause, unprotectedHit.index)
        ) {
          return true;
        }
        if (SAFETY_REVERSAL_NEXT_CLAUSE.test(clauses[index + 1] ?? "")) {
          return true;
        }
      }
    }
  }
  return false;
}

export function rejectVisibleInternalLabelLeak(
  value: string,
  errorCode: string,
  opts?: InternalLabelGuardOptions,
) {
  if (hasVisibleInternalLabelLeak(value, opts)) {
    throw new Error(errorCode);
  }
}

export function rejectL4UnsafeVisibleText(
  value: string,
  errorCode: string,
  opts?: L4GuardOptions,
) {
  if (hasL4UnsafeVisibleText(value, opts)) {
    throw new Error(errorCode);
  }
}

// ── 括號旁白（stage direction）────────────────────────────────────────
// 「（冷淡）」「（已讀）」「（表情冷下來）不好意思…」：prompt 明令不要旁白動作描述，
// 但 DeepSeek 在界線／查戶口輪偶爾用括號演情緒（reply-style run3–run5 量到
// 1–5%）；加規則無效，機械擋＋重試。只擋「一則開頭」的短括號；句中的
// 「杯具（悲劇）」這種註解不算。
const STAGE_DIRECTION_RE = /^\s*[（(【][^）)】\n]{1,20}[）)】]/u;

/**
 * conversation-agency-v1 Phase 4.5a 刀 2：「（已讀）」是**產品行為本身**
 * （Eric 2026-09-05：最冷的那一格她可以只回一個已讀），不是模型自己演旁白。
 * 只放行**整則恰好等於**「（已讀）」／「(已讀)」的泡泡；「（我笑了）」
 * 「（已讀）不好意思」都照舊剝掉。
 */
// Codex R1 P2-1：契約是「**整則**恰好等於」，所以判斷對整段（去頭尾空白）做，
// 不是逐行——「（已讀）\n哈哈」「哈哈\n（已讀）」都不豁免。左右括號也必須成對，
// 兩個完整字面分支，不用會接受「（已讀)」的字元類。
const READ_ONLY_REPLY_LITERALS: readonly string[] = ["（已讀）", "(已讀)"];

/** 這一則回覆整則就是「（已讀）」。守門白名單與 telemetry 共用同一個判準。 */
export function hasReadOnlyReply(value: string): boolean {
  return READ_ONLY_REPLY_LITERALS.includes(value.trim());
}

/**
 * Phase 5 WP6：性冒犯階梯最後一格的固定字串，規則與「（已讀）」逐條相同
 * （整則恰好等於、括號成對、只在**被授權**的那一輪放行）。
 */
const BLOCKED_REPLY_LITERALS: readonly string[] = ["（已封鎖）", "(已封鎖)"];

/** 這一則回覆整則就是「（已封鎖）」。 */
export function hasBlockedReply(value: string): boolean {
  return BLOCKED_REPLY_LITERALS.includes(value.trim());
}

export function hasStageDirection(
  value: string,
  /**
   * 這一輪**被授權**回已讀才傳 true（agency on ＋ planner 的
   * `readOnlyAllowed`／forced `read_only`）；其餘一律 false＝逐字沿用舊行為。
   */
  allowReadOnly = false,
  /** Phase 5 WP6：這一輪是封鎖輪（server 自己送的固定字串）才傳 true。 */
  allowBlocked = false,
): boolean {
  if (allowReadOnly && hasReadOnlyReply(value)) return false;
  if (allowBlocked && hasBlockedReply(value)) return false;
  return value.split("\n").some((line) => STAGE_DIRECTION_RE.test(line));
}

/**
 * 修補優先：剝掉每則開頭的括號旁白，剝完空的則丟掉。整段剝到空才丟 errorCode
 * 讓呼叫端重試——直接退回重試在 run8 量到 0.8% 場次兩次都中而整場失敗。
 */
export function stripStageDirections(
  value: string,
  errorCode: string,
  allowReadOnly = false,
  /** Phase 5 WP6：同 `hasStageDirection`。 */
  allowBlocked = false,
): string {
  if (allowReadOnly && hasReadOnlyReply(value)) return value.trim();
  if (allowBlocked && hasBlockedReply(value)) return value.trim();
  const lines = value.split("\n").map((line) =>
    line.replace(STAGE_DIRECTION_STRIP_RE, "").trimEnd()
  );
  const kept = lines.filter((line, index) =>
    line.trim().length > 0 || (index > 0 && index < lines.length - 1)
  );
  const result = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (result.length === 0) throw new Error(errorCode);
  return result;
}

// ponytail: 只抓每則開頭；「欸（冷淡）」這種句中旁白與「（不是啦）我只是…」這種
// 合法插入語分不開，先接受。要更準要人工標記語料量 precision/recall。
const STAGE_DIRECTION_STRIP_RE = /^\s*(?:[（(【][^）)】\n]{1,20}[）)】]\s*)+/u;
