import 'dart:async';

import 'package:flutter/foundation.dart'
    show defaultTargetPlatform, kIsWeb, visibleForTesting;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/services/funnel_tracker.dart';
import '../../../../core/services/supabase_service.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_icons.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../../shared/widgets/onboarding_practice_collage.dart';
import '../../../onboarding/data/onboarding_service.dart';
import '../../../onboarding/domain/keyboard_onboarding_gate.dart';
import '../../../practice_chat/data/providers/practice_chat_providers.dart';
import '../../../report/data/providers/report_providers.dart';
import '../../../subscription/data/providers/subscription_providers.dart';
import '../../../user_profile/data/providers/user_profile_providers.dart';
import 'home_partner_picker.dart';
import 'home_sheet_frame.dart';

/// 首頁 v1.1「起步任務」：首頁只顯示一列進度（例如「1 / 3」），整列點開
/// 任務面板看細項。全完成後用既有的領獎卡取代進度列，領過就收起。
///
/// 2026-08-01 起縮為三項（iOS）／兩項（Android）：跟進提醒項移除（功能仍在設定頁）。
/// 2026-10-27 起網頁版也是兩項（含 iPhone Safari 開的網頁版，沒有鍵盤可裝）。
///
/// 訊號全部讀既有 provider／service，本元件不寫任何狀態；
/// 每項首次變成完成時打一發 `checklist_item_done`（per-item once-flag）。
class GettingStartedChecklist extends ConsumerWidget {
  const GettingStartedChecklist({super.key});

  /// 首頁的進度列。
  static const cardKey = Key('getting_started_checklist');

  /// 任務面板。
  static const panelKey = Key('getting_started_panel');

  /// 測試替身：widget 測試改不了 kIsWeb，用它模擬網頁版（null＝照常讀 kIsWeb）。
  @visibleForTesting
  static bool? debugIsWebOverride;

  /// 鍵盤項只在 iOS App 出現：網頁版沒有鍵盤可裝，在 iPhone Safari 開的也一樣
  /// （跟設定頁的鍵盤區同一個判斷；foundation 顯式 import——CI dart2js 教訓）。
  static bool get _showsKeyboardItem => isKeyboardSetupAvailable(
        platform: defaultTargetPlatform,
        isWeb: debugIsWebOverride ?? kIsWeb,
      );

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 鍵盤完成態走 ValueListenable：設定流程 pop 回首頁時本 widget 不重掛，
    // 靜態同步讀會 stale（比照 follow_up 的 stale bug 教訓）。
    return ValueListenableBuilder<bool>(
      valueListenable: OnboardingService.keyboardCompletedListenable,
      builder: (context, keyboardDone, _) {
        final items = _readItems(ref, keyboardDone: keyboardDone);

        // 每項首次完成打一發（per-item once-flag，best-effort）。
        final tracker = ref.read(funnelTrackerProvider);
        for (final item in items.where((i) => i.done)) {
          unawaited(
            tracker.trackOnce(
              'checklist_item_done',
              properties: {'item': item.id},
              onceKey: 'checklist_item_done_${item.id}',
            ),
          );
        }

        // 全完成 → 變身一次性贈抽領獎卡（領過就收起，三個捷徑照舊常駐）。
        if (items.every((i) => i.done)) {
          return const OnboardingDrawRewardCard();
        }

        final doneCount = items.where((i) => i.done).length;
        return _ProgressRow(
          doneCount: doneCount,
          total: items.length,
          onTap: () => _openPanel(context),
        );
      },
    );
  }

  /// 三項（或兩項）任務與完成態。首頁進度列與任務面板共用同一份判斷。
  static List<_ChecklistItem> _readItems(
    WidgetRef ref, {
    required bool keyboardDone,
  }) {
    final profile = ref.watch(userProfileControllerProvider).valueOrNull;
    final profileDone = profile != null && !profile.isEmpty;
    final firstActionDone =
        ref.watch(analysisHistoryEventsProvider).isNotEmpty ||
            ref.watch(practiceTemperatureTrendProvider).isNotEmpty;
    return [
      _ChecklistItem(
        id: 'profile',
        label: '關於我',
        done: profileDone,
        action: GettingStartedAction.aboutMe,
      ),
      _ChecklistItem(
        id: 'first_action',
        label: '完成一次分析或練習',
        done: firstActionDone,
      ),
      if (_showsKeyboardItem)
        _ChecklistItem(
          id: 'keyboard',
          // 「稍後設定」與關閉也算完成：看過即完成，不必啟用鍵盤
          // （onboarding 轉換第 13 步）。
          label: '查看鍵盤設定',
          done: keyboardDone,
          action: GettingStartedAction.keyboard,
        ),
    ];
  }

  /// 開任務面板；面板先收起，再從首頁開目的頁（避免兩張面板疊在一起）。
  static Future<void> _openPanel(BuildContext context) async {
    final action = await showHomeSheet<GettingStartedAction>(
      context: context,
      builder: (_) => const GettingStartedPanel(),
    );
    if (action == null || !context.mounted) return;
    switch (action) {
      case GettingStartedAction.aboutMe:
        unawaited(context.push('/profile/about-me?source=checklist'));
      case GettingStartedAction.analyze:
        // 等任務面板收完再開「跟誰聊天？」（沒有對象就直接到新增對象頁）。
        await Future<void>.delayed(AppMotion.sheetOut);
        if (!context.mounted) return;
        await openHomeAnalyze(context);
      case GettingStartedAction.practice:
        // 練習免填暱稱；只開練習室不算完成，任務判定照舊讀練習紀錄。
        unawaited(context.push('/practice-collection'));
      case GettingStartedAction.keyboard:
        unawaited(context.push('/settings/keyboard'));
    }
  }
}

