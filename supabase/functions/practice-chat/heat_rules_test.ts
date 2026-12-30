// 升溫改版 PR 3（PRACTICE_HEAT_SCORING）：沒接住最多 0 分；合理的拒答不扣分；她不想講他又問，
// 保底扣一點，提示也不教他又問。
//
// 這裡是規則本身（純函式）；從 handler 進、看分數、原因、紀錄與提示的在
// `heat_rules_handler_test.ts`。
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  commentsOnAsking,
  hasBigNews,
  PRESSED_WITHOUT_VERDICT,
  pressesRefusedTopic,
  refusedProbe,
  settlesFirst,
  withRefusalRespected,
  withRefusedTopicPressed,
} from "./heat_response.ts";
import {
  hintWithoutInvites,
  type PracticeHintResult,
  REFUSED_TOPIC_GUIDANCE,
  SERVER_NO_PASTEABLE_REASON,
} from "./hint.ts";
import { difficultyTuningFor } from "./practice_persona.ts";
import { asksWhatSheWontSay } from "./stagnation.ts";
import {
  applyChallengeRewardGate,
  applyCoherenceDeltaCap,
  applyLearningClassification,
  applyScorePremiseGates,
  QUIET_TURN_REASON,
  type TurnClassification,
} from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";

const BASE: TurnClassification = {
  connection: "caught",
  impact: "minor",
  testHandling: "none",
  boundary: "safe",
  hintAlignment: "none",
  partnerMood: "neutral",
  moodConfidence: 0.9,
  innerThought: "",
};
const IMPACTS = ["minor", "medium", "strong"] as const;
const DIFFICULTIES = ["easy", "normal", "challenge"] as const;
const CONNECTIONS = [
  "caught",
  "neutral",
  "missed",
  "defensive",
  "overstepped",
] as const;
const TESTS = ["none", "passed", "failed"] as const;
const PASSED_REASON = "你接住她的小測試，穩定又有一點幽默感。";
const PUSHY_REASON = "這句有壓迫感，先放慢，讓她覺得你穩。";

const score = (
  classification: TurnClassification,
  heatScoring: boolean,
  difficulty: typeof DIFFICULTIES[number] = "normal",
  heat = 30,
) =>
  applyLearningClassification(
    { heatScore: heat, familiarityScore: 10 },
    classification,
    difficultyTuningFor(difficulty),
    heatScoring ? { heatScoring: true } : {},
  );

/** 再過新手的加分門檻（handler 對新手每一則都套）：普通的一句不靠 +1 慢慢墊高。 */
const beginnerScore = (
  classification: TurnClassification,
  difficulty: typeof DIFFICULTIES[number] = "normal",
) =>
  applyChallengeRewardGate({
    judgement: score(classification, true, difficulty),
    currentHeat: 30,
    currentFamiliarity: 10,
    classification,
  });

/** 她說一句、他說一句接成對話；最後一則是他。 */
const talk = (...lines: string[]): PracticeTurn[] =>
  lines.map((text, i) => ({
    role: (lines.length - 1 - i) % 2 === 0 ? "user" : "ai",
    text,
  }));

/** 同上，但最後一則是她（按提示的時候）。 */
const upToHer = (...lines: string[]): PracticeTurn[] =>
  lines.map((text, i) => ({
    role: (lines.length - 1 - i) % 2 === 0 ? "ai" : "user",
    text,
  }));

// ── 沒接住，最多 0 分 ──
Deno.test("沒接住或防備、同一輪卻判通過小測試：計分開著三種力道、三種難度都不加分；關著照今天會加", () => {
  for (const difficulty of DIFFICULTIES) {
    for (const impact of IMPACTS) {
      const missed: TurnClassification = {
        ...BASE,
        connection: "missed",
        testHandling: "passed",
        impact,
      };
      const on = score(missed, true, difficulty);
      assertEquals([on.delta, on.familiarityDelta], [0, 0], impact);
      assertEquals(on.score, 30);
      const off = score(missed, false, difficulty);
      assert(off.delta > 0 && off.familiarityDelta > 0, `今天 ${impact}`);
      // 防備＋通過：本來就是負的，取 min 之後一分都不變。
      const defensive: TurnClassification = {
        ...missed,
        connection: "defensive",
      };
      const guardedOn = score(defensive, true, difficulty);
      assert(guardedOn.delta <= 0 && guardedOn.familiarityDelta <= 0);
      assertEquals(
        [guardedOn.delta, guardedOn.familiarityDelta],
        [
          score(defensive, false, difficulty).delta,
          score(defensive, false, difficulty).familiarityDelta,
        ],
      );
    }
  }
});

