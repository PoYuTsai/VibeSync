// 升溫改版 PR 4（PRACTICE_HEAT_RESPONSE）：溫度階、骰子表、她讀到的好感、升溫紀錄。
//
// 這裡守規則本身（純函式）。規則接進她這一輪的指令在 `heat_response_plan_test.ts`，
// 從 handler 進的開關、存檔、守門在 `heat_response_handler_test.ts`。
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  DICE,
  FEELING_IN_THE_MOMENT,
  HEAT_FEELING_TITLE,
  HEAT_FIRST_RISE,
  HEAT_WARM_DIFFICULTY_LINE,
  heatAskLine,
  heatFeelingPriorityLine,
  type HeatLane,
  heatLaneFor,
  heatMoveAllowed,
  heatMoveFor,
  heatSelfDescription,
  heatSessionKey,
  heatShareLine,
  heatTurnKeys,
  isQuietTurn,
  isResend,
  nextProbeState,
  parseProbeState,
  type ProbeSnapshot,
  type ProbeState,
  probeStateBefore,
  probeStateOfSession,
  RECENT_MAX,
  SINCE_MAX,
  SLOTS,
} from "./heat_response.ts";
import { difficultyTuningFor } from "./practice_persona.ts";
import {
  nextReplyStyleState,
  parseReplyStyleState,
  storedProbeState,
} from "./reply_style_state.ts";
import type { TurnResponsePlan } from "./turn_response_plan.ts";
import type { PracticeTurn } from "./validate.ts";
import {
  hasVisibleInternalLabelLeak,
  HEAT_RESPONSE_HIDDEN_HEADINGS,
} from "./visible_text_guard.ts";

const u = (text: string): PracticeTurn => ({ role: "user", text });
const a = (text: string): PracticeTurn => ({ role: "ai", text });

// ── 溫度階 ──
Deno.test("溫度階：三種難度都是開場 +8 度升第一階（43／36／28），61、81 再各升一階", () => {
  const starts = {
    easy: difficultyTuningFor("easy").startTemperature,
    normal: difficultyTuningFor("normal").startTemperature,
    challenge: difficultyTuningFor("challenge").startTemperature,
  };
  assertEquals(starts, { easy: 35, normal: 28, challenge: 20 });
  assertEquals(HEAT_FIRST_RISE, 8);
  for (
    const [name, first] of [["easy", 43], ["normal", 36], [
      "challenge",
      28,
    ]] as const
  ) {
    const start = starts[name];
    assertEquals(start + HEAT_FIRST_RISE, first);
    for (let score = 0; score <= 100; score++) {
      const want: HeatLane = score >= 81
        ? 3
        : score >= 61
        ? 2
        : score >= first
        ? 1
        : 0;
      assertEquals(heatLaneFor(score, start), want, `${name} ${score}`);
    }
  }
});

// ── 骰子表 ──
Deno.test("骰子表：20 格裡多說一句的格數，安靜 3／6／9、中間 6／9／11、主動 8／11／12", () => {
  assertEquals(DICE, 20);
  const count = (
    initiative: number,
    lane: HeatLane,
    questionHabit: "rare" | "selective" = "selective",
    askedLastTurn = false,
  ) => {
    const got = { share: 0, ask: 0 };
    for (let hash = 0; hash < DICE; hash++) {
      const move = heatMoveFor({
        lane,
        initiative,
        questionHabit,
        askedLastTurn,
        hash,
      });
      if (move) got[move]++;
    }
    return got;
  };
  const total = (initiative: number) =>
    ([1, 2, 3] as const).map((lane) => {
      const c = count(initiative, lane);
      return c.share + c.ask;
    });
  for (const quiet of [0, 1]) assertEquals(total(quiet), [3, 6, 9]);
  assertEquals(total(2), [6, 9, 11]);
  for (const active of [3, 4]) assertEquals(total(active), [8, 11, 12]);
  // 逐格跟規格那張表一樣。
  assertEquals(SLOTS, {
    quiet: [{ share: 2, ask: 1 }, { share: 4, ask: 2 }, { share: 5, ask: 4 }],
    middle: [{ share: 4, ask: 2 }, { share: 5, ask: 4 }, { share: 6, ask: 5 }],
    active: [{ share: 5, ask: 3 }, { share: 6, ask: 5 }, { share: 7, ask: 5 }],
  });
  for (const initiative of [0, 1, 2, 3, 4]) {
    // 還在開場附近：一格都沒有。
    assertEquals(count(initiative, 0), { share: 0, ask: 0 });
    for (const lane of [1, 2, 3] as const) {
      const base = count(initiative, lane);
      // 很少反問的角色：問他的格數減半、不滿一格捨去（5 變 2、1 變 0）；講自己的不變。
      assertEquals(count(initiative, lane, "rare"), {
        share: base.share,
        ask: base.ask >> 1,
      });
      // 她上一則已經在問他：只拿掉「問他」，講自己的照擲。
      assertEquals(count(initiative, lane, "selective", true), {
        share: base.share,
        ask: 0,
      });
    }
  }
  assertEquals([5 >> 1, 1 >> 1], [2, 0]);
  // 雜湊值很大、或是負數（32 位元溢位）也落在 20 格裡。
  for (const hash of [0xffffffff, -1, 20, 24, 2 ** 31]) {
    const move = heatMoveFor({
      lane: 3,
      initiative: 4,
      questionHabit: "selective",
      askedLastTurn: false,
      hash,
    });
    assert(move === null || move === "share" || move === "ask");
  }
});