/// 任務面板裡點了什麼。面板收起後由首頁執行，同一個操作只導覽一次。
enum GettingStartedAction { aboutMe, analyze, practice, keyboard }

/// 首頁的「起步任務」列：禮物圖示與名稱、右側進度與箭頭。
class _ProgressRow extends StatelessWidget {
  const _ProgressRow({
    required this.doneCount,
    required this.total,
    required this.onTap,
  });

  final int doneCount;
  final int total;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return MergeSemantics(
      child: Semantics(
        button: true,
        child: Material(
          key: GettingStartedChecklist.cardKey,
          color: AppColors.brandSurface.withValues(alpha: 0.88),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(22),
            side: BorderSide(color: Colors.white.withValues(alpha: 0.10)),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: AppHaptics.onPress(onTap),
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 60),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 16, 12),
                child: Row(
                  children: [
                    Icon(
                      TablerIcons.gift,
                      size: 22,
                      color: Colors.white.withValues(alpha: 0.78),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        '起步任務',
                        style: AppTypography.bodyLarge.copyWith(
                          color: AppColors.onBackgroundPrimary,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    Text(
                      '$doneCount / $total',
                      semanticsLabel: '已完成 $doneCount / $total',
                      style: AppTypography.bodyLarge.copyWith(
                        color: AppColors.onBackgroundPrimary,
                        fontWeight: FontWeight.w700,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                    const SizedBox(width: 4),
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
    );
  }
}

/// 起步任務面板：已完成的項目打勾並寫「已完成」，未完成的可以直接去做。
/// 點任何去處都先收面板（回傳 [GettingStartedAction]），再由首頁開目的頁。
class GettingStartedPanel extends ConsumerWidget {
  const GettingStartedPanel({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isPremium = ref.watch(subscriptionProvider).isPremium;
    return ValueListenableBuilder<bool>(
      valueListenable: OnboardingService.keyboardCompletedListenable,
      builder: (context, keyboardDone, _) {
        final items = GettingStartedChecklist._readItems(
          ref,
          keyboardDone: keyboardDone,
        );
        final doneCount = items.where((i) => i.done).length;
        void choose(GettingStartedAction action) =>
            Navigator.of(context).pop(action);

        return HomeSheetFrame(
          key: GettingStartedChecklist.panelKey,
          title: '起步任務',
          subtitle: '已完成 $doneCount / ${items.length}',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              DecoratedBox(
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.04),
                  borderRadius: BorderRadius.circular(22),
                  border:
                      Border.all(color: Colors.white.withValues(alpha: 0.08)),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (var i = 0; i < items.length; i++) ...[
                        if (i > 0)
                          Divider(
                            height: 1,
                            thickness: 1,
                            color: Colors.white.withValues(alpha: 0.08),
                          ),
                        _PanelItem(item: items[i], onChoose: choose),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  const Icon(
                    TablerIcons.gift,
                    size: 18,
                    color: AppColors.ctaStart,
                  ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Text(
                      isPremium ? '全部完成，多翻 1 次' : '全部完成，多抽 1 次',
                      style: AppTypography.bodyMedium.copyWith(
                        fontSize: 14,
                        color: AppColors.ctaStart,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        );
      },
    );
  }
}

class _PanelItem extends StatelessWidget {
  const _PanelItem({required this.item, required this.onChoose});

  final _ChecklistItem item;
  final ValueChanged<GettingStartedAction> onChoose;

  @override
  Widget build(BuildContext context) {
    final header = _PanelItemHeader(item: item);
    // 「完成一次分析或練習」：未完成時下方給兩個入口，任選一種。
    if (item.id == 'first_action' && !item.done) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            header,
            Padding(
              padding: const EdgeInsets.only(left: 33),
              child: _FirstActionButtons(onChoose: onChoose),
            ),
          ],
        ),
      );
    }
    final action = item.action;
    if (item.done || action == null) return header;
    return MergeSemantics(
      child: Semantics(
        button: true,
        child: InkWell(
          onTap: AppHaptics.onPress(() => onChoose(action)),
          child: header,
        ),
      ),
    );
  }
}

class _PanelItemHeader extends StatelessWidget {
  const _PanelItemHeader({required this.item});

  final _ChecklistItem item;

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 64),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Row(
          children: [
            Icon(
              item.done
                  ? Icons.check_circle_rounded
                  : Icons.radio_button_unchecked_rounded,
              key: item.done ? Key('checklist_done_${item.id}') : null,
              size: 21,
              color: item.done
                  ? AppColors.success
                  : Colors.white.withValues(alpha: 0.35),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                item.label,
                style: AppTypography.bodyLarge.copyWith(
                  fontSize: 16,
                  fontWeight: FontWeight.w600,
                  color: item.done
                      ? AppColors.onBackgroundSecondary
                      : AppColors.onBackgroundPrimary,
                ),
              ),
            ),
            if (item.done)
              Text(
                '已完成',
                style: AppTypography.bodyMedium.copyWith(
                  fontSize: 14,
                  color: AppColors.onBackgroundSecondary,
                ),
              )
            else if (item.action != null)
              ExcludeSemantics(
                child: Icon(
                  Icons.chevron_right_rounded,
                  size: 22,
                  color: Colors.white.withValues(alpha: 0.4),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// 「分析聊天」與附百位女孩拼貼的「去練習室」：標準各 138 × 48、間距 8；
/// 放不下（窄螢幕、大字級）就上下排。
class _FirstActionButtons extends StatelessWidget {
  const _FirstActionButtons({required this.onChoose});

  final ValueChanged<GettingStartedAction> onChoose;

  static const double _buttonWidth = 138;
  static const double _gap = 8;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final analyze = _PanelActionButton(
          key: const Key('checklist_action_analyze'),
          label: '分析聊天',
          emphasized: true,
          onTap: () => onChoose(GettingStartedAction.analyze),
        );
        final practice = _PanelActionButton(
          key: const Key('checklist_action_practice'),
          label: '去練習室',
          leading: const OnboardingPracticeCollage(
            size: 28,
            grid: 3,
            dim: 0.55,
            iconSize: 13,
          ),
          onTap: () => onChoose(GettingStartedAction.practice),
        );
        final textScale = MediaQuery.textScalerOf(context).scale(14) / 14;
        final sideBySide =
            constraints.maxWidth >= _buttonWidth * 2 + _gap && textScale <= 1.3;
        if (!sideBySide) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [analyze, const SizedBox(height: _gap), practice],
          );
        }
        return Row(
          children: [
            Expanded(child: analyze),
            const SizedBox(width: _gap),
            Expanded(child: practice),
          ],
        );
      },
    );
  }
}

class _PanelActionButton extends StatelessWidget {
  const _PanelActionButton({
    super.key,
    required this.label,
    required this.onTap,
    this.leading,
    this.emphasized = false,
  });

  final String label;
  final VoidCallback onTap;
  final Widget? leading;
  final bool emphasized;

  @override
  Widget build(BuildContext context) {
    final borderColor = emphasized
        ? AppColors.ctaStart.withValues(alpha: 0.55)
        : Colors.white.withValues(alpha: 0.14);
    return Semantics(
      button: true,
      excludeSemantics: true,
      label: label,
      onTap: onTap,
      child: Material(
        color: emphasized
            ? AppColors.ctaStart.withValues(alpha: 0.10)
            : Colors.white.withValues(alpha: 0.06),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: borderColor),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: AppHaptics.onPress(onTap),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 48),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  if (leading != null) ...[
                    leading!,
                    const SizedBox(width: 8),
                  ],
                  Flexible(
                    child: Text(
                      label,
                      textAlign: TextAlign.center,
                      style: AppTypography.bodyMedium.copyWith(
                        fontSize: 14,
                        fontWeight: FontWeight.w700,
                        color: emphasized
                            ? AppColors.ctaStart
                            : AppColors.onBackgroundPrimary,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 起步清單全完成的一次性贈抽狀態。呼叫即 grant（server 冪等），回傳
/// consumed：true=已用掉。autoDispose：離開首頁重進會重查（抽完回來卡片即消失）。
final onboardingDrawBonusConsumedProvider =
    FutureProvider.autoDispose<bool>((ref) {
  return ref.watch(practiceChatApiServiceProvider).grantOnboardingDrawBonus();
});

const _drawRewardDismissedKeyPrefix = 'onboarding_draw_reward_dismissed_v1_';

/// 領獎卡一次性收起旗標（per-uid 本機）。卡片與贈抽消耗刻意脫鉤（Eric 拍板
/// 2026-08-02 丙案）：點過「去抽卡」回首頁即永久收起；付費 tier 的贈抽仍以
/// 懶消耗默默留在額度裡自動兌現。重裝/換機時退回看 server consumed
///（free 抽過＝consumed 亦會收，付費最壞情況＝再看到一次卡片，無害）。
final onboardingDrawRewardDismissedProvider =
    FutureProvider.autoDispose<bool>((ref) async {
  final uid = SupabaseService.currentUser?.id;
  if (uid == null) return false;
  final prefs = await SharedPreferences.getInstance();
  return prefs.getBool('$_drawRewardDismissedKeyPrefix$uid') ?? false;
});

Future<void> _markDrawRewardDismissed() async {
  final uid = SupabaseService.currentUser?.id;
  if (uid == null) return;
  final prefs = await SharedPreferences.getInstance();
  await prefs.setBool('$_drawRewardDismissedKeyPrefix$uid', true);
}

/// 起步清單全完成 → 領獎卡：送一次免費抽卡＋導練習室圖鑑（功能導覽一石二鳥）。
/// 贈抽已消耗（或狀態拿不到）→ 整卡消失，不擋首頁。
class OnboardingDrawRewardCard extends ConsumerWidget {
  const OnboardingDrawRewardCard({super.key});

  static const cardKey = Key('onboarding_draw_reward_card');

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 丙案：抽過一次回首頁即永久收起（本機旗標），與贈抽消耗脫鉤。
    final dismissed =
        ref.watch(onboardingDrawRewardDismissedProvider).valueOrNull ?? false;
    if (dismissed) return const SizedBox.shrink();

    final consumed = ref.watch(onboardingDrawBonusConsumedProvider);
    // 已消耗 → 永久消失；loading 一幀不佔版面；error 必須給「重試」出口
    //（Codex P2：provider 停在 error 不會自己重跑，藏卡＝把可領的獎藏死）。
    if (consumed.valueOrNull == true || consumed.isLoading) {
      return const SizedBox.shrink();
    }
    final isError = consumed.hasError;
    // 分身份文案：free 的獎勵是「馬上能抽的那張」；付費的獎勵是「疊在每日
    // 額度後的 +1」，領卡當下講清楚，之後兌現無感（懶消耗自動生效）。
    final isPremium = ref.watch(subscriptionProvider).isPremium;

    // 首頁 v1.1：全部完成後用這張卡取代起步任務的進度列。
    return Container(
      key: OnboardingDrawRewardCard.cardKey,
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
      decoration: BoxDecoration(
        color: AppColors.brandFlame.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.brandFlame.withValues(alpha: 0.45)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Icon(TablerIcons.gift,
                  size: 18, color: AppColors.brandFlame),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  isPremium ? '起步完成！加送你 1 次翻牌機會' : '起步完成！送你一次免費抽卡',
                  style: AppTypography.titleSmall.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            isError
                ? '獎勵狀態載入失敗，點一下重試。'
                : isPremium
                    ? '已加進你的翻牌額度——每日免費次數用完後，還能多翻一張。'
                    : '到 AI 練習室翻一張角色卡，馬上開始實戰演練。',
            style: AppTypography.bodySmall.copyWith(
              color: AppColors.onBackgroundSecondary,
            ),
          ),
          const SizedBox(height: 12),
          BrandPrimaryButton(
            label: isError ? '重試' : '去抽卡',
            onPressed: () {
              if (isError) {
                ref.invalidate(onboardingDrawBonusConsumedProvider);
                return;
              }
              unawaited(
                context.push('/practice-collection').whenComplete(() async {
                  // 回首頁即永久收起（丙案）；贈抽本身不受影響。
                  await _markDrawRewardDismissed();
                  if (!context.mounted) return;
                  ref.invalidate(onboardingDrawRewardDismissedProvider);
                  ref.invalidate(onboardingDrawBonusConsumedProvider);
                }),
              );
            },
          ),
        ],
      ),
    );
  }
}

class _ChecklistItem {
  const _ChecklistItem({
    required this.id,
    required this.label,
    required this.done,
    this.action,
  });

  final String id;
  final String label;
  final bool done;

  /// 整列點下去的去處；「完成一次分析或練習」由兩個按鈕各自決定，為 null。
  final GettingStartedAction? action;
}
