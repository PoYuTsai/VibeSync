// 「她們的動態」生活圈 feed（規格 14.1）。
//
// 同一條路由 `/practice-moments`：server 有生活圈就走這個畫面；沒有（舊 server、旗標關，
// 新 mode 回 400 `invalid_mode`）就退回舊的 [PracticeMomentsScreen]（14.5）。
//
// 版面照 UI 規格頁的 mockup：頁首 AI 揭露（固定、不跟著捲）→ 分頁「追蹤中／為你推薦」
// （預設為你推薦）→ 熱門話題列（只在為你推薦）→ Threads 版面的貼文列表，捲到底自動
// 載入下一頁，最近 7 天看完時顯示「你已經看完最近 7 天了」。
//
// 點貼文進串詳情、點頭像或名字進個人頁（PR-5 第二張）；按讚在 PR-8a、留言在串詳情（PR-8b）。
// 另外能按的是私訊已抽到的她，以及點開爆文的梗圖。第一次進來時跳一張說明卡（3.5）。
// server 開了留言時，右上角有活動鈴鐺與未讀數（PR-8c）。
// server 開了回報與靜音時，貼文有「⋯」（回報、靜音作者、不想看這個話題），右上角的「⋯」裡有
// 「已靜音」；這次靜音的帳號與話題的貼文就地拿掉（PR-8d）。
//
// 首頁（為你推薦、不篩話題）有手機上存的那一份時先畫它（載入優化 PR-10b）：頂端浮著「更新中」，按讚、私訊與
// 「⋯」先停用（點了跳一行提示）；3 秒內、還沒滑也沒點就原地換成新的一頁，不然頂端浮著「有新動態」，點了才換、
// 捲回最上面。更新失敗時快照照樣留著，頂端「更新失敗，點一下重試」。
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_activity_unread_provider.dart';
import '../../data/providers/practice_circle_moderation_provider.dart';
import '../../data/providers/practice_circle_providers.dart';
import '../../data/repositories/practice_circle_intro_store.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../circle_auto_refresh.dart';
import '../circle_navigation.dart';
import '../widgets/circle_activity_bell.dart';
import '../widgets/circle_feed_skeleton.dart';
import '../widgets/circle_intro_sheet.dart';
import '../widgets/circle_load_more_footer.dart';
import '../widgets/circle_moderation_menu.dart';
import '../widgets/circle_post_tile.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_ai_disclosure.dart';
import '../widgets/practice_moments_message.dart';
import 'practice_moments_screen.dart';

/// 為你推薦、不篩話題：熱門話題列的來源（篩了話題之後，那一頁的熱門只剩那個話題）。
const CircleFeedQuery _forYouAll = (tab: CircleFeedTab.forYou, topic: null);

/// 可以顯示的內容：只有目前登入者載的才算（#138 主審第 1 輪 P1）。換帳號重抓中、或重抓
/// 失敗時，Riverpod 會留著前一個帳號的值；那些一律不顯示，畫面當成還在載入。
///
/// 先畫的那一份（記憶體、首頁的手機快照）過期了也不顯示（[CircleFeedState.cacheExpired]，#242 主審第 1 輪開開關之前
/// 第 2 項）：同一個帳號很快地登出又登入，Riverpod 重新載入時留著登入之前畫的那一份，帳號字串一樣也不畫；清過練習室
/// 資料之後，已經畫出來的也馬上拿掉。改畫骨架或錯誤提示，等新的一頁。一般讀到的內容照舊（同 `main`）。
CircleFeedState? circleFeedStateFor(
  AsyncValue<CircleFeedState> feed,
  String? owner,
) {
  final state = feed.valueOrNull;
  return state != null && state.owner == owner && !state.cacheExpired
      ? state
      : null;
}

class PracticeCircleFeedScreen extends ConsumerStatefulWidget {
  const PracticeCircleFeedScreen({super.key});

  static const tabsKey = ValueKey('circle-tabs');
  static const trendingKey = ValueKey('circle-trending');
  static const loadingKey = ValueKey('circle-loading');
  static const emptyKey = ValueKey('circle-empty');

  /// 第一頁確實是空的、server 排了補文，正在等自動補查（載入優化規格第 5 節）。
  static const checkingKey = ValueKey('circle-checking');
  static const errorKey = ValueKey('circle-error');
  static const retryKey = ValueKey('circle-retry');
  static const endKey = CircleEndOfList.endKey;
  static const loadMoreKey = CircleLoadMoreFooter.loadingKey;
  static const loadMoreRetryKey = CircleLoadMoreFooter.retryKey;
  static const loadMoreContinueKey = CircleLoadMoreFooter.continueKey;