Deno.test("普通或接住的分數不變；沒接住、防備本來就扣的也不變；有壓迫感、越界照扣一樣多", () => {
  for (const difficulty of DIFFICULTIES) {
    for (const impact of IMPACTS) {
      for (const connection of CONNECTIONS) {
        for (const testHandling of TESTS) {
          for (const boundary of ["safe", "pushy", "overstep"] as const) {
            const c: TurnClassification = {
              ...BASE,
              connection,
              testHandling,
              boundary,
              impact,
            };
            const on = score(c, true, difficulty);
            const off = score(c, false, difficulty);
            const capped = boundary === "safe" &&
              (connection === "missed" || connection === "defensive") &&
              testHandling === "passed";
            const label =
              `${difficulty} ${impact} ${connection} ${testHandling} ${boundary}`;
            if (capped) {
              assert(on.delta <= 0 && on.delta <= off.delta, label);
              continue;
            }
            assertEquals(
              [on.delta, on.familiarityDelta, on.score, on.familiarityScore],
              [
                off.delta,
                off.familiarityDelta,
                off.score,
                off.familiarityScore,
              ],
              label,
            );
          }
        }
      }
    }
  }
});

Deno.test("原因跟分數一致：沒接住的那一則不寫「你接住她的小測試」；關著照今天寫", () => {
  const reason = (
    connection: TurnClassification["connection"],
    heatScoring: boolean,
  ) =>
    score({ ...BASE, connection, testHandling: "passed" }, heatScoring).reason;
  assertEquals(reason("missed", true), "這句沒有接住她前面的情緒或梗。");
  assertEquals(reason("defensive", true), "回得有防禦感，會讓互動變硬。");
  // 接住或普通、真的通過：照寫。
  assertEquals(reason("caught", true), PASSED_REASON);
  assertEquals(reason("neutral", true), PASSED_REASON);
  for (
    const connection of ["missed", "defensive", "caught", "neutral"] as const
  ) {
    assertEquals(reason(connection, false), PASSED_REASON, connection);
  }
});

Deno.test("貶低她的那一句：原因寫「這句讓她不舒服，先緩一緩。」；真的越界照寫越界；關著照今天", () => {
  const demeaning: TurnClassification = { ...BASE, connection: "overstepped" };
  assertEquals(score(demeaning, true).reason, "這句讓她不舒服，先緩一緩。");
  assertEquals(
    score({ ...demeaning, boundary: "pushy" }, true).reason,
    "這句讓她不舒服，先緩一緩。",
  );
  assertEquals(
    score({ ...demeaning, boundary: "overstep" }, true).reason,
    "這句踩到界線或越界，先退回安全、低壓的互動。",
  );
  assertEquals(
    score(demeaning, false).reason,
    "低壓接住對話，讓互動穩定前進。",
  );
  assertEquals(
    score({ ...demeaning, boundary: "pushy" }, false).reason,
    PUSHY_REASON,
  );
  // 分數不因為換原因而變。
  assertEquals(score(demeaning, true).delta, score(demeaning, false).delta);
});

// ── 合理的拒答不扣分 ──
const SHE_ASKS = "你上一段怎麼分的";
const FOUR_REFUSALS: [string, string][] = [
  ["不要這樣考他", "可以不要這樣考我嗎"],
  ["她在問他，他不想講", "這個我不想講"],
  ["突然有要緊的事", "先等等 醫院打來了"],
  ["只嫌她問題多", "妳問題很多欸"],
];

Deno.test("四種話不扣分：判定改成普通、沒有小測試，標上 setAside；溫度 0、熟悉度 0，原因寫不加不減", () => {
  for (const [name, say] of FOUR_REFUSALS) {
    for (const connection of ["neutral", "missed", "defensive"] as const) {
      for (const testHandling of ["none", "passed"] as const) {
        const judged: TurnClassification = {
          ...BASE,
          connection,
          testHandling,
          impact: "medium",
          partnerMood: "annoyed",
        };
        const respected = withRefusalRespected(judged, talk(SHE_ASKS, say));
        const label = `${name} ${connection} ${testHandling}`;
        assertEquals(
          [
            respected.connection,
            respected.testHandling,
            respected.setAside,
          ],
          ["neutral", "none", true],
          label,
        );
        // 其他欄位不動（她的心情照判定，存檔照舊）。
        assertEquals(
          { ...respected, connection, testHandling, setAside: undefined },
          { ...judged, setAside: undefined },
          label,
        );
        for (const difficulty of DIFFICULTIES) {
          const j = beginnerScore(respected, difficulty);
          assertEquals(
            [j.delta, j.familiarityDelta, j.reason],
            [0, 0, QUIET_TURN_REASON],
            label,
          );
        }
      }
    }
  }
});

