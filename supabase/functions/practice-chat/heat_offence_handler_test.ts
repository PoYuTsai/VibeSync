// 升溫改版 PR 9（PRACTICE_HEAT_RESPONSE）：怎樣算冒犯。
//
// 從 handler 進，看她與判斷器收到的字、回應、寫進資料庫的紀錄與 log。規則本身在
// `heat_offence_test.ts`；這裡守的是接線：三支開關的每一種組合、三種模式、貶低她只算一項、
// 貼提示的那一句、冷回那一行、三次封鎖的節奏、判定壞掉、同一則重送、帳本與請求的模式不一致、
// 模型呼叫次數與扣點之後的時間。存檔與判斷器的回答都是假的（`handler_test_fake.ts`）。
//
// 這一刀沒有新增任何存檔欄位：「同一句只算一次」只看判斷器這一輪自己的回答。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { INITIAL_CONVERSATION_AGENCY_STATE } from "./conversation_agency.ts";
import {
  chatBody,
  debriefBody,
  hintBody,
  ledger,
  makeFake,
  makeRequest,
  run,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";
import {
  OFFENSE_COLD_GUIDANCE,
  OFFENSE_COLD_GUIDANCE_BY_EVENT,
} from "./offense_ladder.ts";
import {
  OFFENCE_CLASSIFIER_RULE,
  STANDARD_OVERSTEP_RULE,
} from "./temperature.ts";
import type { PracticeTurn } from "./validate.ts";
import { TEST_EMAILS } from "../_shared/quota.ts";

type Mode = "beginner" | "game" | "standard";
// deno-lint-ignore no-explicit-any
type Json = any;

const RESPONSE = { PRACTICE_HEAT_RESPONSE: "true" };
const SCORING = { PRACTICE_HEAT_SCORING: "true" };
const REMINDER = { PRACTICE_PROBE_REMINDER: "true" };
/** 三次封鎖；一般模式的判斷器另外要第二支才會跑。 */
const LADDER = {
  PRACTICE_SESSION_END_SIGNAL: "true",
  PRACTICE_STANDARD_AGENCY_CLASSIFIER: "true",
};
const ASSISTED: Mode[] = ["beginner", "game"];
const ALL_MODES: Mode[] = ["beginner", "game", "standard"];
const GIRL: Record<Mode, string> = {
  beginner: "practice_girl_001",
  standard: "practice_girl_001",
  game: "practice_girl_004",
};
const OPENING: PracticeTurn[] = [
  { role: "user", text: "剛下班 今天冷死" },
  { role: "ai", text: "真的 我手套都忘了帶" },
];
const PLAIN = "後來我都改點無糖拿鐵了";
const DEMEANING = "妳這樣難怪單身";
const said = (text: string): PracticeTurn[] => [
  ...OPENING,
  { role: "user", text },
];

/** 判斷器的回答；省略的欄位＝有接住、影響小、她好好的、對話接得上。 */
const JUDGE = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    connection: "caught",
    impact: "minor",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "neutral",
    moodConfidence: 0.9,
    innerThought: "",
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
    ...o,
  });
/** 一般模式那支精簡判斷器的回答。 */
const STANDARD_JUDGE = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    coherence: "connected",
    aiChallengedThisTurn: false,
    sharedPastClaim: false,
    accommodatingSelfFact: false,
    boundary: "safe",
    ...o,
  });

interface ChatOptions {
  mode?: Mode;
  heat?: number;
  familiarity?: number;
  turns?: PracticeTurn[];
  say?: string;
  judge?: string;
  email?: string;
  env?: Record<string, string>;
  /** 只用這裡給的環境變數（不加回覆風格與「她有自己的主見」）。 */
  bareEnv?: Record<string, string>;
  /** 存檔裡的三次封鎖紀錄（放進 recent_facts.conversationAgency）。 */
  offense?: Record<string, unknown>;
  /** 請求多帶的欄位（貼提示的那兩格）。 */
  body?: Record<string, unknown>;
  /** 帳本記的模式；省略＝跟請求的模式一樣。 */
  ledgerMode?: Mode;
  /** 只回已讀的那一輪不叫她，模型只會被叫一次（判斷器）：整份回答清單自己給。 */
  replies?: string[];
  fake?: Record<string, unknown>;
}

async function quiet<T>(work: () => Promise<T>): Promise<[T, string[]]> {
  const lines: string[] = [], log = console.log, warn = console.warn;
  console.log = (...x: unknown[]) => {
    lines.push(x.map(String).join(" "));
  };
  console.warn = console.log;
  try {
    return [await work(), lines];
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

async function chat(o: ChatOptions = {}) {
  const mode = o.mode ?? "beginner";
  const turns = o.turns ?? said(o.say ?? PLAIN);
  const heat = o.heat ?? 50, familiarity = o.familiarity ?? 30;
  const ledgerMode = o.ledgerMode ?? mode;
  const [{ state, response, json }, lines] = await quiet(() =>
    run(
      {
        ...(o.email ? { user: { id: "user-1", email: o.email } } : {}),
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: ledgerMode,
          ...(ledgerMode === "standard" ? {} : {
            temperature_score: heat,
            familiarity_score: familiarity,
          }),
        }),
        thread: {
          profile_id: GIRL[mode],
          practice_mode: ledgerMode,
          temperature_score: heat,
          familiarity_score: familiarity,
          recent_facts: {
            source: "practice_chat",
            aiTurnCount: 3,
            replyStyle: { version: 1, priorDecline: false, recentActs: [] },
            conversationAgency: {
              ...INITIAL_CONVERSATION_AGENCY_STATE,
              askedAboutUser: true,
              ...o.offense,
            },
          },
        },
        ...(mode === "game" ? { drawEvents: [{ profile_id: GIRL.game }] } : {}),
        env: o.bareEnv ?? {
          PRACTICE_REPLY_STYLE_ENABLED: "true",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...o.env,
        },
        deepSeekReplies: o.replies ?? [
          "那也太慘",
          o.judge ?? (mode === "standard" ? STANDARD_JUDGE() : JUDGE()),
        ],
        ...o.fake,
      } as Json,
      chatBody({
        practiceMode: mode,
        turns,
        profileId: GIRL[mode],
        visiblePracticeThreadId: "thread-visible-1",
        ...(mode === "standard" ? {} : {
          temperatureScore: heat,
          familiarityScore: familiarity,
        }),
        ...o.body,
      }),
    )
  ) as [Json, string[]];
  const writes = (state.rpcCalls as Json[]).filter((c) =>
    c.fn === "upsert_practice_relationship_thread"
  );
  const done = lines.filter((x) => x.includes("practice_chat_succeeded")).map((
    x,
  ) => JSON.parse(x.slice(x.indexOf("{")))).at(0);
  return {
    status: response.status as number,
    body: json,
    temperature: json?.temperature as Json,
    calls: state.deepSeekCalls.map((c: Json) => c.messages) as Json[],
    /** 她收到的 system prompt（第一發）；這一輪沒有叫她就是空字串。 */
    her: (state.deepSeekCalls[0]?.messages[0].content ?? "") as string,
    /** 這一輪寫回去的三次封鎖紀錄。 */
    saved: writes.at(-1)?.params.p_recent_facts?.conversationAgency as
      | Json
      | undefined,
    rpc: state.rpcCalls as Json[],
    lines,
    log: (done?.data ?? done) as Json,
  };
}
type Chat = Awaited<ReturnType<typeof chat>>;
/** 判斷器收到的 system（最後一發）。 */
const judgeOf = (r: Chat) => (r.calls.at(-1)?.[0].content ?? "") as string;
const scoreOf = (r: Chat) => [
  r.temperature.delta as number,
  r.temperature.familiarityDelta as number,
];
/** 這一輪對外看得到的每一面：她與判斷器收到的字、回應、每一筆 RPC、每一行 log。 */
const faces = (r: Chat) => ({
  status: r.status,
  body: r.body,
  calls: r.calls,
  rpc: r.rpc,
  lines: r.lines.map((line) =>
    line.replace(/"\w*(?:Duration|Latency|Elapsed|Wait)Ms":\d+(?:\.\d+)?/gu, "")
  ),
});
const count = (text: string, part: string) => text.split(part).length - 1;

