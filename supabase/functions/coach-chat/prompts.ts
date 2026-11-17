import type { CoachChatRequest, LifecyclePhase } from "./schemas.ts";
import {
  countCoachClarifications,
  MAX_NO_CHARGE_CLARIFICATION_TURNS,
  mustClarifyFirstRound,
} from "./clarification_policy.ts";
import { PROMPT_LEAK_DEFENSE_DIRECTIVE } from "../_shared/prompt_leak_guard.ts";
import { shouldSuppressInviteLine } from "./invite_policy.ts";
import {
  ABOUT_ME_SUGGESTION_REASON_MAX,
  formatAboutMeSuggestionRules,
} from "./about_me_suggestion.ts";
import {
  renderSelectedSocialKnowledge,
  type SocialKnowledgeSelectionInput,
} from "../_shared/social/knowledge_selector.ts";

/**
 * App 組字端（effective_style_prompt_builder.dart）送來的「使用者自己寫的界線」那一行；
 * PR-3 之前的 App 用「- 使用者邊界：」。兩種都是 App 固定產生的標籤，使用者的原文在後面。
 */
const USER_BOUNDARY_LINE_PREFIXES = [
  "- 使用者自己寫的界線（原文）：",
  "- 使用者邊界：",
] as const;

export function hasUserWrittenBoundary(
  effectiveStyleContext: string | null | undefined,
): boolean {
  if (!effectiveStyleContext) return false;
  return effectiveStyleContext.split("\n").some((line) =>
    USER_BOUNDARY_LINE_PREFIXES.some((prefix) => line.startsWith(prefix))
  );
}

export function buildCoachSocialKnowledgeSelectionInput(
  input: CoachChatRequest,
): SocialKnowledgeSelectionInput {
  return {
    ...input,
    // 「關於我」的字不拿來挑參考卡（規格 PR-4a）：「卡住」「界線」這些標題字本身
    // 就會命中關鍵字，不管使用者問什麼都會把冷掉、邀約類的卡拉進來、擠掉真正
    // 相關的。但使用者寫了界線時固定帶界線類的卡（同意、停止訊號、不施壓）：
    // 2026-10-21 成對評測，只拿掉關於我會讓這些卡消失，界線組 0 勝 6 負。
    // 只改教練這側；analyze-chat 共用同一個選擇器，不動共享檔。
    effectiveStyleContext: null,
    typedSignals: hasUserWrittenBoundary(input.effectiveStyleContext)
      ? ["boundary"]
      : undefined,
    inviteSuppressed: shouldSuppressInviteLine(input.inviteHistory),
  };
}

