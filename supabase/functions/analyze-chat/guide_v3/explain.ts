// 兩段式「正常回覆」實驗的第三次呼叫（開關 ANALYZE_GUIDE_V3_TWO_STAGE，Eric 2026-10-19 兩段式實驗）：
// 卡都定稿送出之後，用說明書替每張卡寫一兩句「為什麼這樣回」給用戶看（Bruce 10/19「先生成回覆，
// 再用說明書的內容來教」；Eric「教用戶 Chris 的紅藥丸，說明為什麼」）。寫卡拿掉的 A1、「每張卡都要
// 有他的態度」、快檢「有他」與帶張力原本的定義，都在這一步看得到。失敗只是沒有說明：卡與扣費不變。
import {
  type Closeness,
  CLOSENESS_TEXT,
  DIRECTION_LABEL,
  DIRECTION_LABEL_V2,
  DIRECTION_TEACHING_V2,
  type DirectionTeaching,
  FIRST_ACCEPT_TEACHING,
  GAME_TERMS,
  HER_NEED_TEXT,
  type HerNeed,
} from "./card_directions.ts";
import { PROMPT_LEAK_DEFENSE_DIRECTIVE } from "../../_shared/prompt_leak_guard.ts";
import type { GuideV3Entry } from "./entries.ts";
import { GUIDE_V3_SECTIONS, type GuideV3SectionId } from "./guide_text.ts";
import { GUIDE_V37_GENERAL_HEADER } from "./guide_v37.ts";
import { vetCoachText } from "./finalize.ts";
import type { LIGHTS, ReadTags } from "./read_tags.ts";
import type { CardSpec, HisMethod, PraiseStyle, Task } from "./rules.ts";
import { cardTaskText } from "./prompts.ts";
import {
  applyLineEdits,
  HAPPY_SHARE_TASK,
  NATURAL_INVITE_A5_EDITS,
  praiseSection,
  specAnswerParts,
  TENSION_STYLE_A5_EDITS,
  TWO_STAGE_A5_EDITS,
  TWO_STAGE_METHOD_LABEL,
} from "./two_stage_prompts.ts";

/// 說明步驟的結構化輸出（json_schema）：每張卡一段。
export const EXPLAIN_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["explanations"],
  properties: {
    explanations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["card", "text"],
        properties: {
          card: { type: "integer" },
          text: { type: "string" },
        },
      },
    },
  },
};

const EXPLAIN_ROLE =
  "你是 VibeSync 對話分析的「說明」步驟：回覆卡已經寫好、也給用戶看了，你替每張卡寫一段「為什麼這樣回」，讓用戶看懂這樣回的道理，下次自己也會。";

const EXPLAIN_RULES = `## 說明怎麼寫
- 寫給用戶本人看：稱他「你」，對象稱「她」。
- 每張卡寫 1–2 句白話的繁體中文：先講這張接住了她的哪一點，再講這樣回在兩人之間起什麼作用。
- 道理從下面的說明書來，但要換成一般人聽得懂的白話：不寫段落代號或條目編號，不整句照抄說明書；真的要用說明書裡的名稱，放在括號裡。
- 只講卡片實際寫到的東西：不改寫卡片、不另外建議怎麼回，也不替卡片多加意思。
- 她的話只在講清楚時才引，幾個字就好；不評斷她這個人，講她的意思時只講判讀看得出來的。
- 自己說收到、收下或記下，評她的語氣、用字、貼圖或表情，被她誇時順勢誇自己，該直接誇時還繞彎吊著她：這些都不算優點，說明不誇、也不替它們找理由；卡片剛好有的話，只講它其他做對的地方。`;

/// 帶張力改寫法 v2（Bruce 2026-10-21「改」）開時說明多的一條：說明跟寫卡用同一把尺（寫卡那三條不要），不把
/// 打分、說她用意、擺架子講成優點。
export const TENSION_STYLE_EXPLAIN_RULE =
  "- 帶張力的卡：替她打分、說她別有用意、把自己擺得比較厲害，都不算優點，說明不誇。";

/// 上面那一條的外洩哨兵（開關開才比）。
export const TENSION_STYLE_EXPLAIN_SENTINELS: readonly string[] = [
  "帶張力的卡：替她打分",
];

