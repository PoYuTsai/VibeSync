// 串詳情的留言樹（規格 14.1、14.2 的 CircleCommentNode）。
//
// - 三種樣式（14.2）：全域留言、你的回覆、AI 給你的回覆。你的分支只有你看得到（8.5），你這次
//   送出、server 還沒給回來的也疊在上面（送出中、已送出、沒送出）。
// - 最多兩層縮排：直接留在貼文底下的是第一層，回覆它的是第二層；更深的攤平在第二層，
//   前面標「回覆 @名字」，讀得出在回誰。
// - 第二層左邊有一條連接線，對齊第一層頭像的中線；相鄰的回覆連成一條。
// - 同一則底下的回覆超過 [kCircleRepliesShownBeforeExpand] 則時，先收起來，點「查看另外
//   N 則回覆」再展開。有你參與的那一組一律展開，你的留言與 AI 給你的回覆不會被收起來。
// - 排序（PR-8b，Bruce 2026-12-05 選定）：你直接回貼文的排最上面，接著是你回過的那幾組，其餘
//   照原本的順序（同動態的串預覽）。只看讀進來的分支：送出的當下不換位置，下次打開或重整才
//   排上去。
// - 點頭像或名字進個人頁（你的回覆沒有個人頁）。server 開了按讚、這則貼文也收按讚時，留言與
//   AI 給你的回覆可以按讚（PR-8a、PR-8b）；不然讚數只顯示。開了留言、這則也收留言時，全域留言
//   與 AI 給你的回覆有「回覆」；你自己的回覆沒有（7.3）。
// - 開了回報與靜音時，全域留言與 AI 給你的回覆右上角有「⋯」：回報這則、靜音作者（PR-8d）。
//   螢幕閱讀器走這則的自訂動作。
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../data/providers/practice_circle_likes_provider.dart';
import '../../data/providers/practice_circle_replies_provider.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../../domain/entities/practice_moment_relative_time.dart';
import 'circle_author_avatar.dart';
import 'circle_like_button.dart';
import 'circle_moderation_menu.dart';
import 'circle_post_tile.dart';

/// 留言的頭像直徑。
const double kCircleCommentAvatarSize = 28;

/// 第二層比第一層往右縮的距離：一個頭像加間距，頭像對齊第一層的文字。
const double kCircleCommentIndent = kCircleCommentAvatarSize + 8;

/// 第二層連接線的寬度。
const double kCircleThreadLineWidth = 1.5;

/// 一則留言底下先顯示幾則回覆，其餘收起來。
const int kCircleRepliesShownBeforeExpand = 3;

/// 你的回覆顯示的名字（也是「回覆 @你」）。
const String kCircleMeName = '你';

/// 串裡一則的種類（14.2 的三種樣式）。
enum CircleEntryKind { comment, mine, ai }

/// 串裡的一則：全域留言、server 給的分支節點，或你這次送出、server 還沒給回來的留言。
class CircleThreadEntry {
  const CircleThreadEntry._({
    required this.key,
    required this.kind,
    required this.author,
    required this.body,
    required this.postedAt,
    required this.fromServer,
    this.likes = 0,
    this.likedByMe = false,
    this.likesReadAt = 0,
    this.likedBy,
    this.comment,
    this.outgoing,
  });

  factory CircleThreadEntry.comment(CircleComment comment) {
    return CircleThreadEntry._(
      key: comment.key,
      kind: CircleEntryKind.comment,
      author: comment.author,
      body: comment.body,
      postedAt: comment.postedAt,
      fromServer: true,
      likes: comment.likes,
      likedByMe: comment.likedByMe,
      likesReadAt: comment.likesReadAt,
      comment: comment,
    );
  }

