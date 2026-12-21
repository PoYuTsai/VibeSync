// lib/features/partner/presentation/widgets/home_action_button.dart
//
// 首頁 v1.1 的固定高度按鈕：主視覺與頂欄版的「分析聊天」（56pt、18 字）、
// 「跟誰聊天？」面板的「選聊天截圖」（56pt）與「手動輸入」（48pt）。
// 規格圓角 16 貼齊設計系統刻度改用 18（DESIGN.md 圓角表）。
import 'package:flutter/material.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/pressable_scale.dart';

class HomeActionButton extends StatelessWidget {
  const HomeActionButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.height = 56,
    this.fontSize = 18,
    this.emphasized = true,
    this.icon,
    this.isLoading = false,
  });

  final String label;

  /// null＝停用（例如暱稱還是空白）。
  final VoidCallback? onPressed;
  final double height;
  final double fontSize;

  /// true＝橘色實心主按鈕；false＝淺色次要按鈕。
  final bool emphasized;
  final IconData? icon;
  final bool isLoading;

  static const double radius = 18;

  @override
  Widget build(BuildContext context) {
    final enabled = onPressed != null && !isLoading;
    final foreground = !enabled && !isLoading
        ? Colors.white.withValues(alpha: 0.46)
        : emphasized
            ? AppColors.onCta
            : AppColors.onBackgroundPrimary;
    final BoxDecoration decoration;
    if (emphasized && (enabled || isLoading)) {
      decoration = BoxDecoration(
        gradient: const LinearGradient(
          colors: [AppColors.ctaStart, AppColors.ctaEnd],
        ),
        borderRadius: BorderRadius.circular(radius),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.28),
            blurRadius: 16,
            offset: const Offset(0, 8),
          ),
        ],
      );
    } else {
      decoration = BoxDecoration(
        color: Colors.white.withValues(alpha: enabled ? 0.08 : 0.06),
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(
          color: Colors.white.withValues(alpha: enabled ? 0.16 : 0.08),
        ),
      );
    }

    return Semantics(
      button: true,
      enabled: enabled,
      label: label,
      excludeSemantics: true,
      onTap: enabled ? onPressed : null,
      child: PressableScale(
        enabled: enabled,
        child: AnimatedContainer(
          duration: MediaQuery.disableAnimationsOf(context)
              ? Duration.zero
              : const Duration(milliseconds: 240),
          curve: Curves.easeOut,
          // 最小高度：放大字級時跟著長高，不截字。
          constraints: BoxConstraints(minHeight: height),
          decoration: decoration,
          child: Material(
            type: MaterialType.transparency,
            child: InkWell(
              borderRadius: BorderRadius.circular(radius),
              onTap: enabled ? AppHaptics.onPress(onPressed) : null,
              child: Padding(
                padding:
                    const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                child: Center(
                  child: isLoading
                      ? SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.4,
                            valueColor:
                                AlwaysStoppedAnimation<Color>(foreground),
                          ),
                        )
                      : Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (icon != null) ...[
                              Icon(icon, size: 20, color: foreground),
                              const SizedBox(width: 8),
                            ],
                            Flexible(
                              child: Text(
                                label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTypography.titleMedium.copyWith(
                                  fontSize: fontSize,
                                  fontWeight: FontWeight.w800,
                                  color: foreground,
                                  height: 1.2,
                                ),
                              ),
                            ),
                          ],
                        ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