/// 走向第二版（開關 ANALYZE_GUIDE_V3_DIRECTIONS_V2；Bruce 2026-11-11 在 PR #121 裁決：卡片照〈極致自然整合版 v2〉寫成真實
/// 反應，「為什麼這樣回」照 Chris 原意、名詞放括號；11/12 第 4 輪：名詞對得上才用、不推到感情、不教裝懂、講真實判斷）開時說明
/// 多的一段。同一個開關狀態下固定，放系統提示詞可以快取。第 5 輪改成五種接法後，第二條括號裡的例子跟著換成五種接法表達的東西
///（Bruce 第 4.6 節：說明的名字與道理跟著換），其他照第 4 輪（第 13 題 A：說明照這樣可以）。11/13 排法改成先出一般的回法後
///（工程說明第 4.8 節），括號裡多「對那件事的反應」、拿掉不再排的輕微推進（「一點好感或下次的可能」）。
const EXPLAIN_V2_RULES: readonly string[] = [
  "- 先講她這輪在做什麼，再講這張用了什麼動作、為什麼，最後講她可能的反應；一兩句。",
  "- 講清楚這張表達了什麼（順著聊下去、對那件事的反應、他的自信、一個玩笑、他的感受），以及這樣的真實反應為什麼有用、對應哪個名詞；第一張單純接住的，講為什麼先接住就夠。",
  "- 名詞放在括號裡、只寫名詞本身，只用下面名詞表的，照名詞表的意思講；一段最多一個。同一組卡盡量用不同的名詞。",
  "- 講她的反應用「可能、多半、如果」；她這輪在表現好感，或在跟你解釋自己時，才直接說她在投入。不寫她在考你、她在追你。",
  "- 把效果講成真實反應自然帶來的，不講成操控步驟：不寫「先推她，她就會……再給認可」「這樣她就會想證明自己」。",
  "- 名詞只在真的對得上時用，對不上寫「不用」：稱讚歌、店、事情不是賦格（賦格是欣賞她這個人做的事）；說自己的喜好不一定是失格；她開玩笑不等於好感；她回答一個問題不等於在投入。",
  "- 她的反應只寫一句看得出來的，不推到感情（不寫「她會覺得你們之間真的有點什麼」）；她明說喜歡、明說想見面才寫她在示好。",
  "- 卡片評論了他不一定知道的事（沒聽過的歌、店家細節）時，說明提醒改成真實情況，不替它找理由。",
  "- 說明講真實判斷：她在做什麼、你知道什麼不知道什麼、為什麼這樣接就夠；不是每張都要講出技巧。",
  "- 卡片要她證明、替她打分數、否定她本人、為了讓她解釋而故意猜錯、碰外表或她在意的事、靠冷淡換靠近、硬塞曖昧時，說明不誇，也不替它找理由。",
];

export const EXPLAIN_V2_SECTION = [
  "## 照方向說明",
  ...EXPLAIN_V2_RULES,
  "",
  "### 名詞表",
  ...GAME_TERMS.map(({ term, meaning }) => `- ${term}：${meaning}`),
].join("\n");

/// 第二版的外洩哨兵（開關開才比）：「照方向說明」的每一條（整句；原本只放第一條，其他條整句照抄會被當成說明送出去，
/// Codex 主審第 1 輪 P2）、每個方向的道理、名詞表的意思。比的是整句，正常的說明不會剛好寫出一整條指示。她可能的反應不放：
/// 那是說明本來就該講的話，放進來會把正常的說明擋掉；短的道理（20 字以下）也一樣不放。
export const EXPLAIN_V2_SENTINELS: readonly string[] = [
  ...EXPLAIN_V2_RULES.map((rule) => rule.slice(2)),
  ...[FIRST_ACCEPT_TEACHING, ...Object.values(DIRECTION_TEACHING_V2)]
    .map((t) => t.reason)
    .filter((reason) => [...reason].length > 20),
  ...GAME_TERMS.map(({ meaning }) => meaning),
];

const EXPLAIN_FORMAT = `## 輸出格式
只輸出 JSON：{"explanations": [{"card": <卡片編號>, "text": "<這張的說明>"}]}，每張卡一項，照卡片編號。`;

