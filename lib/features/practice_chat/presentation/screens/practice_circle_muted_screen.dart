// 生活圈的「已靜音」頁（規格 8.5 末的 PR-7f 定案；PR-8d）：`/practice-moments/muted`。
//
// 列出你靜音的帳號與話題（server 的 `list_mutes`，都是最近靜音的在前），各有「取消靜音」；
// 取消成功就從清單拿掉，動態、串詳情與個人頁也不再拿掉那位或那個話題的內容（共用的靜音狀態；
// server 篩掉的要重新讀才回來）。名單存在 server，換手機也對得上。
//
// 綁登入者（同其他子頁）：換帳號重抓中、或重抓失敗時，不顯示前一個帳號的清單。頁首的 AI
// 揭露固定不捲（17 第 10 項）。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_moderation_provider.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../widgets/circle_author_avatar.dart';
import '../widgets/circle_subpage_scaffold.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_message.dart';

/// 可以顯示的清單：只有目前登入者載的才算（同活動頁的 `circleActivityStateFor`）。
CircleMuteListState? circleMuteListStateFor(
  AsyncValue<CircleMuteListState> list,
  String? owner,
) {
  final state = list.valueOrNull;
  return state != null && state.owner == owner ? state : null;
}

class PracticeCircleMutedScreen extends ConsumerWidget {
  const PracticeCircleMutedScreen({super.key});

  static const loadingKey = ValueKey('circle-muted-loading');
  static const errorKey = ValueKey('circle-muted-error');
  static const retryKey = ValueKey('circle-muted-retry');
  static const emptyKey = ValueKey('circle-muted-empty');
  static const unavailableKey = ValueKey('circle-muted-unavailable');
  static const listKey = ValueKey('circle-muted-list');

  static const title = '已靜音';
  static const emptyTitle = '沒有靜音任何帳號或話題';
  static const emptyMessage = '在貼文或留言的「⋯」可以靜音，之後會列在這裡，也能在這裡取消。';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 只在登入者換人時變（token 更新會再送同一個 id）。
    final owner = practiceOwnerId(ref.watch(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
    ));
    final list = ref.watch(practiceCircleMuteListProvider);
    final notifier = ref.read(practiceCircleMuteListProvider.notifier);
    final moderation = ref.watch(practiceCircleModerationProvider);
    return CircleSubpageScaffold(
      title: title,
      body: RefreshIndicator(
        key: const ValueKey('circle-muted-refresh'),
        color: AppColors.ctaStart,
        backgroundColor: AppColors.brandSurface,
        onRefresh: notifier.refresh,
        child: _MutedBody(
          list: list,
          state: circleMuteListStateFor(list, owner),
          // 正在送的只看目前帳號的（換帳號的那一刻不借前一個帳號的狀態）。
          isPending: (target) =>
              moderation.owner == owner && moderation.isPending(target),
          onRetry: notifier.refresh,
          // 畫面上的清單是 [owner] 的（[circleMuteListStateFor]）：換了帳號就不送（#243）。
          onUnmute: (target) => _unmute(context, ref, target, owner),
        ),
      ),
    );
  }

  /// 取消靜音一筆，結果在畫面下方跳一句（同選單的靜音）。
  static Future<void> _unmute(
    BuildContext context,
    WidgetRef ref,
    CircleMuteTarget target,
    String? owner,
  ) async {
    // 等的期間這一列可能被拿掉、頁面也可能關掉：在等之前拿好。
    final messenger = ScaffoldMessenger.maybeOf(context);
    final notifier = ref.read(practiceCircleMuteListProvider.notifier);
    final feedback = await notifier.unmute(target, owner: owner);
    if (feedback == null || messenger == null) return;
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(feedback.message)));
  }
}

/// 載入中／錯誤／休息中／空／清單。
class _MutedBody extends StatelessWidget {
  const _MutedBody({
    required this.list,
    required this.state,
    required this.isPending,
    required this.onRetry,
    required this.onUnmute,
  });

  final AsyncValue<CircleMuteListState> list;

  /// 可以顯示的清單（[circleMuteListStateFor]）；null＝還沒有目前帳號的清單。
  final CircleMuteListState? state;
  final bool Function(CircleMuteTarget target) isPending;
  final Future<void> Function() onRetry;
  final void Function(CircleMuteTarget target) onUnmute;

