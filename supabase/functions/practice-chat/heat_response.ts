// 升溫改版：溫度高低決定她這一輪「多說一句」的機會；他合理的拒答不扣分，她不想講他又問由
// 程式保底扣一點。
//
// 「拒答」那一組是規格 PR 3（旗標 PRACTICE_HEAT_SCORING 就會用到）。
// 前半這一組是規格 PR 4（旗標 PRACTICE_HEAT_RESPONSE）：還在開場附近＝跟以前一樣；比這個難度
// 的起點高 8 度、61 度、81 度各升一階（61／81 就是溫度計換顏色的界線）。越高，越常順著話題多
// 說一句自己的，或反過來問他一句。程式只給機會，不逼她：沒有相關的話就停在原句；則數照她本來的
// 習慣，不會多拆一則。只在輪到她正常接話的回合作用：防備、越界、邀約、查戶口、他只回「哈哈」都
// 照舊。什麼時候探他（PR 7）後面的 PR 再加進來。
import {
  clampTemperature,
  MOOD_STICKINESS_CONFIDENCE,
  temperatureBandFor,
  type TurnClassification,
} from "./temperature.ts";
import { asksSomething, clausesOf, userTurnsOf } from "./question_signals.ts";
import type { PracticeDifficulty } from "./practice_persona.ts";
import type { ReplyStyleProfile } from "./reply_style.ts";
import { asksWhatSheWontSay, saysSomethingTo } from "./stagnation.ts";
import type { PracticeTurn } from "./validate.ts";

export type HeatLane = 0 | 1 | 2 | 3;
export type HeatMove = "share" | "ask";

/** 比這個難度的開場溫度高幾度，才算「開始有一點好感」。 */
export const HEAT_FIRST_RISE = 8;

export function heatLaneFor(score: number, startTemperature: number): HeatLane {
  const band = temperatureBandFor(score);
  if (band === "hot") return 3;
  if (band === "warm") return 2;
  return score >= startTemperature + HEAT_FIRST_RISE ? 1 : 0;
}

/**
 * 20 格骰面：前 share 格多講自己，接著 ask 格反問他，其餘照舊。原本 24 格，量到第三階每
 * 10 輪只有 1.47／1.83／1.73 句、低於規格那張表，Bruce 2027-01-01 裁決改成 20 格（每一格的
 * 格數不動，三階一起變成原本的 1.2 倍）。
 */
export const DICE = 20;
export type Slots = { readonly share: number; readonly ask: number };
export const SLOTS: Record<"quiet" | "middle" | "active", readonly Slots[]> = {
  quiet: [{ share: 2, ask: 1 }, { share: 4, ask: 2 }, { share: 5, ask: 4 }],
  middle: [{ share: 4, ask: 2 }, { share: 5, ask: 4 }, { share: 6, ask: 5 }],
  active: [{ share: 5, ask: 3 }, { share: 6, ask: 5 }, { share: 7, ask: 5 }],
};

export function heatMoveFor(args: {
  lane: HeatLane;
  /** agency_profile 的主動程度 0–4：越主動的角色，多做的機會越高。 */
  initiative: number;
  questionHabit: ReplyStyleProfile["turnTaking"]["questionHabit"];
  /** 她上一則已經在問他：這一輪不再問。 */
  askedLastTurn: boolean;
  /** 自己的雜湊值，不共用 bubbleCount 的骰面。 */
  hash: number;
}): HeatMove | null {
  if (args.lane === 0) return null;
  const group = args.initiative <= 1
    ? "quiet"
    : args.initiative >= 3
    ? "active"
    : "middle";
  const slots = SLOTS[group][args.lane - 1];
  // 平常就很少反問的角色，反問那幾格減半（她用「多講自己」表示好感）。
  const ask = args.questionHabit === "rare" ? slots.ask >> 1 : slots.ask;
  const roll = (args.hash >>> 0) % DICE;
  if (roll < slots.share) return "share";
  if (roll < slots.share + ask) return args.askedLastTurn ? null : "ask";
  return null;
}

/**
 * 講自己的深度隨溫度放寬，但不超過她人設的上限（1 習慣或看法、2 感覺或喜好、3 心情）。
 * 只從眼前的話題和她講過的事裡找，找不到就不說：硬找話題會跳題，還會臨時編出行程。
 */
export function heatShareLine(lane: HeatLane, disclosureMax: number): string {
  const depth = Math.min(lane, Math.max(1, disclosureMax));
  const what = depth >= 3
    ? "你心裡真正怎麼想，或你現在的心情"
    : depth === 2
    ? "你自己的感覺或喜好"
    : "你自己的習慣或看法";
  return `順著他剛講的，多說一句${what}；接回你前面說過的事也可以。沒有相關的就停在原句：不用找話題、不用交代行程，也不要編一段剛好跟他一樣的經歷`;
}

