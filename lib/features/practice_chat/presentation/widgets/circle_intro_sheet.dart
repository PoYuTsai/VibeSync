import 'package:flutter/material.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../data/repositories/practice_circle_intro_store.dart';

/// 第一次進生活圈時的說明卡（規格 3.5、14.2 的 CircleIntroSheet）。內文 [text] 由呼叫端照
/// [practiceCircleIntroFor] 選；按「知道了」、滑掉或點外面都算看過，由呼叫端記下版本。
/// 樣式沿用 Game 教學卡：深色底、拖曳把手。
Future<void> showPracticeCircleIntroSheet(
  BuildContext context, {
  required String text,
}) {
  return showAppSheet<void>(
    context: context,
    backgroundColor: AppColors.brandInk,
    showDragHandle: true,
    builder: (sheetContext) => SafeArea(
      child: Padding(
        key: const ValueKey('circle-intro-sheet'),
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(
              Icons.auto_awesome_outlined,
              size: 24,
              color: AppColors.ctaStart,
            ),
            const SizedBox(height: 12),
            Text(
              text,
              textAlign: TextAlign.center,
              style: AppTypography.titleMedium.copyWith(
                color: Colors.white,
                height: 1.6,
              ),
            ),
            const SizedBox(height: 24),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                key: const ValueKey('circle-intro-ok'),
                onPressed: AppHaptics.onPress(
                  () => Navigator.of(sheetContext).pop(),
                ),
                style: FilledButton.styleFrom(
                  backgroundColor: AppColors.ctaStart,
                  foregroundColor: AppColors.onCta,
                  padding: const EdgeInsets.symmetric(vertical: 16),
                ),
                child: const Text('知道了'),
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
