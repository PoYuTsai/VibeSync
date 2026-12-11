import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/services/practice_data_gate.dart';

/// 練習室資料關卡還沒放行時，練習室與角色圖鑑顯示的畫面（#176 主審第 1 輪 P1-1）。
///
/// 整理中（剛開 App、換了帳號、剛登出）只轉圈；清不掉顯示「練習室資料還沒整理好」與［再試一次］。這段時間
/// 不讀手機上的練習資料，也不讓人開始聊或翻牌。登出、換帳號照常，不受影響。
class PracticeDataGateView extends ConsumerWidget {
  const PracticeDataGateView({
    super.key,
    required this.title,
    required this.access,
  });

  final String title;
  final PracticeDataAccess access;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final failed = access.status == PracticeDataStatus.failed;
    return BrandScaffold(
      title: title,
      body: Center(
        child: SingleChildScrollView(
          key: const ValueKey('practice-data-gate'),
          padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: failed
                ? [
                    Text(
                      '練習室資料還沒整理好',
                      textAlign: TextAlign.center,
                      style: AppTypography.titleMedium.copyWith(
                        color: AppColors.onBackgroundPrimary,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      '請再試一次；一直不行的話，重新開啟 App。',
                      textAlign: TextAlign.center,
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundSecondary,
                      ),
                    ),
                    const SizedBox(height: 20),
                    BrandPrimaryButton(
                      label: '再試一次',
                      onPressed: AppHaptics.onPress(
                        () => unawaited(
                          ref.read(practiceDataGateProvider).retry(),
                        ),
                      ),
                    ),
                  ]
                : [
                    const SizedBox(
                      width: 28,
                      height: 28,
                      child: CircularProgressIndicator(strokeWidth: 2.4),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      '正在整理練習室資料…',
                      textAlign: TextAlign.center,
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundSecondary,
                      ),
                    ),
                  ],
          ),
        ),
      ),
    );
  }
}

/// 跟著練習室資料關卡走的頁面（#176 主審第 1 輪 P1-3）：「最近練習」清單與練習回顧。
///
/// 打開時記下關卡的世代 [generation]；之後換了帳號、開始整理、清不掉（世代一變，或關卡沒放行），內容馬上
/// 換成空白、頁面把自己關掉：不留上一個帳號的逐字稿，也不讓人按「續聊」把它交給新的聊天控制器。
class PracticeDataBoundRoute extends ConsumerStatefulWidget {
  const PracticeDataBoundRoute({
    super.key,
    required this.generation,
    required this.child,
  });

  final int generation;
  final Widget child;

  @override
  ConsumerState<PracticeDataBoundRoute> createState() =>
      _PracticeDataBoundRouteState();
}

class _PracticeDataBoundRouteState
    extends ConsumerState<PracticeDataBoundRoute> {
  bool _closing = false;

  bool _isCurrent(PracticeDataAccess access) =>
      access.isReady && access.generation == widget.generation;

  @override
  Widget build(BuildContext context) {
    final notified = ref.watch(practiceDataAccessProvider);
    // 通知晚一步才到：也問關卡當下的狀態，兩個都對才顯示。
    final live = ref.read(practiceDataGateProvider).access;
    if (_isCurrent(notified) && _isCurrent(live)) return widget.child;
    _close();
    return const SizedBox.shrink();
  }

  void _close() {
    if (_closing) return;
    _closing = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final route = ModalRoute.of(context);
      if (route == null || !route.isActive) return;
      final navigator = Navigator.of(context);
      if (route.isCurrent) {
        navigator.pop();
      } else {
        navigator.removeRoute(route);
      }
    });
  }
}