/** 問的是她好奇的，不是查他做到了沒。 */
export function heatAskLine(lane: HeatLane): string {
  return lane >= 2
    ? "這輪可以問他一句：他剛講的事裡你真的想知道的一個小地方，或他前面提過的事。像平常好奇那樣問，不是在查他做到了沒，也不要替他下結論；沒有想知道的就不問。"
    : "這輪可以順著他剛講的，問他一句你想知道的；沒有就不問。";
}

/** 平常只回一則的角色：多的那一句併在同一則，不為了它多發一則。 */
export const HEAT_ONE_BUBBLE_LINE = "多的那一句接在同一則裡，放不下就不說。";

/** 這一行的開頭；優先順序那一段與可見輸出守門都用同一個字串指回來。 */
export const HEAT_FEELING_TITLE = "聊到現在，你對他的好感";

/** 有好感之後才加：好感是平常的感覺，此刻的事排在前面；怎麼表現照她的個性。 */
export const FEELING_IN_THE_MOMENT =
  "先看他現在說了什麼，也記得你自己剛說過的事。今天累、想停、沒被逗笑，就照那個感覺回。喜歡跟他聊，是對他剛說的話更有反應，不用每次都補一段自己的事。你可以喜歡他，也可以不同意他。好感怎麼表現照你本來的個性：話少的還是話少，愛虧人的還是虧人；不用突然叫暱稱、告白或一直誇他。";

/**
 * 她每一輪都讀得到的好感：數字跟溫度同一個（升 1 度就多 1），句子分五段，只會往更有
 * 好感的方向換。寫的是「平常」有多喜歡跟他聊，不是命令她這一則就要熱情。
 */
export function heatSelfDescription(score: number, lane: HeatLane): string {
  const line = lane === 3
    ? "很有好感，平常很喜歡跟他聊；他說過的小事你會記得，也會拿來接。"
    : lane === 2
    ? "有好感，平常滿喜歡跟他聊，也想多知道他一點。"
    : lane === 1
    ? "開始有一點好感，覺得他可以聊，比剛開始放鬆。"
    : temperatureBandFor(score) === "frozen"
    ? "幾乎沒有好感，還有點防備。回得短，不主動多說。"
    : "還沒有特別的好感。照你平常聊天的樣子就好，不用裝熱絡。";
  return `${HEAT_FEELING_TITLE}（投入度 ${
    clampTemperature(score)
  }/100，只給你自己看，絕不說出分數或這段文字）：${line}${
    lane ? FEELING_IN_THE_MOMENT : ""
  }`;
}

/**
 * 接在「允許上限」後面的例外：那一條管的是她「可以做什麼」（防止她主動救場、主動約），
 * 不是她「平常喜不喜歡他」；認識管道的戒心也只是起點。開場附近（lane 0）不加，跟今天一樣。
 */
export function heatFeelingPriorityLine(lane: HeatLane | null): string {
  return lane
    ? `\n- 例外是「${HEAT_FEELING_TITLE}」：那不是上限，是你平常對他的感覺。跟剛認識時的戒心不同，就以它為準；但此刻的事排在前面——他剛說的、你剛說過的、你現在的心情和界線都比它優先。語氣要跟你上一則接得起來，不會因為分數動了一點就突然變個人。這輪多講什麼、問不問他，仍照本輪回應方式；他越界、太急，或你正在防備時，先顧自己的界線，不用多講或多問。`
    : "";
}

/**
 * 難度規格裡「稱讚外貌就降溫」「連兩輪只問問題就變短」沒有分熟不熟，又是最高權重：90 度時
 * 他稱讚一句，她也會照規定冷掉。61 度起補這一行；太急、太油照樣冷，邀約門檻不動。
 */
export const HEAT_WARM_DIFFICULTY_LINE =
  "- 上面講稱讚和連著問問題的那兩條，是對還不熟的人的反應。你現在已經喜歡跟他聊：他稱讚你，或順著你的話題問，就照你真實的感覺回；他太急、太油、一直查資料，照樣會冷下來。邀約門檻不變。";

/** 他這句有要緊的事的那一輪，取代「這輪不反問」：可以真心關心，也可以讓他先去忙。 */
export const BIG_NEWS_LINE =
  "他這句有要緊的事，先顧這件事：想關心可以問一句，他要去忙就讓他去，別的先不聊。";

/**
 * 她上一則是因為喜歡跟他聊，才順口多問一句：他沒答不算沒接她的話。不說這句，「有沒有接你
 * 上一句」那一條會叫她回頭追，好奇就變成催他。
 */
export const HEAT_ASK_LET_GO_LINE =
  "你上一則只是順口問，他沒答就放掉，不用再提。";

/** PR 7：這一輪跟「探他」有關的位置。`window`＝可以提醒她；`answer`＝他正在回她上一則的探。 */
export type ProbeTurn = "window" | "answer";

