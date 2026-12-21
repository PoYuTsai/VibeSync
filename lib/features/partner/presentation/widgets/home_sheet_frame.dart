// lib/features/partner/presentation/widgets/home_sheet_frame.dart
//
// 首頁 v1.1 的兩張面板（起步任務、跟誰聊天？）共用外框：拖曳把手、24pt 標題、
// 右上 44pt 關閉區；點關閉或向下滑都能關。鍵盤升起時面板跟著上移，內容放不下
// 就捲動。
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
  });

  final String title;
  final String? subtitle;
  final Widget child;
  final Key? closeKey;

  /// 面板內有下一層（例如「跟誰聊天？」→「預設情境」）時，標題左邊放返回。
  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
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
                      onPressed: onBack!,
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
                    onPressed: () => Navigator.of(context).pop(),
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
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: tooltip,
      constraints: const BoxConstraints.tightFor(width: 44, height: 44),
      padding: EdgeInsets.zero,
      style: IconButton.styleFrom(
        backgroundColor: Colors.white.withValues(alpha: 0.08),
        foregroundColor: AppColors.onBackgroundPrimary,
        shape: const CircleBorder(),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
      icon: Icon(icon, size: 20),
      onPressed: onPressed,
    );
  }
}
