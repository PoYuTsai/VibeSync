// onboarding 落地圖鑑的新手引導畫面（規格 v2.1 第 09 幕）。
//
// 09：guide=1 進圖鑑，Sydney 指向真的翻牌鈕。共用的 [CollectionGuideSpotlight] 整頁壓暗、
// 真元件留在洞裡，點擊只在洞外攔。何時顯示、點了之後做什麼由圖鑑頁決定；這裡只管畫與攔點擊。
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';

/// 白色對話框裡加深的橘：品牌橘往墨色壓兩成，白底上的對比約 5:1，小字也讀得清楚。
final Color kCollectionGuideAccentInk =
    Color.lerp(AppColors.brandFlameDark, AppColors.brandInk, 0.2)!;

/// 09 圍住翻牌鈕的那一圈細框：比按鈕淡的橘，按鈕本身保持原亮度。
final Color _drawGuideRingColor =
    Color.lerp(AppColors.ctaStart, Colors.white, 0.45)!;

/// 讀屏的關閉提示（點對話框、點背景、讀屏的關閉手勢都只收起引導）。
const String kCollectionGuideDismissHint = '點兩下關閉說明';

/// 一般寬度人物高約 220（規格 v2.1 §4.1）；小螢幕、大字先縮人物，再小就不畫人物、保留對話框。
const double _kFigureMaxHeight = 220;
const double _kFigureMinHeight = 96;

/// 安全區內左右與底部留約 16。
const double _kEdge = 16;
const double _kTailDepth = 10;
const double _kTailWidth = 20;

/// 洞的圓角跟翻牌鈕、圖鑑卡一樣是 18；細框在洞外 4，圓角 22。
const double _kHoleRadius = 18;
const double _kRingGap = 4;

/// [text] 用 [style]（已含 DefaultTextStyle）在 [maxWidth] 內排得成一行；字級跟著系統設定。
bool _fitsOneLine(
  BuildContext context,
  String text,
  TextStyle style,
  double maxWidth,
) {
  final painter = TextPainter(
    text: TextSpan(text: text, style: style),
    textDirection: Directionality.of(context),
    textScaler: MediaQuery.textScalerOf(context),
    locale: Localizations.maybeLocaleOf(context),
    maxLines: 1,
  )..layout(maxWidth: maxWidth);
  final fits = !painter.didExceedMaxLines;
  painter.dispose();
  return fits;
}

/// 新手引導的聚光層：整頁壓暗，[targetKey] 那個真元件留在洞裡保持原亮度、外面加一圈細框。
///
/// 點擊：洞外四塊攔截區只收起引導（[onDismiss]），不穿透到票券、動態、篩選或卡片；洞裡什麼都
/// 不放，點擊照原樣落到底下的真元件——只畫透明洞不會讓手勢穿過，所以攔截區只鋪在洞外（規格
/// v2.1 §4.2）。框與人物包 [IgnorePointer]，點到它們等於點背景。
///
/// 洞的位置是量出來的：每次重建、捲動之後，在那一幀結束時量一次真元件（轉成本層座標），位置
/// 沒變就不重建，不持續要求重繪。真元件量不到、或不是整個落在 [viewportKey] 的可見範圍裡（捲到
/// 標題列底下、轉向後放不下）：[holdWithoutTarget] 為 true 就整面攔住，不拿猜的座標放行；
/// false 就整層先收起、不擋操作，等它重新完整出現再對齊，並用 [onTargetChanged] 通知。
class CollectionGuideSpotlight extends StatefulWidget {
  const CollectionGuideSpotlight({
    super.key,
    required this.targetKey,
    required this.viewportKey,
    required this.scrollController,
    required this.dimAlpha,
    required this.ringColor,
    required this.holdWithoutTarget,
    required this.onDismiss,
    required this.calloutBuilder,
    this.onTargetChanged,
  });

  final GlobalKey targetKey;
  final GlobalKey viewportKey;
  final ScrollController scrollController;
  final double dimAlpha;
  final Color ringColor;
  final bool holdWithoutTarget;
  final VoidCallback onDismiss;