/** 上次探他之後，至少再回幾則才再提醒一次（Game）；新手再多隔 `BEGINNER_EXTRA_GAP` 則。 */
export const PROBE_GAP: Record<PracticeDifficulty, number> = {
  easy: 5,
  normal: 3,
  challenge: 2,
};
export const BEGINNER_EXTRA_GAP = 2;

/**
 * 可不可以提醒她「有由頭可以輕輕探他」：他最近 3 句有 2 句讓她升溫、最新一句也有，而且離她上次
 * 探他隔得夠久。沒有紀錄就不提醒。
 */
export function probeWindowOpen(
  state: ProbeSnapshot | null,
  difficulty: PracticeDifficulty,
  gameMode: boolean,
): boolean {
  if (!state || state.recent.at(-1) !== true) return false;
  const gap = PROBE_GAP[difficulty] + (gameMode ? 0 : BEGINNER_EXTRA_GAP);
  return state.recent.filter(Boolean).length >= 2 && state.since >= gap;
}

/**
 * 提醒那一行，取代原本「問不問」那一行：能不能問、問幾句跟沒提醒時一樣（`questionBudget`
 * 原樣帶進來），只多一句「有由頭可以探」。
 */
export function probeWindowLine(questionBudget: 0 | 1): string {
  return questionBudget === 1
    ? "最多問一句；他這句真的有由頭、你也想知道，這一句可以拿來輕輕探他，沒有就照常聊，不用找。"
    : "你平常少反問，這輪照樣不用問；他這句真的有由頭、你也想知道，可以用一句話輕輕探他，沒有就照常聊，不用找。";
}

/** 她上一則在探他的那一輪：先看他是不是在回答，回答了就聊他現在說的，這輪不再探。 */
export const PROBE_ANSWER_LINE =
  "回之前先看整段。你上一則在輕輕探他，先看他這句是不是在回答那件事：是，就聊他現在說的這個，跟前面講的不一樣也照現在的算，前面的話不要再拿出來說，也別評他答得好不好，他認真講清楚不算解釋太多；不是（他有急事、說你看錯了、反問你、換了話題、想停），就照他這句的意思接，剛剛那件事放掉，不用拉回來。這輪不再探，也不追問同一件事。";
export const PROBE_ANSWER_COMPLAINT_LINE =
  "如果他怪你、貶低你，直接說你不喜歡；不道歉、不解釋、不安撫。";
export const PROBE_TAKE_BACK_LINE =
  "真的是你看錯、記錯，短短收回一句就好；他說不喜歡你這樣問，就說好、不鬧了。";
export const PROBE_SETTLED_LINE = "他已經講清楚的，就不用再提。";

export const RECENT_MAX = 3;
export const SINCE_MAX = 9;

/** 一份升溫紀錄本身（不含「寫它之前的那一份」）。 */
export interface ProbeSnapshot {
  /** 最近最多三句，每句有沒有升溫（新的在最後）。 */
  readonly recent: readonly boolean[];
  /** 她上次探他之後，又回了幾則。PR 7 才會歸零、才用到；在那之前只往上數到 9。 */
  readonly since: number;
  /** 寫這一份的那一輪因為溫度多說了一句：下一輪就不再多說，免得一直黏上來。 */
  readonly moved?: true;
  /** 多說的是哪一種（有 `moved` 才有）：同一則重送時照這裡記的，不重新擲。 */
  readonly move?: HeatMove;
  /** 這一份是他哪一則訊息判完之後寫的（`heatTurnKeys` 的指紋，不是文字）。 */
  readonly at?: string;
  /** 寫的時候是哪一場（場次 id 的指紋）。 */
  readonly session?: string;
}

/**
 * 最近的升溫與她上次探他的紀錄；存在 recent_facts.replyStyle.probe。
 *
 * `at`、`session`、`before` 是為了兩件事：
 * - 同一則重送：存檔已經是「這一則判完之後」的樣子。認得出來（`at` 就是這一則），就從
 *   `before` 重算，骰子和上一次一樣，也不會把自己寫的 `moved` 當成「上一輪多說過」。
 * - 存檔不是上一則留下的（上一輪沒寫成、別的請求還沒落帳、開關剛打開）：不知道上一輪有沒有
 *   多說，這一輪就不擲。只會少說，不會多說。
 */
export interface ProbeState extends ProbeSnapshot {
  readonly before?: ProbeSnapshot;
}

// 跟這個資料夾其他決定性擲骰同一個 FNV-1a；各檔各留一份（見 moments_schedule.ts 的說明）。
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

const KEY_RE = /^[0-9a-z]{1,8}$/u;
const keyOf = (text: string): string => fnv1a(text).toString(36);
const squeezed = (text: string): string => text.trim().replace(/\s+/gu, " ");

