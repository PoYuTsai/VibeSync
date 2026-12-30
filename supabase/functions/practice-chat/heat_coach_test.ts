// 升溫改版 PR 8（PRACTICE_HEAT_RESPONSE）：提示和拆解卡的指令跟著一致——規則本身。
//
// 主審兩輪後這一刀收斂成「只改送給模型的指令」。這裡測各支純函式：只看對話她現在談不談
// 邀約、指令多了哪幾行、換掉的每一句剛好命中一次。期待值是人先寫好的（Bruce 的參考測試與
// 規格的例句），不是跑出來抄的。接線（開關、模式、換角色、模型回來以後跟關著一模一樣）在
// `heat_coach_handler_test.ts`。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { inviteHoldFromChat } from "./invite_reading.ts";
import {
  DEBRIEF_HOLD_NEXT,
  debriefInviteNowLine,
  GAME_INVITE_HOLD_COACHING,
  heldInviteMaturity,
  INVITE_HOLD_COACHING,
  type InviteHold,
} from "./invite_maturity.ts";
import { buildHintMessages } from "./hint.ts";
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
import type { PracticeTurn } from "./validate.ts";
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
Deno.test("很長、重複的字串：這一刀留下來的函式都很快跑完（單一個字 × 600、28～32 個哈、499 個☀＋甲）", () => {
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
    ["不＋約 × 599", `不${"約".repeat(599)}`],
    ["先聊聊 × 200", "先聊聊".repeat(200)],
  ];
  for (
    const char of [
      "哈",
      "嗯",
      "☀",
      "甲",
      "約",
      "不",
      "她",
      "先",
      "聊",
      " ",
      "，",
      "。",
      "?",
      "a",
      "\n",
    ]
  ) SHAPES.push([`「${char}」× 600`, char.repeat(600)]);
  let slowest = 0, slowestName = "";
  for (const [name, text] of SHAPES) {
    const turns = [u(text), a(text)];
    const FUNCTIONS: [string, () => unknown][] = [
      ["inviteHoldFromChat", () => inviteHoldFromChat(turns)],
      [
        "inviteHoldFromChat（他在約）",
        () => inviteHoldFromChat([u("週六一起喝咖啡？"), a(text)]),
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
      ["heldInviteMaturity", () => heldInviteMaturity("wary")],
    ];
    let total = 0;
    for (const [fn, call] of FUNCTIONS) {
      const started = performance.now();
      call();
      const took = performance.now() - started;
      total += took;
      // 門檻留給慢的 CI 機器；本機每一支都是幾毫秒。
      assert(took < 400, `${name} ${fn} ${Math.round(took)}ms`);
    }
    if (total > slowest) [slowest, slowestName] = [total, name];
  }
  console.log(
    `PR 8 長字串：${SHAPES.length} 種形狀，最慢 ${slowestName} 合計 ${
      slowest.toFixed(1)
    }ms`,
  );
});