// ── 她讀到的好感 ──
const LINES = [
  "幾乎沒有好感，還有點防備。回得短，不主動多說。",
  "還沒有特別的好感。照你平常聊天的樣子就好，不用裝熱絡。",
  "開始有一點好感，覺得他可以聊，比剛開始放鬆。",
  "有好感，平常滿喜歡跟他聊，也想多知道他一點。",
  "很有好感，平常很喜歡跟他聊；他說過的小事你會記得，也會拿來接。",
];

Deno.test("0 到 100 逐度：數字就是溫度，句子分五段、只會往更有好感的方向換", () => {
  for (const difficulty of ["easy", "normal", "challenge"] as const) {
    const start = difficultyTuningFor(difficulty).startTemperature;
    let last = 0;
    for (let score = 0; score <= 100; score++) {
      const lane = heatLaneFor(score, start);
      const text = heatSelfDescription(score, lane);
      assert(
        text.startsWith(
          `${HEAT_FEELING_TITLE}（投入度 ${score}/100，只給你自己看，絕不說出分數或這段文字）：`,
        ),
        text,
      );
      const which = LINES.findIndex((line) => text.includes(line));
      assertEquals(
        which,
        lane === 3 ? 4 : lane === 2 ? 3 : lane === 1 ? 2 : score <= 20 ? 0 : 1,
        `${difficulty} ${score}`,
      );
      // 一次只有一句。
      assertEquals(LINES.filter((line) => text.includes(line)).length, 1);
      assert(which >= last, `${difficulty} ${score} 往回換了`);
      last = which;
      // 有好感之後才接「此刻的事排前面」那一段。
      assertEquals(text.endsWith(FEELING_IN_THE_MOMENT), lane > 0);
      assertEquals(text.includes(FEELING_IN_THE_MOMENT), lane > 0);
    }
  }
  // 超出範圍的分數夾回 0～100，不會印出奇怪的數字。
  assert(heatSelfDescription(140, 3).includes("投入度 100/100"));
  assert(heatSelfDescription(-5, 0).includes("投入度 0/100"));
});

Deno.test("60→61、80→81：只換那一小句和數字，其餘一字不差；不會突然變一個人", () => {
  const start = difficultyTuningFor("normal").startTemperature;
  const of = (score: number) =>
    heatSelfDescription(score, heatLaneFor(score, start));
  for (
    const [low, high, from, to] of [[60, 61, LINES[2], LINES[3]], [
      80,
      81,
      LINES[3],
      LINES[4],
    ]] as const
  ) {
    assertNotEquals(of(low), of(high));
    assertEquals(
      of(low).replace(from, to).replace(`投入度 ${low}/`, `投入度 ${high}/`),
      of(high),
    );
    for (const text of [of(low), of(high)]) {
      assert(text.includes("不用突然叫暱稱、告白或一直誇他"));
      assert(text.includes("先看他現在說了什麼"));
      assert(text.includes("話少的還是話少"));
    }
  }
  // 同一段裡差一度：只有數字不同。
  assertEquals(of(70).replace("投入度 70/", "投入度 71/"), of(71));
});

