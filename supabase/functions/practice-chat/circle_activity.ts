// 生活圈的活動頁（PR-7e，規格 8.5、14.1）：誰回了你、誰按了你的讚，點進對應的串。純函式：請求、
// 游標與每一筆的對外格式；讀寫 M2 在 circle_feed_handler.ts。不碰 DB、不呼叫模型。
//
// 活動頁只放 AI 給你的回應（M2 的 list_practice_circle_activity：ready、到了顯示時刻、不是你靜音的
// 帳號）。未讀照 `activity_seen_at` 算：比它新的就是未讀；翻頁照第一頁讀到的時刻（游標帶著）。
import {
  circleAuthorOfKey,
  type CircleAuthorView,
  circleAuthorView,
} from "./circle_feed.ts";
import {
  type CircleActivityCursor,
  type CircleActivityRow,
  circleExactTimestamp,
} from "./circle_user_store.ts";

/** 活動頁一頁幾筆（M2 一頁最多 50）。 */
export const CIRCLE_ACTIVITY_PAGE_SIZE = 20;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 翻頁的游標：M2 的 `(visible_at, id)`，加上第一頁算未讀用的已讀時刻。第一頁帶 `markSeen` 時已經
 * 把已讀推到最新那一筆；後面幾頁若照現在的已讀時刻算，還沒看過的也會全部變成已讀，所以翻頁照第一頁
 * 的時刻算。`seenAt` 是 null＝從沒看過；沒有這個欄位＝第一頁也不知道（讀不到），翻頁時自己讀。兩個
 * 時刻都精確到微秒（`circleExactTimestamp`）：截成毫秒的話，同一毫秒裡比較早的列會被翻頁跳過。
 */
export interface CircleActivityPageCursor {
  before: CircleActivityCursor;
  seenAt?: string | null;
}

/** 游標：base64url 的 JSON `{v, i, s?}`（同動態的游標）。 */
export function encodeCircleActivityCursor(
  cursor: CircleActivityPageCursor,
): string {
  const json: Record<string, unknown> = {
    v: cursor.before.visibleAt,
    i: cursor.before.id,
  };
  if (cursor.seenAt !== undefined) json.s = cursor.seenAt;
  return btoa(JSON.stringify(json))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** 讀不懂的游標一律當成沒給（從最新的開始），不報錯（同動態）。 */
export function decodeCircleActivityCursor(
  raw: unknown,
): CircleActivityPageCursor | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 256) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      atob(raw.replaceAll("-", "+").replaceAll("_", "/")),
    );
    const visibleAt = circleExactTimestamp(parsed?.v);
    if (
      visibleAt === null || typeof parsed?.i !== "string" ||
      !UUID_RE.test(parsed.i)
    ) {
      return null;
    }
    const before = { visibleAt, id: parsed.i };
    if (!("s" in parsed)) return { before };
    if (parsed.s === null) return { before, seenAt: null };
    const seenAt = circleExactTimestamp(parsed.s);
    return seenAt === null ? null : { before, seenAt };
  } catch {
    return null;
  }
}

export interface CircleActivityRequest {
  cursor: CircleActivityPageCursor | null;
  /**
   * 這次打開活動頁要不要標成看過（只有第一頁才標）：標到這一頁最新那一筆的時刻，之後才出現的回應
   * 照樣是未讀。App 預先載入時不帶，就不會被當成看過。
   */
  markSeen: boolean;
}

/** `{cursor?, markSeen?}`：`markSeen` 要嚴格是 true 才標。 */
export function parseCircleActivityRequest(
  body: Record<string, unknown>,
): CircleActivityRequest {
  return {
    cursor: decodeCircleActivityCursor(body.cursor),
    markSeen: body.markSeen === true,
  };
}