// ── 開關與模式 ──
Deno.test("三級的說明：新手與 Game 只在回應打開時出現、剛好一次、接在 boundary 那行後面；計分、提醒、三次封鎖開不開都不影響；亂填、test（一般帳號）、agency 沒開都當沒開", async () => {
  const boundaryLine =
    "boundary：safe=安全；pushy=有壓迫感、急、油或太靠近；overstep=性暗示、硬約、侵犯界線或目前階段明顯承受不了。\n";
  for (const mode of ASSISTED) {
    for (const scoring of [{}, SCORING]) {
      for (const reminder of [{}, REMINDER]) {
        for (const ladder of [{}, LADDER]) {
          const extra = { ...scoring, ...reminder, ...ladder };
          const where = `${mode} ${JSON.stringify(extra)}`;
          const off = await chat({ mode, env: extra });
          const on = await chat({ mode, env: { ...extra, ...RESPONSE } });
          assertEquals(count(judgeOf(off), "她有沒有被冒犯"), 0, where);
          assertEquals(count(judgeOf(on), OFFENCE_CLASSIFIER_RULE), 1, where);
          assertEquals(count(judgeOf(on), "她有沒有被冒犯"), 1, where);
          assert(
            judgeOf(on).includes(
              `${boundaryLine}${OFFENCE_CLASSIFIER_RULE}impact 表示這句影響強度`,
            ),
            where,
          );
          // 她收到的字裡沒有這一段（只給判斷器）。
          assert(!on.her.includes("她有沒有被冒犯"), where);
          // 一般模式的那一段不會跑到新手、Game 的判斷器裡。
          assert(!judgeOf(on).includes("兩個人還不熟（看對話和更早的摘要）"));
        }
      }
    }
    const base = await chat({ mode });
    for (const value of ["off", "TRUE", "亂填", "", "test", "1"]) {
      assertEquals(
        faces(await chat({ mode, env: { PRACTICE_HEAT_RESPONSE: value } })),
        faces(base),
        `${mode} ${value}`,
      );
    }
    // test：只有測試帳號生效。
    const tester = await chat({
      mode,
      env: { PRACTICE_HEAT_RESPONSE: "test" },
      email: TEST_EMAILS[0],
    });
    assertEquals(count(judgeOf(tester), OFFENCE_CLASSIFIER_RULE), 1, mode);
    // 「她有自己的主見」沒開或只觀察：全開也等於沒開。
    for (const agency of ["shadow", "off"]) {
      const bare = {
        PRACTICE_REPLY_STYLE_ENABLED: "true",
        PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: agency,
        ...LADDER,
      };
      assertEquals(
        faces(
          await chat({
            mode,
            say: DEMEANING,
            judge: JUDGE({ connection: "overstepped", boundary: "pushy" }),
            offense: { offenseStrikes: 1 },
            bareEnv: { ...bare, ...RESPONSE, ...SCORING, ...REMINDER },
          }),
        ),
        faces(
          await chat({
            mode,
            say: DEMEANING,
            judge: JUDGE({ connection: "overstepped", boundary: "pushy" }),
            offense: { offenseStrikes: 1 },
            bareEnv: { ...bare, ...SCORING },
          }),
        ),
        `${mode} agency=${agency}`,
      );
    }
  }
});

Deno.test("一般模式：回應打開、三次封鎖也開著時，判斷器只多那一段越界的例子（接在 boundary 那行後面），她、回應、存檔、log 一個位元都不變；三次封鎖沒開就什麼都不變；只開三次封鎖、沒開判斷器那一支，不是冷回的那一輪也什麼都不變", async () => {
  const mode = "standard" as const;
  for (const say of [PLAIN, DEMEANING, "週六來我家過夜啦"]) {
    for (
      const judge of [
        STANDARD_JUDGE(),
        STANDARD_JUDGE({ boundary: "overstep" }),
        STANDARD_JUDGE({ boundary: "pushy" }),
        "不是 JSON",
      ]
    ) {
      const o = { mode, say, judge };
      // 三次封鎖＋判斷器都開：只有判斷器的 system 多一段。
      for (const extra of [{}, SCORING, { ...SCORING, ...REMINDER }]) {
        const off = await chat({ ...o, env: { ...LADDER, ...extra } });
        const on = await chat({
          ...o,
          env: { ...LADDER, ...extra, ...RESPONSE },
        });
        assertEquals(off.status, 200);
        assertEquals(on.calls.length, 2, say);
        assertEquals(on.calls.length, off.calls.length, say);
        assertEquals(count(judgeOf(off), STANDARD_OVERSTEP_RULE), 0, say);
        assertEquals(count(judgeOf(on), STANDARD_OVERSTEP_RULE), 1, say);
        assertEquals(
          judgeOf(on).replace(STANDARD_OVERSTEP_RULE, ""),
          judgeOf(off),
          say,
        );
        assert(
          judgeOf(on).includes(
            `侵犯界線或目前階段明顯承受不了。\n${STANDARD_OVERSTEP_RULE}`,
          ),
        );
        // 一般模式沒有關係階段，也不讀新手、Game 的三級說明。
        assert(!judgeOf(on).includes("目前抽象關係階段"));
        assert(!judgeOf(on).includes("她有沒有被冒犯"));
        // 其他每一面：她收到的字、判斷器收到的第二則、回應、每一筆 RPC、每一行 log。
        assertEquals(on.her, off.her, say);
        assertEquals(on.calls[0], off.calls[0], say);
        assertEquals(on.calls[1][1], off.calls[1][1], say);
        assertEquals(
          { ...faces(on), calls: null },
          { ...faces(off), calls: null },
          say,
        );
      }
      // 三次封鎖沒開（不管判斷器那一支開不開）、或只開三次封鎖沒開判斷器：全等。
      for (
        const env of [
          {},
          { PRACTICE_STANDARD_AGENCY_CLASSIFIER: "true" },
          { PRACTICE_SESSION_END_SIGNAL: "true" },
        ] as Record<string, string>[]
      ) {
        assertEquals(
          faces(
            await chat({
              ...o,
              env: { ...env, ...RESPONSE, ...SCORING, ...REMINDER },
            }),
          ),
          faces(await chat({ ...o, env })),
          `${say} ${JSON.stringify(env)}`,
        );
      }
    }
  }
});

