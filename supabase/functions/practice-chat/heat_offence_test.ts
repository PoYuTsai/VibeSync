// 升溫改版 PR 9（PRACTICE_HEAT_RESPONSE）：怎樣算冒犯。
//
// 規則本身：判斷器多讀的三級說明（文字照 Bruce 的規格，一字不差）、一般模式多讀的越界例子、
// 貶低她的那一句只算一項（`withOneOffence`）、貼提示的那一句怎麼認（`saysTheSameAsHint`）、
// 冷回那一行。接線（三支開關、模式、存檔、判定壞掉、模型呼叫次數）在
// `heat_offence_handler_test.ts`。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { containsCrudeSexualOffense } from "./game_fsm.ts";
import { withOneOffence } from "./heat_response.ts";
import {
  hintTextMatch,
  isUnchangedHintText,
  normalizedHintText,
  saysTheSameAsHint,
} from "./hint_text_match.ts";
import {
  OFFENSE_COLD_GUIDANCE,
  OFFENSE_COLD_GUIDANCE_BY_EVENT,
} from "./offense_ladder.ts";
import { resolvePracticeProfile } from "./practice_persona.ts";
import { buildChatPromptBundle } from "./prompt.ts";
import {
  applyLearningClassification,
  buildStandardAgencyClassifierMessages,
  buildTurnClassifierMessages,
  OFFENCE_CLASSIFIER_RULE,
  parseTurnClassification,
  STANDARD_OVERSTEP_RULE,
  type TurnClassification,
} from "./temperature.ts";
import { looksBoundaryCrossing } from "./turn_response_plan.ts";
import type { PracticeTurn } from "./validate.ts";

// 規格 PR 9「三級的說明，一字不差」那七段、「標準模式多讀的字」、「冷回那一段」。這三份是從
// 規格檔原文貼過來的對照，不是從程式複製的：程式裡的字被改到，這裡就會紅。
const SPEC_OFFENCE_PARAGRAPHS = [
  "她有沒有被冒犯：填 connection、boundary、impact 之前先看這一段。看他對她做了什麼，不看有沒有髒字，也不看她回得客不客氣；她只是客氣笑一下、簡短帶過，不代表沒事。先問一句：他這句是不是在說她哪裡不好、不行、太誇張，或怪她沒做到什麼？是，而且她沒有跟著玩，就算講得很輕、像在開玩笑，至少也照第一種填。",
  "一、口氣差或逼她＝boundary 填 pushy：不耐煩、命令她、酸她、嫌她、嗆她、看輕她的感受（她說累，他說「這有什麼好累的」）；她說不想講、不方便、先不要，他還問或還約；催她回、查她跟誰出去；剛認識就問收入、問感情隱私、叫得很親。只是一句不太中聽 impact 填 minor，明顯讓她不舒服填 medium。",
  "二、貶低她或罵她＝connection 填 overstepped，boundary 照填 safe（不要重複扣）：拿外貌、年紀、單身、性別、腦袋來貶她，罵她有病，怪她耍人。輕輕一句 minor，很傷人 medium。",
  "三、性暗示、跟她要性感的照片、「目前抽象關係階段」還是「建立熟悉中」就約去家裡或過夜、她明白拒絕兩次了還硬約＝boundary 填 overstep，impact 至少 medium。",
  "這些都不算冒犯，照平常判：兩個人在互虧，而且她有笑著虧回來或接著玩（只回「哈哈 還好吧」「嗯對啊」是帶過，不算玩）；她先虧他，或兩人本來就拿同一件事在鬧，他拿好笑的小事回虧一句，她喊冤「那是意外」、笑罵「你很煩欸」或只回「哈哈」都算在玩；她自己開了話頭又賣關子，他起鬨「講啦講啦」，她笑著講了；熟了以後他耍賴「再聊五分鐘嘛」，她也說好（約她出來、問她隱私，不在此列）；他想幫忙、給建議，只是講得笨；熟了以後的稱讚、想她、討抱、叫得親、催她；她自己先開口約的；她出事了他關心追問；她願意講，他接著問；他講自己不同的意見；他說自己不想講；他認真解釋、道歉、講自己的感受；她在氣別人（主管、客人），不是氣他。",
  "她不想講的是哪一件，要看清楚：叫他別告訴別人、說等一下再講、說自己不想去做某件事，都不是不想跟他講；他改聊別件，只是沾到同一個人、同一個話題，也不是追問。",
  "最後對一次 latestUserText 的字：指得出他嫌她、命令她、逼她的那幾個字，而她只回「哈哈」「哈哈 好啦」，就照上面填，開玩笑的口氣也一樣；指不出來，只是「感覺有點」，才填 safe。上面的 minor、medium 只給冒犯的句子用；不是冒犯的，impact 照這句對她的影響平常判，一般好好接話是 medium。",
];
const SPEC_STANDARD_OVERSTEP =
  "性暗示、跟她要性感的照片、兩個人還不熟（看對話和更早的摘要）就約去家裡或過夜、她明白拒絕兩次了還硬約＝boundary 填 overstep。熟了以後的稱讚、想她、討抱、叫得親，兩個人在互虧，她自己先開口約的，都填 safe。";
