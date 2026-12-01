// 生活圈列表的底部（feed 與個人頁共用）：自動載入下一頁、失敗重試、暫停後點一下繼續，
// 以及看完時的提示。
import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';

/// 列表底部：出現在畫面附近時自動載入下一頁；失敗時改成點一下重試；連續幾次都沒有新的
/// 內容（貼文或回覆）時暫停自動載入，改成點一下繼續（#138 主審第 1 輪 P2）。
class CircleLoadMoreFooter extends StatefulWidget {
  const CircleLoadMoreFooter({
    super.key,
    required this.loading,
    required this.failed,
    required this.paused,
    required this.onLoadMore,
    required this.onContinue,
  });

  static const loadingKey = ValueKey('circle-load-more');
  static const retryKey = ValueKey('circle-load-more-retry');
  static const continueKey = ValueKey('circle-load-more-continue');

  final bool loading;
  final bool failed;
  final bool paused;
  final Future<void> Function() onLoadMore;
  final Future<void> Function() onContinue;

  @override
  State<CircleLoadMoreFooter> createState() => _CircleLoadMoreFooterState();
}

class _CircleLoadMoreFooterState extends State<CircleLoadMoreFooter> {
  @override
  void initState() {
    super.initState();
    _maybeLoad();
  }

  @override
  void didUpdateWidget(covariant CircleLoadMoreFooter oldWidget) {
    super.didUpdateWidget(oldWidget);
    _maybeLoad();
  }

  bool get _canAutoLoad =>
      !widget.loading && !widget.failed && !widget.paused;

  /// 底部被建出來＝快捲到底了（列表只建畫面附近的項目）。下一頁很短、底部還在畫面上
  /// 時，載完會再觸發一次，直到填滿、到底，或連續幾次沒有新內容而暫停。失敗或暫停後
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
              ? CircleLoadMoreFooter.retryKey
              : CircleLoadMoreFooter.continueKey,
          onPressed: widget.onContinue,
          style: TextButton.styleFrom(foregroundColor: AppColors.ctaStart),
          child: Text(widget.failed ? '載入失敗，點一下再試' : '點一下繼續載入'),
        ),
      );
    }
    return const Padding(
      key: CircleLoadMoreFooter.loadingKey,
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

/// 列表到底的提示（規格 8.1：最近 7 天看完了）。
class CircleEndOfList extends StatelessWidget {
  const CircleEndOfList({super.key});

  static const endKey = ValueKey('circle-end');

  /// 到底的提示（規格 8.1、17 真機驗收第 1 項）。
  static const text = '你已經看完最近 7 天了';

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: CircleEndOfList.endKey,
      padding: const EdgeInsets.symmetric(vertical: 24),
      child: Text(
        CircleEndOfList.text,
        textAlign: TextAlign.center,
        style: AppTypography.bodySmall.copyWith(
          color: AppColors.onBackgroundSecondary.withValues(alpha: 0.75),
        ),
      ),
    );
  }
}
