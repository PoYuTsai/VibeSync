// 串詳情的留言樹（規格 14.1、14.2 的 CircleCommentNode）。
//
// - 最多兩層縮排：直接留在貼文底下的是第一層，回覆它的是第二層；更深的攤平在第二層，
//   前面標「回覆 @名字」，讀得出在回誰。
// - 第二層左邊有一條連接線，對齊第一層頭像的中線；相鄰的回覆連成一條。
// - 同一則底下的回覆超過 [kCircleRepliesShownBeforeExpand] 則時，先收起來，點「查看另外
//   N 則回覆」再展開。
// - 點頭像或名字進個人頁。server 開了按讚、這則貼文也收按讚時，留言可以按讚（PR-8a）；
//   不然讚數只顯示。
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../../domain/entities/practice_moment_relative_time.dart';
import '../../data/providers/practice_circle_likes_provider.dart';
import 'circle_author_avatar.dart';
import 'circle_like_button.dart';
import 'circle_post_tile.dart';

/// 留言的頭像直徑。
const double kCircleCommentAvatarSize = 28;

/// 第二層比第一層往右縮的距離：一個頭像加間距，頭像對齊第一層的文字。
const double kCircleCommentIndent = kCircleCommentAvatarSize + 8;

/// 第二層連接線的寬度。
const double kCircleThreadLineWidth = 1.5;

/// 一則留言底下先顯示幾則回覆，其餘收起來。
const int kCircleRepliesShownBeforeExpand = 3;

/// 攤平後的一列：留言本身、第幾層（0 或 1），以及攤平時要標的回覆對象。
class CircleCommentRow {
  const CircleCommentRow({
    required this.comment,
    required this.depth,
    this.replyTo,
  });

  final CircleComment comment;

  /// 0＝直接留在貼文底下；1＝回覆（含攤平上來的更深回覆）。
  final int depth;

  /// 攤平上來的回覆：它原本回的是誰（第三層以後才有）。
  final CircleAuthor? replyTo;
}

/// 一則第一層留言與它底下的回覆（已經攤平成第二層）。
class CircleCommentGroup {
  const CircleCommentGroup({required this.root, required this.replies});

  final CircleComment root;
  final List<CircleCommentRow> replies;
}

/// 把一串留言組成「第一層＋攤平的回覆」。回覆對象不在這串裡的留言不顯示（server 已經
/// 過濾，這裡再防一次）。順序：第一層照編號，每一則底下照深度優先、同層照編號。
List<CircleCommentGroup> circleCommentGroups(List<CircleComment> comments) {
  final byN = {for (final c in comments) c.n: c};
  final children = <int, List<CircleComment>>{};
  for (final comment in comments) {
    final parent = comment.parentN;
    if (parent == null || !byN.containsKey(parent)) continue;
    children.putIfAbsent(parent, () => []).add(comment);
  }
  for (final list in children.values) {
    list.sort((a, b) => a.n.compareTo(b.n));
  }
  final roots = comments.where((c) => c.parentN == null).toList()
    ..sort((a, b) => a.n.compareTo(b.n));
  // 每個編號只放一次：編號重複或繞圈的壞資料不會無限遞迴（[parseCircleComments] 已經
  // 擋掉，這裡再防一次）。
  final placed = <int>{for (final root in roots) root.n};
  final groups = <CircleCommentGroup>[];
  for (final root in roots) {
    final rows = <CircleCommentRow>[];
    // [level]：這一輪加進來的留言原本在第幾層（第一層是 root）。第二層縮排一次就讀得出
    // 在回誰；第三層以後攤平在第二層，要標回覆對象。
    void walk(CircleComment parent, int level) {
      for (final child in children[parent.n] ?? const <CircleComment>[]) {
        if (!placed.add(child.n)) continue;
        rows.add(CircleCommentRow(
          comment: child,
          depth: 1,
          replyTo: level >= 3 ? parent.author : null,
        ));
        walk(child, level + 1);
      }
    }

    walk(root, 2);
    groups.add(CircleCommentGroup(root: root, replies: rows));
  }
  return groups;
}

class CircleCommentTree extends StatefulWidget {
  const CircleCommentTree({
    super.key,
    required this.comments,
    required this.now,
    required this.onAuthorTap,
    this.likeable = false,
  });

  final List<CircleComment> comments;
  final DateTime now;
  final void Function(CircleAuthor author) onAuthorTap;

