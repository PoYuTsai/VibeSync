// 練習室的免費試玩用完了（ADR #62）：從她的貼文按 ✈︎ 私訊她、或聊天頁的小視窗要開新的一場
// 回她的貼文時，先跳這張、不進聊天（生活圈規格 9.2 第 1 點，PR-9c）。字沿用練習室現有的兩句，
// 「今天用完」那句補上恢復時間（Bruce 選定），附一顆不顯眼的「查看方案」。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../../subscription/data/providers/subscription_providers.dart';
import '../../../subscription/presentation/paywall_entry.dart';
import '../../../subscription/presentation/quota_copy.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/services/practice_chat_api_service.dart';

/// 查場次最多等多久；過了就照舊進去（伺服器才是真的擋）。
const Duration kPracticeTrialCheckTimeout = Duration(seconds: 2);

/// 免費試玩的場次，最多等 [timeout]。付費、查不到或查太久都是 null（場次資訊寧缺勿誤，
/// 真正的擋下由伺服器決定，同 [practiceFreeTrialStatusProvider]）。[fresh] 時不用記著的，
/// 重查一次。
Future<PracticeFreeTrialStatus?> practiceTrialStatusNow(
  WidgetRef ref, {
  bool fresh = false,
  Duration timeout = kPracticeTrialCheckTimeout,
}) async {
  ProviderSubscription<AsyncValue<PracticeFreeTrialStatus?>>? keepAlive;
  try {
    if (!ref.read(subscriptionProvider).isFreeUser) return null;
    if (fresh) ref.invalidate(practiceFreeTrialStatusProvider);
    // autoDispose：等結果的這段時間要有人聽著，不然查到一半就被收掉。
    keepAlive = ref.listenManual(practiceFreeTrialStatusProvider, (_, __) {});
    final status =
        await ref.read(practiceFreeTrialStatusProvider.future).timeout(timeout);
    // 等的時候升級成付費了：這份場次不算數（#173 主審第 1 輪 P2）。
    if (!ref.read(subscriptionProvider).isFreeUser) return null;
    return status;
  } catch (_) {
    return null;
  } finally {
    keepAlive?.close();
  }
}

/// 免費試玩現在擋不擋新的一場；查不到、查太久都當作不擋。畫面上記著的結果說用完了時再查
/// 一次新的，才不會因為舊資料（例如已經過了早上 8 點）把人擋在外面；沒記著的那次本來就是
/// 新查的，不重查。兩次加起來也最多等 [timeout]，過了就照舊放行（真正的擋下在伺服器）。
Future<PracticeTrialBlock> practiceTrialBlockNow(
  WidgetRef ref, {
  Duration timeout = kPracticeTrialCheckTimeout,
}) async {
  Future<PracticeTrialBlock> check() async {
    final remembered = _practiceTrialStatusRemembered(ref);
    final block = practiceTrialBlockOf(
      await practiceTrialStatusNow(ref, timeout: timeout),
    );
    if (block == PracticeTrialBlock.none || !remembered) return block;
    return practiceTrialBlockOf(
      await practiceTrialStatusNow(ref, fresh: true, timeout: timeout),
    );
  }

  try {
    return await check().timeout(timeout);
  } on TimeoutException {
    return PracticeTrialBlock.none;
  }
}

/// 畫面上已經有查好的場次（例如資料卡在看）：那是記著的、可能是舊的。
bool _practiceTrialStatusRemembered(WidgetRef ref) {
  try {
    return ref.exists(practiceFreeTrialStatusProvider) &&
        ref.read(practiceFreeTrialStatusProvider).hasValue;
  } catch (_) {
    return false;
  }
}

/// 用完時的那一句（Bruce 選定）。
String practiceTrialUsedUpMessage(PracticeTrialBlock block) =>
    block == PracticeTrialBlock.total
        ? '免費試玩用完了，升級後她會記得你，每天中午還有新的她。'
        : '今天的 3 場試玩用完了，$kDailyQuotaResetLine，升級就能現在繼續。';

/// 跳用完的說明。主鈕「知道了」；「查看方案」做成不顯眼的文字鈕，按了才進付費頁。
Future<void> showPracticeTrialUsedUpSheet(
  BuildContext context, {
  required PracticeTrialBlock block,
}) async {
  final viewPlans = await showAppSheet<bool>(
    context: context,
    backgroundColor: AppColors.brandInk,
    showDragHandle: true,
    builder: (_) => _PracticeTrialUsedUpBody(block: block),
  );
  if (viewPlans != true || !context.mounted) return;
  unawaited(
    context.push(
      '/paywall',
      extra: block == PracticeTrialBlock.total
          ? PaywallEntry.practiceTrialTotalUsed
          : PaywallEntry.practiceTrialDailyUsed,
    ),
  );
}

class _PracticeTrialUsedUpBody extends ConsumerStatefulWidget {
  const _PracticeTrialUsedUpBody({required this.block});

  final PracticeTrialBlock block;

  @override
  ConsumerState<_PracticeTrialUsedUpBody> createState() =>
      _PracticeTrialUsedUpBodyState();
}

class _PracticeTrialUsedUpBodyState
    extends ConsumerState<_PracticeTrialUsedUpBody> {
  /// 已經是付費方案了（例如恢復購買、別台裝置買了）：這張說明不對了，收掉自己這一層，回 false
  /// 不進付費頁（#173 主審第 1、2 輪 P2）。在最上層就照常關；上面疊著別頁時只拿掉這張自己的
  /// 路由，上面那頁不動，關掉那頁之後也不會再露出這張。
  void _closeSelf() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final route = ModalRoute.of(context);
      final navigator = route?.navigator;
      // 已經在關（例如按了知道了）就不再動。
      if (route == null || navigator == null || !route.isActive) return;
      if (route.isCurrent) {
        navigator.pop(false);
      } else {
        navigator.removeRoute(route, false);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final block = widget.block;
    // 每次畫都照當下的方案，不只等方案變化：第一次畫之前就已經升級、被別頁蓋著的時候升級，
    // 都一樣收掉。
    final isFree = ref.watch(
      subscriptionProvider.select((subscription) => subscription.isFreeUser),
    );
    if (!isFree) _closeSelf();
    return SafeArea(
      child: Padding(
        key: const ValueKey('practice-trial-used-up-sheet'),
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(
              Icons.hourglass_bottom_rounded,
              size: 24,
              color: AppColors.ctaStart,
            ),
            const SizedBox(height: 12),
            Text(
              practiceTrialUsedUpMessage(block),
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
                key: const ValueKey('practice-trial-used-up-ok'),
                onPressed: AppHaptics.onPress(
                  () => Navigator.of(context).pop(false),
                ),
                style: FilledButton.styleFrom(
                  backgroundColor: AppColors.ctaStart,
                  foregroundColor: AppColors.onCta,
                  padding: const EdgeInsets.symmetric(vertical: 16),
                ),
                child: const Text('知道了'),
              ),
            ),
            const SizedBox(height: 4),
            TextButton(
              key: const ValueKey('practice-trial-used-up-plans'),
              // 按下去的那一刻已經是付費（還沒來得及收掉）：只關掉，不進付費頁。
              onPressed: () => Navigator.of(context)
                  .pop(ref.read(subscriptionProvider).isFreeUser),
              style: TextButton.styleFrom(
                foregroundColor: AppColors.onBackgroundSecondary,
              ),
              child: const Text('查看方案'),
            ),
          ],
        ),
      ),
    );
  }
}
