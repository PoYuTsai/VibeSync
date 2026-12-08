// 生活圈私訊引用的畫面（規格 9.2，PR-9c）：輸入框上方的引用列、回貼文那則訊息上方的引用卡，
// 以及點了跳出來的貼文預覽（不疊頁）。內容都是按 ✈︎ 時帶進來的那份（只在記憶體）。
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../domain/entities/practice_chat_quote.dart';
import '../../domain/entities/practice_girl_profile.dart';
import '../../domain/entities/practice_moment_image.dart';
import 'practice_girl_photo.dart';
import 'practice_moment_tile.dart' show PracticeMomentImage;

/// 引用列與引用卡的小圖：跟動態上那則同一張（[PracticeChatQuote.imageSource]）。載不出就
/// 不畫，同動態的降級。
class PracticeChatQuoteThumb extends StatelessWidget {
  const PracticeChatQuoteThumb({
    super.key,
    required this.source,
    required this.girl,
    this.size = 40,
  });

  final MomentImageSource source;
  final PracticeGirlProfile? girl;
  final double size;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(8);
    final cacheWidth = practiceGirlPhotoCacheWidth(
      context,
      width: size,
      height: size,
    );
    final Widget image;
    switch (source) {
      case MomentSelfPortraitImage():
        final profile = girl;
        if (profile == null) return const SizedBox.shrink();
        image = PracticeGirlPhoto(
          profile: profile,
          width: size,
          height: size,
          borderRadius: radius,
          cacheWidth: cacheWidth,
        );
      case MomentSceneImage(:final assetPath):
        image = ClipRRect(
          borderRadius: radius,
          child: Image.asset(
            assetPath,
            width: size,
            height: size,
            fit: BoxFit.cover,
            cacheWidth: cacheWidth,
            errorBuilder: (_, __, ___) => const SizedBox.shrink(),
          ),
        );
      case MomentRemoteImage(:final url):
        image = ClipRRect(
          borderRadius: radius,
          child: CachedNetworkImage(
            imageUrl: url,
            width: size,
            height: size,
            fit: BoxFit.cover,
            memCacheWidth: cacheWidth,
            fadeInDuration: Duration.zero,
            fadeOutDuration: Duration.zero,
            placeholder: (_, __) => Container(
              width: size,
              height: size,
              color: AppColors.glassBorder.withValues(alpha: 0.35),
            ),
            errorWidget: (_, __, ___) => const SizedBox.shrink(),
          ),
        );
    }
    // 圖只是摘要的一部分，念的是文字。
    return ExcludeSemantics(
      child: KeyedSubtree(
        key: const ValueKey('practice-quote-thumb'),
        child: image,
      ),
    );
  }
}

/// 輸入框上方的引用列：「回覆小雨的貼文・3 天前」、內文摘要一行、有圖放縮圖。點列跳貼文
/// 預覽；✕ 取消（沒送就丟）。送出或提示產生中 [onCancel] 給 null，✕ 鎖住（那一發帶不帶
/// 引用已經定了）。
class PracticeChatQuoteBar extends StatelessWidget {
  const PracticeChatQuoteBar({
    super.key,
    required this.quote,
    required this.girl,
    required this.onOpen,
    required this.onCancel,
  });

  final PracticeChatQuote quote;
  final PracticeGirlProfile? girl;
  final VoidCallback onOpen;
  final VoidCallback? onCancel;

