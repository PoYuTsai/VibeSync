// lib/features/partner/presentation/widgets/partner_list_card.dart
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/liquid_motion_frame.dart';
import '../../../analysis/domain/entities/enthusiasm_level.dart';
import '../../../analysis/domain/entities/guide_v3_result.dart';
import '../../domain/entities/partner.dart';
import '../../domain/extensions/partner_aggregates.dart';
import 'japanese_led_signal.dart';

class PartnerListCard extends StatelessWidget {
  final Partner partner;
  final PartnerAggregateView aggregate;
  final VoidCallback onTap;
  final VoidCallback? onDelete;

  const PartnerListCard({
    super.key,
    required this.partner,
    required this.aggregate,
    required this.onTap,
    this.onDelete,
  });

  String _formatDate(DateTime? date) {
    if (date == null) return '';
    final now = clock.now();
    final diff = now.difference(date);
    if (diff.inDays == 0) return DateFormat('HH:mm').format(date);
    if (diff.inDays == 1) return '昨天';
    if (diff.inDays < 7) return '${diff.inDays}天前';
    return DateFormat('MM/dd').format(date);
  }

  List<String> _previewTags(List<String> interests, List<String> traits) {
    final out = <String>[];
    final maxLen =
        interests.length > traits.length ? interests.length : traits.length;
    for (var i = 0; i < maxLen && out.length < 3; i++) {
      if (i < interests.length) {
        out.add(interests[i]);
        if (out.length >= 3) break;
      }
      if (i < traits.length) {
        out.add(traits[i]);
      }
    }
    return out;
  }

  String _avatarLabel(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return '?';

    final latinWords = RegExp(
      r'[A-Za-z]+',
    ).allMatches(trimmed).map((m) => m.group(0)!).toList();
    if (latinWords.length >= 2) {
      return '${latinWords[0][0]}${latinWords[1][0]}'.toUpperCase();
    }
    if (latinWords.length == 1 && trimmed.startsWith(latinWords.first)) {
      return latinWords.first.characters.take(2).toString().toUpperCase();
    }

    return trimmed.characters.take(2).toString();
  }

  IconData _statusIcon(EnthusiasmLevel? level) {
    switch (level) {
      case EnthusiasmLevel.cold:
        return Icons.ac_unit_rounded;
      case EnthusiasmLevel.warm:
        return Icons.auto_awesome_rounded;
      case EnthusiasmLevel.hot:
        return Icons.local_fire_department_rounded;
      case EnthusiasmLevel.veryHot:
        return Icons.favorite_rounded;
      case null:
        return Icons.insights_rounded;
    }
  }

  double _avatarPhase(String id) {
    var hash = 0;
    for (final codeUnit in id.codeUnits) {
      hash = ((hash * 31) + codeUnit) & 0x7fffffff;
    }
    return (hash % 1000) / 1000;
  }