  /// 說明（對話框與人物）；[target] 是量到的洞（本層座標），還沒量到是 null。
  final Widget Function(BuildContext context, Rect? target) calloutBuilder;

  /// 洞從無到有、從有到無時通知（true＝真元件現在完整可見、引導正在指著它）。
  final ValueChanged<bool>? onTargetChanged;

  @override
  State<CollectionGuideSpotlight> createState() =>
      _CollectionGuideSpotlightState();
}

class _CollectionGuideSpotlightState extends State<CollectionGuideSpotlight> {
  Rect? _target;
  bool _measureScheduled = false;

  @override
  void initState() {
    super.initState();
    widget.scrollController.addListener(_scheduleMeasure);
  }

  @override
  void didUpdateWidget(covariant CollectionGuideSpotlight oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.scrollController != widget.scrollController) {
      oldWidget.scrollController.removeListener(_scheduleMeasure);
      widget.scrollController.addListener(_scheduleMeasure);
    }
  }

  @override
  void dispose() {
    widget.scrollController.removeListener(_scheduleMeasure);
    super.dispose();
  }

  /// 在這一幀結束時量一次（同一幀只排一次；不另外要求新的一幀）。
  void _scheduleMeasure() {
    if (_measureScheduled) return;
    _measureScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _measureScheduled = false;
      if (!mounted) return;
      final next = _measureTarget();
      if (next == _target) return;
      final exposedChanged = (next == null) != (_target == null);
      setState(() => _target = next);
      if (exposedChanged) widget.onTargetChanged?.call(next != null);
    });
  }

  /// 真元件在本層的位置；量不到、或不是整個在可見範圍裡就回 null。
  Rect? _measureTarget() {
    final self = context.findRenderObject();
    final target = widget.targetKey.currentContext?.findRenderObject();
    final viewport = widget.viewportKey.currentContext?.findRenderObject();
    if (self is! RenderBox || !self.attached || !self.hasSize) return null;
    if (target is! RenderBox || !target.attached || !target.hasSize) {
      return null;
    }
    if (viewport is! RenderBox || !viewport.attached || !viewport.hasSize) {
      return null;
    }
    final origin = self.localToGlobal(Offset.zero);
    Rect rectOf(RenderBox box) =>
        (box.localToGlobal(Offset.zero) - origin) & box.size;
    final rect = rectOf(target);
    final visible = rectOf(viewport).inflate(0.5);
    if (!visible.contains(rect.topLeft) ||
        !visible.contains(rect.bottomRight)) {
      return null;
    }
    return rect;
  }

  @override
  Widget build(BuildContext context) {
    // 轉向、分割畫面、改字級：跟著重建，再量一次。
    MediaQuery.sizeOf(context);
    _scheduleMeasure();
    final target = _target;
    if (target == null && !widget.holdWithoutTarget) {
      return const IgnorePointer(child: SizedBox.expand());
    }
    return Stack(
      fit: StackFit.expand,
      children: [
        IgnorePointer(
          child: CustomPaint(
            painter: _SpotlightPainter(
              target: target,
              dimAlpha: widget.dimAlpha,
              ringColor: widget.ringColor,
            ),
          ),
        ),
        ..._blockers(target),
        widget.calloutBuilder(context, target),
      ],
    );
  }

  /// 洞外的攔截區：還沒量到洞就整面攔。只收起引導，不給讀屏另一個節點（關閉動作在對話框上）。
  List<Widget> _blockers(Rect? hole) {
    Widget blocker() => GestureDetector(
          behavior: HitTestBehavior.opaque,
          excludeFromSemantics: true,
          onTap: widget.onDismiss,
        );
    if (hole == null) return [Positioned.fill(child: blocker())];
    return [
      Positioned(left: 0, top: 0, right: 0, height: hole.top, child: blocker()),
      Positioned(
          left: 0, top: hole.bottom, right: 0, bottom: 0, child: blocker()),
      Positioned(
        left: 0,
        top: hole.top,
        width: hole.left,
        height: hole.height,
        child: blocker(),
      ),
      Positioned(
        left: hole.right,
        top: hole.top,
        right: 0,
        height: hole.height,
        child: blocker(),
      ),
    ];
  }
}