  /// server 給的分支節點；[outgoing] 是這次送出的紀錄（有的話標「已送出」）。
  factory CircleThreadEntry.branch(
    CircleBranchNode node, {
    CircleOutgoingReply? outgoing,
  }) {
    return CircleThreadEntry._(
      key: node.key,
      kind: node.mine ? CircleEntryKind.mine : CircleEntryKind.ai,
      author: node.author,
      body: node.body,
      postedAt: node.postedAt,
      fromServer: true,
      likes: node.likes,
      likedByMe: node.likedByMe,
      likesReadAt: node.likesReadAt,
      likedBy: node.likedBy,
      outgoing: node.mine ? outgoing : null,
    );
  }

  /// 這次送出、server 還沒給回來的（送出中、已送出、沒送出）。
  factory CircleThreadEntry.outgoing(CircleOutgoingReply reply) {
    return CircleThreadEntry._(
      key: reply.key,
      kind: CircleEntryKind.mine,
      author: null,
      body: reply.body,
      postedAt: reply.createdAt,
      fromServer: false,
      outgoing: reply,
    );
  }

  final String key;
  final CircleEntryKind kind;

  /// 作者；你的回覆是 null（畫面寫 [kCircleMeName]）。
  final CircleAuthor? author;
  final String body;
  final DateTime postedAt;

  /// server 讀回來的（全域留言或分支節點）；false＝這次送出、server 還沒給回來的。
  final bool fromServer;
  final int likes;
  final bool likedByMe;
  final int likesReadAt;

  /// 你的回覆被哪一位 AI 按了讚。
  final CircleAuthor? likedBy;

  /// 全域留言本身（[CircleEntryKind.comment] 才有）。
  final CircleComment? comment;

  /// 這次送出的紀錄（你的回覆才有）。
  final CircleOutgoingReply? outgoing;

  bool get mine => kind == CircleEntryKind.mine;

  String get displayName => author?.displayName ?? kCircleMeName;

  /// 送出的狀態：server 讀回來的、這次送的＝已送出；還沒讀回來的照這次送的紀錄；其他是 null。
  CircleOutgoingStatus? get sendStatus {
    final record = outgoing;
    if (record == null) return null;
    return fromServer ? CircleOutgoingStatus.sent : record.status;
  }
}

/// 攤平後的一列：那一則、第幾層（0 或 1），以及攤平時要標的回覆對象。
class CircleCommentRow {
  const CircleCommentRow({
    required this.entry,
    required this.depth,
    this.replyToName,
  });

  final CircleThreadEntry entry;

  /// 0＝直接留在貼文底下；1＝回覆（含攤平上來的更深回覆）。
  final int depth;

  /// 攤平上來的回覆：它原本回的是誰（第三層以後才有）；回你的是 [kCircleMeName]。
  final String? replyToName;
}

/// 一則第一層的留言（或你直接回貼文的那一則）與它底下的回覆（已經攤平成第二層）。
class CircleCommentGroup {
  const CircleCommentGroup({
    required this.root,
    required this.replies,
    this.hasBranch = false,
  });

  final CircleThreadEntry root;
  final List<CircleCommentRow> replies;

  /// 這一組有你的回覆（或 AI 給你的回覆）：全部展開，不收起來。
  final bool hasBranch;
}