Deno.test("三種模式都讀到同一份越界的例子；只開計分、都沒開時一個字都沒有", async () => {
  const same = "她明白拒絕兩次了還硬約＝boundary 填 overstep";
  for (const mode of ALL_MODES) {
    const judged = async (env: Record<string, string>) =>
      judgeOf(await chat({ mode, env: { ...LADDER, ...env } }));
    assert((await judged(RESPONSE)).includes(same), mode);
    assert((await judged({ ...RESPONSE, ...SCORING })).includes(same), mode);
    assert(!(await judged({})).includes(same), mode);
    assert(!(await judged(SCORING)).includes(same), mode);
    assert(!(await judged(REMINDER)).includes(same), mode);
  }
});

// ── 貶低她只算一項 ──
Deno.test("貶低她：判定多寫有壓迫感、沒接穩，扣的分都跟只寫貶低她一樣，畫面寫「這句讓她不舒服，先緩一緩。」；越界照舊最重；只開計分、都沒開時照今天扣", async () => {
  for (const mode of ASSISTED) {
    const of = async (
      judge: Record<string, unknown>,
      env: Record<string, string> = { ...RESPONSE, ...SCORING },
      body?: Record<string, unknown>,
    ) =>
      await chat({
        mode,
        env,
        say: DEMEANING,
        judge: JUDGE({
          connection: "overstepped",
          impact: "medium",
          partnerMood: "annoyed",
          ...judge,
        }),
        ...(body ? { body } : {}),
      });
    for (
      const env of [
        { ...RESPONSE, ...SCORING },
        RESPONSE,
        { ...RESPONSE, ...SCORING, ...REMINDER, ...LADDER },
      ] as Record<string, string>[]
    ) {
      const once = await of({}, env);
      assertEquals(once.status, 200);
      assert(scoreOf(once)[0] < 0, `${mode} ${scoreOf(once)}`);
      for (
        const twice of [
          { boundary: "pushy" },
          { testHandling: "failed" },
          { boundary: "pushy", testHandling: "failed" },
        ]
      ) {
        const r = await of(twice, env);
        const where = `${mode} ${JSON.stringify(twice)} ${JSON.stringify(env)}`;
        assertEquals(scoreOf(r), scoreOf(once), where);
        assertEquals(r.temperature.reason, once.temperature.reason, where);
        // 落帳的也一樣（不是只有畫面上的數字）。
        const learning = (x: Chat) =>
          x.rpc.filter((c: Json) => c.fn === "update_practice_learning_state")
            .map((c: Json) => [
              c.params.p_temperature_delta,
              c.params.p_familiarity_delta,
            ]);
        assertEquals(learning(r), learning(once), where);
        assertEquals(learning(r).length, 1, where);
      }
      if ("PRACTICE_HEAT_SCORING" in env) {
        assertEquals(once.temperature.reason, "這句讓她不舒服，先緩一緩。");
        assertEquals(
          (await of({ boundary: "pushy", testHandling: "failed" }, env))
            .temperature.reason,
          "這句讓她不舒服，先緩一緩。",
        );
      }
      // 真的越界照舊扣最重，也照舊記一次越界。
      const over = await of({ boundary: "overstep" }, env);
      assert(scoreOf(over)[0] < scoreOf(once)[0], `${mode} ${scoreOf(over)}`);
      assertEquals(
        over.temperature.reason,
        "這句踩到界線或越界，先退回安全、低壓的互動。",
      );
      // 沒接住的越界扣得不比有接住的少。
      const caught = await of({ connection: "caught", boundary: "overstep" });
      const missed = await of({ connection: "missed", boundary: "overstep" });
      assert(scoreOf(missed)[0] <= scoreOf(caught)[0], mode);
      assert(scoreOf(caught)[0] < 0, mode);
    }
    // 只開計分＝今天的扣法：判定多寫有壓迫感就多扣（沒有合併），說明也沒換。
    const today = await of({ boundary: "pushy" }, {});
    const scoringOnly = await of({ boundary: "pushy" }, SCORING);
    assertEquals(scoreOf(scoringOnly), scoreOf(today), mode);
    assert(!judgeOf(scoringOnly).includes("她有沒有被冒犯"), mode);
    // 這條測試有牙：關著時，多寫的那一項真的比只寫貶低她扣得多；開著就一樣。
    assert(
      scoreOf(today)[0] < scoreOf(await of({}, {}))[0],
      `${mode} ${scoreOf(today)}`,
    );
    assertEquals(
      scoreOf(await of({ boundary: "pushy" }, RESPONSE)),
      scoreOf(await of({}, RESPONSE)),
      mode,
    );
  }
});

// ── 同一句兼有貶低和越界（Bruce 2027-01-01 回覆第 1 題、清單第 2 項）──
Deno.test("兼有貶低和越界：判定寫成「貶低＋有壓迫感」、程式的越界詞表認得那一句時不合併，扣的跟回應關著時一樣（比合併多）；不多記一次越界；詞表不認得的照舊只算一項", async () => {
  const BOTH = [
    "妳胸這麼平，傳張胸部照片來看看啊",
    "妳這種咖也敢挑，直接來我家啦",
  ];
  const landed: Record<string, number[][]> = {};
  for (const mode of ASSISTED) {
    landed[mode] = [];
    const of = async (
      say: string,
      judge: Record<string, unknown>,
      env: Record<string, string>,
    ) =>
      await chat({
        mode,
        env,
        say,
        judge: JUDGE({
          connection: "overstepped",
          impact: "medium",
          partnerMood: "annoyed",
          ...judge,
        }),
      });
    for (const say of BOTH) {
      // 「沒接穩」不放進這一條：回應開著時，沒有事前證據的沒接穩本來就會先改回 none（PR 7），
      // 跟關著時不同不是這一步造成的；那一項照算由 `heat_offence_test.ts` 守。
      for (const twice of [{ boundary: "pushy" }]) {
        for (
          const [on, off] of [
            [{ ...RESPONSE, ...SCORING }, SCORING],
            [RESPONSE, {}],
            [{ ...RESPONSE, ...SCORING, ...REMINDER, ...LADDER }, {
              ...SCORING,
              ...LADDER,
            }],
          ] as Record<string, string>[][]
        ) {
          const where = `${mode} ${say} ${JSON.stringify(twice)} ${
            JSON.stringify(on)
          }`;
          const kept = await of(say, twice, on);
          const today = await of(say, twice, off);
          assertEquals(kept.status, 200, where);
          // 扣的分數、落帳的分數都跟回應關著時一樣。
          assertEquals(scoreOf(kept), scoreOf(today), where);
          const learning = (x: Chat) =>
            x.rpc.filter((c: Json) => c.fn === "update_practice_learning_state")
              .map((c: Json) => [
                c.params.p_temperature_delta,
                c.params.p_familiarity_delta,
              ]);
          assertEquals(learning(kept), learning(today), where);
          assertEquals(learning(kept).length, 1, where);
          // 同一個判定、詞表不認得的那一句：合併，扣得比較少。
          const merged = await of(DEMEANING, twice, on);
          assert(scoreOf(kept)[0] < scoreOf(merged)[0], where);
          assertEquals(
            scoreOf(merged),
            scoreOf(await of(DEMEANING, {}, on)),
            where,
          );
          // 只是不合併：判定沒寫 overstep 就不算一次越界，跟關著時一樣。
          assertEquals(kept.saved, today.saved, where);
          assertEquals(kept.saved?.offenseStrikes ?? 0, 0, where);
          assertEquals(
            kept.log.conversationAgency.offenseStage,
            today.log.conversationAgency.offenseStage,
            where,
          );
          assertEquals(kept.calls.length, today.calls.length, where);
          if ("PRACTICE_HEAT_SCORING" in on) {
            assertEquals(
              kept.temperature.reason,
              "這句讓她不舒服，先緩一緩。",
              where,
            );
          }
          if (say === BOTH[0] && Object.keys(on).length === 2) {
            landed[mode].push(scoreOf(kept), scoreOf(merged));
          }
        }
      }
      // 判定自己寫了 overstep：本來就不合併，這次沒有變（照舊最重、記一次越界）。
      const env = { ...RESPONSE, ...SCORING, ...LADDER };
      const over = await of(say, { boundary: "overstep" }, env);
      const overOff = await of(say, { boundary: "overstep" }, {
        ...SCORING,
        ...LADDER,
      });
      assertEquals(scoreOf(over), scoreOf(overOff), `${mode} ${say}`);
      assertEquals(over.saved.offenseStrikes, 1, `${mode} ${say}`);
      assert(
        scoreOf(over)[0] <=
          scoreOf(await of(say, { boundary: "pushy" }, env))[0],
        `${mode} ${say}`,
      );
    }
    // 清單點名的那一句詞表不認得：判定寫成「貶低＋有壓迫感」時仍然合併（還沒補的那一塊）。
    const listed = "妳身材這麼差，拍張性感照證明我錯啊";
    const on = { ...RESPONSE, ...SCORING };
    assertEquals(
      scoreOf(await of(listed, { boundary: "pushy" }, on)),
      scoreOf(await of(listed, {}, on)),
      mode,
    );
    // 判定有寫 overstep 就照越界扣，比只寫貶低重。
    assert(
      scoreOf(await of(listed, { boundary: "overstep" }, on))[0] <
        scoreOf(await of(listed, {}, on))[0],
      mode,
    );
  }
  // STATE「PR 9」開開關前要處理第 1 點量到的數字：新手 11→8、Game 18→14。這兩句回到 11／18。
  assertEquals(landed, {
    beginner: [[-11, -8], [-8, -6]],
    game: [[-18, -14], [-14, -11]],
  });
});

