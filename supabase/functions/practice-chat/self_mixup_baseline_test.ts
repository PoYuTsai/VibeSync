// PRACTICE_SELF_CONSISTENCY 第 3 刀（分數、心情、評分器、拆解卡、提示）對照**基準樹**
// `64763eb19`（第 2 刀收尾）的逐位元組等價：
//
//   A. 開關沒生效（沒設／off／亂填／`test` 一般帳號／agency 沒設或只觀察）——就算逐字稿是
//      「她賴掉自己的話」的形狀；
//   B. 開關生效、但這一輪沒觸發（平常聊天、重寫成功、他引用她的話、判斷器各種結果）；
//   C. 開關生效、逐字稿是觸發的形狀，但這一列是別位角色的（換過角色，一律不觸發）。
//
// 三組的每一案，送給模型的每一則 messages（聊天、評分器、提示、拆解卡）、Response、
// RPC 的順序與參數、telemetry，都跟基準樹同樣設定下逐位元組相同。對照組是基準樹同樣的
// 開關，不是新版關掉開關（第 2 刀主審最終輪的教訓）。
//
// 這個檔只 import 測試替身（`handler_test_fake.ts`，與基準逐位元組相同），所以可以原樣
// 複製到基準樹上跑。golden 的印法：
//
//   scratch=$(mktemp -d)
//   git archive 64763eb19 supabase | tar -x -C "$scratch"
//   cp supabase/functions/practice-chat/self_mixup_baseline_test.ts \
//      "$scratch/supabase/functions/practice-chat/"
//   cd "$scratch" && SELF_MIXUP_PRINT_GOLDEN=1 deno test -A \
//     supabase/functions/practice-chat/self_mixup_baseline_test.ts
//
// 印出來的每一行貼進 `self_mixup_baseline_golden.ts`。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  chatBody,
  debriefBody,
  type FakeOptions,
  hintBody,
  ledger,
  makeFake,
  makeRequest,
  validDebriefJson,
  validHintJson,
} from "./handler_test_fake.ts";

const PRINT_GOLDEN = Deno.env.get("SELF_MIXUP_PRINT_GOLDEN") === "1";
const AGENCY_ENV = "PRACTICE_CONVERSATIONAL_AGENCY_ENABLED";
const SELF_ENV = "PRACTICE_SELF_CONSISTENCY";
const PREMISE_ENV = "PRACTICE_SCORE_PREMISE_GATE";
const GAME_PROFILE = "practice_girl_004";
/** 一位測試帳號（`_shared/quota.ts` 的 TEST_EMAILS；下面有測試對）。 */
const TEST_EMAIL = "vibesync.test@gmail.com";

type Turn = { role: string; text: string };
/** 2026-12-30 真機那一段，到她說出「我們公司」為止。 */
const BEFORE: Turn[] = [
  { role: "user", text: "嗨嗨" },
  { role: "ai", text: "嗨" },
  { role: "user", text: "最近生意好嗎" },
  { role: "ai", text: "還行，就是稿子一直改\n你自己做什麼的" },
  { role: "user", text: "包工頭 系統櫃" },
  { role: "ai", text: "系統櫃老闆喔\n那你那天怎麼會出現在我們公司？" },
];
const DISOWN = "我們公司？我有說過我在公司上班嗎\n你是不是記錯人了";
const STILL_DISOWN = "我們公司？我什麼時候說的\n你怎麼知道我在哪上班";
const REWRITE = "欸對 那句是我講的\n我講太快了 我是接案的啦";
const ROUND_7_HER = "你怎麼會說「我們公司」？你到底是在哪認識我的";
const ROUND_5: Turn[] = [...BEFORE, {
  role: "user",
  text: "跟你訊息設計理念啊",
}];
const AFTER_5: Turn[] = [...ROUND_5, { role: "ai", text: DISOWN }];
const ROUND_6: Turn[] = [...AFTER_5, { role: "user", text: "妳自己講的啊" }];
const AFTER_6: Turn[] = [...ROUND_6, { role: "ai", text: "有問題的是你吧" }];
const WHOLE: Turn[] = [
  ...AFTER_6,
  { role: "user", text: "蛤" },
  { role: "ai", text: ROUND_7_HER },
];
/** 沒有人搞混的對照。 */
const PLAIN: Turn[] = [
  ...BEFORE.slice(0, 4),
  { role: "user", text: "包工頭 系統櫃" },
  { role: "ai", text: "系統櫃老闆喔\n那你應該很恨設計師一直改尺寸吧" },
  { role: "user", text: "跟你訊息設計理念啊" },
  { role: "ai", text: "哈哈 你想聽哪一種" },
  { role: "user", text: "妳自己講的啊" },
];
const PLAIN_DONE: Turn[] = [...PLAIN, { role: "ai", text: "好啦是我講的" }];
/** 他引用她真的講過的話（第 2 刀多一行的那一種），她上一則沒賴。 */
const QUOTED: Turn[] = [
  ...BEFORE,
  { role: "user", text: "妳剛說那你那天怎麼會出現在我們公司" },
];

