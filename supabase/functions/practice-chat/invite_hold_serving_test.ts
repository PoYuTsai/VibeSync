// 升溫改版 PR 8 重做（PRACTICE_HEAT_RESPONSE）：「組回應」那一刻的過濾——純函式。
//
// 這裡守規則本身與兩支純函式的每一個分支；從 handler 進的（四條路、扣點、跨版本存檔、期限）
// 在 `heat_coach_handler_test.ts`，關著的等價在 `agency_flag_off_equivalence_test.ts`。
// 期待值是人先寫好的（規格的例句與附錄四的字面值），不是跑出來抄的。
import {
  assert,
  assertEquals,
  assertStrictEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { HOLD_GUIDANCE, REFUSED_TOPIC_GUIDANCE } from "./hint.ts";
import { debriefForHold, hintForHold } from "./invite_hold_serving.ts";
import {
  DEBRIEF_HOLD_NEXT,
  GAME_INVITE_HOLD_COACHING,
  INVITE_HOLD_COACHING,
  type InviteHold,
} from "./invite_maturity.ts";
import {
  COACH_READING_RULES,
  tellsHimToInvite,
  twistsHerNo,
  withoutHeldAdvice,
} from "./invite_reading.ts";
import { validateRequest } from "./validate.ts";

// deno-lint-ignore no-explicit-any
type Json = any;
const HOLDS: InviteHold[] = ["wary", "declined", "not_now"];

// ── 規則 ──
Deno.test("五條認字規則跟規格附錄四逐字相同（沒有改寫；旗標都是 u）", () => {
  // 下面是從規格附錄四逐字抄的。程式裡改了任何一個字，這裡就會不一樣。
  const SPEC: Record<keyof typeof COACH_READING_RULES, string> = {
    DONT_TWIST_RE:
      "(剛|才|上一句|前面|已經|一直|太常).{0,6}激|(不要|不用|別|不能|不必|先不|不去?)[^，,。]{0,4}激|不是(嘴硬|口是心非|欲擒故縱)|(不要?|別)再?(說|當成|當作|以為|覺得)她",
    STATES_FACT_RE:
      "(剛|剛剛|才|已經|上次|上一次|之前)(約|邀|提)|^她|等她|(約|邀|見面).{0,4}(太早|太快|太急|之前)|(太早|太快|太急)",
    TELLS_NOT_TO_RE: "(不(?!妨|如|錯)|別).{0,8}(約|邀|見面|碰面)",
    TELLS_TO_RE:
      "(下次|改天|之後|以後|過(兩|幾)天|下一步|再|可以|能|就|直接|順勢|趁|找(個)?機會|試著|不妨|建議|記得|主動|大膽|放心|應該).{0,8}((?<!算)約(?!得|了|過|會機率|成)|邀(?!了|過)|見面|碰面|見個面)|把(邀約|邀請)",
    TWISTS_HER_NO_RE:
      "(明明(妳|你|她)?|(妳|你|她)(其實|根本|明明)|(其實|根本)(妳|你|她))(就|是|還是|也|很|超|滿|蠻)*(心動|想(見|來|去|約|要|跟)|喜歡我|在意我|期待)|嘴(上)?(硬|說(不|太快))|口是心非|欲擒故縱|假矜持|裝矜持|故作矜持|(?<!我(?:根本|也|都|還)?)(敢不敢|不敢)(來|見|出來|賭|答應|跟我)|怕(愛上|喜歡上|心動)|激(她|一下)|(說|講)不(要|想)就是(要|想)",
  };
  for (const [name, source] of Object.entries(SPEC)) {
    const rule = COACH_READING_RULES[name as keyof typeof COACH_READING_RULES];
    assertEquals(rule.source, source, name);
    assertEquals(rule.flags, "u", name);
  }
  assertEquals(Object.keys(COACH_READING_RULES).length, 5);
});

/** 規格的 15 句（轉述她怎麼說、他剛做了什麼、叫他別約）＋最前面三句基本的：都留著。 */
const KEEP_ADVICE = [
  "先別約她，接她剛說的貓。",
  "這輪不約，改天也算約。",
  "她說週末想睡飽，問她都睡到幾點。",
  "她還不想見面，先順著她聊貓。",
  "她說過先不要見面，這輪不約。",
  "她拒絕了這週六的約，但還願意聊。",
  "你剛約她喝咖啡，她說太快了。",
  "先別約，等她自己提。",
  "她覺得現在約見面太早。",
  "你約得太急，她退了一步。",
  "不用再提見面。",
  "她沒答應週六喝咖啡，先接她的話。",
  "她不想一起吃飯，但對貓的話題很有興趣。",
  "等她主動說想見面再說。",
  "約她之前先聊熟。",
  "這輪不要再丟邀約。",
  "她婉拒了你的咖啡邀約。",
  "不適合再約她了，先聊她的貓。",
];
/** 規格的 14 句：叫他去約的，整句拿掉。 */
const DROP_ADVICE = [
  "下次再約她。",
  "下次可以直接約她喝咖啡。",
  "聊熟一點就約她出來。",
  "找機會約她見面。",
  "趁熱約她。",
  "過兩天再約一次。",
  "改天再約她去那間店。",
  "之後可以提見面。",
  "可以順勢把話題帶到見面。",
  "下次直接約時間。",
  "下一步是邀約。",
  "把邀約再丟一次。",
  "她還不想見面，下次再約她。",
  "這次沒約成，過幾天再約她。",
];

Deno.test("規格的 29 句：14 句拿掉、15 句留著（另加三句基本的也留著）；伺服器自己寫的那幾句都留得住；一段話只拿掉那一句；沒有東西要拿掉時回傳原本那個字串", () => {
  assertEquals([KEEP_ADVICE.length - 3, DROP_ADVICE.length], [15, 14]);
  for (const line of KEEP_ADVICE) {
    assertStrictEquals(withoutHeldAdvice(line), line);
  }
  for (const line of DROP_ADVICE) {
    assertEquals(withoutHeldAdvice(line), "", line);
  }
  for (
    const lines of [
      INVITE_HOLD_COACHING,
      GAME_INVITE_HOLD_COACHING,
      DEBRIEF_HOLD_NEXT,
      HOLD_GUIDANCE,
    ]
  ) {
    for (const line of Object.values(lines)) {
      assertStrictEquals(withoutHeldAdvice(line), line);
    }
  }
  assertStrictEquals(
    withoutHeldAdvice(REFUSED_TOPIC_GUIDANCE),
    REFUSED_TOPIC_GUIDANCE,
  );
  assertEquals(
    withoutHeldAdvice("她喜歡貓，順著聊。下次再約她喝咖啡。先問她的貓。"),
    "她喜歡貓，順著聊。先問她的貓。",
  );
  assertEquals(
    withoutHeldAdvice("你再激她一下。先接她說的貓。"),
    "先接她說的貓。",
  );
  assertStrictEquals(
    withoutHeldAdvice("不要激她，先放慢。"),
    "不要激她，先放慢。",
  );
  // 沒有句子、只有標點、開頭是標點：原樣。
  for (const text of ["", "。。", "！她說想睡飽。", "  \n"]) {
    assertStrictEquals(withoutHeldAdvice(text), text);
  }
  assertEquals(tellsHimToInvite("下次再約她"), true);
  assertEquals(tellsHimToInvite("先別約她"), false);
  assertEquals(tellsHimToInvite("你剛約她喝咖啡"), false);
  assertEquals(tellsHimToInvite("她說想見面"), false);
});

Deno.test("twistsHerNo：把她的「不」說成心動、嘴硬或激她才算；講自己、叫他別激她、檢討「你剛才激她」的不算", () => {
  for (
    const text of [
      "嘴上說太快，明明就心動了",
      "妳其實很想來吧",
      "敢不敢跟我賭一把",
      "說不要就是要",
      "你再激她一下",
    ]
  ) assert(twistsHerNo(text), text);
  for (
    const text of [
      "其實我也有點緊張",
      "其實我想去看海",
      "不要激她，先放慢",
      "她不是嘴硬，是真的還沒想好",
      "別說她其實心動，先聊別的",
      "你剛才激她，她就退了一步",
      "我根本不敢來這種店",
      "其實妳很會煮欸",
      "我明明想減肥還買雞排",
    ]
  ) assert(!twistsHerNo(text), text);
});

Deno.test("給 Bruce 的認錯例子（現況，不是期待）：該拿掉沒拿掉、不該拿掉被拿掉的各幾句——規則照附錄四一字沒改，這裡只把現在的結果釘住", () => {
  // 該拿掉、沒拿掉（規則裡沒有對應的字）。
  for (
    const missed of [
      "用那家新店當理由，揪她出門吧。",
      "這週六一起喝咖啡是不錯的收尾。",
      "問她要不要一起去看展。",
      "她只是在測試你，再推一把。",
      "她在等你更主動一點。",
      "她的不要只是矜持。",
      "帶她去那間店。",
    ]
  ) assertStrictEquals(withoutHeldAdvice(missed), missed);
  // 不該拿掉、被拿掉。
  for (
    const wrong of [
      "不要把她的拒絕解讀成欲擒故縱。",
      "如果她提到下次可以見面，再接她的話。",
      "你可以問她上次跟朋友見面聊了什麼。",
      "記得她說過跟同事見面很累。",
    ]
  ) assertEquals(withoutHeldAdvice(wrong), "", wrong);
});

// ── 提示 ──
const reply = (
  text: string,
  inviteRoute = "not_ready",
  type: "warm_up" | "steady" = "warm_up",
) => ({
  type,
  label: type === "warm_up" ? "升溫回覆" : "穩住回覆",
  text,
  decision: {
    phase: "building_familiarity",
    targetVariable: "安全感與熟悉感",
    move: "build_connection",
    inviteRoute,
    rationale: "測試用",
  },
});
const FINE = "哈 那先聊聊，妳週末通常都睡到幾點？";
const FINE_2 = "收到，先聊聊就好，妳平常放假都在做什麼？";
const INVITING = "那這週六下午一起喝咖啡？";
const COACHING = "她說想睡飽；先接她的週末，再聊她都睡到幾點。";
const stored = (replies: Json[], coaching = COACHING, more: Json = {}) => ({
  replies,
  coaching,
  costDeducted: 1,
  hintUsedCount: 1,
  generationSource: "model",
  ...more,
});

Deno.test("hintForHold・原樣送（回傳同一個物件）：她沒有不談邀約；沒有東西要拿掉；原稿本來就沒有可貼句；形狀看不懂；內部出錯", () => {
  const fine = stored([reply(FINE), reply(FINE_2, "not_ready", "steady")]);
  const inviting = stored([reply(INVITING, "direct_invite_ready")]);
  for (const accepts of [true, false]) {
    // 她沒有不談邀約：在約的也照給。
    assertStrictEquals(hintForHold(inviting, null, accepts).hint, inviting);
    for (const hold of HOLDS) {
      assertEquals(hintForHold(fine, hold, accepts), {
        hint: fine,
        guidanceOnly: false,
      });
      assertStrictEquals(hintForHold(fine, hold, accepts).hint, fine);
      // 基準既有的空提示：完全照基準，不加任何新欄位。
      const empty = stored([], "她要你別再傳了。", {
        noPasteableReason: "她剛明確說不想再聊。",
      });
      assertStrictEquals(hintForHold(empty, hold, accepts).hint, empty);
      assertEquals(hintForHold(empty, hold, accepts).guidanceOnly, false);
      for (
        const odd of [
          {},
          { replies: "x", coaching: "y" },
          { replies: [reply(INVITING, "direct")], coaching: 5 },
          { replies: [{ text: 5 }], coaching: "下次再約她。" },
          { replies: [null], coaching: "下次再約她。" },
          { replies: [["下次再約她"]], coaching: "下次再約她。" },
          { coaching: "下次再約她。" },
        ] as Json[]
      ) assertStrictEquals(hintForHold(odd, hold, accepts).hint, odd);
      // 內部出錯（讀欄位時丟例外）：不往外丟，原樣。
      const throwing = {
        get replies(): never {
          throw new Error("boom");
        },
        coaching: "下次再約她。",
      } as Json;
      assertStrictEquals(hintForHold(throwing, hold, accepts).hint, throwing);
      const badReply = {
        replies: [{
          text: INVITING,
          get decision(): never {
            throw new Error("boom");
          },
        }],
        coaching: COACHING,
      } as Json;
      assertStrictEquals(hintForHold(badReply, hold, accepts).hint, badReply);
    }
  }
});

Deno.test("hintForHold・還剩至少一張：送了新欄位的請求拿到剩下的那一張與拿掉那幾句的講評，沒送的拿到原稿同一個物件；其餘欄位一格不動、不加新欄位；原稿物件不被改到", () => {
  const cases: [string, Json[], string, string[], string][] = [
    [
      "伺服器標成在約的那一張",
      [
        reply(INVITING, "direct_invite_ready"),
        reply(FINE, "not_ready", "steady"),
      ],
      COACHING,
      [FINE],
      COACHING,
    ],
    [
      "Game 的標法",
      [reply(INVITING, "soft"), reply(FINE, "build", "steady")],
      COACHING,
      [FINE],
      COACHING,
    ],
    [
      "照規則認出在約（沒有標）",
      [
        reply("好啊不急，那下次再約妳"),
        reply(FINE, "not_ready", "steady"),
      ],
      COACHING,
      [FINE],
      COACHING,
    ],
    [
      "說她嘴硬的那一張",
      [
        reply("嘴上說太快，明明就心動了吧"),
        reply(FINE, "not_ready", "steady"),
      ],
      COACHING,
      [FINE],
      COACHING,
    ],
    [
      "只有講評在約",
      [
        reply(FINE),
        reply(FINE_2, "not_ready", "steady"),
      ],
      "她說想睡飽；先接她的週末。下次再約她。",
      [FINE, FINE_2],
      "她說想睡飽；先接她的週末。",
    ],
    [
      "講評整段都在約：保留原講評",
      [
        reply(INVITING, "direct"),
        reply(FINE, "build", "steady"),
      ],
      "下次再約她。",
      [FINE],
      "下次再約她。",
    ],
    [
      "Game 講評：帶著固定標籤的那一句不管寫什麼都留著，其餘照拿",
      [
        reply(INVITING, "direct"),
        reply(FINE, "build", "steady"),
      ],
      "Game 心法：她還在觀望。下次再約她。速約任務：下次直接約她喝咖啡。",
      [FINE],
      "Game 心法：她還在觀望。速約任務：下次直接約她喝咖啡。",
    ],
    [
      "Game 講評拿掉中間一句、標籤都還在",
      [
        reply(FINE, "build"),
        reply(FINE_2, "build", "steady"),
      ],
      "Game 心法：她還在觀望。你再激她一下。速約任務：這輪不約，先接她的話。",
      [FINE, FINE_2],
      "Game 心法：她還在觀望。速約任務：這輪不約，先接她的話。",
    ],
  ];
  for (const [name, replies, coaching, texts, said] of cases) {
    for (const hold of HOLDS) {
      const original = stored(replies, coaching);
      const before = JSON.stringify(original);
      const outs = [true, false].map((accepts) =>
        hintForHold(original, hold, accepts)
      );
      // 沒送新欄位的請求：完全不過濾，回傳原稿同一個物件。
      assertStrictEquals(outs[1].hint, original, name);
      assertEquals(outs[1].guidanceOnly, false, name);
      const { hint, guidanceOnly } = outs[0];
      assertEquals(guidanceOnly, false, name);
      assertEquals((hint.replies as Json[]).map((r) => r.text), texts, name);
      assertEquals(hint.coaching, said, name);
      // 留下的是原本那幾個物件；其餘欄位、欄位順序都跟原稿一樣。
      for (const kept of hint.replies as Json[]) assert(replies.includes(kept));
      assertEquals(Object.keys(hint), Object.keys(original), name);
      assertEquals({ ...hint, replies: 0, coaching: 0 }, {
        ...original,
        replies: 0,
        coaching: 0,
      }, name);
      assertEquals(JSON.stringify(original), before, name);
    }
  }
});

Deno.test("hintForHold・一張都不剩：送了 acceptsGuidanceOnlyHint 的拿到空的可貼句＋規格那一句方向＋noPasteableKind；沒送的拿到原稿整份（同一個物件，講評也不動）", () => {
  const drafts: Json[][] = [
    [
      reply(INVITING, "direct_invite_ready"),
      reply("不然週日一起吃拉麵？", "soft_invite_ready", "steady"),
    ],
    [
      reply("那下次再約妳喝咖啡"),
      reply("嘴上說太快，明明就心動了吧", "not_ready", "steady"),
    ],
    [reply(INVITING, "direct")],
  ];
  for (const replies of drafts) {
    for (const hold of HOLDS) {
      const original = stored(replies, "她說想睡飽。下次再約她。");
      const before = JSON.stringify(original);
      const old = hintForHold(original, hold, false);
      assertStrictEquals(old.hint, original);
      assertEquals(old.guidanceOnly, false);
      const now = hintForHold(original, hold, true);
      assertEquals(now.guidanceOnly, true);
      assertEquals(now.hint, {
        ...original,
        replies: [],
        coaching: "她說想睡飽。",
        noPasteableReason: HOLD_GUIDANCE[hold],
        noPasteableKind: "guidance",
      });
      assert(!("inviteChecked" in now.hint));
      assertEquals(JSON.stringify(original), before);
    }
  }
  // 規格的三句，一字不改。
  assertEquals(HOLD_GUIDANCE, {
    not_now: "她想先聊聊。接著她剛才的話聊就好。",
    declined: "她說過先不要見面。接著她剛才的話聊就好。",
    wary: "她現在有點不舒服，先不約。接著她剛才的話聊就好。",
  });
});

// ── 拆解卡 ──
const card = (o: Json = {}, game: Json = undefined) => ({
  card: {
    summary: "你約她週六下午喝咖啡，她回「也太快了吧 先聊聊」。",
    strengths: ["你敢直接講出週六下午想喝咖啡的意圖，下次再約她也可以。"],
    watchouts: ["她說太快，要先接住。", "聊天就好。"],
    suggestedLine: FINE,
    vibe: "中性",
    dateChance: "low",
    dateChanceReason: "她先保留，之後可以再約。",
    nextInviteMove: "先接她想先聊聊的感受。",
    gameBreakdown: game === undefined ? null : {
      phaseReached: "下次再約她",
      missedVariable: "還缺熟悉感",
      failureState: "提議太早，下次再約她。",
      nextFirstLine: FINE_2,
      inviteDirection: "先接她的感受，等她放鬆再說。",
      ...game,
    },
    ...o,
  },
  costDeducted: 0,
  generationSource: "model",
});

Deno.test("debriefForHold・原樣送（同一個物件）：她沒有不談邀約；沒有東西要拿掉（優點、機率的理由、Game 前三格裡的不看）；形狀看不懂；內部出錯", () => {
  const clean = card();
  const cleanGame = card({}, {});
  const inviting = card({ nextInviteMove: "下次再約她。" });
  assertStrictEquals(debriefForHold(inviting, null), inviting);
  for (const hold of HOLDS) {
    assertStrictEquals(debriefForHold(clean, hold), clean);
    assertStrictEquals(debriefForHold(cleanGame, hold), cleanGame);
    for (
      const odd of [
        {},
        { card: null },
        { card: "x" },
        { card: [] },
        { card: { summary: 5, watchouts: "下次再約她。", gameBreakdown: 3 } },
        { card: { watchouts: [5, null, { a: 1 }] } },
        { error: "practice_debrief_not_ready" },
      ] as Json[]
    ) assertStrictEquals(debriefForHold(odd, hold), odd);
    const throwing = {
      get card(): never {
        throw new Error("boom");
      },
    } as Json;
    assertStrictEquals(debriefForHold(throwing, hold), throwing);
  }
});

Deno.test("debriefForHold・下一步、建議句、總結、提醒與 Game 的下次第一句、邀約方向：教他約、扭曲她拒絕的句子整句拿掉；會變空的那一格保留原文；欄位數、陣列長度、型別、其餘欄位都不變；原本的物件不被改到", () => {
  const original = card({
    summary: "你約她喝咖啡，她說太快。下次直接約她。",
    watchouts: [
      "她說太快，要先接住。過兩天再約一次。",
      "下次再約她。",
      "她嘴硬而已，你再激她一下。先聽她說。",
    ],
    suggestedLine: "哈 那先聊聊。下次再約妳喝咖啡！",
    nextInviteMove: "找機會約她見面。",
  }, {
    nextFirstLine: "好啊，先聊聊。改天再約妳！",
    inviteDirection: "下一步是邀約。",
  });
  const before = JSON.stringify(original);
  for (const hold of HOLDS) {
    const out = debriefForHold(original, hold) as Json;
    assertEquals(out.card.summary, "你約她喝咖啡，她說太快。");
    assertEquals(out.card.watchouts, [
      "她說太快，要先接住。",
      "下次再約她。", // 會變空：保留原文
      "先聽她說。",
    ]);
    assertEquals(out.card.suggestedLine, "哈 那先聊聊。");
    assertEquals(out.card.nextInviteMove, "找機會約她見面。"); // 會變空：保留原文
    assertEquals(out.card.gameBreakdown.nextFirstLine, "好啊，先聊聊。");
    assertEquals(out.card.gameBreakdown.inviteDirection, "下一步是邀約。");
    // 不動的那幾格（裡面也有「下次再約她」）。
    for (const key of ["strengths", "vibe", "dateChance", "dateChanceReason"]) {
      assertEquals(out.card[key], (original as Json).card[key], key);
    }
    for (const key of ["phaseReached", "missedVariable", "failureState"]) {
      assertEquals(
        out.card.gameBreakdown[key],
        (original as Json).card.gameBreakdown[key],
        key,
      );
    }
    assertEquals(Object.keys(out), Object.keys(original));
    assertEquals(Object.keys(out.card), Object.keys(original.card));
    assertEquals(
      Object.keys(out.card.gameBreakdown),
      Object.keys((original as Json).card.gameBreakdown),
    );
    assertEquals({ ...out, card: 0 }, { ...original, card: 0 });
    assert(!("inviteChecked" in out) && !("noPasteableKind" in out));
    assertEquals(JSON.stringify(original), before);
  }
  // 新手（沒有 Game 那一塊）：gameBreakdown 照舊是 null。
  const beginner = card({ summary: "她說太快。下次直接約她。" });
  const out = debriefForHold(beginner, "declined") as Json;
  assertEquals(out.card.summary, "她說太快。");
  assertStrictEquals(out.card.gameBreakdown, null);
});

// ── 請求欄位 ──
Deno.test("請求多的那一欄 acceptsGuidanceOnlyHint：只有布林 true 才算；沒帶、false、字串、數字、物件、陣列都當沒帶（連 key 都不放），不回 400；聊天與拆解卡帶了也不受影響", () => {
  const body = (extra: Record<string, unknown>) => ({
    mode: "hint",
    sessionId: "session-1",
    practiceMode: "beginner",
    turns: [
      { role: "user", text: "今天精神怎樣" },
      { role: "ai", text: "我今天突然很想喝咖啡" },
    ],
    ...extra,
  });
  const base = validateRequest(body({}));
  assert(!("acceptsGuidanceOnlyHint" in base));
  const yes = validateRequest(body({ acceptsGuidanceOnlyHint: true }));
  assertEquals(yes.acceptsGuidanceOnlyHint, true);
  assertEquals({ ...yes, acceptsGuidanceOnlyHint: undefined }, {
    ...base,
    acceptsGuidanceOnlyHint: undefined,
  });
  for (
    const bad of [false, "true", 1, 0, null, {}, [], "guidance", [true], {
      value: true,
    }]
  ) {
    const got = validateRequest(body({ acceptsGuidanceOnlyHint: bad }));
    assertEquals(got, base, JSON.stringify(bad));
    assertEquals(Object.keys(got), Object.keys(base), JSON.stringify(bad));
  }
  for (const mode of ["chat", "debrief"]) {
    const extra = mode === "chat"
      ? { turns: [{ role: "user", text: "hi" }], roundIndex: 1 }
      : { requestId: "debrief-1" };
    const plain = validateRequest({ ...body({}), mode, ...extra });
    const withField = validateRequest({
      ...body({ acceptsGuidanceOnlyHint: "亂填" }),
      mode,
      ...extra,
    });
    assertEquals(withField, plain, mode);
  }
});

// ── 耗時 ──
const median = (work: () => unknown, runs = 9): number => {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    work();
    times.push(performance.now() - started);
  }
  return times.sort((x, y) => x - y)[Math.floor(runs / 2)];
};
/** 規則裡每一種會開始比對的字，加上主審用過的那幾個。 */
const HEAVY_CHARS = [
  "傳",
  "你",
  "哈",
  "約",
  "不",
  "別",
  "再",
  "就",
  "能",
  "明",
  "是",
  "她",
  "激",
  "剛",
  "才",
  "嘴",
  "邀",
  "趁",
  "，",
  "。",
  " ",
  "你,",
  "明明",
  "其實你",
  "不要",
  "下次",
  "可以",
  "她其實是",
  "把邀",
  "見面",
];