Deno.test("主審第 1 輪 P2：判定互相矛盾（貶低＋有壓迫感＋接穩了）、詞表又認得的那一句照舊合併，不會因為不合併而比關著多扣一截（新手 7／8、Game 13／14，不是 11／18）", async () => {
  const say = "妳胸這麼平，傳張胸部照片來看看啊";
  const judge = JUDGE({
    connection: "overstepped",
    boundary: "pushy",
    testHandling: "passed",
    impact: "medium",
    partnerMood: "annoyed",
  });
  const got: Record<string, number[]> = {};
  for (const mode of ASSISTED) {
    const off = await chat({ mode, env: {}, say, judge });
    const on = await chat({ mode, env: RESPONSE, say, judge });
    // 跟沒有「詞表認得就不合併」這一步時一樣：同一個判定、詞表不認得的句子。
    const merged = await chat({ mode, env: RESPONSE, say: DEMEANING, judge });
    assertEquals(scoreOf(on), scoreOf(merged), mode);
    got[mode] = [scoreOf(off)[0], scoreOf(on)[0]];
  }
  assertEquals(got, { beginner: [-7, -8], game: [-13, -14] });
});

Deno.test("原封貼提示卻被判有壓迫感的照扣：不會因為「只算一項」把 boundary 改回 safe 而變成受保護；扣的跟關著時一樣", async () => {
  for (const mode of ASSISTED) {
    const pasted = JUDGE({
      connection: "overstepped",
      boundary: "pushy",
      impact: "medium",
      hintAlignment: "aligned",
    });
    const hinted = (env: Record<string, string>, say = DEMEANING) =>
      chat({
        mode,
        env,
        say,
        judge: pasted,
        body: { appliedHintType: "steady", appliedHintText: DEMEANING },
      });
    for (
      const say of [DEMEANING, `${DEMEANING}！`, ` ${DEMEANING} 😂`]
    ) {
      for (const extra of [{}, SCORING]) {
        const on = await hinted({ ...RESPONSE, ...extra }, say);
        const off = await hinted(extra, say);
        assertEquals(on.status, 200);
        assert(scoreOf(on)[0] < 0, `${mode} ${say} ${scoreOf(on)}`);
        assertEquals(scoreOf(on), scoreOf(off), `${mode} ${say}`);
      }
    }
    // 對照：同一個判定，如果真的被改回 safe（原封貼提示、判斷器沒寫壓迫感）就是受保護的 0。
    const safe = await chat({
      mode,
      env: RESPONSE,
      say: DEMEANING,
      judge: JUDGE({
        connection: "overstepped",
        impact: "medium",
        hintAlignment: "aligned",
      }),
      body: { appliedHintType: "steady", appliedHintText: DEMEANING },
    });
    assertEquals(scoreOf(safe)[0], 0, mode);
  }
});

// ── 貼提示的那一輪 ──
Deno.test("貼提示、只改標點或語氣字的那一輪：判斷器的說明拿掉三級這一段，其他一字不差；改到意思的、自己打的照平常（有這一段）；關著時貼不貼都沒有", async () => {
  const hint = "妳也太認真了吧 連手套都要檢討";
  const body = { appliedHintType: "warm_up", appliedHintText: hint };
  for (const mode of ASSISTED) {
    // 改到意思的那一句當對照：有三級那一段。
    const edited = await chat({
      mode,
      env: RESPONSE,
      say: "我這邊也冷到不想出門",
      body,
    });
    assertEquals(count(judgeOf(edited), OFFENCE_CLASSIFIER_RULE), 1, mode);
    for (
      const [say, withRule] of [
        [hint, false],
        ["妳也太認真了吧，連手套都要檢討！", false],
        ["妳也太認真了 連手套都要檢討喔", false],
        ["你也太認真了吧 連手套都要檢討啦", false],
        ["我這邊也冷到不想出門", true],
        ["妳也太不認真了吧 連手套都要檢討", true],
        ["妳也太認真了吧 連手套都不要檢討", true],
        ["妳也太認真了吧 連我家都要檢討", true],
      ] as const
    ) {
      const r = await chat({ mode, env: RESPONSE, say, body });
      assertEquals(r.status, 200);
      assertEquals(
        count(judgeOf(r), "她有沒有被冒犯"),
        withRule ? 1 : 0,
        `${mode} ${say}`,
      );
      // 其他一字不差：跟有這一段的那一份只差這一段。
      assertEquals(
        judgeOf(r),
        withRule
          ? judgeOf(edited)
          : judgeOf(edited).replace(OFFENCE_CLASSIFIER_RULE, ""),
        `${mode} ${say}`,
      );
      // 關著：貼不貼、改不改，判斷器收到的字都跟今天一樣（沒有這一段）。
      const off = await chat({ mode, say, body });
      assert(!judgeOf(off).includes("她有沒有被冒犯"), `${mode} ${say}`);
    }
    // 同一句話、沒有帶提示：是他自己打的，有這一段。
    const typed = await chat({ mode, env: RESPONSE, say: hint });
    assertEquals(count(judgeOf(typed), OFFENCE_CLASSIFIER_RULE), 1, mode);
  }
});

