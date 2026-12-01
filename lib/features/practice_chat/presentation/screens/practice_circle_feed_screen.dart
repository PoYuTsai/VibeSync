// 「她們的動態」生活圈 feed（規格 14.1）。
//
// 同一條路由 `/practice-moments`：server 有生活圈就走這個畫面；沒有（舊 server、旗標關，
// 新 mode 回 400 `invalid_mode`）就退回舊的 [PracticeMomentsScreen]（14.5）。
//
// 版面照 UI 規格頁的 mockup：頁首 AI 揭露（固定、不跟著捲）→ 分頁「追蹤中／為你推薦」
// （預設為你推薦）→ 熱門話題列（只在為你推薦）→ Threads 版面的貼文列表，捲到底自動
// 載入下一頁，最近 7 天看完時顯示「你已經看完最近 7 天了」。
//
// 這一版唯讀：貼文不能點（串詳情與個人頁在下一張 PR），按讚與留言也還沒有。唯一的動作
// 是私訊已抽到的她，以及點開爆文的梗圖。第一次進來時跳一張說明卡（3.5）。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_providers.dart';
import '../../data/repositories/practice_circle_intro_store.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../widgets/circle_intro_sheet.dart';
import '../widgets/circle_post_tile.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_ai_disclosure.dart';
import '../widgets/practice_moments_message.dart';
import 'practice_moments_screen.dart';

/// 為你推薦、不篩話題：熱門話題列的來源（篩了話題之後，那一頁的熱門只剩那個話題）。
const CircleFeedQuery _forYouAll = (tab: CircleFeedTab.forYou, topic: null);

/// 可以顯示的內容：只有目前登入者載的才算（#138 主審第 1 輪 P1）。換帳號重抓中、或重抓
/// 失敗時，Riverpod 會留著前一個帳號的值；那些一律不顯示，畫面當成還在載入。
CircleFeedState? circleFeedStateFor(
  AsyncValue<CircleFeedState> feed,
  String? owner,
) {
  final state = feed.valueOrNull;
  return state != null && state.owner == owner ? state : null;
}

class PracticeCircleFeedScreen extends ConsumerStatefulWidget {
  const PracticeCircleFeedScreen({super.key});

  static const tabsKey = ValueKey('circle-tabs');
  static const trendingKey = ValueKey('circle-trending');
  static const loadingKey = ValueKey('circle-loading');
  static const emptyKey = ValueKey('circle-empty');
  static const errorKey = ValueKey('circle-error');
  static const retryKey = ValueKey('circle-retry');
  static const endKey = ValueKey('circle-end');
  static const loadMoreKey = ValueKey('circle-load-more');
  static const loadMoreRetryKey = ValueKey('circle-load-more-retry');
  static const loadMoreContinueKey = ValueKey('circle-load-more-continue');

  /// 到底的提示（規格 8.1、17 真機驗收第 1 項）。
  static const endText = '你已經看完最近 7 天了';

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

  @override
  void initState() {
    super.initState();
    _useLegacy = ref
        .read(practiceCircleAvailabilityMemoProvider)
        .recentlyUnavailable(DateTime.now());
  }

  CircleFeedQuery get _query => (
        tab: _tab,
        topic: _tab == CircleFeedTab.forYou ? _topic?.topic : null,
      );

  void _selectTab(CircleFeedTab tab) {
    if (tab == _tab) return;
    setState(() => _tab = tab);
  }

  /// 點同一個話題＝取消篩選。
  void _selectTopic(CircleTrendingTopic topic) {
    setState(() => _topic = topic.topic == _topic?.topic ? null : topic);
  }

  Future<void> _maybeShowIntro() async {
    final store = ref.read(practiceCircleIntroStoreProvider);
    try {
      if (await store.seenVersion() >= kPracticeCircleIntroVersion) return;
    } catch (_) {
      // 讀不到記錄就先不跳：說明卡不擋 feed，下次進來再試。
      return;
    }
    if (!mounted) return;
    await showPracticeCircleIntroSheet(context);
    try {
      // 按鈕、滑掉、點外面都算看過。寫不進去頂多下次再跳一次。
      await store.markSeen(kPracticeCircleIntroVersion);
    } catch (_) {}
  }

