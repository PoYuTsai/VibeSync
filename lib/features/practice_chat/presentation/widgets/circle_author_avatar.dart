// 生活圈的作者頭像（規格 14.2 的 CircleAvatar，修訂四）。
//
// - 她：沿用 [PracticeGirlPhoto]，外圈加一道細環——跟路人一眼分得出來，好看的女性
//   路人才不會被誤認成可以私訊的練習對象（4.6）。
// - 路人：打包的 256×256 頭像（`assets/images/practice_passersby/{assetId}.jpg`）。
//   讀不到退回字加漸層，跟 [PracticeGirlPhoto] 的退路慣例一致。
// - 城市帳號：維持字加漸層，避免做出像真實品牌的 logo。
//
// 全部本機資產，不載網路圖。
import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../../domain/entities/practice_profile.dart';
import 'practice_girl_photo.dart';

class CircleAuthorAvatar extends StatelessWidget {
  const CircleAuthorAvatar({
    super.key,
    required this.author,
    required this.size,
  });

  final CircleAuthor author;

  /// 頭像直徑（含她的細環）。
  final double size;

  /// 她的細環粗細與環內留白。
  static const double ringWidth = 1.5;
  static const double ringGap = 1.5;

  @override
  Widget build(BuildContext context) {
    switch (author.kind) {
      case CircleAuthorKind.her:
        return _HerAvatar(author: author, size: size);
      case CircleAuthorKind.passerby:
        final asset = circlePasserbyAvatarAsset(author.avatar?.assetId);
        if (asset == null) {
          return CircleGlyphAvatar(author: author, size: size);
        }
        return ClipOval(
          key: ValueKey('circle-avatar-image-${author.id}'),
          child: Image.asset(
            asset,
            width: size,
            height: size,
            fit: BoxFit.cover,
            filterQuality: FilterQuality.medium,
            // 頭像是正方形：解成顯示框×裝置像素比，不為 40 pt 解整張 256 px。
            cacheWidth: practiceGirlPhotoCacheWidth(
              context,
              width: size,
              height: size,
            ),
            errorBuilder: (_, __, ___) =>
                CircleGlyphAvatar(author: author, size: size),
          ),
        );
      case CircleAuthorKind.city:
        return CircleGlyphAvatar(author: author, size: size);
    }
  }
}

/// 她的頭像：圖鑑照片＋細環。catalog 查不到（舊 build 撞新角色）時退回字形，環照樣在。
class _HerAvatar extends StatelessWidget {
  const _HerAvatar({required this.author, required this.size});

  final CircleAuthor author;
  final double size;

  @override
  Widget build(BuildContext context) {
    final profile = girlProfileById(author.id);
    const inset = CircleAuthorAvatar.ringWidth + CircleAuthorAvatar.ringGap;
    final inner = size - inset * 2;
    return Container(
      key: ValueKey('circle-avatar-her-${author.id}'),
      width: size,
      height: size,
      padding: const EdgeInsets.all(CircleAuthorAvatar.ringGap),
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(
          color: AppColors.ctaStart,
          width: CircleAuthorAvatar.ringWidth,
        ),
      ),
      child: profile == null
          ? CircleGlyphAvatar(author: author, size: inner)
          : PracticeGirlPhoto(
              profile: profile,
              width: inner,
              height: inner,
              circle: true,
              cacheWidth: practiceGirlPhotoCacheWidth(
                context,
                width: inner,
                height: inner,
              ),
            ),
    );
  }
}

/// 字加漸層的頭像：城市帳號的正式頭像，也是路人讀不到圖時的退路。
class CircleGlyphAvatar extends StatelessWidget {
  const CircleGlyphAvatar({
    super.key,
    required this.author,
    required this.size,
  });

  final CircleAuthor author;
  final double size;

  @override
  Widget build(BuildContext context) {
    final spec = author.avatar;
    final glyph = spec?.glyph ??
        (author.displayName.characters.isEmpty
            ? '?'
            : author.displayName.characters.first);
    return Container(
      key: ValueKey('circle-avatar-glyph-${author.id}'),
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: spec == null ? AppColors.brandSurface2 : null,
        gradient: spec == null
            ? null
            : LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [Color(spec.colorA), Color(spec.colorB)],
              ),
        border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
      ),
      child: Text(
        glyph,
        style: AppTypography.bodyMedium.copyWith(
          color: Colors.white,
          fontWeight: FontWeight.w800,
          fontSize: size * 0.42,
          height: 1,
        ),
      ),
    );
  }
}
