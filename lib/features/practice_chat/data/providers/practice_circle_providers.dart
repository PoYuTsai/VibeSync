// 生活圈 feed 的狀態（規格 14.3）。
//
// 跟 [PracticeMomentsNotifier] 同一套帳號歸屬與快取語義：
// - 綁 [practiceCollectionOwnerProvider]：換帳號／登出時整份重抓，未登入回空。
// - autoDispose：每次進畫面重抓，這份狀態本身不存。D7（不碰 Hive）Eric 2026-12-17 改了（#224）：首頁讀到時
//   另外存一份手機快照（[PracticeCircleFeedSnapshotStore]，載入優化 PR-10a），跟著練習室資料一起清。打開首頁時
//   先畫這一份、再換成新的一頁（PR-10b，[PracticeCircleFeedNotifier.build]）。各清單讀到的第一頁另外記在記憶體裡
//   （[PracticeCircleFeedMemory]，PR-10c），離開動態再回來也先畫，關掉 App 就沒了。
// - 載入失敗丟例外，畫面顯示重試，絕不假裝沒有動態。
//
// 換帳號的隔離（#138 主審第 1 輪 P1）：狀態帶著它是哪個帳號載的（[CircleFeedState.owner]），
// 畫面只顯示目前帳號的；手動的請求（下拉重整、載入更多）回來時，世代對不上就丟掉。
//
// 每一次讀取成功，都把讀到的 `likedByMe` 交給共用的按讚狀態校正沒按成功的那幾筆
// （[PracticeCircleLikesNotifier.syncFromRead]，#153 主審 P2）；這一頁要不要顯示都交。
// 第一頁帶的活動頁未讀數也交給鈴鐺（[PracticeCircleActivityUnreadNotifier.observe]，PR-8c）。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/services/storage_service.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../repositories/practice_circle_feed_memory.dart';
import '../repositories/practice_circle_feed_snapshot_store.dart';
import '../repositories/practice_local_data_fence.dart';
import '../services/practice_chat_api_service.dart';
import '../services/practice_circle_backup_read.dart';
import 'practice_chat_providers.dart';
import 'practice_circle_activity_unread_provider.dart';
import 'practice_circle_likes_provider.dart';
import 'practice_circle_replies_provider.dart';

/// 生活圈 feed 的請求 timeout。server 端最壞是 8 秒的請求內死線（貼文與串的補生成
/// 共用，她的貼文補位同時跑）、死線後最多 1 秒的收尾，再加幾次 DB 讀取；按讚開著時，
/// 讀「我按過哪些讚」這一段最多再多等約 1.5 秒（server 的 `CIRCLE_LIKES_READ_DEADLINE_MS`，
/// 規格 7.1）。16 秒留了網路來回的裕度，但 server 沒有整頁共用的期限，整頁的時間另外驗
/// （#152 主審 P3）。理由同 [kPracticeMomentsRequestTimeout]：沒有它，TCP 停滯時畫面
/// 會永遠停在載入中。
///
/// 第一頁或翻頁太慢、失敗時會另外送一次備援讀取（[circleReadWithBackup]），兩次合起來也最多等這麼久。
const Duration kPracticeCircleFeedRequestTimeout = Duration(seconds: 16);

/// 翻頁失敗之後，最多再等備援讀取這麼久就出現「載入失敗，點一下再試」（送出前先停 1 秒，讀取本身 4 秒）。底部本來就有重試可以
/// 按，不像第一頁那樣等到 [kPracticeCircleFeedRequestTimeout]。
const Duration kCircleLoadMoreFailureWait = Duration(seconds: 5);

/// 自動載入連續幾次都沒有新的貼文就暫停，改成點一下才繼續（#138 主審第 1 輪 P2）：
/// server 一直回空頁、或游標每次不同卻都是重複的貼文時，底部不會一直打下去。
const int kCircleAutoLoadStallLimit = 3;

/// 讀完一頁之後的游標與計數（feed 與個人頁共用，#138 主審第 1 輪 P2）：游標繞回讀過的
/// （含原地不動）就當作到底，不會一直打轉；這一頁沒有新的就把「連續沒有新貼文」加一，
/// 有新的就歸零。
({String? nextCursor, Set<String> usedCursors, int stalledLoads})
    circleAdvancePaging({
  required String cursor,
  required String? next,
  required Set<String> usedCursors,
  required int stalledLoads,
  required int added,
}) {
  final used = Set<String>.unmodifiable({...usedCursors, cursor});
  return (
    nextCursor: next == null || used.contains(next) ? null : next,
    usedCursors: used,
    stalledLoads: added == 0 ? stalledLoads + 1 : 0,
  );
}

/// 一個 feed 的查詢：分頁＋話題篩選（只有為你推薦會帶話題）。
typedef CircleFeedQuery = ({CircleFeedTab tab, String? topic});

/// 讀到的一頁，與那一次送出前拿的鈴鐺號碼（正式開啟與備援讀取各拿各的，[circleReadWithBackup]）。[page] 是 null＝
/// 沒有生活圈（只有正式開啟會說）。
typedef _FeedPageRead = ({CircleFeedPage? page, int ticket});

/// 「她們的動態」的首頁：為你推薦、不篩話題（載入優化規格 v2 開頭的定義）。只有它存手機快照。
const CircleFeedQuery kCircleHomeFeedQuery =
    (tab: CircleFeedTab.forYou, topic: null);

/// 「追蹤中」（不篩話題，話題只在為你推薦底下）。記憶體裡跟首頁一樣一定留著（載入優化 PR-10c 預審）。
const CircleFeedQuery kCircleFollowingFeedQuery =
    (tab: CircleFeedTab.following, topic: null);

/// 打開首頁、先畫上手機快照之後，多久內新的第一頁回來、使用者也還沒滑沒點，就原地換掉（Eric 2026-12-17 選定，
/// #224）；過了，或使用者滑了、點了，就改成頂端「有新動態」，點了才換（載入優化 PR-10b）。
const Duration kCircleSnapshotSwapWindow = Duration(seconds: 3);

/// 測試可以換掉 [kCircleSnapshotSwapWindow]。
final practiceCircleSnapshotSwapWindowProvider =
    Provider<Duration>((ref) => kCircleSnapshotSwapWindow);

/// 測試可以換掉 [kCircleBackupReadTiming]（第一頁或翻頁太慢、失敗時，備援讀取什麼時候送）。
final practiceCircleBackupReadTimingProvider =
    Provider<CircleBackupReadTiming>((ref) => kCircleBackupReadTiming);

/// 首頁的手機快照（載入優化規格 v2 第 4.1 節，PR-10a）：整個 App 共用的那一份（帳號清理也用它，排同一列）。測試換成
/// [InMemoryPracticeCircleFeedSnapshotStore]。
final practiceCircleFeedSnapshotStoreProvider =
    Provider<PracticeCircleFeedSnapshotStore>((ref) {
  return StorageService.practiceCircleFeedSnapshots;
});

/// 各清單的第一頁記在記憶體裡（載入優化 PR-10c）：整個 App 一份。登入者換人（換帳號、登出）就整份換掉，上一個
/// 帳號的清單不留在記憶體裡（同 [practiceCircleAvailabilityMemoProvider]）。最多 4 個清單，為你推薦與追蹤中一定留著
/// （PR-10c 預審）：兩個都看過時話題留最近的兩個，沒看過追蹤中時可以留三個。「最近」照記下與讀出的順序，切回畫面一直
/// 開著的清單不一定算（#242 主審第 1 輪開開關之前第 5 項，Bruce 2026-12-21 選定照現在的做法、請 Eric 接受）。
final practiceCircleFeedMemoryProvider =
    Provider<PracticeCircleFeedMemory<CircleFeedQuery>>((ref) {
  ref.watch(
    practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
  );
  return PracticeCircleFeedMemory<CircleFeedQuery>(
    pinned: {kCircleHomeFeedQuery, kCircleFollowingFeedQuery},
  );
});

/// 一次首頁讀取要不要存手機快照（載入優化規格 v2 第 4.1 節，PR-10a）。送出前建立，記下：
///
/// - 練習室資料關卡的狀態與練習室資料的世代（[PracticeLocalDataFence]，同聊天控制器，#174、#176）：等的期間登出、
///   換帳號、清過練習室資料，就不寫，不把上一個帳號的動態寫回剛清乾淨的手機。
/// - 快照的世代（[PracticeCircleFeedSnapshotStore.generation]）：等的期間別的讀取說開關關了或不支援、或清過練習
///   室資料，路上這一份不寫。
class _HomeSnapshotTicket {
  _HomeSnapshotTicket({
    required this.owner,
    required this.store,
    required this.fence,
  }) : generation = store.generation;

  final String owner;
  final PracticeCircleFeedSnapshotStore store;
  final PracticeLocalDataFence fence;
  final int generation;

  /// 讀到首頁了。server 說 `features.feedCache` 不是開的：刪掉手機上那一份（刪除一定安全，不看別的條件）。
  /// 開著時，要這一頁有內容、[current]（送出之後沒換帳號、沒離開畫面、也沒有更新的一次讀取），上面記下的也都
  /// 沒變，才存。沒有內容的一頁不存，也不刪原本那一份（規格 v2 第 4.1 節：不存錯誤與空結果）。
  void settle(CircleFeedPage page, {required bool current}) {
    if (!page.features.feedCache) {
      unawaited(practiceCircleFeedSnapshotQuietly(store.clear));
      return;
    }
    final dataOwner = fence.createdUnder.ownerId;
    if (!current ||
        page.items.isEmpty ||
        fence.isStale ||
        (dataOwner != null && dataOwner != owner) ||
        store.generation != generation) {
      return;
    }
    final snapshot = PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: DateTime.now(),
      items: page.items,
      nextCursor: page.nextCursor,
      trending: page.trending,
      features: page.features,
    );
    // 圖片網址都不是公開網址（PR-10b，開開關之前第 2 點）：一則都不能存，跟空的一頁一樣不存也不刪。
    if (snapshot.items.isEmpty) return;
    unawaited(practiceCircleFeedSnapshotQuietly(() => store.write(snapshot)));
  }

  /// 生活圈不可用（舊 server、旗標關，或中途關掉），或補查的純讀取說不支援：刪掉。
  void unavailable() =>
      unawaited(practiceCircleFeedSnapshotQuietly(store.clear));
}