/// 把一串留言組成「第一層＋攤平的回覆」。回覆對象不在這串裡的不顯示（server 已經過濾，這裡
/// 再防一次）。
///
/// - 全域留言：第一層照編號，每一則底下照深度優先、同層照編號。
/// - 你的分支（[branch]，要帶 [postKey]）：接在它回的那一則底下，排在全域的回覆後面，照
///   server 的順序（時間）；你這次送出、server 還沒給回來的（[outgoing]）接在最後。
/// - 第一層的順序：你直接回貼文的最上面，接著是有 server 讀回來的分支的那幾組，其餘照編號
///   （PR-8b）。這次送出的不影響順序，送出的當下不換位置。
List<CircleCommentGroup> circleCommentGroups(
  List<CircleComment> comments, {
  String? postKey,
  List<CircleBranchNode> branch = const <CircleBranchNode>[],
  List<CircleOutgoingReply> outgoing = const <CircleOutgoingReply>[],
}) {
  final byN = {for (final c in comments) c.n: c};
  final globalChildren = <int, List<CircleComment>>{};
  for (final comment in comments) {
    final parent = comment.parentN;
    if (parent == null || !byN.containsKey(parent)) continue;
    globalChildren.putIfAbsent(parent, () => []).add(comment);
  }
  for (final list in globalChildren.values) {
    list.sort((a, b) => a.n.compareTo(b.n));
  }
  final roots = comments.where((c) => c.parentN == null).toList()
    ..sort((a, b) => a.n.compareTo(b.n));

  // 分支：server 給的照它的順序；這次送出、server 還沒給回來的接在後面（照送出的先後）。
  final records = {for (final reply in outgoing) reply.key: reply};
  final serverKeys = {for (final node in branch) node.key};
  final branchChildren = <String, List<CircleThreadEntry>>{};
  for (final node in branch) {
    branchChildren
        .putIfAbsent(node.parentKey, () => [])
        .add(CircleThreadEntry.branch(node, outgoing: records[node.key]));
  }
  for (final reply in outgoing) {
    if (serverKeys.contains(reply.key)) continue;
    branchChildren
        .putIfAbsent(reply.parentKey, () => [])
        .add(CircleThreadEntry.outgoing(reply));
  }

  // 每個編號、每個鍵只放一次：重複或繞圈的壞資料不會無限遞迴（[parseCircleComments]、
  // [parseCircleBranch] 已經擋掉，這裡再防一次）。
  final placedN = <int>{for (final root in roots) root.n};
  final placedKeys = <String>{};

  ({CircleCommentGroup group, bool joined}) build(CircleThreadEntry root) {
    final rows = <CircleCommentRow>[];
    var hasBranch = root.kind != CircleEntryKind.comment;
    var joined = false;
    // [level]：這一輪加進來的那幾則原本在第幾層（第一層是 root）。第二層縮排一次就讀得出
    // 在回誰；第三層以後攤平在第二層，要標回覆對象。
    void walk(CircleThreadEntry parent, int level) {
      final parentComment = parent.comment;
      if (parentComment != null) {
        for (final child
            in globalChildren[parentComment.n] ?? const <CircleComment>[]) {
          if (!placedN.add(child.n)) continue;
          final entry = CircleThreadEntry.comment(child);
          rows.add(CircleCommentRow(
            entry: entry,
            depth: 1,
            replyToName: level >= 3 ? parent.displayName : null,
          ));
          walk(entry, level + 1);
        }
      }
      for (final child
          in branchChildren[parent.key] ?? const <CircleThreadEntry>[]) {
        if (!placedKeys.add(child.key)) continue;
        hasBranch = true;
        if (child.fromServer) joined = true;
        rows.add(CircleCommentRow(
          entry: child,
          depth: 1,
          replyToName: level >= 3 ? parent.displayName : null,
        ));
        walk(child, level + 1);
      }
    }

    walk(root, 2);
    return (
      group: CircleCommentGroup(root: root, replies: rows, hasBranch: hasBranch),
      joined: joined,
    );
  }

  final mineFirst = <CircleCommentGroup>[];
  if (postKey != null) {
    for (final entry
        in branchChildren[postKey] ?? const <CircleThreadEntry>[]) {
      // 直接回貼文的只會是你的回覆（AI 只回你的回覆）。
      if (!entry.mine || !placedKeys.add(entry.key)) continue;
      mineFirst.add(build(entry).group);
    }
  }
  final joinedGroups = <CircleCommentGroup>[];
  final rest = <CircleCommentGroup>[];
  for (final root in roots) {
    final built = build(CircleThreadEntry.comment(root));
    (built.joined ? joinedGroups : rest).add(built.group);
  }
  return [...mineFirst, ...joinedGroups, ...rest];
}

