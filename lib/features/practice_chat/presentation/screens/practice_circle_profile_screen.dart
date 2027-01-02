// 生活圈的個人頁（規格 14.1）：`/practice-moments/profile?id=`。
//
// 上面是卡片：頭像、名字（她有「已抽到」）、帳號名、自介、模擬追蹤數；路人與城市帳號標
// 「AI 模擬帳號」（17 第 7 項），已抽到的她有「私訊她」（14.4 雙重保險）。下面是「貼文／
// 回覆」兩個分頁，各自分頁載入（最近 7 天）；點貼文或回覆進串詳情。
//
// 帳號種類看 id 的前綴就知道（`practice_girl_`、`pb_`、`city_`），server 也只收 id，所以
// 路由不帶規格 14.1 寫的 `kind=`。
//
// 唯讀；「你們的互動」等使用者能按讚、留言（PR-7、PR-8）之後才有。
//
// server 開了回報與靜音（卡片帶 `muted`）時，卡片右上角與每則貼文有「⋯」（回報、靜音）；被你靜音的
// 帳號在卡片上有「取消靜音」（PR-8d）。貼文分頁照常列（同 server：話題靜音只管動態）；回覆分頁就地
// 拿掉被靜音帳號的回覆，以及在被靜音帳號的貼文底下的回覆。
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_activity_unread_provider.dart';
import '../../data/providers/practice_circle_likes_provider.dart';
import '../../data/providers/practice_circle_moderation_provider.dart';
import '../../data/providers/practice_circle_providers.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../../domain/entities/practice_moment_relative_time.dart';
import '../circle_navigation.dart';
import '../widgets/circle_author_avatar.dart';
import '../widgets/circle_load_more_footer.dart';
import '../widgets/circle_moderation_menu.dart';
import '../widgets/circle_post_tile.dart';
import '../widgets/circle_subpage_scaffold.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_message.dart';

/// 個人頁卡片的頭像直徑。
const double kCircleProfileAvatarSize = 56;

/// 可以顯示的內容：只有目前登入者載的才算（同 feed 的 `circleFeedStateFor`）。
CircleProfileState? circleProfileStateFor(
  AsyncValue<CircleProfileState> profile,
  String? owner,
) {
  final state = profile.valueOrNull;
  return state != null && state.owner == owner ? state : null;
}

class PracticeCircleProfileScreen extends ConsumerStatefulWidget {
  const PracticeCircleProfileScreen({super.key, required this.authorId});

  /// 路由帶進來的帳號 id（已經 decode）；空的或格式不對（[isCircleAuthorId]）＝網址壞了，
  /// 直接顯示看不到、不打 API。
  final String authorId;

  static const loadingKey = ValueKey('circle-profile-loading');
  static const errorKey = ValueKey('circle-profile-error');
  static const retryKey = ValueKey('circle-profile-retry');
  static const notFoundKey = ValueKey('circle-profile-not-found');
  static const unavailableKey = ValueKey('circle-profile-unavailable');
  static const headerKey = ValueKey('circle-profile-header');
  static const tabsKey = ValueKey('circle-profile-tabs');
  static const aiTagKey = ValueKey('circle-profile-ai-tag');
  static const dmKey = ValueKey('circle-profile-dm');
  static const tabLoadingKey = ValueKey('circle-profile-tab-loading');
  static const tabErrorKey = ValueKey('circle-profile-tab-error');
  static const tabRetryKey = ValueKey('circle-profile-tab-retry');
  static const emptyKey = ValueKey('circle-profile-empty');

  /// 卡片的「⋯」、被靜音時的那一塊與「取消靜音」（PR-8d）。
  static const moreKey = ValueKey('circle-profile-more');
  static const mutedKey = ValueKey('circle-profile-muted');
  static const unmuteKey = ValueKey('circle-profile-unmute');

  static const notFoundTitle = '這個帳號看不到了';
  static const aiTagText = 'AI 模擬帳號';
  static const dmText = '私訊她';
  static const unmuteText = '取消靜音';

