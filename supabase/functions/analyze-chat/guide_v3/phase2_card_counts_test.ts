// 修改規格第 2 版（Bruce 2026-11-24）會動到排卡的兩個開關——問句額度（ANALYZE_GUIDE_V3_ASK_BUDGET，刀 1）與聊開了不自動排種子
//（ANALYZE_GUIDE_V3_NO_AUTO_SEED，刀 4）——四種組合各出幾張，固定在這一支（Codex 主審第 1 輪 P2）。已經裁決的規則：
// - 單開一個最多比現在少一張（Bruce 2026-11-24：可以少一張，不硬補）。
// - 兩個一起開最多比現在少兩張（Eric 2026-11-25：可以）。單開都沒少、一起開才少一張的也有：少了「問下去」又少了種子那一格，合起來
//   走向才不夠分。
// - 怎麼開都不少於 3 張；線上本來就不到 3 張的（她心情差 2 張）照舊。開了也不會變多。
// 排卡的程式不在這裡改。之後有人動排卡規則、這裡的張數跟著變，就是上面的裁決要重新看一次。對話全部新寫。
// 從正式入口走的在 phase2_flags_handler_test.ts。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { planTurn } from "./plan.ts";
import { HER_MOVES, type ReadTags, type TwoStageTags } from "./read_tags.ts";
import type { CardSpec } from "./rules.ts";
import { NO_SAFETY_HITS } from "./safety.ts";
import { toTurns } from "./turns.ts";

type Kind = TwoStageTags["worthyLines"][number]["kind"];

function tags(overrides: Partial<ReadTags> = {}): ReadTags {
  return {
    light: "green",
    herMove: "生活",
    herMoodBad: false,
    drunkOrLateNight: false,
    inviteReadiness: "沒機會",
    cancelHasAlternative: false,
    retreating: false,
    declinedOrBoundary: false,
    explicitRejection: false,
    blocked: false,
    risk: false,
    selfHarmSignal: false,
    minorSignal: false,
    needsHisFacts: false,
    identityQuestion: false,
    hisStatedFacts: [],
    hasHisVoiceSample: true,
    replyWillingness: "high",
    worthyBallCount: 1,
    herTurnsPerfunctory: [],
    matchedEntries: [],
    readForUser: "",
    waitFor: "",
    ...overrides,
  } as ReadTags;
}

const HER_LATEST = ["習慣了", "下午還有課", "你呢", "我想去海邊走走"];
/// 兩邊各講過兩輪（聊開了），她最新這一輪傳了 n 則。
const turnsOf = (n: number) =>
  toTurns([
    { isFromMe: true, content: "今天起得來嗎" },
    { isFromMe: false, content: "起得來啊 六點就去游泳了" },
    { isFromMe: true, content: "六點也太早" },
    ...HER_LATEST.slice(0, n).map((content) => ({ isFromMe: false, content })),
  ]);

/// 她這一輪值得接的句子：kinds 的第一個是她最想聽他回的那句（落在她最後那一則）。
const worthyOf = (kinds: readonly Kind[]): TwoStageTags["worthyLines"] =>
  kinds.map((kind, i) => ({ line: kinds.length - i, label: "那一句", kind }));

const stageOf = (
  kinds: readonly Kind[],
  overrides: Partial<TwoStageTags> = {},
): TwoStageTags => ({
  establishedCouple: false,
  herAffection: false,
  herHappyShare: false,
  worthyLines: worthyOf(kinds),
  ...overrides,
});

/// 線上會動到排卡的開關（走向、去尷尬、甜話短回、不記帳）都開。
const LIVE = {
  directions: true,
  awkwardFix: true,
  sweetShort: true,
  noIou: true,
};
/// 不自動排種子一律跟寫卡除雷一起給：正式流程（stream_flow.ts）寫卡除雷沒生效時不會給 noAutoSeed。
const SEED = { noAutoSeed: true, writerTidy: true };
const ASK = { askBudget: true };
const COMBOS = [{}, ASK, SEED, { ...ASK, ...SEED }] as const;

/// 四種組合的排卡，順序：都沒開、只開問句額度、只開不自動排種子、兩個都開。
function plans(
  kinds: readonly Kind[],
  read: Partial<ReadTags> = {},
  stage: Partial<TwoStageTags> = {},
): (readonly CardSpec[])[] {
  const turns = turnsOf(kinds.length);
  const t = tags({ worthyBallCount: kinds.length, ...read });
  return COMBOS.map((combo) =>
    planTurn(turns, t, NO_SAFETY_HITS, undefined, stageOf(kinds, stage), {
      ...LIVE,
      ...combo,
    }).specs
  );
}

const shape = (specs: readonly CardSpec[]) =>
  specs.map((s) =>
    `${s.push ? `推進(${s.push})` : s.task}:${s.direction ?? "-"}`
  );
const counts = (all: readonly (readonly CardSpec[])[]) =>
  all.map((specs) => specs.length).join("／");

Deno.test("四種組合的排卡：聊開了、綠燈、標到 B05、她直接問他、三則都值得接——現在 5 張，只開問句額度或只開不自動排種子各 4 張，兩個都開 3 張", () => {
  const all = plans(["問他", "其他", "其他"], { matchedEntries: ["B05"] });
  assertEquals(all.map(shape), [
    ["推進(種子):-", "接住:-", "帶張力:-", "接住:問下去", "接住:接另一則"],
    ["推進(種子):-", "接住:-", "帶張力:-", "接住:接另一則"],
    ["接住:-", "帶張力:-", "接住:問下去", "接住:接另一則"],
    ["接住:-", "帶張力:-", "接住:接另一則"],
  ]);
});