type Mode = "beginner" | "game" | "standard";
/** 這一案的開關設定。 */
interface Flags {
  label: string;
  self?: string;
  agency?: string;
  premise?: boolean;
  testAccount?: boolean;
  heat?: boolean;
}
/** 沒生效的每一種設法。 */
const NOT_IN_EFFECT: Flags[] = [
  { label: "沒設", agency: "true", premise: true },
  { label: "off", self: "off", agency: "true", premise: true },
  { label: "亂填", self: "TRUE", agency: "true", premise: true },
  { label: "test一般帳號", self: "test", agency: "true", premise: true },
  { label: "true但agency沒設", self: "true" },
  { label: "true但agency只觀察", self: "true", agency: "shadow" },
  { label: "true但agency是off", self: "true", agency: "off", premise: true },
];
const ON: Flags = {
  label: "true",
  self: "true",
  agency: "true",
  premise: true,
};
const ON_NO_PREMISE: Flags = {
  label: "true／那兩道沒開",
  self: "true",
  agency: "true",
};
const ON_TEST: Flags = {
  label: "test測試帳號",
  self: "test",
  agency: "true",
  premise: true,
  testAccount: true,
};
const ON_HEAT: Flags = {
  label: "true／升溫三支開",
  self: "true",
  agency: "true",
  premise: true,
  heat: true,
};

interface Verdict {
  connection?: string;
  testHandling?: string;
  boundary?: string;
  partnerMood?: string;
  coherence?: string;
  overallWarmth?: string;
}
const VERDICTS: Record<string, Verdict | string> = {
  接住但她防備: { connection: "caught", partnerMood: "guarded" },
  沒接住: { connection: "missed", partnerMood: "guarded" },
  有壓迫感: { boundary: "pushy", partnerMood: "guarded" },
  接住但整段偏冷: { connection: "caught", overallWarmth: "cold" },
  跳題: { connection: "caught", coherence: "disconnected" },
  判斷器壞掉: "not json",
};

/** 判斷器的格式是嚴格的：照這一案實際開著的開關決定帶哪些欄位。 */
function verdictJson(v: Verdict | string, flags: Flags): string {
  if (typeof v === "string") return v;
  const { coherence, overallWarmth, ...core } = v;
  const agencyOn = flags.agency === "true";
  return JSON.stringify({
    connection: "neutral",
    impact: "medium",
    testHandling: "none",
    boundary: "safe",
    hintAlignment: "none",
    partnerMood: "neutral",
    moodConfidence: 0.9,
    innerThought: "這一輪心裡的話",
    ...core,
    ...(agencyOn
      ? {
        coherence: coherence ?? "connected",
        aiChallengedThisTurn: false,
        sharedPastClaim: false,
        accommodatingSelfFact: false,
      }
      : {}),
    ...(agencyOn && flags.heat ? { aiProbedThisTurn: false } : {}),
    ...(flags.premise
      ? { herTestBeforeUser: false, overallWarmth: overallWarmth ?? "neutral" }
      : {}),
  });
}

