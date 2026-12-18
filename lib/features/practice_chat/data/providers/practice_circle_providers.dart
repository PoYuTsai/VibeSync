// 生活圈 feed 的狀態（規格 14.3）。
//
// 跟 [PracticeMomentsNotifier] 同一套帳號歸屬與快取語義：
// - 綁 [practiceCollectionOwnerProvider]：換帳號／登出時整份重抓，未登入回空。
// - autoDispose：每次進畫面重抓，這份狀態本身不存。D7（不碰 Hive）Eric 2026-12-17 改了（#224）：首頁讀到時
//   另外存一份手機快照（[PracticeCircleFeedSnapshotStore]，載入優化 PR-10a），跟著練習室資料一起清。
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
import '../repositories/practice_circle_feed_snapshot_store.dart';
import '../repositories/practice_local_data_fence.dart';
import '../services/practice_chat_api_service.dart';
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
const Duration kPracticeCircleFeedRequestTimeout = Duration(seconds: 16);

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

/// 「她們的動態」的首頁：為你推薦、不篩話題（載入優化規格 v2 開頭的定義）。只有它存手機快照。
const CircleFeedQuery kCircleHomeFeedQuery =
    (tab: CircleFeedTab.forYou, topic: null);

/// 首頁的手機快照（載入優化規格 v2 第 4.1 節，PR-10a）：整個 App 共用的那一份（帳號清理也用它，排同一列）。測試換成
/// [InMemoryPracticeCircleFeedSnapshotStore]。
final practiceCircleFeedSnapshotStoreProvider =
    Provider<PracticeCircleFeedSnapshotStore>((ref) {
  return StorageService.practiceCircleFeedSnapshots;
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
    unawaited(practiceCircleFeedSnapshotQuietly(() => store.write(snapshot)));
  }

  /// 生活圈不可用（舊 server、旗標關，或中途關掉），或補查的純讀取說不支援：刪掉。
  void unavailable() =>
      unawaited(practiceCircleFeedSnapshotQuietly(store.clear));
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

  bool get hasMore => nextCursor != null;

  /// 自動載入暫停中：底部改成「點一下繼續載入」。
  bool get autoLoadPaused => stalledLoads >= kCircleAutoLoadStallLimit;

  CircleFeedState copyWith({
    List<CirclePost>? items,
    String? Function()? nextCursor,
    bool? loadingMore,
    bool? loadMoreFailed,
    Set<String>? usedCursors,
    int? stalledLoads,
    int? Function()? refreshAfterMs,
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
    );
  }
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

  @override
  Future<CircleFeedState> build(CircleFeedQuery arg) {
    _generation++;
    // 換帳號或離開畫面的那一刻就換世代（同串詳情，#217 主審第 1 輪）：Riverpod 在依賴一變、還沒重建
    // 之前就跑 onDispose。還在路上的請求回來時一定對不上，不會去讀已經丟掉的 provider，把它重建起來
    // 又送一次正式讀取。
    ref.onDispose(() => _generation++);
    return _builds.track(_loadFirstPage(read: false, generation: _generation));
  }

  /// 下拉重整／錯誤重試。失敗時 state 轉 AsyncError，畫面顯示重試。
  ///
  /// 回來時世代對不上就丟掉（#138 主審第 1 輪 P1）：等的期間換了帳號（重建會加世代）
  /// 或又重整了一次，前一個帳號、前一次的結果都不能蓋掉現在的。
  ///
  /// 第一次載入還沒回來時不另外打一次，等它回來就好（#141 主審 P2）：Riverpod 不會因為
  /// 手動設定 state 就放棄 build 的 Future，它晚回來會蓋掉重整的結果。
  Future<void> refresh() async {
    // 先讀一次 state：同一個 frame 裡剛換帳號、還沒重建時，讀它會先跑完重建，下一行才
    // 判斷得到「第一次載入還沒回來」（畫面拿的是 build 時的 notifier.refresh，預審 P3）。
    final previous = state;
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final generation = ++_generation;
    state = const AsyncLoading<CircleFeedState>().copyWithPrevious(previous);
    final next = await AsyncValue.guard(
      () => _loadFirstPage(read: true, generation: generation),
    );
    if (generation != _generation) return;
    state = next;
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
    try {
      final result = await api
          .readPracticeCircleFeed(tab: arg.tab, topic: arg.topic)
          .timeout(kPracticeCircleFeedRequestTimeout);
      switch (result) {
        case CirclePureReadOk(value: final page):
          // 首頁的手機快照（PR-10a）：補查讀到的也存（同正式開啟）。
          snapshot?.settle(page, current: generation == _generation);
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
          // 首頁的手機快照：跟正式開啟讀到「生活圈不可用」一樣刪掉（#233 主審第 1 輪，不擋的第 4 點）。
          snapshot?.unavailable();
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

  /// 捲到底時載入下一頁。沒有下一頁、正在載入、或第一頁還沒好時什麼都不做。
  ///
  /// [manual]＝使用者點了「繼續載入」：自動載入暫停時只有它會再讀一頁。
  Future<void> loadMore({bool manual = false}) async {
    final current = state.valueOrNull;
    if (state.isLoading ||
        current == null ||
        current.unavailable ||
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
    final likes = ref.read(practiceCircleLikesProvider.notifier);
    final activity = ref.read(practiceCircleActivityUnreadProvider.notifier);
    // 送出前一刻拿鈴鐺的號碼：回來說生活圈關了時照送出的先後記下留言沒開（同第一頁）。
    final activityTicket = activity.beginRead();
    state = AsyncData(current.copyWith(loadingMore: true, loadMoreFailed: false));
    try {
      final page = await api
          .fetchPracticeCircleFeed(
            tab: arg.tab,
            cursor: cursor,
            topic: arg.topic,
          )
          .timeout(kPracticeCircleFeedRequestTimeout);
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
        // 引用也算沒開（PR-9c）。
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
    // 送出前一刻拿鈴鐺的號碼：等的期間活動頁送出過標已讀，或比它晚送出的讀取先回來了，這一頁
    // 的未讀數與留言開關就不收（PR-8c）。
    final activityTicket = activity.beginRead();
    // 首頁的手機快照（PR-10a）：送出前記下關卡、練習室資料的世代與快照清過幾次。
    final snapshot = _homeSnapshotTicket(practiceOwnerId(owner));
    final page = await api
        .fetchPracticeCircleFeed(tab: arg.tab, topic: arg.topic)
        .timeout(kPracticeCircleFeedRequestTimeout);
    if (page == null) {
      snapshot?.unavailable();
      memo.markUnavailable(DateTime.now());
      // 生活圈關著也算留言、回報與靜音都沒開：活動頁、「已靜音」頁不讀（#162 主審 P1、PR-8d）。
      // 私訊引用也算沒開（PR-9c）。
      activity.observe(
        owner: owner,
        unread: null,
        replies: false,
        reports: false,
        dmQuote: false,
        ticket: activityTicket,
      );
      return CircleFeedState.unavailable(owner: owner);
    }
    memo.markAvailable();
    snapshot?.settle(page, current: generation == _generation);
    return _firstPageState(
      page,
      owner: owner,
      likes: likes,
      activity: activity,
      activityTicket: activityTicket,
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