  /// 留言可以按讚：呼叫端在 server 開了按讚、這則貼文也收按讚時才傳 true。
  final bool likeable;

  @override
  State<CircleCommentTree> createState() => _CircleCommentTreeState();
}

class _CircleCommentTreeState extends State<CircleCommentTree> {
  /// 已經展開全部回覆的第一層留言（編號）。
  final Set<int> _expanded = <int>{};

  @override
  Widget build(BuildContext context) {
    final groups = circleCommentGroups(widget.comments);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final group in groups) ..._group(group),
      ],
    );
  }

  List<Widget> _group(CircleCommentGroup group) {
    final expanded = _expanded.contains(group.root.n);
    final hidden = group.replies.length - kCircleRepliesShownBeforeExpand;
    final shown = expanded || hidden <= 0
        ? group.replies
        : group.replies.take(kCircleRepliesShownBeforeExpand).toList();
    return [
      _CommentNode(
        row: CircleCommentRow(comment: group.root, depth: 0),
        now: widget.now,
        onAuthorTap: widget.onAuthorTap,
        likeable: widget.likeable,
      ),
      for (final row in shown)
        _CommentNode(
          row: row,
          now: widget.now,
          onAuthorTap: widget.onAuthorTap,
          likeable: widget.likeable,
        ),
      if (!expanded && hidden > 0)
        Padding(
          padding: const EdgeInsets.only(
            left: 16 + kCircleCommentIndent,
            bottom: 8,
          ),
          child: Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              key: ValueKey('circle-more-replies-${group.root.n}'),
              onPressed: () => setState(() => _expanded.add(group.root.n)),
              style: TextButton.styleFrom(
                foregroundColor: AppColors.onBackgroundSecondary,
                visualDensity: VisualDensity.compact,
              ),
              child: Text('查看另外 $hidden 則回覆'),
            ),
          ),
        ),
    ];
  }
}

/// 螢幕閱讀器念的一則留言：誰（她多一個「已抽到」）、什麼時候、回誰（攤平上來的才有）、
/// 內文、讚數。整則是一個元素，念得出誰說了什麼（預審 P2）。可以按讚時讚數照畫面顯示的
/// （[likes]），按過讚的多念一句。
String circleCommentSemanticsLabel(
  CircleCommentRow row,
  DateTime now, {
  int? likes,
  bool liked = false,
}) {
  final comment = row.comment;
  final author = comment.author;
  final replyTo = row.replyTo;
  final who = [
    author.displayName,
    if (author.isHer) CircleDrawnBadge.label,
    momentRelativeLabel(comment.postedAt, now),
    if (replyTo != null) '回覆 ${replyTo.displayName}',
  ].join('，');
  final likeText = '${likes ?? comment.likes} 個讚${liked ? '，你按過讚' : ''}';
  return '$who：${comment.body}。$likeText';
}

class _CommentNode extends StatelessWidget {
  const _CommentNode({
    required this.row,
    required this.now,
    required this.onAuthorTap,
    required this.likeable,
  });

  final CircleCommentRow row;
  final DateTime now;
  final void Function(CircleAuthor author) onAuthorTap;
  final bool likeable;

  @override
  Widget build(BuildContext context) {
    if (!likeable) return _node(context, likeAction: null);
    // 可以按讚：讚數、愛心與念的內容都照三個畫面共用的按讚狀態。
    return Consumer(
      builder: (context, ref, _) {
        final comment = row.comment;
        final likes = ref.watch(practiceCircleLikesProvider);
        final liked = likes.likedFor(
          comment.key,
          serverLiked: comment.likedByMe,
          readAt: comment.likesReadAt,
        );
        return _node(
          context,
          likeAction: (
            liked: liked,
            count: likes.likesFor(
              comment.key,
              serverLiked: comment.likedByMe,
              serverLikes: comment.likes,
              readAt: comment.likesReadAt,
            ),
            toggle: () => circleLikeTapped(
                  context,
                  ref,
                  targetKey: comment.key,
                  kind: CircleLikeTargetKind.comment,
                  serverLiked: comment.likedByMe,
                  readAt: comment.likesReadAt,
                ),
          ),
        );
      },
    );
  }

