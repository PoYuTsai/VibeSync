// lib/features/onboarding/presentation/widgets/onboarding_finish_page.dart
//
// onboarding 轉換第 12 步第 4 頁：登入前把下一步講清楚——
//   - 2026-11-23 Eric：三條路徑登入後都先去練習室抽卡，所以主視覺一律放百位女孩拼貼、
//     說明一律講「先抽一位練習夥伴」（之前她回我了放示範判讀卡、剛配對放 Sydney 比讚；
//     OnboardingDemoVerdict 先留著，要換回來時用）；沒有路徑（不該發生）放 Sydney 比讚；
//   - 一句說明登入後先做什麼（置中）；
//   - 免費額度一列（左邊小標、右邊一句，見下方 v2.1；數字只用 AppConstants，跟伺服器
//     _shared/quota.ts 同步）；
//   - 第 3 頁有選目標才多一列：目標存進「關於我」，只有教練 1:1 會參考；
//   - AI 隱私一行（AiPrivacyDisclosure.onboardingLine）＋「看完整說明」，打開跟
//     設定頁「AI 與你的隱私」同一段文字的 sheet（含廠商行與登入前事件）。
// 這一頁取代原本獨立的隱私頁（R1-4／F5-A7 的 App Review 揭露），設定頁的常駐入口不動。
// 2026-12 v2.1（分鏡 06）：拿掉免費／付費方案那一整句翻牌說明，副標只剩一句「點圖鑑裡的
// 角色卡，就能開始練習。」；額度與目標兩列改成完整句。頂列「練習室」與底部按鈕（未登入
// 「前往登入」、已登入「繼續」）在 OnboardingScreen，不在本頁。
// 照 v2.1 參考圖（PR #244 確認）：副標改淡橘粗體；資訊列改成左邊小標、右邊句子，不放
// 圖示，上下各一條細分隔線。
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../../../core/constants/ai_privacy_disclosure.dart';
import '../../../../core/constants/app_constants.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../partner/presentation/widgets/home_coach_presence.dart';
import '../../domain/onboarding_intent.dart';
import 'onboarding_intent_page.dart' show breakAfterWhenOverflowing;
import 'onboarding_stage.dart';
import 'onboarding_visuals.dart';

/// 06 副標的淡橘：品牌橘往白色拉七成（照 v2.1 參考圖），深底上是淡橘粗體。
final Color _detailInk = Color.lerp(AppColors.ctaStart, Colors.white, 0.7)!;

class OnboardingFinishPage extends StatelessWidget {
  const OnboardingFinishPage({
    super.key,
    required this.intent,
    required this.hasGoals,
    required this.onOpenPrivacy,
  });

  /// 第 1 頁選的路徑；理論上一定有（第 1 頁要選了才會往下走），沒有就用通用說法。
  final OnboardingIntent? intent;

  /// 第 3 頁有沒有選目標。
  final bool hasGoals;

  /// 「看完整說明」。
  final VoidCallback onOpenPrivacy;

  /// 免費額度一列：數字只吃 AppConstants（付費頁比較表同一組常數）。
  static const freeQuotaLabel = '免費額度';
  static const freeQuotaLine = '每月 ${AppConstants.freeMonthlyLimit} 則，'
      '每天最多 ${AppConstants.freeDailyLimit} 則。';

  /// 有選目標才出現：目標只有教練 1:1 會讀（關於我 PR-5），不寫成「建議都會更像你」。
  static const goalsLabel = '你的目標';
  static const goalsLine = '教練 1:1 會參考，可在「關於我」修改。';

  static const privacyLinkLabel = '看完整說明';

  /// 登入後先做什麼：標題一句，小字補實際會看到的畫面。標題壓在 12 字內，375 寬的
  /// iPhone 也排得進一行，不會第二行只剩一個字。2026-11-23 起三條路徑登入後都先去
  /// 練習室（OnboardingScreen.routeForIntent），說法一樣。v2.1：小字只講點卡開始練習，
  /// 不再講翻牌怎麼送（那段說明留在圖鑑頁）。
  static ({String title, String? detail}) nextStepCopy(
    OnboardingIntent? intent,
  ) =>
      switch (intent) {
        OnboardingIntent.analyze ||
        OnboardingIntent.opener ||
        OnboardingIntent.practice =>
          practiceCopy,
        OnboardingIntent.browse || null => (
            title: '登入後就能開始',
            detail: null,
          ),
      };