/// 壓暗整頁、洞裡保持原亮度，洞外 [_kRingGap] 畫一圈細框。
class _SpotlightPainter extends CustomPainter {
  _SpotlightPainter({
    required this.target,
    required this.dimAlpha,
    required this.ringColor,
  });

  final Rect? target;
  final double dimAlpha;
  final Color ringColor;

  @override
  void paint(Canvas canvas, Size size) {
    final dim = Paint()..color = Colors.black.withValues(alpha: dimAlpha);
    final bounds = Offset.zero & size;
    final target = this.target;
    if (target == null) {
      canvas.drawRect(bounds, dim);
      return;
    }
    canvas.drawPath(
      Path()
        ..fillType = PathFillType.evenOdd
        ..addRect(bounds)
        ..addRRect(RRect.fromRectAndRadius(
          target,
          const Radius.circular(_kHoleRadius),
        )),
      dim,
    );
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        target.inflate(_kRingGap),
        const Radius.circular(_kHoleRadius + _kRingGap),
      ),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..color = ringColor,
    );
  }

  @override
  bool shouldRepaint(_SpotlightPainter oldDelegate) =>
      oldDelegate.target != target ||
      oldDelegate.dimAlpha != dimAlpha ||
      oldDelegate.ringColor != ringColor;
}

/// 09：Sydney 在右下角揮手、白色對話框在她頭上，指著真的翻牌鈕（規格 v2.1 §4.1）。
class CollectionDrawGuideOverlay extends StatelessWidget {
  const CollectionDrawGuideOverlay({
    super.key,
    required this.targetKey,
    required this.viewportKey,
    required this.scrollController,
    required this.onDismiss,
  });

  final GlobalKey targetKey;
  final GlobalKey viewportKey;
  final ScrollController scrollController;
  final VoidCallback onDismiss;

  static const String _greeting = '哈囉！這裡是角色圖鑑～';
  static const String _beforeAccent = '先按右上角的';
  static const String _accent = '『翻牌』';
  static const String _closingHead = '抽出你的第一位';
  static const String _closingTail = '練習夥伴吧！';
  static const String _closing = '$_closingHead$_closingTail';

  /// 原句逐字保留（含標點）。畫面上在「～」「，」之後換行，讀屏念的是這一整句。
  static const String message = '$_greeting$_beforeAccent$_accent，$_closing';

  /// 390 寬時對話框約 307 寬；系統字級放大時跟著放寬（不超過安全區）。
  static const double bubbleWidth = 307;

  static const Key bubbleKey = ValueKey('collection-onboarding-guide-bubble');
  static const Key figureKey = ValueKey('collection-onboarding-guide-sydney');

  @override
  Widget build(BuildContext context) {
    final textScale = MediaQuery.textScalerOf(context).scale(1);
    return CollectionGuideSpotlight(
      targetKey: targetKey,
      viewportKey: viewportKey,
      scrollController: scrollController,
      dimAlpha: 0.5,
      ringColor: _drawGuideRingColor,
      holdWithoutTarget: true,
      onDismiss: onDismiss,
      calloutBuilder: (context, target) => _GuideEntrance(
        child: CustomMultiChildLayout(
          delegate: _DrawGuideLayout(
            target: target,
            padding: MediaQuery.paddingOf(context),
            bubbleMaxWidth: bubbleWidth * math.max(1.0, textScale),
          ),
          children: [
            LayoutId(
              id: _GuidePart.bubble,
              child: _GuideBubble(
                key: bubbleKey,
                semanticsLabel: message,
                onDismiss: onDismiss,
                child: const _DrawGuideText(),
              ),
            ),
            LayoutId(
              id: _GuidePart.tail,
              child: const _GuideBubbleTail(direction: AxisDirection.down),
            ),
            LayoutId(
              id: _GuidePart.figure,
              child: const _SydneyFigure(key: figureKey),
            ),
          ],
        ),
      ),
    );
  }
}

/// 09 的對話框文字：一個 [Text.rich]，只有『翻牌』加深橘。
class _DrawGuideText extends StatelessWidget {
  const _DrawGuideText();