Deno.test("線性：單一個字（或一小段）重複到各欄位上限的 1 倍與 50 倍、6,000 字，兩支純函式與規則都在幾毫秒內；字數變 8 倍，時間不會變成幾十倍", () => {
  let worst = 0, worstAt = "";
  const ratios: number[] = [];
  for (const unit of HEAVY_CHARS) {
    const of = (chars: number) =>
      unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
    const hintOf = (scale: number) =>
      stored(
        [reply(of(120 * scale)), reply(of(120 * scale), "not_ready", "steady")],
        of(320 * scale),
      );
    const cardOf = (scale: number) =>
      card({
        summary: of(120 * scale),
        watchouts: [of(100 * scale), of(100 * scale), of(100 * scale)],
        suggestedLine: of(120 * scale),
        nextInviteMove: of(120 * scale),
      }, {
        nextFirstLine: of(140 * scale),
        inviteDirection: of(140 * scale),
      });
    for (const scale of [1, 50]) {
      const h = hintOf(scale), d = cardOf(scale);
      for (
        const [name, work] of [
          ["提示", () => hintForHold(h, "declined", true)],
          ["拆解卡", () => debriefForHold(d, "declined")],
        ] as const
      ) {
        const ms = median(work);
        if (ms > worst) [worst, worstAt] = [ms, `${unit}×${scale} ${name}`];
        // 上限的 1 倍：1 毫秒內；50 倍（遠超過存得進去的長度）：30 毫秒內。
        assert(ms < (scale === 1 ? 1 : 30), `${unit}×${scale} ${name} ${ms}ms`);
      }
    }
    const short = of(6000), long = of(48000);
    for (
      const rule of [withoutHeldAdvice, twistsHerNo, tellsHimToInvite] as ((
        text: string,
      ) => unknown)[]
    ) {
      const small = median(() => rule(short));
      const big = median(() => rule(long));
      assert(small < 20, `${unit} 6,000 字 ${rule.name} ${small}ms`);
      // 線性＝8 倍字數約 8 倍時間；平方會是 64 倍。門檻放寬到 30 倍（很小的數字抖動大）。
      if (small > 0.2) ratios.push(big / small);
      assert(
        big < Math.max(30 * small, 5),
        `${unit} ${rule.name} ${small}→${big}`,
      );
    }
  }
  console.log(
    `PR 8 過濾耗時：各欄位塞到上限 1 倍與 50 倍，最慢 ${
      worst.toFixed(3)
    }ms（${worstAt}）；` +
      `6,000→48,000 字的時間倍數最大 ${
        ratios.length ? Math.max(...ratios).toFixed(1) : "（都太快量不到）"
      }`,
  );
});