/// 一次第一頁的讀取要不要記進記憶體（載入優化 PR-10c）。每個清單都有，送出前建立，記下練習室資料關卡與資料的
/// 世代（同 [_HomeSnapshotTicket]），以及記憶體清過幾次。
class _FeedMemoryTicket {
  _FeedMemoryTicket({
    required this.owner,
    required this.query,
    required this.memory,
    required this.fence,
  }) : generation = memory.generation;

  final String owner;
  final CircleFeedQuery query;
  final PracticeCircleFeedMemory<CircleFeedQuery> memory;
  final PracticeLocalDataFence fence;
  final int generation;

  /// 讀到第一頁了。server 說 `features.feedCache` 不是開的：整份清掉。開著時，要這一頁有內容、[current]（送出之後
  /// 沒換帳號、沒離開畫面、也沒有更新的一次讀取），上面記下的也都沒變，才記（同首頁的手機快照，空的一頁不記）。
  void settle(CircleFeedPage page, {required bool current}) {
    if (!page.features.feedCache) {
      memory.clear();
      return;
    }
    final dataOwner = fence.createdUnder.ownerId;
    if (!current ||
        page.items.isEmpty ||
        fence.isStale ||
        (dataOwner != null && dataOwner != owner) ||
        memory.generation != generation) {
      return;
    }
    memory.write(
      query,
      PracticeCircleFeedMemoryEntry(
        owner: owner,
        savedAt: DateTime.now(),
        items: page.items,
        nextCursor: page.nextCursor,
        trending: page.trending,
        features: page.features,
        fence: fence,
      ),
    );
  }

  /// 生活圈不可用，或補查的純讀取說不支援：整份清掉。
  void unavailable() => memory.clear();
}

/// 首頁畫的是手機快照的時候走到哪一步（載入優化規格 v2 第 4.1 節，PR-10b）。
enum CircleFeedSnapshotPhase {
  /// 畫的全是快照，這次進入的正式開啟還在路上：頂端小字「更新中」，按讚、私訊與「⋯」停用。
  updating,

  /// 畫的全是快照，正式開啟失敗了（逾時、連不上）：快照照樣留著，頂端「更新失敗，點一下重試」，按鈕照樣停用
  /// （v1.1 第 6.2 節第 5 點）。
  failed,

  /// 新的第一頁回來了，但已經過了 3 秒或使用者滑了、點了，而且跟畫面上的不一樣（有新貼文，或畫面上有的它沒有）：
  /// 兩邊都有的那幾則已經原地換成新的；頂端浮著「有新動態」，點了才整頁換（Eric 2026-12-17、Bruce 2026-12-18）。
  newer,
}

/// 一個查詢目前載到的內容。
class CircleFeedState {
  const CircleFeedState({
    this.owner,
    this.items = const <CirclePost>[],
    this.nextCursor,
    this.trending = const <CircleTrendingTopic>[],
    this.features = const CircleFeatures(),
    this.loadingMore = false,
    this.loadMoreFailed = false,
    this.unavailable = false,
    this.usedCursors = const <String>{},
    this.stalledLoads = 0,
    this.refreshAfterMs,
    this.snapshotPhase,
    this.snapshotFromMemory = false,
    this.staleKeys = const <String>{},
    this.newer,
    this.cacheFence,
  });

  /// server 沒有生活圈（舊 server 或旗標關）：畫面退回舊的動態畫面（14.5）。
  const CircleFeedState.unavailable({String? owner})
      : this(owner: owner, unavailable: true);

  /// 這份內容是哪個帳號載的；null＝未登入。畫面只顯示跟目前登入者一樣的。
  final String? owner;

  final List<CirclePost> items;

  /// 下一頁的游標；null＝到底了（最近 7 天看完，或這一頁有一邊讀不到）。
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;
  final bool loadingMore;

  /// 上一次載入更多失敗：列表底部顯示重試，已經載到的照樣留著。
  final bool loadMoreFailed;
  final bool unavailable;

  /// 已經拿去讀過的游標。下一頁的游標繞回來（`A、B、A…`）就當作到底。
  final Set<String> usedCursors;

  /// 連續幾次載入更多都沒有新的貼文（空頁、或全部跟已經載到的重複）。
  final int stalledLoads;

  /// 自動補查（「她們的動態」載入優化規格第 5 節）：第一頁確實沒有內容、server 也把補文排進了背景
  /// 時，過多久對同一個首頁純讀一次（毫秒）。不是 null 的期間畫面說「正在確認有沒有新動態」。這次
  /// 進入只會有一次：補查做完、被取消，或之後的讀取，都不會再帶。
  final int? refreshAfterMs;

  /// 首頁畫的是手機快照時走到哪一步（PR-10b）；null＝畫的都是這次進入讀到的。畫的是記憶體裡的那一份（PR-10c）
  /// 也走同樣幾步。
  final CircleFeedSnapshotPhase? snapshotPhase;

  /// 畫的是記憶體裡的那一份（載入優化 PR-10c），不是手機快照。按讚、私訊與「⋯」照樣跟手機快照一樣先停用
  /// （[actionsLocked]，#242 主審第 1 輪 P1-2、P1-3，Bruce 2026-12-20 改選）；共用的操作程式補上換帳號的核對之後，
  /// 記憶體那一份的按鈕要再打開時看它。
  final bool snapshotFromMemory;

  /// [CircleFeedSnapshotPhase.newer]：畫面上從快照來、新的第一頁裡沒有的貼文鍵（使用者已經滑過，或過了 3 秒）。
  /// 先留著、按鈕停用，點「有新動態」才換掉（Bruce 2026-12-18）。
  final Set<String> staleKeys;

  /// [CircleFeedSnapshotPhase.newer]：新的第一頁（連同它的游標），點「有新動態」才換上。畫面上的舊清單往下翻照樣用
  /// 舊的游標，新舊的游標不混用（v1.1 第 6.2 節第 3、6 點）。
  final CircleFeedState? newer;

  /// 先畫的那一份（[snapshotPhase] 不是 null）是在哪一次登入、哪一份練習室資料底下畫的：記憶體那一份用記下時的那一個，
  /// 首頁的手機快照用畫的時候建的（練習室資料關卡的狀態與練習室資料的世代，[PracticeLocalDataFence]）。之後登出又登入
  /// （同一個帳號也算）、換帳號、清過練習室資料，這一份就過期（[cacheExpired]）。一般讀到的內容是 null。
  final PracticeLocalDataFence? cacheFence;

  bool get hasMore => nextCursor != null;

  /// 先畫的那一份過期了（[cacheFence]，#242 主審第 1 輪開開關之前第 2 項，Bruce 2026-12-21 選定只修先畫的那一份）：
  /// Riverpod 重新載入、出錯、重試時留著的上一份，帳號字串一樣也不畫（[circleFeedStateFor]），也不拿來翻頁、換成
  /// 「有新動態」或留著重讀。一般讀到的內容不看這個，同 `main`。
  bool get cacheExpired =>
      snapshotPhase != null && (cacheFence?.isStale ?? false);

  /// 自動載入暫停中：底部改成「點一下繼續載入」。
  bool get autoLoadPaused => stalledLoads >= kCircleAutoLoadStallLimit;

  /// 畫的全是快照、還沒有讀到新的（更新中或更新失敗）：不自動翻頁（v1.1 第 6.2 節第 6 點）。
  bool get showingSnapshot =>
      snapshotPhase == CircleFeedSnapshotPhase.updating ||
      snapshotPhase == CircleFeedSnapshotPhase.failed;

  /// 這一則的按讚、私訊與「⋯」先停用（PR-10b）：畫的全是快照，或新的第一頁裡沒有它。按讚、留言、私訊引用與靜音都以
  /// server 的新回應為準（規格 v2 第 4.1 節「快照不能做的事」）。畫的是記憶體裡的那一份（PR-10c）也一樣（#242 主審
  /// 第 1 輪 P1-2、P1-3）：共用的按讚、回報、靜音與私訊引用，換帳號那一瞬間會由新帳號送出（main 本來就有），先畫的那
  /// 一份不能按，就不會把它帶到還沒有正式讀取的內容上。
  bool actionsLocked(String key) => switch (snapshotPhase) {
        null => false,
        CircleFeedSnapshotPhase.updating ||
        CircleFeedSnapshotPhase.failed =>
          true,
        CircleFeedSnapshotPhase.newer => staleKeys.contains(key),
      };

  CircleFeedState copyWith({
    List<CirclePost>? items,
    String? Function()? nextCursor,
    bool? loadingMore,
    bool? loadMoreFailed,
    Set<String>? usedCursors,
    int? stalledLoads,
    int? Function()? refreshAfterMs,
    CircleFeedSnapshotPhase? Function()? snapshotPhase,
  }) {
    return CircleFeedState(
      owner: owner,
      items: items ?? this.items,
      nextCursor: nextCursor != null ? nextCursor() : this.nextCursor,
      trending: trending,
      features: features,
      loadingMore: loadingMore ?? this.loadingMore,
      loadMoreFailed: loadMoreFailed ?? this.loadMoreFailed,
      unavailable: unavailable,
      usedCursors: usedCursors ?? this.usedCursors,
      stalledLoads: stalledLoads ?? this.stalledLoads,
      refreshAfterMs:
          refreshAfterMs != null ? refreshAfterMs() : this.refreshAfterMs,
      snapshotPhase:
          snapshotPhase != null ? snapshotPhase() : this.snapshotPhase,
      snapshotFromMemory: snapshotFromMemory,
      staleKeys: staleKeys,
      newer: newer,
      cacheFence: cacheFence,
    );
  }
}

