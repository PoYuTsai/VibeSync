import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:hive_ce/hive_ce.dart';

import '../../domain/entities/practice_circle_feed.dart';

// 「她們的動態」首頁存在手機上的那一份（載入優化規格 v2 第 4.1 節的 PR-10a）。
//
// 首頁＝「為你推薦」、不篩話題的第一頁。正式開啟或自動補查讀到了，而且 server 開著 `features.feedCache`
// （`MOMENT_CIRCLE_FEED_CACHE`，Bruce 選定沿用這個開關）時，存最多 20 則，24 小時內有效（Eric 2026-12-17，
// #224）。這一張只存不畫；打開動態時先畫它，是下一張（PR-10b）。
//
// - 存在既有加密的 settings box（同翻牌草稿），鍵算練習室的紀錄（Bruce 選定）：登出、換帳號（練習室資料關卡
//   呼叫 `StorageService.clearPracticeRoomState`）、清除練習室資料與刪帳號（`clearAll`）都會一起清掉。
// - 只存 App 認得、畫得出來的欄位（[CirclePost.toJson]）：不存權杖、未讀數、私訊、你的分支與草稿；圖片只存
//   網址，圖照舊交給圖片快取。
// - 一台手機只留一份，記著是哪個帳號存的。讀的時候帳號不同、過期、手機時鐘往回調到存的時間之前、格式不對，
//   都當作沒有，並刪掉。

/// 快照多久內有效（規格 v2 第 4.1 節；Eric 2026-12-17 選定 24 小時，#224）。
const Duration kPracticeCircleFeedSnapshotTtl = Duration(hours: 24);

/// 最多存幾則：首頁的一頁（server 的 `CIRCLE_FEED_PAGE_SIZE`）。
const int kPracticeCircleFeedSnapshotMaxItems = 20;

/// 存檔格式的版本：之後改格式就換號，舊的一份讀到時當作沒有。
const int kPracticeCircleFeedSnapshotVersion = 1;

/// 手機上的首頁快照。
@immutable
class PracticeCircleFeedSnapshot {
  /// 超過 [kPracticeCircleFeedSnapshotMaxItems] 則只留前面的，游標也不留：截掉的那幾則接不上游標，寧可
  /// 當作到底，也不跳過。
  factory PracticeCircleFeedSnapshot({
    required String owner,
    required DateTime savedAt,
    required List<CirclePost> items,
    String? nextCursor,
    List<CircleTrendingTopic> trending = const <CircleTrendingTopic>[],
    required CircleFeatures features,
  }) {
    final truncated = items.length > kPracticeCircleFeedSnapshotMaxItems;
    return PracticeCircleFeedSnapshot._(
      owner: owner,
      savedAt: savedAt.toUtc(),
      items: List.unmodifiable(items.take(kPracticeCircleFeedSnapshotMaxItems)),
      nextCursor: truncated ? null : nextCursor,
      trending: List.unmodifiable(trending),
      features: features,
    );
  }

  const PracticeCircleFeedSnapshot._({
    required this.owner,
    required this.savedAt,
    required this.items,
    required this.nextCursor,
    required this.trending,
    required this.features,
  });

  /// 哪個帳號存的。
  final String owner;

  /// 什麼時候存的（UTC）。
  final DateTime savedAt;
  final List<CirclePost> items;
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;

  /// 給 [owner] 用、在 [now] 還有效：同一個帳號，存了不到 [kPracticeCircleFeedSnapshotTtl]。手機時鐘往回調到
  /// 存的時間之前，也當作過期（同 `PracticeCircleAvailabilityMemo`）。
  bool usableBy(String owner, {required DateTime now}) {
    if (owner != this.owner) return false;
    final age = now.toUtc().difference(savedAt);
    return !age.isNegative && age <= kPracticeCircleFeedSnapshotTtl;
  }
}

/// 快照 → 手機上存的字串。
String encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot snapshot) =>
    jsonEncode({
      'v': kPracticeCircleFeedSnapshotVersion,
      'owner': snapshot.owner,
      'savedAt': snapshot.savedAt.millisecondsSinceEpoch,
      'items': [for (final post in snapshot.items) post.toJson()],
      'nextCursor': snapshot.nextCursor,
      'trending': [for (final topic in snapshot.trending) topic.toJson()],
      'features': snapshot.features.toJson(),
    });