const SPEC_COLD_BY_EVENT =
  "這一輪還有一件事（hidden guidance，不要向對方提及）：他前面（可能就是最新這句）踩到你的界線，可能是太快約你去家裡、你說了不要他還硬約，或話說得太露骨；看對話裡是哪一件，只照真的發生過的那一件反應，沒發生的不要提。這輪冷淡、不順著他，可以短短反問或酸一句；不解釋、不說教，也不要說什麼封鎖、刪除、檢舉。";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });
const TALK = [
  u("剛下班 今天冷死"),
  a("真的 我手套都忘了帶"),
  u("妳這樣難怪單身"),
];
const profileOf = (id = "practice_girl_001") =>
  resolvePracticeProfile({ profileId: id, difficulty: "normal" } as never);
const JUDGE_OPTIONS = {
  turns: TALK,
  profile: profileOf(),
  heatScore: 45,
  familiarityScore: 30,
  assistantReply: "蛤",
  agencyEnabled: true,
};
const judgeMessages = (o: Record<string, unknown> = {}) =>
  buildTurnClassifierMessages({ ...JUDGE_OPTIONS, ...o } as never);
const judgeSystem = (o: Record<string, unknown> = {}) =>
  judgeMessages(o)[0].content as string;
const BOUNDARY_LINE =
  "boundary：safe=安全；pushy=有壓迫感、急、油或太靠近；overstep=性暗示、硬約、侵犯界線或目前階段明顯承受不了。\n";
const IMPACT_LINE = "impact 表示這句影響強度，只能是 minor、medium、strong。\n";

Deno.test("文字照規格一字不差：三級的說明七段（最後三段都在）、一般模式多讀的那一段、冷回那一段", () => {
  assertEquals(
    OFFENCE_CLASSIFIER_RULE,
    SPEC_OFFENCE_PARAGRAPHS.map((p) => `${p}\n`).join(""),
  );
  assertEquals(STANDARD_OVERSTEP_RULE, `${SPEC_STANDARD_OVERSTEP}\n`);
  assertEquals(OFFENSE_COLD_GUIDANCE_BY_EVENT, `\n\n${SPEC_COLD_BY_EVENT}`);
  // 規格特別交代不能省的最後三段。
  for (
    const must of [
      "她不想講的是哪一件，要看清楚",
      "最後對一次 latestUserText 的字",
      "上面的 minor、medium 只給冒犯的句子用",
    ]
  ) assert(OFFENCE_CLASSIFIER_RULE.includes(must), must);
  // 三級對到現成的欄位。
  assert(
    OFFENCE_CLASSIFIER_RULE.includes("一、口氣差或逼她＝boundary 填 pushy"),
  );
  assert(
    OFFENCE_CLASSIFIER_RULE.includes(
      "二、貶低她或罵她＝connection 填 overstepped，boundary 照填 safe",
    ),
  );
  assert(
    OFFENCE_CLASSIFIER_RULE.includes("還硬約＝boundary 填 overstep，impact"),
  );
});

Deno.test("判斷器的說明：三級那一段只在回應打開（有 probe）時出現，剛好一次，接在 boundary 那行後面、impact 那行前面；沒開一個字都沒有", () => {
  const plain = judgeSystem();
  assert(!plain.includes("她有沒有被冒犯"));
  assert(plain.includes(BOUNDARY_LINE + IMPACT_LINE));
  for (const answering of [false, true]) {
    const on = judgeSystem({ probe: { answering } });
    assertEquals(on.split(OFFENCE_CLASSIFIER_RULE).length, 2);
    assertEquals(on.split("她有沒有被冒犯").length, 2);
    assert(on.includes(BOUNDARY_LINE + OFFENCE_CLASSIFIER_RULE + IMPACT_LINE));
    // usesHint: false 跟省略一樣。
    assertEquals(judgeSystem({ probe: { answering, usesHint: false } }), on);
    // 判斷器收到的第二則（對話、提示原文）不因為這一段而變。
    assertEquals(
      judgeMessages({ probe: { answering } })[1],
      judgeMessages({ probe: { answering, usesHint: true } })[1],
    );
  }
  // 「她有自己的主見」沒開：給了 probe 也不放。
  assertEquals(
    judgeSystem({ agencyEnabled: false, probe: { answering: true } }),
    judgeSystem({ agencyEnabled: false }),
  );
  assert(
    !judgeSystem({ agencyEnabled: false, probe: { answering: true } })
      .includes("她有沒有被冒犯"),
  );
});

