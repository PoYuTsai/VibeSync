// 「她們的動態」各清單的第一頁，記在記憶體裡（載入優化 PR-10c，Bruce 2026-12-19 選定）。
//
// - 離開動態再回來，先畫這一份（為你推薦、追蹤中、話題都算），背景照樣送正式開啟，請求與 AI 生成量同 main；
//   新的一頁照首頁的規則換上（3 秒內原地換，之後出「有新動態」）。
// - 每個清單只記第一頁，往下滑的更多頁不記（新的一頁回來之後照常往下載入，同首頁快照）；最多記
//   [kPracticeCircleFeedMemoryCapacity] 個清單：為你推薦、追蹤中一定留著，話題超過就丟最久沒用的那個。
// - 跟首頁的手機快照一樣 24 小時內有效（[kPracticeCircleFeedSnapshotTtl]）。只在記憶體，不寫手機，關掉 App 就沒了。
// - 只給存的那個帳號用：換帳號、登出整份換掉（provider 跟著登入者重建）；練習室資料清過、關卡換過狀態
//   （[PracticeLocalDataFence]）也不用。
// - 開關沿用 `features.feedCache`（`MOMENT_CIRCLE_FEED_CACHE`）：關著或生活圈不可用就整份清掉、不存，同 main。
import '../../domain/entities/practice_circle_feed.dart';
import 'practice_circle_feed_snapshot_store.dart';
import 'practice_local_data_fence.dart';

/// 最多記幾個清單：為你推薦、追蹤中，加上最近看的兩個話題（v1.1 第 6.1 節的 4 組）。為你推薦與追蹤中一定留著
/// （[PracticeCircleFeedMemory.pinned]），話題再多也只擠掉話題。
const int kPracticeCircleFeedMemoryCapacity = 4;

/// 記在記憶體裡的一個清單的第一頁。
class PracticeCircleFeedMemoryEntry {
  const PracticeCircleFeedMemoryEntry({
    required this.owner,
    required this.savedAt,
    required this.items,
    required this.nextCursor,
    required this.trending,
    required this.features,
    required this.fence,
  });

  /// 哪個帳號讀到的。
  final String owner;

  /// 讀到的時間（24 小時從這裡算）。
  final DateTime savedAt;
  final List<CirclePost> items;
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;

  /// 送出那次讀取之前記下的練習室資料關卡與資料世代：之後換過狀態、清過資料，這一份就不用。
  final PracticeLocalDataFence fence;
}

/// 各清單的第一頁（鍵是清單的查詢）。整個 App 一份，登入者換人時整份換掉（見
/// `practiceCircleFeedMemoryProvider`）。
class PracticeCircleFeedMemory<K> {
  PracticeCircleFeedMemory({
    this.capacity = kPracticeCircleFeedMemoryCapacity,
    this.pinned = const <Never>{},
  });

  final int capacity;

  /// 超過 [capacity] 時也不丟的清單（為你推薦、追蹤中，PR-10c 預審）：回來一定先停在為你推薦，看了再多話題也不擠掉
  /// 這兩個，丟的是最久沒用的話題。
  final Set<K> pinned;

  /// 依最近使用的順序（最後一個是最近用的）。
  final Map<K, PracticeCircleFeedMemoryEntry> _entries =
      <K, PracticeCircleFeedMemoryEntry>{};
  int _generation = 0;

  /// 清過幾次：送出前記下，回來時變了（等的期間別的讀取說開關關了或不支援），路上這一份就不存。
  int get generation => _generation;

  /// 記下 [key] 的第一頁（取代原本那一份），超過 [capacity] 就丟最久沒用的；[pinned] 的不丟（全是 [pinned] 才丟
  /// 最久沒用的那個）。
  void write(K key, PracticeCircleFeedMemoryEntry entry) {
    _entries.remove(key);
    _entries[key] = entry;
    while (_entries.length > capacity) {
      final keys = _entries.keys;
      _entries.remove(
        keys.firstWhere((k) => !pinned.contains(k), orElse: () => keys.first),
      );
    }
  }

  /// [owner] 能用的 [key] 那一份：同一個帳號、24 小時內（手機時鐘往回調也當作過期）、練習室資料關卡沒換過狀態、
  /// 資料沒清過。不能用就丟掉、回 null；能用就算最近用過。
  PracticeCircleFeedMemoryEntry? read(
    K key, {
    required String owner,
    required DateTime now,
  }) {
    final entry = _entries.remove(key);
    if (entry == null) return null;
    final age = now.difference(entry.savedAt);
    if (entry.owner != owner ||
        age.isNegative ||
        age > kPracticeCircleFeedSnapshotTtl ||
        entry.fence.isStale) {
      return null;
    }
    _entries[key] = entry;
    return entry;
  }

  /// 整份清掉（開關關了、生活圈不可用）。路上的讀取回來也不存。
  void clear() {
    _entries.clear();
    _generation++;
  }
}
