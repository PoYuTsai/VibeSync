// lib/features/partner/presentation/widgets/home_action_button.dart
//
// 首頁 v1.1 的固定高度主按鈕：主視覺與頂欄版的「分析聊天」（56pt、18 字）。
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
    this.icon,
  });

  final String label;
  final VoidCallback onPressed;
  final double height;
  final double fontSize;
  final IconData? icon;

  static const double radius = 18;

  @override
  Widget build(BuildContext context) {
    const foreground = AppColors.onCta;
    return Semantics(
      button: true,
      enabled: true,
      label: label,
      excludeSemantics: true,
      onTap: onPressed,
      child: PressableScale(
        child: Container(
          // 最小高度：放大字級時跟著長高，不截字。
          constraints: BoxConstraints(minHeight: height),
          decoration: BoxDecoration(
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
          ),
          child: Material(
            type: MaterialType.transparency,
            child: InkWell(
              borderRadius: BorderRadius.circular(radius),
              onTap: AppHaptics.onPress(onPressed),
              child: Padding(
                padding:
                    const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                child: Center(
                  child: Row(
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