  @override
  Widget build(BuildContext context) {
    final source = quote.imageSource;
    final name = girl?.displayName ?? '她';
    final when = quoteRelativeLabel(quote.postedAt, DateTime.now());
    return Padding(
      key: const ValueKey('practice-quote-bar'),
      padding: const EdgeInsets.only(bottom: 8),
      child: Material(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
        clipBehavior: Clip.antiAlias,
        child: Row(
          children: [
            Expanded(
              child: InkWell(
                key: const ValueKey('practice-quote-bar-open'),
                onTap: onOpen,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(0, 8, 4, 8),
                  child: Row(
                    children: [
                      Container(
                        width: 3,
                        height: 36,
                        margin: const EdgeInsets.only(right: 10),
                        decoration: const BoxDecoration(
                          color: AppColors.ctaStart,
                          borderRadius: BorderRadius.horizontal(
                            right: Radius.circular(2),
                          ),
                        ),
                      ),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              '回覆$name的貼文・$when',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: AppTypography.caption.copyWith(
                                color: AppColors.ctaStart,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              quote.body,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: AppTypography.bodySmall.copyWith(
                                color: AppColors.onBackgroundSecondary,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (source != null) ...[
                        const SizedBox(width: 8),
                        PracticeChatQuoteThumb(source: source, girl: girl),
                      ],
                    ],
                  ),
                ),
              ),
            ),
            IconButton(
              key: const ValueKey('practice-quote-bar-cancel'),
              tooltip: '取消回覆這則貼文',
              onPressed: onCancel,
              icon: const Icon(Icons.close_rounded, size: 18),
              color: AppColors.onBackgroundSecondary,
              disabledColor:
                  AppColors.onBackgroundSecondary.withValues(alpha: 0.35),
              visualDensity: VisualDensity.compact,
            ),
          ],
        ),
      ),
    );
  }
}

/// 回貼文那則訊息上方的引用卡（9.2 第 6 點，樣式比照 IG 回限動）：「你回覆了小雨的貼文」、
/// 貼文摘要與時間，靠右跟在他的泡泡上面。點了跳貼文預覽。
class PracticeChatQuoteCard extends StatelessWidget {
  const PracticeChatQuoteCard({
    super.key,
    required this.quote,
    required this.girl,
    required this.onOpen,
  });

  final PracticeChatQuote quote;
  final PracticeGirlProfile? girl;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final source = quote.imageSource;
    final name = girl?.displayName ?? '她';
    final when = quoteRelativeLabel(quote.postedAt, DateTime.now());
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            '你回覆了$name的貼文',
            style: AppTypography.caption.copyWith(
              color: AppColors.chatMetaGrey,
            ),
          ),
          const SizedBox(height: 4),
          ConstrainedBox(
            constraints: BoxConstraints(
              maxWidth: MediaQuery.sizeOf(context).width * 0.62,
            ),
            child: Material(
              color: Colors.white.withValues(alpha: 0.72),
              borderRadius: BorderRadius.circular(14),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                key: const ValueKey('practice-quote-card'),
                onTap: onOpen,
                child: Padding(
                  padding: const EdgeInsets.all(8),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (source != null) ...[
                        PracticeChatQuoteThumb(
                          source: source,
                          girl: girl,
                          size: 44,
                        ),
                        const SizedBox(width: 8),
                      ],
                      Flexible(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              quote.body,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: AppTypography.bodySmall.copyWith(
                                color: AppColors.glassTextPrimary,
                                height: 1.35,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              when,
                              style: AppTypography.caption.copyWith(
                                color: AppColors.chatMetaGrey,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 點引用列或引用卡：跳出她那則貼文的預覽（9.2 第 1 點：不疊頁）。
Future<void> showPracticeChatQuotePreview(
  BuildContext context, {
  required PracticeChatQuote quote,
  required PracticeGirlProfile? girl,
}) {
  final source = quote.imageSource;
  final name = girl?.displayName ?? '她';
  return showAppSheet<void>(
    context: context,
    backgroundColor: AppColors.brandInk,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (sheetContext) => SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.8,
        ),
        child: SingleChildScrollView(
          key: const ValueKey('practice-quote-preview'),
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  if (girl != null) ...[
                    ExcludeSemantics(
                      child: PracticeGirlPhoto(
                        profile: girl,
                        width: 36,
                        height: 36,
                        circle: true,
                        cacheWidth: practiceGirlPhotoCacheWidth(
                          sheetContext,
                          width: 36,
                          height: 36,
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                  ],
                  Expanded(
                    child: Text(
                      name,
                      style: AppTypography.titleSmall.copyWith(
                        color: Colors.white,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  Text(
                    quoteRelativeLabel(quote.postedAt, DateTime.now()),
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Text(
                quote.body,
                style: AppTypography.bodyLarge.copyWith(
                  color: Colors.white,
                  height: 1.5,
                ),
              ),
              if (source != null) ...[
                const SizedBox(height: 12),
                PracticeMomentImage(
                  source: source,
                  profile: girl,
                  displayName: name,
                ),
              ],
            ],
          ),
        ),
      ),
    ),
  );
}
