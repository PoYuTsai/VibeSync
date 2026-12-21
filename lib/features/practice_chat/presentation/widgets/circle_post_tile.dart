// 生活圈 feed 的一則貼文（規格 14.2 的 CirclePostTile）。
//
// 沿用 [PracticeMomentTile] 的 Threads 版面規則（D5b）：文字優先、頭像靠左、細分隔線、
// 不包卡片、一屏至少 3 則純文字。另加話題標籤、她的「已抽到」標記、動作列（♡ 可以按讚時
// 是按鈕、不然只顯示數字；💬 只顯示數字；✈︎ 私訊只在可以私訊時出現）與串預覽（最多 2 則）。
// 版面照 UI 規格頁的 mockup：帳號名（@…）留給個人頁，feed 不顯示。
//
// 點貼文進串詳情、點頭像或名字進個人頁；server 開了按讚、這則也收按讚時可以按讚
// （PR-8a）。留言還沒有。另外能按的是私訊她，以及爆文的梗圖可以點開看大圖。
//
// 螢幕閱讀器：一則貼文是一個元素，照畫面順序念（名字、時間、話題、內文、讚數與留言數），
// 點兩下進串詳情；進個人頁是這個元素的自訂動作。按讚、私訊與梗圖各自是按鈕。
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../../domain/entities/practice_moment_image.dart';
import '../../domain/entities/practice_moment_relative_time.dart';
import '../../domain/entities/practice_profile.dart';
import 'circle_author_avatar.dart';
import 'circle_like_button.dart';
import 'circle_moderation_menu.dart';
import 'practice_moment_tile.dart';

/// 留言預覽的小頭像直徑。
const double kCirclePreviewAvatarSize = 22;

/// 爆文梗圖的長寬比（1200×800，4A.9）。
const double kCircleViralImageAspectRatio = 3 / 2;

/// 私訊按鈕要不要出現（規格 14.4 雙重保險）：server 說她可以私訊（只有已抽到的她），
/// 而且她真的在這個帳號的圖鑑裡。路人與城市帳號永遠沒有。貼文的 ✈︎ 與個人頁的「私訊
/// 她」共用。
bool circleAuthorShowsDm(CircleAuthor author, Set<String> unlockedProfileIds) {
  return author.isHer &&
      author.canDm &&
      unlockedProfileIds.contains(author.id);
}

/// 貼文的 ✈︎：看作者（[circleAuthorShowsDm]）。
bool circlePostShowsDm(CirclePost post, Set<String> unlockedProfileIds) =>
    circleAuthorShowsDm(post.author, unlockedProfileIds);

/// 讚數與留言數的短標籤：一萬以下照寫（千分位），一萬以上寫「1.2萬」。
String circleCountLabel(int count) {
  if (count < 0) return '0';
  if (count < 10000) {
    final digits = count.toString();
    final buffer = StringBuffer();
    for (var i = 0; i < digits.length; i++) {
      if (i > 0 && (digits.length - i) % 3 == 0) buffer.write(',');
      buffer.write(digits[i]);
    }
    return buffer.toString();
  }
  final tenThousands = (count / 1000).floor() / 10;
  final text = tenThousands == tenThousands.roundToDouble()
      ? tenThousands.toInt().toString()
      : tenThousands.toStringAsFixed(1);
  return '$text萬';
}

class CirclePostTile extends StatelessWidget {
  const CirclePostTile({
    super.key,
    required this.post,
    required this.now,
    required this.owner,
    this.onDm,
    this.onTap,
    this.onAuthorTap,
    this.showPreview = true,
    this.likeable = false,
    this.onMore,
    this.onLockedAction,
  });

  final CirclePost post;

  /// 這則是哪個帳號讀的（畫面那一份的 owner）：按讚送出前核對（#243）。
  final String? owner;

  /// 相對時間的基準（整屏一致，測試可注入固定時鐘）。
  final DateTime now;

  /// null＝不顯示私訊按鈕（用 [circlePostShowsDm] 決定）。
  final VoidCallback? onDm;

  /// 點貼文（進串詳情）；null＝不能點（例如串詳情最上面的那則）。
  final VoidCallback? onTap;

  /// 點頭像或名字（進個人頁）；null＝不能點。
  final VoidCallback? onAuthorTap;