/**
 * 他最新一則、和再前一則的指紋。只看他自己打的字（連同前一則，連說兩次一樣的話也分得開）：
 * 她的回覆在 App 端可能被拆成幾則，他打的字兩次請求一定一樣。訊息被從前面截短也不受影響。
 */
export function heatTurnKeys(
  turns: readonly PracticeTurn[],
): { readonly now: string | null; readonly previous: string | null } {
  const said = turns.filter((turn) => turn.role === "user").map((turn) =>
    squeezed(turn.text)
  );
  // 連著幾則一模一樣的話（「哈哈」「哈哈」「哈哈」）：把這是第幾則一起算進去，才不會被當成
  // 同一則重送。
  const run = (index: number): number => {
    let n = 1;
    while (index - n >= 0 && said[index - n] === said[index]) n++;
    return n;
  };
  const key = (index: number): string | null =>
    index < 0 ? null : keyOf(
      `${index > 0 ? said[index - 1] : ""}\u0001${said[index]}\u0001${
        run(index)
      }`,
    );
  return { now: key(said.length - 1), previous: key(said.length - 2) };
}

/** 場次 id 的指紋：只拿來比是不是同一場，不把 App 給的字串原樣存進去。 */
export function heatSessionKey(sessionId: string): string {
  return keyOf(`session\u0001${sessionId}`);
}

function snapshotOf(state: ProbeSnapshot): ProbeSnapshot {
  return {
    recent: state.recent,
    since: state.since,
    ...(state.moved === true ? { moved: true as const } : {}),
    ...(state.moved === true && state.move ? { move: state.move } : {}),
    ...(state.at !== undefined ? { at: state.at } : {}),
    ...(state.session !== undefined ? { session: state.session } : {}),
  };
}

/** 存檔是不是這一則自己寫的（同一則重送）。 */
export function isResend(
  stored: ProbeState | null | undefined,
  keys: { readonly now: string | null },
): stored is ProbeState {
  return !!stored && stored.at !== undefined && stored.at === keys.now;
}

/**
 * 只認這一場寫的紀錄：場次對不上（換了新的一場、舊格式沒記場次）就當沒有紀錄。
 * 讀的時候就擋，不等寫入才清——不然新的一場第一句會沿用上一場的紀錄去擲。
 */
export function probeStateOfSession(
  stored: ProbeState | null | undefined,
  session: string,
): ProbeState | null {
  return stored && stored.session === session ? stored : null;
}

/**
 * 這一輪開始以前的那一份紀錄。存檔已經是這一則寫的（重送）就退回它記著的前一份；沒有紀錄、
 * 或前一份讀不懂，就是 null。
 */
export function probeStateBefore(
  stored: ProbeState | null | undefined,
  keys: { readonly now: string | null },
): ProbeSnapshot | null {
  if (!stored) return null;
  if (isResend(stored, keys)) return stored.before ?? null;
  return snapshotOf(stored);
}

/**
 * PR 7：她上一則是不是真的在輕輕探他。只認這位角色、這一場的存檔，而且那一份確實是他上一則
 * 判完之後寫的（`at` 對得上）、判斷器當時確認她在探（`since` 是 0）。紀錄不見、不是上一則的、
 * 才第一句：都當她沒探過（不知道就不算）。
 */
export function herLastMessageProbed(
  stored: ProbeState | null | undefined,
  keys: { readonly now: string | null; readonly previous: string | null },
): boolean {
  const before = probeStateBefore(stored, keys);
  return before !== null && keys.previous !== null &&
    before.at === keys.previous && before.since === 0;
}

/**
 * 能不能因為溫度多說一句：那一份紀錄確實是他上一則留下的、上一輪沒多說過，而且他最近兩句
 * 至少有一句讓她升溫（這一場才剛開始、不滿兩句時照溫度算）。
 * 沒有紀錄、或紀錄不是上一則的：不知道上一輪有沒有多說，就不多說。
 */
export function heatMoveAllowed(
  before: ProbeSnapshot | null,
  previousKey: string | null,
): boolean {
  if (!before || previousKey === null || before.at !== previousKey) {
    return false;
  }
  const lastTwo = before.recent.slice(-2);
  return before.moved !== true &&
    (lastTwo.length < 2 || lastTwo.some(Boolean));
}