/// 留言樹放得進去的每一則的鍵：每一組的第一層與它底下的回覆（收起來的也算）。回覆對象不在的
/// 接不上，不在裡面。
Set<String> circleCommentGroupKeys(List<CircleCommentGroup> groups) => {
      for (final group in groups) ...[
        group.root.key,
        for (final row in group.replies) row.entry.key,
      ],
    };

/// 留言的回覆動作（PR-8b）：按「回覆」、重送沒送出的、刪掉沒送出的。
class CircleCommentActions {
  const CircleCommentActions({
    this.onReply,
    this.onRetry,
    this.onDiscard,
    this.onMore,
  });

  /// 按「回覆」：null＝不能留言（server 沒開，或這則不收留言），不放「回覆」。
  final void Function(CircleThreadEntry entry)? onReply;

  /// 按「⋯」（回報與靜音，PR-8d）：null＝server 沒開回報與靜音，不放。只有全域留言與 AI 給你的
  /// 回覆有；你的回覆沒有。
  final void Function(CircleThreadEntry entry)? onMore;

  /// 重送沒送出的那一則（傳 replyId）。
  final void Function(String replyId)? onRetry;

  /// 刪掉沒送出的那一則（傳 replyId）。
  final void Function(String replyId)? onDiscard;
}

class CircleCommentTree extends StatefulWidget {
  const CircleCommentTree({
    super.key,
    required this.comments,
    required this.now,
    required this.onAuthorTap,
    required this.owner,
    this.likeable = false,
    this.postKey,
    this.branch = const <CircleBranchNode>[],
    this.outgoing = const <CircleOutgoingReply>[],
    this.actions = const CircleCommentActions(),
    this.revealEntryKey,
    this.revealAnchor,
  });

  final List<CircleComment> comments;
  final DateTime now;
  final void Function(CircleAuthor author) onAuthorTap;

  /// 這一串是哪個帳號讀的（畫面那一份的 owner）：按讚送出前核對（#243）。
  final String? owner;

  /// 留言可以按讚：呼叫端在 server 開了按讚、這則貼文也收按讚時才傳 true。
  final bool likeable;

  /// 這一串的貼文鍵：你的分支接在貼文底下的要靠它找；按 AI 給你的回覆的讚也要帶。
  final String? postKey;

  /// server 給的你的分支（串詳情的 `myBranch`）。
  final List<CircleBranchNode> branch;

  /// 這次送出的（這一串的）。
  final List<CircleOutgoingReply> outgoing;
  final CircleCommentActions actions;

  /// 剛送出的那一則：它外面包 [revealAnchor]，畫面捲過去用。
  final String? revealEntryKey;
  final GlobalKey? revealAnchor;

  @override
  State<CircleCommentTree> createState() => _CircleCommentTreeState();
}

class _CircleCommentTreeState extends State<CircleCommentTree> {
  /// 已經展開全部回覆的第一層（那一則的鍵）。
  final Set<String> _expanded = <String>{};

