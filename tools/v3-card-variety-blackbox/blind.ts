// 回覆卡盲選表：固定 12 種情境、一律取第 1 次的結果（不挑對改版有利的），甲乙各半、照種子打亂。
// 不呼叫模型。解盲表分開放，不進盲選表。
//   deno run --allow-read --allow-write=tools/v3-card-variety-blackbox/out \
//     tools/v3-card-variety-blackbox/blind.ts <輸出 tag> <現況 tag> <改版 tag>
import { CORPUS } from "../analyze-v2-blackbox/corpus.ts";

export const BLIND_CASES = [
  "camera_pick",
  "she_asks_his_opinion",
  "move_for_pay",
  "cafe_where",
  "she_invites_first",
  "after_meetup_followup",
  "logistics_confirm",
  "talked_too_much",
  "she_teases_him",
  "she_shares_bad_day",
  "warm_question_back",
  "thin_opening",
] as const;

export const BLIND_SEED = 20261107;

type Msg = { isFromMe: boolean; content: string };
type Rec = {
  caseId: string;
  repeat: number;
  cards: { messages: string[] }[];
};

function longestRun(flips: readonly boolean[]): number {
  let longest = 0;
  let run = 0;
  flips.forEach((flip, i) => {
    run = i > 0 && flip === flips[i - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  return longest;
}

/// 種子固定、剛好一半一半再打亂，洗到沒有連續 3 組以上同一邊為止：太長的連串容易被猜到規律。
export function balancedFlips(seed: number, n: number): boolean[] {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const flips = Array.from({ length: n }, (_, i) => i < n / 2);
  do {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [flips[i], flips[j]] = [flips[j], flips[i]];
    }
  } while (longestRun(flips) > 2);
  return flips;
}

export function cardList(rec: Rec): string[] {
  return rec.cards.map((c) => `- ${c.messages.join(" ／ ")}`);
}

if (import.meta.main) {
  const [outTag, baseTag, routesTag] = Deno.args;
  if (!outTag || !baseTag || !routesTag) {
    console.error("usage: blind.ts <輸出 tag> <現況 tag> <改版 tag>");
    Deno.exit(2);
  }
  const root = new URL("out/", import.meta.url);
  const read = async (tag: string): Promise<Rec[]> =>
    JSON.parse(
      await Deno.readTextFile(new URL(`${tag}/records.json`, root)),
    );
  const base = await read(baseTag);
  const routes = await read(routesTag);
  const targeted = JSON.parse(
    await Deno.readTextFile(new URL("cases.json", import.meta.url)),
  ).cases as { id: string; messages: Msg[] }[];
  const messagesOf = (id: string): readonly Msg[] => {
    const found = CORPUS.find((c) => c.id === id)?.messages ??
      targeted.find((c) => c.id === id)?.messages;
    if (!found) throw new Error(`找不到 ${id}`);
    return found;
  };
  const flips = balancedFlips(BLIND_SEED, BLIND_CASES.length);
  const lines: string[] = [];
  const key: Record<string, unknown> = {};
  BLIND_CASES.forEach((id, i) => {
    const a = base.find((r) => r.caseId === id && r.repeat === 1);
    const b = routes.find((r) => r.caseId === id && r.repeat === 1);
    if (!a || !b) throw new Error(`缺 ${id}`);
    const [jia, yi] = flips[i] ? [a, b] : [b, a];
    key[String(i + 1)] = {
      case: id,
      甲: flips[i] ? "現況" : "改版",
      乙: flips[i] ? "改版" : "現況",
    };
    lines.push(`## 第 ${i + 1} 組`, "", "對話：", "");
    for (const m of messagesOf(id).slice(-5)) {
      lines.push(`- ${m.isFromMe ? "他" : "她"}：${m.content}`);
    }
    lines.push(
      "",
      "**甲**",
      "",
      ...cardList(jia),
      "",
      "**乙**",
      "",
      ...cardList(yi),
      "",
      "你選：",
      "",
    );
  });
  const outDir = new URL(`${outTag}/`, root);
  await Deno.mkdir(outDir, { recursive: true });
  await Deno.writeTextFile(new URL("blind.md", outDir), lines.join("\n"));
  await Deno.writeTextFile(
    new URL("blind-key.json", outDir),
    JSON.stringify(key, null, 1),
  );
  console.log(`完成：out/${outTag}/blind.md`);
}