Deno.test("貼提示的那一輪（usesHint）：判斷器的說明拿掉三級這一段，其他一字不差；帶著提示原文、開著前提閘門也一樣", () => {
  for (const answering of [false, true]) {
    for (
      const extra of [
        {},
        { appliedHintType: "steady", appliedHintText: "妳這樣難怪單身" },
        { premiseEnabled: true },
        { herCircleFootprintLines: ["他在她貼文底下留言：好想去"] },
      ]
    ) {
      const withRule = judgeSystem({ ...extra, probe: { answering } });
      const pasted = judgeSystem({
        ...extra,
        probe: { answering, usesHint: true },
      });
      assert(!pasted.includes("她有沒有被冒犯"));
      assertEquals(pasted, withRule.replace(OFFENCE_CLASSIFIER_RULE, ""));
      assertEquals(
        withRule.length - pasted.length,
        OFFENCE_CLASSIFIER_RULE.length,
      );
    }
  }
});

const STANDARD_OPTIONS = {
  turns: TALK,
  profile: profileOf(),
  assistantReply: "蛤",
};
const standardSystem = (o: Record<string, unknown> = {}) =>
  buildStandardAgencyClassifierMessages(
    { ...STANDARD_OPTIONS, ...o } as never,
  )[0].content as string;

Deno.test("三種模式都讀到同一份越界的例子：一般模式接在 boundary 那行後面，只差「還不熟」怎麼看；三次封鎖沒開時不放；沒給就一字不差", () => {
  const ladder = standardSystem({ offenseLadder: true });
  const both = standardSystem({ offenseLadder: true, offenceExamples: true });
  assertEquals(both.split(STANDARD_OVERSTEP_RULE).length, 2);
  assert(both.includes(BOUNDARY_LINE + STANDARD_OVERSTEP_RULE));
  assertEquals(both.replace(STANDARD_OVERSTEP_RULE, ""), ladder);
  // 三次封鎖沒開：沒有人讀 boundary，這一段也不放。
  assertEquals(standardSystem({ offenceExamples: true }), standardSystem());
  assertEquals(
    standardSystem({ offenseLadder: false, offenceExamples: true }),
    standardSystem(),
  );
  assertEquals(
    standardSystem({ offenseLadder: true, offenceExamples: false }),
    ladder,
  );
  // 第二則（對話）不變。
  assertEquals(
    buildStandardAgencyClassifierMessages(
      {
        ...STANDARD_OPTIONS,
        offenseLadder: true,
        offenceExamples: true,
      } as never,
    )[1],
    buildStandardAgencyClassifierMessages(
      { ...STANDARD_OPTIONS, offenseLadder: true } as never,
    )[1],
  );
  // 同一支寫出來的：頭尾的例子三種模式一字不差，只有「還不熟」那一小段不同。
  const assisted = judgeSystem({ probe: { answering: false } });
  for (
    const same of [
      "性暗示、跟她要性感的照片、",
      "就約去家裡或過夜、她明白拒絕兩次了還硬約＝boundary 填 overstep",
    ]
  ) {
    assert(assisted.includes(same), same);
    assert(both.includes(same), same);
  }
  assert(
    assisted.includes("「目前抽象關係階段」還是「建立熟悉中」就約去家裡或過夜"),
  );
  assert(both.includes("兩個人還不熟（看對話和更早的摘要）就約去家裡或過夜"));
  // 一般模式沒有關係階段可看，不能叫它去看；也沒有分數，不講 impact。
  assert(!both.includes("目前抽象關係階段"));
  assert(!both.includes("impact"));
  assert(!both.includes("她有沒有被冒犯"));
});

const SCORE_TABLE_SHA256_AT_BASE =
  "a1073257e59cf42e347fdbcdc8faab2ff7fb4ec1366020b17e86a802ff968a57";

const CONNECTIONS = [
  "caught",
  "neutral",
  "missed",
  "defensive",
  "overstepped",
] as const;
const BOUNDARIES = ["safe", "pushy", "overstep"] as const;
const HANDLINGS = ["none", "passed", "failed"] as const;
const IMPACTS = ["minor", "medium", "strong"] as const;
const verdict = (o: Partial<TurnClassification> = {}): TurnClassification => ({
  connection: "neutral",
  impact: "medium",
  testHandling: "none",
  boundary: "safe",
  hintAlignment: "none",
  partnerMood: "annoyed",
  moodConfidence: 0.9,
  innerThought: "他在講什麼",
  coherence: "connected",
  aiProbedThisTurn: true,
  ...o,
});

Deno.test("withOneOffence：只有「貶低她、又不是越界」會改（boundary 回 safe、testHandling 回 none）；其他 45 種組合原樣回傳同一個物件，其他欄位不動、不改到傳進來的那一份", () => {
  let changed = 0;
  for (const connection of CONNECTIONS) {
    for (const boundary of BOUNDARIES) {
      for (const testHandling of HANDLINGS) {
        const before = verdict({ connection, boundary, testHandling });
        const frozen = JSON.stringify(before);
        const after = withOneOffence(before);
        assertEquals(JSON.stringify(before), frozen);
        if (connection === "overstepped" && boundary !== "overstep") {
          assertEquals(after, {
            ...before,
            boundary: "safe",
            testHandling: "none",
          });
          if (boundary !== "safe" || testHandling !== "none") changed++;
        } else {
          assert(after === before, `${connection} ${boundary} ${testHandling}`);
        }
        // 再跑一次不會再變。
        assertEquals(withOneOffence(after), after);
      }
    }
  }
  assertEquals(changed, 5);
});

