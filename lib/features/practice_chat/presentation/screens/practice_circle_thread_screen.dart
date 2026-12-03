// 生活圈的串詳情（規格 14.1）：`/practice-moments/thread?key=`。
//
// 最上面是貼文本身（不能再點，串預覽關掉），下面是整串已經到時間的留言：最多兩層縮排，
// 更深的攤平成「回覆 @名字」（[CircleCommentTree]）。點頭像或名字進個人頁。
//
// 唯讀：還不能按讚、不能留言（底部回覆框在 PR-8）。可以私訊已抽到的她（不帶引用）。
// 頁首的 AI 揭露固定不捲（17 第 10 項）。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_providers.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../circle_navigation.dart';
import '../widgets/circle_comment_tree.dart';
import '../widgets/circle_post_tile.dart';
import '../widgets/circle_subpage_scaffold.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_message.dart';

/// 可以顯示的內容：只有目前登入者載的才算（同 feed 的 `circleFeedStateFor`）。換帳號
/// 重抓中、或重抓失敗時，Riverpod 會留著前一個帳號的值；那些一律不顯示。
CircleThreadView? circleThreadViewFor(
  AsyncValue<CircleThreadView> thread,
  String? owner,
) {
  final view = thread.valueOrNull;
  return view != null && view.owner == owner ? view : null;
}

class PracticeCircleThreadScreen extends StatelessWidget {
  const PracticeCircleThreadScreen({super.key, required this.postKey});

  /// 路由帶進來的貼文鍵（已經 decode）；空的或格式不對（[isCirclePostKey]）＝網址壞了，
  /// 直接顯示看不到、不打 API。
  final String postKey;

  static const loadingKey = ValueKey('circle-thread-loading');
  static const errorKey = ValueKey('circle-thread-error');
  static const retryKey = ValueKey('circle-thread-retry');
  static const notFoundKey = ValueKey('circle-thread-not-found');
  static const unavailableKey = ValueKey('circle-thread-unavailable');
  static const listKey = ValueKey('circle-thread-list');
  static const noCommentsKey = ValueKey('circle-thread-no-comments');

  static const notFoundTitle = '這則貼文已經看不到了';

  @override
  Widget build(BuildContext context) {
    final key = postKey.trim();
    return CircleSubpageScaffold(
      title: '貼文',
      body: isCirclePostKey(key)
          ? _ThreadBody(postKey: key)
          : const _ThreadNotFound(),
    );
  }
}

class _ThreadBody extends ConsumerWidget {
  const _ThreadBody({required this.postKey});

  final String postKey;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 只在登入者換人時變（token 更新會再送同一個 id）。
    final owner = practiceOwnerId(ref.watch(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
    ));
    final thread = ref.watch(practiceCircleThreadProvider(postKey));
    final notifier = ref.read(practiceCircleThreadProvider(postKey).notifier);

    return RefreshIndicator(
      key: const ValueKey('circle-thread-refresh'),
      color: AppColors.ctaStart,
      backgroundColor: AppColors.brandSurface,
      onRefresh: notifier.refresh,
      child: _content(
        context,
        ref,
        thread,
        circleThreadViewFor(thread, owner),
        notifier,
      ),
    );
  }

  Widget _content(
    BuildContext context,
    WidgetRef ref,
    AsyncValue<CircleThreadView> thread,
    CircleThreadView? visible,
    PracticeCircleThreadNotifier notifier,
  ) {
    // 錯誤優先於「有舊資料」：連不上就要講（同 feed）。
    if (thread.hasError && !thread.isLoading) {
      return PracticeMomentsMessage(
        stateKey: PracticeCircleThreadScreen.errorKey,
        retryKey: PracticeCircleThreadScreen.retryKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，這則貼文先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: notifier.refresh,
      );
    }
    if (visible == null) {
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleThreadScreen.loadingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在讀這則貼文…',
        message: '留言會跟著一起出來。',
      );
    }
    if (visible.unavailable) {
      return const CircleUnavailableMessage(
        stateKey: PracticeCircleThreadScreen.unavailableKey,
      );
    }
    final detail = visible.detail;
    if (visible.notFound || detail == null) return const _ThreadNotFound();

    final post = detail.post;
    // 按讚（PR-8a）：server 開了按讚、這則也收按讚，貼文與留言才可以按。
    final likeable = detail.features.likes && post.canLike;
    final dmProfileIds = ref.watch(practiceCircleDmProfileIdsProvider);
    // 相對時間的基準取一次，整屏一致。
    final now = DateTime.now();
    return ListView(
      key: PracticeCircleThreadScreen.listKey,
      // 下拉重整需要永遠可捲動，否則內容不滿一屏時拉不動。
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        CirclePostTile(
          post: post,
          now: now,
          showPreview: false,
          likeable: likeable,
          onAuthorTap: () => openCircleProfile(context, post.author.id),
          onDm: circlePostShowsDm(post, dmProfileIds)
              ? () => openCircleDm(context, ref, post.author.id)
              : null,
        ),
        const PracticeMomentDivider(),
        if (detail.comments.isEmpty)
          _NoComments(pending: post.threadStatus == CircleThreadStatus.pending)
        else
          CircleCommentTree(
            comments: detail.comments,
            now: now,
            likeable: likeable,
            onAuthorTap: (author) => openCircleProfile(context, author.id),
          ),
      ],
    );
  }
}

class _NoComments extends StatelessWidget {
  const _NoComments({required this.pending});

  /// 串還在長（留言會隨時間出現）。
  final bool pending;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: PracticeCircleThreadScreen.noCommentsKey,
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 0),
      child: Text(
        pending ? '留言還在路上，晚點再來看看。' : '還沒有人留言。',
        textAlign: TextAlign.center,
        style: AppTypography.bodySmall.copyWith(
          color: AppColors.onBackgroundSecondary.withValues(alpha: 0.78),
        ),
      ),
    );
  }
}

class _ThreadNotFound extends StatelessWidget {
  const _ThreadNotFound();

  @override
  Widget build(BuildContext context) {
    return const PracticeMomentsMessage(
      stateKey: PracticeCircleThreadScreen.notFoundKey,
      icon: Icons.visibility_off_outlined,
      title: PracticeCircleThreadScreen.notFoundTitle,
      message: '可能已經超過 7 天，或被收起來了。',
    );
  }
}
