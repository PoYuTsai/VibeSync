// lib/features/partner/presentation/widgets/home_sheet_frame.dart
//
// 首頁 v1.1 的兩張面板（起步任務、跟誰聊天？）共用外框：拖曳把手、24pt 標題、
// 右上 44pt 關閉區；點關閉或向下滑都能關。鍵盤升起時面板跟著上移，內容放不下
// 就捲動。建立資料期間可以鎖住（[HomeSheetFrame.locked]）：關閉、返回、點外面、
// 下滑、系統返回都關不掉，只有流程自己收面板。
import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';

/// 開一張首頁面板（暗紫底、頂部圓角 24）。
Future<T?> showHomeSheet<T>({
  required BuildContext context,
  required WidgetBuilder builder,
}) {
  return showAppSheet<T>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.brandSurface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
    ),
    builder: builder,
  );
}

class HomeSheetFrame extends StatelessWidget {
  const HomeSheetFrame({
    super.key,
    required this.title,
    required this.child,
    this.subtitle,
    this.closeKey,
    this.onBack,
    this.locked = false,
  });

  final String title;
  final String? subtitle;
  final Widget child;
  final Key? closeKey;

  /// 面板內有下一層（例如「跟誰聊天？」→「預設情境」）時，標題左邊放返回。
  final VoidCallback? onBack;

  /// 建立資料期間：× 與返回停用；點外面、系統返回（PopScope）與向下滑（搶下垂直
  /// 拖曳）都關不掉。流程自己用 Navigator.pop 收面板不受影響。
  final bool locked;

  @override
  Widget build(BuildContext context) {
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    // 外層結構固定不變（只換 callback），鎖上、解鎖時面板內容不會重建。
    return PopScope(
      canPop: !locked,
      child: GestureDetector(
        behavior: HitTestBehavior.translucent,
        // 比 BottomSheet 的下滑關閉更深，鎖住時先拿到垂直拖曳。
        onVerticalDragStart: locked ? (_) {} : null,
        onVerticalDragUpdate: locked ? (_) {} : null,
        onVerticalDragEnd: locked ? (_) {} : null,
        child: _buildFrame(context, keyboard),
      ),
    );
  }

  Widget _buildFrame(BuildContext context, double keyboard) {
    return Padding(
      padding: EdgeInsets.only(bottom: keyboard),
      child: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.24),
                    borderRadius: BorderRadius.circular(999),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  if (onBack != null) ...[
                    _HeaderButton(
                      tooltip: '返回',
                      icon: Icons.arrow_back_rounded,
                      onPressed: locked ? null : onBack,
                    ),
                    const SizedBox(width: 8),
                  ],
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        title,
                        style: AppTypography.headlineMedium.copyWith(
                          color: AppColors.onBackgroundPrimary,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  _HeaderButton(
                    key: closeKey,
                    tooltip: '關閉',
                    icon: Icons.close_rounded,
                    // 直接關：面板內在第幾層都一樣，跟向下滑一致。
                    onPressed:
                        locked ? null : () => Navigator.of(context).pop(),
                  ),
                ],
              ),
              if (subtitle != null) ...[
                const SizedBox(height: 4),
                Text(
                  subtitle!,
                  style: AppTypography.bodyMedium.copyWith(
                    fontSize: 14,
                    color: AppColors.onBackgroundSecondary,
                  ),
                ),
              ],
              const SizedBox(height: 16),
              child,
            ],
          ),
        ),
      ),
    );
  }
}

/// 標題列兩側的 44×44 圓形按鈕（返回、關閉）。
class _HeaderButton extends StatelessWidget {
  const _HeaderButton({
    super.key,
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;

  /// null＝停用（建立資料期間）。
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: tooltip,
      constraints: const BoxConstraints.tightFor(width: 44, height: 44),
      padding: EdgeInsets.zero,
      style: IconButton.styleFrom(
        backgroundColor: Colors.white.withValues(alpha: 0.08),
        foregroundColor: AppColors.onBackgroundPrimary,
        // 停用時圓底還在、只是變淡：鎖住期間版面不跳。
        disabledBackgroundColor: Colors.white.withValues(alpha: 0.04),
        disabledForegroundColor:
            AppColors.onBackgroundPrimary.withValues(alpha: 0.32),
        shape: const CircleBorder(),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
      icon: Icon(icon, size: 20),
      onPressed: onPressed,
    );
  }
}