/** 這一列是別位角色的（換過角色）。 */
const OTHER_CHARACTER_THREAD = {
  profile_id: "practice_girl_077",
  temperature_score: 44,
  familiarity_score: 12,
  partner_mood: "curious",
  partner_inner_thought: "別位角色心裡的話",
};

interface Case {
  name: string;
  kind: "chat" | "hint" | "debrief";
  mode: Mode;
  turns: Turn[];
  flags: Flags;
  /** 聊天生成那幾發的假回覆。 */
  replies?: string[];
  verdict?: Verdict | string;
  otherCharacter?: boolean;
}

function cases(): Case[] {
  const list: Case[] = [];
  const add = (c: Omit<Case, "name"> & { what: string }) => {
    const { what, ...rest } = c;
    list.push({
      ...rest,
      name: `${rest.kind}／${rest.mode}／${rest.flags.label}／${what}${
        rest.otherCharacter ? "／別位角色的列" : ""
      }`,
    });
  };
  /** 「她賴掉自己的話」形狀的每一種請求。 */
  const triggerShaped = (flags: Flags, otherCharacter: boolean) => {
    for (const mode of ["beginner", "game"] as const) {
      for (const verdictName of ["接住但她防備", "沒接住", "有壓迫感"]) {
        add({
          what: `她上一則賴了／${verdictName}`,
          kind: "chat",
          mode,
          turns: ROUND_6,
          flags,
          replies: ["有問題的是你吧"],
          verdict: VERDICTS[verdictName],
          otherCharacter,
        });
      }
      add({
        what: "她這一則賴了／接住但她防備",
        kind: "chat",
        mode,
        turns: ROUND_5,
        flags,
        // 生效時第一發賴了會重寫；第二發又賴就送第一發。沒生效時只用到第一則。
        replies: [DISOWN, STILL_DISOWN],
        verdict: VERDICTS["接住但她防備"],
        otherCharacter,
      });
      add({
        what: "她這一則賴了／判斷器壞掉",
        kind: "chat",
        mode,
        turns: ROUND_5,
        flags,
        replies: [DISOWN, STILL_DISOWN],
        verdict: VERDICTS["判斷器壞掉"],
        otherCharacter,
      });
      add({
        what: "她最新一則賴了",
        kind: "hint",
        mode,
        turns: AFTER_5,
        flags,
        otherCharacter,
      });
      add({
        what: "她上一則賴了",
        kind: "hint",
        mode,
        turns: AFTER_6,
        flags,
        otherCharacter,
      });
    }
    add({
      what: "她上一則賴了",
      kind: "chat",
      mode: "standard",
      turns: ROUND_6,
      flags,
      replies: ["有問題的是你吧"],
      otherCharacter,
    });
    for (const mode of ["beginner", "game", "standard"] as const) {
      add({
        what: "整場有兩次賴",
        kind: "debrief",
        mode,
        turns: WHOLE,
        flags,
        otherCharacter,
      });
    }
  };
  // A. 沒生效 × 觸發的形狀。
  for (const flags of NOT_IN_EFFECT) triggerShaped(flags, false);
  // C. 生效、觸發的形狀、別位角色的列。
  for (const flags of [ON, ON_TEST, ON_HEAT]) triggerShaped(flags, true);
  // B. 生效、沒觸發。
  for (const flags of [ON, ON_NO_PREMISE, ON_TEST, ON_HEAT]) {
    for (const mode of ["beginner", "game"] as const) {
      for (const verdictName of Object.keys(VERDICTS)) {
        add({
          what: `平常聊天／${verdictName}`,
          kind: "chat",
          mode,
          turns: PLAIN,
          flags,
          verdict: VERDICTS[verdictName],
        });
      }
      add({
        what: "她這一則賴了但重寫成功",
        kind: "chat",
        mode,
        turns: ROUND_5,
        flags,
        replies: [DISOWN, REWRITE],
        verdict: VERDICTS["沒接住"],
      });
      add({
        what: "他引用她講過的話",
        kind: "chat",
        mode,
        turns: QUOTED,
        flags,
        replies: ["好啦是我講的"],
        verdict: VERDICTS["接住但她防備"],
      });
      add({ what: "平常聊天", kind: "hint", mode, turns: PLAIN_DONE, flags });
    }
    add({
      what: "平常聊天",
      kind: "chat",
      mode: "standard",
      turns: PLAIN,
      flags,
    });
    for (const mode of ["beginner", "game", "standard"] as const) {
      add({
        what: "平常聊天",
        kind: "debrief",
        mode,
        turns: PLAIN_DONE,
        flags,
      });
    }
  }
  return list;
}