/** 活動頁的一筆。 */
export interface CircleActivityItem {
  /** `u:{uuid}`：AI 的那一列（回覆的話就是分支節點的鍵，串詳情裡同一個鍵）。 */
  key: string;
  /** `reply`：AI 回了你；`like`：AI 按了你的讚。 */
  kind: "reply" | "like";
  author: CircleAuthorView;
  /** AI 回你的內文；按讚是 null。 */
  body: string | null;
  /** 在哪一串（點進串詳情用）。 */
  postKey: string;
  /** 那一串的貼文作者（從鍵就看得出來；不在名冊了是 null）。 */
  postAuthor: CircleAuthorView | null;
  /** AI 回應的是你的哪一則；讀不到你的那一則（分支讀不到、已經刪了）時是 null。 */
  target: { key: string; body: string } | null;
  /** 出現的時刻（M2 的 visible_at；同其他時刻欄位，精確到毫秒）。 */
  at: string;
  /** 比你上次看到的時刻新（沒看過就是 true）。 */
  unread: boolean;
}

function postAuthorOf(postKey: string): CircleAuthorView | null {
  const author = circleAuthorOfKey(postKey);
  return author ? circleAuthorView(author.kind, author.id) : null;
}

/**
 * 把 M2 的列組成活動頁的一頁。作者不在名冊了（已經看不到的帳號）整筆略過。`ownReplies` 是你在這幾串
 * 自己的回覆（id → 內文），用來帶 AI 回應的是哪一則；讀不到時給 null，`target` 一律是 null。
 * `seenAt` 是讀這一頁之前的已讀時刻（null＝從沒看過，全部未讀；不知道時呼叫端給 `"unknown"`，全部
 * 當成已讀，不亂標未讀）。
 */
export function circleActivityItems(opts: {
  rows: readonly CircleActivityRow[];
  ownReplies: ReadonlyMap<string, string> | null;
  seenAt: string | null | "unknown";
}): CircleActivityItem[] {
  // 照微秒比（同 M2 數未讀）：同一毫秒裡比已讀時刻晚的那一筆也是未讀。
  const seen = opts.seenAt === null || opts.seenAt === "unknown"
    ? null
    : exact(opts.seenAt);
  const items: CircleActivityItem[] = [];
  for (const row of opts.rows) {
    const author = circleAuthorView(row.authorKind, row.authorId);
    if (!author) continue;
    const targetId = row.parentRef.slice(2);
    const targetBody = opts.ownReplies?.get(targetId);
    items.push({
      key: `u:${row.id}`,
      kind: row.action,
      author,
      body: row.action === "reply" ? row.body : null,
      postKey: row.postKey,
      postAuthor: postAuthorOf(row.postKey),
      target: targetBody === undefined
        ? null
        : { key: row.parentRef, body: targetBody },
      at: new Date(Date.parse(row.visibleAt)).toISOString(),
      unread: opts.seenAt === "unknown"
        ? false
        : seen === null || exact(row.visibleAt) > seen,
    });
  }
  return items;
}

/**
 * 這一頁要標到哪裡：讀到的列裡最新的出現時刻（略過的列也算：它們看不到，不該一直算未讀）。精確到
 * 微秒：截成毫秒的話，M2 會把同一毫秒裡晚一點的那一筆一直算成未讀（鈴鐺停在 1）。沒有列回 null
 * （不用標）。
 */
export function circleActivitySeenAt(
  rows: readonly CircleActivityRow[],
): string | null {
  let newest: string | null = null;
  for (const row of rows) {
    const at = exact(row.visibleAt);
    if (newest === null || at > newest) newest = at;
  }
  return newest;
}

/** 精確到微秒的寫法（讀不懂時照原字串，呼叫端給的都是 M2 讀回來的時刻）。 */
function exact(timestamp: string): string {
  return circleExactTimestamp(timestamp) ?? timestamp;
}

/**
 * 下一頁的游標：讀滿一頁（可能還有）就設在讀到的最後一列（略過的列也算，翻頁不會跳漏）；沒讀滿
 * 就是 null。`seenAt` 是這一頁算未讀用的已讀時刻，帶到下一頁（不知道時不帶，下一頁自己讀）。
 */
export function circleActivityNextCursor(
  rows: readonly CircleActivityRow[],
  limit: number,
  seenAt: string | null | "unknown" = "unknown",
): CircleActivityPageCursor | null {
  if (rows.length < limit || rows.length === 0) return null;
  const last = rows[rows.length - 1];
  const before = { visibleAt: exact(last.visibleAt), id: last.id };
  return seenAt === "unknown" ? { before } : { before, seenAt };
}