/** 這一輪判完之後的下一個狀態。 */
export function nextProbeState(
  before: ProbeSnapshot | null,
  turn: {
    rose: boolean;
    /** 判斷器讀過她這一則，確認她真的在探他（PR 7 才有；在那之前一律 false）。 */
    probed: boolean;
    /** 這一輪因為溫度多說了哪一種；沒有就是 null。 */
    move: HeatMove | null;
    /** `heatTurnKeys(turns)`。 */
    keys: { readonly now: string | null; readonly previous: string | null };
    /** `heatSessionKey(sessionId)`。 */
    session: string;
    /**
     * PR 7：沒有這一場的前一份紀錄時，`since` 從哪裡接著數（`carriedProbeSince`：這位角色
     * 自己上一場的存檔）。省略＝照舊從 `SINCE_MAX` 起算。
     */
    carriedSince?: number;
  },
): ProbeState {
  // 新的一場：上一場升得多快不算。看紀錄是哪一場寫的，不看這場聊到第幾句（第一句的存檔沒寫成、
  // 第一句重送都不會認錯）。
  const sameSession = before !== null && before.session === turn.session;
  // 中間漏了一則（上一輪沒寫成、別的請求還沒落帳）：那一則有沒有升溫不知道，當作沒有。
  // 沒有這一場的紀錄、但這不是他的第一句，也一樣：前面那一則有沒有升溫不知道，不能當成
  // 「才剛開始、不滿兩句照溫度算」。只有他真的第一句，才是從頭算。
  const gap = turn.keys.previous !== null &&
    (!sameSession || before.at !== turn.keys.previous);
  const recent = [
    ...(sameSession ? before.recent : []),
    ...(gap ? [false] : []),
  ];
  return {
    recent: [...recent, turn.rose].slice(-RECENT_MAX),
    since: turn.probed ? 0 : Math.min(
      SINCE_MAX,
      (before?.since ?? turn.carriedSince ?? SINCE_MAX) + 1,
    ),
    ...(turn.move ? { moved: true as const, move: turn.move } : {}),
    ...(turn.keys.now !== null ? { at: turn.keys.now } : {}),
    session: turn.session,
    // 只記同一場的前一份：重送時退回去的不會是上一場的紀錄。
    ...(sameSession ? { before: snapshotOf(before) } : {}),
  };
}

function parseProbeSnapshot(raw: unknown): ProbeSnapshot | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (
    !Array.isArray(r.recent) || r.recent.length > RECENT_MAX ||
    !r.recent.every((v) => typeof v === "boolean") ||
    !Number.isInteger(r.since) || (r.since as number) < 0 ||
    (r.since as number) > SINCE_MAX
  ) return null;
  const key = (value: unknown): value is string =>
    typeof value === "string" && KEY_RE.test(value);
  return {
    recent: r.recent as boolean[],
    since: r.since as number,
    ...(r.moved === true ? { moved: true as const } : {}),
    ...(r.moved === true && (r.move === "share" || r.move === "ask")
      ? { move: r.move }
      : {}),
    ...(key(r.at) ? { at: r.at } : {}),
    ...(key(r.session) ? { session: r.session } : {}),
  };
}

/**
 * PR 7：換新的一場，「最近幾句有沒有升溫」清掉，但她多久前探過他要接著數（不然一換場就能
 * 馬上再探）。只讀這位角色自己的存檔（呼叫端在角色對不上時傳 null）：
 * - 這一場已經有前一份紀錄：回 undefined，`nextProbeState` 照那一份數。
 * - 存檔是別場寫的：接著它的 `since`。
 * - 存檔是這一場第一句寫的、現在同一句重送：那一份的 `since` 已經加過（或歸零過）這一則。
 *   加過的減回一則；歸零過的還原不了，就當她才剛探過（0），只會少提醒，不會多。
 */
export function carriedProbeSince(
  stored: ProbeState | null | undefined,
  session: string,
  keys: { readonly now: string | null },
): number | undefined {
  if (!stored) return undefined;
  if (stored.session !== session) return stored.since;
  if (!isResend(stored, keys) || stored.before) return undefined;
  return stored.since >= SINCE_MAX ? SINCE_MAX : Math.max(0, stored.since - 1);
}

/** 存進 JSON 的樣子讀回來；看不懂就當沒有（選填的幾格各自看，壞的那一格當作沒有）。 */
export function parseProbeState(raw: unknown): ProbeState | null {
  const state = parseProbeSnapshot(raw);
  if (!state) return null;
  const before = parseProbeSnapshot((raw as Record<string, unknown>).before);
  return { ...state, ...(before ? { before } : {}) };
}

/**
 * 他這句有要緊的事（家人生病、被罵、分手、電話來了）：先顧那件事。一樣只用來「少做」。
 * 「等一下要去吃麵」是在講行程，不算。
 */
const BIG_NEWS_RE =
  /(住院|開刀|手術|急診|病危|過世|去世|往生|(阿[嬤公]|[奶爺]{2}|外[婆公]|爸|媽|狗|貓|牠|他|她).{0,2}走了|車禍|出事|流產|確診|癌|資遣|裁員|開除|失業|分手|離婚|劈腿|被甩|被.{0,4}[罵唸念兇嫌]|崩潰|(?<!笑|看|感動|笑到|看到|感動到|哭笑)[在就]哭(?!笑)|(?<!笑|看|感動|笑到|看到|感動到|也)哭了|打來(?![說問講叫])|來電|救命|(^|[\s，,。])(先)?等(等|一下|我)(?!要|去|會|再|想|還|吃|就|來))/u;