Deno.test("四種組合的排卡：單開都不少、一起開才少一張——聊開了、綠燈、標到 B05、回覆意願不高，她只講了一件事", () => {
  const all = plans(["其他"], {
    matchedEntries: ["B05"],
    replyWillingness: "medium",
  });
  assertEquals(all.map(shape), [
    ["推進(種子):-", "接住:-", "帶張力:-", "接住:問下去"],
    ["推進(種子):-", "接住:-", "帶張力:-", "接住:停在這"],
    ["接住:-", "帶張力:-", "接住:問下去", "接住:停在這"],
    ["接住:-", "帶張力:-", "接住:停在這"],
  ]);
});

Deno.test("四種組合的張數：線上的開關組合下只有這 12 種，每一種釘一個局面", () => {
  const rows: [string, Parameters<typeof plans>][] = [
    // 現在／只開問句額度／只開不自動排種子／兩個都開。
    ["2／2／2／2", [["情感"], { herMove: "情緒", herMoodBad: true }]],
    ["3／3／3／3", [["問他"], { matchedEntries: ["B43"] }]],
    ["4／3／3／3", [["問他"], { matchedEntries: ["B05"] }]],
    ["4／3／4／3", [["問他"], { herMove: "開窗", matchedEntries: ["B05"] }]],
    ["4／4／3／3", [["問他"]]],
    ["4／4／4／3", [["其他"], {
      matchedEntries: ["B05"],
      replyWillingness: "medium",
    }]],
    ["4／4／4／4", [["其他"]]],
    ["5／4／4／3", [["問他", "其他", "其他"], { matchedEntries: ["B05"] }]],
    ["5／4／5／4", [["其他", "其他"], { matchedEntries: ["B05"] }]],
    ["5／5／4／4", [["問他", "其他", "其他"]]],
    ["5／5／5／4", [["其他", "其他", "其他"], {
      matchedEntries: ["B05"],
      replyWillingness: "medium",
    }]],
    ["5／5／5／5", [["其他", "其他"]]],
  ];
  for (const [expected, args] of rows) {
    assertEquals(counts(plans(...args)), expected, JSON.stringify(args));
  }
  assertEquals(new Set(rows.map(([expected]) => expected)).size, 12);
});

Deno.test("四種組合的張數：各種局面掃一遍——單開最多少一張、一起開最多少兩張，不少於 3 張（本來就不到 3 張的照舊），不會變多；張數的型態就是上面那 12 種", () => {
  const seen = new Set<string>();
  let scenarios = 0;
  for (const light of ["green", "yellow", "red"] as const) {
    for (const herMove of HER_MOVES) {
      for (
        const inviteReadiness of ["沒機會", "含糊答應", "她自己提見面"] as const
      ) {
        for (const replyWillingness of ["high", "medium"] as const) {
          for (
            const matchedEntries of [[], ["B05"], ["B07"], ["B43"], [
              "B05",
              "B43",
            ]]
          ) {
            for (
              const [kinds, stage, mood] of [
                [["其他"], {}, false],
                [["問他"], {}, false],
                [["其他", "其他"], {}, false],
                [["問他", "其他", "其他"], {}, false],
                [["其他", "其他", "其他"], {}, false],
                [["情感", "其他", "問他", "其他"], {}, false],
                [["情感", "其他"], { herHappyShare: true }, false],
                [["撒嬌"], {
                  establishedCouple: true,
                  herAffection: true,
                }, false],
                [["情感"], {}, true],
              ] as [Kind[], Partial<TwoStageTags>, boolean][]
            ) {
              scenarios++;
              const read: Partial<ReadTags> = {
                light,
                herMove,
                inviteReadiness,
                replyWillingness,
                matchedEntries,
                herMoodBad: mood,
              };
              const all = plans(kinds, read, stage);
              const label = JSON.stringify({ read, kinds, stage });
              const [now, ask, seed, both] = all.map((specs) => specs.length);
              for (
                const [on, allowed] of [[ask, 1], [seed, 1], [both, 2]] as const
              ) {
                assert(on <= now, `變多：${label}`);
                assert(now - on <= allowed, `少太多：${label}`);
                assert(on >= Math.min(3, now), `低於下限：${label}`);
              }
              // 兩個有開不自動排種子的組合都沒有種子。
              for (const specs of [all[2], all[3]]) {
                assert(specs.every((s) => s.push !== "種子"), label);
              }
              seen.add(counts(all));
            }
          }
        }
      }
    }
  }
  assertEquals(scenarios, 3 * HER_MOVES.length * 3 * 2 * 5 * 9);
  assertEquals([...seen].sort(), [
    "2／2／2／2",
    "3／3／3／3",
    "4／3／3／3",
    "4／3／4／3",
    "4／4／3／3",
    "4／4／4／3",
    "4／4／4／4",
    "5／4／4／3",
    "5／4／5／4",
    "5／5／4／4",
    "5／5／5／4",
    "5／5／5／5",
  ]);
});