async function sha16(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return [...bytes.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** telemetry 的牆鐘欄位值歸零、key 留著（同 `agency_flag_off_equivalence_test.ts`）。 */
function scrubWallClock(text: string): string {
  return text.replace(
    /"(\w*(?:Duration|Latency|Elapsed|Wait))Ms":\s*-?\d+(?:\.\d+)?/g,
    '"$1Ms":0',
  );
}

/**
 * 小失誤補得快（基準樹 64763eb19 沒有）：PRACTICE_HEAT_SCORING 生效時，有分數的聊天（新手與
 * Game）會多讀一次待補。這個測試替身沒有那支函式（等於 migration 還沒套）：讀不到就多印一行
 * 警告、照沒有待補的算法走原本那支。對基準比的時候，只有那些格子拿掉這一筆指定的讀取與它
 * 的那一行警告，而且兩樣都要剛好出現 1 次；其餘每一格不過濾，而且一次都不能有。
 */
const REFILL_READ_RPC = "get_practice_heat_refill";
const REFILL_READ_WARNING = "practice_heat_refill_read_failed";

interface Observed {
  status: number;
  /** `messages|response|rpc|telemetry` 四面的雜湊。 */
  digest: string;
  /** 同上，但 RPC 拿掉讀待補那一筆、telemetry 拿掉它的那一行警告。 */
  digestWithoutRefillRead: string;
  refillReads: number;
  refillReadWarnings: number;
  /** 這一輪模型被叫了幾次。 */
  modelCalls: number;
  telemetry: string;
  promptText: string;
}

async function observe(c: Case, flagsOverride?: Flags): Promise<Observed> {
  const flags = flagsOverride ?? c.flags;
  const game = c.mode === "game";
  const assisted = c.mode !== "standard";
  const hintJson = validHintJson({
    warmUp: "我們公司這個詞我先放著，妳今天稿子改到第幾版了？",
    steady: "沒事啦，稿子一直改比較累，妳先喘口氣。",
    coaching: "她在講公司與稿子；先接她改稿的累，再輕鬆帶回原本聊的事。",
  });
  const options: FakeOptions = {
    ledger: ledger({
      practice_mode: c.mode,
      ...(c.kind === "chat" ? {} : { ai_count: 3, charged: true }),
      ...(assisted ? { temperature_score: 50, familiarity_score: 20 } : {}),
    }),
    ...(game ? { drawEvents: [{ profile_id: GAME_PROFILE }] } : {}),
    ...(c.otherCharacter ? { thread: OTHER_CHARACTER_THREAD } : {}),
    ...(flags.testAccount
      ? { user: { id: "test-user", email: TEST_EMAIL } }
      : {}),
    deepSeekReplies: c.kind === "chat"
      ? [
        ...(c.replies ?? ["嗯嗯"]),
        verdictJson(c.verdict ?? {}, flags),
      ]
      : [],
    claudeReplies: c.kind === "hint"
      ? [hintJson, hintJson]
      : c.kind === "debrief"
      ? [validDebriefJson(), validDebriefJson()]
      : [],
    monotonicNowValues: [0],
    env: {
      PRACTICE_REPLY_STYLE_ENABLED: "true",
      ...(flags.agency === undefined ? {} : { [AGENCY_ENV]: flags.agency }),
      ...(flags.self === undefined ? {} : { [SELF_ENV]: flags.self }),
      ...(flags.premise ? { [PREMISE_ENV]: "true" } : {}),
      ...(flags.heat
        ? {
          PRACTICE_HEAT_SCORING: "true",
          PRACTICE_HEAT_RESPONSE: "true",
          PRACTICE_PROBE_REMINDER: "true",
        }
        : {}),
    },
  };
  const fake = makeFake(options);
  const lines: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const capture = (...args: unknown[]) => {
    lines.push(
      args.map((x) => typeof x === "string" ? x : String(x)).join(" "),
    );
  };
  const extra = game ? { profileId: GAME_PROFILE } : {};
  const body = c.kind === "chat"
    ? chatBody({ practiceMode: c.mode, turns: c.turns, ...extra })
    : c.kind === "hint"
    ? hintBody({ practiceMode: c.mode, turns: c.turns, ...extra })
    : debriefBody({ practiceMode: c.mode, turns: c.turns, ...extra });
  let response: Response;
  try {
    console.log = capture;
    console.warn = capture;
    response = await fake.handler(makeRequest(body));
    await Promise.allSettled(fake.state.backgroundTasks);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  const messages = JSON.stringify([
    fake.state.deepSeekCalls.map((call) => call.messages),
    fake.state.claudeCalls.map((call) => call.messages),
  ]);
  const telemetry = scrubWallClock(lines.join("\n"));
  const messagesHash = await sha16(messages);
  const responseHash = await sha16(
    `${response.status}\n${await response.text()}`,
  );
  return {
    status: response.status,
    digest: [
      messagesHash,
      responseHash,
      await sha16(
        JSON.stringify(fake.state.rpcCalls.map((r) => [r.fn, r.params])),
      ),
      await sha16(telemetry),
    ].join("|"),
    digestWithoutRefillRead: [
      messagesHash,
      responseHash,
      await sha16(
        JSON.stringify(
          fake.state.rpcCalls.filter((r) => r.fn !== REFILL_READ_RPC).map(
            (r) => [r.fn, r.params],
          ),
        ),
      ),
      await sha16(
        scrubWallClock(
          lines.filter((line) => !line.includes(REFILL_READ_WARNING)).join(
            "\n",
          ),
        ),
      ),
    ].join("|"),
    refillReads:
      fake.state.rpcCalls.filter((r) => r.fn === REFILL_READ_RPC).length,
    refillReadWarnings:
      lines.filter((line) => line.includes(REFILL_READ_WARNING)).length,
    modelCalls: fake.state.deepSeekCalls.length + fake.state.claudeCalls.length,
    telemetry,
    promptText: messages,
  };
}

Deno.test({
  name:
    "第 3 刀基準 golden：在基準 commit 上印（只在 SELF_MIXUP_PRINT_GOLDEN=1 時跑）",
  ignore: !PRINT_GOLDEN,
  fn: async () => {
    const rows: string[] = [];
    for (const c of cases()) {
      const seen = await observe(c);
      rows.push(
        `  [${JSON.stringify(c.name)}, ${
          JSON.stringify(`${seen.status};${seen.modelCalls};${seen.digest}`)
        }],`,
      );
    }
    console.log(`\n${rows.join("\n")}\n`);
  },
});

Deno.test({
  name:
    "第 3 刀對照基準 64763eb19（同樣的開關）：沒生效的七種設法 × 她賴掉的每一種請求、生效但沒觸發、生效但這一列是別位角色的——messages、Response、RPC、telemetry 四面逐位元組相同",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    // 基準樹上沒有這兩個模組（或沒有這個 export），用變數路徑動態載入：這個檔複製到基準樹
    // 上照樣過型別檢查，印 golden 時也走不到這裡。
    const goldenModule = "./self_mixup_baseline_golden.ts";
    const quotaModule = "../_shared/quota.ts";
    const golden: Map<string, string> =
      (await import(goldenModule)).SELF_MIXUP_BASELINE_GOLDEN;
    assert([...(await import(quotaModule)).TEST_EMAILS].includes(TEST_EMAIL));
    const all = cases();
    assertEquals(new Set(all.map((c) => c.name)).size, all.length);
    assertEquals(golden.size, all.length);
    const count = { chat: 0, hint: 0, debrief: 0, ok: 0 };
    for (const c of all) {
      const row = golden.get(c.name);
      assert(row !== undefined, `golden 缺 ${c.name}`);
      const [status, modelCalls, digest] = row.split(";");
      const now = await observe(c);
      // 升溫計分開著、有分數的聊天：多讀一次待補（見 `REFILL_READ_RPC`）。只有這些格拿掉
      // 那一筆與它的警告再比；其餘不過濾。
      const scoredChat = c.flags.heat === true && c.kind === "chat" &&
        c.mode !== "standard";
      assertEquals(now.refillReads, scoredChat ? 1 : 0, `${c.name} / 讀待補`);
      assertEquals(
        now.refillReadWarnings,
        scoredChat ? 1 : 0,
        `${c.name} / 讀待補的警告`,
      );
      const [m, r, p, t] =
        (scoredChat ? now.digestWithoutRefillRead : now.digest).split("|");
      const [gm, gr, gp, gt] = digest.split("|");
      assertEquals(String(now.status), status, `${c.name} / 狀態碼`);
      assertEquals(
        String(now.modelCalls),
        modelCalls,
        `${c.name} / 模型呼叫數`,
      );
      assertEquals(m, gm, `${c.name} / messages`);
      assertEquals(r, gr, `${c.name} / Response`);
      assertEquals(p, gp, `${c.name} / RPC`);
      assertEquals(t, gt, `${c.name} / telemetry`);
      // 這一刀新增的字不該出現在任何一案。
      assert(!now.telemetry.includes("selfMixup"), c.name);
      assert(!now.promptText.includes("herOwnWords"), c.name);
      assert(!now.promptText.includes("搞混了："), c.name);
      count[c.kind]++;
      if (now.status === 200) count.ok++;
    }
    // 這些案子真的走到模型（不是被擋在前面的空比對）。
    assert(count.ok >= all.length * 0.9, `200 的案子只有 ${count.ok}`);
    console.log(
      `第 3 刀對照基準：${all.length} 案（聊天 ${count.chat}、提示 ${count.hint}、拆解卡 ${count.debrief}），其中 ${count.ok} 案 200；四面逐位元組相同`,
    );
  },
});

Deno.test({
  name:
    "第 3 刀對照基準的案子不是空比對：同一份「她賴掉」的請求，開關生效、沒有換角色時真的會觸發（聊天多 telemetry 與評分器那一行，提示與拆解卡多點名的那一段）",
  ignore: PRINT_GOLDEN,
  fn: async () => {
    const shaped = cases().filter((c) => c.otherCharacter && c.flags === ON);
    assertEquals(shaped.length, 18);
    let triggered = 0;
    for (const c of shaped) {
      const now = await observe({ ...c, otherCharacter: false });
      assertEquals(now.status, 200, c.name);
      if (c.kind === "chat" && c.mode !== "standard") {
        assert(now.telemetry.includes('"selfMixup":"'), c.name);
        assert(now.promptText.includes("herOwnWords"), c.name);
        triggered++;
      } else if (c.kind !== "chat") {
        assert(now.telemetry.includes('"selfMixupQuotes":'), c.name);
        assert(now.promptText.includes("搞混了："), c.name);
        assert(
          now.promptText.includes("那你那天怎麼會出現在我們公司？"),
          c.name,
        );
        triggered++;
      } else {
        // 一般模式的聊天沒有分數：不觸發。
        assert(!now.telemetry.includes("selfMixup"), c.name);
      }
    }
    // 18 案裡只有一般模式的聊天那一案不觸發。
    assertEquals(triggered, 17);
  },
});