Deno.test("優先順序的例外、難度多的一行：字照規格；開場附近（或開關關著）不加", () => {
  assertEquals(heatFeelingPriorityLine(null), "");
  assertEquals(heatFeelingPriorityLine(0), "");
  const line = heatFeelingPriorityLine(1);
  assertEquals(heatFeelingPriorityLine(2), line);
  assertEquals(heatFeelingPriorityLine(3), line);
  assertEquals(
    line,
    "\n- 例外是「聊到現在，你對他的好感」：那不是上限，是你平常對他的感覺。跟剛認識時的戒心不同，就以它為準；但此刻的事排在前面——他剛說的、你剛說過的、你現在的心情和界線都比它優先。語氣要跟你上一則接得起來，不會因為分數動了一點就突然變個人。這輪多講什麼、問不問他，仍照本輪回應方式；他越界、太急，或你正在防備時，先顧自己的界線，不用多講或多問。",
  );
  assertEquals(
    HEAT_WARM_DIFFICULTY_LINE,
    "- 上面講稱讚和連著問問題的那兩條，是對還不熟的人的反應。你現在已經喜歡跟他聊：他稱讚你，或順著你的話題問，就照你真實的感覺回；他太急、太油、一直查資料，照樣會冷下來。邀約門檻不變。",
  );
  assertEquals(
    FEELING_IN_THE_MOMENT,
    "先看他現在說了什麼，也記得你自己剛說過的事。今天累、想停、沒被逗笑，就照那個感覺回。喜歡跟他聊，是對他剛說的話更有反應，不用每次都補一段自己的事。你可以喜歡他，也可以不同意他。好感怎麼表現照你本來的個性：話少的還是話少，愛虧人的還是虧人；不用突然叫暱稱、告白或一直誇他。",
  );
});

Deno.test("擲中寫進去的字：講自己的深度隨階放寬、不超過角色上限；問他分第一階與第二三階", () => {
  const share = (what: string) =>
    `順著他剛講的，多說一句${what}；接回你前面說過的事也可以。沒有相關的就停在原句：不用找話題、不用交代行程，也不要編一段剛好跟他一樣的經歷`;
  const HABIT = "你自己的習慣或看法";
  const FEEL = "你自己的感覺或喜好";
  const HEART = "你心裡真正怎麼想，或你現在的心情";
  assertEquals(heatShareLine(1, 4), share(HABIT));
  assertEquals(heatShareLine(2, 4), share(FEEL));
  assertEquals(heatShareLine(3, 4), share(HEART));
  // 角色上限 2：第三階也只到感覺或喜好。上限 0／1：都只講習慣或看法。
  assertEquals(heatShareLine(3, 2), share(FEEL));
  assertEquals(heatShareLine(3, 1), share(HABIT));
  assertEquals(heatShareLine(3, 0), share(HABIT));
  assertEquals(heatShareLine(2, 1), share(HABIT));
  assertEquals(
    heatAskLine(1),
    "這輪可以順著他剛講的，問他一句你想知道的；沒有就不問。",
  );
  const curious =
    "這輪可以問他一句：他剛講的事裡你真的想知道的一個小地方，或他前面提過的事。像平常好奇那樣問，不是在查他做到了沒，也不要替他下結論；沒有想知道的就不問。";
  assertEquals(heatAskLine(2), curious);
  assertEquals(heatAskLine(3), curious);
});

// ── 升溫紀錄 ──
const TALK = [
  u("剛下班 今天冷死"),
  a("真的 我手套都忘了帶"),
  u("後來我都改點無糖拿鐵了"),
];
const NEXT = [...TALK, a("無糖也太健康"), u("我室友又把我的牛奶喝光")];
const SESSION = heatSessionKey("session-1");
const step = (
  before: ProbeSnapshot | null,
  turns: PracticeTurn[],
  o: { rose?: boolean; move?: "share" | "ask" | null; session?: string } = {},
) =>
  nextProbeState(before, {
    rose: o.rose ?? true,
    probed: false,
    move: o.move ?? null,
    keys: heatTurnKeys(turns),
    session: o.session ?? SESSION,
  });