  /// 被你靜音時卡片上的說明：她只管生活圈的顯示，私訊照常（Bruce 選定）。
  static String mutedText(CircleAuthor author) => author.isHer
      ? '已靜音：動態與串裡不會出現她的貼文和留言，私訊不受影響。'
      : '已靜音：動態與串裡不會出現這個帳號的貼文和留言。';

  @override
  ConsumerState<PracticeCircleProfileScreen> createState() =>
      _PracticeCircleProfileScreenState();
}

class _PracticeCircleProfileScreenState
    extends ConsumerState<PracticeCircleProfileScreen> {
  CircleProfileTab _tab = CircleProfileTab.posts;

  /// 這次進來看過的分頁：都保持監聽，切回去時沿用已經載到的內容；卡片也能從另一個分頁
  /// 借來顯示，切到還沒載的分頁時頁首不會閃掉。
  final Set<CircleProfileTab> _visited = <CircleProfileTab>{};

  void _selectTab(CircleProfileTab tab) {
    if (tab == _tab) return;
    setState(() => _tab = tab);
  }

  @override
  Widget build(BuildContext context) {
    final authorId = widget.authorId.trim();
    return CircleSubpageScaffold(
      title: '個人頁',
      body: isCircleAuthorId(authorId)
          ? _body(authorId)
          : const _ProfileNotFound(),
    );
  }

  Widget _body(String authorId) {
    _visited.add(_tab);
    // 只在登入者換人時變（token 更新會再送同一個 id）。
    final owner = practiceOwnerId(ref.watch(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
    ));
    late AsyncValue<CircleProfileState> current;
    CircleProfileCard? borrowedCard;
    for (final tab in _visited) {
      final value = ref.watch(
        practiceCircleProfileProvider((authorId: authorId, tab: tab)),
      );
      if (tab == _tab) {
        current = value;
      } else {
        borrowedCard ??= circleProfileStateFor(value, owner)?.card;
      }
    }
    final query = (authorId: authorId, tab: _tab);
    final notifier = ref.read(practiceCircleProfileProvider(query).notifier);
    final visible = circleProfileStateFor(current, owner);

    return RefreshIndicator(
      key: const ValueKey('circle-profile-refresh'),
      color: AppColors.ctaStart,
      backgroundColor: AppColors.brandSurface,
      onRefresh: notifier.refresh,
      child: _content(
        owner: owner,
        current: current,
        visible: visible,
        card: visible?.card ?? borrowedCard,
        notifier: notifier,
      ),
    );
  }

  Widget _content({
    required String? owner,
    required AsyncValue<CircleProfileState> current,
    required CircleProfileState? visible,
    required CircleProfileCard? card,
    required PracticeCircleProfileNotifier notifier,
  }) {
    final failed = current.hasError && !current.isLoading;
    if (card == null && failed) {
      return PracticeMomentsMessage(
        stateKey: PracticeCircleProfileScreen.errorKey,
        retryKey: PracticeCircleProfileScreen.retryKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，個人頁先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: notifier.refresh,
      );
    }
    if (card == null && visible == null) {
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleProfileScreen.loadingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在讀個人頁…',
        message: '馬上就好。',
      );
    }
    if (!failed && visible != null) {
      if (visible.unavailable) {
        return const CircleUnavailableMessage(
          stateKey: PracticeCircleProfileScreen.unavailableKey,
        );
      }
      if (visible.notFound) return const _ProfileNotFound();
    }
    // 未登入（沒有帳號可以讀）：沒有卡片，也沒有內容。
    if (card == null) return const _ProfileNotFound();

    final dmProfileIds = ref.watch(practiceCircleDmProfileIdsProvider);
    // 個人頁的回應沒有 features：server 開了回報與靜音才帶 `muted`（PR-7d）。
    final serverMuted = card.muted;
    final reports = serverMuted != null;
    // 這次在 App 裡靜音的（PR-8d）：只看目前帳號的；server 沒開回報與靜音時不疊（同 server，
    // 預審 P3）。
    final moderation = circleModerationFor(
      ref.watch(practiceCircleModerationProvider),
      owner: owner,
      reports: reports,
    );
    final author = card.author;
    final authorTarget = CircleMuteTarget.author(author.id);
    // 卡片與內容都是 [owner] 讀的（[circleProfileStateFor]）：私訊、「⋯」、取消靜音帶著它，換了帳號就不做
    // （#243）。
    final header = _ProfileHeader(
      card: card,
      onDm: circleAuthorShowsDm(author, dmProfileIds)
          ? () => openCircleDm(context, ref, author.id, owner: owner)
          : null,
      onMore: reports
          ? () => showCircleModerationMenu(
                context,
                ref,
                CircleModerationSubject(
                  author: author,
                  kind: CircleReportTargetKind.account,
                  owner: owner,
                  serverMuted: serverMuted,
                ),
              )
          : null,
      muted: reports && moderation.authorMuted(author.id, server: serverMuted),
      onUnmute: moderation.isPending(authorTarget)
          ? null
          : () => circleSetMuted(
                context,
                ref,
                authorTarget,
                muted: false,
                owner: owner,
              ),
    );
    final tabs = Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
      child: BrandSegmentedButton<CircleProfileTab>(
        key: PracticeCircleProfileScreen.tabsKey,
        segments: const [
          BrandSegment(value: CircleProfileTab.posts, label: '貼文'),
          BrandSegment(value: CircleProfileTab.replies, label: '回覆'),
        ],
        selected: _tab,
        onChanged: _selectTab,
      ),
    );

    // 錯誤優先於「有舊資料」（同 feed）；卡片還在，只有分頁內容換成錯誤。
    final List<Widget> rows;
    if (failed) {
      rows = [_TabError(onRetry: notifier.refresh)];
    } else if (visible == null) {
      rows = const [_TabLoading()];
    } else {
      return _ProfileList(
        tab: _tab,
        header: header,
        tabs: tabs,
        state: visible,
        moderation: moderation,
        dmProfileIds: dmProfileIds,
        onLoadMore: () => notifier.loadMore(),
        onContinue: () => notifier.loadMore(manual: true),
        // 貼文的「⋯」：貼文分頁都是這位的貼文，server 說的靜音照卡片的 `muted`。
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
                    serverMuted: post.author.id == author.id && serverMuted,
                  ),
                )
            : null,
      );
    }
    return ListView(
      key: PageStorageKey<String>('circle-profile-${_tab.wireName}'),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      children: [header, tabs, ...rows],
    );
  }
}