/// 畫著快照的首頁（[shown]）遇到新的第一頁（[fresh]），而且不整頁換的時候（過了 3 秒，或使用者滑了、點了；
/// 載入優化 PR-10b）：
///
/// - 兩邊都有的貼文，依貼文鍵原地換成新的（讚數、留言數、串預覽、配圖…），順序照畫面上的不動。
/// - 貼文一樣、只有內容變了：就這樣，不出「有新動態」（Bruce 2026-12-18 第 4 點）。游標、熱門與 features 用新的。
/// - 新的一頁有畫面上沒有的貼文，或畫面上有的它沒有：新貼文先不插進來；畫面上它沒有的先留著、按鈕停用
///   （[CircleFeedState.staleKeys]）；新的一頁存在 [CircleFeedState.newer]，點「有新動態」才換（第 1、3 點）。舊清單
///   往下翻照樣用舊的游標（v1.1 第 6.2 節第 6 點）。熱門與 features 照樣用新的（features 是 server 的新回應）。
///
/// 這次在 App 裡靜音的帳號與話題，畫面顯示時照樣拿掉（[circleVisibleFeedPosts]），不等點「有新動態」。
CircleFeedState circleMergeFirstPage(
  CircleFeedState shown,
  CircleFeedState fresh,
) {
  final freshByKey = {for (final post in fresh.items) post.key: post};
  final shownKeys = {for (final post in shown.items) post.key};
  final items = [
    for (final post in shown.items) freshByKey[post.key] ?? post,
  ];
  final stale = {
    for (final post in shown.items)
      if (!freshByKey.containsKey(post.key)) post.key,
  };
  final added = fresh.items.any((post) => !shownKeys.contains(post.key));
  if (stale.isEmpty && !added) {
    return fresh.copyWith(items: List.unmodifiable(items));
  }
  return CircleFeedState(
    owner: fresh.owner,
    items: List.unmodifiable(items),
    nextCursor: shown.nextCursor,
    trending: fresh.trending,
    features: fresh.features,
    usedCursors: shown.usedCursors,
    stalledLoads: shown.stalledLoads,
    snapshotPhase: CircleFeedSnapshotPhase.newer,
    staleKeys: Set.unmodifiable(stale),
    newer: fresh,
    // 畫面上還有先畫的那一份留下來的貼文：跟著它過期（[CircleFeedState.cacheExpired]）。
    cacheFence: shown.cacheFence,
  );
}

/// 生活圈有沒有開的短期記憶：server 回「沒有生活圈」之後，10 分鐘內再進動態頁直接走
/// 舊畫面，不必每次先多打一次請求。換帳號（含登出）時清空。只是省一次請求的捷徑，
/// 過期就重新問 server，所以旗標打開後最晚 10 分鐘就看得到新 feed。
class PracticeCircleAvailabilityMemo {
  static const Duration ttl = Duration(minutes: 10);

  DateTime? _unavailableAt;

  bool recentlyUnavailable(DateTime now) {
    final at = _unavailableAt;
    if (at == null) return false;
    final elapsed = now.difference(at);
    // 手機時鐘往回調時當作過期，重新問 server。
    return !elapsed.isNegative && elapsed < ttl;
  }

  void markUnavailable(DateTime now) => _unavailableAt = now;

  void markAvailable() => _unavailableAt = null;
}

final practiceCircleAvailabilityMemoProvider =
    Provider<PracticeCircleAvailabilityMemo>((ref) {
  // 只在登入者換人時重建（token 更新也會發同一個 id，不必清）。
  ref.watch(practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull));
  return PracticeCircleAvailabilityMemo();
});

