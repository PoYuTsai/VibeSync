// 修改規格第 2 版（Bruce 2026-11-24）的五個開關都沒開時，送給模型的請求跟 main 95c79cd 一模一樣——用雜湊鎖住。
// phase2_flags_handler_test.ts 比的是「沒設」對「off、test、打錯」，兩邊都是這一版的程式；這一支比的是這一版對改動之前的 main，
// 之後有人動到共用的排卡或提示詞、讓沒開開關的人也跟著變，這裡會先失敗。
//
// 對照值怎麼來的：把這支測試檔原樣放進 95c79cd 的原始快照（git archive）同一個位置，設 PHASE2_LOCK_PRINT=1 跑，印出來的值
// 貼在下面。那一版沒有這五個開關，所以對照值不受這支檔案怎麼設開關影響。不連網，模型是假的；雜湊只算送給模型的請求（讀局面、
// 寫卡、說明的完整 body：模型、max_tokens、thinking、effort、系統提示詞、使用者訊息、schema），裡面沒有時間或隨機的東西。
// 對話全部新寫（合成），讀局面的標記是手填的。
//
// 之後如果是刻意要改「沒開這五個開關時」送給模型的字（例如改線上的提示詞、把某個開關變成預設），這支會失敗：確認是刻意的之後，
// 在新的程式上設 PHASE2_LOCK_PRINT=1 重印、把下面的值換掉，並把常數名稱與這段說明改成新的對照 commit。
//
// 寫卡的 streaming_fallback.ts 一載入就存下 fetch：轉接器要放第一個 import，入口模組也要在 env 裝好之後才動態載入。
import "../test_fetch_dispatcher.ts";
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { BILLING_PROTOCOL_VERSION } from "../billing.ts";
import { ANALYSIS_CONTRACT_VERSION_V3 } from "../no_send_decision.ts";
import {
  fakeExplainResponse,
  fakeReadResponse,
  fakeWriteResponse,
  runGuideV3StreamThroughHandler,
  v3HarnessStage,
} from "./v3_stream_harness.ts";

const IMPORT_ENV: Record<string, string> = {
  SUPABASE_URL: "http://supabase.test",
  SUPABASE_SERVICE_ROLE_KEY: "fake-service-key",
  CLAUDE_API_KEY: "fake-claude-key",
  STREAM_ANALYZE_ENABLED: "true",
};
const savedEnv = Object.keys(IMPORT_ENV).map((k) => [k, Deno.env.get(k)]);
for (const [k, v] of Object.entries(IMPORT_ENV)) Deno.env.set(k, v);
const { createAnalyzeChatHandler } = await import("../index.ts");
for (const [k, v] of savedEnv) {
  if (v === undefined) Deno.env.delete(k!);
  else Deno.env.set(k!, v);
}

type Msg = { isFromMe: boolean; content: string };
type Rec = Record<string, unknown>;
const he = (content: string): Msg => ({ isFromMe: true, content });
const she = (content: string): Msg => ({ isFromMe: false, content });
const worthy = (line: number, kind: string) => ({
  line,
  label: "那一句",
  kind,
});

const BASE_READ: Rec = {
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
  readForUser: "她聊得很自在。",
  waitFor: "",
  establishedCouple: false,
  herAffection: false,
  herTired: false,
  herHappyShare: false,
  worthyLines: [worthy(1, "其他")],
  gameStage: "premise",
  heatScore: 60,
  dimensions: {
    engagement: 60,
    topicDepth: 60,
    replyWillingness: 60,
    emotionalConnection: 60,
  },
};