/// 一個分頁載好的內容：卡片、分頁鍵、貼文或回覆、底部載入／到底。
class _ProfileList extends ConsumerWidget {
  const _ProfileList({
    required this.tab,
    required this.header,
    required this.tabs,
    required this.state,
    required this.moderation,
    required this.dmProfileIds,
    required this.onLoadMore,
    required this.onContinue,
    this.onMore,
  });

  final CircleProfileTab tab;
  final Widget header;
  final Widget tabs;
  final CircleProfileState state;

  /// 這次在 App 裡靜音的（PR-8d，目前帳號的）：顯示前拿掉。
  final CircleModerationState moderation;
  final Set<String> dmProfileIds;
  final Future<void> Function() onLoadMore;
  final Future<void> Function() onContinue;

  /// 貼文的「⋯」（回報與靜音）；null＝server 沒開，不放。
  final void Function(CirclePost post)? onMore;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 貼文分頁照常列（只拿掉預覽裡被靜音帳號的留言）；回覆分頁拿掉被靜音帳號的回覆與在他貼文
    // 底下的回覆（同 server）。
    final posts = circleVisibleProfilePosts(state.posts, moderation);
    final replies = circleVisibleProfileReplies(state.replies, moderation);
    final count =
        tab == CircleProfileTab.posts ? posts.length : replies.length;
    // 相對時間的基準取一次，整屏一致。
    final now = clock.now();
    // 第一頁全被過濾掉、但還有下一頁時不說「沒有」，照樣走列表讓底部往下讀（同 feed）。
    final empty = count == 0 && !state.hasMore;
    return ListView.builder(
      // 每個分頁自己的捲動位置。
      key: PageStorageKey<String>('circle-profile-${tab.wireName}'),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      itemCount: 2 + (empty ? 1 : count + 1),
      // 導覽用外層的 context：列表項目捲出畫面就會卸下，私訊回來時還要用得到。
      itemBuilder: (_, index) {
        if (index == 0) return header;
        if (index == 1) return tabs;
        if (empty) return _TabEmpty(tab: tab);
        final i = index - 2;
        if (i == count) {
          return state.hasMore
              ? CircleLoadMoreFooter(
                  loading: state.loadingMore,
                  failed: state.loadMoreFailed,
                  paused: state.autoLoadPaused,
                  onLoadMore: onLoadMore,
                  onContinue: onContinue,
                )
              : const CircleEndOfList();
        }
        final Widget item;
        if (tab == CircleProfileTab.posts) {
          final post = posts[i];
          item = CirclePostTile(
            post: post,
            now: now,
            owner: state.owner,
            // 個人頁的回應沒有 features：canLike 只在 server 開了按讚時才有，它是 true 就
            // 代表可以按（PR-8a）。回覆分頁的貼文沒有 canLike，留言的讚數照舊只顯示。
            likeable: post.canLike,
            onTap: () => openCircleThread(context, post.key),
            // 已經在這位的個人頁：點頭像不再開一次。
            // 個人頁的回應沒有 features：私訊引用開著沒有看動態記下的那一份（PR-9c），還不
            // 知道就當作沒開、照舊進聊天。頁首的「私訊她」沒有貼文，不帶引用。
            onDm: circlePostShowsDm(post, dmProfileIds)
                ? () => openCircleDm(
                      context,
                      ref,
                      post.author.id,
                      owner: state.owner,
                      post: post,
                      dmQuote: ref
                              .read(practiceCircleActivityUnreadProvider)
                              .dmQuote ==
                          true,
                    )
                : null,
            onMore: onMore == null ? null : () => onMore!(post),
          );
        } else {
          final reply = replies[i];
          item = CircleProfileReplyTile(
            reply: reply,
            now: now,
            onTap: () => openCircleThread(context, reply.postKey),
          );
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (i == 0) const PracticeMomentDivider(),
            item,
            const PracticeMomentDivider(),
          ],
        );
      },
    );
  }
}