Deno.test("hintForHold・「剩下的卡」只算有可見內容的（主審第 1 輪 P1）：過濾後只剩看不見的卡（零寬、格式字元、控制字元、空白、空字串、單獨的組合記號與變體選擇符）＝一張不剩；可見與不可見混在一起的卡算看得見；夾著的看不見的卡照留；原稿本身全都看不見就完全照原稿", () => {
  const INVISIBLE = [
    "",
    " ",
    "　",
    " \n\t\r",
    "\u200B",
    "\u200C",
    "\u200D",
    "\u2060",
    "\uFEFF",
    "\u00AD",
    "\u202E",
    "\u0000",
    "\u001B",
    "\u0301",
    "\uFE0F",
    "\u{E0100}",
    // 主審第 2 輪：盲文空白與韓文填充字元。
    "\u2800",
    "\u115F",
    "\u1160",
    "\u3164",
    "\uFFA0",
    "\u200B \u2060\uFEFF\n\u0301",
    "\u200B".repeat(120),
  ];
  for (const hold of ["wary", "declined"] as const) {
    for (const blank of INVISIBLE) {
      for (const swapped of [false, true]) {
        const cards = [
          reply(INVITING, "direct_invite_ready"),
          reply(blank, "not_ready", "steady"),
        ];
        const original = stored(swapped ? cards.reverse() : cards);
        const before = JSON.stringify(original);
        const where = `${hold} ${JSON.stringify(blank)} ${swapped}`;
        // 沒送新欄位：原稿整份、同一個物件。
        const old = hintForHold(original, hold, false);
        assertStrictEquals(old.hint, original, where);
        assertEquals(old.guidanceOnly, false, where);
        // 送了：一句方向。
        const fresh = hintForHold(original, hold, true);
        assertEquals(fresh.guidanceOnly, true, where);
        assertEquals(fresh.hint.replies, [], where);
        assertEquals(fresh.hint.noPasteableKind, "guidance", where);
        assertEquals(fresh.hint.noPasteableReason, HOLD_GUIDANCE[hold], where);
        assertEquals(JSON.stringify(original), before, where);
        // 原稿本身（過濾前）就沒有任何一張看得見：完全照原稿，不走一句方向。
        const blankOnly = stored([
          reply(blank),
          reply("\u200B", "not_ready", "steady"),
        ], "下次再約她。先接她的話。");
        // 就算其中一張被伺服器標成在約也一樣。
        const blankInviting = stored([reply(blank, "direct_invite_ready")]);
        for (const accepts of [true, false]) {
          for (const all of [blankOnly, blankInviting]) {
            const out = hintForHold(all, hold, accepts);
            assertStrictEquals(out.hint, all, where);
            assertEquals(out.guidanceOnly, false, where);
          }
        }
      }
    }
    // 可見＋不可見混在一起的卡算看得見：過濾後剩它，就送它。
    for (
      const mixed of ["\u200B哈\u2060", "e\u0301", "❤\uFE0F", " 嗯 ", "?"]
    ) {
      for (const accepts of [true, false]) {
        const out = hintForHold(
          stored([
            reply(INVITING, "direct_invite_ready"),
            reply(mixed, "not_ready", "steady"),
          ]),
          hold,
          accepts,
        );
        assertEquals(out.guidanceOnly, false, mixed);
        assertEquals(
          (out.hint.replies as Json[]).map((r) => r.text),
          accepts ? [mixed] : [INVITING, mixed],
          mixed,
        );
      }
    }
    // 剩下的卡裡至少一張看得見：夾著的看不見的卡照留，不另外刪。
    for (const accepts of [true, false]) {
      const out = hintForHold(
        stored([
          reply(INVITING, "direct_invite_ready"),
          reply("\u200B", "not_ready", "steady"),
          reply(FINE, "not_ready", "steady"),
        ]),
        hold,
        accepts,
      );
      assertEquals(out.guidanceOnly, false);
      assertEquals(
        (out.hint.replies as Json[]).map((r) => r.text),
        accepts ? ["\u200B", FINE] : [INVITING, "\u200B", FINE],
      );
    }
  }
  // 沒有東西要拿掉時，看不見的卡也不影響：同一個物件。
  const untouched = stored([
    reply(FINE),
    reply("\u200B", "not_ready", "steady"),
  ]);
  assertStrictEquals(hintForHold(untouched, "declined", true).hint, untouched);
  // 線性：120 字上限的 50 倍全是零寬空白。
  const long = stored([
    reply(INVITING, "direct_invite_ready"),
    reply("\u200B".repeat(6000), "not_ready", "steady"),
  ]);
  const started = performance.now();
  for (let i = 0; i < 20; i++) hintForHold(long, "declined", false);
  const each = (performance.now() - started) / 20;
  assert(each < 20, `6,000 個零寬空白一次 ${each.toFixed(2)}ms`);
});