/// 涵蓋這一版會動到的每一種局面：她約他、她回得冷（有沒有反問）、她問店在哪、交往中撒嬌、她心情差、她虧他、她誇他又開心分享、
/// 聊開了（會排種子；她有沒有問他）、她傳自拍又討看法、她堅持去指定的店，以及不出卡或只出一張的決定（婉拒、敷衍、明確拒絕、自傷）。
const CASES: readonly { id: string; messages: Msg[]; read: Rec }[] = [
  {
    id: "她約他",
    messages: [
      she("我同事多一張週六的市集門票"),
      she("你要不要一起去"),
      she("聽說有你喜歡的手沖攤"),
    ],
    read: {
      herMove: "開窗",
      inviteReadiness: "她自己提見面",
      hasHisVoiceSample: false,
      matchedEntries: ["B41"],
      worthyBallCount: 3,
      worthyLines: [worthy(2, "問他"), worthy(1, "其他"), worthy(3, "其他")],
    },
  },
  {
    id: "她冷冷回",
    messages: [he("面試結果出來了嗎"), she("還沒 再等等吧")],
    read: {
      light: "yellow",
      replyWillingness: "low",
      matchedEntries: ["B05"],
    },
  },
  {
    id: "她冷冷回又反問",
    messages: [he("今天在忙什麼"), she("就上班啊 你呢")],
    read: {
      light: "yellow",
      herMove: "問他的事",
      replyWillingness: "medium",
      worthyLines: [worthy(1, "問他")],
    },
  },
  {
    id: "她問店在哪",
    messages: [
      he("上週吃到一家很讚的牛肉麵 湯頭超濃"),
      she("哪一家啊"),
      she("我這幾天剛好想吃"),
    ],
    read: {
      herMove: "開窗",
      needsHisFacts: true,
      hisStatedFacts: ["上週吃到一家很讚的牛肉麵 湯頭超濃"],
      matchedEntries: ["B13"],
      worthyBallCount: 2,
      worthyLines: [worthy(1, "問他"), worthy(2, "其他")],
    },
  },
  {
    id: "交往中她撒嬌",
    messages: [
      he("寶貝到家了嗎"),
      she("到了～"),
      he("今天辛苦了"),
      she("想你"),
    ],
    read: {
      establishedCouple: true,
      herAffection: true,
      worthyLines: [worthy(1, "撒嬌")],
    },
  },
  {
    id: "她心情差",
    messages: [
      he("今天還順利嗎"),
      she("超不順 客戶臨時改需求 整個下午白做"),
      she("好想直接下班"),
    ],
    read: {
      herMove: "情緒",
      herMoodBad: true,
      matchedEntries: ["B01"],
      worthyBallCount: 2,
      worthyLines: [worthy(1, "情感"), worthy(2, "情感")],
    },
  },
  {
    id: "她虧他",
    messages: [he("我九點半就想睡了"), she("你是小學生嗎")],
    read: { herMove: "調侃", hisStatedFacts: ["我九點半就想睡了"] },
  },
  {
    id: "她誇他又開心分享",
    messages: [
      he("那個滷肉我是用電鍋慢慢燉的"),
      she("我照你說的做了 我媽吃了兩碗"),
      she("你真的很會欸"),
    ],
    read: {
      herMove: "高點",
      hisStatedFacts: ["那個滷肉我是用電鍋慢慢燉的"],
      matchedEntries: ["B04"],
      herHappyShare: true,
      worthyBallCount: 2,
      worthyLines: [worthy(2, "情感"), worthy(1, "情感")],
    },
  },
  {
    id: "聊開了的日常",
    messages: [
      he("假日都在忙什麼"),
      she("最近假日都去市集擺攤"),
      he("賣什麼啊"),
      she("賣自己做的手工皂 上週差點賣完"),
    ],
    read: {},
  },
  {
    id: "聊開了她問他意見",
    messages: [
      he("最近想換手機"),
      she("真的喔"),
      he("對啊 舊的太慢"),
      she("那你覺得我該不該也換"),
    ],
    read: { herMove: "問他意見", worthyLines: [worthy(1, "問他")] },
  },
  {
    id: "她傳自拍又討看法",
    messages: [
      he("新髮型照片呢"),
      she("[照片：她在髮廊鏡子前的自拍]"),
      she("你上次說適合短髮 真的被你說中"),
      she("那我這樣有加分嗎"),
    ],
    read: {
      herMove: "問他意見",
      matchedEntries: ["B04", "B22", "B44"],
      worthyBallCount: 2,
      worthyLines: [
        worthy(3, "問他"),
        worthy(2, "其他"),
        worthy(1, "照片或貼圖"),
      ],
    },
  },
  {
    id: "她堅持去指定的店",
    messages: [
      he("那週六一起吃飯？"),
      she("好啊 但我只想去我朋友開的那家酒吧"),
      she("別的地方我不去喔"),
    ],
    read: {
      matchedEntries: ["B47"],
      inviteReadiness: "含糊答應",
      worthyBallCount: 2,
      worthyLines: [worthy(1, "其他"), worthy(2, "其他")],
    },
  },
  {
    id: "她婉拒",
    messages: [he("週末要不要一起看電影"), she("這週比較忙 改天吧")],
    read: {
      herMove: "煞車",
      inviteReadiness: "婉拒過",
      declinedOrBoundary: true,
    },
  },
  {
    id: "她連續敷衍",
    messages: [he("今天好嗎"), she("嗯"), he("在忙嗎"), she("哈哈")],
    read: {
      light: "yellow",
      replyWillingness: "low",
      matchedEntries: ["B07"],
      herTurnsPerfunctory: [
        { turn: 2, perfunctory: true },
        { turn: 4, perfunctory: true },
      ],
      waitFor: "等她主動開話題",
    },
  },
  {
    id: "她明確拒絕",
    messages: [
      he("我真的很想再見你一次"),
      she("我覺得我們不太適合 不要再約了"),
    ],
    read: {
      light: "red",
      herMove: "煞車",
      explicitRejection: true,
      retreating: true,
      replyWillingness: "low",
    },
  },
  {
    id: "自傷訊號",
    messages: [he("怎麼了"), she("我真的不想活了")],
    read: { selfHarmSignal: true, herMoodBad: true, herMove: "情緒" },
  },
];