class _ProfileHeader extends StatelessWidget {
  const _ProfileHeader({
    required this.card,
    required this.onDm,
    this.onMore,
    this.muted = false,
    this.onUnmute,
  });

  final CircleProfileCard card;

  /// null＝不顯示「私訊她」（[circleAuthorShowsDm]）。
  final VoidCallback? onDm;

  /// 卡片右上角的「⋯」（回報這個帳號、靜音）；null＝server 沒開回報與靜音，不放。
  final VoidCallback? onMore;

  /// 你靜音了這個帳號（這次改過的照改過的，沒改過的照卡片的 `muted`）：顯示說明與「取消靜音」。
  final bool muted;

  /// 「取消靜音」；null＝正在送，按鈕停用。
  final VoidCallback? onUnmute;

  @override
  Widget build(BuildContext context) {
    final author = card.author;
    final secondary = AppColors.onBackgroundSecondary.withValues(alpha: 0.78);
    final handle = author.handle;
    final bio = card.bio;
    return Padding(
      key: PracticeCircleProfileScreen.headerKey,
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              CircleAuthorAvatar(
                author: author,
                size: kCircleProfileAvatarSize,
              ),
              const SizedBox(width: 16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            author.displayName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.titleLarge.copyWith(
                              color: AppColors.onBackgroundPrimary,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ),
                        if (author.isHer) ...[
                          const SizedBox(width: 8),
                          const CircleDrawnBadge(),
                        ],
                      ],
                    ),
                    if (handle != null) ...[
                      const SizedBox(height: 2),
                      Text(
                        '@$handle',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTypography.bodySmall.copyWith(color: secondary),
                      ),
                    ],
                  ],
                ),
              ),
              if (onMore != null)
                CircleMoreButton(
                  key: PracticeCircleProfileScreen.moreKey,
                  onPressed: onMore!,
                ),
            ],
          ),
          if (bio != null) ...[
            const SizedBox(height: 12),
            Text(
              bio,
              style: AppTypography.bodyMedium.copyWith(
                color: AppColors.onBackgroundPrimary,
                height: 1.45,
              ),
            ),
          ],
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                '${circleCountLabel(card.followers)} 位追蹤者',
                style: AppTypography.bodySmall.copyWith(color: secondary),
              ),
              if (!author.isHer) const _AiAccountTag(),
            ],
          ),
          if (muted) ...[
            const SizedBox(height: 12),
            _MutedNote(author: author, onUnmute: onUnmute),
          ],
          if (onDm != null) ...[
            const SizedBox(height: 16),
            BrandPrimaryButton(
              key: PracticeCircleProfileScreen.dmKey,
              label: PracticeCircleProfileScreen.dmText,
              icon: Icons.send_rounded,
              verticalPadding: 12,
              onPressed: onDm,
            ),
          ],
        ],
      ),
    );
  }
}

