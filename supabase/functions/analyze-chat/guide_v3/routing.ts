// 什麼請求走 v3：開關 ANALYZE_GUIDE_V3（每次請求讀）＋App 宣告協定版本 3。
// 另外是 F04 的扣費字數：協定版本 ≥3 的 App 會把「她最後一則之後他傳的」也送進來
//（分析要看），但不算費（Eric 10/16）；這條跟開關無關，App 端照同一規則算。
import { ANALYSIS_CONTRACT_VERSION_V3 } from "../no_send_decision.ts";

export type GuideV3Mode = "off" | "test" | "on";

/// 沒設、打錯都當 off。
export function guideV3Mode(raw: string | undefined): GuideV3Mode {
  const value = raw?.trim().toLowerCase();
  return value === "on" || value === "test" ? value : "off";
}

/// 只接新的分析；續看（帶 analysisRunId）一律交給 v2 handler，它認得 v3 的 run
///（只重播、不 retry），也接得住開關剛打開前建立的 v2 run。
export function shouldUseGuideV3(args: {
  readonly mode: GuideV3Mode;
  readonly contractVersion: number;
  readonly accountIsTest: boolean;
  readonly isResume: boolean;
}): boolean {
  if (args.isResume) return false;
  if (args.contractVersion < ANALYSIS_CONTRACT_VERSION_V3) return false;
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// v3 分析順便更新對象記憶（targetProfile）：開關 ANALYZE_GUIDE_V3_MEMORY，跟
/// ANALYZE_GUIDE_V3 一樣 off／test／on（test＝測試帳號）。沒開就不多打這一次模型
///（Eric 2026-10-18）。
export function shouldExtractGuideV3Memory(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 讀局面順便給關係階段、熱度與四個維度（relation.ts）：開關 ANALYZE_GUIDE_V3_RELATION，跟
/// ANALYZE_GUIDE_V3 一樣 off／test／on。沒開就讀局面的提示詞、schema 與送給 App 的判讀一字
/// 不變（Bruce 2026-10-19 路線二）。
export function shouldReadGuideV3Relation(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// v3 分析帶上一輪脈絡（previousRound，見 previous_round.ts）：開關
/// ANALYZE_GUIDE_V3_PREV_ROUND，跟 ANALYZE_GUIDE_V3 一樣 off／test／on。沒開就不讀
/// 這個欄位，兩段提示詞一字不變（Eric 2026-10-18）。
export function shouldUseGuideV3PreviousRound(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 兩段式「正常回覆」實驗（Eric 2026-10-19 兩段式實驗）：開關 ANALYZE_GUIDE_V3_TWO_STAGE，
/// 跟 ANALYZE_GUIDE_V3 一樣 off／test／on。開了才讀局面多幾個標記、寫卡改用拿掉立場段的
/// 提示詞、寫完卡另打一次「為什麼這樣回」；沒開就跟今天一字不差。
export function shouldUseGuideV3TwoStage(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 口吻與斷句交給程式（Bruce 2026-10-20 改法 3，typing_style.ts）：開關 ANALYZE_GUIDE_V3_TYPING_STYLE，
/// 跟 ANALYZE_GUIDE_V3 一樣 off／test／on。開了才把每張卡的稱呼與斷句照他的打字習慣統一；沒開就
/// 跟今天一字不差。
export function shouldUseGuideV3TypingStyle(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 短版稱讚（Bruce 2026-10-20「可以」）：開關 ANALYZE_GUIDE_V3_SHORT_PRAISE，跟 ANALYZE_GUIDE_V3 一樣
/// off／test／on，只在兩段式開著時才有作用（入口把關）。沒開跟今天一字不差。
export function shouldUseGuideV3ShortPraise(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 帶張力改寫法 v2（Bruce 2026-10-21「改」：推拉換成三條不要，見 two_stage_prompts.ts）：開關 ANALYZE_GUIDE_V3_TENSION_STYLE，跟 ANALYZE_GUIDE_V3 一樣
/// off／test／on，只在兩段式開著時才有作用（入口把關）。排卡不變，只換寫卡與說明看到的帶張力寫法。
export function shouldUseGuideV3TensionStyle(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 「這題」「滿→蠻」交給程式（Bruce 2026-10-20 PR #97 再處理，2026-10-21 只用這兩條；phrase_tidy.ts）：開關
/// ANALYZE_GUIDE_V3_PHRASE_TIDY，跟 ANALYZE_GUIDE_V3 一樣 off／test／on。開了才在口吻與斷句之後改這兩種字；
/// 沒開就跟今天一字不差。
export function shouldUseGuideV3PhraseTidy(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 甜話短回（Eric 2026-10-22「照預設」，Bruce 2026-10-22：她說很短的甜話，短短回就好；見 rules.ts arrangeSweetShort）：開關
/// ANALYZE_GUIDE_V3_SWEET_SHORT，跟 ANALYZE_GUIDE_V3 一樣 off／test／on，只在兩段式開著時才有作用（入口把關）。讀局面逐則
/// 多標「撒嬌」，她這一輪有撒嬌的很短的一則時只有一張卡回那句、其他卡回她別的話，沒有別的話就少出幾張；沒開跟今天一字不差。
export function shouldUseGuideV3SweetShort(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 回覆卡的走向（Bruce 2026-11-09 統整報告；docs/plans/2026-11-09-reply-card-directions-spec.md）：開關
/// ANALYZE_GUIDE_V3_DIRECTIONS，off／test／on，只在兩段式開著時才有作用（入口把關）。沒開跟今天一字不差。
export function shouldUseGuideV3Directions(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 走向的規格標題那一句（報告的 B2 臂）：開關 ANALYZE_GUIDE_V3_DIRECTIONS_NOTE，off／test／on，
/// 只在走向也開著時才有作用。
export function shouldUseGuideV3DirectionsNote(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 去尷尬（Bruce 2026-11-21：把 11/20 盲選 19 張尷尬卡的原因從提示詞拿掉；見 card_directions.ts、two_stage_prompts.ts
/// AWKWARD_FIX_*）：開關 ANALYZE_GUIDE_V3_AWKWARD_FIX，off／test／on，只在兩段式開著時才有作用（入口把關）；排卡那兩處只在走向
/// 也開時有作用。沒開跟今天一字不差。
export function shouldUseGuideV3AwkwardFix(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 問句額度（Bruce 2026-11-24 修改規格第 2 版刀 1，docs/plans/2026-11-24-reply-card-phase2-spec.md；11/22、11/23 兩張盲選表上
/// 四個版本 151 張卡，卡片裡有問她的 37 張有 20 張尷尬、沒問的 114 張 27 張）：開關 ANALYZE_GUIDE_V3_ASK_BUDGET，off／test／on，
/// 只在兩段式開時有作用（入口把關）。開了之後只有約她（不是種子）的卡，和走向是「問下去」「接另一則」的卡可以問一句（去尷尬
/// 沒開時，共鳴的「讓她繼續說」本來就是設計來問一句的走向，照留；線上去尷尬開著，不排它），其他卡的
/// 規格都是「不問問題」；走向也開時，她回得冷（黃燈，或標到 B05、B07）不排「問下去」（見 rules.ts arrangeCards、
/// card_directions.ts）。讀局面、寫卡的系統提示詞與說明步驟都不變。沒開跟今天一字不差。
export function shouldUseGuideV3AskBudget(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 聊開了不自動排種子（Bruce 2026-11-24 修改規格第 2 版刀 4；他 2026-11-13 在第二版就同意過「聊開了就自動排一張種子卡可以
/// 拿掉，只有她給了機會才出推進的卡」，PR #121 issuecomment-6848998184，會改掉 10/13 定的「聊開了也種」）：開關
/// ANALYZE_GUIDE_V3_NO_AUTO_SEED，off／test／on，只在兩段式開時有作用（入口把關）。開了之後兩邊各講過兩輪不再排「推進（種子）」，
/// 那一格照沒有推進的排法是接住；她開窗、自己提見面、含糊或明確答應、取消約會時的推進照舊（rules.ts decidePush）。種子本來
/// 排第一張（App 掛「AI 推薦」），開了之後第一張是接住。走向也開時，這一組沒有推進，綠燈、回覆意願高的局面會排到「兩個人」
///（Bruce 2026-11-24「兩個人的畫面稍微變多可以」），它的新寫法在寫卡除雷（ANALYZE_GUIDE_V3_WRITER_TIDY），所以程式規定：
/// 同一個請求寫卡除雷也生效，這個開關才有作用（stream_flow.ts）；只開這一個、或寫卡除雷沒輪到這個帳號，都跟沒開一樣。
/// 讀局面、提示詞的字與說明步驟都不變。沒開跟今天一字不差。
export function shouldUseGuideV3NoAutoSeed(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 寫卡除雷（Bruce 2026-11-24 修改規格第 2 版「字 1–6、9」，docs/plans/2026-11-24-reply-card-phase2-spec.md 第 4 節；其中五處是他
/// 2026-11-13 回過的改法）：開關 ANALYZE_GUIDE_V3_WRITER_TIDY，off／test／on，只在兩段式開時有作用（入口把關）。只改寫卡看到的字，
/// 說明書原文不動（two_stage_prompts.ts WRITER_TIDY_*）：一張卡通常一則、接住不硬加反應、「每張卡都要做到」改成「寫卡時留意」、
/// 「讓她也投入」不是每張都要、兩個人的畫面不憑空造、B44 換新寫法、輕輕誇那一句拿掉例句。另外兩處：讀局面標到 B22、B44 才帶
/// 「## 稱讚」那一段與短版的誇法（plan.ts）；說明步驟看到的條目寫法跟寫卡一致（B44，去尷尬也開時還有 B04）。卡片與說明各多比
/// 新句子的外洩哨兵。讀局面與排卡不變。沒開跟今天一字不差。
export function shouldUseGuideV3WriterTidy(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 只帶這一輪用得到的段落（Bruce 2026-11-24 修改規格第 2 版「字 7、字 8」，docs/plans/2026-11-24-reply-card-phase2-spec.md 第 4 節）：
/// 開關 ANALYZE_GUIDE_V3_WRITER_SCOPED，off／test／on，只在兩段式開時有作用（入口把關）。寫卡的系統提示詞 A5 原本每一輪都帶
/// 五種任務的定義與六種球的接法；開了之後這兩段搬到使用者訊息、放在卡片規格前面，只列這一輪排到的任務與讀局面判的那一種球
///（two_stage_prompts.ts writerScopedA5、writerScopedSection），所以帶張力的手法清單只在有排帶張力的那一輪出現。字照寫卡當下
/// 看到的那一份，一個都不另外改；系統提示詞只多一句指到使用者訊息。曖昧、他的事怎麼寫、口吻、寫卡時留意照舊在系統提示詞。
/// 讀局面、排卡與說明步驟都不變。跟寫卡除雷各自獨立。沒開跟今天一字不差。
export function shouldUseGuideV3WriterScoped(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 寫卡提高思考量（Bruce 2026-11-24 修改規格第 2 版第 5 節，docs/plans/2026-11-24-reply-card-phase2-spec.md）：開關
/// ANALYZE_GUIDE_V3_WRITER_EFFORT，off／test／on，只在兩段式開時有作用（入口把關）。開了之後只有寫卡那一次呼叫的 effort 從
/// low 調到 medium、思考餘裕加大（model_calls.ts GUIDE_V3_WRITE_RAISED_*）；讀局面、說明、對象記憶與其他功能的請求不變，備援
/// 換到 Sonnet 5、4.6 時照各自的預設。提示詞一個字都不變。思考發生在第一張卡之前，所以第一張卡會變慢、每次分析的輸出費用會
/// 變多：Bruce 訂的過關條件是第一張卡比 low 慢不超過 7 秒（中位數與第 90 百分位），要先真跑量過才進盲選。沒開跟今天一字不差。
export function shouldUseGuideV3WriterEffort(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 不記帳不承諾（Bruce 2026-10-22 盲選回覆：交往中她撒嬌或喊累時排「下次約」的卡「不要」，記帳、承諾補償的說法多半就出在那張；
/// Eric 同日「回了 來處理吧」；見 rules.ts withoutCoupleSeed）：開關 ANALYZE_GUIDE_V3_NO_IOU，跟 ANALYZE_GUIDE_V3 一樣
/// off／test／on，只在兩段式開著時才有作用（入口把關）。讀局面多一欄 herTired，交往中她撒嬌或喊累時不排推進（種子）；跟甜話短回
/// 各自獨立。寫卡不變：原本「這一步只寫訊息」第二條多加的記帳、承諾補償說法，Bruce 10/25 盲選看不出比較好（他要留的「晚餐我來想」
/// 這種順手幫忙也被壓少），Eric 同日「照預設」拿掉。沒開跟今天一字不差。
export function shouldUseGuideV3NoIou(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 寫卡瘦身（Bruce 2026-10-26「看B43-B47感覺可以從寫卡prompt 移除 他們對自然度會有影響」；Eric 2026-10-27「照預設」；見 rules.ts
/// pickWriterEntries、two_stage_prompts.ts WRITER_TRIM_A5_EDITS）：開關 ANALYZE_GUIDE_V3_WRITER_TRIM，跟 ANALYZE_GUIDE_V3 一樣
/// off／test／on，只在兩段式開著時才有作用（入口把關）。寫卡的使用者訊息不帶 B43、B45、B46、B47 的觸發與寫法、系統提示詞 A5
/// 「讓她也投入」少一句；B44 留給寫卡（Bruce 2026-10-27 盲選：B44 舊版 4 比 1；Eric 同日「照預設」）。讀局面、排卡（B43–B46 不排
/// 帶張力、B46 不推進、B44／B45 第一張接住、B47 的提醒與三張固定排法）、說明步驟與 trace 照舊。跟其他開關各自獨立；沒開跟今天
/// 一字不差。
export function shouldUseGuideV3WriterTrim(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 玩笑卡看時機（#127 規格第 2 節「刀 2」，docs/plans/2026-11-27-reply-card-phase3-spec.md；Bruce 11/24 決定不動刀 2，11/27 的研究
/// 建議重開，Bruce 2026-12-01「照規格的預設」：照重開寫、開關預設關，用第 4 輪盲選決定上不上）：開關 ANALYZE_GUIDE_V3_JOKE_GATE，
/// off／test／on，只在兩段式開時有作用（入口把關）。綠燈的帶張力只在她虧他、試探他、大笑收尾，或標到 B19、B24、B25 時照排；其他
/// 綠燈局面那一格直接不出、不換成別的卡，少一張、最少 3 張（rules.ts arrangeCards、tensionInvited）。已經不排帶張力的局面
///（B43–B46、已經交往、她撒嬌示愛）照今天換成接住。讀局面、提示詞的字、說明步驟都不變。沒開跟今天一字不差。
export function shouldUseGuideV3JokeGate(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 她說想去不算約（#127 規格第 3 節「刀 5」，docs/plans/2026-11-27-reply-card-phase3-spec.md；Bruce 2026-12-01「照規格的預設」）：開關
/// ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT，off／test／on，只在兩段式開時有作用（入口把關）。讀局面看到的「開窗」加一句定義：她問他什麼時候
/// 有空、說她哪天有空、問他要不要一起，或主動提可以一起去才算；她只是說自己想去某個地方、問地點或怎麼去，算問他的事
///（two_stage_prompts.ts OPEN_WINDOW_STRICT_NOTE）。讀局面與計畫的 B13 觸發換成同一個說法（openWindowStrictEntries）。說明書原文、
/// 排卡規則（decidePush：標對了就不會排推進）都不變。沒開跟今天一字不差。
export function shouldUseGuideV3OpenWindowStrict(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 撒嬌只出兩張（#127 規格第 4 節「刀 3a」，docs/plans/2026-11-27-reply-card-phase3-spec.md；Bruce 2026-12-01「照規格的預設」）：開關
/// ANALYZE_GUIDE_V3_SWEET_TWO，off／test／on，只在兩段式開時有作用（入口把關），而且要甜話短回（ANALYZE_GUIDE_V3_SWEET_SHORT）也生效
///（stream_flow.ts）。甜話短回成立、她心情不差、沒有推進時只出 2 張：甜話短回那張，加一張接住、走向「停在這」回她同樣的感受；
/// 她還說了帶情緒的話時再加一張接那句（rules.ts sweetTwoCards，Bruce 2026-12-02）。她心情差又撒嬌照今天三張（Bruce 11/23 裁決），有推進照今天。讀局面、提示詞的字、說明步驟都不變。
/// 沒開跟今天一字不差。
export function shouldUseGuideV3SweetTwo(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// 寫卡提示詞第二批（#127 規格第 5 節「字 10–13」，docs/plans/2026-11-27-reply-card-phase3-spec.md；Bruce 2026-12-01「照規格的預設」）：
/// 開關 ANALYZE_GUIDE_V3_WRITER_TIDY2，off／test／on，只在兩段式開時有作用（入口把關）。只改寫卡看到的那一份，說明書原文不動
///（two_stage_prompts.ts WRITER_TIDY2_*）：帶張力的材料只從她話裡誇張、好笑的地方來、拿掉三種手法、加她虧他與試探時怎麼接（字 10）；
/// B28 的寫法只講清楚想找什麼，「可以帶一句想見面聊聊看（不給時間）」只寫在第一張接住的規格上（字 11）；連發好幾則時挑一個接
///（字 12）；她問地點或資訊時先給答案、再加一個小提醒（字 13）。說明看到的 B28 跟寫卡一致。卡片與說明各多比新句子的外洩哨兵。讀局面
/// 與排卡不變。沒開跟今天一字不差。
export function shouldUseGuideV3WriterTidy2(args: {
  readonly mode: GuideV3Mode;
  readonly accountIsTest: boolean;
}): boolean {
  return args.mode === "on" || (args.mode === "test" && args.accountIsTest);
}

/// F04 不算費的上限：她最後一則之後他連續傳的，最多 5 則、合計 300 字（字數照
/// billing.ts 的 trim 後長度）。超過、或整段對話都是他的，就照舊全部算費——
/// 不然可以把大段內容標成「他傳的」放在最後，免費分析還繞過 4000 字上限。
export const F04_MAX_EXCLUDED_MESSAGES = 5;
export const F04_MAX_EXCLUDED_CHARS = 300;

/// F04：協定版本 ≥3 的一般文字串流分析，扣費字數與超額確認雜湊不算對話最後面
/// 連續的「他」的訊息（在上限內）。「我說」模式最後一則一定是他的，不適用。
export function billingMessagesFor<
  T extends { readonly isFromMe: boolean; readonly content: string },
>(
  messages: readonly T[],
  request: {
    readonly contractVersion: number;
    readonly plainStreamAnalysis: boolean;
  },
): T[] {
  if (
    request.contractVersion < ANALYSIS_CONTRACT_VERSION_V3 ||
    !request.plainStreamAnalysis
  ) return [...messages];
  let end = messages.length;
  while (end > 0 && messages[end - 1].isFromMe) end--;
  const excluded = messages.slice(end);
  const excludedChars = excluded.reduce(
    (total, m) => total + m.content.trim().length,
    0,
  );
  if (
    end === 0 || excluded.length > F04_MAX_EXCLUDED_MESSAGES ||
    excludedChars > F04_MAX_EXCLUDED_CHARS
  ) return [...messages];
  return messages.slice(0, end);
}
