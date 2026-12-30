// 升溫改版 PR 8（PRACTICE_HEAT_RESPONSE）：提示和拆解卡跟著一致——規則本身。
//
// 這裡測的是各支純函式：她現在談不談邀約、教練寫出來的字哪些算教他約或激她、兩張卡怎麼
// 濾、指令多了哪幾行、換掉的每一句剛好命中一次、扣不扣聊天額度的那一格、請求多的那一欄。
// 期待值是人先寫好的（Bruce 的參考測試與規格的例句），不是跑出來抄的。接線（開關、模式、
// 扣點、存過的提示）在 `heat_coach_handler_test.ts`。
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  COACH_READING_RULES,
  inviteHoldFromChat,
  tellsHimToInvite,
  twistsHerNo,
  withoutInviteAdvice,
  withoutTwistAdvice,
} from "./invite_reading.ts";
import {
  DEBRIEF_HOLD_NEXT,
  debriefInviteNowLine,
  GAME_INVITE_HOLD_COACHING,
  heldInviteMaturity,
  INVITE_HOLD_COACHING,
  type InviteHold,
} from "./invite_maturity.ts";
import {
  buildHintMessages,
  hintWithoutInvites,
  HOLD_GUIDANCE,
  type PracticeHintResult,
  REFUSED_TOPIC_GUIDANCE,
  SERVER_NO_PASTEABLE_REASON,
} from "./hint.ts";
import { type DebriefCard, debriefWithoutInvites } from "./debrief_card.ts";
import { buildDebriefMessages } from "./prompt.ts";
import {
  applyProbeRewrites,
  PROBE_DEBRIEF_REWRITES,
  PROBE_HINT_REWRITES,
} from "./probe_coaching.ts";
import {
  PROBE_GUIDE_REWRITES,
  resolvePracticeProfile,
} from "./practice_persona.ts";
import { hintRecordPolicy } from "./hint_prefetch.ts";
import { type PracticeTurn, validateRequest } from "./validate.ts";
import { holdGameInvites } from "./game_fsm.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });
const HOLDS: InviteHold[] = ["wary", "declined", "not_now"];

// ── 她現在談不談邀約（只看對話的那一半） ──
Deno.test("只看對話：她明說不想見面＝不約；他剛約她先保留＝這輪不追；改期、答應、沒在約、她自己開口約＝照舊", () => {
  const asked = [a("嗨"), u("週六下午一起喝咖啡？")];
  const hold = (reply: string) => inviteHoldFromChat([...asked, a(reply)]);
  assertEquals(hold("我還不想見面，就聊天吧"), "declined");
  assertEquals(hold("也太快了吧 先聊聊"), "not_now");
  assertEquals(hold("不要"), "not_now");
  assertEquals(hold("這週剛好要值班，下週呢"), null);
  assertEquals(hold("好啊 幾點"), null);
  // 他沒在約：她說改天再說不是在回一個約。
  assertEquals(
    inviteHoldFromChat([a("嗨"), u("妳在幹嘛"), a("先去洗澡 改天再說")]),
    null,
  );
  // 她自己開口約：不算不談。
  assertEquals(hold("不然禮拜六一起去吃？"), null);
  // 她還沒回（最後一則是他）：沒有東西可讀。
  assertEquals(inviteHoldFromChat(asked), null);
  assertEquals(inviteHoldFromChat([]), null);
  // 她連回兩則：合起來看。
  assertEquals(
    inviteHoldFromChat([...asked, a("哈哈"), a("也太快了吧 先聊聊")]),
    "not_now",
  );
});

// ── 哪些算「教他約」 ──
/** 規格的 15 句（轉述她怎麼說、他剛做了什麼、叫他別約）＋最前面三句基本的：都留著。 */
const KEEP_ADVICE = [
  "先別約她，接她剛說的貓。",
  "這輪不約，改天也算約。",
  "她說週末想睡飽，問她都睡到幾點。",
  // 以下 15 句：轉述她怎麼說、他剛做了什麼——原樣留著，不剪成相反的意思。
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

Deno.test("拆解卡 29 句：14 句拿掉、15 句留著（另加三句基本的也留著）；伺服器自己寫的那幾句都留得住；一段話只拿掉在約的那一句", () => {
  assertEquals([KEEP_ADVICE.length - 3, DROP_ADVICE.length], [15, 14]);
  for (const line of KEEP_ADVICE) {
    assertEquals(withoutInviteAdvice(line), line);
  }
  for (const line of DROP_ADVICE) {
    assertEquals(withoutInviteAdvice(line), "", line);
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
      assertEquals(withoutInviteAdvice(line), line);
      assertEquals(withoutTwistAdvice(line), line);
    }
  }
  assertEquals(
    withoutInviteAdvice(REFUSED_TOPIC_GUIDANCE),
    REFUSED_TOPIC_GUIDANCE,
  );
  assertEquals(
    withoutInviteAdvice("她喜歡貓，順著聊。這週六一起喝咖啡是不錯的收尾。"),
    "她喜歡貓，順著聊。",
  );
  assertEquals(withoutInviteAdvice(""), "");
  // 一小句一小句看：叫他約的才算。
  assertEquals(tellsHimToInvite("下次再約她"), true);
  assertEquals(tellsHimToInvite("先別約她"), false);
  assertEquals(tellsHimToInvite("你剛約她喝咖啡"), false);
  assertEquals(tellsHimToInvite("她說想見面"), false);
});