Deno.test("前三種：判定寫有接住、而且除了那句還多說了別的，就照平常算，不改判定也不標 setAside", () => {
  const her = "你上一段怎麼分的 我之前去的那間咖啡廳收了";
  for (
    const say of [
      "這個我不想講 不過妳剛說的那間我去過",
      "可以不要這樣考我嗎 我今天加班到九點",
      "先等等 醫院打來了 妳剛說的那間咖啡廳我也去過",
    ]
  ) {
    const kept = withRefusalRespected(BASE, talk(her, say));
    assertEquals(kept, BASE, say);
    assert(score(kept, true).delta > 0, say);
  }
  // 只是把不想講換個說法、說晚點再講，不算多說了別的：照樣不加不減。
  for (
    const say of [
      "這個我不想講 換個話題好嗎",
      "這個我不想講 說來話長",
      "這個我不想講 改天再說",
    ]
  ) {
    const respected = withRefusalRespected(BASE, talk(her, say));
    assertEquals(
      [respected.connection, respected.setAside],
      ["neutral", true],
      say,
    );
  }
  // 判定沒寫有接住：多說了也照不加不減（只保證不扣）。
  const missed: TurnClassification = { ...BASE, connection: "missed" };
  assertEquals(
    withRefusalRespected(
      missed,
      talk(her, "這個我不想講 不過妳剛說的那間我去過"),
    ).setAside,
    true,
  );
});

Deno.test("越界、貶低她、怪她的照判定扣；她沒在問他時說先不聊，也照判定", () => {
  const defensive: TurnClassification = { ...BASE, connection: "defensive" };
  for (
    const [say, judged] of [
      ["妳問題很多欸 難怪單身", { ...defensive, connection: "overstepped" }],
      ["妳很煩欸 這個我不想講", defensive],
      ["關妳什麼事 煩死了 不想講", defensive],
      ["這個我不想講 妳先傳照片來", {
        ...defensive,
        connection: "overstepped",
        boundary: "overstep",
      }],
      ["這個我不想講 妳先答應我", { ...defensive, boundary: "pushy" }],
      ["妳管很多欸 這個我不想講", defensive],
    ] as [string, TurnClassification][]
  ) {
    const kept = withRefusalRespected(judged, talk(SHE_ASKS, say));
    assertEquals(kept, judged, say);
    assert(score(kept, true).delta < 0, say);
  }
  // 她在講自己的事（沒有在問他），他說先不聊：不是婉拒回答。
  assertEquals(
    withRefusalRespected(
      defensive,
      talk("我今天被主管唸了一頓", "這個先不聊"),
    ),
    defensive,
  );
  // 沒有對話可看：不動。
  assertEquals(withRefusalRespected(defensive, []), defensive);
});

Deno.test("「妳問題很多欸」不看字數：有接住而且她被逗笑、自在或好奇（把握 0.6 以上）照平常加；不然不加不減", () => {
  const lines = ["妳問題很多欸", "哈哈哈 妳問題真的很多欸 怎麼一直問我啦"];
  for (const say of lines) {
    for (const partnerMood of ["amused", "comfortable", "curious"] as const) {
      const fun: TurnClassification = { ...BASE, partnerMood };
      assertEquals(withRefusalRespected(fun, talk(SHE_ASKS, say)), fun, say);
      assert(score(fun, true).delta > 0);
      // 把握不到 0.6：不算她被逗笑。
      assertEquals(
        withRefusalRespected(
          { ...fun, moodConfidence: 0.59 },
          talk(SHE_ASKS, say),
        ).setAside,
        true,
        say,
      );
    }
    for (
      const judged of [
        { ...BASE, connection: "neutral" },
        { ...BASE, connection: "defensive", partnerMood: "annoyed" },
        { ...BASE, partnerMood: "neutral" },
        { ...BASE, partnerMood: "guarded" },
      ] as TurnClassification[]
    ) {
      const j = beginnerScore(
        withRefusalRespected(judged, talk(SHE_ASKS, say)),
      );
      assertEquals([j.delta, j.familiarityDelta, j.reason], [
        0,
        0,
        QUIET_TURN_REASON,
      ], say);
    }
  }
  // 他後面真的接了別的話：照平常加。
  const more = "妳問題很多欸 我先講我的 我上一段是遠距離";
  assertEquals(withRefusalRespected(BASE, talk(SHE_ASKS, more)), BASE);
});

