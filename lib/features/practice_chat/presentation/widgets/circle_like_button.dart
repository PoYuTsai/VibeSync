import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../data/providers/practice_circle_likes_provider.dart';
import '../../domain/entities/practice_circle_feed.dart';
import 'circle_post_tile.dart' show circleCountLabel;

/// 按讚（規格 7.1，PR-8a）：愛心＋讚數。一按就換（樂觀更新），沒按成功時跳回原本的樣子，
/// 畫面下方跳一句提示。只在 server 開了按讚、這則也收按讚時才放這個按鈕；其他時候畫面
/// 照舊只顯示讚數。
class CircleLikeButton extends ConsumerWidget {
  const CircleLikeButton({
    super.key,
    required this.targetKey,
    required this.kind,
    required this.serverLiked,
    required this.serverLikes,
    required this.readAt,
    required this.owner,
    this.postKey,
    this.iconSize = 18,
    this.verticalPadding = 6,
    required this.color,
    this.enabled = true,
  });

  final String targetKey;
  final CircleLikeTargetKind kind;

  /// 分支節點（AI 給你的回覆）所在的貼文鍵；其他對象不用帶。
  final String? postKey;

  /// server 給的 `likedByMe` 與讚數（他按過讚時已經含他自己那一個），以及這份資料的讀取
  /// 時間（`likesReadAt`）。
  final bool serverLiked;
  final int serverLikes;
  final int readAt;

  /// 畫面上這份資料是哪個帳號讀的（畫面那一份的 owner）：按的時候現在登入的不是他（按下去之後、畫面重畫
  /// 之前換了帳號）就不送（#243）。
  final String? owner;
  final double iconSize;

  /// 上下內距（點擊範圍）。貼文用 6，跟同一列的私訊按鈕一樣高；留言用小一點，免得每則
  /// 留言都撐高。
  final double verticalPadding;

  /// 沒按讚時的愛心與數字顏色；按過讚時愛心用品牌橘（DESIGN.md §1：橘色是動作與焦點）。
  final Color color;

  /// false＝按了不送出（「她們的動態」載入優化 PR-10b 先停用時，#238 主審第 1 輪 P1）：沒有點擊動作，鍵盤也移不進去，
  /// 樣子不變（淡掉與提示由外面那一層做）。
  final bool enabled;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final likes = ref.watch(practiceCircleLikesProvider);
    final liked =
        likes.likedFor(targetKey, serverLiked: serverLiked, readAt: readAt);
    final count = likes.likesFor(
      targetKey,
      serverLiked: serverLiked,
      serverLikes: serverLikes,
      readAt: readAt,
    );
    final heartColor = liked ? AppColors.ctaStart : color;
    final VoidCallback? toggle = enabled ? () => _toggle(context, ref) : null;
    return Semantics(
      button: true,
      toggled: liked,
      label: '讚，$count 個',
      onTapHint: toggle == null ? null : (liked ? '收回讚' : '按讚'),
      excludeSemantics: true,
      onTap: toggle,
      child: InkWell(
        key: ValueKey('circle-like-$targetKey'),
        onTap: toggle,
        borderRadius: BorderRadius.circular(999),
        child: Padding(
          padding: EdgeInsets.symmetric(
            horizontal: 6,
            vertical: verticalPadding,
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                liked ? Icons.favorite_rounded : Icons.favorite_border_rounded,
                size: iconSize,
                color: heartColor,
              ),
              const SizedBox(width: 4),
              Text(
                circleCountLabel(count),
                style: AppTypography.caption.copyWith(color: color),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _toggle(BuildContext context, WidgetRef ref) => circleLikeTapped(
        context,
        ref,
        targetKey: targetKey,
        kind: kind,
        serverLiked: serverLiked,
        readAt: readAt,
        owner: owner,
        postKey: postKey,
      );
}

/// 按一下讚：輕輕震一下（照使用者的震動設定）、樂觀更新，沒按成功時在畫面下方跳一句提示。
/// 留言的螢幕閱讀器動作也走這裡。[owner] 是畫面上這份資料是哪個帳號讀的：現在登入的不是他就不送、
/// 不提示（[PracticeCircleLikesNotifier.toggle]，#243）。
Future<void> circleLikeTapped(
  BuildContext context,
  WidgetRef ref, {
  required String targetKey,
  required CircleLikeTargetKind kind,
  required bool serverLiked,
  required int readAt,
  required String? owner,
  String? postKey,
}) async {
  AppHaptics.tap();
  final messenger = ScaffoldMessenger.maybeOf(context);
  final feedback = await ref.read(practiceCircleLikesProvider.notifier).toggle(
        targetKey: targetKey,
        kind: kind,
        serverLiked: serverLiked,
        readAt: readAt,
        owner: owner,
        postKey: postKey,
      );
  if (feedback == null || messenger == null) return;
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(feedback.message)));
}