/// 手機上存的字串 → 快照；格式不對、版本不同、沒有一則讀得出來、開關不是開的，都回 null。不看帳號與時間
/// （[PracticeCircleFeedSnapshot.usableBy] 看）。每一則照 server 回應的規則讀（[CircleFeedPage.fromJson]：
/// 壞掉的一則只丟那一則，同一個鍵只留第一則）。
PracticeCircleFeedSnapshot? decodePracticeCircleFeedSnapshot(Object? raw) {
  if (raw is! String) return null;
  try {
    final decoded = jsonDecode(raw);
    if (decoded is! Map) return null;
    if (decoded['v'] != kPracticeCircleFeedSnapshotVersion) return null;
    final owner = decoded['owner'];
    final savedAtMs = decoded['savedAt'];
    if (owner is! String || owner.trim().isEmpty || savedAtMs is! int) {
      return null;
    }
    final page = CircleFeedPage.fromJson({
      'items': decoded['items'],
      'nextCursor': decoded['nextCursor'],
      'trending': decoded['trending'],
      'features': decoded['features'],
    });
    if (page == null || page.items.isEmpty || !page.features.feedCache) {
      return null;
    }
    return PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: DateTime.fromMillisecondsSinceEpoch(savedAtMs, isUtc: true),
      items: page.items,
      nextCursor: page.nextCursor,
      trending: page.trending,
      features: page.features,
    );
  } catch (_) {
    // 損毀：當作沒有。
    return null;
  }
}

/// 首頁快照的存取。一台手機只有一份。
abstract class PracticeCircleFeedSnapshotStore {
  int _clears = 0;

  /// 這次開 App 以來，快照因為內容或開關變了而清過幾次（[clear]）。首頁讀取送出前記下來，回來時變了就不寫：
  /// 等的期間靜音了誰、或 server 說關了，路上那一份不能再寫回去。登出、換帳號、清除練習室資料不經過這裡，
  /// 由練習室資料的世代與資料關卡擋（`PracticeLocalDataFence`）。
  int get clearCount => _clears;

  /// [owner] 在 [now] 能用的那一份；沒有就回 null。手機上那一份不能給 [owner] 用（別的帳號的、過期、時鐘往回
  /// 調、格式不對）時順手刪掉：不屬於這個帳號、也不會再用。刪不掉就算了，下次讀照樣不給。
  PracticeCircleFeedSnapshot? read({
    required String owner,
    required DateTime now,
  }) {
    final Object? raw;
    try {
      raw = readRaw();
    } catch (error) {
      debugPrint('Practice circle feed snapshot: read failed: $error');
      return null;
    }
    if (raw == null) return null;
    final snapshot = decodePracticeCircleFeedSnapshot(raw);
    if (snapshot != null && snapshot.usableBy(owner, now: now)) {
      return snapshot;
    }
    unawaited(practiceCircleFeedSnapshotQuietly(deleteRaw));
    return null;
  }

  /// 存這一份（蓋掉手機上原本的）。
  Future<void> write(PracticeCircleFeedSnapshot snapshot) =>
      writeRaw(encodePracticeCircleFeedSnapshot(snapshot));

  /// 整份刪掉：server 說開關關了、生活圈不可用，或靜音成功。一開始、在任何 await 之前就把 [clearCount] 加一。
  Future<void> clear() {
    _clears++;
    return deleteRaw();
  }

  /// 手機上存的那一個值（沒有是 null）。
  @protected
  Object? readRaw();

  @protected
  Future<void> writeRaw(String encoded);

  @protected
  Future<void> deleteRaw();
}

/// 存、刪失敗只記一行，不往外丟：快照只是加速，存不進去、刪不掉都不能影響畫面與首頁讀取的結果。
Future<void> practiceCircleFeedSnapshotQuietly(
  Future<void> Function() action,
) async {
  try {
    await action();
  } catch (error) {
    debugPrint('Practice circle feed snapshot: $error');
  }
}

/// 測試／沒有手機儲存的情境用的記憶體版本：存的也是同一個字串，讀的規則一樣。
class InMemoryPracticeCircleFeedSnapshotStore
    extends PracticeCircleFeedSnapshotStore {
  InMemoryPracticeCircleFeedSnapshotStore([this.encoded]);

  /// 手機上那一份的字串；測試可以直接看或塞壞掉的值。
  Object? encoded;

  @override
  Object? readRaw() => encoded;

  @override
  Future<void> writeRaw(String encoded) async => this.encoded = encoded;

  @override
  Future<void> deleteRaw() async => encoded = null;
}

/// 正式版本：以 JSON 字串存進既有加密的 settings box（同翻牌草稿）。鍵在
/// `StorageService.clearPracticeRoomState` 的清理範圍內。
class HivePracticeCircleFeedSnapshotStore
    extends PracticeCircleFeedSnapshotStore {
  HivePracticeCircleFeedSnapshotStore(this._box);

  /// 用的時候才拿 box（同 `HivePracticePendingDrawStore`）：沒開 settings box 的環境（測試）只是讀寫失敗。
  final Box Function() _box;

  static const String storageKey = 'practice_circle_feed_snapshot';

  @override
  Object? readRaw() => _box().get(storageKey);

  @override
  Future<void> writeRaw(String encoded) async =>
      _box().put(storageKey, encoded);

  @override
  Future<void> deleteRaw() async => _box().delete(storageKey);
}