/// 說明步驟自己的外洩哨兵（說明書每節第一行的哨兵另由 vetCoachText 一起查）。
export const EXPLAIN_SENTINELS: readonly string[] = [
  "VibeSync 對話分析的「說明」步驟",
  "道理從下面的說明書來",
  "說明書（道理的來源）",
  "也不替它們找理由",
];

/// A5 以粗體小標分段（任務、「有他」做法、口吻、她丟來的球、曖昧、每張卡都要做到；說明書 v3.7 最後一段叫「寫的時候注意」）。
export function a5Blocks(
  a5: string = GUIDE_V3_SECTIONS.A5,
): ReadonlyMap<string, string> {
  const blocks = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of a5.split("\n")) {
    const header = line.match(/^\*\*(.+)\*\*$/)?.[1];
    if (header) {
      current = [line];
      blocks.set(header, current);
    } else if (current) current.push(line);
  }
  return new Map(
    [...blocks].map(([k, v]) => [k, v.join("\n").trim()] as const),
  );
}

/// 不分卡都用得到的 A5 段落（放系統提示詞，可以快取）；任務與「有他」做法放使用者訊息，
/// 只帶這一輪的卡用到的。
const EXPLAIN_A5_BLOCKS = ["她丟來的球，接法和理由", "曖昧", "每張卡都要做到"];

/// 走向第二版開時 stream_flow.ts 給的是說明書 v3.7（guide_v37.ts）：最後那一段的小標改了名字，照新的名字找。
function explainA5Blocks(blocks: ReadonlyMap<string, string>): string[] {
  return EXPLAIN_A5_BLOCKS.map((name) =>
    name === "每張卡都要做到" && !blocks.has(name) &&
      blocks.has(GUIDE_V37_GENERAL_HEADER)
      ? GUIDE_V37_GENERAL_HEADER
      : name
  );
}

function requiredBlock(
  blocks: ReadonlyMap<string, string>,
  name: string,
): string {
  const block = blocks.get(name);
  if (!block) throw new Error(`explain: A5 block missing: ${name}`);
  return block;
}

export function explainSystemPrompt(
  sections: Readonly<Record<GuideV3SectionId, string>> = GUIDE_V3_SECTIONS,
  leakDirective: string = PROMPT_LEAK_DEFENSE_DIRECTIVE,
  /// 帶張力改寫法開時，說明怎麼寫多一條（TENSION_STYLE_EXPLAIN_RULE）。走向第二版開時，說明怎麼寫後面多「照方向說明」與名詞表
  /// （EXPLAIN_V2_SECTION）。都沒開跟今天一字不差。
  options: {
    readonly tensionStyle?: boolean;
    readonly directionsV2?: boolean;
  } = {},
): string {
  const blocks = a5Blocks(sections.A5);
  return [
    EXPLAIN_ROLE,
    options.tensionStyle
      ? `${EXPLAIN_RULES}\n${TENSION_STYLE_EXPLAIN_RULE}`
      : EXPLAIN_RULES,
    ...(options.directionsV2 ? [EXPLAIN_V2_SECTION] : []),
    "## 說明書（道理的來源）",
    sections.A1,
    [
      "### A5 寫句子（節錄）",
      ...explainA5Blocks(blocks).map((name) => requiredBlock(blocks, name)),
    ].join("\n\n"),
    sections.A6,
    EXPLAIN_FORMAT,
    leakDirective.trim(),
  ].join("\n\n");
}

/// A5 裡以「- **名稱**：」開頭的那一條，連同底下縮排的子項目。
export function a5Bullet(
  name: Task | HisMethod,
  a5: string = GUIDE_V3_SECTIONS.A5,
): string {
  const lines = a5.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`- **${name}**：`));
  if (at === -1) throw new Error(`explain: A5 bullet missing: ${name}`);
  const out = [lines[at]];
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  - "); i++) {
    out.push(lines[i]);
  }
  return out.join("\n");
}

const LIGHT_TEXT: Record<typeof LIGHTS[number], string> = {
  green: "綠燈",
  yellow: "黃燈",
  red: "紅燈",
};

