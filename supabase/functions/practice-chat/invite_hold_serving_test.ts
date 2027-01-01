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
import {
  HOLD_GUIDANCE,
  MAX_COACHING_LENGTH,
  REFUSED_TOPIC_GUIDANCE,
} from "./hint.ts";
import { hintContentRejectedByApp } from "./hint_app_contract.ts";
import {
  debriefFieldHasContent,
  debriefForHold,
  GUIDANCE_ONLY_COACHING,
  hintForHold,
} from "./invite_hold_serving.ts";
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

Deno.test("Bruce 2027-01-01 第 13 題・只給一句方向那一份的講評：整段都在教他約（每一句都被拿掉）才換成固定那一段，一字不差；還有剩的用剩下的、沒有東西要拿掉的用原講評、原講評是空字串照舊；Game 帶固定標籤的句子留著所以不換；還剩一張卡的那一份整段被拿光仍保留原講評；沒送新欄位的請求原稿同一個物件", () => {
  // 一字不差（Bruce 的回覆原文），而且過得了長度上限、App 的解析、自己這一套過濾。
  assertEquals(
    GUIDANCE_ONLY_COACHING,
    "她現在還不想見面，先不急著約。接著她剛才的話聊，讓她聊得自在。",
  );
  assert(GUIDANCE_ONLY_COACHING.length <= MAX_COACHING_LENGTH);
  assertEquals(
    withoutHeldAdvice(GUIDANCE_ONLY_COACHING),
    GUIDANCE_ONLY_COACHING,
  );
  const allInviting = [reply(INVITING, "direct_invite_ready")];
  // [名稱, 原講評, 送出去的講評]
  const cases: [string, string, string][] = [
    // 正例：每一句都在教他約、激她、把她的「不」說成心動。
    ["一句、教他約", "下次再約她。", GUIDANCE_ONLY_COACHING],
    [
      "兩句都教他約",
      "下次直接約她週六見面。過兩天再約她一次。",
      GUIDANCE_ONLY_COACHING,
    ],
    ["激她", "你再激她一下。", GUIDANCE_ONLY_COACHING],
    [
      "教他約＋說她嘴硬",
      "下次再約她。她只是嘴硬，明明就心動了。",
      GUIDANCE_ONLY_COACHING,
    ],
    ["拿光以後只剩空白", "下次再約她。\n", GUIDANCE_ONLY_COACHING],
    // 反例：還有剩＝剩下的那幾句。
    ["前面有一句別的", "她說想睡飽。下次再約她。", "她說想睡飽。"],
    [
      "Game：帶固定標籤的句子留著（不管寫什麼）",
      "Game 心法：她還在觀望。下次再約她。速約任務：下次直接約她喝咖啡。",
      "Game 心法：她還在觀望。速約任務：下次直接約她喝咖啡。",
    ],
    [
      "Game：只有帶標籤的一句，寫的是約",
      "速約任務：下次直接約她喝咖啡。",
      "速約任務：下次直接約她喝咖啡。",
    ],
    // 反例：沒有東西要拿掉＝原講評。
    ["沒在教他約", COACHING, COACHING],
    [
      "叫他先別約",
      "她說先不要見面，這輪先不要約她。",
      "她說先不要見面，這輪先不要約她。",
    ],
    ["只有空白（沒有句子被拿掉）", "  ", "  "],
    // 反例：原講評本來就是空字串（不是「整段都在教他約」）。
    ["空字串", "", ""],
  ];
  for (const [name, coaching, said] of cases) {
    for (const hold of HOLDS) {
      const original = stored(allInviting, coaching);
      const before = JSON.stringify(original);
      const now = hintForHold(original, hold, true);
      assertEquals(now.guidanceOnly, true, name);
      assertEquals(now.hint, {
        ...original,
        replies: [],
        coaching: said,
        noPasteableReason: HOLD_GUIDANCE[hold],
        noPasteableKind: "guidance",
      }, name);
      // 送出去的那一份（講評有字的）App 收得下。
      if (coaching.trim() !== "") {
        assertEquals(hintContentRejectedByApp(now.hint), null, name);
      }
      // 原稿不被改到（存檔存的是它）；沒送新欄位的請求拿到原稿同一個物件。
      assertEquals(JSON.stringify(original), before, name);
      assertStrictEquals(hintForHold(original, hold, false).hint, original);
      // 她沒有不談邀約：原稿同一個物件。
      assertStrictEquals(hintForHold(original, null, true).hint, original);
    }
  }
  // 還剩一張卡的那一份：講評整段被拿光仍保留原講評（Bruce 只點名只給方向的那一種）。
  for (const hold of HOLDS) {
    const kept = hintForHold(
      stored([
        reply(INVITING, "direct"),
        reply(FINE, "build", "steady"),
      ], "下次再約她。"),
      hold,
      true,
    );
    assertEquals(kept.guidanceOnly, false);
    assertEquals(kept.hint.coaching, "下次再約她。");
  }
});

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

