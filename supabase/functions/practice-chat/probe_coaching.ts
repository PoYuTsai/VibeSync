/**
 * heat-response-v1：提示與復盤講到「她在探他」時，跟她自己（`buildProbeGuidePrompt`）、
 * 判斷器（`testHandling`）用同一套說法。
 *
 * 舊文案叫玩家「別認真解釋自己」「曲解回打」；她和判斷器都改成「認真講、說不知道、
 * 說清楚為什麼改都算好好回答」之後，教練再這樣教就會打架。只換講她考他的那幾句，
 * 速約教學、張力、邀約階梯與扣點一字不動。旗標關時完全不套用。
 *
 * Eric 2026-08-11 定的好處照留：她在玩，就接梗；一句就好，不長篇解釋、不急著表清白。
 * 而且兩顆球各指定一種（升溫接梗、穩住平實講）：寫成「平實講或接梗」二選一時，模型
 * 每次都挑好寫的那個（同一天的踩坑第 2 條），接梗就會整場長不出來。
 *
 * 對 prompt.ts 只 import 型別（避免循環）；每一條都必須在原文裡剛好命中一次（測試
 * 逐條守著）。
 */
import { ACTIVE_CONSISTENCY_TEST_CONTRACT } from "./consistency_prompt.ts";
import { PROBE_GUIDE_REWRITES } from "./practice_persona.ts";
import type { ChatMessage } from "./prompt.ts";

type Rewrites = readonly (readonly [string, string])[];

/** 提示。第一、二條新手與 Game 都有（第二條只在她問他喜好時出現），其餘只有 Game。 */
export const PROBE_HINT_REWRITES: Rewrites = [
  [
    ACTIVE_CONSISTENCY_TEST_CONTRACT,
    "她的反問：先看她實際在說什麼。只是問清楚就照實回，使用者沒講過的說不確定，不代編；真的在輕輕探他（抓著他說過的話，想聽他怎麼想），兩案都先回那件事，不用反問帶過：雙方在玩，warmUp 接同一個梗，steady 平實講一句自己的想法；她是認真問，兩案都平實講。用得到她剛說的細節更好，開頭不必一樣。一句就好，不長篇解釋、不急著表清白，勿談測試/過關；她已拒絕或想收尾就停，不勸不反打。",
  ],
  [
    "或她其實是在測你、嗆你、懷疑你的動機，就不要給立場——照接住測試的打法走，別認真解釋自己。",
    "或她其實是在探你、嗆你、懷疑你的動機，就不要硬分兩個立場——照「她的反問」那一條回，一句就好，別長篇解釋自己。",
  ],
  ["微測試→先過關", "她在輕輕探你→先回她在意的那件事"],
  [
    "- **她丟測試是機會不是危機**：質問你動機、嗆你、懷疑你對每個人都這樣，那是在測你穩不穩。接得住＝她會升溫、你的價值往上、你的節奏與主見也立住了。別迴避、別認真解釋自己、別急著澄清表清白，也不要反過來定她的罪跟她互嗆——幽默誇大順著演，或拿她原話曲解回打（她說「每個女生」，回擊就帶「每個女生」）。",
    "- **她在輕輕探你，先回她在意的那件事**：她抓你話裡對不上的地方、質問動機、懷疑你對每個人都這樣，先看她抓的是哪一句、是在玩還是認真。在玩：warmUp 順著同一個梗鬧（她說「每個女生」，就接「每個女生」），steady 平實講一句你真正的想法。認真：兩句都平實講，承認不知道、講清楚為什麼改都可以。一句話就好，別長篇解釋、別急著澄清表清白，也別反過來怪她、跟她互嗆。她是真的不舒服、拒絕或要收尾，就停在那裡，不要反打也不要勸。",
  ],
];

/** 復盤（只有 Game 有這一句）。 */
export const PROBE_DEBRIEF_REWRITES: Rewrites = [[
  "她丟測試而使用者接住了（沒認真解釋、順著演或曲解回打），要當成明確加分寫進 strengths，不要只寫成「沒有出錯」——那一輪是她在升溫、他的價值在上升。",
  "她真的輕輕探過使用者，而他有好好回到那件事（照實說、承認不知道、講清楚為什麼改，或接住同一個梗），就引她那一句和他那一句寫進 strengths。看不出她在探他就不要提，也不要替她編動機；她自己聽錯、他保留隱私或尊重她的拒絕，都不算他的失誤。",
]];

/** 角色資料裡「丟小測試」那幾句（`PROBE_GUIDE_REWRITES`）教練也讀得到，一起換。 */
export function applyProbeRewrites(
  messages: ChatMessage[],
  coachTable: Rewrites,
): ChatMessage[] {
  const table = [...PROBE_GUIDE_REWRITES, ...coachTable];
  return messages.map((message) => ({
    ...message,
    content: table.reduce(
      (text, [from, to]) => text.replace(from, to),
      message.content,
    ),
  }));
}