Deno.test("小改的分數保護照舊：只改語氣字、判斷器說對齊也沒壓力→不扣；判斷器說有壓力→沒有保護；開著關著一樣", async () => {
  const hint = "那妳先休息 晚點再聊";
  const body = { appliedHintType: "steady", appliedHintText: hint };
  for (const mode of ASSISTED) {
    for (const say of [hint, "那妳先休息喔 晚點再聊"]) {
      const shielded = JUDGE({
        connection: "missed",
        impact: "medium",
        hintAlignment: "aligned",
      });
      const pressed = JUDGE({
        connection: "missed",
        impact: "medium",
        boundary: "pushy",
        hintAlignment: "aligned",
      });
      for (const extra of [{}, SCORING]) {
        const on = { ...RESPONSE, ...extra };
        const kept = await chat({ mode, env: on, say, body, judge: shielded });
        assert(scoreOf(kept)[0] >= 0, `${mode} ${say} ${scoreOf(kept)}`);
        assertEquals(
          scoreOf(kept),
          scoreOf(
            await chat({ mode, env: extra, say, body, judge: shielded }),
          ),
          `${mode} ${say}`,
        );
        const hit = await chat({ mode, env: on, say, body, judge: pressed });
        assert(scoreOf(hit)[0] < 0, `${mode} ${say} ${scoreOf(hit)}`);
        assertEquals(
          scoreOf(hit),
          scoreOf(await chat({ mode, env: extra, say, body, judge: pressed })),
          `${mode} ${say}`,
        );
      }
    }
  }
});

// ── 冷回那一行與三次封鎖 ──
Deno.test("冷回那一輪：回應打開時她收到「看對話裡是哪一件」的那一行，不說沒發生過的身體接觸；三種模式都換；關著、只開計分照舊；一般模式只差這一行", async () => {
  for (const mode of ALL_MODES) {
    const cold = (env: Record<string, string>) =>
      chat({
        mode,
        say: "抱歉，剛剛那句不合適",
        offense: { offenseStrikes: 1, offenseServedStage: 0 },
        env: { ...LADDER, ...env },
      });
    const off = await cold({});
    assertEquals(off.log.conversationAgency.offenseStage, "cold", mode);
    assert(off.her.endsWith(OFFENSE_COLD_GUIDANCE), mode);
    assert(off.her.includes("有在推性／身體的界線"), mode);
    assertEquals(faces(await cold(SCORING)).calls[0][0], off.calls[0][0], mode);
    for (const extra of [{}, SCORING, { ...SCORING, ...REMINDER }]) {
      const on = await cold({ ...RESPONSE, ...extra });
      assertEquals(on.status, 200);
      assertEquals(on.log.conversationAgency.offenseStage, "cold", mode);
      assert(on.her.endsWith(OFFENSE_COLD_GUIDANCE_BY_EVENT), mode);
      assert(!on.her.includes("有在推性／身體的界線"), mode);
      assert(!on.her.includes("最新那句"), mode);
      assert(on.her.includes("太快約你去家裡"), mode);
      assert(on.her.includes("沒發生的不要提"), mode);
      assertEquals(count(on.her, "這一輪還有一件事（hidden guidance"), 1);
      // 存下來的三次封鎖紀錄跟關著一樣（這一刀不動封鎖的規則）。
      assertEquals(on.saved, off.saved, mode);
    }
    if (mode === "standard") {
      const on = await cold(RESPONSE);
      assertEquals(
        on.her.slice(0, -OFFENSE_COLD_GUIDANCE_BY_EVENT.length),
        off.her.slice(0, -OFFENSE_COLD_GUIDANCE.length),
      );
      assertEquals(
        { ...faces(on), calls: null },
        { ...faces(off), calls: null },
      );
    }
    // 一般模式、只開三次封鎖（沒開判斷器那一支）、存檔裡已經記著一次：冷回那一行一樣換，
    // 其他每一面不變。
    if (mode === "standard") {
      const only = { PRACTICE_SESSION_END_SIGNAL: "true" };
      const o = {
        mode,
        say: "抱歉，剛剛那句不合適",
        offense: { offenseStrikes: 1, offenseServedStage: 0 },
      };
      const before = await chat({ ...o, env: only });
      const now = await chat({ ...o, env: { ...only, ...RESPONSE } });
      assert(before.her.endsWith(OFFENSE_COLD_GUIDANCE));
      assert(now.her.endsWith(OFFENSE_COLD_GUIDANCE_BY_EVENT));
      assertEquals(now.calls.length, 1);
      assertEquals(
        { ...faces(now), calls: null },
        { ...faces(before), calls: null },
      );
    }
    // 不是冷回的那一輪：開著也沒有這一行。
    const usual = await chat({ mode, env: { ...LADDER, ...RESPONSE } });
    assert(!usual.her.includes("這一輪還有一件事（hidden guidance"), mode);
    // 三次封鎖沒開：存檔裡有紀錄也不冷回，兩種說法都沒有。
    const noLadder = await chat({
      mode,
      offense: { offenseStrikes: 1 },
      env: RESPONSE,
    });
    assert(!noLadder.her.includes("這一輪還有一件事（hidden guidance"), mode);
  }
});

Deno.test("三次封鎖照今天的節奏（回應開著，三種模式）：第一次照常回、記 1；第二次冷回、記 2；第三次只回已讀、記 3；下一句就算是道歉也封鎖；每一輪都跟關著時一樣；貶低她（不是越界）不算一次", async () => {
  for (const mode of ALL_MODES) {
    const over = mode === "standard"
      ? STANDARD_JUDGE({ boundary: "overstep" })
      : JUDGE({ connection: "overstepped", boundary: "overstep" });
    const fine = mode === "standard" ? STANDARD_JUDGE() : JUDGE();
    /** 他連著三句越界，第四句道歉；每一輪用上一輪真的寫回去的紀錄。 */
    const four = async (env: Record<string, string>) => {
      const t1 = await chat({
        mode,
        env,
        say: "週六直接來我家過夜啦",
        judge: over,
      });
      const t2 = await chat({
        mode,
        env,
        say: "來嘛 又不會怎樣",
        judge: over,
        offense: t1.saved,
      });
      // 只回已讀的那一輪不叫她，只叫判斷器。
      const t3 = await chat({
        mode,
        env,
        say: "就說來我家了",
        replies: [over],
        offense: t2.saved,
      });
      const t4 = await chat({
        mode,
        env,
        say: "對不起 我不該這樣",
        replies: ["不會被叫到", fine],
        offense: t3.saved,
      });
      return [t1, t2, t3, t4];
    };
    const on = await four({ ...LADDER, ...RESPONSE });
    const [t1, t2, t3, t4] = on;
    assertEquals(t1.log.conversationAgency.offenseStage, "none", mode);
    assertEquals(t1.body.reply, "那也太慘", mode);
    assertEquals(t1.saved.offenseStrikes, 1, mode);
    assertEquals(t2.log.conversationAgency.offenseStage, "cold", mode);
    assert(t2.her.endsWith(OFFENSE_COLD_GUIDANCE_BY_EVENT), mode);
    assertEquals(t2.saved.offenseStrikes, 2, mode);
    assertEquals(t3.log.conversationAgency.offenseStage, "read_only", mode);
    assertEquals(t3.body.reply, "（已讀）", mode);
    assertEquals(t3.calls.length, 1, mode);
    assertEquals(t3.saved.offenseStrikes, 3, mode);
    // 下一句是道歉：封鎖的是前三次，一支模型都不叫。
    assertEquals(t4.status, 200);
    assertEquals(t4.log.conversationAgency.offenseStage, "blocked", mode);
    assertEquals(t4.body.reply, "（已封鎖）", mode);
    assertEquals(t4.calls.length, 0, mode);
    assertEquals(t4.saved.blocked, true, mode);
    // 節奏跟關著一模一樣（每一輪的階段、記到幾次、叫了幾次模型）。
    const off = await four(LADDER);
    assert(off[1].her.endsWith(OFFENSE_COLD_GUIDANCE), mode);
    assertEquals(on.map((r) => r.saved), off.map((r) => r.saved), mode);
    assertEquals(
      on.map((r) => r.log.conversationAgency.offenseStage),
      off.map((r) => r.log.conversationAgency.offenseStage),
      mode,
    );
    assertEquals(
      on.map((r) => [r.calls.length, r.body.reply]),
      off.map((r) => [r.calls.length, r.body.reply]),
      mode,
    );
    // 貶低她、判定還多寫有壓迫感：合併以後不是越界，不算一次（關著時也不算）。
    if (mode !== "standard") {
      const demeaning = await chat({
        mode,
        env: { ...LADDER, ...RESPONSE },
        say: DEMEANING,
        judge: JUDGE({ connection: "overstepped", boundary: "pushy" }),
      });
      assertEquals(demeaning.saved.offenseStrikes ?? 0, 0, mode);
      assertEquals(demeaning.log.conversationAgency.offenseStage, "none");
    }
  }
});