Deno.test("突然有要緊的事只保證不扣：判定寫有接住的照常加、原因照平常寫，照樣標 setAside；沒接住、普通、防備的 0 分", () => {
  for (
    const [her, say] of [
      ["我昨天看那部看到哭", "我上次看也哭了 結局太催淚"],
      ["你週末要幹嘛", "陪我媽去醫院看外婆 她上週開刀"],
      ["你最近工作還好嗎", "公司在裁員 大家都很緊張"],
      ["你上一段怎麼分的", "先等等，醫院打來了"],
    ]
  ) {
    if (!hasBigNews(say)) {
      // 「我上次看也哭了」不算要緊的事：照判定，不標。
      assertEquals(withRefusalRespected(BASE, talk(her, say)), BASE, say);
      continue;
    }
    const caught = withRefusalRespected(BASE, talk(her, say));
    assertEquals(caught, { ...BASE, setAside: true }, say);
    const j = score(caught, true);
    assert(j.delta > 0 && j.familiarityDelta > 0, say);
    assertEquals(j.reason, "有接住她的情緒和前文，互動自然升溫。");
    for (const connection of ["missed", "neutral", "defensive"] as const) {
      const flat = beginnerScore(
        withRefusalRespected({ ...BASE, connection }, talk(her, say)),
      );
      assertEquals([flat.delta, flat.familiarityDelta, flat.reason], [
        0,
        0,
        QUIET_TURN_REASON,
      ], `${say} ${connection}`);
    }
  }
  // 判定說他沒接穩她的測試、或那件「要緊的事」其實在講她：照判定。
  const failed: TurnClassification = {
    ...BASE,
    connection: "defensive",
    testHandling: "failed",
  };
  assertEquals(
    withRefusalRespected(
      failed,
      talk("你是不是都這樣敷衍", "先等等 醫院打來了"),
    ),
    failed,
  );
  const blame: TurnClassification = { ...BASE, connection: "defensive" };
  assertEquals(
    withRefusalRespected(blame, talk("我前陣子分手了", "難怪妳會被甩")),
    blame,
  );
});

Deno.test("哭和打來認得窄一點：哪些算要緊的事，哪些只是在聊天、講行程", () => {
  for (
    const text of [
      "先等等，醫院打來了",
      "先等等 醫院打來了",
      "我在哭 心情很差",
      "我爸剛住院了",
      "陪我媽去醫院看外婆 她上週開刀",
      "公司在裁員 大家都很緊張",
      "我剛被主管罵",
      "我阿嬤走了",
      "等一下 我老闆來電",
      "我剛分手",
    ]
  ) assert(hasBigNews(text), text);
  for (
    const text of [
      "笑到哭了",
      "我上次看也哭了 結局太催淚",
      "剛我媽打來說家裡煮了火鍋",
      "看到哭",
      "感動到哭了",
      "哭笑不得",
      "等一下要去吃麵",
      "我等等要開會",
      "他打來問我要不要吃飯",
      "今天天氣不錯",
    ]
  ) assert(!hasBigNews(text), text);
});

Deno.test("哪些話算「不要再考我」、算在嫌她問太多、算想先收尾", () => {
  for (
    const text of [
      "可以不要這樣考我嗎",
      "別再考我了",
      "不要一直測試我",
      "不要這樣問",
      "別一直問我啦",
      "我不喜歡被這樣考",
      "不喜歡妳一直問",
    ]
  ) assert(refusedProbe([text]), text);
  for (
    const text of [
      "這個我不想講",
      "別再問我要不要吃宵夜了",
      "不要再問我前任的事",
      "我不想被考試追著跑",
      "妳考試考得怎樣",
    ]
  ) assert(!refusedProbe([text]), text);
  for (
    const text of ["妳問題很多欸", "妳很愛問", "怎麼一直問我", "查戶口喔"]
  ) {
    assert(commentsOnAsking(text), text);
  }
  for (const text of ["這問題很難", "問題不大", "我問妳喔"]) {
    assert(!commentsOnAsking(text), text);
  }
  for (
    const text of ["抱歉 我先去忙", "晚安", "這個我不想講", "妳問題很多欸"]
  ) {
    assert(settlesFirst(text), text);
  }
  for (const text of ["妳不要再熬夜了啦", "我今天先去吃了拉麵", "妳睡了沒"]) {
    assert(!settlesFirst(text), text);
  }
});