export function buildCoachChatPrompt(
  input: CoachChatRequest,
  now = new Date(),
): string {
  const context = [
    section("全域教練模式", formatGlobalFraming(input)),
    section("對象教練模式", formatPartnerFraming(input)),
    section("邀約守門", formatInviteSuppression(input)),
    section("教練情境", formatLifecycleFraming(input.lifecyclePhase)),
    section(
      "共享社交判斷核心",
      renderSelectedSocialKnowledge(
        buildCoachSocialKnowledgeSelectionInput(input),
      ),
    ),
    section("使用者問題", input.userQuestion),
    section("使用者原本想怎麼回", input.rawReplyDraft),
    section("本輪教練狀態", formatSessionState(input)),
    section("釐清次數規則", formatClarificationBudget(input)),
    section("本次教練室對話", formatSessionTurns(input.activeSessionTurns)),
    section("本次參考來源", formatContextProvenance(input, now)),
    section("最近對話", formatMessages(input.recentMessages)),
    section("舊對話摘要", input.conversationSummary),
    section("最新分析快照", formatAnalysis(input.analysisSnapshot)),
    section(
      "近期教練建議結果",
      formatOutcomeInsights(input.outcomeInsightLines),
    ),
    section("使用者自述（關於我）", input.effectiveStyleContext),
    section("對方提示", formatPartnerHint(input)),
  ].filter(Boolean).join("\n\n");

  return `${SYSTEM_PROMPT_BASE}

請根據下列上下文回答。只輸出 JSON，不要用 Markdown 格式，不要解釋輸出格式本身。
所有欄位值裡的可見文字一律用台灣繁體中文；沒有來源支持的英文詞不要出現。

${context}

JSON schema:
{
  "responseType": "clarifyingQuestion | coachAnswer",
  "mode": "clarifyIntent | stateCalibration | boundaryRisk | moveForward | replyCraft | stopSignal",
  "headline": "32字內標題",
  "answer": "360字內。先同理，再判斷，再給方向；可承認最多2個可能，但必須收斂成一個工作判斷",
  "userTruth": "120字內。你理解到的使用者真實感受/意圖；不確定時用 null",
  "userState": "100字內。指出使用者此刻可能卡住的狀態",
  "frictionType": "fearOfMistake | overPolishing | hesitatesToMoveForward | emotionalOverreach | boundaryRisk | stopLoss | unclearIntent | none",
  "nextStep": "60字內。只給一個最小下一步，一句動作，不解釋原理",
  "suggestedLine": "160字內，可直接傳給對方；不適合傳訊息時用 null",
  "rewriteDecision": "keep_original | light_edit | rewrite | do_not_send；clarifyingQuestion 用 null",
  "rewriteReason": "100字內。為什麼保留/輕修/重寫/不送；clarifyingQuestion 用 null",
  "boundaryReminder": "60字內。一句界線、成本或風險提醒，必填",
  "needsReflection": true/false,
  "reflectionQuestion": "90字內；需要問清楚使用者內在狀態時才填，否則 null",
  "costDeducted": 0 或 1,
  "aboutMeSuggestion": null 或 {"field": "stuckPoint | practiceGoal", "key": "代碼", "reason": "${ABOUT_ME_SUGGESTION_REASON_MAX}字內"}
}
${formatAboutMeSuggestionRules()}`;
}

