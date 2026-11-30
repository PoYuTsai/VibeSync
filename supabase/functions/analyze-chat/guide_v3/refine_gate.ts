// 任務卡「再調一下」的入口（#128 規格 2.1）：請求的 JSON 裡只要有 guideV3Card 這個鍵（連明確的 null 也算），就是
// 任務卡請求。驗完 token、確認 body 是物件之後，分類請求和第一次讀訂閱之前，照順序檢查：伺服器開關、帳號、組合、
// 卡片格式、快捷指令的組合。任何一步不過都不讀訂閱、帳本、免費次數，不呼叫模型，不扣。
import { isValidOptimizeMessageRequestId } from "../optimize_message_billing.ts";
import {
  guideV3RefineQuickMatches,
  type GuideV3RefineRequest,
  parseGuideV3RefineCard,
} from "./refine_card.ts";

/// 伺服器開關（#128 規格 2.6）：只有 on 才開；沒設、off、打錯都是關。每次請求讀，改了馬上生效、不用部署。
export const GUIDE_V3_CARD_REFINE_FLAG = "ANALYZE_GUIDE_V3_CARD_REFINE";

export type GuideV3RefineEntry =
  | { readonly kind: "not_task_card" }
  | {
    readonly kind: "reject";
    readonly status: number;
    readonly code: string;
    readonly message: string;
  }
  | { readonly kind: "ok"; readonly request: GuideV3RefineRequest };

const DISABLED = {
  kind: "reject",
  status: 503,
  code: "GUIDE_V3_REFINE_DISABLED",
  message: "這個功能暫時不能用。這次不會用掉免費次數，也不會扣則數。",
} as const;

const INVALID_EXPECTED_USER_ID = {
  kind: "reject",
  status: 400,
  code: "INVALID_EXPECTED_USER_ID",
  message: "登入狀態有問題，請重新登入後再試。這次不會用掉免費次數。",
} as const;

const ACCOUNT_MISMATCH = {
  kind: "reject",
  status: 409,
  code: "ACCOUNT_MISMATCH",
  message: "帳號已切換，這次沒有用掉免費次數。",
} as const;

const INVALID_REQUEST = {
  kind: "reject",
  status: 400,
  code: "INVALID_GUIDE_V3_REFINE_REQUEST",
  message: "這個功能暫時不能用，請更新 App 後再試。這次不會用掉免費次數。",
} as const;

const INVALID_CARD = {
  kind: "reject",
  status: 400,
  code: "INVALID_GUIDE_V3_CARD",
  message: "這張卡的資料格式有誤，請更新 App 後再試。本次不會扣額度。",
} as const;

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function absent(value: unknown): boolean {
  return value === undefined || value === null;
}

export function checkGuideV3RefineEntry(args: {
  readonly body: Record<string, unknown>;
  /// token 驗出來的帳號（下游照舊用它讀帳、授權、落帳；expectedUserId 只拿來比對）。
  readonly tokenUserId: string;
  readonly flag: string | undefined;
}): GuideV3RefineEntry {
  const { body } = args;
  if (!Object.prototype.hasOwnProperty.call(body, "guideV3Card")) {
    return { kind: "not_task_card" };
  }
  // 1. 伺服器開關。
  if (args.flag !== "on") return DISABLED;
  // 2. 帳號：按下去的帳號要跟 token 的帳號一樣（#124 規則四，只套任務卡）。
  const expectedUserId = body.expectedUserId;
  if (
    typeof expectedUserId !== "string" ||
    !isValidOptimizeMessageRequestId(expectedUserId)
  ) {
    return INVALID_EXPECTED_USER_ID;
  }
  if (expectedUserId.toLowerCase() !== args.tokenUserId.toLowerCase()) {
    return ACCOUNT_MISMATCH;
  }
  // 3. 組合：只收純文字、非串流、帶非空的 userDraft 和 refineInstruction、帶 UUID 格式的 requestId 這一種。
  //    任務卡不適用「舊 App 可以不帶 requestId」的例外：專用編號要從它推出來。
  const images = body.images;
  const hasImages = !absent(images) &&
    !(Array.isArray(images) && images.length === 0);
  if (
    hasImages ||
    !(absent(body.recognizeOnly) || body.recognizeOnly === false) ||
    !absent(body.mode) || !absent(body.analyzeMode) ||
    !absent(body.responseMode) || !absent(body.analysisRunId) ||
    !nonEmptyString(body.userDraft) ||
    !nonEmptyString(body.refineInstruction) ||
    !isValidOptimizeMessageRequestId(body.requestId)
  ) {
    return INVALID_REQUEST;
  }
  // 4. 卡片格式。
  const parsed = parseGuideV3RefineCard(body.guideV3Card);
  if (parsed.kind === "error") return INVALID_CARD;
  // 5. 快捷指令的組合：比對 refineInstruction 的原始欄位（還沒去頭尾空白）；資格看這次送出的 userDraft。
  if (
    !guideV3RefineQuickMatches({
      request: parsed.request,
      userDraft: body.userDraft,
      rawInstruction: body.refineInstruction,
    })
  ) {
    return INVALID_REQUEST;
  }
  return { kind: "ok", request: parsed.request };
}