  @override
  Widget build(BuildContext context) {
    final groups = circleCommentGroups(
      widget.comments,
      postKey: widget.postKey,
      branch: widget.branch,
      outgoing: widget.outgoing,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final group in groups) ..._group(group),
      ],
    );
  }

  Widget _node(CircleCommentRow row) {
    final node = _CommentNode(
      row: row,
      now: widget.now,
      onAuthorTap: widget.onAuthorTap,
      owner: widget.owner,
      likeable: widget.likeable,
      postKey: widget.postKey,
      actions: widget.actions,
    );
    final anchor = widget.revealAnchor;
    if (anchor != null && row.entry.key == widget.revealEntryKey) {
      return KeyedSubtree(key: anchor, child: node);
    }
    return node;
  }

  List<Widget> _group(CircleCommentGroup group) {
    final rootKey = group.root.key;
    final expanded = group.hasBranch || _expanded.contains(rootKey);
    final hidden = group.replies.length - kCircleRepliesShownBeforeExpand;
    final shown = expanded || hidden <= 0
        ? group.replies
        : group.replies.take(kCircleRepliesShownBeforeExpand).toList();
    // 「查看更多」的鍵沿用第一層的編號（全域留言才會收起來）。
    final moreId = group.root.comment?.n.toString() ?? rootKey;
    return [
      _node(CircleCommentRow(entry: group.root, depth: 0)),
      for (final row in shown) _node(row),
      if (!expanded && hidden > 0)
        Padding(
          padding: const EdgeInsets.only(
            left: 16 + kCircleCommentIndent,
            bottom: 8,
          ),
          child: Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              key: ValueKey('circle-more-replies-$moreId'),
              onPressed: () => setState(() => _expanded.add(rootKey)),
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

/// 沒送出的原因（給使用者看的短字）；不知道有沒有送到的另外寫（Bruce 2026-12-05 選定）。
String circleReplyFailureText(CircleReplyStatus? status) {
  switch (status) {
    case CircleReplyStatus.uncertain:
      return '不確定有沒有送出';
    case CircleReplyStatus.capped:
      return '今天的回覆次數用完了，沒送出';
    case CircleReplyStatus.notFound:
      return '看不到了，沒送出';
    case CircleReplyStatus.authorMuted:
      // 規格 8.5 末 PR-7d 的「PR-8 要照做的」：提示先取消靜音（PR-8d 起有地方取消）。
      return '你靜音了這個帳號，取消靜音才能留言';
    case CircleReplyStatus.unavailable:
      return '留言暫時關閉，沒送出';
    case CircleReplyStatus.invalid:
      return '這則留言送不出去';
    case CircleReplyStatus.posted:
    case CircleReplyStatus.failed:
    case null:
      return '連不上，沒送出';
  }
}

/// 送出中、已送出的字（名字那一行後面）。
String? circleSendStatusText(CircleOutgoingStatus? status) {
  switch (status) {
    case CircleOutgoingStatus.sending:
      return '送出中…';
    case CircleOutgoingStatus.sent:
      return '已送出';
    case CircleOutgoingStatus.failed:
    case null:
      return null;
  }
}

/// 螢幕閱讀器念的一則留言：誰（她多一個「已抽到」）、什麼時候、回誰（攤平上來的才有）、
/// 內文、讚數。整則是一個元素，念得出誰說了什麼（預審 P2）。可以按讚時讚數照畫面顯示的
/// （[likes]），按過讚的多念一句。你的回覆不念讚數，念送出的狀態與哪一位 AI 按了讚。
String circleCommentSemanticsLabel(
  CircleCommentRow row,
  DateTime now, {
  int? likes,
  bool liked = false,
}) {
  final entry = row.entry;
  final author = entry.author;
  final replyTo = row.replyToName;
  final who = [
    entry.displayName,
    if (author != null && author.isHer) CircleDrawnBadge.label,
    momentRelativeLabel(entry.postedAt, now),
    if (replyTo != null) '回覆 $replyTo',
  ].join('，');
  if (entry.mine) {
    final status = entry.sendStatus;
    final likedBy = entry.likedBy;
    final tail = [
      if (status == CircleOutgoingStatus.failed)
        circleReplyFailureText(entry.outgoing?.failure)
      else if (circleSendStatusText(status) case final text?)
        text,
      if (likedBy != null) '${likedBy.displayName}按了讚',
    ];
    return '$who：${entry.body}。${tail.join('，')}';
  }
  final likeText = '${likes ?? entry.likes} 個讚${liked ? '，你按過讚' : ''}';
  return '$who：${entry.body}。$likeText';
}

class _CommentNode extends StatelessWidget {
  const _CommentNode({
    required this.row,
    required this.now,
    required this.onAuthorTap,
    required this.owner,
    required this.likeable,
    required this.postKey,
    required this.actions,
  });

  final CircleCommentRow row;
  final DateTime now;
  final void Function(CircleAuthor author) onAuthorTap;
  final String? owner;
  final bool likeable;
  final String? postKey;
  final CircleCommentActions actions;

  CircleLikeTargetKind? get _likeKind => switch (row.entry.kind) {
        CircleEntryKind.comment => CircleLikeTargetKind.comment,
        CircleEntryKind.ai => CircleLikeTargetKind.reply,
        CircleEntryKind.mine => null,
      };

  @override
  Widget build(BuildContext context) {
    final kind = _likeKind;
    // AI 給你的回覆按讚要帶貼文鍵；你的回覆不能按（它的讚是 AI 按的）。
    if (!likeable ||
        kind == null ||
        (kind == CircleLikeTargetKind.reply && postKey == null)) {
      return _node(context, likeAction: null);
    }
    // 可以按讚：讚數、愛心與念的內容都照三個畫面共用的按讚狀態。
    return Consumer(
      builder: (context, ref, _) {
        final entry = row.entry;
        final likes = ref.watch(practiceCircleLikesProvider);
        final liked = likes.likedFor(
          entry.key,
          serverLiked: entry.likedByMe,
          readAt: entry.likesReadAt,
        );
        return _node(
          context,
          likeAction: (
            liked: liked,
            count: likes.likesFor(
              entry.key,
              serverLiked: entry.likedByMe,
              serverLikes: entry.likes,
              readAt: entry.likesReadAt,
            ),
            kind: kind,
            toggle: () => circleLikeTapped(
                  context,
                  ref,
                  targetKey: entry.key,
                  kind: kind,
                  serverLiked: entry.likedByMe,
                  readAt: entry.likesReadAt,
                  owner: owner,
                  postKey: kind == CircleLikeTargetKind.reply ? postKey : null,
                ),
          ),
        );
      },
    );
  }

  /// [likeAction] 是 null＝讚數只顯示（你的回覆不顯示讚數）。
  Widget _node(
    BuildContext context, {
    required ({
      bool liked,
      int count,
      CircleLikeTargetKind kind,
      VoidCallback toggle,
    })? likeAction,
  }) {
    final entry = row.entry;
    final author = entry.author;
    final secondary = AppColors.onBackgroundSecondary.withValues(alpha: 0.72);
    final openAuthor = author == null ? null : () => onAuthorTap(author);
    final status = entry.sendStatus;
    final record = entry.outgoing;
    final failed = status == CircleOutgoingStatus.failed && record != null;
    final statusText = circleSendStatusText(status);
    final onReply = actions.onReply;
    // 全域留言與 AI 給你的回覆可以回；你的回覆不行（7.3）。
    final replyable = onReply != null && entry.fromServer && !entry.mine;
    final replyAction = replyable ? () => onReply(entry) : null;
    final retryAction = failed && record.canRetry && actions.onRetry != null
        ? () => actions.onRetry!(record.replyId)
        : null;
    final discardAction = failed && actions.onDiscard != null
        ? () => actions.onDiscard!(record.replyId)
        : null;
    final onMore = actions.onMore;
    final moreAction =
        onMore != null && entry.fromServer && !entry.mine && author != null
            ? () => onMore(entry)
            : null;

    final avatar = author == null
        ? const _MeAvatar(size: kCircleCommentAvatarSize)
        : CircleAuthorAvatar(author: author, size: kCircleCommentAvatarSize);
    final nameRow = Wrap(
      spacing: 6,
      runSpacing: 2,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(
          entry.displayName,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: AppTypography.bodySmall.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w700,
          ),
        ),
        if (author != null && author.isHer) const CircleDrawnBadge(),
        Text(
          '· ${momentRelativeLabel(entry.postedAt, now)}',
          style: AppTypography.caption.copyWith(color: secondary),
        ),
        if (statusText != null)
          Text(
            '· $statusText',
            key: ValueKey('circle-reply-status-${entry.key}'),
            style: AppTypography.caption.copyWith(color: secondary),
          ),
      ],
    );
    final node = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: openAuthor,
          child: avatar,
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
                child: nameRow,
              ),
              const SizedBox(height: 2),
              Text.rich(
                TextSpan(
                  children: [
                    if (row.replyToName != null)
                      // 只是資訊、不能點：用中性色，橘色留給動作（DESIGN.md §1）。
                      TextSpan(
                        text: '回覆 @${row.replyToName}  ',
                        style: AppTypography.bodySmall.copyWith(
                          color: AppColors.onBackgroundSecondary,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    TextSpan(
                      text: entry.body,
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundPrimary,
                        height: 1.45,
                      ),
                    ),
                  ],
                ),
              ),
              if (failed)
                _FailedRow(
                  entryKey: entry.key,
                  text: circleReplyFailureText(record.failure),
                  onRetry: retryAction,
                  onDiscard: discardAction,
                )
              else
                _ActionRow(
                  entry: entry,
                  likeAction: likeAction,
                  owner: owner,
                  postKey: postKey,
                  onReply: replyAction,
                  color: secondary,
                ),
            ],
          ),
        ),
        if (moreAction != null)
          CircleMoreButton(
            key: ValueKey('circle-comment-more-${entry.key}'),
            onPressed: moreAction,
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
    // 個人頁（同點頭像或名字，你的回覆沒有）。裡面的頭像、名字與按鈕不再各自成為元素：按讚、
    // 回覆、重送、刪掉是這個元素的自訂動作。
    final action = likeAction;
    final customActions = <CustomSemanticsAction, VoidCallback>{
      if (action != null)
        CustomSemanticsAction(label: action.liked ? '收回讚' : '按讚'):
            action.toggle,
      if (replyAction != null)
        const CustomSemanticsAction(label: '回覆'): replyAction,
      if (retryAction != null)
        const CustomSemanticsAction(label: '重新送出'): retryAction,
      if (discardAction != null)
        const CustomSemanticsAction(label: '刪掉這則'): discardAction,
      if (moreAction != null)
        const CustomSemanticsAction(label: CircleMoreButton.label): moreAction,
    };
    return Semantics(
      key: ValueKey('circle-comment-${entry.key}'),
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
      onTapHint: author == null ? null : '看${author.displayName}的個人頁',
      customSemanticsActions: customActions.isEmpty ? null : customActions,
      child: body,
    );
  }
}