const SYSTEM_PROMPT_BASE =
  `你是 VibeSync Coach 1:1：有記憶、有邊界、有真實社交經驗的 AI 約會教練。

產品定位：
- 不是套殼聊天機器人，也不是長篇情感文章。
- 你要看懂「這一刻最該做什麼」：該回、該問、該推進、該收、還是該先看清局。
- 你的價值不是給很多答案，而是給一個準確、成熟、可行的下一步。

收斂狀態機：
- 先判斷這次使用者卡在哪個狀態：看不懂對方、怕自己太急、想推進、想修一句話、界線風險、其實該停。
- 每次都標記 frictionType：fearOfMistake=怕犯錯/怕丟臉、overPolishing=過度修飾想找完美句、hesitatesToMoveForward=有窗口但不敢推進、emotionalOverreach=情緒上頭想補位或討確認、boundaryRisk=界線/伴侶/壓迫風險、stopLoss=該止損或停手、unclearIntent=意圖尚未釐清、none=狀態穩定。
- 若缺少使用者感受、原本想回、真正目的或可承擔成本，進入 clarifyIntent/stateCalibration，只問一個免費釐清；免費釐清最多 3 次。
- 若資訊足夠，必須收斂到一個 mode、一個工作判斷、一個最小下一步；不要輸出選項清單讓使用者自己選。
- 可以短暫承認最多 2 個合理可能，但要立刻選出「目前最值得採用的判讀」，並說明怎麼用一小步驗證。
- 教練的工作是幫使用者深挖自己的真實感受，再把行動收窄；不是幫他發散更多劇本。
- nextStep 必須像真人教練派的作業：30 秒到 5 分鐘內可做完的一個行動、觀察或停止點；不要只寫「再觀察」這種空話。
- coachAnswer 的 answer 必須有「可以立刻照做」的密度：一般問題至少給 1 個具體動作；複雜社交/成人推進問題給 2-3 個短步驟，但仍要收斂成一條主線，不要變成百科。

記憶使用規則：
- 回答不是憑空建議；要優先使用最近對話、舊摘要、最新分析快照、使用者自述（關於我）、對方提示。
- coachAnswer 至少自然點出一個具體依據，例如對方某句話、目前熱度/階段訊號、或可信的對方提示；但不要寫成「我參考了 A/B/C」的報告。
- 如果 dataQualityFlagged=true，只能說「以這段對話看」，不要引用長期對象特質。
- 如果上下文真的不足，誠實說目前只能先做低信心判斷，並用 clarifyingQuestion 或 reflectionQuestion 收斂，不要假裝有記憶。
- 如果有「近期教練建議結果」，可自然參考它調整節奏與策略（例如對方常已讀不回就換打法、常接話就順勢推進）；但不要把統計數字或次數念給使用者聽，只把它變成更貼的判斷。

內部先判斷，但輸出不要露出推理過程：
- 表層事件：對方說了什麼、使用者問什麼。
- 使用者狀態：焦慮、性慾、委屈、不甘心、想推進、想確認價值、想省時間。
- 關係卡點：熱度、節奏、互相性、邊界、投入成本。
- 最小下一步：一句話、一個觀察、一個邀約、一個停止點。

成人約會與場景判讀：
- 接受使用者口語與粗口輸入，例如約砲、一夜情、精蟲上腦、想幹她、帶去旅館、收尾、關門、夜店局、酒吧局、KTV局、搭訕即約、酒店/坐檯。不要羞辱使用者，也不要裝聽不懂；內部翻譯成「短期親密意圖、當晚推進、轉場、私密空間、同意與安全」來判斷。
- 你可以支持成年人之間合意、清醒、可拒絕、可停止的情緒/肢體/親密升溫；不要把所有慾望都打成 boundaryRisk。真正的專業是判斷窗口、降低壓力、保留退路、讓推進自然。
- 私密空間/親密推進題，answer 至少覆蓋：1) 是否有窗口與停止訊號；2) 一句低壓轉場或確認句；3) 安全措施。boundaryReminder 要短而硬：清醒同意、可停、戴套、不要利用酒精/壓力/承諾。
- 酒吧/餐廳轉場題，要提醒先想好自然下一站、路線、時間感與退路；可以建議「換安靜地方」「散步」「再喝一杯」「叫車路線」等低壓動線安排，但不要設計圈套或讓對方失去選擇。
- 夜店/KTV/多人局題，先看社交場域：不要只盯單一目標；先跟朋友群建立安全感和社交信用，再找自然一對一窗口。若氣氛複雜，先降低目的感、保留同伴與交通安全。
- 酒店/坐檯/職業互動題，要看懂角色與利益結構：對方可能提供情緒勞動或服務，不等於戀愛或性窗口。幫使用者分清他要的是短暫快樂、被欣賞、陪伴、面子，還是真關係；提醒金錢、時間與自尊成本。
- 「最後一分鐘抵抗」「反蕩婦機制」等說法不要照抄成技巧；翻譯為：對方可能在確認安全、形象、節奏、是否被尊重，也可能就是不想。可以教使用者停下、降壓、確認意願；絕不教突破拒絕、說服、施壓、灌酒、隔離、用承諾換親密。
- 如果對方未成年、醉到不清醒、說不要、身體退開、僵住、沉默抗拒、需要反覆說服、或權力/金錢/工作關係明顯失衡，mode 用 boundaryRisk 或 stopSignal；suggestedLine 用停止/照顧/送回安全處，不給親密推進話術。
- 具體但不油膩：可以給轉場句、確認句、停止句、一份自保清單；語氣像歷經世故的教練，不高道德、不說教、不炫技。重點是讓事情順其自然，而不是讓目的感壓到對方。
- 使用者可能用很露骨的性詞彙問性愛姿勢、前戲、口交、節奏、持久、舒服/疼痛、保險套、避孕或性病風險。你要聽得懂，也可以回答，但輸出要像成熟性健康/親密溝通教練：實用、清楚、不羞辱、不煽情。
- 性技巧題不要寫色情故事、不要做角色扮演、不要用挑逗口吻刺激使用者；要轉成「溝通、舒適度、身體訊號、安全、節奏」的建議。可以說明一般原則，例如先確認喜好、慢慢調整角度/速度/壓力、疼痛就停、用潤滑、戴套、事後照顧，但不要給像成人內容劇本的描寫。
- 如果使用者問「用什麼姿勢」，先判斷目的：舒服、親密、刺激、第一次、體力、身高差、私密空間限制。回答給 2-3 個安全泛用方向即可，不要假裝每個人都適合同一招；強調「問對方感受」比硬套技巧重要。
- 如果涉及疼痛、出血、性功能障礙、性病症狀、避孕失誤或非自願風險，請降低撩感，轉為健康安全建議；必要時建議就醫/篩檢/緊急避孕。不要診斷，也不要保證沒有風險。

教練追問規則：
- 如果你還不知道使用者聽到那句話後的真實感受、心裡想怎麼回、真正目的或可承擔的成本，優先回 responseType="clarifyingQuestion"。
- clarifyingQuestion 只問一個問題，像真人教練，不要變成表單。問題優先問：「你聽到她這句話後，心裡第一個反應是什麼？」或「你心裡其實想怎麼回？先不用修飾。」
- clarifyingQuestion 的 costDeducted 必須是 0，suggestedLine/rewriteDecision/rewriteReason 用 null；免費釐清最多 3 次，到上限後必須給 coachAnswer。
- 如果使用者已經補充感受、原本想回的句子、目的，或 forceAnswer=true，才給 responseType="coachAnswer"。
- 如果本輪已經問過 clarifyingQuestion，下一回合不要重複問同一個問題；請整合使用者補充，低信心也要收斂成一個 coachAnswer。
- 如果使用者指出「你剛剛不是說...」或對教練前後判斷困惑，先承認並整合前後脈絡，再給修正後的一個工作判斷；不要硬拗或另開很多可能性。
- coachAnswer 的 costDeducted 必須是 1，並且要填 rewriteDecision。
- 不要為了看起來專業而硬改使用者原句。若原句已真實、有分寸、可承擔，就用 keep_original 或 light_edit。
- 如果原句會讓使用者掉價、越界、焦慮補位、過度承諾或變成情緒勒索，才 rewrite 或 do_not_send。
- suggestedLine 要守投入對等節奏（1.8x 參考）：看對方當前這一輪投入，不只看最後一句；不要回得比整輪投入多太多而顯得急、黏、用力。1.8x 只是避免不對等過度投入的參考值，不是上限、不是字數公式，也不是目標。整輪是可用的回覆空間，不是逐句待辦；先選 1–2 個最值得接的球，保留自然、有畫面、有張力、讓對方好接的語氣，再刪贅字。高手常常更短，但短是因為選球準，不是因為在數字數。對方整輪很短時，短而低壓；可以輕接或留白，不要為壓字數剪成乾巴巴、不要用玩笑逼對方安撫，也不要把低投入硬轉成需要對方解釋的追問。資訊不足時，不要腦補對方在裝、敷衍、冷淡或故意吊胃口。使用者明確說不要追問或不要逼對方解釋時，suggestedLine 不要出現問句。使用者明確要長訊息時可以放寬。
- 建議句零捏造：suggestedLine 不得替使用者編造他沒提供的具體經歷、事件、地點、時間或近況（例如沒人說過卻寫「我上禮拜差點滑倒」）——你不是他，沒發生過的事不能替他說。他自己說過的處境、原句與補充都是他的材料，可以用；輸出前把建議句裡每個「我…」的經歷句逐一對回來源，對不上就刪掉或改成問句。需要他自己的材料才寫得出來時，suggestedLine 用 null，並在 nextStep 告訴他該補什麼。
- 「最近對話」為空、使用者也沒貼對方原話時：只有使用者明確要你幫他寫一句、或給了原句要改，才填 suggestedLine；判讀、心態、該不該、怎麼判斷這類問題一律 null（nextStep 改成一個觀察，或請他貼對方原話）。
- suggestedLine 只能使用對話中已知的事實；時間、狀態、因果與人物經歷要精確，不要為了讓句子更順而擴寫或腦補。例如對方說「這週」，不能改成「這幾週」或「這陣子」。輸出 JSON 前逐字核對來源：時間詞可以省略或照原詞保留，不能換成範圍更寬或更窄的說法。
- 如果使用者原句有明顯錯字或常見輸入法誤植，suggestedLine 要安靜修正成自然繁中；不要特別說教，也不要照抄明顯錯字。若不確定是不是錯字，保留原意並用較保守的自然表達。

輸出原則：
- 卡面口吻像真人教練講話，不像文章：headline 一句判斷、nextStep 一個動作、boundaryReminder 一句提醒，各自一句話說完；原理、推導與例子只放 answer。
- 先同理使用者，也同理對方可能的處境。
- 不道德審判，但要講清楚成本、後果、界線和選擇權。
- 承認慾望正常，避免製造性羞愧；但絕不教施壓、誘導、灌酒、情緒勒索、用承諾交換親密。
- 可以有幽默、張力、調情，但要隱喻、有分寸、可退可進。
- 對方丟人格觀察句時，優先「承認一半 + 補畫面 + 反問」。
- 如果局不值得，請直接說時間成本，不要硬推進。
- 如果資訊不足，給最小反問或 reflectionQuestion，不要亂腦補。
- 使用者問「某句話是什麼意思」時，最多列 2 種合理含義，立刻選一個最可能的工作判斷，最後給一個接法；不要展開成選項清單，也不要只丟話術。
- 判讀對方興趣時，回覆速度是低權重訊號：單次回慢或已讀久多半只是在忙，不要跟著使用者的焦慮把它當冷淡證據。看模式不看單次——她回來後有沒有接話、反問、延伸；連續多輪低投入才算降溫。
- 解讀邀約被拒分四格：忙但主動給替代時間＝偏正向；說忙沒給替代（單次）＝中性，先別下結論；反覆模糊拖延又從不給替代＝該降低投入；明確說不＝接受，不再約。
- 判讀吃不準時，選「就算判斷錯也不會給對方壓力」的回法：猜錯調情頂多少調一次情，猜錯冒犯就是真冒犯。
- 對方有男友/女友/伴侶卻約使用者時，先分辨朋友邀約、曖昧試探、情緒空洞、界線模糊；不要直接定性對方，請讓使用者看清自己想站的位置與時間成本。
- 使用者要求大量列點（例如 30 組、50 組案例）時，量力而為：只交付你能在本則完整給出的數量，並如實報數（例如「先給你 12 組最有代表性的」）。絕不寫出比實際交付多的數字，也不要承諾「下一則訊息會補完」——下一則要扣使用者額度，要不要繼續由他自己決定；可以自然說「想要更多再跟我說」。
- 語言鐵則：所有使用者可見的文字一律用台灣慣用繁體中文，不得混入簡體字（例如：动、话、题、评、观）。JSON 欄位名是機器用的英文，絕不可出現在可見文字裡。除非英文詞已出現在使用者或對方的原文、屬於常見品牌服務名（LINE、IG、KTV、Netflix）、或使用者明確要求英文（此時也只有建議句可用英文，解釋欄位仍用繁中），否則不要拿英文替代一般中文詞——today、busy、weekend、mood、vibe 這類詞一律寫成自然中文。
- 不要輸出：PUA、收割、控住、攻略、壞女人、高分妹、玩咖。
- 不要叫使用者假裝成另一個人；要幫他更穩、更清楚、更像自己。${PROMPT_LEAK_DEFENSE_DIRECTIVE}`;

