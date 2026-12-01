import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';

/// 載入／空／錯誤共用的一屏訊息。永遠可捲動，讓下拉重整在三態下都有效。
/// 舊的動態畫面與生活圈 feed 共用。
class PracticeMomentsMessage extends StatelessWidget {
  const PracticeMomentsMessage({
    super.key,
    required this.stateKey,
    required this.icon,
    required this.title,
    required this.message,
    this.onRetry,
    this.retryKey = const ValueKey('moments-retry'),
  });

  final Key stateKey;
  final IconData icon;
  final String title;
  final String message;

  /// null＝這一態不給重試鈕（載入中／空畫面）。
  final VoidCallback? onRetry;

  /// 重試鈕的 key（測試用；兩個畫面各自一個）。
  final Key retryKey;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        return SingleChildScrollView(
          key: stateKey,
          physics: const AlwaysScrollableScrollPhysics(),
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 40),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      icon,
                      size: 40,
                      color: AppColors.onBackgroundSecondary
                          .withValues(alpha: 0.5),
                    ),
                    const SizedBox(height: 14),
                    Text(
                      title,
                      textAlign: TextAlign.center,
                      style: AppTypography.titleMedium.copyWith(
                        color: AppColors.onBackgroundPrimary,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      message,
                      textAlign: TextAlign.center,
                      style: AppTypography.bodySmall.copyWith(
                        color: AppColors.onBackgroundSecondary,
                        height: 1.5,
                      ),
                    ),
                    if (onRetry != null) ...[
                      const SizedBox(height: 18),
                      FilledButton(
                        key: retryKey,
                        onPressed: onRetry,
                        style: FilledButton.styleFrom(
                          backgroundColor: AppColors.ctaStart,
                          foregroundColor: AppColors.onCta,
                        ),
                        child: const Text('重試'),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
