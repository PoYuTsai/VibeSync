// 生活圈的活動頁（規格 14.1；PR-8c）：`/practice-moments/activity`。
//
// 列的是 AI 回你、AI 按你讚，新的在前（server 的 `practice_circle_activity`，規格 8.5 末的
// PR-7e 定案）。打開時第一頁帶 `markSeen`：這次的未讀照標之前的狀態顯示（每一筆前面的點），
// server 記下已讀之後，動態的鈴鐺歸零。點一筆進那一串，捲到 AI 回你的那一則（按讚的捲到
// 被按讚的你的那一則）；那一串看不到時串詳情說「這一串已經看不到了」。
//
// 綁登入者（同其他子頁）：換帳號重抓中、或重抓失敗時，不顯示前一個帳號的活動。頁首的 AI
// 揭露固定不捲（17 第 10 項）。
//
// 還不知道留言開著（直接打開這個網址、這次登入還沒讀過動態）或留言關著時，不送活動的請求，
// 顯示休息中（「回到動態看看」）；動態讀到開著之後，從鈴鐺進來才讀（#162 主審 P1）。
//
// server 本來就不列被靜音的帳號；這次在 App 裡靜音的帳號，已經載入的那幾筆也就地拿掉（PR-8d）。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_activity_provider.dart';
import '../../data/providers/practice_circle_moderation_provider.dart';
import '../../domain/entities/practice_circle_activity.dart';
import '../../domain/entities/practice_moment_relative_time.dart';
import '../circle_navigation.dart';
import '../widgets/circle_author_avatar.dart';
import '../widgets/circle_load_more_footer.dart';
import '../widgets/circle_subpage_scaffold.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_message.dart';

/// 可以顯示的內容：只有目前登入者載的才算（同 feed 的 `circleFeedStateFor`）。
CircleActivityState? circleActivityStateFor(
  AsyncValue<CircleActivityState> activity,
  String? owner,
) {
  final state = activity.valueOrNull;
  return state != null && state.owner == owner ? state : null;
}

/// 一筆的標題：誰、做了什麼。
String circleActivityHeadline(CircleActivityItem item) {
  final name = item.author.displayName;
  return switch (item.kind) {
    CircleActivityKind.reply => '$name回覆了你',
    CircleActivityKind.like => '$name按讚了你的留言',
  };
}

/// 螢幕閱讀器念的一筆：未讀、誰做了什麼、什麼時候、你的那一則、AI 回你的話、在誰的貼文。
/// 整筆是一個元素，照畫面順序念。
String circleActivitySemanticsLabel(CircleActivityItem item, DateTime now) {
  final target = item.target;
  final body = item.body;
  final postAuthor = item.postAuthor;
  return [
    if (item.unread) '未讀',
    circleActivityHeadline(item),
    momentRelativeLabel(item.at, now),
    if (target != null) '你：${target.body}',
    if (body != null) body,
    if (postAuthor != null) '${postAuthor.displayName}的貼文',
  ].join('，');
}

class PracticeCircleActivityScreen extends ConsumerWidget {
  const PracticeCircleActivityScreen({super.key});

  static const loadingKey = ValueKey('circle-activity-loading');
  static const errorKey = ValueKey('circle-activity-error');
  static const retryKey = ValueKey('circle-activity-retry');
  static const emptyKey = ValueKey('circle-activity-empty');
  static const unavailableKey = ValueKey('circle-activity-unavailable');
  static const listKey = ValueKey('circle-activity-list');

  static const emptyTitle = '還沒有活動';
  static const emptyMessage = '有人回你、按你讚的時候，會出現在這裡。';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 只在登入者換人時變（token 更新會再送同一個 id）。
    final owner = practiceOwnerId(ref.watch(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
    ));
    final activity = ref.watch(practiceCircleActivityProvider);
    final notifier = ref.read(practiceCircleActivityProvider.notifier);
    final state = circleActivityStateFor(activity, owner);
    return CircleSubpageScaffold(
      title: '活動',
      body: RefreshIndicator(
        key: const ValueKey('circle-activity-refresh'),
        color: AppColors.ctaStart,
        backgroundColor: AppColors.brandSurface,
        onRefresh: notifier.refresh,
        child: _ActivityBody(
          activity: activity,
          state: state,
          // 只看目前帳號的靜音（換帳號的那一刻不借前一個帳號的）；第一頁說沒開回報與靜音時不疊，
          // 同動態（預審 P3）。server 的活動清單倒是不看這個旗標，照樣排掉靜音的帳號（規格 8.5 末
          // 的 PR-7e 定案，第 2 輪預審 P3）。
          moderation: circleModerationFor(
            ref.watch(practiceCircleModerationProvider),
            owner: owner,
            reports: state?.reports ?? false,
          ),
          onRetry: notifier.refresh,
          onLoadMore: () => notifier.loadMore(),
          onContinue: () => notifier.loadMore(manual: true),
          // 導覽用外層的 context：列表項目捲出畫面就會卸下。
          onOpen: (item) => openCircleThread(
            context,
            item.postKey,
            focus: item.focusKey,
            fromActivity: true,
          ),
        ),
      ),
    );
  }
}

/// 載入中／錯誤／休息中／空／列表。
class _ActivityBody extends StatelessWidget {
  const _ActivityBody({
    required this.activity,
    required this.state,
    required this.moderation,
    required this.onRetry,
    required this.onLoadMore,
    required this.onContinue,
    required this.onOpen,
  });

  final AsyncValue<CircleActivityState> activity;

  /// 可以顯示的內容（[circleActivityStateFor]）；null＝還沒有目前帳號的內容。
  final CircleActivityState? state;