  /// [likeAction] 是 null＝讚數只顯示。
  Widget _node(
    BuildContext context, {
    required ({bool liked, int count, VoidCallback toggle})? likeAction,
  }) {
    final comment = row.comment;
    final author = comment.author;
    final secondary = AppColors.onBackgroundSecondary.withValues(alpha: 0.72);
    void openAuthor() => onAuthorTap(author);
    final node = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: openAuthor,
          child: CircleAuthorAvatar(
            author: author,
            size: kCircleCommentAvatarSize,
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: openAuthor,
                // 放大字級或窄螢幕時換行，不擠爆：名字太長就截斷，標記與時間掉到下一行。
                child: Wrap(
                  spacing: 6,
                  runSpacing: 2,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      author.displayName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.bodySmall.copyWith(
                        color: AppColors.onBackgroundPrimary,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    if (author.isHer) const CircleDrawnBadge(),
                    Text(
                      '· ${momentRelativeLabel(comment.postedAt, now)}',
                      style: AppTypography.caption.copyWith(color: secondary),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 2),
              Text.rich(
                TextSpan(
                  children: [
                    if (row.replyTo != null)
                      // 只是資訊、不能點：用中性色，橘色留給動作（DESIGN.md §1）。
                      TextSpan(
                        text: '回覆 @${row.replyTo!.displayName}  ',
                        style: AppTypography.bodySmall.copyWith(
                          color: AppColors.onBackgroundSecondary,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    TextSpan(
                      text: comment.body,
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundPrimary,
                        height: 1.45,
                      ),
                    ),
                  ],
                ),
              ),
              if (likeAction != null)
                // 按鈕自己帶 6 的左右、4 的上下內距（點擊範圍）：往左挪回來，愛心仍然對齊
                // 內文；上方的內距取代原本 4 的間隔，愛心的位置跟只顯示讚數時一樣。
                Transform.translate(
                  offset: const Offset(-6, 0),
                  child: CircleLikeButton(
                    targetKey: comment.key,
                    kind: CircleLikeTargetKind.comment,
                    serverLiked: comment.likedByMe,
                    serverLikes: comment.likes,
                    readAt: comment.likesReadAt,
                    iconSize: 14,
                    verticalPadding: 4,
                    color: secondary,
                  ),
                )
              else ...[
                const SizedBox(height: 4),
                Row(
                  children: [
                    Icon(
                      Icons.favorite_border_rounded,
                      size: 14,
                      color: secondary,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      circleCountLabel(comment.likes),
                      style: AppTypography.caption.copyWith(color: secondary),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ],
    );
    final Widget body;
    if (row.depth == 0) {
      body = Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
        child: node,
      );
    } else {
      // 第二層：連接線落在第一層頭像的中線上；上下間距放在線的裡面，相鄰的回覆才連成
      // 一條。頭像仍然縮 [kCircleCommentIndent]。
      const lineLeft =
          16 + kCircleCommentAvatarSize / 2 - kCircleThreadLineWidth / 2;
      const contentLeft = kCircleCommentIndent -
          kCircleCommentAvatarSize / 2 -
          kCircleThreadLineWidth / 2;
      body = Padding(
        padding: const EdgeInsets.only(left: lineLeft, right: 16),
        child: DecoratedBox(
          decoration: BoxDecoration(
            border: Border(
              left: BorderSide(
                color: Colors.white.withValues(alpha: 0.12),
                width: kCircleThreadLineWidth,
              ),
            ),
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(contentLeft, 8, 0, 8),
            child: node,
          ),
        ),
      );
    }
    // 整則一個元素（預審 P2）：念完整的「誰、何時、回誰：內文、讚數」；點兩下進作者的
    // 個人頁（同點頭像或名字）。裡面的頭像、名字與愛心不再各自成為元素：按讚是這個元素的
    // 自訂動作。
    final action = likeAction;
    return Semantics(
      key: ValueKey('circle-comment-${comment.key}'),
      container: true,
      label: action == null
          ? circleCommentSemanticsLabel(row, now)
          : circleCommentSemanticsLabel(
              row,
              now,
              likes: action.count,
              liked: action.liked,
            ),
      excludeSemantics: true,
      onTap: openAuthor,
      onTapHint: '看${author.displayName}的個人頁',
      customSemanticsActions: action == null
          ? null
          : {
              CustomSemanticsAction(label: action.liked ? '收回讚' : '按讚'):
                  action.toggle,
            },
      child: body,
    );
  }
}