  static const practiceCopy = (
    title: '登入後，先抽一位練習夥伴',
    detail: '點圖鑑裡的角色卡，就能開始練習。',
  );

  /// 這條路徑登入後去練習室（主視覺放百位女孩拼貼）。
  static bool goesToPractice(OnboardingIntent? intent) =>
      intent != null && intent != OnboardingIntent.browse;

  /// 主視覺以外的內容大約多高（標題、說明、資訊列、隱私一行、留白）。v2.1 資訊列上下
  /// 各多一條分隔線、列距 24，跟著加高。
  static const double contentReserve = 350;

  /// 主視覺（Sydney、拼貼）的上限。
  static const double heroMax = 220;

  @override
  Widget build(BuildContext context) {
    final copy = nextStepCopy(intent);
    return LayoutBuilder(
      builder: (context, constraints) {
        final hero = OnboardingStage.heroHeightOf(
          context,
          viewportHeight: constraints.maxHeight,
          contentReserve: contentReserve,
          max: heroMax,
        );
        final staged = hero > 0;
        final align = staged ? TextAlign.center : TextAlign.start;
        // 兩列的小標欄一樣寬，句子對齊。
        final labelWidth = _InfoRow.labelWidthOf(context, [
          freeQuotaLabel,
          if (hasGoals) goalsLabel,
        ]);
        return SingleChildScrollView(
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: Padding(
              padding: EdgeInsets.fromLTRB(24, staged ? 0 : 8, 24, 16),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (hero > 0) ...[
                        if (goesToPractice(intent))
                          Center(
                            child: OnboardingPracticeCollage(
                              key: const ValueKey(
                                'onboarding-finish-practice-collage',
                              ),
                              size: hero,
                              semanticLabel:
                                  OnboardingPracticeCollage.pageSemanticLabel,
                            ),
                          )
                        else
                          OnboardingSydneyHero(
                            pose: HomeCoachPose.encouragement,
                            height: hero,
                          ),
                        const SizedBox(height: 16),
                      ],
                      Text(
                        copy.title,
                        textAlign: align,
                        style: AppTypography.headlineMedium.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      if (copy.detail != null) ...[
                        const SizedBox(height: 8),
                        Text(
                          copy.detail!,
                          textAlign: align,
                          style: AppTypography.bodyMedium.copyWith(
                            color: _detailInk,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                      const SizedBox(height: 24),
                      // 細分隔線：資訊列不套卡片，用分隔線分層（DESIGN.md §2）。
                      const _InfoDivider(),
                      const SizedBox(height: 24),
                      _InfoRow(
                        label: freeQuotaLabel,
                        text: freeQuotaLine,
                        labelWidth: labelWidth,
                      ),
                      if (hasGoals) ...[
                        const SizedBox(height: 24),
                        _InfoRow(
                          label: goalsLabel,
                          text: goalsLine,
                          labelWidth: labelWidth,
                        ),
                      ],
                      const SizedBox(height: 24),
                      const _InfoDivider(),
                    ],
                  ),
                  Padding(
                    padding: const EdgeInsets.only(top: 24),
                    child: _PrivacyLine(onOpen: onOpenPrivacy),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

/// 資訊列上下的細分隔線。
class _InfoDivider extends StatelessWidget {
  const _InfoDivider();

  @override
  Widget build(BuildContext context) => Divider(
        height: 1,
        thickness: 1,
        color: Colors.white.withValues(alpha: 0.08),
      );
}

/// 一列資訊：左邊小標、右邊一句完整的話，不放圖示、不套卡片（DESIGN.md §2：同款卡片
/// 不平鋪堆疊）。句子在右欄排不進一行時在逗號後換行，第二行不會只剩一兩個字；讀屏照樣
/// 念整句。
class _InfoRow extends StatelessWidget {
  const _InfoRow({
    required this.label,
    required this.text,
    required this.labelWidth,
  });

  final String label;
  final String text;

  /// 小標欄寬（[labelWidthOf]）。
  final double labelWidth;

  static final TextStyle _labelStyle = AppTypography.bodyMedium.copyWith(
    color: AppColors.onBackgroundSecondary,
    fontWeight: FontWeight.w700,
  );

  static final TextStyle _textStyle = AppTypography.bodyMedium.copyWith(
    color: AppColors.onBackgroundPrimary,
  );

  /// [labels] 裡最寬的小標排成一行要多寬（量畫面上實際生效的樣式與字級）。
  static double labelWidthOf(BuildContext context, List<String> labels) {
    final style = DefaultTextStyle.of(context).style.merge(_labelStyle);
    final scaler = MediaQuery.textScalerOf(context);
    var width = 0.0;
    for (final label in labels) {
      final painter = TextPainter(
        text: TextSpan(text: label, style: style),
        textDirection: TextDirection.ltr,
        textScaler: scaler,
        maxLines: 1,
      )..layout();
      width = math.max(width, painter.width);
      painter.dispose();
    }
    return width.ceilToDouble();
  }

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: labelWidth,
          child: Text(label, maxLines: 1, style: _labelStyle),
        ),
        const SizedBox(width: 24),
        Expanded(
          child: LayoutBuilder(
            builder: (context, constraints) => Text(
              breakAfterWhenOverflowing(
                text,
                '，',
                // 量畫面上實際生效的樣式（含繼承的字型）。
                style: DefaultTextStyle.of(context).style.merge(_textStyle),
                maxWidth: constraints.maxWidth,
                textScaler: MediaQuery.textScalerOf(context),
              ),
              semanticsLabel: text,
              style: _textStyle,
            ),
          ),
        ),
      ],
    );
  }
}

/// AI 隱私一行，句尾接「看完整說明」。整行都可以點（至少 44 高），不只那四個
/// 字：點擊範圍夠大，審核員與讀螢幕軟體都找得到。連結接在句尾，不另起一行，
/// 免得第二行只剩「AI。」兩個字。
class _PrivacyLine extends StatelessWidget {
  const _PrivacyLine({required this.onOpen});

  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(18);
    // 裡面的 InkWell 被 excludeSemantics 排掉了，讀屏的點擊要接在這一層（主審 r1 P2）。
    return Semantics(
      button: true,
      label: '${AiPrivacyDisclosure.onboardingLine}。'
          '${OnboardingFinishPage.privacyLinkLabel}',
      onTap: onOpen,
      excludeSemantics: true,
      child: Material(
        color: Colors.transparent,
        borderRadius: radius,
        child: InkWell(
          key: const ValueKey('onboarding-privacy-link'),
          borderRadius: radius,
          onTap: onOpen,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 44),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 3),
                    child: Icon(
                      Icons.lock_outline_rounded,
                      size: 16,
                      color: AppColors.onBackgroundSecondary
                          .withValues(alpha: 0.78),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text.rich(
                      key: const ValueKey('onboarding-privacy-line'),
                      TextSpan(
                        children: [
                          const TextSpan(
                            text: '${AiPrivacyDisclosure.onboardingLine}。',
                          ),
                          TextSpan(
                            text: OnboardingFinishPage.privacyLinkLabel,
                            style: AppTypography.bodyMedium.copyWith(
                              color: AppColors.ctaStart,
                              fontWeight: FontWeight.w700,
                              decoration: TextDecoration.underline,
                              decorationColor: AppColors.ctaStart,
                            ),
                          ),
                        ],
                      ),
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundSecondary
                            .withValues(alpha: 0.82),
                        height: 1.5,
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

/// 「看完整說明」：跟設定頁「AI 與你的隱私」同一段 [AiPrivacyDisclosure.description]
/// （含廠商行、登入前事件先存手機再補送那兩句）。純靜態揭露，不含同意邏輯。
Future<void> showOnboardingPrivacySheet(BuildContext context) {
  return showAppSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.brandSurface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
    ),
    builder: (sheetContext) => ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.85,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 24, 16, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const BrandIconBadge(icon: Icons.privacy_tip_outlined),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Text(
                          AiPrivacyDisclosure.title,
                          style: AppTypography.titleLarge.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  Text(
                    AiPrivacyDisclosure.description,
                    key: const ValueKey('onboarding-privacy-sheet-text'),
                    style: AppTypography.bodyMedium.copyWith(
                      color: AppColors.onBackgroundPrimary,
                      height: 1.7,
                    ),
                  ),
                ],
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
            child: BrandPrimaryButton(
              label: '知道了',
              onPressed: () => Navigator.of(sheetContext).pop(),
            ),
          ),
        ],
      ),
    ),
  );
}