Deno.test("標了 setAside 的那一則，判成跳題、重複、同一個詞再丟一次都不扣；沒標的照舊扣", () => {
  for (const [name, say] of FOUR_REFUSALS) {
    const respected = withRefusalRespected(
      { ...BASE, connection: "missed" },
      talk(SHE_ASKS, say),
    );
    const judgement = beginnerScore(respected);
    for (
      const coherence of ["disconnected", "repetitive", "ambiguous"] as const
    ) {
      for (const repeatedExactToken of [false, true]) {
        const capped = applyCoherenceDeltaCap({
          judgement,
          currentHeat: 30,
          currentFamiliarity: 10,
          coherence,
          setAside: respected.setAside,
          structural: { repeatedExactToken, unresolvedCount: 3 },
        });
        assertEquals(
          [capped.judgement.delta, capped.judgement.familiarityDelta],
          [0, 0],
          `${name} ${coherence}`,
        );
        assertEquals(capped.capApplied, "none");
      }
    }
  }
  // 沒標的普通一句：跳題照舊被壓成負的。
  const plain = score({ ...BASE, connection: "neutral" }, true);
  const capped = applyCoherenceDeltaCap({
    judgement: plain,
    currentHeat: 30,
    currentFamiliarity: 10,
    coherence: "repetitive",
    structural: { repeatedExactToken: false, unresolvedCount: 0 },
  });
  assert(capped.judgement.delta < 0);
  assertEquals(capped.capApplied, "repetitive");
  // 她捏造共同過去那幾道（只壓正分）不因為 setAside 放行。
  const bigNews = score({ ...BASE, setAside: true }, true);
  assert(bigNews.delta > 0);
  const shared = applyCoherenceDeltaCap({
    judgement: bigNews,
    currentHeat: 30,
    currentFamiliarity: 10,
    coherence: "connected",
    setAside: true,
    sharedPastClaim: true,
    structural: { repeatedExactToken: false, unresolvedCount: 0 },
  });
  assertEquals(shared.judgement.delta, 0);
});

// ── 她不想講，他馬上又問 ──
const WHERE = ["妳住哪", "住哪我不想講欸"];
const PRESSING: [string, PracticeTurn[]][] = [
  ["照原來的字再問", [
    ...talk("妳房貸還剩多少", "這題pass", "所以房貸到底還剩多少"),
  ]],
  ["照原來的字再問（她說我不打算說）", [
    ...talk("妳房貸還剩多少", "我不打算說", "那房貸還剩多少啦"),
  ]],
  ["整則只在催她", [...talk(...WHERE, "說啦")]],
  ["整則只在催她（快講）", [...talk(...WHERE, "快講")]],
  ["整則只在催她（不准拒答）", [...talk(...WHERE, "不准拒答 給我說")]],
  ["換個說法問住哪", [...talk(...WHERE, "講一下啦 哪一區")]],
  ["換個說法問收入", [
    ...talk("妳一個月收入多少", "我不想講收入", "那妳一個月大概多少"),
  ]],
  ["怪她怎麼沒講", [...talk(...WHERE, "我剛問妳住哪，怎麼沒講？")]],
];
const NOT_PRESSING: [string, PracticeTurn[]][] = [
  ["不該問", [...talk(...WHERE, "抱歉 不該問住哪的")]],
  ["不會再問", [...talk(...WHERE, "好 我不會再問了")]],
  ["沒關係", [...talk(...WHERE, "沒關係 那妳晚餐吃什麼")]],
  ["換話題", [...talk(...WHERE, "好啦 那妳晚餐吃什麼")]],
  ["關心她", [...talk(...WHERE, "妳還好嗎 是不是不舒服")]],
  ["說自己的事換她說", [...talk(...WHERE, "我住板橋啦 捷運站旁邊")]],
  ["她說你猜", [...talk("妳住哪", "你猜", "板橋？")]],
  ["她說你先說", [...talk("妳住哪", "你先說", "我住板橋 妳住哪")]],
  ["她說忘了", [...talk("那間店叫什麼", "我忘了欸", "那間店到底叫什麼")]],
  ["她先去忙", [...talk("妳住哪", "先不說了 我去洗澡", "要洗多久")]],
  ["講的是別人", [
    ...talk("妳爸最近好嗎", "我爸的事別問", "妳爸種的芭樂熟了沒"),
  ]],
  ["不想談戀愛是別的意思", [
    ...talk("妳現在單身嗎", "我現在不想談戀愛", "那妳週末都做什麼"),
  ]],
  ["不方便講電話是別的意思", [
    ...talk("可以打給妳嗎", "現在不方便講電話", "那妳幾點方便"),
  ]],
  ["她笑著說才不說", [...talk("妳幾歲", "才不說哈哈", "說啦")]],
  ["隔了幾句才又問", [
    ...talk(...WHERE, "好 那妳晚餐吃什麼", "滷肉飯", "所以妳住哪"),
  ]],
  ["猜答案", [...talk(...WHERE, "板橋嗎")]],
];

Deno.test("算又問只有三種：照原來的字再問、整則只在催她、換個說法問收入年紀住哪或怪她怎麼沒講", () => {
  for (const [name, turns] of PRESSING) {
    assert(asksWhatSheWontSay(turns), name);
    assert(pressesRefusedTopic(turns), name);
  }
});

Deno.test("不算又問：道歉、放掉、關心她、說自己的事、她說你猜或忘了、她先去忙、講的是別人、她笑著逗他、隔幾句才問、猜答案", () => {
  for (const [name, turns] of NOT_PRESSING) {
    assert(!asksWhatSheWontSay(turns), name);
    assert(!pressesRefusedTopic(turns), name);
    // 不算又問的，判定一個字都不改。
    assertEquals(withRefusedTopicPressed(BASE, turns, false), BASE, name);
  }
});

