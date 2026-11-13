// 「找問題」驗證（Bruce 2026-11-13 第 3 題 A：「可以試 AI 自己挑毛病，先用我標過的 43 張驗證準不準」；他在 LINE 說
// 「找問題比生回覆容易」）。這支只驗證準不準，還沒有接進產品。
//
// 題庫 critic_labels.json：對齊題附的 13 句（他勾 12 句）＋驗收 b 組的 30 張（打勾 17、普通 5、尷尬 8）。
// 找問題的提示詞有兩版：
//   v0：只用 b 組之前就有的材料（白話規格第 2.5、2.6 節他點名的問題與 11/13 確認的三條界線）。b 組對它來說是沒看過答案的題，
//       要不要做進產品看這一版。
//   v1：v0 再加上從 b 組標記歸納出來的兩條。b 組它等於看過答案，只能當上限參考；要等下一批新標記才算驗證。
// 兩版都不放他寫的自然版，也不放題庫裡的句子。
//
// 事先講好的標準（用 v0、同一張卡問兩次都判尷尬才算抓到）：b 組 8 張尷尬抓到 6 張以上，而且 17 張打勾的被判成尷尬不超過 2 張。
//
// dry-run（不花錢、不連網、不讀金鑰）：
//   deno run --no-prompt --allow-read --allow-env --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/critic.ts --tag=critic-dry
// 真跑（旗標缺一個就拒絕；追蹤檔有未提交修改、out/<tag> 已存在也拒絕；要 Eric 當次說「跑」）：
//   deno run --no-prompt --allow-read --allow-env --allow-run=git --allow-write=tools/v3-card-variety-blackbox/out \
//     --allow-net=api.anthropic.com tools/v3-card-variety-blackbox/critic.ts --tag=<tag> \
//     --run --confirm-paid --max-calls=<dry-run 印的次數> --budget-usd=<dry-run 印的上限>
import {
  estimateCostUsd,
  HAIKU_5_5_PRICING,
  SONNET_5_5_PRICING,
  type TokenPricing,
} from "../../supabase/functions/_shared/model_pricing.ts";
import {
  maxTokensFor,
  modelRequestParams,
} from "../../supabase/functions/_shared/model_request_params.ts";
import {
  reservationUsd,
  stopBeforeCall,
  TOKENS_PER_CHAR,
} from "../v3-prev-round-blackbox/run.ts";
import { tagDir } from "./out_dir.ts";

export const CRITIC_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"] as const;
export type CriticModel = typeof CRITIC_MODELS[number];
export const CRITIC_VERSIONS = ["v0", "v1"] as const;
export type CriticVersion = typeof CRITIC_VERSIONS[number];
/// 可見輸出：一個判斷加一句話。
export const CRITIC_MAX_TOKENS = 200;
/// 同一張卡同一個模型問幾次（兩次都判尷尬才算）。
export const CRITIC_REPEAT = 2;

const PRICING: Readonly<Record<CriticModel, TokenPricing>> = {
  "claude-haiku-5-5": HAIKU_5_5_PRICING,
  "claude-sonnet-5-5": SONNET_5_5_PRICING,
};

export const VERDICTS = ["會傳", "普通", "尷尬"] as const;
export type Verdict = typeof VERDICTS[number];

export const CRITIC_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "problem"],
  properties: {
    verdict: { type: "string", enum: [...VERDICTS] },
    problem: { type: "string" },
  },
};