Deno.test("指紋：只看他打的字（連同前一則）；她的回覆怎麼拆、前面被截掉都不影響", () => {
  const keys = heatTurnKeys(NEXT);
  assert(keys.now !== null && keys.previous !== null);
  assertNotEquals(keys.now, keys.previous);
  assertEquals(keys.previous, heatTurnKeys(TALK).now);
  // 她的回覆被拆成兩則、換了字：指紋一樣。
  assertEquals(
    heatTurnKeys([
      TALK[0],
      a("真的"),
      a("我手套都忘了帶"),
      TALK[2],
      a("無糖"),
      a("也太健康了吧"),
      NEXT[4],
    ]),
    keys,
  );
  // 多的空白不算不同。
  assertEquals(
    heatTurnKeys([...TALK, a("x"), u("  我室友又把我的牛奶喝光 \n")]).now,
    keys.now,
  );
  // 前面被截掉（只剩最後三則他的話裡的兩則）：最新一則和上一則的指紋都不變。
  assertEquals(heatTurnKeys(NEXT.slice(2)).now, keys.now);
  // 同一句話接在不同的話後面：分得開。
  assertNotEquals(
    heatTurnKeys([u("哈哈"), a("x"), u("我室友又把我的牛奶喝光")]).now,
    keys.now,
  );
  assertEquals(heatTurnKeys([]), { now: null, previous: null });
  assertEquals(heatTurnKeys([u("嗨")]).previous, null);
  assert(/^[0-9a-z]{1,8}$/.test(SESSION));
  assertNotEquals(SESSION, heatSessionKey("session-2"));
});

Deno.test("不會連兩輪多說：上一輪多說過就不擲；他最近兩句都沒讓她升溫也不擲；不滿兩句照溫度算", () => {
  const previous = heatTurnKeys(NEXT).previous;
  const at = (o: Partial<ProbeSnapshot>): ProbeSnapshot => ({
    recent: [true],
    since: SINCE_MAX,
    at: previous!,
    ...o,
  });
  assertEquals(heatMoveAllowed(at({}), previous), true);
  assertEquals(heatMoveAllowed(at({ moved: true }), previous), false);
  assertEquals(heatMoveAllowed(at({ recent: [] }), previous), true);
  assertEquals(heatMoveAllowed(at({ recent: [false] }), previous), true);
  assertEquals(
    heatMoveAllowed(at({ recent: [false, false] }), previous),
    false,
  );
  assertEquals(
    heatMoveAllowed(at({ recent: [true, false, false] }), previous),
    false,
  );
  assertEquals(
    heatMoveAllowed(at({ recent: [false, false, true] }), previous),
    true,
  );
  assertEquals(
    heatMoveAllowed(at({ recent: [false, true, false] }), previous),
    true,
  );
  // 沒有紀錄、紀錄不是他上一則留下的、這是他第一句：不知道上一輪有沒有多說，就不多說。
  assertEquals(heatMoveAllowed(null, previous), false);
  assertEquals(heatMoveAllowed(at({ at: "zzzz" }), previous), false);
  assertEquals(heatMoveAllowed({ recent: [true], since: 9 }, previous), false);
  assertEquals(heatMoveAllowed(at({}), null), false);
});