class PracticeCircleFeedNotifier
    extends AutoDisposeFamilyAsyncNotifier<CircleFeedState, CircleFeedQuery> {
  /// 每次重新載入第一頁就加一：比它舊的「載入更多」回來時直接丟掉，不會接到新的
  /// 第一頁後面（下拉重整與載入更多同時進行、或換帳號時）。
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  /// 這個查詢這次進入的自動補查用掉了沒有（載入優化規格第 5 節：每次實際開啟最多一次）。第一次收到
  /// 帶著補查等待的正式回應就算用掉；之後重繪、下拉重整、補查回來還是空的，都不會再排。notifier
  /// 離開畫面就丟掉（autoDispose），所以下次進來是新的一次。
  bool _autoRefreshClaimed = false;

  /// 自動補查的純讀取正在跑。
  bool _autoRefreshing = false;

  /// 這次進入先畫了首頁的手機快照時，背景送出的那次正式開啟（PR-10b）。回來之前下拉重整就等它，不另外再送一次
  /// （同「第一次載入還沒回來就重整」，#141 主審 P2）。
  Future<void>? _snapshotOpen;

  /// 換掉快照的那 3 秒還開著（[kCircleSnapshotSwapWindow]）：還沒過，使用者也還沒滑、沒點（[userInteracted]）。
  bool _swapWindowOpen = false;
  Timer? _swapWindowTimer;

  /// 等那次正式開啟的期間使用者下拉重整了：要的是最新的，回來就整頁換，不出「有新動態」。
  bool _swapOnArrival = false;

  /// 畫著快照時的重整（更新失敗後點了重試，或下拉）還在路上：再重整一次就等它，不另外送（#238 主審，開開關之前要修
  /// 第 1 項）。不然兩次都送出去，先成功的那次被丟掉，後一次失敗又退回舊快照。
  Future<void>? _snapshotRefresh;

  /// 這個清單的正式開啟送出去、還沒回來的有幾次。備援先讀到第一頁時還不是 0，這時往下翻不指定區域（[loadMore]）。
  int _opensInFlight = 0;

  @override
  FutureOr<CircleFeedState> build(CircleFeedQuery arg) {
    _generation++;
    final generation = _generation;
    // 換帳號或離開畫面的那一刻就換世代（同串詳情，#217 主審第 1 輪）：Riverpod 在依賴一變、還沒重建
    // 之前就跑 onDispose。還在路上的請求回來時一定對不上，不會去讀已經丟掉的 provider，把它重建起來
    // 又送一次正式讀取。換掉快照的 3 秒也一起關掉。
    ref.onDispose(() {
      _generation++;
      _closeSwapWindow();
    });
    _snapshotOpen = null;
    _swapOnArrival = false;
    _snapshotRefresh = null;
    // 先送出正式開啟（裡面第一件事就是 watch 登入者，換帳號時才會重建），再看有沒有能先畫的：記憶體裡這個清單的
    // 第一頁（PR-10c，每個清單都有），沒有再看首頁的手機快照（PR-10b）。
    final load = _loadFirstPage(read: false, generation: generation);
    final cached = _memoryState() ?? _homeSnapshotState();
    if (cached == null) return _builds.track(load);
    // 先畫上去，正式開啟在背景跑（請求同 main，Bruce 2026-12-19 選定「照樣重讀」），回來再決定整頁換或原地更新。
    _openSwapWindow();
    _snapshotOpen = _settleSnapshotOpen(load, generation: generation);
    return cached;
  }

  /// 使用者在動態頁滑了或點了（PR-10b 的 3 秒規則）：之後新的第一頁回來就不原地整頁換，改成頂端「有新動態」。
  ///
  /// 只關掉那 3 秒，不讀 state：畫面在手指按下時呼叫，換了帳號、還沒重建的清單不會因此提前重建（#242 主審第 1 輪
  /// P1-1）。
  void userInteracted() => _closeSwapWindow();

  /// 點了「有新動態」（Bruce 2026-12-18）：整頁換成新的第一頁（連同它的游標）。換世代：舊清單還在路上的「載入更多」
  /// 回來就丟掉，不接到新的一頁後面（新舊的游標不混用）。回傳換了沒有：換了，畫面另外捲回最上面。
  ///
  /// 下拉重整還沒回來時不換（#238 主審，開開關之前要修第 1 項）：它回來就會整頁換成更新的一頁，這裡換世代會把它丟掉。
  /// 錯誤狀態留著的上一份、不是現在登入的帳號的，也不換（#242 主審第 1 輪 P1-1，同 [loadMore]）。
  bool showNewer() {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的）。
    final shown = state;
    if (shown.isLoading || shown.hasError) return false;
    final current = shown.valueOrNull;
    // 畫面上那一份過期了（登出又登入、清過練習室資料）：畫面不畫它，也不從它換（#242 主審第 1 輪開開關之前第 2 項）。
    if (current == null || current.cacheExpired) return false;
    final newer = current.newer;
    if (newer == null || !_ownedByLoggedIn(newer)) return false;
    _generation++;
    state = AsyncData(newer);
    return true;
  }

  /// 這一份是不是現在登入的帳號的（#242 主審第 1 輪 P1-1）：換帳號那一瞬間，留下來的可能還是上一個帳號的那一份。
  /// 先畫的那一份過期了（同一個帳號登出又登入、清過練習室資料）也不算（[CircleFeedState.cacheExpired]，#242 主審
  /// 第 1 輪開開關之前第 2 項）。
  bool _ownedByLoggedIn(CircleFeedState shown) =>
      shown.owner != null &&
      shown.owner == ref.read(practiceCollectionOwnerProvider).valueOrNull &&
      !shown.cacheExpired;

  void _openSwapWindow() {
    _swapWindowOpen = true;
    _swapWindowTimer?.cancel();
    _swapWindowTimer = Timer(
      ref.read(practiceCircleSnapshotSwapWindowProvider),
      _closeSwapWindow,
    );
  }

  void _closeSwapWindow() {
    _swapWindowOpen = false;
    _swapWindowTimer?.cancel();
    _swapWindowTimer = null;
  }

  /// 首頁的手機快照能不能先畫（PR-10b）。都要符合才畫：
  ///
  /// - 這是首頁（為你推薦、不篩話題），已經知道是誰登入（不等登入者）。
  /// - 練習室資料關卡放行，而且手機上的練習資料是這個帳號的（同聊天控制器；整理中、清不掉都不畫）。
  /// - 快照給這個帳號用、24 小時內、沒有清除還沒確認（[PracticeCircleFeedSnapshotStore.read]）。
  /// - 存的時候 server 開著回報與靜音（開開關之前第 1 點，Bruce 2026-12-18 選定）：關著時 server 不篩靜音，存到的
  ///   可能有使用者靜音過的內容。
  ///
  /// 畫的是快照時，按讚、私訊與「⋯」先停用，等新的第一頁（[CircleFeedState.actionsLocked]）。
  CircleFeedState? _homeSnapshotState() {
    if (arg != kCircleHomeFeedQuery) return null;
    final owner = _cachedOwner();
    if (owner == null) return null;
    final snapshot = ref
        .read(practiceCircleFeedSnapshotStoreProvider)
        .read(owner: owner, now: DateTime.now());
    if (snapshot == null || !snapshot.features.reports) return null;
    return CircleFeedState(
      owner: owner,
      items: snapshot.items,
      nextCursor: snapshot.nextCursor,
      trending: snapshot.trending,
      features: snapshot.features,
      snapshotPhase: CircleFeedSnapshotPhase.updating,
      // 記下畫的時候的關卡與資料（#242 主審第 1 輪開開關之前第 2 項）：之後登出又登入、清過資料就過期。
      cacheFence: _drawFence(),
    );
  }

  /// 先畫的那一份（首頁的手機快照）畫的時候，練習室資料關卡的狀態與練習室資料的世代（[CircleFeedState.cacheFence]，
  /// 同首頁讀取的 [_HomeSnapshotTicket]）。
  PracticeLocalDataFence _drawFence() {
    final gate = ref.read(practiceDataGateProvider);
    return PracticeLocalDataFence(
      currentEpoch: ref.read(practiceLocalDataEpochProvider),
      currentAccess: () => gate.access,
    );
  }

  /// 這個清單記在記憶體裡的第一頁能不能先畫（載入優化 PR-10c）。條件同首頁的手機快照（[_homeSnapshotState]），只是
  /// 每個清單都有（追蹤中、為你推薦、話題），只在這次開 App 的記憶體裡（[PracticeCircleFeedMemory.read]：這個帳號的、
  /// 24 小時內、練習室資料關卡與資料都沒換過）。記的時候 server 也要開著回報與靜音。
  ///
  /// 按讚、私訊與「⋯」跟手機快照一樣先停用，等新的第一頁（[CircleFeedState.actionsLocked]，#242 主審第 1 輪 P1-2、
  /// P1-3，Bruce 2026-12-20 改選）。
  CircleFeedState? _memoryState() {
    final owner = _cachedOwner();
    if (owner == null) return null;
    final entry = ref
        .read(practiceCircleFeedMemoryProvider)
        .read(arg, owner: owner, now: DateTime.now());
    if (entry == null || !entry.features.reports) return null;
    return CircleFeedState(
      owner: owner,
      items: entry.items,
      nextCursor: entry.nextCursor,
      trending: entry.trending,
      features: entry.features,
      snapshotPhase: CircleFeedSnapshotPhase.updating,
      snapshotFromMemory: true,
      // 記下時的關卡與資料（[PracticeCircleFeedMemoryEntry.fence]，讀的時候核對過）：之後登出又登入、清過資料就過期
      // （#242 主審第 1 輪開開關之前第 2 項）。
      cacheFence: entry.fence,
    );
  }

  /// 先畫的那一份（首頁的手機快照、記憶體裡的第一頁）要給誰看：已經知道是誰登入（不等登入者），練習室資料關卡放行，
  /// 而且手機上的練習資料是這個帳號的（同聊天控制器；整理中、清不掉都不畫）。不符合就回 null，不先畫。
  String? _cachedOwner() {
    final ownerValue = ref.read(practiceCollectionOwnerProvider);
    if (ownerValue.isLoading || ownerValue.hasError) return null;
    final owner = practiceOwnerId(ownerValue.valueOrNull);
    if (owner == null) return null;
    final access = ref.read(practiceDataGateProvider).access;
    if (!access.isReady ||
        (access.ownerId != null && access.ownerId != owner)) {
      return null;
    }
    return owner;
  }

  /// 先畫了快照之後，這次進入的正式開啟回來了（PR-10b）：
  ///
  /// - 失敗（逾時、連不上）：快照照樣留著，改成「更新失敗，點一下重試」（v1.1 第 6.2 節第 5 點）。等的期間那一份過期了
  ///   就改成一般的讀取錯誤（#255 主審第 1 輪開開關之前第 2 項）。
  /// - 3 秒內、使用者還沒滑也沒點，或等的期間下拉重整了：整頁換成新的（Eric 2026-12-17）。生活圈不可用、換了帳號、
  ///   server 說 `features.feedCache` 沒開（快照已經刪了），也整頁換。
  /// - 其他：依貼文鍵原地更新，跟畫面上的不一樣就出「有新動態」（[circleMergeFirstPage]）。
  Future<void> _settleSnapshotOpen(
    Future<CircleFeedState> load, {
    required int generation,
  }) async {
    CircleFeedState? fresh;
    AsyncError<CircleFeedState>? failure;
    try {
      fresh = await load;
    } catch (error, stackTrace) {
      failure = AsyncError(error, stackTrace);
    }
    if (generation != _generation) return;
    _snapshotOpen = null;
    final swap = _swapWindowOpen || _swapOnArrival;
    _closeSwapWindow();
    _swapOnArrival = false;
    final shown = state.valueOrNull;
    if (fresh == null) {
      if (shown == null || !shown.showingSnapshot) return;
      // 等的期間畫著的那一份過期了（清過練習室資料）：畫面不畫它，寫成「更新失敗」就只剩骨架、沒有錯誤提示也沒有重試
      // （#255 主審第 1 輪開開關之前第 2 項）。改成一般的讀取錯誤，同沒有先畫的時候；點重試走一般的重讀。
      state = shown.cacheExpired
          ? failure!
          : AsyncData(
              shown.copyWith(
                  snapshotPhase: () => CircleFeedSnapshotPhase.failed),
            );
      return;
    }
    // 畫著的那一份過期了（等的期間清過練習室資料；#242 主審第 1 輪開開關之前第 2 項）：也整頁換，不把它留下來的貼文
    // 併進新的一頁。
    if (swap ||
        shown == null ||
        !shown.showingSnapshot ||
        shown.cacheExpired ||
        fresh.unavailable ||
        fresh.owner != shown.owner ||
        !fresh.features.feedCache) {
      state = AsyncData(fresh);
      return;
    }
    state = AsyncData(circleMergeFirstPage(shown, fresh));
  }

  /// 下拉重整／錯誤重試。失敗時 state 轉 AsyncError，畫面顯示重試。
  ///
  /// 回來時世代對不上就丟掉（#138 主審第 1 輪 P1）：等的期間換了帳號（重建會加世代）
  /// 或又重整了一次，前一個帳號、前一次的結果都不能蓋掉現在的。
  ///
  /// 第一次載入還沒回來時不另外打一次，等它回來就好（#141 主審 P2）：Riverpod 不會因為
  /// 手動設定 state 就放棄 build 的 Future，它晚回來會蓋掉重整的結果。
  ///
  /// 畫著首頁的手機快照時（PR-10b）：這次進入的正式開啟還在路上就等它，回來直接整頁換；更新失敗之後的重試，快照
  /// 照樣留著（「更新中」），讀到了就整頁換，又失敗就回到「更新失敗」（v1.1 第 6.2 節第 5 點）。這次重試還沒回來時
  /// 再重整（例如點了重試又下拉），等同一次（[_snapshotRefresh]）。只有現在的狀態就是這一份、它是現在登入的帳號的、
  /// 也還沒過期，才這樣留著；錯誤或載入中留著的上一份走一般的重讀（#242 主審第 1 輪開開關之前第 3 項）。
  Future<void> refresh() async {
    // 先讀一次 state：同一個 frame 裡剛換帳號、還沒重建時，讀它會先跑完重建，下一行才
    // 判斷得到「第一次載入還沒回來」（畫面拿的是 build 時的 notifier.refresh，預審 P3）。
    final previous = state;
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final opening = _snapshotOpen;
    if (opening != null) {
      _swapOnArrival = true;
      return opening;
    }
    final retrying = _snapshotRefresh;
    if (retrying != null) return retrying;
    final generation = ++_generation;
    final shown = previous.valueOrNull;
    // 錯誤狀態、載入中留著的上一份，或不是現在登入的帳號的、過期的（同一個帳號登出又登入、清過練習室資料）：走一般的
    // 重讀，失敗就照樣出錯誤提示與重試。不然 A 畫著先畫的那一份時換成 B、B 第一次讀取失敗再點重試，會把 A 的那一份
    // 寫回「更新失敗」，畫面濾掉 A 之後錯誤提示與重試都不見、只剩骨架（#242 主審第 1 輪開開關之前第 3 項）。
    if (shown != null &&
        shown.showingSnapshot &&
        !previous.isLoading &&
        !previous.hasError &&
        _ownedByLoggedIn(shown)) {
      return _snapshotRefresh = _refreshSnapshot(shown, generation: generation);
    }
    state = const AsyncLoading<CircleFeedState>().copyWithPrevious(previous);
    final next = await AsyncValue.guard(
      () => _loadFirstPage(read: true, generation: generation),
    );
    if (generation != _generation) return;
    state = next;
  }

  /// 畫著快照時的重整（[refresh]）：快照照樣留著、改成「更新中」；讀到了就整頁換，又失敗就回到「更新失敗」（等的期間
  /// 那一份過期了就是一般的讀取錯誤，同 [_settleSnapshotOpen]）。世代對不上（重建、離開畫面）就丟掉，[_snapshotRefresh]
  /// 由重建清掉。
  Future<void> _refreshSnapshot(
    CircleFeedState shown, {
    required int generation,
  }) async {
    state = AsyncData(
      shown.copyWith(snapshotPhase: () => CircleFeedSnapshotPhase.updating),
    );
    try {
      final next = await _loadFirstPage(read: true, generation: generation);
      if (generation != _generation) return;
      _snapshotRefresh = null;
      state = AsyncData(next);
    } catch (error, stackTrace) {
      if (generation != _generation) return;
      _snapshotRefresh = null;
      // 重試的期間畫著的那一份過期了：畫面不畫它，寫回「更新失敗」就只剩骨架（#255 主審第 1 輪開開關之前第 2 項）。
      state = shown.cacheExpired
          ? AsyncError(error, stackTrace)
          : AsyncData(
              shown.copyWith(
                  snapshotPhase: () => CircleFeedSnapshotPhase.failed),
            );
    }
  }

  /// 自動補查（載入優化規格第 5 節、C04）：照 [CircleFeedState.refreshAfterMs] 對同一個首頁純讀一次，
  /// server 不排任何生成。只在內容還是 [owner] 的、沒有別的讀取在跑時才讀；等的期間重整或換了帳號，
  /// 回來的結果就丟掉（世代對不上）。
  ///
  /// 讀到了就換成新的首頁。server 不支援純讀取、或讀不到時，內容照舊，只是不再等（畫面回到原本的
  /// 空畫面，可以自己下拉重整）。不記「生活圈不可用」、不退回舊畫面，也不改打會排生成的正式開啟
  /// （規格 4.1）。
  Future<void> autoRefresh({required String? owner}) async {
    final current = state.valueOrNull;
    if (_autoRefreshing ||
        _builds.pending ||
        state.isLoading ||
        state.hasError ||
        current == null ||
        current.owner != owner ||
        current.unavailable ||
        current.loadingMore ||
        current.refreshAfterMs == null) {
      return;
    }
    _autoRefreshing = true;
    final generation = _generation;
    // ref 一律在 await 之前讀（同 loadMore）。
    final api = ref.read(practiceChatApiServiceProvider);
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    final activity = ref.read(practiceCircleActivityUnreadProvider.notifier);
    final activityTicket = activity.beginRead();
    final snapshot = _homeSnapshotTicket(practiceOwnerId(current.owner));
    final remembered = _memoryTicket(practiceOwnerId(current.owner));
    try {
      final result = await api
          .readPracticeCircleFeed(tab: arg.tab, topic: arg.topic)
          .timeout(kPracticeCircleFeedRequestTimeout);
      switch (result) {
        case CirclePureReadOk(value: final page):
          // 首頁的手機快照（PR-10a）與記憶體裡的第一頁（PR-10c）：補查讀到的也存（同正式開啟）。
          snapshot?.settle(page, current: generation == _generation);
          remembered?.settle(page, current: generation == _generation);
          // 讀到的按讚與鈴鐺照樣交出去（同第一頁）；世代對不上時按讚照樣校正（同載入更多）。
          final next = _firstPageState(
            page,
            owner: current.owner,
            likes: likes,
            activity: activity,
            activityTicket: activityTicket,
            claimRefresh: false,
          );
          if (generation != _generation) return;
          state = AsyncData(next);
        case CirclePureReadUnsupported():
          // 首頁的手機快照：跟正式開啟讀到「生活圈不可用」一樣刪掉（#233 主審第 1 輪，不擋的第 4 點）。記憶體裡的
          // 也整份清掉（PR-10c）。
          snapshot?.unavailable();
          remembered?.unavailable();
          if (generation != _generation) return;
          _stopAutoRefresh();
      }
    } catch (_) {
      if (generation != _generation) return;
      _stopAutoRefresh();
    } finally {
      _autoRefreshing = false;
    }
  }

  /// 不補查了（切走分頁、App 進背景、頁面被蓋住、下拉重整）：拿掉「正在確認」，這次進入也不再排。
  void cancelAutoRefresh() {
    _autoRefreshClaimed = true;
    _stopAutoRefresh();
  }

  /// 拿掉補查的等待。正在載入或錯誤的狀態不動（那時畫面看的是載入與錯誤）。
  void _stopAutoRefresh() {
    final current = state;
    if (current is! AsyncData<CircleFeedState>) return;
    if (current.value.refreshAfterMs == null) return;
    state = AsyncData(current.value.copyWith(refreshAfterMs: () => null));
  }

  /// 捲到底時載入下一頁。沒有下一頁、正在載入、或第一頁還沒好時什麼都不做。畫的全是首頁的手機快照、還沒讀到新的
  /// 時也不翻（PR-10b，v1.1 第 6.2 節第 6 點）。
  ///
  /// [manual]＝使用者點了「繼續載入」：自動載入暫停時只有它會再讀一頁。
  ///
  /// 錯誤狀態留著的上一份、不是現在登入的帳號的，都不翻（#242 主審第 1 輪 P1-1）：換帳號之後新帳號的第一頁失敗時，
  /// Riverpod 的錯誤狀態留著上一個帳號的那一份，拿它的游標就會用新帳號替上一個帳號翻頁。畫面在錯誤狀態只放錯誤畫面
  /// 與重試，本來就沒有翻頁的按鈕。
  ///
  /// 第一頁是備援先讀到的、正式開啟還卡在路上時，這一頁跟備援一樣不指定區域：送出 8 秒路由才會退回，照平常送就會
  /// 跟著卡在同一區，等滿 16 秒才出現重試（#262 主審第 1 輪 P2）。
  ///
  /// 這一頁太慢或失敗時也有備援（同第一頁，[circleReadWithBackup]）：同一頁另外純讀一次，先讀到的先用。送哪一區都可能剛好
  /// 不行（#262 主審第 2 輪、#265 主審第 1 輪），所以備援走另一條路：正式那一次照平常由路由決定，備援就不指定區域；正式那
  /// 一次不指定，備援就照平常。正式的翻頁一頁還是只送一次，兩個都讀不到才出現重試（[kCircleLoadMoreFailureWait]）。
  Future<void> loadMore({bool manual = false}) async {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的）。
    final shown = state;
    final current = shown.valueOrNull;
    if (shown.isLoading ||
        shown.hasError ||
        current == null ||
        !_ownedByLoggedIn(current) ||
        current.unavailable ||
        current.showingSnapshot ||
        current.loadingMore ||
        !current.hasMore ||
        (current.autoLoadPaused && !manual)) {
      return;
    }
    final cursor = current.nextCursor!;
    final generation = _generation;
    // ref 一律在 await 之前讀：等網路的期間換了帳號，Riverpod 不准再用 ref。
    final api = ref.read(practiceChatApiServiceProvider);
    final memo = ref.read(practiceCircleAvailabilityMemoProvider);
    final feedMemory = ref.read(practiceCircleFeedMemoryProvider);
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    final activity = ref.read(practiceCircleActivityUnreadProvider.notifier);
    final backupTiming = ref.read(practiceCircleBackupReadTimingProvider);
    // 翻到的這一頁說 `features.feedCache` 不是開的（#242 主審第 1 輪開開關之前第 1 項），或生活圈不可用（`400
    // invalid_mode`、`features.circle` 不是 true 都是 null，#255 主審第 1 輪開開關之前第 1 項）：記憶體裡各清單的第一頁
    // 整份清掉，同第一頁。刪除一定安全，世代對不上（等的期間重整、換了帳號）也清：不然翻頁還沒回來就下拉重整、重整記下
    // 的那一頁會留著，再進來照樣先畫。換了帳號時這是上一個帳號那一份，早就換掉了。正式與備援各看各的，沒用到、晚回來的那
    // 一份說了也清。首頁的手機快照照舊只看第一頁。
    void dropMemoryIfOff(CircleFeedPage? page) {
      if (page == null || !page.features.feedCache) feedMemory.clear();
    }

    // 送出前一刻拿鈴鐺的號碼：回來說生活圈關了時照送出的先後記下留言沒開（同第一頁）。
    final openTicket = activity.beginRead();
    final pinRegion = _opensInFlight == 0;
    state = AsyncData(current.copyWith(loadingMore: true, loadMoreFailed: false));
    try {
      final (:page, ticket: activityTicket) =
          await circleReadWithBackup<_FeedPageRead>(
        open: () async {
          final page = await api.fetchPracticeCircleFeed(
            tab: arg.tab,
            cursor: cursor,
            topic: arg.topic,
            pinRegion: pinRegion,
          );
          dropMemoryIfOff(page);
          return (page: page, ticket: openTicket);
        },
        backup: () async {
          final ticket = activity.beginRead();
          final read = await api.readPracticeCircleFeed(
            tab: arg.tab,
            cursor: cursor,
            topic: arg.topic,
            pinRegion: !pinRegion,
          );
          switch (read) {
            case CirclePureReadOk(value: final page):
              dropMemoryIfOff(page);
              return (page: page, ticket: ticket);
            case CirclePureReadUnsupported():
              // 照樣等正式那一次；記憶體同第一頁的備援，一起清掉。
              dropMemoryIfOff(null);
              return null;
          }
        },
        mayReadAgain: (error) => error is! PracticeCircleFeedRejectedException,
        stillWanted: () => generation == _generation,
        timeout: kPracticeCircleFeedRequestTimeout,
        failureWait: kCircleLoadMoreFailureWait,
        timing: backupTiming,
      );
      if (page != null) {
        likes.syncFromRead(
          owner: current.owner,
          reads: circleLikeReads(posts: page.items),
        );
      }
      if (generation != _generation) return;
      if (page == null) {
        // server 中途把生活圈關了（殺開關）：照實退回舊畫面，不繼續顯示生活圈。生活圈關著也算留言、
        // 回報與靜音都沒開：活動頁、「已靜音」頁不讀（同第一頁，#162 修正的預審 P3、PR-8d）。私訊
        // 引用也算沒開（PR-9c）。記憶體裡各清單的第一頁上面已經整份清掉（PR-10c，同第一頁讀到生活圈不可用）。
        memo.markUnavailable(DateTime.now());
        state = AsyncData(CircleFeedState.unavailable(owner: current.owner));
        activity.observe(
          owner: current.owner,
          unread: null,
          replies: false,
          reports: false,
          dmQuote: false,
          ticket: activityTicket,
        );
        return;
      }
      // 私訊引用開著沒有，以最新送出的那次讀取為準：翻到的這一頁也記進共用的那一份，動態、串詳情與
      // 個人頁的 ✈︎、聊天都看它（#173 主審第 1 輪 P2）。這一份的 features 照舊是第一頁的。
      activity.observe(
        owner: current.owner,
        unread: null,
        replies: null,
        dmQuote: page.features.dmQuote,
        ticket: activityTicket,
      );
      final latest = state.valueOrNull ?? current;
      final seen = {for (final post in latest.items) post.key};
      final added = page.items.where((post) => seen.add(post.key)).toList();
      final paging = circleAdvancePaging(
        cursor: cursor,
        next: page.nextCursor,
        usedCursors: latest.usedCursors,
        stalledLoads: latest.stalledLoads,
        added: added.length,
      );
      state = AsyncData(latest.copyWith(
        items: List.unmodifiable([...latest.items, ...added]),
        nextCursor: () => paging.nextCursor,
        loadingMore: false,
        loadMoreFailed: false,
        usedCursors: paging.usedCursors,
        stalledLoads: paging.stalledLoads,
      ));
    } catch (_) {
      if (generation != _generation) return;
      final latest = state.valueOrNull ?? current;
      state = AsyncData(latest.copyWith(
        loadingMore: false,
        loadMoreFailed: true,
      ));
    }
  }

  /// build 與 refresh 的唯一取資料路徑，兩邊都吃到 timeout（同
  /// [PracticeMomentsNotifier] 的教訓）。[read] 區分 watch／read：build 要 watch
  /// owner 才能在換帳號時重建。
  ///
  /// 正式開啟太慢或失敗時，另外送一次備援讀取，用先拿到的那一頁（[circleReadWithBackup]）。
  ///
  /// watch 用 `selectAsync`，只在登入者換人（含登出）時重建：Supabase 每次更新 token
  /// 都會再送一次同一個 id，直接 watch `.future` 會讓每個分頁都打回第一頁、丟掉
  /// 已經載到的後面幾頁（預審 P2）。
  ///
  /// [generation] 是這次載入的世代：回來時對不上（換帳號、離開畫面、又重整了一次），首頁的手機快照就不寫。
  Future<CircleFeedState> _loadFirstPage({
    required bool read,
    required int generation,
  }) async {
    final owner = read
        ? await ref.read(practiceCollectionOwnerProvider.future)
        : await ref.watch(
            practiceCollectionOwnerProvider.selectAsync((id) => id),
          );
    // 未登入不抓、也不沿用上一個帳號的 feed。空白的 id 也當成未登入，畫面才對得上。
    if (practiceOwnerId(owner) == null) return const CircleFeedState();
    // ref 一律在等網路之前讀（同 loadMore）。
    final api = ref.read(practiceChatApiServiceProvider);
    final memo = ref.read(practiceCircleAvailabilityMemoProvider);
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    final activity = ref.read(practiceCircleActivityUnreadProvider.notifier);
    final backupTiming = ref.read(practiceCircleBackupReadTimingProvider);
    // 送出前一刻拿鈴鐺的號碼：等的期間活動頁送出過標已讀，或比它晚送出的讀取先回來了，這一頁
    // 的未讀數與留言開關就不收（PR-8c）。
    final activityTicket = activity.beginRead();
    // 首頁的手機快照（PR-10a）與記憶體裡的第一頁（PR-10c）：送出前記下關卡、練習室資料的世代，以及快照、記憶體
    // 各清過幾次。
    final snapshot = _homeSnapshotTicket(practiceOwnerId(owner));
    final remembered = _memoryTicket(practiceOwnerId(owner));
    final first = await circleReadWithBackup<_FeedPageRead>(
      open: () async {
        _opensInFlight++;
        try {
          return (
            page: await api.fetchPracticeCircleFeed(
              tab: arg.tab,
              topic: arg.topic,
            ),
            ticket: activityTicket,
          );
        } finally {
          _opensInFlight--;
        }
      },
      backup: () async {
        final ticket = activity.beginRead();
        final result = await api.readPracticeCircleFeed(
          tab: arg.tab,
          topic: arg.topic,
          pinRegion: false,
        );
        switch (result) {
          case CirclePureReadOk(value: final page):
            // 空的一頁不用：不能拿空清單蓋掉正式開啟的錯誤（規格 v1.1 第 4.1 節），有沒有在補內容也只有正式開啟會說。
            if (page.items.isEmpty && page.nextCursor == null) return null;
            return (page: page, ticket: ticket);
          case CirclePureReadUnsupported():
            // 跟自動補查讀到「不支援」一樣（[autoRefresh]）：手機快照與記憶體裡的都清掉。
            snapshot?.unavailable();
            remembered?.unavailable();
            return null;
        }
      },
      mayReadAgain: (error) => error is! PracticeCircleFeedRejectedException,
      stillWanted: () => generation == _generation,
      timeout: kPracticeCircleFeedRequestTimeout,
      timing: backupTiming,
    );
    final page = first.page;
    if (page == null) {
      snapshot?.unavailable();
      remembered?.unavailable();
      memo.markUnavailable(DateTime.now());
      // 生活圈關著也算留言、回報與靜音都沒開：活動頁、「已靜音」頁不讀（#162 主審 P1、PR-8d）。
      // 私訊引用也算沒開（PR-9c）。
      activity.observe(
        owner: owner,
        unread: null,
        replies: false,
        reports: false,
        dmQuote: false,
        ticket: first.ticket,
      );
      return CircleFeedState.unavailable(owner: owner);
    }
    // 晚回來的（離開再進來、又重整了一次）不改紀錄：比它新的那一次可能剛記下不可用（#262 主審第 1 輪）。
    if (generation == _generation) memo.markAvailable();
    snapshot?.settle(page, current: generation == _generation);
    remembered?.settle(page, current: generation == _generation);
    return _firstPageState(
      page,
      owner: owner,
      likes: likes,
      activity: activity,
      activityTicket: first.ticket,
      claimRefresh: true,
    );
  }

  /// 這次讀取要不要碰首頁的手機快照：只有首頁（[kCircleHomeFeedQuery]）、登入了才要。ref 在送出之前讀。
  _HomeSnapshotTicket? _homeSnapshotTicket(String? owner) {
    if (arg != kCircleHomeFeedQuery || owner == null) return null;
    final gate = ref.read(practiceDataGateProvider);
    return _HomeSnapshotTicket(
      owner: owner,
      store: ref.read(practiceCircleFeedSnapshotStoreProvider),
      fence: PracticeLocalDataFence(
        currentEpoch: ref.read(practiceLocalDataEpochProvider),
        currentAccess: () => gate.access,
      ),
    );
  }

  /// 這次讀取要不要記進記憶體（PR-10c）：每個清單都要，登入了才要。ref 在送出之前讀。
  _FeedMemoryTicket? _memoryTicket(String? owner) {
    if (owner == null) return null;
    final gate = ref.read(practiceDataGateProvider);
    return _FeedMemoryTicket(
      owner: owner,
      query: arg,
      memory: ref.read(practiceCircleFeedMemoryProvider),
      fence: PracticeLocalDataFence(
        currentEpoch: ref.read(practiceLocalDataEpochProvider),
        currentAccess: () => gate.access,
      ),
    );
  }

  /// 讀到的第一頁（正式開啟或自動補查）→ 狀態，順便把按讚與鈴鐺交出去。[claimRefresh]：正式開啟才收
  /// server 的補查等待（[_claimAutoRefresh]）；自動補查讀到的不再帶。
  CircleFeedState _firstPageState(
    CircleFeedPage page, {
    required String? owner,
    required PracticeCircleLikesNotifier likes,
    required PracticeCircleActivityUnreadNotifier activity,
    required int activityTicket,
    required bool claimRefresh,
  }) {
    likes.syncFromRead(owner: owner, reads: circleLikeReads(posts: page.items));
    // 未讀數給鈴鐺；留言開著沒有給活動頁、回報與靜音開著沒有給「已靜音」頁（知道開著才讀，#162 主審
    // P1、PR-8d）；私訊引用開著沒有給個人頁的 ✈︎（個人頁的回應沒有 features，PR-9c）。
    activity.observe(
      owner: owner,
      unread: page.activityUnread,
      replies: page.features.replies,
      reports: page.features.reports,
      dmQuote: page.features.dmQuote,
      ticket: activityTicket,
    );
    return CircleFeedState(
      owner: owner,
      items: page.items,
      nextCursor: page.nextCursor,
      trending: page.trending,
      features: page.features,
      refreshAfterMs: claimRefresh ? _claimAutoRefresh(page) : null,
    );
  }

  /// 收下 server 的補查等待（第 5 節、C04）：只在這一頁確實沒有內容、也沒有下一頁（有游標時照舊先
  /// 翻頁），而且這次進入還沒用過時。收下就算用掉。
  int? _claimAutoRefresh(CircleFeedPage page) {
    final waitMs = page.refreshAfterMs;
    if (waitMs == null ||
        _autoRefreshClaimed ||
        page.items.isNotEmpty ||
        page.nextCursor != null) {
      return null;
    }
    _autoRefreshClaimed = true;
    return waitMs;
  }
}

