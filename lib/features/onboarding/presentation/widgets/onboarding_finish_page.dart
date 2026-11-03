// lib/features/onboarding/presentation/widgets/onboarding_finish_page.dart
//
// onboarding 轉換第 12 步第 4 頁：登入前把下一步講清楚——
//   - 上方主視覺依路徑換（2026-11-03 改版，Bruce 2026-11-02 實作報告 A5、D3）：她回我了
//     放示範判讀卡（放不下就改放 Sydney）、還沒有對象放百位女孩拼貼、剛配對放 Sydney
//     比讚；
//   - 依第 1 頁的路徑一句說明登入後先做什麼（置中）；
//   - 免費額度一列（小標＋內容兩行，D2；數字只用 AppConstants，跟伺服器
//     _shared/quota.ts 同步）；
//   - 第 3 頁有選目標才多一列：目標存進「關於我」，只有教練 1:1 會參考；
//   - AI 隱私一行（AiPrivacyDisclosure.onboardingLine）＋「看完整說明」，打開跟
//     設定頁「AI 與你的隱私」同一段文字的 sheet（含廠商行與登入前事件）。
// 這一頁取代原本獨立的隱私頁（R1-4／F5-A7 的 App Review 揭露），設定頁的常駐入口不動。
// 「繼續」按鈕在 OnboardingScreen 的底部，不在本頁。
import 'package:flutter/material.dart';

import '../../../../core/constants/ai_privacy_disclosure.dart';
import '../../../../core/constants/app_constants.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../partner/presentation/widgets/home_coach_presence.dart';
import '../../domain/onboarding_intent.dart';
import 'onboarding_stage.dart';
import 'onboarding_visuals.dart';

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
  static const freeQuotaLine = '每月 ${AppConstants.freeMonthlyLimit} 則、'
      '每天最多 ${AppConstants.freeDailyLimit} 則';

  /// 有選目標才出現：目標只有教練 1:1 會讀（關於我 PR-5），不寫成「建議都會更像你」。
  static const goalsLabel = '你選的目標';
  static const goalsLine = '存進「關於我」，教練 1:1 回答時會參考';

  static const privacyLinkLabel = '看完整說明';

  /// 每條路徑登入後先做什麼：標題一句，小字補實際會看到的畫面。標題壓在 12 字
  /// 內，375 寬的 iPhone 也排得進一行，不會第二行只剩一個字。
  static ({String title, String? detail}) nextStepCopy(
    OnboardingIntent? intent,
  ) =>
      switch (intent) {
        OnboardingIntent.analyze => (
            title: '登入後，丟一段對話截圖',
            detail: '先幫她建一張對象卡，建好就直接選截圖。',
          ),
        OnboardingIntent.opener => (
            title: '登入後，丟她的自介截圖',
            detail: '自介或照片都可以，幫你想幾句開場白。',
          ),
        OnboardingIntent.practice => (
            title: '登入後，先抽一位練習夥伴',
            // 登入前不知道方案：送的那一次只給免費帳號，付費方案用每天的免費翻牌
            // （Bruce 2026-10-30 真機、Eric 選 A）。
            detail: '免費帳號第一次進練習室會先送一次翻牌；付費方案用每天的免費翻牌。',
          ),
        OnboardingIntent.browse || null => (
            title: '登入後就能開始',
            detail: null,
          ),
      };

  /// 主視覺以外的內容大約多高（標題、說明、資訊列、隱私一行、留白）。
  static const double contentReserve = 330;

  /// 主視覺（Sydney、拼貼）的上限。
  static const double heroMax = 220;

  @override
  Widget build(BuildContext context) {
    final copy = nextStepCopy(intent);
    return LayoutBuilder(
      builder: (context, constraints) {
        final enlarged = OnboardingStage.textEnlarged(context);
        // 她回我了：放得下就放示範判讀卡，字級放大或空間不夠改放 Sydney。
        final showDemo = intent == OnboardingIntent.analyze &&
            !enlarged &&
            constraints.maxHeight - contentReserve >=
                OnboardingDemoVerdict.estimatedHeight;
        final hero = showDemo
            ? 0.0
            : OnboardingStage.heroHeightOf(
                context,
                viewportHeight: constraints.maxHeight,
                contentReserve: contentReserve,
                max: heroMax,
              );
        final staged = showDemo || hero > 0;
        final align = staged ? TextAlign.center : TextAlign.start;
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
                      if (showDemo) ...[
                        const OnboardingDemoVerdict(),
                        const SizedBox(height: 24),
                      ] else if (hero > 0) ...[
                        if (intent == OnboardingIntent.practice)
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
                            color: AppColors.onBackgroundSecondary,
                          ),
                        ),
                      ],
                      const SizedBox(height: 24),
                      // 細分隔線：資訊列不套卡片，用分隔線分層（DESIGN.md §2）。
                      Divider(
                        height: 1,
                        thickness: 1,
                        color: Colors.white.withValues(alpha: 0.08),
                      ),
                      const SizedBox(height: 16),
                      const _InfoRow(
                        icon: Icons.card_giftcard_outlined,
                        label: freeQuotaLabel,
                        text: freeQuotaLine,
                      ),
                      if (hasGoals) ...[
                        const SizedBox(height: 16),
                        const _InfoRow(
                          icon: Icons.flag_outlined,
                          label: goalsLabel,
                          text: goalsLine,
                        ),
                      ],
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

/// 一列資訊：小圖示＋「小標＋內容」兩行，不套卡片（DESIGN.md §2：同款卡片不平鋪
/// 堆疊）。
class _InfoRow extends StatelessWidget {
  const _InfoRow({
    required this.icon,
    required this.label,
    required this.text,
  });

  final IconData icon;
  final String label;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(
            icon,
            size: 18,
            color: AppColors.ctaStart.withValues(alpha: 0.86),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                label,
                style: AppTypography.caption.copyWith(
                  color: AppColors.onBackgroundSecondary,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                text,
                style: AppTypography.bodyMedium.copyWith(
                  color: AppColors.onBackgroundPrimary,
                  height: 1.5,
                ),
              ),
            ],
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