  /// 右上角的「⋯」與裡面的「已靜音」（PR-8d）。
  static const moreKey = ValueKey('circle-feed-more');
  static const mutedEntryKey = ValueKey('circle-feed-more-muted');

  /// 畫的是手機上存的首頁（載入優化 PR-10b），或記憶體裡這個清單的第一頁（PR-10c）時，頂端浮著的提示：更新中、更新失敗
  /// （點一下重試）、有新動態（點了換）。
  static const snapshotUpdatingKey = ValueKey('circle-snapshot-updating');
  static const snapshotFailedKey = ValueKey('circle-snapshot-failed');
  static const newerKey = ValueKey('circle-newer');

  /// 點到先停用的按鈕時跳的一行提示（Bruce 2026-12-18 選定「跳一行小提示」）。
  static const lockedUpdatingText = '正在更新，等一下就能按';
  static const lockedFailedText = '更新失敗，點上面的重試再按';
  static const lockedNewerText = '點上面的「有新動態」看最新的';

  /// 到底的提示（規格 8.1、17 真機驗收第 1 項）。
  static const endText = CircleEndOfList.text;

  @override
  ConsumerState<PracticeCircleFeedScreen> createState() =>
      _PracticeCircleFeedScreenState();
}

class _PracticeCircleFeedScreenState
    extends ConsumerState<PracticeCircleFeedScreen> {
  /// 這次進來決定走舊畫面，就一直走舊畫面（不會在使用者看舊動態時又切回生活圈）。
  late bool _useLegacy;
  CircleFeedTab _tab = CircleFeedTab.forYou;

  /// 為你推薦的話題篩選；null＝全部。標籤另外記，話題掉出熱門時 chip 照樣寫得出字。
  CircleTrendingTopic? _topic;

  /// 這次進來看過的查詢：都保持監聽，切回去時沿用已經載到的內容與捲動位置。
  final Set<CircleFeedQuery> _visited = <CircleFeedQuery>{};
  bool _introChecked = false;

  /// 空首頁的自動補查（載入優化規格第 5 節）：每個查詢這次進來最多一次。
  late final CircleAutoRefresh<CircleFeedQuery> _autoRefresh =
      CircleAutoRefresh<CircleFeedQuery>(
    onCancel: (query) =>
        ref.read(practiceCircleFeedProvider(query).notifier).cancelAutoRefresh(),
  );

  /// App 進背景就取消還在等的補查。
  late final AppLifecycleListener _lifecycle;

  /// 這個畫面的路由：補查時間到了，被別的畫面蓋住（例如點進了串詳情）就不讀。
  ModalRoute<Object?>? _route;

  @override
  void initState() {
    super.initState();
    _useLegacy = ref
        .read(practiceCircleAvailabilityMemoProvider)
        .recentlyUnavailable(DateTime.now());
    _lifecycle = AppLifecycleListener(onHide: _autoRefresh.cancel);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _route = ModalRoute.of(context);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _autoRefresh.dispose();
    super.dispose();
  }

  CircleFeedQuery get _query => (
        tab: _tab,
        topic: _tab == CircleFeedTab.forYou ? _topic?.topic : null,
      );

  void _selectTab(CircleFeedTab tab) {
    if (tab == _tab) return;
    // 切分頁就不補查了（第 5 節）。
    _autoRefresh.cancel();
    setState(() => _tab = tab);
  }

  /// 點同一個話題＝取消篩選。
  void _selectTopic(CircleTrendingTopic topic) {
    _autoRefresh.cancel();
    setState(() => _topic = topic.topic == _topic?.topic ? null : topic);
  }

  /// 下拉重整與錯誤畫面的重試：先取消還在等的補查，再正式重整。
  Future<void> _refresh(PracticeCircleFeedNotifier notifier) {
    _autoRefresh.cancel();
    return notifier.refresh();
  }

  /// 使用者在畫面上按下手指（滑或點，載入優化 PR-10b 的 3 秒規則）：先畫的那一份（首頁的手機快照、記憶體裡的第一頁），
  /// 新的第一頁回來就不原地換，改出「有新動態」。告訴這次看過的每個清單（PR-10c：每個清單都可能先畫記憶體裡的那一份）。
  ///
  /// 用的是畫面建構時拿到的 notifier（[notifiers]），這裡不再讀 provider（#242 主審第 1 輪 P1-1）：換了帳號、畫面還沒
  /// 重畫時，一讀就會先把那個清單重建、送出新帳號的第一頁；它馬上失敗的話，錯誤狀態留著上一個帳號的那一份，手指放開
  /// 時按到的翻頁重試就拿上一個帳號的游標送出去。[PracticeCircleFeedNotifier.userInteracted] 不讀狀態，不會讓它重建。
  void _userInteracted(List<PracticeCircleFeedNotifier> notifiers) {
    for (final notifier in notifiers) {
      notifier.userInteracted();
    }
  }

  /// 點了「有新動態」：換成新的第一頁，捲回最上面。
  void _showNewer(PracticeCircleFeedNotifier notifier) {
    _autoRefresh.cancel();
    if (notifier.showNewer()) _jumpToTop();
  }

  /// 先畫的那一份更新失敗，點了重試（[query] 是點的時候看的清單）：讀到新的一頁（整頁換）就捲回最上面。
  ///
  /// 等的期間切到別的清單、退回了舊畫面、換了帳號，或畫面關了，就不捲、也不再讀那個清單（#238 主審，開開關之前要修）：
  /// 這時路由的主要捲動控制器接的是別的清單，捲到的會是它；退回舊畫面之後那個清單的 provider 可能已經丟掉，一讀就重建、
  /// 多送一次正式開啟。還在那個清單、沒退回舊畫面時，畫面一直 watch 著它，讀它不會重建。
  Future<void> _retrySnapshot(
    PracticeCircleFeedNotifier notifier,
    String? owner,
    CircleFeedQuery query,
  ) async {
    await _refresh(notifier);
    if (!mounted || _useLegacy || _query != query) return;
    final shown = circleFeedStateFor(
      ref.read(practiceCircleFeedProvider(query)),
      owner,
    );
    if (shown != null && shown.snapshotPhase == null) _jumpToTop();
  }

  /// 目前的清單捲回最上面（載入優化 PR-10b、10c：點了「有新動態」、更新失敗後重試成功，換成新的一頁時）。用的是這個
  /// 路由的主要捲動控制器（[PrimaryScrollController]，同 main）：iPhone 點狀態列回頂捲的也是它（#238 主審第 1 輪 P2）。
  /// 一次只畫一個清單：首頁一定接著它（`primary: true`）；追蹤中與話題同 main 不指定，手機上（iPhone、Android）會接著
  /// 它，網頁版、桌面版不接，這時不捲。
  void _jumpToTop() {
    final controller = PrimaryScrollController.maybeOf(context);
    if (controller != null && controller.hasClients) controller.jumpTo(0);
  }

  /// 點到先停用的按鈕（PR-10b）：跳一行提示，照現在走到哪一步說。下拉重整的期間頂端不放「有新動態」，照「正在更新」說。
  void _showLockedHint(CircleFeedSnapshotPhase? phase) {
    final step = ref.read(practiceCircleFeedProvider(_query)).isLoading
        ? CircleFeedSnapshotPhase.updating
        : phase;
    final text = switch (step) {
      CircleFeedSnapshotPhase.failed =>
        PracticeCircleFeedScreen.lockedFailedText,
      CircleFeedSnapshotPhase.newer => PracticeCircleFeedScreen.lockedNewerText,
      _ => PracticeCircleFeedScreen.lockedUpdatingText,
    };
    ScaffoldMessenger.maybeOf(context)
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  /// 補查的時間到了：還在這個查詢、畫面在最上層、App 在前景，才交給 notifier 純讀；不然就當作取消。
  void _fireAutoRefresh(CircleFeedQuery query, String? owner) {
    if (!mounted) return;
    final notifier = ref.read(practiceCircleFeedProvider(query).notifier);
    if (query != _query ||
        !(_route?.isCurrent ?? true) ||
        !circleAppInForeground()) {
      notifier.cancelAutoRefresh();
      return;
    }
    notifier.autoRefresh(owner: owner);
  }

  /// [replies]：server 開了留言，用第 2 版（完整的字）；不然第 1 版（PR-8b）。
  Future<void> _maybeShowIntro({required bool replies}) async {
    final intro = practiceCircleIntroFor(replies: replies);
    final store = ref.read(practiceCircleIntroStoreProvider);
    try {
      if (await store.seenVersion() >= intro.version) return;
    } catch (_) {
      // 讀不到記錄就先不跳：說明卡不擋 feed，下次進來再試。
      return;
    }
    if (!mounted) return;
    await showPracticeCircleIntroSheet(context, text: intro.text);
    try {
      // 按鈕、滑掉、點外面都算看過。寫不進去頂多下次再跳一次。
      await store.markSeen(intro.version);
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    if (_useLegacy) return const PracticeMomentsScreen();

    final query = _query;
    _visited.add(query);
    // 只在登入者換人時變（token 更新會再送同一個 id）。
    final owner = practiceOwnerId(ref.watch(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
    ));
    // 練習室資料關卡一變（登出、登入、換帳號、整理資料）就重畫：先畫的那一份記著畫的時候的關卡，過期了就不畫
    // （[circleFeedStateFor]，#242 主審第 1 輪開開關之前第 2 項）。只是重畫，不會重讀任何清單。
    ref.watch(practiceDataAccessProvider);
    late AsyncValue<CircleFeedState> feed;
    var unavailable = false;
    // 這次進來載好的任一個查詢（目前帳號的）的 features：目前分頁還在第一次載入時，活動
    // 鈴鐺看它，切分頁時不閃（PR-8c）。
    CircleFeatures? loadedFeatures;
    // 看過的清單的 notifier，按下手指時告訴它們（[_userInteracted]）。剛 watch 過，這裡讀不會再重建。
    final visitedNotifiers = <PracticeCircleFeedNotifier>[];
    for (final visited in _visited) {
      final value = ref.watch(practiceCircleFeedProvider(visited));
      visitedNotifiers
          .add(ref.read(practiceCircleFeedProvider(visited).notifier));
      final state = circleFeedStateFor(value, owner);
      if (state?.unavailable ?? false) unavailable = true;
      if (state != null) loadedFeatures ??= state.features;
      if (visited == query) feed = value;
    }
    if (unavailable) {
      // server 沒有生活圈：這次進來都走舊畫面。不在 build 裡 setState，只記下決定。還在等的補查一起停掉
      // （例如別的分頁晚回了不可用）：舊畫面不再看這些查詢，時間到了也不能再去讀，provider 可能已經丟掉，
      // 一讀就重建、多送一次正式讀取（#217 主審第 1 輪）。
      _useLegacy = true;
      _autoRefresh.dispose();
      return const PracticeMomentsScreen();
    }

    final visible = circleFeedStateFor(feed, owner);
    // 空首頁的自動補查（第 5 節）：收到 server 的等待就排一次（同一個查詢這次進來只排一次），時間到了
    // 再看條件。
    final refreshAfterMs = visible?.refreshAfterMs;
    if (refreshAfterMs != null && !feed.isLoading && !feed.hasError) {
      _autoRefresh.schedule(
        query,
        refreshAfterMs,
        (scheduled) => _fireAutoRefresh(scheduled, owner),
      );
    }
    if (!_introChecked && visible != null && !feed.hasError) {
      _introChecked = true;
      final replies = visible.features.replies;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _maybeShowIntro(replies: replies);
      });
    }

    final notifier = ref.read(practiceCircleFeedProvider(query).notifier);
    // 回報與靜音（PR-8d）：server 開了才有貼文的「⋯」與右上角的「已靜音」。看目前分頁載到的
    // 那一份，還沒載過時看其他分頁的（同活動鈴鐺）。
    final features = visible?.features ?? loadedFeatures;
    final reports = features?.reports ?? false;
    // 私訊引用（PR-9c）：server 開了，她的貼文的 ✈︎ 才帶著那則進聊天。看共用的那一份（同個人頁）：
    // 最新送出的那次讀取說的，翻到下一頁或串詳情說關了就是關了（#173 主審第 1 輪 P2）。
    final dmQuote = ref.watch(
      practiceCircleActivityUnreadProvider.select(
        (activity) => activity.owner == owner && activity.dmQuote == true,
      ),
    );
    // 這次在 App 裡靜音的（PR-8d）：被靜音帳號與話題的貼文、熱門話題就地拿掉。只看目前帳號的；
    // server 沒開回報與靜音時不疊（同 server，預審 P3）。
    final moderation = circleModerationFor(
      ref.watch(practiceCircleModerationProvider),
      owner: owner,
      reports: reports,
    );
    // 正在篩的話題被靜音了：回到全部（那個話題的貼文都看不到了）。
    ref.listen(practiceCircleModerationProvider, (_, next) {
      final topic = _topic;
      if (topic != null && next.owner == owner && next.topicMuted(topic.topic)) {
        _autoRefresh.cancel();
        setState(() => _topic = null);
      }
    });
    final trending = _tab == CircleFeedTab.forYou
        ? circleVisibleTrending(
            circleFeedStateFor(
                  ref.watch(practiceCircleFeedProvider(_forYouAll)),
                  owner,
                )?.trending ??
                const <CircleTrendingTopic>[],
            moderation,
          )
        : const <CircleTrendingTopic>[];
    // 相對時間的基準取一次，整屏一致。
    final now = clock.now();

    return Scaffold(
      backgroundColor: Colors.transparent,
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        centerTitle: true,
        leading: IconButton(
          icon: const Icon(
            Icons.arrow_back,
            color: AppColors.onBackgroundPrimary,
          ),
          onPressed: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/');
            }
          },
        ),
        title: Text(
          '她們的動態',
          style: AppTypography.titleLarge.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w800,
          ),
        ),
        iconTheme: const IconThemeData(color: AppColors.onBackgroundPrimary),
        // 活動鈴鐺（PR-8c）：server 開了留言才放。看目前帳號、目前分頁載到的那一份（重整
        // 中或重整失敗時是上一次的），這個分頁還沒載過時看其他分頁的。
        actions: [
          if (features?.replies ?? false) CircleActivityBell(owner: owner),
          if (reports) const _FeedMoreMenu(),
        ],
      ),
      // 滑了或點了就關掉首頁快照的 3 秒（PR-10b）：只聽、不攔，底下照常收到。
      body: _UserInteractionListener(
        onInteraction: () => _userInteracted(visitedNotifiers),
        child: BrandPageBackground(
          // 透明的 Material 放在漸層上面：點貼文、私訊的水波紋才畫得出來（預審 P3）。
          child: Material(
            type: MaterialType.transparency,
            child: SafeArea(
              child: Column(
                children: [
                  const PracticeMomentsAiDisclosure(),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                    child: BrandSegmentedButton<CircleFeedTab>(
                      key: PracticeCircleFeedScreen.tabsKey,
                      segments: const [
                        BrandSegment(
                          value: CircleFeedTab.following,
                          label: '追蹤中',
                        ),
                        BrandSegment(
                            value: CircleFeedTab.forYou, label: '為你推薦'),
                      ],
                      selected: _tab,
                      onChanged: _selectTab,
                    ),
                  ),
                  if (_tab == CircleFeedTab.forYou &&
                      (trending.isNotEmpty || _topic != null))
                    _TrendingRow(
                      topics: trending,
                      selected: _topic,
                      onSelected: _selectTopic,
                    ),
                  Expanded(
                    child: Stack(
                      children: [
                        Positioned.fill(
                          child: RefreshIndicator(
                            key: const ValueKey('circle-refresh'),
                            color: AppColors.ctaStart,
                            backgroundColor: AppColors.brandSurface,
                            onRefresh: () => _refresh(notifier),
                            child: _CircleFeedBody(
                              query: query,
                              feed: feed,
                              state: visible,
                              moderation: moderation,
                              now: now,
                              primary:
                                  query == kCircleHomeFeedQuery ? true : null,
                              dmProfileIds:
                                  ref.watch(practiceCircleDmProfileIdsProvider),
                              onRetry: () => _refresh(notifier),
                              onLoadMore: () => notifier.loadMore(),
                              onContinue: () => notifier.loadMore(manual: true),
                              onOpenPost: (post) =>
                                  openCircleThread(context, post.key),
                              onOpenAuthor: (author) =>
                                  openCircleProfile(context, author.id),
                              // 畫面上的貼文都是 [owner] 讀的（[circleFeedStateFor]）：動作帶著它，換了帳號就不做（#243）。
                              onDm: (post) => openCircleDm(
                                context,
                                ref,
                                post.author.id,
                                owner: owner,
                                post: post,
                                dmQuote: dmQuote,
                              ),
                              // 選單從畫面這一層打開：靜音之後那一則會從列表拿掉。
                              onMore: reports
                                  ? (post) => showCircleModerationMenu(
                                        context,
                                        ref,
                                        CircleModerationSubject(
                                          author: post.author,
                                          kind: CircleReportTargetKind.post,
                                          owner: owner,
                                          targetKey: post.key,
                                          topicCode: post.topicCode,
                                          topicLabel: post.topicTag,
                                        ),
                                      )
                                  : null,
                              onLockedAction: _showLockedHint,
                            ),
                          ),
                        ),
                        // 畫的是手機上存的首頁（PR-10b），或記憶體裡這個清單的第一頁（PR-10c）時，頂端浮著的提示。
                        // 錯誤畫面時不放（看錯誤畫面的重試）。下拉重整的期間也不放「有新動態」（#238 主審，開開關之前
                        // 要修第 1 項）：重整回來就整頁換成更新的一頁，這時點了提示會把重整的結果丟掉。
                        if (visible?.snapshotPhase case final phase?
                            when !feed.isLoading && !feed.hasError)
                          Positioned(
                            top: 8,
                            left: 16,
                            right: 16,
                            child: Center(
                              child: _SnapshotBanner(
                                phase: phase,
                                onRetry: () =>
                                    _retrySnapshot(notifier, owner, query),
                                onShowNewer: () => _showNewer(notifier),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 使用者在動態頁滑了或點了（載入優化 PR-10b 的 3 秒規則）：按下手指，或清單開始捲動。捲動不管是手指、滑鼠滾輪、觸控板、
/// 鍵盤還是輔助功能捲的都算（#238 主審，開開關之前要修第 3 項：原本只聽按下手指，網頁版用滾輪捲了不算）。只聽、不攔，
/// 底下照常收到。
class _UserInteractionListener extends StatelessWidget {
  const _UserInteractionListener({
    required this.onInteraction,
    required this.child,
  });

  final VoidCallback onInteraction;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Listener(
      onPointerDown: (_) => onInteraction(),
      child: NotificationListener<ScrollStartNotification>(
        onNotification: (_) {
          onInteraction();
          return false;
        },
        child: child,
      ),
    );
  }
}

/// 畫的是手機上存的首頁（載入優化 PR-10b），或記憶體裡這個清單的第一頁（PR-10c）時，頂端浮著的小圓角提示（Bruce
/// 2026-12-18 選定「頂端浮著的小圓角按鈕」）：
///
/// - 更新中：小字，不擋操作（點下去照樣點到下面的貼文）。
/// - 更新失敗：點一下重試（v1.1 第 6.2 節第 5 點）。
/// - 有新動態：點了換成新的第一頁、捲回最上面。
class _SnapshotBanner extends StatelessWidget {
  const _SnapshotBanner({
    required this.phase,
    required this.onRetry,
    required this.onShowNewer,
  });

  final CircleFeedSnapshotPhase phase;
  final VoidCallback onRetry;
  final VoidCallback onShowNewer;

  @override
  Widget build(BuildContext context) {
    return switch (phase) {
      CircleFeedSnapshotPhase.updating => IgnorePointer(
          child: _BannerChip(
            key: PracticeCircleFeedScreen.snapshotUpdatingKey,
            leading: const SizedBox(
              width: 12,
              height: 12,
              child: CircularProgressIndicator(
                strokeWidth: 1.6,
                color: AppColors.onBackgroundSecondary,
              ),
            ),
            label: '更新中',
            emphasized: false,
          ),
        ),
      CircleFeedSnapshotPhase.failed => _BannerChip(
          key: PracticeCircleFeedScreen.snapshotFailedKey,
          leading: const Icon(
            Icons.refresh_rounded,
            size: 16,
            color: AppColors.onBackgroundPrimary,
          ),
          label: '更新失敗，點一下重試',
          emphasized: false,
          onTap: onRetry,
        ),
      CircleFeedSnapshotPhase.newer => _BannerChip(
          key: PracticeCircleFeedScreen.newerKey,
          leading: const Icon(
            Icons.arrow_upward_rounded,
            size: 16,
            color: Colors.white,
          ),
          label: '有新動態',
          emphasized: true,
          onTap: onShowNewer,
        ),
    };
  }
}

/// 浮著的小圓角提示：[emphasized] 的用品牌橘底白字（可以點的「有新動態」），其他用淡色底。
class _BannerChip extends StatelessWidget {
  const _BannerChip({
    super.key,
    required this.leading,
    required this.label,
    required this.emphasized,
    this.onTap,
  });

  final Widget leading;
  final String label;
  final bool emphasized;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final foreground =
        emphasized ? Colors.white : AppColors.onBackgroundPrimary;
    final chip = DecoratedBox(
      decoration: BoxDecoration(
        color: emphasized ? AppColors.ctaStart : AppColors.brandSurface,
        borderRadius: BorderRadius.circular(999),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.20),
            blurRadius: 8,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            leading,
            const SizedBox(width: 6),
            Text(
              label,
              style: AppTypography.caption.copyWith(
                color: foreground,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ),
      ),
    );
    final tap = onTap;
    return Semantics(
      button: tap != null,
      liveRegion: true,
      label: label,
      excludeSemantics: true,
      onTap: tap,
      child: tap == null
          ? chip
          : GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: tap,
              child: chip,
            ),
    );
  }
}

/// 右上角的「⋯」（PR-8d）：server 開了回報與靜音才放，裡面是「已靜音」（靜音的帳號與話題，
/// 一個個取消）。
class _FeedMoreMenu extends StatelessWidget {
  const _FeedMoreMenu();

  @override
  Widget build(BuildContext context) {
    return PopupMenuButton<_FeedMenuAction>(
      key: PracticeCircleFeedScreen.moreKey,
      tooltip: '更多',
      icon: const Icon(
        Icons.more_horiz_rounded,
        color: AppColors.onBackgroundPrimary,
      ),
      onSelected: (action) {
        switch (action) {
          case _FeedMenuAction.muted:
            openCircleMuted(context);
        }
      },
      itemBuilder: (_) => const [
        PopupMenuItem(
          key: PracticeCircleFeedScreen.mutedEntryKey,
          value: _FeedMenuAction.muted,
          child: Row(
            children: [
              Icon(Icons.volume_off_rounded),
              SizedBox(width: 8),
              Text('已靜音'),
            ],
          ),
        ),
      ],
    );
  }
}

enum _FeedMenuAction { muted }

/// 熱門話題列（為你推薦）。目前篩的話題就算掉出熱門也留著，才點得回「全部」。
class _TrendingRow extends StatelessWidget {
  const _TrendingRow({
    required this.topics,
    required this.selected,
    required this.onSelected,
  });

  final List<CircleTrendingTopic> topics;
  final CircleTrendingTopic? selected;
  final ValueChanged<CircleTrendingTopic> onSelected;

  @override
  Widget build(BuildContext context) {
    final current = selected;
    final shown = [
      ...topics,
      if (current != null && !topics.any((t) => t.topic == current.topic))
        current,
    ];
    return SizedBox(
      key: PracticeCircleFeedScreen.trendingKey,
      height: 40,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 4),
        children: [
          Center(
            child: Text(
              '熱門',
              style: AppTypography.bodySmall.copyWith(
                color: AppColors.onBackgroundPrimary,
                fontWeight: FontWeight.w800,
              ),
            ),
          ),
          for (final topic in shown) ...[
            const SizedBox(width: 8),
            Center(
              child: BrandChoiceChip(
                key: ValueKey('circle-topic-${topic.topic}'),
                label: '#${topic.label}',
                selected: topic.topic == current?.topic,
                onTap: () => onSelected(topic),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// 一個查詢的內容：載入中／錯誤／空／列表。
class _CircleFeedBody extends StatelessWidget {
  const _CircleFeedBody({
    required this.query,
    required this.feed,
    required this.state,
    required this.moderation,
    required this.now,
    required this.dmProfileIds,
    required this.onRetry,
    required this.onLoadMore,
    required this.onContinue,
    required this.onOpenPost,
    required this.onOpenAuthor,
    required this.onDm,
    this.onMore,
    this.primary,
    required this.onLockedAction,
  });

  final CircleFeedQuery query;
  final AsyncValue<CircleFeedState> feed;

  /// 首頁列表是 true：不分平台都用這個路由的主要捲動控制器（[PrimaryScrollController]）。PR-10b 換成新的一頁時捲回
  /// 最上面捲的是它；iPhone 點狀態列回頂也是捲它，同 main（#238 主審第 1 輪 P2：PR-10b 原本給首頁自己的控制器，點
  /// 狀態列就捲不到）。其他查詢是 null，照 main 的預設（手機上一樣用它）。
  final bool? primary;

  /// 點到先停用的按鈕（PR-10b）：跳一行提示。
  final void Function(CircleFeedSnapshotPhase? phase) onLockedAction;

  /// 可以顯示的內容（[circleFeedStateFor]）；null＝還沒有目前帳號的內容。
  final CircleFeedState? state;

  /// 這次在 App 裡靜音的（PR-8d，目前帳號的）：顯示前拿掉。
  final CircleModerationState moderation;
  final DateTime now;

  /// 可以私訊的她（只有載好的、目前帳號的圖鑑）。
  final Set<String> dmProfileIds;
  final Future<void> Function() onRetry;

  /// 底部自動載入下一頁。
  final Future<void> Function() onLoadMore;

  /// 使用者點「繼續載入」或「再試」（自動載入暫停、或上次失敗時）。
  final Future<void> Function() onContinue;

  /// 點貼文：進串詳情。
  final void Function(CirclePost post) onOpenPost;

  /// 點頭像或名字：進個人頁。
  final void Function(CircleAuthor author) onOpenAuthor;
  final void Function(CirclePost post) onDm;

  /// 貼文的「⋯」（回報與靜音，PR-8d）；null＝server 沒開，不放。
  final void Function(CirclePost post)? onMore;

  @override
  Widget build(BuildContext context) {
    // 錯誤優先於「有舊資料」：連不上就要講，不能靜靜顯示過期的一屏（同舊畫面）。
    if (feed.hasError && !feed.isLoading) {
      return PracticeMomentsMessage(
        stateKey: PracticeCircleFeedScreen.errorKey,
        retryKey: PracticeCircleFeedScreen.retryKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，動態先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: onRetry,
      );
    }
    final state = this.state;
    if (state == null) {
      // 第一頁還沒回來：畫跟貼文同樣排版的輪廓，不放沙漏（首頁載入優化規格 v2 第 4.4 節）。
      return const CircleFeedSkeleton(
        stateKey: PracticeCircleFeedScreen.loadingKey,
      );
    }
    // 這次靜音的帳號與話題的貼文先拿掉（PR-8d）。
    final items = circleVisibleFeedPosts(state.items, moderation);
    // 第一頁全被過濾掉、但還有下一頁時（例如最新的 40 則都是沒開的領域，或都是剛靜音的帳號），
    // 不說「沒有動態」，照樣走列表，讓底部自動往下讀（預審 P3）。
    if (items.isEmpty && !state.hasMore && state.refreshAfterMs != null) {
      // 第一頁確實是空的，server 也把補文排進了背景：等自動補查回來（載入優化規格第 5 節）。server 只
      // 說排進了背景、不保證真的寫得出來，所以說「正在確認」，不說「準備中」。補查做完、被取消，或
      // 讀不到，就回到下面的空畫面。
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleFeedScreen.checkingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在確認有沒有新動態…',
        message: '過幾秒會自己再看一次。',
      );
    }
    if (items.isEmpty && !state.hasMore) {
      final (title, message) = switch (query) {
        (tab: CircleFeedTab.following, topic: _) => (
            '追蹤中還沒有動態',
            '這裡只會出現你已經抽到的角色，去圖鑑多認識幾位吧。',
          ),
        (tab: CircleFeedTab.forYou, topic: null) => (
            '最近 7 天還沒有動態',
            '晚點再下拉重整看看。',
          ),
        _ => ('這個話題最近 7 天沒有貼文', '再點一次話題就會回到全部。'),
      };
      return PracticeMomentsMessage(
        stateKey: PracticeCircleFeedScreen.emptyKey,
        icon: Icons.filter_drama_outlined,
        title: title,
        message: message,
      );
    }

    return ListView.separated(
      // 每個查詢自己的捲動位置：切分頁再切回來停在原處。
      key: PageStorageKey<String>(
        'circle-list-${query.tab.wireName}-${query.topic ?? 'all'}',
      ),
      primary: primary,
      // 下拉重整需要永遠可捲動，否則貼文不滿一屏時拉不動。
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      itemCount: items.length + 1,
      separatorBuilder: (_, __) => const PracticeMomentDivider(),
      itemBuilder: (context, index) {
        if (index == items.length) {
          if (!state.hasMore) return const CircleEndOfList();
          // 畫的全是手機上存的首頁（PR-10b）或記憶體裡的第一頁（PR-10c）：還沒讀到新的不往下翻（v1.1 第 6.2 節第 6
          // 點）。更新中照樣轉圈，更新失敗就不放（頂端有重試）。
          if (state.showingSnapshot) {
            return state.snapshotPhase == CircleFeedSnapshotPhase.updating
                ? CircleLoadMoreFooter(
                    loading: true,
                    failed: false,
                    paused: false,
                    onLoadMore: onLoadMore,
                    onContinue: onContinue,
                  )
                : const SizedBox.shrink();
          }
          return CircleLoadMoreFooter(
            loading: state.loadingMore,
            failed: state.loadMoreFailed,
            paused: state.autoLoadPaused,
            onLoadMore: onLoadMore,
            onContinue: onContinue,
          );
        }
        final post = items[index];
        final phase = state.snapshotPhase;
        return CirclePostTile(
          post: post,
          now: now,
          owner: state.owner,
          likeable: state.features.likes && post.canLike,
          onTap: () => onOpenPost(post),
          onAuthorTap: () => onOpenAuthor(post.author),
          onDm: circlePostShowsDm(post, dmProfileIds) ? () => onDm(post) : null,
          onMore: onMore == null ? null : () => onMore!(post),
          onLockedAction: state.actionsLocked(post.key)
              ? () => onLockedAction(phase)
              : null,
        );
      },
    );
  }
}