/// v0：只用 b 組之前就有的材料寫（白話規格第 2.5、2.6 節的問題表、11/13 上午確認的三條界線）。
export const CRITIC_SYSTEM_V0 =
  `你是 VibeSync 對話分析的「找問題」步驟。下面有一段聊天（他＝用戶，男生；她＝對象），和一句 AI 替他寫好、他可以直接傳給她的回覆。請判斷：一個正常的台灣男生看到她的訊息，會不會願意把這句原封不動傳出去。

## 判斷
- 會傳：像正常人看到訊息後真的會直接打出來的話，接得上她剛說的。
- 普通：沒有錯，但平淡或可有可無，他不一定會選它。
- 尷尬：傳出去會讓人尷尬。有下面任何一種問題就是尷尬。

## 會讓人尷尬的問題
1. 自誇、強行表現自信：單獨宣告自己很厲害、很會、天生的、專業的。順著她的玩笑、把她也一起誇進去不算。
2. 硬湊笑點：沒有自然的笑點還硬開玩笑；另外編一個角色、頭銜或交易（顧問、收某某費）；笑點到了還繼續延伸第二個。
3. 評價她、替她打分數：用審核或評語的口氣稱讚她（這點很對、行動力不錯、我很欣賞），或給評分的理由。
4. 替她推論：猜她的個性、口味、動機、心情並當成事實講；宣布你們很合、所以聊得來；把她沒說的事寫成已知。
5. 第一句已經夠了還硬補：後半句刪掉也不少意思，多一個正面總結，或複述她剛說過的話。
6. 為問而問：硬塞二選一、像問卷、追問她過去跟別人怎樣；問題沒有帶出新的話題。
7. 她問了具體的事卻沒有回答，或急著約她、替她決定（幫她點、幫她排）、先設條件。
8. 編事實、裝懂：把不知道的細節講得像真的；沒聽過、沒看過卻評論。
9. 評論聊天本身，或把她的好感講成自己的成就：聊天很順、這種節奏不多見、賺到了、很榮幸、這個我收下；或把她的好感轉成追問、分析。
10. 像心得文或店家回覆的制式用詞：有感、值得了、認證、賺到了。
11. 憑空造畫面或共同身分：沒有契機就硬把兩人放進一個場景，或封一個共同的稱號。

## 怎麼看
- 回覆裡的「＿＿」是留給用戶自己填的空格，當作他已經填好自己的答案來判斷。
- 回覆註明有編的細節時，App 會提醒他改成自己的，不算裝懂。
- 只看這句回覆本身好不好傳，不用替它想更好的版本。

## 輸出
只輸出 JSON：{"verdict": "會傳" 或 "普通" 或 "尷尬", "problem": "<一句話講問題；沒有就留空字串>"}`;

/// v1 多的兩條（從驗收 b 組的標記歸納；對 b 組不算驗證）。
export const CRITIC_V1_EXTRA: readonly string[] = [
  "12. 講的是「她說這句話、她問這個問題、她怎麼發現的」這個動作，而不是她講的那件事本身：整句只是說聽她這樣講很開心、被她這樣一問覺得怎樣；問她是不是特地去看、是怎麼滑到的；拿她剛說的那句話另外設一個下次的情境。接在回答後面的一句短短的反應不算。",
  "13. 拿東西擬人來開玩笑（這班車很有想法、它不敢怎樣），或句子本身有語病、讀起來不通。",
];

export function criticSystem(version: CriticVersion): string {
  if (version === "v0") return CRITIC_SYSTEM_V0;
  const anchor = "\n\n## 怎麼看";
  if (CRITIC_SYSTEM_V0.split(anchor).length !== 2) {
    throw new Error("critic: v0 提示詞的段落對不上");
  }
  return CRITIC_SYSTEM_V0.replace(
    anchor,
    `\n${CRITIC_V1_EXTRA.join("\n")}${anchor}`,
  );
}

type Msg = { readonly isFromMe: boolean; readonly content: string };

export interface LabeledItem {
  readonly id: string;
  readonly source: "align" | "acc-b";
  readonly messages: readonly Msg[];
  readonly reply: readonly string[];
  readonly hasInventedDetail: boolean;
  readonly label: "打勾" | "沒勾" | "普通" | "尷尬";
  readonly kind?: string;
}