export interface ExplainCard {
  /// 送給 App 的卡片編號（analysis.card 的 slot）。
  readonly slot: number;
  readonly spec: CardSpec;
  readonly messages: readonly string[];
}

export function explainUserPrompt(args: {
  readonly tags: Pick<ReadTags, "light" | "herMove" | "readForUser">;
  readonly herLatest: readonly string[];
  readonly entries: readonly GuideV3Entry[];
  readonly cards: readonly ExplainCard[];
  readonly a5?: string;
  /// 寫卡看到的那一句稱讚（第 2 輪）：說明跟寫卡用同一把尺，不會把直接誇講成給太滿。
  readonly praise?: PraiseStyle;
  /// 帶張力改寫法開時：帶張力那一條改用寫卡看到的新寫法（其他任務與做法照說明書原文）。
  readonly tensionStyle?: boolean;
  /// 走向第二版排了方向時（計畫的 directionStats 有這兩欄）：局面多兩行、每張卡的標頭換成第二版的名字（第一張寫先接住她），
  /// 多一段這輪用到的方向與道理。沒給跟今天一字不差。
  readonly directionsV2?: {
    readonly herNeed: HerNeed;
    readonly closeness: Closeness;
  };
  /// 走向第二版開著（不論這輪有沒有排方向）：推進那一條的「具體邀約」改用寫卡看到的那一行（two_stage_prompts.ts
  /// NATURAL_INVITE_LINE），說明不會把卡片沒做的「把安排攬下來」講成道理。沒給跟今天一字不差。
  readonly naturalInvite?: boolean;
  /// 走向第二版（2026-11-13 的那一批）：稱讚那一段跟寫卡一樣不帶例句（two_stage_prompts.ts praiseSection）。沒給跟今天
  /// 一字不差。
  readonly guideV37?: boolean;
}): string {
  const a5 = args.a5 ?? GUIDE_V3_SECTIONS.A5;
  const her = args.herLatest.length > 0
    ? args.herLatest.map((m, i) => `${i + 1}. ${m}`).join("\n")
    : "（沒有）";
  // 條目不帶編號（不讓編號出現在說明裡）。
  const entries = args.entries.length > 0
    ? args.entries.map((e) => `- ${e.trigger}：${e.writing}`).join("\n")
    : "（這一輪沒有）";
  const v2 = args.directionsV2;
  // 第二版：第一張不掛方向的接住（回甜話的那張不算）在說明裡叫「先接住她」。
  const firstAccept = v2
    ? args.cards.find(({ spec }) =>
      spec.task === "接住" && !spec.direction && spec.sweetShort !== true
    )?.slot
    : undefined;
  const cards = args.cards.map(({ slot, spec, messages }) => {
    const head = [
      `任務：${
        spec.note === "happy_share" ? HAPPY_SHARE_TASK : cardTaskText(spec)
      }`,
      `${TWO_STAGE_METHOD_LABEL}：${spec.method}`,
      ...specAnswerParts(spec, args.herLatest),
      // 走向（開關 ANALYZE_GUIDE_V3_DIRECTIONS）：各張的說明各講各的作用。第二版換成第二版的名字。
      ...(spec.direction
        ? [
          v2
            ? `這張的方向：${DIRECTION_LABEL_V2[spec.direction]}`
            : `這張往哪聊：${DIRECTION_LABEL[spec.direction]}`,
        ]
        : slot === firstAccept
        ? [`這張：${FIRST_ACCEPT_TEACHING.label}`]
        : []),
    ].join("｜");
    return [
      `### 第 ${slot} 張`,
      head,
      ...messages.map((m) => `- ${m}`),
    ].join("\n");
  });
  const used = [
    ...new Set(args.cards.flatMap(({ spec }) => [spec.task, spec.method])),
  ];
  // 第二版：這輪用到的方向與道理，照卡的順序、每種一行。
  const teachings = v2
    ? [
      ...new Set(args.cards.flatMap(({ slot, spec }): DirectionTeaching[] =>
        spec.direction && spec.direction !== "說他的"
          ? [DIRECTION_TEACHING_V2[spec.direction]]
          : slot === firstAccept
          ? [FIRST_ACCEPT_TEACHING]
          : []
      )),
    ]
    : [];
  return [
    [
      "## 這一輪的局面",
      `- 燈號：${LIGHT_TEXT[args.tags.light]}`,
      `- 她這一輪在做什麼：${args.tags.herMove}`,
      `- 判讀：${args.tags.readForUser.trim() || "（沒有）"}`,
      ...(v2
        ? [
          `- 整體來說她這輪：${HER_NEED_TEXT[v2.herNeed]}`,
          `- 這輪最多可以靠多近：第 ${v2.closeness} 層，${
            CLOSENESS_TEXT[v2.closeness]
          }`,
        ]
        : []),
    ].join("\n"),
    ...(args.praise
      ? [
        praiseSection(args.praise, { noExample: args.guideV37 === true }),
      ]
      : []),
    `## 她最新這一輪\n${her}`,
    `## 這一輪的情境做法\n${entries}`,
    `## 寫好的卡（一共 ${args.cards.length} 張）\n\n${cards.join("\n\n")}`,
    ...(teachings.length > 0
      ? [
        `## 這一輪用到的方向\n${
          teachings.map((t) =>
            `- ${t.label}：${t.reason}｜她可能的反應：${t.reaction}｜名詞：${t.term}`
          ).join("\n")
        }`,
      ]
      : []),
    `## 這幾張卡用到的任務與做法（說明書原文）\n${
      used.map((name) =>
        args.tensionStyle && name === "帶張力"
          ? a5Bullet(
            name,
            applyLineEdits(
              applyLineEdits(a5, TWO_STAGE_A5_EDITS),
              TENSION_STYLE_A5_EDITS,
            ),
          )
          : args.naturalInvite && name === "推進"
          ? a5Bullet(name, applyLineEdits(a5, NATURAL_INVITE_A5_EDITS))
          : a5Bullet(name, a5)
      ).join("\n")
    }`,
  ].join("\n\n");
}