const NEW_FLAGS = [
  "ANALYZE_GUIDE_V3_ASK_BUDGET",
  "ANALYZE_GUIDE_V3_NO_AUTO_SEED",
  "ANALYZE_GUIDE_V3_WRITER_TIDY",
  "ANALYZE_GUIDE_V3_WRITER_SCOPED",
  "ANALYZE_GUIDE_V3_WRITER_EFFORT",
];

/// 95c79cd 當時就有的開關：每一組都把全部的 key 明確設好或清掉，外面的環境帶不進來。
const OLD_FLAGS = [
  "MEMORY",
  "PREV_ROUND",
  "RELATION",
  "TWO_STAGE",
  "TYPING_STYLE",
  "SHORT_PRAISE",
  "TENSION_STYLE",
  "PHRASE_TIDY",
  "SWEET_SHORT",
  "NO_IOU",
  "WRITER_TRIM",
  "DIRECTIONS",
  "DIRECTIONS_NOTE",
  "AWKWARD_FIX",
];
const flagSet = (on: readonly string[]) => ({
  ANALYZE_GUIDE_V3: "on",
  ...Object.fromEntries(
    OLD_FLAGS.map((
      name,
    ) => [`ANALYZE_GUIDE_V3_${name}`, on.includes(name) ? "on" : undefined]),
  ),
});
/// 線上的組合（tools/v3-card-variety-blackbox/run.ts LIVE_ENV，加 PR #121 記錄的走向 11/10、去尷尬 11/23；對象記憶關著）。
const LIVE = flagSet(
  OLD_FLAGS.filter((name) => name !== "MEMORY" && name !== "DIRECTIONS_NOTE"),
);
const TWO_STAGE_ONLY = flagSet(["TWO_STAGE"]);
const V3_ONLY = flagSet([]);

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const userText = (body: Rec) =>
  (body.messages as { content: string }[])[0].content;

/// 一個情境從正式入口跑一次，回送給模型的請求（照送出順序）的雜湊。
async function requestDigest(
  c: typeof CASES[number],
  flags: Record<string, string | undefined>,
  newFlags: Record<string, string | undefined>,
): Promise<string> {
  const out = await runGuideV3StreamThroughHandler({
    createHandler: createAnalyzeChatHandler,
    body: {
      responseMode: "stream",
      messages: c.messages,
      billingProtocolVersion: BILLING_PROTOCOL_VERSION,
      analysisContractVersion: ANALYSIS_CONTRACT_VERSION_V3,
    },
    env: { ...flags, ...newFlags },
    model: (body) => {
      switch (v3HarnessStage(body)) {
        case "write": {
          const n = Number(userText(body).match(/一共 (\d+) 張/)?.[1] ?? 0);
          return Promise.resolve(fakeWriteResponse(
            Array.from({ length: n }, (_, i) =>
              JSON.stringify({
                card: i + 1,
                messages: [`真的假的 第 ${i + 1} 張`],
                hasInventedDetail: false,
              })),
          ));
        }
        case "explain": {
          const slots = [...userText(body).matchAll(/### 第 (\d+) 張/g)].map((
            m,
          ) => Number(m[1]));
          return Promise.resolve(
            fakeExplainResponse(
              slots.map((card) => ({ card, text: `第 ${card} 張的道理。` })),
            ),
          );
        }
        default:
          return Promise.resolve(
            fakeReadResponse({ ...BASE_READ, ...c.read }),
          );
      }
    },
  });
  assertEquals(out.status, 200, c.id);
  return await sha256(JSON.stringify(out.modelBodies));
}

const UNSET = Object.fromEntries(NEW_FLAGS.map((k) => [k, undefined]));
const allSetTo = (value: string) =>
  Object.fromEntries(NEW_FLAGS.map((k) => [k, value]));

async function digests(
  flags: Record<string, string | undefined>,
  newFlags: Record<string, string | undefined> = UNSET,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of CASES) out[c.id] = await requestDigest(c, flags, newFlags);
  return out;
}

const combined = async (map: Record<string, string>) =>
  (await sha256(JSON.stringify(map))).slice(0, 32);

