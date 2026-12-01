// 回覆卡第三階段（#127）的四個開關都沒開時，送給模型的請求跟這一版的 base（main eb5b78d，這條分支跟 main 的合併基準）一模一樣——
// 用雜湊鎖住（Codex 主審第 1 輪 P2）。phase3_flags_handler_test.ts 比的是「沒設」對「off、test、打錯」，兩邊都是這一版的程式；
// 這一支比的是這一版對改動之前的 base：有人重構共用的排卡或提示詞、讓兩邊一起變了，那支照樣會過，這支會先失敗。
//
// 開關組合是線上 2026-12-01 唯讀查到的那一組（Eric 在 #127 的審查留言）：兩段式、關係訊號、口吻與斷句、短版稱讚、帶張力改寫法、改字、
// 甜話短回、不記帳不承諾、寫卡瘦身、走向、去尷尬、問句額度、不自動排種子、寫卡除雷、只帶用得到的段落、上一輪、對象記憶都開；
// 走向的說明、寫卡思考量與這一版的四個都沒設。另外鎖兩段式關（線上其他開關照開）。
//
// 對照值怎麼來的：把這支測試檔原樣放進 eb5b78d 的原始快照（git archive）同一個位置，設 PHASE3_LOCK_PRINT=1 跑前兩條鎖，印出來的值
// 貼在下面。那一版沒有這四個開關，所以對照值不受這支檔案怎麼設開關影響。不連網，模型是假的；雜湊算的是照送出順序的整串模型請求
//（讀局面、對象記憶、寫卡、說明的完整 body：模型、max_tokens、thinking、effort、系統提示詞、使用者訊息、schema），裡面沒有時間或
// 隨機的東西。對話全部新寫（合成），讀局面的標記是手填的；對象記憶那一步假模型照讀局面回，記憶解析不了、照常跳過，請求照樣算進去。
//
// 之後如果是刻意要改「這四個開關都沒開時」送給模型的字（例如改線上的提示詞、把某個開關變成預設），這支會失敗：確認是刻意的之後，
// 在新的程式上設 PHASE3_LOCK_PRINT=1 重印、把下面的值換掉，並把常數名稱與這段說明改成新的對照 commit。
//
// 寫卡的 streaming_fallback.ts 一載入就存下 fetch：轉接器要放第一個 import，入口模組也要在 env 裝好之後才動態載入。
import "../test_fetch_dispatcher.ts";
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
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

/// 照抄 phase2_main_lock_test.ts 的 16 個情境（涵蓋她約他、她回得冷（有沒有反問）、她問店在哪、交往中撒嬌、她心情差、她虧他、她誇他又開心分享、
/// 聊開了（會排種子；她有沒有問他）、她傳自拍又討看法、她堅持去指定的店，以及不出卡或只出一張的決定（婉拒、敷衍、明確拒絕、自傷）），
/// 另加她問他想找什麼（B28）。這一版四個開關各自會動到的局面都在裡面：她虧他以外的綠燈帶張力、她問店在哪（開窗、B13）、交往中撒嬌、B28。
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
  // 第三階段多的：她問他在這裡想找什麼（標到 B28，寫卡提示詞第二批會動到的那一條）。
  {
    id: "她問他想找什麼",
    messages: [
      he("你的貓看起來好兇"),
      she("牠只是臉臭"),
      she("話說你在這裡是想找什麼樣的人"),
    ],
    read: {
      herMove: "認真問",
      matchedEntries: ["B28"],
      worthyBallCount: 2,
      worthyLines: [worthy(2, "問他"), worthy(1, "其他")],
    },
  },
];

/// 這一版的四個開關。
const NEW_FLAGS = [
  "ANALYZE_GUIDE_V3_JOKE_GATE",
  "ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT",
  "ANALYZE_GUIDE_V3_SWEET_TWO",
  "ANALYZE_GUIDE_V3_WRITER_TIDY2",
];

/// eb5b78d 當時就有的開關：每一組都把全部的 key 明確設好或清掉，外面的環境帶不進來。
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
  "ASK_BUDGET",
  "NO_AUTO_SEED",
  "WRITER_TIDY",
  "WRITER_SCOPED",
  "WRITER_EFFORT",
];
const flagSet = (on: readonly string[]) => ({
  ANALYZE_GUIDE_V3: "on",
  ...Object.fromEntries(
    OLD_FLAGS.map((
      name,
    ) => [`ANALYZE_GUIDE_V3_${name}`, on.includes(name) ? "on" : undefined]),
  ),
});
/// 線上 2026-12-01 的組合：走向的說明、寫卡思考量沒開，其他都開。
const LIVE_NOW = flagSet(
  OLD_FLAGS.filter((name) =>
    name !== "DIRECTIONS_NOTE" && name !== "WRITER_EFFORT"
  ),
);
/// 同一組，只有兩段式關。
const LIVE_NOW_TWO_STAGE_OFF = flagSet(
  OLD_FLAGS.filter((name) =>
    name !== "DIRECTIONS_NOTE" && name !== "WRITER_EFFORT" &&
    name !== "TWO_STAGE"
  ),
);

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