/// **autoDispose**：同 [practiceMomentsProvider]，離開畫面就丟掉狀態，下次進來重抓。
/// family 的鍵是 record，分頁與話題各自一份狀態；切回看過的分頁時，只要畫面還在
/// 就沿用那一份（畫面會讓兩個分頁都保持監聽）。
final practiceCircleFeedProvider = AsyncNotifierProvider.autoDispose
    .family<PracticeCircleFeedNotifier, CircleFeedState, CircleFeedQuery>(
  PracticeCircleFeedNotifier.new,
);

/// 私訊按鈕用的圖鑑（規格 14.4 雙重保險）：只用載好、而且確定是目前帳號的圖鑑。
///
/// 圖鑑換帳號重抓中、或讀取失敗時，Riverpod 會留著前一個帳號的值；那時一律當成空的，
/// 按鈕先不顯示（#138 主審第 1 輪 P1）。比共用的 [practiceUnlockedProfileIdsProvider] 更嚴：
/// 同一個帳號重新讀取中、或讀不到時留著的上一份，這裡也不用。
final practiceCircleDmProfileIdsProvider =
    Provider.autoDispose<Set<String>>((ref) {
  final collection = ref.watch(practiceCurrentCollectionProvider);
  if (collection.isLoading || collection.hasError) return const <String>{};
  return collection.valueOrNull?.profileIds ?? const <String>{};
});

