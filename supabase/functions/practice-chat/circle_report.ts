// 生活圈的回報與靜音（PR-7d，規格 D14、D24、8.3、8.5、12.2）：`practice_circle_report` 的請求格式，
// 與靜音怎麼套在動態、串與個人頁上。純函式：不碰 DB、不呼叫模型。
//
// 靜音的範圍（規格修訂三十一）：
// - 動態（追蹤中、為你推薦）：拿掉被靜音帳號的貼文與被靜音話題的貼文；熱門話題不列被靜音的
//   話題；用被靜音的話題篩選回空的一頁。
// - 串（動態與個人頁的預覽、串詳情、個人頁的回覆分頁）：拿掉被靜音帳號的留言，連同接在底下的
//   回覆；你的分支裡被靜音帳號給你的回覆與按讚也一樣（接在底下的你的回覆跟著不顯示）。
// - 你自己點進去的地方照常打得開：被靜音帳號的個人頁（回 `muted`，App 在那裡取消靜音）、它的
//   貼文與串詳情；話題靜音只管動態。被靜音帳號的貼文整串不收留言（`canReply` 是 false）。
// - 只影響顯示與送出：AI 回覆的生成照常（上文用沒過濾的留言），取消靜音就看得到。
// - 已靜音清單（PR-7f，修訂三十五）：App 的「已靜音」頁讀它，一個個取消；換手機也對得上。
import {
  type CircleDomainCode,
  circleDomainLabel,
  isCircleDomainCode,
} from "./circle_content_types.ts";
import {
  CIRCLE_COMMENT_SUFFIX_RE,
  CIRCLE_NODE_REF_RE,
  isCirclePostKey,
} from "./circle_reply.ts";
import {
  type CircleMuteKind,
  CIRCLE_REPORT_REASONS,
  type CircleReportReason,
} from "./circle_user_db_contract.ts";

/** 帳號 id：她、路人、城市帳號（跟 M2 的 CHECK 同一個形）。 */
export const CIRCLE_ACCOUNT_ID_RE =
  /^(practice_girl_[0-9]{3}|pb_[0-9]{3}|city_[a-z_]{1,32})$/;

// ── 靜音 ───────────────────────────────────────────────────────────────────

/** 這位使用者靜音的帳號（作者 id）與話題（領域代碼）。 */
export interface CircleMuteState {
  authors: ReadonlySet<string>;
  topics: ReadonlySet<string>;
}

/** 沒有靜音任何東西（旗標關著時也用它：完全不讀 M2）。 */
export const CIRCLE_NO_MUTE: CircleMuteState = {
  authors: new Set<string>(),
  topics: new Set<string>(),
};

/** 已靜音清單的一個話題（跟熱門話題同一個形）。 */
export interface CircleMutedTopic {
  topic: CircleDomainCode;
  label: string;
}

/**
 * 已靜音清單（PR-7f）：最近靜音的在前。M2 照靜音的先後往陣列後面接，取消靜音時其他的順序不變；
 * `getCircleUserState` 照陣列的順序建 Set（Set 保留放進去的順序），所以倒過來就是最近的在前。
 * - 帳號交給 `authorOf` 換成作者卡，回 null 的不列（呼叫端決定：不在名冊了、她沒抽到）。
 * - 話題只列認得的領域代碼，帶 App 上的話題名（同熱門話題）。
 */
export function circleMuteList<A>(
  mute: CircleMuteState,
  authorOf: (authorId: string) => A | null,
): { authors: A[]; topics: CircleMutedTopic[] } {
  const authors = [...mute.authors].reverse().flatMap((authorId) => {
    const author = authorOf(authorId);
    return author === null ? [] : [author];
  });
  const topics = [...mute.topics].reverse().flatMap((code) =>
    isCircleDomainCode(code)
      ? [{ topic: code, label: circleDomainLabel(code) }]
      : []
  );
  return { authors, topics };
}

/** 動態裡要拿掉的貼文：作者被靜音，或話題被靜音（她的貼文沒有話題，只看作者）。 */
export function circlePostMuted(
  post: { authorId: string; topic: string | null },
  mute: CircleMuteState,
): boolean {
  return mute.authors.has(post.authorId) ||
    (post.topic !== null && mute.topics.has(post.topic));
}

// ── 請求 ───────────────────────────────────────────────────────────────────

/** 回報的對象：貼文、全域留言、你的分支裡 AI 給你的回覆，或帳號本身（例如頭像像真實人物）。 */
export type CircleReportTarget =
  | { kind: "post"; postKey: string }
  | { kind: "comment"; postKey: string }
  | { kind: "node" }
  | { kind: "account"; authorId: string };

export type CircleReportRequest =
  | {
    action: "report";
    targetKey: string;
    reason: CircleReportReason;
    target: CircleReportTarget;
  }
  | { action: "mute"; muteKind: CircleMuteKind; value: string; muted: boolean }
  | { action: "list_mutes" };

/** 回報對象的鍵（跟 M2 的 CHECK 同一個形：留言與分支節點都只收正規形）；認不得回 null。 */
export function circleReportTargetOf(key: string): CircleReportTarget | null {
  // isCirclePostKey 是型別守衛：先存成布林，後面的 key 才不會被收窄成 never。
  const isPost: boolean = isCirclePostKey(key);
  if (isPost) return { kind: "post", postKey: key };
  const hash = key.indexOf("#");
  if (hash > 0) {
    const postKey = key.slice(0, hash);
    return isCirclePostKey(postKey) &&
        CIRCLE_COMMENT_SUFFIX_RE.test(key.slice(hash))
      ? { kind: "comment", postKey }
      : null;
  }
  if (CIRCLE_NODE_REF_RE.test(key)) return { kind: "node" };
  if (CIRCLE_ACCOUNT_ID_RE.test(key)) return { kind: "account", authorId: key };
  return null;
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/**
 * `{action: "report", targetKey, reason}`，或 `{action: "mute", authorId | topic, muted}`（帳號與
 * 話題剛好給一個；`muted: false` 是取消靜音），或讀已靜音清單的 `{action: "list_mutes"}`（PR-7f，
 * 其他欄位不看）。格式不對回 null（400）。
 */
export function parseCircleReportRequest(
  body: Record<string, unknown>,
): CircleReportRequest | null {
  if (body.action === "report") {
    const { targetKey, reason } = body;
    if (
      typeof targetKey !== "string" || typeof reason !== "string" ||
      !(CIRCLE_REPORT_REASONS as readonly string[]).includes(reason)
    ) {
      return null;
    }
    const target = circleReportTargetOf(targetKey);
    return target
      ? {
        action: "report",
        targetKey,
        reason: reason as CircleReportReason,
        target,
      }
      : null;
  }
  if (body.action === "mute") {
    const { authorId, topic, muted } = body;
    if (typeof muted !== "boolean" || present(authorId) === present(topic)) {
      return null;
    }
    if (present(authorId)) {
      return typeof authorId === "string" && CIRCLE_ACCOUNT_ID_RE.test(authorId)
        ? { action: "mute", muteKind: "author", value: authorId, muted }
        : null;
    }
    return typeof topic === "string" && isCircleDomainCode(topic)
      ? { action: "mute", muteKind: "topic", value: topic, muted }
      : null;
  }
  if (body.action === "list_mutes") return { action: "list_mutes" };
  return null;
}