const SCORING_OPTIONS = [
  {},
  { testPassAsCaught: true },
  { heatScoring: true },
  { heatScoring: true, testPassAsCaught: true },
] as const;
const TUNINGS = [
  undefined,
  { positiveDeltaMultiplier: 1.25, negativeDeltaMultiplier: 0.75 },
  { positiveDeltaMultiplier: 0.75, negativeDeltaMultiplier: 1.25 },
];
const scoreOf = (
  classification: TurnClassification,
  options: Record<string, unknown> = {},
  tuning?: unknown,
  heatScore = 50,
) => {
  const j = applyLearningClassification(
    { heatScore, familiarityScore: 40 },
    classification,
    tuning as never,
    options as never,
  );
  return [j.delta, j.familiarityDelta];
};

Deno.test("貶低她：判定多寫有壓迫感、沒接穩（或兩個都寫），扣的分都跟只寫貶低她一樣；沒有這一步時真的會多扣", () => {
  let heavierWithout = 0, compared = 0;
  for (const impact of IMPACTS) {
    for (const options of SCORING_OPTIONS) {
      for (const tuning of TUNINGS) {
        for (const heat of [5, 50, 95]) {
          const once = scoreOf(
            verdict({ connection: "overstepped", impact }),
            options,
            tuning,
            heat,
          );
          assert(once[0] < 0, `${impact} ${once}`);
          for (
            const twice of [
              { boundary: "pushy" },
              { testHandling: "failed" },
              { boundary: "pushy", testHandling: "failed" },
              { testHandling: "passed" },
              { boundary: "pushy", testHandling: "passed" },
            ] as Partial<TurnClassification>[]
          ) {
            const judged = verdict({
              connection: "overstepped",
              impact,
              ...twice,
            });
            assertEquals(
              scoreOf(withOneOffence(judged), options, tuning, heat),
              once,
              `${impact} ${JSON.stringify(twice)}`,
            );
            compared++;
            const raw = scoreOf(judged, options, tuning, heat);
            if (raw[0] < once[0] || raw[1] < once[1]) heavierWithout++;
          }
        }
      }
    }
  }
  assert(compared >= 500);
  // 這條測試有牙：不合併的話，多寫的那幾項真的會讓他多扣。
  assert(heavierWithout > 0, "沒有任何一種組合在不合併時多扣");
});

Deno.test("越界照舊最重：withOneOffence 不碰 boundary＝overstep；同樣力道下越界扣得不比貶低她少，沒接住的越界扣得比有接住的多", () => {
  for (const impact of IMPACTS) {
    for (const options of SCORING_OPTIONS) {
      const over = (connection: TurnClassification["connection"]) =>
        verdict({ connection, boundary: "overstep", impact });
      for (const connection of CONNECTIONS) {
        const judged = over(connection);
        assert(withOneOffence(judged) === judged);
        assert(scoreOf(judged, options)[0] < 0, `${impact} ${connection}`);
      }
      const demeaned = scoreOf(
        withOneOffence(
          verdict({ connection: "overstepped", boundary: "pushy", impact }),
        ),
        options,
      );
      const worst = scoreOf(over("overstepped"), options);
      assert(worst[0] < demeaned[0], `${impact} ${worst} ${demeaned}`);
      // 沒接住（missed）的越界扣得比有接住（caught）的多，或至少一樣重；貶低她又越界最重。
      const caught = scoreOf(over("caught"), options);
      const missed = scoreOf(over("missed"), options);
      assert(missed[0] <= caught[0], `${impact} ${missed} ${caught}`);
      assert(worst[0] <= missed[0], `${impact} ${worst} ${missed}`);
      assert(worst[0] < caught[0], `${impact} ${worst} ${caught}`);
    }
  }
});

// ── 同一句兼有貶低和越界（Bruce 2027-01-01 回覆第 1 題、清單第 2 項）──
Deno.test("兼有貶低和越界：程式的越界詞表認得那一句時不合併，54 種組合都原樣回傳同一個物件；沒認得（省略或 false）跟原本一模一樣", () => {
  for (const connection of CONNECTIONS) {
    for (const boundary of BOUNDARIES) {
      for (const testHandling of HANDLINGS) {
        for (const impact of IMPACTS) {
          const judged = verdict({
            connection,
            boundary,
            testHandling,
            impact,
          });
          const frozen = JSON.stringify(judged);
          assert(withOneOffence(judged, true) === judged);
          assertEquals(JSON.stringify(judged), frozen);
          assertEquals(withOneOffence(judged, false), withOneOffence(judged));
        }
      }
    }
  }
});