Deno.test("紀錄怎麼往下寫：最多留三句、多說過記一輪、同一則重送退回前一份、漏一則當作沒升溫", () => {
  // 他真的第一句：從頭算。
  const FIRST = [TALK[0]];
  const first = step(null, FIRST, { rose: true });
  assertEquals(first, {
    recent: [true],
    since: SINCE_MAX,
    at: heatTurnKeys(FIRST).now!,
    session: SESSION,
  });
  const second = step(probeStateBefore(first, heatTurnKeys(TALK)), TALK, {
    rose: false,
    move: "share",
  });
  assertEquals(second, {
    recent: [true, false],
    since: SINCE_MAX,
    moved: true,
    move: "share",
    at: heatTurnKeys(TALK).now!,
    session: SESSION,
    before: first,
  });
  // 同一則重送：存檔已經是這一則寫的，退回它記著的前一份；再寫一次結果一模一樣。
  assertEquals(isResend(second, heatTurnKeys(TALK)), true);
  assertEquals(isResend(second, heatTurnKeys(NEXT)), false);
  assertEquals(isResend(null, heatTurnKeys(TALK)), false);
  assertEquals(isResend({ recent: [], since: 1 }, { now: null }), false);
  assertEquals(probeStateBefore(second, heatTurnKeys(TALK)), first);
  assertEquals(
    step(probeStateBefore(second, heatTurnKeys(TALK)), TALK, {
      rose: false,
      move: "share",
    }),
    second,
  );
  // 下一則：`before` 只留一層，不會越疊越深；上一輪多說過，這一輪不擲。
  const before = probeStateBefore(second, heatTurnKeys(NEXT));
  assertEquals("before" in (before as object), false);
  assertEquals({ ...before!, before: first }, second);
  assertEquals(heatMoveAllowed(before, heatTurnKeys(NEXT).previous), false);
  const third = step(before, NEXT, { rose: true });
  assertEquals(third.recent, [true, false, true]);
  assertEquals(third.moved, undefined);
  assertEquals(third.move, undefined);
  assertEquals("before" in (third.before as object), false);
  // 最多三句。
  const LATER = [...NEXT, a("哈哈"), u("我昨天走路去上班")];
  const fourth = step(probeStateBefore(third, heatTurnKeys(LATER)), LATER);
  assertEquals(fourth.recent, [false, true, true]);
  assertEquals(fourth.recent.length, RECENT_MAX);
  // 中間漏了一則（那一輪的存檔沒寫成）：那一則當作沒升溫，也認得出紀錄不是上一則的。
  const skipped = step(probeStateBefore(first, heatTurnKeys(NEXT)), NEXT);
  assertEquals(skipped.recent, [true, false, true]);
  assertEquals(
    heatMoveAllowed(
      probeStateBefore(first, heatTurnKeys(NEXT)),
      heatTurnKeys(NEXT).previous,
    ),
    false,
  );
  // `since` 只往上數到 9（PR 7 才會歸零）。
  assertEquals(step({ recent: [], since: 3 }, TALK).since, 4);
  assertEquals(step({ recent: [], since: 9 }, TALK).since, 9);
  assertEquals(probeStateBefore(null, heatTurnKeys(TALK)), null);
  assertEquals(probeStateBefore(undefined, heatTurnKeys(TALK)), null);
  // 重送、但存檔沒有記前一份（第一句）：當作沒有紀錄。
  assertEquals(probeStateBefore(first, heatTurnKeys(FIRST)), null);
});

Deno.test("沒有紀錄、但不是他的第一句（前一輪沒寫成、開關剛打開、換了新的一場）：前一則當作沒升溫，不當成「才剛開始」", () => {
  // 主審第 1 輪的序列：三句都沒升溫，第一句的紀錄沒寫成。依序執行時第三句不擲；
  // 漏寫之後第二句不能只留下 [false] 而讓第三句照溫度擲。
  const lost = step(null, TALK, { rose: false });
  assertEquals(lost.recent, [false, false]);
  assertEquals("before" in lost, false);
  assertEquals(
    heatMoveAllowed(
      probeStateBefore(lost, heatTurnKeys(NEXT)),
      heatTurnKeys(NEXT).previous,
    ),
    false,
  );
  // 第二句有升溫：第三句照樣可以擲（只少看前面不知道的那一則）。
  const rose = step(null, TALK, { rose: true });
  assertEquals(rose.recent, [false, true]);
  assertEquals(
    heatMoveAllowed(
      probeStateBefore(rose, heatTurnKeys(NEXT)),
      heatTurnKeys(NEXT).previous,
    ),
    true,
  );
  // 換了新的一場：只認這一場寫的紀錄，讀的時候就擋；上一場的紀錄不拿來擲，也不記成前一份。
  const old = step(step(null, [TALK[0]]), TALK, { move: "ask" });
  const other = heatSessionKey("session-2");
  assertEquals(probeStateOfSession(old, SESSION), old);
  assertEquals(probeStateOfSession(old, other), null);
  assertEquals(probeStateOfSession(null, SESSION), null);
  assertEquals(probeStateOfSession(undefined, SESSION), null);
  // 舊格式沒記場次：也當沒有。
  assertEquals(
    probeStateOfSession({ recent: [true], since: 1 }, SESSION),
    null,
  );
  const fresh = step(probeStateOfSession(old, other), NEXT, { session: other });
  assertEquals(fresh.recent, [false, true]);
  assertEquals(fresh.session, other);
  assertEquals("before" in fresh, false);
  // 就算有人把上一場的紀錄直接傳進來，也不會接著寫、不會記成前一份。
  const direct = step(old, NEXT, { session: other });
  assertEquals(direct.recent, [false, true]);
  assertEquals("before" in direct, false);
});