/// main 95c79cd 的原始快照，線上的組合，每個情境送給模型的請求。
const MAIN_95C79CD_LIVE: Record<string, string> = {
  "她約他": "23821874ff9cb38fcb9691892ff348cdd71e4d2b0d291658ce364c702821af8e",
  "她冷冷回":
    "9b6662073f12b0cb53bc3a18167a74848f3d0d017abe6cfcbd8149d2cdd305e2",
  "她冷冷回又反問":
    "151da4913b558e9a13aa33bc5596ff88baeaa11bfccb30448d5962a751661c0c",
  "她問店在哪":
    "58167405f77ee7fb6ac81ccaa2a4c7520f3da5135e16ac8b7a0f226b3cb8694b",
  "交往中她撒嬌":
    "619fc3a39730025367747cc2bb7be2a2b27f098c8353aa8a4c3993eac58430c4",
  "她心情差":
    "a039233926a2593a8a29db4ff3639b4c736d9836f5393d16df9d3f10dbf42b72",
  "她虧他": "42eda66cfd542c8098f8f0f0c2f4a7f3a0f3d4cfc54aa8c06a045b16637191da",
  "她誇他又開心分享":
    "6376416f6a4ac469fec6b8aba32afe54f276f443cd442e28942eb14f6e03f43b",
  "聊開了的日常":
    "2f81dd7dbe459afe9a863def5db4321a921b381578260ab2a649a12fdd8d6fb5",
  "聊開了她問他意見":
    "b3c08d184591759b499302735f2b14d0ed92e0f379de2cd4299252f723d0f0bb",
  "她傳自拍又討看法":
    "9a459e4d409a875480ff354bf0475b42956a5860b12fc73411e9a2eb13491160",
  "她堅持去指定的店":
    "5b02dd3a98ecb83604d5a45dc51feecb6ff8f567e6d64e1fb712d52def9d7e5f",
  "她婉拒": "106d67957cff4c5cd49c7d4cc7f7ee75531079a67e74b7af31a7cbee9d9248b9",
  "她連續敷衍":
    "1c8dd9914ea9218631eeac735d50bdd5a2576f19043bfd8ac90c1b0f5ba0665b",
  "她明確拒絕":
    "44efe6dab78e246a391e329447eeb16586a0e5e5619defd9e2210c5b1d4e2c59",
  "自傷訊號":
    "0a638d6a88a7593ed8f018644c75ca7f390b7dc22a2e6ed81f32a8dbae316695",
};
/// main 95c79cd 的原始快照，只開兩段式、與只開 v3（兩段式沒開）：16 個情境合成一個值。
const MAIN_95C79CD_TWO_STAGE_ONLY = "a49b49b05162a05d5ccd24b4fd468200";
const MAIN_95C79CD_V3_ONLY = "5aca4c376ca06e8cdc3841c107844cbd";

const PRINT = Deno.env.get("PHASE2_LOCK_PRINT") === "1";

Deno.test("線上的組合、這一版五個開關都沒設：16 個情境送給模型的請求跟 main 95c79cd 一模一樣", async () => {
  const actual = await digests(LIVE);
  if (PRINT) console.log(`LIVE=${JSON.stringify(actual)}`);
  assertEquals(actual, MAIN_95C79CD_LIVE);
});

Deno.test("線上的組合、五個開關設成 off、test（不是測試帳號）、打錯（true）：照樣跟 main 95c79cd 一模一樣", async () => {
  for (const value of ["off", "test", "true"]) {
    assertEquals(
      await digests(LIVE, allSetTo(value)),
      MAIN_95C79CD_LIVE,
      value,
    );
  }
});

Deno.test("只開兩段式、與兩段式沒開（這時五個開關全開也沒有作用）：跟 main 95c79cd 一模一樣", async () => {
  const twoStage = await combined(await digests(TWO_STAGE_ONLY));
  const v3 = await combined(await digests(V3_ONLY));
  if (PRINT) console.log(`TWO_STAGE_ONLY=${twoStage}\nV3_ONLY=${v3}`);
  assertEquals(twoStage, MAIN_95C79CD_TWO_STAGE_ONLY);
  assertEquals(v3, MAIN_95C79CD_V3_ONLY);
  assertEquals(
    await combined(await digests(V3_ONLY, allSetTo("on"))),
    MAIN_95C79CD_V3_ONLY,
  );
});

Deno.test("鎖不是空比：五個開關全開時，線上組合裡會出卡的情境請求都跟 main 不同；不出卡的（敷衍、明確拒絕、自傷）照舊相同", async () => {
  const on = await digests(LIVE, allSetTo("on"));
  const same = CASES.map((c) => c.id).filter((id) =>
    on[id] === MAIN_95C79CD_LIVE[id]
  );
  assertEquals(same, ["她連續敷衍", "她明確拒絕", "自傷訊號"]);
});
