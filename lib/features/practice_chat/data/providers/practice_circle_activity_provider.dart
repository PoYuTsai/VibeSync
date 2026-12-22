// 生活圈的活動頁（規格 8.5 末的 PR-7e 定案；App 在 PR-8c）。
//
// autoDispose，每次打開重抓（同動態）。第一頁（含下拉重整）帶 `markSeen`，server 說已讀
// 記下來了就把鈴鐺的未讀數歸零（[practiceCircleActivityUnreadProvider]）；翻頁不帶，游標照
// 原樣送回。綁登入者、世代比對、翻頁暫停與游標繞回的規則都同動態。
//
// 只在知道目前帳號的留言開著時才讀（動態第一頁的 `features.replies`，#162 主審 P1）：直接打開
// 活動頁的網址、這次登入還沒讀過動態，或留言關著時，不送活動的請求（也就不標已讀），畫面顯示
// 休息中；之後才知道開著（例如換帳號後動態重新讀到）就重建、這時才讀。活動的讀取（第一頁或翻頁）
// 回來說留言沒開，也記成沒開，之後打開、重整都不再送（#162 修正的預審 P3）。
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../domain/entities/practice_circle_activity.dart';
import 'practice_chat_providers.dart';
import 'practice_circle_activity_unread_provider.dart';
import 'practice_circle_providers.dart';

/// 活動頁目前載到的內容。
class CircleActivityState {
  const CircleActivityState({
    this.owner,
    this.items = const <CircleActivityItem>[],
    this.nextCursor,
    this.loadingMore = false,
    this.loadMoreFailed = false,
    this.unavailable = false,
    this.usedCursors = const <String>{},
    this.stalledLoads = 0,
    this.reports = false,
  });

  /// server 沒有活動頁（留言的旗標關著、舊 server，或中途關掉）：畫面顯示「休息中」。
  const CircleActivityState.unavailable({String? owner})
      : this(owner: owner, unavailable: true);

  /// 這份內容是哪個帳號載的；null＝未登入。畫面只顯示跟目前登入者一樣的。
  final String? owner;

  final List<CircleActivityItem> items;

  /// 下一頁的游標；null＝沒有更早的了。
  final String? nextCursor;
  final bool loadingMore;

  /// 上一次載入更多失敗：列表底部顯示重試，已經載到的照樣留著。
  final bool loadMoreFailed;
  final bool unavailable;

  /// 已經拿去讀過的游標（同動態：繞回來就當作到底）。
  final Set<String> usedCursors;

  /// 連續幾次載入更多都沒有新的一筆。
  final int stalledLoads;

  /// server 開著回報與靜音（第一頁的 `features.reports`，PR-8d）：開著時畫面才疊這次在 App 裡
  /// 的靜音。
  final bool reports;

  bool get hasMore => nextCursor != null;

  /// 自動載入暫停中：底部改成「點一下繼續載入」。
  bool get autoLoadPaused => stalledLoads >= kCircleAutoLoadStallLimit;

  CircleActivityState copyWith({
    List<CircleActivityItem>? items,
    String? Function()? nextCursor,
    bool? loadingMore,
    bool? loadMoreFailed,
    Set<String>? usedCursors,
    int? stalledLoads,
  }) {
    return CircleActivityState(
      owner: owner,
      items: items ?? this.items,
      nextCursor: nextCursor != null ? nextCursor() : this.nextCursor,
      loadingMore: loadingMore ?? this.loadingMore,
      loadMoreFailed: loadMoreFailed ?? this.loadMoreFailed,
      unavailable: unavailable,
      usedCursors: usedCursors ?? this.usedCursors,
      stalledLoads: stalledLoads ?? this.stalledLoads,
      reports: reports,
    );
  }
}

