// 生活圈子頁（串詳情、個人頁）共用的外框：返回鍵、置中標題、品牌背景，以及固定不捲的
// AI 揭露（規格 17 第 10 項：頁首的 AI 揭露一直在）。
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import 'practice_moments_ai_disclosure.dart';
import 'practice_moments_message.dart';

class CircleSubpageScaffold extends StatelessWidget {
  const CircleSubpageScaffold({
    super.key,
    required this.title,
    required this.body,
  });

  final String title;

  /// AI 揭露底下、可以捲的內容。
  final Widget body;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        centerTitle: true,
        leading: IconButton(
          icon: const Icon(
            Icons.arrow_back,
            color: AppColors.onBackgroundPrimary,
          ),
          tooltip: '返回',
          onPressed: () {
            // 從外部連結直接進來、沒有上一頁時，回生活圈。
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/practice-moments');
            }
          },
        ),
        title: Text(
          title,
          style: AppTypography.titleLarge.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w800,
          ),
        ),
        iconTheme: const IconThemeData(color: AppColors.onBackgroundPrimary),
      ),
      body: BrandPageBackground(
        // 透明的 Material 放在漸層上面：點貼文、回覆的水波紋才畫得出來（畫在 Scaffold 的
        // Material 上會被漸層蓋住，預審 P3）。
        child: Material(
          type: MaterialType.transparency,
          child: SafeArea(
            child: Column(
              children: [
                const PracticeMomentsAiDisclosure(),
                Expanded(child: body),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// server 的生活圈中途關掉了（旗標關、回 `invalid_mode`）：子頁顯示這一屏，不退回舊畫面
/// （舊畫面只有 feed）。回到動態後下拉重整或重新進來，feed 會自己退回舊畫面。
class CircleUnavailableMessage extends StatelessWidget {
  const CircleUnavailableMessage({super.key, required this.stateKey});

  final Key stateKey;

  @override
  Widget build(BuildContext context) {
    return PracticeMomentsMessage(
      stateKey: stateKey,
      icon: Icons.pause_circle_outline_rounded,
      title: '生活圈暫時休息中',
      message: '回到動態看看她們最近的貼文。',
    );
  }
}
