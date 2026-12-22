// lib/features/partner/presentation/screens/partner_list_screen.dart
//
// 首頁分頁內容（首頁 v1.1，規格 VibeSync_首頁_Claude_Code_v1.1）。
//
// - 還沒有對象：主視覺（這句怎麼回？＋Sydney＋卡內「分析聊天」）→ 三個捷徑 →
//   起步任務。窄螢幕或放大字級改頂欄版（見 home_hero_card.dart）。
// - 已有對象：Sydney 留在頂欄；全寬「分析聊天」→ 三個捷徑 →「我的對象」與名單
//   →起步任務。「＋」在「我的對象」標題右側，沿用 /partner/new。
// - 「分析聊天」只換頁、不建資料（home_partner_picker.dart）：沒有對象開新增對象頁，
//   已有對象先開「跟誰聊天？」選人。
// - 額度小條放整頁最下面（Eric 2026-12-21）。
// - 名單還在等登入狀態（第一幀）：先排 Sydney 與入口，不顯示任務與名單，免得
//   一瞬間把「沒有對象」當成結果。
// - Sydney 只有一份人物圖層（home_coach_stage.dart）：主視覺捲到頭頂快進頂欄時
//   交給頂欄，往回捲再交回來；這頁只負責回報「該不該交」。
//
// Aggregate is watched AT THE LIST LEVEL (not inside the card) so each row
// re-evaluates only when its own partner's conversations change. This keeps
// the narrow-invalidation contract intact (Codex C1) and lets the card stay
// pure-render (Codex r1 P1.3b).
//
// Phase 4 Task 2 also captures the live `conversationsByPartner.length` per
// row and routes it into the two-mode delete dialog. Counting from the
// provider — NOT from `aggregate.totalRounds` — guards against the
// zero-round-conversation false-safe (Codex P1.2).
import 'package:animations/animations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_feedback_snack_bar.dart';
import '../../../conversation/data/providers/conversation_providers.dart';
import '../../../subscription/presentation/widgets/home_quota_strip.dart';
import '../../data/providers/partner_banner_providers.dart';
import '../../data/providers/partner_write_controller.dart';
import '../../data/repositories/partner_repository.dart';
import '../../data/services/partner_banner_service.dart';
import '../../domain/entities/partner.dart';
import '../providers/partner_providers.dart';
import 'partner_detail_screen.dart';
import '../widgets/getting_started_checklist.dart';
import '../widgets/home_coach_presence.dart';
import '../widgets/home_coach_stage.dart';
import '../widgets/home_feature_entries.dart';
import '../widgets/home_hero_card.dart';
import '../widgets/home_partner_picker.dart';
import '../widgets/partner_list_card.dart';
import '../widgets/same_name_dedupe_banner.dart';

/// 首頁左右留白與區塊間距（390 pt 寬時內容 350）。
const double kHomeSideMargin = 20;
const double kHomeBlockGap = 16;

/// 主視覺卡片上緣到可視區頂端的距離。
const double kHomePageTopPadding = 16;

/// 主視覺 Sydney 頭頂離頂欄下緣不到這麼多就交給頂欄；往回捲到
/// [_kUndockAt] 以上才交回來，中間留一段遲滯，避免在臨界點來回切。
const double _kDockAt = 4;
const double _kUndockAt = 12;

class PartnerListScreen extends ConsumerStatefulWidget {
  const PartnerListScreen({
    super.key,
    this.bottomPadding = 24,
    this.coachPose = HomeCoachPose.greeting,
  });

  final double bottomPadding;

  /// 沒有 Sydney 圖層時（例如單獨掛這頁的測試）用的姿勢；掛在 MainShell 底下
  /// 時一律以圖層的姿勢為準。
  final HomeCoachPose coachPose;

  /// 「我的對象」標題列與右側「＋」。
  static const partnersHeaderKey = Key('home_partners_header');
  static const addPartnerKey = Key('home_add_partner');
  static const heroKey = Key('home_hero_card');

  @override
  ConsumerState<PartnerListScreen> createState() => _PartnerListScreenState();
}