  /// 顯示串預覽（最多 2 則）。串詳情最上面的那則關掉：整串就在下面。
  final bool showPreview;

  /// 讚數變成可以按的愛心（規格 7.1）：呼叫端在 server 開了按讚、這則也收按讚
  /// （[CirclePost.canLike]）時才傳 true；其他時候讚數照舊只顯示。
  final bool likeable;

  /// 名字那一行右邊的「⋯」（回報與靜音，PR-8d）；null＝不放（server 沒開回報與靜音）。
  final VoidCallback? onMore;

  /// 按讚、私訊與「⋯」先停用（「她們的動態」載入優化 PR-10b：畫的是手機上存的首頁，或記憶體裡的第一頁（PR-10c），
  /// 還沒讀到新的；或新的第一頁裡沒有這一則）。不是 null 時這幾個按鈕照樣畫出來但淡一點，點了（含螢幕閱讀器）只跑
  /// 這個：畫面跳一行提示。按鈕自己的動作拿掉，鍵盤也移不進去（#238 主審第 1 輪 P1）。點貼文與頭像照常可以進串詳情
  /// 與個人頁（那裡會重新讀）。null＝照常可以按。
  final VoidCallback? onLockedAction;

  @override
  Widget build(BuildContext context) {
    final author = post.author;
    final more = onMore;
    final locked = onLockedAction;
    final authorLine = _AuthorTapTarget(
      onTap: onAuthorTap,
      child: _AuthorLine(
        author: author,
        postedAt: post.postedAt,
        now: now,
        topicTag: post.topicTag,
      ),
    );
    final content = Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _AuthorTapTarget(
            key: ValueKey('circle-author-${post.key}'),
            onTap: onAuthorTap,
            // 頭像的字（字加漸層的那個字）不念：名字緊接著就會念到。
            child: ExcludeSemantics(
              child: CircleAuthorAvatar(author: author, size: kMomentAvatarSize),
            ),
          ),
          const SizedBox(width: kMomentAvatarGap),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (more == null)
                  authorLine
                else
                  Row(
                    children: [
                      Expanded(child: authorLine),
                      _lockable(
                        locked,
                        label: '更多',
                        child: CircleMoreButton(
                          key: ValueKey('circle-post-more-${post.key}'),
                          onPressed: locked == null ? more : null,
                        ),
                      ),
                    ],
                  ),
                const SizedBox(height: 4),
                Text(
                  post.body,
                  style: AppTypography.bodyMedium.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    height: 1.45,
                  ),
                ),
                ..._image(context),
                const SizedBox(height: 8),
                _ActionRow(
                  post: post,
                  owner: owner,
                  onDm: onDm,
                  likeable: likeable,
                  onLocked: locked,
                ),
                if (showPreview && post.preview.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  for (final comment in post.preview)
                    _CommentPreview(comment: comment),
                ],
              ],
            ),
          ),
        ],
      ),
    );
    final tap = onTap;
    final authorTap = onAuthorTap;
    return KeyedSubtree(
      key: ValueKey('circle-post-${post.key}'),
      child: Semantics(
        container: true,
        button: tap != null,
        // 動作說明放 hint：label 留給內容，念的順序才是名字在前（預審 P3）。
        onTapHint: tap == null ? null : '看這則貼文的留言',
        customSemanticsActions: authorTap == null
            ? null
            : {
                CustomSemanticsAction(label: '看${author.displayName}的個人頁'):
                    authorTap,
              },
        child: tap == null ? content : InkWell(onTap: tap, child: content),
      ),
    );
  }

  /// 她的貼文：同舊的動態畫面（生成配圖→圖鑑照片或情境圖→純文字）。
  /// 路人與城市帳號：只有爆文帶圖，整張 3:2 顯示；之後的庫存配圖走舊的 4:3 版面。
  /// 無圖時完全不留空塊。
  List<Widget> _image(BuildContext context) {
    final remote = resolveMomentImageUrl(post.imageUrl);
    if (post.author.isHer) {
      final source = remote != null
          ? MomentRemoteImage(remote)
          : resolveMomentImage(post.imageId);
      if (source == null) return const [];
      return [
        const SizedBox(height: 10),
        PracticeMomentImage(
          source: source,
          profile: girlProfileById(post.author.id),
          displayName: post.author.displayName,
        ),
      ];
    }
    if (remote == null) return const [];
    // 爆文的梗圖自己帶上方間距：載不出時連間距一起收掉。
    if (post.hasViralImage) return [CircleViralImage(url: remote)];
    return [
      const SizedBox(height: 10),
      PracticeMomentImage(
        source: MomentRemoteImage(remote),
        profile: null,
        displayName: post.author.displayName,
      ),
    ];
  }
}

