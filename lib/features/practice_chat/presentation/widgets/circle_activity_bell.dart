// 動態右上角的活動鈴鐺（規格 14.1；PR-8c）：未讀數疊在鈴鐺上，點了進活動頁。
//
// 數字來自共用的未讀數（[practiceCircleActivityUnreadProvider]）：動態的第一頁帶來的，打開
// 活動頁、server 記下已讀之後歸零。不知道（還沒讀到、server 沒帶）跟 0 一樣不顯示數字。
// 只在 server 開了留言（`features.replies`）時放（由動態畫面決定）。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../data/providers/practice_circle_activity_unread_provider.dart';
import '../circle_navigation.dart';

/// 鈴鐺上的數字：0 或不知道不顯示（null），超過 99 寫「99+」。
String? circleActivityBadgeText(int? unread) {
  if (unread == null || unread <= 0) return null;
  return unread > 99 ? '99+' : '$unread';
}

/// 鈴鐺念出來的字（螢幕閱讀器、長按的提示）：有未讀時多念幾則。
String circleActivityBellLabel(int? unread) {
  if (unread == null || unread <= 0) return '活動';
  return unread > 99 ? '活動，超過 99 則未讀' : '活動，$unread 則未讀';
}

class CircleActivityBell extends ConsumerWidget {
  const CircleActivityBell({super.key, required this.owner});

  static const buttonKey = ValueKey('circle-activity-bell');
  static const badgeKey = ValueKey('circle-activity-badge');

  /// 目前的登入者：未讀數是別的帳號的（換帳號還沒重建）就先不顯示數字。
  final String? owner;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(practiceCircleActivityUnreadProvider);
    final unread = state.owner == owner ? state.unread : null;
    final badge = circleActivityBadgeText(unread);
    return IconButton(
      key: buttonKey,
      // 長按的提示與螢幕閱讀器念的字同一句：數字畫在圖上，念的時候要說出來。
      tooltip: circleActivityBellLabel(unread),
      onPressed: () => openCircleActivity(context),
      icon: ExcludeSemantics(
        child: Badge(
          key: badgeKey,
          isLabelVisible: badge != null,
          label: Text(badge ?? ''),
          backgroundColor: AppColors.ctaStart,
          textColor: AppColors.onCta,
          child: const Icon(
            Icons.notifications_none_rounded,
            color: AppColors.onBackgroundPrimary,
          ),
        ),
      ),
    );
  }
}