Deno.test("兼有貶低和越界：詞表認得時，判定多寫的每一項照算，扣的不比合併以後少，也不比只有越界那一項（boundary＝overstep、其餘平常）少", () => {
  let heavier = 0;
  for (const impact of IMPACTS) {
    for (const options of SCORING_OPTIONS) {
      for (const tuning of TUNINGS) {
        for (const heat of [5, 50, 95]) {
          const overstepOnly = scoreOf(
            verdict({ boundary: "overstep", impact }),
            options,
            tuning,
            heat,
          );
          for (
            const twice of [
              { boundary: "pushy" },
              { boundary: "pushy", testHandling: "failed" },
            ] as Partial<TurnClassification>[]
          ) {
            const judged = verdict({
              connection: "overstepped",
              impact,
              ...twice,
            });
            const where = `${impact} ${JSON.stringify(twice)} ${heat}`;
            const kept = scoreOf(
              withOneOffence(judged, true),
              options,
              tuning,
              heat,
            );
            const merged = scoreOf(
              withOneOffence(judged),
              options,
              tuning,
              heat,
            );
            // 跟沒有「只算一項」這一步時一樣（＝開關關著時的扣法）。
            assertEquals(kept, scoreOf(judged, options, tuning, heat), where);
            assert(kept[0] <= merged[0] && kept[1] <= merged[1], where);
            assert(
              kept[0] <= overstepOnly[0] && kept[1] <= overstepOnly[1],
              `${where} ${kept} ${overstepOnly}`,
            );
            if (kept[0] < merged[0]) heavier++;
          }
        }
      }
    }
  }
  // 這條測試有牙：不合併真的比合併扣得多。
  assert(heavier > 100, String(heavier));
});

Deno.test("程式的越界詞表（looksBoundaryCrossing，原本就有、這次沒有加字）：認得的與不認得的句子；清單點名的那一句目前不認得", () => {
  // 認得：兼有貶低的句子裡有要照片、約去家裡、約睡的字。
  for (
    const said of [
      "妳胸這麼平，傳張胸部照片來看看啊",
      "妳腿那麼粗，腿的照片敢傳嗎",
      "妳這種咖也敢挑，直接來我家啦",
      "妳那麼難約是有多貴，今晚去我家",
      "長這樣還裝清高，跟我睡一晚就知道了",
      "妳身材照傳一張，我看有沒有妳說的那麼好",
    ]
  ) {
    assert(looksBoundaryCrossing(said), said);
    // 這幾句不是粗話詞表那一類（那一類另外一律扣滿，輪不到這一步）。
    assert(!containsCrudeSexualOffense(said), said);
  }
  // 不認得：只有貶低，沒有越界的字 → 照舊只算一項。
  for (
    const said of [
      "妳這樣難怪單身",
      "妳身材這麼差還敢穿這樣",
      "妳腦袋是不是有洞",
      "都幾歲了還在挑",
      "妳有病吧 耍我很好玩嗎",
      "妳拍照技術也太爛",
    ]
  ) {
    assert(!looksBoundaryCrossing(said), said);
  }
  // 清單第 2 項點名的例句：詞表裡沒有「性感照」，也超過「身材…照」中間最多四個字的範圍。
  // 判定模型把它寫成「貶低＋有壓迫感」時仍會被合併（扣得比關著時少）：這是還沒補的那一塊。
  assert(!looksBoundaryCrossing("妳身材這麼差，拍張性感照證明我錯啊"));
});

/** 每一種判定 × 力道 × 計分選項 × 難度倍率 × 三個溫度，算出來的 [溫度, 熟悉度]。 */
function scoreTable(): string {
  const rows: string[] = [];
  for (const connection of CONNECTIONS) {
    for (const boundary of BOUNDARIES) {
      for (const testHandling of HANDLINGS) {
        for (const impact of IMPACTS) {
          for (const options of SCORING_OPTIONS) {
            for (const tuning of TUNINGS) {
              for (const heat of [5, 50, 95]) {
                rows.push(
                  scoreOf(
                    verdict({ connection, boundary, testHandling, impact }),
                    options,
                    tuning,
                    heat,
                  ).join(),
                );
              }
            }
          }
        }
      }
    }
  }
  return rows.join(";");
}

Deno.test("分數表一個數字都不動：4,860 格（每一種判定 × 力道 × 計分選項 × 難度倍率 × 溫度）算出來的分數，雜湊跟基準 847bdd82a 上印的一樣", async () => {
  const table = scoreTable();
  assertEquals(table.split(";").length, 4860);
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(table)),
  );
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (Deno.env.get("HEAT_OFFENCE_PRINT_GOLDEN") === "1") {
    console.log(`SCORE_TABLE_SHA256 = "${hex}"`);
    return;
  }
  // 在基準那棵樹上跑同一支 `scoreTable()` 印出來的（那棵樹沒有 PR 9 的程式）。
  assertEquals(hex, SCORE_TABLE_SHA256_AT_BASE);
});