  Widget _buildAvatar() {
    return SizedBox.square(
      dimension: 54,
      child: LiquidMotionFrame(
        key: ValueKey('partner-avatar-liquid-${partner.id}'),
        shape: BoxShape.circle,
        borderWidth: 2.8,
        glowRadius: 10,
        // 效能降負（015-C）：0.92 是全 codebase 最強（report 卡僅 0.065–0.12），
        // N 張可見卡×每幀 blur 太重；降到 0.4／放慢到 9s，視覺仍有生命感。
        // Eric 真機驗收若覺得太淡，就地回調這兩個參數。
        strength: 0.4,
        phaseOffset: _avatarPhase(partner.id),
        duration: const Duration(milliseconds: 9000),
        child: Center(
          child: Container(
            width: 47,
            height: 47,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: AppColors.brandInk.withValues(alpha: 0.94),
              border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
            ),
            child: Center(
              child: Text(
                _avatarLabel(partner.name),
                style: AppTypography.titleMedium.copyWith(
                  color: Colors.white,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildStatusPill(EnthusiasmLevel? level, int? heat) {
    final tone = level?.color ?? Colors.white.withValues(alpha: 0.64);
    final text = heat == null ? '待分析' : '本次投入 $heat';

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: tone.withValues(alpha: heat == null ? 0.08 : 0.14),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(
          color: tone.withValues(alpha: heat == null ? 0.12 : 0.28),
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(_statusIcon(level), size: 13, color: tone),
          const SizedBox(width: 4),
          Text(
            text,
            style: AppTypography.caption.copyWith(
              color: heat == null ? Colors.white.withValues(alpha: 0.70) : tone,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }

  /// 燈號＋短狀態，放在原本熱度膠囊的位置（v3 沒有熱度）。Bruce 2026-10-21 燈號標籤規格：
  /// 左邊日本橫式三燈信號機、右邊「燈色 狀態」整句同色霓虹字，沒有底色與框；燈號讀不懂就
  /// 只寫狀態、不畫信號機。高度沿用原本膠囊，卡片其他東西不會移動。
  Widget _buildGuideV3StatusRow(GuideV3Light? light, String status) {
    final tone = light == null ? null : partnerSignalColor(light);
    final label = light == null ? status : '${light.label} $status';
    final style = AppTypography.caption.copyWith(
      // 13 是這一列的局部字級（DESIGN.md §3 登記例外），配 16 高的信號機。
      fontSize: 13,
      height: 1.2,
      letterSpacing: 0,
      fontWeight: FontWeight.w700,
      color: tone ?? Colors.white.withValues(alpha: 0.88),
      // 靜態霓虹：兩層同色光只貼著筆畫（DESIGN.md §7 登記）。
      shadows: tone == null
          ? null
          : [
              Shadow(color: tone.withValues(alpha: 0.45), blurRadius: 2),
              Shadow(color: tone.withValues(alpha: 0.20), blurRadius: 5),
            ],
    );
    // LayoutBuilder：在卡片自己的 Material 底下量字（跟原本膠囊吃同一組預設字型），
    // 也拿得到這一列能用的寬度。
    return LayoutBuilder(
      builder: (context, constraints) {
        // 信號機加整句放不下（窄畫面或大字）就拿掉信號機，字照樣完整顯示，不默默截斷
        // （Eric 2026-10-21 選 A）；連字都放不下才用省略號。
        final fits = JapaneseLedSignal.size.width +
                _signalGap +
                _measureLine(context, label, style).width <=
            constraints.maxWidth;
        final signalLight = fits ? light : null;
        return SizedBox(
          key: const ValueKey('partner-card-v3-status'),
          // 原本膠囊的高度：上下各 4 內距＋1 邊框，加上一行 12 號粗體。那行字沒設行高，
          // 跟著預設字型與字縮放走，所以用同一組設定量，不寫死數字（大字時一起長高）。
          height: _measureLine(context, status, _legacyStatusStyle).height +
              2 * (4 + 1),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (signalLight != null) ...[
                JapaneseLedSignal(light: signalLight),
                const SizedBox(width: _signalGap),
              ],
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  softWrap: false,
                  overflow: TextOverflow.ellipsis,
                  style: style,
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  static const double _signalGap = 6;

  /// 改版前膠囊裡那行字（12 號粗體）。
  static final TextStyle _legacyStatusStyle =
      AppTypography.caption.copyWith(fontWeight: FontWeight.w700);

  /// 用跟 Text 一樣的預設字型、粗體設定、字縮放與語系量一行字的大小，量完就丟。
  Size _measureLine(BuildContext context, String text, TextStyle style) {
    final defaultStyle = DefaultTextStyle.of(context);
    var effective = defaultStyle.style.merge(style);
    if (MediaQuery.boldTextOf(context)) {
      effective = effective.merge(const TextStyle(fontWeight: FontWeight.bold));
    }
    final painter = TextPainter(
      text: TextSpan(text: text, style: effective),
      textDirection: Directionality.of(context),
      textScaler: MediaQuery.textScalerOf(context),
      locale: Localizations.maybeLocaleOf(context),
      textHeightBehavior: defaultStyle.textHeightBehavior ??
          DefaultTextHeightBehavior.maybeOf(context),
      maxLines: 1,
    )..layout();
    final size = painter.size;
    painter.dispose();
    return size;
  }

  Widget _buildTrailing(String date) {
    return SizedBox(
      width: 64,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(
            date,
            style: AppTypography.caption.copyWith(
              color: Colors.white.withValues(alpha: 0.50),
              fontWeight: FontWeight.w600,
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          if (onDelete != null) ...[
            const SizedBox(height: 8),
            SizedBox(
              width: 36,
              height: 36,
              child: IconButton(
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(),
                icon: Icon(
                  Icons.delete_outline,
                  color: Colors.white.withValues(alpha: 0.46),
                  size: 22,
                ),
                onPressed: onDelete,
                tooltip: '刪除對象',
              ),
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final tags = _previewTags(aggregate.unionInterests, aggregate.unionTraits);
    final heat = aggregate.latestHeat == null
        ? null
        : clampVisibleInvestmentScore(aggregate.latestHeat!);
    final level = heat != null ? EnthusiasmLevel.fromScore(heat) : null;
    // v3 分析過的對象放燈號＋短狀態（Eric 2026-10-18），不放熱度膠囊：改版前沒有熱度，
    // 不能因為沒有分數就寫成「待分析」——他剛分析完；帶了熱度（Bruce 2026-10-19 路線二）
    // 也照樣放燈號，熱度在對象頁與報告。
    final showStatusPill = !aggregate.latestIsGuideV3;
    final guideV3 = aggregate.latestGuideV3Signals;
    final guideV3Status = guideV3?.status;
    final date = _formatDate(aggregate.lastInteraction);

    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(22),
      child: InkWell(
        onTap: () {
          AppHaptics.tap();
          onTap();
        },
        borderRadius: BorderRadius.circular(22),
        child: Ink(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              colors: [
                AppColors.brandSurface.withValues(alpha: 0.96),
                AppColors.brandSurface2.withValues(alpha: 0.92),
              ],
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
            ),
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.22),
                blurRadius: 22,
                offset: const Offset(0, 12),
              ),
            ],
          ),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 102),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
              child: Row(
                children: [
                  _buildAvatar(),
                  const SizedBox(width: 16),
                  Expanded(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          partner.name,
                          style: AppTypography.titleMedium.copyWith(
                            color: Colors.white.withValues(alpha: 0.93),
                            fontWeight: FontWeight.w800,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        if (showStatusPill) ...[
                          const SizedBox(height: 6),
                          _buildStatusPill(level, heat),
                        ] else if (guideV3 != null &&
                            guideV3Status != null) ...[
                          const SizedBox(height: 6),
                          _buildGuideV3StatusRow(guideV3.light, guideV3Status),
                        ],
                        if (tags.isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Text(
                            tags.join(' · '),
                            style: AppTypography.bodySmall.copyWith(
                              color: Colors.white.withValues(alpha: 0.62),
                              height: 1.25,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  _buildTrailing(date),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