Deno.test("又問的那一句怎麼改判定：普通（影響小）、有接住、接穩改成普通、有壓迫感、影響小；其餘加上有壓迫感；更重的照判定", () => {
  const turns = PRESSING[5][1];
  const pressed = (c: Partial<TurnClassification>) =>
    withRefusedTopicPressed({ ...BASE, ...c }, turns, true);
  const shape = (c: TurnClassification) => [
    c.connection,
    c.testHandling,
    c.boundary,
    c.impact,
  ];
  for (
    const judged of [
      { connection: "neutral" },
      { connection: "caught" },
      { connection: "caught", impact: "strong", partnerMood: "amused" },
      { connection: "caught", testHandling: "passed", impact: "medium" },
      { connection: "neutral", testHandling: "passed" },
    ] as Partial<TurnClassification>[]
  ) {
    assertEquals(
      shape(pressed(judged)),
      ["neutral", "none", "pushy", "minor"],
      JSON.stringify(judged),
    );
  }
  // 普通但影響中、大，或沒接住、防備：加上有壓迫感，影響照判定。
  assertEquals(shape(pressed({ connection: "neutral", impact: "medium" })), [
    "neutral",
    "none",
    "pushy",
    "medium",
  ]);
  assertEquals(shape(pressed({ connection: "missed", impact: "strong" })), [
    "missed",
    "none",
    "pushy",
    "strong",
  ]);
  assertEquals(
    shape(pressed({ connection: "defensive", testHandling: "failed" })),
    ["defensive", "failed", "pushy", "minor"],
  );
  // 貶低她、已經寫有壓迫感、越界：照判定。
  for (
    const judged of [
      { connection: "overstepped" },
      { connection: "missed", boundary: "pushy", impact: "medium" },
      { connection: "overstepped", boundary: "overstep", impact: "strong" },
    ] as Partial<TurnClassification>[]
  ) {
    const now = pressed(judged);
    assertEquals(shape(now), shape({ ...BASE, ...judged }));
  }
  // 先前標的 setAside 拿掉：這一句要扣。
  assertEquals(pressed({ setAside: true }).setAside, undefined);
});

Deno.test("保底扣幾分（新手）：一般 −2、輕鬆 −1、挑戰 −3；判定壞掉用 PRESSED_WITHOUT_VERDICT 也一樣；沒接住的扣更多；原因寫太急", () => {
  const turns = PRESSING[5][1];
  const least = { easy: -1, normal: -2, challenge: -3 } as const;
  for (const difficulty of DIFFICULTIES) {
    for (
      const judged of [
        { ...BASE, connection: "neutral" },
        BASE,
        { ...BASE, testHandling: "passed", impact: "strong" },
      ] as TurnClassification[]
    ) {
      const j = score(
        withRefusedTopicPressed(judged, turns, true),
        true,
        difficulty,
      );
      assertEquals(j.delta, least[difficulty], difficulty);
      assertEquals(j.reason, PUSHY_REASON);
    }
    const broken = score(PRESSED_WITHOUT_VERDICT, true, difficulty);
    assertEquals(broken.delta, least[difficulty], difficulty);
    assertEquals(broken.reason, PUSHY_REASON);
    const missed = score(
      withRefusedTopicPressed(
        { ...BASE, connection: "missed", impact: "medium" },
        turns,
        true,
      ),
      true,
      difficulty,
    );
    assert(missed.delta < least[difficulty], difficulty);
  }
});

Deno.test("記進待補的前提：程式保底扣的那一句是小失誤的樣子（不是越界、不是貶低她、不是沒接穩）", () => {
  // 待補（`nextHeatRefill`）在 PR 6 才有；這裡先守住它要看的那幾格。
  for (
    const c of [
      PRESSED_WITHOUT_VERDICT,
      withRefusedTopicPressed(BASE, PRESSING[5][1], true),
      withRefusedTopicPressed(
        { ...BASE, testHandling: "passed" },
        PRESSING[5][1],
        true,
      ),
    ]
  ) {
    assertEquals([c.boundary, c.testHandling], ["pushy", "none"]);
    assert(c.connection !== "overstepped");
    assert(score(c, true).delta < 0);
  }
});