/// 被你靜音的帳號：一行說明與「取消靜音」（PR-8d）。中性色：橘色只留給主要的動作。
class _MutedNote extends StatelessWidget {
  const _MutedNote({required this.author, required this.onUnmute});

  final CircleAuthor author;

  /// null＝正在送，按鈕停用。
  final VoidCallback? onUnmute;

  @override
  Widget build(BuildContext context) {
    final secondary = AppColors.onBackgroundSecondary.withValues(alpha: 0.78);
    return Container(
      key: PracticeCircleProfileScreen.mutedKey,
      padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: Colors.white.withValues(alpha: 0.12)),
      ),
      child: Row(
        children: [
          Icon(Icons.volume_off_rounded, size: 18, color: secondary),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              PracticeCircleProfileScreen.mutedText(author),
              style: AppTypography.bodySmall.copyWith(
                color: secondary,
                height: 1.4,
              ),
            ),
          ),
          const SizedBox(width: 8),
          OutlinedButton(
            key: PracticeCircleProfileScreen.unmuteKey,
            onPressed: onUnmute,
            style: OutlinedButton.styleFrom(
              foregroundColor: AppColors.onBackgroundPrimary,
              side: BorderSide(color: Colors.white.withValues(alpha: 0.24)),
              padding: const EdgeInsets.symmetric(horizontal: 14),
              minimumSize: const Size(0, 36),
              shape: const StadiumBorder(),
            ),
            child: Text(
              PracticeCircleProfileScreen.unmuteText,
              style: AppTypography.bodySmall.copyWith(
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 路人與城市帳號的「AI 模擬帳號」（17 第 7 項）。中性色：橘色只留給動作。
class _AiAccountTag extends StatelessWidget {
  const _AiAccountTag();

  @override
  Widget build(BuildContext context) {
    return Container(
      key: PracticeCircleProfileScreen.aiTagKey,
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: Colors.white.withValues(alpha: 0.16)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            Icons.smart_toy_outlined,
            size: 13,
            color: AppColors.onBackgroundSecondary.withValues(alpha: 0.86),
          ),
          const SizedBox(width: 4),
          Text(
            PracticeCircleProfileScreen.aiTagText,
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary.withValues(alpha: 0.86),
              fontWeight: FontWeight.w700,
              height: 1.2,
            ),
          ),
        ],
      ),
    );
  }
}

/// 回覆分頁的一則：這位的留言，上面帶著它回的那則貼文（作者與開頭）。點了進那則貼文的串。
class CircleProfileReplyTile extends StatelessWidget {
  const CircleProfileReplyTile({
    super.key,
    required this.reply,
    required this.now,
    required this.onTap,
  });