  /// 私訊她：跟圖鑑點已抽到的卡一樣進練習聊天（D15：就是一場正常練習）。
  /// 這一版不帶貼文引用（`features.dmQuote` 還是 false，引用在之後的 PR）。
  void _openDm(CirclePost post) {
    final profileId = Uri.encodeQueryComponent(post.author.id);
    context.push('/practice-chat?profileId=$profileId').then((_) {
      // 聊完回來場次可能少了一場，跟圖鑑一樣重新查。
      if (mounted) ref.invalidate(practiceFreeTrialStatusProvider);
    });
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
    late AsyncValue<CircleFeedState> feed;
    var unavailable = false;
    for (final visited in _visited) {
      final value = ref.watch(practiceCircleFeedProvider(visited));
      if (circleFeedStateFor(value, owner)?.unavailable ?? false) {
        unavailable = true;
      }
      if (visited == query) feed = value;
    }
    if (unavailable) {
      // server 沒有生活圈：這次進來都走舊畫面。不在 build 裡 setState，只記下決定。
      _useLegacy = true;
      return const PracticeMomentsScreen();
    }

    final visible = circleFeedStateFor(feed, owner);
    if (!_introChecked && visible != null && !feed.hasError) {
      _introChecked = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _maybeShowIntro();
      });
    }

    final notifier = ref.read(practiceCircleFeedProvider(query).notifier);
    final trending = _tab == CircleFeedTab.forYou
        ? circleFeedStateFor(
              ref.watch(practiceCircleFeedProvider(_forYouAll)),
              owner,
            )?.trending ??
            const <CircleTrendingTopic>[]
        : const <CircleTrendingTopic>[];
    // 相對時間的基準取一次，整屏一致。
    final now = DateTime.now();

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
      ),
      body: BrandPageBackground(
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
                    BrandSegment(value: CircleFeedTab.forYou, label: '為你推薦'),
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
                child: RefreshIndicator(
                  key: const ValueKey('circle-refresh'),
                  color: AppColors.ctaStart,
                  backgroundColor: AppColors.brandSurface,
                  onRefresh: notifier.refresh,
                  child: _CircleFeedBody(
                    query: query,
                    feed: feed,
                    state: visible,
                    now: now,
                    dmProfileIds: ref.watch(practiceCircleDmProfileIdsProvider),
                    onRetry: notifier.refresh,
                    onLoadMore: () => notifier.loadMore(),
                    onContinue: () => notifier.loadMore(manual: true),
                    onDm: _openDm,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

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
    required this.now,
    required this.dmProfileIds,
    required this.onRetry,
    required this.onLoadMore,
    required this.onContinue,
    required this.onDm,
  });

  final CircleFeedQuery query;
  final AsyncValue<CircleFeedState> feed;

  /// 可以顯示的內容（[circleFeedStateFor]）；null＝還沒有目前帳號的內容。
  final CircleFeedState? state;
  final DateTime now;

  /// 可以私訊的她（只有載好的、目前帳號的圖鑑）。
  final Set<String> dmProfileIds;
  final Future<void> Function() onRetry;

  /// 底部自動載入下一頁。
  final Future<void> Function() onLoadMore;

  /// 使用者點「繼續載入」或「再試」（自動載入暫停、或上次失敗時）。
  final Future<void> Function() onContinue;
  final void Function(CirclePost post) onDm;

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
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleFeedScreen.loadingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在讀她們的動態…',
        message: '第一次進來可能要等一下，她們正在寫。',
      );
    }
    // 第一頁全被過濾掉、但還有下一頁時（例如最新的 40 則都是沒開的領域），不說「沒有
    // 動態」，照樣走列表，讓底部自動往下讀（預審 P3）。
    if (state.items.isEmpty && !state.hasMore) {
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

    final items = state.items;
    return ListView.separated(
      // 每個查詢自己的捲動位置：切分頁再切回來停在原處。
      key: PageStorageKey<String>(
        'circle-list-${query.tab.wireName}-${query.topic ?? 'all'}',
      ),
      // 下拉重整需要永遠可捲動，否則貼文不滿一屏時拉不動。
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      itemCount: items.length + 1,
      separatorBuilder: (_, __) => const PracticeMomentDivider(),
      itemBuilder: (context, index) {
        if (index == items.length) {
          return state.hasMore
              ? _LoadMoreFooter(
                  loading: state.loadingMore,
                  failed: state.loadMoreFailed,
                  paused: state.autoLoadPaused,
                  onLoadMore: onLoadMore,
                  onContinue: onContinue,
                )
              : const _EndOfFeed();
        }
        final post = items[index];
        return CirclePostTile(
          post: post,
          now: now,
          onDm: circlePostShowsDm(post, dmProfileIds) ? () => onDm(post) : null,
        );
      },
    );
  }
}