class PracticeCircleActivityNotifier
    extends AutoDisposeAsyncNotifier<CircleActivityState> {
  /// 每次重新載入第一頁就加一：比它舊的「載入更多」回來時直接丟掉（同動態）。
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  @override
  Future<CircleActivityState> build() {
    _generation++;
    // 留言開著沒有變了就重建（只看這一項：未讀數變了不重抓）。在 await 之前 watch。
    ref.watch(practiceCircleActivityUnreadProvider.select((s) => s.replies));
    practiceRetryAfterAuthRecovery(
      ref,
      settled: () => practiceAwaitPendingBuild(future),
      failed: () => state.hasError && !state.isLoading,
      retry: refresh,
    );
    return _builds.track(_loadFirstPage(read: false));
  }

  /// 下拉重整／錯誤重試；一樣帶 `markSeen`。回來時世代對不上就丟掉；第一次載入還沒回來時
  /// 等它就好，不另外打一次（同動態，#141 主審 P2）。
  Future<void> refresh() async {
    // 先讀一次 state：同一個 frame 裡剛換帳號、還沒重建時，讀它會先跑完重建（同動態）。
    final previous = state;
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final generation = ++_generation;
    state = const AsyncLoading<CircleActivityState>().copyWithPrevious(previous);
    final next = await AsyncValue.guard(() => _loadFirstPage(read: true));
    if (generation != _generation) return;
    state = next;
  }

  /// 捲到底時載入下一頁（不帶 `markSeen`）；規則同動態。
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
    final unread = ref.read(practiceCircleActivityUnreadProvider.notifier);
    // 送出前一刻拿號碼：回來說留言沒開時照送出的先後記下來（同第一頁）。
    final ticket = unread.beginRead();
    state = AsyncData(current.copyWith(loadingMore: true, loadMoreFailed: false));
    try {
      final page = await api
          .fetchPracticeCircleActivity(cursor: cursor)
          .timeout(kPracticeCircleFeedRequestTimeout);
      if (generation != _generation) return;
      if (page == null) {
        // server 中途把留言關了：照實顯示休息中，不繼續顯示活動頁；記下留言沒開（同第一頁）。
        state = AsyncData(CircleActivityState.unavailable(owner: current.owner));
        unread.observe(
          owner: current.owner,
          unread: null,
          replies: false,
          ticket: ticket,
        );
        return;
      }
      final latest = state.valueOrNull ?? current;
      final seen = {for (final item in latest.items) item.key};
      final added = page.items.where((item) => seen.add(item.key)).toList();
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

  /// build 與 refresh 的唯一取資料路徑，兩邊都吃到 timeout、都帶 `markSeen`（同動態的
  /// [PracticeCircleFeedNotifier] 的 `_loadFirstPage`），也都先看留言開著沒有。
  Future<CircleActivityState> _loadFirstPage({required bool read}) async {
    final rawOwner = read
        ? await ref.read(practiceCollectionOwnerProvider.future)
        : await ref.watch(
            practiceCollectionOwnerProvider.selectAsync((id) => id),
          );
    final owner = practiceOwnerId(rawOwner);
    if (owner == null) return const CircleActivityState();
    // ref 一律在等網路之前讀（同 loadMore）。
    final unread = ref.read(practiceCircleActivityUnreadProvider.notifier);
    final known = ref.read(practiceCircleActivityUnreadProvider);
    // 不知道（直接打開網址、這次登入還沒讀過動態）或關著：不送請求，不拿活動 API 試探
    // （#162 主審 P1）。
    if (known.owner != owner || known.replies != true) {
      return CircleActivityState.unavailable(owner: owner);
    }
    final api = ref.read(practiceChatApiServiceProvider);
    // 送出前一刻拿號碼：回來時，比它晚送出的動態讀取已經先回來了（例如已經離開活動頁、動態讀到
    // 新的未讀數），就不歸零（#162 主審 P2）。
    final seenTicket = unread.beginRead();
    final page = await api
        .fetchPracticeCircleActivity(markSeen: true)
        .timeout(kPracticeCircleFeedRequestTimeout);
    if (page == null) {
      // 活動的 API 自己說留言沒開（例如中途關掉）：記下來，之後打開、重整都不再送，到動態的第一頁
      // 再讀到開著為止。號碼是送出前拿的：比它晚送出的動態讀取說開著，照收那一次的（#162 修正的
      // 預審 P3）。
      unread.observe(
        owner: owner,
        unread: null,
        replies: false,
        ticket: seenTicket,
      );
      return CircleActivityState.unavailable(owner: owner);
    }
    // 已讀記下來了才歸零；`seen: false`（沒記下來）不提示，鈴鐺照舊，下次打開再標。
    if (page.seen == true) unread.markSeen(owner: owner, ticket: seenTicket);
    return CircleActivityState(
      owner: owner,
      items: page.items,
      nextCursor: page.nextCursor,
      reports: page.features.reports,
    );
  }
}

/// **autoDispose**：離開活動頁就丟掉，下次打開重抓（也重新標已讀）。
final practiceCircleActivityProvider = AsyncNotifierProvider.autoDispose<
    PracticeCircleActivityNotifier, CircleActivityState>(
  PracticeCircleActivityNotifier.new,
);
