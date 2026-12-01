/// 任務卡「再調一下」每張卡的本機紀錄（#128 規格 3.2、3.3）：已經成功的 requestId、有效任務、待確認的那一次。
library;

import '../../domain/entities/guide_v3_refine_record.dart';

abstract class GuideV3CardRefinePort {
  /// 沒有、過期（第一筆起 24 小時）或讀不出來都回 null。
  Future<GuideV3CardRefineRecord?> load(GuideV3CardIdentity identity);

  /// 把成功的 requestId 記進這張卡（用 requestId 去重）；同一個 requestId 的待確認一併清掉。
  ///
  /// 結果還沒存下來時傳 [keepPending]：計數和這一筆待確認在同一次寫入裡一起寫進去，不先清再補（中間 App 被關掉，
  /// 之後照樣查得回；程式主審第 2 輪 P2-1）。
  Future<void> recordSuccess(
    GuideV3CardIdentity identity,
    String requestId, {
    GuideV3RefinePending? keepPending,
  });

  /// 按「用這一版」：寫入那一版的有效任務。
  Future<void> setEffectiveTask(
    GuideV3CardIdentity identity,
    String effectiveTask,
  );

  /// 送出前先存成待確認（同一張卡只留最新的一筆）。
  Future<void> savePending(
    GuideV3CardIdentity identity,
    GuideV3RefinePending pending,
  );

  /// 拿到成功或「一定沒算」、「確認已計次」，或使用者按「放棄，重新調」時清掉（只清同一個 requestId 的那一筆）。
  Future<void> clearPending(GuideV3CardIdentity identity, String requestId);
}
