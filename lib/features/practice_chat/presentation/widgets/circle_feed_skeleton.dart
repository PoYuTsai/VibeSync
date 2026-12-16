// 動態第一次載入時的輪廓（首頁載入優化規格 v2 第 4.4 節，載入優化 PR-1a）。
//
// 取代原本的沙漏與「第一次進來可能要等一下，她們正在寫。」：回應還沒回來時，先畫出跟貼文
// 同樣排版的灰色輪廓（頭像、名字、一兩行字、讚與留言），讓人知道內容會出現在哪裡。
// - 只畫純文字貼文：列表多半是純文字（一屏約 5 則），配圖單張而且次要；輪廓放大圖片框會比
//   真的內容還搶眼，換成內容時畫面跳得也比較多。
// - 永遠可捲動（同 `PracticeMomentsMessage`），載入中也能下拉重整。
// - 讀屏只念一句「正在讀她們的動態」，不念一塊一塊的輪廓。
// - 降低動態效果開著時不閃，改成靜止的色塊（同關於我卡片的輪廓）。
import 'package:flutter/material.dart';
import 'package:skeletonizer/skeletonizer.dart';

import '../../../../core/theme/app_colors.dart';
import 'practice_moment_tile.dart';

/// 每則輪廓的內文行寬（佔文字欄的比例）：長短交錯，看起來像真的貼文。則數＝一屏大約看得到的
/// 純文字貼文數。
const List<List<double>> kCircleFeedSkeletonLines = [
  [1.0, 0.62],
  [1.0, 0.86],
  [0.9],
  [1.0, 0.42],
  [1.0, 0.7],
];

class CircleFeedSkeleton extends StatelessWidget {
  const CircleFeedSkeleton({super.key, required this.stateKey});

  /// 放在可捲動的那一層（同 `PracticeMomentsMessage.stateKey`），測試用。
  final Key stateKey;

  /// 讀屏念的字。
  static const semanticsLabel = '正在讀她們的動態';

  static final Color _base = AppColors.glassBorder.withValues(alpha: 0.14);
  static final Color _highlight = AppColors.glassBorder.withValues(alpha: 0.28);

  @override
  Widget build(BuildContext context) {
    final reduceMotion =
        MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    return Semantics(
      label: semanticsLabel,
      container: true,
      child: ExcludeSemantics(
        child: Skeletonizer.zone(
          // 不擋手勢：外層的下拉重整要拉得動。
          ignorePointers: false,
          effect: reduceMotion
              ? SolidColorEffect(color: _base)
              : ShimmerEffect(
                  baseColor: _base,
                  highlightColor: _highlight,
                  duration: const Duration(milliseconds: 1100),
                ),
          child: ListView.separated(
            key: stateKey,
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            itemCount: kCircleFeedSkeletonLines.length,
            separatorBuilder: (_, __) => const PracticeMomentDivider(),
            itemBuilder: (_, index) =>
                _SkeletonPost(lines: kCircleFeedSkeletonLines[index]),
          ),
        ),
      ),
    );
  }
}

/// 一則純文字貼文的輪廓：外距、頭像與間距照 `CirclePostTile`。
class _SkeletonPost extends StatelessWidget {
  const _SkeletonPost({required this.lines});

  /// 每一行內文的寬度（佔文字欄的比例）。
  final List<double> lines;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Bone.circle(size: kMomentAvatarSize),
          const SizedBox(width: kMomentAvatarGap),
          Expanded(
            child: LayoutBuilder(
              builder: (context, constraints) {
                final width = constraints.maxWidth;
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const SizedBox(height: 2),
                    const Bone(width: 112, height: 13, uniRadius: 4),
                    for (final ratio in lines) ...[
                      const SizedBox(height: 10),
                      Bone(width: width * ratio, height: 13, uniRadius: 4),
                    ],
                    const SizedBox(height: 14),
                    // 讚與留言：圖示加數字的位置。
                    const Row(
                      children: [
                        Bone.icon(size: 18),
                        SizedBox(width: 6),
                        Bone(width: 20, height: 11, uniRadius: 4),
                        SizedBox(width: 24),
                        Bone.icon(size: 18),
                        SizedBox(width: 6),
                        Bone(width: 14, height: 11, uniRadius: 4),
                      ],
                    ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