/// 頭像或名字：可以點的時候進個人頁。螢幕閱讀器走整則貼文的自訂動作，這裡不另外成為
/// 元素（不然同一個「看誰的個人頁」會出現兩次，名字也會跑到內文後面才念）。
class _AuthorTapTarget extends StatelessWidget {
  const _AuthorTapTarget({
    super.key,
    required this.onTap,
    required this.child,
  });

  final VoidCallback? onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final tap = onTap;
    if (tap == null) return child;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      excludeFromSemantics: true,
      onTap: tap,
      child: child,
    );
  }
}

/// 名字、已抽到標記、相對時間、話題標籤（同 UI 規格頁 mockup 的一行）。
class _AuthorLine extends StatelessWidget {
  const _AuthorLine({
    required this.author,
    required this.postedAt,
    required this.now,
    required this.topicTag,
  });

  final CircleAuthor author;
  final DateTime postedAt;
  final DateTime now;
  final String? topicTag;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        // 名字與話題標籤都可以縮：長的領域名（例如「公共議題與生活政治」）在窄螢幕或
        // 放大字級時只截斷標籤，名字至少留三分之二的空間（預審 P3）。
        Flexible(
          flex: 2,
          child: Text(
            author.displayName,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTypography.titleMedium.copyWith(
              color: AppColors.onBackgroundPrimary,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
        if (author.isHer) ...[
          const SizedBox(width: 6),
          const CircleDrawnBadge(),
        ],
        const SizedBox(width: 6),
        Text(
          '· ${momentRelativeLabel(postedAt, now)}',
          style: AppTypography.caption.copyWith(
            color: AppColors.onBackgroundSecondary.withValues(alpha: 0.68),
          ),
        ),
        if (topicTag != null) ...[
          const SizedBox(width: 8),
          Flexible(child: _TopicTag(label: topicTag!)),
        ],
      ],
    );
  }
}

/// 貼文的話題標籤（領域顯示名）。
class _TopicTag extends StatelessWidget {
  const _TopicTag({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: AppTypography.caption.copyWith(
          color: AppColors.onBackgroundSecondary.withValues(alpha: 0.82),
          height: 1.2,
        ),
      ),
    );
  }
}

/// 她的名字旁的「已抽到」標記（4.6：跟路人一眼分得出誰能私訊）。
class CircleDrawnBadge extends StatelessWidget {
  const CircleDrawnBadge({super.key});

  static const label = '已抽到';

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: AppColors.ctaStart.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: AppColors.ctaStart.withValues(alpha: 0.45)),
      ),
      child: Text(
        label,
        style: AppTypography.caption.copyWith(
          color: AppColors.ctaStart,
          fontWeight: FontWeight.w700,
          height: 1.2,
        ),
      ),
    );
  }
}

/// [onLocked] 不是 null 時，把 [child] 換成先停用的樣子（[_LockedAction]，載入優化 PR-10b）；是 null 就原樣。
Widget _lockable(
  VoidCallback? onLocked, {
  required String label,
  required Widget child,
}) =>
    onLocked == null
        ? child
        : _LockedAction(onTap: onLocked, label: label, child: child);

/// 先停用的按鈕（載入優化 PR-10b）：照樣畫出來但淡一點，按鈕自己的動作不跑；點了（含螢幕閱讀器）只跑 [onTap]
/// （畫面跳一行提示）。[child] 由呼叫端先拿掉自己的動作；這裡再把它排除在焦點之外（#238 主審第 1 輪 P1：原本只擋
/// 觸控與滑鼠，網頁版用 Tab 移到淡掉的按鈕、按 Enter 或空白鍵，照樣按讚、進私訊、打開「⋯」）。跟一般停用的按鈕
/// 一樣，鍵盤移不到它。
class _LockedAction extends StatelessWidget {
  const _LockedAction({
    required this.onTap,
    required this.label,
    required this.child,
  });