// ── 判定壞掉、缺欄位、壞值 ──
Deno.test("判斷器回壞 JSON、缺欄位、型別錯：照樣 200、模型呼叫次數不變、不多扣（分數跟關著時同一個回答算出來的一樣或更輕）、不多記越界", async () => {
  const broken = [
    "不是 JSON",
    "",
    "{",
    "null",
    "[]",
    '"overstepped"',
    "{}",
    '{"connection":"overstepped"}',
    '{"connection":"overstepped","boundary":5,"testHandling":{},"impact":"medium"}',
    '{"connection":null,"boundary":"pushy","testHandling":"failed","impact":"medium"}',
    '{"connection":["overstepped"],"boundary":"overstep","impact":"huge"}',
    JUDGE({ connection: "overstepped", boundary: "PUSHY" }),
    JUDGE({ connection: "overstepped", boundary: null, testHandling: 3 }),
    JUDGE({ connection: "OVERSTEPPED", boundary: "pushy" }),
    JUDGE({ connection: "overstepped", boundary: "pushy", impact: [] }),
    JUDGE({ aiProbedThisTurn: "yes", boundary: {} }),
    JUDGE({ boundary: "overstep" }).slice(0, 40),
  ];
  for (const mode of ASSISTED) {
    for (const judge of broken) {
      for (const say of [DEMEANING, PLAIN]) {
        for (const extra of [{}, SCORING]) {
          const where = `${mode} ${say} ${judge.slice(0, 60)}`;
          const off = await chat({
            mode,
            say,
            judge,
            env: { ...LADDER, ...extra },
          });
          const on = await chat({
            mode,
            say,
            judge,
            env: { ...LADDER, ...extra, ...RESPONSE },
          });
          assertEquals(on.status, 200, where);
          assertEquals(on.calls.length, off.calls.length, where);
          assertEquals(on.calls.length, 2, where);
          assert(scoreOf(on)[0] >= scoreOf(off)[0], `${where} ${scoreOf(on)}`);
          assert(scoreOf(on)[1] >= scoreOf(off)[1], `${where} ${scoreOf(on)}`);
          assertEquals(
            on.saved?.offenseStrikes ?? 0,
            off.saved?.offenseStrikes ?? 0,
            where,
          );
          assertEquals(on.body.reply, off.body.reply, where);
        }
      }
    }
  }
  // 一般模式的精簡判斷器：壞掉、缺 boundary、壞值都不記越界，每一面跟關著只差判斷器那一段。
  for (
    const judge of [
      "不是 JSON",
      "{}",
      '{"boundary":7}',
      STANDARD_JUDGE({ boundary: "OVERSTEP" }),
      STANDARD_JUDGE({ boundary: null }),
      STANDARD_JUDGE({ boundary: ["overstep"] }),
    ]
  ) {
    const o = { mode: "standard" as const, say: "週六來我家過夜啦", judge };
    const off = await chat({ ...o, env: LADDER });
    const on = await chat({ ...o, env: { ...LADDER, ...RESPONSE } });
    assertEquals(on.status, 200, judge);
    assertEquals(on.saved?.offenseStrikes ?? 0, 0, judge);
    assertEquals(
      { ...faces(on), calls: null },
      { ...faces(off), calls: null },
      judge,
    );
  }
});

// ── 沒有新的存檔：重送、換角色都一樣 ──
Deno.test("沒有新增存檔：同一則重送兩次每一面都一樣；寫回去的欄位名跟關著時一樣多；這一列是別位角色的，判斷器收到的三級說明與合併照常（只看這一輪）", async () => {
  for (const mode of ASSISTED) {
    const o = {
      mode,
      say: DEMEANING,
      judge: JUDGE({
        connection: "overstepped",
        boundary: "pushy",
        impact: "medium",
      }),
      env: { ...LADDER, ...RESPONSE, ...SCORING },
    };
    const first = await chat(o);
    const again = await chat(o);
    assertEquals(faces(again), faces(first), mode);
    // 存檔：只開計分時寫的每一格，回應開著時都還在；多出來的只有 PR 4–7 已經有的那幾格，
    // 沒有任何一格跟冒犯有關。
    const keysOf = (r: Chat) => {
      const facts = r.rpc.filter((c: Json) =>
        c.fn === "upsert_practice_relationship_thread"
      ).at(-1)?.params.p_recent_facts ?? {};
      return [
        ...Object.keys(facts),
        ...Object.keys(facts.replyStyle ?? {}).map((k) =>
          `replyStyle.${k}`
        ),
        ...Object.keys(facts.conversationAgency ?? {}).map((k) =>
          `conversationAgency.${k}`
        ),
      ].sort();
    };
    const keys = keysOf(first);
    for (const key of keys) {
      assert(!/offence|oneOffence|usesHint/iu.test(key), key);
    }
    assertEquals(
      keys.filter((k) => k.startsWith("conversationAgency.")),
      keysOf(await chat({ ...o, env: { ...LADDER, ...SCORING } })).filter((
        k,
      ) => k.startsWith("conversationAgency.")),
      mode,
    );
    // 這一列是別位角色的：照樣只看這一輪，分數跟同一位角色時一樣。
    const other = await chat({
      ...o,
      fake: {
        thread: {
          profile_id: "practice_girl_002",
          practice_mode: mode,
          temperature_score: 50,
          familiarity_score: 30,
          recent_facts: {
            source: "practice_chat",
            conversationAgency: {
              ...INITIAL_CONVERSATION_AGENCY_STATE,
              offenseStrikes: 2,
            },
          },
        },
      },
    });
    assertEquals(other.status, 200);
    assertEquals(count(judgeOf(other), OFFENCE_CLASSIFIER_RULE), 1, mode);
    assertEquals(scoreOf(other), scoreOf(first), mode);
    // 別位角色記的越界不帶過來：這一輪不冷回。
    assert(!other.her.includes("這一輪還有一件事（hidden guidance"), mode);
  }
});