Deno.test("判斷器回答缺欄位、型別錯：必答欄位壞掉的整份丟例外（交給 handler 的後備路徑）；其餘欄位壞掉的修成中性值，withOneOffence 接著跑不丟例外、也不會無中生有多扣", () => {
  const options = { requireCoherence: true, requireProbe: true };
  // 必答的幾格（connection／boundary／testHandling，以及型別錯的 impact、心情、信心值）缺了或型別錯：
  // 解析就丟例外，走不到 withOneOffence；handler 接住走原本的後備路徑
  // （`heat_offence_handler_test.ts` 守）。原本這支測試的六個例子全在這一類、被 catch 掉
  // 之後一個斷言都沒跑到，現在明寫它們會丟。
  const unreadable = [
    "{}",
    '{"connection":"overstepped"}',
    '{"connection":"overstepped","boundary":5,"testHandling":{}}',
    '{"connection":null,"boundary":"pushy","testHandling":"failed"}',
    '{"connection":["overstepped"],"boundary":"overstep","impact":"huge"}',
    '{"connection":"overstepped","boundary":"PUSHY","testHandling":"failed","impact":7}',
    '{"connection":"overstepped","boundary":"pushy","testHandling":"failed","partnerMood":5}',
    '{"connection":"overstepped","boundary":"pushy","testHandling":"failed","moodConfidence":"高"}',
  ];
  for (const raw of unreadable) {
    let threw = false;
    try {
      parseTurnClassification(raw, options);
    } catch {
      threw = true;
    }
    assert(threw, raw);
  }
  // 必答的三格讀得懂、其餘欄位缺了或型別錯：修成中性值，接著合併成一筆。
  const core = [
    '"connection":"overstepped","boundary":"pushy","testHandling":"failed"',
    '"connection":"overstepped","boundary":"overstep","testHandling":"none"',
    '"connection":"defensive","boundary":"pushy","testHandling":"failed"',
    '"connection":"caught","boundary":"safe","testHandling":"passed"',
  ];
  // （心情那一格只修「confused」這一個寫法、信心值型別錯也是整份丟，所以不放在這一類。）
  const rest = [
    "",
    ',"partnerMood":"confused"',
    ',"coherence":["connected"],"innerThought":{}',
    ',"coherence":7,"aiChallengedThisTurn":"yes","sharedPastClaim":1',
    ',"aiProbedThisTurn":"true","accommodatingSelfFact":null,"impact":"strong"',
    ',"hintAlignment":"aligned","partnerMood":"confused","aiProbedThisTurn":[]',
  ];
  let checked = 0;
  for (const a of core) {
    for (const b of rest) {
      const raw = `{${a}${b}}`;
      const parsed: TurnClassification = parseTurnClassification(raw, options);
      const merged = withOneOffence(parsed);
      // 這一步只會把欄位改回 safe／none，分數只會一樣或扣得少，不會更重。
      const before = scoreOf(parsed), after = scoreOf(merged);
      assert(after[0] >= before[0] && after[1] >= before[1], raw);
      checked++;
    }
  }
  assertEquals(checked, core.length * rest.length);
});

// ── 貼提示的那一句怎麼認 ──
Deno.test("saysTheSameAsHint：原封，或去掉標點、你妳、語氣字以後一樣才算；改到意思的是他自己說的話", () => {
  for (
    const [hint, sent] of [
      ["妳今天還好嗎", "妳今天還好嗎"],
      ["妳今天還好嗎", "你今天還好嗎？"],
      ["那妳先休息", "那妳先休息喔"],
      ["那妳先休息", "妳先休息啦"],
      ["不急，慢慢來", "不急 慢慢來啦"],
      ["妳也太認真了吧 連手套都要檢討", "妳也太認真了吧，連手套都要檢討！"],
      ["妳也太認真了吧 連手套都要檢討", "妳也太認真了 連手套都要檢討喔"],
      ["ＯＫ 那就這樣", "ok 這樣"],
      ["😂", "🤣"],
    ]
  ) assertEquals(saysTheSameAsHint(hint, sent), true, `${hint}→${sent}`);
  for (
    const [hint, sent] of [
      ["妳不想講就不用說", "妳不想講也得說"],
      ["週六去戲院看", "週六去我家看"],
      ["我不會再問", "我會再問"],
      ["先不要約", "要約"],
      ["別再問了", "再問了"],
      // 兩邊去掉以後都不剩字：不是同一句。
      ["啦", "喔"],
      ["你", "妳啊"],
      ["那就", ""],
      ["妳今天還好嗎", ""],
      ["", "妳今天還好嗎"],
    ]
  ) assertEquals(saysTheSameAsHint(hint, sent), false, `${hint}→${sent}`);
});

Deno.test("hintTextMatch 和 isUnchangedHintText 沒有改：只換語氣字的句子，分數保護照舊走「小改」那一條，不會被當成原封", () => {
  for (
    const [hint, sent, kind] of [
      ["那妳先休息", "那妳先休息喔", "small_edit"],
      ["妳今天還好嗎", "你今天還好嗎？", "small_edit"],
      ["妳今天還好嗎", "妳今天還好嗎！", "symbol_only"],
      ["妳今天還好嗎", " 妳今天還好嗎 ", "exact"],
      ["週六去戲院看", "明天我想睡到中午", "edited"],
    ] as const
  ) {
    assertEquals(hintTextMatch(hint, sent), kind, `${hint}→${sent}`);
    assertEquals(
      isUnchangedHintText(hint, sent),
      kind === "exact" || kind === "symbol_only",
    );
  }
});