/// 讚數或愛心，加上「回覆」；你的回覆只在 AI 按了讚時顯示「誰按了讚」。
class _ActionRow extends StatelessWidget {
  const _ActionRow({
    required this.entry,
    required this.likeAction,
    required this.owner,
    required this.postKey,
    required this.onReply,
    required this.color,
  });

  final CircleThreadEntry entry;
  final ({
    bool liked,
    int count,
    CircleLikeTargetKind kind,
    VoidCallback toggle,
  })? likeAction;
  final String? owner;
  final String? postKey;
  final VoidCallback? onReply;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final action = likeAction;
    if (entry.mine) {
      final likedBy = entry.likedBy;
      if (likedBy == null) return const SizedBox.shrink();
      // AI 的按讚：只是資訊，不能按（你不能按自己的回覆），用中性色。
      return Padding(
        key: ValueKey('circle-reply-liked-by-${entry.key}'),
        padding: const EdgeInsets.only(top: 4),
        child: Row(
          children: [
            Icon(Icons.favorite_rounded, size: 14, color: color),
            const SizedBox(width: 4),
            Flexible(
              child: Text(
                '${likedBy.displayName}按了讚',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTypography.caption.copyWith(color: color),
              ),
            ),
          ],
        ),
      );
    }
    final Widget likes;
    if (action != null) {
      // 按鈕自己帶 6 的左右、4 的上下內距（點擊範圍）：往左挪回來，愛心仍然對齊內文；上方的
      // 內距取代原本 4 的間隔，愛心的位置跟只顯示讚數時一樣。
      likes = Transform.translate(
        offset: const Offset(-6, 0),
        child: CircleLikeButton(
          targetKey: entry.key,
          kind: action.kind,
          serverLiked: entry.likedByMe,
          serverLikes: entry.likes,
          readAt: entry.likesReadAt,
          owner: owner,
          postKey: action.kind == CircleLikeTargetKind.reply ? postKey : null,
          iconSize: 14,
          verticalPadding: 4,
          color: color,
        ),
      );
    } else {
      likes = Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.favorite_border_rounded, size: 14, color: color),
            const SizedBox(width: 4),
            Text(
              circleCountLabel(entry.likes),
              style: AppTypography.caption.copyWith(color: color),
            ),
          ],
        ),
      );
    }
    final reply = onReply;
    if (reply == null) return likes;
    return Row(
      children: [
        likes,
        SizedBox(width: action != null ? 6 : 12),
        _SmallTextButton(
          key: ValueKey('circle-reply-to-${entry.key}'),
          label: '回覆',
          color: color,
          onPressed: reply,
        ),
      ],
    );
  }
}