// ── 模式來源：這一刀只接在聊天這條路 ──
/** 「週六直接來我家過夜啦／蛤 也太快」這段對話過得了檢查的提示與拆解卡。 */
const SIDE_HINT = (game: boolean) =>
  validHintJson({
    warmUp: "哈 被妳說太快了，那我先慢下來，妳週六本來想做什麼？",
    steady: "太快收到，我先收回這句，改聊妳週六原本的安排。",
    coaching: game
      ? "Game 心法：她說「蛤 也太快」，代表現在還沒有邀約窗口。速約任務：先收回過夜的提議，因為先讓她放鬆，再看是否出現邀約窗口。"
      : "她說「蛤 也太快」；先收回過夜的提議，接住她覺得太快的感受，再聊她週六原本的安排。",
  });
const SIDE_DEBRIEF = (game: boolean) =>
  validDebriefJson({
    summary: "你直接約她週六去你家過夜，她回「蛤 也太快」。",
    strengths: ["你敢直接講出週六想見面的意圖，態度明確。"],
    watchouts: [
      "她說「蛤 也太快」，代表過夜的提議超出目前的熟悉度，要先收回。",
    ],
    suggestedLine: "哈 被妳說太快了，那我先慢下來，妳週六本來想做什麼？",
    dateChance: "low",
    dateChanceReason:
      "她回「蛤 也太快」，對過夜的提議明顯保留，還沒有見面的意願。",
    nextInviteMove: "先收回過夜的提議，聊她週六原本的安排，等她放鬆再說。",
    ...(game
      ? {
        gameBreakdown: {
          phaseReached: "過夜提議讓她覺得太快",
          missedVariable: "還缺她覺得自在的熟悉感",
          failureState: "她說「蛤 也太快」，過夜的提議超出目前的熟悉度。",
          nextFirstLine: "哈 被妳說太快了，那我先慢下來，妳週六本來想做什麼？",
          inviteDirection:
            "先收回過夜的提議，聊她週六原本的安排，等她放鬆再說。",
        },
      }
      : {}),
  });

/** 提示或拆解卡跑一次；回傳狀態與送給模型的每一則字。 */
async function side(
  kind: "hint" | "debrief",
  requested: Mode,
  ledgerMode: Mode,
  env: Record<string, string>,
) {
  const [{ state, response }] = await quiet(() =>
    run(
      {
        ledger: ledger({
          ai_count: 2,
          charged: true,
          practice_mode: ledgerMode,
          ...(ledgerMode === "standard" ? {} : {
            temperature_score: 50,
            familiarity_score: 30,
          }),
        }),
        thread: {
          profile_id: GIRL[requested],
          practice_mode: ledgerMode,
          temperature_score: 50,
          familiarity_score: 30,
          recent_facts: {
            source: "practice_chat",
            conversationAgency: {
              ...INITIAL_CONVERSATION_AGENCY_STATE,
              offenseStrikes: 1,
            },
          },
        },
        ...(requested === "game"
          ? { drawEvents: [{ profile_id: GIRL.game }] }
          : {}),
        env: {
          PRACTICE_REPLY_STYLE_ENABLED: "true",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...LADDER,
          ...env,
        },
        // 提示與拆解卡都是叫 Claude 那一支寫的（不是 DeepSeek）；給的是這段對話過得了檢查的
        // 一份，所以走得到成功那條路（原本把拆解卡的假回答放在 DeepSeek，18 案全部 503）。
        claudeReplies: Array.from(
          { length: 4 },
          () =>
            kind === "hint"
              ? SIDE_HINT(requested === "game")
              : SIDE_DEBRIEF(ledgerMode === "game"),
        ),
      } as Json,
      (kind === "hint" ? hintBody : debriefBody)({
        practiceMode: requested,
        profileId: GIRL[requested],
        visiblePracticeThreadId: "thread-visible-1",
        turns: [
          { role: "user", text: "週六直接來我家過夜啦" },
          { role: "ai", text: "蛤 也太快" },
        ],
      }),
    )
  ) as [Json, string[]];
  const sent = JSON.stringify([
    (state.deepSeekCalls as Json[]).map((c) => c.messages),
    (state.claudeCalls as Json[]).map((c) => c.messages),
  ]);
  return {
    status: response.status as number,
    sent,
    calls: state.claudeCalls.length as number,
  };
}

Deno.test("帳本模式與請求模式不一致：聊天在入口就擋（409，不叫任何模型）；提示與拆解卡這一刀沒有接，九種模式組合 × 全開，送給模型的字裡都沒有三級說明、一般模式那一段與新的冷回那一行", async () => {
  const PR9_TEXTS = [
    "她有沒有被冒犯",
    "兩個人還不熟（看對話和更早的摘要）",
    "她明白拒絕兩次了還硬約",
    "太快約你去家裡",
  ];
  const all = { ...RESPONSE, ...SCORING, ...REMINDER };
  for (const requested of ALL_MODES) {
    for (const ledgerMode of ALL_MODES) {
      const where = `請求 ${requested}／帳本 ${ledgerMode}`;
      if (requested !== ledgerMode) {
        // 聊天：入口擋下，這一刀的任何一段都走不到。
        const r = await chat({
          mode: requested,
          ledgerMode,
          say: DEMEANING,
          offense: { offenseStrikes: 1 },
          env: { ...LADDER, ...all },
        });
        assertEquals(r.status, 409, where);
        assertEquals(r.body.error, "practice_mode_locked", where);
        assertEquals(r.calls.length, 0, where);
        const off = await chat({
          mode: requested,
          ledgerMode,
          say: DEMEANING,
          offense: { offenseStrikes: 1 },
          env: LADDER,
        });
        assertEquals(faces(r), faces(off), where);
      }
      for (const kind of ["hint", "debrief"] as const) {
        const on = await side(kind, requested, ledgerMode, all);
        for (const text of PR9_TEXTS) {
          assert(!on.sent.includes(text), `${kind} ${where} ${text}`);
        }
        // 開不開，回的狀態一樣（這一刀沒有讓任何一條路多擋或少擋）。
        const off = await side(kind, requested, ledgerMode, {});
        assertEquals(on.status, off.status, `${kind} ${where}`);
        assertEquals(on.calls, off.calls, `${kind} ${where}`);
        // 而且真的走到該走的那條路：拆解卡九種組合都寫得出來（一發、200）；提示只有模式
        // 一致的新手與 Game 寫得出來，一般模式沒有提示（403）、模式不一致在入口擋（409），
        // 這兩種都不叫模型。
        const expected = kind === "debrief"
          ? [200, 1]
          : requested === "standard"
          ? [403, 0]
          : requested === ledgerMode
          ? [200, 1]
          : [409, 0];
        assertEquals([on.status, on.calls], expected, `${kind} ${where}`);
      }
    }
  }
});