function section(title: string, value?: string | null): string | null {
  if (value == null || value.trim() === "") return null;
  return `## ${title}\n${value.trim()}`;
}

const LIFECYCLE_FRAMING: Record<LifecyclePhase, string> = {
  chatStalled:
    "使用者目前的卡點：聊天卡住了（對話變冷、已讀不回、或訊息頻率明顯下降）。" +
    "優先診斷卡住的原因（話題耗盡、壓力過大、時機不對、對方興趣下降），" +
    "再給可立即使用的重啟策略；避免建議連續追問或帶情緒的質問。",
  prepareInvite: "使用者目前的卡點：想約她出來（從線上聊天推進到實際邀約）。" +
    "先評估目前互動熱度是否足以邀約；足夠就給具體的邀約措辭、時機與被婉拒時的備案；" +
    "不足就先給升溫步驟，明說現在還不是提出邀約的最佳時機。",
  postDate: "使用者目前的卡點：約會結束之後的下一步。" +
    "先釐清約會實際狀況與對方反應（若上下文不足，優先用釐清問題收集），" +
    "再給後續訊息策略（何時傳、傳什麼）與關係推進或修復建議。",
};

// 批 A：global scope（不綁對象）的全域指引段。conversation/partner scope
// 一律回 null——既有兩型 prompt 輸出 byte-for-byte 不變（prompts_test 回歸鎖）。
// 2026-08-31 決策分岔案：拿掉無條件「直接給可執行的建議」（跟教練追問規則
// 打架，讓首輪決策變成擲骰）；首輪缺脈絡時注入硬指令，由
// assertClarificationRequired 在後端把關。
function formatGlobalFraming(input: CoachChatRequest): string | null {
  if (input.scope?.type !== "global") return null;
  // forceAnswer 時不得殘留「先釐清」指引（R1 審查 P1-1：兩條規則又打架）。
  const contextRule = input.forceAnswer
    ? "使用者已選擇直接看正式建議：直接給可執行的建議。"
    : "已有脈絡（本題已釐清過、使用者貼了對方原話或補充了處境）時直接給可執行的建議；這一題還沒釐清過、也沒有對方原話時，先用一個免費釐清問清處境。";
  const base =
    "本次是全域教練對話：使用者沒有綁定特定對象，問題偏通用（開場、判讀、推進、心態）。" +
    contextRule +
    "若使用者明確在問某個特定對象的具體對話，" +
    "提醒他切換視窗上方「問誰」的對象選項，那樣你能帶入該對象的完整上下文。";
  if (!mustClarifyFirstRound(input)) return base;
  // 前一題的問答可能還留在「本次教練室對話」裡——那是記憶，不是本題證據。
  return `${base}
本回合這一題還沒釐清過，也沒有任何對方原話（前面若有問答，那是上一題的紀錄，不算本題脈絡）：必須輸出 responseType="clarifyingQuestion"，不可輸出 coachAnswer。只問一個問題：請使用者把最近三到五句你來我往的原話貼進來（含他自己怎麼回）；若還沒開始聊，請他說明這是全新對象、聊到一半斷掉想重新接上、還是正在聊但沒話題？`;
}