Deno.test("連著幾則一模一樣的話：每一則的指紋都不同，不會被當成同一則重送", () => {
  const same = (n: number) => {
    const turns: PracticeTurn[] = [u("嗨")];
    for (let i = 0; i < n; i++) turns.push(a("嗯"), u("今天好累喔真的"));
    return turns;
  };
  const keys = [1, 2, 3, 4, 5].map((n) => heatTurnKeys(same(n)).now);
  assertEquals(new Set(keys).size, 5);
  for (let n = 2; n <= 5; n++) {
    assertEquals(heatTurnKeys(same(n)).previous, keys[n - 2]);
    assertNotEquals(heatTurnKeys(same(n)).now, heatTurnKeys(same(n)).previous);
  }
  // 一路寫下去：每一則都不是重送，上一輪多說過就不擲。
  let stored: ProbeState | null = step(null, [u("嗨")]);
  for (let n = 1; n <= 5; n++) {
    const turns = same(n);
    assertEquals(isResend(stored, heatTurnKeys(turns)), false, String(n));
    const before = probeStateBefore(stored, heatTurnKeys(turns));
    const allowed = heatMoveAllowed(before, heatTurnKeys(turns).previous);
    assertEquals(allowed, n % 2 === 1, String(n));
    stored = step(before, turns, { move: allowed ? "share" : null });
  }
});

Deno.test("存檔讀回來：壞值、舊格式、缺欄位都不丟例外；看不懂就當沒有", () => {
  const good = {
    recent: [true, false],
    since: 4,
    moved: true,
    move: "ask",
    at: "abc123",
    session: "9zz",
    before: { recent: [true], since: 3, at: "q1" },
  };
  assertEquals(parseProbeState(good), good as ProbeState);
  // PR 4 以前、或參考版的格式（沒有 at／session／before）：讀得進來，只是不會擲。
  assertEquals(parseProbeState({ recent: [true], since: 2 }), {
    recent: [true],
    since: 2,
  });
  for (
    const bad of [
      null,
      undefined,
      "x",
      7,
      [],
      {},
      { recent: [true] },
      { since: 1 },
      { recent: "true", since: 1 },
      { recent: [1], since: 1 },
      { recent: [true, true, true, true], since: 1 },
      { recent: [true], since: -1 },
      { recent: [true], since: 10 },
      { recent: [true], since: 1.5 },
      { recent: [true], since: "1" },
      { recent: [true], since: NaN },
    ]
  ) {
    assertEquals(parseProbeState(bad), null, JSON.stringify(bad));
  }
  // 選填的幾格各自看：壞的那一格當作沒有，其他照讀。
  assertEquals(
    parseProbeState({
      recent: [],
      since: 0,
      moved: "yes",
      move: "share",
      at: 12,
      session: "有中文",
      before: { recent: [1], since: 0 },
      extra: "x",
    }),
    { recent: [], since: 0 },
  );
  assertEquals(
    parseProbeState({ recent: [], since: 0, at: "a".repeat(9) }),
    { recent: [], since: 0 },
  );
  assertEquals(
    parseProbeState({
      recent: [],
      since: 0,
      before: { recent: [], since: 1, before: { recent: [], since: 2 } },
    }),
    { recent: [], since: 0, before: { recent: [], since: 1 } },
  );
  // 從整份 recent_facts 讀：沒有 replyStyle、replyStyle 壞掉、沒有 probe 都是 null。
  const style = { version: 1, priorDecline: false, recentActs: [] };
  assertEquals(storedProbeState(null), null);
  assertEquals(storedProbeState("x"), null);
  assertEquals(storedProbeState({}), null);
  assertEquals(storedProbeState({ replyStyle: style }), null);
  assertEquals(storedProbeState({ replyStyle: { ...style, probe: 3 } }), null);
  assertEquals(
    storedProbeState({ replyStyle: { version: 2, probe: good } }),
    null,
  );
  assertEquals(
    storedProbeState({ replyStyle: { ...style, probe: good } }),
    good as ProbeState,
  );
});