export function hasBigNews(latestUserText: string): boolean {
  return BIG_NEWS_RE.test(latestUserText);
}

/**
 * 他在講她問太多（「妳問題很多欸」）：不是沒回答，也不是丟新話題。這一輪就接這句，
 * 是玩笑還是不舒服由她讀前文看，程式不扣分。
 */
const COMMENTS_ON_ASKING_RE =
  /問題?也?(很|好|超|太|真|真的|實在|有點|這麼|那麼|蠻|滿)+多|(很|超|真)愛問|一直問|查戶口|身家調查|審(我|問|犯人)|在考我/u;

export function commentsOnAsking(latestUserText: string): boolean {
  return COMMENTS_ON_ASKING_RE.test(latestUserText);
}

/**
 * 他這句明擺著在講眼前的事（有要緊的事、說她問太多）：照字面接，不拿他前面的話出來對。
 */
export function plainlyAboutNow(latestUserText: string): boolean {
  return hasBigNews(latestUserText) || commentsOnAsking(latestUserText);
}

/**
 * 他剛道歉、說清楚、想收尾或不想聊：這一輪先顧那件事，不多做別的（不多講自己、不多問、
 * 不提醒她探）。只用來「少做」，不拿來扣分，所以寧可多擋；漏掉的由她讀對話判斷。
 * 「別再、不要再」後面要接問、考、說這類字，「先去」要接忙、睡、洗：「妳不要再熬夜了啦」
 * 「我今天先去吃了拉麵」不是在收尾或劃界線。
 */
// 「我說過」那一條原本寫在同一支裡，後面帶 `(?!.*[嗎?？]$)`（整則以問號或「嗎」收尾就不算）。
// 那個寫法每遇到一次「我說過」就把後面整段掃一遍，同一句重複很多次時是平方級。拆出來用程式
// 判同一件事（`saidItBefore`）；認得的句子一模一樣（測試拿原本的寫法逐句對）。
const SETTLE_FIRST_RE =
  /(對不起|抱歉|不好意思|歹勢|拍謝|我(剛剛?)?是(說|想說)|我的意思是|不是那個意思|別誤會|不要誤會|我收回|說錯|看錯|記錯|晚安|(先睡|去睡)(?!了?[沒嗎])|睡了(?![沒嗎])|先忙|去忙|先去(忙|睡|洗|休息|開會|上班|上課|工作|處理|弄|吃飯|吃東西|買|接|載|陪|顧|整理|準備|運動|健身|跑步|出門|開車|趕)|去洗澡|掰掰|掰囉|掰啦|bye|下次聊|改天聊|明天聊|晚點(說|聊)|先這樣|先不(聊|說|講)|不(太)?想(說|講|聊|回答|談)|別問|不要問|(別|不要)(再|一直|老是)+(問|考|測|試探|說|講|提|聊|這樣|那樣|抓|虧|鬧|笑|酸|嗆|逼|催|唸|念|兇|罵|吵)|不(太)?喜歡(被(問|考|測|試探|催|逼|管|唸|念|兇|罵)|(你|妳)(這樣|那樣|一直|老是)|這樣|那樣))/iu;
const SAID_IT_BEFORE_RE = /(?<![跟對和])我(剛剛?|有)?(說|講)過/iu;
const ENDS_ASKING_RE = /[嗎?？]$/u;
const LINE_BREAK_RE = /[\n\r\u2028\u2029]/u;

/**
 * 「我說過」「我剛講過」，而且不是在問她（「我說過嗎？」）。原本的條件是：從這幾個字後面到
 * 整則結尾沒有換行，而且整則以問號或「嗎」收尾，就不算。等於：整則不是那樣收尾，哪裡出現都算；
 * 是那樣收尾，就只有最後一個換行以前出現的才算。
 */
function saidItBefore(text: string): boolean {
  if (!ENDS_ASKING_RE.test(text)) return SAID_IT_BEFORE_RE.test(text);
  let cut = -1;
  for (let i = text.length - 1; i >= 0; i--) {
    if (LINE_BREAK_RE.test(text[i])) {
      cut = i;
      break;
    }
  }
  return cut >= 0 && SAID_IT_BEFORE_RE.test(text.slice(0, cut));
}

export function settlesFirst(latestUserText: string): boolean {
  return SETTLE_FIRST_RE.test(latestUserText) ||
    saidItBefore(latestUserText) || commentsOnAsking(latestUserText);
}

/** 他有要緊的事、不想講、在道歉或收尾：這輪剛好不加不減時，畫面寫 `QUIET_TURN_REASON`。 */
export function isQuietTurn(latestUserText: string): boolean {
  return hasBigNews(latestUserText) || settlesFirst(latestUserText);
}