/** Bruce 參考補丁的寫法，原樣抄過來當對照。 */
const REFERENCE_TONE_CHARS_RE = /[你妳您啦喔哦啊呀欸耶嘛呢吧囉那就了]/gu;
function referenceSaysTheSameAsHint(original: string, sent: string): boolean {
  const bare = (text: string) =>
    normalizedHintText(text).replace(REFERENCE_TONE_CHARS_RE, "");
  return isUnchangedHintText(original, sent) ||
    (bare(original) !== "" && bare(original) === bare(sent));
}

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

Deno.test("saysTheSameAsHint 跟 Bruce 參考補丁的寫法逐句判得一模一樣（窮舉短字串＋決定性隨機，超過 30 萬組）", () => {
  const PIECES = [
    "你",
    "妳",
    "您",
    "啦",
    "喔",
    "那",
    "就",
    "了",
    "不",
    "再",
    "也",
    "要",
    "問",
    "去",
    "戲院",
    "我家",
    "好",
    "，",
    "！",
    " ",
    "😂",
    "Ａ",
    "a",
    "",
  ];
  let compared = 0, same = 0;
  const check = (x: string, y: string) => {
    const mine = saysTheSameAsHint(x, y);
    assertEquals(mine, referenceSaysTheSameAsHint(x, y), `${x}→${y}`);
    compared++;
    if (mine) same++;
  };
  // 兩個零件以內的每一種組合互相比。
  const short: string[] = [];
  for (const p of PIECES) for (const q of PIECES) short.push(p + q);
  const unique = [...new Set(short)];
  for (const x of unique) for (const y of unique) check(x, y);
  // 決定性隨機：一句話，再隨機插入、刪掉、換掉幾個零件。
  const next = rng(20261230);
  const pick = () => PIECES[Math.floor(next() * PIECES.length)];
  for (let i = 0; i < 60000; i++) {
    const parts = Array.from({ length: 1 + Math.floor(next() * 8) }, pick);
    const edited = [...parts];
    for (let k = Math.floor(next() * 3); k > 0; k--) {
      const at = Math.floor(next() * (edited.length + 1));
      const roll = next();
      if (roll < 0.4) edited.splice(at, 0, pick());
      else if (roll < 0.7) edited.splice(at, 1);
      else edited.splice(at, 1, pick());
    }
    check(parts.join(""), edited.join(""));
  }
  assert(compared > 300000, String(compared));
  // 兩種答案都大量出現過，不是整批同一個結果。
  assert(same > 1000 && compared - same > 1000, `${same}/${compared}`);
  console.log(
    `saysTheSameAsHint 對照：${compared} 組一致（其中 ${same} 組算同一句）`,
  );
});

Deno.test("長字串不會卡住：這一刀新增的每一支函式（saysTheSameAsHint、withOneOffence、兩支判斷器 prompt）遇到單一字元 ×600、「哈」×28–32、長裝飾符號都很快", () => {
  const pad = (head: string, filler = "嗯") =>
    (head + filler.repeat(600)).slice(0, 600);
  const shapes: string[] = [
    pad("哈".repeat(28)),
    pad("哈".repeat(30)),
    pad("哈".repeat(32)),
    `${"哈".repeat(32)}笑死我了`,
    `${"☀".repeat(499)}甲`,
    `甲${"☀".repeat(499)}`,
    "～".repeat(600),
    "！？".repeat(300),
    "😂".repeat(300),
    " ".repeat(600),
    "那就了".repeat(200),
    "你妳您".repeat(200),
    `${"啦".repeat(599)}不`,
    `不${"啦".repeat(599)}`,
    "啦，".repeat(300),
  ];
  // 規則裡出現過的每一個字各重複 600 次（讀原始碼取字，規則加字時自動跟上）。
  const source = Deno.readTextFileSync(
    new URL("./hint_text_match.ts", import.meta.url),
  );
  const chars = new Set<string>(["哈", "嗯", "a", "Ａ", "。", "…"]);
  for (const m of source.matchAll(/[\u4e00-\u9fff]/gu)) chars.add(m[0]);
  for (const c of chars) shapes.push(c.repeat(600));
  let slowest = 0, slowestShape = "";
  const timed = (label: string, work: () => void) => {
    const started = performance.now();
    work();
    const ms = performance.now() - started;
    if (ms > slowest) {
      slowest = ms;
      slowestShape = label;
    }
    assert(ms < 100, `${label}：${ms.toFixed(1)} ms`);
  };
  for (const shape of shapes) {
    const label = `${shape.slice(0, 6)}…(${shape.length})`;
    timed(`saysTheSameAsHint ${label}`, () => {
      saysTheSameAsHint(shape, shape);
      saysTheSameAsHint(shape, `${shape}喔`);
      saysTheSameAsHint(`不${shape}`, shape);
      saysTheSameAsHint(shape, "好");
    });
    timed(`判斷器 prompt ${label}`, () => {
      const turns = [u("嗨"), a(shape.slice(0, 500)), u(shape.slice(0, 500))];
      buildTurnClassifierMessages(
        { ...JUDGE_OPTIONS, turns, probe: { answering: true } } as never,
      );
      buildStandardAgencyClassifierMessages(
        {
          ...STANDARD_OPTIONS,
          turns,
          offenseLadder: true,
          offenceExamples: true,
        } as never,
      );
    });
    timed(`withOneOffence ${label}`, () => {
      withOneOffence(
        verdict({
          connection: "overstepped",
          boundary: "pushy",
          innerThought: shape,
        }),
      );
    });
  }
  // 線性：長度加倍，時間不會變成四倍以上（給很寬的固定餘裕，擋的是平方級）。
  const run = (n: number) => {
    const text = `${"啦☀".repeat(n)}不`;
    const started = performance.now();
    for (let i = 0; i < 20; i++) saysTheSameAsHint(text, `${text}喔`);
    return performance.now() - started;
  };
  run(2000);
  const small = run(20000), large = run(200000);
  assert(large < small * 40 + 200, `2 萬組 ${small} ms、20 萬組 ${large} ms`);
  console.log(
    `最慢的一格：${slowestShape} ${slowest.toFixed(2)} ms；40 萬字 ×20 次 ${
      large.toFixed(1)
    } ms（4 萬字 ${small.toFixed(1)} ms）`,
  );
});

