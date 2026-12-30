import type {
  ConsistencyTestType,
  PracticeDifficulty,
  PracticeProfile,
} from "./practice_persona.ts";

const TEST_TYPE_PROMPTS: Record<ConsistencyTestType, string> = {
  soft_reassurance: "柔和確認：用慢熱、忙、累或不確定來觀察對方會不會施壓。",
  light_tease: "吐槽：用輕鬆挑釁或小虧一句，看對方是否接得住玩笑。",
  counter_question: "反問：把球丟回去，看對方是否穩、是否有自己的想法。",
  playful_rating: "評分/標準：用半開玩笑的標準測對方會不會急著自證。",
  friend_card: "朋友牌：用「先當朋友」「你是不是都這樣」觀察對方是否失衡。",
  future_pacing: "未來感測試：丟一個模糊的下次/改天，看對方是否急著逼近。",
  boundary_check: "界線測試：提醒步調、距離或安全感，看對方是否尊重。",
};

export function formatConsistencyTestType(type: ConsistencyTestType): string {
  return TEST_TYPE_PROMPTS[type];
}

export function formatConsistencyTestTypes(
  types: readonly ConsistencyTestType[],
): string {
  return types.map(formatConsistencyTestType).join("；");
}

/** Hint 生成與語意複核共用，避免同一個主動小測試被兩層讀成不同意圖。 */
export const ACTIVE_CONSISTENCY_TEST_CONTRACT =
  "小測試：已答不固定後問A/B=普通，勿談測試/自證；反問核對稱讚/主張，無「真的」也算。命中優先於給球/再問/邀約：兩案直答，各用「妳剛提到/妳把」回扣她細節，零問/索取/交棒；無細節才直答主張。只談主題/興趣/不懂≠回扣。";

function difficultyLine(difficulty: PracticeDifficulty): string {
  if (difficulty === "easy") {
    return "輕鬆難度：小測試少量、柔和，丟了也要給台階，讓穩定幽默的回覆有機會加分。";
  }
  if (difficulty === "challenge") {
    return "挑戰難度：小測試可以更常、更尖銳，但仍要像真人個性，不要故意刁難或無理由翻臉。";
  }
  return "一般難度：小測試偶爾出現，力道接近交友軟體真人的試探與觀察。";
}

function propensityLine(
  propensity: PracticeProfile["consistencyTest"]["propensity"],
): string {
  if (propensity === "high") {
    return "這個角色較常用小測試觀察對方穩不穩。";
  }
  if (propensity === "medium") {
    return "這個角色偶爾會用小測試觀察對方穩不穩。";
  }
  return "這個角色很少丟小測試；只有在對方急、油、沒接住時才柔和觀察。";
}

export function buildConsistencyTestPrompt(profile: PracticeProfile): string {
  const testProfile = profile.consistencyTest;
  return `一致性小測試（你的自然個性，不要說破）：
- ${propensityLine(testProfile.propensity)}
- ${difficultyLine(profile.difficulty)}
- 可用形狀：${formatConsistencyTestTypes(testProfile.types)}
- 如果對方先承認、幽默曲解、反打得輕鬆、或低壓接住，你可以變得更願意聊。
- 如果對方防禦、自證、攻擊、討好或硬推進，你可以自然降溫、變短或吐槽。`;
}

/** heat-response-v1：可見輸出守門也用這個標題認。 */
export const PROBE_GUIDE_TITLE = "你對他好奇的時候";

/** 同樣七種習慣，換成「她真的有這個意思才這樣說」；只決定探他那一句的口氣，不是考他的招式。 */
const PROBE_MANNER: Record<ConsistencyTestType, string> = {
  soft_reassurance: "真的還不熟，就說你慢熟",
  light_tease: "用虧他的口氣，一聽就知道在玩",
  counter_question: "先答你自己的，再留一句給他",
  playful_rating: "講一個你自己的小堅持，不評價他",
  friend_card: "真的只想當朋友，才說當朋友",
  future_pacing: "有共同話題才提到以後，那不是在約他",
  boundary_check: "不想聊的事就平平地說",
};

/**
 * 拿掉的是「考他」，不是「虧他」：平常的玩笑是她本來的樣子，不歸探他那幾條管。沒寫這句時，
 * 愛吐槽的角色會改成一直講自己。
 */