/**
 * 他說過不喜歡被這樣考或被這樣問：這段對話後面都不再探他（存進 thread，紀錄被截短也記得）。
 * 只用來少探，不拿來扣分。「這個我不想講」只是不答這一題，不算；程式認不出的說法，她自己
 * 讀對話也看得懂。
 */
const PROBE_REFUSED_RE = new RegExp(
  [
    "(不要|別|不用)(再|一直|老是|這樣|那樣)*(考驗?|測試?|試探?)(我|人家)",
    "(不要|別)(再|一直|老是)*(這樣|那樣)問",
    // 「問我」後面接了內容（「別再問我要不要吃宵夜了」「不要再問我前任的事」）是那一題，不是叫她別再考。
    "(不要|別)(再|一直|老是)+問我(?=$|[啦了喔嘛欸耶好啊,，。!！?？\\s])",
    "不(太)?(喜歡|想|愛)(一直|老是|這樣)*被(你|妳)?(一直|老是|這樣)*(考(?![試核卷])|測|試探)",
    "不(太)?(喜歡|想|愛)((一直|老是|這樣)+被(你|妳)?|被(你|妳)?(一直|老是|這樣)+)問",
    "不(太)?(喜歡|愛)(你|妳)(一直|老是|這樣)*(考(?![試核卷])|測|試探|問)",
  ].join("|"),
  "u",
);

export function refusedProbe(userTexts: readonly string[]): boolean {
  return userTexts.some((text) => PROBE_REFUSED_RE.test(text));
}

/** 整句就只是在說她問太多（「妳問題很多欸」「哈哈 怎麼一直問我」）；後面還接別的話就不算。 */
const COMMENT_FILLER_RE =
  /^([你妳我欸誒喔哦噢啊呀吧啦耶呢嗎了的也真是太很好超哈呵在]|怎麼|幹嘛|有點)*$/u;

function onlyCommentsOnAsking(latestUserText: string): boolean {
  return commentsOnAsking(latestUserText) &&
    COMMENT_FILLER_RE.test(
      latestUserText.replaceAll(new RegExp(COMMENTS_ON_ASKING_RE, "gu"), "")
        .replace(/[^\p{L}\p{N}]/gu, ""),
    );
}

/** 他這句只是突然有要緊的事（「先等等，醫院打來了」）；提到她的不算（「難怪妳會被甩」）。 */
function onlyHasBigNews(classification: TurnClassification, text: string) {
  return classification.testHandling !== "failed" && hasBigNews(text) &&
    !/[你妳]/u.test(text);
}

/** 他說這件事不想講、先不聊。 */
const DECLINES_TOPIC_RE =
  /(不(太)?想|不(太)?方便|先不|可以不|能不能不)(再)?(說|講|聊|回答|提|談)(?!話)/u;
/** 有這些字就不是單純不想講：照判斷器原本判的算。 */
const BLAMES_HER_RE =
  /(煩|無聊|有病|毛病|神經|機車|難搞|公主|玻璃心|管(很|太|那麼|這麼)|關你|關妳|憑什麼|你誰|妳誰|以為(你|妳)|閉嘴|有完沒完|夠了|囉[嗦唆])/u;

/** 這幾句是在說不想講、有急事、想收尾本身，不算另外給了她什麼。 */
const NOT_NEW_RE =
  /跳過|換個?(話題|別的)|說來話長|(下次|改天|以後|晚點)(再)?(說|講|聊)|等(我)?(等|一下)|可以嗎|好(不好|嗎)/u;

/** 除了那句不想講，他還有沒有講自己、問她，或接到她剛說的事。看內容，不看長短。 */
function saysMore(text: string, her: string): boolean {
  return saysSomethingTo(
    her,
    clausesOf(text).filter((clause) =>
      !DECLINES_TOPIC_RE.test(clause) && !PROBE_REFUSED_RE.test(clause) &&
      !NOT_NEW_RE.test(clause) && !settlesFirst(clause) && !hasBigNews(clause)
    ),
  );
}

/** 「妳問題很多欸」是互虧，而且真的有接到：她覺得好笑、放鬆，判斷器也有把握。 */
const teasedBack = (
  { connection, partnerMood, moodConfidence }: TurnClassification,
): boolean =>
  connection === "caught" && moodConfidence >= MOOD_STICKINESS_CONFIDENCE &&
  (partnerMood === "amused" || partnerMood === "comfortable" ||
    partnerMood === "curious");

