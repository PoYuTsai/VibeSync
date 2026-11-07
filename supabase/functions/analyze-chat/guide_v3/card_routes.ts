// 回覆卡差異化（開關 ANALYZE_GUIDE_V3_CARD_ROUTES，規格 docs/plans/2026-11-07-reply-card-routes-spec.md）。
//
// 一組卡長得差不多，是因為每張拿到的規格幾乎一樣：都先回她同一句、都是接住、都能順帶
// 一句。「切入點要不同」只說要不同，沒說換成什麼，她只說哈囉時還會逼出評論她用字的句子。
// 這裡改成程式替每張卡交代接完往哪聊：每種任務的第一張照舊，後面才分開；分不到聊法的
// 卡就不出，最少 3 張。聊法都沿用說明書 A5 已有的寫法，不新增手法。

import type { ReadTags } from "./read_tags.ts";
import type { CardRoute, CardSpec, PushAction } from "./rules.ts";

export const CARD_ROUTE_TEXT: Readonly<Record<CardRoute, string>> = {
  順著問: "接完順著她的話問一個她會想回答的問題",
  短短接: "只回一則，十幾個字就好",
  回另一句: "接完把重點放在可以順帶的那一句",
  站另一邊: "表態跟第 1 張站不同邊",
  替她出氣: "這張替她出氣，可以誇張一點",
  讓她挑: "先講他的時間，再問她哪個方便",
};

export const NO_INVITE_CARD_PART = "這張不提見面、不提時間";

/// 上面這些句子抄進卡片就拿掉那張（說明步驟看不到往哪聊，不比）。
export const CARD_ROUTE_WRITER_SENTINELS: readonly string[] = [
  ...Object.values(CARD_ROUTE_TEXT),
  NO_INVITE_CARD_PART,
];

const WARM_ROUTES: readonly CardRoute[] = ["替她出氣", "短短接"];

/// 接住依序用哪些聊法。她煞車、大笑收尾、紅燈時不追問；說定了就只剩短短接。
function acceptRoutes(
  tags: Pick<ReadTags, "light" | "herMove">,
  push: PushAction | null,
): readonly CardRoute[] {
  if (
    push === "說定" || tags.light === "red" || tags.herMove === "煞車" ||
    tags.herMove === "大笑收尾"
  ) return ["短短接"];
  if (tags.herMove === "問他意見") return ["站另一邊", "短短接", "順著問"];
  if (tags.herMove === "問他的事" || tags.herMove === "認真問") {
    return ["短短接", "順著問", "回另一句"];
  }
  return ["順著問", "回另一句", "短短接"];
}

/// 回另一句要這張真的有另一句可回；用掉的聊法不重複。
function takeRoute(
  pool: CardRoute[],
  spec: CardSpec,
): CardRoute | null {
  const at = pool.findIndex((route) =>
    route !== "回另一句" || spec.answer?.extra !== undefined
  );
  return at === -1 ? null : pool.splice(at, 1)[0];
}

function withoutExtra(spec: CardSpec): CardSpec {
  return spec.answer?.extra
    ? { ...spec, answer: { main: spec.answer.main } }
    : spec;
}

/// 接完往哪聊。specs 是 withAnswers 排好的卡；甜話短回與換地方的固定排法不套。
export function arrangeCardRoutes(
  specs: readonly CardSpec[],
  tags: Pick<ReadTags, "light" | "herMove">,
  push: PushAction | null,
): CardSpec[] {
  if (
    specs.length < 2 || push === "換地方" ||
    specs.some((spec) => spec.sweetShort === true)
  ) return [...specs];
  const hasPush = specs.some((spec) => spec.task === "推進");
  const acceptPool = [...acceptRoutes(tags, push)];
  const warmPool = [...WARM_ROUTES];
  let acceptPlain = push !== "說定";
  let warmPlain = true;
  let pushes = 0;

  const placed = specs.map((spec): CardSpec | null => {
    const base = { ...spec, angle: 0 };
    if (spec.task === "推進") {
      pushes++;
      return pushes === 1
        ? base
        : { ...withoutExtra(base), route: "讓她挑" as const };
    }
    if (spec.task === "收" || spec.note === "happy_share") return base;
    const invite = hasPush ? { noInvite: true as const } : {};
    if (spec.task === "帶張力") return { ...base, ...invite };
    if (spec.task === "接住" && acceptPlain) {
      acceptPlain = false;
      return { ...base, ...invite };
    }
    if (spec.task === "共鳴" && warmPlain) {
      warmPlain = false;
      return { ...base, ...invite };
    }
    const route = takeRoute(
      spec.task === "接住" ? acceptPool : warmPool,
      spec,
    );
    if (!route) return null;
    return {
      ...(route === "回另一句" ? base : withoutExtra(base)),
      ...invite,
      route,
    };
  });

  // 分不到聊法就少一張，但最少 3 張：不夠時補回來，用這一組最後的做法短短接。
  const kept = placed.filter((spec) => spec !== null).length;
  let missing = Math.max(0, Math.min(3, specs.length) - kept);
  const filled = placed.flatMap((spec, i): CardSpec[] => {
    if (spec) return [spec];
    if (missing === 0) return [];
    missing--;
    return [{
      ...withoutExtra({ ...specs[i], angle: 0 }),
      ...(hasPush ? { noInvite: true as const } : {}),
      route: "短短接" as const,
    }];
  });

  // 問句留給要問的那張。
  const asks = filled.some((spec) =>
    spec.route === "順著問" || spec.route === "讓她挑"
  );
  if (!asks) return filled;
  return filled.map((spec) =>
    spec.route === "順著問" || spec.task === "推進" || spec.task === "收"
      ? spec
      : { ...spec, questionBudget: 0 as const }
  );
}

/// 單一口吻（開關 ANALYZE_GUIDE_V3_ONE_VOICE）：有他的訊息時全部照他，帶張力維持預設
///（C4：至少 1 張照他，帶張力的卡可以用預設）。甜話短回靠口吻區分，整組不動。
export function withOneVoice(
  specs: readonly CardSpec[],
  tags: Pick<ReadTags, "hasHisVoiceSample">,
): CardSpec[] {
  if (
    !tags.hasHisVoiceSample || specs.some((spec) => spec.sweetShort === true)
  ) return [...specs];
  return specs.map((spec) =>
    spec.task === "帶張力" ? spec : { ...spec, voice: "照他" as const }
  );
}