  @override
  Widget build(BuildContext context) {
    final body = AppTypography.titleLarge.copyWith(
      color: AppColors.brandInk,
      fontWeight: FontWeight.w600,
      height: 1.45,
    );
    // 小螢幕＋大字時最後一句排不成一行，從中間斷開，不讓「吧！」單獨掉到下一行。
    return LayoutBuilder(
      builder: (context, constraints) {
        final closing = _fitsOneLine(
          context,
          CollectionDrawGuideOverlay._closing,
          DefaultTextStyle.of(context).style.merge(body),
          constraints.maxWidth,
        )
            ? CollectionDrawGuideOverlay._closing
            : '${CollectionDrawGuideOverlay._closingHead}\n'
                '${CollectionDrawGuideOverlay._closingTail}';
        return Text.rich(
          TextSpan(
            style: body,
            children: [
              TextSpan(
                text: '${CollectionDrawGuideOverlay._greeting}\n',
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
              const TextSpan(text: CollectionDrawGuideOverlay._beforeAccent),
              TextSpan(
                text: CollectionDrawGuideOverlay._accent,
                style: TextStyle(
                  color: kCollectionGuideAccentInk,
                  fontWeight: FontWeight.w800,
                ),
              ),
              TextSpan(text: '，\n$closing'),
            ],
          ),
        );
      },
    );
  }
}

enum _GuidePart { bubble, tail, figure }

/// 09 的排法：人物靠右下（安全區內留 16），對話框疊在人物上方、尾巴指向她，整組不碰翻牌鈕。
/// 高度不夠先縮人物；人物縮到看不出是誰就不畫，對話框照樣完整（不刪句、不蓋按鈕）。
class _DrawGuideLayout extends MultiChildLayoutDelegate {
  _DrawGuideLayout({
    required this.target,
    required this.padding,
    required this.bubbleMaxWidth,
  });

  final Rect? target;
  final EdgeInsets padding;
  final double bubbleMaxWidth;

  @override
  void performLayout(Size size) {
    final left = padding.left + _kEdge;
    final right = size.width - padding.right - _kEdge;
    final top = (target?.bottom ?? padding.top) + _kEdge;
    final bottom = size.height - padding.bottom - _kEdge;
    final width = math.max(0.0, right - left);

    final bubble = layoutChild(
      _GuidePart.bubble,
      // 參考寬約 307（字放大時跟著放寬），螢幕窄就撐滿左右各留 16 的寬度。
      BoxConstraints.tightFor(width: math.min(bubbleMaxWidth, width)),
    );
    var figureHeight = math.min(
      _kFigureMaxHeight,
      bottom - top - bubble.height - _kTailDepth,
    );
    if (figureHeight < _kFigureMinHeight) figureHeight = 0;
    final figure = layoutChild(
      _GuidePart.figure,
      BoxConstraints.tight(
        Size(figureHeight * _SydneyFigure.aspectRatio, figureHeight),
      ),
    );
    final tail = layoutChild(
      _GuidePart.tail,
      figureHeight > 0
          ? const BoxConstraints()
          : BoxConstraints.tight(Size.zero),
    );

    final figureTopLeft = Offset(right - figure.width, bottom - figure.height);
    positionChild(_GuidePart.figure, figureTopLeft);
    final bubbleBottom =
        figureHeight > 0 ? figureTopLeft.dy - _kTailDepth : bottom;
    final bubbleTop = math.max(top, bubbleBottom - bubble.height);
    final bubbleLeft = right - bubble.width;
    positionChild(_GuidePart.bubble, Offset(bubbleLeft, bubbleTop));

    // 尾巴從對話框底邊指向人物的頭（人物左右對稱，頭在正中）。
    final minX = bubbleLeft + _kEdge;
    final maxX = right - _kEdge - tail.width;
    final headX = figureTopLeft.dx + figure.width / 2 - tail.width / 2;
    final tailX = minX <= maxX ? headX.clamp(minX, maxX) : headX;
    positionChild(
      _GuidePart.tail,
      Offset(tailX, bubbleTop + bubble.height - 1),
    );
  }