/// 沒送出（或不確定有沒有送出）：原因，加上「重試」（能重送的才有）與「刪掉」。
class _FailedRow extends StatelessWidget {
  const _FailedRow({
    required this.entryKey,
    required this.text,
    required this.onRetry,
    required this.onDiscard,
  });

  final String entryKey;
  final String text;
  final VoidCallback? onRetry;
  final VoidCallback? onDiscard;

  @override
  Widget build(BuildContext context) {
    final color = AppColors.onBackgroundSecondary.withValues(alpha: 0.85);
    return Padding(
      key: ValueKey('circle-reply-failed-$entryKey'),
      padding: const EdgeInsets.only(top: 4),
      child: Wrap(
        spacing: 12,
        runSpacing: 2,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.error_outline_rounded, size: 14, color: color),
              const SizedBox(width: 4),
              Flexible(
                child: Text(
                  text,
                  style: AppTypography.caption.copyWith(color: color),
                ),
              ),
            ],
          ),
          if (onRetry != null)
            _SmallTextButton(
              key: ValueKey('circle-reply-retry-$entryKey'),
              label: '重試',
              color: AppColors.ctaStart,
              onPressed: onRetry!,
            ),
          if (onDiscard != null)
            _SmallTextButton(
              key: ValueKey('circle-reply-discard-$entryKey'),
              label: '刪掉',
              color: color,
              onPressed: onDiscard!,
            ),
        ],
      ),
    );
  }
}

/// 留言底下的小字按鈕（回覆、重試、刪掉）：點擊範圍上下各留一點，不撐高整則。
class _SmallTextButton extends StatelessWidget {
  const _SmallTextButton({
    super.key,
    required this.label,
    required this.color,
    required this.onPressed,
  });

  final String label;
  final Color color;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onPressed,
      borderRadius: BorderRadius.circular(999),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
        child: Text(
          label,
          style: AppTypography.caption.copyWith(
            color: color,
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
    );
  }
}

/// 你的頭像：生活圈裡沒有你的照片，用一個「你」字。
class _MeAvatar extends StatelessWidget {
  const _MeAvatar({required this.size});

  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const ValueKey('circle-avatar-me'),
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: const BoxDecoration(
        shape: BoxShape.circle,
        color: AppColors.brandSurface2,
      ),
      child: Text(
        kCircleMeName,
        style: AppTypography.caption.copyWith(
          color: AppColors.onBackgroundPrimary,
          fontWeight: FontWeight.w700,
        ),
      ),
    );
  }
}
