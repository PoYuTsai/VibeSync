// lib/features/partner/presentation/widgets/home_partner_picker.dart
//
// 首頁「分析聊天」（主視覺卡按鈕與起步任務面板共用）暫時的走法，PR #248 拆分
// （Eric 2026-12-22）：只換頁，不建卡、不建對話。
//
// - 沒有對象：開原本的新增對象頁，跟 main 的「建立對象卡，開始分析」同一條路
//   （[AddPartnerScreen.screenshotFlowLocation]，建好卡接著選截圖）。
// - 已有對象：開「跟誰聊天？」面板。點一位就進她的對象頁，從那裡照原本的方式
//   開始分析；「新的對象」開跟沒有對象時同一個新增對象頁（Bruce 選 B）。
// - 名單還在等登入狀態（[partnerListPendingProvider]，通常只有第一幀）：先不動，
//   不把「還不知道」當成「沒有對象」帶去建卡。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../conversation/domain/entities/session_context.dart';
import '../../domain/entities/partner.dart';
import '../providers/partner_providers.dart';
import '../screens/add_partner_screen.dart';
import 'home_sheet_frame.dart';

/// 從首頁（或起步任務面板）按「分析聊天」。
Future<void> openHomeAnalyze(BuildContext context) async {
  final container = ProviderScope.containerOf(context, listen: false);
  if (container.read(partnerListPendingProvider)) return;
  final router = GoRouter.of(context);
  if (container.read(partnerListProvider).isEmpty) {
    unawaited(router.push<void>(AddPartnerScreen.screenshotFlowLocation));
    return;
  }
  final pick = await showHomeSheet<HomePartnerPick>(
    context: context,
    builder: (_) => const HomePartnerPickerSheet(),
  );
  if (pick == null || !context.mounted) return;
  final partnerId = pick.partnerId;
  unawaited(
    router.push<void>(
      partnerId == null
          ? AddPartnerScreen.screenshotFlowLocation
          : '/partner/$partnerId',
    ),
  );
}

/// 面板選了什麼；[partnerId] 是 null＝「新的對象」。
class HomePartnerPick {
  const HomePartnerPick.partner(String this.partnerId);
  const HomePartnerPick.newPartner() : partnerId = null;

  final String? partnerId;
}

/// 「跟誰聊天？」：「新的對象」加上對象名單。點了就收面板，由
/// [openHomeAnalyze] 換頁；面板本身不寫任何資料。
class HomePartnerPickerSheet extends ConsumerWidget {
  const HomePartnerPickerSheet({super.key});

  static const closeKey = Key('home_partner_picker_close');
  static const newPartnerKey = Key('home_partner_picker_new');

  static Key partnerKey(String partnerId) =>
      Key('home_partner_picker_$partnerId');

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final partners = ref.watch(partnerListProvider);
    return HomeSheetFrame(
      title: '跟誰聊天？',
      subtitle: '選一位，到她的對象頁開始分析。',
      closeKey: closeKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _GroupBox(
            children: [
              _ChoiceRow(
                key: newPartnerKey,
                leading: const _CircleBadge(
                  color: AppColors.ctaStart,
                  child: Icon(
                    Icons.add_rounded,
                    size: 22,
                    color: AppColors.onCta,
                  ),
                ),
                title: '新的對象',
                subtitle: '建立對象卡，開始分析',
                onTap: () => Navigator.of(context)
                    .pop(const HomePartnerPick.newPartner()),
              ),
            ],
          ),
          if (partners.isNotEmpty) ...[
            const SizedBox(height: 16),
            Semantics(
              header: true,
              child: Text(
                '我的對象',
                style: AppTypography.bodyMedium.copyWith(
                  fontSize: 14,
                  fontWeight: FontWeight.w700,
                  color: AppColors.onBackgroundSecondary,
                ),
              ),
            ),
            const SizedBox(height: 8),
            _GroupBox(
              children: [
                for (final partner in partners)
                  _ChoiceRow(
                    key: partnerKey(partner.id),
                    leading: _CircleBadge(
                      color: Colors.white.withValues(alpha: 0.10),
                      child: Text(
                        _initial(partner.name),
                        style: AppTypography.titleMedium.copyWith(
                          fontSize: 16,
                          fontWeight: FontWeight.w800,
                          color: AppColors.onBackgroundPrimary,
                        ),
                      ),
                    ),
                    title: partner.name,
                    subtitle: _contextSummary(partner),
                    onTap: () => Navigator.of(context)
                        .pop(HomePartnerPick.partner(partner.id)),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

String _initial(String name) {
  final trimmed = name.trim();
  return trimmed.isEmpty ? '?' : trimmed.characters.first;
}

/// 「交友軟體・剛認識・邀約見面」：她的對象卡上的預設情境。沒設定的欄位顯示
/// 分析時會用的預設值（同 screenshot_session_context_defaults.dart），跟拆分前
/// 的面板一樣（Bruce 2026-12-22 選維持）。
String _contextSummary(Partner partner) => [
      (partner.defaultMeetingContext ?? MeetingContext.datingApp).displayLabel,
      (partner.defaultAcquaintanceDuration ?? AcquaintanceDuration.justMet)
          .displayLabel,
      (partner.defaultGoal ?? UserGoal.dateInvite).displayLabel,
    ].join('・');

/// 一組低對比底的列，列與列之間 hairline。
class _GroupBox extends StatelessWidget {
  const _GroupBox({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white.withValues(alpha: 0.05),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(22),
        side: BorderSide(color: Colors.white.withValues(alpha: 0.08)),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        children: [
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0)
              Divider(
                height: 1,
                thickness: 1,
                indent: 16,
                endIndent: 16,
                color: Colors.white.withValues(alpha: 0.08),
              ),
            children[i],
          ],
        ],
      ),
    );
  }
}

class _ChoiceRow extends StatelessWidget {
  const _ChoiceRow({
    super.key,
    required this.title,
    required this.subtitle,
    required this.leading,
    required this.onTap,
  });

  final String title;
  final String subtitle;
  final Widget leading;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return MergeSemantics(
      child: Semantics(
        button: true,
        child: InkWell(
          onTap: AppHaptics.onPress(onTap),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 64),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 12, 10),
              child: Row(
                children: [
                  ExcludeSemantics(child: leading),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.titleMedium.copyWith(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                            color: AppColors.onBackgroundPrimary,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          subtitle,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.bodyMedium.copyWith(
                            fontSize: 14,
                            color: AppColors.onBackgroundSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  ExcludeSemantics(
                    child: Icon(
                      Icons.chevron_right_rounded,
                      size: 22,
                      color: Colors.white.withValues(alpha: 0.55),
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

class _CircleBadge extends StatelessWidget {
  const _CircleBadge({required this.color, required this.child});

  final Color color;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 40,
      height: 40,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      child: child,
    );
  }
}