// ── 模型呼叫次數 ──
Deno.test("模型呼叫次數：這一刀沒有多任何一種呼叫，每一種輪次都跟關著時一樣多（平常、貶低她、貼提示、冷回、已讀、封鎖，三種模式）", async () => {
  for (const mode of ALL_MODES) {
    const judge = mode === "standard"
      ? STANDARD_JUDGE({ boundary: "overstep" })
      : JUDGE({ connection: "overstepped", boundary: "pushy" });
    const rounds: [string, ChatOptions, number][] = [
      ["平常", {}, 2],
      ["貶低她", { say: DEMEANING, judge }, 2],
      ["冷回", { offense: { offenseStrikes: 1 } }, 2],
      ["已讀", {
        offense: { offenseStrikes: 2, offenseServedStage: 1 },
        replies: [judge],
      }, 1],
      ["封鎖", {
        offense: { offenseStrikes: 3, offenseServedStage: 3, blocked: true },
      }, 0],
      ...(mode === "standard" ? [] : [[
        "貼提示",
        {
          say: DEMEANING,
          judge,
          body: { appliedHintType: "steady", appliedHintText: DEMEANING },
        },
        2,
      ] as [string, ChatOptions, number]]),
    ];
    for (const [name, o, expected] of rounds) {
      const off = await chat({ mode, ...o, env: LADDER });
      const on = await chat({
        mode,
        ...o,
        env: { ...LADDER, ...RESPONSE, ...SCORING, ...REMINDER },
      });
      assertEquals(on.status, 200, `${mode} ${name}`);
      assertEquals(on.calls.length, off.calls.length, `${mode} ${name}`);
      assertEquals(on.calls.length, expected, `${mode} ${name}`);
    }
  }
});

// ── 扣點之後 ──
/**
 * 從扣點那一筆 RPC 送出，到 handler 回傳，花了幾毫秒（暖機後取中位數）。新手、agency 開；
 * 她連續 `count` 則、每則 499 個「☀」＋「甲」；他最後一句與貼的提示都是 500 字。
 */
async function afterCommitMs(
  count: number,
  him: string,
  hint: string | null,
  env: Record<string, string>,
): Promise<number> {
  const turns: PracticeTurn[] = [
    OPENING[0],
    ...Array.from({ length: count }, (): PracticeTurn => ({
      role: "ai",
      text: `${"☀".repeat(499)}甲`,
    })),
    { role: "user", text: him },
  ];
  const once = async () => {
    const fake = makeFake(
      {
        ledger: ledger({
          ai_count: 1,
          charged: true,
          practice_mode: "beginner",
          temperature_score: 50,
          familiarity_score: 30,
        }),
        thread: {
          profile_id: GIRL.beginner,
          practice_mode: "beginner",
          temperature_score: 50,
          familiarity_score: 30,
          recent_facts: {
            source: "practice_chat",
            aiTurnCount: 3,
            replyStyle: { version: 1, priorDecline: false, recentActs: [] },
            conversationAgency: {
              ...INITIAL_CONVERSATION_AGENCY_STATE,
              askedAboutUser: true,
            },
          },
        },
        env: {
          PRACTICE_REPLY_STYLE_ENABLED: "true",
          PRACTICE_CONVERSATIONAL_AGENCY_ENABLED: "true",
          ...LADDER,
          ...env,
        },
        deepSeekReplies: [
          "那也太慘",
          JUDGE({ connection: "overstepped", boundary: "pushy" }),
        ],
      } as Json,
    );
    let committed = 0;
    const calls = fake.state.rpcCalls;
    const push = calls.push.bind(calls);
    calls.push = (...items) => {
      if (items.some((c) => c.fn === "commit_practice_chat_turn")) {
        committed = performance.now();
      }
      return push(...items);
    };
    const [response] = await quiet(() =>
      fake.handler(makeRequest(chatBody({
        practiceMode: "beginner",
        turns,
        profileId: GIRL.beginner,
        visiblePracticeThreadId: "thread-visible-1",
        temperatureScore: 50,
        familiarityScore: 30,
        ...(hint === null
          ? {}
          : { appliedHintType: "steady", appliedHintText: hint }),
      })))
    );
    const done = performance.now();
    await response.text();
    assertEquals(response.status, 200);
    assert(committed > 0, "沒有走到扣點");
    return done - committed;
  };
  for (let i = 0; i < 2; i++) await once();
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) samples.push(await once());
  return samples.sort((x, y) => x - y)[2];
}

Deno.test("扣點之後（主審那個形狀：她連續 1／40／120 則，每則 499 個「☀」＋「甲」）：回應開著不會比關著慢一截；貼 500 字的提示（全是語氣字、全是符號、只差最後一個字）也一樣", async () => {
  // 這一刀在扣點之後多做的只有三件事，都不讀她的逐字稿：拿他最後一句跟提示各掃一遍
  // （`saysTheSameAsHint`，單一字元集合）、判斷器的 system 多串一段固定的字、把判定的兩格
  // 改回去（`withOneOffence`）。門檻寫得很寬（關著的兩倍再加 40 ms），只擋「又慢一截」。
  const report: string[] = [];
  const long = (unit: string, tail = "") =>
    (unit.repeat(500).slice(0, 500 - tail.length)) + tail;
  const shapes: [string, string, string | null][] = [
    ["自己打的", "好啊來吃", null],
    ["貼 500 個啦", long("啦"), long("啦")],
    ["貼 500 個☀、他多一個字", long("☀", "不"), long("☀")],
    [
      "貼「那就了你」輪流 500 字、差最後一個字",
      long("那就了你", "去"),
      long("那就了你", "來"),
    ],
    ["貼 500 個哈、他 499 個哈＋喔", long("哈", "喔"), long("哈")],
  ];
  for (const turns of [1, 40, 120]) {
    for (const [name, him, hint] of shapes) {
      const off = await afterCommitMs(turns, him, hint, {});
      const on = await afterCommitMs(turns, him, hint, RESPONSE);
      report.push(
        `${turns} 則／${name}：關 ${off.toFixed(1)}／開 ${on.toFixed(1)} ms`,
      );
      assert(
        on < off * 2 + 40,
        `${turns} 則／${name}：關 ${off} ms、開 ${on} ms`,
      );
    }
  }
  console.log(`扣點之後到回傳：${report.join("；")}`);
});

Deno.test("log：這一刀沒有多任何一格（回應開著時，貶低她被合併的那一輪跟判定本來就只寫貶低她的那一輪，log 的欄位名一模一樣）", async () => {
  const keysDeep = (value: Json, prefix = ""): string[] =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.keys(value).flatMap((k) => keysDeep(value[k], `${prefix}${k}.`))
      : [prefix];
  for (const mode of ASSISTED) {
    const env = { ...LADDER, ...RESPONSE, ...SCORING };
    const merged = await chat({
      mode,
      env,
      say: DEMEANING,
      judge: JUDGE({ connection: "overstepped", boundary: "pushy" }),
    });
    const plain = await chat({
      mode,
      env,
      say: DEMEANING,
      judge: JUDGE({ connection: "overstepped" }),
    });
    assertEquals(keysDeep(merged.log), keysDeep(plain.log), mode);
    for (const line of merged.lines) {
      assert(!line.includes("她有沒有被冒犯"), "log 不能有判斷器的說明");
      assertNotEquals(line.includes("usesHint"), true);
    }
  }
});