  static const double opacity = 0.4;

  final VoidCallback onTap;

  /// 螢幕閱讀器念的名字（按鈕原本的名字）。
  final String label;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: label,
      hint: '正在更新，暫時不能按',
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        // 按鈕自己的點擊、焦點都不收（螢幕閱讀器的動作上面的 excludeSemantics 蓋掉了）：只有外面這一層的提示。
        child: ExcludeFocus(
          child: AbsorbPointer(child: Opacity(opacity: opacity, child: child)),
        ),
      ),
    );
  }
}

/// ♡ 讚數（[likeable] 時可以按）、💬 留言數（只顯示），✈︎ 私訊她（只在 [onDm] 不是 null 時）。[onLocked] 不是 null
/// 時，♡ 與 ✈︎ 先停用（載入優化 PR-10b），按鈕自己的動作拿掉（#238 主審第 1 輪 P1）。
class _ActionRow extends StatelessWidget {
  const _ActionRow({
    required this.post,
    required this.owner,
    required this.onDm,
    required this.likeable,
    this.onLocked,
  });

  final CirclePost post;
  final String? owner;
  final VoidCallback? onDm;
  final bool likeable;
  final VoidCallback? onLocked;

  @override
  Widget build(BuildContext context) {
    final color = AppColors.onBackgroundSecondary.withValues(alpha: 0.72);
    // 停用時私訊照樣畫出來，但按了不進私訊（#238 主審第 1 輪 P1）。
    final dm = onLocked == null ? onDm : null;
    return Row(
      children: [
        if (likeable)
          // 按鈕自己帶 6 的左右內距（點擊範圍）：往左挪回來，愛心跟留言數仍然對齊內文。
          Transform.translate(
            offset: const Offset(-6, 0),
            child: _lockable(
              onLocked,
              label: '讚，${post.likes} 個',
              child: CircleLikeButton(
                targetKey: post.key,
                kind: CircleLikeTargetKind.post,
                serverLiked: post.likedByMe,
                serverLikes: post.likes,
                readAt: post.likesReadAt,
                owner: owner,
                color: color,
                enabled: onLocked == null,
              ),
            ),
          )
        else
          _Count(
            icon: Icons.favorite_border_rounded,
            count: post.likes,
            semanticsLabel: '${post.likes} 個讚',
            color: color,
          ),
        SizedBox(width: likeable ? 4 : 16),
        _Count(
          icon: Icons.chat_bubble_outline_rounded,
          count: post.replies,
          semanticsLabel: '${post.replies} 則留言',
          color: color,
        ),
        if (onDm != null) ...[
          const SizedBox(width: 8),
          _lockable(
            onLocked,
            label: '私訊她',
            child: Semantics(
              button: true,
              label: '私訊她',
              excludeSemantics: true,
              // excludeSemantics 也蓋掉了 InkWell 的點擊動作：這裡自己帶上。
              onTap: dm,
              child: InkWell(
                key: ValueKey('circle-dm-${post.key}'),
                onTap: dm,
                borderRadius: BorderRadius.circular(999),
                child: Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(
                        Icons.send_outlined,
                        size: 18,
                        color: AppColors.ctaStart,
                      ),
                      const SizedBox(width: 4),
                      Text(
                        '私訊',
                        style: AppTypography.caption.copyWith(
                          color: AppColors.ctaStart,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ],
    );
  }
}

class _Count extends StatelessWidget {
  const _Count({
    required this.icon,
    required this.count,
    required this.semanticsLabel,
    required this.color,
  });

  final IconData icon;
  final int count;
  final String semanticsLabel;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: semanticsLabel,
      excludeSemantics: true,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 18, color: color),
          const SizedBox(width: 4),
          Text(
            circleCountLabel(count),
            style: AppTypography.caption.copyWith(color: color),
          ),
        ],
      ),
    );
  }
}

/// 串預覽的一則留言：小頭像、名字、內文（最多兩行）。
class _CommentPreview extends StatelessWidget {
  const _CommentPreview({required this.comment});

  final CircleComment comment;