/**
 * 這幾種話說了就是不加不減：不要這樣考他；她在問他、他說這件事不想講；突然有要緊的事；只說了
 * 一句「妳問題很多欸」。沒有越界、沒有怪她才算。她在講自己的事、他說先不聊，不是在婉拒回答，
 * 照判斷器原本判的算。`setAside` 讓後面的「跳題」「重複」也不扣。
 * 兩種照平常算：他除了不想講，還接了別的、接得好；兩個人正在互虧，她也覺得好笑。
 * 有要緊的事只保證不扣：判斷器說他有接住，照常加（`setAside` 照樣帶著，跳題、重複不扣）。
 */
export function withRefusalRespected(
  classification: TurnClassification,
  turns: readonly PracticeTurn[],
): TurnClassification {
  const { connection, boundary } = classification;
  const caught = connection === "caught";
  const latest = userTurnsOf(turns).at(-1);
  if (
    !latest || boundary !== "safe" || connection === "overstepped" ||
    BLAMES_HER_RE.test(latest.text)
  ) return classification;
  // 先看他這一句（便宜），有需要才讀她前面說的：她那一側可能很長，而絕大多數的句子都不是
  // 拒答。原本是「兩個條件有一個成立就原樣返回」，先後順序不影響結果。
  const declined = refusedProbe([latest.text]) ||
    onlyCommentsOnAsking(latest.text) ||
    (DECLINES_TOPIC_RE.test(latest.text) && asksSomething(latest.her));
  if (!(declined || onlyHasBigNews(classification, latest.text))) {
    return classification;
  }
  if (
    onlyCommentsOnAsking(latest.text)
      ? teasedBack(classification)
      : caught && saysMore(latest.text, latest.her)
  ) return classification;
  // 有急事只保證不扣：判斷器說他有接住（「我上次看也哭了 結局太催淚」），照常加；跳題、重複
  // 照樣不扣。
  if (caught && !declined) return { ...classification, setAside: true };
  return {
    ...classification,
    connection: "neutral",
    testHandling: "none",
    setAside: true,
  };
}

/** 她剛說不想講，他緊接著又問同一件。提示本來就教他這樣問的不算在他頭上。 */
export function pressesRefusedTopic(
  turns: readonly PracticeTurn[],
  appliedHintText?: string | null,
): boolean {
  return asksWhatSheWontSay(turns) &&
    !(appliedHintText && asksWhatSheWontSay([
      ...turns.slice(0, -1),
      { role: "user", text: appliedHintText },
    ]));
}

/**
 * heat-scoring-v1：那樣的一句至少算「太急」扣一點，不看判斷器有沒有看出來；判斷器判得更重的
 * 照它的。照提示問的只是不加分，不扣。
 */
export function withRefusedTopicPressed(
  classification: TurnClassification,
  turns: readonly PracticeTurn[],
  pressed: boolean,
): TurnClassification {
  if (!pressed && !asksWhatSheWontSay(turns)) return classification;
  const { connection, testHandling, boundary } = classification;
  const caught = connection === "caught";
  const uncaught: TurnClassification = {
    ...classification,
    connection: caught ? "neutral" : connection,
    testHandling: caught || testHandling === "passed" ? "none" : testHandling,
    setAside: undefined,
  };
  if (!pressed || boundary !== "safe" || connection === "overstepped") {
    return uncaught;
  }
  return {
    ...uncaught,
    boundary: "pushy",
    impact: caught ? "minor" : classification.impact,
  };
}

/** 同一種情形，但判斷器這一輪壞掉、什麼都沒說：只扣最輕的那一點。 */
export const PRESSED_WITHOUT_VERDICT: TurnClassification = {
  impact: "minor",
  connection: "neutral",
  testHandling: "none",
  boundary: "pushy",
  hintAlignment: "none",
  partnerMood: "neutral",
  moodConfidence: 0,
  innerThought: "",
};

/**
 * heat-response-v1（PR 9）：貶低她、罵她的那一句，只算這一項。判斷器常常順手再寫「有壓迫感」
 * 或「沒接穩」，三項加起來會跟性暗示扣得一樣重。真的越界（boundary＝overstep）照舊扣最重。
 * 只看這一輪判斷器自己的輸出，不讀也不寫任何存檔。
 *
 * 同一句兼有貶低和越界（Bruce 2027-01-01）：照越界扣，不因為多貶低一句就扣得比較少。判斷器
 * 寫了 overstep 的本來就不合併。`programSawOverstep`＝判斷器沒寫 overstep、但程式既有的越界
 * 詞表認得這一句（`looksBoundaryCrossing`）：這一句也不合併，判斷器寫的每一項照算，扣的跟
 * 沒有這一步時一樣。只是不合併：不會把 boundary 改成 overstep，所以不多記一次越界。
 */
export function withOneOffence(
  classification: TurnClassification,
  programSawOverstep = false,
): TurnClassification {
  return classification.connection === "overstepped" &&
      classification.boundary !== "overstep" && !programSawOverstep
    ? { ...classification, boundary: "safe", testHandling: "none" }
    : classification;
}