/// 列表底部：出現在畫面附近時自動載入下一頁；失敗時改成點一下重試；連續幾次都沒有新的
/// 貼文時暫停自動載入，改成點一下繼續（#138 主審第 1 輪 P2）。
class _LoadMoreFooter extends StatefulWidget {
  const _LoadMoreFooter({
    required this.loading,
    required this.failed,
    required this.paused,
    required this.onLoadMore,
    required this.onContinue,
  });

  final bool loading;
  final bool failed;
  final bool paused;
  final Future<void> Function() onLoadMore;
  final Future<void> Function() onContinue;

  @override
  State<_LoadMoreFooter> createState() => _LoadMoreFooterState();
}

class _LoadMoreFooterState extends State<_LoadMoreFooter> {
  @override
  void initState() {
    super.initState();
    _maybeLoad();
  }

  @override
  void didUpdateWidget(covariant _LoadMoreFooter oldWidget) {
    super.didUpdateWidget(oldWidget);
    _maybeLoad();
  }

  bool get _canAutoLoad =>
      !widget.loading && !widget.failed && !widget.paused;

  /// 底部被建出來＝快捲到底了（列表只建畫面附近的項目）。下一頁很短、底部還在畫面上
  /// 時，載完會再觸發一次，直到填滿、到底，或連續幾次沒有新貼文而暫停。失敗或暫停後
  /// 不自動重打，等使用者點。
  void _maybeLoad() {
    if (!_canAutoLoad) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _canAutoLoad) widget.onLoadMore();
    });
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.loading && (widget.failed || widget.paused)) {
      return Center(
        child: TextButton(
          key: widget.failed
              ? PracticeCircleFeedScreen.loadMoreRetryKey
              : PracticeCircleFeedScreen.loadMoreContinueKey,
          onPressed: widget.onContinue,
          style: TextButton.styleFrom(foregroundColor: AppColors.ctaStart),
          child: Text(widget.failed ? '載入失敗，點一下再試' : '點一下繼續載入'),
        ),
      );
    }
    return const Padding(
      key: PracticeCircleFeedScreen.loadMoreKey,
      padding: EdgeInsets.symmetric(vertical: 16),
      child: Center(
        child: SizedBox(
          width: 20,
          height: 20,
          child: CircularProgressIndicator(
            strokeWidth: 2,
            color: AppColors.ctaStart,
          ),
        ),
      ),
    );
  }
}

class _EndOfFeed extends StatelessWidget {
  const _EndOfFeed();

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: PracticeCircleFeedScreen.endKey,
      padding: const EdgeInsets.symmetric(vertical: 24),
      child: Text(
        PracticeCircleFeedScreen.endText,
        textAlign: TextAlign.center,
        style: AppTypography.bodySmall.copyWith(
          color: AppColors.onBackgroundSecondary.withValues(alpha: 0.75),
        ),
      ),
    );
  }
}