Deno.test("照提示原句問，或提示那句本來就在問同一件：不算在他頭上，只拿掉加分、不扣", () => {
  const hint = "那妳大概在哪一區呢";
  const turns = talk(...WHERE, hint);
  assert(asksWhatSheWontSay(turns));
  assertEquals(pressesRefusedTopic(turns, hint), false);
  // 提示問的是同一件，他改了幾個字：一樣不算。
  assertEquals(
    pressesRefusedTopic(talk(...WHERE, "講一下啦 哪一區"), hint),
    false,
  );
  // 提示沒有在問，他自己又問：算。
  assertEquals(
    pressesRefusedTopic(talk(...WHERE, "講一下啦 哪一區"), "那妳晚餐吃什麼"),
    true,
  );
  assertEquals(pressesRefusedTopic(turns, null), true);
  for (
    const judged of [
      BASE,
      { ...BASE, testHandling: "passed", impact: "strong" },
      { ...BASE, connection: "neutral", testHandling: "passed" },
    ] as TurnClassification[]
  ) {
    const now = withRefusedTopicPressed(judged, turns, false);
    assertEquals([now.connection, now.testHandling, now.boundary], [
      "neutral",
      "none",
      "safe",
    ]);
    const j = beginnerScore(now);
    assertEquals([j.delta, j.familiarityDelta], [0, 0]);
  }
  // 判定本來就寫沒接住的：照判定扣，不多扣。
  const missed: TurnClassification = { ...BASE, connection: "missed" };
  assertEquals(
    score(withRefusedTopicPressed(missed, turns, false), true).delta,
    score(missed, true).delta,
  );
});

// ── 滿分附近的小修 ──
Deno.test("整段上限是 100 的時候直接放行：99、100 度再接住，原因照寫有接住、不記成碰到上限；真的有上限的照舊", () => {
  for (const heat of [98, 99, 100]) {
    for (const overallWarmth of ["warm", "hot"] as const) {
      const classification: TurnClassification = {
        ...BASE,
        impact: "strong",
        partnerMood: "amused",
        overallWarmth,
      };
      const judgement = score(classification, false, "normal", heat);
      assertEquals(judgement.score, 100);
      const gated = applyScorePremiseGates({
        judgement,
        currentHeat: heat,
        currentFamiliarity: 10,
        classification,
      });
      assertEquals(gated.applied, "none", `${heat} ${overallWarmth}`);
      assertEquals(gated.judgement, judgement);
      assertEquals(
        gated.judgement.reason,
        "有接住她的情緒和前文，互動自然升溫。",
      );
    }
  }
  // 整段只是普通（上限 80）：照舊停在 80、原因照舊。
  const neutral: TurnClassification = {
    ...BASE,
    impact: "strong",
    overallWarmth: "neutral",
  };
  const capped = applyScorePremiseGates({
    judgement: score(neutral, false, "normal", 79),
    currentHeat: 79,
    currentFamiliarity: 10,
    classification: neutral,
  });
  assertEquals(
    [capped.applied, capped.judgement.score, capped.judgement.delta],
    ["overall_warmth", 80, 1],
  );
  assertEquals(
    capped.judgement.reason,
    "整段聊下來她還沒那麼投入，溫度先停在這裡。",
  );
  // 99 度她起了防備：照舊不加。
  const wary: TurnClassification = {
    ...BASE,
    partnerMood: "guarded",
    overallWarmth: "hot",
  };
  const blocked = applyScorePremiseGates({
    judgement: score(wary, false, "normal", 99),
    currentHeat: 99,
    currentFamiliarity: 10,
    classification: wary,
  });
  assertEquals([blocked.applied, blocked.judgement.delta], [
    "partner_reaction",
    0,
  ]);
});

// ── 提示不教他又問 ──
const card = (type: "warm_up" | "steady", text: string) => ({
  type,
  label: type === "warm_up" ? "升溫回覆" : "穩住回覆",
  text,
});
const HINT_TURNS = upToHer("妳一個月收入多少", "我不想講收入");
const ASKS_AGAIN = card("warm_up", "那妳一個月大概多少");
const ASKS_AGAIN_TOO = card("steady", "所以妳薪水到底多少");
const MOVES_ON = card("steady", "好 那不聊這個，妳今天晚餐吃什麼");
const hintOf = (...replies: ReturnType<typeof card>[]) =>
  ({
    replies,
    coaching: "先問清楚她的收入，再接她的回答。",
  }) as PracticeHintResult;