  @override
  bool shouldRelayout(_DrawGuideLayout oldDelegate) =>
      oldDelegate.target != target ||
      oldDelegate.padding != padding ||
      oldDelegate.bubbleMaxWidth != bubbleMaxWidth;
}

/// 白色對話框。點它和點背景一樣只收起引導；讀屏念 [semanticsLabel] 一次，點兩下或用關閉手勢收起。
class _GuideBubble extends StatelessWidget {
  const _GuideBubble({
    super.key,
    required this.semanticsLabel,
    required this.onDismiss,
    required this.child,
  });

  final String semanticsLabel;
  final VoidCallback onDismiss;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      label: semanticsLabel,
      hint: kCollectionGuideDismissHint,
      onTap: onDismiss,
      onDismiss: onDismiss,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        excludeFromSemantics: true,
        onTap: onDismiss,
        child: ExcludeSemantics(
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(22),
            ),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: child,
            ),
          ),
        ),
      ),
    );
  }
}

/// 對話框的小尾巴（裝飾，點到等於點背景）。
class _GuideBubbleTail extends StatelessWidget {
  const _GuideBubbleTail({required this.direction});

  final AxisDirection direction;

  @override
  Widget build(BuildContext context) {
    final vertical =
        direction == AxisDirection.down || direction == AxisDirection.up;
    return IgnorePointer(
      child: CustomPaint(
        size: vertical
            ? const Size(_kTailWidth, _kTailDepth)
            : const Size(_kTailDepth, _kTailWidth),
        painter: _TailPainter(direction),
      ),
    );
  }
}

class _TailPainter extends CustomPainter {
  _TailPainter(this.direction);

  final AxisDirection direction;

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path();
    switch (direction) {
      case AxisDirection.down:
        path
          ..moveTo(0, 0)
          ..lineTo(size.width, 0)
          ..lineTo(size.width / 2, size.height);
      case AxisDirection.up:
        path
          ..moveTo(0, size.height)
          ..lineTo(size.width, size.height)
          ..lineTo(size.width / 2, 0);
      case AxisDirection.left:
        path
          ..moveTo(size.width, 0)
          ..lineTo(size.width, size.height)
          ..lineTo(0, size.height / 2);
      case AxisDirection.right:
        path
          ..moveTo(0, 0)
          ..lineTo(0, size.height)
          ..lineTo(size.width, size.height / 2);
    }
    canvas.drawPath(path..close(), Paint()..color = Colors.white);
  }

  @override
  bool shouldRepaint(_TailPainter oldDelegate) =>
      oldDelegate.direction != direction;
}

/// Sydney 原圖（白衣、眼鏡、雙手揮手）：保留原比例與完整人物，[BoxFit.contain]，讀屏名稱照舊。
class _SydneyFigure extends StatelessWidget {
  const _SydneyFigure({super.key});

  /// sydney_greeting.png 的寬高比（1023×1537）：先用它排出人物框，contain 保證整個人都在框裡。
  static const double aspectRatio = 1023 / 1537;
  static const String semanticsLabel = 'VibeSync Coach Sydney，欣欣';

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: Semantics(
        image: true,
        label: semanticsLabel,
        child: Image.asset(
          'assets/images/coach/sydney_greeting.png',
          fit: BoxFit.contain,
          filterQuality: FilterQuality.medium,
          excludeFromSemantics: true,
        ),
      ),
    );
  }
}

/// 說明進場：淡入＋微上移，單次收斂（減少動態效果時直接定住）。絕不用 Timer 自動消失。
class _GuideEntrance extends StatelessWidget {
  const _GuideEntrance({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final reduceMotion =
        MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    return TweenAnimationBuilder<double>(
      tween: Tween<double>(begin: 0, end: 1),
      duration: reduceMotion ? Duration.zero : AppMotion.enter,
      curve: AppMotion.easeOut,
      builder: (context, t, child) => Opacity(
        opacity: t,
        child: Transform.translate(
          offset: Offset(0, (1 - t) * 16),
          child: child,
        ),
      ),
      child: child,
    );
  }
}