/// 找問題的模型看得到的東西：對話、這句回覆、有沒有編的細節。標記與卡的種類不給它看。
export function criticUserPrompt(
  item: Pick<LabeledItem, "messages" | "reply" | "hasInventedDetail">,
): string {
  return [
    `## 對話\n${
      item.messages.map((m) => `${m.isFromMe ? "他" : "她"}：${m.content}`)
        .join("\n")
    }`,
    `## 他打算傳的回覆（一行一則）\n${item.reply.join("\n")}`,
    ...(item.hasInventedDetail
      ? ["## 備註\n這句有 AI 編的細節，App 會提醒他改成自己的。"]
      : []),
  ].join("\n\n");
}

export function criticRequestBody(
  model: CriticModel,
  version: CriticVersion,
  item: Pick<LabeledItem, "messages" | "reply" | "hasInventedDetail">,
): Record<string, unknown> {
  return {
    model,
    max_tokens: maxTokensFor(model, CRITIC_MAX_TOKENS),
    ...modelRequestParams(model, {
      outputConfig: { format: { type: "json_schema", schema: CRITIC_SCHEMA } },
    }),
    system: [{ type: "text", text: criticSystem(version) }],
    messages: [{ role: "user", content: criticUserPrompt(item) }],
  };
}

export function parseVerdict(
  raw: string,
): { verdict: Verdict; problem: string } | null {
  try {
    const v = JSON.parse(raw);
    if (!VERDICTS.includes(v?.verdict)) return null;
    return {
      verdict: v.verdict,
      problem: typeof v.problem === "string" ? v.problem : "",
    };
  } catch {
    return null;
  }
}

export interface CriticRecord {
  readonly itemId: string;
  readonly model: CriticModel;
  readonly version: CriticVersion;
  /// 每一次的判斷；null＝那次沒有拿到合格的輸出。
  readonly verdicts: readonly (Verdict | null)[];
  readonly problems: readonly string[];
}

/// 兩次都判尷尬才算這張被抓到（跟比較工具的評審一樣要兩次一致）。
export function flagged(record: Pick<CriticRecord, "verdicts">): boolean {
  return record.verdicts.length > 0 &&
    record.verdicts.every((v) => v === "尷尬");
}

export interface CriticScore {
  /// b 組：他標尷尬的 8 張抓到幾張、是哪幾張。
  readonly awkwardCaught: readonly string[];
  readonly awkwardMissed: readonly string[];
  /// b 組：他打勾的 17 張被判成尷尬的（誤殺）。
  readonly sendableFlagged: readonly string[];
  /// b 組：他沒提（普通）的 5 張被判成尷尬的（拿掉也無妨，但照實列）。
  readonly plainFlagged: readonly string[];
  /// 對齊題 13 句：他打勾的 12 句被判成尷尬的；他沒勾的那 1 句有沒有被判成尷尬。
  readonly alignSendableFlagged: readonly string[];
  readonly alignUntickedFlagged: readonly string[];
  /// 有哪幾張有一次以上沒拿到合格輸出。
  readonly incomplete: readonly string[];
  /// 事先講好的標準：b 組尷尬抓到 6 張以上、打勾的誤殺不超過 2 張，而且每張都有完整的兩次判斷。
  readonly passes: boolean;
}

export const PASS_MIN_AWKWARD_CAUGHT = 6;
export const PASS_MAX_SENDABLE_FLAGGED = 2;