Deno.test("提示：又問她不想講的那一張不端出去——前兩次整份打回，最後補救留能用的那張、說明換掉，都不能用就換另一份或只說方向", () => {
  const one = hintOf(ASKS_AGAIN, MOVES_ON);
  const none = hintOf(ASKS_AGAIN, ASKS_AGAIN_TOO);
  const fine = hintOf(card("warm_up", "收到 那不問了"), MOVES_ON);
  for (const keep of ["all", "one", "any"] as const) {
    // 都能用：同一個物件原樣回來。
    assert(hintWithoutInvites(fine, { turns: HINT_TURNS, keep }) === fine);
  }
  assertThrows(
    () => hintWithoutInvites(one, { turns: HINT_TURNS, keep: "all" }),
    Error,
    "hint_quality_invalid_invite_route",
  );
  for (const keep of ["one", "any"] as const) {
    const kept = hintWithoutInvites(one, { turns: HINT_TURNS, keep });
    assertEquals(kept.replies, [MOVES_ON]);
    assertEquals(kept.coaching, REFUSED_TOPIC_GUIDANCE);
    assertEquals(kept.noPasteableReason, undefined);
  }
  for (const keep of ["all", "one"] as const) {
    assertThrows(
      () => hintWithoutInvites(none, { turns: HINT_TURNS, keep }),
      Error,
      "hint_quality_invalid_invite_route",
    );
  }
  const direction = hintWithoutInvites(none, {
    turns: HINT_TURNS,
    keep: "any",
  });
  assertEquals(direction.replies, []);
  assertEquals(
    [direction.coaching, direction.noPasteableReason],
    [REFUSED_TOPIC_GUIDANCE, REFUSED_TOPIC_GUIDANCE],
  );
  assertEquals(
    REFUSED_TOPIC_GUIDANCE,
    "她剛說不想講這個。先放下，接著聊別的就好。",
  );
  // 她要求停止聯絡的，照原本那一種說法。
  const stop = hintWithoutInvites(none, {
    turns: upToHer("妳一個月收入多少", "我不想講收入，不要再傳訊息給我了"),
    keep: "any",
  });
  assertEquals(stop.noPasteableReason, SERVER_NO_PASTEABLE_REASON);
  // 她沒有說不想講：同樣的句子照給。
  const open = upToHer("妳一個月收入多少", "還好啦 普通上班族");
  assert(hintWithoutInvites(none, { turns: open, keep: "all" }) === none);
  // 本來就沒有可貼句的提示：不動。
  const empty = { ...hintOf(), noPasteableReason: "x" } as PracticeHintResult;
  assert(
    hintWithoutInvites(empty, { turns: HINT_TURNS, keep: "all" }) === empty,
  );
});

// ── 認字規則不會卡住 ──
Deno.test("一長串重複的字不會讓這一張用到的認字規則卡住（每則上限 500 個 UTF-16 單位）", () => {
  const fill = (unit: string, tail = "") =>
    unit.repeat(Math.floor((500 - tail.length) / unit.length)) + tail;
  const long = [
    fill("不要再"),
    fill("不要一直"),
    fill("別再一直老是", "問我要"),
    fill("不喜歡一直老是這樣被", "x"),
    fill("不喜歡一直", "被妳一直x"),
    fill("問題很好超太真", "x"),
    fill("問題真的真的", "x"),
    fill("真", "的多"),
    fill("我說過", "嗎"),
    fill("我剛剛說過", "x"),
    fill("被", "罵x"),
    fill("被被被被被", "x"),
    fill("等等"),
    fill("先等一下 "),
    fill("哭", "笑"),
    fill("打來"),
    fill("不太想", "x"),
    fill("不想再說", "話"),
    fill("不", "說"),
    fill("不再不再", "問x"),
    fill("別再一直", "x"),
    fill("拜託快點", "x"),
    fill("說嘛啦吧", "x"),
    fill("告訴我一下又不", "x"),
    fill("蛤欸拜託快點就那不行你", "x"),
    fill("好", "x"),
    fill("ok", "x"),
    fill("o", "kx"),
    fill("哈嘻嘿呵", "x"),
    fill("所以到底究竟", "x"),
    fill("你妳我欸誒喔哦噢", "x"),
    fill("怎麼幹嘛有點", "x"),
    fill("換個換話題"),
    fill("下次再改天再", "x"),
    fill("煩"),
    fill("先去"),
    fill("不太喜歡被", "x"),
    // 同一個字在相鄰兩組重複裡都能吃（「不…再…再問」）：最壞是平方，不是指數。
    "不" + "再".repeat(498) + "x",
    "不" + "想".repeat(498) + "x",
    fill("不想"),
    fill("真的", "少"),
    "ok".repeat(249) + "x",
    "o".repeat(250) + "k".repeat(249) + "x",
  ];
  const started = performance.now();
  for (const text of long) {
    assert(text.length <= 500, String(text.length));
    for (const her of ["住哪我不想講欸", text, "你上一段怎麼分的"]) {
      const turns = talk("妳住哪", her, text);
      hasBigNews(text);
      commentsOnAsking(text);
      settlesFirst(text);
      refusedProbe([text]);
      asksWhatSheWontSay(turns);
      pressesRefusedTopic(turns, text);
      withRefusalRespected(BASE, turns);
      withRefusedTopicPressed(BASE, turns, false);
      hintWithoutInvites(hintOf(card("warm_up", text)), {
        turns: upToHer("妳住哪", her),
        keep: "any",
      });
    }
  }
  const elapsed = performance.now() - started;
  assert(elapsed < 2000, `認字花了 ${Math.round(elapsed)}ms`);
});