class _PartnerListScreenState extends ConsumerState<PartnerListScreen> {
  final ScrollController _scroll = ScrollController();
  final ValueNotifier<bool> _dockRequested = ValueNotifier<bool>(false);

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_syncDockRequest);
  }

  @override
  void dispose() {
    _scroll.removeListener(_syncDockRequest);
    _scroll.dispose();
    _dockRequested.dispose();
    super.dispose();
  }

  /// 主視覺 Sydney 的頭頂（卡片上緣＋頭頂偏移－捲動量）快要進頂欄時請圖層
  /// 交給頂欄。只有主視覺在的時候有意義；其他版面沒有主視覺槽，圖層自己就在頂欄。
  void _syncDockRequest() {
    if (!_scroll.hasClients) return;
    final headTop =
        kHomePageTopPadding + kHomeCoachHeroHeadTop - _scroll.offset;
    final docked = _dockRequested.value;
    if (!docked && headTop < _kDockAt) {
      _dockRequested.value = true;
    } else if (docked && headTop >= _kUndockAt) {
      _dockRequested.value = false;
    }
  }

  void _openAnalyze() => openHomeAnalyze(context);

  @override
  Widget build(BuildContext context) {
    final pending = ref.watch(partnerListPendingProvider);
    final partners = ref.watch(partnerListProvider);
    final hasPartners = !pending && partners.isNotEmpty;

    return LayoutBuilder(
      builder: (context, constraints) {
        final contentWidth = constraints.maxWidth - kHomeSideMargin * 2;
        final hero = hasPartners
            ? null
            : HomeHeroLayout.resolve(
                cardWidth: contentWidth,
                textScaler: MediaQuery.textScalerOf(context),
                baseStyle: DefaultTextStyle.of(context).style,
              );
        final showsHero = hero != null && !hero.compact;

        return CustomScrollView(
          controller: _scroll,
          slivers: [
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(
                kHomeSideMargin,
                kHomePageTopPadding,
                kHomeSideMargin,
                0,
              ),
              sliver: SliverToBoxAdapter(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (showsHero)
                      HomeHeroCard(
                        key: PartnerListScreen.heroKey,
                        layout: hero,
                        cardWidth: contentWidth,
                        pose: widget.coachPose,
                        dockRequested: _dockRequested,
                        onAnalyze: _openAnalyze,
                      )
                    else ...[
                      if (!hasPartners) ...[
                        const HomeCompactHeading(),
                        const SizedBox(height: kHomeBlockGap),
                      ],
                      HomeAnalyzeButton(onPressed: _openAnalyze),
                    ],
                    const SizedBox(height: kHomeBlockGap),
                    const HomeFeatureEntries(),
                  ],
                ),
              ),
            ),
            if (hasPartners) ..._buildPartnerSection(partners),
            if (!pending)
              SliverPadding(
                padding: EdgeInsets.fromLTRB(
                  kHomeSideMargin,
                  kHomeBlockGap,
                  kHomeSideMargin,
                  widget.bottomPadding,
                ),
                sliver: const SliverToBoxAdapter(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      GettingStartedChecklist(),
                      SizedBox(height: kHomeBlockGap),
                      // 額度小條放整頁最下面（Eric 2026-12-21）。
                      HomeQuotaStrip(),
                    ],
                  ),
                ),
              )
            else
              SliverToBoxAdapter(
                child: SizedBox(height: widget.bottomPadding),
              ),
          ],
        );
      },
    );
  }

  List<Widget> _buildPartnerSection(List<Partner> partners) {
    // Banner gating (Phase 4 Task 4):
    //   uid null  → no banner (no scope to key dismissal)
    //   no dup    → no banner
    //   dismissed → no banner (loading/error also treated as "don't show")
    final uid = ref.watch(authConversationScopeProvider).valueOrNull;
    final dupPair = uid == null ? null : _findFirstDupPair(partners);
    final dismissedAsync = uid == null
        ? const AsyncValue<bool>.data(true)
        : ref.watch(partnerDedupeBannerDismissedProvider(uid));
    final showBanner = dupPair != null && dismissedAsync.value == false;
    final bannerCount = showBanner ? 1 : 0;
    final listItemCount = partners.length + bannerCount;

    return [
      SliverPadding(
        padding: const EdgeInsets.fromLTRB(
          kHomeSideMargin,
          kHomeBlockGap,
          kHomeSideMargin,
          4,
        ),
        sliver: SliverToBoxAdapter(
          child: _PartnersHeader(count: partners.length),
        ),
      ),
      SliverPadding(
        padding: const EdgeInsets.symmetric(horizontal: kHomeSideMargin),
        sliver: SliverList.builder(
          itemCount: listItemCount,
          itemBuilder: (context, i) {
            if (showBanner && i == 0) {
              return SameNameDedupeBanner(
                partnerName: dupPair.newer.name,
                onMergeTap: () =>
                    _onMergeDuplicate(context, ref, uid!, dupPair),
                onDismissTap: () async {
                  await PartnerBannerService.markDismissed(uid!);
                  try {
                    // Guard against widget disposal during the await above —
                    // sign-out / nav-away invalidates ref before this lands.
                    ref.invalidate(partnerDedupeBannerDismissedProvider(uid));
                  } catch (e, st) {
                    // Widget disposed; invalidation is moot, but keep a breadcrumb
                    // in debug logs so real dismiss failures are not silent.
                    debugPrint(
                      'PartnerListScreen banner dismiss invalidation skipped: '
                      '$e\n$st',
                    );
                  }
                },
              );
            }
            final pIndex = showBanner ? i - 1 : i;
            return _buildPartnerRow(context, partners[pIndex]);
          },
        ),
      ),
    ];
  }

  Widget _buildPartnerRow(BuildContext context, Partner p) {
    final agg = ref.watch(partnerAggregateProvider(p.id));
    // Codex P1.2 — count real conversation rows, not aggregate.totalRounds
    // (zero-round conversations would otherwise be invisible to the
    // delete dialog and let the user fall straight into the repo throw).
    final convCount = ref.watch(conversationsByPartnerProvider(p.id)).length;
    // OpenContainer 與系統 reduced-motion 整合不完整，
    // reduce motion 時退回原本的 go_router push。
    final reduceMotion =
        MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    if (reduceMotion) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: PartnerListCard(
          partner: p,
          aggregate: agg,
          onTap: () => context.push('/partner/${p.id}'),
          onDelete: () => _onDelete(context, ref, p, convCount),
        ),
      );
    }
    // 卡片原地長成詳情頁（container transform）。走 Navigator 自家
    // route、不經 go_router；/partner/:partnerId GoRoute 保留給
    // deep link 等其他入口。
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: OpenContainer(
        transitionType: ContainerTransitionType.fadeThrough,
        transitionDuration: AppMotion.containerTransform,
        closedElevation: 0,
        openElevation: 0,
        closedColor: Colors.transparent,
        openColor: AppColors.partnerDetailBgTop,
        middleColor: AppColors.partnerDetailBgTop,
        closedShape: RoundedRectangleBorder(
          // 對齊 PartnerListCard 實際圓角（22）。
          borderRadius: BorderRadius.circular(22),
        ),
        closedBuilder: (context, open) => PartnerListCard(
          partner: p,
          aggregate: agg,
          onTap: open,
          onDelete: () => _onDelete(context, ref, p, convCount),
        ),
        openBuilder: (context, _) => PartnerDetailScreen(partnerId: p.id),
      ),
    );
  }

  /// First same-name pair, ordered by createdAt ASC.
  /// Returns null when no group of size ≥2 exists.
  /// older=earliest createdAt (survivor); newer=second earliest (absorbed).
  /// (D-P4-2: keep the older identity, absorb the newer duplicate into it.)
  ({Partner older, Partner newer})? _findFirstDupPair(List<Partner> partners) {
    final byName = <String, List<Partner>>{};
    for (final p in partners) {
      byName.putIfAbsent(p.name, () => []).add(p);
    }
    for (final entry in byName.entries) {
      if (entry.value.length >= 2) {
        final sorted = [...entry.value]
          ..sort((a, b) => a.createdAt.compareTo(b.createdAt));
        return (older: sorted[0], newer: sorted[1]);
      }
    }
    return null;
  }

  Future<void> _onMergeDuplicate(
    BuildContext context,
    WidgetRef ref,
    String uid,
    ({Partner older, Partner newer}) dupPair,
  ) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(partnerWriteControllerProvider.notifier).merge(
            fromId: dupPair.newer.id,
            toId: dupPair.older.id,
          );
      await PartnerBannerService.markDismissed(uid);
      try {
        ref.invalidate(partnerDedupeBannerDismissedProvider(uid));
      } catch (e, st) {
        debugPrint(
          'PartnerListScreen merge invalidation skipped: $e\n$st',
        );
      }
      messenger.showSnackBar(
        buildBrandFeedbackSnackBar(
          title: '已合併「${dupPair.older.name}」',
        ),
      );
    } catch (e, st) {
      debugPrint('PartnerListScreen direct merge failed: $e\n$st');
      messenger.showSnackBar(
        buildBrandFeedbackSnackBar(
          title: '合併失敗，請稍後再試',
          icon: Icons.error_outline_rounded,
          accentColor: AppColors.error,
        ),
      );
    }
  }

  Future<void> _onDelete(
    BuildContext context,
    WidgetRef ref,
    Partner partner,
    int conversationCount,
  ) async {
    if (conversationCount > 0) {
      await _showInformationalDialog(context, partner, conversationCount);
      return;
    }
    await _showConfirmDialog(context, ref, partner);
  }

  Future<void> _showInformationalDialog(
    BuildContext context,
    Partner partner,
    int conversationCount,
  ) async {
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.glassWhite,
        title: Text(
          '還不能刪除',
          style: const TextStyle(color: AppColors.glassTextPrimary),
        ),
        content: Text(
          '「${partner.name}」這張對象卡裡還有 $conversationCount 段對話\n\n'
          '請先打開對象頁，把紀錄刪掉或移到其他對象，清空後就能刪除這張對象卡',
          style: const TextStyle(color: AppColors.glassTextPrimary),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('知道了'),
          ),
        ],
      ),
    );
  }

  Future<void> _showConfirmDialog(
    BuildContext context,
    WidgetRef ref,
    Partner partner,
  ) async {
    // Capture messenger before any await so we don't reuse `context` across
    // async gaps (avoids `use_build_context_synchronously` lint).
    final messenger = ScaffoldMessenger.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.glassWhite,
        title: Text(
          '刪除對象',
          style: const TextStyle(color: AppColors.glassTextPrimary),
        ),
        content: Text(
          '確定刪除「${partner.name}」？',
          style: const TextStyle(color: AppColors.glassTextPrimary),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(
              '取消',
              style: const TextStyle(color: AppColors.unselectedText),
            ),
          ),
          TextButton(
            onPressed: AppHaptics.onPress(() => Navigator.of(ctx).pop(true)),
            style:
                TextButton.styleFrom(foregroundColor: AppColors.errorOnGlass),
            child: const Text('刪除'),
          ),
        ],
      ),
    );

    if (confirmed != true) return;

    try {
      await ref.read(partnerWriteControllerProvider.notifier).delete(partner);
      messenger.showSnackBar(
        buildBrandFeedbackSnackBar(
          title: '已刪除「${partner.name}」',
          icon: Icons.delete_outline_rounded,
        ),
      );
    } on PartnerHasConversationsException catch (e) {
      // Defensive — a conversation may have been created between the
      // dialog open and the repo call. Surface the live count.
      messenger.showSnackBar(
        buildBrandFeedbackSnackBar(
          title: '刪除失敗：仍有 ${e.conversationCount} 段對話',
          icon: Icons.error_outline_rounded,
          accentColor: AppColors.error,
        ),
      );
    } catch (e, st) {
      debugPrint('PartnerListScreen delete failed: $e\n$st');
      messenger.showSnackBar(
        buildBrandFeedbackSnackBar(
          title: '刪除失敗，請稍後再試',
          icon: Icons.error_outline_rounded,
          accentColor: AppColors.error,
        ),
      );
    }
  }
}