export function scoreCritic(
  items: readonly LabeledItem[],
  records: readonly CriticRecord[],
): CriticScore {
  const byId = new Map(records.map((r) => [r.itemId, r]));
  const ids = (source: LabeledItem["source"], label: LabeledItem["label"]) =>
    items.filter((i) => i.source === source && i.label === label).map((i) =>
      i.id
    );
  const isFlagged = (id: string) => {
    const record = byId.get(id);
    return record ? flagged(record) : false;
  };
  const awkward = ids("acc-b", "尷尬");
  const awkwardCaught = awkward.filter(isFlagged);
  const sendableFlagged = ids("acc-b", "打勾").filter(isFlagged);
  const incomplete = items.filter((i) => {
    const record = byId.get(i.id);
    return !record || record.verdicts.length < CRITIC_REPEAT ||
      record.verdicts.some((v) => v === null);
  }).map((i) => i.id);
  return {
    awkwardCaught,
    awkwardMissed: awkward.filter((id) => !isFlagged(id)),
    sendableFlagged,
    plainFlagged: ids("acc-b", "普通").filter(isFlagged),
    alignSendableFlagged: ids("align", "打勾").filter(isFlagged),
    alignUntickedFlagged: ids("align", "沒勾").filter(isFlagged),
    incomplete,
    passes: incomplete.length === 0 &&
      awkwardCaught.length >= PASS_MIN_AWKWARD_CAUGHT &&
      sendableFlagged.length <= PASS_MAX_SENDABLE_FLAGGED,
  };
}

export function formatScore(
  model: CriticModel,
  version: CriticVersion,
  score: CriticScore,
  totals: { awkward: number; sendable: number; plain: number },
): string {
  const list = (ids: readonly string[]) =>
    ids.length === 0 ? "沒有" : ids.join("、");
  return [
    `== ${model}／${version}${
      version === "v1" ? "（看過 b 組答案，只當上限）" : ""
    }`,
    `b 組尷尬 ${totals.awkward} 張抓到 ${score.awkwardCaught.length}：${
      list(score.awkwardCaught)
    }；沒抓到：${list(score.awkwardMissed)}`,
    `b 組打勾 ${totals.sendable} 張被判尷尬 ${score.sendableFlagged.length}：${
      list(score.sendableFlagged)
    }`,
    `b 組普通 ${totals.plain} 張被判尷尬 ${score.plainFlagged.length}：${
      list(score.plainFlagged)
    }`,
    `對齊題打勾的被判尷尬：${
      list(score.alignSendableFlagged)
    }；沒勾的那句被判尷尬：${list(score.alignUntickedFlagged)}`,
    ...(score.incomplete.length > 0
      ? [`沒有完整兩次判斷：${list(score.incomplete)}`]
      : []),
    version === "v0"
      ? `照事先講好的標準（抓到 ${PASS_MIN_AWKWARD_CAUGHT} 張以上、誤殺不超過 ${PASS_MAX_SENDABLE_FLAGGED} 張）：${
        score.passes ? "過" : "沒過"
      }`
      : "（v1 不拿來判定過不過）",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// 參數與執行
// ---------------------------------------------------------------------------

export interface CriticOptions {
  tag: string;
  run: boolean;
  maxCalls: number | null;
  budgetUsd: number | null;
}

export function parseCriticOptions(args: readonly string[]): CriticOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (const arg of args) {
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) throw new Error(`看不懂的參數：${arg}`);
    if (m[2] === undefined) flags.add(m[1]);
    else values.set(m[1], m[2]);
  }
  const known = ["tag", "run", "confirm-paid", "max-calls", "budget-usd"];
  for (const name of [...values.keys(), ...flags]) {
    if (!known.includes(name)) throw new Error(`不認得的參數：--${name}`);
  }
  const tag = values.get("tag") ?? "";
  if (!tag) throw new Error("--tag 必填");
  tagDir(tag);
  const number = (name: string) =>
    values.has(name) ? Number(values.get(name)) : null;
  const maxCalls = number("max-calls");
  const budgetUsd = number("budget-usd");
  if (maxCalls !== null && !(Number.isInteger(maxCalls) && maxCalls > 0)) {
    throw new Error("--max-calls 要是正整數");
  }
  if (budgetUsd !== null && !(budgetUsd > 0)) {
    throw new Error("--budget-usd 要是正數");
  }
  const run = flags.has("run");
  if (
    run &&
    (!flags.has("confirm-paid") || maxCalls === null || budgetUsd === null)
  ) {
    throw new Error(
      "真跑必須同時帶 --run --confirm-paid --max-calls=<上限> --budget-usd=<上限>（Eric 當次說「跑」才可以）",
    );
  }
  return { tag, run, maxCalls, budgetUsd };
}