  @override
  Widget build(BuildContext context) {
    // 錯誤優先於「有舊資料」：連不上就要講（同活動頁）。
    if (list.hasError && !list.isLoading) {
      return PracticeMomentsMessage(
        stateKey: PracticeCircleMutedScreen.errorKey,
        retryKey: PracticeCircleMutedScreen.retryKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，清單先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: onRetry,
      );
    }
    final state = this.state;
    if (state == null) {
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleMutedScreen.loadingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在讀清單…',
        message: '你靜音的帳號與話題，馬上就好。',
      );
    }
    // 回報與靜音關著（或 server 還沒有這份清單）：同其他子頁，不給重試。
    if (state.unavailable) {
      return const CircleUnavailableMessage(
        stateKey: PracticeCircleMutedScreen.unavailableKey,
      );
    }
    final authors = state.list.authors;
    final topics = state.list.topics;
    if (authors.isEmpty && topics.isEmpty) {
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleMutedScreen.emptyKey,
        icon: Icons.volume_up_rounded,
        title: PracticeCircleMutedScreen.emptyTitle,
        message: PracticeCircleMutedScreen.emptyMessage,
      );
    }
    return ListView(
      key: PracticeCircleMutedScreen.listKey,
      // 下拉重整需要永遠可捲動，否則不滿一屏時拉不動。
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        if (authors.isNotEmpty) ...[
          const _SectionHeader('帳號'),
          for (final author in authors) ...[
            _MutedRow(
              key: ValueKey('circle-muted-author-${author.id}'),
              target: CircleMuteTarget.author(author.id),
              leading: CircleAuthorAvatar(author: author, size: 40),
              title: author.displayName,
              subtitle: author.handle == null ? null : '@${author.handle}',
              pending: isPending(CircleMuteTarget.author(author.id)),
              onUnmute: onUnmute,
            ),
            const PracticeMomentDivider(),
          ],
        ],
        if (topics.isNotEmpty) ...[
          const _SectionHeader('話題'),
          for (final topic in topics) ...[
            _MutedRow(
              key: ValueKey('circle-muted-topic-${topic.topic}'),
              target: CircleMuteTarget.topic(topic.topic),
              leading: const _TopicIcon(),
              title: topic.label,
              pending: isPending(CircleMuteTarget.topic(topic.topic)),
              onUnmute: onUnmute,
            ),
            const PracticeMomentDivider(),
          ],
        ],
      ],
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader(this.label);

  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 4),
      child: Semantics(
        header: true,
        child: Text(
          label,
          style: AppTypography.caption.copyWith(
            color: AppColors.onBackgroundSecondary.withValues(alpha: 0.72),
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
    );
  }
}

/// 話題列的圖示（話題沒有頭像）。
class _TopicIcon extends StatelessWidget {
  const _TopicIcon();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 40,
      height: 40,
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        shape: BoxShape.circle,
      ),
      child: const Icon(
        Icons.tag_rounded,
        size: 20,
        color: AppColors.onBackgroundSecondary,
      ),
    );
  }
}

/// 一列：頭像或話題圖示、名字、「取消靜音」。正在送的那一列按鈕停用。
class _MutedRow extends StatelessWidget {
  const _MutedRow({
    super.key,
    required this.target,
    required this.leading,
    required this.title,
    this.subtitle,
    required this.pending,
    required this.onUnmute,
  });

  final CircleMuteTarget target;
  final Widget leading;
  final String title;
  final String? subtitle;
  final bool pending;
  final void Function(CircleMuteTarget target) onUnmute;

  @override
  Widget build(BuildContext context) {
    final subtitle = this.subtitle;
    final kind = target.isTopic ? 'topic' : 'author';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 12, 10),
      child: Row(
        children: [
          // 頭像與名字合成一個元素念（按鈕另外念）。
          Expanded(
            child: MergeSemantics(
              child: Row(
                children: [
                  ExcludeSemantics(child: leading),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.bodyMedium.copyWith(
                            color: AppColors.onBackgroundPrimary,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        if (subtitle != null)
                          Text(
                            subtitle,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.caption.copyWith(
                              color: AppColors.onBackgroundSecondary
                                  .withValues(alpha: 0.72),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(width: 8),
          OutlinedButton(
            key: ValueKey('circle-muted-unmute-$kind-${target.value}'),
            onPressed: pending ? null : () => onUnmute(target),
            style: OutlinedButton.styleFrom(
              foregroundColor: AppColors.onBackgroundPrimary,
              side: BorderSide(color: Colors.white.withValues(alpha: 0.24)),
              padding: const EdgeInsets.symmetric(horizontal: 14),
              minimumSize: const Size(0, 36),
              shape: const StadiumBorder(),
            ),
            child: Text(
              '取消靜音',
              semanticsLabel: '取消靜音$title',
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