// ── 串詳情（規格 14.1、14.3）─────────────────────────────────────────────────

/// 一串的詳情畫面的內容。跟 feed 一樣帶著是哪個帳號載的，畫面只顯示目前帳號的。
class CircleThreadView {
  const CircleThreadView({
    this.owner,
    this.detail,
    this.unavailable = false,
    this.notFound = false,
    this.refreshAfterMs,
  });

  /// 這份內容是哪個帳號載的；null＝未登入。
  final String? owner;
  final CircleThreadDetail? detail;

  /// server 沒有生活圈（舊 server、旗標關、或中途關掉）。
  final bool unavailable;

  /// 這則貼文看不到了（server 回 404）。
  final bool notFound;

  /// 自動補查（「她們的動態」載入優化規格第 5 節）：這一串還在等第一波留言、server 也把補串排進了
  /// 背景時，過多久對這一篇純讀一次（毫秒）。這次進入只會有一次。
  final int? refreshAfterMs;

  /// 同一份內容，不再等補查。
  CircleThreadView withoutRefresh() => CircleThreadView(
        owner: owner,
        detail: detail,
        unavailable: unavailable,
        notFound: notFound,
      );
}

class PracticeCircleThreadNotifier
    extends AutoDisposeFamilyAsyncNotifier<CircleThreadView, String> {
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  /// 這次進入裡，正式開啟成功、而且 server 確認了新版讀取的是哪個帳號（載入優化規格 3.2、4.1、B09）：
  /// 同一個帳號之後錯誤畫面的重試只純讀，不再把補串排進背景。要同一次登入確認過才算：重建（換帳號、
  /// 登出再登入）時清掉，只收還算數的那一次請求的回應（#217 主審第 1 輪）；那一次的正式開啟收到舊版
  /// 回應、或純讀取 server 不支援時也清掉。
  String? _readVersionOwner;

  /// 這次進入的自動補查用掉了沒有（同 feed 的 [PracticeCircleFeedNotifier]）。
  bool _autoRefreshClaimed = false;

  /// 自動補查的純讀取正在跑。
  bool _autoRefreshing = false;

  @override
  Future<CircleThreadView> build(String arg) {
    _generation++;
    // 換帳號（含登出再登入）或離開畫面的那一刻就換世代：Riverpod 在依賴一變、還沒重建之前就跑
    // onDispose。還在路上的請求回來時一定對不上，不會再替現在的帳號送請求，也不會去讀已經丟掉的
    // provider（#217 主審第 1 輪 P1）。
    ref.onDispose(() => _generation++);
    // 第一次開啟、換帳號、登出再登入都從頭確認版本：等這一次的正式開啟再說。
    _readVersionOwner = null;
    return _builds.track(_load(read: false));
  }

  /// 下拉重整／錯誤重試；回來時世代對不上就丟掉（同 feed）。第一次載入還沒回來時等它
  /// 就好，不另外打一次（#141 主審 P2）。
  Future<void> refresh() async {
    // 先讀一次 state：同一個 frame 裡剛換帳號、還沒重建時，讀它會先跑完重建，下一行才
    // 判斷得到「第一次載入還沒回來」（畫面拿的是 build 時的 notifier.refresh，預審 P3）。
    final previous = state;
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final generation = ++_generation;
    state = const AsyncLoading<CircleThreadView>().copyWithPrevious(previous);
    final next = await AsyncValue.guard(() => _load(read: true));
    if (generation != _generation) return;
    state = next;
  }

  /// 錯誤畫面的「再試一次」（載入優化規格 3.2、B09）。這次登入裡這個帳號的正式開啟還沒成功過（或成功
  /// 的是舊版回應）就送正式開啟，跟 [refresh] 一樣，這次進入才會把該補的留言排進背景；成功過才只純讀，
  /// 不再排一次。純讀取 server 不支援時，這一次改送正式開啟：是使用者自己按的，跟舊版的重試一樣。
  ///
  /// 每等完一次網路，要再送下一個請求之前都先看這次重試還算不算數（#217 主審第 1 輪 P1）：等的期間換了
  /// 帳號、登出再登入、又重整或又重試了，那些都各自送了自己的請求，這一次的結果也會丟掉，不再替現在的
  /// 帳號多送一次正式開啟。
  Future<void> retry() async {
    final previous = state;
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final confirmedFor = _readVersionOwner;
    if (confirmedFor == null) return refresh();
    final generation = ++_generation;
    state = const AsyncLoading<CircleThreadView>().copyWithPrevious(previous);
    final next = await AsyncValue.guard(() async {
      final owner = practiceOwnerId(
        await ref.read(practiceCollectionOwnerProvider.future),
      );
      // 不算數了：回什麼都會丟掉（下面同）。
      if (generation != _generation) return const CircleThreadView();
      if (owner == null) return const CircleThreadView();
      // 換了帳號：這個帳號還沒確認過新版讀取，照正式開啟。
      if (owner != confirmedFor) return _load(read: true);
      try {
        final read = await _readPure(owner, generation: generation);
        if (read != null) return read;
      } on PracticeCircleNotFoundException {
        return CircleThreadView(owner: owner, notFound: true);
      }
      if (generation != _generation) return const CircleThreadView();
      return _load(read: true);
    });
    if (generation != _generation) return;
    state = next;
  }

  /// 自動補查（載入優化規格第 5 節）：照 [CircleThreadView.refreshAfterMs] 對這一篇純讀一次，server
  /// 不補串、也不補個人 AI 回覆。只在內容還是 [owner] 的、沒有別的讀取在跑時才讀；等的期間重整或換了
  /// 帳號，回來的結果就丟掉。
  ///
  /// 讀到了就換成新的內容。server 不支援、讀不到，或說這一篇看不到了時，內容照舊：剛送出的留言與回覆
  /// 框的字都不動，只是不再等（自動的讀取不把畫面上的東西拿走；看不到了等使用者自己重整再說）。
  Future<void> autoRefresh({required String? owner}) async {
    final current = state.valueOrNull;
    if (_autoRefreshing ||
        _builds.pending ||
        state.isLoading ||
        state.hasError ||
        owner == null ||
        current == null ||
        current.owner != owner ||
        current.detail == null ||
        current.refreshAfterMs == null) {
      return;
    }
    _autoRefreshing = true;
    final generation = _generation;
    try {
      final next = await _readPure(owner, generation: generation);
      if (generation != _generation) return;
      if (next == null) {
        _stopAutoRefresh();
      } else {
        state = AsyncData(next);
      }
    } catch (_) {
      if (generation != _generation) return;
      _stopAutoRefresh();
    } finally {
      _autoRefreshing = false;
    }
  }

  /// 不補查了（App 進背景、頁面被蓋住、下拉重整）：這次進入也不再排。
  void cancelAutoRefresh() {
    _autoRefreshClaimed = true;
    _stopAutoRefresh();
  }

  /// 拿掉補查的等待。正在載入或錯誤的狀態不動。
  void _stopAutoRefresh() {
    final current = state;
    if (current is! AsyncData<CircleThreadView>) return;
    if (current.value.refreshAfterMs == null) return;
    state = AsyncData(current.value.withoutRefresh());
  }

  Future<CircleThreadView> _load({required bool read}) async {
    // 這一次請求的世代：build、重整與重試都先換好世代才叫這裡。
    final generation = _generation;
    final rawOwner = read
        ? await ref.read(practiceCollectionOwnerProvider.future)
        : await ref.watch(
            practiceCollectionOwnerProvider.selectAsync((id) => id),
          );
    final owner = practiceOwnerId(rawOwner);
    if (owner == null) return const CircleThreadView();
    final api = ref.read(practiceChatApiServiceProvider);
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    final replies = ref.read(practiceCircleRepliesProvider.notifier);
    final activity = ref.read(practiceCircleActivityUnreadProvider.notifier);
    // 送出前一刻拿號碼（同動態）：回來時照送出的先後記下私訊引用開著沒有。
    final activityTicket = activity.beginRead();
    try {
      final detail = await api
          .fetchPracticeCircleThread(arg)
          .timeout(kPracticeCircleFeedRequestTimeout);
      // 串詳情也是收到的讀取：私訊引用開著沒有記進共用的那一份，生活圈關著算沒開；這一頁的 ✈︎ 也看
      // 那一份（#173 主審第 1 輪 P2）。
      activity.observe(
        owner: owner,
        unread: null,
        replies: null,
        dmQuote: detail?.features.dmQuote ?? false,
        ticket: activityTicket,
      );
      if (detail == null) {
        return CircleThreadView(owner: owner, unavailable: true);
      }
      // 正式開啟成功：之後的重試看 server 有沒有確認新版讀取（舊版回應就一直用正式開啟）。只收還算數的
      // 這一次：等的期間換了帳號、登出再登入或又重整了，現在的確認輪不到它來改（#217 主審第 1 輪）。
      if (generation == _generation) {
        _readVersionOwner =
            detail.readVersion == kCircleReadVersion ? owner : null;
      }
      return _accept(
        detail,
        owner: owner,
        likes: likes,
        replies: replies,
        claimRefresh: true,
      );
    } on PracticeCircleNotFoundException {
      return CircleThreadView(owner: owner, notFound: true);
    }
  }

  /// 純讀取這一篇（自動補查，以及正式開啟成功之後的重試）。server 不支援時回 null，並清掉版本確認：
  /// 之後的重試回到正式開啟（規格 4.1）。只在 [generation] 這一次還算數時清（同 [_load]）。看不到了丟
  /// [PracticeCircleNotFoundException]（重試照實說看不到，自動補查只是不再等）；其他失敗丟例外。
  Future<CircleThreadView?> _readPure(
    String owner, {
    required int generation,
  }) async {
    // ref 一律在 await 之前讀（同 [_load]）。
    final api = ref.read(practiceChatApiServiceProvider);
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    final replies = ref.read(practiceCircleRepliesProvider.notifier);
    final activity = ref.read(practiceCircleActivityUnreadProvider.notifier);
    final activityTicket = activity.beginRead();
    final result = await api
        .readPracticeCircleThread(arg)
        .timeout(kPracticeCircleFeedRequestTimeout);
    switch (result) {
      case CirclePureReadUnsupported():
        if (generation == _generation) _readVersionOwner = null;
        return null;
      case CirclePureReadOk(value: final detail):
        activity.observe(
          owner: owner,
          unread: null,
          replies: null,
          dmQuote: detail.features.dmQuote,
          ticket: activityTicket,
        );
        return _accept(
          detail,
          owner: owner,
          likes: likes,
          replies: replies,
          claimRefresh: false,
        );
    }
  }

  /// 讀到的詳情（正式開啟或純讀取）→ 畫面的內容，順便把按讚與額度交出去。[claimRefresh]：正式開啟才
  /// 收 server 的補查等待（[_claimAutoRefresh]）。
  CircleThreadView _accept(
    CircleThreadDetail detail, {
    required String owner,
    required PracticeCircleLikesNotifier likes,
    required PracticeCircleRepliesNotifier replies,
    required bool claimRefresh,
  }) {
    likes.syncFromRead(
      owner: owner,
      reads: circleLikeReads(
        posts: [detail.post],
        comments: detail.comments,
        branch: detail.myBranch,
      ),
    );
    // 今天的留言額度交給回覆框（PR-8b）；沒有這個鍵就不動原本知道的。分支裡你的回覆一起
    // 交過去：已經寫進 server 的，手機上的紀錄改成送出了（預審 P3）。
    replies.observeQuota(
      owner: owner,
      quota: detail.quota,
      branchKeys: [
        for (final node in detail.myBranch)
          if (node.mine) node.key,
      ],
    );
    return CircleThreadView(
      owner: owner,
      detail: detail,
      refreshAfterMs: claimRefresh ? _claimAutoRefresh(detail) : null,
    );
  }

  /// 收下 server 的補查等待：只在這一串還在等第一波留言（`pending`），而且這次進入還沒用過時。收下
  /// 就算用掉。
  int? _claimAutoRefresh(CircleThreadDetail detail) {
    final waitMs = detail.refreshAfterMs;
    if (waitMs == null ||
        _autoRefreshClaimed ||
        detail.post.threadStatus != CircleThreadStatus.pending) {
      return null;
    }
    _autoRefreshClaimed = true;
    return waitMs;
  }
}