/// 「我的對象」標題列（≥44 pt）：名稱、人數，右側「＋」新增對象。
class _PartnersHeader extends StatelessWidget {
  const _PartnersHeader({required this.count});

  final int count;

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      key: PartnerListScreen.partnersHeaderKey,
      constraints: const BoxConstraints(minHeight: 44),
      child: Row(
        children: [
          Semantics(
            header: true,
            child: Text(
              '我的對象',
              style: AppTypography.titleLarge.copyWith(
                fontWeight: FontWeight.w800,
                color: AppColors.onBackgroundPrimary,
              ),
            ),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(999),
            ),
            child: Text(
              '$count',
              semanticsLabel: '$count 位',
              style: AppTypography.titleMedium.copyWith(
                fontWeight: FontWeight.w700,
                color: AppColors.onBackgroundSecondary,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ),
          const Spacer(),
          const _AddPartnerButton(),
        ],
      ),
    );
  }
}

/// 「＋」：44 × 44 點擊區，朗讀「新增對象」，沿用 /partner/new。
class _AddPartnerButton extends StatelessWidget {
  const _AddPartnerButton();

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: '新增對象',
      excludeSemantics: true,
      onTap: () => context.push('/partner/new'),
      child: Tooltip(
        message: '新增對象',
        excludeFromSemantics: true,
        child: InkResponse(
          key: PartnerListScreen.addPartnerKey,
          radius: 24,
          onTap: AppHaptics.onPress(() => context.push('/partner/new')),
          child: SizedBox(
            width: 44,
            height: 44,
            child: Center(
              child: Container(
                width: 36,
                height: 36,
                decoration: const BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: LinearGradient(
                    colors: [AppColors.ctaStart, AppColors.ctaEnd],
                  ),
                ),
                child: const Icon(
                  Icons.add_rounded,
                  size: 22,
                  color: AppColors.onCta,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