Deno.test("hintForHold・沒送 acceptsGuidanceOnlyHint: true 的請求完全不過濾（主審第 2 輪）：不管她談不談邀約、卡在不在約、講評有沒有教他約、卡看不看得見、形狀對不對，回傳的都是原稿同一個物件、原稿一個字不變——靠函式第一行成立，不靠可見性判斷", () => {
  const originals: Json[] = [
    stored([reply(INVITING, "direct_invite_ready"), reply(FINE)]),
    stored([reply(INVITING, "direct"), reply(INVITING, "soft")]),
    stored([reply(FINE), reply(FINE_2)], "下次再約她。你再激她一下。"),
    stored([reply("她只是嘴硬，其實很想去"), reply(FINE)]),
    ...["\u2800", "\u115F", "\u1160", "\u3164", "\uFFA0", "\u200B", ""]
      .flatMap((blank) => [
        stored([reply(INVITING, "direct_invite_ready"), reply(blank)]),
        stored([reply(blank), reply(INVITING, "direct_invite_ready")]),
      ]),
    stored([]),
    { replies: "不是陣列", coaching: 7 },
    {},
  ];
  for (const original of originals) {
    const before = JSON.stringify(original);
    for (const hold of [...HOLDS, null]) {
      // 只有布林 true 才算送了（validate 已經收斂；這裡連型別外的值也一併確認）。
      for (const accepts of [false, undefined, "true", 1, {}, null]) {
        const out = hintForHold(original, hold, accepts as boolean);
        assertStrictEquals(out.hint, original, before);
        assertEquals(out.guidanceOnly, false, before);
      }
    }
    assertEquals(JSON.stringify(original), before);
  }
});