Deno.test("關著的時候：讀 replyStyle 不帶出那一格，寫回去也沒有；開著才寫", () => {
  const probe: ProbeState = { recent: [true], since: 9, at: "abc" };
  const stored = {
    replyStyle: {
      version: 1,
      priorDecline: true,
      recentActs: ["acknowledge"],
      probe,
    },
  };
  const parsed = parseReplyStyleState(stored);
  assertEquals(parsed, {
    version: 1,
    priorDecline: true,
    recentActs: ["acknowledge"],
  });
  const plan = {
    primaryAct: "answer",
    policyStance: "open",
    situation: "neutral",
  } as unknown as TurnResponsePlan;
  const off = nextReplyStyleState(parsed, plan);
  assertEquals("probe" in off, false);
  assertEquals(
    JSON.stringify(off),
    JSON.stringify({
      version: 1,
      priorDecline: true,
      recentActs: ["acknowledge", "answer"],
    }),
  );
  // 就算有人把帶著 probe 的狀態傳進來，沒給第三個參數也不會寫回去。
  assertEquals(
    "probe" in nextReplyStyleState({ ...parsed!, probe }, plan),
    false,
  );
  assertEquals(nextReplyStyleState(parsed, plan, { probe }), {
    ...off,
    probe,
  });
});

// ── 守門 ──
Deno.test("她把好感那一行的標題或分數講出來：守門認得（繁簡都認）；他自己講過的字不算", () => {
  assertEquals(HEAT_RESPONSE_HIDDEN_HEADINGS, [
    "聊到現在，你對他的好感",
    "聊到现在，你对他的好感",
    // PR 7：「你對他好奇的時候」那一段的標題（`heat_probe_test.ts` 守）。
    "你對他好奇的時候",
    "你对他好奇的时候",
  ]);
  assertEquals(HEAT_RESPONSE_HIDDEN_HEADINGS[0], HEAT_FEELING_TITLE);
  const extra = { extraChineseLabels: HEAT_RESPONSE_HIDDEN_HEADINGS };
  for (
    const leak of [
      "聊到現在，你對他的好感還不錯",
      "聊到现在，你对他的好感",
      "聊到現在 你對他的好感：有好感",
    ]
  ) {
    assertEquals(hasVisibleInternalLabelLeak(leak, extra), true, leak);
    // 沒帶進來（開關關著）就跟以前一樣不攔。
    assertEquals(hasVisibleInternalLabelLeak(leak), false, leak);
  }
  // 分數形本來就攔，不靠這一張。
  assertEquals(hasVisibleInternalLabelLeak("投入度 72/100"), true);
  assertEquals(hasVisibleInternalLabelLeak("我對你的好感還好啦", extra), false);
  assertEquals(
    hasVisibleInternalLabelLeak("你說的「聊到現在，你對他的好感」是什麼", {
      ...extra,
      transcript: "聊到現在，你對他的好感 是什麼意思",
    }),
    false,
  );
});

// ── 認字不會卡住 ──
Deno.test("一長串重複的字不會讓這一張用到的認字卡住（每則上限 500 個 UTF-16 單位、最多 130 則）", () => {
  const fill = (unit: string, tail = "") =>
    unit.repeat(Math.floor((500 - tail.length) / unit.length)) + tail;
  const long = [
    fill(" "),
    fill(" \n\t", "x"),
    fill("　"),
    fill("先去", "x"),
    fill("醫院打來", "x"),
    fill("不想聊", "x"),
    fill("對不起", "x"),
    fill("晚安", "x"),
    fill("問題很多", "x"),
    "x" + " ".repeat(498) + "x",
    " ".repeat(499) + "x",
  ];
  const started = performance.now();
  for (const text of long) {
    assert(text.length <= 500, String(text.length));
    isQuietTurn(text);
    const turns: PracticeTurn[] = [];
    for (let i = 0; i < 65; i++) turns.push(u(text), a(text));
    turns.push(u(text));
    for (let i = 0; i < 20; i++) heatTurnKeys(turns);
    parseProbeState({ recent: [true], since: 1, at: text, session: text });
  }
  const elapsed = performance.now() - started;
  assert(elapsed < 2000, `認字花了 ${Math.round(elapsed)}ms`);
});
