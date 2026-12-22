import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/services/funnel_tracker.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/coach_head_avatar.dart';
import '../../../../shared/widgets/onboarding_practice_collage.dart';
import '../../../../shared/widgets/pressable_scale.dart';
import '../providers/partner_providers.dart';

/// 首頁三個捷徑（首頁 v1.1）：開場救星、問教練 Sydney、AI 實戰練習室。
///
/// 名稱沿用 App 原本的功能名（2026-12-21 決定），不改成規格示意的「幫我想
/// 開場白／問 Sydney／去練習室」。
///
/// 一張卡三列，每列至少 72 高：左留 16、縮圖 48、間隔 12、字級 17，分隔線從
/// 文字左緣起。縮圖、文字與列尾箭頭共用整列一次點擊；朗讀只念名稱。
///
/// 縮圖固定：「問教練 Sydney」是 [CoachHeadAvatar]（揮手圖的臉部裁切），
/// 「AI 實戰練習室」是 [OnboardingPracticeCollage] 的九宮格；上方主圖換姿勢時兩者
/// 都不變。埋點沿用 `opener_entry_tap`、`coach_entry_tap`（帶 has_partner），
/// 練習室入口沒有新增事件。
class HomeFeatureEntries extends ConsumerWidget {
  const HomeFeatureEntries({super.key});

  static const openerKey = Key('home_entry_opener');
  static const coachKey = Key('home_entry_coach');
  static const practiceKey = Key('home_entry_practice');

  static const double rowMinHeight = 72;
  static const double thumbnailSize = 48;
  static const double _leftInset = 16;
  static const double _thumbnailGap = 12;

  /// 文字左緣（分隔線從這裡開始）。
  static const double textInset = _leftInset + thumbnailSize + _thumbnailGap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppColors.brandSurface.withValues(alpha: 0.88),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            _ShortcutRow(
              key: openerKey,
              label: '開場救星',
              leading: const _OpenerThumbnail(),
              onTap: () {
                unawaited(
                  ref.read(funnelTrackerProvider).track('opener_entry_tap'),
                );
                context.push('/opener');
              },
            ),
            _ShortcutRow(
              key: coachKey,
              label: '問教練 Sydney',
              showDivider: true,
              leading: const CoachHeadAvatar(size: thumbnailSize),
              onTap: () {
                final partners = ref.read(partnerListProvider);
                unawaited(
                  ref.read(funnelTrackerProvider).track(
                    'coach_entry_tap',
                    properties: {'has_partner': partners.isNotEmpty},
                  ),
                );
                context.push('/coach');
              },
            ),
            _ShortcutRow(
              key: practiceKey,
              label: 'AI 實戰練習室',
              showDivider: true,
              leading: const OnboardingPracticeCollage(
                size: thumbnailSize,
                grid: 3,
                dim: 0.55,
                iconSize: 22,
              ),
              onTap: () => context.push('/practice-collection'),
            ),
          ],
        ),
      ),
    );
  }
}

/// 「開場救星」的縮圖：深色圓底上的橘色對話框。
class _OpenerThumbnail extends StatelessWidget {
  const _OpenerThumbnail();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: HomeFeatureEntries.thumbnailSize,
      height: HomeFeatureEntries.thumbnailSize,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: AppColors.ctaStart.withValues(alpha: 0.14),
      ),
      alignment: Alignment.center,
      child: const Icon(
        Icons.textsms_outlined,
        size: 24,
        color: AppColors.ctaStart,
      ),
    );
  }
}

class _ShortcutRow extends StatelessWidget {
  const _ShortcutRow({
    super.key,
    required this.label,
    required this.leading,
    required this.onTap,
    this.showDivider = false,
  });

  final String label;
  final Widget leading;
  final VoidCallback onTap;
  final bool showDivider;

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        // 整列一個按鈕：縮圖、文字、箭頭都點到同一個 onTap，朗讀合成一句名稱。
        MergeSemantics(
          child: Semantics(
            button: true,
            child: PressableScale(
              child: Material(
                color: Colors.transparent,
                child: InkWell(
                  onTap: onTap,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(
                      minHeight: HomeFeatureEntries.rowMinHeight,
                    ),
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                      child: Row(
                        children: [
                          ExcludeSemantics(
                            child: SizedBox.square(
                              dimension: HomeFeatureEntries.thumbnailSize,
                              child: leading,
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Text(
                              label,
                              style: AppTypography.titleMedium.copyWith(
                                fontSize: 17,
                                fontWeight: FontWeight.w700,
                                color: AppColors.onBackgroundPrimary,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          ExcludeSemantics(
                            child: Icon(
                              Icons.chevron_right_rounded,
                              size: 24,
                              color: Colors.white.withValues(alpha: 0.62),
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
        ),
        if (showDivider)
          Positioned(
            top: 0,
            left: HomeFeatureEntries.textInset,
            right: 16,
            child: IgnorePointer(
              child: Container(
                height: 1,
                color: Colors.white.withValues(alpha: 0.08),
              ),
            ),
          ),
      ],
    );
  }
}
