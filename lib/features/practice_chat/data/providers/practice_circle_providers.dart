// 生活圈 feed 的狀態（規格 14.3）。
//
// 跟 [PracticeMomentsNotifier] 同一套帳號歸屬與快取語義：
// - 綁 [practiceCollectionOwnerProvider]：換帳號／登出時整份重抓，未登入回空。
// - autoDispose、不碰 Hive：每次進畫面重抓（D7），沒有本機副本要在刪帳號時清。
// - 載入失敗丟例外，畫面顯示重試，絕不假裝沒有動態。
//
// 換帳號的隔離（#138 主審第 1 輪 P1）：狀態帶著它是哪個帳號載的（[CircleFeedState.owner]），
// 畫面只顯示目前帳號的；手動的請求（下拉重整、載入更多）回來時，世代對不上就丟掉。
//
// 每一次讀取成功，都把讀到的 `likedByMe` 交給共用的按讚狀態校正沒按成功的那幾筆
// （[PracticeCircleLikesNotifier.syncFromRead]，#153 主審 P2）；這一頁要不要顯示都交。
// 第一頁帶的活動頁未讀數也交給鈴鐺（[PracticeCircleActivityUnreadNotifier.observe]，PR-8c）。
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../domain/entities/practice_circle_feed.dart';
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

  @override
  Future<CircleFeedState> build(CircleFeedQuery arg) {
    _generation++;
    return _builds.track(_loadFirstPage(read: false));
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
    final next = await AsyncValue.guard(() => _loadFirstPage(read: true));
    if (generation != _generation) return;
    state = next;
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
  Future<CircleFeedState> _loadFirstPage({required bool read}) async {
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
    final page = await api
        .fetchPracticeCircleFeed(tab: arg.tab, topic: arg.topic)
        .timeout(kPracticeCircleFeedRequestTimeout);
    if (page == null) {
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
  });

  /// 這份內容是哪個帳號載的；null＝未登入。
  final String? owner;
  final CircleThreadDetail? detail;

  /// server 沒有生活圈（舊 server、旗標關、或中途關掉）。
  final bool unavailable;

  /// 這則貼文看不到了（server 回 404）。
  final bool notFound;
}

class PracticeCircleThreadNotifier
    extends AutoDisposeFamilyAsyncNotifier<CircleThreadView, String> {
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  @override
  Future<CircleThreadView> build(String arg) {
    _generation++;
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

  Future<CircleThreadView> _load({required bool read}) async {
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
      return CircleThreadView(owner: owner, detail: detail);
    } on PracticeCircleNotFoundException {
      return CircleThreadView(owner: owner, notFound: true);
    }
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