/// base eb5b78d 的原始快照，線上 2026-12-01 的組合，每個情境送給模型的請求。
const BASE_EB5B78D_LIVE_NOW: Record<string, string> = {
  "她約他": "f5505fbd015b7bfdc00978678d1d554069789b78166371acdc2572fdf7c4d304",
  "她冷冷回":
    "ed1f88f69549a68395c339e02be4b6bf110f0d9c22f23f72b58070ff4d0de765",
  "她冷冷回又反問":
    "0330a0cce42164ceb0e86f0298371997c085179ef596ad96b8762ad20bd75b95",
  "她問店在哪":
    "eabedcd2cf6021adec37949c07ac2046ab5ee3f2aa5186d432921ce44da3a1a5",
  "交往中她撒嬌":
    "55207e6b2bd328543e6a7bc7129f368114350d2482793d0ff64bd5c3d3de6c6e",
  "她心情差":
    "76f042cb4e43003a29109d6da4018e1b8c3ff0d80e6da76f7dd13b88dc7af136",
  "她虧他": "2bda624b6be3771753abd02696d96b180b7698e1e2eb34d2e01e0201c970b23c",
  "她誇他又開心分享":
    "c2f5b8b55b368d5a40abb4df881669c22de76de4b3e3e694a38671105614040a",
  "聊開了的日常":
    "369a4dbead968df91fbfed3a291be2d0b82920ec3cd0ee3046050f36094d8c78",
  "聊開了她問他意見":
    "036d751f38f21e1e90566fc78a8ece845e38e79199d2302593545b00e56315cf",
  "她傳自拍又討看法":
    "bfbc2807cabe418fdd2ae41e9ab921d8966324daaadf60ed5e5f030b1c1551d8",
  "她堅持去指定的店":
    "a079e2a1d0df7a88adb301567c8279491da3e32276dc7aafe58163a4b38a4883",
  "她婉拒": "55e250a754fd2c48709b16fa9a6cabe41217192c3cf94b88a600d7158bc0322a",
  "她連續敷衍":
    "fa0eca12420c47aac4a076566275d96cf06918c38ace567a1f5a903440821c16",
  "她明確拒絕":
    "7ea92f65617d0437cafeae7364be3dfe53cfda67895981813122044751b2cf6d",
  "自傷訊號":
    "0a638d6a88a7593ed8f018644c75ca7f390b7dc22a2e6ed81f32a8dbae316695",
  "她問他想找什麼":
    "90d30d150fc0db3f005b075bee2f30199fc1831dcd832e4f380b535c8f2925df",
};
/// base eb5b78d 的原始快照，同一組只有兩段式關：17 個情境合成一個值。
const BASE_EB5B78D_TWO_STAGE_OFF = "524282178e8cb69684953fde07eeb653";

const PRINT = Deno.env.get("PHASE3_LOCK_PRINT") === "1";

Deno.test("鎖 1：線上 2026-12-01 的組合、這一版四個開關都沒設——17 個情境送給模型的請求跟 base eb5b78d 一模一樣", async () => {
  const actual = await digests(LIVE_NOW);
  if (PRINT) console.log(`LIVE_NOW=${JSON.stringify(actual)}`);
  assertEquals(actual, BASE_EB5B78D_LIVE_NOW);
});

Deno.test("鎖 2：同一組只有兩段式關、這一版四個開關全開（這時沒有作用）——跟 base eb5b78d 一模一樣", async () => {
  const off = await combined(await digests(LIVE_NOW_TWO_STAGE_OFF));
  if (PRINT) console.log(`TWO_STAGE_OFF=${off}`);
  assertEquals(off, BASE_EB5B78D_TWO_STAGE_OFF);
  assertEquals(
    await combined(await digests(LIVE_NOW_TWO_STAGE_OFF, allSetTo("on"))),
    BASE_EB5B78D_TWO_STAGE_OFF,
  );
});

Deno.test("鎖 3：線上的組合、四個開關設成 off、test（不是測試帳號）、打錯（true）——照樣跟 base eb5b78d 一模一樣", async () => {
  for (const value of ["off", "test", "true"]) {
    assertEquals(
      await digests(LIVE_NOW, allSetTo(value)),
      BASE_EB5B78D_LIVE_NOW,
      value,
    );
  }
});

Deno.test("鎖不是空比：四個開關各自單獨開，都有情境的請求跟 base 不同——她說想去不算約動到每一個情境的讀局面；另外三個動到它們管的局面，不出卡的（敷衍、明確拒絕、自傷）照舊相同", async () => {
  const changed = async (flag: string) => {
    const on = await digests(LIVE_NOW, { ...UNSET, [flag]: "on" });
    return CASES.map((c) => c.id).filter((id) =>
      on[id] !== BASE_EB5B78D_LIVE_NOW[id]
    );
  };
  const noCards = ["她連續敷衍", "她明確拒絕", "自傷訊號"];
  assertEquals(
    await changed("ANALYZE_GUIDE_V3_OPEN_WINDOW_STRICT"),
    CASES.map((c) => c.id),
  );
  for (
    const [flag, expected] of [
      ["ANALYZE_GUIDE_V3_JOKE_GATE", "聊開了的日常"],
      ["ANALYZE_GUIDE_V3_SWEET_TWO", "交往中她撒嬌"],
      ["ANALYZE_GUIDE_V3_WRITER_TIDY2", "她問他想找什麼"],
    ] as const
  ) {
    const ids = await changed(flag);
    assert(ids.includes(expected), `${flag}：${JSON.stringify(ids)}`);
    for (const id of noCards) assert(!ids.includes(id), `${flag}／${id}`);
  }
});
