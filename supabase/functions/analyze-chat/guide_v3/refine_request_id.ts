// 任務卡「再調一下」的專用編號（#128 規格 2.1，Bruce 2026-11-30「另算編號」；設計審第 3 輪 P1-1）。
//
// 帳本（optimize_message_requests）和免費授權（refine_free_claims）的主鍵都是「帳號＋request_id」，授權函式找到同一個
// request_id 的舊紀錄就照原本的結果回。一般微調和任務卡用同一個 requestId 時，只換重播雜湊還是會共用同一筆授權，
// 所以伺服器替任務卡從 App 送來的 requestId 推出一個固定的 UUID：預檢重播、查授權紀錄、免費授權、結算都用它；
// 一般微調和潤飾照舊用原本的 requestId。不改資料庫，只是換一個傳進現有函式的 UUID。App 只看得到自己的 requestId。
//
// 推法：SHA-256("guide_v3_card_refine:v1:" + 小寫的 requestId) 取前 16 位元組，設成 UUID 版本 8 與 RFC 9562 的變體
// 位元。同一個 requestId 永遠推出同一個編號（自動重試照樣重播、只算一次）；App 產生的 requestId 是版本 4，版本位元
// 不同，不會撞到。這個推法上線後不能改：改了，上線前後同一次請求的重試就對不上帳本與授權紀錄。
export const GUIDE_V3_REFINE_REQUEST_ID_PREFIX = "guide_v3_card_refine:v1:";

/// UUID 的版本是 8（第三段的第一個字）。任務卡專用編號一定是第 8 版；一般微調和潤飾的 requestId 是第 8 版就擋下
/// （#128 Eric 預審 A）：改過的 App 不能把某一筆任務卡的專用編號直接當成一般微調的 requestId，兩種請求的帳本列與
/// 授權紀錄才永遠不會重疊。App 產生的都是第 4 版，不受影響。
export function hasGuideV3RefineIdVersion(requestId: string): boolean {
  return requestId.length === 36 && requestId[14] === "8";
}

export async function guideV3RefineRequestId(
  requestId: string,
): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        GUIDE_V3_REFINE_REQUEST_ID_PREFIX + requestId.toLowerCase(),
      ),
    ),
  );
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // 版本 8
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 9562 變體（10xx）
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${
    hex.slice(16, 20)
  }-${hex.slice(20)}`;
}