  final CircleProfileReply reply;
  final DateTime now;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final comment = reply.comment;
    final secondary = AppColors.onBackgroundSecondary.withValues(alpha: 0.72);
    return KeyedSubtree(
      key: ValueKey('circle-profile-reply-${comment.key}'),
      // 一則一個元素，照畫面順序念（回誰、時間、原貼文、回覆、讚數）；動作說明放 hint。
      child: Semantics(
        container: true,
        button: true,
        onTapHint: '看這則回覆所在的貼文',
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // 放大字級或窄螢幕時換行，不擠爆。
                Wrap(
                  spacing: 4,
                  runSpacing: 2,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    ExcludeSemantics(
                      child: Icon(Icons.reply_rounded, size: 14, color: secondary),
                    ),
                    Text(
                      '回覆 ${reply.postAuthor.displayName}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.caption.copyWith(
                        color: secondary,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      '· ${momentRelativeLabel(comment.postedAt, now)}',
                      style: AppTypography.caption.copyWith(color: secondary),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.fromLTRB(8, 2, 0, 2),
                  decoration: BoxDecoration(
                    border: Border(
                      left: BorderSide(
                        color: Colors.white.withValues(alpha: 0.16),
                        width: 2,
                      ),
                    ),
                  ),
                  child: Text(
                    reply.postBody,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.bodySmall.copyWith(
                      color: secondary,
                      height: 1.4,
                    ),
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  comment.body,
                  style: AppTypography.bodyMedium.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    height: 1.45,
                  ),
                ),
                const SizedBox(height: 6),
                // 只顯示、不能按（回覆分頁的貼文沒有 canLike）。讚數與愛心照三個畫面共用的
                // 按讚狀態：在串詳情按過讚，回到這裡也一致（預審 P3）。
                Consumer(
                  builder: (context, ref, _) {
                    final likes = ref.watch(practiceCircleLikesProvider);
                    final liked = likes.likedFor(
                      comment.key,
                      serverLiked: comment.likedByMe,
                      readAt: comment.likesReadAt,
                    );
                    final count = likes.likesFor(
                      comment.key,
                      serverLiked: comment.likedByMe,
                      serverLikes: comment.likes,
                      readAt: comment.likesReadAt,
                    );
                    return Semantics(
                      label: '$count 個讚${liked ? '，你按過讚' : ''}',
                      excludeSemantics: true,
                      child: Row(
                        children: [
                          Icon(
                            liked
                                ? Icons.favorite_rounded
                                : Icons.favorite_border_rounded,
                            size: 14,
                            color: liked ? AppColors.ctaStart : secondary,
                          ),
                          const SizedBox(width: 4),
                          Text(
                            circleCountLabel(count),
                            style: AppTypography.caption
                                .copyWith(color: secondary),
                          ),
                        ],
                      ),
                    );
                  },
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _TabLoading extends StatelessWidget {
  const _TabLoading();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      key: PracticeCircleProfileScreen.tabLoadingKey,
      padding: EdgeInsets.symmetric(vertical: 32),
      child: Center(
        child: SizedBox(
          width: 22,
          height: 22,
          child: CircularProgressIndicator(
            strokeWidth: 2.4,
            color: AppColors.ctaStart,
          ),
        ),
      ),
    );
  }
}

class _TabError extends StatelessWidget {
  const _TabError({required this.onRetry});

  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: PracticeCircleProfileScreen.tabErrorKey,
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 0),
      child: Column(
        children: [
          Text(
            '連不上，這一頁先顯示不出來',
            textAlign: TextAlign.center,
            style: AppTypography.bodySmall.copyWith(
              color: AppColors.onBackgroundSecondary.withValues(alpha: 0.78),
            ),
          ),
          const SizedBox(height: 8),
          TextButton(
            key: PracticeCircleProfileScreen.tabRetryKey,
            onPressed: onRetry,
            style: TextButton.styleFrom(foregroundColor: AppColors.ctaStart),
            child: const Text('重試'),
          ),
        ],
      ),
    );
  }
}

class _TabEmpty extends StatelessWidget {
  const _TabEmpty({required this.tab});

  final CircleProfileTab tab;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: PracticeCircleProfileScreen.emptyKey,
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 0),
      child: Text(
        tab == CircleProfileTab.posts ? '最近 7 天還沒有貼文' : '最近 7 天還沒有回覆',
        textAlign: TextAlign.center,
        style: AppTypography.bodySmall.copyWith(
          color: AppColors.onBackgroundSecondary.withValues(alpha: 0.78),
        ),
      ),
    );
  }
}

class _ProfileNotFound extends StatelessWidget {
  const _ProfileNotFound();

  @override
  Widget build(BuildContext context) {
    return const PracticeMomentsMessage(
      stateKey: PracticeCircleProfileScreen.notFoundKey,
      icon: Icons.person_off_outlined,
      title: PracticeCircleProfileScreen.notFoundTitle,
      message: '回到動態看看其他人吧。',
    );
  }
}