export interface PlannedCall {
  readonly item: LabeledItem;
  readonly model: CriticModel;
  readonly version: CriticVersion;
  readonly attempt: number;
}

export function planCalls(items: readonly LabeledItem[]): PlannedCall[] {
  const calls: PlannedCall[] = [];
  for (const model of CRITIC_MODELS) {
    for (const version of CRITIC_VERSIONS) {
      for (const item of items) {
        for (let attempt = 1; attempt <= CRITIC_REPEAT; attempt++) {
          calls.push({ item, model, version, attempt });
        }
      }
    }
  }
  return calls;
}

/// 估價：輸入照字數乘保守的每字 token 數，輸出抓 120 token（Sonnet 5.5 另加一點思考）；全部照各自模型的單價。
export function estimateCritic(calls: readonly PlannedCall[]): {
  typicalUsd: number;
  upperBoundUsd: number;
  suggestedBudgetUsd: number;
} {
  let typical = 0;
  let upper = 0;
  for (const call of calls) {
    const body = criticRequestBody(call.model, call.version, call.item);
    const chars = criticSystem(call.version).length +
      criticUserPrompt(call.item).length;
    const inputTokens = Math.ceil(chars * TOKENS_PER_CHAR);
    typical += estimateCostUsd({
      inputTokens,
      outputTokens: call.model === "claude-sonnet-5-5" ? 400 : 120,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    }, PRICING[call.model]);
    upper += reservationUsd(chars, Number(body.max_tokens));
  }
  const suggested = Math.max(1, Math.ceil(typical * 1.5 * 2) / 2);
  return {
    typicalUsd: typical,
    upperBoundUsd: upper,
    suggestedBudgetUsd: suggested,
  };
}

async function git(args: string[]): Promise<string> {
  const out = await new Deno.Command("git", { args, stdout: "piped" }).output();
  if (!out.success) throw new Error(`git ${args.join(" ")} 失敗`);
  return new TextDecoder().decode(out.stdout).trim();
}