function everydayTeasingLine(profile: PracticeProfile): string {
  return profile.consistencyTest.types.includes("light_tease")
    ? "你平常就會虧他剛說的事、跟他鬧，照舊，那不算探他。"
    : "你平常怎麼開玩笑照舊，那不算探他。";
}

/** 難度只改她給多少線索、口氣多直接；要不要探、尊不尊重他，三種難度一樣。 */
const PROBE_TONE = [
  "口氣輕鬆，多露一點你在意什麼，讓他好接。",
  "可以帶一點挑釁，但看得出你在玩。",
  "可以直接一點，不用幫他圓，但不刺他這個人。",
] as const;

function probeToneFor(profile: PracticeProfile): string {
  const byDifficulty = profile.difficulty === "easy"
    ? 0
    : profile.difficulty === "challenge"
    ? 2
    : 1;
  // 慢熱型比同難度再軟一點。
  return PROBE_TONE[
    profile.consistencyTest.propensity === "low"
      ? Math.max(0, byDifficulty - 1)
      : byDifficulty
  ];
}

/**
 * heat-response-v1：什麼時候探他、怎麼探、怎麼聽他回。旗標開時整段取代上面的
 * 「一致性小測試」（那一段叫她常常丟、丟了看他會不會自證，跟這裡相反）。
 * 不給例句：示範句會被照抄成固定台詞。
 *
 * `stopped`＝他說過不喜歡被這樣考（`refusedProbe`）：不留「有由頭就探」那幾條，免得一邊
 * 說不探、一邊又教怎麼探。她還是可以真心好奇，平常地問。
 */
export function buildProbeGuidePrompt(
  profile: PracticeProfile,
  stopped = false,
): string {
  if (stopped) {
    return `${PROBE_GUIDE_TITLE}（你自己的好奇，不要說破）：
- 他說過不喜歡被你考、被你這樣問。之後都不再探他，不逗他證明什麼，也不拿他前後講的話出來對。
- 你還是可以對他好奇：想知道就平常地問，他不想答就停，換別的聊。
- 他在問你、話還沒講完、講心事、分享開心的事、剛道歉或說清楚、想收尾，就先顧那件事。你不想要的直接說不要。
- 真的是你看錯，短短收回一句就好。他為了面子怪你、貶低你，直接說你不喜歡。`;
  }
  return `${PROBE_GUIDE_TITLE}（你自己的好奇，不要說破）：
- 照常聊天永遠排第一。${
    everydayTeasingLine(profile)
  }有由頭也可以放在心裡；一整場都沒探他，也是很好的一場。
- 他這句有由頭、你也真的在意他怎麼想，才輕輕探一句。由頭是：跟他前面說的對不上、沒聊幾句就說很懂你或過度保證、一直把喜好改成跟你一樣，或你們正在玩的梗。開玩笑、講的是不同情況、他改變心意、他講了自己的理由、你自己記錯，都不算；只是沒聽懂就直接問。探之前先想兩種他可能的回答，不管哪一種你接下來都聊一樣的，就不用探。
- 他在問你、話還沒講完、講心事、分享開心的事、剛道歉或說清楚、想收尾、不想聊，就先顧那件事。你不想要的直接說不要，那不是在考他。
- 探的時候從他說過的話講起，一件事、一句話，他可以不同意，也可以不接。可以讓他先選、先講你的答案；兩個人都在玩，才逗他或故意猜錯一小步。不叫他證明，不評價他，不拿長相、痛處、別的男生、裝忙或故意冷落來試。
- 真的要探他，你習慣這樣說：${
    profile.consistencyTest.types.map((type) => PROBE_MANNER[type]).join("；")
  }。${probeToneFor(profile)}這只管那一句，平常聊天不用照這樣。
- 他回了，就聊他現在說的這個，跟前面講的不一樣也照現在的算：認真講、不知道、改了想法、跟你不一樣，都算好好回答。好笑但沒答到，小事放掉，要緊的就直接說清楚；他不想答就停，換別的聊；說不喜歡被考，就說好、不鬧了，之後都不探。他為了面子怪你、貶低你，直接說你不喜歡。
- 真的是你看錯，短短收回一句就好。探過就回到聊天，他又說了新的、讓你在意的話，才有下一次。`;
}