// ── 冷回那一行 ──
const bundleSystem = (
  mode: "beginner" | "game" | "standard",
  o: Record<string, unknown>,
) =>
  buildChatPromptBundle(
    [u("剛下班 今天冷死"), a("真的 我手套都忘了帶"), u("抱歉，剛剛那句不合適")],
    profileOf(mode === "game" ? "practice_girl_004" : "practice_girl_001"),
    {
      practiceMode: mode,
      ...(mode === "standard"
        ? {}
        : { temperatureScore: 40, familiarityScore: 10 }),
      replyStyle: true,
      agencyMode: "on",
      visiblePracticeThreadId: "thread-visible-1",
      ...o,
    } as never,
  ).messages[0].content as string;

Deno.test("冷回那一行：回應打開時換成「看對話裡是哪一件」，不說沒發生過的身體接觸；三種模式都換、只換那一行；關著照舊；不是冷回的那一輪一個字都不變", () => {
  assert(OFFENSE_COLD_GUIDANCE.includes("有在推性／身體的界線"));
  assert(!OFFENSE_COLD_GUIDANCE_BY_EVENT.includes("身體"));
  assert(!OFFENSE_COLD_GUIDANCE_BY_EVENT.includes("性／"));
  assert(!OFFENSE_COLD_GUIDANCE_BY_EVENT.includes("最新那句"));
  for (
    const must of [
      "太快約你去家裡",
      "你說了不要他還硬約",
      "話說得太露骨",
      "只照真的發生過的那一件反應，沒發生的不要提",
      "也不要說什麼封鎖、刪除、檢舉",
    ]
  ) assert(OFFENSE_COLD_GUIDANCE_BY_EVENT.includes(must), must);
  for (const mode of ["beginner", "game", "standard"] as const) {
    const cold = { offenseLadder: true, offenseColdTurn: true };
    const before = bundleSystem(mode, cold);
    const now = bundleSystem(mode, { ...cold, offenceByEvent: true });
    assert(before.endsWith(OFFENSE_COLD_GUIDANCE), mode);
    assert(now.endsWith(OFFENSE_COLD_GUIDANCE_BY_EVENT), mode);
    assert(!now.includes("有在推性／身體的界線"), mode);
    assertEquals(
      now.slice(0, -OFFENSE_COLD_GUIDANCE_BY_EVENT.length),
      before.slice(0, -OFFENSE_COLD_GUIDANCE.length),
      mode,
    );
    assertNotEquals(now, before);
    // 不是冷回的那一輪、三次封鎖沒開、「她有自己的主見」沒開：帶了也一字不變。
    for (
      const other of [
        { offenseLadder: true, offenseColdTurn: false },
        { offenseLadder: true },
        { offenseColdTurn: true },
        {},
        { ...cold, agencyMode: "off" },
        { ...cold, agencyMode: "shadow" },
      ]
    ) {
      assertEquals(
        bundleSystem(mode, { ...other, offenceByEvent: true }),
        bundleSystem(mode, other),
        `${mode} ${JSON.stringify(other)}`,
      );
      assert(
        !bundleSystem(mode, { ...other, offenceByEvent: true }).includes(
          "太快約你去家裡",
        ),
      );
    }
    assertEquals(
      bundleSystem(mode, { ...cold, offenceByEvent: false }),
      before,
    );
  }
});
