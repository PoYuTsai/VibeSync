// 生活圈 feed 的狀態（規格 14.3）。
//
// 跟 [PracticeMomentsNotifier] 同一套帳號歸屬與快取語義：
// - 綁 [practiceCollectionOwnerProvider]：換帳號／登出時整份重抓，未登入回空。
// - autoDispose、不碰 Hive：每次進畫面重抓（D7），沒有本機副本要在刪帳號時清。
// - 載入失敗丟例外，畫面顯示重試，絕不假裝沒有動態。
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../domain/entities/practice_circle_feed.dart';
import 'practice_chat_providers.dart';

/// 生活圈 feed 的請求 timeout。server 端最壞是 8 秒的請求內死線（貼文與串的補生成
/// 共用，她的貼文補位同時跑）、死線後最多 1 秒的收尾，再加幾次 DB 讀取；16 秒留了
/// 網路來回的裕度。理由同 [kPracticeMomentsRequestTimeout]：沒有它，TCP 停滯時畫面
/// 會永遠停在載入中。
const Duration kPracticeCircleFeedRequestTimeout = Duration(seconds: 16);

/// 一個 feed 的查詢：分頁＋話題篩選（只有為你推薦會帶話題）。
typedef CircleFeedQuery = ({CircleFeedTab tab, String? topic});

/// 一個查詢目前載到的內容。
class CircleFeedState {
  const CircleFeedState({
    this.items = const <CirclePost>[],
    this.nextCursor,
    this.trending = const <CircleTrendingTopic>[],
    this.features = const CircleFeatures(),
    this.loadingMore = false,
    this.loadMoreFailed = false,
    this.unavailable = false,
  });

  /// server 沒有生活圈（舊 server 或旗標關）：畫面退回舊的動態畫面（14.5）。
  const CircleFeedState.unavailable() : this(unavailable: true);

  final List<CirclePost> items;

  /// 下一頁的游標；null＝到底了（最近 7 天看完，或這一頁有一邊讀不到）。
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;
  final bool loadingMore;

  /// 上一次載入更多失敗：列表底部顯示重試，已經載到的照樣留著。
  final bool loadMoreFailed;
  final bool unavailable;

  bool get hasMore => nextCursor != null;

  CircleFeedState copyWith({
    List<CirclePost>? items,
    String? Function()? nextCursor,
    bool? loadingMore,
    bool? loadMoreFailed,
  }) {
    return CircleFeedState(
      items: items ?? this.items,
      nextCursor: nextCursor != null ? nextCursor() : this.nextCursor,
      trending: trending,
      features: features,
      loadingMore: loadingMore ?? this.loadingMore,
      loadMoreFailed: loadMoreFailed ?? this.loadMoreFailed,
      unavailable: unavailable,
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

  @override
  Future<CircleFeedState> build(CircleFeedQuery arg) {
    _generation++;
    return _loadFirstPage(read: false);
  }

  /// 下拉重整／錯誤重試。失敗時 state 轉 AsyncError，畫面顯示重試。
  Future<void> refresh() async {
    _generation++;
    state = const AsyncLoading<CircleFeedState>().copyWithPrevious(state);
    state = await AsyncValue.guard(() => _loadFirstPage(read: true));
  }

  /// 捲到底時載入下一頁。沒有下一頁、正在載入、或第一頁還沒好時什麼都不做。
  Future<void> loadMore() async {
    final current = state.valueOrNull;
    if (state.isLoading ||
        current == null ||
        current.unavailable ||
        current.loadingMore ||
        !current.hasMore) {
      return;
    }
    final generation = _generation;
    // ref 一律在 await 之前讀：等網路的期間換了帳號，Riverpod 不准再用 ref。
    final api = ref.read(practiceChatApiServiceProvider);
    final memo = ref.read(practiceCircleAvailabilityMemoProvider);
    state = AsyncData(current.copyWith(loadingMore: true, loadMoreFailed: false));
    try {
      final page = await api
          .fetchPracticeCircleFeed(
            tab: arg.tab,
            cursor: current.nextCursor,
            topic: arg.topic,
          )
          .timeout(kPracticeCircleFeedRequestTimeout);
      if (generation != _generation) return;
      if (page == null) {
        // server 中途把生活圈關了（殺開關）：照實退回舊畫面，不繼續顯示生活圈。
        memo.markUnavailable(DateTime.now());
        state = const AsyncData(CircleFeedState.unavailable());
        return;
      }
      final latest = state.valueOrNull ?? current;
      final seen = {for (final post in latest.items) post.key};
      state = AsyncData(latest.copyWith(
        items: List.unmodifiable([
          ...latest.items,
          ...page.items.where((post) => seen.add(post.key)),
        ]),
        // 游標沒有往前走就當作到底：底部的自動載入不會對同一頁一直重打。
        nextCursor: () =>
            page.nextCursor == current.nextCursor ? null : page.nextCursor,
        loadingMore: false,
        loadMoreFailed: false,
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
  Future<CircleFeedState> _loadFirstPage({required bool read}) async {
    final owner = read
        ? await ref.read(practiceCollectionOwnerProvider.future)
        : await ref.watch(
            practiceCollectionOwnerProvider.selectAsync((id) => id),
          );
    // 未登入不抓、也不沿用上一個帳號的 feed。
    if (owner == null || owner.trim().isEmpty) return const CircleFeedState();
    // ref 一律在等網路之前讀（同 loadMore）。
    final api = ref.read(practiceChatApiServiceProvider);
    final memo = ref.read(practiceCircleAvailabilityMemoProvider);
    final page = await api
        .fetchPracticeCircleFeed(tab: arg.tab, topic: arg.topic)
        .timeout(kPracticeCircleFeedRequestTimeout);
    if (page == null) {
      memo.markUnavailable(DateTime.now());
      return const CircleFeedState.unavailable();
    }
    memo.markAvailable();
    return CircleFeedState(
      items: page.items,
      nextCursor: page.nextCursor,
      trending: page.trending,
      features: page.features,
    );
  }
}

/// **autoDispose**：同 [practiceMomentsProvider]，離開畫面就丟掉狀態，下次進來重抓。
/// family 的鍵是 record，分頁與話題各自一份狀態；切回看過的分頁時，只要畫面還在
/// 就沿用那一份（畫面會讓兩個分頁都保持監聽）。
final practiceCircleFeedProvider = AsyncNotifierProvider.autoDispose
    .family<PracticeCircleFeedNotifier, CircleFeedState, CircleFeedQuery>(
  PracticeCircleFeedNotifier.new,
);