/// 結構化輸出照理不會壞；壞了回 null（整次沒有說明）。同一張出現兩次只用第一段。
export function parseExplanations(text: string): Map<number, string> | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const list = (value as { explanations?: unknown } | null)?.explanations;
  if (!Array.isArray(list)) return null;
  const out = new Map<number, string>();
  for (const item of list) {
    const card = (item as { card?: unknown } | null)?.card;
    const body = (item as { text?: unknown } | null)?.text;
    if (!Number.isInteger(card) || typeof body !== "string") return null;
    if (!out.has(card as number)) out.set(card as number, body);
  }
  return out;
}

export type ExplainRemovalReason =
  | "missing"
  | "empty"
  | "blocked"
  | "internal_id"
  | "too_long";

/// 一兩句的上限（字數照 code point 算）；超過就這張不給說明。
export const EXPLAIN_MAX_CHARS = 140;
/// 說明書的段落、條目、規則代號（A1、B22、C4 這類）。
const INTERNAL_ID = /(?<![A-Za-z0-9])[A-D]\d{1,2}(?![0-9])/;

/// 跟判讀一樣過外洩、注入與不安全樣式的檢查（vetCoachText，含說明書每節的哨兵），再加說明
/// 步驟自己的哨兵、內部代號與長度。
export function vetExplanation(
  raw: string,
  /// 開關開了才多的說明規則的哨兵（帶張力改寫法：TENSION_STYLE_EXPLAIN_SENTINELS）；沒給就跟今天一樣。
  extraSentinels: readonly string[] = [],
): { ok: true; text: string } | { ok: false; reason: ExplainRemovalReason } {
  if (!raw.trim()) return { ok: false, reason: "empty" };
  const vetted = vetCoachText(
    raw,
    extraSentinels.length > 0
      ? [...EXPLAIN_SENTINELS, ...extraSentinels]
      : EXPLAIN_SENTINELS,
  );
  if (!vetted.ok) return { ok: false, reason: "blocked" };
  if (!vetted.text) return { ok: false, reason: "empty" };
  if (INTERNAL_ID.test(raw) || INTERNAL_ID.test(vetted.text)) {
    return { ok: false, reason: "internal_id" };
  }
  if ([...vetted.text].length > EXPLAIN_MAX_CHARS) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, text: vetted.text };
}