  @override
  Widget build(BuildContext context) {
    final author = comment.author;
    return Padding(
      key: ValueKey('circle-comment-${comment.key}'),
      padding: const EdgeInsets.only(top: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          CircleAuthorAvatar(author: author, size: kCirclePreviewAvatarSize),
          const SizedBox(width: 8),
          Expanded(
            child: Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: author.displayName,
                    style: AppTypography.bodySmall.copyWith(
                      color: AppColors.onBackgroundPrimary,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  if (author.isHer)
                    TextSpan(
                      text: '（${CircleDrawnBadge.label}）',
                      style: AppTypography.bodySmall.copyWith(
                        color: AppColors.ctaStart,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  TextSpan(
                    text: '  ${comment.body}',
                    style: AppTypography.bodySmall.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      height: 1.45,
                    ),
                  ),
                ],
              ),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
    );
  }
}

/// 爆文的梗圖：文字欄全寬、3:2、整張顯示不裁切（圖上有對白），點開看大圖（4A.9）。
///
/// 載入中用素色塊佔住 3:2 空間（防版面跳動）；載不出就連上方的間距一起收掉，降級成
/// 純文字。3:2 的框只包在「載入中」與「載好的圖」外面：包在最外層的話，失敗時會留下
/// 一塊點了沒反應的空白（預審 P2）。
class CircleViralImage extends StatelessWidget {
  const CircleViralImage({super.key, required this.url});

  final String url;

  /// 圖與內文之間的間距（跟圖一起收掉）。
  static const double gap = 10;

  @override
  Widget build(BuildContext context) {
    final reduceMotion = MediaQuery.of(context).disableAnimations;
    // 框是文字欄全寬：依框寬解碼，不解整張原圖；點開大圖仍用原圖（載入優化 PR-11）。
    return LayoutBuilder(
      builder: (context, constraints) => CachedNetworkImage(
        key: const ValueKey('circle-viral-image'),
        imageUrl: url,
        memCacheWidth:
            momentNetworkImageCacheWidth(context, constraints.maxWidth),
        fadeInDuration:
            reduceMotion ? Duration.zero : const Duration(milliseconds: 200),
        fadeOutDuration: Duration.zero,
        placeholder: (_, __) => _frame(
          ColoredBox(color: AppColors.glassBorder.withValues(alpha: 0.35)),
        ),
        imageBuilder: (context, image) => Semantics(
          button: true,
          label: '點開看大圖',
          child: GestureDetector(
            key: const ValueKey('circle-viral-image-loaded'),
            onTap: () => showCircleImageViewer(context, url),
            child: _frame(Image(image: image, fit: BoxFit.contain)),
          ),
        ),
        errorWidget: (_, __, ___) => const SizedBox.shrink(),
      ),
    );
  }

  static Widget _frame(Widget child) {
    return Padding(
      padding: const EdgeInsets.only(top: gap),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: AspectRatio(
          aspectRatio: kCircleViralImageAspectRatio,
          child: child,
        ),
      ),
    );
  }
}

/// 全螢幕看大圖：可以縮放，點一下或按關閉離開。
Future<void> showCircleImageViewer(BuildContext context, String url) {
  return showDialog<void>(
    context: context,
    barrierColor: Colors.black.withValues(alpha: 0.92),
    builder: (dialogContext) => GestureDetector(
      key: const ValueKey('circle-image-viewer'),
      behavior: HitTestBehavior.opaque,
      onTap: () => Navigator.of(dialogContext).pop(),
      child: Dialog.fullscreen(
        backgroundColor: Colors.black,
        child: SafeArea(
          child: Stack(
            children: [
              Center(
                child: InteractiveViewer(
                  minScale: 1,
                  maxScale: 3,
                  // 看大圖要能放大到 3 倍：用原圖，不照列表的框寬解碼（載入優化 PR-11）。
                  child: CachedNetworkImage(
                    imageUrl: url,
                    fit: BoxFit.contain,
                    errorWidget: (_, __, ___) => const SizedBox.shrink(),
                  ),
                ),
              ),
              Positioned(
                top: 8,
                right: 8,
                child: IconButton(
                  tooltip: '關閉',
                  icon: const Icon(Icons.close, color: Colors.white),
                  onPressed: () => Navigator.of(dialogContext).pop(),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}