async function exists(url: URL): Promise<boolean> {
  try {
    await Deno.stat(url);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const options = parseCriticOptions(Deno.args);
  const outDir = tagDir(options.tag);
  if (await exists(outDir)) {
    throw new Error(`out/${options.tag} 已經存在，不覆寫證據；換一個 --tag`);
  }
  const labels = JSON.parse(
    await Deno.readTextFile(new URL("critic_labels.json", import.meta.url)),
  ) as { items: LabeledItem[] };
  const items = labels.items;
  const calls = planCalls(items);
  const estimate = estimateCritic(calls);

  if (!options.run) {
    console.log(
      [
        `dry-run：${items.length} 張 × ${CRITIC_MODELS.length} 個模型 × ${CRITIC_VERSIONS.length} 版提示詞 × ${CRITIC_REPEAT} 次＝${calls.length} 次模型呼叫。`,
        `估價：一般約 US$${estimate.typicalUsd.toFixed(2)}；最壞約 US$${
          estimate.upperBoundUsd.toFixed(2)
        }。建議 --budget-usd=${estimate.suggestedBudgetUsd}。`,
        "真跑（要 Eric 當次說「跑」）：",
        `deno run --no-prompt --allow-read --allow-env --allow-run=git --allow-write=tools/v3-card-variety-blackbox/out --allow-net=api.anthropic.com tools/v3-card-variety-blackbox/critic.ts --tag=<tag> --run --confirm-paid --max-calls=${calls.length} --budget-usd=${estimate.suggestedBudgetUsd}`,
      ].join("\n"),
    );
    return;
  }

  const head = await git(["rev-parse", "HEAD"]);
  const dirty = await git(["status", "--porcelain", "--untracked-files=no"]);
  if (dirty) throw new Error("追蹤檔有未提交修改，結果對不回 commit；先提交");
  const home = Deno.env.get("HOME");
  if (!home) throw new Error("讀不到 HOME，找不到金鑰");
  const apiKey = (await Deno.readTextFile(`${home}/.config/anthropic/key`))
    .trim();
  if (!apiKey) throw new Error("~/.config/anthropic/key 是空的");
  await Deno.mkdir(outDir, { recursive: true });

  const grouped = new Map<
    string,
    { verdicts: (Verdict | null)[]; problems: string[] }
  >();
  let spentUsd = 0;
  let done = 0;
  let stopped = false;
  for (const call of calls) {
    const body = criticRequestBody(call.model, call.version, call.item);
    const chars = criticSystem(call.version).length +
      criticUserPrompt(call.item).length;
    const reservation = reservationUsd(chars, Number(body.max_tokens));
    if (
      stopBeforeCall({
        stopped,
        calls: done,
        maxCalls: options.maxCalls!,
        spentUsd,
        reservationUsd: reservation,
        budgetUsd: options.budgetUsd!,
      })
    ) {
      stopped = true;
      break;
    }
    done++;
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });
    const key = `${call.model}|${call.version}|${call.item.id}`;
    const slot = grouped.get(key) ?? { verdicts: [], problems: [] };
    grouped.set(key, slot);
    if (!response.ok) {
      console.log(`${key} #${call.attempt} → HTTP ${response.status}，整批停`);
      await response.body?.cancel();
      slot.verdicts.push(null);
      stopped = true;
      break;
    }
    const json = await response.json();
    const usage = json?.usage ?? {};
    spentUsd += estimateCostUsd({
      inputTokens: Number(usage.input_tokens ?? 0),
      outputTokens: Number(usage.output_tokens ?? 0),
      cacheReadInputTokens: Number(usage.cache_read_input_tokens ?? 0),
      cacheCreationInputTokens: Number(usage.cache_creation_input_tokens ?? 0),
    }, PRICING[call.model]);
    const text = ((json?.content ?? []) as { type?: string; text?: string }[])
      .filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    const parsed = parseVerdict(text);
    slot.verdicts.push(parsed?.verdict ?? null);
    slot.problems.push(parsed?.problem ?? "");
  }

  const records: CriticRecord[] = [...grouped].map(([key, slot]) => {
    const [model, version, itemId] = key.split("|");
    return {
      itemId,
      model: model as CriticModel,
      version: version as CriticVersion,
      verdicts: slot.verdicts,
      problems: slot.problems,
    };
  });
  const totals = {
    awkward: items.filter((i) => i.source === "acc-b" && i.label === "尷尬")
      .length,
    sendable: items.filter((i) => i.source === "acc-b" && i.label === "打勾")
      .length,
    plain: items.filter((i) => i.source === "acc-b" && i.label === "普通")
      .length,
  };
  const sections: string[] = [];
  for (const model of CRITIC_MODELS) {
    for (const version of CRITIC_VERSIONS) {
      const mine = records.filter((r) =>
        r.model === model && r.version === version
      );
      sections.push(
        formatScore(model, version, scoreCritic(items, mine), totals),
      );
    }
  }
  await Deno.writeTextFile(
    new URL("critic-records.json", outDir),
    JSON.stringify(
      { tag: options.tag, head, calls: done, spentUsd, stopped, records },
      null,
      1,
    ),
  );
  const summary = `${sections.join("\n\n")}\n\n${done} 次呼叫，約 US$${
    spentUsd.toFixed(4)
  }${stopped ? "（中途停下）" : ""}`;
  await Deno.writeTextFile(new URL("critic-summary.md", outDir), summary);
  console.log(summary);
}

if (import.meta.main) {
  await main();
}