/// autoDispose：離開串詳情就丟掉，下次進來重抓（留言會隨時間長出來）。鍵是貼文鍵。
final practiceCircleThreadProvider = AsyncNotifierProvider.autoDispose
    .family<PracticeCircleThreadNotifier, CircleThreadView, String>(
  PracticeCircleThreadNotifier.new,
);

// ── 個人頁（規格 14.1、14.3）─────────────────────────────────────────────────

/// 一個個人頁的查詢：作者＋分頁（貼文／回覆）。
typedef CircleProfileQuery = ({String authorId, CircleProfileTab tab});

/// 個人頁一個分頁目前載到的內容。
class CircleProfileState {
  const CircleProfileState({
    this.owner,
    this.card,
    this.posts = const <CirclePost>[],
    this.replies = const <CircleProfileReply>[],
    this.nextCursor,
    this.loadingMore = false,
    this.loadMoreFailed = false,
    this.unavailable = false,
    this.notFound = false,
    this.usedCursors = const <String>{},
    this.stalledLoads = 0,
  });

  final String? owner;
  final CircleProfileCard? card;
  final List<CirclePost> posts;
  final List<CircleProfileReply> replies;
  final String? nextCursor;
  final bool loadingMore;
  final bool loadMoreFailed;
  final bool unavailable;