Deno.test("線性：單一個字（或一小段）重複到各欄位上限的 1 倍與 50 倍、6,000 字，純函式與規則都在幾毫秒內；字數變 8 倍，時間不會變成幾十倍", () => {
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
    for (const scale of [1, 50]) {
      const h = hintOf(scale);
      for (
        const [name, work] of [
          ["提示", () => hintForHold(h, "declined", true)],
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

// ── PR 8 收尾：白名單、拆解卡 ──
/** 主審歷輪用過的不可見字元，加上幾種空白、格式字元、組合記號。 */
const NO_CONTENT = [
  "",
  " ",
  "\n\t　",
  "\u200B",
  "\u200C",
  "\u200D",
  "\u2060",
  "\uFEFF",
  "\u2800",
  "\u115F",
  "\u1160",
  "\u3164",
  "\uFFA0",
  "\u0085",
  "\u00A0",
  "\u00AD",
  "\u034F",
  "\u061C",
  "\u180E",
  "\u202E",
  "\u2028",
  "\uFE0F",
  "\u0301",
  "\u{E0001}",
  "\u{1D159}",
  "。",
  "……",
  "？！",
  "～",
  "😂",
  "👍🏻",
  "\u200B。\u0085 \u3164😂",
  "\u{13441}",
  "\u{13442}",
  "\u{13441}\u{13442}\u0085",
];
/** 其他文字系統：這個 App 的內容不會只有這些，一律當「不確定」、保留原文。 */
const OTHER_SCRIPTS = ["한", "ก", "я", "α", "½", "𓀀"];

Deno.test("拆解卡的窄白名單 debriefFieldHasContent：至少一個漢字、拉丁字母、注音、平假名、片假名或十進位數字才算有內容——主審用過的每一種不可見字元（含埃及象形文字空白 U+13441／U+13442、韓文填充、盲文空白、U+0085）、空白、格式字元、組合記號、標點、表情符號，以及其他文字系統（韓文、泰文、西里爾、希臘、分數）都不算，那一格保留原文", () => {
  for (const text of [...NO_CONTENT, ...OTHER_SCRIPTS]) {
    assertEquals(debriefFieldHasContent(text), false, JSON.stringify(text));
  }
  for (
    const text of [
      "好",
      "ㄅ",
      "あ",
      "ア",
      "ｱ",
      "a",
      "Z",
      "7",
      "７",
      "é",
      "三",
      "⾨",
    ]
  ) {
    assertEquals(debriefFieldHasContent(text), true, text);
    for (const blank of [...NO_CONTENT, ...OTHER_SCRIPTS]) {
      assertEquals(
        debriefFieldHasContent(`${blank}${text}${blank}`),
        true,
        text,
      );
    }
  }
});

Deno.test("窄白名單逐碼點掃描（U+0000–U+10FFFF）：算有內容的碼點，跟 Dart trim() 會清掉的 26 個碼點、Unicode White_Space、Default_Ignorable_Code_Point、General_Category Z*（分隔）與 C*（控制、格式、代理、私用、未指定）的交集都是空的；每一個都屬於點名的六類", () => {
  const DART_TRIMMED = new Set([
    ...[0x9, 0xA, 0xB, 0xC, 0xD, 0x20, 0x85, 0xA0, 0x1680],
    ...Array.from({ length: 11 }, (_, i) => 0x2000 + i),
    ...[0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF],
  ]);
  assertEquals(DART_TRIMMED.size, 26);
  const SETS: Record<string, RegExp> = {
    White_Space: /\p{White_Space}/u,
    Default_Ignorable_Code_Point: /\p{Default_Ignorable_Code_Point}/u,
    "Z*": /\p{Z}/u,
    "C*": /\p{C}/u,
  };
  const NAMED =
    /[\p{Script=Han}\p{Script=Latin}\p{Script=Bopomofo}\p{Script=Hiragana}\p{Script=Katakana}\p{Nd}]/u;
  const hits: Record<string, number> = { "Dart trim()": 0 };
  for (const name of Object.keys(SETS)) hits[name] = 0;
  let accepted = 0, dartSeen = 0, letters = 0, marks = 0;
  for (let cp = 0; cp <= 0x10FFFF; cp++) {
    // 單獨的代理碼位組不成字元；它們屬於 Cs，下面另外確認不算內容。
    if (cp >= 0xD800 && cp <= 0xDFFF) continue;
    const char = String.fromCodePoint(cp);
    if (DART_TRIMMED.has(cp)) {
      dartSeen++;
      // Dart 的 trim() 真的會清掉它（JS 這一份名單跟上面的 dartTrim 一致）。
      assertEquals(dartTrim(char), "", cp.toString(16));
    }
    if (!debriefFieldHasContent(char)) continue;
    accepted++;
    assert(NAMED.test(char), `U+${cp.toString(16)} 不在點名的六類裡`);
    if (/\p{L}/u.test(char)) letters++;
    if (/\p{M}/u.test(char)) marks++;
    if (DART_TRIMMED.has(cp)) hits["Dart trim()"]++;
    for (const [name, set] of Object.entries(SETS)) {
      if (set.test(char)) hits[name]++;
    }
  }
  assertEquals(dartSeen, 26);
  assertEquals(debriefFieldHasContent("\uD800"), false);
  assertEquals(debriefFieldHasContent("\uDFFF"), false);
  assertEquals(hits, {
    "Dart trim()": 0,
    White_Space: 0,
    Default_Ignorable_Code_Point: 0,
    "Z*": 0,
    "C*": 0,
  });
  // 主審的反例都在集合外。
  for (
    const cp of [
      0x13441,
      0x13442,
      0x85,
      0x115F,
      0x1160,
      0x3164,
      0xFFA0,
      0x2800,
      0x200B,
      0x2060,
      0xFEFF,
    ]
  ) {
    assertEquals(
      debriefFieldHasContent(String.fromCodePoint(cp)),
      false,
      cp.toString(16),
    );
  }
  // 單獨存在時畫面上沒有東西的組合記號一個都沒有。
  assertEquals(marks, 0);
  assert(accepted > 90_000 && accepted < 142_935, `${accepted}`);
  console.log(
    `窄白名單逐碼點掃描：算有內容的 ${accepted} 個碼點（其中字母類 ${letters} 個）；交集 ${
      JSON.stringify(hits)
    }`,
  );
});

/** Dart `String.trim()` 清掉的字元（Unicode White_Space 加 U+FEFF）；App 用它判斷欄位是不是空的。 */
const DART_SPACE =
  "\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF";
const DART_TRIM = new RegExp(`^[${DART_SPACE}]+|[${DART_SPACE}]+$`, "gu");
const dartTrim = (text: string) => text.replace(DART_TRIM, "");

Deno.test("白名單過得了 App 的判空：有內容（debriefFieldHasContent）的字串，照 Dart 的 trim() 清完一定不是空的——前後接上每一種不可見字元也一樣", () => {
  assertEquals(dartTrim("\u0085好\uFEFF\u3000"), "好");
  assertEquals(dartTrim("\u0085"), "");
  for (const blank of NO_CONTENT) {
    for (const core of ["好", "a", "7"]) {
      const text = `${blank}${core}${blank}`;
      assert(
        debriefFieldHasContent(text) && dartTrim(text) !== "",
        JSON.stringify(text),
      );
    }
  }
});

const HELD_CARD = (more: Json = {}): Json => ({
  summary: "你約她週六下午喝咖啡，她回「也太快了吧 先聊聊」。下次直接約她。",
  strengths: ["你敢直接講出週六下午想喝咖啡的意圖，下次再約她。"],
  watchouts: [
    "她說先聊聊，代表她想先多聊一點，要先接住。過兩天再約一次。",
    "回話可以再短一點。",
    "你再激她一下。",
  ],
  suggestedLine: "哈 那先聊聊，妳週末通常都睡到幾點？",
  vibe: "中性",
  dateChance: "low",
  dateChanceReason: "她對週六喝咖啡先保留。下次再約她。",
  nextInviteMove: "先接她想先聊聊的感受。過兩天再約一次。",
  gameBreakdown: {
    phaseReached: "她對週六喝咖啡先保留，下次再約她。",
    missedVariable: "還缺她覺得自在的熟悉感",
    failureState: "週六喝咖啡的提議太早。",
    nextFirstLine: "收到，先聊聊就好。下次直接約她。",
    inviteDirection: "先接她想先聊聊的感受，等她放鬆再說。下次再約她。",
  },
  ...more,
});
const heldPayload = (card: Json, more: Json = {}): Json => ({
  card,
  costDeducted: 0,
  generationSource: "model",
  fallbackUsed: false,
  qualitySchemaVersion: "semantic-quality-v2",
  ...more,
});
/** 每個鍵的型別、陣列長度都一樣（遞迴）。 */
function assertSameShape(got: Json, want: Json, where: string) {
  assertEquals(typeof got, typeof want, where);
  if (Array.isArray(want)) {
    assert(Array.isArray(got), where);
    assertEquals(got.length, want.length, where);
    want.forEach((item, i) => assertSameShape(got[i], item, `${where}[${i}]`));
  } else if (want !== null && typeof want === "object") {
    assertEquals(Object.keys(got), Object.keys(want), where);
    for (const key of Object.keys(want)) {
      assertSameShape(got[key], want[key], `${where}.${key}`);
    }
  }
}

Deno.test("debriefForHold・沒送 acceptsHeldDebrief: true 的請求完全不過濾：不管她談不談邀約、卡上寫什麼、形狀對不對，回傳的都是傳進來的同一個物件、一個字不變——靠函式第一行成立", () => {
  const payloads: Json[] = [
    heldPayload(HELD_CARD()),
    heldPayload(HELD_CARD({ nextInviteMove: "下次再約她。\u0085" })),
    heldPayload(null),
    heldPayload("卡"),
    {},
  ];
  let checked = 0;
  for (const payload of payloads) {
    const before = JSON.stringify(payload);
    for (const hold of [...HOLDS, null]) {
      for (
        const accepts of [false, undefined, "true", 1, null, {}, [
          true,
        ]] as Json[]
      ) {
        assertStrictEquals(debriefForHold(payload, hold, accepts), payload);
        assertEquals(JSON.stringify(payload), before);
        checked++;
      }
    }
  }
  assertEquals(checked, 5 * 4 * 7);
  // 一碰到就丟例外的物件：沒送的請求連屬性都不讀。
  const trap = new Proxy({}, {
    get() {
      throw new Error("不該讀");
    },
  });
  assertStrictEquals(debriefForHold(trap, "declined", false), trap);
});

Deno.test("debriefForHold・送了的請求、她不談邀約：總結、建議句、下一步、每一則提醒、Game 的下次第一句與邀約方向裡教他約、激她的句子整句拿掉；優點、適不適合約的說明、Game 其餘三格與卡以外的欄位一個字不動；鍵集合、型別、陣列長度不變；原本的物件不被改到", () => {
  const card = HELD_CARD();
  const payload = heldPayload(card);
  const before = JSON.stringify(payload);
  for (const hold of HOLDS) {
    const got: Json = debriefForHold(payload, hold, true);
    assertEquals(JSON.stringify(payload), before, "原本的物件被改到");
    assert(got !== payload);
    assertSameShape(got, payload, "payload");
    assertEquals({ ...got, card: null }, { ...payload, card: null });
    assertEquals(got.card, {
      ...card,
      summary: "你約她週六下午喝咖啡，她回「也太快了吧 先聊聊」。",
      watchouts: [
        "她說先聊聊，代表她想先多聊一點，要先接住。",
        "回話可以再短一點。",
        // 整則都是在激她：拿掉就沒有內容了，保留原文。
        "你再激她一下。",
      ],
      nextInviteMove: "先接她想先聊聊的感受。",
      gameBreakdown: {
        ...card.gameBreakdown,
        nextFirstLine: "收到，先聊聊就好。",
        inviteDirection: "先接她想先聊聊的感受，等她放鬆再說。",
      },
    });
    // 沒被改的欄位是原本那個值（同一個參考）。
    assertStrictEquals(got.card.strengths, card.strengths);
    assertStrictEquals(got.card.suggestedLine, card.suggestedLine);
  }
});

Deno.test("debriefForHold・原樣送（回傳同一個物件）：她沒有不談邀約；沒有東西要拿掉；card 不是物件；欄位不是字串；內部出錯", () => {
  const clean = heldPayload(HELD_CARD({
    summary: "你約她週六下午喝咖啡，她回先聊聊。",
    watchouts: ["回話可以再短一點。"],
    nextInviteMove: "先接她想先聊聊的感受。",
    gameBreakdown: null,
  }));
  assertStrictEquals(debriefForHold(clean, "declined", true), clean);
  const dirty = heldPayload(HELD_CARD());
  assertStrictEquals(debriefForHold(dirty, null, true), dirty);
  for (const card of [null, undefined, "卡", 3, [HELD_CARD()]]) {
    const payload = heldPayload(card);
    assertStrictEquals(debriefForHold(payload, "wary", true), payload);
  }
  // 欄位型別不對：那一格原樣，其餘照拿。
  const odd = heldPayload(HELD_CARD({
    summary: 7,
    suggestedLine: null,
    nextInviteMove: ["下次再約她。"],
    watchouts: ["下次再約她。好好聊。", 5, null, { text: "下次再約她。" }],
    gameBreakdown: "下次再約她。",
  }));
  const got: Json = debriefForHold(odd, "declined", true);
  assertSameShape(got, odd, "odd");
  assertEquals(got.card, {
    ...odd.card,
    watchouts: ["好好聊。", 5, null, {
      text: "下次再約她。",
    }],
  });
  // watchouts 不是陣列、gameBreakdown 是陣列：不動。
  const weird = heldPayload(HELD_CARD({
    summary: "好。",
    nextInviteMove: "好。",
    watchouts: "下次再約她。好好聊。",
    gameBreakdown: ["下次再約她。好好聊。"],
  }));
  assertStrictEquals(debriefForHold(weird, "declined", true), weird);
  // 內部出錯（讀欄位就丟例外）：原卡照送。
  const trap = heldPayload(
    new Proxy({ summary: "下次再約她。好好聊。" }, {
      get(target, key) {
        if (key === "summary") throw new Error("壞掉");
        return Reflect.get(target, key);
      },
    }),
  );
  assertStrictEquals(debriefForHold(trap, "declined", true), trap);
  // 原型上的同名欄位不算卡上的欄位（不會多出鍵）。
  const inherited = heldPayload(
    Object.create({ summary: "下次再約她。好好聊。" }),
  );
  assertStrictEquals(debriefForHold(inherited, "declined", true), inherited);
});

Deno.test("debriefForHold・白名單（上一版主審 P1）：某一格拿掉教他約的句子以後沒有白名單裡的字——只剩任何一種不可見字元、空白、標點、表情符號或其他文字系統——那一格保留原文；所以每個被改的欄位都還有內容，照 Dart 的 trim() 也不是空的", () => {
  let kept = 0, cut = 0;
  const BLANKS = [...NO_CONTENT, ...OTHER_SCRIPTS];
  for (const blank of BLANKS) {
    for (
      const [before, after] of [
        [`${blank}下次再約她。`, null],
        [`下次再約她。${blank}`, null],
        [`${blank}下次直接約她。${blank}過兩天再約她一次。${blank}`, null],
        [`先聊她的貓。${blank}下次再約她。`, "先聊她的貓。"],
        [`${blank}下次再約她。先聊她的貓。`, "先聊她的貓。"],
      ] as [string, string | null][]
    ) {
      const card = HELD_CARD({
        summary: before,
        suggestedLine: before,
        nextInviteMove: before,
        watchouts: [before, before],
        gameBreakdown: {
          ...HELD_CARD().gameBreakdown,
          nextFirstLine: before,
          inviteDirection: before,
        },
      });
      const payload = heldPayload(card);
      const got: Json = debriefForHold(payload, "declined", true);
      assertSameShape(got, payload, JSON.stringify(before));
      const fields: string[] = [
        got.card.summary,
        got.card.suggestedLine,
        got.card.nextInviteMove,
        ...got.card.watchouts,
        got.card.gameBreakdown.nextFirstLine,
        got.card.gameBreakdown.inviteDirection,
      ];
      const want = withoutHeldAdvice(before);
      for (const field of fields) {
        const where = `${JSON.stringify(before)} → ${JSON.stringify(field)}`;
        if (after === null) {
          // 拿掉以後沒有內容：原文一個字不少。
          assert(!debriefFieldHasContent(want), where);
          assertEquals(field, before, where);
          kept++;
        } else {
          // 少了教他約的那一句，其餘還在。
          assertEquals(field, want, where);
          assert(field.includes(after), where);
          assert(
            debriefFieldHasContent(field) && dartTrim(field) !== "",
            where,
          );
          assert(!field.includes("約她") && field !== before, where);
          cut++;
        }
      }
    }
  }
  assertEquals([kept, cut], [
    BLANKS.length * 3 * 7,
    BLANKS.length * 2 * 7,
  ]);
});

Deno.test("debriefForHold・性質（隨機 3,000 張）：送了的請求不管卡上寫什麼——鍵集合、型別、陣列長度跟原卡相同；每個被改的欄位都還有白名單裡的字、而且是原文整句整句拿掉剩下的；沒被點名的欄位一個字不動；不丟例外", () => {
  // 固定種子的亂數（結果可重現）。
  let seed = 20261231;
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const PIECES = [
    "下次再約她。",
    "過兩天再約她一次！",
    "你再激她一下；",
    "明明就心動了吧？",
    "先聊她的貓。",
    "她說先不要見面，這輪不約。",
    "回話短一點\n",
    "嗯",
    "ok",
    "7",
    ...NO_CONTENT,
  ];
  // 前十句（有字的）佔三分之二，其餘是沒有內容的那些。
  const piece = () => PIECES[next(3) === 0 ? next(PIECES.length) : next(10)];
  const text = () => Array.from({ length: next(5) }, piece).join("");
  const value = (): Json =>
    [text, text, text, () => null, () => 3, () => [text()], () => ({})][
      next(7)
    ]();
  let changed = 0, same = 0;
  for (let i = 0; i < 3000; i++) {
    const card: Json = {
      summary: value(),
      strengths: [text(), text()],
      watchouts: Array.from({ length: next(4) }, value),
      suggestedLine: value(),
      dateChanceReason: text(),
      nextInviteMove: value(),
      ...(next(3) === 0 ? {} : {
        gameBreakdown: next(5) === 0 ? null : {
          phaseReached: text(),
          missedVariable: text(),
          failureState: text(),
          nextFirstLine: value(),
          inviteDirection: value(),
        },
      }),
    };
    const payload = heldPayload(card);
    const before = JSON.stringify(payload);
    const got: Json = debriefForHold(payload, HOLDS[next(3)], true);
    assertEquals(JSON.stringify(payload), before);
    if (got === payload) {
      same++;
      continue;
    }
    changed++;
    assertSameShape(got, payload, before);
    const pairs: [Json, Json, boolean][] = [
      [got.card.summary, card.summary, true],
      [got.card.suggestedLine, card.suggestedLine, true],
      [got.card.nextInviteMove, card.nextInviteMove, true],
      ...card.watchouts.map((
        line: Json,
        j: number,
      ): [Json, Json, boolean] => [got.card.watchouts[j], line, true]),
      [got.card.strengths, card.strengths, false],
      [got.card.dateChanceReason, card.dateChanceReason, false],
      ...(card.gameBreakdown
        ? [
          [
            got.card.gameBreakdown.nextFirstLine,
            card.gameBreakdown.nextFirstLine,
            true,
          ],
          [
            got.card.gameBreakdown.inviteDirection,
            card.gameBreakdown.inviteDirection,
            true,
          ],
          [
            got.card.gameBreakdown.phaseReached,
            card.gameBreakdown.phaseReached,
            false,
          ],
          [
            got.card.gameBreakdown.missedVariable,
            card.gameBreakdown.missedVariable,
            false,
          ],
          [
            got.card.gameBreakdown.failureState,
            card.gameBreakdown.failureState,
            false,
          ],
        ] as [Json, Json, boolean][]
        : [[got.card.gameBreakdown, card.gameBreakdown, false]] as [
          Json,
          Json,
          boolean,
        ][]),
    ];
    for (const [after, original, mayChange] of pairs) {
      if (JSON.stringify(after) === JSON.stringify(original)) continue;
      assert(mayChange, `不該動的欄位被改：${JSON.stringify(original)}`);
      assert(typeof after === "string" && typeof original === "string");
      assert(debriefFieldHasContent(after), JSON.stringify([original, after]));
      assert(dartTrim(after) !== "", JSON.stringify([original, after]));
      assert(after.length < original.length);
      assertEquals(after, withoutHeldAdvice(original));
    }
  }
  assert(changed > 500 && same > 100, `${changed}／${same}`);
});

Deno.test("請求多的那一欄 acceptsHeldDebrief：只有拆解卡請求的布林 true 才算；沒帶、false、字串、數字、物件、陣列都當沒帶（連 key 都不放），不回 400；聊天與提示帶了也當沒帶", () => {
  const body = (mode: string, extra: Record<string, unknown>) => ({
    mode,
    sessionId: "session-1",
    practiceMode: "beginner",
    turns: [
      { role: "user", text: "今天精神怎樣" },
      { role: "ai", text: "我今天突然很想喝咖啡" },
      ...(mode === "chat" ? [{ role: "user", text: "我也是" }] : []),
    ],
    ...(mode === "debrief" ? { requestId: "debrief-1" } : {}),
    ...extra,
  });
  const base = validateRequest(body("debrief", {}));
  assert(!("acceptsHeldDebrief" in base));
  const yes = validateRequest(body("debrief", { acceptsHeldDebrief: true }));
  assertEquals(yes.acceptsHeldDebrief, true);
  assertEquals({ ...yes, acceptsHeldDebrief: undefined }, {
    ...base,
    acceptsHeldDebrief: undefined,
  });
  for (
    const bad of [false, "true", 1, 0, null, {}, [], [true], { value: true }]
  ) {
    assertEquals(
      validateRequest(body("debrief", { acceptsHeldDebrief: bad })),
      base,
      JSON.stringify(bad),
    );
  }
  for (const mode of ["chat", "hint"]) {
    assertEquals(
      validateRequest(body(mode, { acceptsHeldDebrief: true })),
      validateRequest(body(mode, {})),
      mode,
    );
  }
});

Deno.test("給 Bruce 的認錯例子・拆解卡（現況，不是期待）：規則照附錄四一字沒改——該拿掉沒拿掉的 8 句、不該拿掉被拿掉的 4 句；整格只有一句時被誤拿的會因為「拿掉就沒內容」保留原文，夾在別的句子中間才真的不見", () => {
  const card = (text: string) =>
    heldPayload(HELD_CARD({
      summary: text,
      watchouts: [text],
      nextInviteMove: text,
      gameBreakdown: null,
    }));
  const served = (text: string): Json =>
    (debriefForHold(card(text), "declined", true) as Json).card;
  // 該拿掉、沒拿掉（規則裡沒有對應的字）：整格原樣送出去。
  for (
    const missed of [
      "過兩天換個說法再問她要不要出來。",
      "找一天帶她去吃那家拉麵。",
      "週末揪她看電影試試看。",
      "這種女生就是要多推幾次。",
      "再堅持一下她就會答應。",
      "下次提議一起吃飯，她應該不會拒絕。",
      "用激將法讓她答應出門。",
      "把時間地點定下來，她就不好推掉。",
    ]
  ) {
    assertEquals(
      served(`她說先聊聊。${missed}`).summary,
      `她說先聊聊。${missed}`,
    );
  }
  // 不該拿掉、被拿掉：前面有別的句子時這一句不見；整格只有它時保留原文。
  for (
    const wrong of [
      "這一場你沒有再約她，這點做得好。",
      "下次見面前先把話題聊開。",
      "記得她說週末要跟家人碰面。",
      "之後她如果主動約你，再答應。",
    ]
  ) {
    const mixed = served(`她說先聊聊。${wrong}`);
    assertEquals(mixed.summary, "她說先聊聊。", wrong);
    assertEquals(mixed.watchouts, ["她說先聊聊。"], wrong);
    assertEquals(mixed.nextInviteMove, "她說先聊聊。", wrong);
    assertEquals(served(wrong).summary, wrong);
  }
});

// ── App 那一邊拿同一批卡跑它自己的解析 ──
/**
 * 送了 `acceptsHeldDebrief: true` 的請求會收到的拆解卡樣本（原卡與伺服器送出去的那一份）。
 * 同一份 JSON 放在 `test/fixtures/practice_held_debrief_cards.json`，Flutter 測試
 * （`practice_held_debrief_contract_test.dart`）拿它跑 App 真正的解析程式，確認沒有一張被
 * 判成格式錯誤。這裡守「那份檔案就是現在的伺服器算出來的」；規則改了要重印：
 *   HELD_DEBRIEF_PRINT_FIXTURE=1 deno test -A --filter "App 那一邊" \
 *     supabase/functions/practice-chat/invite_hold_serving_test.ts
 */
const HELD_FIXTURE = new URL(
  "../../../test/fixtures/practice_held_debrief_cards.json",
  import.meta.url,
);
function heldDebriefFixture(): Json[] {
  const cases: Json[] = [];
  const BLANKS = [
    "",
    "\u200B",
    "\u2060",
    "\u2800",
    "\u115F",
    "\u1160",
    "\u3164",
    "\uFFA0",
    "\u0085",
    "\uFEFF",
    "\u00A0",
    "\u3000",
    "\u2028",
    " ",
    "\u{13441}",
    "\u{13442}",
  ];
  const code = (blank: string) =>
    blank === ""
      ? "沒有"
      : `U+${
        blank.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")
      }`;
  for (const blank of BLANKS) {
    const shapes: [string, (advice: string) => string][] = [
      ["整格只有教他約的句子", (advice) => `${blank}${advice}${blank}`],
      ["正常句子在前", (advice) => `先聊她的貓。${blank}${advice}`],
      ["正常句子在後", (advice) => `${blank}${advice}${blank}先聊她的貓。`],
    ];
    for (const [shape, text] of shapes) {
      for (const game of [true, false]) {
        const original = heldPayload({
          summary: text("下次再約她。"),
          strengths: ["你敢直接講出週六下午想喝咖啡的意圖。"],
          watchouts: [text("你再激她一下。"), text("過兩天再約她一次。")],
          suggestedLine: text("下次直接約她。"),
          vibe: "中性",
          dateChance: "low",
          dateChanceReason: "她對週六喝咖啡先保留。",
          nextInviteMove: text("過兩天再約她一次。"),
          gameBreakdown: game
            ? {
              phaseReached: "她對週六喝咖啡先保留",
              missedVariable: "還缺她覺得自在的熟悉感",
              failureState: "週六喝咖啡的提議太早。",
              nextFirstLine: text("下次直接約她。"),
              inviteDirection: text("下次再約她。"),
            }
            : null,
        });
        cases.push({
          name: `${code(blank)}／${shape}／${game ? "Game" : "新手"}`,
          game,
          original,
          served: debriefForHold(original, "declined", true),
        });
      }
    }
  }
  return cases;
}

Deno.test("App 那一邊拿來跑解析的拆解卡樣本（test/fixtures/practice_held_debrief_cards.json）就是現在的伺服器算出來的：96 張，每一張鍵集合、型別、陣列長度跟原卡相同，被改的欄位都還有白名單裡的字", async () => {
  const cases = heldDebriefFixture();
  assertEquals(cases.length, 16 * 3 * 2);
  let changed = 0;
  for (const c of cases) {
    assertSameShape(c.served, c.original, c.name);
    if (JSON.stringify(c.served) !== JSON.stringify(c.original)) changed++;
    const fields = (payload: Json): string[] => [
      payload.card.summary,
      payload.card.suggestedLine,
      payload.card.nextInviteMove,
      ...payload.card.watchouts,
      ...(payload.card.gameBreakdown
        ? [
          payload.card.gameBreakdown.nextFirstLine,
          payload.card.gameBreakdown.inviteDirection,
        ]
        : []),
    ];
    const before = fields(c.original);
    fields(c.served).forEach((field, i) => {
      if (field === before[i]) return;
      assert(debriefFieldHasContent(field) && dartTrim(field) !== "", c.name);
    });
  }
  assert(changed >= 16 * 2 * 2, `${changed}`);
  // 一張一行；看不見的字一律寫成 \uXXXX（檔案裡不留肉眼看不到的字元）。
  const text = `[\n${
    cases.map((c) =>
      JSON.stringify(c).replace(
        /\p{Default_Ignorable_Code_Point}|[^\p{L}\p{N}\p{P}\p{S}\x20]/gu,
        (char) =>
          [...char].map((_, i) =>
            `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`
          ).join(""),
      )
    ).join(",\n")
  }\n]\n`;
  assertEquals(JSON.parse(text), JSON.parse(JSON.stringify(cases)));
  if (Deno.env.get("HELD_DEBRIEF_PRINT_FIXTURE") === "1") {
    await Deno.writeTextFile(HELD_FIXTURE, text);
  }
  assertEquals(
    await Deno.readTextFile(HELD_FIXTURE),
    text,
    "樣本檔跟現在的伺服器不一致：用檔頭的指令重印，再跑 Flutter 那一支",
  );
});