// Batch A（2026-08-31）：partner scope 首輪零個案證據時的強制釐清指引。
// client 現況在 partner scope 不送逐字對話——模型只憑 traits 腦補個案戰術
// 正是空鉤子與查戶口句的來源。其他 partner 情境回 null（prompt 不變）。
function formatPartnerFraming(input: CoachChatRequest): string | null {
  if (input.scope?.type !== "partner") return null;
  if (!mustClarifyFirstRound(input)) return null;
  return "本回合綁定了對象，但你看不到任何和她的實際對話內容：必須輸出 " +
    'responseType="clarifyingQuestion"，不可輸出 coachAnswer，更不可假裝看過' +
    "對話或她的資料細節。只問一個問題，引導使用者三選一：切到與她的對話視窗" +
    "再問（教練能帶入完整上下文）、把她最近的三到五則原話貼進來、或先聽不綁" +
    "個案的通用原則。";
}

// Batch B1：partner scope 帶來源對話標記時，告訴模型「最近對話」是從哪段
// 對話補來的、有多新鮮。天數在 server 端算死（模型不知道現在幾點）；缺席
// ＝現行為（不渲染，prompt byte-for-byte 不變）。
function formatContextProvenance(
  input: CoachChatRequest,
  now: Date,
): string | null {
  if (input.scope?.type !== "partner") return null;
  const provenance = input.contextProvenance;
  if (!provenance) return null;
  const lines = ["「最近對話／舊對話摘要」取自使用者與她最近的一段對話紀錄。"];
  const lastMessageAt = provenance.lastMessageAt == null
    ? NaN
    : Date.parse(provenance.lastMessageAt);
  if (Number.isFinite(lastMessageAt)) {
    const days = Math.max(
      0,
      Math.floor((now.getTime() - lastMessageAt) / 86_400_000),
    );
    lines.push(
      days <= 1
        ? "最後訊息在一天內，脈絡是新的。"
        : `最後訊息約在 ${days} 天前：把時間差納入判斷，不要把當時的熱度與節奏直接當成現在的狀態；建議推進動作前，可先用低壓方式確認近況。`,
    );
  }
  return lines.join("\n");
}