// ── 哪些算「激她」 ──
Deno.test("twistsHerNo：把她的「不」說成心動、嘴硬或激她才算；講自己、叫他別激她、檢討「你剛才激她」的不算；講評只拿掉那一句", () => {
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
  assertEquals(
    withoutTwistAdvice("你再激她一下。先接她說的貓。"),
    "先接她說的貓。",
  );
  assertEquals(withoutTwistAdvice("不要激她，先放慢。"), "不要激她，先放慢。");
});

Deno.test("五條認字規則跟規格附錄四逐字相同", () => {
  // 下面是從規格附錄四逐字抄的（旗標都是 u）。程式裡改了任何一個字，這裡就會不一樣。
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

// ── 提示：寫出來的字怎麼擋 ──
const reply = (type: "warm_up" | "steady", text: string) => ({
  type,
  label: type === "warm_up" ? "升溫回覆" : "穩住回覆",
  text,
  decision: {
    phase: "building_familiarity",
    targetVariable: "安全感與熟悉感",
    move: "build_connection",
    inviteRoute: "not_ready",
    rationale: "測試用",
  },
});
const hint = (
  warmUp: string,
  steady: string,
  coaching = "她說想睡飽；先接她的週末，再聊她都睡到幾點。",
) =>
  ({
    replies: [reply("warm_up", warmUp), reply("steady", steady)],
    coaching,
  }) as unknown as PracticeHintResult;
const ASKED = [u("週六下午一起喝咖啡？"), a("也太快了吧 先聊聊")];
const INVITING = "那這週六下午一起喝咖啡？";
const INVITING_2 = "不然週日晚上一起去吃拉麵？";
const FINE = "哈 那先聊聊，妳週末通常都睡到幾點？";
const FINE_2 = "收到，先聊聊就好，妳平常放假都在做什麼？";
const TWISTING = "嘴上說太快，明明就心動了吧";

Deno.test("提示：她不談邀約時，有一張在約——前兩次整份打回；最後補救留下能用的那一張、說明換成這輪不約；兩張都在約才給一句方向", () => {
  for (const hold of HOLDS) {
    for (const mode of ["beginner", "game"] as const) {
      const one = hint(INVITING, FINE);
      // 第一、二次：有一張在約就打回。
      assertThrows(
        () =>
          hintWithoutInvites(one, {
            turns: ASKED,
            hold,
            practiceMode: mode,
            keep: "all",
          }),
        Error,
        "hint_quality_invalid_invite_route",
      );
      // 最後補救：留下能用的那一張，說明換成這輪不約的那一句（新手與 Game 各一套）。
      const kept = hintWithoutInvites(one, {
        turns: ASKED,
        hold,
        practiceMode: mode,
        keep: "one",
      });
      assertEquals(kept.replies.map((r) => r.text), [FINE]);
      assertEquals(
        kept.coaching,
        (mode === "game" ? GAME_INVITE_HOLD_COACHING : INVITE_HOLD_COACHING)[
          hold
        ],
      );
      assertEquals(kept.noPasteableReason, undefined);
      assertEquals(kept.noPasteableKind, undefined);
      // 兩張都在約：前兩次與最後補救都打回（換另一份）；全部都不能用才只給一句方向。
      const both = hint(INVITING, INVITING_2);
      for (const keep of ["all", "one"] as const) {
        assertThrows(
          () =>
            hintWithoutInvites(both, {
              turns: ASKED,
              hold,
              practiceMode: mode,
              keep,
            }),
          Error,
          "hint_quality_invalid_invite_route",
        );
      }
      const none = hintWithoutInvites(both, {
        turns: ASKED,
        hold,
        practiceMode: mode,
        keep: "any",
      });
      assertEquals(none.replies, []);
      assertEquals(none.noPasteableKind, "guidance");
      assertEquals(none.noPasteableReason, HOLD_GUIDANCE[hold]);
      // 沒有一句叫他約。
      assertEquals(withoutInviteAdvice(none.coaching), none.coaching);
    }
  }
  // 規格的三句方向，逐字。
  assertEquals(HOLD_GUIDANCE, {
    not_now: "她想先聊聊。接著她剛才的話聊就好。",
    declined: "她說過先不要見面。接著她剛才的話聊就好。",
    wary: "她現在有點不舒服，先不約。接著她剛才的話聊就好。",
  });
});

Deno.test("提示：只有說明在約——兩張照給，說明裡叫他約的那一句拿掉；整段都在約就換成這輪不約；說她嘴硬的那一張拿掉、另一張照給", () => {
  const coachOnly = hint(
    FINE,
    FINE_2,
    "她說太快了，先接她的話。下次再約她。",
  );
  for (const keep of ["all", "one", "any"] as const) {
    const r = hintWithoutInvites(coachOnly, {
      turns: ASKED,
      hold: "not_now",
      practiceMode: "beginner",
      keep,
    });
    assertEquals(r.replies.map((x) => x.text), [FINE, FINE_2]);
    assertEquals(r.coaching, "她說太快了，先接她的話。");
  }
  const allInviting = hintWithoutInvites(
    hint(FINE, FINE_2, "下次再約她。找機會約她見面。"),
    { turns: ASKED, hold: "declined", practiceMode: "beginner", keep: "all" },
  );
  assertEquals(allInviting.coaching, INVITE_HOLD_COACHING.declined);
  assertEquals(allInviting.replies.length, 2);
  // 說明裡教他激她的那一句也拿掉。
  assertEquals(
    hintWithoutInvites(
      hint(FINE, FINE_2, "你再激她一下。先接她說的週末。"),
      { turns: ASKED, hold: "wary", practiceMode: "beginner", keep: "all" },
    ).coaching,
    "先接她說的週末。",
  );
  // 說她嘴硬的那一張拿掉，另一張照給。
  const twist = hintWithoutInvites(hint(TWISTING, FINE), {
    turns: ASKED,
    hold: "not_now",
    practiceMode: "beginner",
    keep: "one",
  });
  assertEquals(twist.replies.map((x) => x.text), [FINE]);
  // 都沒問題：同一個物件原樣回來（不改任何一個字）。
  const clean = hint(FINE, FINE_2);
  assert(
    hintWithoutInvites(clean, {
      turns: ASKED,
      hold: "not_now",
      practiceMode: "beginner",
      keep: "all",
    }) === clean,
  );
});

Deno.test("提示：她沒有不舒服（沒有不談邀約）時，約她的、互虧的都照給，連說明也不動；她不想講又問的那一張照 PR 3 拿掉", () => {
  const teasing = hint(
    "嘴上說不要，明明就很想來吧",
    INVITING,
    "她在跟你玩；順著虧回去，下次再約她。",
  );
  const turns = [u("週六去看展？"), a("哈哈 你很敢欸 才不要")];
  for (const keep of ["all", "one", "any"] as const) {
    for (const hold of [null, undefined]) {
      assert(
        hintWithoutInvites(teasing, { turns, hold, keep }) === teasing,
        keep,
      );
    }
  }
  // 她不想講又問（PR 3 接好的那一道）：沒有不談邀約也照擋。
  const refused = [u("妳一個月收入多少"), a("我不想講收入")];
  const pressing = hint(
    "那妳一個月大概多少",
    "收到 那先不聊這個，妳今天過得怎樣",
  );
  assertThrows(
    () => hintWithoutInvites(pressing, { turns: refused, keep: "all" }),
    Error,
    "hint_quality_invalid_invite_route",
  );
  const one = hintWithoutInvites(pressing, { turns: refused, keep: "one" });
  assertEquals(one.replies.length, 1);
  assertEquals(one.coaching, REFUSED_TOPIC_GUIDANCE);
  // 兩張都在問：只給規格那一句。
  const none = hintWithoutInvites(
    hint("那妳一個月大概多少", "所以妳月薪多少"),
    { turns: refused, keep: "any" },
  );
  assertEquals(
    [none.replies.length, none.noPasteableKind, none.noPasteableReason],
    [0, "guidance", "她剛說不想講這個。先放下，接著聊別的就好。"],
  );
});

Deno.test("提示：她要求停止聯絡（最後一則有敵意）時，全部拿掉後照原本那一種空提示——沒有 guidance 那一格", () => {
  const turns = [
    u("週六下午一起喝咖啡？"),
    a("請不要再聯絡我"),
  ];
  const r = hintWithoutInvites(hint(INVITING, INVITING_2), {
    turns,
    hold: "declined",
    practiceMode: "beginner",
    keep: "any",
  });
  assertEquals(r.replies, []);
  assertEquals(r.noPasteableReason, SERVER_NO_PASTEABLE_REASON);
  assertEquals(r.noPasteableKind, undefined);
});

// ── 拆解卡：寫出來的字怎麼擋 ──
const card = (o: Partial<DebriefCard> = {}): DebriefCard => ({
  summary: "你約她週六喝咖啡，她說太快了想先聊聊。",
  strengths: ["你敢直接約她週六喝咖啡，意圖明確。"],
  watchouts: ["她說太快了，先接她的話。"],
  suggestedLine: FINE,
  vibe: "中性",
  dateChance: "low",
  dateChanceReason: "她說太快了想先聊聊，下次再約的機會要看她願不願意多聊。",
  nextInviteMove: "先聊她的週末，等她自己提。",
  gameBreakdown: null,
  ...o,
});
const game = (o: Record<string, string> = {}) => ({
  phaseReached: "她先保留",
  missedVariable: "還缺熟悉感",
  failureState: "她說太快了。",
  nextFirstLine: FINE_2,
  inviteDirection: "先聊她的週末，等她自己提。",
  ...o,
});

Deno.test("拆解卡：她結束前不談邀約時，建議句在約——前兩次打回；最後補救借另一句；兩句都救不回來時台詞原樣、不丟例外；講評裡叫他約的整句拿掉、空了就補「下次怎麼開頭」；優點與機率的理由不動", () => {
  for (const hold of HOLDS) {
    const clean = card();
    assertEquals(debriefWithoutInvites(clean, hold, true), clean);
    // 建議句在約：前兩次打回。
    assertThrows(
      () =>
        debriefWithoutInvites(card({ suggestedLine: INVITING }), hold, true),
      Error,
      "debrief_invites_on_hold",
    );
    // 說她嘴硬的建議句也一樣。
    assertThrows(
      () =>
        debriefWithoutInvites(card({ suggestedLine: TWISTING }), hold, true),
      Error,
      "debrief_invites_on_hold",
    );
    // Game：兩句台詞有一句在約，最後補救時借另一句。
    const borrowed = debriefWithoutInvites(
      card({
        suggestedLine: INVITING,
        // deno-lint-ignore no-explicit-any
        gameBreakdown: game() as any,
      }),
      hold,
      false,
    );
    assertEquals(borrowed.suggestedLine, FINE_2);
    assertEquals(borrowed.gameBreakdown?.nextFirstLine, FINE_2);
    // 兩句都在約（新手只有一句）：補救也救不回台詞——不丟例外（關著時拿得到卡，開著不能
    // 反而拿不到）；台詞照模型寫的留著，講評照樣清掉。
    const stuck = debriefWithoutInvites(
      card({ suggestedLine: INVITING, nextInviteMove: "過兩天再約一次。" }),
      hold,
      false,
    );
    assertEquals(stuck.suggestedLine, INVITING);
    assertEquals(stuck.nextInviteMove, DEBRIEF_HOLD_NEXT[hold]);
    const stuckGame = debriefWithoutInvites(
      card({
        suggestedLine: INVITING,
        // deno-lint-ignore no-explicit-any
        gameBreakdown: game({ nextFirstLine: INVITING_2 }) as any,
      }),
      hold,
      false,
    );
    assertEquals(
      [stuckGame.suggestedLine, stuckGame.gameBreakdown?.nextFirstLine],
      [INVITING, INVITING_2],
    );
    // 講評：總結、提醒、下一步、Game 的邀約方向裡叫他約的整句拿掉；空了補那一句。
    for (const strict of [true, false]) {
      const advised = debriefWithoutInvites(
        card({
          summary: "你約她週六喝咖啡，她說太快了。下次再約她。",
          watchouts: ["找機會約她見面。", "她說太快了，先接她的話。"],
          nextInviteMove: "過兩天再約一次。",
          // deno-lint-ignore no-explicit-any
          gameBreakdown: game({ inviteDirection: "下次直接約時間。" }) as any,
        }),
        hold,
        strict,
      );
      assertEquals(advised.summary, "你約她週六喝咖啡，她說太快了。");
      assertEquals(advised.watchouts, ["她說太快了，先接她的話。"]);
      assertEquals(advised.nextInviteMove, DEBRIEF_HOLD_NEXT[hold]);
      assertEquals(
        advised.gameBreakdown?.inviteDirection,
        DEBRIEF_HOLD_NEXT[hold],
      );
      // 優點與「適不適合約」的說明不動（裡面有「約」字也一樣）。
      assertEquals(advised.strengths, card().strengths);
      assertEquals(advised.dateChanceReason, card().dateChanceReason);
      assertEquals(advised.dateChance, "low");
    }
    // 提醒全部都在約：補一句，不留空陣列。
    assertEquals(
      debriefWithoutInvites(
        card({ watchouts: ["下次再約她。"] }),
        hold,
        true,
      ).watchouts,
      [DEBRIEF_HOLD_NEXT[hold]],
    );
  }
});

// ── 指令：多了哪幾行、換了哪幾句 ──
const profileOf = (id = "practice_girl_036") =>
  resolvePracticeProfile({ profileId: id, difficulty: "normal" } as never);
const TALK = [u("我昨天自己煮火鍋"), a("那你衝浪嗎")];
const hintText = (
  mode: "beginner" | "game",
  o: Record<string, unknown> = {},
  turns = TALK,
) =>
  buildHintMessages({
    turns,
    profile: profileOf(),
    practiceMode: mode,
    temperatureScore: 45,
    familiarityScore: 30,
    ...o,
  } as never).map((m) => m.content).join("\n");
const debriefText = (
  mode: "beginner" | "game" | "standard",
  o: Record<string, unknown> = {},
) =>
  buildDebriefMessages(TALK, profileOf(), {
    practiceMode: mode,
    temperatureScore: 45,
    familiarityScore: 30,
    ...o,
  } as never).map((m) => m.content).join("\n");
const count = (text: string, part: string) => text.split(part).length - 1;

Deno.test("換掉的每一句都剛好命中一次：提示 Game 四句、新手前兩句，拆解卡 Game 一句；開著時舊句不見、新句各出現一次", () => {
  const once = (
    text: string,
    table: readonly (readonly [string, string])[],
  ) => {
    for (const [from] of table) {
      assertEquals(count(text, from), 1, from.slice(0, 40));
    }
  };
  // 關著（沒有帶 probeGuide）：原文裡每一句剛好一次。
  once(hintText("game"), PROBE_HINT_REWRITES);
  once(hintText("beginner"), PROBE_HINT_REWRITES.slice(0, 2));
  once(debriefText("game"), PROBE_DEBRIEF_REWRITES);
  assertEquals([PROBE_HINT_REWRITES.length, PROBE_DEBRIEF_REWRITES.length], [
    4,
    1,
  ]);
  // 開著：舊句一句都不剩，新句各一次。
  const changed = (
    text: string,
    table: readonly (readonly [string, string])[],
  ) => {
    for (const [from, to] of table) {
      assertEquals(count(text, from), 0, from.slice(0, 40));
      assertEquals(count(text, to), 1, to.slice(0, 40));
    }
  };
  changed(hintText("game", { probeGuide: true }), PROBE_HINT_REWRITES);
  changed(
    hintText("beginner", { probeGuide: true }),
    PROBE_HINT_REWRITES.slice(0, 2),
  );
  changed(debriefText("game", { probeGuide: true }), PROBE_DEBRIEF_REWRITES);
  // 角色資料裡「丟小測試」那幾句教練也讀得到：開著時一句都不剩。
  for (const kind of ["hint", "debrief"] as const) {
    for (const mode of ["beginner", "game"] as const) {
      const text = kind === "hint"
        ? hintText(mode, { probeGuide: true })
        : debriefText(mode, { probeGuide: true });
      for (const [from] of PROBE_GUIDE_REWRITES) {
        assertEquals(count(text, from), 0, `${kind} ${mode} ${from}`);
      }
    }
  }
  // 沒有命中的訊息原樣回來（同一個物件）。
  const untouched = [{ role: "system" as const, content: "沒有那幾句" }];
  assertEquals(applyProbeRewrites(untouched, PROBE_HINT_REWRITES), untouched);
});

Deno.test("兩張卡各指定一種回法、都寫明一句就好；開著時不再帶「她會怎麼考他」那幾行；其餘教學一字不動", () => {
  for (const mode of ["beginner", "game"] as const) {
    const off = hintText(mode), on = hintText(mode, { probeGuide: true });
    // 兩張各一種：warmUp 接同一個梗、steady 平實講；一句就好。
    assert(
      on.includes("warmUp 接同一個梗，steady 平實講一句自己的想法"),
      mode,
    );
    assert(on.includes("一句就好，不長篇解釋、不急著表清白"), mode);
    // 「她會怎麼考他」那幾行（testStyle）：關著有，開著沒有。
    assert(off.includes("testStyle"), mode);
    assert(!on.includes("testStyle"), mode);
    // 其餘一字不動：把原本的指令照表換過一遍以後，開著的每一行都在裡面；例外只有 Game
    // 那一行「她在意什麼」（PR 7 起用來代替「她會怎麼考他」）與跟著改寫的 avoid。
    let swapped = off;
    for (
      const [from, to] of [...PROBE_GUIDE_REWRITES, ...PROBE_HINT_REWRITES]
    ) {
      swapped = swapped.replace(from, to);
    }
    const offLines = new Set(swapped.split("\n"));
    const back = on;
    const extra = back.split("\n").filter((line) => !offLines.has(line));
    for (const line of extra) {
      assert(
        mode === "game" &&
          (line.startsWith("careStyle(what she cares about): ") ||
            line.startsWith("avoid: ")),
        `${mode} 多出來的一行：${line}`,
      );
    }
    assert(extra.length <= 2, `${mode} ${extra.length}`);
  }
  const off = debriefText("game"),
    on = debriefText("game", {
      probeGuide: true,
    });
  assert(off.includes("testStyle") && !on.includes("testStyle"));
  // 一般模式的拆解卡不走這一組（handler 不傳）；不傳時逐字相同。
  assertEquals(
    debriefText("standard"),
    debriefText("standard", { probeGuide: false }),
  );
});

Deno.test("她不談邀約時的指令：新手與 Game 的提示各寫規格那一句；拆解卡多「下次要不要約看這裡」一行；最後一顆提示、速約任務照附錄六；沒有不談邀約時不多這幾句", () => {
  // 規格表格的字，逐字。
  assertEquals(INVITE_HOLD_COACHING, {
    wary:
      "她現在有點不舒服：先接她剛說的，普通聊天就好；不約、不曖昧，不激她，不說她嘴硬或其實心動，也不要再問她剛剛不想講的事。",
    declined:
      "她前面已經明確說過不要：這輪不約，也不換個說法再約，照原本的話題聊。",
    not_now:
      "你剛約了，她這次先沒答應：這輪不追著約，也不問原因，不說她嘴硬或其實心動，接她剛說的就好。",
  });
  assertEquals(GAME_INVITE_HOLD_COACHING, {
    wary:
      "她現在有點不舒服：這輪不約，「改天」「下次一起」也算約；不激她，不說她嘴硬或其實心動，也不要再追問她剛剛不想講的事。",
    declined:
      "她前面已經明確說過不要：這輪不約，「改天」「下次一起」也算約，也不換個說法再約。",
    not_now:
      "你剛約了，她這次先沒答應：這輪不追著約，「改天」「下次一起」也算約，也不問原因，不說她嘴硬或其實心動。",
  });
  assertEquals(DEBRIEF_HOLD_NEXT, {
    wary: "她結束前還有點不舒服，先不約、不曖昧，從她願意聊的話題開頭。",
    declined:
      "她已經明確說過不要，不約，也不教他換個說法再約，從她有興趣的話題開頭。",
    not_now: "他剛約過、她先沒答應，下次第一句先不約，從她有興趣的話題開頭。",
  });
  const state = (inviteHold: InviteHold | null) => ({
    heatState: { stage: null, repairing: false, inviteHold },
  });
  for (const hold of HOLDS) {
    // 新手：邀約成熟度那一段換成「這輪不約」＋那一句。
    const beginner = hintText("beginner", state(hold));
    assert(beginner.includes("這輪不約"), hold);
    assert(beginner.includes(INVITE_HOLD_COACHING[hold]), hold);
    assertEquals(heldInviteMaturity(hold).guidance, INVITE_HOLD_COACHING[hold]);
    assertEquals(heldInviteMaturity(hold).score, 0);
    // Game：速約階梯整段換成那一句＋「速約任務」就寫這輪不約。
    const g = hintText("game", state(hold));
    assert(g.includes(GAME_INVITE_HOLD_COACHING[hold]), hold);
    assert(
      g.includes(
        "「速約任務：」就寫這輪不約、先把她剛說的接好；怎麼接照「本輪方向」。",
      ),
      hold,
    );
    assert(!g.includes("本輪階梯位置："), hold);
    // 拆解卡：多一行，寫規格那一句。
    for (const mode of ["beginner", "game"] as const) {
      const d = debriefText(mode, { inviteHold: hold });
      assert(
        d.includes(
          `邀約成熟度只拿來評 dateChance；下次第一句與建議句要不要約，看這裡：${
            DEBRIEF_HOLD_NEXT[hold]
          }`,
        ),
        `${mode} ${hold}`,
      );
    }
  }
  // 最後一顆提示（Game）：她先保留、拒絕過各一句（附錄六）；有防備照原本「需要修復」那句。
  const last = (hold: InviteHold | null) =>
    hintText("game", { ...state(hold), hintsRemaining: 1 });
  assert(
    last("not_now").includes(
      "lastHint: 這是最後一顆球，之後就沒有提示了。她這次先保留，別因為是最後一顆就再約或先鋪一個邀約；照現在聊的好好聊完就好。",
    ),
  );
  assert(
    last("declined").includes(
      "lastHint: 這是最後一顆球，之後就沒有提示了。她前面說過不要，別因為是最後一顆就再約；照現在聊的好好聊完就好。",
    ),
  );
  assert(last("wary").includes("別因為是最後一發就硬約"));
  // 沒有不談邀約：拆解卡那一行照原本的方向；提示不多那幾句。
  assertEquals(
    debriefInviteNowLine(null, true),
    "\n邀約成熟度只拿來評 dateChance；下次第一句與建議句要不要約，看這裡：照 speedInviteDirection 的方向。",
  );
  assertEquals(
    debriefInviteNowLine(null, false),
    "\n邀約成熟度只拿來評 dateChance；下次第一句與建議句要不要約，看這裡：照上面的邀約成熟度。",
  );
  const free = hintText("game", state(null));
  for (const line of Object.values(GAME_INVITE_HOLD_COACHING)) {
    assert(!free.includes(line));
  }
  assert(free.includes("本輪階梯位置："));
  // 沒帶 inviteHold（handler 關著時不傳）：拆解卡一個字都不多。
  assert(!debriefText("game").includes("下次第一句與建議句要不要約"));
  assert(!debriefText("beginner").includes("下次第一句與建議句要不要約"));
});

Deno.test("Game 狀態機：她不談邀約時不停在收約那一階，方向改成先修復或先累積；沒有不談邀約時原樣（同一個物件）", () => {
  const snapshot = {
    phase: "P5_CLOSE",
    speedInviteDirection: "direct_invite",
  } as never;
  assert(holdGameInvites(snapshot, null) === snapshot);
  assert(holdGameInvites(snapshot, undefined as never) === snapshot);
  const wary = holdGameInvites(snapshot, "wary") as unknown as Record<
    string,
    unknown
  >;
  assertEquals(wary.phase, "P4_TENSION");
  assertEquals(wary.speedInviteDirection, "repair_before_invite");
  for (const hold of ["declined", "not_now"] as const) {
    const held = holdGameInvites(snapshot, hold) as unknown as Record<
      string,
      unknown
    >;
    assertEquals(held.phase, "P4_TENSION");
    assertEquals(held.speedInviteDirection, "no_invite_build_investment");
  }
});

// ── 扣不扣聊天額度、請求多的那一欄 ──
Deno.test("hintRecordPolicy：只給一句方向＝算用掉一次提示、不扣聊天額度；其餘跟原本一樣，沒有任何一格變成多扣", () => {
  for (const isTestAccount of [true, false]) {
    for (const quotaAlreadyPaid of [undefined, true, false]) {
      for (const isPrefetch of [true, false]) {
        const base = hintRecordPolicy({
          isPrefetch,
          isTestAccount,
          quotaAlreadyPaid,
        });
        // 不帶、帶 false：跟原本一模一樣。
        assertEquals(
          hintRecordPolicy({
            isPrefetch,
            isTestAccount,
            quotaAlreadyPaid,
            guidanceOnly: false,
          }),
          base,
        );
        const guided = hintRecordPolicy({
          isPrefetch,
          isTestAccount,
          quotaAlreadyPaid,
          guidanceOnly: true,
        });
        // 算不算用掉一次提示：不變。聊天額度：一定不扣，而且不會比原本多。
        assertEquals(guided.charged, base.charged);
        assertEquals(guided.chargeQuota, false);
      }
    }
  }
  assertEquals(
    hintRecordPolicy({ isPrefetch: false, isTestAccount: false }),
    { chargeQuota: true, charged: true },
  );
});

Deno.test("請求多的那一欄 acceptsGuidanceOnlyHint：只有 true 才算；沒帶、false、字串、數字、物件都當沒帶，不回 400；別的欄位不受影響", () => {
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
    const bad of [false, "true", 1, 0, null, {}, [], "guidance", [true]]
  ) {
    // 不丟例外（丟了 handler 就會回 400），結果跟沒帶一模一樣。
    assertEquals(
      validateRequest(body({ acceptsGuidanceOnlyHint: bad })),
      base,
      JSON.stringify(bad),
    );
  }
  // 聊天、拆解卡帶了也不會壞（那兩條路不看這一格）。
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

// ── 很長的字串不會卡住 ──
Deno.test("很長、重複的字串：這一刀每一支匯出的函式都很快跑完（單一個字 × 600、28～32 個哈、499 個☀＋甲），字數加倍時間不會變成好幾倍的平方", () => {
  const pad = (head: string, filler = "嗯") =>
    (head + filler.repeat(600)).slice(0, 600);
  const SHAPES: [string, string][] = [
    ["28 個哈＋嗯補到 600 字", pad("哈".repeat(28))],
    ["29 個哈＋嗯補到 600 字", pad("哈".repeat(29))],
    ["30 個哈＋嗯補到 600 字", pad("哈".repeat(30))],
    ["31 個哈＋嗯補到 600 字", pad("哈".repeat(31))],
    ["32 個哈＋嗯補到 600 字", pad("哈".repeat(32))],
    ["28 個哈＋笑死我了", `${"哈".repeat(28)}笑死我了`],
    ["32 個哈", "哈".repeat(32)],
    ["499 個☀＋甲", `${"☀".repeat(499)}甲`],
    ["明明＋就 × 598", `明明${"就".repeat(598)}`],
    ["妳其實＋很 × 597", `妳其實${"很".repeat(597)}`],
    ["下次＋約 × 598", `下次${"約".repeat(598)}`],
    ["不＋約 × 599", `不${"約".repeat(599)}`],
    ["再約她。× 150", "再約她。".repeat(150)],
    ["嘴上說太快，× 100", "嘴上說太快，".repeat(100)],
    ["還是 × 300", "還是".repeat(300)],
  ];
  // 單一個字重複 600 字：五條規則與這一刀的字裡出現過的每一個字都試。
  const chars = new Set<string>();
  for (const rule of Object.values(COACH_READING_RULES)) {
    for (const m of rule.source.matchAll(/[\u4e00-\u9fff]/gu)) chars.add(m[0]);
  }
  for (
    const extra of ["哈", "嗯", "☀", "甲", " ", ",", "，", "。", "?", "a", "\n"]
  ) chars.add(extra);
  assert(chars.size > 80, String(chars.size));
  for (const char of chars) {
    SHAPES.push([`「${char}」× 600`, char.repeat(600)]);
  }
  let slowest = 0, slowestName = "";
  const named: string[] = [];
  for (const [name, text] of SHAPES) {
    const turns = [u(text), a(text)];
    const cardOf = () =>
      card({
        summary: text,
        watchouts: [text, text],
        suggestedLine: text,
        nextInviteMove: text,
        gameBreakdown: game({
          nextFirstLine: text,
          inviteDirection: text,
        }) as never,
      });
    const safely = (work: () => unknown) => () => {
      try {
        work();
      } catch (e) {
        // 打回重寫的那兩種錯誤是正常結果；別的例外才是問題。
        assert(
          e instanceof Error &&
            (e.message === "hint_quality_invalid_invite_route" ||
              e.message === "debrief_invites_on_hold"),
          String(e),
        );
      }
    };
    const FUNCTIONS: [string, () => unknown][] = [
      ["inviteHoldFromChat", () => inviteHoldFromChat(turns)],
      ["tellsHimToInvite", () => tellsHimToInvite(text)],
      ["withoutInviteAdvice", () => withoutInviteAdvice(text)],
      ["twistsHerNo", () => twistsHerNo(text)],
      ["withoutTwistAdvice", () => withoutTwistAdvice(text)],
      ...(["all", "one", "any"] as const).map((keep) =>
        [
          `hintWithoutInvites(${keep})`,
          safely(() =>
            hintWithoutInvites(hint(text, text, text), {
              turns,
              hold: "not_now",
              practiceMode: "game",
              keep,
            })
          ),
        ] as [string, () => unknown]
      ),
      [
        "debriefWithoutInvites(strict)",
        safely(() => debriefWithoutInvites(cardOf(), "wary", true)),
      ],
      [
        "debriefWithoutInvites(補救)",
        safely(() => debriefWithoutInvites(cardOf(), "wary", false)),
      ],
      [
        "applyProbeRewrites",
        () =>
          applyProbeRewrites(
            [{ role: "system", content: text }, {
              role: "user",
              content: text,
            }],
            [...PROBE_HINT_REWRITES, ...PROBE_DEBRIEF_REWRITES],
          ),
      ],
      ["debriefInviteNowLine", () => debriefInviteNowLine("wary", true)],
    ];
    let total = 0;
    for (const [fn, call] of FUNCTIONS) {
      const started = performance.now();
      call();
      const took = performance.now() - started;
      total += took;
      // 門檻留給慢的 CI 機器；本機每一支都是幾毫秒到幾十毫秒。
      assert(took < 400, `${name} ${fn} ${Math.round(took)}ms`);
    }
    if (total > slowest) [slowest, slowestName] = [total, name];
    if (!name.includes("× 600")) named.push(`${name}=${total.toFixed(1)}ms`);
  }
  // 五條新規則本身（不含它們呼叫的既有函式）：字數從 600 加到 6,000，時間大約跟著字數走。
  const scale: string[] = [];
  for (const [name, rule] of Object.entries(COACH_READING_RULES)) {
    let worst = 0;
    for (const char of ["哈", "約", "激", "不", "她", "就", "明", "剛"]) {
      const started = performance.now();
      for (let i = 0; i < 20; i++) rule.test(char.repeat(6000));
      worst = Math.max(worst, (performance.now() - started) / 20);
    }
    scale.push(`${name}=${worst.toFixed(2)}ms`);
    assert(worst < 50, `${name} 6000 字 ${worst}ms`);
  }
  console.log(
    `效能：${
      named.join("；")
    }；全部 ${SHAPES.length} 種裡 ${12} 支加起來最慢的是 ${slowestName} ${
      slowest.toFixed(1)
    }ms；五條規則單獨跑 6,000 字最慢：${scale.join("；")}`,
  );
});