  /// 這次在 App 裡靜音的（PR-8d，目前帳號的）：顯示前拿掉那位的活動。
  final CircleModerationState moderation;
  final Future<void> Function() onRetry;
  final Future<void> Function() onLoadMore;
  final Future<void> Function() onContinue;
  final void Function(CircleActivityItem item) onOpen;

  @override
  Widget build(BuildContext context) {
    // 錯誤優先於「有舊資料」：連不上就要講（同 feed）。
    if (activity.hasError && !activity.isLoading) {
      return PracticeMomentsMessage(
        stateKey: PracticeCircleActivityScreen.errorKey,
        retryKey: PracticeCircleActivityScreen.retryKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，活動先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: onRetry,
      );
    }
    final state = this.state;
    if (state == null) {
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleActivityScreen.loadingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在讀活動…',
        message: '誰回了你、誰按了你的讚，馬上就好。',
      );
    }
    if (state.unavailable) {
      return const CircleUnavailableMessage(
        stateKey: PracticeCircleActivityScreen.unavailableKey,
      );
    }
    final items = circleVisibleActivity(state.items, moderation);
    // 第一頁全被丟掉（壞掉的列、剛靜音的帳號）、但還有下一頁時不說「沒有」，照樣走列表讓底部
    // 往下讀（同 feed）。
    if (items.isEmpty && !state.hasMore) {
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleActivityScreen.emptyKey,
        icon: Icons.notifications_none_rounded,
        title: PracticeCircleActivityScreen.emptyTitle,
        message: PracticeCircleActivityScreen.emptyMessage,
      );
    }

    // 相對時間的基準取一次，整屏一致。
    final now = DateTime.now();
    return ListView.separated(
      key: PracticeCircleActivityScreen.listKey,
      // 下拉重整需要永遠可捲動，否則不滿一屏時拉不動。
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      itemCount: items.length + (state.hasMore ? 1 : 0),
      separatorBuilder: (_, __) => const PracticeMomentDivider(),
      itemBuilder: (context, index) {
        if (index == items.length) {
          return CircleLoadMoreFooter(
            loading: state.loadingMore,
            failed: state.loadMoreFailed,
            paused: state.autoLoadPaused,
            onLoadMore: onLoadMore,
            onContinue: onContinue,
          );
        }
        final item = items[index];
        return CircleActivityTile(
          item: item,
          now: now,
          onTap: () => onOpen(item),
        );
      },
    );
  }
}

/// 活動頁的一筆：未讀的點、頭像、誰做了什麼與時間、你的那一則（讀得到才有）、AI 回你的話
/// （回覆才有）、在誰的貼文。點了進那一串。
class CircleActivityTile extends StatelessWidget {
  const CircleActivityTile({
    super.key,
    required this.item,
    required this.now,
    required this.onTap,
  });

  final CircleActivityItem item;
  final DateTime now;
  final VoidCallback onTap;

  static const double _avatarSize = 40;
  static const double _dotSize = 8;

  @override
  Widget build(BuildContext context) {
    final secondary = AppColors.onBackgroundSecondary.withValues(alpha: 0.72);
    final target = item.target;
    final body = item.body;
    final postAuthor = item.postAuthor;
    return KeyedSubtree(
      key: ValueKey('circle-activity-${item.key}'),
      // 一筆一個元素，照畫面順序念；動作說明放 hint。裡面的字不另外念（excludeSemantics），
      // 點兩下的動作也要掛在這一層（同留言的 `_CommentNode`）。
      child: Semantics(
        container: true,
        button: true,
        label: circleActivitySemanticsLabel(item, now),
        onTap: onTap,
        onTapHint: '看那一串',
        excludeSemantics: true,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 12, 16, 12),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // 未讀的點；已讀的留同樣的寬度，頭像才對齊。
                SizedBox(
                  width: _dotSize,
                  height: _avatarSize,
                  child: item.unread
                      ? Center(
                          child: Container(
                            key: ValueKey('circle-activity-unread-${item.key}'),
                            width: _dotSize,
                            height: _dotSize,
                            decoration: const BoxDecoration(
                              color: AppColors.ctaStart,
                              shape: BoxShape.circle,
                            ),
                          ),
                        )
                      : null,
                ),
                const SizedBox(width: 8),
                CircleAuthorAvatar(author: item.author, size: _avatarSize),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      // 放大字級或窄螢幕時換行，不擠爆。
                      Wrap(
                        spacing: 4,
                        runSpacing: 2,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          Text(
                            circleActivityHeadline(item),
                            style: AppTypography.bodySmall.copyWith(
                              color: AppColors.onBackgroundPrimary,
                              fontWeight: item.unread
                                  ? FontWeight.w800
                                  : FontWeight.w700,
                            ),
                          ),
                          Text(
                            '· ${momentRelativeLabel(item.at, now)}',
                            style: AppTypography.caption
                                .copyWith(color: secondary),
                          ),
                        ],
                      ),
                      if (target != null) ...[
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
                            '你：${target.body}',
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.bodySmall.copyWith(
                              color: secondary,
                              height: 1.4,
                            ),
                          ),
                        ),
                      ],
                      if (body != null) ...[
                        const SizedBox(height: 6),
                        Text(
                          body,
                          maxLines: 3,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.bodyMedium.copyWith(
                            color: AppColors.onBackgroundPrimary,
                            height: 1.45,
                          ),
                        ),
                      ],
                      if (postAuthor != null) ...[
                        const SizedBox(height: 6),
                        Text(
                          '${postAuthor.displayName}的貼文',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.caption
                              .copyWith(color: secondary),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