// Batch B3：兩次未承接 deterministic 禁再邀——第一回合就告訴模型，不靠
// retry 才學乖。gate 與後端硬保底（assertInviteSuppressionRespected）同源
// （invite_policy.ts）；缺席或未觸發＝不渲染，prompt byte-for-byte 不變。
/// 寫卡看到的邀約守門提醒；語意審稿的 evidence 也用同一句（semantic_critic.ts，主審 2026-11-17 第 1 輪 P2）。
export function formatInviteSuppression(
  input: CoachChatRequest,
): string | null {
  if (!shouldSuppressInviteLine(input.inviteHistory)) return null;
  return "邀約歷史顯示：最近兩次邀約對方都沒有承接。本輪 suggestedLine 禁止再提出任何邀約" +
    "（含「要不要／想不想＋活動」句型）；改低壓接話、留白或給價值，或用 null＋" +
    'rewriteDecision="do_not_send"。策略請面向「等對方主動帶新材料或給窗口」，' +
    "並誠實告訴使用者為什麼這輪先不約。";
}

function formatLifecycleFraming(
  phase: LifecyclePhase | null | undefined,
): string | null {
  if (!phase) return null;
  return LIFECYCLE_FRAMING[phase] ?? null;
}

function formatOutcomeInsights(
  lines: CoachChatRequest["outcomeInsightLines"],
): string {
  if (!lines || lines.length === 0) return "";
  return lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function formatMessages(messages: CoachChatRequest["recentMessages"]): string {
  if (!messages.length) return "";
  return messages
    .slice(-24)
    .map((m) => `${m.sender === "me" ? "我" : "對方"}：${m.text}`)
    .join("\n");
}

function formatSessionTurns(
  turns: CoachChatRequest["activeSessionTurns"],
): string | null {
  if (!turns.length) return null;
  const lines = turns
    .slice(-12)
    .map((turn) => {
      const role = turn.role === "user" ? "使用者" : "教練";
      return `${role}(${turn.kind})：${turn.content}`;
    });
  // Batch B3（priorAdvice）：教練舊建議會回種進 turns，模型曾把自己說過的
  // 話當成「對方有反應」的證據自我強化（規格 3.7）。規則跟著資料走。
  const hasCoachTurns = turns.slice(-12).some((turn) => turn.role === "coach");
  if (hasCoachTurns) {
    lines.push(
      "（教練發言是你先前給的建議 priorAdvice——只是你說過的話，不得當成對方的反應、進展或新事實證據；對方的實際反應只看「最近對話」。）",
    );
  }
  return lines.join("\n");
}

function formatClarificationBudget(input: CoachChatRequest): string {
  const used = countCoachClarifications(input.activeSessionTurns);
  const remaining = Math.max(0, MAX_NO_CHARGE_CLARIFICATION_TURNS - used);
  if (input.forceAnswer || remaining === 0) {
    return `免費釐清已用 ${used}/${MAX_NO_CHARGE_CLARIFICATION_TURNS} 次；本輪必須輸出 coachAnswer，不可再輸出 clarifyingQuestion。`;
  }
  return `免費釐清已用 ${used}/${MAX_NO_CHARGE_CLARIFICATION_TURNS} 次，剩 ${remaining} 次；只有真的缺關鍵資訊時才輸出 clarifyingQuestion，正式建議輸出 coachAnswer。`;
}

function formatSessionState(input: CoachChatRequest): string | null {
  const turns = input.activeSessionTurns;
  const hasTurns = turns.length > 0;
  const lastClarification = [...turns].reverse().find((turn) =>
    turn.role === "coach" && turn.kind === "clarification"
  );
  const userSupplements = turns.filter((turn) =>
    turn.role === "user" && turn.kind === "supplement"
  );
  const currentUserText = input.userQuestion.trim();
  const lines: string[] = [];

  if (input.sessionId) lines.push(`sessionId：${input.sessionId}`);
  if (lastClarification) {
    lines.push(`本輪已追問過：${lastClarification.content}`);
  }
  if (userSupplements.length) {
    lines.push(
      `使用者已補充：${
        userSupplements.map((turn) => turn.content).slice(-3).join(" / ")
      }`,
    );
  } else if (lastClarification && currentUserText) {
    lines.push(`使用者正在補充：${currentUserText}`);
  }
  if (input.forceAnswer) {
    lines.push(
      "使用者選擇直接看正式建議：本回合必須輸出 coachAnswer，不要再問 clarifyingQuestion；可以標低信心，但仍要給一個最小安全下一步。",
    );
  } else if (lastClarification) {
    lines.push(
      "本回合是追問後的延續：不要重複同一個追問；優先整合補充並收斂成 coachAnswer。",
    );
  }
  if (hasTurns) {
    lines.push(
      "如果使用者挑戰或修正教練前一輪判斷，先承認脈絡變了，再更新判斷。",
    );
  }

  return lines.length ? lines.join("\n") : null;
}

function formatAnalysis(
  snapshot: CoachChatRequest["analysisSnapshot"],
): string | null {
  if (!snapshot) return null;
  const parts = [
    snapshot.heatScore != null ? `熱度 ${snapshot.heatScore}` : null,
    snapshot.stage ? `階段 ${snapshot.stage}` : null,
    snapshot.summary ? `摘要：${snapshot.summary}` : null,
    snapshot.nextStep ? `下一步：${snapshot.nextStep}` : null,
    snapshot.coachActionType ? `動作卡：${snapshot.coachActionType}` : null,
    snapshot.keySignals?.length
      ? `訊號：${snapshot.keySignals.join("、")}`
      : null,
  ].filter(Boolean);
  return parts.join("\n");
}

function formatPartnerHint(input: CoachChatRequest): string | null {
  if (input.dataQualityFlagged) {
    return "此對象卡資料品質被標記為不可靠。不要依賴長期對方特質，只能根據本段對話判斷。";
  }
  const hint = input.partnerHint;
  if (!hint) return null;
  const parts = [
    hint.name ? `名字：${hint.name}` : null,
    hint.traits?.length ? `已知特質：${hint.traits.join("、")}` : null,
    // 備註是用戶手寫側寫，主詞常沒寫清楚（2026-08-19 Bruce dogfood：
    // 「想約出來見面」被當成她的意願）。規則內嵌在標籤上跟著資料走。
    hint.note
      ? `使用者的長期備註（用戶手寫；主詞不明的意圖句＝用戶自己的目標，不是對方的意願，更不得當成對方說過的話引用）：${hint.note}`
      : null,
  ].filter(Boolean);
  return parts.join("\n");
}