  /// 這個帳號看不到（沒抽到的她、不認得的帳號，server 回 404）。
  final bool notFound;
  final Set<String> usedCursors;
  final int stalledLoads;

  bool get hasMore => nextCursor != null;
  bool get autoLoadPaused => stalledLoads >= kCircleAutoLoadStallLimit;
  int get itemCount => posts.length + replies.length;

  CircleProfileState copyWith({
    List<CirclePost>? posts,
    List<CircleProfileReply>? replies,
    String? Function()? nextCursor,
    bool? loadingMore,
    bool? loadMoreFailed,
    Set<String>? usedCursors,
    int? stalledLoads,
  }) {
    return CircleProfileState(
      owner: owner,
      card: card,
      posts: posts ?? this.posts,
      replies: replies ?? this.replies,
      nextCursor: nextCursor != null ? nextCursor() : this.nextCursor,
      loadingMore: loadingMore ?? this.loadingMore,
      loadMoreFailed: loadMoreFailed ?? this.loadMoreFailed,
      unavailable: unavailable,
      notFound: notFound,
      usedCursors: usedCursors ?? this.usedCursors,
      stalledLoads: stalledLoads ?? this.stalledLoads,
    );
  }
}

class PracticeCircleProfileNotifier extends AutoDisposeFamilyAsyncNotifier<
    CircleProfileState, CircleProfileQuery> {
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  @override
  Future<CircleProfileState> build(CircleProfileQuery arg) {
    _generation++;
    return _builds.track(_loadFirstPage(read: false));
  }

  /// 下拉重整／錯誤重試；回來時世代對不上就丟掉（同 feed）。第一次載入還沒回來時等它
  /// 就好，不另外打一次（#141 主審 P2）。
  Future<void> refresh() async {
    // 先讀一次 state：同一個 frame 裡剛換帳號、還沒重建時，讀它會先跑完重建，下一行才
    // 判斷得到「第一次載入還沒回來」（畫面拿的是 build 時的 notifier.refresh，預審 P3）。
    final previous = state;
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final generation = ++_generation;
    state = const AsyncLoading<CircleProfileState>().copyWithPrevious(previous);
    final next = await AsyncValue.guard(() => _loadFirstPage(read: true));
    if (generation != _generation) return;
    state = next;
  }

  /// 捲到底時載入下一頁；規則同 feed（暫停上限、游標繞回就到底、世代比對）。
  Future<void> loadMore({bool manual = false}) async {
    final current = state.valueOrNull;
    if (state.isLoading ||
        current == null ||
        current.unavailable ||
        current.notFound ||
        current.loadingMore ||
        !current.hasMore ||
        (current.autoLoadPaused && !manual)) {
      return;
    }
    final cursor = current.nextCursor!;
    final generation = _generation;
    final api = ref.read(practiceChatApiServiceProvider);
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    state = AsyncData(current.copyWith(loadingMore: true, loadMoreFailed: false));
    try {
      final page = await api
          .fetchPracticeCircleProfile(
            authorId: arg.authorId,
            tab: arg.tab,
            cursor: cursor,
          )
          .timeout(kPracticeCircleFeedRequestTimeout);
      if (page != null) {
        likes.syncFromRead(owner: current.owner, reads: _likeReads(page));
      }
      if (generation != _generation) return;
      if (page == null) {
        state = AsyncData(
          CircleProfileState(owner: current.owner, unavailable: true),
        );
        return;
      }
      final latest = state.valueOrNull ?? current;
      final seen = {
        for (final post in latest.posts) post.key,
        for (final reply in latest.replies) reply.comment.key,
      };
      final posts = page.posts.where((p) => seen.add(p.key)).toList();
      final replies =
          page.replies.where((r) => seen.add(r.comment.key)).toList();
      final paging = circleAdvancePaging(
        cursor: cursor,
        next: page.nextCursor,
        usedCursors: latest.usedCursors,
        stalledLoads: latest.stalledLoads,
        added: posts.length + replies.length,
      );
      state = AsyncData(latest.copyWith(
        posts: List.unmodifiable([...latest.posts, ...posts]),
        replies: List.unmodifiable([...latest.replies, ...replies]),
        nextCursor: () => paging.nextCursor,
        loadingMore: false,
        loadMoreFailed: false,
        usedCursors: paging.usedCursors,
        stalledLoads: paging.stalledLoads,
      ));
    } on PracticeCircleNotFoundException {
      if (generation != _generation) return;
      state = AsyncData(CircleProfileState(owner: current.owner, notFound: true));
    } catch (_) {
      if (generation != _generation) return;
      final latest = state.valueOrNull ?? current;
      state = AsyncData(latest.copyWith(
        loadingMore: false,
        loadMoreFailed: true,
      ));
    }
  }

  Future<CircleProfileState> _loadFirstPage({required bool read}) async {
    final rawOwner = read
        ? await ref.read(practiceCollectionOwnerProvider.future)
        : await ref.watch(
            practiceCollectionOwnerProvider.selectAsync((id) => id),
          );
    final owner = practiceOwnerId(rawOwner);
    if (owner == null) return const CircleProfileState();
    final api = ref.read(practiceChatApiServiceProvider);
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    try {
      final page = await api
          .fetchPracticeCircleProfile(authorId: arg.authorId, tab: arg.tab)
          .timeout(kPracticeCircleFeedRequestTimeout);
      if (page == null) {
        return CircleProfileState(owner: owner, unavailable: true);
      }
      likes.syncFromRead(owner: owner, reads: _likeReads(page));
      return CircleProfileState(
        owner: owner,
        card: page.card,
        posts: page.posts,
        replies: page.replies,
        nextCursor: page.nextCursor,
      );
    } on PracticeCircleNotFoundException {
      return CircleProfileState(owner: owner, notFound: true);
    }
  }
}

/// 個人頁一頁裡的貼文與回覆的留言（回覆分頁的按讚只顯示，一樣會被校正）。
Iterable<CircleLikeRead> _likeReads(CircleProfilePage page) => circleLikeReads(
      posts: page.posts,
      comments: page.replies.map((reply) => reply.comment),
    );

/// autoDispose：離開個人頁就丟掉。兩個分頁各自一份狀態。
final practiceCircleProfileProvider = AsyncNotifierProvider.autoDispose
    .family<PracticeCircleProfileNotifier, CircleProfileState,
        CircleProfileQuery>(
  PracticeCircleProfileNotifier.new,
);
